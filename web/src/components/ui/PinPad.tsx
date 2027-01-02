import { useEffect } from 'react';
import { Delete, CornerDownLeft } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface PinPadProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit?: (pin: string) => void;
  maxLength?: number;
  disabled?: boolean;
  label?: string;
  error?: string;
  enableKeyboard?: boolean;
  className?: string;
}

export function PinPad({
  value,
  onChange,
  onSubmit,
  maxLength = 6,
  disabled = false,
  label = 'Masukkan PIN',
  error,
  enableKeyboard = false,
  className,
}: PinPadProps) {
  const pushDigit = (digit: string) => {
    if (disabled || value.length >= maxLength) return;
    const next = value + digit;
    onChange(next);
    if (next.length === maxLength && onSubmit) {
      onSubmit(next);
    }
  };

  const popDigit = () => {
    if (disabled || value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  const clearAll = () => {
    if (disabled) return;
    onChange('');
  };

  useEffect(() => {
    if (!enableKeyboard || disabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        if (value.length < maxLength) {
          const next = value + e.key;
          onChange(next);
          if (next.length === maxLength && onSubmit) onSubmit(next);
        }
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (value.length > 0) onChange(value.slice(0, -1));
      } else if (e.key === 'Escape') {
        if (value.length > 0) {
          e.preventDefault();
          onChange('');
        }
      } else if (e.key === 'Enter' && onSubmit && value.length >= 4) {
        e.preventDefault();
        onSubmit(value);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableKeyboard, disabled, value, maxLength, onChange, onSubmit]);

  return (
    <div className={cn('flex flex-col items-center gap-3', className)}>
      {label && <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">{label}</p>}
      <div
        className="flex items-center justify-center gap-2.5 py-1"
        aria-label={`${value.length} dari ${maxLength} digit terisi`}
      >
        {Array.from({ length: maxLength }).map((_, idx) => {
          const filled = idx < value.length;
          return (
            <span
              key={idx}
              className={cn(
                'h-3.5 w-3.5 rounded-full border-2 transition-all',
                filled
                  ? 'bg-[var(--brand)] border-[var(--brand)] scale-110'
                  : 'bg-transparent border-[var(--border-strong)]',
                error && 'border-[var(--danger)]',
              )}
            />
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs font-medium text-[var(--danger)] text-center">
          {error}
        </p>
      )}
      <div className="grid grid-cols-3 gap-2 w-full max-w-[260px]">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button
            key={digit}
            type="button"
            disabled={disabled}
            onClick={() => pushDigit(digit)}
            className="min-h-13 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xl font-bold text-[var(--ink)] tabular-nums hover:bg-[var(--surface-hover)] hover:border-[var(--brand)] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
          >
            {digit}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          onClick={clearAll}
          className="min-h-13 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-bold text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
        >
          Hapus
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => pushDigit('0')}
          className="min-h-13 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xl font-bold text-[var(--ink)] tabular-nums hover:bg-[var(--surface-hover)] hover:border-[var(--brand)] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
        >
          0
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={popDigit}
          aria-label="Hapus satu digit"
          className="min-h-13 rounded-xl border border-[var(--border)] bg-[var(--surface)] flex items-center justify-center text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
        >
          <Delete className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {onSubmit && (
        <button
          type="button"
          disabled={disabled || value.length < 4}
          onClick={() => onSubmit(value)}
          className="inline-flex items-center justify-center gap-2 w-full max-w-[260px] min-h-11 rounded-xl bg-[var(--brand)] text-[var(--brand-ink)] text-sm font-bold hover:bg-[var(--brand-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
          Masuk / Konfirmasi
        </button>
      )}
    </div>
  );
}
