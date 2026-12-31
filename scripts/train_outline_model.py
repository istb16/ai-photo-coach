"""Train the bundled model that outlines what stands out in a photo, without naming it.

It learns from photos of Open Images with one main subject, or several of the same sort, and from the outlines that Open
Images has for them. The outline includes what someone holds, and the plate below the food. Few plates have an outline
there, so for some photos of served food, an ellipse in the box of the plate stands in for it. A tenth of the time, it
gets a view without a subject, and learns to outline nothing. The photos are listed there as CC BY 2.0, and the
outlines, boxes and names as CC BY 4.0.
The network is a small U-Net of MobileNet blocks that starts from random numbers.
docs/verification/live-composition.md has the results.

`folder` keeps the downloaded lists, outlines and prepared photos, about 14 GB. The weights in use came from about five
hours on four CPU cores, in four runs that each went on from the one before: 135 minutes with a simpler choice of photos,
45 with views, 90 with the photos chosen here, and 35 with the plates. This script does it in one run, which gives other
weights, so measure the result again.

    python3 -m pip install numpy opencv-python-headless torch onnx
    python3 scripts/train_outline_model.py /tmp/outlines
"""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import csv
import hashlib
from pathlib import Path
import random
from time import monotonic
from urllib.request import urlopen, urlretrieve
from zipfile import ZipFile

import cv2
import numpy as np
import onnx
import torch
from torch import nn
from torch.nn import functional

from build_detection_model import halve_weights

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
SOURCE = "https://storage.googleapis.com/openimages"
IMAGES = "https://open-images-dataset.s3.amazonaws.com/train"
PEOPLE = {"Person", "Man", "Woman", "Girl", "Boy"}
# Parts and surroundings, which are not what a photo is about.
SKIPPED = {f"Human {part}" for part in (
    "face", "head", "hair", "arm", "hand", "leg", "eye", "nose", "mouth", "ear", "body", "foot")} | {
    "Clothing", "Tree", "House", "Building", "Skyscraper", "Tower", "Castle", "Window", "Door", "Wheel", "Tire",
    "Footwear", "Jeans", "Suit", "Dress", "Shirt", "Trousers", "Shorts", "Jacket", "Miniskirt", "Hat", "Tie", "Glasses",
    "Sunglasses", "Swimwear", "Table", "Billboard", "Poster", "Picture frame", "Curtain", "Stairs", "Street light",
    "Traffic sign", "Office building", "Lighthouse", "Fountain", "Convenience store", "Swimming pool", "Bookcase",
    "Shelf", "Cupboard", "Cabinetry", "Countertop"}
# A view has nothing but these, and no building that could be its subject.
SCENERY = {"Tree", "House", "Building", "Window", "Door", "Plant", "Skyscraper", "Street light"}
PETS = {"Dog", "Cat", "Horse", "Bird", "Duck", "Sheep", "Cattle", "Goat", "Teddy bear", "Doll", "Toy"}
FOOD = {"Food", "Fruit", "Vegetable", "Cake", "Dessert", "Pizza", "Bread", "Sandwich", "Hamburger", "Salad", "Sushi",
        "Pasta", "Pastry", "Cookie", "Doughnut", "Ice cream", "Seafood", "Fast food", "Snack", "French fries",
        "Baked goods", "Tart", "Pancake", "Muffin", "Croissant", "Strawberry", "Tomato", "Orange", "Apple", "Banana"}
SERVED = FOOD | {"Egg (Food)", "Shrimp", "Cheese", "Submarine sandwich", "Waffle", "Taco", "Burrito", "Guacamole",
                 "Bagel", "Common fig", "Broccoli", "Carrot"}
PLATES = {"Plate", "Bowl", "Platter", "Mixing bowl"}
DISHES = PLATES | {"Tableware", "Saucer", "Wine glass", "Drinking straw", "Coffee cup", "Mug"}
PHOTOS, VIEWS = 40000, 4000  # Before the photos without all outlines are left out, which leaves about 30,000.
VIEW_SHARE, PLATE_SHARE = 0.1, 0.08
MOST_PEOPLE, MOST_OF_A_KIND = 12000, 900
PARTS = "01234567"  # The outlines come in 16 files. These are enough.
KEPT, SIZE = 192, 160
BATCH, RATE = 32, 3e-3
# Makes the edges as clear as the limits in prototype/ expect. Which side a pixel is on stays the same.
SHARPER = 2.5
MEANS = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1)
DEVIATIONS = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1)


