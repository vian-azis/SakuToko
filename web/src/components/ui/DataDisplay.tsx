import React from 'react';
import { cn } from '../../lib/cn';

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

const badgeTones: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--surface-muted)] text-[var(--ink-muted)] border-[var(--border)]',
  brand: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand)]/25',
  success: 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success)]/25',
  warning: 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning)]/25',
  danger: 'bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/25',
  info: 'bg-[var(--info-soft)] text-[var(--info)] border-[var(--info)]/25',
};

const dotTones: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--ink-subtle)]',
  brand: 'bg-[var(--brand)]',
  success: 'bg-[var(--success)]',
  warning: 'bg-[var(--warning)]',
  danger: 'bg-[var(--danger)]',
  info: 'bg-[var(--info)]',
};

export function Badge({ tone = 'neutral', dot = false, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
        badgeTones[tone],
        className,
      )}
      {...props}
    >
      {dot && <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', dotTones[tone])} aria-hidden="true" />}
      {children}
    </span>
  );
}

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const padClasses = {
  none: '',
  sm: 'p-3.5',
  md: 'p-5',
  lg: 'p-6',
};

export function Card({ padding = 'md', className, children, ...props }: CardProps) {
  return (
    <div className={cn('tl-surface rounded-2xl', padClasses[padding], className)} {...props}>
      {children}
    </div>
  );
}

export interface CardHeaderProps {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  className?: string;
}

export function CardHeader({ title, subtitle, action, className }: CardHeaderProps) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3 mb-4', className)}>
      <div className="min-w-0">
        <h3 className="text-base font-bold text-[var(--ink)] leading-snug">{title}</h3>
        {subtitle && <p className="text-xs text-[var(--ink-muted)] mt-0.5">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export interface MetricStripItem {
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'brand' | 'success' | 'warning' | 'danger';
  onClick?: () => void;
}

export interface MetricStripProps {
  items: MetricStripItem[];
  className?: string;
}

const metricToneClasses: Record<NonNullable<MetricStripItem['tone']>, string> = {
  default: 'text-[var(--ink)]',
  brand: 'text-[var(--brand)]',
  success: 'text-[var(--success)]',
  warning: 'text-[var(--warning)]',
  danger: 'text-[var(--danger)]',
};

function metricStripGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1';
  if (count === 2) return 'grid-cols-2';
  if (count === 3) return 'grid-cols-2 sm:grid-cols-3';
  if (count === 4) return 'grid-cols-2 lg:grid-cols-4';
  if (count === 5) return 'grid-cols-2 lg:grid-cols-5';
  return 'grid-cols-2 md:grid-cols-3 lg:grid-cols-6';
}

export function MetricStrip({ items, className }: MetricStripProps) {
  if (items.length === 0) return null;

  return (
    <div
      className={cn(
        'grid gap-px rounded-2xl border border-[var(--border)] bg-[var(--border)] overflow-hidden shadow-[var(--shadow-xs)]',
        metricStripGridClass(items.length),
        className,
      )}
    >
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1;
        const spanClass =
          isLast && items.length === 3
            ? 'col-span-2 sm:col-span-1'
            : isLast && items.length === 5
              ? 'col-span-2 lg:col-span-1'
              : undefined;
        const tone = item.tone ?? 'default';
        const Comp = item.onClick ? 'button' : 'div';

        return (
          <Comp
            key={`${item.label}-${idx}`}
            type={item.onClick ? 'button' : undefined}
            onClick={item.onClick}
            className={cn(
              'bg-[var(--surface)] px-4 py-3.5 text-left min-w-0 flex flex-col justify-between',
              item.onClick &&
                'min-h-11 cursor-pointer transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--brand)]',
              spanClass,
            )}
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-subtle)] leading-snug">
              {item.label}
            </p>
            <p
              className={cn(
                'mt-1 text-lg sm:text-xl font-extrabold tabular-nums tracking-tight leading-tight break-words',
                metricToneClasses[tone],
              )}
            >
              {item.value}
            </p>
            {item.sub && (
              <p className="mt-1 text-xs text-[var(--ink-muted)] leading-snug break-words">
                {item.sub}
              </p>
            )}
          </Comp>
        );
      })}
    </div>
  );
}

export interface StatCardProps {
  label: string;
  value: string | number;
  sublabel?: string;
  icon?: React.ReactNode;
  tone?: BadgeTone;
  trend?: { label: string; positive?: boolean };
  onClick?: () => void;
  className?: string;
}

export function StatCard({
  label,
  value,
  sublabel,
  icon,
  tone = 'brand',
  trend,
  onClick,
  className,
}: StatCardProps) {
  const iconTone: Record<BadgeTone, string> = {
    neutral: 'bg-[var(--surface-muted)] text-[var(--ink-muted)]',
    brand: 'bg-[var(--brand-soft)] text-[var(--brand)]',
    success: 'bg-[var(--success-soft)] text-[var(--success)]',
    warning: 'bg-[var(--warning-soft)] text-[var(--warning)]',
    danger: 'bg-[var(--danger-soft)] text-[var(--danger)]',
    info: 'bg-[var(--info-soft)] text-[var(--info)]',
  };

  const Comp = onClick ? 'button' : 'div';

  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'tl-surface rounded-2xl p-4 flex items-start justify-between gap-3 text-left w-full transition-all',
        onClick && 'cursor-pointer hover:border-[var(--brand)] hover:shadow-sm',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-subtle)] leading-snug">
          {label}
        </p>
        <p className="mt-1.5 text-lg xl:text-xl font-extrabold text-[var(--ink)] tabular-nums leading-tight break-words">
          {value}
        </p>
        {(sublabel || trend) && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--ink-muted)] leading-snug min-w-0">
            {trend && (
              <span
                className={cn(
                  'font-semibold tabular-nums',
                  trend.positive === false ? 'text-[var(--danger)]' : 'text-[var(--success)]',
                )}
              >
                {trend.label}
              </span>
            )}
            {sublabel && (
              <span className="min-w-0 break-words" title={sublabel}>
                {sublabel}
              </span>
            )}
          </div>
        )}
      </div>
      {icon && (
        <div
          className={cn(
            'flex h-9 w-9 xl:h-10 xl:w-10 shrink-0 items-center justify-center rounded-xl',
            iconTone[tone],
          )}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
    </Comp>
  );
}
