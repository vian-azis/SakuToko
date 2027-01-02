import React, { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  Copy,
  Edit3,
  FolderTree,
  Gift,
  History,
  MessageCircle,
  Phone,
  Plus,
  Printer,
  Receipt,
  Search,
  Trash2,
  Truck,
  Users,
} from 'lucide-react';
import { ApiError, api, printHtmlDocument } from '../lib/api';
import {
  buildWaShareUrl,
  formatDateIndo,
  formatDateTimeIndo,
  formatNumber,
  formatRupiah,
  parseCurrencyInput,
  paymentMethodLabel,
  playBeep,
  terbilang,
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
  RupiahInput,
  Select,
  Skeleton,
  Spinner,
  TableContainer,
  Tabs,
  Textarea,
} from '../components/ui';
import type { MetricStripItem } from '../components/ui';
import type { Category, Customer, DebtPayment, NavRoute, Supplier } from '../types';

type RelTab = 'categories' | 'suppliers' | 'customers';

function buildKwitansiHtml(
  payment: DebtPayment,
  storeName: string,
  storeAddress: string,
  storePhone: string,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const title =
    payment.party_type === 'CUSTOMER'
      ? 'KWITANSI PELUNASAN KASBON'
      : 'BUKTI PEMBAYARAN UTANG SUPLIER';
  const partyLabel =
    payment.party_type === 'CUSTOMER' ? 'Telah diterima dari' : 'Telah dibayarkan kepada';
  const methodLabel = paymentMethodLabel(payment.method);
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>${esc(title)} - ${esc(payment.receipt_no)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #111; margin: 0; padding: 24px; background: #fff; }
  .box { max-width: 680px; margin: 0 auto; border: 2px solid #0f766e; border-radius: 10px; padding: 24px; }
  .head { display: flex; justify-content: space-between; border-bottom: 1px dashed #999; padding-bottom: 12px; margin-bottom: 16px; }
  .store h1 { margin: 0; font-size: 20px; color: #0f766e; }
  .store p { margin: 2px 0; font-size: 12px; color: #444; }
  .title { text-align: right; }
  .title h2 { margin: 0; font-size: 14px; letter-spacing: 0.5px; }
  .title .no { font-family: monospace; font-size: 13px; margin-top: 4px; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  td { padding: 6px 4px; vertical-align: top; }
  td.lbl { width: 190px; color: #555; }
  .terbilang { background: #f0fdfa; border: 1px solid #99f6e4; padding: 8px 12px; font-style: italic; font-weight: 600; border-radius: 6px; }
  .amount { font-size: 20px; font-weight: 800; color: #0f766e; margin-top: 12px; }
  .sig { display: flex; justify-content: space-between; margin-top: 32px; font-size: 12px; text-align: center; }
  .sig div { width: 180px; }
  .line { border-top: 1px solid #333; margin-top: 50px; padding-top: 4px; }
</style>
</head>
<body>
  <div class="box">
    <div class="head">
      <div class="store">
        <h1>${esc(storeName)}</h1>
        ${storeAddress ? `<p>${esc(storeAddress)}</p>` : ''}
        ${storePhone ? `<p>Telp: ${esc(storePhone)}</p>` : ''}
      </div>
      <div class="title">
        <h2>${esc(title)}</h2>
        <div class="no">${esc(payment.receipt_no)}</div>
        <p style="font-size:11px;color:#555;margin:4px 0 0;">${esc(formatDateTimeIndo(payment.created_at))}</p>
      </div>
    </div>
    <table>
      <tr><td class="lbl">${esc(partyLabel)}</td><td><strong>${esc(payment.party_name)}</strong></td></tr>
      <tr><td class="lbl">Uang sejumlah</td><td><div class="terbilang">${esc(terbilang(payment.amount))}</div></td></tr>
      <tr><td class="lbl">Metode Pembayaran</td><td>${esc(methodLabel)}</td></tr>
      <tr><td class="lbl">Saldo Sebelumnya</td><td>${formatRupiah(payment.balance_before)}</td></tr>
      <tr><td class="lbl">Sisa Saldo Setelah Bayar</td><td><strong>${formatRupiah(payment.balance_after)}</strong></td></tr>
      ${payment.notes ? `<tr><td class="lbl">Catatan</td><td>${esc(payment.notes)}</td></tr>` : ''}
    </table>
    <div class="amount">Nominal: ${formatRupiah(payment.amount)}</div>
    <div class="sig">
      <div><div class="line">${esc(payment.party_name)}</div></div>
      <div><div class="line">${esc(payment.user_name)} (Petugas)</div></div>
    </div>
  </div>
</body>
</html>`;
}

function buildKwitansiWaText(payment: DebtPayment, storeName: string): string {
  const lines = [
    `*KWITANSI PEMBAYARAN KASBON*`,
    `*${storeName}*`,
    `No. Kwitansi: ${payment.receipt_no}`,
    `Tanggal: ${formatDateTimeIndo(payment.created_at)}`,
    '',
    `Halo Bapak/Ibu *${payment.party_name}*,`,
    `Terima kasih, pembayaran kasbon Anda telah kami terima:`,
    `Nominal Bayar: *${formatRupiah(payment.amount)}*`,
    `Metode: ${paymentMethodLabel(payment.method)}`,
    `Kasbon Sebelumnya: ${formatRupiah(payment.balance_before)}`,
    `Sisa Kasbon: *${formatRupiah(payment.balance_after)}*`,
  ];
  if (payment.notes) {
    lines.push(`Catatan: ${payment.notes}`);
  }
  lines.push('', 'Terima kasih sudah berbelanja di toko kami!');
  return lines.join('\n');
}

function readCategoriesHashParams(): { tab: RelTab; filterDebt: boolean } {
  if (typeof window === 'undefined') return { tab: 'customers', filterDebt: false };
  const qIdx = window.location.hash.indexOf('?');
  if (qIdx === -1) return { tab: 'customers', filterDebt: false };
  const params = new URLSearchParams(window.location.hash.slice(qIdx + 1));
  const rawTab = params.get('tab');
  const tab: RelTab =
    rawTab === 'categories' || rawTab === 'suppliers' || rawTab === 'customers'
      ? rawTab
      : 'customers';
  const filterDebt = params.get('filter') === 'debt';
  return { tab, filterDebt };
}

export default function CategoriesSuppliersPage({
  onNavigate,
}: {
  onNavigate?: (route: NavRoute, query?: string) => void;
}) {
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const addToast = useAppStore((s) => s.addToast);
  const canManage = user?.role !== 'CASHIER';

  const initialHash = useMemo(() => readCategoriesHashParams(), []);
  const [tab, setTab] = useState<RelTab>(initialHash.tab);

  // Category state
  const [catSearch, setCatSearch] = useState('');
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catOrder, setCatOrder] = useState('0');
  const [catActive, setCatActive] = useState(true);
  const [catSaving, setCatSaving] = useState(false);
  const [deleteCatTarget, setDeleteCatTarget] = useState<Category | null>(null);

  // Supplier state
  const [supSearch, setSupSearch] = useState('');
  const [debouncedSupSearch, setDebouncedSupSearch] = useState('');
  const [supDebtOnly, setSupDebtOnly] = useState(
    initialHash.tab === 'suppliers' && initialHash.filterDebt,
  );
  const [supIncludeInactive, setSupIncludeInactive] = useState(false);
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [editingSup, setEditingSup] = useState<Supplier | null>(null);
  const [supForm, setSupForm] = useState({
    code: '',
    name: '',
    contact_person: '',
    phone: '',
    address: '',
    notes: '',
    is_active: true,
  });
  const [supSaving, setSupSaving] = useState(false);

  // Customer state
  const [custSearch, setCustSearch] = useState('');
  const [debouncedCustSearch, setDebouncedCustSearch] = useState('');
  const [custDebtOnly, setCustDebtOnly] = useState(
    initialHash.tab === 'customers' && initialHash.filterDebt,
  );

  // Sync deep-link hash params (?tab=...&filter=debt) when navigating within app
  useEffect(() => {
    const syncFromHash = () => {
      const { tab: nextTab, filterDebt } = readCategoriesHashParams();
      setTab(nextTab);
      if (filterDebt) {
        if (nextTab === 'customers') setCustDebtOnly(true);
        if (nextTab === 'suppliers') setSupDebtOnly(true);
      }
    };
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSupSearch(supSearch.trim()), 220);
    return () => clearTimeout(t);
  }, [supSearch]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedCustSearch(custSearch.trim()), 220);
    return () => clearTimeout(t);
  }, [custSearch]);

  const [custIncludeInactive, setCustIncludeInactive] = useState(false);
  const [custModalOpen, setCustModalOpen] = useState(false);
  const [editingCust, setEditingCust] = useState<Customer | null>(null);
  const [custForm, setCustForm] = useState({
    code: '',
    name: '',
    phone: '',
    address: '',
    credit_limit: '500000',
    notes: '',
    is_active: true,
  });
  const [custSaving, setCustSaving] = useState(false);

  // Debt payment modal (shared for Customer & Supplier)
  const [payParty, setPayParty] = useState<{
    partyType: 'CUSTOMER' | 'SUPPLIER';
    id: string;
    name: string;
    phone?: string;
    totalDebt: number;
  } | null>(null);
  const [payMethod, setPayMethod] = useState<'CASH' | 'TRANSFER' | 'QRIS'>('CASH');
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [lastPaymentReceipt, setLastPaymentReceipt] = useState<{
    payment: DebtPayment;
    phone?: string;
  } | null>(null);

  // Party history modal (Customer sales + installments, or Supplier payments)
  const [historyParty, setHistoryParty] = useState<{
    partyType: 'CUSTOMER' | 'SUPPLIER';
    id: string;
    name: string;
    phone?: string;
    totalDebt: number;
    creditLimit?: number;
    points?: number;
  } | null>(null);
  const [historySubTab, setHistorySubTab] = useState<'sales' | 'payments' | 'points'>('sales');
  const [waReminder, setWaReminder] = useState<{
    customerName: string;
    phone: string;
    text: string;
    waUrl: string;
  } | null>(null);
  const [waBusyId, setWaBusyId] = useState<string | null>(null);

  // Queries
  const loyaltyQuery = useQuery({
    queryKey: ['loyalty-settings'],
    queryFn: () => api.store.getLoyaltySettings(),
    staleTime: 60_000,
  });
  const loyaltyEnabled = Boolean(loyaltyQuery.data?.enabled);

  const categoriesQuery = useQuery({
    queryKey: ['categories', true],
    queryFn: () => api.categories.list(true),
  });

  const suppliersQuery = useQuery({
    queryKey: ['suppliers', debouncedSupSearch, supIncludeInactive],
    queryFn: () => api.suppliers.list(debouncedSupSearch || undefined, supIncludeInactive),
    placeholderData: keepPreviousData,
  });

  const customersQuery = useQuery({
    queryKey: ['customers', debouncedCustSearch, custIncludeInactive],
    queryFn: () => api.customers.list(debouncedCustSearch || undefined, custIncludeInactive),
    placeholderData: keepPreviousData,
  });

  const historySalesQuery = useQuery({
    queryKey: ['customer-sales', historyParty?.id],
    queryFn: () => api.sales.list({ customer_id: historyParty?.id, page_size: 30 }),
    enabled: Boolean(historyParty && historyParty.partyType === 'CUSTOMER'),
  });

  const historyPaymentsQuery = useQuery({
    queryKey: ['party-payments', historyParty?.partyType, historyParty?.id],
    queryFn: () =>
      api.debts.listPayments({
        party_type: historyParty?.partyType,
        party_id: historyParty?.id,
        page_size: 40,
      }),
    enabled: Boolean(historyParty),
  });

  const historyPointsQuery = useQuery({
    queryKey: ['customer-points', historyParty?.id],
    queryFn: () => api.customers.listPoints(historyParty!.id, 50),
    enabled: Boolean(
      historyParty && historyParty.partyType === 'CUSTOMER' && historySubTab === 'points',
    ),
  });

  const handleOpenWaReminder = async (c: Customer) => {
    setWaBusyId(c.id);
    try {
      const res = await api.printer.whatsappDebtReminder(c.id);
      setWaReminder({
        customerName: c.name,
        phone: res.phone,
        text: res.text,
        waUrl: res.wa_url,
      });
    } catch (err) {
      addToast({
        title: 'Gagal menyiapkan pengingat WA',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setWaBusyId(null);
    }
  };

  const filteredCategories = useMemo(() => {
    const q = catSearch.trim().toLowerCase();
    const list = categoriesQuery.data ?? [];
    if (!q) return list;
    return list.filter(
      (c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
    );
  }, [categoriesQuery.data, catSearch]);

  const supplierSummary = useMemo(() => {
    const list = suppliersQuery.data ?? [];
    const totalPayable = list.reduce((sum, s) => sum + s.total_debt, 0);
    const withDebt = list.filter((s) => s.total_debt > 0).length;
    return { count: list.length, totalPayable, withDebt };
  }, [suppliersQuery.data]);

  const filteredSuppliers = useMemo(() => {
    const list = suppliersQuery.data ?? [];
    return supDebtOnly ? list.filter((s) => s.total_debt > 0) : list;
  }, [suppliersQuery.data, supDebtOnly]);

  const filteredCustomers = useMemo(() => {
    const list = customersQuery.data ?? [];
    return custDebtOnly ? list.filter((c) => c.total_debt > 0) : list;
  }, [customersQuery.data, custDebtOnly]);

  const customerSummary = useMemo(() => {
    const list = customersQuery.data ?? [];
    const totalReceivable = list.reduce((sum, c) => sum + c.total_debt, 0);
    const nearLimit = list.filter(
      (c) => c.credit_limit > 0 && c.total_debt >= c.credit_limit * 0.8,
    ).length;
    return { count: list.length, totalReceivable, nearLimit };
  }, [customersQuery.data]);

  const supplierMetrics: MetricStripItem[] = useMemo(
    () => [
      { label: 'Total Suplier', value: formatNumber(supplierSummary.count, 0), tone: 'brand' },
      {
        label: 'Total Utang Suplier',
        value: formatRupiah(supplierSummary.totalPayable),
        sub: `${supplierSummary.withDebt} suplier belum lunas`,
        tone: supplierSummary.totalPayable > 0 ? 'warning' : 'success',
      },
      {
        label: 'Status Tagihan',
        value: supplierSummary.totalPayable === 0 ? 'Lunas' : 'Ada Tagihan',
        tone: supplierSummary.totalPayable === 0 ? 'success' : 'default',
      },
    ],
    [supplierSummary],
  );

  const customerMetrics: MetricStripItem[] = useMemo(
    () => [
      { label: 'Total Pelanggan', value: formatNumber(customerSummary.count, 0), tone: 'brand' },
      {
        label: 'Total Kasbon',
        value: formatRupiah(customerSummary.totalReceivable),
        sub: 'Tagihan pelanggan yang belum lunas',
        tone: customerSummary.totalReceivable > 0 ? 'warning' : 'success',
      },
      {
        label: 'Mendekati Limit',
        value: formatNumber(customerSummary.nearLimit, 0),
        sub: '80% atau lebih dari batas kasbon',
        tone: customerSummary.nearLimit > 0 ? 'danger' : 'success',
      },
    ],
    [customerSummary],
  );

  // Category CRUD handlers
  const openCatCreate = () => {
    setEditingCat(null);
    setCatName('');
    setCatDesc('');
    setCatOrder(String((categoriesQuery.data?.length ?? 0) * 10));
    setCatActive(true);
    setCatModalOpen(true);
  };
  const openCatEdit = (c: Category) => {
    setEditingCat(c);
    setCatName(c.name);
    setCatDesc(c.description);
    setCatOrder(String(c.sort_order));
    setCatActive(c.is_active);
    setCatModalOpen(true);
  };
  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catName.trim()) return;
    setCatSaving(true);
    try {
      const payload = {
        name: catName.trim(),
        description: catDesc.trim(),
        sort_order: parseInt(catOrder, 10) || 0,
        is_active: catActive,
      };
      if (editingCat) {
        await api.categories.update(editingCat.id, payload);
        addToast({ title: 'Kategori diperbarui', description: payload.name, tone: 'success' });
      } else {
        await api.categories.create(payload);
        addToast({ title: 'Kategori ditambahkan', description: payload.name, tone: 'success' });
      }
      setCatModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan kategori',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setCatSaving(false);
    }
  };
  const handleConfirmDeleteCat = async () => {
    if (!deleteCatTarget) return;
    try {
      await api.categories.remove(deleteCatTarget.id);
      setDeleteCatTarget(null);
      addToast({ title: 'Kategori dihapus', tone: 'info' });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus kategori',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    }
  };

  // Supplier CRUD handlers
  const openSupCreate = () => {
    setEditingSup(null);
    setSupForm({
      code: '',
      name: '',
      contact_person: '',
      phone: '',
      address: '',
      notes: '',
      is_active: true,
    });
    setSupModalOpen(true);
  };
  const openSupEdit = (s: Supplier) => {
    setEditingSup(s);
    setSupForm({
      code: s.code,
      name: s.name,
      contact_person: s.contact_person,
      phone: s.phone,
      address: s.address,
      notes: s.notes,
      is_active: s.is_active,
    });
    setSupModalOpen(true);
  };
  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supForm.name.trim()) return;
    setSupSaving(true);
    try {
      const payload = {
        code: supForm.code.trim() || undefined,
        name: supForm.name.trim(),
        contact_person: supForm.contact_person.trim(),
        phone: supForm.phone.trim(),
        address: supForm.address.trim(),
        notes: supForm.notes.trim(),
        is_active: supForm.is_active,
      };
      if (editingSup) {
        await api.suppliers.update(editingSup.id, payload);
        addToast({ title: 'Suplier diperbarui', description: payload.name, tone: 'success' });
      } else {
        await api.suppliers.create(payload);
        addToast({ title: 'Suplier ditambahkan', description: payload.name, tone: 'success' });
      }
      setSupModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan suplier',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setSupSaving(false);
    }
  };

  // Customer CRUD handlers
  const openCustCreate = () => {
    setEditingCust(null);
    setCustForm({
      code: '',
      name: '',
      phone: '',
      address: '',
      credit_limit: '500000',
      notes: '',
      is_active: true,
    });
    setCustModalOpen(true);
  };
  const openCustEdit = (c: Customer) => {
    setEditingCust(c);
    setCustForm({
      code: c.code,
      name: c.name,
      phone: c.phone,
      address: c.address,
      credit_limit: String(c.credit_limit),
      notes: c.notes,
      is_active: c.is_active,
    });
    setCustModalOpen(true);
  };
  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!custForm.name.trim()) return;
    setCustSaving(true);
    try {
      const payload = {
        code: custForm.code.trim() || undefined,
        name: custForm.name.trim(),
        phone: custForm.phone.trim(),
        address: custForm.address.trim(),
        credit_limit: Math.max(0, parseCurrencyInput(custForm.credit_limit)),
        notes: custForm.notes.trim(),
        is_active: custForm.is_active,
      };
      if (editingCust) {
        await api.customers.update(editingCust.id, payload);
        addToast({ title: 'Pelanggan diperbarui', description: payload.name, tone: 'success' });
      } else {
        await api.customers.create(payload);
        addToast({ title: 'Pelanggan ditambahkan', description: payload.name, tone: 'success' });
      }
      setCustModalOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan pelanggan',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setCustSaving(false);
    }
  };

  // Debt payment submit
  const handleDebtPaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payParty) return;
    const amount = parseCurrencyInput(payAmountInput);
    if (amount <= 0) {
      addToast({ title: 'Nominal bayar harus lebih dari Rp 0', tone: 'warning' });
      return;
    }
    setPaySubmitting(true);
    const partyPhone = payParty.phone;
    try {
      const receipt = await api.debts.pay({
        party_type: payParty.partyType,
        party_id: payParty.id,
        method: payMethod,
        amount,
        notes: payNotes.trim() || undefined,
      });
      playBeep('success');
      setLastPaymentReceipt({ payment: receipt, phone: partyPhone });
      setPayParty(null);
      setPayAmountInput('');
      setPayNotes('');
      addToast({
        title:
          payParty.partyType === 'CUSTOMER'
            ? 'Pembayaran kasbon diterima'
            : 'Pembayaran utang dicatat',
        description: `${receipt.receipt_no} · Sisa saldo ${formatRupiah(receipt.balance_after)}`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      void queryClient.invalidateQueries({ queryKey: ['customer-sales'] });
      void queryClient.invalidateQueries({ queryKey: ['party-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['active-shift'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      playBeep('error');
      addToast({
        title: 'Gagal mencatat pembayaran',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    } finally {
      setPaySubmitting(false);
    }
  };

  const printKwitansi = (p: DebtPayment) => {
    printHtmlDocument(
      buildKwitansiHtml(p, store?.name || 'SakuToko', store?.address || '', store?.phone || ''),
      'a4',
    );
  };

  const openKwitansiWa = (p: DebtPayment, phone?: string) => {
    const text = buildKwitansiWaText(p, store?.name || 'SakuToko');
    const url = buildWaShareUrl(phone, text);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-4">
      {/* Compact Tabs + Laporan Shortcut (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<RelTab>
          ariaLabel="Kelompok data relasi"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'customers',
              label: 'Pelanggan & Kasbon',
              icon: <Users className="h-4 w-4" />,
              badge: customersQuery.data?.length,
            },
            {
              id: 'suppliers',
              label: 'Suplier & Utang',
              icon: <Truck className="h-4 w-4" />,
              badge: suppliersQuery.data?.length,
            },
            {
              id: 'categories',
              label: 'Kategori Barang',
              icon: <FolderTree className="h-4 w-4" />,
              badge: categoriesQuery.data?.length,
            },
          ]}
        />
        {onNavigate && (
          <Button variant="outline" size="sm" onClick={() => onNavigate('reports', 'tab=debts')}>
            Laporan Kasbon &amp; Utang
          </Button>
        )}
      </div>

      {/* ===== TAB 1: KATEGORI BARANG ===== */}
      {tab === 'categories' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <Input
              type="search"
              value={catSearch}
              onChange={(e) => setCatSearch(e.target.value)}
              placeholder="Cari kategori barang..."
              leftAddon={<Search className="h-4 w-4" />}
              wrapperClassName="w-full sm:w-80"
            />
            {canManage && (
              <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCatCreate}>
                Tambah Kategori
              </Button>
            )}
          </div>

          <Card padding="none" className="overflow-hidden">
            {categoriesQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<FolderTree className="h-6 w-6" />}
                  title="Gagal memuat daftar kategori"
                  action={
                    <Button variant="secondary" onClick={() => void categoriesQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : categoriesQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-11" />
                ))}
              </div>
            ) : filteredCategories.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<FolderTree className="h-6 w-6" />}
                  title="Belum ada kategori barang"
                  description="Buat kategori seperti Sembako, Minuman, ATK, atau Obat Pertanian agar kasir lebih cepat."
                />
              </div>
            ) : (
              <TableContainer ariaLabel="Tabel kategori barang" className="border-0 rounded-none">
                <thead>
                  <tr>
                    <th>Nama Kategori</th>
                    <th>Deskripsi</th>
                    <th className="text-center">Jumlah Barang</th>
                    <th className="text-center">Urutan</th>
                    <th>Status</th>
                    <th className="text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCategories.map((c) => (
                    <tr key={c.id}>
                      <td className="font-bold text-sm text-[var(--ink)]">{c.name}</td>
                      <td className="text-xs text-[var(--ink-muted)]">{c.description || '-'}</td>
                      <td className="text-center">
                        <Badge tone="brand" className="tabular-nums">
                          {c.product_count} barang
                        </Badge>
                      </td>
                      <td className="text-center text-xs tabular-nums text-[var(--ink-muted)]">
                        {c.sort_order}
                      </td>
                      <td>
                        <Badge tone={c.is_active ? 'success' : 'neutral'}>
                          {c.is_active ? 'Aktif' : 'Nonaktif'}
                        </Badge>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {canManage ? (
                          <div className="inline-flex gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-10 w-10"
                              aria-label={`Edit ${c.name}`}
                              onClick={() => openCatEdit(c)}
                            >
                              <Edit3 className="h-4 w-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-10 w-10 text-[var(--danger)]"
                              aria-label={`Hapus ${c.name}`}
                              onClick={() => setDeleteCatTarget(c)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--ink-subtle)]">Lihat saja</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </Card>
        </div>
      )}

      {/* ===== TAB 2: SUPLIER & UTANG ===== */}
      {tab === 'suppliers' && (
        <div className="space-y-4">
          <MetricStrip items={supplierMetrics} />

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="search"
                value={supSearch}
                onChange={(e) => setSupSearch(e.target.value)}
                placeholder="Cari nama, kode, atau telepon suplier..."
                leftAddon={<Search className="h-4 w-4" />}
                wrapperClassName="w-full sm:w-80"
              />
              <button
                type="button"
                onClick={() => setSupDebtOnly((v) => !v)}
                className={cn(
                  'min-h-10 rounded-full border px-3.5 text-xs font-semibold cursor-pointer transition-colors',
                  supDebtOnly
                    ? 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]',
                )}
              >
                Punya Utang Saja
              </button>
              <label className="inline-flex min-h-10 items-center gap-2 text-xs font-semibold text-[var(--ink-muted)] cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={supIncludeInactive}
                  onChange={(e) => setSupIncludeInactive(e.target.checked)}
                />
                Tampilkan Nonaktif
              </label>
            </div>
            {canManage && (
              <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openSupCreate}>
                Tambah Suplier
              </Button>
            )}
          </div>

          <Card padding="none" className="overflow-hidden">
            {suppliersQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<Truck className="h-6 w-6" />}
                  title="Gagal memuat daftar suplier"
                  action={
                    <Button variant="secondary" onClick={() => void suppliersQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : suppliersQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12" />
                ))}
              </div>
            ) : filteredSuppliers.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Truck className="h-6 w-6" />}
                  title={
                    supDebtOnly
                      ? 'Tidak ada suplier dengan sisa utang'
                      : 'Belum ada data suplier'
                  }
                  description={
                    supDebtOnly
                      ? 'Semua utang suplier sudah lunas.'
                      : 'Tambahkan distributor langganan untuk mempermudah kulakan & pencatatan tempo.'
                  }
                />
              </div>
            ) : (
              <TableContainer
                ariaLabel="Tabel suplier dan utang suplier"
                className="border-0 rounded-none"
              >
                <thead>
                  <tr>
                    <th>Suplier</th>
                    <th>Kontak / Sales</th>
                    <th>Alamat</th>
                    <th className="text-right">Utang Suplier</th>
                    <th>Status</th>
                    <th className="text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSuppliers.map((s) => (
                    <tr key={s.id} className={!s.is_active ? 'opacity-65' : undefined}>
                      <td>
                        <p className="font-bold text-sm text-[var(--ink)]">{s.name}</p>
                        <p className="font-mono text-[11px] text-[var(--ink-subtle)]">{s.code}</p>
                      </td>
                      <td className="text-xs">
                        <p className="font-semibold text-[var(--ink)]">
                          {s.contact_person || '-'}
                        </p>
                        {s.phone && (
                          <p className="text-[var(--ink-muted)] inline-flex items-center gap-1">
                            <Phone className="h-3 w-3" aria-hidden="true" />
                            {s.phone}
                          </p>
                        )}
                      </td>
                      <td className="text-xs text-[var(--ink-muted)] max-w-[240px] truncate">
                        {s.address || '-'}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {s.total_debt > 0 ? (
                          <Badge tone="warning" className="tabular-nums font-bold">
                            {formatRupiah(s.total_debt)}
                          </Badge>
                        ) : (
                          <Badge tone="success">Lunas</Badge>
                        )}
                      </td>
                      <td>
                        <Badge tone={s.is_active ? 'brand' : 'neutral'}>
                          {s.is_active ? 'Aktif' : 'Nonaktif'}
                        </Badge>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {canManage && s.total_debt > 0 && (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => {
                                setPayParty({
                                  partyType: 'SUPPLIER',
                                  id: s.id,
                                  name: s.name,
                                  phone: s.phone,
                                  totalDebt: s.total_debt,
                                });
                                setPayAmountInput(String(s.total_debt));
                                setPayMethod('TRANSFER');
                                setPayNotes('');
                              }}
                            >
                              Bayar Utang
                            </Button>
                          )}
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-10 w-10"
                            title="Riwayat pembayaran"
                            aria-label={`Riwayat ${s.name}`}
                            onClick={() => {
                              setHistoryParty({
                                partyType: 'SUPPLIER',
                                id: s.id,
                                name: s.name,
                                phone: s.phone,
                                totalDebt: s.total_debt,
                              });
                              setHistorySubTab('payments');
                            }}
                          >
                            <History className="h-4 w-4" />
                          </Button>
                          {canManage && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-10 w-10"
                              aria-label={`Edit ${s.name}`}
                              onClick={() => openSupEdit(s)}
                            >
                              <Edit3 className="h-4 w-4" />
                            </Button>
                          )}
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

      {/* ===== TAB 3: PELANGGAN & KASBON ===== */}
      {tab === 'customers' && (
        <div className="space-y-4">
          <MetricStrip items={customerMetrics} />

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="search"
                value={custSearch}
                onChange={(e) => setCustSearch(e.target.value)}
                placeholder="Cari nama, kode, atau HP pelanggan..."
                leftAddon={<Search className="h-4 w-4" />}
                wrapperClassName="w-full sm:w-80"
              />
              <button
                type="button"
                onClick={() => setCustDebtOnly((v) => !v)}
                className={cn(
                  'min-h-10 rounded-full border px-3.5 text-xs font-semibold cursor-pointer transition-colors',
                  custDebtOnly
                    ? 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]',
                )}
              >
                Punya Kasbon Saja
              </button>
              <label className="inline-flex min-h-10 items-center gap-2 text-xs font-semibold text-[var(--ink-muted)] cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={custIncludeInactive}
                  onChange={(e) => setCustIncludeInactive(e.target.checked)}
                />
                Nonaktif
              </label>
            </div>
            <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCustCreate}>
              Tambah Pelanggan
            </Button>
          </div>

          <Card padding="none" className="overflow-hidden">
            {customersQuery.isError ? (
              <div className="p-6">
                <EmptyState
                  icon={<Users className="h-6 w-6" />}
                  title="Gagal memuat daftar pelanggan"
                  action={
                    <Button variant="secondary" onClick={() => void customersQuery.refetch()}>
                      Coba Lagi
                    </Button>
                  }
                />
              </div>
            ) : customersQuery.isLoading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12" />
                ))}
              </div>
            ) : filteredCustomers.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Users className="h-6 w-6" />}
                  title="Belum ada pelanggan ditemukan"
                  description="Daftarkan pelanggan tetap untuk mengatur limit kasbon dan riwayat transaksi."
                />
              </div>
            ) : (
              <TableContainer
                ariaLabel="Tabel pelanggan dan kasbon"
                className="border-0 rounded-none"
              >
                <thead>
                  <tr>
                    <th>Pelanggan</th>
                    <th className="hidden xl:table-cell">Telepon / Alamat</th>
                    <th className="min-w-[165px]">Kasbon &amp; Limit</th>
                    {loyaltyEnabled && <th className="text-center">Poin</th>}
                    <th className="hidden 2xl:table-cell">Status</th>
                    <th className="text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCustomers.map((c) => {
                    const ratio =
                      c.credit_limit > 0 ? Math.min(100, (c.total_debt / c.credit_limit) * 100) : 0;
                    const over = c.credit_limit > 0 && c.total_debt > c.credit_limit;
                    return (
                      <tr key={c.id} className={!c.is_active ? 'opacity-65' : undefined}>
                        <td className="min-w-[165px] max-w-[230px]">
                          <div className="flex flex-wrap items-start gap-1">
                            <p
                              className="font-bold text-sm text-[var(--ink)] leading-snug line-clamp-2 break-words"
                              title={c.name}
                            >
                              {c.name}
                            </p>
                            {!c.is_active && (
                              <Badge tone="neutral" className="px-1.5 py-0 text-[10px] 2xl:hidden shrink-0">
                                Nonaktif
                              </Badge>
                            )}
                          </div>
                          <p className="font-mono text-[11px] text-[var(--ink-subtle)]">{c.code}</p>
                          {(c.phone || c.address) && (
                            <div className="xl:hidden mt-0.5 space-y-0.5 text-[11px] text-[var(--ink-muted)]">
                              {c.phone && <p className="truncate">{c.phone}</p>}
                              {c.address && (
                                <p
                                  className="text-[var(--ink-subtle)] line-clamp-1 break-words"
                                  title={c.address}
                                >
                                  {c.address}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="hidden xl:table-cell text-xs max-w-[170px]">
                          <p className="text-[var(--ink)] truncate">{c.phone || '-'}</p>
                          <p
                            className="text-[var(--ink-muted)] line-clamp-2 break-words"
                            title={c.address || undefined}
                          >
                            {c.address || ''}
                          </p>
                        </td>
                        <td>
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                              <span
                                className={cn(
                                  'font-bold whitespace-nowrap',
                                  over
                                    ? 'text-[var(--danger)]'
                                    : c.total_debt > 0
                                      ? 'text-[var(--warning)]'
                                      : 'text-[var(--success)]',
                                )}
                              >
                                {formatRupiah(c.total_debt)}
                              </span>
                              <span className="text-[var(--ink-subtle)] whitespace-nowrap">
                                Limit {formatRupiah(c.credit_limit)}
                              </span>
                            </div>
                            <div className="h-2 w-full rounded-full bg-[var(--surface-hover)] overflow-hidden">
                              <div
                                className={cn(
                                  'h-full rounded-full transition-all',
                                  over || ratio >= 90
                                    ? 'bg-[var(--danger)]'
                                    : ratio >= 60
                                      ? 'bg-[var(--warning)]'
                                      : 'bg-[var(--success)]',
                                )}
                                style={{ width: `${c.total_debt > 0 ? Math.max(6, ratio) : 0}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        {loyaltyEnabled && (
                          <td className="text-center whitespace-nowrap">
                            <Badge tone={c.points > 0 ? 'brand' : 'neutral'} className="tabular-nums">
                              <Gift className="h-3 w-3" aria-hidden="true" />
                              {formatNumber(c.points)}
                            </Badge>
                          </td>
                        )}
                        <td className="hidden 2xl:table-cell">
                          <Badge tone={c.is_active ? 'brand' : 'neutral'}>
                            {c.is_active ? 'Aktif' : 'Nonaktif'}
                          </Badge>
                        </td>
                        <td className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {c.total_debt > 0 && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="px-2.5"
                                  loading={waBusyId === c.id}
                                  leftIcon={
                                    <MessageCircle className="h-3.5 w-3.5 text-[var(--success)]" />
                                  }
                                  title="Tagih kasbon via WhatsApp"
                                  onClick={() => void handleOpenWaReminder(c)}
                                >
                                  Tagih WA
                                </Button>
                                <Button
                                  size="sm"
                                  variant="primary"
                                  className="px-2.5"
                                  onClick={() => {
                                    setPayParty({
                                      partyType: 'CUSTOMER',
                                      id: c.id,
                                      name: c.name,
                                      phone: c.phone,
                                      totalDebt: c.total_debt,
                                    });
                                    setPayAmountInput(String(c.total_debt));
                                    setPayMethod('CASH');
                                    setPayNotes('');
                                  }}
                                >
                                  Bayar Kasbon
                                </Button>
                              </>
                            )}
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-10 w-10"
                              title="Riwayat belanja dan cicilan"
                              aria-label={`Riwayat ${c.name}`}
                              onClick={() => {
                                setHistoryParty({
                                  partyType: 'CUSTOMER',
                                  id: c.id,
                                  name: c.name,
                                  phone: c.phone,
                                  totalDebt: c.total_debt,
                                  creditLimit: c.credit_limit,
                                  points: c.points,
                                });
                                setHistorySubTab('sales');
                              }}
                            >
                              <History className="h-4 w-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-10 w-10"
                              aria-label={`Edit ${c.name}`}
                              onClick={() => openCustEdit(c)}
                            >
                              <Edit3 className="h-4 w-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </TableContainer>
            )}
          </Card>
        </div>
      )}

      {/* ===== DIALOG: KATEGORI BARANG ===== */}
      <Dialog
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title={editingCat ? 'Edit Kategori Barang' : 'Tambah Kategori Barang'}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCatModalOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="cat-form" loading={catSaving}>
              Simpan
            </Button>
          </>
        }
      >
        <form id="cat-form" onSubmit={handleSaveCategory} className="space-y-3">
          <Input
            label="Nama Kategori"
            required
            value={catName}
            onChange={(e) => setCatName(e.target.value)}
            placeholder="Contoh: Sembako"
            autoFocus
          />
          <Textarea
            label="Deskripsi (opsional)"
            rows={2}
            value={catDesc}
            onChange={(e) => setCatDesc(e.target.value)}
            placeholder="Beras, minyak, gula, tepung, dll."
          />
          <div className="grid grid-cols-2 gap-3 items-end">
            <Input
              label="Urutan Tampil"
              type="number"
              value={catOrder}
              onChange={(e) => setCatOrder(e.target.value)}
              className="tabular-nums"
            />
            <label className="inline-flex items-center gap-2 min-h-10 text-sm font-semibold text-[var(--ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={catActive}
                onChange={(e) => setCatActive(e.target.checked)}
              />
              Aktif
            </label>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteCatTarget)}
        onClose={() => setDeleteCatTarget(null)}
        onConfirm={handleConfirmDeleteCat}
        title="Hapus kategori?"
        description={
          deleteCatTarget && deleteCatTarget.product_count > 0
            ? `Kategori "${deleteCatTarget.name}" masih dipakai oleh ${deleteCatTarget.product_count} barang. Barang-barang tersebut tetap tersimpan tanpa kategori.`
            : `Kategori "${deleteCatTarget?.name}" akan dihapus permanen.`
        }
        confirmLabel="Ya, Hapus"
      />

      {/* ===== DIALOG: SUPLIER ===== */}
      <Dialog
        open={supModalOpen}
        onClose={() => setSupModalOpen(false)}
        title={editingSup ? 'Edit Suplier' : 'Tambah Suplier'}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSupModalOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="sup-form" loading={supSaving}>
              Simpan
            </Button>
          </>
        }
      >
        <form
          id="sup-form"
          onSubmit={handleSaveSupplier}
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          <Input
            label="Nama Suplier / Distributor"
            required
            value={supForm.name}
            onChange={(e) => setSupForm((f) => ({ ...f, name: e.target.value }))}
            wrapperClassName="sm:col-span-2"
            autoFocus
          />
          <Input
            label="Kode (opsional)"
            value={supForm.code}
            onChange={(e) => setSupForm((f) => ({ ...f, code: e.target.value }))}
            placeholder="Otomatis jika kosong"
            className="font-mono"
          />
          <Input
            label="Nama Kontak / Sales"
            value={supForm.contact_person}
            onChange={(e) => setSupForm((f) => ({ ...f, contact_person: e.target.value }))}
          />
          <Input
            label="No. Telepon / WhatsApp"
            value={supForm.phone}
            onChange={(e) => setSupForm((f) => ({ ...f, phone: e.target.value }))}
          />
          <div className="flex items-end">
            <label className="inline-flex items-center gap-2 min-h-10 text-sm font-semibold text-[var(--ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={supForm.is_active}
                onChange={(e) => setSupForm((f) => ({ ...f, is_active: e.target.checked }))}
              />
              Suplier Aktif
            </label>
          </div>
          <Textarea
            label="Alamat"
            rows={2}
            value={supForm.address}
            onChange={(e) => setSupForm((f) => ({ ...f, address: e.target.value }))}
            wrapperClassName="sm:col-span-2"
          />
          <Textarea
            label="Catatan (mis: jadwal kirim / no rekening)"
            rows={2}
            value={supForm.notes}
            onChange={(e) => setSupForm((f) => ({ ...f, notes: e.target.value }))}
            wrapperClassName="sm:col-span-2"
          />
        </form>
      </Dialog>

      {/* ===== DIALOG: PELANGGAN ===== */}
      <Dialog
        open={custModalOpen}
        onClose={() => setCustModalOpen(false)}
        title={editingCust ? 'Edit Pelanggan' : 'Tambah Pelanggan'}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCustModalOpen(false)}>
              Batal
            </Button>
            <Button type="submit" form="cust-form" loading={custSaving}>
              Simpan
            </Button>
          </>
        }
      >
        <form
          id="cust-form"
          onSubmit={handleSaveCustomer}
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          <Input
            label="Nama Pelanggan"
            required
            value={custForm.name}
            onChange={(e) => setCustForm((f) => ({ ...f, name: e.target.value }))}
            wrapperClassName="sm:col-span-2"
            autoFocus
          />
          <Input
            label="Kode (opsional)"
            value={custForm.code}
            onChange={(e) => setCustForm((f) => ({ ...f, code: e.target.value }))}
            placeholder="Otomatis jika kosong"
            className="font-mono"
          />
          <Input
            label="No. Telepon / WhatsApp"
            value={custForm.phone}
            onChange={(e) => setCustForm((f) => ({ ...f, phone: e.target.value }))}
          />
          <RupiahInput
            label="Batas Maksimal Kasbon"
            leftAddon="Rp"
            value={custForm.credit_limit}
            onValueChange={(_, digits) => setCustForm((f) => ({ ...f, credit_limit: digits }))}
            className="font-bold"
          />
          <div className="flex items-end">
            <label className="inline-flex items-center gap-2 min-h-10 text-sm font-semibold text-[var(--ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={custForm.is_active}
                onChange={(e) => setCustForm((f) => ({ ...f, is_active: e.target.checked }))}
              />
              Pelanggan Aktif
            </label>
          </div>
          <Textarea
            label="Alamat"
            rows={2}
            value={custForm.address}
            onChange={(e) => setCustForm((f) => ({ ...f, address: e.target.value }))}
            wrapperClassName="sm:col-span-2"
          />
          <Textarea
            label="Catatan"
            rows={2}
            value={custForm.notes}
            onChange={(e) => setCustForm((f) => ({ ...f, notes: e.target.value }))}
            wrapperClassName="sm:col-span-2"
          />
        </form>
      </Dialog>

      {/* ===== DIALOG: BAYAR UTANG / CICILAN KASBON ===== */}
      <Dialog
        open={Boolean(payParty)}
        onClose={() => setPayParty(null)}
        title={payParty?.partyType === 'CUSTOMER' ? 'Bayar Kasbon Pelanggan' : 'Bayar Utang Suplier'}
        description={
          payParty ? `${payParty.name} · Sisa saldo: ${formatRupiah(payParty.totalDebt)}` : ''
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPayParty(null)}>
              Batal
            </Button>
            <Button type="submit" form="debt-pay-form" variant="success" loading={paySubmitting}>
              Simpan Pembayaran
            </Button>
          </>
        }
      >
        {payParty && (
          <form id="debt-pay-form" onSubmit={handleDebtPaySubmit} className="space-y-3.5">
            <div className="rounded-xl bg-[var(--warning-soft)]/70 p-3 flex items-center justify-between text-sm">
              <span className="text-[var(--ink-muted)] font-medium">Sisa Saldo</span>
              <span className="font-black text-[var(--warning)] tabular-nums">
                {formatRupiah(payParty.totalDebt)}
              </span>
            </div>
            <RupiahInput
              label="Nominal Pembayaran"
              leftAddon="Rp"
              required
              value={payAmountInput}
              onValueChange={(_, digits) => setPayAmountInput(digits)}
              className="text-lg font-black"
              autoFocus
            />
            <div className="flex flex-wrap gap-1.5">
              {[0.25, 0.5, 1].map((frac) => (
                <Button
                  key={frac}
                  type="button"
                  size="sm"
                  variant={frac === 1 ? 'primary' : 'outline'}
                  onClick={() => setPayAmountInput(String(Math.round(payParty.totalDebt * frac)))}
                >
                  {frac === 1 ? 'Bayar Lunas' : `${Math.round(frac * 100)}%`}
                </Button>
              ))}
            </div>
            <Select
              label="Metode Pembayaran"
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as 'CASH' | 'TRANSFER' | 'QRIS')}
            >
              <option value="CASH">Tunai</option>
              <option value="TRANSFER">Transfer Bank</option>
              <option value="QRIS">QRIS</option>
            </Select>
            <Input
              label="Catatan (opsional)"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              placeholder="Misal: titip bayar via BCA / cicilan ke-2"
            />
          </form>
        )}
      </Dialog>

      {/* ===== DIALOG: KWITANSI BERHASIL (+ KIRIM KWITANSI WA) ===== */}
      <Dialog
        open={Boolean(lastPaymentReceipt)}
        onClose={() => setLastPaymentReceipt(null)}
        title="Kwitansi Pembayaran Tersimpan"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setLastPaymentReceipt(null)}>
              Selesai
            </Button>
            {lastPaymentReceipt && lastPaymentReceipt.payment.party_type === 'CUSTOMER' && (
              <Button
                variant="success"
                leftIcon={<MessageCircle className="h-4 w-4" />}
                onClick={() =>
                  openKwitansiWa(lastPaymentReceipt.payment, lastPaymentReceipt.phone)
                }
              >
                Kirim Kwitansi WA
              </Button>
            )}
            {lastPaymentReceipt && (
              <Button
                variant="primary"
                leftIcon={<Printer className="h-4 w-4" />}
                onClick={() => printKwitansi(lastPaymentReceipt.payment)}
              >
                Cetak Kwitansi
              </Button>
            )}
          </>
        }
      >
        {lastPaymentReceipt && (
          <div className="space-y-2.5 text-sm">
            <div className="rounded-xl bg-[var(--success-soft)] p-3.5 text-center">
              <p className="font-mono text-xs font-bold text-[var(--success)]">
                {lastPaymentReceipt.payment.receipt_no}
              </p>
              <p className="text-2xl font-black text-[var(--success)] tabular-nums mt-1">
                {formatRupiah(lastPaymentReceipt.payment.amount)}
              </p>
              <p className="text-xs italic text-[var(--ink-muted)] mt-1">
                &ldquo;{terbilang(lastPaymentReceipt.payment.amount)}&rdquo;
              </p>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-[var(--ink-muted)]">Sisa Saldo Setelah Bayar</span>
              <span className="font-bold tabular-nums">
                {formatRupiah(lastPaymentReceipt.payment.balance_after)}
              </span>
            </div>
          </div>
        )}
      </Dialog>

      {/* ===== DIALOG: RIWAYAT TRANSAKSI & CICILAN ===== */}
      <Dialog
        open={Boolean(historyParty)}
        onClose={() => setHistoryParty(null)}
        title={`Riwayat: ${historyParty?.name ?? ''}`}
        description={
          historyParty
            ? `Sisa saldo: ${formatRupiah(historyParty.totalDebt)}${
                historyParty.creditLimit !== undefined
                  ? ` · Limit: ${formatRupiah(historyParty.creditLimit)}`
                  : ''
              }`
            : ''
        }
        size="lg"
      >
        {historyParty && (
          <div className="space-y-3">
            {historyParty.partyType === 'CUSTOMER' && (
              <Tabs<'sales' | 'payments' | 'points'>
                ariaLabel="Riwayat pelanggan"
                variant="pill"
                value={historySubTab}
                onChange={setHistorySubTab}
                tabs={[
                  { id: 'sales', label: 'Riwayat Belanja', icon: <Receipt className="h-4 w-4" /> },
                  {
                    id: 'payments',
                    label: 'Riwayat Cicilan',
                    icon: <Banknote className="h-4 w-4" />,
                  },
                  ...(loyaltyEnabled || (historyParty.points ?? 0) > 0
                    ? [
                        {
                          id: 'points' as const,
                          label: 'Riwayat Poin',
                          icon: <Gift className="h-4 w-4" />,
                          badge: historyParty.points,
                        },
                      ]
                    : []),
                ]}
              />
            )}

            {historySubTab === 'points' && historyParty.partyType === 'CUSTOMER' ? (
              historyPointsQuery.isLoading ? (
                <div className="py-8 flex justify-center">
                  <Spinner />
                </div>
              ) : (historyPointsQuery.data ?? []).length === 0 ? (
                <EmptyState
                  icon={<Gift className="h-6 w-6" />}
                  title="Belum ada mutasi poin pelanggan"
                  description="Poin otomatis bertambah dari transaksi selesai saat program poin aktif."
                />
              ) : (
                <TableContainer ariaLabel="Riwayat poin pelanggan" maxHeightClass="max-h-80">
                  <thead>
                    <tr>
                      <th>Tanggal</th>
                      <th>Keterangan</th>
                      <th className="text-right">Perubahan</th>
                      <th className="text-right">Saldo Akhir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(historyPointsQuery.data ?? []).map((pt) => (
                      <tr key={pt.id}>
                        <td className="text-xs text-[var(--ink-muted)] whitespace-nowrap">
                          {formatDateTimeIndo(pt.created_at)}
                        </td>
                        <td className="text-xs">{pt.reason}</td>
                        <td
                          className={cn(
                            'text-right text-xs font-extrabold tabular-nums',
                            pt.delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]',
                          )}
                        >
                          {pt.delta >= 0 ? `+${formatNumber(pt.delta)}` : formatNumber(pt.delta)}
                        </td>
                        <td className="text-right text-xs font-bold tabular-nums">
                          {formatNumber(pt.balance_after)} poin
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )
            ) : historySubTab === 'sales' && historyParty.partyType === 'CUSTOMER' ? (
              historySalesQuery.isLoading ? (
                <div className="py-8 flex justify-center">
                  <Spinner />
                </div>
              ) : (historySalesQuery.data?.items ?? []).length === 0 ? (
                <EmptyState title="Belum ada riwayat belanja" />
              ) : (
                <TableContainer ariaLabel="Riwayat belanja pelanggan" maxHeightClass="max-h-80">
                  <thead>
                    <tr>
                      <th>No. Nota / Tanggal</th>
                      <th>Status</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Kasbon</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(historySalesQuery.data?.items ?? []).map((s) => (
                      <tr key={s.id}>
                        <td>
                          <p className="font-mono text-xs font-bold">{s.invoice_no}</p>
                          <p className="text-[11px] text-[var(--ink-muted)]">
                            {formatDateIndo(s.created_at)}
                          </p>
                        </td>
                        <td>
                          <Badge
                            tone={
                              s.status === 'VOID' || s.status === 'RETURNED'
                                ? 'danger'
                                : s.status === 'PARTIAL_RETURN'
                                  ? 'warning'
                                  : 'success'
                            }
                          >
                            {s.status === 'COMPLETED'
                              ? 'Selesai'
                              : s.status === 'VOID'
                                ? 'Dibatalkan'
                                : s.status === 'PARTIAL_RETURN'
                                  ? 'Retur Sebagian'
                                  : s.status === 'RETURNED'
                                    ? 'Diretur'
                                    : s.status}
                          </Badge>
                        </td>
                        <td className="text-right text-xs font-bold tabular-nums">
                          {formatRupiah(s.grand_total)}
                        </td>
                        <td className="text-right text-xs tabular-nums text-[var(--warning)] font-semibold">
                          {s.debt_amount > 0 ? formatRupiah(s.debt_amount) : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )
            ) : historyPaymentsQuery.isLoading ? (
              <div className="py-8 flex justify-center">
                <Spinner />
              </div>
            ) : (historyPaymentsQuery.data?.items ?? []).length === 0 ? (
              <EmptyState title="Belum ada riwayat pembayaran" />
            ) : (
              <TableContainer ariaLabel="Riwayat cicilan dan pembayaran" maxHeightClass="max-h-80">
                <thead>
                  <tr>
                    <th>No. Kwitansi</th>
                    <th>Tanggal</th>
                    <th>Metode</th>
                    <th className="text-right">Nominal</th>
                    <th className="text-right">Sisa Saldo</th>
                    <th className="text-right">Kwitansi</th>
                  </tr>
                </thead>
                <tbody>
                  {(historyPaymentsQuery.data?.items ?? []).map((p) => (
                    <tr key={p.id}>
                      <td className="font-mono text-xs font-bold">{p.receipt_no}</td>
                      <td className="text-xs text-[var(--ink-muted)]">
                        {formatDateTimeIndo(p.created_at)}
                      </td>
                      <td className="text-xs">{paymentMethodLabel(p.method)}</td>
                      <td className="text-right text-xs font-bold tabular-nums text-[var(--success)]">
                        {formatRupiah(p.amount)}
                      </td>
                      <td className="text-right text-xs tabular-nums">
                        {formatRupiah(p.balance_after)}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {p.party_type === 'CUSTOMER' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              leftIcon={
                                <MessageCircle className="h-3.5 w-3.5 text-[var(--success)]" />
                              }
                              onClick={() => openKwitansiWa(p, historyParty.phone)}
                            >
                              WA
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            leftIcon={<Printer className="h-3.5 w-3.5" />}
                            onClick={() => printKwitansi(p)}
                          >
                            Cetak
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </div>
        )}
      </Dialog>

      {/* ===== DIALOG: PENGINGAT KASBON WHATSAPP ===== */}
      <Dialog
        open={Boolean(waReminder)}
        onClose={() => setWaReminder(null)}
        title={`Pengingat Kasbon: ${waReminder?.customerName ?? ''}`}
        description={
          waReminder?.phone
            ? `Tujuan WhatsApp: ${waReminder.phone}`
            : 'Nomor HP belum diisi. Anda bisa menyalin teks atau pilih kontak di WhatsApp.'
        }
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setWaReminder(null)}>
              Tutup
            </Button>
            <Button
              variant="outline"
              leftIcon={<Copy className="h-4 w-4" />}
              onClick={() => {
                if (!waReminder) return;
                void navigator.clipboard
                  .writeText(waReminder.text)
                  .then(() => {
                    addToast({
                      title: 'Pesan disalin',
                      description: 'Siap ditempel ke WhatsApp.',
                      tone: 'success',
                    });
                  })
                  .catch(() => {
                    addToast({
                      title: 'Gagal menyalin otomatis',
                      description: 'Salin teks secara manual dari kotak di bawah.',
                      tone: 'warning',
                    });
                  });
              }}
            >
              Salin Teks
            </Button>
            <Button
              variant="success"
              leftIcon={<MessageCircle className="h-4 w-4" />}
              onClick={() => {
                if (!waReminder) return;
                window.open(waReminder.waUrl, '_blank', 'noopener,noreferrer');
              }}
            >
              Buka WhatsApp
            </Button>
          </>
        }
      >
        <pre className="whitespace-pre-wrap rounded-xl bg-[var(--surface-muted)]/60 p-4 text-xs font-sans leading-relaxed text-[var(--ink)]">
          {waReminder?.text ?? ''}
        </pre>
      </Dialog>
    </div>
  );
}
