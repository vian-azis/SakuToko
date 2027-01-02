import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Eye,
  MessageCircle,
  Plus,
  ScanLine,
  ScrollText,
  Search,
  ShoppingBasket,
  Smartphone,
  Trash2,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { ApiError, api, downloadBlob, useRealtimeEvents } from '../lib/api';
import {
  buildWaShareUrl,
  formatDateIndo,
  formatDateTimeIndo,
  formatNumber,
  formatRupiah,
  parseCurrencyInput,
  playBeep,
  toIsoDateInput,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import { cn } from '../lib/cn';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  MetricStrip,
  Pagination,
  RupiahInput,
  Select,
  Skeleton,
  Spinner,
  TableContainer,
  Tabs,
} from '../components/ui';
import type { MetricStripItem } from '../components/ui';
import type {
  HppMethod,
  NavRoute,
  Product,
  ProductDetail,
  PurchaseItemInput,
  RealtimeEvent,
  StockOpname,
  SupplierReorderGroup,
} from '../types';

type InvTab = 'purchases' | 'ledger' | 'opname' | 'reorder';

function readInventoryHashTab(canManage: boolean): InvTab {
  if (typeof window !== 'undefined') {
    const qIdx = window.location.hash.indexOf('?');
    if (qIdx !== -1) {
      const t = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('tab');
      if (t === 'ledger' || t === 'opname') return t;
      if (canManage && (t === 'purchases' || t === 'reorder')) return t;
    }
  }
  return canManage ? 'purchases' : 'ledger';
}

function movementBadge(
  type: string,
): {
  label: string;
  tone: 'success' | 'danger' | 'warning' | 'info' | 'brand' | 'neutral';
} {
  switch (type.toUpperCase()) {
    case 'OPENING':
      return { label: 'Stok Awal', tone: 'info' };
    case 'SALE':
      return { label: 'Penjualan', tone: 'danger' };
    case 'SALE_BUNDLE':
      return { label: 'Paket Terjual', tone: 'danger' };
    case 'SALE_VOID':
      return { label: 'Batal Jual', tone: 'success' };
    case 'SALE_RETURN':
      return { label: 'Retur Jual', tone: 'brand' };
    case 'PURCHASE':
      return { label: 'Kulakan', tone: 'success' };
    case 'PURCHASE_VOID':
      return { label: 'Batal Beli', tone: 'warning' };
    case 'OPNAME':
      return { label: 'Cek Stok Fisik', tone: 'info' };
    case 'ADJUSTMENT_IN':
      return { label: 'Penyesuaian (+)', tone: 'success' };
    case 'ADJUSTMENT_OUT':
      return { label: 'Penyesuaian (-)', tone: 'warning' };
    case 'IMPORT':
      return { label: 'Import Excel', tone: 'brand' };
    default:
      return { label: type, tone: 'neutral' };
  }
}

interface PurchaseDraftRow {
  rowId: string;
  product_id: string;
  product_name: string;
  base_unit: string;
  unit_name: string;
  conversion_factor: number;
  unit_options: { unit_name: string; factor: number }[];
  qty: number;
  unit_cost: number;
  expired_date: string;
}

interface ProductSearchPickerProps {
  label?: string;
  placeholder?: string;
  selectedProduct?: { id: string; label: string } | null;
  onSelect: (product: Product | null) => void;
  allowClear?: boolean;
  clearOnSelect?: boolean;
  wrapperClassName?: string;
}

