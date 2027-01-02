import React, { useEffect, useMemo, useState } from 'react';
import { KeyRound, Lock, User as UserIcon } from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import { Button, Card, Input, PinPad, StoreLogo, Tabs, ThemeToggle } from '../components/ui';

export interface LoginPageProps {
  storeName?: string;
  storeLogoPath?: string | null;
  onSuccess: () => void;
}

function useIndonesianClock(): { time: string; date: string } {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  return useMemo(() => {
    const time = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
      .format(now)
      .replace(/\./g, ':');
    const date = new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(now);
    return { time, date };
  }, [now]);
}

export function LoginPage({ storeName, storeLogoPath, onSuccess }: LoginPageProps) {
  const store = useAppStore((s) => s.store);
  const setSession = useAppStore((s) => s.setSession);
  const addToast = useAppStore((s) => s.addToast);
  const clock = useIndonesianClock();

  const [tab, setTab] = useState<'pin' | 'password'>('pin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const displayStoreName = storeName?.trim() || 'SakuToko';
  const effectiveLogoPath = store ? store.logo_path : storeLogoPath;

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Masukkan username dan kata sandi terlebih dahulu.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await api.auth.loginPassword({
        username: username.trim(),
        password,
      });
      setSession(res.token ?? 'tauri-local', res.user, true);
      addToast({
        title: `Selamat datang, ${res.user.full_name}`,
        tone: 'success',
        durationMs: 2800,
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Username atau kata sandi tidak cocok.');
    } finally {
      setLoading(false);
    }
  };

  const handlePinSubmit = async (pinValue: string) => {
    if (pinValue.length < 4) return;
    setError(null);
    setLoading(true);
    try {
      const res = await api.auth.loginPin({ pin: pinValue });
      setSession(res.token ?? 'tauri-local', res.user, true);
      setPin('');
      addToast({
        title: `Selamat datang, ${res.user.full_name}`,
        tone: 'success',
        durationMs: 2800,
      });
      onSuccess();
    } catch (err) {
      setPin('');
      setError(err instanceof Error ? err.message : 'PIN tidak dikenali. Silakan coba lagi.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--bg)] grid lg:grid-cols-12">
      {/* Left store identity panel */}
      <div className="hidden lg:flex lg:col-span-5 xl:col-span-6 bg-[var(--brand)] text-[var(--brand-ink)] p-10 xl:p-14 flex-col justify-between">
        <div className="flex items-center gap-3">
          <StoreLogo logoPath={effectiveLogoPath} storeName={displayStoreName} size={42} />
          <div>
            <div className="text-xl font-extrabold tracking-tight">SakuToko</div>
            <div className="text-xs opacity-85">Kasir &amp; Stok Toko</div>
          </div>
        </div>

        <div className="max-w-md space-y-6">
          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-widest opacity-80">
              Identitas Toko
            </p>
            <h2 className="text-3xl xl:text-4xl font-extrabold leading-tight tracking-tight break-words">
              {displayStoreName}
            </h2>
          </div>

          <div className="border-t border-current/20 pt-5 space-y-1.5">
            <div className="text-4xl xl:text-5xl font-black tracking-tight tabular-nums leading-none">
              {clock.time}
            </div>
            <p className="text-sm xl:text-base font-medium opacity-90">{clock.date}</p>
          </div>
        </div>

        <div className="text-xs opacity-80">
          SakuToko · Data tersimpan di komputer ini
        </div>
      </div>

      {/* Right login form */}
      <div className="lg:col-span-7 xl:col-span-6 flex flex-col">
        <div className="flex items-center justify-between p-4 sm:px-8">
          <div className="lg:hidden flex items-center gap-2.5 min-w-0">
            <StoreLogo logoPath={effectiveLogoPath} storeName={displayStoreName} size={34} />
            <div className="min-w-0 leading-tight">
              <div className="text-base font-extrabold tracking-tight text-[var(--ink)] truncate">
                Saku<span className="text-[var(--brand)]">Toko</span>
              </div>
              <div className="text-[11px] font-medium text-[var(--ink-subtle)] truncate">
                Kasir Toko
              </div>
            </div>
          </div>
          <div className="ml-auto">
            <ThemeToggle variant="icon" />
          </div>
        </div>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-md space-y-5">
            <div className="text-center lg:text-left">
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--brand)]">
                {displayStoreName}
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold text-[var(--ink)] tracking-tight">
                Masuk Kasir
              </h1>
              <p className="mt-1 text-xs font-medium text-[var(--ink-muted)] tabular-nums lg:hidden">
                {clock.date} · {clock.time}
              </p>
            </div>

            <Card padding="lg" className="shadow-[var(--shadow-sm)]">
              <Tabs
                variant="pill"
                ariaLabel="Metode masuk"
                value={tab}
                onChange={(next) => {
                  setTab(next);
                  setError(null);
                }}
                tabs={[
                  {
                    id: 'pin',
                    label: 'PIN',
                    icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
                  },
                  {
                    id: 'password',
                    label: 'Akun',
                    icon: <UserIcon className="h-4 w-4" aria-hidden="true" />,
                  },
                ]}
                className="mb-5 grid w-full grid-cols-2"
              />

              {tab === 'pin' ? (
                <div className="py-1">
                  <PinPad
                    value={pin}
                    onChange={(val) => {
                      setPin(val);
                      if (error) setError(null);
                    }}
                    onSubmit={handlePinSubmit}
                    disabled={loading}
                    enableKeyboard
                    label="Masukkan PIN (4-6 digit)"
                    error={error ?? undefined}
                  />
                </div>
              ) : (
                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                  <Input
                    label="Username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    autoComplete="username"
                    autoFocus
                    leftAddon={<UserIcon className="h-4 w-4" aria-hidden="true" />}
                  />
                  <Input
                    label="Kata Sandi"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Kata sandi"
                    autoComplete="current-password"
                    leftAddon={<Lock className="h-4 w-4" aria-hidden="true" />}
                  />

                  {error && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs font-semibold text-[var(--danger)]"
                    >
                      {error}
                    </div>
                  )}

                  <Button type="submit" size="lg" loading={loading} className="w-full min-h-11">
                    Masuk
                  </Button>
                </form>
              )}
            </Card>
          </div>
        </main>
      </div>
    </div>
  );
}
