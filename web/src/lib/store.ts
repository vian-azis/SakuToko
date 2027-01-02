import { create } from 'zustand';
import type {
  CashierShift,
  ColorThemeId,
  DiscountType,
  PairedDevice,
  PriceTier,
  ProductUnit,
  StoreProfile,
  User,
} from '../types';
import type { ToastMessage, ToastTone } from '../components/ui/Feedback';

export interface PosCartLine {
  key: string;
  productId: string;
  sku: string;
  name: string;
  baseUnit: string;
  baseSellPrice: number;
  stockQty: number;
  thumbUrl: string | null;
  unitName: string;
  conversionFactor: number;
  unitBasePrice: number;
  units: ProductUnit[];
  priceTiers: PriceTier[];
  qty: number;
  discountAmount: number;
  notes: string;
  showNote: boolean;
  isBundle?: boolean;
}

export interface PosDraftState {
  cart: PosCartLine[];
  selectedCustomerId: string;
  cartDiscountType: DiscountType;
  cartDiscountValue: number;
  applyTax: boolean | null;
  activeHoldId: string | null;
  cartNotes: string;
}

export type ThemePreference = 'light' | 'dark' | 'system';

const SESSION_KEY = 'sakutoko-session';
const THEME_KEY = 'sakutoko-theme';
const COLOR_THEME_KEY = 'sakutoko-color-theme';
const SIDEBAR_KEY = 'sakutoko-sidebar-collapsed';
const DEVICE_KEY = 'sakutoko-device-token';
const MOBILE_STAFF_KEY = 'sakutoko-mobile-staff';
const POS_DRAFT_KEY = 'sakutoko-pos-draft-v1';

const LEGACY_KEYS: Record<string, string> = {
  [SESSION_KEY]: 'tokoloka-session',
  [THEME_KEY]: 'tokoloka-theme',
  [COLOR_THEME_KEY]: 'tokoloka-color-theme',
  [SIDEBAR_KEY]: 'tokoloka-sidebar-collapsed',
  [DEVICE_KEY]: 'tokoloka-device-token',
  [MOBILE_STAFF_KEY]: 'tokoloka-mobile-staff',
};

const VALID_PALETTES: ColorThemeId[] = ['sage', 'rose', 'ocean', 'clay', 'plum'];
const PALETTE_META_COLOR: Record<ColorThemeId, string> = {
  sage: '#2b6b53',
  rose: '#a94466',
  ocean: '#255b7c',
  clay: '#a54b2a',
  plum: '#604d8c',
};

function readStorage(storage: Storage | undefined, key: string): string | null {
  try {
    const val = storage?.getItem(key);
    if (val !== null && val !== undefined) return val;
    const legacyKey = LEGACY_KEYS[key];
    return legacyKey ? storage?.getItem(legacyKey) ?? null : null;
  } catch {
    return null;
  }
}

function writeStorage(storage: Storage | undefined, key: string, value: string | null): void {
  try {
    const legacyKey = LEGACY_KEYS[key];
    if (value === null) {
      storage?.removeItem(key);
      if (legacyKey) storage?.removeItem(legacyKey);
    } else {
      storage?.setItem(key, value);
      if (legacyKey) storage?.removeItem(legacyKey);
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

function resolveTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function applyThemeToDom(pref: ThemePreference): 'light' | 'dark' {
  const resolved = resolveTheme(pref);
  if (typeof document !== 'undefined') {
    const scheme = pref === 'system' ? 'light dark' : pref;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', scheme);
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.style.colorScheme = scheme;
  }
  return resolved;
}

export function applyColorThemeToDom(palette: ColorThemeId): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-palette', palette);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', PALETTE_META_COLOR[palette] ?? '#2b6b53');
  }
}

function loadInitialTheme(): ThemePreference {
  const raw = readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, THEME_KEY);
  return raw === 'dark' || raw === 'system' ? raw : 'light';
}

function loadInitialColorTheme(): ColorThemeId {
  const raw = readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, COLOR_THEME_KEY);
  return VALID_PALETTES.includes(raw as ColorThemeId) ? (raw as ColorThemeId) : 'sage';
}

function loadInitialMobileStaff(): { staffToken: string | null; staffUser: User | null } {
  const raw = readStorage(typeof window !== 'undefined' ? window.sessionStorage : undefined, MOBILE_STAFF_KEY);
  if (!raw) return { staffToken: null, staffUser: null };
  try {
    const parsed = JSON.parse(raw) as { token?: string; user?: User };
    if (parsed?.token && parsed?.user) return { staffToken: parsed.token, staffUser: parsed.user };
  } catch {
    // Ignore corrupted staff entry
  }
  return { staffToken: null, staffUser: null };
}

