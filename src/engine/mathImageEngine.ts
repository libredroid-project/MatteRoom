import {
  BackdropMode,
  DetectedSceneKind,
  ExportFormat,
  ExportResolution,
  MarketplaceAspect,
  MathPipelineParams,
  SmartKeepLoop,
  ViewportTransform,
} from '../types/studio';
import {
  classifyImageScene,
  computeComplexNatureMask,
  computeSkyHorizonMask,
  detectSceneCategoryFromRgba,
  SceneMaskResult,
} from './sceneMatting';

// Precomputed sRGB [0..255] -> linear [0..1] lookup table for fast CIELAB conversion
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Precomputed cubic-root lookup table for fast, exact CIELAB f(t) conversion
const LAB_LUT_SIZE = 4096;
const LAB_LUT_MAX = 1.05;
const LAB_LUT_SCALE = LAB_LUT_SIZE / LAB_LUT_MAX;
const LAB_F_LUT = new Float32Array(LAB_LUT_SIZE + 2);
for (let i = 0; i <= LAB_LUT_SIZE + 1; i++) {
  const t = i / LAB_LUT_SCALE;
  LAB_F_LUT[i] = t > 0.008856451679035631 ? Math.cbrt(t) : 7.787037037037037 * t + 16 / 116;
}

function labF(t: number): number {
  if (t <= 0) return 16 / 116;
  if (t < LAB_LUT_MAX) {
    const f = t * LAB_LUT_SCALE;
    const idx = f | 0;
    return LAB_F_LUT[idx] + (LAB_F_LUT[idx + 1] - LAB_F_LUT[idx]) * (f - idx);
  }
  return Math.cbrt(t);
}

function rgbToLab(r: number, g: number, b: number, out: Float32Array, idx: number): void {
  const rl = SRGB_TO_LINEAR[r];
  const gl = SRGB_TO_LINEAR[g];
  const bl = SRGB_TO_LINEAR[b];

  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) * 1.0521110608435827;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) * 0.9184170164304804;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  out[idx] = 116 * fy - 16;
  out[idx + 1] = 500 * (fx - fy);
  out[idx + 2] = 200 * (fy - fz);
}

function weightedLabDist(
  l1: number,
  a1: number,
  b1: number,
  l2: number,
  a2: number,
  b2: number
): number {
  const dl = (l1 - l2) * 0.65;
  const da = (a1 - a2) * 2.2;
  const db = (b1 - b2) * 2.2;
  return Math.sqrt(dl * dl + da * da + db * db);
}

interface LabCluster {
  l: number;
  a: number;
  b: number;
  r: number;
  g: number;
  bl: number;
  count: number;
  weight: number;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function computeTargetDimensions(
  srcW: number,
  srcH: number,
  aspect: MarketplaceAspect,
  resolution: ExportResolution,
  previewMaxDim?: number,
  customWidth?: number,
  customHeight?: number
): { width: number; height: number } {
  if (resolution === 'custom' && customWidth && customHeight) {
    let w = Math.max(16, Math.min(8192, Math.round(customWidth)));
    let h = Math.max(16, Math.min(8192, Math.round(customHeight)));
    if (previewMaxDim && Math.max(w, h) > previewMaxDim) {
      const s = previewMaxDim / Math.max(w, h);
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
    }
    return { width: w, height: h };
  }

  let targetRatio = srcW / Math.max(1, srcH);
  if (aspect === '1:1') targetRatio = 1;
  else if (aspect === '3:4') targetRatio = 3 / 4;
  else if (aspect === '4:3') targetRatio = 4 / 3;
  else if (aspect === '16:9') targetRatio = 16 / 9;
  else if (aspect === '9:16') targetRatio = 9 / 16;

  let maxSide = Math.max(srcW, srcH);
  if (resolution === '512') maxSide = 512;
  else if (resolution === '1K') maxSide = 1024;
  else if (resolution === '2K') maxSide = 2048;
  else if (resolution === '4K') maxSide = 4096;

  if (previewMaxDim && maxSide > previewMaxDim) {
    maxSide = previewMaxDim;
  }

  let width: number;
  let height: number;
  if (targetRatio >= 1) {
    width = Math.round(maxSide);
    height = Math.max(1, Math.round(maxSide / targetRatio));
  } else {
    height = Math.round(maxSide);
    width = Math.max(1, Math.round(maxSide * targetRatio));
  }

  return { width, height };
}

function samplePatchLab(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  w: number,
  h: number,
  px: number,
  py: number,
  halfRadius = 2
): LabCluster {
  let sl = 0;
  let sa = 0;
  let sb = 0;
  let sr = 0;
  let sg = 0;
  let sbl = 0;
  let n = 0;
  const x0 = Math.max(0, px - halfRadius);
  const x1 = Math.min(w - 1, px + halfRadius);
  const y0 = Math.max(0, py - halfRadius);
  const y1 = Math.min(h - 1, py + halfRadius);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const p = y * w + x;
      const li = p * 3;
      const di = p * 4;
      sl += labBuf[li];
      sa += labBuf[li + 1];
      sb += labBuf[li + 2];
      sr += data[di];
      sg += data[di + 1];
      sbl += data[di + 2];
      n++;
    }
  }
  const inv = 1 / Math.max(1, n);
  return {
    l: sl * inv,
    a: sa * inv,
    b: sb * inv,
    r: sr * inv,
    g: sg * inv,
    bl: sbl * inv,
    count: n,
    weight: 1,
  };
}

function runLabKMeans(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  indices: number[],
  k: number
): LabCluster[] {
  if (indices.length === 0) return [];
  const numK = Math.min(k, indices.length);
  const centroids: LabCluster[] = [];
  for (let i = 0; i < numK; i++) {
    const p = indices[Math.floor((i * indices.length) / numK)];
    const li = p * 3;
    const di = p * 4;
    centroids.push({
      l: labBuf[li],
      a: labBuf[li + 1],
      b: labBuf[li + 2],
      r: data[di],
      g: data[di + 1],
      bl: data[di + 2],
      count: 1,
      weight: 0,
    });
  }

  for (let iter = 0; iter < 5; iter++) {
    const sums = centroids.map(() => ({ l: 0, a: 0, b: 0, r: 0, g: 0, bl: 0, count: 0 }));
    for (let s = 0; s < indices.length; s++) {
      const p = indices[s];
      const li = p * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];

      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = weightedLabDist(l, a, b, centroids[c].l, centroids[c].a, centroids[c].b);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      const di = p * 4;
      const bucket = sums[best];
      bucket.l += l;
      bucket.a += a;
      bucket.b += b;
      bucket.r += data[di];
      bucket.g += data[di + 1];
      bucket.bl += data[di + 2];
      bucket.count++;
    }

    for (let c = 0; c < centroids.length; c++) {
      const b = sums[c];
      if (b.count > 0) {
        centroids[c] = {
          l: b.l / b.count,
          a: b.a / b.count,
          b: b.b / b.count,
          r: b.r / b.count,
          g: b.g / b.count,
          bl: b.bl / b.count,
          count: b.count,
          weight: b.count / indices.length,
        };
      }
    }
  }

  return centroids.filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
}

interface BackgroundField {
  l: Float32Array;
  a: Float32Array;
  b: Float32Array;
  r: Uint8Array;
  g: Uint8Array;
  bl: Uint8Array;
  bgLumaNoise: number;
  bgGradFloor: number;
  maxBorderL: number;
}

function medianOfSorted(vals: number[]): number {
  if (vals.length === 0) return 0;
  vals.sort((x, y) => x - y);
  return vals[vals.length >> 1];
}

function smoothProfile1D(
  srcL: Float32Array,
  srcA: Float32Array,
  srcB: Float32Array,
  srcR: Float32Array,
  srcG: Float32Array,
  srcBl: Float32Array,
  len: number
): void {
  // 1. Identify dominant border color (median across profile) to reject any object touching an edge
  const allL: number[] = [];
  const allA: number[] = [];
  const allB: number[] = [];
  for (let i = 0; i < len; i++) {
    allL.push(srcL[i]);
    allA.push(srcA[i]);
    allB.push(srcB[i]);
  }
  const medL = medianOfSorted(allL);
  const medA = medianOfSorted(allA);
  const medB = medianOfSorted(allB);

  // Compute adaptive outlier threshold from median absolute deviation along this border
  const devs: number[] = [];
  for (let i = 0; i < len; i++) {
    devs.push(weightedLabDist(srcL[i], srcA[i], srcB[i], medL, medA, medB));
  }
  const mad = medianOfSorted(devs);
  const outlierThresh = Math.max(16, mad * 3.8 + 8);

  const valid = new Uint8Array(len);
  let validCount = 0;
  for (let i = 0; i < len; i++) {
    const d = weightedLabDist(srcL[i], srcA[i], srcB[i], medL, medA, medB);
    if (d <= outlierThresh) {
      valid[i] = 1;
      validCount++;
    }
  }

  // Linearly interpolate across any outlier bins (e.g. product touching an edge)
  if (validCount > 0 && validCount < len) {
    for (let i = 0; i < len; i++) {
      if (valid[i]) continue;
      let left = i - 1;
      while (left >= 0 && !valid[left]) left--;
      let right = i + 1;
      while (right < len && !valid[right]) right++;
      if (left >= 0 && right < len) {
        const t = (i - left) / (right - left);
        srcL[i] = srcL[left] * (1 - t) + srcL[right] * t;
        srcA[i] = srcA[left] * (1 - t) + srcA[right] * t;
        srcB[i] = srcB[left] * (1 - t) + srcB[right] * t;
        srcR[i] = srcR[left] * (1 - t) + srcR[right] * t;
        srcG[i] = srcG[left] * (1 - t) + srcG[right] * t;
        srcBl[i] = srcBl[left] * (1 - t) + srcBl[right] * t;
      } else if (left >= 0) {
        srcL[i] = srcL[left];
        srcA[i] = srcA[left];
        srcB[i] = srcB[left];
        srcR[i] = srcR[left];
        srcG[i] = srcG[left];
        srcBl[i] = srcBl[left];
      } else if (right < len) {
        srcL[i] = srcL[right];
        srcA[i] = srcA[right];
        srcB[i] = srcB[right];
        srcR[i] = srcR[right];
        srcG[i] = srcG[right];
        srcBl[i] = srcBl[right];
      }
    }
  }

  // 2. Gentle 5-tap box smoothing to eliminate JPEG grain while keeping studio light gradients intact
  const tmpL = new Float32Array(srcL);
  const tmpA = new Float32Array(srcA);
  const tmpB = new Float32Array(srcB);
  const tmpR = new Float32Array(srcR);
  const tmpG = new Float32Array(srcG);
  const tmpBl = new Float32Array(srcBl);
  for (let i = 0; i < len; i++) {
    let sl = 0,
      sa = 0,
      sb = 0,
      sr = 0,
      sg = 0,
      sbl = 0,
      cnt = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = Math.max(0, Math.min(len - 1, i + k));
      sl += tmpL[idx];
      sa += tmpA[idx];
      sb += tmpB[idx];
      sr += tmpR[idx];
      sg += tmpG[idx];
      sbl += tmpBl[idx];
      cnt++;
    }
    srcL[i] = sl / cnt;
    srcA[i] = sa / cnt;
    srcB[i] = sb / cnt;
    srcR[i] = sr / cnt;
    srcG[i] = sg / cnt;
    srcBl[i] = sbl / cnt;
  }
}

/**
 * Builds a smooth 2D spatially-varying Coons-patch background surface model from all 4 image borders.
 * Accurately tracks directional studio light gradients, vignettes, and horizon transitions
 * without letting far-away darker/brighter corners erode objects on the opposite side of the photo.
 */
