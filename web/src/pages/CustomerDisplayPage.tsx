import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Landmark,
  Maximize2,
  Minimize2,
  QrCode,
  ShoppingBag,
  Tag,
  UserCheck,
} from 'lucide-react';
import { api, resolveMediaUrl, useRealtimeEvents } from '../lib/api';
import { useAppStore } from '../lib/store';
import {
  createIdleDisplaySnapshot,
  readLastCustomerDisplaySnapshot,
  subscribeCustomerDisplay,
  type CustomerDisplayBankAccount,
  type CustomerDisplaySnapshot,
} from '../lib/display';
import { formatNumber, formatRupiah } from '../lib/format';
import { BrandLogo, ThemeToggle } from '../components/ui';
import type { DisplayPaymentInfo, RealtimeEvent } from '../types';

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

function isDisplaySnapshot(value: unknown): value is CustomerDisplaySnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CustomerDisplaySnapshot>;
  return (
    (candidate.mode === 'idle' || candidate.mode === 'cart' || candidate.mode === 'paid') &&
    Array.isArray(candidate.items)
  );
}

export default function CustomerDisplayPage() {
  const storeFromApp = useAppStore((s) => s.store);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const clock = useIndonesianClock();

  const [snapshot, setSnapshot] = useState<CustomerDisplaySnapshot>(() => {
    return (
      readLastCustomerDisplaySnapshot() ??
      createIdleDisplaySnapshot({
        store_name: storeFromApp?.name,
        store_tagline: storeFromApp?.tagline,
        storeTagline: storeFromApp?.tagline,
        store_logo_path: storeFromApp?.logo_path,
        logoPath: storeFromApp?.logo_path ?? null,
        qris_text: storeFromApp?.qris_text,
        qrisText: storeFromApp?.qris_text ?? null,
        qrisImagePath: storeFromApp?.qris_image_path ?? null,
      })
    );
  });
  const [fallbackStoreName, setFallbackStoreName] = useState<string>('SakuToko');
  const [paymentInfo, setPaymentInfo] = useState<DisplayPaymentInfo | null>(null);
  const [generatedQrisUrl, setGeneratedQrisUrl] = useState<string>('');
  const [selectedPayTab, setSelectedPayTab] = useState<'QRIS' | 'TRANSFER'>('QRIS');
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Secondary tablet/phone display token from URL (?token=...)
  const urlToken = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const searchToken = new URLSearchParams(window.location.search).get('token');
    if (searchToken) return searchToken;
    const hashQuery = window.location.hash.split('?')[1];
    return hashQuery ? new URLSearchParams(hashQuery).get('token') : null;
  }, []);

  // Fetch public store name if opened standalone without local snapshot
  useEffect(() => {
    let active = true;
    api
      .health()
      .then((h) => {
        if (active && h.store_name) setFallbackStoreName(h.store_name);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Fetch public display payment info (QRIS image, QR text, active store bank accounts)
  useEffect(() => {
    let active = true;
    const fetchInfo = () => {
      api.wifi
        .displayPaymentInfo(urlToken)
        .then((info) => {
          if (active) setPaymentInfo(info);
        })
        .catch(() => undefined);
    };
    fetchInfo();
    const interval = setInterval(fetchInfo, 60_000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [urlToken, wsConnected]);

  // Same-PC live updates via BroadcastChannel + localStorage storage event
  useEffect(() => {
    return subscribeCustomerDisplay((next) => {
      setSnapshot(next);
    });
  }, []);

  // Secondary tablet/phone live updates over Local WiFi WebSocket
  useRealtimeEvents(
    (ev: RealtimeEvent) => {
      if (ev.event === 'display_cart_updated') {
        const candidate = (ev.snapshot ?? ev.payload ?? ev) as unknown;
        if (isDisplaySnapshot(candidate)) {
          setSnapshot(candidate);
        }
      }
    },
    { enabled: Boolean(urlToken), tokenOverride: urlToken },
  );

  // Track fullscreen status
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on restricted browsers
    }
  };

  // Merge store branding & payment info from snapshot, API, and store cache
  const displayName =
    snapshot.store_name || paymentInfo?.store_name || storeFromApp?.name || fallbackStoreName || 'SakuToko';
  const displayTagline =
    snapshot.storeTagline ||
    snapshot.store_tagline ||
    paymentInfo?.store_tagline ||
    storeFromApp?.tagline ||
    'Belanja Nyaman, Hemat & Terpercaya';
  const logoUrl = resolveMediaUrl(
    snapshot.logoPath ??
      snapshot.store_logo_path ??
      paymentInfo?.logo_path ??
      storeFromApp?.logo_path ??
      null,
  );

  const qrisImageUrl = resolveMediaUrl(
    snapshot.qrisImagePath ??
      paymentInfo?.qris_image_path ??
      storeFromApp?.qris_image_path ??
      null,
  );
  const qrisText = (
    snapshot.qrisText ??
    snapshot.qris_text ??
    paymentInfo?.qris_text ??
    storeFromApp?.qris_text ??
    ''
  ).trim();

  // Generate high-res fallback QR code from qrisText when no uploaded QRIS image exists
  useEffect(() => {
    if (qrisImageUrl || !qrisText) {
      setGeneratedQrisUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(qrisText, { width: 560, margin: 2 })
      .then((url) => {
        if (active) setGeneratedQrisUrl(url);
      })
      .catch(() => {
        if (active) setGeneratedQrisUrl('');
      });
    return () => {
      active = false;
    };
  }, [qrisImageUrl, qrisText]);

  const effectiveQrisSrc = qrisImageUrl || generatedQrisUrl || null;

  const bankAccounts: CustomerDisplayBankAccount[] = useMemo(() => {
    if (snapshot.bankAccounts && snapshot.bankAccounts.length > 0) {
      return snapshot.bankAccounts;
    }
    if (paymentInfo?.bank_accounts && paymentInfo.bank_accounts.length > 0) {
      return paymentInfo.bank_accounts.map((a) => ({
        id: a.id,
        bank_name: a.bank_name,
        account_number: a.account_number,
        account_holder: a.account_holder,
        notes: a.notes || undefined,
        is_default: a.is_default,
      }));
    }
    return [];
  }, [snapshot.bankAccounts, paymentInfo?.bank_accounts]);

  const hasQris = Boolean(effectiveQrisSrc);
  const hasBankAccounts = bankAccounts.length > 0;
  const hasPaymentInfo = hasQris || hasBankAccounts;

  // Keep selected tab & selected bank valid as data arrives
  useEffect(() => {
    if (selectedPayTab === 'QRIS' && !hasQris && hasBankAccounts) {
      setSelectedPayTab('TRANSFER');
    } else if (selectedPayTab === 'TRANSFER' && !hasBankAccounts && hasQris) {
      setSelectedPayTab('QRIS');
    }
  }, [selectedPayTab, hasQris, hasBankAccounts]);

  useEffect(() => {
    if (bankAccounts.length === 0) {
      if (selectedBankId) setSelectedBankId('');
      return;
    }
    if (!selectedBankId || !bankAccounts.some((a) => a.id === selectedBankId)) {
      const def = bankAccounts.find((a) => a.is_default) ?? bankAccounts[0];
      if (def) setSelectedBankId(def.id);
    }
  }, [bankAccounts, selectedBankId]);

  // Sync automatically whenever cashier switches checkout payment method / bank account in POS
  const activePayment = snapshot.activePayment ?? null;
  const activePaymentSig = activePayment
    ? `${activePayment.method}|${activePayment.bankAccountId ?? ''}`
    : '';
  const lastSyncedSigRef = useRef<string>('');

  useEffect(() => {
    if (!activePaymentSig || activePaymentSig === lastSyncedSigRef.current) {
      if (!activePaymentSig) lastSyncedSigRef.current = '';
      return;
    }
    lastSyncedSigRef.current = activePaymentSig;
    if (activePayment?.method === 'QRIS' && hasQris) {
      setSelectedPayTab('QRIS');
    } else if (activePayment?.method === 'TRANSFER' && hasBankAccounts) {
      setSelectedPayTab('TRANSFER');
      if (
        activePayment.bankAccountId &&
        bankAccounts.some((a) => a.id === activePayment.bankAccountId)
      ) {
        setSelectedBankId(activePayment.bankAccountId);
      }
    }
  }, [activePaymentSig, activePayment, hasQris, hasBankAccounts, bankAccounts]);

  const selectedBank = useMemo(
    () =>
      bankAccounts.find((a) => a.id === selectedBankId) ??
      bankAccounts.find((a) => a.is_default) ??
      bankAccounts[0] ??
      null,
    [bankAccounts, selectedBankId],
  );

  const isHighlightedCheckout = Boolean(
    snapshot.mode === 'cart' &&
      activePayment &&
      (activePayment.method === 'QRIS' || activePayment.method === 'TRANSFER'),
  );
  const activePayableAmount =
    activePayment && activePayment.payableAmount > 0
      ? activePayment.payableAmount
      : snapshot.grand_total;
  const itemCount = snapshot.items.reduce((sum, item) => sum + item.qty, 0);

  const renderPaymentPanel = (opts: { showTagihanBanner?: boolean; compact?: boolean } = {}) => {
    if (!hasPaymentInfo) return null;
    const activeTab: 'QRIS' | 'TRANSFER' =
      selectedPayTab === 'QRIS' && hasQris
        ? 'QRIS'
        : selectedPayTab === 'TRANSFER' && hasBankAccounts
          ? 'TRANSFER'
          : hasQris
            ? 'QRIS'
            : 'TRANSFER';

    return (
      <section
        aria-label="Info Pembayaran Pelanggan"
        className={`rounded-2xl border bg-[var(--surface)] transition-all ${
          opts.compact ? 'p-4 space-y-2.5' : 'p-5 sm:p-6 space-y-4'
        } ${
          isHighlightedCheckout
            ? 'border-[var(--brand)] ring-2 ring-[var(--brand)]/25'
            : 'border-[var(--border)]'
        }`}
      >
        {/* Header + Method Switcher Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={`${opts.compact ? 'text-sm' : 'text-base'} font-extrabold text-[var(--ink)]`}>
            Pembayaran Non-Tunai
          </h3>

          {hasQris && hasBankAccounts && (
            <div
              role="tablist"
              aria-label="Metode pembayaran non-tunai"
              className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1 gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'QRIS'}
                onClick={() => setSelectedPayTab('QRIS')}
                className={`inline-flex ${
                  opts.compact ? 'min-h-10 px-3 text-xs' : 'min-h-11 px-4 text-sm'
                } items-center gap-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                  activeTab === 'QRIS'
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <QrCode className="h-4 w-4" aria-hidden="true" />
                QRIS Toko
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'TRANSFER'}
                onClick={() => setSelectedPayTab('TRANSFER')}
                className={`inline-flex ${
                  opts.compact ? 'min-h-10 px-3 text-xs' : 'min-h-11 px-4 text-sm'
                } items-center gap-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                  activeTab === 'TRANSFER'
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Landmark className="h-4 w-4" aria-hidden="true" />
                Transfer Bank
              </button>
            </div>
          )}
        </div>

        {/* Prominent Total Tagihan when Cashier is actively on QRIS / Transfer checkout */}
        {opts.showTagihanBanner && activePayableAmount > 0 && (
          <div className="rounded-xl bg-[var(--brand)] text-[var(--brand-ink)] px-5 py-3 flex items-center justify-between gap-3">
            <span className="text-sm font-bold uppercase tracking-wider opacity-90">
              Total Tagihan
            </span>
            <span className="text-3xl sm:text-4xl font-black tracking-tight tabular-nums leading-none">
              {formatRupiah(activePayableAmount)}
            </span>
          </div>
        )}

        {/* TAB CONTENT: QRIS TOKO */}
        {activeTab === 'QRIS' && effectiveQrisSrc && (
          <div className={`flex flex-col items-center text-center ${opts.compact ? 'space-y-2' : 'space-y-3 pt-1'}`}>
            <div
              className={`rounded-2xl bg-white border-2 border-[var(--border-strong)] inline-flex flex-col items-center ${
                opts.compact ? 'p-2.5' : 'p-4'
              }`}
            >
              <img
                src={effectiveQrisSrc}
                alt="Scan QRIS Toko"
                className={`${
                  opts.compact
                    ? 'h-[clamp(210px,31vh,260px)] w-[clamp(210px,31vh,260px)]'
                    : 'h-[clamp(260px,38vh,300px)] w-[clamp(260px,38vh,300px)]'
                } object-contain rounded-lg`}
              />
            </div>
            <p className={`${opts.compact ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'} text-[var(--ink-muted)] max-w-sm`}>
              Pindai QRIS <strong className="text-[var(--ink)]">{displayName}</strong> lewat m-Banking atau e-Wallet Anda.
            </p>
          </div>
        )}

        {/* TAB CONTENT: TRANSFER BANK (High-contrast large account number) */}
        {activeTab === 'TRANSFER' && hasBankAccounts && (
          <div className="space-y-4">
            {bankAccounts.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {bankAccounts.map((acc) => {
                  const active = selectedBank?.id === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setSelectedBankId(acc.id)}
                      className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-bold transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]'
                          : 'border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--ink)] hover:border-[var(--brand)]'
                      }`}
                    >
                      <Landmark className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{acc.bank_name}</span>
                      {acc.is_default && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                            active
                              ? 'bg-white/20 text-current'
                              : 'bg-[var(--brand-soft)] text-[var(--brand)]'
                          }`}
                        >
                          Utama
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {selectedBank && (
              <div className="rounded-2xl bg-[var(--surface-muted)] p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2.5 text-xl sm:text-2xl font-extrabold text-[var(--ink)]">
                    <Landmark className="h-6 w-6 text-[var(--brand)]" aria-hidden="true" />
                    {selectedBank.bank_name}
                  </span>
                  {selectedBank.is_default && (
                    <span className="rounded-full bg-[var(--brand-soft)] px-3 py-1 text-xs font-bold text-[var(--brand)]">
                      Rekening Utama
                    </span>
                  )}
                </div>

                <div className="rounded-xl bg-[var(--surface)] border-2 border-[var(--border-strong)] px-5 py-4">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Nomor Rekening Tujuan
                  </div>
                  <div className="mt-1.5 font-mono text-3xl sm:text-4xl font-black tracking-[0.08em] text-[var(--ink)] select-text break-all leading-tight">
                    {selectedBank.account_number}
                  </div>
                </div>

                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                      Atas Nama
                    </div>
                    <div className="text-xl sm:text-2xl font-extrabold text-[var(--ink)]">
                      {selectedBank.account_holder}
                    </div>
                  </div>
                  {selectedBank.notes && (
                    <div className="text-sm text-[var(--ink-muted)]">{selectedBank.notes}</div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--bg)] text-[var(--ink)] select-none">
      {/* Top retail display bar with the single live clock */}
      <header className="flex items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--surface)] px-5 sm:px-8 h-20 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={displayName}
              className="h-12 w-12 rounded-xl object-cover border border-[var(--border)] shrink-0 bg-white"
            />
          ) : (
            <BrandLogo size={46} />
          )}
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--ink)] truncate">
              {displayName}
            </h1>
            <p className="text-xs sm:text-sm text-[var(--ink-muted)] truncate">{displayTagline}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 sm:gap-5 shrink-0">
          <div className="text-right">
            <div className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--ink)] tabular-nums leading-none">
              {clock.time}
            </div>
            <div className="hidden sm:block text-xs text-[var(--ink-muted)] mt-1">{clock.date}</div>
          </div>

          <ThemeToggle variant="icon" />

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Keluar layar penuh' : 'Tampilkan layar penuh'}
            title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            className="inline-flex h-11 w-11 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0">
        {snapshot.mode === 'paid' ? (
          <div className="flex-1 flex items-center justify-center p-6 sm:p-10">
            <div className="w-full max-w-3xl rounded-3xl border border-[var(--success)]/40 bg-[var(--surface)] p-8 sm:p-12 text-center space-y-6">
              <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-[var(--success-soft)] text-[var(--success)]">
                <CheckCircle2 className="h-14 w-14" aria-hidden="true" />
              </div>

              <div className="space-y-2">
                <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-[var(--ink)]">
                  Terima Kasih!
                </h2>
                <p className="text-lg sm:text-xl text-[var(--ink-muted)]">
                  Pembayaran berhasil diterima. Terima kasih telah berbelanja di{' '}
                  <strong className="text-[var(--ink)]">{displayName}</strong>.
                </p>
                {snapshot.invoice_no && (
                  <p className="font-mono text-base text-[var(--ink-subtle)]">
                    No. Nota: {snapshot.invoice_no}
                  </p>
                )}
              </div>

              <div className="grid sm:grid-cols-3 gap-4 pt-2">
                <div className="rounded-2xl bg-[var(--surface-muted)] p-5">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Total Belanja
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiah(snapshot.grand_total)}
                  </div>
                </div>
                <div className="rounded-2xl bg-[var(--surface-muted)] p-5">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Dibayar
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-[var(--brand)] tabular-nums">
                    {formatRupiah(snapshot.paid_total ?? snapshot.grand_total)}
                  </div>
                </div>
                <div className="rounded-2xl bg-[var(--success-soft)] p-5">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--success)]">
                    Kembalian
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-[var(--success)] tabular-nums">
                    {formatRupiah(snapshot.change_amount ?? 0)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : snapshot.mode === 'cart' && snapshot.items.length > 0 ? (
          <div className="flex-1 grid lg:grid-cols-12 min-h-0">
            {/* Items List (enlarged 18-20px typography for counter legibility) */}
            <section
              aria-label="Daftar belanja"
              className={`${
                hasPaymentInfo ? 'lg:col-span-7' : 'lg:col-span-8'
              } flex flex-col p-5 sm:p-6 min-h-0`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
                    <ShoppingBag className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-xl font-extrabold text-[var(--ink)]">Daftar Belanja</h2>
                    <p className="text-sm text-[var(--ink-muted)] tabular-nums">
                      {snapshot.items.length} jenis barang · {formatNumber(itemCount)} total barang
                    </p>
                  </div>
                </div>

                {snapshot.customer_name && (
                  <div className="inline-flex items-center gap-2 rounded-full border border-[var(--brand)]/35 bg-[var(--brand-soft)] px-4 py-2 text-sm font-bold text-[var(--brand)]">
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{snapshot.customer_name}</span>
                    {typeof snapshot.customer_points === 'number' && (
                      <span className="rounded-full bg-[var(--brand)] px-2.5 py-0.5 text-xs text-[var(--brand-ink)] tabular-nums">
                        {formatNumber(snapshot.customer_points, 0)} poin
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="table-wrapper flex-1 overflow-y-auto">
                <table>
                  <thead>
                    <tr>
                      <th className="text-sm">Barang</th>
                      <th className="text-center text-sm">Jumlah</th>
                      <th className="text-right text-sm">Harga</th>
                      <th className="text-right text-sm">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.items.map((item, idx) => (
                      <tr key={`${item.name}-${idx}`}>
                        <td className="py-3.5">
                          <div className="text-lg sm:text-xl font-bold text-[var(--ink)] leading-snug">
                            {item.name}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--ink-muted)]">
                            <span>Satuan: {item.unit_name}</span>
                            {item.tier_applied && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] px-2.5 py-0.5 text-xs font-bold text-[var(--success)]">
                                <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                                Grosir: {item.tier_applied}
                              </span>
                            )}
                            {(item.discount_amount ?? 0) > 0 && (
                              <span className="font-semibold text-[var(--danger)] tabular-nums">
                                Hemat {formatRupiah(item.discount_amount)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 text-center text-lg sm:text-xl font-extrabold text-[var(--brand)] tabular-nums whitespace-nowrap">
                          {formatNumber(item.qty)}
                        </td>
                        <td className="py-3.5 text-right text-base sm:text-lg font-semibold text-[var(--ink-muted)] tabular-nums whitespace-nowrap">
                          {formatRupiah(item.unit_price)}
                        </td>
                        <td className="py-3.5 text-right text-lg sm:text-xl font-extrabold text-[var(--ink)] tabular-nums whitespace-nowrap">
                          {formatRupiah(item.line_total)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Grand Total & Interactive Customer Payment Panel */}
            <aside
              className={`${
                hasPaymentInfo ? 'lg:col-span-5' : 'lg:col-span-4'
              } border-t lg:border-t-0 lg:border-l border-[var(--border)] bg-[var(--surface-muted)]/40 p-4 sm:p-5 flex flex-col justify-between gap-3 overflow-y-auto`}
            >
              {isHighlightedCheckout ? (
                <>
                  {renderPaymentPanel({ showTagihanBanner: true, compact: true })}

                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-1.5 text-sm">
                    <div className="flex items-center justify-between text-[var(--ink-muted)]">
                      <span>Subtotal</span>
                      <span className="font-semibold text-[var(--ink)] tabular-nums">
                        {formatRupiah(snapshot.subtotal)}
                      </span>
                    </div>
                    {snapshot.discount_total > 0 && (
                      <div className="flex items-center justify-between text-[var(--danger)]">
                        <span>Diskon</span>
                        <span className="font-bold tabular-nums">
                          - {formatRupiah(snapshot.discount_total)}
                        </span>
                      </div>
                    )}
                    {snapshot.tax_amount > 0 && (
                      <div className="flex items-center justify-between text-[var(--ink-muted)]">
                        <span>PPN / Pajak</span>
                        <span className="font-semibold text-[var(--ink)] tabular-nums">
                          {formatRupiah(snapshot.tax_amount)}
                        </span>
                      </div>
                    )}
                    {snapshot.cashier_name && (
                      <div className="pt-1.5 border-t border-[var(--border)] text-xs text-[var(--ink-muted)]">
                        Dilayani oleh: <strong className="text-[var(--ink)]">{snapshot.cashier_name}</strong>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-2xl bg-[var(--brand)] text-[var(--brand-ink)] p-4 sm:p-5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-widest opacity-85">
                        Total Belanja
                      </span>
                      {snapshot.cashier_name && (
                        <span className="text-xs opacity-85 truncate">
                          Kasir: <strong>{snapshot.cashier_name}</strong>
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-3xl sm:text-4xl font-black tracking-tight tabular-nums leading-none break-words">
                      {formatRupiah(snapshot.grand_total)}
                    </div>
                    <div className="mt-3 pt-2.5 border-t border-current/20 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm opacity-90">
                      <span>Subtotal: {formatRupiah(snapshot.subtotal)}</span>
                      {snapshot.discount_total > 0 && (
                        <span>Diskon: -{formatRupiah(snapshot.discount_total)}</span>
                      )}
                      {snapshot.tax_amount > 0 && (
                        <span>PPN: {formatRupiah(snapshot.tax_amount)}</span>
                      )}
                    </div>
                  </div>

                  {renderPaymentPanel({ showTagihanBanner: false, compact: true })}
                </div>
              )}
            </aside>
          </div>
        ) : (
          /* Clean idle welcome screen with single header clock */
          <div className="flex-1 flex items-center justify-center p-6 sm:p-10">
            {hasPaymentInfo ? (
              <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-5 text-center lg:text-left space-y-4">
                  <p className="text-sm font-bold uppercase tracking-widest text-[var(--brand)]">
                    Selamat Datang
                  </p>
                  <h2 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-[var(--ink)] leading-tight">
                    {displayName}
                  </h2>
                  <p className="text-lg sm:text-xl text-[var(--ink-muted)] max-w-xl mx-auto lg:mx-0">
                    {displayTagline}
                  </p>
                  <p className="pt-2 text-base text-[var(--ink-subtle)]">
                    {snapshot.promo_text ||
                      'Menerima pembayaran Tunai, Transfer Bank, dan QRIS. Kasir segera melayani Anda.'}
                  </p>
                </div>

                <div className="lg:col-span-7">
                  {renderPaymentPanel({ showTagihanBanner: false })}
                </div>
              </div>
            ) : (
              <div className="max-w-2xl text-center space-y-5">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt={displayName}
                    className="mx-auto h-20 w-20 rounded-2xl object-cover border border-[var(--border)] bg-white"
                  />
                ) : (
                  <div className="flex justify-center">
                    <BrandLogo size={68} />
                  </div>
                )}

                <p className="text-sm font-bold uppercase tracking-widest text-[var(--brand)]">
                  Selamat Datang
                </p>

                <h2 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-[var(--ink)] leading-tight">
                  {displayName}
                </h2>
                <p className="text-lg sm:text-2xl text-[var(--ink-muted)] max-w-xl mx-auto">
                  {displayTagline}
                </p>

                <p className="pt-2 text-base text-[var(--ink-subtle)]">
                  {snapshot.promo_text ||
                    'Menerima pembayaran Tunai, Transfer Bank, dan QRIS. Kasir segera melayani Anda.'}
                </p>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Subtle footer */}
      <footer className="border-t border-[var(--border)] bg-[var(--surface)] px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-subtle)] shrink-0">
        <span>{snapshot.promo_text || 'Terima kasih telah berbelanja. Periksa kembali barang dan nota Anda.'}</span>
        <span>SakuToko</span>
      </footer>
    </div>
  );
}
