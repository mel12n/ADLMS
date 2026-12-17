---
phase: quick-261216-wjy
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - mvp_web/inference/edge_detector.js
  - mvp_web/inference/inference_router.js
  - mvp_web/telemetry_ui.js
  - mvp_web/app.js
  - android/app/src/main/assets/mvp_web/inference/edge_detector.js
  - android/app/src/main/assets/mvp_web/inference/inference_router.js
  - android/app/src/main/assets/mvp_web/telemetry_ui.js
  - android/app/src/main/assets/mvp_web/app.js
  - tests/test_quick_261216_wjy_telemetry.mjs
autonomous: true
requirements:
  - QUICK-261216-WJY-01
  - QUICK-261216-WJY-02
  - QUICK-261216-WJY-03
  - QUICK-261216-WJY-04

must_haves:
  truths:
    - "When decoded.detections.length === 0 in edge_detector.js, extractOriginalRgba, applyTileClaheLuminance, blurLuminance3x3, Sobel refinement/validation, and diskClassifier.classifyDetections are skipped completely and cv_ms === 0, ocr_ms === 0"
    - "edge_detector.js measures and returns finite decode_ms, cv_ms, and ocr_ms while preserving postprocess_ms and total_ms"
    - "inference_router.js, telemetry_ui.js, and app.js propagate decodeMs, cvMs, ocrMs into normalizeTimings, formatEngineText (compact sub-breakdown when > 0), and [ADLMS_BENCH] JSON logs without breaking existing telemetry tests"
    - "android/app/src/main/assets/mvp_web/ is synced with mvp_web/ while preserving models/ppocr_rec.onnx"
  artifacts:
    - path: "mvp_web/inference/edge_detector.js"
      provides: "0-detection short-circuit and decode_ms/cv_ms/ocr_ms sub-stage telemetry"
    - path: "mvp_web/inference/inference_router.js"
      provides: "Propagation of decode_ms/cv_ms/ocr_ms across edge-wasm and local-api responses"
    - path: "mvp_web/telemetry_ui.js"
      provides: "normalizeTimings and formatEngineText support for decodeMs/cvMs/ocrMs within <= 120 line SRP guardrail"
    - path: "mvp_web/app.js"
      provides: "Telemetry propagation in fallback #meta-engine rendering and ADLMS_TELEMETRY_UI calls"
    - path: "tests/test_quick_261216_wjy_telemetry.mjs"
      provides: "Node unit tests for 0-detection short-circuit, non-zero sub-stage timings, and telemetry_ui formatting"
  key_links:
    - from: "mvp_web/inference/edge_detector.js"
      to: "mvp_web/inference/inference_router.js"
      via: "runEdgeInference return payload (decode_ms, cv_ms, ocr_ms, postprocess_ms, total_ms)"
    - from: "mvp_web/inference/inference_router.js"
      to: "mvp_web/app.js"
      via: "analyzePlate return payload passed to ADLMS_TELEMETRY_UI.recordAnalysis"
    - from: "mvp_web/app.js"
      to: "mvp_web/telemetry_ui.js"
      via: "ADLMS_TELEMETRY_UI.recordAnalysis -> normalizeTimings & formatEngineText"
---

<objective>
Skip unused CLAHE/blur, Sobel CV, and Stage-2 OCR work when YOLO11n-seg returns 0 detections in `mvp_web/inference/edge_detector.js`, add postprocess sub-stage telemetry (`decode_ms`, `cv_ms`, `ocr_ms`), propagate it cleanly through `inference_router.js`, `telemetry_ui.js`, and `app.js`, sync to Android APK assets (preserving `models/ppocr_rec.onnx`), and add Node unit tests.

