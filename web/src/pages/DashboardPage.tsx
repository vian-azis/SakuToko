import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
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
  CreditCard,
  FileSpreadsheet,
  Package,
  PackagePlus,
  ShoppingCart,
  Smartphone,
  TrendingUp,
  Wallet,
  Clock,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../lib/store';
import { formatDateIndo, formatNumber, formatRupiah, formatRupiahCompact, toIsoDateInput } from '../lib/format';
import { Badge, Button, Card, CardHeader, EmptyState, Skeleton, StatCard, TableContainer } from '../components/ui';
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

export function DashboardPage({ onNavigate }: { onNavigate: (route: NavRoute) => void }) {
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const canSeeProfit = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [period, setPeriod] = useState<PeriodKey>('7d');
  const range = useMemo(() => getDateRange(period), [period]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['dashboard', range.date_from, range.date_to],
    queryFn: () => api.reports.dashboard(range),
    refetchInterval: 60_000,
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

  return (
    <div className="space-y-6 max-w-[1440px] mx-auto">
      {/* Greeting & Quick Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--ink)]">
            Halo, {user?.full_name || user?.username}
          </h2>
          <p className="text-sm text-[var(--ink-muted)] mt-0.5">
            Ringkasan performa <strong>{store?.name || 'toko Anda'}</strong> —{' '}
            {formatDateIndo(range.date_from)}
            {range.date_from !== range.date_to ? ` s.d. ${formatDateIndo(range.date_to)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Filter periode dashboard"
            className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1"
          >
            {periodOptions.map((opt) => {
              const active = period === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPeriod(opt.id)}
                  className={`min-h-8.5 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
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
            Buka Kasir POS
          </Button>
        </div>
      </div>

      {/* Quick Shortcuts */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {[
          { label: 'Transaksi Baru', desc: 'Scan & Checkout (F8)', icon: ShoppingCart, route: 'pos' as NavRoute, show: true },
          { label: 'Tambah / Cek Produk', desc: 'Kelola stok & harga', icon: PackagePlus, route: 'products' as NavRoute, show: true },
          { label: 'Import Excel', desc: 'Upload massal .xlsx', icon: FileSpreadsheet, route: 'excel' as NavRoute, show: canSeeProfit },
          { label: 'Hubungkan HP WiFi', desc: 'Scanner barcode nirkabel', icon: Smartphone, route: 'wifi' as NavRoute, show: canSeeProfit },
        ]
          .filter((s) => s.show)
          .map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => onNavigate(item.route)}
                className="tl-surface group flex items-center gap-3 rounded-2xl p-3.5 text-left hover:border-[var(--brand)] transition-all cursor-pointer"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] group-hover:bg-[var(--brand)] group-hover:text-[var(--brand-ink)] transition-colors">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[var(--ink)] truncate">{item.label}</div>
                  <div className="text-xs text-[var(--ink-subtle)] truncate">{item.desc}</div>
                </div>
              </button>
            );
          })}
      </div>

      {isError && (
        <Card className="border-[var(--danger)]/40 bg-[var(--danger-soft)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--danger)]">Gagal memuat ringkasan dashboard</p>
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

      {/* KPI Cards */}
      {isLoading || !data ? (
        <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard
              label="Omzet Penjualan"
              value={formatRupiah(data.revenue_total)}
              sublabel={`${formatNumber(data.transactions_count, 0)} nota • rata² ${formatRupiah(data.avg_basket)}`}
              icon={<Wallet className="h-5 w-5" />}
              tone="brand"
              onClick={canSeeProfit ? () => onNavigate('reports') : undefined}
            />
            {canSeeProfit ? (
              <StatCard
                label="Laba Bersih"
                value={formatRupiah(data.net_profit)}
                sublabel={`Laba kotor ${formatRupiah(data.gross_profit)} • Biaya ${formatRupiah(data.expenses_total)}`}
                icon={<TrendingUp className="h-5 w-5" />}
                tone={data.net_profit >= 0 ? 'success' : 'danger'}
                onClick={() => onNavigate('reports')}
              />
            ) : (
              <StatCard
                label="Nota Ditahan (Hold)"
                value={formatNumber(data.held_orders_count, 0)}
                sublabel="Siap dipanggil kembali di kasir"
                icon={<Clock className="h-5 w-5" />}
                tone="info"
                onClick={() => onNavigate('pos')}
              />
            )}
            <StatCard
              label="Produk Aktif & Stok"
              value={formatNumber(data.active_products, 0)}
              sublabel={`${data.low_stock_count} stok menipis • ${data.expiring_count} dekat kedaluwarsa`}
              icon={<Package className="h-5 w-5" />}
              tone={data.low_stock_count > 0 ? 'warning' : 'info'}
              onClick={() => onNavigate('products')}
            />
            <StatCard
              label="Piutang / Hutang"
              value={formatRupiah(data.customer_debt_total)}
              sublabel={`Hutang suplier ${formatRupiah(data.supplier_debt_total)}`}
              icon={<CreditCard className="h-5 w-5" />}
              tone={data.customer_debt_total > 0 || data.supplier_debt_total > 0 ? 'danger' : 'neutral'}
              onClick={() => onNavigate('categories')}
            />
          </div>

          {/* Chart + Top Products */}
          <div className="grid xl:grid-cols-12 gap-5">
            <Card className="xl:col-span-8">
              <CardHeader
                title="Grafik Omzet & Laba Kotor"
                subtitle="Tren transaksi harian pada periode terpilih"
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
              />
              {chartData.length === 0 ? (
                <EmptyState
                  icon={<TrendingUp className="h-6 w-6" />}
                  title="Belum ada transaksi di periode ini"
                  description="Mulai transaksi pertama di Kasir POS atau muat data contoh agar grafik muncul."
                  action={
                    <Button size="sm" onClick={() => onNavigate('pos')}>
                      Buka Kasir POS
                    </Button>
                  }
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="tlRevFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#0f766e" stopOpacity={0.32} />
                          <stop offset="95%" stopColor="#0f766e" stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="tlProfitFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#16a34a" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#16a34a" stopOpacity={0.02} />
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
                        width={62}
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
                      />
                      <Area
                        type="monotone"
                        dataKey="revenue"
                        stroke="#0f766e"
                        strokeWidth={2.5}
                        fill="url(#tlRevFill)"
                      />
                      {canSeeProfit && (
                        <Area
                          type="monotone"
                          dataKey="gross_profit"
                          stroke="#16a34a"
                          strokeWidth={2}
                          fill="url(#tlProfitFill)"
                        />
                      )}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            <Card className="xl:col-span-4">
              <CardHeader
                title="Top 10 Produk Terlaris"
                subtitle="Berdasarkan nilai penjualan periode ini"
              />
              {data.top_products.length === 0 ? (
                <p className="text-sm text-[var(--ink-muted)] py-8 text-center">
                  Belum ada produk terjual.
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
          </div>

          {/* Alerts Row */}
          <div className="grid lg:grid-cols-2 gap-5">
            {/* Low Stock */}
            <Card>
              <CardHeader
                title="Peringatan Stok Menipis"
                subtitle="Segera lakukan restock agar tidak kehilangan penjualan"
                action={
                  <Badge tone={data.low_stock_alerts.length > 0 ? 'warning' : 'success'}>
                    {data.low_stock_alerts.length} item
                  </Badge>
                }
              />
              {data.low_stock_alerts.length === 0 ? (
                <p className="text-sm text-[var(--success)] py-4">
                  Semua stok produk masih berada di atas batas minimum.
                </p>
              ) : (
                <TableContainer caption="Produk stok menipis" maxHeightClass="max-h-60">
                  <thead>
                    <tr>
                      <th>Produk</th>
                      <th>Rak</th>
                      <th className="text-right">Sisa</th>
                      <th className="text-right">Min</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.low_stock_alerts.slice(0, 8).map((row) => (
                      <tr key={row.product_id}>
                        <td>
                          <div className="font-semibold text-[var(--ink)]">{row.product_name}</div>
                          <div className="text-xs text-[var(--ink-subtle)] font-mono">{row.product_sku}</div>
                        </td>
                        <td className="text-[var(--ink-muted)]">{row.rack_location || '-'}</td>
                        <td className="text-right font-bold text-[var(--danger)] tabular-nums">
                          {formatNumber(row.stock_qty)} {row.base_unit}
                        </td>
                        <td className="text-right text-[var(--ink-muted)] tabular-nums">
                          {formatNumber(row.min_stock)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )}
            </Card>

            {/* Expiry + Due Debts */}
            <div className="space-y-5">
              <Card>
                <CardHeader
                  title="Mendekati Kedaluwarsa"
                  subtitle="Pantau barang yang harus diprioritaskan terjual"
                  action={
                    <Badge tone={data.expiry_alerts.length > 0 ? 'danger' : 'success'}>
                      <CalendarClock className="h-3 w-3" aria-hidden="true" />
                      {data.expiry_alerts.length} item
                    </Badge>
                  }
                />
                {data.expiry_alerts.length === 0 ? (
                  <p className="text-sm text-[var(--ink-muted)] py-2">
                    Tidak ada produk yang mendekati tanggal kedaluwarsa.
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--border)] max-h-40 overflow-y-auto">
                    {data.expiry_alerts.slice(0, 6).map((item) => (
                      <li key={item.product_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--ink)] truncate">{item.product_name}</div>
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
                  title="Hutang & Piutang Jatuh Tempo"
                  subtitle="Tagihan pelanggan (kasbon) dan suplier"
                  action={
                    <Badge tone={data.due_debts.length > 0 ? 'warning' : 'neutral'}>
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      {data.due_debts.length} nota
                    </Badge>
                  }
                />
                {data.due_debts.length === 0 ? (
                  <p className="text-sm text-[var(--ink-muted)] py-2">
                    Tidak ada tagihan yang mendekati atau melewati jatuh tempo.
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--border)] max-h-44 overflow-y-auto">
                    {data.due_debts.slice(0, 6).map((d) => (
                      <li key={`${d.party_type}-${d.doc_id}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Badge tone={d.party_type === 'CUSTOMER' ? 'info' : 'warning'}>
                              {d.party_type === 'CUSTOMER' ? 'Piutang' : 'Hutang'}
                            </Badge>
                            <span className="font-semibold text-[var(--ink)] truncate">{d.party_name}</span>
                          </div>
                          <div className="text-xs text-[var(--ink-subtle)] mt-0.5 font-mono">
                            {d.doc_no} {d.due_date ? `• JT ${formatDateIndo(d.due_date)}` : ''}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-bold text-[var(--ink)] tabular-nums">
                            {formatRupiah(d.debt_amount)}
                          </div>
                          {d.overdue && (
                            <span className="text-[11px] font-bold text-[var(--danger)]">Terlambat</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>

          {/* Slow-moving alert */}
          {canSeeProfit && data.slow_moving.length > 0 && (
            <Card>
              <CardHeader
                title="Produk Lambat Terjual (Slow-Moving)"
                subtitle="Pertimbangkan promo bundel atau diskon agar perputaran modal tetap sehat"
                action={<Badge tone="neutral">{data.slow_moving.length} item</Badge>}
              />
              <TableContainer caption="Produk slow-moving" maxHeightClass="max-h-60">
                <thead>
                  <tr>
                    <th>Produk</th>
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
                        <div className="text-xs text-[var(--ink-subtle)] font-mono">{item.product_sku}</div>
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
