const rupiahFormatter = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

const numberFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 3,
});

const integerFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

const dateFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const timeFormatter = new Intl.DateTimeFormat('id-ID', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatRupiah(value: number | null | undefined, withSymbol = true): string {
  const num = Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
  if (!withSymbol) return integerFormatter.format(num);
  return rupiahFormatter.format(num).replace(/\u00a0/g, ' ');
}

export function formatRupiahCompact(value: number | null | undefined): string {
  const num = Number.isFinite(Number(value)) ? Number(value) : 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}Rp ${(abs / 1_000_000_000).toFixed(1).replace('.', ',')} M`;
  if (abs >= 1_000_000) return `${sign}Rp ${(abs / 1_000_000).toFixed(1).replace('.', ',')} jt`;
  if (abs >= 1_000) return `${sign}Rp ${(abs / 1_000).toFixed(0)} rb`;
  return formatRupiah(num);
}

export function formatNumber(value: number | null | undefined, maxDecimals = 3): string {
  const num = Number.isFinite(Number(value)) ? Number(value) : 0;
  if (maxDecimals === 3) return numberFormatter.format(num);
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: maxDecimals }).format(num);
}

export function formatBytes(bytes: number | null | undefined): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1).replace('.', ',')} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}

function parseDateSafe(input: string | Date | number | null | undefined): Date | null {
  if (!input) return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const normalized = input.includes('T') || input.includes('Z') ? input : input.replace(' ', 'T');
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDateIndo(input: string | Date | number | null | undefined): string {
  const d = parseDateSafe(input);
  if (!d) return typeof input === 'string' && input ? input : '-';
  return dateFormatter.format(d);
}

export function formatDateTimeIndo(input: string | Date | number | null | undefined): string {
  const d = parseDateSafe(input);
  if (!d) return typeof input === 'string' && input ? input : '-';
  return dateTimeFormatter.format(d).replace(/\./g, ':');
}

export function formatTimeIndo(input: string | Date | number | null | undefined): string {
  const d = parseDateSafe(input);
  if (!d) return '-';
  return timeFormatter.format(d).replace(/\./g, ':');
}

export function formatRelativeIndo(input: string | Date | number | null | undefined): string {
  const d = parseDateSafe(input);
  if (!d) return '-';
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 15) return 'Baru saja';
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} hari lalu`;
  return formatDateIndo(d);
}

