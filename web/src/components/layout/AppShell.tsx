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
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShoppingCart,
  Smartphone,
  Wallet,
  Warehouse,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../lib/store';
import { roleLabel } from '../../lib/format';
import { StoreLogo, ThemeToggle } from '../ui';
import { ShortcutsDialog } from './ShortcutsDialog';
import type { NavRoute, WifiServerStatus } from '../../types';

interface NavItem {
  id: NavRoute;
  label: string;
  group: 'Harian' | 'Barang & Relasi' | 'Kelola';
  icon: React.ComponentType<{ className?: string }>;
  roles?: ('OWNER' | 'MANAGER' | 'CASHIER')[];
}

const NAV_GROUPS: readonly ('Harian' | 'Barang & Relasi' | 'Kelola')[] = [
  'Harian',
  'Barang & Relasi',
  'Kelola',
];

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Beranda', group: 'Harian', icon: LayoutDashboard },
  { id: 'pos', label: 'Kasir', group: 'Harian', icon: ShoppingCart },
  { id: 'cash', label: 'Kas & Pengeluaran', group: 'Harian', icon: Wallet },
  { id: 'products', label: 'Daftar Barang', group: 'Barang & Relasi', icon: Package },
  { id: 'inventory', label: 'Stok & Kulakan', group: 'Barang & Relasi', icon: Warehouse },
  { id: 'categories', label: 'Pelanggan & Suplier', group: 'Barang & Relasi', icon: FolderKanban },
  { id: 'excel', label: 'Import / Export Excel', group: 'Barang & Relasi', icon: FileSpreadsheet, roles: ['OWNER', 'MANAGER'] },
  { id: 'reports', label: 'Laporan', group: 'Kelola', icon: BarChart3, roles: ['OWNER', 'MANAGER'] },
  { id: 'wifi', label: 'Kasir HP (WiFi)', group: 'Kelola', icon: Smartphone, roles: ['OWNER', 'MANAGER'] },
  { id: 'settings', label: 'Pengaturan', group: 'Kelola', icon: Settings, roles: ['OWNER', 'MANAGER'] },
];

export interface AppShellProps {
  route: NavRoute;
  onNavigate: (route: NavRoute, query?: string) => void;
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
  const posCartCount = useAppStore((s) => s.posDraft.cart.length);
  const shortcutsOpen = useAppStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const startupNotice = useAppStore((s) => s.startupNotice);
  const setStartupNotice = useAppStore((s) => s.setStartupNotice);

  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useRef<HTMLDialogElement | null>(null);

  const connectedClients =
    wifiStatus?.connected_clients ?? wifiStatus?.connected_ws_clients ?? 0;
  const isWifiLanActive = Boolean(
    wifiStatus?.running &&
      !wifiStatus?.is_loopback_only &&
      wifiStatus?.primary_ip &&
      wifiStatus.primary_ip !== '127.0.0.1',
  );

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

  // Auto-collapse sidebar on Kasir for smaller viewports (< 1280px) to give POS maximum space
  useEffect(() => {
    if (
      route === 'pos' &&
      typeof window !== 'undefined' &&
      window.innerWidth < 1280 &&
      !useAppStore.getState().sidebarCollapsed
    ) {
      useAppStore.getState().setSidebarCollapsed(true);
    }
  }, [route]);

  const handleSelectNav = (id: NavRoute) => {
    onNavigate(id);
    setMobileOpen(false);
  };

