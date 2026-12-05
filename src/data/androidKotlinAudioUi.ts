import type { AndroidProjectFile } from './androidBuildFiles';

export const ANDROID_KOTLIN_AUDIO_UI_FILES: AndroidProjectFile[] = [
  {
    id: 'assist-audio-engine',
    path: 'app/src/main/java/com/example/blindvision/audio/AssistAudioEngine.kt',
    name: 'AssistAudioEngine.kt',
    folder: 'Audio & Voice',
    language: 'kotlin',
    summary: 'Reuses a single ToneGenerator (fixes native AudioTrack crash), thread-safe AtomicLong cooldowns, and TTS echo flag.',
    fixesCount: 4,
    content: `package com.example.blindvision.audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Coordinates TextToSpeech, alarm ToneGenerator, and haptic VibrationEffect safely.
 *
 * Fixes from original MainActivity.kt:
 *  - Allocates ONE reusable ToneGenerator and releases it in release() — eliminates the
 *    native AudioTrack leak that crashed after ~30 obstacle alerts.
 *  - Replaces unsynchronized Long fields with AtomicLong / AtomicBoolean across threads.
 *  - Tracks isSpeaking via UtteranceProgressListener so SpeechRecognizer suppresses
 *    self-echo while TTS is talking.
 *  - Checks vibrator.hasVibrator() and sets alarm VibrationAttributes on Android 13+.
 */
class AssistAudioEngine(context: Context) : TextToSpeech.OnInitListener {

    private val appContext = context.applicationContext
    private var tts: TextToSpeech? = TextToSpeech(appContext, this)
    private var toneGenerator: ToneGenerator? = createToneGeneratorSafely()

    private val isTtsReady = AtomicBoolean(false)
    private val isSpeakingNow = AtomicBoolean(false)
    private val lastDangerAlertMs = AtomicLong(0L)
    private val lastTactileAlertMs = AtomicLong(0L)
    private val utteranceCounter = AtomicLong(0L)

    @Volatile
    var onSpeakingStateChanged: ((Boolean) -> Unit)? = null

    fun isCurrentlySpeaking(): Boolean = isSpeakingNow.get()

    override fun onInit(status: Int) {
        if (status != TextToSpeech.SUCCESS) return
        val engine = tts ?: return
        val langResult = engine.setLanguage(Locale.US)
        if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
            engine.language = Locale.getDefault()
        }
        engine.setSpeechRate(1.1f)
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                isSpeakingNow.set(true)
                onSpeakingStateChanged?.invoke(true)
            }

            override fun onDone(utteranceId: String?) {
                isSpeakingNow.set(false)
                onSpeakingStateChanged?.invoke(false)
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                isSpeakingNow.set(false)
                onSpeakingStateChanged?.invoke(false)
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                isSpeakingNow.set(false)
                onSpeakingStateChanged?.invoke(false)
            }
        })
        isTtsReady.set(true)
        speak("OptiGuide active. Navigation mode.", flush = true)
    }

    fun speak(text: String, flush: Boolean = false) {
        val cleaned = text.trim()
        if (!isTtsReady.get() || cleaned.isEmpty()) return

        // Suppress routine descriptions right after a critical obstacle alert
        if (!flush && System.currentTimeMillis() - lastDangerAlertMs.get() < DANGER_SUPPRESS_MS) {
            return
        }

        val queueMode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
        val utteranceId = "OPTIGUIDE_\${utteranceCounter.incrementAndGet()}"
        tts?.speak(cleaned, queueMode, null, utteranceId)
    }

    fun speakTactileIfReady(guidanceText: String) {
        val now = System.currentTimeMillis()
        val prev = lastTactileAlertMs.get()
        if (now - prev >= TACTILE_COOLDOWN_MS && lastTactileAlertMs.compareAndSet(prev, now)) {
            speak(guidanceText, flush = false)
        }
    }

    fun triggerDangerAlert(): Boolean {
        val now = System.currentTimeMillis()
        val prev = lastDangerAlertMs.get()
        if (now - prev < DANGER_COOLDOWN_MS) return false
        if (!lastDangerAlertMs.compareAndSet(prev, now)) return false

        vibrateDangerPattern()

        try {
            toneGenerator?.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK, 300)
        } catch (_: RuntimeException) {
            toneGenerator?.release()
            toneGenerator = createToneGeneratorSafely()
        }

        speak("Stop, obstacle ahead", flush = true)
        return true
    }

    fun stopSpeech() {
        tts?.stop()
        isSpeakingNow.set(false)
        onSpeakingStateChanged?.invoke(false)
    }

    fun release() {
        onSpeakingStateChanged = null
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        tts = null
        try {
            toneGenerator?.release()
        } catch (_: Exception) {
        }
        toneGenerator = null
    }

    private fun vibrateDangerPattern() {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            manager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        } ?: return

        if (!vibrator.hasVibrator()) return
        val effect = VibrationEffect.createWaveform(longArrayOf(0, 250, 100, 250), -1)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val attrs = VibrationAttributes.Builder()
                .setUsage(VibrationAttributes.USAGE_ALARM)
                .build()
            vibrator.vibrate(effect, attrs)
        } else {
            @Suppress("DEPRECATION")
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            @Suppress("DEPRECATION")
            vibrator.vibrate(effect, attrs)
        }
    }

    private fun createToneGeneratorSafely(): ToneGenerator? {
        return try {
            ToneGenerator(AudioManager.STREAM_ALARM, 100)
        } catch (_: RuntimeException) {
            null
        }
    }

    companion object {
        private const val DANGER_COOLDOWN_MS = 2200L
        private const val DANGER_SUPPRESS_MS = 2000L
        private const val TACTILE_COOLDOWN_MS = 3500L
    }
}
`,
  },
  {
    id: 'voice-command-controller',
    path: 'app/src/main/java/com/example/blindvision/audio/VoiceCommandController.kt',
    name: 'VoiceCommandController.kt',
    folder: 'Audio & Voice',
    language: 'kotlin',
    summary: 'Main-thread SpeechRecognizer with exponential error backoff, command debouncing, and TTS echo suppression.',
    fixesCount: 4,
    content: `package com.example.blindvision.audio

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.example.blindvision.model.VisionMode
import java.util.Locale
import kotlin.math.min
import kotlin.math.pow

/**
 * Lifecycle-safe hands-free voice command controller.
 *
 * Fixes from original MainActivity.kt:
 *  - Adds exponential backoff (450ms -> 8s) on SpeechRecognizer.onError(), stopping the
 *    infinite hot-loop ANR and mic lockup on ERROR_NO_MATCH / ERROR_RECOGNIZER_BUSY.
 *  - Pauses listening automatically while TTS is speaking so the app does not trigger on its own voice.
 *  - Debounces duplicate commands across onPartialResults and onResults (1200ms window).
 *  - Always dispatches start/stop/destroy on Android's Main Looper.
 */
class VoiceCommandController(
    private val context: Context,
    private val isTtsSpeaking: () -> Boolean,
    private val onStatusChanged: (String) -> Unit,
    private val onModeSelected: (VisionMode) -> Unit,
    private val onPauseRequested: () -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var enabled = false
    private var disposed = false
    private var consecutiveErrors = 0
    private var lastCommandText = ""
    private var lastCommandTimeMs = 0L

    private val recognizerIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault())
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
    }

    private val restartRunnable = Runnable {
        if (disposed || !enabled) return@Runnable
        if (isTtsSpeaking()) {
            scheduleRestart(400L)
            return@Runnable
        }
        try {
            recognizer?.startListening(recognizerIntent)
        } catch (_: Exception) {
            consecutiveErrors++
            scheduleRestart(computeBackoffMs(consecutiveErrors))
        }
    }

    fun start() {
        mainHandler.post {
            if (disposed) return@post
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                onStatusChanged("Speech recognition unavailable on this device")
                return@post
            }
            enabled = true
            consecutiveErrors = 0
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(context).also {
                    it.setRecognitionListener(listener)
                }
            }
            scheduleRestart(200L)
        }
    }

    fun pause() {
        mainHandler.post {
            enabled = false
            mainHandler.removeCallbacks(restartRunnable)
            try {
                recognizer?.cancel()
            } catch (_: Exception) {
            }
            onStatusChanged("Voice paused. Tap Resume Voice to listen again.")
        }
    }

    fun onTtsStateChanged(speaking: Boolean) {
        mainHandler.post {
            if (disposed || !enabled) return@post
            if (speaking) {
                mainHandler.removeCallbacks(restartRunnable)
                try {
                    recognizer?.cancel()
                } catch (_: Exception) {
                }
            } else {
                scheduleRestart(350L)
            }
        }
    }

    fun destroy() {
        mainHandler.post {
            disposed = true
            enabled = false
            mainHandler.removeCallbacksAndMessages(null)
            try {
                recognizer?.cancel()
                recognizer?.destroy()
            } catch (_: Exception) {
            }
            recognizer = null
        }
    }

    private fun scheduleRestart(delayMs: Long) {
        mainHandler.removeCallbacks(restartRunnable)
        if (!disposed && enabled) {
            mainHandler.postDelayed(restartRunnable, delayMs)
        }
    }

    private fun handleTranscript(raw: String) {
        if (isTtsSpeaking()) return
        val spoken = raw.lowercase(Locale.US).trim()
        if (spoken.isEmpty()) return

        val now = System.currentTimeMillis()
        if (spoken == lastCommandText && now - lastCommandTimeMs < COMMAND_DEBOUNCE_MS) {
            return
        }

        when {
            spoken.contains("stop listening") || spoken.contains("pause listening") -> {
                markHandled(spoken, now)
                onPauseRequested()
            }
            spoken.contains("navigation") || spoken.contains("navigate") -> {
                markHandled(spoken, now)
                onModeSelected(VisionMode.NAVIGATION)
            }
            spoken.contains("reading") || spoken.contains("read") || spoken.contains("text") -> {
                markHandled(spoken, now)
                onModeSelected(VisionMode.READING)
            }
            spoken.contains("surround") || spoken.contains("describe") -> {
                markHandled(spoken, now)
                onModeSelected(VisionMode.SURROUNDINGS)
            }
        }
    }

    private fun markHandled(text: String, now: Long) {
        lastCommandText = text
        lastCommandTimeMs = now
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
            consecutiveErrors = 0
            onStatusChanged("Listening: Navigation, Reading, Surroundings, Stop listening")
        }

        override fun onResults(results: Bundle?) {
            consecutiveErrors = 0
            val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            handleTranscript(matches?.joinToString(" ").orEmpty())
            scheduleRestart(350L)
        }

        override fun onPartialResults(partialResults: Bundle?) {
            val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            handleTranscript(matches?.firstOrNull().orEmpty())
        }

        override fun onError(error: Int) {
            if (!enabled || disposed) return
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                enabled = false
                onStatusChanged("Microphone permission required for voice commands")
                return
            }
            consecutiveErrors++
            val waitMs = computeBackoffMs(consecutiveErrors)
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                onStatusChanged("Listening: Navigation, Reading, Surroundings")
            } else {
                onStatusChanged("Voice retrying in \${waitMs}ms...")
            }
            scheduleRestart(waitMs)
        }

        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    companion object {
        private const val COMMAND_DEBOUNCE_MS = 1200L

        fun computeBackoffMs(errors: Int, baseMs: Long = 450L, maxMs: Long = 8000L): Long {
            if (errors <= 1) return baseMs
            val scaled = (baseMs * 2.0.pow((errors - 1).coerceAtMost(6))).toLong()
            return min(maxMs, scaled)
        }
    }
}
`,
  },
  {
    id: 'blind-assist-screen',
    path: 'app/src/main/java/com/example/blindvision/ui/BlindAssistScreen.kt',
    name: 'BlindAssistScreen.kt',
    folder: 'Compose UI',
    language: 'kotlin',
    summary: 'High-contrast TalkBack-accessible Compose UI with safeDrawingPadding, LiveRegion semantics, and debounced ESP32 IP connect.',
    fixesCount: 3,
    content: `package com.example.blindvision.ui

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.example.blindvision.audio.AssistAudioEngine
import com.example.blindvision.audio.VoiceCommandController
import com.example.blindvision.model.GeminiOutcome
import com.example.blindvision.model.StreamState
import com.example.blindvision.model.TactileGuidance
import com.example.blindvision.model.VisionMode
import com.example.blindvision.network.Esp32Client
import com.example.blindvision.network.GeminiVisionClient
import com.example.blindvision.vision.TactilePathAnalyzer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicReference

private const val DANGER_THRESHOLD_MM = 800
private const val SAMPLE_INTERVAL_MS = 1750L

@Composable
fun BlindAssistScreen(
    audioEngine: AssistAudioEngine,
    esp32Client: Esp32Client,
    geminiClient: GeminiVisionClient,
    tactileAnalyzer: TactilePathAnalyzer
) {
    val context = LocalContext.current

    // Draft input vs committed host avoids restarting sockets on every keystroke
    var draftHost by remember { mutableStateOf("192.168.1.50") }
    var activeHost by remember { mutableStateOf("192.168.1.50") }
    var hostError by remember { mutableStateOf<String?>(null) }

    var simulateStream by remember { mutableStateOf(true) }
    var activeMode by remember { mutableStateOf(VisionMode.NAVIGATION) }
    var isVoiceEnabled by remember { mutableStateOf(true) }
    var streamState by remember { mutableStateOf(StreamState.SIMULATED) }
    var distanceMm by remember { mutableIntStateOf(1650) }
    var tactileText by remember { mutableStateOf("Scanning path...") }
    var spokenText by remember { mutableStateOf("Live zero-capture loop ready.") }
    var voiceStatus by remember { mutableStateOf("Initializing voice commands...") }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }

    val latestFrameRef = remember { AtomicReference<Bitmap?>(null) }

    var hasAudioPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
        )
    }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasAudioPermission = granted
        if (!granted) {
            voiceStatus = "Microphone permission denied. Use large buttons below."
        }
    }

    LaunchedEffect(Unit) {
        if (!hasAudioPermission) {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    // Lifecycle-safe SpeechRecognizer with backoff & TTS echo suppression
    DisposableEffect(hasAudioPermission) {
        if (!hasAudioPermission) {
            return@DisposableEffect onDispose { }
        }
        val controller = VoiceCommandController(
            context = context,
            isTtsSpeaking = { audioEngine.isCurrentlySpeaking() },
            onStatusChanged = { voiceStatus = it },
            onModeSelected = { newMode ->
                if (newMode != activeMode) {
                    activeMode = newMode
                    audioEngine.speak("\${newMode.label} mode", flush = true)
                }
            },
            onPauseRequested = {
                isVoiceEnabled = false
                audioEngine.speak("Voice listening paused", flush = true)
            }
        )
        audioEngine.onSpeakingStateChanged = { speaking ->
            controller.onTtsStateChanged(speaking)
        }
        if (isVoiceEnabled) controller.start()

        onDispose {
            audioEngine.onSpeakingStateChanged = null
            controller.destroy()
        }
    }

    // 1. Live MJPEG or simulated camera frame producer
    LaunchedEffect(activeHost, simulateStream) {
        if (simulateStream) {
            streamState = StreamState.SIMULATED
            var tick = 0
            while (isActive) {
                val frame = withContext(Dispatchers.Default) {
                    TactilePathAnalyzer.generateSimulatedFrame(tick)
                }
                latestFrameRef.set(frame)
                previewBitmap = frame
                tick++
                delay(280L)
            }
        } else {
            esp32Client.streamMjpegFrames(
                rawHost = activeHost,
                onStateChange = { state -> streamState = state },
                onFrame = { bmp ->
                    latestFrameRef.set(bmp)
                    previewBitmap = bmp
                }
            )
        }
    }

    // 2. VL53L0X / VL53L1X millimeter distance poller (< 800mm triggers immediate danger interrupt)
    LaunchedEffect(activeHost, simulateStream) {
        var simTick = 0
        while (isActive) {
            val measured = if (simulateStream) {
                simTick++
                if (simTick % 40 in 1..4) 520 else 1650
            } else {
                esp32Client.fetchDistanceMm(activeHost)
            }

            if (measured != null) {
                distanceMm = measured
                if (measured < DANGER_THRESHOLD_MM) {
                    audioEngine.triggerDangerAlert()
                }
            }
            delay(350L)
        }
    }

    // 3. Automatic 1.75s Zero-Capture Loop (on-device yellow tactile check + Gemini Flash-Lite)
    LaunchedEffect(activeMode, simulateStream, activeHost) {
        while (isActive) {
            val frame = latestFrameRef.get()
            if (frame != null && !frame.isRecycled) {
                val tactile = withContext(Dispatchers.Default) {
                    tactileAnalyzer.analyzeBitmap(frame)
                }
                tactileText = tactile.guidance.spokenText
                if (tactile.guidance != TactileGuidance.NONE) {
                    audioEngine.speakTactileIfReady(tactile.guidance.spokenText)
                }

                when (val outcome = geminiClient.analyzeFrame(frame, activeMode, distanceMm)) {
                    is GeminiOutcome.Success -> {
                        spokenText = outcome.text
                        audioEngine.speak(outcome.text, flush = false)
                    }
                    is GeminiOutcome.Failure -> {
                        spokenText = outcome.userMessage
                        if (outcome.isKeyError) {
                            delay(8000L) // Avoid hammering invalid key
                        }
                    }
                }
            }
            delay(SAMPLE_INTERVAL_MS)
        }
    }

    val isDanger = distanceMm < DANGER_THRESHOLD_MM
    val bgCanvas = Color(0xFF0B0D10)
    val surface = Color(0xFF14171C)
    val tactileYellow = Color(0xFFF5C400)
    val dangerRed = Color(0xFFDC2626)
    val hairline = Color(0xFF262B34)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(bgCanvas)
            .safeDrawingPadding()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // High-contrast status + camera thumbnail panel
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(if (isDanger) dangerRed else surface)
                .border(2.dp, if (isDanger) Color.White else tactileYellow, RoundedCornerShape(12.dp))
                .padding(14.dp)
                .semantics {
                    liveRegion = if (isDanger) LiveRegionMode.Assertive else LiveRegionMode.Polite
                },
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isDanger) "STOP — \${distanceMm} mm" else "\${distanceMm} mm",
                    color = Color.White,
                    fontSize = 26.sp,
                    fontWeight = FontWeight.ExtraBold
                )
                Text(
                    text = tactileText,
                    color = if (isDanger) Color.White else tactileYellow,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = spokenText,
                    color = Color.White,
                    fontSize = 15.sp,
                    maxLines = 3
                )
            }

            previewBitmap?.let { bmp ->
                if (!bmp.isRecycled) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "Live smart glasses camera preview",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(width = 96.dp, height = 72.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .border(1.dp, hairline, RoundedCornerShape(8.dp))
                    )
                }
            }
        }

        // ESP32 IP address with Connect button + Simulate toggle
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = draftHost,
                onValueChange = {
                    draftHost = it
                    hostError = null
                },
                label = { Text("ESP32 IP", color = tactileYellow) },
                isError = hostError != null,
                singleLine = true,
                enabled = !simulateStream,
                modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = Color.White,
                    unfocusedTextColor = Color.White,
                    disabledTextColor = Color(0xFF7D8594),
                    focusedBorderColor = tactileYellow,
                    unfocusedBorderColor = hairline
                )
            )
            if (!simulateStream) {
                Button(
                    onClick = {
                        val valid = Esp32Client.validateAndNormalizeHost(draftHost)
                        if (valid == null) {
                            hostError = "Invalid IP"
                            audioEngine.speak("Invalid ESP32 address", flush = true)
                        } else {
                            activeHost = valid
                            audioEngine.speak("Connecting to ESP32", flush = true)
                        }
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = tactileYellow,
                        contentColor = Color.Black
                    ),
                    modifier = Modifier.height(52.dp)
                ) {
                    Text("Connect", fontWeight = FontWeight.Bold)
                }
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Simulate", color = Color.White, fontSize = 12.sp)
                Switch(
                    checked = simulateStream,
                    onCheckedChange = { enabled ->
                        simulateStream = enabled
                        audioEngine.speak(
                            if (enabled) "Simulation mode enabled" else "Live ESP32 stream enabled",
                            flush = true
                        )
                    },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.Black,
                        checkedTrackColor = tactileYellow
                    ),
                    modifier = Modifier.semantics {
                        contentDescription = "Simulate ESP32 camera stream toggle"
                    }
                )
            }
        }

        Text(
            text = "\${streamState.label} · $voiceStatus",
            color = Color(0xFF9BA3B0),
            fontSize = 13.sp
        )

        // Large TalkBack-friendly mode selection buttons
        VisionMode.entries.forEach { mode ->
            val isSelected = activeMode == mode
            Button(
                onClick = {
                    activeMode = mode
                    audioEngine.speak("\${mode.label} mode selected", flush = true)
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isSelected) tactileYellow else surface,
                    contentColor = if (isSelected) Color.Black else Color.White
                ),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .border(
                        width = if (isSelected) 3.dp else 1.dp,
                        color = if (isSelected) tactileYellow else hairline,
                        shape = RoundedCornerShape(14.dp)
                    )
                    .semantics {
                        selected = isSelected
                        contentDescription = "\${mode.label} mode. " +
                            if (isSelected) "Currently active." else "Double tap to switch."
                    }
            ) {
                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Text(
                        text = mode.label,
                        fontSize = 24.sp,
                        fontWeight = FontWeight.ExtraBold
                    )
                }
            }
        }

        Button(
            onClick = {
                isVoiceEnabled = !isVoiceEnabled
                audioEngine.speak(
                    if (isVoiceEnabled) "Voice listening active" else "Voice listening paused",
                    flush = true
                )
            },
            colors = ButtonDefaults.buttonColors(
                containerColor = surface,
                contentColor = Color.White
            ),
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier
                .fillMaxWidth()
                .height(60.dp)
                .border(1.dp, tactileYellow, RoundedCornerShape(14.dp))
                .semantics {
                    contentDescription = if (isVoiceEnabled) {
                        "Voice listening active. Double tap to pause."
                    } else {
                        "Voice listening paused. Double tap to resume."
                    }
                }
        ) {
            Text(
                text = if (isVoiceEnabled) "Pause Voice Listening" else "Resume Voice Listening",
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )
        }
    }
}
`,
  },
  {
    id: 'theme-kt',
    path: 'app/src/main/java/com/example/blindvision/ui/theme/Theme.kt',
    name: 'Theme.kt',
    folder: 'Compose UI',
    language: 'kotlin',
    summary: 'Unified high-contrast Material 3 dark theme under com.example.blindvision (fixes package mismatch).',
    fixesCount: 1,
    content: `package com.example.blindvision.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val HighContrastDarkScheme = darkColorScheme(
    primary = Color(0xFFF5C400),
    onPrimary = Color(0xFF0B0D10),
    background = Color(0xFF0B0D10),
    onBackground = Color(0xFFF3F5F8),
    surface = Color(0xFF14171C),
    onSurface = Color(0xFFF3F5F8),
    error = Color(0xFFDC2626),
    onError = Color(0xFFFFFFFF)
)

@Composable
fun OptiGuideTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = HighContrastDarkScheme,
        content = content
    )
}
`,
  },
  {
    id: 'tactile-unit-test',
    path: 'app/src/test/java/com/example/blindvision/TactilePathAnalyzerTest.kt',
    name: 'TactilePathAnalyzerTest.kt',
    folder: 'Tests & Firmware',
    language: 'kotlin',
    summary: 'JUnit 4 unit tests covering tactile paving guidance, host validation, and backoff math.',
    fixesCount: 1,
    content: `package com.example.blindvision

import com.example.blindvision.audio.VoiceCommandController
import com.example.blindvision.model.TactileGuidance
import com.example.blindvision.network.Esp32Client
import com.example.blindvision.network.GeminiVisionClient
import com.example.blindvision.vision.TactilePathAnalyzer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TactilePathAnalyzerTest {

    private val analyzer = TactilePathAnalyzer()

    private fun makeRoi(width: Int, height: Int, startFrac: Float?, endFrac: Float?): IntArray {
        val pixels = IntArray(width * height)
        val gray = (0xFF shl 24) or (95 shl 16) or (100 shl 8) or 105
        val yellow = (0xFF shl 24) or (245 shl 16) or (200 shl 8) or 12
        for (y in 0 until height) {
            for (x in 0 until width) {
                val frac = x.toFloat() / width
                val isYellow = startFrac != null && endFrac != null && frac in startFrac..endFrac
                pixels[y * width + x] = if (isYellow) yellow else gray
            }
        }
        return pixels
    }

    @Test
    fun centeredYellowStripReportsOnPath() {
        val roi = makeRoi(160, 60, 0.38f, 0.62f)
        assertEquals(TactileGuidance.ON_PATH, analyzer.analyzeRoiPixels(roi, 160, 60).guidance)
    }

    @Test
    fun leftYellowStripReportsDriftingRight() {
        val roi = makeRoi(160, 60, 0.05f, 0.22f)
        assertEquals(TactileGuidance.DRIFTING_RIGHT, analyzer.analyzeRoiPixels(roi, 160, 60).guidance)
    }

    @Test
    fun rightYellowStripReportsDriftingLeft() {
        val roi = makeRoi(160, 60, 0.78f, 0.95f)
        assertEquals(TactileGuidance.DRIFTING_LEFT, analyzer.analyzeRoiPixels(roi, 160, 60).guidance)
    }

    @Test
    fun hostValidatorAcceptsValidIpAndRejectsBadInput() {
        assertEquals("192.168.1.50", Esp32Client.validateAndNormalizeHost("http://192.168.1.50/"))
        assertNull(Esp32Client.validateAndNormalizeHost("192.168.999.1"))
        assertNull(Esp32Client.validateAndNormalizeHost("192.168.1.50/stream"))
    }

    @Test
    fun speechBackoffCapsAtMaximumDelay() {
        assertEquals(450L, VoiceCommandController.computeBackoffMs(1))
        assertEquals(900L, VoiceCommandController.computeBackoffMs(2))
        assertEquals(8000L, VoiceCommandController.computeBackoffMs(9))
    }

    @Test
    fun wordLimitCapsGeminiOutputAtFifteenWords() {
        val input = (1..20).joinToString(" ") { "word$it" }
        assertEquals(15, GeminiVisionClient.enforceWordLimit(input, 15).split(" ").size)
    }
}
`,
  },
];
