import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const guide = require(path.join(ROOT, 'mvp_web/camera_guide.js'));
const plateRoi = require(path.join(ROOT, 'mvp_web/inference/plate_roi.js'));

function makeSolidRgba(width, height, r, g, b) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = 255;
  }
  return rgba;
}

function makeTexturedWellLitRgba(width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const val = ((x + y) % 8 < 4) ? 170 : 110;
      const off = (y * width + x) * 4;
      rgba[off] = val;
      rgba[off + 1] = val;
      rgba[off + 2] = val;
      rgba[off + 3] = 255;
    }
  }
  return rgba;
}

function makeSyntheticPlateRgba(width, height, cx, cy, radius) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const rSq = radius * radius;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const val = (dx * dx + dy * dy <= rSq) ? 185 : 35;
      const off = (y * width + x) * 4;
      rgba[off] = val;
      rgba[off + 1] = val;
      rgba[off + 2] = val;
      rgba[off + 3] = 255;
    }
  }
  return rgba;
}

test('P28-TILT-01: computeTiltFromBetaGamma computes tilt, levelState, null guards, and screen rotations', () => {
  const flat = guide.computeTiltFromBetaGamma(0, 0, 0);
  assert.equal(flat.tiltDeg, 0);
  assert.equal(flat.isLevel, true);
  assert.equal(flat.levelState, 'ok');
  assert.equal(flat.normX, 0);
  assert.equal(flat.normY, 0);

  const edgeOk = guide.computeTiltFromBetaGamma(5.0, 0, 0);
  assert.equal(edgeOk.tiltDeg, 5.0);
  assert.equal(edgeOk.isLevel, true);
  assert.equal(edgeOk.levelState, 'ok');

  const warnTilt = guide.computeTiltFromBetaGamma(5.2, 0, 0);
  assert.equal(warnTilt.isLevel, false);
  assert.equal(warnTilt.levelState, 'warn');

  const badTilt = guide.computeTiltFromBetaGamma(15, 0, 0);
  assert.equal(badTilt.isLevel, false);
  assert.equal(badTilt.levelState, 'bad');

  assert.equal(guide.computeTiltFromBetaGamma(null, null, 0), null);
  assert.equal(guide.computeTiltFromBetaGamma(Number.NaN, 0, 0), null);
  assert.equal(guide.computeTiltFromBetaGamma(0, Number.POSITIVE_INFINITY, 0), null);

  // Screen rotation mapping: (beta=6, gamma=3) across 0/90/180/270
  const r0 = guide.computeTiltFromBetaGamma(6, 3, 0);
  const r90 = guide.computeTiltFromBetaGamma(6, 3, 90);
  const r180 = guide.computeTiltFromBetaGamma(6, 3, 180);
  const r270 = guide.computeTiltFromBetaGamma(6, 3, 270);

  assert.ok(Math.abs(r0.normX - 3 / 15) < 1e-6);
  assert.ok(Math.abs(r0.normY - 6 / 15) < 1e-6);
  assert.ok(Math.abs(r90.normX - (-6 / 15)) < 1e-6);
  assert.ok(Math.abs(r90.normY - 3 / 15) < 1e-6);
  assert.ok(Math.abs(r180.normX - (-3 / 15)) < 1e-6);
  assert.ok(Math.abs(r180.normY - (-6 / 15)) < 1e-6);
  assert.ok(Math.abs(r270.normX - 6 / 15) < 1e-6);
  assert.ok(Math.abs(r270.normY - (-3 / 15)) < 1e-6);
});

test('P28-TILT-01: createTiltSmoother converges monotonically and ignores invalid samples', () => {
  const smoother = guide.createTiltSmoother(0.25);
  const s0 = smoother.update(0, 0);
  assert.deepEqual(s0, { beta: 0, gamma: 0 });

  const s1 = smoother.update(8, -4);
  assert.equal(s1.beta, 2);
  assert.equal(s1.gamma, -1);

  // Non-finite samples must not corrupt state
  const sBad = smoother.update(Number.NaN, null);
  assert.deepEqual(sBad, { beta: 2, gamma: -1 });

  const s2 = smoother.update(8, -4);
  assert.ok(s2.beta > s1.beta && s2.beta < 8);
  assert.ok(s2.gamma < s1.gamma && s2.gamma > -4);

  smoother.reset();
  assert.equal(smoother.update(Number.NaN, 0), null);
});

