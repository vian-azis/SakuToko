import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Maximize2,
  Minimize2,
  QrCode,
  ShoppingBag,
  Sparkles,
  Tag,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { api, resolveMediaUrl, useRealtimeEvents } from '../lib/api';
import { useAppStore } from '../lib/store';
import {
  createIdleDisplaySnapshot,
  readLastCustomerDisplaySnapshot,
  subscribeCustomerDisplay,
  type CustomerDisplaySnapshot,
} from '../lib/display';
import { formatNumber, formatRupiah } from '../lib/format';
import { BrandLogo, ThemeToggle } from '../components/ui';
import type { RealtimeEvent } from '../types';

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
        store_logo_path: storeFromApp?.logo_path,
      })
    );
  });
  const [fallbackStoreName, setFallbackStoreName] = useState<string>('TokoLoka');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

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

  // Same-PC live updates via BroadcastChannel + localStorage storage event
  useEffect(() => {
    return subscribeCustomerDisplay((next) => {
      setSnapshot(next);
    });
  }, []);

  // Secondary tablet/phone live updates over Local WiFi WebSocket
  const urlToken = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const searchToken = new URLSearchParams(window.location.search).get('token');
    if (searchToken) return searchToken;
    const hashQuery = window.location.hash.split('?')[1];
    return hashQuery ? new URLSearchParams(hashQuery).get('token') : null;
  }, []);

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

  const displayName = snapshot.store_name || storeFromApp?.name || fallbackStoreName || 'TokoLoka';
  const displayTagline =
    snapshot.store_tagline || storeFromApp?.tagline || 'Belanja Nyaman, Hemat & Terpercaya';
  const logoUrl = resolveMediaUrl(snapshot.store_logo_path ?? storeFromApp?.logo_path ?? null);
  const itemCount = snapshot.items.reduce((sum, item) => sum + item.qty, 0);

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--bg)] text-[var(--ink)] select-none">
      {/* Top retail display bar */}
      <header className="flex items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--surface)] px-5 sm:px-8 h-20 shrink-0 shadow-[var(--shadow-xs)]">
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
          <div className="hidden sm:block text-right">
            <div className="text-xl font-extrabold tracking-tight text-[var(--ink)] tabular-nums leading-none">
              {clock.time}
            </div>
            <div className="text-xs text-[var(--ink-muted)] mt-1">{clock.date}</div>
          </div>

          <span
            className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-muted)]"
            title={wsConnected ? 'Terhubung ke WiFi Realtime' : 'Mode Layar Lokal BroadcastChannel'}
          >
            <Wifi
              className={`h-3.5 w-3.5 ${wsConnected ? 'text-[var(--success)]' : 'text-[var(--brand)]'}`}
              aria-hidden="true"
            />
            {wsConnected ? 'Live WiFi' : 'Layar Lokal'}
          </span>

          <ThemeToggle variant="icon" />

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Keluar layar penuh' : 'Tampilkan layar penuh'}
            title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4.5 w-4.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4.5 w-4.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0">
        {snapshot.mode === 'paid' ? (
          <div className="flex-1 flex items-center justify-center p-6 sm:p-10">
            <div className="w-full max-w-3xl rounded-3xl border border-[var(--success)]/35 bg-[var(--surface)] p-8 sm:p-12 shadow-[var(--shadow-md)] text-center space-y-6">
              <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-[var(--success-soft)] text-[var(--success)]">
                <CheckCircle2 className="h-14 w-14" aria-hidden="true" />
              </div>

              <div className="space-y-2">
                <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-[var(--ink)]">
                  Terima Kasih!
                </h2>
                <p className="text-base sm:text-lg text-[var(--ink-muted)]">
                  Pembayaran Anda telah berhasil kami terima. Semoga senang berbelanja di{' '}
                  <strong className="text-[var(--ink)]">{displayName}</strong>.
                </p>
                {snapshot.invoice_no && (
                  <p className="font-mono text-sm text-[var(--ink-subtle)]">
                    No. Struk: {snapshot.invoice_no}
                  </p>
                )}
              </div>

              <div className="grid sm:grid-cols-3 gap-4 pt-2">
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-5">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Total Belanja
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiah(snapshot.grand_total)}
                  </div>
                </div>
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-5">
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Dibayar
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-extrabold text-[var(--brand)] tabular-nums">
                    {formatRupiah(snapshot.paid_total ?? snapshot.grand_total)}
                  </div>
                </div>
                <div className="rounded-2xl border border-[var(--success)]/40 bg-[var(--success-soft)] p-5">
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
            {/* Items List */}
            <section
              aria-label="Daftar belanja"
              className="lg:col-span-8 flex flex-col p-4 sm:p-6 min-h-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
                    <ShoppingBag className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-lg font-extrabold text-[var(--ink)]">Daftar Belanja Anda</h2>
                    <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                      {snapshot.items.length} jenis barang • {formatNumber(itemCount)} total qty
                    </p>
                  </div>
                </div>

                {snapshot.customer_name && (
                  <div className="inline-flex items-center gap-2 rounded-full border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-3.5 py-1.5 text-xs font-bold text-[var(--brand)]">
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{snapshot.customer_name}</span>
                    {typeof snapshot.customer_points === 'number' && (
                      <span className="rounded-full bg-[var(--brand)] px-2 py-0.5 text-[10px] text-[var(--brand-ink)] tabular-nums">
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
                      <th>Barang</th>
                      <th className="text-center">Qty</th>
                      <th className="text-right">Harga</th>
                      <th className="text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.items.map((item, idx) => (
                      <tr key={`${item.name}-${idx}`}>
                        <td>
                          <div className="text-base font-bold text-[var(--ink)] leading-snug">
                            {item.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-subtle)]">
                            <span>Satuan: {item.unit_name}</span>
                            {item.tier_applied && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--success)]">
                                <Tag className="h-3 w-3" aria-hidden="true" />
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
                        <td className="text-center text-base font-extrabold text-[var(--brand)] tabular-nums whitespace-nowrap">
                          {formatNumber(item.qty)}
                        </td>
                        <td className="text-right text-sm font-medium text-[var(--ink-muted)] tabular-nums whitespace-nowrap">
                          {formatRupiah(item.unit_price)}
                        </td>
                        <td className="text-right text-base sm:text-lg font-extrabold text-[var(--ink)] tabular-nums whitespace-nowrap">
                          {formatRupiah(item.line_total)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Grand Total Panel */}
            <aside className="lg:col-span-4 border-t lg:border-t-0 lg:border-l border-[var(--border)] bg-[var(--surface)] p-5 sm:p-7 flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                  Ringkasan Pembayaran
                </h2>
                <div className="space-y-2.5 text-base">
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
                        − {formatRupiah(snapshot.discount_total)}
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
                </div>

                <div className="rounded-3xl bg-gradient-to-br from-[#0f766e] to-[#042f2e] text-white p-6 shadow-[var(--shadow-md)]">
                  <div className="text-xs font-bold uppercase tracking-widest text-teal-200">
                    Total Belanja
                  </div>
                  <div className="mt-2 text-3xl sm:text-5xl font-extrabold tracking-tight tabular-nums leading-none break-words">
                    {formatRupiah(snapshot.grand_total)}
                  </div>
                  {snapshot.cashier_name && (
                    <div className="mt-4 pt-3 border-t border-white/15 text-xs text-teal-100/85">
                      Dilayani oleh: <strong>{snapshot.cashier_name}</strong>
                    </div>
                  )}
                </div>
              </div>

              {(snapshot.qris_text || storeFromApp?.receipt_qr_text || snapshot.promo_text) && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)] p-4 flex items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
                    <QrCode className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 text-xs text-[var(--ink-muted)]">
                    <div className="font-bold text-[var(--ink)]">
                      {snapshot.promo_text || 'Tersedia Pembayaran Tunai, Transfer & QRIS'}
                    </div>
                    <div className="truncate mt-0.5">
                      {snapshot.qris_text || storeFromApp?.receipt_qr_text || 'Tanyakan kasir untuk QRIS'}
                    </div>
                  </div>
                </div>
              )}
            </aside>
          </div>
        ) : (
          /* Idle Welcome Screen */
          <div className="flex-1 flex items-center justify-center p-6 sm:p-10 relative overflow-hidden">
            <div
              className="pointer-events-none absolute -top-28 -right-28 h-96 w-96 rounded-full bg-[var(--brand)]/10 blur-3xl"
              aria-hidden="true"
            />
            <div
              className="pointer-events-none absolute -bottom-28 -left-24 h-96 w-96 rounded-full bg-[var(--brand)]/8 blur-3xl"
              aria-hidden="true"
            />

            <div className="relative z-10 max-w-2xl text-center space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-[var(--brand)]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Selamat Datang
              </div>

              <h2 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-[var(--ink)] leading-tight">
                {displayName}
              </h2>
              <p className="text-lg sm:text-xl text-[var(--ink-muted)] max-w-xl mx-auto">
                {displayTagline}
              </p>

              <div className="inline-flex flex-col items-center rounded-3xl border border-[var(--border)] bg-[var(--surface)] px-10 py-6 shadow-[var(--shadow-sm)]">
                <div className="text-4xl sm:text-6xl font-extrabold tracking-tight text-[var(--brand)] tabular-nums leading-none">
                  {clock.time}
                </div>
                <div className="mt-2 text-sm sm:text-base font-medium text-[var(--ink-muted)]">
                  {clock.date}
                </div>
              </div>

              <p className="text-sm text-[var(--ink-subtle)]">
                {snapshot.promo_text ||
                  'Menerima pembayaran Tunai, Transfer Bank, dan QRIS. Kasir segera melayani Anda.'}
              </p>
            </div>
          </div>
        )}
      </main>

      {/* Subtle footer */}
      <footer className="border-t border-[var(--border)] bg-[var(--surface)] px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-subtle)] shrink-0">
        <span>{snapshot.promo_text || 'Terima kasih telah berbelanja! Periksa kembali barang & struk Anda.'}</span>
        <span>Didukung oleh TokoLoka POS</span>
      </footer>
    </div>
  );
}
