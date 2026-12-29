"""Prepare the static YOLOv8n COCO example for the TensorRT 11 FP16 build.

Supply a local copy of the FP32 ONNX published by mobilint (AGPL-3.0 model card):
https://huggingface.co/mobilint/YOLOv8n/blob/d39c9254ebe3d8fc057e6f07e09f2b34ac5ce37d/yolov8n.onnx

Tested with numpy==1.26.4 onnx==1.17.0 protobuf==7.37.1. No network access is
needed. The graph edits and opset compatibility check apply only to this export.
"""

import argparse
import hashlib
import os
from pathlib import Path
from tempfile import TemporaryDirectory

SOURCE_SIZE = 12_816_851
SOURCE_SHA256 = "7c535d68ea6e1ab58525e8e9d5b880a6424b3bb0f47276639aa037e394b70e72"
OUTPUT_SHA256 = "7235d6d9ae1370f8d073274be90fb4b5661628d059ae0dba7bcf7d4e4667345e"


def prepare(source: Path) -> bytes:
    if not source.is_file():
        raise ValueError(f"Expected a local ONNX file at {source}")
    with source.open("rb") as stream:
        data = stream.read(SOURCE_SIZE + 1)
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256:
        raise ValueError(f"Unsupported export. Expected the mobilint YOLOv8n SHA-256 {SOURCE_SHA256}")

    import numpy as np
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    model = onnx.load_model_from_string(data)
    graph = model.graph
    # This exact opset 19 graph uses explicit Split sizes and nearest-neighbor
    # Resize with scales. These signatures also validate against opset 17,
    # which the JetAnvil example declares. Never relabel arbitrary models.
    model.opset_import[0].version = 17
    for port, shape in ((graph.input[0], (1, 3, 640, 640)), (graph.output[0], (1, 84, 8400))):
        for dim, size in zip(port.type.tensor_type.shape.dim, shape, strict=True):
            dim.dim_value = size

    def convert_float(tensor):
        if tensor.data_type == TensorProto.FLOAT:
            weights = numpy_helper.to_array(tensor).astype(np.float16)
            if not np.isfinite(weights).all():
                raise ValueError(f"Non-finite FP16 values in {tensor.name}")
            tensor.CopyFrom(numpy_helper.from_array(weights, tensor.name))

    for tensor in graph.initializer:
        convert_float(tensor)
    # Keep Resize scales in FP32 and integer shape expressions unchanged.
    scales = {node.input[2] for node in graph.node if node.op_type == "Resize"}
    for node in graph.node:
        if node.op_type == "Constant" and node.output[0] not in scales:
            convert_float(node.attribute[0].t)
        for index, name in enumerate(node.input):
            if name == "input":
                node.input[index] = "input_half"
        for index, name in enumerate(node.output):
            if name == "output":
                node.output[index] = "output_half"
    # The native application binds linear FP32 buffers on both sides.
    graph.node.insert(0, helper.make_node("Cast", ["input"], ["input_half"], name="input_cast",
                                          to=TensorProto.FLOAT16))
    graph.node.append(helper.make_node("Cast", ["output_half"], ["output"], name="output_cast",
                                       to=TensorProto.FLOAT))
    onnx.checker.check_model(model, full_check=True)
    onnx.shape_inference.infer_shapes(model, check_type=True, strict_mode=True, data_prop=True)
    result = model.SerializeToString()
    if hashlib.sha256(result).hexdigest() != OUTPUT_SHA256:
        raise ValueError("Unexpected ONNX output digest. Check the dependency versions in --help.")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="Local FP32 yolov8n.onnx")
    parser.add_argument("output", type=Path, help="New path, e.g. models/yolov8.onnx")
    args = parser.parse_args()
    try:
        result = prepare(args.source)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        # Publish the complete model without replacing an existing file or link.
        with TemporaryDirectory(dir=args.output.parent) as temp:
            staged = Path(temp) / "model.onnx"
            staged.write_bytes(result)
            os.link(staged, args.output)
    except FileExistsError:
        parser.error(f"Refusing to overwrite {args.output}")
    except ImportError as error:
        parser.error(f"{error}. See --help for the tested dependencies.")
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(f"{OUTPUT_SHA256}  {args.output}")


if __name__ == "__main__":
    main()
