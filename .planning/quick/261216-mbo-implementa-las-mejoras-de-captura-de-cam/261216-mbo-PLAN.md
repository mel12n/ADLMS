---
phase: quick-261216-mbo
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - mvp_web/camera_capture_ui.js
  - android/app/src/main/assets/mvp_web/camera_capture_ui.js
  - tests/test_camera_capture_crossplatform.mjs
autonomous: true
requirements:
  - CAM-XPLAT-01
  - CAM-XPLAT-02
  - CAM-XPLAT-03
estimate:
  tokens: 28000
  raw_tokens: 28000
  tasks: 2
  confidence: low
must_haves:
  truths:
    - "getUserMedia requests ideal 1920x1080 resolution with facingMode ideal environment and falls back to { video: true, audio: false } on OverconstrainedError/ConstraintNotSatisfiedError."
    - "Continuous autofocus (focusMode: 'continuous') is applied best-effort via track.getCapabilities() + track.applyConstraints() when supported, and never throws or blocks stream startup on iOS Safari or unsupported devices."
    - "Shutter capture uses ImageCapture.takePhoto() when available, center-crops the high-res photo to a square capped at MAX_CAPTURE_EDGE_PX (1024 px), and falls back cleanly to captureVideoToFile whenever ImageCapture is absent (iOS Safari) or takePhoto() rejects."
    - "android/app/src/main/assets/mvp_web/camera_capture_ui.js is synchronized with mvp_web/camera_capture_ui.js."
  artifacts:
    - path: mvp_web/camera_capture_ui.js
      provides: Cross-platform camera capture controller with 1080p ideal constraints, best-effort continuous focus, and ImageCapture.takePhoto() + video fallback
      contains: "applyBestEffortFocus"
    - path: android/app/src/main/assets/mvp_web/camera_capture_ui.js
      provides: Synchronized Android WebView asset copy of camera_capture_ui.js
      contains: "captureBestAvailableFrame"
    - path: tests/test_camera_capture_crossplatform.mjs
      provides: Node unit tests covering ImageCapture.takePhoto() path, takePhoto() failure fallback, continuous focus capability guard, and iOS-like environment without ImageCapture
      contains: "captureBestAvailableFrame"
  key_links:
    - from: mvp_web/camera_capture_ui.js
      to: mvp_web/image_scaler.js
      via: "ADLMS_IMAGE_SCALER.computeScaledDimensions(side, side, MAX_CAPTURE_EDGE_PX) caps both takePhoto() and video-frame square captures at 1024 px"
      pattern: "computeCaptureTargetSize"
    - from: mvp_web/camera_capture_ui.js
      to: android/app/src/main/assets/mvp_web/camera_capture_ui.js
      via: "scripts/sync_edge_assets.py copies updated mvp_web/camera_capture_ui.js into Android APK assets"
      pattern: "applyBestEffortFocus"
    - from: tests/test_camera_capture_crossplatform.mjs
      to: mvp_web/camera_capture_ui.js
      via: "require('mvp_web/camera_capture_ui.js') exercises IDEAL_VIDEO_CONSTRAINTS, applyBestEffortFocus, and captureBestAvailableFrame"
      pattern: "ADLMS_CAMERA_CAPTURE_UI|camera_capture_ui"
---

<objective>
Implement cross-platform (Android Chrome/WebView + iOS Safari/WebKit) camera capture upgrades in `mvp_web/camera_capture_ui.js`, synchronize Android assets, and add Node unit tests covering all capture and fallback paths.

Purpose: Improve Petri dish photo sharpness for disk OCR and halo segmentation via higher ideal stream resolution, best-effort continuous autofocus, and full-sensor `ImageCapture.takePhoto()` while guaranteeing zero regressions on iOS Safari (which lacks `ImageCapture` and `focusMode` capabilities) and low-RAM Android devices.
Output: Updated `mvp_web/camera_capture_ui.js`, synchronized `android/app/src/main/assets/mvp_web/camera_capture_ui.js`, and passing `tests/test_camera_capture_crossplatform.mjs` + `tests/test_phase28_camera_guide.mjs`.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@mvp_web/camera_capture_ui.js
@mvp_web/image_scaler.js
@mvp_web/sw.js
@scripts/sync_edge_assets.py
@tests/test_phase28_camera_guide.mjs
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Upgrade mvp_web/camera_capture_ui.js for 1080p ideal resolution, best-effort continuous focus, and ImageCapture.takePhoto() with video fallback, and sync Android assets</name>
  <files>mvp_web/camera_capture_ui.js, android/app/src/main/assets/mvp_web/camera_capture_ui.js</files>
  <behavior>
    - IDEAL_VIDEO_CONSTRAINTS uses width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: { ideal: 'environment' } (never using the substring `exact` anywhere in the file, including comments, to preserve P28-WIRING-04).
    - applyBestEffortFocus(stream) checks stream.getVideoTracks()[0], guards track.getCapabilities and track.applyConstraints, checks Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') !== -1, applies { advanced: [{ focusMode: 'continuous' }] }, and always resolves boolean without throwing on unsupported/iOS browsers.
    - captureBestAvailableFrame(video, stream, callback, deps) attempts ImageCapture.takePhoto() when ImageCapture is a function and an active video track is present, decodes the returned Blob (createImageBitmap when available, otherwise Image + URL.createObjectURL with revokeObjectURL cleanup), center-crops to a square capped by computeCaptureTargetSize(side) (MAX_CAPTURE_EDGE_PX = 1024), exports JPEG at JPEG_QUALITY, zeroes temporary canvas dimensions, and falls back once to captureVideoToFile(video, callback) if ImageCapture is missing or takePhoto()/decode/toBlob fails.
  </behavior>
  <action>
