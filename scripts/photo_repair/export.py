"""Write the trained nets for the app: weights as 8-bit numbers with one scale per channel, in files of at most 5 MB.

The app joins the parts again. Weights become 32-bit numbers when the model loads.

    python3 -m pip install numpy onnx torch opencv-python-headless
    python3 scripts/photo_repair/export.py scratches detector.pt
    python3 scripts/photo_repair/export.py colors color-ema.npz
    python3 scripts/photo_repair/export.py background eraser-ema.npz
    python3 scripts/photo_repair/export.py shadows shadows.pt
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import torch
from torch import nn
from torch.nn import functional as F

import color
import eraser
import scratches
import shadows

MODELS = Path(__file__).resolve().parents[2] / "prototype/models"
LARGEST_PART = 4_800_000
# Smaller tensors stay as they are, since they save nothing.
SMALLEST_PACKED = 2048


class Scratches(nn.Module):
    """How likely each pixel of a gray picture is damaged."""

    def __init__(self, path):
        super().__init__()
        self.net = scratches.Net()
        self.net.load_state_dict(torch.load(path, map_location="cpu"))
        # The app marks what is above a half. With this, it finds faint damage that the net is less sure of.
        self.shift = 2.2

    def forward(self, gray):
        return torch.sigmoid(self.net(gray) + self.shift)


class Colors(nn.Module):
    """The color of each part of a gray picture, as a and b of Lab. The picture is looked at from both sides."""

    def __init__(self, weights):
        super().__init__()
        keep, seen = weights.pop("keep"), weights.pop("hist")
        self.net = color.Net(len(keep), 601)
        self.net.load_state_dict(weights)
        # Training counted rare colors more, which is taken back here.
        share = seen[keep.numpy()] / seen[keep.numpy()].sum()
        self.register_buffer("rarity", torch.from_numpy(-np.log(0.85 * share + 0.15 / len(share))).float()[:, None, None])
        self.register_buffer("colors", torch.from_numpy(color.BIN[keep.numpy()]).T[:, :, None, None].float())

    def forward(self, gray):
        net = self.net
        up = lambda x: F.interpolate(x, scale_factor=2, mode="bilinear", align_corners=False)
        x = torch.cat((gray, gray.flip(3)))
        a = net.a(x)
        b = net.b(a)
        c = net.c(b)
        d = net.d(c)
        d = d + F.relu(net.g(d.mean((2, 3))))[:, :, None, None]
        y = net.o(net.w(torch.cat((up(net.v(torch.cat((up(net.u(torch.cat((up(d), c), 1))), b), 1))), a), 1)))
        scores = (y[:1] + y[1:].flip(3)) / 2 - self.rarity
        return F.conv2d(torch.softmax(scores / 0.85, 1), self.colors)


class Waves(nn.Module):
    """The same as eraser.Spectral for one size, with the Fourier transform as plain multiplications."""

    def __init__(self, part, size):
        super().__init__()
        self.a, self.f, self.b = part.a, part.f, part.b
        half = size // 2 + 1
        rows = torch.fft.fft(torch.eye(size), norm="ortho")
        self.register_buffer("rows_real", rows.real.clone())
        self.register_buffer("rows_imaginary", rows.imag.clone())
        self.register_buffer("across_real", rows.real[:, :half].clone())
        self.register_buffer("across_imaginary", rows.imag[:, :half].clone())
        # Back from half of the waves: the others mirror them, so all but the first and last count twice.
        twice = torch.full((half,), 2.0)
        twice[0] = twice[-1] = 1
        self.register_buffer("back_real", (rows.real[:, :half] * twice).T.clone())
        self.register_buffer("back_imaginary", (rows.imag[:, :half] * twice).T.clone())

    def forward(self, x):
        x = self.a(x)
        real, imaginary = x @ self.across_real, x @ self.across_imaginary
        waves = torch.cat((self.rows_real @ real - self.rows_imaginary @ imaginary,
                           self.rows_real @ imaginary + self.rows_imaginary @ real), 1)
        real, imaginary = self.f(waves).chunk(2, 1)
        # The way back turns the other way round.
        down_real = self.rows_real @ real + self.rows_imaginary @ imaginary
        down_imaginary = self.rows_real @ imaginary - self.rows_imaginary @ real
        return self.b(x + down_real @ self.back_real + down_imaginary @ self.back_imaginary)


class Shadows(nn.Module):
    """How likely each place is the shadow or the reflection of what the fourth channel marks. Looked at from both sides."""

    def __init__(self, path):
        super().__init__()
        self.net = shadows.create_net()
        self.net.load_state_dict(torch.load(path, map_location="cpu"))

    def forward(self, marked):
        x = torch.cat((marked[:, :3] * 2 - 1, marked[:, 3:]), 1)
        y = self.net(torch.cat((x, x.flip(3))))
        return torch.sigmoid(torch.maximum(y[:1], y[1:].flip(3)))


class Background(nn.Module):
    """A rough picture of what may be behind the marked place. The fourth channel marks it, and its colors are 0."""
    size = 128

    def __init__(self, weights):
        super().__init__()
        self.net = eraser.Net(32, 9)
        self.net.load_state_dict(weights)
        for block in self.net.m:
            for step in block:
                step.gg = Waves(step.gg, self.size // 8)

    def forward(self, marked):
        y = self.net.i(marked)
        for block in self.net.m:
            y = y + block(y)
        return torch.sigmoid(self.net.o(y))


def read_weights(path):
    with np.load(path) as file:
        return {name: torch.from_numpy(file[name].astype(np.float32) if file[name].dtype == np.float16 else file[name])
                if name != "hist" else file[name] for name in file.files}


def pack(model):
    """Keep large weights as whole numbers from -127 to 127, with a scale for each channel that comes out."""
    graph = model.graph
    nodes = []
    for tensor in list(graph.initializer):
        if tensor.data_type != TensorProto.FLOAT:
            continue
        values = numpy_helper.to_array(tensor)
        if values.size < SMALLEST_PACKED or values.ndim != 4:
            continue
        scale = np.maximum(np.abs(values).max(axis=(1, 2, 3), keepdims=True), 1e-12) / 127
        whole = np.round(values / scale).astype(np.int8)
        graph.initializer.remove(tensor)
        graph.initializer.extend([numpy_helper.from_array(whole, tensor.name + "_whole"),
                                  numpy_helper.from_array(scale.astype(np.float32), tensor.name + "_scale")])
        nodes += [helper.make_node("Cast", [tensor.name + "_whole"], [tensor.name + "_cast"], to=TensorProto.FLOAT),
                  helper.make_node("Mul", [tensor.name + "_cast", tensor.name + "_scale"], [tensor.name])]
    for node in reversed(nodes):
        graph.node.insert(0, node)
    onnx.checker.check_model(model, full_check=True)


def save(name, content):
    for old in MODELS.glob(f"{name}-*.onnx"):
        old.unlink()
    parts = -(-len(content) // LARGEST_PART)
    size = -(-len(content) // parts)
    for number in range(parts):
        part = content[number * size:(number + 1) * size]
        digest = hashlib.sha256(part).hexdigest()
        path = MODELS / f"{name}-{number + 1}.{digest[:8]}.onnx"
        path.write_bytes(part)
        print(f"{path.name}: {len(part)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("name", choices=("scratches", "colors", "background", "shadows"))
    parser.add_argument("weights", type=Path)
    args = parser.parse_args()
    if args.name == "scratches":
        model, example = Scratches(args.weights), torch.zeros(1, 1, 512, 640)
        sizes = {"picture": {2: "height", 3: "width"}, "result": {2: "height", 3: "width"}}
    elif args.name == "colors":
        model, example, sizes = Colors(read_weights(args.weights)), torch.zeros(1, 1, 192, 192), None
    elif args.name == "shadows":
        model, example, sizes = Shadows(args.weights), torch.zeros(1, 4, shadows.SIZE, shadows.SIZE), None
    else:
        model, example, sizes = Background(read_weights(args.weights)), torch.zeros(1, 4, Background.size, Background.size), None
    draft = MODELS / "draft.tmp"
    torch.onnx.export(model.eval(), example, str(draft), dynamo=False, opset_version=17, input_names=["picture"],
                      output_names=["result"], dynamic_axes=sizes)
    exported = onnx.load(draft)
    draft.unlink()
    pack(exported)
    save(args.name, exported.SerializeToString(deterministic=True))


if __name__ == "__main__":
    main()
