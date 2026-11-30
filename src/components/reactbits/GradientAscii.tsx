import React, { useEffect, useRef } from 'react';

export interface GradientAsciiProps {
  className?: string;
  opacity?: number;
  cellSize?: number;
  flowSpeed?: number;
  scrambleRadius?: number;
  charset?: string;
  interactive?: boolean;
  tone?: 'dark' | 'light';
}

const DEFAULT_CHARSET = ' .:-=+*#%@';
const SCRAMBLE_GLYPHS = '.:-=+*#%@/\\|[]{}<>';

interface Ripple {
  x: number;
  y: number;
  startTime: number;
}

/**
 * React Bits-style Gradient ASCII monochrome background:
 * Soft flowing monochrome gradient glows rendered purely through ASCII density glyphs,
 * with smooth cursor-reactive character scrambling that settles back into place and click wave ripples.
 */
export const GradientAscii: React.FC<GradientAsciiProps> = ({
  className = '',
  opacity = 0.28,
  cellSize = 15,
  flowSpeed = 0.65,
  scrambleRadius = 125,
  charset = DEFAULT_CHARSET,
  interactive = true,
  tone = 'dark',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    let rafId = 0;
    let width = 0;
    let height = 0;
    let cols = 0;
    let rows = 0;
    let isVisible = true;
    let scrambleEnergy = new Float32Array(0);
    let scrambleChars = new Uint8Array(0);

    const pointer = { x: -9999, y: -9999, active: false };
    const ripples: Ripple[] = [];

    const resize = () => {
      const parent = canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      cols = Math.ceil(width / cellSize) + 1;
      rows = Math.ceil(height / cellSize) + 1;
      const total = cols * rows;
      scrambleEnergy = new Float32Array(total);
      scrambleChars = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        scrambleChars[i] = Math.floor(Math.random() * SCRAMBLE_GLYPHS.length);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const nextVis = entries.some((entry) => entry.isIntersecting);
          if (nextVis && !isVisible && !reducedMotion) {
            isVisible = true;
            lastFrame = performance.now();
            rafId = window.requestAnimationFrame(render);
          } else if (!nextVis) {
            isVisible = false;
            window.cancelAnimationFrame(rafId);
          }
        },
        { rootMargin: '80px' }
      );
      io.observe(canvas);
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!interactive || !isVisible) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= -scrambleRadius && x <= rect.width + scrambleRadius && y >= -scrambleRadius && y <= rect.height + scrambleRadius) {
        pointer.x = x;
        pointer.y = y;
        pointer.active = true;
      } else {
        pointer.active = false;
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!interactive || reducedMotion || !isVisible) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        ripples.push({ x, y, startTime: performance.now() });
        if (ripples.length > 4) ripples.shift();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    let lastFrame = performance.now();
    const charLen = charset.length;
    const invRadius = 1 / Math.max(1, scrambleRadius);
    const MIN_FRAME_MS = 33; // ~30fps keeps ambient ASCII silky while leaving CPU free for buttons

    const render = (now: number) => {
      if (!isVisible) return;
      const elapsed = now - lastFrame;
      if (elapsed < MIN_FRAME_MS && !reducedMotion) {
        rafId = window.requestAnimationFrame(render);
        return;
      }
      const dt = Math.min(0.06, elapsed / 1000);
      lastFrame = now;
      const t = (now * 0.001) * flowSpeed;

      ctx.clearRect(0, 0, width, height);
      ctx.font = `500 ${Math.max(10, cellSize - 3)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Prune expired ripples
      for (let r = ripples.length - 1; r >= 0; r--) {
        if (now - ripples[r].startTime > 1100) ripples.splice(r, 1);
      }

      // Soft monochrome flow anchors
      const ax1 = width * (0.28 + 0.16 * Math.sin(t * 0.65));
      const ay1 = height * (0.34 + 0.18 * Math.cos(t * 0.52));
      const ax2 = width * (0.74 + 0.15 * Math.cos(t * 0.48));
      const ay2 = height * (0.62 + 0.16 * Math.sin(t * 0.61));
      const diag = Math.hypot(width, height) || 1;
      const invDiag = 1 / diag;

      for (let row = 0; row < rows; row++) {
        const cy = row * cellSize + cellSize * 0.5;
        const rowOff = row * cols;

        for (let col = 0; col < cols; col++) {
          const cx = col * cellSize + cellSize * 0.5;
          const idx = rowOff + col;

          // Smooth dual-lobe monochrome glow field + subtle wave modulation
          const d1 = Math.hypot(cx - ax1, cy - ay1) * invDiag;
          const d2 = Math.hypot(cx - ax2, cy - ay2) * invDiag;
          const g1 = Math.exp(-d1 * d1 * 5.2);
          const g2 = Math.exp(-d2 * d2 * 6.0) * 0.85;
          const wave =
            0.5 +
            0.5 *
              Math.sin(col * 0.17 + t * 1.15 + Math.cos(row * 0.14 - t * 0.8));

          let intensity = Math.min(1, g1 * 0.72 + g2 * 0.58 + wave * 0.18);

          // Cursor scramble energy & smooth settle
          if (pointer.active && !reducedMotion) {
            const pd = Math.hypot(cx - pointer.x, cy - pointer.y);
            if (pd < scrambleRadius) {
              const boost = (1 - pd * invRadius) * 0.95;
              if (boost > scrambleEnergy[idx]) {
                scrambleEnergy[idx] = boost;
                if (Math.random() < 0.32) {
                  scrambleChars[idx] = Math.floor(Math.random() * SCRAMBLE_GLYPHS.length);
                }
              }
            }
          }

          // Click wave ripples
          for (let r = 0; r < ripples.length; r++) {
            const rip = ripples[r];
            const age = (now - rip.startTime) / 1000;
            const ringR = age * 460;
            const dist = Math.hypot(cx - rip.x, cy - rip.y);
            const band = Math.abs(dist - ringR);
            if (band < 48) {
              const waveAmt = (1 - band / 48) * Math.max(0, 1 - age / 1.1) * 0.75;
              intensity = Math.min(1, intensity + waveAmt * 0.55);
              if (waveAmt > scrambleEnergy[idx]) {
                scrambleEnergy[idx] = waveAmt;
                scrambleChars[idx] = Math.floor(Math.random() * SCRAMBLE_GLYPHS.length);
              }
            }
          }

          const energy = scrambleEnergy[idx];
          if (energy > 0.005) {
            scrambleEnergy[idx] = Math.max(0, energy - dt * 1.65);
            if (Math.random() < energy * 0.18) {
              scrambleChars[idx] = (scrambleChars[idx] + 1) % SCRAMBLE_GLYPHS.length;
            }
          }

          const combined = Math.min(1, intensity + energy * 0.45);
          if (combined < 0.14) continue;

          const charIdx = Math.min(charLen - 1, Math.floor(combined * charLen));
          const ch = energy > 0.24 ? SCRAMBLE_GLYPHS[scrambleChars[idx]] : charset[charIdx];
          if (ch === ' ') continue;

          // Tone-aware monochrome luminance ramp
          const alpha = Math.min(1, (combined * 0.85 + energy * 0.35) * opacity * 2.1);
          if (tone === 'light') {
            const shade = Math.round(95 - combined * 68);
            ctx.fillStyle = `rgba(${shade}, ${shade + 4}, ${shade + 12}, ${alpha.toFixed(3)})`;
          } else {
            const shade = Math.round(175 + combined * 80);
            ctx.fillStyle = `rgba(${shade}, ${shade}, ${Math.min(255, shade + 4)}, ${alpha.toFixed(3)})`;
          }
          ctx.fillText(ch, cx, cy);
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      io?.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [cellSize, charset, flowSpeed, interactive, opacity, scrambleRadius, tone]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none block w-full h-full ${className}`}
    />
  );
};
