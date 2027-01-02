import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Download,
  Eye,
  MessageCircle,
  Plus,
  ScanLine,
  ScrollText,
  Search,
  Smartphone,
  Sparkles,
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
  paymentMethodLabel,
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
  Pagination,
  RupiahInput,
  Select,
  Skeleton,
  Spinner,
  StatCard,
  TableContainer,
  Tabs,
} from '../components/ui';
import type {
  CashEntry,
  HppMethod,
  NavRoute,
  Product,
  ProductDetail,
  PurchaseItemInput,
  RealtimeEvent,
  StockOpname,
  SupplierReorderGroup,
} from '../types';

type InvTab = 'purchases' | 'ledger' | 'opname' | 'cash';

const EXPENSE_CATEGORIES = [
  'Listrik & Air',
  'Gaji Karyawan',
  'Plastik & Kemasan',
  'Sewa Tempat',
  'Transport / BBM',
  'Internet & Telepon',
  'Perawatan & Kebersihan',
  'Lain-lain',
];

const INCOME_CATEGORIES = [
  'Pendapatan Jasa',
  'Bonus Suplier',
  'Setoran Modal',
  'Bunga / Cashback',
  'Lain-lain',
];

function movementBadge(type: string): { label: string; tone: 'success' | 'danger' | 'warning' | 'info' | 'brand' | 'neutral' } {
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
      return { label: 'Pembelian / Restock', tone: 'success' };
    case 'PURCHASE_VOID':
      return { label: 'Batal Beli', tone: 'warning' };
    case 'OPNAME':
      return { label: 'Stock Opname', tone: 'info' };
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
  placeholder = 'Ketik nama barang, SKU, atau barcode...',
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
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--surface-muted)] cursor-pointer"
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

  // RBAC: hide HPP/buy cost & financial diff columns from CASHIER
  const canSeeCost = user?.role !== 'CASHIER';
  const canManage = user?.role !== 'CASHIER';

  const [tab, setTab] = useState<InvTab>(canManage ? 'purchases' : 'ledger');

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
  const [reorderOpen, setReorderOpen] = useState(false);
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
  const [opSaving, setOpSaving] = useState(false);
  const [finalizeConfirmOpen, setFinalizeConfirmOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const opCountInputRef = useRef<HTMLInputElement | null>(null);

  // ===== CASH BOOK STATE =====
  const [cashType, setCashType] = useState('');
  const [cashCategory, setCashCategory] = useState('');
  const [debouncedCashCategory, setDebouncedCashCategory] = useState('');
  const [cashFrom, setCashFrom] = useState('');
  const [cashTo, setCashTo] = useState('');
  const [cashPage, setCashPage] = useState(1);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedCashCategory(cashCategory.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [cashCategory]);
  const [cashModalOpen, setCashModalOpen] = useState(false);
  const [cashFormType, setCashFormType] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const [cashFormCat, setCashFormCat] = useState(EXPENSE_CATEGORIES[0] ?? 'Lain-lain');
  const [cashFormMethod, setCashFormMethod] = useState<'CASH' | 'TRANSFER' | 'QRIS'>('CASH');
  const [cashFormAmount, setCashFormAmount] = useState('');
  const [cashFormDate, setCashFormDate] = useState(toIsoDateInput());
  const [cashFormDesc, setCashFormDesc] = useState('');
  const [cashSaving, setCashSaving] = useState(false);
  const [deleteCashTarget, setDeleteCashTarget] = useState<CashEntry | null>(null);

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
    enabled: tab === 'purchases' && canManage,
  });

  const handleExportReorderPo = async () => {
    setPoExporting(true);
    try {
      const blob = await api.excel.exportReorderPo();
      downloadBlob(blob, `draft_po_sakutoko_${toIsoDateInput()}.xlsx`);
      addToast({ title: 'Draft PO Excel diunduh!', description: 'Siap dikirim ke suplier.', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal export Draft PO',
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
    setPurNotes(`Draft PO otomatis (${group.items.length} item menipis)`);
    setCreatePurOpen(true);
    addToast({
      title: `Dimuat dari saran restock`,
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
      `Estimasi total: ${formatRupiah(group.total_estimated_cost)}`,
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

  const activeOpnameQuery = useQuery({
    queryKey: ['opname-detail', activeOpnameId],
    queryFn: () => api.inventory.getOpname(activeOpnameId!),
    enabled: Boolean(activeOpnameId && tab === 'opname'),
  });

  const cashQuery = useQuery({
    queryKey: ['cash-entries', cashType, debouncedCashCategory, cashFrom, cashTo, cashPage],
    queryFn: () =>
      api.cashEntries.list({
        entry_type: cashType || undefined,
        category: debouncedCashCategory || undefined,
        date_from: cashFrom || undefined,
        date_to: cashTo || undefined,
        page: cashPage,
        page_size: 20,
      }),
    enabled: tab === 'cash',
    placeholderData: keepPreviousData,
  });

  // Sync inline opname edits when detail loads
  useEffect(() => {
    const items = activeOpnameQuery.data?.items;
    if (!items) return;
    const map: Record<string, string> = {};
    for (const it of items) map[it.product_id] = String(it.counted_qty);
    setOpEdits(map);
  }, [activeOpnameQuery.data?.items]);

  // Realtime WiFi Phone listener during Stock Opname
  const handleOpnameRealtime = useCallback(
    (ev: RealtimeEvent) => {
      if (tab !== 'opname' || !activeOpnameId) return;
      if (ev.event === 'opname_submitted') {
        playBeep('scan');
        void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
        void queryClient.invalidateQueries({ queryKey: ['opnames'] });
        addToast({
          title: 'Hitungan opname masuk dari HP',
          description: ev.device_name ? `Dari ${ev.device_name}` : 'Data fisik diperbarui.',
          tone: 'success',
          durationMs: 2500,
        });
      } else if (ev.event === 'barcode_scanned' && ev.mode === 'opname' && ev.barcode) {
        playBeep('scan');
        const evProduct = ev.product as ProductDetail | undefined;
        if (evProduct?.id) {
          setOpPickProductId(evProduct.id);
          setOpPickProductLabel(`${evProduct.name} (Sistem: ${formatNumber(evProduct.stock_qty)} ${evProduct.base_unit})`);
          setOpCountVal(String(evProduct.stock_qty));
          opCountInputRef.current?.focus();
          addToast({
            title: `Scan opname dari HP ${ev.device_name || ''}`,
            description: evProduct.name,
            tone: 'info',
            durationMs: 2400,
          });
        } else {
          api.products
            .lookupBarcode(ev.barcode)
            .then((res) => {
              setOpPickProductId(res.product.id);
              setOpPickProductLabel(`${res.product.name} (Sistem: ${formatNumber(res.product.stock_qty)} ${res.product.base_unit})`);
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

  // Cash book summary
  const cashSummary = useMemo(() => {
    const items = cashQuery.data?.items ?? [];
    const income = items.filter((e) => e.entry_type === 'INCOME').reduce((s, e) => s + e.amount, 0);
    const expense = items.filter((e) => e.entry_type === 'EXPENSE').reduce((s, e) => s + e.amount, 0);
    return { income, expense, net: income - expense };
  }, [cashQuery.data?.items]);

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
      addToast({ title: 'Gagal memuat detail produk', tone: 'error' });
    }
  };

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (purRows.length === 0) {
      addToast({ title: 'Tambahkan minimal 1 barang pembelian', tone: 'warning' });
      return;
    }
    if (purRows.some((r) => !Number.isFinite(r.qty) || r.qty <= 0)) {
      addToast({ title: 'Jumlah (Qty) setiap barang harus lebih dari 0', tone: 'warning' });
      return;
    }
    if (purPayMethod === 'DEBT' && !purFormSupId) {
      addToast({ title: 'Pilih suplier untuk pembelian tempo / hutang', tone: 'warning' });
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
        title: `Pembelian ${detail.purchase.purchase_no} tersimpan!`,
        description: `Stok & HPP (${purHppMethod === 'AVERAGE' ? 'Rata-rata' : 'Terakhir'}) telah diperbarui.`,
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
        title: 'Gagal menyimpan pembelian',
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
      addToast({ title: 'Pilih produk terlebih dahulu', tone: 'warning' });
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
      addToast({ title: 'Sesi stock opname dibuka', description: detail.opname.opname_no, tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal membuat opname',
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
      setOpPickProductLabel(`${res.product.name} (Sistem: ${formatNumber(res.product.stock_qty)} ${res.product.base_unit})`);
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

  const handleSaveOpnameCount = async (productId: string, countedQty: number, notes?: string) => {
    if (!activeOpnameId || !productId) return;
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      addToast({ title: 'Jumlah fisik tidak boleh negatif', tone: 'warning' });
      return;
    }
    setOpSaving(true);
    try {
      await api.inventory.upsertOpnameCount(activeOpnameId, {
        product_id: productId,
        counted_qty: countedQty,
        notes: notes?.trim() || undefined,
      });
      playBeep('click');
      setOpCountNote('');
      setOpCountVal('');
      setOpPickProductId('');
      setOpPickProductLabel('');
      void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan hitungan',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setOpSaving(false);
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
        title: 'Stock Opname Difinalisasi!',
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
        title: 'Gagal finalisasi opname',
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
      addToast({ title: 'Sesi opname dibatalkan', tone: 'info' });
      void queryClient.invalidateQueries({ queryKey: ['opname-detail', activeOpnameId] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
    } catch (err) {
      addToast({
        title: 'Gagal membatalkan opname',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setOpSaving(false);
    }
  };

  // Cash entry handlers
  const handleSaveCashEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseCurrencyInput(cashFormAmount);
    if (amount <= 0) {
      addToast({ title: 'Nominal harus lebih dari Rp 0', tone: 'warning' });
      return;
    }
    setCashSaving(true);
    try {
      await api.cashEntries.create({
        entry_type: cashFormType,
        category: cashFormCat,
        amount,
        payment_method: cashFormMethod,
        entry_date: cashFormDate || undefined,
        description: cashFormDesc.trim() || undefined,
      });
      setCashModalOpen(false);
      setCashFormAmount('');
      setCashFormDesc('');
      playBeep('success');
      addToast({ title: 'Catatan kas disimpan', tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['cash-entries'] });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan catatan kas',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setCashSaving(false);
    }
  };

  const handleConfirmDeleteCash = async () => {
    if (!deleteCashTarget) return;
    try {
      await api.cashEntries.remove(deleteCashTarget.id);
      setDeleteCashTarget(null);
      addToast({ title: 'Catatan kas dihapus', tone: 'info' });
      void queryClient.invalidateQueries({ queryKey: ['cash-entries'] });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus catatan kas',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    }
  };

  const activeOpname = activeOpnameQuery.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-[var(--ink)] tracking-tight">
            Stok, Pembelian & Kas Operasional
          </h1>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Pembelian suplier, kartu stok, stock opname, dan kas harian.
          </p>
        </div>
        {onNavigate && tab === 'opname' && (
          <Button variant="outline" size="sm" onClick={() => onNavigate('wifi')}>
            <Smartphone className="h-4 w-4 mr-1" />
            Hubungkan HP Opname
          </Button>
        )}
      </div>

      <Tabs<InvTab>
        ariaLabel="Modul stok dan pembelian"
        value={tab}
        onChange={setTab}
        tabs={[
          ...(canManage
            ? [{ id: 'purchases' as const, label: 'Pembelian / Restock', icon: <Truck className="h-4 w-4" /> }]
            : []),
          { id: 'ledger', label: 'Kartu Stok', icon: <ScrollText className="h-4 w-4" /> },
          { id: 'opname', label: 'Stock Opname', icon: <ClipboardCheck className="h-4 w-4" /> },
          { id: 'cash', label: 'Buku Kas Operasional', icon: <Banknote className="h-4 w-4" /> },
        ]}
      />

      {/* ===== TAB 1: PEMBELIAN / RESTOCK ===== */}
      {tab === 'purchases' && canManage && (
        <div className="space-y-3">
          {/* Smart Reorder PO Suggestions Card */}
          <Card padding="sm" className="border-[var(--brand)]/30 bg-[var(--brand-soft)]/25 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setReorderOpen((v) => !v)}
                className="flex items-center gap-2 text-left cursor-pointer"
              >
                <Sparkles className="h-4.5 w-4.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
                <div>
                  <span className="text-sm font-extrabold text-[var(--ink)]">
                    Saran Restock Otomatis (Draft PO)
                  </span>
                  <span className="ml-2 inline-flex items-center rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--brand)] tabular-nums">
                    {(reorderQuery.data ?? []).reduce((s, g) => s + g.total_items, 0)} item menipis
                  </span>
                </div>
                {reorderOpen ? (
                  <ChevronUp className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
                )}
              </button>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  loading={poExporting}
                  disabled={(reorderQuery.data ?? []).length === 0}
                  leftIcon={<Download className="h-3.5 w-3.5" />}
                  onClick={() => void handleExportReorderPo()}
                >
                  Export Draft PO (.xlsx)
                </Button>
              </div>
            </div>

            {reorderOpen && (
              reorderQuery.isLoading ? (
                <div className="py-4 flex justify-center">
                  <Spinner size="sm" label="Menganalisis stok menipis..." />
                </div>
              ) : (reorderQuery.data ?? []).length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] pb-1">
                  Semua stok produk aman di atas batas minimum! Tidak ada saran restock saat ini.
                </p>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                  {(reorderQuery.data ?? []).map((group) => (
                    <div
                      key={group.supplier_id ?? group.supplier_name}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-extrabold text-[var(--ink)] truncate">
                            {group.supplier_name}
                          </p>
                          <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                            {group.total_items} item · Est.{' '}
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
                              leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[var(--success)]" />}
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
                            Muat ke Form Pembelian
                          </Button>
                        </div>
                      </div>
                      <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border)] text-xs border-t border-[var(--border)] pt-1">
                        {group.items.map((it) => (
                          <div key={it.product_id} className="py-1 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-semibold text-[var(--ink)] truncate block">{it.name}</span>
                              <span className="text-[10px] text-[var(--ink-subtle)] tabular-nums">
                                Sisa {formatNumber(it.stock_qty)} / Min {formatNumber(it.min_stock)} {it.base_unit}
                              </span>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <span className="font-bold text-[var(--brand)]">
                                +{formatNumber(it.suggested_qty)} {it.base_unit}
                              </span>
                              <span className="block text-[10px] text-[var(--ink-muted)]">
                                {formatRupiah(it.estimated_cost)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}
          </Card>

          <Card padding="sm" className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-2.5">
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
            </div>
            <Button
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setPurHppMethod(store?.hpp_method ?? 'AVERAGE');
                setCreatePurOpen(true);
              }}
            >
              Catat Pembelian Baru
            </Button>
          </Card>

          <Card padding="none" className="overflow-hidden">
            {purchasesQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<Truck className="h-6 w-6" />}
                  title="Gagal memuat riwayat pembelian"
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
                  title="Belum ada riwayat pembelian"
                  description="Catat faktur pembelian dari suplier agar stok bertambah dan HPP terhitung otomatis."
                />
              </div>
            ) : (
              <>
                <TableContainer ariaLabel="Tabel riwayat pembelian" className="border-0 rounded-none">
                  <thead>
                    <tr>
                      <th>No. Pembelian / Ref</th>
                      <th>Suplier</th>
                      <th>HPP / Bayar</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Sisa Hutang</th>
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
                            <p className="text-[11px] text-[var(--ink-subtle)]">Ref: {p.invoice_ref}</p>
                          )}
                        </td>
                        <td className="text-xs font-semibold">{p.supplier_name || 'Tanpa Suplier'}</td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <Badge tone="neutral">{p.hpp_method === 'AVERAGE' ? 'Rata-rata' : 'Terakhir'}</Badge>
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

      {/* ===== TAB 2: KARTU STOK / LEDGER ===== */}
      {tab === 'ledger' && (
        <div className="space-y-3">
          <Card padding="sm" className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-2.5">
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
                <option value="SALE_VOID">Batal Penjualan</option>
                <option value="SALE_RETURN">Retur Penjualan</option>
                <option value="PURCHASE">Pembelian / Restock</option>
                <option value="OPNAME">Stock Opname</option>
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
            </div>
            {canManage && (
              <Button variant="outline" leftIcon={<Boxes className="h-4 w-4" />} onClick={() => setAdjustOpen(true)}>
                Penyesuaian Manual
              </Button>
            )}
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
                  description="Setiap transaksi penjualan, pembelian, retur, opname, dan penyesuaian tercatat otomatis di sini."
                />
              </div>
            ) : (
              <>
                <TableContainer ariaLabel="Kartu stok dan mutasi barang" className="border-0 rounded-none">
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Produk</th>
                      <th>Jenis</th>
                      <th className="text-right">Saldo (Sebelum → Δ → Sesudah)</th>
                      {canSeeCost && <th className="text-right">HPP</th>}
                      <th>Referensi</th>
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
                            <p className="font-mono text-[10px] text-[var(--ink-subtle)]">{m.product_sku}</p>
                          </td>
                          <td>
                            <Badge tone={badge.tone}>{badge.label}</Badge>
                          </td>
                          <td className="text-right text-xs font-mono tabular-nums whitespace-nowrap">
                            <span className="text-[var(--ink-muted)]">{formatNumber(m.qty_before)}</span>
                            <span className="mx-1 text-[var(--ink-subtle)]">→</span>
                            <span
                              className={cn(
                                'font-extrabold',
                                m.qty_delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]',
                              )}
                            >
                              {m.qty_delta >= 0 ? `+${formatNumber(m.qty_delta)}` : formatNumber(m.qty_delta)}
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
                              <span className="block text-[11px] text-[var(--ink-muted)]">{m.notes}</span>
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

      {/* ===== TAB 3: STOCK OPNAME ===== */}
      {tab === 'opname' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Sessions list */}
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-[var(--ink)]">Sesi Opname</h2>
              <Button
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  setOpTitle(`Opname ${toIsoDateInput()}`);
                  setOpNotes('');
                  setNewOpnameOpen(true);
                }}
              >
                Sesi Baru
              </Button>
            </div>

            {opnamesQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-20" />
                <Skeleton className="h-20" />
              </div>
            ) : (opnamesQuery.data ?? []).length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck className="h-6 w-6" />}
                title="Belum ada sesi opname"
                description="Mulai sesi untuk mencocokkan stok fisik rak dengan data komputer."
              />
            ) : (
              <div className="space-y-2">
                {(opnamesQuery.data ?? []).map((op: StockOpname) => {
                  const selected = activeOpnameId === op.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      onClick={() => setActiveOpnameId(op.id)}
                      className={cn(
                        'w-full text-left rounded-xl border p-3 transition-all cursor-pointer',
                        selected
                          ? 'border-[var(--brand)] bg-[var(--brand-soft)]/70 shadow-xs'
                          : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]/60',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-[var(--ink)] truncate">{op.title}</p>
                          <p className="font-mono text-[10px] text-[var(--ink-subtle)]">{op.opname_no}</p>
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
                              : 'Draft'}
                        </Badge>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-between text-[11px] text-[var(--ink-muted)] tabular-nums">
                        <span>{op.total_items} item dihitung</span>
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
            )}
          </div>

          {/* Right: Active Opname Workspace */}
          <div className="lg:col-span-8">
            {!activeOpnameId ? (
              <Card className="py-12">
                <EmptyState
                  icon={<ScanLine className="h-7 w-7" />}
                  title="Pilih atau buat sesi Stock Opname"
                  description="Anda bisa input manual cepat, scan USB barcode, atau scan langsung dari HP melalui WiFi lokal!"
                />
              </Card>
            ) : activeOpnameQuery.isLoading ? (
              <Card className="py-14 flex justify-center">
                <Spinner label="Memuat sesi opname..." />
              </Card>
            ) : activeOpname ? (
              <Card padding="md" className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-extrabold text-[var(--ink)]">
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
                          ? 'Sudah Difinalisasi'
                          : activeOpname.opname.status === 'CANCELLED'
                            ? 'Dibatalkan'
                            : 'Draft (Berjalan)'}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                      {activeOpname.opname.opname_no} · {activeOpname.items.length} item · Total selisih qty:{' '}
                      <strong className="tabular-nums">
                        {activeOpname.opname.total_diff_qty > 0 ? '+' : ''}
                        {formatNumber(activeOpname.opname.total_diff_qty)}
                      </strong>
                      {canSeeCost && (
                        <>
                          {' '}· Nilai selisih:{' '}
                          <strong className="tabular-nums">
                            {formatRupiah(activeOpname.opname.total_diff_value)}
                          </strong>
                        </>
                      )}
                    </p>
                  </div>

                  {activeOpname.opname.status === 'DRAFT' && (
                    <div className="flex items-center gap-2">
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
                          Finalisasi & Sesuaikan Stok
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* Fast Input & Barcode Scan Bar (only DRAFT) */}
                {activeOpname.opname.status === 'DRAFT' && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/45 p-3 space-y-2.5">
                    <form onSubmit={handleOpnameScan} className="flex gap-2">
                      <Input
                        value={opScanInput}
                        onChange={(e) => setOpScanInput(e.target.value)}
                        placeholder="Scan barcode atau ketik SKU lalu Enter..."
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
                          placeholder="Ketik nama atau SKU barang..."
                          allowClear
                          selectedProduct={
                            opPickProductId ? { id: opPickProductId, label: opPickProductLabel } : null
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
                          label="Qty Fisik"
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

                {/* Counted Items Table */}
                {activeOpname.items.length === 0 ? (
                  <EmptyState
                    title="Belum ada produk dihitung"
                    description="Scan barcode atau pilih produk di atas untuk memasukkan jumlah stok fisik di rak."
                  />
                ) : (
                  <TableContainer ariaLabel="Daftar hasil hitung opname" maxHeightClass="max-h-[420px]">
                    <thead>
                      <tr>
                        <th>Produk</th>
                        <th className="text-right">Sistem</th>
                        <th className="text-right">Fisik</th>
                        <th className="text-right">Selisih Qty</th>
                        {canSeeCost && <th className="text-right">Selisih Rp</th>}
                        <th>Petugas</th>
                        {activeOpname.opname.status === 'DRAFT' && <th className="text-right">Aksi</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {activeOpname.items.map((it) => (
                        <tr key={it.id}>
                          <td>
                            <p className="text-xs font-bold text-[var(--ink)]">{it.product_name}</p>
                            <p className="font-mono text-[10px] text-[var(--ink-subtle)]">{it.product_sku}</p>
                          </td>
                          <td className="text-right text-xs tabular-nums text-[var(--ink-muted)]">
                            {formatNumber(it.system_qty)} {it.base_unit}
                          </td>
                          <td className="text-right">
                            {activeOpname.opname.status === 'DRAFT' ? (
                              <input
                                type="number"
                                step="any"
                                min="0"
                                aria-label={`Qty fisik ${it.product_name}`}
                                value={opEdits[it.product_id] ?? String(it.counted_qty)}
                                onChange={(e) =>
                                  setOpEdits((prev) => ({ ...prev, [it.product_id]: e.target.value }))
                                }
                                className="h-8 w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-xs font-bold tabular-nums"
                              />
                            ) : (
                              <span className="text-xs font-bold tabular-nums">
                                {formatNumber(it.counted_qty)} {it.base_unit}
                              </span>
                            )}
                          </td>
                          <td className="text-right">
                            <Badge
                              tone={
                                it.diff_qty === 0 ? 'success' : it.diff_qty > 0 ? 'info' : 'danger'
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
                          {activeOpname.opname.status === 'DRAFT' && (
                            <td className="text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  void handleSaveOpnameCount(
                                    it.product_id,
                                    Math.max(0, parseFloat(opEdits[it.product_id] ?? String(it.counted_qty)) || 0),
                                    it.notes,
                                  )
                                }
                              >
                                Update
                              </Button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </TableContainer>
                )}
              </Card>
            ) : null}
          </div>
        </div>
      )}

      {/* ===== TAB 4: BUKU KAS OPERASIONAL ===== */}
      {tab === 'cash' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <StatCard
              label="Pemasukan Lain"
              value={formatRupiah(cashSummary.income)}
              sublabel="Pada halaman filter saat ini"
              icon={<ArrowDownLeft className="h-5 w-5" />}
              tone="success"
            />
            <StatCard
              label="Pengeluaran Operasional"
              value={formatRupiah(cashSummary.expense)}
              sublabel="Listrik, gaji, plastik, sewa, dll"
              icon={<ArrowUpRight className="h-5 w-5" />}
              tone="danger"
            />
            <StatCard
              label="Selisih Kas Operasional"
              value={formatRupiah(cashSummary.net)}
              icon={<Banknote className="h-5 w-5" />}
              tone={cashSummary.net >= 0 ? 'brand' : 'warning'}
            />
          </div>

          <Card padding="sm" className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-2.5">
              <Select
                label="Jenis Kas"
                value={cashType}
                onChange={(e) => {
                  setCashType(e.target.value);
                  setCashPage(1);
                }}
                wrapperClassName="w-40"
              >
                <option value="">Semua</option>
                <option value="EXPENSE">Pengeluaran</option>
                <option value="INCOME">Pemasukan Lain</option>
              </Select>
              <Input
                label="Cari Kategori"
                value={cashCategory}
                onChange={(e) => {
                  setCashCategory(e.target.value);
                  setCashPage(1);
                }}
                placeholder="Mis: Listrik"
                wrapperClassName="w-40"
              />
              <Input
                label="Dari"
                type="date"
                value={cashFrom}
                onChange={(e) => {
                  setCashFrom(e.target.value);
                  setCashPage(1);
                }}
                wrapperClassName="w-36"
              />
              <Input
                label="Sampai"
                type="date"
                value={cashTo}
                onChange={(e) => {
                  setCashTo(e.target.value);
                  setCashPage(1);
                }}
                wrapperClassName="w-36"
              />
            </div>
            <Button
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setCashFormType('EXPENSE');
                setCashFormCat(EXPENSE_CATEGORIES[0] ?? 'Lain-lain');
                setCashFormDate(toIsoDateInput());
                setCashModalOpen(true);
              }}
            >
              Catat Kas Baru
            </Button>
          </Card>

          <Card padding="none" className="overflow-hidden">
            {cashQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<Banknote className="h-6 w-6" />}
                  title="Gagal memuat buku kas"
                  description={
                    cashQuery.error instanceof Error
                      ? cashQuery.error.message
                      : 'Periksa koneksi ke server lokal.'
                  }
                  action={
                    <Button variant="secondary" onClick={() => void cashQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : cashQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-10" />
                ))}
              </div>
            ) : (cashQuery.data?.items ?? []).length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Banknote className="h-6 w-6" />}
                  title="Belum ada catatan kas operasional"
                  description="Catat pengeluaran listrik, plastik, transport, atau pemasukan lain agar Laba Bersih akurat."
                />
              </div>
            ) : (
              <>
                <TableContainer ariaLabel="Tabel buku kas operasional" className="border-0 rounded-none">
                  <thead>
                    <tr>
                      <th>Tanggal</th>
                      <th>Jenis</th>
                      <th>Kategori</th>
                      <th>Metode</th>
                      <th>Keterangan</th>
                      <th className="text-right">Nominal</th>
                      <th>Petugas</th>
                      {canManage && <th className="text-right">Hapus</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(cashQuery.data?.items ?? []).map((e) => (
                      <tr key={e.id}>
                        <td className="text-xs whitespace-nowrap">{formatDateIndo(e.entry_date)}</td>
                        <td>
                          <Badge tone={e.entry_type === 'INCOME' ? 'success' : 'danger'}>
                            {e.entry_type === 'INCOME' ? 'Masuk' : 'Keluar'}
                          </Badge>
                        </td>
                        <td className="text-xs font-bold">{e.category}</td>
                        <td className="text-xs text-[var(--ink-muted)]">{paymentMethodLabel(e.payment_method)}</td>
                        <td className="text-xs text-[var(--ink-muted)]">{e.description || '-'}</td>
                        <td
                          className={cn(
                            'text-right text-xs font-extrabold tabular-nums whitespace-nowrap',
                            e.entry_type === 'INCOME' ? 'text-[var(--success)]' : 'text-[var(--danger)]',
                          )}
                        >
                          {e.entry_type === 'INCOME' ? '+' : '-'}
                          {formatRupiah(e.amount)}
                        </td>
                        <td className="text-xs text-[var(--ink-muted)]">{e.user_name}</td>
                        {canManage && (
                          <td className="text-right">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="min-h-8 min-w-8 text-[var(--danger)]"
                              aria-label="Hapus catatan kas"
                              onClick={() => setDeleteCashTarget(e)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
                <div className="px-4 pb-3 border-t border-[var(--border)]">
                  <Pagination
                    page={cashPage}
                    pageSize={20}
                    total={cashQuery.data?.total ?? 0}
                    onPageChange={setCashPage}
                  />
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      {/* ===== DIALOG: CREATE PURCHASE ===== */}
      <Dialog
        open={createPurOpen}
        onClose={() => setCreatePurOpen(false)}
        title="Catat Pembelian / Restock Barang"
        description="Stok otomatis bertambah dan HPP diperbarui sesuai metode pilihan."
        size="xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreatePurOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="purchase-form" loading={purSaving}>
              Simpan Pembelian ({formatRupiah(purTotals.grand)})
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
              <option value="">-- Tanpa Suplier --</option>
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
              label="Metode HPP"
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
              <option value="DEBT">Hutang / Tempo</option>
            </Select>
          </div>

          {/* Item picker (live server search, supports >200 products) */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-3">
            <ProductSearchPicker
              label="Tambah Barang ke Faktur Pembelian"
              placeholder="Ketik nama barang, SKU, atau barcode lalu klik untuk menambah..."
              clearOnSelect
              onSelect={(p) => {
                if (p) void handleAddPurchaseProduct(p.id);
              }}
            />
          </div>

          {/* Rows */}
          {purRows.length === 0 ? (
            <EmptyState title="Belum ada barang dipilih" description="Cari dan pilih barang di atas untuk mulai mengisi faktur pembelian." />
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {purRows.map((row) => (
                <div
                  key={row.rowId}
                  className="grid grid-cols-12 gap-2 items-end rounded-xl border border-[var(--border)] p-2.5 text-xs"
                >
                  <div className="col-span-12 sm:col-span-3">
                    <p className="font-bold text-[var(--ink)] truncate mb-1">{row.product_name}</p>
                    <select
                      value={row.unit_name}
                      onChange={(e) => {
                        const chosen = row.unit_options.find((u) => u.unit_name === e.target.value);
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
                      className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs"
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
                      label="Qty"
                      type="number"
                      step="any"
                      min="0.001"
                      value={row.qty}
                      onChange={(e) => {
                        const v = Math.max(0, parseFloat(e.target.value) || 0);
                        setPurRows((prev) => prev.map((x) => (x.rowId === row.rowId ? { ...x, qty: v } : x)));
                      }}
                      className="tabular-nums min-h-9 h-9"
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
                      className="min-h-9 h-9"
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
                      className="min-h-9 h-9 text-[11px]"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2 flex items-center justify-end gap-1 h-9">
                    <span className="hidden sm:inline font-bold tabular-nums">
                      {formatRupiah(Math.round(row.qty * row.unit_cost))}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPurRows((prev) => prev.filter((x) => x.rowId !== row.rowId))}
                      className="p-1 text-[var(--danger)] hover:bg-[var(--danger-soft)] rounded cursor-pointer"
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

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--brand-soft)] border border-[var(--brand)]/25 p-3">
            <Input
              placeholder="Catatan pembelian (opsional)..."
              value={purNotes}
              onChange={(e) => setPurNotes(e.target.value)}
              wrapperClassName="flex-1 min-w-[200px]"
            />
            <div className="text-right">
              <p className="text-xs text-[var(--ink-muted)]">
                Total Pembelian {purTotals.debt > 0 ? `· Hutang ${formatRupiah(purTotals.debt)}` : ''}
              </p>
              <p className="text-2xl font-black text-[var(--brand)] tabular-nums">
                {formatRupiah(purTotals.grand)}
              </p>
            </div>
          </div>
        </form>
      </Dialog>

      {/* ===== DIALOG: DETAIL PEMBELIAN ===== */}
      <Dialog
        open={Boolean(purDetailId)}
        onClose={() => setPurDetailId(null)}
        title={`Detail Pembelian ${purchaseDetailQuery.data?.purchase.purchase_no ?? ''}`}
        size="lg"
      >
        {purchaseDetailQuery.isLoading ? (
          <div className="py-10 flex justify-center">
            <Spinner />
          </div>
        ) : purchaseDetailQuery.data ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-3">
              <div>
                <span className="text-[var(--ink-subtle)] block">Suplier</span>
                <strong>{purchaseDetailQuery.data.purchase.supplier_name || '-'}</strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Metode HPP</span>
                <strong>{purchaseDetailQuery.data.purchase.hpp_method}</strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Total</span>
                <strong className="tabular-nums">
                  {formatRupiah(purchaseDetailQuery.data.purchase.grand_total)}
                </strong>
              </div>
              <div>
                <span className="text-[var(--ink-subtle)] block">Sisa Hutang</span>
                <strong className="tabular-nums text-[var(--warning)]">
                  {formatRupiah(purchaseDetailQuery.data.purchase.debt_amount)}
                </strong>
              </div>
            </div>
            <TableContainer ariaLabel="Item faktur pembelian">
              <thead>
                <tr>
                  <th>Produk</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Harga Beli</th>
                  <th className="text-right">HPP Dasar</th>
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
                    <td className="text-right text-xs tabular-nums">{formatRupiah(it.unit_cost)}</td>
                    <td className="text-right text-xs tabular-nums text-[var(--ink-muted)]">
                      {formatRupiah(it.base_unit_cost)}
                    </td>
                    <td className="text-right text-xs font-bold tabular-nums">{formatRupiah(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
          </div>
        ) : null}
      </Dialog>

      {/* ===== DIALOG: PENYESUAIAN STOK MANUAL ===== */}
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
            placeholder="Ketik nama atau SKU barang..."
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
              variant={adjDirection === 'IN' ? 'success' : 'outline'}
              onClick={() => setAdjDirection('IN')}
            >
              + Tambah Stok
            </Button>
            <Button
              variant={adjDirection === 'OUT' ? 'danger' : 'outline'}
              onClick={() => setAdjDirection('OUT')}
            >
              − Kurangi Stok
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
              label="HPP Satuan (opsional)"
              leftAddon="Rp"
              allowEmpty
              value={adjCost}
              onValueChange={(_, digits) => setAdjCost(digits)}
              placeholder="Kosongkan untuk pakai HPP saat ini"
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

      {/* ===== DIALOG: BUAT SESI OPNAME ===== */}
      <Dialog
        open={newOpnameOpen}
        onClose={() => setNewOpnameOpen(false)}
        title="Mulai Sesi Stock Opname Baru"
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
            label="Judul Sesi Opname"
            required
            value={opTitle}
            onChange={(e) => setOpTitle(e.target.value)}
            placeholder="Misal: Opname Bulanan Rak Sembako"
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
        title="Finalisasi Stock Opname?"
        description="Stok sistem seluruh barang yang tercatat akan disesuaikan sekaligus sesuai hasil hitung fisik dan dicatat permanen ke Kartu Stok."
        confirmLabel="Ya, Finalisasi Sekarang"
      />
      <ConfirmDialog
        open={cancelConfirmOpen}
        onClose={() => setCancelConfirmOpen(false)}
        onConfirm={handleCancelOpname}
        loading={opSaving}
        title="Batalkan sesi opname?"
        description="Perubahan stok tidak akan diterapkan."
        confirmLabel="Ya, Batalkan Sesi"
      />

      {/* ===== DIALOG: CATAT KAS OPERASIONAL ===== */}
      <Dialog
        open={cashModalOpen}
        onClose={() => setCashModalOpen(false)}
        title="Catat Buku Kas Operasional"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCashModalOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="cash-form" loading={cashSaving}>
              Simpan Catatan
            </Button>
          </>
        }
      >
        <form id="cash-form" onSubmit={handleSaveCashEntry} className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant={cashFormType === 'EXPENSE' ? 'danger' : 'outline'}
              onClick={() => {
                setCashFormType('EXPENSE');
                setCashFormCat(EXPENSE_CATEGORIES[0] ?? 'Lain-lain');
              }}
            >
              Pengeluaran
            </Button>
            <Button
              variant={cashFormType === 'INCOME' ? 'success' : 'outline'}
              onClick={() => {
                setCashFormType('INCOME');
                setCashFormCat(INCOME_CATEGORIES[0] ?? 'Lain-lain');
              }}
            >
              Pemasukan Lain
            </Button>
          </div>
          <Select
            label="Kategori"
            value={cashFormCat}
            onChange={(e) => setCashFormCat(e.target.value)}
          >
            {(cashFormType === 'EXPENSE' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <RupiahInput
            label="Nominal"
            leftAddon="Rp"
            required
            value={cashFormAmount}
            onValueChange={(_, digits) => setCashFormAmount(digits)}
            className="text-lg font-black"
            autoFocus
          />
          <div className="grid grid-cols-2 gap-2.5">
            <Select
              label="Metode"
              value={cashFormMethod}
              onChange={(e) => setCashFormMethod(e.target.value as 'CASH' | 'TRANSFER' | 'QRIS')}
            >
              <option value="CASH">Tunai (Kasir)</option>
              <option value="TRANSFER">Transfer</option>
              <option value="QRIS">QRIS</option>
            </Select>
            <Input
              label="Tanggal"
              type="date"
              value={cashFormDate}
              onChange={(e) => setCashFormDate(e.target.value)}
            />
          </div>
          <Input
            label="Keterangan"
            value={cashFormDesc}
            onChange={(e) => setCashFormDesc(e.target.value)}
            placeholder="Misal: Token listrik 200rb / beli kresek"
          />
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteCashTarget)}
        onClose={() => setDeleteCashTarget(null)}
        onConfirm={handleConfirmDeleteCash}
        title="Hapus catatan kas?"
        description={`Catatan "${deleteCashTarget?.category}" sebesar ${formatRupiah(deleteCashTarget?.amount)} akan dihapus.`}
        confirmLabel="Ya, Hapus"
      />
    </div>
  );
}
