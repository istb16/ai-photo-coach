"""Train the part of the detection model that finds flowers, small things, fruit and more food, and add it to the model.

COCO has no class for flowers, shoes or most fruit. So the model gets a second head, which starts as a copy of its own
and learns these kinds from Open Images. The rest of the model stays as it is, and so do its other results. The new
output `added` has a row for each place, like the first one: the scores for fruit and vegetables, flowers, small things
and other food, then the 8 distance bins for each side of the box.

The photos come from the training part of Open Images: about half show these kinds, and the others keep the head from
finding them in people, animals, vehicles and views. They are only read here, and stay outside the repository.

    python3 -m pip install numpy pandas pillow onnx onnxruntime torch
    python3 scripts/build_detection_model.py /tmp/base.onnx
    python3 scripts/train_subject_head.py /tmp/base.onnx /tmp/subject-photos

This takes about 45 minutes on four cores, and 20 GB of disk space. The new file has the start of its SHA-256 in its
name, which also stands in object-model.js, firebase.json, THIRD-PARTY.md and the tests.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
import hashlib
from pathlib import Path
import random
import sys
from urllib.request import urlretrieve

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime
import pandas
from PIL import Image
import torch
from torch import nn
from torch.nn import functional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from fetch_evaluation_photos import GROUPS, PERSON, SCENE

MODELS = ROOT / "prototype/models"
SOURCE = "https://storage.googleapis.com/openimages"
IMAGES = "https://open-images-dataset.s3.amazonaws.com/train"
FRUIT = {"Fruit", "Apple", "Banana", "Orange", "Lemon", "Strawberry", "Grape", "Pineapple", "Peach", "Pear", "Mango",
         "Watermelon", "Pomegranate", "Grapefruit", "Common fig", "Cantaloupe", "Tomato", "Vegetable", "Carrot",
         "Broccoli", "Cabbage", "Cucumber", "Potato", "Pumpkin", "Radish", "Bell pepper", "Zucchini", "Artichoke",
         "Garden Asparagus", "Mushroom", "Winter melon", "Squash (Plant)", "Coconut"}
FLOWER = {"Flower", "Rose", "Common sunflower", "Lily", "Lavender (Plant)", "Houseplant"}
GOODS = GROUPS["goods"] | {
    "Toy", "Hat", "Footwear", "Boot", "Sandal", "Musical instrument", "Guitar", "Violin", "Lamp", "Candle", "Teapot",
    "Kettle", "Earrings", "Jug", "Box", "Umbrella", "Luggage and bags", "Suitcase", "Perfume", "Pen", "Scissors",
    "Wall clock", "Alarm clock", "Microphone"}
FOOD = GROUPS["food"] - FRUIT
KINDS = (FRUIT, FLOWER, GOODS, FOOD)
# Where one of these is marked, the kind with this number may be there without being marked.
UNCLEAR = {"Plant": 1, "Flowerpot": 1, "Tree": 1, "Doll": 2, "Teddy bear": 2, "Clothing": 2}
# How many photos to use, by what their largest marked thing is.
COUNTS = ((FRUIT, 4000), (FLOWER, 3500), (GOODS, 3000), (FOOD, 900), (GROUPS["dish"], 400), (GROUPS["phone"], 300),
          (GROUPS["drink"], 500), (GROUPS["plush"], 200), (GROUPS["animal"], 900), (PERSON, 900),
          (GROUPS["vehicle"], 500), (SCENE, 1000))
SIZE = 416
STRIDES = (8, 16, 32, 64)
GRIDS = [-(-SIZE // stride) for stride in STRIDES]
PLACES = torch.tensor([(index % grid * stride, index // grid * stride, stride)
                       for grid, stride in zip(GRIDS, STRIDES) for index in range(grid * grid)], dtype=torch.float32)
CHANNELS = 96
BINS = 8
# For each stride, the tensor that goes into the model's own head, and the weights of its four convolutions, whose
# biases have the next number.
LEVELS = (("1367", (1802, 1805, 1808, 1811)), ("1391", (1814, 1817, 1820, 1823)),
          ("1415", (1826, 1829, 1832, 1835)), ("1428", (1838, 1841, 1844, 1847)))
# The COCO classes that the scores of the new head start from.
STARTS = ((46, 47, 49, 50, 51), (58,), (28, 74, 75, 67, 73), (48, 53, 54, 55, 45))
STEPS = 4000
BATCH = 24


def choose_photos(folder):
    """Photos with their marked things, as names, boxes and whether a box holds more than can be counted."""
    table = folder / "boxes.csv"
    if not table.exists():
        urlretrieve(f"{SOURCE}/v6/oidv6-train-annotations-bbox.csv", table)
    names = pandas.read_csv(f"{SOURCE}/v5/class-descriptions-boxable.csv", header=None, names=["id", "name"])
    sides = ["XMin", "YMin", "XMax", "YMax"]
    boxes = pandas.read_csv(table, usecols=["ImageID", "LabelName", *sides, "IsGroupOf", "IsDepiction"],
                            dtype=dict.fromkeys(sides, np.float32))
    boxes["name"] = boxes.LabelName.map(dict(zip(names.id, names.name)))
    boxes["area"] = (boxes.XMax - boxes.XMin) * (boxes.YMax - boxes.YMin)
    boxes = boxes[~boxes.ImageID.isin(set(boxes.ImageID[boxes.IsDepiction == 1]))]
    views = boxes.name.isin(SCENE).groupby(boxes.ImageID).all()
    pick = random.Random(7)
    used = set()
    for kinds, count in COUNTS:
        if kinds is SCENE:
            photos = set(views.index[views])
        else:
            largest = boxes[boxes.name.isin(kinds)].sort_values("area", ascending=False).drop_duplicates("ImageID")
            photos = set(largest.ImageID[(largest.IsGroupOf == 0) & (largest.area > 0.06) & (largest.area < 0.8)])
        photos = sorted(photos - used)
        used.update(pick.sample(photos, min(count, len(photos))))
    rows = boxes[boxes.ImageID.isin(used)]
    return {photo: list(zip(marked.name, marked[sides].to_numpy(float).tolist()))
            for photo, marked in rows.groupby("ImageID")}


def prepare(path):
    """Place a photo as the app does, and return its pixels and its place."""
    with Image.open(path) as source:
        photo = source.convert("RGB")
    photo.thumbnail((SIZE, SIZE))
    x, y = (SIZE - photo.width) // 2, (SIZE - photo.height) // 2
    frame = np.zeros((SIZE, SIZE, 3), np.float32)
    frame[y:y + photo.height, x:x + photo.width] = np.asarray(photo)
    return frame, (x, y, photo.width, photo.height)


def store_features(job):
    """Look at every fourth photo, starting from `part`, and keep on disk what the head starts from."""
    part, base, store, paths = job
    model = onnx.load(base)
    names = [name for name, _ in LEVELS]
    model.graph.output.extend(helper.make_tensor_value_info(name, TensorProto.FLOAT, None) for name in names)
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1
    session = onnxruntime.InferenceSession(model.SerializeToString(), options)
    features = np.load(store, mmap_mode="r+")
    places = {}
    for index in range(part, len(paths), 4):
        frame, places[index] = prepare(paths[index])
        pixels = (frame[:, :, ::-1] - np.float32([103.53, 116.28, 123.675])) / np.float32([57.375, 57.12, 58.395])
        levels = session.run(names, {session.get_inputs()[0].name: pixels.transpose(2, 0, 1)[None]})
        features[index] = np.concatenate([level[0].reshape(CHANNELS, -1).T for level in levels])
    return places


def read_answers(marked, place):
    """The boxes to find, and those where a kind may be there without being marked, in pixels and with their kind."""
    x, y, width, height = place
    people = [box for name, box in marked if name in PERSON]
    wanted, unclear = [], []
    for name, (left, top, right, bottom) in marked:
        box = [left * width + x, top * height + y, right * width + x, bottom * height + y]
        if name in UNCLEAR:
            unclear.append([*box, UNCLEAR[name]])
        kind = next((index for index, names in enumerate(KINDS) if name in names), None)
        if kind is None:
            continue
        if kind in (0, 3):  # Fruit is often marked only as food, and the other way around.
            unclear.append([*box, 3 - kind])
        middle = (left + right) / 2, (top + bottom) / 2
        is_worn = kind == 2 and any(p[0] < middle[0] < p[2] and p[1] < middle[1] < p[3] for p in people)
        is_tiny = min(box[2] - box[0], box[3] - box[1]) < 16
        (unclear if is_worn or is_tiny else wanted).append([*box, kind])
    return tuple(torch.tensor(boxes, dtype=torch.float32).reshape(-1, 5) for boxes in (wanted, unclear))


class SubjectHead(nn.Module):
    def __init__(self, weights):
        super().__init__()
        self.branches, self.ends = nn.ModuleList(), nn.ModuleList()
        for level, (_, numbers) in enumerate(LEVELS):
            steps = []
            for index, number in enumerate(numbers):
                wide = index % 2 == 0
                step = nn.Conv2d(CHANNELS, CHANNELS, 5 if wide else 1, padding=2 if wide else 0, groups=CHANNELS if wide else 1)
                step.weight.data, step.bias.data = weights[str(number)].clone(), weights[str(number + 1)].clone()
                steps += [step, nn.LeakyReLU(0.1)]
            self.branches.append(nn.Sequential(*steps))
            end = nn.Conv2d(CHANNELS, len(KINDS) + 4 * BINS, 1)
            for own, copied in ((end.weight.data, weights[f"head.gfl_cls.{level}.weight"]),
                                (end.bias.data, weights[f"head.gfl_cls.{level}.bias"])):
                for kind, classes in enumerate(STARTS):
                    own[kind] = copied[list(classes)].mean(0)
                own[len(KINDS):] = copied[80:]
            self.ends.append(end)

    def forward(self, features):
        rows, start = [], 0
        for branch, end, grid in zip(self.branches, self.ends, GRIDS):
            level = features[:, start:start + grid * grid].transpose(1, 2).reshape(-1, CHANNELS, grid, grid)
            rows.append(end(branch(level)).flatten(2).transpose(1, 2))
            start += grid * grid
        return torch.cat(rows, 1)


def read_weights(model):
    return {item.name.removesuffix("_half"): torch.tensor(numpy_helper.to_array(item).astype(np.float32))
            for item in model.graph.initializer}


def to_boxes(bins, places):
    distances = (bins.reshape(*bins.shape[:-1], 4, BINS).softmax(-1) * torch.arange(float(BINS))).sum(-1) * places[..., 2:]
    return torch.cat([places[..., :2] - distances[..., :2], places[..., :2] + distances[..., 2:]], -1)


def overlap(a, b, generalized=False):
    shared = (torch.min(a[..., 2:], b[..., 2:]) - torch.max(a[..., :2], b[..., :2])).clamp(0).prod(-1)
    both = (a[..., 2:] - a[..., :2]).clamp(0).prod(-1) + (b[..., 2:] - b[..., :2]).clamp(0).prod(-1) - shared + 1e-6
    if not generalized:
        return shared / both
    around = (torch.max(a[..., 2:], b[..., 2:]) - torch.min(a[..., :2], b[..., :2])).clamp(0).prod(-1) + 1e-6
    return shared / both - (around - both) / around


def is_inside(boxes):
    x, y = PLACES[:, None, 0], PLACES[:, None, 1]
    return (x > boxes[:, 0]) & (x < boxes[:, 2]) & (y > boxes[:, 1]) & (y < boxes[:, 3])


@torch.no_grad()
def assign(rows, wanted):
    """Choose the places that should find each thing, as NanoDet does: those that fit it best already."""
    boxes, kinds = wanted[:, :4], wanted[:, 4].long()
    fit = overlap(to_boxes(rows[:, len(KINDS):], PLACES)[:, None], boxes[None])
    score = rows[:, :len(KINDS)].sigmoid()[:, kinds]
    distance = (PLACES[:, None, :2] - (boxes[:, :2] + boxes[:, 2:]) / 2).norm(dim=-1) / PLACES[:, 2:]
    error = functional.binary_cross_entropy(score, fit.clamp(0, 1), reduction="none") * (fit - score) ** 2
    cost = error - 3 * (fit + 1e-7).log() + 10 ** (distance - 3) + 1e8 * ~is_inside(boxes)
    chosen = torch.zeros_like(fit, dtype=torch.bool)
    for thing, count in enumerate(fit.topk(13, dim=0).values.sum(0).clamp(1).int().tolist()):
        best = cost[:, thing].topk(count, largest=False)
        chosen[best.indices[best.values < 1e7], thing] = True
    cheapest = cost.masked_fill(~chosen, 1e9).min(1)
    rows = (cheapest.values < 1e8).nonzero()[:, 0]
    things = cheapest.indices[rows]
    return rows, wanted[things], fit[rows, things].clamp(0, 1)


def loss(outputs, answers):
    count = len(KINDS)
    targets, counts = torch.zeros(*outputs.shape[:2], count), torch.ones(*outputs.shape[:2], count)
    bins, places, boxes, weights = [], [], [], []
    for photo, (wanted, unclear) in enumerate(answers):
        for kind in range(count):
            areas = unclear[unclear[:, 4] == kind]
            if len(areas):
                counts[photo, is_inside(areas).any(1), kind] = 0
        if not len(wanted):
            continue
        rows, matched, fit = assign(outputs[photo].detach(), wanted)
        kinds = matched[:, 4].long()
        targets[photo, rows, kinds], counts[photo, rows, kinds] = fit, 1
        bins.append(outputs[photo, rows, count:])
        places.append(PLACES[rows])
        boxes.append(matched[:, :4])
        weights.append(fit.clamp(0.2))
    scores = outputs[..., :count]
    error = functional.binary_cross_entropy_with_logits(scores, targets, reduction="none") * (targets - scores.sigmoid()) ** 2
    total = (error * counts).sum() / max(1, sum(map(len, boxes)))
    if not sum(map(len, boxes)):
        return total
    bins, places, boxes, weights = (torch.cat(parts) for parts in (bins, places, boxes, weights))
    weights = weights / weights.sum()
    total = total + 2 * ((1 - overlap(to_boxes(bins, places), boxes, generalized=True)) * weights).sum()
    distances = torch.cat([places[:, :2] - boxes[:, :2], boxes[:, 2:] - places[:, :2]], 1) / places[:, 2:]
    distances = distances.clamp(0, BINS - 1.01)
    lower = distances.long()
    shares = bins.reshape(-1, 4, BINS).log_softmax(-1)
    near = shares.gather(2, lower[..., None])[..., 0] * (1 - distances + lower)
    far = shares.gather(2, lower[..., None] + 1)[..., 0] * (distances - lower)
    return total - 0.35 * ((near + far).mean(1) * weights).sum()


def train(weights, store, answers):
    torch.manual_seed(0)
    pick = np.random.default_rng(0)
    head = SubjectHead(weights)
    features = np.load(store, mmap_mode="r")
    optimizer = torch.optim.AdamW(head.parameters(), weight_decay=0.01)
    order = np.concatenate([pick.permutation(len(answers)) for _ in range(STEPS * BATCH // len(answers) + 1)])
    for step in range(STEPS):
        for group in optimizer.param_groups:
            group["lr"] = 1.5e-3 * min(1, (step + 1) / 200) * (0.5 + 0.5 * np.cos(np.pi * step / STEPS)) + 1e-6
        batch = np.sort(order[step * BATCH:(step + 1) * BATCH])
        total = loss(head(torch.from_numpy(features[batch].astype(np.float32))), [answers[photo] for photo in batch])
        optimizer.zero_grad()
        total.backward()
        nn.utils.clip_grad_norm_(head.parameters(), 10)
        optimizer.step()
        if step % 200 == 199:
            print(f"step {step + 1}: loss {total.item():.2f}", flush=True)
    return head


def add_head(model, head):
    """Add the head to the model as the output `added`, with its weights as 16-bit floats like the others."""
    nodes, casts, weights = [], [], []

    def weight(name, values):
        weights.append(numpy_helper.from_array(values.detach().numpy().astype(np.float16), f"{name}_half"))
        casts.append(helper.make_node("Cast", [f"{name}_half"], [name], to=TensorProto.FLOAT))
        return name

    def convolve(step, name, start):
        nodes.append(helper.make_node(
            "Conv", [start, weight(f"{name}.weight", step.weight), weight(f"{name}.bias", step.bias)], [name],
            kernel_shape=step.kernel_size, pads=step.padding * 2, group=step.groups))
        return name

    rows = []
    weights.append(numpy_helper.from_array(np.int64([1, len(KINDS) + 4 * BINS, -1]), "added.shape"))
    for level, (name, _) in enumerate(LEVELS):
        for index, step in enumerate(head.branches[level]):
            if isinstance(step, nn.Conv2d):
                name = convolve(step, f"added.{level}.{index}", name)
            else:
                nodes.append(helper.make_node("LeakyRelu", [name], [f"{name}.relu"], alpha=0.1))
                name = f"{name}.relu"
        name = convolve(head.ends[level], f"added.{level}.end", name)
        nodes.append(helper.make_node("Reshape", [name, "added.shape"], [f"{name}.rows"]))
        rows.append(f"{name}.rows")
    weights.append(numpy_helper.from_array(np.int64([len(KINDS), 4 * BINS]), "added.parts"))
    nodes += [
        helper.make_node("Concat", rows, ["added.all"], axis=2),
        helper.make_node("Split", ["added.all", "added.parts"], ["added.logits", "added.bins"], axis=1),
        helper.make_node("Sigmoid", ["added.logits"], ["added.scores"]),
        helper.make_node("Concat", ["added.scores", "added.bins"], ["added.columns"], axis=1),
        helper.make_node("Transpose", ["added.columns"], ["added"], perm=[0, 2, 1]),
    ]
    if model.opset_import[0].version < 13:  # The sizes of the parts were an attribute then.
        split = next(node for node in nodes if node.op_type == "Split")
        del split.input[1:]
        split.attribute.append(helper.make_attribute("split", [len(KINDS), 4 * BINS]))
        weights.pop()
    graph = model.graph
    graph.initializer.extend(weights)
    own = list(graph.node)
    del graph.node[:]
    graph.node.extend([*casts, *own, *nodes])
    shape = [1, len(PLACES), len(KINDS) + 4 * BINS]
    graph.output.append(helper.make_tensor_value_info("added", TensorProto.FLOAT, shape))
    onnx.checker.check_model(model)
    return model


def save(model):
    content = model.SerializeToString()
    digest = hashlib.sha256(content).hexdigest()
    path = MODELS / f"nanodet-plus-416.{digest[:8]}.onnx"
    path.write_bytes(content)
    print(f"{path}: {len(content)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("base", type=Path, help="the file written by scripts/build_detection_model.py")
    parser.add_argument("folder", type=Path, help="where to keep the photos, outside the repository")
    args = parser.parse_args()
    args.folder.mkdir(parents=True, exist_ok=True)
    photos = choose_photos(args.folder)
    paths = [args.folder / f"{photo}.jpg" for photo in photos]

    def download(path):
        if not path.exists():
            urlretrieve(f"{IMAGES}/{path.name}", path)

    with ThreadPoolExecutor(24) as pool:
        list(pool.map(download, paths))
    store = args.folder / "features.npy"
    np.lib.format.open_memmap(store, "w+", np.float16, (len(paths), len(PLACES), CHANNELS))
    with ProcessPoolExecutor(4) as pool:
        parts = pool.map(store_features, [(part, args.base, store, paths) for part in range(4)])
        places = {index: place for part in parts for index, place in part.items()}
    answers = [read_answers(marked, places[index]) for index, marked in enumerate(photos.values())]
    model = onnx.load(args.base)
    save(add_head(model, train(read_weights(model), store, answers)))


if __name__ == "__main__":
    main()
