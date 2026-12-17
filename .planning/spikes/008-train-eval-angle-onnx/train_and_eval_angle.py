#!/usr/bin/env python3
"""Spike 008: Train lightweight DiskAngleNet (sin, cos) with continuous 0-360 deg augmentation,
export to ONNX, and benchmark 1-pass / 2-pass / 3-pass OCR on data/Antibiogram_demo/Valid/."""

from __future__ import annotations

import json
import math
import random
import re
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

REPO_ROOT = Path(__file__).resolve().parents[3]
AUTO_JSON = REPO_ROOT / ".planning" / "spikes" / "007-auto-label-disk-angles" / "auto_labeled_angles.json"
PPOCR_PATH = REPO_ROOT / "mvp_web" / "models" / "ppocr_rec.onnx"
VALID_DIR = REPO_ROOT / "data" / "Antibiogram_demo" / "Valid"
OUT_DIR = Path(__file__).resolve().parent
ANGLE_ONNX_PATH = OUT_DIR / "disk_angle.onnx"
RESULTS_JSON_PATH = OUT_DIR / "eval_results.json"

ANGLE_INPUT_SIZE = 96
UPRIGHT_CACHE_SIZE = 96
INNER_RADIUS_RATIO = 0.85
OCR_H = 48
OCR_W = 96
STRIP_V_START = -0.90
STRIP_V_END = 0.10
CONF_THRESHOLD = 0.65

ALNUM_MAP = {
    **{i + 1: chr(ord("A") + i) for i in range(26)},
    **{i + 27: str(i) for i in range(10)},
}

SKIP_LABELS = {"inhibition_zone", "disk", "petri", "plate", "unk", ""}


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


