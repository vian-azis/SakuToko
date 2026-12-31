import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Info,
  LogOut,
  MapPin,
  Minus,
  Package,
  Plus,
  RefreshCw,
  ScanBarcode,
  Search,
  ShoppingCart,
  Smartphone,
  Trash2,
  Wifi,
  AlertTriangle,
  Calendar,
} from 'lucide-react';
import { api, ApiError, resolveMediaUrl, useRealtimeEvents } from '../lib/api';
import {
  daysUntil,
  formatDateIndo,
  formatNumber,
  formatRupiah,
  formatTimeIndo,
  permissionLabel,
  playBeep,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  PaymentMethod,
  Product,
  ProductDetail,
  RealtimeEvent,
  SaleDetail,
  StockOpname,
} from '../types';
import { Badge, BrandLogo, Button, Card, EmptyState, Input, Select, ThemeToggle } from '../components/ui';

type MobileMode = 'scan' | 'stock' | 'opname' | 'pos';

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<NativeBarcodeResult[]>;
}

type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => NativeBarcodeDetector;

interface TorchCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
}

interface TorchConstraints extends MediaTrackConstraintSet {
  torch?: boolean;
}

interface RecentScan {
  id: string;
  barcode: string;
  productName: string | null;
  price: number | null;
  stock: number | null;
  unit: string | null;
  ts: string;
  ok: boolean;
}

interface MobileCartLine {
  product: Product;
  qty: number;
}

function detectDeviceName(): string {
  if (typeof navigator === 'undefined') return 'HP Kasir WiFi';
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone Toko';
  if (/iPad/i.test(ua)) return 'iPad Toko';
  if (/Android/i.test(ua)) return 'HP Android Toko';
  return 'Perangkat WiFi';
}

function extractPairingCodeFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const searchParams = new URLSearchParams(window.location.search);
  const direct = searchParams.get('code');
  if (direct) return direct.replace(/\D/g, '').slice(0, 6);
  const hash = window.location.hash;
  if (hash.includes('?')) {
    const hashParams = new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
    const fromHash = hashParams.get('code');
    if (fromHash) return fromHash.replace(/\D/g, '').slice(0, 6);
  }
  return '';
}

function clearCodeFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('code');
    window.history.replaceState({}, '', url.pathname + url.search + (url.hash.includes('?') ? url.hash.slice(0, url.hash.indexOf('?')) : url.hash));
  } catch {
    // Ignore history API restriction
  }
}

interface ScannerWidgetProps {
  onDetected: (barcode: string) => void;
  paused?: boolean;
}