function loadInitialSession(): { token: string | null; user: User | null } {
  const raw = readStorage(typeof window !== 'undefined' ? window.sessionStorage : undefined, SESSION_KEY)
    ?? readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, SESSION_KEY);
  if (!raw) return { token: null, user: null };
  try {
    const parsed = JSON.parse(raw) as { token?: string; user?: User };
    if (parsed?.token && parsed?.user) return { token: parsed.token, user: parsed.user };
  } catch {
    // Ignore corrupted session entry
  }
  return { token: null, user: null };
}

function loadInitialDevice(): { deviceToken: string | null; deviceInfo: PairedDevice | null } {
  const raw = readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, DEVICE_KEY);
  if (!raw) return { deviceToken: null, deviceInfo: null };
  try {
    const parsed = JSON.parse(raw) as { token?: string; device?: PairedDevice };
    if (parsed?.token) return { deviceToken: parsed.token, deviceInfo: parsed.device ?? null };
  } catch {
    // Ignore corrupted device entry
  }
  return { deviceToken: null, deviceInfo: null };
}

function emptyPosDraft(): PosDraftState {
  return {
    cart: [],
    selectedCustomerId: '',
    cartDiscountType: 'AMOUNT',
    cartDiscountValue: 0,
    applyTax: null,
    activeHoldId: null,
    cartNotes: '',
  };
}

function loadInitialPosDraft(): PosDraftState {
  const raw = readStorage(typeof window !== 'undefined' ? window.sessionStorage : undefined, POS_DRAFT_KEY);
  if (!raw) return emptyPosDraft();
  try {
    const parsed = JSON.parse(raw) as Partial<PosDraftState>;
    if (Array.isArray(parsed?.cart)) {
      return {
        cart: parsed.cart,
        selectedCustomerId: typeof parsed.selectedCustomerId === 'string' ? parsed.selectedCustomerId : '',
        cartDiscountType: parsed.cartDiscountType === 'PERCENT' ? 'PERCENT' : 'AMOUNT',
        cartDiscountValue: typeof parsed.cartDiscountValue === 'number' ? parsed.cartDiscountValue : 0,
        applyTax: typeof parsed.applyTax === 'boolean' ? parsed.applyTax : null,
        activeHoldId: typeof parsed.activeHoldId === 'string' ? parsed.activeHoldId : null,
        cartNotes: typeof parsed.cartNotes === 'string' ? parsed.cartNotes : '',
      };
    }
  } catch {
    // Ignore malformed draft
  }
  return emptyPosDraft();
}

function persistPosDraft(draft: PosDraftState): void {
  if (typeof window === 'undefined') return;
  if (
    draft.cart.length === 0 &&
    !draft.selectedCustomerId &&
    draft.cartDiscountValue === 0 &&
    !draft.activeHoldId &&
    !draft.cartNotes
  ) {
    writeStorage(window.sessionStorage, POS_DRAFT_KEY, null);
  } else {
    writeStorage(window.sessionStorage, POS_DRAFT_KEY, JSON.stringify(draft));
  }
}

export interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
  durationMs?: number;
}

interface AppState {
  token: string | null;
  user: User | null;
  store: StoreProfile | null;
  activeShift: CashierShift | null;
  theme: ThemePreference;
  resolvedTheme: 'light' | 'dark';
  colorTheme: ColorThemeId;
  sidebarCollapsed: boolean;
  toasts: ToastMessage[];
  deviceToken: string | null;
  deviceInfo: PairedDevice | null;
  mobileStaffToken: string | null;
  mobileStaffUser: User | null;
  apiPort: number;
  startupNotice: string | null;
  wsConnected: boolean;
  shortcutsOpen: boolean;
  posDraft: PosDraftState;

  setSession: (token: string, user: User, remember?: boolean) => void;
  clearSession: () => void;
  setStore: (store: StoreProfile | null) => void;
  setActiveShift: (shift: CashierShift | null) => void;
  setTheme: (theme: ThemePreference) => void;
  setColorTheme: (palette: ColorThemeId) => void;
  syncSystemTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  addToast: (input: ToastInput) => void;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  setDevicePairing: (token: string, device: PairedDevice | null) => void;
  updateDeviceInfo: (device: PairedDevice | null) => void;
  clearDevicePairing: () => void;
  setMobileStaff: (token: string, user: User) => void;
  clearMobileStaff: () => void;
  setApiPort: (port: number) => void;
  setStartupNotice: (notice: string | null) => void;
  setWsConnected: (connected: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setPosDraft: (updater: Partial<PosDraftState> | ((prev: PosDraftState) => PosDraftState)) => void;
  resetPosDraft: (defaultApplyTax?: boolean) => void;
}

const initialSession = loadInitialSession();
const initialTheme = loadInitialTheme();
const initialColorTheme = loadInitialColorTheme();
const initialDevice = loadInitialDevice();
const initialMobileStaff = loadInitialMobileStaff();
const initialPosDraft = loadInitialPosDraft();
const initialCollapsed =
  readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, SIDEBAR_KEY) === 'true';

