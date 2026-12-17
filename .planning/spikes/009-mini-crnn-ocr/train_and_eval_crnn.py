#!/usr/bin/env python3
"""Spike 009: Train lightweight Mini-CRNN (1x32x64 grayscale, 37-class CTC, < 1 MB ONNX)
on real auto-labeled disk strips + synthetic alphanumeric strips, export to ONNX,
and benchmark accuracy & speed vs. ppocr_rec.onnx on data/Antibiogram_demo/Valid/."""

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
CRNN_ONNX_PATH = OUT_DIR / "mini_crnn.onnx"
RESULTS_JSON_PATH = OUT_DIR / "eval_results.json"

IN_H = 32
IN_W = 64
INNER_RADIUS_RATIO = 0.85
STRIP_V_START = -0.90
STRIP_V_END = 0.10
CONF_THRESHOLD = 0.65

CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
CHAR_TO_IDX = {ch: i + 1 for i, ch in enumerate(CHARS)}
ALNUM_MAP = {i + 1: ch for i, ch in enumerate(CHARS)}
SKIP_LABELS = {"inhibition_zone", "disk", "petri", "plate", "unk", ""}

SYNTH_CODES = [
    "AK30", "AM10", "AMC30", "AMP2", "ATM30", "AZM15", "C30", "CAZ10", "CAZ30",
    "CEC30", "CFM5", "CIP5", "CLR15", "CN10", "CN30", "CRO30", "CT10", "CTX5",
    "CTX30", "CX5", "CXM30", "DA2", "DOR10", "E15", "ETP10", "F100", "FD10",
    "FEP30", "FF20", "FOX30", "IPM10", "LEV5", "LZD10", "LZD30", "MEM10", "MH30",
    "MUP200", "MXF5", "NOR10", "OFX5", "OX1", "P10", "QD15", "RD5", "S10",
    "SXT25", "TE30", "TGC15", "TOB10", "TZP36", "VA5", "VA30",
]


