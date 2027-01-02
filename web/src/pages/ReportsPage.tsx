import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Clock,
  Download,
  Eye,
  Layers,
  Lock,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  TrendingUp,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { api, ApiError, downloadBlob, printHtmlDocument } from '../lib/api';
import {
  daysUntil,
  formatDateIndo,
  formatDateTimeIndo,
  formatNumber,
  formatRupiah,
  formatRupiahCompact,
  paymentMethodLabel,
  toIsoDateInput,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  CashierShift,
  DebtSummaryReport,
  ExportKind,
  InventoryValuationReport,
  NavRoute,
  ProfitLossReport,
  Purchase,
  PurchaseDetail,
  SaleDetail,
  SalesSummaryReport,
} from '../types';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Dialog,
  EmptyState,
  Input,
  MetricStrip,
  Pagination,
  PinPad,
  Select,
  Skeleton,
  TableContainer,
  Tabs,
} from '../components/ui';

type ReportTab = 'profit_loss' | 'sales' | 'purchases' | 'inventory' | 'shifts' | 'debts';
type DatePreset = 'today' | 'yesterday' | '7d' | 'month' | 'last_month' | 'year' | 'custom';

function getPresetRange(preset: DatePreset): { from: string; to: string } {
  const now = new Date();
  const todayStr = toIsoDateInput(now);
  if (preset === 'today') return { from: todayStr, to: todayStr };
  if (preset === 'yesterday') {
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    const ys = toIsoDateInput(y);
    return { from: ys, to: ys };
  }
  if (preset === '7d') {
    const start = new Date(now);
    start.setDate(now.getDate() - 6);
    return { from: toIsoDateInput(start), to: todayStr };
  }
  if (preset === 'month') {
    return { from: toIsoDateInput(new Date(now.getFullYear(), now.getMonth(), 1)), to: todayStr };
  }
  if (preset === 'last_month') {
    const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    return { from: toIsoDateInput(prevStart), to: toIsoDateInput(prevEnd) };
  }
  if (preset === 'year') {
    return { from: `${now.getFullYear()}-01-01`, to: todayStr };
  }
  return { from: todayStr, to: todayStr };
}

const TAB_EXPORT_MAP: Record<ReportTab, ExportKind> = {
  profit_loss: 'profit_loss',
  sales: 'sales_summary',
  purchases: 'purchases',
  inventory: 'products',
  shifts: 'shifts',
  debts: 'debts',
};

const TAB_TITLES: Record<ReportTab, string> = {
  profit_loss: 'Laporan Laba Rugi',
  sales: 'Laporan Penjualan',
  purchases: 'Laporan Kulakan / Pembelian',
  inventory: 'Nilai Stok & Barang Jarang Laku',
  shifts: 'Rekap Shift Kasir',
  debts: 'Laporan Kasbon & Utang Suplier',
};

function readReportHashTab(isCashier: boolean): ReportTab {
  if (typeof window !== 'undefined') {
    const qIdx = window.location.hash.indexOf('?');
    if (qIdx !== -1) {
      const t = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('tab');
      if (
        t === 'sales' ||
        t === 'purchases' ||
        t === 'inventory' ||
        t === 'shifts' ||
        t === 'debts' ||
        (t === 'profit_loss' && !isCashier)
      ) {
        return t;
      }
    }
  }
  return isCashier ? 'sales' : 'profit_loss';
}