function buildBackgroundField(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  w: number,
  h: number
): BackgroundField {
  const n = w * h;
  const bins = 36;
  const insetX = Math.max(2, Math.min(8, Math.floor(w * 0.012)));
  const insetY = Math.max(2, Math.min(8, Math.floor(h * 0.012)));

  // Detect if the very bottom strip is a narrow table/frame edge (e.g. wood edge along bottom 2%):
  // compare bottom row at insetY against row at 5.5% height relative to lower left/right borders.
  const altBotY = Math.max(insetY, h - 1 - Math.max(insetY + 4, Math.floor(h * 0.055)));
  const rawBotY = h - 1 - insetY;
  const sideRefY = Math.max(insetY, Math.floor(h * 0.86));
  const leftLow = samplePatchLab(data, labBuf, w, h, insetX + 2, sideRefY, 3);
  const rightLow = samplePatchLab(data, labBuf, w, h, w - 1 - insetX - 2, sideRefY, 3);
  const midSideL = (leftLow.l + rightLow.l) * 0.5;
  const midSideA = (leftLow.a + rightLow.a) * 0.5;
  const midSideB = (leftLow.b + rightLow.b) * 0.5;

  let rawBotDiff = 0;
  let altBotDiff = 0;
  let botCheckCount = 0;
  for (let k = 1; k <= 5; k++) {
    const sx = Math.round((w * k) / 6);
    const pRaw = samplePatchLab(data, labBuf, w, h, sx, rawBotY, 2);
    const pAlt = samplePatchLab(data, labBuf, w, h, sx, altBotY, 2);
    rawBotDiff += weightedLabDist(pRaw.l, pRaw.a, pRaw.b, midSideL, midSideA, midSideB);
    altBotDiff += weightedLabDist(pAlt.l, pAlt.a, pAlt.b, midSideL, midSideA, midSideB);
    botCheckCount++;
  }
  const useAltBottom = rawBotDiff / Math.max(1, botCheckCount) > altBotDiff / Math.max(1, botCheckCount) + 6;
  const botSampleY = useAltBottom ? altBotY : rawBotY;

  const allocEdge = () => ({
    l: new Float32Array(bins),
    a: new Float32Array(bins),
    b: new Float32Array(bins),
    r: new Float32Array(bins),
    g: new Float32Array(bins),
    bl: new Float32Array(bins),
  });

  const topE = allocEdge();
  const botE = allocEdge();
  const leftE = allocEdge();
  const rightE = allocEdge();

  const topG = new Float32Array(bins);
  const botG = new Float32Array(bins);
  const leftG = new Float32Array(bins);
  const rightG = new Float32Array(bins);

  const borderGrads: number[] = [];

  for (let i = 0; i < bins; i++) {
    const t = i / (bins - 1);
    const sx = Math.max(insetX, Math.min(w - 1 - insetX, Math.round(insetX + t * (w - 1 - insetX * 2))));
    const sy = Math.max(insetY, Math.min(botSampleY, Math.round(insetY + t * (botSampleY - insetY))));

    const pTop = samplePatchLab(data, labBuf, w, h, sx, insetY, 2);
    topE.l[i] = pTop.l;
    topE.a[i] = pTop.a;
    topE.b[i] = pTop.b;
    topE.r[i] = pTop.r;
    topE.g[i] = pTop.g;
    topE.bl[i] = pTop.bl;
    topG[i] = gradMap[insetY * w + sx];

    const pBot = samplePatchLab(data, labBuf, w, h, sx, botSampleY, 2);
    botE.l[i] = pBot.l;
    botE.a[i] = pBot.a;
    botE.b[i] = pBot.b;
    botE.r[i] = pBot.r;
    botE.g[i] = pBot.g;
    botE.bl[i] = pBot.bl;
    botG[i] = gradMap[botSampleY * w + sx];

    const pLeft = samplePatchLab(data, labBuf, w, h, insetX, sy, 2);
    leftE.l[i] = pLeft.l;
    leftE.a[i] = pLeft.a;
    leftE.b[i] = pLeft.b;
    leftE.r[i] = pLeft.r;
    leftE.g[i] = pLeft.g;
    leftE.bl[i] = pLeft.bl;
    leftG[i] = gradMap[sy * w + insetX];

    const pRight = samplePatchLab(data, labBuf, w, h, w - 1 - insetX, sy, 2);
    rightE.l[i] = pRight.l;
    rightE.a[i] = pRight.a;
    rightE.b[i] = pRight.b;
    rightE.r[i] = pRight.r;
    rightE.g[i] = pRight.g;
    rightE.bl[i] = pRight.bl;
    rightG[i] = gradMap[sy * w + (w - 1 - insetX)];
  }

  // Outlier-Resistant Border Sanitization:
  // If subjects touch the bottom edge (portraits, anime groups, half-body shots) or clip parts of the
  // top/side edges, find the dominant smooth backdrop color across the 4 borders and interpolate across
  // foreground-occluded border bins so the Coons patch never gets polluted by foreground clothes/hair!
  // Smooth studio floors / cyclorama gradients with low intra-edge spread stay 100% untouched.
  const allEdges = [
    { edge: topE, grad: topG },
    { edge: botE, grad: botG },
    { edge: leftE, grad: leftG },
    { edge: rightE, grad: rightG },
  ];

  type BorderSample = { l: number; a: number; b: number; r: number; g: number; bl: number; grad: number };
  const smoothCands: BorderSample[] = [];
  const allCands: BorderSample[] = [];
  for (const { edge, grad } of allEdges) {
    for (let i = 0; i < bins; i++) {
      const s: BorderSample = {
        l: edge.l[i],
        a: edge.a[i],
        b: edge.b[i],
        r: edge.r[i],
        g: edge.g[i],
        bl: edge.bl[i],
        grad: grad[i],
      };
      allCands.push(s);
      if (grad[i] <= 0.20) smoothCands.push(s);
    }
  }
  const modePool = smoothCands.length >= 16 ? smoothCands : allCands;

  let bestIdx = 0;
  let bestCount = -1;
  for (let i = 0; i < modePool.length; i++) {
    const ci = modePool[i];
    let cnt = 0;
    for (let j = 0; j < modePool.length; j++) {
      const cj = modePool[j];
      if (weightedLabDist(ci.l, ci.a, ci.b, cj.l, cj.a, cj.b) <= 14) cnt++;
    }
    if (cnt > bestCount) {
      bestCount = cnt;
      bestIdx = i;
    }
  }

  const seedMode = modePool[bestIdx];
  let domL = 0;
  let domA = 0;
  let domB = 0;
  let domR = 0;
  let domG = 0;
  let domBl = 0;
  let domCnt = 0;
  for (let j = 0; j < modePool.length; j++) {
    const cj = modePool[j];
    if (weightedLabDist(seedMode.l, seedMode.a, seedMode.b, cj.l, cj.a, cj.b) <= 14) {
      domL += cj.l;
      domA += cj.a;
      domB += cj.b;
      domR += cj.r;
      domG += cj.g;
      domBl += cj.bl;
      domCnt++;
    }
  }
  if (domCnt > 0) {
    domL /= domCnt;
    domA /= domCnt;
    domB /= domCnt;
    domR /= domCnt;
    domG /= domCnt;
    domBl /= domCnt;
  }

  const domInlierFrac = domCnt / Math.max(1, allCands.length);
  const sanitizeEdge = (
    edge: ReturnType<typeof allocEdge>,
    grad: Float32Array,
    fallbackStart?: { l: number; a: number; b: number; r: number; g: number; bl: number },
    fallbackEnd?: { l: number; a: number; b: number; r: number; g: number; bl: number }
  ): Uint8Array => {
    const valid = new Uint8Array(bins);
    if (domInlierFrac < 0.28) {
      valid.fill(1);
      return valid;
    }

    // Measure edge smoothness & coherence on its own (preserves genuine smooth studio floors/gradients)
    let mL = 0;
    let mA = 0;
    let mB = 0;
    let gSum = 0;
    for (let i = 0; i < bins; i++) {
      mL += edge.l[i];
      mA += edge.a[i];
      mB += edge.b[i];
      gSum += grad[i];
    }
    mL /= bins;
    mA /= bins;
    mB /= bins;
    const meanEdgeG = gSum / bins;
    let varSum = 0;
    for (let i = 0; i < bins; i++) {
      const dl = edge.l[i] - mL;
      const da = edge.a[i] - mA;
      const db = edge.b[i] - mB;
      varSum += dl * dl + (da * da + db * db) * 2.0;
    }
    const edgeSpread = Math.sqrt(varSum / bins);
    const chromaDiffToDom = Math.hypot(mA - domA, mB - domB);

    if (edgeSpread <= 11 && meanEdgeG <= 0.075 && chromaDiffToDom <= 8.5) {
      valid.fill(1);
      return valid;
    }

    let validCount = 0;
    for (let i = 0; i < bins; i++) {
      const d = weightedLabDist(edge.l[i], edge.a[i], edge.b[i], domL, domA, domB);
      if ((d <= 16 && grad[i] <= 0.22) || d <= 10) {
        valid[i] = 1;
        validCount++;
      }
    }

    if (validCount === bins) return valid;

    if (validCount >= Math.max(2, Math.floor(bins * 0.18))) {
      // Interpolate occluded foreground bins linearly between clean backdrop bins on this edge
      let firstV = -1;
      let lastV = -1;
      for (let i = 0; i < bins; i++) {
        if (valid[i]) {
          if (firstV === -1) firstV = i;
          lastV = i;
        }
      }
      for (let i = 0; i < bins; i++) {
        if (valid[i]) continue;
        if (i < firstV) {
          edge.l[i] = edge.l[firstV];
          edge.a[i] = edge.a[firstV];
          edge.b[i] = edge.b[firstV];
          edge.r[i] = edge.r[firstV];
          edge.g[i] = edge.g[firstV];
          edge.bl[i] = edge.bl[firstV];
        } else if (i > lastV) {
          edge.l[i] = edge.l[lastV];
          edge.a[i] = edge.a[lastV];
          edge.b[i] = edge.b[lastV];
          edge.r[i] = edge.r[lastV];
          edge.g[i] = edge.g[lastV];
          edge.bl[i] = edge.bl[lastV];
        } else {
          let lo = i - 1;
          while (lo > firstV && !valid[lo]) lo--;
          let hi = i + 1;
          while (hi < lastV && !valid[hi]) hi++;
          const frac = (i - lo) / Math.max(1, hi - lo);
          edge.l[i] = edge.l[lo] * (1 - frac) + edge.l[hi] * frac;
          edge.a[i] = edge.a[lo] * (1 - frac) + edge.a[hi] * frac;
          edge.b[i] = edge.b[lo] * (1 - frac) + edge.b[hi] * frac;
          edge.r[i] = edge.r[lo] * (1 - frac) + edge.r[hi] * frac;
          edge.g[i] = edge.g[lo] * (1 - frac) + edge.g[hi] * frac;
          edge.bl[i] = edge.bl[lo] * (1 - frac) + edge.bl[hi] * frac;
        }
      }
    } else {
      // Entire edge is heavily occluded by foreground (e.g. subjects standing across the whole bottom):
      // reconstruct smoothly from clean adjacent corner/side anchors or dominant backdrop.
      const sPt = fallbackStart ?? { l: domL, a: domA, b: domB, r: domR, g: domG, bl: domBl };
      const ePt = fallbackEnd ?? { l: domL, a: domA, b: domB, r: domR, g: domG, bl: domBl };
      for (let i = 0; i < bins; i++) {
        const frac = i / (bins - 1);
        edge.l[i] = sPt.l * (1 - frac) + ePt.l * frac;
        edge.a[i] = sPt.a * (1 - frac) + ePt.a * frac;
        edge.b[i] = sPt.b * (1 - frac) + ePt.b * frac;
        edge.r[i] = sPt.r * (1 - frac) + ePt.r * frac;
        edge.g[i] = sPt.g * (1 - frac) + ePt.g * frac;
        edge.bl[i] = sPt.bl * (1 - frac) + ePt.bl * frac;
      }
    }
    return valid;
  };

  const validTop = sanitizeEdge(topE, topG);
  const validLeft = sanitizeEdge(leftE, leftG);
  const validRight = sanitizeEdge(rightE, rightG);
  const validBot = sanitizeEdge(
    botE,
    botG,
    {
      l: leftE.l[bins - 1],
      a: leftE.a[bins - 1],
      b: leftE.b[bins - 1],
      r: leftE.r[bins - 1],
      g: leftE.g[bins - 1],
      bl: leftE.bl[bins - 1],
    },
    {
      l: rightE.l[bins - 1],
      a: rightE.a[bins - 1],
      b: rightE.b[bins - 1],
      r: rightE.r[bins - 1],
      g: rightE.g[bins - 1],
      bl: rightE.bl[bins - 1],
    }
  );

  // Collect gradient floor strictly from valid backdrop bins so foreground textures on borders don't inflate it
  for (let i = 0; i < bins; i++) {
    if (validTop[i]) borderGrads.push(topG[i]);
    if (validBot[i]) borderGrads.push(botG[i]);
    if (validLeft[i]) borderGrads.push(leftG[i]);
    if (validRight[i]) borderGrads.push(rightG[i]);
  }
  if (borderGrads.length === 0) {
    for (let i = 0; i < bins; i++) borderGrads.push(topG[i], botG[i], leftG[i], rightG[i]);
  }

  smoothProfile1D(topE.l, topE.a, topE.b, topE.r, topE.g, topE.bl, bins);
  smoothProfile1D(botE.l, botE.a, botE.b, botE.r, botE.g, botE.bl, bins);
  smoothProfile1D(leftE.l, leftE.a, leftE.b, leftE.r, leftE.g, leftE.bl, bins);
  smoothProfile1D(rightE.l, rightE.a, rightE.b, rightE.r, rightE.g, rightE.bl, bins);

  // Corner anchors consistent with the smoothed edge profiles
  const cTLL = (topE.l[0] + leftE.l[0]) * 0.5;
  const cTLA = (topE.a[0] + leftE.a[0]) * 0.5;
  const cTLB = (topE.b[0] + leftE.b[0]) * 0.5;
  const cTLR = (topE.r[0] + leftE.r[0]) * 0.5;
  const cTLG = (topE.g[0] + leftE.g[0]) * 0.5;
  const cTLBl = (topE.bl[0] + leftE.bl[0]) * 0.5;

  const cTRL = (topE.l[bins - 1] + rightE.l[0]) * 0.5;
  const cTRA = (topE.a[bins - 1] + rightE.a[0]) * 0.5;
  const cTRB = (topE.b[bins - 1] + rightE.b[0]) * 0.5;
  const cTRR = (topE.r[bins - 1] + rightE.r[0]) * 0.5;
  const cTRG = (topE.g[bins - 1] + rightE.g[0]) * 0.5;
  const cTRBl = (topE.bl[bins - 1] + rightE.bl[0]) * 0.5;

  const cBLL = (botE.l[0] + leftE.l[bins - 1]) * 0.5;
  const cBLA = (botE.a[0] + leftE.a[bins - 1]) * 0.5;
  const cBLB = (botE.b[0] + leftE.b[bins - 1]) * 0.5;
  const cBLR = (botE.r[0] + leftE.r[bins - 1]) * 0.5;
  const cBLG = (botE.g[0] + leftE.g[bins - 1]) * 0.5;
  const cBLBl = (botE.bl[0] + leftE.bl[bins - 1]) * 0.5;

  const cBRL = (botE.l[bins - 1] + rightE.l[bins - 1]) * 0.5;
  const cBRA = (botE.a[bins - 1] + rightE.a[bins - 1]) * 0.5;
  const cBRB = (botE.b[bins - 1] + rightE.b[bins - 1]) * 0.5;
  const cBRR = (botE.r[bins - 1] + rightE.r[bins - 1]) * 0.5;
  const cBRG = (botE.g[bins - 1] + rightE.g[bins - 1]) * 0.5;
  const cBRBl = (botE.bl[bins - 1] + rightE.bl[bins - 1]) * 0.5;

  // Pre-interpolate per-column (top/bottom) and per-row (left/right) lookups for O(N) field eval
  const sampleEdge = (arr: Float32Array, t: number): number => {
    const f = clamp01(t) * (bins - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(bins - 1, i0 + 1);
    const frac = f - i0;
    return arr[i0] * (1 - frac) + arr[i1] * frac;
  };

  const tL = new Float32Array(w);
  const tA = new Float32Array(w);
  const tB = new Float32Array(w);
  const tR = new Float32Array(w);
  const tG = new Float32Array(w);
  const tBl = new Float32Array(w);

  const bL = new Float32Array(w);
  const bA = new Float32Array(w);
  const bB = new Float32Array(w);
  const bR = new Float32Array(w);
  const bG = new Float32Array(w);
  const bBl = new Float32Array(w);

  for (let x = 0; x < w; x++) {
    const tx = x / Math.max(1, w - 1);
    tL[x] = sampleEdge(topE.l, tx);
    tA[x] = sampleEdge(topE.a, tx);
    tB[x] = sampleEdge(topE.b, tx);
    tR[x] = sampleEdge(topE.r, tx);
    tG[x] = sampleEdge(topE.g, tx);
    tBl[x] = sampleEdge(topE.bl, tx);

    bL[x] = sampleEdge(botE.l, tx);
    bA[x] = sampleEdge(botE.a, tx);
    bB[x] = sampleEdge(botE.b, tx);
    bR[x] = sampleEdge(botE.r, tx);
    bG[x] = sampleEdge(botE.g, tx);
    bBl[x] = sampleEdge(botE.bl, tx);
  }

  const outL = new Float32Array(n);
  const outA = new Float32Array(n);
  const outB = new Float32Array(n);
  const outR = new Uint8Array(n);
  const outG = new Uint8Array(n);
  const outBl = new Uint8Array(n);

  let maxBorderL = 0;
  for (let i = 0; i < bins; i++) {
    if (topE.l[i] > maxBorderL) maxBorderL = topE.l[i];
    if (botE.l[i] > maxBorderL) maxBorderL = botE.l[i];
    if (leftE.l[i] > maxBorderL) maxBorderL = leftE.l[i];
    if (rightE.l[i] > maxBorderL) maxBorderL = rightE.l[i];
  }

  for (let y = 0; y < h; y++) {
    const ty = clamp01((y - insetY) / Math.max(1, botSampleY - insetY));
    const invTy = 1 - ty;
    const lL = sampleEdge(leftE.l, ty);
    const lA = sampleEdge(leftE.a, ty);
    const lB = sampleEdge(leftE.b, ty);
    const lR = sampleEdge(leftE.r, ty);
    const lG = sampleEdge(leftE.g, ty);
    const lBl = sampleEdge(leftE.bl, ty);

    const rL = sampleEdge(rightE.l, ty);
    const rA = sampleEdge(rightE.a, ty);
    const rB = sampleEdge(rightE.b, ty);
    const rR = sampleEdge(rightE.r, ty);
    const rG = sampleEdge(rightE.g, ty);
    const rBl = sampleEdge(rightE.bl, ty);

    const row = y * w;
    for (let x = 0; x < w; x++) {
      const tx = x / Math.max(1, w - 1);
      const invTx = 1 - tx;
      const p = row + x;

      const cL = (cTLL * invTx + cTRL * tx) * invTy + (cBLL * invTx + cBRL * tx) * ty;
      const cA = (cTLA * invTx + cTRA * tx) * invTy + (cBLA * invTx + cBRA * tx) * ty;
      const cB = (cTLB * invTx + cTRB * tx) * invTy + (cBLB * invTx + cBRB * tx) * ty;
      const cR = (cTLR * invTx + cTRR * tx) * invTy + (cBLR * invTx + cBRR * tx) * ty;
      const cG = (cTLG * invTx + cTRG * tx) * invTy + (cBLG * invTx + cBRG * tx) * ty;
      const cBl = (cTLBl * invTx + cTRBl * tx) * invTy + (cBLBl * invTx + cBRBl * tx) * ty;

      // Coons patch: H(x,y) + V(x,y) - BilinearCorners(x,y)
      outL[p] = lL * invTx + rL * tx + (tL[x] * invTy + bL[x] * ty) - cL;
      outA[p] = lA * invTx + rA * tx + (tA[x] * invTy + bA[x] * ty) - cA;
      outB[p] = lB * invTx + rB * tx + (tB[x] * invTy + bB[x] * ty) - cB;
      outR[p] = clampByte(lR * invTx + rR * tx + (tR[x] * invTy + bR[x] * ty) - cR);
      outG[p] = clampByte(lG * invTx + rG * tx + (tG[x] * invTy + bG[x] * ty) - cG);
      outBl[p] = clampByte(lBl * invTx + rBl * tx + (tBl[x] * invTy + bBl[x] * ty) - cBl);
    }
  }

  // Measure actual border smoothness & noise floor so edge barriers adapt to clean vs. textured sweeps
  borderGrads.sort((a, b) => a - b);
  const bgGradFloor = borderGrads[Math.floor(borderGrads.length * 0.85)] ?? 0.04;

  const noiseSamples: number[] = [];
  const stepN = Math.max(3, Math.floor(Math.min(w, h) / 48));
  for (let x = insetX; x < w - insetX; x += stepN) {
    const pT = insetY * w + x;
    noiseSamples.push(Math.abs(labBuf[pT * 3] - outL[pT]));
  }
  for (let y = insetY; y < botSampleY; y += stepN) {
    const pL = y * w + insetX;
    const pR = y * w + (w - 1 - insetX);
    noiseSamples.push(Math.abs(labBuf[pL * 3] - outL[pL]));
    noiseSamples.push(Math.abs(labBuf[pR * 3] - outL[pR]));
  }
  noiseSamples.sort((a, b) => a - b);
  const bgLumaNoise = Math.min(4.5, Math.max(0.8, noiseSamples[Math.floor(noiseSamples.length * 0.85)] ?? 1.5));

  return {
    l: outL,
    a: outA,
    b: outB,
    r: outR,
    g: outG,
    bl: outBl,
    bgLumaNoise,
    bgGradFloor,
    maxBorderL,
  };
}

function computeGradientMaps(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  w: number,
  h: number
): { gradMap: Float32Array; chromaGradMap: Float32Array } {
  const gradMap = new Float32Array(w * h);
  const chromaGradMap = new Float32Array(w * h);
  const invRgbScale = 1 / (255 * 2.8);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const pTL = (p - w - 1) * 4;
      const pTC = (p - w) * 4;
      const pTR = (p - w + 1) * 4;
      const pML = (p - 1) * 4;
      const pMR = (p + 1) * 4;
      const pBL = (p + w - 1) * 4;
      const pBC = (p + w) * 4;
      const pBR = (p + w + 1) * 4;

      const gxR = -data[pTL] - 2 * data[pML] - data[pBL] + data[pTR] + 2 * data[pMR] + data[pBR];
      const gyR = -data[pTL] - 2 * data[pTC] - data[pTR] + data[pBL] + 2 * data[pBC] + data[pBR];
      let maxG2 = gxR * gxR + gyR * gyR;

      const gxG =
        -data[pTL + 1] - 2 * data[pML + 1] - data[pBL + 1] + data[pTR + 1] + 2 * data[pMR + 1] + data[pBR + 1];
      const gyG =
        -data[pTL + 1] - 2 * data[pTC + 1] - data[pTR + 1] + data[pBL + 1] + 2 * data[pBC + 1] + data[pBR + 1];
      const g2G = gxG * gxG + gyG * gyG;
      if (g2G > maxG2) maxG2 = g2G;

      const gxB =
        -data[pTL + 2] - 2 * data[pML + 2] - data[pBL + 2] + data[pTR + 2] + 2 * data[pMR + 2] + data[pBR + 2];
      const gyB =
        -data[pTL + 2] - 2 * data[pTC + 2] - data[pTR + 2] + data[pBL + 2] + 2 * data[pBC + 2] + data[pBR + 2];
      const g2B = gxB * gxB + gyB * gyB;
      if (g2B > maxG2) maxG2 = g2B;

      const maxG = Math.sqrt(maxG2) * invRgbScale;

      // Strictly 1px-radius Lab luminance & chromaticity gradient so object contours stay
      // razor-tight with zero 2px outer background glow halo.
      const lML = (p - 1) * 3;
      const lMR = (p + 1) * 3;
      const lTC = (p - w) * 3;
      const lBC = (p + w) * 3;
      const dLx = labBuf[lMR] - labBuf[lML];
      const dLy = labBuf[lBC] - labBuf[lTC];
      const rawLumaFine = Math.sqrt(dLx * dLx + dLy * dLy);
      const lumaG = rawLumaFine > 1.8 ? (rawLumaFine - 1.8) * (1 / 13) : 0;

      const dax = labBuf[lMR + 1] - labBuf[lML + 1];
      const day = labBuf[lBC + 1] - labBuf[lTC + 1];
      const dbx = labBuf[lMR + 2] - labBuf[lML + 2];
      const dby = labBuf[lBC + 2] - labBuf[lTC + 2];
      let chromaG = Math.sqrt(dax * dax + day * day + dbx * dbx + dby * dby) * (1 / 16);
      if (chromaG > 1) chromaG = 1;

      let combinedG = maxG > chromaG ? maxG : chromaG;
      if (lumaG > combinedG) combinedG = lumaG;
      gradMap[p] = combinedG > 1 ? 1 : combinedG;
      chromaGradMap[p] = chromaG;
    }
  }
  return { gradMap, chromaGradMap };
}

/**
 * Scanline rasterization of a normalized polygon onto a binary mask (w x h)
 */
