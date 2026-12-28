"""Fit the weights in prototype/plush-finder.js, which tell a plush toy from the 80 class scores of the detector.

Run this again after replacing the detection model. The photos come from the training part of Open Images: marked
dolls and teddy bears, and photos of people and other things without them. They are only read here, and stay outside
the repository. Photos listed in the --skip file, one ID per line, are left out, to keep them for checking the result.

    python3 -m pip install numpy scipy pillow onnxruntime
    python3 scripts/fit_plush_weights.py /tmp/plush-photos
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
from pathlib import Path
import random
from urllib.request import urlopen, urlretrieve

import numpy as np
from PIL import Image
import onnxruntime
from scipy.optimize import minimize

MODEL = Path(__file__).resolve().parents[1] / "prototype/models/nanodet-plus-416.56eaa98f.onnx"
BOXES = "https://storage.googleapis.com/openimages/v6/oidv6-train-annotations-bbox.csv"
IMAGES = "https://open-images-dataset.s3.amazonaws.com/train"
TOYS = {"/m/0167gd", "/m/0kmg4"}  # doll, teddy bear
PEOPLE = {"/m/01g317", "/m/04yx4", "/m/03bt1vf", "/m/05r655", "/m/01bl7v"}
# Toy, sculpture, bronze sculpture, snowman and balloon may look like a plush toy without being marked as one.
UNCLEAR = {"/m/0138tl", "/m/06msq", "/m/01yx86", "/m/0152hh", "/m/01j51"}
SIZE = 416
STRIDES = (8, 16, 32, 64)
# These match prototype/plush-finder.js.
SURROUNDINGS = (13, 56, 57, 59, 60, 61, 62, 69, 71, 72)
ANIMALS = range(14, 24)
SMALLEST_SCORE = 0.1
MOST_CANDIDATES = 14


def read_boxes():
    """Boxes of toys, and which photos have people or something unclear. Reading the 2 GB table takes about a minute."""
    toys, people, unclear, seen = defaultdict(list), set(), set(), set()
    with urlopen(BOXES) as response:
        table = csv.reader(line.decode("ascii") for line in response)
        column = {name: index for index, name in enumerate(next(table))}
        image, label, group, drawing = (column[name] for name in ("ImageID", "LabelName", "IsGroupOf", "IsDepiction"))
        sides = [column[name] for name in ("XMin", "YMin", "XMax", "YMax")]
        for row in table:
            seen.add(row[image])
            if row[label] in TOYS:
                toys[row[image]].append(([float(row[side]) for side in sides], row[group] == "1" or row[drawing] == "1"))
            if row[label] in PEOPLE:
                people.add(row[image])
            if row[label] in UNCLEAR or row[drawing] == "1":
                unclear.add(row[image])
    clear = seen - unclear - set(toys)
    return toys, sorted(clear & people), sorted(clear - people)


def shared_area(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def area(box):
    return (box[2] - box[0]) * (box[3] - box[1])


def overlap(a, b):
    shared = shared_area(a, b)
    return shared / max(1e-9, area(a) + area(b) - shared)


def grid_points():
    points = []
    for stride in STRIDES:
        grid = -(-SIZE // stride)
        points += [(index % grid * stride, index // grid * stride, stride) for index in range(grid * grid)]
    return np.array(points, float)


POINTS = grid_points()


def detect(session, path):
    """Return the class scores and the boxes, as shares of the photo, of every place the model looks at."""
    with Image.open(path) as source:
        photo = source.convert("RGB")
    photo.thumbnail((SIZE, SIZE))
    x, y = (SIZE - photo.width) // 2, (SIZE - photo.height) // 2
    frame = Image.new("RGB", (SIZE, SIZE))
    frame.paste(photo, (x, y))
    pixels = np.asarray(frame, np.float32)[:, :, ::-1]
    pixels = (pixels - np.float32([103.53, 116.28, 123.675])) / np.float32([57.375, 57.12, 58.395])
    [[rows]] = session.run(None, {session.get_inputs()[0].name: pixels.transpose(2, 0, 1)[None]})
    bins = rows[:, 80:].reshape(-1, 4, 8)
    shares = np.exp(bins - bins.max(axis=2, keepdims=True))
    sides = (shares * np.arange(8)).sum(axis=2) / shares.sum(axis=2) * POINTS[:, 2:]
    corners = np.concatenate([POINTS[:, :2] - sides[:, :2], POINTS[:, :2] + sides[:, 2:]], axis=1)
    boxes = (corners - [x, y, x, y]) / [photo.width, photo.height, photo.width, photo.height]
    return rows[:, :80].astype(float), boxes.clip(0, 1)


def candidates(scores, boxes):
    things = np.delete(scores, SURROUNDINGS, axis=1).max(axis=1)
    living = scores[:, 0] + scores[:, 77] + scores[:, ANIMALS].sum(axis=1)
    strength = things + 0.5 * np.minimum(living, 1)
    width, height = boxes[:, 2] - boxes[:, 0], boxes[:, 3] - boxes[:, 1]
    large = (width >= 0.045) & (height >= 0.045) & (width * height >= 0.006)
    picked = []
    for row in np.argsort(-strength):
        if strength[row] < SMALLEST_SCORE or len(picked) == MOST_CANDIDATES:
            break
        if large[row] and all(overlap(boxes[row], boxes[other]) <= 0.5 for other in picked):
            picked.append(row)
    return picked


def examples(session, path, toys):
    """Return class scores and whether they belong to a toy, without the places where that is unclear."""
    try:
        scores, boxes = detect(session, path)
    except OSError:
        return []
    found = []
    for row in candidates(scores, boxes):
        box = boxes[row]
        single = max((overlap(box, toy) for toy, uncountable in toys if not uncountable), default=0)
        in_group = any(shared_area(box, toy) > 0.4 * area(box) for toy, uncountable in toys if uncountable)
        if single >= 0.5 or (single <= 0.35 and not in_group):
            found.append((scores[row].copy(), single >= 0.5))
    return found


def logit(scores):
    scores = scores.clip(0.001, 0.999)
    return np.log(scores / (1 - scores))


def fit(inputs, targets):
    """Logistic regression with a small penalty on the weights of the standardized inputs."""
    middle, spread = inputs.mean(axis=0), inputs.std(axis=0) + 1e-6
    inputs = (inputs - middle) / spread

    def loss(weights):
        values = inputs @ weights[:-1] + weights[-1]
        error = 1 / (1 + np.exp(-values)) - targets
        gradient = np.append(inputs.T @ error / len(targets) + 6e-4 * weights[:-1], error.mean())
        return (np.logaddexp(0, values) - targets * values).mean() + 3e-4 * (weights[:-1] ** 2).sum(), gradient

    weights = minimize(loss, np.zeros(inputs.shape[1] + 1), jac=True, method="L-BFGS-B", options={"maxiter": 300}).x
    return weights[:-1] / spread, weights[-1] - (weights[:-1] / spread * middle).sum()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path, help="where to keep the photos, outside the repository")
    parser.add_argument("--skip", type=Path, help="a file with the IDs of photos to leave out")
    args = parser.parse_args()
    skipped = set(args.skip.read_text().split()) if args.skip else set()
    toys, people, others = read_boxes()
    pick = random.Random(1)
    chosen = []
    for images, count in ((sorted(toys), 3500), (people, 1800), (others, 900)):
        images = [image for image in images if image not in skipped]
        chosen += pick.sample(images, min(count, len(images)))
    args.folder.mkdir(parents=True, exist_ok=True)

    def download(image):
        path = args.folder / f"{image}.jpg"
        if not path.exists():
            urlretrieve(f"{IMAGES}/{image}.jpg", path)

    with ThreadPoolExecutor(24) as pool:
        list(pool.map(download, chosen))
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1
    session = onnxruntime.InferenceSession(MODEL, options)
    with ThreadPoolExecutor() as pool:
        found = pool.map(lambda image: examples(session, args.folder / f"{image}.jpg", toys.get(image, [])), chosen)
        scores, targets = zip(*(example for photo in found for example in photo))
    weights, bias = fit(logit(np.array(scores)), np.array(targets, float))
    print(f"{len(chosen)} photos, {len(targets)} candidates, {sum(targets)} toys")
    print(f"const bias = {bias:.2f};\nconst weights = [")
    for start in range(0, 80, 10):
        print("  " + " ".join(f"{weight:.2f}," for weight in weights[start:start + 10]))
    print("];")


if __name__ == "__main__":
    main()
