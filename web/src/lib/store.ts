import { create } from 'zustand';
import type { CashierShift, ColorThemeId, PairedDevice, StoreProfile, User } from '../types';
import type { ToastMessage, ToastTone } from '../components/ui/Feedback';

export type ThemePreference = 'light' | 'dark' | 'system';

const SESSION_KEY = 'sakutoko-session';
const THEME_KEY = 'sakutoko-theme';
const COLOR_THEME_KEY = 'sakutoko-color-theme';
const SIDEBAR_KEY = 'sakutoko-sidebar-collapsed';
const DEVICE_KEY = 'sakutoko-device-token';
const MOBILE_STAFF_KEY = 'sakutoko-mobile-staff';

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
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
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
  setDevicePairing: (token: string, device: PairedDevice | null) => void;
  clearDevicePairing: () => void;
  setMobileStaff: (token: string, user: User) => void;
  clearMobileStaff: () => void;
  setApiPort: (port: number) => void;
  setStartupNotice: (notice: string | null) => void;
  setWsConnected: (connected: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
}

const initialSession = loadInitialSession();
const initialTheme = loadInitialTheme();
const initialColorTheme = loadInitialColorTheme();
const initialDevice = loadInitialDevice();
const initialMobileStaff = loadInitialMobileStaff();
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

  setSession: (token, user, remember = true) => {
    const payload = JSON.stringify({ token, user });
    if (remember) {
      writeStorage(window.localStorage, SESSION_KEY, payload);
      writeStorage(window.sessionStorage, SESSION_KEY, payload);
    } else {
      writeStorage(window.sessionStorage, SESSION_KEY, payload);
      writeStorage(window.localStorage, SESSION_KEY, null);
    }
    set({ token, user });
  },

  clearSession: () => {
    if (typeof window !== 'undefined') {
      writeStorage(window.sessionStorage, SESSION_KEY, null);
      writeStorage(window.localStorage, SESSION_KEY, null);
    }
    set({ token: null, user: null, activeShift: null });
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

  setDevicePairing: (token, device) => {
    if (typeof window !== 'undefined') {
      writeStorage(window.localStorage, DEVICE_KEY, JSON.stringify({ token, device }));
    }
    set({ deviceToken: token, deviceInfo: device });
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
}));
