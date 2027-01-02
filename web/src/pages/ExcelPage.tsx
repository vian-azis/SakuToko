import React, { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  FolderPlus,
  Layers,
  Package,
  Receipt,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  TrendingUp,
  Upload,
  Users,
  Wallet,
  Clock,
  ClipboardCheck,
  BookOpen,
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
  CardHeader,
  EmptyState,
  Input,
  StatCard,
  TableContainer,
  Tabs,
} from '../components/ui';

type ExcelTab = 'import' | 'export';

interface TemplateMeta {
  kind: TemplateKind;
  title: string;
  description: string;
  columnsHint: string;
  fileName: string;
  icon: React.ReactNode;
  toneClass: string;
}

const TEMPLATES: TemplateMeta[] = [
  {
    kind: 'products',
    title: 'Master Produk & Stok Awal',
    description: 'Import katalog barang lengkap beserta SKU, barcode, kategori, HPP, harga jual, dan stok awal.',
    columnsHint: 'SKU, Barcode, Nama, Kategori, Satuan, HPP, Harga Jual, Stok Awal, Rak, Expired',
    fileName: 'Template_Produk_SakuToko.xlsx',
    icon: <Package className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--brand-soft)] text-[var(--brand)]',
  },
  {
    kind: 'categories_suppliers',
    title: 'Kategori & Suplier',
    description: 'Isi daftar kategori barang sekaligus data distributor / suplier dalam satu file praktis.',
    columnsHint: 'Tipe (KATEGORI/SUPLIER), Kode, Nama, Kontak, Telepon, Alamat',
    fileName: 'Template_Kategori_Suplier_SakuToko.xlsx',
    icon: <Layers className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--info-soft)] text-[var(--info)]',
  },
  {
    kind: 'customers',
    title: 'Pelanggan & Limit Kasbon',
    description: 'Masukkan daftar pelanggan tetap lengkap dengan nomor HP, alamat, dan batas kredit kasbon.',
    columnsHint: 'Kode, Nama, Telepon, Alamat, Limit Kasbon, Catatan',
    fileName: 'Template_Pelanggan_SakuToko.xlsx',
    icon: <Users className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--success-soft)] text-[var(--success)]',
  },
  {
    kind: 'stock_opname',
    title: 'Lembar Stock Opname',
    description: 'Unggah hasil hitung fisik rak dari spreadsheet untuk mempercepat penyesuaian stok.',
    columnsHint: 'SKU/Barcode, Nama Produk, Stok Sistem, Stok Fisik, Catatan',
    fileName: 'Template_Stock_Opname_SakuToko.xlsx',
    icon: <ClipboardCheck className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  },
];

interface ExportMeta {
  kind: ExportKind;
  title: string;
  description: string;
  usesDateRange: boolean;
  filePrefix: string;
  icon: React.ReactNode;
  toneClass: string;
}

