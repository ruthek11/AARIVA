export type VisionMode = 'navigation' | 'reading' | 'surroundings';

export interface VisionModeConfig {
  id: VisionMode;
  label: string;
  shortHint: string;
  shortcut: string;
  modePrompt: string;
}

export const SYSTEM_VISION_PROMPT =
  'You are the eyes for a blind person. Read visible text clearly, identify obstacles or hazards ahead, or describe surroundings in under 15 words. Be direct and use zero filler words.';

export const VISION_MODES: VisionModeConfig[] = [
  {
    id: 'navigation',
    label: 'Navigation',
    shortHint: 'Walking hazards, curbs, steps, and clear path ahead',
    shortcut: '1',
    modePrompt:
      'Focus strictly on immediate walking path hazards, steps, curbs, doorways, or moving obstacles ahead.',
  },
  {
    id: 'reading',
    label: 'Reading',
    shortHint: 'Full text OCR: signs, pages, labels, times, prices',
    shortcut: '2',
    modePrompt:
      'Read ALL visible text accurately from top to bottom—signs, labels, headings, pages, numbers, prices, and hours. Read verbatim with zero filler.',
  },
  {
    id: 'surroundings',
    label: 'Surroundings',
    shortHint: 'Room layout, storefronts, benches, and nearby people',
    shortcut: '3',
    modePrompt: 'Briefly describe the room, street, objects, or people around the user.',
  },
];

export const DANGER_THRESHOLD_MM = 800;
export const DANGER_COOLDOWN_MS = 2200;
export const TACTILE_COOLDOWN_MS = 3500;
export const SPEECH_BACKOFF_BASE_MS = 450;
export const SPEECH_BACKOFF_MAX_MS = 8000;

export interface HostValidationResult {
  valid: boolean;
  normalized: string;
  error: string | null;
}

/**
 * Validates an ESP32-CAM IPv4 address or local mDNS hostname (e.g. esp32-cam.local).
 * Strips optional http:// scheme and trailing slashes while rejecting unsafe protocols or paths.
 */
export function validateEspHost(raw: string): HostValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Enter the ESP32-CAM IP address (e.g. 192.168.1.50).' };
  }

  if (/^(javascript|data|file|ftp):/i.test(trimmed)) {
    return { valid: false, normalized: '', error: 'Only plain IPv4 addresses or local hostnames are allowed.' };
  }

  const withoutScheme = trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (
    withoutScheme.includes('/') ||
    withoutScheme.includes('@') ||
    withoutScheme.includes(' ') ||
    withoutScheme.includes('?') ||
    withoutScheme.includes('#')
  ) {
    return { valid: false, normalized: '', error: 'Enter only the host or IP without paths or credentials.' };
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(withoutScheme);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    const allValid = octets.every((o) => Number.isInteger(o) && o >= 0 && o <= 255);
    if (!allValid) {
      return { valid: false, normalized: '', error: 'Each IPv4 octet must be between 0 and 255.' };
    }
    return { valid: true, normalized: octets.join('.'), error: null };
  }

  const hostnameValid =
    /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
      withoutScheme
    );
  if (hostnameValid && withoutScheme.length <= 128 && !/^\d+$/.test(withoutScheme)) {
    return { valid: true, normalized: withoutScheme.toLowerCase(), error: null };
  }

  return {
    valid: false,
    normalized: '',
    error: 'Invalid ESP32 address. Example: 192.168.1.50 or esp32.local',
  };
}

export const WAKE_WORD_NAME = 'AARIVA';
export const DUPLICATE_SPEECH_WINDOW_MS = 6000;

export type ParsedVoiceAction =
  | { type: 'wake_aariva' }
  | { type: 'sleep_aariva' }
  | { type: 'stop_reading'; label: string }
  | { type: 'mode'; mode: VisionMode; startLoop?: boolean; autoScan?: boolean }
  | { type: 'set_audio'; enabled: boolean }
  | { type: 'pause_voice' }
  | { type: 'resume_voice' }
  | { type: 'analyze_now' }
  | { type: 'toggle_loop'; active: boolean }
  | { type: 'repeat_last' }
  | { type: 'read_distance' }
  | { type: 'read_path' }
  | null;

export interface WakeWordMatch {
  detected: boolean;
  remainder: string;
  matchedPhrase: string;
}

