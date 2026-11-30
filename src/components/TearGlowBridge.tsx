import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { AdvancedSidebarPhase } from './StudioControls';

interface TearGlowBridgeProps {
  phase: AdvancedSidebarPhase;
  isDarkMode: boolean;
}

const STRAND_YS = [108, 208, 320, 432, 532];
const SNAP_SPARKS = [
  { y: 126, dx: -11, dy: -10, delay: 0.53 },
  { y: 224, dx: 12, dy: -6, delay: 0.54 },
  { y: 296, dx: -13, dy: 4, delay: 0.52 },
  { y: 344, dx: 13, dy: -5, delay: 0.53 },
  { y: 426, dx: -10, dy: 9, delay: 0.55 },
  { y: 512, dx: 11, dy: 8, delay: 0.54 },
];

/**
 * Stretched white liquid-light tear bridge between the Photo Editor and Sidebar.
 * 0.00s -> 0.54s: Stretches taut across the widening seam with moving white glow filaments.
 * 0.54s -> 0.68s: Snaps cleanly in the middle with a crisp white break flash & sparks.
 * 0.56s -> 1.04s: Recoils into both edges, morphing into the Photo Editor & Sidebar white outlines.
 */
export const TearGlowBridge: React.FC<TearGlowBridgeProps> = ({ phase, isDarkMode }) => {
  const isTearing = phase === 'popping';
  const isRejoining = phase === 'closing';

  return (
    <AnimatePresence>
      {isTearing && (
        <motion.div
          key="tear-glow-bridge-desktop"
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.25 } }}
          className="hidden lg:block pointer-events-none absolute left-[calc(100%-376px-16px)] top-0 w-[72px] h-[640px] z-40 overflow-visible"
        >
          <svg
            viewBox="0 0 72 640"
            preserveAspectRatio="none"
            className="w-full h-full overflow-visible"
            style={{
              filter: isDarkMode
                ? 'drop-shadow(0 0 12px rgba(255,255,255,0.85))'
                : 'drop-shadow(0 0 6px rgba(15,23,42,0.22)) drop-shadow(0 0 12px rgba(255,255,255,1))',
            }}
          >
            <defs>
              <linearGradient id="tear-white-h" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
                <stop offset="50%" stopColor="#FFFFFF" stopOpacity="1" />
                <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.98" />
              </linearGradient>

              <linearGradient id="tear-white-v" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
                <stop offset="14%" stopColor="#FFFFFF" stopOpacity="0.95" />
                <stop offset="50%" stopColor="#FFFFFF" stopOpacity="1" />
                <stop offset="86%" stopColor="#FFFFFF" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
              </linearGradient>

              <radialGradient id="tear-core-orb" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
                <stop offset="55%" stopColor="#FFFFFF" stopOpacity="0.65" />
                <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
              </radialGradient>

              <filter id="tear-bloom" x="-80%" y="-20%" width="260%" height="140%">
                <feGaussianBlur stdDeviation="5.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* 1. Stretched white liquid-light membrane that pinches thin under tension and snaps at t=0.54 */}
            <motion.path
              fill="url(#tear-white-h)"
              filter="url(#tear-bloom)"
              initial={{
                d: 'M 15 48 C 16 200, 16 440, 15 592 L 18 592 C 17 440, 17 200, 18 48 Z',
                opacity: 0,
              }}
              animate={{
                d: [
                  'M 15 48 C 16 200, 16 440, 15 592 L 18 592 C 17 440, 17 200, 18 48 Z',
                  'M 15 36 C 24 210, 24 430, 15 604 L 38 598 C 28 430, 28 210, 38 42 Z',
                  'M 15 30 C 31 250, 31 390, 15 610 L 50 596 C 33 390, 33 250, 50 36 Z',
                  'M 15 26 C 32 308, 32 332, 15 614 L 54 596 C 34 332, 34 308, 54 32 Z',
                ],
                opacity: [0, 0.72, 0.88, 0],
              }}
              transition={{
                duration: 0.58,
                times: [0, 0.35, 0.88, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />

            {/* 2. Five glowing moving white energy strands stretching across the gap until snap */}
            {STRAND_YS.map((y, i) => {
              const offsetY = (i - 2) * 4;
              const startD = `M 15 ${y} Q 17 ${y} 19 ${y}`;
              const midD = `M 15 ${y} Q 28 ${y + offsetY} 38 ${y - 4}`;
              const tautD = `M 15 ${y} Q 34 ${y - offsetY * 0.6} 53 ${y - 10}`;

              return (
                <motion.path
                  key={y}
                  fill="none"
                  stroke="url(#tear-white-h)"
                  strokeLinecap="round"
                  filter="url(#tear-bloom)"
                  initial={{
                    d: startD,
                    strokeWidth: 4.5,
                    opacity: 0,
                    strokeDasharray: '18 6',
                    strokeDashoffset: 24,
                  }}
                  animate={{
                    d: [startD, midD, tautD, tautD],
                    strokeWidth: [4.5, 3.2, 1.4, 0.2],
                    opacity: [0, 0.95, 1, 0],
                    strokeDashoffset: [24, 6, -18, -32],
                  }}
                  transition={{
                    duration: 0.57,
                    times: [0, 0.38, 0.9, 1],
                    delay: i * 0.014,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                />
              );
            })}

            {/* 3. Traveling white moving glow orb gliding vertically along the stretching seam */}
            <motion.ellipse
              cx={32}
              rx={16}
              ry={78}
              fill="url(#tear-core-orb)"
              initial={{ cy: 520, opacity: 0, scaleX: 0.4 }}
              animate={{
                cy: [520, 320, 130],
                opacity: [0, 0.95, 0],
                scaleX: [0.4, 1.15, 0.3],
              }}
              transition={{
                duration: 0.6,
                ease: [0.22, 1, 0.36, 1],
              }}
            />

            {/* 4. Crisp white snap/break flash right at the midpoint (t=0.52s -> 0.72s) */}
            <motion.line
              x1={34}
              x2={34}
              y1={80}
              y2={560}
              stroke="url(#tear-white-v)"
              strokeLinecap="round"
              filter="url(#tear-bloom)"
              initial={{ opacity: 0, strokeWidth: 1, scaleY: 0.25 }}
              animate={{
                opacity: [0, 1, 0.85, 0],
                strokeWidth: [1, 7, 2.5, 0],
                scaleY: [0.25, 1.04, 1, 0.85],
              }}
              style={{ transformOrigin: '34px 320px' }}
              transition={{
                duration: 0.26,
                delay: 0.5,
                times: [0, 0.28, 0.65, 1],
                ease: 'easeOut',
              }}
            />

            {/* 5. Micro white break sparks shooting into both edges on snap */}
            {SNAP_SPARKS.map((spark, idx) => (
              <motion.circle
                key={idx}
                cx={34}
                cy={spark.y}
                r={2.6}
                fill="#FFFFFF"
                filter="url(#tear-bloom)"
                initial={{ opacity: 0, x: 0, y: 0, scale: 0.4 }}
                animate={{
                  opacity: [0, 1, 0],
                  x: [0, spark.dx * 1.4, spark.dx * 1.9],
                  y: [0, spark.dy, spark.dy * 1.3],
                  scale: [0.4, 1.25, 0.1],
                }}
                transition={{
                  duration: 0.36,
                  delay: spark.delay,
                  ease: [0.22, 1, 0.36, 1],
                }}
              />
            ))}

            {/* 6A. LEFT RECOIL — snapped white energy whips left & morphs into Photo Editor's right border */}
            <motion.path
              fill="none"
              stroke="url(#tear-white-v)"
              strokeLinecap="round"
              filter="url(#tear-bloom)"
              initial={{
                d: 'M 33 170 Q 22 320 33 470',
                opacity: 0,
                strokeWidth: 4.5,
              }}
              animate={{
                d: [
                  'M 33 170 Q 22 320 33 470',
                  'M 16 54 Q 15 320 16 586',
                  'M 16 14 Q 16 320 16 626',
                ],
                opacity: [0, 1, 0],
                strokeWidth: [4.5, 3.2, 1.2],
              }}
              transition={{
                duration: 0.48,
                delay: 0.53,
                times: [0, 0.45, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />

            {/* 6B. RIGHT RECOIL — snapped white energy whips right & morphs into Sidebar's left border */}
            <motion.path
              fill="none"
              stroke="url(#tear-white-v)"
              strokeLinecap="round"
              filter="url(#tear-bloom)"
              initial={{
                d: 'M 35 166 Q 46 312 35 466',
                opacity: 0,
                strokeWidth: 4.5,
              }}
              animate={{
                d: [
                  'M 35 166 Q 46 312 35 466',
                  'M 54 44 Q 56 308 54 576',
                  'M 58 6 Q 58 308 58 614',
                ],
                opacity: [0, 1, 0],
                strokeWidth: [4.5, 3.4, 1.2],
              }}
              transition={{
                duration: 0.48,
                delay: 0.53,
                times: [0, 0.45, 1],
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          </svg>
        </motion.div>
      )}

      {/* Subtle white magnetic seam fuse glow when sidebar docks back onto the editor */}
      {isRejoining && (
        <motion.div
          key="rejoin-white-seam"
          aria-hidden="true"
          initial={{ opacity: 0, scaleY: 0.3 }}
          animate={{ opacity: [0, 0.8, 0], scaleY: [0.3, 1, 0.7] }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.68, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
          className="hidden lg:block pointer-events-none absolute left-[calc(100%-376px-2px)] top-6 bottom-6 w-[5px] rounded-full bg-gradient-to-b from-transparent via-white to-transparent blur-[2px] z-40"
        />
      )}
    </AnimatePresence>
  );
};
