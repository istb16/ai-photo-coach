"""Train the bundled model that finds and names the subjects of a photo.

It learns from photos of Open Images V7 with boxes around what the camera guides understand, and around what is easily
taken for it. The photos are listed there as CC BY 2.0, and the boxes and labels as CC BY 4.0. The network follows
NanoDet-Plus: a ShuffleNetV2 backbone, a light pyramid and four grids, with distances in 8 steps. It starts from random
numbers, without the weights that others publish.

Open Images marks only some of what is in a photo, and says for some classes that they are not in it. So a class counts
fully only in photos where people checked for it, and little in the others.

`folder` keeps the downloaded lists and the prepared photos, about 15 GB. The weights in use took 138,750 steps: the
first 39,268 at 320 pixels on four CPU cores (11 hours), and the others at 416 pixels on a GPU. Both parts can be
stopped and run again, and go on where they were. Which photos are chosen depends a little on the versions of numpy and
pandas.
docs/verification/detection-accuracy.md has the results.

    python3 -m pip install numpy pandas opencv-python-headless torch onnx
    python3 scripts/train_object_model.py /tmp/objects
    python3 scripts/fit_plush_weights.py /tmp/plush-photos --skip /tmp/objects/used.txt
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
import hashlib
from http.client import HTTPException
import math
from pathlib import Path
from time import monotonic, sleep
from urllib.request import urlopen, urlretrieve

import cv2
import numpy as np
import onnx
import pandas as pd
import torch
from torch import nn
from torch.nn import functional

from halve_weights import halve_weights

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
SOURCE = "https://storage.googleapis.com/openimages"
IMAGES = "https://open-images-dataset.s3.amazonaws.com/train"
# What the model tells apart, and the names in Open Images that count as each. prototype/object-model.js has the same
# order, with what the app calls them.
CLASSES = {
    "person": "Person, Man, Woman, Girl, Boy",
    "fruit": (
        "Fruit, Apple, Banana, Orange, Lemon, Strawberry, Grape, Pineapple, Peach, Pear, Mango, Watermelon, "
        "Pomegranate, Grapefruit, Common fig, Cantaloupe, Coconut, Tomato"
    ),
    "vegetable": (
        "Vegetable, Carrot, Broccoli, Cabbage, Cucumber, Potato, Pumpkin, Radish, Bell pepper, Zucchini, "
        "Artichoke, Garden Asparagus, Winter melon, Squash (Plant)"
    ),
    "mushroom": "Mushroom",
    "cake": (
        "Cake, Tart, Pastry, Muffin, Cookie, Doughnut, Croissant, Waffle, Pancake, Candy, Dessert, Ice cream, "
        "Baked goods, Bagel"
    ),
    "bread": "Bread, Sandwich, Hamburger, Hot dog, Burrito, Taco, Submarine sandwich",
    "pizza": "Pizza",
    "meal": (
        "Food, Fast food, Sushi, Salad, Seafood, Pasta, Snack, French fries, Guacamole, Egg (Food), Cheese, "
        "Popcorn, Pretzel, Shrimp, Oyster, Lobster, Crab"
    ),
    "bowl": "Bowl, Mixing bowl",
    "plate": "Plate, Platter, Saucer",
    "tableware": "Tableware, Fork, Knife, Spoon, Chopsticks, Kitchen knife, Serving tray",
    "table": "Table, Kitchen & dining room table, Coffee table",
    "phone": "Mobile phone, Telephone, Ipod, Corded phone",
    "tablet": "Tablet computer",
    "laptop": "Laptop",
    "computer": "Computer monitor, Television, Computer keyboard, Computer mouse",
    "cat": "Cat",
    "dog": "Dog",
    "bird": (
        "Bird, Duck, Goose, Chicken, Swan, Owl, Parrot, Eagle, Penguin, Sparrow, Falcon, Ostrich, Turkey, Raven, "
        "Woodpecker, Blue jay, Canary, Magpie"
    ),
    "horse": "Horse, Mule",
    "grazer": "Sheep, Cattle, Goat, Bull, Deer, Antelope, Camel, Alpaca, Pig",
    "large animal": (
        "Elephant, Bear, Brown bear, Polar bear, Panda, Zebra, Giraffe, Rhinoceros, Hippopotamus, Lion, Tiger, "
        "Leopard, Jaguar (Animal), Cheetah, Lynx, Kangaroo, Koala"
    ),
    "small animal": (
        "Rabbit, Squirrel, Hamster, Mouse, Fox, Monkey, Raccoon, Hedgehog, Otter, Red panda, Skunk, Porcupine"
    ),
    "reptile": "Lizard, Turtle, Tortoise, Sea turtle, Frog, Snake, Crocodile, Dinosaur",
    "insect": (
        "Insect, Butterfly, Moths and butterflies, Bee, Beetle, Ladybug, Dragonfly, Ant, Spider, Caterpillar, "
        "Snail, Centipede, Scorpion"
    ),
    "fish": (
        "Fish, Goldfish, Shark, Rays and skates, Dolphin, Whale, Jellyfish, Starfish, Squid, Seahorse, Sea lion, "
        "Harbor seal"
    ),
    "animal": "Animal, Carnivore",
    "car": "Car, Taxi, Limousine, Van, Ambulance",
    "truck": "Truck, Bus",
    "bicycle": "Bicycle, Unicycle",
    "motorcycle": "Motorcycle",
    "train": "Train",
    "boat": "Boat, Canoe, Gondola, Barge, Jet ski, Submarine",
    "airplane": "Airplane, Helicopter, Rocket",
    "cup": "Coffee cup, Mug, Measuring cup, Coffee, Tea",
    "glass": "Wine glass, Beer, Cocktail, Juice, Wine, Drink",
    "bottle": "Bottle",
    "pot": "Teapot, Kettle, Jug, Pitcher (Container)",
    "flower": "Flower, Rose, Common sunflower, Lily, Lavender (Plant)",
    "potted plant": "Houseplant, Flowerpot",
    "plant": "Plant",
    "tree": "Tree, Palm tree, Christmas tree, Willow, Maple",
    "plush": "Teddy bear",
    "doll": "Doll",
    "toy": "Toy, Dice, Balloon",
    "sculpture": "Sculpture, Bronze sculpture, Bust, Snowman",
    "bag": "Handbag, Backpack, Luggage and bags, Suitcase, Briefcase, Plastic bag",
    "watch": "Watch",
    "clock": "Clock, Wall clock, Alarm clock, Digital clock",
    "jewelry": "Earrings, Necklace, Crown, Tiara",
    "glasses": "Glasses, Sunglasses, Goggles",
    "shoe": "Footwear, Boot, Sandal, High heels",
    "hat": "Hat, Sun hat, Cowboy hat, Fedora, Sombrero, Helmet, Bicycle helmet, Football helmet",
    "umbrella": "Umbrella",
    "vase": "Vase",
    "camera": "Camera, Binoculars",
    "headphones": "Headphones, Microphone",
    "instrument": (
        "Musical instrument, Guitar, Violin, Piano, Saxophone, Trumpet, Drum, Cello, Flute, Accordion, Harp, "
        "Trombone"
    ),
    "book": "Book",
    "lamp": "Lamp, Candle, Lantern",
    "small thing": "Perfume, Pen, Scissors, Coin, Box, Tin can, Lipstick, Calculator, Pencil case",
    "ball": "Ball, Football, Tennis ball, Rugby ball, Volleyball (Ball), Golf ball, Cricket ball",
    "furniture": "Chair, Couch, Bed, Bench, Desk, Stool, Sofa bed, Loveseat",
    "building": "Building, House, Skyscraper, Tower, Castle, Lighthouse, Office building, Convenience store",
}
# Where only the wider class was marked, one of these may be there too.
WIDER = {
    "animal": ["cat", "dog", "bird", "horse", "grazer", "large animal", "small animal", "reptile", "insect", "fish"],
    "meal": ["fruit", "vegetable", "cake", "bread", "pizza", "mushroom"],
    "plant": ["flower", "potted plant", "tree"],
    "toy": ["doll", "plush", "ball"],
    "tableware": ["bowl", "plate", "cup", "glass", "bottle", "pot"],
}
NAMES = list(CLASSES)
COUNT = len(NAMES)
SIDES = ["XMin", "YMin", "XMax", "YMax"]
KEPT_SIDE = 512
SIZE = 416
STRIDES = (8, 16, 32, 64)
BINS = 8
MOST_BOXES = 40
CHECKED = 2000


def fetch_table(folder, path):
    file = folder / Path(path).name
    if not file.exists():
        part = file.with_suffix(".part")
        urlretrieve(f"{SOURCE}/{path}", part)
        part.replace(file)
    return file


def read_boxes(folder):
    """The boxes of every class. Photos with a drawing or a statue of something are left out."""
    names = pd.read_csv(fetch_table(folder, "v5/class-descriptions-boxable.csv"), header=None, names=["id", "name"])
    numbers = {name.strip(): index for index, group in enumerate(CLASSES.values()) for name in group.split(",")}
    classes = {row.id: numbers[row.name] for row in names.itertuples(index=False) if row.name in numbers}
    boxes = pd.read_csv(
        fetch_table(folder, "v6/oidv6-train-annotations-bbox.csv"),
        usecols=["ImageID", "LabelName", *SIDES, "IsGroupOf", "IsDepiction"],
        dtype={**dict.fromkeys(SIDES, np.float32), "IsGroupOf": np.int8, "IsDepiction": np.int8, "LabelName": "category"})
    boxes = boxes[~boxes.ImageID.isin(set(boxes.ImageID[boxes.IsDepiction == 1]))]
    boxes["number"] = boxes.LabelName.map(classes).astype(float)
    boxes = boxes[boxes.number.notna()]
    return boxes.astype({"number": np.int16}), classes


def choose_photos(boxes, count):
    """Photos where something is large enough to be the subject, with as many of each class as there are."""
    area = (boxes.XMax - boxes.XMin) * (boxes.YMax - boxes.YMin)
    large = boxes.assign(area=area)[(area > 0.04) & (boxes.IsGroupOf == 0)].sort_values("area", ascending=False)
    large = large.drop_duplicates(["ImageID", "number"]).sample(frac=1, random_state=1)
    rarest_first = large.number.value_counts().index[::-1]
    photos = {number: group.ImageID.to_numpy() for number, group in large.groupby("number")}
    chosen = set()
    have = np.zeros(COUNT, int)
    target = count // COUNT
    while len(chosen) < count and target < 10 ** 6:
        for number in rarest_first:
            for photo in photos[number]:
                if have[number] >= target or len(chosen) >= count:
                    break
                if photo not in chosen:
                    chosen.add(photo)
                    have[number] += 1
        target = int(target * 1.4)
    return np.array(sorted(chosen))


def read_known(folder, photos, boxes, classes):
    """For each photo and class: 1 when it is there, -1 when people looked and it is not, and 0 when nobody looked."""
    path = fetch_table(folder, "v5/train-annotations-human-imagelabels-boxable.csv")
    chunks = pd.read_csv(path, usecols=["ImageID", "LabelName", "Confidence"], chunksize=2_000_000)
    labels = pd.concat([chunk[chunk.ImageID.isin(photos)] for chunk in chunks])
    labels["number"] = labels.LabelName.map(classes)
    labels = labels[labels.number.notna()]
    place = {photo: index for index, photo in enumerate(photos)}
    rows, numbers = labels.ImageID.map(place).to_numpy(), labels.number.to_numpy().astype(int)
    there = labels.Confidence.to_numpy() > 0
    known = np.zeros((len(photos), COUNT), np.int8)
    absent = np.zeros(known.shape, int)
    np.add.at(absent, (rows[~there], numbers[~there]), 1)
    # A class of several names is absent only when more than one of them is.
    known[absent >= np.minimum([group.count(",") + 1 for group in CLASSES.values()], 2)] = -1
    known[rows[there], numbers[there]] = 1
    known[boxes.ImageID.map(place), boxes.number] = 1
    return known


def fetch_photo(folder, photo):
    file = folder / "photos" / f"{photo}.jpg"
    for attempt in range(4):
        if file.exists():
            return True
        try:
            with urlopen(f"{IMAGES}/{photo}.jpg", timeout=30) as response:
                image = cv2.imdecode(np.frombuffer(response.read(), np.uint8), cv2.IMREAD_COLOR)
            scale = KEPT_SIDE / max(image.shape[:2])
            if scale < 1:
                size = (round(image.shape[1] * scale), round(image.shape[0] * scale))
                image = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
            file.write_bytes(cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes())
        except (OSError, HTTPException):
            sleep(1 + attempt)
    return False


def prepare(folder, count):
    """Choose and download the photos, and keep their labels in labels.npz."""
    (folder / "photos").mkdir(parents=True, exist_ok=True)
    boxes, classes = read_boxes(folder)
    photos = choose_photos(boxes, count)
    boxes = boxes[boxes.ImageID.isin(photos)]
    known = read_known(folder, photos, boxes, classes)
    with ThreadPoolExecutor(48) as pool:
        there = np.array(list(pool.map(lambda photo: fetch_photo(folder, photo), photos)))
    photos, known = photos[there], known[there]
    place = {photo: index for index, photo in enumerate(photos)}
    boxes = boxes[boxes.ImageID.isin(photos)].sort_values("ImageID")
    (folder / "used.txt").write_text("\n".join(photos))
    np.savez(folder / "labels.npz", ids=photos.astype(str), known=known, photo=boxes.ImageID.map(place).to_numpy(),
             kind=boxes.number.to_numpy(), box=boxes[SIDES].to_numpy(), pile=boxes.IsGroupOf.to_numpy())
    print(f"{len(photos)} photos are ready.", flush=True)


class Photos(torch.utils.data.Dataset):
    """Photos on a square, with their boxes, and how much each class counts where it was not marked."""

    def __init__(self, folder, size, is_check):
        labels = np.load(folder / "labels.npz")
        self.folder, self.size, self.is_check = folder / "photos", size, is_check
        self.ids, self.known, self.number, self.box, self.pile = (
            labels[name] for name in ("ids", "known", "kind", "box", "pile"))
        self.first = np.searchsorted(labels["photo"], np.arange(len(self.ids) + 1))
        order = np.random.default_rng(0).permutation(len(self.ids))
        checked = min(CHECKED, len(order) // 10)
        self.order = order[:checked] if is_check else order[checked:]

    def __len__(self):
        return len(self.order)

    def place(self, image, boxes, pick):
        """Put the photo on the square: whole for a check, and at a random size and place for training."""
        size = self.size
        height, width = image.shape[:2]
        boxes = boxes * np.float32([width, height, width, height])
        scale = size / max(height, width)
        share = (0.5, 0.5)
        if not self.is_check:
            scale *= math.exp(pick.uniform(-0.7, 0.45))
            share = pick.uniform(0, 1, 2)
            if pick.random() < 0.5:
                image = image[:, ::-1].copy()
                boxes = np.stack([width - boxes[:, 2], boxes[:, 1], width - boxes[:, 0], boxes[:, 3]], 1)
        x, y = (size - width * scale) * share[0], (size - height * scale) * share[1]
        rest = scale
        if scale < 0.6:  # Most of the way with averaging, which the last step cannot do.
            image = cv2.resize(image, None, fx=scale * 1.2, fy=scale * 1.2, interpolation=cv2.INTER_AREA)
            rest = 1 / 1.2
        image = cv2.warpAffine(image, np.float32([[rest, 0, x], [0, rest, y]]), (size, size), flags=cv2.INTER_LINEAR)
        return image, boxes * scale + np.float32([x, y, x, y])

    def __getitem__(self, index):
        photo = self.order[index]
        image = cv2.imread(str(self.folder / f"{self.ids[photo]}.jpg"))
        if image is None:
            return self[(index + 1) % len(self)]
        pick = np.random.default_rng()
        rows = slice(self.first[photo], self.first[photo + 1])
        numbers, piles = self.number[rows], self.pile[rows] > 0
        image, whole = self.place(image, self.box[rows], pick)
        boxes = whole.clip(0, self.size)
        sides, whole_sides = boxes[:, 2:] - boxes[:, :2], whole[:, 2:] - whole[:, :2]
        visible = sides.prod(1) / np.maximum(1, whole_sides.prod(1))
        clear = (visible > 0.35) & (sides.min(1) > 6)
        known = self.known[photo]
        counts = np.where(known != 0, 1, 0.25).astype(np.float32)
        # What was mostly cut off, or is in a pile, is there without a box. So do not teach that it is absent.
        counts[numbers[~clear & (visible > 0.03)]] = 0
        counts[numbers[piles]] = 0
        for name, narrower in WIDER.items():
            if known[NAMES.index(name)] == 1:
                unknown = [NAMES.index(other) for other in narrower if known[NAMES.index(other)] == 0]
                counts[unknown] = 0
        clear &= ~piles
        boxes, numbers = boxes[clear], numbers[clear]
        largest = np.argsort(-(boxes[:, 2:] - boxes[:, :2]).prod(1))[:MOST_BOXES]
        if not self.is_check:
            image = (image.astype(np.float32) - 128) * pick.uniform(0.6, 1.4) + 128
            image += pick.uniform(-32, 32) + pick.uniform(-12, 12, 3)
            gray = image.mean(2, keepdims=True)
            image = (gray + (image - gray) * pick.uniform(0.5, 1.5)).clip(0, 255).astype(np.uint8)
        rows = np.zeros((MOST_BOXES, 6), np.float32)  # box, class, and 1 for a row in use
        rows[:len(largest), :4], rows[:len(largest), 4], rows[:len(largest), 5] = boxes[largest], numbers[largest], 1
        return torch.from_numpy(image.transpose(2, 0, 1).copy()), torch.from_numpy(rows), torch.from_numpy(counts)


def conv(inputs, outputs, kernel=1, stride=1, groups=1, active=True):
    layers = [nn.Conv2d(inputs, outputs, kernel, stride, kernel // 2, groups=groups, bias=False),
              nn.BatchNorm2d(outputs, momentum=0.03)]
    return nn.Sequential(*layers, *([nn.LeakyReLU(0.1, True)] if active else []))


def light_conv(inputs, outputs, stride=1):
    return nn.Sequential(conv(inputs, inputs, 5, stride, inputs), conv(inputs, outputs))


class Shuffle(nn.Module):
    """A block of ShuffleNetV2."""

    def __init__(self, inputs, outputs, stride):
        super().__init__()
        half = outputs // 2
        self.beside = nn.Sequential(conv(inputs, inputs, 3, 2, inputs, False), conv(inputs, half)) if stride == 2 else None
        self.main = nn.Sequential(conv(inputs if stride == 2 else half, half), conv(half, half, 3, stride, half, False),
                                  conv(half, half))

    def forward(self, values):
        first, second = (self.beside(values), values) if self.beside else values.chunk(2, 1)
        joined = torch.cat([first, self.main(second)], 1)
        count, channels, height, width = joined.shape
        return joined.view(count, 2, channels // 2, height, width).transpose(1, 2).reshape(count, channels, height, width)


class ObjectModel(nn.Module):
    def __init__(self, width=96):
        super().__init__()
        self.stem = nn.Sequential(conv(3, 24, 3, 2), nn.MaxPool2d(3, 2, 1))
        sizes = (24, 116, 232, 464)
        self.stages = nn.ModuleList(
            nn.Sequential(Shuffle(before, after, 2), *[Shuffle(after, after, 1) for _ in range(blocks - 1)])
            for before, after, blocks in zip(sizes, sizes[1:], (4, 8, 4)))
        self.narrow = nn.ModuleList(conv(size, width) for size in sizes[1:])
        self.up = nn.ModuleList(light_conv(2 * width, width) for _ in range(2))
        self.down = nn.ModuleList(conv(width, width, 5, 2, width) for _ in range(2))
        self.join = nn.ModuleList(light_conv(2 * width, width) for _ in range(2))
        self.farthest = nn.ModuleList(light_conv(width, width, 2) for _ in range(2))
        self.heads = nn.ModuleList(nn.Sequential(light_conv(width, width), light_conv(width, width)) for _ in STRIDES)
        self.outputs = nn.ModuleList(nn.Conv2d(width, COUNT + 4 * BINS, 1) for _ in STRIDES)
        for output in self.outputs:
            nn.init.normal_(output.weight, 0, 0.01)
            nn.init.zeros_(output.bias)
            nn.init.constant_(output.bias[:COUNT], -4.6)  # At first, a score of 0.01 for everything.

    def forward(self, colors):
        def enlarge(values):
            return functional.interpolate(values, scale_factor=2.0, mode="nearest")

        values, levels = self.stem(colors), []
        for stage, narrow in zip(self.stages, self.narrow):
            values = stage(values)
            levels.append(narrow(values))
        fine, middle, coarse = levels
        middle = self.up[0](torch.cat([enlarge(coarse), middle], 1))
        fine = self.up[1](torch.cat([enlarge(middle), fine], 1))
        middle = self.join[0](torch.cat([self.down[0](fine), middle], 1))
        joined = self.join[1](torch.cat([self.down[1](middle), coarse], 1))
        farthest = self.farthest[0](coarse) + self.farthest[1](joined)
        parts = zip((fine, middle, joined, farthest), self.heads, self.outputs)
        return torch.cat([output(head(values)).flatten(2) for values, head, output in parts], 2).transpose(1, 2)


def grid_points(size, device):
    """The place and stride of every row that the model returns."""
    points = []
    for stride in STRIDES:
        grid = -(-size // stride)
        y, x = torch.meshgrid(torch.arange(grid), torch.arange(grid), indexing="ij")
        points.append(torch.stack([x.flatten() * stride, y.flatten() * stride, torch.full((grid * grid,), stride)], 1))
    return torch.cat(points).float().to(device)


def read_boxes_at(bins, points):
    shares = bins.view(*bins.shape[:-1], 4, BINS).float().softmax(-1)
    sides = (shares * torch.arange(BINS, device=bins.device)).sum(-1) * points[:, 2:]
    return torch.cat([points[:, :2] - sides[..., :2], points[:, :2] + sides[..., 2:]], -1)


def compare_boxes(first, second):
    """The overlap of two boxes, and the generalized overlap, which also tells how far apart they are."""
    area = lambda box: (box[..., 2:] - box[..., :2]).clamp(0).prod(-1)
    both = torch.cat([torch.maximum(first[..., :2], second[..., :2]), torch.minimum(first[..., 2:], second[..., 2:])], -1)
    shared = area(both)
    covered = (area(first) + area(second) - shared).clamp(1e-6)
    around = torch.cat([torch.minimum(first[..., :2], second[..., :2]), torch.maximum(first[..., 2:], second[..., 2:])], -1)
    hull = area(around).clamp(1e-6)
    return shared / covered, shared / covered - (hull - covered) / hull


@torch.no_grad()
def assign(scores, found, points, rows):
    """Choose the 13 places that fit each box best, by score and overlap. Returns the score each row should give, which
    rows have a box, and that box."""
    boxes, numbers, used = rows[..., :4], rows[..., 4].long(), rows[..., 5] > 0
    places, strides = points[None, None, :, :2], points[:, 2]
    overlaps = compare_boxes(found[:, None], boxes[:, :, None])[0]
    own = torch.gather(scores.transpose(1, 2), 1, numbers[..., None].expand(-1, -1, len(points)))
    before, after = places - boxes[:, :, None, :2], boxes[:, :, None, 2:] - places
    inside = torch.minimum(before, after).amin(-1) > 0
    near = (places - (boxes[:, :, None, :2] + boxes[:, :, None, 2:]) / 2).abs().amax(-1) < 2.5 * strides
    in_reach = torch.maximum(before, after).amax(-1) <= (BINS - 1) * strides * 1.05
    allowed = (inside | near) & in_reach & used[..., None]
    fit = (own + 1e-6) ** 0.5 * (overlaps + 1e-3) ** 4 * allowed
    picked = torch.zeros_like(allowed).scatter_(2, fit.topk(13, -1)[1], True) & allowed
    best, owner = torch.where(picked, fit, -1).max(1)
    has_box = best >= 0
    fit, overlaps = torch.where(picked, fit, 0), torch.where(picked, overlaps, 0)
    quality = fit / (fit.amax(-1, keepdim=True) + 1e-9) * overlaps.amax(-1, keepdim=True)
    quality = torch.gather(quality, 1, owner[:, None])[:, 0] * has_box
    wanted = torch.zeros_like(scores).scatter_(2, torch.gather(numbers, 1, owner)[..., None], quality[..., None])
    return wanted, quality, has_box, torch.gather(boxes, 1, owner[..., None].expand(-1, -1, 4))


def measure_loss(output, points, rows, counts):
    scores, bins = output[..., :COUNT].float(), output[..., COUNT:].float()
    found, chances = read_boxes_at(bins, points), scores.sigmoid().detach()
    wanted, quality, has_box, boxes = assign(chances, found.detach(), points, rows)
    total = quality.sum().clamp(1)
    weights = torch.where(wanted > 0, (wanted - chances) ** 2, 0.75 * chances ** 2 * counts[:, None])
    naming = (functional.binary_cross_entropy_with_logits(scores, wanted, reduction="none") * weights).sum() / total
    if not has_box.any():
        return 1.5 * naming
    quality, boxes = quality[has_box], boxes[has_box]
    placing = ((1 - compare_boxes(found[has_box], boxes)[1]) * quality).sum() / total
    places = points.expand(len(output), -1, -1)[has_box]
    sides = torch.cat([places[:, :2] - boxes[:, :2], boxes[:, 2:] - places[:, :2]], 1) / places[:, 2:]
    sides = sides.clamp(0, BINS - 1.01)
    lower = sides.long()
    shares = functional.log_softmax(bins[has_box].view(-1, 4, BINS), -1)
    pick = lambda index: shares.gather(2, index[..., None])[..., 0]
    spread = -(pick(lower) * (1 - sides + lower) + pick(lower + 1) * (sides - lower)).mean(1)
    return 1.5 * naming + 2 * placing + 0.5 * (spread * quality).sum() / total


def normalize(colors):
    return (colors.float() - 116) / 57.6  # blue, green, red, as OpenCV reads them


@torch.no_grad()
def check(model, loader, points, device):
    """Look at the surest place of each of the three likeliest classes. In how many photos one of them is the largest box,
    and in how many it also has the right class."""
    model.eval()
    placed = named = photos = 0
    for colors, rows, _ in loader:
        rows = rows.to(device)
        output = model(normalize(colors.to(device)))
        scores, places = output[..., :COUNT].max(1)
        likeliest = scores.topk(3, 1)[1]
        surest = torch.gather(places, 1, likeliest)
        found = torch.gather(read_boxes_at(output[..., COUNT:], points), 1, surest[..., None].expand(-1, -1, 4))
        right = compare_boxes(found, rows[:, :1, :4])[0] > 0.5
        same = likeliest == rows[:, :1, 4]
        used = rows[:, 0, 5] > 0
        photos += int(used.sum())
        placed += int((right.any(1) & used).sum())
        named += int(((right & same).any(1) & used).sum())
    return f"{placed / photos:.1%} found, {named / photos:.1%} with the right class"


def train(folder, args):
    device = "cuda" if torch.cuda.is_available() else "cpu"
    fast = device == "cuda"
    points = grid_points(args.side, device)
    options = {"num_workers": args.workers, "pin_memory": fast, "persistent_workers": args.workers > 0}
    loader = torch.utils.data.DataLoader(Photos(folder, args.side, False), 32, shuffle=True, drop_last=True, **options)
    checks = torch.utils.data.DataLoader(Photos(folder, args.side, True), 32, **options)
    model = ObjectModel().to(device, memory_format=torch.channels_last)
    average = ObjectModel().to(device)
    average.load_state_dict(model.state_dict())
    shrinking, others = ([value for value in model.parameters() if (value.ndim > 1) == large] for large in (True, False))
    groups = [{"params": shrinking, "weight_decay": 0.05}, {"params": others, "weight_decay": 0}]
    optimizer = torch.optim.AdamW(groups, 1.5e-3)
    file, step, total = folder / "weights.pt", 0, round(args.epochs * len(loader))
    if file.exists():
        saved = torch.load(file, map_location=device)
        model.load_state_dict(saved["model"])
        average.load_state_dict(saved["average"])
        optimizer.load_state_dict(saved["optimizer"])
        step = saved["step"]
    started, first = monotonic(), step
    while step < total:
        for colors, rows, counts in loader:
            for group in optimizer.param_groups:
                group["lr"] = 1.5e-3 * min(1, (step + 1) / 1000) * (0.02 + 0.49 * (1 + math.cos(math.pi * step / total)))
            colors = normalize(colors.to(device, non_blocking=True)).contiguous(memory_format=torch.channels_last)
            rows, counts = rows[:, :max(1, int(rows[..., 5].sum(1).max()))].to(device), counts.to(device)
            with torch.autocast("cuda", torch.bfloat16) if fast else nullcontext():
                output = model(colors)
            loss = measure_loss(output, points, rows, counts)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 20)
            optimizer.step()
            step += 1
            with torch.no_grad():
                kept = min(0.9998, step / (step + 50))
                for mean, value in zip(average.state_dict().values(), model.state_dict().values()):
                    if value.is_floating_point():
                        mean.lerp_(value, 1 - kept)
            if step % 200 == 0:
                left = (monotonic() - started) / (step - first) * (total - step) / 60
                print(f"{step} of {total} steps, loss {loss.item():.3f}, about {left:.0f} minutes left", flush=True)
            if step % 2000 == 0 or step == total:
                part = file.with_suffix(".part")
                torch.save({"model": model.state_dict(), "average": average.state_dict(),
                            "optimizer": optimizer.state_dict(), "step": step}, part)
                part.replace(file)
                print(check(average, checks, points, device), flush=True)
            if step == total:
                break
    return average.cpu()


class Scores(nn.Module):
    """The model with scores from 0 to 1, and with the normalization folded into the layers before it."""

    def __init__(self, model):
        super().__init__()
        self.model = model.eval()
        for layers in list(model.modules()):
            if isinstance(layers, nn.Sequential) and isinstance(layers[0], nn.Conv2d) and len(layers) > 1:
                layers[0] = nn.utils.fuse_conv_bn_eval(layers[0], layers[1])
                layers[1] = nn.Identity()

    def forward(self, colors):
        output = self.model(colors)
        return torch.cat([output[..., :COUNT].sigmoid(), output[..., COUNT:]], -1)


def save(model):
    file = MODELS / "objects.new.onnx"
    torch.onnx.export(Scores(model).eval(), torch.zeros(1, 3, SIZE, SIZE), str(file), input_names=["photo"],
                      output_names=["output"], opset_version=17, dynamo=False)
    graph = onnx.load(file)
    halve_weights(graph)
    onnx.checker.check_model(graph)
    data = graph.SerializeToString()
    file.unlink()
    digest = hashlib.sha256(data).hexdigest()
    for old in MODELS.glob("objects.*.onnx"):
        old.unlink()
    (MODELS / f"objects.{digest[:8]}.onnx").write_bytes(data)
    print(f"objects.{digest[:8]}.onnx: {len(data)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--photos", type=int, default=150000)
    parser.add_argument("--epochs", type=float, default=30)
    parser.add_argument("--side", type=int, default=SIZE, help="a smaller photo goes faster, for the first part")
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()
    if not (args.folder / "labels.npz").exists():
        prepare(args.folder, args.photos)
    save(train(args.folder, args))


if __name__ == "__main__":
    main()
