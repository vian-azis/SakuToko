import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  ShieldCheck,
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

  // Step 3: Quick start mode
  const [startMode, setStartMode] = useState<StartMode>('demo');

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
        title: 'TokoLoka siap digunakan!',
        description:
          startMode === 'demo'
            ? 'Data contoh toko Indonesia berhasil dimuat.'
            : 'Profil toko dan akun pemilik berhasil disimpan.',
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
    { num: 3, title: 'Mulai Cepat', icon: Sparkles },
  ] as const;

  return (
    <div className="min-h-dvh bg-[var(--bg)] flex flex-col">
      <header className="flex items-center justify-between px-4 sm:px-8 h-16 border-b border-[var(--border)] bg-[var(--surface)]">
        <BrandLogo size={34} showText subtitle="Setup Pertama — Kurang dari 60 Detik" />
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
                          ? 'bg-[var(--success)] text-white'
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
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Selamat datang di TokoLoka
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Mari kenali toko Anda. Informasi ini akan muncul di struk kasir dan laporan.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 pt-1">
                  <Input
                    label="Nama Toko"
                    required
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Contoh: Toko Jaya Makmur"
                    autoFocus
                  />
                  <Input
                    label="Slogan / Tagline"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    placeholder="Contoh: Murah, Lengkap & Terpercaya"
                  />
                </div>
                <Input
                  label="Nomor Telepon / WhatsApp Toko"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Contoh: 0812-3456-7890"
                />
                <Textarea
                  label="Alamat Toko"
                  rows={2}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Contoh: Jl. Pasar Baru No. 12, Kec. Sukamaju"
                />

                {dataDir && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs text-[var(--ink-muted)]">
                    <Database className="h-4 w-4 text-[var(--brand)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--ink)]">
                        {portableMode ? 'Mode Portable Aktif:' : 'Penyimpanan Lokal Aman:'}
                      </span>{' '}
                      <span className="font-mono break-all">{dataDir}</span>
                    </div>
                  </div>
                )}

                <div className="flex justify-end pt-2">
                  <Button
                    disabled={!canProceedStep1}
                    onClick={() => setStep(2)}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Lanjut ke Akun Pemilik
                  </Button>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Buat Akun Pemilik Toko
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Akun ini memiliki akses penuh ke laporan laba rugi, pengaturan, dan backup data.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 pt-1">
                  <Input
                    label="Nama Lengkap Pemilik"
                    required
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="Contoh: Budi Santoso"
                    autoFocus
                  />
                  <Input
                    label="Username Login"
                    required
                    hint="Huruf kecil tanpa spasi (min. 3 karakter)"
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
                    hint="Minimal 6 karakter"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    placeholder="Buat kata sandi aman"
                    autoComplete="new-password"
                  />
                  <Input
                    label="PIN Cepat & Otorisasi (Opsional)"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    hint="4–6 digit angka untuk login cepat / void"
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

                <div className="flex items-center gap-2 rounded-xl bg-[var(--brand-soft)] px-3.5 py-2.5 text-xs text-[var(--brand)]">
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Kata sandi & PIN dienkripsi secara lokal dengan <strong>Argon2id</strong> — tidak
                    pernah dikirim ke internet.
                  </span>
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
                    disabled={!canProceedStep2}
                    onClick={() => setStep(3)}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Lanjut Pilih Cara Mulai
                  </Button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tracking-tight">
                    Bagaimana Anda ingin mulai?
                  </h1>
                  <p className="mt-1 text-sm text-[var(--ink-muted)]">
                    Pilih opsi paling nyaman. Anda tetap bisa mengubah atau mengimpor Excel kapan saja.
                  </p>
                </div>

                <div className="grid gap-3 pt-1" role="radiogroup" aria-label="Pilih cara memulai">
                  {[
                    {
                      id: 'demo' as const,
                      title: 'Muat Data Contoh Toko (Direkomendasikan untuk mencoba)',
                      desc: 'Langsung terisi contoh produk sembako/pertanian Indonesia, kategori, suplier, pelanggan, dan beberapa riwayat transaksi agar semua fitur langsung terlihat.',
                      icon: Sparkles,
                      badge: 'Tercepat',
                    },
                    {
                      id: 'excel' as const,
                      title: 'Import Data dari Excel / CSV',
                      desc: 'Cocok jika Anda sudah punya daftar barang dari toko lama atau ingin menggunakan template Excel TokoLoka.',
                      icon: FileSpreadsheet,
                    },
                    {
                      id: 'manual' as const,
                      title: 'Mulai Bersih & Input Manual',
                      desc: 'Database kosong tanpa data contoh. Langsung tambah produk pertama Anda satu per satu atau lewat scanner barcode.',
                      icon: Store,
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
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-[var(--ink)]">{opt.title}</span>
                            {opt.badge && (
                              <span className="rounded-full bg-[var(--brand)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-ink)]">
                                {opt.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                            {opt.desc}
                          </p>
                        </div>
                      </button>
                    );
                  })}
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
                    Selesai & Buka TokoLoka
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
