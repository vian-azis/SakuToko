import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Banknote,
  Calculator,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Gift,
  History,
  Keyboard,
  Landmark,
  Layers,
  Maximize2,
  MessageCircle,
  Minus,
  Monitor,
  Package,
  PauseCircle,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShoppingCart,
  Smartphone,
  Store,
  Tag,
  Trash2,
  UserPlus,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  api,
  downloadBlob,
  isTauri,
  printHtmlDocument,
  resolveMediaUrl,
  useRealtimeEvents,
} from '../lib/api';
import {
  formatDateIndo,
  formatDateTimeIndo,
  formatNumber,
  formatRupiah,
  formatTimeIndo,
  parseCurrencyInput,
  playBeep,
  toIsoDateInput,
} from '../lib/format';
import {
  createIdleDisplaySnapshot,
  publishCustomerDisplay,
  type CustomerDisplaySnapshot,
} from '../lib/display';
import { useAppStore, type PosCartLine } from '../lib/store';
import { cn } from '../lib/cn';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  PinPad,
  RupiahInput,
  Select,
  Skeleton,
  Spinner,
  TableContainer,
} from '../components/ui';
import type {
  CashierShift,
  Category,
  CheckoutItemInput,
  CheckoutPaymentInput,
  Customer,
  DiscountType,
  DisplayInfoResponse,
  NavRoute,
  PaymentMethod,
  Product,
  ProductDetail,
  ProductUnit,
  RealtimeEvent,
  Sale,
  SaleDetail,
  StoreBankAccount,
} from '../types';

type CartLine = PosCartLine;

interface PaymentDraft {
  id: string;
  method: PaymentMethod;
  amount: number;
  reference: string;
  bankAccountId?: string;
}

function resolveCartLinePrice(line: CartLine): {
  resolvedPrice: number;
  tierLabel: string | null;
  lineGross: number;
  lineTotal: number;
} {
  const isBase = line.unitName.toLowerCase() === line.baseUnit.toLowerCase();
  const candidates = line.priceTiers
    .filter((t) => {
      const unitMatch = isBase
        ? !t.unit_name || t.unit_name.trim() === '' || t.unit_name.toLowerCase() === line.unitName.toLowerCase()
        : Boolean(t.unit_name && t.unit_name.toLowerCase() === line.unitName.toLowerCase());
      return unitMatch && line.qty >= t.min_qty;
    })
    .sort((a, b) => b.min_qty - a.min_qty);

  const matched = candidates[0];
  const resolvedPrice = matched ? matched.price : line.unitBasePrice;
  const tierLabel = matched ? (matched.label.trim() || 'Harga Grosir') : null;
  const lineGross = Math.round(line.qty * resolvedPrice);
  const clampedDisc = Math.min(Math.max(0, line.discountAmount), lineGross);
  return {
    resolvedPrice,
    tierLabel,
    lineGross,
    lineTotal: Math.max(0, lineGross - clampedDisc),
  };
}

function makeLineFromProduct(
  detail: ProductDetail,
  matchedUnit?: ProductUnit | null,
  initialQty = 1,
): CartLine {
  const unitName = matchedUnit ? matchedUnit.unit_name : detail.base_unit;
  const conversionFactor = matchedUnit ? matchedUnit.conversion_factor : 1;
  const unitBasePrice = matchedUnit ? matchedUnit.sell_price : detail.sell_price;
  return {
    key: `${detail.id}::${unitName.toLowerCase()}`,
    productId: detail.id,
    sku: detail.sku,
    name: detail.name,
    baseUnit: detail.base_unit,
    baseSellPrice: detail.sell_price,
    stockQty: detail.stock_qty,
    thumbUrl: resolveMediaUrl(detail.thumb_path || detail.image_path),
    unitName,
    conversionFactor,
    unitBasePrice,
    units: detail.units ?? [],
    priceTiers: detail.price_tiers ?? [],
    qty: initialQty,
    discountAmount: 0,
    notes: '',
    showNote: false,
    isBundle: Boolean(detail.is_bundle),
  };
}

function paymentMethodLabel(method: string): string {
  switch (method.toUpperCase()) {
    case 'CASH':
      return 'Tunai';
    case 'TRANSFER':
      return 'Transfer';
    case 'QRIS':
      return 'QRIS';
    case 'DEBT':
      return 'Kasbon';
    default:
      return method;
  }
}

function computeSmartCashAmounts(total: number): number[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const baseBills = [5000, 10000, 20000, 50000, 100000, 150000, 200000, 300000, 500000, 1000000];
  const roundedSteps = [5000, 10000, 20000, 50000, 100000].map(
    (step) => Math.ceil(total / step) * step,
  );
  const unique = Array.from(new Set([...baseBills, ...roundedSteps]))
    .filter((amt) => amt > total)
    .sort((a, b) => a - b);
  return unique.slice(0, 4);
}

