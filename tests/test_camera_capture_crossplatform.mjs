import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const cameraCaptureUi = require(path.join(ROOT, 'mvp_web/camera_capture_ui.js'));

function withDomStubs(fn) {
  const prevDocument = globalThis.document;
  const prevFile = globalThis.File;
  const prevImageCapture = globalThis.ImageCapture;
  const prevCreateImageBitmap = globalThis.createImageBitmap;

  const drawCalls = [];
  const createdCanvases = [];

  class MockFile {
    constructor(parts, name, options = {}) {
      this.parts = parts;
      this.name = name;
      this.type = options.type || '';
      this.size = parts.reduce((acc, p) => acc + (p && p.size ? p.size : 0), 0);
    }
  }

  globalThis.File = MockFile;
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      const canvas = {
        width: 0,
        height: 0,
        getContext(kind) {
          if (kind !== '2d') return null;
          return {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh) {
              drawCalls.push({ source, sx, sy, sw, sh, dx, dy, dw, dh, smoothing: this.imageSmoothingEnabled, quality: this.imageSmoothingQuality });
            },
          };
        },
        toBlob(cb, mimeType, quality) {
          cb({ size: 2048, type: mimeType, quality });
        },
      };
      createdCanvases.push(canvas);
      return canvas;
    },
  };

  const restore = () => {
    globalThis.document = prevDocument;
    globalThis.File = prevFile;
    globalThis.ImageCapture = prevImageCapture;
    globalThis.createImageBitmap = prevCreateImageBitmap;
  };

  return Promise.resolve()
    .then(() => fn({ drawCalls, createdCanvases }))
    .finally(restore);
}

test('CAM-XPLAT-01: IDEAL_VIDEO_CONSTRAINTS requests 1920x1080 ideal resolution with environment facingMode', () => {
  const { IDEAL_VIDEO_CONSTRAINTS } = cameraCaptureUi;
  assert.deepEqual(IDEAL_VIDEO_CONSTRAINTS.video.width, { ideal: 1920 });
  assert.deepEqual(IDEAL_VIDEO_CONSTRAINTS.video.height, { ideal: 1080 });
  assert.deepEqual(IDEAL_VIDEO_CONSTRAINTS.video.facingMode, { ideal: 'environment' });
  assert.equal(IDEAL_VIDEO_CONSTRAINTS.audio, false);
});

test('CAM-XPLAT-02: applyBestEffortFocus applies continuous focusMode when supported and resolves true', async () => {
  const applied = [];
  const stream = {
    getVideoTracks() {
      return [{
        getCapabilities() {
          return { focusMode: ['manual', 'single-shot', 'continuous'] };
        },
        applyConstraints(constraints) {
          applied.push(constraints);
          return Promise.resolve();
        },
      }];
    },
  };

  const result = await cameraCaptureUi.applyBestEffortFocus(stream);
  assert.equal(result, true);
  assert.deepEqual(applied, [{ advanced: [{ focusMode: 'continuous' }] }]);
});

test('CAM-XPLAT-02: applyBestEffortFocus resolves false without throwing on iOS-like or unsupported tracks', async () => {
  const noCapsStream = {
    getVideoTracks() {
      return [{ applyConstraints() { throw new Error('should not be called'); } }];
    },
  };
  assert.equal(await cameraCaptureUi.applyBestEffortFocus(noCapsStream), false);

  const noContinuousStream = {
    getVideoTracks() {
      return [{
        getCapabilities() { return { focusMode: ['manual'] }; },
        applyConstraints() { throw new Error('should not be called'); },
      }];
    },
  };
  assert.equal(await cameraCaptureUi.applyBestEffortFocus(noContinuousStream), false);

  const rejectingStream = {
    getVideoTracks() {
      return [{
        getCapabilities() { return { focusMode: ['continuous'] }; },
        applyConstraints() { return Promise.reject(new Error('OverconstrainedError')); },
      }];
    },
  };
  assert.equal(await cameraCaptureUi.applyBestEffortFocus(rejectingStream), false);
  assert.equal(await cameraCaptureUi.applyBestEffortFocus(null), false);
});

