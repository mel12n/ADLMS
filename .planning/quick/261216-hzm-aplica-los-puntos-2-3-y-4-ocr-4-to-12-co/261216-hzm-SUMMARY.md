---
phase: quick-261216-hzm
plan: 01
subsystem: inference
tags: [onnx, ppocr, ctc, coarse-to-fine, batching, mvp_web]
dependency_graph:
  requires:
    - quick-261216-g6u (12-angle PP-OCRv3 disk_classifier.js)
  provides:
    - Pruned 37-class mvp_web/models/ppocr_rec.onnx (blank + A-Z + 0-9)
    - Reproducible pruning script scripts/prune_ppocr_onnx.py
    - 2-pass coarse-to-fine cross-disk batched classifyDetections in mvp_web/inference/disk_classifier.js
  affects:
    - mvp_web/inference/edge_detector.js (via classifyDetections)
    - tests/test_disk_classifier.mjs
tech_stack:
  added: []
  patterns:
    - ONNX Constant node output-head slicing (6625 -> 37 classes)
    - 2-pass coarse-to-fine rotation search ([0,90,180,270] -> [30,60,120,150,210,240,300,330])
    - Cross-disk batched session.run tensor ([N*4, 3, 48, 96] and [M*8, 3, 48, 96])
key_files:
  created:
    - scripts/prune_ppocr_onnx.py
    - .planning/quick/261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co/261216-hzm-SUMMARY.md
  modified:
    - mvp_web/models/ppocr_rec.onnx
    - mvp_web/inference/disk_classifier.js
    - tests/test_disk_classifier.mjs
decisions:
  - "Prune linear_21.w_0 (64, 6625)->(64, 37) and linear_21.b_0 (6625,)->(37,) to contiguous 1-based A-Z (1..26) + 0-9 (27..36), setting SPACE_INDEX = -1."
  - "Execute Pass 1 across all N disks with COARSE_ANGLES [0, 90, 180, 270] in one [N*4, 3, 48, 96] session.run, and Pass 2 with FINE_ANGLES [30, 60, 120, 150, 210, 240, 300, 330] in one [M*8, 3, 48, 96] session.run only for M unresolved 'UNK' disks."
metrics:
  duration: 6min
  completed_date: "2026-12-16"
  tasks_completed: 3
  files_changed: 4
  commits: 3
  plan_head_before: d140167
  plan_head_after: e7241bc
status: complete
---

# Quick Task 261216-hzm: 37-Class ONNX Pruning, Coarse-to-Fine Rotation & Cross-Disk Batching Summary

**One-liner:** Pruned `ppocr_rec.onnx` from 6,625 to 37 classes (10.195 MB -> 8.537 MB) and refactored `disk_classifier.js` to 2-pass coarse-to-fine cross-disk batched inference (`48/63` OK, `1` FP on `Valid/`).

## Tasks Executed

| Task | Description | Commit | Key Files |
|------|-------------|--------|-----------|
| 1 | Prune `ppocr_rec.onnx` output head from 6,625 to 37 classes (`blank` + `A-Z` + `0-9`) | `636585d` | `scripts/prune_ppocr_onnx.py`, `mvp_web/models/ppocr_rec.onnx` |
| 2 | Implement 37-class decoding, 2-pass coarse-to-fine rotation, and cross-disk batching in `disk_classifier.js` | `24fe6f9` | `mvp_web/inference/disk_classifier.js` |
| 3 | Update unit tests (`DISK-CLS-01`, `DISK-CLS-02`, `DISK-CLS-05`) and verify JS/Python suites + `Valid/` benchmark | `e7241bc` | `tests/test_disk_classifier.mjs` |

## Verification Results

- **ONNX Pruning (`.\venv\Scripts\python.exe scripts/prune_ppocr_onnx.py`):**
  - `ch_PP-OCRv3_rec_infer.onnx` (10.195 MB) -> `mvp_web/models/ppocr_rec.onnx` (8.537 MB)
  - `onnx.checker.check_model` passed; `onnxruntime` dummy `[1, 3, 48, 96]` inference output shape: `(1, 12, 37)`.
- **JS Unit Tests (`node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs`):**
  - `13/13` passed (`0` failed, `0` skipped).
- **Python Unit Tests (`.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py`):**
  - `5/5` passed (`OK`).
- **`data/Antibiogram_demo/Valid/*.json` Benchmark (63 labeled disks, pruned 37-class ONNX, 2-pass coarse-to-fine):**
  - `48/63` OK (vs `42/63` baseline), `1` FP (vs `<= 2` baseline), `14` UNK.
  - `26/63` disks resolved in Pass 1 (`COARSE_ANGLES`), leaving `37` disks for Pass 2 (`FINE_ANGLES`).

## Deviations from Plan

None - plan executed exactly as written.

## Self-Check: PASSED

- Created/modified files verified on disk (`scripts/prune_ppocr_onnx.py`, `mvp_web/models/ppocr_rec.onnx`, `mvp_web/inference/disk_classifier.js`, `tests/test_disk_classifier.mjs`).
- All 3 task commits (`636585d`, `24fe6f9`, `e7241bc`) verified on `main`.
- No docs artifacts (`SUMMARY.md`, `STATE.md`, `PLAN.md`) were committed.