/**
 * Strictly matches "Hey AARIVA" (or "OK/Okay AARIVA") and close phonetic STT spellings.
 * Requires the explicit wake greeting ("hey", "ok", "okay") so casual speech, bare words,
 * "a river", "hey are you", "hey aviva", "arrive", or the app's own "AARIVA listening"
 * TTS output NEVER falsely wake the assistant.
 */
const WAKE_GREETING_PATTERN =
  /\b(?:hey|ok|okay)\s+(?:a{1,2}\s*r{1,2}(?:i|ee|e)v+a+h?|a{1,2}r{1,2}(?:i|ee)b+a+)\b/i;

/**
 * Computes an adaptive RMS voice-activity threshold from the smoothed ambient noise floor.
 * High enough (min 0.032) to ignore laptop fans, AC hum, breathing, and soft room noise
 * while catching clear intentional speech directed at the microphone.
 */
export function computeAdaptiveVadThreshold(noiseFloorRms: number): number {
  const safeFloor = Number.isFinite(noiseFloorRms) && noiseFloorRms > 0 ? noiseFloorRms : 0;
  return Math.min(0.14, Math.max(0.032, safeFloor * 3.0 + 0.015));
}

/**
 * Strips non-speech hallucination markers (e.g. "[silence]", "(breathing)", "(background noise)")
 * returned by audio transcription models during quiet ambient segments.
 */
export function cleanSttTranscript(raw: string): string {
  const withoutTags = raw
    .replace(/\[(?:silence|silent|no speech|noise|background noise|music|inaudible|breathing|cough|coughing|static|blank_audio|applause)[^\]]*\]/gi, ' ')
    .replace(/\((?:silence|silent|no speech|noise|background noise|music|inaudible|breathing|cough|coughing|static|applause)[^)]*\)/gi, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutTags || /^[^a-z0-9]+$/i.test(withoutTags)) {
    return '';
  }
  return withoutTags;
}

/**
 * Selects the strongest transcript from multi-alternative SpeechRecognition results.
 * Prioritizes alternatives containing the strict "Hey AARIVA" wake word FIRST across
 * top high-confidence candidates so alt[1] "hey areva start reading" beats alt[0] "hey arena start reading"
 * without letting low-confidence garbage trigger false wakes.
 */
export function pickBestRecognitionAlternative(
  alternatives: Array<string | { transcript: string; confidence?: number }>,
  minAltConfidence = 0.45
): string {
  const items = alternatives
    .map((entry) =>
      typeof entry === 'string'
        ? { transcript: entry.trim(), confidence: undefined }
        : { transcript: entry.transcript.trim(), confidence: entry.confidence }
    )
    .filter((entry) => entry.transcript.length > 0);

  if (items.length === 0) return '';
  if (items.length === 1) return items[0].transcript;

  const isTrusted = (idx: number, conf?: number) =>
    idx === 0 || conf === undefined || conf === 0 || conf >= minAltConfidence;

  const trusted = items.slice(0, 2).filter((it, idx) => isTrusted(idx, it.confidence));

  const withWake = trusted.find((c) => extractWakeWord(c.transcript).detected);
  if (withWake) return withWake.transcript;

  const withCommand = trusted.find((c) => parseVoiceCommand(c.transcript) !== null);
  if (withCommand) return withCommand.transcript;

  return items[0].transcript;
}

export function extractWakeWord(rawTranscript: string): WakeWordMatch {
  const normalized = normalizeSpeechText(rawTranscript);
  if (!normalized) {
    return { detected: false, remainder: '', matchedPhrase: '' };
  }

  const greetingMatch = WAKE_GREETING_PATTERN.exec(normalized);
  if (greetingMatch) {
    const start = greetingMatch.index;
    const end = start + greetingMatch[0].length;
    const remainder = `${normalized.slice(0, start)} ${normalized.slice(end)}`
      .replace(/\s+/g, ' ')
      .trim();
    return {
      detected: true,
      remainder,
      matchedPhrase: greetingMatch[0],
    };
  }

  return { detected: false, remainder: normalized, matchedPhrase: '' };
}

export interface WakeGateEvaluation {
  wokeNow: boolean;
  shouldRunCommand: boolean;
  action: ParsedVoiceAction;
  commandText: string;
}

