#!/usr/bin/env python3
"""Prune PP-OCRv3 recognition ONNX output head from 6,625 classes to 37 classes.

Keeps CTC blank (index 0) + 36 alphanumeric characters (A-Z -> 1..26, 0-9 -> 27..36),
slices Constant nodes `linear_21.w_0` and `linear_21.b_0`, updates graph output shape
and `character` metadata, validates with `onnx.checker.check_model`, and verifies
output shape `(1, timeSteps, 37)` in `onnxruntime`.
"""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper
import onnxruntime as ort

ROOT = Path(__file__).resolve().parent.parent
SRC_ONNX = ROOT / "venv" / "Lib" / "site-packages" / "rapidocr_onnxruntime" / "models" / "ch_PP-OCRv3_rec_infer.onnx"
DST_ONNX = ROOT / "mvp_web" / "models" / "ppocr_rec.onnx"

TARGET_CHARS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")

CANONICAL_ALNUM_INDEX_MAP = {
    "A": 1221,
    "B": 3588,
    "C": 4244,
    "D": 1220,
    "E": 4381,
    "F": 1219,
    "G": 5128,
    "H": 425,
    "I": 3587,
    "J": 2697,
    "K": 5193,
    "L": 3506,
    "M": 3639,
    "N": 3589,
    "O": 4741,
    "P": 1310,
    "Q": 4731,
    "R": 5127,
    "S": 1217,
    "T": 1381,
    "U": 4497,
    "V": 5405,
    "W": 5033,
    "X": 5200,
    "Y": 1218,
    "Z": 4136,
    "0": 26,
    "1": 93,
    "2": 25,
    "3": 94,
    "4": 632,
    "5": 631,
    "6": 933,
    "7": 29,
    "8": 27,
    "9": 1109,
}


def resolve_keep_indices(model: onnx.ModelProto) -> list[int]:
    char_prop = next((p for p in model.metadata_props if p.key == "character"), None)
    if char_prop is not None and char_prop.value:
        lines = char_prop.value.splitlines()
        char_to_idx = {ch: i + 1 for i, ch in enumerate(lines)}
        keep = [0]
        for ch in TARGET_CHARS:
            idx = char_to_idx.get(ch)
            if idx is None:
                raise ValueError(f"Character '{ch}' not found in model character metadata")
            expected = CANONICAL_ALNUM_INDEX_MAP[ch]
            if idx != expected:
                raise ValueError(
                    f"Metadata index mismatch for '{ch}': got {idx}, expected {expected}"
                )
            keep.append(idx)
        return keep

    return [0] + [CANONICAL_ALNUM_INDEX_MAP[ch] for ch in TARGET_CHARS]


def prune_model(src_path: Path = SRC_ONNX, dst_path: Path = DST_ONNX) -> tuple[int, int, tuple[int, ...]]:
    if not src_path.exists():
        raise FileNotFoundError(f"Source ONNX model not found: {src_path}")

    model = onnx.load(str(src_path))
    keep_indices = resolve_keep_indices(model)
    assert len(keep_indices) == 37, f"Expected 37 keep_indices, got {len(keep_indices)}"

    sliced_w = False
    sliced_b = False
    for node in model.graph.node:
        if node.op_type != "Constant":
            continue
        outputs = set(node.output)
        if "linear_21.w_0" in outputs:
            for attr in node.attribute:
                if attr.name == "value" and attr.type == onnx.AttributeProto.TENSOR:
                    arr = numpy_helper.to_array(attr.t)
                    if arr.shape != (64, 6625):
                        raise ValueError(f"Unexpected linear_21.w_0 shape: {arr.shape}")
                    pruned = np.ascontiguousarray(arr[:, keep_indices], dtype=arr.dtype)
                    attr.t.CopyFrom(numpy_helper.from_array(pruned, name=attr.t.name))
                    sliced_w = True
        elif "linear_21.b_0" in outputs:
            for attr in node.attribute:
                if attr.name == "value" and attr.type == onnx.AttributeProto.TENSOR:
                    arr = numpy_helper.to_array(attr.t)
                    if arr.shape != (6625,):
                        raise ValueError(f"Unexpected linear_21.b_0 shape: {arr.shape}")
                    pruned = np.ascontiguousarray(arr[keep_indices], dtype=arr.dtype)
                    attr.t.CopyFrom(numpy_helper.from_array(pruned, name=attr.t.name))
                    sliced_b = True

    if not sliced_w or not sliced_b:
        raise RuntimeError(f"Failed to slice linear_21 constants (w={sliced_w}, b={sliced_b})")

    # Update graph output[0] last dimension to 37
    out_shape = model.graph.output[0].type.tensor_type.shape
    out_shape.dim[-1].ClearField("dim_param")
    out_shape.dim[-1].dim_value = 37

    # Clear intermediate value_info shapes that might reference 6625
    for vi in model.graph.value_info:
        if vi.type.HasField("tensor_type") and vi.type.tensor_type.HasField("shape"):
            dims = vi.type.tensor_type.shape.dim
            if len(dims) > 0 and dims[-1].dim_value == 6625:
                dims[-1].dim_value = 37

    # Update character metadata if present
    for prop in model.metadata_props:
        if prop.key == "character":
            prop.value = "\n".join(TARGET_CHARS)

    onnx.checker.check_model(model)

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(dst_path))

    # Verify runtime inference with dummy [1, 3, 48, 96]
    sess = ort.InferenceSession(str(dst_path), providers=["CPUExecutionProvider"])
    inp_name = sess.get_inputs()[0].name
    dummy = np.zeros((1, 3, 48, 96), dtype=np.float32)
    out = sess.run(None, {inp_name: dummy})[0]
    if out.ndim != 3 or out.shape[0] != 1 or out.shape[2] != 37:
        raise RuntimeError(f"Unexpected runtime output shape: {out.shape}")

    src_size = src_path.stat().st_size
    dst_size = dst_path.stat().st_size
    return src_size, dst_size, tuple(out.shape)


def main() -> None:
    src_size, dst_size, out_shape = prune_model()
    print(
        f"Pruned {SRC_ONNX.name} -> {DST_ONNX.relative_to(ROOT)} | "
        f"{src_size / (1024 * 1024):.3f} MB -> {dst_size / (1024 * 1024):.3f} MB | "
        f"output shape: {out_shape}"
    )


if __name__ == "__main__":
    main()
