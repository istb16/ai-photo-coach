"""Build the bundled face points model from MediaPipe's published Face Landmarker.

The weights stay the same 16-bit numbers. Only the format changes, from TensorFlow Lite to ONNX, and the
model reads channels first. A third output of the original, which the app does not use, is left out.

    python3 -m pip install numpy onnx tflite
    curl -L -O https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
    python3 scripts/build_face_points_model.py face_landmarker.task
"""
import argparse
import hashlib
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import onnx
import onnx.utils
from onnx import TensorProto, helper, numpy_helper
import tflite

SOURCE_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
MODELS = Path(__file__).resolve().parents[1] / "prototype/models"
POINTS, SCORE = 473, 472
SIZE = 256
OPERATORS = {number: name for name, number in vars(tflite.BuiltinOperator).items() if isinstance(number, int)}
TYPES = {tflite.TensorType.FLOAT16: np.float16, tflite.TensorType.INT32: np.int32}


def options_of(operator, kind):
    options = kind()
    table = operator.BuiltinOptions()
    options.Init(table.Bytes, table.Pos)
    return options


def same_padding(length, kernel, stride):
    """TensorFlow puts the odd pixel of the padding at the end."""
    total = max((-(-length // stride) - 1) * stride + kernel - length, 0)
    return total // 2, total - total // 2


class Converter:
    def __init__(self, data):
        self.model = tflite.Model.GetRootAs(data, 0)
        self.graph = self.model.Subgraphs(0)
        self.constants = {}
        self.nodes = []
        self.stored = []

    def shape(self, index):
        return self.graph.Tensors(index).ShapeAsNumpy().tolist()

    def constant(self, index):
        if index not in self.constants:
            tensor = self.graph.Tensors(index)
            values = self.model.Buffers(tensor.Buffer()).DataAsNumpy()
            self.constants[index] = np.frombuffer(values.tobytes(), TYPES[tensor.Type()]).reshape(self.shape(index))
        return self.constants[index]

    def store(self, name, values):
        """Keep the weights as 16-bit numbers and widen them while the model loads."""
        self.stored.append(numpy_helper.from_array(np.ascontiguousarray(values), f"{name}_half"))
        self.nodes.append(helper.make_node("Cast", [f"{name}_half"], [name], to=TensorProto.FLOAT))
        return name

    def add(self, name, inputs, output, **attributes):
        self.nodes.append(helper.make_node(name, [f"t{item}" if isinstance(item, int) else item for item in inputs],
                                           [f"t{output}"], **attributes))

    def window(self, source, kernel, options):
        strides = [options.StrideH(), options.StrideW()]
        pads = [0, 0, 0, 0]
        if options.Padding() == tflite.Padding.SAME:
            for axis in range(2):
                pads[axis], pads[axis + 2] = same_padding(self.shape(source)[axis + 1], kernel[axis], strides[axis])
        assert options.FusedActivationFunction() == tflite.ActivationFunctionType.NONE
        return {"kernel_shape": list(kernel), "strides": strides, "pads": pads}

    def convolve(self, operator, inputs, output, depthwise):
        source, weights, bias = inputs
        values = self.constant(weights)
        options = options_of(operator, tflite.DepthwiseConv2DOptions if depthwise else tflite.Conv2DOptions)
        # Depthwise weights are 1, height, width, channels. The others are outputs, height, width, inputs.
        values = values.transpose(3, 0, 1, 2) if depthwise else values.transpose(0, 3, 1, 2)
        self.add("Conv", [source, self.store(f"weights{output}", values), self.store(f"bias{output}", self.constant(bias))],
                 output, group=values.shape[0] if depthwise else 1, **self.window(source, values.shape[2:], options))

    def convert(self):
        for number in range(self.graph.OperatorsLength()):
            operator = self.graph.Operators(number)
            name = OPERATORS[self.model.OperatorCodes(operator.OpcodeIndex()).BuiltinCode()]
            inputs = [int(index) for index in operator.InputsAsNumpy()]
            output = int(operator.OutputsAsNumpy()[0])
            if name == "DEQUANTIZE":
                self.constants[output] = self.constant(inputs[0])
            elif name in ("CONV_2D", "DEPTHWISE_CONV_2D"):
                self.convolve(operator, inputs, output, name == "DEPTHWISE_CONV_2D")
            elif name == "PRELU":
                slope = self.constant(inputs[1]).reshape(-1, 1, 1)
                self.add("PRelu", [inputs[0], self.store(f"slope{output}", slope)], output)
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
            elif name == "LOGISTIC":
                self.add("Sigmoid", inputs, output)
            elif name == "RESHAPE":
                self.add("Identity", inputs[:1], output)
            else:
                raise ValueError(f"Unexpected operator {name}")
        source = f"t{int(self.graph.InputsAsNumpy()[0])}"
        outputs = [helper.make_tensor_value_info(f"t{index}", TensorProto.FLOAT, [1, count, 1, 1])
                   for index, count in ((POINTS, 478 * 3), (SCORE, 1))]
        graph = helper.make_graph(
            self.nodes, "face-points", [helper.make_tensor_value_info(source, TensorProto.FLOAT, [1, 3, SIZE, SIZE])],
            outputs, self.stored)
        return onnx.utils.Extractor(helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)) \
            .extract_model([source], [output.name for output in outputs])


def rename(model):
    """Give the input and the outputs names that say what they are."""
    names = {model.graph.input[0].name: "face", f"t{POINTS}": "points", f"t{SCORE}": "score"}
    for value in (*model.graph.input, *model.graph.output):
        value.name = names[value.name]
    for node in model.graph.node:
        for values in (node.input, node.output):
            values[:] = [names.get(value, value) for value in values]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    source = parser.parse_args().source.read_bytes()
    assert hashlib.sha256(source).hexdigest() == SOURCE_SHA256, "This is not the expected face_landmarker.task"

    model = Converter(ZipFile(BytesIO(source)).read("face_landmarks_detector.tflite")).convert()
    rename(model)
    onnx.checker.check_model(model, full_check=True)
    content = model.SerializeToString(deterministic=True)
    digest = hashlib.sha256(content).hexdigest()
    for old in MODELS.glob("face-points.*.onnx"):
        old.unlink()
    output = MODELS / f"face-points.{digest[:8]}.onnx"
    output.write_bytes(content)
    print(f"{output.name}: {len(content)} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
