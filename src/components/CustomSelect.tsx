import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export interface CustomSelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface CustomSelectProps<T extends string> {
  id?: string;
  ariaLabel?: string;
  value: T;
  options: Array<CustomSelectOption<T>>;
  onChange: (value: T) => void;
  mono?: boolean;
  disabled?: boolean;
  className?: string;
}

interface MenuPosition {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  placement: 'top' | 'bottom';
}

/**
 * Custom animated dropdown select menu rendered via portal so it is never clipped
 * by parent overflow containers, with full keyboard navigation and auto-flip positioning.
 */
export function CustomSelect<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  mono = false,
  disabled = false,
  className = '',
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value)
    )
  );
  const [pos, setPos] = useState<MenuPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selectedOption = options.find((o) => o.value === value) ?? options[0];

  const computePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(248, options.length * 36 + 12);
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const openUpward = spaceBelow < estimatedHeight + 16 && spaceAbove > spaceBelow;
    const menuWidth = Math.max(rect.width, 136);
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));

    if (openUpward) {
      setPos({
        left: clampedLeft,
        width: menuWidth,
        bottom: window.innerHeight - rect.top + 6,
        placement: 'top',
      });
    } else {
      setPos({
        left: clampedLeft,
        width: menuWidth,
        top: rect.bottom + 6,
        placement: 'bottom',
      });
    }
  }, [options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const activeIdx = options.findIndex((o) => o.value === value);
    setHighlightedIdx(activeIdx >= 0 ? activeIdx : 0);

    const onPointerDownOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (triggerRef.current?.contains(target) || menuRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIdx((i) => (i + 1) % options.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIdx((i) => (i - 1 + options.length) % options.length);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const picked = options[highlightedIdx];
        if (picked) {
          onChange(picked.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };

    const onScrollOrResize = () => computePosition();

    window.addEventListener('mousedown', onPointerDownOutside);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDownOutside);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, options, value, highlightedIdx, onChange, computePosition]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      if (!open) {
        e.preventDefault();
        setOpen(true);
      }
    }
  };

  return (
    <div className={`relative min-w-0 ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        className={`w-full min-w-0 h-9 px-2.5 rounded-lg bg-[#F7F7F5] dark:bg-[#121216] border text-xs font-medium text-[#111214] dark:text-white flex items-center justify-between gap-1.5 transition-all duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/40 dark:focus-visible:ring-white/35 ${
          mono ? 'font-mono tabular-nums' : ''
        } ${
          open
            ? 'border-[#2563EB] dark:border-white/55 bg-[#FFFFFF] dark:bg-[#16161C]'
            : 'border-[#E5E7EB] dark:border-white/12 hover:border-[#C5CAD3] dark:hover:border-white/30'
        }`}
      >
        <span className="truncate">{selectedOption?.label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[#646A73] dark:text-zinc-400 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#2563EB] dark:text-white' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={menuRef}
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                initial={{
                  opacity: 0,
                  scale: 0.96,
                  y: pos.placement === 'top' ? 6 : -6,
                }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{
                  opacity: 0,
                  scale: 0.96,
                  y: pos.placement === 'top' ? 4 : -4,
                }}
                transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                style={{
                  position: 'fixed',
                  left: pos.left,
                  width: pos.width,
                  top: pos.top,
                  bottom: pos.bottom,
                  zIndex: 80,
                }}
                className="p-1 rounded-xl bg-[#FFFFFF] dark:bg-[#111116] border border-[#E5E7EB] dark:border-white/15 shadow-[0_14px_34px_-10px_rgba(0,0,0,0.22)] dark:shadow-[0_18px_44px_-8px_rgba(0,0,0,0.75)] backdrop-blur-md max-h-60 overflow-y-auto"
              >
                {options.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlightedIdx;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        mono ? 'font-mono tabular-nums' : ''
                      } ${
                        isSelected
                          ? 'bg-[#EFF6FF] dark:bg-white/14 text-[#1D4ED8] dark:text-white font-semibold'
                          : isHighlighted
                            ? 'bg-[#F3F4F6] dark:bg-white/[0.07] text-[#111214] dark:text-white font-medium'
                            : 'text-[#3A3F47] dark:text-zinc-300 font-medium'
                      }`}
                    >
                      <span className="truncate flex items-center gap-1.5 min-w-0">
                        <span className="truncate">{opt.label}</span>
                        {opt.hint && (
                          <span className="text-[10px] text-[#8A909B] dark:text-zinc-500 font-normal shrink-0">
                            {opt.hint}
                          </span>
                        )}
                      </span>
                      {isSelected && (
                        <Check
                          className="w-3.5 h-3.5 shrink-0 text-[#2563EB] dark:text-sky-300"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
