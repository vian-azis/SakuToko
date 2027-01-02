import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Download,
  Eye,
  FileText,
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
  Pagination,
  PinPad,
  Select,
  Skeleton,
  StatCard,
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
  profit_loss: 'Laporan Laba Rugi Bersih',
  sales: 'Laporan Penjualan',
  purchases: 'Laporan Pembelian & Restock',
  inventory: 'Nilai Stok & Barang Kurang Laku',
  shifts: 'Rekap Shift Kasir',
  debts: 'Laporan Hutang & Piutang',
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
  const [purchases, setPurchases] = useState<{ items: Purchase[]; total: number; page: number }>({
    items: [],
    total: 0,
    page: 1,
  });
  const [purchasePage, setPurchasePage] = useState(1);
  const [inventory, setInventory] = useState<InventoryValuationReport | null>(null);
  const [shifts, setShifts] = useState<{ items: CashierShift[]; total: number }>({ items: [], total: 0 });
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
        setPurchases({ items: res.items, total: res.total, page: res.page });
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
        title: 'Gagal export Excel',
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
        title: 'Gagal membuka faktur pembelian',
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
        (s.customer_name || 'umum').toLowerCase().includes(debouncedSalesSearch) ||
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
    const shortage = closed.filter((s) => (s.discrepancy ?? 0) < 0).reduce((acc, s) => acc + (s.discrepancy ?? 0), 0);
    const overage = closed.filter((s) => (s.discrepancy ?? 0) > 0).reduce((acc, s) => acc + (s.discrepancy ?? 0), 0);
    return { closedCount: closed.length, matched, shortage, overage };
  }, [shifts.items]);

  const purchaseSummary = useMemo(() => {
    const grandTotal = purchases.items.reduce((a, p) => a + p.grand_total, 0);
    const paidTotal = purchases.items.reduce((a, p) => a + p.paid_amount, 0);
    const debtTotal = purchases.items.reduce((a, p) => a + p.debt_amount, 0);
    return { grandTotal, paidTotal, debtTotal };
  }, [purchases.items]);

  const waterfallChartData = useMemo(() => {
    if (!profitLoss) return [];
    return [
      { label: 'Kotor', nilai: profitLoss.gross_sales },
      { label: 'Bersih', nilai: profitLoss.net_sales },
      { label: 'HPP', nilai: profitLoss.hpp_total },
      { label: 'Laba Kotor', nilai: profitLoss.gross_profit },
      { label: 'Biaya', nilai: profitLoss.operating_expenses },
      { label: 'Laba Bersih', nilai: profitLoss.net_profit },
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
    <div className="space-y-5">
      {/* Print-only Letterhead */}
      <div className="print-only mb-4 border-b border-slate-300 pb-3">
        <h1 className="text-xl font-bold text-black">{store?.name || 'SakuToko'}</h1>
        {store?.address && <p className="text-xs text-slate-700">{store.address}</p>}
        <p className="mt-1 text-sm font-semibold text-black">{TAB_TITLES[tab]}</p>
        <p className="text-xs text-slate-600">
          Periode: {dateFrom ? formatDateIndo(dateFrom) : 'Awal'} s/d {dateTo ? formatDateIndo(dateTo) : 'Sekarang'}
        </p>
      </div>

      {/* Header */}
      <div className="no-print flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--ink)] flex items-center gap-2.5">
            <BarChart3 className="h-7 w-7 text-[var(--brand)]" aria-hidden="true" />
            Laporan &amp; Analitik
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Laba rugi, penjualan, nilai stok, shift kasir, dan kasbon.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
            onClick={() => void loadTabData()}
          >
            Muat Ulang
          </Button>
          <Button
            variant="outline"
            leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
            onClick={handlePrintPage}
          >
            Cetak / PDF
          </Button>
          <Button
            variant="primary"
            loading={exporting}
            leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
            onClick={() => void handleExportExcel()}
          >
            Export Excel (.xlsx)
          </Button>
        </div>
      </div>

      {/* Date Preset Bar (shown for date-filtered reports) */}
      {tabUsesDateFilter ? (
        <Card padding="sm" className="no-print">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preset periode laporan">
              {[
                { id: 'today', label: 'Hari Ini' },
                { id: 'yesterday', label: 'Kemarin' },
                { id: '7d', label: '7 Hari' },
                { id: 'month', label: 'Bulan Ini' },
                { id: 'last_month', label: 'Bulan Lalu' },
                { id: 'year', label: 'Tahun Ini' },
                { id: 'custom', label: 'Kustom' },
              ].map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant={preset === p.id ? 'primary' : 'secondary'}
                  onClick={() => applyPreset(p.id as DatePreset)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Input
                type="date"
                label="Dari"
                value={dateFrom}
                onChange={(e) => {
                  setPreset('custom');
                  setDateFrom(e.target.value);
                  setPurchasePage(1);
                }}
              />
              <Input
                type="date"
                label="Sampai"
                value={dateTo}
                onChange={(e) => {
                  setPreset('custom');
                  setDateTo(e.target.value);
                  setPurchasePage(1);
                }}
              />
            </div>
          </div>
        </Card>
      ) : (
        <div className="no-print flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3.5 py-2 text-xs text-[var(--ink-muted)]">
          <Clock className="h-3.5 w-3.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
          <span>Menampilkan posisi data terkini per hari ini.</span>
        </div>
      )}

      {/* Tabs */}
      <div className="no-print">
        <Tabs<ReportTab>
          ariaLabel="Jenis laporan"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'profit_loss',
              label: 'Laba Rugi Bersih',
              icon: <TrendingUp className="h-4 w-4" aria-hidden="true" />,
              disabled: isCashier,
            },
            { id: 'sales', label: 'Penjualan', icon: <Receipt className="h-4 w-4" aria-hidden="true" /> },
            { id: 'purchases', label: 'Pembelian', icon: <ShoppingBag className="h-4 w-4" aria-hidden="true" /> },
            { id: 'inventory', label: 'Nilai Stok & Kurang Laku', icon: <Layers className="h-4 w-4" aria-hidden="true" /> },
            { id: 'shifts', label: 'Shift Kasir', icon: <Clock className="h-4 w-4" aria-hidden="true" /> },
            { id: 'debts', label: 'Hutang & Piutang', icon: <Users className="h-4 w-4" aria-hidden="true" /> },
          ]}
        />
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
      {loading && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      )}

      {/* TAB 1: LABA RUGI BERSIH */}
      {!loading && tab === 'profit_loss' && (
        isCashier ? (
          <EmptyState
            icon={<Lock className="h-6 w-6" />}
            title="Akses Terbatas"
            description="Laporan Laba Rugi Bersih hanya dapat dilihat oleh Pemilik atau Manajer toko."
          />
        ) : profitLoss && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
              <StatCard
                label="Penjualan Bersih"
                value={formatRupiah(profitLoss.net_sales)}
                sublabel={`${formatNumber(profitLoss.transactions_count)} nota`}
                tone="info"
                icon={<Receipt className="h-5 w-5" />}
              />
              <StatCard
                label="Laba Kotor"
                value={formatRupiah(profitLoss.gross_profit)}
                sublabel={`Margin ${profitLoss.gross_margin_percent.toFixed(1)}%`}
                tone="brand"
                icon={<TrendingUp className="h-5 w-5" />}
              />
              <StatCard
                label="Biaya Operasional"
                value={formatRupiah(profitLoss.operating_expenses)}
                sublabel={`Lain-lain: ${formatRupiah(profitLoss.other_income)}`}
                tone="warning"
                icon={<FileText className="h-5 w-5" />}
              />
              <StatCard
                label="Laba Bersih"
                value={formatRupiah(profitLoss.net_profit)}
                sublabel={`Margin ${profitLoss.net_margin_percent.toFixed(1)}%`}
                tone={profitLoss.net_profit >= 0 ? 'success' : 'danger'}
                icon={<TrendingUp className="h-5 w-5" />}
              />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              {/* Waterfall Card */}
              <Card className="xl:col-span-2">
                <CardHeader
                  title="Rincian Laba Rugi"
                  subtitle={`${formatDateIndo(profitLoss.period_from)} - ${formatDateIndo(profitLoss.period_to)}`}
                />
                <dl className="divide-y divide-[var(--border)] text-sm">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">Penjualan Kotor</dt>
                    <dd className="font-semibold tabular-nums text-[var(--ink)]">{formatRupiah(profitLoss.gross_sales)}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">− Diskon Item</dt>
                    <dd className="tabular-nums text-[var(--danger)]">− {formatRupiah(profitLoss.item_discounts)}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">− Diskon Nota</dt>
                    <dd className="tabular-nums text-[var(--danger)]">− {formatRupiah(profitLoss.cart_discounts)}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">− Retur Penjualan</dt>
                    <dd className="tabular-nums text-[var(--danger)]">− {formatRupiah(profitLoss.returns_total)}</dd>
                  </div>
                  <div className="flex items-center justify-between bg-[var(--surface-muted)]/70 px-2.5 py-2.5 font-bold rounded-lg my-1">
                    <dt className="text-[var(--ink)]">= Penjualan Bersih</dt>
                    <dd className="tabular-nums text-[var(--ink)]">{formatRupiah(profitLoss.net_sales)}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">− HPP (Harga Pokok Penjualan)</dt>
                    <dd className="tabular-nums text-[var(--danger)]">− {formatRupiah(profitLoss.hpp_total)}</dd>
                  </div>
                  <div className="flex items-center justify-between bg-[var(--brand-soft)] px-2.5 py-2.5 font-bold rounded-lg my-1">
                    <dt className="text-[var(--ink)]">= Laba Kotor ({profitLoss.gross_margin_percent.toFixed(1)}%)</dt>
                    <dd className="tabular-nums text-[var(--brand)]">{formatRupiah(profitLoss.gross_profit)}</dd>
                  </div>
                  {profitLoss.other_income > 0 && (
                    <div className="flex items-center justify-between py-2.5">
                      <dt className="text-[var(--ink-muted)]">+ Pendapatan Lain</dt>
                      <dd className="tabular-nums text-[var(--success)]">+ {formatRupiah(profitLoss.other_income)}</dd>
                    </div>
                  )}
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[var(--ink-muted)]">− Biaya Operasional</dt>
                    <dd className="tabular-nums text-[var(--danger)]">− {formatRupiah(profitLoss.operating_expenses)}</dd>
                  </div>
                  <div
                    className={`flex items-center justify-between px-3 py-3 font-extrabold rounded-xl mt-2 text-base ${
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
                    Catatan: PPN terkumpul sebesar <strong className="tabular-nums">{formatRupiah(profitLoss.tax_collected)}</strong> dicatat terpisah dan tidak dihitung sebagai laba.
                  </p>
                )}
              </Card>

              {/* Charts */}
              <div className="xl:col-span-3 space-y-5">
                <Card>
                  <CardHeader
                    title="Grafik Komponen Laba Rugi"
                    subtitle="Perbandingan omzet, HPP, biaya operasional, dan laba bersih"
                  />
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={waterfallChartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                        <XAxis dataKey="label" tick={{ fill: 'var(--ink-muted)', fontSize: 12 }} />
                        <YAxis
                          tickFormatter={(v) => formatRupiahCompact(Number(v)).replace('Rp ', '')}
                          tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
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
                        <Bar dataKey="nilai" name="Nominal (Rp)" fill="var(--brand)" radius={[6, 6, 0, 0]} />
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
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={profitLoss.daily_series} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                          <XAxis
                            dataKey="date"
                            tickFormatter={(v) => String(v).slice(5)}
                            tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
                          />
                          <YAxis
                            tickFormatter={(v) => formatRupiahCompact(Number(v)).replace('Rp ', '')}
                            tick={{ fill: 'var(--ink-muted)', fontSize: 11 }}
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
                          <Bar dataKey="revenue" name="Omzet" fill="var(--brand)" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="gross_profit" name="Laba Kotor" fill="var(--success)" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </Card>
                )}
              </div>
            </div>

            {profitLoss.expense_breakdown.length > 0 && (
              <Card>
                <CardHeader title="Rincian Biaya Operasional per Kategori" />
                <TableContainer caption="Rincian biaya operasional">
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
                          <td className="text-right tabular-nums text-[var(--ink-muted)]">{pct.toFixed(1)}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </TableContainer>
              </Card>
            )}
          </div>
        )
      )}

      {/* TAB 2: PENJUALAN */}
      {!loading && tab === 'sales' && salesSummary && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
            <StatCard
              label="Total Transaksi"
              value={formatNumber(salesSummary.transactions_count)}
              sublabel={`Diskon: ${formatRupiah(salesSummary.discounts_total)}`}
              tone="info"
            />
            <StatCard
              label="Penjualan Bersih"
              value={formatRupiah(salesSummary.net_sales)}
              sublabel={`Retur: ${formatRupiah(salesSummary.returns_total)}`}
              tone="brand"
            />
            <StatCard
              label="Tunai / Transfer / QRIS"
              value={formatRupiah(salesSummary.cash_total + salesSummary.transfer_total + salesSummary.qris_total)}
              sublabel={`Kasbon: ${formatRupiah(salesSummary.debt_total)}`}
              tone="success"
            />
            {!isCashier && (
              <StatCard
                label="Laba Kotor"
                value={formatRupiah(salesSummary.gross_profit)}
                sublabel={`PPN: ${formatRupiah(salesSummary.tax_total)}`}
                tone="success"
              />
            )}
          </div>

          <Card padding="sm">
            <div className="flex flex-wrap gap-3 text-xs">
              <Badge tone="success">Tunai: {formatRupiah(salesSummary.cash_total)}</Badge>
              <Badge tone="info">Transfer: {formatRupiah(salesSummary.transfer_total)}</Badge>
              <Badge tone="brand">QRIS: {formatRupiah(salesSummary.qris_total)}</Badge>
              <Badge tone="warning">Kasbon: {formatRupiah(salesSummary.debt_total)}</Badge>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Daftar Transaksi Penjualan"
              subtitle={`Menampilkan ${filteredSalesItems.length} dari ${salesSummary.items.length} nota pada periode terpilih`}
              action={
                <Input
                  type="search"
                  value={salesSearch}
                  onChange={(e) => setSalesSearch(e.target.value)}
                  placeholder="Cari no. nota, pelanggan, kasir..."
                  leftAddon={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
                  wrapperClassName="w-60 no-print"
                  className="min-h-9 text-xs"
                />
              }
            />
            {filteredSalesItems.length === 0 ? (
              <EmptyState
                icon={<Receipt className="h-6 w-6" />}
                title={salesSummary.items.length === 0 ? 'Belum ada transaksi' : 'Tidak ada nota yang cocok'}
                description={
                  salesSummary.items.length === 0
                    ? 'Tidak ada penjualan pada rentang tanggal yang dipilih.'
                    : 'Coba kata kunci pencarian lain.'
                }
              />
            ) : (
              <TableContainer caption="Tabel transaksi penjualan" maxHeightClass="max-h-[480px]">
                <thead>
                  <tr>
                    <th>No. Nota</th>
                    <th>Waktu</th>
                    <th>Pelanggan</th>
                    <th>Kasir</th>
                    <th>Status</th>
                    <th className="text-right">Total</th>
                    <th className="text-right">Hutang</th>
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
                      <td>{sale.customer_name || 'Umum'}</td>
                      <td className="text-xs text-[var(--ink-muted)]">{sale.user_name}</td>
                      <td>{saleStatusBadge(sale.status, sale.debt_amount)}</td>
                      <td className="text-right font-semibold tabular-nums">{formatRupiah(sale.grand_total)}</td>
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
                            size="sm"
                            aria-label={`Cetak struk ${sale.invoice_no}`}
                            onClick={() => void handlePrintSaleReceipt(sale.id, '80mm')}
                          >
                            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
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

      {/* TAB 3: PEMBELIAN */}
      {!loading && tab === 'purchases' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatCard label="Total Faktur (Halaman Ini)" value={formatNumber(purchases.items.length)} sublabel={`Total semua: ${purchases.total}`} tone="info" />
            <StatCard label="Nilai Pembelian (Halaman Ini)" value={formatRupiah(purchaseSummary.grandTotal)} tone="brand" />
            <StatCard label="Sisa Hutang (Halaman Ini)" value={formatRupiah(purchaseSummary.debtTotal)} sublabel={`Terbayar: ${formatRupiah(purchaseSummary.paidTotal)}`} tone={purchaseSummary.debtTotal > 0 ? 'warning' : 'success'} />
          </div>

          <Card>
            <CardHeader title="Riwayat Pembelian / Restock" />
            {purchases.items.length === 0 ? (
              <EmptyState
                icon={<ShoppingBag className="h-6 w-6" />}
                title="Belum ada pembelian"
                description="Catat faktur restock di menu Stok & Pembelian."
                action={
                  onNavigate && (
                    <Button variant="primary" onClick={() => onNavigate('inventory')}>
                      Buka Pembelian
                    </Button>
                  )
                }
              />
            ) : (
              <>
                <TableContainer caption="Tabel laporan pembelian">
                  <thead>
                    <tr>
                      <th>No. Pembelian</th>
                      <th>Tanggal</th>
                      <th>Suplier</th>
                      <th>Faktur Ref</th>
                      <th>Metode</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Hutang</th>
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
                            {p.payment_method === 'DEBT' ? 'Tempo' : paymentMethodLabel(p.payment_method)}
                          </Badge>
                        </td>
                        <td className="text-right font-semibold tabular-nums">{formatRupiah(p.grand_total)}</td>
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

      {/* TAB 4: VALUASI STOK & SLOW-MOVING */}
      {!loading && tab === 'inventory' && inventory && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
            <StatCard label="Total SKU Aktif" value={formatNumber(inventory.total_sku)} sublabel={`Total unit: ${formatNumber(inventory.total_units)}`} tone="info" />
            {!isCashier && (
              <StatCard label="Nilai Modal Stok (HPP)" value={formatRupiah(inventory.total_cost_value)} tone="brand" />
            )}
            <StatCard label="Nilai Jual Potensial" value={formatRupiah(inventory.total_sell_value)} tone="success" />
            {!isCashier && (
              <StatCard label="Potensi Laba Kotor" value={formatRupiah(inventory.potential_profit)} tone="success" />
            )}
            <StatCard label="Stok Menipis" value={formatNumber(inventory.low_stock_count)} tone={inventory.low_stock_count > 0 ? 'warning' : 'neutral'} />
            <StatCard label="Stok Habis" value={formatNumber(inventory.out_of_stock_count)} tone={inventory.out_of_stock_count > 0 ? 'danger' : 'neutral'} />
          </div>

          <Card>
            <CardHeader
              title="Barang Kurang Laku"
              subtitle="Barang dengan stok mengendap dan jarang terjual, pertimbangkan promo atau paket bundling"
              action={
                onNavigate && (
                  <Button variant="outline" size="sm" onClick={() => onNavigate('products')}>
                    Kelola Produk
                  </Button>
                )
              }
            />
            {inventory.slow_moving.length === 0 ? (
              <EmptyState
                icon={<Layers className="h-6 w-6" />}
                title="Perputaran stok sangat baik!"
                description="Belum ada barang kurang laku yang terdeteksi."
              />
            ) : (
              <TableContainer caption="Tabel produk slow moving">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Nama Produk</th>
                    <th className="text-right">Stok Tersedia</th>
                    {!isCashier && <th className="text-right">Nilai Mengendap (HPP)</th>}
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
                        {row.last_sold_at ? formatDateIndo(row.last_sold_at) : 'Belum pernah terjual'}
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
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatCard
              label="Shift Ditutup & Cocok"
              value={`${shiftAuditSummary.matched} / ${shiftAuditSummary.closedCount}`}
              tone="success"
            />
            <StatCard
              label="Total Selisih Kurang"
              value={formatRupiah(shiftAuditSummary.shortage)}
              tone={shiftAuditSummary.shortage < 0 ? 'danger' : 'neutral'}
            />
            <StatCard
              label="Total Selisih Lebih"
              value={formatRupiah(shiftAuditSummary.overage)}
              tone={shiftAuditSummary.overage > 0 ? 'warning' : 'neutral'}
            />
          </div>

          <Card>
            <CardHeader title="Rekap Shift Kasir & Selisih Kas" />
            {shifts.items.length === 0 ? (
              <EmptyState icon={<Clock className="h-6 w-6" />} title="Belum ada riwayat shift" />
            ) : (
              <>
                <TableContainer caption="Tabel audit shift kasir">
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
                            {sh.closed_at && <div className="text-[var(--ink-subtle)]">s/d {formatDateTimeIndo(sh.closed_at)}</div>}
                          </td>
                          <td className="text-right tabular-nums">{formatRupiah(sh.opening_cash)}</td>
                          <td className="text-right tabular-nums">{formatRupiah(sh.total_cash_sales)}</td>
                          <td className="text-right tabular-nums">{sh.expected_cash !== null ? formatRupiah(sh.expected_cash) : '-'}</td>
                          <td className="text-right tabular-nums">{sh.closing_cash !== null ? formatRupiah(sh.closing_cash) : '-'}</td>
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

      {/* TAB 6: HUTANG & PIUTANG */}
      {!loading && tab === 'debts' && debts && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
            <StatCard label="Total Piutang Pelanggan" value={formatRupiah(debts.customer_debt_total)} tone="info" />
            <StatCard
              label="Piutang Jatuh Tempo"
              value={formatRupiah(debts.overdue_receivables)}
              tone={debts.overdue_receivables > 0 ? 'danger' : 'success'}
              icon={<AlertTriangle className="h-5 w-5" />}
            />
            <StatCard label="Total Hutang Suplier" value={formatRupiah(debts.supplier_debt_total)} tone="warning" />
            <StatCard
              label="Hutang Jatuh Tempo"
              value={formatRupiah(debts.overdue_payables)}
              tone={debts.overdue_payables > 0 ? 'danger' : 'success'}
              icon={<AlertTriangle className="h-5 w-5" />}
            />
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <Card>
              <CardHeader
                title="Piutang Pelanggan (Kasbon)"
                subtitle={`${debts.customer_rows.length} nota belum lunas`}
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
                <EmptyState icon={<Users className="h-6 w-6" />} title="Tidak ada piutang pelanggan" />
              ) : (
                <TableContainer caption="Tabel piutang pelanggan" maxHeightClass="max-h-96">
                  <thead>
                    <tr>
                      <th>Pelanggan</th>
                      <th>No. Nota</th>
                      <th>Jatuh Tempo</th>
                      <th className="text-right">Sisa Piutang</th>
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
                              <span className="text-[11px] text-[var(--ink-subtle)]">{formatDateIndo(row.due_date)}</span>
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
                title="Hutang ke Suplier"
                subtitle={`${debts.supplier_rows.length} faktur belum lunas`}
                action={
                  onNavigate && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onNavigate('categories', 'tab=suppliers&filter=debt')}
                    >
                      Bayar Hutang
                    </Button>
                  )
                }
              />
              {debts.supplier_rows.length === 0 ? (
                <EmptyState icon={<ShoppingBag className="h-6 w-6" />} title="Tidak ada hutang suplier" />
              ) : (
                <TableContainer caption="Tabel hutang suplier" maxHeightClass="max-h-96">
                  <thead>
                    <tr>
                      <th>Suplier</th>
                      <th>No. Faktur</th>
                      <th>Jatuh Tempo</th>
                      <th className="text-right">Sisa Hutang</th>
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
                              <span className="text-[11px] text-[var(--ink-subtle)]">{formatDateIndo(row.due_date)}</span>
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

      {/* Sale Detail Dialog */}
      <Dialog
        open={Boolean(saleDetail)}
        onClose={() => setSaleDetail(null)}
        title={saleDetail ? `Nota ${saleDetail.sale.invoice_no}` : 'Detail Nota'}
        description={saleDetail ? `${formatDateTimeIndo(saleDetail.sale.created_at)} • Kasir: ${saleDetail.sale.user_name}` : undefined}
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
                <Button variant="outline" size="sm" onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, '58mm')}>
                  Struk 58mm
                </Button>
                <Button variant="outline" size="sm" onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, '80mm')}>
                  Struk 80mm
                </Button>
                <Button variant="primary" size="sm" onClick={() => void handlePrintSaleReceipt(saleDetail.sale.id, 'a4')}>
                  Invoice A4
                </Button>
              </div>
            </div>
          )
        }
      >
        {saleDetail && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>Pelanggan: <strong>{saleDetail.sale.customer_name || 'Umum'}</strong></span>
              {saleStatusBadge(saleDetail.sale.status, saleDetail.sale.debt_amount)}
            </div>
            <TableContainer caption="Item dalam nota">
              <thead>
                <tr>
                  <th>Produk</th>
                  <th className="text-right">Qty</th>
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
                    <td className="text-right tabular-nums">{it.discount_amount > 0 ? formatRupiah(it.discount_amount) : '-'}</td>
                    <td className="text-right font-semibold tabular-nums">{formatRupiah(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-2">
                <p className="font-bold text-[var(--ink)]">Pembayaran</p>
                {saleDetail.payments.map((p) => (
                  <div key={p.id} className="space-y-0.5 border-b border-[var(--border)]/60 pb-1.5 last:border-b-0 last:pb-0">
                    <div className="flex justify-between">
                      <span className="font-semibold text-[var(--ink)]">{paymentMethodLabel(p.method)}</span>
                      <span className="tabular-nums font-bold text-[var(--ink)]">{formatRupiah(p.amount)}</span>
                    </div>
                    {p.bank_account_label && (
                      <div className="flex justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span>Rekening Tujuan Toko</span>
                        <span className="font-semibold text-[var(--ink)] text-right">{p.bank_account_label}</span>
                      </div>
                    )}
                    {p.reference && (
                      <div className="flex justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                        <span>No. Referensi Pelanggan</span>
                        <span className="font-mono text-[var(--ink)] text-right break-all">{p.reference}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="rounded-xl bg-[var(--surface-muted)] p-3 text-xs space-y-1">
                <div className="flex justify-between"><span>Subtotal</span><span className="tabular-nums">{formatRupiah(saleDetail.sale.subtotal)}</span></div>
                <div className="flex justify-between"><span>Diskon</span><span className="tabular-nums">− {formatRupiah(saleDetail.sale.item_discount_total + saleDetail.sale.cart_discount_amount)}</span></div>
                {saleDetail.sale.tax_amount > 0 && (
                  <div className="flex justify-between"><span>PPN ({saleDetail.sale.tax_percent}%)</span><span className="tabular-nums">{formatRupiah(saleDetail.sale.tax_amount)}</span></div>
                )}
                <div className="flex justify-between border-t border-[var(--border)] pt-1.5 text-sm font-extrabold text-[var(--ink)]">
                  <span>Total Akhir</span>
                  <span className="tabular-nums">{formatRupiah(saleDetail.sale.grand_total)}</span>
                </div>
                <div className="flex justify-between"><span>Kembalian</span><span className="tabular-nums">{formatRupiah(saleDetail.sale.change_amount)}</span></div>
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
        description={`Nota ${voidTarget?.sale.invoice_no ?? ''}: stok barang dan kas akan dikembalikan otomatis.`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidTarget(null)} disabled={voiding}>
              Batal
            </Button>
            <Button variant="danger" loading={voiding} onClick={() => void handleVoidSaleSubmit()}>
              Konfirmasi Batal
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
        description={`Nota ${returnTarget?.sale.invoice_no ?? ''}: pilih barang dan jumlah yang diretur.`}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReturnTarget(null)} disabled={returning}>
              Batal
            </Button>
            <Button variant="primary" loading={returning} onClick={() => void handleReturnSaleSubmit()}>
              Proses Retur
            </Button>
          </>
        }
      >
        {returnTarget && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className={isOwnerOrManager ? 'md:col-span-12 space-y-3' : 'md:col-span-7 space-y-3'}>
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {returnTarget.items.map((item) => {
                  const maxRet = Math.max(0, Number((item.qty - item.returned_qty).toFixed(3)));
                  return (
                    <div key={item.id} className="rounded-xl border border-[var(--border)] p-2.5 space-y-2 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">{item.product_name}</span>
                        <span className="text-[var(--ink-muted)] tabular-nums">
                          Bisa retur: {formatNumber(maxRet)} {item.unit_name}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[var(--ink-muted)]">Qty retur:</span>
                          <input
                            type="number"
                            min="0"
                            max={maxRet}
                            step="any"
                            disabled={maxRet <= 0}
                            value={returnQtys[item.id] ?? 0}
                            onChange={(e) => {
                              const v = Math.min(maxRet, Math.max(0, parseFloat(e.target.value) || 0));
                              setReturnQtys((prev) => ({ ...prev, [item.id]: v }));
                            }}
                            className="h-8 w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-center font-bold tabular-nums"
                          />
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-[var(--ink-muted)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={returnRestock[item.id] ?? true}
                            onChange={(e) =>
                              setReturnRestock((prev) => ({ ...prev, [item.id]: e.target.checked }))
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
                  onChange={(e) => setReturnMethod(e.target.value as 'CASH' | 'TRANSFER' | 'DEBT_REDUCE')}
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
              <div className="md:col-span-5 flex flex-col justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3">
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
        title={purchaseDetail ? `Faktur ${purchaseDetail.purchase.purchase_no}` : 'Detail Pembelian'}
        description={purchaseDetail ? `${purchaseDetail.purchase.supplier_name} • ${formatDateTimeIndo(purchaseDetail.purchase.created_at)}` : undefined}
        size="lg"
      >
        {purchaseDetail && (
          <div className="space-y-4">
            <TableContainer caption="Item pembelian">
              <thead>
                <tr>
                  <th>Produk</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Harga Beli</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {purchaseDetail.items.map((it) => (
                  <tr key={it.id}>
                    <td className="font-medium">{it.product_name}</td>
                    <td className="text-right tabular-nums">{formatNumber(it.qty)} {it.unit_name}</td>
                    <td className="text-right tabular-nums">{formatRupiah(it.unit_cost)}</td>
                    <td className="text-right font-semibold tabular-nums">{formatRupiah(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
            <div className="flex justify-end">
              <div className="w-full max-w-xs rounded-xl bg-[var(--surface-muted)] p-3 text-sm space-y-1">
                <div className="flex justify-between"><span>Total Akhir</span><strong className="tabular-nums">{formatRupiah(purchaseDetail.purchase.grand_total)}</strong></div>
                <div className="flex justify-between text-xs"><span>Dibayar</span><span className="tabular-nums">{formatRupiah(purchaseDetail.purchase.paid_amount)}</span></div>
                <div className="flex justify-between text-xs text-[var(--warning)]"><span>Hutang</span><span className="tabular-nums">{formatRupiah(purchaseDetail.purchase.debt_amount)}</span></div>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
