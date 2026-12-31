import React, { forwardRef, useId } from 'react';
import { cn } from '../../lib/cn';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  leftAddon?: React.ReactNode;
  rightAddon?: React.ReactNode;
  wrapperClassName?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, leftAddon, rightAddon, className, wrapperClassName, id, ...props },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1', wrapperClassName)}>
      {label && (
        <label htmlFor={inputId} className="text-sm font-medium text-[var(--ink)]">
          {label}
          {props.required && <span className="ml-1 text-[var(--danger)]" aria-hidden="true">*</span>}
        </label>
      )}
      <div className="relative flex items-center">
        {leftAddon && (
          <span className="pointer-events-none absolute left-3 flex items-center text-[var(--ink-subtle)]">
            {leftAddon}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'tl-control w-full min-h-10 rounded-[10px] border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] placeholder:text-[var(--ink-subtle)] transition-colors',
            error
              ? 'border-[var(--danger)] bg-[var(--danger-soft)]'
              : 'border-[var(--border-strong)] hover:border-[var(--brand)] focus:border-[var(--brand)]',
            'disabled:opacity-60 disabled:cursor-not-allowed',
            Boolean(leftAddon) && 'pl-9',
            Boolean(rightAddon) && 'pr-10',
            className,
          )}
          {...props}
        />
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

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  options?: SelectOption[];
  placeholder?: string;
  wrapperClassName?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, options, placeholder, children, className, wrapperClassName, id, ...props },
  ref,
) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const hintId = hint ? `${selectId}-hint` : undefined;
  const errorId = error ? `${selectId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1', wrapperClassName)}>
      {label && (
        <label htmlFor={selectId} className="text-sm font-medium text-[var(--ink)]">
          {label}
          {props.required && <span className="ml-1 text-[var(--danger)]" aria-hidden="true">*</span>}
        </label>
      )}
      <select
        ref={ref}
        id={selectId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'tl-control w-full min-h-10 rounded-[10px] border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] transition-colors cursor-pointer',
          error
            ? 'border-[var(--danger)] bg-[var(--danger-soft)]'
            : 'border-[var(--border-strong)] hover:border-[var(--brand)] focus:border-[var(--brand)]',
          'disabled:opacity-60 disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      >
        {placeholder && <option value="">{placeholder}</option>}
        {options
          ? options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))
          : children}
      </select>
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

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  error?: string;
  wrapperClassName?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hint, error, className, wrapperClassName, id, rows = 3, ...props },
  ref,
) {
  const autoId = useId();
  const textareaId = id ?? autoId;
  const hintId = hint ? `${textareaId}-hint` : undefined;
  const errorId = error ? `${textareaId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1', wrapperClassName)}>
      {label && (
        <label htmlFor={textareaId} className="text-sm font-medium text-[var(--ink)]">
          {label}
          {props.required && <span className="ml-1 text-[var(--danger)]" aria-hidden="true">*</span>}
        </label>
      )}
      <textarea
        ref={ref}
        id={textareaId}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'tl-control w-full rounded-[10px] border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] placeholder:text-[var(--ink-subtle)] transition-colors',
          error
            ? 'border-[var(--danger)] bg-[var(--danger-soft)]'
            : 'border-[var(--border-strong)] hover:border-[var(--brand)] focus:border-[var(--brand)]',
          'disabled:opacity-60 disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      />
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
