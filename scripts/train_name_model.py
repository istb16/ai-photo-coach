"""Train the bundled model that takes a closer look at each place the detector found, and says what is there.

It learns from the photos and labels that scripts/train_object_model.py prepared, and starts from that model's weights.
Half of the places it sees are marked in Open Images, moved a little, and the others are where the detector looks.

The weights in use took 15 hours on four CPU cores: 40 minutes with the places of the detector after 51,564 steps, and
then 14 hours. It can be stopped and run again, and goes on where it was.
docs/verification/detection-accuracy.md has the results.

    python3 scripts/train_object_model.py /tmp/objects
    python3 scripts/train_name_model.py /tmp/objects
"""
import argparse
import hashlib
import math
from pathlib import Path
from time import monotonic

import cv2
import numpy as np
import onnx
import torch
from torch import nn
from torch.nn import functional

from halve_weights import halve_weights
from train_object_model import (CHECKED, CLASSES, COUNT, MODELS, NAMES, SIZE, ObjectModel, conv, grid_points, normalize,
                                read_boxes_at)

# What the app calls things, in the order of prototype/name-model.js, and the classes of each.
KINDS = {
    "person": "person",
    "food": "fruit, vegetable, mushroom, cake, bread, pizza, meal",
    "dish": "bowl, plate, tableware",
    "phone": "phone",
    "animal": "cat, dog, bird, horse, grazer, large animal, small animal, reptile, insect, fish, animal",
    "vehicle": "car, truck, bicycle, motorcycle, train, boat, airplane",
    "drink": "cup, glass, bottle",
    "plant": "flower, potted plant, plant",
    "plush": "plush, doll",
    "goods": (
        "tablet, laptop, pot, toy, bag, watch, clock, jewelry, glasses, shoe, hat, umbrella, vase, camera, headphones, "
        "instrument, book, lamp, small thing, ball"
    ),
}
KIND_OF = np.full(COUNT, -1)
for place, names in enumerate(KINDS.values()):
    KIND_OF[[NAMES.index(name) for name in names.split(", ")]] = place
SIDE = 128
MARGIN = 0.12
CROPS = 8
MOST_PLACES = 16


class NameModel(nn.Module):
    """The first layers of the detector, then one answer for the whole crop."""

    def __init__(self):
        super().__init__()
        detector = ObjectModel()
        self.stem, self.stages = detector.stem, detector.stages
        self.last = conv(464, 640)
        self.drop = nn.Dropout(0.2)
        self.kind = nn.Linear(640, len(KINDS))
        self.fine = nn.Linear(640, COUNT)  # Only helps the training.

    def forward(self, colors):
        values = self.stem(colors)
        for stage in self.stages:
            values = stage(values)
        values = self.drop(self.last(values).mean((2, 3)))
        return self.kind(values), self.fine(values)


def overlaps(boxes, others):
    corners = np.concatenate([np.maximum(boxes[:, None, :2], others[None, :, :2]),
                              np.minimum(boxes[:, None, 2:], others[None, :, 2:])], -1)
    area = lambda box: (box[..., 2:] - box[..., :2]).clip(0).prod(-1)
    shared = area(corners)
    return shared, shared / (area(boxes)[:, None] + area(others)[None] - shared + 1e-9)


@torch.no_grad()
def find_places(model, points, file):
    """Where the detector sees something in a photo, the surest first."""
    image = cv2.imread(str(file))
    height, width = image.shape[:2]
    scale = SIZE / max(height, width)
    image = cv2.resize(image, (round(width * scale), round(height * scale)), interpolation=cv2.INTER_AREA)
    height, width = image.shape[:2]
    x, y = (SIZE - width) // 2, (SIZE - height) // 2
    square = np.zeros((SIZE, SIZE, 3), np.uint8)
    square[y:y + height, x:x + width] = image
    output = model(normalize(torch.from_numpy(square.transpose(2, 0, 1).copy())[None]))[0]
    scores, numbers = output[:, :COUNT].sigmoid().max(1)
    surest = scores.argsort(descending=True)[:400]
    surest = surest[scores[surest] > 0.06]
    boxes = read_boxes_at(output[surest, COUNT:], points[surest]).numpy()
    boxes = ((boxes - [x, y, x, y]) / [width, height, width, height]).clip(0, 1)
    numbers, sides, kept = numbers[surest].numpy(), boxes[:, 2:] - boxes[:, :2], []
    for index in np.nonzero((sides.min(1) >= 0.045) & (sides.prod(1) >= 0.006))[0]:
        same = [other for other in kept if numbers[other] == numbers[index]]
        if not same or overlaps(boxes[[index]], boxes[same])[1].max() <= 0.5:
            kept.append(index)
        if len(kept) == MOST_PLACES:
            break
    return boxes[kept].astype(np.float32)


class Places(torch.utils.data.Dataset):
    """The places the detector finds in each photo."""

    def __init__(self, folder, detector, photos):
        self.files = [folder / "photos" / f"{photo}.jpg" for photo in photos]
        self.detector, self.points = detector, grid_points(SIZE, "cpu")

    def __len__(self):
        return len(self.files)

    def __getitem__(self, index):
        return find_places(self.detector, self.points, self.files[index])


