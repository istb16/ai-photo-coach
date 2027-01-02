"""Trains the net that marks scratches, creases and chips in old photos, from random weights.

The damage is drawn into clean photos by code, so that no damaged photo is copied. Blur, grain and JPEG come after it, as
in a scan. Letters, curves and collars that must stay are drawn in before it. The photos are those of photos.py.
Places that the net marks by mistake come back more often, since cords, wires and letters are easily taken for scratches.
The weights in use are a mix of two of several shorter runs on a processor, about four hours in all, with more photos of
cords, glasses, letters, lines, faces and clothes than photos.py picks. This script does it in one run, which gives other
weights, so measure the result again.

usage: python scratches.py FOLDER HOURS [batch]      (FOLDER/photos from photos.py; continues from FOLDER/scratches.pt)
"""
from collections import deque
import copy
import glob
import os
import random
import sys
import time

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

SIZE = 256
LETTERS = list("0123456789ABCDEFGHKLMNPRSTUWXYZ")


def step(before, after, stride=1):
    return nn.Sequential(nn.Conv2d(before, after, 3, stride, 1, bias=False), nn.BatchNorm2d(after), nn.ReLU())


class Context(nn.Module):
    """Two more levels below the net, so that it sees what a line belongs to. They start as no change."""

    def __init__(self, width, inner):
        super().__init__()
        self.a = nn.Sequential(step(width, inner, 2), step(inner, inner))
        self.b = nn.Sequential(step(inner, inner, 2), step(inner, inner), step(inner, inner))
        self.c = step(2 * inner, inner)
        self.o = nn.Conv2d(inner, width, 3, padding=1)
        nn.init.zeros_(self.o.weight)
        nn.init.zeros_(self.o.bias)

    def forward(self, x):
        near = self.a(x)
        far = F.interpolate(self.b(near), size=near.shape[2:], mode="bilinear", align_corners=False)
        return x + F.interpolate(self.o(self.c(torch.cat((near, far), 1))), size=x.shape[2:], mode="bilinear", align_corners=False)


class Net(nn.Module):
    """A small U-Net of plain 3×3 convolutions."""

    def __init__(self, widths=(24, 48, 96, 144, 176), inner=112):
        super().__init__()
        pairs = list(zip(widths[:-1], widths[1:]))
        self.i = step(1, widths[0])
        self.d = nn.ModuleList(nn.Sequential(step(a, b, 2), step(b, b)) for a, b in pairs)
        self.u = nn.ModuleList(step(a + b, a) for a, b in pairs)
        self.x = Context(widths[-1], inner)
        self.o = nn.Conv2d(widths[0], 1, 3, padding=1)

    def forward(self, x):
        levels = [self.i(x)]
        for down in self.d:
            levels.append(down(levels[-1]))
        y = self.x(levels.pop())
        for up in reversed(self.u):
            y = up(torch.cat((F.interpolate(y, scale_factor=2, mode="bilinear", align_corners=False), levels.pop()), 1))
        return self.o(y)


def noise(chance, size, grain):
    cells = int(size / grain) + 3
    field = cv2.resize(chance.standard_normal((cells, cells)).astype(np.float32), (size, size), interpolation=cv2.INTER_CUBIC)
    return (field - field.mean()) / (field.std() + 1e-6)


def walk(chance, start, angle, steps, length, wobble):
    points = [np.array(start, float)]
    drift = 0
    for _ in range(steps):
        drift = 0.8 * drift + chance.normal(0, wobble)
        if chance.random() < 0.08:
            angle += chance.normal(0, 0.5)
        points.append(points[-1] + length * np.array([np.cos(angle + drift), np.sin(angle + drift)]))
    return points, angle


def draw_line(chance, layer, points, width, strength, gaps):
    """A line whose width changes, with pieces left out."""
    is_drawn, swing = True, 0
    for start, end in zip(points[:-1], points[1:]):
        if chance.random() < gaps:
            is_drawn = not is_drawn
        swing = 0.7 * swing + chance.normal(0, 0.6)
        if not is_drawn:
            continue
        here = max(0.5, width * np.exp(swing * 0.6))
        piece = np.zeros_like(layer)
        ends = [tuple(int(value) for value in np.round(point * 16)) for point in (start, end)]
        cv2.line(piece, *ends, float(min(1, here) * strength * chance.uniform(0.75, 1)), max(1, int(np.ceil(here))), cv2.LINE_AA, 4)
        np.maximum(layer, piece, out=layer)


