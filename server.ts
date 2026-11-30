import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_SCENE_TYPES = new Set([
  'studio',
  'landscape-sky',
  'nature-subject',
  'cluttered-subject',
]);

interface NormalizedPoint {
  x: number;
  y: number;
}

interface SemanticSceneHintPayload {
  sceneType: 'studio' | 'landscape-sky' | 'nature-subject' | 'cluttered-subject';
  subjectLabel: string;
  backgroundLabel: string;
  borderIsForeground: {
    top: boolean;
    bottom: boolean;
    left: boolean;
    right: boolean;
  };
  foregroundPolygons: NormalizedPoint[][];
  foregroundPoints: NormalizedPoint[];
  backgroundPoints: NormalizedPoint[];
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function normalizePoint(raw: unknown): NormalizedPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const rx = Number(rec.x);
  const ry = Number(rec.y);
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
  // Model returns 0..1000 coordinates; if already 0..1, preserve cleanly.
  const x = rx > 1.001 ? clamp01(rx / 1000) : clamp01(rx);
  const y = ry > 1.001 ? clamp01(ry / 1000) : clamp01(ry);
  return { x, y };
}

function sanitizeSemanticHint(raw: unknown): SemanticSceneHintPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawScene = typeof obj.sceneType === 'string' ? obj.sceneType : 'nature-subject';
  const sceneType = (
    VALID_SCENE_TYPES.has(rawScene) ? rawScene : 'nature-subject'
  ) as SemanticSceneHintPayload['sceneType'];

  const subjectLabel =
    typeof obj.subjectLabel === 'string' && obj.subjectLabel.trim()
      ? obj.subjectLabel.trim().slice(0, 64)
      : 'Subject';

  const backgroundLabel =
    typeof obj.backgroundLabel === 'string' && obj.backgroundLabel.trim()
      ? obj.backgroundLabel.trim().slice(0, 64)
      : 'Background';

  const rawBorder =
    obj.borderIsForeground && typeof obj.borderIsForeground === 'object'
      ? (obj.borderIsForeground as Record<string, unknown>)
      : {};

  const borderIsForeground = {
    top: Boolean(rawBorder.top),
    bottom: Boolean(rawBorder.bottom),
    left: Boolean(rawBorder.left),
    right: Boolean(rawBorder.right),
  };

  const foregroundPolygons: NormalizedPoint[][] = [];
  if (Array.isArray(obj.foregroundPolygons)) {
    for (const poly of obj.foregroundPolygons.slice(0, 4)) {
      if (!Array.isArray(poly)) continue;
      const pts: NormalizedPoint[] = [];
      for (const item of poly.slice(0, 48)) {
        const pt = normalizePoint(item);
        if (pt) pts.push(pt);
      }
      if (pts.length >= 3) {
        foregroundPolygons.push(pts);
      }
    }
  }

  const foregroundPoints: NormalizedPoint[] = [];
  if (Array.isArray(obj.foregroundPoints)) {
    for (const item of obj.foregroundPoints.slice(0, 24)) {
      const pt = normalizePoint(item);
      if (pt) foregroundPoints.push(pt);
    }
  }

  const backgroundPoints: NormalizedPoint[] = [];
  if (Array.isArray(obj.backgroundPoints)) {
    for (const item of obj.backgroundPoints.slice(0, 24)) {
      const pt = normalizePoint(item);
      if (pt) backgroundPoints.push(pt);
    }
  }

  return {
    sceneType,
    subjectLabel,
    backgroundLabel,
    borderIsForeground,
    foregroundPolygons: sceneType === 'landscape-sky' ? [] : foregroundPolygons,
    foregroundPoints,
    backgroundPoints,
  };
}

function getHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 500;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === 'number') return rec.status;
  if (typeof rec.statusCode === 'number') return rec.statusCode;
  if (typeof rec.code === 'number') return rec.code;
  return 500;
}