/**
 * Evaluates a live speech transcript against the "Hey AARIVA" always-recording state machine:
 *  - Saying "Hey AARIVA" wakes AARIVA immediately and executes any trailing command in the same breath.
 *  - Urgent stop/mute barge-in commands ALWAYS execute even while in standby for user safety.
 *  - While awake (or if wake-word gating is turned off), every spoken command executes directly.
 *  - Unmatched chatter in standby stays logged in live speech-to-text without triggering actions.
 */
export function evaluateUtteranceWithWakeWord(
  rawTranscript: string,
  options: { requireWakeWord: boolean; isAwake: boolean }
): WakeGateEvaluation {
  const wake = extractWakeWord(rawTranscript);
  if (wake.detected) {
    if (!wake.remainder) {
      return {
        wokeNow: true,
        shouldRunCommand: true,
        action: { type: 'wake_aariva' },
        commandText: '',
      };
    }
    const remainderAction = parseVoiceCommand(wake.remainder);
    return {
      wokeNow: true,
      shouldRunCommand: true,
      action: remainderAction ?? { type: 'wake_aariva' },
      commandText: wake.remainder,
    };
  }

  const directAction = parseVoiceCommand(rawTranscript);
  if (directAction && isInterruptVoiceAction(directAction)) {
    return {
      wokeNow: false,
      shouldRunCommand: true,
      action: directAction,
      commandText: normalizeSpeechText(rawTranscript),
    };
  }

  if (!options.requireWakeWord || options.isAwake) {
    return {
      wokeNow: false,
      shouldRunCommand: true,
      action: directAction,
      commandText: normalizeSpeechText(rawTranscript),
    };
  }

  return {
    wokeNow: false,
    shouldRunCommand: false,
    action: null,
    commandText: normalizeSpeechText(rawTranscript),
  };
}

/**
 * Skips re-speaking nearly identical consecutive frame descriptions inside a cooldown window
 * so fast 0.75s–1.0s loops react instantly to NEW text/obstacles without droning duplicates.
 */
export function shouldSkipDuplicateReading(
  nextText: string,
  prevText: string,
  nowMs: number,
  prevSpokenAtMs: number,
  windowMs: number = DUPLICATE_SPEECH_WINDOW_MS
): boolean {
  if (!prevText || prevSpokenAtMs <= 0) return false;
  if (nowMs - prevSpokenAtMs >= windowMs) return false;
  const a = normalizeSpeechText(nextText);
  const b = normalizeSpeechText(prevText);
  if (!a || !b) return false;
  if (a === b) return true;
  const aWords = new Set(a.split(' ').filter((w) => w.length >= 2));
  const bWords = b.split(' ').filter((w) => w.length >= 2);
  if (aWords.size === 0 || bWords.length === 0) return false;
  let shared = 0;
  for (const w of bWords) {
    if (aWords.has(w)) shared += 1;
  }
  const similarity = shared / Math.max(aWords.size, bWords.length);
  return similarity >= 0.88;
}

export function normalizeSpeechText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns true if the action is an urgent stop/mute interrupt that MUST be allowed
 * to barge in while TextToSpeech is actively speaking.
 */
export function isInterruptVoiceAction(action: ParsedVoiceAction): boolean {
  if (!action) return false;
  return (
    action.type === 'stop_reading' ||
    action.type === 'pause_voice' ||
    (action.type === 'set_audio' && !action.enabled) ||
    (action.type === 'toggle_loop' && !action.active)
  );
}

/**
 * Prevents the microphone from self-triggering on the app's own spoken TTS output
 * while STILL allowing the user to shout barge-in commands like "stop reading".
 */
export function isLikelyTtsEcho(
  rawTranscript: string,
  lastSpokenTts: string | string[],
  isTtsActiveOrRecent: boolean
): boolean {
  if (!isTtsActiveOrRecent) return false;
  const heard = normalizeSpeechText(rawTranscript);
  if (!heard) return false;

  const candidates = (Array.isArray(lastSpokenTts) ? lastSpokenTts : [lastSpokenTts])
    .map((s) => normalizeSpeechText(s))
    .filter(Boolean);
  if (candidates.length === 0) return false;

  // Never suppress explicit stop/mute/pause barge-in interrupts unless identical to our own confirmation
  const parsed = parseVoiceCommand(heard);
  const isInterrupt = isInterruptVoiceAction(parsed);

  for (const spoken of candidates) {
    if (isInterrupt) {
      if (spoken.includes(heard) && heard.split(' ').length >= 2) {
        return true;
      }
      continue;
    }

    if (spoken.includes(heard)) return true;

    const spokenWords = new Set(spoken.split(' ').filter((w) => w.length >= 2));
    const heardWords = heard.split(' ').filter((w) => w.length >= 2);
    if (heardWords.length === 0) continue;

    let overlap = 0;
    for (const w of heardWords) {
      if (spokenWords.has(w)) overlap += 1;
    }
    if (overlap / heardWords.length >= 0.6) return true;
  }

  return false;
}

