import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { StarBorder } from './reactbits';

export interface DownloadPngButtonProps {
  isDarkMode: boolean;
  hasPhoto: boolean;
  isExporting: boolean;
  onDownload: () => Promise<boolean> | void;
}

/**
 * Animated two-part Download icon (gliding arrow + tray) with hover dip,
 * continuous async export drop loop, and crisp completion checkmark draw.
 */
const AnimatedDownloadIcon: React.FC<{
  phase: 'idle' | 'exporting' | 'done';
  isHovered: boolean;
}> = ({ phase, isHovered }) => {
  if (phase === 'done') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="w-4 h-4 shrink-0"
      >
        <motion.path
          d="M5 13l4 4L19 7"
          initial={{ pathLength: 0, opacity: 0.4 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="w-4 h-4 shrink-0 overflow-visible"
    >
      {/* Animated vertical arrow */}
      <motion.g
        animate={
          phase === 'exporting'
            ? {
                y: [-3, 3.2, 3.2, -3],
                opacity: [0.25, 1, 0, 0.25],
              }
            : isHovered
              ? { y: [0, 2.6, 0], opacity: 1 }
              : { y: 0, opacity: 1 }
        }
        transition={
          phase === 'exporting'
            ? {
                duration: 0.68,
                repeat: Infinity,
                ease: [0.42, 0, 0.2, 1],
              }
            : {
                duration: 0.38,
                ease: [0.22, 1, 0.36, 1],
              }
        }
      >
        <path d="M12 3v11" />
        <path d="M7.5 10.5L12 15l4.5-4.5" />
      </motion.g>

      {/* Bottom download tray */}
      <motion.path
        d="M4 17.5v1.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1.5"
        animate={
          phase === 'exporting'
            ? { scaleX: [1, 1.08, 1] }
            : isHovered
              ? { scaleX: 1.04 }
              : { scaleX: 1 }
        }
        transition={{
          duration: phase === 'exporting' ? 0.68 : 0.2,
          repeat: phase === 'exporting' ? Infinity : 0,
        }}
        style={{ transformOrigin: '12px 19px' }}
      />
    </svg>
  );
};

/**
 * Async "Download PNG" button with animated icon feedback and non-blocking export trigger.
 */
export const DownloadPngButton: React.FC<DownloadPngButtonProps> = ({
  isDarkMode,
  hasPhoto,
  isExporting,
  onDownload,
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [justDone, setJustDone] = useState(false);
  const doneTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (doneTimerRef.current) window.clearTimeout(doneTimerRef.current);
    };
  }, []);

  const handleClick = async () => {
    if (!hasPhoto || isExporting) return;
    if (doneTimerRef.current) {
      window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
    setJustDone(false);

    const ok = await Promise.resolve(onDownload());
    if (ok !== false) {
      setJustDone(true);
      doneTimerRef.current = window.setTimeout(() => {
        doneTimerRef.current = null;
        setJustDone(false);
      }, 950);
    }
  };

  const phase: 'idle' | 'exporting' | 'done' = isExporting
    ? 'exporting'
    : justDone
      ? 'done'
      : 'idle';

  return (
    <StarBorder
      enabled={isDarkMode && hasPhoto}
      variant="blue"
      type="button"
      disabled={isExporting || !hasPhoto}
      title={hasPhoto ? 'Download PNG' : 'Upload a photo first'}
      onClick={() => void handleClick()}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      speed="5.2s"
      wrapperClassName="flex-1 min-w-0"
      innerClassName="py-3 px-3.5 text-sm font-semibold min-w-0 relative overflow-hidden"
      className="relative overflow-hidden flex-1 min-w-0 py-3 px-3.5 rounded-xl bg-gradient-to-b from-[#3B82F6] to-[#2563EB] hover:from-[#4F90FA] hover:to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_4px_14px_-4px_rgba(37,99,235,0.45)] text-[#FFFFFF] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold flex items-center justify-center gap-2 transition-all duration-150 whitespace-nowrap cursor-pointer"
    >
      {isExporting && (
        <motion.span
          aria-hidden="true"
          initial={{ x: '-100%' }}
          animate={{ x: '200%' }}
          transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
          className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/25 to-transparent"
        />
      )}
      <AnimatedDownloadIcon phase={phase} isHovered={isHovered} />
      <span className="truncate">Download PNG</span>
    </StarBorder>
  );
};
