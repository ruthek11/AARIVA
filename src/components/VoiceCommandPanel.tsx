import { useState } from 'react';
import { CornerDownLeft, Mic, MicOff, Trash2 } from 'lucide-react';

export interface SttTranscriptItem {
  id: string;
  time: string;
  text: string;
  action?: string;
  woke?: boolean;
}

interface VoiceCommandPanelProps {
  voiceActive: boolean;
  micStreamLive: boolean;
  needsMicGesture: boolean;
  isAarivaAwake: boolean;
  requireWakeWord: boolean;
  vadFallbackActive: boolean;
  voiceStatus: string;
  micLevel: number; // 0..1 RMS audio indicator
  interimTranscript: string;
  heardTranscript: string;
  lastCommandFeedback: string;
  transcriptHistory: SttTranscriptItem[];
  isResolvingIntent: boolean;
  onToggleVoice: () => void;
  onEnableMicNow: () => void;
  onToggleAwake: () => void;
  onToggleRequireWakeWord: () => void;
  onToggleEngine: () => void;
  onClearTranscripts: () => void;
  onSubmitPhrase: (phrase: string) => void;
}

export function VoiceCommandPanel({
  voiceActive,
  micStreamLive,
  needsMicGesture,
  isAarivaAwake,
  requireWakeWord,
  vadFallbackActive,
  voiceStatus,
  micLevel,
  interimTranscript,
  heardTranscript,
  lastCommandFeedback,
  transcriptHistory,
  isResolvingIntent,
  onToggleVoice,
  onEnableMicNow,
  onToggleAwake,
  onToggleRequireWakeWord,
  onToggleEngine,
  onClearTranscripts,
  onSubmitPhrase,
}: VoiceCommandPanelProps) {
  const [draftPhrase, setDraftPhrase] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draftPhrase.trim();
    if (!cleaned) return;
    onSubmitPhrase(cleaned);
    setDraftPhrase('');
  };

  const levelPct = Math.max(
    voiceActive && !needsMicGesture ? 6 : 0,
    Math.min(100, Math.round(micLevel * 100))
  );
  const isSpeakingIntoMic = voiceActive && !needsMicGesture && micLevel > 0.14;

  const engineLabel = vadFallbackActive ? 'Gemini Auto-STT' : 'Always-On STT';
  const stateLabel = !voiceActive
    ? 'Mic paused'
    : needsMicGesture
    ? 'Tap to enable mic'
    : isAarivaAwake || !requireWakeWord
    ? 'AARIVA active · Listening'
    : 'Listening · Say "Hey AARIVA"';

  return (
    <div
      aria-label="AARIVA always-on voice command and speech-to-text controller"
      className={`rounded-xl border bg-[#14171C] p-3.5 space-y-2.5 transition-colors ${
        voiceActive && (isAarivaAwake || !requireWakeWord) && !needsMicGesture
          ? 'border-[#F5C400]/75'
          : needsMicGesture && voiceActive
          ? 'border-[#F5C400]/60'
          : 'border-[#262B34]'
      }`}
    >
      {/* Header status line (clean typography, zero static pill badges) */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="font-display font-bold text-[#F3F5F8] tracking-tight">AARIVA</span>
          <span
            data-testid="aariva-state"
            className={`truncate font-mono text-[11px] ${
              voiceActive && (isAarivaAwake || !requireWakeWord) && !needsMicGesture
                ? 'text-[#F5C400] font-semibold'
                : voiceActive && needsMicGesture
                ? 'text-[#F5C400]'
                : voiceActive
                ? 'text-[#CBD5E1]'
                : 'text-[#9BA3B0]'
            }`}
          >
            {stateLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleEngine}
          data-testid="stt-engine-toggle"
          title="Switch between browser Speech-to-Text and continuous Gemini audio listening"
          className="font-mono text-[10px] text-[#8A93A2] hover:text-[#F5C400] underline-offset-2 hover:underline shrink-0 whitespace-nowrap cursor-pointer"
        >
          {engineLabel}
        </button>
      </div>

      {/* Primary controls: Always-On Mic toggle (no manual clip button) + Wake/Sleep */}
      <div className="flex gap-1.5">
        {voiceActive && needsMicGesture ? (
          <button
            type="button"
            onClick={onEnableMicNow}
            className="flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#F5C400] bg-[#F5C400] px-3 py-2 text-xs font-bold text-[#0B0D10] hover:bg-[#FFD21F] transition-colors whitespace-nowrap cursor-pointer"
          >
            <Mic className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Enable Always-On Mic</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleVoice}
            aria-pressed={voiceActive}
            data-testid="always-on-mic-toggle"
            className={`flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              voiceActive
                ? 'border-[#F5C400] bg-[#F5C400]/15 text-[#F5C400]'
                : 'border-[#373E4B] bg-[#1B1F26] text-[#F3F5F8] hover:border-[#F5C400]'
            }`}
          >
            {voiceActive ? (
              <>
                <Mic className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{micStreamLive ? 'Always-On Listening' : 'Always-On Rec'}</span>
              </>
            ) : (
              <>
                <MicOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Resume Always-On Mic</span>
              </>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleAwake}
          aria-pressed={isAarivaAwake}
          data-testid="aariva-wake-toggle"
          className={`inline-flex min-h-[44px] min-w-[78px] items-center justify-center rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            isAarivaAwake
              ? 'border-[#F5C400] bg-[#F5C400] text-[#0B0D10]'
              : 'border-[#262B34] bg-[#0B0D10] text-[#CBD5E1] hover:border-[#F5C400] hover:text-[#F5C400]'
          }`}
        >
          {isAarivaAwake ? 'Awake' : 'Wake'}
        </button>
      </div>

      {/* Live audio input level bar */}
      <div className="h-1 w-full overflow-hidden rounded-full bg-[#262B34]" aria-hidden="true">
        <div
          className={`h-full transition-[width] duration-75 ${
            isSpeakingIntoMic ? 'bg-[#4ADE80]' : 'bg-[#F5C400]'
          }`}
          style={{ width: `${levelPct}%` }}
        />
      </div>

      {/* Compact status + Require "Hey AARIVA" toggle */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[#9BA3B0]">
        <span className="truncate">{voiceStatus}</span>
        <label className="inline-flex items-center gap-1.5 shrink-0 cursor-pointer select-none text-[#CBD5E1]">
          <input
            type="checkbox"
            checked={requireWakeWord}
            onChange={onToggleRequireWakeWord}
            className="h-3.5 w-3.5 accent-[#F5C400] cursor-pointer"
          />
          <span className="whitespace-nowrap">Hey AARIVA gate</span>
        </label>
      </div>

      {/* Live continuous speech-to-text transcript box */}
      <div
        data-testid="live-stt-feed"
        aria-live="polite"
        className="rounded-lg border border-[#262B34] bg-[#0B0D10] px-2.5 py-2 space-y-1 max-h-[104px] overflow-y-auto"
      >
        <div className="flex items-center justify-between text-[10px] font-mono text-[#6E7787]">
          <span>
            LIVE SPEECH-TO-TEXT
            {isResolvingIntent ? ' · Matching...' : ''}
          </span>
          {transcriptHistory.length > 0 && (
            <button
              type="button"
              onClick={onClearTranscripts}
              aria-label="Clear speech-to-text transcript"
              className="inline-flex items-center gap-1 hover:text-[#CBD5E1] cursor-pointer"
            >
              <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {interimTranscript && (
          <div className="font-mono text-[11px] text-[#9BA3B0] italic truncate">
            {interimTranscript}…
          </div>
        )}

        {(heardTranscript || lastCommandFeedback) && (
          <div
            data-testid="voice-feedback"
            className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono text-[11px]"
          >
            {heardTranscript && (
              <span className="text-[#F3F5F8]">
                Heard: &ldquo;{heardTranscript}&rdquo;
              </span>
            )}
            {lastCommandFeedback && (
              <span className="text-[#F5C400] font-medium">→ {lastCommandFeedback}</span>
            )}
          </div>
        )}

        {transcriptHistory.length > 1 && (
          <div className="space-y-0.5 border-t border-[#1D222A] pt-1">
            {transcriptHistory.slice(1, 4).map((item) => (
              <div
                key={item.id}
                className="flex items-baseline justify-between gap-2 font-mono text-[10px] text-[#7D8594]"
              >
                <span className="truncate">
                  &ldquo;{item.text}&rdquo;
                  {item.action ? ` → ${item.action}` : ''}
                </span>
                <span className="shrink-0 tabular-nums">{item.time}</span>
              </div>
            ))}
          </div>
        )}

        {!interimTranscript && !heardTranscript && transcriptHistory.length === 0 && (
          <div className="font-mono text-[11px] text-[#5C6473]">
            Say &ldquo;Hey AARIVA&rdquo; to activate · &ldquo;Stop reading&rdquo; works anytime
          </div>
        )}
      </div>

      {/* Natural-language phrase test / keyboard command input */}
      <form onSubmit={handleSubmit} className="flex gap-1.5">
        <label htmlFor="voice-phrase-input" className="sr-only">
          Speak or type a voice command
        </label>
        <input
          id="voice-phrase-input"
          type="text"
          value={draftPhrase}
          onChange={(e) => setDraftPhrase(e.target.value)}
          placeholder='Try: "Hey AARIVA start reading", "stop reading"'
          className="flex-1 min-w-0 rounded-md border border-[#262B34] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#F3F5F8] placeholder:text-[#5C6473] focus:border-[#F5C400] min-h-[34px]"
        />
        <button
          type="submit"
          disabled={!draftPhrase.trim() || isResolvingIntent}
          aria-label="Run voice command"
          className="inline-flex items-center gap-1 rounded-md border border-[#373E4B] bg-[#1B1F26] px-2.5 py-1.5 text-xs font-medium text-[#F3F5F8] hover:border-[#F5C400] hover:text-[#F5C400] disabled:opacity-40 whitespace-nowrap shrink-0 min-h-[34px] cursor-pointer"
        >
          <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Run</span>
        </button>
      </form>

      <p className="text-[11px] text-[#6E7787] leading-snug">
        Wake: Hey AARIVA · Stop reading · Start reading · Navigation · Surroundings · How far · Repeat · Sleep
      </p>
    </div>
  );
}
