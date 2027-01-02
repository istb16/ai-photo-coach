"""Train the bundled model that takes the noise out of a photo.

It learns from small patches of ordinary photos, halved so that their own noise and compression almost disappear. Noise
is added, and the network learns what to change to get the patch back, given how strong the noise is. At first the noise
is random in every pixel. Then half of it is as a camera leaves it: blotchy, smoothed and compressed. The network has
the layers of FFDNet (https://arxiv.org/abs/1710.04026), but starts from random numbers and adds its result to the
photo. prototype/gpu-network.js runs it, and docs/design/editing.md has the results.

`photos` is a folder of JPEG files, 1024 pixels on the longest side. The weights in use came from 32,000 training photos
of Open Images that are listed as CC BY 2.0, and five hours and 80 minutes on four CPU cores. Another run
gives other weights.

    python3 -m pip install numpy opencv-python-headless torch
    python3 scripts/train_noise_model.py /tmp/photos --minutes 300 --camera-minutes 80
"""
import argparse
from multiprocessing import Pool, cpu_count
from pathlib import Path
from queue import Queue
import random
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic

import cv2
import numpy as np
import torch
from torch import distributed, multiprocessing, nn
from torch.nn import functional

from pack_weights import save

WIDE, DEEP = 96, 12
PATCH = 128
# Small crops at first, for more of them. Then larger ones, where less of the crop is next to its edge.
SMALL, LARGE, GROW = (8, 64), (4, 96), 0.25
RATE = 1e-3
# The even changes of the middle layers are this many times larger.
EVEN = 4
# The second part starts from a network that already knows much.
CAMERA_RATE = 4e-4
STRONGEST = 70 / 255
LUMA = np.float32([0.299, 0.587, 0.114])
ROUGH = np.float32([[1, -2, 1], [-2, 4, -2], [1, -2, 1]])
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
    places = [(pick.randrange(height - PATCH), pick.randrange(width - PATCH)) for _ in range(12)]
    patches = [photo[top:top + PATCH, left:left + PATCH] for top, left in places]
    # Mostly patches with something in them, and a calm one.
    patches.sort(key=lambda patch: -np.abs(np.diff(patch.astype(np.float32), axis=0)).mean())
    return np.stack(patches[:5] + patches[7:8])


