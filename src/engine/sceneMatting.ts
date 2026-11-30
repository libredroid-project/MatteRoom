import {
  DetectedSceneKind,
  MathPipelineParams,
  SemanticSceneHint,
} from '../types/studio';

export interface SceneLabCluster {
  l: number;
  a: number;
  b: number;
  r: number;
  g: number;
  bl: number;
  count: number;
}

export interface SceneClassification {
  scene: 'studio' | 'sky-horizon' | 'complex-nature';
  topL: number;
  botL: number;
  topB: number;
  botB: number;
  topGrad: number;
  botGrad: number;
  borderSpread: number;
  meanBorderGrad: number;
}

export interface SceneMaskResult {
  isBg: Uint8Array;
  bgDist: Float32Array;
  bgRefR: Uint8Array;
  bgRefG: Uint8Array;
  bgRefB: Uint8Array;
  fgProtected: Uint8Array;
  isSoftHorizon: boolean;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function fastBoxBlur(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  const n = w * h;
  const r = Math.max(1, Math.round(radius));
  const win = 2 * r + 1;
  const invWin = 1 / win;
  const tmp = new Float32Array(n);
  const dst = new Float32Array(n);
  const wM1 = w - 1;
  const hM1 = h - 1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = src[row] * (r + 1);
    for (let k = 1; k <= r; k++) {
      acc += src[row + (k < w ? k : wM1)];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * invWin;
      const prev = x - r > 0 ? x - r : 0;
      const next = x + r + 1 < w ? x + r + 1 : wM1;
      acc += src[row + next] - src[row + prev];
    }
  }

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
 * Fast O(N) local luminance standard deviation map (separates smooth sky/clouds/bokeh
 * from textured pine needles, mountain crags, grass blades, and sharp foreground details).
 */
function computeLocalLumaStd(
  labBuf: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  const n = w * h;
  const lCh = new Float32Array(n);
  const l2Ch = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = labBuf[i * 3];
    lCh[i] = l;
    l2Ch[i] = l * l;
  }
  const meanL = fastBoxBlur(lCh, w, h, radius);
  const meanL2 = fastBoxBlur(l2Ch, w, h, radius);
  const std = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = meanL2[i] - meanL[i] * meanL[i];
    std[i] = v > 0 ? Math.sqrt(v) : 0;
  }
  return std;
}

function runSceneKMeans(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  sampleIndices: number[],
  k: number
): SceneLabCluster[] {
  if (sampleIndices.length === 0) return [];
  const count = sampleIndices.length;
  const actualK = Math.min(k, count);
  const centersL = new Float32Array(actualK);
  const centersA = new Float32Array(actualK);
  const centersB = new Float32Array(actualK);

  // K-means++ style deterministic spread initialization
  const firstIdx = sampleIndices[0];
  centersL[0] = labBuf[firstIdx * 3];
  centersA[0] = labBuf[firstIdx * 3 + 1];
  centersB[0] = labBuf[firstIdx * 3 + 2];

  const minD2 = new Float32Array(count).fill(Infinity);
  for (let c = 1; c < actualK; c++) {
    let bestIdx = 0;
    let bestVal = -1;
    const prevL = centersL[c - 1];
    const prevA = centersA[c - 1];
    const prevB = centersB[c - 1];
    for (let i = 0; i < count; i++) {
      const p = sampleIndices[i] * 3;
      const dl = labBuf[p] - prevL;
      const da = labBuf[p + 1] - prevA;
      const db = labBuf[p + 2] - prevB;
      const d2 = dl * dl + (da * da + db * db) * 2.2;
      if (d2 < minD2[i]) minD2[i] = d2;
      if (minD2[i] > bestVal) {
        bestVal = minD2[i];
        bestIdx = i;
      }
    }
    const chosen = sampleIndices[bestIdx] * 3;
    centersL[c] = labBuf[chosen];
    centersA[c] = labBuf[chosen + 1];
    centersB[c] = labBuf[chosen + 2];
  }

  const assign = new Uint8Array(count);
  const sumL = new Float64Array(actualK);
  const sumA = new Float64Array(actualK);
  const sumB = new Float64Array(actualK);
  const sumR = new Float64Array(actualK);
  const sumG = new Float64Array(actualK);
  const sumBl = new Float64Array(actualK);
  const counts = new Int32Array(actualK);

  for (let iter = 0; iter < 8; iter++) {
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    sumR.fill(0);
    sumG.fill(0);
    sumBl.fill(0);
    counts.fill(0);

    for (let i = 0; i < count; i++) {
      const p = sampleIndices[i];
      const li = p * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < actualK; c++) {
        const dl = l - centersL[c];
        const da = a - centersA[c];
        const db = b - centersB[c];
        const d = dl * dl + (da * da + db * db) * 2.2;
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      assign[i] = bestC;
      counts[bestC]++;
      sumL[bestC] += l;
      sumA[bestC] += a;
      sumB[bestC] += b;
      const di = p * 4;
      sumR[bestC] += data[di];
      sumG[bestC] += data[di + 1];
      sumBl[bestC] += data[di + 2];
    }

    for (let c = 0; c < actualK; c++) {
      if (counts[c] > 0) {
        centersL[c] = sumL[c] / counts[c];
        centersA[c] = sumA[c] / counts[c];
        centersB[c] = sumB[c] / counts[c];
      }
    }
  }

  const out: SceneLabCluster[] = [];
  for (let c = 0; c < actualK; c++) {
    if (counts[c] > 0) {
      out.push({
        l: centersL[c],
        a: centersA[c],
        b: centersB[c],
        r: sumR[c] / counts[c],
        g: sumG[c] / counts[c],
        bl: sumBl[c] / counts[c],
        count: counts[c],
      });
    }
  }
  out.sort((x, y) => y.count - x.count);
  return out;
}

function labDistClusters(
  l: number,
  a: number,
  b: number,
  clusters: SceneLabCluster[],
  lWeight = 0.9,
  chromaWeight = 1.85
): { dist: number; idx: number } {
  let best = Infinity;
  let bestIdx = 0;
  for (let c = 0; c < clusters.length; c++) {
    const cl = clusters[c];
    const dl = (l - cl.l) * lWeight;
    const da = (a - cl.a) * chromaWeight;
    const db = (b - cl.b) * chromaWeight;
    const d = Math.sqrt(dl * dl + da * da + db * db);
    if (d < best) {
      best = d;
      bestIdx = c;
    }
  }
  return { dist: best, idx: bestIdx };
}

function rasterizeNormalizedPolygons(
  polygons: Array<Array<{ x: number; y: number }>>,
  w: number,
  h: number
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const xs: number[] = [];
  for (const poly of polygons) {
    if (poly.length < 3) continue;
    const pts = poly.map((pt) => ({
      x: clamp01(pt.x) * (w - 1),
      y: clamp01(pt.y) * (h - 1),
    }));
    let minY = h - 1;
    let maxY = 0;
    for (const pt of pts) {
      if (pt.y < minY) minY = Math.max(0, Math.floor(pt.y));
      if (pt.y > maxY) maxY = Math.min(h - 1, Math.ceil(pt.y));
    }
    for (let y = minY; y <= maxY; y++) {
      xs.length = 0;
      const py = y + 0.5;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const yi = pts[i].y;
        const yj = pts[j].y;
        if ((yi > py) !== (yj > py)) {
          xs.push(pts[i].x + ((py - yi) * (pts[j].x - pts[i].x)) / (yj - yi));
        }
      }
      xs.sort((a, b) => a - b);
      const row = y * w;
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k]));
        const x1 = Math.min(w - 1, Math.floor(xs[k + 1]));
        for (let x = x0; x <= x1; x++) {
          mask[row + x] = 1;
        }
      }
    }
  }
  return mask;
}

/**
 * Classifies an image's background structure in <2ms using multi-zone border Lab & texture statistics:
 *   - 'studio': Coherent 4-sided backdrop (uniform sweep, gradient, tabletop, dark 3D backdrop)
 *   - 'sky-horizon': Open sky/clouds/overcast atmosphere on top & upper sides above distinct terrain below
 *   - 'complex-nature': Heterogeneous multi-colored / heavily textured borders (trees, foliage, outdoor, indoor)
 */