function ProductSearchPicker({
  label,
  placeholder = 'Ketik nama barang, kode barang, atau barcode...',
  selectedProduct,
  onSelect,
  allowClear = false,
  clearOnSelect = false,
  wrapperClassName,
}: ProductSearchPickerProps) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const searchQuery = useQuery({
    queryKey: ['inventory-product-search', debounced],
    queryFn: () =>
      api.products.list({
        search: debounced || undefined,
        include_inactive: false,
        page: 1,
        page_size: 20,
      }),
    enabled: open,
    placeholderData: keepPreviousData,
  });

  const items = searchQuery.data?.items ?? [];

  return (
    <div ref={boxRef} className={cn('relative', wrapperClassName)}>
      <Input
        label={label}
        value={open ? query : (selectedProduct?.label ?? query)}
        onFocus={() => {
          setOpen(true);
          if (selectedProduct && !query) setQuery('');
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder={placeholder}
        leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
        rightAddon={
          allowClear && selectedProduct ? (
            <button
              type="button"
              aria-label="Hapus pilihan barang"
              onClick={() => {
                setQuery('');
                onSelect(null);
              }}
              className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : undefined
        }
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-60 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-md)] py-1">
          {searchQuery.isLoading && items.length === 0 ? (
            <div className="px-3 py-3 text-center text-xs text-[var(--ink-muted)]">
              Mencari barang...
            </div>
          ) : items.length === 0 ? (
            <div className="px-3 py-3 text-center text-xs text-[var(--ink-muted)]">
              Barang tidak ditemukan.
            </div>
          ) : (
            items.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onSelect(p);
                  setOpen(false);
                  if (clearOnSelect) setQuery('');
                }}
                className="flex w-full min-h-10 items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--surface-muted)] cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="font-bold text-[var(--ink)] truncate">{p.name}</p>
                  <p className="font-mono text-[10px] text-[var(--ink-subtle)]">{p.sku}</p>
                </div>
                <span className="shrink-0 tabular-nums font-semibold text-[var(--ink-muted)]">
                  {formatNumber(p.stock_qty)} {p.base_unit}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function InventoryPage({
  onNavigate,
}: {
  onNavigate?: (route: NavRoute, query?: string) => void;
}) {
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const addToast = useAppStore((s) => s.addToast);

  // RBAC: hide Harga Modal & financial diff columns from CASHIER
  const canSeeCost = user?.role !== 'CASHIER';
  const canManage = user?.role !== 'CASHIER';

  const [tab, setTab] = useState<InvTab>(() => readInventoryHashTab(canManage));

  useEffect(() => {
    const syncTab = () => {
      const qIdx = window.location.hash.indexOf('?');
      if (qIdx === -1) return;
      const t = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('tab');
      if (t === 'ledger' || t === 'opname') setTab(t);
      else if (canManage && (t === 'purchases' || t === 'reorder')) setTab(t);
    };
    window.addEventListener('hashchange', syncTab);
    return () => window.removeEventListener('hashchange', syncTab);
  }, [canManage]);

  // ===== PURCHASES STATE =====
  const [purSupplierId, setPurSupplierId] = useState('');
  const [purFrom, setPurFrom] = useState('');
  const [purTo, setPurTo] = useState('');
  const [purPage, setPurPage] = useState(1);
  const [purDetailId, setPurDetailId] = useState<string | null>(null);

  const [createPurOpen, setCreatePurOpen] = useState(false);
  const [purFormSupId, setPurFormSupId] = useState('');
  const [purInvoiceRef, setPurInvoiceRef] = useState('');
  const [purHppMethod, setPurHppMethod] = useState<HppMethod>(store?.hpp_method ?? 'AVERAGE');
  const [purPayMethod, setPurPayMethod] = useState<'CASH' | 'TRANSFER' | 'DEBT'>('CASH');
  const [purDiscount, setPurDiscount] = useState('0');
  const [purTax, setPurTax] = useState('0');
  const [purPaidInput, setPurPaidInput] = useState('');
  const [purDueDate, setPurDueDate] = useState('');
  const [purNotes, setPurNotes] = useState('');
  const [purRows, setPurRows] = useState<PurchaseDraftRow[]>([]);
  const [purSaving, setPurSaving] = useState(false);
  const [poExporting, setPoExporting] = useState(false);

  // ===== LEDGER STATE =====
  const [ledProductId, setLedProductId] = useState('');
  const [ledProductLabel, setLedProductLabel] = useState('');
  const [ledType, setLedType] = useState('');
  const [ledFrom, setLedFrom] = useState('');
  const [ledTo, setLedTo] = useState('');
  const [ledPage, setLedPage] = useState(1);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjProductId, setAdjProductId] = useState('');
  const [adjProductLabel, setAdjProductLabel] = useState('');
  const [adjDirection, setAdjDirection] = useState<'IN' | 'OUT'>('IN');
  const [adjQty, setAdjQty] = useState('1');
  const [adjCost, setAdjCost] = useState('');
  const [adjNotes, setAdjNotes] = useState('');
  const [adjSaving, setAdjSaving] = useState(false);

  // ===== OPNAME STATE =====
  const [newOpnameOpen, setNewOpnameOpen] = useState(false);
  const [opTitle, setOpTitle] = useState('');
  const [opNotes, setOpNotes] = useState('');
  const [activeOpnameId, setActiveOpnameId] = useState<string | null>(null);
  const [opScanInput, setOpScanInput] = useState('');
  const [opPickProductId, setOpPickProductId] = useState('');
  const [opPickProductLabel, setOpPickProductLabel] = useState('');
  const [opCountVal, setOpCountVal] = useState('');
  const [opCountNote, setOpCountNote] = useState('');
  const [opEdits, setOpEdits] = useState<Record<string, string>>({});
  const [opSavingRowId, setOpSavingRowId] = useState<string | null>(null);
  const [opSaving, setOpSaving] = useState(false);
  const [finalizeConfirmOpen, setFinalizeConfirmOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const opCountInputRef = useRef<HTMLInputElement | null>(null);

  // Shared lookup lists
  const suppliersQuery = useQuery({
    queryKey: ['suppliers', '', false],
    queryFn: () => api.suppliers.list('', false),
    staleTime: 60_000,
  });

  // Tab queries
  const purchasesQuery = useQuery({
    queryKey: ['purchases', purSupplierId, purFrom, purTo, purPage],
    queryFn: () =>
      api.purchases.list({
        supplier_id: purSupplierId || undefined,
        date_from: purFrom || undefined,
        date_to: purTo || undefined,
        page: purPage,
        page_size: 15,
      }),
    enabled: tab === 'purchases' && canManage,
    placeholderData: keepPreviousData,
  });

  const reorderQuery = useQuery({
    queryKey: ['reorder-suggestions'],
    queryFn: () => api.reports.reorderSuggestions(),
    enabled: canManage,
    staleTime: 30_000,
  });

  const reorderTotalItems = useMemo(
    () => (reorderQuery.data ?? []).reduce((s, g) => s + g.total_items, 0),
    [reorderQuery.data],
  );

  const reorderTotalCost = useMemo(
    () => (reorderQuery.data ?? []).reduce((s, g) => s + g.total_estimated_cost, 0),
    [reorderQuery.data],
  );

  const handleExportReorderPo = async () => {
    setPoExporting(true);
    try {
      const blob = await api.excel.exportReorderPo();
      downloadBlob(blob, `draft_po_sakutoko_${toIsoDateInput()}.xlsx`);
      addToast({
        title: 'Draft PO Excel diunduh',
        description: 'Siap dikirim ke suplier.',
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh Draft PO',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setPoExporting(false);
    }
  };

  const handleLoadSuggestionToPurchase = (group: SupplierReorderGroup) => {
    setPurFormSupId(group.supplier_id ?? '');
    setPurInvoiceRef('');
    setPurHppMethod(store?.hpp_method ?? 'AVERAGE');
    setPurPayMethod('CASH');
    setPurDiscount('0');
    setPurTax('0');
    setPurPaidInput('');
    setPurDueDate('');
    setPurRows(
      group.items.map((it, idx) => ({
        rowId: `po-${it.product_id}-${idx}-${Date.now()}`,
        product_id: it.product_id,
        product_name: it.name,
        base_unit: it.base_unit,
        unit_name: it.base_unit,
        conversion_factor: 1,
        unit_options: [{ unit_name: it.base_unit, factor: 1 }],
        qty: it.suggested_qty,
        unit_cost: it.last_buy_price,
        expired_date: '',
      })),
    );
    setPurNotes(`Draft kulakan (${group.items.length} barang menipis)`);
    setTab('purchases');
    setCreatePurOpen(true);
    addToast({
      title: 'Dimuat ke form kulakan',
      description: `${group.items.length} barang untuk ${group.supplier_name}.`,
      tone: 'info',
    });
  };

  const buildSupplierPoWaText = (group: SupplierReorderGroup): string => {
    const lines = [
      `Halo ${group.supplier_name},`,
      `Kami dari *${store?.name || 'SakuToko'}* ingin memesan barang berikut:`,
      '',
      ...group.items.map(
        (it, i) =>
          `${i + 1}. ${it.name} (${it.sku}): *${formatNumber(it.suggested_qty)} ${it.base_unit}*`,
      ),
      '',
      `Perkiraan total: ${formatRupiah(group.total_estimated_cost)}`,
      'Mohon konfirmasi ketersediaan & jadwal pengiriman. Terima kasih!',
    ];
    return lines.join('\n');
  };

  const purchaseDetailQuery = useQuery({
    queryKey: ['purchase-detail', purDetailId],
    queryFn: () => api.purchases.get(purDetailId!),
    enabled: Boolean(purDetailId),
  });

  const movementsQuery = useQuery({
    queryKey: ['stock-movements', ledProductId, ledType, ledFrom, ledTo, ledPage],
    queryFn: () =>
      api.inventory.movements({
        product_id: ledProductId || undefined,
        movement_type: ledType || undefined,
        date_from: ledFrom || undefined,
        date_to: ledTo || undefined,
        page: ledPage,
        page_size: 25,
      }),
    enabled: tab === 'ledger',
    placeholderData: keepPreviousData,
  });

  const opnamesQuery = useQuery({
    queryKey: ['opnames'],
    queryFn: () => api.inventory.listOpnames(),
    enabled: tab === 'opname',
  });

  // Auto-select most recent DRAFT (or first) opname session to prevent blank right pane
  useEffect(() => {
    if (tab !== 'opname' || activeOpnameId) return;
    const list = opnamesQuery.data ?? [];
    if (list.length === 0) return;
    const draft = list.find((op) => op.status === 'DRAFT');
    setActiveOpnameId((draft ?? list[0]).id);
  }, [tab, activeOpnameId, opnamesQuery.data]);

  const activeOpnameQuery = useQuery({
    queryKey: ['opname-detail', activeOpnameId],
    queryFn: () => api.inventory.getOpname(activeOpnameId!),
    enabled: Boolean(activeOpnameId && tab === 'opname'),
  });

  // Sync inline opname edits when detail loads
  useEffect(() => {
    const items = activeOpnameQuery.data?.items;
    if (!items) return;
    const map: Record<string, string> = {};
    for (const it of items) map[it.product_id] = String(it.counted_qty);
    setOpEdits(map);
  }, [activeOpnameQuery.data?.items]);

  // Realtime WiFi Phone listener during Cek Stok Fisik
  const handleOpnameRealtime = useCallback(
    (ev: RealtimeEvent) => {
      if (tab !== 'opname' || !activeOpnameId) return;
      if (ev.event === 'opname_submitted') {
        playBeep('scan');
        void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
        void queryClient.invalidateQueries({ queryKey: ['opnames'] });
        addToast({
          title: 'Hitungan cek stok masuk dari HP',
          description: ev.device_name ? `Dari ${ev.device_name}` : 'Data fisik diperbarui.',
          tone: 'success',
          durationMs: 2500,
        });
      } else if (ev.event === 'barcode_scanned' && ev.mode === 'opname' && ev.barcode) {
        playBeep('scan');
        const evProduct = ev.product as ProductDetail | undefined;
        if (evProduct?.id) {
          setOpPickProductId(evProduct.id);
          setOpPickProductLabel(
            `${evProduct.name} (Sistem: ${formatNumber(evProduct.stock_qty)} ${evProduct.base_unit})`,
          );
          setOpCountVal(String(evProduct.stock_qty));
          opCountInputRef.current?.focus();
          addToast({
            title: `Scan dari HP ${ev.device_name || ''}`,
            description: evProduct.name,
            tone: 'info',
            durationMs: 2400,
          });
        } else {
          api.products
            .lookupBarcode(ev.barcode)
            .then((res) => {
              setOpPickProductId(res.product.id);
              setOpPickProductLabel(
                `${res.product.name} (Sistem: ${formatNumber(res.product.stock_qty)} ${res.product.base_unit})`,
              );
              setOpCountVal(String(res.product.stock_qty));
              opCountInputRef.current?.focus();
            })
            .catch(() => undefined);
        }
      }
    },
    [tab, activeOpnameId, queryClient, addToast],
  );
  useRealtimeEvents(handleOpnameRealtime, { enabled: tab === 'opname' && Boolean(activeOpnameId) });

  // Purchase total calculation
  const purTotals = useMemo(() => {
    const subtotal = purRows.reduce((s, r) => s + Math.round(r.qty * r.unit_cost), 0);
    const disc = Math.max(0, parseCurrencyInput(purDiscount));
    const tax = Math.max(0, parseCurrencyInput(purTax));
    const grand = Math.max(0, subtotal - disc + tax);
    const paid = purPayMethod === 'DEBT' ? Math.min(grand, parseCurrencyInput(purPaidInput)) : grand;
    const debt = Math.max(0, grand - paid);
    return { subtotal, disc, tax, grand, paid, debt };
  }, [purRows, purDiscount, purTax, purPayMethod, purPaidInput]);

  // Purchases period summary for MetricStrip (uses backend period totals with page fallback)
  const purchasePageMetrics: MetricStripItem[] = useMemo(() => {
    const res = purchasesQuery.data;
    const rows = res?.items ?? [];
    const pageVal = rows.reduce((s, r) => s + r.grand_total, 0);
    const pageDebt = rows.reduce((s, r) => s + r.debt_amount, 0);
    const backendAmount = res?.total_amount ?? res?.summary?.total_amount;
    const backendPaid = res?.total_paid ?? res?.summary?.total_paid;
    const backendDebt = res?.total_debt ?? res?.summary?.total_debt;
    const hasBackendTotals =
      typeof backendAmount === 'number' ||
      typeof backendPaid === 'number' ||
      typeof backendDebt === 'number';
    const totalVal = typeof backendAmount === 'number' ? backendAmount : pageVal;
    const totalDebt = typeof backendDebt === 'number' ? backendDebt : pageDebt;
    const totalPaid =
      typeof backendPaid === 'number' ? backendPaid : Math.max(0, totalVal - totalDebt);
    return [
      {
        label: 'Faktur Kulakan',
        value: formatNumber(res?.total ?? 0, 0),
        sub: `${rows.length} tampil di halaman ini`,
      },
      {
        label: 'Total Kulakan',
        value: formatRupiah(totalVal),
        sub: hasBackendTotals ? 'Total periode terpilih' : 'Pada halaman ini',
        tone: 'brand',
      },
      {
        label: 'Sisa Utang Suplier',
        value: formatRupiah(totalDebt),
        sub:
          totalDebt > 0
            ? `Terbayar ${formatRupiah(totalPaid)}`
            : 'Lunas semua',
        tone: totalDebt > 0 ? 'warning' : 'success',
      },
    ];
  }, [purchasesQuery.data]);

  // Purchase row builder
  const handleAddPurchaseProduct = async (productId: string) => {
    if (!productId) return;
    try {
      const d = await api.products.get(productId);
      setPurRows((prev) => [
        ...prev,
        {
          rowId: `${d.id}-${Date.now()}`,
          product_id: d.id,
          product_name: d.name,
          base_unit: d.base_unit,
          unit_name: d.base_unit,
          conversion_factor: 1,
          unit_options: [
            { unit_name: d.base_unit, factor: 1 },
            ...d.units.map((u) => ({ unit_name: u.unit_name, factor: u.conversion_factor })),
          ],
          qty: 1,
          unit_cost: d.buy_price_last || d.buy_price_avg || 0,
          expired_date: '',
        },
      ]);
    } catch {
      addToast({ title: 'Gagal memuat detail barang', tone: 'error' });
    }
  };

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (purRows.length === 0) {
      addToast({ title: 'Tambahkan minimal 1 barang kulakan', tone: 'warning' });
      return;
    }
    if (purRows.some((r) => !Number.isFinite(r.qty) || r.qty <= 0)) {
      addToast({ title: 'Jumlah setiap barang harus lebih dari 0', tone: 'warning' });
      return;
    }
    if (purPayMethod === 'DEBT' && !purFormSupId) {
      addToast({ title: 'Pilih suplier untuk pembelian tempo / utang', tone: 'warning' });
      return;
    }
    const items: PurchaseItemInput[] = purRows.map((r) => ({
      product_id: r.product_id,
      unit_name: r.unit_name,
      qty: r.qty,
      unit_cost: Math.round(r.unit_cost),
      expired_date: r.expired_date || null,
    }));

    setPurSaving(true);
    try {
      const detail = await api.purchases.create({
        supplier_id: purFormSupId || null,
        invoice_ref: purInvoiceRef.trim() || undefined,
        hpp_method: purHppMethod,
        payment_method: purPayMethod,
        discount_amount: purTotals.disc,
        tax_amount: purTotals.tax,
        paid_amount: purTotals.paid,
        due_date: purPayMethod === 'DEBT' && purDueDate ? purDueDate : null,
        notes: purNotes.trim() || undefined,
        items,
      });
      playBeep('success');
      setCreatePurOpen(false);
      setPurRows([]);
      setPurInvoiceRef('');
      setPurDiscount('0');
      setPurTax('0');
      setPurPaidInput('');
      setPurNotes('');
      addToast({
        title: `Kulakan ${detail.purchase.purchase_no} tersimpan`,
        description: `Stok & Harga Modal (${purHppMethod === 'AVERAGE' ? 'Rata-rata' : 'Terakhir'}) telah diperbarui.`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['purchases'] });
      void queryClient.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan kulakan',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setPurSaving(false);
    }
  };

  // Manual stock adjust handler
  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjProductId) {
      addToast({ title: 'Pilih barang terlebih dahulu', tone: 'warning' });
      return;
    }
    const rawQty = parseFloat(adjQty) || 0;
    if (rawQty <= 0) {
      addToast({ title: 'Jumlah harus lebih dari 0', tone: 'warning' });
      return;
    }
    if (!adjNotes.trim()) {
      addToast({ title: 'Alasan / catatan wajib diisi', tone: 'warning' });
      return;
    }
    const delta = adjDirection === 'IN' ? rawQty : -rawQty;
    setAdjSaving(true);
    try {
      await api.inventory.adjust({
        product_id: adjProductId,
        qty_delta: delta,
        notes: adjNotes.trim(),
        unit_cost: canSeeCost && adjCost ? parseCurrencyInput(adjCost) : undefined,
      });
      setAdjustOpen(false);
      setAdjNotes('');
      setAdjCost('');
      playBeep('success');
      addToast({ title: 'Stok berhasil disesuaikan', tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
      void queryClient.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyesuaikan stok',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setAdjSaving(false);
    }
  };

  // Opname handlers
  const handleCreateOpname = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opTitle.trim()) return;
    setOpSaving(true);
    try {
      const detail = await api.inventory.createOpname({
        title: opTitle.trim(),
        notes: opNotes.trim() || undefined,
      });
      setActiveOpnameId(detail.opname.id);
      setNewOpnameOpen(false);
      setOpTitle('');
      setOpNotes('');
      addToast({
        title: 'Sesi cek stok fisik dibuka',
        description: detail.opname.opname_no,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal membuat sesi cek stok',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setOpSaving(false);
    }
  };

  const handleOpnameScan = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = opScanInput.trim();
    if (!code) return;
    try {
      const res = await api.products.lookupBarcode(code);
      playBeep('scan');
      setOpPickProductId(res.product.id);
      setOpPickProductLabel(
        `${res.product.name} (Sistem: ${formatNumber(res.product.stock_qty)} ${res.product.base_unit})`,
      );
      setOpCountVal(String(res.product.stock_qty));
      setOpScanInput('');
      opCountInputRef.current?.focus();
      opCountInputRef.current?.select();
      addToast({
        title: res.product.name,
        description: `Stok sistem: ${formatNumber(res.product.stock_qty)} ${res.product.base_unit}. Masukkan hasil hitung fisik.`,
        tone: 'info',
        durationMs: 2400,
      });
    } catch (err) {
      playBeep('error');
      addToast({
        title: 'Barcode tidak ditemukan',
        description: err instanceof ApiError ? err.message : code,
        tone: 'warning',
      });
    }
  };

  const handleSaveOpnameCount = async (
    productId: string,
    countedQty: number,
    notes?: string,
    inlineRow = false,
  ) => {
    if (!activeOpnameId || !productId) return;
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      addToast({ title: 'Jumlah fisik tidak boleh negatif', tone: 'warning' });
      return;
    }
    if (inlineRow) setOpSavingRowId(productId);
    else setOpSaving(true);
    try {
      await api.inventory.upsertOpnameCount(activeOpnameId, {
        product_id: productId,
        counted_qty: countedQty,
        notes: notes?.trim() || undefined,
      });
      playBeep('click');
      if (!inlineRow) {
        setOpCountNote('');
        setOpCountVal('');
        setOpPickProductId('');
        setOpPickProductLabel('');
      }
      void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan hitungan',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      if (inlineRow) setOpSavingRowId(null);
      else setOpSaving(false);
    }
  };

  const handleFinalizeOpname = async () => {
    if (!activeOpnameId) return;
    setOpSaving(true);
    try {
      await api.inventory.finalizeOpname(activeOpnameId);
      setFinalizeConfirmOpen(false);
      playBeep('success');
      addToast({
        title: 'Cek Stok Fisik selesai',
        description: 'Seluruh selisih telah diterapkan ke stok & kartu stok.',
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
      void queryClient.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyelesaikan cek stok',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setOpSaving(false);
    }
  };

  const handleCancelOpname = async () => {
    if (!activeOpnameId) return;
    setOpSaving(true);
    try {
      await api.inventory.cancelOpname(activeOpnameId);
      setCancelConfirmOpen(false);
      addToast({ title: 'Sesi cek stok dibatalkan', tone: 'info' });
      void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal membatalkan sesi cek stok',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setOpSaving(false);
    }
  };

  const activeOpname = activeOpnameQuery.data;
  const opnameList = opnamesQuery.data ?? [];

  const reorderMetrics: MetricStripItem[] = useMemo(
    () => [
      {
        label: 'Barang Menipis',
        value: formatNumber(reorderTotalItems, 0),
        sub: 'Di bawah stok minimum',
        tone: reorderTotalItems > 0 ? 'warning' : 'success',
      },
      {
        label: 'Suplier Terkait',
        value: formatNumber((reorderQuery.data ?? []).length, 0),
        sub: 'Kelompok pesanan kulakan',
      },
      {
        label: 'Perkiraan Biaya Kulakan',
        value: formatRupiah(reorderTotalCost),
        sub: 'Berdasarkan harga beli terakhir',
        tone: 'brand',
      },
    ],
    [reorderTotalItems, reorderQuery.data, reorderTotalCost],
  );

  return (
    <div className="space-y-4">
      {/* Compact Tabs & Contextual Action Bar (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<InvTab>
          ariaLabel="Modul stok dan kulakan"
          value={tab}
          onChange={setTab}
          tabs={[
            ...(canManage
              ? [
                  {
                    id: 'purchases' as const,
                    label: 'Kulakan / Pembelian',
                    icon: <Truck className="h-4 w-4" />,
                  },
                ]
              : []),
            { id: 'ledger', label: 'Kartu Stok', icon: <ScrollText className="h-4 w-4" /> },
            {
              id: 'opname',
              label: 'Cek Stok Fisik (Opname)',
              icon: <ClipboardCheck className="h-4 w-4" />,
            },
            ...(canManage
              ? [
                  {
                    id: 'reorder' as const,
                    label: 'Saran Belanja',
                    icon: <ShoppingBasket className="h-4 w-4" />,
                    badge: reorderTotalItems || undefined,
                  },
                ]
              : []),
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          {tab === 'purchases' && canManage && (
            <Button
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setPurHppMethod(store?.hpp_method ?? 'AVERAGE');
                setCreatePurOpen(true);
              }}
            >
              Catat Kulakan
            </Button>
          )}
          {tab === 'ledger' && canManage && (
            <Button
              variant="outline"
              leftIcon={<Boxes className="h-4 w-4" />}
              onClick={() => setAdjustOpen(true)}
            >
              Sesuaikan Stok
            </Button>
          )}
          {tab === 'opname' && onNavigate && (
            <Button
              variant="outline"
              leftIcon={<Smartphone className="h-4 w-4" />}
              onClick={() => onNavigate('wifi')}
            >
              Sambung HP
            </Button>
          )}
          {tab === 'reorder' && canManage && (
            <Button
              variant="outline"
              loading={poExporting}
              disabled={(reorderQuery.data ?? []).length === 0}
              leftIcon={<Download className="h-4 w-4" />}
              onClick={() => void handleExportReorderPo()}
            >
              Unduh Draft PO (.xlsx)
            </Button>
          )}
        </div>
      </div>

      {/* ===== TAB 1: KULAKAN / PEMBELIAN ===== */}
      {tab === 'purchases' && canManage && (
        <div className="space-y-4">
          <MetricStrip items={purchasePageMetrics} />

          <Card padding="sm" className="flex flex-wrap items-end gap-2.5">
            <Select
              label="Filter Suplier"
              value={purSupplierId}
              onChange={(e) => {
                setPurSupplierId(e.target.value);
                setPurPage(1);
              }}
              wrapperClassName="w-52"
            >
              <option value="">Semua Suplier</option>
              {(suppliersQuery.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Input
              label="Dari Tanggal"
              type="date"
              value={purFrom}
              onChange={(e) => {
                setPurFrom(e.target.value);
                setPurPage(1);
              }}
              wrapperClassName="w-40"
            />
            <Input
              label="Sampai Tanggal"
              type="date"
              value={purTo}
              onChange={(e) => {
                setPurTo(e.target.value);
                setPurPage(1);
              }}
              wrapperClassName="w-40"
            />
          </Card>

          <Card padding="none" className="overflow-hidden">
            {purchasesQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<Truck className="h-6 w-6" />}
                  title="Gagal memuat riwayat kulakan"
                  description={
                    purchasesQuery.error instanceof Error
                      ? purchasesQuery.error.message
                      : 'Periksa koneksi ke server lokal.'
                  }
                  action={
                    <Button variant="secondary" onClick={() => void purchasesQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : purchasesQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-11" />
                ))}
              </div>
            ) : (purchasesQuery.data?.items ?? []).length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Truck className="h-6 w-6" />}
                  title="Belum ada riwayat kulakan"
                  description="Catat faktur pembelian dari suplier agar stok bertambah dan Harga Modal terhitung otomatis."
                  action={
                    <Button
                      leftIcon={<Plus className="h-4 w-4" />}
                      onClick={() => {
                        setPurHppMethod(store?.hpp_method ?? 'AVERAGE');
                        setCreatePurOpen(true);
                      }}
                    >
                      Catat Kulakan Pertama
                    </Button>
                  }
                />
              </div>
            ) : (
              <>
                <TableContainer ariaLabel="Tabel riwayat kulakan" className="border-0 rounded-none">
                  <thead>
                    <tr>
                      <th>No. Kulakan / Ref</th>
                      <th>Suplier</th>
                      <th>Modal / Bayar</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Sisa Utang</th>
                      <th>Tanggal</th>
                      <th className="text-right">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(purchasesQuery.data?.items ?? []).map((p) => (
                      <tr key={p.id}>
                        <td>
                          <p className="font-mono text-xs font-bold">{p.purchase_no}</p>
                          {p.invoice_ref && (
                            <p className="text-[11px] text-[var(--ink-subtle)]">
                              Ref: {p.invoice_ref}
                            </p>
                          )}
                        </td>
                        <td className="text-xs font-semibold">
                          {p.supplier_name || 'Tanpa Suplier'}
                        </td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <Badge tone="neutral">
                              {p.hpp_method === 'AVERAGE' ? 'Rata-rata' : 'Terakhir'}
                            </Badge>
                            <Badge tone={p.payment_method === 'DEBT' ? 'warning' : 'success'}>
                              {p.payment_method === 'DEBT'
                                ? 'Tempo'
                                : p.payment_method === 'TRANSFER'
                                  ? 'Transfer'
                                  : 'Tunai'}
                            </Badge>
                          </div>
                        </td>
                        <td className="text-right text-xs font-bold tabular-nums">
                          {formatRupiah(p.grand_total)}
                        </td>
                        <td className="text-right text-xs tabular-nums">
                          {p.debt_amount > 0 ? (
                            <span className="font-bold text-[var(--warning)]">
                              {formatRupiah(p.debt_amount)}
                              {p.due_date && (
                                <span className="block text-[10px] font-normal">
                                  JT: {formatDateIndo(p.due_date)}
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="text-[var(--success)] font-semibold">Lunas</span>
                          )}
                        </td>
                        <td className="text-xs text-[var(--ink-muted)] whitespace-nowrap">
                          {formatDateTimeIndo(p.created_at)}
                        </td>
                        <td className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            leftIcon={<Eye className="h-3.5 w-3.5" />}
                            onClick={() => setPurDetailId(p.id)}
                          >
                            Lihat
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
                <div className="px-4 pb-3 border-t border-[var(--border)]">
                  <Pagination
                    page={purPage}
                    pageSize={15}
                    total={purchasesQuery.data?.total ?? 0}
                    onPageChange={setPurPage}
                  />
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      {/* ===== TAB 2: KARTU STOK ===== */}
      {tab === 'ledger' && (
        <div className="space-y-4">
          <Card padding="sm" className="flex flex-wrap items-end gap-2.5">
            <ProductSearchPicker
              label="Filter Barang"
              placeholder="Semua barang (ketik untuk cari...)"
              allowClear
              selectedProduct={ledProductId ? { id: ledProductId, label: ledProductLabel } : null}
              onSelect={(p) => {
                setLedProductId(p?.id ?? '');
                setLedProductLabel(p ? `${p.name} (${p.sku})` : '');
                setLedPage(1);
              }}
              wrapperClassName="w-64"
            />
            <Select
              label="Jenis Pergerakan"
              value={ledType}
              onChange={(e) => {
                setLedType(e.target.value);
                setLedPage(1);
              }}
              wrapperClassName="w-48"
            >
              <option value="">Semua Jenis</option>
              <option value="OPENING">Stok Awal</option>
              <option value="SALE">Penjualan</option>
              <option value="SALE_BUNDLE">Paket Terjual</option>
              <option value="SALE_VOID">Batal Jual</option>
              <option value="SALE_RETURN">Retur Jual</option>
              <option value="PURCHASE">Kulakan</option>
              <option value="OPNAME">Cek Stok Fisik</option>
              <option value="ADJUSTMENT_IN">Penyesuaian (+)</option>
              <option value="ADJUSTMENT_OUT">Penyesuaian (-)</option>
              <option value="IMPORT">Import Excel</option>
            </Select>
            <Input
              label="Dari"
              type="date"
              value={ledFrom}
              onChange={(e) => {
                setLedFrom(e.target.value);
                setLedPage(1);
              }}
              wrapperClassName="w-36"
            />
            <Input
              label="Sampai"
              type="date"
              value={ledTo}
              onChange={(e) => {
                setLedTo(e.target.value);
                setLedPage(1);
              }}
              wrapperClassName="w-36"
            />
          </Card>

          <Card padding="none" className="overflow-hidden">
            {movementsQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<ScrollText className="h-6 w-6" />}
                  title="Gagal memuat kartu stok"
                  description={
                    movementsQuery.error instanceof Error
                      ? movementsQuery.error.message
                      : 'Periksa koneksi ke server lokal.'
                  }
                  action={
                    <Button variant="secondary" onClick={() => void movementsQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : movementsQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-10" />
                ))}
              </div>
            ) : (movementsQuery.data?.items ?? []).length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<ScrollText className="h-6 w-6" />}
                  title="Belum ada mutasi stok"
                  description="Setiap transaksi penjualan, kulakan, retur, cek stok fisik, dan penyesuaian tercatat otomatis di sini."
                />
              </div>
            ) : (
              <>
                <TableContainer
                  ariaLabel="Kartu stok dan mutasi barang"
                  className="border-0 rounded-none"
                >
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Barang</th>
                      <th>Jenis</th>
                      <th className="text-right">Saldo (Sebelum / Ubah / Akhir)</th>
                      {canSeeCost && <th className="text-right">Harga Modal</th>}
                      <th>No. Referensi</th>
                      <th>Petugas / Catatan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(movementsQuery.data?.items ?? []).map((m) => {
                      const badge = movementBadge(m.movement_type);
                      return (
                        <tr key={m.id}>
                          <td className="text-xs text-[var(--ink-muted)] whitespace-nowrap">
                            {formatDateTimeIndo(m.created_at)}
                          </td>
                          <td>
                            <p className="text-xs font-bold text-[var(--ink)]">{m.product_name}</p>
                            <p className="font-mono text-[10px] text-[var(--ink-subtle)]">
                              {m.product_sku}
                            </p>
                          </td>
                          <td>
                            <Badge tone={badge.tone}>{badge.label}</Badge>
                          </td>
                          <td className="text-right text-xs font-mono tabular-nums whitespace-nowrap">
                            <span className="text-[var(--ink-muted)]">
                              {formatNumber(m.qty_before)}
                            </span>
                            <span className="mx-1 text-[var(--ink-subtle)]">→</span>
                            <span
                              className={cn(
                                'font-extrabold',
                                m.qty_delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]',
                              )}
                            >
                              {m.qty_delta >= 0
                                ? `+${formatNumber(m.qty_delta)}`
                                : formatNumber(m.qty_delta)}
                            </span>
                            <span className="mx-1 text-[var(--ink-subtle)]">→</span>
                            <strong className="text-[var(--ink)]">
                              {formatNumber(m.qty_after)} {m.base_unit}
                            </strong>
                          </td>
                          {canSeeCost && (
                            <td className="text-right text-xs tabular-nums text-[var(--ink-muted)]">
                              {formatRupiah(m.unit_cost)}
                            </td>
                          )}
                          <td className="font-mono text-xs text-[var(--brand)]">
                            {m.reference_no || '-'}
                          </td>
                          <td className="text-xs">
                            <span className="font-semibold text-[var(--ink)]">{m.user_name}</span>
                            {m.notes && (
                              <span className="block text-[11px] text-[var(--ink-muted)]">
                                {m.notes}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </TableContainer>
                <div className="px-4 pb-3 border-t border-[var(--border)]">
                  <Pagination
                    page={ledPage}
                    pageSize={25}
                    total={movementsQuery.data?.total ?? 0}
                    onPageChange={setLedPage}
                  />
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      {/* ===== TAB 3: CEK STOK FISIK (OPNAME) ===== */}
      {tab === 'opname' && (
        opnamesQuery.isLoading ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Skeleton className="lg:col-span-4 h-48 rounded-2xl" />
            <Skeleton className="lg:col-span-8 h-64 rounded-2xl" />
          </div>
        ) : opnameList.length === 0 ? (
          <Card className="py-10">
            <EmptyState
              icon={<ClipboardCheck className="h-7 w-7" />}
              title="Belum ada sesi Cek Stok Fisik"
              description="Mulai sesi untuk mencocokkan stok fisik di rak dengan catatan komputer, baik secara manual maupun scan langsung dari HP."
              action={
                <Button
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => {
                    setOpTitle(`Cek Stok ${toIsoDateInput()}`);
                    setOpNotes('');
                    setNewOpnameOpen(true);
                  }}
                >
                  Mulai Sesi Baru
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Sessions list */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-[var(--ink)]">Sesi Cek Stok</h2>
                <Button
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setOpTitle(`Cek Stok ${toIsoDateInput()}`);
                    setOpNotes('');
                    setNewOpnameOpen(true);
                  }}
                >
                  Sesi Baru
                </Button>
              </div>

              <div className="space-y-2">
                {opnameList.map((op: StockOpname) => {
                  const selected = activeOpnameId === op.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      onClick={() => setActiveOpnameId(op.id)}
                      className={cn(
                        'w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer',
                        selected
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)]/70 shadow-xs'
                          : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]/60',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-[var(--ink)] truncate">
                            {op.title}
                          </p>
                          <p className="font-mono text-[10px] text-[var(--ink-subtle)]">
                            {op.opname_no}
                          </p>
                        </div>
                        <Badge
                          tone={
                            op.status === 'FINALIZED'
                              ? 'success'
                              : op.status === 'CANCELLED'
                                ? 'neutral'
                                : 'warning'
                          }
                        >
                          {op.status === 'FINALIZED'
                            ? 'Selesai'
                            : op.status === 'CANCELLED'
                              ? 'Batal'
                              : 'Berjalan'}
                        </Badge>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-between text-[11px] text-[var(--ink-muted)] tabular-nums">
                        <span>{op.total_items} barang dihitung</span>
                        <span
                          className={cn(
                            'font-bold',
                            op.total_diff_qty === 0
                              ? 'text-[var(--success)]'
                              : op.total_diff_qty > 0
                                ? 'text-[var(--info)]'
                                : 'text-[var(--danger)]',
                          )}
                        >
                          Selisih: {op.total_diff_qty > 0 ? '+' : ''}
                          {formatNumber(op.total_diff_qty)}
                          {canSeeCost ? ` (${formatRupiah(op.total_diff_value)})` : ''}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: Active Opname Workspace */}
            <div className="lg:col-span-8 space-y-4">
              {activeOpnameQuery.isLoading ? (
                <Card className="py-14 flex justify-center">
                  <Spinner label="Memuat sesi cek stok..." />
                </Card>
              ) : activeOpname ? (
                <>
                  <MetricStrip
                    items={[
                      {
                        label: 'Barang Dihitung',
                        value: formatNumber(activeOpname.items.length, 0),
                        sub: activeOpname.opname.opname_no,
                      },
                      {
                        label: 'Selisih Jumlah',
                        value: `${activeOpname.opname.total_diff_qty > 0 ? '+' : ''}${formatNumber(activeOpname.opname.total_diff_qty)}`,
                        tone:
                          activeOpname.opname.total_diff_qty === 0
                            ? 'success'
                            : activeOpname.opname.total_diff_qty < 0
                              ? 'danger'
                              : 'brand',
                      },
                      ...(canSeeCost
                        ? [
                            {
                              label: 'Nilai Selisih',
                              value: formatRupiah(activeOpname.opname.total_diff_value),
                              tone: (
                                activeOpname.opname.total_diff_value === 0
                                  ? 'default'
                                  : activeOpname.opname.total_diff_value < 0
                                    ? 'danger'
                                    : 'brand'
                              ) as MetricStripItem['tone'],
                            },
                          ]
                        : []),
                    ]}
                  />

                  <Card padding="md" className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="text-base font-extrabold text-[var(--ink)] truncate">
                          {activeOpname.opname.title}
                        </h3>
                        <Badge
                          tone={
                            activeOpname.opname.status === 'FINALIZED'
                              ? 'success'
                              : activeOpname.opname.status === 'CANCELLED'
                                ? 'neutral'
                                : 'warning'
                          }
                        >
                          {activeOpname.opname.status === 'FINALIZED'
                            ? 'Selesai'
                            : activeOpname.opname.status === 'CANCELLED'
                              ? 'Dibatalkan'
                              : 'Berjalan'}
                        </Badge>
                      </div>

                      {activeOpname.opname.status === 'DRAFT' && (
                        <div className="flex flex-wrap items-center gap-2">
                          {wsConnected && (
                            <Badge tone="info" dot>
                              Live HP Aktif
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setCancelConfirmOpen(true)}
                            leftIcon={<XCircle className="h-4 w-4 text-[var(--danger)]" />}
                          >
                            Batalkan
                          </Button>
                          {canManage && (
                            <Button
                              size="sm"
                              variant="success"
                              onClick={() => setFinalizeConfirmOpen(true)}
                              disabled={activeOpname.items.length === 0}
                              leftIcon={<CheckCircle2 className="h-4 w-4" />}
                            >
                              Terapkan Selisih Stok
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Fast Input & Barcode Scan Bar (only DRAFT) */}
                    {activeOpname.opname.status === 'DRAFT' && (
                      <div className="rounded-xl bg-[var(--surface-muted)]/55 p-3 space-y-2.5">
                        <form onSubmit={handleOpnameScan} className="flex gap-2">
                          <Input
                            value={opScanInput}
                            onChange={(e) => setOpScanInput(e.target.value)}
                            placeholder="Scan barcode atau ketik kode barang lalu Enter..."
                            leftAddon={<ScanLine className="h-4 w-4" />}
                            wrapperClassName="flex-1"
                          />
                          <Button type="submit" variant="secondary">
                            Cari Barcode
                          </Button>
                        </form>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!opPickProductId || opCountVal === '' || opSaving) return;
                            void handleSaveOpnameCount(
                              opPickProductId,
                              parseFloat(opCountVal),
                              opCountNote,
                            );
                          }}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                        >
                          <div className="sm:col-span-5">
                            <ProductSearchPicker
                              label="Atau Cari Barang"
                              placeholder="Ketik nama atau kode barang..."
                              allowClear
                              selectedProduct={
                                opPickProductId
                                  ? { id: opPickProductId, label: opPickProductLabel }
                                  : null
                              }
                              onSelect={(p) => {
                                if (p) {
                                  setOpPickProductId(p.id);
                                  setOpPickProductLabel(
                                    `${p.name} (Sistem: ${formatNumber(p.stock_qty)} ${p.base_unit})`,
                                  );
                                  setOpCountVal(String(p.stock_qty));
                                  opCountInputRef.current?.focus();
                                } else {
                                  setOpPickProductId('');
                                  setOpPickProductLabel('');
                                }
                              }}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Input
                              ref={opCountInputRef}
                              label="Stok Fisik"
                              type="number"
                              step="any"
                              min="0"
                              value={opCountVal}
                              onChange={(e) => setOpCountVal(e.target.value)}
                              className="tabular-nums font-bold"
                            />
                          </div>
                          <div className="sm:col-span-3">
                            <Input
                              label="Catatan"
                              value={opCountNote}
                              onChange={(e) => setOpCountNote(e.target.value)}
                              placeholder="Misal: 2 pcs penyok"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Button
                              type="submit"
                              className="w-full"
                              disabled={!opPickProductId || opCountVal === '' || opSaving}
                            >
                              Simpan
                            </Button>
                          </div>
                        </form>
                      </div>
                    )}

                    {/* Counted Items Table (Auto-save on Enter or Blur) */}
                    {activeOpname.items.length === 0 ? (
                      <p className="py-8 text-center text-xs text-[var(--ink-muted)]">
                        Scan barcode atau cari barang di atas untuk mulai memasukkan stok fisik di rak.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {activeOpname.opname.status === 'DRAFT' && (
                          <p className="text-[11px] text-[var(--ink-subtle)]">
                            Tip: Ubah angka pada kolom <strong>Fisik</strong> lalu tekan{' '}
                            <strong>Enter</strong> atau klik keluar untuk simpan otomatis.
                          </p>
                        )}
                        <TableContainer
                          ariaLabel="Daftar hasil cek stok fisik"
                          maxHeightClass="max-h-[420px]"
                          className="border-0 rounded-none"
                        >
                          <thead>
                            <tr>
                              <th>Barang</th>
                              <th className="text-right">Sistem</th>
                              <th className="text-right">Fisik</th>
                              <th className="text-right">Selisih</th>
                              {canSeeCost && <th className="text-right">Selisih Rp</th>}
                              <th>Petugas</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeOpname.items.map((it) => {
                              const rawVal = opEdits[it.product_id] ?? String(it.counted_qty);
                              const triggerAutoSave = () => {
                                const parsed = parseFloat(rawVal);
                                if (!Number.isFinite(parsed) || parsed < 0) {
                                  setOpEdits((prev) => ({
                                    ...prev,
                                    [it.product_id]: String(it.counted_qty),
                                  }));
                                  return;
                                }
                                if (parsed !== it.counted_qty) {
                                  void handleSaveOpnameCount(
                                    it.product_id,
                                    parsed,
                                    it.notes,
                                    true,
                                  );
                                }
                              };
                              return (
                                <tr key={it.id}>
                                  <td>
                                    <p className="text-xs font-bold text-[var(--ink)]">
                                      {it.product_name}
                                    </p>
                                    <p className="font-mono text-[10px] text-[var(--ink-subtle)]">
                                      {it.product_sku}
                                    </p>
                                  </td>
                                  <td className="text-right text-xs tabular-nums text-[var(--ink-muted)]">
                                    {formatNumber(it.system_qty)} {it.base_unit}
                                  </td>
                                  <td className="text-right">
                                    {activeOpname.opname.status === 'DRAFT' ? (
                                      <div className="inline-flex items-center gap-1.5">
                                        <input
                                          type="number"
                                          step="any"
                                          min="0"
                                          aria-label={`Stok fisik ${it.product_name}`}
                                          value={rawVal}
                                          onChange={(e) =>
                                            setOpEdits((prev) => ({
                                              ...prev,
                                              [it.product_id]: e.target.value,
                                            }))
                                          }
                                          onBlur={triggerAutoSave}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              triggerAutoSave();
                                              (e.currentTarget as HTMLInputElement).blur();
                                            }
                                          }}
                                          className="h-10 w-24 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-right text-xs font-bold tabular-nums"
                                        />
                                        {opSavingRowId === it.product_id && (
                                          <Spinner size="sm" />
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-xs font-bold tabular-nums">
                                        {formatNumber(it.counted_qty)} {it.base_unit}
                                      </span>
                                    )}
                                  </td>
                                  <td className="text-right">
                                    <Badge
                                      tone={
                                        it.diff_qty === 0
                                          ? 'success'
                                          : it.diff_qty > 0
                                            ? 'info'
                                            : 'danger'
                                      }
                                      className="tabular-nums"
                                    >
                                      {it.diff_qty > 0 ? '+' : ''}
                                      {formatNumber(it.diff_qty)}
                                    </Badge>
                                  </td>
                                  {canSeeCost && (
                                    <td
                                      className={cn(
                                        'text-right text-xs font-bold tabular-nums',
                                        it.diff_value === 0
                                          ? 'text-[var(--ink-muted)]'
                                          : it.diff_value > 0
                                            ? 'text-[var(--info)]'
                                            : 'text-[var(--danger)]',
                                      )}
                                    >
                                      {it.diff_value > 0 ? '+' : ''}
                                      {formatRupiah(it.diff_value)}
                                    </td>
                                  )}
                                  <td className="text-[11px] text-[var(--ink-muted)]">
                                    {it.updated_by}
                                    {it.notes && <span className="block italic">{it.notes}</span>}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </TableContainer>
                      </div>
                    )}
                  </Card>
                </>
              ) : null}
            </div>
          </div>
        )
      )}

      {/* ===== TAB 4: SARAN BELANJA ===== */}
      {tab === 'reorder' && canManage && (
        <div className="space-y-4">
          <MetricStrip items={reorderMetrics} />

          {reorderQuery.isLoading ? (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <Skeleton className="h-48 rounded-2xl" />
              <Skeleton className="h-48 rounded-2xl" />
            </div>
          ) : (reorderQuery.data ?? []).length === 0 ? (
            <Card className="py-10">
              <EmptyState
                icon={<CheckCircle2 className="h-7 w-7 text-[var(--success)]" />}
                title="Semua stok barang aman"
                description="Tidak ada barang yang berada di bawah batas stok minimum saat ini."
              />
            </Card>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {(reorderQuery.data ?? []).map((group) => (
                <Card
                  key={group.supplier_id ?? group.supplier_name}
                  padding="md"
                  className="space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-extrabold text-[var(--ink)] truncate">
                        {group.supplier_name}
                      </h3>
                      <p className="text-xs text-[var(--ink-muted)] tabular-nums mt-0.5">
                        {group.total_items} barang · Perkiraan{' '}
                        <strong className="text-[var(--brand)]">
                          {formatRupiah(group.total_estimated_cost)}
                        </strong>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {Boolean(group.supplier_id) && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={
                            <MessageCircle className="h-3.5 w-3.5 text-[var(--success)]" />
                          }
                          onClick={() => {
                            const url = buildWaShareUrl(
                              group.supplier_phone,
                              buildSupplierPoWaText(group),
                            );
                            window.open(url, '_blank', 'noopener,noreferrer');
                          }}
                        >
                          Pesan WA
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => handleLoadSuggestionToPurchase(group)}
                      >
                        Muat ke Kulakan
                      </Button>
                    </div>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)] text-xs border-t border-[var(--border)] pt-1">
                    {group.items.map((it) => (
                      <div
                        key={it.product_id}
                        className="py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-[var(--ink)] truncate block">
                            {it.name}
                          </span>
                          <span className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                            Sisa {formatNumber(it.stock_qty)} / Min {formatNumber(it.min_stock)}{' '}
                            {it.base_unit}
                          </span>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <span className="font-bold text-[var(--brand)]">
                            +{formatNumber(it.suggested_qty)} {it.base_unit}
                          </span>
                          <span className="block text-[11px] text-[var(--ink-muted)]">
                            {formatRupiah(it.estimated_cost)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===== DIALOG: CATAT KULAKAN / PEMBELIAN ===== */}
      <Dialog
        open={createPurOpen}
        onClose={() => setCreatePurOpen(false)}
        title="Catat Kulakan / Pembelian Barang"
        description="Stok otomatis bertambah dan Harga Modal diperbarui sesuai metode pilihan."
        size="xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreatePurOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="purchase-form" loading={purSaving}>
              Simpan Kulakan ({formatRupiah(purTotals.grand)})
            </Button>
          </>
        }
      >
        <form id="purchase-form" onSubmit={handleSavePurchase} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <Select
              label="Suplier"
              value={purFormSupId}
              onChange={(e) => setPurFormSupId(e.target.value)}
            >
              <option value="">Tanpa Suplier</option>
              {(suppliersQuery.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Input
              label="No. Faktur (opsional)"
              value={purInvoiceRef}
              onChange={(e) => setPurInvoiceRef(e.target.value)}
              placeholder="INV-DIST-001"
            />
            <Select
              label="Metode Harga Modal"
              value={purHppMethod}
              onChange={(e) => setPurHppMethod(e.target.value as HppMethod)}
            >
              <option value="AVERAGE">Rata-rata Bergerak</option>
              <option value="LAST">Harga Beli Terakhir</option>
            </Select>
            <Select
              label="Pembayaran"
              value={purPayMethod}
              onChange={(e) => setPurPayMethod(e.target.value as 'CASH' | 'TRANSFER' | 'DEBT')}
            >
              <option value="CASH">Tunai (Lunas)</option>
              <option value="TRANSFER">Transfer Bank (Lunas)</option>
              <option value="DEBT">Utang / Tempo</option>
            </Select>
          </div>

          {/* Item picker (live server search, supports >200 products) */}
          <div className="rounded-xl bg-[var(--surface-muted)]/55 p-3">
            <ProductSearchPicker
              label="Tambah Barang ke Faktur Kulakan"
              placeholder="Ketik nama barang, kode barang, atau barcode lalu klik untuk menambah..."
              clearOnSelect
              onSelect={(p) => {
                if (p) void handleAddPurchaseProduct(p.id);
              }}
            />
          </div>

          {/* Rows */}
          {purRows.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--ink-muted)]">
              Cari dan pilih barang di atas untuk mulai mengisi faktur kulakan.
            </p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {purRows.map((row) => (
                <div
                  key={row.rowId}
                  className="grid grid-cols-12 gap-2 items-end rounded-xl bg-[var(--surface-muted)]/45 p-2.5 text-xs"
                >
                  <div className="col-span-12 sm:col-span-3">
                    <p className="font-bold text-[var(--ink)] truncate mb-1">{row.product_name}</p>
                    <select
                      value={row.unit_name}
                      onChange={(e) => {
                        const chosen = row.unit_options.find(
                          (u) => u.unit_name === e.target.value,
                        );
                        const nextFactor = chosen?.factor ?? 1;
                        setPurRows((prev) =>
                          prev.map((x) => {
                            if (x.rowId !== row.rowId) return x;
                            const oldFactor = x.conversion_factor || 1;
                            const scaledCost =
                              oldFactor !== nextFactor
                                ? Math.round((x.unit_cost / oldFactor) * nextFactor)
                                : x.unit_cost;
                            return {
                              ...x,
                              unit_name: chosen?.unit_name ?? row.base_unit,
                              conversion_factor: nextFactor,
                              unit_cost: scaledCost,
                            };
                          }),
                        );
                      }}
                      className="h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
                    >
                      {row.unit_options.map((u) => (
                        <option key={u.unit_name} value={u.unit_name}>
                          {u.unit_name} {u.factor !== 1 ? `(= ${u.factor} ${row.base_unit})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <Input
                      label="Jml"
                      type="number"
                      step="any"
                      min="0.001"
                      value={row.qty}
                      onChange={(e) => {
                        const v = Math.max(0, parseFloat(e.target.value) || 0);
                        setPurRows((prev) =>
                          prev.map((x) => (x.rowId === row.rowId ? { ...x, qty: v } : x)),
                        );
                      }}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="col-span-4 sm:col-span-3">
                    <RupiahInput
                      label="Harga Beli"
                      leftAddon="Rp"
                      value={row.unit_cost}
                      onValueChange={(v) => {
                        setPurRows((prev) =>
                          prev.map((x) => (x.rowId === row.rowId ? { ...x, unit_cost: v } : x)),
                        );
                      }}
                    />
                  </div>
                  <div className="col-span-3 sm:col-span-2">
                    <Input
                      label="Kedaluwarsa"
                      type="date"
                      value={row.expired_date}
                      onChange={(e) => {
                        const v = e.target.value;
                        setPurRows((prev) =>
                          prev.map((x) => (x.rowId === row.rowId ? { ...x, expired_date: v } : x)),
                        );
                      }}
                      className="text-[11px]"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2 flex items-center justify-end gap-1 h-10">
                    <span className="hidden sm:inline font-bold tabular-nums">
                      {formatRupiah(Math.round(row.qty * row.unit_cost))}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPurRows((prev) => prev.filter((x) => x.rowId !== row.rowId))}
                      className="h-10 w-10 inline-flex items-center justify-center text-[var(--danger)] hover:bg-[var(--danger-soft)] rounded-lg cursor-pointer"
                      aria-label="Hapus baris"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Totals & Debt options */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 border-t border-[var(--border)] pt-3">
            <RupiahInput
              label="Diskon Faktur"
              leftAddon="Rp"
              allowEmpty
              value={purDiscount}
              onValueChange={(_, digits) => setPurDiscount(digits)}
            />
            <RupiahInput
              label="Pajak / PPN"
              leftAddon="Rp"
              allowEmpty
              value={purTax}
              onValueChange={(_, digits) => setPurTax(digits)}
            />
            {purPayMethod === 'DEBT' && (
              <>
                <RupiahInput
                  label="DP / Dibayar Sekarang"
                  leftAddon="Rp"
                  allowEmpty
                  value={purPaidInput}
                  onValueChange={(_, digits) => setPurPaidInput(digits)}
                  placeholder="0"
                />
                <Input
                  label="Jatuh Tempo"
                  type="date"
                  value={purDueDate}
                  onChange={(e) => setPurDueDate(e.target.value)}
                />
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--brand-soft)] p-3">
            <Input
              placeholder="Catatan kulakan (opsional)..."
              value={purNotes}
              onChange={(e) => setPurNotes(e.target.value)}
              wrapperClassName="flex-1 min-w-[200px]"
            />
            <div className="text-right">
              <p className="text-xs text-[var(--ink-muted)]">
                Total Kulakan {purTotals.debt > 0 ? `· Utang ${formatRupiah(purTotals.debt)}` : ''}
              </p>
              <p className="text-2xl font-black text-[var(--brand)] tabular-nums">
                {formatRupiah(purTotals.grand)}
              </p>
            </div>
          </div>
        </form>
      </Dialog>

      {/* ===== DIALOG: DETAIL KULAKAN ===== */}
      <Dialog
        open={Boolean(purDetailId)}
        onClose={() => setPurDetailId(null)}
        title={`Detail Kulakan ${purchaseDetailQuery.data?.purchase.purchase_no ?? ''}`}
        size="lg"
      >
        {purchaseDetailQuery.isLoading ? (
          <div className="py-10 flex justify-center">
            <Spinner />
          </div>
        ) : purchaseDetailQuery.data ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs rounded-xl bg-[var(--surface-muted)]/60 p-3">
              <div>
                <span className="text-[var(--ink-subtle)] block">Suplier</span>
                <strong>{purchaseDetailQuery.data.purchase.supplier_name || '-'}</strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Metode Modal</span>
                <strong>
                  {purchaseDetailQuery.data.purchase.hpp_method === 'AVERAGE'
                    ? 'Rata-rata'
                    : 'Terakhir'}
                </strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Total</span>
                <strong className="tabular-nums">
                  {formatRupiah(purchaseDetailQuery.data.purchase.grand_total)}
                </strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Sisa Utang</span>
                <strong className="tabular-nums text-[var(--warning)]">
                  {formatRupiah(purchaseDetailQuery.data.purchase.debt_amount)}
                </strong>
              </div>
            </div>
            <TableContainer ariaLabel="Barang faktur kulakan">
              <thead>
                <tr>
                  <th>Barang</th>
                  <th className="text-right">Jml</th>
                  <th className="text-right">Harga Beli</th>
                  <th className="text-right">Modal Dasar</th>
                  <th className="text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {purchaseDetailQuery.data.items.map((it) => (
                  <tr key={it.id}>
                    <td className="text-xs font-bold">{it.product_name}</td>
                    <td className="text-right text-xs tabular-nums">
                      {formatNumber(it.qty)} {it.unit_name}
                    </td>
                    <td className="text-right text-xs tabular-nums">
                      {formatRupiah(it.unit_cost)}
                    </td>
                    <td className="text-right text-xs tabular-nums text-[var(--ink-muted)]">
                      {formatRupiah(it.base_unit_cost)}
                    </td>
                    <td className="text-right text-xs font-bold tabular-nums">
                      {formatRupiah(it.line_total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
          </div>
        ) : null}
      </Dialog>

      {/* ===== DIALOG: SESUAIKAN STOK MANUAL ===== */}
      <Dialog
        open={adjustOpen}
        onClose={() => setAdjustOpen(false)}
        title="Penyesuaian Stok Manual"
        description="Gunakan untuk koreksi kecil (barang rusak, bonus, sampel). Semua tercatat di Kartu Stok."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdjustOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="adjust-form" loading={adjSaving}>
              Terapkan Penyesuaian
            </Button>
          </>
        }
      >
        <form id="adjust-form" onSubmit={handleAdjustStock} className="space-y-3">
          <ProductSearchPicker
            label="Pilih Barang"
            placeholder="Ketik nama atau kode barang..."
            allowClear
            selectedProduct={adjProductId ? { id: adjProductId, label: adjProductLabel } : null}
            onSelect={(p) => {
              setAdjProductId(p?.id ?? '');
              setAdjProductLabel(
                p ? `${p.name} (Stok: ${formatNumber(p.stock_qty)} ${p.base_unit})` : '',
              );
            }}
          />
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={adjDirection === 'IN' ? 'success' : 'outline'}
              onClick={() => setAdjDirection('IN')}
            >
              + Tambah Stok
            </Button>
            <Button
              type="button"
              variant={adjDirection === 'OUT' ? 'danger' : 'outline'}
              onClick={() => setAdjDirection('OUT')}
            >
              - Kurangi Stok
            </Button>
          </div>
          <Input
            label="Jumlah (Satuan Dasar)"
            type="number"
            step="any"
            min="0.001"
            required
            value={adjQty}
            onChange={(e) => setAdjQty(e.target.value)}
            className="tabular-nums font-bold"
          />
          {canSeeCost && adjDirection === 'IN' && (
            <RupiahInput
              label="Harga Modal Satuan (opsional)"
              leftAddon="Rp"
              allowEmpty
              value={adjCost}
              onValueChange={(_, digits) => setAdjCost(digits)}
              placeholder="Kosongkan untuk pakai modal saat ini"
            />
          )}
          <Input
            label="Alasan / Catatan"
            required
            value={adjNotes}
            onChange={(e) => setAdjNotes(e.target.value)}
            placeholder="Misal: kemasan rusak 2 pcs / bonus suplier"
          />
        </form>
      </Dialog>

      {/* ===== DIALOG: BUAT SESI CEK STOK FISIK ===== */}
      <Dialog
        open={newOpnameOpen}
        onClose={() => setNewOpnameOpen(false)}
        title="Mulai Sesi Cek Stok Fisik"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setNewOpnameOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="new-opname-form" loading={opSaving}>
              Buat Sesi
            </Button>
          </>
        }
      >
        <form id="new-opname-form" onSubmit={handleCreateOpname} className="space-y-3">
          <Input
            label="Judul Sesi"
            required
            value={opTitle}
            onChange={(e) => setOpTitle(e.target.value)}
            placeholder="Misal: Cek Stok Bulanan Rak Sembako"
            autoFocus
          />
          <Input
            label="Catatan (opsional)"
            value={opNotes}
            onChange={(e) => setOpNotes(e.target.value)}
            placeholder="Cek seluruh barang kemasan besar"
          />
        </form>
      </Dialog>

      <ConfirmDialog
        open={finalizeConfirmOpen}
        onClose={() => setFinalizeConfirmOpen(false)}
        onConfirm={handleFinalizeOpname}
        loading={opSaving}
        tone="primary"
        title="Terapkan selisih Cek Stok Fisik?"
        description="Stok sistem seluruh barang yang dihitung akan disesuaikan sekaligus sesuai hasil fisik dan dicatat permanen ke Kartu Stok."
        confirmLabel="Ya, Terapkan Sekarang"
      />
      <ConfirmDialog
        open={cancelConfirmOpen}
        onClose={() => setCancelConfirmOpen(false)}
        onConfirm={handleCancelOpname}
        loading={opSaving}
        title="Batalkan sesi Cek Stok Fisik?"
        description="Perubahan stok tidak akan diterapkan."
        confirmLabel="Ya, Batalkan Sesi"
      />
    </div>
  );
}
