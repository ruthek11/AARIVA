/**
 * Browser-safe audio, alarm tone, vibration, and SpeechSynthesis engine.
 * Mirrors Android AssistAudioEngine.kt by reusing a single AudioContext (zero resource leaks)
 * and tracking the latest spoken utterance so VoiceCommandController can filter self-echo
 * WITHOUT cutting off the microphone during "stop reading" barge-in commands.
 */
class WebAudioAssist {
  private audioCtx: AudioContext | null = null;
  private isSpeaking = false;
  private lastSpokenText = '';
  private lastSpokenEndedAt = 0;
  private recentSpoken: Array<{ text: string; at: number }> = [];
  private listeners = new Set<(speaking: boolean) => void>();

  subscribeSpeaking(cb: (speaking: boolean) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getIsSpeaking(): boolean {
    return this.isSpeaking;
  }

  isSpeakingOrRecent(graceMs = 950): boolean {
    if (this.isSpeaking) return true;
    return this.lastSpokenEndedAt > 0 && Date.now() - this.lastSpokenEndedAt <= graceMs;
  }

  getLastSpokenText(): string {
    return this.lastSpokenText;
  }

  getRecentSpokenTexts(windowMs = 6000): string[] {
    const cutoff = Date.now() - windowMs;
    this.recentSpoken = this.recentSpoken.filter((entry) => entry.at >= cutoff);
    return this.recentSpoken.map((entry) => entry.text);
  }

  private setSpeaking(val: boolean): void {
    if (!val && this.isSpeaking) {
      this.lastSpokenEndedAt = Date.now();
    }
    if (this.isSpeaking === val) return;
    this.isSpeaking = val;
    this.listeners.forEach((cb) => cb(val));
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      try {
        this.audioCtx = new Ctx();
      } catch {
        return null;
      }
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  playDangerTone(): void {
    const ctx = this.getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const pulses = [
        { start: 0, dur: 0.13, freq: 920 },
        { start: 0.17, dur: 0.15, freq: 1120 },
      ];
      for (const p of pulses) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(p.freq, now + p.start);
        gain.gain.setValueAtTime(0.001, now + p.start);
        gain.gain.exponentialRampToValueAtTime(0.08, now + p.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + p.start + p.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + p.start);
        osc.stop(now + p.start + p.dur + 0.01);
      }
    } catch {
      // Ignore autoplay blocks prior to user gesture
    }
  }

  playConfirmChime(kind: 'ack' | 'stop' | 'wake' = 'ack'): void {
    const ctx = this.getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      if (kind === 'wake') {
        const notes = [
          { start: 0, dur: 0.085, freq: 587.33 },
          { start: 0.095, dur: 0.13, freq: 880 },
        ];
        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.freq, now + n.start);
          gain.gain.setValueAtTime(0.001, now + n.start);
          gain.gain.exponentialRampToValueAtTime(0.06, now + n.start + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + n.start);
          osc.stop(now + n.start + n.dur + 0.01);
        }
        return;
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      if (kind === 'stop') {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(310, now + 0.11);
      } else {
        osc.frequency.setValueAtTime(560, now);
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.09);
      }
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.05, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.13);
    } catch {
      // Ignore autoplay blocks
    }
  }

  vibrateDanger(): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([250, 100, 250]);
      } catch {
        // Unsupported device
      }
    }
  }

  speak(text: string, options: { flush?: boolean; enabled?: boolean; rate?: number } = {}): void {
    const { flush = false, enabled = true, rate = 1.22 } = options;
    const cleaned = text.trim();
    if (!enabled || !cleaned) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    try {
      const synth = window.speechSynthesis;
      if (flush) {
        synth.cancel();
      }
      this.lastSpokenText = cleaned;
      this.recentSpoken.push({ text: cleaned, at: Date.now() });
      if (this.recentSpoken.length > 8) this.recentSpoken.shift();
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.lang = 'en-US';
      utterance.rate = rate;
      utterance.pitch = 1.0;
      utterance.onstart = () => this.setSpeaking(true);
      utterance.onend = () => {
        this.recentSpoken.push({ text: cleaned, at: Date.now() });
        this.setSpeaking(false);
      };
      utterance.onerror = () => this.setSpeaking(false);
      synth.speak(utterance);
    } catch {
      this.setSpeaking(false);
    }
  }

  stopSpeech(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    this.setSpeaking(false);
  }
}

export const webAudioAssist = new WebAudioAssist();
