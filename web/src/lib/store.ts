import { create } from 'zustand';
import type { CashierShift, PairedDevice, StoreProfile, User } from '../types';
import type { ToastMessage, ToastTone } from '../components/ui/Feedback';

export type ThemePreference = 'light' | 'dark' | 'system';

const SESSION_KEY = 'tokoloka-session';
const THEME_KEY = 'tokoloka-theme';
const SIDEBAR_KEY = 'tokoloka-sidebar-collapsed';
const DEVICE_KEY = 'tokoloka-device-token';

function readStorage(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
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

function loadInitialTheme(): ThemePreference {
  const raw = readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, THEME_KEY);
  return raw === 'light' || raw === 'dark' ? raw : 'system';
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
  sidebarCollapsed: boolean;
  toasts: ToastMessage[];
  deviceToken: string | null;
  deviceInfo: PairedDevice | null;
  wsConnected: boolean;
  shortcutsOpen: boolean;

  setSession: (token: string, user: User, remember?: boolean) => void;
  clearSession: () => void;
  setStore: (store: StoreProfile | null) => void;
  setActiveShift: (shift: CashierShift | null) => void;
  setTheme: (theme: ThemePreference) => void;
  syncSystemTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  addToast: (input: ToastInput) => void;
  dismissToast: (id: string) => void;
  setDevicePairing: (token: string, device: PairedDevice | null) => void;
  clearDevicePairing: () => void;
  setWsConnected: (connected: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
}

const initialSession = loadInitialSession();
const initialTheme = loadInitialTheme();
const initialDevice = loadInitialDevice();
const initialCollapsed =
  readStorage(typeof window !== 'undefined' ? window.localStorage : undefined, SIDEBAR_KEY) === 'true';

export const useAppStore = create<AppState>((set, get) => ({
  token: initialSession.token,
  user: initialSession.user,
  store: null,
  activeShift: null,
  theme: initialTheme,
  resolvedTheme: resolveTheme(initialTheme),
  sidebarCollapsed: initialCollapsed,
  toasts: [],
  deviceToken: initialDevice.deviceToken,
  deviceInfo: initialDevice.deviceInfo,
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
      writeStorage(window.localStorage, THEME_KEY, theme === 'system' ? null : theme);
    }
    const resolvedTheme = applyThemeToDom(theme);
    set({ theme, resolvedTheme });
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
    }
    set({ deviceToken: null, deviceInfo: null });
  },

  setWsConnected: (wsConnected) => set({ wsConnected }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
}));
