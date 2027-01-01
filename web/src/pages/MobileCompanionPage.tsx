import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Camera,
  CameraOff,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Info,
  KeyRound,
  LogOut,
  MapPin,
  MessageCircle,
  Minus,
  Package,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  ScanBarcode,
  Search,
  Send,
  ShoppingCart,
  Smartphone,
  Trash2,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { api, ApiError, resolveMediaUrl, useRealtimeEvents } from '../lib/api';
import {
  daysUntil,
  formatDateIndo,
  formatNumber,
  formatRupiah,
  formatTimeIndo,
  paymentMethodLabel,
  permissionLabel,
  playBeep,
  roleLabel,
  toIsoDateInput,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  Customer,
  DashboardSummary,
  LoyaltySettings,
  PaymentMethod,
  Product,
  ProductDetail,
  RealtimeEvent,
  Sale,
  SaleDetail,
  StockOpname,
  StoreProfile,
} from '../types';
import {
  Badge,
  BrandLogo,
  Button,
  Card,
  ColorThemePicker,
  Dialog,
  EmptyState,
  Input,
  PinPad,
  Select,
  ThemeToggle,
} from '../components/ui';

type MobileMode = 'scan' | 'stock' | 'opname' | 'pos' | 'history';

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
  units: ProductDetail['units'];
  price_tiers: ProductDetail['price_tiers'];
  unit_name: string;
  conversion_factor: number;
  unit_price: number;
  tier_applied: string | null;
  qty: number;
  discount_amount: number;
}

const MOBILE_CART_KEY = 'sakutoko-mobile-cart-v2';

function computeMobileLinePrice(
  product: Product,
  units: ProductDetail['units'],
  tiers: ProductDetail['price_tiers'],
  unitName: string,
  qty: number,
): { unit_price: number; conversion_factor: number; tier_applied: string | null } {
  const matchedUnit = units.find((u) => u.unit_name === unitName);
  const factor = matchedUnit?.conversion_factor ?? 1;
  let price = matchedUnit ? matchedUnit.sell_price : product.sell_price;
  let tierApplied: string | null = null;

  const baseQty = qty * factor;
  const matchingTiers = tiers
    .filter((t) => (!t.unit_name || t.unit_name === unitName) && baseQty >= t.min_qty)
    .sort((a, b) => b.min_qty - a.min_qty);

  if (matchingTiers.length > 0) {
    const best = matchingTiers[0];
    price = best.unit_name === unitName ? best.price : Math.round(best.price * factor);
    tierApplied = best.label || `Grosir >= ${best.min_qty}`;
  }

  return { unit_price: price, conversion_factor: factor, tier_applied: tierApplied };
}

function loadSavedMobileCart(): MobileCartLine[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MOBILE_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MobileCartLine[]) : [];
  } catch {
    return [];
  }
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

