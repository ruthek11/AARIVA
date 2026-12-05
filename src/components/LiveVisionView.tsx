import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Mic,
  MicOff,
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
  computeBackoffDelay,
  DANGER_COOLDOWN_MS,
  DANGER_THRESHOLD_MM,
  evaluateDistanceAlert,
  parseDistanceJson,
  parseVoiceCommand,
  TACTILE_COOLDOWN_MS,
  validateEspHost,
  VISION_MODES,
  type VisionMode,
} from '../utils/assistLogic';
import { webAudioAssist } from '../utils/webAudioAssist';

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

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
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

  // Zero-capture AI Vision loop controls
  const [loopActive, setLoopActive] = useState<boolean>(false);
  const [intervalMs, setIntervalMs] = useState<number>(1750);
  const [preferredModel, setPreferredModel] = useState<ModelPreference>('gemini-3.5-flash-lite');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [lastSpokenText, setLastSpokenText] = useState<string>(
    'Press Start Live Loop or Analyze Frame to run Gemini Flash-Lite vision.'
  );
  const [lastModelMeta, setLastModelMeta] = useState<string>('Ready · On-device tactile active');
  const [visionError, setVisionError] = useState<string | null>(null);
  const [audioEnabled, setAudioEnabled] = useState<boolean>(true);

  // Hands-free Voice recognition
  const [voiceActive, setVoiceActive] = useState<boolean>(false);
  const [voiceStatus, setVoiceStatus] = useState<string>(
    'Voice standby · Say Navigation, Reading, Surroundings'
  );
  const [voiceSupported, setVoiceSupported] = useState<boolean>(true);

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
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const espImgRef = useRef<HTMLImageElement | null>(null);
  const loadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [imagesRevision, setImagesRevision] = useState<number>(0);

  const lastDangerAlertRef = useRef<number>(0);
  const lastTactileAlertRef = useRef<number>(0);
  const lastTactileGuidanceRef = useRef<string>('');
  const inFlightVisionRef = useRef<boolean>(false);
  const activeModeRef = useRef<VisionMode>(activeMode);
  const audioEnabledRef = useRef<boolean>(audioEnabled);
  const distanceMmRef = useRef<number>(distanceMm);
  const preferredModelRef = useRef<ModelPreference>(preferredModel);
  const autoObstacleTimerRef = useRef<number | null>(null);

  activeModeRef.current = activeMode;
  audioEnabledRef.current = audioEnabled;
  distanceMmRef.current = distanceMm;
  preferredModelRef.current = preferredModel;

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
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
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

    // Copy clean frame (before drawing ROI overlays) to hidden analysis canvas for Gemini upload
    if (!analysisCanvasRef.current) {
      analysisCanvasRef.current = document.createElement('canvas');
      analysisCanvasRef.current.width = 480;
      analysisCanvasRef.current.height = 360;
    }
    const cleanCtx = analysisCanvasRef.current.getContext('2d');
    if (cleanCtx && canReadPixels) {
      cleanCtx.drawImage(canvas, 0, 0, 480, 360);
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

  // Send sampled frame to server-side Gemini Flash-Lite endpoint
  const analyzeCurrentFrame = useCallback(
    async (manualTrigger = false) => {
      if (inFlightVisionRef.current) return;
      renderAndAnalyzeFrame();

      const sourceCanvas = analysisCanvasRef.current ?? canvasRef.current;
      if (!sourceCanvas) return;

      let dataUrl = '';
      try {
        dataUrl = sourceCanvas.toDataURL('image/jpeg', 0.78);
      } catch {
        setVisionError(
          'Unable to capture frame pixels from ESP32 stream (missing Access-Control-Allow-Origin header on firmware).'
        );
        return;
      }

      inFlightVisionRef.current = true;
      setIsAnalyzing(true);
      if (manualTrigger) {
        setVisionError(null);
      }

      const modeSnapshot = activeModeRef.current;
      const distSnapshot = distanceMmRef.current;

      try {
        const res = await fetch('/api/vision/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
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
          if (payload.code === 'API_KEY_MISSING' || payload.code === 'API_KEY_INVALID' || payload.code === 'PERMISSION_DENIED') {
            setLoopActive(false);
          }
          return;
        }

        const spoken = (payload.text || '').trim();
        setVisionError(null);
        if (spoken) {
          setLastSpokenText(spoken);
          const modelNote = `${payload.modelUsed ?? 'gemini-3.1-flash-lite'}${
            payload.fallbackTriggered ? ' (fallback)' : ''
          } · ${payload.latencyMs ?? 0}ms`;
          setLastModelMeta(modelNote);
          appendLog({
            category: 'Vision',
            mode: modeSnapshot,
            text: spoken,
            meta: modelNote,
          });
          if (audioEnabledRef.current && Date.now() - lastDangerAlertRef.current > 2000) {
            webAudioAssist.speak(spoken, { flush: manualTrigger, enabled: true });
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error calling vision backend.';
        setVisionError(msg);
        appendLog({ category: 'Error', text: msg });
      } finally {
        inFlightVisionRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [appendLog, renderAndAnalyzeFrame]
  );

  // Automatic 1.5s–2.0s Zero-Capture Loop
  useEffect(() => {
    if (!loopActive) return;
    analyzeCurrentFrame(false);
    const id = window.setInterval(() => {
      analyzeCurrentFrame(false);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [loopActive, intervalMs, activeMode, analyzeCurrentFrame]);

  // Apply parsed voice action cleanly (shared by Web Speech API and quick-test voice buttons)
  const applyVoiceTranscript = useCallback(
    (transcript: string) => {
      const action = parseVoiceCommand(transcript);
      if (!action) return;

      if (action.type === 'mode') {
        setActiveMode(action.mode);
        const label = VISION_MODES.find((m) => m.id === action.mode)?.label ?? action.mode;
        webAudioAssist.speak(`${label} mode`, { flush: true, enabled: audioEnabledRef.current });
        appendLog({ category: 'Voice', text: `Switched to ${label} mode`, meta: `"${transcript}"` });
      } else if (action.type === 'pause_voice') {
        setVoiceActive(false);
        setVoiceStatus('Voice paused');
        webAudioAssist.speak('Voice listening paused', { flush: true, enabled: audioEnabledRef.current });
        appendLog({ category: 'Voice', text: 'Voice listening paused', meta: `"${transcript}"` });
      } else if (action.type === 'resume_voice') {
        setVoiceActive(true);
        webAudioAssist.speak('Voice listening active', { flush: true, enabled: audioEnabledRef.current });
      } else if (action.type === 'analyze_now') {
        analyzeCurrentFrame(true);
        appendLog({ category: 'Voice', text: 'Triggered immediate frame scan', meta: `"${transcript}"` });
      } else if (action.type === 'toggle_loop') {
        setLoopActive(action.active);
        webAudioAssist.speak(action.active ? 'Live loop started' : 'Live loop paused', {
          flush: true,
          enabled: audioEnabledRef.current,
        });
      }
    },
    [analyzeCurrentFrame, appendLog]
  );

  // Hands-free Web SpeechRecognition with exponential backoff + TTS echo suppression
  useEffect(() => {
    if (!voiceActive) return;

    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

    if (!SpeechCtor) {
      setVoiceSupported(false);
      setVoiceActive(false);
      setVoiceStatus('Web Speech mic unsupported in this browser — use buttons or keys 1–3');
      return;
    }

    let disposed = false;
    let consecutiveErrors = 0;
    let restartTimer: number | null = null;
    let lastCmd = '';
    let lastCmdAt = 0;

    const recognition = new SpeechCtor();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    const scheduleRestart = (delayMs: number) => {
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      if (disposed) return;
      restartTimer = window.setTimeout(() => {
        if (disposed) return;
        if (webAudioAssist.getIsSpeaking()) {
          scheduleRestart(350);
          return;
        }
        try {
          recognition.start();
        } catch {
          consecutiveErrors += 1;
          scheduleRestart(computeBackoffDelay(consecutiveErrors));
        }
      }, delayMs);
    };

    const unsubTts = webAudioAssist.subscribeSpeaking((speaking) => {
      if (disposed) return;
      if (speaking) {
        if (restartTimer !== null) window.clearTimeout(restartTimer);
        try {
          recognition.abort();
        } catch {
          // Ignore
        }
      } else {
        scheduleRestart(320);
      }
    });

    recognition.onstart = () => {
      consecutiveErrors = 0;
      setVoiceStatus('Listening: Navigation, Reading, Surroundings, Stop listening');
    };

    recognition.onresult = (event) => {
      if (webAudioAssist.getIsSpeaking()) return;
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0]?.transcript ?? '';
      }
      const cleaned = transcript.trim().toLowerCase();
      const now = Date.now();
      if (!cleaned || (cleaned === lastCmd && now - lastCmdAt < 1200)) return;
      const action = parseVoiceCommand(cleaned);
      if (action) {
        lastCmd = cleaned;
        lastCmdAt = now;
        applyVoiceTranscript(cleaned);
      }
    };

    recognition.onerror = (event) => {
      if (disposed) return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setVoiceActive(false);
        setVoiceStatus('Microphone permission denied — use mode buttons or keys 1–3');
        return;
      }
      consecutiveErrors += 1;
      const delay = computeBackoffDelay(consecutiveErrors);
      setVoiceStatus(
        event.error === 'no-speech'
          ? 'Listening: Navigation, Reading, Surroundings'
          : `Voice retrying in ${delay}ms...`
      );
      scheduleRestart(delay);
    };

    recognition.onend = () => {
      if (!disposed) {
        scheduleRestart(350);
      }
    };

    scheduleRestart(150);

    return () => {
      disposed = true;
      unsubTts();
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      try {
        recognition.abort();
      } catch {
        // Ignore
      }
    };
  }, [voiceActive, applyVoiceTranscript]);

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

  // Cleanup obstacle test pulse timer
  useEffect(() => {
    return () => {
      if (autoObstacleTimerRef.current !== null) {
        window.clearTimeout(autoObstacleTimerRef.current);
      }
      webAudioAssist.stopSpeech();
    };
  }, []);

  const handleSelectScene = (id: string) => {
    const next = SIMULATED_SCENES.find((s) => s.id === id);
    if (!next) return;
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
            className={`rounded-xl border-2 p-5 transition-colors ${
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
                  className="font-mono text-4xl font-bold tracking-tight tabular-nums leading-tight mt-0.5"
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
              className={`mt-4 border-t pt-3.5 ${
                isDanger ? 'border-white/30' : 'border-[#262B34]'
              }`}
            >
              <div className="text-xs font-medium opacity-75 mb-1">Spoken output</div>
              <p
                data-testid="spoken-output"
                className="text-lg font-semibold leading-snug text-white min-h-[2.75rem]"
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
              <div className="flex items-center gap-2">
                <label htmlFor="interval-select" className="whitespace-nowrap">
                  Interval
                </label>
                <select
                  id="interval-select"
                  value={intervalMs}
                  onChange={(e) => setIntervalMs(Number(e.target.value))}
                  className="rounded-md border border-[#262B34] bg-[#0B0D10] px-2 py-1 font-mono text-xs text-[#F3F5F8]"
                >
                  <option value={1500}>1.50s</option>
                  <option value={1750}>1.75s</option>
                  <option value={2000}>2.00s</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="model-select" className="whitespace-nowrap">
                  Primary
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

              <button
                type="button"
                onClick={() => {
                  const next = !audioEnabled;
                  setAudioEnabled(next);
                  if (!next) webAudioAssist.stopSpeech();
                }}
                aria-pressed={audioEnabled}
                aria-label={audioEnabled ? 'Mute text to speech audio' : 'Unmute text to speech audio'}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#262B34] px-2.5 py-1 text-xs font-medium text-[#F3F5F8] hover:border-[#373E4B] cursor-pointer"
              >
                {audioEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-[#F5C400]" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 text-[#9BA3B0]" aria-hidden="true" />
                )}
                <span>{audioEnabled ? 'TTS On' : 'Muted'}</span>
              </button>
            </div>
          </div>

          {/* 3 Large High-Contrast TalkBack-Friendly Mode Buttons */}
          <div role="group" aria-label="Vision operating modes" className="space-y-2.5">
            {VISION_MODES.map((mode) => {
              const selected = activeMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => handleModeSelect(mode.id)}
                  aria-pressed={selected}
                  className={`flex w-full min-h-[64px] items-center justify-between rounded-xl border-2 px-5 py-3 text-left transition-all cursor-pointer ${
                    selected
                      ? 'border-[#F5C400] bg-[#F5C400] text-[#0B0D10]'
                      : 'border-[#262B34] bg-[#14171C] text-[#F3F5F8] hover:border-[#F5C400]/60'
                  }`}
                >
                  <div>
                    <div className="font-display text-xl font-bold leading-tight">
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

          {/* Hands-Free Voice Control Button */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={!voiceSupported}
              onClick={() => {
                const next = !voiceActive;
                setVoiceActive(next);
                if (!next) setVoiceStatus('Voice paused · Tap to resume');
                webAudioAssist.speak(
                  next ? 'Voice listening active' : 'Voice listening paused',
                  { flush: true, enabled: audioEnabled }
                );
              }}
              aria-pressed={voiceActive}
              className={`flex w-full min-h-[52px] items-center justify-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                voiceActive
                  ? 'border-[#F5C400] bg-[#1B1F26] text-[#F5C400]'
                  : 'border-[#262B34] bg-[#14171C] text-[#F3F5F8] hover:border-[#373E4B]'
              }`}
            >
              {voiceActive ? (
                <>
                  <Mic className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Pause Voice Listening</span>
                </>
              ) : (
                <>
                  <MicOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Enable Hands-Free Voice</span>
                </>
              )}
            </button>
            <p className="text-xs text-[#9BA3B0] px-1">{voiceStatus}</p>
          </div>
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