Purpose: Eliminate wasted high-res RGBA extraction, 8x8 tile CLAHE, and 3x3 blur on empty frames while giving TR6948 / desktop benchmarks visibility into decode vs. CV vs. OCR latency.
Output: Updated `mvp_web/` modules, synced `android/app/src/main/assets/mvp_web/`, and `tests/test_quick_261216_wjy_telemetry.mjs`.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@mvp_web/inference/edge_detector.js
@mvp_web/inference/inference_router.js
@mvp_web/telemetry_ui.js
@mvp_web/app.js
@tests/test_phase10_benchmark.mjs
@tests/test_edge_parity.mjs
@scripts/sync_edge_assets.py
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Short-circuit 0-detection postprocessing and emit decode_ms, cv_ms, ocr_ms in edge_detector.js</name>
  <files>mvp_web/inference/edge_detector.js</files>
  <behavior>
    - Test 1: When `decodeYoloSeg` returns `detections: []`, `extractOriginalRgba`, `applyTileClaheLuminance`, `blurLuminance3x3`, `refineDiskDiameterPx`, `validateZoneGeometry`, and `diskClassifier.classifyDetections` are never invoked, and the result reports `cv_ms === 0` and `ocr_ms === 0` with finite `decode_ms >= 0`, `postprocess_ms >= 0`, `total_ms >= 0`.
    - Test 2: When `decodeYoloSeg` returns >= 1 detection, `decode_ms`, `cv_ms`, and `ocr_ms` are finite numbers >= 0, and `postprocess_ms` and `total_ms` remain present.
  </behavior>
  <action>
    In `mvp_web/inference/edge_detector.js` inside `runEdgeInference`:
    1. Wrap `decoder.decodeYoloSeg(...)` with `tDec0 = performance.now()` and `tDec1 = performance.now()`, computing `decodeMs = round1(tDec1 - tDec0)`.
    2. Initialize `cvMs = 0` and `ocrMs = 0`.
    3. Guard the entire CV + OCR block behind `if (decoded.detections.length > 0)`:
       - Measure `tCv0 = performance.now()` before `extractOriginalRgba(img, prep.origW, prep.origH)` through the end of the `sobel.validateZoneGeometry` loop (`tCv1 = performance.now()`), setting `cvMs = round1(tCv1 - tCv0)`.
       - Inside the same `if (decoded.detections.length > 0)` guard, when `diskClassifier && typeof diskClassifier.classifyDetections === 'function'`, measure `tOcr0 = performance.now()` before `await diskClassifier.classifyDetections(...)` and `tOcr1 = performance.now()` after (in a `finally` or after `try/catch`), setting `ocrMs = round1(tOcr1 - tOcr0)`.
    4. Keep `tPost1 = performance.now()` at the end of postprocessing and return `decode_ms: decodeMs`, `cv_ms: cvMs`, `ocr_ms: ocrMs` alongside `postprocess_ms: round1(tPost1 - tPost0)` and `total_ms: round1(tPost1 - t0)`.
  </action>
  <verify>
    <automated>node --test tests/test_edge_parity.mjs</automated>
  </verify>
  <done>`edge_detector.js` skips RGBA extraction, CLAHE, blur, Sobel CV, and Stage-2 OCR when `decoded.detections.length === 0`, returns `decode_ms`, `cv_ms`, `ocr_ms`, and passes `tests/test_edge_parity.mjs`.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: Propagate decodeMs, cvMs, ocrMs through inference_router.js, telemetry_ui.js, and app.js</name>
  <files>mvp_web/inference/inference_router.js, mvp_web/telemetry_ui.js, mvp_web/app.js</files>
  <behavior>
    - Test 1: `normalizeTimings` maps `decode_ms`/`cv_ms`/`ocr_ms` (and camelCase equivalents) to `decodeMs`, `cvMs`, `ocrMs` when present, while preserving the exact existing object shape when absent so `tests/test_phase10_benchmark.mjs` `assert.deepEqual` continues to pass.
    - Test 2: `formatEngineText` appends a compact sub-breakdown `(dec X/cv Y/ocr Z)` after `post Pms` when any of `decodeMs`, `cvMs`, `ocrMs` is `> 0`, and omits it when all are `0` or absent.
    - Test 3: `telemetry_ui.js` remains `<= 120` lines, uses `textContent`, and has zero `innerHTML` assignments.
  </behavior>
  <action>
    1. In `mvp_web/inference/inference_router.js` (`analyzePlate`): preserve and normalize `decode_ms`, `cv_ms`, `ocr_ms` on the returned `edgeData` (defaulting to `0` only if `null`/`undefined` on `edge-wasm` results) without breaking `local-api` payloads.
    2. In `mvp_web/telemetry_ui.js`:
       - In `normalizeTimings(data, extras)`: if `d.decode_ms != null || d.cv_ms != null || d.ocr_ms != null || d.decodeMs != null || d.cvMs != null || d.ocrMs != null`, attach `decodeMs`, `cvMs`, `ocrMs` using `num(...)`. Leave the returned keys unchanged when those fields are absent so existing `assert.deepEqual` tests in `tests/test_phase10_benchmark.mjs` pass unmodified.
       - In `formatEngineText(t)`: compute `dec = num(t.decodeMs)`, `cv = num(t.cvMs)`, `ocr = num(t.ocrMs)`; when `(dec > 0 || cv > 0 || ocr > 0)`, append `' (dec ' + dec + '/cv ' + cv + '/ocr ' + ocr + ')'` immediately after `' · post ' + t.postprocessMs + 'ms'`.
       - Keep `mvp_web/telemetry_ui.js` at `<= 120` lines with `textContent` only and no `innerHTML`.
    3. In `mvp_web/app.js`: in the fallback `else if (engEl)` branch (when `ADLMS_TELEMETRY_UI` is not loaded), keep existing label formatting and append compact sub-stage timings if `data.decode_ms > 0 || data.cv_ms > 0 || data.ocr_ms > 0`.
  </action>
  <verify>
    <automated>node --test tests/test_phase10_benchmark.mjs tests/test_edge_parity.mjs</automated>
  </verify>
  <done>All existing telemetry and parity tests pass, `telemetry_ui.js` is <= 120 lines, and `decodeMs`/`cvMs`/`ocrMs` propagate into `#meta-engine` and `[ADLMS_BENCH]` logs.</done>
