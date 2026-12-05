import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const SYSTEM_INSTRUCTION_FAST =
  'You are the eyes for a blind person. Identify immediate obstacles, hazards, or surroundings in under 15 words. Be direct, accurate, and use zero filler words.';

const SYSTEM_INSTRUCTION_READING =
  'You are an ultra-accurate screen and sign reader for a blind person. Transcribe ALL visible text verbatim in natural top-to-bottom, left-to-right reading order (signs, titles, labels, prices, times, platform numbers, warnings, printed lines). Include numbers and units accurately. Use zero filler like "The image shows" or "I see". If truly no text is visible, say "No text visible."';

const MODE_PROMPTS: Record<
  string,
  { label: string; prompt: string; maxWords: number; maxTokens: number; system: string }
> = {
  navigation: {
    label: 'Navigation',
    prompt:
      'Focus strictly on immediate walking path hazards, steps, curbs, doorways, or moving obstacles ahead. Reply in under 15 words.',
    maxWords: 15,
    maxTokens: 48,
    system: SYSTEM_INSTRUCTION_FAST,
  },
  reading: {
    label: 'Reading',
    prompt:
      'Read EVERY visible word, sign, label, printed line, number, time, and price accurately in full top-to-bottom order. Do not skip lines or add filler.',
    maxWords: 60,
    maxTokens: 200,
    system: SYSTEM_INSTRUCTION_READING,
  },
  surroundings: {
    label: 'Surroundings',
    prompt:
      'Briefly describe the room, street, objects, or people around the user. Reply in under 15 words.',
    maxWords: 15,
    maxTokens: 52,
    system: SYSTEM_INSTRUCTION_FAST,
  },
};

const noThinkingModels = new Set<string>();

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
] as const;

type AllowedModel = (typeof ALLOWED_MODELS)[number];

// Remember models that returned HTTP 404 NOT_FOUND for 15 minutes to avoid wasting frame latency.
const unavailableModelUntil = new Map<string, number>();
const MODEL_SKIP_MS = 15 * 60 * 1000;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

let cachedAi: GoogleGenAI | null = null;
let cachedKey: string | undefined;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function getHttpStatusFromError(err: unknown): number {
  if (!err || typeof err !== 'object') return 500;
  const record = err as Record<string, unknown>;
  if (typeof record.status === 'number') return record.status;
  if (typeof record.code === 'number') return record.code;
  const message = typeof record.message === 'string' ? record.message : '';
  if (message.includes('404') || message.includes('NOT_FOUND')) return 404;
  if (message.includes('429') || message.includes('RESOURCE_EXHAUSTED')) return 429;
  if (message.includes('403') || message.includes('PERMISSION_DENIED')) return 403;
  if (message.includes('400') || message.includes('API_KEY_INVALID')) return 400;
  return 500;
}

