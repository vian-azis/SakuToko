import { Keyboard } from 'lucide-react';
import { Dialog } from '../ui';

export interface ShortcutItem {
  keys: string;
  description: string;
}

export const GLOBAL_SHORTCUTS: ShortcutItem[] = [
  { keys: 'F1', description: 'Buka / tutup panduan pintasan keyboard' },
  { keys: 'F2', description: 'Fokus kolom pencarian / scan barcode (di Kasir & Produk)' },
  { keys: 'F4', description: 'Tahan / parkir transaksi aktif (di Kasir POS)' },
  { keys: 'F6', description: 'Panggil daftar transaksi yang ditahan (di Kasir POS)' },
  { keys: 'F8', description: 'Buka layar pembayaran / checkout (di Kasir POS)' },
  { keys: 'F9', description: 'Cetak ulang struk transaksi terakhir (di Kasir POS)' },
  { keys: 'Enter', description: 'Tambah item hasil scan barcode / konfirmasi aksi' },
  { keys: 'Esc', description: 'Tutup modal, dialog, atau batalkan pencarian' },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Pintasan Keyboard TokoLoka"
      description="Operasikan kasir lebih cepat tanpa menyentuh mouse"
      size="sm"
    >
      <div className="flex flex-col divide-y divide-[var(--border)]">
        {GLOBAL_SHORTCUTS.map((item) => (
          <div key={item.keys} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-sm text-[var(--ink)]">{item.description}</span>
            <kbd className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-2.5 py-1 font-mono text-xs font-bold text-[var(--ink)] shadow-xs">
              <Keyboard className="h-3 w-3 text-[var(--brand)]" aria-hidden="true" />
              {item.keys}
            </kbd>
          </div>
        ))}
      </div>
      <p className="mt-4 rounded-xl bg-[var(--brand-soft)] px-3.5 py-2.5 text-xs text-[var(--brand)] leading-relaxed">
        <strong>Tips Scanner USB/Bluetooth:</strong> Anda bisa langsung menembak barcode kapan saja
        di halaman Kasir POS meskipun kursor tidak berada di kolom pencarian.
      </p>
    </Dialog>
  );
}
