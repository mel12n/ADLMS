package cl.unab.adlms.deephalo

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min

class NativeOrtBridge(private val context: Context) {

    companion object {
        private const val TAG = "ADLMS_NATIVE_ORT"
        private val results = ConcurrentHashMap<String, ByteArray>()

        fun takeResult(id: String?): ByteArray? {
            if (id.isNullOrEmpty()) return null
            return results.remove(id)
        }
    }

    private val appCtx = context.applicationContext
    private val sessions = ConcurrentHashMap<String, OrtSession>()

    @JavascriptInterface
    fun isAvailable(): Boolean = true

    @JavascriptInterface
    fun runModel(modelPathOrKey: String, shapeCsv: String, inputBase64: String): String {
        return try {
            val session = getOrCreateSession(modelPathOrKey)
            val dims = shapeCsv.split(',').map { it.trim().toLong() }.toLongArray()
            val rawBytes = Base64.decode(inputBase64, Base64.DEFAULT)
            val floatBuf = ByteBuffer.wrap(rawBytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()

            val env = OrtEnvironment.getEnvironment()
            val inputName = session.inputNames.first()
            OnnxTensor.createTensor(env, floatBuf, dims).use { tensor ->
                val feeds = mapOf(inputName to tensor)
                session.run(feeds).use { output ->
                    val outList = mutableListOf<Triple<String, LongArray, ByteArray>>()
                    var totalBytes = 0
                    for (entry in output) {
                        val outName = entry.key
                        val outTensor = entry.value as OnnxTensor
                        val outDims = outTensor.info.shape
                        val outFloatBuf = outTensor.floatBuffer
                        val bytes = ByteArray(outFloatBuf.remaining() * 4)
                        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().put(outFloatBuf)
                        outList.add(Triple(outName, outDims, bytes))
                        totalBytes += bytes.size
                    }

                    val combined = ByteArray(totalBytes)
                    var offset = 0
                    val outputsJson = JSONArray()
                    for ((name, outDims, bytes) in outList) {
                        System.arraycopy(bytes, 0, combined, offset, bytes.size)
                        val dimsJson = JSONArray()
                        for (d in outDims) dimsJson.put(d)
                        outputsJson.put(
                            JSONObject()
                                .put("name", name)
                                .put("dims", dimsJson)
                                .put("byteOffset", offset)
                                .put("byteLength", bytes.size),
                        )
                        offset += bytes.size
                    }

                    val id = UUID.randomUUID().toString()
                    results[id] = combined

                    JSONObject()
                        .put("ok", true)
                        .put("id", id)
                        .put("outputs", outputsJson)
                        .toString()
                }
            }
        } catch (t: Throwable) {
            Log.e(TAG, "runModel failed: ${t.message}", t)
            JSONObject()
                .put("ok", false)
                .put("error", "${t.javaClass.simpleName}: ${t.message}")
                .toString()
        }
    }

    private fun getOrCreateSession(modelPathOrKey: String): OrtSession {
        sessions[modelPathOrKey]?.let { return it }
        synchronized(this) {
            sessions[modelPathOrKey]?.let { return it }
            val assetPath = resolveAssetPath(modelPathOrKey)
            val cacheName = assetPath.substringAfterLast('/')
            val outFile = File(appCtx.cacheDir, cacheName)
            if (!outFile.exists() || outFile.length() == 0L) {
                appCtx.assets.open(assetPath).use { input ->
                    outFile.outputStream().use { output -> input.copyTo(output) }
                }
            }
            val cores = Runtime.getRuntime().availableProcessors()
            val threads = min(4, maxOf(2, cores))
            val opts = OrtSession.SessionOptions().apply {
                setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                setIntraOpNumThreads(threads)
            }
            val sess = OrtEnvironment.getEnvironment().createSession(outFile.absolutePath, opts)
            opts.close()
            sessions[modelPathOrKey] = sess
            return sess
        }
    }

    private fun resolveAssetPath(key: String): String {
        val clean = key.trim().substringBefore('?').trimStart('.', '/')
        return when {
            clean == "yolo" || clean.contains("yolo11n_seg_416_fp32") ->
                "mvp_web/models/yolo11n_seg_416_fp32.onnx"
            clean == "ocr" || clean.contains("ppocr_rec") ->
                "mvp_web/models/ppocr_rec.onnx"
            clean.contains("closed_disk_cls") ->
                "mvp_web/models/closed_disk_cls.onnx"
            clean.startsWith("mvp_web/") -> clean
            else -> throw IllegalArgumentException("Unknown model key: $key")
        }
    }
}
