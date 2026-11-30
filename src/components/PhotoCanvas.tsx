import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Columns2,
  Eye,
  EyeOff,
  Plus,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { DecryptedText, GlareHover } from './reactbits';
import {
  CachedPhotoItem,
  CanvasTool,
  HealSpot,
  KeepRegion,
  MathPipelineParams,
  PinSeed,
  StageBackdropPreview,
  StageViewMode,
  ViewportTransform,
} from '../types/studio';

interface PhotoCanvasProps {
  isDarkMode: boolean;
  originalUrl: string;
  resultUrl: string;
  selectionOverlayUrl: string | null;
  showSelectionOverlay: boolean;
  onToggleSelectionOverlay: () => void;
  hasSmartSelection: boolean;
  resultWidth: number;
  resultHeight: number;
  hasAlpha: boolean;
  computeMs: number;
  productTitle: string;
  hasChanges: boolean;
  canUndo: boolean;
  canRedo: boolean;
  historyPositionLabel: string;
  onUndo: () => void;
  onRedo: () => void;
  viewMode: StageViewMode;
  onViewModeChange: (mode: StageViewMode) => void;
  stageBackdrop: StageBackdropPreview;
  onStageBackdropChange: (bg: StageBackdropPreview) => void;
  activeTool: CanvasTool;
  onActiveToolChange: (tool: CanvasTool) => void;
  keepRegion: KeepRegion | null;
  onSetKeepRegion: (region: KeepRegion | null) => void;
  onAddSmartKeepLoop: (points: Array<{ x: number; y: number }>) => void;
  pins: PinSeed[];
  healSpots: HealSpot[];
  onAddPin: (x: number, y: number, kind: 'bg' | 'fg') => void;
  onAddHealSpot: (x: number, y: number) => void;
  transform: ViewportTransform | null;
  onResetAll: () => void;
  isRendering: boolean;
  cachedPhotos: CachedPhotoItem[];
  activeCachedPhotoId: string | null;
  onSelectCachedPhoto: (id: string) => void;
  onRemoveCachedPhoto: (id: string) => void;
  onClearCachedPhotos: () => void;
  onTriggerUpload: () => void;
}

