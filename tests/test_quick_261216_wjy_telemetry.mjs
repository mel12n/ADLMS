import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const edgeDetector = require(path.join(ROOT, 'mvp_web/inference/edge_detector.js'));
const decoder = require(path.join(ROOT, 'mvp_web/inference/yolo_seg_decode.js'));
const plateRoi = require(path.join(ROOT, 'mvp_web/inference/plate_roi.js'));
const diskClassifier = require(path.join(ROOT, 'mvp_web/inference/disk_classifier.js'));
const telemetryUi = require(path.join(ROOT, 'mvp_web/telemetry_ui.js'));
const router = require(path.join(ROOT, 'mvp_web/inference/inference_router.js'));

const META = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'mvp_web/models/model_meta.json'), 'utf8')
);

function makeMockOrt(buildOutputs) {
  class MockTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
    dispose() {}
  }
  return {
    env: { wasm: {} },
    Tensor: MockTensor,
    InferenceSession: {
      async create() {
        return {
          inputNames: ['images'],
          outputNames: ['output0', 'output1'],
          async run() {
            return buildOutputs(MockTensor);
          }
        };
      }
    }
  };
}

function makeFakeDocument(drawCalls) {
  return {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            fillStyle: '',
            fillRect() {},
            drawImage(...args) {
              drawCalls.push(args.length);
            },
            getImageData(_x, _y, w, h) {
              return { data: new Uint8ClampedArray(w * h * 4) };
            }
          };
        }
      };
    }
  };
}

