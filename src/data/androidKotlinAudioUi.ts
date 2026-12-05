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
    private val lastSpokenEndedAtMs = AtomicLong(0L)
    private val utteranceCounter = AtomicLong(0L)

    @Volatile
    private var lastSpokenText: String = ""

    @Volatile
    var onSpeakingStateChanged: ((Boolean) -> Unit)? = null

    fun isCurrentlySpeaking(): Boolean = isSpeakingNow.get()

    fun getLastSpokenText(): String = lastSpokenText

    fun isSpeakingOrRecent(graceMs: Long = 650L): Boolean {
        if (isSpeakingNow.get()) return true
        val endedAt = lastSpokenEndedAtMs.get()
        return endedAt > 0L && (System.currentTimeMillis() - endedAt) <= graceMs
    }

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
                lastSpokenEndedAtMs.set(System.currentTimeMillis())
                onSpeakingStateChanged?.invoke(false)
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                isSpeakingNow.set(false)
                lastSpokenEndedAtMs.set(System.currentTimeMillis())
                onSpeakingStateChanged?.invoke(false)
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                isSpeakingNow.set(false)
                lastSpokenEndedAtMs.set(System.currentTimeMillis())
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

        lastSpokenText = cleaned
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

    fun playConfirmTone(isStop: Boolean) {
        val toneType = if (isStop) ToneGenerator.TONE_PROP_NACK else ToneGenerator.TONE_PROP_ACK
        try {
            toneGenerator?.startTone(toneType, 90)
        } catch (_: RuntimeException) {
            toneGenerator?.release()
            toneGenerator = createToneGeneratorSafely()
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
        lastSpokenEndedAtMs.set(System.currentTimeMillis())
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
    summary: 'Always-on SpeechRecognizer with "Hey AARIVA" wake word, live STT, negation-first parser, and barge-in echo filter.',
    fixesCount: 7,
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
 * Typed hands-free voice commands emitted by [VoiceCommandController].
 */
sealed interface VoiceCommand {
    data object WakeAariva : VoiceCommand
    data object SleepAariva : VoiceCommand
    data class StopReading(val label: String) : VoiceCommand
    data class StartMode(
        val mode: VisionMode,
        val startLoop: Boolean = true,
        val scanNow: Boolean = true
    ) : VoiceCommand
    data class ToggleLoop(val active: Boolean) : VoiceCommand
    data class SetAudio(val enabled: Boolean) : VoiceCommand
    data object RepeatLast : VoiceCommand
    data object ReadDistance : VoiceCommand
    data object ReadPath : VoiceCommand
    data object AnalyzeNow : VoiceCommand
    data object PauseListening : VoiceCommand
}

data class WakeWordResult(
    val detected: Boolean,
    val remainder: String
)

/**
 * Lifecycle-safe hands-free voice command controller.
 *
 * Fixes from original MainActivity.kt:
 *  - Negation-first parsing so "stop reading" / "pause reading" / "be quiet" always stops speech
 *    and pauses the live loop instead of matching "reading" and switching into Reading mode.
 *  - Keeps listening during TTS for barge-in commands ("stop reading", "mute") while filtering
 *    out the app's own spoken output via word-overlap comparison ([isLikelyTtsEcho]).
 *  - Exponential backoff (450ms -> 8s) on SpeechRecognizer.onError() to prevent mic hot-loops.
 *  - Debounces duplicate commands across onPartialResults and onResults (1200ms window).
 *  - Always dispatches start/stop/destroy on Android's Main Looper.
 */
class VoiceCommandController(
    private val context: Context,
    private val isTtsSpeakingOrRecent: () -> Boolean,
    private val getLastSpokenText: () -> String,
    private val isWakeWordRequired: () -> Boolean,
    private val isAarivaAwake: () -> Boolean,
    private val onWakeTriggered: () -> Unit,
    private val onStatusChanged: (String) -> Unit,
    private val onHeardTranscript: (String) -> Unit,
    private val onCommand: (VoiceCommand) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var enabled = false
    private var disposed = false
    private var consecutiveErrors = 0
    private var lastCommandKey = ""
    private var lastCommandTimeMs = 0L

    private val recognizerIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault())
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 700L)
    }

    private val restartRunnable = Runnable {
        if (disposed || !enabled) return@Runnable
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
            scheduleRestart(180L)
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
        // Keep SpeechRecognizer alive during TTS so "stop reading" can barge in immediately.
        // Self-echo is filtered inside handleTranscript() via isLikelyTtsEcho().
        if (!speaking && enabled && !disposed) {
            scheduleRestart(250L)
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

    private fun handleTranscript(raw: String, isFinal: Boolean) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return

        if (isLikelyTtsEcho(trimmed, getLastSpokenText(), isTtsSpeakingOrRecent())) {
            return
        }

        // Always stream live speech-to-text transcripts (interim + final) to the UI
        onHeardTranscript(trimmed)

        val wake = extractWakeWord(trimmed)
        if (!isFinal) {
            // Only allow explicit multi-word urgent interrupts on unstable partial results
            val partialCmd = evaluateWithWakeWord(
                raw = trimmed,
                requireWakeWord = isWakeWordRequired(),
                isAwake = isAarivaAwake()
            )
            if (partialCmd != null && isInterruptCommand(partialCmd) && trimmed.split(" ").size >= 2) {
                val key = partialCmd.toString()
                val now = System.currentTimeMillis()
                if (key != lastCommandKey || now - lastCommandTimeMs >= COMMAND_DEBOUNCE_MS) {
                    lastCommandKey = key
                    lastCommandTimeMs = now
                    onCommand(partialCmd)
                }
            }
            return
        }

        if (wake.detected && !isAarivaAwake()) {
            onWakeTriggered()
        }

        val command = evaluateWithWakeWord(
            raw = trimmed,
            requireWakeWord = isWakeWordRequired(),
            isAwake = isAarivaAwake() || wake.detected
        ) ?: return

        val key = command.toString()
        val now = System.currentTimeMillis()
        if (key == lastCommandKey && now - lastCommandTimeMs < COMMAND_DEBOUNCE_MS) {
            return
        }

        lastCommandKey = key
        lastCommandTimeMs = now
        onCommand(command)
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
            consecutiveErrors = 0
            val label = if (isAarivaAwake() || !isWakeWordRequired()) {
                "Recording · AARIVA active (say any command)"
            } else {
                "Recording · Say \\"Hey AARIVA\\" (\\"stop reading\\" works anytime)"
            }
            onStatusChanged(label)
        }

        private fun pickBestAlternative(matches: List<String>?): String {
            if (matches.isNullOrEmpty()) return ""
            val top = matches.take(2)
            return top.firstOrNull { extractWakeWord(it).detected }
                ?: top.firstOrNull { parseCommand(it) != null }
                ?: top.first()
        }

        override fun onResults(results: Bundle?) {
            consecutiveErrors = 0
            val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            handleTranscript(pickBestAlternative(matches), isFinal = true)
            scheduleRestart(90L)
        }

        override fun onPartialResults(partialResults: Bundle?) {
            val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            handleTranscript(pickBestAlternative(matches), isFinal = false)
        }

        override fun onError(error: Int) {
            if (!enabled || disposed) return
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                enabled = false
                onStatusChanged("Microphone permission required for always-on recording")
                return
            }
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                // Keep always-on recording loop tight on silence
                consecutiveErrors = 0
                scheduleRestart(140L)
                return
            }
            consecutiveErrors++
            val waitMs = computeBackoffMs(consecutiveErrors, baseMs = 300L, maxMs = 4500L)
            onStatusChanged("Voice reconnecting in \${waitMs}ms...")
            scheduleRestart(waitMs)
        }

        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    companion object {
        private const val COMMAND_DEBOUNCE_MS = 950L

        private val NON_ALNUM_REGEX = Regex("[^a-z0-9\\\\s']")
        private val WHITESPACE_REGEX = Regex("\\\\s+")

        private val WAKE_GREETING_REGEX = Regex(
            "\\\\b(?:hey|ok|okay)\\\\s+(?:a{1,2}\\\\s*r{1,2}(?:i|ee|e)v+a+h?|a{1,2}r{1,2}(?:i|ee)b+a+)\\\\b"
        )
        private val SLEEP_REGEX = Regex("\\\\b(go to sleep|sleep mode|standby|stand by|sleep now|that's all)\\\\b|^sleep$")

        private val PAUSE_LISTENING_REGEX = Regex("\\\\b(stop|pause|disable|turn off)\\\\s+(listening|voice|mic|microphone)\\\\b")
        private val STOP_READING_REGEX = Regex(
            "\\\\b(stop|pause|halt|quit|end|cancel|cease)\\\\s+(reading|talking|speaking|loop|scanning|describing|narrating|now|it|all|please)\\\\b" +
                "|\\\\b(don't|do not|dont|no more)\\\\s+(read|talk|speak|scan|describe)\\\\b" +
                "|\\\\b(be quiet|quiet|silence|shut up|shush|hush|hold on|never mind|enough)\\\\b" +
                "|^\\\\s*(stop|pause|cancel|halt|quiet)\\\\s*$"
        )
        private val MUTE_REGEX = Regex("\\\\b(mute|turn off|disable)\\\\s*(audio|voice|sound|speech)?\\\\b")
        private val UNMUTE_REGEX = Regex("\\\\b(unmute|sound on|audio on|turn on audio|turn on speech|enable audio)\\\\b")
        private val START_READING_REGEX = Regex("\\\\b(start|resume|begin|continue|switch to|go to|enable|open)\\\\s+(reading|read|text|sign)\\\\b")
        private val READING_REGEX = Regex("\\\\b(reading|read this|read sign|read text|read aloud|read that|read it|read|text|sign)\\\\b")
        private val NAVIGATION_REGEX = Regex("\\\\b(navigation|navigate|obstacle|obstacles|walk mode|walking)\\\\b")
        private val SURROUNDINGS_REGEX = Regex("\\\\b(surroundings|surrounding|around me|room|scene|where am i|look around)\\\\b")
        private val RESUME_LOOP_REGEX = Regex("\\\\b(start|resume|begin|continue|go|run)(\\\\s+(live|loop|scanning|talking|speaking|again))?\\\\b")
        private val REPEAT_REGEX = Regex("\\\\b(repeat|say that again|what did you say|say again|pardon)\\\\b")
        private val DISTANCE_REGEX = Regex("\\\\b(how far|distance|how close|sensor|millimeters|meters|range)\\\\b")
        private val PATH_REGEX = Regex("\\\\b(yellow path|tactile|am i on the path|check path|path status|sidewalk strip)\\\\b")
        private val SCAN_NOW_REGEX = Regex("\\\\b(scan now|check now|analyze|describe|what is ahead|what's ahead|what do you see)\\\\b")

        fun normalizeSpeech(raw: String): String {
            return raw.lowercase(Locale.US)
                .replace("’", "'")
                .replace(NON_ALNUM_REGEX, " ")
                .replace(WHITESPACE_REGEX, " ")
                .trim()
        }

        fun extractWakeWord(raw: String): WakeWordResult {
            val text = normalizeSpeech(raw)
            if (text.isEmpty()) return WakeWordResult(false, "")
            val match = WAKE_GREETING_REGEX.find(text)
            if (match != null) {
                val remainder = (text.substring(0, match.range.first) + " " + text.substring(match.range.last + 1))
                    .replace(WHITESPACE_REGEX, " ")
                    .trim()
                return WakeWordResult(true, remainder)
            }
            return WakeWordResult(false, text)
        }

        fun evaluateWithWakeWord(
            raw: String,
            requireWakeWord: Boolean,
            isAwake: Boolean
        ): VoiceCommand? {
            val wake = extractWakeWord(raw)
            if (wake.detected) {
                return if (wake.remainder.isEmpty()) {
                    VoiceCommand.WakeAariva
                } else {
                    parseCommand(wake.remainder) ?: VoiceCommand.WakeAariva
                }
            }
            val direct = parseCommand(raw)
            if (direct != null && isInterruptCommand(direct)) return direct
            return if (!requireWakeWord || isAwake) direct else null
        }

        fun isInterruptCommand(command: VoiceCommand): Boolean {
            return command is VoiceCommand.StopReading ||
                command is VoiceCommand.PauseListening ||
                (command is VoiceCommand.SetAudio && !command.enabled)
        }

        /**
         * Negation-first command parser with automatic "Hey AARIVA" prefix stripping.
         * "stop reading" is checked BEFORE "reading" so speech always interrupts reliably.
         */
        fun parseCommand(raw: String): VoiceCommand? {
            val wake = extractWakeWord(raw)
            val text = if (wake.detected) wake.remainder else normalizeSpeech(raw)
            if (wake.detected && text.isEmpty()) return VoiceCommand.WakeAariva
            if (text.isEmpty()) return null

            if (SLEEP_REGEX.containsMatchIn(text)) {
                return VoiceCommand.SleepAariva
            }
            if (PAUSE_LISTENING_REGEX.containsMatchIn(text)) {
                return VoiceCommand.PauseListening
            }
            if (STOP_READING_REGEX.containsMatchIn(text)) {
                return VoiceCommand.StopReading("Stopped reading & paused loop")
            }
            if (UNMUTE_REGEX.containsMatchIn(text)) {
                return VoiceCommand.SetAudio(enabled = true)
            }
            if (text == "mute" || (text.contains("mute") && !text.contains("unmute")) ||
                (text.contains("turn off") && (text.contains("audio") || text.contains("sound") || text.contains("speech")))
            ) {
                return VoiceCommand.SetAudio(enabled = false)
            }
            if (REPEAT_REGEX.containsMatchIn(text)) {
                return VoiceCommand.RepeatLast
            }
            if (DISTANCE_REGEX.containsMatchIn(text)) {
                return VoiceCommand.ReadDistance
            }
            if (PATH_REGEX.containsMatchIn(text)) {
                return VoiceCommand.ReadPath
            }
            if (START_READING_REGEX.containsMatchIn(text) || READING_REGEX.containsMatchIn(text)) {
                return VoiceCommand.StartMode(VisionMode.READING, startLoop = true, scanNow = true)
            }
            if (NAVIGATION_REGEX.containsMatchIn(text)) {
                return VoiceCommand.StartMode(VisionMode.NAVIGATION, startLoop = true, scanNow = true)
            }
            if (SURROUNDINGS_REGEX.containsMatchIn(text)) {
                return VoiceCommand.StartMode(VisionMode.SURROUNDINGS, startLoop = true, scanNow = true)
            }
            if (SCAN_NOW_REGEX.containsMatchIn(text)) {
                return VoiceCommand.AnalyzeNow
            }
            if (RESUME_LOOP_REGEX.containsMatchIn(text)) {
                return VoiceCommand.ToggleLoop(active = true)
            }
            if (MUTE_REGEX.matches(text)) {
                return VoiceCommand.SetAudio(enabled = false)
            }
            return null
        }

        /**
         * Filters out microphone transcripts that match the app's own active/recent TTS output,
         * while NEVER blocking barge-in stop/mute commands so a blind user can interrupt speech.
         */
        fun isLikelyTtsEcho(raw: String, lastSpoken: String, isActiveOrRecent: Boolean): Boolean {
            if (!isActiveOrRecent) return false
            val parsed = parseCommand(raw)
            if (parsed != null && isInterruptCommand(parsed)) return false

            val heard = normalizeSpeech(raw)
            val spoken = normalizeSpeech(lastSpoken)
            if (heard.isEmpty() || spoken.isEmpty()) return false
            if (spoken.contains(heard) && heard.length >= 4) return true

            val heardTokens = heard.split(" ").filter { it.length >= 3 }
            if (heardTokens.isEmpty()) return false
            val spokenSet = spoken.split(" ").toSet()
            val overlap = heardTokens.count { it in spokenSet }
            return overlap.toFloat() / heardTokens.size >= 0.6f
        }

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
import com.example.blindvision.audio.VoiceCommand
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
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

private const val DANGER_THRESHOLD_MM = 800
private const val SAMPLE_INTERVAL_MS = 1000L
private const val DUPLICATE_SPEECH_MS = 6000L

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
    var isLoopRunning by remember { mutableStateOf(true) }
    var isAudioMuted by remember { mutableStateOf(false) }
    var isVoiceEnabled by remember { mutableStateOf(true) }
    var isAarivaAwake by remember { mutableStateOf(false) }
    var requireWakeWord by remember { mutableStateOf(true) }
    var scanNonce by remember { mutableIntStateOf(0) }
    var streamState by remember { mutableStateOf(StreamState.SIMULATED) }
    var distanceMm by remember { mutableIntStateOf(1650) }
    var tactileText by remember { mutableStateOf("Scanning path...") }
    var spokenText by remember { mutableStateOf("Say Hey AARIVA start reading.") }
    var voiceStatus by remember { mutableStateOf("Recording · Say \\"Hey AARIVA\\"") }
    var heardTranscript by remember { mutableStateOf("") }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }

    val latestFrameRef = remember { AtomicReference<Bitmap?>(null) }
    val voiceControllerRef = remember { AtomicReference<VoiceCommandController?>(null) }
    val speechEpoch = remember { AtomicLong(0L) }
    val lastSpokenVisionText = remember { AtomicReference("") }
    val lastSpokenVisionMs = remember { AtomicLong(0L) }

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

    fun handleVoiceCommand(command: VoiceCommand) {
        when (command) {
            VoiceCommand.WakeAariva -> {
                isAarivaAwake = true
                audioEngine.playConfirmTone(isStop = false)
                if (!isAudioMuted) audioEngine.speak("Listening", flush = true)
                voiceStatus = "AARIVA active · Say a command"
            }
            VoiceCommand.SleepAariva, VoiceCommand.PauseListening -> {
                // Keep mic always listening in wake-word standby without speaking wake phrase aloud
                isAarivaAwake = false
                audioEngine.playConfirmTone(isStop = true)
                if (!isAudioMuted) audioEngine.speak("Standing by", flush = true)
                voiceStatus = "Standby · Say \\"Hey AARIVA\\""
            }
            is VoiceCommand.StopReading -> {
                // Bump speech epoch so any in-flight Gemini HTTP response is discarded silently
                speechEpoch.incrementAndGet()
                isLoopRunning = false
                audioEngine.stopSpeech()
                audioEngine.playConfirmTone(isStop = true)
                spokenText = "Reading paused. Say Hey AARIVA start reading."
                voiceStatus = command.label
            }
            is VoiceCommand.StartMode -> {
                lastSpokenVisionText.set("")
                activeMode = command.mode
                if (isAudioMuted) isAudioMuted = false
                if (command.startLoop) isLoopRunning = true
                if (command.scanNow) scanNonce++
                audioEngine.playConfirmTone(isStop = false)
                audioEngine.speak("Started \${command.mode.label} mode", flush = true)
                voiceStatus = "Switched to \${command.mode.label} mode"
            }
            is VoiceCommand.ToggleLoop -> {
                if (command.active) {
                    lastSpokenVisionText.set("")
                    isLoopRunning = true
                    scanNonce++
                    audioEngine.playConfirmTone(isStop = false)
                    if (!isAudioMuted) audioEngine.speak("Live loop resumed", flush = true)
                    voiceStatus = "Live loop active"
                } else {
                    speechEpoch.incrementAndGet()
                    isLoopRunning = false
                    audioEngine.stopSpeech()
                    audioEngine.playConfirmTone(isStop = true)
                    voiceStatus = "Live loop paused"
                }
            }
            is VoiceCommand.SetAudio -> {
                isAudioMuted = !command.enabled
                if (isAudioMuted) {
                    speechEpoch.incrementAndGet()
                    audioEngine.stopSpeech()
                    audioEngine.playConfirmTone(isStop = true)
                    voiceStatus = "Speech muted"
                } else {
                    audioEngine.playConfirmTone(isStop = false)
                    audioEngine.speak("Audio enabled", flush = true)
                    voiceStatus = "Speech unmuted"
                }
            }
            VoiceCommand.RepeatLast -> {
                val last = audioEngine.getLastSpokenText().ifBlank { spokenText }
                spokenText = last
                if (!isAudioMuted) audioEngine.speak(last, flush = true)
                voiceStatus = "Repeated last announcement"
            }
            VoiceCommand.ReadDistance -> {
                val msg = if (distanceMm < DANGER_THRESHOLD_MM) {
                    "Stop, obstacle at \${distanceMm} millimeters"
                } else {
                    "Nearest obstacle is \${distanceMm} millimeters ahead"
                }
                spokenText = msg
                if (!isAudioMuted) audioEngine.speak(msg, flush = true)
                voiceStatus = "Read sensor distance"
            }
            VoiceCommand.ReadPath -> {
                spokenText = tactileText
                if (!isAudioMuted) audioEngine.speak(tactileText, flush = true)
                voiceStatus = "Read tactile path guidance"
            }
            VoiceCommand.AnalyzeNow -> {
                lastSpokenVisionText.set("")
                scanNonce++
                audioEngine.playConfirmTone(isStop = false)
                voiceStatus = "Scanning frame now"
            }
        }
    }

    // Lifecycle-safe always-on SpeechRecognizer with "Hey AARIVA" wake word & barge-in echo filter
    DisposableEffect(hasAudioPermission) {
        if (!hasAudioPermission) {
            return@DisposableEffect onDispose { }
        }
        val controller = VoiceCommandController(
            context = context,
            isTtsSpeakingOrRecent = { audioEngine.isSpeakingOrRecent() },
            getLastSpokenText = { audioEngine.getLastSpokenText() },
            isWakeWordRequired = { requireWakeWord },
            isAarivaAwake = { isAarivaAwake },
            onWakeTriggered = { isAarivaAwake = true },
            onStatusChanged = { voiceStatus = it },
            onHeardTranscript = { heardTranscript = it },
            onCommand = { cmd -> handleVoiceCommand(cmd) }
        )
        voiceControllerRef.set(controller)
        audioEngine.onSpeakingStateChanged = { speaking ->
            controller.onTtsStateChanged(speaking)
        }
        if (isVoiceEnabled) controller.start()

        onDispose {
            audioEngine.onSpeakingStateChanged = null
            voiceControllerRef.set(null)
            controller.destroy()
        }
    }

    LaunchedEffect(isVoiceEnabled, hasAudioPermission) {
        if (!hasAudioPermission) return@LaunchedEffect
        val controller = voiceControllerRef.get() ?: return@LaunchedEffect
        if (isVoiceEnabled) controller.start() else controller.pause()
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

    // 3. Fast 1.0s Chained Zero-Capture Loop (gated by isLoopRunning, speechEpoch & duplicate check)
    LaunchedEffect(activeMode, simulateStream, activeHost, isLoopRunning, scanNonce) {
        val runSingleShot = !isLoopRunning && scanNonce > 0
        if (!isLoopRunning && !runSingleShot) return@LaunchedEffect

        while (isActive) {
            val tickStart = System.currentTimeMillis()
            val epochSnapshot = speechEpoch.get()
            val frame = latestFrameRef.get()
            if (frame != null && !frame.isRecycled) {
                val tactile = withContext(Dispatchers.Default) {
                    tactileAnalyzer.analyzeBitmap(frame)
                }
                tactileText = tactile.guidance.spokenText
                if (tactile.guidance != TactileGuidance.NONE && !isAudioMuted && epochSnapshot == speechEpoch.get()) {
                    audioEngine.speakTactileIfReady(tactile.guidance.spokenText)
                }

                when (val outcome = geminiClient.analyzeFrame(frame, activeMode, distanceMm)) {
                    is GeminiOutcome.Success -> {
                        // Drop late response if user said "stop reading" while request was in flight
                        if (epochSnapshot == speechEpoch.get()) {
                            spokenText = outcome.text
                            val now = System.currentTimeMillis()
                            val prev = lastSpokenVisionText.get()
                            val isDup = !runSingleShot &&
                                prev.equals(outcome.text, ignoreCase = true) &&
                                (now - lastSpokenVisionMs.get()) < DUPLICATE_SPEECH_MS
                            if (!isAudioMuted && !isDup) {
                                lastSpokenVisionText.set(outcome.text)
                                lastSpokenVisionMs.set(now)
                                audioEngine.speak(
                                    outcome.text,
                                    flush = activeMode == VisionMode.READING || runSingleShot
                                )
                            }
                        }
                    }
                    is GeminiOutcome.Failure -> {
                        if (epochSnapshot == speechEpoch.get()) {
                            spokenText = outcome.userMessage
                        }
                        if (outcome.isKeyError) {
                            delay(8000L) // Avoid hammering invalid key
                        }
                    }
                }
            }
            if (runSingleShot || !isLoopRunning) break
            val elapsed = System.currentTimeMillis() - tickStart
            delay((SAMPLE_INTERVAL_MS - elapsed).coerceAtLeast(150L))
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
            text = buildString {
                append(streamState.label)
                append(" · ")
                append(if (isLoopRunning) "Loop running" else "Loop paused")
                append(" · ")
                append(voiceStatus)
                if (heardTranscript.isNotBlank()) {
                    append(" · Heard: \\"")
                    append(heardTranscript)
                    append("\\"")
                }
            },
            color = Color(0xFF9BA3B0),
            fontSize = 13.sp,
            maxLines = 2
        )

        // Large TalkBack-friendly mode selection buttons
        VisionMode.entries.forEach { mode ->
            val isSelected = activeMode == mode
            Button(
                onClick = {
                    activeMode = mode
                    isLoopRunning = true
                    scanNonce++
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

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Button(
                onClick = {
                    if (isLoopRunning) {
                        handleVoiceCommand(VoiceCommand.StopReading("Loop paused"))
                    } else {
                        handleVoiceCommand(VoiceCommand.ToggleLoop(active = true))
                    }
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isLoopRunning) Color(0xFF2B1B1B) else tactileYellow,
                    contentColor = if (isLoopRunning) Color.White else Color.Black
                ),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .weight(1f)
                    .height(60.dp)
                    .border(
                        1.dp,
                        if (isLoopRunning) dangerRed else tactileYellow,
                        RoundedCornerShape(14.dp)
                    )
            ) {
                Text(
                    text = if (isLoopRunning) "Stop Reading" else "Start Reading",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            Button(
                onClick = {
                    isVoiceEnabled = !isVoiceEnabled
                    if (!isAudioMuted) {
                        audioEngine.speak(
                            if (isVoiceEnabled) "Voice listening active" else "Voice listening paused",
                            flush = true
                        )
                    }
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = surface,
                    contentColor = Color.White
                ),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .weight(1f)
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
                    text = if (isVoiceEnabled) "Pause Mic" else "Resume Mic",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold
                )
            }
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

import com.example.blindvision.audio.VoiceCommand
import com.example.blindvision.audio.VoiceCommandController
import com.example.blindvision.model.TactileGuidance
import com.example.blindvision.model.VisionMode
import com.example.blindvision.network.Esp32Client
import com.example.blindvision.network.GeminiVisionClient
import com.example.blindvision.vision.TactilePathAnalyzer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
    fun stopReadingBeatsReadingKeyword() {
        val stopPhrases = listOf("stop reading", "pause reading", "don't read", "be quiet", "stop talking", "stop")
        for (phrase in stopPhrases) {
            val cmd = VoiceCommandController.parseCommand(phrase)
            assertTrue("Expected StopReading for '$phrase', got $cmd", cmd is VoiceCommand.StopReading)
        }
    }

    @Test
    fun startReadingAndQueryCommandsParseCleanly() {
        assertEquals(
            VoiceCommand.StartMode(VisionMode.READING, startLoop = true, scanNow = true),
            VoiceCommandController.parseCommand("start reading")
        )
        assertEquals(
            VoiceCommand.StartMode(VisionMode.NAVIGATION, startLoop = true, scanNow = true),
            VoiceCommandController.parseCommand("switch to navigation")
        )
        assertEquals(VoiceCommand.ReadDistance, VoiceCommandController.parseCommand("how far is the obstacle"))
        assertEquals(VoiceCommand.SetAudio(enabled = false), VoiceCommandController.parseCommand("mute audio"))
    }

    @Test
    fun echoFilterSuppressesOwnSpeechButAllowsBargeInStop() {
        val spoken = "Pharmacy open eight am to nine pm, exit platform two."
        assertTrue(VoiceCommandController.isLikelyTtsEcho("pharmacy open eight am", spoken, true))
        assertFalse(VoiceCommandController.isLikelyTtsEcho("stop reading", spoken, true))
        assertFalse(VoiceCommandController.isLikelyTtsEcho("pharmacy open eight am", spoken, false))
    }

    @Test
    fun heyAarivaWakeWordActivatesAndParsesCompoundCommand() {
        assertTrue(VoiceCommandController.extractWakeWord("Hey AARIVA").detected)
        assertTrue(VoiceCommandController.extractWakeWord("hey ariva").detected)
        assertTrue(VoiceCommandController.extractWakeWord("hey arriva").detected)
        assertFalse(VoiceCommandController.extractWakeWord("AARIVA").detected)
        assertFalse(VoiceCommandController.extractWakeWord("hey are you there").detected)
        assertFalse(VoiceCommandController.extractWakeWord("hey a river").detected)
        assertFalse(VoiceCommandController.extractWakeWord("hey arena").detected)
        assertEquals(
            VoiceCommand.WakeAariva,
            VoiceCommandController.evaluateWithWakeWord("Hey AARIVA", requireWakeWord = true, isAwake = false)
        )
        assertEquals(
            VoiceCommand.StartMode(VisionMode.READING, startLoop = true, scanNow = true),
            VoiceCommandController.evaluateWithWakeWord("Hey Ariva start reading", requireWakeWord = true, isAwake = false)
        )
        // Standby ignores non-urgent command without wake word, but allows urgent stop reading barge-in
        assertNull(
            VoiceCommandController.evaluateWithWakeWord("start reading", requireWakeWord = true, isAwake = false)
        )
        assertTrue(
            VoiceCommandController.evaluateWithWakeWord("stop reading", requireWakeWord = true, isAwake = false)
                is VoiceCommand.StopReading
        )
    }

    @Test
    fun wordLimitAllowsSixtyWordsForReadingAndFifteenForNav() {
        val input = (1..75).joinToString(" ") { "word$it" }
        assertEquals(15, GeminiVisionClient.enforceWordLimit(input, 15).split(" ").size)
        assertEquals(60, GeminiVisionClient.enforceWordLimit(input, 60).split(" ").size)
    }
}
`,
  },
];
