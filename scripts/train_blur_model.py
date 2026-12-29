"""Train the bundled model that tells whether a dark photo is blurred.

It learns from small patches of sharp photos. Half of them are blurred along a random camera path, or out of focus, and
all get the noise, sharpening and compression of a phone photo. Patches of untouched photos teach it what fur, water or
an enlarged picture look like. In a second round it also learns from sharp patches that it took for blurred. A third
round repeats this with more of the photos that it still confused.
docs/verification/photo-review.md has the results.

`photos` is a folder of JPEG files, 1024 pixels on the longest side. The weights in use came from about 22,000 training
photos of Open Images, about half of them of nights, stages and neon signs. Their first round used only those. The rounds
took about an hour of training on four CPU cores, and another run gives other weights, so measure the result again.
The --more folder had about 9,500 photos: half of them cats, dogs and fur, and the rest candles, fires, fireworks,
lamps, moons, paintings and others.

    python3 -m pip install numpy opencv-python-headless torch onnx
    python3 scripts/train_blur_model.py /tmp/night-photos /tmp/blur-training --more /tmp/fur-and-lights
"""
import argparse
import hashlib
from multiprocessing import Pool
from pathlib import Path
from time import monotonic

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
# Blue, green and red, as in prototype/picture-measure.js.
LUMINANCE = np.array([0.0722, 0.7152, 0.2126], np.float32)
PATCH = 224
MARGIN = 36
PER_PHOTO = 4
# Tiles of 7 × 7 cells of 16 pixels, every second cell.
TILE = 7