function rasterizePolygonMask(
  points: Array<{ x: number; y: number }>,
  w: number,
  h: number
): { mask: Uint8Array; minX: number; maxX: number; minY: number; maxY: number } {
  const mask = new Uint8Array(w * h);
  if (points.length < 3) {
    return { mask, minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }

  const pts = points.map((pt) => ({
    x: pt.x * (w - 1),
    y: pt.y * (h - 1),
  }));

  let minX = w - 1;
  let maxX = 0;
  let minY = h - 1;
  let maxY = 0;
  for (const pt of pts) {
    if (pt.x < minX) minX = Math.max(0, Math.floor(pt.x));
    if (pt.x > maxX) maxX = Math.min(w - 1, Math.ceil(pt.x));
    if (pt.y < minY) minY = Math.max(0, Math.floor(pt.y));
    if (pt.y > maxY) maxY = Math.min(h - 1, Math.ceil(pt.y));
  }

  const xs: number[] = [];
  for (let y = minY; y <= maxY; y++) {
    xs.length = 0;
    const py = y + 0.5;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const yi = pts[i].y;
      const yj = pts[j].y;
      if ((yi > py) !== (yj > py)) {
        const xi = pts[i].x;
        const xj = pts[j].x;
        xs.push(xi + ((py - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    const row = y * w;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const startX = Math.max(0, Math.ceil(xs[k]));
      const endX = Math.min(w - 1, Math.floor(xs[k + 1]));
      for (let x = startX; x <= endX; x++) {
        mask[row + x] = 1;
      }
    }
  }

  return { mask, minX, maxX, minY, maxY };
}

/**
 * Edge-Snapping GrabCut + Boundary-Peel Item Detection inside each user-circled SmartKeepLoop.
 * Peels away surround background from the lasso perimeter inward up to the real object contour,
 * excludes surround tones from foreground cluster estimation, extracts the dominant centered
 * silhouette, fills internal holes, and returns a crisp pixel-accurate lock mask.
 */
function detectSmartKeepMask(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  w: number,
  h: number,
  loops: SmartKeepLoop[]
): Uint8Array {
  const combined = new Uint8Array(w * h);
  if (loops.length === 0) return combined;

  for (const loop of loops) {
    if (loop.points.length < 3) continue;
    const { mask: inLasso, minX, maxX, minY, maxY } = rasterizePolygonMask(loop.points, w, h);
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    if (boxW < 6 || boxH < 6) continue;

    // 1. Sample surround ring outside lasso to model the local background around this circle
    const pad = Math.max(6, Math.min(18, Math.round(Math.min(boxW, boxH) * 0.12)));
    const sx0 = Math.max(0, minX - pad);
    const sx1 = Math.min(w - 1, maxX + pad);
    const sy0 = Math.max(0, minY - pad);
    const sy1 = Math.min(h - 1, maxY + pad);

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const rx = Math.max(3, boxW * 0.5);
    const ry = Math.max(3, boxH * 0.5);

    const bgSamples: number[] = [];
    const innerSamples: number[] = [];
    const step = Math.max(1, Math.floor(Math.sqrt((boxW * boxH) / 3600)));

    for (let y = sy0; y <= sy1; y += step) {
      const row = y * w;
      for (let x = sx0; x <= sx1; x += step) {
        const p = row + x;
        if (inLasso[p]) {
          innerSamples.push(p);
        } else {
          const nx = (x - cx) / (rx + pad);
          const ny = (y - cy) / (ry + pad);
          if (nx * nx + ny * ny <= 1.2) {
            bgSamples.push(p);
          }
        }
      }
    }

    if (innerSamples.length < 10 || bgSamples.length < 6) {
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          if (inLasso[row + x]) combined[row + x] = 1;
        }
      }
      continue;
    }

    let bgClusters = runLabKMeans(data, labBuf, bgSamples, 4);

    // 2. Peel surround background inward from the lasso perimeter using edge-respecting flood-fill
    //    so loose circles cleanly snap right onto the object silhouette (no background halo).
    const peeledBg = new Uint8Array(w * h);
    const peelQ = new Int32Array(boxW * boxH + 16);
    let pqH = 0;
    let pqT = 0;

    const minBgDistAt = (p: number): number => {
      const li = p * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];
      let best = Infinity;
      for (let c = 0; c < bgClusters.length; c++) {
        const cl = bgClusters[c];
        const rawDl = l - cl.l;
        const dl = rawDl > 2.5 ? rawDl * 1.75 : rawDl * 0.85;
        const da = (a - cl.a) * 2.2;
        const db = (b - cl.b) * 2.2;
        const d = Math.sqrt(dl * dl + da * da + db * db);
        if (d < best) best = d;
      }
      return best;
    };

    for (let y = minY; y <= maxY; y++) {
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const p = row + x;
        if (!inLasso[p]) continue;
        const isPerim =
          x === minX ||
          x === maxX ||
          y === minY ||
          y === maxY ||
          !inLasso[p - 1] ||
          !inLasso[p + 1] ||
          !inLasso[p - w] ||
          !inLasso[p + w];
        if (isPerim && minBgDistAt(p) + gradMap[p] * 26 <= 18) {
          peeledBg[p] = 1;
          peelQ[pqT++] = p;
        }
      }
    }

    while (pqH < pqT) {
      const p = peelQ[pqH++];
      const px = p % w;
      const py = (p - px) / w;
      const pi = p * 3;
      const tryPeel = (np: number) => {
        if (!inLasso[np] || peeledBg[np]) return;
        const npi = np * 3;
        const stepD = weightedLabDist(
          labBuf[pi],
          labBuf[pi + 1],
          labBuf[pi + 2],
          labBuf[npi],
          labBuf[npi + 1],
          labBuf[npi + 2]
        );
        if (stepD > 11) return;
        const effD = minBgDistAt(np) + gradMap[np] * 30;
        if (effD <= 17) {
          peeledBg[np] = 1;
          peelQ[pqT++] = np;
        }
      };
      if (px > minX) tryPeel(p - 1);
      if (px < maxX) tryPeel(p + 1);
      if (py > minY) tryPeel(p - w);
      if (py < maxY) tryPeel(p + w);
    }

    // Seed initial fgSamples ONLY from non-peeled interior pixels that genuinely differ from surround
    const fgSamples: number[] = [];
    for (let i = 0; i < innerSamples.length; i++) {
      const p = innerSamples[i];
      if (!peeledBg[p] && minBgDistAt(p) >= 9) {
        fgSamples.push(p);
      }
    }
    if (fgSamples.length < 8) {
      for (let i = 0; i < innerSamples.length; i++) {
        if (!peeledBg[innerSamples[i]]) fgSamples.push(innerSamples[i]);
      }
    }

    if (fgSamples.length < 6) {
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          if (inLasso[row + x]) combined[row + x] = 1;
        }
      }
      continue;
    }

    let fgClusters = runLabKMeans(data, labBuf, fgSamples, 5);
    const objMask = new Uint8Array(w * h);
    for (let y = minY; y <= maxY; y++) {
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const p = row + x;
        if (inLasso[p] && !peeledBg[p]) objMask[p] = 1;
      }
    }

    // 3. Two EM refinement iterations strictly respecting peeled background & object contours
    for (let iter = 0; iter < 2; iter++) {
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const p = row + x;
          if (!inLasso[p]) continue;
          if (peeledBg[p]) {
            objMask[p] = 0;
            continue;
          }
          const li = p * 3;
          const l = labBuf[li];
          const a = labBuf[li + 1];
          const b = labBuf[li + 2];

          const minBg = minBgDistAt(p);
          let minFg = Infinity;
          for (let c = 0; c < fgClusters.length; c++) {
            const cl = fgClusters[c];
            const d = weightedLabDist(l, a, b, cl.l, cl.a, cl.b);
            if (d < minFg) minFg = d;
          }

          // Pixels clearly inside the edge-peeled contour stay foreground unless overwhelmingly bg
          objMask[p] = minBg >= 12 || minFg <= minBg * 1.15 + gradMap[p] * 6 ? 1 : 0;
        }
      }

      // Spatial 3x3 majority smoothing (1 pass)
      const nextMask = new Uint8Array(objMask);
      for (let y = Math.max(1, minY); y <= Math.min(h - 2, maxY); y++) {
        const row = y * w;
        for (let x = Math.max(1, minX); x <= Math.min(w - 2, maxX); x++) {
          const p = row + x;
          if (!inLasso[p] || peeledBg[p]) continue;
          const fgN =
            objMask[p - w - 1] +
            objMask[p - w] +
            objMask[p - w + 1] +
            objMask[p - 1] +
            objMask[p + 1] +
            objMask[p + w - 1] +
            objMask[p + w] +
            objMask[p + w + 1];
          if (fgN >= 5) nextMask[p] = 1;
          else if (fgN <= 3) nextMask[p] = 0;
        }
      }
      objMask.set(nextMask);

      const nextFg: number[] = [];
      for (let y = minY; y <= maxY; y += step) {
        const row = y * w;
        for (let x = minX; x <= maxX; x += step) {
          const p = row + x;
          if (inLasso[p] && objMask[p]) nextFg.push(p);
        }
      }
      if (nextFg.length >= 8) {
        fgClusters = runLabKMeans(data, labBuf, nextFg, 5);
      }
    }

    // 4. Extract the dominant centered object component inside the lasso
    const visited = new Uint8Array(w * h);
    const q = new Int32Array(boxW * boxH + 8);
    let bestPixels: Int32Array | null = null;
    let bestScore = -1;

    for (let y = minY; y <= maxY; y++) {
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const start = row + x;
        if (!objMask[start] || visited[start]) continue;
        let qh = 0;
        let qt = 0;
        visited[start] = 1;
        q[qt++] = start;
        let sumX = 0;
        let sumY = 0;

        while (qh < qt) {
          const p = q[qh++];
          const px = p % w;
          const py = (p - px) / w;
          sumX += px;
          sumY += py;

          if (px > minX && objMask[p - 1] && !visited[p - 1]) {
            visited[p - 1] = 1;
            q[qt++] = p - 1;
          }
          if (px < maxX && objMask[p + 1] && !visited[p + 1]) {
            visited[p + 1] = 1;
            q[qt++] = p + 1;
          }
          if (py > minY && objMask[p - w] && !visited[p - w]) {
            visited[p - w] = 1;
            q[qt++] = p - w;
          }
          if (py < maxY && objMask[p + w] && !visited[p + w]) {
            visited[p + w] = 1;
            q[qt++] = p + w;
          }
        }

        const meanX = sumX / qt;
        const meanY = sumY / qt;
        const distNorm = Math.hypot((meanX - cx) / rx, (meanY - cy) / ry);
        const score = qt / (1 + distNorm * 0.7);
        if (score > bestScore) {
          bestScore = score;
          bestPixels = q.slice(0, qt);
        }
      }
    }

    // Fill interior holes enclosed inside the detected silhouette (e.g. bright logos/reflections)
    const finalLocal = new Uint8Array(w * h);
    if (bestPixels && bestPixels.length >= 24) {
      for (let i = 0; i < bestPixels.length; i++) {
        finalLocal[bestPixels[i]] = 1;
      }

      const extVisited = new Uint8Array(w * h);
      let eh = 0;
      let et = 0;
      const extQ = new Int32Array((boxW + 2) * (boxH + 2) + 8);
      for (let x = minX; x <= maxX; x++) {
        const pTop = minY * w + x;
        const pBot = maxY * w + x;
        if (!finalLocal[pTop] && !extVisited[pTop]) {
          extVisited[pTop] = 1;
          extQ[et++] = pTop;
        }
        if (!finalLocal[pBot] && !extVisited[pBot]) {
          extVisited[pBot] = 1;
          extQ[et++] = pBot;
        }
      }
      for (let y = minY; y <= maxY; y++) {
        const pL = y * w + minX;
        const pR = y * w + maxX;
        if (!finalLocal[pL] && !extVisited[pL]) {
          extVisited[pL] = 1;
          extQ[et++] = pL;
        }
        if (!finalLocal[pR] && !extVisited[pR]) {
          extVisited[pR] = 1;
          extQ[et++] = pR;
        }
      }
      while (eh < et) {
        const p = extQ[eh++];
        const px = p % w;
        const py = (p - px) / w;
        if (px > minX && !finalLocal[p - 1] && !extVisited[p - 1]) {
          extVisited[p - 1] = 1;
          extQ[et++] = p - 1;
        }
        if (px < maxX && !finalLocal[p + 1] && !extVisited[p + 1]) {
          extVisited[p + 1] = 1;
          extQ[et++] = p + 1;
        }
        if (py > minY && !finalLocal[p - w] && !extVisited[p - w]) {
          extVisited[p - w] = 1;
          extQ[et++] = p - w;
        }
        if (py < maxY && !finalLocal[p + w] && !extVisited[p + w]) {
          extVisited[p + w] = 1;
          extQ[et++] = p + w;
        }
      }

      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const p = row + x;
          // Preserve interior enclosed pixels ONLY if they aren't a huge uniform surround hole (e.g. headphone arch)
          if (finalLocal[p] || (!extVisited[p] && inLasso[p] && !peeledBg[p])) {
            combined[p] = 1;
          }
        }
      }
    } else {
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          if (inLasso[row + x]) combined[row + x] = 1;
        }
      }
    }
  }

  return combined;
}

function blurFloatChannel(
  src: Float32Array,
  w: number,
  h: number,
  radius: number,
  tmpBuf?: Float32Array,
  dstBuf?: Float32Array
): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = tmpBuf && tmpBuf.length >= w * h ? tmpBuf : new Float32Array(w * h);
  const dst = dstBuf && dstBuf.length >= w * h ? dstBuf : new Float32Array(w * h);
  const invWin = 1 / (2 * r + 1);
  const wM1 = w - 1;
  const hM1 = h - 1;
  const xMidEnd = w - r - 1;

  // Horizontal pass with branchless interior loop
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const firstVal = src[row];
    const lastVal = src[row + wM1];
    let acc = firstVal * (r + 1);
    for (let k = 1; k <= r; k++) {
      acc += src[row + (k < w ? k : wM1)];
    }
    if (w > 2 * r + 2) {
      for (let x = 0; x < r; x++) {
        tmp[row + x] = acc * invWin;
        acc += src[row + x + r + 1] - firstVal;
      }
      for (let x = r; x < xMidEnd; x++) {
        tmp[row + x] = acc * invWin;
        acc += src[row + x + r + 1] - src[row + x - r];
      }
      for (let x = xMidEnd; x < w; x++) {
        tmp[row + x] = acc * invWin;
        acc += lastVal - src[row + x - r];
      }
    } else {
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * invWin;
        const prev = x - r > 0 ? x - r : 0;
        const next = x + r + 1 < w ? x + r + 1 : wM1;
        acc += src[row + next] - src[row + prev];
      }
    }
  }

  // Vertical pass with cache-friendly row-major running accumulator
  const colAcc = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let acc = tmp[x] * (r + 1);
    for (let k = 1; k <= r; k++) {
      acc += tmp[(k < h ? k : hM1) * w + x];
    }
    colAcc[x] = acc;
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    const prevRow = (y - r > 0 ? y - r : 0) * w;
    const nextRow = (y + r + 1 < h ? y + r + 1 : hM1) * w;
    for (let x = 0; x < w; x++) {
      const a = colAcc[x];
      dst[row + x] = a * invWin;
      colAcc[x] = a + tmp[nextRow + x] - tmp[prevRow + x];
    }
  }

  return dst;
}

/**
 * Fast O(N) Edge-Aware Guided Image Filter Alpha Matting (He, Sun & Tang closed-form solver)
 * scoped to a padded ROI around the foreground subject — mathematically identical on the
 * trimap ribbon while cutting memory and compute by ~4x.
 */
function guidedFilterAlphaRoi(
  labBuf: Float32Array,
  coarseAlpha: Float32Array,
  w: number,
  roiX0: number,
  roiY0: number,
  roiW: number,
  roiH: number,
  radius: number,
  eps: number
): Float32Array {
  const rn = roiW * roiH;
  const guide = new Float32Array(rn);
  const pRoi = new Float32Array(rn);
  const prodIP = new Float32Array(rn);
  const prodII = new Float32Array(rn);

  for (let ry = 0; ry < roiH; ry++) {
    const srcRow = (roiY0 + ry) * w + roiX0;
    const dstRow = ry * roiW;
    for (let rx = 0; rx < roiW; rx++) {
      const sp = srcRow + rx;
      const dp = dstRow + rx;
      const li = sp * 3;
      const g =
        labBuf[li] * (0.58 / 100) +
        labBuf[li + 1] * (0.85 / 128) +
        labBuf[li + 2] * (0.48 / 128);
      const pv = coarseAlpha[sp];
      guide[dp] = g;
      pRoi[dp] = pv;
      prodIP[dp] = g * pv;
      prodII[dp] = g * g;
    }
  }

  const scratch = new Float32Array(rn);
  const meanI = blurFloatChannel(guide, roiW, roiH, radius, scratch);
  const meanP = blurFloatChannel(pRoi, roiW, roiH, radius, scratch);
  const corrIP = blurFloatChannel(prodIP, roiW, roiH, radius, scratch);
  const corrII = blurFloatChannel(prodII, roiW, roiH, radius, scratch);

  // Reuse prodIP / prodII as aBuf / bBuf to avoid extra allocations
  for (let i = 0; i < rn; i++) {
    const mI = meanI[i];
    const mP = meanP[i];
    const varI = corrII[i] - mI * mI;
    const covIP = corrIP[i] - mI * mP;
    const a = covIP / ((varI > 0 ? varI : 0) + eps);
    prodIP[i] = a;
    prodII[i] = mP - a * mI;
  }

  const meanA = blurFloatChannel(prodIP, roiW, roiH, radius, scratch, meanI);
  const meanB = blurFloatChannel(prodII, roiW, roiH, radius, scratch, meanP);

  const out = pRoi;
  for (let i = 0; i < rn; i++) {
    out[i] = clamp01(meanA[i] * guide[i] + meanB[i]);
  }
  return out;
}

function applySpotHealing(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  spots: MathPipelineParams['healSpots']
): void {
  if (!spots.length) return;
  const minDim = Math.min(w, h);
  const snapshot = new Uint8ClampedArray(data);

  for (const spot of spots) {
    const cx = Math.round(spot.x * w);
    const cy = Math.round(spot.y * h);
    const rad = Math.max(3, Math.round(spot.radius * minDim));
    const outerRad = rad + Math.max(3, Math.round(rad * 0.45));

    const ringPts: Array<{ x: number; y: number; r: number; g: number; b: number }> = [];
    const ringSteps = Math.max(16, Math.min(48, rad * 3));
    for (let i = 0; i < ringSteps; i++) {
      const ang = (i / ringSteps) * Math.PI * 2;
      const rx = Math.max(0, Math.min(w - 1, Math.round(cx + Math.cos(ang) * outerRad)));
      const ry = Math.max(0, Math.min(h - 1, Math.round(cy + Math.sin(ang) * outerRad)));
      const idx = (ry * w + rx) * 4;
      ringPts.push({
        x: rx,
        y: ry,
        r: snapshot[idx],
        g: snapshot[idx + 1],
        b: snapshot[idx + 2],
      });
    }
    if (ringPts.length === 0) continue;

    const x0 = Math.max(0, cx - rad - 1);
    const x1 = Math.min(w - 1, cx + rad + 1);
    const y0 = Math.max(0, cy - rad - 1);
    const y1 = Math.min(h - 1, cy + rad + 1);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > rad) continue;

        let wr = 0;
        let wg = 0;
        let wb = 0;
        let wSum = 0;
        for (let k = 0; k < ringPts.length; k++) {
          const pt = ringPts[k];
          const pdx = x - pt.x;
          const pdy = y - pt.y;
          const invW = 1 / (pdx * pdx + pdy * pdy + 1);
          wr += pt.r * invW;
          wg += pt.g * invW;
          wb += pt.b * invW;
          wSum += invW;
        }

        const blend = 1 - smoothstep(rad * 0.55, rad, dist);
        const idx = (y * w + x) * 4;
        data[idx] = clampByte(data[idx] * (1 - blend) + (wr / wSum) * blend);
        data[idx + 1] = clampByte(data[idx + 1] * (1 - blend) + (wg / wSum) * blend);
        data[idx + 2] = clampByte(data[idx + 2] * (1 - blend) + (wb / wSum) * blend);
      }
    }
  }
}

function applyDespeckle(data: Uint8ClampedArray, w: number, h: number, strength: number): void {
  if (strength <= 0) return;
  const copy = new Uint8ClampedArray(data);
  const threshold = 42 - (strength / 100) * 32;
  const blend = Math.min(1, 0.55 + (strength / 100) * 0.45);
  const rVals = new Uint8Array(9);
  const gVals = new Uint8Array(9);
  const bVals = new Uint8Array(9);

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const ci = (y * w + x) * 4;
      const cr = copy[ci];
      const cg = copy[ci + 1];
      const cb = copy[ci + 2];

      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const ni = (row + x + dx) * 4;
          rVals[k] = copy[ni];
          gVals[k] = copy[ni + 1];
          bVals[k] = copy[ni + 2];
          k++;
        }
      }

      rVals.sort();
      gVals.sort();
      bVals.sort();
      const mr = rVals[4];
      const mg = gVals[4];
      const mb = bVals[4];

      const diff =
        Math.abs(cr - mr) * 0.3 + Math.abs(cg - mg) * 0.59 + Math.abs(cb - mb) * 0.11;
      if (diff > threshold) {
        data[ci] = clampByte(cr + (mr - cr) * blend);
        data[ci + 1] = clampByte(cg + (mg - cg) * blend);
        data[ci + 2] = clampByte(cb + (mb - cb) * blend);
      }
    }
  }
}

function applyUnsharpMask(data: Uint8ClampedArray, w: number, h: number, strength: number): void {
  if (strength <= 0) return;
  const amount = (strength / 100) * 1.45;
  const noiseThreshold = 3.5;

  const tmp = new Float32Array(w * h * 3);
  const blur = new Float32Array(w * h * 3);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x_2 = Math.max(0, x - 2);
      const x_1 = Math.max(0, x - 1);
      const x1 = Math.min(w - 1, x + 1);
      const x2 = Math.min(w - 1, x + 2);
      const o = (row + x) * 3;
      for (let c = 0; c < 3; c++) {
        tmp[o + c] =
          (data[(row + x_2) * 4 + c] +
            4 * data[(row + x_1) * 4 + c] +
            6 * data[(row + x) * 4 + c] +
            4 * data[(row + x1) * 4 + c] +
            data[(row + x2) * 4 + c]) *
          0.0625;
      }
    }
  }

  for (let y = 0; y < h; y++) {
    const y_2 = Math.max(0, y - 2) * w;
    const y_1 = Math.max(0, y - 1) * w;
    const y0 = y * w;
    const y1 = Math.min(h - 1, y + 1) * w;
    const y2 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      const o = (y0 + x) * 3;
      for (let c = 0; c < 3; c++) {
        blur[o + c] =
          (tmp[(y_2 + x) * 3 + c] +
            4 * tmp[(y_1 + x) * 3 + c] +
            6 * tmp[(y0 + x) * 3 + c] +
            4 * tmp[(y1 + x) * 3 + c] +
            tmp[(y2 + x) * 3 + c]) *
          0.0625;
      }
    }
  }

  for (let i = 0; i < w * h; i++) {
    const di = i * 4;
    const bi = i * 3;
    const dr = data[di] - blur[bi];
    const dg = data[di + 1] - blur[bi + 1];
    const db = data[di + 2] - blur[bi + 2];
    const lumaDiff = Math.abs(0.299 * dr + 0.587 * dg + 0.114 * db);
    if (lumaDiff > noiseThreshold) {
      data[di] = clampByte(data[di] + dr * amount);
      data[di + 1] = clampByte(data[di + 1] + dg * amount);
      data[di + 2] = clampByte(data[di + 2] + db * amount);
    }
  }
}

