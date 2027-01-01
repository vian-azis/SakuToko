import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  FileSpreadsheet,
  FolderKanban,
  Keyboard,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShoppingCart,
  Smartphone,
  Warehouse,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../lib/store';
import { roleLabel } from '../../lib/format';
import { BrandLogo, ColorThemePicker, ThemeToggle } from '../ui';
import { ShortcutsDialog } from './ShortcutsDialog';
import type { NavRoute, WifiServerStatus } from '../../types';

interface NavItem {
  id: NavRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles?: ('OWNER' | 'MANAGER' | 'CASHIER')[];
  badge?: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Ringkasan Toko', icon: LayoutDashboard },
  { id: 'pos', label: 'Kasir POS', icon: ShoppingCart },
  { id: 'products', label: 'Daftar Barang', icon: Package },
  { id: 'categories', label: 'Kategori & Relasi', icon: FolderKanban },
  { id: 'inventory', label: 'Stok & Pembelian', icon: Warehouse },
  { id: 'excel', label: 'Import/Export Excel', icon: FileSpreadsheet, roles: ['OWNER', 'MANAGER'] },
  { id: 'reports', label: 'Laporan Analitik', icon: BarChart3, roles: ['OWNER', 'MANAGER'] },
  { id: 'wifi', label: 'HP & QR WiFi', icon: Smartphone, roles: ['OWNER', 'MANAGER'] },
  { id: 'settings', label: 'Pengaturan', icon: Settings, roles: ['OWNER', 'MANAGER'] },
];

export interface AppShellProps {
  route: NavRoute;
  onNavigate: (route: NavRoute) => void;
  onLockOrLogout: () => void;
  wifiStatus?: WifiServerStatus | null;
  heldOrdersCount?: number;
  children: React.ReactNode;
}