def fetch(folder, path):
    file = folder / path.split("/")[-1]
    if not file.exists():
        urlretrieve(f"{SOURCE}/{path}", file)
    return file


def read_names(folder):
    with fetch(folder, "v5/class-descriptions-boxable.csv").open() as file:
        return dict(csv.reader(file))


def measure_area(box):
    left, right, top, bottom = box
    return (right - left) * (bottom - top)


def measure_shared(a, b):
    return max(0, min(a[1], b[1]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[2], b[2]))


def is_central(box, across, down):
    return abs((box[0] + box[1]) / 2 - 0.5) <= across and abs((box[2] + box[3]) / 2 - 0.5) <= down


def find_sort(name):
    return next((sort for sort in (PEOPLE, PETS, FOOD) if name in sort), {name})


def read_boxes(folder, photos):
    """The boxes of the given photos and of all photos with a plate, and the photos of views."""
    names = read_names(folder)
    boxes, views, others = defaultdict(list), set(), set()
    file = fetch(folder, "v6/oidv6-train-annotations-bbox.csv")
    with file.open() as lines:
        served = {row[0] for row in csv.reader(lines) if names.get(row[2]) in PLATES}
    with file.open() as lines:
        for row in csv.DictReader(lines):
            photo, name = row["ImageID"], names[row["LabelName"]]
            box = [float(row[side]) for side in ("XMin", "XMax", "YMin", "YMax")]
            cut, group, drawing = (row[mark] == "1" for mark in ("IsTruncated", "IsGroupOf", "IsDepiction"))
            if photo in photos or photo in served:
                boxes[photo].append((name, box, cut, group, drawing))
            is_subject = name not in {"Tree", "Plant"} and 0.1 < measure_area(box) < 0.6 and not cut and not group
            (others if name not in SCENERY or is_subject else views).add(photo)
    return boxes, sorted(views - others)


def choose(folder):
    """The photos, each with the files of the outlines that together make its subject, and all outlined boxes."""
    csv.field_size_limit(10 ** 9)
    names = read_names(folder)
    things = defaultdict(list)
    with fetch(folder, "v5/train-annotations-object-segmentation.csv").open() as file:
        for mask, photo, label, _, *sides in csv.reader(file):
            if photo[0] in PARTS and len(photo) == 16:
                things[photo].append((names.get(label, label), [float(side) for side in sides[:4]], mask))
    found = []
    for photo, marked in things.items():
        name, main, _ = max(marked, key=lambda thing: measure_area(thing[1]))
        area = measure_area(main)
        if not 0.03 < area < 0.95 or name in SKIPPED or not is_central(main, 0.33, 0.36):
            continue
        subject = []
        for other, box, mask in marked:
            size, shared = measure_area(box), measure_shared(box, main)
            alike = other in find_sort(name) and size >= 0.08 * area
            below = other in DISHES and name in FOOD and shared > 0.6 * area
            held = size >= 0.01 * area and shared > 0.7 * size
            if other not in SKIPPED and (alike or size >= 0.4 * area or below or held):
                subject.append(mask)
        if len(subject) <= 12:
            found.append((photo, name, main, subject, [box for _, box, _ in marked]))
    random.Random(5).shuffle(found)
    counts, chosen = Counter(), []
    for thing in found:
        name = "Person" if thing[1] in PEOPLE else thing[1]
        if counts[name] < (MOST_PEOPLE if name == "Person" else MOST_OF_A_KIND):
            counts[name] += 1
            chosen.append(thing)
    return chosen[:PHOTOS]


def is_complete(name, main, outlined, boxes):
    """Whether everything like the subject has an outline. Without one, the network would learn to leave it out."""
    for other, box, _, group, drawing in boxes:
        size = measure_area(box)
        alike = other in find_sort(name) and size >= 0.12 * measure_area(main)
        plate = name in FOOD and other in DISHES and size > 0.5 * measure_area(main)
        if drawing:
            return False
        if alike or plate:
            shares = [measure_shared(box, mask) / (size + measure_area(mask) - measure_shared(box, mask)) for mask in outlined]
            if group or max(shares) < 0.6:
                return False
    return True