const EXPORTS: ExportMeta[] = [
  {
    kind: 'products',
    title: 'Katalog Produk',
    description: 'Semua produk aktif, stok, harga beli/jual, rak, dan tanggal kedaluwarsa.',
    usesDateRange: false,
    filePrefix: 'Katalog_Produk',
    icon: <Package className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--brand-soft)] text-[var(--brand)]',
  },
  {
    kind: 'sales_summary',
    title: 'Penjualan Ringkas',
    description: 'Rekap per nota/invoice: omzet, diskon, PPN, HPP, pembayaran, dan status.',
    usesDateRange: true,
    filePrefix: 'Penjualan_Ringkas',
    icon: <Receipt className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--success-soft)] text-[var(--success)]',
  },
  {
    kind: 'sales_detail',
    title: 'Penjualan Detail (Per Item)',
    description: 'Rincian setiap barang terjual lengkap dengan qty, satuan, harga, dan laba per baris.',
    usesDateRange: true,
    filePrefix: 'Penjualan_Detail',
    icon: <BookOpen className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--info-soft)] text-[var(--info)]',
  },
  {
    kind: 'purchases',
    title: 'Pembelian / Restock',
    description: 'Daftar faktur pembelian dari suplier, metode HPP, status lunas/hutang.',
    usesDateRange: true,
    filePrefix: 'Pembelian',
    icon: <ShoppingBag className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  },
  {
    kind: 'stock_ledger',
    title: 'Kartu Stok',
    description: 'Mutasi keluar-masuk stok: sebelum, perubahan, sesudah, referensi dokumen.',
    usesDateRange: true,
    filePrefix: 'Kartu_Stok',
    icon: <Layers className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--brand-soft)] text-[var(--brand)]',
  },
  {
    kind: 'debts',
    title: 'Hutang & Piutang',
    description: 'Saldo kasbon pelanggan dan hutang suplier beserta status jatuh tempo.',
    usesDateRange: false,
    filePrefix: 'Hutang_Piutang',
    icon: <Users className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  },
  {
    kind: 'shifts',
    title: 'Rekap Shift Kasir',
    description: 'Modal awal, kas seharusnya, uang fisik akhir, dan selisih kas per shift.',
    usesDateRange: true,
    filePrefix: 'Shift_Kasir',
    icon: <Clock className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--info-soft)] text-[var(--info)]',
  },
  {
    kind: 'expenses',
    title: 'Pengeluaran & Kas Operasional',
    description: 'Catatan biaya listrik, gaji, sewa, plastik, dan pemasukan lain harian.',
    usesDateRange: true,
    filePrefix: 'Kas_Operasional',
    icon: <Wallet className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  },
  {
    kind: 'profit_loss',
    title: 'Laporan Laba Rugi',
    description: 'Ringkasan penjualan bersih, HPP, laba kotor, biaya operasional, dan laba bersih.',
    usesDateRange: true,
    filePrefix: 'Laba_Rugi',
    icon: <TrendingUp className="h-5 w-5" aria-hidden="true" />,
    toneClass: 'bg-[var(--success-soft)] text-[var(--success)]',
  },
];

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
      addToast({ title: 'Pilih file dulu', description: 'Tarik file Excel atau klik tombol Pilih File.', tone: 'warning' });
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
        description: err instanceof ApiError ? err.message : 'Pastikan format kolom sesuai template.',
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
        title: 'Import selesai!',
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

  const filteredPreviewRows = useMemo(() => {
    if (!preview) return [];
    return preview.rows.filter((row) => {
      if (errorsOnly && row.is_valid) return false;
      if (duplicatesOnly && !row.is_duplicate) return false;
      return true;
    });
  }, [preview, errorsOnly, duplicatesOnly]);

  const applyExportPreset = (preset: 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all') => {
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

  const handleExport = async (meta: ExportMeta) => {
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
      const stamp = dateFrom && dateTo && meta.usesDateRange ? `${dateFrom}_sd_${dateTo}` : toIsoDateInput();
      const fileName = `${meta.filePrefix}_${stamp}.xlsx`;
      downloadBlob(blob, fileName);
      addToast({
        title: 'File Excel berhasil diunduh',
        description: fileName,
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengekspor data',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan saat ekspor.',
        tone: 'error',
      });
    } finally {
      setExportingKind(null);
    }
  };

  const activeTemplate = TEMPLATES.find((t) => t.kind === selectedKind) ?? TEMPLATES[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--ink)] flex items-center gap-2.5">
            <FileSpreadsheet className="h-7 w-7 text-[var(--brand)]" aria-hidden="true" />
            Import &amp; Export Excel
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Unggah atau unduh data barang, stok, dan laporan dalam format Excel.
          </p>
        </div>
      </div>

      <Tabs<ExcelTab>
        ariaLabel="Pilih mode Import atau Export Excel"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'import', label: 'Import Excel', icon: <Upload className="h-4 w-4" aria-hidden="true" /> },
          { id: 'export', label: 'Export Laporan (.xlsx)', icon: <Download className="h-4 w-4" aria-hidden="true" /> },
        ]}
      />

      {tab === 'import' && (
        <div className="space-y-6">
          {/* 4 Template Cards */}
          <section aria-labelledby="templates-heading">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="templates-heading" className="text-base font-bold text-[var(--ink)]">
                  Unduh Template Excel Siap Pakai
                </h2>
                <p className="text-xs text-[var(--ink-muted)]">
                  Setiap template sudah dilengkapi contoh pengisian dan sheet <strong>Panduan</strong> dalam Bahasa Indonesia.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {TEMPLATES.map((tpl) => {
                const isSelected = selectedKind === tpl.kind;
                return (
                  <Card
                    key={tpl.kind}
                    padding="sm"
                    className={`flex flex-col justify-between gap-3 transition-all ${
                      isSelected ? 'border-[var(--brand)] ring-2 ring-[var(--brand)]/20' : ''
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${tpl.toneClass}`}>
                          {tpl.icon}
                        </div>
                        {isSelected && <Badge tone="brand">Dipilih</Badge>}
                      </div>
                      <h3 className="text-sm font-bold text-[var(--ink)]">{tpl.title}</h3>
                      <p className="text-xs text-[var(--ink-muted)] leading-relaxed">{tpl.description}</p>
                      <p className="text-[11px] text-[var(--ink-subtle)] bg-[var(--surface-muted)] rounded-lg px-2.5 py-1.5">
                        Kolom: {tpl.columnsHint}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        loading={downloadingTemplate === tpl.kind}
                        leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => handleDownloadTemplate(tpl)}
                      >
                        Unduh .xlsx
                      </Button>
                      <Button
                        variant={isSelected ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => {
                          setSelectedKind(tpl.kind);
                          if (wizardStep !== 1) resetWizard();
                        }}
                      >
                        Pilih
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>

          {/* 3-Step Import Flow */}
          <Card>
            <CardHeader
              title="Langkah Import Data"
              subtitle={`Jenis data aktif: ${activeTemplate.title}`}
              action={
                (wizardStep > 1 || selectedFile) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={resetWizard}
                  >
                    Mulai Ulang
                  </Button>
                )
              }
            />

            {/* Step Indicator */}
            <ol className="mb-6 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Tahapan import Excel">
              {[
                { num: 1, title: '1. Pilih File', desc: 'Unggah .xlsx, .xls, atau .csv' },
                { num: 2, title: '2. Pratinjau & Validasi', desc: 'Cek otomatis baris bermasalah' },
                { num: 3, title: '3. Konfirmasi & Simpan', desc: 'Atur duplikat & simpan data' },
              ].map((s) => {
                const active = wizardStep === s.num;
                const done = wizardStep > s.num || (s.num === 3 && Boolean(commitResult));
                return (
                  <li
                    key={s.num}
                    className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                      active
                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                        : done
                          ? 'border-[var(--success)]/35 bg-[var(--success-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-muted)]/60'
                    }`}
                  >
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
                        active
                          ? 'bg-[var(--brand)] text-[var(--brand-ink)]'
                          : done
                            ? 'bg-[var(--success)] text-[var(--success-ink)]'
                            : 'bg-[var(--surface)] text-[var(--ink-muted)] border border-[var(--border-strong)]'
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

            {/* Step 1: Dropzone */}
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
                  className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center cursor-pointer transition-all ${
                    dragActive
                      ? 'border-[var(--brand)] bg-[var(--brand-soft)] scale-[1.005]'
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
                    className={`mb-3 flex h-14 w-14 items-center justify-center rounded-2xl ${
                      selectedFile
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    }`}
                  >
                    {selectedFile ? (
                      <FileSpreadsheet className="h-7 w-7" aria-hidden="true" />
                    ) : (
                      <FileUp className="h-7 w-7" aria-hidden="true" />
                    )}
                  </div>
                  {selectedFile ? (
                    <>
                      <p className="text-base font-bold text-[var(--ink)]">{selectedFile.name}</p>
                      <p className="mt-1 text-xs text-[var(--ink-muted)] tabular-nums">
                        Ukuran: {formatBytes(selectedFile.size)} • Klik untuk mengganti file
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-base font-bold text-[var(--ink)]">
                        Tarik &amp; lepas file Excel di sini
                      </p>
                      <p className="mt-1 text-sm text-[var(--ink-muted)]">
                        atau klik untuk memilih file dari komputer (`.xlsx`, `.xls`, `.ods`, `.csv`)
                      </p>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-[var(--ink-muted)] flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--brand)] shrink-0" aria-hidden="true" />
                    Belum ada file? Unduh template <strong>{activeTemplate.title}</strong> di atas lalu isi barisnya.
                  </p>
                  <Button
                    variant="primary"
                    size="lg"
                    disabled={!selectedFile}
                    loading={previewLoading}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    onClick={handleRunPreview}
                  >
                    Periksa &amp; Pratinjau File
                  </Button>
                </div>
              </div>
            )}

            {/* Step 2: Preview & Auto-Validation */}
            {wizardStep === 2 && preview && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <StatCard
                    label="Total Baris"
                    value={formatNumber(preview.total_rows)}
                    icon={<FileSpreadsheet className="h-5 w-5" />}
                    tone="info"
                  />
                  <StatCard
                    label="Siap Diimport"
                    value={formatNumber(preview.valid_rows)}
                    icon={<CheckCircle2 className="h-5 w-5" />}
                    tone="success"
                  />
                  <StatCard
                    label="Perlu Diperbaiki"
                    value={formatNumber(preview.error_rows)}
                    icon={<AlertCircle className="h-5 w-5" />}
                    tone={preview.error_rows > 0 ? 'danger' : 'neutral'}
                  />
                  <StatCard
                    label="Terdeteksi Duplikat"
                    value={formatNumber(preview.duplicate_rows)}
                    icon={<AlertTriangle className="h-5 w-5" />}
                    tone={preview.duplicate_rows > 0 ? 'warning' : 'neutral'}
                  />
                </div>

                {preview.missing_categories.length > 0 && (
                  <div className="rounded-xl border border-[var(--info)]/35 bg-[var(--info-soft)] px-4 py-3 text-sm text-[var(--ink)] flex items-start gap-2.5">
                    <FolderPlus className="h-5 w-5 text-[var(--info)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">
                        Ditemukan {preview.missing_categories.length} kategori baru yang belum ada di sistem:
                      </p>
                      <p className="mt-1 text-xs text-[var(--ink-muted)]">
                        {preview.missing_categories.join(', ')}
                      </p>
                    </div>
                  </div>
                )}

                {preview.warnings.length > 0 && (
                  <div className="rounded-xl border border-[var(--warning)]/35 bg-[var(--warning-soft)] px-4 py-3 text-xs text-[var(--ink)] space-y-1">
                    {preview.warnings.map((w, i) => (
                      <p key={i} className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{w}</span>
                      </p>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-sm font-medium text-[var(--ink)]">
                      <input
                        type="checkbox"
                        checked={errorsOnly}
                        onChange={(e) => setErrorsOnly(e.target.checked)}
                        className="h-4 w-4 rounded"
                      />
                      Tampilkan error saja ({preview.error_rows})
                    </label>
                    {preview.duplicate_rows > 0 && (
                      <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-sm font-medium text-[var(--ink)]">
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
                    title={errorsOnly ? 'Tidak ada baris yang error!' : 'Tidak ada baris sesuai filter'}
                    description={
                      errorsOnly
                        ? 'Semua baris yang Anda unggah lolos validasi otomatis.'
                        : 'Matikan filter untuk melihat seluruh data preview.'
                    }
                  />
                ) : (
                  <TableContainer
                    caption="Preview validasi data Excel"
                    maxHeightClass="max-h-[420px]"
                  >
                    <thead>
                      <tr>
                        <th>Baris</th>
                        <th>Status</th>
                        {previewColumns.map((col) => (
                          <th key={col}>{col.replace(/_/g, ' ')}</th>
                        ))}
                        <th>Keterangan / Pesan Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredPreviewRows.slice(0, 200).map((row) => (
                        <tr
                          key={row.row}
                          className={!row.is_valid ? 'bg-[var(--danger-soft)]/50' : row.is_duplicate ? 'bg-[var(--warning-soft)]/35' : ''}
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
                          <td className="min-w-[220px] text-xs">
                            {row.errors.length > 0 ? (
                              <ul className="space-y-0.5 text-[var(--danger)] font-medium">
                                {row.errors.map((errMsg, idx) => (
                                  <li key={idx}>• {errMsg}</li>
                                ))}
                              </ul>
                            ) : row.is_duplicate ? (
                              <span className="text-[var(--warning)]">
                                Sudah ada di database (atur di langkah 3).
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
                    Menampilkan 200 baris pertama agar tampilan tetap ringan. Seluruh {preview.valid_rows} baris valid tetap akan diproses saat import.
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
                      <fieldset className="space-y-2.5 rounded-2xl border border-[var(--border)] p-4">
                        <legend className="px-1 text-sm font-bold text-[var(--ink)]">
                          Penanganan Data Duplikat
                        </legend>
                        <p className="text-xs text-[var(--ink-muted)]">
                          Jika SKU, barcode, atau kode sudah ada di data SakuToko:
                        </p>
                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                            duplicateStrategy === 'skip'
                              ? 'border-[var(--brand)] bg-[var(--brand-soft)]/70'
                              : 'border-[var(--border)] hover:bg-[var(--surface-muted)]'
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
                            <p className="text-sm font-bold text-[var(--ink)]">Lewati yang sudah ada</p>
                            <p className="text-xs text-[var(--ink-muted)]">
                              Aman! Data lama tidak berubah, hanya data baru yang ditambahkan.
                            </p>
                          </div>
                        </label>
                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                            duplicateStrategy === 'update'
                              ? 'border-[var(--brand)] bg-[var(--brand-soft)]/70'
                              : 'border-[var(--border)] hover:bg-[var(--surface-muted)]'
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
                            <p className="text-sm font-bold text-[var(--ink)]">Update harga &amp; info</p>
                            <p className="text-xs text-[var(--ink-muted)]">
                              Cocok untuk update massal harga jual, HPP, rak, atau informasi kontak.
                            </p>
                          </div>
                        </label>
                      </fieldset>

                      <div className="space-y-4 rounded-2xl border border-[var(--border)] p-4">
                        <h3 className="text-sm font-bold text-[var(--ink)]">Pengaturan Tambahan</h3>
                        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3">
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
                              {preview.missing_categories.length > 0
                                ? `${preview.missing_categories.length} kategori akan dibuat otomatis.`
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
                      <div className="rounded-xl border border-[var(--brand)]/35 bg-[var(--brand-soft)] p-4 space-y-2" role="status" aria-live="polite">
                        <p className="text-sm font-semibold text-[var(--ink)]">
                          Sedang menyimpan {preview.valid_rows} baris dalam satu transaksi aman...
                        </p>
                        <progress
                          aria-label="Proses import data Excel"
                          className="w-full h-2.5 rounded-full overflow-hidden"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <Button variant="secondary" disabled={commitLoading} onClick={() => setWizardStep(2)}>
                        Kembali ke Pratinjau
                      </Button>
                      <Button
                        variant="success"
                        size="lg"
                        loading={commitLoading}
                        leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
                        onClick={handleCommit}
                      >
                        Jalankan Import Sekarang ({preview.valid_rows} Baris)
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="space-y-5">
                    <div className="rounded-2xl border border-[var(--success)]/35 bg-[var(--success-soft)] p-5 flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--success)] text-[var(--success-ink)]">
                          <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                        </div>
                        <div>
                          <h3 className="text-lg font-extrabold text-[var(--ink)]">
                            Import Data Selesai!
                          </h3>
                          <p className="text-sm text-[var(--ink-muted)]">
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
                              ? 'Lihat Produk'
                              : selectedKind === 'stock_opname'
                                ? 'Buka Stok & Opname'
                                : 'Lihat Relasi'}
                          </Button>
                        )}
                        <Button variant="secondary" onClick={resetWizard}>
                          Import File Lain
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                      <StatCard label="Ditambahkan" value={formatNumber(commitResult.inserted)} tone="success" />
                      <StatCard label="Diperbarui" value={formatNumber(commitResult.updated)} tone="info" />
                      <StatCard label="Dilewati" value={formatNumber(commitResult.skipped)} tone="warning" />
                      <StatCard label="Kategori Baru" value={formatNumber(commitResult.categories_created)} tone="brand" />
                      <StatCard label="Gagal" value={formatNumber(commitResult.failed)} tone={commitResult.failed > 0 ? 'danger' : 'neutral'} />
                    </div>

                    {commitResult.errors.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-sm font-bold text-[var(--danger)]">
                          Rincian Baris yang Gagal ({commitResult.errors.length})
                        </h4>
                        <TableContainer caption="Daftar baris gagal saat simpan import" maxHeightClass="max-h-64">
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
        </div>
      )}

      {tab === 'export' && (
        <div className="space-y-5">
          <Card padding="sm">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-2">
                <p className="text-sm font-bold text-[var(--ink)]">Filter Rentang Tanggal Export</p>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'today', label: 'Hari Ini' },
                    { id: '7d', label: '7 Hari' },
                    { id: 'month', label: 'Bulan Ini' },
                    { id: 'last_month', label: 'Bulan Lalu' },
                    { id: 'year', label: 'Tahun Ini' },
                    { id: 'all', label: 'Semua Data' },
                  ].map((p) => (
                    <Button
                      key={p.id}
                      variant="secondary"
                      size="sm"
                      onClick={() => applyExportPreset(p.id as 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all')}
                    >
                      {p.label}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2.5">
                <Input
                  type="date"
                  label="Dari Tanggal"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
                <Input
                  type="date"
                  label="Sampai Tanggal"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {EXPORTS.map((meta) => (
              <Card key={meta.kind} className="flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${meta.toneClass}`}>
                      {meta.icon}
                    </div>
                    <Badge tone={meta.usesDateRange ? 'brand' : 'neutral'}>
                      {meta.usesDateRange ? 'Pakai Filter Tanggal' : 'Seluruh Data'}
                    </Badge>
                  </div>
                  <h3 className="text-base font-bold text-[var(--ink)]">{meta.title}</h3>
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">{meta.description}</p>
                </div>
                <Button
                  variant="primary"
                  loading={exportingKind === meta.kind}
                  leftIcon={<Download className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => handleExport(meta)}
                >
                  Unduh .xlsx
                </Button>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
