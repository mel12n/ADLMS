---
phase: quick-261216-mbo
plan: 01
subsystem: ui
tags: [camera, getUserMedia, ImageCapture, autofocus, cross-platform, android, ios]
requires:
  - phase: 2.8
    provides: Guided mobile camera capture UI and ADLMS_IMAGE_SCALER downscaler
provides:
  - 1920x1080 ideal getUserMedia constraints with OverconstrainedError fallback
  - Best-effort continuous autofocus via track.getCapabilities() + track.applyConstraints()
  - ImageCapture.takePhoto() shutter path capped at 1024 px with seamless captureVideoToFile fallback
  - Cross-platform Node unit tests covering Android/Chrome and iOS Safari-like environments
affects: [mvp_web, android-assets, camera-capture]
tech-stack:
  added: []
  patterns: [feature-detected-ImageCapture, best-effort-focusMode-constraints, single-callback-fallback]
key-files:
  created:
    - tests/test_camera_capture_crossplatform.mjs
  modified:
    - mvp_web/camera_capture_ui.js
    - android/app/src/main/assets/mvp_web/camera_capture_ui.js
decisions:
  - "Avoided the substring 'exact' anywhere in mvp_web/camera_capture_ui.js to preserve P28-WIRING-04 constraints check."
  - "Used settled/completed single-callback guards in capturePhotoToFile and captureBestAvailableFrame so fallback to captureVideoToFile never double-invokes shutter completion."
metrics:
  duration: 4min
  completed: 2026-12-16
status: complete
commits: 2
plan_head_before: 5294a69d916596a2d75d8e8149b0d109b5fca51c
plan_head_after: 14610b857cff6df168d4518355fdea7ee073795d
actuals:
  tasks: 2
  commits: 2
---

# Quick Task 261216-mbo: Cross-Platform Camera Capture Upgrades Summary

**1080p ideal `getUserMedia` constraints, guarded continuous autofocus, and `ImageCapture.takePhoto()` with 1024 px center-square crop and `captureVideoToFile` fallback**

## Performance

- **Duration:** ~4 min
- **Tasks:** 2
- **Files modified:** 3 (2 tracked in git + 1 synced in gitignored `android/app/src/main/assets/mvp_web/`)

## Accomplishments

- Updated `IDEAL_VIDEO_CONSTRAINTS.video` in `mvp_web/camera_capture_ui.js` to `width: { ideal: 1920 }`, `height: { ideal: 1080 }`, `facingMode: { ideal: 'environment' }`, preserving `FALLBACK_VIDEO_CONSTRAINTS`.
- Added `applyBestEffortFocus(stream)` to feature-detect `track.getCapabilities()` and `track.applyConstraints()`, enabling `{ advanced: [{ focusMode: 'continuous' }] }` when supported and resolving `false` safely on iOS Safari / unsupported tracks without blocking stream startup.
- Extracted `drawSquareSource(source, srcW, srcH, ctx, targetSize)` with high-quality smoothing, added `decodeBlobToDrawable(blob, deps)` (`createImageBitmap` with `Image` + `URL.createObjectURL` fallback and cleanup), `capturePhotoToFile`, and `captureBestAvailableFrame` (capping output at `MAX_CAPTURE_EDGE_PX = 1024`, zeroing canvas dimensions after `toBlob`, and falling back once to `captureVideoToFile`).
- Synchronized `android/app/src/main/assets/mvp_web/camera_capture_ui.js` via `python scripts/sync_edge_assets.py` (identical SHA-256: `A4709B1B3F920B9DCCEAFA4D297E7ECEF91A64278F2305F705BF7FBC24431510`).
- Added `tests/test_camera_capture_crossplatform.mjs` (6 tests) and verified all 13 tests pass across `tests/test_camera_capture_crossplatform.mjs` and `tests/test_phase28_camera_guide.mjs`.

## Task Commits

1. **Task 1: Upgrade mvp_web/camera_capture_ui.js and sync Android assets** - `5b4edc7` (`feat`)
2. **Task 2: Add cross-platform Node unit tests** - `14610b8` (`test`)

## Files Created/Modified

- `mvp_web/camera_capture_ui.js` - 1080p ideal constraints, `applyBestEffortFocus`, `drawSquareSource`, `decodeBlobToDrawable`, `capturePhotoToFile`, `captureBestAvailableFrame`, and updated `handleShutterClick` / exports.
- `android/app/src/main/assets/mvp_web/camera_capture_ui.js` - Synchronized Android WebView asset copy (gitignored path, verified byte-for-byte identical).
- `tests/test_camera_capture_crossplatform.mjs` - Unit tests for 1080p constraints, continuous focus capability guard, `ImageCapture.takePhoto()` center-square 1024 px crop, rejection fallback, and iOS-like environment without `ImageCapture`.

## Deviations from Plan

None - plan executed exactly as written.

## Verification

- `node --test tests/test_camera_capture_crossplatform.mjs tests/test_phase28_camera_guide.mjs` -> 13/13 passed (0 failed).
- `Get-FileHash` SHA-256 for `mvp_web/camera_capture_ui.js` and `android/app/src/main/assets/mvp_web/camera_capture_ui.js` -> identical (`A4709B1B3F920B9DCCEAFA4D297E7ECEF91A64278F2305F705BF7FBC24431510`).

## Self-Check: PASSED
