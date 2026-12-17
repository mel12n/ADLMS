# Spike 007: Auto-Label Disk Upright Angles (`auto-label-disk-angles`)

**Idea:** `disk-angle-predictor` (Camino B)  
**Verdict:** `VALIDATED`  
**Date:** 2026-12-16

## Validates
Given the `2,935` train + `827` val real disk crops in `data/disk_cls`, when `mvp_web/models/ppocr_rec.onnx` sweeps 24 angles (`0°–345°`, step `15°`) and matches the ground-truth folder antibiotic code with confidence `>= 0.65`, then we obtain `>= 1,000` upright (`0°`) labeled crops without manual annotation.

## Results
- **Train:** `2,464 / 2,935` (**`84.0%`**) high-confidence upright matches (`2,545` any confidence).
- **Val:** `672 / 827` (**`81.3%`**) high-confidence upright matches (`697` any confidence).
- **Total artifact:** `3,136` verified `0°` records saved to `auto_labeled_angles.json` in `330.5 s`.
