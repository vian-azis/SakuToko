import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  Sparkles,
  Store,
  UserCheck,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import { BrandLogo, Button, Card, Input, Textarea, ThemeToggle } from '../components/ui';
import type { NavRoute } from '../types';

export interface OnboardingPageProps {
  onComplete: (nextRoute: NavRoute) => void;
  portableMode?: boolean;
  dataDir?: string;
}

type StartMode = 'demo' | 'excel' | 'manual';

export function OnboardingPage({ onComplete, portableMode, dataDir }: OnboardingPageProps) {
  const setSession = useAppStore((s) => s.setSession);
  const addToast = useAppStore((s) => s.addToast);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Store profile
  const [storeName, setStoreName] = useState('Toko Berkah Makmur');
  const [tagline, setTagline] = useState('Belanja Hemat, Lengkap & Ramah');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');

  // Step 2: Owner account + PIN
  const [ownerName, setOwnerName] = useState('');
  const [ownerUsername, setOwnerUsername] = useState('admin');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerPin, setOwnerPin] = useState('');

  // Step 3: Quick start mode (default to empty store, NOT demo data)
  const [startMode, setStartMode] = useState<StartMode>('manual');

  const canProceedStep1 = storeName.trim().length >= 2;
  const canProceedStep2 =
    ownerName.trim().length >= 2 &&
    ownerUsername.trim().length >= 3 &&
    ownerPassword.length >= 6 &&
    (ownerPin === '' || /^\d{4,6}$/.test(ownerPin));

  const handleFinish = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.onboarding.setup({
        store_name: storeName.trim(),
        tagline: tagline.trim(),
        address: address.trim(),
        phone: phone.trim(),
        owner_name: ownerName.trim(),
        owner_username: ownerUsername.trim().toLowerCase(),
        owner_password: ownerPassword,
        owner_pin: ownerPin.trim() || undefined,
        seed_demo: startMode === 'demo',
      });

      if (res.token) {
        setSession(res.token, res.user, true);
      } else {
        setSession('tauri-local', res.user, true);
      }

      addToast({
        title: 'Persiapan selesai',
        description:
          startMode === 'demo'
            ? 'Data contoh berhasil dimuat.'
            : 'Profil toko dan akun pemilik tersimpan.',
        tone: 'success',
      });

      if (startMode === 'excel') onComplete('excel');
      else if (startMode === 'manual') onComplete('products');
      else onComplete('dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyelesaikan persiapan awal.');
    } finally {
      setSubmitting(false);
    }
  };

  const steps = [
    { num: 1, title: 'Profil Toko', icon: Store },
    { num: 2, title: 'Akun Pemilik', icon: UserCheck },
    { num: 3, title: 'Data Awal', icon: Sparkles },
  ] as const;

  return (
    <div className="min-h-dvh bg-[var(--bg)] flex flex-col">
      <header className="flex items-center justify-between px-4 sm:px-8 h-16 border-b border-[var(--border)] bg-[var(--surface)]">
        <BrandLogo size={34} showText subtitle="Persiapan Awal" />
        <ThemeToggle variant="icon" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-2xl">
          {/* Stepper */}
          <ol className="grid grid-cols-3 gap-2 sm:gap-3 mb-6" aria-label="Tahapan persiapan awal">
            {steps.map((item) => {
              const Icon = item.icon;
              const active = step === item.num;
              const done = step > item.num;
              return (
                <li
                  key={item.num}
                  className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                    active
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : done
                        ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)]'
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      active
                        ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                        : done
                          ? 'bg-[var(--success)] text-[var(--success-ink)]'
                          : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
                    }`}
                    aria-hidden="true"
                  >
                    {done ? <CheckCircle2 className="h-4.5 w-4.5" /> : <Icon className="h-4 w-4" />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider opacity-80">
                      Langkah {item.num}
                    </div>
                    <div className="text-xs sm:text-sm font-bold truncate">{item.title}</div>
                  </div>
                </li>
              );
            })}
          </ol>

          <Card padding="lg" className="shadow-[var(--shadow-sm)]">
            {step === 1 && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (canProceedStep1) setStep(2);
                }}
                className="space-y-4"
              >
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Profil Toko
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Ditampilkan di struk dan laporan.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 pt-1">
                  <Input
                    label="Nama Toko"
                    required
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Toko Jaya Makmur"
                    autoFocus
                  />
                  <Input
                    label="Slogan (Opsional)"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="Murah & Lengkap"
                  />
                </div>
                <Input
                  label="No. Telepon / WA"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0812-3456-7890"
                />
                <Textarea
                  label="Alamat"
                  rows={2}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Jl. Pasar Baru No. 12"
                />

                {dataDir && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs text-[var(--ink-muted)]">
                    <Database className="h-4 w-4 text-[var(--brand)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--ink)]">
                        {portableMode ? 'Penyimpanan Portable:' : 'Penyimpanan:'}
                      </span>{' '}
                      <span className="font-mono break-all">{dataDir}</span>
                    </div>
                  </div>
                )}

                <div className="flex justify-end pt-2">
                  <Button
                    type="submit"
                    disabled={!canProceedStep1}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Lanjut
                  </Button>
                </div>
              </form>
            )}

            {step === 2 && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (canProceedStep2) setStep(3);
                }}
                className="space-y-4"
              >
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Akun Pemilik
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Akses penuh ke kasir, laporan, dan pengaturan.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 pt-1">
                  <Input
                    label="Nama Pemilik"
                    required
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="Budi Santoso"
                    autoFocus
                  />
                  <Input
                    label="Username"
                    required
                    hint="Min. 3 huruf, tanpa spasi"
                    value={ownerUsername}
                    onChange={(e) => setOwnerUsername(e.target.value.replace(/\s/g, '').toLowerCase())}
                    placeholder="admin"
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <Input
                    label="Kata Sandi"
                    type="password"
                    required
                    hint="Min. 6 karakter"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    placeholder="Masukkan kata sandi"
                    autoComplete="new-password"
                  />
                  <Input
                    label="PIN (Opsional)"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    hint="4-6 digit untuk masuk cepat"
                    value={ownerPin}
                    onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    error={
                      ownerPin.length > 0 && ownerPin.length < 4
                        ? 'PIN harus 4 sampai 6 digit angka.'
                        : undefined
                    }
                  />
                </div>

                <div className="flex items-center justify-between pt-2">
                  <Button
                    variant="secondary"
                    onClick={() => setStep(1)}
                    leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                  >
                    Kembali
                  </Button>
                  <Button
                    type="submit"
                    disabled={!canProceedStep2}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Lanjut
                  </Button>
                </div>
              </form>
            )}

            {step === 3 && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Data Awal
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Bisa diubah atau import Excel kapan saja nanti.
                  </p>
                </div>

                <div className="space-y-4 pt-1" role="radiogroup" aria-label="Pilih data awal">
                  <div className="grid gap-3">
                    {[
                      {
                        id: 'manual' as const,
                        title: 'Mulai Kosong',
                        desc: 'Langsung mulai dengan data toko Anda sendiri.',
                        icon: Store,
                      },
                      {
                        id: 'excel' as const,
                        title: 'Import Excel / CSV',
                        desc: 'Unggah daftar barang yang sudah Anda punya dari Excel.',
                        icon: FileSpreadsheet,
                      },
                    ].map((opt) => {
                      const Icon = opt.icon;
                      const active = startMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setStartMode(opt.id)}
                          className={`flex items-start gap-3.5 rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                            active
                              ? 'border-[var(--brand)] bg-[var(--brand-soft)] shadow-xs'
                              : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-muted)]/60'
                          }`}
                        >
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                              active
                                ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                                : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
                            }`}
                            aria-hidden="true"
                          >
                            <Icon className="h-5 w-5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="text-sm font-bold text-[var(--ink)]">{opt.title}</span>
                            <p className="mt-0.5 text-xs text-[var(--ink-muted)] leading-relaxed">
                              {opt.desc}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <hr className="border-t border-[var(--border)]" />

                  <div className="space-y-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={startMode === 'demo'}
                      onClick={() => setStartMode('demo')}
                      className={`flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                        startMode === 'demo'
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)] shadow-xs'
                          : 'border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/40 hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          startMode === 'demo'
                            ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                            : 'bg-[var(--surface)] text-[var(--ink-muted)]'
                        }`}
                        aria-hidden="true"
                      >
                        <Sparkles className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="text-sm font-bold text-[var(--ink)]">
                          Muat Data Contoh (Untuk Coba-Coba)
                        </span>
                        <p className="mt-0.5 text-xs text-[var(--ink-muted)] leading-relaxed">
                          Mengisi contoh barang dan transaksi sementara. Untuk membersihkan data
                          contoh dan mulai dari nol lagi, uninstall aplikasi lalu centang opsi
                          bersihkan data (atau hapus isi folder penyimpanan data).
                        </p>
                      </div>
                    </button>
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-4 py-2.5 text-sm font-medium text-[var(--danger)]"
                  >
                    {error}
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <Button
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => setStep(2)}
                    leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                  >
                    Kembali
                  </Button>
                  <Button
                    size="lg"
                    loading={submitting}
                    onClick={handleFinish}
                    rightIcon={<CheckCircle2 className="h-4.5 w-4.5" aria-hidden="true" />}
                  >
                    Selesai
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </main>
    </div>
  );
}
