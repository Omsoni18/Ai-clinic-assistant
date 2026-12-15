'use client';

import { useEffect, useRef } from 'react';

/**
 * Six separate boxes for a one-time code. Typing moves on, backspace moves back, pasting a whole
 * code fills every box, and phones offer the SMS code (autocomplete="one-time-code").
 */
export function CodeInput({ value, onChange, onComplete, disabled, label, invalid, autoFocus = true }: {
  value: string; onChange: (v: string) => void; onComplete: (v: string) => void;
  disabled?: boolean; label: string; invalid?: boolean; autoFocus?: boolean;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => { if (autoFocus) refs.current[0]?.focus(); }, [autoFocus]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? '');

  const set = (next: string) => {
    const clean = next.replace(/\D/g, '').slice(0, 6);
    onChange(clean);
    if (clean.length === 6) onComplete(clean);
    refs.current[Math.min(clean.length, 5)]?.focus();
  };

  return (
    <div role="group" aria-label={label} className="flex justify-between gap-1.5 sm:gap-2">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          aria-label={`${label} ${i + 1}`}
          aria-invalid={invalid || undefined}
          className={`h-14 w-full min-w-0 border-[0.8px] bg-surface text-center font-heavy text-2xl transition-[box-shadow,border-color] outline-none focus:border-ink focus:shadow-[3px_3px_0_0_#f6c343] sm:h-16 sm:text-3xl ${invalid ? 'border-red-700 animate-[shake_0.3s]' : d ? 'border-ink' : 'border-ink/40'}`}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={6}
          value={d}
          disabled={disabled}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, '');
            if (v.length > 1) return set(v.length >= 6 ? v : value.slice(0, i) + v); // paste or SMS autofill
            set((value.slice(0, i) + v + value.slice(i + 1)).slice(0, 6));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !digits[i] && i > 0) { refs.current[i - 1]?.focus(); onChange(value.slice(0, i - 1)); }
            if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
            if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
          }}
          onPaste={(e) => { e.preventDefault(); set(e.clipboardData.getData('text')); }}
        />
      ))}
    </div>
  );
}