function applyPhotometricAdjustments(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: MathPipelineParams
): void {
  const n = w * h;

  let gainR = 1;
  let gainG = 1;
  let gainB = 1;
  if (params.autoWhiteBalance) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let brightR = 0;
    let brightG = 0;
    let brightB = 0;
    let brightCount = 0;
    const stride = Math.max(1, Math.floor(n / 16000));
    let count = 0;
    for (let i = 0; i < n; i += stride) {
      const di = i * 4;
      const r = data[di];
      const g = data[di + 1];
      const b = data[di + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      count++;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l > 185 && l < 252) {
        brightR += r;
        brightG += g;
        brightB += b;
        brightCount++;
      }
    }
    const avgR = sumR / Math.max(1, count);
    const avgG = sumG / Math.max(1, count);
    const avgB = sumB / Math.max(1, count);
    const avgGray = (avgR + avgG + avgB) / 3;

    let refR = avgGray / Math.max(1, avgR);
    let refG = avgGray / Math.max(1, avgG);
    let refB = avgGray / Math.max(1, avgB);

    if (brightCount > 40) {
      const bR = brightR / brightCount;
      const bG = brightG / brightCount;
      const bB = brightB / brightCount;
      const bGray = (bR + bG + bB) / 3;
      refR = refR * 0.4 + (bGray / Math.max(1, bR)) * 0.6;
      refG = refG * 0.4 + (bGray / Math.max(1, bG)) * 0.6;
      refB = refB * 0.4 + (bGray / Math.max(1, bB)) * 0.6;
    }

    gainR = Math.max(0.84, Math.min(1.2, refR));
    gainG = Math.max(0.88, Math.min(1.14, refG));
    gainB = Math.max(0.84, Math.min(1.22, refB));
  }

  if (params.temperature !== 0) {
    const t = params.temperature / 100;
    gainR *= 1 + t * 0.16;
    gainB *= 1 - t * 0.16;
  }

  let sweepRefR = 230;
  let sweepRefG = 230;
  let sweepRefB = 230;
  let sweepRefL = 225;
  if (params.pureWhiteSweep > 0) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sc = 0;
    const step = Math.max(2, Math.floor(w / 40));
    for (let x = 0; x < w; x += step) {
      const diTop = (2 * w + x) * 4;
      sr += data[diTop];
      sg += data[diTop + 1];
      sb += data[diTop + 2];
      sc++;
    }
    if (sc > 0) {
      sweepRefR = sr / sc;
      sweepRefG = sg / sc;
      sweepRefB = sb / sc;
      sweepRefL = 0.299 * sweepRefR + 0.587 * sweepRefG + 0.114 * sweepRefB;
    }
  }

  const hasColorAdjust =
    params.autoWhiteBalance ||
    params.temperature !== 0 ||
    params.exposure !== 0 ||
    params.contrast !== 0 ||
    params.highlights !== 0 ||
    params.shadows !== 0 ||
    params.saturation !== 0 ||
    params.pureWhiteSweep > 0;

  if (!hasColorAdjust) return;

  const expFactor = Math.pow(2, params.exposure / 65);
  const contrastFactor = 1 + params.contrast / 100;
  const highlightsAmt = params.highlights / 100;
  const shadowsAmt = params.shadows / 100;
  const satFactor = 1 + params.saturation / 100;
  const sweepStrength = params.pureWhiteSweep / 100;

  for (let i = 0; i < n; i++) {
    const di = i * 4;
    let r = data[di] * gainR;
    let g = data[di + 1] * gainG;
    let b = data[di + 2] * gainB;

    if (sweepStrength > 0) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chromaDiff =
        Math.abs(r - sweepRefR) + Math.abs(g - sweepRefG) + Math.abs(b - sweepRefB);
      const lowLimit = Math.max(125, sweepRefL - 48 * sweepStrength);
      const hiLimit = Math.min(252, sweepRefL + 12);
      const lumWeight = smoothstep(lowLimit, hiLimit, lum);
      const chromaWeight = 1 - smoothstep(26, 92, chromaDiff);
      const push = lumWeight * chromaWeight * sweepStrength;
      if (push > 0.001) {
        r = r + (255 - r) * push;
        g = g + (255 - g) * push;
        b = b + (255 - b) * push;
      }
    }

    r *= expFactor;
    g *= expFactor;
    b *= expFactor;

    if (shadowsAmt !== 0 || highlightsAmt !== 0) {
      const rn = clamp01(r / 255);
      const gn = clamp01(g / 255);
      const bn = clamp01(b / 255);
      const lum = 0.299 * rn + 0.587 * gn + 0.114 * bn;
      const shadowMask = (1 - lum) * (1 - lum);
      const highlightMask = lum * lum;
      const delta = (shadowsAmt * 0.35 * shadowMask + highlightsAmt * 0.32 * highlightMask) * 255;
      r += delta;
      g += delta;
      b += delta;
    }

    if (params.contrast !== 0) {
      r = (r - 128) * contrastFactor + 128;
      g = (g - 128) * contrastFactor + 128;
      b = (b - 128) * contrastFactor + 128;
    }

    if (params.saturation !== 0) {
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = gray + (r - gray) * satFactor;
      g = gray + (g - gray) * satFactor;
      b = gray + (b - gray) * satFactor;
    }

    data[di] = clampByte(r);
    data[di + 1] = clampByte(g);
    data[di + 2] = clampByte(b);
  }
}

/**
 * Surgical Pure-Math Background Removal:
 *   1. Spatially-varying Coons-patch background field (tracks lighting gradients & horizon shifts locally)
 *   2. Asymmetric bright-object CIELAB separation + background-adaptive multi-scale edge barriers
 *   3. O(N) Geodesic / Minimum-Barrier propagation (prevents leaks into bright/reflective objects)
 *   4. Sharp-perimeter-verified interior hole clearing (clears mug handles & arches, preserves metal/bright faces)
 *   5. Tight edge-aware guided alpha matting + local foreground color decontamination
 */