def draw_damage(chance, kind, size):
    layer = np.zeros((size, size), np.float32)
    anywhere = lambda: (chance.uniform(0, size), chance.uniform(0, size))
    if kind == "crease":
        width = np.exp(chance.uniform(np.log(0.7), np.log(1.2 + 3.8 * (size / 512) ** 1.5)))
        side = chance.integers(4)
        start = [(chance.uniform(0, size), 0), (chance.uniform(0, size), size), (0, chance.uniform(0, size)), (size, chance.uniform(0, size))][side]
        angle = [np.pi / 2, -np.pi / 2, 0, np.pi][side] + chance.normal(0, 0.6)
        if chance.random() < 0.35:
            start, angle = anywhere(), chance.uniform(0, 6.3)
        length = chance.uniform(3, 9)
        points, angle = walk(chance, start, angle, int(chance.uniform(15, 140) * size / 512), length, chance.uniform(0.03, 0.3))
        draw_line(chance, layer, points, width, 1, chance.choice([0, 0.03, 0.1]))
        for _ in range(chance.integers(0, 5)):
            branch, _ = walk(chance, points[chance.integers(len(points))], angle + chance.choice([-1, 1]) * chance.uniform(0.3, 1.5),
                             int(chance.uniform(5, 40) * size / 512), length, 0.2)
            draw_line(chance, layer, branch, width * chance.uniform(0.4, 0.9), chance.uniform(0.6, 1), 0.05)
    elif kind == "hairline":
        points, _ = walk(chance, anywhere(), chance.uniform(0, 6.3), int(chance.uniform(4, 35)), 6, 0.05)
        draw_line(chance, layer, points, chance.uniform(0.5, 1.3), 1, 0.1)
    elif kind == "long":  # a thin line over much of the photo
        side = chance.integers(4)
        start = [(chance.uniform(0, size), 0), (chance.uniform(0, size), size), (0, chance.uniform(0, size)), (size, chance.uniform(0, size))][side]
        angle = [np.pi / 2, -np.pi / 2, 0, np.pi][side] + chance.normal(0, 0.7)
        points, _ = walk(chance, start, angle, int(chance.uniform(12, 55)), 6, chance.uniform(0.01, 0.06))
        if chance.random() < 0.5:  # an even one
            corners = np.round(np.array(points[::5]) * 16).astype(np.int32)
            cv2.polylines(layer, [corners], False, 1.0, int(chance.integers(1, 4)), cv2.LINE_AA, 4)
        else:
            draw_line(chance, layer, points, chance.uniform(0.8, 1.8), 1, chance.choice([0, 0.02, 0.08]))
    elif kind == "break":  # a wide crack that shows the paper
        points, angle = walk(chance, anywhere(), chance.uniform(0, 6.3), int(chance.uniform(12, 50)), chance.uniform(3, 6), chance.uniform(0.05, 0.35))
        width = np.exp(chance.uniform(np.log(2), np.log(7)))
        draw_line(chance, layer, points, width, 1, chance.choice([0, 0.04]))
        for _ in range(chance.integers(0, 4)):
            branch, _ = walk(chance, points[chance.integers(len(points))], angle + chance.choice([-1, 1]) * chance.uniform(0.3, 1.5),
                             int(chance.uniform(3, 20)), 4, 0.25)
            draw_line(chance, layer, branch, width * chance.uniform(0.2, 0.7), 1, 0.05)
    elif kind == "flecks":  # short white strokes where the paper shows
        for _ in range(chance.integers(1, 5)):
            angle = chance.uniform(0, 6.3) if chance.random() < 0.5 else np.pi / 2 + chance.normal(0, 0.15)
            points, _ = walk(chance, anywhere(), angle, int(chance.integers(3, 13)), chance.uniform(1.2, 3), chance.uniform(0.02, 0.3))
            draw_line(chance, layer, points, chance.uniform(0.9, 3), chance.uniform(0.8, 1), chance.choice([0, 0.15]))
    elif kind == "dust":
        for _ in range(int(chance.uniform(2, 20))):
            points, _ = walk(chance, anywhere(), chance.uniform(0, 6.3), int(chance.integers(1, 6)), chance.uniform(1, 3), 0.5)
            draw_line(chance, layer, points, chance.uniform(0.5, 2), chance.uniform(0.5, 1), 0)
    elif kind == "chip":
        for _ in range(int(chance.uniform(1, 4))):
            radius = np.exp(chance.uniform(np.log(1.5), np.log(10 * (size / 512) ** 1.6)))
            turn = np.linspace(0, 6.28, 16)[:-1]
            uneven = np.convolve(chance.uniform(0.3, 1.3, 17), [0.3, 0.4, 0.3], "valid")
            outline = anywhere() + np.c_[np.cos(turn), np.sin(turn) * chance.uniform(0.3, 1)] * (radius * uneven)[:, None]
            cv2.fillPoly(layer, [np.round(outline * 16).astype(np.int32)], 1.0, cv2.LINE_AA, 4)
    else:  # a corner that was torn off
        across, down = chance.choice([0, size]), chance.choice([0, size])
        width, height = chance.uniform(0.05, 0.25, 2) * size
        share = np.linspace(0, 1, 14)
        edge = np.c_[across + (1 if across == 0 else -1) * width * (1 - share), down + (1 if down == 0 else -1) * height * share]
        cv2.fillPoly(layer, [np.vstack([edge + chance.normal(0, 3, (14, 2)), [[across, down]]]).astype(np.int32)], 1.0, 16)
    return cv2.GaussianBlur(layer, (0, 0), chance.uniform(0.3, 1.6))


