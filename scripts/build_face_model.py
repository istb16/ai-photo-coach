"""Build the two bundled face detectors from MediaPipe's published BlazeFace, full range and short range.

As with the face points, the weights stay the same 16-bit numbers and only the format changes, from TensorFlow
Lite to ONNX with the channels first. The full-range model gives grids instead of lists, and its picture can have
any size that is a multiple of 32. The short-range model keeps its size, and lists all its places in one row.

    python3 -m pip install numpy onnx tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite
    python3 scripts/build_face_model.py blaze_face_full_range.tflite blaze_face_short_range.tflite
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import tflite

from build_face_points_model import MODELS, OPERATORS, Converter, options_of

SOURCE_SHA256 = "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b"
NEAR_SHA256 = "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f"
SIDE = 192
NEAR_SIDE = 128
VALUES = 16


class FaceConverter(Converter):
    def resize(self, operator, source, output):
        options = options_of(operator, tflite.ResizeBilinearOptions)
        assert options.HalfPixelCenters() and not options.AlignCorners()
        assert [2 * side for side in self.shape(source)[1:3]] == self.shape(output)[1:3]
        self.add("Resize", [source, "", "double"], output, mode="linear", coordinate_transformation_mode="half_pixel")

    def convert(self, side=SIDE):
        assert self.shape(int(self.graph.InputsAsNumpy()[0])) == [1, side, side, 3]
        self.stored.append(numpy_helper.from_array(np.float32([1, 1, 2, 2]), "double"))
        grids = []
        for number in range(self.graph.OperatorsLength()):
            operator = self.graph.Operators(number)
            code = self.model.OperatorCodes(operator.OpcodeIndex())
            name = OPERATORS[max(code.BuiltinCode(), code.DeprecatedBuiltinCode())]
            inputs = [int(index) for index in operator.InputsAsNumpy()]
            output = int(operator.OutputsAsNumpy()[0])
            if name == "DEQUANTIZE":
                self.constants[output] = self.constant(inputs[0])
            elif name in ("CONV_2D", "DEPTHWISE_CONV_2D"):
                self.convolve(operator, inputs, output, name == "DEPTHWISE_CONV_2D")
            elif name == "RELU":
                self.add("Relu", inputs, output)
            elif name == "ADD":
                self.add("Add", inputs, output)
            elif name == "MAX_POOL_2D":
                options = options_of(operator, tflite.Pool2DOptions)
                self.add("MaxPool", inputs, output,
                         **self.window(inputs[0], (options.FilterHeight(), options.FilterWidth()), options))
            elif name == "PAD":
                pads = self.constant(inputs[1])[[0, 3, 1, 2]].T.flatten().astype(np.int64)
                self.stored.append(numpy_helper.from_array(pads, f"pads{output}"))
                self.add("Pad", [inputs[0], f"pads{output}"], output)
            elif name == "RESIZE_BILINEAR":
                self.resize(operator, inputs[0], output)
            elif name == "RESHAPE":
                grids.append(inputs[0])
            elif name != "CONCATENATION":
                raise ValueError(f"Unexpected operator {name}")
        return self.finish(grids)

    def finish(self, grids):
        names = {f"t{int(self.graph.InputsAsNumpy()[0])}": "picture"}
        sizes = {}
        for grid in grids:
            channels = self.shape(grid)[3]
            names[f"t{grid}"] = "scores" if channels == 1 else "places"
            sizes[names[f"t{grid}"]] = channels
        for node in self.nodes:
            for values in (node.input, node.output):
                values[:] = [names.get(value, value) for value in values]
        graph = helper.make_graph(
            self.nodes, "faces", [helper.make_tensor_value_info("picture", TensorProto.FLOAT, [1, 3, "height", "width"])],
            [helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, sizes[name], "rows", "columns"]) for name in ("scores", "places")],
            self.stored)
        return helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)


class NearFaceConverter(FaceConverter):
    """Every cell of its two grids holds several places. List them place by place: first all cells of the finer grid."""

    def finish(self, grids):
        parts = {"scores": [], "places": []}
        for grid in sorted(grids, key=lambda grid: -self.shape(grid)[1]):
            _, rows, columns, channels = self.shape(grid)
            # The finer grid has 2 places in each cell, and the other one has 6.
            count = {16: 2, 8: 6}[rows]
            name = "scores" if channels == count else "places"
            values = channels // count
            assert values == {"scores": 1, "places": VALUES}[name]
            self.stored.append(numpy_helper.from_array(np.int64([1, count, values, rows * columns]), f"split{grid}"))
            self.stored.append(numpy_helper.from_array(np.int64([1, values, count * rows * columns]), f"row{grid}"))
            self.nodes += [
                helper.make_node("Reshape", [f"t{grid}", f"split{grid}"], [f"parts{grid}"]),
                helper.make_node("Transpose", [f"parts{grid}"], [f"sorted{grid}"], perm=[0, 2, 1, 3]),
                helper.make_node("Reshape", [f"sorted{grid}", f"row{grid}"], [f"list{grid}"]),
            ]
            parts[name].append(f"list{grid}")
        for name, lists in parts.items():
            self.nodes.append(helper.make_node("Concat", lists, [name], axis=2))
        source = f"t{int(self.graph.InputsAsNumpy()[0])}"
        for node in self.nodes:
            node.input[:] = ["picture" if value == source else value for value in node.input]
        count = 2 * 16 * 16 + 6 * 8 * 8
        self.stored = [value for value in self.stored if value.name != "double"]
        graph = helper.make_graph(
            self.nodes, "near-faces",
            [helper.make_tensor_value_info("picture", TensorProto.FLOAT, [1, 3, NEAR_SIDE, NEAR_SIDE])],
            [helper.make_tensor_value_info("scores", TensorProto.FLOAT, [1, 1, count]),
             helper.make_tensor_value_info("places", TensorProto.FLOAT, [1, VALUES, count])],
            self.stored)
        return helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)


def save(model, name):
    onnx.checker.check_model(model, full_check=True)
    content = model.SerializeToString(deterministic=True)
    digest = hashlib.sha256(content).hexdigest()
    for old in MODELS.glob(f"{name}.*.onnx"):
        old.unlink()
    output = MODELS / f"{name}.{digest[:8]}.onnx"
    output.write_bytes(content)
    print(f"{output.name}: {len(content)} bytes, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    parser.add_argument("near_source", type=Path)
    arguments = parser.parse_args()
    source, near_source = arguments.source.read_bytes(), arguments.near_source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected blaze_face_full_range.tflite"
    assert hashlib.sha256(near_source).hexdigest() == NEAR_SHA256, "This is not the expected blaze_face_short_range.tflite"

    save(FaceConverter(source).convert(), "faces")
    save(NearFaceConverter(near_source).convert(NEAR_SIDE), "near-faces")


if __name__ == "__main__":
    main()
