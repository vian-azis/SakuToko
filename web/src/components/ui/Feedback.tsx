import React, { useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle2, Info, Loader2, X, AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/cn';

export function Spinner({ size = 'md', label = 'Memuat...' }: { size?: 'sm' | 'md' | 'lg'; label?: string }) {
  const cls = size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-8 w-8' : 'h-5 w-5';
  return (
    <span className="inline-flex items-center gap-2 text-[var(--ink-muted)]" role="status" aria-live="polite">
      <Loader2 className={cn(cls, 'animate-spin text-[var(--brand)]')} aria-hidden="true" />
      {label && <span className="text-sm">{label}</span>}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-lg bg-[var(--surface-hover)]', className)}
    />
  );
}

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/45 px-6 py-12',
        className,
      )}
    >
      {icon && (
        <div
          className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]"
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      <h3 className="text-base font-bold text-[var(--ink)]">{title}</h3>
      {description && <p className="mt-1 max-w-md text-sm text-[var(--ink-muted)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

type PopoverDivElement = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

export function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  const popoverRef = useRef<PopoverDivElement | null>(null);
  const toastIdsKey = toasts.map((t) => t.id).join('|');

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (toasts.length === 0) {
      try {
        if (el.matches?.(':popover-open')) {
          el.hidePopover?.();
        }
      } catch {
        // Ignore when Popover API or :popover-open is unsupported
      }
      return;
    }

    // Re-promote to top of browser Top Layer so toasts stack above open <dialog> showModal() overlays.
    try {
      if (el.matches?.(':popover-open')) {
        el.hidePopover?.();
      }
    } catch {
      // Ignore when Popover API or :popover-open is unsupported
    }
    try {
      el.showPopover?.();
    } catch {
      // Fallback cleanly to fixed z-50 stacking on older browsers
    }
  }, [toasts.length, toastIdsKey]);

  if (toasts.length === 0) return null;

  const iconMap: Record<ToastTone, React.ReactNode> = {
    success: <CheckCircle2 className="h-5 w-5 text-[var(--success)] shrink-0" aria-hidden="true" />,
    error: <AlertCircle className="h-5 w-5 text-[var(--danger)] shrink-0" aria-hidden="true" />,
    warning: <AlertTriangle className="h-5 w-5 text-[var(--warning)] shrink-0" aria-hidden="true" />,
    info: <Info className="h-5 w-5 text-[var(--info)] shrink-0" aria-hidden="true" />,
  };

  const borderMap: Record<ToastTone, string> = {
    success: 'border-[var(--success)]/40',
    error: 'border-[var(--danger)]/40',
    warning: 'border-[var(--warning)]/40',
    info: 'border-[var(--info)]/40',
  };

  return (
    <div
      ref={popoverRef}
      popover="manual"
      className="tl-toast-viewport fixed m-0 p-0 border-0 bg-transparent overflow-visible inset-auto top-[calc(4rem+env(safe-area-inset-top,0px))] inset-x-3 sm:inset-x-auto sm:top-auto sm:bottom-5 sm:right-5 z-50 flex flex-col gap-2 w-auto sm:w-[min(calc(100vw-2rem),24rem)] pointer-events-none"
      aria-live="polite"
      aria-atomic="false"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'pointer-events-auto flex items-start gap-3 rounded-xl border bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-md)]',
            borderMap[t.tone],
          )}
        >
          {iconMap[t.tone]}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-[var(--ink)] leading-snug">{t.title}</p>
            {t.description && (
              <p className="mt-0.5 text-xs text-[var(--ink-muted)] leading-snug">{t.description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Tutup notifikasi"
            className="inline-flex h-8 w-8 -mr-1.5 -mt-1 shrink-0 items-center justify-center rounded-lg text-[var(--ink-subtle)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
