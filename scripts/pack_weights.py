"""Write the weights of a chain of convolutions the way prototype/gpu-network.js reads them, without a model format.

For each layer, the file holds the weights, the bias and the slopes of the PReLU that follows, padded with zeros to a
multiple of four channels, all as 16-bit numbers.
"""
import hashlib
from pathlib import Path

import numpy as np

MODELS = Path(__file__).resolve().parents[1] / "prototype/models"


def padded(values, axes):
    return np.pad(values, [(0, -size % 4 if axis in axes else 0) for axis, size in enumerate(values.shape)])


def pack(layers):
    """`layers` are convolutions with a PReLU after each but the last, as in nn.Sequential."""
    parts = []
    for layer in layers:
        weights = {name: value.detach().numpy() for name, value in layer.named_parameters()}
        if "bias" in weights:
            parts += [padded(weights["weight"], (0, 1)), padded(weights["bias"], (0,))]
        else:
            parts.append(padded(weights["weight"], (0,)))
    return np.concatenate([part.ravel() for part in parts]).astype("<f2").tobytes()


def save(name, layers):
    """Put the file in place of the one before, with the start of its SHA-256 in its name."""
    packed = pack(layers)
    digest = hashlib.sha256(packed).hexdigest()
    for old in MODELS.glob(f"{name}.*.bin"):
        old.unlink()
    (MODELS / f"{name}.{digest[:8]}.bin").write_bytes(packed)
    print(f"{name}.{digest[:8]}.bin: {len(packed)} bytes, SHA-256 {digest}")