</task>

<task type="auto">
  <name>Task 3: Sync mvp_web/ into Android assets (preserving ppocr_rec.onnx) and add Node unit tests</name>
  <files>tests/test_quick_261216_wjy_telemetry.mjs, android/app/src/main/assets/mvp_web/inference/edge_detector.js, android/app/src/main/assets/mvp_web/inference/inference_router.js, android/app/src/main/assets/mvp_web/telemetry_ui.js, android/app/src/main/assets/mvp_web/app.js</files>
  <action>
    1. Create `tests/test_quick_261216_wjy_telemetry.mjs` using `node:test` and `node:assert/strict` verifying:
       - (a) 0-detection short-circuit in `edge_detector.js`: mocking `ADLMS_PLATE_ROI.applyTileClaheLuminance` and `ADLMS_DISK_CLASSIFIER.classifyDetections` (and `document.createElement('canvas')` tracking `drawImage` calls for original RGBA vs letterbox) confirms neither `applyTileClaheLuminance` nor `classifyDetections` is called when `detections.length === 0`, and `cv_ms === 0`, `ocr_ms === 0`, `Number.isFinite(decode_ms)`.
       - (b) Non-zero detections in `edge_detector.js`: mocking a 1-detection output confirms `decode_ms`, `cv_ms`, and `ocr_ms` are finite numbers `>= 0` and `postprocess_ms` / `total_ms` are preserved.
       - (c) `telemetry_ui.js`: `normalizeTimings` and `formatEngineText` include `decodeMs`/`cvMs`/`ocrMs` in normalized output and `#meta-engine` text when `> 0`, omit the sub-breakdown when `0` or absent, and safely handle empty/null inputs.
    2. Sync `mvp_web/` into `android/app/src/main/assets/mvp_web/` by running `python scripts/sync_edge_assets.py` and immediately restoring/copying `mvp_web/models/ppocr_rec.onnx` to `android/app/src/main/assets/mvp_web/models/ppocr_rec.onnx` (since `sync_edge_assets.py` without `--all-models` cleans the target directory and only copies `locked_variant`).
    3. Run the full verification suite: `node --test tests/test_quick_261216_wjy_telemetry.mjs tests/test_edge_parity.mjs tests/test_phase10_benchmark.mjs` and `python -m unittest tests/test_phase10_profiler.py`.
  </action>
  <verify>
    <automated>node --test tests/test_quick_261216_wjy_telemetry.mjs tests/test_edge_parity.mjs tests/test_phase10_benchmark.mjs && python -m unittest tests/test_phase10_profiler.py</automated>
  </verify>
  <done>New unit tests pass, existing Node and Python telemetry/profiler tests pass, and `android/app/src/main/assets/mvp_web/` matches `mvp_web/` with `models/ppocr_rec.onnx` preserved.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| image→canvas→telemetry | Untrusted image dimensions/pixels and inference timing numbers rendered into `#meta-engine` DOM |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-quick-01 | Tampering (XSS) | mvp_web/telemetry_ui.js | low | mitigate | Format sub-stage timings using numeric coercion (`num()`) and `textContent` only; zero `innerHTML` |
| T-quick-SC | Tampering | npm/pip/cargo installs | high | accept | No package installs in this quick task |
</threat_model>

<verification>
1. `node --test tests/test_quick_261216_wjy_telemetry.mjs tests/test_edge_parity.mjs tests/test_phase10_benchmark.mjs` passes with 0 failures.
2. `python -m unittest tests/test_phase10_profiler.py` passes with 0 failures.
3. `android/app/src/main/assets/mvp_web/models/ppocr_rec.onnx` exists and `android/app/src/main/assets/mvp_web/` files match `mvp_web/`.
</verification>

<success_criteria>
- 0-detection frames in `edge_detector.js` skip RGBA extraction, CLAHE, 3x3 blur, Sobel CV, and Stage-2 OCR, returning `cv_ms: 0, ocr_ms: 0`.
- Non-zero detection frames report finite `decode_ms`, `cv_ms`, `ocr_ms` alongside `postprocess_ms` and `total_ms`.
- `telemetry_ui.js` stays `<= 120` lines, passes `test_phase10_benchmark.mjs`, and formats sub-stage timings cleanly.
- Android assets synced with `models/ppocr_rec.onnx` preserved.
</success_criteria>

<output>
After completion, create `.planning/quick/261216-wjy-skip-unused-clahe-blur-when-0-detections/261216-wjy-SUMMARY.md`
</output>
