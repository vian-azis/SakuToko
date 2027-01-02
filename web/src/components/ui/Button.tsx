import React, { forwardRef } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'success';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--brand)] text-[var(--brand-ink)] hover:bg-[var(--brand-hover)] border border-transparent shadow-xs',
  secondary:
    'bg-[var(--surface-muted)] text-[var(--ink)] hover:bg-[var(--surface-hover)] border border-[var(--border)]',
  outline:
    'bg-transparent text-[var(--ink)] hover:bg-[var(--surface-muted)] border border-[var(--border-strong)]',
  ghost:
    'bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-muted)] border border-transparent',
  danger:
    'bg-[var(--danger)] text-[var(--danger-ink)] hover:opacity-90 border border-transparent shadow-xs',
  success:
    'bg-[var(--success)] text-[var(--success-ink)] hover:opacity-90 border border-transparent shadow-xs',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-10 px-3 py-1.5 text-xs font-semibold gap-1.5 rounded-lg',
  md: 'min-h-10 px-4 py-2 text-sm font-semibold gap-2 rounded-[10px]',
  lg: 'min-h-12 px-5 py-2.5 text-base font-semibold gap-2 rounded-xl',
  icon: 'min-h-10 min-w-10 p-2 rounded-[10px]',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    loading = false,
    disabled,
    leftIcon,
    rightIcon,
    className,
    children,
    type = 'button',
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap select-none transition-colors cursor-pointer disabled:opacity-60 dark:disabled:opacity-70 disabled:saturate-50 disabled:cursor-not-allowed active:scale-[0.99]',
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" /> : leftIcon}
      {children}
      {!loading && rightIcon}
    </button>
  );
});
