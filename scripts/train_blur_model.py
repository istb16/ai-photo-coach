"""Train the bundled model that tells whether a photo is blurred.

It learns from small patches of sharp photos. Half of them are blurred along a random camera path, or out of focus, and
all get the noise, sharpening and compression of a phone photo. Patches of untouched photos teach it what fur, water or
an enlarged picture look like. In a second round it also learns from sharp patches that it took for blurred. A third
round repeats this with more of the photos that it still confused. The next rounds add photos that people really
shook, each with a sharp photo of the same scene, and longer blurs. The last round adds ordinary photos that turned out to
be blurred, and sharp ones that the model confused with them. It makes the model better at those but worse at the shaken
ones, so the result is a blend of the weights before and after it.
docs/verification/photo-review.md has the results.

`photos` is a folder of JPEG files, 1024 pixels on the longest side. The weights in use came from about 22,000 training
photos of Open Images, about half of them of nights, stages and neon signs. Their first round used only those. The rounds
took about an hour of training on four CPU cores, and another run gives other weights, so measure the result again.
The --more folder had about 9,500 photos: half of them cats, dogs and fur, and the rest candles, fires, fireworks,
lamps, moons, paintings and others. The last rounds used about 20,000 photos of both sorts, chosen again.

--shaken has the photos of RealBlur-J (Rim et al., CC BY 4.0), as scene001_1_blur.png and scene001_1_gt.png.
--phones has the Blur dataset (Kwentar, CC0), as motion_blurred__0_NAME.jpg, defocused_blurred__… and sharp__….
Only scenes with odd numbers are for training. Every fourth of those, and all even ones, are for measuring.
--picked has the training photos of Open Images that scripts/blur_photos.json lists, chosen by eye.

    python3 -m pip install numpy opencv-python-headless torch onnx
    python3 scripts/train_blur_model.py /tmp/night-photos /tmp/blur-training --more /tmp/fur-and-lights \
        --shaken /tmp/realblur --phones /tmp/blur-dataset --picked /tmp/picked
"""
import argparse
import hashlib
import json
from multiprocessing import Pool
from pathlib import Path
import re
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
WIDE_MARGIN = 84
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


def shoot(random, luma, margin):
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
        kernel = camera_path(random, np.exp(random.uniform(*np.log((7, 70) if margin == MARGIN else (9, 160)))))
    elif case < 0.52:
        kernel = lens_disc(np.exp(random.uniform(np.log(3), np.log(12))))
    elif case < 0.7:
        light = soften(random, light)
    if kernel is not None:
        light = cv2.filter2D(light, -1, kernel, borderType=cv2.BORDER_REFLECT)
    return finish(random, light[margin:-margin, margin:-margin]), kernel is not None


def make_patches(task):
    photos, seed, untouched, margin = task
    random = np.random.default_rng(seed)
    cv2.setNumThreads(1)
    patches = []
    wide = PATCH + 2 * margin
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
            if sharpest_part(patch[margin:-margin, margin:-margin]) < 0.55:
                continue
            patches.append(shoot(random, patch, margin))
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


def is_for_training(path):
    """Whether the number of the scene is one to learn from."""
    return int(re.search(r"(?:scene|__)(\d+)_", path.name)[1]) % 8 in (3, 5, 7)


def strength(luma):
    light = cv2.GaussianBlur(luma, (0, 0), 1)
    return np.abs(np.diff(light, axis=1)).mean() + np.abs(np.diff(light, axis=0)).mean()


