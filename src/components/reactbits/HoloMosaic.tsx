import React, { useEffect, useRef } from 'react';

export interface HoloMosaicProps {
  className?: string;
  tileSize?: number;
  gap?: number;
  opacity?: number;
  interactive?: boolean;
}

interface Wave {
  x: number;
  y: number;
  startTime: number;
}

/**
 * React Bits-style Holo Mosaic monochrome background:
 * Interactive beveled obsidian tiles that flip in smoothly on mount,
 * catch sweeping monochrome silver/white specular light bands with subtle micro-glitter,
 * tilt gently toward the cursor, and ripple on click.
 */
export const HoloMosaic: React.FC<HoloMosaicProps> = ({
  className = '',
  tileSize = 34,
  gap = 4,
  opacity = 0.55,
  interactive = true,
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
    let lastFrame = 0;
    let seeds = new Float32Array(0);
    const mountTime = performance.now();

    const pointer = { x: -9999, y: -9999, active: false };
    const waves: Wave[] = [];

    const resize = () => {
      const parent = canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const pitch = tileSize + gap;
      cols = Math.ceil(width / pitch) + 1;
      rows = Math.ceil(height / pitch) + 1;
      seeds = new Float32Array(cols * rows);
      for (let i = 0; i < seeds.length; i++) {
        // Deterministic spatial hash so glitter feels organic without random flicker
        const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
        seeds[i] = s - Math.floor(s);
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
            lastFrame = 0;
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
      if (x >= -140 && x <= rect.width + 140 && y >= -140 && y <= rect.height + 140) {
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
        waves.push({ x, y, startTime: performance.now() });
        if (waves.length > 3) waves.shift();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    const pitch = tileSize + gap;
    const radius = Math.min(7, Math.floor(tileSize * 0.18));

    const drawRoundRect = (x: number, y: number, w: number, h: number, r: number) => {
      const cr = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + cr, y);
      ctx.arcTo(x + w, y, x + w, y + h, cr);
      ctx.arcTo(x + w, y + h, x, y + h, cr);
      ctx.arcTo(x, y + h, x, y, cr);
      ctx.arcTo(x, y, x + w, y, cr);
      ctx.closePath();
    };

    const MIN_FRAME_MS = 33;

    const render = (now: number) => {
      if (!isVisible) return;
      if (lastFrame && now - lastFrame < MIN_FRAME_MS && !reducedMotion) {
        rafId = window.requestAnimationFrame(render);
        return;
      }
      lastFrame = now;
      const t = (now - mountTime) * 0.001;
      ctx.clearRect(0, 0, width, height);

      for (let wIdx = waves.length - 1; wIdx >= 0; wIdx--) {
        if (now - waves[wIdx].startTime > 1200) waves.splice(wIdx, 1);
      }

      const sweepPos = ((t * 0.22) % 2.4) - 0.7;

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const idx = row * cols + col;
          const seed = seeds[idx] ?? 0.5;
          const bx = col * pitch + gap * 0.5;
          const by = row * pitch + gap * 0.5;
          const cx = bx + tileSize * 0.5;
          const cy = by + tileSize * 0.5;

          // Smooth diagonal flip-in entrance animation on mount
          let flipScale = 1;
          if (!reducedMotion) {
            const delay = (col * 0.018 + row * 0.022 + seed * 0.08);
            const prog = Math.min(1, Math.max(0, (t - delay) / 0.42));
            flipScale = prog < 1 ? 1 - Math.pow(1 - prog, 3) : 1;
          }
          if (flipScale <= 0.02) continue;

          // Diagonal specular light band sweeping across the mosaic
          const diagCoord = (cx / Math.max(1, width) + cy / Math.max(1, height)) * 0.5;
          const bandDist = Math.abs(diagCoord - sweepPos);
          const bandGlow = Math.exp(-bandDist * bandDist * 28);

          // Cursor tilt & spotlight lift
          let cursorLift = 0;
          let tiltX = 0;
          let tiltY = 0;
          if (pointer.active && !reducedMotion) {
            const dx = cx - pointer.x;
            const dy = cy - pointer.y;
            const dist = Math.hypot(dx, dy);
            if (dist < 175) {
              const f = 1 - dist / 175;
              cursorLift = f * f;
              tiltX = (dx / Math.max(1, dist)) * f * 2.2;
              tiltY = (dy / Math.max(1, dist)) * f * 2.2;
            }
          }

          // Click wave ripple
          let waveBoost = 0;
          for (let wIdx = 0; wIdx < waves.length; wIdx++) {
            const wv = waves[wIdx];
            const age = (now - wv.startTime) / 1000;
            const ring = age * 420;
            const dist = Math.hypot(cx - wv.x, cy - wv.y);
            const diff = Math.abs(dist - ring);
            if (diff < 60) {
              waveBoost = Math.max(waveBoost, (1 - diff / 60) * Math.max(0, 1 - age / 1.2));
            }
          }

          // Subtle monochrome glitter shimmer
          const glitter =
            seed > 0.72
              ? Math.pow(0.5 + 0.5 * Math.sin(t * 2.4 + seed * 42), 6) * 0.24
              : 0;

          const energy = Math.min(1, bandGlow * 0.55 + cursorLift * 0.65 + waveBoost * 0.75 + glitter);

          const w = tileSize * flipScale;
          const h = tileSize * (0.25 + 0.75 * flipScale);
          const tx = cx - w * 0.5 + tiltX;
          const ty = cy - h * 0.5 + tiltY;

          // Obsidian tile body with subtle silver specular reflection
          const fillAlpha = (0.045 + energy * 0.14) * opacity;
          drawRoundRect(tx, ty, w, h, radius);
          ctx.fillStyle = `rgba(255, 255, 255, ${fillAlpha.toFixed(3)})`;
          ctx.fill();

          // Crisp monochrome glass bevel border
          const strokeAlpha = (0.075 + energy * 0.28) * opacity;
          ctx.strokeStyle = `rgba(255, 255, 255, ${strokeAlpha.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();

          // Top-left bevel highlight catch-light on energized tiles
          if (energy > 0.22) {
            ctx.beginPath();
            ctx.moveTo(tx + radius, ty + 0.5);
            ctx.lineTo(tx + w - radius, ty + 0.5);
            ctx.strokeStyle = `rgba(255, 255, 255, ${(energy * 0.42 * opacity).toFixed(3)})`;
            ctx.stroke();
          }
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
  }, [gap, interactive, opacity, tileSize]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none block w-full h-full ${className}`}
    />
  );
};
