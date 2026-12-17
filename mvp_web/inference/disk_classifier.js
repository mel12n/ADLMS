/* ADLMS — Stage 2 Disk Classifier (Pruned 37-Class PP-OCRv3 ONNX 2-Pass Coarse-to-Fine CTC + WHONET/EUCAST Matcher)
 * Zero-build UMD/IIFE module: attaches window.ADLMS_DISK_CLASSIFIER in browsers and module.exports in Node.js.
 * Crops each detected disk (inner radius 0.85, upper strip), runs Pass 1 across all N disks with COARSE_ANGLES [0,90,180,270]
 * in a single [N*4, 3, 48, 96] session.run, then runs Pass 2 with FINE_ANGLES [30,60,120,150,210,240,300,330] in a single
 * [M*8, 3, 48, 96] session.run only for M unresolved 'UNK' disks, matches WHONET/EUCAST codes, and falls back safely to 'UNK'.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.ADLMS_DISK_CLASSIFIER = factory(root);
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var DEFAULT_MODEL_URL = './models/ppocr_rec.onnx';
  var CLOSED_MODEL_URL = './models/closed_disk_cls.onnx';
  var CLOSED_INPUT_SIZE = 64;
  var CLOSED_CONFIDENCE_THRESHOLD = 0.65;
  var CLOSED_CLASSES = ['AK','AM','AMC','AMP','ATM','CAZ','CIP','CN','CRO','CTX','CXM','DA','E','ETP','F','FD','FEP','FOX','GM','INNER','IPM','LEV','LZD','MEM','MH','MUP','MXF','NOR','P','PRL','QD','RD','S','SAM','SXT','TE','TEC','TGC','TOB','TPZ','TZP','VA'];
  var INPUT_HEIGHT = 48;
  var INPUT_WIDTH = 96;
  var INNER_RADIUS_RATIO = 0.85;
  var STRIP_V_START = -0.90;
  var STRIP_V_END = 0.10;
  var COARSE_ANGLES = [0, 90, 180, 270];
  var FINE_ANGLES = [30, 60, 120, 150, 210, 240, 300, 330];
  var FINE_ANGLES_A = [30, 120, 210, 300];
  var FINE_ANGLES_B = [60, 150, 240, 330];
  var ROTATION_ANGLES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  var CONFIDENCE_THRESHOLD = 0.65;
  var SINGLE_LETTER_MIN_CONF = 0.85;
  var MIN_CROP_SIDE_PX = 8;
  var NUM_CLASSES = 37;
  var SPACE_INDEX = -1;

  // Contiguous 1-based CTC indices matching pruned mvp_web/models/ppocr_rec.onnx (0 = CTC blank)
  var ALNUM_INDEX_MAP = {
    1: 'A',
    2: 'B',
    3: 'C',
    4: 'D',
    5: 'E',
    6: 'F',
    7: 'G',
    8: 'H',
    9: 'I',
    10: 'J',
    11: 'K',
    12: 'L',
    13: 'M',
    14: 'N',
    15: 'O',
    16: 'P',
    17: 'Q',
    18: 'R',
    19: 'S',
    20: 'T',
    21: 'U',
    22: 'V',
    23: 'W',
    24: 'X',
    25: 'Y',
    26: 'Z',
    27: '0',
    28: '1',
    29: '2',
    30: '3',
    31: '4',
    32: '5',
    33: '6',
    34: '7',
    35: '8',
    36: '9'
  };

  var _sessionByOrt = typeof WeakMap === 'function' ? new WeakMap() : null;
  var _fallbackSessionCache = Object.create(null);
  var _cachedNodeBreakpoints = null;

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  /**
   * Crop inner disk patch (radius * 0.80), rotate by each angle in anglesDeg,
   * bilinearly resize to 48x96, normalize BGR to [-1, 1] via (px / 255 - 0.5) / 0.5,
   * and return Float32Array of length N * 3 * 48 * 96 (or null if invalid / < 8 px).
   */
  function cropRotatedDiskPatchesToNchw(rgba, imgW, imgH, cxPx, cyPx, diamPx, anglesDeg) {
    if (
      !rgba ||
      !Number.isFinite(imgW) || imgW <= 0 ||
      !Number.isFinite(imgH) || imgH <= 0 ||
      !Number.isFinite(cxPx) ||
      !Number.isFinite(cyPx) ||
      !Number.isFinite(diamPx) || diamPx <= 0
    ) {
      return null;
    }

    var halfSide = diamPx * 0.5 * INNER_RADIUS_RATIO;
    var x1 = Math.max(0, Math.floor(cxPx - halfSide));
    var y1 = Math.max(0, Math.floor(cyPx - halfSide));
    var x2 = Math.min(imgW, Math.ceil(cxPx + halfSide));
    var y2 = Math.min(imgH, Math.ceil(cyPx + halfSide));

    if ((x2 - x1) < MIN_CROP_SIDE_PX || (y2 - y1) < MIN_CROP_SIDE_PX) {
      return null;
    }

    var angles = Array.isArray(anglesDeg) && anglesDeg.length > 0 ? anglesDeg : ROTATION_ANGLES;
    var batchSize = angles.length;
    var planeSize = INPUT_HEIGHT * INPUT_WIDTH;
    var sampleSize = 3 * planeSize;
    var nchw = new Float32Array(batchSize * sampleSize);

    var maxX = imgW - 1;
    var maxY = imgH - 1;
    var patchSpanX = 2.0 * halfSide;
    var patchStartY = STRIP_V_START * halfSide;
    var patchSpanY = (STRIP_V_END - STRIP_V_START) * halfSide;
    var invW = 1.0 / INPUT_WIDTH;
    var invH = 1.0 / INPUT_HEIGHT;
    var inv1275 = 1.0 / 127.5;

    for (var b = 0; b < batchSize; b++) {
      var rad = (angles[b] * Math.PI) / 180.0;
      var cosA = Math.cos(rad);
      var sinA = Math.sin(rad);
      var batchOffset = b * sampleSize;

      for (var dy = 0; dy < INPUT_HEIGHT; dy++) {
        var v = patchStartY + (dy + 0.5) * invH * patchSpanY;
        var rowOutOffset = batchOffset + dy * INPUT_WIDTH;

        for (var dx = 0; dx < INPUT_WIDTH; dx++) {
          var u = ((dx + 0.5) * invW - 0.5) * patchSpanX;

          var sx = cxPx + u * cosA - v * sinA;
          var sy = cyPx + u * sinA + v * cosA;
          if (sx < 0) sx = 0;
          else if (sx > maxX) sx = maxX;
          if (sy < 0) sy = 0;
          else if (sy > maxY) sy = maxY;

          var x0 = Math.floor(sx);
          var y0 = Math.floor(sy);
          var x1p = x0 + 1 <= maxX ? x0 + 1 : maxX;
          var y1p = y0 + 1 <= maxY ? y0 + 1 : maxY;
          var fx = sx - x0;
          var fy = sy - y0;
          var wx0 = 1.0 - fx;
          var wy0 = 1.0 - fy;

          var w00 = wx0 * wy0;
          var w10 = fx * wy0;
          var w01 = wx0 * fy;
          var w11 = fx * fy;

          var row0 = y0 * imgW;
          var row1 = y1p * imgW;
          var i00 = (row0 + x0) * 4;
          var i10 = (row0 + x1p) * 4;
          var i01 = (row1 + x0) * 4;
          var i11 = (row1 + x1p) * 4;

          var r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
          var g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
          var bl = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

          var outIdx = rowOutOffset + dx;
          nchw[outIdx] = bl * inv1275 - 1.0;
          nchw[planeSize + outIdx] = g * inv1275 - 1.0;
          nchw[2 * planeSize + outIdx] = r * inv1275 - 1.0;
        }
      }
    }

    return nchw;
  }

  /**
   * CTC greedy decode for a batch tensor of shape [batchSize, timeSteps, numClasses].
   * Skips blank (0) and consecutive duplicate indices, maps ALNUM_INDEX_MAP (1..36),
   * and returns [{ text, confidence }, ...].
   */
  function ctcGreedyDecodeBatch(data, batchSize, timeSteps, numClasses) {
    var classes = numClasses || NUM_CLASSES;
    var results = [];
    if (!data || batchSize <= 0 || timeSteps <= 0 || classes <= 0) {
      return results;
    }

    var strideBatch = timeSteps * classes;
    for (var b = 0; b < batchSize; b++) {
      var batchBase = b * strideBatch;
      var prevIdx = -1;
      var text = '';
      var probSum = 0;
      var probCount = 0;

      for (var t = 0; t < timeSteps; t++) {
        var tBase = batchBase + t * classes;
        var bestIdx = 0;
        var bestProb = -Infinity;

        for (var c = 0; c < classes; c++) {
          var p = data[tBase + c];
          if (p > bestProb) {
            bestProb = p;
            bestIdx = c;
          }
        }

        if (bestIdx !== 0 && bestIdx !== prevIdx) {
          if (SPACE_INDEX >= 0 && bestIdx === SPACE_INDEX) {
            text += ' ';
          } else if (ALNUM_INDEX_MAP[bestIdx]) {
            text += ALNUM_INDEX_MAP[bestIdx];
            if (Number.isFinite(bestProb)) {
              probSum += bestProb;
              probCount += 1;
            }
          }
        }
        prevIdx = bestIdx;
      }

      results.push({
        text: text.trim(),
        confidence: probCount > 0 ? round4(probSum / probCount) : 0
      });
    }

    return results;
  }

  function resolveBreakpointsBundle(opts) {
    if (opts && opts.breakpoints && opts.breakpoints.drugs) {
      return opts.breakpoints;
    }
    if (root && root.ADLMS_BREAKPOINTS && root.ADLMS_BREAKPOINTS.drugs) {
      return root.ADLMS_BREAKPOINTS;
    }
    if (typeof globalThis !== 'undefined' && globalThis.ADLMS_BREAKPOINTS && globalThis.ADLMS_BREAKPOINTS.drugs) {
      return globalThis.ADLMS_BREAKPOINTS;
    }
    if (_cachedNodeBreakpoints) {
      return _cachedNodeBreakpoints;
    }
    if (typeof require === 'function' && typeof __dirname === 'string') {
      try {
        var fs = require('fs');
        var path = require('path');
        var vm = require('vm');
        var bpPath = path.resolve(__dirname, '../breakpoints_data.js');
        if (fs.existsSync(bpPath)) {
          var code = fs.readFileSync(bpPath, 'utf-8');
          var sandbox = { window: {} };
          vm.runInNewContext(code, sandbox);
          if (sandbox.window && sandbox.window.ADLMS_BREAKPOINTS) {
            _cachedNodeBreakpoints = sandbox.window.ADLMS_BREAKPOINTS;
            return _cachedNodeBreakpoints;
          }
        }
      } catch (_err) {
        // Ignore Node lazy-load failure; caller will handle null bundle
      }
    }
    return null;
  }

  function isKnownWhonetCode(candidate, drugs, aliases) {
    if (!candidate) return false;
    if (candidate === 'PTZ') return true;
    if (drugs && Object.prototype.hasOwnProperty.call(drugs, candidate)) return true;
    if (aliases && Object.prototype.hasOwnProperty.call(aliases, candidate)) return true;
    return false;
  }

  /**
   * Match decoded OCR text against WHONET/EUCAST dictionary (ADLMS_BREAKPOINTS.drugs + aliases + PTZ).
   * Strips trailing potency digits (e.g., IPM10 -> IPM, CTX30 -> CTX), enforces 1-letter guard
   * (isolated single token AND confidence >= 0.85), and falls back to 'UNK' below threshold.
   */
  function matchWhonetCode(text, confidence, breakpointsBundle, opts) {
    var o = opts || {};
    var threshold = typeof o.threshold === 'number' && Number.isFinite(o.threshold)
      ? o.threshold
      : CONFIDENCE_THRESHOLD;
    var singleMinConf = typeof o.singleLetterMinConf === 'number' && Number.isFinite(o.singleLetterMinConf)
      ? o.singleLetterMinConf
      : SINGLE_LETTER_MIN_CONF;

    if (!Number.isFinite(confidence) || confidence < threshold) {
      return { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
    }

    var bundle = breakpointsBundle || resolveBreakpointsBundle(o);
    var drugs = bundle && bundle.drugs ? bundle.drugs : null;
    var aliases = bundle && bundle.aliases ? bundle.aliases : null;
    if (!drugs && !aliases) {
      return { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
    }

    var rawUp = String(text || '').toUpperCase();
    var tokens = rawUp.match(/[A-Z0-9]+/g) || [];
    if (tokens.length === 0) {
      return { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
    }

    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      var stripped = tok.replace(/\d+$/, '');
      if (!stripped) continue;

      if (!isKnownWhonetCode(stripped, drugs, aliases)) {
        continue;
      }

      if (stripped.length === 1) {
        if (tokens.length !== 1 || confidence < singleMinConf) {
          continue;
        }
      }

      return {
        code: stripped,
        abx_code: stripped,
        cls_confidence: round4(confidence)
      };
    }

    return { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
  }

  async function getOrCreateClassifierSession(ortObj, modelUrl) {
    if (!ortObj || !ortObj.InferenceSession || typeof ortObj.InferenceSession.create !== 'function') {
      return null;
    }
    var url = modelUrl || DEFAULT_MODEL_URL;

    var ortCache = null;
    if (_sessionByOrt) {
      ortCache = _sessionByOrt.get(ortObj);
      if (!ortCache) {
        ortCache = Object.create(null);
        _sessionByOrt.set(ortObj, ortCache);
      }
    } else {
      ortCache = _fallbackSessionCache;
    }

    if (ortCache[url]) {
      return ortCache[url];
    }
    if (root && root.ADLMS_NATIVE_ORT && typeof root.ADLMS_NATIVE_ORT.createNativeSession === 'function') {
      var nativeSess = root.ADLMS_NATIVE_ORT.createNativeSession(url);
      if (nativeSess) {
        ortCache[url] = nativeSess;
        return nativeSess;
      }
    }

    try {
      var devMem = (typeof navigator !== 'undefined' && typeof navigator.deviceMemory === 'number') ? navigator.deviceMemory : 0;
      var useMemArena = devMem >= 4;
      var session = await ortObj.InferenceSession.create(url, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
        enableCpuMemArena: useMemArena,
        enableMemPattern: useMemArena
      });
      ortCache[url] = session;
      return session;
    } catch (_err) {
      return null;
    }
  }

  function setUnknownFallback(det) {
    det.code = 'UNK';
    det.abx_code = 'UNK';
    det.cls_confidence = 0;
  }

  /**
   * Run a single cross-disk batched inference pass across `targetDets` using `passAngles`.
   * Crops each detection via `cropRotatedDiskPatchesToNchw`, concatenates all valid patches into
   * a single [validCount * passAngles.length, 3, INPUT_HEIGHT, INPUT_WIDTH] tensor, executes one
   * `session.run` call, decodes CTC outputs in chunks of `passAngles.length`, and disposes tensors.
   */
  async function runBatchedInferencePass(
    ortObj,
    session,
    inputName,
    outputName,
    rgba,
    imgW,
    imgH,
    targetDets,
    passAngles,
    bundle,
    opts
  ) {
    if (!Array.isArray(targetDets) || targetDets.length === 0) {
      return;
    }

    var angleCount = passAngles.length;
    var sampleSize = 3 * INPUT_HEIGHT * INPUT_WIDTH;
    var perDiskChunk = angleCount * sampleSize;
    var validDets = [];
    var validChunks = [];

    for (var i = 0; i < targetDets.length; i++) {
      var det = targetDets[i];
      var nchw = cropRotatedDiskPatchesToNchw(
        rgba,
        imgW,
        imgH,
        det.cx_px,
        det.cy_px,
        det.disk_diam_px,
        passAngles
      );
      if (!nchw) {
        setUnknownFallback(det);
        continue;
      }
      validDets.push(det);
      validChunks.push(nchw);
    }

    if (validDets.length === 0) {
      return;
    }

    var totalBatch = validDets.length * angleCount;
    var combined = new Float32Array(validDets.length * perDiskChunk);
    for (var v = 0; v < validChunks.length; v++) {
      combined.set(validChunks[v], v * perDiskChunk);
    }

    var inputTensor = null;
    var outputs = null;
    try {
      inputTensor = new ortObj.Tensor('float32', combined, [totalBatch, 3, INPUT_HEIGHT, INPUT_WIDTH]);
      var feeds = {};
      feeds[inputName] = inputTensor;
      outputs = await session.run(feeds);

      var outTensor = outputs && (outputs[outputName] || outputs[Object.keys(outputs)[0]]);
      if (!outTensor || !outTensor.data || outTensor.data.length < totalBatch * NUM_CLASSES) {
        for (var u = 0; u < validDets.length; u++) {
          setUnknownFallback(validDets[u]);
        }
        return;
      }

      var timeSteps = Math.floor(outTensor.data.length / (totalBatch * NUM_CLASSES));
      var decodedList = ctcGreedyDecodeBatch(outTensor.data, totalBatch, timeSteps, NUM_CLASSES);

      for (var d = 0; d < validDets.length; d++) {
        var bestMatch = { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
        var startIdx = d * angleCount;
        var endIdx = startIdx + angleCount;

        for (var a = startIdx; a < endIdx; a++) {
          var m = matchWhonetCode(decodedList[a].text, decodedList[a].confidence, bundle, opts);
          if (m.code !== 'UNK' && m.cls_confidence > bestMatch.cls_confidence) {
            bestMatch = m;
          }
        }

        validDets[d].code = bestMatch.code;
        validDets[d].abx_code = bestMatch.abx_code;
        validDets[d].cls_confidence = bestMatch.cls_confidence;
      }
    } catch (_err) {
      for (var e = 0; e < validDets.length; e++) {
        setUnknownFallback(validDets[e]);
      }
    } finally {
      if (inputTensor && typeof inputTensor.dispose === 'function') {
        inputTensor.dispose();
      }
      if (outputs) {
        var outKeys = Object.keys(outputs);
        for (var k = 0; k < outKeys.length; k++) {
          var t = outputs[outKeys[k]];
          if (t && typeof t.dispose === 'function') {
            t.dispose();
          }
        }
      }
    }
  }

  /**
   * Stage 2 pruned 37-class PP-OCRv3 classification over Stage 1 detections.
   * When `opts.angles` is provided, runs a single cross-disk batched pass with `opts.angles`.
   * Otherwise runs Pass 1 (COARSE_ANGLES) across all N detections ([N*4, 3, 48, 96]) followed by
   * Pass 2 (FINE_ANGLES) across only the M detections still marked 'UNK' ([M*8, 3, 48, 96]).
   * Mutates each detection's `code`, `abx_code`, and `cls_confidence` in place and returns `detections`.
   */
  function isClosedOcrMode(opts) {
    if (opts && opts.ocrMode === 'closed') return true;
    if (opts && opts.ocrMode === 'ppocr') return false;
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      if (/(?:^|[?&])ocr=ppocr(?:&|$)/i.test(window.location.search)) return false;
      if (/(?:^|[?&])ocr=closed(?:&|$)/i.test(window.location.search)) return true;
    }
    if (root && root.ADLMS_NATIVE_ORT && typeof root.ADLMS_NATIVE_ORT.isAvailable === 'function' && root.ADLMS_NATIVE_ORT.isAvailable()) {
      return true;
    }
    return false;
  }

  function cropClosedDisksToNchw(rgba, imgW, imgH, detections) {
    var size = CLOSED_INPUT_SIZE;
    var plane = size * size;
    var sampleSize = 3 * plane;
    var nchw = new Float32Array(detections.length * sampleSize);
    var maxX = imgW - 1;
    var maxY = imgH - 1;
    var inv1275 = 1.0 / 127.5;
    var invS = 1.0 / size;

    for (var d = 0; d < detections.length; d++) {
      var det = detections[d];
      var halfSide = Math.max(4, (det.disk_diam_px / 2.0) * 0.85);
      var span = 2.0 * halfSide;
      var startX = det.cx_px - halfSide;
      var startY = det.cy_px - halfSide;
      var batchOffset = d * sampleSize;

      for (var dy = 0; dy < size; dy++) {
        var sy = startY + (dy + 0.5) * invS * span;
        if (sy < 0) sy = 0; else if (sy > maxY) sy = maxY;
        var y0 = Math.floor(sy);
        var y1p = y0 + 1 <= maxY ? y0 + 1 : maxY;
        var fy = sy - y0;
        var wy0 = 1.0 - fy;
        var row0 = y0 * imgW;
        var row1 = y1p * imgW;
        var rowOut = batchOffset + dy * size;

        for (var dx = 0; dx < size; dx++) {
          var sx = startX + (dx + 0.5) * invS * span;
          if (sx < 0) sx = 0; else if (sx > maxX) sx = maxX;
          var x0 = Math.floor(sx);
          var x1p = x0 + 1 <= maxX ? x0 + 1 : maxX;
          var fx = sx - x0;
          var wx0 = 1.0 - fx;

          var w00 = wx0 * wy0, w10 = fx * wy0, w01 = wx0 * fy, w11 = fx * fy;
          var i00 = (row0 + x0) * 4, i10 = (row0 + x1p) * 4, i01 = (row1 + x0) * 4, i11 = (row1 + x1p) * 4;
          var r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
          var g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
          var b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

          var outIdx = rowOut + dx;
          nchw[outIdx] = r * inv1275 - 1.0;
          nchw[plane + outIdx] = g * inv1275 - 1.0;
          nchw[2 * plane + outIdx] = b * inv1275 - 1.0;
        }
      }
    }
    return nchw;
  }

  async function classifyDetectionsClosed(ortObj, rgba, imgW, imgH, detections) {
    var session = await getOrCreateClassifierSession(ortObj, CLOSED_MODEL_URL);
    if (!session || typeof session.run !== 'function') {
      for (var u = 0; u < detections.length; u++) setUnknownFallback(detections[u]);
      return detections;
    }
    var nchw = cropClosedDisksToNchw(rgba, imgW, imgH, detections);
    var inName = (session.inputNames && session.inputNames[0]) || 'input';
    var outName = (session.outputNames && session.outputNames[0]) || 'logits';
    var inputTensor = null;
    var outputs = null;
    try {
      inputTensor = new ortObj.Tensor('float32', nchw, [detections.length, 3, CLOSED_INPUT_SIZE, CLOSED_INPUT_SIZE]);
      var feeds = {};
      feeds[inName] = inputTensor;
      outputs = await session.run(feeds);
      var outT = outputs && (outputs[outName] || outputs[Object.keys(outputs)[0]]);
      var numCls = CLOSED_CLASSES.length;
      if (!outT || !outT.data || outT.data.length < detections.length * numCls) {
        for (var k = 0; k < detections.length; k++) setUnknownFallback(detections[k]);
        return detections;
      }
      for (var d = 0; d < detections.length; d++) {
        var base = d * numCls;
        var maxLogit = -Infinity;
        for (var c = 0; c < numCls; c++) {
          if (outT.data[base + c] > maxLogit) maxLogit = outT.data[base + c];
        }
        var sumExp = 0;
        var bestIdx = 0;
        var bestExp = -1;
        for (var c2 = 0; c2 < numCls; c2++) {
          var e = Math.exp(outT.data[base + c2] - maxLogit);
          sumExp += e;
          if (e > bestExp) { bestExp = e; bestIdx = c2; }
        }
        var conf = sumExp > 0 ? bestExp / sumExp : 0;
        var code = CLOSED_CLASSES[bestIdx] || 'UNK';
        if (conf >= CLOSED_CONFIDENCE_THRESHOLD && code !== 'INNER' && code !== 'UNK') {
          detections[d].code = code;
          detections[d].abx_code = code;
          detections[d].cls_confidence = conf;
        } else {
          setUnknownFallback(detections[d]);
        }
      }
    } catch (_err) {
      for (var eIdx = 0; eIdx < detections.length; eIdx++) setUnknownFallback(detections[eIdx]);
    } finally {
      if (inputTensor && typeof inputTensor.dispose === 'function') inputTensor.dispose();
      if (outputs) {
        var ks = Object.keys(outputs);
        for (var j = 0; j < ks.length; j++) {
          if (outputs[ks[j]] && typeof outputs[ks[j]].dispose === 'function') outputs[ks[j]].dispose();
        }
      }
    }
    return detections;
  }

  async function classifyDetections(ortObj, rgba, imgW, imgH, detections, opts) {
    if (!Array.isArray(detections) || detections.length === 0) {
      return detections || [];
    }

    var o = opts || {};
    if (isClosedOcrMode(o) && ortObj && typeof ortObj.Tensor === 'function' && rgba) {
      return classifyDetectionsClosed(ortObj, rgba, imgW, imgH, detections);
    }
    var modelUrl = o.modelUrl || DEFAULT_MODEL_URL;
    var hasCustomAngles = Array.isArray(o.angles) && o.angles.length > 0;
    var bundle = resolveBreakpointsBundle(o);

    if (!ortObj || typeof ortObj.Tensor !== 'function' || !rgba) {
      for (var u = 0; u < detections.length; u++) {
        setUnknownFallback(detections[u]);
      }
      return detections;
    }

    var session = await getOrCreateClassifierSession(ortObj, modelUrl);
    if (!session || typeof session.run !== 'function') {
      for (var s = 0; s < detections.length; s++) {
        setUnknownFallback(detections[s]);
      }
      return detections;
    }

    var inputName = (session.inputNames && session.inputNames[0]) || 'x';
    var outputName = (session.outputNames && session.outputNames[0]) || 'softmax_5.tmp_0';

    if (hasCustomAngles) {
      await runBatchedInferencePass(
        ortObj,
        session,
        inputName,
        outputName,
        rgba,
        imgW,
        imgH,
        detections,
        o.angles,
        bundle,
        o
      );
      return detections;
    }

    // Pass 1: Coarse 4-angle cross-disk batch [N * 4, 3, 48, 96]
    await runBatchedInferencePass(
      ortObj,
      session,
      inputName,
      outputName,
      rgba,
      imgW,
      imgH,
      detections,
      COARSE_ANGLES,
      bundle,
      o
    );

    // Pass 2a: First 4 fine angles [M * 4, 3, 48, 96] for unresolved 'UNK' disks
    var unresolved = [];
    for (var i = 0; i < detections.length; i++) {
      if (detections[i].code === 'UNK') {
        unresolved.push(detections[i]);
      }
    }

    if (unresolved.length > 0) {
      await runBatchedInferencePass(
        ortObj,
        session,
        inputName,
        outputName,
        rgba,
        imgW,
        imgH,
        unresolved,
        FINE_ANGLES_A,
        bundle,
        o
      );

      // Pass 2b: Remaining 4 fine angles [K * 4, 3, 48, 96] for disks still 'UNK'
      var stillUnresolved = [];
      for (var j = 0; j < unresolved.length; j++) {
        if (unresolved[j].code === 'UNK') {
          stillUnresolved.push(unresolved[j]);
        }
      }
      if (stillUnresolved.length > 0) {
        await runBatchedInferencePass(
          ortObj,
          session,
          inputName,
          outputName,
          rgba,
          imgW,
          imgH,
          stillUnresolved,
          FINE_ANGLES_B,
          bundle,
          o
        );
      }
    }

    return detections;
  }

  return {
    DEFAULT_MODEL_URL: DEFAULT_MODEL_URL,
    INPUT_HEIGHT: INPUT_HEIGHT,
    INPUT_WIDTH: INPUT_WIDTH,
    INNER_RADIUS_RATIO: INNER_RADIUS_RATIO,
    COARSE_ANGLES: COARSE_ANGLES,
    FINE_ANGLES: FINE_ANGLES,
    ROTATION_ANGLES: ROTATION_ANGLES,
    CONFIDENCE_THRESHOLD: CONFIDENCE_THRESHOLD,
    SINGLE_LETTER_MIN_CONF: SINGLE_LETTER_MIN_CONF,
    NUM_CLASSES: NUM_CLASSES,
    SPACE_INDEX: SPACE_INDEX,
    ALNUM_INDEX_MAP: ALNUM_INDEX_MAP,
    cropRotatedDiskPatchesToNchw: cropRotatedDiskPatchesToNchw,
    ctcGreedyDecodeBatch: ctcGreedyDecodeBatch,
    resolveBreakpointsBundle: resolveBreakpointsBundle,
    matchWhonetCode: matchWhonetCode,
    getOrCreateClassifierSession: getOrCreateClassifierSession,
    classifyDetections: classifyDetections
  };
});