  const renderNavLinks = (collapsed: boolean) => (
    <div className="flex flex-col gap-2 px-2.5 py-1.5">
      {NAV_GROUPS.map((groupName) => {
        const groupItems = visibleNav.filter((i) => i.group === groupName);
        if (groupItems.length === 0) return null;
        return (
          <div key={groupName}>
            {!collapsed && (
              <div className="px-3 pb-0.5 text-[11px] font-bold leading-tight tracking-wide text-[var(--ink-subtle)]">
                {groupName}
              </div>
            )}
            <ul className="flex flex-col gap-0.5" role="list">
              {groupItems.map((item) => {
                const Icon = item.icon;
                const active = route === item.id;
                const posBadgeCount =
                  item.id === 'pos'
                    ? posCartCount > 0 && route !== 'pos'
                      ? posCartCount
                      : heldOrdersCount
                    : 0;
                const posBadgeTitle =
                  posCartCount > 0 && route !== 'pos'
                    ? `${posCartCount} jenis barang tersimpan di keranjang kasir`
                    : 'Pesanan tertahan / kiriman dari HP';
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectNav(item.id)}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? item.label : undefined}
                      className={cn(
                        'group flex w-full items-center gap-3 min-h-11 lg:min-h-10 rounded-xl px-3 text-sm font-semibold transition-colors cursor-pointer',
                        active
                          ? 'bg-[var(--brand)] text-[var(--brand-ink)] shadow-xs'
                          : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]',
                        collapsed && 'justify-center px-0',
                      )}
                    >
                      <Icon className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                      {!collapsed && item.id === 'pos' && posBadgeCount > 0 && (
                        <span
                          className={cn(
                            'ml-auto rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums shrink-0',
                            active
                              ? 'bg-[var(--brand-ink)]/15 text-[var(--brand-ink)]'
                              : posCartCount > 0 && route !== 'pos'
                                ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                                : 'bg-[var(--brand-soft)] text-[var(--brand)]',
                          )}
                          title={posBadgeTitle}
                        >
                          {posBadgeCount}
                        </span>
                      )}
                      {!collapsed && item.id === 'wifi' && isWifiLanActive && (
                        <span
                          className={cn(
                            'ml-auto h-2 w-2 rounded-full shrink-0',
                            active ? 'bg-[var(--brand-ink)]' : 'bg-[var(--success)]',
                          )}
                          aria-label="Server WiFi aktif"
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === route)?.label ?? 'Beranda';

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
          <div className="flex items-center gap-2.5 min-w-0">
            <StoreLogo
              logoPath={store?.logo_path}
              storeName={store?.name}
              size={34}
            />
            {!sidebarCollapsed && (
              <div className="min-w-0 leading-tight">
                <div className="text-base font-extrabold tracking-tight text-[var(--ink)] truncate">
                  Saku<span className="text-[var(--brand)]">Toko</span>
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-subtle)] truncate">
                  {store?.name || 'Kasir Toko'}
                </div>
              </div>
            )}
          </div>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Ciutkan sidebar"
              title="Ciutkan menu"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--ink-subtle)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto py-0.5">{renderNavLinks(sidebarCollapsed)}</nav>

        <div className="border-t border-[var(--border)] p-2 space-y-1.5 shrink-0">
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
            <div className="rounded-xl bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[var(--ink)] truncate">
                  {user?.full_name || user?.username}
                </span>
                <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand)] shrink-0">
                  {roleLabel(user?.role)}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-subtle)]">
                <span
                  className="h-2 w-2 rounded-full shrink-0 bg-[var(--success)]"
                  aria-hidden="true"
                />
                <span>{isWifiLanActive ? 'WiFi Aktif' : 'Data lokal siap'}</span>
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
            <div className="flex items-center gap-2.5 min-w-0">
              <StoreLogo
                logoPath={store?.logo_path}
                storeName={store?.name}
                size={32}
              />
              <div className="min-w-0 leading-tight">
                <div className="text-base font-extrabold tracking-tight text-[var(--ink)] truncate">
                  Saku<span className="text-[var(--brand)]">Toko</span>
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-subtle)] truncate">
                  {store?.name || 'SakuToko'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Tutup menu"
              autoFocus
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto py-2">{renderNavLinks(false)}</nav>
          <div className="border-t border-[var(--border)] p-3 space-y-2.5">
            <div className="flex items-center justify-between text-xs px-2 py-1">
              <span className="font-semibold text-[var(--ink)] truncate">
                {user?.full_name || user?.username}
              </span>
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
              {user?.has_pin ? (
                <Lock className="h-4 w-4" aria-hidden="true" />
              ) : (
                <LogOut className="h-4 w-4" aria-hidden="true" />
              )}
              {user?.has_pin ? 'Kunci / Ganti Akun' : 'Keluar'}
            </button>
          </div>
        </div>
      </dialog>

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="tl-topbar no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Buka menu navigasi"
              aria-expanded={mobileOpen}
              className="inline-flex lg:hidden h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ink)] truncate">
                {activeNavLabel}
              </h1>
              <p className="hidden sm:block text-xs text-[var(--ink-subtle)] truncate">
                {store?.name || 'SakuToko'}
                {store?.tagline ? ` | ${store.tagline}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Active Cart Resume Pill when browsing another page */}
            {posCartCount > 0 && route !== 'pos' && (
              <button
                type="button"
                onClick={() => onNavigate('pos')}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-full border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 text-xs font-bold text-[var(--warning)] hover:opacity-90 transition-opacity cursor-pointer"
                title="Keranjang belanja Anda masih tersimpan. Klik untuk lanjut ke Kasir."
              >
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">Keranjang ({posCartCount})</span>
              </button>
            )}
            {/* Live Held / Mobile Orders Pill */}
            {heldOrdersCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (route === 'pos') {
                    window.dispatchEvent(new CustomEvent('sakutoko:open-holds'));
                  } else {
                    onNavigate('pos', 'action=holds');
                  }
                }}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-full border border-[var(--brand)]/40 bg-[var(--brand-soft)] px-3 text-xs font-bold text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--brand-ink)] transition-colors cursor-pointer"
                title="Klik untuk membuka pesanan masuk dari HP atau pesanan tertahan"
              >
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">{heldOrdersCount} Pesanan Tertahan</span>
              </button>
            )}
            {/* Active Shift Pill */}
            <button
              type="button"
              onClick={() => {
                if (route === 'pos') {
                  window.dispatchEvent(new CustomEvent('sakutoko:open-shift'));
                } else {
                  onNavigate('pos', 'action=shift');
                }
              }}
              className={cn(
                'hidden md:inline-flex items-center gap-1.5 min-h-10 rounded-full border px-3 text-xs font-semibold transition-colors cursor-pointer',
                activeShift
                  ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-[var(--warning)]',
              )}
              title={activeShift ? 'Lihat atau tutup shift kasir' : 'Buka shift kasir'}
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{activeShift ? 'Shift Aktif' : 'Buka Shift'}</span>
            </button>

            {/* WiFi LAN status pill */}
            {(user?.role === 'OWNER' || user?.role === 'MANAGER') && (
              <button
                type="button"
                onClick={() => onNavigate('wifi')}
                className={cn(
                  'hidden sm:inline-flex items-center gap-1.5 min-h-10 rounded-full border px-3 text-xs font-semibold transition-colors cursor-pointer',
                  isWifiLanActive
                    ? 'border-[var(--brand)]/35 bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]',
                )}
                title="Sambungkan HP petugas lewat WiFi toko"
              >
                {isWifiLanActive ? (
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden xl:inline">
                  {isWifiLanActive
                    ? `WiFi Aktif${connectedClients > 0 ? ` (${connectedClients} HP)` : ''}`
                    : 'WiFi Mati'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Panduan pintasan keyboard (F1)"
              title="Pintasan keyboard (F1)"
              className="hidden sm:inline-flex h-11 w-11 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
            >
              <Keyboard className="h-4.5 w-4.5" aria-hidden="true" />
            </button>

            <ThemeToggle variant="icon" />

            <button
              type="button"
              onClick={onLockOrLogout}
              aria-label="Kunci layar atau keluar"
              title={`Akun: ${user?.full_name || user?.username} (${roleLabel(user?.role)})`}
              className="inline-flex lg:hidden h-11 w-11 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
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
                  <div className="font-bold text-[var(--warning)]">Pemulihan Data Otomatis</div>
                  <p className="mt-0.5 text-[var(--ink-muted)] leading-relaxed">{startupNotice}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStartupNotice(null)}
                aria-label="Tutup pemberitahuan"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-black/5 cursor-pointer"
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
