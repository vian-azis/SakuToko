import React, { useRef, useState } from 'react';
import {
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  Package,
  Store,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useAppStore } from '../lib/store';
import { Badge, BrandLogo, Button, Card, Input, Textarea, ThemeToggle } from '../components/ui';
import type { NavRoute } from '../types';

export interface OnboardingPageProps {
  onComplete: (nextRoute: NavRoute) => void;
  portableMode?: boolean;
  dataDir?: string;
}

type StartMode = 'manual' | 'restore' | 'demo';

export function OnboardingPage({ onComplete, portableMode, dataDir }: OnboardingPageProps) {
  const setSession = useAppStore((s) => s.setSession);
  const clearSession = useAppStore((s) => s.clearSession);
  const addToast = useAppStore((s) => s.addToast);

  const [step, setStep] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Store profile + Owner account + PIN
  const [storeName, setStoreName] = useState('');
  const [phone, setPhone] = useState('');
  const [tagline, setTagline] = useState('');
  const [address, setAddress] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerUsername, setOwnerUsername] = useState('admin');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerPin, setOwnerPin] = useState('');

  // Step 2: Start mode (default to empty store, NOT demo data)
  const [startMode, setStartMode] = useState<StartMode>('manual');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const canProceedStep1 =
    storeName.trim().length >= 2 &&
    ownerName.trim().length >= 2 &&
    ownerUsername.trim().length >= 3 &&
    ownerPassword.length >= 6 &&
    (ownerPin === '' || /^\d{4,6}$/.test(ownerPin));

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('File backup harus berformat .zip.');
      return;
    }
    setError(null);
    setRestoreFile(file);
    setStartMode('restore');
  };

  const handleFinish = async () => {
    setError(null);

    if (startMode === 'restore') {
      if (!restoreFile) {
        setError('Pilih file backup (.zip) dari komputer lama terlebih dahulu.');
        return;
      }
      setSubmitting(true);
      try {
        await api.onboarding.restoreBackup(restoreFile);
        clearSession();
        addToast({
          title: 'Data toko berhasil dipulihkan',
          description: 'Silakan masuk menggunakan akun atau PIN toko lama Anda.',
          tone: 'success',
        });
        onComplete('dashboard');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal memulihkan file backup (.zip).');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!canProceedStep1) {
      setStep(1);
      setError('Lengkapi nama toko dan data akun pemilik terlebih dahulu.');
      return;
    }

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

      onComplete('dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyelesaikan persiapan awal.');
    } finally {
      setSubmitting(false);
    }
  };

  const steps = [
    { num: 1, title: 'Toko & Akun Pemilik', icon: Store },
    { num: 2, title: 'Data Awal', icon: Database },
  ] as const;

  return (
    <div className="min-h-dvh bg-[var(--bg)] flex flex-col">
      <header className="flex items-center justify-between px-4 sm:px-8 h-16 border-b border-[var(--border)] bg-[var(--surface)]">
        <BrandLogo size={34} showText subtitle="Persiapan Awal" />
        <ThemeToggle variant="icon" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-2xl">
          {/* Clean 2-Step Stepper */}
          <ol className="grid grid-cols-2 gap-3 mb-5" aria-label="Tahapan persiapan awal">
            {steps.map((item) => {
              const Icon = item.icon;
              const active = step === item.num;
              const done = step > item.num;
              return (
                <li
                  key={item.num}
                  className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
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
                      Langkah {item.num} dari 2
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
                  if (canProceedStep1) {
                    setError(null);
                    setStep(2);
                  }
                }}
                className="space-y-5"
              >
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Siapkan Toko &amp; Akun Pemilik
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Nama toko akan tampil di nota, dan akun pemilik punya akses penuh.
                  </p>
                </div>

                {/* Store Identity */}
                <div className="grid sm:grid-cols-2 gap-4">
                  <Input
                    label="Nama Toko"
                    required
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Contoh: Toko Jaya Makmur"
                    autoFocus
                  />
                  <Input
                    label="No. Telepon / WA (Opsional)"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0812-3456-7890"
                  />
                </div>

                <details className="group">
                  <summary className="text-xs font-semibold text-[var(--brand)] cursor-pointer select-none hover:underline list-none inline-flex items-center gap-1">
                    <span>+ Tambah alamat &amp; slogan untuk struk (opsional)</span>
                  </summary>
                  <div className="mt-3 grid sm:grid-cols-2 gap-3.5">
                    <Input
                      label="Slogan Toko"
                      value={tagline}
                      onChange={(e) => setTagline(e.target.value)}
                      placeholder="Murah & Lengkap"
                    />
                    <Textarea
                      label="Alamat Toko"
                      rows={1}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Jl. Pasar Baru No. 12"
                    />
                  </div>
                </details>

                <hr className="border-t border-[var(--border)]" />

                {/* Owner Account + Recommended 6-digit PIN */}
                <div className="space-y-4">
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Input
                      label="Nama Pemilik"
                      required
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      placeholder="Nama lengkap pemilik"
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
                      placeholder="Minimal 6 karakter"
                      autoComplete="new-password"
                    />
                    <Input
                      label="PIN Masuk Cepat (6 Digit Disarankan)"
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      hint="4-6 digit angka agar masuk kasir lebih cepat"
                      value={ownerPin}
                      onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Contoh: 123456"
                      error={
                        ownerPin.length > 0 && ownerPin.length < 4
                          ? 'PIN harus 4 sampai 6 digit angka.'
                          : undefined
                      }
                    />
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

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStartMode('restore');
                      setStep(2);
                    }}
                    className="inline-flex min-h-10 items-center gap-1.5 text-xs font-semibold text-[var(--brand)] hover:underline cursor-pointer"
                  >
                    <ArchiveRestore className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Pindah dari PC lama? Pulihkan backup (.zip)</span>
                  </button>

                  <Button
                    type="submit"
                    size="lg"
                    disabled={!canProceedStep1}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Lanjut
                  </Button>
                </div>
              </form>
            )}

            {step === 2 && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Pilih Data Awal
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Daftar barang juga bisa ditambah manual atau lewat Excel kapan saja setelah masuk.
                  </p>
                </div>

                <div className="space-y-3.5 pt-1" role="radiogroup" aria-label="Pilih data awal">
                  {/* Option 1: Mulai Kosong (Disarankan) */}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={startMode === 'manual'}
                    onClick={() => {
                      setStartMode('manual');
                      setError(null);
                    }}
                    className={`flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-colors cursor-pointer ${
                      startMode === 'manual'
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-muted)]/60'
                    }`}
                  >
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                        startMode === 'manual'
                          ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                          : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
                      }`}
                      aria-hidden="true"
                    >
                      <Store className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--ink)]">
                          Mulai Kosong (Disarankan)
                        </span>
                        <Badge tone="brand">Disarankan</Badge>
                      </div>
                      <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                        Langsung mulai dengan data toko Anda sendiri. Tambah barang satu per satu, input cepat banyak barang, atau import Excel nanti.
                      </p>
                    </div>
                  </button>

                  {/* Option 2: Pulihkan dari PC Lama (.zip) */}
                  <div
                    className={`rounded-2xl border transition-colors ${
                      startMode === 'restore'
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={startMode === 'restore'}
                      onClick={() => {
                        setStartMode('restore');
                        setError(null);
                      }}
                      className="flex w-full items-start gap-3.5 p-4 text-left cursor-pointer"
                    >
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          startMode === 'restore'
                            ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                            : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]'
                        }`}
                        aria-hidden="true"
                      >
                        <ArchiveRestore className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="text-sm font-bold text-[var(--ink)]">
                          Pulihkan dari PC Lama (.zip)
                        </span>
                        <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                          Pindahkan barang, pelanggan, kasbon, dan riwayat penjualan dari file backup SakuToko (.zip).
                        </p>
                      </div>
                    </button>

                    {startMode === 'restore' && (
                      <div className="px-4 pb-4 pt-1">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".zip,application/zip"
                          onChange={handleFileChange}
                          className="sr-only"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-dashed border-[var(--brand)]/50 bg-[var(--surface)] px-3.5 py-3">
                          <div className="min-w-0 flex-1">
                            {restoreFile ? (
                              <>
                                <p className="text-xs font-bold text-[var(--ink)] truncate">
                                  {restoreFile.name}
                                </p>
                                <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                                  Ukuran: {formatBytes(restoreFile.size)}
                                </p>
                              </>
                            ) : (
                              <p className="text-xs text-[var(--ink-muted)]">
                                Pilih file backup SakuToko (.zip) dari komputer lama Anda.
                              </p>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            leftIcon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => fileInputRef.current?.click()}
                          >
                            {restoreFile ? 'Ganti File' : 'Pilih File (.zip)'}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>

                  <hr className="border-t border-[var(--border)]" />

                  {/* Option 3: Muat Data Contoh */}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={startMode === 'demo'}
                    onClick={() => {
                      setStartMode('demo');
                      setError(null);
                    }}
                    className={`flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-colors cursor-pointer ${
                      startMode === 'demo'
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                        : 'border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/35 hover:bg-[var(--surface-muted)]/70'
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
                      <Package className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="text-sm font-bold text-[var(--ink)]">
                        Muat Data Contoh
                      </span>
                      <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                        Mengisi contoh barang dan transaksi agar bisa langsung mencoba kasir. Data contoh bisa dihapus kapan saja dari Pengaturan &gt; Backup &amp; Pulihkan.
                      </p>
                    </div>
                  </button>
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
                    onClick={() => {
                      setError(null);
                      setStep(1);
                    }}
                    leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                  >
                    Kembali
                  </Button>
                  <Button
                    size="lg"
                    loading={submitting}
                    disabled={startMode === 'restore' && !restoreFile}
                    onClick={() => void handleFinish()}
                    rightIcon={<CheckCircle2 className="h-4.5 w-4.5" aria-hidden="true" />}
                  >
                    {startMode === 'restore'
                      ? 'Pulihkan Backup'
                      : startMode === 'demo'
                        ? 'Muat Contoh & Mulai'
                        : 'Selesai & Mulai'}
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {dataDir && (
            <p
              className="mt-3 text-center text-[11px] text-[var(--ink-subtle)] truncate px-2"
              title={dataDir}
            >
              {portableMode ? 'Penyimpanan portable' : 'Folder data'}: {dataDir}
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