function hasPhotoEdits(p: MathPipelineParams): boolean {
  return (
    p.removeBg ||
    p.keepRegion !== null ||
    p.smartKeepLoops.length > 0 ||
    p.pureWhiteSweep > 0 ||
    p.exposure !== 0 ||
    p.contrast !== 0 ||
    p.sharpen > 0 ||
    p.despeckle > 0 ||
    p.autoWhiteBalance ||
    p.aspectRatio !== 'original' ||
    p.healSpots.length > 0
  );
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mapViewportToSource(
  ox: number,
  oy: number,
  t: ViewportTransform | null,
  isOriginalView: boolean
): { x: number; y: number } {
  if (!t || isOriginalView || t.drawW <= 0 || t.drawH <= 0 || t.subW <= 0 || t.subH <= 0) {
    return { x: clamp01(ox), y: clamp01(oy) };
  }
  const outPx = ox * t.outW;
  const outPy = oy * t.outH;
  const px = t.cropX + ((outPx - t.drawX) / t.drawW) * t.cropW;
  const py = t.cropY + ((outPy - t.drawY) / t.drawH) * t.cropH;
  return {
    x: clamp01(px / t.subW),
    y: clamp01(py / t.subH),
  };
}

function mapSourceToViewport(
  sx: number,
  sy: number,
  t: ViewportTransform | null,
  isOriginalView: boolean
): { x: number; y: number } {
  if (!t || isOriginalView || t.cropW <= 0 || t.cropH <= 0 || t.outW <= 0 || t.outH <= 0) {
    return { x: clamp01(sx), y: clamp01(sy) };
  }
  const px = sx * t.subW;
  const py = sy * t.subH;
  const outPx = t.drawX + ((px - t.cropX) / t.cropW) * t.drawW;
  const outPy = t.drawY + ((py - t.cropY) / t.cropH) * t.drawH;
  return {
    x: clamp01(outPx / t.outW),
    y: clamp01(outPy / t.outH),
  };
}

export const PhotoCanvas: React.FC<PhotoCanvasProps> = ({
  isDarkMode,
  originalUrl,
  resultUrl,
  selectionOverlayUrl,
  showSelectionOverlay,
  onToggleSelectionOverlay,
  hasSmartSelection,
  resultWidth,
  resultHeight,
  hasAlpha,
  computeMs,
  productTitle,
  hasChanges,
  canUndo,
  canRedo,
  historyPositionLabel,
  onUndo,
  onRedo,
  viewMode,
  onViewModeChange,
  stageBackdrop,
  onStageBackdropChange,
  activeTool,
  onActiveToolChange,
  keepRegion,
  onSetKeepRegion,
  onAddSmartKeepLoop,
  pins,
  healSpots,
  onAddPin,
  onAddHealSpot,
  transform,
  onResetAll,
  isRendering,
  cachedPhotos,
  activeCachedPhotoId,
  onSelectCachedPhoto,
  onRemoveCachedPhoto,
  onClearCachedPhotos,
  onTriggerUpload,
}) => {
  const [splitPct, setSplitPct] = useState<number>(50);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [peekingOriginal, setPeekingOriginal] = useState(false);
  const [imageError, setImageError] = useState(false);

  // Live drawing states (in viewport normalized 0..1 coordinates)
  const [draftBox, setDraftBox] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    pane: 'edited' | 'original';
  } | null>(null);
  const [draftLasso, setDraftLasso] = useState<{
    pane: 'edited' | 'original';
    points: Array<{ x: number; y: number }>;
  } | null>(null);

  const frameRef = useRef<HTMLDivElement | null>(null);
  const origFrameRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setImageError(false);
  }, [originalUrl, resultUrl]);

  useEffect(() => {
    setDraftBox(null);
    setDraftLasso(null);
  }, [activeTool, originalUrl, viewMode]);

  // Hold Space outside text inputs to quickly peek at the original photo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setPeekingOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setPeekingOriginal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(2, Math.min(98, pct)));
  }, []);

  useEffect(() => {
    if (!isDraggingSplit) return;
    const onPointerMove = (e: PointerEvent) => updateSplitFromClientX(e.clientX);
    const onPointerUp = () => setIsDraggingSplit(false);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [isDraggingSplit, updateSplitFromClientX]);

  const hasPhoto = Boolean(originalUrl);
  const effectiveView: StageViewMode =
    peekingOriginal && viewMode !== 'side-by-side' ? 'original' : viewMode;
  const isOriginalView = effectiveView === 'original';

  const getPointerNormForEl = (
    e: React.PointerEvent<HTMLDivElement>,
    el: HTMLDivElement | null
  ) => {
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  const handlePanePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    pane: 'edited' | 'original'
  ) => {
    if (!hasPhoto || activeTool === 'inspect' || isDraggingSplit || e.button !== 0) return;
    const targetEl = pane === 'original' ? origFrameRef.current : frameRef.current;
    const pt = getPointerNormForEl(e, targetEl);
    if (!pt) return;

    const treatAsOriginal = pane === 'original' || isOriginalView;

    if (activeTool === 'keep-region') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraftBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, pane });
      return;
    }

    if (activeTool === 'smart-keep') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraftLasso({ pane, points: [pt] });
      return;
    }

    // Single-click tools (Remove Spot, Keep Area, Spot Heal)
    const srcPt = mapViewportToSource(pt.x, pt.y, transform, treatAsOriginal);
    if (activeTool === 'pin-bg') onAddPin(srcPt.x, srcPt.y, 'bg');
    else if (activeTool === 'pin-fg') onAddPin(srcPt.x, srcPt.y, 'fg');
    else if (activeTool === 'spot-heal') onAddHealSpot(srcPt.x, srcPt.y);
  };

  const handlePanePointerMove = (
    e: React.PointerEvent<HTMLDivElement>,
    pane: 'edited' | 'original'
  ) => {
    const targetEl = pane === 'original' ? origFrameRef.current : frameRef.current;
    if (activeTool === 'keep-region' && draftBox && draftBox.pane === pane) {
      const pt = getPointerNormForEl(e, targetEl);
      if (!pt) return;
      setDraftBox((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null));
      return;
    }
    if (activeTool === 'smart-keep' && draftLasso && draftLasso.pane === pane) {
      const pt = getPointerNormForEl(e, targetEl);
      if (!pt) return;
      setDraftLasso((prev) => {
        if (!prev) return null;
        const last = prev.points[prev.points.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.008) {
          return prev;
        }
        return { ...prev, points: [...prev.points, pt] };
      });
    }
  };

  const handlePanePointerUp = (
    e: React.PointerEvent<HTMLDivElement>,
    pane: 'edited' | 'original'
  ) => {
    const treatAsOriginal = pane === 'original' || isOriginalView;

    if (activeTool === 'keep-region' && draftBox && draftBox.pane === pane) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const vx0 = Math.min(draftBox.x0, draftBox.x1);
      const vy0 = Math.min(draftBox.y0, draftBox.y1);
      const vx1 = Math.max(draftBox.x0, draftBox.x1);
      const vy1 = Math.max(draftBox.y0, draftBox.y1);
      setDraftBox(null);

      if (vx1 - vx0 > 0.03 && vy1 - vy0 > 0.03) {
        const tl = mapViewportToSource(vx0, vy0, transform, treatAsOriginal);
        const br = mapViewportToSource(vx1, vy1, transform, treatAsOriginal);
        onSetKeepRegion({
          x: Math.min(tl.x, br.x),
          y: Math.min(tl.y, br.y),
          width: Math.max(0.03, Math.abs(br.x - tl.x)),
          height: Math.max(0.03, Math.abs(br.y - tl.y)),
        });
      }
      return;
    }

    if (activeTool === 'smart-keep' && draftLasso && draftLasso.pane === pane) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const pts = draftLasso.points;
      setDraftLasso(null);
      if (pts.length >= 4) {
        const mapped = pts.map((p) => mapViewportToSource(p.x, p.y, transform, treatAsOriginal));
        onAddSmartKeepLoop(mapped);
      }
    }
  };

  const backdropSurface: Record<StageBackdropPreview, string> = {
    checker: 'checkerboard-light',
    white: 'bg-[#FFFFFF]',
    stone: 'bg-[#EFECE6]',
    dark: 'bg-[#181A1F]',
  };

  // Compute Keep Region overlay coordinates for a specific pane
  const getKeepRegionBoxForPane = (pane: 'edited' | 'original') => {
    if (draftBox && draftBox.pane === pane) {
      return {
        left: Math.min(draftBox.x0, draftBox.x1) * 100,
        top: Math.min(draftBox.y0, draftBox.y1) * 100,
        width: Math.abs(draftBox.x1 - draftBox.x0) * 100,
        height: Math.abs(draftBox.y1 - draftBox.y0) * 100,
      };
    }
    if (keepRegion && activeTool === 'keep-region') {
      const treatAsOriginal = pane === 'original' || isOriginalView;
      const tl = mapSourceToViewport(keepRegion.x, keepRegion.y, transform, treatAsOriginal);
      const br = mapSourceToViewport(
        keepRegion.x + keepRegion.width,
        keepRegion.y + keepRegion.height,
        transform,
        treatAsOriginal
      );
      return {
        left: tl.x * 100,
        top: tl.y * 100,
        width: Math.max(0, br.x - tl.x) * 100,
        height: Math.max(0, br.y - tl.y) * 100,
      };
    }
    return null;
  };

  const editedKeepBox = getKeepRegionBoxForPane('edited');
  const originalKeepBox = getKeepRegionBoxForPane('original');

  const renderToolOverlays = (
    pane: 'edited' | 'original',
    keepBox: { left: number; top: number; width: number; height: number } | null
  ) => {
    const treatAsOriginal = pane === 'original' || isOriginalView;
    const lassoPoints = draftLasso && draftLasso.pane === pane ? draftLasso.points : [];
    return (
      <>
        {/* Keep Region Visual Box (while dragging or editing Keep Region) */}
        {keepBox && (
          <div className="absolute inset-0 pointer-events-none z-20">
            <div
              style={{
                left: `${keepBox.left}%`,
                top: `${keepBox.top}%`,
                width: `${keepBox.width}%`,
                height: `${keepBox.height}%`,
                boxShadow: '0 0 0 9999px rgba(17, 18, 20, 0.48)',
              }}
              className="absolute border-2 border-[#2563EB] dark:border-white bg-transparent"
            >
              <span className="absolute -top-6 left-0 px-1.5 py-0.5 text-[10px] font-semibold bg-[#2563EB] dark:bg-white text-[#FFFFFF] dark:text-[#09090B] rounded-xs whitespace-nowrap">
                Keep region
              </span>
            </div>
          </div>
        )}

        {/* Freehand Smart Circle SVG Drawing Trail */}
        {lassoPoints.length > 1 && (
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none z-20"
          >
            <polygon
              points={lassoPoints
                .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
                .join(' ')}
              fill={isDarkMode ? 'rgba(255, 255, 255, 0.16)' : 'rgba(37, 99, 235, 0.16)'}
              stroke={isDarkMode ? '#FFFFFF' : '#2563EB'}
              strokeWidth="0.7"
              strokeDasharray="1.8 1.2"
            />
          </svg>
        )}

        {/* Pin & Heal Markers */}
        {(activeTool === 'pin-bg' || activeTool === 'pin-fg' || activeTool === 'spot-heal') && (
          <div className="absolute inset-0 pointer-events-none z-20">
            {pins.map((pin) => {
              const vp = mapSourceToViewport(pin.x, pin.y, transform, treatAsOriginal);
              return (
                <span
                  key={pin.id}
                  style={{ left: `${vp.x * 100}%`, top: `${vp.y * 100}%` }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 border-white shadow-sm flex items-center justify-center text-[10px] font-bold text-white ${
                    pin.kind === 'bg' ? 'bg-[#EF4444]' : 'bg-[#2563EB]'
                  }`}
                >
                  {pin.kind === 'bg' ? '−' : '+'}
                </span>
              );
            })}
            {healSpots.map((spot) => {
              const vp = mapSourceToViewport(spot.x, spot.y, transform, treatAsOriginal);
              return (
                <span
                  key={spot.id}
                  style={{ left: `${vp.x * 100}%`, top: `${vp.y * 100}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border border-dashed border-[#2563EB] dark:border-white bg-[#2563EB]/20 dark:bg-white/20"
                />
              );
            })}
          </div>
        )}
      </>
    );
  };

  const dimsReadout = `${resultWidth} × ${resultHeight} px`;

  return (
    <div className="min-w-0 w-full overflow-hidden relative flex flex-col bg-[#F1F2F4] dark:bg-[#070709] min-h-[440px] lg:min-h-[640px] transition-colors duration-200">
      {/* Top quiet canvas toolbar */}
      <div className="min-w-0 px-4 sm:px-5 h-13 border-b border-[#E5E7EB] dark:border-white/10 bg-[#FFFFFF] dark:bg-[#0B0B0E] flex items-center justify-between gap-2 overflow-x-auto relative z-20">
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-[#F1F2F4] dark:bg-white/[0.06] rounded-lg border border-transparent dark:border-white/8">
            {(
              [
                { id: 'result', label: 'Edited' },
                { id: 'side-by-side', label: 'Split-Screen' },
                { id: 'split', label: 'Wipe' },
                { id: 'original', label: 'Original' },
              ] as const
            ).map((tab) => {
              const isActive = effectiveView === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  disabled={!hasPhoto}
                  onClick={() => onViewModeChange(tab.id)}
                  className={`relative px-2.5 py-1 text-xs font-medium rounded-md transition-colors duration-150 whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    isActive
                      ? 'text-[#111214] dark:text-[#09090B]'
                      : 'text-[#646A73] dark:text-zinc-400 hover:text-[#111214] dark:hover:text-white'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="canvas-view-tab-active"
                      transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                      className="absolute inset-0 rounded-md bg-[#FFFFFF] dark:bg-white shadow-xs"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Local Undo / Redo History Controls */}
          <div className="flex items-center gap-0.5 pl-2 border-l border-[#E5E7EB] dark:border-white/10">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title="Undo (Ctrl/Cmd + Z)"
              aria-label="Undo"
              className="p-1.5 rounded-md text-[#3A3F47] dark:text-zinc-300 hover:bg-[#F1F2F4] dark:hover:bg-white/10 hover:text-[#111214] dark:hover:text-white disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Undo2 className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo (Ctrl/Cmd + Shift + Z)"
              aria-label="Redo"
              className="p-1.5 rounded-md text-[#3A3F47] dark:text-zinc-300 hover:bg-[#F1F2F4] dark:hover:bg-white/10 hover:text-[#111214] dark:hover:text-white disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Redo2 className="w-4 h-4" aria-hidden="true" />
            </button>
            {historyPositionLabel && (
              <span className="hidden sm:inline font-mono text-[11px] tabular-nums text-[#8A909B] dark:text-zinc-500 pl-1">
                {historyPositionLabel}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {hasSmartSelection && (
            <button
              type="button"
              onClick={onToggleSelectionOverlay}
              title={showSelectionOverlay ? 'Hide detected item highlight' : 'Show detected item highlight'}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-violet-400 hover:text-[#1D4ED8] dark:hover:text-violet-300 whitespace-nowrap cursor-pointer"
            >
              {showSelectionOverlay ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  Hide outline
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  Show outline
                </>
              )}
            </button>
          )}

          {/* Preview backing swatches */}
          <div className="hidden sm:flex items-center gap-1.5" aria-label="Canvas backing">
            {(
              [
                { id: 'checker', label: 'Transparency grid', cls: 'checkerboard-light' },
                { id: 'white', label: 'White preview', cls: 'bg-[#FFFFFF]' },
                { id: 'stone', label: 'Stone preview', cls: 'bg-[#EFECE6]' },
                { id: 'dark', label: 'Dark preview', cls: 'bg-[#181A1F]' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.label}
                aria-label={opt.label}
                onClick={() => onStageBackdropChange(opt.id)}
                className={`w-5 h-5 rounded-full border transition-transform duration-150 cursor-pointer ${opt.cls} ${
                  stageBackdrop === opt.id
                    ? 'border-[#2563EB] dark:border-white ring-2 ring-[#2563EB]/25 dark:ring-white/30 scale-110'
                    : 'border-[#D1D5DB] dark:border-white/25 hover:border-[#9CA3AF] dark:hover:border-white/60'
                }`}
              />
            ))}
          </div>

          {hasChanges && (
            <button
              type="button"
              onClick={onResetAll}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#646A73] dark:text-zinc-400 hover:text-[#111214] dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Active precision tool banner */}
      <AnimatePresence initial={false}>
        {activeTool !== 'inspect' && (
          <motion.div
            key="active-tool-banner"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-b border-[#DBEAFE] dark:border-sky-400/20 bg-[#EFF6FF] dark:bg-sky-500/10 relative z-20"
          >
            <div className="px-5 py-2 flex items-center justify-between gap-3 text-xs text-[#1E3A8A] dark:text-sky-200">
              <span>
                {activeTool === 'keep-region' &&
                  'Drag a box around the region you want to keep — everything outside it is always deleted.'}
                {activeTool === 'smart-keep' &&
                  'Draw a circle around any item that MUST stay — MatteRoom will detect its silhouette and lock it.'}
                {activeTool === 'pin-bg' && 'Click any leftover background spot to remove it.'}
                {activeTool === 'pin-fg' && 'Click on your product to protect those tones.'}
                {activeTool === 'spot-heal' && 'Click a dust speck or scuff to blend it away.'}
              </span>
              <button
                type="button"
                onClick={() => onActiveToolChange('inspect')}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-gradient-to-b from-[#3B82F6] to-[#2563EB] hover:from-[#4F90FA] hover:to-[#1D4ED8] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] whitespace-nowrap transition-all cursor-pointer"
              >
                Done
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Center photo stage — full transparency checkerboard background */}
      <div className="min-w-0 w-full flex-1 flex items-center justify-center p-5 sm:p-8 relative overflow-hidden checkerboard-light">
        <AnimatePresence mode="wait" initial={false}>
          {!hasPhoto ? (
            <motion.button
              key="stage-empty-upload"
              type="button"
              onClick={onTriggerUpload}
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="group relative z-10 w-full max-w-md rounded-2xl border-2 border-dashed border-[#D1D5DB] dark:border-white/20 hover:border-[#2563EB] dark:hover:border-sky-400/65 bg-[#FFFFFF]/92 dark:bg-[#0D0D11]/92 backdrop-blur-[2px] px-8 py-12 flex flex-col items-center justify-center text-center gap-3 shadow-xs transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-sky-400"
            >
              <Upload
                className="w-8 h-8 text-[#2563EB] dark:text-sky-400 group-hover:scale-105 transition-transform duration-150"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-display text-base font-semibold text-[#111214] dark:text-white">
                  Drop or upload a photo
                </p>
                <p className="text-xs text-[#646A73] dark:text-zinc-400">
                  PNG, JPG, or WebP · Paste anytime with Ctrl + V
                </p>
              </div>
              <span className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-gradient-to-b from-[#3B82F6] to-[#2563EB] group-hover:from-[#4F90FA] group-hover:to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_4px_12px_rgba(37,99,235,0.28)] transition-all">
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Choose Photo
              </span>
            </motion.button>
          ) : imageError ? (
            <motion.div
              key="stage-error"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="relative z-10 w-full max-w-sm aspect-[4/3] rounded-xl border border-[#E5E7EB] dark:border-white/12 bg-[#FFFFFF] dark:bg-[#0D0D11] flex flex-col items-center justify-center gap-2 p-6 text-center"
            >
              <p className="text-sm font-medium text-[#111214] dark:text-white">{productTitle}</p>
              <p className="text-xs text-[#646A73] dark:text-zinc-400">
                Preview unavailable. Drop a PNG, JPG, or WebP photo here.
              </p>
            </motion.div>
          ) : effectiveView === 'side-by-side' ? (
            /* Side-by-Side Split-Screen View Mode */
            <motion.div
              key="stage-side-by-side"
              initial={{ opacity: 0, scale: 0.99 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.99 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="relative z-10 w-full min-w-0 grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch"
            >
              {/* Left Pane: Original */}
              <div className="min-w-0 flex flex-col rounded-xl bg-[#FFFFFF] dark:bg-[#0D0D11] border border-[#E2E5EA] dark:border-white/12 overflow-hidden shadow-xs">
                <div className="px-3.5 h-9 border-b border-[#ECEEF2] dark:border-white/10 bg-[#FAFBFB] dark:bg-[#111116] flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#111214] dark:text-white">Original</span>
                  <span className="text-[11px] text-[#646A73] dark:text-zinc-400">
                    Unedited source
                  </span>
                </div>
                <div className="flex-1 min-w-0 flex items-center justify-center p-4 checkerboard-light min-h-[280px] sm:min-h-[420px] overflow-hidden">
                  <div
                    ref={origFrameRef}
                    onPointerDown={(e) => handlePanePointerDown(e, 'original')}
                    onPointerMove={(e) => handlePanePointerMove(e, 'original')}
                    onPointerUp={(e) => handlePanePointerUp(e, 'original')}
                    className={`relative max-w-full max-h-[450px] rounded-lg overflow-hidden border border-[#E2E5EA] dark:border-white/12 bg-[#FFFFFF] dark:bg-[#111115] select-none touch-none ${
                      activeTool === 'inspect' ? 'cursor-default' : 'cursor-crosshair'
                    }`}
                  >
                    <img
                      src={originalUrl}
                      alt={`${productTitle} original`}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      onError={() => setImageError(true)}
                      className="block max-w-full max-h-[446px] w-auto h-auto object-contain"
                    />
                    {renderToolOverlays('original', originalKeepBox)}
                  </div>
                </div>
              </div>

              {/* Right Pane: Current Edited Result */}
              <div className="min-w-0 flex flex-col rounded-xl bg-[#FFFFFF] dark:bg-[#0D0D11] border border-[#E2E5EA] dark:border-white/12 overflow-hidden shadow-xs">
                <div className="px-3.5 h-9 border-b border-[#ECEEF2] dark:border-white/10 bg-[#FAFBFB] dark:bg-[#111116] flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#111214] dark:text-white">Edited</span>
                  <span className="text-[11px] text-[#646A73] dark:text-zinc-400">
                    {hasAlpha ? 'Transparent PNG' : 'Current result'}
                  </span>
                </div>
                <div className="flex-1 min-w-0 flex items-center justify-center p-4 checkerboard-light min-h-[280px] sm:min-h-[420px] overflow-hidden">
                  <div
                    ref={frameRef}
                    onPointerDown={(e) => handlePanePointerDown(e, 'edited')}
                    onPointerMove={(e) => handlePanePointerMove(e, 'edited')}
                    onPointerUp={(e) => handlePanePointerUp(e, 'edited')}
                    className={`relative max-w-full max-h-[450px] rounded-lg overflow-hidden border border-[#E2E5EA] dark:border-white/12 select-none touch-none ${
                      backdropSurface[stageBackdrop]
                    } ${activeTool === 'inspect' ? 'cursor-default' : 'cursor-crosshair'}`}
                  >
                    <img
                      src={resultUrl}
                      alt={`${productTitle} edited result`}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      onError={() => setImageError(true)}
                      className="block max-w-full max-h-[446px] w-auto h-auto object-contain"
                    />

                    {showSelectionOverlay && selectionOverlayUrl && (
                      <img
                        src={selectionOverlayUrl}
                        alt="Detected locked item highlight"
                        draggable={false}
                        className="absolute inset-0 w-full h-full object-contain pointer-events-none z-10"
                      />
                    )}

                    {renderToolOverlays('edited', editedKeepBox)}

                    {isRendering && (
                      <div className="absolute inset-0 bg-[#FFFFFF]/60 dark:bg-black/60 flex items-center justify-center z-30">
                        <span className="px-3 py-1.5 rounded-lg bg-[#111214] dark:bg-white text-xs font-medium text-[#FFFFFF] dark:text-[#09090B]">
                          Updating…
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="stage-single"
              initial={{ opacity: 0, scale: 0.99 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.99 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              ref={frameRef}
              onPointerDown={(e) => handlePanePointerDown(e, 'edited')}
              onPointerMove={(e) => handlePanePointerMove(e, 'edited')}
              onPointerUp={(e) => handlePanePointerUp(e, 'edited')}
              className={`relative z-10 max-w-full max-h-[540px] rounded-xl overflow-hidden border border-[#E2E5EA] dark:border-white/15 shadow-sm dark:shadow-[0_12px_40px_rgba(0,0,0,0.65)] select-none touch-none ${
                backdropSurface[stageBackdrop]
              } ${activeTool === 'inspect' ? 'cursor-default' : 'cursor-crosshair'}`}
            >
              <img
                src={isOriginalView ? originalUrl : resultUrl}
                alt={`${productTitle} preview`}
                referrerPolicy="no-referrer"
                draggable={false}
                onError={() => setImageError(true)}
                className="block max-w-full max-h-[536px] w-auto h-auto object-contain"
              />

              {/* Detected Smart-Keep Item Highlight Overlay (visual feedback only — never exported) */}
              {!isOriginalView && showSelectionOverlay && selectionOverlayUrl && (
                <img
                  src={selectionOverlayUrl}
                  alt="Detected locked item highlight"
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none z-10"
                />
              )}

              {renderToolOverlays('edited', editedKeepBox)}

              {/* Draggable Before/After Wipe Curtain */}
              {effectiveView === 'split' && (
                <>
                  <div
                    className="absolute inset-0 overflow-hidden pointer-events-none z-10"
                    style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                  >
                    <img
                      src={originalUrl}
                      alt={`${productTitle} original`}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      className="w-full h-full object-contain bg-[#FFFFFF] dark:bg-[#0B0B0E]"
                    />
                  </div>

                  <div
                    role="slider"
                    aria-label="Before and after slider"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(splitPct)}
                    tabIndex={0}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setIsDraggingSplit(true);
                      updateSplitFromClientX(e.clientX);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowLeft') setSplitPct((p) => Math.max(2, p - 4));
                      if (e.key === 'ArrowRight') setSplitPct((p) => Math.min(98, p + 4));
                    }}
                    style={{ left: `${splitPct}%` }}
                    className="absolute top-0 bottom-0 -translate-x-1/2 w-7 flex items-center justify-center cursor-ew-resize z-30 focus-visible:outline-none"
                  >
                    <div className="w-[2px] h-full bg-[#111214]/80 dark:bg-white/90 shadow-xs" />
                    <div className="absolute top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[#FFFFFF] dark:bg-[#0B0B0E] border border-[#D1D5DB] dark:border-white/50 text-[#111214] dark:text-white flex items-center justify-center shadow-md">
                      <Columns2 className="w-4 h-4" aria-hidden="true" />
                    </div>
                  </div>

                  <span className="absolute top-3 left-3 px-2.5 py-1 text-[11px] font-medium bg-[#111214]/75 dark:bg-black/80 dark:border dark:border-white/15 text-[#FFFFFF] rounded-md pointer-events-none z-20">
                    Before
                  </span>
                  <span className="absolute top-3 right-3 px-2.5 py-1 text-[11px] font-medium bg-[#111214]/75 dark:bg-black/80 dark:border dark:border-white/15 text-[#FFFFFF] rounded-md pointer-events-none z-20">
                    After
                  </span>
                </>
              )}

              {isRendering && (
                <div className="absolute inset-0 bg-[#FFFFFF]/60 dark:bg-black/60 flex items-center justify-center z-30">
                  <span className="px-3 py-1.5 rounded-lg bg-[#111214] dark:bg-white text-xs font-medium text-[#FFFFFF] dark:text-[#09090B]">
                    Updating…
                  </span>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Multi-Photo Working Tray */}
      <AnimatePresence initial={false}>
        {cachedPhotos.length > 0 && (
          <motion.div
            key="working-photos-tray"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="min-w-0 overflow-hidden border-t border-[#E5E7EB] dark:border-white/10 bg-[#FAFBFB] dark:bg-[#09090C] relative z-20"
          >
            <div className="px-4 sm:px-5 py-2.5 space-y-2 min-w-0">
              <div className="flex items-center justify-between gap-2 text-[11px] min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-[#111214] dark:text-white whitespace-nowrap">
                    Your Photos ({cachedPhotos.length})
                  </span>
                  <span className="hidden sm:inline text-[#8A909B] dark:text-zinc-500 truncate">
                    · Click to switch · Ctrl+V or drop more
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={onTriggerUpload}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#FFFFFF] dark:bg-[#131318] border border-[#E5E7EB] dark:border-white/15 hover:border-[#C5CAD3] dark:hover:border-white/35 text-[#111214] dark:text-white font-medium transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3 h-3" aria-hidden="true" />
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={onClearCachedPhotos}
                    title="Clear all photos"
                    className="inline-flex items-center gap-1 text-[#646A73] dark:text-zinc-400 hover:text-[#DC2626] dark:hover:text-rose-400 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    Clear
                  </button>
                </div>
              </div>

              <div
                role="listbox"
                aria-label="Working photos"
                className="flex items-stretch gap-2 overflow-x-auto pb-0.5 min-w-0"
              >
                <AnimatePresence initial={false}>
                  {cachedPhotos.map((item) => {
                    const isActive = item.id === activeCachedPhotoId;
                    const isEdited = hasPhotoEdits(item.params);
                    return (
                      <motion.div
                        key={item.id}
                        layout
                        initial={{ opacity: 0, scale: 0.88 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.85 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        role="option"
                        aria-selected={isActive}
                        className={`group relative shrink-0 w-[86px] rounded-lg border overflow-hidden transition-colors duration-150 ${
                          isActive
                            ? 'bg-[#FFFFFF] dark:bg-[#141419] border-[#2563EB] dark:border-white ring-2 ring-[#2563EB]/20 dark:ring-white/25'
                            : 'bg-[#FFFFFF] dark:bg-[#101014] border-[#E5E7EB] dark:border-white/12 hover:border-[#9CA3AF] dark:hover:border-white/35'
                        }`}
                      >
                        <GlareHover enabled={isDarkMode}>
                          <button
                            type="button"
                            onClick={() => onSelectCachedPhoto(item.id)}
                            title={`${item.title} (${item.width}×${item.height})`}
                            className="w-full text-left block cursor-pointer focus-visible:outline-none"
                          >
                            <div className="relative h-12 w-full bg-[#F1F2F4] dark:bg-[#18181D] overflow-hidden">
                              <img
                                src={item.thumbDataUrl || item.objectUrl}
                                alt={item.title}
                                draggable={false}
                                className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                              />
                              {isEdited && (
                                <span
                                  title="Edited"
                                  className="absolute bottom-1 left-1 w-2 h-2 rounded-full bg-[#2563EB] dark:bg-sky-400 ring-2 ring-[#FFFFFF] dark:ring-[#09090B]"
                                />
                              )}
                            </div>
                            <div className="px-1.5 py-1.5">
                              <p
                                className={`text-[10px] leading-tight truncate ${
                                  isActive
                                    ? 'font-semibold text-[#111214] dark:text-white'
                                    : 'font-medium text-[#3A3F47] dark:text-zinc-400'
                                }`}
                              >
                                {item.title}
                              </p>
                            </div>
                          </button>
                        </GlareHover>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveCachedPhoto(item.id);
                          }}
                          aria-label={`Remove ${item.title}`}
                          title="Remove photo"
                          className="absolute top-1 right-1 z-30 w-4 h-4 rounded-full bg-[#111214]/75 dark:bg-white/90 hover:bg-[#DC2626] dark:hover:bg-white text-[#FFFFFF] dark:text-[#09090B] flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" aria-hidden="true" />
                        </button>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Quiet Unboxed Specs Strip */}
      <div className="min-w-0 px-5 h-10 border-t border-[#E5E7EB] dark:border-white/10 bg-[#FFFFFF] dark:bg-[#0B0B0E] flex items-center justify-between gap-4 text-xs text-[#646A73] dark:text-zinc-400 relative z-20">
        {hasPhoto ? (
          <>
            <div className="flex items-center gap-2 min-w-0 truncate">
              <span className="font-medium text-[#111214] dark:text-white truncate">{productTitle}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums whitespace-nowrap">
                <DecryptedText text={dimsReadout} enabled={isDarkMode} />
              </span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">{hasAlpha ? 'Transparent' : 'Opaque'}</span>
              {computeMs > 0 && (
                <>
                  <span aria-hidden="true" className="hidden sm:inline">
                    ·
                  </span>
                  <span className="hidden sm:inline font-mono tabular-nums whitespace-nowrap">
                    {computeMs} ms
                  </span>
                </>
              )}
            </div>
            <span className="hidden md:inline text-[11px] text-[#8A909B] dark:text-zinc-500 whitespace-nowrap shrink-0">
              Hold Space for original · Drop or Ctrl+V to add photos
            </span>
          </>
        ) : (
          <div className="flex items-center justify-between w-full gap-4">
            <span className="font-medium text-[#646A73] dark:text-zinc-400">No photo loaded</span>
            <span className="hidden sm:inline text-[11px] text-[#8A909B] dark:text-zinc-500 whitespace-nowrap">
              Drop, upload, or press Ctrl + V to start
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
