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
    shortHint: 'Street signs, labels, store hours, and printed text',
    shortcut: '2',
    modePrompt: 'Read all visible signs, labels, screens, or printed text clearly and accurately.',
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
  if (withoutScheme.includes('/') || withoutScheme.includes('@') || withoutScheme.includes(' ') || withoutScheme.includes('?') || withoutScheme.includes('#')) {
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

  const hostnameValid = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
    withoutScheme
  );
  if (hostnameValid && withoutScheme.length <= 128 && !/^\d+$/.test(withoutScheme)) {
    return { valid: true, normalized: withoutScheme.toLowerCase(), error: null };
  }

  return { valid: false, normalized: '', error: 'Invalid ESP32 address. Example: 192.168.1.50 or esp32.local' };
}

export type ParsedVoiceAction =
  | { type: 'mode'; mode: VisionMode }
  | { type: 'pause_voice' }
  | { type: 'resume_voice' }
  | { type: 'analyze_now' }
  | { type: 'toggle_loop'; active: boolean }
  | null;

/**
 * Deterministic voice command parser matching VoiceCommandController.kt.
 * Priority: explicit stop/resume commands -> mode switch -> manual describe.
 */
export function parseVoiceCommand(rawTranscript: string): ParsedVoiceAction {
  const spoken = rawTranscript.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spoken) return null;

  if (/\b(stop listening|pause listening|stop listing|mute mic)\b/.test(spoken)) {
    return { type: 'pause_voice' };
  }
  if (/\b(start listening|resume listening|unmute mic)\b/.test(spoken)) {
    return { type: 'resume_voice' };
  }
  if (/\b(stop loop|pause loop|pause vision)\b/.test(spoken)) {
    return { type: 'toggle_loop', active: false };
  }
  if (/\b(start loop|resume loop|start vision)\b/.test(spoken)) {
    return { type: 'toggle_loop', active: true };
  }
  if (/\b(navigation|navigate|walk|obstacle|hazard)\b/.test(spoken)) {
    return { type: 'mode', mode: 'navigation' };
  }
  if (/\b(reading|read|text|sign)\b/.test(spoken)) {
    return { type: 'mode', mode: 'reading' };
  }
  if (/\b(surroundings|surround|describe room|around me|environment)\b/.test(spoken)) {
    return { type: 'mode', mode: 'surroundings' };
  }
  if (/\b(describe|what is ahead|scan now|check now)\b/.test(spoken)) {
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
