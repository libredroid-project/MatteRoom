import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Bandage,
  Bookmark,
  Check,
  ChevronDown,
  Crop,
  FlipHorizontal2,
  Focus,
  History,
  Lock,
  MinusCircle,
  Plus,
  PlusCircle,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { parseInstruction } from '../engine/instructionParser';
import { computeTargetDimensions } from '../engine/mathImageEngine';
import {
  BackgroundSceneMode,
  CanvasTool,
  DetectedSceneKind,
  ExportFormat,
  ExportQueueItem,
  ExportResolution,
  HistoryEntry,
  MarketplaceAspect,
  MathPipelineParams,
  UserPreset,
} from '../types/studio';
import { CustomSelect } from './CustomSelect';
import { DownloadPngButton } from './DownloadPngButton';
import { SpotlightCard, StarBorder } from './reactbits';
import { RemoveBgButton } from './RemoveBgButton';

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (val: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = '',
  onChange,
}) => (
  <div className="space-y-1.5">
    <div className="flex items-center justify-between text-xs gap-2">
      <label className="text-[#3A3F47] dark:text-zinc-300 font-medium truncate">{label}</label>
      <span className="font-mono tabular-nums text-[#646A73] dark:text-zinc-400 shrink-0">
        {step < 1 ? value.toFixed(1) : value}
        {suffix}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full studio-range"
    />
  </div>
);

export type AdvancedSidebarPhase = 'docked' | 'popping' | 'open' | 'closing';

interface StudioControlsProps {
  isDarkMode: boolean;
  hasPhoto: boolean;
  onTriggerUpload: () => void;
  advancedPhase: AdvancedSidebarPhase;
  onToggleAdvanced: () => void;
  params: MathPipelineParams;
  detectedScene: DetectedSceneKind;
  isAnalyzingScene: boolean;
  onChangeBgMode: (mode: BackgroundSceneMode) => void;
  onUpdateParamsLive: (patch: Partial<MathPipelineParams>, label?: string) => void;
  onCommitParams: (patch: Partial<MathPipelineParams>, label: string) => void;
  onRemoveBackgroundClick: () => void;
  onRestoreBackgroundClick: () => void;
  instructionText: string;
  onInstructionTextChange: (text: string) => void;
  onApplyInstruction: (text: string) => void;
  feedbackNotice: { tone: 'info' | 'warning' | 'error'; message: string } | null;
  activeTool: CanvasTool;
  onActiveToolChange: (tool: CanvasTool) => void;
  onClearKeepRegion: () => void;
  onClearSmartKeep: () => void;
  onClearMarkers: () => void;
  userPresets: UserPreset[];
  onSaveUserPreset: (name: string) => void;
  onApplyUserPreset: (preset: UserPreset) => void;
  onDeleteUserPreset: (id: string) => void;
  sourceWidth: number;
  sourceHeight: number;
  exportResolution: ExportResolution;
  onExportResolutionChange: (res: ExportResolution) => void;
  customExportWidth: number;
  customExportHeight: number;
  lockExportAspect: boolean;
  onCustomWidthChange: (w: number) => void;
  onCustomHeightChange: (h: number) => void;
  onToggleLockExportAspect: () => void;
  onApplyExactPixels: (w: number, h: number) => void;
  exportFormat: ExportFormat;
  onExportFormatChange: (fmt: ExportFormat) => void;
  onDownloadExport: () => Promise<boolean> | void;
  isExporting: boolean;
  history: HistoryEntry[];
  historyIndex: number;
  currentSourceUrl: string;
  onJumpToHistory: (index: number) => void;
  exportQueue: ExportQueueItem[];
  onToggleHistoryInQueue: (entry: HistoryEntry) => void;
  onQueueAllModifiedHistory: () => void;
  onRemoveQueueItem: (id: string) => void;
  onClearExportQueue: () => void;
  onDownloadZipExport: () => void;
  zipProgress: { current: number; total: number } | null;
}

const QUICK_ACTIONS = [
  {
    label: 'Amazon 1:1 White',
    instruction: 'Remove background, pure white 1:1 Amazon with soft shadow and sharpen',
  },
  {
    label: 'Shopify 3:4',
    instruction: 'Remove background, warm stone backdrop, 3:4 Shopify with soft shadow',
  },
  {
    label: 'Auto Lighting',
    instruction: 'Auto white balance, brighten 10%, increase contrast and sharpen',
  },
  {
    label: 'Clean Dust',
    instruction: 'Despeckle dust and sharpen',
  },
];