def sample_disk_square(bgr: np.ndarray, cx: float, cy: float, half_side: float, deg: float, out_size: int) -> np.ndarray:
    xs = ((np.arange(out_size, dtype=np.float32) + 0.5) / out_size - 0.5) * (2.0 * half_side)
    ys = ((np.arange(out_size, dtype=np.float32) + 0.5) / out_size - 0.5) * (2.0 * half_side)
    u_grid, v_grid = np.meshgrid(xs, ys)
    rad = math.radians(deg)
    cos_a, sin_a = math.cos(rad), math.sin(rad)
    map_x = (cx + u_grid * cos_a - v_grid * sin_a).astype(np.float32)
    map_y = (cy + u_grid * sin_a + v_grid * cos_a).astype(np.float32)
    return cv2.remap(bgr, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def sample_ocr_strips(bgr: np.ndarray, cx: float, cy: float, half_side: float, angles: list[float]) -> np.ndarray:
    xs = ((np.arange(OCR_W, dtype=np.float32) + 0.5) / OCR_W - 0.5) * (2.0 * half_side)
    ys = STRIP_V_START * half_side + ((np.arange(OCR_H, dtype=np.float32) + 0.5) / OCR_H) * (
        (STRIP_V_END - STRIP_V_START) * half_side
    )
    u_grid, v_grid = np.meshgrid(xs, ys)
    batch = np.empty((len(angles), 3, OCR_H, OCR_W), dtype=np.float32)
    for i, deg in enumerate(angles):
        rad = math.radians(deg)
        cos_a, sin_a = math.cos(rad), math.sin(rad)
        map_x = (cx + u_grid * cos_a - v_grid * sin_a).astype(np.float32)
        map_y = (cy + u_grid * sin_a + v_grid * cos_a).astype(np.float32)
        warped = cv2.remap(bgr, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        batch[i] = (warped.transpose(2, 0, 1).astype(np.float32) / 127.5) - 1.0
    return batch


def rotate_square_for_target(upright_bgr: np.ndarray, theta_deg: float, out_size: int) -> np.ndarray:
    """Rotate upright crop by -theta_deg so that sampling at +theta_deg recovers upright."""
    h, w = upright_bgr.shape[:2]
    return sample_disk_square(upright_bgr, w * 0.5, h * 0.5, min(w, h) * 0.5, -theta_deg, out_size)


class UprightDiskAngleDataset(Dataset):
    def __init__(self, upright_imgs: list[np.ndarray], train: bool = True):
        self.imgs = upright_imgs
        self.train = train
        if not train:
            rng = random.Random(42)
            self.fixed_angles = [rng.uniform(0.0, 360.0) for _ in range(len(upright_imgs))]

    def __len__(self) -> int:
        return len(self.imgs)

    def __getitem__(self, idx: int):
        img = self.imgs[idx]
        if self.train:
            theta = random.uniform(0.0, 360.0)
        else:
            theta = self.fixed_angles[idx]

        rot = rotate_square_for_target(img, theta, ANGLE_INPUT_SIZE)

        if self.train:
            if random.random() < 0.6:
                alpha = random.uniform(0.80, 1.25)
                beta = random.uniform(-22.0, 22.0)
                rot = np.clip(rot.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)
            if random.random() < 0.25:
                rot = cv2.GaussianBlur(rot, (3, 3), 0)

        x = (rot.transpose(2, 0, 1).astype(np.float32) / 127.5) - 1.0
        rad = math.radians(theta)
        y = np.array([math.sin(rad), math.cos(rad)], dtype=np.float32)
        return torch.from_numpy(x), torch.from_numpy(y)


class DiskAngleNet(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(3, 24, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(24),
            nn.ReLU(inplace=True),
            nn.Conv2d(24, 48, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(48),
            nn.ReLU(inplace=True),
            nn.Conv2d(48, 96, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(96),
            nn.ReLU(inplace=True),
            nn.Conv2d(96, 64, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
        )
        # Preserve 3x3 spatial quadrants from 6x6 feature map (ONNX-safe AvgPool2d(2))
        self.head = nn.Sequential(
            nn.AvgPool2d(kernel_size=2, stride=2),
            nn.Flatten(),
            nn.Linear(64 * 3 * 3, 128),
            nn.ReLU(inplace=True),
            nn.Linear(128, 2),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        z = self.head(self.features(x))
        return F.normalize(z, p=2, dim=1)


def angular_errors_deg(pred: np.ndarray, target: np.ndarray) -> np.ndarray:
    dot = np.clip(np.sum(pred * target, axis=1), -1.0, 1.0)
    return np.degrees(np.arccos(dot))


def load_upright_cache(records: list[dict]) -> tuple[list[np.ndarray], list[np.ndarray]]:
    train_imgs, val_imgs = [], []
    for rec in records:
        bgr = cv2.imread(str(REPO_ROOT / rec["rel_path"]))
        if bgr is None:
            continue
        h, w = bgr.shape[:2]
        half_side = 0.5 * min(w, h) * INNER_RADIUS_RATIO
        up = sample_disk_square(bgr, w * 0.5, h * 0.5, half_side, rec["upright_angle"], UPRIGHT_CACHE_SIZE)
        if rec["split"] == "train":
            train_imgs.append(up)
        else:
            val_imgs.append(up)
    return train_imgs, val_imgs


def match_ocr_code(ocr_text: str, gt_alpha: str) -> str:
    """Return 'OK', 'UNK', or 'FP'."""
    if not ocr_text:
        return "UNK"
    m = re.match(r"^([A-Z]+)", ocr_text)
    if not m:
        return "UNK"
    pred_alpha = m.group(1)
    if len(pred_alpha) == 1 and pred_alpha not in {"F", "C", "E", "S"}:
        return "UNK"
    if pred_alpha == gt_alpha:
        return "OK"
    return "FP"


def evaluate_valid_plates(angle_sess: ort.InferenceSession, ocr_sess: ort.InferenceSession) -> dict:
    angle_in = angle_sess.get_inputs()[0].name
    ocr_in = ocr_sess.get_inputs()[0].name

    valid_disks = []
    for json_path in sorted(VALID_DIR.glob("*.json")):
        img_path = json_path.with_suffix(".jpg")
        if not img_path.is_file():
            continue
        data = json.loads(json_path.read_text(encoding="utf-8"))
        bgr = cv2.imread(str(img_path))
        if bgr is None:
            continue
        for shape in data.get("shapes", []):
            raw_lbl = (shape.get("label") or "").strip()
            if raw_lbl.lower() in SKIP_LABELS:
                continue
            gt_alpha = re.split(r"[^A-Za-z]+", raw_lbl.upper())[0]
            if not gt_alpha:
                continue
            pts = np.array(shape["points"], dtype=np.float32)
            if shape.get("shape_type") == "circle" and len(pts) >= 2:
                cx, cy = float(pts[0][0]), float(pts[0][1])
                radius = float(np.linalg.norm(pts[1] - pts[0]))
            else:
                x1, y1 = pts.min(axis=0)
                x2, y2 = pts.max(axis=0)
                cx, cy = float((x1 + x2) * 0.5), float((y1 + y2) * 0.5)
                radius = float(0.5 * max(x2 - x1, y2 - y1))
            half_side = radius * INNER_RADIUS_RATIO
            valid_disks.append((img_path.name, gt_alpha, bgr, cx, cy, half_side))

    def run_mode(mode_name: str, angle_fn) -> dict:
        t0 = time.perf_counter()
        counts = {"OK": 0, "FP": 0, "UNK": 0}
        angle_ms_total = 0.0
        ocr_ms_total = 0.0
        total_ocr_passes = 0

        for _img_name, gt_alpha, bgr, cx, cy, half_side in valid_disks:
            ta0 = time.perf_counter()
            angles = angle_fn(bgr, cx, cy, half_side)
            angle_ms_total += (time.perf_counter() - ta0) * 1000.0

            to0 = time.perf_counter()
            batch = sample_ocr_strips(bgr, cx, cy, half_side, angles)
            logits = ocr_sess.run(None, {ocr_in: batch})[0]
            decoded = decode_ctc(logits)
            ocr_ms_total += (time.perf_counter() - to0) * 1000.0
            total_ocr_passes += len(angles)

            best_txt, best_conf = "", 0.0
            for txt, conf in decoded:
                if conf >= CONF_THRESHOLD and conf > best_conf and re.match(r"^[A-Z]+", txt):
                    best_txt, best_conf = txt, conf
            verdict = match_ocr_code(best_txt, gt_alpha)
            counts[verdict] += 1

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return {
            "mode": mode_name,
            "disks": len(valid_disks),
            "ocr_passes": total_ocr_passes,
            **counts,
            "ok_pct": round(100.0 * counts["OK"] / max(1, len(valid_disks)), 1),
            "angle_ms": round(angle_ms_total, 1),
            "ocr_ms": round(ocr_ms_total, 1),
            "total_ms": round(elapsed_ms, 1),
        }

    def predict_theta(bgr, cx, cy, half_side) -> float:
        sq = sample_disk_square(bgr, cx, cy, half_side, 0.0, ANGLE_INPUT_SIZE)
        inp = ((sq.transpose(2, 0, 1).astype(np.float32) / 127.5) - 1.0)[None, ...]
        vec = angle_sess.run(None, {angle_in: inp})[0][0]
        return math.degrees(math.atan2(float(vec[0]), float(vec[1]))) % 360.0

    res = [
        run_mode("Baseline 12 angles", lambda b, cx, cy, hs: list(range(0, 360, 30))),
        run_mode("B1: angle_net + 1 pass", lambda b, cx, cy, hs: [predict_theta(b, cx, cy, hs)]),
        run_mode(
            "B2: angle_net + 2 passes (0, +180)",
            lambda b, cx, cy, hs: (lambda t: [t, (t + 180.0) % 360.0])(predict_theta(b, cx, cy, hs)),
        ),
        run_mode(
            "B3: angle_net + 3 passes (-15, 0, +15)",
            lambda b, cx, cy, hs: (lambda t: [(t - 15.0) % 360.0, t, (t + 15.0) % 360.0])(predict_theta(b, cx, cy, hs)),
        ),
    ]
    return {"num_disks": len(valid_disks), "modes": res}


def main() -> None:
    import sys
    if "--eval-only" in sys.argv and ANGLE_ONNX_PATH.is_file():
        angle_sess = ort.InferenceSession(str(ANGLE_ONNX_PATH), providers=["CPUExecutionProvider"])
        ocr_sess = ort.InferenceSession(str(PPOCR_PATH), providers=["CPUExecutionProvider"])
        eval_out = evaluate_valid_plates(angle_sess, ocr_sess)
        eval_out["angle_model_kb"] = round(ANGLE_ONNX_PATH.stat().st_size / 1024.0, 1)
        RESULTS_JSON_PATH.write_text(json.dumps(eval_out, indent=2), encoding="utf-8")
        print("=== VALID/ BENCHMARK COMPARISON ===")
        print(json.dumps(eval_out, indent=2))
        return

    torch.manual_seed(42)
    np.random.seed(42)
    random.seed(42)

    data = json.loads(AUTO_JSON.read_text(encoding="utf-8"))
    print(f"Loading {len(data['records'])} upright-labeled crops...")
    train_imgs, val_imgs = load_upright_cache(data["records"])
    print(f"Cached upright crops: train={len(train_imgs)}, val={len(val_imgs)}")

    train_ds = UprightDiskAngleDataset(train_imgs, train=True)
    val_ds = UprightDiskAngleDataset(val_imgs, train=False)
    train_loader = DataLoader(train_ds, batch_size=64, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=64, shuffle=False, num_workers=0)

    model = DiskAngleNet()
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    epochs = 50
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

    best_val_err = 999.0
    best_state = None

    t0 = time.perf_counter()
    for ep in range(1, epochs + 1):
        model.train()
        tr_loss = 0.0
        for xb, yb in train_loader:
            opt.zero_grad()
            pred = model(xb)
            loss = (1.0 - (pred * yb).sum(dim=1)).mean()
            loss.backward()
            opt.step()
            tr_loss += float(loss.item()) * xb.size(0)
        sched.step()

        model.eval()
        preds, targets = [], []
        with torch.no_grad():
            for xb, yb in val_loader:
                preds.append(model(xb).numpy())
                targets.append(yb.numpy())
        errs = angular_errors_deg(np.vstack(preds), np.vstack(targets))
        med_err = float(np.median(errs))
        mean_err = float(np.mean(errs))
        within_15 = float(np.mean(errs <= 15.0) * 100.0)
        within_30 = float(np.mean(errs <= 30.0) * 100.0)

        if mean_err < best_val_err:
            best_val_err = mean_err
            best_state = {k: v.clone() for k, v in model.state_dict().items()}

        if ep in {1, 5, 10, 20, 30, epochs}:
            print(
                f"Epoch {ep:2d}/{epochs} | train_loss={tr_loss/len(train_ds):.4f} | "
                f"val_mean={mean_err:.1f}° med={med_err:.1f}° | <=15°:{within_15:.1f}% <=30°:{within_30:.1f}% | "
                f"{time.perf_counter()-t0:.1f}s"
            )

    model.load_state_dict(best_state)
    model.eval()
    dummy = torch.randn(1, 3, ANGLE_INPUT_SIZE, ANGLE_INPUT_SIZE)
    torch.onnx.export(
        model,
        dummy,
        str(ANGLE_ONNX_PATH),
        input_names=["input"],
        output_names=["sincos"],
        dynamic_axes={"input": {0: "batch"}, "sincos": {0: "batch"}},
        opset_version=13,
        dynamo=False,
    )
    size_kb = ANGLE_ONNX_PATH.stat().st_size / 1024.0
    print(f"Exported {ANGLE_ONNX_PATH} ({size_kb:.1f} KB)")

    angle_sess = ort.InferenceSession(str(ANGLE_ONNX_PATH), providers=["CPUExecutionProvider"])
    ocr_sess = ort.InferenceSession(str(PPOCR_PATH), providers=["CPUExecutionProvider"])

    eval_out = evaluate_valid_plates(angle_sess, ocr_sess)
    eval_out["angle_model_kb"] = round(size_kb, 1)
    eval_out["best_val_mean_err_deg"] = round(best_val_err, 2)
    RESULTS_JSON_PATH.write_text(json.dumps(eval_out, indent=2), encoding="utf-8")
    print("=== VALID/ BENCHMARK COMPARISON ===")
    print(json.dumps(eval_out, indent=2))


if __name__ == "__main__":
    main()
