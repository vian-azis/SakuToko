import { useEffect, useRef } from 'react';
import { useAppStore } from './store';
import type { CustomerDisplaySnapshot } from './display';
import type {
  AuditFilter,
  AuditLog,
  BackupHealth,
  BackupInfo,
  BackupManifest,
  BarcodeLabelConfig,
  BarcodeLabelItem,
  BarcodeLookupResult,
  CashEntry,
  CashEntryFilter,
  CashListResult,
  CashierShift,
  Category,
  CheckoutRequest,
  CloseShiftRequest,
  CreateCashEntryRequest,
  CreateDebtPaymentRequest,
  CreateOpnameRequest,
  CreatePurchaseRequest,
  CreateSaleReturnRequest,
  CreateUserRequest,
  Customer,
  DashboardSummary,
  DbDiagnostics,
  DebtPayment,
  DebtSummaryReport,
  DisplayInfoResponse,
  DisplayPaymentInfo,
  ExportKind,
  HoldSaleRequest,
  ImportCommitRequest,
  ImportCommitResult,
  ImportPreview,
  InventoryValuationReport,
  LoginPasswordRequest,
  LoginPinRequest,
  LoginResponse,
  LoyaltySettings,
  ManualStockAdjustRequest,
  MediaSaveResult,
  MobileMeResponse,
  MobileStaffPinResponse,
  OnboardingRequest,
  OnboardingStatus,
  OpenShiftRequest,
  PairExchangeResponse,
  PairedDevice,
  PairingCodeResponse,
  PagedResult,
  PointTransaction,
  Product,
  ProductDetail,
  ProductFilter,
  ProfitLossReport,
  PurchaseDetail,
  PurchaseListResult,
  RawPrinterActionResult,
  RealtimeEvent,
  RemotePrintResult,
  ReportFilter,
  Sale,
  SaleDetail,
  SaleFilter,
  SaleReturn,
  SaleReturnDetail,
  SalesSummaryReport,
  StockMovement,
  StockMovementFilter,
  StockOpname,
  StockOpnameDetail,
  StorageStats,
  StoreBankAccount,
  StoreProfile,
  Supplier,
  SupplierReorderGroup,
  TemplateKind,
  UpdateStoreProfileRequest,
  UpdateUserRequest,
  UpsertBankAccountRequest,
  UpsertCategoryRequest,
  UpsertCustomerRequest,
  UpsertOpnameCountRequest,
  UpsertProductRequest,
  UpsertSupplierRequest,
  User,
  UserRole,
  VoidSaleRequest,
  WhatsappMessageResponse,
  WifiDiagnostics,
  WifiFirewallResult,
  WifiPermission,
  WifiServerStatus,
} from '../types';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 500, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isTauri(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke);
}

export const isTauriRuntime = isTauri;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const invokeFn = window.__TAURI_INTERNALS__?.invoke ?? window.__TAURI__?.core?.invoke;
  if (!invokeFn) {
    throw new ApiError('Runtime desktop Tauri tidak tersedia.', 500);
  }
  try {
    return await invokeFn<T>(cmd, args);
  } catch (err) {
    const msg =
      typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Terjadi kesalahan pada aplikasi desktop.';
    const lower = msg.toLowerCase();
    const isUnauth =
      lower.includes('sesi belum masuk') ||
      lower.includes('sesi tidak valid') ||
      lower.includes('silakan login terlebih dahulu') ||
      lower.includes('silakan masuk kembali');
    throw new ApiError(msg, isUnauth ? 401 : 500, isUnauth ? 'UNAUTHORIZED' : undefined);
  }
}

export function getLocalServerOrigin(): string {
  if (typeof window === 'undefined') return '';
  if (isTauriRuntime()) {
    const port = useAppStore.getState().apiPort || 8787;
    return `http://127.0.0.1:${port}`;
  }
  return window.location.origin;
}

function getApiBase(): string {
  if (typeof window === 'undefined') return '';
  if (isTauriRuntime()) {
    return getLocalServerOrigin();
  }
  return '';
}

function normalizeWifiStatus(status: WifiServerStatus): WifiServerStatus {
  const activePort = status.local_port || status.port;
  if (typeof activePort === 'number' && activePort > 0) {
    useAppStore.getState().setApiPort(activePort);
  }
  const clients =
    typeof status.connected_clients === 'number'
      ? status.connected_clients
      : (status.connected_ws_clients ?? 0);
  return {
    ...status,
    connected_clients: clients,
    connected_ws_clients: status.connected_ws_clients ?? clients,
  };
}

type MobileAuthExpiredListener = (reason?: string) => void;
const mobileAuthExpiredListeners = new Set<MobileAuthExpiredListener>();

export function onMobileAuthExpired(listener: MobileAuthExpiredListener): () => void {
  mobileAuthExpiredListeners.add(listener);
  return () => {
    mobileAuthExpiredListeners.delete(listener);
  };
}

function notifyMobileAuthExpired(reason?: string): void {
  for (const listener of mobileAuthExpiredListeners) {
    try {
      listener(reason);
    } catch {
      // Ignore listener errors
    }
  }
}

