import React, { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileUp,
  FolderPlus,
  Layers,
  Package,
  RefreshCw,
  Upload,
  Users,
  AlertTriangle,
} from 'lucide-react';
import { api, ApiError, downloadBlob } from '../lib/api';
import { formatBytes, formatNumber, toIsoDateInput } from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  DuplicateStrategy,
  ExportKind,
  ImportCommitResult,
  ImportPreview,
  NavRoute,
  TemplateKind,
} from '../types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  MetricStrip,
  TableContainer,
  Tabs,
} from '../components/ui';
import type { MetricStripItem } from '../components/ui';

type ExcelTab = 'import' | 'export';

interface TemplateMeta {
  kind: TemplateKind;
  pillLabel: string;
  title: string;
  columnsHint: string;
  fileName: string;
  icon: React.ReactNode;
}

const TEMPLATES: TemplateMeta[] = [
  {
    kind: 'products',
    pillLabel: 'Barang',
    title: 'Daftar Barang & Stok Awal',
    columnsHint: 'Kode Barang, Barcode, Nama Barang, Kategori, Satuan, Harga Modal, Harga Jual, Stok, Rak, Kedaluwarsa',
    fileName: 'Template_Barang_SakuToko.xlsx',
    icon: <Package className="h-4 w-4" aria-hidden="true" />,
  },
  {
    kind: 'categories_suppliers',
    pillLabel: 'Kategori & Suplier',
    title: 'Kategori Barang & Suplier',
    columnsHint: 'Tipe (KATEGORI/SUPLIER), Kode, Nama, Kontak, Telepon, Alamat',
    fileName: 'Template_Kategori_Suplier_SakuToko.xlsx',
    icon: <Layers className="h-4 w-4" aria-hidden="true" />,
  },
  {
    kind: 'customers',
    pillLabel: 'Pelanggan',
    title: 'Pelanggan & Batas Kasbon',
    columnsHint: 'Kode, Nama Pelanggan, Telepon, Alamat, Batas Kasbon, Catatan',
    fileName: 'Template_Pelanggan_SakuToko.xlsx',
    icon: <Users className="h-4 w-4" aria-hidden="true" />,
  },
  {
    kind: 'stock_opname',
    pillLabel: 'Cek Stok Fisik',
    title: 'Lembar Cek Stok Fisik',
    columnsHint: 'Kode Barang / Barcode, Nama Barang, Stok Sistem, Stok Fisik, Catatan',
    fileName: 'Template_Cek_Stok_SakuToko.xlsx',
    icon: <ClipboardCheck className="h-4 w-4" aria-hidden="true" />,
  },
];

interface ExportRowMeta {
  kind: ExportKind;
  title: string;
  description: string;
  usesDateRange: boolean;
  filePrefix: string;
}

interface ExportGroup {
  id: string;
  title: string;
  items: ExportRowMeta[];
}

const EXPORT_GROUPS: ExportGroup[] = [
  {
    id: 'sales_profit',
    title: 'Penjualan & Laba',
    items: [
      {
        kind: 'profit_loss',
        title: 'Laporan Laba Rugi',
        description: 'Ringkasan omzet bersih, harga modal, biaya operasional, dan laba bersih.',
        usesDateRange: true,
        filePrefix: 'Laba_Rugi',
      },
      {
        kind: 'sales_summary',
        title: 'Penjualan Ringkas',
        description: 'Rekap per No. Nota: omzet, diskon, PPN, pembayaran, dan status.',
        usesDateRange: true,
        filePrefix: 'Penjualan_Ringkas',
      },
      {
        kind: 'sales_detail',
        title: 'Penjualan Detail (Per Barang)',
        description: 'Rincian setiap barang terjual lengkap dengan jumlah, harga, dan untung.',
        usesDateRange: true,
        filePrefix: 'Penjualan_Detail',
      },
      {
        kind: 'expenses',
        title: 'Kas & Pengeluaran',
        description: 'Catatan biaya operasional dan pemasukan kas harian.',
        usesDateRange: true,
        filePrefix: 'Kas_Pengeluaran',
      },
    ],
  },
  {
    id: 'products_stock',
    title: 'Barang & Stok',
    items: [
      {
        kind: 'products',
        title: 'Daftar Barang',
        description: 'Semua barang aktif, stok, harga modal/jual, rak, dan kedaluwarsa.',
        usesDateRange: false,
        filePrefix: 'Daftar_Barang',
      },
      {
        kind: 'purchases',
        title: 'Kulakan / Pembelian',
        description: 'Daftar faktur kulakan dari suplier, metode modal, dan status utang.',
        usesDateRange: true,
        filePrefix: 'Kulakan_Pembelian',
      },
      {
        kind: 'stock_ledger',
        title: 'Kartu Stok',
        description: 'Mutasi keluar-masuk stok beserta saldo sebelum dan sesudah.',
        usesDateRange: true,
        filePrefix: 'Kartu_Stok',
      },
    ],
  },
  {
    id: 'relations_shift',
    title: 'Pelanggan, Suplier & Shift',
    items: [
      {
        kind: 'debts',
        title: 'Kasbon & Utang Suplier',
        description: 'Saldo kasbon pelanggan dan utang suplier beserta jatuh tempo.',
        usesDateRange: false,
        filePrefix: 'Kasbon_Utang',
      },
      {
        kind: 'shifts',
        title: 'Rekap Shift Kasir',
        description: 'Modal awal, kas seharusnya, uang fisik akhir, dan selisih per shift.',
        usesDateRange: true,
        filePrefix: 'Shift_Kasir',
      },
    ],
  },
];

