# Deferred Items — Phase 2.8

## Pre-existing Out-of-Scope Test Failure

- **File:** `tests/test_phase9_tablet_formulary.mjs:69` (`disables backdrop-filter and twin-phone chassis in APK/tablet CSS`)
- **Symptom:** `AssertionError [ERR_ASSERTION]: APK CSS must hide .bg-glow` — `mvp_web/style.css` lines 1454 and 1541 list `.bg-glow` on a separate line after `body[data-runtime="apk"]` selector rather than literally `body[data-runtime="apk"] .bg-glow`.
- **Scope:** Pre-existing before Phase 2.8; unrelated to guided mobile camera capture.