function applyBackgroundMatting(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  chromaGradMap: Float32Array,
  w: number,
  h: number,
  params: MathPipelineParams,
  smartKeepMask: Uint8Array | null
): void {
  const n = w * h;

  // Hard Keep Region bounds (everything outside is ALWAYS deleted)
  const kr = params.keepRegion;
  const krMinX = kr ? Math.round(kr.x * w) : 0;
  const krMaxX = kr ? Math.round((kr.x + kr.width) * w) : w - 1;
  const krMinY = kr ? Math.round(kr.y * h) : 0;
  const krMaxY = kr ? Math.round((kr.y + kr.height) * h) : h - 1;

  // If ONLY keepRegion is active (without full removeBg), hard-delete outside & keep inside
  if (!params.removeBg && kr) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const insideY = y >= krMinY && y <= krMaxY;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        const lockedBySmart = smartKeepMask && smartKeepMask[p] === 1;
        if (!lockedBySmart && (!insideY || x < krMinX || x > krMaxX)) {
          data[p * 4 + 3] = 0;
        }
      }
    }
    return;
  }

  // 0. Multi-Scene Router: Sky/Horizon landscapes, Complex Nature backgrounds, and Semantic-Guided masks
  //    Coherent 4-sided studio sweeps fall directly through to the dedicated Studio Matting pipeline below.
  let sceneResult: SceneMaskResult | null = null;
  if (params.bgMode !== 'studio') {
    if (params.semanticHint) {
      if (params.semanticHint.sceneType === 'studio' && params.bgMode === 'auto') {
        sceneResult = null;
      } else if (
        params.bgMode === 'sky' ||
        params.semanticHint.sceneType === 'landscape-sky'
      ) {
        sceneResult = computeSkyHorizonMask(
          data,
          labBuf,
          gradMap,
          chromaGradMap,
          w,
          h,
          params,
          smartKeepMask
        );
      } else {
        sceneResult = computeComplexNatureMask(
          data,
          labBuf,
          gradMap,
          chromaGradMap,
          w,
          h,
          params,
          smartKeepMask
        );
      }
    } else if (params.bgMode === 'sky') {
      sceneResult = computeSkyHorizonMask(
        data,
        labBuf,
        gradMap,
        chromaGradMap,
        w,
        h,
        params,
        smartKeepMask
      );
    } else if (params.bgMode === 'nature') {
      sceneResult = computeComplexNatureMask(
        data,
        labBuf,
        gradMap,
        chromaGradMap,
        w,
        h,
        params,
        smartKeepMask
      );
    } else {
      const cls = classifyImageScene(data, labBuf, gradMap, w, h);
      if (cls.scene === 'sky-horizon') {
        sceneResult = computeSkyHorizonMask(
          data,
          labBuf,
          gradMap,
          chromaGradMap,
          w,
          h,
          params,
          smartKeepMask
        );
      } else if (cls.scene === 'complex-nature') {
        sceneResult = computeComplexNatureMask(
          data,
          labBuf,
          gradMap,
          chromaGradMap,
          w,
          h,
          params,
          smartKeepMask
        );
      }
    }
  }

  if (sceneResult) {
    const { isBg, bgDist, bgRefR, bgRefG, bgRefB, fgProtected, isSoftHorizon } = sceneResult;

    if (smartKeepMask) {
      for (let i = 0; i < n; i++) {
        if (smartKeepMask[i] === 1) isBg[i] = 0;
      }
    }

    const fgBinary = new Uint8Array(n);
    const coarseAlpha = new Float32Array(n);
    let fMinX = w;
    let fMaxX = -1;
    let fMinY = h;
    let fMaxY = -1;

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        if (!isBg[i]) {
          fgBinary[i] = 1;
          coarseAlpha[i] = 1;
          if (x < fMinX) fMinX = x;
          if (x > fMaxX) fMaxX = x;
          if (y < fMinY) fMinY = y;
          if (y > fMaxY) fMaxY = y;
        }
      }
    }

    const alpha = new Float32Array(coarseAlpha);
    const trimapRadius = isSoftHorizon
      ? Math.max(2, Math.min(7, Math.round(1.8 + params.feather * 1.4)))
      : Math.max(1, Math.min(4, Math.round(0.9 + params.feather * 0.8)));

    if (params.feather > 0.1 && fMaxX >= fMinX && fMaxY >= fMinY) {
      const guideRadius = isSoftHorizon
        ? Math.max(3, Math.min(8, Math.round(2.5 + params.feather * 1.2)))
        : Math.max(2, Math.min(5, Math.round(1.5 + params.feather * 0.7)));
      const pad = trimapRadius + guideRadius * 2 + 2;
      const roiX0 = Math.max(0, fMinX - pad);
      const roiY0 = Math.max(0, fMinY - pad);
      const roiX1 = Math.min(w - 1, fMaxX + pad);
      const roiY1 = Math.min(h - 1, fMaxY + pad);
      const roiW = roiX1 - roiX0 + 1;
      const roiH = roiY1 - roiY0 + 1;
      const rn = roiW * roiH;

      const fgRoi = new Float32Array(rn);
      for (let ry = 0; ry < roiH; ry++) {
        const srcRow = (roiY0 + ry) * w + roiX0;
        const dstRow = ry * roiW;
        for (let rx = 0; rx < roiW; rx++) {
          fgRoi[dstRow + rx] = fgBinary[srcRow + rx];
        }
      }
      const trimapAvg = blurFloatChannel(fgRoi, roiW, roiH, trimapRadius);
      const guidedRoi = guidedFilterAlphaRoi(
        labBuf,
        coarseAlpha,
        w,
        roiX0,
        roiY0,
        roiW,
        roiH,
        guideRadius,
        isSoftHorizon ? 0.004 : 0.0016
      );
      const edgeMix = Math.min(1, 0.58 + params.feather / 3.5);
      const epsTrimap = 0.002;

      for (let ry = 0; ry < roiH; ry++) {
        const y = roiY0 + ry;
        const dstRow = y * w + roiX0;
        const rRow = ry * roiW;
        for (let rx = 0; rx < roiW; rx++) {
          const rp = rRow + rx;
          const v = trimapAvg[rp];
          if (v <= epsTrimap || v >= 1 - epsTrimap) continue;
          const i = dstRow + rx;
          if (smartKeepMask && smartKeepMask[i] === 1) {
            alpha[i] = 1;
            continue;
          }
          if (kr) {
            const x = roiX0 + rx;
            if (x < krMinX || x > krMaxX || y < krMinY || y > krMaxY) {
              alpha[i] = 0;
              continue;
            }
          }
          const gVal = guidedRoi[rp];
          const crisp = isSoftHorizon ? clamp01((gVal - 0.04) / 0.92) : clamp01((gVal - 0.08) / 0.84);
          let blended = coarseAlpha[i] * (1 - edgeMix) + crisp * edgeMix;
          if (fgBinary[i] === 0 && bgDist[i] < 6.0 && !isSoftHorizon) {
            blended = 0;
          } else if (fgBinary[i] === 1 && fgProtected[i]) {
            blended = Math.max(blended, 0.85);
          }
          alpha[i] = blended;
        }
      }
    }

    const defringeStrength = params.defringe / 100;
    const doDefringe = defringeStrength > 0.01;
    const propRad = Math.max(3, trimapRadius + 2);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const a = alpha[i];
        const di = i * 4;
        data[di + 3] = clampByte(a * 255);

        if (doDefringe && a > 0.02 && a < 0.99) {
          const effA = a > 0.35 ? a : 0.35;
          const invEffA = 1 / effA;
          const unmixR = clampByte((data[di] - (1 - effA) * bgRefR[i]) * invEffA);
          const unmixG = clampByte((data[di + 1] - (1 - effA) * bgRefG[i]) * invEffA);
          const unmixB = clampByte((data[di + 2] - (1 - effA) * bgRefB[i]) * invEffA);

          let targetR = unmixR;
          let targetG = unmixG;
          let targetB = unmixB;

          let sr = 0;
          let sg = 0;
          let sb = 0;
          let sw = 0;
          const y0 = y - propRad > 0 ? y - propRad : 0;
          const y1 = y + propRad < h ? y + propRad : h - 1;
          const x0 = x - propRad > 0 ? x - propRad : 0;
          const x1 = x + propRad < w ? x + propRad : w - 1;
          for (let ny = y0; ny <= y1; ny++) {
            const dy = ny - y;
            const nRow = ny * w;
            for (let nx = x0; nx <= x1; nx++) {
              const np = nRow + nx;
              if (alpha[np] >= 0.96) {
                const dx = nx - x;
                const wt = 1 / (dx * dx + dy * dy + 0.5);
                const ndi = np * 4;
                sr += data[ndi] * wt;
                sg += data[ndi + 1] * wt;
                sb += data[ndi + 2] * wt;
                sw += wt;
              }
            }
          }

          if (sw > 0) {
            const invW = 1 / sw;
            const propBlend = clamp01(1.1 - a * 0.88);
            targetR = unmixR * (1 - propBlend) + sr * invW * propBlend;
            targetG = unmixG * (1 - propBlend) + sg * invW * propBlend;
            targetB = unmixB * (1 - propBlend) + sb * invW * propBlend;
          }

          const effDefringe = Math.min(1, defringeStrength * (1.0 + (1 - a) * 0.4));
          data[di] = clampByte(data[di] + (targetR - data[di]) * effDefringe);
          data[di + 1] = clampByte(data[di + 1] + (targetG - data[di + 1]) * effDefringe);
          data[di + 2] = clampByte(data[di + 2] + (targetB - data[di + 2]) * effDefringe);
        }
      }
    }
    return;
  }

  // 1. Spatially-varying 2D Coons-patch background field + explicit user pin overrides
  const bgField = buildBackgroundField(data, labBuf, gradMap, w, h);
  const bgPinClusters: LabCluster[] = [];
  const fgPinClusters: LabCluster[] = [];
  const fgPinPixels: number[] = [];

  for (const pin of params.pins) {
    const px = Math.max(0, Math.min(w - 1, Math.round(pin.x * (w - 1))));
    const py = Math.max(0, Math.min(h - 1, Math.round(pin.y * (h - 1))));
    const patch = samplePatchLab(data, labBuf, w, h, px, py, 3);
    if (pin.kind === 'bg') {
      bgPinClusters.push(patch);
    } else {
      fgPinClusters.push(patch);
      fgPinPixels.push(py * w + px);
    }
  }

  const edgeProtectNorm = params.edgeProtect / 100;
  const edgeBarrierWeight = edgeProtectNorm * 42;
  const adaptiveGradFloor = Math.min(0.08, Math.max(0.02, bgField.bgGradFloor * 1.15));

  const bgDist = new Float32Array(n);
  const bgChromaDist = new Float32Array(n);
  const isShadowCand = new Uint8Array(n);
  const shadowDist = new Float32Array(n);
  const bgRefR = new Uint8Array(n);
  const bgRefG = new Uint8Array(n);
  const bgRefB = new Uint8Array(n);
  const fgProtected = new Uint8Array(n);

  const numBgPins = bgPinClusters.length;
  const numFgPins = fgPinClusters.length;

  // Asymmetric CIELAB distance against local background:
  // Pixels BRIGHTER than the local background at (x, y) receive strong upward luminance weighting
  // (shadows can never brighten a backdrop, so brighter pixels are almost always bright products/highlights).
  // Darker pixels use 0.90 L* weight so reflective dark rims (e.g. left glass edge of serum bottle)
  // stand out strongly from a bright local backdrop while gentle cast shadows are handled separately.
  const asymBgLabDist = (
    l: number,
    a: number,
    b: number,
    bgL: number,
    bgA: number,
    bgB: number
  ): number => {
    const rawDl = l - bgL;
    const dl = rawDl > 1.5 ? rawDl * 2.05 : rawDl * 0.9;
    const da = (a - bgA) * 2.2;
    const db = (b - bgB) * 2.2;
    return Math.sqrt(dl * dl + da * da + db * db);
  };

  for (let p = 0; p < n; p++) {
    const li = p * 3;
    const di = p * 4;
    const l = labBuf[li];
    const a = labBuf[li + 1];
    const b = labBuf[li + 2];
    const pr = data[di];
    const pg = data[di + 1];
    const pb = data[di + 2];

    const fl = bgField.l[p];
    const fa = bgField.a[p];
    const fb = bgField.b[p];
    let refR = bgField.r[p];
    let refG = bgField.g[p];
    let refB = bgField.bl[p];

    const daF = a - fa;
    const dbF = b - fb;
    const chromaToField = Math.sqrt(daF * daF + dbF * dbF);
    const fieldChroma2 = fa * fa + fb * fb;
    const isPureChromaticSweep =
      fieldChroma2 >= 36 && chromaToField < 2.2 && l <= bgField.maxBorderL + 1.5;
    const rawDlF = l - fl;
    const dlF = !isPureChromaticSweep && rawDlF > 1.5 ? rawDlF * 2.05 : rawDlF * 0.9;
    let bestD = Math.sqrt(dlF * dlF + (daF * 2.2) * (daF * 2.2) + (dbF * 2.2) * (dbF * 2.2));
    let bestChroma = chromaToField;
    let bestBgL = fl;

    // Only explicit user "Remove Spot" pins can add extra global background clusters
    for (let c = 0; c < numBgPins; c++) {
      const cl = bgPinClusters[c];
      const d = asymBgLabDist(l, a, b, cl.l, cl.a, cl.b);
      if (d < bestD) {
        bestD = d;
        const daP = a - cl.a;
        const dbP = b - cl.b;
        bestChroma = Math.sqrt(daP * daP + dbP * dbP);
        bestBgL = cl.l;
        refR = clampByte(cl.r);
        refG = clampByte(cl.g);
        refB = clampByte(cl.bl);
      }
    }

    bgDist[p] = bestD;
    bgChromaDist[p] = bestChroma;
    bgRefR[p] = refR;
    bgRefG[p] = refG;
    bgRefB[p] = refB;

    // Illumination-invariant cast-shadow candidates (strictly darker than LOCAL bgField, never brighter):
    //   1 = Soft cast shadow on sweep: smooth low-gradient surface with tight hue/chroma match to local floor
    //       (tight chroma gate < 5.6 prevents warm cream labels/objects from posing as shadows on green/cool sweeps).
    //   2 = Tight dark floor contact shadow directly under a product base: very tight chroma match
    //       to local floor AND low chromaticity gradient (never triggered on colorful/warm/reflective edges).
    const minChroma = bestChroma < chromaToField ? bestChroma : chromaToField;

    if (bestBgL >= 42 && l < bestBgL - 1.5 && minChroma < 5.6) {
      const pSum = pr + pg + pb + 18;
      const invPSum = 1 / pSum;
      const fSum = bgField.r[p] + bgField.g[p] + bgField.bl[p] + 18;
      const invFSum = 1 / fSum;
      const dRn = pr * invPSum - bgField.r[p] * invFSum;
      const dGn = pg * invPSum - bgField.g[p] * invFSum;
      const dBn = pb * invPSum - bgField.bl[p] * invFSum;
      const normRgbErr2 = dRn * dRn + dGn * dGn + dBn * dBn;
      const effGrad = gradMap[p] > adaptiveGradFloor * 0.5 ? gradMap[p] - adaptiveGradFloor * 0.5 : 0;

      if (l >= Math.max(18, bestBgL * 0.24) && effGrad < 0.15 && normRgbErr2 < 0.056 * 0.056) {
        isShadowCand[p] = 1;
        shadowDist[p] = minChroma * 1.5 + (bestBgL - l) * 0.135;
      } else if (
        l < bestBgL - 2.0 &&
        l >= Math.max(12, bestBgL * 0.16) &&
        minChroma < 4.2 &&
        chromaGradMap[p] < 0.18
      ) {
        // Pure-floor-chroma crisp cast shadow directly underneath a product base
        // (minChroma < 4.2 excludes dark/reflective glass, black ceramic, and warm rubber soles
        //  without the dark-sRGB +18 normalization bias)
        isShadowCand[p] = 2;
        shadowDist[p] = minChroma * 1.55 + (bestBgL - l) * 0.13;
      }
    }

    if (smartKeepMask && smartKeepMask[p] === 1) {
      fgProtected[p] = 1;
    } else if (numFgPins > 0) {
      let bestFg = Infinity;
      for (let f = 0; f < numFgPins; f++) {
        const fc = fgPinClusters[f];
        const d = weightedLabDist(l, a, b, fc.l, fc.a, fc.b);
        if (d < bestFg) bestFg = d;
      }
      if (bestFg < 18 && bestFg < bestD * 1.15) {
        fgProtected[p] = 1;
      }
    }
  }

  // Local edge-bounded region protection around explicit "Keep Spot" (pin-fg) clicks:
  // protects the clicked bright/low-contrast object part even if its Lab color is near the background.
  if (fgPinPixels.length > 0) {
    const pinQ = new Int32Array(n);
    const pinVis = new Uint8Array(n);
    for (let k = 0; k < fgPinPixels.length; k++) {
      const seed = fgPinPixels[k];
      const si = seed * 3;
      const seedL = labBuf[si];
      const seedA = labBuf[si + 1];
      const seedB = labBuf[si + 2];
      let qh = 0;
      let qt = 0;
      pinVis[seed] = 1;
      fgProtected[seed] = 1;
      pinQ[qt++] = seed;
      const maxPinPixels = Math.floor(n * 0.18);

      while (qh < qt && qt < maxPinPixels) {
        const p = pinQ[qh++];
        const px = p % w;
        const py = (p - px) / w;
        const pi = p * 3;
        const tryGrow = (np: number) => {
          if (pinVis[np] || gradMap[np] > 0.22) return;
          const npi = np * 3;
          const stepD = weightedLabDist(
            labBuf[pi],
            labBuf[pi + 1],
            labBuf[pi + 2],
            labBuf[npi],
            labBuf[npi + 1],
            labBuf[npi + 2]
          );
          const seedD = weightedLabDist(labBuf[npi], labBuf[npi + 1], labBuf[npi + 2], seedL, seedA, seedB);
          if (stepD <= 7.5 && seedD <= 18) {
            pinVis[np] = 1;
            fgProtected[np] = 1;
            isShadowCand[np] = 0;
            pinQ[qt++] = np;
          }
        };
        if (px > 0) tryGrow(p - 1);
        if (px < w - 1) tryGrow(p + 1);
        if (py > 0) tryGrow(p - w);
        if (py < h - 1) tryGrow(p + w);
      }
    }
  }

  // 1b. Coons-Field-Aware Foreground Material Model (GrabCut-style subject appearance prior):
  //     Learns the actual material colors of the product from unambiguously foreground interior pixels
  //     relative to their LOCAL bgField (never border vignettes or shadows). Used lazily during geodesic
  //     propagation inside the subject bounding box so shaded label edges (e.g. cream paper label on serum)
  //     and metallic/bright trims (e.g. silver headphone hinge, shaded white edges) stay 100% intact.
  const tol = params.tolerance;
  const effectiveTol = tol + Math.min(4.5, bgField.bgLumaNoise * 0.85);
  const fgSampleMinDist = Math.min(22, Math.max(16, effectiveTol * 0.82));
  const fgSamples: number[] = [];
  let fgBoxMinX = w;
  let fgBoxMaxX = -1;
  let fgBoxMinY = h;
  let fgBoxMaxY = -1;
  const sampleStride = Math.max(2, Math.floor(Math.min(w, h) / 220));
  const marginX = Math.max(4, Math.floor(w * 0.03));
  const marginY = Math.max(4, Math.floor(h * 0.03));

  for (let y = marginY; y < h - marginY; y += sampleStride) {
    const row = y * w;
    for (let x = marginX; x < w - marginX; x += sampleStride) {
      const p = row + x;
      if (kr && (x < krMinX || x > krMaxX || y < krMinY || y > krMaxY)) continue;
      if (
        fgProtected[p] ||
        (isShadowCand[p] === 0 &&
          bgDist[p] >= fgSampleMinDist &&
          (bgDist[p] >= 22 || bgChromaDist[p] >= 4.8 || labBuf[p * 3] > bgField.l[p] + 3.8))
      ) {
        fgSamples.push(p);
        if (x < fgBoxMinX) fgBoxMinX = x;
        if (x > fgBoxMaxX) fgBoxMaxX = x;
        if (y < fgBoxMinY) fgBoxMinY = y;
        if (y > fgBoxMaxY) fgBoxMaxY = y;
      }
    }
  }

  const autoFgClusters: LabCluster[] = [];
  if (fgSamples.length >= 24 && fgBoxMaxX > fgBoxMinX && fgBoxMaxY > fgBoxMinY) {
    fgBoxMinX = Math.max(0, fgBoxMinX - 8);
    fgBoxMaxX = Math.min(w - 1, fgBoxMaxX + 8);
    fgBoxMinY = Math.max(0, fgBoxMinY - 8);
    fgBoxMaxY = Math.min(h - 1, fgBoxMaxY + 8);

    const rawClusters = runLabKMeans(data, labBuf, fgSamples, 7);
    // Keep clusters that are genuinely distinct from the local background at the subject center
    const centerP = Math.round((fgBoxMinY + fgBoxMaxY) * 0.5) * w + Math.round((fgBoxMinX + fgBoxMaxX) * 0.5);
    const cBgL = bgField.l[centerP];
    const cBgA = bgField.a[centerP];
    const cBgB = bgField.b[centerP];
    for (let c = 0; c < rawClusters.length; c++) {
      const cl = rawClusters[c];
      if (cl.count >= 4 && asymBgLabDist(cl.l, cl.a, cl.b, cBgL, cBgA, cBgB) >= 10.5) {
        autoFgClusters.push(cl);
      }
    }
  }
  const numAutoFg = autoFgClusters.length;

  // 1c. Scale-Invariant Local Structure Density Map:
  //     Subtracts the border gradient noise floor BEFORE box-blurring, then normalizes by (R / 8)
  //     so 1D/2D object contours stay resolution-invariant from 400px to 4K while 2D background
  //     noise and smooth radial/floor spotlights stay strictly ~0.000 at every resolution!
  let borderGradSum = 0;
  let borderGradCnt = 0;
  for (let x = 2; x < w - 2; x++) {
    borderGradSum += gradMap[2 * w + x] + gradMap[(h - 3) * w + x];
    borderGradCnt += 2;
  }
  for (let y = 2; y < h - 2; y++) {
    borderGradSum += gradMap[y * w + 2] + gradMap[y * w + (w - 3)];
    borderGradCnt += 2;
  }
  const borderMeanGrad = borderGradCnt > 0 ? borderGradSum / borderGradCnt : 0.02;
  const gradNoiseFloor = Math.min(0.085, Math.max(0.035, borderMeanGrad * 1.9));
  const edgeExcessBuf = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const g = gradMap[p];
    edgeExcessBuf[p] = g > gradNoiseFloor ? g - gradNoiseFloor : 0;
  }
  const densityRadius = Math.max(5, Math.min(24, Math.round(Math.min(w, h) / 44)));
  const rawDensity = blurFloatChannel(edgeExcessBuf, w, h, densityRadius);
  const densityScale = densityRadius / 8;
  const edgeDensity = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    edgeDensity[p] = rawDensity[p] * densityScale;
  }
  const innerStructFloor = 0.04;

  // 2. O(N) Edge-Barrier Geodesic Background Propagation (Doubly-Linked Dial's Bucketed Dijkstra)
  //    Starting from all clean border pixels (and Keep Region boundary / Remove Spot pins),
  //    computes the minimum barrier cost to reach every pixel from the outside background.
  //    Smooth/grainy studio sweeps & soft floor shadows have zero step-accumulation cost, whereas
  //    crossing a real object edge (bright white contour, curved glass rim, label edge) incurs a
  //    strong geodesic barrier that stops pinhole leaks from deleting bright or reflective objects.
  const maxStepJump = 10 + (100 - params.edgeProtect) * 0.13;
  const hardCliffL = 14 + (100 - params.edgeProtect) * 0.14;

  const NUM_BUCKETS = 256;
  const maxCostCap = Math.max(effectiveTol * 1.45 + 14, 48);
  const costScale = (NUM_BUCKETS - 1) / maxCostCap;
  const maxAllowedBucket = Math.min(NUM_BUCKETS - 2, Math.round(effectiveTol * costScale));

  const geoCost = new Uint16Array(n);
  geoCost.fill(0xffff);
  // Tracks ONLY cumulative edge/structure barrier cost crossed along the path (in 0.25-unit steps):
  // stays strictly 0.0 across open studio sweeps regardless of smooth lighting/color shifts!
  const barrierCost = new Uint8Array(n);
  const bucketHead = new Int32Array(NUM_BUCKETS).fill(-1);
  const prevNode = new Int32Array(n).fill(-1);
  const nextNode = new Int32Array(n).fill(-1);
  const inBucket = new Uint8Array(n); // 0=unvisited, 1=queued, 2=settled
  const isBg = new Uint8Array(n);

  const unlinkFromBucket = (p: number, oldB: number) => {
    const prev = prevNode[p];
    const next = nextNode[p];
    if (prev !== -1) {
      nextNode[prev] = next;
    } else if (bucketHead[oldB] === p) {
      bucketHead[oldB] = next;
    }
    if (next !== -1) {
      prevNode[next] = prev;
    }
    prevNode[p] = -1;
    nextNode[p] = -1;
  };

  const pushBucket = (p: number, bIdx: number) => {
    if (inBucket[p] === 1) {
      unlinkFromBucket(p, geoCost[p]);
    }
    geoCost[p] = bIdx;
    const oldHead = bucketHead[bIdx];
    prevNode[p] = -1;
    nextNode[p] = oldHead;
    if (oldHead !== -1) {
      prevNode[oldHead] = p;
    }
    bucketHead[bIdx] = p;
    inBucket[p] = 1;
  };

  // Everything strictly outside Keep Region is ALWAYS deleted (unless explicitly Smart-Circled)
  if (kr) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const outsideY = y < krMinY || y > krMaxY;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (fgProtected[p]) continue;
        if (outsideY || x < krMinX || x > krMaxX) {
          isBg[p] = 1;
          inBucket[p] = 2;
          geoCost[p] = 0;
        } else if (x === krMinX || x === krMaxX || y === krMinY || y === krMaxY) {
          if (bgDist[p] <= effectiveTol + 6 || (isShadowCand[p] === 1 && shadowDist[p] <= effectiveTol + 4)) {
            const b0 = Math.min(
              maxAllowedBucket,
              Math.round(Math.min(bgDist[p], isShadowCand[p] === 1 ? shadowDist[p] : bgDist[p]) * 0.45 * costScale)
            );
            pushBucket(p, b0);
          }
        }
      }
    }
  }

  const seedBorderPixel = (p: number) => {
    if (inBucket[p] !== 0 || fgProtected[p]) return;
    if (bgDist[p] <= effectiveTol + 6 || (isShadowCand[p] === 1 && shadowDist[p] <= effectiveTol + 4)) {
      const baseD = isShadowCand[p] === 1 ? Math.min(bgDist[p], shadowDist[p]) : bgDist[p];
      const b0 = Math.min(maxAllowedBucket, Math.round(baseD * 0.35 * costScale));
      pushBucket(p, b0);
    }
  };

  for (let x = 0; x < w; x++) {
    seedBorderPixel(x);
    seedBorderPixel((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    seedBorderPixel(y * w);
    seedBorderPixel(y * w + (w - 1));
  }

  for (const pin of params.pins) {
    if (pin.kind !== 'bg') continue;
    const px = Math.max(0, Math.min(w - 1, Math.round(pin.x * (w - 1))));
    const py = Math.max(0, Math.min(h - 1, Math.round(pin.y * (h - 1))));
    const p = py * w + px;
    if (inBucket[p] === 0 && !fgProtected[p]) {
      pushBucket(p, 0);
    }
  }

  const relaxNeighbor = (
    fromP: number,
    toP: number,
    toX: number,
    toY: number,
    curB: number,
    curCostFloat: number
  ) => {
    const state = inBucket[toP];
    if (state === 2 || fgProtected[toP]) return;
    // Non-decreasing geodesic cost: cannot lower a node already in <= current bucket
    if (state === 1 && geoCost[toP] <= curB) return;

    const toBgDist = bgDist[toP];
    const shKind = isShadowCand[toP];
    const gTo = gradMap[toP];
    const ti = toP * 3;
    const toL = labBuf[ti];
    const lAboveBg = toL - bgField.l[toP];
    const fromBarrier = barrierCost[fromP] * 0.25;
    const canTrySmoothLight =
      fromBarrier <= 1.0 &&
      bgChromaDist[toP] <= 3.2 &&
      gTo <= adaptiveGradFloor + 0.035 &&
      gradMap[fromP] <= adaptiveGradFloor + 0.035 &&
      edgeDensity[toP] <= 0.025 &&
      lAboveBg > 1.5 &&
      lAboveBg <= 26;

    // Fast rejection: neither Path A, Path B, nor Path C can ever admit this pixel
    if (toBgDist > effectiveTol && shKind !== 1 && !canTrySmoothLight) return;

    const fi = fromP * 3;
    const fromL = labBuf[fi];
    const dL = toL - fromL;
    const dLStep = dL < 0 ? -dL : dL;

    // Hard cliff protection: never step across a sharp luminance contour cliff into an object
    if (dLStep > hardCliffL && toBgDist > 8) return;

    const dA = labBuf[ti + 1] - labBuf[fi + 1];
    const dB = labBuf[ti + 2] - labBuf[fi + 2];
    const stepChroma2 = dA * dA + dB * dB;
    const dlW = dL * 0.65;
    const stepD = Math.sqrt(dlW * dlW + stepChroma2 * 4.84);

    const gExcess = gTo > adaptiveGradFloor ? gTo - adaptiveGradFloor : 0;

    let candidateCost = Infinity;
    let candidateBarrier = fromBarrier;

    // Path A: Soft cast-shadow ramp on studio sweep (smooth transitions only — never crosses sharp rims!)
    if (shKind === 1 && dLStep <= 8.0 && stepChroma2 <= 4.8 * 4.8 && stepD <= maxStepJump * 1.15) {
      const strongShadowWall = gExcess > 0.10 ? (gExcess - 0.10) * edgeBarrierWeight * 2.2 : 0;
      const edgePen = gExcess * edgeBarrierWeight * 1.4 + strongShadowWall;
      const localCost = shadowDist[toP] + edgePen;
      if (localCost <= effectiveTol + 4) {
        const realEdgePen = gExcess > 0.08 ? (gExcess - 0.08) * edgeBarrierWeight * 0.9 : 0;
        const shCost = curCostFloat + realEdgePen;
        candidateCost = localCost > shCost ? localCost : shCost;
        candidateBarrier = fromBarrier + realEdgePen;
      }
    }

    // Path B: Direct background surface traversal (respects local Coons-patch bgDist, multi-scale edges & learned FG materials)
    if (toBgDist <= effectiveTol) {
      const fA = bgField.a[toP];
      const fB = bgField.b[toP];
      const isPureChromaticSweepTo =
        fA * fA + fB * fB >= 36 && bgChromaDist[toP] < 2.2 && toL <= bgField.maxBorderL + 1.5;
      const rawBright = isPureChromaticSweepTo ? 0 : lAboveBg - 1.5;
      const brightAboveBg = rawBright > 0 ? rawBright : 0;
      const brightEdgePen = brightAboveBg > 0 ? gExcess * edgeBarrierWeight * 1.9 + brightAboveBg * 1.15 : 0;
      // Boundary-crossing gate: pure background pixels sitting 1px outside the object
      // (tiny bgDist AND tiny stepD from confirmed bg) are NOT penalized by the adjacent
      // foreground pixel's gradient — eliminating the 1-2px outer background glow halo while
      // slamming the full edge wall shut on the very first pixel that actually crosses onto the object!
      const depSignal = toBgDist > stepD * 1.55 ? toBgDist : stepD * 1.55;
      const edgeGate = depSignal <= 2.2 ? 0 : depSignal >= 5.2 ? 1 : (depSignal - 2.2) * (1 / 3.0);
      const strongEdgeWall = gExcess > 0.12 ? (gExcess - 0.12) * edgeBarrierWeight * 2.4 : 0;
      const edgePen = (gExcess * edgeBarrierWeight * 1.3 + strongEdgeWall) * edgeGate + brightEdgePen;
      let directLocalCost = toBgDist + edgePen;

      // Lazy foreground-material protection strictly inside the subject bounding box:
      // prevents background wave from eating shaded labels, silver hinges, or shaded white surfaces.
      if (
        numAutoFg > 0 &&
        directLocalCost <= effectiveTol &&
        toBgDist > effectiveTol * 0.25 &&
        toX >= fgBoxMinX &&
        toX <= fgBoxMaxX &&
        toY >= fgBoxMinY &&
        toY <= fgBoxMaxY
      ) {
        const toA = labBuf[ti + 1];
        const toB = labBuf[ti + 2];
        let minFgD = Infinity;
        for (let c = 0; c < numAutoFg; c++) {
          const cl = autoFgClusters[c];
          const fdl = (toL - cl.l) * 0.65;
          const fda = (toA - cl.a) * 2.2;
          const fdb = (toB - cl.b) * 2.2;
          const fd = Math.sqrt(fdl * fdl + fda * fda + fdb * fdb);
          if (fd < minFgD) minFgD = fd;
        }
        if (minFgD < toBgDist * 0.74 && toBgDist > Math.min(11, effectiveTol * 0.36)) {
          directLocalCost = Infinity;
        } else if (minFgD < toBgDist * 0.94) {
          directLocalCost += (toBgDist - minFgD) * 1.75;
        }
      }

      if (directLocalCost <= effectiveTol) {
        if (!(stepD > maxStepJump && toBgDist > bgDist[fromP] + 2.5 && toBgDist > effectiveTol * 0.42)) {
          const edgeStepPen =
            gExcess > 0.08
              ? ((gExcess - 0.08) * edgeBarrierWeight * 0.95 +
                  (gExcess > 0.12 ? (gExcess - 0.12) * edgeBarrierWeight * 1.6 : 0)) *
                edgeGate
              : 0;
          // Exact behind-barrier interior damping: triggers ONLY after the path has physically
          // crossed a sharp object edge wall (fromBarrier > 2.5), NEVER on open studio sweeps!
          let behindBarrierPen = 0;
          if (fromBarrier > 2.5) {
            const ed = edgeDensity[toP];
            const innerStructEx = ed > innerStructFloor ? ed - innerStructFloor : 0;
            behindBarrierPen =
              (fromBarrier > 4.0 ? 0.35 : 0.14) + innerStructEx * (28 + edgeProtectNorm * 34);
          }
          const jumpStepPen = stepD > 7.5 ? (stepD - 7.5) * 0.85 : 0;
          const brightStepPen = brightAboveBg > 1.6 ? brightAboveBg * 0.5 : 0;
          const addedBarrier = edgeStepPen + behindBarrierPen;
          const propCost = curCostFloat + addedBarrier + jumpStepPen + brightStepPen;
          const directCost = directLocalCost > propCost ? directLocalCost : propCost;
          if (directCost < candidateCost) {
            candidateCost = directCost;
            candidateBarrier = fromBarrier + addedBarrier;
          }
        }
      }
    }

    // Path C: Ultra-smooth illumination gradient / radial vignette / studio floor spotlight
    // Traverses completely featureless, zero-edge, identical-chroma lighting pools that sit
    // brighter than the linear border Coons patch, while stopping dead at any physical object contour.
    if (canTrySmoothLight && candidateCost > effectiveTol && stepD <= 1.8 && dLStep <= 2.2) {
      const smoothStep = 0.025 + gExcess * 120 + (stepD > 1.0 ? (stepD - 1.0) * 1.5 : 0);
      const smoothCost = curCostFloat + smoothStep;
      if (smoothCost < candidateCost) {
        candidateCost = smoothCost;
        candidateBarrier = fromBarrier;
      }
    }

    if (candidateCost <= effectiveTol) {
      let nextB = Math.round(candidateCost * costScale);
      if (nextB < 0) nextB = 0;
      else if (nextB > maxAllowedBucket) nextB = maxAllowedBucket;
      if (nextB < geoCost[toP]) {
        const bQuant = Math.round(candidateBarrier * 4);
        barrierCost[toP] = bQuant > 255 ? 255 : bQuant;
        pushBucket(toP, nextB);
      }
    }
  };

  for (let b = 0; b <= maxAllowedBucket; b++) {
    const curCostFloat = b / costScale;
    while (bucketHead[b] !== -1) {
      const p = bucketHead[b];
      unlinkFromBucket(p, b);
      if (inBucket[p] === 2) continue;
      inBucket[p] = 2;
      isBg[p] = 1;

      const x = p % w;
      const y = (p - x) / w;
      if (x > 0) relaxNeighbor(p, p - 1, x - 1, y, b, curCostFloat);
      if (x < w - 1) relaxNeighbor(p, p + 1, x + 1, y, b, curCostFloat);
      if (y > 0) relaxNeighbor(p, p - w, x, y - 1, b, curCostFloat);
      if (y < h - 1) relaxNeighbor(p, p + w, x, y + 1, b, curCostFloat);
    }
  }

  // 2b. O(N) Scale-Invariant Morphological Pinhole-Breach Cavity Sealer:
  //     Seals narrow pinhole leaks where background propagation squeezed through a thin zero-contrast
  //     slit on an object silhouette (e.g. shaded gray faces on a dark-background 3D object) and hollowed
  //     out the interior. Because morphological closing (dilate -> border fill -> erode) shrinks the outer
  //     silhouette back by the exact same radius R, it adds ZERO outer halo/glow on smooth objects, and
  //     strictly only restores deeply enclosed interior cavities (>= 72% surrounded by solid foreground).
  //     Any genuine open studio-backdrop hole bridged here is immediately re-evaluated by Step 3 (clearHoles).
  if (params.edgeProtect >= 20) {
    const closeR = Math.max(6, Math.min(40, Math.round(Math.min(w, h) * 0.03)));
    // Separable O(N) binary box dilation of foreground (!isBg) by radius closeR
    const dilH = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let cnt = 0;
      const initEnd = Math.min(w - 1, closeR);
      for (let x = 0; x <= initEnd; x++) if (!isBg[row + x]) cnt++;
      for (let x = 0; x < w; x++) {
        dilH[row + x] = cnt > 0 ? 1 : 0;
        const addX = x + closeR + 1;
        if (addX < w && !isBg[row + addX]) cnt++;
        const remX = x - closeR;
        if (remX >= 0 && !isBg[row + remX]) cnt--;
      }
    }
    const dilFg = new Uint8Array(n);
    for (let x = 0; x < w; x++) {
      let cnt = 0;
      const initEnd = Math.min(h - 1, closeR);
      for (let y = 0; y <= initEnd; y++) if (dilH[y * w + x]) cnt++;
      for (let y = 0; y < h; y++) {
        dilFg[y * w + x] = cnt > 0 ? 1 : 0;
        const addY = y + closeR + 1;
        if (addY < h && dilH[addY * w + x]) cnt++;
        const remY = y - closeR;
        if (remY >= 0 && dilH[remY * w + x]) cnt--;
      }
    }

    // Flood-fill genuine open exterior background from image borders on !dilFg
    const openExt = new Uint8Array(n);
    const extQ = new Int32Array(n);
    let eqH = 0;
    let eqT = 0;
    const seedExt = (p: number) => {
      if (!dilFg[p] && !openExt[p]) {
        openExt[p] = 1;
        extQ[eqT++] = p;
      }
    };
    for (let x = 0; x < w; x++) {
      seedExt(x);
      seedExt((h - 1) * w + x);
    }
    for (let y = 1; y < h - 1; y++) {
      seedExt(y * w);
      seedExt(y * w + (w - 1));
    }
    while (eqH < eqT) {
      const p = extQ[eqH++];
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && !dilFg[p - 1] && !openExt[p - 1]) {
        openExt[p - 1] = 1;
        extQ[eqT++] = p - 1;
      }
      if (x < w - 1 && !dilFg[p + 1] && !openExt[p + 1]) {
        openExt[p + 1] = 1;
        extQ[eqT++] = p + 1;
      }
      if (y > 0 && !dilFg[p - w] && !openExt[p - w]) {
        openExt[p - w] = 1;
        extQ[eqT++] = p - w;
      }
      if (y < h - 1 && !dilFg[p + w] && !openExt[p + w]) {
        openExt[p + w] = 1;
        extQ[eqT++] = p + w;
      }
    }

    // Separable O(N) binary box erosion of (!openExt) by closeR == dilation of openExt by closeR
    const eroH = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let cnt = 0;
      const initEnd = Math.min(w - 1, closeR);
      for (let x = 0; x <= initEnd; x++) if (openExt[row + x]) cnt++;
      for (let x = 0; x < w; x++) {
        eroH[row + x] = cnt > 0 ? 1 : 0;
        const addX = x + closeR + 1;
        if (addX < w && openExt[row + addX]) cnt++;
        const remX = x - closeR;
        if (remX >= 0 && openExt[row + remX]) cnt--;
      }
    }
    const sealedFg = new Uint8Array(n);
    for (let x = 0; x < w; x++) {
      let cnt = 0;
      const initEnd = Math.min(h - 1, closeR);
      for (let y = 0; y <= initEnd; y++) if (eroH[y * w + x]) cnt++;
      for (let y = 0; y < h; y++) {
        sealedFg[y * w + x] = cnt === 0 ? 1 : 0;
        const addY = y + closeR + 1;
        if (addY < h && eroH[addY * w + x]) cnt++;
        const remY = y - closeR;
        if (remY >= 0 && eroH[remY * w + x]) cnt--;
      }
    }

    // Inspect each connected component of trapped background (isBg && sealedFg):
    // restore ONLY deeply enclosed pinhole-breach cavities (>= 72% foreground perimeter),
    // never open exterior concave grooves (bottle neck corners, handle armpits) or user bg pins!
    const hasBgPinMask = new Uint8Array(n);
    for (const pin of params.pins) {
      if (pin.kind !== 'bg') continue;
      const px = Math.max(0, Math.min(w - 1, Math.round(pin.x * (w - 1))));
      const py = Math.max(0, Math.min(h - 1, Math.round(pin.y * (h - 1))));
      hasBgPinMask[py * w + px] = 1;
    }
    const cavVis = new Uint8Array(n);
    const cavBuf = extQ; // reuse buffer
    for (let i = 0; i < n; i++) {
      if (!isBg[i] || !sealedFg[i] || cavVis[i]) continue;
      let cH = 0;
      let cT = 0;
      cavVis[i] = 1;
      cavBuf[cT++] = i;
      let touchesBgPin = false;
      let fgPerim = 0;
      let extPerim = 0;
      let cavDistSum = 0;
      let cavChromaSum = 0;
      let cavZeroBarrier = 0;

      while (cH < cT) {
        const p = cavBuf[cH++];
        if (hasBgPinMask[p]) touchesBgPin = true;
        cavDistSum += bgDist[p];
        cavChromaSum += bgChromaDist[p];
        if (barrierCost[p] <= 1) cavZeroBarrier++;
        const x = p % w;
        const y = (p - x) / w;
        const visitNb = (np: number) => {
          if (!isBg[np]) {
            fgPerim++;
          } else if (!sealedFg[np]) {
            extPerim++;
          } else if (!cavVis[np]) {
            cavVis[np] = 1;
            cavBuf[cT++] = np;
          }
        };
        if (x > 0) visitNb(p - 1);
        else extPerim++;
        if (x < w - 1) visitNb(p + 1);
        else extPerim++;
        if (y > 0) visitNb(p - w);
        else extPerim++;
        if (y < h - 1) visitNb(p + w);
        else extPerim++;
      }

      const totPerim = fgPerim + extPerim;
      const enclosureRatio = totPerim > 0 ? fgPerim / totPerim : 0;
      const meanCavDist = cavDistSum / Math.max(1, cT);
      const meanCavChroma = cavChromaSum / Math.max(1, cT);
      const zeroBarrierFrac = cavZeroBarrier / Math.max(1, cT);
      // Never restore an open exterior bay of true studio/wallpaper background (e.g. gaps between
      // heads, shoulders, hair strands, or legs) that was reached with near-zero edge barrier!
      const isGenuineBackdropBay =
        meanCavDist <= 11.5 && meanCavChroma <= 4.5 && zeroBarrierFrac >= 0.45;
      if (!touchesBgPin && !isGenuineBackdropBay && cT >= 36 && enclosureRatio >= 0.86) {
        for (let k = 0; k < cT; k++) {
          isBg[cavBuf[k]] = 0;
        }
      }
    }
  }

  // 3. Sharp-Perimeter-Verified Interior Enclosed Hole Clearing
  //    Clears genuine open holes (mug handles, headphone headband arches, gaps between arms/bodies)
  //    while NEVER punching holes into brushed aluminum earcups, white labels, metallic discs, or bright surfaces!
  //    Key geometric invariant: a true hole matches the local bgField in BOTH L* and chroma, matches the
  //    backdrop's own gradient/pattern floor, AND a strong majority of its perimeter bordering foreground
  //    has a sharp physical edge jump.
  if (params.clearHoles) {
    const holeTol = Math.min(18, effectiveTol * 0.65);
    const maxChromaDiff = Math.min(5.5, Math.max(2.8, tol * 0.18));
    // Adapt gradient ceiling to subtly patterned wallpaper backdrops while staying razor-tight on smooth sweeps
    const bgPatternGrad = Math.min(0.20, Math.max(adaptiveGradFloor, bgField.bgGradFloor * 1.35));
    const seedGradCap = Math.max(0.14, Math.min(0.24, bgPatternGrad + 0.055));
    const floodGradCap = Math.max(0.16, Math.min(0.26, bgPatternGrad + 0.07));
    const probeStep = Math.max(2, Math.min(5, Math.round(Math.min(w, h) / 300)));
    const visitedHole = new Uint8Array(n);
    const compBuf = new Int32Array(n);

    for (let i = 0; i < n; i++) {
      if (isBg[i] || visitedHole[i] || fgProtected[i]) continue;
      const li = i * 3;
      const lDiff0 = labBuf[li] - bgField.l[i];
      // True background seen through a hole is never brighter than the local studio backdrop
      if (lDiff0 > 3.2 || lDiff0 < -18) continue;
      if (bgDist[i] > holeTol || bgChromaDist[i] > maxChromaDiff || gradMap[i] > seedGradCap) continue;

      let cHead = 0;
      let cTail = 0;
      visitedHole[i] = 1;
      compBuf[cTail++] = i;
      let distSum = bgDist[i];
      let chromaSum = bgChromaDist[i];
      let gradSum = gradMap[i];
      let densitySum = edgeDensity[i];
      const holeHighGradThresh = Math.max(adaptiveGradFloor + 0.045, bgPatternGrad + 0.06);
      let highGradPixels = gradMap[i] > holeHighGradThresh ? 1 : 0;
      let lSum = labBuf[li];
      let lSqSum = labBuf[li] * labBuf[li];
      let lDiffSum = lDiff0;
      let brightPixels = 0;

      const tryHoleNb = (np: number) => {
        if (isBg[np] || visitedHole[np] || fgProtected[np]) return;
        const nli = np * 3;
        const nl = labBuf[nli];
        const nlDiff = nl - bgField.l[np];
        if (
          nlDiff <= 3.5 &&
          nlDiff >= -20 &&
          bgDist[np] <= holeTol &&
          bgChromaDist[np] <= maxChromaDiff &&
          gradMap[np] <= floodGradCap
        ) {
          visitedHole[np] = 1;
          compBuf[cTail++] = np;
          distSum += bgDist[np];
          chromaSum += bgChromaDist[np];
          gradSum += gradMap[np];
          densitySum += edgeDensity[np];
          if (gradMap[np] > holeHighGradThresh) highGradPixels++;
          lSum += nl;
          lSqSum += nl * nl;
          lDiffSum += nlDiff;
          if (nlDiff > 3.2) brightPixels++;
        }
      };

      while (cHead < cTail) {
        const p = compBuf[cHead++];
        const x = p % w;
        const y = (p - x) / w;
        if (x > 0) tryHoleNb(p - 1);
        if (x < w - 1) tryHoleNb(p + 1);
        if (y > 0) tryHoleNb(p - w);
        if (y < h - 1) tryHoleNb(p + w);
      }

      const minHoleArea = Math.max(45, Math.round(n * 0.0005));
      if (cTail < minHoleArea) continue;

      const meanDist = distSum / cTail;
      const meanChroma = chromaSum / cTail;
      const meanGrad = gradSum / cTail;
      const meanDensity = densitySum / cTail;
      const highGradRatio = highGradPixels / cTail;
      const meanL = lSum / cTail;
      if (meanL < 42 && cTail < Math.max(220, Math.round(n * 0.0028))) continue;
      const lStd = Math.sqrt(Math.max(0, lSqSum / cTail - meanL * meanL));
      const meanLDiff = lDiffSum / cTail;

      // Reject bright patches, shaded radial metal sheen (high std), chroma-shifted interiors,
      // or textured/faceted 3D interiors (high internal edge density or gradient activity)
      if (
        brightPixels > cTail * 0.1 ||
        meanLDiff > 2.2 ||
        meanLDiff < -14 ||
        lStd > Math.max(4.8, bgField.bgLumaNoise * 2.4) ||
        meanDist > Math.min(8.5, holeTol * 0.58) ||
        meanChroma > Math.min(3.2, maxChromaDiff * 0.65) ||
        meanGrad > Math.max(0.065, bgPatternGrad * 1.4) ||
        meanDensity > (meanL < 42 ? 0.065 : Math.max(0.24, bgPatternGrad * 2.2)) ||
        (meanL < 42 && lStd > 2.4) ||
        highGradRatio > 0.18
      ) {
        continue;
      }

      for (let k = 0; k < cTail; k++) {
        visitedHole[compBuf[k]] = 2;
      }

      let perimTotal = 0;
      let perimSharp = 0;
      const checkPerimNb = (p: number, pi: number, x: number, y: number, np: number, dx: number, dy: number) => {
        if (visitedHole[np] === 2 || isBg[np]) return;
        perimTotal++;
        const edgeVal = gradMap[p] > gradMap[np] ? gradMap[p] : gradMap[np];
        if (edgeVal >= 0.16) {
          perimSharp++;
          return;
        }
        const npi = np * 3;
        const jump1 = weightedLabDist(
          labBuf[pi],
          labBuf[pi + 1],
          labBuf[pi + 2],
          labBuf[npi],
          labBuf[npi + 1],
          labBuf[npi + 2]
        );
        if (jump1 >= 10) {
          perimSharp++;
          return;
        }
        const ox = Math.max(0, Math.min(w - 1, x + dx * probeStep));
        const oy = Math.max(0, Math.min(h - 1, y + dy * probeStep));
        const opi = (oy * w + ox) * 3;
        const jump2 = weightedLabDist(
          labBuf[pi],
          labBuf[pi + 1],
          labBuf[pi + 2],
          labBuf[opi],
          labBuf[opi + 1],
          labBuf[opi + 2]
        );
        if (jump2 >= 15) {
          perimSharp++;
        }
      };

      for (let k = 0; k < cTail; k++) {
        const p = compBuf[k];
        const x = p % w;
        const y = (p - x) / w;
        const pi = p * 3;
        if (x > 0) checkPerimNb(p, pi, x, y, p - 1, -1, 0);
        if (x < w - 1) checkPerimNb(p, pi, x, y, p + 1, 1, 0);
        if (y > 0) checkPerimNb(p, pi, x, y, p - w, 0, -1);
        if (y < h - 1) checkPerimNb(p, pi, x, y, p + w, 0, 1);
      }

      for (let k = 0; k < cTail; k++) {
        visitedHole[compBuf[k]] = 1;
      }

      if (perimTotal > 0 && perimSharp / perimTotal >= 0.74) {
        for (let k = 0; k < cTail; k++) {
          isBg[compBuf[k]] = 1;
        }
      }
    }
  }

  // Helper: Connected-component cleanup removing detached border strips, slivers, & tiny specks
  const cleanDetachedComponents = () => {
    const visitedFg = new Uint8Array(n);
    const compQueue = new Int32Array(n);
    interface FgComp {
      pixels: Int32Array;
      size: number;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
      touchesEdge: boolean;
      hasProtected: boolean;
    }
    const comps: FgComp[] = [];

    for (let i = 0; i < n; i++) {
      if (isBg[i] || visitedFg[i]) continue;
      let cHead = 0;
      let cTail = 0;
      visitedFg[i] = 1;
      compQueue[cTail++] = i;

      let minX = w;
      let maxX = 0;
      let minY = h;
      let maxY = 0;
      let touchesEdge = false;
      let hasProtected = false;

      while (cHead < cTail) {
        const p = compQueue[cHead++];
        const x = p % w;
        const y = (p - x) / w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2) touchesEdge = true;
        if (fgProtected[p]) hasProtected = true;

        if (x > 0 && !isBg[p - 1] && !visitedFg[p - 1]) {
          visitedFg[p - 1] = 1;
          compQueue[cTail++] = p - 1;
        }
        if (x < w - 1 && !isBg[p + 1] && !visitedFg[p + 1]) {
          visitedFg[p + 1] = 1;
          compQueue[cTail++] = p + 1;
        }
        if (y > 0 && !isBg[p - w] && !visitedFg[p - w]) {
          visitedFg[p - w] = 1;
          compQueue[cTail++] = p - w;
        }
        if (y < h - 1 && !isBg[p + w] && !visitedFg[p + w]) {
          visitedFg[p + w] = 1;
          compQueue[cTail++] = p + w;
        }
      }

      comps.push({
        pixels: compQueue.slice(0, cTail),
        size: cTail,
        minX,
        maxX,
        minY,
        maxY,
        touchesEdge,
        hasProtected,
      });
    }

    if (comps.length > 1) {
      comps.sort((a, b) => b.size - a.size);
      const primary = comps[0];
      const minKeepSize = Math.max(60, Math.floor(primary.size * 0.035));
      const primSpan = Math.max(primary.maxX - primary.minX + 1, primary.maxY - primary.minY + 1);
      const nearPad = Math.max(12, Math.round(primSpan * 0.08));

      for (let c = 1; c < comps.length; c++) {
        const comp = comps[c];
        if (comp.hasProtected) continue;
        const compH = comp.maxY - comp.minY + 1;
        const compW = comp.maxX - comp.minX + 1;

        let gradSum = 0;
        let chromaSum = 0;
        let bgDistSum = 0;
        let lumaDiffSum = 0;
        let perimTotal = 0;
        let perimSharp = 0;
        for (let k = 0; k < comp.size; k++) {
          const p = comp.pixels[k];
          const gp = gradMap[p];
          gradSum += gp;
          chromaSum += bgChromaDist[p];
          bgDistSum += bgDist[p];
          lumaDiffSum += bgField.l[p] - labBuf[p * 3];
          const x = p % w;
          const y = (p - x) / w;
          const checkBorder = (np: number) => {
            if (!isBg[np]) return;
            perimTotal++;
            if (gp >= 0.11 || gradMap[np] >= 0.11) {
              perimSharp++;
            }
          };
          if (x > 0) checkBorder(p - 1);
          if (x < w - 1) checkBorder(p + 1);
          if (y > 0) checkBorder(p - w);
          if (y < h - 1) checkBorder(p + w);
        }

        const meanGrad = gradSum / comp.size;
        const meanChroma = chromaSum / comp.size;
        const meanBgDist = bgDistSum / comp.size;
        const meanDarkening = lumaDiffSum / comp.size;
        const sharpRatio = perimTotal > 0 ? perimSharp / perimTotal : 0;

        // Smooth featureless lighting gradient / studio floor spotlight island
        const isSmoothLightBlob =
          sharpRatio < 0.22 && meanGrad < 0.055 && meanChroma < 4.0;

        const isThinBorderStrip =
          (comp.minY > h * 0.9 || comp.maxY < h * 0.08) && compH < h * 0.06;
        const isSliver = compH <= 14 && compW > compH * 4;
        const isFloorShadowCrumb =
          compH <= 5 &&
          comp.size < 48 &&
          meanDarkening >= 3.0 &&
          meanChroma < 9.5 &&
          comp.minY >= primary.maxY - Math.max(12, Math.round((primary.maxY - primary.minY) * 0.12));
        const isHighContrastNearSubject =
          !isSmoothLightBlob &&
          !isFloorShadowCrumb &&
          !comp.touchesEdge &&
          comp.size >= 16 &&
          meanBgDist >= 26 &&
          comp.minX >= primary.minX - nearPad &&
          comp.maxX <= primary.maxX + nearPad &&
          comp.minY >= primary.minY - nearPad &&
          comp.maxY <= primary.maxY + nearPad;
        const isSmallDetached = comp.size < minKeepSize && !isHighContrastNearSubject;

        const isSmallEdgeArtifact =
          comp.touchesEdge &&
          comp.size < primary.size * 0.12 &&
          (comp.size < Math.max(80, Math.round(n * 0.002)) || meanBgDist < 24 || sharpRatio < 0.3);

        if (
          isSmoothLightBlob ||
          isThinBorderStrip ||
          isSliver ||
          isFloorShadowCrumb ||
          isSmallDetached ||
          isSmallEdgeArtifact
        ) {
          for (let k = 0; k < comp.size; k++) {
            const cp = comp.pixels[k];
            isBg[cp] = 1;
            if (isFloorShadowCrumb || isSliver) {
              isShadowCand[cp] = 2;
            }
          }
        }
      }
    }
  };

  // 4a. Strip detached border artifacts (e.g. bottom wood table edges) BEFORE measuring subject bounds
  if (params.morphClean) {
    cleanDetachedComponents();
  }

  // 4b. Tight Ground Contact Shadow & Projecting Shadow-Fin Cleanup
  //     Runs strictly beneath the TRUE product bottom contact line (after border strips are gone),
  //     protecting solid non-shadow bases, white midsoles above rubber outsoles, and dark glass rims.
  let subjMinY = h;
  let subjMaxY = 0;
  let fgPixelCount = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!isBg[row + x]) {
        if (y < subjMinY) subjMinY = y;
        if (y > subjMaxY) subjMaxY = y;
        fgPixelCount++;
      }
    }
  }

  let botEdgeFgCount = 0;
  const lastRow = (h - 1) * w;
  for (let x = 0; x < w; x++) {
    if (!isBg[lastRow + x]) botEdgeFgCount++;
  }
  const isSubjectCroppedAtBottom = botEdgeFgCount >= Math.round(w * 0.15);

  if (!isSubjectCroppedAtBottom && fgPixelCount > 100 && subjMaxY > subjMinY + 20) {
    const contactZoneTopY = subjMaxY - Math.max(12, Math.round((subjMaxY - subjMinY) * 0.165));
    const aboveCheckDist = Math.max(22, Math.round(h * 0.032));
    const maxShadowThick = Math.max(26, Math.round((subjMaxY - subjMinY) * 0.16));
    const contactQ = new Int32Array(n);
    let cqH = 0;
    let cqT = 0;
    let cleanedContactPixels = 0;

    // Guard: never delete a pixel if genuine non-shadow product material exists directly below it
    // (e.g. tan rubber tread or dark glass/ceramic/leather base beneath a shaded upper surface).
    // Requires >= 3 solid pixels below so a single dark JPEG-noise speck inside a cast shadow never
    // creates a 20px vertical wall blocking horizontal shadow cleanup.
    const hasSolidFgBelow = (px: number, py: number): boolean => {
      const maxCheckY = Math.min(h - 1, py + 20);
      let solidCount = 0;
      for (let ny = py + 1; ny <= maxCheckY; ny++) {
        const np = ny * w + px;
        if (!isBg[np]) {
          const nl = labBuf[np * 3];
          if (
            bgChromaDist[np] >= 10.2 ||
            nl >= bgField.l[np] - 3.0 ||
            (nl < 7.0 && bgChromaDist[np] >= 5.0)
          ) {
            solidCount++;
            if (solidCount >= 3) return true;
          }
        }
      }
      return false;
    };

    // Guard for horizontal floor-shadow fins projecting out from under a product (e.g. toe/base tails):
    // returns true if confirmed background exists directly above this pixel within aboveCheckDist.
    const hasBgDirectlyAbove = (px: number, py: number): boolean => {
      const minCheckY = Math.max(0, py - aboveCheckDist);
      for (let ny = py - 1; ny >= minCheckY; ny--) {
        if (isBg[ny * w + px]) return true;
      }
      return false;
    };

    // Guard for deep/dark under-overhang cast shadows (e.g. under an upturned sneaker toe or curved base):
    // returns true only if within maxShadowThick pixels straight up we hit confirmed background OR a
    // physical product-overhang ceiling (higher chroma, markedly brighter upper material, or sharp edge).
    // Protects tall uniform matte-black products sitting on neutral white/gray studio floors.
    const hasShadowCeilingAbove = (px: number, py: number, toL: number): boolean => {
      const minCheckY = Math.max(0, py - maxShadowThick);
      for (let ny = py - 1; ny >= minCheckY; ny--) {
        const np = ny * w + px;
        if (isBg[np]) return true;
        const upL = labBuf[np * 3];
        if (
          bgChromaDist[np] >= 10.2 ||
          upL >= toL + 18 ||
          upL >= bgField.l[np] - 4.0 ||
          gradMap[np] >= 0.24
        ) {
          return true;
        }
      }
      return false;
    };

    // Helper: returns minimum luminance step from any adjacent confirmed-bg neighbor (Infinity if none)
    const minAdjBgStepLuma = (p: number, y: number, toL: number): number => {
      let best = Infinity;
      if (isBg[p - 1]) {
        const d = Math.abs(toL - labBuf[(p - 1) * 3]);
        if (d < best) best = d;
      }
      if (isBg[p + 1]) {
        const d = Math.abs(toL - labBuf[(p + 1) * 3]);
        if (d < best) best = d;
      }
      if (y > 0 && isBg[p - w]) {
        const d = Math.abs(toL - labBuf[(p - w) * 3]);
        if (d < best) best = d;
      }
      if (y < h - 1 && isBg[p + w]) {
        const d = Math.abs(toL - labBuf[(p + w) * 3]);
        if (d < best) best = d;
      }
      return best;
    };

    // Pass 4b-1: Pure-floor-chroma contact shadows directly touching confirmed background
    for (let y = contactZoneTopY; y <= Math.min(h - 1, subjMaxY + 2); y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (isBg[p] || fgProtected[p] || bgField.l[p] < 42) continue;
        const toL = labBuf[p * 3];
        if (toL < 6 || toL >= bgField.l[p] - 2.0) continue;
        const fA = bgField.a[p];
        const fB = bgField.b[p];
        const maxPureChroma = fA * fA + fB * fB >= 25 ? 3.6 : 4.2;
        const isPureFloor = bgChromaDist[p] < maxPureChroma && chromaGradMap[p] < 0.28;
        if (!isPureFloor && isShadowCand[p] === 0) continue;
        const adjStepL = minAdjBgStepLuma(p, y, toL);
        if (adjStepL === Infinity) continue;
        const gEx = gradMap[p] > adaptiveGradFloor ? gradMap[p] - adaptiveGradFloor : 0;
        const horizLumaGrad = Math.abs(labBuf[(p + 1) * 3] - labBuf[(p - 1) * 3]);
        const vertStepFromBelow = y < h - 1 && isBg[p + w] === 1 ? labBuf[(p + w) * 3] - toL : -1;
        const isVerticalFloorPenumbra =
          vertStepFromBelow >= 1.0 &&
          vertStepFromBelow <= 12.0 &&
          horizLumaGrad < 9.0 &&
          bgChromaDist[p] < 3.0 &&
          chromaGradMap[p] < 0.24;
        // Never jump across a sharp object silhouette cliff (e.g. mug ceramic foot or bottle glass heel)
        if (!isVerticalFloorPenumbra && (adjStepL > 24 || gEx >= 0.36)) continue;
        if (hasSolidFgBelow(x, y)) continue;
        if (toL < 18 && !hasShadowCeilingAbove(x, y, toL)) continue;
        const localShadowD = bgChromaDist[p] * 1.55 + (bgField.l[p] - toL) * 0.13;
        if (
          localShadowD <= effectiveTol + 6 &&
          (isPureFloor || (gEx < 0.22 && chromaGradMap[p] < 0.14))
        ) {
          isBg[p] = 1;
          isShadowCand[p] = 2;
          contactQ[cqT++] = p;
          cleanedContactPixels++;
        }
      }
    }

    while (cqH < cqT) {
      const p = contactQ[cqH++];
      const px = p % w;
      const py = (p - px) / w;
      const pi = p * 3;
      const tryContact = (np: number, nx: number, ny: number) => {
        if (ny < contactZoneTopY || isBg[np] || fgProtected[np] || bgField.l[np] < 42) return;
        const npi = np * 3;
        const toL = labBuf[npi];
        if (toL > bgField.l[np] - 1.5 || toL < 6) return;
        const fA = bgField.a[np];
        const fB = bgField.b[np];
        const maxPureChroma = fA * fA + fB * fB >= 25 ? 3.6 : 4.2;
        const isPureFloor = bgChromaDist[np] < maxPureChroma && chromaGradMap[np] < 0.28;
        if (!isPureFloor && isShadowCand[np] === 0) return;
        const stepLuma = Math.abs(toL - labBuf[pi]);
        const gEx = gradMap[np] > adaptiveGradFloor ? gradMap[np] - adaptiveGradFloor : 0;
        const horizLumaGrad =
          nx > 0 && nx < w - 1 ? Math.abs(labBuf[(np + 1) * 3] - labBuf[(np - 1) * 3]) : 99;
        const vertStepFromBelow = ny < h - 1 && isBg[np + w] === 1 ? labBuf[(np + w) * 3] - toL : -1;
        const isVerticalFloorPenumbra =
          vertStepFromBelow >= 1.0 &&
          vertStepFromBelow <= 12.0 &&
          horizLumaGrad < 9.0 &&
          bgChromaDist[np] < 3.0 &&
          chromaGradMap[np] < 0.24;
        if (!isVerticalFloorPenumbra && gEx >= 0.38) return;
        if (hasSolidFgBelow(nx, ny)) return;
        if (toL < 18 && !hasShadowCeilingAbove(nx, ny, toL)) return;
        const dA = labBuf[npi + 1] - labBuf[pi + 1];
        const dB = labBuf[npi + 2] - labBuf[pi + 2];
        const stepChroma2 = dA * dA + dB * dB;
        const localShadowD = bgChromaDist[np] * 1.55 + (bgField.l[np] - toL) * 0.13;
        if (
          stepLuma < 14 &&
          stepChroma2 < 3.6 * 3.6 &&
          localShadowD <= effectiveTol + 6 &&
          (isPureFloor || (gEx < 0.22 && chromaGradMap[np] < 0.14))
        ) {
          isBg[np] = 1;
          isShadowCand[np] = 2;
          contactQ[cqT++] = np;
          cleanedContactPixels++;
        }
      };
      if (px > 0) tryContact(p - 1, px - 1, py);
      if (px < w - 1) tryContact(p + 1, px + 1, py);
      if (py > contactZoneTopY) tryContact(p - w, px, py - 1);
      if (py < h - 1) tryContact(p + w, px, py + 1);
    }

    // Pass 4b-2: Projecting horizontal floor-shadow fins (e.g. cast-shadow tail sticking out
    // under a curved sneaker toe or bottle base with subtle product bounce-light warmth).
    // Strictly requires confirmed background directly above AND no solid non-shadow product below.
    cqH = 0;
    cqT = 0;
    for (let y = contactZoneTopY; y <= Math.min(h - 1, subjMaxY + 2); y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (isBg[p] || fgProtected[p] || bgField.l[p] < 42) continue;
        const toL = labBuf[p * 3];
        if (toL < 10 || toL > bgField.l[p] - 3.5) continue;
        const fA = bgField.a[p];
        const fB = bgField.b[p];
        const maxFinChroma = fA * fA + fB * fB >= 25 ? 4.2 : 9.2;
        if (bgChromaDist[p] >= maxFinChroma || chromaGradMap[p] >= 0.34) continue;
        const adjStepL = minAdjBgStepLuma(p, y, toL);
        if (adjStepL === Infinity) continue;
        const gEx = gradMap[p] > adaptiveGradFloor ? gradMap[p] - adaptiveGradFloor : 0;
        if (adjStepL > 22 && gEx >= 0.24) continue;
        if (!hasBgDirectlyAbove(x, y) || hasSolidFgBelow(x, y)) continue;
        isBg[p] = 1;
        isShadowCand[p] = 2;
        contactQ[cqT++] = p;
        cleanedContactPixels++;
      }
    }

    while (cqH < cqT) {
      const p = contactQ[cqH++];
      const px = p % w;
      const py = (p - px) / w;
      const pi = p * 3;
      const tryFin = (np: number, nx: number, ny: number) => {
        if (ny < contactZoneTopY || isBg[np] || fgProtected[np] || bgField.l[np] < 42) return;
        const npi = np * 3;
        const toL = labBuf[npi];
        if (toL < 10 || toL > bgField.l[np] - 3.5) return;
        const fA = bgField.a[np];
        const fB = bgField.b[np];
        const maxFinChroma = fA * fA + fB * fB >= 25 ? 4.2 : 9.2;
        if (bgChromaDist[np] >= maxFinChroma || chromaGradMap[np] >= 0.34) return;
        const stepLuma = Math.abs(toL - labBuf[pi]);
        const dA = labBuf[npi + 1] - labBuf[pi + 1];
        const dB = labBuf[npi + 2] - labBuf[pi + 2];
        if (stepLuma >= 12 || dA * dA + dB * dB >= 3.8 * 3.8) return;
        if (!hasBgDirectlyAbove(nx, ny) || hasSolidFgBelow(nx, ny)) return;
        isBg[np] = 1;
        isShadowCand[np] = 2;
        contactQ[cqT++] = np;
        cleanedContactPixels++;
      };
      if (px > 0) tryFin(p - 1, px - 1, py);
      if (px < w - 1) tryFin(p + 1, px + 1, py);
      if (py > contactZoneTopY) tryFin(p - w, px, py - 1);
      if (py < h - 1) tryFin(p + w, px, py + 1);
    }

    // Pass 4b-3: Under-overhang smooth cast-shadow continuation (e.g. deep shadow wedge tucked
    // directly beneath an upturned sneaker toe or curved base with warm product bounce-light).
    // Radiometric physics gate:
    //   - On neutral studio floors (fieldChroma < 5), warm bounce-light from overhanging product
    //     material tints the cast shadow (up to bgChromaDist < 9.2) while staying smooth and darker.
    //   - On chromatic studio floors (fieldChroma >= 5), cast shadows keep the floor's hue tightly
    //     (bgChromaDist < 3.6), while dark matte ceramic/glass/leather objects shift toward neutral
    //     and are strictly preserved.
    // Enters ONLY through a smooth transition from an ALREADY-CONFIRMED darkened floor-shadow neighbor,
    // stops dead at sharp/chromatic outsole/base contours, and verifies an overhang ceiling above.
    cqH = 0;
    cqT = 0;
    const touchesSmoothDarkFloorShadow = (p: number, y: number, toL: number, toA: number, toB: number): boolean => {
      const checkNb = (nb: number): boolean => {
        if (!isBg[nb]) return false;
        const nbi = nb * 3;
        const nbL = labBuf[nbi];
        if (bgField.l[nb] - nbL < 6.0) return false;
        if (Math.abs(toL - nbL) > 10) return false;
        const dA = toA - labBuf[nbi + 1];
        const dB = toB - labBuf[nbi + 2];
        return dA * dA + dB * dB <= 3.8 * 3.8;
      };
      if (checkNb(p - 1) || checkNb(p + 1)) return true;
      if (y > 0 && checkNb(p - w)) return true;
      if (y < h - 1 && checkNb(p + w)) return true;
      return false;
    };

    for (let y = contactZoneTopY; y <= Math.min(h - 1, subjMaxY + 2); y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (isBg[p] || fgProtected[p] || bgField.l[p] < 48) continue;
        const pi = p * 3;
        const toL = labBuf[pi];
        if (toL < 2.5 || toL > bgField.l[p] - 4.0) continue;
        const fA = bgField.a[p];
        const fB = bgField.b[p];
        const maxOverhangChroma = fA * fA + fB * fB >= 25 ? 3.6 : 9.2;
        if (bgChromaDist[p] >= maxOverhangChroma || chromaGradMap[p] >= 0.42) continue;
        const gEx = gradMap[p] > adaptiveGradFloor ? gradMap[p] - adaptiveGradFloor : 0;
        if (gEx >= 0.40) continue;
        if (!touchesSmoothDarkFloorShadow(p, y, toL, labBuf[pi + 1], labBuf[pi + 2])) continue;
        if (hasSolidFgBelow(x, y) || !hasShadowCeilingAbove(x, y, toL)) continue;
        isBg[p] = 1;
        isShadowCand[p] = 2;
        contactQ[cqT++] = p;
        cleanedContactPixels++;
      }
    }

    while (cqH < cqT) {
      const p = contactQ[cqH++];
      const px = p % w;
      const py = (p - px) / w;
      const pi = p * 3;
      const tryOverhang = (np: number, nx: number, ny: number) => {
        if (ny < contactZoneTopY || isBg[np] || fgProtected[np] || bgField.l[np] < 48) return;
        const npi = np * 3;
        const toL = labBuf[npi];
        if (toL < 2.5 || toL > bgField.l[np] - 4.0) return;
        const fA = bgField.a[np];
        const fB = bgField.b[np];
        const maxOverhangChroma = fA * fA + fB * fB >= 25 ? 3.6 : 9.2;
        if (bgChromaDist[np] >= maxOverhangChroma || chromaGradMap[np] >= 0.42) return;
        const gEx = gradMap[np] > adaptiveGradFloor ? gradMap[np] - adaptiveGradFloor : 0;
        if (gEx >= 0.42) return;
        const stepLuma = Math.abs(toL - labBuf[pi]);
        const dA = labBuf[npi + 1] - labBuf[pi + 1];
        const dB = labBuf[npi + 2] - labBuf[pi + 2];
        if (stepLuma > 10 || dA * dA + dB * dB > 3.8 * 3.8) return;
        if (hasSolidFgBelow(nx, ny) || !hasShadowCeilingAbove(nx, ny, toL)) return;
        isBg[np] = 1;
        isShadowCand[np] = 2;
        contactQ[cqT++] = np;
        cleanedContactPixels++;
      };
      if (px > 0) tryOverhang(p - 1, px - 1, py);
      if (px < w - 1) tryOverhang(p + 1, px + 1, py);
      if (py > contactZoneTopY) tryOverhang(p - w, px, py - 1);
      if (py < h - 1) tryOverhang(p + w, px, py + 1);
    }

    // Pass 4b-4: Peel 1-4px blurred penumbra bottom crust & 1px horizontal shadow whiskers left
    // hanging beneath a newly-cleared overhang shadow. Strictly requires confirmed background/cleaned-shadow
    // directly ABOVE (bgUp === 1) so solid product bases can never be touched.
    if (cleanedContactPixels > 0) {
      for (let pass = 0; pass < 6; pass++) {
        let crustRemoved = 0;
        for (let y = contactZoneTopY + 1; y <= Math.min(h - 2, subjMaxY + 3); y++) {
          const row = y * w;
          for (let x = 1; x < w - 1; x++) {
            const p = row + x;
            if (isBg[p] || fgProtected[p] || bgField.l[p] < 42) continue;
            if (!isBg[p - w]) continue;
            const toL = labBuf[p * 3];
            const fA = bgField.a[p];
            const fB = bgField.b[p];
            const maxCrustChroma = fA * fA + fB * fB >= 25 ? 3.8 : 9.2;
            const isHorizontalWhisker = isBg[p + w] === 1;
            const maxL = isHorizontalWhisker ? bgField.l[p] + 1.5 : bgField.l[p] - 2.0;
            if (toL >= maxL || bgChromaDist[p] >= maxCrustChroma) continue;
            const bgCount = 1 + isBg[p + w] + isBg[p - 1] + isBg[p + 1];
            if (bgCount >= 2 && !hasSolidFgBelow(x, y)) {
              isBg[p] = 1;
              isShadowCand[p] = 2;
              cleanedContactPixels++;
              crustRemoved++;
            }
          }
        }
        if (crustRemoved === 0) break;
      }
    }

    // 4c. Remove any tiny shadow slivers detached by Step 4b
    if (params.morphClean && cleanedContactPixels > 0) {
      cleanDetachedComponents();
    }
  }

  // 4d. 3x3 Morphological Majority Polish (fills 1px pinholes and removes isolated 1px speckles)
  if (params.morphClean) {
    const nextBg = new Uint8Array(isBg);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (fgProtected[p]) continue;
        const bgNeighbors =
          isBg[p - w - 1] +
          isBg[p - w] +
          isBg[p - w + 1] +
          isBg[p - 1] +
          isBg[p + 1] +
          isBg[p + w - 1] +
          isBg[p + w] +
          isBg[p + w + 1];
        if (isBg[p] === 0 && bgNeighbors >= 6) {
          nextBg[p] = 1;
        } else if (isBg[p] === 1 && bgNeighbors <= 2) {
          if (!kr || (x >= krMinX && x <= krMaxX && y >= krMinY && y <= krMaxY)) {
            nextBg[p] = 0;
          }
        }
      }
    }
    isBg.set(nextBg);
  }

  // Guarantee Smart-Circled items are unconditionally preserved
  if (smartKeepMask) {
    for (let i = 0; i < n; i++) {
      if (smartKeepMask[i] === 1) {
        isBg[i] = 0;
      }
    }
  }

  // 5. Crisp Non-Erosive Trimap + ROI-Scoped Edge-Aware Guided Filter Closed-Form Alpha Matting
  //    Solid foreground stays 1.0 (never eroded on low-contrast bright or reflective glass rims),
  //    while a tight edge-hugging trimap snaps sub-pixel alpha cleanly to the true physical contour.
  const fgBinary = new Uint8Array(n);
  const coarseAlpha = new Float32Array(n);
  let fMinX = w;
  let fMaxX = -1;
  let fMinY = h;
  let fMaxY = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!isBg[i]) {
        fgBinary[i] = 1;
        coarseAlpha[i] = 1;
        if (x < fMinX) fMinX = x;
        if (x > fMaxX) fMaxX = x;
        if (y < fMinY) fMinY = y;
        if (y > fMaxY) fMaxY = y;
      }
    }
  }

  const alpha = new Float32Array(coarseAlpha);
  const trimapRadius = Math.max(1, Math.min(4, Math.round(0.8 + params.feather * 0.75)));

  if (params.feather > 0.1 && fMaxX >= fMinX && fMaxY >= fMinY) {
    const guideRadius = Math.max(2, Math.min(5, Math.round(1.5 + params.feather * 0.7)));
    const pad = trimapRadius + guideRadius * 2 + 2;
    const roiX0 = Math.max(0, fMinX - pad);
    const roiY0 = Math.max(0, fMinY - pad);
    const roiX1 = Math.min(w - 1, fMaxX + pad);
    const roiY1 = Math.min(h - 1, fMaxY + pad);
    const roiW = roiX1 - roiX0 + 1;
    const roiH = roiY1 - roiY0 + 1;
    const rn = roiW * roiH;

    // Build Trimap inside ROI using separable box blur
    const fgRoi = new Float32Array(rn);
    for (let ry = 0; ry < roiH; ry++) {
      const srcRow = (roiY0 + ry) * w + roiX0;
      const dstRow = ry * roiW;
      for (let rx = 0; rx < roiW; rx++) {
        fgRoi[dstRow + rx] = fgBinary[srcRow + rx];
      }
    }
    const trimapAvg = blurFloatChannel(fgRoi, roiW, roiH, trimapRadius);
    const guidedRoi = guidedFilterAlphaRoi(
      labBuf,
      coarseAlpha,
      w,
      roiX0,
      roiY0,
      roiW,
      roiH,
      guideRadius,
      0.0014
    );
    const edgeMix = Math.min(1, 0.55 + params.feather / 3.5);
    const epsTrimap = 0.002;

    const pureBgClampTol = Math.max(8, effectiveTol * 0.4);

    for (let ry = 0; ry < roiH; ry++) {
      const y = roiY0 + ry;
      const dstRow = y * w + roiX0;
      const rRow = ry * roiW;
      for (let rx = 0; rx < roiW; rx++) {
        const rp = rRow + rx;
        const v = trimapAvg[rp];
        if (v <= epsTrimap || v >= 1 - epsTrimap) continue;
        const i = dstRow + rx;
        if (smartKeepMask && smartKeepMask[i] === 1) {
          alpha[i] = 1;
          continue;
        }
        if (kr) {
          const x = roiX0 + rx;
          if (x < krMinX || x > krMaxX || y < krMinY || y > krMaxY) {
            alpha[i] = 0;
            continue;
          }
        }
        const gVal = guidedRoi[rp];
        const crisp = clamp01((gVal - 0.08) / 0.84);
        let blended = coarseAlpha[i] * (1 - edgeMix) + crisp * edgeMix;

        if (fgBinary[i] === 0) {
          // NEVER create a translucent glow halo on confirmed pure-background or shadow pixels
          if (bgDist[i] < pureBgClampTol || isShadowCand[i] > 0) {
            blended = 0;
          } else {
            // Only true sub-pixel anti-aliased edge transitions keep subtle alpha
            const aaWeight = smoothstep(pureBgClampTol, pureBgClampTol + 10, bgDist[i]);
            blended = Math.min(blended * aaWeight, 0.48);
          }
        } else {
          // On the foreground side, keep explicitly protected pixels solid,
          // while gently tapering outer background-tinted fringe pixels.
          if (fgProtected[i]) {
            blended = Math.max(blended, 0.82);
          } else if (
            v < 0.72 &&
            bgDist[i] < pureBgClampTol * 1.15 &&
            bgChromaDist[i] < 4.2 &&
            labBuf[i * 3] <= bgField.l[i] + 1.5
          ) {
            blended *= smoothstep(2.5, pureBgClampTol * 1.15, bgDist[i]);
          }
        }
        alpha[i] = blended;
      }
    }
  }

  // 6. Fast Zero-Allocation Edge-Only Foreground Color Estimation & Spill Unmixing (Decontamination)
  const defringeStrength = params.defringe / 100;
  const doDefringe = defringeStrength > 0.01;
  const propRad = Math.max(3, trimapRadius + 2);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const a = alpha[i];
      const di = i * 4;
      data[di + 3] = clampByte(a * 255);

      if (doDefringe && a > 0.02 && a < 0.99) {
        const effA = a > 0.35 ? a : 0.35;
        const invEffA = 1 / effA;
        const unmixR = clampByte((data[di] - (1 - effA) * bgRefR[i]) * invEffA);
        const unmixG = clampByte((data[di + 1] - (1 - effA) * bgRefG[i]) * invEffA);
        const unmixB = clampByte((data[di + 2] - (1 - effA) * bgRefB[i]) * invEffA);

        let targetR = unmixR;
        let targetG = unmixG;
        let targetB = unmixB;

        // Sample nearby solid interior foreground pixels (alpha >= 0.96) weighted by inverse distance
        // so anti-aliased silhouette pixels inherit clean object color instead of backdrop spill.
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let sw = 0;
        const y0 = y - propRad > 0 ? y - propRad : 0;
        const y1 = y + propRad < h ? y + propRad : h - 1;
        const x0 = x - propRad > 0 ? x - propRad : 0;
        const x1 = x + propRad < w ? x + propRad : w - 1;
        for (let ny = y0; ny <= y1; ny++) {
          const dy = ny - y;
          const nRow = ny * w;
          for (let nx = x0; nx <= x1; nx++) {
            const np = nRow + nx;
            if (alpha[np] >= 0.96) {
              const dx = nx - x;
              const wt = 1 / (dx * dx + dy * dy + 0.5);
              const ndi = np * 4;
              sr += data[ndi] * wt;
              sg += data[ndi + 1] * wt;
              sb += data[ndi + 2] * wt;
              sw += wt;
            }
          }
        }

        if (sw > 0) {
          const invW = 1 / sw;
          const propBlend = clamp01(1.12 - a * 0.9);
          targetR = unmixR * (1 - propBlend) + sr * invW * propBlend;
          targetG = unmixG * (1 - propBlend) + sg * invW * propBlend;
          targetB = unmixB * (1 - propBlend) + sb * invW * propBlend;
        }

        const effDefringe = Math.min(1, defringeStrength * (1.0 + (1 - a) * 0.45));
        data[di] = clampByte(data[di] + (targetR - data[di]) * effDefringe);
        data[di + 1] = clampByte(data[di + 1] + (targetG - data[di + 1]) * effDefringe);
        data[di + 2] = clampByte(data[di + 2] + (targetB - data[di + 2]) * effDefringe);
      }
    }
  }
}

