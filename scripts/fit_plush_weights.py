"""Fit the weights in prototype/plush-finder.js, which tell a plush toy from the 80 class scores of the detector.

Run this again after replacing the detection model. The photos come from the training part of Open Images: marked
dolls and teddy bears, and photos of people and other things without them. They are only read here, and stay outside
the repository. Photos listed in the --skip file, one ID per line, are left out, to keep them for checking the result.

Open Images has few of the dolls that people take to cafes, so add photos of those with --more, a CSV file without a
header. Each row is one toy: the path of the photo from the folder of the file, then left, top, right and bottom as
shares of the photo, and 1 for a box around toys too many to count, or 0. The weights in use were fitted with 253 such
photos from public posts, which are not kept.

    python3 -m pip install numpy scipy pillow onnxruntime
    python3 scripts/fit_plush_weights.py /tmp/plush-photos --more /tmp/own-photos/toys.csv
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

MODEL = Path(__file__).resolve().parents[1] / "prototype/models/nanodet-plus-416.32998c7c.onnx"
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
SHARED_PART = 0.7
NOTHING = -6
# One added photo counts as much as this many of Open Images.
ADDED_WEIGHT = 20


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
    [[rows]] = session.run(["output"], {session.get_inputs()[0].name: pixels.transpose(2, 0, 1)[None]})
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
    """Return the logits and boxes of the candidates, and whether each is a toy, or None where that is unclear."""
    try:
        scores, boxes = detect(session, path)
    except OSError:
        return None
    rows = candidates(scores, boxes)
    if not rows:
        return None
    answers = []
    for box in boxes[rows]:
        single = max((overlap(box, toy) for toy, uncountable in toys if not uncountable), default=0)
        in_group = any(shared_area(box, toy) > 0.4 * area(box) for toy, uncountable in toys if uncountable)
        answers.append(True if single >= 0.5 else False if single <= 0.35 and not in_group else None)
    return logit(scores[rows]), boxes[rows], answers


def with_inside(values, boxes):
    """Add the highest value among the smaller boxes inside each box."""
    inside = [max((value for value, other in zip(values, boxes)
                   if area(other) < area(box) and shared_area(box, other) >= SHARED_PART * area(other)), default=NOTHING)
              for box in boxes]
    return np.column_stack([values, inside])


def logit(scores):
    scores = scores.clip(0.001, 0.999)
    return np.log(scores / (1 - scores))


def fit(inputs, targets, importance):
    """Logistic regression with a small penalty on the weights of the standardized inputs."""
    importance = importance / importance.sum()
    middle = importance @ inputs
    spread = np.sqrt(importance @ (inputs - middle) ** 2) + 1e-6
    inputs = (inputs - middle) / spread

    def loss(weights):
        values = inputs @ weights[:-1] + weights[-1]
        error = importance * (1 / (1 + np.exp(-values)) - targets)
        gradient = np.append(inputs.T @ error + 6e-4 * weights[:-1], error.sum())
        cost = importance @ (np.logaddexp(0, values) - targets * values)
        return cost + 3e-4 * (weights[:-1] ** 2).sum(), gradient

    weights = minimize(loss, np.zeros(inputs.shape[1] + 1), jac=True, method="L-BFGS-B", options={"maxiter": 300}).x
    return weights[:-1] / spread, weights[-1] - (weights[:-1] / spread * middle).sum()


def read_added(path):
    toys = defaultdict(list)
    if path:
        with path.open(newline="") as rows:
            for photo, *box, uncountable in csv.reader(rows):
                toys[path.parent / photo].append(([float(side) for side in box], uncountable == "1"))
    return toys


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path, help="where to keep the photos, outside the repository")
    parser.add_argument("--skip", type=Path, help="a file with the IDs of photos to leave out")
    parser.add_argument("--more", type=Path, help="a CSV file with the toys in photos of your own")
    args = parser.parse_args()
    added = read_added(args.more)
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
    photos = [(args.folder / f"{image}.jpg", toys.get(image, []), 1) for image in chosen]
    photos += [(path, boxes, ADDED_WEIGHT) for path, boxes in added.items()]
    with ThreadPoolExecutor() as pool:
        found = list(pool.map(lambda photo: examples(session, photo[0], photo[1]), photos))
    found = [(*example, photo[2]) for example, photo in zip(found, photos) if example]
    clear = np.array([answer is not None for _, _, answers, _ in found for answer in answers])
    targets = np.array([answer is True for _, _, answers, _ in found for answer in answers], float)[clear]
    importance = np.array([weight for _, _, answers, weight in found for _ in answers], float)[clear]
    weights, bias = fit(np.concatenate([values for values, *_ in found])[clear], targets, importance)
    pairs = np.concatenate([with_inside(values @ weights + bias, boxes) for values, boxes, *_ in found])
    (own, inside), rest = fit(pairs[clear], targets, importance)
    print(f"{len(photos)} photos, {len(targets)} candidates, {targets.sum():.0f} toys")
    # Scale the weights, so that the certainty is the weighted sum plus a share of the highest sum inside. That share
    # counts `rest` a second time, which is too little to matter.
    print(f"const bias = {bias * own + rest:.2f};")
    print(f"const insideShare = {inside / own:.3f};\nconst nothingInside = {NOTHING * own + rest:.2f};")
    print("const weights = [")
    for start in range(0, 80, 10):
        print("  " + " ".join(f"{weight:.2f}," for weight in weights[start:start + 10] * own))
    print("];")


if __name__ == "__main__":
    main()
