import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Plus,
  RotateCcw,
  Trash2,
  Wallet,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import {
  formatDateIndo,
  formatRupiah,
  paymentMethodLabel,
  toIsoDateInput,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  MetricStrip,
  Pagination,
  RupiahInput,
  Select,
  Spinner,
  TableContainer,
} from '../components/ui';
import type { CashEntry, NavRoute } from '../types';

type PeriodPreset = 'today' | '7d' | 'month' | 'all' | 'custom';
type EntryTypeFilter = '' | 'EXPENSE' | 'INCOME';
type CashMethod = 'CASH' | 'TRANSFER' | 'QRIS';

const EXPENSE_PRESETS = [
  'Listrik & Air',
  'Plastik & Kemasan',
  'Gaji Karyawan',
  'Bensin / Ongkir',
  'Makan & Minum Toko',
  'Sewa & Keamanan',
  'Tarik Prive',
  'Perawatan & Lainnya',
];

const INCOME_PRESETS = [
  'Setor Modal',
  'Bonus Suplier',
  'Pendapatan Jasa',
  'Cashback / Rebate',
  'Lain-lain',
];

const PAYMENT_OPTIONS: { id: CashMethod; label: string }[] = [
  { id: 'CASH', label: 'Tunai' },
  { id: 'TRANSFER', label: 'Transfer' },
  { id: 'QRIS', label: 'QRIS' },
];

const PAGE_SIZE = 25;

function getPeriodDates(preset: PeriodPreset): { from: string; to: string; label: string } {
  const now = new Date();
  const today = toIsoDateInput(now);
  if (preset === 'today') {
    return { from: today, to: today, label: 'Hari ini' };
  }
  if (preset === '7d') {
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    return { from: toIsoDateInput(start), to: today, label: '7 hari terakhir' };
  }
  if (preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { from: toIsoDateInput(start), to: today, label: 'Bulan ini' };
  }
  return { from: '', to: '', label: 'Semua waktu' };
}