class BlurModel(nn.Module):
    """For each cell of 16 pixels: how blurred it looks, and how much it can tell."""

    def __init__(self):
        super().__init__()

        def layer(inputs, outputs, size=3, stride=1, spread=1):
            return nn.Sequential(nn.Conv2d(inputs, outputs, size, stride, spread * (size // 2), spread, bias=False),
                                 nn.BatchNorm2d(outputs), nn.ReLU())

        self.f = nn.Sequential(layer(1, 12, 5, 2), layer(12, 20, 3, 2), layer(20, 32, 3, 2), layer(32, 48, 3, 2),
                               layer(48, 48), layer(48, 48, spread=2))
        self.h = nn.Conv2d(48, 2, 1)

    def forward(self, luma):
        blur, weight = self.h(self.f(luma)).split(1, 1)
        return blur, torch.sigmoid(weight)


class Tiles(nn.Module):
    """What the app runs: the blur of each tile, and the average weight of its cells."""

    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, luma):
        blur, weight = self.model(luma)
        weights = functional.avg_pool2d(weight, TILE, 2)
        return functional.avg_pool2d(blur * weight, TILE, 2) / (weights + 0.5 / TILE ** 2), weights


def read_luma(path):
    return cv2.imread(str(path)).astype(np.float32) @ LUMINANCE


def sharpest_part(luma):
    """The share of fine contrast that averaging nine pixels removes, in the sharpest tenth of the blocks."""
    shares = []
    for picture in (luma, luma.T):
        fine = np.abs(np.diff(picture, axis=1))[:, 4:-4]
        kept = np.minimum(fine, np.abs(picture[:, 9:] - picture[:, :-9]) / 9)
        height, width = (side // 32 for side in fine.shape)
        fine, kept = (part[:height * 32, :width * 32].reshape(height, 32, width, 32).sum((1, 3)) for part in (fine, kept))
        shares += list((1 - kept / np.maximum(fine, 1e-3))[fine > 1500])
    return np.percentile(shares, 90) if len(shares) > 8 else 0


def camera_path(random, length):
    """The path of a hand-held camera during one exposure, from nearly straight to winding, as a blur kernel."""
    steps = 200
    angle = random.uniform(0, 2 * np.pi)
    ahead = np.array([np.cos(angle), np.sin(angle)])
    unrest = random.choice([0, 0.05, 0.15, 0.4])
    speed = ahead.copy()
    path = np.zeros((steps, 2))
    for step in range(1, steps):
        speed = speed * (0.98 if unrest else 1) + random.normal(0, unrest, 2) + (ahead * 0.02 if unrest else 0)
        path[step] = path[step - 1] + speed
    turns = np.linspace(0, np.pi, 8, False)
    path *= length / np.ptp(path @ np.array([np.cos(turns), np.sin(turns)]), axis=0).max()
    path -= (path.max(0) + path.min(0)) / 2
    reach = int(np.ceil(np.abs(path).max())) + 1
    light = np.exp(-np.linspace(0, random.uniform(0.5, 3), steps)) if random.random() < 0.3 else np.ones(steps)
    kernel = np.zeros((2 * reach + 1, 2 * reach + 1), np.float32)
    for (x, y), share in zip(path + reach, light):
        row, column = int(y), int(x)
        down, across = y - row, x - column
        kernel[row, column] += share * (1 - down) * (1 - across)
        kernel[row, column + 1] += share * (1 - down) * across
        kernel[row + 1, column] += share * down * (1 - across)
        kernel[row + 1, column + 1] += share * down * across
    return kernel / kernel.sum()


def lens_disc(radius):
    reach = int(radius) + 2
    kernel = np.clip(radius + 0.5 - np.hypot(*np.mgrid[-reach:reach + 1, -reach:reach + 1]), 0, 1).astype(np.float32)
    return kernel / kernel.sum()


def soften(random, light):
    """An enlarged or old picture is soft, but not blurred."""
    if random.random() < 0.5:
        scale = 1 / random.uniform(1.1, 1.7)
        small = cv2.resize(light, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        return cv2.resize(small, light.shape[::-1], interpolation=cv2.INTER_CUBIC).clip(0)
    return cv2.GaussianBlur(light, (0, 0), random.uniform(0.4, 1.1))


def finish(random, light):
    """Noise, smoothing, sharpening and compression, as in a phone photo."""
    if random.random() < 0.6:
        noise = np.maximum(light, 0) * random.uniform(0, 1) ** 2 * 0.003 + random.uniform(0, 1) ** 2 * 0.00004
        light = light + random.normal(0, 1, light.shape).astype(np.float32) * np.sqrt(noise)
    luma = (np.clip(light, 0, 1) ** (1 / 2.2) * 255).astype(np.float32)
    if random.random() < 0.3:
        luma = cv2.bilateralFilter(luma, 5, random.uniform(5, 25), 2)
    if random.random() < 0.5:
        luma = luma + random.uniform(0.2, 1.2) * (luma - cv2.GaussianBlur(luma, (0, 0), random.uniform(0.7, 1.6)))
    coded = cv2.imencode(".jpg", luma.clip(0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, int(random.integers(55, 97))])[1]
    return cv2.imdecode(coded, cv2.IMREAD_GRAYSCALE)


def crop(random, luma, side):
    """A random square, preferably with some contrast."""
    best = None
    for _ in range(4):
        top, left = (random.integers(0, length - side + 1) for length in luma.shape)
        square = luma[top:top + side, left:left + side]
        if best is None or square.std() > best.std():
            best = square
        if best.std() > 25:
            break
    return best


def shoot(random, luma):
    """Photograph a sharp patch again, blurred about half of the time."""
    light = (luma / 255) ** 2.2
    # Lamps are far brighter than the photo can show, so they leave clear trails.
    light = light * (1 + (luma > random.uniform(225, 250)) * random.uniform(0, 1) ** 2 * 12)
    if random.random() < 0.5:
        light = light * random.uniform(0.12, 1)
    light = light.astype(np.float32)
    case = random.random()
    kernel = None
    if case < 0.42:
        kernel = camera_path(random, np.exp(random.uniform(np.log(7), np.log(70))))
    elif case < 0.52:
        kernel = lens_disc(np.exp(random.uniform(np.log(3), np.log(12))))
    elif case < 0.7:
        light = soften(random, light)
    if kernel is not None:
        light = cv2.filter2D(light, -1, kernel, borderType=cv2.BORDER_REFLECT)
    return finish(random, light[MARGIN:-MARGIN, MARGIN:-MARGIN]), kernel is not None


def make_patches(task):
    photos, seed, untouched = task
    random = np.random.default_rng(seed)
    cv2.setNumThreads(1)
    patches = []
    wide = PATCH + 2 * MARGIN
    while len(patches) < PER_PHOTO:
        luma = read_luma(photos[random.integers(len(photos))])
        if min(luma.shape) < PATCH:
            continue
        if random.random() < untouched:
            for _ in range(8):
                patch = crop(random, luma, PATCH)
                if sharpest_part(patch) >= 0.42:
                    patches.append((patch.clip(0, 255).round().astype(np.uint8), False))
                    break
            continue
        if sharpest_part(luma) < 0.58:
            continue
        scale = random.uniform(0.5, 1)
        luma = cv2.resize(luma, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        if min(luma.shape) <= wide:
            continue
        for _ in range(12):
            patch = crop(random, luma, wide)
            if sharpest_part(patch[MARGIN:-MARGIN, MARGIN:-MARGIN]) < 0.55:
                continue
            patches.append(shoot(random, patch))
            if len(patches) >= PER_PHOTO or random.random() < 0.5:
                break
    return patches[:PER_PHOTO]


def find_mistakes(task):
    """Patches that the model takes for blurred so far, although they are measurably sharp."""
    path, weights, sharp = task
    torch.set_num_threads(1)
    model = BlurModel().eval()
    model.load_state_dict(weights)
    luma = read_luma(path)
    if min(luma.shape) < PATCH:
        return []
    side = PATCH // 16
    with torch.no_grad():
        blur, weight = model(torch.from_numpy(luma)[None, None] / 255)
        scores = functional.avg_pool2d(blur * weight, side, 1) / (functional.avg_pool2d(weight, side, 1) + 0.5 / side ** 2)
    scores = scores[0, 0].numpy()
    patches = []
    for _ in range(3):
        row, column = np.unravel_index(scores.argmax(), scores.shape)
        if scores[row, column] < -1:
            break
        top, left = min(row * 16, luma.shape[0] - PATCH), min(column * 16, luma.shape[1] - PATCH)
        patch = luma[top:top + PATCH, left:left + PATCH]
        if sharpest_part(patch) >= sharp:
            patches.append((patch.clip(0, 255).round().astype(np.uint8), False))
        scores[max(0, row - 8):row + 9, max(0, column - 8):column + 9] = -99
    return patches


def collect(folder, name, pool, work, tasks):
    groups = pool.imap_unordered(work, tasks, chunksize=8)
    patches = [patch for group in groups for patch in group]
    np.save(folder / f"{name}.npy", np.stack([pixels for pixels, _ in patches]))
    np.save(folder / f"{name}-blurred.npy", np.array([blurred for _, blurred in patches], np.float32))
    print(f"{name}: {len(patches)} patches", flush=True)


def fit(folder, names, model, seconds, rate):
    pictures = [np.load(folder / f"{name}.npy", mmap_mode="r") for name in names]
    answers = np.concatenate([np.load(folder / f"{name}-blurred.npy") for name in names])
    places = [(group, index) for group, patches in enumerate(pictures) for index in range(len(patches))]
    random = np.random.default_rng(0)
    model.train()
    optimizer = torch.optim.AdamW(model.parameters(), rate, weight_decay=1e-3)
    started = monotonic()
    step = 0
    while (progress := (monotonic() - started) / seconds) < 1:
        step += 1
        for group in optimizer.param_groups:
            group["lr"] = rate * min(1, step / 200) * (0.5 + 0.5 * np.cos(np.pi * progress)) + 1e-5
        chosen = np.sort(random.integers(0, len(places), 64))
        batch = np.stack([pictures[places[i][0]][places[i][1]] for i in chosen])
        patches = torch.from_numpy(batch).float()[:, None] / 255 * float(random.uniform(0.8, 1.1))
        for axis in (2, 3):
            if random.random() < 0.5:
                patches = patches.flip(axis)
        if random.random() < 0.5:
            patches = patches.transpose(2, 3)
        blur, weight = model(patches)
        guesses = (blur * weight).sum((1, 2, 3)) / (weight.sum((1, 2, 3)) + 0.5)
        loss = functional.binary_cross_entropy_with_logits(guesses, torch.from_numpy(answers[chosen]))
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        if step % 200 == 0:
            print(f"step {step}: loss {loss.item():.3f}", flush=True)
    model.eval()


def export(model, folder):
    draft = folder / "blur.onnx"
    torch.onnx.export(Tiles(model).eval(), torch.zeros(1, 1, 768, 1024), str(draft), dynamo=False, opset_version=17,
                      input_names=["luma"], output_names=["blur", "weight"],
                      dynamic_axes={"luma": {2: "height", 3: "width"}, "blur": {2: "rows", 3: "columns"},
                                    "weight": {2: "rows", 3: "columns"}})
    content = draft.read_bytes()
    output = MODELS / f"blur.{hashlib.sha256(content).hexdigest()[:8]}.onnx"
    output.write_bytes(content)
    print(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", type=Path)
    parser.add_argument("work", type=Path, help="Folder for the patches and weights. The patches take about 6 GB.")
    parser.add_argument("--more", type=Path, help="Folder of photos for the third round.")
    parser.add_argument("--patches", type=int, default=48000, help="Patches made for each round.")
    parser.add_argument("--seconds", type=int, nargs=3, default=(780, 1000, 1400), help="Training time of each round.")
    parser.add_argument("--weights", type=Path, help="Only build the model from weights that an earlier run saved.")
    args = parser.parse_args()
    args.work.mkdir(parents=True, exist_ok=True)
    model = BlurModel()
    if args.weights:
        model.load_state_dict(torch.load(args.weights))
        export(model, args.work)
        return
    photos = sorted(args.photos.glob("*.jpg"))

    def patch_tasks(paths, seed, untouched):
        return [(paths, (seed, part), untouched) for part in range(args.patches // PER_PHOTO)]

    with Pool() as pool:
        for name, seed in (("first", 1), ("second", 2)):
            collect(args.work, name, pool, make_patches, patch_tasks(photos, seed, 0.22))
    torch.manual_seed(0)
    fit(args.work, ["first"], model, args.seconds[0], 3e-3)
    with Pool() as pool:
        collect(args.work, "mistakes", pool, find_mistakes, [(photo, model.state_dict(), 0.5) for photo in photos])
    fit(args.work, ["first", "second", "mistakes"], model, args.seconds[1], 1e-3)
    if args.more:
        more = sorted(args.more.glob("*.jpg"))
        with Pool() as pool:
            collect(args.work, "more", pool, make_patches, patch_tasks(more, 3, 0.3))
            collect(args.work, "more-mistakes", pool, find_mistakes, [(photo, model.state_dict(), 0.6) for photo in more])
        fit(args.work, ["first", "second", "mistakes", "more", "more-mistakes"], model, args.seconds[2], 1e-3)
    torch.save(model.state_dict(), args.work / "blur.pt")
    export(model, args.work)


if __name__ == "__main__":
    main()
