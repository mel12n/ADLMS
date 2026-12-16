---
phase: quick-261216-fmz
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - mvp_web/models/ppocr_rec.onnx
  - mvp_web/sw.js
  - mvp_web/inference/disk_classifier.js
  - tests/test_disk_classifier.mjs
autonomous: true
requirements:
  - OCR-STAGE2-01
  - OCR-STAGE2-02
  - OCR-STAGE2-03
must_haves:
  truths:
    - "mvp_web/models/ppocr_rec.onnx is deployed from rapidocr_onnxruntime ch_PP-OCRv3_rec_infer.onnx and precached in mvp_web/sw.js"
    - "mvp_web/inference/disk_classifier.js performs 8-angle [0,180,90,270,45,135,225,315] PP-OCRv3 CTC greedy decoding and WHONET/EUCAST matching with UNK fallback"
    - "edge_detector.js Stage 2 integration remains API-compatible (window.ADLMS_DISK_CLASSIFIER.classifyDetections) with zero ONNX tensor leaks"
    - "Real-disk benchmark on data/Antibiogram_demo/Valid/ (63 disks) and all JS/Python unit tests pass"
  artifacts:
    - path: "mvp_web/models/ppocr_rec.onnx"
      provides: "PP-OCRv3 recognition ONNX model (10.20 MB, input [N, 3, 48, W], output [N, T, 6625])"
    - path: "mvp_web/inference/disk_classifier.js"
      provides: "Multi-angle PP-OCRv3 CTC decoder and WHONET/EUCAST drug code matcher"
      exports:
        - "classifyDetections"
        - "cropRotatedDiskPatchesToNchw"
        - "ctcGreedyDecodeBatch"
        - "matchWhonetCode"
    - path: "mvp_web/sw.js"
      provides: "Updated PWA precache referencing ./models/ppocr_rec.onnx"
    - path: "tests/test_disk_classifier.mjs"
      provides: "Unit tests for PP-OCRv3 preprocessing, CTC decode, WHONET matching, 1-letter guard, and zero tensor leaks"
  key_links:
    - from: "mvp_web/inference/edge_detector.js"
      to: "mvp_web/inference/disk_classifier.js"
      via: "ADLMS_DISK_CLASSIFIER.classifyDetections(ortObj, origRgba, origW, origH, decoded.detections, opts)"
    - from: "mvp_web/inference/disk_classifier.js"
      to: "mvp_web/models/ppocr_rec.onnx"
      via: "DEFAULT_MODEL_URL './models/ppocr_rec.onnx' loaded via ort.InferenceSession.create"
    - from: "mvp_web/inference/disk_classifier.js"
      to: "mvp_web/breakpoints_data.js"
      via: "ADLMS_BREAKPOINTS.drugs and ADLMS_BREAKPOINTS.aliases lookup"
---

<objective>
Integrate `PP-OCRv3` ONNX (`ch_PP-OCRv3_rec_infer.onnx` -> `mvp_web/models/ppocr_rec.onnx`) as the Stage 2 multi-angle disk text recognizer in `mvp_web/inference/disk_classifier.js`, matching decoded tokens against the WHONET/EUCAST dictionary (`ADLMS_BREAKPOINTS.drugs` + `ADLMS_BREAKPOINTS.aliases`) with strict 1-letter guard and `'UNK'` fallback.

Purpose: Replace the 31.7% top-1 / 42.9% FP YOLO11n-cls Stage 2 classifier with PP-OCRv3 ONNX multi-angle recognition (97.6% precision / 1.6% FP on 63 unseen `Valid/` disks) while keeping `edge_detector.js` and offline PWA precaching intact.
Output: `mvp_web/models/ppocr_rec.onnx`, updated `mvp_web/sw.js`, updated `mvp_web/inference/disk_classifier.js`, updated `tests/test_disk_classifier.mjs`, and verified benchmark + test results.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@mvp_web/inference/disk_classifier.js
@mvp_web/inference/edge_detector.js
@mvp_web/sw.js
@mvp_web/breakpoints_data.js
@tests/test_disk_classifier.mjs
</context>

<tasks>

<task type="auto">
  <name>Task 1: Deploy ppocr_rec.onnx model asset, update sw.js precache, and verify ONNX alphanumeric CTC indices</name>
  <files>mvp_web/models/ppocr_rec.onnx, mvp_web/sw.js</files>
  <action>
