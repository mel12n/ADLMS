/* ADLMS — Native Android ORT Bridge
 * Provides a duck-typed OrtSession when running inside the Android APK (window.AndroidOrt).
 * Falls back cleanly to null in standard browsers / Node.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.ADLMS_NATIVE_ORT = factory(root);
  }
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  function isAvailable() {
    return (
      typeof root !== 'undefined' &&
      root.AndroidOrt &&
      typeof root.AndroidOrt.isAvailable === 'function' &&
      root.AndroidOrt.isAvailable() === true &&
      typeof root.AndroidOrt.runModel === 'function'
    );
  }

  function float32ToBase64(f32) {
    var bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
    var chunkSize = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(parts.join(''));
  }

  function createNativeSession(modelUrl) {
    if (!isAvailable()) return null;
    var inName = 'images';
    var outName = 'output0';
    return {
      isNativeOrt: true,
      inputNames: [inName],
      outputNames: [outName, 'output1'],
      run: async function (feeds) {
        var keys = Object.keys(feeds || {});
        var tensor = keys.length > 0 ? feeds[keys[0]] : null;
        if (!tensor || !tensor.data || !tensor.dims) {
          throw new Error('NativeOrtBridge: invalid input tensor');
        }
        var f32 = tensor.data instanceof Float32Array ? tensor.data : new Float32Array(tensor.data);
        var b64 = float32ToBase64(f32);
        var shapeCsv = Array.prototype.join.call(tensor.dims, ',');
        var metaRaw = root.AndroidOrt.runModel(String(modelUrl || ''), shapeCsv, b64);
        var meta = JSON.parse(metaRaw);
        if (!meta || !meta.ok) {
          throw new Error((meta && meta.error) || 'NativeOrtBridge: runModel failed');
        }
        var resp = await fetch('/native-ort/result?id=' + encodeURIComponent(meta.id));
        if (!resp.ok) {
          throw new Error('NativeOrtBridge: result fetch failed (' + resp.status + ')');
        }
        var buf = await resp.arrayBuffer();
        var res = {};
        var outs = meta.outputs || [];
        for (var i = 0; i < outs.length; i++) {
          var o = outs[i];
          var f32Out = new Float32Array(buf, o.byteOffset, o.byteLength / 4);
          res[o.name] = {
            data: f32Out,
            dims: o.dims,
            dispose: function () {}
          };
        }
        if (outs.length > 0 && !res[outName]) {
          res[outName] = res[outs[0].name];
        }
        if (outs.length > 1 && !res['output1']) {
          res['output1'] = res[outs[1].name];
        }
        return res;
      }
    };
  }

  return {
    isAvailable: isAvailable,
    createNativeSession: createNativeSession
  };
});