export function classifyImageScene(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  w: number,
  h: number
): SceneClassification {
  const sampleBand = (x0: number, x1: number, y0: number, y1: number) => {
    let sl = 0;
    let sa = 0;
    let sb = 0;
    let sl2 = 0;
    let sa2 = 0;
    let sb2 = 0;
    let sg = 0;
    let cnt = 0;
    const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 48));
    const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 20));
    for (let y = y0; y <= y1; y += stepY) {
      const row = y * w;
      for (let x = x0; x <= x1; x += stepX) {
        const p = row + x;
        const li = p * 3;
        const l = labBuf[li];
        const a = labBuf[li + 1];
        const b = labBuf[li + 2];
        sl += l;
        sa += a;
        sb += b;
        sl2 += l * l;
        sa2 += a * a;
        sb2 += b * b;
        sg += gradMap[p];
        cnt++;
      }
    }
    const n = Math.max(1, cnt);
    const mL = sl / n;
    const mA = sa / n;
    const mB = sb / n;
    const varSum =
      Math.max(0, sl2 / n - mL * mL) +
      Math.max(0, sa2 / n - mA * mA) * 2.0 +
      Math.max(0, sb2 / n - mB * mB) * 2.0;
    return {
      l: mL,
      a: mA,
      b: mB,
      spread: Math.sqrt(varSum),
      grad: sg / n,
    };
  };

  const padX = Math.max(2, Math.round(w * 0.015));
  const padY = Math.max(2, Math.round(h * 0.015));
  const bandW = Math.max(4, Math.round(w * 0.055));
  const bandH = Math.max(4, Math.round(h * 0.055));

  const top = sampleBand(padX, w - 1 - padX, padY, Math.min(h - 2, padY + bandH));
  const bot = sampleBand(padX, w - 1 - padX, Math.max(1, h - 1 - padY - bandH), h - 1 - padY);
  const leftTop = sampleBand(padX, Math.min(w - 2, padX + bandW), padY, Math.round(h * 0.30));
  const leftBot = sampleBand(padX, Math.min(w - 2, padX + bandW), Math.round(h * 0.70), h - 1 - padY);
  const rightTop = sampleBand(Math.max(1, w - 1 - padX - bandW), w - 1 - padX, padY, Math.round(h * 0.30));
  const rightBot = sampleBand(Math.max(1, w - 1 - padX - bandW), w - 1 - padX, Math.round(h * 0.70), h - 1 - padY);

  const dTopBotL = top.l - bot.l;
  const dLeftL = leftTop.l - leftBot.l;
  const dRightL = rightTop.l - rightBot.l;
  const dTopBotChroma = Math.hypot(top.a - bot.a, top.b - bot.b);

  // Compute overall border spread across all 6 zones
  const zones = [top, bot, leftTop, leftBot, rightTop, rightBot];
  let meanL = 0;
  let meanA = 0;
  let meanB = 0;
  let meanGrad = 0;
  let highGradZones = 0;
  let maxIntraSpread = 0;
  for (const z of zones) {
    meanL += z.l;
    meanA += z.a;
    meanB += z.b;
    meanGrad += z.grad;
    if (z.grad >= 0.14) highGradZones++;
    if (z.spread > maxIntraSpread) maxIntraSpread = z.spread;
  }
  meanL /= zones.length;
  meanA /= zones.length;
  meanB /= zones.length;
  meanGrad /= zones.length;

  let interVar = 0;
  for (const z of zones) {
    const dl = z.l - meanL;
    const da = z.a - meanA;
    const db = z.b - meanB;
    interVar += dl * dl + (da * da + db * db) * 2.0;
  }
  const interSpread = Math.sqrt(interVar / zones.length);
  const borderSpread = Math.max(interSpread, maxIntraSpread);

  // 0. Coherent Studio / Solid / Pastel / Subtly Patterned Backdrop Check (Subject-Touching-Border Safe):
  //    Detects uniform, gradient, pastel, or subtly patterned studio/illustration backdrops even when
  //    people, products, or anime characters cover 100% of the bottom edge and clip parts of the top edge!
  //    Checks upper corners + mid-lower left/right edges so outdoor landscapes (where y=46..72% is terrain)
  //    and green wildlife bokeh (a <= -5, b >= 10) are NEVER misclassified as studio.
  const edgePadX = Math.max(2, Math.round(w * 0.008));
  const edgePadY = Math.max(2, Math.round(h * 0.008));
  const edgeStripW = Math.max(4, Math.round(w * 0.028));
  const edgeStripH = Math.max(4, Math.round(h * 0.032));
  const cornerW = Math.max(8, Math.round(w * 0.11));
  const cornerH = Math.max(8, Math.round(h * 0.10));
  const topLeft = sampleBand(edgePadX, Math.min(w - 2, edgePadX + cornerW), edgePadY, Math.min(h - 2, edgePadY + cornerH));
  const topRight = sampleBand(Math.max(1, w - 1 - edgePadX - cornerW), w - 1 - edgePadX, edgePadY, Math.min(h - 2, edgePadY + cornerH));
  const leftLowerMid = sampleBand(edgePadX, Math.min(w - 2, edgePadX + edgeStripW), Math.round(h * 0.42), Math.round(h * 0.68));
  const rightLowerMid = sampleBand(Math.max(1, w - 1 - edgePadX - edgeStripW), w - 1 - edgePadX, Math.round(h * 0.42), Math.round(h * 0.68));

  const zoneDist = (
    z1: { l: number; a: number; b: number },
    z2: { l: number; a: number; b: number }
  ) => Math.hypot(z1.l - z2.l, (z1.a - z2.a) * 1.8, (z1.b - z2.b) * 1.8);

  const isPatchBackdropSmooth = (z: { spread: number; grad: number }, maxSpread: number) =>
    z.spread <= maxSpread && (z.grad <= 0.14 || (z.spread <= 7.0 && z.grad <= 0.22));

  const cornersCoherent =
    isPatchBackdropSmooth(topLeft, 14) &&
    isPatchBackdropSmooth(topRight, 14) &&
    zoneDist(topLeft, topRight) <= 13;

  if (cornersCoherent) {
    const cL = (topLeft.l + topRight.l) * 0.5;
    const cA = (topLeft.a + topRight.a) * 0.5;
    const cB = (topLeft.b + topRight.b) * 0.5;
    const cornerRef = { l: cL, a: cA, b: cB };
    const isBlueSkyColor = cB <= -6.0;
    const isGreenFoliageColor = cA <= -5.0 && cB >= 10.0;

    if (!isBlueSkyColor && !isGreenFoliageColor) {
      const leftMidMatch =
        isPatchBackdropSmooth(leftLowerMid, 15) &&
        zoneDist(leftLowerMid, cornerRef) <= 13;
      const rightMidMatch =
        isPatchBackdropSmooth(rightLowerMid, 15) &&
        zoneDist(rightLowerMid, cornerRef) <= 13;

      if (leftMidMatch || rightMidMatch) {
        // Confirm across fine perimeter segments along top, left, and right that a strong consensus
        // shares this smooth backdrop color (so single lucky patches don't override complex scenes).
        let matchingSegs = 0;
        let totalSegs = 0;
        const segN = 8;
        for (let s = 0; s < segN; s++) {
          const sx0 = edgePadX + Math.floor(((w - 1 - edgePadX * 2) * s) / segN);
          const sx1 = edgePadX + Math.floor(((w - 1 - edgePadX * 2) * (s + 1)) / segN);
          const tSeg = sampleBand(sx0, Math.max(sx0 + 1, sx1), edgePadY, Math.min(h - 2, edgePadY + edgeStripH));
          totalSegs++;
          if (isPatchBackdropSmooth(tSeg, 16) && zoneDist(tSeg, cornerRef) <= 14) matchingSegs++;

          const sy0 = edgePadY + Math.floor(((h - 1 - edgePadY * 2) * s) / segN);
          const sy1 = edgePadY + Math.floor(((h - 1 - edgePadY * 2) * (s + 1)) / segN);
          const lSeg = sampleBand(edgePadX, Math.min(w - 2, edgePadX + edgeStripW), sy0, Math.max(sy0 + 1, sy1));
          const rSeg = sampleBand(Math.max(1, w - 1 - edgePadX - edgeStripW), w - 1 - edgePadX, sy0, Math.max(sy0 + 1, sy1));
          totalSegs += 2;
          if (isPatchBackdropSmooth(lSeg, 16) && zoneDist(lSeg, cornerRef) <= 14) matchingSegs++;
          if (isPatchBackdropSmooth(rSeg, 16) && zoneDist(rSeg, cornerRef) <= 14) matchingSegs++;
        }

        const consensusRatio = matchingSegs / Math.max(1, totalSegs);
        const tightCorners = topLeft.spread <= 8 && topRight.spread <= 8;
        if (
          (leftMidMatch && rightMidMatch && consensusRatio >= 0.42) ||
          (tightCorners && (leftMidMatch || rightMidMatch) && consensusRatio >= 0.42) ||
          consensusRatio >= 0.55
        ) {
          return {
            scene: 'studio',
            topL: top.l,
            botL: bot.l,
            topB: top.b,
            botB: bot.b,
            topGrad: top.grad,
            botGrad: bot.grad,
            borderSpread,
            meanBorderGrad: meanGrad,
          };
        }
      }
    }
  }

  // Sample 4 horizontal quartiles along the top strip so a tree, cliff, or building
  // occupying one side of the top edge does not hide an open sky on the rest of the top!
  const topQuartiles = [0, 1, 2, 3].map((q) => {
    const qx0 = padX + Math.floor(((w - 1 - padX * 2) * q) / 4);
    const qx1 = padX + Math.floor(((w - 1 - padX * 2) * (q + 1)) / 4);
    return sampleBand(qx0, Math.max(qx0 + 2, qx1), padY, Math.min(h - 2, padY + Math.round(h * 0.10)));
  });
  let smoothBrightTopQ = 0;
  let maxTopQL = 0;
  let minTopQGrad = 1;
  for (const q of topQuartiles) {
    if (q.l > maxTopQL) maxTopQL = q.l;
    if (q.grad < minTopQGrad) minTopQGrad = q.grad;
    if ((q.l >= 58 && q.grad <= 0.22) || (q.b <= -6.0 && q.grad <= 0.24)) {
      smoothBrightTopQ++;
    }
  }

  // 1. Sky-Horizon Landscape check:
  //    Upper perimeter (top + upper sides, or open sky quartiles framed by trees/cliffs) is bright/smooth sky
  //    while bottom is darker/textured terrain.
  const strongVerticalBrightSplit =
    dTopBotL >= 18 && dLeftL >= 14 && dRightL >= 14 && top.l >= 42;
  const blueSkyOverTerrain =
    top.b <= -6.0 &&
    leftTop.b <= -6.0 &&
    rightTop.b <= -6.0 &&
    (bot.b >= -1.0 || dTopBotL >= 15) &&
    dTopBotChroma >= 8.0;
  const smoothTopOverTexturedGround =
    top.grad <= 0.12 &&
    bot.grad >= 0.20 &&
    dTopBotL >= 14 &&
    dLeftL >= 10 &&
    dRightL >= 10;
  const framedSkyOverTexturedTerrain =
    smoothBrightTopQ >= 2 &&
    maxTopQL >= 68 &&
    minTopQGrad <= 0.16 &&
    bot.grad >= 0.22 &&
    dTopBotL >= 16 &&
    Math.max(dLeftL, dRightL) >= 18;

  if (
    strongVerticalBrightSplit ||
    blueSkyOverTerrain ||
    smoothTopOverTexturedGround ||
    framedSkyOverTexturedTerrain
  ) {
    return {
      scene: 'sky-horizon',
      topL: top.l,
      botL: bot.l,
      topB: top.b,
      botB: bot.b,
      topGrad: top.grad,
      botGrad: bot.grad,
      borderSpread,
      meanBorderGrad: meanGrad,
    };
  }

  // 2. Complex / Multi-Color / Textured / Wildlife Bokeh Nature Background check:
  //    Never triggers on coherent studio sweeps (where grad <= 0.04, |dTopBotL| <= 12, and borderSpread <= 25).
  const isTexturedBorder = highGradZones >= 3 && meanGrad >= 0.13;
  const isHeterogeneousBorder =
    interSpread >= 20 || (maxIntraSpread >= 24 && highGradZones >= 2);
  const isNatureBokehOrFoliage =
    (borderSpread >= 18 && meanGrad >= 0.065) ||
    (Math.abs(dTopBotL) >= 16 && (borderSpread >= 16 || dTopBotChroma >= 7)) ||
    (meanA <= -6.0 && meanB >= 10.0 && borderSpread >= 14);

  if (isTexturedBorder || isHeterogeneousBorder || isNatureBokehOrFoliage) {
    return {
      scene: 'complex-nature',
      topL: top.l,
      botL: bot.l,
      topB: top.b,
      botB: bot.b,
      topGrad: top.grad,
      botGrad: bot.grad,
      borderSpread,
      meanBorderGrad: meanGrad,
    };
  }

  return {
    scene: 'studio',
    topL: top.l,
    botL: bot.l,
    topB: top.b,
    botB: bot.b,
    topGrad: top.grad,
    botGrad: bot.grad,
    borderSpread,
    meanBorderGrad: meanGrad,
  };
}

/**
 * Top-Down Sky, Cloud & Horizon Matting Engine:
 *   - Models sky strictly from top & upper-side sky regions (NEVER contaminates with bottom terrain!)
 *   - Models terrain/foreground strictly from bottom & lower-side regions
 *   - Propagates downward through blue skies, vertical atmospheric gradients, horizon haze,
 *     overcast misty skies, AND soft clouds
 *   - Preserves snow-capped mountain peaks, pine forests, grass blades, and edge-to-edge terrain
 *   - Removes detached/top-connected white clouds while never chewing bottom/side borders
 */
