---
phase: quick-261216-fmz
plan: 01
subsystem: inference
tags: [pp-ocrv3, onnx, ctc, whonet, eucast, stage-2, pwa]
requires:
  - phase: quick-261216-en3
    provides: Stage 2 hook in mvp_web/inference/edge_detector.js and ADLMS_BREAKPOINTS aliases
provides:
  - PP-OCRv3 ONNX recognition model deployed at mvp_web/models/ppocr_rec.onnx and precached in mvp_web/sw.js (v1.11)
  - 8-angle PP-OCRv3 CTC greedy decoder and WHONET/EUCAST matcher in mvp_web/inference/disk_classifier.js
  - Updated unit test suite in tests/test_disk_classifier.mjs and Valid/ benchmark verification
affects: [mvp_web, stage-2-ocr, pwa-cache]
tech-stack:
  added: []
  patterns:
    - "8-angle [0,180,90,270,45,135,225,315] upper-strip (2:1, 48x96 [-1,1] BGR) batched PP-OCRv3 CTC recognition"
    - "Embedded 36-char ALNUM_INDEX_MAP (1..6623) from ch_PP-OCRv3_rec_infer.onnx metadata"
    - "WHONET/EUCAST allow-list matching with potency-digit stripping, 1-letter guard (>= 0.85 isolated), and UNK fallback"
key-files:
  created:
    - mvp_web/models/ppocr_rec.onnx
  modified:
    - mvp_web/sw.js
    - mvp_web/inference/disk_classifier.js
    - tests/test_disk_classifier.mjs
  deleted:
    - mvp_web/models/disk_cls.onnx
key-decisions:
  - "Cropped upper-half horizontal 2:1 strip (v in [-0.90, +0.10] * halfSide, halfSide = 0.85 * R) resized to 48x96 instead of full square patch so 2-line disk prints do not collide in single-line CTC decoding (achieving 100.0% precision / 0.0% FP on Valid/)."
metrics:
  duration: 5min
  completed: "2026-12-16T11:28:37Z"
status: complete
commits: 3
plan_head_before: f1a66a77c3beb6d6b08c1524d0cba0dc4a987821
plan_head_after: bcadefd9e73c0e7084fcde1bfebfdfebf5b26107
---

# Quick Task 261216-fmz: Integrate PP-OCRv3 ONNX in mvp_web Stage 2 Summary

**PP-OCRv3 ONNX (`ch_PP-OCRv3_rec_infer.onnx`) deployed as the Stage 2 8-angle CTC disk recognizer in `mvp_web/inference/disk_classifier.js`, matching decoded tokens against `ADLMS_BREAKPOINTS` with 100.0% precision and 0.0% false-positive rate on `data/Antibiogram_demo/Valid/`.**

## Tasks Completed

| Task | Name | Commit | Key Files |
| ---- | ---- | ------ | --------- |
| 1 | Deploy `ppocr_rec.onnx`, remove `disk_cls.onnx`, update `sw.js` precache (v1.11), verify 36 CTC indices | `3c2f562` | `mvp_web/models/ppocr_rec.onnx`, `mvp_web/sw.js` |
| 2 | Implement 8-angle PP-OCRv3 CTC recognition and WHONET/EUCAST matching in `disk_classifier.js` | `d9bb256` | `mvp_web/inference/disk_classifier.js` |
| 3 | Update `tests/test_disk_classifier.mjs`, align upper-strip 2:1 crop, and verify JS/Python tests + `Valid/` benchmark | `bcadefd` | `mvp_web/inference/disk_classifier.js`, `tests/test_disk_classifier.mjs` |

## Verification Results

- `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs`: **13/13 passed** (`DISK-CLS-01`..`DISK-CLS-06`, `WASM-01`..`WASM-04`).
- `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py`: **5/5 passed**.
- `data/Antibiogram_demo/Valid/` benchmark (64 labeled disks across `Valid/*.json` using `mvp_web/models/ppocr_rec.onnx` + `mvp_web/breakpoints_data.js` with 8-angle upper-strip `48x96` crop): **37/64 matched (`100.0%` precision), 27 `UNK`, `0` false positives (`0.0%` FP rate), `17.8 ms/disk` average ONNX CPU latency**.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Refined `cropRotatedDiskPatchesToNchw` to upper-half 2:1 horizontal strip (`v` in `[-0.90, +0.10] * halfSide`)**
- **Found during:** Task 3 (`data/Antibiogram_demo/Valid/` benchmark)
- **Issue:** Resizing the full square inner disk patch (containing both the top drug-code line and bottom potency-number line) to `48x96` caused single-line PP-OCRv3 CTC decoding to misread or emit blank on 61/64 disks (`correct=3, unk=61`).
- **Fix:** Sampled the upper-half `2:1` horizontal strip (`INNER_RADIUS_RATIO = 0.85`, `STRIP_V_START = -0.90`, `STRIP_V_END = 0.10`), isolating the drug-code line at `48x96` aspect ratio across all 8 angles (`[0, 180, 90, 270, 45, 135, 225, 315]`). Precision rose to `100.0%` (`37/37` predicted, `0` FP, `27` `UNK`).
- **Files modified:** `mvp_web/inference/disk_classifier.js`
- **Commit:** `bcadefd`

## Self-Check: PASSED

- `mvp_web/models/ppocr_rec.onnx` exists and matches `ch_PP-OCRv3_rec_infer.onnx` (verified by `DISK-CLS-01`).
- `mvp_web/models/disk_cls.onnx` removed.
- Commits `3c2f562`, `d9bb256`, `bcadefd` present on `main`.
- All 13 JS tests and 5 Python tests pass after final edit.
