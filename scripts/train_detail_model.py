"""Train the bundled model that brings out detail in a small, soft or compressed photo.

It learns from patches of ordinary photos, made smaller so that their own blur and compression almost disappear. Each
patch is spoiled the way that soft and shared photos are, with blur, noise, a smaller size and JPEG, and the network
learns to get it back. The network makes four times the size, but the app averages that down to twice the size or to the
size of the photo, so the result is judged at twice the size. Almost half of the patches are strongly blurred.

For the first 35% of the time, only the difference from the photo counts, which gives a careful but soft result. After
that, a second network learns to tell real patches from made ones, and the first one also learns from what that critic
sees. Made-up texture, such as streaks in fur, counts extra (https://arxiv.org/abs/2203.09195). No network trained on
other photos judges the result.

The longer the critic teaches, the more detail appears, but also thin lines in fur that were never there. So the weights
halfway between the end of the first part and the end of the second are the ones to use.

The network has the layers of the light Real-ESRGAN (https://arxiv.org/abs/2107.10833), but none of its weights.
prototype/gpu-network.js runs it, and docs/design/editing.md has the results.

`photos` is a folder of JPEG files, made smaller to 45-75% of 1024 pixels on the longest side. Names of photos with
animals start with `fur-`, all others with `other-`. The weights in use came from 13,945 training photos of Open Images
that are listed as CC BY 2.0, and four hours on four CPU cores with 16-bit matrix instructions. They started from
weights of an earlier version of this script, which learned from random numbers and 7,000 such photos in seven hours.
`progress` keeps the state every five minutes, and the same command goes on from there.

    python3 -m pip install numpy opencv-python-headless torch
    python3 scripts/train_detail_model.py /tmp/photos /tmp/detail.pt --start /tmp/earlier.pt --hours 4
"""
import argparse
from math import ceil, cos, pi, sin
from pathlib import Path
from time import monotonic

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional

from pack_weights import save

WIDE, DEEP = 64, 34
SIDE, BATCH = 160, 16
RATE, LATER_RATE, CRITIC_RATE = 3e-4, 1e-4, 1e-4
ALONE = 0.35  # The share of the time before the critic joins.
SEEN_WEIGHT, REAL_WEIGHT, MADE_UP_WEIGHT = 0.05, 0.02, 50
BLEND = 0.5  # How far to go from the careful weights to those that learned from the critic.
FUR = 0.45  # The share of the patches that come from photos with animals.
SCALINGS = (cv2.INTER_LINEAR, cv2.INTER_CUBIC, cv2.INTER_AREA)


class DetailModel(nn.Module):
    def __init__(self):
        super().__init__()
        layers = [nn.Conv2d(3, WIDE, 3, padding=1), nn.PReLU(WIDE)]
        for _ in range(DEEP - 2):
            layers += [nn.Conv2d(WIDE, WIDE, 3, padding=1), nn.PReLU(WIDE)]
        layers.append(nn.Conv2d(WIDE, 48, 3, padding=1))
        self.body = nn.ModuleList(layers)
        with torch.no_grad():
            for layer in layers[::2]:
                nn.init.zeros_(layer.bias)
                nn.init.normal_(layer.weight, 0, 0.5 * (2 / (9 * layer.in_channels)) ** 0.5)
                if layer.in_channels == layer.out_channels:
                    # Start by passing everything on, so that a deep chain learns from the first step.
                    layer.weight.mul_(0.4).add_(nn.init.dirac_(torch.empty_like(layer.weight)))
            layers[-1].weight.mul_(0.2)

    def forward(self, photos):
        values = photos
        for layer in self.body:
            values = layer(values)
        return functional.pixel_shuffle(values, 4) + functional.interpolate(photos, scale_factor=4, mode="nearest")


class Critic(nn.Module):
    """Says for each place how real it looks, and gives what it saw on the way."""

    def __init__(self, wide=48):
        super().__init__()

        def layer(inputs, outputs, *shape):
            return nn.utils.parametrizations.spectral_norm(nn.Conv2d(inputs, outputs, *shape))

        sizes = (3, wide, 2 * wide, 4 * wide, 4 * wide)
        self.d = nn.ModuleList([layer(inputs, outputs, 4, 2, 1) for inputs, outputs in zip(sizes, sizes[1:])])
        self.m = layer(4 * wide, 4 * wide, 3, 1, 1)
        joined = ((8, 2), (6, 1), (3, 1))
        self.u = nn.ModuleList([layer(inputs * wide, outputs * wide, 3, 1, 1) for inputs, outputs in joined])
        self.o = nn.Conv2d(wide, 1, 3, 1, 1)

    def forward(self, values):
        seen = []
        for down in self.d:
            values = functional.leaky_relu(down(values), 0.2)
            seen.append(values)
        values = functional.leaky_relu(self.m(values), 0.2)
        for up, beside in zip(self.u, seen[:0:-1]):
            values = functional.leaky_relu(up(torch.cat([values, beside], 1)), 0.2)
            values = functional.interpolate(values, scale_factor=2, mode="bilinear")
        return self.o(values), seen


