/* ADLMS — Guided Mobile Camera Capture Logic (Phase 2.8)
 * Pure-JS, zero-DOM UMD/IIFE module: attaches window.ADLMS_CAMERA_GUIDE in browsers
 * and module.exports in Node.js.
 * Covers tilt geometry, EMA smoothing, strict <= 5.0 deg capture gate with
 * desktop/sensorless fallback, and advisory Luz / Encuadre heuristics.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ADLMS_CAMERA_GUIDE = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_TILT_DEG = 5.0;
  var WARN_TILT_DEG = 10.0;
  var BUBBLE_RANGE_DEG = 15.0;
  var SENSOR_PROBE_TIMEOUT_MS = 1200;
  var EMA_ALPHA = 0.25;
  var MIN_MEAN_LUM = 55;
  var MAX_MEAN_LUM = 225;
  var MAX_CLIPPED_BRIGHT_PCT = 0.15;
  var MIN_STD_LUM = 14;
  var MIN_FILL_RATIO = 0.42;
  var MAX_FILL_RATIO = 0.94;
  var MAX_CENTER_OFFSET_RATIO = 0.16;
  var RETICLE_RADIUS_RATIO = 0.38;

  var DEG_TO_RAD = Math.PI / 180;
  var RAD_TO_DEG = 180 / Math.PI;
  var FULL_CIRCLE_DEG = 360;
  var QUADRANT_DEG = 90;
  var TILT_ROUND_FACTOR = 10;
  var RGBA_CHANNELS = 4;
  var LUMA_R = 0.299;
  var LUMA_G = 0.587;
  var LUMA_B = 0.114;
  var DARK_CLIP_THRESHOLD = 12;
  var BRIGHT_CLIP_THRESHOLD = 245;
  var SAMPLE_STRIDE = 2;
  var HALF_RATIO = 0.5;
  var PAD_LENGTH = 2;

  function clamp(value, minVal, maxVal) {
    if (value < minVal) return minVal;
    if (value > maxVal) return maxVal;
    return value;
  }

  function normalizeScreenAngle(screenAngleDeg) {
    var raw = Number.isFinite(screenAngleDeg) ? screenAngleDeg : 0;
    var snapped = Math.round(raw / QUADRANT_DEG) * QUADRANT_DEG;
    return ((snapped % FULL_CIRCLE_DEG) + FULL_CIRCLE_DEG) % FULL_CIRCLE_DEG;
  }

  function mapAxesToScreen(beta, gamma, screenAngleDeg) {
    var angle = normalizeScreenAngle(screenAngleDeg);
    if (angle === 90) return { gx: -beta, gy: gamma, angle: angle };
    if (angle === 180) return { gx: -gamma, gy: -beta, angle: angle };
    if (angle === 270) return { gx: beta, gy: -gamma, angle: angle };
    return { gx: gamma, gy: beta, angle: 0 };
  }

  function computeTiltFromBetaGamma(beta, gamma, screenAngleDeg) {
    if (!Number.isFinite(beta) || !Number.isFinite(gamma)) {
      return null;
    }
    var cosProduct = Math.cos(beta * DEG_TO_RAD) * Math.cos(gamma * DEG_TO_RAD);
    var cosTheta = clamp(cosProduct, -1, 1);
    var rawTilt = Math.acos(Math.abs(cosTheta)) * RAD_TO_DEG;
    var tiltDeg = Math.round(rawTilt * TILT_ROUND_FACTOR) / TILT_ROUND_FACTOR;

    var mapped = mapAxesToScreen(beta, gamma, screenAngleDeg);
    var normX = clamp(mapped.gx / BUBBLE_RANGE_DEG, -1, 1);
    var normY = clamp(mapped.gy / BUBBLE_RANGE_DEG, -1, 1);
    var isLevel = tiltDeg <= MAX_TILT_DEG;
    var levelState = isLevel ? 'ok' : (tiltDeg <= WARN_TILT_DEG ? 'warn' : 'bad');

    return {
      tiltDeg: tiltDeg,
      isLevel: isLevel,
      levelState: levelState,
      normX: normX,
      normY: normY,
      screenAngleDeg: mapped.angle,
    };
  }

  function createTiltSmoother(alpha) {
    var validAlpha = Number.isFinite(alpha) && alpha > 0 && alpha <= 1;
    var smoothAlpha = validAlpha ? alpha : EMA_ALPHA;
    var state = { initialized: false, beta: 0, gamma: 0 };

    function update(beta, gamma) {
      if (!Number.isFinite(beta) || !Number.isFinite(gamma)) {
        return state.initialized ? { beta: state.beta, gamma: state.gamma } : null;
      }
      if (!state.initialized) {
        state.beta = beta;
        state.gamma = gamma;
        state.initialized = true;
        return { beta: state.beta, gamma: state.gamma };
      }
      state.beta += smoothAlpha * (beta - state.beta);
      state.gamma += smoothAlpha * (gamma - state.gamma);
      return { beta: state.beta, gamma: state.gamma };
    }

    function reset() {
      state.initialized = false;
      state.beta = 0;
      state.gamma = 0;
    }

    return { update: update, reset: reset };
  }

  function evaluateActiveSensorGate(tiltDeg) {
    if (!Number.isFinite(tiltDeg)) {
      return {
        allowed: false,
        reason: 'sensor_invalid',
        pill: { status: 'warn', label: 'Nivel: Calibrando' },
      };
    }
    if (tiltDeg <= MAX_TILT_DEG) {
      return {
        allowed: true,
        reason: 'level_ok',
        pill: { status: 'ok', label: 'Nivel <= 5° OK' },
      };
    }
    var status = tiltDeg <= WARN_TILT_DEG ? 'warn' : 'bad';
    return {
      allowed: false,
      reason: 'tilt_exceeded',
      pill: { status: status, label: 'Nivel: ' + tiltDeg.toFixed(1) + '°' },
    };
  }

  function evaluateCaptureGate(input) {
    var data = input || {};
    if (!data.videoReady) {
      return {
        allowed: false,
        reason: 'video_not_ready',
        pill: { status: 'warn', label: 'Nivel: Iniciando' },
      };
    }
    if (data.sensorState === 'unavailable' || data.sensorState === 'denied') {
      return {
        allowed: true,
        reason: 'sensor_fallback',
        pill: { status: 'ok', label: 'Nivel: Sin sensor' },
      };
    }
    if (data.sensorState === 'active') {
      return evaluateActiveSensorGate(data.tiltDeg);
    }
    return {
      allowed: false,
      reason: 'sensor_probing',
      pill: { status: 'warn', label: 'Nivel: Calibrando' },
    };
  }

  function sampleRowLuma(rgba, y, ctx) {
    var dy = y - ctx.cy;
    var rowOffset = y * ctx.width;
    var stats = ctx.stats;
    for (var x = ctx.xMin; x <= ctx.xMax; x += SAMPLE_STRIDE) {
      var dx = x - ctx.cx;
      if (dx * dx + dy * dy > ctx.rSq) continue;
      var pOff = (rowOffset + x) * RGBA_CHANNELS;
      var lum = LUMA_R * rgba[pOff] + LUMA_G * rgba[pOff + 1] + LUMA_B * rgba[pOff + 2];
      stats.sum += lum;
      stats.sumSq += lum * lum;
      stats.count += 1;
      if (lum < DARK_CLIP_THRESHOLD) stats.darkCount += 1;
      if (lum > BRIGHT_CLIP_THRESHOLD) stats.brightCount += 1;
    }
  }

  function collectReticleLumaStats(rgba, width, height) {
    var cx = width * HALF_RATIO;
    var cy = height * HALF_RATIO;
    var radius = RETICLE_RADIUS_RATIO * Math.min(width, height);
    var stats = { sum: 0, sumSq: 0, count: 0, darkCount: 0, brightCount: 0 };
    var ctx = {
      width: width,
      cx: cx,
      cy: cy,
      rSq: radius * radius,
      xMin: Math.max(0, Math.floor(cx - radius)),
      xMax: Math.min(width - 1, Math.ceil(cx + radius)),
      stats: stats,
    };
    var yMin = Math.max(0, Math.floor(cy - radius));
    var yMax = Math.min(height - 1, Math.ceil(cy + radius));

    for (var y = yMin; y <= yMax; y += SAMPLE_STRIDE) {
      sampleRowLuma(rgba, y, ctx);
    }
    return stats;
  }

  function classifyLightingMetrics(metrics) {
    if (metrics.meanLum < MIN_MEAN_LUM) {
      return { status: 'bad', label: 'Luz: Poca luz', metrics: metrics };
    }
    var isGlare = metrics.meanLum > MAX_MEAN_LUM ||
      metrics.clippedBrightPct > MAX_CLIPPED_BRIGHT_PCT;
    if (isGlare) {
      return { status: 'bad', label: 'Luz: Reflejo', metrics: metrics };
    }
    if (metrics.stdLum < MIN_STD_LUM) {
      return { status: 'warn', label: 'Luz: Bajo contraste', metrics: metrics };
    }
    return { status: 'ok', label: 'Luz: OK', metrics: metrics };
  }

  function analyzeFrameLighting(rgba, width, height) {
    var hasValidDims = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
    if (!rgba || !hasValidDims || rgba.length < width * height * RGBA_CHANNELS) {
      return { status: 'warn', label: 'Luz: Esperando', metrics: null };
    }
    var stats = collectReticleLumaStats(rgba, width, height);
    if (stats.count === 0) {
      return { status: 'warn', label: 'Luz: Esperando', metrics: null };
    }
    var meanLum = stats.sum / stats.count;
    var variance = Math.max(0, stats.sumSq / stats.count - meanLum * meanLum);
    var metrics = {
      meanLum: meanLum,
      stdLum: Math.sqrt(variance),
      clippedDarkPct: stats.darkCount / stats.count,
      clippedBrightPct: stats.brightCount / stats.count,
      sampleCount: stats.count,
    };
    return classifyLightingMetrics(metrics);
  }

  function evaluateFramingFromRoi(roiInfo, width, height) {
    if (!roiInfo || !roiInfo.found) {
      return { status: 'warn', label: 'Encuadre: Sin placa', centerOffsetRatio: null };
    }
    if (roiInfo.fillRatio < MIN_FILL_RATIO) {
      return { status: 'warn', label: 'Encuadre: Acércate', centerOffsetRatio: null };
    }
    if (roiInfo.fillRatio > MAX_FILL_RATIO) {
      return { status: 'warn', label: 'Encuadre: Aléjate', centerOffsetRatio: null };
    }
    var minDim = Math.min(width, height);
    if (!Number.isFinite(minDim) || minDim <= 0) {
      return { status: 'warn', label: 'Encuadre: Sin placa', centerOffsetRatio: null };
    }
    var dx = roiInfo.cx - width * HALF_RATIO;
    var dy = roiInfo.cy - height * HALF_RATIO;
    var centerOffsetRatio = Math.hypot(dx, dy) / minDim;
    if (centerOffsetRatio > MAX_CENTER_OFFSET_RATIO) {
      return { status: 'warn', label: 'Encuadre: Centra', centerOffsetRatio: centerOffsetRatio };
    }
    return { status: 'ok', label: 'Encuadre: OK', centerOffsetRatio: centerOffsetRatio };
  }

  function pad2(num) {
    return String(num).padStart(PAD_LENGTH, '0');
  }

  function buildCaptureFilename(date) {
    var d = (date instanceof Date && !Number.isNaN(date.getTime())) ? date : new Date();
    var datePart = String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate());
    var timePart = pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    return 'guided_' + datePart + '_' + timePart + '.jpg';
  }

  return {
    MAX_TILT_DEG: MAX_TILT_DEG,
    WARN_TILT_DEG: WARN_TILT_DEG,
    BUBBLE_RANGE_DEG: BUBBLE_RANGE_DEG,
    SENSOR_PROBE_TIMEOUT_MS: SENSOR_PROBE_TIMEOUT_MS,
    EMA_ALPHA: EMA_ALPHA,
    MIN_MEAN_LUM: MIN_MEAN_LUM,
    MAX_MEAN_LUM: MAX_MEAN_LUM,
    MAX_CLIPPED_BRIGHT_PCT: MAX_CLIPPED_BRIGHT_PCT,
    MIN_STD_LUM: MIN_STD_LUM,
    MIN_FILL_RATIO: MIN_FILL_RATIO,
    MAX_FILL_RATIO: MAX_FILL_RATIO,
    MAX_CENTER_OFFSET_RATIO: MAX_CENTER_OFFSET_RATIO,
    RETICLE_RADIUS_RATIO: RETICLE_RADIUS_RATIO,
    computeTiltFromBetaGamma: computeTiltFromBetaGamma,
    createTiltSmoother: createTiltSmoother,
    evaluateCaptureGate: evaluateCaptureGate,
    analyzeFrameLighting: analyzeFrameLighting,
    evaluateFramingFromRoi: evaluateFramingFromRoi,
    buildCaptureFilename: buildCaptureFilename,
  };
});
