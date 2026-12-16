/* ADLMS — Stage 2 Disk Classifier (YOLO11n-cls 48-class ONNX)
 * Zero-build UMD/IIFE module: attaches window.ADLMS_DISK_CLASSIFIER in browsers and module.exports in Node.js.
 * Crops each detected disk with 10% square padding, resizes to 96x96 RGB [0, 1] NCHW,
 * runs ort.InferenceSession, and falls back safely to 'UNK' below 0.65 confidence or on error.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ADLMS_DISK_CLASSIFIER = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DISK_CLS_CLASSES = [
    'AK', 'AM', 'AMC', 'AMP', 'ATM', 'CAZ', 'CEC', 'CES',
    'CFM', 'CIP', 'CLR', 'CN', 'CRO', 'CT', 'CTX', 'CX',
    'CXM', 'DA', 'DOR', 'ETP', 'F', 'FEP', 'FF', 'FOX',
    'IMP', 'IPM', 'L', 'LEV', 'LNZ', 'LZD', 'MEM', 'MN',
    'MO', 'MXF', 'NOR', 'OFX', 'PRL', 'PTZ', 'QD', 'S',
    'SAM', 'SXT', 'TEC', 'TGC', 'TOB', 'TPZ', 'TZP', 'VA'
  ];

  var CONFIDENCE_THRESHOLD = 0.65;
  var INPUT_SIZE = 96;
  var PAD_RATIO = 0.10;
  var MIN_CROP_SIDE_PX = 8;
  var DEFAULT_MODEL_URL = './models/disk_cls.onnx';

  var _sessionByOrt = typeof WeakMap === 'function' ? new WeakMap() : null;
  var _fallbackSessionCache = Object.create(null);

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  /**
   * Crop a square patch around (cxPx, cyPx) with 10% padding and resize via bilinear
   * interpolation to 96x96 RGB [0, 1] NCHW Float32Array (length 3 * 96 * 96).
   * Returns null if inputs are invalid or clamped crop dimensions are < 8 px.
   */
  function cropDiskPatchToNchw(rgba, imgW, imgH, cxPx, cyPx, diamPx) {
    if (!rgba || imgW <= 0 || imgH <= 0 || !Number.isFinite(cxPx) || !Number.isFinite(cyPx) || !Number.isFinite(diamPx) || diamPx <= 0) {
      return null;
    }

    var halfSide = diamPx * (1 + 2 * PAD_RATIO) * 0.5;
    var x1 = Math.max(0, Math.floor(cxPx - halfSide));
    var y1 = Math.max(0, Math.floor(cyPx - halfSide));
    var x2 = Math.min(imgW, Math.ceil(cxPx + halfSide));
    var y2 = Math.min(imgH, Math.ceil(cyPx + halfSide));

    var cropW = x2 - x1;
    var cropH = y2 - y1;
    if (cropW < MIN_CROP_SIDE_PX || cropH < MIN_CROP_SIDE_PX) {
      return null;
    }

    var planeSize = INPUT_SIZE * INPUT_SIZE;
    var nchw = new Float32Array(3 * planeSize);
    var scaleX = cropW / INPUT_SIZE;
    var scaleY = cropH / INPUT_SIZE;
    var maxSrcX = x2 - 1;
    var maxSrcY = y2 - 1;
    var inv255 = 1.0 / 255.0;

    for (var dy = 0; dy < INPUT_SIZE; dy++) {
      var sy = (dy + 0.5) * scaleY - 0.5 + y1;
      if (sy < y1) sy = y1;
      if (sy > maxSrcY) sy = maxSrcY;
      var y0 = Math.floor(sy);
      var y1p = y0 + 1 <= maxSrcY ? y0 + 1 : maxSrcY;
      var fy = sy - y0;
      var wy0 = 1.0 - fy;

      var rowOutOffset = dy * INPUT_SIZE;
      var row0Offset = y0 * imgW;
      var row1Offset = y1p * imgW;

      for (var dx = 0; dx < INPUT_SIZE; dx++) {
        var sx = (dx + 0.5) * scaleX - 0.5 + x1;
        if (sx < x1) sx = x1;
        if (sx > maxSrcX) sx = maxSrcX;
        var x0 = Math.floor(sx);
        var x1p = x0 + 1 <= maxSrcX ? x0 + 1 : maxSrcX;
        var fx = sx - x0;
        var wx0 = 1.0 - fx;

        var w00 = wx0 * wy0;
        var w10 = fx * wy0;
        var w01 = wx0 * fy;
        var w11 = fx * fy;

        var i00 = (row0Offset + x0) * 4;
        var i10 = (row0Offset + x1p) * 4;
        var i01 = (row1Offset + x0) * 4;
        var i11 = (row1Offset + x1p) * 4;

        var r = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) * inv255;
        var g = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) * inv255;
        var b = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) * inv255;

        var outIdx = rowOutOffset + dx;
        nchw[outIdx] = r;
        nchw[planeSize + outIdx] = g;
        nchw[2 * planeSize + outIdx] = b;
      }
    }

    return nchw;
  }

  /**
   * Preserves already-softmaxed probabilities (all in [0, 1] and sum within 1e-2 of 1.0),
   * otherwise applies numerically stable softmax to raw logits.
   */
  function logitsToProbs(raw) {
    if (!raw || raw.length === 0) {
      return new Float32Array(0);
    }
    var n = raw.length;
    var allUnit = true;
    var sum = 0;
    var maxVal = -Infinity;

    for (var i = 0; i < n; i++) {
      var v = raw[i];
      if (!Number.isFinite(v)) {
        allUnit = false;
      } else {
        if (v < 0 || v > 1) allUnit = false;
        sum += v;
        if (v > maxVal) maxVal = v;
      }
    }

    if (allUnit && Math.abs(sum - 1.0) <= 1e-2) {
      return raw instanceof Float32Array ? raw : new Float32Array(raw);
    }

    var probs = new Float32Array(n);
    if (!Number.isFinite(maxVal)) {
      return probs;
    }

    var expSum = 0;
    for (var j = 0; j < n; j++) {
      var val = raw[j];
      var e = Number.isFinite(val) ? Math.exp(val - maxVal) : 0;
      probs[j] = e;
      expSum += e;
    }

    if (expSum > 0) {
      for (var k = 0; k < n; k++) {
        probs[k] /= expSum;
      }
    }

    return probs;
  }

  /**
   * Returns { code, abx_code, cls_confidence }, falling back to 'UNK' when
   * probability vector is invalid or top probability < threshold.
   */
  function predictTopClass(probs, threshold) {
    var thresh = typeof threshold === 'number' && Number.isFinite(threshold)
      ? threshold
      : CONFIDENCE_THRESHOLD;

    if (!probs || probs.length !== DISK_CLS_CLASSES.length) {
      return { code: 'UNK', abx_code: 'UNK', cls_confidence: 0 };
    }

    var bestIdx = -1;
    var bestProb = -1;
    for (var i = 0; i < probs.length; i++) {
      var p = probs[i];
      if (Number.isFinite(p) && p > bestProb) {
        bestProb = p;
        bestIdx = i;
      }
    }

    if (bestIdx < 0 || bestProb < thresh) {
      return {
        code: 'UNK',
        abx_code: 'UNK',
        cls_confidence: bestProb >= 0 ? round4(bestProb) : 0
      };
    }

    var label = DISK_CLS_CLASSES[bestIdx];
    return {
      code: label,
      abx_code: label,
      cls_confidence: round4(bestProb)
    };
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

    try {
      var session = await ortObj.InferenceSession.create(url, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
        enableCpuMemArena: true,
        enableMemPattern: true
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
   * Stage 2 classification over an array of Stage 1 detections.
   * Mutates each detection's `code`, `abx_code`, and `cls_confidence` in place and returns `detections`.
   */
  async function classifyDetections(ortObj, rgba, imgW, imgH, detections, opts) {
    if (!Array.isArray(detections) || detections.length === 0) {
      return detections || [];
    }

    var o = opts || {};
    var threshold = typeof o.threshold === 'number' && Number.isFinite(o.threshold)
      ? o.threshold
      : CONFIDENCE_THRESHOLD;
    var modelUrl = o.modelUrl || DEFAULT_MODEL_URL;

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

    var inputName = (session.inputNames && session.inputNames[0]) || 'images';
    var outputName = (session.outputNames && session.outputNames[0]) || 'output0';

    for (var i = 0; i < detections.length; i++) {
      var det = detections[i];
      var nchw = cropDiskPatchToNchw(rgba, imgW, imgH, det.cx_px, det.cy_px, det.disk_diam_px);
      if (!nchw) {
        setUnknownFallback(det);
        continue;
      }

      var inputTensor = null;
      var outputs = null;
      try {
        inputTensor = new ortObj.Tensor('float32', nchw, [1, 3, INPUT_SIZE, INPUT_SIZE]);
        var feeds = {};
        feeds[inputName] = inputTensor;
        outputs = await session.run(feeds);

        var outTensor = outputs && (outputs[outputName] || outputs[Object.keys(outputs)[0]]);
        if (!outTensor || !outTensor.data || outTensor.data.length !== DISK_CLS_CLASSES.length) {
          setUnknownFallback(det);
        } else {
          var probs = logitsToProbs(outTensor.data);
          var pred = predictTopClass(probs, threshold);
          det.code = pred.code;
          det.abx_code = pred.abx_code;
          det.cls_confidence = pred.cls_confidence;
        }
      } catch (_err) {
        setUnknownFallback(det);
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

    return detections;
  }

  return {
    DISK_CLS_CLASSES: DISK_CLS_CLASSES,
    CONFIDENCE_THRESHOLD: CONFIDENCE_THRESHOLD,
    INPUT_SIZE: INPUT_SIZE,
    PAD_RATIO: PAD_RATIO,
    DEFAULT_MODEL_URL: DEFAULT_MODEL_URL,
    cropDiskPatchToNchw: cropDiskPatchToNchw,
    logitsToProbs: logitsToProbs,
    predictTopClass: predictTopClass,
    getOrCreateClassifierSession: getOrCreateClassifierSession,
    classifyDetections: classifyDetections
  };
});
