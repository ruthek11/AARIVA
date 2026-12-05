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

const SYSTEM_INSTRUCTION =
  'You are the eyes for a blind person. Read visible text clearly, identify obstacles or hazards ahead, or describe surroundings in under 15 words. Be direct and use zero filler words.';

const MODE_PROMPTS: Record<string, { label: string; prompt: string }> = {
  navigation: {
    label: 'Navigation',
    prompt:
      'Focus strictly on immediate walking path hazards, steps, curbs, doorways, or moving obstacles ahead.',
  },
  reading: {
    label: 'Reading',
    prompt: 'Read all visible signs, labels, screens, or printed text clearly and accurately.',
  },
  surroundings: {
    label: 'Surroundings',
    prompt: 'Briefly describe the room, street, objects, or people around the user.',
  },
};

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
      try {
        const promptLines = [
          `Mode: ${modeSpec.label}. ${modeSpec.prompt}`,
          distanceMm !== null ? `Front distance sensor reading: ${distanceMm} mm.` : '',
          'Reply in under 15 words. Be direct with zero filler words.',
        ]
          .filter(Boolean)
          .join(' ');

        const response = await ai.models.generateContent({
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
            systemInstruction: SYSTEM_INSTRUCTION,
          },
        });

        const rawText = (response.text ?? '').trim();
        const text = trimToMaxWords(rawText, 15);
        const latencyMs = Date.now() - startedAt;

        res.json({
          text: text || 'No clear hazard or text detected.',
          rawText,
          modelUsed: model,
          fallbackTriggered: skippedModels.length > 0 || (preferredModel !== undefined && preferredModel !== model),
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

        if (status === 400 || status === 403) {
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
