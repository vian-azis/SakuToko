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
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Package,
  PackagePlus,
  ShoppingCart,
  Smartphone,
  TrendingUp,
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
  MetricStrip,
  Skeleton,
  TableContainer,
} from '../components/ui';
import type { MetricStripItem } from '../components/ui';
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

export function DashboardPage({
  onNavigate,
}: {
  onNavigate: (route: NavRoute, query?: string) => void;
}) {
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const canSeeProfit = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [period, setPeriod] = useState<PeriodKey>('today');
  const range = useMemo(() => getDateRange(period), [period]);

  // F8 shortcut -> open Kasir directly from Beranda
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F8') {
        if (useAppStore.getState().shortcutsOpen) return;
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
  const overdueDebtsCount = (data?.due_debts ?? []).filter((d) => d.overdue).length;

  const urgentCount =
    (data?.held_orders_count ? 1 : 0) +
    (data?.low_stock_count ? 1 : 0) +
    ((data?.due_debts?.length ?? 0) > 0 || (data?.customer_debt_total ?? 0) > 0 ? 1 : 0) +
    (data?.expiring_count ? 1 : 0);

  const metricItems: MetricStripItem[] = useMemo(() => {
    if (!data) return [];
    const trendLabel =
      typeof data.revenue_change_pct === 'number'
        ? `${data.revenue_change_pct >= 0 ? '+' : ''}${data.revenue_change_pct.toFixed(1)}% vs periode lalu`
        : `Rata-rata ${formatRupiah(data.avg_basket)}/nota`;

    if (!canSeeProfit) {
      return [
        {
          label: 'Omzet',
          value: formatRupiah(data.revenue_total),
          sub: trendLabel,
          tone: 'brand',
        },
        {
          label: 'Nota Selesai',
          value: formatNumber(data.transactions_count, 0),
          sub: `Rata-rata ${formatRupiah(data.avg_basket)}`,
        },
        {
          label: 'Pesanan Tertahan',
          value: formatNumber(data.held_orders_count, 0),
          sub: 'Siap dilanjutkan di Kasir',
          tone: data.held_orders_count > 0 ? 'warning' : 'default',
          onClick: () => onNavigate('pos', 'action=holds'),
        },
        {
          label: 'Barang Aktif',
          value: formatNumber(data.active_products, 0),
          sub: `${formatNumber(data.low_stock_count, 0)} stok menipis`,
          onClick: () => onNavigate('products'),
        },
      ];
    }

    return [
      {
        label: 'Omzet',
        value: formatRupiah(data.revenue_total),
        sub: trendLabel,
        tone: 'brand',
      },
      {
        label: 'Nota',
        value: formatNumber(data.transactions_count, 0),
        sub: `Rata-rata ${formatRupiah(data.avg_basket)}`,
      },
      {
        label: 'Laba Kotor',
        value: formatRupiah(data.gross_profit),
        sub:
          data.revenue_total > 0
            ? `Untung ${((data.gross_profit / data.revenue_total) * 100).toFixed(1)}%`
            : 'Dari penjualan selesai',
        tone: data.gross_profit >= 0 ? 'success' : 'danger',
      },
      {
        label: 'Laba Bersih',
        value: formatRupiah(data.net_profit),
        sub:
          data.expenses_total > 0
            ? `Biaya ${formatRupiah(data.expenses_total)}`
            : 'Setelah biaya operasional',
        tone: data.net_profit >= 0 ? 'success' : 'danger',
        onClick: () => onNavigate('reports', 'tab=profit_loss'),
      },
    ];
  }, [data, canSeeProfit, onNavigate]);

  const useHourlyChart = period === 'today' && hourlyData.length > 0;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Greeting & Period Switcher (no duplicate h1, no duplicate Buka Kasir) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-[var(--ink)]">
            Halo, {user?.full_name || user?.username}
          </h2>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            {store?.name || 'SakuToko'} · {formatDateIndo(range.date_from)}
            {range.date_from !== range.date_to ? ` s.d. ${formatDateIndo(range.date_to)}` : ''}
          </p>
        </div>

        <div
          role="group"
          aria-label="Filter periode ringkasan"
          className="inline-flex items-center self-start sm:self-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {periodOptions.map((opt) => {
            const active = period === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`min-h-10 rounded-lg px-3.5 text-xs font-semibold transition-colors cursor-pointer ${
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
      </div>

      {/* Block 1: MetricStrip (Omzet, Nota, Laba Kotor, Laba Bersih) */}
      {isError && (
        <Card className="border-[var(--danger)]/40 bg-[var(--danger-soft)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--danger)]">Gagal memuat ringkasan toko</p>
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
        <Skeleton className="h-24 w-full rounded-2xl" />
      ) : (
        <MetricStrip items={metricItems} />
      )}

      {/* Block 2: Compact Quick Actions (ONLY 1 Buka Kasir CTA) */}
      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          size="md"
          variant="primary"
          onClick={() => onNavigate('pos')}
          title="Buka halaman Kasir (pintasan keyboard F8)"
          leftIcon={<ShoppingCart className="h-4 w-4" aria-hidden="true" />}
        >
          Buka Kasir (F8)
        </Button>
        <Button
          size="md"
          variant="outline"
          onClick={() => onNavigate('products')}
          leftIcon={<PackagePlus className="h-4 w-4" aria-hidden="true" />}
        >
          + Tambah Barang
        </Button>
        <Button
          size="md"
          variant="outline"
          onClick={() => onNavigate('cash')}
          leftIcon={<Wallet className="h-4 w-4" aria-hidden="true" />}
        >
          Catat Pengeluaran
        </Button>
        {canSeeProfit && (
          <Button
            size="md"
            variant="outline"
            onClick={() => onNavigate('wifi')}
            leftIcon={<Smartphone className="h-4 w-4" aria-hidden="true" />}
          >
            Sambung HP
          </Button>
        )}
      </div>

      {isLoading || !data ? (
        <div className="grid xl:grid-cols-12 gap-5">
          <Skeleton className="xl:col-span-7 h-72 rounded-2xl" />
          <Skeleton className="xl:col-span-5 h-72 rounded-2xl" />
        </div>
      ) : (
        <>
          {/* Block 3: 2-Column Trend Chart & Perlu Diurus */}
          <div className="grid xl:grid-cols-12 gap-5">
            <Card className="xl:col-span-7 flex flex-col justify-between space-y-4">
              <CardHeader
                title={useHourlyChart ? 'Penjualan per Jam Hari Ini' : 'Tren Penjualan'}
                subtitle={
                  useHourlyChart
                    ? 'Distribusi omzet berdasarkan jam transaksi'
                    : canSeeProfit
                      ? 'Perbandingan omzet dan laba kotor'
                      : 'Perkembangan omzet harian'
                }
                action={
                  canSeeProfit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onNavigate('reports')}
                      rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      Laporan Lengkap
                    </Button>
                  )
                }
                className="mb-1"
              />

              {useHourlyChart ? (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={hourlyData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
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
                          name === 'revenue' ? formatRupiah(val) : `${val} nota`,
                          name === 'revenue' ? 'Omzet' : 'Nota',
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
                      <Bar dataKey="revenue" fill="var(--brand)" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : chartData.length === 0 ? (
                <EmptyState
                  icon={<TrendingUp className="h-5 w-5" />}
                  title="Belum ada transaksi di periode ini"
                  description="Grafik penjualan akan terisi otomatis setelah ada transaksi di Kasir."
                  className="py-8"
                />
              ) : (
                <div className="h-64 w-full">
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

              {/* Payment Mix inline footer inside Chart Card (no nested card border) */}
              {paymentBreakdown.length > 0 && (
                <div className="border-t border-[var(--border)] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-[var(--ink-muted)]">Metode Bayar</span>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                      {paymentBreakdown.map((pm) => (
                        <span key={pm.method} className="text-[var(--ink-muted)]">
                          <strong className="text-[var(--ink)]">
                            {paymentMethodLabel(pm.method)}
                          </strong>{' '}
                          {formatRupiah(pm.amount)} ({pm.pct}%)
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </Card>

            {/* Right 5 cols: Perlu Diurus / 3-Step Getting Started */}
            <Card className="xl:col-span-5 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <CardHeader
                  title={data.active_products === 0 ? 'Mulai Cepat' : 'Perlu Diurus'}
                  action={
                    <Badge
                      tone={
                        data.active_products === 0
                          ? 'brand'
                          : urgentCount > 0
                            ? 'warning'
                            : 'success'
                      }
                    >
                      {data.active_products === 0
                        ? '3 Langkah'
                        : urgentCount > 0
                          ? `${urgentCount} Prioritas`
                          : 'Aman'}
                    </Badge>
                  }
                  className="mb-1"
                />

                {data.active_products === 0 ? (
                  <div className="divide-y divide-[var(--border)]">
                    <p className="text-xs text-[var(--ink-muted)] pb-2.5">
                      Toko Anda masih kosong. Lengkapi 3 langkah singkat berikut untuk mulai berjualan:
                    </p>
                    {[
                      {
                        step: 1,
                        title: 'Tambah Daftar Barang',
                        desc: 'Input cepat banyak barang atau import dari Excel.',
                        actionLabel: 'Daftar Barang',
                        onClick: () => onNavigate('products'),
                      },
                      {
                        step: 2,
                        title: 'Atur Struk, Rekening & QRIS',
                        desc: 'Pasang QRIS toko, rekening transfer, dan ukuran printer.',
                        actionLabel: 'Pengaturan',
                        onClick: () => onNavigate('settings'),
                        hide: !canSeeProfit,
                      },
                      {
                        step: 3,
                        title: 'Buka Shift & Transaksi Kasir',
                        desc: 'Catat modal laci awal lalu layani pembeli (F8).',
                        actionLabel: 'Mulai Shift',
                        onClick: () => onNavigate('pos', 'action=shift'),
                      },
                    ]
                      .filter((it) => !it.hide)
                      .map((it) => (
                        <div
                          key={it.step}
                          className="py-3 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-[var(--brand-ink)] text-xs font-extrabold tabular-nums">
                              {it.step}
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[var(--ink)]">{it.title}</div>
                              <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                                {it.desc}
                              </div>
                            </div>
                          </div>
                          <Button size="sm" variant="outline" onClick={it.onClick}>
                            {it.actionLabel}
                          </Button>
                        </div>
                      ))}
                  </div>
                ) : urgentCount === 0 ? (
                  <div className="rounded-xl bg-[var(--success-soft)] p-4 flex items-start gap-3">
                    <CheckCircle2
                      className="h-5 w-5 text-[var(--success)] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="text-xs leading-relaxed">
                      <div className="font-bold text-[var(--success)]">Semua Terkendali</div>
                      <p className="text-[var(--ink-muted)] mt-0.5">
                        Stok aman, tidak ada pesanan tertahan atau kasbon jatuh tempo.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {/* 1. Pesanan Tertahan */}
                    {data.held_orders_count > 0 && (
                      <div className="rounded-xl bg-[var(--brand-soft)]/80 p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[var(--brand)]">
                              {data.held_orders_count} Pesanan Tertahan
                            </div>
                            <div className="text-xs text-[var(--ink-muted)]">
                              Pesanan dari kasir atau HP petugas siap dibayar
                            </div>
                          </div>
                          <Button size="sm" onClick={() => onNavigate('pos', 'action=holds')}>
                            Lihat Pesanan
                          </Button>
                        </div>
                        {recentHeld.slice(0, 2).map((h) => (
                          <div
                            key={h.id}
                            className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)]/85 px-2.5 py-1.5 text-xs"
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

                    {/* 2. Stok Menipis */}
                    {data.low_stock_count > 0 && (
                      <div className="rounded-xl bg-[var(--warning-soft)]/85 p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[var(--warning)]">
                            {data.low_stock_count} Barang Stok Menipis
                          </div>
                          <div className="text-xs text-[var(--ink-muted)] truncate">
                            {data.low_stock_alerts[0]
                              ? `Termasuk ${data.low_stock_alerts[0].product_name} (sisa ${formatNumber(data.low_stock_alerts[0].stock_qty)} ${data.low_stock_alerts[0].base_unit})`
                              : 'Segera buat pesanan kulakan ke suplier'}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onNavigate('inventory', 'tab=reorder')}
                        >
                          Saran Belanja
                        </Button>
                      </div>
                    )}

                    {/* 3. Kasbon & Tagihan */}
                    {(data.due_debts.length > 0 || data.customer_debt_total > 0) && (
                      <div className="rounded-xl bg-[var(--danger-soft)]/80 p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[var(--danger)]">
                            Kasbon &amp; Tagihan ({data.due_debts.length} nota
                            {overdueDebtsCount > 0 ? `, ${overdueDebtsCount} lewat` : ''})
                          </div>
                          <div className="text-xs text-[var(--ink-muted)] tabular-nums">
                            Kasbon pelanggan: {formatRupiah(data.customer_debt_total)}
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

                    {/* 4. Dekat Kedaluwarsa */}
                    {data.expiring_count > 0 && (
                      <div className="rounded-xl bg-[var(--surface-muted)] p-3.5 flex items-center justify-between gap-3">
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

              {/* Compact Operational Summary Row */}
              <div className="grid grid-cols-3 gap-2 border-t border-[var(--border)] pt-3 text-center">
                <button
                  type="button"
                  onClick={() => onNavigate('products')}
                  className="min-h-11 rounded-xl bg-[var(--surface-muted)]/70 p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Barang Aktif</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatNumber(data.active_products, 0)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('categories', 'tab=customers&filter=debt')}
                  className="min-h-11 rounded-xl bg-[var(--surface-muted)]/70 p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Kasbon</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiahCompact(data.customer_debt_total)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('categories', 'tab=suppliers&filter=debt')}
                  className="min-h-11 rounded-xl bg-[var(--surface-muted)]/70 p-2 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] text-[var(--ink-muted)]">Utang Suplier</div>
                  <div className="text-sm font-extrabold text-[var(--ink)] tabular-nums">
                    {formatRupiahCompact(data.supplier_debt_total)}
                  </div>
                </button>
              </div>
            </Card>
          </div>

          {/* Block 4: Top Selling Barang + Low Stock / Expiry / Due Debts */}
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
                      {data.low_stock_alerts.length} barang
                    </Badge>
                    {canSeeProfit && data.low_stock_alerts.length > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onNavigate('inventory', 'tab=reorder')}
                      >
                        Saran Belanja
                      </Button>
                    )}
                  </div>
                }
              />
              {data.low_stock_alerts.length === 0 ? (
                <p className="text-sm text-[var(--success)] py-6 text-center">
                  Semua stok barang masih berada di atas batas minimum.
                </p>
              ) : (
                <TableContainer
                  caption="Barang stok menipis"
                  maxHeightClass="max-h-72"
                  className="border-0 rounded-none"
                >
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
                          ? Math.min(
                              100,
                              Math.max(0, Math.round((row.stock_qty / row.min_stock) * 100)),
                            )
                          : 0;
                      return (
                        <tr key={row.product_id}>
                          <td>
                            <div className="font-semibold text-[var(--ink)]">{row.product_name}</div>
                            <div className="text-xs text-[var(--ink-subtle)] font-mono">
                              {row.product_sku}
                            </div>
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

              {/* Compact Footer Notices for Expiry & Due Debts if any */}
              {(data.expiry_alerts.length > 0 || data.due_debts.length > 0) && (
                <div className="mt-4 pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
                  {data.expiry_alerts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onNavigate('products', 'filter=expiring')}
                      className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-[var(--warning)] hover:underline cursor-pointer"
                    >
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                      {data.expiry_alerts.length} barang dekat kedaluwarsa (30 hari)
                    </button>
                  )}
                  {data.due_debts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onNavigate('categories', 'tab=customers&filter=debt')}
                      className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-[var(--danger)] hover:underline cursor-pointer"
                    >
                      <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                      {data.due_debts.length} tagihan jatuh tempo
                      {overdueDebtsCount > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          (<AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {overdueDebtsCount} lewat)
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