const PREVIEW_COL_LABELS: Record<string, string> = {
  sku: 'Kode Barang',
  product_sku: 'Kode Barang',
  barcode: 'Barcode',
  name: 'Nama',
  product_name: 'Nama Barang',
  category: 'Kategori',
  category_name: 'Kategori',
  base_unit: 'Satuan',
  unit: 'Satuan',
  buy_price_avg: 'Harga Modal',
  buy_price: 'Harga Modal',
  buy_price_last: 'Harga Beli Terakhir',
  sell_price: 'Harga Jual',
  stock_qty: 'Stok',
  min_stock: 'Stok Minimum',
  rack_location: 'Lokasi Rak',
  expired_date: 'Kedaluwarsa',
  description: 'Catatan',
  notes: 'Catatan',
  note: 'Catatan',
  type: 'Tipe',
  record_type: 'Tipe',
  kind: 'Tipe',
  code: 'Kode',
  contact_person: 'Kontak',
  phone: 'Telepon',
  address: 'Alamat',
  credit_limit: 'Batas Kasbon',
  system_qty: 'Stok Sistem',
  counted_qty: 'Stok Fisik',
  is_active: 'Aktif',
};

function humanizeColumnHeader(col: string, kind: TemplateKind): string {
  const key = col.trim().toLowerCase();
  if (key === 'name' && kind === 'products') return 'Nama Barang';
  if (key === 'name' && kind === 'customers') return 'Nama Pelanggan';
  if (PREVIEW_COL_LABELS[key]) return PREVIEW_COL_LABELS[key];
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function startOfMonthIso(d: Date): string {
  return toIsoDateInput(new Date(d.getFullYear(), d.getMonth(), 1));
}

function endOfMonthIso(d: Date): string {
  return toIsoDateInput(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'boolean') return value ? 'Ya' : 'Tidak';
  if (typeof value === 'number') return formatNumber(value);
  return String(value);
}

export default function ExcelPage({ onNavigate }: { onNavigate?: (route: NavRoute) => void }) {
  const queryClient = useQueryClient();
  const addToast = useAppStore((s) => s.addToast);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<ExcelTab>('import');
  const [downloadingTemplate, setDownloadingTemplate] = useState<TemplateKind | null>(null);

  // Import Wizard State
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [selectedKind, setSelectedKind] = useState<TemplateKind>('products');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);

  const [duplicateStrategy, setDuplicateStrategy] = useState<DuplicateStrategy>('skip');
  const [autoCreateCategories, setAutoCreateCategories] = useState(true);
  const [importNote, setImportNote] = useState('');
  const [commitLoading, setCommitLoading] = useState(false);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);

  // Export State
  const today = useMemo(() => new Date(), []);
  const [dateFrom, setDateFrom] = useState(() => startOfMonthIso(today));
  const [dateTo, setDateTo] = useState(() => toIsoDateInput(today));
  const [exportingKind, setExportingKind] = useState<ExportKind | null>(null);

  const activeTemplate = TEMPLATES.find((t) => t.kind === selectedKind) ?? TEMPLATES[0];

  const handleDownloadTemplate = async (meta: TemplateMeta) => {
    setDownloadingTemplate(meta.kind);
    try {
      const blob = await api.excel.downloadTemplate(meta.kind);
      downloadBlob(blob, meta.fileName);
      addToast({
        title: 'Template berhasil diunduh',
        description: `${meta.fileName} siap dibuka di Microsoft Excel atau LibreOffice.`,
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh template',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setDownloadingTemplate(null);
    }
  };

  const handleFilePicked = (file: File | null | undefined) => {
    if (!file) return;
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    if (!['xlsx', 'xls', 'csv', 'ods'].includes(ext)) {
      addToast({
        title: 'Format file tidak didukung',
        description: 'Gunakan file .xlsx, .xls, .ods, atau .csv.',
        tone: 'warning',
      });
      return;
    }
    setSelectedFile(file);
    setPreview(null);
    setCommitResult(null);
  };

  const handleRunPreview = async () => {
    if (!selectedFile) {
      addToast({
        title: 'Pilih file dulu',
        description: 'Tarik file Excel atau klik area unggah di atas.',
        tone: 'warning',
      });
      return;
    }
    setPreviewLoading(true);
    try {
      const result = await api.excel.previewImport(selectedKind, selectedFile);
      setPreview(result);
      setErrorsOnly(false);
      setDuplicatesOnly(false);
      setCommitResult(null);
      setWizardStep(2);
      addToast({
        title: 'File selesai diperiksa',
        description: `${result.valid_rows} baris valid, ${result.error_rows} perlu diperbaiki.`,
        tone: result.error_rows > 0 ? 'warning' : 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal membaca file Excel',
        description:
          err instanceof ApiError ? err.message : 'Pastikan format kolom sesuai template.',
        tone: 'error',
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    const validRows = preview.rows.filter((r) => r.is_valid).map((r) => r.data);
    if (validRows.length === 0) {
      addToast({
        title: 'Tidak ada baris valid',
        description: 'Perbaiki error pada file Excel terlebih dahulu.',
        tone: 'warning',
      });
      return;
    }
    setCommitLoading(true);
    try {
      const res = await api.excel.commitImport({
        kind: selectedKind,
        rows: validRows,
        duplicate_strategy: duplicateStrategy,
        auto_create_categories: autoCreateCategories,
        note: importNote.trim() || `Import dari ${selectedFile?.name ?? 'Excel'}`,
      });
      setCommitResult(res);
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['opnames'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
      void queryClient.invalidateQueries({ queryKey: ['bundle-candidates'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
      void queryClient.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      addToast({
        title: 'Import selesai',
        description: `${res.inserted} ditambah, ${res.updated} diperbarui, ${res.skipped} dilewati.`,
        tone: res.failed > 0 ? 'warning' : 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan import',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan saat import.',
        tone: 'error',
      });
    } finally {
      setCommitLoading(false);
    }
  };

  const resetWizard = () => {
    setWizardStep(1);
    setSelectedFile(null);
    setPreview(null);
    setCommitResult(null);
    setErrorsOnly(false);
    setDuplicatesOnly(false);
    setImportNote('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const previewColumns = useMemo(() => {
    if (!preview || preview.rows.length === 0) return [];
    const keys = new Set<string>();
    for (const row of preview.rows.slice(0, 50)) {
      Object.keys(row.data ?? {}).forEach((k) => keys.add(k));
    }
    return Array.from(keys);
  }, [preview]);

  const uniqueMissingCategories = useMemo(() => {
    if (!preview?.missing_categories?.length) return [];
    return Array.from(new Set(preview.missing_categories.map((c) => c.trim()).filter(Boolean)));
  }, [preview?.missing_categories]);

  const dedupedWarnings = useMemo(() => {
    if (!preview?.warnings?.length) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of preview.warnings) {
      const text = raw.trim();
      if (!text) continue;
      const lower = text.toLowerCase();
      // Skip duplicate category warnings already summarized in uniqueMissingCategories
      if (uniqueMissingCategories.length > 0 && lower.includes('kategori')) continue;
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(text);
    }
    return out;
  }, [preview?.warnings, uniqueMissingCategories]);

  const filteredPreviewRows = useMemo(() => {
    if (!preview) return [];
    return preview.rows.filter((row) => {
      if (errorsOnly && row.is_valid) return false;
      if (duplicatesOnly && !row.is_duplicate) return false;
      return true;
    });
  }, [preview, errorsOnly, duplicatesOnly]);

  const previewMetrics: MetricStripItem[] = useMemo(() => {
    if (!preview) return [];
    return [
      { label: 'Total Baris', value: formatNumber(preview.total_rows, 0) },
      { label: 'Siap Diimpor', value: formatNumber(preview.valid_rows, 0), tone: 'success' },
      {
        label: 'Perlu Diperbaiki',
        value: formatNumber(preview.error_rows, 0),
        tone: preview.error_rows > 0 ? 'danger' : 'default',
      },
      {
        label: 'Duplikat',
        value: formatNumber(preview.duplicate_rows, 0),
        tone: preview.duplicate_rows > 0 ? 'warning' : 'default',
      },
    ];
  }, [preview]);

  const commitMetrics: MetricStripItem[] = useMemo(() => {
    if (!commitResult) return [];
    return [
      { label: 'Ditambahkan', value: formatNumber(commitResult.inserted, 0), tone: 'success' },
      { label: 'Diperbarui', value: formatNumber(commitResult.updated, 0), tone: 'brand' },
      { label: 'Dilewati', value: formatNumber(commitResult.skipped, 0), tone: 'warning' },
      {
        label: 'Kategori Baru',
        value: formatNumber(commitResult.categories_created, 0),
      },
      {
        label: 'Gagal',
        value: formatNumber(commitResult.failed, 0),
        tone: commitResult.failed > 0 ? 'danger' : 'default',
      },
    ];
  }, [commitResult]);

  const applyExportPreset = (
    preset: 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all',
  ) => {
    const now = new Date();
    if (preset === 'today') {
      const iso = toIsoDateInput(now);
      setDateFrom(iso);
      setDateTo(iso);
    } else if (preset === '7d') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setDateFrom(toIsoDateInput(start));
      setDateTo(toIsoDateInput(now));
    } else if (preset === 'month') {
      setDateFrom(startOfMonthIso(now));
      setDateTo(toIsoDateInput(now));
    } else if (preset === 'last_month') {
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      setDateFrom(startOfMonthIso(prev));
      setDateTo(endOfMonthIso(prev));
    } else if (preset === 'year') {
      setDateFrom(`${now.getFullYear()}-01-01`);
      setDateTo(toIsoDateInput(now));
    } else {
      setDateFrom('');
      setDateTo('');
    }
  };

  const handleExport = async (meta: ExportRowMeta) => {
    if (meta.usesDateRange && dateFrom && dateTo && dateFrom > dateTo) {
      addToast({
        title: 'Rentang tanggal tidak valid',
        description: 'Tanggal awal tidak boleh lebih besar dari tanggal akhir.',
        tone: 'warning',
      });
      return;
    }
    setExportingKind(meta.kind);
    try {
      const filter =
        meta.usesDateRange && (dateFrom || dateTo)
          ? { date_from: dateFrom || undefined, date_to: dateTo || undefined }
          : undefined;
      const blob = await api.excel.exportExcel(meta.kind, filter);
      const stamp =
        dateFrom && dateTo && meta.usesDateRange ? `${dateFrom}_sd_${dateTo}` : toIsoDateInput();
      const fileName = `${meta.filePrefix}_${stamp}.xlsx`;
      downloadBlob(blob, fileName);
      addToast({
        title: 'File Excel berhasil diunduh',
        description: fileName,
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh data',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan saat ekspor.',
        tone: 'error',
      });
    } finally {
      setExportingKind(null);
    }
  };

  return (
    <div className="space-y-4 max-w-[1400px] mx-auto">
      {/* Compact Tabs Bar (no duplicate h1) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs<ExcelTab>
          ariaLabel="Pilih mode Import atau Export Excel"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'import',
              label: 'Import Excel',
              icon: <Upload className="h-4 w-4" aria-hidden="true" />,
            },
            {
              id: 'export',
              label: 'Export Laporan (.xlsx)',
              icon: <Download className="h-4 w-4" aria-hidden="true" />,
            },
          ]}
        />
        {tab === 'import' && (wizardStep > 1 || selectedFile) && (
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
            onClick={resetWizard}
          >
            Mulai Ulang
          </Button>
        )}
      </div>

      {/* ===== TAB 1: IMPORT (COMPACT ABOVE-THE-FOLD) ===== */}
      {tab === 'import' && (
        <Card className="space-y-5">
          {/* Compact 4-Pill Kind Selector + Unduh Template beside it */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
            <div className="space-y-1.5">
              <div
                role="group"
                aria-label="Pilih jenis data import"
                className="flex flex-wrap items-center gap-1.5"
              >
                {TEMPLATES.map((tpl) => {
                  const active = selectedKind === tpl.kind;
                  return (
                    <button
                      key={tpl.kind}
                      type="button"
                      onClick={() => {
                        setSelectedKind(tpl.kind);
                        if (wizardStep !== 1) resetWizard();
                      }}
                      className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]'
                          : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {tpl.icon}
                      {tpl.pillLabel}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-[var(--ink-muted)]">
                Kolom {activeTemplate.pillLabel}:{' '}
                <span className="text-[var(--ink-subtle)]">{activeTemplate.columnsHint}</span>
              </p>
            </div>

            <Button
              variant="outline"
              loading={downloadingTemplate === activeTemplate.kind}
              leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
              onClick={() => handleDownloadTemplate(activeTemplate)}
              className="shrink-0 self-start lg:self-center"
            >
              Unduh Template .xlsx
            </Button>
          </div>

          {/* Step Indicator */}
          <ol
            className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            aria-label="Tahapan import Excel"
          >
            {[
              { num: 1, title: '1. Unggah File', desc: 'Format .xlsx, .xls, atau .csv' },
              { num: 2, title: '2. Pratinjau & Cek', desc: 'Validasi baris otomatis' },
              { num: 3, title: '3. Konfirmasi & Simpan', desc: 'Atur duplikat lalu simpan' },
            ].map((s) => {
              const active = wizardStep === s.num;
              const done = wizardStep > s.num || (s.num === 3 && Boolean(commitResult));
              return (
                <li
                  key={s.num}
                  className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 transition-colors ${
                    active
                      ? 'bg-[var(--brand-soft)]'
                      : done
                        ? 'bg-[var(--success-soft)]'
                        : 'bg-[var(--surface-muted)]/60'
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
                      active
                        ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                        : done
                          ? 'bg-[var(--success)] text-[var(--success-ink)]'
                          : 'bg-[var(--surface)] text-[var(--ink-muted)]'
                    }`}
                  >
                    {done ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : s.num}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[var(--ink)] truncate">{s.title}</p>
                    <p className="text-[11px] text-[var(--ink-muted)] truncate">{s.desc}</p>
                  </div>
                </li>
              );
            })}
          </ol>

          {/* Step 1: Dropzone (above the fold) */}
          {wizardStep === 1 && (
            <div className="space-y-4">
              <div
                role="button"
                tabIndex={0}
                aria-label="Area tarik dan lepas file Excel atau klik untuk memilih file"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  handleFilePicked(e.dataTransfer.files?.[0]);
                }}
                className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-9 text-center cursor-pointer transition-all ${
                  dragActive
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                    : selectedFile
                      ? 'border-[var(--success)] bg-[var(--success-soft)]/50'
                      : 'border-[var(--border-strong)] bg-[var(--surface-muted)]/45 hover:border-[var(--brand)]'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.ods,.csv"
                  className="sr-only"
                  onChange={(e) => handleFilePicked(e.target.files?.[0])}
                />
                <div
                  className={`mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl ${
                    selectedFile
                      ? 'bg-[var(--success-soft)] text-[var(--success)]'
                      : 'bg-[var(--brand-soft)] text-[var(--brand)]'
                  }`}
                >
                  {selectedFile ? (
                    <FileSpreadsheet className="h-6 w-6" aria-hidden="true" />
                  ) : (
                    <FileUp className="h-6 w-6" aria-hidden="true" />
                  )}
                </div>
                {selectedFile ? (
                  <>
                    <p className="text-sm font-bold text-[var(--ink)]">{selectedFile.name}</p>
                    <p className="mt-1 text-xs text-[var(--ink-muted)] tabular-nums">
                      Ukuran: {formatBytes(selectedFile.size)} · Klik untuk mengganti file
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-bold text-[var(--ink)]">
                      Tarik &amp; lepas file Excel di sini, atau klik untuk Unggah
                    </p>
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">
                      Mendukung .xlsx, .xls, .ods, dan .csv untuk data{' '}
                      <strong>{activeTemplate.pillLabel}</strong>
                    </p>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[var(--ink-muted)]">
                  Belum punya formatnya? Klik <strong>Unduh Template .xlsx</strong> di atas lalu
                  isi baris datanya.
                </p>
                <Button
                  variant="primary"
                  size="lg"
                  disabled={!selectedFile}
                  loading={previewLoading}
                  rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  onClick={handleRunPreview}
                >
                  Periksa &amp; Pratinjau
                </Button>
              </div>
            </div>
          )}

          {/* Step 2: Preview & Auto-Validation */}
          {wizardStep === 2 && preview && (
            <div className="space-y-4">
              <MetricStrip items={previewMetrics} />

              {uniqueMissingCategories.length > 0 && (
                <div className="rounded-xl bg-[var(--info-soft)] px-4 py-3 text-sm text-[var(--ink)] flex items-start gap-2.5">
                  <FolderPlus
                    className="h-5 w-5 text-[var(--info)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="font-semibold text-xs">
                      Ditemukan {uniqueMissingCategories.length} kategori baru yang akan dibuat
                      otomatis:
                    </p>
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">
                      {uniqueMissingCategories.join(', ')}
                    </p>
                  </div>
                </div>
              )}

              {dedupedWarnings.length > 0 && (
                <div className="rounded-xl bg-[var(--warning-soft)] px-4 py-3 text-xs text-[var(--ink)] space-y-1">
                  {dedupedWarnings.map((w, i) => (
                    <p key={i} className="flex items-start gap-2">
                      <AlertTriangle
                        className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span>{w}</span>
                    </p>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg bg-[var(--surface-muted)] px-3 text-xs font-semibold text-[var(--ink)]">
                    <input
                      type="checkbox"
                      checked={errorsOnly}
                      onChange={(e) => setErrorsOnly(e.target.checked)}
                      className="h-4 w-4 rounded"
                    />
                    Tampilkan error saja ({preview.error_rows})
                  </label>
                  {preview.duplicate_rows > 0 && (
                    <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg bg-[var(--surface-muted)] px-3 text-xs font-semibold text-[var(--ink)]">
                      <input
                        type="checkbox"
                        checked={duplicatesOnly}
                        onChange={(e) => setDuplicatesOnly(e.target.checked)}
                        className="h-4 w-4 rounded"
                      />
                      Hanya duplikat ({preview.duplicate_rows})
                    </label>
                  )}
                </div>
                <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                  Menampilkan {filteredPreviewRows.length} dari {preview.rows.length} baris
                </p>
              </div>

              {filteredPreviewRows.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2 className="h-6 w-6" />}
                  title={
                    errorsOnly
                      ? 'Tidak ada baris yang error'
                      : 'Tidak ada baris sesuai filter'
                  }
                  description={
                    errorsOnly
                      ? 'Semua baris yang Anda unggah lolos validasi otomatis.'
                      : 'Matikan filter untuk melihat seluruh data pratinjau.'
                  }
                />
              ) : (
                <TableContainer
                  caption="Pratinjau validasi data Excel"
                  maxHeightClass="max-h-[400px]"
                >
                  <thead>
                    <tr>
                      <th>Baris</th>
                      <th>Status</th>
                      {previewColumns.map((col) => (
                        <th key={col} className="whitespace-nowrap">
                          {humanizeColumnHeader(col, selectedKind)}
                        </th>
                      ))}
                      <th>Keterangan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPreviewRows.slice(0, 200).map((row) => (
                      <tr
                        key={row.row}
                        className={
                          !row.is_valid
                            ? 'bg-[var(--danger-soft)]/50'
                            : row.is_duplicate
                              ? 'bg-[var(--warning-soft)]/35'
                              : ''
                        }
                      >
                        <th className="font-mono text-xs tabular-nums">#{row.row}</th>
                        <td>
                          {!row.is_valid ? (
                            <Badge tone="danger">Error</Badge>
                          ) : row.is_duplicate ? (
                            <Badge tone="warning">Duplikat</Badge>
                          ) : (
                            <Badge tone="success">Valid</Badge>
                          )}
                        </td>
                        {previewColumns.map((col) => (
                          <td key={col} className="whitespace-nowrap tabular-nums text-xs">
                            {formatCellValue(row.data?.[col])}
                          </td>
                        ))}
                        <td className="min-w-[200px] text-xs">
                          {row.errors.length > 0 ? (
                            <ul className="space-y-0.5 text-[var(--danger)] font-medium">
                              {row.errors.map((errMsg, idx) => (
                                <li key={idx}>• {errMsg}</li>
                              ))}
                            </ul>
                          ) : row.is_duplicate ? (
                            <span className="text-[var(--warning)]">
                              Sudah ada di data toko (atur di langkah 3).
                            </span>
                          ) : (
                            <span className="text-[var(--success)]">Siap diimpor</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </TableContainer>
              )}

              {filteredPreviewRows.length > 200 && (
                <p className="text-xs text-[var(--ink-subtle)]">
                  Menampilkan 200 baris pertama agar tampilan tetap ringan. Seluruh{' '}
                  {preview.valid_rows} baris valid tetap diproses saat import.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <Button variant="secondary" onClick={() => setWizardStep(1)}>
                  Kembali Pilih File
                </Button>
                <Button
                  variant="primary"
                  size="lg"
                  disabled={preview.valid_rows === 0}
                  rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => setWizardStep(3)}
                >
                  Lanjut Konfirmasi ({preview.valid_rows} Baris Valid)
                </Button>
              </div>
            </div>
          )}

          {/* Step 3: Options, Commit & Summary */}
          {wizardStep === 3 && preview && (
            <div className="space-y-5">
              {!commitResult ? (
                <>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <fieldset className="space-y-2.5 rounded-xl bg-[var(--surface-muted)]/45 p-4">
                      <legend className="text-sm font-bold text-[var(--ink)] mb-1">
                        Penanganan Data Duplikat
                      </legend>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Jika Kode Barang, barcode, atau kode sudah ada di SakuToko:
                      </p>
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-xl p-3 transition-colors ${
                          duplicateStrategy === 'skip'
                            ? 'bg-[var(--brand-soft)]'
                            : 'bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="dup-strategy"
                          value="skip"
                          checked={duplicateStrategy === 'skip'}
                          onChange={() => setDuplicateStrategy('skip')}
                          className="mt-1 h-4 w-4"
                        />
                        <div>
                          <p className="text-sm font-bold text-[var(--ink)]">
                            Lewati yang sudah ada
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">
                            Data lama tidak berubah, hanya data baru yang ditambahkan.
                          </p>
                        </div>
                      </label>
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-xl p-3 transition-colors ${
                          duplicateStrategy === 'update'
                            ? 'bg-[var(--brand-soft)]'
                            : 'bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="dup-strategy"
                          value="update"
                          checked={duplicateStrategy === 'update'}
                          onChange={() => setDuplicateStrategy('update')}
                          className="mt-1 h-4 w-4"
                        />
                        <div>
                          <p className="text-sm font-bold text-[var(--ink)]">
                            Perbarui harga &amp; info
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">
                            Cocok untuk memperbarui harga jual, harga modal, rak, atau kontak.
                          </p>
                        </div>
                      </label>
                    </fieldset>

                    <div className="space-y-4 rounded-xl bg-[var(--surface-muted)]/45 p-4">
                      <h3 className="text-sm font-bold text-[var(--ink)]">Pengaturan Tambahan</h3>
                      <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-[var(--surface)] p-3">
                        <input
                          type="checkbox"
                          checked={autoCreateCategories}
                          onChange={(e) => setAutoCreateCategories(e.target.checked)}
                          className="mt-1 h-4 w-4"
                        />
                        <div>
                          <p className="text-sm font-semibold text-[var(--ink)]">
                            Otomatis buat kategori baru jika belum ada
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">
                            {uniqueMissingCategories.length > 0
                              ? `${uniqueMissingCategories.length} kategori akan dibuat otomatis.`
                              : 'Saat ini tidak ada kategori baru yang belum terdaftar.'}
                          </p>
                        </div>
                      </label>

                      <Input
                        label="Catatan Import (opsional)"
                        placeholder="Contoh: Import stok awal dari Excel lama"
                        value={importNote}
                        onChange={(e) => setImportNote(e.target.value)}
                      />
                    </div>
                  </div>

                  {commitLoading && (
                    <div
                      className="rounded-xl bg-[var(--brand-soft)] p-4 space-y-2"
                      role="status"
                      aria-live="polite"
                    >
                      <p className="text-sm font-semibold text-[var(--ink)]">
                        Sedang menyimpan {preview.valid_rows} baris...
                      </p>
                      <progress
                        aria-label="Proses import data Excel"
                        className="w-full h-2.5 rounded-full overflow-hidden"
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <Button
                      variant="secondary"
                      disabled={commitLoading}
                      onClick={() => setWizardStep(2)}
                    >
                      Kembali ke Pratinjau
                    </Button>
                    <Button
                      variant="success"
                      size="lg"
                      loading={commitLoading}
                      leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
                      onClick={handleCommit}
                    >
                      Simpan Data Import ({preview.valid_rows} Baris)
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-5">
                  <div className="rounded-2xl bg-[var(--success-soft)] p-5 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--success)] text-[var(--success-ink)]">
                        <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                      </div>
                      <div>
                        <h3 className="text-base font-extrabold text-[var(--ink)]">
                          Import Data Selesai
                        </h3>
                        <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                          Data berhasil disimpan dan tercatat di riwayat aktivitas.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {onNavigate && (
                        <Button
                          variant="primary"
                          rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                          onClick={() =>
                            onNavigate(
                              selectedKind === 'products'
                                ? 'products'
                                : selectedKind === 'stock_opname'
                                  ? 'inventory'
                                  : 'categories',
                            )
                          }
                        >
                          {selectedKind === 'products'
                            ? 'Lihat Daftar Barang'
                            : selectedKind === 'stock_opname'
                              ? 'Buka Cek Stok Fisik'
                              : 'Lihat Pelanggan & Suplier'}
                        </Button>
                      )}
                      <Button variant="secondary" onClick={resetWizard}>
                        Import File Lain
                      </Button>
                    </div>
                  </div>

                  <MetricStrip items={commitMetrics} />

                  {commitResult.errors.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-sm font-bold text-[var(--danger)]">
                        Rincian Baris yang Gagal ({commitResult.errors.length})
                      </h4>
                      <TableContainer
                        caption="Daftar baris gagal saat simpan import"
                        maxHeightClass="max-h-64"
                      >
                        <thead>
                          <tr>
                            <th>Baris</th>
                            <th>Kolom</th>
                            <th>Pesan Error</th>
                          </tr>
                        </thead>
                        <tbody>
                          {commitResult.errors.map((err, i) => (
                            <tr key={i}>
                              <td className="font-mono text-xs tabular-nums">#{err.row}</td>
                              <td className="text-xs font-medium">{err.column || '-'}</td>
                              <td className="text-xs text-[var(--danger)]">{err.message}</td>
                            </tr>
                          ))}
                        </tbody>
                      </TableContainer>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      {/* ===== TAB 2: EXPORT (GROUPED 2-COLUMN LEDGER LIST) ===== */}
      {tab === 'export' && (
        <div className="space-y-4">
          <Card padding="sm">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preset periode unduh">
                {[
                  { id: 'today', label: 'Hari Ini' },
                  { id: '7d', label: '7 Hari' },
                  { id: 'month', label: 'Bulan Ini' },
                  { id: 'last_month', label: 'Bulan Lalu' },
                  { id: 'year', label: 'Tahun Ini' },
                  { id: 'all', label: 'Semua' },
                ].map((p) => (
                  <Button
                    key={p.id}
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      applyExportPreset(
                        p.id as 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all',
                      )
                    }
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
                  onChange={(e) => setDateFrom(e.target.value)}
                />
                <Input
                  type="date"
                  label="Sampai"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* Left column: Penjualan & Laba */}
            <Card padding="none" className="overflow-hidden">
              <div className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 px-4 py-3">
                <h2 className="text-sm font-extrabold text-[var(--ink)]">
                  {EXPORT_GROUPS[0].title}
                </h2>
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {EXPORT_GROUPS[0].items.map((meta) => (
                  <li
                    key={meta.kind}
                    className="flex items-center justify-between gap-3 px-4 py-3.5 hover:bg-[var(--surface-muted)]/40 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--ink)]">{meta.title}</span>
                        <Badge tone={meta.usesDateRange ? 'brand' : 'neutral'}>
                          {meta.usesDateRange ? 'Sesuai Tanggal' : 'Semua Data'}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{meta.description}</p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={exportingKind === meta.kind}
                      leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => handleExport(meta)}
                      className="shrink-0"
                    >
                      Unduh .xlsx
                    </Button>
                  </li>
                ))}
              </ul>
            </Card>

            {/* Right column: Barang & Stok + Pelanggan, Suplier & Shift */}
            <div className="space-y-4">
              {EXPORT_GROUPS.slice(1).map((group) => (
                <Card key={group.id} padding="none" className="overflow-hidden">
                  <div className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 px-4 py-3">
                    <h2 className="text-sm font-extrabold text-[var(--ink)]">{group.title}</h2>
                  </div>
                  <ul className="divide-y divide-[var(--border)]">
                    {group.items.map((meta) => (
                      <li
                        key={meta.kind}
                        className="flex items-center justify-between gap-3 px-4 py-3.5 hover:bg-[var(--surface-muted)]/40 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-[var(--ink)]">
                              {meta.title}
                            </span>
                            <Badge tone={meta.usesDateRange ? 'brand' : 'neutral'}>
                              {meta.usesDateRange ? 'Sesuai Tanggal' : 'Semua Data'}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                            {meta.description}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          loading={exportingKind === meta.kind}
                          leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => handleExport(meta)}
                          className="shrink-0"
                        >
                          Unduh .xlsx
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