const SCENE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    sceneType: {
      type: Type.STRING,
      description:
        'One of: "studio", "landscape-sky", "nature-subject", or "cluttered-subject".',
    },
    subjectLabel: {
      type: Type.STRING,
      description: 'Short plain label of the foreground subject to keep (e.g. "Mountain & Pine Forest", "Running Shoe", "Golden Retriever").',
    },
    backgroundLabel: {
      type: Type.STRING,
      description: 'Short plain label of the background to remove (e.g. "Blue Sky & Clouds", "Overcast Misty Sky", "Forest Foliage", "Studio Backdrop").',
    },
    borderIsForeground: {
      type: Type.OBJECT,
      properties: {
        top: { type: Type.BOOLEAN },
        bottom: { type: Type.BOOLEAN },
        left: { type: Type.BOOLEAN },
        right: { type: Type.BOOLEAN },
      },
      required: ['top', 'bottom', 'left', 'right'],
    },
    foregroundPolygons: {
      type: Type.ARRAY,
      description:
        'For "nature-subject" or "cluttered-subject", 1-2 tight polygons tracing the primary foreground subject silhouette in 0..1000 image coordinates (x=0 left, x=1000 right, y=0 top, y=1000 bottom). Leave empty [] for "landscape-sky" and "studio".',
      items: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            x: { type: Type.INTEGER },
            y: { type: Type.INTEGER },
          },
          required: ['x', 'y'],
        },
      },
    },
    foregroundPoints: {
      type: Type.ARRAY,
      description: '6-10 interior sample points strictly inside the foreground subject(s), in 0..1000 coordinates.',
      items: {
        type: Type.OBJECT,
        properties: {
          x: { type: Type.INTEGER },
          y: { type: Type.INTEGER },
        },
        required: ['x', 'y'],
      },
    },
    backgroundPoints: {
      type: Type.ARRAY,
      description: '6-12 sample points strictly inside distinct background regions to remove (sky, clouds, trees, grass, walls), in 0..1000 coordinates.',
      items: {
        type: Type.OBJECT,
        properties: {
          x: { type: Type.INTEGER },
          y: { type: Type.INTEGER },
        },
        required: ['x', 'y'],
      },
    },
  },
  required: [
    'sceneType',
    'subjectLabel',
    'backgroundLabel',
    'borderIsForeground',
    'foregroundPolygons',
    'foregroundPoints',
    'backgroundPoints',
  ],
};

const SEGMENTATION_PROMPT = `Analyze this image for background removal and return structured segmentation guidance in 0..1000 coordinates (x=0 is left, x=1000 is right, y=0 is top, y=1000 is bottom).

Classification rules:
1. "studio": A subject, portrait, group of people, illustration/anime art, or product on a mostly uniform, solid, pastel, cyclorama, gradient, or subtly patterned wallpaper backdrop (even when subjects touch or are cropped along the bottom or top edges). Leave foregroundPolygons as [].
2. "landscape-sky": A landscape, cliff, mountain, meadow, forest, ocean, sunset/sunrise/golden-hour vista, or skyline photo where the sky/clouds/sunset glow/mist at the top (even if partially framed by foreground trees or branches on one side) is the background to remove, and the terrain/cliffs/trees/foliage/buildings below should be kept completely intact. Set foregroundPolygons to [], borderIsForeground.top=false, borderIsForeground.bottom=true, and place backgroundPoints across the sky/clouds and foregroundPoints on terrain/cliffs/snow peaks/trees.
3. "nature-subject": A distinct foreground subject (animal, wildlife, pet, bird, person, product, vehicle, plant, etc.) photographed in front of a complex outdoor, forest, grass, water, or bokeh nature background. Set borderIsForeground.bottom=true whenever the subject touches the bottom border. Trace a tight polygon of 18-32 vertices closely hugging the exact silhouette of the foreground subject (including ears, snout, tail, individual legs/paws, and indenting tightly into background gaps between legs so grass/foliage between legs stays outside the polygon). Place 8-12 foregroundPoints well inside different parts/tones of the subject (including ears, face/nose, sunlit fur, and shadowed paws/legs), and 10-14 backgroundPoints covering every distinct background color/region including bright bokeh spots, wildflowers, and grass directly adjacent to the subject and between its legs.
4. "cluttered-subject": A distinct foreground subject in front of a complex indoor, architectural, or textured background. Set borderIsForeground.bottom=true whenever the subject touches the bottom border. Trace tight polygon(s) and sample points just like "nature-subject".`;

async function handleSegmentScene(req: Request, res: Response): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      error: 'Semantic scene analysis requires GEMINI_API_KEY.',
      code: 'NO_API_KEY',
    });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const mimeType = typeof body?.mimeType === 'string' ? body.mimeType.trim() : '';

  if (!imageBase64 || imageBase64.length < 100 || imageBase64.length > 8_000_000) {
    res.status(400).json({ error: 'Invalid or oversized image payload.' });
    return;
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    res.status(400).json({ error: 'Unsupported mimeType. Use image/jpeg, image/png, or image/webp.' });
    return;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const maxAttempts = 3;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: imageBase64,
                },
              },
              {
                text: SEGMENTATION_PROMPT,
              },
            ],
          },
        ],
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
          responseMimeType: 'application/json',
          responseSchema: SCENE_RESPONSE_SCHEMA,
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty semantic segmentation response.' });
        return;
      }

      const parsed = JSON.parse(rawText);
      const hint = sanitizeSemanticHint(parsed);
      if (!hint) {
        res.status(502).json({ error: 'Malformed semantic segmentation payload.' });
        return;
      }

      res.json({ hint });
      return;
    } catch (err) {
      lastError = err;
      const status = getHttpStatus(err);
      const isTransient = status === 429 || status === 503 || status === 500;
      if (isTransient && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 600));
        continue;
      }
      break;
    }
  }

  const status = getHttpStatus(lastError);
  const safeStatus = status >= 400 && status < 600 ? status : 502;
  const message =
    lastError instanceof Error ? lastError.message : 'Semantic scene analysis failed.';
  res.status(safeStatus).json({ error: message });
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/segment-scene', (req: Request, res: Response) => {
    void handleSegmentScene(req, res);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MatteRoom server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
