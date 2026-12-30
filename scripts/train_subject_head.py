"""Train the part of the detection model that finds flowers, small things, fruit and more food, and add it to the model.

COCO has no class for flowers, shoes or most fruit. So the model gets a second head, which starts as a copy of its own
and learns these kinds from Open Images. The rest of the model stays as it is, and so do its other results. The new
output `added` has a row for each place, like the first one: the scores for fruit and vegetables, flowers, small things
and other food, then the 8 distance bins for each side of the box.

The head also learns to score people, animals and the other kinds that COCO knows. Two more outputs check the name of
what the app found. `names` weighs those scores and the 80 of COCO at each place. `looks` weighs what the model sees in
each cell of two grids, before it looks for things. The app adds the mean of each grid inside the box to `names`. The
softmax of the sums tells how likely each kind of the app is there, and last that none of them is. The weights are
fitted on photos that the head did not see.

The photos come from the training part of Open Images: about half show these kinds, and the others keep the head from
finding them in people, animals, vehicles and views. They are only read here, and stay outside the repository.
Photos listed in the --skip file, one ID per line, are left out, to keep them for checking the result.

    python3 -m pip install numpy pandas pillow onnx onnxruntime torch
    python3 scripts/build_detection_model.py /tmp/base.onnx
    python3 scripts/train_subject_head.py /tmp/base.onnx /tmp/subject-photos

This takes about an hour on four cores, and 45 GB of disk space. The new file has the start of its SHA-256 in its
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
# The app gets the first four from the added head. The others only help to tell the kinds apart.
ADDED = 4
ANIMALS = GROUPS["animal"] | {
    "Animal", "Sheep", "Cattle", "Goat", "Bull", "Elephant", "Bear", "Deer", "Fox", "Monkey", "Lion", "Tiger", "Squirrel",
    "Duck", "Goose", "Chicken", "Swan", "Owl", "Parrot", "Eagle", "Penguin", "Sparrow", "Butterfly", "Insect", "Lizard",
    "Turtle", "Frog", "Fish"}
VEHICLES = GROUPS["vehicle"] | {"Truck", "Van", "Airplane", "Canoe", "Land vehicle", "Vehicle", "Helicopter"}
KINDS = (FRUIT, FLOWER, GOODS, FOOD, PERSON, ANIMALS, VEHICLES, GROUPS["drink"], GROUPS["dish"], GROUPS["phone"])
# Where one of these is marked, the kind with this number may be there without being marked.
UNCLEAR = {"Plant": 1, "Flowerpot": 1, "Tree": 1, "Doll": 2, "Teddy bear": 2, "Clothing": 2}
# How many photos to use, by what their largest marked thing is.
COUNTS = ((FRUIT, 7000), (FLOWER, 7000), (GOODS, 6000), (FOOD, 1400), (GROUPS["dish"], 900), (GROUPS["phone"], 800),
          (GROUPS["drink"], 1000), (GROUPS["plush"], 450), (GROUPS["animal"], 1400), (PERSON, 1400),
          (GROUPS["vehicle"], 1000), (SCENE, 7000))
# How many of them to keep for the weights of the names, and how many more photos to add only for these weights.
NAMING = 6500
NAMING_COUNTS = ((FRUIT, 4500), (FLOWER, 3000), (GOODS, 2000), (FOOD, 400), (GROUPS["dish"], 400), (GROUPS["phone"], 400),
                 (GROUPS["drink"], 400), (GROUPS["animal"], 400), (PERSON, 400), (GROUPS["vehicle"], 400), (SCENE, 2000), (GROUPS["plush"], 70))
# The kinds of the app, in the order of the output `names`, with the COCO classes that the app takes for them.
# These match object-model.js.
NAMES = {
    "person": (PERSON, (0,)),
    "food": (FRUIT | FOOD, range(46, 56)),
    "dish": (GROUPS["dish"], (45,)),
    "phone": (GROUPS["phone"], (67,)),
    "animal": (ANIMALS, range(14, 24)),
    "vehicle": (VEHICLES, range(1, 9)),
    "drink": (GROUPS["drink"], (39, 40, 41)),
    "plant": (FLOWER | {"Plant", "Flowerpot"}, (58,)),
    "plush": (GROUPS["plush"] | {"Doll"}, (77,)),
    "goods": (GOODS, (25, 28, 63, 74, 75)),
}
SMALLEST_SCORE = 0.4
# The grids of `looks`, from the fine to the coarse, as the tensor that the backbone ends them with, its channels and
# the cells on each side.
LOOKS = (("1204", 232, 26), ("1307", 464, 13))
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
STARTS = ((46, 47, 49, 50, 51), (58,), (28, 74, 75, 67, 73), (48, 53, 54, 55, 45),
          (0,), range(14, 24), range(1, 9), (39, 40, 41), (45,), (67,))
STEPS = 7000
BATCH = 24


def choose_photos(folder, skipped=()):
    """Photos for the head and for the names, each with the names and boxes of its marked things."""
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
    used = set(skipped)

    def choose(counts, pick, with_piles=()):
        chosen = set()
        for kinds, count in counts:
            if kinds is SCENE:
                photos = set(views.index[views])
            else:
                largest = boxes[boxes.name.isin(kinds)].sort_values("area", ascending=False).drop_duplicates("ImageID")
                fits = (largest.IsGroupOf == 0) & (largest.area < 0.8)
                if kinds in with_piles:
                    fits = True
                photos = set(largest.ImageID[fits & (largest.area > 0.06)])
            photos = sorted(photos - used - chosen)
            chosen.update(pick.sample(photos, min(count, len(photos))))
        used.update(chosen)
        rows = boxes[boxes.ImageID.isin(chosen)]
        return {photo: list(zip(marked.name, marked[sides].to_numpy(float).tolist()))
                for photo, marked in rows.groupby("ImageID")}

    # The head takes almost all photos of single fruit and plush toys, so the names also learn from piles and close-ups.
    return choose(COUNTS, random.Random(7)), choose(NAMING_COUNTS, random.Random(31), with_piles=(FRUIT, GROUPS["plush"]))


def prepare(path):
    """Place a photo as the app does, and return the input of the model and the place."""
    with Image.open(path) as source:
        photo = source.convert("RGB")
    photo.thumbnail((SIZE, SIZE))
    x, y = (SIZE - photo.width) // 2, (SIZE - photo.height) // 2
    frame = np.zeros((SIZE, SIZE, 3), np.float32)
    frame[y:y + photo.height, x:x + photo.width] = np.asarray(photo)
    pixels = (frame[:, :, ::-1] - np.float32([103.53, 116.28, 123.675])) / np.float32([57.375, 57.12, 58.395])
    return pixels.transpose(2, 0, 1)[None], (x, y, photo.width, photo.height)


def open_model(model, names):
    """Open the model with these inner results as more outputs, for one of several processes."""
    model.graph.output.extend(helper.make_tensor_value_info(name, TensorProto.FLOAT, None) for name in names)
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1
    return onnxruntime.InferenceSession(model.SerializeToString(), options)


def store_features(job):
    """Look at every fourth photo, starting from `part`, and keep on disk what the head starts from."""
    part, base, store, paths = job
    names = [name for name, _ in LEVELS]
    session = open_model(onnx.load(base), names)
    features = np.load(store, mmap_mode="r+")
    places = {}
    for index in range(part, len(paths), 4):
        pixels, places[index] = prepare(paths[index])
        levels = session.run(names, {session.get_inputs()[0].name: pixels})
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
    parts = [ADDED, len(KINDS) - ADDED, 4 * BINS]
    weights.append(numpy_helper.from_array(np.int64(parts), "added.parts"))
    nodes += [
        helper.make_node("Concat", rows, ["added.all"], axis=2),
        helper.make_node("Split", ["added.all", "added.parts"], ["added.logits", "added.others", "added.bins"], axis=1),
        helper.make_node("Sigmoid", ["added.logits"], ["added.scores"]),
        helper.make_node("Sigmoid", ["added.others"], ["added.hints"]),
        helper.make_node("Concat", ["added.scores", "added.bins"], ["added.columns"], axis=1),
        helper.make_node("Transpose", ["added.columns"], ["added"], perm=[0, 2, 1]),
    ]
    if model.opset_import[0].version < 13:  # The sizes of the parts were an attribute then.
        split = next(node for node in nodes if node.op_type == "Split")
        del split.input[1:]
        split.attribute.append(helper.make_attribute("split", parts))
        weights.pop()
    graph = model.graph
    graph.initializer.extend(weights)
    own = list(graph.node)
    del graph.node[:]
    graph.node.extend([*casts, *own, *nodes])
    shape = [1, len(PLACES), ADDED + 4 * BINS]
    graph.output.append(helper.make_tensor_value_info("added", TensorProto.FLOAT, shape))
    return model


def pick_places(scores, boxes):
    """Places where the app may find something, as rows and kinds. Of several around the same thing, keep the likeliest."""
    names = list(NAMES)
    kinds = {number: names.index(name) for name, (_, classes) in NAMES.items() for number in classes}
    sure = scores[:, :80].max(1), scores[:, 80:80 + ADDED].max(1)
    hits = [(sure[0][row], row, kinds.get(scores[row, :80].argmax())) for row in np.flatnonzero(sure[0] >= SMALLEST_SCORE)]
    added = [names.index(name) for name in ("food", "plant", "goods", "food")]
    hits += [(sure[1][row], row, added[scores[row, 80:80 + ADDED].argmax()]) for row in np.flatnonzero(sure[1] >= SMALLEST_SCORE)]
    picked = []
    for _, row, kind in sorted((hit for hit in hits if hit[2] is not None), reverse=True):
        if not any(kind == other and overlap(boxes[row], boxes[place]) > 0.5 for place, other in picked):
            picked.append((row, kind))
    return picked[:12]


def find_name(box, kind, marked):
    """What is really in a box where the app sees `kind`: the number of a name, or of none, or nothing when unclear."""
    best, most = None, 0.5
    for name, corners in marked:
        there = [number for number, (words, _) in enumerate(NAMES.values()) if name in words]
        thing = torch.tensor(corners)
        shared = (torch.min(box[2:], thing[2:]) - torch.max(box[:2], thing[:2])).clamp(0).prod()
        smaller = min((box[2:] - box[:2]).prod(), (thing[2:] - thing[:2]).prod())
        if kind in there and shared > smaller / 2:
            return kind
        if there and overlap(box, thing) >= most:
            best, most = there[0], overlap(box, thing)
    if best is not None:
        return best
    names, words = list(NAMES), list(NAMES.values())[kind][0]
    # People are often not marked.
    return None if names[kind] == "person" or any(name in words for name, _ in marked) else len(NAMES)


def average_inside(cells, box):
    """The mean of each channel inside a box in pixels, where cells on its edge count as far as they are inside."""
    size = SIZE / cells.shape[-1]
    starts = np.arange(cells.shape[-1]) * size
    across, down = (np.clip(np.minimum(box[side + 2], starts + size) - np.maximum(box[side], starts), 0, None) for side in (0, 1))
    return np.einsum("cyx,y,x->c", cells, down, across) / (down.sum() * across.sum())


def collect_names(job):
    """What the finished head, COCO and the backbone say about what the app may choose, and what is there."""
    part, model, photos = job
    torch.set_num_threads(1)
    grids = [name for name, *_ in LOOKS]
    session = open_model(onnx.load(model), ["added.hints", *grids])
    rows = []
    for path, marked in photos[part::4]:
        pixels, (x, y, width, height) = prepare(path)
        output, added, hints, *cells = session.run(["output", "added", "added.hints", *grids], {session.get_inputs()[0].name: pixels})
        scores = np.concatenate([output[0, :, :80], added[0, :, :ADDED], hints[0].T], 1)
        near = torch.tensor(output[0, :, 80:]), torch.tensor(added[0, :, ADDED:])
        corner, size = torch.tensor([x, y] * 2), torch.tensor([width, height] * 2)
        boxes = [((to_boxes(bins, PLACES) - corner) / size).clamp(0, 1) for bins in near]
        own = torch.where(torch.tensor(scores[:, :80].max(1) >= scores[:, 80:80 + ADDED].max(1))[:, None], *boxes)
        for row, kind in pick_places(scores, own):
            name = find_name(own[row], kind, marked)
            box = (own[row] * size + corner).numpy()
            if name is not None and (box[2:] > box[:2]).all():
                looks = [average_inside(grid[0], box) for grid in cells]
                rows.append((np.concatenate([np.log(scores[row] + 0.01), *looks]).astype(np.float32), name))
    return rows


def fit_names(rows):
    """Weights that turn the logarithms of the scores, and the means of the cells, into the likelihood of each name."""
    traces, names = (torch.tensor(np.stack(column)) for column in zip(*rows))
    middle, spread = traces.mean(0), traces.std(0) + 0.001
    traces = (traces - middle) / spread
    layer = nn.Linear(traces.shape[1], len(NAMES) + 1)
    nn.init.zeros_(layer.weight)
    nn.init.zeros_(layer.bias)
    optimizer = torch.optim.LBFGS(layer.parameters(), max_iter=300, line_search_fn="strong_wolfe")

    def measure():
        optimizer.zero_grad()
        total = functional.cross_entropy(layer(traces), names) + 0.003 * layer.weight.square().sum()
        total.backward()
        return total

    optimizer.step(measure)
    print(f"names: {len(names)} places, {(layer(traces).argmax(1) == names).float().mean():.3f} right")
    weights = layer.weight.detach() / spread
    return weights, layer.bias.detach() - weights @ middle


def add_names(model, weights, bias):
    """Add the outputs `names`, from the scores of COCO and of the added head, and `looks`, from the backbone."""
    graph = model.graph
    count = len(NAMES) + 1
    by_score, *by_look = weights.split([80 + len(KINDS), *(channels for _, channels, _ in LOOKS)], 1)
    values = {"names.weight": by_score.T.numpy(), "names.bias": bias.numpy(), "names.trace": np.float32(0.01)}
    graph.initializer.extend(numpy_helper.from_array(value.astype(np.float32), name) for name, value in values.items())
    graph.initializer.extend(numpy_helper.from_array(np.int64([value]), f"names.{name}")
                             for name, value in (("start", 0), ("end", 80), ("axis", 2)))
    graph.initializer.append(numpy_helper.from_array(np.int64([1, count, -1]), "looks.shape"))
    for level, look in enumerate(by_look):
        name = f"looks.{level}"
        graph.initializer.append(numpy_helper.from_array(look[:, :, None, None].numpy().astype(np.float16), f"{name}.weight_half"))
        graph.node.extend([
            helper.make_node("Cast", [f"{name}.weight_half"], [f"{name}.weight"], to=TensorProto.FLOAT),
            helper.make_node("Conv", [LOOKS[level][0], f"{name}.weight"], [name], kernel_shape=[1, 1]),
            helper.make_node("Reshape", [name, "looks.shape"], [f"{name}.cells"]),
        ])
    graph.node.extend([
        helper.make_node("Concat", [f"looks.{level}.cells" for level in range(len(LOOKS))], ["looks.columns"], axis=2),
        helper.make_node("Transpose", ["looks.columns"], ["looks"], perm=[0, 2, 1]),
        helper.make_node("Slice", ["output", "names.start", "names.end", "names.axis"], ["names.known"]),
        helper.make_node("Concat", ["added.scores", "added.hints"], ["names.columns"], axis=1),
        helper.make_node("Transpose", ["names.columns"], ["names.new"], perm=[0, 2, 1]),
        helper.make_node("Concat", ["names.known", "names.new"], ["names.scores"], axis=2),
        helper.make_node("Add", ["names.scores", "names.trace"], ["names.shifted"]),
        helper.make_node("Log", ["names.shifted"], ["names.logs"]),
        helper.make_node("MatMul", ["names.logs", "names.weight"], ["names.weighed"]),
        helper.make_node("Add", ["names.weighed", "names.bias"], ["names"]),
    ])
    for name, rows in (("names", len(PLACES)), ("looks", sum(side * side for *_, side in LOOKS))):
        graph.output.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, rows, count]))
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
    parser.add_argument("--skip", type=Path, help="a file with the IDs of photos to leave out, one per line")
    args = parser.parse_args()
    args.folder.mkdir(parents=True, exist_ok=True)
    photos, more = choose_photos(args.folder, args.skip.read_text().split() if args.skip else ())
    paths = [args.folder / f"{photo}.jpg" for photo in photos]
    more_paths = [args.folder / f"{photo}.jpg" for photo in more]

    def download(path, attempts=4):
        if path.exists():
            return
        part = path.with_suffix(".part")
        try:
            urlretrieve(f"{IMAGES}/{path.name}", part)
        except OSError:
            if attempts == 1:
                raise
            download(path, attempts - 1)
        else:
            part.rename(path)

    with ThreadPoolExecutor(24) as pool:
        list(pool.map(download, paths + more_paths))
    marks = list(photos.values())
    order = random.Random(3).sample(range(len(paths)), len(paths))
    naming = [(paths[index], marks[index]) for index in order[:NAMING]] + list(zip(more_paths, more.values()))
    learned = [marks[index] for index in order[NAMING:]]
    sources = [paths[index] for index in order[NAMING:]]
    store = args.folder / "features.npy"
    np.lib.format.open_memmap(store, "w+", np.float16, (len(sources), len(PLACES), CHANNELS))
    with ProcessPoolExecutor(4) as pool:
        parts = pool.map(store_features, [(part, args.base, store, sources) for part in range(4)])
        places = {index: place for part in parts for index, place in part.items()}
        answers = [read_answers(marked, places[index]) for index, marked in enumerate(learned)]
        model = onnx.load(args.base)
        add_head(model, train(read_weights(model), store, answers))
        finished = args.folder / "head.onnx"
        onnx.save(model, finished)
        parts = pool.map(collect_names, [(part, finished, naming) for part in range(4)])
        rows = [row for part in parts for row in part]
    save(add_names(model, *fit_names(rows)))


if __name__ == "__main__":
    main()