export function computeSkyHorizonMask(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  chromaGradMap: Float32Array,
  w: number,
  h: number,
  params: MathPipelineParams,
  smartKeepMask: Uint8Array | null
): SceneMaskResult {
  const n = w * h;
  const isBg = new Uint8Array(n);
  const bgDist = new Float32Array(n).fill(100);
  const bgRefR = new Uint8Array(n);
  const bgRefG = new Uint8Array(n);
  const bgRefB = new Uint8Array(n);
  const fgProtected = new Uint8Array(n);

  const kr = params.keepRegion;
  const krMinX = kr ? Math.round(kr.x * w) : 0;
  const krMaxX = kr ? Math.round((kr.x + kr.width) * w) : w - 1;
  const krMinY = kr ? Math.round(kr.y * h) : 0;
  const krMaxY = kr ? Math.round((kr.y + kr.height) * h) : h - 1;

  const texRad = Math.max(2, Math.min(4, Math.round(Math.min(w, h) / 180)));
  const texMap = computeLocalLumaStd(labBuf, w, h, texRad);

  // 1. Sample upper sky band (top 14%) and separate Base Sky vs Cloud pixels
  const topBandH = Math.max(8, Math.round(h * 0.14));
  const rawTopSamples: number[] = [];
  const topStepX = Math.max(1, Math.floor(w / 140));
  const topStepY = Math.max(1, Math.floor(topBandH / 16));
  for (let y = 1; y < topBandH; y += topStepY) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += topStepX) {
      rawTopSamples.push(row + x);
    }
  }

  // Estimate base sky (lowest-texture pixels in top band, excluding dark overhanging tree/cliff silhouettes
  // without letting bright white clouds or rounded screenshot corners drop blue or overcast gray skies!)
  const rawSmoothTop = rawTopSamples.filter((p) => texMap[p] <= 5.5 && gradMap[p] <= 0.14);
  const smoothTopLs = rawSmoothTop.map((p) => labBuf[p * 3]).sort((a, b) => a - b);
  const p75SmoothL = smoothTopLs[Math.floor(smoothTopLs.length * 0.75)] ?? 0;
  const darkSilhouetteCut = p75SmoothL >= 74 ? Math.min(48, p75SmoothL - 34) : -1;
  const brightSmoothTop =
    darkSilhouetteCut > 0
      ? rawSmoothTop.filter((p) => labBuf[p * 3] >= darkSilhouetteCut)
      : rawSmoothTop;
  const basePool =
    brightSmoothTop.length >= 20
      ? brightSmoothTop
      : rawSmoothTop.length >= 20
        ? rawSmoothTop
        : rawTopSamples;
  const sortedL = basePool.map((p) => labBuf[p * 3]).sort((a, b) => a - b);
  const sortedB = basePool.map((p) => labBuf[p * 3 + 2]).sort((a, b) => a - b);
  const medSkyL = sortedL[Math.floor(sortedL.length * 0.45)] ?? 65;
  const medSkyB = sortedB[Math.floor(sortedB.length * 0.35)] ?? -5;

  // Separate clear-sky samples (exclude bright white clouds when computing blue base sky reference)
  const clearSkySamples = basePool.filter((p) => {
    const l = labBuf[p * 3];
    const b = labBuf[p * 3 + 2];
    const isBlueSky = medSkyB <= -5.5;
    if (isBlueSky) {
      return b <= medSkyB + 8.5 && l <= medSkyL + 16;
    }
    return Math.abs(l - medSkyL) <= 16;
  });
  const skyClusterInput = clearSkySamples.length >= 16 ? clearSkySamples : basePool;
  const skyClusters = runSceneKMeans(data, labBuf, skyClusterInput, 5);

  // Compute global base sky reference color
  let baseSkyL = 0;
  let baseSkyA = 0;
  let baseSkyB = 0;
  let baseSkyR = 0;
  let baseSkyG = 0;
  let baseSkyBl = 0;
  let baseSkyW = 0;
  for (const cl of skyClusters) {
    baseSkyL += cl.l * cl.count;
    baseSkyA += cl.a * cl.count;
    baseSkyB += cl.b * cl.count;
    baseSkyR += cl.r * cl.count;
    baseSkyG += cl.g * cl.count;
    baseSkyBl += cl.bl * cl.count;
    baseSkyW += cl.count;
  }
  if (baseSkyW > 0) {
    baseSkyL /= baseSkyW;
    baseSkyA /= baseSkyW;
    baseSkyB /= baseSkyW;
    baseSkyR /= baseSkyW;
    baseSkyG /= baseSkyW;
    baseSkyBl /= baseSkyW;
  }
  const isBlueSkyScene = baseSkyB <= -5.5;

  // Detect warm / golden-hour / sunset / sunrise skies (bright pale-peach, cream, gold, pink clouds & glow)
  let warmGlowCnt = 0;
  let upperSmoothCnt = 0;
  const glowMaxY = Math.round(h * 0.42);
  const glowStepX = Math.max(2, Math.floor(w / 90));
  const glowStepY = Math.max(2, Math.floor(glowMaxY / 24));
  for (let y = 2; y < glowMaxY; y += glowStepY) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += glowStepX) {
      const p = row + x;
      if (texMap[p] > 4.2 || gradMap[p] > 0.10) continue;
      const l = labBuf[p * 3];
      const a = labBuf[p * 3 + 1];
      const b = labBuf[p * 3 + 2];
      if (l >= 72) {
        upperSmoothCnt++;
        if (b >= 4.0 || a >= 2.0) warmGlowCnt++;
      }
    }
  }
  const isWarmSunsetSky =
    !isBlueSkyScene &&
    baseSkyL >= 68 &&
    (baseSkyB >= 0.5 || baseSkyA >= 1.5 || (upperSmoothCnt >= 18 && warmGlowCnt / upperSmoothCnt >= 0.35));

  // Per-column smooth sky reference (interpolated across cloud spans and tree-occluded columns at the top!)
  const colSkyL = new Float32Array(w);
  const colSkyA = new Float32Array(w);
  const colSkyB = new Float32Array(w);
  const colHasSky = new Uint8Array(w);

  for (let x = 0; x < w; x++) {
    let sl = 0;
    let sa = 0;
    let sb = 0;
    let cnt = 0;
    for (let y = 1; y < Math.min(h - 1, Math.round(h * 0.24)); y += 2) {
      const p = y * w + x;
      const li = p * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];
      const dToBase = Math.hypot((l - baseSkyL) * 0.7, (a - baseSkyA) * 1.8, (b - baseSkyB) * 1.8);
      if (dToBase <= 22 && texMap[p] <= 6.5) {
        sl += l;
        sa += a;
        sb += b;
        cnt++;
      }
    }
    if (cnt >= 2) {
      colSkyL[x] = sl / cnt;
      colSkyA[x] = sa / cnt;
      colSkyB[x] = sb / cnt;
      colHasSky[x] = 1;
    } else {
      colSkyL[x] = baseSkyL;
      colSkyA[x] = baseSkyA;
      colSkyB[x] = baseSkyB;
    }
  }
  // Smooth column reference horizontally with a tight window so camera lens vignettes at top corners stay accurate
  const smoothWin = Math.max(3, Math.round(w * 0.014));
  const smL = new Float32Array(w);
  const smA = new Float32Array(w);
  const smB = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let sl = 0;
    let sa = 0;
    let sb = 0;
    let sw = 0;
    const x0 = Math.max(0, x - smoothWin);
    const x1 = Math.min(w - 1, x + smoothWin);
    for (let nx = x0; nx <= x1; nx++) {
      const wt = colHasSky[nx] ? 4 : 1;
      sl += colSkyL[nx] * wt;
      sa += colSkyA[nx] * wt;
      sb += colSkyB[nx] * wt;
      sw += wt;
    }
    smL[x] = sl / sw;
    smA[x] = sa / sw;
    smB[x] = sb / sw;
  }

  // 2. Sample bottom 24% + lower sides to learn the Terrain / Foreground GMM
  const terrainSamples: number[] = [];
  const botStartY = Math.round(h * 0.76);
  const tStepX = Math.max(2, Math.floor(w / 100));
  const tStepY = Math.max(2, Math.floor((h - botStartY) / 28));
  for (let y = botStartY; y < h - 1; y += tStepY) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += tStepX) {
      terrainSamples.push(row + x);
    }
  }
  const terrainClusters = runSceneKMeans(data, labBuf, terrainSamples, 6);

  // Check if the terrain has soft/misty bokeh horizon (like foggy grass meadow) vs crisp mountain/forest
  let botTexSum = 0;
  for (let i = 0; i < terrainSamples.length; i++) {
    botTexSum += texMap[terrainSamples[i]];
  }
  const meanBotTex = terrainSamples.length > 0 ? botTexSum / terrainSamples.length : 10;
  const isSoftHorizon = !isBlueSkyScene && !isWarmSunsetSky && meanBotTex < 6.0;

  // User explicit pins & Smart-Keep locks
  const bgPinClusters: SceneLabCluster[] = [];
  const fgPinClusters: SceneLabCluster[] = [];
  for (const pin of params.pins) {
    const px = Math.max(0, Math.min(w - 1, Math.round(pin.x * (w - 1))));
    const py = Math.max(0, Math.min(h - 1, Math.round(pin.y * (h - 1))));
    const patchPts: number[] = [];
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = Math.max(0, Math.min(w - 1, px + dx));
        const ny = Math.max(0, Math.min(h - 1, py + dy));
        patchPts.push(ny * w + nx);
      }
    }
    const cls = runSceneKMeans(data, labBuf, patchPts, 1);
    if (cls.length > 0) {
      if (pin.kind === 'bg') bgPinClusters.push(cls[0]);
      else fgPinClusters.push(cls[0]);
    }
  }

  // 3. Per-pixel Sky vs Terrain likelihood maps
  //    Allow natural atmospheric brightening/desaturation (blue sky) OR golden-hour warm sunset glow
  //    toward the horizon, while rejecting darker/textured rocks, trees, and foliage decisively.
  const tolScale = Math.max(0.55, Math.min(2.2, params.tolerance / 20));
  const skyDistMap = new Float32Array(n);
  const terrainDistMap = new Float32Array(n);
  const isCloudLike = new Uint8Array(n);
  const isTerrainLike = new Uint8Array(n);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const li = p * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];

      if (smartKeepMask && smartKeepMask[p] === 1) {
        fgProtected[p] = 1;
      }

      const cL = smL[x];
      const cA = smA[x];
      const cB = smB[x];

      // Asymmetric sky distance:
      // - Going BRIGHTER than upper sky (horizon haze / pale cyan sky / sunset glow) is cheap!
      // - Going DARKER than upper sky (trees, mountain, cliff, misty grass) is expensive!
      // - On warm sunset skies, warm golden-peach brightening (b* +4..+26, a* +2..+14) stays cheap
      //   so sunset clouds and horizon glow are cleanly removed, while darker burnt-orange rocks/ridges stop it!
      const rawDl = l - cL;
      const dl = rawDl >= 0 ? rawDl * 0.42 : rawDl * (isWarmSunsetSky ? 1.55 : 1.35);

      let da: number;
      let db: number;
      if (isWarmSunsetSky) {
        const brightSmoothGlow = l >= Math.max(72, baseSkyL - 14) && texMap[p] <= 6.5;
        const rawDa = a - cA;
        const rawDb = b - cB;
        da =
          brightSmoothGlow && rawDa >= -4 && a <= 15
            ? rawDa * 0.9
            : rawDa * 2.1;
        db =
          brightSmoothGlow && rawDb >= -6 && b <= 26
            ? rawDb * 0.55
            : rawDb > 0 && b > 26
              ? rawDb * 2.1 + (b - 26) * 1.8
              : rawDb * 1.8;
      } else {
        da = (a - cA) * 2.1;
        const rawDb = b - cB;
        // On blue sky, b* moving from -20 toward -5 (haze) is soft; moving positive (+2..+40, foliage) is hard!
        db =
          isBlueSkyScene && rawDb > 0 && b <= -3
            ? rawDb * 0.72
            : rawDb > 0 && b > 0.5
              ? rawDb * 2.6 + b * 2.2
              : rawDb * 2.0;
      }
      let dSky = Math.sqrt(dl * dl + da * da + db * db);

      // Also check closest upper sky cluster
      const clRes = labDistClusters(l, a, b, skyClusters, 0.85, isWarmSunsetSky ? 1.45 : 1.9);
      const clusterWarmAllowed = isWarmSunsetSky
        ? l >= Math.max(70, baseSkyL - 16) && b <= 26 && a <= 15
        : b <= Math.max(1.5, cB + 11);
      if (clRes.dist < dSky && clusterWarmAllowed) {
        dSky = clRes.dist;
      }

      // Check user bg pins
      if (bgPinClusters.length > 0) {
        const pinRes = labDistClusters(l, a, b, bgPinClusters, 0.85, 1.9);
        if (pinRes.dist < dSky) dSky = pinRes.dist;
      }

      const tRes = labDistClusters(l, a, b, terrainClusters, 0.95, 1.95);
      const dTerrain = tRes.dist;
      terrainDistMap[p] = dTerrain;

      // Cloud detection: bright, relatively smooth sky/clouds (cool/neutral OR warm golden-hour clouds)
      const chroma = Math.hypot(a, b);
      const cloudCandidate = isWarmSunsetSky
        ? l >= Math.max(71, baseSkyL - 13) &&
          chroma <= 27 &&
          a <= 15 &&
          b <= 26 &&
          texMap[p] <= 10.5 &&
          y < h * 0.58
        : l >= Math.max(68, baseSkyL + 4) &&
          chroma <= 13.5 &&
          b <= 5.5 &&
          texMap[p] <= 11.5 &&
          y < h * 0.65;
      if (cloudCandidate) {
        isCloudLike[p] = 1;
      }

      // Strong foliage / terrain indicator (green/warm ground or dark textured rock/trees/ridges)
      const greenShift = isWarmSunsetSky
        ? a <= -3.5 && b >= 6.0
        : a <= cA - 2.2 && b >= cB + 3.2 && b > 0.8;
      const darkBelowSky = l < cL - (isWarmSunsetSky ? 15.0 : 9.5);
      const stronglyTerrain = isWarmSunsetSky
        ? (darkBelowSky && (dTerrain < dSky * 1.15 || texMap[p] >= 5.5 || a >= 14.5)) ||
          (l < Math.max(64, baseSkyL - 18) && (a >= 14 || b >= 22 || texMap[p] >= 5.0)) ||
          (greenShift && l < cL - 6.0)
        : (darkBelowSky && (dTerrain < dSky * 1.08 || texMap[p] >= 7.5 || greenShift)) ||
          (greenShift && l < cL - 4.0) ||
          (b > 4.5 && l < 62 && !cloudCandidate);

      if (stronglyTerrain) {
        isTerrainLike[p] = 1;
      }

      if (fgPinClusters.length > 0) {
        const fPin = labDistClusters(l, a, b, fgPinClusters, 0.9, 1.9);
        if (fPin.dist < 16 && fPin.dist < dSky) {
          fgProtected[p] = 1;
        }
      }

      skyDistMap[p] = dSky;
      bgDist[p] = dSky;
      bgRefR[p] = clampByte(baseSkyR);
      bgRefG[p] = clampByte(baseSkyG);
      bgRefB[p] = clampByte(baseSkyBl);
    }
  }

  // Respect Keep Region hard outside deletion
  if (kr) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const outY = y < krMinY || y > krMaxY;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (!fgProtected[p] && (outY || x < krMinX || x > krMaxX)) {
          isBg[p] = 1;
        }
      }
    }
  }

  // 4. Pass 1: Top-Down Geodesic Sky & Haze Propagation
  //    Seeds STRICTLY from the top edge (y=0) and sky-matching upper left/right borders!
  //    NEVER seeds from the bottom or lower-side terrain borders!
  const skyMaxCost = (isSoftHorizon ? 14.5 : 22.0) * tolScale;
  const NUM_BUCKETS = 256;
  const maxCap = Math.max(skyMaxCost * 1.4, 32);
  const costScale = (NUM_BUCKETS - 1) / maxCap;
  const maxAllowedB = Math.min(NUM_BUCKETS - 2, Math.round(skyMaxCost * costScale));

  const geoCost = new Uint16Array(n).fill(0xffff);
  const bucketHead = new Int32Array(NUM_BUCKETS).fill(-1);
  const prevNode = new Int32Array(n).fill(-1);
  const nextNode = new Int32Array(n).fill(-1);
  const inBucket = new Uint8Array(n);

  const unlink = (p: number, b: number) => {
    const pr = prevNode[p];
    const nx = nextNode[p];
    if (pr !== -1) nextNode[pr] = nx;
    else if (bucketHead[b] === p) bucketHead[b] = nx;
    if (nx !== -1) prevNode[nx] = pr;
    prevNode[p] = -1;
    nextNode[p] = -1;
  };

  const pushB = (p: number, b: number) => {
    if (inBucket[p] === 1) unlink(p, geoCost[p]);
    geoCost[p] = b;
    const old = bucketHead[b];
    prevNode[p] = -1;
    nextNode[p] = old;
    if (old !== -1) prevNode[old] = p;
    bucketHead[b] = p;
    inBucket[p] = 1;
  };

  // Seed along top row y=0 (both clear sky AND clouds touching the top edge!)
  // Plus bezel-proof smooth sky seeds at 4% and 8% height in case of thin screenshot frames/rounded borders.
  const seedRows = [0, Math.min(h - 1, Math.round(h * 0.04)), Math.min(h - 1, Math.round(h * 0.08))];
  for (let rIdx = 0; rIdx < seedRows.length; rIdx++) {
    const sy = seedRows[rIdx];
    const row = sy * w;
    const isOuterTop = rIdx === 0;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      if (fgProtected[p] || isBg[p] || isTerrainLike[p]) continue;
      const isVignettedCornerSky =
        isSoftHorizon && labBuf[p * 3 + 2] <= 0.8 && labBuf[p * 3 + 1] >= smA[x] - 2.6 && texMap[p] <= 3.5;
      const qualifies = isOuterTop
        ? skyDistMap[p] <= skyMaxCost || isCloudLike[p] || isVignettedCornerSky
        : (skyDistMap[p] <= skyMaxCost * 0.72 && texMap[p] <= 4.5 && gradMap[p] <= 0.10) ||
          (isCloudLike[p] && texMap[p] <= 6.5 && gradMap[p] <= 0.12) ||
          isVignettedCornerSky;
      if (qualifies) {
        const initCost = isCloudLike[p] ? Math.min(skyDistMap[p] * 0.25, 4) : skyDistMap[p] * 0.35;
        pushB(p, Math.min(maxAllowedB, Math.max(0, Math.round(initCost * costScale))));
      }
    }
  }
  // Seed along upper left & right edges ONLY where pixel matches sky (stops automatically at horizon!)
  const maxSideSeedY = Math.round(h * 0.65);
  for (let y = 1; y < maxSideSeedY; y++) {
    for (const x of [0, w - 1]) {
      const p = y * w + x;
      if (fgProtected[p] || isBg[p] || isTerrainLike[p]) continue;
      const isVignettedEdgeSky =
        isSoftHorizon &&
        y < h * 0.38 &&
        labBuf[p * 3 + 2] <= 0.6 &&
        labBuf[p * 3 + 1] >= smA[x] - 2.6 &&
        labBuf[p * 3] >= smL[x] - 9.0 &&
        texMap[p] <= 3.5;
      if ((skyDistMap[p] <= skyMaxCost * 0.85 && texMap[p] <= 6.5) || isVignettedEdgeSky) {
        pushB(p, Math.min(maxAllowedB, Math.max(0, Math.round(skyDistMap[p] * 0.4 * costScale))));
      }
    }
  }
  // Explicit user Remove-Spot pins
  for (const pin of params.pins) {
    if (pin.kind !== 'bg') continue;
    const px = Math.max(0, Math.min(w - 1, Math.round(pin.x * (w - 1))));
    const py = Math.max(0, Math.min(h - 1, Math.round(pin.y * (h - 1))));
    const p = py * w + px;
    if (!fgProtected[p]) pushB(p, 0);
  }

  const edgePenWeight = (params.edgeProtect / 100) * 34;

  const relaxSky = (fromP: number, toP: number, toX: number, toY: number, curB: number, curCost: number) => {
    const st = inBucket[toP];
    if (st === 2 || fgProtected[toP] || isBg[toP]) return;
    if (st === 1 && geoCost[toP] <= curB) return;
    if (isTerrainLike[toP]) return;

    const ti = toP * 3;
    const fi = fromP * 3;
    const toL = labBuf[ti];
    const fromL = labBuf[fi];
    const toA = labBuf[ti + 1];
    const toB = labBuf[ti + 2];
    const dL = Math.abs(toL - fromL);
    const dA = toA - labBuf[fi + 1];
    const dB = toB - labBuf[fi + 2];
    const stepChroma = Math.hypot(dA, dB);

    // Never jump across a sharp dark mountain-ridge or treeline cliff
    if (dL > 16 && skyDistMap[toP] > 8) return;
    if (texMap[toP] > 14 && skyDistMap[toP] > 10) return;

    const dSky = skyDistMap[toP];
    const g = gradMap[toP];
    const cg = chromaGradMap[toP];

    let candCost = Infinity;

    // Path 1: Clear sky & atmospheric horizon haze (tracks local column sky smL/smA for corner lens vignettes!)
    if (dSky <= skyMaxCost) {
      if (isSoftHorizon && (toB > 0.6 || toA < smA[toX] - 2.4 || toL < smL[toX] - 9.5)) {
        return;
      }
      const edgePen = g > 0.08 ? (g - 0.08) * edgePenWeight : 0;
      const chromaPen = cg > 0.14 ? (cg - 0.14) * 28 : 0;
      const texPen = texMap[toP] > 5.5 ? (texMap[toP] - 5.5) * 1.4 : 0;
      const localC = dSky + edgePen + chromaPen + texPen;
      const stepPen = stepChroma > 4.5 ? (stepChroma - 4.5) * 1.1 : 0;
      const propC = curCost + (g > 0.10 ? (g - 0.10) * edgePenWeight * 0.85 : 0) + stepPen;
      candCost = localC > propC ? localC : propC;
    }

    // Path 2: Soft clouds directly adjacent to sky/clouds in upper sky region
    // Strictly requires smooth cloud interior (no rock crags!) & no jump across dark mountain ridge
    if (
      candCost > skyMaxCost &&
      isCloudLike[toP] &&
      toY < h * 0.55 &&
      dL <= 12 &&
      g < 0.24 &&
      texMap[toP] < 9.5 &&
      (isCloudLike[fromP] || skyDistMap[fromP] <= skyMaxCost * 0.9)
    ) {
      const cloudStep = 0.25 + (g > 0.10 ? (g - 0.10) * 30 : 0) + (texMap[toP] > 6 ? (texMap[toP] - 6) * 2.0 : 0);
      const cloudC = curCost + cloudStep;
      if (cloudC < candCost) candCost = cloudC;
    }

    if (candCost <= skyMaxCost) {
      const nb = Math.min(maxAllowedB, Math.max(0, Math.round(candCost * costScale)));
      if (nb < geoCost[toP]) {
        pushB(toP, nb);
      }
    }
  };

  for (let b = 0; b <= maxAllowedB; b++) {
    const curCost = b / costScale;
    while (bucketHead[b] !== -1) {
      const p = bucketHead[b];
      unlink(p, b);
      if (inBucket[p] === 2) continue;
      inBucket[p] = 2;
      isBg[p] = 1;

      const x = p % w;
      const y = (p - x) / w;
      if (x > 0) relaxSky(p, p - 1, x - 1, y, b, curCost);
      if (x < w - 1) relaxSky(p, p + 1, x + 1, y, b, curCost);
      if (y > 0) relaxSky(p, p - w, x, y - 1, b, curCost);
      if (y < h - 1) relaxSky(p, p + w, x, y + 1, b, curCost);
    }
  }

  // 5. Pass 2: Topological Cloud & Sky-Island Absorption!
  //    Any remaining non-background component that is NOT connected to the bottom terrain
  //    (e.g. a white fluffy cloud floating in blue sky or touching the top edge) is absorbed as sky!
  //    We evaluate connectivity inside a 3px-inset interior so thin rounded-corner screenshot borders
  //    along x=0..2 or y=0..2 never falsely bridge a top-edge cloud down to the bottom terrain!
  //    Snow on a mountain peak is physically connected down through the mountain to y = h - 4,
  //    so 100% of mountain snow & rock stays intact!
  const bezelPad = Math.min(12, Math.max(4, Math.round(Math.min(w, h) * 0.025)));
  const compVis = new Uint8Array(n);
  const compQ = new Int32Array(n);
  for (let y = bezelPad; y < h - bezelPad; y++) {
    const row = y * w;
    for (let x = bezelPad; x < w - bezelPad; x++) {
      const i = row + x;
      if (isBg[i] || compVis[i]) continue;
      let qh = 0;
      let qt = 0;
      compVis[i] = 1;
      compQ[qt++] = i;
      let touchesBottom = false;
      let touchesTop = false;
      let hasProtected = false;
      let maxY = 0;
      let sumL = 0;
      let sumB = 0;
      let skyPerim = 0;
      let totalPerim = 0;

      while (qh < qt) {
        const p = compQ[qh++];
        const px = p % w;
        const py = (p - px) / w;
        if (py >= h - bezelPad - 2) touchesBottom = true;
        if (py <= bezelPad + 2) touchesTop = true;
        if (py > maxY) maxY = py;
        if (fgProtected[p]) hasProtected = true;
        sumL += labBuf[p * 3];
        sumB += labBuf[p * 3 + 2];

        const checkNb = (np: number, nx: number, ny: number) => {
          if (nx < bezelPad || nx >= w - bezelPad || ny < bezelPad || ny >= h - bezelPad) return;
          if (isBg[np]) {
            skyPerim++;
            totalPerim++;
          } else if (!compVis[np]) {
            compVis[np] = 1;
            compQ[qt++] = np;
          }
        };
        checkNb(p - 1, px - 1, py);
        checkNb(p + 1, px + 1, py);
        checkNb(p - w, px, py - 1);
        checkNb(p + w, px, py + 1);
      }

      if (hasProtected || touchesBottom) continue;
      const meanL = sumL / qt;
      const meanB = sumB / qt;
      const skyWrapRatio = totalPerim > 0 ? skyPerim / totalPerim : 0;

      // Detached bright/neutral/cool or warm-sunset cloud island above the landscape
      const isDetachedCloud =
        (touchesTop && maxY < h * 0.72 && (isWarmSunsetSky ? meanL >= 62 : true)) ||
        (maxY < h * 0.78 &&
          meanL >= (isWarmSunsetSky ? 66 : 50) &&
          meanB <= (isWarmSunsetSky ? 24.0 : 9.0) &&
          skyWrapRatio >= 0.45) ||
        qt < Math.max(24, Math.round(n * 0.0008));

      if (isDetachedCloud) {
        for (let k = 0; k < qt; k++) {
          const cp = compQ[k];
          isBg[cp] = 1;
          bgDist[cp] = 2.0;
        }
      }
    }
  }
  // Clean thin bezel rim pixels along the top/upper-sides directly adjacent to confirmed sky (preserving trees/terrain!)
  for (let y = 0; y < bezelPad; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      if (
        !isBg[p] &&
        !fgProtected[p] &&
        !isTerrainLike[p] &&
        isBg[bezelPad * w + Math.min(w - bezelPad - 1, Math.max(bezelPad, x))]
      ) {
        isBg[p] = 1;
        bgDist[p] = 2.0;
      }
    }
  }
  for (let y = bezelPad; y < h - bezelPad; y++) {
    const row = y * w;
    if (isBg[row + bezelPad]) {
      for (let x = 0; x < bezelPad; x++) {
        const p = row + x;
        if (!fgProtected[p] && !isTerrainLike[p]) {
          isBg[p] = 1;
          bgDist[p] = 2.0;
        }
      }
    }
    if (isBg[row + w - 1 - bezelPad]) {
      for (let x = w - bezelPad; x < w; x++) {
        const p = row + x;
        if (!fgProtected[p] && !isTerrainLike[p]) {
          isBg[p] = 1;
          bgDist[p] = 2.0;
        }
      }
    }
  }

  // 5b. Pass 2b: Canopy Sky-Pocket Clearing (sky peeking through tree branches & foliage in upper half!)
  if (params.clearHoles) {
    let maxSkyY = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (isBg[row + x]) maxSkyY = y;
      }
    }
    const canopyLimitY = Math.min(Math.round(h * 0.56), Math.max(Math.round(h * 0.25), maxSkyY + 12));
    const pocketQ = new Int32Array(n);
    const pocketVis = new Uint8Array(n);

    for (let y = 1; y < canopyLimitY; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const seed = row + x;
        if (isBg[seed] || fgProtected[seed] || isTerrainLike[seed] || pocketVis[seed]) continue;
        const si = seed * 3;
        const sl = labBuf[si];
        const sa = labBuf[si + 1];
        const sb = labBuf[si + 2];

        const isClearPocketSeed = isBlueSkyScene
          ? sb <= -5.0 && skyDistMap[seed] <= skyMaxCost * 0.72 && terrainDistMap[seed] >= 14
          : isWarmSunsetSky
            ? sl >= Math.max(66, baseSkyL - 18) &&
              sa <= 14.5 &&
              sb <= 24.0 &&
              terrainDistMap[seed] >= 16 &&
              (skyDistMap[seed] <= skyMaxCost * 0.85 || isCloudLike[seed])
            : false;

        if (!isClearPocketSeed) continue;

        let qh = 0;
        let qt = 0;
        pocketVis[seed] = 1;
        pocketQ[qt++] = seed;
        let touchesLower = false;
        let surroundSumL = 0;
        let surroundBrightCnt = 0;
        let surroundCnt = 0;
        while (qh < qt) {
          const p = pocketQ[qh++];
          const px = p % w;
          const py = (p - px) / w;
          if (py >= canopyLimitY) {
            touchesLower = true;
            break;
          }
          const tryAdd = (np: number) => {
            if (isBg[np] || pocketVis[np]) return;
            const ni = np * 3;
            const nl = labBuf[ni];
            const na = labBuf[ni + 1];
            const nb = labBuf[ni + 2];
            const ok =
              !fgProtected[np] &&
              !isTerrainLike[np] &&
              (isBlueSkyScene
                ? nb <= -3.5 && skyDistMap[np] <= skyMaxCost * 0.95
                : nl >= Math.max(60, baseSkyL - 24) &&
                  na <= 15.5 &&
                  nb <= 26.0 &&
                  terrainDistMap[np] >= 12 &&
                  (skyDistMap[np] <= skyMaxCost * 1.05 || isCloudLike[np]));
            if (ok) {
              pocketVis[np] = 1;
              pocketQ[qt++] = np;
            } else {
              surroundSumL += nl;
              if (nl >= 74) surroundBrightCnt++;
              surroundCnt++;
            }
          };
          if (px > 0) tryAdd(p - 1);
          if (px < w - 1) tryAdd(p + 1);
          if (py > 0) tryAdd(p - w);
          if (py < h - 1) tryAdd(p + w);
        }

        // Only clear an enclosed sky pocket if it is framed by dark canopy/branches (NOT bright sunlit snow!)
        const meanSurroundL = surroundCnt > 0 ? surroundSumL / surroundCnt : 100;
        const brightSurroundRatio = surroundCnt > 0 ? surroundBrightCnt / surroundCnt : 1;
        const isDarkCanopyFramed = meanSurroundL <= 52 && brightSurroundRatio < 0.22;

        if (!touchesLower && qt >= 6 && isDarkCanopyFramed) {
          for (let k = 0; k < qt; k++) {
            const cp = pocketQ[k];
            isBg[cp] = 1;
            bgDist[cp] = Math.min(bgDist[cp], 4.0);
          }
        }
      }
    }
  }

  // 6. Pass 3: Soft-Cloud & Haze Rim Polish along the top of the horizon & branches
  //    Peels any remaining 1-6px wispy cloud halo or pale sky haze clinging directly next to
  //    confirmed sky above the mountain/forest/cliff ridge, while stopping at dark rock/bark/foliage.
  for (let pass = 0; pass < 4; pass++) {
    let removed = 0;
    for (let y = 1; y < Math.round(h * 0.75); y++) {
      const row = y * w;
      const inTopBezelZone = y < Math.max(8, Math.round(h * 0.035));
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        if (isBg[p] || fgProtected[p] || isTerrainLike[p]) continue;
        const bgN = isBg[p - w] + isBg[p - 1] + isBg[p + 1] + isBg[p + w];
        if (bgN === 0) continue;
        const li = p * 3;
        const l = labBuf[li];
        const a = labBuf[li + 1];
        const b = labBuf[li + 2];

        const isSkyFringe = isBlueSkyScene
          ? (b <= -4.0 && l >= smL[x] - 10 && (texMap[p] < 9.5 || inTopBezelZone) && bgN >= 2) ||
            (inTopBezelZone && isCloudLike[p] && bgN >= 2)
          : isWarmSunsetSky
            ? l >= Math.max(66, baseSkyL - 18) && a <= 15.0 && b <= 26.0 && terrainDistMap[p] >= 14 && bgN >= 2
            : isSoftHorizon
              ? b <= 0.4 && a >= smA[x] - 2.3 && l >= smL[x] - 9.0 && bgN >= 2
              : skyDistMap[p] <= skyMaxCost * 1.1 && bgN >= 3;

        if (isSkyFringe) {
          isBg[p] = 1;
          bgDist[p] = Math.min(bgDist[p], 4.0);
          removed++;
        }
      }
    }
    if (removed === 0) break;
  }

  // 7. Fill tiny enclosed sky pinholes inside the dense bottom terrain (e.g. bright flecks inside forest/snow)
  const holeVis = new Uint8Array(n);
  const holeQ = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (!isBg[i] || holeVis[i]) continue;
    let qh = 0;
    let qt = 0;
    holeVis[i] = 1;
    holeQ[qt++] = i;
    let touchesEdge = false;
    let minY = h;
    while (qh < qt) {
      const p = holeQ[qh++];
      const px = p % w;
      const py = (p - px) / w;
      if (py < minY) minY = py;
      if (px === 0 || px === w - 1 || py === 0 || py === h - 1) touchesEdge = true;
      const check = (np: number) => {
        if (isBg[np] && !holeVis[np]) {
          holeVis[np] = 1;
          holeQ[qt++] = np;
        }
      };
      if (px > 0) check(p - 1);
      if (px < w - 1) check(p + 1);
      if (py > 0) check(p - w);
      if (py < h - 1) check(p + w);
    }
    if (!touchesEdge && qt < (minY < h * 0.48 && params.clearHoles ? 8 : 40)) {
      for (let k = 0; k < qt; k++) isBg[holeQ[k]] = 0;
    }
  }

  // 8. Diffuse exact local sky RGB 8px into horizon & branch rim so defringing removes peach/blue halo cleanly
  const skyHasRef = new Uint8Array(n);
  let refFrontier: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isBg[i]) {
      const di = i * 4;
      bgRefR[i] = data[di];
      bgRefG[i] = data[di + 1];
      bgRefB[i] = data[di + 2];
      skyHasRef[i] = 1;
      const x = i % w;
      const y = (i - x) / w;
      if (
        (x > 0 && !isBg[i - 1]) ||
        (x < w - 1 && !isBg[i + 1]) ||
        (y > 0 && !isBg[i - w]) ||
        (y < h - 1 && !isBg[i + w])
      ) {
        refFrontier.push(i);
      }
    }
  }
  for (let step = 0; step < 8 && refFrontier.length > 0; step++) {
    const nextF: number[] = [];
    for (let k = 0; k < refFrontier.length; k++) {
      const p = refFrontier[k];
      const px = p % w;
      const py = (p - px) / w;
      const rr = bgRefR[p];
      const rg = bgRefG[p];
      const rb = bgRefB[p];
      const spread = (np: number) => {
        if (!skyHasRef[np]) {
          skyHasRef[np] = 1;
          bgRefR[np] = rr;
          bgRefG[np] = rg;
          bgRefB[np] = rb;
          nextF.push(np);
        }
      };
      if (px > 0) spread(p - 1);
      if (px < w - 1) spread(p + 1);
      if (py > 0) spread(p - w);
      if (py < h - 1) spread(p + w);
    }
    refFrontier = nextF;
  }

  return {
    isBg,
    bgDist,
    bgRefR,
    bgRefG,
    bgRefB,
    fgProtected,
    isSoftHorizon,
  };
}