def find_plate(boxes):
    """The plate that is what the photo is about, or None."""
    boxes = [thing for thing in boxes if thing[0] in PLATES | SERVED | PEOPLE]
    plates = [(box, cut, group) for name, box, cut, group, _ in boxes if name in PLATES]
    if not plates or any(drawing for *_, drawing in boxes):
        return None
    plate, cut, group = max(plates, key=lambda plate: measure_area(plate[0]))
    area = measure_area(plate)
    edges = sum((plate[0] < 0.01, plate[1] > 0.99, plate[2] < 0.01, plate[3] > 0.99))
    if not 0.1 < area < 0.97 or group or not is_central(plate, 0.35, 0.35) or cut and edges > 1:
        return None
    sizes = [(name, measure_area(box), measure_shared(box, plate)) for name, box, *_ in boxes]
    served = any(name in SERVED and size > 0.07 * area and shared > 0.8 * size for name, size, shared in sizes)
    beside = any(size > 0.6 * area and shared < 0.6 * size for _, size, shared in sizes)
    return (plate, cut) if served and not beside else None


def draw_plate(plate, cut):
    left, right, top, bottom = plate
    width, height = right - left, bottom - top
    if cut:  # It goes on outside the photo.
        if left < 0.01:
            left -= 0.12 * width
        elif right > 0.99:
            right += 0.12 * width
        elif top < 0.01:
            top -= 0.12 * height
        elif bottom > 0.99:
            bottom += 0.12 * height
    places = (np.arange(KEPT) + 0.5) / KEPT
    across = np.abs((places - (left + right) / 2) / ((right - left) / 2)) ** 2.15
    down = np.abs((places - (top + bottom) / 2) / ((bottom - top) / 2)) ** 2.15
    return np.clip((1.02 - across[None] - down[:, None]) * 12 + 0.5, 0, 1)


def prepare(work):
    photo, masks, plate = work
    try:
        data = np.frombuffer(urlopen(f"{IMAGES}/{photo}.jpg", timeout=30).read(), np.uint8)
    except OSError:
        return None
    colors = cv2.imdecode(data, cv2.IMREAD_REDUCED_COLOR_2)[:, :, ::-1]
    outline = draw_plate(*plate) if plate else np.zeros((KEPT, KEPT), np.float32)
    for mask in masks:
        shape = cv2.imdecode(np.frombuffer(mask, np.uint8), cv2.IMREAD_GRAYSCALE) > 127
        outline = np.maximum(outline, cv2.resize(shape.astype(np.float32), (KEPT, KEPT), interpolation=cv2.INTER_AREA))
    return cv2.resize(colors, (KEPT, KEPT), interpolation=cv2.INTER_AREA), (outline * 255).astype(np.uint8)


def read_photos(folder):
    file = folder / "photos.npz"
    if not file.exists():
        folder.mkdir(parents=True, exist_ok=True)
        archives = {part: ZipFile(fetch(folder, f"v5/train-masks/train-masks-{part}.zip")) for part in PARTS}
        chosen = choose(folder)
        boxes, views = read_boxes(folder, {photo for photo, *_ in chosen})
        random.Random(9).shuffle(views)
        plates = {photo: plate for photo, marked in boxes.items() if (plate := find_plate(marked))}
        work = {
            "photo": [(photo, [archives[photo[0]].read(mask) for mask in subject], None)
                      for photo, name, main, subject, outlined in chosen if is_complete(name, main, outlined, boxes[photo])],
            "view": [(photo, [], None) for photo in views[:VIEWS]],
            "plate": [(photo, [], plate) for photo, plate in plates.items()]}
        ready = {}
        with ProcessPoolExecutor(20) as pool:
            for sort, items in work.items():
                pairs = [pair for pair in pool.map(prepare, items, chunksize=16) if pair]
                ready[f"{sort}s"] = np.stack([photo for photo, _ in pairs])
                ready[f"{sort}_outlines"] = np.stack([outline for _, outline in pairs])
                print(f"{len(pairs)} {sort}s", flush=True)
        np.savez(file, **ready)
    data = np.load(file)
    return [(data[f"{sort}s"], data[f"{sort}_outlines"]) for sort in ("photo", "view", "plate")]


