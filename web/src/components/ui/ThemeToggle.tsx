import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useAppStore, type ThemePreference } from '../../lib/store';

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
        aria-label="Tema tampilan"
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
          ? `Tema Sistem (${resolvedTheme === 'dark' ? 'Gelap' : 'Terang'}) — klik untuk ubah`
          : `Tema ${resolvedTheme === 'dark' ? 'Gelap' : 'Terang'} — klik untuk ubah`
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
