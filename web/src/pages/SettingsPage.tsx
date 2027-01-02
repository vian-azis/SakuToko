import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  Edit3,
  Eraser,
  Eye,
  Gift,
  History,
  KeyRound,
  Landmark,
  Lock,
  Maximize2,
  Plus,
  Power,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Star,
  Store,
  Trash2,
  Upload,
  Users,
  Wrench,
} from 'lucide-react';
import { api, ApiError, downloadBlob, printHtmlDocument, resolveMediaUrl } from '../lib/api';
import {
  auditActionLabel,
  formatBytes,
  formatDateTimeIndo,
  formatNumber,
  formatRupiah,
  paymentMethodLabel,
  roleLabel,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  AuditLog,
  BackupHealth,
  BackupInfo,
  BackupManifest,
  DbDiagnostics,
  HppMethod,
  LoyaltySettings,
  NavRoute,
  StorageStats,
  StoreBankAccount,
  StoreProfile,
  User,
  UserRole,
} from '../types';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  ColorThemePicker,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  MetricStrip,
  Pagination,
  RupiahInput,
  Select,
  Skeleton,
  StoreLogo,
  TableContainer,
  Tabs,
  Textarea,
  ThemeToggle,
} from '../components/ui';

type SettingsTab = 'profile' | 'payment' | 'printer' | 'users' | 'audit' | 'backup';

const RBAC_MATRIX = [
  { feature: 'Transaksi Kasir & Tahan Pesanan', owner: true, manager: true, cashier: true },
  {
    feature: 'Diskon Nota & Batalkan / Retur (PIN Pemilik/Manajer)',
    owner: true,
    manager: true,
    cashier: false,
  },
  {
    feature: 'Lihat Harga Modal, Untung & Laba Bersih',
    owner: true,
    manager: true,
    cashier: false,
  },
  {
    feature: 'Kelola Barang, Harga Grosir & Multi-Satuan',
    owner: true,
    manager: true,
    cashier: false,
  },
  {
    feature: 'Kulakan, Cek Stok Fisik & Kas Pengeluaran',
    owner: true,
    manager: true,
    cashier: false,
  },
  { feature: 'Import / Export Excel', owner: true, manager: true, cashier: false },
  {
    feature: 'Kelola Pengguna, Riwayat Aktivitas & Backup',
    owner: true,
    manager: false,
    cashier: false,
  },
];

const TABLE_LABELS: Record<string, string> = {
  products: 'Barang',
  sales: 'Transaksi Penjualan',
  sale_items: 'Rincian Penjualan',
  purchases: 'Kulakan / Pembelian',
  customers: 'Pelanggan',
  suppliers: 'Suplier',
  categories: 'Kategori Barang',
  stock_movements: 'Kartu Stok',
  stock_opnames: 'Cek Stok Fisik',
  cash_entries: 'Kas & Pengeluaran',
  cashier_shifts: 'Shift Kasir',
  users: 'Pengguna',
  audit_logs: 'Riwayat Aktivitas',
  paired_devices: 'HP Terhubung',
};

function friendlyTableName(raw: string): string {
  return TABLE_LABELS[raw] ?? raw;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const AUDIT_FIELD_LABELS: Record<string, string> = {
  invoice_no: 'No. Nota',
  purchase_no: 'No. Kulakan',
  return_no: 'No. Retur',
  opname_no: 'No. Cek Stok',
  receipt_no: 'No. Kwitansi',
  sale_id: 'ID Transaksi',
  product_id: 'ID Barang',
  product_name: 'Nama Barang',
  name: 'Nama',
  sku: 'Kode Barang',
  customer_name: 'Pelanggan',
  supplier_name: 'Suplier',
  grand_total: 'Total',
  total: 'Total',
  total_refund: 'Total Pengembalian',
  refund_amount: 'Nominal Pengembalian',
  amount: 'Nominal',
  paid_total: 'Total Dibayar',
  paid_amount: 'Dibayar',
  debt_amount: 'Sisa Kasbon / Utang',
  opening_cash: 'Modal Awal',
  closing_cash: 'Uang Fisik Akhir',
  expected_cash: 'Kas Seharusnya',
  discrepancy: 'Selisih Kas',
  sell_price: 'Harga Jual',
  old_sell_price: 'Harga Jual Lama',
  new_sell_price: 'Harga Jual Baru',
  old_price: 'Harga Lama',
  new_price: 'Harga Baru',
  buy_price_avg: 'Harga Modal',
  unit_cost: 'Harga Modal',
  qty: 'Jumlah',
  qty_delta: 'Perubahan Stok',
  qty_before: 'Stok Sebelum',
  qty_after: 'Stok Sesudah',
  counted_qty: 'Stok Fisik',
  total_items: 'Jumlah Barang',
  inserted: 'Ditambahkan',
  updated: 'Diperbarui',
  skipped: 'Dilewati',
  failed: 'Gagal',
  categories_created: 'Kategori Baru',
  method: 'Metode Bayar',
  payment_method: 'Metode Bayar',
  refund_method: 'Metode Pengembalian',
  reason: 'Alasan',
  notes: 'Catatan',
  note: 'Catatan',
  file_name: 'Nama File',
  size_bytes: 'Ukuran File',
  device_name: 'Perangkat HP',
  role: 'Peran',
  username: 'Username',
  full_name: 'Nama Lengkap',
  approved_by: 'Disetujui Oleh',
  status: 'Status',
  kind: 'Jenis Data',
  category: 'Kategori',
  entry_type: 'Jenis Kas',
  bank_name: 'Nama Bank',
  account_number: 'Nomor Rekening',
  account_holder: 'Atas Nama',
  party_name: 'Nama Pihak',
  party_type: 'Tipe Pihak',
  balance_before: 'Saldo Sebelum',
  balance_after: 'Saldo Sesudah',
};

const RUPIAH_KEYS = new Set([
  'grand_total',
  'total',
  'total_refund',
  'refund_amount',
  'amount',
  'paid_total',
  'paid_amount',
  'debt_amount',
  'opening_cash',
  'closing_cash',
  'expected_cash',
  'discrepancy',
  'sell_price',
  'old_sell_price',
  'new_sell_price',
  'old_price',
  'new_price',
  'buy_price_avg',
  'unit_cost',
  'balance_before',
  'balance_after',
  'total_diff_value',
]);

function formatAuditValue(key: string, val: unknown): string {
  if (val === null || val === undefined || val === '') return '-';
  if (typeof val === 'boolean') return val ? 'Ya' : 'Tidak';
  if (typeof val === 'number') {
    if (key === 'size_bytes') return formatBytes(val);
    if (RUPIAH_KEYS.has(key) || key.endsWith('_rp') || key.endsWith('_amount') || key.endsWith('_price')) {
      return formatRupiah(val);
    }
    return formatNumber(val);
  }
  if (typeof val === 'string') {
    if (key === 'method' || key === 'payment_method' || key === 'refund_method') {
      return paymentMethodLabel(val);
    }
    if (key === 'role' || key === 'user_role') {
      return roleLabel(val);
    }
    if (key === 'entry_type') {
      return val === 'INCOME' ? 'Pemasukan' : val === 'EXPENSE' ? 'Pengeluaran' : val;
    }
    if (key === 'party_type') {
      return val === 'CUSTOMER' ? 'Pelanggan' : val === 'SUPPLIER' ? 'Suplier' : val;
    }
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '-';
    return val
      .map((item) =>
        typeof item === 'object' && item !== null
          ? Object.entries(item as Record<string, unknown>)
              .map(([k, v]) => `${AUDIT_FIELD_LABELS[k] ?? k}: ${formatAuditValue(k, v)}`)
              .join(', ')
          : String(item),
      )
      .join(' | ');
  }
  if (typeof val === 'object') {
    return Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => `${AUDIT_FIELD_LABELS[k] ?? k}: ${formatAuditValue(k, v)}`)
      .join(', ');
  }
  return String(val);
}

function parseAuditDetailRows(detailsJson: string | null): { label: string; value: string }[] {
  if (!detailsJson) return [];
  try {
    const parsed: unknown = JSON.parse(detailsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => ({
          label:
            AUDIT_FIELD_LABELS[k] ??
            k
              .replace(/_/g, ' ')
              .replace(/\b\w/g, (c) => c.toUpperCase()),
          value: formatAuditValue(k, v),
        }));
    }
    return [{ label: 'Rincian', value: String(parsed) }];
  } catch {
    return [{ label: 'Keterangan', value: detailsJson }];
  }
}

function auditBadgeTone(
  action: string,
): 'danger' | 'info' | 'warning' | 'success' | 'brand' | 'neutral' {
  const up = action.toUpperCase();
  if (up.includes('VOID') || up.includes('DELETE') || up.includes('CLEAR') || up.includes('REVOKE')) {
    return 'danger';
  }
  if (up.includes('BACKUP') || up.includes('RESTORE')) return 'info';
  if (up.includes('RETURN') || up.includes('ADJUST')) return 'warning';
  if (up.includes('CREATE') || up.includes('FINALIZE') || up.includes('PAIR')) return 'success';
  return 'brand';
}