def cut_shaken_pair(task):
    """The same places of a shaken photo and of the sharp one, some of them darker."""
    path, seed, varied = task
    random = np.random.default_rng(seed)
    cv2.setNumThreads(1)
    shaken, still = read_luma(path), read_luma(path.with_name(path.name.replace("_blur.", "_gt.")))
    # In some pairs, the camera hardly moved.
    visible = strength(shaken) / strength(still) < 0.92
    patches = []
    for _ in range(6):
        smaller = varied and random.random() < 0.7
        scale = random.uniform(0.42, 1) if smaller else random.choice([1, 1, random.uniform(0.6, 1)])
        pair = [cv2.resize(luma, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) for luma in (shaken, still)]
        height, width = pair[1].shape
        if min(height, width) < PATCH:
            continue
        places = [(random.integers(0, height - PATCH + 1), random.integers(0, width - PATCH + 1)) for _ in range(3)]
        top, left = max(places, key=lambda place: pair[1][place[0]:place[0] + PATCH, place[1]:place[1] + PATCH].std())
        for luma, blurred in zip(pair, (True, False)):
            patch = luma[top:top + PATCH, left:left + PATCH]
            if random.random() < (0.7 if varied else 0.35):
                patch = finish(random, ((patch / 255) ** 2.2 * random.uniform(0.3, 1)).astype(np.float32))
            if visible or not blurred:
                patches.append((patch.clip(0, 255).round().astype(np.uint8), blurred))
    return patches