def judge(boxes, known, kinds, marked, piles):
    """For each box and kind, whether it is there, and how much that counts."""
    there = np.zeros((len(boxes), len(KINDS)), np.float32)
    counts = np.full(there.shape, 0.15, np.float32)
    for kind in range(len(KINDS)):
        labels = known[KIND_OF == kind]
        if (labels == 1).any():
            single, pile = marked[(kinds == kind) & (piles == 0)], marked[(kinds == kind) & (piles > 0)]
            best = overlaps(boxes, single)[1].max(1) if len(single) else np.zeros(len(boxes))
            there[:, kind] = best >= 0.5
            counts[:, kind] = (best >= 0.5) | (best < 0.35)
            if len(pile):
                covered = overlaps(boxes, pile)[0].max(1) / (boxes[:, 2:] - boxes[:, :2]).prod(1)
                counts[(covered > 0.4) & (best < 0.5), kind] = 0
        elif (labels == -1).any():
            counts[:, kind] = 1
    named = there.max(1) > 0
    counts[named] = np.maximum(counts[named], (there[named] == 0) * 0.7)
    return there, counts


def crop(image, box):
    """One box in pixels with a margin, stretched to a square."""
    width, height = (box[2:] - box[:2]) * (1 + 2 * MARGIN)
    left, top = box[:2] - MARGIN * (box[2:] - box[:2])
    across, down = SIDE / width, SIDE / height
    return cv2.warpAffine(image, np.float32([[across, 0, -left * across], [0, down, -top * down]]), (SIDE, SIDE),
                          flags=cv2.INTER_LINEAR)


