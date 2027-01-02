import React, {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';

export { Input } from './FormControls';
export type { InputProps } from './FormControls';

const MAX_SAFE_RUPIAH = 999_999_999_999_999;

/**
 * Formats a digit string with Indonesian thousand dot separators (e.g. "175000" -> "175.000").
 * Strips non-digits and leading zeros while preserving a single "0" when the input is only zeros.
 */
export function formatRupiahDigits(raw: string): {
  formatted: string;
  digits: string;
  value: number;
  leadingZerosStripped: number;
} {
  const onlyDigits = raw.replace(/\D/g, '');
  if (!onlyDigits) {
    return { formatted: '', digits: '', value: 0, leadingZerosStripped: 0 };
  }

  const normalized = onlyDigits.replace(/^0+(?=\d)/, '');
  const leadingZerosStripped = onlyDigits.length - normalized.length;
  const clampedDigits = normalized.slice(0, 15);
  const value = Number(clampedDigits) || 0;
  const formatted = clampedDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

  return { formatted, digits: clampedDigits, value, leadingZerosStripped };
}

function countDigits(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 48 && c <= 57) count += 1;
  }
  return count;
}

/**
 * Returns the character index in `formatted` immediately after `digitCount` digits.
 */
function caretIndexForDigitsBefore(formatted: string, digitCount: number): number {
  if (digitCount <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i += 1) {
    const c = formatted.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      seen += 1;
      if (seen === digitCount) return i + 1;
    }
  }
  return formatted.length;
}

function propToInitialDisplay(
  value: number | string | null | undefined,
  allowEmpty: boolean,
): { display: string; num: number; isEmpty: boolean } {
  if (value === null || value === undefined || value === '') {
    return { display: '', num: 0, isEmpty: true };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { display: '', num: 0, isEmpty: true };
    const rounded = Math.max(0, Math.round(value));
    if (rounded === 0 && allowEmpty) {
      return { display: '', num: 0, isEmpty: true };
    }
    const { formatted, value: parsed } = formatRupiahDigits(String(rounded));
    return { display: formatted, num: parsed, isEmpty: formatted === '' };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { display: '', num: 0, isEmpty: true };
  }
  const { formatted, value: parsed } = formatRupiahDigits(trimmed);
  if (parsed === 0 && allowEmpty) {
    return { display: '', num: 0, isEmpty: true };
  }
  return { display: formatted, num: parsed, isEmpty: formatted === '' };
}

export interface RupiahInputProps
  extends Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    'type' | 'value' | 'defaultValue' | 'onChange' | 'max'
  > {
  label?: string;
  hint?: string;
  error?: string;
  /** Optional left addon such as "Rp". */
  leftAddon?: React.ReactNode;
  rightAddon?: React.ReactNode;
  wrapperClassName?: string;
  /** Current Rupiah amount (number or raw/formatted string; '' renders empty). */
  value: number | string | null | undefined;
  /** Invoked with parsed non-negative integer value and raw normalized digits string ('' when cleared). */
  onValueChange: (value: number, rawDigits: string) => void;
  /** If true, numeric 0 displays as empty string (ideal for optional discount/fee fields with placeholder="0"). */
  allowEmpty?: boolean;
  /** Optional upper numeric clamp. Defaults to 999_999_999_999_999. */
  max?: number;
  /** Auto-selects the input on focus when the displayed value is "0" (default true) so typing never creates "050000". */
  selectZeroOnFocus?: boolean;
  /** Renders only the bare <input> without label/wrapper chrome (for tight tables or inline cart controls). */
  bare?: boolean;
}

