"""Store the weights of an ONNX model in 16 bits, for the scripts that train a model to import."""
import numpy as np
from onnx import TensorProto, helper, numpy_helper

SMALLEST = 64  # Shorter constants stay as they are; storing them in 16 bits saves nothing.


def halve_weights(model):
    """This halves the download. The weights are cast back to 32 bits when the model loads."""
    graph = model.graph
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
