"""Build the bundled weights that bring out detail, from the published PyTorch file.

prototype/gpu-network.js runs them without a model format: for each layer, the file holds the weights, the bias and the
slopes of the PReLU that follows, padded with zeros to a multiple of four channels, all as 16-bit numbers.
PyTorch is not needed. scripts/train_noise_model.py makes the weights that take out noise, and packs them the same way.

    python3 -m pip install numpy
    curl -L -O https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth
    python3 scripts/build_detail_models.py realesr-general-x4v3.pth
"""
import argparse
from collections import OrderedDict
import hashlib
from io import BytesIO
from pathlib import Path
import pickle
from zipfile import ZipFile

import numpy as np

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
NAME = "realesr-general-x4v3"
SOURCE = "8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292"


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
    archive = ZipFile(BytesIO(data))
    folder = archive.namelist()[0].split("/")[0]

    def tensor(key, offset, size, stride, *_):
        return view(np.frombuffer(archive.read(f"{folder}/data/{key}"), "<f4"), offset, size, stride)

    return WeightsReader(archive.open(f"{folder}/data.pkl"), tensor).load()["params"]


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
            parts.append(padded(weights[f"{name.split('.')[0]}.{number + 1}.weight"], (0,)))
    return np.concatenate([part.ravel() for part in parts]).astype("<f2").tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source
    data = source.read_bytes()
    assert hashlib.sha256(data).hexdigest() == SOURCE, f"{source} is not the published file"
    packed = pack(read_weights(data))
    digest = hashlib.sha256(packed).hexdigest()
    (MODELS / f"{NAME}.{digest[:8]}.bin").write_bytes(packed)
    print(f"{NAME}.{digest[:8]}.bin: {len(packed)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
