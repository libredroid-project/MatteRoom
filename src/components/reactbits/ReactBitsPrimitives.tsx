import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';

/* -------------------------------------------------------------------------- */
/* 1. BlurText — React Bits smooth word-by-word blur-to-crisp reveal          */
/* -------------------------------------------------------------------------- */
export interface BlurTextProps {
  text: string;
  enabled?: boolean;
  delay?: number;
  className?: string;
}

export const BlurText: React.FC<BlurTextProps> = ({
  text,
  enabled = true,
  delay = 45,
  className = '',
}) => {
  if (!enabled) {
    return <span className={className}>{text}</span>;
  }

  const words = text.split(' ');
  return (
    <span className={`inline-flex flex-wrap gap-x-[0.26em] ${className}`}>
      {words.map((word, idx) => (
        <motion.span
          key={`${word}-${idx}`}
          initial={{ opacity: 0, filter: 'blur(8px)', y: 10 }}
          animate={{ opacity: 1, filter: 'blur(0px)', y: 0 }}
          transition={{
            duration: 0.42,
            delay: (idx * delay) / 1000,
            ease: [0.16, 1, 0.3, 1],
          }}
          className="inline-block will-change-transform"
        >
          {word}
        </motion.span>
      ))}
    </span>
  );
};

/* -------------------------------------------------------------------------- */
/* 2. ShinyText — React Bits monochrome silver/white specular text shimmer    */
/* -------------------------------------------------------------------------- */
export interface ShinyTextProps {
  text: string;
  enabled?: boolean;
  speed?: number;
  className?: string;
}

export const ShinyText: React.FC<ShinyTextProps> = ({
  text,
  enabled = true,
  speed = 4.2,
  className = '',
}) => {
  if (!enabled) {
    return <span className={className}>{text}</span>;
  }

  return (
    <span
      className={`rb-shiny-text inline-block bg-clip-text text-transparent ${className}`}
      style={{ animationDuration: `${speed}s` }}
    >
      {text}
    </span>
  );
};

/* -------------------------------------------------------------------------- */
/* 3. Magnet — React Bits gentle magnetic cursor attraction for CTAs          */
/* -------------------------------------------------------------------------- */
export interface MagnetProps {
  children: React.ReactNode;
  enabled?: boolean;
  padding?: number;
  magnetStrength?: number;
  className?: string;
}

export const Magnet: React.FC<MagnetProps> = ({
  children,
  enabled = true,
  padding = 42,
  magnetStrength = 5,
  className = '',
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setOffset({ x: 0, y: 0 });
      setActive(false);
      return;
    }
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) return;

    const onMove = (e: MouseEvent) => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const dx = Math.abs(cx - e.clientX);
      const dy = Math.abs(cy - e.clientY);

      if (dx < rect.width * 0.5 + padding && dy < rect.height * 0.5 + padding) {
        setActive(true);
        setOffset({
          x: (e.clientX - cx) / magnetStrength,
          y: (e.clientY - cy) / magnetStrength,
        });
      } else {
        setActive(false);
        setOffset({ x: 0, y: 0 });
      }
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, [enabled, magnetStrength, padding]);

  if (!enabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <div ref={ref} className={`inline-block ${className}`}>
      <div
        style={{
          transform: `translate3d(${offset.x.toFixed(2)}px, ${offset.y.toFixed(2)}px, 0)`,
          transition: active
            ? 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)'
            : 'transform 420ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {children}
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* 4. GlareHover — React Bits diagonal glass sheen sweep on hover             */
/* -------------------------------------------------------------------------- */
export interface GlareHoverProps {
  children: React.ReactNode;
  enabled?: boolean;
  className?: string;
}

export const GlareHover: React.FC<GlareHoverProps> = ({
  children,
  enabled = true,
  className = '',
}) => {
  return (
    <div className={`relative overflow-hidden ${enabled ? 'rb-glare-host' : ''} ${className}`}>
      {children}
      {enabled && <span aria-hidden="true" className="rb-glare-sweep pointer-events-none" />}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* 5. AnimatedContent — React Bits spring entrance wrapper                    */
/* -------------------------------------------------------------------------- */
export interface AnimatedContentProps {
  children: React.ReactNode;
  enabled?: boolean;
  distance?: number;
  delay?: number;
  className?: string;
}

export const AnimatedContent: React.FC<AnimatedContentProps> = ({
  children,
  enabled = true,
  distance = 18,
  delay = 0,
  className = '',
}) => {
  if (!enabled) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: distance }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{
        duration: 0.45,
        delay,
        ease: [0.16, 1, 0.3, 1],
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
};

/* -------------------------------------------------------------------------- */
/* 6. DecryptedText — React Bits monochrome character settle readout          */
/* -------------------------------------------------------------------------- */
export interface DecryptedTextProps {
  text: string;
  enabled?: boolean;
  className?: string;
}

const DECRYPT_CHARS = '0123456789×·ABCDEF';

export const DecryptedText: React.FC<DecryptedTextProps> = ({
  text,
  enabled = true,
  className = '',
}) => {
  const [display, setDisplay] = useState(text);

  useEffect(() => {
    if (!enabled) {
      setDisplay(text);
      return;
    }
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) {
      setDisplay(text);
      return;
    }

    let step = 0;
    const totalSteps = Math.min(10, Math.max(4, text.length));
    const timer = window.setInterval(() => {
      step += 1;
      if (step >= totalSteps) {
        setDisplay(text);
        window.clearInterval(timer);
        return;
      }
      const revealCount = Math.floor((step / totalSteps) * text.length);
      let out = '';
      for (let i = 0; i < text.length; i++) {
        if (i < revealCount || text[i] === ' ') {
          out += text[i];
        } else {
          out += DECRYPT_CHARS[(i * 7 + step * 3) % DECRYPT_CHARS.length];
        }
      }
      setDisplay(out);
    }, 26);

    return () => window.clearInterval(timer);
  }, [enabled, text]);

  return <span className={className}>{display}</span>;
};