def fold(chance, picture):
    """A faint, nearly straight fold with a light and a dark side."""
    size = len(picture)
    first, second = chance.uniform(0.05, 0.95) * size, chance.normal(0, 0.1) * size
    share = np.linspace(0, 1, size // 8)
    if chance.random() < 0.4:
        start = chance.uniform(0, 0.6)
        share = np.linspace(start, min(1, start + chance.uniform(0.25, 0.8)), size // 8)
    across = first + second * share + np.cumsum(chance.normal(0, chance.uniform(0.05, 0.6), len(share)))
    points = np.c_[across, share * size]
    layer, width = np.zeros_like(picture), chance.uniform(0.8, 3.2)
    draw_line(chance, layer, list(points), width, 1, chance.choice([0, 0.03, 0.08]))
    layer = cv2.GaussianBlur(layer, (0, 0), chance.uniform(0.5, 1.5))
    layer /= max(layer.max(), 0.3)
    shadow = np.roll(layer, round(width * 1.3), 1)
    along = np.clip(1 + 0.45 * noise(chance, size, chance.uniform(10, 60)), 0.25, 1.6)
    if chance.random() < 0.5:
        layer, shadow = layer.T, shadow.T
    height = np.exp(chance.uniform(np.log(0.05), np.log(0.3)))
    light = chance.uniform(0, 0.2) if chance.random() < 0.15 else chance.uniform(0.75, 1)
    change = np.clip(light - picture, -height, height) * layer * along
    picture = picture + change - chance.uniform(0, 0.5) * height * shadow * (1 - layer) * along
    return picture, (layer > 0.35) & (np.abs(change) > 0.03)


def draw_kept(chance, gray):
    """Clean shapes that are no damage. Straight lines look like scratches, so only the photos show which of them to keep."""
    gray = gray.copy()
    size = len(gray)
    kind = chance.random()
    light = int(chance.choice([chance.integers(180, 256), chance.integers(0, 60)]))
    if kind < 0.22:
        for _ in range(chance.integers(1, 4)):
            text = "".join(chance.choice(LETTERS, chance.integers(1, 7)))
            place = (int(chance.uniform(0, 0.8) * size), int(chance.uniform(0.05, 1) * size))
            cv2.putText(gray, text, place, int(chance.integers(0, 8)), float(chance.uniform(0.3, 1.4)), light, int(chance.integers(1, 3)), 16)
    elif kind < 0.34:
        for _ in range(chance.integers(1, 4)):
            x, y = chance.uniform(0, size, 2)
            axes = (int(chance.uniform(8, size / 4)), int(chance.uniform(6, size / 4)))
            cv2.ellipse(gray, (int(x), int(y)), axes, chance.uniform(0, 180), 0, chance.uniform(120, 360), light, int(chance.integers(1, 4)), 16)
    elif kind < 0.42:
        x, y, s = chance.uniform(0.2, 0.8) * size, chance.uniform(0.3, 0.9) * size, chance.uniform(0.03, 0.14) * size
        collar = [(x, y + s), (x - s, y), (x - s * 0.75, y - s * 0.2), (x, y + s * 0.6), (x + s * 0.75, y - s * 0.2), (x + s, y)]
        cv2.fillPoly(gray, [np.array(collar, np.int32)], int(chance.integers(190, 250)), 16)
    return gray


def damaged(chance, gray):
    """A damaged copy of a gray square, and where the damage is."""
    size = len(gray)
    picture = cv2.GaussianBlur(draw_kept(chance, gray).astype(np.float32) / 255, (0, 0), chance.uniform(0.3, 1.6))
    low, high = chance.uniform(0, 0.25), chance.uniform(0.6, 1)
    picture = low + (high - low) * picture ** chance.uniform(0.7, 1.3) + noise(chance, size, size / 3) * chance.uniform(0, 0.03)
    marks = np.zeros((size, size), bool)
    if chance.random() > 0.3:
        kinds = (["crease"] * chance.integers(1, 4) + ["hairline"] * chance.integers(0, 4) + ["dust"] * chance.integers(0, 3)
                 + ["chip"] * chance.integers(0, 3) + ["corner"] * int(chance.random() < 0.12)
                 + ["long"] * int(chance.random() < 0.2) + ["break"] * int(chance.random() < 0.2)
                 + ["flecks"] * int(chance.random() < 0.3))
        if chance.random() < 0.4:
            # Faint damage is easier to miss next to clear damage, so it also comes alone.
            kinds = kinds if chance.random() < 0.5 else []
            for _ in range(chance.integers(1, 4)):
                picture, creased = fold(chance, picture)
                marks |= creased
        for kind in kinds:
            layer = draw_damage(chance, kind, size)
            weakest, strongest = {"hairline": (0.2, 0.7), "long": (0.35, 1), "break": (0.75, 1), "flecks": (0.8, 1)}.get(kind, (0.3, 1))
            strength = chance.uniform(weakest, strongest)
            light = chance.uniform(0, 0.2) if chance.random() < 0.15 and kind not in ("break", "flecks") else chance.uniform(0.72, 1.02)
            layer = np.clip(layer * (1 + 0.2 * noise(chance, size, 3)), 0, 1) * strength
            around = np.clip(cv2.GaussianBlur(layer, (0, 0), chance.uniform(2, 6)) - layer, 0, 1)
            picture = picture * (1 - chance.uniform(-0.1, 0.3) * around)
            before = picture
            picture = picture + (light - picture) * layer
            marks |= (layer > 0.18) & (abs(before - picture) > 0.035)
    # The scan comes after the damage.
    picture = cv2.GaussianBlur(picture, (0, 0), np.exp(chance.uniform(np.log(0.2), np.log(1.8))))
    grain = 0.6 * noise(chance, size, chance.uniform(1, 2)) + 0.4 * noise(chance, size, chance.uniform(2, 4))
    picture = ((picture + grain * chance.uniform(0, 0.035)).clip(0, 1) * 255).astype(np.uint8)
    if chance.random() < 0.7:
        picture = cv2.imdecode(cv2.imencode(".jpg", picture, [cv2.IMWRITE_JPEG_QUALITY, int(chance.uniform(40, 95))])[1], 0)
    return picture, marks


class Photos(Dataset):
    def __init__(self, paths, is_fixed=False):
        self.paths, self.is_fixed = paths, is_fixed

    def __len__(self):
        return len(self.paths)

    def __getitem__(self, number):
        """`number` is a photo, or a photo and the corner of the part to use."""
        number, *corner = number if isinstance(number, tuple) else (number,)
        chance = np.random.default_rng(number if self.is_fixed else None)
        gray = cv2.imread(self.paths[number], cv2.IMREAD_GRAYSCALE)
        y, x = corner or (int(chance.integers(0, side - SIZE + 1)) for side in gray.shape)
        picture, marks = damaged(chance, gray[y:y + SIZE, x:x + SIZE])
        return torch.from_numpy(picture)[None].float() / 127.5 - 1, torch.from_numpy(marks)[None].float(), torch.tensor([number, y, x])


class Order:
    """Batches of random photos. A quarter of each are places that the net marked by mistake lately."""

    def __init__(self, count, size):
        self.count, self.size, self.mistakes = count, size, deque(maxlen=6000)

    def __len__(self):
        return self.count // self.size

    def __iter__(self):
        for _ in range(len(self)):
            again = self.size // 4 if len(self.mistakes) > 200 else 0
            yield [random.choice(self.mistakes) for _ in range(again)] + random.choices(range(self.count), k=self.size - again)


def measure(model, batches, device):
    """Which share of the marks is right, and which share of the damage is found."""
    right = marked = damage = 0
    with torch.no_grad():
        for picture, marks, _ in batches:
            found = model(picture.to(device)).cpu() > 0
            right += (found & (marks > 0)).sum().item()
            marked += found.sum().item()
            damage += marks.sum().item()
    return round(right / max(1, marked), 3), round(right / max(1, damage), 3)


def main():
    from awake import stay_awake
    stay_awake()
    cv2.setNumThreads(1)
    folder, hours = sys.argv[1], float(sys.argv[2])
    size = int(sys.argv[3]) if len(sys.argv) > 3 else 12
    device = "cuda" if torch.cuda.is_available() else "cpu"
    paths = sorted(glob.glob(f"{folder}/photos/*.jpg"))
    held = min(240, len(paths) // 5)
    workers = min(8, max(1, (os.cpu_count() or 2) - 2))
    order = Order(len(paths) - held, size)
    batches = DataLoader(Photos(paths[held:]), batch_sampler=order, num_workers=workers, persistent_workers=True)
    checks = DataLoader(Photos(paths[:held], is_fixed=True), 8)
    output = f"{folder}/scratches.pt"
    model = Net().to(device)
    if os.path.exists(output):
        model.load_state_dict(torch.load(output, map_location=device))
    average = copy.deepcopy(model).eval()
    optimizer = torch.optim.AdamW(model.parameters(), 2e-3, weight_decay=0.01)
    started, steps, limit = time.time(), 0, hours * 3600
    while time.time() - started < limit:
        for picture, marks, places in batches:
            share = (time.time() - started) / limit
            if share >= 1:
                break
            for group in optimizer.param_groups:
                group["lr"] = 2e-3 * min(1, (steps + 1) / 100) * max(0.02, 1 - share)
            picture, marks = picture.to(device), marks.to(device)
            scores = model(picture * (0.8 + 0.4 * torch.rand(1, device=device)) + 0.3 * torch.rand(1, device=device) - 0.15)
            shares = torch.sigmoid(scores)
            # Where a scratch ends is not exact, so the pixels around it do not count.
            counted = 1 - (F.max_pool2d(marks, 3, 1, 1) - marks)
            overlap = 1 - (2 * (shares * marks).sum() + 50) / ((shares * counted + marks).sum() + 50)
            each = F.binary_cross_entropy_with_logits(scores, marks, pos_weight=torch.tensor(3.0, device=device), reduction="none")
            wrong = shares.detach() * (1 - marks) * counted > 0.5
            order.mistakes.extend(tuple(place) for place, count in zip(places.tolist(), wrong.sum((1, 2, 3)).tolist()) if count > 40)
            loss = (each * counted).mean() + overlap + 8 * (shares ** 2 * (1 - marks) * counted).mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            steps += 1
            with torch.no_grad():
                for kept, new in zip(average.state_dict().values(), model.state_dict().values()):
                    if kept.is_floating_point():
                        kept.lerp_(new, 1 - min(0.998, steps / (steps + 20)))
                    else:
                        kept.copy_(new)
            if steps % 1000 == 0:
                print(steps, "right, found:", measure(average, checks, device), flush=True)
                torch.save(average.state_dict(), output)
    torch.save(average.state_dict(), output)
    print("end", steps, "right, found:", measure(average, checks, device))


if __name__ == "__main__":
    main()