test('P28-FALLBACK-02: evaluateCaptureGate enforces <= 5 deg when active and unlocks on fallback', () => {
  const notReady = guide.evaluateCaptureGate({
    sensorState: 'active',
    tiltDeg: 0,
    videoReady: false,
  });
  assert.equal(notReady.allowed, false);
  assert.equal(notReady.reason, 'video_not_ready');

  const blocked = guide.evaluateCaptureGate({
    sensorState: 'active',
    tiltDeg: 6.5,
    videoReady: true,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'tilt_exceeded');
  assert.equal(blocked.pill.status, 'warn');

  const unlocked = guide.evaluateCaptureGate({
    sensorState: 'active',
    tiltDeg: 4.8,
    videoReady: true,
  });
  assert.equal(unlocked.allowed, true);
  assert.equal(unlocked.reason, 'level_ok');
  assert.equal(unlocked.pill.status, 'ok');

  const probing = guide.evaluateCaptureGate({
    sensorState: 'probing',
    tiltDeg: 0,
    videoReady: true,
  });
  assert.equal(probing.allowed, false);
  assert.equal(probing.reason, 'sensor_probing');

  const invalidTilt = guide.evaluateCaptureGate({
    sensorState: 'active',
    tiltDeg: Number.NaN,
    videoReady: true,
  });
  assert.equal(invalidTilt.allowed, false);
  assert.equal(invalidTilt.reason, 'sensor_invalid');

  for (const fallbackState of ['unavailable', 'denied']) {
    const res = guide.evaluateCaptureGate({
      sensorState: fallbackState,
      tiltDeg: 25,
      videoReady: true,
    });
    assert.equal(res.allowed, true);
    assert.equal(res.reason, 'sensor_fallback');
    assert.equal(res.pill.status, 'ok');
  }
});

test('P28-OPTICS-03: analyzeFrameLighting classifies dark, glare, low-contrast, and well-lit frames', () => {
  const W = 160;
  const H = 120;

  const dark = guide.analyzeFrameLighting(makeSolidRgba(W, H, 20, 20, 20), W, H);
  assert.equal(dark.status, 'bad');
  assert.equal(dark.label, 'Luz: Poca luz');

  const glare = guide.analyzeFrameLighting(makeSolidRgba(W, H, 252, 252, 252), W, H);
  assert.equal(glare.status, 'bad');
  assert.equal(glare.label, 'Luz: Reflejo');

  const flat = guide.analyzeFrameLighting(makeSolidRgba(W, H, 128, 128, 128), W, H);
  assert.equal(flat.status, 'warn');
  assert.equal(flat.label, 'Luz: Bajo contraste');

  const wellLit = guide.analyzeFrameLighting(makeTexturedWellLitRgba(W, H), W, H);
  assert.equal(wellLit.status, 'ok');
  assert.equal(wellLit.label, 'Luz: OK');
  assert.ok(Math.abs(wellLit.metrics.meanLum - 140) < 5);
  assert.ok(wellLit.metrics.stdLum > 25);

  const invalid = guide.analyzeFrameLighting(new Uint8ClampedArray(10), W, H);
  assert.equal(invalid.status, 'warn');
  assert.equal(invalid.metrics, null);
});

test('P28-OPTICS-03: evaluateFramingFromRoi integrates with detectPlateRoi and classifies framing states', () => {
  const W = 320;
  const H = 240;
  const plateRgba = makeSyntheticPlateRgba(W, H, 160, 120, 82);
  const roi = plateRoi.detectPlateRoi(plateRgba, W, H);

  assert.equal(roi.found, true);
  const okFraming = guide.evaluateFramingFromRoi(roi, W, H);
  assert.equal(okFraming.status, 'ok');
  assert.equal(okFraming.label, 'Encuadre: OK');
  assert.ok(okFraming.centerOffsetRatio <= guide.MAX_CENTER_OFFSET_RATIO);

  const missing = guide.evaluateFramingFromRoi({ found: false }, W, H);
  assert.equal(missing.status, 'warn');
  assert.equal(missing.label, 'Encuadre: Sin placa');

  const tooSmall = guide.evaluateFramingFromRoi({ found: true, fillRatio: 0.30, cx: 160, cy: 120 }, W, H);
  assert.equal(tooSmall.status, 'warn');
  assert.equal(tooSmall.label, 'Encuadre: Acércate');

  const tooLarge = guide.evaluateFramingFromRoi({ found: true, fillRatio: 0.97, cx: 160, cy: 120 }, W, H);
  assert.equal(tooLarge.status, 'warn');
  assert.equal(tooLarge.label, 'Encuadre: Aléjate');

  const offCenter = guide.evaluateFramingFromRoi({ found: true, fillRatio: 0.65, cx: 240, cy: 120 }, W, H);
  assert.equal(offCenter.status, 'warn');
  assert.equal(offCenter.label, 'Encuadre: Centra');
});

test('P28-OPTICS-03: buildCaptureFilename formats guided_YYYYMMDD_HHMMSS.jpg deterministically', () => {
  const fixedDate = new Date(2026, 11, 15, 9, 4, 7);
  const name = guide.buildCaptureFilename(fixedDate);
  assert.equal(name, 'guided_20261215_090407.jpg');
  assert.match(guide.buildCaptureFilename(), /^guided_\d{8}_\d{6}\.jpg$/);
});

test('P28-WIRING-04: index.html, app.js, camera_capture_ui.js, sw.js, and MainActivity.kt are wired end-to-end', () => {
  const html = fs.readFileSync(path.join(ROOT, 'mvp_web/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'mvp_web/app.js'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'mvp_web/camera_capture_ui.js'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'mvp_web/sw.js'), 'utf8');
  const kt = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/java/cl/unab/adlms/deephalo/MainActivity.kt'),
    'utf8',
  );

  for (const id of [
    'btn-upload',
    'btn-upload-right',
    'file-input',
    'camera-modal',
    'btn-camera-gallery-alt',
    'cam-pill-framing',
    'cam-pill-light',
    'cam-pill-level',
    'camera-bubble',
    'btn-camera-shutter',
  ]) {
    assert.ok(html.includes(id), `index.html missing #${id}`);
  }

  const guideScriptIdx = html.indexOf('camera_guide.js');
  const uiScriptIdx = html.indexOf('camera_capture_ui.js');
  const appScriptIdx = html.indexOf('app.js');
  assert.ok(guideScriptIdx !== -1 && uiScriptIdx !== -1 && appScriptIdx !== -1);
  assert.ok(guideScriptIdx < uiScriptIdx && uiScriptIdx < appScriptIdx);

  assert.ok(app.includes('openGuidedCapture'));
  assert.ok(app.includes('ADLMS_CAMERA_CAPTURE_UI'));
  assert.ok(app.includes('loadUpload'));

  assert.ok(ui.includes("facingMode: { ideal: 'environment' }"));
  assert.equal(ui.includes('exact'), false);
  assert.ok(ui.includes('requestPermission'));
  assert.ok(ui.includes('visibilitychange'));
  assert.ok(ui.includes('ADLMS_IMAGE_SCALER'));
  assert.ok(ui.includes('toBlob'));

  assert.ok(sw.includes('./camera_guide.js'));
  assert.ok(sw.includes('./camera_capture_ui.js'));

  assert.ok(kt.includes('onPermissionRequest'));
  assert.ok(kt.includes('onPermissionRequestCanceled'));
  assert.ok(kt.includes('EdgeAssetClient.ASSET_DOMAIN'));
  assert.ok(kt.includes('RESOURCE_VIDEO_CAPTURE'));
  assert.ok(kt.includes('mediaPlaybackRequiresUserGesture = false'));
});
