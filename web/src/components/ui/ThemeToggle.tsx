import React from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useAppStore, type ThemePreference } from '../../lib/store';
import type { ColorThemeId } from '../../types';

export interface ColorThemeOption {
  id: ColorThemeId;
  name: string;
  description: string;
  swatchLight: string;
  swatchDark: string;
}

export const COLOR_THEMES: ColorThemeOption[] = [
  {
    id: 'sage',
    name: 'Sage Hijau',
    description: 'Tenang & nyaman untuk shift panjang',
    swatchLight: '#2b6b53',
    swatchDark: '#5bc49b',
  },
  {
    id: 'rose',
    name: 'Dusty Rose',
    description: 'Pink lembut modern, tidak mencolok',
    swatchLight: '#a94466',
    swatchDark: '#ea8ca9',
  },
  {
    id: 'ocean',
    name: 'Ocean Slate',
    description: 'Biru batu rapi & tegas',
    swatchLight: '#255b7c',
    swatchDark: '#6bb3df',
  },
  {
    id: 'clay',
    name: 'Warm Clay',
    description: 'Terakota hangat & ramah',
    swatchLight: '#a54b2a',
    swatchDark: '#e89271',
  },
  {
    id: 'plum',
    name: 'Soft Plum',
    description: 'Lavender kalem & elegan',
    swatchLight: '#604d8c',
    swatchDark: '#b4a0e5',
  },
];

export function ColorThemePicker({
  variant = 'dots',
  className,
}: {
  variant?: 'dots' | 'cards';
  className?: string;
}) {
  const colorTheme = useAppStore((s) => s.colorTheme);
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  const setColorTheme = useAppStore((s) => s.setColorTheme);

  if (variant === 'cards') {
    return (
      <div
        role="radiogroup"
        aria-label="Pilih warna tema lembut"
        className={cn('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5', className)}
      >
        {COLOR_THEMES.map((opt) => {
          const active = colorTheme === opt.id;
          const swatch = resolvedTheme === 'dark' ? opt.swatchDark : opt.swatchLight;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setColorTheme(opt.id)}
              className={cn(
                'flex items-center gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer min-h-14',
                active
                  ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                  : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)]',
              )}
            >
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-black/10"
                style={{ backgroundColor: swatch }}
                aria-hidden="true"
              >
                {active && (
                  <Check
                    className={cn(
                      'h-4 w-4',
                      resolvedTheme === 'dark' ? 'text-black/80' : 'text-white',
                    )}
                  />
                )}
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-bold text-[var(--ink)] truncate">{opt.name}</span>
                <span className="block text-[11px] text-[var(--ink-muted)] leading-snug">
                  {opt.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Pilih warna tema"
      className={cn('flex items-center justify-between gap-1.5', className)}
    >
      {COLOR_THEMES.map((opt) => {
        const active = colorTheme === opt.id;
        const swatch = resolvedTheme === 'dark' ? opt.swatchDark : opt.swatchLight;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`Tema ${opt.name}`}
            title={`${opt.name}: ${opt.description}`}
            onClick={() => setColorTheme(opt.id)}
            className={cn(
              'flex h-8 w-8 items-center justify-center rounded-full border-2 transition-transform cursor-pointer',
              active
                ? 'border-[var(--ink)] scale-105'
                : 'border-transparent hover:scale-105',
            )}
          >
            <span
              className="h-5.5 w-5.5 rounded-full border border-black/10"
              style={{ backgroundColor: swatch }}
              aria-hidden="true"
            />
          </button>
        );
      })}
    </div>
  );
}

export function ThemeToggle({
  variant = 'icon',
  className,
}: {
  variant?: 'icon' | 'segmented';
  className?: string;
}) {
  const theme = useAppStore((s) => s.theme);
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  const setTheme = useAppStore((s) => s.setTheme);

  const toggleTwoState = () => {
    const systemDark =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const target: 'light' | 'dark' = resolvedTheme === 'dark' ? 'light' : 'dark';
    const matchesSystem = (target === 'dark') === Boolean(systemDark);
    setTheme(matchesSystem ? 'system' : target);
  };

  if (variant === 'segmented') {
    const options: { id: ThemePreference; label: string; icon: React.ReactNode }[] = [
      { id: 'light', label: 'Terang', icon: <Sun className="h-4 w-4" aria-hidden="true" /> },
      { id: 'dark', label: 'Gelap', icon: <Moon className="h-4 w-4" aria-hidden="true" /> },
      { id: 'system', label: 'Sistem', icon: <Monitor className="h-4 w-4" aria-hidden="true" /> },
    ];
    return (
      <div
        role="radiogroup"
        aria-label="Mode tampilan"
        className={cn(
          'inline-flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1',
          className,
        )}
      >
        {options.map((opt) => {
          const active = theme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(opt.id)}
              className={cn(
                'inline-flex items-center gap-1.5 min-h-9 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer',
                active
                  ? 'bg-[var(--surface)] text-[var(--brand)] shadow-xs border border-[var(--border)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent',
              )}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleTwoState}
      aria-label={resolvedTheme === 'dark' ? 'Ganti ke tema terang' : 'Ganti ke tema gelap'}
      title={
        theme === 'system'
          ? `Mode Sistem (${resolvedTheme === 'dark' ? 'Gelap' : 'Terang'}), klik untuk ubah`
          : `Mode ${resolvedTheme === 'dark' ? 'Gelap' : 'Terang'}, klik untuk ubah`
      }
      className={cn(
        'inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer',
        className,
      )}
    >
      {resolvedTheme === 'dark' ? (
        <Sun className="h-4.5 w-4.5" aria-hidden="true" />
      ) : (
        <Moon className="h-4.5 w-4.5" aria-hidden="true" />
      )}
    </button>
  );
}
