import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, WifiOff } from 'lucide-react';
import { api, useRealtimeEvents } from './lib/api';
import { playBeep } from './lib/format';
import { useAppStore } from './lib/store';
import { AppShell } from './components/layout/AppShell';
import { BrandLogo, Button, Card, ErrorBoundary, Spinner, ToastViewport } from './components/ui';
import { OnboardingPage } from './pages/OnboardingPage';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import type { ColorThemeId, NavRoute, RealtimeEvent } from './types';

const PosPage = React.lazy(() => import('./pages/PosPage'));
const CashExpensesPage = React.lazy(() => import('./pages/CashExpensesPage'));
const ProductsPage = React.lazy(() => import('./pages/ProductsPage'));
const CategoriesSuppliersPage = React.lazy(() => import('./pages/CategoriesSuppliersPage'));
const InventoryPage = React.lazy(() => import('./pages/InventoryPage'));
const ExcelPage = React.lazy(() => import('./pages/ExcelPage'));
const ReportsPage = React.lazy(() => import('./pages/ReportsPage'));
const WifiMobilePage = React.lazy(() => import('./pages/WifiMobilePage'));
const SettingsPage = React.lazy(() => import('./pages/SettingsPage'));
const MobileCompanionPage = React.lazy(() => import('./pages/MobileCompanionPage'));
const CustomerDisplayPage = React.lazy(() => import('./pages/CustomerDisplayPage'));

const VALID_ROUTES: NavRoute[] = [
  'dashboard',
  'pos',
  'cash',
  'products',
  'categories',
  'inventory',
  'excel',
  'reports',
  'wifi',
  'settings',
];

function detectDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  if (path === '/display' || path.startsWith('/display/')) return true;
  if (
    hash === '#/display' ||
    hash.startsWith('#/display?') ||
    hash.startsWith('#/display/') ||
    hash === '#display' ||
    hash.startsWith('#display?')
  ) {
    return true;
  }
  if (params.get('mode') === 'display') return true;
  return false;
}

function detectMobileMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (detectDisplayMode()) return false;
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  // Explicit mobile/pairing URLs ALWAYS enter MobileCompanionPage even if a stale desktop token exists in storage
  if (
    path === '/pair' ||
    path.startsWith('/pair/') ||
    path === '/mobile' ||
    path.startsWith('/mobile/')
  ) {
    return true;
  }
  if (
    hash === '#/pair' ||
    hash.startsWith('#/pair?') ||
    hash.startsWith('#/pair/') ||
    hash === '#pair' ||
    hash.startsWith('#pair?') ||
    hash === '#/mobile' ||
    hash.startsWith('#/mobile?') ||
    hash.startsWith('#/mobile/') ||
    hash === '#mobile' ||
    hash.startsWith('#mobile?')
  ) {
    return true;
  }
  if (params.has('code') || params.get('mode') === 'mobile') return true;
  if (hash.includes('?')) {
    const hashParams = new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
    if (hashParams.has('code') || hashParams.get('mode') === 'mobile') return true;
  }
  const state = useAppStore.getState();
  if (state.deviceToken && !state.token) return true;
  return false;
}

function readHashRoute(): NavRoute {
  if (typeof window === 'undefined') return 'dashboard';
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return VALID_ROUTES.includes(raw as NavRoute) ? (raw as NavRoute) : 'dashboard';
}