def camera_noise(photo, pick):
    """A patch with noise as a camera leaves it, and how strong the app would take it to be (detail-worker.js)."""
    gamma = pick.uniform(1.8, 2.4)
    balance = np.float32([pick.uniform(0.45, 0.8), 1, pick.uniform(0.45, 0.8)])
    light = (photo.astype(np.float32) / 255) ** gamma * balance
    sensor = np.empty(photo.shape[:2], np.float32)
    for top, left, color in ((0, 0, 2), (0, 1, 1), (1, 0, 1), (1, 1, 0)):
        sensor[top::2, left::2] = light[top::2, left::2, color]
    # More light brings more noise, and some is always there.
    gain = np.exp(pick.uniform(np.log(1e-4), np.log(1.2e-2)))
    spread = np.sqrt(gain * sensor + (gain * pick.uniform(0.3, 2)) ** 2)
    noisy_sensor = sensor + pick.standard_normal(sensor.shape, np.float32) * spread
    way = (cv2.COLOR_BayerRG2RGB, cv2.COLOR_BayerRG2RGB_EA)[pick.integers(2)]
    smooth, smooth_color, sharpen = (
        pick.uniform(*limits) if pick.random() < 0.4 else 0 for limits in ((0.4, 0.9), (0.6, 1.6), (0.2, 0.9))
    )

    def develop(values):
        colors = cv2.demosaicing((values.clip(0, 1) * 65535).astype(np.uint16), way).astype(np.float32) / 65535
        colors = (colors / balance).clip(0, 1) ** (1 / gamma) * 255
        if smooth:
            colors = cv2.GaussianBlur(colors, (0, 0), smooth)
        if smooth_color:
            luma = (colors @ LUMA)[..., None]
            colors = luma + cv2.GaussianBlur(colors - luma, (0, 0), smooth_color)
        if sharpen:
            colors = colors + sharpen * (colors - cv2.GaussianBlur(colors, (0, 0), 1))
        return colors.clip(0, 255)

    # Only the noise goes onto the patch. Otherwise the network learns to draw the false colors of the sensor's mosaic.
    noisy = (photo + develop(noisy_sensor) - develop(sensor)).clip(0, 255)
    rough = np.abs(cv2.filter2D((noisy - photo) @ LUMA, -1, ROUGH)) / 6 * np.sqrt(np.pi / 2)
    rows, columns = (side // 16 for side in rough.shape)
    blocks = rough[:rows * 16, :columns * 16].reshape(rows, 16, columns, 16).mean((1, 3))
    level = 1.5 * np.quantile(blocks, pick.uniform(0.2, 0.5)) * pick.uniform(0.85, 1.2) + 3
    noisy = noisy.round().astype(np.uint8)
    if pick.random() < 0.85:
        noisy = cv2.imdecode(cv2.imencode(".jpg", noisy, [cv2.IMWRITE_JPEG_QUALITY, int(pick.integers(82, 99))])[1], 1)
    return noisy, min(75, level) / 255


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


def random_batch(patches, count, crop, pick):
    picked = []
    for index in pick.integers(0, len(patches), count):
        top, left = pick.integers(0, PATCH - crop + 1, 2)
        patch = np.rot90(patches[index, top:top + crop, left:left + crop], pick.integers(4))
        picked.append(patch[:, ::-1] if pick.random() < 0.5 else patch)
    return np.stack(picked)


def add_noise(photos, camera, pick):
    """Noise that is random in every pixel, and for the first `camera` photos noise as from a camera."""
    # Weak noise, as in most photos, comes up most often.
    level = pick.random((len(photos), 1, 1, 1), np.float32) ** 1.3 * STRONGEST + 1 / 255
    noisy = photos / np.float32(255) + pick.standard_normal(photos.shape, np.float32) * level
    for index in range(camera):
        photo, level[index] = camera_noise(photos[index], pick)
        noisy[index] = photo / np.float32(255)
    return noisy, level


def to_tensor(photos):
    return torch.from_numpy(photos.transpose(0, 3, 1, 2)).contiguous(memory_format=torch.channels_last)


def even_out(change):
    """Turn a change to a layer into one that is as strong in every direction.

    This is Muon (https://kellerjordan.github.io/posts/muon/). Most of the work happens on the small square matrix of
    products, which is much less than on the layer itself.
    """
    change = change / (change.norm() + 1e-7)
    products = change @ change.T
    turn = torch.eye(len(products))
    for first, third, fifth in [(3.4445, -4.7750, 2.0315)] * 3 + [(1.5, -0.5, 0)] * 2:
        now = turn @ products @ turn.T
        turn = first * turn + third * now @ turn + fifth * now @ (now @ turn)
    return turn @ change


class Optimizer:
    """Even changes for the middle layers, which learn several times faster that way. Adam for the rest."""

    def __init__(self, network, rate):
        self.rate = rate
        self.middle = [layer.weight for layer in network[2:-1] if isinstance(layer, nn.Conv2d)]
        self.momentum = [torch.zeros(len(weight), weight[0].numel()) for weight in self.middle]
        middle = {id(weight) for weight in self.middle}
        rest = [weight for weight in network.parameters() if id(weight) not in middle]
        self.adam = torch.optim.AdamW(rest, rate, betas=(0.9, 0.99), weight_decay=0)

    @torch.no_grad()
    def step(self, share):
        for group in self.adam.param_groups:
            group["lr"] = self.rate * share
        self.adam.step()
        for weight, momentum in zip(self.middle, self.momentum):
            change = weight.grad.flatten(1)
            momentum.mul_(0.95).add_(change)
            weight.sub_(even_out(change + 0.95 * momentum).view_as(weight), alpha=EVEN * self.rate * share)


def share_gradients(weights, done):
    """Average the gradients of all processes, and how far they are, so that they stay in step."""
    together = torch.cat([weight.grad.float().flatten() for weight in weights] + [torch.tensor([done])])
    distributed.all_reduce(together)
    together /= distributed.get_world_size()
    *gradients, done = together.split([weight.numel() for weight in weights] + [1])
    for weight, gradient in zip(weights, gradients):
        weight.grad = gradient.view_as(weight).clone()
    return done.item()


def train(rank, processes, folder, minutes, camera):
    """One process per core is faster than one process on all cores. Each learns from its own patches."""
    torch.set_num_threads(1)
    cv2.setNumThreads(1)
    meet = f"file://{folder}/meet-{camera}"
    distributed.init_process_group("gloo", init_method=meet, rank=rank, world_size=processes)
    torch.manual_seed(0)
    network = create_network()
    if camera:
        network.load_state_dict(torch.load(f"{folder}/weights.pt"))
    network = network.to(memory_format=torch.channels_last)
    average = {name: value.clone() for name, value in network.state_dict().items()}
    optimizer = Optimizer(network, CAMERA_RATE if camera else RATE)
    weights = list(network.parameters())
    patches = np.load(f"{folder}/patches.npy", mmap_mode="r")
    pick = np.random.default_rng([rank, camera])
    done, step, started = 0, 0, monotonic()
    batches = Queue(8)

    def fill():
        while True:
            photos = random_batch(patches, *(SMALL if done < GROW and not camera else LARGE), pick)
            noisy, level = add_noise(photos, camera, pick)
            batches.put((to_tensor(photos / np.float32(255)), to_tensor(noisy), torch.from_numpy(level)))

    Thread(target=fill, daemon=True).start()
    while done < 1:
        photos, noisy, noise = batches.get()
        with torch.autocast("cpu", torch.bfloat16):
            result = clean(network, noisy, noise)
        squared = ((result - photos) / (noise + 0.01)) ** 2
        loss = squared.mean() if step < SQUARED_STEPS and not camera else (squared + 1e-4).sqrt().mean()
        network.zero_grad()
        loss.backward()
        share = min(1, (step + 1) / 200) * (0.02 + 0.98 * (1 + np.cos(np.pi * min(1, done))) / 2)
        done = share_gradients(weights, (monotonic() - started) / 60 / minutes)
        nn.utils.clip_grad_norm_(weights, 1)
        optimizer.step(share)
        step += 1
        for name, value in network.state_dict().items():
            average[name].lerp_(value, 1 - min(0.999, step / (step + 10)))
        if rank == 0 and step % 1000 == 0:
            print(f"{step} steps, {done:.0%}, loss {loss.item():.4f}", flush=True)
    if rank == 0:
        torch.save(average, f"{folder}/weights.pt")
    distributed.destroy_process_group()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", type=Path)
    parser.add_argument("--minutes", type=float, default=300)
    parser.add_argument("--camera-minutes", type=float, default=80)
    args = parser.parse_args()
    with TemporaryDirectory() as folder:
        with Pool() as pool:
            read = pool.imap(read_patches, sorted(args.photos.glob("*.jpg")), 16)
            found = [patches for patches in read if patches is not None]
        np.save(f"{folder}/patches.npy", np.concatenate(found))
        del found
        processes = cpu_count()
        for minutes, camera in ((args.minutes, 0), (args.camera_minutes, LARGE[0] // 2)):
            multiprocessing.spawn(train, (processes, folder, minutes, camera), processes)
        network = create_network()
        network.load_state_dict(torch.load(f"{folder}/weights.pt"))
    save("noise", network)


if __name__ == "__main__":
    main()