function saleStatusBadge(
  status: string,
  debtAmount = 0,
): { label: string; tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral' } {
  switch (status.toUpperCase()) {
    case 'COMPLETED':
      return debtAmount > 0
        ? { label: 'Kasbon', tone: 'warning' }
        : { label: 'Lunas', tone: 'success' };
    case 'HOLD':
      return { label: 'Ditahan', tone: 'warning' };
    case 'VOID':
      return { label: 'Dibatalkan', tone: 'danger' };
    case 'PARTIAL_RETURN':
      return { label: 'Retur Sebagian', tone: 'info' };
    case 'RETURNED':
      return { label: 'Diretur Penuh', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

function buildShiftZReportHtml(shift: CashierShift, storeName: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const expected = shift.expected_cash ?? 0;
  const closing = shift.closing_cash ?? 0;
  const diff = shift.discrepancy ?? closing - expected;
  const diffText = diff === 0 ? 'PAS' : diff > 0 ? `+${formatRupiah(diff)} (Lebih)` : `${formatRupiah(diff)} (Kurang)`;
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>Laporan Z Shift Kasir</title>
<style>
  body { font-family: "Courier New", monospace; font-size: 12px; color: #000; width: 72mm; margin: 0 auto; padding: 6px; }
  h1 { font-size: 15px; text-align: center; margin: 0 0 2px; }
  .sub { text-align: center; font-size: 11px; margin-bottom: 8px; }
  .sep { border-top: 1px dashed #000; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; margin: 2px 0; }
  .bold { font-weight: bold; }
  .center { text-align: center; margin-top: 8px; font-size: 11px; }
</style>
</head>
<body>
  <h1>${esc(storeName)}</h1>
  <div class="sub">LAPORAN TUTUP SHIFT</div>
  <div class="sep"></div>
  <div class="row"><span>Kasir</span><span>${esc(shift.user_name)}</span></div>
  <div class="row"><span>Buka</span><span>${esc(formatDateTimeIndo(shift.opened_at))}</span></div>
  <div class="row"><span>Tutup</span><span>${esc(formatDateTimeIndo(shift.closed_at))}</span></div>
  <div class="sep"></div>
  <div class="row"><span>Total Nota</span><span>${shift.total_sales_count}</span></div>
  <div class="row"><span>Penjualan Total</span><span>${formatRupiah(shift.total_sales_amount)}</span></div>
  <div class="row"><span>Tunai</span><span>${formatRupiah(shift.total_cash_sales)}</span></div>
  <div class="row"><span>Non-Tunai</span><span>${formatRupiah(shift.total_non_cash_sales)}</span></div>
  <div class="row"><span>Kasbon</span><span>${formatRupiah(shift.total_debt_sales)}</span></div>
  <div class="row"><span>Retur</span><span>-${formatRupiah(shift.total_returns_amount)}</span></div>
  <div class="row"><span>Kas Masuk Lain</span><span>${formatRupiah(shift.total_cash_in)}</span></div>
  <div class="row"><span>Kas Keluar Lain</span><span>-${formatRupiah(shift.total_cash_out)}</span></div>
  <div class="sep"></div>
  <div class="row"><span>Modal Awal</span><span>${formatRupiah(shift.opening_cash)}</span></div>
  <div class="row bold"><span>Kas Seharusnya</span><span>${formatRupiah(expected)}</span></div>
  <div class="row bold"><span>Uang Fisik</span><span>${formatRupiah(closing)}</span></div>
  <div class="row bold"><span>Selisih Kas</span><span>${esc(diffText)}</span></div>
  ${shift.notes ? `<div class="sep"></div><div>Catatan: ${esc(shift.notes)}</div>` : ''}
  <div class="sep"></div>
  <div class="center">Dicetak dari SakuToko</div>
</body>
</html>`;
}

export default function PosPage({
  onNavigate,
}: {
  onNavigate?: (route: NavRoute, query?: string) => void;
}) {
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const storeFromApp = useAppStore((s) => s.store);
  const setStoreGlobal = useAppStore((s) => s.setStore);
  const activeShift = useAppStore((s) => s.activeShift);
  const setActiveShift = useAppStore((s) => s.setActiveShift);
  const addToast = useAppStore((s) => s.addToast);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  const posDraft = useAppStore((s) => s.posDraft);
  const setPosDraft = useAppStore((s) => s.setPosDraft);
  const resetPosDraft = useAppStore((s) => s.resetPosDraft);
  const isOwner = user?.role === 'OWNER';
  const isOwnerOrManager = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const wifiStatusQuery = useQuery({
    queryKey: ['wifi-status'],
    queryFn: () => api.wifi.status(),
    refetchInterval: 15_000,
    retry: false,
  });
  const connectedPhoneCount =
    wifiStatusQuery.data?.connected_clients ?? wifiStatusQuery.data?.connected_ws_clients ?? 0;

  const storeProfileQuery = useQuery({
    queryKey: ['store-profile'],
    queryFn: () => api.store.get(),
    staleTime: 60_000,
  });
  const store = storeProfileQuery.data ?? storeFromApp;
  useEffect(() => {
    if (storeProfileQuery.data) {
      setStoreGlobal(storeProfileQuery.data);
    }
  }, [storeProfileQuery.data, setStoreGlobal]);

  const bankAccountsQuery = useQuery({
    queryKey: ['bank-accounts'],
    queryFn: () => api.bankAccounts.list(false),
    staleTime: 60_000,
  });
  const activeBankAccounts = useMemo(() => bankAccountsQuery.data ?? [], [bankAccountsQuery.data]);
  const defaultBankAccountId = useMemo(
    () => activeBankAccounts.find((a) => a.is_default)?.id ?? activeBankAccounts[0]?.id ?? '',
    [activeBankAccounts],
  );
  const displayBankAccounts = useMemo(
    () =>
      activeBankAccounts.map((a) => ({
        id: a.id,
        bank_name: a.bank_name,
        account_number: a.account_number,
        account_holder: a.account_holder,
        notes: a.notes || undefined,
        is_default: a.is_default,
      })),
    [activeBankAccounts],
  );

  // Catalog & filter state
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [posSortBy, setPosSortBy] = useState('newest');
  const [page, setPage] = useState(1);
  const [mobilePane, setMobilePane] = useState<'catalog' | 'cart'>('catalog');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const detailCacheRef = useRef<Map<string, ProductDetail>>(new Map());

  // Persistent cart state (backed by Zustand + sessionStorage so switching menus never loses items)
  const cart = posDraft.cart;
  const selectedCustomerId = posDraft.selectedCustomerId;
  const cartDiscountType = posDraft.cartDiscountType;
  const cartDiscountValue = posDraft.cartDiscountValue;
  const applyTax = posDraft.applyTax ?? Boolean(store?.tax_enabled);
  const activeHoldId = posDraft.activeHoldId;
  const cartNotes = posDraft.cartNotes;

  const setCart = useCallback(
    (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
      setPosDraft((prev) => ({
        ...prev,
        cart: typeof updater === 'function' ? updater(prev.cart) : updater,
      }));
    },
    [setPosDraft],
  );
  const setSelectedCustomerId = useCallback(
    (val: string) => setPosDraft({ selectedCustomerId: val }),
    [setPosDraft],
  );
  const setCartDiscountType = useCallback(
    (val: DiscountType | ((prev: DiscountType) => DiscountType)) =>
      setPosDraft((prev) => ({
        ...prev,
        cartDiscountType: typeof val === 'function' ? val(prev.cartDiscountType) : val,
      })),
    [setPosDraft],
  );
  const setCartDiscountValue = useCallback(
    (val: number | ((prev: number) => number)) =>
      setPosDraft((prev) => ({
        ...prev,
        cartDiscountValue: typeof val === 'function' ? val(prev.cartDiscountValue) : val,
      })),
    [setPosDraft],
  );
  const setApplyTax = useCallback(
    (val: boolean | ((prev: boolean) => boolean)) =>
      setPosDraft((prev) => {
        const cur = prev.applyTax ?? Boolean(store?.tax_enabled);
        return { ...prev, applyTax: typeof val === 'function' ? val(cur) : val };
      }),
    [setPosDraft, store?.tax_enabled],
  );
  const setActiveHoldId = useCallback(
    (val: string | null) => setPosDraft({ activeHoldId: val }),
    [setPosDraft],
  );
  const setCartNotes = useCallback(
    (val: string) => setPosDraft({ cartNotes: val }),
    [setPosDraft],
  );

  // Modal states
  const [openShiftModal, setOpenShiftModal] = useState(false);
  const [proceedToCheckoutAfterShift, setProceedToCheckoutAfterShift] = useState(false);
  const [openingCashInput, setOpeningCashInput] = useState('200000');
  const [openingNotes, setOpeningNotes] = useState('');
  const [shiftSubmitting, setShiftSubmitting] = useState(false);

  const [closeShiftModal, setCloseShiftModal] = useState(false);
  const [closingCashInput, setClosingCashInput] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [closeShiftBackupChecked, setCloseShiftBackupChecked] = useState(false);
  const [lastClosedShift, setLastClosedShift] = useState<CashierShift | null>(null);
  const [lastClosedBackupFile, setLastClosedBackupFile] = useState<string | null>(null);
  const [downloadingCloseBackup, setDownloadingCloseBackup] = useState(false);

  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [splitMode, setSplitMode] = useState(false);
  const [singleMethod, setSingleMethod] = useState<PaymentMethod>('CASH');
  const [singleAmountInput, setSingleAmountInput] = useState('');
  const [singleRef, setSingleRef] = useState('');
  const [singleBankAccountId, setSingleBankAccountId] = useState('');
  const [checkoutSupervisorPin, setCheckoutSupervisorPin] = useState('');
  const [showCheckoutPinPad, setShowCheckoutPinPad] = useState(false);
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);
  const [qrisZoomOpen, setQrisZoomOpen] = useState(false);
  const [qrisZoomAmount, setQrisZoomAmount] = useState<number | null>(null);
  const [generatedQrisDataUrl, setGeneratedQrisDataUrl] = useState('');
  const [displayChooserOpen, setDisplayChooserOpen] = useState(false);
  const [displayInfo, setDisplayInfo] = useState<DisplayInfoResponse | null>(null);
  const [displayInfoLoading, setDisplayInfoLoading] = useState(false);
  const [displayInfoError, setDisplayInfoError] = useState<string | null>(null);
  const [displayQrUrl, setDisplayQrUrl] = useState('');
  const [displayUrlCopied, setDisplayUrlCopied] = useState(false);
  const [debtDueDate, setDebtDueDate] = useState('');
  const [splitPayments, setSplitPayments] = useState<PaymentDraft[]>([]);
  const [checkingOut, setCheckingOut] = useState(false);

  const [holdModalOpen, setHoldModalOpen] = useState(false);
  const [holdLabel, setHoldLabel] = useState('');
  const [holdNotes, setHoldNotes] = useState('');
  const [holding, setHolding] = useState(false);

  const [heldListOpen, setHeldListOpen] = useState(false);
  const [deleteHoldTarget, setDeleteHoldTarget] = useState<Sale | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyDateFrom, setHistoryDateFrom] = useState(() => toIsoDateInput());
  const [historyDateTo, setHistoryDateTo] = useState(() => toIsoDateInput());
  const [selectedHistorySaleId, setSelectedHistorySaleId] = useState<string | null>(null);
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

  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptSaleId, setReceiptSaleId] = useState<string | null>(null);
  const [receiptInvoiceNo, setReceiptInvoiceNo] = useState<string>('');
  const [receiptPaper, setReceiptPaper] = useState<'58mm' | '80mm'>(
    store?.receipt_paper_width === '58mm' ? '58mm' : '80mm',
  );
  const [receiptHtml, setReceiptHtml] = useState<string>('');
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [lastSaleChange, setLastSaleChange] = useState<number>(0);
  const [lastSalePoints, setLastSalePoints] = useState<{ earned: number; redeemed: number; discount: number } | null>(null);
  const [redeemPoints, setRedeemPoints] = useState<number>(0);
  const [waLoading, setWaLoading] = useState(false);

  const [customerQuickModal, setCustomerQuickModal] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerLimit, setNewCustomerLimit] = useState('500000');

  const [clearCartConfirm, setClearCartConfirm] = useState(false);
  const [scanFlash, setScanFlash] = useState<string | null>(null);
  const scanFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (scanFlashTimerRef.current) clearTimeout(scanFlashTimerRef.current);
    };
  }, []);

  // Reset redeemed points only when the selected customer actually changes
  const prevCustomerIdRef = useRef(selectedCustomerId);
  useEffect(() => {
    if (prevCustomerIdRef.current !== selectedCustomerId) {
      prevCustomerIdRef.current = selectedCustomerId;
      setRedeemPoints(0);
    }
  }, [selectedCustomerId]);

  // Sync store receipt paper width (only set tax default if user has not toggled it in current draft)
  useEffect(() => {
    if (store) {
      setReceiptPaper(store.receipt_paper_width === '58mm' ? '58mm' : '80mm');
    }
  }, [store?.receipt_paper_width]);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 180);
    return () => clearTimeout(t);
  }, [search]);

  // Fetch active shift
  const shiftQuery = useQuery({
    queryKey: ['active-shift'],
    queryFn: () => api.shifts.active(),
  });
  useEffect(() => {
    if (shiftQuery.data !== undefined) {
      setActiveShift(shiftQuery.data);
    }
  }, [shiftQuery.data, setActiveShift]);

  // Fetch categories
  const categoriesQuery = useQuery({
    queryKey: ['categories', false],
    queryFn: () => api.categories.list(false),
    staleTime: 60_000,
  });

  // Fetch products
  const productsQuery = useQuery({
    queryKey: ['pos-products', debouncedSearch, categoryId, posSortBy, page],
    queryFn: () =>
      api.products.list({
        search: debouncedSearch || undefined,
        category_id: categoryId || undefined,
        include_inactive: false,
        sort_by: posSortBy,
        page,
        page_size: 24,
      }),
    placeholderData: keepPreviousData,
  });

  // Fetch customers
  const customersQuery = useQuery({
    queryKey: ['customers', ''],
    queryFn: () => api.customers.list('', false),
    staleTime: 30_000,
  });

  // Fetch loyalty program settings
  const loyaltyQuery = useQuery({
    queryKey: ['loyalty-settings'],
    queryFn: () => api.store.getLoyaltySettings(),
    staleTime: 60_000,
  });

  // Fetch held sales
  const heldQuery = useQuery({
    queryKey: ['held-sales'],
    queryFn: () => api.sales.listHolds(),
    refetchInterval: 30_000,
  });

  // Topbar custom events & hash query actions (Shift & Held Orders)
  const openCloseShiftDialog = useCallback(
    (preferBackup = false) => {
      setLastClosedShift(null);
      setLastClosedBackupFile(null);
      setClosingCashInput('');
      setCloseShiftBackupChecked(preferBackup && user?.role === 'OWNER');
      setCloseShiftModal(true);
    },
    [user?.role],
  );

  const triggerOpenShiftDialog = useCallback(() => {
    const currentShift = useAppStore.getState().activeShift;
    if (currentShift) {
      openCloseShiftDialog(false);
    } else {
      setProceedToCheckoutAfterShift(false);
      setOpenShiftModal(true);
    }
  }, [openCloseShiftDialog]);

  useEffect(() => {
    const onOpenShift = () => triggerOpenShiftDialog();
    const onOpenHolds = () => setHeldListOpen(true);
    window.addEventListener('sakutoko:open-shift', onOpenShift);
    window.addEventListener('sakutoko:open-holds', onOpenHolds);

    const checkHashAction = () => {
      const qIdx = window.location.hash.indexOf('?');
      if (qIdx === -1) return;
      const action = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('action');
      if (action === 'shift') {
        triggerOpenShiftDialog();
        window.history.replaceState(null, '', '#/pos');
      } else if (action === 'holds') {
        setHeldListOpen(true);
        window.history.replaceState(null, '', '#/pos');
      }
    };
    checkHashAction();
    window.addEventListener('hashchange', checkHashAction);

    return () => {
      window.removeEventListener('sakutoko:open-shift', onOpenShift);
      window.removeEventListener('sakutoko:open-holds', onOpenHolds);
      window.removeEventListener('hashchange', checkHashAction);
    };
  }, [triggerOpenShiftDialog]);

  // Fetch sales history (supports custom date range, defaults to today)
  const historyQuery = useQuery({
    queryKey: ['pos-sales-history', historyDateFrom, historyDateTo],
    queryFn: () =>
      api.sales.list({
        date_from: historyDateFrom || undefined,
        date_to: historyDateTo || undefined,
        page_size: 60,
      }),
    enabled: historyOpen,
  });

  const historyDetailQuery = useQuery({
    queryKey: ['sale-detail', selectedHistorySaleId],
    queryFn: () => api.sales.get(selectedHistorySaleId!),
    enabled: Boolean(selectedHistorySaleId && historyOpen),
  });

  const selectedCustomer: Customer | undefined = useMemo(
    () => (customersQuery.data ?? []).find((c) => c.id === selectedCustomerId),
    [customersQuery.data, selectedCustomerId],
  );

  // Compute cart totals
  const cartSummary = useMemo(() => {
    let subtotal = 0;
    let itemDiscountTotal = 0;
    let totalItems = 0;
    const computedLines = cart.map((line) => {
      const calc = resolveCartLinePrice(line);
      subtotal += calc.lineGross;
      itemDiscountTotal += Math.min(Math.max(0, line.discountAmount), calc.lineGross);
      totalItems += line.qty;
      return { line, calc };
    });

    const afterItemDisc = Math.max(0, subtotal - itemDiscountTotal);
    const cartDiscountAmount =
      cartDiscountType === 'PERCENT'
        ? Math.min(afterItemDisc, Math.round((afterItemDisc * Math.max(0, Math.min(100, cartDiscountValue))) / 100))
        : Math.min(afterItemDisc, Math.max(0, Math.round(cartDiscountValue)));

    const afterCartDisc = Math.max(0, afterItemDisc - cartDiscountAmount);
    const taxPercent = applyTax ? (store?.tax_percent ?? 11) : 0;
    const taxAmount = applyTax ? Math.round((afterCartDisc * taxPercent) / 100) : 0;
    const grandTotal = afterCartDisc + taxAmount;

    return {
      computedLines,
      subtotal,
      itemDiscountTotal,
      cartDiscountAmount,
      afterCartDisc,
      taxPercent,
      taxAmount,
      grandTotal,
      totalItems,
    };
  }, [cart, cartDiscountType, cartDiscountValue, applyTax, store?.tax_percent]);

  // Live Customer Display sync (dual-monitor BroadcastChannel + WiFi tablet relay)
  const paidDisplayUntilRef = useRef<number>(0);
  const emitDisplaySnapshot = useCallback((snapshot: CustomerDisplaySnapshot) => {
    publishCustomerDisplay(snapshot);
    void api.wifi.publishDisplay(snapshot).catch(() => undefined);
  }, []);

  // Store QRIS image + fallback generated QR strictly from qris_text (never receipt_qr_text footer)
  const storeQrisImageUrl = resolveMediaUrl(store?.qris_image_path ?? null);
  const fallbackQrisText = store?.qris_text?.trim() ?? '';
  useEffect(() => {
    if (storeQrisImageUrl || !fallbackQrisText || (!checkoutOpen && !qrisZoomOpen)) {
      setGeneratedQrisDataUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(fallbackQrisText, { width: 320, margin: 2 })
      .then((url) => {
        if (active) setGeneratedQrisDataUrl(url);
      })
      .catch(() => {
        if (active) setGeneratedQrisDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [storeQrisImageUrl, fallbackQrisText, checkoutOpen, qrisZoomOpen]);

  const effectiveQrisSrc = storeQrisImageUrl || generatedQrisDataUrl || null;

  // Auto-select default store bank account when accounts load or current selection becomes invalid
  useEffect(() => {
    if (!activeBankAccounts.length) {
      if (singleBankAccountId) setSingleBankAccountId('');
      return;
    }
    if (!singleBankAccountId || !activeBankAccounts.some((a) => a.id === singleBankAccountId)) {
      setSingleBankAccountId(defaultBankAccountId);
    }
  }, [activeBankAccounts, defaultBankAccountId, singleBankAccountId]);

  const handleCopyBankNumber = useCallback(
    async (acc: StoreBankAccount) => {
      try {
        await navigator.clipboard.writeText(acc.account_number);
        setCopiedBankId(acc.id);
        setTimeout(() => setCopiedBankId((cur) => (cur === acc.id ? null : cur)), 1800);
        addToast({
          title: 'Nomor rekening disalin',
          description: `${acc.bank_name} ${acc.account_number}`,
          tone: 'info',
        });
      } catch {
        addToast({ title: 'Gagal menyalin nomor rekening', tone: 'warning' });
      }
    },
    [addToast],
  );

  const openPaymentSettings = useCallback(() => {
    try {
      window.sessionStorage.setItem('sakutoko-settings-tab', 'payment');
    } catch {
      // Ignore storage errors
    }
    setCheckoutOpen(false);
    setQrisZoomOpen(false);
    onNavigate?.('settings');
  }, [onNavigate]);

  // Add product detail to cart
  const addDetailToCart = useCallback(
    (detail: ProductDetail, matchedUnit?: ProductUnit | null, qtyToAdd = 1, source?: string) => {
      detailCacheRef.current.set(detail.id, detail);
      const unitName = matchedUnit ? matchedUnit.unit_name : detail.base_unit;
      const lineKey = `${detail.id}::${unitName.toLowerCase()}`;
      setCart((prev) => {
        const idx = prev.findIndex((item) => item.key === lineKey);
        if (idx >= 0) {
          const next = [...prev];
          const existing = next[idx];
          if (existing) {
            next[idx] = { ...existing, qty: Number((existing.qty + qtyToAdd).toFixed(3)) };
          }
          return next;
        }
        return [...prev, makeLineFromProduct(detail, matchedUnit, qtyToAdd)];
      });
      if (source) {
        setScanFlash(`${detail.name}${matchedUnit ? ` (${matchedUnit.unit_name})` : ''}`);
        if (scanFlashTimerRef.current) clearTimeout(scanFlashTimerRef.current);
        scanFlashTimerRef.current = setTimeout(() => setScanFlash(null), 2400);
        addToast({
          title: `Discan dari ${source}`,
          description: `${detail.name}${matchedUnit ? ` (${matchedUnit.unit_name})` : ''} masuk keranjang.`,
          tone: 'success',
          durationMs: 2600,
        });
      }
    },
    [addToast, setCart],
  );

  // Add product card click (loads full detail for multi-unit & price tiers)
  const handleAddProductCard = useCallback(
    async (p: Product) => {
      if (!p.is_active) {
        playBeep('error');
        addToast({ title: 'Barang nonaktif', description: p.name, tone: 'warning' });
        return;
      }
      playBeep('click');
      const cached = detailCacheRef.current.get(p.id);
      if (cached && cached.updated_at === p.updated_at) {
        addDetailToCart({ ...cached, stock_qty: p.stock_qty, sell_price: p.sell_price });
        return;
      }
      try {
        const detail = await api.products.get(p.id);
        addDetailToCart(detail);
      } catch (err) {
        playBeep('error');
        const msg = err instanceof ApiError ? err.message : 'Gagal memuat detail barang.';
        addToast({ title: 'Gagal menambahkan barang', description: msg, tone: 'error' });
      }
    },
    [addDetailToCart, addToast],
  );

  // Lookup barcode (USB/BT scanner, Enter in search, or WiFi phone)
  const lookupAndAddBarcode = useCallback(
    async (rawCode: string, sourceLabel: string) => {
      const code = rawCode.trim();
      if (!code) return;
      try {
        const res = await api.products.lookupBarcode(code);
        playBeep('scan');
        addDetailToCart(res.product, res.matched_unit, 1, sourceLabel);
      } catch (err) {
        playBeep('error');
        const msg =
          err instanceof ApiError ? err.message : `Barcode "${code}" tidak ditemukan di katalog.`;
        addToast({ title: 'Barcode tidak ditemukan', description: `${code}: ${msg}`, tone: 'warning' });
      }
    },
    [addDetailToCart, addToast],
  );

  // Live WiFi Phone Barcode Scanner listener
  const handleRealtime = useCallback(
    (ev: RealtimeEvent) => {
      if (ev.event === 'stock_updated' || ev.event === 'sale_created') {
        detailCacheRef.current.clear();
        return;
      }
      if (ev.event === 'held_sales_updated') {
        void queryClient.invalidateQueries({ queryKey: ['held-sales'] });
        return;
      }
      if (ev.event === 'barcode_scanned' && ev.barcode) {
        if (ev.mode === 'opname' || ev.mode === 'lookup') return;
        const deviceLabel = ev.device_name ? `HP ${ev.device_name}` : 'HP WiFi';
        const evProduct = ev.product as ProductDetail | undefined;
        if (evProduct && evProduct.id && evProduct.name) {
          playBeep('scan');
          addDetailToCart(evProduct, null, 1, deviceLabel);
        } else {
          void lookupAndAddBarcode(ev.barcode, deviceLabel);
        }
      }
    },
    [addDetailToCart, lookupAndAddBarcode, queryClient],
  );
  useRealtimeEvents(handleRealtime, { enabled: true });

  // Open Receipt Preview
  const openReceiptPreview = useCallback(
    async (saleId: string, invoiceNo: string, changeAmt = 0, points?: { earned: number; redeemed: number; discount: number } | null) => {
      setReceiptSaleId(saleId);
      setReceiptInvoiceNo(invoiceNo);
      setLastSaleChange(changeAmt);
      setLastSalePoints(points ?? null);
      setReceiptOpen(true);
      setReceiptLoading(true);
      try {
        const html = await api.printer.receiptHtml(saleId, receiptPaper);
        setReceiptHtml(html);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Gagal memuat pratinjau struk.';
        addToast({ title: 'Gagal memuat struk', description: msg, tone: 'error' });
        setReceiptHtml('');
      } finally {
        setReceiptLoading(false);
      }
    },
    [receiptPaper, addToast],
  );

  // Refresh receipt html when paper width toggles
  useEffect(() => {
    if (!receiptOpen || !receiptSaleId) return;
    let cancelled = false;
    setReceiptLoading(true);
    api.printer
      .receiptHtml(receiptSaleId, receiptPaper)
      .then((html) => {
        if (!cancelled) setReceiptHtml(html);
      })
      .catch(() => {
        if (!cancelled) setReceiptHtml('');
      })
      .finally(() => {
        if (!cancelled) setReceiptLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [receiptPaper, receiptOpen, receiptSaleId]);

  const loadDisplayChooserInfo = useCallback(async () => {
    setDisplayInfoLoading(true);
    setDisplayInfoError(null);
    try {
      const info = await api.wifi.displayInfo();
      setDisplayInfo(info);
    } catch (err) {
      setDisplayInfo(null);
      setDisplayInfoError(
        err instanceof ApiError
          ? err.message
          : 'Aktifkan server WiFi di menu Kasir HP (WiFi) untuk membuka Layar Pembeli di tablet atau HP.',
      );
    } finally {
      setDisplayInfoLoading(false);
    }
  }, []);

  const openDisplayChooser = useCallback(() => {
    setDisplayUrlCopied(false);
    setDisplayChooserOpen(true);
    void loadDisplayChooserInfo();
  }, [loadDisplayChooserInfo]);

  useEffect(() => {
    if (!displayChooserOpen || !displayInfo?.url) {
      setDisplayQrUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toString(displayInfo.url, {
      type: 'svg',
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((svg) => {
        if (!cancelled) {
          setDisplayQrUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (!cancelled) setDisplayQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [displayChooserOpen, displayInfo?.url]);

  const anyModalOpen =
    openShiftModal ||
    closeShiftModal ||
    checkoutOpen ||
    qrisZoomOpen ||
    displayChooserOpen ||
    holdModalOpen ||
    heldListOpen ||
    historyOpen ||
    Boolean(voidTarget) ||
    Boolean(returnTarget) ||
    receiptOpen ||
    customerQuickModal ||
    clearCartConfirm ||
    Boolean(deleteHoldTarget);

  const initAndOpenCheckoutModal = useCallback(() => {
    setSplitMode(false);
    setSingleMethod('CASH');
    setRedeemPoints(0);
    setSingleAmountInput(String(cartSummary.grandTotal));
    setSingleRef('');
    setCheckoutSupervisorPin('');
    setShowCheckoutPinPad(false);
    setSingleBankAccountId(defaultBankAccountId);
    const d = new Date();
    d.setDate(d.getDate() + 14);
    setDebtDueDate(toIsoDateInput(d));
    setSplitPayments([
      {
        id: 'p-1',
        method: 'CASH',
        amount: cartSummary.grandTotal,
        reference: '',
      },
    ]);
    setCheckoutOpen(true);
  }, [cartSummary.grandTotal, defaultBankAccountId]);

  const openCheckoutDialog = useCallback(() => {
    if (cart.length === 0) {
      addToast({ title: 'Keranjang masih kosong', description: 'Pilih atau scan barang terlebih dahulu.', tone: 'warning' });
      return;
    }
    if (!activeShift) {
      addToast({ title: 'Shift kasir belum dibuka', description: 'Buka shift terlebih dahulu, lalu pembayaran akan terbuka otomatis.', tone: 'warning' });
      setProceedToCheckoutAfterShift(true);
      setOpenShiftModal(true);
      return;
    }
    initAndOpenCheckoutModal();
  }, [cart.length, activeShift, addToast, initAndOpenCheckoutModal]);

  const handleReprintLast = useCallback(async () => {
    if (lastSaleId) {
      await openReceiptPreview(lastSaleId, receiptInvoiceNo || 'Terakhir', 0);
      return;
    }
    try {
      const res = await api.sales.list({ page: 1, page_size: 1 });
      const latest = res.items[0];
      if (!latest) {
        addToast({ title: 'Belum ada transaksi', description: 'Belum ditemukan struk untuk dicetak ulang.', tone: 'info' });
        return;
      }
      setLastSaleId(latest.id);
      await openReceiptPreview(latest.id, latest.invoice_no, 0);
    } catch {
      addToast({ title: 'Gagal mengambil transaksi terakhir', tone: 'error' });
    }
  }, [lastSaleId, receiptInvoiceNo, openReceiptPreview, addToast]);

  // Global keyboard shortcuts + USB/BT Barcode HID burst listener
  useEffect(() => {
    let buffer = '';
    let firstKeyTime = 0;
    let lastKeyTime = 0;
    let maxGap = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      // F1 is handled globally by AppShell toggle so pressing F1 opens AND closes cleanly
      if (e.key === 'F2') {
        if (anyModalOpen) return;
        e.preventDefault();
        setMobilePane('catalog');
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === 'F4') {
        if (anyModalOpen) return;
        e.preventDefault();
        if (cart.length > 0) setHoldModalOpen(true);
        else addToast({ title: 'Keranjang kosong', description: 'Tidak ada item untuk ditahan.', tone: 'info' });
        return;
      }
      if (e.key === 'F6') {
        if (anyModalOpen) return;
        e.preventDefault();
        setHeldListOpen(true);
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        if (!anyModalOpen) openCheckoutDialog();
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        if (!anyModalOpen) void handleReprintLast();
        return;
      }

      // Skip HID burst detection while a modal is open (e.g., PIN pad, checkout inputs)
      if (anyModalOpen) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'Shift' || e.key === 'CapsLock') return;

      const activeEl = document.activeElement as HTMLElement | null;
      const isSearchFocused = activeEl === searchInputRef.current;
      const isEditable =
        !isSearchFocused &&
        Boolean(
          activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              activeEl.tagName === 'SELECT' ||
              activeEl.isContentEditable),
        );
      if (isEditable) return;

      const now = performance.now();
      if (e.key === 'Enter') {
        const avgGap = buffer.length > 1 ? (lastKeyTime - firstKeyTime) / (buffer.length - 1) : 999;
        if (buffer.length >= 4 && maxGap <= 130 && avgGap <= 80 && !isSearchFocused) {
          e.preventDefault();
          const code = buffer;
          buffer = '';
          maxGap = 0;
          void lookupAndAddBarcode(code, 'Scanner USB/BT');
        } else {
          buffer = '';
          maxGap = 0;
        }
        return;
      }

      if (e.key.length === 1) {
        const gap = lastKeyTime > 0 ? now - lastKeyTime : 0;
        if (gap > 140 || buffer.length === 0) {
          buffer = e.key;
          firstKeyTime = now;
          maxGap = 0;
        } else {
          buffer += e.key;
          if (gap > maxGap) maxGap = gap;
        }
        lastKeyTime = now;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anyModalOpen, cart.length, addToast, lookupAndAddBarcode, openCheckoutDialog, handleReprintLast]);

  // Cart manipulation helpers
  const updateLineQty = (key: string, nextQty: number) => {
    const clean = Math.max(0, Number(nextQty.toFixed(3)));
    if (clean <= 0) {
      setCart((prev) => prev.filter((item) => item.key !== key));
      return;
    }
    setCart((prev) => prev.map((item) => (item.key === key ? { ...item, qty: clean } : item)));
  };

  const changeLineUnit = (key: string, nextUnitName: string) => {
    setCart((prev) => {
      const target = prev.find((i) => i.key === key);
      if (!target) return prev;
      const isBase = nextUnitName.toLowerCase() === target.baseUnit.toLowerCase();
      const matched = isBase
        ? null
        : target.units.find((u) => u.unit_name.toLowerCase() === nextUnitName.toLowerCase()) ?? null;
      const unitBasePrice = matched ? matched.sell_price : target.baseSellPrice;
      const conversionFactor = matched ? matched.conversion_factor : 1;
      const newKey = `${target.productId}::${nextUnitName.toLowerCase()}`;
      const existingIdx = prev.findIndex((i) => i.key === newKey && i.key !== key);
      if (existingIdx >= 0) {
        return prev
          .filter((i) => i.key !== key)
          .map((i) => (i.key === newKey ? { ...i, qty: Number((i.qty + target.qty).toFixed(3)) } : i));
      }
      return prev.map((i) =>
        i.key === key
          ? { ...i, key: newKey, unitName: nextUnitName, unitBasePrice, conversionFactor }
          : i,
      );
    });
  };

  const updateLineDiscount = (key: string, amount: number) => {
    setCart((prev) =>
      prev.map((item) => (item.key === key ? { ...item, discountAmount: Math.max(0, Math.round(amount)) } : item)),
    );
  };

  const updateLineNote = (key: string, notes: string) => {
    setCart((prev) => prev.map((item) => (item.key === key ? { ...item, notes } : item)));
  };

  const toggleLineNote = (key: string) => {
    setCart((prev) => prev.map((item) => (item.key === key ? { ...item, showNote: !item.showNote } : item)));
  };

  const removeLine = (key: string) => {
    setCart((prev) => prev.filter((item) => item.key !== key));
  };

  const resetCart = () => {
    resetPosDraft(Boolean(store?.tax_enabled));
  };

  // Search Enter triggers barcode lookup or adds exact single match (avoids stale debounced list race)
  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    if (!q) return;
    try {
      const res = await api.products.lookupBarcode(q);
      playBeep('scan');
      addDetailToCart(res.product, res.matched_unit);
      setSearch('');
      setDebouncedSearch('');
      return;
    } catch {
      const isListSynced = debouncedSearch.toLowerCase() === q.toLowerCase();
      let list = isListSynced ? (productsQuery.data?.items ?? []) : [];
      if (!isListSynced) {
        try {
          const fresh = await api.products.list({
            search: q,
            category_id: categoryId || undefined,
            include_inactive: false,
            page: 1,
            page_size: 2,
          });
          list = fresh.items;
        } catch {
          list = [];
        }
      }
      if (list.length === 1 && list[0]) {
        await handleAddProductCard(list[0]);
        setSearch('');
        setDebouncedSearch('');
      } else if (list.length === 0) {
        playBeep('error');
        addToast({
          title: 'Barang tidak ditemukan',
          description: `Tidak ada barang atau barcode yang cocok dengan "${q}".`,
          tone: 'warning',
          durationMs: 2400,
        });
      } else {
        addToast({
          title: 'Pilih barang dari daftar',
          description: `Ditemukan beberapa barang untuk "${q}".`,
          tone: 'info',
          durationMs: 2200,
        });
      }
    }
  };

  // Loyalty point redemption calculation (matches backend sales.rs: points applied before tax)
  const loyaltyCalc = useMemo(() => {
    const cfg = loyaltyQuery.data;
    const enabled = Boolean(cfg?.enabled && cfg.point_value_rp > 0);
    const available = selectedCustomer?.points ?? 0;
    const maxRedeem =
      enabled && selectedCustomer
        ? Math.min(available, Math.floor(cartSummary.afterCartDisc / (cfg?.point_value_rp ?? 1)))
        : 0;
    const appliedPoints = Math.min(Math.max(0, Math.floor(redeemPoints)), maxRedeem);
    const discountAmount = enabled
      ? Math.min(cartSummary.afterCartDisc, appliedPoints * (cfg?.point_value_rp ?? 0))
      : 0;
    const taxableBase = Math.max(0, cartSummary.afterCartDisc - discountAmount);
    const taxAmount = applyTax ? Math.round((taxableBase * cartSummary.taxPercent) / 100) : 0;
    const netPayable = taxableBase + taxAmount;
    const estEarned =
      enabled && (cfg?.earn_per_rp ?? 0) > 0 ? Math.floor(netPayable / (cfg?.earn_per_rp ?? 1)) : 0;
    return {
      enabled,
      available,
      maxRedeem,
      appliedPoints,
      discountAmount,
      taxAmount,
      netPayable,
      estEarned,
      pointValueRp: cfg?.point_value_rp ?? 0,
      earnPerRp: cfg?.earn_per_rp ?? 0,
    };
  }, [loyaltyQuery.data, selectedCustomer, cartSummary.afterCartDisc, cartSummary.taxPercent, applyTax, redeemPoints]);

  // Checkout payment calculations
  const checkoutCalc = useMemo(() => {
    const total = loyaltyCalc.netPayable;
    const payments: CheckoutPaymentInput[] = splitMode
      ? splitPayments
          .filter((p) => p.amount > 0)
          .map((p) => ({
            method: p.method,
            amount: Math.round(p.amount),
            reference: p.reference.trim() || undefined,
            bank_account_id: p.method === 'TRANSFER' ? p.bankAccountId || null : null,
          }))
      : [
          {
            method: singleMethod,
            amount: singleMethod === 'CASH' ? parseCurrencyInput(singleAmountInput) : total,
            reference: singleRef.trim() || undefined,
            bank_account_id: singleMethod === 'TRANSFER' ? singleBankAccountId || null : null,
          },
        ];

    const paidTotal = payments.reduce((acc, p) => acc + Math.max(0, p.amount), 0);
    const cashPaid = payments.filter((p) => p.method === 'CASH').reduce((acc, p) => acc + p.amount, 0);
    const debtAdded = payments.filter((p) => p.method === 'DEBT').reduce((acc, p) => acc + p.amount, 0);
    const nonCashNonDebt = payments
      .filter((p) => p.method === 'TRANSFER' || p.method === 'QRIS')
      .reduce((acc, p) => acc + p.amount, 0);

    const remaining = Math.max(0, total - paidTotal);
    const overpaid = Math.max(0, paidTotal - total);
    const changeAmount = Math.min(overpaid, cashPaid);
    const hasDebt = debtAdded > 0;
    const projectedCustomerDebt = (selectedCustomer?.total_debt ?? 0) + debtAdded;
    const exceedsCreditLimit =
      hasDebt &&
      selectedCustomer &&
      selectedCustomer.credit_limit > 0 &&
      projectedCustomerDebt > selectedCustomer.credit_limit;

    return {
      payments,
      paidTotal,
      cashPaid,
      debtAdded,
      nonCashNonDebt,
      remaining,
      changeAmount,
      hasDebt,
      projectedCustomerDebt,
      exceedsCreditLimit,
    };
  }, [
    loyaltyCalc.netPayable,
    splitMode,
    splitPayments,
    singleMethod,
    singleAmountInput,
    singleRef,
    singleBankAccountId,
    selectedCustomer,
  ]);

  // Active checkout payment preview synced to Customer Display (Layar Pembeli)
  const activeDisplayPayment = useMemo(() => {
    if (!checkoutOpen) return null;
    if (!splitMode) {
      if (singleMethod === 'QRIS' || singleMethod === 'TRANSFER') {
        return {
          method: singleMethod,
          bankAccountId: singleMethod === 'TRANSFER' ? singleBankAccountId || null : null,
          payableAmount: loyaltyCalc.netPayable,
        };
      }
      return null;
    }
    const nonCashRow = splitPayments.find(
      (p) => (p.method === 'QRIS' || p.method === 'TRANSFER') && p.amount > 0,
    );
    if (!nonCashRow) return null;
    return {
      method: nonCashRow.method,
      bankAccountId: nonCashRow.method === 'TRANSFER' ? nonCashRow.bankAccountId || null : null,
      payableAmount: Math.round(nonCashRow.amount) || loyaltyCalc.netPayable,
    };
  }, [checkoutOpen, splitMode, singleMethod, singleBankAccountId, splitPayments, loyaltyCalc.netPayable]);

  useEffect(() => {
    if (cartSummary.computedLines.length === 0 && Date.now() < paidDisplayUntilRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      if (cartSummary.computedLines.length === 0) {
        emitDisplaySnapshot(
          createIdleDisplaySnapshot({
            store_name: store?.name,
            store_tagline: store?.tagline,
            storeTagline: store?.tagline,
            store_logo_path: store?.logo_path,
            logoPath: store?.logo_path ?? null,
            qris_text: store?.qris_text,
            qrisText: store?.qris_text ?? null,
            qrisImagePath: store?.qris_image_path ?? null,
            bankAccounts: displayBankAccounts,
            activePayment: null,
            cashier_name: user?.full_name,
          }),
        );
        return;
      }
      paidDisplayUntilRef.current = 0;
      emitDisplaySnapshot({
        mode: 'cart',
        store_name: store?.name,
        store_tagline: store?.tagline,
        storeTagline: store?.tagline,
        store_logo_path: store?.logo_path,
        logoPath: store?.logo_path ?? null,
        qris_text: store?.qris_text,
        qrisText: store?.qris_text ?? null,
        qrisImagePath: store?.qris_image_path ?? null,
        bankAccounts: displayBankAccounts,
        activePayment: activeDisplayPayment,
        cashier_name: user?.full_name,
        customer_name: selectedCustomer?.name ?? null,
        customer_points: selectedCustomer?.points ?? null,
        items: cartSummary.computedLines.map(({ line, calc }) => ({
          name: line.name,
          unit_name: line.unitName,
          qty: line.qty,
          unit_price: calc.resolvedPrice,
          discount_amount: line.discountAmount > 0 ? line.discountAmount : undefined,
          line_total: calc.lineTotal,
          tier_applied: calc.tierLabel,
        })),
        subtotal: cartSummary.subtotal,
        discount_total: cartSummary.itemDiscountTotal + cartSummary.cartDiscountAmount + loyaltyCalc.discountAmount,
        tax_amount: loyaltyCalc.taxAmount,
        grand_total: loyaltyCalc.netPayable,
        updated_at: new Date().toISOString(),
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [
    cartSummary,
    loyaltyCalc.discountAmount,
    loyaltyCalc.taxAmount,
    loyaltyCalc.netPayable,
    activeDisplayPayment,
    displayBankAccounts,
    emitDisplaySnapshot,
    store?.name,
    store?.tagline,
    store?.logo_path,
    store?.qris_image_path,
    store?.qris_text,
    user?.full_name,
    selectedCustomer?.name,
    selectedCustomer?.points,
  ]);

  const hasAnyDiscount =
    cartSummary.itemDiscountTotal > 0 || cartSummary.cartDiscountAmount > 0;
  const needsDiscountSupervisorPin = user?.role === 'CASHIER' && hasAnyDiscount;
  const smartCashButtons = useMemo(
    () => computeSmartCashAmounts(loyaltyCalc.netPayable),
    [loyaltyCalc.netPayable],
  );
  const isPureDebtCheckout =
    (!splitMode && singleMethod === 'DEBT') ||
    (checkoutCalc.hasDebt && checkoutCalc.debtAdded === checkoutCalc.paidTotal);

  const handleCheckoutSubmit = async (pinOverride?: string) => {
    if (cart.length === 0) return;
    const effectiveSupervisorPin = (pinOverride ?? checkoutSupervisorPin).trim();
    if (checkoutCalc.remaining > 0) {
      playBeep('error');
      addToast({
        title: 'Pembayaran belum cukup',
        description: `Masih kurang ${formatRupiah(checkoutCalc.remaining)}.`,
        tone: 'warning',
      });
      return;
    }
    if (checkoutCalc.hasDebt && !selectedCustomerId) {
      playBeep('error');
      addToast({
        title: 'Pilih pelanggan untuk kasbon',
        description: 'Transaksi piutang/kasbon wajib terhubung ke data pelanggan.',
        tone: 'warning',
      });
      return;
    }
    if (needsDiscountSupervisorPin && effectiveSupervisorPin.length < 4) {
      playBeep('error');
      addToast({
        title: 'Butuh PIN Pemilik / Manajer',
        description: 'Kasir wajib memasukkan PIN Pemilik atau Manajer untuk transaksi dengan diskon.',
        tone: 'warning',
      });
      return;
    }

    const items: CheckoutItemInput[] = cart.map((line) => ({
      product_id: line.productId,
      unit_name: line.unitName,
      qty: line.qty,
      discount_amount: line.discountAmount > 0 ? line.discountAmount : undefined,
      notes: line.notes.trim() || undefined,
    }));

    setCheckingOut(true);
    try {
      const detail = await api.sales.checkout({
        items,
        payments: checkoutCalc.payments,
        customer_id: selectedCustomerId || null,
        cart_discount_type: cartDiscountValue > 0 ? cartDiscountType : undefined,
        cart_discount_value: cartDiscountValue > 0 ? cartDiscountValue : undefined,
        apply_tax: applyTax,
        tax_percent: applyTax ? (store?.tax_percent ?? 11) : 0,
        due_date: checkoutCalc.hasDebt && debtDueDate ? debtDueDate : null,
        hold_sale_id: activeHoldId,
        notes: cartNotes.trim() || undefined,
        redeem_points: loyaltyCalc.appliedPoints > 0 ? loyaltyCalc.appliedPoints : undefined,
        supervisor_pin: needsDiscountSupervisorPin ? effectiveSupervisorPin : undefined,
      });

      const earned = detail.sale.points_earned ?? 0;
      const redeemed = detail.sale.points_redeemed ?? 0;
      const ptsDisc = detail.sale.points_discount_amount ?? 0;
      setLastSalePoints(
        earned > 0 || redeemed > 0 ? { earned, redeemed, discount: ptsDisc } : null,
      );

      playBeep('success');
      paidDisplayUntilRef.current = Date.now() + 12_000;
      emitDisplaySnapshot({
        mode: 'paid',
        store_name: store?.name,
        store_tagline: store?.tagline,
        storeTagline: store?.tagline,
        store_logo_path: store?.logo_path,
        logoPath: store?.logo_path ?? null,
        qris_text: store?.qris_text,
        qrisText: store?.qris_text ?? null,
        qrisImagePath: store?.qris_image_path ?? null,
        bankAccounts: displayBankAccounts,
        activePayment: null,
        cashier_name: user?.full_name,
        customer_name: detail.sale.customer_name || null,
        customer_points: selectedCustomer
          ? Math.max(0, (selectedCustomer.points ?? 0) - redeemed + earned)
          : null,
        items: detail.items.map((it) => ({
          name: it.product_name,
          unit_name: it.unit_name,
          qty: it.qty,
          unit_price: it.unit_price,
          discount_amount: it.discount_amount > 0 ? it.discount_amount : undefined,
          line_total: it.line_total,
          tier_applied: it.tier_applied,
        })),
        subtotal: detail.sale.subtotal,
        discount_total:
          detail.sale.item_discount_total + detail.sale.cart_discount_amount + ptsDisc,
        tax_amount: detail.sale.tax_amount,
        grand_total: detail.sale.grand_total,
        paid_total: detail.sale.paid_total,
        change_amount: detail.sale.change_amount,
        invoice_no: detail.sale.invoice_no,
        updated_at: new Date().toISOString(),
      });
      setTimeout(() => {
        if (Date.now() >= paidDisplayUntilRef.current && paidDisplayUntilRef.current > 0) {
          paidDisplayUntilRef.current = 0;
          emitDisplaySnapshot(
            createIdleDisplaySnapshot({
              store_name: store?.name,
              store_tagline: store?.tagline,
              storeTagline: store?.tagline,
              store_logo_path: store?.logo_path,
              logoPath: store?.logo_path ?? null,
              qris_text: store?.qris_text,
              qrisText: store?.qris_text ?? null,
              qrisImagePath: store?.qris_image_path ?? null,
              bankAccounts: displayBankAccounts,
              activePayment: null,
              cashier_name: user?.full_name,
            }),
          );
        }
      }, 12_200);

      setCheckoutOpen(false);
      setCheckoutSupervisorPin('');
      setRedeemPoints(0);
      resetCart();
      detailCacheRef.current.clear();
      setLastSaleId(detail.sale.id);
      setMobilePane('catalog');

      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['held-sales'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });

      addToast({
        title: `Transaksi ${detail.sale.invoice_no} berhasil!`,
        description: [
          detail.sale.change_amount > 0
            ? `Kembalian: ${formatRupiah(detail.sale.change_amount)}`
            : `Total: ${formatRupiah(detail.sale.grand_total)}`,
          earned > 0 ? `+${earned} poin member` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        tone: 'success',
      });

      await openReceiptPreview(
        detail.sale.id,
        detail.sale.invoice_no,
        detail.sale.change_amount,
        earned > 0 || redeemed > 0 ? { earned, redeemed, discount: ptsDisc } : null,
      );
    } catch (err) {
      playBeep('error');
      const msg = err instanceof ApiError ? err.message : 'Transaksi gagal diproses.';
      addToast({ title: 'Pembayaran gagal', description: msg, tone: 'error' });
    } finally {
      setCheckingOut(false);
    }
  };

  // Shift handlers
  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    const cash = parseCurrencyInput(openingCashInput);
    if (cash < 0) return;
    setShiftSubmitting(true);
    try {
      const shift = await api.shifts.open({ opening_cash: cash, notes: openingNotes.trim() || undefined });
      setActiveShift(shift);
      setOpenShiftModal(false);
      setOpeningNotes('');
      playBeep('success');
      addToast({
        title: 'Shift kasir dibuka',
        description: `Modal awal ${formatRupiah(shift.opening_cash)} siap digunakan.`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      if (proceedToCheckoutAfterShift && cart.length > 0) {
        setProceedToCheckoutAfterShift(false);
        initAndOpenCheckoutModal();
      } else {
        setProceedToCheckoutAfterShift(false);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal membuka shift.';
      addToast({ title: 'Gagal membuka shift', description: msg, tone: 'error' });
    } finally {
      setShiftSubmitting(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    if (closingCashInput.trim() === '') {
      addToast({
        title: 'Masukkan uang fisik di laci',
        description: 'Hitung uang tunai aktual di laci kasir terlebih dahulu.',
        tone: 'warning',
      });
      return;
    }
    const physical = parseCurrencyInput(closingCashInput);
    setShiftSubmitting(true);
    try {
      const closed = await api.shifts.close(activeShift.id, {
        closing_cash: physical,
        notes: closingNotes.trim() || undefined,
      });
      let createdBackupName: string | null = null;
      if (closeShiftBackupChecked && user?.role === 'OWNER') {
        try {
          const bk = await api.backups.create('Backup tutup toko');
          createdBackupName = bk.file_name;
        } catch {
          addToast({
            title: 'Shift ditutup, backup gagal otomatis',
            description: 'Anda tetap bisa membuat backup dari Pengaturan > Backup & Pulihkan.',
            tone: 'warning',
          });
        }
      }
      setLastClosedShift(closed);
      setLastClosedBackupFile(createdBackupName);
      setActiveShift(null);
      setClosingNotes('');
      playBeep('success');
      addToast({
        title: createdBackupName ? 'Toko ditutup & backup tersimpan' : 'Shift kasir ditutup',
        description: createdBackupName
          ? `Selisih kas: ${formatRupiah(closed.discrepancy ?? 0)} · File: ${createdBackupName}`
          : `Selisih kas: ${formatRupiah(closed.discrepancy ?? 0)}`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menutup shift.';
      addToast({ title: 'Gagal menutup shift', description: msg, tone: 'error' });
    } finally {
      setShiftSubmitting(false);
    }
  };

  const handleDownloadClosedBackup = async () => {
    if (!lastClosedBackupFile) return;
    setDownloadingCloseBackup(true);
    try {
      const blob = await api.backups.download(lastClosedBackupFile);
      downloadBlob(blob, lastClosedBackupFile);
      addToast({ title: 'Backup diunduh', description: lastClosedBackupFile, tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh backup',
        description: err instanceof ApiError ? err.message : 'Coba unduh dari menu Pengaturan.',
        tone: 'error',
      });
    } finally {
      setDownloadingCloseBackup(false);
    }
  };

  // Hold handlers
  const handleHoldSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) return;
    const previousHoldId = activeHoldId;
    setHolding(true);
    try {
      await api.sales.hold({
        items: cart.map((l) => ({
          product_id: l.productId,
          unit_name: l.unitName,
          qty: l.qty,
          discount_amount: l.discountAmount > 0 ? l.discountAmount : undefined,
          notes: l.notes.trim() || undefined,
        })),
        customer_id: selectedCustomerId || null,
        hold_label: holdLabel.trim() || undefined,
        cart_discount_type: cartDiscountValue > 0 ? cartDiscountType : undefined,
        cart_discount_value: cartDiscountValue > 0 ? cartDiscountValue : undefined,
        notes: holdNotes.trim() || undefined,
      });
      if (previousHoldId) {
        await api.sales.deleteHold(previousHoldId).catch(() => undefined);
      }
      resetCart();
      setHoldLabel('');
      setHoldNotes('');
      setHoldModalOpen(false);
      playBeep('success');
      addToast({ title: 'Pesanan ditahan', description: 'Bisa dipanggil kembali kapan saja lewat tombol Tertahan (F6).', tone: 'info' });
      void queryClient.invalidateQueries({ queryKey: ['held-sales'] });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menahan pesanan.';
      addToast({ title: 'Gagal menahan pesanan', description: msg, tone: 'error' });
    } finally {
      setHolding(false);
    }
  };

  const handleRecallHold = async (sale: Sale) => {
    try {
      const detail = await api.sales.get(sale.id);
      const nextCart: CartLine[] = [];
      for (const item of detail.items) {
        let prodDetail = detailCacheRef.current.get(item.product_id);
        if (!prodDetail) {
          try {
            prodDetail = await api.products.get(item.product_id);
            detailCacheRef.current.set(item.product_id, prodDetail);
          } catch {
            // Fallback minimal line if product was deleted
          }
        }
        const matchedUnit = prodDetail?.units.find(
          (u) => u.unit_name.toLowerCase() === item.unit_name.toLowerCase(),
        );
        nextCart.push({
          key: `${item.product_id}::${item.unit_name.toLowerCase()}`,
          productId: item.product_id,
          sku: item.product_sku,
          name: item.product_name,
          baseUnit: prodDetail?.base_unit ?? item.unit_name,
          baseSellPrice: prodDetail?.sell_price ?? item.unit_price,
          stockQty: prodDetail?.stock_qty ?? 0,
          thumbUrl: resolveMediaUrl(prodDetail?.thumb_path || prodDetail?.image_path),
          unitName: item.unit_name,
          conversionFactor: item.conversion_factor,
          unitBasePrice: matchedUnit ? matchedUnit.sell_price : prodDetail?.sell_price ?? item.unit_price,
          units: prodDetail?.units ?? [],
          priceTiers: prodDetail?.price_tiers ?? [],
          qty: item.qty,
          discountAmount: item.discount_amount,
          notes: item.notes,
          showNote: Boolean(item.notes),
          isBundle: Boolean(prodDetail?.is_bundle),
        });
      }
      setCart(nextCart);
      setSelectedCustomerId(detail.sale.customer_id ?? '');
      setCartDiscountType(detail.sale.cart_discount_type === 'PERCENT' ? 'PERCENT' : 'AMOUNT');
      setCartDiscountValue(detail.sale.cart_discount_value);
      if (detail.sale.tax_percent > 0) setApplyTax(true);
      setCartNotes(detail.sale.notes);
      setActiveHoldId(detail.sale.id);
      setHeldListOpen(false);
      setMobilePane('cart');
      addToast({ title: 'Pesanan dipanggil', description: sale.hold_label || sale.invoice_no, tone: 'success' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal memuat pesanan tertahan.';
      addToast({ title: 'Gagal memanggil pesanan tertahan', description: msg, tone: 'error' });
    }
  };

  const handleConfirmDeleteHold = async () => {
    if (!deleteHoldTarget) return;
    try {
      await api.sales.deleteHold(deleteHoldTarget.id);
      setDeleteHoldTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['held-sales'] });
      addToast({ title: 'Pesanan tertahan dihapus', tone: 'info' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menghapus pesanan tertahan.';
      addToast({ title: 'Gagal menghapus pesanan tertahan', description: msg, tone: 'error' });
    }
  };

  // Void & Return handlers
  const handleVoidSubmit = async () => {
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
      await api.sales.void(voidTarget.sale.id, {
        reason: voidReason.trim(),
        supervisor_pin: voidPin.trim(),
      });
      setVoidTarget(null);
      setVoidReason('');
      setVoidPin('');
      detailCacheRef.current.clear();
      playBeep('success');
      addToast({ title: 'Transaksi berhasil dibatalkan', description: 'Stok telah dikembalikan otomatis.', tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['pos-sales-history'] });
      void queryClient.invalidateQueries({ queryKey: ['sale-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
    } catch (err) {
      playBeep('error');
      setVoidError(err instanceof ApiError ? err.message : 'Gagal membatalkan transaksi.');
    } finally {
      setVoiding(false);
    }
  };

  const openReturnDialog = (detail: SaleDetail) => {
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

  const handleReturnSubmit = async () => {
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
      setReturnTarget(null);
      setReturnPin('');
      detailCacheRef.current.clear();
      playBeep('success');
      addToast({ title: 'Retur penjualan berhasil', description: 'Saldo & stok telah diperbarui.', tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['pos-sales-history'] });
      void queryClient.invalidateQueries({ queryKey: ['sale-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    } catch (err) {
      playBeep('error');
      setReturnError(err instanceof ApiError ? err.message : 'Gagal memproses retur.');
    } finally {
      setReturning(false);
    }
  };

  // ESC/POS & A4 Print handlers
  const handleSendEscpos = async () => {
    if (!receiptSaleId) return;
    try {
      if (isTauri()) {
        const res = await api.printer.printEscpos(receiptSaleId, Boolean(store?.open_cash_drawer));
        addToast({
          title: 'Dikirim ke printer thermal',
          description: res.message || `${res.bytes_len ?? 0} byte ESC/POS dikirim.`,
          tone: 'success',
        });
      } else {
        const blob = await api.printer.getEscposBytes(receiptSaleId);
        downloadBlob(blob, `struk-${receiptInvoiceNo || receiptSaleId}.bin`);
        addToast({
          title: 'File struk printer thermal diunduh',
          description: 'Untuk cetak USB langsung tanpa unduh file, jalankan lewat aplikasi desktop SakuToko.',
          tone: 'info',
        });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal mengirim perintah ESC/POS.';
      addToast({ title: 'ESC/POS gagal', description: msg, tone: 'error' });
    }
  };

  const handlePrintA4 = async (saleId: string) => {
    try {
      const html = await api.printer.invoiceA4Html(saleId);
      printHtmlDocument(html, 'a4');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal memuat nota A4.';
      addToast({ title: 'Gagal cetak nota A4', description: msg, tone: 'error' });
    }
  };

  const handleWhatsappReceipt = async (saleId: string, copyOnly = false) => {
    setWaLoading(true);
    try {
      const res = await api.printer.whatsappReceipt(saleId);
      if (copyOnly) {
        await navigator.clipboard.writeText(res.text);
        addToast({ title: 'Teks struk disalin!', description: 'Siap ditempel ke WhatsApp.', tone: 'success' });
      } else {
        window.open(res.wa_url, '_blank', 'noopener,noreferrer');
        addToast({ title: 'Membuka WhatsApp...', description: res.phone ? `Tujuan: ${res.phone}` : 'Pilih kontak pelanggan di WhatsApp.', tone: 'info' });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menyiapkan struk WhatsApp.';
      addToast({ title: 'Gagal kirim WhatsApp', description: msg, tone: 'error' });
    } finally {
      setWaLoading(false);
    }
  };

  // Quick customer add
  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomerName.trim()) return;
    try {
      const created = await api.customers.create({
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim() || undefined,
        credit_limit: parseCurrencyInput(newCustomerLimit),
      });
      setSelectedCustomerId(created.id);
      setNewCustomerName('');
      setNewCustomerPhone('');
      setCustomerQuickModal(false);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      addToast({ title: 'Pelanggan ditambahkan', description: created.name, tone: 'success' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menyimpan pelanggan.';
      addToast({ title: 'Gagal menambah pelanggan', description: msg, tone: 'error' });
    }
  };

  const categories: Category[] = categoriesQuery.data ?? [];
  const products: Product[] = productsQuery.data?.items ?? [];
  const heldCount = heldQuery.data?.length ?? 0;

  return (
    <div className="flex flex-col h-[calc(100dvh-5.75rem)] min-h-[540px] gap-2.5">
      {/* Top POS Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {/* Show Buka Shift on all viewports when no shift is open; show active shift pill only on mobile */}
          <button
            type="button"
            onClick={() => triggerOpenShiftDialog()}
            className={cn(
              'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold cursor-pointer transition-opacity hover:opacity-90',
              activeShift
                ? 'md:hidden border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]'
                : 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning)]',
            )}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{activeShift ? `Shift: ${activeShift.user_name}` : 'Buka Shift'}</span>
          </button>

          {connectedPhoneCount > 0 && (
            <Badge tone="info" dot className="hidden md:inline-flex">
              <Smartphone className="h-3 w-3" aria-hidden="true" />
              Scanner HP Siap ({connectedPhoneCount})
            </Badge>
          )}
          {scanFlash && (
            <Badge tone="success" className="animate-pulse">
              + {scanFlash}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setHeldListOpen(true)}
            leftIcon={<Archive className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Tertahan (F6)
            {heldCount > 0 && (
              <span className="ml-1 rounded-full bg-[var(--warning)] px-1.5 py-0.2 text-[10px] font-bold text-[var(--warning-ink)] tabular-nums">
                {heldCount}
              </span>
            )}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelectedHistorySaleId(null);
              setHistoryOpen(true);
            }}
            leftIcon={<History className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Riwayat
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={openDisplayChooser}
            leftIcon={<Monitor className="h-3.5 w-3.5" aria-hidden="true" />}
            title="Buka Layar Pembeli di layar kedua PC atau tablet/HP lewat WiFi"
          >
            Layar Pembeli
          </Button>
          {activeShift && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => openCloseShiftDialog(isOwner)}
              leftIcon={<Store className="h-3.5 w-3.5" aria-hidden="true" />}
              title={
                isOwner
                  ? 'Tutup kasir, hitung laci, dan buat backup data'
                  : 'Tutup shift kasir dan hitung uang fisik di laci'
              }
            >
              {isOwner ? 'Tutup Toko' : 'Tutup Shift'}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleReprintLast()}
            leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
            title="Cetak ulang struk transaksi terakhir (F9)"
            aria-label="Cetak ulang struk terakhir (F9)"
            className="hidden sm:inline-flex px-2 xl:px-3"
          >
            <span className="hidden xl:inline">Struk (F9)</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShortcutsOpen(true)}
            leftIcon={<Keyboard className="h-3.5 w-3.5" aria-hidden="true" />}
            title="Panduan pintasan keyboard (F1)"
            aria-label="Panduan tombol pintas (F1)"
            className="hidden lg:inline-flex px-2 xl:px-3"
          >
            <span className="hidden xl:inline">F1</span>
          </Button>
        </div>
      </div>

      {/* Mobile pane toggle */}
      <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1 lg:hidden shrink-0">
        <button
          type="button"
          onClick={() => setMobilePane('catalog')}
          className={cn(
            'min-h-11 rounded-lg text-sm font-bold cursor-pointer transition-colors',
            mobilePane === 'catalog'
              ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
              : 'text-[var(--ink-muted)]',
          )}
        >
          Daftar Barang
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('cart')}
          className={cn(
            'min-h-11 rounded-lg text-sm font-bold cursor-pointer transition-colors inline-flex items-center justify-center gap-2',
            mobilePane === 'cart'
              ? 'bg-[var(--brand)] text-[var(--brand-ink)] shadow-xs'
              : 'text-[var(--ink-muted)]',
          )}
        >
          <ShoppingCart className="h-4 w-4" aria-hidden="true" />
          <span>Keranjang ({formatNumber(cartSummary.totalItems)})</span>
        </button>
      </div>

      {/* Main Split-Screen Workspace */}
      <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-12 gap-3">
        {/* LEFT: Product Search & Grid */}
        <section
          aria-label="Daftar barang kasir"
          className={cn(
            'lg:col-span-7 xl:col-span-8 flex flex-col min-h-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden',
            mobilePane !== 'catalog' && 'hidden lg:flex',
          )}
        >
          {/* Search + Category Pills */}
          <div className="p-3 border-b border-[var(--border)] space-y-2.5 shrink-0">
            <search>
              <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2">
                <Input
                  ref={searchInputRef}
                  type="search"
                  name="pos-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama barang, kode barang, atau scan barcode... (F2)"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
                  wrapperClassName="w-full sm:flex-1"
                  className="min-h-11 text-sm"
                />
                <div className="flex gap-2 sm:contents">
                  <Select
                    aria-label="Urutkan barang di kasir"
                    value={posSortBy}
                    onChange={(e) => {
                      setPosSortBy(e.target.value);
                      setPage(1);
                    }}
                    wrapperClassName="flex-1 sm:flex-none sm:w-36 shrink-0"
                    className="min-h-11 text-xs"
                  >
                    <option value="newest">Terbaru</option>
                    <option value="name">Nama A-Z</option>
                    <option value="stock_desc">Stok Banyak</option>
                    <option value="price_asc">Harga Murah</option>
                  </Select>
                  <Button type="submit" variant="secondary" className="min-h-11 shrink-0">
                    Scan / Cari
                  </Button>
                </div>
              </form>
            </search>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                type="button"
                onClick={() => {
                  setCategoryId('');
                  setPage(1);
                }}
                className={cn(
                  'shrink-0 min-h-9 rounded-full px-3.5 text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap',
                  categoryId === ''
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)] border-[var(--brand)]'
                    : 'bg-[var(--surface-muted)] text-[var(--ink-muted)] border-[var(--border)] hover:text-[var(--ink)]',
                )}
              >
                Semua
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setCategoryId(cat.id);
                    setPage(1);
                  }}
                  className={cn(
                    'shrink-0 min-h-9 rounded-full px-3.5 text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap',
                    categoryId === cat.id
                      ? 'bg-[var(--brand)] text-[var(--brand-ink)] border-[var(--brand)]'
                      : 'bg-[var(--surface-muted)] text-[var(--ink-muted)] border-[var(--border)] hover:text-[var(--ink)]',
                  )}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          </div>

          {/* Product Grid */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {productsQuery.data?.fuzzy_matched && debouncedSearch && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--info)]/35 bg-[var(--info-soft)] px-3 py-2 text-xs text-[var(--info)]">
                <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Menampilkan hasil mirip untuk{' '}
                  <strong>&ldquo;{debouncedSearch}&rdquo;</strong>.
                </span>
              </div>
            )}
            {productsQuery.isError ? (
              <EmptyState
                icon={<AlertTriangle className="h-6 w-6" />}
                title="Gagal memuat daftar barang"
                description={
                  productsQuery.error instanceof Error
                    ? productsQuery.error.message
                    : 'Periksa koneksi ke server lokal.'
                }
                action={
                  <Button variant="secondary" size="sm" onClick={() => void productsQuery.refetch()}>
                    Coba Lagi
                  </Button>
                }
              />
            ) : productsQuery.isLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-4 gap-2.5">
                {Array.from({ length: 8 }).map((_, i) => (
                  <Skeleton key={i} className="h-44 rounded-xl" />
                ))}
              </div>
            ) : products.length === 0 ? (
              <EmptyState
                icon={<Package className="h-6 w-6" />}
                title="Barang tidak ditemukan"
                description="Coba kata kunci lain, pilih kategori Semua, atau tambahkan barang baru."
                action={
                  onNavigate && user?.role !== 'CASHIER' ? (
                    <Button variant="outline" size="sm" onClick={() => onNavigate('products')}>
                      Buka Daftar Barang
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-4 gap-2.5">
                {products.map((p) => {
                  const thumb = resolveMediaUrl(p.thumb_path || p.image_path);
                  const isBundle = Boolean(p.is_bundle);
                  const outOfStock = !isBundle && p.stock_qty <= 0;
                  const lowStock = !isBundle && !outOfStock && p.stock_qty <= p.min_stock;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void handleAddProductCard(p)}
                      className={cn(
                        'group flex flex-col rounded-xl border bg-[var(--surface)] text-left overflow-hidden transition-all cursor-pointer active:scale-[0.98] hover:border-[var(--brand)] hover:shadow-sm',
                        outOfStock ? 'border-[var(--danger)]/35 opacity-80' : 'border-[var(--border)]',
                      )}
                    >
                      {thumb && (
                        <div className="relative h-20 w-full bg-[var(--surface-muted)] flex items-center justify-center overflow-hidden">
                          <img
                            src={thumb}
                            alt={p.name}
                            loading="lazy"
                            className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                          />
                          {isBundle && (
                            <span className="absolute top-1.5 left-1.5 rounded-full bg-[var(--brand)] px-2 py-0.5 text-[10px] font-bold text-[var(--brand-ink)] shadow-xs">
                              Paket
                            </span>
                          )}
                          {!isBundle && (
                            <span
                              className={cn(
                                'absolute top-1.5 right-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums shadow-xs',
                                outOfStock
                                  ? 'bg-[var(--danger)] text-[var(--danger-ink)]'
                                  : lowStock
                                    ? 'bg-[var(--warning)] text-[var(--warning-ink)]'
                                    : 'bg-[var(--surface)]/92 text-[var(--ink)] border border-[var(--border)]',
                              )}
                            >
                              {outOfStock ? 'Habis' : `${formatNumber(p.stock_qty)} ${p.base_unit}`}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex-1 flex flex-col p-2.5 gap-1 min-w-0">
                        {!thumb && (
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <span className="text-[10px] font-mono text-[var(--ink-subtle)] truncate min-w-0">
                              {p.sku}
                              {p.rack_location ? ` · Rak ${p.rack_location}` : ''}
                            </span>
                            {isBundle ? (
                              <span className="rounded-full bg-[var(--brand)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--brand-ink)] shrink-0">
                                Paket
                              </span>
                            ) : (
                              <span
                                className={cn(
                                  'rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums shrink-0',
                                  outOfStock
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : lowStock
                                      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                                      : 'bg-[var(--surface-muted)] text-[var(--ink-muted)]',
                                )}
                              >
                                {outOfStock ? 'Habis' : `${formatNumber(p.stock_qty)} ${p.base_unit}`}
                              </span>
                            )}
                          </div>
                        )}
                        <p className="text-xs font-bold text-[var(--ink)] leading-snug line-clamp-2">
                          {p.name}
                        </p>
                        {thumb && (
                          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--ink-subtle)] min-w-0">
                            <span className="font-mono truncate min-w-0">
                              {p.sku}
                              {p.rack_location ? ` · Rak ${p.rack_location}` : ''}
                            </span>
                          </div>
                        )}
                        <div className="mt-auto pt-1 flex items-baseline gap-0.5 min-w-0">
                          <span className="text-sm font-extrabold text-[var(--brand)] tabular-nums whitespace-nowrap shrink-0">
                            {formatRupiah(p.sell_price)}
                          </span>
                          <span className="text-[10px] font-medium text-[var(--ink-subtle)] truncate min-w-0">
                            /{p.base_unit}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Simple Grid Pagination */}
          {productsQuery.data && productsQuery.data.total_pages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--border)] px-3 py-2 text-xs text-[var(--ink-muted)] shrink-0">
              <span className="tabular-nums">
                Hal {productsQuery.data.page} / {productsQuery.data.total_pages} ({productsQuery.data.total} barang)
              </span>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((x) => Math.max(1, x - 1))}
                >
                  Sebelumnya
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= productsQuery.data.total_pages}
                  onClick={() => setPage((x) => x + 1)}
                >
                  Berikutnya
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* RIGHT: Cart & Payment Panel */}
        <section
          aria-label="Keranjang belanja"
          className={cn(
            'lg:col-span-5 xl:col-span-4 flex flex-col min-h-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden',
            mobilePane !== 'cart' && 'hidden lg:flex',
          )}
        >
          {/* Cart Header & Customer Picker */}
          <div className="p-2.5 border-b border-[var(--border)] space-y-1.5 shrink-0 bg-[var(--surface-muted)]/35">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShoppingCart className="h-4.5 w-4.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
                <h2 className="text-sm font-extrabold text-[var(--ink)] truncate">
                  Keranjang Belanja
                </h2>
                {activeHoldId && <Badge tone="warning">Pesanan Tertahan</Badge>}
              </div>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setClearCartConfirm(true)}
                  className="text-xs font-semibold text-[var(--danger)] hover:underline cursor-pointer"
                >
                  Kosongkan
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <div className="flex-1 min-w-0">
                <Select
                  aria-label="Pilih pelanggan"
                  value={selectedCustomerId}
                  onChange={(e) => setSelectedCustomerId(e.target.value)}
                  className="min-h-9 text-xs py-1.5"
                >
                  <option value="">Pelanggan Umum</option>
                  {(customersQuery.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.total_debt > 0 ? ` (Kasbon ${formatRupiah(c.total_debt)})` : ''}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                variant="outline"
                size="icon"
                className="min-h-9 min-w-9"
                title="Tambah pelanggan cepat"
                aria-label="Tambah pelanggan cepat"
                onClick={() => setCustomerQuickModal(true)}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            {selectedCustomer && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] px-1">
                <span className="text-[var(--ink-muted)] inline-flex items-center gap-1">
                  <Users className="h-3 w-3" aria-hidden="true" />
                  Limit: <strong className="tabular-nums">{formatRupiah(selectedCustomer.credit_limit)}</strong>
                </span>
                {loyaltyCalc.enabled && (
                  <span className="inline-flex items-center gap-1 font-bold text-[var(--brand)] tabular-nums">
                    <Gift className="h-3 w-3" aria-hidden="true" />
                    {formatNumber(selectedCustomer.points)} poin
                  </span>
                )}
                <span
                  className={cn(
                    'font-semibold tabular-nums',
                    selectedCustomer.total_debt > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]',
                  )}
                >
                  Kasbon: {formatRupiah(selectedCustomer.total_debt)}
                </span>
              </div>
            )}
          </div>

          {/* Cart Items */}
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)]">
            {cartSummary.computedLines.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center px-6 py-10">
                <div className="h-12 w-12 rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center mb-2.5">
                  <ShoppingCart className="h-6 w-6" aria-hidden="true" />
                </div>
                <p className="text-sm font-bold text-[var(--ink)]">Keranjang masih kosong</p>
                <p className="text-xs text-[var(--ink-muted)] mt-1 max-w-[240px]">
                  Klik barang di sebelah kiri, scan barcode USB, atau kirim scan langsung dari HP lewat WiFi.
                </p>
              </div>
            ) : (
              cartSummary.computedLines.map(({ line, calc }) => {
                const unitOptions = [
                  { unit_name: line.baseUnit, factor: 1 },
                  ...line.units.map((u) => ({ unit_name: u.unit_name, factor: u.conversion_factor })),
                ];
                return (
                  <div key={line.key} className="px-2.5 py-1.5 space-y-1.5 hover:bg-[var(--surface-muted)]/30">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p
                          className="text-xs font-bold text-[var(--ink)] leading-snug line-clamp-2 break-words"
                          title={line.name}
                        >
                          {line.name}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">
                            {formatRupiah(calc.resolvedPrice)}/{line.unitName}
                          </span>
                          {line.isBundle && (
                            <Badge tone="brand" className="px-1 py-0 text-[9px] shrink-0">
                              Paket
                            </Badge>
                          )}
                          {calc.tierLabel && (
                            <Badge tone="success" className="px-1 py-0 text-[9px] shrink-0">
                              {calc.tierLabel}
                            </Badge>
                          )}
                          {line.discountAmount > 0 && (
                            <span className="text-[10px] font-bold text-[var(--success)] tabular-nums">
                              Disc -{formatRupiah(line.discountAmount)}
                            </span>
                          )}
                          {line.notes && !line.showNote && (
                            <span className="text-[10px] text-[var(--ink-subtle)] truncate max-w-[110px]">
                              · {line.notes}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <p className="text-xs font-extrabold text-[var(--ink)] tabular-nums">
                          {formatRupiah(calc.lineTotal)}
                        </p>
                        <button
                          type="button"
                          onClick={() => removeLine(line.key)}
                          aria-label={`Hapus ${line.name}`}
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--ink-subtle)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {/* Compact Qty Stepper */}
                      <div className="inline-flex items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] overflow-hidden">
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.key, line.qty - 1)}
                          aria-label="Kurangi jumlah"
                          className="flex h-7 w-7 items-center justify-center text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer"
                        >
                          <Minus className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          aria-label={`Jumlah ${line.name}`}
                          value={line.qty}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            updateLineQty(line.key, Number.isFinite(v) ? v : 0);
                          }}
                          className="h-7 w-11 bg-transparent text-center text-xs font-bold tabular-nums text-[var(--ink)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => updateLineQty(line.key, line.qty + 1)}
                          aria-label="Tambah jumlah"
                          className="flex h-7 w-7 items-center justify-center text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>

                      {/* Unit Switcher */}
                      {unitOptions.length > 1 ? (
                        <select
                          aria-label={`Satuan ${line.name}`}
                          value={line.unitName}
                          onChange={(e) => changeLineUnit(line.key, e.target.value)}
                          className="h-7 min-w-0 max-w-[106px] rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-1.5 text-[11px] font-semibold text-[var(--ink)] cursor-pointer"
                        >
                          {unitOptions.map((u) => (
                            <option key={u.unit_name} value={u.unit_name}>
                              {u.unit_name} {u.factor !== 1 ? `(${u.factor})` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[11px] font-medium text-[var(--ink-subtle)] truncate">
                          {line.unitName}
                        </span>
                      )}

                      {/* Single compact toggle for Disc Rp & Note */}
                      <button
                        type="button"
                        onClick={() => toggleLineNote(line.key)}
                        title="Atur diskon barang atau catatan"
                        className={cn(
                          'ml-auto inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold cursor-pointer transition-colors',
                          line.showNote || line.discountAmount > 0 || line.notes
                            ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                            : 'border-[var(--border)] text-[var(--ink-muted)] hover:text-[var(--ink)]',
                        )}
                      >
                        <Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>
                          {line.showNote
                            ? 'Tutup'
                            : unitOptions.length > 1
                              ? 'Diskon'
                              : 'Diskon / Catatan'}
                        </span>
                      </button>
                    </div>

                    {line.showNote && (
                      <div className="grid grid-cols-12 gap-1.5 pt-0.5">
                        <div className="col-span-5">
                          <RupiahInput
                            bare
                            allowEmpty
                            aria-label={`Diskon barang ${line.name}`}
                            placeholder="Diskon Rp"
                            value={line.discountAmount}
                            onValueChange={(val) => updateLineDiscount(line.key, val)}
                            className="h-7 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-[11px] text-[var(--ink)] placeholder:text-[var(--ink-subtle)]"
                          />
                        </div>
                        <div className="col-span-7">
                          <input
                            type="text"
                            placeholder="Catatan barang..."
                            value={line.notes}
                            onChange={(e) => updateLineNote(line.key, e.target.value)}
                            className="h-7 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[11px] text-[var(--ink)]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Cart Totals & Checkout Controls */}
          <div className="border-t border-[var(--border)] bg-[var(--surface-muted)]/45 p-2.5 space-y-2 shrink-0">
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-[var(--ink-muted)]">
                <span>Subtotal ({formatNumber(cartSummary.totalItems)} barang)</span>
                <span className="font-semibold tabular-nums">{formatRupiah(cartSummary.subtotal)}</span>
              </div>
              {cartSummary.itemDiscountTotal > 0 && (
                <div className="flex justify-between text-[var(--success)]">
                  <span>Diskon Barang</span>
                  <span className="font-semibold tabular-nums">-{formatRupiah(cartSummary.itemDiscountTotal)}</span>
                </div>
              )}

              {/* Cart discount input */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-muted)]">Diskon Nota</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCartDiscountType((t) => (t === 'AMOUNT' ? 'PERCENT' : 'AMOUNT'))}
                    className="h-7 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[11px] font-bold text-[var(--ink)] cursor-pointer hover:border-[var(--brand)]"
                  >
                    {cartDiscountType === 'AMOUNT' ? 'Rp' : '%'}
                  </button>
                  {cartDiscountType === 'AMOUNT' ? (
                    <RupiahInput
                      bare
                      allowEmpty
                      aria-label="Diskon nota dalam rupiah"
                      value={cartDiscountValue}
                      onValueChange={(val) => setCartDiscountValue(val)}
                      className="h-7 w-28 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-xs font-semibold text-[var(--ink)]"
                      placeholder="0"
                    />
                  ) : (
                    <input
                      type="number"
                      min="0"
                      max={100}
                      aria-label="Diskon nota dalam persen"
                      value={cartDiscountValue || ''}
                      onChange={(e) =>
                        setCartDiscountValue(Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)))
                      }
                      className="h-7 w-28 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-right text-xs font-semibold tabular-nums text-[var(--ink)]"
                      placeholder="0"
                    />
                  )}
                </div>
              </div>

              {needsDiscountSupervisorPin && (
                <p className="rounded-lg bg-[var(--warning-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--warning)]">
                  Diskon perlu PIN Pemilik/Manajer saat bayar
                </p>
              )}

              {/* Tax toggle (only shown when tax is enabled in store settings) */}
              {(Boolean(store?.tax_enabled) || applyTax) && (
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[var(--ink-muted)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyTax}
                      onChange={(e) => setApplyTax(e.target.checked)}
                      className="h-3.5 w-3.5 rounded"
                    />
                    <span>PPN / Pajak ({store?.tax_percent ?? 11}%)</span>
                  </label>
                  <span className="font-semibold tabular-nums text-[var(--ink)]">
                    {formatRupiah(cartSummary.taxAmount)}
                  </span>
                </div>
              )}

              <div className="flex items-baseline justify-between border-t border-[var(--border)] pt-1.5">
                <span className="text-sm font-extrabold text-[var(--ink)]">Total Bayar</span>
                <span className="text-xl xl:text-2xl font-black text-[var(--brand)] tabular-nums">
                  {formatRupiah(cartSummary.grandTotal)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Button
                variant="secondary"
                size="md"
                disabled={cart.length === 0}
                onClick={() => setHoldModalOpen(true)}
                leftIcon={<PauseCircle className="h-4 w-4" aria-hidden="true" />}
                className="min-h-11 text-xs px-2"
              >
                Tahan (F4)
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={openCheckoutDialog}
                className="col-span-2 min-h-11 text-base font-extrabold shadow-sm"
                leftIcon={<Banknote className="h-5 w-5" aria-hidden="true" />}
              >
                Bayar (F8)
              </Button>
            </div>
          </div>
        </section>
      </div>

      {/* ===== DIALOG: CHECKOUT & SPLIT PAYMENT ===== */}
      <Dialog
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title="Pembayaran Transaksi"
        description={`Total tagihan: ${formatRupiah(loyaltyCalc.netPayable)} (${formatNumber(cartSummary.totalItems)} barang)`}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCheckoutOpen(false)} disabled={checkingOut}>
              Batal
            </Button>
            <Button
              variant="success"
              size="lg"
              loading={checkingOut}
              disabled={
                (checkoutCalc.hasDebt && !selectedCustomerId) ||
                checkoutCalc.remaining > 0 ||
                (needsDiscountSupervisorPin && checkoutSupervisorPin.trim().length < 4)
              }
              onClick={() => void handleCheckoutSubmit()}
              leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
            >
              {isPureDebtCheckout
                ? `Catat Kasbon ${formatRupiah(loyaltyCalc.netPayable)}`
                : `Selesaikan Bayar ${formatRupiah(loyaltyCalc.netPayable)}`}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {/* Grand total banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--brand-soft)] border border-[var(--brand)]/25 p-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--brand)]">
                Total Tagihan
                {loyaltyCalc.discountAmount > 0 && (
                  <span className="ml-2 font-normal line-through opacity-75">
                    {formatRupiah(cartSummary.grandTotal)}
                  </span>
                )}
              </p>
              <p className="text-3xl font-black text-[var(--brand)] tabular-nums">
                {formatRupiah(loyaltyCalc.netPayable)}
              </p>
              {loyaltyCalc.enabled && selectedCustomer && loyaltyCalc.estEarned > 0 && (
                <p className="mt-0.5 text-[11px] font-semibold text-[var(--brand)]">
                  Estimasi perolehan: +{loyaltyCalc.estEarned} poin member
                </p>
              )}
            </div>
            <label className="inline-flex items-center gap-2 rounded-xl border border-[var(--brand)]/30 bg-[var(--surface)] px-3 py-2 text-xs font-bold text-[var(--ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={splitMode}
                onChange={(e) => {
                  const next = e.target.checked;
                  setSplitMode(next);
                  if (next && splitPayments.length === 1) {
                    setSplitPayments([
                      { id: 'p-1', method: 'CASH', amount: Math.floor(loyaltyCalc.netPayable / 2), reference: '' },
                      {
                        id: 'p-2',
                        method: 'QRIS',
                        amount: loyaltyCalc.netPayable - Math.floor(loyaltyCalc.netPayable / 2),
                        reference: '',
                      },
                    ]);
                  }
                }}
              />
              <Layers className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
              Bayar Campuran
            </label>
          </div>

          {/* Loyalty Points Redemption */}
          {loyaltyCalc.enabled && selectedCustomer && loyaltyCalc.available > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--info)]/35 bg-[var(--info-soft)]/70 p-3">
              <div className="min-w-0">
                <p className="text-xs font-bold text-[var(--info)] inline-flex items-center gap-1.5">
                  <Gift className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Tukar Poin Member ({selectedCustomer.name})
                </p>
                <p className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                  Saldo: <strong className="tabular-nums">{formatNumber(loyaltyCalc.available)} poin</strong>{' '}
                  · 1 poin = {formatRupiah(loyaltyCalc.pointValueRp)} (maks {formatNumber(loyaltyCalc.maxRedeem)} poin)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={loyaltyCalc.maxRedeem}
                  aria-label="Jumlah poin yang ditukar"
                  value={loyaltyCalc.appliedPoints || ''}
                  placeholder="0"
                  onChange={(e) => {
                    const next = Math.min(
                      loyaltyCalc.maxRedeem,
                      Math.max(0, parseInt(e.target.value, 10) || 0),
                    );
                    setRedeemPoints(next);
                    const disc = Math.min(cartSummary.afterCartDisc, next * loyaltyCalc.pointValueRp);
                    const taxable = Math.max(0, cartSummary.afterCartDisc - disc);
                    const nextTotal =
                      taxable + (applyTax ? Math.round((taxable * cartSummary.taxPercent) / 100) : 0);
                    if (!splitMode && (singleMethod === 'CASH' || singleMethod === 'DEBT')) {
                      setSingleAmountInput(String(nextTotal));
                    }
                  }}
                  className="h-9 w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-center text-xs font-bold tabular-nums text-[var(--ink)]"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const next = loyaltyCalc.appliedPoints === loyaltyCalc.maxRedeem ? 0 : loyaltyCalc.maxRedeem;
                    setRedeemPoints(next);
                    const disc = Math.min(cartSummary.afterCartDisc, next * loyaltyCalc.pointValueRp);
                    const taxable = Math.max(0, cartSummary.afterCartDisc - disc);
                    const nextTotal =
                      taxable + (applyTax ? Math.round((taxable * cartSummary.taxPercent) / 100) : 0);
                    if (!splitMode && (singleMethod === 'CASH' || singleMethod === 'DEBT')) {
                      setSingleAmountInput(String(nextTotal));
                    }
                  }}
                >
                  {loyaltyCalc.appliedPoints === loyaltyCalc.maxRedeem ? 'Batal' : 'Pakai Maks'}
                </Button>
                {loyaltyCalc.discountAmount > 0 && (
                  <span className="text-xs font-extrabold text-[var(--success)] tabular-nums">
                    -{formatRupiah(loyaltyCalc.discountAmount)}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Single Payment Mode */}
          {!splitMode ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {([
                  { id: 'CASH', label: 'Tunai', icon: <Banknote className="h-5 w-5" /> },
                  { id: 'TRANSFER', label: 'Transfer', icon: <CreditCard className="h-5 w-5" /> },
                  { id: 'QRIS', label: 'QRIS Toko', icon: <QrCode className="h-5 w-5" /> },
                  { id: 'DEBT', label: 'Kasbon', icon: <Wallet className="h-5 w-5" /> },
                ] as const).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSingleMethod(m.id);
                      if (m.id === 'CASH' || m.id === 'DEBT') {
                        setSingleAmountInput(String(loyaltyCalc.netPayable));
                      }
                      if (m.id === 'TRANSFER' && !singleBankAccountId && defaultBankAccountId) {
                        setSingleBankAccountId(defaultBankAccountId);
                      }
                    }}
                    className={cn(
                      'flex flex-col items-center justify-center gap-1.5 rounded-xl border p-3 text-xs font-bold cursor-pointer transition-all min-h-[72px]',
                      singleMethod === m.id
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] shadow-xs'
                        : 'border-[var(--border)] bg-[var(--surface-muted)]/50 text-[var(--ink-muted)] hover:text-[var(--ink)]',
                    )}
                  >
                    {m.icon}
                    <span>{m.label}</span>
                  </button>
                ))}
              </div>

              {singleMethod === 'CASH' && (
                <div className="space-y-3">
                  <RupiahInput
                    label="Uang Diterima"
                    leftAddon="Rp"
                    value={singleAmountInput}
                    onValueChange={(_, digits) => setSingleAmountInput(digits)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && checkoutCalc.remaining === 0 && !checkingOut) {
                        e.preventDefault();
                        void handleCheckoutSubmit();
                      }
                    }}
                    className="text-xl font-black min-h-12"
                    autoFocus
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => setSingleAmountInput(String(loyaltyCalc.netPayable))}
                    >
                      Uang Pas
                    </Button>
                    {smartCashButtons.map((amt) => (
                      <Button
                        key={amt}
                        size="sm"
                        variant="outline"
                        className="tabular-nums"
                        onClick={() => setSingleAmountInput(String(amt))}
                      >
                        {formatRupiah(amt)}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {singleMethod === 'QRIS' && (
                <div className="space-y-3.5">
                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/45 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <QrCode className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                        <span className="text-sm font-bold text-[var(--ink)]">QRIS Toko</span>
                      </div>
                      {effectiveQrisSrc && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => {
                            setQrisZoomAmount(loyaltyCalc.netPayable);
                            setQrisZoomOpen(true);
                          }}
                        >
                          Perbesar QRIS
                        </Button>
                      )}
                    </div>

                    {effectiveQrisSrc ? (
                      <div className="flex flex-col items-center justify-center">
                        <button
                          type="button"
                          onClick={() => {
                            setQrisZoomAmount(loyaltyCalc.netPayable);
                            setQrisZoomOpen(true);
                          }}
                          className="rounded-2xl bg-white p-3.5 border border-[var(--border)] shadow-xs cursor-zoom-in transition-transform hover:scale-[1.01]"
                          title="Klik untuk memperbesar QRIS"
                        >
                          <img
                            src={effectiveQrisSrc}
                            alt="QRIS Pembayaran Toko"
                            className="max-h-64 w-auto object-contain rounded-lg"
                          />
                        </button>
                        <p className="mt-2 text-xs text-[var(--ink-muted)] text-center">
                          {storeQrisImageUrl
                            ? 'Minta pelanggan memindai gambar QRIS toko di atas untuk membayar.'
                            : 'QR otomatis dari teks QRIS cadangan toko.'}
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center text-center gap-2 py-4 px-2">
                        <p className="text-xs font-medium text-[var(--ink-muted)]">
                          Gambar QRIS toko belum diatur. Anda tetap bisa mencatat transaksi QRIS sekarang.
                        </p>
                        {isOwnerOrManager && onNavigate && (
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Settings className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={openPaymentSettings}
                          >
                            Atur QRIS di Pengaturan
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  <Input
                    label="No. Referensi / Bukti Bayar Pelanggan (opsional)"
                    value={singleRef}
                    onChange={(e) => setSingleRef(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && checkoutCalc.remaining === 0 && !checkingOut) {
                        e.preventDefault();
                        void handleCheckoutSubmit();
                      }
                    }}
                    placeholder="Contoh: Nama pengirim atau kode transaksi di struk QRIS pelanggan"
                  />
                </div>
              )}

              {singleMethod === 'TRANSFER' && (
                <div className="space-y-3.5">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-sm font-semibold text-[var(--ink)] flex items-center gap-1.5">
                        <Landmark className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                        Transfer ke Rekening Toko
                      </label>
                      {activeBankAccounts.length > 0 && (
                        <span className="text-[11px] text-[var(--ink-subtle)]">
                          Pilih rekening tujuan milik toko
                        </span>
                      )}
                    </div>

                    {activeBankAccounts.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {activeBankAccounts.map((acc) => {
                          const selected = singleBankAccountId === acc.id;
                          return (
                            <div
                              key={acc.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => setSingleBankAccountId(acc.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSingleBankAccountId(acc.id);
                                }
                              }}
                              className={cn(
                                'rounded-xl border p-3 text-left transition-all cursor-pointer select-none',
                                selected
                                  ? 'border-[var(--brand)] bg-[var(--brand-soft)]/55 ring-1 ring-[var(--brand)]'
                                  : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]',
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-extrabold text-sm text-[var(--ink)] truncate">
                                    {acc.bank_name}
                                  </span>
                                  {acc.is_default && (
                                    <Badge tone="brand">Utama</Badge>
                                  )}
                                </div>
                                {selected && (
                                  <CheckCircle2 className="h-4 w-4 text-[var(--brand)] shrink-0" aria-hidden="true" />
                                )}
                              </div>
                              <div className="mt-1.5 flex items-center justify-between gap-2">
                                <span className="font-mono text-sm font-bold tracking-wider text-[var(--ink)] select-all">
                                  {acc.account_number}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleCopyBankNumber(acc);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer shrink-0"
                                  title="Salin nomor rekening"
                                >
                                  {copiedBankId === acc.id ? (
                                    <>
                                      <Check className="h-3 w-3 text-[var(--success)]" aria-hidden="true" />
                                      Tersalin
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" aria-hidden="true" />
                                      Salin
                                    </>
                                  )}
                                </button>
                              </div>
                              <p className="mt-1 text-xs text-[var(--ink-muted)] truncate">
                                a.n. <strong className="text-[var(--ink)]">{acc.account_holder}</strong>
                              </p>
                              {acc.notes && (
                                <p className="mt-0.5 text-[11px] text-[var(--ink-subtle)] truncate">
                                  {acc.notes}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/45 px-3.5 py-2.5 text-xs text-[var(--ink-muted)]">
                        <span>Belum ada rekening toko. Tambahkan di Pengaturan &gt; Rekening &amp; QRIS.</span>
                        {isOwnerOrManager && onNavigate && (
                          <Button size="sm" variant="outline" onClick={openPaymentSettings}>
                            Tambah Rekening
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  <Input
                    label="No. Referensi / Bukti Transfer Pelanggan (opsional)"
                    value={singleRef}
                    onChange={(e) => setSingleRef(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && checkoutCalc.remaining === 0 && !checkingOut) {
                        e.preventDefault();
                        void handleCheckoutSubmit();
                      }
                    }}
                    placeholder="Contoh: Nama pengirim atau kode mutasi dari pelanggan"
                  />
                </div>
              )}

              {singleMethod === 'DEBT' && (
                <div className="space-y-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)]/60 p-3.5">
                  <div className="flex items-end gap-2">
                    <Select
                      label="Pilih Pelanggan Kasbon"
                      required
                      value={selectedCustomerId}
                      onChange={(e) => setSelectedCustomerId(e.target.value)}
                      wrapperClassName="flex-1"
                    >
                      <option value="">-- Pilih Pelanggan --</option>
                      {(customersQuery.data ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} (Sisa kasbon: {formatRupiah(c.total_debt)} / Limit {formatRupiah(c.credit_limit)})
                        </option>
                      ))}
                    </Select>
                    <Button variant="outline" onClick={() => setCustomerQuickModal(true)}>
                      + Baru
                    </Button>
                  </div>
                  <Input
                    label="Tanggal Jatuh Tempo"
                    type="date"
                    value={debtDueDate}
                    onChange={(e) => setDebtDueDate(e.target.value)}
                  />
                  {checkoutCalc.exceedsCreditLimit && selectedCustomer && (
                    <div className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger)]">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        <strong>Melebihi limit kredit!</strong> Total kasbon akan menjadi{' '}
                        <strong className="tabular-nums">{formatRupiah(checkoutCalc.projectedCustomerDebt)}</strong> dari limit{' '}
                        <strong className="tabular-nums">{formatRupiah(selectedCustomer.credit_limit)}</strong>.
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Split Payment Mode */
            <div className="space-y-3">
              {splitPayments.map((row, idx) => (
                <div key={row.id} className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3">
                  <div className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-5 sm:col-span-5">
                      <Select
                        label={`Metode ${idx + 1}`}
                        value={row.method}
                        onChange={(e) => {
                          const m = e.target.value as PaymentMethod;
                          setSplitPayments((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? {
                                    ...r,
                                    method: m,
                                    bankAccountId:
                                      m === 'TRANSFER'
                                        ? r.bankAccountId || defaultBankAccountId || undefined
                                        : undefined,
                                  }
                                : r,
                            ),
                          );
                        }}
                      >
                        <option value="CASH">Tunai</option>
                        <option value="TRANSFER">Transfer</option>
                        <option value="QRIS">QRIS</option>
                        <option value="DEBT">Kasbon</option>
                      </Select>
                    </div>
                    <div className="col-span-6 sm:col-span-6">
                      <RupiahInput
                        label="Nominal"
                        leftAddon="Rp"
                        allowEmpty
                        value={row.amount}
                        onValueChange={(v) => {
                          setSplitPayments((prev) => prev.map((r) => (r.id === row.id ? { ...r, amount: v } : r)));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && checkoutCalc.remaining === 0 && !checkingOut) {
                            e.preventDefault();
                            void handleCheckoutSubmit();
                          }
                        }}
                        className="font-bold"
                      />
                    </div>
                    <div className="col-span-1 flex justify-end">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={splitPayments.length <= 1}
                        onClick={() => setSplitPayments((prev) => prev.filter((r) => r.id !== row.id))}
                        aria-label="Hapus baris pembayaran"
                      >
                        <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                      </Button>
                    </div>
                  </div>

                  {row.method === 'TRANSFER' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <Select
                        label="Rekening Tujuan Toko"
                        value={row.bankAccountId ?? ''}
                        onChange={(e) => {
                          const bankAccountId = e.target.value;
                          setSplitPayments((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, bankAccountId } : r)),
                          );
                        }}
                      >
                        <option value="">
                          {activeBankAccounts.length > 0
                            ? '-- Pilih Rekening Toko --'
                            : 'Belum ada rekening toko'}
                        </option>
                        {activeBankAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.bank_name} - {acc.account_number} (a.n. {acc.account_holder})
                          </option>
                        ))}
                      </Select>
                      <Input
                        label="No. Referensi Pelanggan (opsional)"
                        value={row.reference}
                        onChange={(e) => {
                          const v = e.target.value;
                          setSplitPayments((prev) => prev.map((r) => (r.id === row.id ? { ...r, reference: v } : r)));
                        }}
                        placeholder="Nama pengirim / kode mutasi"
                      />
                    </div>
                  )}

                  {row.method === 'QRIS' && (
                    <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                      <div className="flex items-center gap-2 shrink-0">
                        {effectiveQrisSrc && (
                          <img
                            src={effectiveQrisSrc}
                            alt="Mini QRIS Toko"
                            className="h-10 w-10 rounded-lg border border-[var(--border)] bg-white p-0.5 object-contain cursor-pointer"
                            onClick={() => {
                              setQrisZoomAmount(row.amount > 0 ? row.amount : loyaltyCalc.netPayable);
                              setQrisZoomOpen(true);
                            }}
                          />
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!effectiveQrisSrc}
                          leftIcon={<QrCode className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => {
                            setQrisZoomAmount(row.amount > 0 ? row.amount : loyaltyCalc.netPayable);
                            setQrisZoomOpen(true);
                          }}
                        >
                          {effectiveQrisSrc ? 'Lihat QRIS' : 'QRIS Belum Diatur'}
                        </Button>
                      </div>
                      <Input
                        label="No. Referensi Pelanggan (opsional)"
                        value={row.reference}
                        onChange={(e) => {
                          const v = e.target.value;
                          setSplitPayments((prev) => prev.map((r) => (r.id === row.id ? { ...r, reference: v } : r)));
                        }}
                        placeholder="Nama pengirim / kode transaksi QRIS"
                        wrapperClassName="flex-1"
                      />
                    </div>
                  )}

                  {(row.method === 'CASH' || row.method === 'DEBT') && (
                    <Input
                      label="Catatan / Referensi (opsional)"
                      value={row.reference}
                      onChange={(e) => {
                        const v = e.target.value;
                        setSplitPayments((prev) => prev.map((r) => (r.id === row.id ? { ...r, reference: v } : r)));
                      }}
                      placeholder="Opsional"
                    />
                  )}
                </div>
              ))}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() =>
                    setSplitPayments((prev) => [
                      ...prev,
                      {
                        id: `p-${Date.now()}`,
                        method: 'TRANSFER',
                        amount: checkoutCalc.remaining,
                        reference: '',
                        bankAccountId: defaultBankAccountId || undefined,
                      },
                    ])
                  }
                >
                  Tambah Metode
                </Button>
                {checkoutCalc.remaining > 0 && (
                  <span className="text-xs font-bold text-[var(--warning)] tabular-nums">
                    Sisa belum terbayar: {formatRupiah(checkoutCalc.remaining)}
                  </span>
                )}
              </div>

              {checkoutCalc.hasDebt && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)]/50 p-3">
                  <Select
                    label="Pelanggan untuk Bagian Kasbon"
                    required
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                  >
                    <option value="">-- Pilih Pelanggan --</option>
                    {(customersQuery.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} (Kasbon {formatRupiah(c.total_debt)})
                      </option>
                    ))}
                  </Select>
                  <Input
                    label="Jatuh Tempo"
                    type="date"
                    value={debtDueDate}
                    onChange={(e) => setDebtDueDate(e.target.value)}
                  />
                  {checkoutCalc.exceedsCreditLimit && selectedCustomer && (
                    <p className="sm:col-span-2 text-xs font-semibold text-[var(--danger)]">
                      Peringatan: Kasbon akan melebihi limit {formatRupiah(selectedCustomer.credit_limit)}.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Supervisor PIN prompt for Cashier giving any discount */}
          {needsDiscountSupervisorPin && (
            <div className="rounded-xl border border-[var(--warning)]/45 bg-[var(--warning-soft)]/70 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2 text-xs text-[var(--warning)]">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="font-bold">Persetujuan Diskon Diperlukan</p>
                    <p className="text-[var(--ink-muted)] mt-0.5">
                      Transaksi ini memiliki diskon sebesar{' '}
                      <strong className="tabular-nums text-[var(--ink)]">
                        {formatRupiah(cartSummary.itemDiscountTotal + cartSummary.cartDiscountAmount)}
                      </strong>
                      . Masukkan PIN Pemilik atau Manajer untuk melanjutkan.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowCheckoutPinPad((prev) => !prev)}
                >
                  {showCheckoutPinPad ? 'Ketik Biasa' : 'Papan Angka'}
                </Button>
              </div>
              {showCheckoutPinPad ? (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                  <PinPad
                    value={checkoutSupervisorPin}
                    onChange={setCheckoutSupervisorPin}
                    onSubmit={(pinVal) => {
                      setCheckoutSupervisorPin(pinVal);
                      if (
                        pinVal.trim().length >= 4 &&
                        checkoutCalc.remaining === 0 &&
                        !(checkoutCalc.hasDebt && !selectedCustomerId) &&
                        !checkingOut
                      ) {
                        void handleCheckoutSubmit(pinVal);
                      }
                    }}
                    disabled={checkingOut}
                    label="PIN Pemilik / Manajer (4-6 digit)"
                  />
                </div>
              ) : (
                <Input
                  label="PIN Pemilik / Manajer (4-6 digit)"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={checkoutSupervisorPin}
                  onChange={(e) =>
                    setCheckoutSupervisorPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      checkoutSupervisorPin.trim().length >= 4 &&
                      checkoutCalc.remaining === 0 &&
                      !(checkoutCalc.hasDebt && !selectedCustomerId) &&
                      !checkingOut
                    ) {
                      e.preventDefault();
                      void handleCheckoutSubmit();
                    }
                  }}
                  placeholder="Masukkan PIN lalu tekan Enter..."
                  className="font-mono tracking-widest"
                />
              )}
            </div>
          )}

          {/* Live Payment Summary & Kembalian */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3.5">
            <div>
              <p className="text-xs text-[var(--ink-muted)]">
                {isPureDebtCheckout ? 'Total Kasbon' : 'Total Dibayar'}
              </p>
              <p className="text-lg font-extrabold text-[var(--ink)] tabular-nums">
                {formatRupiah(isPureDebtCheckout ? checkoutCalc.debtAdded : checkoutCalc.paidTotal)}
              </p>
            </div>
            <div className="text-right">
              {isPureDebtCheckout ? (
                <>
                  <p className="text-xs font-semibold text-[var(--warning)]">Status Piutang</p>
                  <p className="text-sm font-bold text-[var(--ink)] mt-1">
                    {selectedCustomer ? selectedCustomer.name : 'Pilih pelanggan dulu'}
                  </p>
                </>
              ) : checkoutCalc.remaining > 0 ? (
                <>
                  <p className="text-xs font-semibold text-[var(--danger)]">Kurang Bayar</p>
                  <p className="text-xl font-black text-[var(--danger)] tabular-nums">
                    {formatRupiah(checkoutCalc.remaining)}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-xs font-semibold text-[var(--success)]">Kembalian</p>
                  <p className="text-2xl font-black text-[var(--success)] tabular-nums">
                    {formatRupiah(checkoutCalc.changeAmount)}
                  </p>
                </>
              )}
            </div>
          </div>

          <Input
            label="Catatan Transaksi (opsional)"
            value={cartNotes}
            onChange={(e) => setCartNotes(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && checkoutCalc.remaining === 0 && !checkingOut) {
                e.preventDefault();
                void handleCheckoutSubmit();
              }
            }}
            placeholder="Misal: titipan antar sore, nota terpisah..."
          />
        </div>
      </Dialog>

      {/* ===== DIALOG: BUKA SHIFT ===== */}
      <Dialog
        open={openShiftModal}
        onClose={() => setOpenShiftModal(false)}
        title="Buka Shift Kasir"
        description={`Kasir: ${user?.full_name ?? '-'} · Masukkan uang modal kembalian di laci kasir.`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpenShiftModal(false)}>
              Batal
            </Button>
            <Button type="submit" form="form-open-shift" loading={shiftSubmitting}>
              Mulai Shift
            </Button>
          </>
        }
      >
        <form id="form-open-shift" onSubmit={handleOpenShift} className="space-y-4">
          <RupiahInput
            label="Modal Awal Laci"
            leftAddon="Rp"
            required
            value={openingCashInput}
            onValueChange={(_, digits) => setOpeningCashInput(digits)}
            className="text-lg font-black"
            autoFocus
          />
          <div className="flex flex-wrap gap-1.5">
            {[100000, 200000, 300000, 500000, 1000000].map((amt) => (
              <Button
                key={amt}
                size="sm"
                variant="outline"
                className="tabular-nums"
                onClick={() => setOpeningCashInput(String(amt))}
              >
                {formatRupiah(amt)}
              </Button>
            ))}
          </div>
          <Input
            label="Catatan Shift (opsional)"
            value={openingNotes}
            onChange={(e) => setOpeningNotes(e.target.value)}
            placeholder="Contoh: Shift pagi"
          />
        </form>
      </Dialog>

      {/* ===== DIALOG: TUTUP SHIFT / TUTUP TOKO ===== */}
      <Dialog
        open={closeShiftModal}
        onClose={() => setCloseShiftModal(false)}
        title={
          lastClosedShift
            ? isOwner
              ? 'Shift & Toko Ditutup'
              : 'Shift Kasir Ditutup'
            : isOwner
              ? 'Tutup Shift / Tutup Toko'
              : 'Tutup Shift Kasir'
        }
        description={
          lastClosedShift
            ? isOwner
              ? 'Cetak laporan tutup shift atau unduh backup sebagai arsip harian toko.'
              : 'Cetak laporan tutup shift sebagai bukti serah terima laci kasir.'
            : 'Periksa ringkasan hari ini lalu hitung uang fisik di laci kasir.'
        }
        size="md"
        footer={
          lastClosedShift ? (
            <>
              <Button variant="secondary" onClick={() => setCloseShiftModal(false)}>
                Selesai
              </Button>
              {lastClosedBackupFile && (
                <Button
                  variant="outline"
                  loading={downloadingCloseBackup}
                  leftIcon={<Download className="h-4 w-4" />}
                  onClick={() => void handleDownloadClosedBackup()}
                >
                  Unduh Backup (.zip)
                </Button>
              )}
              <Button
                variant="primary"
                leftIcon={<Printer className="h-4 w-4" />}
                onClick={() =>
                  printHtmlDocument(
                    buildShiftZReportHtml(lastClosedShift, store?.name ?? 'SakuToko'),
                    store?.receipt_paper_width === '58mm' ? '58mm' : '80mm',
                  )
                }
              >
                Cetak Laporan Shift
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setCloseShiftModal(false)}>
                Batal
              </Button>
              <Button
                type="submit"
                form="form-close-shift"
                variant="danger"
                loading={shiftSubmitting}
                disabled={closingCashInput.trim() === ''}
              >
                {closeShiftBackupChecked ? 'Tutup Toko & Backup' : 'Tutup Shift Sekarang'}
              </Button>
            </>
          )
        }
      >
        {lastClosedShift ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--success)]/35 bg-[var(--success-soft)] p-4 text-center">
              <CheckCircle2 className="h-8 w-8 mx-auto text-[var(--success)] mb-1" />
              <p className="text-sm font-bold text-[var(--success)]">Shift ditutup pada {formatTimeIndo(lastClosedShift.closed_at)}</p>
              <p className="text-xs text-[var(--ink-muted)] mt-1">
                Selisih Kas:{' '}
                <strong className="tabular-nums text-[var(--ink)]">
                  {(lastClosedShift.discrepancy ?? 0) === 0
                    ? 'PAS (Rp 0)'
                    : `${(lastClosedShift.discrepancy ?? 0) > 0 ? '+' : ''}${formatRupiah(lastClosedShift.discrepancy ?? 0)}`}
                </strong>
              </p>
              {lastClosedBackupFile && (
                <p className="text-xs font-semibold text-[var(--success)] mt-1.5 font-mono break-all">
                  Backup tersimpan: {lastClosedBackupFile}
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs rounded-xl border border-[var(--border)] p-3">
              <span className="text-[var(--ink-muted)]">Total Nota</span>
              <span className="text-right font-bold tabular-nums">{lastClosedShift.total_sales_count}</span>
              <span className="text-[var(--ink-muted)]">Total Penjualan</span>
              <span className="text-right font-bold tabular-nums">{formatRupiah(lastClosedShift.total_sales_amount)}</span>
              <span className="text-[var(--ink-muted)]">Uang Seharusnya</span>
              <span className="text-right font-bold tabular-nums">{formatRupiah(lastClosedShift.expected_cash)}</span>
              <span className="text-[var(--ink-muted)]">Uang Fisik</span>
              <span className="text-right font-bold tabular-nums">{formatRupiah(lastClosedShift.closing_cash)}</span>
            </div>
          </div>
        ) : activeShift ? (
          <form id="form-close-shift" onSubmit={handleCloseShift} className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 text-xs rounded-xl bg-[var(--surface-muted)]/60 p-3.5">
              <span className="text-[var(--ink-muted)]">Modal Awal</span>
              <span className="text-right font-semibold tabular-nums">{formatRupiah(activeShift.opening_cash)}</span>
              <span className="text-[var(--ink-muted)]">Total Penjualan ({activeShift.total_sales_count} nota)</span>
              <span className="text-right font-bold text-[var(--ink)] tabular-nums">{formatRupiah(activeShift.total_sales_amount)}</span>
              <span className="text-[var(--ink-muted)]">Penjualan Tunai</span>
              <span className="text-right font-semibold tabular-nums">{formatRupiah(activeShift.total_cash_sales)}</span>
              <span className="text-[var(--ink-muted)]">Non-Tunai (Transfer/QRIS)</span>
              <span className="text-right font-semibold tabular-nums">{formatRupiah(activeShift.total_non_cash_sales)}</span>
              <span className="text-[var(--ink-muted)]">Penjualan Kasbon</span>
              <span className="text-right font-semibold tabular-nums">{formatRupiah(activeShift.total_debt_sales)}</span>
              <span className="text-[var(--ink-muted)]">Kas Masuk / Keluar</span>
              <span className="text-right font-semibold tabular-nums">
                +{formatRupiah(activeShift.total_cash_in)} / -{formatRupiah(activeShift.total_cash_out)}
              </span>
              <span className="text-[var(--ink-muted)]">Retur Tunai</span>
              <span className="text-right font-semibold tabular-nums text-[var(--danger)]">
                -{formatRupiah(activeShift.total_returns_amount)}
              </span>
              <div className="col-span-2 border-t border-[var(--border)] pt-2 flex justify-between text-sm font-extrabold text-[var(--ink)]">
                <span>Uang Diharapkan di Laci</span>
                <span className="tabular-nums text-[var(--brand)]">
                  {formatRupiah(activeShift.expected_cash ?? activeShift.opening_cash)}
                </span>
              </div>
            </div>

            {onNavigate && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs">
                <span className="text-[var(--ink-muted)]">
                  Belum catat pengeluaran hari ini (plastik, listrik, bensin)?
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  leftIcon={<Wallet className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => {
                    setCloseShiftModal(false);
                    onNavigate('cash');
                  }}
                >
                  Catat Pengeluaran
                </Button>
              </div>
            )}

            <RupiahInput
              label="Uang Fisik di Laci"
              leftAddon="Rp"
              allowEmpty
              required
              placeholder="Hitung lalu ketik uang di laci..."
              value={closingCashInput}
              onValueChange={(_, digits) => setClosingCashInput(digits)}
              className="text-lg font-black"
              autoFocus
            />

            {closingCashInput.trim() !== '' &&
              (() => {
                const expected = activeShift.expected_cash ?? activeShift.opening_cash;
                const diff = parseCurrencyInput(closingCashInput) - expected;
                return (
                  <div
                    className={cn(
                      'flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm font-bold',
                      diff === 0
                        ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success)]'
                        : diff > 0
                          ? 'border-[var(--info)]/40 bg-[var(--info-soft)] text-[var(--info)]'
                          : 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)]',
                    )}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Calculator className="h-4 w-4" aria-hidden="true" />
                      Selisih Kas
                    </span>
                    <span className="tabular-nums">
                      {diff === 0
                        ? 'PAS (Rp 0)'
                        : `${diff > 0 ? '+' : ''}${formatRupiah(diff)} ${diff > 0 ? '(Lebih)' : '(Kurang)'}`}
                    </span>
                  </div>
                );
              })()}

            <Input
              label="Catatan Penutupan (opsional)"
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
              placeholder="Misal: uang receh disetor ke brankas"
            />

            {user?.role === 'OWNER' && (
              <label className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 px-3.5 py-2.5 text-xs font-semibold text-[var(--ink)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={closeShiftBackupChecked}
                  onChange={(e) => setCloseShiftBackupChecked(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span>Sekalian buat backup data (.zip) saat tutup toko</span>
              </label>
            )}
          </form>
        ) : null}
      </Dialog>

      {/* ===== DIALOG: TAHAN PESANAN (F4) ===== */}
      <Dialog
        open={holdModalOpen}
        onClose={() => setHoldModalOpen(false)}
        title="Tahan Pesanan (F4)"
        description="Simpan sementara keranjang ini agar bisa melayani pelanggan berikutnya."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setHoldModalOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="form-hold" loading={holding}>
              Tahan Pesanan
            </Button>
          </>
        }
      >
        <form id="form-hold" onSubmit={handleHoldSale} className="space-y-3">
          <Input
            label="Label / Nama Pelanggan (opsional)"
            value={holdLabel}
            onChange={(e) => setHoldLabel(e.target.value)}
            placeholder="Contoh: Ibu Ani, tunggu ambil uang"
            autoFocus
          />
          <Input
            label="Catatan (opsional)"
            value={holdNotes}
            onChange={(e) => setHoldNotes(e.target.value)}
            placeholder="Catatan tambahan..."
          />
        </form>
      </Dialog>

      {/* ===== DIALOG: PESANAN TERTAHAN (F6) ===== */}
      <Dialog
        open={heldListOpen}
        onClose={() => setHeldListOpen(false)}
        title="Pesanan Tertahan (F6)"
        description="Pilih pesanan tertahan atau kiriman dari HP untuk dilanjutkan ke keranjang kasir."
        size="md"
      >
        {heldQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : (heldQuery.data ?? []).length === 0 ? (
          <EmptyState
            icon={<Archive className="h-6 w-6" />}
            title="Tidak ada pesanan tertahan"
            description="Tekan F4 saat keranjang terisi untuk menahan pesanan sementara."
          />
        ) : (
          <div className="space-y-2.5">
            {(heldQuery.data ?? []).map((h) => (
              <div
                key={h.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[var(--ink)]">
                    {h.hold_label || h.customer_name || h.invoice_no}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)] inline-flex items-center gap-2 mt-0.5">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    <span>{formatDateTimeIndo(h.created_at)}</span>
                    <span className="font-bold text-[var(--brand)] tabular-nums">
                      {formatRupiah(h.grand_total)}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void handleRecallHold(h)}
                    rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                  >
                    Panggil
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Hapus nota tertahan"
                    onClick={() => setDeleteHoldTarget(h)}
                  >
                    <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteHoldTarget)}
        onClose={() => setDeleteHoldTarget(null)}
        onConfirm={handleConfirmDeleteHold}
        title="Hapus pesanan tertahan?"
        description={`Pesanan "${deleteHoldTarget?.hold_label || deleteHoldTarget?.invoice_no}" akan dihapus permanen.`}
        confirmLabel="Ya, Hapus"
      />

      {/* ===== DIALOG: RIWAYAT TRANSAKSI ===== */}
      <Dialog
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="Riwayat Transaksi"
        description={
          historyDateFrom === historyDateTo
            ? `${formatDateIndo(historyDateFrom)} · cetak ulang, batal, atau retur.`
            : `${formatDateIndo(historyDateFrom)} s.d. ${formatDateIndo(historyDateTo)} · cetak ulang, batal, atau retur.`
        }
        size="xl"
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-2.5">
            <Input
              label="Dari Tanggal"
              type="date"
              value={historyDateFrom}
              onChange={(e) => {
                setHistoryDateFrom(e.target.value);
                setSelectedHistorySaleId(null);
              }}
              wrapperClassName="w-40"
              className="min-h-9 h-9 text-xs"
            />
            <Input
              label="Sampai Tanggal"
              type="date"
              value={historyDateTo}
              onChange={(e) => {
                setHistoryDateTo(e.target.value);
                setSelectedHistorySaleId(null);
              }}
              wrapperClassName="w-40"
              className="min-h-9 h-9 text-xs"
            />
            <div className="flex flex-wrap gap-1.5 pb-0.5">
              {[
                { label: 'Hari Ini', days: 0 },
                { label: 'Kemarin', days: 1 },
                { label: '7 Hari', days: 6 },
              ].map((preset) => (
                <Button
                  key={preset.label}
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const now = new Date();
                    if (preset.days === 1) {
                      const y = new Date(now);
                      y.setDate(now.getDate() - 1);
                      const ys = toIsoDateInput(y);
                      setHistoryDateFrom(ys);
                      setHistoryDateTo(ys);
                    } else {
                      const s = new Date(now);
                      s.setDate(now.getDate() - preset.days);
                      setHistoryDateFrom(toIsoDateInput(s));
                      setHistoryDateTo(toIsoDateInput(now));
                    }
                    setSelectedHistorySaleId(null);
                  }}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7">
              <TableContainer ariaLabel="Riwayat transaksi" maxHeightClass="max-h-[400px]">
                <thead>
                  <tr>
                    <th>No. Nota / Waktu</th>
                    <th>Pelanggan</th>
                    <th>Status</th>
                    <th className="text-right">Total Nominal</th>
                  </tr>
                </thead>
                <tbody>
                  {historyQuery.isLoading ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center">
                        <Spinner />
                      </td>
                    </tr>
                  ) : (historyQuery.data?.items ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-sm text-[var(--ink-muted)]">
                        Tidak ada transaksi pada tanggal yang dipilih.
                      </td>
                    </tr>
                  ) : (
                    (historyQuery.data?.items ?? []).map((s) => {
                      const st = saleStatusBadge(s.status, s.debt_amount);
                      const active = selectedHistorySaleId === s.id;
                      return (
                        <tr
                          key={s.id}
                          onClick={() => setSelectedHistorySaleId(s.id)}
                          className={cn(
                            'cursor-pointer transition-colors',
                            active ? 'bg-[var(--brand-soft)]' : 'hover:bg-[var(--surface-muted)]/60',
                          )}
                        >
                          <td>
                            <p className="font-mono text-xs font-bold text-[var(--ink)]">{s.invoice_no}</p>
                            <p className="text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                              {historyDateFrom === historyDateTo
                                ? formatTimeIndo(s.created_at)
                                : formatDateTimeIndo(s.created_at)}
                            </p>
                          </td>
                          <td className="text-xs max-w-[120px] truncate">{s.customer_name || 'Umum'}</td>
                          <td>
                            <Badge tone={st.tone}>{st.label}</Badge>
                          </td>
                          <td className="text-right font-bold tabular-nums text-xs whitespace-nowrap">
                            {formatRupiah(s.grand_total)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </TableContainer>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3.5 space-y-3">
              {!selectedHistorySaleId ? (
                <div className="py-12 text-center text-xs text-[var(--ink-muted)]">
                  Klik salah satu transaksi di tabel untuk melihat detail, cetak struk, batal, atau retur.
                </div>
              ) : historyDetailQuery.isLoading ? (
                <div className="py-12 flex justify-center">
                  <Spinner />
                </div>
              ) : historyDetailQuery.data ? (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-sm font-extrabold text-[var(--ink)]">
                        {historyDetailQuery.data.sale.invoice_no}
                      </p>
                      <p className="text-xs text-[var(--ink-muted)]">
                        {formatDateTimeIndo(historyDetailQuery.data.sale.created_at)} · Kasir {historyDetailQuery.data.sale.user_name}
                      </p>
                    </div>
                    <Badge
                      tone={
                        saleStatusBadge(
                          historyDetailQuery.data.sale.status,
                          historyDetailQuery.data.sale.debt_amount,
                        ).tone
                      }
                    >
                      {
                        saleStatusBadge(
                          historyDetailQuery.data.sale.status,
                          historyDetailQuery.data.sale.debt_amount,
                        ).label
                      }
                    </Badge>
                  </div>

                <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border)] border-y border-[var(--border)] text-xs">
                  {historyDetailQuery.data.items.map((item) => (
                    <div key={item.id} className="py-1.5 flex justify-between gap-2">
                      <div className="min-w-0">
                        <p
                          className="font-semibold text-[var(--ink)] leading-snug line-clamp-2 break-words"
                          title={item.product_name}
                        >
                          {item.product_name}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {formatNumber(item.qty)} {item.unit_name} × {formatRupiah(item.unit_price)}
                          {item.returned_qty > 0 && (
                            <span className="ml-1 text-[var(--danger)]">(Retur {item.returned_qty})</span>
                          )}
                        </p>
                      </div>
                      <span className="font-bold tabular-nums shrink-0">{formatRupiah(item.line_total)}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-1 text-xs">
                  <div className="flex justify-between font-extrabold text-sm">
                    <span>Total</span>
                    <span className="tabular-nums text-[var(--brand)]">
                      {formatRupiah(historyDetailQuery.data.sale.grand_total)}
                    </span>
                  </div>
                  {historyDetailQuery.data.payments.map((p) => (
                    <div key={p.id} className="space-y-0.5 rounded-lg bg-[var(--surface-muted)]/60 px-2.5 py-1.5 text-[var(--ink-muted)]">
                      <div className="flex justify-between font-semibold text-[var(--ink)]">
                        <span>Bayar ({paymentMethodLabel(p.method)})</span>
                        <span className="tabular-nums">{formatRupiah(p.amount)}</span>
                      </div>
                      {p.bank_account_label && (
                        <div className="flex justify-between gap-2 text-[11px]">
                          <span>Rekening Tujuan Toko</span>
                          <span className="font-semibold text-[var(--ink)] text-right">{p.bank_account_label}</span>
                        </div>
                      )}
                      {p.reference && (
                        <div className="flex justify-between gap-2 text-[11px]">
                          <span>No. Referensi Pelanggan</span>
                          <span className="font-mono text-[var(--ink)] text-right break-all">{p.reference}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    size="sm"
                    variant="primary"
                    leftIcon={<Printer className="h-3.5 w-3.5" />}
                    onClick={() =>
                      void openReceiptPreview(
                        historyDetailQuery.data.sale.id,
                        historyDetailQuery.data.sale.invoice_no,
                      )
                    }
                  >
                    Struk
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FileText className="h-3.5 w-3.5" />}
                    onClick={() => void handlePrintA4(historyDetailQuery.data.sale.id)}
                  >
                    Nota A4
                  </Button>
                  {historyDetailQuery.data.sale.status !== 'VOID' &&
                    historyDetailQuery.data.sale.status !== 'RETURNED' && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                          onClick={() => openReturnDialog(historyDetailQuery.data)}
                        >
                          Retur
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          leftIcon={<XCircle className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setVoidReason('');
                            setVoidPin('');
                            setVoidError('');
                            setVoidTarget(historyDetailQuery.data);
                          }}
                        >
                          Batalkan
                        </Button>
                      </>
                    )}
                </div>
              </>
            ) : null}
          </div>
        </div>
        </div>
      </Dialog>

      {/* ===== DIALOG: VOID (PIN SUPERVISOR UNTUK KASIR) ===== */}
      <Dialog
        open={Boolean(voidTarget)}
        onClose={() => setVoidTarget(null)}
        title="Batalkan Transaksi"
        description={
          isOwnerOrManager
            ? `No. Nota ${voidTarget?.sale.invoice_no ?? ''}: stok barang dan saldo kas akan dikembalikan otomatis.`
            : `No. Nota ${voidTarget?.sale.invoice_no ?? ''}: butuh PIN Pemilik atau Manajer.`
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidTarget(null)}>
              Batal
            </Button>
            <Button variant="danger" loading={voiding} onClick={() => void handleVoidSubmit()}>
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
          {!isOwnerOrManager ? (
            <PinPad
              value={voidPin}
              onChange={setVoidPin}
              label="PIN Pemilik / Manajer"
              error={voidError}
              disabled={voiding}
            />
          ) : (
            voidError && (
              <p role="alert" className="text-xs font-semibold text-[var(--danger)]">
                {voidError}
              </p>
            )
          )}
        </div>
      </Dialog>

      {/* ===== DIALOG: RETUR PENJUALAN (PIN SUPERVISOR UNTUK KASIR) ===== */}
      <Dialog
        open={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        title="Retur Barang Penjualan"
        description={
          isOwnerOrManager
            ? `No. Nota ${returnTarget?.sale.invoice_no ?? ''}: pilih barang yang diretur.`
            : `No. Nota ${returnTarget?.sale.invoice_no ?? ''}: pilih barang retur dan masukkan PIN.`
        }
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReturnTarget(null)}>
              Batal
            </Button>
            <Button variant="primary" loading={returning} onClick={() => void handleReturnSubmit()}>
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
                          <span className="text-[var(--ink-muted)]">Jumlah retur:</span>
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

      {/* ===== DIALOG: STRUK PREVIEW & PRINT ===== */}
      <Dialog
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        title={`Nota ${receiptInvoiceNo}`}
        description={
          lastSaleChange > 0
            ? `Kembalian pelanggan: ${formatRupiah(lastSaleChange)}`
            : 'Pilih ukuran kertas thermal untuk pratinjau dan cetak.'
        }
        size="lg"
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {receiptSaleId && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  loading={waLoading}
                  leftIcon={<MessageCircle className="h-3.5 w-3.5 text-[var(--success)]" />}
                  onClick={() => void handleWhatsappReceipt(receiptSaleId, false)}
                >
                  Kirim WA
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={waLoading}
                  leftIcon={<Copy className="h-3.5 w-3.5" />}
                  onClick={() => void handleWhatsappReceipt(receiptSaleId, true)}
                >
                  Salin
                </Button>
              </>
            )}
            {store?.printer_mode === 'escpos' && (
              <Button
                size="sm"
                variant="outline"
                title="Cetak langsung ke printer thermal USB (ESC/POS)"
                onClick={() => void handleSendEscpos()}
              >
                Cetak Langsung USB
              </Button>
            )}
            {receiptSaleId && (
              <Button
                size="sm"
                variant="outline"
                leftIcon={<FileText className="h-3.5 w-3.5" />}
                onClick={() => void handlePrintA4(receiptSaleId)}
              >
                Nota A4
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              leftIcon={<Printer className="h-3.5 w-3.5" />}
              disabled={!receiptHtml}
              onClick={() => printHtmlDocument(receiptHtml, receiptPaper)}
            >
              Cetak Struk ({receiptPaper})
            </Button>
            <Button
              size="sm"
              variant="success"
              onClick={() => {
                paidDisplayUntilRef.current = 0;
                emitDisplaySnapshot(
                  createIdleDisplaySnapshot({
                    store_name: store?.name,
                    store_tagline: store?.tagline,
                    storeTagline: store?.tagline,
                    store_logo_path: store?.logo_path,
                    logoPath: store?.logo_path ?? null,
                    qris_text: store?.qris_text,
                    qrisText: store?.qris_text ?? null,
                    qrisImagePath: store?.qris_image_path ?? null,
                    bankAccounts: displayBankAccounts,
                    activePayment: null,
                    cashier_name: user?.full_name,
                  }),
                );
                setReceiptOpen(false);
              }}
            >
              Transaksi Baru
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {lastSalePoints && (lastSalePoints.earned > 0 || lastSalePoints.redeemed > 0) && (
            <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-[var(--info)]/35 bg-[var(--info-soft)] px-3 py-2 text-xs font-semibold text-[var(--info)]">
              <Gift className="h-4 w-4 shrink-0" aria-hidden="true" />
              {lastSalePoints.redeemed > 0 && (
                <span className="tabular-nums">
                  Ditukar: -{lastSalePoints.redeemed} poin ({formatRupiah(lastSalePoints.discount)})
                </span>
              )}
              {lastSalePoints.earned > 0 && (
                <span className="tabular-nums text-[var(--success)]">
                  Diperoleh: +{lastSalePoints.earned} poin member
                </span>
              )}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--ink-muted)] inline-flex items-center gap-1.5">
              <Receipt className="h-4 w-4" aria-hidden="true" />
              Lebar Kertas Struk Thermal
            </span>
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5">
              {(['58mm', '80mm'] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setReceiptPaper(w)}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-bold cursor-pointer transition-colors',
                    receiptPaper === w
                      ? 'bg-[var(--surface)] text-[var(--brand)] shadow-xs'
                      : 'text-[var(--ink-muted)]',
                  )}
                >
                  {w}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-4 min-h-[320px]">
            {receiptLoading ? (
              <div className="flex items-center justify-center">
                <Spinner label="Memuat pratinjau struk..." />
              </div>
            ) : receiptHtml ? (
              <iframe
                title="Pratinjau struk thermal"
                srcDoc={receiptHtml}
                sandbox=""
                className={cn(
                  'h-[380px] rounded-lg border border-[var(--border-strong)] bg-white shadow-sm',
                  receiptPaper === '58mm' ? 'w-[240px]' : 'w-[320px]',
                )}
              />
            ) : (
              <p className="text-xs text-[var(--ink-muted)] self-center">Pratinjau struk belum tersedia.</p>
            )}
          </div>
        </div>
      </Dialog>

      {/* ===== DIALOG: TAMBAH PELANGGAN CEPAT ===== */}
      <Dialog
        open={customerQuickModal}
        onClose={() => setCustomerQuickModal(false)}
        title="Tambah Pelanggan Cepat"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCustomerQuickModal(false)}>
              Batal
            </Button>
            <Button type="submit" form="form-quick-cust">
              Simpan & Pilih
            </Button>
          </>
        }
      >
        <form id="form-quick-cust" onSubmit={handleQuickAddCustomer} className="space-y-3">
          <Input
            label="Nama Pelanggan"
            required
            value={newCustomerName}
            onChange={(e) => setNewCustomerName(e.target.value)}
            placeholder="Contoh: Warung Bu Sari"
            autoFocus
          />
          <Input
            label="No. WhatsApp / Telepon"
            value={newCustomerPhone}
            onChange={(e) => setNewCustomerPhone(e.target.value)}
            placeholder="08xxxxxxxxxx"
          />
          <RupiahInput
            label="Limit Kasbon"
            leftAddon="Rp"
            value={newCustomerLimit}
            onValueChange={(_, digits) => setNewCustomerLimit(digits)}
          />
        </form>
      </Dialog>

      {/* Zoom QRIS Pembayaran Dialog */}
      <Dialog
        open={qrisZoomOpen}
        onClose={() => setQrisZoomOpen(false)}
        title="Scan QRIS Toko"
        description={store?.name ? `${store.name} | Minta pelanggan memindai kode QRIS di bawah` : undefined}
        size="md"
        footer={
          <Button variant="primary" onClick={() => setQrisZoomOpen(false)}>
            Tutup
          </Button>
        }
      >
        <div className="flex flex-col items-center text-center space-y-4 py-2">
          <div className="w-full rounded-2xl bg-[var(--brand-soft)] border border-[var(--brand)]/25 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--brand)]">Total Tagihan</p>
            <p className="text-2xl sm:text-3xl font-black text-[var(--brand)] tabular-nums">
              {formatRupiah(qrisZoomAmount ?? loyaltyCalc.netPayable)}
            </p>
          </div>
          {effectiveQrisSrc ? (
            <div className="rounded-2xl bg-white p-4 border border-[var(--border)] shadow-sm">
              <img
                src={effectiveQrisSrc}
                alt="QRIS Pembayaran Toko"
                className="max-h-[60vh] w-auto object-contain rounded-lg"
              />
            </div>
          ) : (
            <p className="text-sm text-[var(--ink-muted)] py-6">
              Gambar QRIS toko belum diatur di Pengaturan &gt; Rekening &amp; QRIS.
            </p>
          )}
          <p className="text-xs text-[var(--ink-muted)]">
            Pastikan pembayaran masuk, lalu selesaikan transaksi di layar kasir.
          </p>
        </div>
      </Dialog>

      {/* Layar Pembeli Chooser Dialog (PC monitor kedua vs Tablet/HP WiFi) */}
      <Dialog
        open={displayChooserOpen}
        onClose={() => setDisplayChooserOpen(false)}
        title="Buka Layar Pembeli"
        description="Tampilkan total belanja, daftar barang, QRIS, dan rekening transfer ke hadapan pelanggan."
        size="md"
        footer={
          <Button variant="secondary" onClick={() => setDisplayChooserOpen(false)}>
            Tutup
          </Button>
        }
      >
        <div className="space-y-4">
          {/* Option 1: Dual Monitor on this PC */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <Monitor className="h-4.5 w-4.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-extrabold text-[var(--ink)]">
                  1. Buka di Layar Kedua (PC ini)
                </h3>
              </div>
              <p className="mt-1 text-xs text-[var(--ink-muted)] leading-relaxed">
                Buka jendela Layar Pembeli lalu geser ke monitor kedua yang menghadap pelanggan.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                const url = `${window.location.origin}${window.location.pathname}#/display`;
                window.open(url, 'sakutoko-display', 'noopener,width=1024,height=720');
                setDisplayChooserOpen(false);
              }}
            >
              Buka di PC ini
            </Button>
          </div>

          {/* Option 2: Tablet / HP over WiFi */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Smartphone className="h-4.5 w-4.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-extrabold text-[var(--ink)]">
                  2. Tampilkan di Tablet / HP (WiFi)
                </h3>
              </div>
              <Button
                variant="ghost"
                size="sm"
                loading={displayInfoLoading}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void loadDisplayChooserInfo()}
              >
                Segarkan
              </Button>
            </div>

            {displayInfoLoading ? (
              <div className="py-8 flex justify-center">
                <Spinner label="Menyiapkan tautan & QR Layar Pembeli..." />
              </div>
            ) : displayInfo?.url ? (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
                <div className="sm:col-span-5 flex justify-center">
                  <div className="rounded-2xl bg-white p-3 border border-[var(--border)] shadow-xs">
                    {displayQrUrl ? (
                      <img
                        src={displayQrUrl}
                        alt="QR Layar Pembeli untuk Tablet atau HP"
                        className="h-40 w-40 object-contain"
                      />
                    ) : (
                      <div className="h-40 w-40 flex items-center justify-center text-xs text-slate-500">
                        Membuat QR...
                      </div>
                    )}
                  </div>
                </div>
                <div className="sm:col-span-7 space-y-2.5 min-w-0">
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                    Pastikan tablet atau HP tersambung ke <strong>WiFi yang sama</strong> dengan
                    komputer kasir ini, lalu pindai QR di samping atau buka alamat berikut:
                  </p>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/60 px-3 py-2 font-mono text-xs text-[var(--ink)] break-all select-all">
                    {displayInfo.url}
                  </div>
                  {(displayInfo.url.includes('127.0.0.1') ||
                    (wifiStatusQuery.data &&
                      (!wifiStatusQuery.data.running ||
                        wifiStatusQuery.data.is_loopback_only))) && (
                    <div className="rounded-lg bg-[var(--warning-soft)] px-2.5 py-2 text-[11px] font-medium text-[var(--warning)]">
                      {displayInfo.url.includes('127.0.0.1')
                        ? 'Komputer belum terhubung ke jaringan WiFi/LAN. Sambungkan WiFi toko terlebih dahulu agar tablet/HP dapat mengakses.'
                        : 'Akses WiFi lokal sedang dimatikan. Aktifkan server WiFi di menu Kasir HP (WiFi) agar tablet/HP dapat membuka tautan ini.'}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={
                        displayUrlCopied ? (
                          <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )
                      }
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(displayInfo.url);
                          setDisplayUrlCopied(true);
                          setTimeout(() => setDisplayUrlCopied(false), 2000);
                          addToast({
                            title: 'Tautan Layar Pembeli disalin',
                            description: 'Tempel di browser tablet atau HP pada WiFi yang sama.',
                            tone: 'success',
                          });
                        } catch {
                          addToast({ title: 'Gagal menyalin tautan', tone: 'warning' });
                        }
                      }}
                    >
                      {displayUrlCopied ? 'Tautan Disalin' : 'Salin Tautan'}
                    </Button>
                    {isOwnerOrManager && onNavigate && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setDisplayChooserOpen(false);
                          onNavigate('wifi');
                        }}
                      >
                        Pengaturan WiFi
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[var(--warning-soft)]/70 p-3.5 space-y-2.5 text-xs">
                <p className="font-semibold text-[var(--warning)]">
                  Tautan WiFi Layar Pembeli belum tersedia
                </p>
                <p className="text-[var(--ink-muted)] leading-relaxed">
                  {displayInfoError ||
                    'Nyalakan server WiFi lokal terlebih dahulu agar tablet atau HP bisa membuka Layar Pembeli.'}
                </p>
                {isOwnerOrManager && onNavigate && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setDisplayChooserOpen(false);
                      onNavigate('wifi');
                    }}
                  >
                    Buka Kasir HP (WiFi)
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={clearCartConfirm}
        onClose={() => setClearCartConfirm(false)}
        onConfirm={() => {
          resetCart();
          setClearCartConfirm(false);
        }}
        title="Kosongkan keranjang?"
        description="Semua barang yang sudah ditambahkan di keranjang akan dihapus."
        confirmLabel="Ya, Kosongkan"
      />
    </div>
  );
}
