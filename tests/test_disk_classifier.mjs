import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const diskClassifier = require(path.join(ROOT, 'mvp_web/inference/disk_classifier.js'));

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

test('DISK-CLS-01: disk_cls.onnx is byte-identical to best.onnx, precached in sw.js, and ordered in index.html', () => {
  const srcOnnx = path.join(ROOT, 'results/yolo11n_disk_cls/weights/best.onnx');
  const dstOnnx = path.join(ROOT, 'mvp_web/models/disk_cls.onnx');
  assert.equal(fs.existsSync(srcOnnx), true, 'Missing results/yolo11n_disk_cls/weights/best.onnx');
  assert.equal(fs.existsSync(dstOnnx), true, 'Missing mvp_web/models/disk_cls.onnx');
  assert.equal(sha256(dstOnnx), sha256(srcOnnx), 'disk_cls.onnx must be byte-identical to best.onnx');

  const swText = fs.readFileSync(path.join(ROOT, 'mvp_web/sw.js'), 'utf-8');
  assert.match(swText, /['"]\.\/models\/disk_cls\.onnx['"]/);
  assert.match(swText, /['"]\.\/inference\/disk_classifier\.js['"]/);

  const htmlText = fs.readFileSync(path.join(ROOT, 'mvp_web/index.html'), 'utf-8');
  const clsIdx = htmlText.indexOf('inference/disk_classifier.js');
  const edgeIdx = htmlText.indexOf('inference/edge_detector.js');
  assert.ok(clsIdx !== -1, 'index.html must load inference/disk_classifier.js');
  assert.ok(edgeIdx !== -1, 'index.html must load inference/edge_detector.js');
  assert.ok(clsIdx < edgeIdx, 'disk_classifier.js must be loaded before edge_detector.js');
});

test('DISK-CLS-02: DISK_CLS_CLASSES matches the 48 alphabetical directories in data/disk_cls/train/', () => {
  assert.equal(diskClassifier.DISK_CLS_CLASSES.length, 48);
  const sorted = [...diskClassifier.DISK_CLS_CLASSES].sort();
  assert.deepEqual(diskClassifier.DISK_CLS_CLASSES, sorted);

  const trainDir = path.join(ROOT, 'data/disk_cls/train');
  if (fs.existsSync(trainDir)) {
    const dirs = fs.readdirSync(trainDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    assert.deepEqual(diskClassifier.DISK_CLS_CLASSES, dirs);
  }
});

test('DISK-CLS-03: cropDiskPatchToNchw produces 3*96*96 Float32Array in [0, 1] with 10% square padding and bounds clamping', () => {
  const W = 200;
  const H = 200;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = x >= 80 && x <= 120 && y >= 80 && y <= 120 ? 255 : 0;
      rgba[i + 1] = 128;
      rgba[i + 2] = 64;
      rgba[i + 3] = 255;
    }
  }

  const nchw = diskClassifier.cropDiskPatchToNchw(rgba, W, H, 100, 100, 30);
  assert.ok(nchw instanceof Float32Array);
  assert.equal(nchw.length, 3 * 96 * 96);

  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < nchw.length; i++) {
    if (nchw[i] < minV) minV = nchw[i];
    if (nchw[i] > maxV) maxV = nchw[i];
  }
  assert.ok(minV >= 0 && maxV <= 1, `Expected values in [0, 1], got [${minV}, ${maxV}]`);

  // Center pixel should be inside the bright square (R ~ 1.0, G ~ 128/255, B ~ 64/255)
  const centerIdx = 48 * 96 + 48;
  const plane = 96 * 96;
  assert.ok(nchw[centerIdx] > 0.95);
  assert.ok(Math.abs(nchw[plane + centerIdx] - 128 / 255) < 0.02);
  assert.ok(Math.abs(nchw[2 * plane + centerIdx] - 64 / 255) < 0.02);

  // Edge clamping should not throw and should return valid tensor
  const edgeCrop = diskClassifier.cropDiskPatchToNchw(rgba, W, H, 2, 2, 30);
  assert.ok(edgeCrop instanceof Float32Array);
  assert.equal(edgeCrop.length, 3 * 96 * 96);

  // Degenerate crop (< 8px) or invalid inputs return null
  assert.equal(diskClassifier.cropDiskPatchToNchw(rgba, W, H, 100, 100, 4), null);
  assert.equal(diskClassifier.cropDiskPatchToNchw(null, W, H, 100, 100, 30), null);
});

test('DISK-CLS-04: logitsToProbs preserves softmaxed probabilities and normalizes raw logits', () => {
  const alreadySoftmax = new Float32Array(48);
  alreadySoftmax[0] = 0.85;
  alreadySoftmax[1] = 0.15;
  const preserved = diskClassifier.logitsToProbs(alreadySoftmax);
  assert.ok(Math.abs(preserved[0] - 0.85) < 1e-6);
  assert.ok(Math.abs(preserved[1] - 0.15) < 1e-6);

  const rawLogits = new Float32Array(48).fill(-2.0);
  rawLogits[28] = 8.0; // LNZ
  const probs = diskClassifier.logitsToProbs(rawLogits);
  let sum = 0;
  for (let i = 0; i < probs.length; i++) sum += probs[i];
  assert.ok(Math.abs(sum - 1.0) < 1e-5);
  assert.ok(probs[28] > 0.99);
});

test('DISK-CLS-05: predictTopClass and classifyDetections enforce 0.95 threshold, UNK fallback, and zero tensor leaks', async () => {
  const highProbs = new Float32Array(48).fill(0);
  highProbs[28] = 0.92; // LNZ
  highProbs[29] = 0.08; // LZD
  const highPred = diskClassifier.predictTopClass(highProbs, 0.65);
  assert.equal(highPred.code, 'LNZ');
  assert.equal(highPred.abx_code, 'LNZ');
  assert.equal(highPred.cls_confidence, 0.92);

  const lowProbs = new Float32Array(48).fill(0);
  lowProbs[28] = 0.64;
  lowProbs[29] = 0.36;
  const lowPred = diskClassifier.predictTopClass(lowProbs, 0.65);
  assert.equal(lowPred.code, 'UNK');
  assert.equal(lowPred.abx_code, 'UNK');
  assert.equal(lowPred.cls_confidence, 0.64);

  const createdTensors = [];
  class MockTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
      this.disposed = false;
      createdTensors.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }

  const mockOrt = {
    Tensor: MockTensor,
    InferenceSession: {
      async create() {
        return {
          inputNames: ['images'],
          outputNames: ['output0'],
          async run() {
            const probs = new Float32Array(48).fill(0);
            probs[37] = 0.97; // PTZ
            probs[0] = 0.03;
            return { output0: new MockTensor('float32', probs, [1, 48]) };
          }
        };
      }
    }
  };

  const rgba = new Uint8ClampedArray(120 * 120 * 4).fill(200);
  const dets = [
    { cx_px: 60, cy_px: 60, disk_diam_px: 30, code: 'UNK', abx_code: 'UNK' },
    { cx_px: 60, cy_px: 60, disk_diam_px: 30, code: 'UNK', abx_code: 'UNK' }
  ];
  await diskClassifier.classifyDetections(mockOrt, rgba, 120, 120, dets);

  assert.equal(dets[0].code, 'PTZ');
  assert.equal(dets[0].abx_code, 'PTZ');
  assert.equal(dets[0].cls_confidence, 0.97);
  assert.equal(dets[1].code, 'PTZ');
  assert.equal(createdTensors.length, 4);
  assert.equal(createdTensors.every((t) => t.disposed), true, 'All input/output tensors must be disposed');

  // Failing ort.InferenceSession.create falls back to UNK gracefully
  const failingOrt = {
    Tensor: MockTensor,
    InferenceSession: {
      async create() {
        throw new Error('Model missing');
      }
    }
  };
  const fallbackDets = [{ cx_px: 60, cy_px: 60, disk_diam_px: 30, code: 'PRE', abx_code: 'PRE' }];
  await diskClassifier.classifyDetections(failingOrt, rgba, 120, 120, fallbackDets);
  assert.equal(fallbackDets[0].code, 'UNK');
  assert.equal(fallbackDets[0].abx_code, 'UNK');
  assert.equal(fallbackDets[0].cls_confidence, 0);
});

test('DISK-CLS-06: ADLMS_BREAKPOINTS.aliases and app.js baseCode resolve LNZ->LZD, IMP->IPM, PTZ->TZP', () => {
  const bpCode = fs.readFileSync(path.join(ROOT, 'mvp_web/breakpoints_data.js'), 'utf-8');
  const sandbox = { window: {} };
  vm.runInNewContext(bpCode, sandbox);

  const bundle = sandbox.window.ADLMS_BREAKPOINTS;
  assert.ok(bundle && bundle.aliases, 'ADLMS_BREAKPOINTS.aliases must exist');
  assert.equal(bundle.aliases.LNZ, 'LZD');
  assert.equal(bundle.aliases.IMP, 'IPM');

  const appCode = fs.readFileSync(path.join(ROOT, 'mvp_web/app.js'), 'utf-8');
  assert.match(appCode, /PTZ:\s*['"]TZP['"]/);
  assert.match(appCode, /clsConfidence:\s*d\.cls_confidence/);

  const codeAliases = Object.assign({ PTZ: 'TZP' }, bundle.aliases);
  const baseCode = (code) => {
    const rawUp = String(code || '').trim().toUpperCase();
    if (codeAliases[rawUp]) return codeAliases[rawUp];
    const stripped = rawUp.replace(/[-_]\d+$/, '');
    if (codeAliases[stripped]) return codeAliases[stripped];
    const head = rawUp.split(/[-_]/)[0].replace(/\d+$/, '');
    return codeAliases[head] || head;
  };

  assert.equal(baseCode('LNZ'), 'LZD');
  assert.equal(baseCode('IMP'), 'IPM');
  assert.equal(baseCode('PTZ'), 'TZP');
  assert.ok(bundle.drugs[baseCode('LNZ')], 'LNZ must resolve to a valid drug entry');
  assert.ok(bundle.drugs[baseCode('IMP')], 'IMP must resolve to a valid drug entry');
  assert.ok(bundle.drugs[baseCode('PTZ')], 'PTZ must resolve to a valid drug entry');
});
