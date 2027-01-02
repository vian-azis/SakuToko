import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  FileSpreadsheet,
  Package,
  PackagePlus,
  ShoppingCart,
  Smartphone,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import {
  formatDateIndo,
  formatNumber,
  formatRupiah,
  formatRupiahCompact,
  formatTimeIndo,
  paymentMethodLabel,
  toIsoDateInput,
} from '../lib/format';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Skeleton,
  TableContainer,
} from '../components/ui';
import type { NavRoute } from '../types';

type PeriodKey = 'today' | '7d' | '30d' | 'month';

function getDateRange(period: PeriodKey): { date_from: string; date_to: string } {
  const now = new Date();
  const to = toIsoDateInput(now);
  if (period === 'today') return { date_from: to, date_to: to };
  if (period === '7d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 6);
    return { date_from: toIsoDateInput(d), date_to: to };
  }
  if (period === '30d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 29);
    return { date_from: toIsoDateInput(d), date_to: to };
  }
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  return { date_from: toIsoDateInput(first), date_to: to };
}

export function DashboardPage({ onNavigate }: { onNavigate: (route: NavRoute, query?: string) => void }) {
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const canSeeProfit = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [period, setPeriod] = useState<PeriodKey>('7d');
  const range = useMemo(() => getDateRange(period), [period]);

  // F8 shortcut -> open Kasir directly from Dashboard
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F8') {
        e.preventDefault();
        onNavigate('pos');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onNavigate]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['dashboard', range.date_from, range.date_to],
    queryFn: () => api.reports.dashboard(range),
    refetchInterval: 45_000,
  });

  const periodOptions: { id: PeriodKey; label: string }[] = [
    { id: 'today', label: 'Hari Ini' },
    { id: '7d', label: '7 Hari' },
    { id: '30d', label: '30 Hari' },
    { id: 'month', label: 'Bulan Ini' },
  ];

  const chartData = useMemo(() => {
    if (!data?.daily_series) return [];
    return data.daily_series.map((p) => ({
      ...p,
      label: formatDateIndo(p.date).replace(/\s\d{4}$/, ''),
    }));
  }, [data?.daily_series]);

  const hourlyData = useMemo(() => {
    if (!data?.hourly_distribution?.length) return [];
    return data.hourly_distribution.map((h) => ({
      ...h,
      label: `${String(h.hour).padStart(2, '0')}:00`,
    }));
  }, [data?.hourly_distribution]);

  const paymentBreakdown = useMemo(() => {
    const rows = data?.payment_breakdown ?? [];
    const total = rows.reduce((s, r) => s + r.amount, 0);
    return rows.map((r) => ({
      ...r,
      pct: total > 0 ? Math.round((r.amount / total) * 100) : 0,
    }));
  }, [data?.payment_breakdown]);

  const recentHeld = data?.recent_held_orders ?? [];
  const cashierPerf = data?.cashier_performance ?? [];
  const overdueDebtsCount = (data?.due_debts ?? []).filter((d) => d.overdue).length;

  const urgentCount =
    (data?.held_orders_count ? 1 : 0) +
    (data?.low_stock_count ? 1 : 0) +
    ((data?.due_debts?.length ?? 0) > 0 || (data?.customer_debt_total ?? 0) > 0 ? 1 : 0) +
    (data?.expiring_count ? 1 : 0);

  return (
    <div className="space-y-6 max-w-[1440px] mx-auto">
      {/* Header & Period Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--ink)]">
            Halo, {user?.full_name || user?.username}
          </h2>
          <p className="text-sm text-[var(--ink-muted)] mt-0.5">
            {store?.name || 'SakuToko'} · {formatDateIndo(range.date_from)}
            {range.date_from !== range.date_to ? ` s.d. ${formatDateIndo(range.date_to)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Filter periode ringkasan"
            className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1"
          >
            {periodOptions.map((opt) => {
              const active = period === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPeriod(opt.id)}
                  className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <Button
            onClick={() => onNavigate('pos')}
            leftIcon={<ShoppingCart className="h-4 w-4" aria-hidden="true" />}
          >
            Buka Kasir
          </Button>
        </div>
      </div>

      {/* Quick Action Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {[
          {
            label: 'Kasir',
            desc: 'Transaksi baru (F8)',
            icon: ShoppingCart,
            route: 'pos' as NavRoute,
            show: true,
          },
          {
            label: 'Tambah Barang',
            desc: 'Harga & stok',
            icon: PackagePlus,
            route: 'products' as NavRoute,
            show: true,
          },
          {
            label: 'Import Excel',
            desc: 'Unggah .xlsx / .csv',
            icon: FileSpreadsheet,
            route: 'excel' as NavRoute,
            show: canSeeProfit,
          },
          {
            label: 'Sambung HP',
            desc: 'Scan QR WiFi',
            icon: Smartphone,
            route: 'wifi' as NavRoute,
            show: canSeeProfit,
          },
        ]
          .filter((s) => s.show)
          .map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => onNavigate(item.route)}
                className="tl-surface group flex items-center gap-3 rounded-xl p-3.5 text-left hover:border-[var(--brand)] transition-colors cursor-pointer min-h-14"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] group-hover:bg-[var(--brand)] group-hover:text-[var(--brand-ink)] transition-colors">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0 leading-snug">
                  <div className="text-sm font-bold text-[var(--ink)]">{item.label}</div>
                  <div className="text-xs text-[var(--ink-subtle)]">{item.desc}</div>
                </div>
              </button>
            );
          })}
      </div>

      {isError && (
        <Card className="border-[var(--danger)]/40 bg-[var(--danger-soft)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--danger)]">
                Gagal memuat ringkasan toko
              </p>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                {error instanceof Error ? error.message : 'Periksa koneksi ke database lokal.'}
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => refetch()}>
              Coba Lagi
            </Button>
          </div>
        </Card>
      )}

      {isLoading || !data ? (
        <div className="grid xl:grid-cols-12 gap-5">
          <Skeleton className="xl:col-span-7 h-80 rounded-2xl" />
          <Skeleton className="xl:col-span-5 h-80 rounded-2xl" />
        </div>
      ) : (
        <>
          {/* Editorial Asymmetric Focal Block: Hero Revenue & Trend (Left 7) + "Perlu Diurus Sekarang" Action Center (Right 5) */}
          <div className="grid xl:grid-cols-12 gap-5">
            <Card className="xl:col-span-7 flex flex-col justify-between space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                    Omzet Penjualan ({periodOptions.find((p) => p.id === period)?.label})
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
                    <span className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[var(--ink)] tabular-nums">
                      {formatRupiah(data.revenue_total)}
                    </span>
                    {typeof data.revenue_change_pct === 'number' && (
                      <Badge
                        tone={data.revenue_change_pct >= 0 ? 'success' : 'danger'}
                        className="tabular-nums"
                      >
                        {data.revenue_change_pct >= 0 ? (
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {data.revenue_change_pct >= 0 ? '+' : ''}
                        {data.revenue_change_pct.toFixed(1)}% vs periode lalu
                      </Badge>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-muted)] tabular-nums">
                    <span>
                      <strong className="text-[var(--ink)]">
                        {formatNumber(data.transactions_count, 0)}
                      </strong>{' '}
                      nota selesai
                    </span>
                    <span>
                      Rata-rata belanja:{' '}
                      <strong className="text-[var(--ink)]">{formatRupiah(data.avg_basket)}</strong>
                    </span>
                    {canSeeProfit && (
                      <>
                        <span>
                          Laba Kotor:{' '}
                          <strong className="text-[var(--success)]">
                            {formatRupiah(data.gross_profit)}
                          </strong>
                        </span>
                        <span>
                          Laba Bersih:{' '}
                          <strong
                            className={
                              data.net_profit >= 0
                                ? 'text-[var(--success)]'
                                : 'text-[var(--danger)]'
                            }
                          >
                            {formatRupiah(data.net_profit)}
                          </strong>
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {canSeeProfit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onNavigate('reports')}
                    rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Laporan Lengkap
                  </Button>
                )}
              </div>

              <div>
                <div className="text-xs font-bold text-[var(--ink)] mb-2">
                  Tren Penjualan Harian
                </div>
                {chartData.length === 0 ? (
                  <EmptyState
                    icon={<TrendingUp className="h-5 w-5" />}
                    title="Belum ada transaksi di periode ini"
                    description="Mulai transaksi di Kasir POS agar grafik penjualan terisi otomatis."
                    action={
                      <Button size="sm" onClick={() => onNavigate('pos')}>
                        Buka Kasir
                      </Button>
                    }
                    className="py-8"
                  />
                ) : (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="tlBrandArea" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="var(--brand)" stopOpacity={0.28} />
                            <stop offset="95%" stopColor="var(--brand)" stopOpacity={0.02} />
                          </linearGradient>
                          <linearGradient id="tlSuccessArea" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="var(--success)" stopOpacity={0.22} />
                            <stop offset="95%" stopColor="var(--success)" stopOpacity={0.02} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 12, fill: 'var(--ink-subtle)' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={(v: number) => formatRupiahCompact(v).replace('Rp ', '')}
                          tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
                          axisLine={false}
                          tickLine={false}
                          width={60}
                        />
                        <Tooltip
                          formatter={(val: number, name: string) => [
                            formatRupiah(val),
                            name === 'revenue' ? 'Omzet' : 'Laba Kotor',
                          ]}
                          contentStyle={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            borderRadius: 12,
                            fontSize: 12,
                            color: 'var(--ink)',
                          }}
                          labelStyle={{ color: 'var(--ink)', fontWeight: 700 }}
                          itemStyle={{ color: 'var(--ink-muted)' }}
                        />
                        <Area
                          type="monotone"
                          dataKey="revenue"
                          stroke="var(--brand)"
                          strokeWidth={2.5}
                          fill="url(#tlBrandArea)"
                        />
                        {canSeeProfit && (
                          <Area
                            type="monotone"
                            dataKey="gross_profit"
                            stroke="var(--success)"
                            strokeWidth={2}
                            fill="url(#tlSuccessArea)"
                          />
                        )}
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </Card>

            {/* Right 5 cols: "Perlu Diurus Sekarang" Action Center */}
            <Card className="xl:col-span-5 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <CardHeader
                  title={data.active_products === 0 && urgentCount === 0 ? 'Mulai Cepat' : 'Perlu Diurus'}
                  action={
                    <Badge
                      tone={
                        urgentCount > 0
                          ? 'warning'
                          : data.active_products === 0
                            ? 'brand'
                            : 'success'
                      }
                    >
                      {urgentCount > 0
                        ? `${urgentCount} Prioritas`
                        : data.active_products === 0
                          ? '3 Langkah'
                          : 'Aman'}
                    </Badge>
                  }
                />

                {urgentCount === 0 && data.active_products === 0 ? (
                  <div className="space-y-2.5">
                    <p className="text-xs text-[var(--ink-muted)]">
                      Toko Anda masih kosong. Lengkapi 3 langkah singkat berikut untuk mulai berjualan:
                    </p>
                    {[
                      {
                        step: 1,
                        title: 'Tambah Daftar Barang',
                        desc: 'Input barang satu per satu atau import cepat dari Excel.',
                        actionLabel: 'Tambah Barang',
                        onClick: () => onNavigate('products'),
                      },
                      {
                        step: 2,
                        title: 'Atur Struk, Rekening & QRIS',
                        desc: 'Pasang QRIS toko, rekening transfer, dan ukuran printer struk.',
                        actionLabel: 'Pengaturan',
                        onClick: () => onNavigate('settings'),
                        hide: !canSeeProfit,
                      },
                      {
                        step: 3,
                        title: 'Buka Shift & Transaksi Kasir',
                        desc: 'Buka modal laci awal lalu layani pembeli (pintasan F8).',
                        actionLabel: 'Buka Kasir',
                        onClick: () => onNavigate('pos'),
                      },
                    ]
                      .filter((it) => !it.hide)
                      .map((it) => (
                        <div
                          key={it.step}
                          className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 p-3 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-[var(--brand-ink)] text-xs font-extrabold tabular-nums">
                              {it.step}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[var(--ink)]">{it.title}</div>
                              <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">{it.desc}</div>
                            </div>
                          </div>
                          <Button size="sm" variant="outline" onClick={it.onClick}>
                            {it.actionLabel}
                          </Button>
                        </div>
                      ))}
                  </div>
                ) : urgentCount === 0 ? (
                  <div className="rounded-xl border border-[var(--success)]/30 bg-[var(--success-soft)] p-4 flex items-start gap-3">
                    <CheckCircle2 className="h-5 w-5 text-[var(--success)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="text-xs leading-relaxed">
                      <div className="font-bold text-[var(--success)]">Semua Aman</div>
                      <p className="text-[var(--ink-muted)] mt-0.5">
                        Stok aman, tidak ada nota parkir atau tagihan jatuh tempo.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {/* 1. Parked / Mobile Staff Carts */}
                    {data.held_orders_count > 0 && (
                      <div className="rounded-xl border border-[var(--brand)]/35 bg-[var(--brand-soft)] p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[var(--brand)]">
                              {data.held_orders_count} Keranjang Masuk / Parkir
                            </div>
                            <div className="text-xs text-[var(--ink-muted)]">
                              Pesanan dari HP petugas atau kasir siap dibayar
                            </div>
                          </div>
                          <Button size="sm" onClick={() => onNavigate('pos', 'action=holds')}>
                            Buka Kasir
                          </Button>
                        </div>
                        {recentHeld.slice(0, 2).map((h) => (
                          <div
                            key={h.id}
                            className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)]/90 px-2.5 py-1.5 text-xs border border-[var(--border)]"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-semibold text-[var(--ink)]">{h.user_name}</span>
                              {h.notes ? (
                                <span className="text-[var(--ink-muted)]"> ({h.notes})</span>
                              ) : null}
                            </div>
                            <span className="font-bold text-[var(--brand)] tabular-nums shrink-0">
                              {formatRupiah(h.grand_total)} · {formatTimeIndo(h.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* 2. Low Stock */}
                    {data.low_stock_count > 0 && (
                      <div className="rounded-xl border border-[var(--warning)]/35 bg-[var(--warning-soft)] p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[var(--warning)]">
                            {data.low_stock_count} Barang Stok Menipis
                          </div>
                          <div className="text-xs text-[var(--ink-muted)] truncate">
                            {data.low_stock_alerts[0]
                              ? `Termasuk ${data.low_stock_alerts[0].product_name} (sisa ${formatNumber(data.low_stock_alerts[0].stock_qty)} ${data.low_stock_alerts[0].base_unit})`
                              : 'Segera buat pesanan restock ke suplier'}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onNavigate('inventory')}
                        >
                          Pesan Stok
                        </Button>
                      </div>
                    )}

                    {/* 3. Due Debts / Kasbon */}
                    {(data.due_debts.length > 0 || data.customer_debt_total > 0) && (
                      <div className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[var(--danger)]">
                            Kasbon &amp; Tagihan ({data.due_debts.length} nota
                            {overdueDebtsCount > 0 ? `, ${overdueDebtsCount} lewat` : ''})
                          </div>
                          <div className="text-xs text-[var(--ink-muted)] tabular-nums">
                            Piutang pelanggan: {formatRupiah(data.customer_debt_total)}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onNavigate('categories', 'tab=customers&filter=debt')}
                        >
                          Lihat Kasbon
                        </Button>
                      </div>
                    )}

                    {/* 4. Expiring Items */}
                    {data.expiring_count > 0 && (
                      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[var(--ink)]">
                            {data.expiring_count} Barang Dekat Kedaluwarsa
                          </div>
                          <div className="text-xs text-[var(--ink-muted)]">
                            Prioritaskan penjualan dalam 30 hari ke depan
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onNavigate('products', 'filter=expiring')}
                        >
                          Cek Barang
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Compact Operational Footnote */}
              <div className="grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-3 text-center">
                <button
                  type="button"
                  onClick={() => onNavigate('products')}
                  className="rounded-lg bg-[var(--surface-muted)] p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Produk Aktif</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatNumber(data.active_products, 0)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('categories', 'tab=customers&filter=debt')}
                  className="rounded-lg bg-[var(--surface-muted)] p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Piutang Kasbon</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiahCompact(data.customer_debt_total)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('categories', 'tab=suppliers&filter=debt')}
                  className="rounded-lg bg-[var(--surface-muted)] p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Hutang Suplier</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiahCompact(data.supplier_debt_total)}
                  </div>
                </button>
              </div>
            </Card>
          </div>

          {/* Professional Business Analytics Row: Payment Mix + Cashier/Staff Performance + Peak Hours */}
          <div className="grid lg:grid-cols-12 gap-5">
            {/* Payment Method Breakdown */}
            <Card className="lg:col-span-4">
              <CardHeader
                title="Metode Bayar"
                action={<Wallet className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />}
              />
              {paymentBreakdown.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-6 text-center">
                  Belum ada catatan pembayaran pada periode ini.
                </p>
              ) : (
                <ul className="space-y-3">
                  {paymentBreakdown.map((pm) => (
                    <li key={pm.method} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-[var(--ink)]">
                          {paymentMethodLabel(pm.method)}
                        </span>
                        <span className="tabular-nums text-[var(--ink-muted)]">
                          <strong className="text-[var(--ink)]">{formatRupiah(pm.amount)}</strong> (
                          {pm.pct}%)
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--brand)] transition-[width]"
                          style={{ width: `${Math.max(pm.pct, 4)}%` }}
                        />
                      </div>
                      <div className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                        {formatNumber(pm.count, 0)} transaksi
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Cashier & Mobile Staff Performance */}
            <Card className="lg:col-span-4">
              <CardHeader
                title="Performa Petugas"
                action={<Users className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />}
              />
              {cashierPerf.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-6 text-center">
                  Belum ada transaksi tercatat pada periode ini.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] max-h-56 overflow-y-auto pr-1">
                  {cashierPerf.map((row, idx) => (
                    <li key={`${row.user_id}-${idx}`} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-bold text-[var(--ink)] truncate">{row.user_name}</div>
                        <div className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                          {formatNumber(row.transactions, 0)} nota · rata-rata{' '}
                          {formatRupiah(row.avg_basket)}
                        </div>
                      </div>
                      <span className="font-extrabold text-[var(--brand)] tabular-nums shrink-0">
                        {formatRupiah(row.revenue)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Peak Hours Distribution */}
            <Card className="lg:col-span-4">
              <CardHeader
                title="Jam Ramai"
                subtitle="Nota per jam"
                action={<Clock className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />}
              />
              {hourlyData.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-6 text-center">
                  Data jam ramai muncul otomatis setelah ada penjualan.
                </p>
              ) : (
                <div className="h-48 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={hourlyData} margin={{ top: 6, right: 4, left: -24, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(val: number, name: string) => [
                          name === 'transactions' ? `${val} nota` : formatRupiah(val),
                          name === 'transactions' ? 'Transaksi' : 'Omzet',
                        ]}
                        contentStyle={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          borderRadius: 10,
                          fontSize: 12,
                          color: 'var(--ink)',
                        }}
                        labelStyle={{ color: 'var(--ink)', fontWeight: 700 }}
                        itemStyle={{ color: 'var(--ink-muted)' }}
                      />
                      <Bar dataKey="transactions" fill="var(--brand)" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>

          {/* Bottom Operational Tables: Top Products + Low Stock with Status Bars */}
          <div className="grid xl:grid-cols-12 gap-5">
            <Card className="xl:col-span-5">
              <CardHeader
                title="Barang Terlaris"
                action={<Package className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />}
              />
              {data.top_products.length === 0 ? (
                <p className="text-sm text-[var(--ink-muted)] py-8 text-center">
                  Belum ada barang terjual pada periode ini.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] max-h-72 overflow-y-auto pr-1">
                  {data.top_products.map((item, idx) => (
                    <li key={item.product_id} className="flex items-center gap-3 py-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-xs font-extrabold text-[var(--brand)] tabular-nums">
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-[var(--ink)] truncate">
                          {item.product_name}
                        </div>
                        <div className="text-xs text-[var(--ink-subtle)] tabular-nums">
                          {formatNumber(item.qty_sold)} {item.base_unit}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs font-bold text-[var(--ink)] tabular-nums">
                          {formatRupiah(item.revenue)}
                        </div>
                        {canSeeProfit && (
                          <div className="text-[11px] font-medium text-[var(--success)] tabular-nums">
                            +{formatRupiah(item.gross_profit)}
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="xl:col-span-7">
              <CardHeader
                title="Stok Menipis"
                action={
                  <div className="flex items-center gap-2">
                    <Badge tone={data.low_stock_alerts.length > 0 ? 'warning' : 'success'}>
                      {data.low_stock_alerts.length} item
                    </Badge>
                    {canSeeProfit && data.low_stock_alerts.length > 0 && (
                      <Button size="sm" variant="outline" onClick={() => onNavigate('inventory')}>
                        Buka Saran PO
                      </Button>
                    )}
                  </div>
                }
              />
              {data.low_stock_alerts.length === 0 ? (
                <p className="text-sm text-[var(--success)] py-6 text-center">
                  Semua stok produk masih berada di atas batas minimum.
                </p>
              ) : (
                <TableContainer caption="Produk stok menipis" maxHeightClass="max-h-72">
                  <thead>
                    <tr>
                      <th>Barang</th>
                      <th>Rak</th>
                      <th className="text-right">Sisa / Min</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.low_stock_alerts.slice(0, 10).map((row) => {
                      const isEmpty = row.stock_qty <= 0;
                      const pct =
                        row.min_stock > 0
                          ? Math.min(100, Math.max(0, Math.round((row.stock_qty / row.min_stock) * 100)))
                          : 0;
                      return (
                        <tr key={row.product_id}>
                          <td>
                            <div className="font-semibold text-[var(--ink)]">{row.product_name}</div>
                            <div className="text-xs text-[var(--ink-subtle)] font-mono">{row.product_sku}</div>
                          </td>
                          <td className="text-[var(--ink-muted)]">{row.rack_location || '-'}</td>
                          <td className="text-right tabular-nums">
                            <span className="font-bold text-[var(--danger)]">
                              {formatNumber(row.stock_qty)}
                            </span>{' '}
                            <span className="text-xs text-[var(--ink-subtle)]">
                              / {formatNumber(row.min_stock)} {row.base_unit}
                            </span>
                            <div className="mt-1 h-1.5 w-20 ml-auto rounded-full bg-[var(--surface-muted)] overflow-hidden">
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: isEmpty ? 'var(--danger)' : 'var(--warning)',
                                }}
                              />
                            </div>
                          </td>
                          <td>
                            <Badge tone={isEmpty ? 'danger' : 'warning'}>
                              {isEmpty ? 'Habis' : 'Menipis'}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </TableContainer>
              )}
            </Card>
          </div>

          {/* Expiry + Due Debts + Slow Moving */}
          <div className="grid lg:grid-cols-2 gap-5">
            <Card>
              <CardHeader
                title="Dekat Kedaluwarsa"
                subtitle="30 hari ke depan"
                action={
                  <Badge tone={data.expiry_alerts.length > 0 ? 'danger' : 'success'}>
                    <CalendarClock className="h-3 w-3" aria-hidden="true" />
                    {data.expiry_alerts.length} item
                  </Badge>
                }
              />
              {data.expiry_alerts.length === 0 ? (
                <p className="text-sm text-[var(--ink-muted)] py-3">
                  Tidak ada barang yang mendekati tanggal kedaluwarsa.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] max-h-48 overflow-y-auto">
                  {data.expiry_alerts.slice(0, 6).map((item) => (
                    <li
                      key={item.product_id}
                      className="flex items-center justify-between gap-2 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--ink)] truncate">
                          {item.product_name}
                        </div>
                        <div className="text-xs text-[var(--ink-subtle)] tabular-nums">
                          Stok: {formatNumber(item.stock_qty)} {item.base_unit}
                        </div>
                      </div>
                      <Badge tone={item.days_left <= 7 ? 'danger' : 'warning'}>
                        {item.days_left < 0
                          ? `Lewat ${Math.abs(item.days_left)} hr`
                          : `${item.days_left} hr lagi`}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardHeader
                title="Kasbon &amp; Hutang"
                subtitle="Jatuh tempo terdekat"
                action={
                  <Badge tone={data.due_debts.length > 0 ? 'warning' : 'neutral'}>
                    <CreditCard className="h-3 w-3" aria-hidden="true" />
                    {data.due_debts.length} nota
                  </Badge>
                }
              />
              {data.due_debts.length === 0 ? (
                <p className="text-sm text-[var(--ink-muted)] py-3">
                  Tidak ada tagihan yang mendekati atau melewati jatuh tempo.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] max-h-48 overflow-y-auto">
                  {data.due_debts.slice(0, 6).map((d) => (
                    <li
                      key={`${d.party_type}-${d.doc_id}`}
                      className="flex items-center justify-between gap-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Badge tone={d.party_type === 'CUSTOMER' ? 'info' : 'warning'}>
                            {d.party_type === 'CUSTOMER' ? 'Piutang' : 'Hutang'}
                          </Badge>
                          <span className="font-semibold text-[var(--ink)] truncate">
                            {d.party_name}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--ink-subtle)] mt-0.5 font-mono">
                          {d.doc_no} {d.due_date ? `| JT ${formatDateIndo(d.due_date)}` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-bold text-[var(--ink)] tabular-nums">
                          {formatRupiah(d.debt_amount)}
                        </div>
                        {d.overdue && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--danger)]">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            Terlambat
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {/* Slow-moving alert */}
          {canSeeProfit && data.slow_moving.length > 0 && (
            <Card>
              <CardHeader
                title="Barang Jarang Laku"
                subtitle="Tidak terjual lebih dari 30 hari"
                action={<Badge tone="neutral">{data.slow_moving.length} item</Badge>}
              />
              <TableContainer caption="Barang lambat terjual" maxHeightClass="max-h-60">
                <thead>
                  <tr>
                    <th>Barang</th>
                    <th className="text-right">Stok</th>
                    <th className="text-right">Nilai Modal Tertahan</th>
                    <th>Terakhir Terjual</th>
                  </tr>
                </thead>
                <tbody>
                  {data.slow_moving.slice(0, 8).map((item) => (
                    <tr key={item.product_id}>
                      <td>
                        <div className="font-semibold text-[var(--ink)]">{item.product_name}</div>
                        <div className="text-xs text-[var(--ink-subtle)] font-mono">
                          {item.product_sku}
                        </div>
                      </td>
                      <td className="text-right tabular-nums">
                        {formatNumber(item.stock_qty)} {item.base_unit}
                      </td>
                      <td className="text-right font-semibold tabular-nums">
                        {formatRupiah(item.stock_value)}
                      </td>
                      <td className="text-[var(--ink-muted)]">
                        {item.last_sold_at ? formatDateIndo(item.last_sold_at) : 'Belum pernah'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