def sample_gray_strip(bgr: np.ndarray, cx: float, cy: float, half_side: float, deg: float) -> np.ndarray:
    xs = ((np.arange(IN_W, dtype=np.float32) + 0.5) / IN_W - 0.5) * (2.0 * half_side)
    ys = STRIP_V_START * half_side + ((np.arange(IN_H, dtype=np.float32) + 0.5) / IN_H) * (
        (STRIP_V_END - STRIP_V_START) * half_side
    )
    ug, vg = np.meshgrid(xs, ys)
    rad = math.radians(deg)
    ca, sa = math.cos(rad), math.sin(rad)
    mx = (cx + ug * ca - vg * sa).astype(np.float32)
    my = (cy + ug * sa + vg * ca).astype(np.float32)
    warped = cv2.remap(bgr, mx, my, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return cv2.cvtColor(warped, cv2.COLOR_BGR2GRAY)


def render_synthetic_strip() -> tuple[np.ndarray, str]:
    if random.random() < 0.7:
        code = random.choice(SYNTH_CODES)
    else:
        n_a = random.randint(1, 3)
        n_d = random.randint(1, 2)
        code = "".join(random.choices("ABCDEFGHIJKLMNOPQRSTUVWXYZ", k=n_a)) + "".join(
            random.choices("0123456789", k=n_d)
        )

    bg_val = random.randint(175, 240)
    img = np.full((IN_H, IN_W), bg_val, dtype=np.uint8)
    noise = np.random.normal(0, random.uniform(3.0, 9.0), (IN_H, IN_W))
    img = np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)

    font = random.choice([cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX, cv2.FONT_HERSHEY_PLAIN])
    scale = random.uniform(0.45, 0.72) if font != cv2.FONT_HERSHEY_PLAIN else random.uniform(0.85, 1.2)
    thick = random.choice([1, 2])
    (tw, th), _ = cv2.getTextSize(code, font, scale, thick)
    x = max(2, (IN_W - tw) // 2 + random.randint(-4, 4))
    y = min(IN_H - 4, (IN_H + th) // 2 + random.randint(-3, 3))
    fg_val = random.randint(25, 105)
    cv2.putText(img, code, (x, y), font, scale, int(fg_val), thick, cv2.LINE_AA)

    ang = random.uniform(-12.0, 12.0)
    M = cv2.getRotationMatrix2D((IN_W * 0.5, IN_H * 0.5), ang, random.uniform(0.9, 1.08))
    img = cv2.warpAffine(img, M, (IN_W, IN_H), borderMode=cv2.BORDER_REPLICATE)
    if random.random() < 0.4:
        img = cv2.GaussianBlur(img, (3, 3), 0)
    return img, code


class HybridDiskOcrDataset(Dataset):
    def __init__(self, real_samples: list[tuple[np.ndarray, float, float, float, float, str]], train: bool = True):
        self.real = real_samples
        self.train = train
        self.total_len = len(real_samples) * 2 if train else len(real_samples)

    def __len__(self) -> int:
        return self.total_len

    def __getitem__(self, idx: int):
        if self.train and idx >= len(self.real):
            gray, text = render_synthetic_strip()
        else:
            bgr, cx, cy, hs, deg, text = self.real[idx]
            is_neg = self.train and (random.random() < 0.25)
            if is_neg:
                jitter = random.uniform(75.0, 285.0)
                text = ""
            else:
                jitter = random.uniform(-14.0, 14.0) if self.train else 0.0
            gray = sample_gray_strip(bgr, cx, cy, hs, deg + jitter)
            if self.train:
                if random.random() < 0.6:
                    a = random.uniform(0.8, 1.25)
                    b = random.uniform(-20.0, 20.0)
                    gray = np.clip(gray.astype(np.float32) * a + b, 0, 255).astype(np.uint8)
                if random.random() < 0.3:
                    gray = cv2.GaussianBlur(gray, (3, 3), 0)

        x = (gray.astype(np.float32) / 127.5) - 1.0
        target = [CHAR_TO_IDX[c] for c in text if c in CHAR_TO_IDX]
        return torch.from_numpy(x[None, :, :]), torch.tensor(target, dtype=torch.long)


def collate_ctc(batch):
    xs, ys = zip(*batch)
    lengths = torch.tensor([len(y) for y in ys], dtype=torch.long)
    targets = torch.cat(ys)
    return torch.stack(xs, dim=0), targets, lengths


class DWBlock(nn.Module):
    def __init__(self, in_c: int, out_c: int, stride: tuple[int, int]):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv2d(in_c, in_c, 3, stride=stride, padding=1, groups=in_c, bias=False),
            nn.BatchNorm2d(in_c),
            nn.ReLU(inplace=True),
            nn.Conv2d(in_c, out_c, 1, bias=False),
            nn.BatchNorm2d(out_c),
            nn.ReLU(inplace=True),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


class MiniCRNN(nn.Module):
    def __init__(self, num_classes: int = 37) -> None:
        super().__init__()
        self.backbone = nn.Sequential(
            nn.Conv2d(1, 24, 3, stride=(2, 2), padding=1, bias=False),
            nn.BatchNorm2d(24),
            nn.ReLU(inplace=True),
            DWBlock(24, 48, (2, 2)),
            DWBlock(48, 96, (2, 1)),
            DWBlock(96, 128, (2, 1)),
            nn.AvgPool2d(kernel_size=(2, 1), stride=(2, 1)),
        )
        self.seq = nn.Sequential(
            nn.Conv1d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm1d(128),
            nn.ReLU(inplace=True),
            nn.Conv1d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm1d(128),
            nn.ReLU(inplace=True),
        )
        self.fc = nn.Linear(128, num_classes)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        f = self.backbone(x).squeeze(2)  # [B, 128, 16]
        f = self.seq(f).permute(0, 2, 1)  # [B, 16, 128]
        logits = self.fc(f)  # [B, 16, 37]
        return F.softmax(logits, dim=-1)


def decode_ctc(probs: np.ndarray) -> list[tuple[str, float]]:
    out = []
    for b in range(probs.shape[0]):
        prev, chars, ps = -1, [], []
        for t in range(probs.shape[1]):
            idx = int(np.argmax(probs[b, t]))
            p = float(probs[b, t, idx])
            if idx != 0 and idx != prev and idx in ALNUM_MAP:
                chars.append(ALNUM_MAP[idx])
                ps.append(p)
            prev = idx
        out.append(("".join(chars), round(float(np.mean(ps)) if ps else 0.0, 4)))
    return out


def sample_ppocr_batch(bgr: np.ndarray, cx: float, cy: float, half_side: float, angles: list[int]) -> np.ndarray:
    xs = ((np.arange(96, dtype=np.float32) + 0.5) / 96 - 0.5) * (2.0 * half_side)
    ys = STRIP_V_START * half_side + ((np.arange(48, dtype=np.float32) + 0.5) / 48) * (
        (STRIP_V_END - STRIP_V_START) * half_side
    )
    ug, vg = np.meshgrid(xs, ys)
    batch = np.empty((len(angles), 3, 48, 96), dtype=np.float32)
    for i, deg in enumerate(angles):
        r = math.radians(deg)
        ca, sa = math.cos(r), math.sin(r)
        mx = (cx + ug * ca - vg * sa).astype(np.float32)
        my = (cy + ug * sa + vg * ca).astype(np.float32)
        w = cv2.remap(bgr, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        batch[i] = (w.transpose(2, 0, 1).astype(np.float32) / 127.5) - 1.0
    return batch


def sample_crnn_batch(bgr: np.ndarray, cx: float, cy: float, half_side: float, angles: list[int]) -> np.ndarray:
    batch = np.empty((len(angles), 1, IN_H, IN_W), dtype=np.float32)
    for i, deg in enumerate(angles):
        g = sample_gray_strip(bgr, cx, cy, half_side, deg)
        batch[i, 0] = (g.astype(np.float32) / 127.5) - 1.0
    return batch


def benchmark_valid(crnn_path: Path) -> dict:
    angles = list(range(0, 360, 30))
    disks = []
    for jp in sorted(VALID_DIR.glob("*.json")):
        ip = jp.with_suffix(".jpg")
        if not ip.is_file():
            continue
        bgr = cv2.imread(str(ip))
        if bgr is None:
            continue
        for s in json.loads(jp.read_text(encoding="utf-8")).get("shapes", []):
            lbl = (s.get("label") or "").strip()
            if lbl.lower() in SKIP_LABELS:
                continue
            gt = re.split(r"[^A-Za-z]+", lbl.upper())[0]
            if not gt:
                continue
            pts = np.array(s["points"], dtype=np.float32)
            cx, cy = float(pts[0][0]), float(pts[0][1])
            rad = float(np.linalg.norm(pts[1] - pts[0]))
            disks.append((gt, bgr, cx, cy, rad * INNER_RADIUS_RATIO))

    results = []
    for name, mp, batch_fn in [
        ("PP-OCRv3 FP32 (8.54 MB)", PPOCR_PATH, sample_ppocr_batch),
        (f"Mini-CRNN FP32 ({crnn_path.stat().st_size/1024:.0f} KB)", crnn_path, sample_crnn_batch),
    ]:
        sess = ort.InferenceSession(str(mp), providers=["CPUExecutionProvider"])
        in_name = sess.get_inputs()[0].name
        batches = [batch_fn(bgr, cx, cy, hs, angles) for _gt, bgr, cx, cy, hs in disks]
        # Warmup 1 call
        sess.run(None, {in_name: batches[0]})

        ok = fp = unk = 0
        t0 = time.perf_counter()
        for (gt, *_rest), batch in zip(disks, batches):
            probs = sess.run(None, {in_name: batch})[0]
            dec = decode_ctc(probs)
            bt, bc = "", 0.0
            for txt, conf in dec:
                if conf >= CONF_THRESHOLD and conf > bc and re.match(r"^[A-Z]+", txt):
                    bt, bc = txt, conf
            m = re.match(r"^([A-Z]+)", bt)
            pa = m.group(1) if m else ""
            if not pa or (len(pa) == 1 and pa not in {"F", "C", "E", "S"}):
                unk += 1
            elif pa == gt:
                ok += 1
            else:
                fp += 1
        ms = (time.perf_counter() - t0) * 1000.0
        results.append(
            {
                "model": name,
                "size_kb": round(mp.stat().st_size / 1024.0, 1),
                "disks": len(disks),
                "OK": ok,
                "FP": fp,
                "UNK": unk,
                "ok_pct": round(100.0 * ok / max(1, len(disks)), 1),
                "ocr_ms": round(ms, 1),
            }
        )
    return {"disks": len(disks), "models": results}


def main() -> None:
    torch.manual_seed(42)
    np.random.seed(42)
    random.seed(42)

    data = json.loads(AUTO_JSON.read_text(encoding="utf-8"))
    train_real, val_real = [], []
    for rec in data["records"]:
        bgr = cv2.imread(str(REPO_ROOT / rec["rel_path"]))
        if bgr is None:
            continue
        h, w = bgr.shape[:2]
        hs = 0.5 * min(w, h) * INNER_RADIUS_RATIO
        item = (bgr, w * 0.5, h * 0.5, hs, float(rec["upright_angle"]), rec["ocr_text"])
        if rec["split"] == "train":
            train_real.append(item)
        else:
            val_real.append(item)

    print(f"Real upright samples: train={len(train_real)}, val={len(val_real)}")
    train_ds = HybridDiskOcrDataset(train_real, train=True)
    val_ds = HybridDiskOcrDataset(val_real, train=False)
    train_loader = DataLoader(train_ds, batch_size=64, shuffle=True, collate_fn=collate_ctc, num_workers=0)
    val_loader = DataLoader(val_ds, batch_size=64, shuffle=False, collate_fn=collate_ctc, num_workers=0)

    model = MiniCRNN(num_classes=37)
    ctc = nn.CTCLoss(blank=0, zero_infinity=True)
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    epochs = 40
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

    best_val_acc = -1.0
    best_state = None
    t0 = time.perf_counter()

    for ep in range(1, epochs + 1):
        model.train()
        tr_loss = 0.0
        for xb, targets, t_lens in train_loader:
            opt.zero_grad()
            probs = model(xb)  # [B, 16, 37]
            log_probs = torch.log(probs.clamp(min=1e-7)).permute(1, 0, 2)  # [16, B, 37]
            in_lens = torch.full((xb.size(0),), probs.size(1), dtype=torch.long)
            loss = ctc(log_probs, targets, in_lens, t_lens)
            loss.backward()
            opt.step()
            tr_loss += float(loss.item()) * xb.size(0)
        sched.step()

        if ep in {1, 5, 10, 20, 30, epochs}:
            model.eval()
            val_ok = 0
            idx_ptr = 0
            with torch.no_grad():
                for xb, _targets, _tlens in val_loader:
                    dec = decode_ctc(model(xb).numpy())
                    for txt, _conf in dec:
                        gt_txt = val_real[idx_ptr][5]
                        if txt == gt_txt:
                            val_ok += 1
                        idx_ptr += 1
            val_acc = 100.0 * val_ok / max(1, len(val_real))
            if val_acc > best_val_acc:
                best_val_acc = val_acc
                best_state = {k: v.clone() for k, v in model.state_dict().items()}
            print(f"Epoch {ep:2d}/{epochs} | loss={tr_loss/len(train_ds):.4f} | val_exact={val_acc:.1f}% | {time.perf_counter()-t0:.1f}s")

    model.load_state_dict(best_state)
    model.eval()
    dummy = torch.randn(1, 1, IN_H, IN_W)
    torch.onnx.export(
        model,
        dummy,
        str(CRNN_ONNX_PATH),
        input_names=["input"],
        output_names=["probs"],
        dynamic_axes={"input": {0: "batch"}, "probs": {0: "batch"}},
        opset_version=13,
        dynamo=False,
    )
    print(f"Exported {CRNN_ONNX_PATH} ({CRNN_ONNX_PATH.stat().st_size/1024:.1f} KB)")

    eval_out = benchmark_valid(CRNN_ONNX_PATH)
    RESULTS_JSON_PATH.write_text(json.dumps(eval_out, indent=2), encoding="utf-8")
    print("=== VALID/ BENCHMARK: PP-OCRv3 vs Mini-CRNN ===")
    print(json.dumps(eval_out, indent=2))


if __name__ == "__main__":
    main()