Modify `mvp_web/camera_capture_ui.js` keeping the UMD/IIFE ES5-compatible style and without introducing the substring `exact` anywhere in the file (P28-WIRING-04 asserts `ui.includes('exact') === false`):
1. Update `IDEAL_VIDEO_CONSTRAINTS.video` to `width: { ideal: 1920 }`, `height: { ideal: 1080 }` while keeping `facingMode: { ideal: 'environment' }` and `FALLBACK_VIDEO_CONSTRAINTS`.
2. Add `applyBestEffortFocus(stream)` helper that safely inspects `stream.getVideoTracks()[0]`, checks `getCapabilities().focusMode` for `'continuous'`, calls `track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })` inside `try/catch`, and returns a Promise resolving to `true` on success or `false` on unsupported/error. Call `applyBestEffortFocus(stream)` in `startCameraStream(state)` right after `state.stream = stream;` (non-blocking).
3. Extract `drawSquareSource(source, srcW, srcH, ctx, targetSize)` to perform centered square cropping with `ctx.imageSmoothingEnabled = true` and `ctx.imageSmoothingQuality = 'high'`, and reuse it from `drawSquareVideoFrame` and `capturePhotoToFile`.
4. Add `decodeBlobToDrawable(blob, deps)` (using `createImageBitmap` when available, otherwise `Image` + `URL.createObjectURL` with `revokeObjectURL` cleanup in both `onload` and `onerror`), `capturePhotoToFile(stream, callback, deps)` (using `(deps && deps.ImageCapture) || root.ImageCapture || (typeof globalThis !== 'undefined' ? globalThis.ImageCapture : null)`), and `captureBestAvailableFrame(video, stream, callback, deps)` which tries `capturePhotoToFile` first and falls back cleanly (single callback invocation) to `captureVideoToFile(video, callback)` when `ImageCapture` is absent or `takePhoto()`/decoding fails.
5. Update `handleShutterClick(state, closeFn)` to call `captureBestAvailableFrame(state.dom.video, state.stream, ...)`.
6. Export `IDEAL_VIDEO_CONSTRAINTS`, `applyBestEffortFocus`, `captureBestAvailableFrame`, and `captureVideoToFile` alongside `open` and `close` on the returned controller object.
7. Run `python scripts/sync_edge_assets.py` (or copy `mvp_web/camera_capture_ui.js` if `sync_edge_assets.py` reports non-target model changes — check `--dry-run` first) so `android/app/src/main/assets/mvp_web/camera_capture_ui.js` is byte-identical to `mvp_web/camera_capture_ui.js`. Note: `mvp_web/sw.js` already precaches `./camera_capture_ui.js` with network-first routing, so no `sw.js` edit is needed.
  </action>
  <verify>
    <automated>node --test tests/test_phase28_camera_guide.mjs</automated>
  </verify>
  <done>
    `mvp_web/camera_capture_ui.js` implements 1920x1080 ideal constraints, guarded `applyBestEffortFocus(stream)`, and `captureBestAvailableFrame` (`ImageCapture.takePhoto()` + center-square 1024 px crop + `captureVideoToFile` fallback); `android/app/src/main/assets/mvp_web/camera_capture_ui.js` matches byte-for-byte; `tests/test_phase28_camera_guide.mjs` passes 7/7.
  </done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: Add cross-platform Node unit tests for ImageCapture.takePhoto(), fallback, continuous focus, and iOS-like environments</name>
  <files>tests/test_camera_capture_crossplatform.mjs</files>
  <behavior>
    - Test 1: `IDEAL_VIDEO_CONSTRAINTS` specifies 1920x1080 ideal resolution and `facingMode: { ideal: 'environment' }`.
    - Test 2: `applyBestEffortFocus(stream)` calls `applyConstraints({ advanced: [{ focusMode: 'continuous' }] })` and resolves `true` when `focusMode` includes `'continuous'`.
    - Test 3: `applyBestEffortFocus(stream)` resolves `false` without throwing on iOS-like tracks (missing `getCapabilities`, missing `'continuous'`, or rejected `applyConstraints`).
    - Test 4: `captureBestAvailableFrame` uses `ImageCapture.takePhoto()` when available, center-crops a 4000x3000 photo to 1024x1024 JPEG `File`/`Blob`, and does not fall back to video frame drawing.
    - Test 5: `captureBestAvailableFrame` falls back cleanly (single callback) to `captureVideoToFile` when `ImageCapture.takePhoto()` rejects.
    - Test 6: `captureBestAvailableFrame` skips `ImageCapture` and captures via `captureVideoToFile` in an iOS-like environment without `ImageCapture`.
  </behavior>
  <action>
