import type { AndroidProjectFile } from './androidBuildFiles';

export const ANDROID_KOTLIN_CORE_FILES: AndroidProjectFile[] = [
  {
    id: 'main-activity',
    path: 'app/src/main/java/com/example/blindvision/MainActivity.kt',
    name: 'MainActivity.kt',
    folder: 'Kotlin Core',
    language: 'kotlin',
    summary: 'Thin, lifecycle-safe entry point hosting AssistAudioEngine, GeminiVisionClient, and edge-to-edge Compose UI.',
    fixesCount: 3,
    content: `package com.example.blindvision

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.example.blindvision.audio.AssistAudioEngine
import com.example.blindvision.network.Esp32Client
import com.example.blindvision.network.GeminiVisionClient
import com.example.blindvision.ui.BlindAssistScreen
import com.example.blindvision.ui.theme.OptiGuideTheme
import com.example.blindvision.vision.TactilePathAnalyzer

/**
 * Refactored entry point for OptiGuide (com.example.blindvision).
 *
 * All heavy logic (audio/haptics, MJPEG streaming, Gemini REST fallback,
 * yellow tactile HSV math, and debounced speech recognition) is isolated
 * in dedicated classes so nothing leaks across recompositions or shutdown.
 */
class MainActivity : ComponentActivity() {

    private lateinit var audioEngine: AssistAudioEngine
    private lateinit var esp32Client: Esp32Client
    private lateinit var geminiClient: GeminiVisionClient
    private val tactileAnalyzer = TactilePathAnalyzer()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Android 15 (SDK 35) edge-to-edge safe bar styling
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.BLACK),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.BLACK)
        )

        audioEngine = AssistAudioEngine(applicationContext)
        esp32Client = Esp32Client()
        geminiClient = GeminiVisionClient(apiKey = BuildConfig.GEMINI_API_KEY)

        setContent {
            OptiGuideTheme {
                BlindAssistScreen(
                    audioEngine = audioEngine,
                    esp32Client = esp32Client,
                    geminiClient = geminiClient,
                    tactileAnalyzer = tactileAnalyzer
                )
            }
        }
    }

    override fun onStop() {
        super.onStop()
        // Prevent audio queues from speaking stale warnings in the background
        if (isFinishing) {
            audioEngine.stopSpeech()
        }
    }

    override fun onDestroy() {
        audioEngine.release()
        esp32Client.shutdown()
        geminiClient.shutdown()
        super.onDestroy()
    }
}
`,
  },
  {
    id: 'vision-models',
    path: 'app/src/main/java/com/example/blindvision/model/VisionModels.kt',
    name: 'VisionModels.kt',
    folder: 'Kotlin Core',
    language: 'kotlin',
    summary: 'Immutable domain models for VisionMode, TactileResult, ConnectionState, and GeminiOutcome.',
    fixesCount: 1,
    content: `package com.example.blindvision.model

enum class VisionMode(val label: String, val modePrompt: String) {
    NAVIGATION(
        label = "Navigation",
        modePrompt = "Focus strictly on immediate walking path hazards, steps, curbs, doorways, or moving obstacles ahead."
    ),
    READING(
        label = "Reading",
        modePrompt = "Read EVERY visible word, sign, label, printed line, number, time, and price verbatim from top to bottom. Zero filler."
    ),
    SURROUNDINGS(
        label = "Surroundings",
        modePrompt = "Briefly describe the room, street, objects, or people around the user in under 15 words."
    )
}

enum class TactileGuidance(val spokenText: String) {
    ON_PATH("On yellow path"),
    DRIFTING_LEFT("Drifting left"),
    DRIFTING_RIGHT("Drifting right"),
    NONE("No tactile path")
}

data class TactileResult(
    val guidance: TactileGuidance,
    val coverageRatio: Float,
    val centroidX: Float?
)

enum class StreamState(val label: String) {
    SIMULATED("Simulated feed"),
    CONNECTING("Connecting to ESP32-CAM..."),
    CONNECTED("ESP32-CAM connected"),
    RECONNECTING("Reconnecting...")
}

sealed interface GeminiOutcome {
    data class Success(
        val text: String,
        val modelUsed: String,
        val latencyMs: Long
    ) : GeminiOutcome

    data class Failure(
        val userMessage: String,
        val isKeyError: Boolean = false,
        val isRateLimit: Boolean = false
    ) : GeminiOutcome
}
`,
  },
  {
    id: 'tactile-analyzer-kt',
    path: 'app/src/main/java/com/example/blindvision/vision/TactilePathAnalyzer.kt',
    name: 'TactilePathAnalyzer.kt',
    folder: 'Kotlin Core',
    language: 'kotlin',
    summary: 'Bulk getPixels() HSV yellow paving detector (~20x faster than nested getPixel JNI calls).',
    fixesCount: 2,
    content: `package com.example.blindvision.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import com.example.blindvision.model.TactileGuidance
import com.example.blindvision.model.TactileResult
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Fast, allocation-light yellow tactile paving detector.
 *
 * Fixes from original MainActivity.kt:
 *  - Replaces thousands of per-pixel JNI calls (bitmap.getPixel) with a single getPixels() copy.
 *  - Splits pure ARGB pixel array math into analyzePixels() for fast JVM unit tests.
 *  - Guards recycled/empty bitmaps so corrupted frames never crash the loop.
 */
class TactilePathAnalyzer(
    private val minHue: Float = 36f,
    private val maxHue: Float = 66f,
    private val minSaturation: Float = 0.38f,
    private val minValue: Float = 0.36f,
    private val minCoverage: Float = 0.045f,
    private val leftBoundary: Float = 0.38f,
    private val rightBoundary: Float = 0.62f,
    private val sampleStep: Int = 3
) {
    fun analyzeBitmap(bitmap: Bitmap): TactileResult {
        if (bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) {
            return TactileResult(TactileGuidance.NONE, 0f, null)
        }
        val width = bitmap.width
        val height = bitmap.height
        val startY = height / 2
        val roiHeight = height - startY
        if (roiHeight <= 0) {
            return TactileResult(TactileGuidance.NONE, 0f, null)
        }

        val pixels = IntArray(width * roiHeight)
        bitmap.getPixels(pixels, 0, width, 0, startY, width, roiHeight)
        return analyzeRoiPixels(pixels, width, roiHeight)
    }

    /**
     * Pure JVM-testable entry point accepting bottom-half ARGB_8888 pixels.
     *
     * Perspective:
     *  - Yellow tiles on the LEFT of frame  -> user stepped RIGHT -> DRIFTING_RIGHT.
     *  - Yellow tiles on the RIGHT of frame -> user stepped LEFT  -> DRIFTING_LEFT.
     */
    fun analyzeRoiPixels(pixels: IntArray, width: Int, roiHeight: Int): TactileResult {
        if (width <= 0 || roiHeight <= 0 || pixels.size < width * roiHeight) {
            return TactileResult(TactileGuidance.NONE, 0f, null)
        }

        val step = max(1, sampleStep)
        var yellowCount = 0
        var yellowXSum = 0L
        var totalSampled = 0

        for (y in 0 until roiHeight step step) {
            val rowOffset = y * width
            for (x in 0 until width step step) {
                totalSampled++
                val argb = pixels[rowOffset + x]
                val r = (argb ushr 16) and 0xFF
                val g = (argb ushr 8) and 0xFF
                val b = argb and 0xFF

                // Fast rejection before floating-point HSV conversion
                if (r < 90 || g < 75 || b > (r * 0.72f)) continue

                val maxC = max(r, max(g, b)) / 255f
                val minC = min(r, min(g, b)) / 255f
                val delta = maxC - minC
                if (maxC < minValue || delta <= 0f) continue

                val sat = delta / maxC
                if (sat < minSaturation) continue

                val rn = r / 255f
                val gn = g / 255f
                val bn = b / 255f
                var hue = when {
                    maxC == rn -> 60f * (((gn - bn) / delta) % 6f)
                    maxC == gn -> 60f * (((bn - rn) / delta) + 2f)
                    else -> 60f * (((rn - gn) / delta) + 4f)
                }
                if (hue < 0f) hue += 360f

                if (hue in minHue..maxHue) {
                    yellowCount++
                    yellowXSum += x
                }
            }
        }

        if (totalSampled == 0) return TactileResult(TactileGuidance.NONE, 0f, null)
        val coverage = yellowCount.toFloat() / totalSampled.toFloat()
        if (coverage < minCoverage || yellowCount == 0) {
            return TactileResult(TactileGuidance.NONE, coverage, null)
        }

        val centroidX = (yellowXSum.toFloat() / yellowCount.toFloat()) / width.toFloat()
        val guidance = when {
            centroidX < leftBoundary -> TactileGuidance.DRIFTING_RIGHT
            centroidX > rightBoundary -> TactileGuidance.DRIFTING_LEFT
            else -> TactileGuidance.ON_PATH
        }

        return TactileResult(guidance, coverage, centroidX)
    }

    companion object {
        /** Draws a realistic QVGA simulated sidewalk frame for Android Studio testing without hardware. */
        fun generateSimulatedFrame(tick: Int): Bitmap {
            val width = 320
            val height = 240
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)

            // Sidewalk concrete background
            canvas.drawColor(Color.rgb(88, 93, 99))

            // Horizon sky strip
            val skyPaint = Paint().apply { color = Color.rgb(165, 178, 190) }
            canvas.drawRect(0f, 0f, width.toFloat(), height * 0.42f, skyPaint)

            // Oscillating yellow tactile paving strip
            val offset = (sin(tick * 0.18) * 88.0).toFloat()
            val stripWidth = 76f
            val left = (width / 2f) - (stripWidth / 2f) + offset
            val tilePaint = Paint().apply { color = Color.rgb(245, 200, 12) }
            canvas.drawRect(left, height * 0.44f, left + stripWidth, height.toFloat(), tilePaint)

            // Subtle ribbed grooves for visual realism
            val groovePaint = Paint().apply {
                color = Color.rgb(204, 162, 0)
                strokeWidth = 2f
            }
            for (i in 1..4) {
                val gx = left + (stripWidth / 5f) * i
                canvas.drawLine(gx, height * 0.44f, gx, height.toFloat(), groovePaint)
            }
            return bitmap
        }
    }
}
`,
  },
  {
    id: 'esp32-client-kt',
    path: 'app/src/main/java/com/example/blindvision/network/Esp32Client.kt',
    name: 'Esp32Client.kt',
    folder: 'Kotlin Core',
    language: 'kotlin',
    summary: 'Bounded chunked MJPEG parser (512 KB cap prevents OOM), proper socket cleanup, and validated ESP host URLs.',
    fixesCount: 4,
    content: `package com.example.blindvision.network

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.example.blindvision.model.StreamState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

/**
 * Manages ESP32-CAM live MJPEG streaming (:81/stream) and VL53L0X/1X polling (/distance).
 *
 * Fixes from original MainActivity.kt:
 *  - Bounds JPEG frame buffer at 512 KB so dropped 0xFFD9 markers over weak Wi-Fi cannot trigger OutOfMemoryError.
 *  - Reads 4 KB chunks instead of single-byte input.read() calls.
 *  - Always closes Response / InputStream via Kotlin .use { } to prevent socket leaks.
 *  - Rethrows CancellationException instead of swallowing coroutine cancellation.
 *  - Validates IPv4 / local hostname before building URLs.
 */
class Esp32Client {

    private val streamHttp = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val sensorHttp = OkHttpClient.Builder()
        .connectTimeout(900, TimeUnit.MILLISECONDS)
        .readTimeout(900, TimeUnit.MILLISECONDS)
        .build()

    suspend fun streamMjpegFrames(
        rawHost: String,
        onStateChange: (StreamState) -> Unit,
        onFrame: (Bitmap) -> Unit
    ) = withContext(Dispatchers.IO) {
        val host = validateAndNormalizeHost(rawHost) ?: run {
            onStateChange(StreamState.RECONNECTING)
            return@withContext
        }

        val streamUrl = "http://$host:81/stream"
        var backoffMs = 1000L

        while (currentCoroutineContext().isActive) {
            onStateChange(if (backoffMs == 1000L) StreamState.CONNECTING else StreamState.RECONNECTING)
            val request = Request.Builder().url(streamUrl).get().build()
            val call = streamHttp.newCall(request)

            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) {
                        throw IllegalStateException("HTTP \${response.code}")
                    }
                    val bodyStream = response.body?.byteStream()
                        ?: throw IllegalStateException("Empty stream body")

                    backoffMs = 1000L
                    onStateChange(StreamState.CONNECTED)

                    val chunk = ByteArray(4096)
                    val frameBuffer = ByteArrayOutputStream(32 * 1024)
                    var prev = -1
                    var inFrame = false

                    while (currentCoroutineContext().isActive) {
                        val read = bodyStream.read(chunk)
                        if (read == -1) break

                        for (i in 0 until read) {
                            val curr = chunk[i].toInt() and 0xFF
                            if (prev == 0xFF && curr == 0xD8) {
                                frameBuffer.reset()
                                frameBuffer.write(0xFF)
                                frameBuffer.write(0xD8)
                                inFrame = true
                            } else if (inFrame) {
                                if (frameBuffer.size() >= MAX_FRAME_BYTES) {
                                    // Corrupt / truncated frame — drop safely to prevent OOM
                                    frameBuffer.reset()
                                    inFrame = false
                                } else {
                                    frameBuffer.write(curr)
                                    if (prev == 0xFF && curr == 0xD9) {
                                        val bytes = frameBuffer.toByteArray()
                                        decodeDownsampled(bytes)?.let(onFrame)
                                        frameBuffer.reset()
                                        inFrame = false
                                    }
                                }
                            }
                            prev = curr
                        }
                    }
                }
            } catch (ce: CancellationException) {
                call.cancel()
                throw ce
            } catch (_: Exception) {
                call.cancel()
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(6000L)
            }
        }
    }

    suspend fun fetchDistanceMm(rawHost: String): Int? = withContext(Dispatchers.IO) {
        val host = validateAndNormalizeHost(rawHost) ?: return@withContext null
        val request = Request.Builder()
            .url("http://$host/distance")
            .header("Cache-Control", "no-store")
            .get()
            .build()
        val call = sensorHttp.newCall(request)
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) return@withContext null
                val body = response.body?.string().orEmpty()
                val mm = JSONObject(body).optInt("mm", -1)
                if (mm in 0..10_000) mm else null
            }
        } catch (ce: CancellationException) {
            call.cancel()
            throw ce
        } catch (_: Exception) {
            null
        }
    }

    fun shutdown() {
        streamHttp.dispatcher.cancelAll()
        sensorHttp.dispatcher.cancelAll()
        streamHttp.connectionPool.evictAll()
        sensorHttp.connectionPool.evictAll()
    }

    private fun decodeDownsampled(jpegBytes: ByteArray): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sampleSize = 1
        while (bounds.outWidth / sampleSize > MAX_DECODE_WIDTH) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        return BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size, decodeOpts)
    }

    companion object {
        private const val MAX_FRAME_BYTES = 512 * 1024
        private const val MAX_DECODE_WIDTH = 640

        private val IPV4_REGEX = Regex("^(\\\\d{1,3})\\\\.(\\\\d{1,3})\\\\.(\\\\d{1,3})\\\\.(\\\\d{1,3})$")
        private val HOST_REGEX = Regex("^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\\\\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$")

        fun validateAndNormalizeHost(raw: String): String? {
            val cleaned = raw.trim()
                .removePrefix("http://")
                .removePrefix("https://")
                .trimEnd('/')
            if (cleaned.isEmpty() || cleaned.contains('/') || cleaned.contains('@') || cleaned.contains(' ')) {
                return null
            }
            val ipMatch = IPV4_REGEX.matchEntire(cleaned)
            if (ipMatch != null) {
                val octets = ipMatch.groupValues.drop(1).map { it.toIntOrNull() ?: return null }
                return if (octets.all { it in 0..255 }) octets.joinToString(".") else null
            }
            return if (HOST_REGEX.matches(cleaned) && cleaned.all { !it.isWhitespace() } && cleaned.any { it.isLetter() }) {
                cleaned.lowercase()
            } else {
                null
            }
        }
    }
}
`,
  },
  {
    id: 'gemini-client-kt',
    path: 'app/src/main/java/com/example/blindvision/network/GeminiVisionClient.kt',
    name: 'GeminiVisionClient.kt',
    folder: 'Kotlin Core',
    language: 'kotlin',
    summary: 'Replaces deprecated generativeai:0.9.0 SDK with clean OkHttp REST client, x-goog-api-key header, and 404 fallback chain.',
    fixesCount: 3,
    content: `package com.example.blindvision.network

import android.graphics.Bitmap
import android.util.Base64
import com.example.blindvision.model.GeminiOutcome
import com.example.blindvision.model.VisionMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Direct REST client for Gemini Flash-Lite multimodal vision.
 *
 * Fixes from original MainActivity.kt:
 *  - Drops deprecated com.google.ai.client.generativeai:0.9.0 (which crashes/deserializes poorly on new models).
 *  - Sends API key via x-goog-api-key HTTP header (never appended to URL query logs).
 *  - Caches HTTP 404 model skips so fallback (gemini-3.5-flash-lite -> gemini-3.1-flash-lite -> gemini-2.5-flash-lite)
 *    does not waste 500ms+ on every single 1.75s frame tick.
 *  - Surfaces actionable errors (missing/invalid key, rate limit) instead of silently returning "".
 */
class GeminiVisionClient(
    private val apiKey: String,
    private val modelChain: List<String> = listOf(
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash-lite"
    )
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .writeTimeout(8, TimeUnit.SECONDS)
        .build()

    private val unavailableUntilMs = ConcurrentHashMap<String, Long>()

    suspend fun analyzeFrame(
        bitmap: Bitmap,
        mode: VisionMode,
        distanceMm: Int
    ): GeminiOutcome = withContext(Dispatchers.IO) {
        if (apiKey.isBlank() || apiKey == "YOUR_GEMINI_API_KEY_HERE") {
            return@withContext GeminiOutcome.Failure(
                userMessage = "Add GEMINI_API_KEY in local.properties and rebuild.",
                isKeyError = true
            )
        }

        if (bitmap.isRecycled) {
            return@withContext GeminiOutcome.Failure("Skipped recycled camera frame.")
        }

        val isReading = mode == VisionMode.READING
        val jpegBase64 = encodeResizedJpeg(bitmap, highResOcr = isReading)
        val payloadJson = buildRequestPayload(jpegBase64, mode, distanceMm)
        val startedAt = System.currentTimeMillis()
        val now = System.currentTimeMillis()

        val activeModels = modelChain.filter { (unavailableUntilMs[it] ?: 0L) <= now }
            .ifEmpty { modelChain }

        var sawRateLimit = false
        var lastError = "Network timeout"

        for (model in activeModels) {
            val url = "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent"
            val request = Request.Builder()
                .url(url)
                .header("x-goog-api-key", apiKey)
                .header("Content-Type", "application/json")
                .post(payloadJson.toRequestBody(JSON_MEDIA_TYPE))
                .build()

            val call = http.newCall(request)
            try {
                call.execute().use { response ->
                    val bodyStr = response.body?.string().orEmpty()
                    when {
                        response.isSuccessful -> {
                            val parsed = extractText(bodyStr)
                            val wordCap = if (isReading) 60 else 15
                            val concise = enforceWordLimit(parsed, wordCap)
                            return@withContext GeminiOutcome.Success(
                                text = concise.ifBlank {
                                    if (isReading) "No text visible." else "No clear hazard detected."
                                },
                                modelUsed = model,
                                latencyMs = System.currentTimeMillis() - startedAt
                            )
                        }
                        response.code == 404 -> {
                            unavailableUntilMs[model] = System.currentTimeMillis() + SKIP_404_MS
                            lastError = "Model $model unavailable (404)"
                        }
                        response.code == 400 || response.code == 401 || response.code == 403 -> {
                            return@withContext GeminiOutcome.Failure(
                                userMessage = "Invalid or unauthorized GEMINI_API_KEY (HTTP \${response.code}).",
                                isKeyError = true
                            )
                        }
                        response.code == 429 -> {
                            sawRateLimit = true
                            lastError = "Rate limit exceeded (429)"
                        }
                        else -> {
                            lastError = "HTTP \${response.code}"
                        }
                    }
                }
            } catch (ce: CancellationException) {
                call.cancel()
                throw ce
            } catch (ex: Exception) {
                call.cancel()
                lastError = ex.message ?: "Connection failed"
            }
        }

        GeminiOutcome.Failure(
            userMessage = if (sawRateLimit) "Gemini quota busy — retrying shortly." else "Vision error: $lastError",
            isRateLimit = sawRateLimit
        )
    }

    fun shutdown() {
        http.dispatcher.cancelAll()
        http.connectionPool.evictAll()
    }

    private fun encodeResizedJpeg(source: Bitmap, highResOcr: Boolean): String {
        val targetWidth = if (highResOcr) 960 else 480
        val jpegQuality = if (highResOcr) 86 else 62
        val scaled = if (source.width > targetWidth) {
            val ratio = targetWidth.toFloat() / source.width.toFloat()
            val targetHeight = (source.height * ratio).toInt().coerceAtLeast(1)
            Bitmap.createScaledBitmap(source, targetWidth, targetHeight, true)
        } else {
            source
        }

        val out = ByteArrayOutputStream(if (highResOcr) 64 * 1024 else 20 * 1024)
        scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality, out)
        if (scaled !== source) {
            scaled.recycle()
        }
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    private fun buildRequestPayload(base64Jpeg: String, mode: VisionMode, distanceMm: Int): String {
        val isReading = mode == VisionMode.READING
        val prompt = if (isReading) {
            "Mode: Reading. \${mode.modePrompt}"
        } else {
            "Mode: \${mode.label}. \${mode.modePrompt} Distance ahead: $distanceMm mm."
        }
        val systemText = if (isReading) SYSTEM_INSTRUCTION_READING else SYSTEM_INSTRUCTION

        val root = JSONObject().apply {
            put(
                "system_instruction",
                JSONObject().put(
                    "parts",
                    JSONArray().put(JSONObject().put("text", systemText))
                )
            )
            put(
                "contents",
                JSONArray().put(
                    JSONObject().put(
                        "parts",
                        JSONArray()
                            .put(
                                JSONObject().put(
                                    "inline_data",
                                    JSONObject()
                                        .put("mime_type", "image/jpeg")
                                        .put("data", base64Jpeg)
                                )
                            )
                            .put(JSONObject().put("text", prompt))
                    )
                )
            )
            put(
                "generationConfig",
                JSONObject()
                    .put("temperature", 0.1)
                    .put("maxOutputTokens", if (isReading) 200 else 48)
            )
        }
        return root.toString()
    }

    private fun extractText(rawJson: String): String {
        val root = JSONObject(rawJson)
        val candidates = root.optJSONArray("candidates") ?: return ""
        val first = candidates.optJSONObject(0) ?: return ""
        val content = first.optJSONObject("content") ?: return ""
        val parts = content.optJSONArray("parts") ?: return ""
        return buildString {
            for (i in 0 until parts.length()) {
                append(parts.optJSONObject(i)?.optString("text").orEmpty())
                if (i < parts.length() - 1) append(' ')
            }
        }.trim()
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val SKIP_404_MS = 15 * 60 * 1000L

        const val SYSTEM_INSTRUCTION =
            "You are the eyes for a blind person. Identify immediate obstacles, hazards, or surroundings in under 15 words. Be direct and use zero filler words."

        const val SYSTEM_INSTRUCTION_READING =
            "You are an ultra-accurate sign and text reader for a blind person. Transcribe ALL visible text verbatim top-to-bottom (signs, headings, labels, numbers, prices, times) with zero filler. If no text is visible, say No text visible."

        fun enforceWordLimit(raw: String, maxWords: Int): String {
            val words = raw.trim().split(Regex("\\\\s+")).filter { it.isNotEmpty() }
            if (words.size <= maxWords) return words.joinToString(" ")
            return words.take(maxWords).joinToString(" ").trimEnd(',', ';', ':', '-')
        }
    }
}
`,
  },
];