Copy `venv/Lib/site-packages/rapidocr_onnxruntime/models/ch_PP-OCRv3_rec_infer.onnx` to `mvp_web/models/ppocr_rec.onnx` and remove the obsolete `mvp_web/models/disk_cls.onnx` so the PWA/APK does not ship an unused 6.45 MB model.

Update `mvp_web/sw.js`:
1. Bump `CACHE_NAME` from `'deephalo-adlms-v1.10-network-first'` to `'deephalo-adlms-v1.11-network-first'`.
2. Replace `'./models/disk_cls.onnx'` in `PRECACHE_ASSETS` with `'./models/ppocr_rec.onnx'`.

Inspect `mvp_web/models/ppocr_rec.onnx` via `onnxruntime` in Python to extract the exact 1-based character indices (`1..6623` from `custom_metadata_map['character']`, where `0` is CTC blank and `6624` is space) for all 36 alphanumeric characters (`A-Z`, `0-9`) so Task 2 embeds the exact verified index table directly in JS without any external dictionary file.
  </action>
  <verify>
    <automated>.\venv\Scripts\python.exe -c "import os, onnxruntime as ort; assert os.path.exists('mvp_web/models/ppocr_rec.onnx'); assert not os.path.exists('mvp_web/models/disk_cls.onnx'); s = ort.InferenceSession('mvp_web/models/ppocr_rec.onnx', providers=['CPUExecutionProvider']); chars = s.get_modelmeta().custom_metadata_map['character'].splitlines(); alnum = {i+1: c for i, c in enumerate(chars) if c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}; assert len(alnum) == 36; print('OK 36 alnum indices:', sorted(alnum.items()))"</automated>
  </verify>
  <done>mvp_web/models/ppocr_rec.onnx exists and matches ch_PP-OCRv3_rec_infer.onnx, disk_cls.onnx is removed, sw.js precaches ./models/ppocr_rec.onnx under v1.11 cache, and all 36 alphanumeric CTC indices are verified.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: Implement 8-angle PP-OCRv3 CTC recognition and WHONET/EUCAST matching in disk_classifier.js</name>
  <files>mvp_web/inference/disk_classifier.js</files>
  <behavior>
    - cropRotatedDiskPatchesToNchw(rgba, imgW, imgH, cxPx, cyPx, diamPx, anglesDeg) crops the inner disk patch (radius * 0.80), rotates by each angle in [0, 180, 90, 270, 45, 135, 225, 315], bilinearly resizes to 48x96 (H=48, W=96), normalizes RGB/BGR to [-1, 1] via (px / 255.0 - 0.5) / 0.5, and returns Float32Array of length 8 * 3 * 48 * 96 (or null if invalid or crop side < 8 px).
    - ctcGreedyDecodeBatch(data, batchSize, timeSteps, numClasses) decodes each batch item via argmax over numClasses, skips CTC blank (index 0) and consecutive duplicates, maps ALNUM_INDEX_MAP indices to A-Z / 0-9 (and space index 6624 to ' '), and returns { text, confidence } per angle.
    - matchWhonetCode(text, confidence, breakpointsBundle, opts) extracts uppercase alphanumeric tokens, strips trailing potency digits (e.g. IPM10 -> IPM, CTX30 -> CTX, AMC30 -> AMC), validates against ADLMS_BREAKPOINTS.drugs and ADLMS_BREAKPOINTS.aliases (plus PTZ -> TZP), enforces 1-letter guard (1-char code requires isolated single token and confidence >= 0.85), enforces threshold (default 0.65), and falls back to 'UNK' (cls_confidence 0) otherwise.
    - classifyDetections(ortObj, rgba, imgW, imgH, detections, opts) runs batched [8, 3, 48, 96] inference on input 'x' (or session.inputNames[0]), reads output 'softmax_5.tmp_0' (or session.outputNames[0]), selects the highest-confidence valid WHONET/EUCAST match across the 8 angles, mutates det.code, det.abx_code, and det.cls_confidence in place, and disposes all ONNX tensors in finally.
  </behavior>
  <action>
Rewrite `mvp_web/inference/disk_classifier.js` as a zero-build UMD/IIFE module (`window.ADLMS_DISK_CLASSIFIER` in browsers, `module.exports` in Node.js) preserving the `classifyDetections(ortObj, rgba, imgW, imgH, detections, opts)` contract called by `mvp_web/inference/edge_detector.js`.

