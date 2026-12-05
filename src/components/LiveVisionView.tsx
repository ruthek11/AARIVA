import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Pause,
  Play,
  RotateCcw,
  ScanEye,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import { SIMULATED_SCENES } from '../data/simulatedScenes';
import {
  analyzeYellowTactilePixels,
  type TactileAnalysisResult,
} from '../utils/tactileAnalyzer';
import {
  cleanSttTranscript,
  computeAdaptiveVadThreshold,
  computeBackoffDelay,
  DANGER_COOLDOWN_MS,
  DANGER_THRESHOLD_MM,
  evaluateDistanceAlert,
  evaluateUtteranceWithWakeWord,
  isInterruptVoiceAction,
  isLikelyTtsEcho,
  parseDistanceJson,
  pickBestRecognitionAlternative,
  shouldSkipDuplicateReading,
  TACTILE_COOLDOWN_MS,
  validateEspHost,
  VISION_MODES,
  type ParsedVoiceAction,
  type VisionMode,
} from '../utils/assistLogic';
import { webAudioAssist } from '../utils/webAudioAssist';
import { VoiceCommandPanel, type SttTranscriptItem } from './VoiceCommandPanel';

type FeedSource = 'simulate' | 'camera' | 'esp32';
type ModelPreference = 'gemini-3.5-flash-lite' | 'gemini-3.1-flash-lite' | 'gemini-2.5-flash-lite';

interface SpeechLogEntry {
  id: string;
  time: string;
  category: 'Vision' | 'Danger Alert' | 'Tactile Path' | 'Voice' | 'Error';
  mode?: string;
  text: string;
  meta?: string;
}

interface SpeechRecognitionAltLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length?: number;
  [index: number]: SpeechRecognitionAltLike;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function formatClock(date = new Date()): string {
  return date.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function drawProceduralFallbackScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  driftOffset: number
): void {
  // Sky & horizon
  ctx.fillStyle = '#333A45';
  ctx.fillRect(0, 0, width, height * 0.42);
  // Concrete sidewalk
  ctx.fillStyle = '#59606B';
  ctx.fillRect(0, height * 0.42, width, height * 0.58);

  // Perspective yellow tactile strip (driftOffset in [-1, 1])
  const centerX = width * 0.5 - driftOffset * width * 0.34;
  const topWidth = width * 0.1;
  const bottomWidth = width * 0.3;

  ctx.fillStyle = '#F5C400';
  ctx.beginPath();
  ctx.moveTo(centerX - topWidth / 2, height * 0.44);
  ctx.lineTo(centerX + topWidth / 2, height * 0.44);
  ctx.lineTo(centerX + bottomWidth / 2, height);
  ctx.lineTo(centerX - bottomWidth / 2, height);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#C99E00';
  ctx.lineWidth = 2;
  for (let i = 1; i <= 4; i++) {
    const t = i / 5;
    const tx = centerX - topWidth / 2 + topWidth * t;
    const bx = centerX - bottomWidth / 2 + bottomWidth * t;
    ctx.beginPath();
    ctx.moveTo(tx, height * 0.44);
    ctx.lineTo(bx, height);
    ctx.stroke();
  }
}