export const RupiahInput = forwardRef<HTMLInputElement, RupiahInputProps>(function RupiahInput(
  {
    label,
    hint,
    error,
    leftAddon,
    rightAddon,
    wrapperClassName,
    className,
    id,
    value,
    onValueChange,
    allowEmpty = false,
    max = MAX_SAFE_RUPIAH,
    selectZeroOnFocus = true,
    bare = false,
    placeholder = '0',
    onFocus,
    onBlur,
    onKeyDown,
    onMouseUp,
    ...props
  },
  forwardedRef,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  const innerRef = useRef<HTMLInputElement | null>(null);
  useImperativeHandle(forwardedRef, () => innerRef.current as HTMLInputElement);

  const initial = propToInitialDisplay(value, allowEmpty);
  const [display, setDisplay] = useState<string>(initial.display);
  const pendingCaretRef = useRef<number | null>(null);
  const userClearedRef = useRef<boolean>(false);
  const lastEmittedDisplayRef = useRef<string>(initial.display);
  const justSelectedZeroRef = useRef<boolean>(false);

  // Sync external prop changes without clobbering user's intentional cleared state or mid-edit caret
  useEffect(() => {
    const next = propToInitialDisplay(value, allowEmpty);
    if (next.isEmpty) {
      lastEmittedDisplayRef.current = '';
      setDisplay((prev) => (prev === '' ? prev : ''));
      return;
    }
    if (next.num === 0 && userClearedRef.current) {
      return;
    }
    if (next.display !== lastEmittedDisplayRef.current) {
      if (next.num !== 0) userClearedRef.current = false;
      lastEmittedDisplayRef.current = next.display;
      setDisplay(next.display);
    }
  }, [value, allowEmpty]);

  // Restore caret synchronously after React commits formatted value
  useLayoutEffect(() => {
    const el = innerRef.current;
    const caret = pendingCaretRef.current;
    if (el && caret !== null && document.activeElement === el) {
      const clamped = Math.max(0, Math.min(caret, el.value.length));
      try {
        el.setSelectionRange(clamped, clamped);
      } catch {
        // Ignore selection errors on unsupported input states
      }
    }
    pendingCaretRef.current = null;
  }, [display]);

  const applyFormatted = (
    rawNext: string,
    digitsBeforeCaret: number,
    el: HTMLInputElement | null,
  ) => {
    const parsed = formatRupiahDigits(rawNext);
    let finalFormatted = parsed.formatted;
    let finalDigits = parsed.digits;
    let finalValue = parsed.value;
    let targetDigitsBefore = Math.max(0, digitsBeforeCaret - parsed.leadingZerosStripped);

    const safeMax = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : MAX_SAFE_RUPIAH;
    if (finalValue > safeMax) {
      const clamped = formatRupiahDigits(String(safeMax));
      finalFormatted = clamped.formatted;
      finalDigits = clamped.digits;
      finalValue = clamped.value;
      targetDigitsBefore = Math.min(targetDigitsBefore, finalDigits.length);
    }

    userClearedRef.current = finalFormatted === '';
    lastEmittedDisplayRef.current = finalFormatted;

    const nextCaret = caretIndexForDigitsBefore(finalFormatted, targetDigitsBefore);

    if (finalFormatted === display) {
      // React will bail out of re-render when display string is unchanged (e.g. non-digit typed),
      // so restore DOM value and caret directly.
      if (el) {
        el.value = finalFormatted;
        const clamped = Math.max(0, Math.min(nextCaret, finalFormatted.length));
        try {
          el.setSelectionRange(clamped, clamped);
        } catch {
          // Ignore selection errors
        }
      }
    } else {
      pendingCaretRef.current = nextCaret;
      setDisplay(finalFormatted);
    }

    onValueChange(finalValue, finalDigits);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const raw = el.value;
    const rawCaret = el.selectionStart ?? raw.length;
    const digitsBefore = countDigits(raw.slice(0, rawCaret));
    applyFormatted(raw, digitsBefore, el);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;

    const el = e.currentTarget;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    if (start !== end) return;

    // Backspace immediately after a thousand dot: delete the digit before the dot
    if (e.key === 'Backspace' && start > 0 && display[start - 1] === '.') {
      e.preventDefault();
      if (start >= 2) {
        const nextRaw = display.slice(0, start - 2) + display.slice(start);
        const digitsBefore = countDigits(display.slice(0, start - 2));
        applyFormatted(nextRaw, digitsBefore, el);
      }
      return;
    }

    // Delete immediately before a thousand dot: delete the digit after the dot
    if (e.key === 'Delete' && start < display.length && display[start] === '.') {
      e.preventDefault();
      if (start + 1 < display.length) {
        const nextRaw = display.slice(0, start) + display.slice(start + 2);
        const digitsBefore = countDigits(display.slice(0, start));
        applyFormatted(nextRaw, digitsBefore, el);
      }
    }
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    if (selectZeroOnFocus && display === '0') {
      justSelectedZeroRef.current = true;
      e.currentTarget.select();
    }
    onFocus?.(e);
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLInputElement>) => {
    if (justSelectedZeroRef.current) {
      e.preventDefault();
      justSelectedZeroRef.current = false;
    }
    onMouseUp?.(e);
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    justSelectedZeroRef.current = false;
    userClearedRef.current = false;
    if (display === '' && !allowEmpty) {
      lastEmittedDisplayRef.current = '0';
      setDisplay('0');
    }
    onBlur?.(e);
  };

  const inputElement = (
    <input
      ref={innerRef}
      id={bare ? id : inputId}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={placeholder}
      value={display}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onMouseUp={handleMouseUp}
      onBlur={handleBlur}
      aria-invalid={error ? true : undefined}
      aria-describedby={bare ? props['aria-describedby'] : describedBy}
      className={cn(
        bare
          ? 'tabular-nums'
          : 'tl-control w-full min-h-10 rounded-[10px] border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] placeholder:text-[var(--ink-subtle)] transition-colors tabular-nums',
        !bare &&
          (error
            ? 'border-[var(--danger)] bg-[var(--danger-soft)]'
            : 'border-[var(--border-strong)] hover:border-[var(--brand)] focus:border-[var(--brand)]'),
        !bare && 'disabled:opacity-60 disabled:cursor-not-allowed',
        !bare && Boolean(leftAddon) && 'pl-10',
        !bare && Boolean(rightAddon) && 'pr-10',
        className,
      )}
      {...props}
    />
  );

  if (bare) {
    return inputElement;
  }

  return (
    <div className={cn('flex flex-col gap-1', wrapperClassName)}>
      {label && (
        <label htmlFor={inputId} className="text-sm font-medium text-[var(--ink)]">
          {label}
          {props.required && (
            <span className="ml-1 text-[var(--danger)]" aria-hidden="true">
              *
            </span>
          )}
        </label>
      )}
      <div className="relative flex items-center">
        {leftAddon && (
          <span className="pointer-events-none absolute left-3 flex items-center text-xs font-bold text-[var(--ink-subtle)] select-none">
            {leftAddon}
          </span>
        )}
        {inputElement}
        {rightAddon && (
          <span className="absolute right-2 flex items-center text-[var(--ink-subtle)]">
            {rightAddon}
          </span>
        )}
      </div>
      {hint && !error && (
        <span id={hintId} className="text-xs text-[var(--ink-subtle)] leading-snug">
          {hint}
        </span>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
});
