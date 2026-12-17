package cl.unab.adlms.deephalo

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.nio.FloatBuffer
import kotlin.math.min

object NativeOrtBenchmark {
    const val TAG = "ADLMS_NATIVE_BENCH"

    private const val YOLO_ASSET = "mvp_web/models/yolo11n_seg_416_fp32.onnx"
    private const val OCR_ASSET = "mvp_web/models/ppocr_rec.onnx"

    private data class BenchCase(
        val name: String,
        val assetPath: String,
        val shape: LongArray,
    )

    fun runAsync(context: Context, runs: Int = 10, onLine: (String) -> Unit = {}) {
        val appCtx = context.applicationContext
        Thread {
            fun emit(msg: String) {
                Log.i(TAG, msg)
                onLine(msg)
            }

            try {
                val cores = Runtime.getRuntime().availableProcessors()
                val threads = min(4, maxOf(2, cores))
                val am = appCtx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
                val memInfo = ActivityManager.MemoryInfo()
                am.getMemoryInfo(memInfo)
                val totalRamMb = memInfo.totalMem / (1024L * 1024L)
                val abis = Build.SUPPORTED_ABIS.joinToString(",")

                emit(
                    "[ADLMS_NATIVE_BENCH_START] device=${Build.MANUFACTURER} ${Build.MODEL} " +
                        "sdk=${Build.VERSION.SDK_INT} abis=$abis cores=$cores threads=$threads " +
                        "ramMb=$totalRamMb runs=$runs",
                )

                val yoloFile = extractAssetToCache(appCtx, YOLO_ASSET, "yolo11n_seg_416_fp32.onnx")
                val ocrFile = extractAssetToCache(appCtx, OCR_ASSET, "ppocr_rec.onnx")

                val cases = listOf(
                    BenchCase("yolo_1x3x416x416", yoloFile.absolutePath, longArrayOf(1, 3, 416, 416)),
                    BenchCase("ocr_24x3x48x96", ocrFile.absolutePath, longArrayOf(24, 3, 48, 96)),
                    BenchCase("ocr_16x3x48x96", ocrFile.absolutePath, longArrayOf(16, 3, 48, 96)),
                )

                val is64Bit = Build.SUPPORTED_ABIS.any { it.contains("64") }
                val providers = if (is64Bit) {
                    listOf("CPU_NEON", "XNNPACK", "NNAPI")
                } else {
                    emit("[ADLMS_NATIVE_INFO] 32-bit ABI detected ($abis): skipping XNNPACK (known SIGSEGV on armeabi-v7a OCR)")
                    listOf("CPU_NEON", "NNAPI")
                }
                val env = OrtEnvironment.getEnvironment()

                for (ep in providers) {
                    for (c in cases) {
                        runSingleCase(env, ep, c, threads, runs, ::emit)
                    }
                }

                emit("[ADLMS_NATIVE_BENCH_DONE] status=ok")
            } catch (t: Throwable) {
                Log.e(TAG, "[ADLMS_NATIVE_BENCH_ERROR] ${t.javaClass.simpleName}: ${t.message}", t)
                onLine("[ADLMS_NATIVE_BENCH_ERROR] ${t.javaClass.simpleName}: ${t.message}")
            }
        }.start()
    }

    private fun extractAssetToCache(context: Context, assetPath: String, fileName: String): File {
        val outFile = File(context.cacheDir, fileName)
        if (!outFile.exists() || outFile.length() == 0L) {
            context.assets.open(assetPath).use { input ->
                outFile.outputStream().use { output ->
                    input.copyTo(output)
                }
            }
        }
        return outFile
    }

    private fun runSingleCase(
        env: OrtEnvironment,
        ep: String,
        benchCase: BenchCase,
        threads: Int,
        runs: Int,
        emit: (String) -> Unit,
    ) {
        val opts = OrtSession.SessionOptions()
        try {
            opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            opts.setIntraOpNumThreads(threads)
            when (ep) {
                "XNNPACK" -> opts.addXnnpack(mapOf("intra_op_num_threads" to threads.toString()))
                "NNAPI" -> opts.addNnapi()
            }

            val tCreate0 = SystemClock.elapsedRealtimeNanos()
            val session = env.createSession(benchCase.assetPath, opts)
            val createMs = (SystemClock.elapsedRealtimeNanos() - tCreate0) / 1_000_000.0

            session.use { sess ->
                val inputName = sess.inputNames.first()
                var numel = 1L
                for (d in benchCase.shape) numel *= d
                val buf = FloatBuffer.allocate(numel.toInt())
                for (i in 0 until buf.capacity()) {
                    buf.put(((i % 255) / 255.0f) * 2.0f - 1.0f)
                }
                buf.rewind()

                val timesMs = DoubleArray(runs)
                OnnxTensor.createTensor(env, buf, benchCase.shape).use { tensor ->
                    val feeds = mapOf(inputName to tensor)
                    for (r in 0 until runs) {
                        val t0 = SystemClock.elapsedRealtimeNanos()
                        sess.run(feeds).use { /* dispose outputs immediately */ }
                        timesMs[r] = (SystemClock.elapsedRealtimeNanos() - t0) / 1_000_000.0
                    }
                }

                val coldMs = timesMs[0]
                val warm = if (runs > 1) timesMs.copyOfRange(1, runs).sorted() else listOf(coldMs)
                val warmMedian = warm[warm.size / 2]
                val warmMean = warm.average()
                val warmMin = warm.first()
                val warmMax = warm.last()

                emit(
                    String.format(
                        "[ADLMS_NATIVE_RESULT] ep=%s case=%s createMs=%.1f coldMs=%.1f " +
                            "warmMedianMs=%.1f warmMeanMs=%.1f warmMinMs=%.1f warmMaxMs=%.1f",
                        ep,
                        benchCase.name,
                        createMs,
                        coldMs,
                        warmMedian,
                        warmMean,
                        warmMin,
                        warmMax,
                    ),
                )
            }
        } catch (t: Throwable) {
            emit("[ADLMS_NATIVE_SKIP] ep=$ep case=${benchCase.name} reason=${t.javaClass.simpleName}: ${t.message}")
        } finally {
            opts.close()
        }
    }
}
