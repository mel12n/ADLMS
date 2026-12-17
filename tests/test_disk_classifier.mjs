import test from 'node:test';
import assert from 'node:assert/strict';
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

function loadBreakpointsBundle() {
  const bpCode = fs.readFileSync(path.join(ROOT, 'mvp_web/breakpoints_data.js'), 'utf-8');
  const sandbox = { window: {} };
  vm.runInNewContext(bpCode, sandbox);
  return sandbox.window.ADLMS_BREAKPOINTS;
}

test('DISK-CLS-01: ppocr_rec.onnx is pruned (< 9.0 MB), disk_cls.onnx removed, precached in sw.js, and ordered in index.html', () => {
  const dstOnnx = path.join(ROOT, 'mvp_web/models/ppocr_rec.onnx');
  const oldOnnx = path.join(ROOT, 'mvp_web/models/disk_cls.onnx');
  assert.equal(fs.existsSync(dstOnnx), true, 'Missing mvp_web/models/ppocr_rec.onnx');
  assert.equal(fs.existsSync(oldOnnx), false, 'Obsolete mvp_web/models/disk_cls.onnx must be removed');
  const sizeBytes = fs.statSync(dstOnnx).size;
  assert.ok(sizeBytes < 9.0 * 1024 * 1024, `Expected pruned ppocr_rec.onnx < 9.0 MB, got ${sizeBytes} bytes`);

  const swText = fs.readFileSync(path.join(ROOT, 'mvp_web/sw.js'), 'utf-8');
  assert.match(swText, /['"]\.\/models\/ppocr_rec\.onnx['"]/);
  assert.match(swText, /['"]\.\/inference\/disk_classifier\.js['"]/);

  const htmlText = fs.readFileSync(path.join(ROOT, 'mvp_web/index.html'), 'utf-8');
  const bpIdx = htmlText.indexOf('breakpoints_data.js');
  const clsIdx = htmlText.indexOf('inference/disk_classifier.js');
  const edgeIdx = htmlText.indexOf('inference/edge_detector.js');
  assert.ok(bpIdx !== -1, 'index.html must load breakpoints_data.js');
  assert.ok(clsIdx !== -1, 'index.html must load inference/disk_classifier.js');
  assert.ok(edgeIdx !== -1, 'index.html must load inference/edge_detector.js');
  assert.ok(bpIdx < clsIdx && clsIdx < edgeIdx, 'breakpoints_data.js < disk_classifier.js < edge_detector.js');
});

test('DISK-CLS-02: NUM_CLASSES=37, ALNUM_INDEX_MAP has contiguous 1..36 indices (A-Z, 0-9), and rotation angle arrays match', () => {
  assert.equal(diskClassifier.NUM_CLASSES, 37);
  assert.equal(diskClassifier.SPACE_INDEX, -1);
  assert.deepEqual(diskClassifier.COARSE_ANGLES, [0, 90, 180, 270]);
  assert.deepEqual(diskClassifier.FINE_ANGLES, [30, 60, 120, 150, 210, 240, 300, 330]);
  assert.deepEqual(diskClassifier.ROTATION_ANGLES, [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]);

  const entries = Object.entries(diskClassifier.ALNUM_INDEX_MAP);
  assert.equal(entries.length, 36);
  const expectedChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (let i = 0; i < expectedChars.length; i++) {
    assert.equal(diskClassifier.ALNUM_INDEX_MAP[i + 1], expectedChars[i], `Expected index ${i + 1} -> ${expectedChars[i]}`);
  }
});

test('DISK-CLS-03: cropRotatedDiskPatchesToNchw produces 12*3*48*96 Float32Array in [-1, 1] with clamping and null guards', () => {
  assert.deepEqual(diskClassifier.ROTATION_ANGLES, [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]);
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

  const nchw = diskClassifier.cropRotatedDiskPatchesToNchw(rgba, W, H, 100, 100, 30);
  assert.ok(nchw instanceof Float32Array);
  assert.equal(nchw.length, 12 * 3 * 48 * 96);

  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < nchw.length; i++) {
    if (nchw[i] < minV) minV = nchw[i];
    if (nchw[i] > maxV) maxV = nchw[i];
  }
  assert.ok(minV >= -1.0001 && maxV <= 1.0001, `Expected values in [-1, 1], got [${minV}, ${maxV}]`);

  // Center pixel of angle 0 (B=64, G=128, R=255 -> BGR normalized to [-1, 1])
  const plane = 48 * 96;
  const centerIdx = 24 * 96 + 48;
  assert.ok(Math.abs(nchw[centerIdx] - (64 / 127.5 - 1)) < 0.03);
  assert.ok(Math.abs(nchw[plane + centerIdx] - (128 / 127.5 - 1)) < 0.03);
  assert.ok(nchw[2 * plane + centerIdx] > 0.95);

  // Edge clamping should not throw and should return valid tensor
  const edgeCrop = diskClassifier.cropRotatedDiskPatchesToNchw(rgba, W, H, 10, 10, 30);
  assert.ok(edgeCrop instanceof Float32Array);
  assert.equal(edgeCrop.length, 12 * 3 * 48 * 96);

  // Degenerate crop (< 8px) or invalid inputs return null
  assert.equal(diskClassifier.cropRotatedDiskPatchesToNchw(rgba, W, H, 100, 100, 4), null);
  assert.equal(diskClassifier.cropRotatedDiskPatchesToNchw(null, W, H, 100, 100, 30), null);
});

test('DISK-CLS-04: ctcGreedyDecodeBatch collapses duplicates, skips blank 0, maps ALNUM_INDEX_MAP, and averages confidence', () => {
  const numClasses = diskClassifier.NUM_CLASSES;
  const timeSteps = 8;
  const batchSize = 2;
  const data = new Float32Array(batchSize * timeSteps * numClasses);

  const charToIdx = {};
  for (const [k, v] of Object.entries(diskClassifier.ALNUM_INDEX_MAP)) {
    charToIdx[v] = Number(k);
  }

  // Batch 0: I, I, blank, P, M, M, 1, 0 -> "IPM10"
  const seq0 = [
    [charToIdx['I'], 0.90],
    [charToIdx['I'], 0.80],
    [0, 0.99],
    [charToIdx['P'], 0.95],
    [charToIdx['M'], 0.85],
    [charToIdx['M'], 0.75],
    [charToIdx['1'], 0.90],
    [charToIdx['0'], 0.90]
  ];
  for (let t = 0; t < timeSteps; t++) {
    const [idx, prob] = seq0[t];
    data[t * numClasses + idx] = prob;
  }

  // Batch 1: all blanks -> ""
  for (let t = 0; t < timeSteps; t++) {
    data[timeSteps * numClasses + t * numClasses + 0] = 0.99;
  }

  const decoded = diskClassifier.ctcGreedyDecodeBatch(data, batchSize, timeSteps, numClasses);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].text, 'IPM10');
  // Emitted characters: I(0.90), P(0.95), M(0.85), 1(0.90), 0(0.90) -> mean 0.90
  assert.ok(Math.abs(decoded[0].confidence - 0.90) < 1e-4, `Expected 0.90, got ${decoded[0].confidence}`);
  assert.equal(decoded[1].text, '');
  assert.equal(decoded[1].confidence, 0);
});

test('DISK-CLS-05: matchWhonetCode strips potency, enforces 1-letter guard, and classifyDetections disposes all tensors', async () => {
  const bundle = loadBreakpointsBundle();

  const ipm = diskClassifier.matchWhonetCode('IPM10', 0.88, bundle);
  assert.equal(ipm.code, 'IPM');
  assert.equal(ipm.abx_code, 'IPM');
  assert.equal(ipm.cls_confidence, 0.88);

  const ctx = diskClassifier.matchWhonetCode('CTX30', 0.72, bundle);
  assert.equal(ctx.code, 'CTX');
  assert.equal(ctx.cls_confidence, 0.72);

  // Below threshold -> UNK
  const low = diskClassifier.matchWhonetCode('IPM10', 0.64, bundle);
  assert.equal(low.code, 'UNK');
  assert.equal(low.cls_confidence, 0);

  // 1-letter guard: conf < 0.85 -> UNK, conf >= 0.85 & isolated -> F, multi-token -> UNK
  assert.equal(diskClassifier.matchWhonetCode('F', 0.84, bundle).code, 'UNK');
  assert.equal(diskClassifier.matchWhonetCode('F XYZ', 0.95, bundle).code, 'UNK');
  assert.equal(diskClassifier.matchWhonetCode('F', 0.86, bundle).code, 'F');

  const charToIdx = {};
  for (const [k, v] of Object.entries(diskClassifier.ALNUM_INDEX_MAP)) {
    charToIdx[v] = Number(k);
  }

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

  let runCalls = 0;
  const mockOrt = {
    Tensor: MockTensor,
    InferenceSession: {
      async create() {
        return {
          inputNames: ['x'],
          outputNames: ['softmax_5.tmp_0'],
          async run(feeds) {
            runCalls += 1;
            const timeSteps = 6;
            const classes = diskClassifier.NUM_CLASSES;
            if (runCalls === 1) {
              // Pass 1: 2 disks * 4 coarse angles = 8
              assert.deepEqual(feeds.x.dims, [8, 3, 48, 96]);
              const batch = 8;
              const out = new Float32Array(batch * timeSteps * classes);
              // Disk 0, angle 1 (90 deg -> batch idx 1) emits "PTZ110" with 0.93 confidence
              const d0AngleOffset = 1 * timeSteps * classes;
              const tokens = ['P', 'T', 'Z', '1', '1', '0'];
              for (let t = 0; t < timeSteps; t++) {
                out[d0AngleOffset + t * classes + charToIdx[tokens[t]]] = 0.93;
              }
              // Disk 1 (batch indices 4..7) remains all zeros -> 'UNK'
              return { 'softmax_5.tmp_0': new MockTensor('float32', out, [batch, timeSteps, classes]) };
            }

            if (runCalls === 2) {
              // Pass 2a: 1 unresolved disk * 4 fine angles [30,120,210,300] = 4 -> remains 'UNK'
              assert.deepEqual(feeds.x.dims, [4, 3, 48, 96]);
              return { 'softmax_5.tmp_0': new MockTensor('float32', new Float32Array(4 * timeSteps * classes), [4, timeSteps, classes]) };
            }

            // Pass 2b: 1 unresolved disk * 4 remaining fine angles [60,150,240,330] = 4
            assert.equal(runCalls, 3);
            assert.deepEqual(feeds.x.dims, [4, 3, 48, 96]);
            const batch = 4;
            const out = new Float32Array(batch * timeSteps * classes);
            // Unresolved disk 1, fine angle 1 (150 deg -> batch idx 1) emits "CTX300" with 0.91 confidence
            const d1AngleOffset = 1 * timeSteps * classes;
            const tokens = ['C', 'T', 'X', '3', '0', '0'];
            for (let t = 0; t < timeSteps; t++) {
              out[d1AngleOffset + t * classes + charToIdx[tokens[t]]] = 0.91;
            }
            return { 'softmax_5.tmp_0': new MockTensor('float32', out, [batch, timeSteps, classes]) };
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
  await diskClassifier.classifyDetections(mockOrt, rgba, 120, 120, dets, { breakpoints: bundle });

  assert.equal(runCalls, 3);
  assert.equal(dets[0].code, 'PTZ');
  assert.equal(dets[0].abx_code, 'PTZ');
  assert.equal(dets[0].cls_confidence, 0.93);
  assert.equal(dets[1].code, 'CTX');
  assert.equal(dets[1].abx_code, 'CTX');
  assert.equal(dets[1].cls_confidence, 0.91);
  assert.equal(createdTensors.length, 6);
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
  await diskClassifier.classifyDetections(failingOrt, rgba, 120, 120, fallbackDets, { breakpoints: bundle });
  assert.equal(fallbackDets[0].code, 'UNK');
  assert.equal(fallbackDets[0].abx_code, 'UNK');
  assert.equal(fallbackDets[0].cls_confidence, 0);
});

test('DISK-CLS-06: ADLMS_BREAKPOINTS.aliases and app.js baseCode resolve LNZ->LZD, IMP->IPM, PTZ->TZP', () => {
  const bundle = loadBreakpointsBundle();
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
