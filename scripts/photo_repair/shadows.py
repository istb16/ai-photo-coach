"""Trains the net that finds the shadow or the reflection of a marked thing, from random weights.

Things cut out of photos are put on other photos, and their shadows and reflections are drawn by code, so that it is known
where they lie. The photos are those of photos.py. The things come from the masks of Open Images (validation, CC BY 4.0).
The weights in use came from three runs of this kind on a processor, less than two hours in all. Water came in with the last one.
The weights from before and after it were averaged, which finds more in real photos.

usage: python shadows.py FOLDER HOURS [batch]      (FOLDER/photos from photos.py; continues from FOLDER/shadows.pt)
"""
from concurrent.futures import ThreadPoolExecutor
import copy
import csv
import glob
import io
import math
import os
import pickle
import sys
import time
import urllib.request
import zipfile

import cv2
import numpy as np
import torch
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

import attention

SIZE = 128
LARGEST_THING = 120
LISTS = "https://storage.googleapis.com/openimages/v5/"
# Parts of things and what stands in the ground give no whole shadow.
LEFT_OUT = {
    "Human face", "Human hair", "Human arm", "Human hand", "Human head", "Human nose", "Human eye", "Human mouth", "Human ear",
    "Human leg", "Human foot", "Human body", "Clothing", "Footwear", "Tree", "Window", "Wheel", "Tire", "House", "Building",
    "Food", "Flower", "Jeans", "Suit", "Dress", "Hat", "Glasses",
}


def create_net():
    return attention.Net(4, 1, 16, 160, 5, 5)


def download(address):
    with urllib.request.urlopen(address, timeout=60) as answer:
        return answer.read()


def cut_out(photo, mask):
    """The thing with its shape as the fourth channel. None when it is small or reaches the edge of the photo."""
    height, width = photo.shape[:2]
    mask = cv2.resize(mask, (width, height)) > 127
    rows, columns = np.where(mask)
    if len(rows) < 900:
        return None
    top, bottom, left, right = rows.min(), rows.max() + 1, columns.min(), columns.max() + 1
    if left < 3 or top < 3 or right > width - 3 or bottom > height - 3:
        return None
    scale = min(1, LARGEST_THING / max(bottom - top, right - left))
    thing = cv2.resize(photo[top:bottom, left:right], None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    shape = cv2.resize(mask[top:bottom, left:right].astype(np.float32), thing.shape[1::-1], interpolation=cv2.INTER_AREA)
    return np.dstack((thing, (shape * 255).astype(np.uint8)))


def collect_things(path):
    """Cut things out of the validation photos of Open Images once, and keep them in a file."""
    if os.path.exists(path):
        with open(path, "rb") as file:
            return pickle.load(file)
    names = dict(csv.reader(io.StringIO(download(LISTS + "class-descriptions-boxable.csv").decode())))
    masks = {}
    for part in "0124567":
        with zipfile.ZipFile(io.BytesIO(download(f"{LISTS}validation-masks/validation-masks-{part}.zip"))) as archive:
            masks.update({name: archive.read(name) for name in archive.namelist()})
    wanted = {}
    for row in csv.DictReader(io.StringIO(download(LISTS + "validation-annotations-object-segmentation.csv").decode())):
        if row["MaskPath"] in masks and names.get(row["LabelName"]) not in LEFT_OUT:
            wanted.setdefault(row["ImageID"], []).append(row["MaskPath"])

    def cut(photo_id):
        try:
            content = download(f"https://open-images-dataset.s3.amazonaws.com/validation/{photo_id}.jpg")
        except OSError:
            return []
        photo = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_REDUCED_COLOR_2)
        found = [cut_out(photo, cv2.imdecode(np.frombuffer(masks[name], np.uint8), 0)) for name in wanted[photo_id][:3]]
        return [thing for thing in found if thing is not None]

    with ThreadPoolExecutor(24) as threads:
        things = [thing for group in threads.map(cut, sorted(wanted)) for thing in group]
    with open(path, "wb") as file:
        pickle.dump(things, file)
    return things


