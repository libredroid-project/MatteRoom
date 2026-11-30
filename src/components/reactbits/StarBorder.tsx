import React from 'react';

export type StarBorderVariant = 'neutral' | 'blue' | 'emerald' | 'violet';

export interface StarBorderProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  enabled?: boolean;
  variant?: StarBorderVariant;
  speed?: string;
  color?: string;
  wrapperClassName?: string;
  innerClassName?: string;
}

const VARIANT_STYLES: Record<
  StarBorderVariant,
  {
    beam: string;
    inner: string;
    ring: string;
  }
> = {
  neutral: {
    beam: 'rgba(255, 255, 255, 0.92)',
    inner:
      'bg-gradient-to-b from-[#17171D] to-[#0D0D12] group-hover:from-[#202029] group-hover:to-[#13131A] border border-white/15 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]',
    ring: 'focus-visible:ring-white/70',
  },
  blue: {
    beam: 'rgba(96, 165, 250, 0.98)',
    inner:
      'bg-gradient-to-b from-[#3B82F6] to-[#1D4ED8] group-hover:from-[#4F90FA] group-hover:to-[#2563EB] border border-sky-300/35 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_6px_22px_-6px_rgba(37,99,235,0.65)]',
    ring: 'focus-visible:ring-sky-400',
  },
  emerald: {
    beam: 'rgba(52, 211, 153, 0.98)',
    inner:
      'bg-gradient-to-b from-[#10B981] to-[#059669] group-hover:from-[#22C58E] group-hover:to-[#047857] border border-emerald-300/35 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_6px_22px_-6px_rgba(16,185,129,0.6)]',
    ring: 'focus-visible:ring-emerald-400',
  },
  violet: {
    beam: 'rgba(167, 139, 250, 0.98)',
    inner:
      'bg-gradient-to-b from-[#6366F1] to-[#4F46E5] group-hover:from-[#7578F8] group-hover:to-[#4338CA] border border-indigo-300/35 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_6px_22px_-6px_rgba(99,102,241,0.6)]',
    ring: 'focus-visible:ring-indigo-400',
  },
};

/**
 * React Bits StarBorder + Resend tactile specular button:
 * Combines React Bits' orbiting perimeter light beam with Resend's signature glossy
 * vertical gradient, crisp top inner highlight, and purposeful semantic color variants.
 * In light mode (enabled=false), renders as a standard button.
 */
export const StarBorder: React.FC<StarBorderProps> = ({
  enabled = true,
  variant = 'neutral',
  speed = '4.5s',
  color,
  wrapperClassName = '',
  innerClassName = '',
  className = '',
  children,
  ...rest
}) => {
  if (!enabled) {
    return (
      <button {...rest} className={className}>
        {children}
      </button>
    );
  }

  const preset = VARIANT_STYLES[variant];
  const beamColor = color ?? preset.beam;

  return (
    <button
      {...rest}
      className={`relative inline-flex overflow-hidden rounded-xl p-[1px] group cursor-pointer active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 ${preset.ring} focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B] ${wrapperClassName}`}
    >
      <span
        aria-hidden="true"
        className="rb-star-beam-bottom pointer-events-none absolute w-[260%] h-[48%] opacity-85 bottom-[-10px] right-[-200%] rounded-full z-0"
        style={{
          background: `radial-gradient(circle, ${beamColor}, transparent 16%)`,
          animationDuration: speed,
        }}
      />
      <span
        aria-hidden="true"
        className="rb-star-beam-top pointer-events-none absolute w-[260%] h-[48%] opacity-85 top-[-10px] left-[-200%] rounded-full z-0"
        style={{
          background: `radial-gradient(circle, ${beamColor}, transparent 16%)`,
          animationDuration: speed,
        }}
      />
      <span
        className={`relative z-10 w-full flex items-center justify-center gap-2 rounded-[11px] transition-all duration-150 ${preset.inner} ${innerClassName}`}
      >
        {children}
      </span>
    </button>
  );
};