export function toIsoDateInput(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysUntil(dateStr: string | null | undefined): number | null {
  const d = parseDateSafe(dateStr);
  if (!d) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

const ONES = [
  '',
  'satu',
  'dua',
  'tiga',
  'empat',
  'lima',
  'enam',
  'tujuh',
  'delapan',
  'sembilan',
  'sepuluh',
  'sebelas',
];

function terbilangRaw(n: number): string {
  if (n < 12) return ONES[n] ?? '';
  if (n < 20) return `${terbilangRaw(n - 10)} belas`;
  if (n < 100) return `${terbilangRaw(Math.floor(n / 10))} puluh ${terbilangRaw(n % 10)}`.trim();
  if (n < 200) return `seratus ${terbilangRaw(n - 100)}`.trim();
  if (n < 1000) return `${terbilangRaw(Math.floor(n / 100))} ratus ${terbilangRaw(n % 100)}`.trim();
  if (n < 2000) return `seribu ${terbilangRaw(n - 1000)}`.trim();
  if (n < 1_000_000) return `${terbilangRaw(Math.floor(n / 1000))} ribu ${terbilangRaw(n % 1000)}`.trim();
  if (n < 1_000_000_000) return `${terbilangRaw(Math.floor(n / 1_000_000))} juta ${terbilangRaw(n % 1_000_000)}`.trim();
  if (n < 1_000_000_000_000) {
    return `${terbilangRaw(Math.floor(n / 1_000_000_000))} miliar ${terbilangRaw(n % 1_000_000_000)}`.trim();
  }
  return `${terbilangRaw(Math.floor(n / 1_000_000_000_000))} triliun ${terbilangRaw(n % 1_000_000_000_000)}`.trim();
}

export function terbilang(amount: number | null | undefined): string {
  const n = Math.round(Number(amount) || 0);
  if (n === 0) return 'Nol rupiah';
  const negative = n < 0;
  const words = terbilangRaw(Math.abs(n)).replace(/\s+/g, ' ').trim();
  const sentence = `${negative ? 'minus ' : ''}${words} rupiah`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

export function playBeep(kind: 'scan' | 'success' | 'error' | 'click' = 'scan'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const playTone = (freq: number, start: number, duration: number, gainPeak: number, type: OscillatorType = 'sine') => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    };

    if (kind === 'scan') {
      playTone(1320, now, 0.09, 0.14, 'triangle');
    } else if (kind === 'success') {
      playTone(880, now, 0.08, 0.1, 'sine');
      playTone(1318.5, now + 0.085, 0.14, 0.12, 'sine');
    } else if (kind === 'error') {
      playTone(260, now, 0.14, 0.14, 'sawtooth');
      playTone(190, now + 0.14, 0.18, 0.12, 'sawtooth');
    } else {
      playTone(620, now, 0.04, 0.06, 'sine');
    }
  } catch {
    // Ignore audio errors on restricted devices
  }
}

export function generateEan13(): string {
  // Prefix 200-299 reserved for internal store barcodes
  const digits: number[] = [2, 0, 0];
  for (let i = 0; i < 9; i += 1) {
    digits.push(Math.floor(Math.random() * 10));
  }
  const sum = digits.reduce((acc, d, idx) => acc + d * (idx % 2 === 0 ? 1 : 3), 0);
  const check = (10 - (sum % 10)) % 10;
  digits.push(check);
  return digits.join('');
}

export function generateSku(prefix = 'TL'): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'TL';
  const num = Math.floor(10000 + Math.random() * 90000);
  return `${cleanPrefix}-${num}`;
}

export function parseCurrencyInput(raw: string): number {
  const digits = raw.replace(/[^\d-]/g, '');
  const n = Number(digits);
  return Number.isFinite(n) ? n : 0;
}

export function paymentMethodLabel(method: string | undefined): string {
  switch ((method ?? '').toUpperCase()) {
    case 'CASH':
      return 'Tunai';
    case 'QRIS':
      return 'QRIS';
    case 'TRANSFER':
      return 'Transfer';
    case 'DEBT':
      return 'Kasbon';
    default:
      return method || '-';
  }
}

export function roleLabel(role: string | undefined): string {
  switch ((role || '').toUpperCase()) {
    case 'OWNER':
      return 'Pemilik';
    case 'MANAGER':
      return 'Manajer';
    case 'CASHIER':
      return 'Kasir';
    default:
      return role || 'Staf';
  }
}

export function permissionLabel(perm: string): string {
  switch (perm) {
    case 'scanner_only':
      return 'Scanner Kasir';
    case 'stock_view':
      return 'Cek Stok';
    case 'stock_opname':
      return 'Stock Opname';
    case 'mobile_pos':
      return 'Kasir Mobile';
    case 'customer_display':
      return 'Layar Pembeli';
    default:
      return perm;
  }
}

/**
 * Normalizes Indonesian phone numbers to international WhatsApp format (628...).
 * Returns empty string if input has no usable digits.
 */
export function normalizeWaPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  let digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0062')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith('8') && digits.length >= 8 && digits.length <= 13) digits = `62${digits}`;
  return digits;
}

/**
 * Builds a https://wa.me share link for receipts or kasbon reminders.
 * If phone is empty, opens WhatsApp contact picker with prefilled text.
 */
export function buildWaShareUrl(phone: string | null | undefined, text: string): string {
  const normalized = normalizeWaPhone(phone);
  const encoded = encodeURIComponent(text);
  return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