Create `tests/test_camera_capture_crossplatform.mjs` using `node:test` and `node:assert/strict` (matching `tests/test_phase28_camera_guide.mjs` conventions):
- Stub minimal `document.createElement('canvas')` and `createImageBitmap` / `File` mocks inside each test (restoring globals in `try/finally` so tests are isolated).
- Import `mvp_web/camera_capture_ui.js` via `createRequire(import.meta.url)` and test:
  1. `IDEAL_VIDEO_CONSTRAINTS` dimensions (`1920` x `1080`) and `facingMode: { ideal: 'environment' }`.
  2. `applyBestEffortFocus` positive path (Android/Chrome capabilities with `'continuous'`), iOS/unsupported path (no `getCapabilities` or no `'continuous'`), and rejected `applyConstraints` path.
  3. `captureBestAvailableFrame` `ImageCapture.takePhoto()` path verifying center-square crop coordinates (`sx = 500, sy = 0, side = 3000` for 4000x3000 -> `1024x1024` output canvas) and `guided_*.jpg` filename.
  4. `captureBestAvailableFrame` fallback to `captureVideoToFile` when `takePhoto()` rejects (asserting `callback` is invoked once with the video-derived JPEG and `drawImage` received the `<video>` element).
  5. `captureBestAvailableFrame` iOS-like path where `ImageCapture` is `undefined` (asserting `captureVideoToFile` succeeds).
  </action>
  <verify>
    <automated>node --test tests/test_camera_capture_crossplatform.mjs tests/test_phase28_camera_guide.mjs</automated>
  </verify>
  <done>
    All tests in `tests/test_camera_capture_crossplatform.mjs` and `tests/test_phase28_camera_guide.mjs` pass under `node --test`.
  </done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Browser MediaDevices / ImageCapture API → Canvas Capture | Untrusted or device-specific camera stream/blob dimensions and missing browser APIs cross into DOM canvas allocation |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-Q261216-01 | Denial of Service | `mvp_web/camera_capture_ui.js` (`capturePhotoToFile` / `captureVideoToFile`) | medium | mitigate | Cap output square edge to `MAX_CAPTURE_EDGE_PX` (1024 px) via `computeCaptureTargetSize`, revoke temporary `ObjectURL`s, close `ImageBitmap`, and zero out canvas `width`/`height` after `toBlob` to prevent WebView OOM on 968 MB RAM devices |
| T-Q261216-02 | Denial of Service | `mvp_web/camera_capture_ui.js` (`applyBestEffortFocus`, `captureBestAvailableFrame`) | low | mitigate | Feature-detect `getCapabilities`, `applyConstraints`, and `ImageCapture`; wrap calls in `try/catch` + `.catch()` so iOS Safari/WebKit or locked-down Android WebViews never throw unhandled rejections or stall capture |
</threat_model>

<verification>
1. `node --test tests/test_camera_capture_crossplatform.mjs tests/test_phase28_camera_guide.mjs` passes with 0 failures.
2. `mvp_web/camera_capture_ui.js` and `android/app/src/main/assets/mvp_web/camera_capture_ui.js` have identical SHA-256 hashes.
</verification>

<success_criteria>
- `IDEAL_VIDEO_CONSTRAINTS` requests 1920x1080 ideal resolution with existing fallback intact.
- `applyBestEffortFocus` enables continuous autofocus when supported and safely no-ops on iOS Safari / unsupported devices.
- `ImageCapture.takePhoto()` produces center-square 1024 px capped JPEG files when supported and falls back seamlessly to `captureVideoToFile` when absent or failing.
- Android assets are synced and all unit tests in `tests/test_camera_capture_crossplatform.mjs` and `tests/test_phase28_camera_guide.mjs` pass.
</success_criteria>

<output>
Create `.planning/quick/261216-mbo-implementa-las-mejoras-de-captura-de-cam/261216-mbo-SUMMARY.md` when done.
</output>