export default function ReportsPage({
  onNavigate,
}: {
  onNavigate?: (route: NavRoute, query?: string) => void;
}) {
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const addToast = useAppStore((s) => s.addToast);
  const isCashier = user?.role === 'CASHIER';
  const isOwnerOrManager = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [tab, setTab] = useState<ReportTab>(() => readReportHashTab(isCashier));

  useEffect(() => {
    const onHash = () => {
      const qIdx = window.location.hash.indexOf('?');
      if (qIdx === -1) return;
      const t = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('tab');
      if (
        t === 'sales' ||
        t === 'purchases' ||
        t === 'inventory' ||
        t === 'shifts' ||
        t === 'debts' ||
        (t === 'profit_loss' && !isCashier)
      ) {
        setTab(t);
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [isCashier]);

  const [preset, setPreset] = useState<DatePreset>('month');
  const initialRange = useMemo(() => getPresetRange('month'), []);
  const [dateFrom, setDateFrom] = useState(initialRange.from);
  const [dateTo, setDateTo] = useState(initialRange.to);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [salesSearch, setSalesSearch] = useState('');
  const [debouncedSalesSearch, setDebouncedSalesSearch] = useState('');
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSalesSearch(salesSearch.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [salesSearch]);

  // Report Data
  const [profitLoss, setProfitLoss] = useState<ProfitLossReport | null>(null);
  const [salesSummary, setSalesSummary] = useState<SalesSummaryReport | null>(null);
  const [purchases, setPurchases] = useState<{
    items: Purchase[];
    total: number;
    page: number;
    total_amount?: number;
    total_paid?: number;
    total_debt?: number;
  }>({
    items: [],
    total: 0,
    page: 1,
  });
  const [purchasePage, setPurchasePage] = useState(1);
  const [inventory, setInventory] = useState<InventoryValuationReport | null>(null);
  const [shifts, setShifts] = useState<{ items: CashierShift[]; total: number }>({
    items: [],
    total: 0,
  });
  const [shiftPage, setShiftPage] = useState(1);
  const [debts, setDebts] = useState<DebtSummaryReport | null>(null);

  // Detail Modals + Void/Return inside Sale Detail
  const [saleDetail, setSaleDetail] = useState<SaleDetail | null>(null);
  const [purchaseDetail, setPurchaseDetail] = useState<PurchaseDetail | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);

  const [voidTarget, setVoidTarget] = useState<SaleDetail | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidPin, setVoidPin] = useState('');
  const [voidError, setVoidError] = useState('');
  const [voiding, setVoiding] = useState(false);

  const [returnTarget, setReturnTarget] = useState<SaleDetail | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});
  const [returnRestock, setReturnRestock] = useState<Record<string, boolean>>({});
  const [returnMethod, setReturnMethod] = useState<'CASH' | 'TRANSFER' | 'DEBT_REDUCE'>('CASH');
  const [returnReason, setReturnReason] = useState('');
  const [returnPin, setReturnPin] = useState('');
  const [returnError, setReturnError] = useState('');
  const [returning, setReturning] = useState(false);

  const applyPreset = (p: DatePreset) => {
    setPreset(p);
    if (p !== 'custom') {
      const r = getPresetRange(p);
      setDateFrom(r.from);
      setDateTo(r.to);
      setPurchasePage(1);
    }
  };

  const loadTabData = useCallback(async () => {
    const reqId = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const filter = { date_from: dateFrom || undefined, date_to: dateTo || undefined };
      if (tab === 'profit_loss') {
        if (isCashier) return;
        const data = await api.reports.profitLoss(filter);
        if (loadSeqRef.current !== reqId) return;
        setProfitLoss(data);
      } else if (tab === 'sales') {
        const data = await api.reports.salesSummary(filter);
        if (loadSeqRef.current !== reqId) return;
        setSalesSummary(data);
      } else if (tab === 'purchases') {
        const res = await api.purchases.list({ ...filter, page: purchasePage, page_size: 20 });
        if (loadSeqRef.current !== reqId) return;
        setPurchases({
          items: res.items,
          total: res.total,
          page: res.page,
          total_amount: res.total_amount ?? res.summary?.total_amount,
          total_paid: res.total_paid ?? res.summary?.total_paid,
          total_debt: res.total_debt ?? res.summary?.total_debt,
        });
      } else if (tab === 'inventory') {
        const data = await api.reports.inventoryValuation();
        if (loadSeqRef.current !== reqId) return;
        setInventory(data);
      } else if (tab === 'shifts') {
        const res = await api.shifts.list({ page: shiftPage, page_size: 20 });
        if (loadSeqRef.current !== reqId) return;
        setShifts({ items: res.items, total: res.total });
      } else if (tab === 'debts') {
        const data = await api.reports.debtSummary();
        if (loadSeqRef.current !== reqId) return;
        setDebts(data);
      }
    } catch (err) {
      if (loadSeqRef.current !== reqId) return;
      const msg = err instanceof ApiError ? err.message : 'Terjadi kesalahan saat mengambil data.';
      setLoadError(msg);
      addToast({
        title: 'Gagal memuat laporan',
        description: msg,
        tone: 'error',
      });
    } finally {
      if (loadSeqRef.current === reqId) setLoading(false);
    }
  }, [tab, dateFrom, dateTo, purchasePage, shiftPage, isCashier, addToast]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  const tabUsesDateFilter = tab === 'profit_loss' || tab === 'sales' || tab === 'purchases';

  const handleExportExcel = async () => {
    if (tabUsesDateFilter && dateFrom && dateTo && dateFrom > dateTo) {
      addToast({
        title: 'Rentang tanggal tidak valid',
        description: 'Tanggal awal tidak boleh lebih besar dari tanggal akhir.',
        tone: 'warning',
      });
      return;
    }
    setExporting(true);
    try {
      const kind = TAB_EXPORT_MAP[tab];
      const filter =
        tab === 'inventory' || tab === 'debts'
          ? undefined
          : { date_from: dateFrom || undefined, date_to: dateTo || undefined };
      const blob = await api.excel.exportExcel(kind, filter);
      const stamp =
        tab === 'inventory' || tab === 'debts'
          ? toIsoDateInput()
          : `${dateFrom || 'awal'}_sd_${dateTo || 'sekarang'}`;
      downloadBlob(blob, `Laporan_${kind}_${stamp}.xlsx`);
      addToast({ title: 'Laporan Excel diunduh', description: TAB_TITLES[tab], tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh Excel',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  const handlePrintPage = () => {
    document.body.classList.add('print-a4');
    setTimeout(() => {
      window.print();
      setTimeout(() => document.body.classList.remove('print-a4'), 500);
    }, 80);
  };

  const openSaleDetail = async (id: string) => {
    const reqId = ++detailSeqRef.current;
    setLoadingDetailId(id);
    try {
      const data = await api.sales.get(id);
      if (detailSeqRef.current === reqId) setSaleDetail(data);
    } catch (err) {
      if (detailSeqRef.current !== reqId) return;
      addToast({
        title: 'Gagal membuka nota',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      if (detailSeqRef.current === reqId) setLoadingDetailId(null);
    }
  };

  const openPurchaseDetail = async (id: string) => {
    const reqId = ++detailSeqRef.current;
    setLoadingDetailId(id);
    try {
      const data = await api.purchases.get(id);
      if (detailSeqRef.current === reqId) setPurchaseDetail(data);
    } catch (err) {
      if (detailSeqRef.current !== reqId) return;
      addToast({
        title: 'Gagal membuka faktur kulakan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      if (detailSeqRef.current === reqId) setLoadingDetailId(null);
    }
  };

  const filteredSalesItems = useMemo(() => {
    const items = salesSummary?.items ?? [];
    if (!debouncedSalesSearch) return items;
    return items.filter(
      (s) =>
        s.invoice_no.toLowerCase().includes(debouncedSalesSearch) ||
        (s.customer_name || 'pelanggan umum').toLowerCase().includes(debouncedSalesSearch) ||
        s.user_name.toLowerCase().includes(debouncedSalesSearch),
    );
  }, [salesSummary?.items, debouncedSalesSearch]);

  const handlePrintSaleReceipt = async (saleId: string, mode: '58mm' | '80mm' | 'a4') => {
    try {
      const html =
        mode === 'a4'
          ? await api.printer.invoiceA4Html(saleId)
          : await api.printer.receiptHtml(saleId, mode);
      printHtmlDocument(html, mode);
    } catch (err) {
      addToast({
        title: 'Gagal mencetak dokumen',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    }
  };

  const shiftAuditSummary = useMemo(() => {
    const closed = shifts.items.filter((s) => s.status === 'CLOSED');
    const matched = closed.filter((s) => (s.discrepancy ?? 0) === 0).length;
    const shortage = closed
      .filter((s) => (s.discrepancy ?? 0) < 0)
      .reduce((acc, s) => acc + (s.discrepancy ?? 0), 0);
    const overage = closed
      .filter((s) => (s.discrepancy ?? 0) > 0)
      .reduce((acc, s) => acc + (s.discrepancy ?? 0), 0);
    return { closedCount: closed.length, matched, shortage, overage };
  }, [shifts.items]);

  const purchaseSummary = useMemo(() => {
    const pageGrand = purchases.items.reduce((a, p) => a + p.grand_total, 0);
    const pagePaid = purchases.items.reduce((a, p) => a + p.paid_amount, 0);
    const pageDebt = purchases.items.reduce((a, p) => a + p.debt_amount, 0);
    const hasBackendTotals =
      typeof purchases.total_amount === 'number' ||
      typeof purchases.total_paid === 'number' ||
      typeof purchases.total_debt === 'number';
    return {
      grandTotal: typeof purchases.total_amount === 'number' ? purchases.total_amount : pageGrand,
      paidTotal: typeof purchases.total_paid === 'number' ? purchases.total_paid : pagePaid,
      debtTotal: typeof purchases.total_debt === 'number' ? purchases.total_debt : pageDebt,
      hasBackendTotals,
    };
  }, [purchases]);

  // Distinct semantic colors for Laba Rugi chart bars (Omzet, Harga Modal, Biaya, Laba Bersih)
  const profitChartData = useMemo(() => {
    if (!profitLoss) return [];
    return [
      { label: 'Omzet', nilai: profitLoss.net_sales, color: 'var(--brand)' },
      { label: 'Harga Modal', nilai: profitLoss.hpp_total, color: 'var(--info)' },
      { label: 'Biaya', nilai: profitLoss.operating_expenses, color: 'var(--warning)' },
      {
        label: 'Laba Bersih',
        nilai: profitLoss.net_profit,
        color: profitLoss.net_profit >= 0 ? 'var(--success)' : 'var(--danger)',
      },
    ];
  }, [profitLoss]);

  const renderAgingBadge = (dueDate: string | null) => {
    if (!dueDate) return <Badge tone="neutral">Tanpa jatuh tempo</Badge>;
    const diff = daysUntil(dueDate);
    if (diff === null) return <Badge tone="neutral">{dueDate}</Badge>;
    if (diff < 0) return <Badge tone="danger">Lewat {Math.abs(diff)} hari</Badge>;
    if (diff === 0) return <Badge tone="warning">Jatuh tempo hari ini</Badge>;
    if (diff <= 7) return <Badge tone="warning">{diff} hari lagi</Badge>;
    return <Badge tone="info">{diff} hari lagi</Badge>;
  };

  const handleVoidSaleSubmit = async () => {
    if (!voidTarget) return;
    if (!voidReason.trim()) {
      setVoidError('Alasan pembatalan wajib diisi.');
      return;
    }
    if (!isOwnerOrManager && voidPin.length < 4) {
      setVoidError('Masukkan PIN Pemilik / Manajer (4-6 digit).');
      return;
    }
    setVoiding(true);
    setVoidError('');
    try {
      const updated = await api.sales.void(voidTarget.sale.id, {
        reason: voidReason.trim(),
        supervisor_pin: voidPin.trim(),
      });
      setVoidTarget(null);
      setSaleDetail(updated);
      setVoidReason('');
      setVoidPin('');
      addToast({
        title: 'Transaksi dibatalkan',
        description: 'Stok barang dan saldo kas telah disesuaikan otomatis.',
        tone: 'success',
      });
      void loadTabData();
    } catch (err) {
      setVoidError(err instanceof ApiError ? err.message : 'Gagal membatalkan transaksi.');
    } finally {
      setVoiding(false);
    }
  };

  const openReturnFromDetail = (detail: SaleDetail) => {
    const qtyMap: Record<string, number> = {};
    const restockMap: Record<string, boolean> = {};
    for (const item of detail.items) {
      qtyMap[item.id] = 0;
      restockMap[item.id] = true;
    }
    setReturnQtys(qtyMap);
    setReturnRestock(restockMap);
    setReturnMethod(detail.sale.debt_amount > 0 ? 'DEBT_REDUCE' : 'CASH');
    setReturnReason('');
    setReturnPin('');
    setReturnError('');
    setReturnTarget(detail);
  };

  const handleReturnSaleSubmit = async () => {
    if (!returnTarget) return;
    const selectedItems = returnTarget.items
      .filter((item) => (returnQtys[item.id] ?? 0) > 0)
      .map((item) => ({
        sale_item_id: item.id,
        qty: returnQtys[item.id] ?? 0,
        restock: returnRestock[item.id] ?? true,
      }));
    if (selectedItems.length === 0) {
      setReturnError('Pilih minimal 1 barang dengan jumlah retur > 0.');
      return;
    }
    if (!returnReason.trim()) {
      setReturnError('Alasan retur wajib diisi.');
      return;
    }
    if (!isOwnerOrManager && returnPin.length < 4) {
      setReturnError('Masukkan PIN Pemilik / Manajer (4-6 digit).');
      return;
    }
    setReturning(true);
    setReturnError('');
    try {
      await api.sales.createReturn({
        sale_id: returnTarget.sale.id,
        items: selectedItems,
        refund_method: returnMethod,
        reason: returnReason.trim(),
        supervisor_pin: returnPin.trim(),
      });
      const saleId = returnTarget.sale.id;
      setReturnTarget(null);
      setReturnPin('');
      addToast({
        title: 'Retur penjualan berhasil',
        description: 'Saldo dan stok telah diperbarui.',
        tone: 'success',
      });
      void loadTabData();
      const refreshed = await api.sales.get(saleId).catch(() => null);
      if (refreshed) setSaleDetail(refreshed);
    } catch (err) {
      setReturnError(err instanceof ApiError ? err.message : 'Gagal memproses retur.');
    } finally {
      setReturning(false);
    }
  };

  const saleStatusBadge = (status: string, debtAmount = 0) => {
    switch (status) {
      case 'COMPLETED':
        return debtAmount > 0 ? (
          <Badge tone="warning">Kasbon</Badge>
        ) : (
          <Badge tone="success">Lunas</Badge>
        );
      case 'VOID':
        return <Badge tone="danger">Dibatalkan</Badge>;
      case 'RETURNED':
        return <Badge tone="danger">Retur Penuh</Badge>;
      case 'PARTIAL_RETURN':
        return <Badge tone="warning">Retur Sebagian</Badge>;
      default:
        return <Badge tone="neutral">{status}</Badge>;
    }
  };

  return (
    <div className="space-y-4">
      {/* Print-only Letterhead */}
      <div className="print-only mb-4 border-b border-slate-300 pb-3">
        <div className="text-xl font-bold text-black">{store?.name || 'SakuToko'}</div>
        {store?.address && <p className="text-xs text-slate-700">{store.address}</p>}
        <p className="mt-1 text-sm font-semibold text-black">{TAB_TITLES[tab]}</p>
        <p className="text-xs text-slate-600">
          Periode: {dateFrom ? formatDateIndo(dateFrom) : 'Awal'} s.d.{' '}
          {dateTo ? formatDateIndo(dateTo) : 'Sekarang'}
        </p>
      </div>

      {/* Combined Compact Header: Report Tabs + Period Filter + Actions (no double h1) */}
      <div className="no-print space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <Tabs<ReportTab>
            ariaLabel="Jenis laporan"
            value={tab}
            onChange={setTab}
            tabs={[
              {
                id: 'profit_loss',
                label: 'Laba Rugi',
                icon: <TrendingUp className="h-4 w-4" aria-hidden="true" />,
                disabled: isCashier,
              },
              {
                id: 'sales',
                label: 'Penjualan',
                icon: <Receipt className="h-4 w-4" aria-hidden="true" />,
              },
              {
                id: 'purchases',
                label: 'Kulakan',
                icon: <ShoppingBag className="h-4 w-4" aria-hidden="true" />,
              },
              {
                id: 'inventory',
                label: 'Nilai Stok',
                icon: <Layers className="h-4 w-4" aria-hidden="true" />,
              },
              {
                id: 'shifts',
                label: 'Shift Kasir',
                icon: <Clock className="h-4 w-4" aria-hidden="true" />,
              },
              {
                id: 'debts',
                label: 'Kasbon & Utang',
                icon: <Users className="h-4 w-4" aria-hidden="true" />,
              },
            ]}
          />

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon"
              title="Muat ulang laporan"
              aria-label="Muat ulang laporan"
              onClick={() => void loadTabData()}
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
              onClick={handlePrintPage}
            >
              Cetak
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={exporting}
              leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
              onClick={() => void handleExportExcel()}
            >
              Unduh .xlsx
            </Button>
          </div>
        </div>

        {/* Compact inline period filter strip */}
        {tabUsesDateFilter ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
            <div className="flex flex-wrap gap-1" role="group" aria-label="Preset periode laporan">
              {[
                { id: 'today', label: 'Hari Ini' },
                { id: 'yesterday', label: 'Kemarin' },
                { id: '7d', label: '7 Hari' },
                { id: 'month', label: 'Bulan Ini' },
                { id: 'last_month', label: 'Bulan Lalu' },
                { id: 'year', label: 'Tahun Ini' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id as DatePreset)}
                  className={`min-h-10 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    preset === p.id
                      ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                      : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <input
                type="date"
                aria-label="Tanggal mulai"
                value={dateFrom}
                onChange={(e) => {
                  setPreset('custom');
                  setDateFrom(e.target.value);
                  setPurchasePage(1);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-2.5 text-xs text-[var(--ink)]"
              />
              <span className="text-[var(--ink-subtle)]">s.d.</span>
              <input
                type="date"
                aria-label="Tanggal selesai"
                value={dateTo}
                onChange={(e) => {
                  setPreset('custom');
                  setDateTo(e.target.value);
                  setPurchasePage(1);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-2.5 text-xs text-[var(--ink)]"
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)] px-1">
            <Clock className="h-3.5 w-3.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
            <span>Menampilkan posisi data terkini per hari ini.</span>
          </div>
        )}
      </div>

      {/* Error banner */}
      {!loading && loadError && (
        <Card className="border-[var(--danger)]/40 bg-[var(--danger-soft)] no-print">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-[var(--danger)]">Gagal memuat laporan</p>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">{loadError}</p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void loadTabData()}>
              Coba Lagi
            </Button>
          </div>
        </Card>
      )}

      {/* Loading skeleton */}
      {loading && <Skeleton className="h-24 w-full rounded-2xl" />}

      {/* TAB 1: LABA RUGI */}
      {!loading &&
        tab === 'profit_loss' &&
        (isCashier ? (
          <EmptyState
            icon={<Lock className="h-6 w-6" />}
            title="Akses Terbatas"
            description="Laporan Laba Rugi hanya dapat dilihat oleh Pemilik atau Manajer toko."
          />
        ) : (
          profitLoss && (
            <div className="space-y-4">
              <MetricStrip
                items={[
                  {
                    label: 'Omzet Bersih',
                    value: formatRupiah(profitLoss.net_sales),
                    sub: `${formatNumber(profitLoss.transactions_count, 0)} nota`,
                    tone: 'brand',
                  },
                  {
                    label: 'Laba Kotor',
                    value: formatRupiah(profitLoss.gross_profit),
                    sub: `Untung ${profitLoss.gross_margin_percent.toFixed(1)}%`,
                    tone: profitLoss.gross_profit >= 0 ? 'success' : 'danger',
                  },
                  {
                    label: 'Biaya Operasional',
                    value: formatRupiah(profitLoss.operating_expenses),
                    sub:
                      profitLoss.other_income > 0
                        ? `Pemasukan lain ${formatRupiah(profitLoss.other_income)}`
                        : 'Listrik, gaji, kemasan, dll.',
                    tone: 'warning',
                    onClick: onNavigate ? () => onNavigate('cash') : undefined,
                  },
                  {
                    label: 'Laba Bersih',
                    value: formatRupiah(profitLoss.net_profit),
                    sub: `Untung bersih ${profitLoss.net_margin_percent.toFixed(1)}%`,
                    tone: profitLoss.net_profit >= 0 ? 'success' : 'danger',
                  },
                ]}
              />

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
                {/* Waterfall Card */}
                <Card className="xl:col-span-2">
                  <CardHeader
                    title="Rincian Laba Rugi"
                    subtitle={`${formatDateIndo(profitLoss.period_from)} s.d. ${formatDateIndo(profitLoss.period_to)}`}
                    action={
                      onNavigate && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="no-print"
                          leftIcon={<Wallet className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => onNavigate('cash')}
                        >
                          + Catat Pengeluaran
                        </Button>
                      )
                    }
                  />
                  <dl className="divide-y divide-[var(--border)] text-sm">
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">Penjualan Kotor</dt>
                      <dd className="font-semibold tabular-nums text-[var(--ink)]">
                        {formatRupiah(profitLoss.gross_sales)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">- Diskon Barang</dt>
                      <dd className="tabular-nums text-[var(--danger)]">
                        - {formatRupiah(profitLoss.item_discounts)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">- Diskon Nota</dt>
                      <dd className="tabular-nums text-[var(--danger)]">
                        - {formatRupiah(profitLoss.cart_discounts)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">- Retur Penjualan</dt>
                      <dd className="tabular-nums text-[var(--danger)]">
                        - {formatRupiah(profitLoss.returns_total)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between bg-[var(--surface-muted)]/70 px-2.5 py-2 font-bold rounded-lg my-1">
                      <dt className="text-[var(--ink)]">= Omzet Bersih</dt>
                      <dd className="tabular-nums text-[var(--ink)]">
                        {formatRupiah(profitLoss.net_sales)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">- Harga Modal</dt>
                      <dd className="tabular-nums text-[var(--danger)]">
                        - {formatRupiah(profitLoss.hpp_total)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between bg-[var(--brand-soft)] px-2.5 py-2 font-bold rounded-lg my-1">
                      <dt className="text-[var(--ink)]">
                        = Laba Kotor ({profitLoss.gross_margin_percent.toFixed(1)}%)
                      </dt>
                      <dd className="tabular-nums text-[var(--brand)]">
                        {formatRupiah(profitLoss.gross_profit)}
                      </dd>
                    </div>
                    {profitLoss.other_income > 0 && (
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-[var(--ink-muted)]">+ Pemasukan Lain</dt>
                        <dd className="tabular-nums text-[var(--success)]">
                          + {formatRupiah(profitLoss.other_income)}
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-[var(--ink-muted)]">- Biaya Operasional</dt>
                      <dd className="tabular-nums text-[var(--danger)]">
                        - {formatRupiah(profitLoss.operating_expenses)}
                      </dd>
                    </div>
                    <div
                      className={`flex items-center justify-between px-3 py-2.5 font-extrabold rounded-xl mt-2 text-base ${
                        profitLoss.net_profit >= 0
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      }`}
                    >
                      <dt>= Laba Bersih ({profitLoss.net_margin_percent.toFixed(1)}%)</dt>
                      <dd className="tabular-nums">{formatRupiah(profitLoss.net_profit)}</dd>
                    </div>
                  </dl>
                  {profitLoss.tax_collected > 0 && (
                    <p className="mt-3 text-xs text-[var(--ink-subtle)]">
                      PPN terkumpul sebesar{' '}
                      <strong className="tabular-nums">
                        {formatRupiah(profitLoss.tax_collected)}
                      </strong>{' '}
                      dicatat terpisah dan tidak dihitung sebagai laba.
                    </p>
                  )}
                </Card>

                {/* Charts */}
                <div className="xl:col-span-3 space-y-4">
                  <Card>
                    <CardHeader
                      title="Komposisi Laba Rugi"
                      subtitle="Perbandingan Omzet, Harga Modal, Biaya, dan Laba Bersih"
                    />
                    <div className="h-60 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={profitChartData}
                          margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                        >
                          <CartesianGrid
                            strokeDasharray="3 3"
                            stroke="var(--border)"
                            vertical={false}
                          />
                          <XAxis
                            dataKey="label"
                            tick={{ fill: 'var(--ink-muted)', fontSize: 12 }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tickFormatter={(v) => formatRupiahCompact(Number(v)).replace('Rp ', '')}
                            tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
                            axisLine={false}
                            tickLine={false}
                            width={58}
                          />
                          <Tooltip
                            formatter={(v) => [formatRupiah(Number(v)), 'Nominal']}
                            contentStyle={{
                              backgroundColor: 'var(--surface)',
                              border: '1px solid var(--border)',
                              borderRadius: '10px',
                              color: 'var(--ink)',
                            }}
                            labelStyle={{ color: 'var(--ink)', fontWeight: 700 }}
                            itemStyle={{ color: 'var(--ink-muted)' }}
                          />
                          <Bar dataKey="nilai" radius={[6, 6, 0, 0]}>
                            {profitChartData.map((entry, idx) => (
                              <Cell key={`bar-${idx}`} fill={entry.color} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </Card>

                  {profitLoss.daily_series.length > 0 && (
                    <Card>
                      <CardHeader
                        title="Tren Harian Omzet vs Laba Kotor"
                        subtitle="Pergerakan penjualan harian selama periode terpilih"
                      />
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={profitLoss.daily_series}
                            margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke="var(--border)"
                              vertical={false}
                            />
                            <XAxis
                              dataKey="date"
                              tickFormatter={(v) => String(v).slice(5)}
                              tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <YAxis
                              tickFormatter={(v) =>
                                formatRupiahCompact(Number(v)).replace('Rp ', '')
                              }
                              tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
                              axisLine={false}
                              tickLine={false}
                              width={58}
                            />
                            <Tooltip
                              formatter={(v) => formatRupiah(Number(v))}
                              contentStyle={{
                                backgroundColor: 'var(--surface)',
                                border: '1px solid var(--border)',
                                borderRadius: '10px',
                                color: 'var(--ink)',
                              }}
                              labelStyle={{ color: 'var(--ink)', fontWeight: 700 }}
                              itemStyle={{ color: 'var(--ink-muted)' }}
                            />
                            <Legend />
                            <Bar
                              dataKey="revenue"
                              name="Omzet"
                              fill="var(--brand)"
                              radius={[4, 4, 0, 0]}
                            />
                            <Bar
                              dataKey="gross_profit"
                              name="Laba Kotor"
                              fill="var(--success)"
                              radius={[4, 4, 0, 0]}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </Card>
                  )}
                </div>
              </div>

              {profitLoss.expense_breakdown.length > 0 && (
                <Card>
                  <CardHeader
                    title="Rincian Biaya Operasional"
                    action={
                      onNavigate && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="no-print"
                          onClick={() => onNavigate('cash')}
                        >
                          Buka Kas &amp; Pengeluaran
                        </Button>
                      )
                    }
                  />
                  <TableContainer
                    caption="Rincian biaya operasional"
                    className="border-0 rounded-none"
                  >
                    <thead>
                      <tr>
                        <th>Kategori Biaya</th>
                        <th className="text-right">Total Nominal</th>
                        <th className="text-right">Porsi %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {profitLoss.expense_breakdown.map((row) => {
                        const pct =
                          profitLoss.operating_expenses > 0
                            ? (row.amount / profitLoss.operating_expenses) * 100
                            : 0;
                        return (
                          <tr key={row.category}>
                            <td className="font-medium text-[var(--ink)]">{row.category}</td>
                            <td className="text-right tabular-nums">{formatRupiah(row.amount)}</td>
                            <td className="text-right tabular-nums text-[var(--ink-muted)]">
                              {pct.toFixed(1)}%
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </TableContainer>
                </Card>
              )}
            </div>
          )
        ))}

      {/* TAB 2: PENJUALAN */}
      {!loading && tab === 'sales' && salesSummary && (
        <div className="space-y-4">
          <MetricStrip
            items={[
              {
                label: 'Total Nota',
                value: formatNumber(salesSummary.transactions_count, 0),
                sub: `Diskon ${formatRupiah(salesSummary.discounts_total)}`,
              },
              {
                label: 'Omzet Bersih',
                value: formatRupiah(salesSummary.net_sales),
                sub: `Retur ${formatRupiah(salesSummary.returns_total)}`,
                tone: 'brand',
              },
              {
                label: 'Tunai / Transfer / QRIS',
                value: formatRupiah(
                  salesSummary.cash_total + salesSummary.transfer_total + salesSummary.qris_total,
                ),
                sub: `Kasbon ${formatRupiah(salesSummary.debt_total)}`,
                tone: 'success',
              },
              ...(!isCashier
                ? [
                    {
                      label: 'Laba Kotor',
                      value: formatRupiah(salesSummary.gross_profit),
                      sub:
                        salesSummary.tax_total > 0
                          ? `PPN ${formatRupiah(salesSummary.tax_total)}`
                          : 'Sebelum biaya operasional',
                      tone: 'success' as const,
                    },
                  ]
                : []),
            ]}
          />

          <div className="flex flex-wrap gap-2 text-xs">
            <Badge tone="success">Tunai: {formatRupiah(salesSummary.cash_total)}</Badge>
            <Badge tone="info">Transfer: {formatRupiah(salesSummary.transfer_total)}</Badge>
            <Badge tone="brand">QRIS: {formatRupiah(salesSummary.qris_total)}</Badge>
            <Badge tone="warning">Kasbon: {formatRupiah(salesSummary.debt_total)}</Badge>
          </div>

          <Card>
            <CardHeader
              title="Daftar Transaksi Penjualan"
              subtitle={`Menampilkan ${filteredSalesItems.length} dari ${salesSummary.items.length} nota`}
              action={
                <Input
                  type="search"
                  value={salesSearch}
                  onChange={(e) => setSalesSearch(e.target.value)}
                  placeholder="Cari no. nota, pelanggan, kasir..."
                  leftAddon={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
                  wrapperClassName="w-60 no-print"
                />
              }
            />
            {filteredSalesItems.length === 0 ? (
              <EmptyState
                icon={<Receipt className="h-6 w-6" />}
                title={
                  salesSummary.items.length === 0
                    ? 'Belum ada transaksi'
                    : 'Tidak ada nota yang cocok'
                }
                description={
                  salesSummary.items.length === 0
                    ? 'Tidak ada penjualan pada rentang tanggal yang dipilih.'
                    : 'Coba kata kunci pencarian lain.'
                }
              />
            ) : (
              <TableContainer
                caption="Tabel transaksi penjualan"
                maxHeightClass="max-h-[480px]"
                className="border-0 rounded-none"
              >
                <thead>
                  <tr>
                    <th>No. Nota</th>
                    <th>Waktu</th>
                    <th>Pelanggan</th>
                    <th>Kasir</th>
                    <th>Status</th>
                    <th className="text-right">Total</th>
                    <th className="text-right">Kasbon</th>
                    <th className="text-right no-print">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSalesItems.map((sale) => (
                    <tr key={sale.id}>
                      <th className="font-mono text-xs">{sale.invoice_no}</th>
                      <td className="whitespace-nowrap text-xs text-[var(--ink-muted)]">
                        {formatDateTimeIndo(sale.created_at)}
                      </td>
                      <td>{sale.customer_name || 'Pelanggan Umum'}</td>
                      <td className="text-xs text-[var(--ink-muted)]">{sale.user_name}</td>
                      <td>{saleStatusBadge(sale.status, sale.debt_amount)}</td>
                      <td className="text-right font-semibold tabular-nums">
                        {formatRupiah(sale.grand_total)}
                      </td>
                      <td className="text-right tabular-nums text-[var(--warning)]">
                        {sale.debt_amount > 0 ? formatRupiah(sale.debt_amount) : '-'}
                      </td>
                      <td className="text-right whitespace-nowrap no-print">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={loadingDetailId === sale.id}
                            leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => void openSaleDetail(sale.id)}
                          >
                            Detail
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-10 w-10"
                            aria-label={`Cetak struk ${sale.invoice_no}`}
                            onClick={() => void handlePrintSaleReceipt(sale.id, '80mm')}
                          >
                            <Printer className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </Card>
        </div>
      )}

      {/* TAB 3: KULAKAN / PEMBELIAN */}
      {!loading && tab === 'purchases' && (
        <div className="space-y-4">
          <MetricStrip
            items={[
              {
                label: 'Total Faktur',
                value: formatNumber(purchases.total, 0),
                sub: `${purchases.items.length} tampil di halaman ini`,
              },
              {
                label: 'Nilai Kulakan',
                value: formatRupiah(purchaseSummary.grandTotal),
                sub: purchaseSummary.hasBackendTotals ? 'Total periode terpilih' : 'Pada halaman ini',
                tone: 'brand',
              },
              {
                label: 'Sisa Utang Suplier',
                value: formatRupiah(purchaseSummary.debtTotal),
                sub: `Terbayar ${formatRupiah(purchaseSummary.paidTotal)}`,
                tone: purchaseSummary.debtTotal > 0 ? 'warning' : 'success',
              },
            ]}
          />

          <Card>
            <CardHeader title="Riwayat Kulakan / Pembelian" />
            {purchases.items.length === 0 ? (
              <EmptyState
                icon={<ShoppingBag className="h-6 w-6" />}
                title="Belum ada catatan kulakan"
                description="Catat faktur kulakan di menu Stok & Kulakan."
                action={
                  onNavigate && (
                    <Button variant="primary" onClick={() => onNavigate('inventory')}>
                      Buka Stok &amp; Kulakan
                    </Button>
                  )
                }
              />
            ) : (
              <>
                <TableContainer
                  caption="Tabel laporan kulakan"
                  className="border-0 rounded-none"
                >
                  <thead>
                    <tr>
                      <th>No. Kulakan</th>
                      <th>Tanggal</th>
                      <th>Suplier</th>
                      <th>Faktur Ref</th>
                      <th>Metode</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Utang</th>
                      <th className="text-right no-print">Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {purchases.items.map((p) => (
                      <tr key={p.id}>
                        <th className="font-mono text-xs">{p.purchase_no}</th>
                        <td className="whitespace-nowrap text-xs text-[var(--ink-muted)]">
                          {formatDateTimeIndo(p.created_at)}
                        </td>
                        <td>{p.supplier_name || '-'}</td>
                        <td className="text-xs font-mono">{p.invoice_ref || '-'}</td>
                        <td>
                          <Badge tone={p.payment_method === 'DEBT' ? 'warning' : 'success'}>
                            {p.payment_method === 'DEBT'
                              ? 'Tempo'
                              : paymentMethodLabel(p.payment_method)}
                          </Badge>
                        </td>
                        <td className="text-right font-semibold tabular-nums">
                          {formatRupiah(p.grand_total)}
                        </td>
                        <td className="text-right tabular-nums text-[var(--warning)]">
                          {p.debt_amount > 0 ? formatRupiah(p.debt_amount) : '-'}
                        </td>
                        <td className="text-right no-print">
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={loadingDetailId === p.id}
                            leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => void openPurchaseDetail(p.id)}
                          >
                            Detail
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
                <Pagination
                  page={purchasePage}
                  pageSize={20}
                  total={purchases.total}
                  onPageChange={setPurchasePage}
                  className="no-print"
                />
              </>
            )}
          </Card>
        </div>
      )}

      {/* TAB 4: NILAI STOK & BARANG JARANG LAKU */}
      {!loading && tab === 'inventory' && inventory && (
        <div className="space-y-4">
          <MetricStrip
            items={[
              {
                label: 'Barang Aktif',
                value: formatNumber(inventory.total_sku, 0),
                sub: `${formatNumber(inventory.total_units)} unit total`,
              },
              ...(!isCashier
                ? [
                    {
                      label: 'Nilai Modal Stok',
                      value: formatRupiah(inventory.total_cost_value),
                      tone: 'brand' as const,
                    },
                  ]
                : []),
              {
                label: 'Nilai Jual Potensial',
                value: formatRupiah(inventory.total_sell_value),
                sub: !isCashier
                  ? `Potensi untung ${formatRupiah(inventory.potential_profit)}`
                  : undefined,
                tone: 'success',
              },
              {
                label: 'Stok Menipis / Habis',
                value: `${formatNumber(inventory.low_stock_count, 0)} / ${formatNumber(inventory.out_of_stock_count, 0)}`,
                tone:
                  inventory.out_of_stock_count > 0
                    ? 'danger'
                    : inventory.low_stock_count > 0
                      ? 'warning'
                      : 'success',
              },
            ]}
          />

          <Card>
            <CardHeader
              title="Barang Jarang Laku"
              subtitle="Barang dengan stok mengendap dan jarang terjual, pertimbangkan promo atau paket"
              action={
                onNavigate && (
                  <Button variant="outline" size="sm" onClick={() => onNavigate('products')}>
                    Kelola Barang
                  </Button>
                )
              }
            />
            {inventory.slow_moving.length === 0 ? (
              <EmptyState
                icon={<Layers className="h-6 w-6" />}
                title="Perputaran stok sangat baik"
                description="Belum ada barang jarang laku yang terdeteksi."
              />
            ) : (
              <TableContainer
                caption="Tabel barang jarang laku"
                className="border-0 rounded-none"
              >
                <thead>
                  <tr>
                    <th>Kode Barang</th>
                    <th>Nama Barang</th>
                    <th className="text-right">Stok Tersedia</th>
                    {!isCashier && <th className="text-right">Nilai Modal Tertahan</th>}
                    <th>Terakhir Terjual</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.slow_moving.map((row) => (
                    <tr key={row.product_id}>
                      <th className="font-mono text-xs">{row.product_sku}</th>
                      <td className="font-medium text-[var(--ink)]">{row.product_name}</td>
                      <td className="text-right tabular-nums">
                        {formatNumber(row.stock_qty)} {row.base_unit}
                      </td>
                      {!isCashier && (
                        <td className="text-right font-semibold tabular-nums text-[var(--warning)]">
                          {formatRupiah(row.stock_value)}
                        </td>
                      )}
                      <td className="text-xs text-[var(--ink-muted)]">
                        {row.last_sold_at ? formatDateIndo(row.last_sold_at) : 'Belum pernah'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </Card>
        </div>
      )}

      {/* TAB 5: SHIFT KASIR */}
      {!loading && tab === 'shifts' && (
        <div className="space-y-4">
          <MetricStrip
            items={[
              {
                label: 'Shift Ditutup & Cocok',
                value: `${shiftAuditSummary.matched} / ${shiftAuditSummary.closedCount}`,
                tone: 'success',
              },
              {
                label: 'Total Selisih Kurang',
                value: formatRupiah(shiftAuditSummary.shortage),
                tone: shiftAuditSummary.shortage < 0 ? 'danger' : 'default',
              },
              {
                label: 'Total Selisih Lebih',
                value: formatRupiah(shiftAuditSummary.overage),
                tone: shiftAuditSummary.overage > 0 ? 'warning' : 'default',
              },
            ]}
          />

          <Card>
            <CardHeader title="Rekap Shift Kasir & Selisih Kas" />
            {shifts.items.length === 0 ? (
              <EmptyState icon={<Clock className="h-6 w-6" />} title="Belum ada riwayat shift" />
            ) : (
              <>
                <TableContainer caption="Tabel rekap shift kasir" className="border-0 rounded-none">
                  <thead>
                    <tr>
                      <th>Kasir</th>
                      <th>Status</th>
                      <th>Buka / Tutup</th>
                      <th className="text-right">Modal Awal</th>
                      <th className="text-right">Penjualan Tunai</th>
                      <th className="text-right">Kas Seharusnya</th>
                      <th className="text-right">Uang Fisik</th>
                      <th className="text-right">Selisih</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shifts.items.map((sh) => {
                      const diff = sh.discrepancy ?? 0;
                      return (
                        <tr key={sh.id}>
                          <th className="font-medium text-[var(--ink)]">{sh.user_name}</th>
                          <td>
                            <Badge tone={sh.status === 'OPEN' ? 'info' : 'neutral'}>
                              {sh.status === 'OPEN' ? 'Aktif' : 'Ditutup'}
                            </Badge>
                          </td>
                          <td className="text-xs text-[var(--ink-muted)] whitespace-nowrap">
                            <div>{formatDateTimeIndo(sh.opened_at)}</div>
                            {sh.closed_at && (
                              <div className="text-[var(--ink-subtle)]">
                                s.d. {formatDateTimeIndo(sh.closed_at)}
                              </div>
                            )}
                          </td>
                          <td className="text-right tabular-nums">
                            {formatRupiah(sh.opening_cash)}
                          </td>
                          <td className="text-right tabular-nums">
                            {formatRupiah(sh.total_cash_sales)}
                          </td>
                          <td className="text-right tabular-nums">
                            {sh.expected_cash !== null ? formatRupiah(sh.expected_cash) : '-'}
                          </td>
                          <td className="text-right tabular-nums">
                            {sh.closing_cash !== null ? formatRupiah(sh.closing_cash) : '-'}
                          </td>
                          <td className="text-right whitespace-nowrap">
                            {sh.status !== 'CLOSED' ? (
                              <span className="text-xs text-[var(--ink-subtle)]">Berjalan</span>
                            ) : diff === 0 ? (
                              <Badge tone="success">Cocok</Badge>
                            ) : diff < 0 ? (
                              <Badge tone="danger">{formatRupiah(diff)}</Badge>
                            ) : (
                              <Badge tone="warning">+{formatRupiah(diff)}</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </TableContainer>
                <Pagination
                  page={shiftPage}
                  pageSize={20}
                  total={shifts.total}
                  onPageChange={setShiftPage}
                  className="no-print"
                />
              </>
            )}
          </Card>
        </div>
      )}

      {/* TAB 6: KASBON & UTANG SUPLIER */}
      {!loading && tab === 'debts' && debts && (
        <div className="space-y-4">
          <MetricStrip
            items={[
              {
                label: 'Total Kasbon Pelanggan',
                value: formatRupiah(debts.customer_debt_total),
                tone: 'brand',
              },
              {
                label: 'Kasbon Jatuh Tempo',
                value: formatRupiah(debts.overdue_receivables),
                tone: debts.overdue_receivables > 0 ? 'danger' : 'success',
              },
              {
                label: 'Total Utang Suplier',
                value: formatRupiah(debts.supplier_debt_total),
                tone: 'warning',
              },
              {
                label: 'Utang Jatuh Tempo',
                value: formatRupiah(debts.overdue_payables),
                tone: debts.overdue_payables > 0 ? 'danger' : 'success',
              },
            ]}
          />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader
                title="Kasbon Pelanggan"
                subtitle={`${debts.customer_rows.length} tagihan belum lunas`}
                action={
                  onNavigate && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onNavigate('categories', 'tab=customers&filter=debt')}
                    >
                      Terima Cicilan
                    </Button>
                  )
                }
              />
              {debts.customer_rows.length === 0 ? (
                <EmptyState icon={<Users className="h-6 w-6" />} title="Tidak ada kasbon pelanggan" />
              ) : (
                <TableContainer
                  caption="Tabel kasbon pelanggan"
                  maxHeightClass="max-h-96"
                  className="border-0 rounded-none"
                >
                  <thead>
                    <tr>
                      <th>Pelanggan</th>
                      <th>No. Nota</th>
                      <th>Jatuh Tempo</th>
                      <th className="text-right">Sisa Kasbon</th>
                    </tr>
                  </thead>
                  <tbody>
                    {debts.customer_rows.map((row) => (
                      <tr key={row.doc_id}>
                        <th className="font-medium text-[var(--ink)]">{row.party_name}</th>
                        <td className="font-mono text-xs">{row.doc_no}</td>
                        <td>
                          <div className="flex flex-col gap-1">
                            {renderAgingBadge(row.due_date)}
                            {row.due_date && (
                              <span className="text-[11px] text-[var(--ink-subtle)]">
                                {formatDateIndo(row.due_date)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="text-right font-bold tabular-nums text-[var(--danger)]">
                          {formatRupiah(row.debt_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )}
            </Card>

            <Card>
              <CardHeader
                title="Utang Suplier"
                subtitle={`${debts.supplier_rows.length} faktur belum lunas`}
                action={
                  onNavigate && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onNavigate('categories', 'tab=suppliers&filter=debt')}
                    >
                      Bayar Utang
                    </Button>
                  )
                }
              />
              {debts.supplier_rows.length === 0 ? (
                <EmptyState
                  icon={<ShoppingBag className="h-6 w-6" />}
                  title="Tidak ada utang suplier"
                />
              ) : (
                <TableContainer
                  caption="Tabel utang suplier"
                  maxHeightClass="max-h-96"
                  className="border-0 rounded-none"
                >
                  <thead>
                    <tr>
                      <th>Suplier</th>
                      <th>No. Faktur</th>
                      <th>Jatuh Tempo</th>
                      <th className="text-right">Sisa Utang</th>
                    </tr>
                  </thead>
                  <tbody>
                    {debts.supplier_rows.map((row) => (
                      <tr key={row.doc_id}>
                        <th className="font-medium text-[var(--ink)]">{row.party_name}</th>
                        <td className="font-mono text-xs">{row.doc_no}</td>
                        <td>
                          <div className="flex flex-col gap-1">
                            {renderAgingBadge(row.due_date)}
                            {row.due_date && (
                              <span className="text-[11px] text-[var(--ink-subtle)]">
                                {formatDateIndo(row.due_date)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="text-right font-bold tabular-nums text-[var(--warning)]">
                          {formatRupiah(row.debt_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Sale Detail Dialog (Retur & Batalkan preserved!) */}
      <Dialog
        open={Boolean(saleDetail)}
        onClose={() => setSaleDetail(null)}
        title={saleDetail ? `No. Nota ${saleDetail.sale.invoice_no}` : 'Detail Nota'}
        description={
          saleDetail
            ? `${formatDateTimeIndo(saleDetail.sale.created_at)} · Kasir: ${saleDetail.sale.user_name}`
            : undefined
        }
        size="lg"
        footer={
          saleDetail && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {saleDetail.sale.status !== 'VOID' && saleDetail.sale.status !== 'RETURNED' && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => openReturnFromDetail(saleDetail)}
                    >
                      Retur
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      leftIcon={<XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => {
                        setVoidReason('');
                        setVoidPin('');
                        setVoidError('');
                        setVoidTarget(saleDetail);
                      }}
                    >
                      Batalkan
                    </Button>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, '58mm')}
                >
                  Struk 58mm
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, '80mm')}
                >
                  Struk 80mm
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, 'a4')}
                >
                  Nota A4
                </Button>
              </div>
            </div>
          )
        }
      >
        {saleDetail && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                Pelanggan: <strong>{saleDetail.sale.customer_name || 'Pelanggan Umum'}</strong>
              </span>
              {saleStatusBadge(saleDetail.sale.status, saleDetail.sale.debt_amount)}
            </div>
            <TableContainer caption="Barang dalam nota">
              <thead>
                <tr>
                  <th>Barang</th>
                  <th className="text-right">Jml</th>
                  <th className="text-right">Harga</th>
                  <th className="text-right">Diskon</th>
                  <th className="text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {saleDetail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="font-medium">{it.product_name}</td>
                    <td className="text-right tabular-nums">
                      {formatNumber(it.qty)} {it.unit_name}
                    </td>
                    <td className="text-right tabular-nums">{formatRupiah(it.unit_price)}</td>
                    <td className="text-right tabular-nums">
                      {it.discount_amount > 0 ? formatRupiah(it.discount_amount) : '-'}
                    </td>
                    <td className="text-right font-semibold tabular-nums">
                      {formatRupiah(it.line_total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-2">
                <p className="font-bold text-[var(--ink)]">Pembayaran</p>
                {saleDetail.payments.map((p) => (
                  <div
                    key={p.id}
                    className="space-y-0.5 border-b border-[var(--border)]/60 pb-1.5 last:border-b-0 last:pb-0"
                  >
                    <div className="flex justify-between">
                      <span className="font-semibold text-[var(--ink)]">
                        {paymentMethodLabel(p.method)}
                      </span>
                      <span className="tabular-nums font-bold text-[var(--ink)]">
                        {formatRupiah(p.amount)}
                      </span>
                    </div>
                    {p.bank_account_label && (
                      <div className="flex justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span>Rekening Tujuan Toko</span>
                        <span className="font-semibold text-[var(--ink)] text-right">
                          {p.bank_account_label}
                        </span>
                      </div>
                    )}
                    {p.reference && (
                      <div className="flex justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span>No. Referensi Pelanggan</span>
                        <span className="font-mono text-[var(--ink)] text-right break-all">
                          {p.reference}
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatRupiah(saleDetail.sale.subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Diskon</span>
                  <span className="tabular-nums">
                    -{' '}
                    {formatRupiah(
                      saleDetail.sale.item_discount_total + saleDetail.sale.cart_discount_amount,
                    )}
                  </span>
                </div>
                {saleDetail.sale.tax_amount > 0 && (
                  <div className="flex justify-between">
                    <span>PPN ({saleDetail.sale.tax_percent}%)</span>
                    <span className="tabular-nums">{formatRupiah(saleDetail.sale.tax_amount)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-[var(--border)] pt-1.5 text-sm font-extrabold text-[var(--ink)]">
                  <span>Total Akhir</span>
                  <span className="tabular-nums">{formatRupiah(saleDetail.sale.grand_total)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Kembalian</span>
                  <span className="tabular-nums">
                    {formatRupiah(saleDetail.sale.change_amount)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Void Sale Dialog */}
      <Dialog
        open={Boolean(voidTarget)}
        onClose={() => setVoidTarget(null)}
        title="Batalkan Transaksi"
        description={`No. Nota ${voidTarget?.sale.invoice_no ?? ''}: stok barang dan kas akan dikembalikan otomatis.`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidTarget(null)} disabled={voiding}>
              Tutup
            </Button>
            <Button variant="danger" loading={voiding} onClick={() => void handleVoidSaleSubmit()}>
              Ya, Batalkan
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Alasan Pembatalan"
            required
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Contoh: salah input barang / pembeli batal"
            autoFocus
          />
          {!isOwnerOrManager && (
            <PinPad
              value={voidPin}
              onChange={setVoidPin}
              label="PIN Pemilik / Manajer"
              error={voidError}
              disabled={voiding}
            />
          )}
          {isOwnerOrManager && voidError && (
            <p role="alert" className="text-xs font-semibold text-[var(--danger)]">
              {voidError}
            </p>
          )}
        </div>
      </Dialog>

      {/* Return Sale Dialog */}
      <Dialog
        open={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        title="Retur Barang Penjualan"
        description={`No. Nota ${returnTarget?.sale.invoice_no ?? ''}: pilih barang dan jumlah yang diretur.`}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReturnTarget(null)} disabled={returning}>
              Tutup
            </Button>
            <Button
              variant="primary"
              loading={returning}
              onClick={() => void handleReturnSaleSubmit()}
            >
              Proses Retur
            </Button>
          </>
        }
      >
        {returnTarget && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div
              className={
                isOwnerOrManager ? 'md:col-span-12 space-y-3' : 'md:col-span-7 space-y-3'
              }
            >
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {returnTarget.items.map((item) => {
                  const maxRet = Math.max(0, Number((item.qty - item.returned_qty).toFixed(3)));
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl bg-[var(--surface-muted)]/55 p-3 space-y-2 text-xs"
                    >
                      <div className="flex justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">{item.product_name}</span>
                        <span className="text-[var(--ink-muted)] tabular-nums">
                          Bisa retur: {formatNumber(maxRet)} {item.unit_name}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[var(--ink-muted)]">Jml retur:</span>
                          <input
                            type="number"
                            min="0"
                            max={maxRet}
                            step="any"
                            disabled={maxRet <= 0}
                            value={returnQtys[item.id] ?? 0}
                            onChange={(e) => {
                              const v = Math.min(
                                maxRet,
                                Math.max(0, parseFloat(e.target.value) || 0),
                              );
                              setReturnQtys((prev) => ({ ...prev, [item.id]: v }));
                            }}
                            className="h-10 w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-center font-bold tabular-nums"
                          />
                        </div>
                        <label className="inline-flex min-h-10 items-center gap-1.5 text-[var(--ink-muted)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={returnRestock[item.id] ?? true}
                            onChange={(e) =>
                              setReturnRestock((prev) => ({
                                ...prev,
                                [item.id]: e.target.checked,
                              }))
                            }
                          />
                          Kembalikan ke stok
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Select
                  label="Metode Pengembalian"
                  value={returnMethod}
                  onChange={(e) =>
                    setReturnMethod(e.target.value as 'CASH' | 'TRANSFER' | 'DEBT_REDUCE')
                  }
                >
                  <option value="CASH">Tunai (dari laci kasir)</option>
                  <option value="TRANSFER">Transfer Bank</option>
                  <option value="DEBT_REDUCE">Potong Kasbon Pelanggan</option>
                </Select>
                <Input
                  label="Alasan Retur"
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="Contoh: rusak / kedaluwarsa / tukar"
                />
              </div>
              {isOwnerOrManager && returnError && (
                <p role="alert" className="text-xs font-semibold text-[var(--danger)]">
                  {returnError}
                </p>
              )}
            </div>
            {!isOwnerOrManager && (
              <div className="md:col-span-5 flex flex-col justify-center rounded-xl bg-[var(--surface-muted)]/45 p-3">
                <PinPad
                  value={returnPin}
                  onChange={setReturnPin}
                  label="PIN Pemilik / Manajer"
                  error={returnError}
                  disabled={returning}
                />
              </div>
            )}
          </div>
        )}
      </Dialog>

      {/* Purchase Detail Dialog */}
      <Dialog
        open={Boolean(purchaseDetail)}
        onClose={() => setPurchaseDetail(null)}
        title={purchaseDetail ? `Faktur ${purchaseDetail.purchase.purchase_no}` : 'Detail Kulakan'}
        description={
          purchaseDetail
            ? `${purchaseDetail.purchase.supplier_name || 'Tanpa Suplier'} · ${formatDateTimeIndo(purchaseDetail.purchase.created_at)}`
            : undefined
        }
        size="lg"
      >
        {purchaseDetail && (
          <div className="space-y-4">
            <TableContainer caption="Barang dalam faktur kulakan">
              <thead>
                <tr>
                  <th>Barang</th>
                  <th className="text-right">Jml</th>
                  <th className="text-right">Harga Beli</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {purchaseDetail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="font-medium">{it.product_name}</td>
                    <td className="text-right tabular-nums">
                      {formatNumber(it.qty)} {it.unit_name}
                    </td>
                    <td className="text-right tabular-nums">{formatRupiah(it.unit_cost)}</td>
                    <td className="text-right font-semibold tabular-nums">
                      {formatRupiah(it.line_total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
            <div className="flex justify-end">
              <div className="w-full max-w-xs rounded-xl bg-[var(--surface-muted)] p-3 text-sm space-y-1">
                <div className="flex justify-between">
                  <span>Total Akhir</span>
                  <strong className="tabular-nums">
                    {formatRupiah(purchaseDetail.purchase.grand_total)}
                  </strong>
                </div>
                <div className="flex justify-between text-xs">
                  <span>Dibayar</span>
                  <span className="tabular-nums">
                    {formatRupiah(purchaseDetail.purchase.paid_amount)}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-[var(--warning)]">
                  <span>Sisa Utang</span>
                  <span className="tabular-nums">
                    {formatRupiah(purchaseDetail.purchase.debt_amount)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