export function LiveVisionView() {
  const [feedSource, setFeedSource] = useState<FeedSource>('simulate');
  const [sceneId, setSceneId] = useState<string>(SIMULATED_SCENES[0].id);
  const [activeMode, setActiveMode] = useState<VisionMode>('navigation');

  // Simulation controls
  const [driftOffset, setDriftOffset] = useState<number>(0); // -1 (user drifting left -> tiles right) to +1 (user drifting right -> tiles left)
  const [autoWalk, setAutoWalk] = useState<boolean>(false);
  const [distanceMm, setDistanceMm] = useState<number>(SIMULATED_SCENES[0].defaultDistanceMm);
  const [showOverlay, setShowOverlay] = useState<boolean>(true);

  // ESP32-CAM hardware controls (draft vs committed host prevents keystroke reconnect crashes)
  const [draftHost, setDraftHost] = useState<string>('192.168.1.50');
  const [activeHost, setActiveHost] = useState<string>('192.168.1.50');
  const [hostError, setHostError] = useState<string | null>(null);
  const [espStatus, setEspStatus] = useState<string>('Waiting to connect');

  // Device webcam status
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState<boolean>(false);

  // Zero-capture AI Vision loop controls (fast 1.0s default for responsive reading & hazards)
  const [loopActive, setLoopActive] = useState<boolean>(false);
  const [intervalMs, setIntervalMs] = useState<number>(1000);
  const [ttsRate, setTtsRate] = useState<number>(1.22);
  const [preferredModel, setPreferredModel] = useState<ModelPreference>('gemini-3.5-flash-lite');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [lastSpokenText, setLastSpokenText] = useState<string>(
    'Say "Hey AARIVA start reading" or press Start Live Loop.'
  );
  const [lastModelMeta, setLastModelMeta] = useState<string>('Ready · On-device tactile active');
  const [visionError, setVisionError] = useState<string | null>(null);
  const [audioEnabled, setAudioEnabled] = useState<boolean>(true);

  // AARIVA always-on Voice listening & live speech-to-text (continuous barge-in + Gemini Auto-STT fallback)
  const [voiceActive, setVoiceActive] = useState<boolean>(true);
  const [micStreamLive, setMicStreamLive] = useState<boolean>(false);
  const [needsMicGesture, setNeedsMicGesture] = useState<boolean>(false);
  const [micRestartNonce, setMicRestartNonce] = useState<number>(0);
  const [isAarivaAwake, setIsAarivaAwake] = useState<boolean>(false);
  const [requireWakeWord, setRequireWakeWord] = useState<boolean>(true);
  const [vadFallbackActive, setVadFallbackActive] = useState<boolean>(false);
  const [voiceStatus, setVoiceStatus] = useState<string>(
    'Always-on ready · Say "Hey AARIVA" to activate'
  );
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [heardTranscript, setHeardTranscript] = useState<string>('');
  const [lastCommandFeedback, setLastCommandFeedback] = useState<string>('');
  const [transcriptHistory, setTranscriptHistory] = useState<SttTranscriptItem[]>([]);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [isResolvingIntent, setIsResolvingIntent] = useState<boolean>(false);

  // Live tactile HSV reading
  const [tactile, setTactile] = useState<TactileAnalysisResult>({
    guidance: 'On yellow path',
    coverageRatio: 0.16,
    coveragePercent: 16.0,
    centroidX: 0.5,
    yellowPixelCount: 0,
    totalSampled: 0,
    leftBandRatio: 0,
    centerBandRatio: 0.45,
    rightBandRatio: 0,
  });

  // Activity log
  const [logs, setLogs] = useState<SpeechLogEntry[]>([
    {
      id: 'init-1',
      time: formatClock(),
      category: 'Tactile Path',
      text: 'On-device HSV tactile path analyzer initialized (50% bottom ROI).',
      meta: '350ms sensor loop',
    },
  ]);

  // Refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fastCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ocrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const espImgRef = useRef<HTMLImageElement | null>(null);
  const loadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [imagesRevision, setImagesRevision] = useState<number>(0);

  const lastDangerAlertRef = useRef<number>(0);
  const lastTactileAlertRef = useRef<number>(0);
  const lastTactileGuidanceRef = useRef<string>('');
  const inFlightVisionRef = useRef<boolean>(false);
  const visionAbortRef = useRef<AbortController | null>(null);
  const lastAutoVisionRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const activeModeRef = useRef<VisionMode>(activeMode);
  const audioEnabledRef = useRef<boolean>(audioEnabled);
  const ttsRateRef = useRef<number>(ttsRate);
  const distanceMmRef = useRef<number>(distanceMm);
  const preferredModelRef = useRef<ModelPreference>(preferredModel);
  const isAarivaAwakeRef = useRef<boolean>(isAarivaAwake);
  const requireWakeWordRef = useRef<boolean>(requireWakeWord);
  const loopActiveRef = useRef<boolean>(loopActive);
  const autoSleepTimerRef = useRef<number | null>(null);
  const userManuallyPausedMicRef = useRef<boolean>(false);
  const awaitingGestureRef = useRef<boolean>(false);
  const autoObstacleTimerRef = useRef<number | null>(null);
  const speechEpochRef = useRef<number>(0);
  const lastSpokenTextRef = useRef<string>(lastSpokenText);
  const tactileRef = useRef<TactileAnalysisResult>(tactile);
  const lastResolvedCommandRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const sharedAudioCtxRef = useRef<AudioContext | null>(null);
  const sharedMicStreamRef = useRef<MediaStream | null>(null);
  const prewarmedStreamRef = useRef<MediaStream | null>(null);
  const lastSpeechResultAtRef = useRef<number>(0);
  const speechRecRunningRef = useRef<boolean>(false);
  const speechRecActiveEverRef = useRef<boolean>(false);
  const vadInFlightRef = useRef<boolean>(false);
  const applyVoiceTranscriptRef = useRef<
    (
      rawTranscript: string,
      options?: { isFinal?: boolean; allowAiFallback?: boolean; checkEcho?: boolean; asyncAudio?: boolean }
    ) => Promise<void>
  >(async () => {});

  lastSpokenTextRef.current = lastSpokenText;
  tactileRef.current = tactile;
  activeModeRef.current = activeMode;
  audioEnabledRef.current = audioEnabled;
  ttsRateRef.current = ttsRate;
  distanceMmRef.current = distanceMm;
  preferredModelRef.current = preferredModel;
  isAarivaAwakeRef.current = isAarivaAwake;
  requireWakeWordRef.current = requireWakeWord;
  loopActiveRef.current = loopActive;

  const activeScene = useMemo(
    () => SIMULATED_SCENES.find((s) => s.id === sceneId) ?? SIMULATED_SCENES[0],
    [sceneId]
  );

  const appendLog = useCallback(
    (entry: Omit<SpeechLogEntry, 'id' | 'time'>) => {
      setLogs((prev) => [
        {
          ...entry,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          time: formatClock(),
        },
        ...prev.slice(0, 29),
      ]);
    },
    []
  );

  // Preload all 4 generated POV scene photographs
  useEffect(() => {
    let mounted = true;
    for (const scene of SIMULATED_SCENES) {
      if (loadedImagesRef.current.has(scene.id)) continue;
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        if (!mounted) return;
        loadedImagesRef.current.set(scene.id, img);
        setImagesRevision((r) => r + 1);
      };
      img.src = scene.imageSrc;
    }
    return () => {
      mounted = false;
    };
  }, []);

  // Trigger danger alert helper (< 800 mm)
  const triggerDangerAlert = useCallback(
    (measuredMm: number) => {
      const now = Date.now();
      const evaluation = evaluateDistanceAlert(
        measuredMm,
        now,
        lastDangerAlertRef.current,
        DANGER_THRESHOLD_MM,
        DANGER_COOLDOWN_MS
      );
      if (!evaluation.shouldTriggerAlert) return;

      lastDangerAlertRef.current = now;
      webAudioAssist.vibrateDanger();
      if (audioEnabledRef.current) {
        webAudioAssist.playDangerTone();
        webAudioAssist.speak('Stop, obstacle ahead', { flush: true, enabled: true });
      }
      setLastSpokenText('Stop, obstacle ahead');
      appendLog({
        category: 'Danger Alert',
        text: 'Stop, obstacle ahead',
        meta: `${measuredMm} mm (< ${DANGER_THRESHOLD_MM} mm)`,
      });
    },
    [appendLog]
  );

  // Watch distance changes for immediate danger threshold response
  useEffect(() => {
    if (distanceMm < DANGER_THRESHOLD_MM) {
      triggerDangerAlert(distanceMm);
    }
  }, [distanceMm, triggerDangerAlert]);

  // Auto-walk oscillation for simulated drift testing
  useEffect(() => {
    if (!autoWalk || feedSource !== 'simulate' || !activeScene.supportsPanDrift) return;
    let frame = 0;
    const id = window.setInterval(() => {
      frame += 1;
      const next = Math.round(Math.sin(frame * 0.14) * 92) / 100;
      setDriftOffset(next);
    }, 120);
    return () => window.clearInterval(id);
  }, [autoWalk, feedSource, activeScene.supportsPanDrift]);

  // Device camera lifecycle
  useEffect(() => {
    if (feedSource !== 'camera') {
      setCameraActive(false);
      setCameraError(null);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera access is not supported in this browser.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        setCameraError(null);
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Unable to access device camera.';
          setCameraError(
            `Camera unavailable (${msg}). Switch back to Simulate Stream to continue testing.`
          );
          setCameraActive(false);
        }
      }
    }

    startCamera();
    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [feedSource]);

  // Poll real ESP32 /distance JSON endpoint directly on user's LAN (never proxied through cloud server)
  useEffect(() => {
    if (feedSource !== 'esp32') return;
    const valid = validateEspHost(activeHost);
    if (!valid.valid) return;

    let cancelled = false;
    setEspStatus(`Connecting to ${valid.normalized}...`);

    const poll = async () => {
      if (cancelled) return;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 900);
      try {
        const res = await fetch(`http://${valid.normalized}/distance`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        window.clearTimeout(timeout);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const mm = parseDistanceJson(text);
        if (mm !== null && !cancelled) {
          setDistanceMm(mm);
          setEspStatus(`Connected · ${valid.normalized}`);
        }
      } catch {
        window.clearTimeout(timeout);
        if (!cancelled) {
          setEspStatus(
            window.location.protocol === 'https:'
              ? `Blocked or unreachable (${valid.normalized}) — HTTPS browsers block local HTTP; use the Android app or local server.`
              : `Reconnecting to http://${valid.normalized}/distance...`
          );
        }
      }
    };

    poll();
    const timer = window.setInterval(poll, 450);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [feedSource, activeHost]);

  // Render active frame onto canvas + run real pixel-level HSV yellow tactile analyzer
  const renderAndAnalyzeFrame = useCallback((): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    let canReadPixels = true;

    if (feedSource === 'simulate') {
      const loadedImg = loadedImagesRef.current.get(activeScene.id);
      if (loadedImg && loadedImg.naturalWidth > 0) {
        const iw = loadedImg.naturalWidth;
        const ih = loadedImg.naturalHeight;
        const cropTopPx = Math.floor(ih * activeScene.cropTopRatio);
        const usableH = ih - cropTopPx;

        if (activeScene.supportsPanDrift) {
          // Draw scaled image horizontally shifted so yellow tiles actually cross left/right ROI thresholds
          const windowW = iw * 0.56;
          const maxShift = (iw - windowW) / 2;
          // driftOffset > 0 means user drifts RIGHT -> yellow strip shifts LEFT in camera view -> sample further right
          const srcX = Math.max(
            0,
            Math.min(iw - windowW, (iw - windowW) / 2 + driftOffset * maxShift)
          );
          ctx.drawImage(loadedImg, srcX, cropTopPx, windowW, usableH, 0, 0, width, height);
        } else {
          ctx.drawImage(loadedImg, 0, cropTopPx, iw, usableH, 0, 0, width, height);
        }
      } else {
        drawProceduralFallbackScene(ctx, width, height, driftOffset);
      }
    } else if (feedSource === 'camera') {
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        ctx.drawImage(video, 0, 0, width, height);
      } else {
        ctx.fillStyle = '#14171C';
        ctx.fillRect(0, 0, width, height);
        canReadPixels = false;
      }
    } else if (feedSource === 'esp32') {
      const img = espImgRef.current;
      if (img && img.complete && img.naturalWidth > 0) {
        try {
          ctx.drawImage(img, 0, 0, width, height);
        } catch {
          canReadPixels = false;
        }
      } else {
        ctx.fillStyle = '#14171C';
        ctx.fillRect(0, 0, width, height);
        canReadPixels = false;
      }
    }

    // Copy clean frames (before drawing ROI overlays) for Gemini upload:
    // - ocrCanvasRef (960x720) preserves sharp small text for Reading mode
    // - fastCanvasRef (480x360) stays tiny & fast for Navigation/Surroundings
    if (!fastCanvasRef.current) {
      fastCanvasRef.current = document.createElement('canvas');
      fastCanvasRef.current.width = 480;
      fastCanvasRef.current.height = 360;
    }
    if (!ocrCanvasRef.current) {
      ocrCanvasRef.current = document.createElement('canvas');
      ocrCanvasRef.current.width = 960;
      ocrCanvasRef.current.height = 720;
    }
    const fastCtx = fastCanvasRef.current.getContext('2d');
    const ocrCtx = ocrCanvasRef.current.getContext('2d');
    if (canReadPixels) {
      if (fastCtx) fastCtx.drawImage(canvas, 0, 0, 480, 360);
      if (ocrCtx) {
        if (feedSource === 'simulate') {
          const loadedImg = loadedImagesRef.current.get(activeScene.id);
          if (loadedImg && loadedImg.naturalWidth > 0) {
            const iw = loadedImg.naturalWidth;
            const ih = loadedImg.naturalHeight;
            const cropTopPx = Math.floor(ih * activeScene.cropTopRatio);
            const usableH = ih - cropTopPx;
            if (activeScene.supportsPanDrift) {
              const windowW = iw * 0.56;
              const maxShift = (iw - windowW) / 2;
              const srcX = Math.max(
                0,
                Math.min(iw - windowW, (iw - windowW) / 2 + driftOffset * maxShift)
              );
              ocrCtx.drawImage(loadedImg, srcX, cropTopPx, windowW, usableH, 0, 0, 960, 720);
            } else {
              ocrCtx.drawImage(loadedImg, 0, cropTopPx, iw, usableH, 0, 0, 960, 720);
            }
          } else {
            ocrCtx.drawImage(canvas, 0, 0, 960, 720);
          }
        } else if (feedSource === 'camera' && videoRef.current && videoRef.current.videoWidth > 0) {
          ocrCtx.drawImage(videoRef.current, 0, 0, 960, 720);
        } else if (feedSource === 'esp32' && espImgRef.current && espImgRef.current.naturalWidth > 0) {
          try {
            ocrCtx.drawImage(espImgRef.current, 0, 0, 960, 720);
          } catch {
            // Cross-origin stream
          }
        } else {
          ocrCtx.drawImage(canvas, 0, 0, 960, 720);
        }
      }
    }

    // Run real HSV yellow tactile paving detection on bottom 50% pixels
    let result: TactileAnalysisResult | null = null;
    if (canReadPixels) {
      try {
        const imgData = ctx.getImageData(0, 0, width, height);
        result = analyzeYellowTactilePixels(imgData.data, width, height);
        setTactile(result);

        if (result.guidance !== 'No tactile path') {
          const now = Date.now();
          const changed = result.guidance !== lastTactileGuidanceRef.current;
          if (
            (changed && now - lastTactileAlertRef.current >= 1600) ||
            now - lastTactileAlertRef.current >= TACTILE_COOLDOWN_MS
          ) {
            if (changed) {
              lastTactileGuidanceRef.current = result.guidance;
              lastTactileAlertRef.current = now;
              if (audioEnabledRef.current && loopActive && distanceMmRef.current >= DANGER_THRESHOLD_MM) {
                webAudioAssist.speak(result.guidance, { flush: false, enabled: true });
              }
            }
          }
        } else {
          lastTactileGuidanceRef.current = 'No tactile path';
        }
      } catch {
        // Cross-origin ESP32 stream without CORS header
      }
    }

    // Precision subtle tactile ROI overlay (non-intrusive, crisp instrument graphics)
    if (showOverlay && canReadPixels && result) {
      const roiY = Math.round(height * 0.5);
      const leftX = Math.round(width * 0.38);
      const rightX = Math.round(width * 0.62);

      ctx.save();
      ctx.strokeStyle = 'rgba(245, 196, 0, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);

      // Horizontal bottom-half ROI divider
      ctx.beginPath();
      ctx.moveTo(0, roiY);
      ctx.lineTo(width, roiY);
      ctx.stroke();

      // Center safe-zone vertical threshold rails
      ctx.beginPath();
      ctx.moveTo(leftX, roiY);
      ctx.lineTo(leftX, height);
      ctx.moveTo(rightX, roiY);
      ctx.lineTo(rightX, height);
      ctx.stroke();
      ctx.setLineDash([]);

      // Detected yellow strip centroid marker
      if (result.centroidX !== null) {
        const cx = result.centroidX * width;
        const markerColor =
          result.guidance === 'On yellow path' ? '#16A34A' : '#F5C400';

        ctx.fillStyle = markerColor;
        ctx.strokeStyle = '#0B0D10';
        ctx.lineWidth = 2;

        ctx.beginPath();
        ctx.moveTo(cx, height - 28);
        ctx.lineTo(cx - 11, height - 10);
        ctx.lineTo(cx + 11, height - 10);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx, roiY);
        ctx.lineTo(cx, height - 28);
        ctx.strokeStyle = markerColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }, [activeScene, driftOffset, feedSource, loopActive, showOverlay]);

  // Re-render immediately when simulation parameters or images change
  useEffect(() => {
    renderAndAnalyzeFrame();
  }, [renderAndAnalyzeFrame, imagesRevision]);

  // Continuous live frame ticker for webcam / ESP32 feeds
  useEffect(() => {
    if (feedSource === 'simulate') return;
    const id = window.setInterval(renderAndAnalyzeFrame, 220);
    return () => window.clearInterval(id);
  }, [feedSource, renderAndAnalyzeFrame]);

  // Send sampled frame to server-side Gemini Flash-Lite endpoint (high-res OCR for Reading, fast compact for Nav)
  const analyzeCurrentFrame = useCallback(
    async (manualTrigger = false): Promise<void> => {
      if (inFlightVisionRef.current) {
        if (!manualTrigger) return;
        visionAbortRef.current?.abort();
      }
      renderAndAnalyzeFrame();

      const modeSnapshot = activeModeRef.current;
      const isReading = modeSnapshot === 'reading';
      const sourceCanvas = isReading
        ? ocrCanvasRef.current ?? canvasRef.current
        : fastCanvasRef.current ?? canvasRef.current;
      if (!sourceCanvas) return;

      let dataUrl = '';
      try {
        dataUrl = sourceCanvas.toDataURL('image/jpeg', isReading ? 0.86 : 0.62);
      } catch {
        setVisionError(
          'Unable to capture frame pixels from ESP32 stream (missing Access-Control-Allow-Origin header on firmware).'
        );
        return;
      }

      const controller = new AbortController();
      visionAbortRef.current = controller;
      inFlightVisionRef.current = true;
      setIsAnalyzing(true);
      if (manualTrigger) {
        setVisionError(null);
      }

      const distSnapshot = distanceMmRef.current;
      const epochSnapshot = speechEpochRef.current;

      try {
        const res = await fetch('/api/vision/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            imageBase64: dataUrl,
            mimeType: 'image/jpeg',
            mode: modeSnapshot,
            preferredModel: preferredModelRef.current,
            distanceMm: distSnapshot,
          }),
        });

        const payload = (await res.json()) as {
          text?: string;
          modelUsed?: string;
          fallbackTriggered?: boolean;
          latencyMs?: number;
          error?: string;
          code?: string;
        };

        if (!res.ok) {
          const message = payload.error || `Vision request failed (HTTP ${res.status}).`;
          setVisionError(message);
          setLastModelMeta(`HTTP ${res.status}`);
          appendLog({
            category: 'Error',
            text: message,
            meta: payload.code || `HTTP ${res.status}`,
          });
          if (
            payload.code === 'API_KEY_MISSING' ||
            payload.code === 'API_KEY_INVALID' ||
            payload.code === 'PERMISSION_DENIED'
          ) {
            setLoopActive(false);
          }
          return;
        }

        // If user said "stop reading" while this request was in flight, discard stale output
        if (epochSnapshot !== speechEpochRef.current) {
          return;
        }

        const spoken = (payload.text || '').trim();
        setVisionError(null);
        if (spoken) {
          const now = Date.now();
          const isDuplicate =
            !manualTrigger &&
            shouldSkipDuplicateReading(
              spoken,
              lastAutoVisionRef.current.text,
              now,
              lastAutoVisionRef.current.at
            );

          const modelNote = `${payload.modelUsed ?? 'gemini-3.5-flash-lite'}${
            payload.fallbackTriggered ? ' (fallback)' : ''
          } · ${payload.latencyMs ?? 0}ms${isReading ? ' · HD OCR' : ''}`;
          setLastModelMeta(modelNote);
          setLastSpokenText(spoken);

          if (!isDuplicate) {
            lastAutoVisionRef.current = { text: spoken, at: now };
            appendLog({
              category: 'Vision',
              mode: modeSnapshot,
              text: spoken,
              meta: modelNote,
            });
            if (audioEnabledRef.current && now - lastDangerAlertRef.current > 2000) {
              webAudioAssist.speak(spoken, {
                flush: manualTrigger || isReading,
                enabled: true,
                rate: ttsRateRef.current,
              });
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Network error calling vision backend.';
        setVisionError(msg);
        appendLog({ category: 'Error', text: msg });
      } finally {
        if (visionAbortRef.current === controller) {
          visionAbortRef.current = null;
          inFlightVisionRef.current = false;
          setIsAnalyzing(false);
        }
      }
    },
    [appendLog, renderAndAnalyzeFrame]
  );

  // Fast chained zero-capture loop (fires next check immediately after interval without dead gaps)
  useEffect(() => {
    if (!loopActive) return;
    let cancelled = false;
    let timerId: number | null = null;

    const tick = async () => {
      if (cancelled) return;
      const started = Date.now();
      await analyzeCurrentFrame(false);
      if (cancelled) return;
      const elapsed = Date.now() - started;
      const waitMs = Math.max(150, intervalMs - elapsed);
      timerId = window.setTimeout(() => {
        void tick();
      }, waitMs);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [loopActive, intervalMs, activeMode, analyzeCurrentFrame]);

  // Append live finalized speech-to-text entry to the rolling transcript box
  const recordSttEntry = useCallback((text: string, action?: string, woke?: boolean) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setTranscriptHistory((prev) => {
      const top = prev[0];
      if (top && top.text.toLowerCase() === cleaned.toLowerCase()) {
        if (action && top.action !== action) {
          return [{ ...top, action, woke: woke ?? top.woke }, ...prev.slice(1)];
        }
        return prev;
      }
      return [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          time: formatClock(),
          text: cleaned,
          action,
          woke,
        },
        ...prev.slice(0, 14),
      ];
    });
  }, []);

  // Automatically return AARIVA quietly to wake-word standby after 12s of idle time
  const clearAutoSleepTimer = useCallback(() => {
    if (autoSleepTimerRef.current !== null) {
      window.clearTimeout(autoSleepTimerRef.current);
      autoSleepTimerRef.current = null;
    }
  }, []);

  const scheduleAutoSleep = useCallback(() => {
    clearAutoSleepTimer();
    if (!requireWakeWordRef.current) return;
    autoSleepTimerRef.current = window.setTimeout(() => {
      autoSleepTimerRef.current = null;
      if (!requireWakeWordRef.current || !isAarivaAwakeRef.current) return;
      isAarivaAwakeRef.current = false;
      setIsAarivaAwake(false);
      setVoiceStatus('Always listening · Say "Hey AARIVA"');
    }, 12000);
  }, [clearAutoSleepTimer]);

  // Execute a resolved ParsedVoiceAction across UI state, loop, and speech engine
  const executeVoiceAction = useCallback(
    (
      action: NonNullable<ParsedVoiceAction>,
      rawTranscript: string,
      options: { viaAi?: boolean; wokeNow?: boolean } = {}
    ): string | null => {
      const { viaAi = false, wokeNow = false } = options;
      const actionKey = JSON.stringify(action);
      const now = Date.now();
      if (
        actionKey === lastResolvedCommandRef.current.key &&
        now - lastResolvedCommandRef.current.at < 950
      ) {
        return null;
      }
      lastResolvedCommandRef.current = { key: actionKey, at: now };

      const originMeta = viaAi
        ? `"${rawTranscript}" · AI intent`
        : wokeNow
        ? `"${rawTranscript}" · Hey AARIVA`
        : `"${rawTranscript}"`;

      if (action.type === 'wake_aariva') {
        isAarivaAwakeRef.current = true;
        setIsAarivaAwake(true);
        setVoiceActive(true);
        userManuallyPausedMicRef.current = false;
        scheduleAutoSleep();
        const msg = 'AARIVA activated · Listening (12s)';
        setLastCommandFeedback(msg);
        setVoiceStatus('AARIVA active · Say a command (auto-standby 12s)');
        webAudioAssist.playConfirmChime('wake');
        webAudioAssist.speak('Listening', {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: msg, meta: originMeta });
        return msg;
      }

      if (action.type === 'sleep_aariva') {
        clearAutoSleepTimer();
        isAarivaAwakeRef.current = false;
        setIsAarivaAwake(false);
        const msg = 'AARIVA standby (listening for "Hey AARIVA")';
        setLastCommandFeedback('Standby mode');
        setVoiceStatus('Always listening · Say "Hey AARIVA"');
        webAudioAssist.playConfirmChime('stop');
        webAudioAssist.speak('Standing by', {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: msg, meta: originMeta });
        return 'Standby mode';
      }

      // Keep the 12s active window alive when the user issues real commands while awake
      if (isAarivaAwakeRef.current && action.type !== 'pause_voice') {
        scheduleAutoSleep();
      }

      if (action.type === 'stop_reading') {
        // Bump epoch and abort in-flight Gemini HTTP call immediately
        speechEpochRef.current += 1;
        visionAbortRef.current?.abort();
        setLoopActive(false);
        webAudioAssist.stopSpeech();
        if (audioEnabledRef.current) {
          webAudioAssist.playConfirmChime('stop');
          webAudioAssist.speak('Stopped reading', {
            flush: true,
            enabled: true,
            rate: ttsRateRef.current,
          });
        }
        const summary = `${action.label} & paused loop`;
        setLastCommandFeedback(summary);
        setLastSpokenText('Reading paused. Say "Hey AARIVA start reading" or press Start Live Loop.');
        appendLog({ category: 'Voice', text: summary, meta: originMeta });
        return summary;
      }

      if (action.type === 'set_audio') {
        setAudioEnabled(action.enabled);
        if (!action.enabled) {
          speechEpochRef.current += 1;
          webAudioAssist.stopSpeech();
          setLastCommandFeedback('Audio muted');
          appendLog({ category: 'Voice', text: 'TTS audio muted', meta: originMeta });
          return 'Audio muted';
        }
        webAudioAssist.playConfirmChime('ack');
        webAudioAssist.speak('Audio on', {
          flush: true,
          enabled: true,
          rate: ttsRateRef.current,
        });
        setLastCommandFeedback('Audio unmuted');
        appendLog({ category: 'Voice', text: 'TTS audio unmuted', meta: originMeta });
        return 'Audio unmuted';
      }

      if (action.type === 'mode') {
        lastAutoVisionRef.current = { text: '', at: 0 };
        visionAbortRef.current?.abort();
        activeModeRef.current = action.mode;
        setActiveMode(action.mode);
        const label = VISION_MODES.find((m) => m.id === action.mode)?.label ?? action.mode;
        if (!audioEnabledRef.current && (action.startLoop || action.autoScan)) {
          audioEnabledRef.current = true;
          setAudioEnabled(true);
        }
        webAudioAssist.playConfirmChime(wokeNow ? 'wake' : 'ack');

        if (action.startLoop) {
          setLoopActive(true);
          const feedback = `Started ${label} mode & live loop`;
          setLastCommandFeedback(feedback);
          webAudioAssist.speak(`Starting ${label}`, {
            flush: true,
            enabled: audioEnabledRef.current,
            rate: ttsRateRef.current,
          });
          appendLog({ category: 'Voice', text: feedback, meta: originMeta });
          return feedback;
        }
        if (action.autoScan) {
          const feedback = `${label} mode · scanning frame`;
          setLastCommandFeedback(feedback);
          webAudioAssist.speak(`${label} mode`, {
            flush: true,
            enabled: audioEnabledRef.current,
            rate: ttsRateRef.current,
          });
          appendLog({ category: 'Voice', text: feedback, meta: originMeta });
          window.setTimeout(() => void analyzeCurrentFrame(true), 40);
          return feedback;
        }
        const feedback = `Switched to ${label} mode`;
        setLastCommandFeedback(feedback);
        webAudioAssist.speak(`${label} mode`, {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: feedback, meta: originMeta });
        return feedback;
      }

      if (action.type === 'pause_voice') {
        // Put AARIVA back into always-listening standby without speaking the wake word aloud
        clearAutoSleepTimer();
        isAarivaAwakeRef.current = false;
        setIsAarivaAwake(false);
        setVoiceStatus('Always listening · Say "Hey AARIVA"');
        setLastCommandFeedback('AARIVA standby');
        webAudioAssist.playConfirmChime('stop');
        webAudioAssist.speak('Standing by', {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: 'AARIVA entered wake-word standby', meta: originMeta });
        return 'AARIVA standby';
      }

      if (action.type === 'resume_voice') {
        userManuallyPausedMicRef.current = false;
        setVoiceActive(true);
        isAarivaAwakeRef.current = true;
        setIsAarivaAwake(true);
        scheduleAutoSleep();
        setLastCommandFeedback('Listening');
        webAudioAssist.playConfirmChime('wake');
        webAudioAssist.speak('Listening', {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: 'Voice listening active', meta: originMeta });
        return 'Listening';
      }

      if (action.type === 'toggle_loop') {
        if (!action.active) {
          speechEpochRef.current += 1;
          visionAbortRef.current?.abort();
          webAudioAssist.stopSpeech();
        } else {
          lastAutoVisionRef.current = { text: '', at: 0 };
        }
        setLoopActive(action.active);
        const msg = action.active ? 'Live loop started' : 'Live loop paused';
        setLastCommandFeedback(msg);
        webAudioAssist.playConfirmChime(action.active ? 'ack' : 'stop');
        webAudioAssist.speak(msg, {
          flush: true,
          enabled: audioEnabledRef.current,
          rate: ttsRateRef.current,
        });
        appendLog({ category: 'Voice', text: msg, meta: originMeta });
        return msg;
      }

      if (action.type === 'analyze_now') {
        lastAutoVisionRef.current = { text: '', at: 0 };
        setLastCommandFeedback('Scanning frame now');
        webAudioAssist.playConfirmChime('ack');
        void analyzeCurrentFrame(true);
        appendLog({ category: 'Voice', text: 'Triggered immediate frame scan', meta: originMeta });
        return 'Scanning frame now';
      }

      if (action.type === 'repeat_last') {
        const msg = lastSpokenTextRef.current;
        setLastCommandFeedback('Repeated last output');
        webAudioAssist.speak(msg, { flush: true, enabled: true, rate: ttsRateRef.current });
        appendLog({ category: 'Voice', text: `Repeated: ${msg}`, meta: originMeta });
        return 'Repeated last output';
      }

      if (action.type === 'read_distance') {
        const mm = distanceMmRef.current;
        const meters = (mm / 1000).toFixed(1);
        const msg =
          mm < DANGER_THRESHOLD_MM
            ? `Obstacle ${mm} millimeters ahead. Stop.`
            : `${mm} millimeters clear ahead, about ${meters} meters.`;
        setLastCommandFeedback(`Distance: ${mm} mm`);
        setLastSpokenText(msg);
        webAudioAssist.speak(msg, { flush: true, enabled: true, rate: ttsRateRef.current });
        appendLog({ category: 'Voice', text: msg, meta: originMeta });
        return `Distance: ${mm} mm`;
      }

      if (action.type === 'read_path') {
        const g = tactileRef.current.guidance;
        setLastCommandFeedback(`Path: ${g}`);
        webAudioAssist.speak(g, { flush: true, enabled: true, rate: ttsRateRef.current });
        appendLog({ category: 'Voice', text: `Path status: ${g}`, meta: originMeta });
        return `Path: ${g}`;
      }
      return null;
    },
    [analyzeCurrentFrame, appendLog, clearAutoSleepTimer, scheduleAutoSleep]
  );

  // Convert server intent ID into typed ParsedVoiceAction
  const intentIdToAction = useCallback((intent: string): ParsedVoiceAction => {
    switch (intent) {
      case 'wake_aariva':
        return { type: 'wake_aariva' };
      case 'sleep_aariva':
        return { type: 'sleep_aariva' };
      case 'stop_reading':
        return { type: 'stop_reading', label: 'Stopped reading' };
      case 'start_reading':
        return { type: 'mode', mode: 'reading', startLoop: true, autoScan: true };
      case 'read_once':
        return { type: 'mode', mode: 'reading', startLoop: false, autoScan: true };
      case 'start_navigation':
        return { type: 'mode', mode: 'navigation', startLoop: true, autoScan: true };
      case 'navigation_mode':
        return { type: 'mode', mode: 'navigation', startLoop: false, autoScan: false };
      case 'start_surroundings':
        return { type: 'mode', mode: 'surroundings', startLoop: true, autoScan: true };
      case 'surroundings_mode':
        return { type: 'mode', mode: 'surroundings', startLoop: false, autoScan: true };
      case 'start_loop':
        return { type: 'toggle_loop', active: true };
      case 'stop_loop':
        return { type: 'toggle_loop', active: false };
      case 'mute_audio':
        return { type: 'set_audio', enabled: false };
      case 'unmute_audio':
        return { type: 'set_audio', enabled: true };
      case 'pause_voice':
        return { type: 'pause_voice' };
      case 'resume_voice':
        return { type: 'resume_voice' };
      case 'analyze_now':
        return { type: 'analyze_now' };
      case 'repeat_last':
        return { type: 'repeat_last' };
      case 'read_distance':
        return { type: 'read_distance' };
      case 'read_path':
        return { type: 'read_path' };
      default:
        return null;
    }
  }, []);

  // Process any live voice transcript with STRICT final-only "Hey AARIVA" wake gating + 6s TTS echo filter
  const applyVoiceTranscript = useCallback(
    async (
      rawTranscript: string,
      options: { isFinal?: boolean; allowAiFallback?: boolean; checkEcho?: boolean; asyncAudio?: boolean } = {}
    ) => {
      const { isFinal = true, allowAiFallback = true, checkEcho = false, asyncAudio = false } = options;
      const cleaned = rawTranscript.trim();
      if (!cleaned) return;

      if (checkEcho) {
        const echoWindowMs = asyncAudio ? 6000 : 1200;
        const recentTexts = webAudioAssist.getRecentSpokenTexts(echoWindowMs);
        const recentActive = webAudioAssist.isSpeakingOrRecent(echoWindowMs);
        if (isLikelyTtsEcho(cleaned, recentTexts.length > 0 ? recentTexts : webAudioAssist.getLastSpokenText(), recentActive)) {
          return;
        }
      }

      if (!isFinal) {
        setInterimTranscript(cleaned);
      } else {
        setInterimTranscript('');
        setHeardTranscript(cleaned);
      }

      const gated = evaluateUtteranceWithWakeWord(cleaned, {
        requireWakeWord: requireWakeWordRef.current,
        isAwake: isAarivaAwakeRef.current,
      });

      // For unstable interim partial transcripts: NEVER wake AARIVA or run mode commands.
      // Only allow explicit multi-word stop barge-in while the loop or TTS is actively speaking.
      if (!isFinal) {
        const activelyOutputting = loopActiveRef.current || webAudioAssist.getIsSpeaking();
        if (
          activelyOutputting &&
          gated.action &&
          isInterruptVoiceAction(gated.action) &&
          cleaned.split(/\s+/).length >= 2
        ) {
          setHeardTranscript(cleaned);
          executeVoiceAction(gated.action, cleaned, { viaAi: false, wokeNow: false });
        }
        return;
      }

      // 1. In standby without strict "Hey AARIVA": only permit urgent barge-in if loop/TTS is active
      //    (or an explicit multi-word phrase like "stop reading" / "mute audio").
      if (!gated.shouldRunCommand) {
        setLastCommandFeedback('Standby · Say "Hey AARIVA"');
        recordSttEntry(cleaned, 'standby');
        return;
      }

      if (
        requireWakeWordRef.current &&
        !isAarivaAwakeRef.current &&
        !gated.wokeNow &&
        gated.action &&
        isInterruptVoiceAction(gated.action)
      ) {
        const isMultiWord = cleaned.split(/\s+/).length >= 2;
        const activelyOutputting = loopActiveRef.current || webAudioAssist.isSpeakingOrRecent(1000);
        if (!isMultiWord && !activelyOutputting) {
          setLastCommandFeedback('Standby · Say "Hey AARIVA"');
          recordSttEntry(cleaned, 'standby');
          return;
        }
      }

      // Wake AARIVA ONLY on a finalized transcript containing strict "Hey AARIVA"
      if (gated.wokeNow && !isAarivaAwakeRef.current) {
        isAarivaAwakeRef.current = true;
        setIsAarivaAwake(true);
        scheduleAutoSleep();
        setVoiceStatus('AARIVA active · Say a command (auto-standby 12s)');
      }

      // 2. Instant local deterministic command parser (zero latency)
      if (gated.action) {
        const hasUnparsedWakeRemainder =
          gated.wokeNow && gated.action.type === 'wake_aariva' && gated.commandText.length >= 3;

        if (!hasUnparsedWakeRemainder) {
          setHeardTranscript(cleaned);
          const resultLabel = executeVoiceAction(gated.action, cleaned, {
            viaAi: false,
            wokeNow: gated.wokeNow,
          });
          recordSttEntry(cleaned, resultLabel ?? undefined, gated.wokeNow);
          return;
        }
      }

      // 3. Conversational natural-language fallback via /api/voice/command (final utterance only, while awake)
      const queryText = gated.commandText || cleaned;
      if (allowAiFallback && queryText.length >= 4 && (isAarivaAwakeRef.current || gated.wokeNow || !requireWakeWordRef.current)) {
        setIsResolvingIntent(true);
        try {
          const res = await fetch('/api/voice/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ transcript: queryText }),
          });
          if (res.ok) {
            const data = (await res.json()) as { intent?: string };
            // Never let AI intent invent a wake_aariva activation without explicit "Hey AARIVA"
            if (data.intent && data.intent !== 'wake_aariva') {
              const mapped = intentIdToAction(data.intent);
              if (mapped) {
                const label = executeVoiceAction(mapped, cleaned, {
                  viaAi: true,
                  wokeNow: gated.wokeNow,
                });
                recordSttEntry(cleaned, label ?? undefined, gated.wokeNow);
                return;
              }
            }
          }
          if (gated.wokeNow) {
            const label = executeVoiceAction({ type: 'wake_aariva' }, cleaned, { wokeNow: true });
            recordSttEntry(cleaned, label ?? 'Woke AARIVA', true);
          } else {
            setLastCommandFeedback('Transcribed');
            recordSttEntry(cleaned);
          }
        } catch {
          setLastCommandFeedback('Transcribed');
          recordSttEntry(cleaned);
        } finally {
          setIsResolvingIntent(false);
        }
      } else {
        recordSttEntry(cleaned);
      }
    },
    [executeVoiceAction, intentIdToAction, recordSttEntry, scheduleAutoSleep]
  );

  // Keep stable ref so always-on mic effects NEVER tear down on slider, scene, mode, or loop updates
  applyVoiceTranscriptRef.current = applyVoiceTranscript;

  // Acquire microphone directly inside a user gesture when browser blocks auto-start on initial load
  const unlockMicrophoneNow = useCallback(() => {
    userManuallyPausedMicRef.current = false;
    awaitingGestureRef.current = false;
    setNeedsMicGesture(false);
    setVoiceActive(true);

    const existingCtx = sharedAudioCtxRef.current;
    if (existingCtx && existingCtx.state === 'suspended') {
      existingCtx.resume().catch(() => {});
    }

    const hasLiveTrack =
      sharedMicStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live') ?? false;
    if (!hasLiveTrack && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
        .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
        .then((stream) => {
          if (userManuallyPausedMicRef.current) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          if (prewarmedStreamRef.current) {
            prewarmedStreamRef.current.getTracks().forEach((t) => t.stop());
          }
          prewarmedStreamRef.current = stream;
          setNeedsMicGesture(false);
          setMicRestartNonce((n) => n + 1);
        })
        .catch(() => {
          awaitingGestureRef.current = true;
          setNeedsMicGesture(true);
          setVoiceStatus('Microphone permission denied — allow mic in browser bar');
        });
    } else {
      setMicRestartNonce((n) => n + 1);
    }
  }, []);

  // Continuous live microphone RMS meter + adaptive zero-gap rolling-window Gemini Auto-STT + silent-stall watchdog
  useEffect(() => {
    if (!voiceActive) {
      setMicLevel(0);
      setMicStreamLive(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) return;

    let cancelled = false;
    let meterStream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let timerId: number | null = null;
    let watchdogId: number | null = null;

    // Rolling MediaRecorder keeps full valid container header + pre-speech audio so first syllables are never clipped
    let vadRecorder: MediaRecorder | null = null;
    let vadChunks: BlobPart[] = [];
    let vadWindowStartedAt = 0;
    let vadSpeechStartedAt = 0;
    let vadLastSpeechAt = 0;
    let vadWindowHasSpeech = false;
    let vadRecyclingSilent = false;
    let pendingUpload: { blob: Blob; mimeType: string } | null = null;

    // Adaptive ambient noise floor, consecutive-frame click filter, & conservative stall detector
    let noiseFloor = 0.008;
    let consecutiveSpeechTicks = 0;
    let sustainedSpeechMs = 0;
    let stallTriggeredAt = 0;

    const uploadVadBlob = async (blob: Blob, mimeType: string) => {
      if (cancelled || blob.size < 900) return;
      if (vadInFlightRef.current) {
        // Keep only the freshest waiting utterance so back-to-back commands stay responsive
        pendingUpload = { blob, mimeType };
        return;
      }

      vadInFlightRef.current = true;
      setInterimTranscript('Listening · converting speech');
      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('read failed'));
          reader.readAsDataURL(blob);
        });
        const res = await fetch('/api/voice/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: base64,
            mimeType,
            skipIntent: true,
          }),
        });
        if (!cancelled && res.ok) {
          const data = (await res.json()) as { transcript?: string };
          const text = cleanSttTranscript(data.transcript || '');
          if (text) {
            await applyVoiceTranscriptRef.current(text, {
              isFinal: true,
              allowAiFallback: true,
              checkEcho: true,
              asyncAudio: true,
            });
          } else {
            setInterimTranscript('');
          }
        } else if (!cancelled) {
          setInterimTranscript('');
        }
      } catch {
        if (!cancelled) setInterimTranscript('');
      } finally {
        vadInFlightRef.current = false;
        if (!cancelled && pendingUpload) {
          const next = pendingUpload;
          pendingUpload = null;
          void uploadVadBlob(next.blob, next.mimeType);
        }
      }
    };

    const preferredMime =
      typeof MediaRecorder !== 'undefined'
        ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
            MediaRecorder.isTypeSupported(m)
          )
        : undefined;

    const startRollingRecorder = () => {
      if (cancelled || !vadFallbackActive || !meterStream || typeof MediaRecorder === 'undefined') {
        return;
      }
      const liveTrack = meterStream.getAudioTracks().some((t) => t.readyState === 'live');
      if (!liveTrack) return;
      if (vadRecorder && vadRecorder.state === 'recording') return;

      try {
        const rec = preferredMime
          ? new MediaRecorder(meterStream, { mimeType: preferredMime })
          : new MediaRecorder(meterStream);
        vadChunks = [];
        vadWindowStartedAt = Date.now();
        vadSpeechStartedAt = 0;
        vadLastSpeechAt = 0;
        vadWindowHasSpeech = false;
        vadRecyclingSilent = false;

        rec.ondataavailable = (ev) => {
          if (ev.data.size > 0) vadChunks.push(ev.data);
        };

        rec.onstop = () => {
          const captured = vadChunks;
          const hadSpeech = vadWindowHasSpeech && !vadRecyclingSilent;
          const mimeType = (rec.mimeType || 'audio/webm').split(';')[0];
          vadChunks = [];
          vadWindowHasSpeech = false;
          vadRecyclingSilent = false;
          if (vadRecorder === rec) {
            vadRecorder = null;
          }

          // Immediately open the next rolling window FIRST so there is 0ms deaf gap during upload
          if (!cancelled && vadFallbackActive) {
            startRollingRecorder();
          }

          if (!cancelled && hadSpeech && captured.length > 0) {
            const blob = new Blob(captured, { type: mimeType });
            if (blob.size >= 450) {
              void uploadVadBlob(blob, mimeType);
            }
          }
        };

        rec.start(250);
        vadRecorder = rec;
      } catch {
        vadRecorder = null;
      }
    };

    const stopRollingRecorder = (discardAsSilent: boolean) => {
      if (vadRecorder && vadRecorder.state === 'recording') {
        vadRecyclingSilent = discardAsSilent;
        try {
          vadRecorder.stop();
        } catch {
          vadRecorder = null;
        }
      }
    };

    const handleVisibilityOrDevice = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      if (meterStream) {
        const alive = meterStream.getAudioTracks().some((t) => t.readyState === 'live');
        if (!alive) {
          setMicRestartNonce((n) => n + 1);
        } else if (vadFallbackActive && (!vadRecorder || vadRecorder.state !== 'recording')) {
          startRollingRecorder();
        }
      }
    };

    async function startMeterAndRollingVad() {
      try {
        if (
          prewarmedStreamRef.current &&
          prewarmedStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live')
        ) {
          meterStream = prewarmedStreamRef.current;
          prewarmedStreamRef.current = null;
        } else {
          try {
            meterStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });
          } catch {
            meterStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          }
        }

        if (cancelled) {
          meterStream.getTracks().forEach((t) => t.stop());
          return;
        }

        sharedMicStreamRef.current = meterStream;
        awaitingGestureRef.current = false;
        setNeedsMicGesture(false);
        setMicStreamLive(true);

        for (const track of meterStream.getAudioTracks()) {
          track.onended = () => {
            if (!cancelled && !userManuallyPausedMicRef.current) {
              setMicStreamLive(false);
              window.setTimeout(() => {
                if (!cancelled && !userManuallyPausedMicRef.current) {
                  setMicRestartNonce((n) => n + 1);
                }
              }, 400);
            }
          };
        }

        if (vadFallbackActive) {
          setVoiceStatus(
            isAarivaAwakeRef.current || !requireWakeWordRef.current
              ? 'Always listening (Gemini STT) · Say any command'
              : 'Always listening (Gemini STT) · Say "Hey AARIVA"'
          );
          startRollingRecorder();
        }

        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;

        audioCtx = new Ctx();
        sharedAudioCtxRef.current = audioCtx;
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }

        const source = audioCtx.createMediaStreamSource(meterStream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.25;
        source.connect(analyser);
        const samples = new Uint8Array(analyser.frequencyBinCount);

        timerId = window.setInterval(() => {
          if (cancelled || !audioCtx) return;
          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }

          analyser.getByteTimeDomainData(samples);
          let sumSq = 0;
          for (let i = 0; i < samples.length; i++) {
            const norm = (samples[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / samples.length);
          const threshold = computeAdaptiveVadThreshold(noiseFloor);
          const ttsActive = webAudioAssist.isSpeakingOrRecent(700);
          // Require stronger voice while TTS is playing so speaker leak doesn't trigger uploads
          const effectiveThreshold = ttsActive ? Math.max(0.085, threshold * 2.2) : threshold;
          const speechDetected = rms >= effectiveThreshold;

          // Update ambient noise floor slowly when quiet
          if (!speechDetected && !ttsActive && rms > 0) {
            noiseFloor = noiseFloor * 0.92 + rms * 0.08;
          }

          const scaled = Math.min(1, rms * 5.0);
          setMicLevel(scaled);

          const now = Date.now();

          if (vadFallbackActive && typeof MediaRecorder !== 'undefined') {
            if (!vadRecorder || vadRecorder.state === 'inactive') {
              startRollingRecorder();
            } else if (vadRecorder.state === 'recording') {
              if (speechDetected) {
                consecutiveSpeechTicks += 1;
                // Require >= 3 consecutive ticks (225ms) to reject clicks, taps, coughs, and bumps
                if (!vadWindowHasSpeech && consecutiveSpeechTicks >= 3) {
                  vadWindowHasSpeech = true;
                  vadSpeechStartedAt = now;
                  if (!vadInFlightRef.current) {
                    setInterimTranscript('Hearing voice');
                  }
                }
                if (vadWindowHasSpeech) {
                  vadLastSpeechAt = now;
                  if (now - vadSpeechStartedAt >= 3600) {
                    consecutiveSpeechTicks = 0;
                    stopRollingRecorder(false);
                  }
                }
              } else {
                consecutiveSpeechTicks = 0;
                if (vadWindowHasSpeech) {
                  const silenceMs = now - vadLastSpeechAt;
                  const speechDurMs = now - vadSpeechStartedAt;
                  if ((speechDurMs >= 550 && silenceMs >= 650) || speechDurMs >= 3600) {
                    stopRollingRecorder(false);
                  }
                } else if (now - vadWindowStartedAt >= 2200) {
                  // Recycle silent rolling buffer cleanly with zero API upload
                  stopRollingRecorder(true);
                }
              }
            }
          } else if (
            !vadFallbackActive &&
            typeof MediaRecorder !== 'undefined' &&
            lastSpeechResultAtRef.current === 0
          ) {
            // Conservative silent-stall safety net: ONLY auto-switch to Gemini Auto-STT if browser
            // SpeechRecognition has NEVER delivered a single transcript AND user speaks clearly/loudly for >= 900ms
            const clearLoudSpeech = rms >= Math.max(0.085, threshold * 2.1) && !ttsActive;
            if (clearLoudSpeech) {
              sustainedSpeechMs += 75;
              if (sustainedSpeechMs >= 900 && stallTriggeredAt === 0) {
                stallTriggeredAt = now;
              }
            } else {
              sustainedSpeechMs = Math.max(0, sustainedSpeechMs - 50);
            }

            if (stallTriggeredAt > 0 && now - stallTriggeredAt >= 4000) {
              stallTriggeredAt = 0;
              sustainedSpeechMs = 0;
              setVadFallbackActive(true);
              setVoiceStatus('Auto-switched to Gemini Auto-STT');
            }
          }
        }, 75);

        watchdogId = window.setInterval(() => {
          if (cancelled) return;
          if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }
          if (vadFallbackActive && (!vadRecorder || vadRecorder.state !== 'recording')) {
            startRollingRecorder();
          }
        }, 2500);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof DOMException ? err.name : '';
        // Only show "Enable Always-On Mic" prompt if permission was explicitly blocked or needs gesture
        // (and not when SpeechRecognition is already running fine in browsers without hardware mic).
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          awaitingGestureRef.current = true;
          if (!speechRecRunningRef.current) {
            setNeedsMicGesture(true);
            setVoiceStatus('Tap Enable Always-On Mic to start listening');
          }
        }
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityOrDevice);
    navigator.mediaDevices.addEventListener?.('devicechange', handleVisibilityOrDevice);
    void startMeterAndRollingVad();

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityOrDevice);
      navigator.mediaDevices.removeEventListener?.('devicechange', handleVisibilityOrDevice);
      pendingUpload = null;
      stopRollingRecorder(true);
      if (timerId !== null) window.clearInterval(timerId);
      if (watchdogId !== null) window.clearInterval(watchdogId);
      if (meterStream) {
        meterStream.getTracks().forEach((t) => t.stop());
        if (sharedMicStreamRef.current === meterStream) {
          sharedMicStreamRef.current = null;
        }
      }
      if (audioCtx && audioCtx.state !== 'closed') {
        if (sharedAudioCtxRef.current === audioCtx) {
          sharedAudioCtxRef.current = null;
        }
        audioCtx.close().catch(() => {});
      }
      setMicLevel(0);
    };
  }, [voiceActive, vadFallbackActive, micRestartNonce]);

  // Hands-free ALWAYS-ON Web SpeechRecognition (stable dependencies -> zero teardown during loop/slider updates)
  useEffect(() => {
    if (!voiceActive || vadFallbackActive) {
      speechRecRunningRef.current = false;
      return;
    }

    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

    if (!SpeechCtor) {
      setVadFallbackActive(true);
      setVoiceStatus('Always listening (Gemini Auto-STT)');
      return;
    }

    let disposed = false;
    let consecutiveErrors = 0;
    let networkErrors = 0;
    let rapidEmptyEnds = 0;
    let lastStartedAt = 0;
    let gotResultThisSession = false;
    let restartTimer: number | null = null;
    let watchdogTimer: number | null = null;

    const recognition = new SpeechCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 3;
    recognition.lang = 'en-US';

    const switchToGeminiVad = (reason: string) => {
      if (disposed) return;
      disposed = true;
      speechRecRunningRef.current = false;
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      if (watchdogTimer !== null) window.clearInterval(watchdogTimer);
      try {
        recognition.abort();
      } catch {
        // Ignore
      }
      setVadFallbackActive(true);
      setVoiceStatus(reason);
    };

    const scheduleRestart = (delayMs: number) => {
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      if (disposed) return;
      restartTimer = window.setTimeout(() => {
        restartTimer = null;
        if (disposed || speechRecRunningRef.current) return;
        try {
          lastStartedAt = Date.now();
          gotResultThisSession = false;
          recognition.start();
        } catch {
          consecutiveErrors += 1;
          scheduleRestart(computeBackoffDelay(consecutiveErrors, 160, 2200));
        }
      }, delayMs);
    };

    const pickBestTranscript = (res: SpeechRecognitionResultLike): string => {
      const altCount = Math.min(res.length ?? 1, 2);
      const alts: Array<{ transcript: string; confidence?: number }> = [];
      for (let a = 0; a < altCount; a++) {
        const entry = res[a];
        if (entry?.transcript) {
          alts.push({ transcript: entry.transcript, confidence: entry.confidence });
        }
      }
      return pickBestRecognitionAlternative(alts);
    };

    recognition.onstart = () => {
      speechRecRunningRef.current = true;
      speechRecActiveEverRef.current = true;
      consecutiveErrors = 0;
      networkErrors = 0;
      awaitingGestureRef.current = false;
      setNeedsMicGesture(false);
      setMicStreamLive(true);
      setVoiceStatus(
        isAarivaAwakeRef.current || !requireWakeWordRef.current
          ? 'Always listening · AARIVA active (say any command)'
          : 'Always listening · Say "Hey AARIVA" ("stop reading" works anytime)'
      );
    };

    recognition.onresult = (event) => {
      gotResultThisSession = true;
      rapidEmptyEnds = 0;
      lastSpeechResultAtRef.current = Date.now();

      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = pickBestTranscript(res);
        if (res.isFinal) {
          finalText += ` ${txt}`;
        } else {
          interim += ` ${txt}`;
        }
      }
      const cleanInterim = cleanSttTranscript(interim);
      const cleanFinal = cleanSttTranscript(finalText);

      if (cleanInterim) {
        void applyVoiceTranscriptRef.current(cleanInterim, {
          isFinal: false,
          allowAiFallback: false,
          checkEcho: true,
        });
      }
      if (cleanFinal) {
        void applyVoiceTranscriptRef.current(cleanFinal, {
          isFinal: true,
          allowAiFallback: true,
          checkEcho: true,
        });
      }
    };

    recognition.onerror = (event) => {
      if (disposed) return;
      speechRecRunningRef.current = false;

      if (
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture' ||
        event.error === 'language-not-supported'
      ) {
        switchToGeminiVad('Always listening (Gemini Auto-STT)');
        return;
      }

      if (event.error === 'not-allowed') {
        // Inside iframes, Chrome often blocks Web SpeechRecognition while allowing getUserMedia!
        const hasLiveMic =
          sharedMicStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live') ?? false;
        if (hasLiveMic) {
          switchToGeminiVad('Always listening (Gemini Auto-STT)');
          return;
        }
        awaitingGestureRef.current = true;
        setNeedsMicGesture(true);
        setVoiceStatus('Tap Enable Always-On Mic or anywhere to start listening');
        return;
      }

      if (event.error === 'network') {
        networkErrors += 1;
        if (networkErrors >= 2) {
          switchToGeminiVad('Always listening (Gemini Auto-STT)');
          return;
        }
        scheduleRestart(450);
        return;
      }

      if (event.error === 'no-speech') {
        consecutiveErrors = 0;
        scheduleRestart(100);
        return;
      }

      if (event.error === 'aborted') {
        scheduleRestart(140);
        return;
      }

      consecutiveErrors += 1;
      const delay = computeBackoffDelay(consecutiveErrors, 200, 2500);
      setVoiceStatus(`Reconnecting mic (${event.error})...`);
      scheduleRestart(delay);
    };

    recognition.onend = () => {
      speechRecRunningRef.current = false;
      if (disposed || awaitingGestureRef.current) return;
      const runDuration = Date.now() - lastStartedAt;
      if (!gotResultThisSession && runDuration < 450 && speechRecActiveEverRef.current) {
        rapidEmptyEnds += 1;
        if (rapidEmptyEnds >= 4) {
          switchToGeminiVad('Always listening (Gemini Auto-STT)');
          return;
        }
      } else {
        rapidEmptyEnds = 0;
      }
      scheduleRestart(90);
    };

    const handleVisibility = () => {
      if (!disposed && document.visibilityState === 'visible' && !speechRecRunningRef.current && !awaitingGestureRef.current) {
        scheduleRestart(80);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    watchdogTimer = window.setInterval(() => {
      if (!disposed && !speechRecRunningRef.current && !awaitingGestureRef.current && restartTimer === null) {
        scheduleRestart(60);
      }
    }, 2500);

    scheduleRestart(40);

    return () => {
      disposed = true;
      speechRecRunningRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      if (watchdogTimer !== null) window.clearInterval(watchdogTimer);
      try {
        recognition.abort();
      } catch {
        // Ignore
      }
    };
  }, [voiceActive, vadFallbackActive, micRestartNonce]);

  // Synchronously resume AudioContext & unlock blocked mic on the very first user tap/keypress
  useEffect(() => {
    const onUserGesture = () => {
      const ctx = sharedAudioCtxRef.current;
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      if (awaitingGestureRef.current && !userManuallyPausedMicRef.current && voiceActive) {
        unlockMicrophoneNow();
      }
    };
    window.addEventListener('pointerdown', onUserGesture, { passive: true });
    window.addEventListener('keydown', onUserGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onUserGesture);
      window.removeEventListener('keydown', onUserGesture);
    };
  }, [voiceActive, unlockMicrophoneNow]);

  // Keyboard shortcuts (1 = Navigation, 2 = Reading, 3 = Surroundings) for screen-reader/power users
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === '1') {
        setActiveMode('navigation');
        webAudioAssist.speak('Navigation mode selected', { flush: true, enabled: audioEnabledRef.current });
      } else if (e.key === '2') {
        setActiveMode('reading');
        webAudioAssist.speak('Reading mode selected', { flush: true, enabled: audioEnabledRef.current });
      } else if (e.key === '3') {
        setActiveMode('surroundings');
        webAudioAssist.speak('Surroundings mode selected', { flush: true, enabled: audioEnabledRef.current });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Cleanup timers & prewarmed mic stream on unmount
  useEffect(() => {
    return () => {
      if (autoObstacleTimerRef.current !== null) {
        window.clearTimeout(autoObstacleTimerRef.current);
      }
      if (autoSleepTimerRef.current !== null) {
        window.clearTimeout(autoSleepTimerRef.current);
      }
      if (prewarmedStreamRef.current) {
        prewarmedStreamRef.current.getTracks().forEach((t) => t.stop());
        prewarmedStreamRef.current = null;
      }
      visionAbortRef.current?.abort();
      webAudioAssist.stopSpeech();
    };
  }, []);

  const handleSelectScene = (id: string) => {
    const next = SIMULATED_SCENES.find((s) => s.id === id);
    if (!next) return;
    lastAutoVisionRef.current = { text: '', at: 0 };
    setSceneId(next.id);
    setDriftOffset(0);
    setAutoWalk(false);
    setDistanceMm(next.defaultDistanceMm);
    setActiveMode(next.recommendedMode);
  };

  const handleTestObstaclePulse = () => {
    if (autoObstacleTimerRef.current !== null) {
      window.clearTimeout(autoObstacleTimerRef.current);
    }
    const previous = distanceMm >= DANGER_THRESHOLD_MM ? distanceMm : 1650;
    lastDangerAlertRef.current = 0; // Ensure manual test click always fires cleanly
    setDistanceMm(520);
    autoObstacleTimerRef.current = window.setTimeout(() => {
      setDistanceMm(previous);
    }, 3200);
  };

  const handleConnectEsp = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateEspHost(draftHost);
    if (!check.valid) {
      setHostError(check.error);
      webAudioAssist.speak('Invalid ESP32 address', { flush: true, enabled: audioEnabled });
      return;
    }
    setHostError(null);
    setActiveHost(check.normalized);
    setEspStatus(`Connecting to ${check.normalized}...`);
  };

  const handleModeSelect = (mode: VisionMode) => {
    setActiveMode(mode);
    const label = VISION_MODES.find((m) => m.id === mode)?.label ?? mode;
    webAudioAssist.speak(`${label} mode selected`, { flush: true, enabled: audioEnabled });
    appendLog({ category: 'Voice', text: `${label} mode selected`, meta: 'Manual tap' });
  };

  const isDanger = distanceMm < DANGER_THRESHOLD_MM;
  const isCaution = !isDanger && distanceMm < DANGER_THRESHOLD_MM * 1.5;

  return (
    <div className="mx-auto max-w-[1320px] px-4 sm:px-6 pt-5 pb-24 md:pb-12">
      {/* Page title & concise unboxed metadata */}
      <div className="mb-5 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#F3F5F8]">
            Smart Glasses Assistive Vision
          </h1>
          <p className="mt-1 text-sm text-[#9BA3B0]">
            ESP32-CAM · VL53L0X/1X ToF · {(intervalMs / 1000).toFixed(2)}s zero-capture loop · Refactored from Blind_app_2
          </p>
        </div>
        <div className="text-xs font-mono text-[#9BA3B0] tabular-nums">
          {lastModelMeta}
        </div>
      </div>

      {/* Main balanced 2-column workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* LEFT COLUMN (7 cols): Dominant Smart-Glasses Live Viewport + Feed Controls */}
        <section aria-label="Camera viewport and sensor simulation" className="lg:col-span-7 space-y-4">
          {/* Source Switcher Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Video feed source"
              className="inline-flex rounded-lg bg-[#14171C] p-1 border border-[#262B34]"
            >
              {(
                [
                  { id: 'simulate', label: 'Simulate Stream' },
                  { id: 'camera', label: 'Device Camera' },
                  { id: 'esp32', label: 'ESP32-CAM' },
                ] as { id: FeedSource; label: string }[]
              ).map((tab) => {
                const active = feedSource === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFeedSource(tab.id)}
                    className={`rounded-md px-3 py-1.5 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer ${
                      active
                        ? 'bg-[#F5C400] text-[#0B0D10] font-semibold'
                        : 'text-[#9BA3B0] hover:text-[#F3F5F8]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowOverlay((v) => !v)}
              aria-pressed={showOverlay}
              className="text-xs font-medium text-[#9BA3B0] hover:text-[#F3F5F8] underline-offset-4 hover:underline whitespace-nowrap shrink-0 min-h-[36px] px-1 cursor-pointer"
            >
              {showOverlay ? 'Hide ROI guides' : 'Show ROI guides'}
            </button>
          </div>

          {/* 4:3 Live Viewport Canvas */}
          <div
            className={`relative overflow-hidden rounded-xl border ${
              isDanger ? 'border-[#DC2626] ring-2 ring-[#DC2626]/60' : 'border-[#262B34]'
            } bg-[#14171C]`}
          >
            <canvas
              ref={canvasRef}
              width={640}
              height={480}
              data-testid="vision-canvas"
              aria-label={`Live camera feed showing ${
                feedSource === 'simulate' ? activeScene.alt : feedSource === 'camera' ? 'device webcam' : `ESP32-CAM stream at ${activeHost}`
              }`}
              className="block w-full aspect-[4/3] lg:aspect-auto lg:h-[448px] object-cover bg-[#14171C]"
            />

            {/* Hidden video / img feeds for Device Camera & ESP32 MJPEG */}
            <video ref={videoRef} playsInline muted className="hidden" />
            {feedSource === 'esp32' && (
              <img
                ref={espImgRef}
                src={`http://${activeHost}:81/stream`}
                crossOrigin="anonymous"
                referrerPolicy="no-referrer"
                alt="ESP32-CAM MJPEG stream"
                className="hidden"
                onLoad={() => setEspStatus(`Stream live · ${activeHost}:81`)}
                onError={() =>
                  setEspStatus(`Unable to open http://${activeHost}:81/stream from browser`)
                }
              />
            )}

            {/* Empty / Error overlays for camera or ESP32 when no frame is available */}
            {feedSource === 'camera' && !cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#14171C]/95 p-6 text-center">
                <Camera className="h-8 w-8 text-[#9BA3B0] mb-3" aria-hidden="true" />
                <p className="text-sm font-medium text-[#F3F5F8] max-w-sm">
                  {cameraError ?? 'Requesting camera permission...'}
                </p>
                <button
                  type="button"
                  onClick={() => setFeedSource('simulate')}
                  className="mt-4 rounded-lg border border-[#373E4B] px-4 py-2 text-xs font-medium text-[#F3F5F8] hover:border-[#F5C400] hover:text-[#F5C400] transition-colors cursor-pointer"
                >
                  Use Simulate Stream
                </button>
              </div>
            )}

            {feedSource === 'esp32' && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-4">
                <div className="flex items-center gap-2 text-xs text-[#F3F5F8]">
                  <Wifi className="h-4 w-4 text-[#F5C400] shrink-0" aria-hidden="true" />
                  <span>{espStatus}</span>
                </div>
              </div>
            )}

            {/* Subtle top-left live danger banner inside viewport when < 800 mm */}
            {isDanger && (
              <div className="pointer-events-none absolute inset-x-0 top-0 bg-[#DC2626] px-4 py-2 text-sm font-bold text-white flex items-center justify-between">
                <span className="inline-flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  STOP — OBSTACLE AHEAD
                </span>
                <span className="font-mono tabular-nums">{distanceMm} mm</span>
              </div>
            )}
          </div>

          {/* Flat Single-Elevation Feed Controls below viewport */}
          <div className="rounded-xl border border-[#262B34] bg-[#14171C] p-4 space-y-4">
            {feedSource === 'simulate' && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#9BA3B0]">Simulated POV scene</span>
                  <div className="flex flex-wrap gap-1.5">
                    {SIMULATED_SCENES.map((scene) => {
                      const active = scene.id === sceneId;
                      return (
                        <button
                          key={scene.id}
                          type="button"
                          onClick={() => handleSelectScene(scene.id)}
                          aria-pressed={active}
                          className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'border-[#F5C400] bg-[#F5C400]/15 text-[#F5C400]'
                              : 'border-[#262B34] text-[#CBD5E1] hover:border-[#373E4B] hover:text-white'
                          }`}
                        >
                          {scene.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 border-t border-[#262B34] pt-4 sm:grid-cols-2 sm:gap-0 sm:divide-x sm:divide-[#262B34]">
                  {/* Tactile Path Drift Slider */}
                  <div className="space-y-2 sm:pr-6">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="drift-slider" className="font-medium text-[#CBD5E1]">
                        Simulated walk drift
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="font-mono tabular-nums text-[#9BA3B0]">
                          {driftOffset === 0
                            ? 'Center'
                            : driftOffset < 0
                            ? `Left ${Math.abs(Math.round(driftOffset * 100))}%`
                            : `Right ${Math.round(driftOffset * 100)}%`}
                        </span>
                        {activeScene.supportsPanDrift && (
                          <button
                            type="button"
                            onClick={() => setAutoWalk((v) => !v)}
                            aria-pressed={autoWalk}
                            className={`text-xs font-medium underline-offset-2 hover:underline cursor-pointer ${
                              autoWalk ? 'text-[#F5C400]' : 'text-[#9BA3B0]'
                            }`}
                          >
                            {autoWalk ? 'Stop sway' : 'Auto sway'}
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      id="drift-slider"
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={driftOffset}
                      disabled={!activeScene.supportsPanDrift}
                      onChange={(e) => {
                        setAutoWalk(false);
                        setDriftOffset(Number(e.target.value));
                      }}
                      className="tactile-slider w-full disabled:opacity-40"
                    />
                    <div className="flex justify-between text-[11px] text-[#6E7787]">
                      <span>Drift left</span>
                      <button
                        type="button"
                        onClick={() => {
                          setAutoWalk(false);
                          setDriftOffset(0);
                        }}
                        className="hover:text-[#F3F5F8] cursor-pointer"
                      >
                        Center
                      </button>
                      <span>Drift right</span>
                    </div>
                  </div>

                  {/* VL53L0X Millimeter Distance Slider */}
                  <div className="space-y-2 sm:pl-6">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="distance-slider" className="font-medium text-[#CBD5E1]">
                        VL53L0X distance
                      </label>
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-mono tabular-nums font-semibold ${
                            isDanger
                              ? 'text-[#F87171]'
                              : isCaution
                              ? 'text-[#F5C400]'
                              : 'text-[#4ADE80]'
                          }`}
                        >
                          {distanceMm} mm
                        </span>
                        <button
                          type="button"
                          onClick={handleTestObstaclePulse}
                          className="rounded border border-[#DC2626]/60 px-2 py-0.5 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#DC2626] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Test Obstacle
                        </button>
                      </div>
                    </div>
                    <input
                      id="distance-slider"
                      type="range"
                      min={200}
                      max={3000}
                      step={20}
                      value={distanceMm}
                      onChange={(e) => setDistanceMm(Number(e.target.value))}
                      className="tactile-slider w-full"
                    />
                    <div className="flex justify-between text-[11px] text-[#6E7787] tabular-nums">
                      <span>200 mm (danger)</span>
                      <span>800 mm cutoff</span>
                      <span>3000 mm</span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {feedSource === 'camera' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#9BA3B0]">
                  Using live device camera. Point at yellow tape, printed text, or walkways and start the loop.
                </p>
                <button
                  type="button"
                  onClick={handleTestObstaclePulse}
                  className="rounded-lg border border-[#DC2626]/60 px-3 py-1.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#DC2626] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                >
                  Test &lt;800mm Alert
                </button>
              </div>
            )}

            {feedSource === 'esp32' && (
              <form onSubmit={handleConnectEsp} noValidate className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <label
                      htmlFor="esp-ip-input"
                      className="block text-xs font-medium text-[#CBD5E1] mb-1.5"
                    >
                      ESP32-CAM local IP or hostname
                    </label>
                    <input
                      id="esp-ip-input"
                      type="text"
                      value={draftHost}
                      onChange={(e) => {
                        setDraftHost(e.target.value);
                        if (hostError) setHostError(null);
                      }}
                      placeholder="192.168.1.50"
                      aria-invalid={Boolean(hostError)}
                      aria-describedby={hostError ? 'esp-ip-error' : undefined}
                      className={`w-full rounded-lg border bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#F3F5F8] placeholder:text-[#5C6473] min-h-[42px] ${
                        hostError ? 'border-[#DC2626]' : 'border-[#262B34] focus:border-[#F5C400]'
                      }`}
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-[#F5C400] px-4 py-2 text-sm font-semibold text-[#0B0D10] hover:bg-[#FFD21F] transition-colors whitespace-nowrap min-h-[42px] cursor-pointer"
                  >
                    Connect
                  </button>
                </div>
                {hostError ? (
                  <p id="esp-ip-error" role="alert" className="text-xs text-[#F87171]">
                    {hostError}
                  </p>
                ) : (
                  <p className="text-xs text-[#9BA3B0] font-mono">
                    Stream: http://{activeHost}:81/stream · Distance: http://{activeHost}/distance
                  </p>
                )}
              </form>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN (5 cols): High-Contrast Assistive Readout & Large Mode Buttons */}
        <section aria-label="Assistive readout and mode controls" className="lg:col-span-5 space-y-4">
          {/* Primary Distance, Path & Spoken Guidance Panel */}
          <div
            role={isDanger ? 'alert' : 'status'}
            aria-live={isDanger ? 'assertive' : 'polite'}
            data-testid="status-readout"
            className={`rounded-xl border-2 p-4 transition-colors ${
              isDanger
                ? 'border-white bg-[#DC2626] text-white'
                : 'border-[#F5C400] bg-[#14171C] text-[#F3F5F8]'
            }`}
          >
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <div className="text-xs font-medium opacity-80">
                  {isDanger ? 'Danger alert' : isCaution ? 'Object approaching' : 'Front clearance'}
                </div>
                <div
                  data-testid="distance-value"
                  className="font-mono text-3xl sm:text-4xl font-bold tracking-tight tabular-nums leading-tight mt-0.5"
                >
                  {distanceMm} <span className="text-lg font-medium opacity-85">mm</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-medium opacity-80">Tactile path</div>
                <div
                  data-testid="tactile-guidance"
                  className={`text-base font-bold mt-1 ${
                    isDanger ? 'text-white' : 'text-[#F5C400]'
                  }`}
                >
                  {tactile.guidance}
                </div>
                <div className="text-xs font-mono tabular-nums opacity-75">
                  {tactile.coveragePercent.toFixed(1)}% yellow
                </div>
              </div>
            </div>

            <div
              className={`mt-3 border-t pt-2.5 ${
                isDanger ? 'border-white/30' : 'border-[#262B34]'
              }`}
            >
              <div className="text-xs font-medium opacity-75 mb-0.5">Spoken output</div>
              <p
                data-testid="spoken-output"
                className="text-base sm:text-lg font-semibold leading-snug text-white min-h-[2.25rem]"
              >
                {isDanger ? 'Stop, obstacle ahead' : lastSpokenText}
              </p>
            </div>
          </div>

          {visionError && (
            <div
              role="alert"
              className="rounded-lg border border-[#DC2626]/60 bg-[#3A0D10] px-4 py-3 text-xs text-[#FECACA]"
            >
              {visionError}
            </div>
          )}

          {/* Zero-Capture Loop Controls */}
          <div className="rounded-xl border border-[#262B34] bg-[#14171C] p-4 space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setLoopActive((prev) => !prev)}
                aria-pressed={loopActive}
                className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                  loopActive
                    ? 'bg-[#DC2626] text-white hover:bg-[#B91C1C]'
                    : 'bg-[#F5C400] text-[#0B0D10] hover:bg-[#FFD21F]'
                }`}
              >
                {loopActive ? (
                  <>
                    <Pause className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Pause Loop</span>
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Start Live Loop</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => analyzeCurrentFrame(true)}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#373E4B] bg-[#1B1F26] px-4 py-2.5 text-sm font-semibold text-[#F3F5F8] hover:border-[#F5C400] hover:text-[#F5C400] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <ScanEye className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{isAnalyzing ? 'Analyzing...' : 'Analyze Frame'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#9BA3B0]">
              <div className="flex items-center gap-1.5">
                <label htmlFor="interval-select" className="whitespace-nowrap">
                  Speed
                </label>
                <select
                  id="interval-select"
                  value={intervalMs}
                  onChange={(e) => setIntervalMs(Number(e.target.value))}
                  className="rounded-md border border-[#262B34] bg-[#0B0D10] px-2 py-1 font-mono text-xs text-[#F3F5F8]"
                >
                  <option value={750}>0.75s</option>
                  <option value={1000}>1.00s</option>
                  <option value={1250}>1.25s</option>
                  <option value={1500}>1.50s</option>
                  <option value={2000}>2.00s</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <label htmlFor="model-select" className="whitespace-nowrap">
                  Model
                </label>
                <select
                  id="model-select"
                  value={preferredModel}
                  onChange={(e) => setPreferredModel(e.target.value as ModelPreference)}
                  className="rounded-md border border-[#262B34] bg-[#0B0D10] px-2 py-1 font-mono text-xs text-[#F3F5F8]"
                >
                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                  <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
                  <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const nextRate = ttsRate === 1.0 ? 1.22 : ttsRate === 1.22 ? 1.45 : 1.0;
                    setTtsRate(nextRate);
                  }}
                  title="Cycle voice reading speed"
                  className="rounded-md border border-[#262B34] px-2 py-1 font-mono text-[11px] text-[#CBD5E1] hover:border-[#373E4B] tabular-nums cursor-pointer"
                >
                  {ttsRate === 1.0 ? '1.0x' : ttsRate === 1.22 ? '1.2x' : '1.4x'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = !audioEnabled;
                    setAudioEnabled(next);
                    if (!next) webAudioAssist.stopSpeech();
                  }}
                  aria-pressed={audioEnabled}
                  aria-label={audioEnabled ? 'Mute text to speech audio' : 'Unmute text to speech audio'}
                  className="inline-flex items-center gap-1 rounded-md border border-[#262B34] px-2 py-1 text-xs font-medium text-[#F3F5F8] hover:border-[#373E4B] cursor-pointer"
                >
                  {audioEnabled ? (
                    <Volume2 className="h-3.5 w-3.5 text-[#F5C400]" aria-hidden="true" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5 text-[#9BA3B0]" aria-hidden="true" />
                  )}
                  <span>{audioEnabled ? 'TTS' : 'Muted'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* 3 Large High-Contrast TalkBack-Friendly Mode Buttons */}
          <div role="group" aria-label="Vision operating modes" className="space-y-2">
            {VISION_MODES.map((mode) => {
              const selected = activeMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => handleModeSelect(mode.id)}
                  aria-pressed={selected}
                  className={`flex w-full min-h-[54px] items-center justify-between rounded-xl border-2 px-4 py-2.5 text-left transition-all cursor-pointer ${
                    selected
                      ? 'border-[#F5C400] bg-[#F5C400] text-[#0B0D10]'
                      : 'border-[#262B34] bg-[#14171C] text-[#F3F5F8] hover:border-[#F5C400]/60'
                  }`}
                >
                  <div>
                    <div className="font-display text-lg font-bold leading-tight">
                      {mode.label}
                    </div>
                    <div
                      className={`text-xs mt-0.5 ${
                        selected ? 'text-[#0B0D10]/80 font-medium' : 'text-[#9BA3B0]'
                      }`}
                    >
                      {mode.shortHint}
                    </div>
                  </div>
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      selected ? 'text-[#0B0D10]/80 font-semibold' : 'text-[#6E7787]'
                    }`}
                  >
                    {selected ? 'Active' : `Key ${mode.shortcut}`}
                  </span>
                </button>
              );
            })}
          </div>

          {/* AARIVA Always-On Voice Command & Live Speech-to-Text Controller */}
          <VoiceCommandPanel
            voiceActive={voiceActive}
            micStreamLive={micStreamLive}
            needsMicGesture={needsMicGesture}
            isAarivaAwake={isAarivaAwake}
            requireWakeWord={requireWakeWord}
            vadFallbackActive={vadFallbackActive}
            voiceStatus={voiceStatus}
            micLevel={micLevel}
            interimTranscript={interimTranscript}
            heardTranscript={heardTranscript}
            lastCommandFeedback={lastCommandFeedback}
            transcriptHistory={transcriptHistory}
            isResolvingIntent={isResolvingIntent}
            onEnableMicNow={unlockMicrophoneNow}
            onToggleVoice={() => {
              const next = !voiceActive;
              userManuallyPausedMicRef.current = !next;
              awaitingGestureRef.current = false;
              setNeedsMicGesture(false);
              setVoiceActive(next);
              if (!next) {
                setMicStreamLive(false);
                setVoiceStatus('Mic paused · Tap Resume Always-On Mic');
              } else {
                unlockMicrophoneNow();
                setVoiceStatus(
                  isAarivaAwake || !requireWakeWord
                    ? 'Always listening · AARIVA active (say any command)'
                    : 'Always listening · Say "Hey AARIVA" to activate'
                );
              }
              webAudioAssist.playConfirmChime(next ? 'ack' : 'stop');
              webAudioAssist.speak(
                next ? 'Always on microphone active' : 'Microphone paused',
                { flush: true, enabled: audioEnabled, rate: ttsRate }
              );
            }}
            onToggleEngine={() => {
              setVadFallbackActive((prev) => {
                const next = !prev;
                setVoiceStatus(
                  next
                    ? 'Always listening (Gemini Auto-STT)'
                    : 'Always listening (Browser STT)'
                );
                return next;
              });
              if (!voiceActive) {
                unlockMicrophoneNow();
              }
            }}
            onToggleAwake={() => {
              const next = !isAarivaAwake;
              isAarivaAwakeRef.current = next;
              setIsAarivaAwake(next);
              if (next) {
                if (!voiceActive || needsMicGesture) {
                  unlockMicrophoneNow();
                }
                scheduleAutoSleep();
              } else {
                clearAutoSleepTimer();
              }
              setVoiceStatus(
                next
                  ? 'AARIVA active · Say a command (auto-standby 12s)'
                  : 'Always listening · Say "Hey AARIVA"'
              );
              setLastCommandFeedback(next ? 'AARIVA activated (12s)' : 'Standby mode');
              webAudioAssist.playConfirmChime(next ? 'wake' : 'stop');
              webAudioAssist.speak(next ? 'Listening' : 'Standing by', {
                flush: true,
                enabled: audioEnabled,
                rate: ttsRate,
              });
            }}
            onToggleRequireWakeWord={() => {
              const next = !requireWakeWord;
              requireWakeWordRef.current = next;
              setRequireWakeWord(next);
              if (!next) {
                clearAutoSleepTimer();
              } else if (isAarivaAwakeRef.current) {
                scheduleAutoSleep();
              }
              setVoiceStatus(
                next
                  ? isAarivaAwake
                    ? 'AARIVA active · Say a command (auto-standby 12s)'
                    : 'Always listening · Say "Hey AARIVA"'
                  : 'Always listening · Direct command mode (no wake word needed)'
              );
            }}
            onClearTranscripts={() => {
              setTranscriptHistory([]);
              setHeardTranscript('');
              setInterimTranscript('');
              setLastCommandFeedback('');
            }}
            onSubmitPhrase={(phrase) => {
              void applyVoiceTranscript(phrase, {
                isFinal: true,
                allowAiFallback: true,
                checkEcho: false,
              });
            }}
          />
        </section>
      </div>

      {/* Speech & Alert History Log (flat clean hairline table) */}
      <section aria-label="Speech and alert history" className="mt-10 border-t border-[#262B34] pt-6">
        <div className="mb-3 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-3">
            <h2 className="font-display text-lg font-bold text-[#F3F5F8]">
              Spoken Guidance Log
            </h2>
            <span className="text-xs text-[#9BA3B0] font-mono tabular-nums">
              {logs.length} {logs.length === 1 ? 'entry' : 'entries'}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setDriftOffset(0);
                setDistanceMm(activeScene.defaultDistanceMm);
                setVisionError(null);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9BA3B0] hover:text-[#F3F5F8] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset sensors</span>
            </button>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => setLogs([])}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9BA3B0] hover:text-[#F87171] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        {logs.length === 0 ? (
          <div className="rounded-xl border border-[#262B34] bg-[#14171C] px-6 py-8 text-center text-sm text-[#9BA3B0]">
            No spoken entries yet. Press Analyze Frame or Start Live Loop above.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#262B34] bg-[#14171C]">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-[#262B34] text-xs font-medium text-[#9BA3B0]">
                  <th className="py-2.5 pl-4 pr-3 w-24">Time</th>
                  <th className="py-2.5 px-3 w-40">Source</th>
                  <th className="py-2.5 px-3">Message</th>
                  <th className="py-2.5 pl-3 pr-4 text-right w-56">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#262B34]/70">
                {logs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#1B1F26]/60">
                    <td className="py-2.5 pl-4 pr-3 font-mono text-xs text-[#9BA3B0] tabular-nums whitespace-nowrap">
                      {entry.time}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-xs font-medium whitespace-nowrap ${
                        entry.category === 'Danger Alert' || entry.category === 'Error'
                          ? 'text-[#F87171]'
                          : entry.category === 'Vision'
                          ? 'text-[#F5C400]'
                          : 'text-[#CBD5E1]'
                      }`}
                    >
                      {entry.category}
                      {entry.mode ? ` · ${entry.mode}` : ''}
                    </td>
                    <td className="py-2.5 px-3 text-[#F3F5F8]">{entry.text}</td>
                    <td className="py-2.5 pl-3 pr-4 text-right font-mono text-xs text-[#9BA3B0] tabular-nums whitespace-nowrap">
                      {entry.meta ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