def cast(chance, shape, x, y, kind):
    """Where the shadow or the reflection of a shape at x, y falls, from 0 to 1."""
    height, width = shape.shape
    base = y + height - 1 - height * 0.02
    if kind == "reflection":
        across, down = chance.normal(0, 0.04), chance.uniform(0.7, 1.05)
    else:
        across = chance.choice([-1, 1]) * chance.uniform(0, 1.6)
        down = chance.uniform(0.05, 0.75) if chance.random() < 0.5 else -chance.uniform(0.05, 0.5)
    # What is higher over the base falls further away.
    way = np.float32([[1, -across, x + across * (base - y)], [0, -down, base + down * (base - y)]])
    fallen = cv2.warpAffine(shape, way, (SIZE, SIZE), flags=cv2.INTER_LINEAR)
    if kind != "reflection" and chance.random() < 0.5:  # softer with distance
        far = np.clip(np.abs(np.arange(SIZE) - base) / (height * abs(down) + 1), 0, 1)[:, None].astype(np.float32)
        fallen = fallen * (1 - far) + cv2.GaussianBlur(fallen, (0, 0), chance.uniform(1.5, 5)) * far
    fallen = cv2.GaussianBlur(fallen, (0, 0), chance.uniform(0.4, 1.2) if chance.random() < 0.5 else chance.uniform(1, 3.5))
    if kind != "reflection" and chance.random() < 0.4:  # the dark place right under the thing
        under = np.zeros((SIZE, SIZE), np.float32)
        radii = (max(2, int(width * chance.uniform(0.35, 0.65))), max(1, int(height * chance.uniform(0.02, 0.09))))
        cv2.ellipse(under, (int(x + width / 2), int(base)), radii, 0, 0, 360, 1, -1)
        under = cv2.GaussianBlur(under, (0, 0), chance.uniform(1, 3))
        fallen = np.maximum(fallen, under) if chance.random() < 0.5 else under
    return fallen


def create_ripples(chance, bottom, height):
    """How far each row of a reflection slides sideways, and how much of it is seen."""
    rows = np.arange(SIZE, dtype=np.float32)
    strength = 0 if chance.random() < 0.5 else chance.uniform(0.3, 3)
    length, start = chance.uniform(4, 26), chance.uniform(0, 6)
    slide = strength * (np.sin(rows * 2 * np.pi / length + start) + 0.5 * np.sin(rows * 2 * np.pi / (length * 0.37) + 2 * start))
    seen = np.ones(SIZE, np.float32)
    for _ in range(chance.choice([0, 0, 1, 3])):
        row = chance.integers(SIZE)
        seen[row:row + chance.integers(1, 8)] = chance.uniform(0, 0.6)
    if chance.random() < 0.4:  # It fades with distance.
        seen *= np.clip(1.15 - np.clip(rows - bottom, 0, SIZE) / (height * chance.uniform(0.7, 2)), 0, 1)
    return slide, seen


def move_rows(picture, slide):
    columns, rows = np.meshgrid(np.arange(SIZE, dtype=np.float32), np.arange(SIZE, dtype=np.float32))
    return cv2.remap(picture, (columns + slide[:, None]).astype(np.float32), rows, cv2.INTER_LINEAR)