/**
 * Pure-buffer matting entry point (no DOM dependencies) for deterministic matting on raw RGBA buffers.
 */
export function runMattingOnRgbaBuffer(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: MathPipelineParams
): void {
  const n = w * h;
  const labBuf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const di = i * 4;
    rgbToLab(data[di], data[di + 1], data[di + 2], labBuf, i * 3);
  }
  const { gradMap, chromaGradMap } = computeGradientMaps(data, labBuf, w, h);
  const smartKeepMask =
    params.smartKeepLoops.length > 0
      ? detectSmartKeepMask(data, labBuf, gradMap, w, h, params.smartKeepLoops)
      : null;
  applyBackgroundMatting(data, labBuf, gradMap, chromaGradMap, w, h, params, smartKeepMask);
}

/**
 * Fast (<5ms) client-side scene analyzer used to detect whether an image is a uniform studio sweep,
 * an open sky/horizon landscape, or a complex nature/outdoor scene.
 */
export function analyzeImageScene(sourceImg: HTMLImageElement): DetectedSceneKind {
  const natW = sourceImg.naturalWidth || sourceImg.width;
  const natH = sourceImg.naturalHeight || sourceImg.height;
  if (!natW || !natH) return 'studio';
  const scale = Math.min(1, 256 / Math.max(natW, natH));
  const w = Math.max(32, Math.round(natW * scale));
  const h = Math.max(32, Math.round(natH * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 'studio';
  ctx.drawImage(sourceImg, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const labBuf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const di = i * 4;
    rgbToLab(data[di], data[di + 1], data[di + 2], labBuf, i * 3);
  }
  const { gradMap } = computeGradientMaps(data, labBuf, w, h);
  return detectSceneCategoryFromRgba(data, labBuf, gradMap, w, h);
}

/**
 * Render a translucent cobalt highlight + crisp 2px silhouette outline for detected Smart-Keep items
 */
function buildSelectionOverlayCanvas(
  mask: Uint8Array,
  w: number,
  h: number
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const out = img.data;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      if (mask[p] !== 1) continue;

      // Check 2px neighborhood to draw a crisp solid outline around the detected item
      let isBorder = false;
      for (let dy = -2; dy <= 2 && !isBorder; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) {
          isBorder = true;
          break;
        }
        const nRow = ny * w;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w || mask[nRow + nx] !== 1) {
            isBorder = true;
            break;
          }
        }
      }

      const di = p * 4;
      if (isBorder) {
        out[di] = 37;
        out[di + 1] = 99;
        out[di + 2] = 235;
        out[di + 3] = 242;
      } else {
        out[di] = 37;
        out[di + 1] = 99;
        out[di + 2] = 235;
        out[di + 3] = 56;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c;
}