export default function SettingsPage({
  onNavigate: _onNavigate,
}: {
  onNavigate?: (route: NavRoute) => void;
}) {
  const queryClient = useQueryClient();
  const currentUser = useAppStore((s) => s.user);
  const storeGlobal = useAppStore((s) => s.store);
  const setStoreGlobal = useAppStore((s) => s.setStore);
  const addToast = useAppStore((s) => s.addToast);

  const isOwner = currentUser?.role === 'OWNER';
  const isCashier = currentUser?.role === 'CASHIER';

  const [tab, setTab] = useState<SettingsTab>(() => {
    try {
      const requested = window.sessionStorage.getItem('sakutoko-settings-tab');
      if (requested === 'payment' && !isCashier) {
        window.sessionStorage.removeItem('sakutoko-settings-tab');
        return 'payment';
      }
    } catch {
      // Ignore storage errors
    }
    return 'profile';
  });
  const [profileLoading, setProfileLoading] = useState(true);
  const [savingStore, setSavingStore] = useState(false);
  const [savingQrisText, setSavingQrisText] = useState(false);

  // Store & Printer Form State
  const [form, setForm] = useState<Partial<StoreProfile>>({});
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [deletingLogo, setDeletingLogo] = useState(false);
  const [confirmDeleteLogo, setConfirmDeleteLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  // Rekening & QRIS State
  const [uploadingQris, setUploadingQris] = useState(false);
  const [deletingQris, setDeletingQris] = useState(false);
  const [confirmDeleteQris, setConfirmDeleteQris] = useState(false);
  const [qrisZoomOpen, setQrisZoomOpen] = useState(false);
  const qrisInputRef = useRef<HTMLInputElement | null>(null);

  const [bankAccounts, setBankAccounts] = useState<StoreBankAccount[]>([]);
  const [bankAccountsLoading, setBankAccountsLoading] = useState(false);
  const [bankDialogOpen, setBankDialogOpen] = useState(false);
  const [editingBank, setEditingBank] = useState<StoreBankAccount | null>(null);
  const [bankForm, setBankForm] = useState({
    bank_name: '',
    account_number: '',
    account_holder: '',
    notes: '',
    is_default: false,
    is_active: true,
  });
  const [savingBank, setSavingBank] = useState(false);
  const [togglingBankId, setTogglingBankId] = useState<string | null>(null);
  const [deleteBankTarget, setDeleteBankTarget] = useState<StoreBankAccount | null>(null);
  const [deletingBank, setDeletingBank] = useState(false);
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);

  // Users State
  const [users, setUsers] = useState<User[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [userForm, setUserForm] = useState({
    username: '',
    full_name: '',
    role: 'CASHIER' as UserRole,
    phone: '',
    password: '',
    pin: '',
    clear_pin: false,
    is_active: true,
  });
  const [savingUser, setSavingUser] = useState(false);

  // Audit State
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditSearch, setAuditSearch] = useState('');
  const [debouncedAuditSearch, setDebouncedAuditSearch] = useState('');
  const [auditAction, setAuditAction] = useState('');
  const [auditLoading, setAuditLoading] = useState(false);
  const [selectedAudit, setSelectedAudit] = useState<AuditLog | null>(null);
  const auditReqSeqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedAuditSearch(auditSearch.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [auditSearch]);

  // Backup State
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [backupHealth, setBackupHealth] = useState<BackupHealth | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupNote, setBackupNote] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [cleaningMedia, setCleaningMedia] = useState(false);
  const [verifyResult, setVerifyResult] = useState<{
    fileName: string;
    manifest: BackupManifest;
  } | null>(null);
  const [verifyingFile, setVerifyingFile] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupInfo | null>(null);
  const [uploadRestoreFile, setUploadRestoreFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [dbDiag, setDbDiag] = useState<DbDiagnostics | null>(null);
  const [optimizingDb, setOptimizingDb] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [clearDemoConfirmOpen, setClearDemoConfirmOpen] = useState(false);
  const [clearDemoConfirmText, setClearDemoConfirmText] = useState('');
  const [clearingDemo, setClearingDemo] = useState(false);
  const uploadBackupInputRef = useRef<HTMLInputElement | null>(null);

  // Loyalty Points State
  const [loyalty, setLoyalty] = useState<LoyaltySettings>({
    enabled: false,
    earn_per_rp: 10000,
    point_value_rp: 100,
  });
  const [savingLoyalty, setSavingLoyalty] = useState(false);

  // Hardware ESC/POS Diagnostic & Windows Printers State
  const [availablePrinters, setAvailablePrinters] = useState<string[]>([]);
  const [printersLoading, setPrintersLoading] = useState(false);
  const [manualPrinterMode, setManualPrinterMode] = useState(false);
  const [testingEscpos, setTestingEscpos] = useState(false);
  const [kickingDrawer, setKickingDrawer] = useState(false);

  const loadStore = useCallback(async () => {
    setProfileLoading(true);
    try {
      const [data, loyaltyData] = await Promise.all([
        api.store.get(),
        api.store.getLoyaltySettings().catch(() => null),
      ]);
      setForm(data);
      setStoreGlobal(data);
      if (loyaltyData) setLoyalty(loyaltyData);
    } catch (err) {
      const fallback = useAppStore.getState().store;
      if (fallback) setForm(fallback);
      addToast({
        title: 'Gagal memuat profil toko',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setProfileLoading(false);
    }
  }, [addToast, setStoreGlobal]);

  useEffect(() => {
    void loadStore();
  }, [loadStore]);

  const loadUsers = useCallback(async () => {
    if (!isOwner) return;
    setUsersLoading(true);
    try {
      setUsers(await api.users.list());
    } catch (err) {
      addToast({
        title: 'Gagal memuat pengguna',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setUsersLoading(false);
    }
  }, [isOwner, addToast]);

  const loadAudit = useCallback(async () => {
    if (isCashier) return;
    const reqId = ++auditReqSeqRef.current;
    setAuditLoading(true);
    try {
      const res = await api.audit.list({
        search: debouncedAuditSearch || undefined,
        action: auditAction || undefined,
        page: auditPage,
        page_size: 20,
      });
      if (auditReqSeqRef.current !== reqId) return;
      setAuditLogs(res.items);
      setAuditTotal(res.total);
    } catch (err) {
      if (auditReqSeqRef.current !== reqId) return;
      addToast({
        title: 'Gagal memuat riwayat aktivitas',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      if (auditReqSeqRef.current === reqId) setAuditLoading(false);
    }
  }, [isCashier, debouncedAuditSearch, auditAction, auditPage, addToast]);

  const loadBackups = useCallback(async () => {
    if (!isOwner) return;
    setBackupLoading(true);
    try {
      const [stats, list, health] = await Promise.all([
        api.backups.storageStats(),
        api.backups.list(),
        api.backups.health().catch(() => null),
      ]);
      setStorageStats(stats);
      setBackups(list);
      setBackupHealth(health);
    } catch (err) {
      addToast({
        title: 'Gagal memuat data backup',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setBackupLoading(false);
    }
  }, [isOwner, addToast]);

  const handleSaveLoyalty = async () => {
    const earnPer = Math.max(100, Math.round(Number(loyalty.earn_per_rp) || 0));
    const pointVal = Math.max(1, Math.round(Number(loyalty.point_value_rp) || 0));
    setSavingLoyalty(true);
    try {
      const updated = await api.store.updateLoyaltySettings({
        enabled: loyalty.enabled,
        earn_per_rp: earnPer,
        point_value_rp: pointVal,
      });
      setLoyalty(updated);
      void queryClient.invalidateQueries({ queryKey: ['loyalty-settings'] });
      addToast({ title: 'Pengaturan Poin Pelanggan disimpan', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan pengaturan poin',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setSavingLoyalty(false);
    }
  };

  const handleEscposTestPage = async () => {
    setTestingEscpos(true);
    try {
      const mm = form.receipt_paper_width === '58mm' ? 58 : 80;
      const res = await api.printer.escposTestPage(mm);
      const needsModeSwitch = form.printer_mode !== 'escpos';
      const modeHint = needsModeSwitch
        ? ' Ubah Mode Cetak ke "Cetak Langsung USB (ESC/POS)" lalu simpan agar tombol cetak USB muncul di Kasir.'
        : '';
      if (res.blob) {
        downloadBlob(res.blob, `tes_thermal_${mm}mm.bin`);
        addToast({
          title: `File tes printer thermal (${mm}mm) diunduh`,
          description: needsModeSwitch ? modeHint.trim() : undefined,
          tone: 'success',
          durationMs: needsModeSwitch ? 7000 : 4200,
        });
      } else {
        addToast({
          title: 'Halaman tes thermal terkirim',
          description: `${res.message || `Printer: ${res.printer_name || 'Utama'}.`}${modeHint}`,
          tone: 'success',
          durationMs: needsModeSwitch ? 7000 : 4200,
        });
      }
    } catch (err) {
      addToast({
        title: 'Gagal mencetak halaman tes thermal',
        description:
          err instanceof ApiError ? err.message : 'Pastikan printer thermal terhubung.',
        tone: 'error',
      });
    } finally {
      setTestingEscpos(false);
    }
  };

  const handleDrawerKick = async () => {
    setKickingDrawer(true);
    try {
      const res = await api.printer.drawerKick();
      if (res.blob) {
        downloadBlob(res.blob, 'buka_laci_kas.bin');
        addToast({
          title: 'Perintah buka laci kas diunduh',
          description: 'Pada aplikasi desktop Windows, perintah dikirim langsung ke printer.',
          tone: 'info',
        });
      } else {
        addToast({
          title: 'Sinyal buka laci kas terkirim',
          description: res.message || `Printer: ${res.printer_name || 'Utama'}.`,
          tone: 'success',
        });
      }
    } catch (err) {
      addToast({
        title: 'Gagal mengirim sinyal laci kas',
        description:
          err instanceof ApiError ? err.message : 'Pastikan kabel RJ11 & printer terhubung.',
        tone: 'error',
      });
    } finally {
      setKickingDrawer(false);
    }
  };

  const handleOptimizeDb = async () => {
    setOptimizingDb(true);
    try {
      const diag = await api.backups.optimizeDb();
      setDbDiag(diag);
      const saved = Math.max(0, diag.size_before_bytes - diag.size_after_bytes);
      addToast({
        title: 'Perawatan data selesai',
        description: `Status: ${diag.integrity_status.toLowerCase() === 'ok' ? 'Sehat' : diag.integrity_status}${saved > 0 ? ` · Hemat ${formatBytes(saved)}` : ''}`,
        tone: diag.integrity_status.toLowerCase() === 'ok' ? 'success' : 'warning',
      });
      void loadBackups();
    } catch (err) {
      addToast({
        title: 'Gagal merapikan penyimpanan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setOptimizingDb(false);
    }
  };

  const handleClearDemo = async () => {
    if (clearDemoConfirmText.trim() !== 'HAPUS') {
      addToast({
        title: 'Konfirmasi belum sesuai',
        description: 'Ketik HAPUS (huruf besar) untuk melanjutkan.',
        tone: 'warning',
      });
      return;
    }
    setClearingDemo(true);
    try {
      await api.store.clearDemo();
      setClearDemoConfirmOpen(false);
      setClearDemoConfirmText('');
      const refreshed = await api.store.get().catch(() => null);
      if (refreshed) {
        setForm(refreshed);
        setStoreGlobal(refreshed);
      } else {
        setForm((prev) => ({ ...prev, has_demo_data: false }));
        const cur = useAppStore.getState().store;
        if (cur) setStoreGlobal({ ...cur, has_demo_data: false });
      }
      addToast({
        title: 'Data contoh berhasil dibersihkan',
        description: 'Backup pengaman otomatis tersimpan. Toko Anda siap diisi data asli.',
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      void queryClient.invalidateQueries();
      void loadBackups();
    } catch (err) {
      addToast({
        title: 'Gagal membersihkan data contoh',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setClearingDemo(false);
    }
  };

  const loadBankAccounts = useCallback(async () => {
    if (isCashier) return;
    setBankAccountsLoading(true);
    try {
      setBankAccounts(await api.bankAccounts.list(true));
    } catch (err) {
      addToast({
        title: 'Gagal memuat rekening toko',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setBankAccountsLoading(false);
    }
  }, [isCashier, addToast]);

  const loadPrinters = useCallback(async () => {
    setPrintersLoading(true);
    try {
      const res = await api.printer.list();
      setAvailablePrinters(res.printers ?? []);
    } catch {
      setAvailablePrinters([]);
    } finally {
      setPrintersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'payment') void loadBankAccounts();
    if (tab === 'printer') void loadPrinters();
    if (tab === 'users') void loadUsers();
    if (tab === 'audit') void loadAudit();
    if (tab === 'backup') void loadBackups();
  }, [tab, loadBankAccounts, loadPrinters, loadUsers, loadAudit, loadBackups]);

  const handleSaveStore = async (subsetLabel = 'Pengaturan toko') => {
    if (!form.name?.trim()) {
      addToast({ title: 'Nama toko wajib diisi', tone: 'warning' });
      return;
    }
    setSavingStore(true);
    try {
      const updated = await api.store.update({
        name: form.name.trim(),
        tagline: form.tagline,
        address: form.address,
        phone: form.phone,
        npwp: form.npwp,
        logo_path: form.logo_path,
        qris_image_path: form.qris_image_path ?? undefined,
        tax_enabled: form.tax_enabled,
        tax_percent: Math.min(100, Math.max(0, Number(form.tax_percent ?? 0) || 0)),
        receipt_header: form.receipt_header,
        receipt_footer: form.receipt_footer,
        receipt_paper_width: form.receipt_paper_width,
        receipt_show_logo: form.receipt_show_logo,
        receipt_show_cashier: form.receipt_show_cashier,
        receipt_show_barcode: form.receipt_show_barcode,
        receipt_show_qr: form.receipt_show_qr,
        receipt_qr_text: form.receipt_qr_text,
        qris_text: form.qris_text,
        printer_mode: form.printer_mode,
        printer_name: form.printer_name,
        open_cash_drawer: form.open_cash_drawer,
        auto_backup_enabled: form.auto_backup_enabled,
        auto_backup_keep: Math.min(90, Math.max(3, Number(form.auto_backup_keep ?? 14) || 14)),
        hpp_method: (form.hpp_method as HppMethod) || 'AVERAGE',
        invoice_prefix: form.invoice_prefix,
        purchase_prefix: form.purchase_prefix,
        return_prefix: form.return_prefix,
        opname_prefix: form.opname_prefix,
      });
      setForm(updated);
      setStoreGlobal(updated);
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: `${subsetLabel} disimpan`, tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan pengaturan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setSavingStore(false);
    }
  };

  const handleSaveQrisText = async () => {
    setSavingQrisText(true);
    try {
      const updated = await api.store.update({
        qris_text: (form.qris_text ?? '').trim(),
      });
      setForm(updated);
      setStoreGlobal(updated);
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: 'Teks QRIS cadangan disimpan', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan teks QRIS',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setSavingQrisText(false);
    }
  };

  const handleUploadLogo = async (file: File | null | undefined) => {
    if (!file) return;
    setUploadingLogo(true);
    try {
      const res = await api.store.uploadLogo(file);
      const updated = await api.store.get().catch(() => null);
      if (updated) {
        setForm(updated);
        setStoreGlobal(updated);
      } else {
        setForm((prev) => ({ ...prev, logo_path: res.relative_path }));
        const cur = useAppStore.getState().store;
        if (cur) setStoreGlobal({ ...cur, logo_path: res.relative_path });
      }
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: 'Logo toko tersimpan', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal mengunggah logo',
        description:
          err instanceof ApiError ? err.message : 'Gunakan gambar JPG/PNG/WebP maks 10 MB.',
        tone: 'error',
      });
    } finally {
      setUploadingLogo(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleDeleteLogo = async () => {
    setDeletingLogo(true);
    try {
      const updated = await api.store.deleteLogo();
      setForm(updated);
      setStoreGlobal(updated);
      setConfirmDeleteLogo(false);
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: 'Logo toko dihapus', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus logo toko',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setDeletingLogo(false);
    }
  };

  const handleUploadQris = async (file: File | null | undefined) => {
    if (!file) return;
    setUploadingQris(true);
    try {
      const res = await api.store.uploadQrisImage(file);
      const refreshed = await api.store.get().catch(() => null);
      if (refreshed) {
        setForm(refreshed);
        setStoreGlobal(refreshed);
      } else {
        setForm((prev) => ({ ...prev, qris_image_path: res.relative_path }));
        const cur = useAppStore.getState().store;
        if (cur) setStoreGlobal({ ...cur, qris_image_path: res.relative_path });
      }
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({
        title: 'Gambar QRIS toko tersimpan',
        description: 'Siap tampil di Kasir dan Layar Pembeli.',
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengunggah gambar QRIS',
        description:
          err instanceof ApiError ? err.message : 'Gunakan gambar JPG/PNG/WebP maks 10 MB.',
        tone: 'error',
      });
    } finally {
      setUploadingQris(false);
      if (qrisInputRef.current) qrisInputRef.current.value = '';
    }
  };

  const handleDeleteQris = async () => {
    setDeletingQris(true);
    try {
      const updated = await api.store.deleteQrisImage();
      setForm(updated);
      setStoreGlobal(updated);
      setConfirmDeleteQris(false);
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: 'Gambar QRIS toko dihapus', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus gambar QRIS',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setDeletingQris(false);
    }
  };

  const openCreateBankDialog = () => {
    setEditingBank(null);
    setBankForm({
      bank_name: '',
      account_number: '',
      account_holder: form.name ?? '',
      notes: '',
      is_default: bankAccounts.filter((a) => a.is_active).length === 0,
      is_active: true,
    });
    setBankDialogOpen(true);
  };

  const openEditBankDialog = (acc: StoreBankAccount) => {
    setEditingBank(acc);
    setBankForm({
      bank_name: acc.bank_name,
      account_number: acc.account_number,
      account_holder: acc.account_holder,
      notes: acc.notes ?? '',
      is_default: acc.is_default,
      is_active: acc.is_active,
    });
    setBankDialogOpen(true);
  };

  const handleSaveBankAccount = async () => {
    const bankName = bankForm.bank_name.trim();
    const accountNumber = bankForm.account_number.trim();
    const accountHolder = bankForm.account_holder.trim();
    if (!bankName || !accountNumber || !accountHolder) {
      addToast({
        title: 'Lengkapi data rekening',
        description: 'Nama bank/e-wallet, nomor rekening, dan atas nama wajib diisi.',
        tone: 'warning',
      });
      return;
    }
    setSavingBank(true);
    try {
      const payload = {
        bank_name: bankName,
        account_number: accountNumber,
        account_holder: accountHolder,
        notes: bankForm.notes.trim(),
        is_default: bankForm.is_active ? bankForm.is_default : false,
        is_active: bankForm.is_active,
        sort_order: editingBank?.sort_order ?? bankAccounts.length,
      };
      if (editingBank) {
        await api.bankAccounts.update(editingBank.id, payload);
        addToast({ title: 'Rekening toko diperbarui', tone: 'success' });
      } else {
        await api.bankAccounts.create(payload);
        addToast({ title: 'Rekening toko ditambahkan', tone: 'success' });
      }
      setBankDialogOpen(false);
      await loadBankAccounts();
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan rekening',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setSavingBank(false);
    }
  };

  const handleSetDefaultBank = async (acc: StoreBankAccount) => {
    setTogglingBankId(acc.id);
    try {
      await api.bankAccounts.update(acc.id, {
        bank_name: acc.bank_name,
        account_number: acc.account_number,
        account_holder: acc.account_holder,
        notes: acc.notes,
        is_default: true,
        is_active: true,
        sort_order: acc.sort_order,
      });
      await loadBankAccounts();
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: `${acc.bank_name} dijadikan rekening utama`, tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal mengubah rekening utama',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setTogglingBankId(null);
    }
  };

  const handleToggleActiveBank = async (acc: StoreBankAccount) => {
    setTogglingBankId(acc.id);
    try {
      const nextActive = !acc.is_active;
      await api.bankAccounts.update(acc.id, {
        bank_name: acc.bank_name,
        account_number: acc.account_number,
        account_holder: acc.account_holder,
        notes: acc.notes,
        is_default: nextActive ? acc.is_default : false,
        is_active: nextActive,
        sort_order: acc.sort_order,
      });
      await loadBankAccounts();
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({
        title: nextActive ? 'Rekening diaktifkan' : 'Rekening dinonaktifkan',
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengubah status rekening',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setTogglingBankId(null);
    }
  };

  const handleDeleteBankAccount = async () => {
    if (!deleteBankTarget) return;
    setDeletingBank(true);
    try {
      await api.bankAccounts.remove(deleteBankTarget.id);
      setDeleteBankTarget(null);
      await loadBankAccounts();
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['store-profile'] });
      addToast({ title: 'Rekening toko dihapus', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus rekening',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setDeletingBank(false);
    }
  };

  const handleCopyAccountNumber = async (acc: StoreBankAccount) => {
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
  };

  const handleTestPrint = async () => {
    const width = form.receipt_paper_width === '58mm' ? '58mm' : '80mm';
    const currentLogoUrl = resolveMediaUrl(form.logo_path);
    const sampleSubtotal = 142000;
    const sampleTax = form.tax_enabled
      ? Math.round((sampleSubtotal * Number(form.tax_percent ?? 0)) / 100)
      : 0;
    const sampleGrand = sampleSubtotal + sampleTax;
    const sampleCash = 200000;
    const sampleChange = Math.max(0, sampleCash - sampleGrand);

    let qrDataUrl = '';
    if (form.receipt_show_qr) {
      const qrPayload = (form.receipt_qr_text || form.name || 'SakuToko').trim();
      try {
        qrDataUrl = await QRCode.toDataURL(qrPayload, { width: 112, margin: 1 });
      } catch {
        qrDataUrl = '';
      }
    }

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Tes Struk</title>
      <style>
        body { font-family: ui-monospace, monospace; font-size: ${width === '58mm' ? '10px' : '11.5px'}; width: ${width === '58mm' ? '54mm' : '74mm'}; margin: 0 auto; color: #000; }
        .center { text-align: center; } .line { border-top: 1px dashed #333; margin: 6px 0; } .row { display: flex; justify-content: space-between; gap: 6px; }
        .muted { font-size: 9.5px; color: #444; }
        .barcode { height: 26px; width: 150px; margin: 4px auto 2px; background: repeating-linear-gradient(90deg,#000 0 2px,#fff 2px 4px,#000 4px 5px,#fff 5px 8px); }
      </style></head><body>
      <div class="center">
        ${form.receipt_show_logo && currentLogoUrl ? `<img src="${escapeHtml(currentLogoUrl)}" alt="Logo" style="display:block;margin:0 auto 4px;height:44px;width:44px;object-fit:contain;filter:grayscale(100%)" />` : ''}
        <strong>${escapeHtml(form.name || 'SakuToko')}</strong>
        ${form.tagline ? `<div class="muted">${escapeHtml(form.tagline)}</div>` : ''}
        ${form.address ? `<div>${escapeHtml(form.address)}</div>` : ''}
        ${form.phone ? `<div>Telp: ${escapeHtml(form.phone)}</div>` : ''}
      </div>
      ${form.receipt_header ? `<div class="center muted" style="margin-top:4px;font-style:italic">${escapeHtml(form.receipt_header)}</div>` : ''}
      <div class="line"></div>
      <div class="row"><span>No. Nota: INV-001</span><span>${width}</span></div>
      ${form.receipt_show_cashier ? `<div class="row"><span>Kasir</span><span>${escapeHtml(currentUser?.full_name || 'Admin')}</span></div>` : ''}
      <div class="line"></div>
      <div class="row"><span>Beras Premium 5kg x1</span><span>Rp 72.000</span></div>
      <div class="row"><span>Minyak Goreng 2L x2</span><span>Rp 70.000</span></div>
      <div class="line"></div>
      <div class="row"><span>Subtotal</span><span>${formatRupiah(sampleSubtotal)}</span></div>
      ${form.tax_enabled ? `<div class="row"><span>PPN (${Number(form.tax_percent ?? 0)}%)</span><span>${formatRupiah(sampleTax)}</span></div>` : ''}
      <div class="row"><strong>TOTAL</strong><strong>${formatRupiah(sampleGrand)}</strong></div>
      <div class="row"><span>Tunai</span><span>${formatRupiah(sampleCash)}</span></div>
      <div class="row"><span>Kembalian</span><span>${formatRupiah(sampleChange)}</span></div>
      <div class="line"></div>
      ${form.receipt_show_barcode ? `<div class="center"><div class="barcode"></div><div class="muted" style="letter-spacing:2px">INV20261231001</div></div>` : ''}
      ${form.receipt_show_qr ? `<div class="center" style="margin-top:6px">${qrDataUrl ? `<img src="${qrDataUrl}" alt="QR Footer" style="display:block;margin:0 auto;height:72px;width:72px" />` : ''}${form.receipt_qr_text ? `<div class="muted" style="margin-top:2px">${escapeHtml(form.receipt_qr_text)}</div>` : ''}</div>` : ''}
      <div class="center" style="margin-top:6px">${escapeHtml(form.receipt_footer || 'Terima kasih sudah berbelanja!')}</div>
      </body></html>`;
    printHtmlDocument(html, width);
    addToast({ title: `Mengirim tes cetak (${width})`, tone: 'info' });
  };

  // Users CRUD
  const openCreateUser = () => {
    setEditingUser(null);
    setUserForm({
      username: '',
      full_name: '',
      role: 'CASHIER',
      phone: '',
      password: '',
      pin: '',
      clear_pin: false,
      is_active: true,
    });
    setUserDialogOpen(true);
  };

  const openEditUser = (u: User) => {
    setEditingUser(u);
    setUserForm({
      username: u.username,
      full_name: u.full_name,
      role: u.role,
      phone: u.phone || '',
      password: '',
      pin: '',
      clear_pin: false,
      is_active: u.is_active,
    });
    setUserDialogOpen(true);
  };

  const handleSaveUser = async () => {
    if (!userForm.full_name.trim()) {
      addToast({ title: 'Nama lengkap wajib diisi', tone: 'warning' });
      return;
    }
    if (userForm.pin && !/^\d{4,6}$/.test(userForm.pin)) {
      addToast({ title: 'PIN harus 4 sampai 6 digit angka', tone: 'warning' });
      return;
    }
    setSavingUser(true);
    try {
      if (!editingUser) {
        if (!userForm.username.trim() || !userForm.password) {
          addToast({ title: 'Username dan password wajib diisi', tone: 'warning' });
          setSavingUser(false);
          return;
        }
        await api.users.create({
          username: userForm.username.trim(),
          full_name: userForm.full_name.trim(),
          role: userForm.role,
          phone: userForm.phone.trim() || undefined,
          password: userForm.password,
          pin: userForm.pin || undefined,
        });
        addToast({ title: 'Pengguna baru ditambahkan', tone: 'success' });
      } else {
        await api.users.update(editingUser.id, {
          full_name: userForm.full_name.trim(),
          role: userForm.role,
          phone: userForm.phone.trim(),
          password: userForm.password || undefined,
          pin: userForm.pin || undefined,
          clear_pin: userForm.clear_pin || undefined,
          is_active: userForm.is_active,
        });
        addToast({ title: 'Data pengguna diperbarui', tone: 'success' });
      }
      setUserDialogOpen(false);
      void loadUsers();
    } catch (err) {
      addToast({
        title: 'Gagal menyimpan pengguna',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setSavingUser(false);
    }
  };

  // Backup handlers
  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      const info = await api.backups.create(backupNote.trim() || 'Backup manual dari Pengaturan');
      setBackupNote('');
      addToast({
        title: 'Backup berhasil dibuat',
        description: `${info.file_name} (${formatBytes(info.size_bytes)})`,
        tone: 'success',
      });
      void loadBackups();
    } catch (err) {
      addToast({
        title: 'Gagal membuat backup',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBackup = async (info: BackupInfo) => {
    try {
      const blob = await api.backups.download(info.file_name);
      downloadBlob(blob, info.file_name);
      addToast({
        title: 'File backup diunduh',
        description: 'Simpan salinan ke flashdisk atau Google Drive Anda.',
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mengunduh backup',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    }
  };

  const handleVerifyBackup = async (fileName: string) => {
    setVerifyingFile(fileName);
    try {
      const manifest = await api.backups.verify(fileName);
      setVerifyResult({ fileName, manifest });
      addToast({
        title: 'Backup valid',
        description: 'Semua file backup lengkap dan utuh.',
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Verifikasi backup gagal',
        description: err instanceof ApiError ? err.message : 'File backup mungkin rusak.',
        tone: 'error',
      });
    } finally {
      setVerifyingFile(null);
    }
  };

  const handleRestore = async () => {
    if (!restoreTarget && !uploadRestoreFile) return;
    setRestoring(true);
    try {
      if (uploadRestoreFile) {
        await api.backups.uploadRestore(uploadRestoreFile);
      } else if (restoreTarget) {
        await api.backups.restore(restoreTarget.file_name);
      }
      addToast({
        title: 'Pemulihan berhasil',
        description:
          'Cadangan pengaman sudah disimpan otomatis. Data toko sekarang mengikuti file backup yang dipilih.',
        tone: 'success',
      });
      setRestoreTarget(null);
      setUploadRestoreFile(null);
      void queryClient.invalidateQueries();
      void loadBackups();
      void loadStore();
    } catch (err) {
      addToast({
        title: 'Gagal memulihkan backup',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleCleanupMedia = async () => {
    setCleaningMedia(true);
    try {
      const res = await api.products.cleanupMedia();
      addToast({
        title: 'Pembersihan foto selesai',
        description: `${res.deleted} foto tidak terpakai berhasil dihapus.`,
        tone: 'success',
      });
      void loadBackups();
    } catch (err) {
      addToast({
        title: 'Gagal membersihkan foto',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setCleaningMedia(false);
    }
  };

  const logoUrl = resolveMediaUrl(form.logo_path);
  const qrisImageUrl = resolveMediaUrl(form.qris_image_path);
  const hasDemoData = Boolean(form.has_demo_data ?? storeGlobal?.has_demo_data);
  const paperWidth = form.receipt_paper_width === '58mm' ? '58mm' : '80mm';
  const taxSample = form.tax_enabled
    ? Math.round((142000 * Number(form.tax_percent ?? 0)) / 100)
    : 0;
  const auditDetailRows = parseAuditDetailRows(selectedAudit?.details_json ?? null);

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      {/* Compact Tabs Bar (no duplicate h1) */}
      <Tabs<SettingsTab>
        ariaLabel="Menu pengaturan"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            id: 'profile',
            label: 'Profil Toko',
            icon: <Store className="h-4 w-4" aria-hidden="true" />,
          },
          {
            id: 'payment',
            label: 'Rekening & QRIS',
            icon: <Landmark className="h-4 w-4" aria-hidden="true" />,
            disabled: isCashier,
          },
          {
            id: 'printer',
            label: 'Struk & Printer',
            icon: <Printer className="h-4 w-4" aria-hidden="true" />,
          },
          {
            id: 'users',
            label: 'Pengguna & Hak Akses',
            icon: <Users className="h-4 w-4" aria-hidden="true" />,
            disabled: !isOwner,
          },
          {
            id: 'audit',
            label: 'Riwayat Aktivitas',
            icon: <History className="h-4 w-4" aria-hidden="true" />,
            disabled: isCashier,
          },
          {
            id: 'backup',
            label: 'Backup & Pulihkan',
            icon: <Database className="h-4 w-4" aria-hidden="true" />,
            disabled: !isOwner,
          },
        ]}
      />

      {/* ===== TAB 1: PROFIL TOKO (Tampilan & Tema + Profil + PPN + Poin Pelanggan) ===== */}
      {tab === 'profile' &&
        (profileLoading ? (
          <Skeleton className="h-64 rounded-2xl" />
        ) : (
          <div className="space-y-5">
            <Card>
              <CardHeader
                title="Tampilan &amp; Tema"
                subtitle="Pilih warna tema dan mode terang, gelap, atau ikuti sistem"
                action={<ThemeToggle variant="segmented" />}
              />
              <ColorThemePicker variant="cards" />
            </Card>

            <Card>
              <CardHeader title="Profil Toko &amp; Pajak (PPN)" subtitle="Ditampilkan pada struk dan faktur" />
              {!isOwner && (
                <div className="mb-4 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-3.5 py-2.5 text-xs font-medium text-[var(--ink-muted)]">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--ink-subtle)]" aria-hidden="true" />
                  <span>Hanya Pemilik yang dapat mengubah pengaturan ini.</span>
                </div>
              )}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                {/* Logo Upload */}
                <div className="space-y-3">
                  <p className="text-sm font-medium text-[var(--ink)]">Logo Toko</p>
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/50 p-6 text-center gap-3">
                    {form.logo_path ? (
                      <StoreLogo
                        logoPath={form.logo_path}
                        storeName={form.name}
                        size={112}
                        className="p-2"
                      />
                    ) : (
                      <div className="flex h-24 w-24 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                        <Store className="h-10 w-10" aria-hidden="true" />
                      </div>
                    )}
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      onChange={(e) => void handleUploadLogo(e.target.files?.[0])}
                    />
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        loading={uploadingLogo}
                        disabled={!isOwner}
                        leftIcon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => logoInputRef.current?.click()}
                      >
                        Unggah Logo
                      </Button>
                      {Boolean(form.logo_path) && isOwner && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={uploadingLogo || deletingLogo}
                          className="text-[var(--danger)] border-[var(--danger)]/30 hover:bg-[var(--danger-soft)]"
                          leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => setConfirmDeleteLogo(true)}
                        >
                          Hapus Logo
                        </Button>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--ink-subtle)]">
                      Format JPG, PNG, atau WebP (maks. 10 MB).
                    </p>
                  </div>
                </div>

                {/* Form Fields */}
                <div className="lg:col-span-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    label="Nama Toko"
                    required
                    disabled={!isOwner}
                    value={form.name ?? ''}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                  <Input
                    label="Tagline / Slogan"
                    disabled={!isOwner}
                    value={form.tagline ?? ''}
                    onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                    placeholder="Contoh: Lengkap, Murah & Terpercaya"
                  />
                  <Input
                    label="No. Telepon / WhatsApp"
                    disabled={!isOwner}
                    value={form.phone ?? ''}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                  <Input
                    label="NPWP (Opsional)"
                    disabled={!isOwner}
                    value={form.npwp ?? ''}
                    onChange={(e) => setForm({ ...form, npwp: e.target.value })}
                  />
                  <div className="sm:col-span-2">
                    <Textarea
                      label="Alamat Toko"
                      disabled={!isOwner}
                      rows={2}
                      value={form.address ?? ''}
                      onChange={(e) => setForm({ ...form, address: e.target.value })}
                    />
                  </div>
                  <Select
                    label="Metode Hitung Harga Modal"
                    disabled={!isOwner}
                    value={form.hpp_method ?? 'AVERAGE'}
                    onChange={(e) => setForm({ ...form, hpp_method: e.target.value as HppMethod })}
                    options={[
                      { value: 'AVERAGE', label: 'Rata-rata Bergerak (Disarankan)' },
                      { value: 'LAST', label: 'Harga Beli Terakhir' },
                    ]}
                  />
                  <div className="grid grid-cols-2 gap-2.5">
                    <Input
                      label="Awalan No. Nota"
                      disabled={!isOwner}
                      value={form.invoice_prefix ?? 'INV'}
                      onChange={(e) => setForm({ ...form, invoice_prefix: e.target.value })}
                    />
                    <Input
                      label="Awalan Kulakan"
                      disabled={!isOwner}
                      value={form.purchase_prefix ?? 'PO'}
                      onChange={(e) => setForm({ ...form, purchase_prefix: e.target.value })}
                    />
                  </div>

                  {/* PPN / Pajak cleanly placed in Profil Toko */}
                  <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end rounded-xl bg-[var(--surface-muted)]/55 p-3.5">
                    <label className="flex min-h-10 items-center gap-2.5 text-sm font-semibold text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!isOwner}
                        checked={Boolean(form.tax_enabled)}
                        onChange={(e) => setForm({ ...form, tax_enabled: e.target.checked })}
                        className="h-4 w-4"
                      />
                      Aktifkan PPN / Pajak di Kasir
                    </label>
                    <Input
                      label="Tarif PPN (%)"
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      disabled={!isOwner || !form.tax_enabled}
                      value={form.tax_percent ?? 11}
                      onChange={(e) => setForm({ ...form, tax_percent: Number(e.target.value) })}
                    />
                  </div>
                </div>
              </div>
              {isOwner && (
                <div className="mt-6 flex justify-end border-t border-[var(--border)] pt-4">
                  <Button
                    variant="primary"
                    size="lg"
                    loading={savingStore}
                    leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleSaveStore('Profil toko')}
                  >
                    Simpan Profil Toko
                  </Button>
                </div>
              )}
            </Card>

            <Card>
              <CardHeader
                title="Poin Pelanggan"
                subtitle="Berikan poin belanja otomatis bagi pelanggan terdaftar untuk ditukar potongan di kasir"
                action={
                  <Badge tone={loyalty.enabled ? 'success' : 'neutral'} dot>
                    {loyalty.enabled ? 'Aktif' : 'Nonaktif'}
                  </Badge>
                }
              />
              <div className="space-y-4">
                <label className="flex items-center gap-3 rounded-xl bg-[var(--surface-muted)]/60 p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isCashier}
                    checked={loyalty.enabled}
                    onChange={(e) =>
                      setLoyalty((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="h-4 w-4"
                  />
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink)] flex items-center gap-1.5">
                      <Gift className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                      Aktifkan Poin Pelanggan
                    </p>
                    <p className="text-xs text-[var(--ink-muted)]">
                      Pelanggan yang dipilih saat pembayaran akan otomatis mengumpulkan poin.
                    </p>
                  </div>
                </label>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <RupiahInput
                    label="Belanja per 1 Poin"
                    leftAddon="Rp"
                    disabled={isCashier || !loyalty.enabled}
                    value={loyalty.earn_per_rp}
                    onValueChange={(val) =>
                      setLoyalty((prev) => ({ ...prev, earn_per_rp: val }))
                    }
                    hint="Misal 10.000 = belanja Rp 50.000 dapat 5 poin"
                  />
                  <RupiahInput
                    label="Nilai Tukar 1 Poin"
                    leftAddon="Rp"
                    disabled={isCashier || !loyalty.enabled}
                    value={loyalty.point_value_rp}
                    onValueChange={(val) =>
                      setLoyalty((prev) => ({ ...prev, point_value_rp: val }))
                    }
                    hint="Misal 100 = 10 poin memotong tagihan Rp 1.000"
                  />
                </div>

                {loyalty.enabled && loyalty.earn_per_rp > 0 && loyalty.point_value_rp > 0 && (
                  <div className="rounded-xl bg-[var(--brand-soft)] px-4 py-2.5 text-xs text-[var(--ink)] flex items-center gap-2">
                    <Gift className="h-4 w-4 text-[var(--brand)] shrink-0" aria-hidden="true" />
                    <span>
                      Simulasi: Belanja <strong>{formatRupiah(100000)}</strong> mendapat{' '}
                      <strong>{Math.floor(100000 / loyalty.earn_per_rp)} poin</strong> senilai{' '}
                      <strong>
                        {formatRupiah(
                          Math.floor(100000 / loyalty.earn_per_rp) * loyalty.point_value_rp,
                        )}
                      </strong>
                      .
                    </span>
                  </div>
                )}

                {!isCashier && (
                  <div className="flex justify-end pt-1">
                    <Button
                      variant="primary"
                      loading={savingLoyalty}
                      leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                      onClick={() => void handleSaveLoyalty()}
                    >
                      Simpan Poin Pelanggan
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          </div>
        ))}

      {/* ===== TAB 2: REKENING & QRIS ===== */}
      {tab === 'payment' &&
        !isCashier &&
        (profileLoading ? (
          <Skeleton className="h-64 rounded-2xl" />
        ) : (
          <div className="space-y-5">
            <Card>
              <CardHeader
                title="Gambar QRIS Toko"
                subtitle="Langsung tampil saat kasir memilih QRIS dan di Layar Pembeli"
                action={
                  <Badge tone={qrisImageUrl ? 'success' : 'neutral'} dot>
                    {qrisImageUrl ? 'Gambar Terpasang' : 'Belum Diunggah'}
                  </Badge>
                }
              />

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
                <div className="lg:col-span-5 flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/50 p-5 text-center gap-3">
                  {qrisImageUrl ? (
                    <button
                      type="button"
                      onClick={() => setQrisZoomOpen(true)}
                      className="group relative rounded-2xl bg-white p-3.5 border border-[var(--border)] shadow-xs cursor-zoom-in transition-transform hover:scale-[1.01]"
                      title="Klik untuk memperbesar gambar QRIS"
                    >
                      <img
                        src={qrisImageUrl}
                        alt="Gambar QRIS Toko"
                        className="max-h-56 w-auto rounded-lg object-contain"
                      />
                      <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                        <Maximize2 className="h-3 w-3" aria-hidden="true" />
                        Klik gambar untuk memperbesar
                      </span>
                    </button>
                  ) : (
                    <div className="flex flex-col items-center gap-2 py-6 px-3">
                      <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                        <QrCode className="h-10 w-10" aria-hidden="true" />
                      </div>
                      <p className="text-sm font-semibold text-[var(--ink)]">
                        Belum ada gambar QRIS toko
                      </p>
                      <p className="text-xs text-[var(--ink-muted)] max-w-xs">
                        Unggah gambar QRIS resmi toko agar pelanggan bisa langsung memindai saat
                        bayar.
                      </p>
                    </div>
                  )}

                  <input
                    ref={qrisInputRef}
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => void handleUploadQris(e.target.files?.[0])}
                  />

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={uploadingQris}
                      leftIcon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => qrisInputRef.current?.click()}
                    >
                      {qrisImageUrl ? 'Ganti Gambar QRIS' : 'Unggah Gambar QRIS'}
                    </Button>
                    {qrisImageUrl && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => setQrisZoomOpen(true)}
                        >
                          Perbesar
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-[var(--danger)] border-[var(--danger)]/30 hover:bg-[var(--danger-soft)]"
                          leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => setConfirmDeleteQris(true)}
                        >
                          Hapus
                        </Button>
                      </>
                    )}
                  </div>

                  <p className="text-[11px] text-[var(--ink-subtle)]">
                    Format JPG, PNG, atau WebP (maks. 10 MB).
                  </p>
                </div>

                <div className="lg:col-span-7 space-y-4">
                  <div className="rounded-xl bg-[var(--surface-muted)]/55 p-4 space-y-3">
                    <Input
                      label="Kode / Teks QRIS Cadangan (Opsional)"
                      placeholder="Contoh: 00020101021126... atau tautan pembayaran toko"
                      value={form.qris_text ?? ''}
                      onChange={(e) => setForm({ ...form, qris_text: e.target.value })}
                      hint="Dipakai jika gambar QRIS belum diunggah."
                    />
                    <div className="flex justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        loading={savingQrisText}
                        leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => void handleSaveQrisText()}
                      >
                        Simpan Teks QRIS
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </Card>

            <Card>
              <CardHeader
                title="Rekening Bank &amp; E-Wallet Toko"
                subtitle="Kasir cukup memilih rekening tujuan saat transaksi Transfer"
                action={
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                    onClick={openCreateBankDialog}
                  >
                    Tambah Rekening
                  </Button>
                }
              />

              {bankAccountsLoading ? (
                <Skeleton className="h-40" />
              ) : bankAccounts.length === 0 ? (
                <EmptyState
                  icon={<Landmark className="h-8 w-8" aria-hidden="true" />}
                  title="Belum ada rekening toko"
                  description="Tambahkan rekening bank atau e-wallet milik toko (BCA, BRI, Mandiri, Dana, dll.)."
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                      onClick={openCreateBankDialog}
                    >
                      Tambah Rekening Pertama
                    </Button>
                  }
                />
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {bankAccounts.map((acc) => {
                    const isBusy = togglingBankId === acc.id;
                    return (
                      <div
                        key={acc.id}
                        className={`rounded-xl p-4 transition-colors ${
                          acc.is_active
                            ? acc.is_default
                              ? 'bg-[var(--brand-soft)]/50'
                              : 'bg-[var(--surface-muted)]/55'
                            : 'bg-[var(--surface-muted)]/35 opacity-70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-base font-extrabold text-[var(--ink)]">
                              {acc.bank_name}
                            </span>
                            {acc.is_default && (
                              <Badge tone="brand" dot>
                                Utama
                              </Badge>
                            )}
                            <Badge tone={acc.is_active ? 'success' : 'neutral'}>
                              {acc.is_active ? 'Aktif' : 'Nonaktif'}
                            </Badge>
                          </div>
                          <div className="mt-2 flex items-center gap-2">
                            <span className="font-mono text-base font-extrabold tracking-wider text-[var(--ink)] select-all">
                              {acc.account_number}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyAccountNumber(acc)}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[var(--surface)] px-2.5 text-[11px] font-semibold text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                              title="Salin nomor rekening"
                            >
                              {copiedBankId === acc.id ? (
                                <>
                                  <Check
                                    className="h-3 w-3 text-[var(--success)]"
                                    aria-hidden="true"
                                  />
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
                          <p className="mt-1 text-xs font-medium text-[var(--ink-muted)]">
                            a.n. <strong className="text-[var(--ink)]">{acc.account_holder}</strong>
                          </p>
                          {acc.notes && (
                            <p className="mt-1 text-xs text-[var(--ink-subtle)]">{acc.notes}</p>
                          )}
                        </div>

                        <div className="mt-3 pt-3 border-t border-[var(--border)] flex flex-wrap items-center gap-1.5">
                          {!acc.is_default && acc.is_active && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                              leftIcon={<Star className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => void handleSetDefaultBank(acc)}
                            >
                              Jadikan Utama
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            leftIcon={<Power className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => void handleToggleActiveBank(acc)}
                          >
                            {acc.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            leftIcon={<Edit3 className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => openEditBankDialog(acc)}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            className="text-[var(--danger)] hover:bg-[var(--danger-soft)] ml-auto"
                            leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => setDeleteBankTarget(acc)}
                          >
                            Hapus
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>
        ))}

      {/* ===== TAB 3: STRUK & PRINTER (purely receipt layout & Windows printer auto-list) ===== */}
      {tab === 'printer' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <Card className="xl:col-span-3 space-y-5">
            <CardHeader
              title="Layout Struk &amp; Printer"
              subtitle="Perubahan langsung terlihat pada pratinjau struk di samping"
            />
            {!isOwner && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/70 px-3.5 py-2.5 text-xs font-medium text-[var(--ink-muted)]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--ink-subtle)]" aria-hidden="true" />
                <span>Hanya Pemilik yang dapat mengubah pengaturan ini.</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select
                label="Ukuran Kertas Struk"
                disabled={!isOwner}
                value={paperWidth}
                onChange={(e) => setForm({ ...form, receipt_paper_width: e.target.value })}
                options={[
                  { value: '58mm', label: 'Thermal 58mm (32 kar)' },
                  { value: '80mm', label: 'Thermal 80mm (48 kar)' },
                ]}
              />
              <Select
                label="Mode Cetak"
                disabled={!isOwner}
                value={form.printer_mode ?? 'browser'}
                onChange={(e) => setForm({ ...form, printer_mode: e.target.value })}
                options={[
                  { value: 'browser', label: 'Cetak Lewat Browser / PDF' },
                  { value: 'escpos', label: 'Cetak Langsung USB (ESC/POS)' },
                ]}
              />
              <div className="space-y-2">
                {availablePrinters.length > 0 ? (
                  <>
                    <div className="flex items-end gap-1.5">
                      <Select
                        label="Printer Windows"
                        disabled={!isOwner}
                        value={
                          manualPrinterMode ||
                          (Boolean(form.printer_name) &&
                            !availablePrinters.includes(form.printer_name ?? ''))
                            ? '__manual__'
                            : (form.printer_name ?? '')
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === '__manual__') {
                            setManualPrinterMode(true);
                          } else {
                            setManualPrinterMode(false);
                            setForm({ ...form, printer_name: v });
                          }
                        }}
                        wrapperClassName="flex-1"
                      >
                        <option value="">Printer Bawaan Windows (Otomatis)</option>
                        {availablePrinters.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                        <option value="__manual__">Ketik nama printer manual...</option>
                      </Select>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={!isOwner}
                        loading={printersLoading}
                        title="Deteksi ulang printer Windows"
                        aria-label="Deteksi ulang printer Windows"
                        onClick={() => void loadPrinters()}
                      >
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                    {(manualPrinterMode ||
                      (Boolean(form.printer_name) &&
                        !availablePrinters.includes(form.printer_name ?? ''))) && (
                      <Input
                        disabled={!isOwner}
                        placeholder="Ketik nama printer (mis: POS-80 / TM-T82)"
                        value={form.printer_name ?? ''}
                        onChange={(e) => setForm({ ...form, printer_name: e.target.value })}
                      />
                    )}
                  </>
                ) : (
                  <div className="flex items-end gap-1.5">
                    <Input
                      label="Nama Printer (Opsional)"
                      disabled={!isOwner}
                      placeholder="Contoh: POS-80 / TM-T82"
                      value={form.printer_name ?? ''}
                      onChange={(e) => setForm({ ...form, printer_name: e.target.value })}
                      wrapperClassName="flex-1"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      disabled={!isOwner}
                      loading={printersLoading}
                      title="Deteksi printer Windows"
                      aria-label="Deteksi printer Windows"
                      onClick={() => void loadPrinters()}
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
              <Input
                label="Teks QR Footer (Opsional)"
                disabled={!isOwner}
                placeholder="Contoh: WA 0812xxxx"
                value={form.receipt_qr_text ?? ''}
                onChange={(e) => setForm({ ...form, receipt_qr_text: e.target.value })}
              />
              <div className="sm:col-span-2">
                <Textarea
                  label="Header Struk (Di bawah alamat)"
                  disabled={!isOwner}
                  rows={2}
                  value={form.receipt_header ?? ''}
                  onChange={(e) => setForm({ ...form, receipt_header: e.target.value })}
                  placeholder="Contoh: Promo Jumat Berkah Diskon 5%!"
                />
              </div>
              <div className="sm:col-span-2">
                <Textarea
                  label="Footer Struk"
                  disabled={!isOwner}
                  rows={2}
                  value={form.receipt_footer ?? ''}
                  onChange={(e) => setForm({ ...form, receipt_footer: e.target.value })}
                  placeholder="Contoh: Terima kasih! Barang yang sudah dibeli tidak dapat ditukar."
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl bg-[var(--surface-muted)]/55 p-4">
              <label className="flex min-h-10 items-center gap-2.5 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={Boolean(form.receipt_show_logo)}
                  onChange={(e) => setForm({ ...form, receipt_show_logo: e.target.checked })}
                  className="h-4 w-4"
                />
                Tampilkan Logo Toko
              </label>
              <label className="flex min-h-10 items-center gap-2.5 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={Boolean(form.receipt_show_cashier)}
                  onChange={(e) => setForm({ ...form, receipt_show_cashier: e.target.checked })}
                  className="h-4 w-4"
                />
                Tampilkan Nama Kasir
              </label>
              <label className="flex min-h-10 items-center gap-2.5 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={Boolean(form.receipt_show_barcode)}
                  onChange={(e) => setForm({ ...form, receipt_show_barcode: e.target.checked })}
                  className="h-4 w-4"
                />
                Tampilkan Barcode Nota
              </label>
              <label className="flex min-h-10 items-center gap-2.5 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={Boolean(form.receipt_show_qr)}
                  onChange={(e) => setForm({ ...form, receipt_show_qr: e.target.checked })}
                  className="h-4 w-4"
                />
                Tampilkan QR Footer
              </label>
              <label className="flex min-h-10 items-center gap-2.5 text-sm cursor-pointer sm:col-span-2">
                <input
                  type="checkbox"
                  disabled={!isOwner}
                  checked={Boolean(form.open_cash_drawer)}
                  onChange={(e) => setForm({ ...form, open_cash_drawer: e.target.checked })}
                  className="h-4 w-4"
                />
                Otomatis buka laci kasir saat bayar tunai (kabel RJ11)
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleTestPrint()}
                >
                  Tes Cetak Browser
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  loading={testingEscpos}
                  leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleEscposTestPage()}
                >
                  Tes Thermal USB
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  loading={kickingDrawer}
                  leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleDrawerKick()}
                >
                  Tes Laci Kas
                </Button>
              </div>
              {isOwner && (
                <Button
                  variant="primary"
                  loading={savingStore}
                  leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleSaveStore('Pengaturan struk')}
                >
                  Simpan Pengaturan Struk
                </Button>
              )}
            </div>
          </Card>

          {/* Live Thermal Preview */}
          <Card className="xl:col-span-2 flex flex-col items-center bg-[var(--surface-muted)]/60">
            <div className="w-full flex items-center justify-between mb-3">
              <p className="text-sm font-bold text-[var(--ink)]">Pratinjau Struk</p>
              <Badge tone="brand">{paperWidth}</Badge>
            </div>
            <div
              className={`bg-white text-slate-900 font-mono shadow-md border border-slate-200 rounded-md p-4 transition-all ${
                paperWidth === '58mm' ? 'w-[240px] text-[10.5px]' : 'w-[320px] text-[11.5px]'
              }`}
            >
              <div className="text-center space-y-0.5">
                {form.receipt_show_logo && logoUrl && (
                  <img
                    src={logoUrl}
                    alt="Pratinjau logo"
                    className="mx-auto mb-1 h-11 w-11 object-contain grayscale"
                  />
                )}
                <p className="font-bold text-sm">{form.name || 'Nama Toko Anda'}</p>
                {form.tagline && <p className="text-[10px] text-slate-500">{form.tagline}</p>}
                {form.address && <p className="text-[10px]">{form.address}</p>}
                {form.phone && <p className="text-[10px]">Telp: {form.phone}</p>}
                {form.receipt_header && (
                  <p className="pt-1 text-[10px] italic text-slate-600">{form.receipt_header}</p>
                )}
              </div>
              <div className="my-2 border-t border-dashed border-slate-400" />
              <div className="flex justify-between text-[10px]">
                <span>No. Nota: INV-001</span>
                <span>15:00</span>
              </div>
              {form.receipt_show_cashier && (
                <div className="flex justify-between text-[10px]">
                  <span>Kasir</span>
                  <span>{currentUser?.full_name || 'Admin'}</span>
                </div>
              )}
              <div className="my-2 border-t border-dashed border-slate-400" />
              <div className="space-y-1">
                <div>
                  <p>Beras Premium 5kg</p>
                  <div className="flex justify-between">
                    <span>1 x 72.000</span>
                    <span>72.000</span>
                  </div>
                </div>
                <div>
                  <p>Minyak Goreng 2L</p>
                  <div className="flex justify-between">
                    <span>2 x 35.000</span>
                    <span>70.000</span>
                  </div>
                </div>
              </div>
              <div className="my-2 border-t border-dashed border-slate-400" />
              <div className="space-y-0.5 tabular-nums">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span>Rp 142.000</span>
                </div>
                {form.tax_enabled && (
                  <div className="flex justify-between">
                    <span>PPN ({form.tax_percent ?? 0}%)</span>
                    <span>{formatRupiah(taxSample)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-xs pt-0.5">
                  <span>TOTAL</span>
                  <span>{formatRupiah(142000 + taxSample)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Tunai</span>
                  <span>Rp 200.000</span>
                </div>
                <div className="flex justify-between">
                  <span>Kembalian</span>
                  <span>{formatRupiah(200000 - (142000 + taxSample))}</span>
                </div>
              </div>
              <div className="my-2 border-t border-dashed border-slate-400" />
              {form.receipt_show_barcode && (
                <div className="my-2 flex flex-col items-center">
                  <div className="h-7 w-40 bg-[repeating-linear-gradient(90deg,#111_0_2px,#fff_2px_4px,#111_4px_5px,#fff_5px_8px)]" />
                  <span className="text-[9px] tracking-widest mt-0.5">INV20261231001</span>
                </div>
              )}
              {form.receipt_show_qr && (
                <div className="my-2 flex flex-col items-center">
                  <div className="h-14 w-14 border-2 border-slate-900 grid grid-cols-3 gap-0.5 p-1">
                    <span className="bg-slate-900" />
                    <span />
                    <span className="bg-slate-900" />
                    <span />
                    <span className="bg-slate-900" />
                    <span />
                    <span className="bg-slate-900" />
                    <span className="bg-slate-900" />
                    <span />
                  </div>
                  {form.receipt_qr_text && (
                    <span className="mt-1 text-[9px] text-slate-600 text-center">
                      {form.receipt_qr_text}
                    </span>
                  )}
                </div>
              )}
              <p className="mt-2 text-center text-[10px] leading-snug">
                {form.receipt_footer || 'Terima kasih sudah berbelanja!'}
              </p>
            </div>
          </Card>
        </div>
      )}

      {/* ===== TAB 4: PENGGUNA & HAK AKSES ===== */}
      {tab === 'users' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Daftar Pengguna &amp; PIN Kasir"
              subtitle="Kelola akun Pemilik, Manajer, dan Kasir dengan password dan PIN 4-6 digit"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                  onClick={openCreateUser}
                >
                  Tambah Pengguna
                </Button>
              }
            />
            {usersLoading ? (
              <Skeleton className="h-40" />
            ) : (
              <TableContainer caption="Daftar pengguna SakuToko" className="border-0 rounded-none">
                <thead>
                  <tr>
                    <th>Nama Lengkap</th>
                    <th>Username</th>
                    <th>Peran</th>
                    <th>Telepon</th>
                    <th>PIN</th>
                    <th>Status</th>
                    <th className="text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <th className="font-semibold text-[var(--ink)]">{u.full_name}</th>
                      <td className="font-mono text-xs">{u.username}</td>
                      <td>
                        <Badge
                          tone={
                            u.role === 'OWNER'
                              ? 'brand'
                              : u.role === 'MANAGER'
                                ? 'info'
                                : 'neutral'
                          }
                        >
                          {roleLabel(u.role)}
                        </Badge>
                      </td>
                      <td className="text-xs text-[var(--ink-muted)]">{u.phone || '-'}</td>
                      <td>
                        <Badge tone={u.has_pin ? 'success' : 'warning'}>
                          {u.has_pin ? 'Aktif' : 'Belum diatur'}
                        </Badge>
                      </td>
                      <td>
                        <Badge tone={u.is_active ? 'success' : 'danger'}>
                          {u.is_active ? 'Aktif' : 'Nonaktif'}
                        </Badge>
                      </td>
                      <td className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          leftIcon={<Edit3 className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => openEditUser(u)}
                        >
                          Edit / Reset
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </Card>

          <Card>
            <CardHeader title="Hak Akses per Peran" />
            <TableContainer
              caption="Matriks hak akses berdasarkan peran"
              className="border-0 rounded-none"
            >
              <thead>
                <tr>
                  <th>Fitur / Aksi</th>
                  <th className="text-center">Pemilik</th>
                  <th className="text-center">Manajer</th>
                  <th className="text-center">Kasir</th>
                </tr>
              </thead>
              <tbody>
                {RBAC_MATRIX.map((row) => (
                  <tr key={row.feature}>
                    <td className="font-medium text-[var(--ink)]">{row.feature}</td>
                    <td className="text-center">
                      {row.owner ? <Badge tone="success">Ya</Badge> : <Badge tone="neutral">-</Badge>}
                    </td>
                    <td className="text-center">
                      {row.manager ? (
                        <Badge tone="success">Ya</Badge>
                      ) : (
                        <Badge tone="neutral">-</Badge>
                      )}
                    </td>
                    <td className="text-center">
                      {row.cashier ? (
                        <Badge tone="success">Ya</Badge>
                      ) : (
                        <Badge tone="neutral">-</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
          </Card>
        </div>
      )}

      {/* ===== TAB 5: RIWAYAT AKTIVITAS (auditActionLabel + human-readable detail rows) ===== */}
      {tab === 'audit' && (
        <Card className="space-y-4">
          <CardHeader
            title="Riwayat Aktivitas Toko"
            subtitle="Rekaman otomatis pembatalan nota, retur, ubah stok, ubah harga, masuk akun, dan backup"
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              placeholder="Cari ringkasan / pengguna / no. nota..."
              value={auditSearch}
              onChange={(e) => {
                setAuditSearch(e.target.value);
                setAuditPage(1);
              }}
            />
            <Select
              value={auditAction}
              onChange={(e) => {
                setAuditAction(e.target.value);
                setAuditPage(1);
              }}
              options={[
                { value: '', label: 'Semua Jenis Aktivitas' },
                { value: 'LOGIN', label: 'Masuk Akun' },
                { value: 'SALE_CREATE', label: 'Transaksi' },
                { value: 'SALE_VOID', label: 'Batalkan Transaksi' },
                { value: 'SALE_RETURN', label: 'Retur Barang' },
                { value: 'STOCK_ADJUST', label: 'Sesuaikan Stok' },
                { value: 'OPNAME_FINALIZE', label: 'Selesai Cek Stok Fisik' },
                { value: 'PRODUCT_UPDATE', label: 'Ubah Barang' },
                { value: 'CASH_ENTRY_CREATE', label: 'Catat Kas / Pengeluaran' },
                { value: 'EXCEL_IMPORT', label: 'Import Excel' },
                { value: 'BACKUP_CREATE', label: 'Buat Backup' },
                { value: 'BACKUP_RESTORE', label: 'Pulihkan Backup' },
                { value: 'CLEAR_DEMO_DATA', label: 'Bersihkan Data Contoh' },
                { value: 'USER_CREATE', label: 'Tambah Staf' },
              ]}
            />
            <div className="flex items-end">
              <Button
                variant="secondary"
                leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                onClick={() => void loadAudit()}
              >
                Segarkan
              </Button>
            </div>
          </div>

          {auditLoading ? (
            <Skeleton className="h-48" />
          ) : auditLogs.length === 0 ? (
            <EmptyState icon={<History className="h-6 w-6" />} title="Belum ada aktivitas sesuai filter" />
          ) : (
            <>
              <TableContainer
                caption="Tabel riwayat aktivitas toko"
                maxHeightClass="max-h-[480px]"
                className="border-0 rounded-none"
              >
                <thead>
                  <tr>
                    <th>Waktu</th>
                    <th>Pengguna</th>
                    <th>Aktivitas</th>
                    <th>Ringkasan</th>
                    <th className="text-right">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap text-xs text-[var(--ink-muted)] tabular-nums">
                        {formatDateTimeIndo(log.created_at)}
                      </td>
                      <td>
                        <p className="text-xs font-semibold text-[var(--ink)]">
                          {log.username || '-'}
                        </p>
                        <p className="text-[11px] text-[var(--ink-subtle)]">
                          {roleLabel(log.user_role)}
                        </p>
                      </td>
                      <td>
                        <Badge tone={auditBadgeTone(log.action)}>
                          {auditActionLabel(log.action)}
                        </Badge>
                      </td>
                      <td className="text-sm text-[var(--ink)]">{log.summary}</td>
                      <td className="text-right">
                        {log.details_json && (
                          <Button
                            variant="ghost"
                            size="sm"
                            leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => setSelectedAudit(log)}
                          >
                            Lihat
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
              <Pagination
                page={auditPage}
                pageSize={20}
                total={auditTotal}
                onPageChange={setAuditPage}
              />
            </>
          )}
        </Card>
      )}

      {/* ===== TAB 6: BACKUP & PULIHKAN ===== */}
      {tab === 'backup' && (
        <div className="space-y-5">
          {/* Clean Status Card + Primary Actions */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {backupHealth?.needs_backup ? (
                  <AlertTriangle
                    className="h-5 w-5 text-[var(--warning)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                ) : (
                  <ShieldCheck
                    className="h-5 w-5 text-[var(--success)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-extrabold text-[var(--ink)]">
                    {!backupHealth || backupHealth.total_backups === 0
                      ? 'Belum ada file backup'
                      : backupHealth.needs_backup
                        ? `Backup terakhir ${backupHealth.age_hours !== null ? `${backupHealth.age_hours.toFixed(1)} jam lalu` : 'sudah lama'}`
                        : `Backup aman (${backupHealth.age_hours !== null ? `${backupHealth.age_hours.toFixed(1)} jam lalu` : 'baru saja'})`}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5 truncate">
                    {backupHealth?.latest_file_name
                      ? `${backupHealth.latest_file_name} · ${formatNumber(backupHealth.total_backups, 0)} file (${formatBytes(backupHealth.total_bytes)})`
                      : 'Cadangkan seluruh barang, transaksi, dan foto toko ke file .zip.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={uploadBackupInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setRestoreTarget(null);
                      setUploadRestoreFile(f);
                    }
                    if (uploadBackupInputRef.current) uploadBackupInputRef.current.value = '';
                  }}
                />
                <Button
                  variant="outline"
                  leftIcon={<Upload className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => uploadBackupInputRef.current?.click()}
                >
                  Pulihkan dari File (.zip)
                </Button>
                <Button
                  variant="primary"
                  loading={creatingBackup}
                  leftIcon={<Database className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleCreateBackup()}
                >
                  Backup Sekarang
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 border-t border-[var(--border)] pt-4">
              <Input
                label="Catatan Backup Manual (Opsional)"
                placeholder="Contoh: Sebelum tutup buku akhir bulan"
                value={backupNote}
                onChange={(e) => setBackupNote(e.target.value)}
              />
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-h-10 flex-1 items-center gap-2.5 rounded-xl bg-[var(--surface-muted)]/60 px-3 py-2 text-xs font-semibold text-[var(--ink)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(form.auto_backup_enabled)}
                    onChange={(e) => setForm({ ...form, auto_backup_enabled: e.target.checked })}
                    className="h-4 w-4 shrink-0"
                  />
                  <span>
                    Backup Otomatis Harian
                    <span className="block font-normal text-[var(--ink-muted)]">
                      Terakhir:{' '}
                      {form.last_auto_backup_at
                        ? formatDateTimeIndo(form.last_auto_backup_at)
                        : 'Belum pernah'}
                    </span>
                  </span>
                </label>
                <Input
                  label="Simpan (file)"
                  type="number"
                  min={3}
                  max={90}
                  value={form.auto_backup_keep ?? 14}
                  onChange={(e) => setForm({ ...form, auto_backup_keep: Number(e.target.value) })}
                  wrapperClassName="w-24"
                />
                <Button
                  variant="secondary"
                  loading={savingStore}
                  leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleSaveStore('Jadwal backup otomatis')}
                >
                  Simpan
                </Button>
              </div>
            </div>
          </Card>

          {/* Clean Backup List (zero horizontal overflow) */}
          <Card>
            <CardHeader
              title="Daftar File Backup"
              subtitle="Unduh salinan ke flashdisk secara berkala untuk keamanan ganda"
              action={
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void loadBackups()}
                >
                  Segarkan
                </Button>
              }
            />
            {backupLoading ? (
              <Skeleton className="h-36" />
            ) : backups.length === 0 ? (
              <EmptyState
                icon={<Database className="h-6 w-6" />}
                title="Belum ada file backup"
                description="Klik 'Backup Sekarang' di atas untuk membuat cadangan aman pertama Anda."
              />
            ) : (
              <TableContainer caption="Daftar file backup SakuToko" className="border-0 rounded-none">
                <thead>
                  <tr>
                    <th>Nama File</th>
                    <th>Waktu</th>
                    <th>Tipe</th>
                    <th className="text-right">Ukuran</th>
                    <th className="text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.file_name}>
                      <td className="max-w-[260px]">
                        <p className="font-mono text-xs font-semibold text-[var(--ink)] truncate" title={b.file_name}>
                          {b.file_name}
                        </p>
                        {b.note && (
                          <p className="text-[11px] text-[var(--ink-muted)] truncate">{b.note}</p>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-xs text-[var(--ink-muted)]">
                        {formatDateTimeIndo(b.created_at)}
                      </td>
                      <td>
                        <Badge tone={b.is_auto ? 'info' : 'brand'}>
                          {b.is_auto ? 'Otomatis' : 'Manual'}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap text-right text-xs tabular-nums">
                        {formatBytes(b.size_bytes)}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            loading={verifyingFile === b.file_name}
                            onClick={() => void handleVerifyBackup(b.file_name)}
                          >
                            Cek
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => void handleDownloadBackup(b)}
                          >
                            Unduh
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => setRestoreTarget(b)}
                          >
                            Pulihkan
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableContainer>
            )}
          </Card>

          {/* Bersihkan Data Contoh Card (hanya tampil untuk Pemilik jika data contoh masih terdeteksi) */}
          {isOwner && hasDemoData && (
            <Card className="border-[var(--danger)]/30">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold text-[var(--ink)]">Bersihkan Data Contoh</h3>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    Hapus seluruh barang, transaksi, kasbon, utang, dan riwayat stok untuk mulai dari
                    nol. Cadangan pengaman (.zip) otomatis dibuat sebelum data dibersihkan. Profil
                    toko, akun pengguna, rekening &amp; QRIS tetap disimpan.
                  </p>
                </div>
                <Button
                  variant="danger"
                  leftIcon={<Eraser className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => {
                    setClearDemoConfirmText('');
                    setClearDemoConfirmOpen(true);
                  }}
                  className="shrink-0"
                >
                  Bersihkan Data Contoh
                </Button>
              </div>
            </Card>
          )}

          {/* Collapsed Perawatan Lanjutan Accordion */}
          <Card padding="none" className="overflow-hidden">
            <button
              type="button"
              aria-expanded={maintenanceOpen}
              onClick={() => setMaintenanceOpen((v) => !v)}
              className="flex w-full min-h-12 items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-[var(--surface-muted)]/50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Wrench className="h-4 w-4 text-[var(--brand)] shrink-0" aria-hidden="true" />
                <div>
                  <p className="text-sm font-bold text-[var(--ink)]">Perawatan Lanjutan</p>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Rapikan &amp; cek data, hapus foto tidak terpakai, dan ukuran penyimpanan
                  </p>
                </div>
              </div>
              {maintenanceOpen ? (
                <ChevronUp className="h-4 w-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
              )}
            </button>

            {maintenanceOpen && (
              <div className="border-t border-[var(--border)] p-5 space-y-5">
                {storageStats && (
                  <MetricStrip
                    items={[
                      {
                        label: 'Data Utama',
                        value: formatBytes(storageStats.db_bytes),
                        sub: `Sementara ${formatBytes(storageStats.wal_bytes)}`,
                        tone: 'brand',
                      },
                      {
                        label: 'Foto & Logo',
                        value: formatBytes(storageStats.media_bytes),
                        sub: `${formatNumber(storageStats.media_files, 0)} file`,
                      },
                      {
                        label: 'File Backup',
                        value: formatNumber(storageStats.backup_files, 0),
                        sub: formatBytes(storageStats.backup_bytes),
                        tone: 'success',
                      },
                      {
                        label: 'Mode Penyimpanan',
                        value: storageStats.portable_mode ? 'Portable' : 'Lokal',
                      },
                    ]}
                  />
                )}

                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    variant="outline"
                    loading={optimizingDb}
                    leftIcon={<Wrench className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleOptimizeDb()}
                  >
                    Rapikan &amp; Cek Data
                  </Button>
                  <Button
                    variant="outline"
                    loading={cleaningMedia}
                    leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleCleanupMedia()}
                  >
                    Hapus Foto Tidak Terpakai
                  </Button>
                </div>

                {dbDiag && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge
                        tone={dbDiag.integrity_status.toLowerCase() === 'ok' ? 'success' : 'danger'}
                        dot
                      >
                        Kondisi Data:{' '}
                        {dbDiag.integrity_status.toLowerCase() === 'ok'
                          ? 'Sehat'
                          : dbDiag.integrity_status}
                      </Badge>
                      <span className="text-[var(--ink-muted)] tabular-nums">
                        Sebelum {formatBytes(dbDiag.size_before_bytes)} → Sesudah{' '}
                        {formatBytes(dbDiag.size_after_bytes)}
                      </span>
                      <span className="text-[var(--ink-subtle)] ml-auto">
                        Dicek: {formatDateTimeIndo(dbDiag.optimized_at)}
                      </span>
                    </div>

                    {dbDiag.table_counts.length > 0 && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 text-xs">
                        {dbDiag.table_counts.map((tc) => (
                          <div
                            key={tc.table}
                            className="flex items-center justify-between rounded-lg bg-[var(--surface-muted)]/60 px-3 py-2"
                          >
                            <span className="text-[var(--ink-muted)] truncate">
                              {friendlyTableName(tc.table)}
                            </span>
                            <strong className="tabular-nums text-[var(--ink)] ml-2">
                              {formatNumber(tc.rows, 0)}
                            </strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {storageStats?.data_dir && (
                  <p className="text-[11px] text-[var(--ink-subtle)] break-all">
                    Lokasi folder data: <span className="font-mono">{storageStats.data_dir}</span>
                  </p>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ===== DIALOG: USER CREATE / EDIT ===== */}
      <Dialog
        open={userDialogOpen}
        onClose={() => setUserDialogOpen(false)}
        title={editingUser ? `Edit Pengguna: ${editingUser.username}` : 'Tambah Pengguna Baru'}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setUserDialogOpen(false)}>
              Batal
            </Button>
            <Button variant="primary" loading={savingUser} onClick={() => void handleSaveUser()}>
              Simpan
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {!editingUser && (
            <Input
              label="Username Login"
              required
              value={userForm.username}
              onChange={(e) => setUserForm({ ...userForm, username: e.target.value })}
              placeholder="Contoh: kasir1"
            />
          )}
          <Input
            label="Nama Lengkap"
            required
            value={userForm.full_name}
            onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })}
            placeholder="Contoh: Siti Aminah"
          />
          <Select
            label="Peran / Hak Akses"
            value={userForm.role}
            onChange={(e) => setUserForm({ ...userForm, role: e.target.value as UserRole })}
            options={[
              { value: 'CASHIER', label: 'Kasir' },
              { value: 'MANAGER', label: 'Manajer' },
              { value: 'OWNER', label: 'Pemilik' },
            ]}
          />
          <Input
            label="No. Telepon"
            value={userForm.phone}
            onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })}
          />
          <Input
            label={editingUser ? 'Reset Password (kosongkan jika tetap)' : 'Password Login'}
            type="password"
            required={!editingUser}
            value={userForm.password}
            onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
          />
          <Input
            label={editingUser ? 'Reset PIN 4-6 Digit (opsional)' : 'PIN 4-6 Digit (opsional)'}
            inputMode="numeric"
            maxLength={6}
            value={userForm.pin}
            onChange={(e) =>
              setUserForm({ ...userForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })
            }
            placeholder="Contoh: 123456"
          />
          {editingUser && (
            <div className="sm:col-span-2 flex flex-wrap gap-4 pt-1">
              <label className="flex min-h-10 items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={userForm.is_active}
                  onChange={(e) => setUserForm({ ...userForm, is_active: e.target.checked })}
                  className="h-4 w-4"
                />
                Akun Aktif
              </label>
              <label className="flex min-h-10 items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={userForm.clear_pin}
                  onChange={(e) => setUserForm({ ...userForm, clear_pin: e.target.checked })}
                  className="h-4 w-4"
                />
                Hapus PIN Saat Ini
              </label>
            </div>
          )}
        </div>
      </Dialog>

      {/* ===== DIALOG: HUMAN-READABLE AUDIT DETAIL (NO RAW JSON) ===== */}
      <Dialog
        open={Boolean(selectedAudit)}
        onClose={() => setSelectedAudit(null)}
        title={selectedAudit ? auditActionLabel(selectedAudit.action) : 'Detail Aktivitas'}
        description={
          selectedAudit
            ? `${formatDateTimeIndo(selectedAudit.created_at)} · ${selectedAudit.username || '-'} (${roleLabel(selectedAudit.user_role)})`
            : undefined
        }
        size="md"
        footer={
          <Button variant="primary" onClick={() => setSelectedAudit(null)}>
            Tutup
          </Button>
        }
      >
        {selectedAudit && (
          <div className="space-y-3">
            <p className="rounded-xl bg-[var(--surface-muted)]/60 px-3.5 py-2.5 text-sm font-medium text-[var(--ink)]">
              {selectedAudit.summary}
            </p>
            {auditDetailRows.length > 0 && (
              <dl className="divide-y divide-[var(--border)] text-sm">
                {auditDetailRows.map((row, idx) => (
                  <div
                    key={`${row.label}-${idx}`}
                    className="flex items-start justify-between gap-4 py-2"
                  >
                    <dt className="text-xs font-semibold text-[var(--ink-muted)] shrink-0">
                      {row.label}
                    </dt>
                    <dd className="text-xs font-semibold text-[var(--ink)] text-right tabular-nums break-words">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
      </Dialog>

      {/* ===== DIALOG: VERIFY BACKUP RESULT ===== */}
      <Dialog
        open={Boolean(verifyResult)}
        onClose={() => setVerifyResult(null)}
        title="Hasil Cek File Backup"
        description={verifyResult?.fileName}
        size="md"
      >
        {verifyResult && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl bg-[var(--success-soft)] p-4">
              <CheckCircle2
                className="h-6 w-6 text-[var(--success)] shrink-0"
                aria-hidden="true"
              />
              <div>
                <p className="font-bold text-[var(--ink)]">File Backup Sehat &amp; Utuh</p>
                <p className="text-xs text-[var(--ink-muted)]">
                  Versi {verifyResult.manifest.app_version} ·{' '}
                  {formatDateTimeIndo(verifyResult.manifest.created_at)}
                </p>
              </div>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--ink-subtle)] mb-2">
                Ringkasan Isi Backup
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 text-xs">
                {Object.entries(verifyResult.manifest.row_counts).map(([tbl, count]) => (
                  <div
                    key={tbl}
                    className="flex items-center justify-between rounded-lg bg-[var(--surface-muted)] px-3 py-2"
                  >
                    <span className="text-[var(--ink-muted)] truncate">
                      {friendlyTableName(tbl)}
                    </span>
                    <strong className="tabular-nums text-[var(--ink)]">
                      {formatNumber(count, 0)}
                    </strong>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-xs text-[var(--ink-muted)]">
              Total {Object.keys(verifyResult.manifest.files).length} file terverifikasi utuh.
            </p>
          </div>
        )}
      </Dialog>

      {/* ===== DIALOG: ZOOM QRIS ===== */}
      <Dialog
        open={qrisZoomOpen}
        onClose={() => setQrisZoomOpen(false)}
        title="Pratinjau Gambar QRIS Toko"
        description={form.name ? `QRIS resmi ${form.name}` : undefined}
        size="md"
        footer={
          <Button variant="primary" onClick={() => setQrisZoomOpen(false)}>
            Tutup
          </Button>
        }
      >
        <div className="flex flex-col items-center justify-center py-2 gap-3">
          {qrisImageUrl && (
            <div className="rounded-2xl bg-white p-4 border border-[var(--border)] shadow-sm">
              <img
                src={qrisImageUrl}
                alt="Gambar QRIS Toko ukuran besar"
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>
          )}
          <p className="text-xs text-[var(--ink-muted)] text-center">
            Pastikan kode QR terlihat jelas dan tajam agar mudah dipindai pelanggan.
          </p>
        </div>
      </Dialog>

      {/* ===== DIALOG: TAMBAH / EDIT REKENING TOKO ===== */}
      <Dialog
        open={bankDialogOpen}
        onClose={() => setBankDialogOpen(false)}
        title={editingBank ? 'Edit Rekening Toko' : 'Tambah Rekening Toko'}
        description="Masukkan detail rekening bank atau e-wallet milik toko untuk menerima transfer pelanggan."
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setBankDialogOpen(false)}
              disabled={savingBank}
            >
              Batal
            </Button>
            <Button
              variant="primary"
              loading={savingBank}
              leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
              onClick={() => void handleSaveBankAccount()}
            >
              Simpan Rekening
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Nama Bank / E-Wallet"
            required
            placeholder="Contoh: BCA, BRI, Mandiri, BNI, Dana, OVO, GoPay"
            value={bankForm.bank_name}
            onChange={(e) => setBankForm((prev) => ({ ...prev, bank_name: e.target.value }))}
          />
          <Input
            label="Nomor Rekening"
            required
            placeholder="Contoh: 1234567890"
            value={bankForm.account_number}
            onChange={(e) => setBankForm((prev) => ({ ...prev, account_number: e.target.value }))}
            className="font-mono"
          />
          <Input
            label="Atas Nama Pemilik Rekening"
            required
            placeholder="Contoh: Toko Berkah Jaya / Budi Santoso"
            value={bankForm.account_holder}
            onChange={(e) => setBankForm((prev) => ({ ...prev, account_holder: e.target.value }))}
          />
          <Input
            label="Catatan (opsional)"
            placeholder="Contoh: Cabang Sudirman / Khusus transfer grosir"
            value={bankForm.notes}
            onChange={(e) => setBankForm((prev) => ({ ...prev, notes: e.target.value }))}
          />
          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-muted)]/60 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={bankForm.is_default}
                onChange={(e) =>
                  setBankForm((prev) => ({
                    ...prev,
                    is_default: e.target.checked,
                    is_active: e.target.checked ? true : prev.is_active,
                  }))
                }
                className="h-4 w-4"
              />
              <div>
                <p className="text-sm font-semibold text-[var(--ink)]">Jadikan Rekening Utama</p>
                <p className="text-xs text-[var(--ink-muted)]">
                  Otomatis terpilih pertama kali saat kasir memilih metode Transfer.
                </p>
              </div>
            </label>
            {editingBank && (
              <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-muted)]/60 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bankForm.is_active}
                  onChange={(e) =>
                    setBankForm((prev) => ({
                      ...prev,
                      is_active: e.target.checked,
                      is_default: e.target.checked ? prev.is_default : false,
                    }))
                  }
                  className="h-4 w-4"
                />
                <div>
                  <p className="text-sm font-semibold text-[var(--ink)]">Rekening Aktif</p>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Hanya rekening aktif yang ditampilkan di Kasir dan Layar Pembeli.
                  </p>
                </div>
              </label>
            )}
          </div>
        </div>
      </Dialog>

      {/* Confirm Hapus Logo Toko */}
      <ConfirmDialog
        open={confirmDeleteLogo}
        onClose={() => setConfirmDeleteLogo(false)}
        onConfirm={() => void handleDeleteLogo()}
        title="Hapus Logo Toko?"
        description="Logo toko akan dihapus dari sidebar, halaman masuk, struk, dan Layar Pembeli. Anda dapat mengunggah logo baru kapan saja."
        confirmLabel="Ya, Hapus Logo"
        tone="danger"
        loading={deletingLogo}
      />

      {/* Confirm Hapus Gambar QRIS */}
      <ConfirmDialog
        open={confirmDeleteQris}
        onClose={() => setConfirmDeleteQris(false)}
        onConfirm={() => void handleDeleteQris()}
        title="Hapus Gambar QRIS Toko?"
        description="Gambar QRIS akan dihapus dari profil toko. Anda dapat mengunggah gambar baru kapan saja."
        confirmLabel="Ya, Hapus Gambar"
        tone="danger"
        loading={deletingQris}
      />

      {/* Confirm Hapus Rekening Toko */}
      <ConfirmDialog
        open={Boolean(deleteBankTarget)}
        onClose={() => setDeleteBankTarget(null)}
        onConfirm={() => void handleDeleteBankAccount()}
        title="Hapus Rekening Toko?"
        description={`Rekening ${deleteBankTarget?.bank_name ?? ''} (${deleteBankTarget?.account_number ?? ''}) akan dihapus dari pilihan kasir. Riwayat transaksi lama tetap tersimpan.`}
        confirmLabel="Ya, Hapus Rekening"
        tone="danger"
        loading={deletingBank}
      />

      {/* Confirm Bersihkan Data Contoh (wajib ketik HAPUS + backup otomatis) */}
      <Dialog
        open={clearDemoConfirmOpen}
        onClose={() => {
          if (!clearingDemo) {
            setClearDemoConfirmOpen(false);
            setClearDemoConfirmText('');
          }
        }}
        title="Bersihkan Semua Data Contoh?"
        description="Tindakan ini akan mengosongkan seluruh daftar barang, kategori, suplier, pelanggan, transaksi, kulakan, stok, kasbon, dan kas operasional."
        size="sm"
        closedBy={clearingDemo ? 'none' : 'closerequest'}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setClearDemoConfirmOpen(false);
                setClearDemoConfirmText('');
              }}
              disabled={clearingDemo}
            >
              Batal
            </Button>
            <Button
              variant="danger"
              loading={clearingDemo}
              disabled={clearDemoConfirmText.trim() !== 'HAPUS'}
              onClick={() => void handleClearDemo()}
            >
              Ya, Bersihkan Data
            </Button>
          </>
        }
      >
        <div className="space-y-3.5">
          <div className="flex items-start gap-2.5 rounded-xl bg-[var(--info-soft)] p-3 text-xs text-[var(--ink)]">
            <CheckCircle2
              className="h-4 w-4 text-[var(--info)] shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <p>
              <strong>Backup Otomatis:</strong> Sebelum menghapus, SakuToko otomatis membuat file
              backup pengaman (.zip) di daftar backup sehingga data tetap bisa dipulihkan bila perlu.
            </p>
          </div>
          <div className="flex items-start gap-2.5 rounded-xl bg-[var(--danger-soft)] p-3 text-xs text-[var(--ink)]">
            <AlertTriangle
              className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <p>
              Profil toko, akun pengguna, rekening &amp; QRIS, serta perangkat HP tetap
              dipertahankan.
            </p>
          </div>
          <Input
            label="Ketik HAPUS untuk konfirmasi"
            placeholder="HAPUS"
            value={clearDemoConfirmText}
            onChange={(e) => setClearDemoConfirmText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && clearDemoConfirmText.trim() === 'HAPUS' && !clearingDemo) {
                e.preventDefault();
                void handleClearDemo();
              }
            }}
            hint="Ketik kata HAPUS dengan huruf besar untuk mengaktifkan tombol hapus."
            className="font-mono uppercase tracking-wider"
            autoFocus
          />
        </div>
      </Dialog>

      {/* Restore Aman Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(restoreTarget || uploadRestoreFile)}
        onClose={() => {
          setRestoreTarget(null);
          setUploadRestoreFile(null);
        }}
        onConfirm={() => void handleRestore()}
        title="Pulihkan Data dari Backup?"
        description={`Anda akan memulihkan seluruh data dan foto toko ke file "${uploadRestoreFile?.name ?? restoreTarget?.file_name ?? ''}".`}
        confirmLabel="Ya, Pulihkan Sekarang"
        tone="danger"
        loading={restoring}
      >
        <div className="flex items-start gap-2.5 rounded-xl bg-[var(--warning-soft)] p-3 text-xs text-[var(--ink)]">
          <AlertTriangle
            className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p>
            <strong>Cadangan Pengaman:</strong> Sebelum memulihkan data, SakuToko otomatis menyimpan
            salinan data saat ini agar data tetap aman.
          </p>
        </div>
      </ConfirmDialog>
    </div>
  );
}