class Layer(nn.Sequential):
    def __init__(self, inputs, outputs, size=1, stride=1, groups=1, active=True):
        super().__init__(nn.Conv2d(inputs, outputs, size, stride, size // 2, groups=groups, bias=False),
                         nn.BatchNorm2d(outputs), nn.Hardswish() if active else nn.Identity())


class Attention(nn.Module):
    """Strengthens the channels that matter in this photo."""

    def __init__(self, channels):
        super().__init__()
        self.a = nn.Conv2d(channels, channels // 4, 1)
        self.b = nn.Conv2d(channels // 4, channels, 1)

    def forward(self, values):
        return values * functional.hardsigmoid(self.b(functional.relu(self.a(values.mean((2, 3), keepdim=True)))))


class Block(nn.Module):
    def __init__(self, inputs, outputs, stride=1, wider=3, size=3, attention=False):
        super().__init__()
        hidden = inputs * wider
        self.m = nn.Sequential(Layer(inputs, hidden), Layer(hidden, hidden, size, stride, hidden),
                               Attention(hidden) if attention else nn.Identity(), Layer(hidden, outputs, active=False))
        self.adds = stride == 1 and inputs == outputs

    def forward(self, values):
        return values + self.m(values) if self.adds else self.m(values)


class OutlineModel(nn.Module):
    """From a photo of 160 pixels a side to a grid of 80 cells a side, coarser ones first."""

    def __init__(self):
        super().__init__()

        def stage(inputs, outputs, count, *shape):
            more = [Block(outputs, outputs, 1, 3, *shape) for _ in range(count - 1)]
            return nn.Sequential(Block(inputs, outputs, 2, 4, *shape), *more)

        self.d0 = nn.Sequential(Layer(3, 16, 3, 2), Block(16, 16, 1, 1))
        self.d1 = stage(16, 24, 3)
        self.d2 = stage(24, 40, 3, 5, True)
        self.d3 = stage(40, 80, 5, 5, True)
        self.d4 = stage(80, 128, 4, 5, True)
        self.u = nn.ModuleList([
            nn.Sequential(Layer(below + beside, outputs), Layer(outputs, outputs, 3, 1, outputs), Layer(outputs, outputs),
                          Layer(outputs, outputs, 5, 1, outputs), Layer(outputs, outputs))
            for below, beside, outputs in ((128, 80, 80), (80, 40, 48), (48, 24, 32), (32, 16, 24))])
        self.h = nn.ModuleList([nn.Conv2d(channels, 1, 1) for channels in (80, 48, 32, 24)])

    def forward(self, photo):
        seen = []
        for down in (self.d0, self.d1, self.d2, self.d3, self.d4):
            photo = down(photo)
            seen.append(photo)
        grids = []
        for up, head, beside in zip(self.u, self.h, seen[-2::-1]):
            photo = up(torch.cat([functional.interpolate(photo, scale_factor=2, mode="bilinear"), beside], 1))
            grids.append(head(photo))
        return grids


class Shares(nn.Module):
    """What the app runs: how much each pixel belongs to the subject, from 0 to 1."""

    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, photo):
        grid = functional.interpolate(self.model(photo)[-1], scale_factor=2, mode="bilinear")
        return torch.sigmoid(SHARPER * grid)


def vary(pick, photo, outline):
    """A random part that keeps most of the subject, mirrored half of the time, in other light."""
    rows, columns = np.where(outline > 127)
    width = int(KEPT * (1 - 0.45 * pick.random() ** 1.5))
    height = int(np.clip(width * pick.uniform(0.75, 1.3), 90, KEPT))
    for _ in range(6):
        top, left = pick.integers(0, KEPT - height + 1), pick.integers(0, KEPT - width + 1)
        inside = (rows >= top) & (rows < top + height) & (columns >= left) & (columns < left + width)
        if not len(rows) or inside.mean() > 0.75:
            break
    else:
        top, left, height, width = 0, 0, KEPT, KEPT
    photo, outline = (
        cv2.resize(picture[top:top + height, left:left + width], (SIZE, SIZE),
                   interpolation=cv2.INTER_AREA if width > SIZE else cv2.INTER_LINEAR) for picture in (photo, outline))
    if pick.random() < 0.5:
        photo, outline = photo[:, ::-1], outline[:, ::-1]
    if pick.random() < 0.1:
        photo = np.repeat(photo.mean(2, keepdims=True), 3, 2)
    photo = (photo.astype(np.float32) - 128) * pick.uniform(0.7, 1.3) + 128 + pick.uniform(-30, 30) + pick.uniform(-15, 15, 3)
    return photo.clip(0, 255).astype(np.uint8), outline


class Photos(torch.utils.data.IterableDataset):
    def __init__(self, sorts):
        self.sorts = sorts

    def __iter__(self):
        pick = np.random.default_rng()
        while True:
            photos, outlines = self.sorts[pick.choice(3, p=(1 - VIEW_SHARE - PLATE_SHARE, VIEW_SHARE, PLATE_SHARE))]
            index = pick.integers(len(photos))
            pair = photos[index], outlines[index]
            photo, outline = vary(pick, *pair)
            yield torch.from_numpy(photo.transpose(2, 0, 1).copy()), torch.from_numpy(outline.copy())[None]


def measure_loss(grids, outlines):
    """How wrong each pixel is, most of all along the edge, and how little the areas overlap."""
    loss = 0
    for weight, grid in zip((0.2, 0.3, 0.5, 1), grids):
        wanted = functional.interpolate(outlines, grid.shape[2:], mode="area")
        shares = torch.sigmoid(grid)
        edge = 1 + 3 * (functional.avg_pool2d(wanted, 7, 1, 3) - wanted).abs()
        both = (shares * wanted).sum((1, 2, 3))
        either = (shares + wanted).sum((1, 2, 3)) - both
        wrong = functional.binary_cross_entropy_with_logits(grid, wanted, reduction="none") * edge
        loss = loss + weight * (wrong.mean() + (1 - (both + 1) / (either + 1)).mean())
    return loss


def train(photos, minutes):
    model = OutlineModel().to(memory_format=torch.channels_last)
    average = {name: value.clone() for name, value in model.state_dict().items()}
    optimizer = torch.optim.AdamW(model.parameters(), RATE, weight_decay=0.02)
    batches = iter(torch.utils.data.DataLoader(Photos(photos), BATCH, num_workers=1, prefetch_factor=8))
    started, step = monotonic(), 0
    while (done := (monotonic() - started) / 60 / minutes) < 1:
        for group in optimizer.param_groups:
            group["lr"] = RATE * min(1, step / 300) * (0.01 + 0.99 * (1 + np.cos(np.pi * done)) / 2)
        colors, wanted = next(batches)
        colors = ((colors.float() / 255 - MEANS) / DEVIATIONS).contiguous(memory_format=torch.channels_last)
        loss = measure_loss(model(colors), wanted.float() / 255)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 5)
        optimizer.step()
        step += 1
        kept = min(0.998, step / (step + 10))
        for name, value in model.state_dict().items():
            if value.is_floating_point():
                average[name].lerp_(value, 1 - kept)
            else:
                average[name].copy_(value)
        if step % 200 == 0:
            print(f"{step} steps, {done:.0%}, loss {loss.item():.3f}", flush=True)
    return average


def save(weights):
    model = OutlineModel()
    model.load_state_dict(weights)
    file = MODELS / "outline.new.onnx"
    torch.onnx.export(Shares(model).eval(), torch.zeros(1, 3, SIZE, SIZE), str(file), input_names=["photo"],
                      output_names=["shares"], opset_version=18, dynamo=False)
    graph = onnx.load(file)
    halve_weights(graph)
    onnx.checker.check_model(graph)
    data = graph.SerializeToString()
    file.unlink()
    digest = hashlib.sha256(data).hexdigest()
    for old in MODELS.glob("outline.*.onnx"):
        old.unlink()
    (MODELS / f"outline.{digest[:8]}.onnx").write_bytes(data)
    print(f"outline.{digest[:8]}.onnx: {len(data)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--minutes", type=float, default=300)
    args = parser.parse_args()
    save(train(read_photos(args.folder), args.minutes))


if __name__ == "__main__":
    main()