export function AppShell({
  route,
  onNavigate,
  onLockOrLogout,
  wifiStatus,
  heldOrdersCount = 0,
  children,
}: AppShellProps) {
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const activeShift = useAppStore((s) => s.activeShift);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const startupNotice = useAppStore((s) => s.startupNotice);
  const setStartupNotice = useAppStore((s) => s.setStartupNotice);

  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useRef<HTMLDialogElement | null>(null);

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (!item.roles) return true;
    return user ? item.roles.includes(user.role) : true;
  });

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    if (mobileOpen) {
      if (!drawer.open) drawer.showModal();
    } else if (drawer.open) {
      drawer.close();
    }
  }, [mobileOpen]);

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    const onClose = () => setMobileOpen(false);
    drawer.addEventListener('close', onClose);
    return () => drawer.removeEventListener('close', onClose);
  }, []);

  // Global F1 keyboard shortcut help
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        setShortcutsOpen(!useAppStore.getState().shortcutsOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setShortcutsOpen]);

  const handleSelectNav = (id: NavRoute) => {
    onNavigate(id);
    setMobileOpen(false);
  };

  const renderNavLinks = (collapsed: boolean) => (
    <ul className="flex flex-col gap-1 px-2.5 py-2" role="list">
      {visibleNav.map((item) => {
        const Icon = item.icon;
        const active = route === item.id;
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => handleSelectNav(item.id)}
              aria-current={active ? 'page' : undefined}
              title={collapsed ? item.label : undefined}
              className={cn(
                'group flex w-full items-center gap-3 min-h-10.5 rounded-xl px-3 text-sm font-semibold transition-colors cursor-pointer',
                active
                  ? 'bg-[var(--brand)] text-[var(--brand-ink)] shadow-xs'
                  : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]',
                collapsed && 'justify-center px-0',
              )}
            >
              <Icon className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">{item.label}</span>}
              {!collapsed && item.id === 'pos' && heldOrdersCount > 0 && (
                <span
                  className={cn(
                    'ml-auto rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums shrink-0',
                    active
                      ? 'bg-white/20 text-[var(--brand-ink)]'
                      : 'bg-[var(--brand-soft)] text-[var(--brand)]',
                  )}
                  title="Keranjang parkir / pesanan masuk dari HP"
                >
                  {heldOrdersCount}
                </span>
              )}
              {!collapsed && item.id === 'wifi' && wifiStatus?.running && (
                <span
                  className={cn(
                    'ml-auto h-2 w-2 rounded-full shrink-0',
                    active ? 'bg-white' : 'bg-[var(--success)]',
                  )}
                  aria-label="Server WiFi aktif"
                />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === route)?.label ?? 'Dashboard';

  return (
    <div className="flex min-h-dvh w-full bg-[var(--bg)] text-[var(--ink)]">
      {/* Desktop collapsible sidebar */}
      <aside
        aria-label="Navigasi utama"
        className={cn(
          'no-print hidden lg:flex flex-col shrink-0 border-r border-[var(--border)] bg-[var(--surface)] transition-[width] duration-200 sticky top-0 h-dvh',
          sidebarCollapsed ? 'w-[72px]' : 'w-[248px]',
        )}
      >
        <div
          className={cn(
            'flex items-center h-16 border-b border-[var(--border)] px-3.5 shrink-0',
            sidebarCollapsed ? 'justify-center' : 'justify-between',
          )}
        >
          <BrandLogo
            size={34}
            showText={!sidebarCollapsed}
            subtitle={store?.name || 'Retail POS Offline'}
          />
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Ciutkan sidebar"
              title="Ciutkan menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-subtle)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto py-1">{renderNavLinks(sidebarCollapsed)}</nav>

        <div className="border-t border-[var(--border)] p-2.5 space-y-2 shrink-0">
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Lebarkan sidebar"
              title="Lebarkan menu"
              className="flex w-full h-10 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <PanelLeftOpen className="h-4.5 w-4.5" aria-hidden="true" />
            </button>
          ) : (
            <div className="space-y-2.5">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2">
                <div className="text-[11px] font-semibold text-[var(--ink-muted)] mb-1.5 px-0.5">
                  Warna Tema
                </div>
                <ColorThemePicker variant="dots" />
              </div>

              <div className="rounded-xl bg-[var(--surface-muted)] px-3 py-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--ink)] truncate">
                    {user?.full_name || user?.username}
                  </span>
                  <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand)] shrink-0">
                    {roleLabel(user?.role)}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[var(--ink-subtle)]">
                  <span
                    className="h-2 w-2 rounded-full shrink-0 bg-[var(--success)]"
                    aria-hidden="true"
                  />
                  <span>100% Offline Siap</span>
                </div>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onLockOrLogout}
            title={sidebarCollapsed ? 'Kunci / Keluar' : undefined}
            className={cn(
              'flex w-full items-center gap-2.5 min-h-10 rounded-xl px-3 text-sm font-semibold text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors cursor-pointer',
              sidebarCollapsed && 'justify-center px-0',
            )}
          >
            {user?.has_pin ? (
              <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            {!sidebarCollapsed && <span>{user?.has_pin ? 'Kunci / Ganti Akun' : 'Keluar'}</span>}
          </button>
        </div>
      </aside>

      {/* Mobile slide-over drawer using native modal <dialog> */}
      <dialog
        ref={drawerRef}
        aria-label="Menu navigasi"
        className="tl-drawer lg:hidden"
        onClick={(e) => {
          if (e.target === drawerRef.current) setMobileOpen(false);
        }}
      >
        <div className="flex h-dvh w-[min(18.5rem,84vw)] flex-col bg-[var(--surface)] border-r border-[var(--border)] shadow-2xl">
          <div className="flex items-center justify-between h-16 px-4 border-b border-[var(--border)]">
            <BrandLogo size={32} showText subtitle={store?.name || 'TokoLoka POS'} />
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Tutup menu"
              autoFocus
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto py-2">{renderNavLinks(false)}</nav>
          <div className="border-t border-[var(--border)] p-3 space-y-2.5">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-2">
              <div className="text-[11px] font-semibold text-[var(--ink-muted)] mb-1.5 px-0.5">
                Warna Tema
              </div>
              <ColorThemePicker variant="dots" />
            </div>
            <div className="flex items-center justify-between text-xs px-2 py-1">
              <span className="font-semibold text-[var(--ink)] truncate">{user?.full_name}</span>
              <span className="text-[var(--brand)] font-bold">{roleLabel(user?.role)}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onLockOrLogout();
              }}
              className="flex w-full items-center justify-center gap-2 min-h-10 rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] text-sm font-semibold cursor-pointer"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Kunci / Keluar
            </button>
          </div>
        </div>
      </dialog>

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="tl-topbar no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)]/92 backdrop-blur-md px-3.5 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Buka menu navigasi"
              aria-expanded={mobileOpen}
              className="inline-flex lg:hidden h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ink)] truncate">
                {activeNavLabel}
              </h1>
              <p className="hidden sm:block text-xs text-[var(--ink-subtle)] truncate">
                {store?.name || 'TokoLoka'}
                {store?.tagline ? ` | ${store.tagline}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Live Parked / Mobile Orders Pill */}
            {heldOrdersCount > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('pos')}
                className="inline-flex items-center gap-1.5 min-h-9 rounded-full border border-[var(--brand)]/40 bg-[var(--brand-soft)] px-3 text-xs font-bold text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] transition-colors cursor-pointer"
                title="Klik untuk membuka pesanan masuk dari HP / nota parkir di Kasir POS"
              >
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">{heldOrdersCount} Pesanan Parkir</span>
              </button>
            )}
            {/* Active Shift Pill */}
            <button
              type="button"
              onClick={() => onNavigate('pos')}
              className={cn(
                'hidden md:inline-flex items-center gap-1.5 min-h-9 rounded-full border px-3 text-xs font-semibold transition-colors cursor-pointer',
                activeShift
                  ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-[var(--warning)]',
              )}
              title="Kelola shift kasir di halaman Kasir POS"
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{activeShift ? 'Shift Aktif' : 'Shift Belum Buka'}</span>
            </button>

            {/* WiFi LAN status pill */}
            {(user?.role === 'OWNER' || user?.role === 'MANAGER') && (
              <button
                type="button"
                onClick={() => onNavigate('wifi')}
                className={cn(
                  'hidden sm:inline-flex items-center gap-1.5 min-h-9 rounded-full border px-3 text-xs font-semibold transition-colors cursor-pointer',
                  wifiStatus?.running
                    ? 'border-[var(--brand)]/35 bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]',
                )}
                title="Status server WiFi Lokal untuk HP Scanner"
              >
                {wifiStatus?.running ? (
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden xl:inline">
                  {wifiStatus?.running
                    ? `WiFi Aktif${(wifiStatus.connected_ws_clients ?? 0) > 0 ? ` (${wifiStatus.connected_ws_clients})` : ''}`
                    : 'WiFi Off'}
                </span>
              </button>
            )}

            {/* Realtime WS dot */}
            <span
              className="hidden xl:inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ink-muted)]"
              title={wsConnected ? 'Koneksi realtime aktif' : 'Mode offline lokal siap digunakan'}
            >
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  wsConnected ? 'bg-[var(--success)]' : 'bg-[var(--brand)]',
                )}
                aria-hidden="true"
              />
              {wsConnected ? 'Live' : 'Offline Siap'}
            </span>

            {/* Customer Display button */}
            <button
              type="button"
              onClick={() => {
                const url = `${window.location.origin}${window.location.pathname}#/display`;
                window.open(url, 'tokoloka-display', 'noopener,width=1024,height=720');
              }}
              aria-label="Buka Layar Pembeli"
              title="Buka Layar Pembeli (monitor kedua / tab baru)"
              className="hidden sm:inline-flex items-center gap-1.5 min-h-10 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--brand)] hover:border-[var(--brand)]/40 transition-colors cursor-pointer"
            >
              <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden 2xl:inline">Layar Pembeli</span>
            </button>

            {/* Keyboard shortcut button */}
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Pintasan keyboard (F1)"
              title="Pintasan keyboard (F1)"
              className="hidden sm:inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
            >
              <Keyboard className="h-4.5 w-4.5" aria-hidden="true" />
            </button>

            <ThemeToggle variant="icon" />

            <button
              type="button"
              onClick={onLockOrLogout}
              aria-label="Kunci layar atau keluar"
              title={`Akun: ${user?.full_name || user?.username} (${roleLabel(user?.role)})`}
              className="inline-flex lg:hidden h-10 w-10 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
            >
              <Lock className="h-4.5 w-4.5" aria-hidden="true" />
            </button>
          </div>
        </header>

        <main className={cn('flex-1 min-w-0', route === 'pos' ? 'p-2.5 sm:p-3.5' : 'p-4 sm:p-6')}>
          {startupNotice && (
            <div
              role="status"
              className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-3 text-xs text-[var(--ink)]"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-bold text-[var(--warning)]">Pemulihan Otomatis Startup</div>
                  <p className="mt-0.5 text-[var(--ink-muted)] leading-relaxed">{startupNotice}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStartupNotice(null)}
                aria-label="Tutup pemberitahuan"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-black/5 cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
          {children}
        </main>
      </div>

      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