/**
 * Negation-first deterministic voice command parser (mirrors VoiceCommandController.kt).
 *
 * CRITICAL PRECEDENCE:
 * 1. Explicit mic pause / resume ("stop listening", "mute mic")
 * 2. Negations & stop/pause/quiet commands ("stop reading", "pause reading", "dont read",
 *    "stop talking", "be quiet", "shut up", "stop") — checked BEFORE mode keywords so
 *    "stop reading" NEVER accidentally switches into Reading mode!
 * 3. Audio mute / unmute
 * 4. Explicit start/resume mode commands ("start reading", "start navigation", "read this")
 * 5. Utility queries ("repeat", "how far", "check yellow path", "scan now")
 * 6. Direct mode keywords ("navigation", "reading", "surroundings")
 */
export function parseVoiceCommand(rawTranscript: string): ParsedVoiceAction {
  const wake = extractWakeWord(rawTranscript);
  const spoken = wake.detected ? wake.remainder : normalizeSpeechText(rawTranscript);
  if (wake.detected && !spoken) {
    return { type: 'wake_aariva' };
  }
  if (!spoken) return null;

  // 0. Put AARIVA back into always-recording wake-word standby
  if (/\b(go to sleep|sleep mode|standby|stand by|sleep now|thats all|thank you sleep)\b/.test(spoken) || spoken === 'sleep') {
    return { type: 'sleep_aariva' };
  }

  // 1. Microphone pause / resume
  if (/\b(stop listening|pause listening|stop listing|mute mic|turn off mic|mic off|disable voice)\b/.test(spoken)) {
    return { type: 'pause_voice' };
  }
  if (/\b(start listening|resume listening|unmute mic|turn on mic|mic on|enable voice|wake up)\b/.test(spoken)) {
    return { type: 'resume_voice' };
  }

  // 2. STOP / PAUSE / CANCEL / SILENCE (must run BEFORE "reading" / "navigation" / "surroundings")
  if (
    /\b(stop|pause|halt|quit|end|cancel|exit|disable|turn off|dont|do not|no more|enough|never mind|nevermind)\s+(the\s+)?(reading|read|reader|talking|speaking|speech|voice output|scanning|scan|loop|vision|describing|description|navigation|navigating|surroundings|telling|output|it|that|now|please)\b/.test(
      spoken
    )
  ) {
    const label = spoken.includes('read')
      ? 'Stopped reading'
      : spoken.includes('navigat')
      ? 'Paused navigation'
      : spoken.includes('surround')
      ? 'Paused surroundings'
      : 'Stopped speaking and paused loop';
    return { type: 'stop_reading', label };
  }

  if (
    /\b(shut up|be quiet|quiet|silence|hush|shush|shh|hold on|freeze|wait a second|stop it|stop now|stop please|pause please|pause it|stop all)\b/.test(
      spoken
    ) ||
    spoken === 'stop' ||
    spoken === 'pause' ||
    spoken === 'cancel' ||
    spoken === 'enough'
  ) {
    return { type: 'stop_reading', label: 'Stopped reading' };
  }

  // 3. TTS audio mute / unmute
  if (/\b(mute|mute audio|mute sound|mute speech|sound off|audio off|turn off sound|turn off audio|no audio)\b/.test(spoken)) {
    return { type: 'set_audio', enabled: false };
  }
  if (/\b(unmute|unmute audio|unmute sound|sound on|audio on|turn on sound|turn on audio|speak up|voice on)\b/.test(spoken)) {
    return { type: 'set_audio', enabled: true };
  }

  // 4. Specific utility queries before broad mode keywords (e.g. "how far is the obstacle")
  if (/\b(repeat|say again|say that again|what did you say|one more time|pardon)\b/.test(spoken)) {
    return { type: 'repeat_last' };
  }

  if (/\b(distance|how far|how close|clearance|millimeters|meters|range)\b/.test(spoken)) {
    return { type: 'read_distance' };
  }

  if (/\b(yellow path|tactile|am i on path|on the path|check path|where is the path|am i drifting|alignment)\b/.test(spoken)) {
    return { type: 'read_path' };
  }

  // 5. Explicit start/resume continuous mode phrases & mode switches
  const wantsContinuousStart = /\b(start|begin|resume|continue|keep|turn on|enable|auto)\b/.test(spoken);
  const wantsImmediateScan = /\b(this|that|it|now|aloud|out loud|sign|label|page|wall|screen|ahead|please|for me)\b/.test(
    spoken
  );

  if (/\b(reading|read|text|sign|signs|label|ocr|book|menu|letter|document)\b/.test(spoken)) {
    return {
      type: 'mode',
      mode: 'reading',
      startLoop: wantsContinuousStart,
      autoScan: true,
    };
  }

  if (/\b(navigation|navigate|navigating|walk|walking|obstacle|obstacles|hazard|hazards|guide me)\b/.test(spoken)) {
    return {
      type: 'mode',
      mode: 'navigation',
      startLoop: wantsContinuousStart,
      autoScan: wantsContinuousStart || wantsImmediateScan,
    };
  }

  if (
    /\b(surroundings|surrounding|surround|around me|describe room|describe area|where am i|environment|whats around|what is around|room layout)\b/.test(
      spoken
    )
  ) {
    return {
      type: 'mode',
      mode: 'surroundings',
      startLoop: wantsContinuousStart,
      autoScan: true,
    };
  }

  // 6. Generic start/resume loop
  if (
    /\b(start loop|resume loop|start vision|resume vision|start scanning|resume scanning|start talking|start describing|keep going|continue scanning)\b/.test(
      spoken
    ) ||
    spoken === 'start' ||
    spoken === 'resume' ||
    spoken === 'continue' ||
    spoken === 'go'
  ) {
    return { type: 'toggle_loop', active: true };
  }

  if (/\b(describe|what is ahead|whats ahead|what do you see|scan|scan now|check now|check ahead|look|analyze)\b/.test(spoken)) {
    return { type: 'analyze_now' };
  }

  return null;
}

