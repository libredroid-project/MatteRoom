import React from 'react';
import { motion } from 'motion/react';

interface DayNightToggleProps {
  isDarkMode: boolean;
  onToggle: () => void;
}

const SPRING_CYCLE = {
  type: 'spring' as const,
  stiffness: 260,
  damping: 24,
  mass: 0.9,
};

/**
 * Illustrated Day / Night Cycle Toggle Switch:
 * Animates a real sky transition — golden sun setting along an orbital arc as clouds
 * drift away, deep midnight twilight rolling in, stars twinkling awake, and a cratered
 * silver moon rising into the night sky (and reversing smoothly back to daylight).
 */
export const DayNightToggle: React.FC<DayNightToggleProps> = ({ isDarkMode, onToggle }) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDarkMode}
      aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDarkMode ? 'Switch to day (light mode)' : 'Switch to night (dark mode)'}
      onClick={onToggle}
      className="group relative inline-flex items-center w-[68px] h-[34px] rounded-full p-0 overflow-hidden cursor-pointer shrink-0 border border-[#CBD5E1] dark:border-white/20 shadow-[inset_0_2px_6px_rgba(15,23,42,0.18),0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_2px_8px_rgba(0,0,0,0.75),0_0_0_1px_rgba(255,255,255,0.08)] active:scale-[0.96] transition-[border-color,box-shadow,transform] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F7F7F5] dark:focus-visible:ring-sky-400 dark:focus-visible:ring-offset-[#050507]"
    >
      {/* Daytime Sky Layer */}
      <motion.span
        aria-hidden="true"
        animate={{ opacity: isDarkMode ? 0 : 1 }}
        transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
        className="absolute inset-0 bg-gradient-to-b from-[#2596F3] via-[#60C3FA] to-[#BAE6FD]"
      />

      {/* Sunset / Twilight Glow Band (flashes softly mid-cycle) */}
      <motion.span
        aria-hidden="true"
        animate={{
          opacity: isDarkMode ? [0, 0.45, 0] : [0, 0.4, 0],
        }}
        transition={{ duration: 0.55, ease: 'easeInOut' }}
        className="absolute inset-0 bg-gradient-to-t from-[#FB923C]/70 via-[#F472B6]/25 to-transparent"
      />

      {/* Nighttime Sky Layer */}
      <motion.span
        aria-hidden="true"
        animate={{ opacity: isDarkMode ? 1 : 0 }}
        transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
        className="absolute inset-0 bg-gradient-to-b from-[#04060E] via-[#0B1124] to-[#1A2442]"
      />

      {/* Scenic SVG Canvas (68 x 34 viewBox) */}
      <svg
        viewBox="0 0 68 34"
        fill="none"
        aria-hidden="true"
        className="relative z-10 w-full h-full pointer-events-none select-none"
      >
        <defs>
          <radialGradient id="dn-sun-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FEF08A" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#FACC15" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="dn-sun-core" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FEF9C3" />
            <stop offset="52%" stopColor="#FDE047" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
          <radialGradient id="dn-moon-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#E2E8F0" stopOpacity="0.65" />
            <stop offset="58%" stopColor="#94A3B8" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#94A3B8" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="dn-moon-core" x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="60%" stopColor="#E2E8F0" />
            <stop offset="100%" stopColor="#CBD5E1" />
          </linearGradient>
        </defs>

        {/* Night Stars & Twinkling Constellations */}
        <motion.g
          initial={false}
          animate={{
            opacity: isDarkMode ? 1 : 0,
            y: isDarkMode ? 0 : -8,
          }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          {/* 4-point primary star */}
          <motion.path
            d="M15 8.5L15.8 10.7L18 11.5L15.8 12.3L15 14.5L14.2 12.3L12 11.5L14.2 10.7L15 8.5Z"
            fill="#FFFFFF"
            animate={
              isDarkMode
                ? { scale: [0.85, 1.12, 0.92], opacity: [0.75, 1, 0.85] }
                : { scale: 0.4, opacity: 0 }
            }
            transition={{ duration: 2.6, repeat: isDarkMode ? Infinity : 0, ease: 'easeInOut' }}
            style={{ transformOrigin: '15px 11.5px' }}
          />
          {/* Secondary 4-point star */}
          <motion.path
            d="M27.5 14.5L28 16L29.5 16.5L28 17L27.5 18.5L27 17L25.5 16.5L27 16L27.5 14.5Z"
            fill="#E2E8F0"
            animate={
              isDarkMode
                ? { scale: [0.9, 1.15, 0.85], opacity: [0.6, 0.95, 0.65] }
                : { scale: 0.4, opacity: 0 }
            }
            transition={{
              duration: 3.1,
              delay: 0.35,
              repeat: isDarkMode ? Infinity : 0,
              ease: 'easeInOut',
            }}
            style={{ transformOrigin: '27.5px 16.5px' }}
          />
          {/* Crisp micro star dots */}
          <circle cx="9.5" cy="18.5" r="0.9" fill="#F8FAFC" opacity="0.85" />
          <circle cx="22.5" cy="7.5" r="0.85" fill="#E2E8F0" opacity="0.8" />
          <circle cx="34" cy="9.5" r="0.7" fill="#CBD5E1" opacity="0.7" />
          <circle cx="19.5" cy="21" r="0.75" fill="#F1F5F9" opacity="0.72" />
          <circle cx="31.5" cy="21.5" r="0.65" fill="#94A3B8" opacity="0.65" />
        </motion.g>

        {/* Daytime Drifting Clouds */}
        <motion.g
          initial={false}
          animate={{
            x: isDarkMode ? 24 : 0,
            y: isDarkMode ? 12 : 0,
            opacity: isDarkMode ? 0 : 1,
          }}
          transition={SPRING_CYCLE}
        >
          {/* Back translucent cloud */}
          <path
            d="M36 24.5C36 22.3 37.8 20.5 40 20.5C40.5 20.5 41 20.6 41.4 20.8C42.2 18.8 44.2 17.4 46.5 17.4C49.5 17.4 52 19.9 52 22.9C52 23.1 52 23.2 52 23.4C53.6 23.7 54.8 25.1 54.8 26.8C54.8 28.7 53.2 30.2 51.3 30.2H39.4C37.5 30.2 36 28.7 36 26.8V24.5Z"
            fill="#FFFFFF"
            fillOpacity="0.65"
          />
          {/* Foreground bright fluffy cloud */}
          <path
            d="M42.5 28.5C42.5 26.5 44.1 24.9 46.1 24.9C46.5 24.9 46.9 25 47.3 25.1C48.1 23.1 50.1 21.7 52.4 21.7C55.4 21.7 57.8 24 58 26.9C59.7 27.1 61 28.6 61 30.3C61 32.2 59.5 33.7 57.6 33.7H45.8C44 33.7 42.5 32.2 42.5 30.4V28.5Z"
            fill="#FFFFFF"
            fillOpacity="0.95"
          />
          {/* Small high wisp cloud */}
          <rect x="46" y="10.5" width="10.5" height="3.2" rx="1.6" fill="#FFFFFF" fillOpacity="0.6" />
        </motion.g>

        {/* Orbital Sun (rises left in Day, sets along curved arc in Night) */}
        <motion.g
          initial={false}
          animate={{
            x: isDarkMode ? 12 : 0,
            y: isDarkMode ? 28 : 0,
            scale: isDarkMode ? 0.55 : 1,
            rotate: isDarkMode ? 75 : 0,
            opacity: isDarkMode ? 0 : 1,
          }}
          transition={SPRING_CYCLE}
          style={{ transformOrigin: '17px 17px' }}
        >
          <circle cx="17" cy="17" r="14" fill="url(#dn-sun-glow)" />
          <circle cx="17" cy="17" r="9.6" fill="#FEF08A" fillOpacity="0.28" />
          <circle cx="17" cy="17" r="7.2" fill="url(#dn-sun-core)" />
          <circle cx="15" cy="14.8" r="2.2" fill="#FFFFFF" fillOpacity="0.42" />
        </motion.g>

        {/* Orbital Moon (sets below horizon in Day, rises along arc on right in Night) */}
        <motion.g
          initial={false}
          animate={{
            x: isDarkMode ? 0 : -12,
            y: isDarkMode ? 0 : 28,
            scale: isDarkMode ? 1 : 0.55,
            rotate: isDarkMode ? 0 : -65,
            opacity: isDarkMode ? 1 : 0,
          }}
          transition={SPRING_CYCLE}
          style={{ transformOrigin: '51px 17px' }}
        >
          <circle cx="51" cy="17" r="13.5" fill="url(#dn-moon-glow)" />
          <circle cx="51" cy="17" r="7.4" fill="url(#dn-moon-core)" />
          {/* Sculpted lunar craters */}
          <circle cx="48.6" cy="14.8" r="1.75" fill="#94A3B8" fillOpacity="0.52" />
          <circle cx="53.6" cy="18.6" r="1.25" fill="#94A3B8" fillOpacity="0.46" />
          <circle cx="49.2" cy="20.1" r="0.85" fill="#94A3B8" fillOpacity="0.42" />
          <circle cx="53.4" cy="13.8" r="0.7" fill="#94A3B8" fillOpacity="0.38" />
          {/* Rim highlight */}
          <path
            d="M46.2 12.2A7.2 7.2 0 0 1 54.5 11"
            stroke="#FFFFFF"
            strokeWidth="0.9"
            strokeLinecap="round"
            opacity="0.75"
          />
        </motion.g>

        {/* Subtle Horizon Ridge */}
        <motion.path
          d="M0 31.5C11 27.8 22 28.4 34 30.8C46 33.1 57 29.2 68 30.2V34H0V31.5Z"
          animate={{
            fill: isDarkMode ? '#090D1A' : '#38BDF8',
            fillOpacity: isDarkMode ? 0.85 : 0.35,
          }}
          transition={{ duration: 0.4 }}
        />
      </svg>

      {/* Top Glass Specular Highlight */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-1.5 top-[1px] h-[1px] rounded-full bg-white/45 dark:bg-white/20 z-20"
      />
    </button>
  );
};
