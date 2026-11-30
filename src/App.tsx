import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { PhotoCanvas } from './components/PhotoCanvas';
import {
  AnimatedContent,
  BlurText,
  ClickSpark,
  DecryptedText,
  GradientAscii,
  MicroSlats,
  SpotlightCard,
} from './components/reactbits';
import { StudioControls, type AdvancedSidebarPhase } from './components/StudioControls';
import { TearGlowBridge } from './components/TearGlowBridge';
import { TopBar } from './components/TopBar';
import { parseInstruction } from './engine/instructionParser';
import { analyzeImageScene, computeTargetDimensions, runMathPipeline } from './engine/mathImageEngine';
import {
  CachedPhotoRecord,
  clearAllCachedPhotos,
  createThumbnailDataUrl,
  deleteCachedPhoto,
  extractImageFilesFromDataTransfer,
  isLikelyImageFile,
  loadValidCachedPhotos,
  PHOTO_CACHE_TTL_MS,
  PhotoImportSource,
  purgeExpiredCachedPhotos,
  saveCachedPhoto,
  updateCachedPhotoParams,
} from './engine/photoCache';
import { createZipBlob, dataUrlToUint8Array, ZipInputFile } from './engine/zipArchive';
import {
  BackgroundSceneMode,
  CachedPhotoItem,
  CanvasTool,
  cloneMathParams,
  DEFAULT_MATH_PARAMS,
  DetectedSceneKind,
  ExportFormat,
  ExportQueueItem,
  ExportResolution,
  extractPortableParams,
  HistoryEntry,
  KeepRegion,
  MathPipelineParams,
  SemanticSceneHint,
  StageBackdropPreview,
  StageViewMode,
  UserPreset,
  ViewportTransform,
} from './types/studio';

const USER_PRESETS_STORAGE_KEY = 'matteroom_user_presets_v1';
const ACTIVE_CACHED_PHOTO_KEY = 'matteroom_active_photo_id_v1';
const THEME_STORAGE_KEY = 'matteroom_theme_v1';
const MAX_HISTORY_STEPS = 30;

function hasSupportedDragPayload(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      if (dt.items[i].kind === 'file') return true;
    }
  }
  const types = Array.from(dt.types || []);
  return types.some((t) => {
    const lower = t.toLowerCase();
    return lower === 'files' || lower.includes('file') || lower === 'text/uri-list';
  });
}

function clipboardLikelyHasImage(
  dt: DataTransfer | null | undefined,
  isInTextField: boolean
): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      if (isLikelyImageFile(dt.files[i])) return true;
    }
  }
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file' && (!item.type || item.type.startsWith('image/'))) {
        return true;
      }
    }
  }
  if (!isInTextField) {
    const html = dt.getData?.('text/html') || '';
    if (/<img[^>]+src=/i.test(html)) return true;
    const text = (dt.getData?.('text/plain') || '').trim();
    if (text.startsWith('data:image/')) return true;
  }
  return false;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = src;
  });
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function resizeImageToBase64(
  img: HTMLImageElement,
  maxDim = 640
): { imageBase64: string; mimeType: string } | null {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return null;

  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  return {
    imageBase64: dataUrl.slice(commaIdx + 1),
    mimeType: 'image/jpeg',
  };
}

function loadStoredPresets(): UserPreset[] {
  try {
    const raw = window.localStorage.getItem(USER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is UserPreset =>
        Boolean(item && typeof item.id === 'string' && typeof item.name === 'string' && item.params)
    );
  } catch {
    return [];
  }
}

