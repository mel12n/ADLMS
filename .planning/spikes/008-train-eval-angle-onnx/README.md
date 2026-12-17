# Spike 008: Train & Evaluate `disk_angle.onnx` (`train-eval-angle-onnx`)

**Idea:** `disk-angle-predictor` (Camino B)  
**Verdict:** `PARTIAL`  
**Date:** 2026-12-16

## Validates
Given the `2,464` train + `672` val auto-labeled `0°` crops from Spike 007 augmented with continuous `0°–360°` rotation *on-the-fly*, when a lightweight CNN (`disk_angle.onnx`, `714.3 KB`, `96×96` input, `3×3` spatial pooling head) predicts `(sin θ, cos θ)` and `ppocr_rec.onnx` runs in 1, 2, or 3 passes on `data/Antibiogram_demo/Valid/` (`63` disks), then we measure exact accuracy (`OK / FP / UNK`) and pass reduction vs. the 12-angle baseline.

## Results
- **Validation angular error (`data/disk_cls/val`, `672` crops):** `mean = 24.87°`, `median = 14.3°`, `<= 15°: 51.6%`, `<= 30°: 77.4%`.
- **Head-to-head on `data/Antibiogram_demo/Valid/` (`63` disks, raw CTC alpha match):**

| Mode | OCR Passes | `OK` | `FP` | `UNK` | `OK %` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Baseline 12 angles** | 756 | **41** | 14 | 8 | **65.1%** |
| **B1: `angle_net` + 1 pass (`θ`)** | 63 (`-91.7%`) | 25 | 10 | 28 | 39.7% |
| **B2: `angle_net` + 2 passes (`θ, θ+180°`)** | 126 (`-83.3%`) | 29 | 11 | 23 | 46.0% |
| **B3: `angle_net` + 3 passes (`θ±15°`)** | 189 (`-75.0%`) | 29 | 8 | 26 | 46.0% |

## Key Takeaway
`disk_angle.onnx` (`714 KB`) cuts OCR passes by `83–92%`, but `~23%` angular outliers (`> 30°`) under domain shift drop recall by `~19 pp` (`46.0%` vs `65.1%`) if used alone without multi-angle fallback. Recommended production pattern if adopted: use `angle_net` (`θ, θ+180°`) as **Pass 1** (fast path) and fall back to coarse/fine sweep only for unresolved `UNK` disks.
