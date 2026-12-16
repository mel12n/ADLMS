---
phase: quick-261216-hzm
verified: 2026-12-16T16:07:00Z
status: passed
score: 4/4 must-haves verified
covered_files:
  - .planning/quick/261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co/261216-hzm-PLAN.md
  - .planning/quick/261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co/261216-hzm-SUMMARY.md
  - mvp_web/inference/disk_classifier.js
  - mvp_web/models/ppocr_rec.onnx
  - scripts/prune_ppocr_onnx.py
  - tests/test_disk_classifier.mjs
covered_digest: "v4:sha256:5394d641bf5df9403ad0e5bd248a5d48b0fc2d1554bfe9c499714b2a05699991"
behavior_unverified: 0
overrides_applied: 0
---

# Quick Task 261216-hzm Verification Report

**Task Goal:** aplica los puntos 2, 3 y 4: OCR 4-to-12 coarse-to-fine, batch unico N*K discos, y modelo PP-OCR ingles/podado a 37 clases
**Verified:** 2026-12-16T16:07:00Z
**Status:** passed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | `mvp_web/models/ppocr_rec.onnx` has output shape `[-1, -1, 37]` (blank + A-Z + 0-9) and smaller file size than the 6,625-class model | ✓ VERIFIED | `onnx.checker.check_model` passed; `graph.output[0]` dims = `[-1, -1, 37]`; `onnxruntime` `[1, 3, 48, 96]` inference output shape = `(1, 12, 37)`; file size = `8,951,679` bytes (~8.537 MB) vs `10,690,752` bytes (~10.195 MB) for `ch_PP-OCRv3_rec_infer.onnx`. |
| 2 | `classifyDetections` runs Pass 1 across all N disks with `COARSE_ANGLES` `[0, 90, 180, 270]` in a single `[N * 4, 3, 48, 96]` `session.run` call | ✓ VERIFIED | `mvp_web/inference/disk_classifier.js` lines 22, 379-484, 538-551 (`COARSE_ANGLES = [0, 90, 180, 270]`, `runBatchedInferencePass` concatenates all valid crops into `[totalBatch, 3, 48, 96]` and executes one `session.run` call). `DISK-CLS-05` in `tests/test_disk_classifier.mjs` verifies `[8, 3, 48, 96]` for 2 disks and passes. |
| 3 | `classifyDetections` runs Pass 2 with `FINE_ANGLES` `[30, 60, 120, 150, 210, 240, 300, 330]` in a single `[M * 8, 3, 48, 96]` `session.run` call ONLY for the M disks still `'UNK'` after Pass 1 | ✓ VERIFIED | `mvp_web/inference/disk_classifier.js` lines 23, 553-575 filters `detections[i].code === 'UNK'` into `unresolved` and runs `runBatchedInferencePass` with `FINE_ANGLES` only if `unresolved.length > 0`. `DISK-CLS-05` verifies `runCalls === 2` and Pass 2 `dims = [8, 3, 48, 96]` for 1 unresolved disk, and passes. |
| 4 | All unit tests pass and `data/Antibiogram_demo/Valid/` benchmark preserves or improves 42/63 OK and <= 2 FP | ✓ VERIFIED | `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs` (13/13 pass); `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py` (5/5 pass); `Valid/` benchmark on 63 labeled disks (1 `unk` label skipped): **48/63 OK**, **14 UNK**, **1 FP** (`IMG_20230305_154700.json gt=F pred=E (0.923)`), with 37/63 disks needing Pass 2. |

**Score:** 4/4 truths verified (0 present, behavior-unverified)

### Required Artifacts

| Artifact | Expected | Status | Details |
| --- | --- | --- | --- |
| `scripts/prune_ppocr_onnx.py` | Reproducible 6625-to-37 output head pruning script for PP-OCRv3 ONNX | ✓ VERIFIED | 168 lines; slices `linear_21.w_0` `(64, 6625) -> (64, 37)` and `linear_21.b_0` `(6625,) -> (37,)`, updates `graph.output[0]` and `character` metadata, runs `onnx.checker.check_model` and `onnxruntime` shape check. |
| `mvp_web/models/ppocr_rec.onnx` | Pruned 37-class PP-OCRv3 ONNX recognition model | ✓ VERIFIED | 8,951,679 bytes; passes `onnx.checker.check_model`; outputs `(1, 12, 37)` for `[1, 3, 48, 96]`. |
| `mvp_web/inference/disk_classifier.js` | 37-class CTC decoder + 2-pass coarse-to-fine cross-disk batched inference | ✓ VERIFIED | 600 lines; exports `NUM_CLASSES = 37`, `SPACE_INDEX = -1`, `ALNUM_INDEX_MAP` (1..36), `COARSE_ANGLES`, `FINE_ANGLES`, `classifyDetections`; wired from `edge_detector.js` and tested by `test_disk_classifier.mjs`. |
| `tests/test_disk_classifier.mjs` | Unit tests for 37-class model, `ALNUM_INDEX_MAP` 1..36, and 2-pass cross-disk batching | ✓ VERIFIED | 290 lines; 6 tests (`DISK-CLS-01`..`DISK-CLS-06`) all passing. |

### Key Link Verification

| From | To | Via | Status | Details |
| --- | --- | --- | --- | --- |
| `mvp_web/inference/disk_classifier.js` | `mvp_web/models/ppocr_rec.onnx` | `NUM_CLASSES = 37` and `ALNUM_INDEX_MAP` 1..36 matching pruned `linear_21` output head | ✓ WIRED | `DEFAULT_MODEL_URL = './models/ppocr_rec.onnx'`, `NUM_CLASSES = 37`, `ALNUM_INDEX_MAP` 1..26 `A..Z`, 27..36 `0..9`, matching `TARGET_CHARS` in `scripts/prune_ppocr_onnx.py`. |
| `mvp_web/inference/edge_detector.js` | `mvp_web/inference/disk_classifier.js` | `classifyDetections(ortObj, origRgba, prep.origW, prep.origH, decoded.detections, opts)` | ✓ WIRED | Called at `mvp_web/inference/edge_detector.js:425-432`. |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
| --- | --- | --- | --- |
| JS unit tests | `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs` | 13/13 passed | ✓ PASS |
| Python traceability tests | `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py` | 5/5 passed | ✓ PASS |
| ONNX checker & shape | `onnx.checker.check_model` + `ort.InferenceSession` `[1, 3, 48, 96]` | `[-1, -1, 37]` / `(1, 12, 37)` | ✓ PASS |
| `Valid/` accuracy benchmark | 2-pass coarse-to-fine ONNX benchmark over `data/Antibiogram_demo/Valid/*.json` | 48/63 OK, 14 UNK, 1 FP (37 Pass-2 disks) | ✓ PASS |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
| --- | --- | --- | --- | --- |
| `QUICK-261216-HZM` | `261216-hzm-PLAN.md` | OCR 4-to-12 coarse-to-fine, single cross-disk batch per pass, and 37-class pruned PP-OCR model | ✓ SATISFIED | All 4 truths, 4 artifacts, 2 key links, unit tests, and `Valid/` benchmark verified. |

### Anti-Patterns Found

None. Zero `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER` markers found in `scripts/prune_ppocr_onnx.py`, `mvp_web/inference/disk_classifier.js`, or `tests/test_disk_classifier.mjs`.

### Human Verification Required

None.

### Gaps Summary

No gaps found. All must-haves are verified against the codebase and runtime checks.

---

_Verified: 2026-12-16T16:07:00Z_
_Verifier: the agent (gsd-verifier)_