function getActiveToken(preferDeviceToken = false, forceRawDeviceToken = false): string | null {
  const state = useAppStore.getState();
  if (forceRawDeviceToken) return state.deviceToken;
  if (preferDeviceToken) return state.mobileStaffToken ?? state.deviceToken;
  return state.token ?? state.mobileStaffToken ?? state.deviceToken;
}

function buildQuery(params?: object): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (v === undefined || v === null || v === '') continue;
    search.set(k, String(v));
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

interface HttpOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: object;
  headers?: Record<string, string>;
  preferDeviceToken?: boolean;
  forceRawDeviceToken?: boolean;
  skipDeviceAutoClear?: boolean;
  skipAuth?: boolean;
  tauriCmd?: string;
  tauriArgs?: Record<string, unknown>;
  rawText?: boolean;
  blob?: boolean;
}

async function request<T>(path: string, opts: HttpOptions = {}): Promise<T> {
  if (isTauri() && opts.tauriCmd) {
    return tauriInvoke<T>(opts.tauriCmd, opts.tauriArgs ?? {});
  }

  const method = opts.method ?? 'GET';
  const url = `${getApiBase()}${path}${buildQuery(opts.query)}`;
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };

  if (!opts.skipAuth) {
    const token = getActiveToken(opts.preferDeviceToken, opts.forceRawDeviceToken);
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body instanceof Blob || opts.body instanceof ArrayBuffer || typeof opts.body === 'string') {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(url, { method, headers, body });
  } catch {
    throw new ApiError(
      'Tidak dapat terhubung ke server SakuToko. Pastikan aplikasi sedang berjalan.',
      0,
      'NETWORK_ERROR',
    );
  }

  if (!res.ok) {
    // Auto-recover if a temporary mobile staff PIN session expired (e.g. after desktop restart)
    // while the persistent SQLite device token is still valid.
    if (res.status === 401 && opts.preferDeviceToken && !opts.forceRawDeviceToken && !opts.skipAuth) {
      const st = useAppStore.getState();
      if (st.mobileStaffToken && st.deviceToken) {
        st.clearMobileStaff();
        return request<T>(path, { ...opts, forceRawDeviceToken: true });
      }
    }
    let message = `Permintaan gagal (${res.status}).`;
    let code: string | undefined;
    try {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const json = (await res.json()) as { error?: string; message?: string; code?: string };
        if (json?.message) message = json.message;
        else if (json?.error) message = json.error;
        code = json?.code;
      } else {
        const text = await res.text();
        if (text.trim()) message = text.trim().slice(0, 280);
      }
    } catch {
      // Keep default message
    }
    // If a mobile request still fails with 401 even on the raw device token (e.g. device revoked or DB reset),
    // clear stale pairing and notify MobileCompanionPage so the UI cleanly returns to pairing without looping.
    if (
      res.status === 401 &&
      (opts.preferDeviceToken || opts.forceRawDeviceToken) &&
      !opts.skipAuth &&
      !opts.skipDeviceAutoClear
    ) {
      const st = useAppStore.getState();
      if (st.deviceToken) {
        st.clearDevicePairing();
        notifyMobileAuthExpired(message);
      }
    }
    throw new ApiError(message, res.status, code);
  }

  if (opts.blob) return (await res.blob()) as unknown as T;
  if (opts.rawText) return (await res.text()) as unknown as T;
  if (res.status === 204) return undefined as unknown as T;

  const text = await res.text();
  if (!text) return undefined as unknown as T;
  return JSON.parse(text) as T;
}