export const useAppStore = create<AppState>((set, get) => ({
  token: initialSession.token,
  user: initialSession.user,
  store: null,
  activeShift: null,
  theme: initialTheme,
  resolvedTheme: resolveTheme(initialTheme),
  colorTheme: initialColorTheme,
  sidebarCollapsed: initialCollapsed,
  toasts: [],
  deviceToken: initialDevice.deviceToken,
  deviceInfo: initialDevice.deviceInfo,
  mobileStaffToken: initialMobileStaff.staffToken,
  mobileStaffUser: initialMobileStaff.staffUser,
  apiPort: 8787,
  startupNotice: null,
  wsConnected: false,
  shortcutsOpen: false,
  posDraft: initialPosDraft,

  setSession: (token, user, remember = true) => {
    const prevUserId = get().user?.id;
    const payload = JSON.stringify({ token, user });
    if (remember) {
      writeStorage(window.localStorage, SESSION_KEY, payload);
      writeStorage(window.sessionStorage, SESSION_KEY, payload);
    } else {
      writeStorage(window.sessionStorage, SESSION_KEY, payload);
      writeStorage(window.localStorage, SESSION_KEY, null);
    }
    set((state) => ({
      token,
      user,
      toasts: prevUserId && prevUserId !== user.id ? [] : state.toasts,
    }));
  },

  clearSession: () => {
    if (typeof window !== 'undefined') {
      writeStorage(window.sessionStorage, SESSION_KEY, null);
      writeStorage(window.localStorage, SESSION_KEY, null);
    }
    set({ token: null, user: null, activeShift: null, toasts: [] });
  },

  setStore: (store) => set({ store }),
  setActiveShift: (activeShift) => set({ activeShift }),

  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, THEME_KEY, theme);
    }
    const resolvedTheme = applyThemeToDom(theme);
    set({ theme, resolvedTheme });
  },

  setColorTheme: (colorTheme) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, COLOR_THEME_KEY, colorTheme);
    }
    applyColorThemeToDom(colorTheme);
    set({ colorTheme });
  },

  syncSystemTheme: () => {
    const current = get().theme;
    const resolvedTheme = applyThemeToDom(current);
    set({ resolvedTheme });
  },

  setSidebarCollapsed: (collapsed) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, SIDEBAR_KEY, String(collapsed));
    }
    set({ sidebarCollapsed: collapsed });
  },

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed;
    get().setSidebarCollapsed(next);
  },

  addToast: ({ title, description, tone = 'info', durationMs = 4200 }) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-4), { id, title, description, tone }],
    }));
    if (durationMs > 0) {
      setTimeout(() => {
        get().dismissToast(id);
      }, durationMs);
    }
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),

  setDevicePairing: (token, device) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, DEVICE_KEY, JSON.stringify({ token, device }));
      writeStorage(window.sessionStorage, MOBILE_STAFF_KEY, null);
      writeStorage(window.sessionStorage, SESSION_KEY, null);
      writeStorage(window.localStorage, SESSION_KEY, null);
    }
    set({
      deviceToken: token,
      deviceInfo: device,
      mobileStaffToken: null,
      mobileStaffUser: null,
      token: null,
      user: null,
    });
  },

  updateDeviceInfo: (device) => {
    const token = get().deviceToken;
    if (typeof window !== 'undefined' && token) {
      writeStorage(window.localStorage, DEVICE_KEY, JSON.stringify({ token, device }));
    }
    set({ deviceInfo: device });
  },

  clearDevicePairing: () => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, DEVICE_KEY, null);
      writeStorage(window.sessionStorage, MOBILE_STAFF_KEY, null);
    }
    set({
      deviceToken: null,
      deviceInfo: null,
      mobileStaffToken: null,
      mobileStaffUser: null,
    });
  },

  setMobileStaff: (token, user) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.sessionStorage, MOBILE_STAFF_KEY, JSON.stringify({ token, user }));
    }
    set({ mobileStaffToken: token, mobileStaffUser: user });
  },

  clearMobileStaff: () => {
    if (typeof window !== 'undefined') {
      writeStorage(window.sessionStorage, MOBILE_STAFF_KEY, null);
    }
    set({ mobileStaffToken: null, mobileStaffUser: null });
  },

  setApiPort: (apiPort) => {
    if (apiPort > 0 && apiPort <= 65535) set({ apiPort });
  },

  setStartupNotice: (startupNotice) => set({ startupNotice }),

  setWsConnected: (wsConnected) => set({ wsConnected }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setPosDraft: (updater) =>
    set((state) => {
      const next =
        typeof updater === 'function' ? updater(state.posDraft) : { ...state.posDraft, ...updater };
      persistPosDraft(next);
      return { posDraft: next };
    }),
  resetPosDraft: (defaultApplyTax) =>
    set(() => {
      const next: PosDraftState = {
        ...emptyPosDraft(),
        applyTax: typeof defaultApplyTax === 'boolean' ? defaultApplyTax : null,
      };
      persistPosDraft(next);
      return { posDraft: next };
    }),
}));
