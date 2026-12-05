export type BugSeverity = 'Critical Crash' | 'Memory Leak' | 'Build Error' | 'UX / Logic';

export interface AuditedBug {
  id: string;
  index: string;
  title: string;
  severity: BugSeverity;
  originalLocation: string;
  targetFileId: string;
  targetFileName: string;
  summary: string;
  beforeSnippet: string;
  afterSnippet: string;
}

export const AUDITED_BUGS: AuditedBug[] = [
  {
    id: 'bug-tonegenerator-leak',
    index: '01',
    title: 'Native AudioTrack crash from unreleased ToneGenerator',
    severity: 'Memory Leak',
    originalLocation: 'MainActivity.kt : 154–156',
    targetFileId: 'assist-audio-engine',
    targetFileName: 'AssistAudioEngine.kt',
    summary:
      'A brand-new ToneGenerator was allocated on every obstacle alert and never released. Android enforces a tight native AudioTrack limit (~32), crashing the app after repeated alerts.',
    beforeSnippet: `val toneGen = ToneGenerator(AudioManager.STREAM_ALARM, 100)
toneGen.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK, 300)
// never released -> native AudioTrack exhaustion`,
    afterSnippet: `// Reused singleton instance in AssistAudioEngine
toneGenerator?.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK, 300)
// Released cleanly in onDestroy() -> audioEngine.release()`,
  },
  {
    id: 'bug-mjpeg-oom',
    index: '02',
    title: 'Unbounded MJPEG buffer causes OutOfMemoryError',
    severity: 'Critical Crash',
    originalLocation: 'MainActivity.kt : 383–405',
    targetFileId: 'esp32-client-kt',
    targetFileName: 'Esp32Client.kt',
    summary:
      'If a JPEG end marker (0xFFD9) was dropped over noisy Wi-Fi, frameBuffer appended bytes forever until Android threw OutOfMemoryError. Single-byte reads also stalled cancellation.',
    beforeSnippet: `while (isActive) {
  val currByte = input.read()
  frameBuffer.write(currByte) // no max size guard
}`,
    afterSnippet: `if (frameBuffer.size() >= MAX_FRAME_BYTES) {
  frameBuffer.reset()
  inFrame = false
} // + 4 KB chunked reads & inSampleSize downsampling`,
  },
  {
    id: 'bug-speech-hotloop',
    index: '03',
    title: 'SpeechRecognizer infinite tight-loop ANR on error',
    severity: 'Critical Crash',
    originalLocation: 'MainActivity.kt : 341–343',
    targetFileId: 'voice-command-controller',
    targetFileName: 'VoiceCommandController.kt',
    summary:
      'onError() immediately called startListening() with zero delay. When offline or on ERROR_RECOGNIZER_BUSY / ERROR_NO_MATCH, Android entered a runaway loop locking the microphone.',
    beforeSnippet: `override fun onError(error: Int) {
  startListeningIfEnabled() // spins dozens of times/sec
}`,
    afterSnippet: `consecutiveErrors++
val waitMs = computeBackoffMs(consecutiveErrors) // 450ms -> 8s
scheduleRestart(waitMs) // cancelled cleanly on dispose`,
  },
  {
    id: 'bug-tts-echo',
    index: '04',
    title: 'Microphone hears its own TextToSpeech voice',
    severity: 'UX / Logic',
    originalLocation: 'MainActivity.kt : 328–339',
    targetFileId: 'voice-command-controller',
    targetFileName: 'VoiceCommandController.kt',
    summary:
      'Continuous SpeechRecognizer stayed active while TextToSpeech spoke "Navigation mode selected" or descriptions containing "read" / "text", self-triggering mode switches on every partial result.',
    beforeSnippet: `override fun onPartialResults(partialResults: Bundle?) {
  handleVoiceCommand(spoken) // no echo gate or debounce
}`,
    afterSnippet: `// UtteranceProgressListener pauses mic during TTS output
if (isTtsSpeaking()) return
if (spoken == lastCommandText && now - lastCommandTimeMs < 1200L) return`,
  },
  {
    id: 'bug-hardcoded-key',
    index: '05',
    title: 'Hardcoded API credential committed in app/build.gradle.kts',
    severity: 'Build Error',
    originalLocation: 'app/build.gradle.kts : 16',
    targetFileId: 'app-build-gradle',
    targetFileName: 'app/build.gradle.kts',
    summary:
      'A literal non-standard API key string was committed directly inside the public repository. Rotate that credential in Google AI Studio and load the new key from gitignored local.properties.',
    beforeSnippet: `buildConfigField("String", "GEMINI_API_KEY", "\\"<REDACTED_HARDCODED_KEY>\\"")`,
    afterSnippet: `val rawGeminiKey = localProps.getProperty("GEMINI_API_KEY")
    ?: System.getenv("GEMINI_API_KEY") ?: ""
buildConfigField("String", "GEMINI_API_KEY", "\\"$escapedGeminiKey\\"")`,
  },
  {
    id: 'bug-package-mismatch',
    index: '06',
    title: 'Package & directory mismatch (blindapp2 vs blindvision)',
    severity: 'Build Error',
    originalLocation: 'java/com/example/blindapp2/MainActivity.kt : 1',
    targetFileId: 'main-activity',
    targetFileName: 'MainActivity.kt',
    summary:
      'MainActivity.kt lived inside folder com/example/blindapp2 alongside theme files declaring package com.example.blindapp2.ui.theme, while Gradle namespace and MainActivity used com.example.blindvision.',
    beforeSnippet: `// Folder: java/com/example/blindapp2/MainActivity.kt
package com.example.blindvision
// Theme.kt: package com.example.blindapp2.ui.theme`,
    afterSnippet: `// Unified folder & namespace:
// app/src/main/java/com/example/blindvision/...
namespace = "com.example.blindvision"`,
  },
  {
    id: 'bug-gradle-versions',
    index: '07',
    title: 'Broken AGP 9.5.3 / JVM 25 toolchain & bypassed version catalog',
    severity: 'Build Error',
    originalLocation: 'gradle/libs.versions.toml : 2 & app/build.gradle.kts',
    targetFileId: 'libs-versions-toml',
    targetFileName: 'libs.versions.toml',
    summary:
      'The version catalog declared conflicting plugin/SDK coordinates (AGP 9.5.3, daemon JVM 25) while app/build.gradle.kts bypassed the catalog and omitted kotlin { jvmToolchain(17) }.',
    beforeSnippet: `agp = "9.5.3"
kotlin = "2.2.10"
# gradle-daemon-jvm.properties: toolchainVersion=25`,
    afterSnippet: `agp = "8.7.3"
kotlin = "2.0.21"
// app/build.gradle.kts: kotlin { jvmToolchain(17) }`,
  },
  {
    id: 'bug-deprecated-sdk',
    index: '08',
    title: 'Deprecated generativeai:0.9.0 SDK & silent error swallowing',
    severity: 'Critical Crash',
    originalLocation: 'MainActivity.kt : 162–178',
    targetFileId: 'gemini-client-kt',
    targetFileName: 'GeminiVisionClient.kt',
    summary:
      'Legacy generativeai:0.9.0 was deprecated and catch (_: Exception) returned "" — hiding 401/404/429 errors and even swallowing coroutine CancellationException.',
    beforeSnippet: `} catch (_: Exception) {
  "" // hides invalid key, 404 model, and CancellationException
}`,
    afterSnippet: `} catch (ce: CancellationException) {
  call.cancel(); throw ce
}
// Returns typed GeminiOutcome.Failure + caches 404 fallback skips`,
  },
  {
    id: 'bug-socket-leak',
    index: '09',
    title: 'Unclosed HttpURLConnection streams on reconnect',
    severity: 'Memory Leak',
    originalLocation: 'MainActivity.kt : 375–412 & 611–621',
    targetFileId: 'esp32-client-kt',
    targetFileName: 'Esp32Client.kt',
    summary:
      'When input.read() threw a SocketTimeoutException, connection.disconnect() and BufferedInputStream.close() were skipped, leaking file descriptors on every drop.',
    beforeSnippet: `val body = conn.inputStream.bufferedReader().use { it.readText() }
conn.disconnect() // skipped if exception thrown`,
    afterSnippet: `call.execute().use { response ->
  // OkHttp guarantees body & socket cleanup on return or throw
}`,
  },
  {
    id: 'bug-keystroke-reconnect',
    index: '10',
    title: 'Typing ESP32 IP restarts all 3 coroutines per keystroke',
    severity: 'UX / Logic',
    originalLocation: 'MainActivity.kt : 363, 418, 442',
    targetFileId: 'blind-assist-screen',
    targetFileName: 'BlindAssistScreen.kt',
    summary:
      'Raw espIp text state drove all three LaunchedEffect blocks with no validation, spawning failing network sockets on partial strings like "192." or "192.168".',
    beforeSnippet: `OutlinedTextField(value = espIp, onValueChange = { espIp = it })
LaunchedEffect(espIp, simulateStream) { URL("http://$espIp:81/stream") }`,
    afterSnippet: `var draftHost by remember { mutableStateOf("192.168.1.50") }
var activeHost by remember { mutableStateOf("192.168.1.50") }
// Updates activeHost only after clicking Connect + IPv4 validation`,
  },
  {
    id: 'bug-getpixel-jni',
    index: '11',
    title: 'Per-pixel bitmap.getPixel() JNI bottleneck & missing recycle guard',
    severity: 'Memory Leak',
    originalLocation: 'MainActivity.kt : 191–205',
    targetFileId: 'tactile-analyzer-kt',
    targetFileName: 'TactilePathAnalyzer.kt',
    summary:
      'Calling bitmap.getPixel(x, y) inside nested loops executes thousands of JNI crossings per frame and throws IllegalStateException if a bitmap is recycled.',
    beforeSnippet: `for (y in startY until height step 4) {
  for (x in 0 until width step 4) {
    val pixel = bitmap.getPixel(x, y)
  }
}`,
    afterSnippet: `val pixels = IntArray(width * roiHeight)
bitmap.getPixels(pixels, 0, width, 0, startY, width, roiHeight)
// Single native copy + pure JVM HSV loop (~20x faster)`,
  },
  {
    id: 'bug-thread-edge-to-edge',
    index: '12',
    title: 'Unsynchronized cooldown timestamps & missing SDK 35 insets',
    severity: 'UX / Logic',
    originalLocation: 'MainActivity.kt : 75–76 & 466–471',
    targetFileId: 'blind-assist-screen',
    targetFileName: 'BlindAssistScreen.kt',
    summary:
      'lastDangerAlertTime / lastTactileAlertTime were unsynchronized vars accessed across threads, Android 15 system bars overlapped the top distance card, and TalkBack lacked liveRegion semantics.',
    beforeSnippet: `private var lastDangerAlertTime = 0L // racy across dispatchers
Column(modifier = Modifier.fillMaxSize().padding(16.dp))`,
    afterSnippet: `private val lastDangerAlertMs = AtomicLong(0L)
Column(modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp))
// + LiveRegionMode.Assertive on danger status banner`,
  },
];