export function resolveMediaUrl(path: string | null | undefined): string | null {
  const trimmed = path?.trim();
  if (!trimmed) return null;
  if (/^(https?:|data:|blob:)/.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, '/');
  if (normalized.startsWith('/api/media/') || normalized.startsWith('/media/')) {
    return `${getApiBase()}${normalized}`;
  }
  if (normalized.startsWith('/')) return `${getApiBase()}${normalized}`;
  return `${getApiBase()}/api/media/${normalized}`;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printHtmlDocument(html: string, mode: '58mm' | '80mm' | 'a4' | 'labels' = '80mm'): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
  if (!doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  doc.body.classList.add(
    mode === '58mm'
      ? 'print-thermal-58'
      : mode === '80mm'
        ? 'print-thermal-80'
        : mode === 'labels'
          ? 'print-labels'
          : 'print-a4',
  );

  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => iframe.remove(), 1200);
    }
  }, 220);
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      version?: string;
      store_name?: string;
      initialized?: boolean;
      port?: number;
      server_running?: boolean;
      remote_print_available?: boolean;
      startup_notice?: string | null;
    }>('/api/health', {
      skipAuth: true,
      tauriCmd: 'health_check',
    }),

  // Onboarding
  onboarding: {
    status: () =>
      request<OnboardingStatus>('/api/onboarding/status', {
        skipAuth: true,
        tauriCmd: 'onboarding_status',
      }),
    setup: (data: OnboardingRequest) =>
      request<LoginResponse>('/api/onboarding/complete', {
        method: 'POST',
        body: data,
        skipAuth: true,
        tauriCmd: 'complete_onboarding',
        tauriArgs: { req: data },
      }),
    seedDemo: () =>
      request<Record<string, unknown>>('/api/store/seed-demo', {
        method: 'POST',
        tauriCmd: 'seed_demo_data',
      }),
    restoreBackup: async (file: File): Promise<BackupManifest> => {
      if (isTauriRuntime()) {
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        return tauriInvoke<BackupManifest>('onboarding_restore_backup', {
          fileName: file.name,
          bytes,
        });
      }
      const fd = new FormData();
      fd.append('file', file);
      return request<BackupManifest>('/api/onboarding/restore-backup', {
        method: 'POST',
        body: fd,
        skipAuth: true,
      });
    },
  },

  // Auth
  auth: {
    loginPassword: (data: LoginPasswordRequest) =>
      request<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: data,
        skipAuth: true,
        tauriCmd: 'login_password',
        tauriArgs: { req: data },
      }),
    loginPin: (data: LoginPinRequest) =>
      request<LoginResponse>('/api/auth/pin', {
        method: 'POST',
        body: data,
        skipAuth: true,
        tauriCmd: 'login_pin',
        tauriArgs: { req: data },
      }),
    logout: () =>
      request<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        tauriCmd: 'logout',
      }),
    me: () =>
      request<User>('/api/auth/me', {
        tauriCmd: 'get_current_user',
      }),
    verifySupervisorPin: (pin: string) =>
      request<{ valid: boolean; user: User | null }>('/api/auth/verify-pin', {
        method: 'POST',
        body: { pin },
        tauriCmd: 'verify_supervisor_pin',
        tauriArgs: { pin },
      }),
  },

  // Store Profile & Settings
  store: {
    get: (preferDeviceToken = false) =>
      request<StoreProfile>('/api/store', {
        preferDeviceToken,
        tauriCmd: 'get_store_profile',
      }),
    update: (data: UpdateStoreProfileRequest) =>
      request<StoreProfile>('/api/store', {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_store_profile',
        tauriArgs: { req: data },
      }),
    uploadLogo: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return request<MediaSaveResult>('/api/store/logo', {
        method: 'POST',
        body: fd,
      });
    },
    deleteLogo: () =>
      request<StoreProfile>('/api/store/logo', {
        method: 'DELETE',
        tauriCmd: 'delete_store_logo',
      }),
    uploadQrisImage: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return request<MediaSaveResult>('/api/store/qris-image', {
        method: 'POST',
        body: fd,
      });
    },
    deleteQrisImage: () =>
      request<StoreProfile>('/api/store/qris-image', {
        method: 'DELETE',
        tauriCmd: 'clear_store_qris_image',
      }),
    seedDemo: () =>
      request<Record<string, unknown>>('/api/store/seed-demo', {
        method: 'POST',
        tauriCmd: 'seed_demo_data',
      }),
    clearDemo: () =>
      request<{ ok: boolean }>('/api/store/clear-demo', {
        method: 'POST',
        tauriCmd: 'clear_demo_data',
      }),
    getLoyaltySettings: (preferDeviceToken = false) =>
      request<LoyaltySettings>('/api/store/loyalty', {
        preferDeviceToken,
        tauriCmd: 'get_loyalty_settings',
      }),
    updateLoyaltySettings: (data: LoyaltySettings) =>
      request<LoyaltySettings>('/api/store/loyalty', {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_loyalty_settings',
        tauriArgs: { req: data },
      }),
  },

  // Store Bank Accounts (rekening toko untuk menerima transfer)
  bankAccounts: {
    list: (includeInactive = false, preferDeviceToken = false) =>
      request<StoreBankAccount[]>('/api/bank-accounts', {
        query: includeInactive ? { include_inactive: true } : undefined,
        preferDeviceToken,
        tauriCmd: 'list_bank_accounts',
        tauriArgs: { includeInactive },
      }),
    create: (data: UpsertBankAccountRequest) =>
      request<StoreBankAccount>('/api/bank-accounts', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_bank_account',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpsertBankAccountRequest) =>
      request<StoreBankAccount>(`/api/bank-accounts/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_bank_account',
        tauriArgs: { id, req: data },
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/api/bank-accounts/${id}`, {
        method: 'DELETE',
        tauriCmd: 'delete_bank_account',
        tauriArgs: { id },
      }),
  },

  // Users & Audit Logs
  users: {
    list: () =>
      request<User[]>('/api/users', {
        tauriCmd: 'list_users',
      }),
    get: (id: string) =>
      request<User>(`/api/users/${id}`, {
        tauriCmd: 'get_user',
        tauriArgs: { id },
      }),
    create: (data: CreateUserRequest) =>
      request<User>('/api/users', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_user',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpdateUserRequest) =>
      request<User>(`/api/users/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_user',
        tauriArgs: { id, req: data },
      }),
  },
  audit: {
    list: (filter?: AuditFilter) =>
      request<PagedResult<AuditLog>>('/api/audit', {
        query: filter,
        tauriCmd: 'list_audit_logs',
        tauriArgs: { filter },
      }),
  },

  // Categories, Suppliers, Customers
  categories: {
    list: (includeInactive = false) =>
      request<Category[]>('/api/categories', {
        query: includeInactive ? { include_inactive: true } : undefined,
        tauriCmd: 'list_categories',
        tauriArgs: { includeInactive },
      }),
    create: (data: UpsertCategoryRequest) =>
      request<Category>('/api/categories', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_category',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpsertCategoryRequest) =>
      request<Category>(`/api/categories/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_category',
        tauriArgs: { id, req: data },
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/api/categories/${id}`, {
        method: 'DELETE',
        tauriCmd: 'delete_category',
        tauriArgs: { id },
      }),
  },
  suppliers: {
    list: (search?: string, includeInactive = false) =>
      request<Supplier[]>('/api/suppliers', {
        query: { search, include_inactive: includeInactive || undefined },
        tauriCmd: 'list_suppliers',
        tauriArgs: { search, includeInactive },
      }),
    get: (id: string) =>
      request<Supplier>(`/api/suppliers/${id}`, {
        tauriCmd: 'get_supplier',
        tauriArgs: { id },
      }),
    create: (data: UpsertSupplierRequest) =>
      request<Supplier>('/api/suppliers', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_supplier',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpsertSupplierRequest) =>
      request<Supplier>(`/api/suppliers/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_supplier',
        tauriArgs: { id, req: data },
      }),
  },
  customers: {
    list: (search?: string, includeInactive = false, preferDeviceToken = false) =>
      request<Customer[]>('/api/customers', {
        query: { search, include_inactive: includeInactive || undefined },
        preferDeviceToken,
        tauriCmd: 'list_customers',
        tauriArgs: { search, includeInactive },
      }),
    get: (id: string) =>
      request<Customer>(`/api/customers/${id}`, {
        tauriCmd: 'get_customer',
        tauriArgs: { id },
      }),
    create: (data: UpsertCustomerRequest) =>
      request<Customer>('/api/customers', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_customer',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpsertCustomerRequest) =>
      request<Customer>(`/api/customers/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_customer',
        tauriArgs: { id, req: data },
      }),
    listPoints: (customerId: string, limit = 50) =>
      request<PointTransaction[]>(`/api/customers/${customerId}/points`, {
        query: { limit },
        tauriCmd: 'list_point_transactions',
        tauriArgs: { customerId, limit },
      }),
  },

  // Products & Media
  products: {
    list: (filter?: ProductFilter, preferDeviceToken = false) =>
      request<PagedResult<ProductDetail>>('/api/products', {
        query: filter,
        preferDeviceToken,
        tauriCmd: 'list_products',
        tauriArgs: { filter },
      }),
    get: (id: string, preferDeviceToken = false) =>
      request<ProductDetail>(`/api/products/${id}`, {
        preferDeviceToken,
        tauriCmd: 'get_product_detail',
        tauriArgs: { id },
      }),
    lookupBarcode: (barcode: string, preferDeviceToken = false) =>
      request<BarcodeLookupResult>(`/api/products/barcode/${encodeURIComponent(barcode)}`, {
        preferDeviceToken,
        tauriCmd: 'lookup_by_barcode',
        tauriArgs: { code: barcode },
      }),
    create: (data: UpsertProductRequest) =>
      request<ProductDetail>('/api/products', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_product',
        tauriArgs: { req: data },
      }),
    update: (id: string, data: UpsertProductRequest) =>
      request<ProductDetail>(`/api/products/${id}`, {
        method: 'PUT',
        body: data,
        tauriCmd: 'update_product',
        tauriArgs: { id, req: data },
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/api/products/${id}`, {
        method: 'DELETE',
        tauriCmd: 'delete_product',
        tauriArgs: { id },
      }),
    generateSku: (prefix = 'TL') =>
      request<{ sku: string }>('/api/products/generate-sku', {
        query: { prefix },
        tauriCmd: 'generate_sku',
        tauriArgs: { prefix },
      }),
    generateEan13: () =>
      request<{ barcode: string }>('/api/products/generate-ean13', {
        tauriCmd: 'generate_ean13',
      }),
    uploadImage: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return request<MediaSaveResult>('/api/media/product', {
        method: 'POST',
        body: fd,
      });
    },
    cleanupMedia: () =>
      request<{ deleted: number }>('/api/media/cleanup', {
        method: 'POST',
      }),
    barcodeSvg: (code: string) =>
      request<string>(`/api/barcode-svg/${encodeURIComponent(code)}`, {
        rawText: true,
      }),
  },

  // Cashier Shifts
  shifts: {
    active: () =>
      request<CashierShift | null>('/api/shifts/active', {
        tauriCmd: 'get_active_shift',
      }),
    list: (params?: { page?: number; page_size?: number }) =>
      request<PagedResult<CashierShift>>('/api/shifts', {
        query: params,
        tauriCmd: 'list_shifts',
        tauriArgs: { filter: params },
      }),
    open: (data: OpenShiftRequest) =>
      request<CashierShift>('/api/shifts/open', {
        method: 'POST',
        body: data,
        tauriCmd: 'open_shift',
        tauriArgs: { req: data },
      }),
    close: (shiftId: string, data: CloseShiftRequest) =>
      request<CashierShift>(`/api/shifts/${shiftId}/close`, {
        method: 'POST',
        body: data,
        tauriCmd: 'close_shift',
        tauriArgs: { shiftId, req: data },
      }),
  },

  // Sales / POS
  sales: {
    list: (filter?: SaleFilter, preferDeviceToken = false) =>
      request<PagedResult<Sale>>('/api/sales', {
        query: filter,
        preferDeviceToken,
        tauriCmd: 'list_sales',
        tauriArgs: { filter },
      }),
    get: (id: string, preferDeviceToken = false) =>
      request<SaleDetail>(`/api/sales/${id}`, {
        preferDeviceToken,
        tauriCmd: 'get_sale_detail',
        tauriArgs: { id },
      }),
    checkout: (data: CheckoutRequest, preferDeviceToken = false) =>
      request<SaleDetail>('/api/sales/checkout', {
        method: 'POST',
        body: data,
        preferDeviceToken,
        tauriCmd: 'checkout',
        tauriArgs: { req: data },
      }),
    hold: (data: HoldSaleRequest, preferDeviceToken = false) =>
      request<SaleDetail>('/api/sales/hold', {
        method: 'POST',
        body: data,
        preferDeviceToken,
        tauriCmd: 'hold_sale',
        tauriArgs: { req: data },
      }),
    listHolds: (preferDeviceToken = false) =>
      request<Sale[]>('/api/sales/held', {
        preferDeviceToken,
        tauriCmd: 'list_held_sales',
      }),
    deleteHold: (id: string, preferDeviceToken = false) =>
      request<{ ok: boolean }>(`/api/sales/held/${id}`, {
        method: 'DELETE',
        preferDeviceToken,
        tauriCmd: 'delete_held_sale',
        tauriArgs: { id },
      }),
    void: (id: string, data: VoidSaleRequest) =>
      request<SaleDetail>(`/api/sales/${id}/void`, {
        method: 'POST',
        body: data,
        tauriCmd: 'void_sale',
        tauriArgs: { saleId: id, req: data },
      }),
    createReturn: (data: CreateSaleReturnRequest) =>
      request<SaleReturnDetail>('/api/sales/returns', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_sale_return',
        tauriArgs: { req: data },
      }),
    listReturns: (saleId: string) =>
      request<SaleReturn[]>(`/api/sales/${saleId}/returns`, {
        tauriCmd: 'list_sale_returns',
        tauriArgs: { saleId },
      }),
  },

  // Purchases
  purchases: {
    list: (params?: { date_from?: string; date_to?: string; supplier_id?: string; page?: number; page_size?: number }) =>
      request<PurchaseListResult>('/api/purchases', {
        query: params,
        tauriCmd: 'list_purchases',
        tauriArgs: params,
      }),
    get: (id: string) =>
      request<PurchaseDetail>(`/api/purchases/${id}`, {
        tauriCmd: 'get_purchase_detail',
        tauriArgs: { id },
      }),
    create: (data: CreatePurchaseRequest) =>
      request<PurchaseDetail>('/api/purchases', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_purchase',
        tauriArgs: { req: data },
      }),
  },

  // Inventory & Stock Opname
  inventory: {
    movements: (filter?: StockMovementFilter) =>
      request<PagedResult<StockMovement>>('/api/stock-movements', {
        query: filter,
        tauriCmd: 'list_stock_movements',
        tauriArgs: { filter },
      }),
    adjust: (data: ManualStockAdjustRequest) =>
      request<Product>('/api/stock-movements/adjust', {
        method: 'POST',
        body: data,
        tauriCmd: 'adjust_stock',
        tauriArgs: { req: data },
      }),
    listOpnames: (status?: string, preferDeviceToken = false) =>
      request<StockOpname[]>('/api/opname', {
        query: status ? { status } : undefined,
        preferDeviceToken,
        tauriCmd: 'list_opnames',
        tauriArgs: { status },
      }),
    getOpname: (id: string) =>
      request<StockOpnameDetail>(`/api/opname/${id}`, {
        tauriCmd: 'get_opname_detail',
        tauriArgs: { id },
      }),
    createOpname: (data: CreateOpnameRequest) =>
      request<StockOpnameDetail>('/api/opname', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_opname',
        tauriArgs: { req: data },
      }),
    upsertOpnameCount: (opnameId: string, data: UpsertOpnameCountRequest, preferDeviceToken = false) =>
      request<StockOpnameDetail>(`/api/opname/${opnameId}/count`, {
        method: 'POST',
        body: data,
        preferDeviceToken,
        tauriCmd: 'upsert_opname_count',
        tauriArgs: { opnameId, req: data },
      }),
    finalizeOpname: (opnameId: string) =>
      request<StockOpnameDetail>(`/api/opname/${opnameId}/finalize`, {
        method: 'POST',
        tauriCmd: 'finalize_opname',
        tauriArgs: { opnameId },
      }),
    cancelOpname: (opnameId: string) =>
      request<StockOpnameDetail>(`/api/opname/${opnameId}/cancel`, {
        method: 'POST',
        tauriCmd: 'cancel_opname',
        tauriArgs: { opnameId },
      }),
  },

  // Debt Payments & Cash Entries
  debts: {
    listPayments: (params?: { party_type?: string; party_id?: string; page?: number; page_size?: number }) =>
      request<PagedResult<DebtPayment>>('/api/debt-payments', {
        query: params,
        tauriCmd: 'list_debt_payments',
        tauriArgs: params,
      }),
    pay: (data: CreateDebtPaymentRequest) =>
      request<DebtPayment>('/api/debt-payments', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_debt_payment',
        tauriArgs: { req: data },
      }),
  },
  cashEntries: {
    list: (filter?: CashEntryFilter) =>
      request<CashListResult>('/api/cash-entries', {
        query: filter,
        tauriCmd: 'list_cash_entries',
        tauriArgs: { filter },
      }),
    create: (data: CreateCashEntryRequest) =>
      request<CashEntry>('/api/cash-entries', {
        method: 'POST',
        body: data,
        tauriCmd: 'create_cash_entry',
        tauriArgs: { req: data },
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/api/cash-entries/${id}`, {
        method: 'DELETE',
        tauriCmd: 'delete_cash_entry',
        tauriArgs: { id },
      }),
  },

  // Reports
  reports: {
    dashboard: (filter?: ReportFilter, preferDeviceToken = false) =>
      request<DashboardSummary>('/api/reports/dashboard', {
        query: filter,
        preferDeviceToken,
        tauriCmd: 'dashboard_summary',
        tauriArgs: { filter },
      }),
    profitLoss: (filter?: ReportFilter) =>
      request<ProfitLossReport>('/api/reports/profit-loss', {
        query: filter,
        tauriCmd: 'profit_loss_report',
        tauriArgs: { filter },
      }),
    salesSummary: (filter?: ReportFilter) =>
      request<SalesSummaryReport>('/api/reports/sales-summary', {
        query: filter,
        tauriCmd: 'sales_summary_report',
        tauriArgs: { filter },
      }),
    inventoryValuation: () =>
      request<InventoryValuationReport>('/api/reports/inventory-valuation', {
        tauriCmd: 'inventory_valuation_report',
      }),
    debtSummary: () =>
      request<DebtSummaryReport>('/api/reports/debts', {
        tauriCmd: 'debt_summary_report',
      }),
    reorderSuggestions: () =>
      request<SupplierReorderGroup[]>('/api/reports/reorder-suggestions', {
        tauriCmd: 'reorder_suggestions',
      }),
  },

  // Excel Import / Export
  excel: {
    downloadTemplate: (kind: TemplateKind) =>
      request<Blob>(`/api/excel/template/${kind}`, {
        blob: true,
      }),
    previewImport: (kind: TemplateKind, file: File) => {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('file', file);
      return request<ImportPreview>('/api/excel/preview', {
        method: 'POST',
        body: fd,
      });
    },
    commitImport: (data: ImportCommitRequest) =>
      request<ImportCommitResult>('/api/excel/commit', {
        method: 'POST',
        body: data,
        tauriCmd: 'commit_import',
        tauriArgs: { req: data },
      }),
    exportExcel: (kind: ExportKind, filter?: ReportFilter) =>
      request<Blob>(`/api/excel/export/${kind}`, {
        query: filter,
        blob: true,
      }),
    exportReorderPo: () =>
      request<Blob>('/api/excel/export-reorder-po', {
        blob: true,
      }),
  },

  // Printer & Receipts
  printer: {
    list: () =>
      request<{ printers: string[] }>('/api/printer/list', {
        tauriCmd: 'list_printers',
      }),
    receiptHtml: (saleId: string, paperWidth?: '58mm' | '80mm') =>
      request<string>(`/api/printer/receipt-html/${saleId}`, {
        query: paperWidth ? { width: paperWidth } : undefined,
        rawText: true,
      }),
    invoiceA4Html: (saleId: string) =>
      request<string>(`/api/printer/invoice-html/${saleId}`, {
        rawText: true,
      }),
    labelsHtml: (items: BarcodeLabelItem[], config?: BarcodeLabelConfig) =>
      request<string>('/api/printer/labels-html', {
        method: 'POST',
        body: { items, config },
        rawText: true,
      }),
    getEscposBytes: (saleId: string) =>
      request<Blob>(`/api/printer/escpos/${saleId}`, {
        blob: true,
      }),
    printEscpos: (saleId: string, openDrawer = false) =>
      request<RawPrinterActionResult>(`/api/printer/escpos/${saleId}`, {
        method: 'GET',
        query: openDrawer ? { open_drawer: true } : undefined,
        tauriCmd: 'print_sale_escpos',
        tauriArgs: { saleId, openDrawer },
      }),
    whatsappReceipt: (saleId: string, preferDeviceToken = false) =>
      request<WhatsappMessageResponse>(`/api/printer/whatsapp-receipt/${saleId}`, {
        preferDeviceToken,
        tauriCmd: 'format_whatsapp_receipt',
        tauriArgs: { saleId },
      }),
    remotePrint: (saleId: string, openDrawer = false, preferDeviceToken = true) =>
      request<RemotePrintResult>(`/api/printer/remote-print/${saleId}`, {
        method: 'POST',
        body: { open_drawer: openDrawer },
        preferDeviceToken,
      }),
    whatsappDebtReminder: (customerId: string) =>
      request<WhatsappMessageResponse>(`/api/printer/whatsapp-debt-reminder/${customerId}`, {
        tauriCmd: 'format_whatsapp_debt_reminder',
        tauriArgs: { customerId },
      }),
    escposTestPage: async (paperWidthMm: 58 | 80 = 58): Promise<RawPrinterActionResult> => {
      if (isTauri()) {
        return tauriInvoke<RawPrinterActionResult>('print_raw_escpos_test_page', { paperWidthMm });
      }
      const blob = await request<Blob>('/api/printer/escpos-test-page', {
        query: { paper_width_mm: paperWidthMm },
        blob: true,
      });
      return {
        ok: true,
        bytes_len: blob.size,
        message: `File tes ESC/POS ${paperWidthMm}mm siap (${blob.size} byte).`,
        blob,
      };
    },
    drawerKick: async (): Promise<RawPrinterActionResult> => {
      if (isTauri()) {
        return tauriInvoke<RawPrinterActionResult>('open_cash_drawer', {});
      }
      const blob = await request<Blob>('/api/printer/drawer-kick', {
        method: 'POST',
        blob: true,
      });
      return {
        ok: true,
        bytes_len: blob.size,
        message: `Perintah buka laci kas siap (${blob.size} byte).`,
        blob,
      };
    },
  },

  // Backups & Storage
  backups: {
    storageStats: () =>
      request<StorageStats>('/api/backups/stats', {
        tauriCmd: 'get_storage_stats',
      }),
    health: () =>
      request<BackupHealth>('/api/backups/health', {
        tauriCmd: 'backup_health',
      }),
    optimizeDb: () =>
      request<DbDiagnostics>('/api/backups/optimize-db', {
        method: 'POST',
        tauriCmd: 'optimize_database',
      }),
    list: () =>
      request<BackupInfo[]>('/api/backups', {
        tauriCmd: 'list_backups',
      }),
    create: (note = 'Backup manual') =>
      request<BackupInfo>('/api/backups', {
        method: 'POST',
        body: { note },
        tauriCmd: 'create_backup',
        tauriArgs: { note },
      }),
    verify: (fileName: string) =>
      request<BackupManifest>('/api/backups/verify', {
        method: 'POST',
        body: { file_name: fileName },
        tauriCmd: 'verify_backup',
        tauriArgs: { fileName },
      }),
    restore: (fileName: string) =>
      request<BackupManifest>('/api/backups/restore', {
        method: 'POST',
        body: { file_name: fileName },
        tauriCmd: 'restore_backup',
        tauriArgs: { fileName },
      }),
    uploadRestore: async (file: File): Promise<BackupManifest> => {
      if (isTauriRuntime()) {
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        return tauriInvoke<BackupManifest>('upload_restore_backup', {
          fileName: file.name,
          bytes,
        });
      }
      const fd = new FormData();
      fd.append('file', file);
      return request<BackupManifest>('/api/backups/upload-restore', {
        method: 'POST',
        body: fd,
      });
    },
    download: (fileName: string) =>
      request<Blob>(`/api/backups/download/${encodeURIComponent(fileName)}`, {
        blob: true,
      }),
  },

  // Local WiFi Companion Hub
  wifi: {
    status: async () =>
      normalizeWifiStatus(
        await request<WifiServerStatus>('/api/wifi/status', {
          tauriCmd: 'wifi_status',
        }),
      ),
    diagnostics: () =>
      request<WifiDiagnostics>('/api/wifi/diagnostics', {
        tauriCmd: 'wifi_diagnostics',
      }),
    start: async (port?: number) =>
      normalizeWifiStatus(
        await request<WifiServerStatus>('/api/wifi/start', {
          method: 'POST',
          body: port ? { port } : {},
          tauriCmd: 'wifi_start',
          tauriArgs: { port },
        }),
      ),
    stop: async () =>
      normalizeWifiStatus(
        await request<WifiServerStatus>('/api/wifi/stop', {
          method: 'POST',
          tauriCmd: 'wifi_stop',
        }),
      ),
    allowFirewall: async (): Promise<WifiFirewallResult> => {
      if (isTauriRuntime()) {
        const res = await tauriInvoke<WifiFirewallResult | string>('wifi_allow_firewall', {});
        if (typeof res === 'string') {
          return { ok: true, message: res };
        }
        return {
          ok: res?.ok ?? true,
          message: res?.message,
        };
      }
      throw new ApiError(
        'Pengaturan izin Windows Firewall otomatis hanya tersedia di aplikasi desktop SakuToko.',
        400,
        'DESKTOP_ONLY',
      );
    },
    createPairing: (data: {
      role: UserRole;
      permissions: WifiPermission[];
      ttl_secs?: number;
      selected_ip?: string;
    }) =>
      request<PairingCodeResponse>('/api/wifi/pairing-code', {
        method: 'POST',
        body: data,
        tauriCmd: 'wifi_create_pairing',
        tauriArgs: { req: data },
      }),
    listDevices: () =>
      request<PairedDevice[]>('/api/wifi/devices', {
        tauriCmd: 'wifi_list_devices',
      }),
    revokeDevice: (id: string) =>
      request<{ ok: boolean }>(`/api/wifi/devices/${id}`, {
        method: 'DELETE',
        tauriCmd: 'wifi_revoke_device',
        tauriArgs: { id },
      }),
    scanBarcode: (
      data: { barcode: string; mode?: 'pos' | 'lookup' | 'opname' },
      preferDeviceToken = true,
    ) =>
      request<{ ok: boolean; product?: ProductDetail | null }>('/api/wifi/scan', {
        method: 'POST',
        body: data,
        preferDeviceToken,
      }),
    displayInfo: () =>
      request<DisplayInfoResponse>('/api/wifi/display-info', {
        tauriCmd: 'get_display_info',
      }),
    displayPaymentInfo: (token?: string | null) =>
      request<DisplayPaymentInfo>('/api/display/payment-info', {
        query: token ? { token } : undefined,
        skipAuth: Boolean(token),
        tauriCmd: 'get_display_payment_info',
      }),
    publishDisplay: (snapshot: CustomerDisplaySnapshot) =>
      request<{ ok: boolean }>('/api/wifi/display', {
        method: 'POST',
        body: { snapshot },
        tauriCmd: 'publish_display_snapshot',
        tauriArgs: { snapshot },
      }),
  },

  // Mobile Companion Endpoints (phone over WiFi)
  mobile: {
    me: (forceRawDeviceToken = false) =>
      request<MobileMeResponse>('/api/wifi/me', {
        preferDeviceToken: true,
        forceRawDeviceToken,
      }),
    exchangePairing: (data: { pairing_code: string; device_name: string }) =>
      request<PairExchangeResponse>('/api/wifi/pair', {
        method: 'POST',
        body: data,
        skipAuth: true,
      }),
    staffPin: (pin: string) =>
      request<MobileStaffPinResponse>('/api/wifi/staff-pin', {
        method: 'POST',
        body: { pin },
        forceRawDeviceToken: true,
        skipDeviceAutoClear: true,
      }),
    staffLogout: () =>
      request<{ ok: boolean }>('/api/wifi/staff-logout', {
        method: 'POST',
        preferDeviceToken: true,
      }),
    scanBarcode: (data: { barcode: string; mode?: 'pos' | 'lookup' | 'opname' }) =>
      request<{ ok: boolean; product?: ProductDetail | null }>('/api/wifi/scan', {
        method: 'POST',
        body: data,
        preferDeviceToken: true,
      }),
  },
};

export interface UseRealtimeOptions {
  enabled?: boolean;
  preferDeviceToken?: boolean;
  tokenOverride?: string | null;
  onAuthRevoked?: (reason?: string) => void;
}

export function useRealtimeEvents(
  onEvent: (event: RealtimeEvent) => void,
  options: UseRealtimeOptions = {},
): void {
  const {
    enabled = true,
    preferDeviceToken = false,
    tokenOverride = null,
    onAuthRevoked,
  } = options;
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  const onAuthRevokedRef = useRef(onAuthRevoked);
  onAuthRevokedRef.current = onAuthRevoked;

  const storeToken = useAppStore((s) =>
    preferDeviceToken
      ? s.mobileStaffToken ?? s.deviceToken
      : s.token ?? s.mobileStaffToken ?? s.deviceToken,
  );
  const apiPort = useAppStore((s) => s.apiPort);
  const token = tokenOverride || storeToken;
  const setWsConnected = useAppStore((s) => s.setWsConnected);

  useEffect(() => {
    if (!enabled || !token || typeof window === 'undefined') {
      setWsConnected(false);
      return;
    }

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempts = 0;
    let disposed = false;
    let authChecking = false;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = isTauri() ? `127.0.0.1:${apiPort || 8787}` : window.location.host;
      const url = `${proto}//${host}/ws?token=${encodeURIComponent(token)}`;
      let openedThisAttempt = false;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        openedThisAttempt = true;
        attempts = 0;
        setWsConnected(true);
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'ping' }));
          }
        }, 25000);
      };

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as RealtimeEvent;
          if (parsed?.event && parsed.event !== 'pong') {
            handlerRef.current(parsed);
          }
        } catch {
          // Ignore malformed ws frames
        }
      };

      ws.onclose = (ev) => {
        setWsConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (disposed) return;
        // 4001: Server explicitly revoked this device; stop reconnecting immediately.
        if (ev.code === 4001) {
          disposed = true;
          const reason = ev.reason || 'Akses perangkat ini telah dicabut.';
          if (preferDeviceToken) {
            const st = useAppStore.getState();
            if (st.deviceToken) {
              st.clearDevicePairing();
            }
            notifyMobileAuthExpired(reason);
          }
          onAuthRevokedRef.current?.(reason);
          return;
        }
        // If mobile WS closed before ever opening (e.g. HTTP 401 on upgrade from expired staff
        // token or revoked device), probe /api/wifi/me to auto-recover or cleanly stop looping.
        if (preferDeviceToken && !openedThisAttempt && !authChecking && attempts >= 1) {
          authChecking = true;
          api.mobile
            .me()
            .then(() => {
              authChecking = false;
              if (!disposed) scheduleReconnect();
            })
            .catch((err) => {
              authChecking = false;
              if (err instanceof ApiError && err.status === 401) {
                disposed = true;
                onAuthRevokedRef.current?.(err.message);
                return;
              }
              if (!disposed) scheduleReconnect();
            });
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      attempts += 1;
      const delay = Math.min(15000, 1000 * Math.pow(1.6, Math.min(attempts, 6)));
      reconnectTimer = setTimeout(connect, delay);
    };

    connect();

    return () => {
      disposed = true;
      setWsConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      ws?.close();
    };
  }, [enabled, token, preferDeviceToken, apiPort, setWsConnected]);
}
