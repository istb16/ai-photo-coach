"""Build the bundled model that cuts out people from MediaPipe's published selfie segmenter.

As with the face points, the weights stay the same 16-bit numbers and only the format changes, from TensorFlow
Lite to ONNX with the channels first.

    python3 -m pip install numpy onnx tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite
    python3 scripts/build_people_model.py selfie_segmenter.tflite
"""
import argparse
import hashlib
from pathlib import Path
import struct

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import tflite

from build_face_points_model import MODELS, OPERATORS, SIZE, Converter, options_of

SOURCE_SHA256 = "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b"
NO_ACTIVATION = tflite.ActivationFunctionType.NONE


class PeopleConverter(Converter):
    def value(self, index):
        """The output of an earlier step, or a number for each channel that is part of the model."""
        if index not in self.constants:
            return index
        return self.store(f"constant{index}", self.constant(index).reshape(-1, 1, 1))

    def resize(self, operator, inputs, output):
        options = options_of(operator, tflite.ResizeBilinearOptions)
        assert options.HalfPixelCenters() and not options.AlignCorners()
        _, height, width, channels = self.shape(output)
        self.stored.append(numpy_helper.from_array(np.array([1, channels, height, width], np.int64), f"sizes{output}"))
        self.add("Resize", [inputs[0], "", "", f"sizes{output}"], output, mode="linear", coordinate_transformation_mode="half_pixel")

    def enlarge(self, operator, inputs, output):
        """MediaPipe's own operator: a transposed convolution with a bias."""
        _, across, down = struct.unpack("3i", operator.CustomOptionsAsNumpy().tobytes())
        source, weights, bias = inputs
        values = self.constant(weights).transpose(3, 0, 1, 2)
        assert values.shape[2:] == (down, across), "The parts must not overlap"
        self.add("ConvTranspose", [source, self.store(f"weights{output}", values), self.store(f"bias{output}", self.constant(bias))],
                 output, strides=[down, across], kernel_shape=list(values.shape[2:]))

    def convert(self):
        same = {"RELU": "Relu", "HARD_SWISH": "HardSwish", "LOGISTIC": "Sigmoid"}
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
                options = options_of(operator, tflite.AddOptions if name == "ADD" else tflite.MulOptions)
                assert options.FusedActivationFunction() == NO_ACTIVATION
                self.add(name.title(), [self.value(index) for index in inputs], output)
            elif name in same:
                self.add(same[name], inputs, output)
            elif name == "AVERAGE_POOL_2D":
                options = options_of(operator, tflite.Pool2DOptions)
                assert [options.FilterHeight(), options.FilterWidth()] == self.shape(inputs[0])[1:3]
                self.add("GlobalAveragePool", inputs, output)
            elif name == "RESIZE_BILINEAR":
                self.resize(operator, inputs, output)
            elif name == "CUSTOM" and code.CustomCode() == b"Convolution2DTransposeBias":
                self.enlarge(operator, inputs, output)
            else:
                raise ValueError(f"Unexpected operator {name}")
        source, result = int(self.graph.InputsAsNumpy()[0]), int(self.graph.OutputsAsNumpy()[0])
        graph = helper.make_graph(
            self.nodes, "people", [helper.make_tensor_value_info(f"t{source}", TensorProto.FLOAT, [1, 3, SIZE, SIZE])],
            [helper.make_tensor_value_info(f"t{result}", TensorProto.FLOAT, [1, 1, SIZE, SIZE])], self.stored)
        return helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected selfie_segmenter.tflite"

    model = PeopleConverter(source).convert()
    onnx.checker.check_model(model, full_check=True)
    content = model.SerializeToString(deterministic=True)
    digest = hashlib.sha256(content).hexdigest()
    for old in MODELS.glob("people.*.onnx"):
        old.unlink()
    output = MODELS / f"people.{digest[:8]}.onnx"
    output.write_bytes(content)
    print(f"{output.name}: {len(content)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
