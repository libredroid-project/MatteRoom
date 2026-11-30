import React, { useEffect, useRef } from 'react';

export interface MicroSlatsProps {
  className?: string;
  tone?: 'dark' | 'light';
  opacity?: number;
  slatPitch?: number;
  slatGap?: number;
  waveSpeed?: number;
  interactive?: boolean;
}

/**
 * React Bits MicroSlats background (https://reactbits.dev/backgrounds/micro-slats):
 * Renders fine vertical architectural micro-slats/louvers that catch a flowing ambient
 * specular light wave and respond softly to cursor proximity. Automatically pauses via
 * IntersectionObserver when offscreen and caps frame rate for zero UI lag.
 */
export const MicroSlats: React.FC<MicroSlatsProps> = ({
  className = '',
  tone = 'dark',
  opacity = 0.55,
  slatPitch = 11,
  slatGap = 2,
  waveSpeed = 0.85,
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
    let isVisible = true;
    let lastDrawTime = 0;
    const MIN_FRAME_MS = 33; // ~30fps cap for crisp motion without CPU burn

    const pointer = { x: -9999, y: -9999, active: false };
    const startTime = performance.now();

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const onPointerMove = (e: PointerEvent) => {
      if (!interactive) return;
      const rect = canvas.getBoundingClientRect();
      const rx = e.clientX - rect.left;
      const ry = e.clientY - rect.top;
      if (rx >= -120 && rx <= rect.width + 120 && ry >= -120 && ry <= rect.height + 120) {
        pointer.x = rx;
        pointer.y = ry;
        pointer.active = true;
      } else {
        pointer.active = false;
      }
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    if (interactive) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerleave', onPointerLeave, { passive: true });
    }

    const draw = (now: number) => {
      if (!isVisible && !reducedMotion) {
        rafId = 0;
        return;
      }
      if (!reducedMotion && now - lastDrawTime < MIN_FRAME_MS) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }
      lastDrawTime = now;

      const t = reducedMotion ? 1.4 : ((now - startTime) / 1000) * waveSpeed;
      ctx.clearRect(0, 0, width, height);

      const slatW = Math.max(2, slatPitch - slatGap);
      const count = Math.ceil(width / slatPitch) + 1;
      const isLight = tone === 'light';

      for (let i = 0; i < count; i++) {
        const x = i * slatPitch;
        const nx = width > 0 ? x / width : 0;

        // Multi-harmonic architectural wave simulating louver tilt + light sheen
        const waveA = Math.sin(nx * 5.2 - t * 1.15);
        const waveB = Math.cos(nx * 10.5 + t * 0.72) * 0.42;
        const waveC = Math.sin(nx * 2.4 + t * 0.45) * 0.35;
        let energy = (waveA + waveB + waveC + 1.77) / 3.54;

        // Interactive cursor proximity shimmer
        let cursorBoost = 0;
        if (pointer.active) {
          const dx = Math.abs(x + slatW * 0.5 - pointer.x);
          if (dx < 190) {
            const norm = 1 - dx / 190;
            cursorBoost = norm * norm * 0.55;
          }
        }

        energy = Math.max(0, Math.min(1, energy + cursorBoost));

        // Vertical gradient per slat so specular light peaks across the middle band
        const peakY =
          height * (0.48 + 0.16 * Math.sin(nx * 4.0 + t * 0.85)) +
          (pointer.active && cursorBoost > 0.05 ? (pointer.y - height * 0.5) * cursorBoost * 0.45 : 0);

        const grad = ctx.createLinearGradient(0, 0, 0, height);
        const peakStop = Math.max(0.15, Math.min(0.85, peakY / Math.max(1, height)));

        if (isLight) {
          const baseAlpha = 0.06 + energy * 0.12;
          const peakAlpha = 0.16 + energy * 0.28;
          grad.addColorStop(0, `rgba(17, 18, 20, ${(baseAlpha * 0.45).toFixed(3)})`);
          grad.addColorStop(peakStop, `rgba(37, 99, 235, ${(peakAlpha * 0.55).toFixed(3)})`);
          grad.addColorStop(1, `rgba(17, 18, 20, ${(baseAlpha * 0.55).toFixed(3)})`);
        } else {
          const edgeAlpha = 0.05 + energy * 0.12;
          const peakAlpha = 0.16 + energy * 0.48;
          grad.addColorStop(0, `rgba(255, 255, 255, ${(edgeAlpha * 0.5).toFixed(3)})`);
          grad.addColorStop(peakStop, `rgba(255, 255, 255, ${peakAlpha.toFixed(3)})`);
          grad.addColorStop(1, `rgba(255, 255, 255, ${(edgeAlpha * 0.45).toFixed(3)})`);
        }

        // Subtle slat width modulation simulating 3D louver rotation
        const tiltScale = 0.62 + 0.38 * energy;
        const drawW = Math.max(1.5, slatW * tiltScale);
        const offsetX = (slatW - drawW) * 0.5;

        ctx.fillStyle = grad;
        ctx.fillRect(x + offsetX, 0, drawW, height);

        // Razor-thin specular highlight rim on the leading edge of each illuminated slat
        if (energy > 0.52) {
          const rimAlpha = (energy - 0.52) * (isLight ? 0.35 : 0.75);
          ctx.fillStyle = isLight
            ? `rgba(37, 99, 235, ${rimAlpha.toFixed(3)})`
            : `rgba(255, 255, 255, ${rimAlpha.toFixed(3)})`;
          ctx.fillRect(x + offsetX, 0, 1, height);
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const visible = entries.some((entry) => entry.isIntersecting);
              isVisible = visible;
              if (visible && !reducedMotion && rafId === 0) {
                rafId = window.requestAnimationFrame(draw);
              }
            },
            { threshold: 0.01 }
          )
        : null;
    if (io) io.observe(canvas);

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      io?.disconnect();
      if (interactive) {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerleave', onPointerLeave);
      }
    };
  }, [interactive, slatGap, slatPitch, tone, waveSpeed]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ opacity }}
      className={`pointer-events-none block w-full h-full ${className}`}
    />
  );
};