function findAlphaBounds(
  data: Uint8ClampedArray,
  w: number,
  h: number
): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  baseMinX: number;
  baseMaxX: number;
  hasAnyAlpha: boolean;
} {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let transparentCount = 0;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const a = data[(row + x) * 4 + 3];
      if (a > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        transparentCount++;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      minX: 0,
      minY: 0,
      maxX: w - 1,
      maxY: h - 1,
      baseMinX: Math.round(w * 0.2),
      baseMaxX: Math.round(w * 0.8),
      hasAnyAlpha: false,
    };
  }

  const bandTop = Math.max(minY, maxY - Math.max(4, Math.round((maxY - minY) * 0.1)));
  let baseMinX = maxX;
  let baseMaxX = minX;
  for (let y = bandTop; y <= maxY; y++) {
    const row = y * w;
    for (let x = minX; x <= maxX; x++) {
      if (data[(row + x) * 4 + 3] > 60) {
        if (x < baseMinX) baseMinX = x;
        if (x > baseMaxX) baseMaxX = x;
      }
    }
  }
  if (baseMaxX <= baseMinX) {
    baseMinX = minX;
    baseMaxX = maxX;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    baseMinX,
    baseMaxX,
    hasAnyAlpha: transparentCount > w * h * 0.01,
  };
}

function paintBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: BackdropMode,
  customHex: string
): void {
  if (mode === 'transparent') {
    ctx.clearRect(0, 0, w, h);
    return;
  }

  if (mode === 'pure-white') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (mode === 'warm-stone') {
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.42,
      w * 0.08,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.78
    );
    grad.addColorStop(0, '#F7F4EE');
    grad.addColorStop(1, '#E7E1D6');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (mode === 'cool-studio') {
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.4,
      w * 0.05,
      w * 0.5,
      h * 0.52,
      Math.max(w, h) * 0.8
    );
    grad.addColorStop(0, '#F5F7FA');
    grad.addColorStop(1, '#DCE2EB');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (mode === 'charcoal') {
    const grad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.42,
      w * 0.05,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.78
    );
    grad.addColorStop(0, '#252932');
    grad.addColorStop(1, '#121418');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  ctx.fillStyle = /^#[0-9A-Fa-f]{6}$/.test(customHex) ? customHex : '#F3EFE8';
  ctx.fillRect(0, 0, w, h);
}

export interface MathRenderOutput {
  dataUrl: string;
  selectionOverlayUrl: string | null;
  width: number;
  height: number;
  hasAlpha: boolean;
  computeMs: number;
  transform: ViewportTransform;
}

export function runMathPipeline(
  sourceImage: HTMLImageElement,
  params: MathPipelineParams,
  options: {
    resolution?: ExportResolution;
    customWidth?: number;
    customHeight?: number;
    previewMaxDim?: number;
    format?: ExportFormat;
    jpegQuality?: number;
    includeSelectionOverlay?: boolean;
  } = {}
): MathRenderOutput {
  const t0 = performance.now();
  const srcW = sourceImage.naturalWidth || sourceImage.width;
  const srcH = sourceImage.naturalHeight || sourceImage.height;

  const workMax = options.previewMaxDim
    ? Math.min(960, options.previewMaxDim)
    : Math.min(2200, Math.max(srcW, srcH));
  const scaleWork = Math.min(1, workMax / Math.max(1, Math.max(srcW, srcH)));
  const workW = Math.max(1, Math.round(srcW * scaleWork));
  const workH = Math.max(1, Math.round(srcH * scaleWork));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!workCtx) {
    throw new Error('Could not initialize 2D canvas context');
  }

  workCtx.imageSmoothingEnabled = true;
  workCtx.imageSmoothingQuality = 'high';
  workCtx.drawImage(sourceImage, 0, 0, workW, workH);

  const imgData = workCtx.getImageData(0, 0, workW, workH);
  const data = imgData.data;

  if (params.healSpots.length > 0) {
    applySpotHealing(data, workW, workH, params.healSpots);
  }

  applyPhotometricAdjustments(data, workW, workH, params);

  if (params.despeckle > 0) {
    applyDespeckle(data, workW, workH, params.despeckle);
  }

  if (params.sharpen > 0) {
    applyUnsharpMask(data, workW, workH, params.sharpen);
  }

  const needsAlphaPass = params.removeBg || params.keepRegion !== null;
  const hasSmartLoops = params.smartKeepLoops.length > 0;
  let smartKeepMask: Uint8Array | null = null;

  if (needsAlphaPass || hasSmartLoops) {
    const n = workW * workH;
    const labBuf = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const di = i * 4;
      rgbToLab(data[di], data[di + 1], data[di + 2], labBuf, i * 3);
    }
    const { gradMap, chromaGradMap } = computeGradientMaps(data, labBuf, workW, workH);

    if (hasSmartLoops) {
      smartKeepMask = detectSmartKeepMask(
        data,
        labBuf,
        gradMap,
        workW,
        workH,
        params.smartKeepLoops
      );
    }

    if (needsAlphaPass) {
      applyBackgroundMatting(
        data,
        labBuf,
        gradMap,
        chromaGradMap,
        workW,
        workH,
        params,
        smartKeepMask
      );
    }
  }

  workCtx.putImageData(imgData, 0, 0);

  // Build optional detected-item highlight overlay canvas in work space
  let overlaySrcCanvas: HTMLCanvasElement | null = null;
  if (options.includeSelectionOverlay && smartKeepMask) {
    overlaySrcCanvas = buildSelectionOverlayCanvas(smartKeepMask, workW, workH);
  }

  let subjectCanvas = workCanvas;
  if (params.rotateDeg !== 0 || params.flipH) {
    const rad = (params.rotateDeg * Math.PI) / 180;
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));
    const rotW = Math.max(1, Math.round(workW * absCos + workH * absSin));
    const rotH = Math.max(1, Math.round(workW * absSin + workH * absCos));

    const rotateCanvas = (srcC: HTMLCanvasElement) => {
      const rotCanvas = document.createElement('canvas');
      rotCanvas.width = rotW;
      rotCanvas.height = rotH;
      const rCtx = rotCanvas.getContext('2d', { willReadFrequently: true })!;
      rCtx.translate(rotW / 2, rotH / 2);
      if (params.flipH) rCtx.scale(-1, 1);
      if (params.rotateDeg !== 0) rCtx.rotate(rad);
      rCtx.drawImage(srcC, -workW / 2, -workH / 2);
      return rotCanvas;
    };

    subjectCanvas = rotateCanvas(workCanvas);
    if (overlaySrcCanvas) {
      overlaySrcCanvas = rotateCanvas(overlaySrcCanvas);
    }
  }

  const subW = subjectCanvas.width;
  const subH = subjectCanvas.height;
  const subCtx = subjectCanvas.getContext('2d', { willReadFrequently: true })!;
  const subData = subCtx.getImageData(0, 0, subW, subH).data;
  const bounds = needsAlphaPass
    ? findAlphaBounds(subData, subW, subH)
    : {
        minX: 0,
        minY: 0,
        maxX: subW - 1,
        maxY: subH - 1,
        baseMinX: Math.round(subW * 0.2),
        baseMaxX: Math.round(subW * 0.8),
        hasAnyAlpha: false,
      };

  const resolution = options.resolution ?? 'original';
  const { width: outW, height: outH } = computeTargetDimensions(
    srcW,
    srcH,
    params.aspectRatio,
    resolution,
    options.previewMaxDim,
    options.customWidth,
    options.customHeight
  );

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d')!;
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  const isTransparentExport =
    needsAlphaPass && params.backdrop === 'transparent' && options.format !== 'jpeg';

  const effectiveBackdrop: BackdropMode = !needsAlphaPass
    ? params.aspectRatio !== 'original'
      ? params.backdrop === 'transparent'
        ? 'pure-white'
        : params.backdrop
      : 'transparent'
    : options.format === 'jpeg' && params.backdrop === 'transparent'
      ? 'pure-white'
      : params.backdrop;

  paintBackdrop(outCtx, outW, outH, effectiveBackdrop, params.customBackdropHex);

  let cropX = 0;
  let cropY = 0;
  let cropW = subW;
  let cropH = subH;
  let drawX = 0;
  let drawY = 0;
  let drawW = outW;
  let drawH = outH;

  if (needsAlphaPass && params.autoCenter && bounds.hasAnyAlpha) {
    cropX = bounds.minX;
    cropY = bounds.minY;
    cropW = Math.max(1, bounds.maxX - bounds.minX + 1);
    cropH = Math.max(1, bounds.maxY - bounds.minY + 1);

    const fill = Math.max(0.45, Math.min(0.95, params.fillRatio));
    const scale = Math.min((outW * fill) / cropW, (outH * fill) / cropH);
    drawW = cropW * scale;
    drawH = cropH * scale;
    drawX = (outW - drawW) / 2;
    const shadowLift = params.shadowEnabled ? outH * 0.02 : 0;
    drawY = (outH - drawH) / 2 - shadowLift;
  } else {
    const scale = Math.min(outW / subW, outH / subH);
    drawW = subW * scale;
    drawH = subH * scale;
    drawX = (outW - drawW) / 2;
    drawY = (outH - drawH) / 2;
  }

  if (needsAlphaPass && params.shadowEnabled && bounds.hasAnyAlpha) {
    const scaleX = drawW / Math.max(1, cropW);
    const baseLeft = drawX + (bounds.baseMinX - cropX) * scaleX;
    const baseRight = drawX + (bounds.baseMaxX - cropX) * scaleX;
    const baseCenterX = (baseLeft + baseRight) / 2;
    const baseWidth = Math.max(drawW * 0.35, baseRight - baseLeft);
    const baseY = drawY + drawH + (params.shadowOffsetY / 100) * outH * 0.35;

    const op = clamp01(params.shadowOpacity / 100);
    const blurPx = Math.max(2, (params.shadowBlur / 600) * Math.max(outW, outH));

    outCtx.save();
    outCtx.filter = `blur(${blurPx.toFixed(1)}px)`;
    outCtx.fillStyle = `rgba(12, 14, 18, ${(op * 0.55).toFixed(3)})`;
    outCtx.beginPath();
    outCtx.ellipse(
      baseCenterX,
      baseY,
      baseWidth * 0.54,
      Math.max(4, drawH * 0.042),
      0,
      0,
      Math.PI * 2
    );
    outCtx.fill();

    outCtx.filter = `blur(${Math.max(1.5, blurPx * 0.32).toFixed(1)}px)`;
    outCtx.fillStyle = `rgba(8, 10, 14, ${(op * 0.78).toFixed(3)})`;
    outCtx.beginPath();
    outCtx.ellipse(
      baseCenterX,
      baseY - Math.max(1, outH * 0.004),
      baseWidth * 0.44,
      Math.max(2, drawH * 0.016),
      0,
      0,
      Math.PI * 2
    );
    outCtx.fill();
    outCtx.restore();
  }

  outCtx.drawImage(subjectCanvas, cropX, cropY, cropW, cropH, drawX, drawY, drawW, drawH);

  // Project detected-item selection highlight into the exact same output viewport coordinates
  let selectionOverlayUrl: string | null = null;
  if (overlaySrcCanvas) {
    const ovOut = document.createElement('canvas');
    ovOut.width = outW;
    ovOut.height = outH;
    const ovCtx = ovOut.getContext('2d')!;
    ovCtx.imageSmoothingEnabled = true;
    ovCtx.drawImage(overlaySrcCanvas, cropX, cropY, cropW, cropH, drawX, drawY, drawW, drawH);
    selectionOverlayUrl = ovOut.toDataURL('image/png');
  }

  const mime = options.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const quality = options.format === 'jpeg' ? (options.jpegQuality ?? 0.92) : undefined;
  const dataUrl = outCanvas.toDataURL(mime, quality);
  const computeMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    dataUrl,
    selectionOverlayUrl,
    width: outW,
    height: outH,
    hasAlpha: isTransparentExport,
    computeMs,
    transform: {
      subW,
      subH,
      cropX,
      cropY,
      cropW,
      cropH,
      drawX,
      drawY,
      drawW,
      drawH,
      outW,
      outH,
    },
  };
}