def cut_phone_photo(task):
    path, seed, varied = task
    random = np.random.default_rng(seed)
    cv2.setNumThreads(1)
    luma = read_luma(path)
    blurred = not path.name.startswith("sharp")
    patches = []
    for _ in range(36 if varied else 14):
        scale = 1024 / max(luma.shape) * (np.exp(random.uniform(np.log(0.4), 0)) if varied else random.uniform(0.75, 1))
        small = cv2.resize(luma, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        if min(small.shape) < PATCH:
            continue
        patch = crop(random, small, PATCH)
        if not blurred and sharpest_part(patch) < 0.5:
            continue
        if random.random() < 0.6:
            patch = finish(random, ((patch / 255) ** 2.2 * random.uniform(0.1, 1)).astype(np.float32))
        patches.append((patch.clip(0, 255).round().astype(np.uint8), blurred))
    return patches


def cut_picked_photo(task):
    path, seed, blurred = task
    random = np.random.default_rng(seed)
    cv2.setNumThreads(1)
    luma = read_luma(path)
    patches = []
    for _ in range(34 if blurred else 12):
        scale = random.choice([1, random.uniform(0.6, 1)])
        small = cv2.resize(luma, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        if min(small.shape) < PATCH:
            continue
        patch = crop(random, small, PATCH)
        if random.random() < 0.45:
            patch = finish(random, ((patch / 255) ** 2.2 * random.uniform(0.3, 1)).astype(np.float32))
        patches.append((patch.clip(0, 255).round().astype(np.uint8), blurred))
    return patches


def collect(folder, name, pool, work, tasks):
    groups = pool.imap_unordered(work, tasks, chunksize=8)
    patches = [patch for group in groups for patch in group]
    np.save(folder / f"{name}.npy", np.stack([pixels for pixels, _ in patches]))
    np.save(folder / f"{name}-blurred.npy", np.array([blurred for _, blurred in patches], np.float32))
    print(f"{name}: {len(patches)} patches", flush=True)


def fit(folder, names, model, seconds, rate, shares=None):
    pictures = [np.load(folder / f"{name}.npy", mmap_mode="r") for name in names]
    answers = np.concatenate([np.load(folder / f"{name}-blurred.npy") for name in names])
    places = [(group, index) for group, patches in enumerate(pictures) for index in range(len(patches))]
    # Without shares, every patch is as likely as the others.
    if shares:
        chances = np.concatenate([np.full(len(patches), share / len(patches)) for share, patches in zip(shares, pictures)])
        chances = np.cumsum(chances / chances.sum())
    random = np.random.default_rng(0)
    model.train()
    optimizer = torch.optim.AdamW(model.parameters(), rate, weight_decay=1e-3)
    started = monotonic()
    step = 0
    while (progress := (monotonic() - started) / seconds) < 1:
        step += 1
        for group in optimizer.param_groups:
            group["lr"] = rate * min(1, step / 200) * (0.5 + 0.5 * np.cos(np.pi * progress)) + 1e-5
        chosen = np.sort(random.integers(0, len(places), 64) if not shares
                         else np.searchsorted(chances, random.random(64)).clip(0, len(places) - 1))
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
    parser.add_argument("--shaken", type=Path,
                        help="Folder of RealBlur for the last rounds, which also need --phones and --picked.")
    parser.add_argument("--phones", type=Path, help="Folder of the Blur dataset for the last rounds.")
    parser.add_argument("--picked", type=Path, help="Folder of the photos in blur_photos.json for the last rounds.")
    parser.add_argument("--patches", type=int, default=48000, help="Patches made for each round.")
    parser.add_argument("--seconds", type=int, nargs=8, default=(780, 1000, 1400, 420, 480, 700, 800, 900),
                        help="Training time of each round.")
    parser.add_argument("--weights", type=Path, help="Only build the model from weights that an earlier run saved.")
    args = parser.parse_args()
    args.work.mkdir(parents=True, exist_ok=True)
    model = BlurModel()
    if args.weights:
        model.load_state_dict(torch.load(args.weights))
        export(model, args.work)
        return
    photos = sorted(args.photos.glob("*.jpg"))

    def patch_tasks(paths, seed, untouched, margin=MARGIN):
        return [(paths, (seed, part), untouched, margin) for part in range(args.patches // PER_PHOTO)]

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
    if args.shaken and args.phones and args.picked:
        everything = photos + (more if args.more else [])
        shaken = [path for path in sorted(args.shaken.glob("*_blur.*")) if is_for_training(path)]
        phones = [path for path in sorted(args.phones.glob("*")) if is_for_training(path)]
        with Pool() as pool:
            for name, varied in (("", False), ("-varied", True)):
                collect(args.work, "shaken" + name, pool, cut_shaken_pair,
                        [(path, seed, varied) for seed, path in enumerate(shaken)])
                collect(args.work, "phones" + name, pool, cut_phone_photo,
                        [(path, seed, varied) for seed, path in enumerate(phones)])
            for name, seed in (("fifth", 5), ("sixth", 6)):
                collect(args.work, name, pool, make_patches, patch_tasks(everything, seed, 0.25))
            collect(args.work, "long", pool, make_patches, patch_tasks(everything, 7, 0.25, WIDE_MARGIN))
            for name, picked in json.loads((Path(__file__).parent / "blur_photos.json").read_text()).items():
                tasks = [(args.picked / f"{photo}.jpg", seed, name == "blurred") for seed, photo in enumerate(picked)]
                collect(args.work, f"picked-{name}", pool, cut_picked_photo, tasks)
        shares = {"shaken": 0.3, "phones": 0.08, "fifth": 0.26, "sixth": 0.26}
        fit(args.work, list(shares), model, args.seconds[3], 1e-3, list(shares.values()))
        for name, seconds in zip(("late-mistakes", "last-mistakes"), args.seconds[4:6]):
            with Pool() as pool:
                collect(args.work, name, pool, find_mistakes, [(photo, model.state_dict(), 0.55) for photo in everything])
            shares[name] = 0.1
            fit(args.work, list(shares), model, seconds, 1e-3, list(shares.values()))
        shares = {"shaken": 0.1, "shaken-varied": 0.12, "phones-varied": 0.22, "long": 0.24, "fifth": 0.08, "sixth": 0.1,
                  "late-mistakes": 0.07, "last-mistakes": 0.07}
        fit(args.work, list(shares), model, args.seconds[6], 1.5e-3, list(shares.values()))
        before = {name: value.clone() for name, value in model.state_dict().items()}
        shares |= {"picked-blurred": 0.2, "picked-sharp": 0.05}
        fit(args.work, list(shares), model, args.seconds[7], 1.5e-3, list(shares.values()))
        model.load_state_dict({name: torch.lerp(before[name], value, 0.3) if value.is_floating_point() else value
                               for name, value in model.state_dict().items()})
    torch.save(model.state_dict(), args.work / "blur.pt")
    export(model, args.work)


if __name__ == "__main__":
    main()
