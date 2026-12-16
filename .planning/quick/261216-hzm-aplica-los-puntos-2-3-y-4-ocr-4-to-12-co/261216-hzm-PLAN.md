---
phase: quick-261216-hzm
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - scripts/prune_ppocr_onnx.py
  - mvp_web/models/ppocr_rec.onnx
  - mvp_web/inference/disk_classifier.js
  - tests/test_disk_classifier.mjs
autonomous: true
requirements:
  - QUICK-261216-HZM
must_haves:
  truths:
    - "mvp_web/models/ppocr_rec.onnx has output shape [-1, -1, 37] (blank + A-Z + 0-9) and smaller file size than the 6,625-class model"
    - "classifyDetections runs Pass 1 across all N disks with COARSE_ANGLES [0, 90, 180, 270] in a single [N * 4, 3, 48, 96] session.run call"
    - "classifyDetections runs Pass 2 with FINE_ANGLES [30, 60, 120, 150, 210, 240, 300, 330] in a single [M * 8, 3, 48, 96] session.run call ONLY for the M disks still 'UNK' after Pass 1"
    - "All unit tests pass and data/Antibiogram_demo/Valid/ benchmark preserves or improves 42/63 OK and <= 2 FP"
  artifacts:
    - path: scripts/prune_ppocr_onnx.py
      provides: Reproducible 6625-to-37 output head pruning script for PP-OCRv3 ONNX
    - path: mvp_web/models/ppocr_rec.onnx
      provides: Pruned 37-class PP-OCRv3 ONNX recognition model
    - path: mvp_web/inference/disk_classifier.js
      provides: 37-class CTC decoder + 2-pass coarse-to-fine cross-disk batched inference
    - path: tests/test_disk_classifier.mjs
      provides: Unit tests for 37-class model, ALNUM_INDEX_MAP 1..36, and 2-pass cross-disk batching
  key_links:
    - from: mvp_web/inference/disk_classifier.js
      to: mvp_web/models/ppocr_rec.onnx
      via: NUM_CLASSES=37 and ALNUM_INDEX_MAP 1..36 matching pruned linear_21 output head
      pattern: "NUM_CLASSES = 37"
    - from: mvp_web/inference/edge_detector.js
      to: mvp_web/inference/disk_classifier.js
      via: classifyDetections(ortObj, origRgba, prep.origW, prep.origH, decoded.detections, opts)
      pattern: "classifyDetections"
---

<objective>
Apply three Stage 2 OCR optimizations to `mvp_web` disk classification:
1. Prune `mvp_web/models/ppocr_rec.onnx` output head from 6,625 classes to 37 classes (blank + A-Z + 0-9), reducing model size and eliminating 6,588 Chinese logits per timestep.
2. Switch `classifyDetections` in `mvp_web/inference/disk_classifier.js` to 2-pass coarse-to-fine rotation search (`COARSE_ANGLES = [0, 90, 180, 270]` first, then `FINE_ANGLES = [30, 60, 120, 150, 210, 240, 300, 330]` only for unresolved `'UNK'` disks).
3. Batch all disks in a single cross-disk `session.run` tensor per pass (`[N * 4, 3, 48, 96]` and `[M * 8, 3, 48, 96]`) instead of looping `session.run` per disk.

Purpose: Cut Stage 2 ONNX Runtime Web/WASM inference latency and model payload size while preserving or improving `data/Antibiogram_demo/Valid/` accuracy (baseline: 42/63 OK, 2 FP).
Output: `scripts/prune_ppocr_onnx.py`, pruned `mvp_web/models/ppocr_rec.onnx`, updated `mvp_web/inference/disk_classifier.js`, updated `tests/test_disk_classifier.mjs`.
</objective>

<context>
@mvp_web/inference/disk_classifier.js
@mvp_web/inference/edge_detector.js
@tests/test_disk_classifier.mjs
</context>

<tasks>

<task type="auto">
  <name>Task 1: Prune ppocr_rec.onnx output head from 6,625 to 37 classes (blank + A-Z + 0-9)</name>
  <files>scripts/prune_ppocr_onnx.py, mvp_web/models/ppocr_rec.onnx</files>
  <action>
