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
const diskClassifier = require(path.join(ROOT, 'mvp_web/inference/disk_classifier.js'));

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeFakeDocument() {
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
            drawImage() {},
            getImageData(_x, _y, w, h) {
              return { data: new Uint8ClampedArray(w * h * 4) };
            }
          };
        }
      };
    }
  };
}

function makeOneDetMockOrt(events) {
  const origW = 640;
  const origH = 480;
  const imgsz = 416;
  const protoW = 104;
  const protoH = 104;
  const lb = decoder.computeLetterbox(origW, origH, imgsz);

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
            events.push('session.run');
            const out0 = new Float32Array(39 * 1);
            const out1 = new Float32Array(32 * protoH * protoW);
            const cxIn = 320 * lb.scale + lb.padLeft;
            const cyIn = 240 * lb.scale + lb.padTop;
            const rIn = 20 * lb.scale;
            out0[0] = cxIn;
            out0[1] = cyIn;
            out0[2] = rIn * 2.2;
            out0[3] = rIn * 2.2;
            out0[4] = 0.95;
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
          }
        };
      }
    }
  };
}

describe('Quick 261216-x5t: Paint yield before inference & onStage macrotask yield', () => {
  it('Test 1: mvp_web/app.js defines yieldForPaint() with bench bypass, rAF+setTimeout(0), setTimeout(16) fallback, and awaits it in loadUpload()', () => {
    const app = read('mvp_web/app.js');

    assert.match(
      app,
      /function\s+yieldForPaint\s*\(\)\s*\{[\s\S]*?if\s*\(isBenchMode\(\)\)\s*return\s+Promise\.resolve\(\);[\s\S]*?typeof\s+requestAnimationFrame\s*===\s*'function'[\s\S]*?requestAnimationFrame\(\(\)\s*=>\s*setTimeout\(resolve,\s*0\)\)[\s\S]*?setTimeout\(resolve,\s*16\)/,
      'yieldForPaint() must handle isBenchMode(), rAF -> setTimeout(0), and setTimeout(16) fallback'
    );

    assert.match(
      app,
      /showInferenceLoading\('Cargando modelo IA\.\.\.'\);\s*if\s*\(!isBenchMode\(\)\)\s*await\s+yieldForPaint\(\);\s*try\s*\{[\s\S]*?router\.analyzePlate\(/,
      'loadUpload() must await yieldForPaint() right after showInferenceLoading() before router.analyzePlate()'
    );
  });

  it('Test 2: edge_detector.runEdgeInference yields setTimeout(r, 0) after onStage before session.run and classifyDetections', async () => {
    const events = [];
    const timeoutDelays = [];
    const origSetTimeout = globalThis.setTimeout;
    const origClassify = diskClassifier.classifyDetections;
    const prevDocument = globalThis.document;

    globalThis.document = makeFakeDocument();
    globalThis.setTimeout = (fn, delay, ...args) => {
      events.push(`setTimeout:${delay}`);
      timeoutDelays.push(delay);
      return origSetTimeout(fn, delay, ...args);
    };
    diskClassifier.classifyDetections = async () => {
      events.push('classifyDetections');
    };

    try {
      const mockOrt = makeOneDetMockOrt(events);
      const fakeImg = { naturalWidth: 640, naturalHeight: 480, width: 640, height: 480 };
      const res = await edgeDetector.runEdgeInference(fakeImg, {
        ort: mockOrt,
        meta: {
          locked_variant: 'test_x5t_onstage',
          variants: [{ id: 'test_x5t_onstage', filename: 'yolo11n_seg_416_fp32.onnx', imgsz: 416 }]
        },
        search: '',
        onStage(msg) {
          events.push(`stage:${msg}`);
        }
      });

      assert.equal(res.detections.length, 1);
      assert.deepEqual(timeoutDelays, [0, 0]);

      const idxInfStage = events.indexOf('stage:Detectando discos y halos...');
      const idxInfYield = events.indexOf('setTimeout:0', idxInfStage);
      const idxSessionRun = events.indexOf('session.run');
      assert.ok(idxInfStage !== -1, 'Detectando discos y halos... stage missing');
      assert.ok(idxInfYield > idxInfStage && idxSessionRun > idxInfYield,
        `Expected stage -> setTimeout:0 -> session.run, got ${JSON.stringify(events)}`);

      const idxOcrStage = events.indexOf('stage:Leyendo códigos de antibióticos...');
      const idxOcrYield = events.indexOf('setTimeout:0', idxOcrStage);
      const idxClassify = events.indexOf('classifyDetections');
      assert.ok(idxOcrStage !== -1, 'Leyendo códigos de antibióticos... stage missing');
      assert.ok(idxOcrYield > idxOcrStage && idxClassify > idxOcrYield,
        `Expected OCR stage -> setTimeout:0 -> classifyDetections, got ${JSON.stringify(events)}`);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      diskClassifier.classifyDetections = origClassify;
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });

  it('Test 3: edge_detector.runEdgeInference schedules 0 setTimeout calls when onStage is omitted (?bench=10)', async () => {
    const events = [];
    const timeoutCalls = [];
    const origSetTimeout = globalThis.setTimeout;
    const origClassify = diskClassifier.classifyDetections;
    const prevDocument = globalThis.document;

    globalThis.document = makeFakeDocument();
    globalThis.setTimeout = (fn, delay, ...args) => {
      timeoutCalls.push(delay);
      return origSetTimeout(fn, delay, ...args);
    };
    diskClassifier.classifyDetections = async () => {
      events.push('classifyDetections');
    };

    try {
      const mockOrt = makeOneDetMockOrt(events);
      const fakeImg = { naturalWidth: 640, naturalHeight: 480, width: 640, height: 480 };
      const res = await edgeDetector.runEdgeInference(fakeImg, {
        ort: mockOrt,
        meta: {
          locked_variant: 'test_x5t_bench',
          variants: [{ id: 'test_x5t_bench', filename: 'yolo11n_seg_416_fp32.onnx', imgsz: 416 }]
        },
        search: '?bench=10'
      });

      assert.equal(res.detections.length, 1);
      assert.equal(timeoutCalls.length, 0, `Expected 0 setTimeout calls in bench mode, got ${JSON.stringify(timeoutCalls)}`);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      diskClassifier.classifyDetections = origClassify;
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });

  it('Test 4: sw.js bumped to v1.14, Android assets synced, and models/ppocr_rec.onnx preserved', () => {
    const webSw = read('mvp_web/sw.js');
    const androidSw = read('android/app/src/main/assets/mvp_web/sw.js');
    assert.ok(webSw.includes("deephalo-adlms-v1.14-network-first"), 'mvp_web/sw.js missing v1.14');
    assert.ok(androidSw.includes("deephalo-adlms-v1.14-network-first"), 'Android sw.js missing v1.14');

    assert.equal(
      read('android/app/src/main/assets/mvp_web/app.js'),
      read('mvp_web/app.js'),
      'Android app.js out of sync with mvp_web/app.js'
    );
    assert.equal(
      read('android/app/src/main/assets/mvp_web/inference/edge_detector.js'),
      read('mvp_web/inference/edge_detector.js'),
      'Android edge_detector.js out of sync with mvp_web/inference/edge_detector.js'
    );

    const ppocrPath = path.join(ROOT, 'android/app/src/main/assets/mvp_web/models/ppocr_rec.onnx');
    assert.equal(fs.existsSync(ppocrPath), true, 'android/app/src/main/assets/mvp_web/models/ppocr_rec.onnx must exist');
    assert.ok(fs.statSync(ppocrPath).size > 0, 'ppocr_rec.onnx must be non-empty');
  });
});
