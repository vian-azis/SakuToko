import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Landmark,
  Maximize2,
  Minimize2,
  Moon,
  QrCode,
  Settings,
  ShoppingBag,
  Sun,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';
import { ApiError, api, resolveMediaUrl, useRealtimeEvents } from '../lib/api';
import { useAppStore } from '../lib/store';
import {
  PAID_SNAPSHOT_TTL_MS,
  createIdleDisplaySnapshot,
  readLastCustomerDisplaySnapshot,
  subscribeCustomerDisplay,
  type CustomerDisplayBankAccount,
  type CustomerDisplaySnapshot,
} from '../lib/display';
import { formatNumber, formatRupiah } from '../lib/format';
import { StoreLogo } from '../components/ui/StoreLogo';
import type { DisplayPaymentInfo, RealtimeEvent } from '../types';

function useIndonesianClock(): { shortTime: string; time: string; date: string } {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  return useMemo(() => {
    const shortTime = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .format(now)
      .replace(/\./g, ':');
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
    return { shortTime, time, date };
  }, [now]);
}

function useScreenWakeLock() {
  const supported =
    typeof navigator !== 'undefined' && typeof navigator.wakeLock?.request === 'function';
  const [active, setActive] = useState(false);
  const sentinelRef = useRef<WakeLockSentinel | null>(null);
  const mountedRef = useRef(true);

  const request = useCallback(async () => {
    if (!supported || typeof document === 'undefined' || document.visibilityState !== 'visible') {
      return;
    }
    if (sentinelRef.current && !sentinelRef.current.released) {
      setActive(true);
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!mountedRef.current) {
        await sentinel.release().catch(() => undefined);
        return;
      }
      sentinelRef.current = sentinel;
      setActive(true);
      const handleRelease = () => {
        if (sentinelRef.current === sentinel) {
          sentinelRef.current = null;
        }
        if (mountedRef.current) {
          setActive(false);
        }
      };
      sentinel.addEventListener('release', handleRelease);
    } catch {
      if (mountedRef.current) {
        setActive(false);
      }
    }
  }, [supported]);

  useEffect(() => {
    mountedRef.current = true;
    if (!supported) return () => undefined;

    void request();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void request();
      }
    };

    const removeGestureListeners = () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };

    const onFirstGesture = () => {
      removeGestureListeners();
      if (!sentinelRef.current || sentinelRef.current.released) {
        void request();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });

    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      removeGestureListeners();
      const current = sentinelRef.current;
      sentinelRef.current = null;
      if (current && !current.released) {
        void current.release().catch(() => undefined);
      }
    };
  }, [supported, request]);

  return { supported, active, request };
}

function isDisplaySnapshot(value: unknown): value is CustomerDisplaySnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CustomerDisplaySnapshot>;
  return (
    (candidate.mode === 'idle' || candidate.mode === 'cart' || candidate.mode === 'paid') &&
    Array.isArray(candidate.items)
  );
}

/**
 * Visually groups pure digit account numbers into 4-digit chunks (e.g. "0812 3456 7890"),
 * while preserving user-formatted strings that already contain spaces or hyphens.
 */
function formatAccountNumberDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{5,}$/.test(trimmed)) {
    return trimmed.replace(/(\d{4})(?=\d)/g, '$1 ');
  }
  return trimmed;
}

