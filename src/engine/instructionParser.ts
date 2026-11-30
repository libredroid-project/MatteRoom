import {
  DEFAULT_MATH_PARAMS,
  MathPipelineParams,
  ParsedInstructionResult,
} from '../types/studio';

function extractNumberNear(text: string, regex: RegExp, fallback: number): number {
  const m = text.match(regex);
  if (!m) return fallback;
  const num = parseFloat(m[1]);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Deterministic zero-AI instruction parser.
 * Maps plain-English product photography instructions directly into pure-math pipeline operations.
 */
export function parseInstruction(
  rawInput: string,
  current: MathPipelineParams
): ParsedInstructionResult {
  const input = rawInput.trim();
  if (!input) {
    return {
      matched: false,
      summary: '',
      opsApplied: [],
      patch: {},
      unsupportedHints: [],
    };
  }

  const lower = input.toLowerCase();
  const patch: Partial<MathPipelineParams> = {};
  const ops: string[] = [];
  const unsupportedHints: string[] = [];

  // 0. Full reset command
  if (/^(reset|revert|start over|clear all|original)(\s+all)?$/.test(lower)) {
    return {
      matched: true,
      isReset: true,
      summary: 'Reset to original photo',
      opsApplied: ['Reset All Adjustments'],
      patch: { ...DEFAULT_MATH_PARAMS },
      unsupportedHints: [],
    };
  }

  // 1. White sweep blowout (keeps original floor shadow without hard cutout)
  const wantsSweepOnly =
    /\b(white sweep|whiten background|pure white sweep|blow\s*out\s*background|brighten background)\b/.test(
      lower
    ) && !/\b(remove|cutout|cut out|transparent|erase|delete|strip)\b/.test(lower);

  if (wantsSweepOnly) {
    const val = Math.min(100, Math.max(25, extractNumberNear(lower, /(?:sweep|whiten|background)[^\d]{0,16}(\d{1,3})/, 82)));
    patch.pureWhiteSweep = val;
    patch.removeBg = false;
    ops.push(`Pure White Sweep (${val}%)`);
  }

  // 2. Background removal / cutout / isolation (studio, sky, and nature scenes)
  const wantsSkyRemoval =
    /\b(remove\s+(the\s+)?(sky|clouds?|overcast|mist|fog|horizon)|clear\s+(the\s+)?(sky|clouds?)|erase\s+(the\s+)?(sky|clouds?)|strip\s+(the\s+)?(sky|clouds?)|sky\s+(removal|mode)|landscape\s+mode)\b/.test(
      lower
    );

  const wantsNatureRemoval =
    /\b(remove\s+(the\s+)?(nature|outdoor|forest|trees?|foliage|grass|scenery|complex)\s*(background|bg|backdrop)?|clear\s+(the\s+)?(nature|outdoor|forest|trees?|foliage)\s*(background|bg)?|nature\s+(background|mode)|outdoor\s+(background|mode)|complex\s+background)\b/.test(
      lower
    );

  const wantsStudioMode =
    /\b(studio\s+mode|solid\s+background\s+mode|studio\s+backdrop\s+mode)\b/.test(lower);

  const wantsAutoSceneMode =
    /\b(auto\s+(scene|detect|background)|detect\s+(scene|background))\b/.test(lower);

  const wantsRemoveBg =
    wantsSkyRemoval ||
    wantsNatureRemoval ||
    /\b(remove\s+(the\s+)?(background|bg|backdrop)|cut\s*out|transparent|isolate|strip\s+(the\s+)?(background|bg)|clear\s+(the\s+)?(background|bg)|erase\s+(the\s+)?(background|bg)|no\s+background|png\s+cutout)\b/.test(
      lower
    );

  const wantsRestoreBg =
    /\b(keep\s+(the\s+)?background|restore\s+(the\s+)?background|undo\s+cutout|disable\s+cutout)\b/.test(
      lower
    );

  if (wantsRestoreBg) {
    patch.removeBg = false;
    ops.push('Restore Original Background');
  } else if (wantsRemoveBg) {
    patch.removeBg = true;
    patch.clearHoles = true;
    patch.morphClean = true;
    if (wantsSkyRemoval) {
      patch.bgMode = 'sky';
      patch.semanticHint = null;
      ops.push('Remove Sky & Clouds');
    } else if (wantsNatureRemoval) {
      patch.bgMode = 'nature';
      ops.push('Remove Nature Background');
    } else {
      ops.push('Background Cutout');
    }
  }

  if (wantsStudioMode) {
    patch.bgMode = 'studio';
    patch.semanticHint = null;
    ops.push('Studio Mode');
  } else if (wantsAutoSceneMode) {
    patch.bgMode = 'auto';
    ops.push('Auto Scene Detect');
  }

  // Explicit hole clearing inside handles / arches
  if (/\b(handle|arch|hole|inside|loop|interior)\b/.test(lower)) {
    patch.removeBg = true;
    patch.clearHoles = true;
    ops.push('Clear Enclosed Holes');
  }

  // 3. Backdrop replacement & exact hex color parsing
  const hexMatch = input.match(/#([0-9A-Fa-f]{6})\b/);
  if (hexMatch) {
    patch.removeBg = true;
    patch.backdrop = 'custom';
    patch.customBackdropHex = `#${hexMatch[1].toUpperCase()}`;
    ops.push(`Backdrop ${patch.customBackdropHex}`);
  } else if (/\b(transparent|alpha|see[- ]through|checkerboard|cutout\s*png|transparent\s*png)\b/.test(lower)) {
    patch.removeBg = true;
    patch.backdrop = 'transparent';
    ops.push('Transparent PNG');
  } else if (
    /\b(pure\s*white|amazon|white\s*background|white\s*backdrop|white\s*studio|on\s+white)\b/.test(
      lower
    ) &&
    !wantsSweepOnly
  ) {
    patch.removeBg = true;
    patch.backdrop = 'pure-white';
    ops.push('Pure White Backdrop');
  } else if (/\b(warm\s*stone|stone|travertine|beige|cream|linen|sand\s*backdrop|sand\s*background)\b/.test(lower)) {
    patch.removeBg = true;
    patch.backdrop = 'warm-stone';
    ops.push('Warm Stone Backdrop');
  } else if (/\b(cool\s*studio|light\s*gray|grey\s*studio|silver\s*backdrop|neutral\s*studio|studio\s*gradient)\b/.test(lower)) {
    patch.removeBg = true;
    patch.backdrop = 'cool-studio';
    ops.push('Cool Studio Sweep');
  } else if (/\b(dark\s*charcoal|charcoal|dark\s*background|dark\s*backdrop|black\s*background|black\s*backdrop|darkroom)\b/.test(lower)) {
    patch.removeBg = true;
    patch.backdrop = 'charcoal';
    ops.push('Charcoal Backdrop');
  }

  // 4. Cutout matte tuning (tolerance, feather, defringe, edge protect)
  const tolMatch = lower.match(/\btolerance(?:\s+to|\s*=|\s+of)?\s+(\d{1,2})\b/);
  if (tolMatch) {
    const val = Math.max(6, Math.min(80, parseInt(tolMatch[1], 10)));
    patch.removeBg = true;
    patch.tolerance = val;
    ops.push(`Tolerance ${val}`);
  } else if (/\b(more\s+aggressive|higher\s+tolerance|expand\s+cutout|stronger\s+cutout)\b/.test(lower)) {
    patch.removeBg = true;
    patch.tolerance = Math.min(75, current.tolerance + 10);
    ops.push(`Tolerance ${patch.tolerance}`);
  } else if (/\b(gentler\s+cutout|lower\s+tolerance|tighter\s+tolerance|less\s+aggressive)\b/.test(lower)) {
    patch.removeBg = true;
    patch.tolerance = Math.max(8, current.tolerance - 8);
    ops.push(`Tolerance ${patch.tolerance}`);
  }

  const featherMatch = lower.match(/\bfeather(?:\s+to|\s*=)?\s+(\d(?:\.\d)?)\b/);
  if (featherMatch) {
    patch.feather = Math.max(0, Math.min(8, parseFloat(featherMatch[1])));
    ops.push(`Feather ${patch.feather}px`);
  } else if (/\b(softer\s+edge|feather\s+edge|smooth\s+edge|soft\s+edge)\b/.test(lower)) {
    patch.feather = Math.min(6, Math.max(2.5, current.feather + 1.5));
    ops.push(`Edge Feather ${patch.feather.toFixed(1)}px`);
  } else if (/\b(crisp\s+edge|hard\s+edge|no\s+feather)\b/.test(lower)) {
    patch.feather = 0.5;
    ops.push('Crisp Cutout Edge');
  }

  if (/\b(defringe|remove\s+halo|remove\s+fringe|clean\s+edge|spill|edge\s+halo)\b/.test(lower)) {
    patch.defringe = 92;
    ops.push('Defringe Edge Halo');
  }

  // 5. Contact shadow synthesis
  if (/\b(no\s+shadow|remove\s+shadow|without\s+shadow|flat\s+cutout)\b/.test(lower)) {
    patch.shadowEnabled = false;
    ops.push('Remove Shadow');
  } else if (/\b(soft\s+shadow|contact\s+shadow|drop\s+shadow|ground\s+shadow|grounding\s+shadow|add\s+shadow|with\s+shadow)\b/.test(lower)) {
    patch.removeBg = true;
    patch.shadowEnabled = true;
    if (/\b(strong|deep|heavy)\s+shadow\b/.test(lower)) {
      patch.shadowOpacity = 50;
      patch.shadowBlur = 14;
    } else if (/\b(subtle|light|faint)\s+shadow\b/.test(lower)) {
      patch.shadowOpacity = 22;
      patch.shadowBlur = 24;
    } else {
      patch.shadowOpacity = 34;
      patch.shadowBlur = 18;
    }
    ops.push('Soft Contact Shadow');
  }

  // 6. Photometric cleanup: White Balance, Exposure, Contrast, Highlights, Shadows, Temperature, Saturation
  if (/\b(auto\s*white\s*balance|white\s*balance|fix\s+(yellow|warm|blue|cool|color)\s*cast|remove\s+(yellow|warm|blue|cool|color)\s*cast|neutralize\s+color|auto\s+color|color\s+correct)\b/.test(lower)) {
    patch.autoWhiteBalance = true;
    if (/\b(yellow|warm)\s*cast\b/.test(lower)) {
      patch.temperature = Math.max(-45, current.temperature - 14);
      ops.push('Remove Yellow Cast');
    } else if (/\b(blue|cool)\s*cast\b/.test(lower)) {
      patch.temperature = Math.min(45, current.temperature + 14);
      ops.push('Remove Cool Cast');
    } else {
      ops.push('Auto White Balance');
    }
  }

  if (/\b(warmer|warm\s+up|warm\s+tone|golden)\b/.test(lower) && !/\bwarm\s*stone\b/.test(lower)) {
    const amt = extractNumberNear(lower, /warm(?:er|\s+up)?[^\d]{0,10}(\d{1,2})/, 18);
    patch.temperature = Math.min(80, current.temperature + amt);
    ops.push(`Warmth +${amt}`);
  } else if (/\b(cooler|cool\s+down|cool\s+tone)\b/.test(lower) && !/\bcool\s*studio\b/.test(lower)) {
    const amt = extractNumberNear(lower, /cool(?:er|\s+down)?[^\d]{0,10}(\d{1,2})/, 18);
    patch.temperature = Math.max(-80, current.temperature - amt);
    ops.push(`Warmth -${amt}`);
  }

  if (/\b(brighten|brighter|lighter|increase\s+exposure|lift\s+exposure|more\s+light)\b/.test(lower)) {
    const pct = extractNumberNear(lower, /(?:brighten|brighter|lighter|exposure)[^\d]{0,12}(\d{1,2})/, 15);
    patch.exposure = Math.min(85, current.exposure + pct);
    ops.push(`Exposure +${pct}%`);
  } else if (/\b(darken|darker|dimmer|decrease\s+exposure|lower\s+exposure|less\s+bright)\b/.test(lower)) {
    const pct = extractNumberNear(lower, /(?:darken|darker|dimmer|exposure)[^\d]{0,12}(\d{1,2})/, 15);
    patch.exposure = Math.max(-85, current.exposure - pct);
    ops.push(`Exposure -${pct}%`);
  }

  if (/\b(increase\s+contrast|more\s+contrast|boost\s+contrast|punchy|pop|higher\s+contrast|contrast)\b/.test(lower) && !/\b(less|lower|reduce|decrease)\s+contrast\b/.test(lower)) {
    const pct = extractNumberNear(lower, /contrast[^\d]{0,12}(\d{1,2})/, 16);
    patch.contrast = Math.min(80, current.contrast + pct);
    ops.push(`Contrast +${pct}`);
  } else if (/\b(less\s+contrast|lower\s+contrast|reduce\s+contrast|decrease\s+contrast|softer\s+contrast)\b/.test(lower)) {
    const pct = extractNumberNear(lower, /contrast[^\d]{0,12}(\d{1,2})/, 14);
    patch.contrast = Math.max(-60, current.contrast - pct);
    ops.push(`Contrast -${pct}`);
  }

  if (/\b(lift\s+shadows|brighten\s+shadows|open\s+shadows|fill\s+shadows)\b/.test(lower)) {
    patch.shadows = Math.min(80, current.shadows + 24);
    ops.push('Lift Shadows +24');
  }
  if (/\b(recover\s+highlights|tame\s+highlights|reduce\s+glare|reduce\s+highlights|less\s+glare)\b/.test(lower)) {
    patch.highlights = Math.max(-80, current.highlights - 26);
    ops.push('Recover Highlights -26');
  }

  if (/\b(black\s*and\s*white|monochrome|grayscale|greyscale)\b/.test(lower)) {
    patch.saturation = -100;
    ops.push('Monochrome');
  } else if (/\b(more\s+vibrant|vibrance|boost\s+color|richer\s+color|saturate|more\s+saturation)\b/.test(lower)) {
    const pct = extractNumberNear(lower, /(?:vibran\w*|saturat\w*)[^\d]{0,12}(\d{1,2})/, 18);
    patch.saturation = Math.min(80, current.saturation + pct);
    ops.push(`Saturation +${pct}`);
  } else if (/\b(desaturate|muted|less\s+saturation|less\s+vibrant)\b/.test(lower)) {
    const pct = extractNumberNear(lower, /(?:desaturat\w*|saturat\w*)[^\d]{0,12}(\d{1,2})/, 22);
    patch.saturation = Math.max(-100, current.saturation - pct);
    ops.push(`Saturation -${pct}`);
  }

  // 7. Sharpen & Despeckle dust
  if (/\b(sharpen|crisp|clarity|detail|enhance\s+details|unsharp)\b/.test(lower)) {
    const val = extractNumberNear(lower, /(?:sharpen|crisp|clarity)[^\d]{0,12}(\d{1,3})/, 42);
    patch.sharpen = Math.min(100, Math.max(20, val));
    ops.push(`Unsharp Mask (${patch.sharpen}%)`);
  }

  if (/\b(dust|despeckle|speck|clean\s*up\s*noise|reduce\s+noise|denoise|blemish|grain|clean\s+product|clean\s+up)\b/.test(lower)) {
    const val = extractNumberNear(lower, /(?:despeckle|dust|noise)[^\d]{0,12}(\d{1,3})/, 55);
    patch.despeckle = Math.min(100, Math.max(25, val));
    ops.push(`Despeckle Dust (${patch.despeckle}%)`);
    if (/\bclean\s*up\b/.test(lower) && patch.autoWhiteBalance === undefined && !current.autoWhiteBalance) {
      patch.autoWhiteBalance = true;
      patch.sharpen = Math.max(current.sharpen, 28);
      ops.push('Auto Color & Detail');
    }
  }

  // 8. Marketplace aspect ratios & centering
  if (/\b(1:1|square|amazon|instagram\s*post|ig\s*square)\b/.test(lower)) {
    patch.aspectRatio = '1:1';
    patch.autoCenter = true;
    if (/\bamazon\b/.test(lower)) {
      patch.fillRatio = 0.85;
      ops.push('Amazon 1:1 (85% Fill)');
    } else {
      ops.push('Square 1:1 Frame');
    }
  } else if (/\b(3:4|shopify|portrait|catalog|vertical\s+product)\b/.test(lower)) {
    patch.aspectRatio = '3:4';
    patch.autoCenter = true;
    ops.push('Shopify 3:4 Portrait');
  } else if (/\b(4:3|storefront|landscape\s+card)\b/.test(lower)) {
    patch.aspectRatio = '4:3';
    patch.autoCenter = true;
    ops.push('Storefront 4:3');
  } else if (/\b(16:9|hero|banner|widescreen|wide)\b/.test(lower)) {
    patch.aspectRatio = '16:9';
    patch.autoCenter = true;
    ops.push('Hero Banner 16:9');
  } else if (/\b(9:16|story|reel|tiktok|mobile\s+full)\b/.test(lower)) {
    patch.aspectRatio = '9:16';
    patch.autoCenter = true;
    ops.push('Social Story 9:16');
  } else if (/\b(original\s+ratio|original\s+size|uncrop)\b/.test(lower)) {
    patch.aspectRatio = 'original';
    ops.push('Original Aspect Ratio');
  }

  if (/\b(center|auto[- ]center|trim\s+margin|recenter)\b/.test(lower)) {
    patch.autoCenter = true;
    ops.push('Auto-Center Subject');
  }

  const fillMatch = lower.match(/\bfill\s+(\d{2})%?\b/);
  if (fillMatch) {
    const pct = Math.max(55, Math.min(95, parseInt(fillMatch[1], 10)));
    patch.fillRatio = pct / 100;
    patch.autoCenter = true;
    ops.push(`Frame Fill ${pct}%`);
  } else if (/\b(tighter\s+crop|closer|larger\s+product|zoom\s+in)\b/.test(lower)) {
    patch.fillRatio = Math.min(0.94, current.fillRatio + 0.08);
    patch.autoCenter = true;
    ops.push(`Tighter Framing (${Math.round(patch.fillRatio * 100)}%)`);
  } else if (/\b(more\s+margin|more\s+padding|smaller\s+product|breathing\s+room)\b/.test(lower)) {
    patch.fillRatio = Math.max(0.58, current.fillRatio - 0.1);
    patch.autoCenter = true;
    ops.push(`Generous Margin (${Math.round(patch.fillRatio * 100)}%)`);
  }

  // 9. Geometric rotate / flip
  const rotMatch = lower.match(/\brotate(?:\s+by)?\s+(-?\d{1,3})\b/);
  if (rotMatch) {
    patch.rotateDeg = (current.rotateDeg + parseInt(rotMatch[1], 10)) % 360;
    ops.push(`Rotate ${rotMatch[1]}°`);
  } else if (/\brotate\s+left\b/.test(lower)) {
    patch.rotateDeg = (current.rotateDeg - 90) % 360;
    ops.push('Rotate -90°');
  } else if (/\brotate\s+right\b/.test(lower)) {
    patch.rotateDeg = (current.rotateDeg + 90) % 360;
    ops.push('Rotate +90°');
  }

  if (/\b(flip\s+horizontal|mirror|flip)\b/.test(lower)) {
    patch.flipH = !current.flipH;
    ops.push('Flip Horizontal');
  }

  // 10. Detect purely generative scene requests (synthesizing new scenes/objects)
  const generativePattern =
    /\b((put|place|add|set)\s+(on|in)\s+(a\s+)?(beach|forest|mountain|kitchen|marble)|kitchen\s+counter|marble\s+table|palm\s+leaf|sunlight\s+dappled|hand\s+holding|model\s+wearing|add\s+flowers|add\s+water\s+splashes|change\s+color\s+of\s+the\s+shoe|relight\s+from\s+behind|replace\s+label|rewrite\s+text)\b/;
  if (generativePattern.test(lower) && !wantsSkyRemoval && !wantsNatureRemoval) {
    unsupportedHints.push(
      'Generating new scenes or adding objects is not supported here—use solid backdrops, Sample Pins, or Spot Heal for cleanup.'
    );
  }

  const dedupOps = Array.from(new Set(ops));
  const matched = dedupOps.length > 0;
  const summary = matched
    ? dedupOps.slice(0, 3).join(' · ') + (dedupOps.length > 3 ? ` +${dedupOps.length - 3}` : '')
    : 'No math command recognized';

  return {
    matched,
    summary,
    opsApplied: dedupOps,
    patch,
    unsupportedHints,
  };
}
