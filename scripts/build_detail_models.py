"""Build the bundled weights that take out noise and bring out detail, from the published PyTorch files.

prototype/gpu-network.js runs them without a model format: for each layer, the file holds the weights, the bias and the
slopes of the PReLU that follows, padded with zeros to a multiple of four channels, all as 16-bit numbers.
PyTorch is not needed.

    python3 -m pip install numpy
    curl -L -O https://github.com/cszn/KAIR/releases/download/v1.0/ffdnet_color.pth
    curl -L -O https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth
    python3 scripts/build_detail_models.py ffdnet_color.pth realesr-general-x4v3.pth
"""
import argparse
from collections import OrderedDict
import hashlib
from io import BytesIO
from pathlib import Path
import pickle
import struct
from zipfile import ZipFile, is_zipfile

import numpy as np

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
SOURCES = {
    "ffdnet-color": "286f04f7e3a20254c067ba95efb5d3339f4fc8a09a365a93cd469184d4cdb279",
    "realesr-general-x4v3": "8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292",
}


class WeightsReader(pickle.Unpickler):
    """Reads tensors of 32-bit numbers only, and refuses anything else that a pickle could run."""

    def __init__(self, stream, tensor):
        super().__init__(stream)
        self.tensor = tensor

    def find_class(self, module, name):
        allowed = {
            ("collections", "OrderedDict"): OrderedDict, ("torch", "FloatStorage"): "FloatStorage",
            ("torch._utils", "_rebuild_tensor_v2"): self.tensor,
        }
        if (module, name) not in allowed:
            raise pickle.UnpicklingError(f"Unexpected {module}.{name}")
        return allowed[module, name]

    def persistent_load(self, identity):
        return identity[2]


def view(values, offset, size, stride):
    return np.lib.stride_tricks.as_strided(values[offset:], size, [4 * step for step in stride]).copy()


def read_weights(data):
    stream = BytesIO(data)
    if is_zipfile(stream):
        archive = ZipFile(stream)
        folder = archive.namelist()[0].split("/")[0]

        def tensor(key, offset, size, stride, *_):
            return view(np.frombuffer(archive.read(f"{folder}/data/{key}"), "<f4"), offset, size, stride)

        weights = WeightsReader(archive.open(f"{folder}/data.pkl"), tensor).load()
        return weights["params"]
    # The older format keeps the numbers after five pickles, the fourth of which describes the tensors.
    stream.seek(0)
    parts = [WeightsReader(stream, lambda *description: description).load() for _ in range(5)]
    storages = {}
    for key in parts[4]:
        count, = struct.unpack("<q", stream.read(8))
        storages[key] = np.frombuffer(stream.read(4 * count), "<f4")
    return {name: view(storages[key], *place[:3]) for name, (key, *place) in parts[3].items()}


def padded(values, axes):
    return np.pad(values, [(0, -size % 4 if axis in axes else 0) for axis, size in enumerate(values.shape)])


def pack(weights):
    layers = sorted((int(name.split(".")[1]), name.rsplit(".", 1)[0]) for name in weights
                    if name.endswith(".weight") and weights[name].ndim == 4)
    parts = []
    for number, name in layers:
        kernel, bias = weights[f"{name}.weight"], weights[f"{name}.bias"]
        parts += [padded(kernel, (0, 1)), padded(bias, (0,))]
        if number != layers[-1][0]:
            # A ReLU is a PReLU without slopes.
            slopes = weights.get(f"{name.split('.')[0]}.{number + 1}.weight", np.zeros_like(bias))
            parts.append(padded(slopes, (0,)))
    return np.concatenate([part.ravel() for part in parts]).astype("<f2").tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("sources", type=Path, nargs=2, metavar=("ffdnet", "realesrgan"))
    for (name, expected), source in zip(SOURCES.items(), parser.parse_args().sources):
        data = source.read_bytes()
        assert hashlib.sha256(data).hexdigest() == expected, f"{source} is not the published file"
        packed = pack(read_weights(data))
        digest = hashlib.sha256(packed).hexdigest()
        (MODELS / f"{name}.{digest[:8]}.bin").write_bytes(packed)
        print(f"{name}.{digest[:8]}.bin: {len(packed)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