async function resizeImageFileForBarcode(
  file: File,
  maxDim: number,
  cropCenterRatio?: number,
): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal memuat foto'));
      el.src = url;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return file;

    const srcW = cropCenterRatio ? Math.round(natW * cropCenterRatio) : natW;
    const srcH = cropCenterRatio ? Math.round(natH * cropCenterRatio) : natH;
    const srcX = Math.round((natW - srcW) / 2);
    const srcY = Math.round((natH - srcH) / 2);

    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, dstW, dstH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92),
    );
    if (!blob) return file;
    return new File([blob], 'barcode-capture.jpg', { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeBarcodeFromPhoto(file: File): Promise<string> {
  // 1. Try native BarcodeDetector first if browser supports it
  const DetectorCtor = (
    window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
  ).BarcodeDetector;
  if (DetectorCtor && typeof createImageBitmap === 'function') {
    try {
      const detector = new DetectorCtor({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
      });
      const bmp = await createImageBitmap(file);
      try {
        const results = await detector.detect(bmp);
        const val = results[0]?.rawValue?.trim();
        if (val) return val;
      } finally {
        bmp.close?.();
      }
    } catch {
      // Fall through to canvas + html5-qrcode
    }
  }

  // 2. Prepare clean hidden host element for html5-qrcode scanFile
  const { Html5Qrcode } = await import('html5-qrcode');
  const tempId = 'tl-photo-decoder-tmp';
  let el = document.getElementById(tempId);
  if (!el) {
    el = document.createElement('div');
    el.id = tempId;
    el.style.display = 'none';
    document.body.appendChild(el);
  }

  // Try resized full frame (prevents iPhone 12MP OOM/failures), then center crop, then raw original
  const attempts: Array<() => Promise<File>> = [
    () => resizeImageFileForBarcode(file, 1400),
    () => resizeImageFileForBarcode(file, 1100, 0.7),
    async () => file,
  ];

  for (const makeCandidate of attempts) {
    const scanner = new Html5Qrcode(tempId);
    try {
      const candidate = await makeCandidate();
      const decoded = await scanner.scanFile(candidate, false);
      if (decoded?.trim()) {
        return decoded.trim();
      }
    } catch {
      // Try next candidate
    } finally {
      try {
        scanner.clear();
      } catch {
        // Ignore clear error
      }
    }
  }
  throw new Error('Barcode tidak terdeteksi');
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
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS =
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  const isAndroid = /Android/i.test(ua);
  const canLiveCamera =
    typeof window !== 'undefined' &&
    Boolean(
      window.isSecureContext &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function',
    );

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
    if (!canLiveCamera) {
      setCameraError(
        isIOS
          ? 'Di iPhone lewat WiFi lokal, gunakan tombol Buka Kamera untuk memotret barcode.'
          : 'Browser membatasi kamera live di alamat HTTP lokal. Gunakan tombol Buka Kamera di bawah.',
      );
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
        setEngineLabel('Kamera Native');
        setCameraActive(true);
        await new Promise((r) => requestAnimationFrame(r));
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
      setEngineLabel('Kamera Live');
      setCameraActive(true);
      await new Promise((r) => requestAnimationFrame(r));
      const qr = new Html5Qrcode(regionId);
      html5ScannerRef.current = qr;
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
      setCameraError(`Kamera live gagal dibuka: ${message}. Gunakan tombol Buka Kamera di bawah.`);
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

  const handlePhotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setPhotoBusy(true);
    setCameraError(null);
    try {
      const decoded = await decodeBarcodeFromPhoto(file);
      emitBarcode(decoded);
      addToast({
        title: 'Barcode terbaca',
        description: decoded,
        tone: 'success',
        durationMs: 2500,
      });
    } catch {
      playBeep('error');
      addToast({
        title: 'Barcode belum terbaca',
        description: 'Coba foto lebih dekat, fokus pada garis barcode, dan cukup cahaya.',
        tone: 'warning',
      });
    } finally {
      setPhotoBusy(false);
      input.value = '';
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
      {/* Live Camera Viewport: only rendered when live stream is supported (never shows dead black box on iOS HTTP) */}
      {canLiveCamera && (
        <div className="relative overflow-hidden rounded-2xl border border-[var(--border)] bg-[#071412] text-white">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className={`h-52 w-full object-cover ${cameraActive && engineLabel === 'Kamera Native' ? 'block' : 'hidden'}`}
          />
          <div
            id="tl-html5-qrcode-region"
            className={`w-full ${cameraActive && engineLabel === 'Kamera Live' ? 'block min-h-[210px]' : 'hidden'}`}
          />

          {cameraActive && engineLabel === 'Kamera Native' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-28 w-64 rounded-xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
                <div className="mt-14 h-0.5 w-full bg-teal-400/80 animate-pulse" />
              </div>
            </div>
          )}

          {!cameraActive && (
            <div className="flex min-h-[144px] flex-col items-center justify-center gap-2.5 p-4 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-500/20 text-teal-300">
                <Camera className="h-5 w-5" />
              </div>
              <p className="text-xs text-slate-300 max-w-xs">
                Tekan <strong>Kamera Live</strong> atau <strong>Foto Barcode</strong> untuk scan.
              </p>
            </div>
          )}

          {cameraActive && (
            <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
              <span className="rounded-full bg-black/60 px-2.5 py-1 text-[10px] font-semibold text-teal-200 backdrop-blur-xs">
                ● Live · {engineLabel}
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
      )}

      <div id="tl-photo-decoder-tmp" className="hidden" />

      {cameraError && (
        <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3 text-xs text-[var(--ink)] flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" aria-hidden="true" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Primary Camera & Photo Buttons (Native <label> ensures iOS Safari triggers camera popup reliably!) */}
      {canLiveCamera ? (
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
              leftIcon={<Camera className="h-5 w-5" aria-hidden="true" />}
              onClick={() => void startCamera()}
            >
              Kamera Live
            </Button>
          )}

          <label
            className={`inline-flex items-center justify-center gap-2 min-h-12 px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] text-sm font-semibold text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer transition-colors ${photoBusy ? 'opacity-60 pointer-events-none' : ''}`}
          >
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              disabled={photoBusy}
              onChange={(e) => void handlePhotoCapture(e)}
            />
            <ImageUp className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{photoBusy ? 'Membaca...' : 'Foto Barcode'}</span>
          </label>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <label
              className={`col-span-2 inline-flex items-center justify-center gap-2 min-h-12 px-4 rounded-xl bg-[var(--brand)] text-[var(--brand-ink)] text-sm font-bold hover:bg-[var(--brand-hover)] cursor-pointer transition-colors shadow-xs ${photoBusy ? 'opacity-60 pointer-events-none' : ''}`}
            >
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                disabled={photoBusy}
                onChange={(e) => void handlePhotoCapture(e)}
              />
              <Camera className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{photoBusy ? 'Membaca barcode...' : 'Buka Kamera'}</span>
            </label>

            <label
              className={`inline-flex items-center justify-center gap-1.5 min-h-12 px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer transition-colors ${photoBusy ? 'opacity-60 pointer-events-none' : ''}`}
            >
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                disabled={photoBusy}
                onChange={(e) => void handlePhotoCapture(e)}
              />
              <ImageUp className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Galeri</span>
            </label>
          </div>
          <p className="text-[11px] text-[var(--ink-muted)] leading-relaxed px-0.5">
            {isIOS
              ? 'Tekan Buka Kamera untuk memotret barcode pakai kamera iPhone, lalu pilih Gunakan Foto.'
              : 'Tekan Buka Kamera untuk foto barcode, atau ketik SKU/barcode di bawah.'}
          </p>
        </div>
      )}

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

      {/* Expandable Chrome HTTP Flag Tip (Android only; iPhone does not support chrome://flags) */}
      {!canLiveCamera && isAndroid && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/60 p-3 text-xs">
          <button
            type="button"
            onClick={() => setShowFlagsTip((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left font-semibold text-[var(--ink)] cursor-pointer min-h-8"
          >
            <span className="inline-flex items-center gap-1.5">
              <Info className="h-4 w-4 text-[var(--info)] shrink-0" aria-hidden="true" />
              Ingin kamera live terus menyala di Chrome Android?
            </span>
            <span className="text-[var(--brand)]">{showFlagsTip ? 'Tutup' : 'Lihat Cara'}</span>
          </button>
          {showFlagsTip && (
            <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5 text-[var(--ink-muted)] leading-relaxed">
              <p>1. Buka tab baru di Chrome, kunjungi: <code className="rounded bg-[var(--surface)] px-1 py-0.5 text-[var(--ink)] [overflow-wrap:anywhere]">chrome://flags/#unsafely-treat-insecure-origin-as-secure</code></p>
              <p>2. Tambahkan alamat di bawah, pilih <strong>Enabled</strong>, lalu tekan <strong>Relaunch</strong>.</p>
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
  const mobileStaffUser = useAppStore((s) => s.mobileStaffUser);
  const store = useAppStore((s) => s.store);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const setDevicePairing = useAppStore((s) => s.setDevicePairing);
  const clearDevicePairing = useAppStore((s) => s.clearDevicePairing);
  const setMobileStaff = useAppStore((s) => s.setMobileStaff);
  const clearMobileStaff = useAppStore((s) => s.clearMobileStaff);
  const addToast = useAppStore((s) => s.addToast);

  // Pairing State
  const [pairingCode, setPairingCode] = useState(() => extractPairingCodeFromUrl());
  const [deviceName, setDeviceName] = useState(() => detectDeviceName());
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const autoAttemptedRef = useRef(false);

  // Staff PIN Switcher
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [staffPinInput, setStaffPinInput] = useState('');
  const [staffPinBusy, setStaffPinBusy] = useState(false);
  const [staffPinError, setStaffPinError] = useState<string | null>(null);

  // Store profile, customers & loyalty for mobile POS
  const [remoteStore, setRemoteStore] = useState<StoreProfile | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loyaltyCfg, setLoyaltyCfg] = useState<LoyaltySettings | null>(null);

  const permissions = useMemo(() => deviceInfo?.permissions ?? [], [deviceInfo]);
  const canScan = permissions.includes('scanner_only') || permissions.includes('mobile_pos');
  const canViewStock = permissions.includes('stock_view') || permissions.includes('mobile_pos');
  const canOpname = permissions.includes('stock_opname');
  const canPos = permissions.includes('mobile_pos');
  const isStaffOwnerOrManager =
    mobileStaffUser?.role === 'OWNER' || mobileStaffUser?.role === 'MANAGER';

  const defaultMode: MobileMode = useMemo(() => {
    if (canPos) return 'pos';
    if (canScan) return 'scan';
    if (canViewStock) return 'stock';
    if (canOpname) return 'opname';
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

  // Mode 4: Kasir Keliling Pro (persisted cart, multi-unit, customer, discount, QRIS, Hold, Remote Print, WA)
  const [posQuery, setPosQuery] = useState('');
  const [posResults, setPosResults] = useState<Product[]>([]);
  const [cart, setCart] = useState<MobileCartLine[]>(() => loadSavedMobileCart());
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [cartDiscountInput, setCartDiscountInput] = useState('');
  const [redeemPointsInput, setRedeemPointsInput] = useState('');
  const [buyerNote, setBuyerNote] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [cashReceived, setCashReceived] = useState('');
  const [checkingOut, setCheckingOut] = useState(false);
  const [holdingCart, setHoldingCart] = useState(false);
  const [remotePrintingId, setRemotePrintingId] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<SaleDetail | null>(null);
  const [qrisModalOpen, setQrisModalOpen] = useState(false);
  const [qrisImgUrl, setQrisImgUrl] = useState('');

  // Mode 5: Riwayat & Pantau Toko
  const [todaySales, setTodaySales] = useState<Sale[]>([]);
  const [heldList, setHeldList] = useState<Sale[]>([]);
  const [ownerSummary, setOwnerSummary] = useState<DashboardSummary | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Persist mobile cart locally so brief WiFi drops never lose active order
  useEffect(() => {
    try {
      window.localStorage.setItem(MOBILE_CART_KEY, JSON.stringify(cart));
    } catch {
      // Ignore quota errors
    }
  }, [cart]);

  // Load store profile, customers, loyalty settings, and newest products after pairing
  useEffect(() => {
    if (!deviceToken) return;
    api.store
      .get(true)
      .then(setRemoteStore)
      .catch(() => undefined);
    if (canPos) {
      api.customers
        .list('', false, true)
        .then(setCustomers)
        .catch(() => undefined);
      api.store
        .getLoyaltySettings(true)
        .then(setLoyaltyCfg)
        .catch(() => undefined);
      api.products
        .list({ sort_by: 'newest', page_size: 12 }, true)
        .then((res) => setPosResults(res.items))
        .catch(() => undefined);
    }
  }, [deviceToken, canPos, mobileStaffUser?.id]);

  // Generate QRIS image when QRIS modal opens
  const activeStore = remoteStore ?? store;
  useEffect(() => {
    const qrText = activeStore?.receipt_qr_text?.trim();
    if (!qrisModalOpen || !qrText) {
      setQrisImgUrl('');
      return;
    }
    QRCode.toDataURL(qrText, { width: 280, margin: 2 })
      .then(setQrisImgUrl)
      .catch(() => setQrisImgUrl(''));
  }, [qrisModalOpen, activeStore?.receipt_qr_text]);

  // Load history + parked orders (+ owner summary if OWNER/MANAGER) when entering history tab
  const loadMobileHistory = useCallback(async () => {
    if (!deviceToken || !canPos) return;
    setHistoryLoading(true);
    const today = toIsoDateInput();
    try {
      const [salesRes, holdsRes, dashRes] = await Promise.all([
        api.sales.list({ date_from: today, date_to: today, page_size: 25 }, true).catch(() => null),
        api.sales.listHolds(true).catch(() => []),
        isStaffOwnerOrManager
          ? api.reports.dashboard({ date_from: today, date_to: today }, true).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (salesRes) {
        setTodaySales(
          salesRes.items.filter((s) => s.status !== 'HOLD' && s.status !== 'VOID'),
        );
      }
      setHeldList(holdsRes);
      setOwnerSummary(dashRes);
    } finally {
      setHistoryLoading(false);
    }
  }, [deviceToken, canPos, isStaffOwnerOrManager]);

  useEffect(() => {
    if (mode === 'history') {
      void loadMobileHistory();
    }
  }, [mode, loadMobileHistory]);

  const handleStaffPinSubmit = async (pinValue: string) => {
    if (pinValue.length < 4) return;
    setStaffPinError(null);
    setStaffPinBusy(true);
    try {
      const res = await api.mobile.staffPin(pinValue);
      setMobileStaff(res.token, res.user);
      setStaffPinInput('');
      setPinDialogOpen(false);
      playBeep('success');
      addToast({
        title: `Petugas aktif: ${res.user.full_name}`,
        description: `Peran ${roleLabel(res.user.role)}. Seluruh transaksi & pesanan tercatat atas nama Anda.`,
        tone: 'success',
      });
    } catch (err) {
      setStaffPinInput('');
      playBeep('error');
      setStaffPinError(
        err instanceof ApiError ? err.message : 'PIN petugas tidak cocok. Coba lagi.',
      );
    } finally {
      setStaffPinBusy(false);
    }
  };

  const handleStaffLogout = async () => {
    try {
      await api.mobile.staffLogout();
    } catch {
      // Clear local session regardless
    }
    clearMobileStaff();
    setOwnerSummary(null);
    setPinDialogOpen(false);
    addToast({ title: 'Keluar dari sesi petugas PIN', tone: 'info' });
  };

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

  const addProductDetailToCart = useCallback((detail: ProductDetail) => {
    setCart((prev) => {
      const idx = prev.findIndex(
        (l) => l.product.id === detail.id && l.unit_name === detail.base_unit,
      );
      if (idx >= 0) {
        const existing = prev[idx];
        const nextQty = existing.qty + 1;
        const pricing = computeMobileLinePrice(
          existing.product,
          existing.units,
          existing.price_tiers,
          existing.unit_name,
          nextQty,
        );
        const next = [...prev];
        next[idx] = { ...existing, qty: nextQty, ...pricing };
        return next;
      }
      const pricing = computeMobileLinePrice(
        detail,
        detail.units ?? [],
        detail.price_tiers ?? [],
        detail.base_unit,
        1,
      );
      return [
        ...prev,
        {
          product: detail,
          units: detail.units ?? [],
          price_tiers: detail.price_tiers ?? [],
          unit_name: detail.base_unit,
          ...pricing,
          qty: 1,
          discount_amount: 0,
        },
      ];
    });
    playBeep('click');
  }, []);

  const addToCart = useCallback(
    async (product: Product) => {
      try {
        const detail = await api.products.get(product.id, true);
        addProductDetailToCart(detail);
      } catch {
        addProductDetailToCart({ ...product, units: [], price_tiers: [] });
      }
    },
    [addProductDetailToCart],
  );

  const updateCartLineQty = (productId: string, unitName: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((line) => {
          if (line.product.id !== productId || line.unit_name !== unitName) return line;
          const nextQty = line.qty + delta;
          if (nextQty <= 0) return null;
          const pricing = computeMobileLinePrice(
            line.product,
            line.units,
            line.price_tiers,
            line.unit_name,
            nextQty,
          );
          return { ...line, qty: nextQty, ...pricing };
        })
        .filter((l): l is MobileCartLine => l !== null),
    );
  };

  const changeCartLineUnit = (productId: string, oldUnit: string, newUnit: string) => {
    setCart((prev) =>
      prev.map((line) => {
        if (line.product.id !== productId || line.unit_name !== oldUnit) return line;
        const pricing = computeMobileLinePrice(
          line.product,
          line.units,
          line.price_tiers,
          newUnit,
          line.qty,
        );
        return { ...line, unit_name: newUnit, ...pricing };
      }),
    );
  };

  const handlePosBarcode = useCallback(
    async (barcode: string) => {
      try {
        const res = await api.products.lookupBarcode(barcode, true);
        addProductDetailToCart(res.product);
      } catch {
        playBeep('error');
        addToast({ title: 'Barcode tidak ditemukan', description: barcode, tone: 'warning' });
      }
    },
    [addProductDetailToCart, addToast],
  );

  const handlePosSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    try {
      const res = await api.products.list(
        { search: posQuery.trim() || undefined, sort_by: 'newest', page_size: 16 },
        true,
      );
      setPosResults(res.items);
    } catch {
      addToast({ title: 'Gagal mencari produk', tone: 'error' });
    }
  };

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId],
  );

  const cartSubtotal = useMemo(
    () =>
      cart.reduce(
        (s, l) => s + Math.max(0, l.unit_price * l.qty - (l.discount_amount || 0)),
        0,
      ),
    [cart],
  );
  const cartDiscountNum = Math.min(
    cartSubtotal,
    Math.max(0, Number(cartDiscountInput.replace(/\D/g, '')) || 0),
  );
  const maxRedeemablePoints =
    loyaltyCfg?.enabled && selectedCustomer ? selectedCustomer.points ?? 0 : 0;
  const redeemPointsNum = Math.min(
    maxRedeemablePoints,
    Math.max(0, Number(redeemPointsInput.replace(/\D/g, '')) || 0),
  );
  const pointsDiscountRp =
    loyaltyCfg?.enabled && redeemPointsNum > 0
      ? Math.min(cartSubtotal - cartDiscountNum, redeemPointsNum * loyaltyCfg.point_value_rp)
      : 0;
  const cartTotal = Math.max(0, cartSubtotal - cartDiscountNum - pointsDiscountRp);
  const cashNum = Number(cashReceived.replace(/\D/g, '')) || 0;
  const changeAmount = payMethod === 'CASH' ? Math.max(0, cashNum - cartTotal) : 0;

  const resetMobileCart = () => {
    setCart([]);
    setCashReceived('');
    setCartDiscountInput('');
    setRedeemPointsInput('');
    setBuyerNote('');
    setSelectedCustomerId('');
    setPayMethod('CASH');
  };

  const handleMobileHoldToDesktop = async () => {
    if (cart.length === 0) return;
    setHoldingCart(true);
    try {
      const staffLabel = mobileStaffUser?.full_name || deviceInfo?.device_name || 'HP Petugas';
      const label = buyerNote.trim()
        ? `${staffLabel} | ${buyerNote.trim()}`
        : `Dari ${staffLabel}`;
      const res = await api.sales.hold(
        {
          customer_id: selectedCustomerId || null,
          hold_label: label,
          cart_discount_type: cartDiscountNum > 0 ? 'AMOUNT' : undefined,
          cart_discount_value: cartDiscountNum,
          notes: label,
          items: cart.map((l) => ({
            product_id: l.product.id,
            unit_name: l.unit_name,
            qty: l.qty,
            discount_amount: l.discount_amount || 0,
          })),
        },
        true,
      );
      resetMobileCart();
      playBeep('success');
      addToast({
        title: 'Keranjang terkirim ke Kasir Utama!',
        description: `${res.sale.invoice_no} siap dilanjutkan di komputer kasir.`,
        tone: 'success',
        durationMs: 5000,
      });
    } catch (err) {
      playBeep('error');
      addToast({
        title: 'Gagal mengirim ke kasir',
        description: err instanceof ApiError ? err.message : 'Periksa koneksi WiFi ke laptop.',
        tone: 'error',
      });
    } finally {
      setHoldingCart(false);
    }
  };

  const handleMobileCheckout = async () => {
    if (cart.length === 0) return;
    if (payMethod === 'DEBT' && !selectedCustomerId) {
      addToast({
        title: 'Pilih pelanggan dulu untuk Kasbon',
        tone: 'warning',
      });
      return;
    }
    if (payMethod === 'CASH' && cashNum > 0 && cashNum < cartTotal) {
      addToast({ title: 'Uang diterima kurang dari total', tone: 'warning' });
      return;
    }
    setCheckingOut(true);
    try {
      const paidAmount =
        payMethod === 'CASH'
          ? cashNum >= cartTotal
            ? cashNum
            : cartTotal
          : cartTotal;
      const res = await api.sales.checkout(
        {
          customer_id: selectedCustomerId || null,
          cart_discount_type: cartDiscountNum > 0 ? 'AMOUNT' : undefined,
          cart_discount_value: cartDiscountNum,
          redeem_points: redeemPointsNum > 0 ? redeemPointsNum : undefined,
          notes: buyerNote.trim() || undefined,
          items: cart.map((l) => ({
            product_id: l.product.id,
            unit_name: l.unit_name,
            qty: l.qty,
            discount_amount: l.discount_amount || 0,
          })),
          payments: [{ method: payMethod, amount: paidAmount }],
        },
        true,
      );
      setLastReceipt(res);
      resetMobileCart();
      playBeep('success');
      addToast({
        title: 'Transaksi selesai!',
        description: `${res.sale.invoice_no} tersimpan di server laptop.`,
        tone: 'success',
      });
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

  const handleSendWhatsAppReceipt = async (saleId: string) => {
    try {
      const res = await api.printer.whatsappReceipt(saleId, true);
      window.open(res.wa_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      addToast({
        title: 'Gagal menyiapkan struk WhatsApp',
        description: err instanceof ApiError ? err.message : undefined,
        tone: 'error',
      });
    }
  };

  const handleRemotePrintReceipt = async (saleId: string) => {
    setRemotePrintingId(saleId);
    try {
      const res = await api.printer.remotePrint(saleId, false, true);
      addToast({
        title: res.sent ? 'Struk dicetak di Printer Kasir!' : 'Printer kasir belum siap',
        description: res.message,
        tone: res.sent ? 'success' : 'warning',
      });
    } catch (err) {
      addToast({
        title: 'Gagal mencetak ke printer kasir',
        description: err instanceof ApiError ? err.message : 'Periksa pengaturan printer di komputer utama.',
        tone: 'error',
      });
    } finally {
      setRemotePrintingId(null);
    }
  };

  // --- PAIRING SCREEN ---
  if (!deviceToken) {
    return (
      <div className="min-h-[100dvh] bg-[var(--bg)] px-4 py-8 flex flex-col items-center justify-center">
        <div className="w-full max-w-sm space-y-5">
          <div className="flex flex-col items-center text-center gap-2">
            <BrandLogo size={56} />
            <h1 className="text-2xl font-extrabold text-[var(--ink)]">Hubungkan HP</h1>
            <p className="text-sm text-[var(--ink-muted)]">
              Masukkan 6 digit kode dari layar komputer.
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
              label="Kode Sambung 6 Digit"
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
            Terhubung lewat WiFi lokal.
          </p>
        </div>
      </div>
    );
  }

  // --- PAIRED MOBILE APP ---
  const navItems: { id: MobileMode; label: string; icon: React.ReactNode; allowed: boolean }[] = [
    ...(canPos
      ? [{ id: 'pos' as const, label: 'Kasir', icon: <ShoppingCart className="h-5 w-5" />, allowed: true }]
      : []),
    { id: 'scan', label: 'Scan PC', icon: <ScanBarcode className="h-5 w-5" />, allowed: canScan },
    { id: 'stock', label: 'Cek Stok', icon: <Search className="h-5 w-5" />, allowed: canViewStock },
    ...(canOpname
      ? [{ id: 'opname' as const, label: 'Opname', icon: <ClipboardCheck className="h-5 w-5" />, allowed: true }]
      : []),
    ...(canPos
      ? [{ id: 'history' as const, label: 'Riwayat', icon: <Receipt className="h-5 w-5" />, allowed: true }]
      : []),
  ];

  const stockDetailExpiryDays = selectedDetail?.expired_date ? daysUntil(selectedDetail.expired_date) : null;

  return (
    <div className="min-h-[100dvh] bg-[var(--bg)] pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))]">
      {/* Compact Sticky Header with Staff PIN Switcher */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/95 px-3.5 py-2.5 backdrop-blur-sm">
        <div className="min-w-0">
          <p className="truncate text-sm font-extrabold text-[var(--ink)]">
            {activeStore?.name || 'SakuToko Mobile'}
          </p>
          <p className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)] truncate">
            <span
              className={`h-2 w-2 rounded-full shrink-0 ${wsConnected ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`}
            />
            <span>{wsConnected ? 'Terhubung' : 'Menyambung...'}</span>
            <span>·</span>
            <span className="truncate">{deviceInfo?.device_name || 'Perangkat WiFi'}</span>
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setStaffPinInput('');
              setStaffPinError(null);
              setPinDialogOpen(true);
            }}
            className="inline-flex items-center gap-1.5 min-h-10 rounded-xl border border-[var(--border)] bg-[var(--brand-soft)] px-2.5 text-xs font-bold text-[var(--brand)] cursor-pointer"
            title="Login atau ganti petugas pakai PIN 4-6 digit"
          >
            {mobileStaffUser ? (
              <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span className="max-w-[92px] truncate">
              {mobileStaffUser ? mobileStaffUser.full_name.split(' ')[0] : 'PIN Staf'}
            </span>
          </button>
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
        {/* Staff identity + subtle theme strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {mobileStaffUser ? (
              <Badge tone="success">
                Petugas: {mobileStaffUser.full_name} ({roleLabel(mobileStaffUser.role)})
              </Badge>
            ) : (
              permissions.map((p) => (
                <Badge key={p} tone="brand">
                  {permissionLabel(p)}
                </Badge>
              ))
            )}
          </div>
          <ColorThemePicker variant="dots" className="gap-1" />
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
                  Scan barcode barang, otomatis langsung masuk ke keranjang POS di komputer.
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
                  options={opnames.map((o) => ({ value: o.id, label: `${o.opname_no} (${o.title})` }))}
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

        {/* MODE 4: KASIR KELILING PRO */}
        {mode === 'pos' && canPos && (
          <div className="space-y-4">
            {lastReceipt && (
              <Card className="border-[var(--success)]/45 bg-[var(--success-soft)] space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-extrabold text-[var(--success)] flex items-center gap-1.5">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> Transaksi Sukses!
                  </p>
                  <Button variant="ghost" size="sm" onClick={() => setLastReceipt(null)}>
                    Tutup
                  </Button>
                </div>
                <div className="space-y-0.5">
                  <p className="font-mono text-xs font-semibold text-[var(--ink)]">
                    {lastReceipt.sale.invoice_no}
                  </p>
                  <p className="text-sm tabular-nums text-[var(--ink)]">
                    Total: <strong>{formatRupiah(lastReceipt.sale.grand_total)}</strong>
                    {lastReceipt.sale.change_amount > 0 && (
                      <>
                        {' · '}Kembalian:{' '}
                        <strong>{formatRupiah(lastReceipt.sale.change_amount)}</strong>
                      </>
                    )}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="secondary"
                    size="md"
                    className="min-h-11"
                    leftIcon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleSendWhatsAppReceipt(lastReceipt.sale.id)}
                  >
                    Struk WA
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    className="min-h-11"
                    loading={remotePrintingId === lastReceipt.sale.id}
                    leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleRemotePrintReceipt(lastReceipt.sale.id)}
                  >
                    Cetak Kasir
                  </Button>
                </div>
              </Card>
            )}

            <BarcodeScannerWidget
              onDetected={(code) => void handlePosBarcode(code)}
              paused={checkingOut || holdingCart}
            />

            <form onSubmit={(e) => void handlePosSearch(e)} className="flex gap-2">
              <Input
                placeholder="Cari barang (tahan salah ketik)..."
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
                    onClick={() => void addToCart(p)}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left min-h-14 cursor-pointer active:scale-[0.99]"
                  >
                    <div className="min-w-0 pr-2">
                      <p className="font-bold text-sm truncate text-[var(--ink)]">{p.name}</p>
                      <p className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                        Stok: {formatNumber(p.stock_qty)} {p.base_unit}
                        {p.rack_location ? ` · Rak ${p.rack_location}` : ''}
                      </p>
                    </div>
                    <Badge tone="brand">+ {formatRupiah(p.sell_price)}</Badge>
                  </button>
                ))}
              </div>
            )}

            <Card className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-[var(--ink)]">
                  Keranjang Belanja ({cart.length} item)
                </h2>
                {cart.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={resetMobileCart}>
                    Kosongkan
                  </Button>
                )}
              </div>

              {cart.length === 0 ? (
                <EmptyState
                  icon={<ShoppingCart className="h-5 w-5" />}
                  title="Keranjang masih kosong"
                  description="Scan barcode atau cari barang di atas untuk mulai melayani pembeli."
                  className="py-6"
                />
              ) : (
                <>
                  <ul className="divide-y divide-[var(--border)]">
                    {cart.map((line) => {
                      const unitOptions = [
                        { value: line.product.base_unit, label: line.product.base_unit },
                        ...(line.units ?? [])
                          .filter((u) => u.unit_name !== line.product.base_unit)
                          .map((u) => ({
                            value: u.unit_name,
                            label: `${u.unit_name} (${u.conversion_factor} ${line.product.base_unit})`,
                          })),
                      ];
                      return (
                        <li
                          key={`${line.product.id}-${line.unit_name}`}
                          className="py-3 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold text-[var(--ink)] truncate">
                                {line.product.name}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span className="text-xs font-extrabold text-[var(--brand)] tabular-nums">
                                  {formatRupiah(line.unit_price * line.qty)}
                                </span>
                                <span className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                                  ({formatRupiah(line.unit_price)}/{line.unit_name})
                                </span>
                                {line.tier_applied && (
                                  <Badge tone="success">{line.tier_applied}</Badge>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                aria-label="Kurangi qty"
                                onClick={() =>
                                  updateCartLineQty(line.product.id, line.unit_name, -1)
                                }
                                className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer"
                              >
                                <Minus className="h-4 w-4" />
                              </button>
                              <span className="w-7 text-center text-sm font-bold tabular-nums">
                                {line.qty}
                              </span>
                              <button
                                type="button"
                                aria-label="Tambah qty"
                                onClick={() =>
                                  updateCartLineQty(line.product.id, line.unit_name, 1)
                                }
                                className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] cursor-pointer"
                              >
                                <Plus className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                aria-label="Hapus item"
                                onClick={() =>
                                  setCart((prev) =>
                                    prev.filter(
                                      (l) =>
                                        !(
                                          l.product.id === line.product.id &&
                                          l.unit_name === line.unit_name
                                        ),
                                    ),
                                  )
                                }
                                className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>

                          {unitOptions.length > 1 && (
                            <Select
                              aria-label="Pilih satuan"
                              value={line.unit_name}
                              onChange={(e) =>
                                changeCartLineUnit(
                                  line.product.id,
                                  line.unit_name,
                                  e.target.value,
                                )
                              }
                              options={unitOptions}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>

                  {/* Customer, Note, Discount & Loyalty */}
                  <div className="border-t border-[var(--border)] pt-3 space-y-2.5">
                    <Select
                      label="Pelanggan / Member (opsional)"
                      value={selectedCustomerId}
                      onChange={(e) => {
                        setSelectedCustomerId(e.target.value);
                        setRedeemPointsInput('');
                      }}
                      options={[
                        { value: '', label: 'Pembeli Umum' },
                        ...customers.map((c) => ({
                          value: c.id,
                          label: `${c.name}${c.points ? ` (${c.points} poin)` : ''}`,
                        })),
                      ]}
                    />

                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        label="Catatan / Nama Pembeli"
                        placeholder="Mis. Ibu Ani, Rak Cat"
                        value={buyerNote}
                        onChange={(e) => setBuyerNote(e.target.value)}
                      />
                      <Input
                        label="Diskon Nota (Rp)"
                        inputMode="numeric"
                        placeholder="0"
                        value={cartDiscountInput}
                        onChange={(e) =>
                          setCartDiscountInput(e.target.value.replace(/\D/g, ''))
                        }
                      />
                    </div>

                    {selectedCustomer && loyaltyCfg?.enabled && maxRedeemablePoints > 0 && (
                      <Input
                        label={`Tukar Poin Member (saldo: ${maxRedeemablePoints} poin)`}
                        inputMode="numeric"
                        placeholder="0"
                        value={redeemPointsInput}
                        onChange={(e) =>
                          setRedeemPointsInput(e.target.value.replace(/\D/g, ''))
                        }
                        hint={`1 poin = ${formatRupiah(loyaltyCfg.point_value_rp)}`}
                      />
                    )}
                  </div>

                  {/* Summary & Payment */}
                  <div className="border-t border-[var(--border)] pt-3 space-y-3">
                    <div className="space-y-1 text-xs tabular-nums">
                      {(cartDiscountNum > 0 || pointsDiscountRp > 0) && (
                        <div className="flex items-center justify-between text-[var(--ink-muted)]">
                          <span>Subtotal</span>
                          <span>{formatRupiah(cartSubtotal)}</span>
                        </div>
                      )}
                      {cartDiscountNum > 0 && (
                        <div className="flex items-center justify-between text-[var(--success)]">
                          <span>Diskon Nota</span>
                          <span>-{formatRupiah(cartDiscountNum)}</span>
                        </div>
                      )}
                      {pointsDiscountRp > 0 && (
                        <div className="flex items-center justify-between text-[var(--success)]">
                          <span>Tukar {redeemPointsNum} Poin</span>
                          <span>-{formatRupiah(pointsDiscountRp)}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-lg font-extrabold text-[var(--ink)] pt-1">
                        <span>Total Bayar</span>
                        <span className="text-[var(--brand)]">{formatRupiah(cartTotal)}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {(['CASH', 'QRIS', 'TRANSFER', 'DEBT'] as PaymentMethod[]).map((m) => (
                        <Button
                          key={m}
                          size="md"
                          className="min-h-11"
                          disabled={m === 'DEBT' && !selectedCustomerId}
                          variant={payMethod === m ? 'primary' : 'outline'}
                          onClick={() => setPayMethod(m)}
                        >
                          {m === 'CASH'
                            ? 'Tunai'
                            : m === 'DEBT'
                              ? 'Kasbon'
                              : m}
                        </Button>
                      ))}
                    </div>

                    {payMethod === 'QRIS' && activeStore?.receipt_qr_text?.trim() && (
                      <Button
                        variant="secondary"
                        size="md"
                        className="w-full min-h-11"
                        leftIcon={<QrCode className="h-4 w-4" aria-hidden="true" />}
                        onClick={() => setQrisModalOpen(true)}
                      >
                        Tampilkan QRIS Toko di Layar HP
                      </Button>
                    )}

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
                            Kembalian:{' '}
                            <strong className="text-[var(--success)]">
                              {formatRupiah(changeAmount)}
                            </strong>
                          </p>
                        )}
                      </div>
                    )}

                    <div className="space-y-2 pt-1">
                      <Button
                        variant="outline"
                        size="lg"
                        className="w-full min-h-12"
                        loading={holdingCart}
                        disabled={checkingOut}
                        leftIcon={<Send className="h-4.5 w-4.5" aria-hidden="true" />}
                        onClick={() => void handleMobileHoldToDesktop()}
                      >
                        Kirim ke Kasir
                      </Button>
                      <Button
                        variant="success"
                        size="lg"
                        className="w-full min-h-12"
                        loading={checkingOut}
                        disabled={holdingCart}
                        leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
                        onClick={() => void handleMobileCheckout()}
                      >
                        Bayar ({paymentMethodLabel(payMethod)})
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </Card>
          </div>
        )}

        {/* MODE 5: RIWAYAT HARI INI, PARKIR & RINGKASAN OWNER */}
        {mode === 'history' && canPos && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-[var(--ink)]">
                Riwayat &amp; Pesanan Hari Ini
              </h2>
              <Button
                variant="outline"
                size="sm"
                loading={historyLoading}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void loadMobileHistory()}
              >
                Muat Ulang
              </Button>
            </div>

            {isStaffOwnerOrManager && ownerSummary && (
              <Card className="border-[var(--brand)]/35 bg-[var(--brand-soft)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--brand)] flex items-center gap-1.5">
                    <BarChart3 className="h-4 w-4" aria-hidden="true" />
                    Ringkasan Toko Hari Ini
                  </span>
                  <Badge tone="brand">{roleLabel(mobileStaffUser?.role)}</Badge>
                </div>
                <div className="text-2xl font-extrabold text-[var(--ink)] tabular-nums">
                  {formatRupiah(ownerSummary.revenue_total)}
                </div>
                <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
                  <div className="rounded-lg bg-[var(--surface)] p-2 border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">Nota</div>
                    <div className="font-extrabold text-[var(--ink)]">
                      {ownerSummary.transactions_count}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface)] p-2 border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">Stok Menipis</div>
                    <div className="font-extrabold text-[var(--warning)]">
                      {ownerSummary.low_stock_count}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface)] p-2 border border-[var(--border)]">
                    <div className="text-[10px] text-[var(--ink-muted)]">Parkir</div>
                    <div className="font-extrabold text-[var(--brand)]">
                      {ownerSummary.held_orders_count}
                    </div>
                  </div>
                </div>
              </Card>
            )}

            <Card padding="sm" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--ink)]">
                  Menunggu di Kasir Utama (Parkir)
                </h3>
                <Badge tone={heldList.length > 0 ? 'brand' : 'neutral'}>{heldList.length}</Badge>
              </div>
              {heldList.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-3 text-center">
                  Tidak ada keranjang parkir saat ini.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] text-xs">
                  {heldList.map((h) => (
                    <li key={h.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-[var(--ink)] truncate">
                          {h.notes || h.customer_name || h.invoice_no}
                        </p>
                        <p className="text-[11px] text-[var(--ink-subtle)]">
                          {h.user_name} · {formatTimeIndo(h.created_at)}
                        </p>
                      </div>
                      <span className="font-extrabold text-[var(--brand)] tabular-nums shrink-0">
                        {formatRupiah(h.grand_total)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card padding="sm" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--ink)]">Transaksi Selesai Hari Ini</h3>
                <Badge tone="neutral">{todaySales.length}</Badge>
              </div>
              {todaySales.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-4 text-center">
                  Belum ada transaksi selesai hari ini.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {todaySales.map((s) => (
                    <li key={s.id} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-[var(--ink)]">{s.invoice_no}</p>
                          <p className="text-[11px] text-[var(--ink-muted)]">
                            {s.user_name} · {formatTimeIndo(s.created_at)}
                          </p>
                        </div>
                        <span className="font-extrabold text-[var(--ink)] tabular-nums shrink-0">
                          {formatRupiah(s.grand_total)}
                        </span>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleSendWhatsAppReceipt(s.id)}
                        >
                          Kirim WA
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={remotePrintingId === s.id}
                          leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleRemotePrintReceipt(s.id)}
                        >
                          Cetak Kasir
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )}
      </main>

      {/* Staff PIN Dialog */}
      <Dialog
        open={pinDialogOpen}
        onClose={() => setPinDialogOpen(false)}
        title="Ganti Petugas"
        description="Masukkan PIN 4-6 digit."
        size="sm"
      >
        <div className="space-y-4">
          {mobileStaffUser && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs">
              <div>
                <div className="font-bold text-[var(--ink)]">{mobileStaffUser.full_name}</div>
                <div className="text-[var(--ink-muted)]">{roleLabel(mobileStaffUser.role)} aktif</div>
              </div>
              <Button variant="outline" size="sm" onClick={() => void handleStaffLogout()}>
                Keluar Staf
              </Button>
            </div>
          )}
          <PinPad
            value={staffPinInput}
            onChange={(val) => {
              setStaffPinInput(val);
              if (staffPinError) setStaffPinError(null);
            }}
            onSubmit={handleStaffPinSubmit}
            disabled={staffPinBusy}
            label="Ketuk PIN Petugas"
            error={staffPinError ?? undefined}
          />
        </div>
      </Dialog>

      {/* Store QRIS Display Modal */}
      <Dialog
        open={qrisModalOpen}
        onClose={() => setQrisModalOpen(false)}
        title="QRIS Pembayaran"
        description={`Total: ${formatRupiah(cartTotal)}`}
        size="sm"
      >
        <div className="flex flex-col items-center text-center space-y-4 py-2">
          <div className="text-lg font-extrabold text-[var(--brand)] tabular-nums">
            {formatRupiah(cartTotal)}
          </div>
          {qrisImgUrl ? (
            <img
              src={qrisImgUrl}
              alt="QRIS Pembayaran Toko"
              className="h-64 w-64 rounded-2xl border border-[var(--border)] bg-white p-3"
            />
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">
              Atur kode QRIS dulu di Pengaturan &gt; Struk &amp; Printer.
            </p>
          )}
          <p className="text-xs text-[var(--ink-muted)]">
            Minta pembeli scan, lalu klik Bayar setelah pembayaran masuk.
          </p>
          <Button className="w-full min-h-11" onClick={() => setQrisModalOpen(false)}>
            Tutup
          </Button>
        </div>
      </Dialog>

      {/* Fixed Touch Bottom Navigation Bar */}
      <nav
        aria-label="Navigasi mode HP"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
      >
        <div
          className="mx-auto grid max-w-lg gap-1"
          style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
        >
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