function buildFallbackChain(preferred?: string): AllowedModel[] {
  const base: AllowedModel[] = ['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];
  if (preferred && (ALLOWED_MODELS as readonly string[]).includes(preferred)) {
    const typed = preferred as AllowedModel;
    return [typed, ...base.filter((m) => m !== typed)];
  }
  return ['gemini-3.5-flash-lite', ...base];
}

function trimToMaxWords(raw: string, maxWords = 15): string {
  const cleaned = raw.replace(/\s+/g, ' ').replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  if (words.length <= maxWords) return cleaned;
  return words.slice(0, maxWords).join(' ').replace(/[,;:\-]+$/, '');
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      visionConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      models: ALLOWED_MODELS,
    });
  });

  app.post('/api/vision/analyze', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
        code: 'API_KEY_MISSING',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid JSON payload.', code: 'INVALID_BODY' });
      return;
    }

    const modeKey = typeof body.mode === 'string' ? body.mode.toLowerCase().trim() : 'navigation';
    const modeSpec = MODE_PROMPTS[modeKey];
    if (!modeSpec) {
      res.status(400).json({
        error: 'Mode must be navigation, reading, or surroundings.',
        code: 'INVALID_MODE',
      });
      return;
    }

    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'image/jpeg';
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({
        error: 'Unsupported image MIME type. Expected image/jpeg, image/png, or image/webp.',
        code: 'INVALID_MIME',
      });
      return;
    }

    const rawImage = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const base64Data = rawImage.includes(',') ? rawImage.slice(rawImage.indexOf(',') + 1) : rawImage;
    if (!base64Data || !/^[A-Za-z0-9+/=\r\n]+$/.test(base64Data)) {
      res.status(400).json({
        error: 'A valid base64-encoded image frame is required.',
        code: 'INVALID_IMAGE',
      });
      return;
    }

    const approxBytes = Math.floor((base64Data.length * 3) / 4);
    if (approxBytes > MAX_IMAGE_BYTES) {
      res.status(413).json({
        error: 'Frame exceeds the 3 MB analysis limit. Downscale the frame before sending.',
        code: 'IMAGE_TOO_LARGE',
      });
      return;
    }

    const preferredModel =
      typeof body.preferredModel === 'string' ? body.preferredModel.trim() : undefined;
    const distanceMm =
      typeof body.distanceMm === 'number' && Number.isFinite(body.distanceMm)
        ? Math.max(0, Math.min(10000, Math.round(body.distanceMm)))
        : null;

    const chain = buildFallbackChain(preferredModel);
    const now = Date.now();
    const activeChain = chain.filter((m) => (unavailableModelUntil.get(m) ?? 0) <= now);
    const candidates = activeChain.length > 0 ? activeChain : chain;

    const startedAt = Date.now();
    const skippedModels: string[] = [];
    let lastStatus = 500;
    let lastMessage = 'Vision analysis failed.';

    for (const model of candidates) {
      const promptLines = [
        `Mode: ${modeSpec.label}. ${modeSpec.prompt}`,
        modeKey !== 'reading' && distanceMm !== null
          ? `Front distance sensor reading: ${distanceMm} mm.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');

      const runVisionCall = (withMinimalConfig: boolean) => {
        const extraConfig: Record<string, unknown> = {};
        if (!withMinimalConfig && model.startsWith('gemini-2.5-')) {
          extraConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: base64Data,
                },
              },
              {
                text: promptLines,
              },
            ],
          },
          config: {
            systemInstruction: modeSpec.system,
            temperature: 0.1,
            maxOutputTokens: modeSpec.maxTokens,
            ...extraConfig,
          },
        });
      };

      try {
        let response;
        const skipExtra = noThinkingModels.has(model);
        try {
          response = await runVisionCall(skipExtra);
        } catch (innerErr: unknown) {
          const innerMsg = innerErr instanceof Error ? innerErr.message : '';
          const isKeyErr = /api.?key|API_KEY_INVALID|PERMISSION_DENIED/i.test(innerMsg);
          if (!skipExtra && getHttpStatusFromError(innerErr) === 400 && !isKeyErr) {
            noThinkingModels.add(model);
            response = await runVisionCall(true);
          } else {
            throw innerErr;
          }
        }

        const rawText = (response.text ?? '').trim();
        const text = trimToMaxWords(rawText, modeSpec.maxWords);
        const latencyMs = Date.now() - startedAt;

        res.json({
          text: text || (modeKey === 'reading' ? 'No text visible.' : 'No clear hazard detected.'),
          rawText,
          modelUsed: model,
          fallbackTriggered:
            skippedModels.length > 0 || (preferredModel !== undefined && preferredModel !== model),
          skippedModels,
          latencyMs,
          mode: modeKey,
        });
        return;
      } catch (err: unknown) {
        const status = getHttpStatusFromError(err);
        lastStatus = status;
        lastMessage = err instanceof Error ? err.message : 'Upstream Gemini request failed.';

        if (status === 404) {
          unavailableModelUntil.set(model, Date.now() + MODEL_SKIP_MS);
          skippedModels.push(model);
          continue;
        }

        const isKeyFailure =
          status === 401 ||
          status === 403 ||
          (status === 400 && /api.?key|API_KEY_INVALID/i.test(lastMessage));

        if (isKeyFailure) {
          res.status(status).json({
            error: 'Invalid or unauthorized Gemini API key. Check your key in Settings > Secrets.',
            code: status === 403 ? 'PERMISSION_DENIED' : 'API_KEY_INVALID',
            modelAttempted: model,
          });
          return;
        }

        if (status === 429) {
          skippedModels.push(model);
          continue;
        }

        skippedModels.push(model);
      }
    }

    if (lastStatus === 429) {
      res.status(429).json({
        error:
          'Gemini rate limit reached. Wait a moment or slow the frame sampling interval in Settings.',
        code: 'RESOURCE_EXHAUSTED',
        skippedModels,
      });
      return;
    }

    res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({
      error: `All Gemini Flash-Lite models failed (${skippedModels.join(', ')}). ${lastMessage.slice(0, 180)}`,
      code: 'UPSTREAM_ERROR',
      skippedModels,
    });
  });

  const ALLOWED_AUDIO_MIMES = new Set([
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
  ]);
  const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
  const VALID_INTENTS = new Set([
    'wake_aariva',
    'sleep_aariva',
    'stop_reading',
    'start_reading',
    'read_once',
    'start_navigation',
    'navigation_mode',
    'start_surroundings',
    'surroundings_mode',
    'start_loop',
    'stop_loop',
    'mute_audio',
    'unmute_audio',
    'pause_voice',
    'resume_voice',
    'analyze_now',
    'repeat_last',
    'read_distance',
    'read_path',
    'unknown',
  ]);

  app.post('/api/voice/command', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
        code: 'API_KEY_MISSING',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid JSON body.', code: 'INVALID_BODY' });
      return;
    }

    let transcript = typeof body.transcript === 'string' ? body.transcript.trim().slice(0, 300) : '';
    const rawAudio = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const skipIntent = body.skipIntent === true;

    // Step 1: If audio clip was sent (always-on VAD or manual clip), transcribe via gemini-3.5-transcribe
    if (rawAudio) {
      const rawMime =
        typeof body.mimeType === 'string'
          ? body.mimeType.split(';')[0].trim().toLowerCase()
          : 'audio/webm';
      if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
        res.status(400).json({ error: 'Unsupported audio MIME type.', code: 'INVALID_AUDIO_MIME' });
        return;
      }
      const base64Audio = rawAudio.includes(',') ? rawAudio.slice(rawAudio.indexOf(',') + 1) : rawAudio;
      if (!base64Audio || !/^[A-Za-z0-9+/=\r\n]+$/.test(base64Audio)) {
        res.status(400).json({ error: 'Invalid base64 audio payload.', code: 'INVALID_AUDIO' });
        return;
      }
      if (Math.floor((base64Audio.length * 3) / 4) > MAX_AUDIO_BYTES) {
        res.status(413).json({ error: 'Audio clip exceeds 2 MB limit.', code: 'AUDIO_TOO_LARGE' });
        return;
      }

      const allAudioModels = [
        'gemini-3.5-transcribe',
        'gemini-3.1-flash-lite',
        'gemini-2.5-flash-lite',
      ] as const;
      const nowMs = Date.now();
      const activeAudioModels = allAudioModels.filter(
        (m) => (unavailableModelUntil.get(m) ?? 0) <= nowMs
      );
      const audioCandidates = activeAudioModels.length > 0 ? activeAudioModels : allAudioModels;

      let transcribed = '';
      for (const m of audioCandidates) {
        try {
          const tRes = await ai.models.generateContent({
            model: m,
            contents: {
              parts: [
                { inlineData: { mimeType: rawMime, data: base64Audio } },
                {
                  text:
                    'Transcribe ONLY clear, intelligible spoken English words from this audio verbatim with zero commentary or sound tags. ' +
                    'If a speaker clearly says the name pronounced ah-ree-vah, spell it AARIVA. ' +
                    'If the audio is silent, faint, mumbled, breathing, clicks, tapping, music, or background noise, return an empty string. Never guess or invent words.',
                },
              ],
            },
            config: {
              temperature: 0,
              maxOutputTokens: 64,
            },
          });
          transcribed = (tRes.text ?? '')
            .replace(
              /\[(?:silence|silent|no speech|noise|background noise|music|inaudible|breathing|cough|static|blank_audio)[^\]]*\]/gi,
              ' '
            )
            .replace(
              /\((?:silence|silent|no speech|noise|background noise|music|inaudible|breathing|cough|static|blank_audio)[^)]*\)/gi,
              ' '
            )
            .replace(/^["'`]+|["'`]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
          if (/^[^a-z0-9]+$/i.test(transcribed)) transcribed = '';
          break;
        } catch (err) {
          const st = getHttpStatusFromError(err);
          if (st === 404) {
            unavailableModelUntil.set(m, Date.now() + MODEL_SKIP_MS);
            continue;
          }
          if (st === 400 || st === 429) continue;
          res.status(st >= 400 && st < 600 ? st : 502).json({
            error: 'Voice transcription failed. Try speaking again.',
            code: 'TRANSCRIBE_ERROR',
          });
          return;
        }
      }
      transcript = transcribed;
    }

    if (!transcript || skipIntent) {
      res.json({ transcript, intent: 'unknown' });
      return;
    }

    // Step 2: Classify natural conversational speech into a single strict app command
    try {
      const cRes = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: `User said: "${transcript}"`,
        config: {
          systemInstruction:
            'Map the user utterance for the AARIVA blind-assist smart glasses app to ONE intent JSON object {"intent":"<id>"}. ' +
            'Allowed IDs: wake_aariva (calling "Hey AARIVA" alone), sleep_aariva (go to sleep / standby / that is all), ' +
            'stop_reading (stop/pause reading, stop talking, be quiet, shut up, enough, cancel, hold on), ' +
            'start_reading (start/resume continuous reading), read_once (read this sign/text now), ' +
            'start_navigation (start continuous obstacle navigation), navigation_mode (switch to navigation), ' +
            'start_surroundings (start describing surroundings), surroundings_mode (describe room/around me), ' +
            'start_loop (start/resume live loop), stop_loop (pause live loop), ' +
            'mute_audio (mute TTS sound), unmute_audio (unmute TTS sound), ' +
            'pause_voice (stop listening to mic), resume_voice (start listening to mic), ' +
            'analyze_now (scan what is ahead right now), repeat_last (repeat last sentence), ' +
            'read_distance (tell millimeter distance ahead), read_path (check yellow tactile path alignment), ' +
            'unknown (unrelated chatter). Negations like "stop reading" MUST return stop_reading.',
          responseMimeType: 'application/json',
          temperature: 0,
          maxOutputTokens: 32,
        },
      });
      const parsed = JSON.parse((cRes.text ?? '{}').trim()) as { intent?: unknown };
      const intent =
        typeof parsed.intent === 'string' && VALID_INTENTS.has(parsed.intent)
          ? parsed.intent
          : 'unknown';
      res.json({ transcript, intent });
    } catch {
      res.json({ transcript, intent: 'unknown' });
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OptiGuide server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start OptiGuide server:', err);
  process.exit(1);
});