export default function CustomerDisplayPage() {
  const storeFromApp = useAppStore((s) => s.store);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  const setTheme = useAppStore((s) => s.setTheme);
  const clock = useIndonesianClock();
  const wakeLock = useScreenWakeLock();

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
  const [tokenInvalid, setTokenInvalid] = useState<boolean>(false);
  const [qrisImgFailed, setQrisImgFailed] = useState<boolean>(false);
  const [generatedQrisUrl, setGeneratedQrisUrl] = useState<string>('');
  const [selectedPayTab, setSelectedPayTab] = useState<'QRIS' | 'TRANSFER'>('QRIS');
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [reconnectGraceElapsed, setReconnectGraceElapsed] = useState<boolean>(false);

  const settingsAreaRef = useRef<HTMLDivElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const cartTableScrollRef = useRef<HTMLDivElement | null>(null);
  const prevCartMetricsRef = useRef<{ count: number; qty: number }>({ count: 0, qty: 0 });

  const fullscreenSupported =
    typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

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

  // Fetch display payment info (QRIS image, QR text, active store bank accounts)
  useEffect(() => {
    let active = true;
    const fetchInfo = () => {
      api.wifi
        .displayPaymentInfo(urlToken)
        .then((info) => {
          if (active) {
            setPaymentInfo(info);
            setTokenInvalid(false);
          }
        })
        .catch((err) => {
          if (!active) return;
          if (err instanceof ApiError && err.status === 401) {
            setTokenInvalid(true);
          }
        });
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
    {
      enabled: Boolean(urlToken),
      tokenOverride: urlToken,
      onAuthRevoked: () => setTokenInvalid(true),
    },
  );

  // 3-second grace period before showing amber "Menyambungkan ulang..." when WiFi WS drops
  useEffect(() => {
    if (!urlToken || wsConnected || tokenInvalid) {
      setReconnectGraceElapsed(false);
      return;
    }
    const timer = setTimeout(() => setReconnectGraceElapsed(true), 3000);
    return () => clearTimeout(timer);
  }, [urlToken, wsConnected, tokenInvalid]);

  // Local 15-second safety auto-reset from paid -> idle (prevents stuck Paid screen if POS disconnects)
  useEffect(() => {
    if (snapshot.mode !== 'paid') return;
    const timer = setTimeout(() => {
      setSnapshot((prev) => {
        if (prev.mode !== 'paid') return prev;
        return createIdleDisplaySnapshot({
          store_name: prev.store_name,
          store_tagline: prev.store_tagline,
          storeTagline: prev.storeTagline,
          store_logo_path: prev.store_logo_path,
          logoPath: prev.logoPath,
          promo_text: prev.promo_text,
          qris_text: prev.qris_text,
          qrisText: prev.qrisText,
          qrisImagePath: prev.qrisImagePath,
          bankAccounts: prev.bankAccounts,
        });
      });
    }, PAID_SNAPSHOT_TTL_MS);
    return () => clearTimeout(timer);
  }, [snapshot.mode, snapshot.updated_at, snapshot.invoice_no]);

  // Track fullscreen status
  useEffect(() => {
    if (!fullscreenSupported) return;
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, [fullscreenSupported]);

  // Close footer staff popover on Escape or outside click
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSettingsOpen(false);
        settingsBtnRef.current?.focus();
      }
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (settingsAreaRef.current && !settingsAreaRef.current.contains(ev.target as Node)) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [settingsOpen]);

  const toggleFullscreen = async () => {
    if (!fullscreenSupported) return;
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
    snapshot.store_name ||
    paymentInfo?.store_name ||
    storeFromApp?.name ||
    fallbackStoreName ||
    'SakuToko';

  // Only show fallback tagline when store profile has not loaded at all; respect intentional empty "" tagline
  const hasStoreProfileLoaded =
    snapshot.storeTagline !== undefined ||
    snapshot.store_tagline !== undefined ||
    paymentInfo !== null ||
    storeFromApp !== null;
  const rawTagline =
    snapshot.storeTagline ??
    snapshot.store_tagline ??
    paymentInfo?.store_tagline ??
    storeFromApp?.tagline;
  const displayTagline = hasStoreProfileLoaded
    ? (rawTagline ?? '').trim()
    : 'Belanja Nyaman, Hemat & Terpercaya';

  const storeLogoPath =
    snapshot.logoPath ||
    snapshot.store_logo_path ||
    paymentInfo?.logo_path ||
    storeFromApp?.logo_path ||
    null;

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

  // Reset QRIS image error flag whenever the source URL changes
  useEffect(() => {
    setQrisImgFailed(false);
  }, [qrisImageUrl]);

  const shouldUseUploadedQris = Boolean(qrisImageUrl && !qrisImgFailed);

  // Generate high-res fallback QR code from qrisText when no uploaded QRIS image exists or image fails to load
  useEffect(() => {
    if (shouldUseUploadedQris || !qrisText) {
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
  }, [shouldUseUploadedQris, qrisText]);

  const effectiveQrisSrc = (shouldUseUploadedQris ? qrisImageUrl : null) || generatedQrisUrl || null;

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
  const isSplitPayment = Boolean(
    isHighlightedCheckout && activePayableAmount > 0 && activePayableAmount < snapshot.grand_total,
  );
  const itemCount = snapshot.items.reduce((sum, item) => sum + item.qty, 0);
  const promoText = (snapshot.promo_text ?? '').trim();

  // Auto-scroll internal cart table to newest item when items are added on landscape/desktop
  useEffect(() => {
    if (snapshot.mode !== 'cart') {
      prevCartMetricsRef.current = { count: 0, qty: 0 };
      return;
    }
    const prev = prevCartMetricsRef.current;
    if (snapshot.items.length > prev.count || itemCount > prev.qty) {
      const container = cartTableScrollRef.current;
      if (container) {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      }
    }
    prevCartMetricsRef.current = { count: snapshot.items.length, qty: itemCount };
  }, [snapshot.mode, snapshot.items.length, itemCount]);

  // Paid screen derived figures
  const paidTotal = snapshot.paid_total ?? snapshot.grand_total;
  const changeAmount = snapshot.change_amount ?? 0;
  const hasChange = changeAmount > 0;
  const remainingDebt = Math.max(0, snapshot.grand_total - paidTotal);
  const hasRemainingDebt = !hasChange && remainingDebt > 0;
  const showThirdPaidCard = hasChange || hasRemainingDebt;

  // Footer connection state and contextual text
  const showReconnecting = Boolean(urlToken && !wsConnected && reconnectGraceElapsed && !tokenInvalid);
  const showConnecting = Boolean(urlToken && !wsConnected && !reconnectGraceElapsed && !tokenInvalid);
  const footerContextText =
    promoText || (snapshot.mode === 'paid' ? 'Periksa kembali barang & nota Anda' : '');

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

    const tagihanLabel = isSplitPayment
      ? activePayment?.method === 'TRANSFER'
        ? 'Bayar via Transfer'
        : 'Bayar via QRIS'
      : 'Total Tagihan';

    return (
      <section
        aria-label="Info Pembayaran Pelanggan"
        className={`rounded-2xl border bg-[var(--surface)] transition-all ${
          opts.compact ? 'p-3.5 sm:p-4 space-y-2.5' : 'p-4 sm:p-5 space-y-3 sm:space-y-3.5'
        } ${
          isHighlightedCheckout
            ? 'border-[var(--brand)] ring-2 ring-[var(--brand)]/25'
            : 'border-[var(--border)]'
        }`}
      >
        {/* Header + Method Switcher Tabs */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
          <h3 className={`${opts.compact ? 'text-sm' : 'text-base'} font-extrabold text-[var(--ink)]`}>
            Pembayaran Nontunai
          </h3>

          {hasQris && hasBankAccounts && (
            <div
              role="tablist"
              aria-label="Metode pembayaran nontunai"
              className={`grid grid-cols-2 w-full sm:inline-flex sm:w-auto ${
                opts.compact ? 'lg:grid lg:grid-cols-2 lg:w-full xl:inline-flex xl:w-auto' : ''
              } rounded-xl bg-[var(--surface-muted)] p-1 gap-1`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'QRIS'}
                onClick={() => setSelectedPayTab('QRIS')}
                className={`inline-flex min-h-11 justify-center items-center gap-1.5 rounded-lg px-3 sm:px-4 ${
                  opts.compact ? 'text-xs sm:text-sm' : 'text-sm'
                } font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === 'QRIS'
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>QRIS Toko</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'TRANSFER'}
                onClick={() => setSelectedPayTab('TRANSFER')}
                className={`inline-flex min-h-11 justify-center items-center gap-1.5 rounded-lg px-3 sm:px-4 ${
                  opts.compact ? 'text-xs sm:text-sm' : 'text-sm'
                } font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === 'TRANSFER'
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Landmark className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Transfer Bank</span>
              </button>
            </div>
          )}
        </div>

        {/* Prominent Total Tagihan when Cashier is actively on QRIS / Transfer checkout */}
        {opts.showTagihanBanner && activePayableAmount > 0 && (
          <div className="rounded-xl bg-[var(--brand)] text-[var(--brand-ink)] px-4 py-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-xs sm:text-sm font-bold uppercase tracking-wider opacity-95">
              {tagihanLabel}
            </span>
            <span className="text-[clamp(1.5rem,5vw,2.25rem)] lg:text-[clamp(1.5rem,2.4vw,2.25rem)] font-black tracking-tight tabular-nums leading-none">
              {formatRupiah(activePayableAmount)}
            </span>
          </div>
        )}

        {/* TAB CONTENT: QRIS TOKO */}
        {activeTab === 'QRIS' && effectiveQrisSrc && (
          <div className={`flex flex-col items-center text-center ${opts.compact ? 'space-y-2' : 'space-y-2.5'}`}>
            <div
              className={`bg-white ${
                opts.compact ? 'p-2.5' : 'p-3'
              } rounded-2xl border border-[var(--border)] inline-flex items-center justify-center max-w-full`}
            >
              <img
                src={effectiveQrisSrc}
                alt={`QRIS ${displayName}`}
                onError={() => {
                  if (shouldUseUploadedQris) setQrisImgFailed(true);
                }}
                className={`w-auto max-w-full object-contain rounded-lg ${
                  opts.compact
                    ? 'max-h-[min(32dvh,230px)] lg:max-h-[min(28dvh,210px)]'
                    : 'max-h-[min(46dvh,340px)] sm:max-h-[min(50dvh,400px)] lg:max-h-[min(calc(100dvh-19rem),440px)]'
                }`}
              />
            </div>
            <p className="text-xs sm:text-sm text-[var(--ink-muted)] leading-snug">
              Scan QRIS lewat m-Banking atau e-Wallet
            </p>
          </div>
        )}

        {/* TAB CONTENT: TRANSFER BANK */}
        {activeTab === 'TRANSFER' && hasBankAccounts && (
          <div className={opts.compact ? 'space-y-2.5' : 'space-y-3'}>
            {bankAccounts.length > 1 && (
              <div className="flex overflow-x-auto gap-2 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {bankAccounts.map((acc) => {
                  const active = selectedBank?.id === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setSelectedBankId(acc.id)}
                      className={`shrink-0 inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-bold transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]'
                          : 'border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--ink)] hover:border-[var(--brand)]'
                      }`}
                    >
                      <Landmark className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{acc.bank_name}</span>
                      {acc.is_default && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-bold shrink-0 whitespace-nowrap ${
                            active
                              ? 'bg-black/20 dark:bg-black/15 text-current'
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
              <div
                className={`rounded-2xl bg-[var(--surface-muted)] ${
                  opts.compact ? 'p-3.5 sm:p-4 space-y-2.5' : 'p-4 sm:p-5 space-y-3.5'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-2 min-w-0 font-extrabold text-[var(--ink)] ${
                      opts.compact ? 'text-base sm:text-lg' : 'text-lg sm:text-2xl'
                    }`}
                  >
                    <Landmark className="h-5 w-5 sm:h-6 sm:w-6 text-[var(--brand)] shrink-0" aria-hidden="true" />
                    <span className="truncate">{selectedBank.bank_name}</span>
                  </span>
                  {selectedBank.is_default && bankAccounts.length > 1 && (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--brand-soft)] px-2.5 py-1 text-xs font-bold text-[var(--brand)]">
                      Rekening Utama
                    </span>
                  )}
                </div>

                <div
                  className={`rounded-xl bg-[var(--surface)] border-2 border-[var(--border-strong)] ${
                    opts.compact ? 'px-3.5 py-3' : 'px-3.5 sm:px-5 py-3.5 sm:py-4'
                  }`}
                >
                  <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Nomor Rekening Tujuan
                  </div>
                  <div
                    className={`mt-1 font-mono font-black tracking-[0.04em] text-[var(--ink)] select-text whitespace-nowrap overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden leading-tight ${
                      opts.compact
                        ? 'text-[clamp(1.15rem,4.6vw,1.75rem)] lg:text-[clamp(1.15rem,2vw,1.75rem)]'
                        : 'text-[clamp(1.15rem,4.6vw,2.25rem)] sm:text-[clamp(1.75rem,3vw,2.5rem)]'
                    }`}
                  >
                    {formatAccountNumberDisplay(selectedBank.account_number)}
                  </div>
                </div>

                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                      Atas Nama
                    </div>
                    <div
                      className={`font-extrabold text-[var(--ink)] leading-snug ${
                        opts.compact ? 'text-base sm:text-lg' : 'text-lg sm:text-2xl'
                      }`}
                    >
                      {selectedBank.account_holder}
                    </div>
                  </div>
                  {selectedBank.notes && (
                    <div className="text-xs sm:text-sm text-[var(--ink-muted)]">{selectedBank.notes}</div>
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
    <div className="min-h-dvh lg:h-dvh lg:overflow-hidden flex flex-col bg-[var(--bg)] text-[var(--ink)] select-none">
      {/* Slim Header: Store Logo + Name/Tagline on left, Live Clock ONLY on right */}
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 sm:px-6 min-h-14 py-2 sm:h-16 sm:py-0 shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <StoreLogo logoPath={storeLogoPath} storeName={displayName} size={40} />
          <div className="min-w-0">
            <h1 className="text-base sm:text-xl font-extrabold tracking-tight text-[var(--ink)] leading-tight line-clamp-2">
              {displayName}
            </h1>
            {displayTagline && (
              <p className="text-xs sm:text-sm text-[var(--ink-muted)] leading-snug line-clamp-1 mt-0.5">
                {displayTagline}
              </p>
            )}
          </div>
        </div>

        <div className="text-right shrink-0">
          <div className="sm:hidden text-lg font-extrabold tracking-tight text-[var(--ink)] tabular-nums leading-none">
            {clock.shortTime}
          </div>
          <div className="hidden sm:block text-xl font-extrabold tracking-tight text-[var(--ink)] tabular-nums leading-none">
            {clock.time}
          </div>
          <div className="hidden sm:block text-xs text-[var(--ink-muted)] mt-1 leading-none">
            {clock.date}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0 lg:overflow-hidden">
        {tokenInvalid && (
          <div
            role="alert"
            className="mx-4 mt-3 sm:mx-6 sm:mt-4 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--danger)] flex items-start gap-2.5 shrink-0"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="font-semibold leading-snug">
              Tautan layar pembeli tidak valid. Pindai ulang QR dari menu Kasir HP (WiFi) di komputer kasir.
            </p>
          </div>
        )}

        {snapshot.mode === 'paid' ? (
          <div className="flex-1 min-h-0 flex items-center justify-center p-4 sm:p-8">
            <div className="w-full max-w-3xl rounded-3xl border border-[var(--success)]/40 bg-[var(--surface)] p-5 sm:p-10 text-center space-y-4 sm:space-y-6">
              <div className="mx-auto flex h-16 w-16 sm:h-20 sm:w-20 items-center justify-center rounded-full bg-[var(--success-soft)] text-[var(--success)]">
                <CheckCircle2 className="h-9 w-9 sm:h-12 sm:w-12" aria-hidden="true" />
              </div>

              <div className="space-y-1.5 sm:space-y-2">
                <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-[var(--ink)]">
                  Terima Kasih!
                </h2>
                <p className="text-sm sm:text-lg text-[var(--ink-muted)] leading-snug">
                  Pembayaran berhasil diterima. Terima kasih telah berbelanja di{' '}
                  <strong className="text-[var(--ink)]">{displayName}</strong>.
                </p>
                {snapshot.invoice_no && (
                  <p className="font-mono text-xs sm:text-sm text-[var(--ink-subtle)]">
                    No. Nota: {snapshot.invoice_no}
                  </p>
                )}
              </div>

              {snapshot.customer_name && (
                <div className="flex justify-center">
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--brand)]/35 bg-[var(--brand-soft)] px-3.5 py-1.5 text-xs sm:text-sm font-bold text-[var(--brand)]">
                    <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[14rem]">{snapshot.customer_name}</span>
                    {typeof snapshot.customer_points === 'number' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums whitespace-nowrap">
                          {formatNumber(snapshot.customer_points, 0)} poin
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              <div
                className={`grid grid-cols-2 gap-2.5 sm:gap-4 pt-1 ${
                  showThirdPaidCard ? 'sm:grid-cols-3' : 'sm:grid-cols-2 max-w-xl mx-auto'
                }`}
              >
                <div className="rounded-2xl bg-[var(--surface-muted)] p-3.5 sm:p-5">
                  <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Total Belanja
                  </div>
                  <div className="mt-1 text-lg sm:text-2xl font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiah(snapshot.grand_total)}
                  </div>
                </div>
                <div className="rounded-2xl bg-[var(--surface-muted)] p-3.5 sm:p-5">
                  <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                    Dibayar
                  </div>
                  <div className="mt-1 text-lg sm:text-2xl font-extrabold text-[var(--brand)] tabular-nums">
                    {formatRupiah(paidTotal)}
                  </div>
                </div>
                {hasChange && (
                  <div className="col-span-2 sm:col-span-1 rounded-2xl bg-[var(--success-soft)] p-3.5 sm:p-5">
                    <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--success)]">
                      Kembalian
                    </div>
                    <div className="mt-1 text-lg sm:text-2xl font-extrabold text-[var(--success)] tabular-nums">
                      {formatRupiah(changeAmount)}
                    </div>
                  </div>
                )}
                {hasRemainingDebt && (
                  <div className="col-span-2 sm:col-span-1 rounded-2xl bg-[var(--warning-soft)] p-3.5 sm:p-5">
                    <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[var(--warning)]">
                      Sisa Kasbon
                    </div>
                    <div className="mt-1 text-lg sm:text-2xl font-extrabold text-[var(--warning)] tabular-nums">
                      {formatRupiah(remainingDebt)}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : snapshot.mode === 'cart' && snapshot.items.length > 0 ? (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 lg:overflow-hidden">
            {/* Items List */}
            <section
              aria-label="Daftar belanja"
              className={`${
                hasPaymentInfo ? 'lg:col-span-7' : 'lg:col-span-8'
              } flex flex-col p-4 sm:p-5 min-h-0 lg:overflow-hidden`}
            >
              {/* Compact sticky Total Belanja bar on portrait during regular scanning */}
              {!isHighlightedCheckout && (
                <div className="lg:hidden sticky top-2 z-10 mb-3 rounded-xl bg-[var(--brand)] text-[var(--brand-ink)] px-4 py-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 shadow-md">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider opacity-95">
                      Total Belanja
                    </span>
                    <span className="text-xs opacity-95 tabular-nums">
                      ({formatNumber(itemCount)} barang)
                    </span>
                  </div>
                  <span className="text-[clamp(1.35rem,5vw,1.875rem)] font-black tracking-tight tabular-nums leading-none">
                    {formatRupiah(snapshot.grand_total)}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3 shrink-0">
                <div className="flex items-center gap-2.5 sm:gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] shrink-0">
                    <ShoppingBag className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-lg sm:text-xl font-extrabold text-[var(--ink)] leading-tight">
                      Daftar Belanja
                    </h2>
                    <p className="text-xs sm:text-sm text-[var(--ink-muted)] tabular-nums">
                      {snapshot.items.length} jenis barang · {formatNumber(itemCount)} total barang
                    </p>
                  </div>
                </div>

                {snapshot.customer_name && (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--brand)]/35 bg-[var(--brand-soft)] px-3 py-1.5 text-xs sm:text-sm font-bold text-[var(--brand)]">
                    <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[11rem]">{snapshot.customer_name}</span>
                    {typeof snapshot.customer_points === 'number' && (
                      <span className="rounded-full bg-[var(--brand)] px-2 py-0.5 text-[11px] text-[var(--brand-ink)] tabular-nums whitespace-nowrap">
                        {formatNumber(snapshot.customer_points, 0)} poin
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Mobile 2-line stacked item list (<md): zero horizontal scroll on 360px */}
              <div className="md:hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)] overflow-hidden">
                {snapshot.items.map((item, idx) => (
                  <div key={`${item.name}-${idx}`} className="px-3.5 py-2.5 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="text-sm sm:text-base font-bold text-[var(--ink)] leading-snug line-clamp-2 min-w-0">
                        {item.name}
                      </div>
                      <div className="text-sm sm:text-base font-extrabold text-[var(--ink)] tabular-nums whitespace-nowrap shrink-0">
                        {formatRupiah(item.line_total)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-muted)]">
                      <span className="tabular-nums font-medium">
                        <strong className="text-[var(--brand)]">{formatNumber(item.qty)}</strong> x{' '}
                        {formatRupiah(item.unit_price)} ({item.unit_name})
                      </span>
                      {item.tier_applied && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--success)]">
                          <Tag className="h-3 w-3" aria-hidden="true" />
                          Grosir: {item.tier_applied}
                        </span>
                      )}
                      {(item.discount_amount ?? 0) > 0 && (
                        <span className="inline-flex items-center rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--danger)] tabular-nums">
                          Hemat {formatRupiah(item.discount_amount)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Tablet/Desktop 4-column semantic table (md:+) with internal scroll & auto-scroll */}
              <div
                ref={cartTableScrollRef}
                className="hidden md:block table-wrapper flex-1 min-h-0 overflow-y-auto"
              >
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
                        <td className="py-3">
                          <div className="text-base lg:text-lg font-bold text-[var(--ink)] leading-snug line-clamp-2">
                            {item.name}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs lg:text-sm text-[var(--ink-muted)]">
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
                        <td className="py-3 text-center text-base lg:text-lg font-extrabold text-[var(--brand)] tabular-nums whitespace-nowrap">
                          {formatNumber(item.qty)}
                        </td>
                        <td className="py-3 text-right text-sm lg:text-base font-semibold text-[var(--ink-muted)] tabular-nums whitespace-nowrap">
                          {formatRupiah(item.unit_price)}
                        </td>
                        <td className="py-3 text-right text-base lg:text-lg font-extrabold text-[var(--ink)] tabular-nums whitespace-nowrap">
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
              className={`${hasPaymentInfo ? 'lg:col-span-5' : 'lg:col-span-4'} ${
                isHighlightedCheckout
                  ? 'order-first lg:order-none border-b lg:border-b-0 flex'
                  : hasPaymentInfo ||
                      snapshot.discount_total > 0 ||
                      snapshot.tax_amount > 0 ||
                      snapshot.cashier_name
                    ? 'border-t lg:border-t-0 flex'
                    : 'hidden lg:flex'
              } lg:border-l border-[var(--border)] bg-[var(--surface-muted)]/40 p-3.5 sm:p-4 flex-col justify-between gap-2.5 lg:min-h-0 lg:overflow-y-auto`}
            >
              {isHighlightedCheckout ? (
                <>
                  {renderPaymentPanel({ showTagihanBanner: true, compact: true })}

                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5 text-xs sm:text-sm">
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
                          -{formatRupiah(snapshot.discount_total)}
                        </span>
                      </div>
                    )}
                    {snapshot.tax_amount > 0 && (
                      <div className="flex items-center justify-between text-[var(--ink-muted)]">
                        <span>PPN</span>
                        <span className="font-semibold text-[var(--ink)] tabular-nums">
                          {formatRupiah(snapshot.tax_amount)}
                        </span>
                      </div>
                    )}
                    {isSplitPayment && (
                      <div className="flex items-center justify-between pt-1.5 border-t border-[var(--border)] text-[var(--ink)]">
                        <span className="font-bold">Total Belanja</span>
                        <span className="font-extrabold tabular-nums">
                          {formatRupiah(snapshot.grand_total)}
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
                <div className="space-y-2.5">
                  {/* Desktop/Landscape Total Belanja banner (portrait already pins sticky bar above cart) */}
                  <div className="hidden lg:block rounded-2xl bg-[var(--brand)] text-[var(--brand-ink)] p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="text-xs font-bold uppercase tracking-widest opacity-95">
                        Total Belanja
                      </span>
                      {snapshot.cashier_name && (
                        <span className="text-xs opacity-95 truncate">
                          Kasir: <strong>{snapshot.cashier_name}</strong>
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-[clamp(1.65rem,2.6vw,2.25rem)] font-black tracking-tight tabular-nums leading-none break-words">
                      {formatRupiah(snapshot.grand_total)}
                    </div>
                    <div className="mt-2.5 pt-2 border-t border-current/20 flex flex-wrap items-center justify-between gap-2 text-xs opacity-95">
                      <span className="tabular-nums">Subtotal: {formatRupiah(snapshot.subtotal)}</span>
                      {snapshot.discount_total > 0 && (
                        <span className="tabular-nums">Diskon: -{formatRupiah(snapshot.discount_total)}</span>
                      )}
                      {snapshot.tax_amount > 0 && (
                        <span className="tabular-nums">PPN: {formatRupiah(snapshot.tax_amount)}</span>
                      )}
                    </div>
                  </div>

                  {/* Compact breakdown on portrait when discount/tax/cashier present */}
                  {(snapshot.discount_total > 0 || snapshot.tax_amount > 0 || snapshot.cashier_name) && (
                    <div className="lg:hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5 text-xs sm:text-sm">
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
                            -{formatRupiah(snapshot.discount_total)}
                          </span>
                        </div>
                      )}
                      {snapshot.tax_amount > 0 && (
                        <div className="flex items-center justify-between text-[var(--ink-muted)]">
                          <span>PPN</span>
                          <span className="font-semibold text-[var(--ink)] tabular-nums">
                            {formatRupiah(snapshot.tax_amount)}
                          </span>
                        </div>
                      )}
                      {snapshot.cashier_name && (
                        <div className="pt-1.5 border-t border-[var(--border)] text-xs text-[var(--ink-muted)]">
                          Kasir: <strong className="text-[var(--ink)]">{snapshot.cashier_name}</strong>
                        </div>
                      )}
                    </div>
                  )}

                  {renderPaymentPanel({ showTagihanBanner: false, compact: true })}
                </div>
              )}
            </aside>
          </div>
        ) : (
          /* Zero-scroll Idle Welcome Screen */
          <div className="flex-1 min-h-0 flex items-center justify-center p-3 sm:p-5 lg:p-6">
            {hasPaymentInfo ? (
              <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-2.5 lg:gap-8 items-center">
                {/* Portrait (<lg): compact 1-line greeting (store name/tagline already untruncated in header) */}
                <div className="lg:hidden text-center space-y-0.5">
                  <p className="text-xs sm:text-sm font-bold uppercase tracking-widest text-[var(--brand)]">
                    Selamat Datang
                  </p>
                  {promoText && (
                    <p className="text-xs sm:text-sm text-[var(--ink-muted)] line-clamp-1">{promoText}</p>
                  )}
                </div>

                {/* Landscape (lg:+): 5/12 Welcome Hero */}
                <div className="hidden lg:block lg:col-span-5 text-left space-y-3">
                  <p className="text-sm font-bold uppercase tracking-widest text-[var(--brand)]">
                    Selamat Datang
                  </p>
                  <h2 className="text-4xl xl:text-5xl font-extrabold tracking-tight text-[var(--ink)] leading-tight">
                    {displayName}
                  </h2>
                  {displayTagline && (
                    <p className="text-lg xl:text-xl text-[var(--ink-muted)] max-w-xl">
                      {displayTagline}
                    </p>
                  )}
                  {promoText && (
                    <p className="pt-1 text-base text-[var(--ink-subtle)]">{promoText}</p>
                  )}
                </div>

                {/* Payment Card (full focus on portrait, 7/12 on landscape) */}
                <div className="lg:col-span-7 w-full max-w-2xl mx-auto lg:max-w-none">
                  {renderPaymentPanel({ showTagihanBanner: false })}
                </div>
              </div>
            ) : (
              <div className="max-w-2xl text-center space-y-4">
                <div className="flex justify-center">
                  <StoreLogo
                    logoPath={storeLogoPath}
                    storeName={displayName}
                    size={72}
                    roundedClassName="rounded-2xl"
                  />
                </div>

                <p className="text-sm font-bold uppercase tracking-widest text-[var(--brand)]">
                  Selamat Datang
                </p>

                <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-[var(--ink)] leading-tight">
                  {displayName}
                </h2>
                {displayTagline && (
                  <p className="text-base sm:text-xl text-[var(--ink-muted)] max-w-xl mx-auto">
                    {displayTagline}
                  </p>
                )}
                {promoText && (
                  <p className="pt-1 text-sm sm:text-base text-[var(--ink-subtle)]">{promoText}</p>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Discreet Single-Row Footer (h-12) + Staff Controls Popover */}
      <footer className="relative h-12 border-t border-[var(--border)] bg-[var(--surface)] px-4 sm:px-6 flex items-center justify-between gap-2 text-xs text-[var(--ink-subtle)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {tokenInvalid ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--danger)] truncate">
              <span className="h-2 w-2 rounded-full bg-[var(--danger)] shrink-0" aria-hidden="true" />
              <span className="truncate">Tautan tidak valid</span>
            </span>
          ) : showReconnecting ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--warning)] shrink-0">
              <span className="h-2 w-2 rounded-full bg-[var(--warning)] animate-pulse" aria-hidden="true" />
              <span>Menyambungkan ulang...</span>
            </span>
          ) : showConnecting ? (
            <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)] truncate">
              <span className="h-2 w-2 rounded-full bg-[var(--ink-subtle)] shrink-0" aria-hidden="true" />
              <span className="truncate">Menghubungkan...</span>
            </span>
          ) : (
            <div className="flex items-center gap-2 min-w-0" title="Terhubung">
              <span className="h-2 w-2 rounded-full bg-[var(--success)] shrink-0" aria-hidden="true" />
              {footerContextText ? (
                <>
                  <span className="hidden sm:inline font-semibold text-[var(--ink-muted)] shrink-0">
                    Terhubung
                  </span>
                  <span className="hidden sm:inline text-[var(--border-strong)] shrink-0" aria-hidden="true">
                    ·
                  </span>
                  <span className="truncate text-[var(--ink-muted)]">{footerContextText}</span>
                </>
              ) : (
                <span className="font-semibold text-[var(--ink-muted)] truncate">Terhubung</span>
              )}
            </div>
          )}
        </div>

        <div ref={settingsAreaRef} className="flex items-center gap-1 shrink-0">
          <span className="font-semibold text-[var(--ink-muted)]">SakuToko</span>

          <button
            ref={settingsBtnRef}
            type="button"
            onClick={() => {
              setSettingsOpen((prev) => !prev);
              void wakeLock.request();
            }}
            aria-label="Pengaturan Layar"
            aria-expanded={settingsOpen}
            aria-haspopup="dialog"
            title="Pengaturan Layar"
            className="inline-flex min-h-11 min-w-11 -mr-2 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>

          {settingsOpen && (
            <div
              role="dialog"
              aria-label="Pengaturan Layar"
              className="absolute bottom-[calc(100%+0.5rem)] right-3 sm:right-6 z-40 w-[min(19rem,calc(100vw-1.5rem))] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-xl space-y-3.5 text-left"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-[var(--ink)]">Pengaturan Layar</h2>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    settingsBtnRef.current?.focus();
                  }}
                  aria-label="Tutup pengaturan layar"
                  className="inline-flex min-h-11 min-w-11 -mr-2 -my-2 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Mode Terang / Gelap */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ink-subtle)]">
                  Tampilan
                </div>
                <div
                  role="radiogroup"
                  aria-label="Mode tampilan layar"
                  className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={resolvedTheme === 'light'}
                    onClick={() => setTheme('light')}
                    className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors cursor-pointer ${
                      resolvedTheme === 'light'
                        ? 'bg-[var(--surface)] text-[var(--brand)] border border-[var(--border)] shadow-xs'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent'
                    }`}
                  >
                    <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Terang</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={resolvedTheme === 'dark'}
                    onClick={() => setTheme('dark')}
                    className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors cursor-pointer ${
                      resolvedTheme === 'dark'
                        ? 'bg-[var(--surface)] text-[var(--brand)] border border-[var(--border)] shadow-xs'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent'
                    }`}
                  >
                    <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Gelap</span>
                  </button>
                </div>
              </div>

              {/* Layar Penuh (feature-detected; hidden completely when unsupported) */}
              {fullscreenSupported && (
                <button
                  type="button"
                  onClick={() => {
                    void toggleFullscreen();
                    setSettingsOpen(false);
                  }}
                  className="w-full inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3.5 text-xs font-bold text-[var(--ink)] hover:border-[var(--brand)] hover:text-[var(--brand)] transition-colors cursor-pointer"
                >
                  {isFullscreen ? (
                    <>
                      <Minimize2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Keluar Layar Penuh</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Layar Penuh</span>
                    </>
                  )}
                </button>
              )}

              {/* Screen Wake Lock Status */}
              <div className="rounded-xl bg-[var(--surface-muted)] px-3 py-2.5 flex items-start gap-2.5">
                {wakeLock.active ? (
                  <>
                    <CheckCircle2
                      className="h-4 w-4 text-[var(--success)] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-xs font-bold text-[var(--ink)]">Layar tetap menyala</div>
                      <p className="text-[11px] text-[var(--ink-muted)] leading-snug">
                        Perangkat dicegah tidur otomatis selama layar pembeli terbuka.
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <Info
                      className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-xs font-bold text-[var(--ink)]">
                        Kunci layar otomatis tidak aktif
                      </div>
                      <p className="text-[11px] text-[var(--ink-muted)] leading-snug">
                        Browser lokal (HTTP) membatasi Wake Lock. Perpanjang waktu tidur layar di pengaturan perangkat agar tidak cepat redup.
                      </p>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