def compress(patch, quality):
    return cv2.imdecode(cv2.imencode(".jpg", patch, [cv2.IMWRITE_JPEG_QUALITY, int(quality)])[1], cv2.IMREAD_COLOR)


def add_noise(patch, pick, most):
    colors = 3 if pick.random() < 0.6 else 1
    noise = pick.normal(0, 1, (*patch.shape[:2], colors)) * pick.uniform(0.5, most)
    return (patch + noise).clip(0, 255).astype(np.uint8)


def blur(patch, pick, most):
    """Soft in any direction, out of focus or moved."""
    chosen = pick.random()
    if chosen < 0.65:
        wide = pick.uniform(0.2, most)
        narrow = wide if pick.random() < 0.6 else pick.uniform(0.2, most)
        kernel = cv2.getGaussianKernel(25, wide) @ cv2.getGaussianKernel(25, narrow).T
        kernel = cv2.warpAffine(kernel, cv2.getRotationMatrix2D((12, 12), pick.uniform(0, 180), 1), (25, 25))
    elif chosen < 0.85:
        radius = pick.uniform(0.6, 1.9 * most)
        reach = ceil(radius)
        down, across = np.mgrid[-reach:reach + 1, -reach:reach + 1]
        kernel = np.clip(radius + 0.5 - np.hypot(down, across), 0, 1).astype(np.float32)
    else:
        length, angle = pick.uniform(1, 3.2 * most), pick.uniform(0, pi)
        middle = ceil(length / 2) + 1
        kernel = np.zeros((2 * middle + 1, 2 * middle + 1), np.float32)
        # With `shift`, OpenCV takes the ends of the line in sixteenths of a pixel.
        ends = [tuple(int(16 * middle + way * 8 * length * part) for part in (cos(angle), sin(angle))) for way in (-1, 1)]
        cv2.line(kernel, *ends, 1.0, 1, cv2.LINE_AA, 4)
    return cv2.filter2D(patch, -1, kernel / kernel.sum(), borderType=cv2.BORDER_REFLECT)