def create_ground(chance, photo):
    side = int(chance.integers(SIZE, min(photo.shape[:2]) + 1))
    y, x = (int(chance.integers(0, length - side + 1)) for length in photo.shape[:2])
    ground = cv2.resize(photo[y:y + side, x:x + side], (SIZE, SIZE), interpolation=cv2.INTER_AREA).astype(np.float32)
    if chance.random() < 0.5:
        ground = ground[:, ::-1].copy()
    if chance.random() < 0.35:  # plain ground
        noise = chance.normal(0, chance.uniform(1, 8), ground.shape).astype(np.float32)
        ground = cv2.GaussianBlur(ground, (0, 0), chance.uniform(1, 12)) * 0.9 + noise + 12
    if chance.random() < 0.35:  # water with waves
        waves = chance.standard_normal((chance.integers(20, SIZE + 1), chance.integers(4, 31))).astype(np.float32)
        waves = cv2.resize(waves, (SIZE, SIZE), interpolation=cv2.INTER_CUBIC)[:, :, None] * chance.uniform(3, 28)
        ground = cv2.GaussianBlur(ground, (0, 0), chance.uniform(4, 20)) * chance.uniform(0.4, 1) + waves + 10
    return ground


def create_example(chance, photo, things):
    """A picture of up to three things, the marks on the last of them, and where its shadow or reflection lies."""
    picture = create_ground(chance, photo)
    marks = dark = np.zeros((SIZE, SIZE), np.float32)
    count = chance.choice([1, 1, 2, 3])
    for number in range(count):
        is_last = number == count - 1
        thing = things[chance.integers(len(things))]
        scale = chance.uniform(0.28, 0.5) * SIZE / max(thing.shape[:2])
        thing = cv2.resize(thing, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA).astype(np.float32)
        if chance.random() < 0.5:
            thing = thing[:, ::-1].copy()
        height, width = thing.shape[:2]
        if is_last:
            space = chance.choice([6, 22, 40])
            x, y = int(chance.integers(20, max(22, SIZE - width - 20))), int(chance.integers(3, max(10, SIZE - height - space)))
        else:
            x, y = int(chance.integers(-(width // 3), SIZE - 2 * width // 3)), int(chance.integers(0, SIZE - 2 * height // 3))
        kind = chance.choice(["shadow"] * 3 + ["reflection"] * 3 + ["none"])
        gap = int(chance.integers(1, 10)) if kind == "reflection" and chance.random() < 0.25 else 0
        fallen = cast(chance, thing[:, :, 3] / 255, x, y + gap, kind) if kind != "none" else np.zeros((SIZE, SIZE), np.float32)
        if kind == "reflection":
            slide, seen = create_ripples(chance, y + height, height)
            fallen = move_rows(fallen, slide) * seen[:, None]
            over = np.float32([[1, 0, x], [0, -1, y + gap + 2 * height - 2]])
            share = cv2.warpAffine(np.ones((height, width), np.float32), over, (SIZE, SIZE))
            turned = cv2.warpAffine(thing[:, :, :3], over, (SIZE, SIZE)) / np.maximum(share, 1e-3)[:, :, None]
            turned = cv2.GaussianBlur(move_rows(turned, slide), (0, 0), chance.uniform(0.4, 2.5)) * chance.uniform(0.3, 1)
            strength = chance.uniform(0.25, 1) * fallen[:, :, None]
            picture = picture * (1 - strength) + turned * strength
        elif kind == "shadow":
            tint = np.float32([0.92 if chance.random() < 0.5 else 1, 0.97, 1])
            picture = picture * (1 - chance.uniform(0.25, 0.8) * fallen[:, :, None] * tint)
        placed = cv2.warpAffine(thing, np.float32([[1, 0, x], [0, 1, y]]), (SIZE, SIZE))
        share = cv2.GaussianBlur(placed[:, :, 3] / 255, (0, 0), 0.5)
        picture = picture * (1 - share[:, :, None]) + placed[:, :, :3] * share[:, :, None]
        if is_last:
            marks, dark = share, fallen * (1 - share)
    picture = (picture - 128) * chance.uniform(0.75, 1.2) + 128 + chance.uniform(-15, 15)
    marks = (marks > 0.4).astype(np.uint8)
    if chance.random() < 0.8:  # People paint a little more than the thing.
        reach = int(chance.integers(1, 6))
        marks = cv2.dilate(marks, np.ones((reach, reach), np.uint8))
    return picture.clip(0, 255).astype(np.uint8), marks, dark > 0.3


class Examples(Dataset):
    def __init__(self, paths, things, is_fixed=False):
        self.paths, self.things, self.is_fixed = paths, things, is_fixed

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, number):
        cv2.setNumThreads(1)
        chance = np.random.default_rng(number if self.is_fixed else None)
        picture, marks, dark = create_example(chance, cv2.imread(self.paths[number]), self.things)
        picture = torch.from_numpy(picture[:, :, ::-1].copy()).permute(2, 0, 1).float() / 127.5 - 1
        return torch.cat((picture, torch.from_numpy(marks)[None].float())), torch.from_numpy(dark)[None].float()


def measure(model, batches, device):
    """Which share of what was marked is right, and which share of the shadows is found."""
    right = marked = total = 0
    with torch.no_grad():
        for picture, dark in batches:
            free = picture[:, 3:] == 0
            found, dark = (model(picture.to(device)).cpu() > 0) & free, (dark > 0) & free
            right += (found & dark).sum().item()
            marked += found.sum().item()
            total += dark.sum().item()
    return round(right / max(1, marked), 3), round(right / max(1, total), 3)


def find_loss(scores, dark, free):
    shares = torch.sigmoid(scores) * free
    overlap = (2 * (shares * dark).sum((1, 2, 3)) + 20) / (shares.sum((1, 2, 3)) + (dark * free).sum((1, 2, 3)) + 20)
    return 4 * (F.binary_cross_entropy_with_logits(scores, dark, reduction="none") * free).mean() + (1 - overlap).mean()


def main():
    from awake import stay_awake
    stay_awake()
    folder, hours = sys.argv[1], float(sys.argv[2])
    size = int(sys.argv[3]) if len(sys.argv) > 3 else 24
    device = "cuda" if torch.cuda.is_available() else "cpu"
    things = collect_things(f"{folder}/things.pkl")
    paths = sorted(glob.glob(f"{folder}/photos/*.jpg"))
    held = min(192, len(paths) // 5)
    workers = min(8, max(1, (os.cpu_count() or 2) - 2))
    # OpenCV does not work in a process that was split off.
    batches = DataLoader(Examples(paths[held:], things[150:]), size, True, num_workers=workers, drop_last=True,
                         persistent_workers=True, multiprocessing_context="spawn")
    checks = DataLoader(Examples(paths[:held], things[:150], is_fixed=True), 32)
    output = f"{folder}/shadows.pt"
    model = create_net().to(device)
    if os.path.exists(output):
        model.load_state_dict(torch.load(output, map_location=device))
    average = copy.deepcopy(model).eval()
    optimizer = torch.optim.AdamW(model.parameters(), 1e-3, (0.9, 0.99), weight_decay=0.01)
    started, steps, limit = time.time(), 0, hours * 3600
    while time.time() - started < limit:
        for picture, dark in batches:
            share = (time.time() - started) / limit
            if share >= 1:
                break
            for group in optimizer.param_groups:
                group["lr"] = 1e-3 * min(1, (steps + 1) / 150) * (0.02 + 0.98 * (1 + math.cos(math.pi * share)) / 2)
            picture, dark = picture.to(device), dark.to(device)
            loss = find_loss(model(picture), dark, 1 - picture[:, 3:])
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1)
            optimizer.step()
            steps += 1
            with torch.no_grad():
                for kept, new in zip(average.parameters(), model.parameters()):
                    kept.lerp_(new, max(0.01, 1 / (steps / 10 + 1)))
            if steps % 1000 == 0:
                print(steps, "right, found:", measure(average, checks, device), flush=True)
                torch.save(average.state_dict(), output)
    torch.save(average.state_dict(), output)
    print("end", steps, "right, found:", measure(average, checks, device))


if __name__ == "__main__":
    main()