describe('Quick 261216-wjy: 0-detection short-circuit & sub-stage telemetry', () => {
  it('skips extractOriginalRgba, CLAHE, blur, Sobel CV, and Stage-2 OCR when detections === 0', async () => {
    const drawCalls = [];
    let claheCalls = 0;
    let ocrCalls = 0;

    const origClahe = plateRoi.applyTileClaheLuminance;
    const origClassify = diskClassifier.classifyDetections;
    const prevDocument = globalThis.document;

    plateRoi.applyTileClaheLuminance = (...args) => {
      claheCalls += 1;
      return origClahe.apply(plateRoi, args);
    };
    diskClassifier.classifyDetections = async () => {
      ocrCalls += 1;
    };
    globalThis.document = makeFakeDocument(drawCalls);

    try {
      const mockOrt = makeMockOrt((MockTensor) => ({
        output0: new MockTensor('float32', new Float32Array(39 * 4), [1, 39, 4]),
        output1: new MockTensor('float32', new Float32Array(32 * 104 * 104), [1, 32, 104, 104])
      }));

      const fakeImg = { naturalWidth: 640, naturalHeight: 480, width: 640, height: 480 };
      const res = await edgeDetector.runEdgeInference(fakeImg, {
        ort: mockOrt,
        meta: {
          locked_variant: 'test_0det',
          variants: [{ id: 'test_0det', filename: 'yolo11n_seg_416_fp32.onnx', imgsz: 416 }]
        },
        search: ''
      });

      assert.equal(res.detections.length, 0);
      assert.equal(claheCalls, 0, 'CLAHE must be skipped when 0 detections');
      assert.equal(ocrCalls, 0, 'Stage-2 OCR must be skipped when 0 detections');
      // Only 1 drawImage call (9-arg letterbox preprocess); 5-arg extractOriginalRgba must not run
      assert.deepEqual(drawCalls, [9]);
      assert.equal(res.cv_ms, 0);
      assert.equal(res.ocr_ms, 0);
      assert.equal(Number.isFinite(res.decode_ms), true);
      assert.ok(res.decode_ms >= 0);
      assert.ok(res.postprocess_ms >= 0);
      assert.ok(res.total_ms >= 0);
    } finally {
      plateRoi.applyTileClaheLuminance = origClahe;
      diskClassifier.classifyDetections = origClassify;
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });

  it('runs CV + OCR and reports finite decode_ms, cv_ms, ocr_ms when >= 1 detection', async () => {
    const drawCalls = [];
    let claheCalls = 0;
    let ocrCalls = 0;

    const origClahe = plateRoi.applyTileClaheLuminance;
    const origClassify = diskClassifier.classifyDetections;
    const prevDocument = globalThis.document;

    plateRoi.applyTileClaheLuminance = (...args) => {
      claheCalls += 1;
      return origClahe.apply(plateRoi, args);
    };
    diskClassifier.classifyDetections = async () => {
      ocrCalls += 1;
    };
    globalThis.document = makeFakeDocument(drawCalls);

    try {
      const origW = 640;
      const origH = 480;
      const imgsz = 416;
      const protoW = 104;
      const protoH = 104;
      const lb = decoder.computeLetterbox(origW, origH, imgsz);

      const mockOrt = makeMockOrt((MockTensor) => {
        const out0 = new Float32Array(39 * 1);
        const out1 = new Float32Array(32 * protoH * protoW);
        const cxIn = 320 * lb.scale + lb.padLeft;
        const cyIn = 240 * lb.scale + lb.padTop;
        const rIn = 20 * lb.scale;
        out0[0] = cxIn;
        out0[1] = cyIn;
        out0[2] = rIn * 2.2;
        out0[3] = rIn * 2.2;
        out0[4] = 0.95; // antibiotic_disk
        out0[7] = 1.0;

        const cxP = cxIn * (protoW / imgsz);
        const cyP = cyIn * (protoH / imgsz);
        const rP = rIn * (protoW / imgsz);
        for (let py = 0; py < protoH; py++) {
          for (let px = 0; px < protoW; px++) {
            const dist = Math.hypot(px + 0.5 - cxP, py + 0.5 - cyP);
            out1[py * protoW + px] = dist <= rP ? 6.0 : -6.0;
          }
        }
        return {
          output0: new MockTensor('float32', out0, [1, 39, 1]),
          output1: new MockTensor('float32', out1, [1, 32, protoH, protoW])
        };
      });

      const fakeImg = { naturalWidth: origW, naturalHeight: origH, width: origW, height: origH };
      const res = await edgeDetector.runEdgeInference(fakeImg, {
        ort: mockOrt,
        meta: {
          locked_variant: 'test_1det',
          variants: [{ id: 'test_1det', filename: 'yolo11n_seg_416_fp32.onnx', imgsz: 416 }]
        },
        search: ''
      });

      assert.equal(res.detections.length, 1);
      assert.equal(claheCalls, 1);
      assert.equal(ocrCalls, 1);
      assert.equal(drawCalls.includes(5), true, 'extractOriginalRgba must run when >= 1 detection');
      assert.equal(Number.isFinite(res.decode_ms), true);
      assert.equal(Number.isFinite(res.cv_ms), true);
      assert.equal(Number.isFinite(res.ocr_ms), true);
      assert.ok(res.decode_ms >= 0);
      assert.ok(res.cv_ms >= 0);
      assert.ok(res.ocr_ms >= 0);
      assert.ok(res.postprocess_ms >= 0);
      assert.ok(res.total_ms >= 0);
    } finally {
      plateRoi.applyTileClaheLuminance = origClahe;
      diskClassifier.classifyDetections = origClassify;
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });

  it('telemetry_ui normalizes and formats decodeMs, cvMs, ocrMs when > 0 and omits breakdown when 0/absent', () => {
    const withSub = telemetryUi.normalizeTimings({
      preprocess_ms: 12,
      inference_ms: 200,
      decode_ms: 5,
      cv_ms: 18,
      ocr_ms: 31,
      postprocess_ms: 54,
      total_ms: 266,
      model_variant: 'yolo11n_seg_416_fp32',
      simd_enabled: true
    });
    assert.equal(withSub.decodeMs, 5);
    assert.equal(withSub.cvMs, 18);
    assert.equal(withSub.ocrMs, 31);

    const textWithSub = telemetryUi.formatEngineText(withSub);
    assert.ok(textWithSub.includes('post 54ms (dec 5/cv 18/ocr 31)'));

    const withZero = telemetryUi.normalizeTimings({
      preprocess_ms: 12,
      inference_ms: 200,
      decode_ms: 0,
      cv_ms: 0,
      ocr_ms: 0,
      postprocess_ms: 0,
      total_ms: 212,
      model_variant: 'yolo11n_seg_416_fp32',
      simd_enabled: true
    });
    assert.equal(withZero.decodeMs, 0);
    assert.equal(withZero.cvMs, 0);
    assert.equal(withZero.ocrMs, 0);

    const textWithZero = telemetryUi.formatEngineText(withZero);
    assert.equal(textWithZero.includes('(dec '), false);

    const empty = telemetryUi.normalizeTimings(null);
    assert.equal('decodeMs' in empty, false);
    assert.equal(telemetryUi.formatEngineText(empty).includes('(dec '), false);
  });

  it('inference_router.analyzePlate preserves decode_ms, cv_ms, ocr_ms on edge-wasm responses', async () => {
    router.resetActiveMode();
    await router.detectRuntimeMode({ hostname: 'appassets.androidplatform.net' });
    const prevDocument = globalThis.document;
    const drawCalls = [];
    globalThis.document = makeFakeDocument(drawCalls);
    try {
      const mockOrt = makeMockOrt((MockTensor) => ({
        output0: new MockTensor('float32', new Float32Array(39 * 4), [1, 39, 4]),
        output1: new MockTensor('float32', new Float32Array(32 * 104 * 104), [1, 32, 104, 104])
      }));
      const fakeImg = { naturalWidth: 640, naturalHeight: 480, width: 640, height: 480 };
      const res = await router.analyzePlate(null, fakeImg, { ort: mockOrt, meta: META, search: '' });
      assert.equal(res.runtime_mode, 'edge-wasm');
      assert.equal(typeof res.decode_ms, 'number');
      assert.equal(res.cv_ms, 0);
      assert.equal(res.ocr_ms, 0);
    } finally {
      router.resetActiveMode();
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });
});