Create `scripts/prune_ppocr_onnx.py` to load `venv/Lib/site-packages/rapidocr_onnxruntime/models/ch_PP-OCRv3_rec_infer.onnx`, verify the existing 36 alphanumeric 1-based indices in the model's `character` metadata or canonical map (`A-Z` + `0-9`), construct `keep_indices` of length 37 (`[0]` for CTC blank, followed by indices `1..26` for `A..Z` and `27..36` for `0..9`), and slice the `Constant` nodes `linear_21.w_0` from `(64, 6625)` to `(64, 37)` and `linear_21.b_0` from `(6625,)` to `(37,)`. Update `graph.output[0]` last dimension to `37`, update `character` metadata if present to the 36-char list, run `onnx.checker.check_model`, save to `mvp_web/models/ppocr_rec.onnx`, and run a dummy `[1, 3, 48, 96]` inference in `onnxruntime` to verify output shape `(1, timeSteps, 37)`. Execute `scripts/prune_ppocr_onnx.py`.
  </action>
  <verify>
    <automated>.\venv\Scripts\python.exe scripts/prune_ppocr_onnx.py</automated>
  </verify>
  <done>`mvp_web/models/ppocr_rec.onnx` passes `onnx.checker.check_model`, outputs `[batch, timeSteps, 37]` in `onnxruntime`, and is smaller than 9.0 MB (down from 10.195 MB).</done>
</task>

<task type="auto">
  <name>Task 2: Implement 37-class decoding, coarse-to-fine rotation, and cross-disk batching in disk_classifier.js</name>
  <files>mvp_web/inference/disk_classifier.js</files>
  <action>
Update `mvp_web/inference/disk_classifier.js`:
1. Set `NUM_CLASSES = 37`, `SPACE_INDEX = -1`, and `ALNUM_INDEX_MAP` to the 36 contiguous 1-based indices (`1: 'A'` .. `26: 'Z'`, `27: '0'` .. `36: '9'`) matching `scripts/prune_ppocr_onnx.py`. Guard `if (SPACE_INDEX >= 0 && bestIdx === SPACE_INDEX)` in `ctcGreedyDecodeBatch`.
2. Define `COARSE_ANGLES = [0, 90, 180, 270]` and `FINE_ANGLES = [30, 60, 120, 150, 210, 240, 300, 330]`, keeping `ROTATION_ANGLES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]` and exporting `COARSE_ANGLES` and `FINE_ANGLES` on the returned module object.
3. Add an internal helper `runBatchedInferencePass(ortObj, session, inputName, outputName, rgba, imgW, imgH, targetDets, passAngles, bundle, opts)` that crops each detection in `targetDets` via `cropRotatedDiskPatchesToNchw`, skips/sets `UNK` for `null` crops, concatenates all valid `Float32Array` patches into a single `Float32Array` of shape `[validCount * passAngles.length, 3, INPUT_HEIGHT, INPUT_WIDTH]`, executes a single `session.run` call, runs `ctcGreedyDecodeBatch`, slices results in chunks of `passAngles.length` per disk to pick the best `matchWhonetCode`, and disposes `inputTensor` and all `outputs` tensors in `finally`.
4. Update `classifyDetections` so that when `opts.angles` is provided it runs one cross-disk pass with `opts.angles`, and otherwise it runs Pass 1 (`COARSE_ANGLES`) across all detections (`[N * 4, 3, 48, 96]`) followed by Pass 2 (`FINE_ANGLES`) across only the detections still marked `'UNK'` (`[M * 8, 3, 48, 96]`). Update file header and JSDoc comments accordingly.
  </action>
  <verify>
    <automated>node -e "const dc = require('./mvp_web/inference/disk_classifier.js'); if (dc.NUM_CLASSES !== 37 || dc.COARSE_ANGLES.length !== 4 || dc.FINE_ANGLES.length !== 8 || Object.keys(dc.ALNUM_INDEX_MAP).length !== 36) process.exit(1); console.log('OK', dc.NUM_CLASSES, dc.COARSE_ANGLES, dc.FINE_ANGLES);"</automated>
  </verify>
  <done>`disk_classifier.js` exports `NUM_CLASSES === 37`, contiguous `ALNUM_INDEX_MAP` (`1..36`), `COARSE_ANGLES`, `FINE_ANGLES`, and `classifyDetections` performs at most 2 cross-disk `session.run` calls per plate.</done>
</task>

<task type="auto">
  <name>Task 3: Update unit tests and verify JS/Python suites plus Valid/ accuracy benchmark</name>
  <files>tests/test_disk_classifier.mjs</files>
  <action>