def spoil(patch, pick):
    """What soft and shared photos go through, down to half of the size."""
    height, width = patch.shape[:2]
    spoiled, chosen = patch, pick.random()
    if chosen < 0.85:
        spoiled = blur(spoiled, pick, 1.6 if chosen < 0.45 else 4)
    if pick.random() < 0.35:
        # Shared before, in another size.
        share = pick.uniform(0.45, 1)
        spoiled = cv2.resize(spoiled, (int(width * share), int(height * share)), interpolation=int(pick.choice(SCALINGS)))
        if pick.random() < 0.5:
            spoiled = add_noise(spoiled, pick, 8)
        spoiled = compress(spoiled, pick.uniform(45, 95))
    spoiled = cv2.resize(spoiled, (width // 2, height // 2), interpolation=int(pick.choice(SCALINGS)))
    if pick.random() < 0.6:
        spoiled = add_noise(spoiled, pick, 12)
    return compress(spoiled, pick.uniform(45, 97)) if pick.random() < 0.8 else spoiled


class Patches(torch.utils.data.IterableDataset):
    """Pairs of a spoiled patch and the patch itself."""

    def __init__(self, folder):
        self.photos = {kind: sorted(folder.glob(f"{kind}-*.jpg")) for kind in ("fur", "other")}

    def __iter__(self):
        pick = np.random.default_rng()
        while True:
            photos = self.photos["fur" if pick.random() < FUR else "other"]
            photo = cv2.imread(str(photos[pick.integers(len(photos))]))
            height, width = photo.shape[:2]
            for _ in range(4):
                places = [(pick.integers(height - SIDE + 1), pick.integers(width - SIDE + 1)) for _ in range(3)]
                patches = [photo[top:top + SIDE, left:left + SIDE] for top, left in places]
                patch = np.rot90(max(patches, key=lambda found: cv2.Laplacian(found, cv2.CV_32F).std()), pick.integers(4))
                patch = (patch[:, ::-1] if pick.random() < 0.5 else patch).copy()
                yield tuple(torch.from_numpy(picture[:, :, ::-1].transpose(2, 0, 1).copy())
                            for picture in (spoil(patch, pick), patch))


def sharpen(photos):
    around = functional.avg_pool2d(functional.pad(photos, (2, 2, 2, 2), mode="reflect"), 5, 1)
    return (photos + 0.5 * (photos - around)).clamp(0, 1)


def as_used(made):
    """The app averages the result down. Twice the size of the photo is the most that it shows."""
    return functional.avg_pool2d(made.float(), 2)


def made_up(made, steady, wanted):
    """How far to hold back each place: where the result strays unevenly, and further than the steady average model does."""
    strays, steady_strays = ((result - wanted).abs().sum(1, True) for result in (made, steady))
    uneven = functional.avg_pool2d(strays ** 2, 7, 1, 3) - functional.avg_pool2d(strays, 7, 1, 3) ** 2
    return (strays.var((2, 3), keepdim=True) ** 0.2 * uneven.clamp_min(0) * (strays >= steady_strays)).detach()


def train(folder, progress, start, hours):
    models = DetailModel(), Critic(), DetailModel()
    model, critic, average = (each.to(memory_format=torch.channels_last) for each in models)
    if start:
        model.load_state_dict(torch.load(start)["average"])
    average.load_state_dict(model.state_dict())
    teach_model = torch.optim.AdamW(model.parameters(), RATE, betas=(0.9, 0.99), weight_decay=0)
    teach_critic = torch.optim.AdamW(critic.parameters(), CRITIC_RATE, betas=(0.9, 0.99), weight_decay=0)
    parts = {"model": model, "critic": critic, "teach_model": teach_model, "teach_critic": teach_critic, "average": average}
    careful, used, step = None, 0, 0
    if progress.exists():
        state = torch.load(progress)
        for name, part in parts.items():
            part.load_state_dict(state[name])
        careful, used, step = state["careful"], state["used"], state["step"]
    batches = iter(torch.utils.data.DataLoader(Patches(folder), BATCH, num_workers=1))

    def short():
        return torch.autocast("cpu", torch.bfloat16)

    last = kept = monotonic()
    while (done := used / 3600 / hours) < 1:
        judged = done >= ALONE
        if judged and careful is None:
            careful = {name: value.clone() for name, value in average.state_dict().items()}
        rate = LATER_RATE * (1 if done < 0.75 else 0.3) if judged else RATE * (0.1 + 0.9 * (1 + cos(pi * done / ALONE)) / 2)
        for group in teach_model.param_groups:
            group["lr"] = rate * min(1, (step + 1) / 200)
        spoiled, photos = (batch.to(memory_format=torch.channels_last).float() / 255 for batch in next(batches))
        with short():
            made = model(spoiled)
        made, wanted = as_used(made), sharpen(photos) if judged else photos
        loss = (((made - wanted) ** 2 + 1e-6).sqrt()).mean()
        if judged:
            with torch.no_grad(), short():
                _, real = critic(photos)
                steady = average(spoiled)
            with short():
                verdict, seen = critic(made)
            pairs = [(a.float(), b.float()) for a, b in zip(seen, real)]
            unlike = sum(functional.l1_loss(a, b) / (b.abs().mean() + 1e-3) for a, b in pairs) / len(pairs)
            joined = min(1, (done - ALONE) / 0.05)
            loss = loss + SEEN_WEIGHT * unlike + REAL_WEIGHT * joined * functional.softplus(-verdict.float()).mean()
            loss = loss + MADE_UP_WEIGHT * (made_up(made, as_used(steady), wanted) * (made - wanted).abs()).mean()
        teach_model.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1)
        teach_model.step()
        if judged:
            with short():
                real, unreal = critic(photos)[0], critic(made.detach())[0]
            fooled = functional.softplus(-real.float()).mean() + functional.softplus(unreal.float()).mean()
            teach_critic.zero_grad(set_to_none=True)
            fooled.backward()
            teach_critic.step()
        step += 1
        share = 1 - min(0.999, (step + 50) / (step + 60))
        with torch.no_grad():
            for value, new in zip(average.parameters(), model.parameters()):
                value.lerp_(new, share)
        now = monotonic()
        used, last = used + now - last, now
        if now - kept > 300:
            kept = now
            state = {name: part.state_dict() for name, part in parts.items()}
            torch.save({**state, "careful": careful, "used": used, "step": step}, progress)
            print(f"{step} steps, {done:.0%}, loss {loss.item():.4f}", flush=True)
    average.load_state_dict({name: value.lerp(average.state_dict()[name], BLEND) for name, value in careful.items()})
    return average


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", type=Path)
    parser.add_argument("progress", type=Path)
    parser.add_argument("--start", type=Path, help="progress of an earlier training to start from")
    parser.add_argument("--hours", type=float, default=4)
    args = parser.parse_args()
    save("detail", train(args.photos, args.progress, args.start, args.hours).body)


if __name__ == "__main__":
    main()
