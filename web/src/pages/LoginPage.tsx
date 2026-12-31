import React, { useState } from 'react';
import {
  FileSpreadsheet,
  KeyRound,
  Lock,
  ShieldCheck,
  Smartphone,
  User as UserIcon,
  WifiOff,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import { BrandLogo, Button, Card, Input, PinPad, Tabs, ThemeToggle } from '../components/ui';

export interface LoginPageProps {
  storeName?: string;
  onSuccess: () => void;
}

export function LoginPage({ storeName, onSuccess }: LoginPageProps) {
  const setSession = useAppStore((s) => s.setSession);
  const addToast = useAppStore((s) => s.addToast);

  const [tab, setTab] = useState<'password' | 'pin'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        title: `Shift siap — Halo, ${res.user.full_name}`,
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
      {/* Left showcase column */}
      <div className="hidden lg:flex lg:col-span-5 xl:col-span-6 relative overflow-hidden bg-gradient-to-br from-[#0f766e] via-[#115e59] to-[#042f2e] text-white p-10 xl:p-14 flex-col justify-between">
        <div
          className="pointer-events-none absolute -top-24 -right-24 h-80 w-80 rounded-full bg-[#2dd4bf]/15 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-32 -left-20 h-96 w-96 rounded-full bg-[#14b8a6]/20 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative z-10 flex items-center gap-3">
          <BrandLogo size={42} />
          <div>
            <div className="text-xl font-extrabold tracking-tight">TokoLoka</div>
            <div className="text-xs text-teal-100/80">Kasir POS & Manajemen Toko Offline</div>
          </div>
        </div>

        <div className="relative z-10 max-w-lg space-y-6">
          <h2 className="text-3xl xl:text-4xl font-extrabold leading-tight tracking-tight">
            Kasir cepat, stok akurat, <span className="text-teal-300">100% milik Anda</span> di
            komputer lokal.
          </h2>
          <p className="text-sm xl:text-base text-teal-50/85 leading-relaxed">
            Tanpa biaya langganan bulanan dan tetap berjalan mulus saat internet mati. Dirancang
            khusus untuk toko kelontong, sembako, pertanian, bangunan, dan UMKM Indonesia.
          </p>

          <ul className="grid gap-3 pt-2 text-sm text-teal-50/90">
            {[
              { icon: WifiOff, text: 'Berjalan 100% offline dengan SQLite WAL tahan listrik padam' },
              { icon: Smartphone, text: 'Ubah HP Android/iPhone jadi scanner barcode via WiFi lokal' },
              { icon: FileSpreadsheet, text: 'Import & export Excel rapi dengan rumus otomatis' },
              { icon: ShieldCheck, text: 'Enkripsi Argon2id, PIN supervisor, audit log & backup ZIP' },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.text} className="flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/12 text-teal-200">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span>{item.text}</span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="relative z-10 text-xs text-teal-100/70">
          TokoLoka v1.0 • Data tersimpan aman di komputer Anda
        </div>
      </div>

      {/* Right login form */}
      <div className="lg:col-span-7 xl:col-span-6 flex flex-col">
        <div className="flex items-center justify-between p-4 sm:px-8">
          <div className="lg:hidden">
            <BrandLogo size={34} showText subtitle="POS Retail Offline" />
          </div>
          <div className="ml-auto">
            <ThemeToggle variant="icon" />
          </div>
        </div>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-md space-y-5">
            <div className="text-center lg:text-left">
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--brand)]">
                {storeName || 'TokoLoka POS'}
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold text-[var(--ink)] tracking-tight">
                Masuk ke Kasir
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">
                Gunakan akun Anda atau ketuk PIN cepat kasir untuk mulai shift.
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
                    id: 'password',
                    label: 'Username & Sandi',
                    icon: <UserIcon className="h-4 w-4" aria-hidden="true" />,
                  },
                  {
                    id: 'pin',
                    label: 'PIN Cepat Kasir',
                    icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
                  },
                ]}
                className="mb-5 grid grid-cols-2"
              />

              {tab === 'password' ? (
                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                  <Input
                    label="Username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Contoh: admin"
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
                    placeholder="Masukkan kata sandi"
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

                  <Button type="submit" size="lg" loading={loading} className="w-full">
                    Masuk Sekarang
                  </Button>
                </form>
              ) : (
                <div className="py-1">
                  <PinPad
                    value={pin}
                    onChange={(val) => {
                      setPin(val);
                      if (error) setError(null);
                    }}
                    onSubmit={handlePinSubmit}
                    disabled={loading}
                    label="Ketuk 4–6 Digit PIN Kasir"
                    error={error ?? undefined}
                  />
                </div>
              )}
            </Card>
          </div>
        </main>
      </div>
    </div>
  );
}