export interface DistanceEvaluation {
  isDanger: boolean;
  shouldTriggerAlert: boolean;
  severity: 'danger' | 'caution' | 'clear';
  label: string;
}

export function evaluateDistanceAlert(
  distanceMm: number,
  nowMs: number,
  lastAlertMs: number,
  thresholdMm: number = DANGER_THRESHOLD_MM,
  cooldownMs: number = DANGER_COOLDOWN_MS
): DistanceEvaluation {
  if (distanceMm < thresholdMm) {
    const shouldTriggerAlert = nowMs - lastAlertMs >= cooldownMs;
    return {
      isDanger: true,
      shouldTriggerAlert,
      severity: 'danger',
      label: 'Stop, obstacle ahead',
    };
  }
  if (distanceMm < thresholdMm * 1.5) {
    return {
      isDanger: false,
      shouldTriggerAlert: false,
      severity: 'caution',
      label: 'Object approaching',
    };
  }
  return {
    isDanger: false,
    shouldTriggerAlert: false,
    severity: 'clear',
    label: 'Path clear',
  };
}

/**
 * Exponential backoff delay used by VoiceCommandController to eliminate
 * the infinite hot-loop crash in SpeechRecognizer.onError().
 */
export function computeBackoffDelay(
  consecutiveErrors: number,
  baseMs: number = SPEECH_BACKOFF_BASE_MS,
  maxMs: number = SPEECH_BACKOFF_MAX_MS
): number {
  if (consecutiveErrors <= 0) return baseMs;
  const scaled = baseMs * Math.pow(2, Math.min(consecutiveErrors - 1, 6));
  return Math.min(maxMs, Math.round(scaled));
}

export function enforceWordLimit(text: string, maxWords = 15): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  if (words.length <= maxWords) return cleaned;
  return words.slice(0, maxWords).join(' ').replace(/[,;:\-]+$/, '');
}

export function parseDistanceJson(rawJson: string): number | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (typeof parsed.mm === 'number' && Number.isFinite(parsed.mm) && parsed.mm >= 0 && parsed.mm <= 10000) {
      return Math.round(parsed.mm);
    }
    return null;
  } catch {
    return null;
  }
}