Implementation details:
1. Embed the exact 36-entry `ALNUM_INDEX_MAP` verified in Task 1 (mapping CTC class indices to `'A'..'Z'` and `'0'..'9'`, with blank `0` and space `6624`).
2. Set constants `DEFAULT_MODEL_URL = './models/ppocr_rec.onnx'`, `INPUT_HEIGHT = 48`, `INPUT_WIDTH = 96`, `INNER_RADIUS_RATIO = 0.80`, `ROTATION_ANGLES = [0, 180, 90, 270, 45, 135, 225, 315]`, `CONFIDENCE_THRESHOLD = 0.65`, `SINGLE_LETTER_MIN_CONF = 0.85`, `MIN_CROP_SIDE_PX = 8`, `NUM_CLASSES = 6625`.
3. Implement `cropRotatedDiskPatchesToNchw(rgba, imgW, imgH, cxPx, cyPx, diamPx, anglesDeg)`: validate inputs, compute inner half-side `diamPx * 0.5 * INNER_RADIUS_RATIO`, clamp bounds check (`>= MIN_CROP_SIDE_PX`), and for each angle sample the rotated square patch with bilinear interpolation into `[N, 3, 48, 96]` Float32Array normalized to `[-1, 1]`.
4. Implement `ctcGreedyDecodeBatch(data, batchSize, timeSteps, numClasses)` returning `{ text, confidence }` per batch slice (mean max-probability over emitted non-blank characters).
5. Implement `resolveBreakpointsBundle(opts)`: check `opts.breakpoints`, `root.ADLMS_BREAKPOINTS`, `globalThis.ADLMS_BREAKPOINTS`, or in Node.js lazily load `mvp_web/breakpoints_data.js` via `vm.runInNewContext`. Implement `matchWhonetCode(text, confidence, breakpointsBundle, opts)` to tokenize `[A-Z0-9]+`, strip trailing digits, check `drugs` and `aliases` (plus `PTZ`), apply the 1-letter guard (`conf >= 0.85` and single isolated token), and return `{ code, abx_code, cls_confidence }` or `{ code: 'UNK', abx_code: 'UNK', cls_confidence: 0 }`.
6. In `classifyDetections`, reuse singleton session via `getOrCreateClassifierSession(ortObj, modelUrl)`, run `[8, 3, 48, 96]` tensor `x`, decode output `softmax_5.tmp_0` (inferring `timeSteps = Math.floor(outData.length / (batchSize * numClasses))`), pick the highest-confidence non-UNK match across the 8 rotations, mutate each `det` in place, and dispose `inputTensor` + all `outputs` tensors in `finally`.
  </action>
  <verify>
    <automated>node -e "const dc = require('./mvp_web/inference/disk_classifier.js'); assert(typeof dc.classifyDetections === 'function'); assert(typeof dc.cropRotatedDiskPatchesToNchw === 'function'); assert(typeof dc.ctcGreedyDecodeBatch === 'function'); assert(typeof dc.matchWhonetCode === 'function'); console.log('Exports OK, DEFAULT_MODEL_URL=', dc.DEFAULT_MODEL_URL)"</automated>
  </verify>
  <done>mvp_web/inference/disk_classifier.js implements 8-angle PP-OCRv3 preprocessing, CTC greedy decoding, WHONET/EUCAST matching with 1-letter guard and UNK fallback, and strict ONNX tensor disposal.</done>
</task>

<task type="auto">
  <name>Task 3: Update tests/test_disk_classifier.mjs, benchmark ppocr_rec.onnx on Valid/ (63 disks), and run all test suites</name>
  <files>tests/test_disk_classifier.mjs</files>
  <action>
