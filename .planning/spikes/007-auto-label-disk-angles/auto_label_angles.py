#!/usr/bin/env python3
"""Spike 007: Auto-label upright disk orientation (0 deg) in data/disk_cls using ppocr_rec.onnx."""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

REPO_ROOT = Path(__file__).resolve().parents[3]
MODEL_PATH = REPO_ROOT / "mvp_web" / "models" / "ppocr_rec.onnx"
DISK_CLS_DIR = REPO_ROOT / "data" / "disk_cls"
OUT_JSON = Path(__file__).resolve().parent / "auto_labeled_angles.json"

INPUT_H = 48
INPUT_W = 96
INNER_RADIUS_RATIO = 0.85
STRIP_V_START = -0.90
STRIP_V_END = 0.10
ANGLES = list(range(0, 360, 15))  # 24 angles (15 deg step)
CONF_THRESHOLD = 0.65

ALNUM_MAP = {
    **{i + 1: chr(ord("A") + i) for i in range(26)},
    **{i + 27: str(i) for i in range(10)},
}


def decode_ctc(logits: np.ndarray) -> list[tuple[str, float]]:
    results = []
    for b in range(logits.shape[0]):
        prev = -1
        chars = []
        probs = []
        for t in range(logits.shape[1]):
            row = logits[b, t]
            idx = int(np.argmax(row))
            prob = float(row[idx])
            if idx != 0 and idx != prev:
                ch = ALNUM_MAP.get(idx)
                if ch:
                    chars.append(ch)
                    probs.append(prob)
            prev = idx
        conf = float(np.mean(probs)) if probs else 0.0
        results.append(("".join(chars), round(conf, 4)))
    return results


def build_rotated_strips(bgr: np.ndarray, angles: list[int]) -> np.ndarray:
    h, w = bgr.shape[:2]
    cx, cy = w * 0.5, h * 0.5
    half_side = 0.5 * min(w, h) * INNER_RADIUS_RATIO

    # Precompute target grid in normalized disk coordinates (u, v)
    xs = ((np.arange(INPUT_W, dtype=np.float32) + 0.5) / INPUT_W - 0.5) * (2.0 * half_side)
    ys = STRIP_V_START * half_side + ((np.arange(INPUT_H, dtype=np.float32) + 0.5) / INPUT_H) * (
        (STRIP_V_END - STRIP_V_START) * half_side
    )
    u_grid, v_grid = np.meshgrid(xs, ys)

    batch = np.empty((len(angles), 3, INPUT_H, INPUT_W), dtype=np.float32)
    for i, deg in enumerate(angles):
        rad = np.deg2rad(deg)
        cos_a = np.cos(rad)
        sin_a = np.sin(rad)
        map_x = (cx + u_grid * cos_a - v_grid * sin_a).astype(np.float32)
        map_y = (cy + u_grid * sin_a + v_grid * cos_a).astype(np.float32)
        warped = cv2.remap(bgr, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        # BGR -> NCHW normalized [-1, 1]
        batch[i] = (warped.transpose(2, 0, 1).astype(np.float32) / 127.5) - 1.0
    return batch


def matches_label(ocr_text: str, gt_label: str) -> bool:
    if not ocr_text:
        return False
    m = re.match(r"^([A-Z]+)", ocr_text)
    if not m:
        return False
    alpha = m.group(1)
    if alpha == gt_label:
        return True
    # Common 1-char OCR confusions on disk labels (0/O, 1/I/L)
    norm_alpha = alpha.replace("0", "O").replace("1", "I")
    return norm_alpha == gt_label


def main() -> None:
    t0 = time.perf_counter()
    sess = ort.InferenceSession(str(MODEL_PATH), providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name

    summary = {}
    records = []

    for split in ("train", "val"):
        split_dir = DISK_CLS_DIR / split
        if not split_dir.is_dir():
            continue
        files = sorted(
            (c.name, f)
            for c in split_dir.iterdir()
            if c.is_dir()
            for f in c.iterdir()
            if f.is_file() and f.suffix.lower() in {".jpg", ".jpeg", ".png"}
        )

        matched = 0
        high_conf = 0
        for idx, (gt_label, img_path) in enumerate(files, 1):
            bgr = cv2.imread(str(img_path))
            if bgr is None:
                continue
            batch = build_rotated_strips(bgr, ANGLES)
            logits = sess.run(None, {in_name: batch})[0]
            decoded = decode_ctc(logits)

            best = None
            for deg, (txt, conf) in zip(ANGLES, decoded):
                if matches_label(txt, gt_label):
                    if best is None or conf > best[2]:
                        best = (deg, txt, conf)

            if best is not None:
                matched += 1
                deg, txt, conf = best
                if conf >= CONF_THRESHOLD:
                    high_conf += 1
                    records.append(
                        {
                            "rel_path": str(img_path.relative_to(REPO_ROOT)).replace("\\", "/"),
                            "split": split,
                            "label": gt_label,
                            "upright_angle": deg,
                            "ocr_text": txt,
                            "confidence": conf,
                        }
                    )

            if idx % 500 == 0 or idx == len(files):
                elapsed = time.perf_counter() - t0
                print(f"[{split}] {idx}/{len(files)} | matched={matched} | high_conf(>={CONF_THRESHOLD})={high_conf} | {elapsed:.1f}s")

        summary[split] = {
            "total": len(files),
            "matched_any_conf": matched,
            "high_conf": high_conf,
            "yield_pct": round(100.0 * high_conf / max(1, len(files)), 1),
        }

    OUT_JSON.write_text(json.dumps({"summary": summary, "records": records}, indent=2), encoding="utf-8")
    print("=== SUMMARY ===")
    print(json.dumps(summary, indent=2))
    print(f"Saved {len(records)} upright-labeled records to {OUT_JSON}")


if __name__ == "__main__":
    main()