test('CAM-XPLAT-03: captureBestAvailableFrame uses ImageCapture.takePhoto() and center-crops 4000x3000 to 1024x1024 JPEG', async () => {
  await withDomStubs(async ({ drawCalls, createdCanvases }) => {
    let bitmapClosed = false;
    const mockBitmap = {
      width: 4000,
      height: 3000,
      close() { bitmapClosed = true; },
    };

    class MockImageCapture {
      constructor(track) {
        this.track = track;
      }
      takePhoto() {
        return Promise.resolve({ size: 512000, type: 'image/jpeg' });
      }
    }

    globalThis.ImageCapture = MockImageCapture;
    globalThis.createImageBitmap = async () => mockBitmap;

    const video = { videoWidth: 1280, videoHeight: 720 };
    const stream = {
      getVideoTracks() {
        return [{ readyState: 'live' }];
      },
    };

    const file = await new Promise((resolve, reject) => {
      cameraCaptureUi.captureBestAvailableFrame(video, stream, (err, res) => {
        if (err) reject(err);
        else resolve(res);
      });
    });

    assert.match(file.name, /^guided_.*\.jpg$/);
    assert.equal(file.type, 'image/jpeg');
    assert.equal(drawCalls.length, 1);
    assert.equal(drawCalls[0].source, mockBitmap);
    assert.equal(drawCalls[0].sx, 500);
    assert.equal(drawCalls[0].sy, 0);
    assert.equal(drawCalls[0].sw, 3000);
    assert.equal(drawCalls[0].sh, 3000);
    assert.equal(drawCalls[0].dw, 1024);
    assert.equal(drawCalls[0].dh, 1024);
    assert.equal(drawCalls[0].smoothing, true);
    assert.equal(drawCalls[0].quality, 'high');
    assert.equal(bitmapClosed, true);
    assert.equal(createdCanvases[0].width, 0);
    assert.equal(createdCanvases[0].height, 0);
  });
});

test('CAM-XPLAT-03: captureBestAvailableFrame falls back once to captureVideoToFile when takePhoto() rejects', async () => {
  await withDomStubs(async ({ drawCalls }) => {
    class FailingImageCapture {
      takePhoto() {
        return Promise.reject(new Error('Hardware shutter busy'));
      }
    }

    globalThis.ImageCapture = FailingImageCapture;

    const video = { videoWidth: 1920, videoHeight: 1080 };
    const stream = {
      getVideoTracks() {
        return [{ readyState: 'live' }];
      },
    };

    let callbackCount = 0;
    const file = await new Promise((resolve, reject) => {
      cameraCaptureUi.captureBestAvailableFrame(video, stream, (err, res) => {
        callbackCount += 1;
        if (err) reject(err);
        else resolve(res);
      });
    });

    assert.equal(callbackCount, 1);
    assert.match(file.name, /^guided_.*\.jpg$/);
    assert.equal(file.type, 'image/jpeg');
    assert.equal(drawCalls.length, 1);
    assert.equal(drawCalls[0].source, video);
    assert.equal(drawCalls[0].sx, 420);
    assert.equal(drawCalls[0].sy, 0);
    assert.equal(drawCalls[0].sw, 1080);
    assert.equal(drawCalls[0].sh, 1080);
    assert.equal(drawCalls[0].dw, 1024);
    assert.equal(drawCalls[0].dh, 1024);
  });
});

test('CAM-XPLAT-03: captureBestAvailableFrame captures via captureVideoToFile on iOS-like environment without ImageCapture', async () => {
  await withDomStubs(async ({ drawCalls }) => {
    globalThis.ImageCapture = undefined;

    const video = { videoWidth: 1280, videoHeight: 720 };
    const stream = {
      getVideoTracks() {
        return [{ readyState: 'live' }];
      },
    };

    const file = await new Promise((resolve, reject) => {
      cameraCaptureUi.captureBestAvailableFrame(video, stream, (err, res) => {
        if (err) reject(err);
        else resolve(res);
      });
    });

    assert.match(file.name, /^guided_.*\.jpg$/);
    assert.equal(file.type, 'image/jpeg');
    assert.equal(drawCalls.length, 1);
    assert.equal(drawCalls[0].source, video);
    assert.equal(drawCalls[0].sw, 720);
    assert.equal(drawCalls[0].sh, 720);
    assert.equal(drawCalls[0].dw, 720);
    assert.equal(drawCalls[0].dh, 720);
  });
});