Update `tests/test_disk_classifier.mjs`:
1. In `DISK-CLS-01`, verify `mvp_web/models/ppocr_rec.onnx` exists, `disk_cls.onnx` does not exist, `sw.js` precaches `ppocr_rec.onnx` and `disk_classifier.js`, `index.html` script order is preserved, and `ppocr_rec.onnx` is pruned (< 9.0 MB, vs 10.7 MB original).
2. In `DISK-CLS-02`, assert `diskClassifier.NUM_CLASSES === 37`, `ALNUM_INDEX_MAP` has 36 entries with contiguous 1-based indices `1..36` covering `A-Z` and `0-9`, and `COARSE_ANGLES` / `FINE_ANGLES` / `ROTATION_ANGLES` match expected arrays.
3. In `DISK-CLS-05`, update `MockTensor` / `mockOrt` to verify cross-disk coarse-to-fine batching: pass 2 detections where `det[0]` resolves to `'PTZ'` in Pass 1 (`dims: [8, 3, 48, 96]`, 2 disks * 4 coarse angles) and `det[1]` remains `'UNK'` in Pass 1 and resolves to `'CTX'` in Pass 2 (`dims: [8, 3, 48, 96]`, 1 unresolved disk * 8 fine angles), asserting `runCalls === 2` and all created tensors are disposed.
4. Run `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs` and `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py`.
5. Run a verification command against `data/Antibiogram_demo/Valid/*.json` using `mvp_web/models/ppocr_rec.onnx` and `mvp_web/breakpoints_data.js` replicating the 2-pass coarse-to-fine upper-strip `48x96` crop and `ALNUM_INDEX_MAP` (`1..36`) to confirm OK count >= 42/63 and FP <= 2.
  </action>
  <verify>
    <automated>node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py</automated>
  </verify>
  <done>All JS and Python unit tests pass (13/13 JS, 5/5 Python) and `data/Antibiogram_demo/Valid/` benchmark confirms >= 42/63 OK and <= 2 FP with the pruned 37-class ONNX and 2-pass coarse-to-fine batching.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Local ONNX artifact (`mvp_web/models/ppocr_rec.onnx`) -> ORT-Web WASM | Model weights loaded locally in browser/PWA cache |
| Plate RGBA canvas buffer -> `disk_classifier.js` | Untrusted camera/image pixel dimensions and detection coordinates |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-quick-01 | Tampering | `scripts/prune_ppocr_onnx.py` | low | mitigate | Validate pruned ONNX graph with `onnx.checker.check_model` and `onnxruntime` shape check before overwriting `mvp_web/models/ppocr_rec.onnx` |
| T-quick-02 | Denial of Service | `disk_classifier.js` cross-disk batching | low | mitigate | Guard `cropRotatedDiskPatchesToNchw` null/invalid crops and dispose all `ortObj.Tensor` inputs/outputs in `finally` |
| T-quick-SC | Tampering | npm/pip/cargo installs | high | accept | No new packages installed; uses existing `venv` (`onnx`, `onnxruntime`) and Node built-ins |
</threat_model>

<verification>
1. `.\venv\Scripts\python.exe scripts/prune_ppocr_onnx.py` exits 0 and outputs `(1, T, 37)` for `mvp_web/models/ppocr_rec.onnx`.
2. `node --test tests/test_disk_classifier.mjs tests/test_edge_parity.mjs` passes all 13 tests.
3. `.\venv\Scripts\python.exe -m unittest tests/test_eucast_whonet_traceability.py` passes all 5 tests.
4. `data/Antibiogram_demo/Valid/` benchmark achieves >= 42/63 OK and <= 2 FP.
</verification>

<success_criteria>
- `mvp_web/models/ppocr_rec.onnx` is pruned to 37 output classes (`[-1, -1, 37]`).
- `mvp_web/inference/disk_classifier.js` executes 2-pass coarse-to-fine (`[N*4, 3, 48, 96]` then `[M*8, 3, 48, 96]` for `'UNK'` only) with single `session.run` per pass.
- All 13 JS tests and 5 Python tests pass, and `Valid/` accuracy preserves or improves 42/63 OK / 2 FP.
</success_criteria>

<output>
Create `.planning/quick/261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co/261216-hzm-SUMMARY.md` when done.
</output>