class Crops(torch.utils.data.Dataset):
    """Some crops of each photo."""

    def __init__(self, folder, places):
        labels = np.load(folder / "labels.npz")
        self.folder, self.places = folder / "photos", places
        self.ids, self.known, self.number, self.box, self.pile = (
            labels[name] for name in ("ids", "known", "kind", "box", "pile"))
        self.first = np.searchsorted(labels["photo"], np.arange(len(self.ids) + 1))
        self.order = np.random.default_rng(0).permutation(len(self.ids))[min(CHECKED, len(self.ids) // 10):]

    def __len__(self):
        return len(self.order)

    def choose(self, pick, marked, numbers, piles, places):
        """Boxes to look at, and the class of those that are marked."""
        sides = marked[:, 2:] - marked[:, :2]
        clear = pick.permutation(np.nonzero((piles == 0) & (sides.prod(1) > 0.006) & (sides.min(1) > 0.045))[0])
        boxes, classes = [], []
        if len(clear):
            count = CROPS // 2 if len(places) else CROPS
            firsts = np.sort(np.unique(numbers[clear], return_index=True)[1])  # One of each class first.
            order = np.r_[clear[firsts], np.delete(clear, firsts)][:count]
            for index in np.r_[order, pick.choice(clear, count - len(order))].astype(int):
                boxes.append(marked[index] + pick.normal(0, 0.06, 4) * np.tile(sides[index], 2))
                classes.append(numbers[index])
        while len(boxes) < CROPS:
            if len(places):  # The surest places come up more often.
                boxes.append(places[pick.integers(0, pick.integers(0, len(places)) + 1)])
            else:
                side = pick.uniform(0.15, 0.7, 2)
                corner = pick.uniform(0, 1 - side)
                boxes.append(np.r_[corner, corner + side])
            classes.append(-1)
        boxes, classes = np.array(boxes, np.float32).clip(0, 1), np.array(classes, np.int64)
        thin = (boxes[:, 2:] - boxes[:, :2]).min(1) < 0.03
        boxes[thin], classes[thin] = [0, 0, 1, 1], -1
        return boxes, classes

    def __getitem__(self, index):
        photo = self.order[index]
        pick = np.random.default_rng()
        rows = slice(self.first[photo], self.first[photo + 1])
        marked, numbers, piles = self.box[rows], self.number[rows], self.pile[rows]
        places = self.places.get(str(self.ids[photo]), np.zeros((0, 4), np.float32))
        boxes, classes = self.choose(pick, marked, numbers, piles, places)
        there, counts = judge(boxes, self.known[photo], KIND_OF[numbers], marked, piles)
        image = cv2.imread(str(self.folder / f"{self.ids[photo]}.jpg"))
        scale = SIZE / max(image.shape[:2]) * pick.uniform(0.45, 1)  # As small as a subject is in the app's picture.
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        height, width = image.shape[:2]
        crops = np.stack([crop(image, box * [width, height, width, height]) for box in boxes]).astype(np.float32)
        each = (CROPS, 1, 1, 1)
        crops = (crops - 128) * pick.uniform(0.6, 1.4, each) + 128
        crops += pick.uniform(-32, 32, each) + pick.uniform(-12, 12, (CROPS, 1, 1, 3))
        gray = crops.mean(3, keepdims=True)
        crops = (gray + (crops - gray) * pick.uniform(0.5, 1.5, each)).clip(0, 255).astype(np.uint8)
        for index in np.nonzero(pick.random(CROPS) < 0.5)[0]:
            crops[index] = crops[index, :, ::-1].copy()
        return torch.from_numpy(crops.transpose(0, 3, 1, 2).copy()), there, counts, classes


def train(folder, args):
    detector = ObjectModel()
    detector.load_state_dict(torch.load(folder / "weights.pt", map_location="cpu")["average"])
    file = folder / "places.npy"
    if not file.exists():
        ids = np.load(folder / "labels.npz")["ids"]
        photos = [str(photo) for photo in ids[np.random.default_rng(0).permutation(len(ids))]]
        photos = photos[min(CHECKED, len(photos) // 10):][:args.places]
        loader = torch.utils.data.DataLoader(Places(folder, detector.eval(), photos), None, num_workers=args.workers)
        np.save(file, dict(zip(photos, (np.asarray(boxes) for boxes in loader))), allow_pickle=True)
    crops = Crops(folder, np.load(file, allow_pickle=True).item())
    loader = torch.utils.data.DataLoader(crops, 24, shuffle=True, drop_last=True, num_workers=args.workers)
    model, average = NameModel(), NameModel()
    first_layers = {name: value for name, value in detector.state_dict().items() if name.startswith(("stem", "stages"))}
    model.load_state_dict(first_layers, strict=False)
    average.load_state_dict(model.state_dict())
    optimizer = torch.optim.AdamW(model.parameters(), 1.5e-3, weight_decay=0.03)
    file, step, before = folder / "names.pt", 0, 0
    if file.exists():
        saved = torch.load(file)
        model.load_state_dict(saved["model"])
        average.load_state_dict(saved["average"])
        optimizer.load_state_dict(saved["optimizer"])
        step, before = saved["step"], saved["seconds"]
    model.train()
    started = monotonic()
    while True:
        for colors, there, counts, classes in loader:
            seconds = before + monotonic() - started
            done = min(1, seconds / 60 / args.minutes)
            if step % 1000 == 0 or done == 1:
                part = file.with_suffix(".part")
                torch.save({"model": model.state_dict(), "average": average.state_dict(),
                            "optimizer": optimizer.state_dict(), "step": step, "seconds": seconds}, part)
                part.replace(file)
            if done == 1:
                return average
            for group in optimizer.param_groups:
                group["lr"] = 1.5e-3 * min(1, (step + 1) / 500) * (0.01 + 0.495 * (1 + math.cos(math.pi * done)))
            kinds, fine = model(normalize(colors.flatten(0, 1)))
            naming = functional.binary_cross_entropy_with_logits(kinds, there.flatten(0, 1), reduction="none")
            loss = (naming * counts.flatten(0, 1)).sum(1).mean()
            loss += 0.5 * functional.cross_entropy(fine, classes.flatten(), ignore_index=-1, label_smoothing=0.05)
            optimizer.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5)
            optimizer.step()
            step += 1
            with torch.no_grad():
                kept = min(0.999, step / (step + 20))
                for mean, value in zip(average.state_dict().values(), model.state_dict().values()):
                    if value.is_floating_point():
                        mean.lerp_(value, 1 - kept)
            if step % 100 == 0:
                print(f"{step} steps, {done:.1%}, loss {loss.item():.3f}", flush=True)


class Likelihoods(nn.Module):
    """The model with values from 0 to 1, and with the normalization folded into the layers before it."""

    def __init__(self, model):
        super().__init__()
        self.model = model.eval()
        for layers in list(model.modules()):
            if isinstance(layers, nn.Sequential) and isinstance(layers[0], nn.Conv2d) and len(layers) > 1:
                layers[0] = nn.utils.fuse_conv_bn_eval(layers[0], layers[1])
                layers[1] = nn.Identity()

    def forward(self, colors):
        return self.model(colors)[0].sigmoid()


def save(model):
    file = MODELS / "names.new.onnx"
    torch.onnx.export(Likelihoods(model).eval(), torch.zeros(2, 3, SIDE, SIDE), str(file), input_names=["photos"],
                      output_names=["kinds"], dynamic_axes={"photos": {0: "n"}, "kinds": {0: "n"}}, opset_version=17,
                      dynamo=False)
    graph = onnx.load(file)
    halve_weights(graph)
    onnx.checker.check_model(graph)
    data = graph.SerializeToString()
    file.unlink()
    digest = hashlib.sha256(data).hexdigest()
    for old in MODELS.glob("names.*.onnx"):
        old.unlink()
    (MODELS / f"names.{digest[:8]}.onnx").write_bytes(data)
    print(f"names.{digest[:8]}.onnx: {len(data)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path, help="the folder that scripts/train_object_model.py filled")
    parser.add_argument("--places", type=int, default=60_000, help="in how many photos the detector looks for places")
    parser.add_argument("--minutes", type=float, default=840)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    save(train(args.folder, args))


if __name__ == "__main__":
    main()
