/**
 * Browser-safe audio, alarm tone, vibration, and SpeechSynthesis engine.
 * Mirrors Android AssistAudioEngine.kt by reusing a single AudioContext (zero resource leaks)
 * and exposing speaking state so voice recognition suppresses self-echo.
 */
class WebAudioAssist {
  private audioCtx: AudioContext | null = null;
  private isSpeaking = false;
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

  private setSpeaking(val: boolean): void {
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
    const { flush = false, enabled = true, rate = 1.1 } = options;
    if (!enabled || !text.trim()) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    try {
      const synth = window.speechSynthesis;
      if (flush) {
        synth.cancel();
      }
      const utterance = new SpeechSynthesisUtterance(text.trim());
      utterance.lang = 'en-US';
      utterance.rate = rate;
      utterance.pitch = 1.0;
      utterance.onstart = () => this.setSpeaking(true);
      utterance.onend = () => this.setSpeaking(false);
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
