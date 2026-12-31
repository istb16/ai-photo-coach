"""Train the bundled model that takes the noise out of a photo.

It learns from small patches of ordinary photos, halved so that their own noise and compression almost disappear. Random
noise is added, and the network learns what to change to get the patch back, given how strong the noise is. It has the
layers of FFDNet (https://arxiv.org/abs/1710.04026), but starts from random numbers and adds its result to the photo.
prototype/gpu-network.js runs it, and docs/design/editing.md has the results.

`photos` is a folder of JPEG files, 1024 pixels on the longest side. The weights in use came from 8,954 training photos
of Open Images that are listed as CC BY 2.0, and an hour on four CPU cores. Another run gives other weights.

    python3 -m pip install numpy opencv-python-headless torch
    python3 scripts/train_noise_model.py /tmp/photos --minutes 60
"""
import argparse
import hashlib
from multiprocessing import Pool
from pathlib import Path
import random
from time import monotonic

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional

from build_detail_models import MODELS, pack

WIDE, DEEP = 96, 12
PATCH, CROP, BATCH = 96, 64, 16
RATE = 1e-3
STRONGEST = 70 / 255
# At first the squared error, which gets the network going. Then the plain one, which keeps detail.
SQUARED_STEPS = 1500


def read_patches(path):
    photo = cv2.imread(str(path))
    if photo is None:
        return None
    photo = cv2.resize(photo[:, :, ::-1], None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    height, width = photo.shape[:2]
    if min(height, width) < 200:
        return None
    pick = random.Random(path.stem)
    places = [(pick.randrange(height - PATCH), pick.randrange(width - PATCH)) for _ in range(16)]
    patches = [photo[top:top + PATCH, left:left + PATCH] for top, left in places]
    # Mostly patches with something in them, and two calm ones.
    patches.sort(key=lambda patch: -np.abs(np.diff(patch.astype(np.float32), axis=0)).mean())
    return np.stack(patches[:6] + patches[8:10])


def create_network():
    layers = [nn.Conv2d(13, WIDE, 3, padding=1), nn.PReLU(WIDE)]
    for _ in range(DEEP - 2):
        layers += [nn.Conv2d(WIDE, WIDE, 3, padding=1), nn.PReLU(WIDE)]
    layers.append(nn.Conv2d(WIDE, 12, 3, padding=1))
    with torch.no_grad():
        for layer in layers[::2]:
            nn.init.zeros_(layer.bias)
            nn.init.normal_(layer.weight, 0, 0.5 * (2 / (9 * layer.in_channels)) ** 0.5)
            if layer.in_channels == layer.out_channels:
                # Start by passing everything on, so that a deep chain learns from the first step.
                layer.weight.mul_(0.4).add_(nn.init.dirac_(torch.empty_like(layer.weight)))
        layers[-1].weight.mul_(0.2)
    return nn.Sequential(*layers)


def clean(network, photos, noise):
    """The first and the last layer need all bits, so they stay out of the 16-bit numbers."""
    level = noise.expand(len(photos), 1, photos.shape[2] // 2, photos.shape[3] // 2)
    values = torch.cat([functional.pixel_unshuffle(photos, 2), level], 1)
    with torch.autocast("cpu", enabled=False):
        values = network[1](network[0](values))
    values = network[2:-1](values)
    with torch.autocast("cpu", enabled=False):
        return photos + functional.pixel_shuffle(network[-1](values.float()), 2)


def random_batch(patches):
    picked = []
    for index in np.random.randint(0, len(patches), BATCH):
        top, left = np.random.randint(0, PATCH - CROP + 1, 2)
        patch = np.rot90(patches[index, top:top + CROP, left:left + CROP], np.random.randint(4))
        picked.append(patch[:, ::-1] if np.random.rand() < 0.5 else patch)
    return torch.from_numpy(np.stack(picked).transpose(0, 3, 1, 2).copy()).float() / 255


def train(patches, minutes):
    network = create_network().to(memory_format=torch.channels_last)
    average = {name: value.clone() for name, value in network.state_dict().items()}
    optimizer = torch.optim.AdamW(network.parameters(), RATE, weight_decay=1e-5)
    started, step = monotonic(), 0
    while (done := (monotonic() - started) / 60 / minutes) < 1:
        for group in optimizer.param_groups:
            group["lr"] = RATE * min(1, step / 200) * (0.02 + 0.98 * (1 + np.cos(np.pi * done)) / 2)
        photos = random_batch(patches)
        # Weak noise, as in most photos, comes up most often.
        noise = torch.rand(BATCH, 1, 1, 1) ** 2 * STRONGEST + 1 / 255
        noisy = (photos + torch.randn_like(photos) * noise).contiguous(memory_format=torch.channels_last)
        with torch.autocast("cpu", torch.bfloat16):
            result = clean(network, noisy, noise)
        squared = ((result - photos) / (noise + 0.01)) ** 2
        loss = squared.mean() if step <= SQUARED_STEPS else (squared + 1e-4).sqrt().mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(network.parameters(), 1)
        optimizer.step()
        step += 1
        share = 1 - min(0.999, step / (step + 10))
        for name, value in network.state_dict().items():
            average[name].lerp_(value, share)
        if step % 1000 == 0:
            print(f"{step} steps, {done:.0%}, loss {loss.item():.4f}", flush=True)
    return average


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", type=Path)
    parser.add_argument("--minutes", type=float, default=60)
    args = parser.parse_args()
    with Pool() as pool:
        patches = [found for found in pool.imap(read_patches, sorted(args.photos.glob("*.jpg")), 16) if found is not None]
    weights = {name: value.numpy() for name, value in train(np.concatenate(patches), args.minutes).items()}
    save(weights)


def save(weights):
    packed = pack({f"model.{name}": value for name, value in weights.items()})
    digest = hashlib.sha256(packed).hexdigest()
    for old in MODELS.glob("noise.*.bin"):
        old.unlink()
    (MODELS / f"noise.{digest[:8]}.bin").write_bytes(packed)
    print(f"noise.{digest[:8]}.bin: {len(packed)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
