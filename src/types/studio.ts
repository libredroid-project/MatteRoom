export type MarketplaceAspect = 'original' | '1:1' | '3:4' | '4:3' | '16:9' | '9:16';

export type ExportResolution = 'original' | '512' | '1K' | '2K' | '4K' | 'custom';

export type ExportFormat = 'png-transparent' | 'png' | 'jpeg';

export type BackdropMode =
  | 'transparent'
  | 'pure-white'
  | 'warm-stone'
  | 'cool-studio'
  | 'charcoal'
  | 'custom';

export type StageViewMode = 'result' | 'side-by-side' | 'split' | 'original';

export type StageBackdropPreview = 'checker' | 'dark' | 'white' | 'stone';

export type CanvasTool =
  | 'inspect'
  | 'keep-region'
  | 'smart-keep'
  | 'pin-bg'
  | 'pin-fg'
  | 'spot-heal';

export type InspectorTab = 'instruct' | 'refine' | 'export';

export interface PinSeed {
  id: string;
  x: number; // normalized 0..1 on source image
  y: number; // normalized 0..1 on source image
  kind: 'bg' | 'fg';
}

export interface HealSpot {
  id: string;
  x: number; // normalized 0..1 on source image
  y: number; // normalized 0..1 on source image
  radius: number; // normalized fraction of min(width, height)
}

export interface KeepRegion {
  x: number; // normalized 0..1 left
  y: number; // normalized 0..1 top
  width: number; // normalized 0..1 width
  height: number; // normalized 0..1 height
}

export interface SmartKeepLoop {
  id: string;
  points: Array<{ x: number; y: number }>; // normalized 0..1 closed loop points
}

export interface ViewportTransform {
  subW: number;
  subH: number;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
  outW: number;
  outH: number;
}

export type BackgroundSceneMode = 'auto' | 'studio' | 'sky' | 'nature';

export type DetectedSceneKind = 'studio' | 'landscape-sky' | 'nature-subject' | 'cluttered-subject';

export interface SemanticSceneHint {
  sceneType: DetectedSceneKind;
  subjectLabel: string;
  backgroundLabel: string;
  borderIsForeground: {
    top: boolean;
    bottom: boolean;
    left: boolean;
    right: boolean;
  };
  foregroundPolygons: Array<Array<{ x: number; y: number }>>;
  foregroundPoints: Array<{ x: number; y: number }>;
  backgroundPoints: Array<{ x: number; y: number }>;
}

export interface MathPipelineParams {
  // Background extraction & matting
  removeBg: boolean;
  bgMode: BackgroundSceneMode;
  semanticHint: SemanticSceneHint | null;
  tolerance: number; // 5..85 (CIELAB Delta-E scale)
  edgeProtect: number; // 0..100 (Sobel gradient barrier strength)
  feather: number; // 0..8 px soft alpha ramp
  defringe: number; // 0..100 edge color spill decontamination
  clearHoles: boolean; // clear interior holes matching background (handles, arches)
  morphClean: boolean; // 3x3 morphological island/pinhole cleanup
  pins: PinSeed[];

  // Spatial Keep Region (everything outside is ALWAYS deleted)
  keepRegion: KeepRegion | null;

  // Smart Circle-to-Keep loops (auto-detects circled item and locks it to stay)
  smartKeepLoops: SmartKeepLoop[];

  // Backdrop replacement & white sweep blowout
  backdrop: BackdropMode;
  customBackdropHex: string;
  pureWhiteSweep: number; // 0..100 lifts off-white sweep to #FFFFFF while keeping natural shadow

  // Ground contact shadow synthesis (used when removeBg is true)
  shadowEnabled: boolean;
  shadowOpacity: number; // 0..100
  shadowBlur: number; // 4..48
  shadowOffsetY: number; // -10..30

  // Photometric cleanup
  autoWhiteBalance: boolean;
  exposure: number; // -100..100
  contrast: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  temperature: number; // -100..100
  saturation: number; // -100..100
  sharpen: number; // 0..100
  despeckle: number; // 0..100 (3x3 median impulse dust removal)