export function App() {
  const queryClient = useQueryClient();

  const token = useAppStore((s) => s.token);
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const clearToasts = useAppStore((s) => s.clearToasts);
  const setStore = useAppStore((s) => s.setStore);
  const setActiveShift = useAppStore((s) => s.setActiveShift);
  const clearSession = useAppStore((s) => s.clearSession);
  const setTheme = useAppStore((s) => s.setTheme);
  const setColorTheme = useAppStore((s) => s.setColorTheme);
  const syncSystemTheme = useAppStore((s) => s.syncSystemTheme);
  const setApiPort = useAppStore((s) => s.setApiPort);
  const setStartupNotice = useAppStore((s) => s.setStartupNotice);
  const addToast = useAppStore((s) => s.addToast);

  const [displayMode, setDisplayMode] = useState<boolean>(() => detectDisplayMode());
  const [mobileMode, setMobileMode] = useState<boolean>(() => detectMobileMode());
  const [route, setRoute] = useState<NavRoute>(() => readHashRoute());

  const navigate = useCallback((next: NavRoute, query?: string) => {
    setDisplayMode(false);
    setMobileMode(false);
    setRoute(next);
    if (typeof window !== 'undefined') {
      const cleanQuery = query ? (query.startsWith('?') ? query : `?${query}`) : '';
      const targetHash = `#/${next}${cleanQuery}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
  }, []);

  // Hash router sync
  useEffect(() => {
    const onHash = () => {
      setDisplayMode(detectDisplayMode());
      setMobileMode(detectMobileMode());
      setRoute(readHashRoute());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // System dark-mode media query + cross-tab storage sync
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMedia = () => syncSystemTheme();
    mq?.addEventListener?.('change', onMedia);

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'sakutoko-theme' || e.key === 'tokoloka-theme') {
        const val =
          e.newValue === 'dark' || e.newValue === 'system' ? e.newValue : 'light';
        setTheme(val);
      } else if ((e.key === 'sakutoko-color-theme' || e.key === 'tokoloka-color-theme') && e.newValue) {
        const valid: ColorThemeId[] = ['sage', 'rose', 'ocean', 'clay', 'plum'];
        if (valid.includes(e.newValue as ColorThemeId)) {
          setColorTheme(e.newValue as ColorThemeId);
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      mq?.removeEventListener?.('change', onMedia);
      window.removeEventListener('storage', onStorage);
    };
  }, [setTheme, setColorTheme, syncSystemTheme]);

  // Sync dynamic backend port & any DB auto-recovery notice on startup (critical for Tauri auto-port fallback)
  useEffect(() => {
    let active = true;
    api
      .health()
      .then((h) => {
        if (!active) return;
        if (typeof h.port === 'number' && h.port > 0) setApiPort(h.port);
        if (h.startup_notice) setStartupNotice(h.startup_notice);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [setApiPort, setStartupNotice]);

  const standaloneMode = mobileMode || displayMode;
  const [verifiedToken, setVerifiedToken] = useState<string | null>(null);
  const [sessionVerifyError, setSessionVerifyError] = useState<string | null>(null);
  const [sessionRetryTick, setSessionRetryTick] = useState(0);

  // Onboarding status (skip on mobile companion / customer display modes)
  const onboardingQuery = useQuery({
    queryKey: ['onboarding-status'],
    queryFn: () => api.onboarding.status(),
    enabled: !standaloneMode,
    retry: 1,
  });

  const onboardingData = onboardingQuery.data;
  const onboardingCompleted = Boolean(
    onboardingData &&
      onboardingData.initialized &&
      onboardingData.has_users &&
      onboardingData.onboarding_completed,
  );
  const isAuthenticated = Boolean(token && user);
  const sessionVerified = Boolean(token && verifiedToken === token);
  const isOwnerOrManager = user?.role === 'OWNER' || user?.role === 'MANAGER';

  // Clear stale session tokens on boot if onboarding has not completed (skip if token was just issued & verified by onboarding)
  useEffect(() => {
    if (standaloneMode || !onboardingData || onboardingCompleted) return;
    if ((token || user) && (!token || verifiedToken !== token)) {
      setVerifiedToken(null);
      setSessionVerifyError(null);
      clearSession();
    }
  }, [standaloneMode, onboardingData, onboardingCompleted, token, user, verifiedToken, clearSession]);

  // Verify existing session once after onboarding is confirmed complete
  useEffect(() => {
    if (standaloneMode || !onboardingCompleted || !token) return;
    if (verifiedToken === token) return;
    let active = true;
    setSessionVerifyError(null);
    api.auth
      .me()
      .then((freshUser) => {
        if (!active) return;
        useAppStore.getState().setSession(token, freshUser, true);
        setVerifiedToken(token);
        setSessionVerifyError(null);
      })
      .catch((err) => {
        if (!active) return;
        if (err?.status === 401) {
          setVerifiedToken(null);
          setSessionVerifyError(null);
          clearSession();
        } else {
          setSessionVerifyError(
            err instanceof Error ? err.message : 'Gagal memverifikasi sesi login.',
          );
        }
      });
    return () => {
      active = false;
    };
  }, [standaloneMode, onboardingCompleted, token, verifiedToken, sessionRetryTick, clearSession]);

  const canFetchProtected = !standaloneMode && onboardingCompleted && isAuthenticated && sessionVerified;

  // Load store profile & active shift once onboarding is complete and session is verified
  const storeQuery = useQuery({
    queryKey: ['store-profile'],
    queryFn: () => api.store.get(),
    enabled: canFetchProtected,
  });

  const shiftQuery = useQuery({
    queryKey: ['active-shift'],
    queryFn: () => api.shifts.active(),
    enabled: canFetchProtected,
    refetchInterval: 45_000,
  });

  const wifiQuery = useQuery({
    queryKey: ['wifi-status'],
    queryFn: () => api.wifi.status(),
    enabled: canFetchProtected && isOwnerOrManager,
    refetchInterval: 15_000,
  });

  const heldOrdersQuery = useQuery({
    queryKey: ['held-sales'],
    queryFn: () => api.sales.listHolds(),
    enabled: canFetchProtected,
    refetchInterval: 20_000,
  });

  useEffect(() => {
    if (wifiQuery.data?.port && wifiQuery.data.port > 0) {
      setApiPort(wifiQuery.data.port);
    }
  }, [wifiQuery.data?.port, setApiPort]);

  useEffect(() => {
    if (storeQuery.data) setStore(storeQuery.data);
  }, [storeQuery.data, setStore]);

  useEffect(() => {
    if (shiftQuery.data !== undefined) setActiveShift(shiftQuery.data ?? null);
  }, [shiftQuery.data, setActiveShift]);

  // Role guard for restricted routes
  useEffect(() => {
    if (!canFetchProtected) return;
    if (
      !isOwnerOrManager &&
      (route === 'excel' || route === 'reports' || route === 'wifi' || route === 'settings')
    ) {
      navigate('pos');
    }
  }, [canFetchProtected, isOwnerOrManager, route, navigate]);

  // Global realtime cache invalidation
  const handleRealtimeEvent = useCallback(
    (ev: RealtimeEvent) => {
      switch (ev.event) {
        case 'sale_created':
          queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          queryClient.invalidateQueries({ queryKey: ['sales'] });
          queryClient.invalidateQueries({ queryKey: ['products'] });
          queryClient.invalidateQueries({ queryKey: ['active-shift'] });
          queryClient.invalidateQueries({ queryKey: ['held-sales'] });
          break;
        case 'held_sales_updated':
          queryClient.invalidateQueries({ queryKey: ['held-sales'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          if (ev.action === 'created' && ev.device_id) {
            playBeep('scan');
            addToast({
              title: `Pesanan baru dari HP (${ev.user_name || 'Petugas'})`,
              description: ev.notes
                ? `${ev.notes} siap diambil di menu Kasir.`
                : 'Keranjang siap dilanjutkan di menu Kasir.',
              tone: 'info',
              durationMs: 6000,
            });
          }
          break;
        case 'mobile_staff_switched':
          queryClient.invalidateQueries({ queryKey: ['wifi-devices'] });
          break;
        case 'stock_updated':
          queryClient.invalidateQueries({ queryKey: ['products'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
          break;
        case 'opname_submitted':
          queryClient.invalidateQueries({ queryKey: ['opnames'] });
          queryClient.invalidateQueries({ queryKey: ['opname'] });
          break;
        case 'device_paired': {
          const pairedName = ev.device_name || ev.device?.device_name;
          queryClient.invalidateQueries({ queryKey: ['wifi-devices'] });
          queryClient.invalidateQueries({ queryKey: ['wifi-status'] });
          addToast({
            title: 'HP pendamping terhubung',
            description: pairedName ? `Perangkat "${pairedName}" siap digunakan.` : undefined,
            tone: 'success',
          });
          break;
        }
        case 'device_revoked':
          queryClient.invalidateQueries({ queryKey: ['wifi-devices'] });
          queryClient.invalidateQueries({ queryKey: ['wifi-status'] });
          break;
        default:
          break;
      }
    },
    [queryClient, addToast],
  );

  useRealtimeEvents(handleRealtimeEvent, {
    enabled: canFetchProtected,
  });

  const handleLockOrLogout = async () => {
    try {
      await api.auth.logout();
    } catch {
      // Clear local session even if server unreachable
    }
    setVerifiedToken(null);
    setSessionVerifyError(null);
    clearToasts();
    clearSession();
    queryClient.clear();
  };

  // Dedicated secondary Customer Display screen (no login required)
  if (displayMode) {
    return (
      <>
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="min-h-dvh flex items-center justify-center bg-[var(--bg)]">
                <Spinner size="lg" label="Membuka Layar Pembeli..." />
              </div>
            }
          >
            <CustomerDisplayPage />
          </Suspense>
        </ErrorBoundary>
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // Dedicated mobile companion PWA mode
  if (mobileMode) {
    return (
      <>
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="min-h-dvh flex items-center justify-center bg-[var(--bg)]">
                <Spinner size="lg" label="Membuka SakuToko Mobile..." />
              </div>
            }
          >
            <MobileCompanionPage />
          </Suspense>
        </ErrorBoundary>
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (onboardingQuery.isLoading) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6">
        <BrandLogo size={52} />
        <Spinner size="md" label="Menyiapkan SakuToko..." />
      </div>
    );
  }

  if (onboardingQuery.isError) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--bg)] p-4">
        <Card padding="lg" className="max-w-md w-full text-center space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--warning-soft)] text-[var(--warning)]">
            <WifiOff className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold text-[var(--ink)]">
              Tidak dapat terhubung ke SakuToko
            </h1>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">
              Pastikan aplikasi desktop atau server lokal <code className="font-mono">sakutoko-server</code> sedang aktif.
            </p>
          </div>
          <Button
            onClick={() => onboardingQuery.refetch()}
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
          >
            Coba Sambungkan Lagi
          </Button>
        </Card>
      </div>
    );
  }

  if (onboardingData && !onboardingCompleted) {
    return (
      <>
        <OnboardingPage
          portableMode={onboardingData.portable_mode}
          dataDir={onboardingData.data_dir}
          onComplete={(nextRoute) => {
            const freshToken = useAppStore.getState().token;
            if (freshToken) setVerifiedToken(freshToken);
            queryClient.setQueryData(['onboarding-status'], (prev: unknown) =>
              prev && typeof prev === 'object'
                ? { ...(prev as Record<string, unknown>), initialized: true, has_users: true, onboarding_completed: true }
                : prev,
            );
            onboardingQuery.refetch();
            navigate(nextRoute);
          }}
        />
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        <LoginPage
          storeName={store?.name || onboardingData?.store_name}
          storeLogoPath={onboardingData?.logo_path}
          onSuccess={() => {
            const freshToken = useAppStore.getState().token;
            if (freshToken) setVerifiedToken(freshToken);
            setSessionVerifyError(null);
            queryClient.invalidateQueries({ queryKey: ['store-profile'] });
            queryClient.invalidateQueries({ queryKey: ['active-shift'] });
          }}
        />
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (!sessionVerified) {
    if (sessionVerifyError) {
      return (
        <div className="min-h-dvh flex items-center justify-center bg-[var(--bg)] p-4">
          <Card padding="lg" className="max-w-md w-full text-center space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--warning-soft)] text-[var(--warning)]">
              <WifiOff className="h-7 w-7" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold text-[var(--ink)]">
                Gagal memverifikasi sesi
              </h1>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">{sessionVerifyError}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                onClick={() => setSessionRetryTick((t) => t + 1)}
                leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              >
                Coba Lagi
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setVerifiedToken(null);
                  setSessionVerifyError(null);
                  clearSession();
                  queryClient.clear();
                }}
              >
                Masuk Ulang
              </Button>
            </div>
          </Card>
        </div>
      );
    }
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6">
        <BrandLogo size={52} />
        <Spinner size="md" label="Memverifikasi sesi..." />
      </div>
    );
  }

  const renderPage = () => {
    switch (route) {
      case 'dashboard':
        return <DashboardPage onNavigate={navigate} />;
      case 'pos':
        return <PosPage onNavigate={navigate} />;
      case 'cash':
        return <CashExpensesPage onNavigate={navigate} />;
      case 'products':
        return <ProductsPage onNavigate={navigate} />;
      case 'categories':
        return <CategoriesSuppliersPage onNavigate={navigate} />;
      case 'inventory':
        return <InventoryPage onNavigate={navigate} />;
      case 'excel':
        return <ExcelPage onNavigate={navigate} />;
      case 'reports':
        return <ReportsPage onNavigate={navigate} />;
      case 'wifi':
        return <WifiMobilePage onNavigate={navigate} />;
      case 'settings':
        return <SettingsPage onNavigate={navigate} />;
      default:
        return <DashboardPage onNavigate={navigate} />;
    }
  };

  return (
    <>
      <AppShell
        route={route}
        onNavigate={navigate}
        onLockOrLogout={handleLockOrLogout}
        wifiStatus={wifiQuery.data ?? null}
        heldOrdersCount={heldOrdersQuery.data?.length ?? 0}
      >
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="flex min-h-[45vh] items-center justify-center">
                <Spinner size="lg" label="Memuat halaman..." />
              </div>
            }
          >
            {renderPage()}
          </Suspense>
        </ErrorBoundary>
      </AppShell>
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
