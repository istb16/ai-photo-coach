"""Build the bundled outline model from the published U²-Netp ONNX file.

The weights stay the same, stored as 16-bit numbers. The input is fixed at 160 × 160 and the six side
outputs are left out. docs/verification/live-composition.md compares the input sizes.

    python3 -m pip install onnx onnxruntime
    curl -L -O https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx
    python3 scripts/build_outline_model.py u2netp.onnx
"""
import argparse
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnx.utils
import onnxruntime

SOURCE_SHA256 = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"
OUTPUT = Path(__file__).resolve().parents[1] / "prototype/models/u2netp-160.919dd292.onnx"
SIZE = 160


def fold_shapes(model):
    """Let ONNX Runtime replace the shape calculations, which are constant for a fixed input size."""
    options = onnxruntime.SessionOptions()
    options.graph_optimization_level = onnxruntime.GraphOptimizationLevel.ORT_ENABLE_BASIC
    with TemporaryDirectory() as folder:
        options.optimized_model_filepath = str(Path(folder) / "folded.onnx")
        onnxruntime.InferenceSession(model.SerializeToString(), options, providers=["CPUExecutionProvider"])
        return onnx.load(options.optimized_model_filepath)


def store_half_precision(model):
    casts = []
    for tensor in model.graph.initializer:
        values = numpy_helper.to_array(tensor)
        if values.dtype != np.float32 or values.size <= 64:
            continue
        name = tensor.name
        tensor.CopyFrom(numpy_helper.from_array(values.astype(np.float16), f"{name}_half"))
        casts.append(helper.make_node("Cast", [f"{name}_half"], [name], to=TensorProto.FLOAT))
    nodes = [*casts, *model.graph.node]
    del model.graph.node[:]
    model.graph.node.extend(nodes)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected u2netp.onnx"

    model = onnx.utils.Extractor(onnx.load_from_string(source)).extract_model(["input.1"], ["1959"])
    for dimension in model.graph.input[0].type.tensor_type.shape.dim[2:]:
        dimension.dim_value = SIZE
    model.graph.output[0].type.tensor_type.ClearField("shape")
    del model.graph.value_info[:]
    model = fold_shapes(model)
    store_half_precision(model)
    standard = [entry for entry in model.opset_import if entry.domain == ""]
    del model.opset_import[:]
    model.opset_import.extend(standard)
    onnx.checker.check_model(model)
    onnx.save(model, OUTPUT)
    print(f"{OUTPUT.name}: {OUTPUT.stat().st_size} bytes, SHA-256 {hashlib.sha256(OUTPUT.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