function BarcodeScannerWidget({ onDetected, paused = false }: ScannerWidgetProps) {
  const addToast = useAppStore((s) => s.addToast);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const html5ScannerRef = useRef<{ stop: () => Promise<void>; clear: () => void } | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const hasMediaDevices =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [engineLabel, setEngineLabel] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [showFlagsTip, setShowFlagsTip] = useState(false);

  const emitBarcode = useCallback(
    (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      const now = Date.now();
      if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1800) {
        return;
      }
      lastScanRef.current = { code, at: now };
      playBeep('scan');
      try {
        navigator.vibrate?.(65);
      } catch {
        // Ignore vibrate unavailable
      }
      onDetected(code);
    },
    [onDetected],
  );

  const stopCamera = useCallback(async () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (html5ScannerRef.current) {
      try {
        await html5ScannerRef.current.stop();
        html5ScannerRef.current.clear();
      } catch {
        // Ignore stop errors
      }
      html5ScannerRef.current = null;
    }
    setCameraActive(false);
    setTorchSupported(false);
    setTorchOn(false);
  }, []);

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, [stopCamera]);

  const startCamera = async () => {
    setCameraError(null);
    if (!hasMediaDevices) {
      setCameraError('Browser memblokir kamera live pada koneksi HTTP lokal. Gunakan Foto Barcode atau Input Manual di bawah.');
      return;
    }

    const DetectorCtor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;

    // Prefer fast native BarcodeDetector when available
    if (DetectorCtor) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as TorchCapabilities;
          setTorchSupported(Boolean(caps.torch));
        }

        const detector = new DetectorCtor({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
        });
        setEngineLabel('BarcodeDetector Native');
        setCameraActive(true);

        let busy = false;
        const scanLoop = () => {
          if (!streamRef.current) return;
          if (!paused && !busy && videoRef.current && videoRef.current.readyState >= 2) {
            busy = true;
            detector
              .detect(videoRef.current)
              .then((results) => {
                const value = results[0]?.rawValue;
                if (value) emitBarcode(value);
              })
              .catch(() => undefined)
              .finally(() => {
                busy = false;
              });
          }
          rafRef.current = requestAnimationFrame(scanLoop);
        };
        rafRef.current = requestAnimationFrame(scanLoop);
        return;
      } catch (err) {
        await stopCamera();
        const message = err instanceof Error ? err.message : 'Tidak dapat mengakses kamera.';
        setCameraError(`Kamera gagal dibuka: ${message}`);
        return;
      }
    }

    // Fallback to html5-qrcode library
    try {
      const { Html5Qrcode } = await import('html5-qrcode');
      const regionId = 'tl-html5-qrcode-region';
      const qr = new Html5Qrcode(regionId);
      html5ScannerRef.current = qr;
      setEngineLabel('html5-qrcode');
      setCameraActive(true);
      await qr.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 140 } },
        (decodedText) => {
          if (!paused) emitBarcode(decodedText);
        },
        () => undefined,
      );
    } catch (err) {
      await stopCamera();
      const message = err instanceof Error ? err.message : 'Izin kamera ditolak atau tidak tersedia.';
      setCameraError(`Kamera fallback gagal: ${message}`);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as TorchConstraints] });
      setTorchOn(next);
    } catch {
      addToast({ title: 'Senter tidak didukung di perangkat ini', tone: 'warning' });
    }
  };

  const handlePhotoCapture = async (file: File | null | undefined) => {
    if (!file) return;
    setPhotoBusy(true);
    try {
      const { Html5Qrcode } = await import('html5-qrcode');
      const tempId = 'tl-photo-decoder-tmp';
      let el = document.getElementById(tempId);
      if (!el) {
        el = document.createElement('div');
        el.id = tempId;
        el.style.display = 'none';
        document.body.appendChild(el);
      }
      const scanner = new Html5Qrcode(tempId);
      const decoded = await scanner.scanFile(file, false);
      scanner.clear();
      emitBarcode(decoded);
      addToast({ title: 'Barcode terbaca dari foto!', description: decoded, tone: 'success', durationMs: 2500 });
    } catch {
      playBeep('error');
      addToast({
        title: 'Barcode tidak terdeteksi di foto',
        description: 'Pastikan barcode fokus, cukup cahaya, dan tidak terpotong.',
        tone: 'warning',
      });
    } finally {
      setPhotoBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    emitBarcode(manualCode);
    setManualCode('');
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.10:8787';

  return (
    <div className="space-y-3">
      {/* Camera Viewport */}
      <div className="relative overflow-hidden rounded-2xl border border-[var(--border)] bg-[#071412] text-white">
        <video
          ref={videoRef}
          muted
          playsInline
          className={`h-56 w-full object-cover ${cameraActive && engineLabel === 'BarcodeDetector Native' ? 'block' : 'hidden'}`}
        />
        <div
          id="tl-html5-qrcode-region"
          className={`w-full ${cameraActive && engineLabel === 'html5-qrcode' ? 'block min-h-[224px]' : 'hidden'}`}
        />
        <div id="tl-photo-decoder-tmp" className="hidden" />

        {cameraActive && engineLabel === 'BarcodeDetector Native' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-28 w-64 rounded-xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
              <div className="mt-14 h-0.5 w-full bg-teal-400/80 animate-pulse" />
            </div>
          </div>
        )}

        {!cameraActive && (
          <div className="flex min-h-[176px] flex-col items-center justify-center gap-3 p-5 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-500/20 text-teal-300">
              {hasMediaDevices ? <Camera className="h-6 w-6" /> : <CameraOff className="h-6 w-6" />}
            </div>
            {hasMediaDevices ? (
              <p className="text-xs text-slate-300 max-w-xs">
                Tekan <strong>Aktifkan Kamera</strong> untuk memindai barcode produk secara langsung.
              </p>
            ) : (
              <p className="text-xs text-amber-200 max-w-xs leading-relaxed">
                Kamera live diblokir browser pada alamat <strong>HTTP LAN</strong>. Tenang — gunakan tombol{' '}
                <strong>Foto Barcode</strong> atau <strong>Input Manual</strong> di bawah!
              </p>
            )}
          </div>
        )}

        {cameraActive && (
          <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
            <span className="rounded-full bg-black/60 px-2.5 py-1 text-[10px] font-semibold text-teal-200 backdrop-blur-xs">
              ● Live • {engineLabel}
            </span>
            <div className="flex items-center gap-1.5">
              {torchSupported && (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  aria-label={torchOn ? 'Matikan senter' : 'Nyalakan senter'}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-xs cursor-pointer"
                >
                  {torchOn ? <FlashlightOff className="h-4.5 w-4.5" /> : <Flashlight className="h-4.5 w-4.5" />}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {cameraError && (
        <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3 text-xs text-[var(--ink)] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" aria-hidden="true" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Primary Camera & Photo Buttons */}
      <div className="grid grid-cols-2 gap-2.5">
        {cameraActive ? (
          <Button
            variant="danger"
            size="lg"
            className="min-h-12"
            leftIcon={<CameraOff className="h-5 w-5" aria-hidden="true" />}
            onClick={() => void stopCamera()}
          >
            Stop Kamera
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="min-h-12"
            disabled={!hasMediaDevices}
            leftIcon={<Camera className="h-5 w-5" aria-hidden="true" />}
            onClick={() => void startCamera()}
          >
            Kamera Live
          </Button>
        )}

        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={(e) => void handlePhotoCapture(e.target.files?.[0])}
        />
        <Button
          variant="outline"
          size="lg"
          className="min-h-12"
          loading={photoBusy}
          leftIcon={<ImageUp className="h-5 w-5" aria-hidden="true" />}
          onClick={() => photoInputRef.current?.click()}
        >
          Foto Barcode
        </Button>
      </div>

      {/* Manual Barcode Input */}
      <form onSubmit={handleManualSubmit} className="flex gap-2">
        <Input
          placeholder="Ketik barcode / SKU manual..."
          inputMode="text"
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          wrapperClassName="flex-1"
          className="min-h-12 text-base"
          leftAddon={<ScanBarcode className="h-4 w-4" aria-hidden="true" />}
        />
        <Button type="submit" variant="success" size="lg" className="min-h-12 px-5">
          Kirim
        </Button>
      </form>

      {/* Expandable Chrome HTTP Flag Tip */}
      {!hasMediaDevices && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3 text-xs">
          <button
            type="button"
            onClick={() => setShowFlagsTip((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left font-semibold text-[var(--ink)] cursor-pointer min-h-8"
          >
            <span className="inline-flex items-center gap-1.5">
              <Info className="h-4 w-4 text-[var(--info)] shrink-0" aria-hidden="true" />
              Ingin kamera live aktif terus di Chrome Android?
            </span>
            <span className="text-[var(--brand)]">{showFlagsTip ? 'Tutup' : 'Lihat Tips'}</span>
          </button>
          {showFlagsTip && (
            <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5 text-[var(--ink-muted)] leading-relaxed">
              <p>1. Buka tab baru di Chrome, kunjungi: <code className="rounded bg-[var(--surface)] px-1 py-0.5 text-[var(--ink)] [overflow-wrap:anywhere]">chrome://flags/#unsafely-treat-insecure-origin-as-secure</code></p>
              <p>2. Tambahkan alamat di bawah, pilih <strong>Enabled</strong>, lalu klik <strong>Relaunch</strong>.</p>
              <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] border border-[var(--border)] px-2.5 py-1.5">
                <code className="font-mono text-[11px] text-[var(--brand)] [overflow-wrap:anywhere]">{originUrl}</code>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(originUrl).catch(() => undefined);
                    addToast({ title: 'Alamat disalin', tone: 'success', durationMs: 1800 });
                  }}
                  aria-label="Salin alamat server"
                  className="p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function MobileCompanionPage() {
  const deviceToken = useAppStore((s) => s.deviceToken);
  const deviceInfo = useAppStore((s) => s.deviceInfo);
  const store = useAppStore((s) => s.store);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const setDevicePairing = useAppStore((s) => s.setDevicePairing);
  const clearDevicePairing = useAppStore((s) => s.clearDevicePairing);
  const addToast = useAppStore((s) => s.addToast);

  // Pairing State
  const [pairingCode, setPairingCode] = useState(() => extractPairingCodeFromUrl());
  const [deviceName, setDeviceName] = useState(() => detectDeviceName());
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const autoAttemptedRef = useRef(false);

  const permissions = useMemo(() => deviceInfo?.permissions ?? [], [deviceInfo]);
  const canScan = permissions.includes('scanner_only') || permissions.includes('mobile_pos');
  const canViewStock = permissions.includes('stock_view') || permissions.includes('mobile_pos');
  const canOpname = permissions.includes('stock_opname');
  const canPos = permissions.includes('mobile_pos');

  const defaultMode: MobileMode = useMemo(() => {
    if (canScan) return 'scan';
    if (canViewStock) return 'stock';
    if (canOpname) return 'opname';
    if (canPos) return 'pos';
    return 'scan';
  }, [canScan, canViewStock, canOpname, canPos]);

  const [mode, setMode] = useState<MobileMode>(defaultMode);
  useEffect(() => {
    setMode(defaultMode);
  }, [defaultMode]);

  // Mode 1: Scan Kasir
  const [recentScans, setRecentScans] = useState<RecentScan[]>([]);
  const [scanSending, setScanSending] = useState(false);

  // Mode 2: Cek Stok
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResults, setLookupResults] = useState<Product[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ProductDetail | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);

  // Mode 3: Opname
  const [opnames, setOpnames] = useState<StockOpname[]>([]);
  const [selectedOpnameId, setSelectedOpnameId] = useState('');
  const [opnameProduct, setOpnameProduct] = useState<ProductDetail | null>(null);
  const [opnameQty, setOpnameQty] = useState('0');
  const [opnameNote, setOpnameNote] = useState('');
  const [opnameSaving, setOpnameSaving] = useState(false);
  const [opnameHistory, setOpnameHistory] = useState<{ name: string; qty: number; unit: string; ts: string }[]>([]);

  // Mode 4: Kasir Mini
  const [posQuery, setPosQuery] = useState('');
  const [posResults, setPosResults] = useState<Product[]>([]);
  const [cart, setCart] = useState<MobileCartLine[]>([]);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [cashReceived, setCashReceived] = useState('');
  const [checkingOut, setCheckingOut] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<SaleDetail | null>(null);

  const handleExchangePairing = useCallback(
    async (codeToUse: string) => {
      const clean = codeToUse.replace(/\D/g, '').slice(0, 6);
      if (clean.length !== 6) {
        setPairingError('Masukkan 6 digit kode pairing dari layar komputer.');
        return;
      }
      setPairingBusy(true);
      setPairingError(null);
      try {
        const res = await api.mobile.exchangePairing({
          pairing_code: clean,
          device_name: deviceName.trim() || detectDeviceName(),
        });
        setDevicePairing(res.token, res.device);
        clearCodeFromUrl();
        playBeep('success');
        addToast({
          title: 'HP Berhasil Terhubung!',
          description: res.store_name ? `Tersambung ke ${res.store_name}` : 'Siap digunakan.',
          tone: 'success',
        });
      } catch (err) {
        playBeep('error');
        setPairingError(
          err instanceof ApiError
            ? err.message
            : 'Kode pairing tidak valid atau sudah kedaluwarsa. Buat QR baru di komputer.',
        );
      } finally {
        setPairingBusy(false);
      }
    },
    [deviceName, setDevicePairing, addToast],
  );

  // Auto-pair if URL contains ?code=XXXXXX
  useEffect(() => {
    if (deviceToken || autoAttemptedRef.current) return;
    const urlCode = extractPairingCodeFromUrl();
    if (urlCode.length === 6) {
      autoAttemptedRef.current = true;
      setPairingCode(urlCode);
      void handleExchangePairing(urlCode);
    }
  }, [deviceToken, handleExchangePairing]);

  // Watch WS for device revocation
  const handleWsEvent = useCallback(
    (ev: RealtimeEvent) => {
      if (ev.event === 'device_revoked' && deviceInfo?.id && ev.device_id === deviceInfo.id) {
        clearDevicePairing();
        playBeep('error');
        setPairingError('Akses perangkat ini telah dicabut dari komputer kasir.');
        addToast({ title: 'Koneksi dicabut oleh komputer', tone: 'error' });
      }
    },
    [deviceInfo?.id, clearDevicePairing, addToast],
  );

  useRealtimeEvents(handleWsEvent, { enabled: Boolean(deviceToken), preferDeviceToken: true });

  // Load DRAFT opnames when entering opname tab
  useEffect(() => {
    if (!deviceToken || mode !== 'opname' || !canOpname) return;
    api.inventory
      .listOpnames('DRAFT')
      .then((list) => {
        setOpnames(list);
        if (list.length > 0 && !selectedOpnameId) {
          setSelectedOpnameId(list[0].id);
        }
      })
      .catch(() => undefined);
  }, [deviceToken, mode, canOpname, selectedOpnameId]);

  const handleScanKasir = useCallback(
    async (barcode: string) => {
      setScanSending(true);
      try {
        const res = await api.mobile.scanBarcode({ barcode, mode: 'pos' });
        const product = res.product ?? null;
        setRecentScans((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            barcode,
            productName: product?.name ?? null,
            price: product?.sell_price ?? null,
            stock: product?.stock_qty ?? null,
            unit: product?.base_unit ?? null,
            ts: new Date().toISOString(),
            ok: Boolean(product),
          },
          ...prev.slice(0, 14),
        ]);
        if (product) {
          addToast({ title: product.name, description: `Terkirim ke POS • ${formatRupiah(product.sell_price)}`, tone: 'success', durationMs: 2200 });
        } else {
          addToast({ title: 'Barcode terkirim, produk tidak ditemukan', description: barcode, tone: 'warning', durationMs: 2600 });
        }
      } catch (err) {
        playBeep('error');
        addToast({
          title: 'Gagal mengirim scan',
          description: err instanceof ApiError ? err.message : 'Cek koneksi WiFi.',
          tone: 'error',
        });
      } finally {
        setScanSending(false);
      }
    },
    [addToast],
  );

  const handleLookupBarcode = useCallback(
    async (barcode: string) => {
      setLookupBusy(true);
      try {
        const res = await api.products.lookupBarcode(barcode, true);
        setSelectedDetail(res.product);
      } catch (err) {
        playBeep('error');
        addToast({
          title: 'Produk tidak ditemukan',
          description: err instanceof ApiError ? err.message : barcode,
          tone: 'warning',
        });
      } finally {
        setLookupBusy(false);
      }
    },
    [addToast],
  );

  const handleLookupSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!lookupQuery.trim()) return;
    setLookupBusy(true);
    try {
      const res = await api.products.list({ search: lookupQuery.trim(), page_size: 12 });
      setLookupResults(res.items);
      if (res.items.length === 1) {
        setSelectedDetail(await api.products.get(res.items[0].id));
      }
    } catch (err) {
      addToast({ title: 'Gagal mencari produk', description: err instanceof ApiError ? err.message : 'Error.', tone: 'error' });
    } finally {
      setLookupBusy(false);
    }
  };

  const handleOpnameScan = useCallback(
    async (barcode: string) => {
      try {
        const res = await api.products.lookupBarcode(barcode, true);
        setOpnameProduct(res.product);
        setOpnameQty(String(res.product.stock_qty));
        setOpnameNote('');
      } catch (err) {
        playBeep('error');
        addToast({
          title: 'Barang opname tidak ditemukan',
          description: err instanceof ApiError ? err.message : barcode,
          tone: 'warning',
        });
      }
    },
    [addToast],
  );

  const handleSubmitOpname = async () => {
    if (!selectedOpnameId || !opnameProduct) {
      addToast({ title: 'Pilih sesi opname & scan produk dulu', tone: 'warning' });
      return;
    }
    const qty = Number(opnameQty);
    if (!Number.isFinite(qty) || qty < 0) {
      addToast({ title: 'Jumlah fisik tidak valid', tone: 'warning' });
      return;
    }
    setOpnameSaving(true);
    try {
      await api.inventory.upsertOpnameCount(
        selectedOpnameId,
        { product_id: opnameProduct.id, counted_qty: qty, notes: opnameNote.trim() || undefined },
        true,
      );
      playBeep('success');
      setOpnameHistory((prev) => [
        { name: opnameProduct.name, qty, unit: opnameProduct.base_unit, ts: new Date().toISOString() },
        ...prev.slice(0, 9),
      ]);
      addToast({ title: 'Hitungan opname terkirim!', description: `${opnameProduct.name}: ${qty} ${opnameProduct.base_unit}`, tone: 'success' });
      setOpnameProduct(null);
      setOpnameNote('');
    } catch (err) {
      playBeep('error');
      addToast({ title: 'Gagal menyimpan opname', description: err instanceof ApiError ? err.message : 'Error.', tone: 'error' });
    } finally {
      setOpnameSaving(false);
    }
  };

  const addToCart = (product: Product) => {
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.product.id === product.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { product, qty: 1 }];
    });
    playBeep('click');
  };

  const handlePosBarcode = useCallback(
    async (barcode: string) => {
      try {
        const res = await api.products.lookupBarcode(barcode, true);
        addToCart(res.product);
      } catch {
        playBeep('error');
        addToast({ title: 'Barcode tidak ditemukan', description: barcode, tone: 'warning' });
      }
    },
    [addToast],
  );

  const handlePosSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!posQuery.trim()) return;
    try {
      const res = await api.products.list({ search: posQuery.trim(), page_size: 12 });
      setPosResults(res.items);
    } catch {
      addToast({ title: 'Gagal mencari produk', tone: 'error' });
    }
  };

  const cartTotal = useMemo(() => cart.reduce((s, l) => s + l.product.sell_price * l.qty, 0), [cart]);
  const cashNum = Number(cashReceived.replace(/\D/g, '')) || 0;
  const changeAmount = payMethod === 'CASH' ? Math.max(0, cashNum - cartTotal) : 0;

  const handleMobileCheckout = async () => {
    if (cart.length === 0) return;
    if (payMethod === 'CASH' && cashNum > 0 && cashNum < cartTotal) {
      addToast({ title: 'Uang diterima kurang dari total', tone: 'warning' });
      return;
    }
    setCheckingOut(true);
    try {
      const paidAmount = payMethod === 'CASH' ? (cashNum >= cartTotal ? cashNum : cartTotal) : cartTotal;
      const res = await api.sales.checkout(
        {
          items: cart.map((l) => ({
            product_id: l.product.id,
            unit_name: l.product.base_unit,
            qty: l.qty,
          })),
          payments: [{ method: payMethod, amount: paidAmount }],
        },
        true,
      );
      setLastReceipt(res);
      setCart([]);
      setCashReceived('');
      playBeep('success');
      addToast({ title: 'Transaksi selesai!', description: res.sale.invoice_no, tone: 'success' });
    } catch (err) {
      playBeep('error');
      addToast({
        title: 'Gagal memproses transaksi',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setCheckingOut(false);
    }
  };

  // --- PAIRING SCREEN ---
  if (!deviceToken) {
    return (
      <div className="min-h-[100dvh] bg-[var(--bg)] px-4 py-8 flex flex-col items-center justify-center">
        <div className="w-full max-w-sm space-y-5">
          <div className="flex flex-col items-center text-center gap-2">
            <BrandLogo size={56} />
            <h1 className="text-2xl font-extrabold text-[var(--ink)]">Hubungkan HP ke Kasir</h1>
            <p className="text-sm text-[var(--ink-muted)]">
              Masukkan 6 digit kode pairing yang tampil di komputer TokoLoka Anda.
            </p>
          </div>

          <Card className="space-y-4">
            <Input
              label="Nama Perangkat Ini"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Contoh: HP Kasir Belakang"
              className="min-h-12"
            />
            <Input
              label="Kode Pairing 6 Digit"
              inputMode="numeric"
              maxLength={6}
              value={pairingCode}
              onChange={(e) => setPairingCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              className="min-h-14 text-center font-mono text-3xl font-extrabold tracking-[0.28em] tabular-nums"
            />

            {pairingError && (
              <div className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] p-3 text-xs font-medium text-[var(--danger)] flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{pairingError}</span>
              </div>
            )}

            <Button
              variant="primary"
              size="lg"
              className="w-full min-h-12"
              loading={pairingBusy}
              disabled={pairingCode.length !== 6}
              leftIcon={<Smartphone className="h-5 w-5" aria-hidden="true" />}
              onClick={() => void handleExchangePairing(pairingCode)}
            >
              Hubungkan Sekarang
            </Button>
          </Card>

          <p className="text-center text-xs text-[var(--ink-subtle)] flex items-center justify-center gap-1.5">
            <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            Tanpa internet — hanya lewat jaringan WiFi lokal toko.
          </p>
        </div>
      </div>
    );
  }

  // --- PAIRED MOBILE APP ---
  const navItems: { id: MobileMode; label: string; icon: React.ReactNode; allowed: boolean }[] = [
    { id: 'scan', label: 'Scan Kasir', icon: <ScanBarcode className="h-5 w-5" />, allowed: canScan },
    { id: 'stock', label: 'Cek Stok', icon: <Search className="h-5 w-5" />, allowed: canViewStock },
    { id: 'opname', label: 'Opname', icon: <ClipboardCheck className="h-5 w-5" />, allowed: canOpname },
    { id: 'pos', label: 'Kasir Mini', icon: <ShoppingCart className="h-5 w-5" />, allowed: canPos },
  ];

  const stockDetailExpiryDays = selectedDetail?.expired_date ? daysUntil(selectedDetail.expired_date) : null;

  return (
    <div className="min-h-[100dvh] bg-[var(--bg)] pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))]">
      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/95 px-3.5 py-2.5 backdrop-blur-sm">
        <div className="min-w-0">
          <p className="truncate text-sm font-extrabold text-[var(--ink)]">{store?.name || 'TokoLoka Mobile'}</p>
          <p className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)] truncate">
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${wsConnected ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`}
            />
            {deviceInfo?.device_name || 'Perangkat WiFi'}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <ThemeToggle />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Putuskan koneksi HP"
            onClick={() => {
              clearDevicePairing();
              addToast({ title: 'Perangkat diputuskan', tone: 'info' });
            }}
          >
            <LogOut className="h-4.5 w-4.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-lg px-3.5 py-4 space-y-4">
        {/* Permission Badges */}
        <div className="flex flex-wrap gap-1.5">
          {permissions.map((p) => (
            <Badge key={p} tone="brand">
              {permissionLabel(p)}
            </Badge>
          ))}
        </div>

        {/* MODE 1: SCAN KASIR */}
        {mode === 'scan' && canScan && (
          <div className="space-y-4">
            <BarcodeScannerWidget onDetected={(code) => void handleScanKasir(code)} paused={scanSending} />
            <Card padding="sm" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink)]">Riwayat Scan Terakhir</h2>
                <Badge tone="neutral">{recentScans.length}</Badge>
              </div>
              {recentScans.length === 0 ? (
                <p className="py-4 text-center text-xs text-[var(--ink-muted)]">
                  Scan barcode barang — otomatis langsung masuk ke keranjang POS di komputer!
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {recentScans.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-[var(--ink)] truncate">
                          {s.productName || 'Produk belum terdaftar'}
                        </p>
                        <p className="font-mono text-[11px] text-[var(--ink-subtle)]">{s.barcode}</p>
                      </div>
                      <div className="text-right shrink-0">
                        {s.price !== null ? (
                          <>
                            <p className="font-bold text-[var(--brand)] tabular-nums">{formatRupiah(s.price)}</p>
                            <p className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                              Stok: {formatNumber(s.stock)} {s.unit}
                            </p>
                          </>
                        ) : (
                          <Badge tone="warning">Tidak Ditemukan</Badge>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )}

        {/* MODE 2: CEK STOK */}
        {mode === 'stock' && canViewStock && (
          <div className="space-y-4">
            <BarcodeScannerWidget onDetected={(code) => void handleLookupBarcode(code)} paused={lookupBusy} />

            <form onSubmit={(e) => void handleLookupSearch(e)} className="flex gap-2">
              <Input
                placeholder="Cari nama produk / SKU..."
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                wrapperClassName="flex-1"
                className="min-h-12"
                leftAddon={<Search className="h-4 w-4" />}
              />
              <Button type="submit" variant="primary" size="lg" className="min-h-12" loading={lookupBusy}>
                Cari
              </Button>
            </form>

            {selectedDetail && (
              <Card className="space-y-3 border-[var(--brand)]/40">
                <div className="flex items-start gap-3">
                  {selectedDetail.thumb_path || selectedDetail.image_path ? (
                    <img
                      src={resolveMediaUrl(selectedDetail.thumb_path || selectedDetail.image_path) || ''}
                      alt={selectedDetail.name}
                      className="h-16 w-16 rounded-xl object-cover border border-[var(--border)] shrink-0"
                    />
                  ) : (
                    <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] shrink-0">
                      <Package className="h-7 w-7" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-extrabold text-[var(--ink)]">{selectedDetail.name}</h2>
                    <p className="text-xs font-mono text-[var(--ink-subtle)]">
                      SKU: {selectedDetail.sku} {selectedDetail.barcode ? `• ${selectedDetail.barcode}` : ''}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-[var(--brand-soft)] p-3.5 flex items-baseline justify-between">
                  <span className="text-xs font-semibold text-[var(--ink-muted)]">Harga Ecer</span>
                  <span className="text-2xl font-extrabold text-[var(--brand)] tabular-nums">
                    {formatRupiah(selectedDetail.sell_price)}
                    <span className="text-xs font-medium text-[var(--ink-muted)]"> /{selectedDetail.base_unit}</span>
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl bg-[var(--surface-muted)] p-3">
                    <p className="text-[var(--ink-subtle)]">Sisa Stok</p>
                    <p
                      className={`mt-0.5 text-lg font-extrabold tabular-nums ${
                        selectedDetail.stock_qty <= selectedDetail.min_stock
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--success)]'
                      }`}
                    >
                      {formatNumber(selectedDetail.stock_qty)} {selectedDetail.base_unit}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-muted)] p-3">
                    <p className="text-[var(--ink-subtle)] flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" /> Lokasi Rak
                    </p>
                    <p className="mt-0.5 text-base font-bold text-[var(--ink)]">
                      {selectedDetail.rack_location || '-'}
                    </p>
                  </div>
                </div>

                {selectedDetail.expired_date && (
                  <div className="flex items-center justify-between rounded-xl border border-[var(--border)] px-3 py-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                      <Calendar className="h-4 w-4" /> Kedaluwarsa
                    </span>
                    <Badge tone={stockDetailExpiryDays !== null && stockDetailExpiryDays <= 30 ? 'danger' : 'info'}>
                      {formatDateIndo(selectedDetail.expired_date)}
                    </Badge>
                  </div>
                )}

                {selectedDetail.units.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold text-[var(--ink)]">Satuan Bertingkat</p>
                    <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] px-3 text-xs">
                      {selectedDetail.units.map((u) => (
                        <div key={u.id} className="flex items-center justify-between py-2">
                          <span>
                            <strong>{u.unit_name}</strong> ({formatNumber(u.conversion_factor)} {selectedDetail.base_unit})
                          </span>
                          <span className="font-bold text-[var(--brand)] tabular-nums">{formatRupiah(u.sell_price)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedDetail.price_tiers.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold text-[var(--ink)]">Harga Grosir</p>
                    <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] px-3 text-xs">
                      {selectedDetail.price_tiers.map((t) => (
                        <div key={t.id} className="flex items-center justify-between py-2">
                          <span>
                            Min {formatNumber(t.min_qty)} {t.unit_name || selectedDetail.base_unit}
                            {t.label ? ` • ${t.label}` : ''}
                          </span>
                          <span className="font-bold text-[var(--success)] tabular-nums">{formatRupiah(t.price)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            )}

            {lookupResults.length > 0 && (
              <div className="space-y-2">
                {lookupResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void api.products.get(p.id).then(setSelectedDetail).catch(() => undefined)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left min-h-14 cursor-pointer active:scale-[0.99]"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-[var(--ink)] truncate">{p.name}</p>
                      <p className="text-xs text-[var(--ink-subtle)] tabular-nums">
                        Stok: {formatNumber(p.stock_qty)} {p.base_unit} • Rak: {p.rack_location || '-'}
                      </p>
                    </div>
                    <span className="font-extrabold text-sm text-[var(--brand)] tabular-nums shrink-0">
                      {formatRupiah(p.sell_price)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MODE 3: OPNAME */}
        {mode === 'opname' && canOpname && (
          <div className="space-y-4">
            <Card padding="sm" className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-[var(--ink)]">Sesi Stock Opname Aktif</p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void api.inventory.listOpnames('DRAFT').then((l) => {
                      setOpnames(l);
                      if (l.length && !selectedOpnameId) setSelectedOpnameId(l[0].id);
                    })
                  }
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
              {opnames.length === 0 ? (
                <p className="text-xs text-[var(--warning)]">
                  Belum ada sesi Stock Opname berstatus DRAFT. Buat sesi baru terlebih dahulu di komputer menu Stok &amp; Pembelian → Stock Opname.
                </p>
              ) : (
                <Select
                  value={selectedOpnameId}
                  onChange={(e) => setSelectedOpnameId(e.target.value)}
                  options={opnames.map((o) => ({ value: o.id, label: `${o.opname_no} — ${o.title}` }))}
                />
              )}
            </Card>

            <BarcodeScannerWidget onDetected={(code) => void handleOpnameScan(code)} paused={opnameSaving} />

            {opnameProduct && (
              <Card className="space-y-3.5 border-[var(--warning)]/50">
                <div>
                  <p className="text-xs font-mono text-[var(--ink-subtle)]">{opnameProduct.sku}</p>
                  <h2 className="text-base font-extrabold text-[var(--ink)]">{opnameProduct.name}</h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Stok di sistem: <strong className="tabular-nums">{formatNumber(opnameProduct.stock_qty)} {opnameProduct.base_unit}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="lg"
                    className="min-h-12 min-w-12"
                    aria-label="Kurangi jumlah"
                    onClick={() => setOpnameQty(String(Math.max(0, (Number(opnameQty) || 0) - 1)))}
                  >
                    <Minus className="h-5 w-5" />
                  </Button>
                  <Input
                    type="number"
                    step="any"
                    min="0"
                    value={opnameQty}
                    onChange={(e) => setOpnameQty(e.target.value)}
                    wrapperClassName="flex-1"
                    className="min-h-12 text-center text-xl font-extrabold tabular-nums"
                  />
                  <Button
                    variant="outline"
                    size="lg"
                    className="min-h-12 min-w-12"
                    aria-label="Tambah jumlah"
                    onClick={() => setOpnameQty(String((Number(opnameQty) || 0) + 1))}
                  >
                    <Plus className="h-5 w-5" />
                  </Button>
                </div>

                <Input
                  placeholder="Catatan kondisi barang (opsional)"
                  value={opnameNote}
                  onChange={(e) => setOpnameNote(e.target.value)}
                />

                <Button
                  variant="success"
                  size="lg"
                  className="w-full min-h-12"
                  loading={opnameSaving}
                  disabled={!selectedOpnameId}
                  leftIcon={<CheckCircle2 className="h-5 w-5" />}
                  onClick={() => void handleSubmitOpname()}
                >
                  Simpan Hitungan ke Komputer
                </Button>
              </Card>
            )}

            {opnameHistory.length > 0 && (
              <Card padding="sm">
                <p className="text-xs font-bold text-[var(--ink)] mb-2">Terkirim Sesi Ini</p>
                <ul className="divide-y divide-[var(--border)] text-xs">
                  {opnameHistory.map((h, i) => (
                    <li key={i} className="flex items-center justify-between py-2">
                      <span className="truncate font-medium">{h.name}</span>
                      <span className="shrink-0 font-bold text-[var(--success)] tabular-nums">
                        {formatNumber(h.qty)} {h.unit} • {formatTimeIndo(h.ts)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        )}

        {/* MODE 4: KASIR MINI */}
        {mode === 'pos' && canPos && (
          <div className="space-y-4">
            {lastReceipt && (
              <Card className="border-[var(--success)]/45 bg-[var(--success-soft)] space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-extrabold text-[var(--success)] flex items-center gap-1.5">
                    <CheckCircle2 className="h-5 w-5" /> Transaksi Sukses!
                  </p>
                  <Button variant="ghost" size="sm" onClick={() => setLastReceipt(null)}>
                    Tutup
                  </Button>
                </div>
                <p className="font-mono text-xs">{lastReceipt.sale.invoice_no}</p>
                <p className="text-sm tabular-nums">
                  Total: <strong>{formatRupiah(lastReceipt.sale.grand_total)}</strong> • Kembalian:{' '}
                  <strong>{formatRupiah(lastReceipt.sale.change_amount)}</strong>
                </p>
              </Card>
            )}

            <BarcodeScannerWidget onDetected={(code) => void handlePosBarcode(code)} paused={checkingOut} />

            <form onSubmit={(e) => void handlePosSearch(e)} className="flex gap-2">
              <Input
                placeholder="Cari barang untuk ditambah..."
                value={posQuery}
                onChange={(e) => setPosQuery(e.target.value)}
                wrapperClassName="flex-1"
                className="min-h-12"
              />
              <Button type="submit" variant="primary" size="lg" className="min-h-12">
                Cari
              </Button>
            </form>

            {posResults.length > 0 && (
              <div className="grid grid-cols-1 gap-2">
                {posResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addToCart(p)}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left min-h-14 cursor-pointer active:scale-[0.99]"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-sm truncate">{p.name}</p>
                      <p className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                        Stok: {formatNumber(p.stock_qty)} {p.base_unit}
                      </p>
                    </div>
                    <Badge tone="brand">+ {formatRupiah(p.sell_price)}</Badge>
                  </button>
                ))}
              </div>
            )}

            <Card className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink)]">Keranjang ({cart.length} item)</h2>
                {cart.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setCart([])}>
                    Kosongkan
                  </Button>
                )}
              </div>

              {cart.length === 0 ? (
                <EmptyState
                  icon={<ShoppingCart className="h-5 w-5" />}
                  title="Keranjang kosong"
                  description="Scan barcode atau cari barang di atas."
                  className="py-6"
                />
              ) : (
                <>
                  <ul className="divide-y divide-[var(--border)]">
                    {cart.map((line) => (
                      <li key={line.product.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold truncate">{line.product.name}</p>
                          <p className="text-xs text-[var(--brand)] font-bold tabular-nums">
                            {formatRupiah(line.product.sell_price * line.qty)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            aria-label="Kurangi qty"
                            onClick={() =>
                              setCart((prev) =>
                                prev
                                  .map((l) => (l.product.id === line.product.id ? { ...l, qty: l.qty - 1 } : l))
                                  .filter((l) => l.qty > 0),
                              )
                            }
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                          <span className="w-7 text-center text-sm font-bold tabular-nums">{line.qty}</span>
                          <button
                            type="button"
                            aria-label="Tambah qty"
                            onClick={() => addToCart(line.product)}
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="Hapus item"
                            onClick={() => setCart((prev) => prev.filter((l) => l.product.id !== line.product.id))}
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>

                  <div className="border-t border-[var(--border)] pt-3 space-y-3">
                    <div className="flex items-center justify-between text-base font-extrabold">
                      <span>Total</span>
                      <span className="text-[var(--brand)] tabular-nums">{formatRupiah(cartTotal)}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['CASH', 'TRANSFER', 'QRIS'] as PaymentMethod[]).map((m) => (
                        <Button
                          key={m}
                          size="md"
                          variant={payMethod === m ? 'primary' : 'outline'}
                          onClick={() => setPayMethod(m)}
                        >
                          {m === 'CASH' ? 'Tunai' : m}
                        </Button>
                      ))}
                    </div>
                    {payMethod === 'CASH' && (
                      <div className="space-y-2">
                        <Input
                          label="Uang Diterima (opsional)"
                          inputMode="numeric"
                          placeholder={String(cartTotal)}
                          value={cashReceived}
                          onChange={(e) => setCashReceived(e.target.value.replace(/\D/g, ''))}
                          className="min-h-12 text-base tabular-nums"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {[cartTotal, 20000, 50000, 100000].map((amt, i) => (
                            <Button
                              key={i}
                              variant="secondary"
                              size="sm"
                              onClick={() => setCashReceived(String(amt))}
                            >
                              {i === 0 ? 'Uang Pas' : formatRupiah(amt, false)}
                            </Button>
                          ))}
                        </div>
                        {cashNum > 0 && (
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                            Kembalian: <strong className="text-[var(--success)]">{formatRupiah(changeAmount)}</strong>
                          </p>
                        )}
                      </div>
                    )}
                    <Button
                      variant="success"
                      size="lg"
                      className="w-full min-h-12"
                      loading={checkingOut}
                      leftIcon={<CheckCircle2 className="h-5 w-5" />}
                      onClick={() => void handleMobileCheckout()}
                    >
                      Bayar &amp; Selesaikan
                    </Button>
                  </div>
                </>
              )}
            </Card>
          </div>
        )}
      </main>

      {/* Fixed Touch Bottom Navigation Bar */}
      <nav
        aria-label="Navigasi mode HP"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
      >
        <div className="mx-auto grid max-w-lg grid-cols-4 gap-1">
          {navItems.map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!item.allowed}
                onClick={() => setMode(item.id)}
                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                  active
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)]'
                }`}
              >
                {item.icon}
                <span className="truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
