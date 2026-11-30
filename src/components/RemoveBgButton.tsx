import React, { useEffect, useRef, useState } from 'react';
import { Check, Eraser } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { StarBorder } from './reactbits';

interface RemoveBgButtonProps {
  isDarkMode: boolean;
  isRemoved: boolean;
  hasPhoto: boolean;
  onRemoveBackground: () => void;
  onRestoreBackground: () => void;
  onTriggerUpload: () => void;
}

const ERASE_DURATION_MS = 580;

/**
 * Illustrated two-tone rubber eraser graphic that scrubs across the Remove Background button.
 */
const RubberEraserGraphic: React.FC = () => (
  <svg
    viewBox="0 0 36 28"
    fill="none"
    aria-hidden="true"
    className="w-8 h-7 drop-shadow-[0_4px_8px_rgba(0,0,0,0.38)]"
  >
    {/* Pink rubber tip (working end) */}
    <path
      d="M5.5 14.5L13.5 5.2C14.8 3.7 17.1 3.5 18.6 4.8L23.5 9L14.3 19.8L9.4 15.6C7.9 14.3 6.5 15.6 5.5 14.5Z"
      fill="#FB7185"
    />
    {/* Crisp paper sleeve / white-blue grip end */}
    <path
      d="M14.3 19.8L23.5 9L30.2 14.8C31.7 16.1 31.9 18.4 30.6 19.9L24.5 27C23.2 28.5 20.9 28.7 19.4 27.4L14.3 19.8Z"
      fill="#F8FAFC"
    />
    {/* Sleeve accent band */}
    <path d="M16.2 17.6L25.4 6.8L27.6 8.7L18.4 19.5L16.2 17.6Z" fill="#38BDF8" />
    {/* Soft rubber highlight */}
    <path
      d="M8.8 13.8L15.1 6.4"
      stroke="#FFE4E6"
      strokeWidth="1.6"
      strokeLinecap="round"
      opacity="0.85"
    />
    {/* Bottom bevel shadow */}
    <path
      d="M4.2 17.8L10.6 23.3C11.9 24.4 13.9 24.3 15 23L16.8 20.9L9.8 14.8L4.2 17.8Z"
      fill="#E11D48"
    />
  </svg>
);

const ERASER_CRUMBS = [
  { id: 1, x: 18, y: 8, delay: 0.08, dy: 7 },
  { id: 2, x: 34, y: 24, delay: 0.16, dy: -6 },
  { id: 3, x: 52, y: 12, delay: 0.25, dy: 8 },
  { id: 4, x: 68, y: 26, delay: 0.34, dy: -7 },
  { id: 5, x: 84, y: 14, delay: 0.43, dy: 6 },
];

/**
 * React Bits StarBorder Remove Background button with an async rubber-eraser wipe morph:
 * Clicking immediately starts a smooth 60fps rubber-eraser sweep that physically rubs away
 * the "Remove Background" surface to reveal the emerald "Background Removed" state underneath,
 * while triggering the background matting work asynchronously so the UI never freezes.
 */
