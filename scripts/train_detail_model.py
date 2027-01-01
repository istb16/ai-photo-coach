"""Train the bundled model that brings out detail in a small, soft or compressed photo.

It learns from patches of ordinary photos, made smaller so that their own blur and compression almost disappear. Each
patch is spoiled the way that shared photos are, with blur, noise, a smaller size and JPEG, and the network learns to
get it back at four times the size. For the first 40% of the time, only the difference from the photo counts, which
gives a careful but soft result. After that, a second network learns to tell real patches from made ones, and the first
one also learns from what that critic sees. No network trained on other photos judges the result.

The network has the layers of the light Real-ESRGAN (https://arxiv.org/abs/2107.10833), but starts from random numbers.
prototype/gpu-network.js runs it, and docs/design/editing.md has the results.

`photos` is a folder of JPEG files, 1024 pixels on the longest side. The weights in use came from 7,000 training photos
of Open Images that are listed as CC BY 2.0, and seven hours on four CPU cores. Another run gives other weights.
`progress` keeps the state every five minutes, and the same command goes on from there.

    python3 -m pip install numpy opencv-python-headless torch
    python3 scripts/train_detail_model.py /tmp/photos /tmp/detail.pt --hours 7
"""
import argparse
from math import cos, pi
from pathlib import Path
from time import monotonic

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional

from pack_weights import save

WIDE, DEEP = 64, 34
SIDE, BATCH = 192, 8
RATE, LATER_RATE, CRITIC_RATE = 4e-4, 1e-4, 1e-4
ALONE = 0.4  # The share of the time before the critic joins.
SEEN_WEIGHT, REAL_WEIGHT = 0.05, 0.02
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


def spoil(patch, pick):
    """What small, old and shared photos go through, once or twice, down to a quarter of the size."""
    height, width = patch.shape[:2]
    spoiled = patch
    for again in range(1 + (pick.random() < 0.5)):
        if pick.random() < 0.7:
            across, down = pick.uniform(0.2, 1.2 if again else 2.2, 2)
            spoiled = cv2.GaussianBlur(spoiled, (0, 0), across, sigmaY=down)
        share = 0.25 if again else pick.uniform(0.25, 0.8)
        size = max(8, int(width * share)), max(8, int(height * share))
        spoiled = cv2.resize(spoiled, size, interpolation=int(pick.choice(SCALINGS)))
        if pick.random() < 0.6:
            colors = 3 if pick.random() < 0.6 else 1
            noise = pick.normal(0, 1, (*spoiled.shape[:2], colors)) * pick.uniform(1, 10 if again else 18)
            spoiled = (spoiled + noise).clip(0, 255).astype(np.uint8)
        if pick.random() < 0.7:
            spoiled = compress(spoiled, pick.uniform(40, 95))
    spoiled = cv2.resize(spoiled, (width // 4, height // 4), interpolation=int(pick.choice(SCALINGS)))
    return compress(spoiled, pick.uniform(50, 95)) if pick.random() < 0.5 else spoiled


class Patches(torch.utils.data.IterableDataset):
    """Pairs of a spoiled patch and the patch itself."""

    def __init__(self, folder):
        self.photos = sorted(folder.glob("*.jpg"))

    def __iter__(self):
        pick = np.random.default_rng()
        while True:
            photo = cv2.imread(str(self.photos[pick.integers(len(self.photos))]))
            if photo is None:
                continue
            share = pick.uniform(0.45, 0.75)
            photo = cv2.resize(photo, None, fx=share, fy=share, interpolation=cv2.INTER_AREA)
            height, width = photo.shape[:2]
            if min(height, width) < SIDE:
                continue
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


def train(folder, progress, hours):
    model, critic = DetailModel(), Critic()
    teach_model = torch.optim.AdamW(model.parameters(), RATE, betas=(0.9, 0.99), weight_decay=0)
    teach_critic = torch.optim.AdamW(critic.parameters(), CRITIC_RATE, betas=(0.9, 0.99), weight_decay=0)
    average = {name: value.clone() for name, value in model.state_dict().items()}
    parts = {"model": model, "critic": critic, "teach_model": teach_model, "teach_critic": teach_critic}
    used, step = 0, 0
    if progress.exists():
        state = torch.load(progress)
        for name, part in parts.items():
            part.load_state_dict(state[name])
        average, used, step = state["average"], state["used"], state["step"]
    batches = iter(torch.utils.data.DataLoader(Patches(folder), BATCH, num_workers=1))
    last = kept = monotonic()
    while (done := used / 3600 / hours) < 1:
        judged = done > ALONE
        rate = LATER_RATE * (1 if done < 0.8 else 0.3) if judged else RATE * (0.05 + 0.95 * (1 + cos(pi * done / ALONE)) / 2)
        for group in teach_model.param_groups:
            group["lr"] = rate * min(1, (step + 1) / 500)
        spoiled, photos = (batch.float() / 255 for batch in next(batches))
        made = model(spoiled)
        loss = (((made - (sharpen(photos) if judged else photos)) ** 2 + 1e-6).sqrt()).mean()
        if judged:
            with torch.no_grad():
                _, wanted = critic(photos)
            verdict, seen = critic(made)
            unlike = sum(functional.l1_loss(a, b) / (b.abs().mean() + 1e-3) for a, b in zip(seen, wanted)) / len(wanted)
            joined = min(1, (done - ALONE) / 0.05)
            loss = loss + SEEN_WEIGHT * unlike + REAL_WEIGHT * joined * functional.softplus(-verdict).mean()
        teach_model.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1)
        teach_model.step()
        if judged:
            fooled = functional.softplus(-critic(photos)[0]).mean() + functional.softplus(critic(made.detach())[0]).mean()
            teach_critic.zero_grad(set_to_none=True)
            fooled.backward()
            teach_critic.step()
        step += 1
        share = 1 - min(0.999, step / (step + 20))
        for name, value in model.state_dict().items():
            average[name].lerp_(value, share)
        now = monotonic()
        used, last = used + now - last, now
        if now - kept > 300:
            kept = now
            state = {name: part.state_dict() for name, part in parts.items()}
            torch.save({**state, "average": average, "used": used, "step": step}, progress)
            print(f"{step} steps, {done:.0%}, loss {loss.item():.4f}", flush=True)
    model.load_state_dict(average)
    return model


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", type=Path)
    parser.add_argument("progress", type=Path)
    parser.add_argument("--hours", type=float, default=7)
    args = parser.parse_args()
    save("detail", train(args.photos, args.progress, args.hours).body)


if __name__ == "__main__":
    main()