export default function App() {
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, isDarkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage quota / private mode restrictions
    }
  }, [isDarkMode]);

  const [productTitle, setProductTitle] = useState<string>('');
  const [originalUrl, setOriginalUrl] = useState<string>('');
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // Active math parameters + local Undo/Redo history stack
  const [params, setParams] = useState<MathPipelineParams>(() => cloneMathParams(DEFAULT_MATH_PARAMS));
  const [history, setHistory] = useState<HistoryEntry[]>(() => [
    {
      id: makeId(),
      label: 'Original',
      params: cloneMathParams(DEFAULT_MATH_PARAMS),
      timestamp: Date.now(),
    },
  ]);
  const [historyIndex, setHistoryIndex] = useState<number>(0);

  // Saved named user presets in localStorage
  const [userPresets, setUserPresets] = useState<UserPreset[]>(() => loadStoredPresets());

  const [renderedUrl, setRenderedUrl] = useState<string>('');
  const [selectionOverlayUrl, setSelectionOverlayUrl] = useState<string | null>(null);
  const [showSelectionOverlay, setShowSelectionOverlay] = useState<boolean>(true);
  const [viewportTransform, setViewportTransform] = useState<ViewportTransform | null>(null);
  const [renderedDims, setRenderedDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [renderedHasAlpha, setRenderedHasAlpha] = useState<boolean>(false);
  const [computeMs, setComputeMs] = useState<number>(0);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [detectedScene, setDetectedScene] = useState<DetectedSceneKind>('studio');
  const [isAnalyzingScene, setIsAnalyzingScene] = useState<boolean>(false);

  const [viewMode, setViewMode] = useState<StageViewMode>('result');
  const [stageBackdrop, setStageBackdrop] = useState<StageBackdropPreview>('checker');
  const [activeTool, setActiveTool] = useState<CanvasTool>('inspect');

  const [instructionText, setInstructionText] = useState<string>('');
  const [feedbackNotice, setFeedbackNotice] = useState<{
    tone: 'info' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [exportResolution, setExportResolution] = useState<ExportResolution>('2K');
  const [customExportWidth, setCustomExportWidth] = useState<number>(1024);
  const [customExportHeight, setCustomExportHeight] = useState<number>(1024);
  const [lockExportAspect, setLockExportAspect] = useState<boolean>(true);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png-transparent');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportQueue, setExportQueue] = useState<ExportQueueItem[]>([]);
  const [zipProgress, setZipProgress] = useState<{ current: number; total: number } | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // 24-hour cached user photos (pasted / dropped / uploaded) & global drag state
  const [cachedPhotos, setCachedPhotos] = useState<CachedPhotoItem[]>([]);
  const [activeCachedPhotoId, setActiveCachedPhotoId] = useState<string | null>(null);
  const [isGlobalFileDragging, setIsGlobalFileDragging] = useState<boolean>(false);

  const [advancedPhase, setAdvancedPhase] = useState<AdvancedSidebarPhase>('docked');
  const advancedTimerRef = useRef<number | null>(null);

  const sourceImageRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const sliderHistoryTimerRef = useRef<number | null>(null);
  const cacheSaveTimerRef = useRef<number | null>(null);
  const historyIndexRef = useRef<number>(0);
  historyIndexRef.current = historyIndex;
  const semanticHintCacheRef = useRef<Map<string, SemanticSceneHint>>(new Map());
  const activePhotoTokenRef = useRef<number>(0);
  const sceneAbortRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef<number>(0);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const cachedPhotosRef = useRef<CachedPhotoItem[]>([]);
  cachedPhotosRef.current = cachedPhotos;
  const activeCachedPhotoIdRef = useRef<string | null>(null);
  activeCachedPhotoIdRef.current = activeCachedPhotoId;
  const pasteCounterRef = useRef<number>(0);
  const photoHistoryMapRef = useRef<
    Map<string, { history: HistoryEntry[]; index: number }>
  >(new Map());
  const exportQueueRef = useRef<ExportQueueItem[]>([]);
  exportQueueRef.current = exportQueue;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 2600);
  }, []);

  // Persist user presets to localStorage whenever modified
  useEffect(() => {
    try {
      window.localStorage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(userPresets));
    } catch {
      // Ignore quota / storage access errors
    }
  }, [userPresets]);

  // Push a snapshot onto the local Undo/Redo history stack
  const pushHistorySnapshot = useCallback((nextParams: MathPipelineParams, label: string) => {
    const snap = cloneMathParams(nextParams);
    setHistory((prev) => {
      const idx = Math.min(historyIndexRef.current, prev.length - 1);
      const sliced = prev.slice(0, idx + 1);
      const entry: HistoryEntry = {
        id: makeId(),
        label,
        params: snap,
        timestamp: Date.now(),
      };
      const combined = [...sliced, entry];
      const trimmed =
        combined.length > MAX_HISTORY_STEPS
          ? combined.slice(combined.length - MAX_HISTORY_STEPS)
          : combined;
      const nextIdx = trimmed.length - 1;
      historyIndexRef.current = nextIdx;
      setHistoryIndex(nextIdx);
      return trimmed;
    });
  }, []);

  // Discrete state mutation that immediately commits an Undo step
  const commitParams = useCallback(
    (patch: Partial<MathPipelineParams>, label: string) => {
      if (sliderHistoryTimerRef.current) {
        window.clearTimeout(sliderHistoryTimerRef.current);
        sliderHistoryTimerRef.current = null;
      }
      setParams((prev) => {
        const next = cloneMathParams({ ...prev, ...patch });
        pushHistorySnapshot(next, label);
        return next;
      });
    },
    [pushHistorySnapshot]
  );

  // Continuous slider mutation that previews at 60fps and coalesces into one Undo step
  const updateParamsLive = useCallback(
    (patch: Partial<MathPipelineParams>, label = 'Adjust Slider') => {
      setParams((prev) => {
        const next = cloneMathParams({ ...prev, ...patch });
        if (sliderHistoryTimerRef.current) {
          window.clearTimeout(sliderHistoryTimerRef.current);
        }
        sliderHistoryTimerRef.current = window.setTimeout(() => {
          sliderHistoryTimerRef.current = null;
          pushHistorySnapshot(next, label);
        }, 350);
        return next;
      });
    },
    [pushHistorySnapshot]
  );

  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  const handleUndo = useCallback(() => {
    if (sliderHistoryTimerRef.current) {
      window.clearTimeout(sliderHistoryTimerRef.current);
      sliderHistoryTimerRef.current = null;
    }
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    const target = history[nextIdx];
    if (!target) return;
    historyIndexRef.current = nextIdx;
    setHistoryIndex(nextIdx);
    setParams(cloneMathParams(target.params));
    showToast(`Undo: ${target.label}`);
  }, [history, historyIndex, showToast]);

  const handleRedo = useCallback(() => {
    if (sliderHistoryTimerRef.current) {
      window.clearTimeout(sliderHistoryTimerRef.current);
      sliderHistoryTimerRef.current = null;
    }
    if (historyIndex >= history.length - 1) return;
    const nextIdx = historyIndex + 1;
    const target = history[nextIdx];
    if (!target) return;
    historyIndexRef.current = nextIdx;
    setHistoryIndex(nextIdx);
    setParams(cloneMathParams(target.params));
    showToast(`Redo: ${target.label}`);
  }, [history, historyIndex, showToast]);

  const handleJumpToHistory = useCallback(
    (index: number) => {
      if (sliderHistoryTimerRef.current) {
        window.clearTimeout(sliderHistoryTimerRef.current);
        sliderHistoryTimerRef.current = null;
      }
      if (index < 0 || index >= history.length) return;
      const target = history[index];
      if (!target) return;
      historyIndexRef.current = index;
      setHistoryIndex(index);
      setParams(cloneMathParams(target.params));
    },
    [history]
  );

  // Global Cmd/Ctrl + Z and Cmd/Ctrl + Shift + Z / Ctrl + Y keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if (e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  const clearToEmptyWorkspace = useCallback(() => {
    if (sliderHistoryTimerRef.current) {
      window.clearTimeout(sliderHistoryTimerRef.current);
      sliderHistoryTimerRef.current = null;
    }
    if (sceneAbortRef.current) {
      sceneAbortRef.current.abort();
      sceneAbortRef.current = null;
    }
    activePhotoTokenRef.current += 1;
    sourceImageRef.current = null;
    setActiveCachedPhotoId(null);
    try {
      window.localStorage.removeItem(ACTIVE_CACHED_PHOTO_KEY);
    } catch {
      // ignore storage errors
    }
    setProductTitle('');
    setOriginalUrl('');
    setRenderedUrl('');
    setSourceDims({ width: 0, height: 0 });
    setRenderedDims({ width: 0, height: 0 });
    setRenderedHasAlpha(false);
    setComputeMs(0);
    setSelectionOverlayUrl(null);
    setViewportTransform(null);
    setDetectedScene('studio');
    setIsAnalyzingScene(false);
    setIsRendering(false);
    setFeedbackNotice(null);
    setActiveTool('inspect');
    setViewMode('result');
    const freshParams = cloneMathParams(DEFAULT_MATH_PARAMS);
    setParams(freshParams);
    setHistory([
      {
        id: makeId(),
        label: 'Original',
        params: freshParams,
        timestamp: Date.now(),
      },
    ]);
    historyIndexRef.current = 0;
    setHistoryIndex(0);
  }, []);

  const initializePhoto = useCallback(
    async (
      src: string,
      title: string,
      options?: {
        cachedPhotoId?: string | null;
        initialParams?: MathPipelineParams;
        restoreHistory?: { history: HistoryEntry[]; index: number };
      }
    ) => {
      if (sliderHistoryTimerRef.current) {
        window.clearTimeout(sliderHistoryTimerRef.current);
        sliderHistoryTimerRef.current = null;
      }
      if (sceneAbortRef.current) {
        sceneAbortRef.current.abort();
        sceneAbortRef.current = null;
      }

      const nextCachedId = options?.cachedPhotoId ?? null;
      activePhotoTokenRef.current += 1;
      const loadToken = activePhotoTokenRef.current;

      setIsAnalyzingScene(false);
      setIsRendering(true);
      setFeedbackNotice(null);
      try {
        const img = await loadImageElement(src);
        if (loadToken !== activePhotoTokenRef.current) return;
        sourceImageRef.current = img;
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const localScene = analyzeImageScene(img);

        const nextParams = options?.initialParams
          ? cloneMathParams({ ...DEFAULT_MATH_PARAMS, ...options.initialParams })
          : cloneMathParams(DEFAULT_MATH_PARAMS);

        setActiveCachedPhotoId(nextCachedId);
        try {
          if (nextCachedId) {
            window.localStorage.setItem(ACTIVE_CACHED_PHOTO_KEY, nextCachedId);
          } else {
            window.localStorage.removeItem(ACTIVE_CACHED_PHOTO_KEY);
          }
        } catch {
          // ignore storage errors
        }

        setProductTitle(title);
        setOriginalUrl(src);
        setSourceDims({ width: w, height: h });
        setDetectedScene(localScene);
        setParams(nextParams);

        if (options?.restoreHistory && options.restoreHistory.history.length > 0) {
          const clampedIdx = Math.max(
            0,
            Math.min(options.restoreHistory.index, options.restoreHistory.history.length - 1)
          );
          setHistory(options.restoreHistory.history);
          historyIndexRef.current = clampedIdx;
          setHistoryIndex(clampedIdx);
        } else {
          const initialEntries: HistoryEntry[] = [
            {
              id: makeId(),
              label: 'Original',
              params: cloneMathParams(DEFAULT_MATH_PARAMS),
              timestamp: Date.now(),
            },
          ];
          const hasRestoredEdits =
            nextParams.removeBg ||
            nextParams.keepRegion !== null ||
            nextParams.smartKeepLoops.length > 0 ||
            nextParams.exposure !== 0 ||
            nextParams.contrast !== 0 ||
            nextParams.sharpen > 0 ||
            nextParams.aspectRatio !== 'original';
          if (hasRestoredEdits) {
            initialEntries.push({
              id: makeId(),
              label: 'Restored Edit',
              params: cloneMathParams(nextParams),
              timestamp: Date.now(),
            });
          }
          const idx = initialEntries.length - 1;
          setHistory(initialEntries);
          historyIndexRef.current = idx;
          setHistoryIndex(idx);
        }

        setRenderedUrl(src);
        setSelectionOverlayUrl(null);
        setViewportTransform(null);
        setRenderedDims({ width: w, height: h });
        setRenderedHasAlpha(false);
        setComputeMs(0);
        setViewMode('result');
        setActiveTool('inspect');
      } catch {
        setFeedbackNotice({
          tone: 'error',
          message: 'Could not read that image. Try another PNG, JPG, or WebP file.',
        });
      } finally {
        setIsRendering(false);
      }
    },
    []
  );

  // Restore any unexpired (<24h) cached photos on startup; otherwise stay on the clean upload dropzone
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const records = await loadValidCachedPhotos();
      if (cancelled) return;

      if (records.length === 0) {
        return;
      }

      const items: CachedPhotoItem[] = records.map((rec) => {
        const objectUrl = URL.createObjectURL(rec.blob);
        objectUrlsRef.current.set(rec.id, objectUrl);
        return {
          id: rec.id,
          title: rec.title,
          objectUrl,
          thumbDataUrl: rec.thumbDataUrl,
          width: rec.width,
          height: rec.height,
          source: rec.source,
          createdAt: rec.createdAt,
          expiresAt: rec.expiresAt,
          params: rec.params,
        };
      });

      pasteCounterRef.current = items.length;
      setCachedPhotos(items);

      let storedActiveId: string | null = null;
      try {
        storedActiveId = window.localStorage.getItem(ACTIVE_CACHED_PHOTO_KEY);
      } catch {
        storedActiveId = null;
      }

      const target =
        (storedActiveId ? items.find((it) => it.id === storedActiveId) : null) ?? items[0];

      if (target) {
        void initializePhoto(target.objectUrl, target.title, {
          cachedPhotoId: target.id,
          initialParams: target.params,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initializePhoto]);

  // Periodically expire cached photos older than 24 hours
  useEffect(() => {
    const sweep = async () => {
      const removedIds = await purgeExpiredCachedPhotos();
      if (removedIds.length === 0) return;
      const removedSet = new Set(removedIds);
      const queuedUrls = new Set(exportQueueRef.current.map((q) => q.sourceUrl));

      for (const id of removedIds) {
        const url = objectUrlsRef.current.get(id);
        if (url && !queuedUrls.has(url)) {
          URL.revokeObjectURL(url);
          objectUrlsRef.current.delete(id);
        }
        photoHistoryMapRef.current.delete(id);
      }

      const remaining = cachedPhotosRef.current.filter((item) => !removedSet.has(item.id));
      setCachedPhotos(remaining);

      if (activeCachedPhotoIdRef.current && removedSet.has(activeCachedPhotoIdRef.current)) {
        const fallback = remaining[0];
        if (fallback) {
          void initializePhoto(fallback.objectUrl, fallback.title, {
            cachedPhotoId: fallback.id,
            initialParams: fallback.params,
          });
        } else {
          clearToEmptyWorkspace();
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void sweep();
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, [initializePhoto, clearToEmptyWorkspace]);

  // Keep per-photo edit params synced to the 24h IndexedDB cache & session tray
  useEffect(() => {
    const activeId = activeCachedPhotoId;
    if (!activeId) return;

    const snap = cloneMathParams(params);
    setCachedPhotos((prev) =>
      prev.map((item) => (item.id === activeId ? { ...item, params: snap } : item))
    );

    const timer = window.setTimeout(() => {
      void updateCachedPhotoParams(activeId, snap);
    }, 280);
    cacheSaveTimerRef.current = timer;

    return () => {
      window.clearTimeout(timer);
      // If switching away from this photo before the debounce fires, persist immediately
      if (activeCachedPhotoIdRef.current !== activeId) {
        void updateCachedPhotoParams(activeId, snap);
      }
    };
  }, [params, activeCachedPhotoId]);

  // Keep per-photo Undo/Redo history in memory when switching between working photos
  useEffect(() => {
    if (!activeCachedPhotoId) return;
    photoHistoryMapRef.current.set(activeCachedPhotoId, {
      history,
      index: historyIndex,
    });
  }, [activeCachedPhotoId, history, historyIndex]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      for (const url of objectUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current.clear();
    };
  }, []);

  // Asynchronous, paint-yielding math pipeline so button presses and UI animations never stall
  useEffect(() => {
    const img = sourceImageRef.current;
    if (!img || !originalUrl) return;

    let cancelled = false;
    let timerId: number | null = null;
    setIsRendering(true);

    const raf = window.requestAnimationFrame(() => {
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        const out = runMathPipeline(img, params, {
          resolution: 'original',
          previewMaxDim: 920,
          format: 'png-transparent',
          includeSelectionOverlay: true,
        });
        if (cancelled) return;
        setRenderedUrl(out.dataUrl);
        setSelectionOverlayUrl(out.selectionOverlayUrl);
        setViewportTransform(out.transform);
        setRenderedDims({ width: out.width, height: out.height });
        setRenderedHasAlpha(out.hasAlpha);
        setComputeMs(out.computeMs);
        setIsRendering(false);
      }, 16);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [params, originalUrl]);

  // Keep exact pixel inputs synced whenever a standard size preset, aspect ratio, or source photo changes
  useEffect(() => {
    if (exportResolution === 'custom') return;
    const dims = computeTargetDimensions(
      sourceDims.width || 1024,
      sourceDims.height || 1024,
      params.aspectRatio,
      exportResolution
    );
    setCustomExportWidth(dims.width);
    setCustomExportHeight(dims.height);
  }, [sourceDims.width, sourceDims.height, params.aspectRatio, exportResolution]);

  const getCurrentTargetRatio = useCallback((): number => {
    if (params.aspectRatio === '1:1') return 1;
    if (params.aspectRatio === '3:4') return 3 / 4;
    if (params.aspectRatio === '4:3') return 4 / 3;
    if (params.aspectRatio === '16:9') return 16 / 9;
    if (params.aspectRatio === '9:16') return 9 / 16;
    return (sourceDims.width || 1) / Math.max(1, sourceDims.height || 1);
  }, [params.aspectRatio, sourceDims.width, sourceDims.height]);

  const handleCustomWidthChange = useCallback(
    (nextW: number) => {
      const clampedW = Math.max(16, Math.min(8192, Math.round(nextW)));
      setExportResolution('custom');
      setCustomExportWidth(clampedW);
      if (lockExportAspect) {
        const ratio = getCurrentTargetRatio();
        const linkedH = Math.max(16, Math.min(8192, Math.round(clampedW / Math.max(0.05, ratio))));
        setCustomExportHeight(linkedH);
      }
    },
    [lockExportAspect, getCurrentTargetRatio]
  );

  const handleCustomHeightChange = useCallback(
    (nextH: number) => {
      const clampedH = Math.max(16, Math.min(8192, Math.round(nextH)));
      setExportResolution('custom');
      setCustomExportHeight(clampedH);
      if (lockExportAspect) {
        const ratio = getCurrentTargetRatio();
        const linkedW = Math.max(16, Math.min(8192, Math.round(clampedH * ratio)));
        setCustomExportWidth(linkedW);
      }
    },
    [lockExportAspect, getCurrentTargetRatio]
  );

  const handleApplyExactPixels = useCallback((w: number, h: number) => {
    const cw = Math.max(16, Math.min(8192, Math.round(w)));
    const ch = Math.max(16, Math.min(8192, Math.round(h)));
    setExportResolution('custom');
    setCustomExportWidth(cw);
    setCustomExportHeight(ch);
  }, []);

  const requestSemanticSceneHint = useCallback(
    async (img: HTMLImageElement, sourceUrl: string) => {
      const cached = semanticHintCacheRef.current.get(sourceUrl);
      if (cached) {
        setDetectedScene(cached.sceneType);
        setParams((prev) =>
          prev.removeBg && prev.bgMode !== 'studio'
            ? cloneMathParams({ ...prev, semanticHint: cached })
            : prev
        );
        return;
      }

      const encoded = resizeImageToBase64(img, 640);
      if (!encoded) return;

      if (sceneAbortRef.current) {
        sceneAbortRef.current.abort();
      }
      const controller = new AbortController();
      sceneAbortRef.current = controller;
      const token = activePhotoTokenRef.current;

      setIsAnalyzingScene(true);
      try {
        const response = await fetch('/api/segment-scene', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(encoded),
          signal: controller.signal,
        });
        if (!response.ok) return;

        const payload = (await response.json()) as { hint?: SemanticSceneHint };
        const hint = payload?.hint;
        if (!hint || token !== activePhotoTokenRef.current) return;

        semanticHintCacheRef.current.set(sourceUrl, hint);
        setDetectedScene(hint.sceneType);

        setParams((prev) => {
          if (!prev.removeBg || prev.bgMode === 'studio' || prev.bgMode === 'sky') {
            return prev;
          }
          const next = cloneMathParams({ ...prev, semanticHint: hint });
          setHistory((hPrev) => {
            const idx = Math.min(historyIndexRef.current, hPrev.length - 1);
            if (idx < 0 || !hPrev[idx]) return hPrev;
            const copy = [...hPrev];
            copy[idx] = { ...copy[idx], params: cloneMathParams(next) };
            return copy;
          });
          return next;
        });

        setFeedbackNotice({
          tone: 'info',
          message: `Recognized ${hint.subjectLabel} — removed ${hint.backgroundLabel}.`,
        });
      } catch {
        // Silently keep the local multi-scene cutout if semantic refinement is unavailable
      } finally {
        if (token === activePhotoTokenRef.current) {
          setIsAnalyzingScene(false);
        }
      }
    },
    []
  );

  const handleRemoveBackgroundClick = useCallback(() => {
    const img = sourceImageRef.current;
    if (!img || !originalUrl) return;
    const localScene = detectedScene;

    const cachedHint = semanticHintCacheRef.current.get(originalUrl) ?? null;
    const effectiveHint =
      params.bgMode === 'studio' || params.bgMode === 'sky'
        ? null
        : cachedHint ?? params.semanticHint;

    commitParams(
      {
        removeBg: true,
        clearHoles: true,
        morphClean: true,
        backdrop: params.removeBg ? params.backdrop : 'transparent',
        semanticHint: effectiveHint,
      },
      'Remove Background'
    );
    setStageBackdrop('checker');
    setExportFormat('png-transparent');

    if (params.bgMode === 'sky' || (params.bgMode === 'auto' && localScene === 'landscape-sky')) {
      setFeedbackNotice({
        tone: 'info',
        message: 'Sky & clouds removed while keeping landscape terrain intact.',
      });
    } else if (
      params.bgMode === 'nature' ||
      (params.bgMode === 'auto' && localScene !== 'studio')
    ) {
      setFeedbackNotice({
        tone: 'info',
        message: effectiveHint
          ? `Recognized ${effectiveHint.subjectLabel} — removed ${effectiveHint.backgroundLabel}.`
          : 'Nature / complex background removed.',
      });
    } else {
      setFeedbackNotice({
        tone: 'info',
        message: 'Background removed.',
      });
    }

    if (
      !cachedHint &&
      params.bgMode !== 'studio' &&
      params.bgMode !== 'sky' &&
      (params.bgMode === 'nature' || localScene !== 'studio')
    ) {
      void requestSemanticSceneHint(img, originalUrl);
    }
  }, [
    commitParams,
    detectedScene,
    originalUrl,
    params.removeBg,
    params.backdrop,
    params.bgMode,
    params.semanticHint,
    requestSemanticSceneHint,
  ]);

  const handleChangeBgMode = useCallback(
    (mode: BackgroundSceneMode) => {
      const img = sourceImageRef.current;
      const cachedHint = semanticHintCacheRef.current.get(originalUrl) ?? null;
      const nextHint = mode === 'studio' || mode === 'sky' ? null : cachedHint;

      const labelMap: Record<BackgroundSceneMode, string> = {
        auto: 'Background Type: Auto',
        studio: 'Background Type: Studio',
        sky: 'Background Type: Sky & Horizon',
        nature: 'Background Type: Nature',
      };

      commitParams(
        {
          removeBg: true,
          bgMode: mode,
          clearHoles: true,
          morphClean: true,
          backdrop: params.removeBg ? params.backdrop : 'transparent',
          semanticHint: nextHint,
        },
        labelMap[mode]
      );
      setStageBackdrop('checker');
      if (!params.removeBg) {
        setExportFormat('png-transparent');
      }

      if (mode === 'sky') {
        setFeedbackNotice({
          tone: 'info',
          message: 'Sky & clouds removed while keeping foreground terrain intact.',
        });
      } else if (mode === 'studio') {
        setFeedbackNotice({
          tone: 'info',
          message: 'Using Studio backdrop matting.',
        });
      } else if (mode === 'nature') {
        setFeedbackNotice({
          tone: 'info',
          message: nextHint
            ? `Recognized ${nextHint.subjectLabel} — removed ${nextHint.backgroundLabel}.`
            : 'Using complex nature background removal.',
        });
        if (img && !cachedHint) {
          void requestSemanticSceneHint(img, originalUrl);
        }
      } else {
        const localScene = detectedScene;
        setFeedbackNotice({
          tone: 'info',
          message:
            localScene === 'landscape-sky'
              ? 'Auto-detected sky & landscape horizon.'
              : localScene === 'studio'
                ? 'Auto-detected studio backdrop.'
                : 'Auto-detected complex nature background.',
        });
        if (img && !cachedHint && localScene !== 'studio') {
          void requestSemanticSceneHint(img, originalUrl);
        }
      }
    },
    [
      commitParams,
      detectedScene,
      originalUrl,
      params.removeBg,
      params.backdrop,
      requestSemanticSceneHint,
    ]
  );

  const handleRestoreBackgroundClick = useCallback(() => {
    commitParams(
      {
        removeBg: false,
        shadowEnabled: false,
      },
      'Restore Background'
    );
    setFeedbackNotice(null);
  }, [commitParams]);

  const handleApplyInstruction = useCallback(
    (text: string) => {
      const parsed = parseInstruction(text, params);
      if (parsed.isReset) {
        commitParams(cloneMathParams(DEFAULT_MATH_PARAMS), 'Reset');
        setFeedbackNotice({ tone: 'info', message: 'Reset to original photo.' });
        return;
      }
      if (!parsed.matched) {
        setFeedbackNotice({
          tone: 'warning',
          message:
            parsed.unsupportedHints[0] ||
            'Try "remove background", "remove sky", "remove nature background", "pure white 1:1", or "sharpen".',
        });
        return;
      }

      const merged = { ...params, ...parsed.patch };
      const cachedHint = semanticHintCacheRef.current.get(originalUrl) ?? null;
      const patchWithHint: Partial<MathPipelineParams> = { ...parsed.patch };
      if (
        merged.removeBg &&
        merged.bgMode !== 'studio' &&
        merged.bgMode !== 'sky' &&
        cachedHint &&
        patchWithHint.semanticHint === undefined
      ) {
        patchWithHint.semanticHint = cachedHint;
      }

      commitParams(patchWithHint, parsed.opsApplied[0] || 'Instruction Edit');

      if (merged.removeBg && merged.backdrop === 'transparent') {
        setStageBackdrop('checker');
        setExportFormat('png-transparent');
      } else if (merged.removeBg && merged.backdrop !== 'transparent') {
        setExportFormat('png');
      }

      setFeedbackNotice({
        tone: parsed.unsupportedHints.length > 0 ? 'warning' : 'info',
        message:
          parsed.unsupportedHints.length > 0
            ? `Applied ${parsed.summary}. ${parsed.unsupportedHints[0]}`
            : `Applied: ${parsed.opsApplied.join(' · ')}`,
      });

      const img = sourceImageRef.current;
      if (
        img &&
        merged.removeBg &&
        merged.bgMode !== 'studio' &&
        merged.bgMode !== 'sky' &&
        !cachedHint &&
        (merged.bgMode === 'nature' || detectedScene !== 'studio')
      ) {
        void requestSemanticSceneHint(img, originalUrl);
      }
    },
    [params, commitParams, originalUrl, detectedScene, requestSemanticSceneHint]
  );

  const handleSetKeepRegion = useCallback(
    (region: KeepRegion | null) => {
      commitParams(
        {
          keepRegion: region,
          removeBg: region ? true : params.removeBg,
          backdrop: region && !params.removeBg ? 'transparent' : params.backdrop,
        },
        region ? 'Set Keep Region' : 'Clear Keep Region'
      );
      if (region) {
        setStageBackdrop('checker');
        setActiveTool('inspect');
        showToast('Keep region applied — everything outside deleted');
      }
    },
    [commitParams, params.removeBg, params.backdrop, showToast]
  );

  const handleAddSmartKeepLoop = useCallback(
    (points: Array<{ x: number; y: number }>) => {
      const nextLoops = [...params.smartKeepLoops, { id: makeId(), points }];
      commitParams({ smartKeepLoops: nextLoops }, 'Circle Item to Keep');
      setShowSelectionOverlay(true);
      setActiveTool('inspect');
      setFeedbackNotice({
        tone: 'info',
        message: 'Item detected and locked — it will always stay protected from removal.',
      });
      showToast('Detected item locked to stay');
    },
    [params.smartKeepLoops, commitParams, showToast]
  );

  const handleClearSmartKeep = useCallback(() => {
    commitParams({ smartKeepLoops: [] }, 'Clear Locked Items');
    setSelectionOverlayUrl(null);
    showToast('Cleared locked items');
  }, [commitParams, showToast]);

  const handleResetAll = useCallback(() => {
    commitParams(cloneMathParams(DEFAULT_MATH_PARAMS), 'Reset All');
    setActiveTool('inspect');
    setFeedbackNotice(null);
    setInstructionText('');
    showToast('Reset to original photo');
  }, [commitParams, showToast]);

  const handleAddPin = useCallback(
    (x: number, y: number, kind: 'bg' | 'fg') => {
      commitParams(
        {
          removeBg: true,
          pins: [...params.pins, { id: makeId(), x, y, kind }],
        },
        kind === 'bg' ? 'Remove Spot Pin' : 'Keep Spot Pin'
      );
    },
    [params.pins, commitParams]
  );

  const handleAddHealSpot = useCallback(
    (x: number, y: number) => {
      commitParams(
        {
          healSpots: [...params.healSpots, { id: makeId(), x, y, radius: 0.022 }],
        },
        'Spot Heal'
      );
    },
    [params.healSpots, commitParams]
  );

  const handleClearMarkers = useCallback(() => {
    commitParams({ pins: [], healSpots: [] }, 'Clear Pins & Spots');
  }, [commitParams]);

  // Named User Presets (localStorage)
  const handleSaveUserPreset = useCallback(
    (name: string) => {
      const preset: UserPreset = {
        id: makeId(),
        name,
        createdAt: Date.now(),
        params: extractPortableParams(params),
      };
      setUserPresets((prev) => [preset, ...prev]);
      showToast(`Saved preset "${name}"`);
    },
    [params, showToast]
  );

  const handleApplyUserPreset = useCallback(
    (preset: UserPreset) => {
      commitParams(
        {
          ...preset.params,
        },
        `Preset: ${preset.name}`
      );
      if (preset.params.removeBg && preset.params.backdrop === 'transparent') {
        setStageBackdrop('checker');
        setExportFormat('png-transparent');
      } else if (preset.params.removeBg) {
        setExportFormat('png');
      }
      setFeedbackNotice({
        tone: 'info',
        message: `Applied saved preset "${preset.name}".`,
      });
      showToast(`Applied "${preset.name}"`);
    },
    [commitParams, showToast]
  );

  const handleDeleteUserPreset = useCallback(
    (id: string) => {
      setUserPresets((prev) => prev.filter((p) => p.id !== id));
      showToast('Deleted preset');
    },
    [showToast]
  );

  const handleIngestImageFiles = useCallback(
    async (incomingFiles: File[], source: PhotoImportSource) => {
      const imageFiles = incomingFiles.filter(isLikelyImageFile);
      if (imageFiles.length === 0) {
        setFeedbackNotice({
          tone: 'error',
          message: 'Please choose PNG, JPG, WebP, or GIF image files.',
        });
        return;
      }

      const addedItems: CachedPhotoItem[] = [];
      const baseNow = Date.now();

      for (let i = 0; i < imageFiles.length; i++) {
        const file = imageFiles[i];
        const objectUrl = URL.createObjectURL(file);
        try {
          const img = await loadImageElement(objectUrl);
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          const thumbDataUrl = createThumbnailDataUrl(img, 144);
          const id = makeId();

          const rawBaseName = (file.name || '').replace(/\.[^/.]+$/, '').trim();
          const isGenericClipboardName =
            !rawBaseName ||
            /^(image|clipboard|pasted[-_\s]?image|blob|screenshot)$/i.test(rawBaseName);

          let title: string;
          if (source === 'paste' && isGenericClipboardName) {
            pasteCounterRef.current += 1;
            title = `Pasted Photo ${pasteCounterRef.current}`;
          } else {
            title = rawBaseName || `Photo ${cachedPhotosRef.current.length + addedItems.length + 1}`;
          }

          // Preserve ordering when multiple files are imported together
          const createdAt = baseNow + (imageFiles.length - i);
          const expiresAt = createdAt + PHOTO_CACHE_TTL_MS;
          const initialParams = cloneMathParams(DEFAULT_MATH_PARAMS);

          const record: CachedPhotoRecord = {
            id,
            title,
            blob: file,
            thumbDataUrl,
            width: w,
            height: h,
            source,
            createdAt,
            expiresAt,
            params: initialParams,
          };

          await saveCachedPhoto(record);
          objectUrlsRef.current.set(id, objectUrl);

          addedItems.push({
            id,
            title,
            objectUrl,
            thumbDataUrl,
            width: w,
            height: h,
            source,
            createdAt,
            expiresAt,
            params: initialParams,
          });
        } catch {
          URL.revokeObjectURL(objectUrl);
        }
      }

      if (addedItems.length === 0) {
        setFeedbackNotice({
          tone: 'error',
          message: 'Could not read that image. Try another PNG, JPG, or WebP file.',
        });
        return;
      }

      setCachedPhotos((prev) => [...addedItems, ...prev]);

      const first = addedItems[0];
      await initializePhoto(first.objectUrl, first.title, {
        cachedPhotoId: first.id,
        initialParams: first.params,
      });

      if (addedItems.length === 1) {
        const verb = source === 'paste' ? 'Pasted' : source === 'drop' ? 'Dropped' : 'Loaded';
        showToast(`${verb} ${first.title}`);
      } else {
        showToast(`Added ${addedItems.length} photos — pick any below`);
      }
    },
    [initializePhoto, showToast]
  );

  const handleSelectCachedPhoto = useCallback(
    (id: string) => {
      if (id === activeCachedPhotoIdRef.current) return;
      const target = cachedPhotosRef.current.find((item) => item.id === id);
      if (!target) return;
      const savedHistory = photoHistoryMapRef.current.get(id);
      void initializePhoto(target.objectUrl, target.title, {
        cachedPhotoId: target.id,
        initialParams: target.params,
        restoreHistory: savedHistory,
      });
    },
    [initializePhoto]
  );

  const handleRemoveCachedPhoto = useCallback(
    (id: string) => {
      void deleteCachedPhoto(id);
      photoHistoryMapRef.current.delete(id);

      const url = objectUrlsRef.current.get(id);
      const queuedUrls = new Set(exportQueueRef.current.map((q) => q.sourceUrl));
      if (url && !queuedUrls.has(url)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(id);
      }

      const nextList = cachedPhotosRef.current.filter((item) => item.id !== id);
      setCachedPhotos(nextList);

      if (activeCachedPhotoIdRef.current === id) {
        const fallback = nextList[0];
        if (fallback) {
          const savedHistory = photoHistoryMapRef.current.get(fallback.id);
          void initializePhoto(fallback.objectUrl, fallback.title, {
            cachedPhotoId: fallback.id,
            initialParams: fallback.params,
            restoreHistory: savedHistory,
          });
        } else {
          clearToEmptyWorkspace();
        }
      }
      showToast('Removed photo');
    },
    [initializePhoto, clearToEmptyWorkspace, showToast]
  );

  const handleClearCachedPhotos = useCallback(() => {
    void clearAllCachedPhotos();
    const queuedUrls = new Set(exportQueueRef.current.map((q) => q.sourceUrl));
    for (const [id, url] of objectUrlsRef.current.entries()) {
      if (!queuedUrls.has(url)) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(id);
      }
    }
    photoHistoryMapRef.current.clear();
    setCachedPhotos([]);
    clearToEmptyWorkspace();
    showToast('Cleared photos');
  }, [clearToEmptyWorkspace, showToast]);

  // Global full-window Drag & Drop (supports single or multiple images anywhere on the page)
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!hasSupportedDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsGlobalFileDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasSupportedDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      setIsGlobalFileDragging(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasSupportedDragPayload(e.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0 || e.relatedTarget === null) {
        dragDepthRef.current = 0;
        setIsGlobalFileDragging(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!hasSupportedDragPayload(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsGlobalFileDragging(false);

      void (async () => {
        const { files, hadBlockedWebUrl } = await extractImageFilesFromDataTransfer(e.dataTransfer);
        if (files.length > 0) {
          await handleIngestImageFiles(files, 'drop');
        } else if (hadBlockedWebUrl) {
          setFeedbackNotice({
            tone: 'warning',
            message:
              'That site blocked direct drag — right-click the image, pick "Copy image", and press Ctrl + V.',
          });
        } else {
          setFeedbackNotice({
            tone: 'error',
            message: 'Please drop PNG, JPG, WebP, or GIF image files.',
          });
        }
      })();
    };

    const onDragEnd = () => {
      dragDepthRef.current = 0;
      setIsGlobalFileDragging(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', onDragEnd);
    };
  }, [handleIngestImageFiles]);

  // Global Ctrl + V / Cmd + V image paste (works anywhere, supports multiple pasted images)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isInTextField =
        tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(target?.isContentEditable);

      if (!clipboardLikelyHasImage(e.clipboardData, isInTextField)) {
        return;
      }

      e.preventDefault();
      void (async () => {
        const { files, hadBlockedWebUrl } = await extractImageFilesFromDataTransfer(e.clipboardData);
        if (files.length > 0) {
          await handleIngestImageFiles(files, 'paste');
        } else if (hadBlockedWebUrl) {
          setFeedbackNotice({
            tone: 'warning',
            message:
              'That image URL blocked direct access — use "Copy image" (not "Copy image address") and press Ctrl + V.',
          });
        }
      })();
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleIngestImageFiles]);

  const handleDownloadExport = useCallback(async (): Promise<boolean> => {
    const img = sourceImageRef.current;
    if (!img) return false;
    setIsExporting(true);

    try {
      // Yield two frames so the download button icon animation immediately plays at 60fps
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.setTimeout(resolve, 110);
        });
      });

      const exportParams: MathPipelineParams =
        exportFormat === 'png-transparent'
          ? { ...params, removeBg: true, backdrop: 'transparent' }
          : exportFormat === 'jpeg' && params.backdrop === 'transparent'
            ? { ...params, backdrop: 'pure-white' }
            : params;

      const rendered = runMathPipeline(img, exportParams, {
        resolution: exportResolution,
        customWidth: exportResolution === 'custom' ? customExportWidth : undefined,
        customHeight: exportResolution === 'custom' ? customExportHeight : undefined,
        format: exportFormat,
        jpegQuality: 0.92,
        includeSelectionOverlay: false,
      });

      // Yield briefly before triggering browser save so UI animations remain responsive
      await new Promise<void>((resolve) => window.setTimeout(resolve, 20));

      const ext = exportFormat === 'jpeg' ? 'jpg' : 'png';
      const slug = productTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const ratioSlug =
        params.aspectRatio === 'original' ? 'native' : params.aspectRatio.replace(':', 'x');
      const sizeSlug =
        exportResolution === 'custom'
          ? `${rendered.width}x${rendered.height}`
          : exportResolution.toLowerCase();
      const filename = `${slug || 'product'}-${ratioSlug}-${sizeSlug}.${ext}`;

      const bytes = dataUrlToUint8Array(rendered.dataUrl);
      const mimeType = exportFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);

      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);

      showToast(`Saved ${filename} (${rendered.width}×${rendered.height})`);
      return true;
    } catch {
      setFeedbackNotice({
        tone: 'error',
        message: 'Export failed at this size. Try a smaller pixel size or Native.',
      });
      return false;
    } finally {
      setIsExporting(false);
    }
  }, [
    params,
    exportFormat,
    exportResolution,
    customExportWidth,
    customExportHeight,
    productTitle,
    showToast,
  ]);

  const makeSnapshotThumbnail = useCallback((entryParams: MathPipelineParams): string | undefined => {
    const img = sourceImageRef.current;
    if (!img) return undefined;
    try {
      const thumb = runMathPipeline(img, entryParams, {
        resolution: 'original',
        previewMaxDim: 112,
        format: 'png-transparent',
        includeSelectionOverlay: false,
      });
      return thumb.dataUrl;
    } catch {
      return undefined;
    }
  }, []);

  const handleToggleHistoryInQueue = useCallback(
    (entry: HistoryEntry) => {
      const existing = exportQueue.find(
        (item) => item.historyId === entry.id && item.sourceUrl === originalUrl
      );
      if (existing) {
        setExportQueue((prev) => prev.filter((item) => item.id !== existing.id));
        showToast(`Removed "${entry.label}" from queue`);
        return;
      }

      const itemFormat: ExportFormat =
        exportFormat === 'png-transparent' && entry.params.removeBg && entry.params.backdrop !== 'transparent'
          ? 'png'
          : exportFormat;

      const newItem: ExportQueueItem = {
        id: makeId(),
        historyId: entry.id,
        label: entry.label,
        productTitle,
        sourceUrl: originalUrl,
        params: cloneMathParams(entry.params),
        resolution: exportResolution,
        customWidth: exportResolution === 'custom' ? customExportWidth : undefined,
        customHeight: exportResolution === 'custom' ? customExportHeight : undefined,
        format: itemFormat,
        thumbnailUrl: makeSnapshotThumbnail(entry.params),
        addedAt: Date.now(),
      };
      setExportQueue((prev) => [...prev, newItem]);
      showToast(`Added "${entry.label}" to export queue`);
    },
    [
      exportQueue,
      originalUrl,
      exportFormat,
      exportResolution,
      customExportWidth,
      customExportHeight,
      productTitle,
      makeSnapshotThumbnail,
      showToast,
    ]
  );

  const handleQueueAllModifiedHistory = useCallback(() => {
    const modified = history.slice(1);
    if (modified.length === 0) return;

    const existingIds = new Set(
      exportQueue.filter((q) => q.sourceUrl === originalUrl).map((q) => q.historyId)
    );
    const toAdd: ExportQueueItem[] = [];
    for (const entry of modified) {
      if (existingIds.has(entry.id)) continue;
      const itemFormat: ExportFormat =
        exportFormat === 'png-transparent' && entry.params.removeBg && entry.params.backdrop !== 'transparent'
          ? 'png'
          : exportFormat;
      toAdd.push({
        id: makeId(),
        historyId: entry.id,
        label: entry.label,
        productTitle,
        sourceUrl: originalUrl,
        params: cloneMathParams(entry.params),
        resolution: exportResolution,
        customWidth: exportResolution === 'custom' ? customExportWidth : undefined,
        customHeight: exportResolution === 'custom' ? customExportHeight : undefined,
        format: itemFormat,
        thumbnailUrl: makeSnapshotThumbnail(entry.params),
        addedAt: Date.now(),
      });
    }

    if (toAdd.length === 0) {
      showToast('All modified snapshots are already queued');
      return;
    }

    setExportQueue((prev) => [...prev, ...toAdd]);
    showToast(`Added ${toAdd.length} snapshot${toAdd.length === 1 ? '' : 's'} to queue`);
  }, [
    history,
    exportQueue,
    originalUrl,
    exportFormat,
    exportResolution,
    customExportWidth,
    customExportHeight,
    productTitle,
    makeSnapshotThumbnail,
    showToast,
  ]);

  const handleRemoveQueueItem = useCallback((id: string) => {
    setExportQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleClearExportQueue = useCallback(() => {
    setExportQueue([]);
    showToast('Cleared export queue');
  }, [showToast]);

  const handleDownloadZipExport = useCallback(async () => {
    if (exportQueue.length === 0 || zipProgress) return;
    setZipProgress({ current: 0, total: exportQueue.length });

    try {
      const imageCache = new Map<string, HTMLImageElement>();
      if (sourceImageRef.current) {
        imageCache.set(originalUrl, sourceImageRef.current);
      }

      const zipFiles: ZipInputFile[] = [];
      const usedNames = new Set<string>();

      for (let i = 0; i < exportQueue.length; i++) {
        const item = exportQueue[i];
        setZipProgress({ current: i + 1, total: exportQueue.length });
        // Yield briefly so the UI reflects live ZIP packing progress
        await new Promise((r) => window.setTimeout(r, 15));

        let img = imageCache.get(item.sourceUrl);
        if (!img) {
          img = await loadImageElement(item.sourceUrl);
          imageCache.set(item.sourceUrl, img);
        }

        const effectiveParams: MathPipelineParams =
          item.format === 'png-transparent'
            ? { ...item.params, removeBg: true, backdrop: 'transparent' }
            : item.format === 'jpeg' && item.params.backdrop === 'transparent'
              ? { ...item.params, backdrop: 'pure-white' }
              : item.params;

        const rendered = runMathPipeline(img, effectiveParams, {
          resolution: item.resolution,
          customWidth: item.customWidth,
          customHeight: item.customHeight,
          format: item.format,
          jpegQuality: 0.92,
          includeSelectionOverlay: false,
        });

        const ext = item.format === 'jpeg' ? 'jpg' : 'png';
        const prodSlug =
          item.productTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'product';
        const stepSlug =
          item.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'edit';
        const idxPrefix = String(i + 1).padStart(2, '0');
        const resSlug =
          item.resolution === 'custom'
            ? `${rendered.width}x${rendered.height}`
            : item.resolution.toLowerCase();

        let fileName = `${idxPrefix}-${prodSlug}-${stepSlug}-${resSlug}.${ext}`;
        let dup = 2;
        while (usedNames.has(fileName)) {
          fileName = `${idxPrefix}-${prodSlug}-${stepSlug}-${resSlug}-${dup}.${ext}`;
          dup++;
        }
        usedNames.add(fileName);

        zipFiles.push({
          name: fileName,
          data: dataUrlToUint8Array(rendered.dataUrl),
        });
      }

      const zipBlob = createZipBlob(zipFiles);
      const zipUrl = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = zipUrl;
      a.download = `matteroom-export-${zipFiles.length}-snapshots.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(zipUrl), 4000);

      showToast(`Downloaded ZIP (${zipFiles.length} file${zipFiles.length === 1 ? '' : 's'})`);
    } catch {
      setFeedbackNotice({
        tone: 'error',
        message: 'Could not pack ZIP archive. Try lowering the resolution to 2K or Native.',
      });
    } finally {
      setZipProgress(null);
    }
  }, [exportQueue, originalUrl, zipProgress, showToast]);

  const hasChanges =
    params.removeBg ||
    params.keepRegion !== null ||
    params.smartKeepLoops.length > 0 ||
    params.pureWhiteSweep > 0 ||
    params.exposure !== 0 ||
    params.contrast !== 0 ||
    params.sharpen > 0 ||
    params.despeckle > 0 ||
    params.autoWhiteBalance ||
    params.aspectRatio !== 'original' ||
    params.healSpots.length > 0;

  useEffect(() => {
    return () => {
      if (advancedTimerRef.current !== null) {
        window.clearTimeout(advancedTimerRef.current);
      }
    };
  }, []);

  const handleToggleAdvanced = useCallback(() => {
    if (advancedTimerRef.current !== null) {
      window.clearTimeout(advancedTimerRef.current);
      advancedTimerRef.current = null;
    }

    setAdvancedPhase((prev) => {
      if (prev === 'docked') {
        advancedTimerRef.current = window.setTimeout(() => {
          advancedTimerRef.current = null;
          setAdvancedPhase('open');
        }, 1050);
        return 'popping';
      }
      if (prev === 'popping') {
        return 'docked';
      }
      if (prev === 'open') {
        advancedTimerRef.current = window.setTimeout(() => {
          advancedTimerRef.current = null;
          setAdvancedPhase('docked');
        }, 760);
        return 'closing';
      }
      // If currently closing, smoothly re-open while already detached
      return 'open';
    });
  }, []);

  const isSidebarDetached = advancedPhase !== 'docked';
  const hasPhoto = Boolean(originalUrl);
  const historyPositionLabel = history.length > 1 ? `${historyIndex + 1}/${history.length}` : '';

  return (
    <ClickSpark enabled={isDarkMode} sparkColor="#FFFFFF" sparkCount={8} sparkRadius={18}>
      <div className="min-h-screen bg-[#F7F7F5] dark:bg-[#050507] text-[#111214] dark:text-white flex flex-col relative overflow-x-clip transition-colors duration-200">
        {/* Hidden Multi-File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0) {
              void handleIngestImageFiles(list, 'upload');
            }
            e.target.value = '';
          }}
        />

        <TopBar
          onTriggerUpload={() => fileInputRef.current?.click()}
          isDarkMode={isDarkMode}
          onToggleDarkMode={() => setIsDarkMode((v) => !v)}
        />

        <main className="flex-1">
          {/* Clean Modern Hero Header + Immediate Interactive Workspace */}
          <section id="workspace" className="relative overflow-x-clip">
            {isDarkMode && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-[440px] z-0 overflow-hidden"
              >
                <GradientAscii opacity={0.3} cellSize={15} flowSpeed={0.62} />
                <div className="absolute inset-0 bg-gradient-to-b from-[#050507]/15 via-[#050507]/45 to-[#050507]" />
              </div>
            )}

            <div className="relative z-10 max-w-[1200px] mx-auto px-5 sm:px-8 pt-10 pb-14">
              <div className="max-w-2xl mb-8">
                <h1 className="font-display text-[clamp(2rem,3.6vw,3rem)] font-bold tracking-tight text-[#111214] dark:text-white leading-[1.08]">
                  <BlurText text="Clean product photos in one click." enabled={isDarkMode} />
                </h1>
                <p className="mt-3 text-base text-[#525866] dark:text-zinc-400 leading-relaxed">
                  Remove studio backdrops, skies, clouds, or complex nature backgrounds, lock circled items, and export crisp transparent PNGs.
                </p>
              </div>

              {/* Studio Workspace — docked seamlessly by default; sidebar tears away with a stretched white glow that snaps and morphs into both UI elements */}
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_376px] items-start relative">
                {/* Stretched white liquid-light bridge tearing & snapping between Editor and Sidebar */}
                <TearGlowBridge phase={advancedPhase} isDarkMode={isDarkMode} />

                <div
                  className={`relative min-w-0 lg:sticky lg:top-20 overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0B0E]/95 border transition-[border-radius,box-shadow,border-color] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    isSidebarDetached
                      ? 'rounded-2xl border-white dark:border-white/55 shadow-[0_8px_30px_-8px_rgba(15,23,42,0.12),0_0_0_1px_rgba(255,255,255,0.95)] dark:shadow-[0_22px_56px_rgba(0,0,0,0.68),0_0_22px_-6px_rgba(255,255,255,0.16)]'
                      : 'rounded-t-2xl lg:rounded-l-2xl lg:rounded-tr-none border-[#E5E7EB] dark:border-white/12 border-b-0 lg:border-b lg:border-r-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.65)]'
                  }`}
                >
                  {/* Receiving white glow morph on Photo Editor right seam & perimeter after the tear snaps */}
                  <AnimatePresence>
                    {advancedPhase === 'popping' && (
                      <>
                        {/* Impact white glow landing on the right edge as the stretched light breaks */}
                        <motion.div
                          key="editor-tear-right-morph"
                          aria-hidden="true"
                          initial={{ opacity: 0, scaleY: 0.35 }}
                          animate={{ opacity: [0, 1, 0.65, 0], scaleY: [0.35, 1, 1, 1] }}
                          exit={{ opacity: 0 }}
                          transition={{
                            duration: 0.56,
                            delay: 0.52,
                            times: [0, 0.25, 0.65, 1],
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          className="pointer-events-none absolute inset-y-0 right-0 w-10 z-30"
                          style={{
                            background: isDarkMode
                              ? 'linear-gradient(270deg, rgba(255,255,255,0.48) 0%, rgba(255,255,255,0.14) 45%, transparent 100%)'
                              : 'linear-gradient(270deg, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.45) 45%, transparent 100%)',
                          }}
                        />
                        {/* White border light wave sweeping leftward across the Photo Editor card */}
                        <motion.div
                          key="editor-tear-sheen"
                          aria-hidden="true"
                          initial={{ x: '120%', opacity: 0 }}
                          animate={{ x: '-140%', opacity: [0, 0.85, 0] }}
                          exit={{ opacity: 0 }}
                          transition={{
                            duration: 0.62,
                            delay: 0.55,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          className="pointer-events-none absolute inset-y-0 right-0 w-1/2 z-30 skew-x-12"
                          style={{
                            background: isDarkMode
                              ? 'linear-gradient(270deg, transparent 0%, rgba(255,255,255,0.16) 50%, transparent 100%)'
                              : 'linear-gradient(270deg, transparent 0%, rgba(255,255,255,0.72) 50%, transparent 100%)',
                          }}
                        />
                      </>
                    )}
                  </AnimatePresence>

                  {/* Crisp white orbiting top/bottom perimeter hairline once morphed into the Editor */}
                  <AnimatePresence>
                    {isSidebarDetached && (
                      <motion.div
                        key="editor-morphed-white-rim"
                        aria-hidden="true"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.55, delay: advancedPhase === 'popping' ? 0.56 : 0 }}
                        className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-white/80 dark:ring-white/35 z-30"
                      />
                    )}
                  </AnimatePresence>

                  <PhotoCanvas
                    isDarkMode={isDarkMode}
                    originalUrl={originalUrl}
                    resultUrl={renderedUrl}
                    selectionOverlayUrl={selectionOverlayUrl}
                    showSelectionOverlay={showSelectionOverlay}
                    onToggleSelectionOverlay={() => setShowSelectionOverlay((v) => !v)}
                    hasSmartSelection={params.smartKeepLoops.length > 0}
                    resultWidth={renderedDims.width}
                    resultHeight={renderedDims.height}
                    hasAlpha={renderedHasAlpha}
                    computeMs={computeMs}
                    productTitle={productTitle}
                    hasChanges={hasChanges}
                    canUndo={canUndo}
                    canRedo={canRedo}
                    historyPositionLabel={historyPositionLabel}
                    onUndo={handleUndo}
                    onRedo={handleRedo}
                    viewMode={viewMode}
                    onViewModeChange={setViewMode}
                    stageBackdrop={stageBackdrop}
                    onStageBackdropChange={setStageBackdrop}
                    activeTool={activeTool}
                    onActiveToolChange={setActiveTool}
                    keepRegion={params.keepRegion}
                    onSetKeepRegion={handleSetKeepRegion}
                    onAddSmartKeepLoop={handleAddSmartKeepLoop}
                    pins={params.pins}
                    healSpots={params.healSpots}
                    onAddPin={handleAddPin}
                    onAddHealSpot={handleAddHealSpot}
                    transform={viewportTransform}
                    onResetAll={handleResetAll}
                    isRendering={isRendering}
                    cachedPhotos={cachedPhotos}
                    activeCachedPhotoId={activeCachedPhotoId}
                    onSelectCachedPhoto={handleSelectCachedPhoto}
                    onRemoveCachedPhoto={handleRemoveCachedPhoto}
                    onClearCachedPhotos={handleClearCachedPhotos}
                    onTriggerUpload={() => fileInputRef.current?.click()}
                  />
                </div>

                <StudioControls
                  isDarkMode={isDarkMode}
                  hasPhoto={hasPhoto}
                  onTriggerUpload={() => fileInputRef.current?.click()}
                  advancedPhase={advancedPhase}
                  onToggleAdvanced={handleToggleAdvanced}
                  params={params}
                  detectedScene={detectedScene}
                  isAnalyzingScene={isAnalyzingScene}
                  onChangeBgMode={handleChangeBgMode}
                  onUpdateParamsLive={updateParamsLive}
                  onCommitParams={commitParams}
                  onRemoveBackgroundClick={handleRemoveBackgroundClick}
                  onRestoreBackgroundClick={handleRestoreBackgroundClick}
                  instructionText={instructionText}
                  onInstructionTextChange={setInstructionText}
                  onApplyInstruction={handleApplyInstruction}
                  feedbackNotice={feedbackNotice}
                  activeTool={activeTool}
                  onActiveToolChange={setActiveTool}
                  onClearKeepRegion={() => handleSetKeepRegion(null)}
                  onClearSmartKeep={handleClearSmartKeep}
                  onClearMarkers={handleClearMarkers}
                  userPresets={userPresets}
                  onSaveUserPreset={handleSaveUserPreset}
                  onApplyUserPreset={handleApplyUserPreset}
                  onDeleteUserPreset={handleDeleteUserPreset}
                  sourceWidth={sourceDims.width}
                  sourceHeight={sourceDims.height}
                  exportResolution={exportResolution}
                  onExportResolutionChange={setExportResolution}
                  customExportWidth={customExportWidth}
                  customExportHeight={customExportHeight}
                  lockExportAspect={lockExportAspect}
                  onCustomWidthChange={handleCustomWidthChange}
                  onCustomHeightChange={handleCustomHeightChange}
                  onToggleLockExportAspect={() => setLockExportAspect((v) => !v)}
                  onApplyExactPixels={handleApplyExactPixels}
                  exportFormat={exportFormat}
                  onExportFormatChange={setExportFormat}
                  onDownloadExport={handleDownloadExport}
                  isExporting={isExporting}
                  history={history}
                  historyIndex={historyIndex}
                  currentSourceUrl={originalUrl}
                  onJumpToHistory={handleJumpToHistory}
                  exportQueue={exportQueue}
                  onToggleHistoryInQueue={handleToggleHistoryInQueue}
                  onQueueAllModifiedHistory={handleQueueAllModifiedHistory}
                  onRemoveQueueItem={handleRemoveQueueItem}
                  onClearExportQueue={handleClearExportQueue}
                  onDownloadZipExport={handleDownloadZipExport}
                  zipProgress={zipProgress}
                />
              </div>
            </div>
          </section>
        </main>

        {/* Unified Tutorial + Footer Band sharing ONE single React Bits MicroSlats animation */}
        <div className="relative overflow-hidden border-t border-[#E5E7EB] dark:border-white/12 bg-[#FFFFFF] dark:bg-[#050507] transition-colors duration-200">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
            <MicroSlats
              tone={isDarkMode ? 'dark' : 'light'}
              opacity={isDarkMode ? 0.56 : 0.48}
              slatPitch={11}
              slatGap={2}
              waveSpeed={0.82}
              interactive
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#FFFFFF]/70 via-[#FFFFFF]/25 to-[#FFFFFF]/65 dark:from-[#050507]/75 dark:via-[#050507]/25 dark:to-[#050507]/72" />
          </div>

          <section id="how-it-works" className="relative z-10">
            <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-14">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 md:gap-8">
                {[
                  {
                    num: '01.',
                    title: 'Upload, drop, or paste a photo',
                    body: 'Drop any PNG, JPEG, or WebP photo onto the canvas or press Ctrl + V. Every pixel stays inside your browser with zero upload wait.',
                  },
                  {
                    num: '02.',
                    title: 'Remove, crop, or circle to lock',
                    body: 'Use one-click background removal, drag a Keep Region to strip everything outside, or circle an item to detect and lock its exact silhouette.',
                  },
                  {
                    num: '03.',
                    title: 'Save presets and export in 1K–4K',
                    body: 'Store your go-to cleanup workflows as named presets in local storage, undo or redo anytime, and download crisp transparent PNGs or JPEGs.',
                  },
                ].map((step, idx) => (
                  <AnimatedContent key={step.num} enabled={isDarkMode} delay={idx * 0.08} distance={16}>
                    <SpotlightCard
                      enabled={isDarkMode}
                      spotlightColor="rgba(255, 255, 255, 0.08)"
                      className="space-y-2 rounded-2xl bg-[#FFFFFF]/82 dark:bg-[#0B0B0E]/86 backdrop-blur-[3px] border border-[#E5E7EB]/85 dark:border-white/12 p-6 h-full transition-colors"
                    >
                      <h3 className="font-display text-base font-semibold text-[#111214] dark:text-white flex items-baseline gap-1.5">
                        <span className="font-mono text-[#646A73] dark:text-zinc-400">
                          <DecryptedText text={step.num} enabled={isDarkMode} />
                        </span>
                        <span>{step.title}</span>
                      </h3>
                      <p className="text-sm text-[#525866] dark:text-zinc-400 leading-relaxed">
                        {step.body}
                      </p>
                    </SpotlightCard>
                  </AnimatedContent>
                ))}
              </div>
            </div>
          </section>

          <footer className="relative z-10 border-t border-[#E5E7EB]/80 dark:border-white/10">
            <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-8 flex items-center justify-end gap-4 text-xs text-[#525866] dark:text-zinc-300">
              <div className="flex items-center gap-5 px-3 py-1.5 rounded-lg bg-[#FFFFFF]/80 dark:bg-[#050507]/75 backdrop-blur-[3px] border border-[#E5E7EB]/80 dark:border-white/10">
                <a
                  href="#workspace"
                  className="hover:text-[#111214] dark:hover:text-white transition-colors"
                >
                  Workspace
                </a>
                <a
                  href="#how-it-works"
                  className="hover:text-[#111214] dark:hover:text-white transition-colors"
                >
                  How It Works
                </a>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-sky-400 dark:hover:text-sky-300 transition-colors cursor-pointer"
                >
                  Upload Photo
                </button>
              </div>
            </div>
          </footer>
        </div>

        {/* Global Full-Window Drag & Drop Overlay */}
        <AnimatePresence>
          {isGlobalFileDragging && (
            <motion.div
              key="global-drag-overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              aria-live="polite"
              className="fixed inset-0 z-50 bg-[#111214]/40 dark:bg-black/75 backdrop-blur-[3px] flex items-center justify-center p-6 pointer-events-none"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.94, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 4 }}
                transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                className="w-full max-w-md rounded-2xl border-2 border-dashed border-[#2563EB] dark:border-white/55 bg-[#FFFFFF] dark:bg-[#0B0B0E] shadow-xl px-8 py-10 flex flex-col items-center text-center gap-2.5"
              >
                <Upload className="w-8 h-8 text-[#2563EB] dark:text-sky-400" aria-hidden="true" />
                <p className="font-display text-lg font-semibold text-[#111214] dark:text-white">
                  Drop photos anywhere to add
                </p>
                <p className="text-xs text-[#646A73] dark:text-zinc-400">
                  Drop one or multiple PNG, JPG, or WebP images
                </p>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quiet Toast */}
        <AnimatePresence>
          {toastMessage && (
            <motion.div
              key="studio-toast"
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              role="status"
              aria-live="polite"
              className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-[#111214] dark:bg-white text-xs font-medium text-[#FFFFFF] dark:text-[#09090B] shadow-lg"
            >
              {toastMessage}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </ClickSpark>
  );
}
