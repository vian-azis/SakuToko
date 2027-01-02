import React, { useId, useRef } from 'react';
import { cn } from '../../lib/cn';

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  tabs: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: 'underline' | 'pill';
  className?: string;
}

export function Tabs<T extends string = string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  variant = 'underline',
  className,
}: TabsProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const enabled = tabs.map((t, i) => ({ t, i })).filter((x) => !x.t.disabled);
    const pos = enabled.findIndex((x) => x.i === idx);
    if (pos === -1) return;

    let next: number | null = null;
    if (e.key === 'ArrowRight') next = enabled[(pos + 1) % enabled.length]?.i ?? null;
    else if (e.key === 'ArrowLeft') next = enabled[(pos - 1 + enabled.length) % enabled.length]?.i ?? null;
    else if (e.key === 'Home') next = enabled[0]?.i ?? null;
    else if (e.key === 'End') next = enabled[enabled.length - 1]?.i ?? null;

    if (next !== null) {
      e.preventDefault();
      const targetTab = tabs[next];
      if (!targetTab) return;
      onChange(targetTab.id);
      const btn = listRef.current?.querySelector<HTMLButtonElement>(`[data-tab-id="${targetTab.id}"]`);
      btn?.focus();
      btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'tl-tablist',
        variant === 'underline'
          ? 'gap-1 border-b border-[var(--border)]'
          : 'gap-1.5 rounded-xl bg-[var(--surface-muted)] p-1 border border-[var(--border)]',
        className,
      )}
    >
      {tabs.map((tab, idx) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            id={`${baseId}-${tab.id}`}
            data-tab-id={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => {
              onChange(tab.id);
              const btn = listRef.current?.querySelector<HTMLButtonElement>(`[data-tab-id="${tab.id}"]`);
              btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={cn(
              'shrink-0 inline-flex items-center justify-center gap-1.5 min-h-10 px-3 text-[13px] font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
              variant === 'underline'
                ? cn(
                    'tl-tab py-2',
                    selected ? 'text-[var(--brand)]' : 'text-[var(--ink-muted)] hover:text-[var(--ink)]',
                  )
                : cn(
                    'rounded-lg py-1.5',
                    selected
                      ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs border border-[var(--border)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent',
                  ),
            )}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== null && tab.badge !== '' && (
              <span
                className={cn(
                  'inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums leading-none',
                  selected
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'bg-[var(--surface-hover)] text-[var(--ink-muted)]',
                )}
              >
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
