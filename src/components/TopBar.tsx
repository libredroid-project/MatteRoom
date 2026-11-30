import React from 'react';
import { Upload } from 'lucide-react';
import { DayNightToggle } from './DayNightToggle';
import { Magnet, ShinyText, StarBorder } from './reactbits';

interface TopBarProps {
  onTriggerUpload: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onTriggerUpload,
  isDarkMode,
  onToggleDarkMode,
}) => {
  return (
    <header className="sticky top-0 z-30 bg-[#F7F7F5]/90 dark:bg-[#050507]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-white/10 transition-colors duration-200">
      <div className="max-w-[1200px] mx-auto h-16 px-5 sm:px-8 flex items-center justify-between gap-6 sm:gap-8">
        {/* Zone 1: Single clean brand wordmark */}
        <a
          href="#workspace"
          className="font-display text-xl font-bold tracking-tight text-[#111214] dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-sky-400 rounded-sm"
        >
          <ShinyText text="MatteRoom" enabled={isDarkMode} speed={4.8} />
        </a>

        {/* Zone 2: Clean single-line nav links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-8 text-sm font-medium text-[#525866] dark:text-zinc-400"
        >
          <a
            href="#workspace"
            className="hover:text-[#111214] dark:hover:text-white transition-colors duration-150 whitespace-nowrap shrink-0"
          >
            Workspace
          </a>
          <a
            href="#how-it-works"
            className="hover:text-[#111214] dark:hover:text-white transition-colors duration-150 whitespace-nowrap shrink-0"
          >
            How It Works
          </a>
        </nav>

        {/* Zone 3: Day/Night cycle graphic toggle + Resend/React Bits primary upload action */}
        <div className="flex items-center gap-3 shrink-0">
          <DayNightToggle isDarkMode={isDarkMode} onToggle={onToggleDarkMode} />

          <Magnet enabled={isDarkMode} padding={36} magnetStrength={6}>
            <StarBorder
              enabled={isDarkMode}
              variant="blue"
              type="button"
              onClick={onTriggerUpload}
              speed="4.2s"
              wrapperClassName="rounded-lg"
              innerClassName="px-4 py-2 text-sm font-medium rounded-[7px] whitespace-nowrap"
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#FFFFFF] bg-gradient-to-b from-[#2563EB] to-[#1D4ED8] hover:from-[#3B82F6] hover:to-[#2563EB] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_8px_-2px_rgba(37,99,235,0.45)] active:scale-[0.98] rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            >
              <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Upload Photo</span>
            </StarBorder>
          </Magnet>
        </div>
      </div>
    </header>
  );
};
