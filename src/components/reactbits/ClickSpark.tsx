import React, { useEffect, useRef } from 'react';

export interface ClickSparkProps {
  enabled: boolean;
  sparkColor?: string;
  sparkSize?: number;
  sparkRadius?: number;
  sparkCount?: number;
  duration?: number;
  children: React.ReactNode;
}

interface Spark {
  x: number;
  y: number;
  angle: number;
  startTime: number;
}

const ACTIONABLE_SELECTOR = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '[role="slider"]',
  'summary',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="range"]',
  'input[type="color"]',
  'label',
  '[data-spark-trigger]',
].join(', ');

function isActionableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  const interactive = target.closest(ACTIONABLE_SELECTOR);
  if (!interactive) return false;

  // Never spark on disabled controls
  if (
    interactive.matches(':disabled') ||
    interactive.getAttribute('aria-disabled') === 'true'
  ) {
    return false;
  }

  // Only treat <label> as actionable when it toggles a checkbox/radio/switch
  if (interactive.tagName === 'LABEL') {
    const nestedToggle = interactive.querySelector(
      'input[type="checkbox"]:not(:disabled), input[type="radio"]:not(:disabled)'
    );
    if (nestedToggle) return true;
    const forId = interactive.getAttribute('for');
    if (forId) {
      const control = document.getElementById(forId);
      if (
        control instanceof HTMLInputElement &&
        !control.disabled &&
        (control.type === 'checkbox' || control.type === 'radio')
      ) {
        return true;
      }
    }
    return false;
  }

  return true;
}

/**
 * React Bits ClickSpark micro-interaction wrapper:
 * Fires radial sparks ONLY when clicking an actionable UI element (buttons, links,
 * toggles, options, sliders) and runs its animation loop strictly on demand.
 */
export const ClickSpark: React.FC<ClickSparkProps> = ({
  enabled,
  sparkColor = '#FFFFFF',
  sparkSize = 9,
  sparkRadius = 18,
  sparkCount = 8,
  duration = 360,
  children,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sparksRef = useRef<Spark[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) return;

    let rafId = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (now: number) => {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      sparksRef.current = sparksRef.current.filter((spark) => {
        const elapsed = now - spark.startTime;
        if (elapsed >= duration) return false;

        const progress = elapsed / duration;
        const eased = 1 - Math.pow(1 - progress, 3);
        const dist = eased * sparkRadius;
        const lineLen = sparkSize * (1 - eased);

        const x1 = spark.x + dist * Math.cos(spark.angle);
        const y1 = spark.y + dist * Math.sin(spark.angle);
        const x2 = spark.x + (dist + lineLen) * Math.cos(spark.angle);
        const y2 = spark.y + (dist + lineLen) * Math.sin(spark.angle);

        ctx.strokeStyle = sparkColor;
        ctx.globalAlpha = Math.max(0, 1 - progress);
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        return true;
      });
      ctx.globalAlpha = 1;

      if (sparksRef.current.length > 0) {
        rafId = window.requestAnimationFrame(draw);
      } else {
        rafId = 0;
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!isActionableElement(e.target)) return;

      const now = performance.now();
      for (let i = 0; i < sparkCount; i++) {
        sparksRef.current.push({
          x: e.clientX,
          y: e.clientY,
          angle: (2 * Math.PI * i) / sparkCount,
          startTime: now,
        });
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointerdown', onPointerDown);
      sparksRef.current = [];
    };
  }, [duration, enabled, sparkColor, sparkCount, sparkRadius, sparkSize]);

  return (
    <>
      {enabled && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="fixed inset-0 z-[70] pointer-events-none w-screen h-screen"
        />
      )}
      {children}
    </>
  );
};
