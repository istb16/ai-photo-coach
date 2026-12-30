"""Build the bundled face detector from MediaPipe's published full-range BlazeFace.

As with the face points, the weights stay the same 16-bit numbers and only the format changes, from TensorFlow
Lite to ONNX with the channels first. The outputs stay grids instead of lists, and the picture can have any size
that is a multiple of 32.

    python3 -m pip install numpy onnx tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite
    python3 scripts/build_face_model.py blaze_face_full_range.tflite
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
SIDE = 192


class FaceConverter(Converter):
    def resize(self, operator, source, output):
        options = options_of(operator, tflite.ResizeBilinearOptions)
        assert options.HalfPixelCenters() and not options.AlignCorners()
        assert [2 * side for side in self.shape(source)[1:3]] == self.shape(output)[1:3]
        self.add("Resize", [source, "", "double"], output, mode="linear", coordinate_transformation_mode="half_pixel")

    def convert(self):
        assert self.shape(int(self.graph.InputsAsNumpy()[0])) == [1, SIDE, SIDE, 3]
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
            else:
                raise ValueError(f"Unexpected operator {name}")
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


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected blaze_face_full_range.tflite"

    model = FaceConverter(source).convert()
    onnx.checker.check_model(model, full_check=True)
    content = model.SerializeToString(deterministic=True)
    digest = hashlib.sha256(content).hexdigest()
    for old in MODELS.glob("faces.*.onnx"):
        old.unlink()
    output = MODELS / f"faces.{digest[:8]}.onnx"
    output.write_bytes(content)
    print(f"{output.name}: {len(content)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
