package cl.unab.adlms.deephalo

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {

    private lateinit var fileChooserHelper: FileChooserHelper
    private lateinit var exportBridge: ExportBridge
    private var webView: WebView? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null

    private val webCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            if (granted) {
                req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
            } else {
                req.deny()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent?.getBooleanExtra("native_bench", false) == true) {
            runNativeBenchmarkScreen(intent.getIntExtra("native_bench_runs", 10))
            return
        }
        fileChooserHelper = FileChooserHelper(this)
        exportBridge = ExportBridge(this)
        createAndBindWebView()
    }

    private fun runNativeBenchmarkScreen(runs: Int) {
        val tv = TextView(this).apply {
            textSize = 12f
            setPadding(24, 24, 24, 24)
            text = "Running ADLMS Native ORT Benchmark (runs=$runs)...\n"
        }
        val scroll = ScrollView(this).apply { addView(tv) }
        setContentView(scroll)
        NativeOrtBenchmark.runAsync(this, runs = runs) { line ->
            runOnUiThread {
                tv.append("$line\n")
                scroll.post { scroll.fullScroll(ScrollView.FOCUS_DOWN) }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createAndBindWebView() {
        WebView.setWebContentsDebuggingEnabled(true)
        val view = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = EdgeAssetClient(this@MainActivity) { recreateWebView() }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean = fileChooserHelper.onShowFileChooser(filePathCallback)

                override fun onPermissionRequest(request: PermissionRequest?) {
                    if (request == null) return
                    val validOrigin = request.origin?.host == EdgeAssetClient.ASSET_DOMAIN
                    val wantsVideo = request.resources?.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) == true
                    if (!validOrigin || !wantsVideo) {
                        request.deny()
                        return
                    }
                    runOnUiThread {
                        val hasCam = ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.CAMERA,
                        ) == PackageManager.PERMISSION_GRANTED
                        if (hasCam) {
                            request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                        } else {
                            pendingWebPermissionRequest?.deny()
                            pendingWebPermissionRequest = request
                            webCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                        }
                    }
                }

                override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                    if (request != null && pendingWebPermissionRequest == request) {
                        pendingWebPermissionRequest = null
                    }
                }

                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                    val msg = consoleMessage?.message() ?: return false
                    if (msg.startsWith("[ADLMS_BENCH")) {
                        Log.i("ADLMS_BENCH", msg)
                    }
                    return false
                }
            }
            addJavascriptInterface(exportBridge, "AndroidExport")
            addJavascriptInterface(NativeOrtBridge(this@MainActivity), "AndroidOrt")
            setDownloadListener(exportBridge)
        }
        webView = view
        setContentView(view)
        view.loadUrl(buildEntryUrl(intent))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        webView?.loadUrl(buildEntryUrl(intent))
    }

    private fun buildEntryUrl(intent: Intent?): String {
        val rawQuery = intent?.getStringExtra("bench_query")
            ?: intent?.data?.takeIf {
                it.scheme == "https" && it.host == EdgeAssetClient.ASSET_DOMAIN
            }?.encodedQuery
            ?: return EdgeAssetClient.ENTRY_URL
        val clean = rawQuery.trim().trimStart('?')
        if (clean.isEmpty() || !Regex("^[a-zA-Z0-9_=&]+$").matches(clean)) {
            return EdgeAssetClient.ENTRY_URL
        }
        val valid = clean.split('&').all { pair ->
            val parts = pair.split('=', limit = 2)
            if (parts.size != 2) return@all false
            when (parts[0]) {
                "bench" -> parts[1].toIntOrNull()?.let { it in 1..50 } ?: false
                "model" -> Regex("^[a-zA-Z0-9_]+$").matches(parts[1])
                "simd" -> parts[1] == "0" || parts[1] == "1"
                "ocr" -> parts[1] == "closed" || parts[1] == "ppocr"
                else -> false
            }
        }
        return if (valid) "${EdgeAssetClient.ENTRY_URL}?$clean" else EdgeAssetClient.ENTRY_URL
    }

    private fun recreateWebView() {
        webView = null
        createAndBindWebView()
    }

    override fun onDestroy() {
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