  // Geometry & marketplace framing
  aspectRatio: MarketplaceAspect;
  autoCenter: boolean;
  fillRatio: number; // 0.55..0.95 (Amazon standard = 0.85)
  rotateDeg: number; // -180..180
  flipH: boolean;

  // Local math spot healing
  healSpots: HealSpot[];
}

export type PortablePresetParams = Omit<
  MathPipelineParams,
  'pins' | 'healSpots' | 'keepRegion' | 'smartKeepLoops' | 'semanticHint'
>;

export interface UserPreset {
  id: string;
  name: string;
  createdAt: number;
  params: PortablePresetParams;
}

export interface HistoryEntry {
  id: string;
  label: string;
  params: MathPipelineParams;
  timestamp: number;
}

export interface ExportQueueItem {
  id: string;
  historyId: string;
  label: string;
  productTitle: string;
  sourceUrl: string;
  params: MathPipelineParams;
  resolution: ExportResolution;
  customWidth?: number;
  customHeight?: number;
  format: ExportFormat;
  thumbnailUrl?: string;
  addedAt: number;
}

export interface ParsedInstructionResult {
  matched: boolean;
  summary: string;
  opsApplied: string[];
  patch: Partial<MathPipelineParams>;
  isReset?: boolean;
  unsupportedHints: string[];
}

export interface SampleProduct {
  id: string;
  title: string;
  category: string;
  src: string;
  description: string;
  highlightNote: string;
  suggestedPrompts: string[];
  defaultParamsHint?: Partial<MathPipelineParams>;
}

export interface CachedPhotoItem {
  id: string;
  title: string;
  objectUrl: string;
  thumbDataUrl: string;
  width: number;
  height: number;
  source: 'paste' | 'drop' | 'upload';
  createdAt: number;
  expiresAt: number;
  params: MathPipelineParams;
}

export const DEFAULT_MATH_PARAMS: MathPipelineParams = {
  removeBg: false,
  bgMode: 'auto',
  semanticHint: null,
  tolerance: 20,
  edgeProtect: 58,
  feather: 1.5,
  defringe: 65,
  clearHoles: true,
  morphClean: true,
  pins: [],

  keepRegion: null,
  smartKeepLoops: [],

  backdrop: 'transparent',
  customBackdropHex: '#F3EFE8',
  pureWhiteSweep: 0,

  shadowEnabled: false,
  shadowOpacity: 32,
  shadowBlur: 18,
  shadowOffsetY: 6,

  autoWhiteBalance: false,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  temperature: 0,
  saturation: 0,
  sharpen: 0,
  despeckle: 0,

  aspectRatio: 'original',
  autoCenter: true,
  fillRatio: 0.84,
  rotateDeg: 0,
  flipH: false,

  healSpots: [],
};

export function cloneMathParams(p: MathPipelineParams): MathPipelineParams {
  return {
    ...p,
    semanticHint: p.semanticHint
      ? {
          ...p.semanticHint,
          borderIsForeground: { ...p.semanticHint.borderIsForeground },
          foregroundPolygons: p.semanticHint.foregroundPolygons.map((poly) =>
            poly.map((pt) => ({ ...pt }))
          ),
          foregroundPoints: p.semanticHint.foregroundPoints.map((pt) => ({ ...pt })),
          backgroundPoints: p.semanticHint.backgroundPoints.map((pt) => ({ ...pt })),
        }
      : null,
    pins: p.pins.map((pin) => ({ ...pin })),
    healSpots: p.healSpots.map((spot) => ({ ...spot })),
    keepRegion: p.keepRegion ? { ...p.keepRegion } : null,
    smartKeepLoops: p.smartKeepLoops.map((loop) => ({
      id: loop.id,
      points: loop.points.map((pt) => ({ ...pt })),
    })),
  };
}

export function extractPortableParams(p: MathPipelineParams): PortablePresetParams {
  const {
    pins: _p,
    healSpots: _h,
    keepRegion: _k,
    smartKeepLoops: _s,
    semanticHint: _sh,
    ...portable
  } = p;
  return { ...portable };
}