export function CashExpensesPage(_props: { onNavigate?: (route: NavRoute, query?: string) => void }) {
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const activeShift = useAppStore((s) => s.activeShift);
  const addToast = useAppStore((s) => s.addToast);

  const canDelete = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const initialPeriod = getPeriodDates('month');
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('month');
  const [dateFrom, setDateFrom] = useState(initialPeriod.from);
  const [dateTo, setDateTo] = useState(initialPeriod.to);
  const [typeFilter, setTypeFilter] = useState<EntryTypeFilter>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [page, setPage] = useState(1);

  // Add entry dialog state
  const [modalOpen, setModalOpen] = useState(false);
  const [formType, setFormType] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const [formCategory, setFormCategory] = useState(EXPENSE_PRESETS[0] ?? 'Listrik & Air');
  const [formAmount, setFormAmount] = useState(0);
  const [formMethod, setFormMethod] = useState<CashMethod>('CASH');
  const [formDate, setFormDate] = useState(() => toIsoDateInput());
  const [formDesc, setFormDesc] = useState('');
  const [saving, setSaving] = useState(false);

  // Delete confirm state
  const [deleteTarget, setDeleteTarget] = useState<CashEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Support optional deep-link #/cash?action=new or #/cash?action=new&type=INCOME
  useEffect(() => {
    const syncHashAction = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash;
      const qIdx = hash.indexOf('?');
      if (qIdx === -1) return;
      const params = new URLSearchParams(hash.slice(qIdx + 1));
      if (params.get('action') === 'new') {
        const requestedType = params.get('type')?.toUpperCase() === 'INCOME' ? 'INCOME' : 'EXPENSE';
        setFormType(requestedType);
        setFormCategory(
          requestedType === 'EXPENSE'
            ? (EXPENSE_PRESETS[0] ?? 'Listrik & Air')
            : (INCOME_PRESETS[0] ?? 'Setor Modal'),
        );
        setFormAmount(0);
        setFormMethod('CASH');
        setFormDate(toIsoDateInput());
        setFormDesc('');
        setModalOpen(true);
        window.history.replaceState(null, '', '#/cash');
      }
    };
    syncHashAction();
    window.addEventListener('hashchange', syncHashAction);
    return () => window.removeEventListener('hashchange', syncHashAction);
  }, []);

  const applyPeriodPreset = (next: PeriodPreset) => {
    setPeriodPreset(next);
    setPage(1);
    if (next === 'custom') return;
    const range = getPeriodDates(next);
    setDateFrom(range.from);
    setDateTo(range.to);
  };

  const handleDateChange = (kind: 'from' | 'to', value: string) => {
    setPeriodPreset('custom');
    setPage(1);
    if (kind === 'from') setDateFrom(value);
    else setDateTo(value);
  };

  // Summary query for selected date window (unfiltered by type/category so KPI strip stays grounded)
  const summaryQuery = useQuery({
    queryKey: ['cash-entries-summary', dateFrom, dateTo],
    queryFn: () =>
      api.cashEntries.list({
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        page: 1,
        page_size: 200,
      }),
    placeholderData: keepPreviousData,
  });

  // Paginated ledger query
  const listQuery = useQuery({
    queryKey: ['cash-entries', typeFilter, categoryFilter, dateFrom, dateTo, page],
    queryFn: () =>
      api.cashEntries.list({
        entry_type: typeFilter || undefined,
        category: categoryFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        page,
        page_size: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

  const periodLabel = useMemo(() => {
    if (periodPreset === 'custom') {
      if (dateFrom && dateTo) return `${formatDateIndo(dateFrom)} s.d. ${formatDateIndo(dateTo)}`;
      if (dateFrom) return `Mulai ${formatDateIndo(dateFrom)}`;
      if (dateTo) return `Sampai ${formatDateIndo(dateTo)}`;
      return 'Periode pilihan';
    }
    return getPeriodDates(periodPreset).label;
  }, [periodPreset, dateFrom, dateTo]);

  const metrics = useMemo(() => {
    const res = summaryQuery.data;
    const rows = res?.items ?? [];
    let pageExpense = 0;
    let expenseCount = 0;
    let pageIncome = 0;
    let incomeCount = 0;
    let drawerOut = 0;
    let drawerIn = 0;

    for (const row of rows) {
      const isExpense = row.entry_type === 'EXPENSE';
      const isCash = (row.payment_method || '').toUpperCase() === 'CASH';
      if (isExpense) {
        pageExpense += row.amount;
        expenseCount += 1;
        if (isCash) drawerOut += row.amount;
      } else {
        pageIncome += row.amount;
        incomeCount += 1;
        if (isCash) drawerIn += row.amount;
      }
    }

    const backendIncome = res?.total_in ?? res?.summary?.total_in;
    const backendExpense = res?.total_out ?? res?.summary?.total_out;
    const backendNet = res?.net ?? res?.summary?.net;
    const hasBackendTotals =
      typeof backendIncome === 'number' ||
      typeof backendExpense === 'number' ||
      typeof backendNet === 'number';
    const income = typeof backendIncome === 'number' ? backendIncome : pageIncome;
    const expense = typeof backendExpense === 'number' ? backendExpense : pageExpense;
    const net = typeof backendNet === 'number' ? backendNet : income - expense;
    const totalRecords = res?.total ?? rows.length;
    const isRowWindowCapped = totalRecords > rows.length;

    return {
      expense,
      expenseCount,
      income,
      incomeCount,
      net,
      drawerOut,
      drawerIn,
      hasBackendTotals,
      totalRecords,
      isRowWindowCapped,
    };
  }, [summaryQuery.data]);

  const filterCategoryOptions = useMemo(() => {
    const set = new Set<string>([...EXPENSE_PRESETS, ...INCOME_PRESETS]);
    for (const row of summaryQuery.data?.items ?? []) {
      if (row.category?.trim()) set.add(row.category.trim());
    }
    return [
      { value: '', label: 'Semua Kategori' },
      ...Array.from(set).map((c) => ({ value: c, label: c })),
    ];
  }, [summaryQuery.data]);

  const openModal = (initialType: 'EXPENSE' | 'INCOME') => {
    setFormType(initialType);
    setFormCategory(
      initialType === 'EXPENSE'
        ? (EXPENSE_PRESETS[0] ?? 'Listrik & Air')
        : (INCOME_PRESETS[0] ?? 'Setor Modal'),
    );
    setFormAmount(0);
    setFormMethod('CASH');
    setFormDate(toIsoDateInput());
    setFormDesc('');
    setModalOpen(true);
  };

  const switchFormType = (next: 'EXPENSE' | 'INCOME') => {
    setFormType(next);
    const presets = next === 'EXPENSE' ? EXPENSE_PRESETS : INCOME_PRESETS;
    if (!presets.includes(formCategory)) {
      setFormCategory(presets[0] ?? '');
    }
  };

  const invalidateCashQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['cash-entries'] });
    queryClient.invalidateQueries({ queryKey: ['cash-entries-summary'] });
    queryClient.invalidateQueries({ queryKey: ['active-shift'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['profit-loss'] });
  };

  const handleSubmit = async (keepOpen: boolean) => {
    const cleanCategory = formCategory.trim();
    if (!cleanCategory) {
      addToast({
        title: 'Kategori wajib diisi',
        description: 'Pilih salah satu kategori atau tulis nama kategori.',
        tone: 'warning',
      });
      return;
    }
    if (formAmount <= 0) {
      addToast({
        title: 'Nominal belum diisi',
        description: 'Masukkan jumlah uang lebih dari Rp 0.',
        tone: 'warning',
      });
      return;
    }

    setSaving(true);
    try {
      await api.cashEntries.create({
        entry_type: formType,
        category: cleanCategory,
        amount: formAmount,
        payment_method: formMethod,
        description: formDesc.trim() || undefined,
        entry_date: formDate || toIsoDateInput(),
      });
      invalidateCashQueries();
      addToast({
        title: formType === 'EXPENSE' ? 'Pengeluaran dicatat' : 'Kas masuk dicatat',
        description: `${cleanCategory} sebesar ${formatRupiah(formAmount)}.`,
        tone: 'success',
      });
      if (keepOpen) {
        setFormAmount(0);
        setFormDesc('');
      } else {
        setModalOpen(false);
      }
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan catatan kas',
        description: err instanceof Error ? err.message : 'Silakan coba lagi.',
        tone: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.cashEntries.remove(deleteTarget.id);
      invalidateCashQueries();
      addToast({
        title: 'Catatan kas dihapus',
        description: `${deleteTarget.category} (${formatRupiah(deleteTarget.amount)}) telah dihapus.`,
        tone: 'success',
      });
      setDeleteTarget(null);
    } catch (err) {
      addToast({
        title: 'Gagal menghapus catatan kas',
        description: err instanceof Error ? err.message : 'Silakan coba lagi.',
        tone: 'error',
      });
    } finally {
      setDeleting(false);
    }
  };

  const rows = listQuery.data?.items ?? [];
  const totalRows = listQuery.data?.total ?? 0;
  const hasActiveFilter = Boolean(typeFilter || categoryFilter || periodPreset !== 'month');
  const activePresets = formType === 'EXPENSE' ? EXPENSE_PRESETS : INCOME_PRESETS;

  return (
    <div className="space-y-4 max-w-7xl mx-auto">
      {/* Top toolbar: period presets + primary actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Pilih periode catatan kas"
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {(
            [
              { id: 'today', label: 'Hari Ini' },
              { id: '7d', label: '7 Hari' },
              { id: 'month', label: 'Bulan Ini' },
              { id: 'all', label: 'Semua' },
            ] as const
          ).map((item) => {
            const selected = periodPreset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => applyPeriodPreset(item.id)}
                className={cn(
                  'min-h-10 rounded-lg px-3.5 text-xs font-semibold transition-colors cursor-pointer',
                  selected
                    ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]',
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => openModal('INCOME')}
            leftIcon={<ArrowDownCircle className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />}
          >
            Catat Kas Masuk
          </Button>
          <Button
            variant="primary"
            onClick={() => openModal('EXPENSE')}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
          >
            Catat Pengeluaran
          </Button>
        </div>
      </div>

      {/* KPI Metric Strip */}
      <MetricStrip
        items={[
          {
            label: 'Total Pengeluaran',
            value: formatRupiah(metrics.expense),
            sub:
              metrics.isRowWindowCapped && metrics.hasBackendTotals
                ? `Seluruh periode (${periodLabel})`
                : `${metrics.expenseCount} catatan (${periodLabel})`,
            tone: metrics.expense > 0 ? 'danger' : 'default',
            onClick: () => {
              setTypeFilter((prev) => (prev === 'EXPENSE' ? '' : 'EXPENSE'));
              setPage(1);
            },
          },
          {
            label: 'Total Kas Masuk',
            value: formatRupiah(metrics.income),
            sub:
              metrics.isRowWindowCapped && metrics.hasBackendTotals
                ? `Seluruh periode (${periodLabel})`
                : `${metrics.incomeCount} catatan (${periodLabel})`,
            tone: metrics.income > 0 ? 'success' : 'default',
            onClick: () => {
              setTypeFilter((prev) => (prev === 'INCOME' ? '' : 'INCOME'));
              setPage(1);
            },
          },
          {
            label: 'Selisih Kas Operasional',
            value: `${metrics.net > 0 ? '+' : ''}${formatRupiah(metrics.net)}`,
            sub: 'Kas masuk dikurangi pengeluaran',
            tone: metrics.net > 0 ? 'success' : metrics.net < 0 ? 'danger' : 'default',
          },
          {
            label: 'Keluar Tunai (Laci)',
            value: formatRupiah(metrics.drawerOut),
            sub: activeShift
              ? 'Mutasi tunai masuk hitungan shift aktif'
              : 'Shift kasir belum dibuka',
            tone: 'brand',
          },
        ]}
      />

      {/* Filter bar + Ledger Table (flat, zero card-in-card) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
            {(
              [
                { id: '', label: 'Semua' },
                { id: 'EXPENSE', label: 'Pengeluaran' },
                { id: 'INCOME', label: 'Kas Masuk' },
              ] as const
            ).map((item) => {
              const active = typeFilter === item.id;
              return (
                <button
                  key={item.id || 'all'}
                  type="button"
                  onClick={() => {
                    setTypeFilter(item.id);
                    setPage(1);
                  }}
                  className={cn(
                    'min-h-10 rounded-lg px-3 text-xs font-semibold transition-colors cursor-pointer',
                    active
                      ? 'bg-[var(--surface-muted)] text-[var(--ink)] border border-[var(--border)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <Select
            aria-label="Filter kategori"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setPage(1);
            }}
            options={filterCategoryOptions}
            wrapperClassName="min-w-[190px] flex-1 sm:flex-none"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="Tanggal mulai"
              value={dateFrom}
              onChange={(e) => handleDateChange('from', e.target.value)}
              wrapperClassName="w-[152px]"
            />
            <span className="text-xs font-medium text-[var(--ink-subtle)]">s.d.</span>
            <Input
              type="date"
              aria-label="Tanggal akhir"
              value={dateTo}
              onChange={(e) => handleDateChange('to', e.target.value)}
              wrapperClassName="w-[152px]"
            />
          </div>

          {hasActiveFilter && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setTypeFilter('');
                setCategoryFilter('');
                applyPeriodPreset('month');
              }}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Reset
            </Button>
          )}
        </div>

        {listQuery.isLoading ? (
          <div className="flex min-h-[240px] items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            <Spinner label="Memuat catatan kas..." />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Wallet className="h-6 w-6" aria-hidden="true" />}
            title="Belum ada catatan kas di periode ini"
            description="Catat pengeluaran harian seperti listrik, plastik, gaji, ongkir, atau setor modal agar perhitungan laba bersih selalu rapi."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  variant="primary"
                  onClick={() => openModal('EXPENSE')}
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                >
                  Catat Pengeluaran
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => openModal('INCOME')}
                  leftIcon={<ArrowDownCircle className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />}
                >
                  Catat Kas Masuk
                </Button>
              </div>
            }
          />
        ) : (
          <>
            <TableContainer ariaLabel="Daftar catatan kas dan pengeluaran">
              <thead>
                <tr>
                  <th>Tanggal</th>
                  <th>Jenis</th>
                  <th>Kategori &amp; Keterangan</th>
                  <th>Metode</th>
                  <th className="hidden md:table-cell">Petugas</th>
                  <th className="text-right">Nominal</th>
                  {canDelete && <th className="text-right w-16">Aksi</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => {
                  const isExpense = entry.entry_type === 'EXPENSE';
                  return (
                    <tr key={entry.id}>
                      <td className="whitespace-nowrap tabular-nums text-[var(--ink-muted)]">
                        {formatDateIndo(entry.entry_date)}
                      </td>
                      <td className="whitespace-nowrap">
                        <Badge tone={isExpense ? 'danger' : 'success'} dot>
                          {isExpense ? 'Pengeluaran' : 'Kas Masuk'}
                        </Badge>
                      </td>
                      <td className="min-w-[200px]">
                        <div className="font-semibold text-[var(--ink)]">{entry.category}</div>
                        {entry.description && (
                          <div className="text-xs text-[var(--ink-muted)] mt-0.5 line-clamp-2">
                            {entry.description}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-[var(--ink-muted)]">
                        {paymentMethodLabel(entry.payment_method)}
                      </td>
                      <td className="hidden md:table-cell whitespace-nowrap text-[var(--ink-muted)]">
                        {entry.user_name || '-'}
                      </td>
                      <td
                        className={cn(
                          'whitespace-nowrap text-right font-bold tabular-nums',
                          isExpense ? 'text-[var(--danger)]' : 'text-[var(--success)]',
                        )}
                      >
                        {isExpense ? '-' : '+'}
                        {formatRupiah(entry.amount)}
                      </td>
                      {canDelete && (
                        <td className="text-right whitespace-nowrap">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Hapus catatan ${entry.category}`}
                            title="Hapus catatan"
                            onClick={() => setDeleteTarget(entry)}
                            className="text-[var(--ink-subtle)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </TableContainer>

            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={totalRows}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      {/* Add Cash Entry Dialog */}
      <Dialog
        open={modalOpen}
        onClose={() => {
          if (!saving) setModalOpen(false);
        }}
        title={formType === 'EXPENSE' ? 'Catat Pengeluaran Toko' : 'Catat Kas Masuk'}
        description="Semua catatan kas langsung masuk ke perhitungan Laba Bersih di Laporan."
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)} disabled={saving}>
              Batal
            </Button>
            <Button
              variant="outline"
              onClick={() => handleSubmit(true)}
              loading={saving}
              disabled={saving}
            >
              Simpan &amp; Catat Lagi
            </Button>
            <Button
              variant="primary"
              onClick={() => handleSubmit(false)}
              loading={saving}
              disabled={saving}
            >
              Simpan
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit(false);
          }}
          className="space-y-4"
        >
          {/* Type Switcher */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => switchFormType('EXPENSE')}
              className={cn(
                'tl-touch flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold transition-colors cursor-pointer',
                formType === 'EXPENSE'
                  ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)]',
              )}
            >
              <ArrowUpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              Pengeluaran
            </button>
            <button
              type="button"
              onClick={() => switchFormType('INCOME')}
              className={cn(
                'tl-touch flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold transition-colors cursor-pointer',
                formType === 'INCOME'
                  ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)]',
              )}
            >
              <ArrowDownCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              Kas Masuk
            </button>
          </div>

          {/* Quick Category Preset Pills */}
          <div className="space-y-2">
            <span className="block text-sm font-medium text-[var(--ink)]">Pilih Kategori Cepat</span>
            <div className="flex flex-wrap gap-1.5">
              {activePresets.map((preset) => {
                const selected = formCategory === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setFormCategory(preset)}
                    className={cn(
                      'min-h-10 rounded-full border px-3 text-xs font-semibold transition-colors cursor-pointer',
                      selected
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]',
                    )}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <Input
              label="Nama Kategori"
              value={formCategory}
              onChange={(e) => setFormCategory(e.target.value)}
              placeholder="Atau ketik kategori sendiri..."
              required
            />
          </div>

          {/* Amount + Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <RupiahInput
              label="Nominal"
              leftAddon="Rp"
              value={formAmount}
              onValueChange={(val) => setFormAmount(val)}
              allowEmpty
              placeholder="0"
              required
            />
            <Input
              label="Tanggal"
              type="date"
              value={formDate}
              onChange={(e) => setFormDate(e.target.value)}
              required
            />
          </div>

          {/* Payment Method Pills */}
          <div className="space-y-1.5">
            <span className="block text-sm font-medium text-[var(--ink)]">Sumber / Metode</span>
            <div className="grid grid-cols-3 gap-2">
              {PAYMENT_OPTIONS.map((opt) => {
                const selected = formMethod === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormMethod(opt.id)}
                    className={cn(
                      'min-h-10 rounded-xl border text-xs font-bold transition-colors cursor-pointer',
                      selected
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-muted)]',
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {formMethod === 'CASH' && (
              <p className="text-xs text-[var(--ink-subtle)]">
                {activeShift
                  ? 'Uang tunai ini otomatis ikut dihitung pada laci shift kasir yang sedang aktif.'
                  : 'Shift kasir belum dibuka; catatan tetap tersimpan di buku kas dan laporan.'}
              </p>
            )}
          </div>

          {/* Description */}
          <Input
            label="Keterangan (opsional)"
            value={formDesc}
            onChange={(e) => setFormDesc(e.target.value)}
            placeholder={
              formType === 'EXPENSE'
                ? 'Contoh: Token listrik bulan ini atau beli plastik kresek'
                : 'Contoh: Tambah uang kembalian di laci kasir'
            }
          />
        </form>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={handleConfirmDelete}
        loading={deleting}
        title="Hapus catatan kas ini?"
        description={
          deleteTarget
            ? `Catatan ${deleteTarget.entry_type === 'EXPENSE' ? 'pengeluaran' : 'kas masuk'} "${deleteTarget.category}" sebesar ${formatRupiah(deleteTarget.amount)} akan dihapus permanen. Jika tercatat tunai pada shift aktif, saldo laci shift akan disesuaikan otomatis.`
            : ''
        }
        confirmLabel="Ya, Hapus"
        tone="danger"
      />
    </div>
  );
}

export default CashExpensesPage;