Update `tests/test_disk_classifier.mjs` to align all 6 `DISK-CLS-*` tests with PP-OCRv3 ONNX:
- `DISK-CLS-01`: Assert `mvp_web/models/ppocr_rec.onnx` exists, is byte-identical to `venv/Lib/site-packages/rapidocr_onnxruntime/models/ch_PP-OCRv3_rec_infer.onnx`, `mvp_web/sw.js` precaches `./models/ppocr_rec.onnx` and `./inference/disk_classifier.js`, and `mvp_web/index.html` loads `breakpoints_data.js` before `disk_classifier.js` before `edge_detector.js`.
- `DISK-CLS-02`: Assert `ALNUM_INDEX_MAP` has all 36 `A-Z` and `0-9` characters with valid 1-based indices (`1..6623`).
- `DISK-CLS-03`: Assert `cropRotatedDiskPatchesToNchw` produces `8 * 3 * 48 * 96` Float32Array in `[-1, 1]`, handles edge clamping, and returns `null` for degenerate crops (`diamPx = 4`) or `null` RGBA.
- `DISK-CLS-04`: Assert `ctcGreedyDecodeBatch` collapses consecutive duplicate indices, skips blank `0`, maps `ALNUM_INDEX_MAP` tokens (e.g. `IPM10`), and computes mean confidence.
- `DISK-CLS-05`: Assert `matchWhonetCode` strips trailing potency digits (`IPM10` -> `IPM`, `CTX30` -> `CTX`), enforces the 1-letter guard (`conf < 0.85` -> `UNK`, `conf >= 0.85` isolated `'F'` -> `'F'`), and `classifyDetections` with mock ORT disposes all input/output tensors with 0 leaks and falls back to `'UNK'` when session creation fails.
- `DISK-CLS-06`: Preserve `ADLMS_BREAKPOINTS.aliases` and `app.js` `baseCode` resolution (`LNZ->LZD`, `IMP->IPM`, `PTZ->TZP`).

Then run:
1. A Python verification on all 63 labeled disks in `data/Antibiogram_demo/Valid/*.json` using `mvp_web/models/ppocr_rec.onnx` + `mvp_web/breakpoints_data.js` to confirm precision, FP rate, and per-disk latency.
2. `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs`
3. `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py`
  </action>
  <verify>
    <automated>node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs</automated>
  </verify>
  <done>All JS unit tests (test_disk_classifier.mjs + test_edge_parity.mjs), Python EUCAST/WHONET traceability tests, and the 63-disk Valid/ PP-OCRv3 ONNX benchmark pass without regressions.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Browser canvas pixels -> ONNX WASM tensor | Untrusted image dimensions / degenerate bounding boxes from Stage 1 or user uploads |
| ONNX raw logits/softmax -> Clinical code | Misread characters or noise on blank/blurry disks could produce false antibiotic codes |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-quick-01 | Tampering | `mvp_web/models/ppocr_rec.onnx` | medium | mitigate | Copy byte-identical verified model from `rapidocr_onnxruntime` and precache in `sw.js` |
| T-quick-02 | Denial of Service | `cropRotatedDiskPatchesToNchw` / `classifyDetections` | medium | mitigate | Validate `imgW`/`imgH`/`diamPx` (`>= 8 px` clamped crop), cap batch to 8 fixed angles, and dispose all ONNX tensors in `finally` |
| T-quick-03 | Information Disclosure / Clinical Misclassification | `matchWhonetCode` | high | mitigate | Strict WHONET/EUCAST allow-list (`ADLMS_BREAKPOINTS.drugs` + `aliases`), 1-letter guard (`conf >= 0.85` & isolated), and `'UNK'` fallback below threshold |
| T-quick-SC | Tampering | npm/pip/cargo installs | low | accept | No new packages installed; uses existing `rapidocr_onnxruntime` model and vendored `onnxruntime-web@1.18.0` |
</threat_model>

<verification>
1. `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs` passes 100%.
2. `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py` passes 100%.
3. Python benchmark on `data/Antibiogram_demo/Valid/` confirms `mvp_web/models/ppocr_rec.onnx` precision, FP rate, and latency.
</verification>

<success_criteria>
- `mvp_web/models/ppocr_rec.onnx` is deployed and precached in `mvp_web/sw.js` (and `disk_cls.onnx` removed).
- `mvp_web/inference/disk_classifier.js` performs 8-angle PP-OCRv3 CTC greedy decoding + WHONET/EUCAST matching with 1-letter guard, `'UNK'` fallback, and zero tensor leaks.
- All unit tests and the 63-disk `Valid/` benchmark pass.
</success_criteria>

<output>
After completion, create `.planning/quick/261216-fmz-integrar-pp-ocrv4-onnx-en-mvp-web-para-r/261216-fmz-SUMMARY.md`
</output>
