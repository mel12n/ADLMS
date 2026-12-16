/* ADLMS — Guided Mobile Camera Capture UI (Phase 2.8)
 * DOM/MediaStream modal controller for "Capturar con guía".
 * Attaches window.ADLMS_CAMERA_CAPTURE_UI with open(opts) and close().
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.ADLMS_CAMERA_CAPTURE_UI = factory(root);
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var SAMPLE_SIZE_PX = 120;
  var SAMPLE_INTERVAL_MS = 166;
  var SENSOR_PROBE_MS = 1200;
  var MAX_CAPTURE_EDGE_PX = 1024;
  var JPEG_QUALITY = 0.92;
  var BUBBLE_MAX_OFFSET_PX = 38;
  var VIDEO_READY_MIN_STATE = 2;
  var HALF_DIVISOR = 2;
  var STATUS_CLASSES = ['ok', 'warn', 'bad'];

  var IDEAL_VIDEO_CONSTRAINTS = {
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
    audio: false,
  };
  var FALLBACK_VIDEO_CONSTRAINTS = { video: true, audio: false };

  function getGuide() {
    return root.ADLMS_CAMERA_GUIDE || null;
  }

  function getPlateRoi() {
    return root.ADLMS_PLATE_ROI || null;
  }

  function getImageScaler() {
    return root.ADLMS_IMAGE_SCALER || null;
  }

  function getEl(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function resolveDomRefs() {
    var modal = getEl('camera-modal');
    var video = getEl('camera-video');
    if (!modal || !video) return null;
    return {
      modal: modal,
      video: video,
      pillFraming: getEl('cam-pill-framing'),
      pillLight: getEl('cam-pill-light'),
      pillLevel: getEl('cam-pill-level'),
      bubble: getEl('camera-bubble'),
      tiltReadout: getEl('camera-tilt-readout'),
      shutterBtn: getEl('btn-camera-shutter'),
      closeBtn: getEl('btn-camera-close'),
      fallbackBox: getEl('camera-fallback'),
      fallbackMsg: getEl('camera-fallback-msg'),
      fallbackBtn: getEl('btn-camera-gallery-fallback'),
      altGalleryBtn: getEl('btn-camera-gallery-alt'),
    };
  }

  function setPillState(pillEl, status, label) {
    if (!pillEl) return;
    for (var i = 0; i < STATUS_CLASSES.length; i += 1) {
      pillEl.classList.remove(STATUS_CLASSES[i]);
    }
    if (status) pillEl.classList.add(status);
    var textEl = pillEl.querySelector('.pill-text');
    if (textEl) {
      textEl.textContent = label;
    } else {
      pillEl.textContent = label;
    }
  }

  function getScreenAngle() {
    if (root.screen && root.screen.orientation && Number.isFinite(root.screen.orientation.angle)) {
      return root.screen.orientation.angle;
    }
    if (Number.isFinite(root.orientation)) return root.orientation;
    return 0;
  }

  function updateBubbleVisual(dom, tiltInfo) {
    if (!dom.bubble) return;
    for (var i = 0; i < STATUS_CLASSES.length; i += 1) {
      dom.bubble.classList.remove(STATUS_CLASSES[i]);
    }
    if (!tiltInfo) {
      dom.bubble.style.transform = 'translate(0px, 0px)';
      return;
    }
    var dx = Math.round(tiltInfo.normX * BUBBLE_MAX_OFFSET_PX);
    var dy = Math.round(tiltInfo.normY * BUBBLE_MAX_OFFSET_PX);
    dom.bubble.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
    dom.bubble.classList.add(tiltInfo.levelState);
  }

  function updateReadoutVisual(dom, gate, tiltDeg) {
    if (!dom.tiltReadout) return;
    if (gate.reason === 'sensor_fallback') {
      dom.tiltReadout.textContent = 'Sin sensor · Libre';
      return;
    }
    if (Number.isFinite(tiltDeg)) {
      dom.tiltReadout.textContent = tiltDeg.toFixed(1) + '°';
      return;
    }
    dom.tiltReadout.textContent = 'Calibrando…';
  }

  function syncGateUi(state) {
    var guide = getGuide();
    if (!guide || !state.dom) return null;
    var gate = guide.evaluateCaptureGate({
      sensorState: state.sensorState,
      tiltDeg: state.tiltDeg,
      videoReady: state.videoReady,
    });
    setPillState(state.dom.pillLevel, gate.pill.status, gate.pill.label);
    updateReadoutVisual(state.dom, gate, state.tiltDeg);
    if (state.dom.shutterBtn) {
      state.dom.shutterBtn.disabled = !gate.allowed || state.capturing;
    }
    return gate;
  }

  function ensureSampleCanvas(state) {
    if (state.sampleCtx) return state.sampleCtx;
    var canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE_PX;
    canvas.height = SAMPLE_SIZE_PX;
    state.sampleCanvas = canvas;
    state.sampleCtx = canvas.getContext('2d', { willReadFrequently: true });
    return state.sampleCtx;
  }

  function drawSquareSource(source, srcW, srcH, ctx, targetSize) {
    var side = Math.min(srcW, srcH);
    var sx = Math.floor((srcW - side) / HALF_DIVISOR);
    var sy = Math.floor((srcH - side) / HALF_DIVISOR);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, side, side, 0, 0, targetSize, targetSize);
  }

  function drawSquareVideoFrame(video, ctx, targetSize) {
    drawSquareSource(video, video.videoWidth, video.videoHeight, ctx, targetSize);
  }

  function sampleFrameOptics(state) {
    if (!state.active || !state.dom) return;
    var video = state.dom.video;
    if (video.readyState < VIDEO_READY_MIN_STATE || video.videoWidth <= 0) return;

    if (!state.videoReady) {
      state.videoReady = true;
      syncGateUi(state);
    }

    var ctx = ensureSampleCanvas(state);
    if (!ctx) return;
    drawSquareVideoFrame(video, ctx, SAMPLE_SIZE_PX);
    var rgba = ctx.getImageData(0, 0, SAMPLE_SIZE_PX, SAMPLE_SIZE_PX).data;

    var guide = getGuide();
    if (!guide) return;
    var light = guide.analyzeFrameLighting(rgba, SAMPLE_SIZE_PX, SAMPLE_SIZE_PX);
    setPillState(state.dom.pillLight, light.status, light.label);

    var plateRoi = getPlateRoi();
    if (!plateRoi || typeof plateRoi.detectPlateRoi !== 'function') return;
    var roi = plateRoi.detectPlateRoi(rgba, SAMPLE_SIZE_PX, SAMPLE_SIZE_PX);
    var framing = guide.evaluateFramingFromRoi(roi, SAMPLE_SIZE_PX, SAMPLE_SIZE_PX);
    setPillState(state.dom.pillFraming, framing.status, framing.label);
  }

  function showCameraFallback(state, message) {
    if (!state.dom || !state.dom.fallbackBox) return;
    if (state.dom.fallbackMsg) state.dom.fallbackMsg.textContent = message;
    state.dom.fallbackBox.hidden = false;
    if (state.dom.shutterBtn) state.dom.shutterBtn.disabled = true;
  }

  function classifyCameraError(err) {
    var name = err && err.name ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Permiso de cámara denegado. Puedes habilitarlo o subir una foto desde la galería.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No se detectó cámara disponible en este dispositivo. Usa la galería para cargar la placa.';
    }
    return 'No se pudo iniciar la cámara en este navegador. Usa la galería para cargar la placa.';
  }

  function applyBestEffortFocus(stream) {
    try {
      if (!stream || typeof stream.getVideoTracks !== 'function') {
        return Promise.resolve(false);
      }
      var tracks = stream.getVideoTracks();
      var track = tracks && tracks[0];
      if (!track || typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') {
        return Promise.resolve(false);
      }
      var caps = track.getCapabilities();
      if (!caps || !Array.isArray(caps.focusMode) || caps.focusMode.indexOf('continuous') === -1) {
        return Promise.resolve(false);
      }
      var result = track.applyConstraints({
        advanced: [{ focusMode: 'continuous' }],
      });
      if (result && typeof result.then === 'function') {
        return result.then(function () {
          return true;
        }).catch(function () {
          return false;
        });
      }
      return Promise.resolve(true);
    } catch (_err) {
      return Promise.resolve(false);
    }
  }

  function requestStreamWithFallback() {
    var media = root.navigator && root.navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== 'function') {
      return Promise.reject(new Error('MediaDevices unavailable'));
    }
    return media.getUserMedia(IDEAL_VIDEO_CONSTRAINTS).catch(function (err) {
      var name = err && err.name ? err.name : '';
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
        return media.getUserMedia(FALLBACK_VIDEO_CONSTRAINTS);
      }
      throw err;
    });
  }

  function buildCapturedFile(blob) {
    var guide = getGuide();
    var filename = guide ? guide.buildCaptureFilename() : 'guided_capture.jpg';
    try {
      return new File([blob], filename, { type: 'image/jpeg' });
    } catch (_err) {
      blob.name = filename;
      return blob;
    }
  }

  function computeCaptureTargetSize(side) {
    var scaler = getImageScaler();
    if (!scaler || typeof scaler.computeScaledDimensions !== 'function') {
      var clamped = Math.min(side, MAX_CAPTURE_EDGE_PX);
      return { width: clamped, height: clamped };
    }
    return scaler.computeScaledDimensions(side, side, MAX_CAPTURE_EDGE_PX);
  }

  function captureVideoToFile(video, callback) {
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    if (vw <= 0 || vh <= 0) {
      callback(new Error('Video dimensions not ready'), null);
      return;
    }
    var side = Math.min(vw, vh);
    var target = computeCaptureTargetSize(side);
    var capCanvas = document.createElement('canvas');
    capCanvas.width = target.width;
    capCanvas.height = target.height;
    var ctx = capCanvas.getContext('2d');
    if (!ctx) {
      capCanvas.width = 0;
      capCanvas.height = 0;
      callback(new Error('Canvas 2D context unavailable'), null);
      return;
    }
    drawSquareVideoFrame(video, ctx, target.width);
    capCanvas.toBlob(function (blob) {
      capCanvas.width = 0;
      capCanvas.height = 0;
      if (!blob) {
        callback(new Error('JPEG export failed'), null);
        return;
      }
      callback(null, buildCapturedFile(blob));
    }, 'image/jpeg', JPEG_QUALITY);
  }

  function resolveImageCaptureCtor(deps) {
    if (deps && typeof deps.ImageCapture === 'function') return deps.ImageCapture;
    if (root && typeof root.ImageCapture === 'function') return root.ImageCapture;
    if (typeof globalThis !== 'undefined' && typeof globalThis.ImageCapture === 'function') {
      return globalThis.ImageCapture;
    }
    return null;
  }

  function decodeBlobToDrawable(blob, deps) {
    var createBitmapFn = (deps && deps.createImageBitmap) ||
      (root && root.createImageBitmap) ||
      (typeof globalThis !== 'undefined' ? globalThis.createImageBitmap : null);

    if (typeof createBitmapFn === 'function') {
      return Promise.resolve(createBitmapFn(blob)).then(function (bitmap) {
        return {
          drawable: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: function () {
            if (bitmap && typeof bitmap.close === 'function') bitmap.close();
          },
        };
      });
    }

    var UrlApi = (deps && deps.URL) || (root && root.URL) || (typeof URL !== 'undefined' ? URL : null);
    var ImageCtor = (deps && deps.Image) || (root && root.Image) || (typeof Image !== 'undefined' ? Image : null);
    if (!UrlApi || typeof UrlApi.createObjectURL !== 'function' || typeof ImageCtor !== 'function') {
      return Promise.reject(new Error('Image decoding unavailable'));
    }

    return new Promise(function (resolve, reject) {
      var objectUrl = UrlApi.createObjectURL(blob);
      var img = new ImageCtor();
      img.onload = function () {
        if (typeof UrlApi.revokeObjectURL === 'function') UrlApi.revokeObjectURL(objectUrl);
        resolve({
          drawable: img,
          width: img.naturalWidth || img.width || 0,
          height: img.naturalHeight || img.height || 0,
          cleanup: function () {
            img.src = '';
          },
        });
      };
      img.onerror = function () {
        if (typeof UrlApi.revokeObjectURL === 'function') UrlApi.revokeObjectURL(objectUrl);
        img.src = '';
        reject(new Error('Photo blob decode failed'));
      };
      img.src = objectUrl;
    });
  }

  function capturePhotoToFile(stream, callback, deps) {
    var settled = false;
    function finish(err, file) {
      if (settled) return;
      settled = true;
      callback(err, file);
    }

    var ImageCaptureCtor = resolveImageCaptureCtor(deps);
    if (typeof ImageCaptureCtor !== 'function') {
      finish(new Error('ImageCapture unavailable'), null);
      return;
    }

    var tracks = stream && typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : null;
    var track = tracks && tracks[0];
    if (!track || (track.readyState && track.readyState !== 'live')) {
      finish(new Error('No live video track'), null);
      return;
    }

    var imageCapture;
    try {
      imageCapture = new ImageCaptureCtor(track);
    } catch (err) {
      finish(err, null);
      return;
    }
    if (!imageCapture || typeof imageCapture.takePhoto !== 'function') {
      finish(new Error('takePhoto unavailable'), null);
      return;
    }

    Promise.resolve(imageCapture.takePhoto()).then(function (blob) {
      if (!blob) throw new Error('Empty photo blob');
      return decodeBlobToDrawable(blob, deps);
    }).then(function (decoded) {
      if (!decoded || decoded.width <= 0 || decoded.height <= 0) {
        if (decoded && typeof decoded.cleanup === 'function') decoded.cleanup();
        throw new Error('Invalid photo dimensions');
      }
      var side = Math.min(decoded.width, decoded.height);
      var target = computeCaptureTargetSize(side);
      var capCanvas = document.createElement('canvas');
      capCanvas.width = target.width;
      capCanvas.height = target.height;
      var ctx = capCanvas.getContext('2d');
      if (!ctx) {
        capCanvas.width = 0;
        capCanvas.height = 0;
        decoded.cleanup();
        finish(new Error('Canvas 2D context unavailable'), null);
        return;
      }
      try {
        drawSquareSource(decoded.drawable, decoded.width, decoded.height, ctx, target.width);
      } finally {
        decoded.cleanup();
      }
      capCanvas.toBlob(function (jpegBlob) {
        capCanvas.width = 0;
        capCanvas.height = 0;
        if (!jpegBlob) {
          finish(new Error('JPEG export failed'), null);
          return;
        }
        finish(null, buildCapturedFile(jpegBlob));
      }, 'image/jpeg', JPEG_QUALITY);
    }).catch(function (err) {
      finish(err || new Error('takePhoto failed'), null);
    });
  }

  function captureBestAvailableFrame(video, stream, callback, deps) {
    var completed = false;
    function finishOnce(err, file) {
      if (completed) return;
      completed = true;
      callback(err, file);
    }

    capturePhotoToFile(stream, function (err, file) {
      if (!err && file) {
        finishOnce(null, file);
        return;
      }
      captureVideoToFile(video, finishOnce);
    }, deps);
  }

  function stopMediaStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    var tracks = stream.getTracks();
    for (var i = 0; i < tracks.length; i += 1) {
      tracks[i].stop();
    }
  }

  function resetTimersAndListeners(state) {
    if (state.sampleTimer) {
      clearInterval(state.sampleTimer);
      state.sampleTimer = null;
    }
    if (state.probeTimer) {
      clearTimeout(state.probeTimer);
      state.probeTimer = null;
    }
    if (state.onOrientation) {
      root.removeEventListener('deviceorientation', state.onOrientation);
      state.onOrientation = null;
    }
    if (state.onVisibilityChange) {
      document.removeEventListener('visibilitychange', state.onVisibilityChange);
      state.onVisibilityChange = null;
    }
    if (state.onKeyDown) {
      document.removeEventListener('keydown', state.onKeyDown);
      state.onKeyDown = null;
    }
  }

  function startOrientationTracking(state) {
    var guide = getGuide();
    if (!guide) return;

    state.probeTimer = setTimeout(function () {
      if (state.sensorState === 'probing') {
        state.sensorState = 'unavailable';
        updateBubbleVisual(state.dom, null);
        syncGateUi(state);
      }
    }, SENSOR_PROBE_MS);

    state.onOrientation = function (ev) {
      if (!state.active) return;
      if (!Number.isFinite(ev.beta) && !Number.isFinite(ev.gamma)) {
        clearTimeout(state.probeTimer);
        state.sensorState = 'unavailable';
        updateBubbleVisual(state.dom, null);
        syncGateUi(state);
        return;
      }
      var smoothed = state.smoother.update(ev.beta, ev.gamma);
      if (!smoothed) return;
      var tilt = guide.computeTiltFromBetaGamma(smoothed.beta, smoothed.gamma, getScreenAngle());
      if (!tilt) return;

      clearTimeout(state.probeTimer);
      state.sensorState = 'active';
      state.tiltDeg = tilt.tiltDeg;
      updateBubbleVisual(state.dom, tilt);
      syncGateUi(state);
    };

    root.addEventListener('deviceorientation', state.onOrientation);
  }

  function requestIosOrientationPermission(state) {
    var devOrient = root.DeviceOrientationEvent;
    if (!devOrient || typeof devOrient.requestPermission !== 'function') {
      startOrientationTracking(state);
      return;
    }
    devOrient.requestPermission().then(function (perm) {
      if (!state.active) return;
      if (perm === 'granted') {
        startOrientationTracking(state);
        return;
      }
      state.sensorState = 'denied';
      updateBubbleVisual(state.dom, null);
      syncGateUi(state);
    }).catch(function () {
      if (!state.active) return;
      state.sensorState = 'denied';
      updateBubbleVisual(state.dom, null);
      syncGateUi(state);
    });
  }

  function bindModalEvents(state, closeFn) {
    if (state.boundDom) return;
    state.boundDom = true;

    if (state.dom.closeBtn) {
      state.dom.closeBtn.addEventListener('click', closeFn);
    }
    if (state.dom.shutterBtn) {
      state.dom.shutterBtn.addEventListener('click', function () {
        handleShutterClick(state, closeFn);
      });
    }
    var triggerGallery = function () {
      var fallback = state.opts.onFallbackGallery;
      closeFn();
      if (typeof fallback === 'function') fallback();
    };
    if (state.dom.fallbackBtn) state.dom.fallbackBtn.addEventListener('click', triggerGallery);
    if (state.dom.altGalleryBtn) state.dom.altGalleryBtn.addEventListener('click', triggerGallery);
  }

  function handleShutterClick(state, closeFn) {
    if (!state.active || state.capturing || !state.dom) return;
    var gate = syncGateUi(state);
    if (!gate || !gate.allowed) return;

    state.capturing = true;
    if (state.dom.shutterBtn) state.dom.shutterBtn.disabled = true;

    captureBestAvailableFrame(state.dom.video, state.stream, function (err, file) {
      state.capturing = false;
      if (err || !file) {
        syncGateUi(state);
        return;
      }
      var onCapture = state.opts.onCapture;
      closeFn();
      if (typeof onCapture === 'function') onCapture(file);
    });
  }

  function attachLifecycleGuards(state, closeFn) {
    state.onVisibilityChange = function () {
      if (document.hidden) closeFn();
    };
    state.onKeyDown = function (ev) {
      if (ev.key === 'Escape') closeFn();
    };
    document.addEventListener('visibilitychange', state.onVisibilityChange);
    document.addEventListener('keydown', state.onKeyDown);
  }

  function startCameraStream(state) {
    requestStreamWithFallback().then(function (stream) {
      if (!state.active || !state.dom) {
        stopMediaStream(stream);
        return;
      }
      state.stream = stream;
      applyBestEffortFocus(stream);
      state.dom.video.srcObject = stream;
      state.dom.video.play().catch(function () {});
      state.sampleTimer = setInterval(function () {
        sampleFrameOptics(state);
      }, SAMPLE_INTERVAL_MS);
    }).catch(function (err) {
      if (!state.active) return;
      showCameraFallback(state, classifyCameraError(err));
    });
  }

  function createController() {
    var guide = getGuide();
    var state = {
      active: false,
      capturing: false,
      sensorState: 'probing',
      tiltDeg: null,
      videoReady: false,
      stream: null,
      sampleCanvas: null,
      sampleCtx: null,
      sampleTimer: null,
      probeTimer: null,
      smoother: guide ? guide.createTiltSmoother() : null,
      dom: null,
      boundDom: false,
      opts: {},
      onOrientation: null,
      onVisibilityChange: null,
      onKeyDown: null,
    };

    function close() {
      state.active = false;
      state.capturing = false;
      state.videoReady = false;
      resetTimersAndListeners(state);
      stopMediaStream(state.stream);
      state.stream = null;
      if (state.dom && state.dom.video) state.dom.video.srcObject = null;
      if (state.dom && state.dom.modal) state.dom.modal.hidden = true;
    }

    function open(opts) {
      var dom = resolveDomRefs();
      if (!dom) return;
      close();

      state.dom = dom;
      state.opts = opts || {};
      state.active = true;
      state.sensorState = 'probing';
      state.tiltDeg = null;
      state.videoReady = false;
      if (state.smoother) state.smoother.reset();

      if (dom.fallbackBox) dom.fallbackBox.hidden = true;
      setPillState(dom.pillFraming, 'warn', 'Encuadre: Buscando');
      setPillState(dom.pillLight, 'warn', 'Luz: Esperando');
      updateBubbleVisual(dom, null);
      syncGateUi(state);
      dom.modal.hidden = false;

      bindModalEvents(state, close);
      attachLifecycleGuards(state, close);
      requestIosOrientationPermission(state);
      startCameraStream(state);
    }

    return {
      open: open,
      close: close,
      IDEAL_VIDEO_CONSTRAINTS: IDEAL_VIDEO_CONSTRAINTS,
      applyBestEffortFocus: applyBestEffortFocus,
      captureBestAvailableFrame: captureBestAvailableFrame,
      captureVideoToFile: captureVideoToFile,
    };
  }

  return createController();
});