/**
 * Multi-Cluster Nature & Semantic-Guided GrabCut Matting Engine:
 *   - Handles complex multi-color / nature / outdoor / cluttered backgrounds (trees, foliage,
 *     grass, bokeh, sky, rooms) behind foreground subjects.
 *   - When `params.semanticHint` is provided (from server-side Gemini Vision), fuses the semantic
 *     subject polygons + guaranteed FG/BG anchor points with iterative pixel-level Edge-Aware GrabCut
 *     so the final silhouette snaps to the exact individual pixels at any export resolution.
 *   - When `params.semanticHint` is absent, runs local Multi-Cluster Border GMM + Focus/Color Saliency
 *     GrabCut so complex nature photos work immediately with zero network delay.
 */
export function computeComplexNatureMask(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  _chromaGradMap: Float32Array,
  w: number,
  h: number,
  params: MathPipelineParams,
  smartKeepMask: Uint8Array | null
): SceneMaskResult {
  const n = w * h;
  const hint: SemanticSceneHint | null = params.semanticHint;

  // If semantic AI explicitly told us this is a sky-horizon landscape AND provided no tight interior polygon
  // (i.e. bottom+left+right borders are foreground), blend semantic sky/fg seeds with sky-horizon logic!
  const isSemanticSkyLandscape =
    Boolean(hint) &&
    hint!.sceneType === 'landscape-sky' &&
    hint!.borderIsForeground.bottom &&
    !hint!.borderIsForeground.top;

  const isBg = new Uint8Array(n);
  const bgDist = new Float32Array(n).fill(50);
  const bgRefR = new Uint8Array(n);
  const bgRefG = new Uint8Array(n);
  const bgRefB = new Uint8Array(n);
  const fgProtected = new Uint8Array(n);

  const kr = params.keepRegion;
  const krMinX = kr ? Math.round(kr.x * w) : 0;
  const krMaxX = kr ? Math.round((kr.x + kr.width) * w) : w - 1;
  const krMinY = kr ? Math.round(kr.y * h) : 0;
  const krMaxY = kr ? Math.round((kr.y + kr.height) * h) : h - 1;

  const texRad = Math.max(2, Math.min(4, Math.round(Math.min(w, h) / 160)));
  const texMap = computeLocalLumaStd(labBuf, w, h, texRad);

  // 1. Build Spatial Prior Map `spatialFgPrior` in [0, 1]
  //    - With semanticHint polygons: smooth SDF-like ribbon (core ~1.0, exterior ~0.0, boundary ~0.5)
  //    - Without semanticHint: center-weighted focus + border-contrast saliency prior
  const spatialFgPrior = new Float32Array(n);
  let polyMask: Uint8Array | null = null;
  let polySmooth: Float32Array | null = null;

  if (hint && hint.foregroundPolygons.length > 0) {
    polyMask = rasterizeNormalizedPolygons(hint.foregroundPolygons, w, h);
    let polyCount = 0;
    for (let i = 0; i < n; i++) polyCount += polyMask[i];

    if (polyCount >= n * 0.015 && polyCount <= n * 0.96) {
      const polyFloat = new Float32Array(n);
      for (let i = 0; i < n; i++) polyFloat[i] = polyMask[i];
      const ribbonR = Math.max(6, Math.min(28, Math.round(Math.min(w, h) * 0.032)));
      polySmooth = fastBoxBlur(polyFloat, w, h, ribbonR);
      for (let i = 0; i < n; i++) {
        spatialFgPrior[i] = polySmooth[i];
      }
    } else {
      polyMask = null;
    }
  }

  // 2. Collect Initial Background & Foreground Samples for Multi-Cluster GMMs (K = 8)
  const bgSamples: number[] = [];
  const fgSamples: number[] = [];
  const stride = Math.max(2, Math.floor(Math.sqrt(n / 9000)));

  const pushPatchSamples = (nx: number, ny: number, target: number[], r = 4) => {
    const cx = Math.max(0, Math.min(w - 1, Math.round(nx * (w - 1))));
    const cy = Math.max(0, Math.min(h - 1, Math.round(ny * (h - 1))));
    for (let dy = -r; dy <= r; dy += 2) {
      for (let dx = -r; dx <= r; dx += 2) {
        const x = Math.max(0, Math.min(w - 1, cx + dx));
        const y = Math.max(0, Math.min(h - 1, cy + dy));
        target.push(y * w + x);
      }
    }
  };

  // Explicit user pins always get high weight
  for (const pin of params.pins) {
    const target = pin.kind === 'bg' ? bgSamples : fgSamples;
    for (let rep = 0; rep < 3; rep++) pushPatchSamples(pin.x, pin.y, target, 4);
  }

  if (hint) {
    for (const pt of hint.backgroundPoints) {
      pushPatchSamples(pt.x, pt.y, bgSamples, 5);
    }
    for (const pt of hint.foregroundPoints) {
      pushPatchSamples(pt.x, pt.y, fgSamples, 5);
    }
  }

  // Border sampling (skipping any edges explicitly marked as foreground by semanticHint,
  // or auto-detecting a busy foreground-occluded bottom edge when no semanticHint is provided!)
  const bBandX = Math.max(4, Math.round(w * 0.045));
  const bBandY = Math.max(4, Math.round(h * 0.045));
  let autoSkipBot = false;
  if (!hint) {
    let topGradSum = 0;
    let topCnt = 0;
    let botGradSum = 0;
    let botCnt = 0;
    for (let x = bBandX; x < w - bBandX; x += Math.max(2, stride)) {
      topGradSum += gradMap[Math.min(h - 1, Math.round(bBandY * 0.5)) * w + x];
      topCnt++;
      botGradSum += gradMap[Math.max(0, h - 1 - Math.round(bBandY * 0.5)) * w + x];
      botCnt++;
    }
    const meanTopG = topGradSum / Math.max(1, topCnt);
    const meanBotG = botGradSum / Math.max(1, botCnt);
    if (meanBotG >= Math.max(0.14, meanTopG * 2.1)) {
      autoSkipBot = true;
    }
  }
  const skipTop = hint?.borderIsForeground.top ?? false;
  const skipBot = hint?.borderIsForeground.bottom ?? autoSkipBot;
  const skipLeft = hint?.borderIsForeground.left ?? false;
  const skipRight = hint?.borderIsForeground.right ?? false;

  for (let y = 1; y < h - 1; y += stride) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += stride) {
      const p = row + x;
      if (polySmooth) {
        if (polySmooth[p] <= 0.04) bgSamples.push(p);
        continue;
      }
      const nearTop = !skipTop && y < bBandY;
      const nearBot = !skipBot && y >= h - bBandY;
      const nearLeft = !skipLeft && x < bBandX;
      const nearRight = !skipRight && x >= w - bBandX;
      if (nearTop || nearBot || nearLeft || nearRight) {
        bgSamples.push(p);
      }
    }
  }

  if (bgSamples.length < 16) {
    // Fallback: sample top border at minimum
    for (let x = 2; x < w - 2; x += stride) {
      bgSamples.push(2 * w + x);
    }
  }

  let bgClusters = runSceneKMeans(data, labBuf, bgSamples, 10);

  // Measure background texture distribution (crucial for telephoto wildlife/animal bokeh scenes!)
  const bgTexVals: number[] = [];
  for (let i = 0; i < bgSamples.length; i++) {
    bgTexVals.push(texMap[bgSamples[i]]);
  }
  bgTexVals.sort((a, b) => a - b);
  const bgMedTex = bgTexVals[Math.floor(bgTexVals.length * 0.6)] ?? 3.5;

  // When a semantic polygon is provided, only add interior pixels that genuinely differ from bgClusters
  // so background foliage/sky accidentally inside a coarse polygon never contaminates fgClusters!
  if (polySmooth) {
    const strictFgFromPoly: number[] = [];
    for (let y = 1; y < h - 1; y += stride) {
      const row = y * w;
      for (let x = 1; x < w - 1; x += stride) {
        const p = row + x;
        if (polySmooth[p] >= 0.88) {
          const li = p * 3;
          const dB = labDistClusters(labBuf[li], labBuf[li + 1], labBuf[li + 2], bgClusters, 0.85, 1.85).dist;
          if (dB >= 11.5) {
            strictFgFromPoly.push(p);
          }
        }
      }
    }
    for (let i = 0; i < strictFgFromPoly.length; i++) fgSamples.push(strictFgFromPoly[i]);
  }

  // If no semantic polygon gave us fgSamples yet, build local focus + color-contrast saliency prior
  if (!polySmooth) {
    const salRaw = new Float32Array(n);
    const invHalfW = 2 / Math.max(1, w);
    const invHalfH = 2 / Math.max(1, h);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      const ny = y * invHalfH - 1;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        const li = p * 3;
        const dBg = labDistClusters(labBuf[li], labBuf[li + 1], labBuf[li + 2], bgClusters, 0.85, 1.85).dist;
        const nx = x * invHalfW - 1;
        const r2 = nx * nx * 0.85 + ny * ny * 0.95;
        const centerW = Math.exp(-r2 * 1.15);
        // Focus contrast: sharp fur/feathers/subject detail stands out strongly against out-of-focus nature bokeh
        const focusBoost = texMap[p] > bgMedTex * 1.25 ? Math.min(24, (texMap[p] - bgMedTex) * 2.1) : 0;
        // Penalize smooth out-of-focus bokeh regions so mid-ground flowers/foliage don't seed foreground
        const bokehDamp = texMap[p] < Math.max(2.6, bgMedTex * 0.95) && dBg < 24 ? 0.55 : 1.0;
        const score = (dBg * bokehDamp + focusBoost) * (0.30 + 0.90 * centerW);
        salRaw[p] = score;
      }
    }

    const salBlur = fastBoxBlur(salRaw, w, h, Math.max(4, Math.round(Math.min(w, h) * 0.015)));
    let maxSal = 1;
    for (let i = 0; i < n; i++) if (salBlur[i] > maxSal) maxSal = salBlur[i];
    const invMaxSal = 1 / maxSal;

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        const normSal = salBlur[p] * invMaxSal;
        spatialFgPrior[p] = normSal;
        if (
          x > bBandX &&
          x < w - bBandX &&
          y > bBandY &&
          y < h - bBandY &&
          normSal >= 0.45 &&
          x % stride === 0 &&
          y % stride === 0
        ) {
          fgSamples.push(p);
        }
      }
    }
  }

  if (fgSamples.length < 16) {
    // Center box fallback
    for (let y = Math.round(h * 0.3); y < Math.round(h * 0.7); y += stride) {
      for (let x = Math.round(w * 0.3); x < Math.round(w * 0.7); x += stride) {
        fgSamples.push(y * w + x);
      }
    }
  }

  let fgClusters = runSceneKMeans(data, labBuf, fgSamples, 8);

  // Measure whether this is a shallow depth-of-field wildlife/portrait photo (sharp subject on smooth bokeh)
  const fgTexVals: number[] = [];
  for (let i = 0; i < fgSamples.length; i++) {
    fgTexVals.push(texMap[fgSamples[i]]);
  }
  fgTexVals.sort((a, b) => a - b);
  const fgMedTex = fgTexVals[Math.floor(fgTexVals.length * 0.5)] ?? 6.0;
  const isBokehDepthScene = fgMedTex >= Math.max(4.0, bgMedTex * 1.45);
  const smoothBokehTexThresh = Math.min(bgMedTex * 1.25 + 0.6, fgMedTex * 0.58);

  // Protect smart-keep loops and explicit fg pins
  for (let i = 0; i < n; i++) {
    if (smartKeepMask && smartKeepMask[i] === 1) {
      fgProtected[i] = 1;
    }
  }

  // 3. Iterative Edge-Snapping Exterior Peel + Focus-Aware GrabCut EM (3 iterations)
  //    Peels nature/bokeh/cluttered background inward from the exterior (and outside any semantic polygon)
  //    stopping cleanly on real Sobel silhouette edges & textured fur/feathers, while stripping smooth
  //    out-of-focus bokeh dots and foliage clinging near the subject rim.
  const fgProb = new Float32Array(n);
  const dBgBuf = new Float32Array(n);
  const dFgBuf = new Float32Array(n);
  const tolBias = (params.tolerance - 20) * 0.35;
  const edgeSmoothW = 0.45 + (params.edgeProtect / 100) * 0.45;
  const peelQ = new Int32Array(n);

  for (let iter = 0; iter < 3; iter++) {
    for (let i = 0; i < n; i++) {
      const li = i * 3;
      const l = labBuf[li];
      const a = labBuf[li + 1];
      const b = labBuf[li + 2];

      const bgRes = labDistClusters(l, a, b, bgClusters, 0.85, 1.85);
      const fgRes = labDistClusters(l, a, b, fgClusters, 0.85, 1.85);
      dBgBuf[i] = bgRes.dist;
      dFgBuf[i] = fgRes.dist;
      bgDist[i] = bgRes.dist;

      const bcl = bgClusters[bgRes.idx];
      if (bcl) {
        bgRefR[i] = clampByte(bcl.r);
        bgRefG[i] = clampByte(bcl.g);
        bgRefB[i] = clampByte(bcl.bl);
      }

      if (fgProtected[i]) {
        fgProb[i] = 1;
        continue;
      }

      // Focus cue for wildlife/bokeh scenes: sharp fur/eyes/feathers get a gentle FG boost,
      // while smooth out-of-focus bokeh pixels outside the core get a gentle BG penalty.
      let focusTerm = 0;
      if (isBokehDepthScene) {
        const tx = texMap[i];
        if (tx <= smoothBokehTexThresh && gradMap[i] < 0.085) {
          focusTerm = -5.5;
        } else if (tx >= fgMedTex * 0.92 && bgRes.dist >= 11) {
          focusTerm = Math.min(6.5, (tx - smoothBokehTexThresh) * 1.1);
        }
      }

      const sp = spatialFgPrior[i];
      if (polySmooth) {
        // Gentle spatial guidance: keeps far exterior firmly BG, lets GMM + focus dominate inside loose polygons!
        const priorTerm = sp < 0.08 ? -20 : sp > 0.92 ? 4.5 : (sp - 0.5) * 14;
        const colorTerm = bgRes.dist - fgRes.dist - tolBias + focusTerm;
        fgProb[i] = clamp01(0.5 + (colorTerm + priorTerm) * 0.06);
      } else {
        const priorTerm = (sp - 0.38) * 20;
        const colorTerm = bgRes.dist - fgRes.dist - tolBias + focusTerm;
        fgProb[i] = clamp01(0.5 + (colorTerm + priorTerm) * 0.06);
      }
    }

    // Edge-snapping exterior peel: mark pixels reachable from the outside background
    // that match BG clusters better than FG clusters OR are smooth out-of-focus bokeh!
    const peeled = new Uint8Array(n);
    let qh = 0;
    let qt = 0;
    const seedPeel = (p: number) => {
      if (peeled[p] || fgProtected[p]) return;
      if (polySmooth && polySmooth[p] > 0.45 && dFgBuf[p] < dBgBuf[p] * 0.85) return;
      if (!polySmooth && fgProb[p] >= 0.55) return;
      peeled[p] = 1;
      peelQ[qt++] = p;
    };

    if (!skipTop) for (let x = 0; x < w; x++) seedPeel(x);
    if (!skipBot) for (let x = 0; x < w; x++) seedPeel((h - 1) * w + x);
    if (!skipLeft) for (let y = 1; y < h - 1; y++) seedPeel(y * w);
    if (!skipRight) for (let y = 1; y < h - 1; y++) seedPeel(y * w + (w - 1));
    if (polySmooth) {
      for (let i = 0; i < n; i++) {
        if (polySmooth[i] <= 0.04 && !fgProtected[i]) {
          peeled[i] = 1;
          peelQ[qt++] = i;
        }
      }
    }
    if (hint) {
      for (const pt of hint.backgroundPoints) {
        const bx = Math.max(0, Math.min(w - 1, Math.round(pt.x * (w - 1))));
        const by = Math.max(0, Math.min(h - 1, Math.round(pt.y * (h - 1))));
        const bp = by * w + bx;
        if (!peeled[bp] && !fgProtected[bp]) {
          peeled[bp] = 1;
          peelQ[qt++] = bp;
        }
      }
    }

    const edgeGate = 0.28 - (params.edgeProtect / 100) * 0.08;
    while (qh < qt) {
      const p = peelQ[qh++];
      const px = p % w;
      const py = (p - px) / w;
      const tryPeelNb = (np: number) => {
        if (peeled[np] || fgProtected[np]) return;
        const dB = dBgBuf[np];
        const dF = dFgBuf[np];
        // Stop dead at sharp object boundary when stepping onto a clearly FG-colored pixel
        if (gradMap[np] >= edgeGate && dF < dB * 0.78) return;
        const margin = polySmooth
          ? (polySmooth[np] > 0.88 ? 0.95 : 1.15)
          : 1.05;
        const isColorBg = dB <= dF * margin + tolBias * 0.5 && (dB < 26 || fgProb[np] < 0.48);
        // Also peel smooth out-of-focus bokeh dots (like blurred wildflowers/highlights beside fur)
        const isSmoothBokehBg =
          isBokehDepthScene &&
          texMap[np] <= smoothBokehTexThresh &&
          gradMap[np] < 0.075 &&
          (!polySmooth || polySmooth[np] < 0.75) &&
          dB <= dF * 1.45 + 6 &&
          dF >= 7.5;
        if (isColorBg || isSmoothBokehBg) {
          peeled[np] = 1;
          peelQ[qt++] = np;
        }
      };
      if (px > 0) tryPeelNb(p - 1);
      if (px < w - 1) tryPeelNb(p + 1);
      if (py > 0) tryPeelNb(p - w);
      if (py < h - 1) tryPeelNb(p + w);
    }

    for (let i = 0; i < n; i++) {
      if (peeled[i]) {
        fgProb[i] = Math.min(fgProb[i], 0.10);
      } else if (polySmooth && polySmooth[i] >= 0.45 && !fgProtected[i] && dFgBuf[i] <= dBgBuf[i] * 1.1) {
        // Unpeeled interior enclosed by the subject's crisp edge stays solid foreground!
        fgProb[i] = Math.max(fgProb[i], 0.80);
      }
    }

    // Edge-preserving bilateral/spatial regularization pass (2 sweeps per EM iter)
    const tmpProb = new Float32Array(fgProb);
    for (let sweep = 0; sweep < 2; sweep++) {
      const srcP = sweep === 0 ? fgProb : tmpProb;
      const dstP = sweep === 0 ? tmpProb : fgProb;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const p = row + x;
          if (fgProtected[p]) {
            dstP[p] = 1;
            continue;
          }
          const li = p * 3;
          const l0 = labBuf[li];
          const a0 = labBuf[li + 1];
          const b0 = labBuf[li + 2];

          let acc = srcP[p] * 1.4;
          let wSum = 1.4;
          const nbs = [p - 1, p + 1, p - w, p + w];
          for (let k = 0; k < 4; k++) {
            const np = nbs[k];
            const nli = np * 3;
            const dl = labBuf[nli] - l0;
            const da = labBuf[nli + 1] - a0;
            const db = labBuf[nli + 2] - b0;
            const cDiff2 = dl * dl * 0.55 + (da * da + db * db) * 2.4;
            const edgeWt = Math.exp(-cDiff2 / 65) * edgeSmoothW;
            acc += srcP[np] * edgeWt;
            wSum += edgeWt;
          }
          dstP[p] = acc / wSum;
        }
      }
    }

    // Re-estimate GMM clusters on iterations 0 and 1
    if (iter < 2) {
      const nextBg: number[] = [];
      const nextFg: number[] = [];
      for (let y = 1; y < h - 1; y += stride) {
        const row = y * w;
        for (let x = 1; x < w - 1; x += stride) {
          const p = row + x;
          if (fgProb[p] >= 0.72) nextFg.push(p);
          else if (fgProb[p] <= 0.25) nextBg.push(p);
        }
      }
      if (hint) {
        for (const pt of hint.backgroundPoints) pushPatchSamples(pt.x, pt.y, nextBg, 3);
        for (const pt of hint.foregroundPoints) pushPatchSamples(pt.x, pt.y, nextFg, 3);
      }
      for (const pin of params.pins) {
        pushPatchSamples(pin.x, pin.y, pin.kind === 'bg' ? nextBg : nextFg, 4);
      }
      if (nextBg.length >= 16) bgClusters = runSceneKMeans(data, labBuf, nextBg, 10);
      if (nextFg.length >= 16) fgClusters = runSceneKMeans(data, labBuf, nextFg, 8);
    }
  }

  // Convert probabilities to initial binary mask
  for (let i = 0; i < n; i++) {
    isBg[i] = fgProb[i] < 0.5 && !fgProtected[i] ? 1 : 0;
  }

  // Respect Keep Region hard outside deletion
  if (kr) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const outY = y < krMinY || y > krMaxY;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (!fgProtected[p] && (outY || x < krMinX || x > krMaxX)) {
          isBg[p] = 1;
        }
      }
    }
  }

  // 4. Connected Component Cleanup:
  //    Keep primary subject(s) and decisively discard stray out-of-focus bokeh islands & border fragments!
  const vis = new Uint8Array(n);
  const q = new Int32Array(n);
  const comps: Array<{
    pixels: Int32Array;
    size: number;
    touchesBgEdge: boolean;
    hasProt: boolean;
    meanTex: number;
    meanBgDist: number;
    meanFgMargin: number;
    polyOverlap: number;
    score: number;
  }> = [];

  for (let i = 0; i < n; i++) {
    if (isBg[i] || vis[i]) continue;
    let qh = 0;
    let qt = 0;
    vis[i] = 1;
    q[qt++] = i;
    let touchesBgEdge = false;
    let hasProt = false;
    let priorSum = 0;
    let texSum = 0;
    let bgDistSum = 0;
    let fgMarginSum = 0;
    let polyHits = 0;

    while (qh < qt) {
      const p = q[qh++];
      const px = p % w;
      const py = (p - px) / w;
      if (fgProtected[p]) hasProt = true;
      priorSum += spatialFgPrior[p];
      texSum += texMap[p];
      bgDistSum += dBgBuf[p];
      fgMarginSum += dBgBuf[p] - dFgBuf[p];
      if (polyMask && polyMask[p] === 1) polyHits++;
      if (
        (py === 0 && !skipTop) ||
        (py === h - 1 && !skipBot) ||
        (px === 0 && !skipLeft) ||
        (px === w - 1 && !skipRight)
      ) {
        touchesBgEdge = true;
      }
      if (px > 0 && !isBg[p - 1] && !vis[p - 1]) {
        vis[p - 1] = 1;
        q[qt++] = p - 1;
      }
      if (px < w - 1 && !isBg[p + 1] && !vis[p + 1]) {
        vis[p + 1] = 1;
        q[qt++] = p + 1;
      }
      if (py > 0 && !isBg[p - w] && !vis[p - w]) {
        vis[p - w] = 1;
        q[qt++] = p - w;
      }
      if (py < h - 1 && !isBg[p + w] && !vis[p + w]) {
        vis[p + w] = 1;
        q[qt++] = p + w;
      }
    }
    const pixels = new Int32Array(qt);
    for (let k = 0; k < qt; k++) pixels[k] = q[k];
    const meanPrior = priorSum / qt;
    const meanTex = texSum / qt;
    const meanBgDist = bgDistSum / qt;
    const meanFgMargin = fgMarginSum / qt;
    const polyOverlap = polyHits / qt;
    comps.push({
      pixels,
      size: qt,
      touchesBgEdge,
      hasProt,
      meanTex,
      meanBgDist,
      meanFgMargin,
      polyOverlap,
      score:
        qt *
        (0.4 + meanPrior) *
        (isBokehDepthScene ? 0.5 + Math.min(1.2, meanTex / Math.max(1, fgMedTex)) : 1.0) *
        (touchesBgEdge && !polySmooth ? 0.55 : 1.0),
    });
  }

  if (comps.length > 0) {
    comps.sort((a, b) => b.score - a.score);
    const primary = comps[0];
    const minKeep = Math.max(80, Math.round(primary.size * 0.06));
    for (let c = 1; c < comps.length; c++) {
      const comp = comps[c];
      if (comp.hasProt) continue;
      let keepSecondary = false;
      if (polyMask) {
        // When guided by semantic polygon(s), keep secondary parts only if they overlap the subject polygon
        keepSecondary = comp.size >= Math.max(48, primary.size * 0.025) && comp.polyOverlap >= 0.35;
      } else {
        const isSharpEnough =
          !isBokehDepthScene || comp.meanTex >= Math.max(3.2, primary.meanTex * 0.58);
        const isDistinctFg = comp.meanBgDist >= 16 && comp.meanFgMargin >= 4.0;
        keepSecondary = comp.size >= minKeep && !comp.touchesBgEdge && isSharpEnough && isDistinctFg;
      }
      if (!keepSecondary) {
        for (let k = 0; k < comp.size; k++) {
          isBg[comp.pixels[k]] = 1;
        }
      }
    }
  }

  // 5. Fill tiny interior background pinholes inside the subject (preserving real open holes if clearHoles is true)
  const hVis = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!isBg[i] || hVis[i]) continue;
    let qh = 0;
    let qt = 0;
    hVis[i] = 1;
    q[qt++] = i;
    let touchesEdge = false;
    let dBgSum = 0;
    while (qh < qt) {
      const p = q[qh++];
      const px = p % w;
      const py = (p - px) / w;
      if (px === 0 || px === w - 1 || py === 0 || py === h - 1) touchesEdge = true;
      dBgSum += bgDist[p];
      if (px > 0 && isBg[p - 1] && !hVis[p - 1]) {
        hVis[p - 1] = 1;
        q[qt++] = p - 1;
      }
      if (px < w - 1 && isBg[p + 1] && !hVis[p + 1]) {
        hVis[p + 1] = 1;
        q[qt++] = p + 1;
      }
      if (py > 0 && isBg[p - w] && !hVis[p - w]) {
        hVis[p - w] = 1;
        q[qt++] = p - w;
      }
      if (py < h - 1 && isBg[p + w] && !hVis[p + w]) {
        hVis[p + w] = 1;
        q[qt++] = p + w;
      }
    }
    const meanBgD = dBgSum / qt;
    if (!touchesEdge && (!params.clearHoles || qt < 60 || meanBgD > 14)) {
      for (let k = 0; k < qt; k++) isBg[q[k]] = 0;
    }
  }

  // 6. Local Background Color Field Diffusion along the subject rim:
  //    Propagates exact nearby background RGB 12px inward so fur/hair color-spill decontamination
  //    neutralizes local green foliage / bokeh fringe accurately instead of using a distant global cluster.
  const refDist = new Int16Array(n).fill(-1);
  let rQh = 0;
  let rQt = 0;
  for (let i = 0; i < n; i++) {
    if (isBg[i]) {
      const di = i * 4;
      bgRefR[i] = data[di];
      bgRefG[i] = data[di + 1];
      bgRefB[i] = data[di + 2];
      refDist[i] = 0;
      // Only enqueue boundary bg pixels adjacent to foreground
      const px = i % w;
      const py = (i - px) / w;
      if (
        (px > 0 && !isBg[i - 1]) ||
        (px < w - 1 && !isBg[i + 1]) ||
        (py > 0 && !isBg[i - w]) ||
        (py < h - 1 && !isBg[i + w])
      ) {
        q[rQt++] = i;
      }
    }
  }
  while (rQh < rQt) {
    const p = q[rQh++];
    const d = refDist[p];
    if (d >= 12) continue;
    const px = p % w;
    const py = (p - px) / w;
    const r0 = bgRefR[p];
    const g0 = bgRefG[p];
    const b0 = bgRefB[p];
    const prop = (np: number) => {
      if (refDist[np] !== -1) return;
      refDist[np] = d + 1;
      bgRefR[np] = r0;
      bgRefG[np] = g0;
      bgRefB[np] = b0;
      q[rQt++] = np;
    };
    if (px > 0) prop(p - 1);
    if (px < w - 1) prop(p + 1);
    if (py > 0) prop(p - w);
    if (py < h - 1) prop(p + w);
  }

  return {
    isBg,
    bgDist,
    bgRefR,
    bgRefG,
    bgRefB,
    fgProtected,
    isSoftHorizon: isSemanticSkyLandscape,
  };
}

/**
 * Helper used by the client to decide whether a loaded image has a non-uniform scene
 * (sky/horizon or complex nature/cluttered backdrop) that benefits from semantic AI enhancement.
 */
export function detectSceneCategoryFromRgba(
  data: Uint8ClampedArray,
  labBuf: Float32Array,
  gradMap: Float32Array,
  w: number,
  h: number
): DetectedSceneKind {
  const cls = classifyImageScene(data, labBuf, gradMap, w, h);
  if (cls.scene === 'sky-horizon') return 'landscape-sky';
  if (cls.scene === 'complex-nature') return 'nature-subject';
  return 'studio';
}