export const StudioControls: React.FC<StudioControlsProps> = ({
  isDarkMode,
  hasPhoto,
  onTriggerUpload,
  advancedPhase,
  onToggleAdvanced,
  params,
  detectedScene,
  isAnalyzingScene,
  onChangeBgMode,
  onUpdateParamsLive,
  onCommitParams,
  onRemoveBackgroundClick,
  onRestoreBackgroundClick,
  instructionText,
  onInstructionTextChange,
  onApplyInstruction,
  feedbackNotice,
  activeTool,
  onActiveToolChange,
  onClearKeepRegion,
  onClearSmartKeep,
  onClearMarkers,
  userPresets,
  onSaveUserPreset,
  onApplyUserPreset,
  onDeleteUserPreset,
  sourceWidth,
  sourceHeight,
  exportResolution,
  onExportResolutionChange,
  customExportWidth,
  customExportHeight,
  lockExportAspect,
  onCustomWidthChange,
  onCustomHeightChange,
  onToggleLockExportAspect,
  onApplyExactPixels,
  exportFormat,
  onExportFormatChange,
  onDownloadExport,
  isExporting,
  history,
  historyIndex,
  currentSourceUrl,
  onJumpToHistory,
  exportQueue,
  onToggleHistoryInQueue,
  onQueueAllModifiedHistory,
  onRemoveQueueItem,
  onClearExportQueue,
  onDownloadZipExport,
  zipProgress,
}) => {
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [historyPickerOpen, setHistoryPickerOpen] = useState(false);
  const [widthDraft, setWidthDraft] = useState<string>(String(customExportWidth));
  const [heightDraft, setHeightDraft] = useState<string>(String(customExportHeight));
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isDetached = advancedPhase !== 'docked';
  const isAdvancedActive = advancedPhase === 'popping' || advancedPhase === 'open';
  const showAdvancedContent = advancedPhase === 'open';

  useEffect(() => {
    setWidthDraft(String(customExportWidth));
  }, [customExportWidth]);

  useEffect(() => {
    setHeightDraft(String(customExportHeight));
  }, [customExportHeight]);

  const modifiedHistory = useMemo(
    () => history.map((entry, index) => ({ entry, index })).slice(1),
    [history]
  );

  const queuedHistoryIds = useMemo(
    () =>
      new Set(
        exportQueue
          .filter((item) => item.sourceUrl === currentSourceUrl)
          .map((item) => item.historyId)
      ),
    [exportQueue, currentSourceUrl]
  );

  const currentHistoryEntry = history[historyIndex];
  const isCurrentQueued = Boolean(
    currentHistoryEntry && queuedHistoryIds.has(currentHistoryEntry.id)
  );

  const liveParse = useMemo(
    () => parseInstruction(instructionText, params),
    [instructionText, params]
  );

  const exportDims = useMemo(
    () =>
      computeTargetDimensions(
        sourceWidth || 1024,
        sourceHeight || 1024,
        params.aspectRatio,
        exportResolution,
        undefined,
        customExportWidth,
        customExportHeight
      ),
    [
      sourceWidth,
      sourceHeight,
      params.aspectRatio,
      exportResolution,
      customExportWidth,
      customExportHeight,
    ]
  );

  const markerCount = params.pins.length + params.healSpots.length;
  const hasKeepRegion = params.keepRegion !== null;
  const smartCount = params.smartKeepLoops.length;

  const handleSubmitInstruction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!instructionText.trim()) return;
    onApplyInstruction(instructionText);
  };

  const handleSavePresetSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed) return;
    onSaveUserPreset(trimmed);
    setPresetName('');
    setSavingPreset(false);
  };

  return (
    <motion.div
      animate={
        advancedPhase === 'popping'
          ? {
              x: isDesktop ? [0, 12, 32, 28] : 0,
              y: isDesktop ? [0, -3, -16, -14] : [0, 5, 14, 12],
              rotate: isDesktop ? [0, 0.85, -0.25, 0] : 0,
              scale: isDesktop ? [1, 1.005, 1.02, 1.016] : [1, 1.004, 1.01, 1.008],
            }
          : {
              x: isDetached ? (isDesktop ? 28 : 0) : 0,
              y: isDetached ? (isDesktop ? -14 : 12) : 0,
              rotate: 0,
              scale: isDetached ? (isDesktop ? 1.016 : 1.008) : 1,
            }
      }
      transition={
        advancedPhase === 'popping'
          ? {
              duration: 1.02,
              times: [0, 0.5, 0.78, 1],
              ease: [0.22, 1, 0.36, 1],
            }
          : {
              duration: 0.78,
              ease: [0.22, 1, 0.36, 1],
            }
      }
      style={{ transformOrigin: isDesktop ? 'left center' : 'top center' }}
      className={`min-w-0 w-full flex flex-col relative will-change-transform ${
        isDetached ? 'z-30' : 'z-10'
      }`}
    >
      {/* Subtle grounded shadow beneath the flying sidebar to emphasize elevation */}
      <AnimatePresence>
        {isDetached && (
          <motion.div
            key="flying-sidebar-ground-shadow"
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{
              opacity: advancedPhase === 'open' ? [0.42, 0.28, 0.42] : 0.36,
              scale: advancedPhase === 'open' ? [0.96, 0.92, 0.96] : 0.95,
            }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={
              advancedPhase === 'open'
                ? { duration: 4.4, repeat: Infinity, ease: 'easeInOut' }
                : { duration: 0.65, delay: advancedPhase === 'popping' ? 0.42 : 0, ease: [0.22, 1, 0.36, 1] }
            }
            className="pointer-events-none absolute -bottom-5 inset-x-5 h-7 rounded-full blur-xl bg-black/25 dark:bg-black/80 z-0"
          />
        )}
      </AnimatePresence>

      {/* Weightless flying/levitating wrapper while detached */}
      <motion.div
        animate={
          advancedPhase === 'open'
            ? { y: [0, -5, 0] }
            : { y: 0 }
        }
        transition={
          advancedPhase === 'open'
            ? { duration: 4.4, repeat: Infinity, ease: 'easeInOut' }
            : { duration: 0.5, ease: [0.22, 1, 0.36, 1] }
        }
        className="relative min-w-0 w-full flex flex-col will-change-transform"
      >
        {/* Crisp white React Bits StarBorder orbiting perimeter line morphed from the broken tear glow */}
        <AnimatePresence>
          {isDetached && (
            <motion.div
              key="detached-sidebar-aura"
              aria-hidden="true"
              initial={{ opacity: 0, scale: 0.985 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.99 }}
              transition={{
                duration: 0.55,
                delay: advancedPhase === 'popping' ? 0.54 : 0,
                ease: [0.22, 1, 0.36, 1],
              }}
              className="pointer-events-none absolute -inset-[1.5px] rounded-[17px] overflow-hidden z-0 ring-1 ring-white/95 dark:ring-white/45"
            >
              <span
                className="rb-star-beam-top pointer-events-none absolute w-[260%] h-[42%] opacity-95 top-[-12px] left-[-200%] rounded-full"
                style={{
                  background: isDarkMode
                    ? 'radial-gradient(circle, rgba(255,255,255,0.98), transparent 22%)'
                    : 'radial-gradient(circle, rgba(255,255,255,1), transparent 22%)',
                  animationDuration: '4.4s',
                }}
              />
              <span
                className="rb-star-beam-bottom pointer-events-none absolute w-[260%] h-[42%] opacity-95 bottom-[-12px] right-[-200%] rounded-full"
                style={{
                  background: isDarkMode
                    ? 'radial-gradient(circle, rgba(255,255,255,0.92), transparent 22%)'
                    : 'radial-gradient(circle, rgba(255,255,255,1), transparent 22%)',
                  animationDuration: '4.4s',
                }}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <SpotlightCard
          enabled={isDarkMode}
          spotlightColor="rgba(255, 255, 255, 0.055)"
          className={`relative z-10 min-w-0 w-full overflow-hidden bg-[#FFFFFF] dark:bg-[#0B0B0E] p-5 sm:p-6 flex flex-col justify-start gap-5 border transition-[border-radius,box-shadow,border-color] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isDetached
              ? 'rounded-2xl border-white dark:border-white/75 shadow-[0_30px_70px_-14px_rgba(15,23,42,0.22),0_10px_28px_-8px_rgba(15,23,42,0.12),0_0_0_1px_rgba(255,255,255,0.95)] dark:shadow-[0_34px_82px_-12px_rgba(0,0,0,0.92),0_0_26px_-6px_rgba(255,255,255,0.2)]'
              : 'rounded-b-2xl lg:rounded-r-2xl lg:rounded-bl-none lg:min-h-[640px] border-[#E5E7EB] dark:border-white/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.65)]'
          }`}
        >
          {/* Receiving white glow morph on Sidebar left seam + diagonal white sheen after the tear snaps */}
          <AnimatePresence>
            {advancedPhase === 'popping' && (
              <>
                <motion.div
                  key="sidebar-tear-left-morph"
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
                  className="pointer-events-none absolute inset-y-0 left-0 w-10 z-30"
                  style={{
                    background: isDarkMode
                      ? 'linear-gradient(90deg, rgba(255,255,255,0.52) 0%, rgba(255,255,255,0.16) 45%, transparent 100%)'
                      : 'linear-gradient(90deg, rgba(255,255,255,0.96) 0%, rgba(255,255,255,0.48) 45%, transparent 100%)',
                  }}
                />
                <motion.div
                  key="sidebar-popoff-glare"
                  aria-hidden="true"
                  initial={{ x: '-140%', opacity: 0 }}
                  animate={{ x: '230%', opacity: [0, 0.92, 0] }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.64, delay: 0.54, ease: [0.22, 1, 0.36, 1] }}
                  className="pointer-events-none absolute inset-y-0 -left-1/3 w-2/3 z-30 -skew-x-12"
                  style={{
                    background: isDarkMode
                      ? 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.14) 42%, rgba(255,255,255,0.34) 50%, rgba(255,255,255,0.14) 58%, transparent 100%)'
                      : 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.28) 42%, rgba(255,255,255,0.88) 50%, rgba(255,255,255,0.28) 58%, transparent 100%)',
                  }}
                />
              </>
            )}
          </AnimatePresence>

        {/* 1. Primary Simple Action: Remove Background Button (React Bits StarBorder + Async Rubber Eraser Wipe) */}
        <div className="space-y-3 min-w-0">
          <RemoveBgButton
            isDarkMode={isDarkMode}
            isRemoved={params.removeBg}
            hasPhoto={hasPhoto}
            onRemoveBackground={onRemoveBackgroundClick}
            onRestoreBackground={onRestoreBackgroundClick}
            onTriggerUpload={onTriggerUpload}
          />

          {/* Region & Smart Item Selection Tools */}
          <div className="grid grid-cols-2 gap-2 pt-0.5 min-w-0">
            <div className="relative flex min-w-0">
              <button
                type="button"
                onClick={() =>
                  onActiveToolChange(activeTool === 'keep-region' ? 'inspect' : 'keep-region')
                }
                title="Drag a box around the region to keep; everything outside is always deleted"
                className={`flex-1 min-w-0 py-2.5 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                  activeTool === 'keep-region'
                    ? 'bg-gradient-to-b from-[#3B82F6] to-[#2563EB] border-[#60A5FA]/70 text-[#FFFFFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_14px_-4px_rgba(37,99,235,0.55)]'
                    : hasKeepRegion
                      ? 'bg-[#EFF6FF] dark:bg-sky-500/15 border-[#BFDBFE] dark:border-sky-400/35 text-[#1D4ED8] dark:text-sky-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                      : 'bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1B22] border-[#E5E7EB] dark:border-white/12 text-[#111214] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                }`}
              >
                <Crop className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{hasKeepRegion ? 'Region Set' : 'Keep Region'}</span>
              </button>
              {hasKeepRegion && (
                <button
                  type="button"
                  onClick={onClearKeepRegion}
                  title="Clear keep region"
                  aria-label="Clear keep region"
                  className="ml-1 px-2 rounded-xl bg-[#F1F2F4] dark:bg-white/[0.06] hover:bg-[#FEE2E2] dark:hover:bg-rose-500/20 text-[#646A73] dark:text-zinc-400 hover:text-[#DC2626] dark:hover:text-rose-300 transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="relative flex min-w-0">
              <button
                type="button"
                onClick={() =>
                  onActiveToolChange(activeTool === 'smart-keep' ? 'inspect' : 'smart-keep')
                }
                title="Circle any item that must stay — auto-detects and locks it"
                className={`flex-1 min-w-0 py-2.5 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                  activeTool === 'smart-keep'
                    ? 'bg-gradient-to-b from-[#3B82F6] to-[#2563EB] border-[#60A5FA]/70 text-[#FFFFFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_14px_-4px_rgba(37,99,235,0.55)]'
                    : smartCount > 0
                      ? 'bg-[#EFF6FF] dark:bg-sky-500/15 border-[#BFDBFE] dark:border-sky-400/35 text-[#1D4ED8] dark:text-sky-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                      : 'bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1B22] border-[#E5E7EB] dark:border-white/12 text-[#111214] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                }`}
              >
                <Focus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {smartCount > 0 ? `Locked (${smartCount})` : 'Circle to Keep'}
                </span>
              </button>
              {smartCount > 0 && (
                <button
                  type="button"
                  onClick={onClearSmartKeep}
                  title="Clear locked circled items"
                  aria-label="Clear locked circled items"
                  className="ml-1 px-2 rounded-xl bg-[#F1F2F4] dark:bg-white/[0.06] hover:bg-[#FEE2E2] dark:hover:bg-rose-500/20 text-[#646A73] dark:text-zinc-400 hover:text-[#DC2626] dark:hover:text-rose-300 transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <AnimatePresence initial={false}>
            {feedbackNotice && (
              <motion.p
                key={feedbackNotice.message}
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                role="status"
                className={`text-xs leading-relaxed pt-0.5 break-words ${
                  feedbackNotice.tone === 'error'
                    ? 'text-[#DC2626] dark:text-rose-400'
                    : feedbackNotice.tone === 'warning'
                      ? 'text-[#B45309] dark:text-amber-300'
                      : 'text-[#1D4ED8] dark:text-sky-300'
                }`}
              >
                {feedbackNotice.message}
              </motion.p>
            )}
          </AnimatePresence>
        </div>

        {/* 2. Export Options — positioned above Advanced Options so nothing shifts down when Advanced opens */}
        <div className="pt-4 border-t border-[#E5E7EB] dark:border-white/10 space-y-3 min-w-0">
          <div className="grid grid-cols-3 gap-2 min-w-0">
            <div className="min-w-0">
              <label
                htmlFor="export-ratio"
                className="block text-[11px] font-medium text-[#646A73] dark:text-zinc-400 mb-1"
              >
                Frame
              </label>
              <CustomSelect<MarketplaceAspect>
                id="export-ratio"
                ariaLabel="Export frame aspect ratio"
                value={params.aspectRatio}
                onChange={(val) => onCommitParams({ aspectRatio: val }, `Frame ${val}`)}
                options={[
                  { value: 'original', label: 'Original' },
                  { value: '1:1', label: '1:1', hint: 'Square' },
                  { value: '3:4', label: '3:4', hint: 'Portrait' },
                  { value: '4:3', label: '4:3', hint: 'Card' },
                  { value: '16:9', label: '16:9', hint: 'Wide' },
                  { value: '9:16', label: '9:16', hint: 'Story' },
                ]}
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="export-res"
                className="block text-[11px] font-medium text-[#646A73] dark:text-zinc-400 mb-1"
              >
                Size
              </label>
              <CustomSelect<ExportResolution>
                id="export-res"
                ariaLabel="Export resolution"
                mono
                value={exportResolution}
                onChange={(val) => onExportResolutionChange(val)}
                options={[
                  { value: 'original', label: 'Native' },
                  { value: '512', label: '512 px' },
                  { value: '1K', label: '1K' },
                  { value: '2K', label: '2K' },
                  { value: '4K', label: '4K' },
                  { value: 'custom', label: 'Custom' },
                ]}
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="export-fmt"
                className="block text-[11px] font-medium text-[#646A73] dark:text-zinc-400 mb-1"
              >
                Format
              </label>
              <CustomSelect<ExportFormat>
                id="export-fmt"
                ariaLabel="Export format"
                value={exportFormat}
                onChange={(fmt) => {
                  onExportFormatChange(fmt);
                  if (fmt === 'png-transparent') {
                    onCommitParams(
                      { removeBg: true, backdrop: 'transparent' },
                      'Transparent PNG'
                    );
                  } else if (fmt === 'jpeg' && params.backdrop === 'transparent') {
                    onCommitParams({ backdrop: 'pure-white' }, 'Pure White for JPG');
                  }
                }}
                options={[
                  { value: 'png-transparent', label: 'PNG Alpha' },
                  { value: 'png', label: 'PNG Solid' },
                  { value: 'jpeg', label: 'JPG Web' },
                ]}
              />
            </div>
          </div>

          {/* Exact Pixel Output Dimensions (W × H px) + Quick Square Presets */}
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-[11px] font-medium text-[#646A73] dark:text-zinc-400 shrink-0">
                Exact pixels
              </span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {[256, 512, 1024, 2048].map((px) => {
                  const active = exportDims.width === px && exportDims.height === px;
                  return (
                    <button
                      key={px}
                      type="button"
                      onClick={() => onApplyExactPixels(px, px)}
                      title={`Set exact export size to ${px} × ${px} px`}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#111214] dark:bg-white text-[#FFFFFF] dark:text-[#09090B] font-semibold'
                          : 'bg-[#F1F2F4] dark:bg-[#121216] text-[#525866] dark:text-zinc-400 hover:bg-[#E5E7EB] dark:hover:bg-[#1E1E26] hover:text-[#111214] dark:hover:text-white'
                      }`}
                    >
                      {px}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-1.5 min-w-0">
              <div className="flex-1 min-w-0 flex items-center h-8 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 focus-within:border-[#2563EB] dark:focus-within:border-white/45 focus-within:bg-[#FFFFFF] dark:focus-within:bg-[#16161C] px-2">
                <label
                  htmlFor="export-px-w"
                  className="text-[10px] font-mono text-[#8A909B] dark:text-zinc-500 mr-1.5 shrink-0"
                >
                  W
                </label>
                <input
                  id="export-px-w"
                  type="number"
                  min={16}
                  max={8192}
                  step={1}
                  value={widthDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setWidthDraft(raw);
                    const parsed = parseInt(raw, 10);
                    if (!Number.isNaN(parsed) && parsed >= 16 && parsed <= 8192) {
                      onCustomWidthChange(parsed);
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseInt(widthDraft, 10);
                    if (Number.isNaN(parsed)) {
                      setWidthDraft(String(customExportWidth));
                    } else {
                      const clamped = Math.max(16, Math.min(8192, parsed));
                      onCustomWidthChange(clamped);
                      setWidthDraft(String(clamped));
                    }
                  }}
                  className="w-full min-w-0 bg-transparent text-xs font-mono tabular-nums text-[#111214] dark:text-white focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={onToggleLockExportAspect}
                title={
                  lockExportAspect
                    ? 'Aspect ratio locked — click to set width & height independently'
                    : 'Aspect ratio unlocked — click to link width & height'
                }
                aria-label={lockExportAspect ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
                className={`p-1 flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                  lockExportAspect
                    ? 'text-[#2563EB] dark:text-sky-400 hover:text-[#1D4ED8] dark:hover:text-sky-300'
                    : 'text-[#8A909B] dark:text-zinc-500 hover:text-[#111214] dark:hover:text-white'
                }`}
              >
                {lockExportAspect ? (
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

              <div className="flex-1 min-w-0 flex items-center h-8 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 focus-within:border-[#2563EB] dark:focus-within:border-sky-400/70 focus-within:bg-[#FFFFFF] dark:focus-within:bg-[#16161C] px-2">
                <label
                  htmlFor="export-px-h"
                  className="text-[10px] font-mono text-[#8A909B] dark:text-zinc-500 mr-1.5 shrink-0"
                >
                  H
                </label>
                <input
                  id="export-px-h"
                  type="number"
                  min={16}
                  max={8192}
                  step={1}
                  value={heightDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setHeightDraft(raw);
                    const parsed = parseInt(raw, 10);
                    if (!Number.isNaN(parsed) && parsed >= 16 && parsed <= 8192) {
                      onCustomHeightChange(parsed);
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseInt(heightDraft, 10);
                    if (Number.isNaN(parsed)) {
                      setHeightDraft(String(customExportHeight));
                    } else {
                      const clamped = Math.max(16, Math.min(8192, parsed));
                      onCustomHeightChange(clamped);
                      setHeightDraft(String(clamped));
                    }
                  }}
                  className="w-full min-w-0 bg-transparent text-xs font-mono tabular-nums text-[#111214] dark:text-white focus:outline-none"
                />
              </div>

              <span className="text-[11px] font-mono text-[#8A909B] dark:text-zinc-500 shrink-0">
                px
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            <DownloadPngButton
              isDarkMode={isDarkMode}
              hasPhoto={hasPhoto}
              isExporting={isExporting}
              onDownload={onDownloadExport}
            />

            {currentHistoryEntry && historyIndex > 0 && (
              <button
                type="button"
                onClick={() => onToggleHistoryInQueue(currentHistoryEntry)}
                title={
                  isCurrentQueued
                    ? 'Remove current snapshot from ZIP queue'
                    : 'Add current snapshot to ZIP export queue'
                }
                className={`py-3 px-3 rounded-xl border text-xs font-semibold flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isCurrentQueued
                    ? 'bg-[#EFF6FF] dark:bg-sky-500/15 border-[#BFDBFE] dark:border-sky-400/35 text-[#1D4ED8] dark:text-sky-300'
                    : 'bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1B22] border-[#E5E7EB] dark:border-white/12 text-[#111214] dark:text-white'
                }`}
              >
                {isCurrentQueued ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Queued
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Queue
                  </>
                )}
              </button>
            )}
          </div>

          {/* Multi-Snapshot History Export Queue & Single ZIP Download */}
          <div className="pt-3 border-t border-[#ECEEF2] dark:border-white/10 space-y-2.5 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#111214] dark:text-white truncate">
                <Archive
                  className="w-3.5 h-3.5 text-[#646A73] dark:text-zinc-400 shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">ZIP Export Queue</span>
                {exportQueue.length > 0 && (
                  <span className="font-mono text-[11px] font-medium text-[#2563EB] dark:text-sky-400 shrink-0">
                    ({exportQueue.length})
                  </span>
                )}
              </span>

              <div className="flex items-center gap-2.5 shrink-0">
                {exportQueue.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearExportQueue}
                    className="text-[11px] text-[#646A73] dark:text-zinc-400 hover:text-[#DC2626] dark:hover:text-rose-400 transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setHistoryPickerOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-sky-400 dark:hover:text-sky-300 whitespace-nowrap cursor-pointer"
                >
                  <History className="w-3.5 h-3.5" aria-hidden="true" />
                  History ({modifiedHistory.length})
                </button>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {historyPickerOpen && (
                <motion.div
                  key="history-picker-menu"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="rounded-xl bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#646A73] dark:text-zinc-400">
                        Select modified snapshots to include in ZIP
                      </span>
                      {modifiedHistory.length >= 2 && (
                        <button
                          type="button"
                          onClick={onQueueAllModifiedHistory}
                          className="text-[11px] font-semibold text-[#2563EB] dark:text-sky-400 hover:underline whitespace-nowrap cursor-pointer"
                        >
                          Add all ({modifiedHistory.length})
                        </button>
                      )}
                    </div>

                    {modifiedHistory.length === 0 ? (
                      <p className="text-[11px] text-[#8A909B] dark:text-zinc-500 py-1">
                        Make an edit (like Remove Background or a backdrop change) to create history snapshots.
                      </p>
                    ) : (
                      <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                        {modifiedHistory.map(({ entry, index }) => {
                          const queued = queuedHistoryIds.has(entry.id);
                          const isActive = index === historyIndex;
                          return (
                            <div
                              key={entry.id}
                              className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border transition-colors ${
                                isActive
                                  ? 'bg-[#FFFFFF] dark:bg-white/10 border-[#C5CAD3] dark:border-white/25'
                                  : 'bg-transparent border-transparent hover:bg-[#FFFFFF]/80 dark:hover:bg-white/[0.05]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => onJumpToHistory(index)}
                                className="flex-1 min-w-0 text-left flex items-center gap-2 cursor-pointer"
                              >
                                <span className="font-mono text-[10px] text-[#8A909B] dark:text-zinc-500 tabular-nums shrink-0">
                                  #{index}
                                </span>
                                <span className="text-xs font-medium text-[#111214] dark:text-white truncate">
                                  {entry.label}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onToggleHistoryInQueue(entry)}
                                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                  queued
                                    ? 'bg-[#EFF6FF] dark:bg-sky-500/15 text-[#1D4ED8] dark:text-sky-300 hover:bg-[#FEE2E2] dark:hover:bg-rose-500/20 hover:text-[#DC2626] dark:hover:text-rose-300'
                                    : 'bg-[#FFFFFF] dark:bg-[#0B0B0E] border border-[#E5E7EB] dark:border-white/15 text-[#3A3F47] dark:text-zinc-300 hover:border-[#2563EB] dark:hover:border-sky-400/60 hover:text-[#2563EB] dark:hover:text-sky-300'
                                }`}
                              >
                                {queued ? 'Queued ✓' : '+ Add'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {exportQueue.length > 0 ? (
              <div className="space-y-2">
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                  <AnimatePresence initial={false}>
                    {exportQueue.map((item) => (
                      <motion.div
                        key={item.id}
                        layout
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, x: -8 }}
                        transition={{ duration: 0.16, ease: 'easeOut' }}
                        className="flex items-center gap-2.5 p-1.5 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/10"
                      >
                        <div className="w-8 h-8 rounded-md overflow-hidden border border-[#E2E5EA] dark:border-white/15 checkerboard-light shrink-0 flex items-center justify-center">
                          {item.thumbnailUrl && (
                            <img
                              src={item.thumbnailUrl}
                              alt={item.label}
                              className="w-full h-full object-contain"
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-[#111214] dark:text-white truncate">
                            {item.label}
                          </p>
                          <p className="text-[10px] font-mono text-[#646A73] dark:text-zinc-400 truncate">
                            {item.params.aspectRatio === 'original' ? 'Native' : item.params.aspectRatio} ·{' '}
                            {item.resolution === 'custom' && item.customWidth && item.customHeight
                              ? `${item.customWidth}×${item.customHeight}`
                              : item.resolution}{' '}
                            · {item.format === 'jpeg' ? 'JPG' : 'PNG'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveQueueItem(item.id)}
                          aria-label={`Remove ${item.label} from export queue`}
                          className="p-1 text-[#8A909B] dark:text-zinc-500 hover:text-[#DC2626] dark:hover:text-rose-400 transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>

                <StarBorder
                  enabled={isDarkMode}
                  variant="blue"
                  type="button"
                  disabled={zipProgress !== null}
                  onClick={onDownloadZipExport}
                  speed="4.8s"
                  wrapperClassName="w-full"
                  innerClassName="py-2.5 px-4 text-xs font-semibold"
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-b from-[#3B82F6] to-[#2563EB] hover:from-[#4F90FA] hover:to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_4px_14px_-4px_rgba(37,99,235,0.45)] disabled:opacity-60 text-[#FFFFFF] text-xs font-semibold flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {zipProgress
                      ? `Packing ZIP (${zipProgress.current}/${zipProgress.total})…`
                      : `Download ZIP (${exportQueue.length} ${exportQueue.length === 1 ? 'snapshot' : 'snapshots'})`}
                  </span>
                </StarBorder>
              </div>
            ) : (
              !historyPickerOpen && (
                <p className="text-[11px] text-[#8A909B] dark:text-zinc-500">
                  Queue multiple modified snapshots from History to download them together in one ZIP.
                </p>
              )
            )}
          </div>
        </div>

        {/* 3. Dedicated Advanced Options Button & 2-Stage Pop-Off + Smooth Unfold Panel (~2.5s total) */}
        <div className="pt-4 border-t border-[#E5E7EB] dark:border-white/10 min-w-0">
          <motion.button
            whileTap={{ scale: 0.99 }}
            type="button"
            onClick={onToggleAdvanced}
            aria-expanded={isAdvancedActive}
            className={`w-full py-2.5 px-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-sky-400/70 ${
              isAdvancedActive
                ? 'bg-[#111214] dark:bg-white border-[#111214] dark:border-white text-[#FFFFFF] dark:text-[#09090B]'
                : 'bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1A1A20] border-[#E5E7EB] dark:border-white/12 text-[#111214] dark:text-white'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              Advanced Options
            </span>
            <motion.span
              animate={{ rotate: isAdvancedActive ? 180 : 0 }}
              transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
              className="inline-flex"
            >
              <ChevronDown
                className={`w-4 h-4 ${
                  isAdvancedActive
                    ? 'text-[#FFFFFF] dark:text-[#09090B]'
                    : 'text-[#646A73] dark:text-zinc-400'
                }`}
                aria-hidden="true"
              />
            </motion.span>
          </motion.button>

          <AnimatePresence initial={false}>
            {showAdvancedContent && (
              <motion.div
                key="advanced-options-panel"
                initial={{ height: 0, opacity: 0 }}
                animate={{
                  height: 'auto',
                  opacity: 1,
                  transition: {
                    height: { duration: 1.5, ease: [0.22, 1, 0.36, 1] },
                    opacity: { duration: 0.85, delay: 0.1, ease: 'easeOut' },
                  },
                }}
                exit={{
                  height: 0,
                  opacity: 0,
                  transition: {
                    height: { duration: 0.72, ease: [0.4, 0, 0.2, 1] },
                    opacity: { duration: 0.32, ease: 'easeIn' },
                  },
                }}
                className="overflow-hidden"
              >
                <div className="mt-4 space-y-5">
                  {/* Saved Named User Presets (localStorage) */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-2.5 min-w-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#111214] dark:text-white">
                        <Bookmark
                          className="w-3.5 h-3.5 text-[#646A73] dark:text-zinc-400"
                          aria-hidden="true"
                        />
                        My Presets
                      </span>
                      <button
                        type="button"
                        onClick={() => setSavingPreset((v) => !v)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] dark:text-sky-400 dark:hover:text-sky-300 whitespace-nowrap cursor-pointer"
                      >
                        <Plus
                          className={`w-3.5 h-3.5 transition-transform duration-150 ${
                            savingPreset ? 'rotate-45' : ''
                          }`}
                          aria-hidden="true"
                        />
                        {savingPreset ? 'Cancel' : 'Save Current'}
                      </button>
                    </div>

                    <AnimatePresence initial={false}>
                      {savingPreset && (
                        <motion.form
                          key="save-preset-form"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                          onSubmit={handleSavePresetSubmit}
                          className="overflow-hidden"
                        >
                          <div className="flex items-center gap-1.5 py-0.5">
                            <input
                              type="text"
                              autoFocus
                              value={presetName}
                              onChange={(e) => setPresetName(e.target.value)}
                              placeholder="Preset name (e.g. Etsy Stone)"
                              maxLength={36}
                              className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 focus:bg-[#FFFFFF] dark:focus:bg-[#16161C] focus:border-[#2563EB] dark:focus:border-sky-400/70 focus:outline-none text-xs text-[#111214] dark:text-white placeholder:text-[#8A909B] dark:placeholder:text-zinc-500"
                            />
                            <button
                              type="submit"
                              disabled={!presetName.trim()}
                              className="h-9 px-3 rounded-lg bg-gradient-to-b from-[#3B82F6] to-[#2563EB] hover:from-[#4F90FA] hover:to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] disabled:opacity-35 text-xs font-semibold text-[#FFFFFF] whitespace-nowrap transition-all cursor-pointer disabled:cursor-not-allowed"
                            >
                              Save
                            </button>
                          </div>
                        </motion.form>
                      )}
                    </AnimatePresence>

                    {userPresets.length === 0 ? (
                      <p className="text-[11px] text-[#8A909B] dark:text-zinc-500">
                        Save your favorite settings to reuse them on new photos in one click.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        <AnimatePresence initial={false}>
                          {userPresets.map((preset) => (
                            <motion.div
                              key={preset.id}
                              layout
                              initial={{ opacity: 0, y: -4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, x: -8 }}
                              transition={{ duration: 0.16, ease: 'easeOut' }}
                              className="group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1A1A20] border border-[#E5E7EB] dark:border-white/10 transition-colors"
                            >
                              <button
                                type="button"
                                onClick={() => onApplyUserPreset(preset)}
                                className="flex-1 min-w-0 text-left text-xs font-medium text-[#111214] dark:text-white truncate cursor-pointer"
                              >
                                {preset.name}
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteUserPreset(preset.id)}
                                aria-label={`Delete preset ${preset.name}`}
                                className="p-1 text-[#8A909B] dark:text-zinc-500 hover:text-[#DC2626] dark:hover:text-red-400 opacity-70 group-hover:opacity-100 transition-opacity cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </motion.div>
                          ))}
                        </AnimatePresence>
                      </div>
                    )}
                  </motion.div>

                  {/* Background Type Selector (Auto / Studio / Sky / Nature) */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-1.5 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#111214] dark:text-white">
                        Background Type
                      </span>
                      <span className="text-[11px] text-[#8A909B] dark:text-zinc-400 truncate">
                        {isAnalyzingScene
                          ? 'Refining subject…'
                          : params.bgMode === 'auto'
                            ? detectedScene === 'landscape-sky'
                              ? 'Auto: Sky & Horizon'
                              : detectedScene === 'studio'
                                ? 'Auto: Studio'
                                : 'Auto: Nature'
                            : params.bgMode === 'sky'
                              ? 'Sky & Clouds'
                              : params.bgMode === 'nature'
                                ? 'Complex / Nature'
                                : 'Uniform Studio'}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: 'auto', label: 'Auto' },
                          { id: 'studio', label: 'Studio' },
                          { id: 'sky', label: 'Sky' },
                          { id: 'nature', label: 'Nature' },
                        ] as Array<{ id: BackgroundSceneMode; label: string }>
                      ).map((opt) => {
                        const active = params.bgMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => onChangeBgMode(opt.id)}
                            className={`relative min-w-0 py-1.5 px-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer overflow-hidden ${
                              active
                                ? 'border-[#111214] dark:border-white text-[#FFFFFF] dark:text-[#09090B]'
                                : 'bg-[#F7F7F5] dark:bg-[#121216] border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:border-[#C5CAD3] dark:hover:border-white/30 dark:hover:text-white'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="studio-bgmode-active"
                                transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                                className="absolute inset-0 bg-[#111214] dark:bg-white"
                              />
                            )}
                            <span className="relative z-10 block truncate">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>

                  {/* Natural-Language Instruction Input & Quick Shortcuts */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.28, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-2.5 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                    <label
                      htmlFor="cleanup-instruction"
                      className="block text-xs font-semibold text-[#111214] dark:text-white"
                    >
                      Instructions
                    </label>

                    <form onSubmit={handleSubmitInstruction} className="relative">
                      <input
                        id="cleanup-instruction"
                        type="text"
                        value={instructionText}
                        onChange={(e) => onInstructionTextChange(e.target.value)}
                        placeholder="e.g. brighten 15%, pure white 1:1, sharpen"
                        className="w-full h-10 pl-3 pr-10 rounded-xl bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 focus:bg-[#FFFFFF] dark:focus:bg-[#16161C] focus:border-[#2563EB] dark:focus:border-white/45 focus:outline-none text-xs text-[#111214] dark:text-white placeholder:text-[#8A909B] dark:placeholder:text-zinc-500 transition-colors"
                      />
                      <button
                        type="submit"
                        disabled={!instructionText.trim()}
                        aria-label="Apply instruction"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg bg-gradient-to-b from-[#3B82F6] to-[#2563EB] hover:from-[#4F90FA] hover:to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] disabled:opacity-30 text-[#FFFFFF] flex items-center justify-center transition-all cursor-pointer disabled:cursor-not-allowed"
                      >
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </form>

                    <AnimatePresence initial={false}>
                      {instructionText.trim().length > 0 && (
                        <motion.p
                          key="live-parse-hint"
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.14 }}
                          className="text-[11px] text-[#646A73] dark:text-zinc-400 leading-relaxed overflow-hidden"
                        >
                          {liveParse.matched ? (
                            <>
                              <span className="font-medium text-[#2563EB] dark:text-sky-400">
                                Ready:{' '}
                              </span>
                              {liveParse.opsApplied.join(' · ')}
                            </>
                          ) : (
                            'Try "remove sky", "remove nature background", "pure white 1:1", "brighten 15%", or "sharpen".'
                          )}
                        </motion.p>
                      )}
                    </AnimatePresence>

                    {/* 4 Clean Built-in Quick Shortcuts */}
                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      {QUICK_ACTIONS.map((act) => (
                        <button
                          key={act.label}
                          type="button"
                          onClick={() => {
                            onInstructionTextChange(act.instruction);
                            onApplyInstruction(act.instruction);
                          }}
                          className="px-2.5 py-2 text-[11px] font-medium text-left text-[#3A3F47] dark:text-zinc-300 hover:text-[#111214] dark:hover:text-white bg-[#F7F7F5] dark:bg-[#121216] hover:bg-[#ECEEF2] dark:hover:bg-[#1B1B22] border border-transparent dark:border-white/10 rounded-lg transition-colors whitespace-nowrap truncate cursor-pointer"
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  </motion.div>

                  {/* Precision Click Tools */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.38, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-2 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#111214] dark:text-white">
                    Point &amp; Heal Tools
                  </span>
                  {markerCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearMarkers}
                      className="inline-flex items-center gap-1 text-[11px] text-[#DC2626] dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear ({markerCount})
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onActiveToolChange(activeTool === 'pin-bg' ? 'inspect' : 'pin-bg')
                    }
                    className={`min-w-0 inline-flex items-center justify-center gap-1 py-2 px-1.5 text-[11px] font-medium rounded-lg border transition-all cursor-pointer ${
                      activeTool === 'pin-bg'
                        ? 'bg-gradient-to-b from-rose-500 to-red-600 border-rose-400/70 text-[#FFFFFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                        : 'bg-[#F7F7F5] dark:bg-[#121216] border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:border-[#C5CAD3] dark:hover:border-white/30 dark:hover:text-white'
                    }`}
                  >
                    <MinusCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Remove Spot</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onActiveToolChange(activeTool === 'pin-fg' ? 'inspect' : 'pin-fg')
                    }
                    className={`min-w-0 inline-flex items-center justify-center gap-1 py-2 px-1.5 text-[11px] font-medium rounded-lg border transition-all cursor-pointer ${
                      activeTool === 'pin-fg'
                        ? 'bg-gradient-to-b from-[#3B82F6] to-[#2563EB] border-[#60A5FA]/70 text-[#FFFFFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                        : 'bg-[#F7F7F5] dark:bg-[#121216] border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:border-[#C5CAD3] dark:hover:border-white/30 dark:hover:text-white'
                    }`}
                  >
                    <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Keep Spot</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onActiveToolChange(activeTool === 'spot-heal' ? 'inspect' : 'spot-heal')
                    }
                    className={`min-w-0 inline-flex items-center justify-center gap-1 py-2 px-1.5 text-[11px] font-medium rounded-lg border transition-all cursor-pointer ${
                      activeTool === 'spot-heal'
                        ? 'bg-gradient-to-b from-amber-500 to-orange-600 border-amber-400/70 text-[#FFFFFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                        : 'bg-[#F7F7F5] dark:bg-[#121216] border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:border-[#C5CAD3] dark:hover:border-white/30 dark:hover:text-white'
                    }`}
                  >
                    <Bandage className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Spot Heal</span>
                  </button>
                </div>
                  </motion.div>

                  {/* Cutout Matting Precision */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.48, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-3 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                <span className="block text-xs font-semibold text-[#111214] dark:text-white">
                  Background Cutout Math
                </span>
                <SliderRow
                  label="Color Tolerance (Delta-E)"
                  value={params.tolerance}
                  min={5}
                  max={75}
                  onChange={(tolerance) =>
                    onUpdateParamsLive({ removeBg: true, tolerance }, 'Adjust Tolerance')
                  }
                />
                <SliderRow
                  label="Edge Barrier Protection"
                  value={params.edgeProtect}
                  min={0}
                  max={100}
                  suffix="%"
                  onChange={(edgeProtect) =>
                    onUpdateParamsLive({ removeBg: true, edgeProtect }, 'Adjust Edge Barrier')
                  }
                />
                <SliderRow
                  label="Edge Feather"
                  value={params.feather}
                  min={0}
                  max={6}
                  step={0.5}
                  suffix=" px"
                  onChange={(feather) =>
                    onUpdateParamsLive({ removeBg: true, feather }, 'Adjust Feather')
                  }
                />
                <SliderRow
                  label="Halo Defringe"
                  value={params.defringe}
                  min={0}
                  max={100}
                  suffix="%"
                  onChange={(defringe) =>
                    onUpdateParamsLive({ removeBg: true, defringe }, 'Adjust Defringe')
                  }
                />
                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs text-[#3A3F47] dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={params.clearHoles}
                      onChange={(e) =>
                        onCommitParams(
                          { clearHoles: e.target.checked },
                          e.target.checked ? 'Enable Clear Holes' : 'Disable Clear Holes'
                        )
                      }
                      className="accent-[#111214] dark:accent-white w-3.5 h-3.5 rounded cursor-pointer"
                    />
                    Clear enclosed holes (handles &amp; arches)
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#3A3F47] dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={params.morphClean}
                      onChange={(e) =>
                        onCommitParams(
                          { morphClean: e.target.checked },
                          e.target.checked ? 'Enable Stray Cleanup' : 'Disable Stray Cleanup'
                        )
                      }
                      className="accent-[#111214] dark:accent-white w-3.5 h-3.5 rounded cursor-pointer"
                    />
                    Remove stray edge fragments &amp; specks
                  </label>
                </div>

                {/* Custom Backdrop Hex */}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-xs font-medium text-[#3A3F47] dark:text-zinc-300">
                    Custom backdrop color
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={params.customBackdropHex}
                      onChange={(e) =>
                        onUpdateParamsLive(
                          {
                            removeBg: true,
                            backdrop: 'custom',
                            customBackdropHex: e.target.value.toUpperCase(),
                          },
                          'Custom Backdrop Color'
                        )
                      }
                      className="w-7 h-7 rounded border border-[#E5E7EB] dark:border-white/20 bg-transparent cursor-pointer"
                    />
                    <span className="font-mono text-[11px] text-[#646A73] dark:text-zinc-400">
                      {params.customBackdropHex}
                    </span>
                  </div>
                </div>
                  </motion.div>

                  {/* Contact Shadow Controls */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.58, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-3 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#111214] dark:text-white">
                    Contact Shadow
                  </span>
                  <label className="inline-flex items-center gap-2 text-xs text-[#3A3F47] dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={params.shadowEnabled}
                      onChange={(e) =>
                        onCommitParams(
                          {
                            removeBg: e.target.checked ? true : params.removeBg,
                            shadowEnabled: e.target.checked,
                          },
                          e.target.checked ? 'Add Soft Shadow' : 'Remove Shadow'
                        )
                      }
                      className="accent-[#111214] dark:accent-white w-3.5 h-3.5 rounded cursor-pointer"
                    />
                    Soft shadow
                  </label>
                </div>
                <AnimatePresence initial={false}>
                  {params.shadowEnabled && (
                    <motion.div
                      key="contact-shadow-controls"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="space-y-3 pt-1">
                      <SliderRow
                        label="Shadow Opacity"
                        value={params.shadowOpacity}
                        min={5}
                        max={80}
                        suffix="%"
                        onChange={(shadowOpacity) =>
                          onUpdateParamsLive({ shadowOpacity }, 'Adjust Shadow Opacity')
                        }
                      />
                      <SliderRow
                        label="Shadow Softness"
                        value={params.shadowBlur}
                        min={4}
                        max={44}
                        onChange={(shadowBlur) =>
                          onUpdateParamsLive({ shadowBlur }, 'Adjust Shadow Softness')
                        }
                      />
                      <SliderRow
                        label="Vertical Offset"
                        value={params.shadowOffsetY}
                        min={-10}
                        max={25}
                        onChange={(shadowOffsetY) =>
                          onUpdateParamsLive({ shadowOffsetY }, 'Adjust Shadow Offset')
                        }
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
                  </motion.div>

                  {/* Lighting & Photometric Cleanup */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.68, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-3 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#111214] dark:text-white">
                    Lighting &amp; Color
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#3A3F47] dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={params.autoWhiteBalance}
                      onChange={(e) =>
                        onCommitParams(
                          { autoWhiteBalance: e.target.checked },
                          e.target.checked ? 'Enable Auto White Balance' : 'Disable Auto WB'
                        )
                      }
                      className="accent-[#111214] dark:accent-white w-3.5 h-3.5 rounded cursor-pointer"
                    />
                    Auto WB
                  </label>
                </div>
                <SliderRow
                  label="White Sweep Brighten"
                  value={params.pureWhiteSweep}
                  min={0}
                  max={100}
                  suffix="%"
                  onChange={(pureWhiteSweep) =>
                    onUpdateParamsLive({ pureWhiteSweep }, 'Adjust White Sweep')
                  }
                />
                <SliderRow
                  label="Exposure"
                  value={params.exposure}
                  min={-50}
                  max={50}
                  onChange={(exposure) => onUpdateParamsLive({ exposure }, 'Adjust Exposure')}
                />
                <SliderRow
                  label="Contrast"
                  value={params.contrast}
                  min={-40}
                  max={50}
                  onChange={(contrast) => onUpdateParamsLive({ contrast }, 'Adjust Contrast')}
                />
                <SliderRow
                  label="Highlights"
                  value={params.highlights}
                  min={-50}
                  max={50}
                  onChange={(highlights) =>
                    onUpdateParamsLive({ highlights }, 'Adjust Highlights')
                  }
                />
                <SliderRow
                  label="Shadows"
                  value={params.shadows}
                  min={-50}
                  max={50}
                  onChange={(shadows) => onUpdateParamsLive({ shadows }, 'Adjust Shadows')}
                />
                <SliderRow
                  label="Warmth"
                  value={params.temperature}
                  min={-50}
                  max={50}
                  onChange={(temperature) =>
                    onUpdateParamsLive({ temperature }, 'Adjust Warmth')
                  }
                />
                <SliderRow
                  label="Saturation"
                  value={params.saturation}
                  min={-100}
                  max={50}
                  onChange={(saturation) =>
                    onUpdateParamsLive({ saturation }, 'Adjust Saturation')
                  }
                />
                <SliderRow
                  label="Sharpen"
                  value={params.sharpen}
                  min={0}
                  max={100}
                  suffix="%"
                  onChange={(sharpen) => onUpdateParamsLive({ sharpen }, 'Adjust Sharpen')}
                />
                <SliderRow
                  label="Dust Despeckle"
                  value={params.despeckle}
                  min={0}
                  max={100}
                  suffix="%"
                  onChange={(despeckle) =>
                    onUpdateParamsLive({ despeckle }, 'Adjust Despeckle')
                  }
                />
                  </motion.div>

                  {/* Framing & Transform */}
                  <motion.div
                    initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
                    animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                    transition={{ duration: 0.55, delay: 0.78, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-3 pt-4 border-t border-[#E5E7EB] dark:border-white/10"
                  >
                <span className="block text-xs font-semibold text-[#111214] dark:text-white">
                  Framing &amp; Transform
                </span>
                <SliderRow
                  label="Product Frame Fill"
                  value={Math.round(params.fillRatio * 100)}
                  min={55}
                  max={95}
                  suffix="%"
                  onChange={(pct) =>
                    onUpdateParamsLive({ fillRatio: pct / 100 }, 'Adjust Frame Fill')
                  }
                />
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-[#3A3F47] dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={params.autoCenter}
                      onChange={(e) =>
                        onCommitParams(
                          { autoCenter: e.target.checked },
                          e.target.checked ? 'Enable Auto-Center' : 'Disable Auto-Center'
                        )
                      }
                      className="accent-[#111214] dark:accent-white w-3.5 h-3.5 rounded cursor-pointer"
                    />
                    Auto-center cutout
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        onCommitParams(
                          { rotateDeg: (params.rotateDeg - 90) % 360 },
                          'Rotate Left'
                        )
                      }
                      title="Rotate 90° left"
                      className="p-1.5 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:text-[#111214] dark:hover:text-white cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onCommitParams(
                          { rotateDeg: (params.rotateDeg + 90) % 360 },
                          'Rotate Right'
                        )
                      }
                      title="Rotate 90° right"
                      className="p-1.5 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:text-[#111214] dark:hover:text-white cursor-pointer"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onCommitParams({ flipH: !params.flipH }, 'Flip Horizontal')
                      }
                      title="Flip horizontally"
                      className={`p-1.5 rounded-lg border cursor-pointer ${
                        params.flipH
                          ? 'bg-[#111214] dark:bg-white border-[#111214] dark:border-white text-[#FFFFFF] dark:text-[#09090B]'
                          : 'bg-[#F7F7F5] dark:bg-[#121216] border-[#E5E7EB] dark:border-white/12 text-[#3A3F47] dark:text-zinc-300 hover:text-[#111214] dark:hover:text-white'
                      }`}
                    >
                      <FlipHorizontal2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                  </motion.div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        </SpotlightCard>
      </motion.div>
    </motion.div>
  );
};
