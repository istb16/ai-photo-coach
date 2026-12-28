"""Rebuild prototype/models/nanodet-plus-416.56eaa98f.onnx from the official NanoDet-Plus release.

The weights are stored as 16-bit floats and cast back to 32 bits when the model loads,
which halves the download. Needs `pip install onnx numpy`.
"""
import argparse
import hashlib
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SOURCE = "https://github.com/RangiLyu/nanodet/releases/download/v1.0.0-alpha-1/nanodet-plus-m_416.onnx"
SOURCE_SHA256 = "59d2f166088889c902f523bf08079391993491324f0d84847e3c4016a8f7cc3d"
OUTPUT = Path(__file__).resolve().parents[1] / "prototype/models/nanodet-plus-416.56eaa98f.onnx"
SMALLEST = 64  # Shorter constants stay as they are; storing them in 16 bits saves nothing.


def halve_weights(model):
    graph = model.graph
    weights = {weight.name for weight in graph.initializer}
    # The release also lists its weights as inputs, which stops the runtime from optimizing them.
    inputs = [item for item in graph.input if item.name not in weights]
    del graph.input[:]
    graph.input.extend(inputs)
    casts = []
    for weight in graph.initializer:
        if weight.data_type != TensorProto.FLOAT:
            continue
        values = numpy_helper.to_array(weight)
        if values.size < SMALLEST:
            continue
        name = weight.name
        weight.CopyFrom(numpy_helper.from_array(values.astype(np.float16), f"{name}_half"))
        casts.append(helper.make_node("Cast", [f"{name}_half"], [name], to=TensorProto.FLOAT))
    nodes = [*casts, *graph.node]
    del graph.node[:]
    graph.node.extend(nodes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    with urlopen(SOURCE) as response:
        original = response.read()
    digest = hashlib.sha256(original).hexdigest()
    if digest != SOURCE_SHA256:
        raise SystemExit(f"Unexpected source file: SHA-256 {digest}")
    model = onnx.load_from_string(original)
    halve_weights(model)
    onnx.checker.check_model(model)
    onnx.save(model, args.output)
    print(f"{args.output}: {args.output.stat().st_size} bytes, "
          f"SHA-256 {hashlib.sha256(args.output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
