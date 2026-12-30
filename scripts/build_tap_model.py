"""Build the bundled model that cuts out the thing at one point from MediaPipe's published interactive segmenter.

The weights of the wide layers become 8-bit numbers, each channel with its own scale, which halves the download.
The rest stays as it is, and the format changes from TensorFlow Lite to ONNX with the channels first.

    python3 -m pip install numpy onnx tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite
    python3 scripts/build_tap_model.py magic_touch.tflite
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import tflite

from build_face_points_model import MODELS, OPERATORS, Converter, options_of, same_padding

SOURCE_SHA256 = "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25"
SIZE = 512
ACTIVATIONS = {tflite.ActivationFunctionType.RELU: "Relu", tflite.ActivationFunctionType.RELU6: "Clip"}


class TapConverter(Converter):
    halves = False

    def store(self, name, values):
        # Few numbers for each channel, as in the depthwise layers and the last one, need all their bits.
        if self.halves or values.ndim != 4 or values[0].size < 100:
            return super().store(name, values)
        scale = np.maximum(np.abs(values).reshape(len(values), -1).max(axis=1), 1e-8).astype(np.float32) / 127
        rounded = np.round(values / scale[:, None, None, None]).astype(np.int8)
        self.stored += [numpy_helper.from_array(rounded, f"{name}_bytes"), numpy_helper.from_array(scale, f"{name}_scale")]
        self.nodes.append(helper.make_node("DequantizeLinear", [f"{name}_bytes", f"{name}_scale"], [name], axis=0))
        return name

    def window(self, source, kernel, options):
        strides = [options.StrideH(), options.StrideW()]
        is_same = options.Padding() == tflite.Padding.SAME
        sides = [same_padding(self.shape(source)[axis + 1], kernel[axis], strides[axis]) if is_same else (0, 0) for axis in range(2)]
        return {"kernel_shape": list(kernel), "strides": strides, "pads": [side[end] for end in range(2) for side in sides]}

    def convolve(self, operator, inputs, output, depthwise):
        options = options_of(operator, tflite.DepthwiseConv2DOptions if depthwise else tflite.Conv2DOptions)
        activation = ACTIVATIONS.get(options.FusedActivationFunction())
        plain = f"plain{output}" if activation else output
        super().convolve(operator, inputs, output, depthwise)
        if not activation:
            return
        self.nodes[-1].output[0] = plain
        self.add(activation, [plain, *(["zero", "six"] if activation == "Clip" else [])], output)

    def resize(self, operator, inputs, output):
        options = options_of(operator, tflite.ResizeBilinearOptions)
        assert options.HalfPixelCenters() and not options.AlignCorners()
        _, height, width, channels = self.shape(output)
        self.stored.append(numpy_helper.from_array(np.array([1, channels, height, width], np.int64), f"sizes{output}"))
        self.add("Resize", [inputs[0], "", "", f"sizes{output}"], output, mode="linear", coordinate_transformation_mode="half_pixel")

    def convert(self):
        self.stored += [numpy_helper.from_array(np.float32(value), name) for name, value in (("zero", 0), ("six", 6))]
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
            elif name in ("ADD", "MUL"):
                self.add(name.title(), inputs, output)
            elif name == "CONCATENATION":
                self.add("Concat", inputs, output, axis=1)
            elif name == "MEAN":
                assert self.constant(inputs[1]).tolist() == [1, 2]
                self.add("GlobalAveragePool", inputs[:1], output)
            elif name == "RESIZE_BILINEAR":
                self.resize(operator, inputs, output)
            elif name == "LOGISTIC":
                self.add("Sigmoid", inputs, output)
            else:
                raise ValueError(f"Unexpected operator {name}")
        source, result = int(self.graph.InputsAsNumpy()[0]), int(self.graph.OutputsAsNumpy()[0])
        graph = helper.make_graph(
            self.nodes, "tap", [helper.make_tensor_value_info(f"t{source}", TensorProto.FLOAT, [1, 4, SIZE, SIZE])],
            [helper.make_tensor_value_info(f"t{result}", TensorProto.FLOAT, [1, 1, SIZE, SIZE])], self.stored)
        return helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected magic_touch.tflite"

    model = TapConverter(source).convert()
    onnx.checker.check_model(model, full_check=True)
    content = model.SerializeToString(deterministic=True)
    digest = hashlib.sha256(content).hexdigest()
    for old in MODELS.glob("tap.*.onnx"):
        old.unlink()
    output = MODELS / f"tap.{digest[:8]}.onnx"
    output.write_bytes(content)
    print(f"{output.name}: {len(content)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