export const RemoveBgButton: React.FC<RemoveBgButtonProps> = ({
  isDarkMode,
  isRemoved,
  hasPhoto,
  onRemoveBackground,
  onRestoreBackground,
  onTriggerUpload,
}) => {
  const [isErasing, setIsErasing] = useState(false);
  const finishTimerRef = useRef<number | null>(null);
  const workTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (finishTimerRef.current) window.clearTimeout(finishTimerRef.current);
      if (workTimerRef.current) window.clearTimeout(workTimerRef.current);
    };
  }, []);

  // Cancel any in-flight animation if external reset/undo restores background
  useEffect(() => {
    if (!hasPhoto && isErasing) {
      setIsErasing(false);
    }
  }, [hasPhoto, isErasing]);

  const handleClick = () => {
    if (!hasPhoto) {
      onTriggerUpload();
      return;
    }
    if (isErasing) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion || isRemoved) {
      onRemoveBackground();
      return;
    }

    // Start the GPU-composited rubber-eraser animation immediately on frame 0
    setIsErasing(true);

    if (workTimerRef.current) window.clearTimeout(workTimerRef.current);
    if (finishTimerRef.current) window.clearTimeout(finishTimerRef.current);

    // Let the rubber-eraser wipe play uninterrupted at 60fps, then commit removeBg just before settle
    workTimerRef.current = window.setTimeout(() => {
      workTimerRef.current = null;
      onRemoveBackground();
    }, ERASE_DURATION_MS - 60);

    finishTimerRef.current = window.setTimeout(() => {
      finishTimerRef.current = null;
      setIsErasing(false);
    }, ERASE_DURATION_MS);
  };

  // Phase 1: Idle "Remove Background" button wrapped in React Bits StarBorder
  if (!isRemoved && !isErasing) {
    return (
      <StarBorder
        enabled
        variant="blue"
        speed="4.2s"
        type="button"
        onClick={handleClick}
        wrapperClassName="w-full shadow-[0_6px_22px_-6px_rgba(37,99,235,0.45)]"
        innerClassName="py-3.5 px-5 text-sm font-semibold"
      >
        <Eraser className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{hasPhoto ? 'Remove Background' : 'Upload Photo to Remove BG'}</span>
      </StarBorder>
    );
  }

  // Phase 2: Active Rubber-Eraser Wipe Animation morphing into "Background Removed"
  if (isErasing) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="relative w-full h-[48px] rounded-xl overflow-hidden select-none border border-[#BFDBFE] dark:border-sky-400/35 bg-[#EFF6FF] dark:bg-sky-500/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
      >
        {/* Revealed Underlayer: "Background Removed" */}
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm font-semibold text-[#1D4ED8] dark:text-sky-300">
          <motion.span
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: 0.28, type: 'spring', stiffness: 460, damping: 22 }}
            className="inline-flex"
          >
            <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          </motion.span>
          <span>Background Removed</span>
        </div>

        {/* Erased Top Layer: Blue "Remove Background" being physically wiped away left-to-right */}
        <motion.div
          initial={{ clipPath: 'inset(0% 0% 0% 0%)' }}
          animate={{ clipPath: 'inset(0% 0% 0% 100%)' }}
          transition={{ duration: ERASE_DURATION_MS / 1000, ease: [0.32, 0.05, 0.22, 1] }}
          className="absolute inset-0 flex items-center justify-center gap-2 text-sm font-semibold text-white bg-gradient-to-b from-[#3B82F6] to-[#1D4ED8] shadow-[inset_0_1px_0_rgba(255,255,255,0.34)]"
        >
          <Eraser className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Remove Background</span>
        </motion.div>

        {/* Soft Eraser Dust / Rubber Shaving Flecks */}
        {ERASER_CRUMBS.map((crumb) => (
          <motion.span
            key={crumb.id}
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.3, y: 0 }}
            animate={{
              opacity: [0, 0.9, 0],
              scale: [0.4, 1.15, 0.2],
              y: [0, crumb.dy],
            }}
            transition={{ duration: 0.34, delay: crumb.delay, ease: 'easeOut' }}
            style={{ left: `${crumb.x}%`, top: `${crumb.y}px` }}
            className={`pointer-events-none absolute w-1.5 h-1.5 rounded-full ${
              isDarkMode ? 'bg-rose-300/90' : 'bg-rose-400/90'
            }`}
          />
        ))}

        {/* Scrubbing Rubber Eraser Graphic sweeping across the exact wipe edge */}
        <motion.div
          aria-hidden="true"
          initial={{ left: '-8%', y: 0, rotate: -14 }}
          animate={{
            left: '104%',
            y: [0, -5, 4, -5, 4, -3, 1],
            rotate: [-14, -6, -18, -6, -16, -8, -12],
          }}
          transition={{ duration: ERASE_DURATION_MS / 1000, ease: [0.32, 0.05, 0.22, 1] }}
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-20"
        >
          <RubberEraserGraphic />
        </motion.div>
      </div>
    );
  }

  // Phase 3: Settled "Background Removed" + "Restore" pair
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key="remove-bg-settled"
        initial={{ opacity: 0.85, scale: 0.99 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        className="flex items-center gap-2 min-w-0"
      >
        <motion.button
          whileTap={{ scale: 0.985 }}
          type="button"
          onClick={handleClick}
          className="flex-1 min-w-0 py-3 px-3.5 rounded-xl bg-[#EFF6FF] dark:bg-sky-500/15 border border-[#BFDBFE] dark:border-sky-400/35 text-[#1D4ED8] dark:text-sky-300 dark:hover:bg-sky-500/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(125,211,252,0.18)] text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="truncate">Background Removed</span>
        </motion.button>
        <motion.button
          initial={{ opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          whileTap={{ scale: 0.97 }}
          type="button"
          onClick={onRestoreBackground}
          className="py-3 px-3.5 rounded-xl bg-[#F1F2F4] dark:bg-white/[0.06] hover:bg-[#E5E7EB] dark:hover:bg-white/12 border border-transparent dark:border-white/10 text-xs font-medium text-[#3A3F47] dark:text-zinc-300 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Restore
        </motion.button>
      </motion.div>
    </AnimatePresence>
  );
};
