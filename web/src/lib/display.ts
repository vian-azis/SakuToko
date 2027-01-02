export const DISPLAY_CHANNEL_NAME = 'sakutoko-display';
const DISPLAY_STORAGE_KEY = 'sakutoko-display-snapshot';

export const PAID_SNAPSHOT_TTL_MS = 15_000;
export const CART_SNAPSHOT_TTL_MS = 30 * 60_000;

export type CustomerDisplayMode = 'idle' | 'cart' | 'paid';

export interface CustomerDisplayItem {
  name: string;
  unit_name: string;
  qty: number;
  unit_price: number;
  discount_amount?: number;
  line_total: number;
  tier_applied?: string | null;
}

export interface CustomerDisplayBankAccount {
  id: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  notes?: string;
  is_default: boolean;
}

export interface CustomerDisplayActivePayment {
  method: 'CASH' | 'TRANSFER' | 'QRIS' | 'DEBT';
  bankAccountId?: string | null;
  payableAmount: number;
}

export interface CustomerDisplaySnapshot {
  mode: CustomerDisplayMode;
  store_name?: string;
  store_tagline?: string;
  storeTagline?: string;
  store_logo_path?: string | null;
  logoPath?: string | null;
  promo_text?: string;
  qris_text?: string;
  qrisText?: string | null;
  qrisImagePath?: string | null;
  bankAccounts?: CustomerDisplayBankAccount[];
  activePayment?: CustomerDisplayActivePayment | null;
  cashier_name?: string;
  customer_name?: string | null;
  customer_points?: number | null;
  items: CustomerDisplayItem[];
  subtotal: number;
  discount_total: number;
  tax_amount: number;
  grand_total: number;
  paid_total?: number;
  change_amount?: number;
  invoice_no?: string;
  updated_at: string;
}

export function createIdleDisplaySnapshot(overrides: Partial<CustomerDisplaySnapshot> = {}): CustomerDisplaySnapshot {
  return {
    mode: 'idle',
    items: [],
    subtotal: 0,
    discount_total: 0,
    tax_amount: 0,
    grand_total: 0,
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

let cachedChannel: BroadcastChannel | null = null;

function getDisplayChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!cachedChannel) {
    try {
      cachedChannel = new BroadcastChannel(DISPLAY_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return cachedChannel;
}

/**
 * Broadcasts the current POS cart/payment state to any open Customer Display window/tab.
 * Writes both to BroadcastChannel (instant same-origin) and localStorage (hydration + fallback).
 */
export function publishCustomerDisplay(snapshot: CustomerDisplaySnapshot): void {
  const payload: CustomerDisplaySnapshot = {
    ...snapshot,
    updated_at: snapshot.updated_at || new Date().toISOString(),
  };

  try {
    getDisplayChannel()?.postMessage(payload);
  } catch {
    // Ignore channel errors on restricted webviews
  }

  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DISPLAY_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function isCustomerDisplaySnapshotFresh(
  snapshot: CustomerDisplaySnapshot,
  nowMs = Date.now(),
): boolean {
  if (snapshot.mode === 'idle') return true;
  const updatedMs = Date.parse(snapshot.updated_at);
  if (!Number.isFinite(updatedMs)) return false;
  const ageMs = nowMs - updatedMs;
  if (snapshot.mode === 'paid') {
    return ageMs <= PAID_SNAPSHOT_TTL_MS;
  }
  if (snapshot.mode === 'cart') {
    return ageMs <= CART_SNAPSHOT_TTL_MS;
  }
  return true;
}

export function readLastCustomerDisplaySnapshot(): CustomerDisplaySnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DISPLAY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CustomerDisplaySnapshot;
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray(parsed.items) &&
      isCustomerDisplaySnapshotFresh(parsed)
    ) {
      return parsed;
    }
  } catch {
    // Ignore malformed snapshot
  }
  return null;
}

export function subscribeCustomerDisplay(
  onSnapshot: (snapshot: CustomerDisplaySnapshot) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(DISPLAY_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<CustomerDisplaySnapshot>) => {
        const data = event.data;
        if (data && typeof data === 'object' && Array.isArray(data.items)) {
          onSnapshot(data);
        }
      };
    } catch {
      channel = null;
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== DISPLAY_STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as CustomerDisplaySnapshot;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) {
        onSnapshot(parsed);
      }
    } catch {
      // Ignore malformed cross-tab update
    }
  };

  window.addEventListener('storage', onStorage);

  return () => {
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}
