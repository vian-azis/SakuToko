import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Flashlight,
  FlashlightOff,
  KeyRound,
  Landmark,
  LogOut,
  MapPin,
  Maximize2,
  MessageCircle,
  Minus,
  Package,
  Palette,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  ScanBarcode,
  Search,
  Send,
  Settings,
  ShoppingCart,
  Smartphone,
  Store,
  Trash2,
  UserCheck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  onMobileAuthExpired,
  resolveMediaUrl,
  useRealtimeEvents,
} from '../lib/api';
import {
  daysUntil,
  formatDateIndo,
  formatDateTimeIndo,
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
  Category,
  Customer,
  DashboardSummary,
  LoyaltySettings,
  PairExchangeResponse,
  PaymentMethod,
  Product,
  ProductDetail,
  RealtimeEvent,
  Sale,
  SaleDetail,
  StockOpname,
  StoreBankAccount,
  StoreProfile,
} from '../types';
import {
  Badge,
  BrandLogo,
  Button,
  Card,
  ColorThemePicker,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  PinPad,
  RupiahInput,
  Select,
  Spinner,
  StoreLogo,
  ThemeToggle,
} from '../components/ui';

type MobileMode = 'scan' | 'stock' | 'opname' | 'pos' | 'history' | 'settings';
type LiveCameraSupport = 'checking' | 'supported' | 'unsupported';

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<NativeBarcodeResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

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

const DESIRED_NATIVE_FORMATS = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'itf',
  'codabar',
  'qr_code',
] as const;

// Deduplicate single-use 6-digit pairing exchanges at module scope so React StrictMode
// double-mount never consumes the same QR code twice.
const inflightPairings = new Map<string, Promise<PairExchangeResponse>>();
const PAIRING_SUCCESS_CACHE_MS = 10_000;
const PAIRING_ERROR_DEDUP_MS = 1_500;

function exchangePairingDedup(
  cleanCode: string,
  deviceName: string,
  forceFresh = false,
): Promise<PairExchangeResponse> {
  if (forceFresh) {
    inflightPairings.delete(cleanCode);
  }
  const existing = inflightPairings.get(cleanCode);
  if (existing) return existing;

  const promise = api.mobile
    .exchangePairing({
      pairing_code: cleanCode,
      device_name: deviceName,
    })
    .then((res) => {
      setTimeout(() => {
        if (inflightPairings.get(cleanCode) === promise) {
          inflightPairings.delete(cleanCode);
        }
      }, PAIRING_SUCCESS_CACHE_MS);
      return res;
    })
    .catch((err) => {
      setTimeout(() => {
        if (inflightPairings.get(cleanCode) === promise) {
          inflightPairings.delete(cleanCode);
        }
      }, PAIRING_ERROR_DEDUP_MS);
      throw err;
    });

  inflightPairings.set(cleanCode, promise);
  return promise;
}

function formatExpiredPairingMessage(reason?: string): string {
  if (reason && /dicabut/i.test(reason)) {
    return 'Akses HP ini telah dicabut dari komputer kasir. Pindai QR baru untuk menyambung lagi.';
  }
  return 'Sesi HP sudah berakhir. Pindai QR baru dari komputer kasir.';
}

function hasBasicLiveCameraApi(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

async function detectLiveCameraSupport(): Promise<boolean> {
  if (!hasBasicLiveCameraApi()) {
    return false;
  }
  if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (devices.length > 0 && !devices.some((d) => d.kind === 'videoinput')) {
        return false;
      }
    } catch {
      // Ignore enumerateDevices errors and allow getUserMedia probe
    }
  }
  return true;
}

function isCameraNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const name =
    typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    /notfounderror|devicesnotfounderror|requested device not found|no camera|device not found|tidak ada kamera/i.test(
      msg,
    )
  );
}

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
    tierApplied = best.label || `Grosir >= ${formatNumber(best.min_qty)}`;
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
    const cleanHash = url.hash.includes('?') ? url.hash.slice(0, url.hash.indexOf('?')) : url.hash;
    window.history.replaceState({}, '', url.pathname + url.search + cleanHash);
  } catch {
    // Ignore history API restriction
  }
}

async function scanBarcodeFromImageFile(file: File, containerId: string): Promise<string> {
  const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
  const formatsToSupport = [
    Html5QrcodeSupportedFormats.QR_CODE,
    Html5QrcodeSupportedFormats.EAN_13,
    Html5QrcodeSupportedFormats.EAN_8,
    Html5QrcodeSupportedFormats.UPC_A,
    Html5QrcodeSupportedFormats.UPC_E,
    Html5QrcodeSupportedFormats.CODE_128,
    Html5QrcodeSupportedFormats.CODE_39,
    Html5QrcodeSupportedFormats.ITF,
    Html5QrcodeSupportedFormats.CODABAR,
  ];
  const scanner = new Html5Qrcode(containerId, {
    formatsToSupport,
    verbose: false,
  });
  try {
    return await scanner.scanFile(file, false);
  } finally {
    try {
      scanner.clear();
    } catch {
      // Ignore cleanup errors
    }
  }
}

interface ScannerWidgetProps {
  onDetected: (barcode: string) => void;
  paused?: boolean;
  showManualInput?: boolean;
  cameraSupport: LiveCameraSupport;
  onCameraUnsupported: () => void;
  onClose?: () => void;
}

function BarcodeScannerWidget({
  onDetected,
  paused = false,
  showManualInput = true,
  cameraSupport,
  onCameraUnsupported,
  onClose,
}: ScannerWidgetProps) {
  const addToast = useAppStore((s) => s.addToast);
  const rawId = useId();
  const cleanId = useMemo(() => rawId.replace(/[^a-zA-Z0-9_-]/g, ''), [rawId]);
  const html5RegionId = `tl-cam-${cleanId}`;
  const photoRegionId = `tl-photo-${cleanId}`;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const html5ScannerRef = useRef<{ stop: () => Promise<void>; clear: () => void } | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const mountedRef = useRef(true);
  const startEpochRef = useRef(0);
  const autoStartedRef = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const onCameraUnsupportedRef = useRef(onCameraUnsupported);
  onCameraUnsupportedRef.current = onCameraUnsupported;

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [photoScanning, setPhotoScanning] = useState(false);
  const [cameraPermissionHint, setCameraPermissionHint] = useState<string | null>(null);
  const [engineMode, setEngineMode] = useState<'native' | 'html5' | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualCode, setManualCode] = useState('');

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
      onDetectedRef.current(code);
    },
    [],
  );

  const stopCamera = useCallback(async () => {
    startEpochRef.current += 1;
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
      const scanner = html5ScannerRef.current;
      html5ScannerRef.current = null;
      try {
        await scanner.stop();
      } catch {
        // Ignore stop errors if already stopped
      }
      try {
        scanner.clear();
      } catch {
        // Ignore clear errors
      }
    }
    if (mountedRef.current) {
      setCameraActive(false);
      setCameraStarting(false);
      setEngineMode(null);
      setTorchSupported(false);
      setTorchOn(false);
    }
  }, []);

  // Clean up tracks cleanly on unmount or tab switch
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void stopCamera();
    };
  }, [stopCamera]);

  const startCamera = useCallback(async () => {
    if (!hasBasicLiveCameraApi() || !mountedRef.current) {
      onCameraUnsupportedRef.current();
      return;
    }

    await stopCamera();
    if (!mountedRef.current) return;

    const epoch = startEpochRef.current + 1;
    startEpochRef.current = epoch;
    setCameraStarting(true);
    setCameraPermissionHint(null);

    const isStale = () => !mountedRef.current || epoch !== startEpochRef.current;

    // 1. Prefer native BarcodeDetector when available and supports both 1D barcodes & QR codes
    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
    ).BarcodeDetector;

    let nativeFormats: string[] | null = null;
    if (DetectorCtor) {
      try {
        if (typeof DetectorCtor.getSupportedFormats === 'function') {
          const supported = await DetectorCtor.getSupportedFormats();
          const filtered = DESIRED_NATIVE_FORMATS.filter((f) => supported.includes(f));
          if (filtered.includes('qr_code') && filtered.includes('ean_13')) {
            nativeFormats = filtered;
          }
        } else {
          nativeFormats = [...DESIRED_NATIVE_FORMATS];
        }
      } catch {
        nativeFormats = null;
      }
    }

    if (DetectorCtor && nativeFormats) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (isStale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setEngineMode('native');
        setCameraActive(true);
        setCameraStarting(false);

        await new Promise((r) => requestAnimationFrame(r));
        if (isStale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }

        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          try {
            const caps = track.getCapabilities() as TorchCapabilities;
            setTorchSupported(Boolean(caps.torch));
          } catch {
            setTorchSupported(false);
          }
        }

        const detector = new DetectorCtor({ formats: nativeFormats });
        let busy = false;
        const scanLoop = () => {
          if (isStale() || !streamRef.current) return;
          if (!pausedRef.current && !busy && videoRef.current && videoRef.current.readyState >= 2) {
            busy = true;
            detector
              .detect(videoRef.current)
              .then((results) => {
                if (isStale()) return;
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
        if (isStale()) return;
        await stopCamera();
        if (!mountedRef.current) return;
        if (isCameraNotFoundError(err)) {
          onCameraUnsupportedRef.current();
          return;
        }
        setCameraPermissionHint(
          'Izin kamera belum aktif. Ketuk tombol di bawah untuk mengizinkan kamera.',
        );
        return;
      }
    }

    // 2. Fallback to html5-qrcode supporting 1D barcodes & 2D QR codes
    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      if (isStale()) return;

      const formatsToSupport = [
        Html5QrcodeSupportedFormats.QR_CODE,
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.ITF,
        Html5QrcodeSupportedFormats.CODABAR,
      ];

      setEngineMode('html5');
      setCameraActive(true);
      // Wait 2 animation frames so container width is settled before html5-qrcode measures it
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (isStale()) return;

      const qr = new Html5Qrcode(html5RegionId, {
        formatsToSupport,
        verbose: false,
      });
      html5ScannerRef.current = qr;

      const scanConfig = {
        fps: 10,
        qrbox: (viewfinderWidth: number, viewfinderHeight: number) => ({
          width: Math.min(260, Math.max(170, Math.floor(viewfinderWidth * 0.74))),
          height: Math.min(132, Math.max(96, Math.floor(viewfinderHeight * 0.62))),
        }),
      };

      const onDecoded = (decodedText: string) => {
        if (!pausedRef.current && !isStale()) emitBarcode(decodedText);
      };

      try {
        await qr.start({ facingMode: 'environment' }, scanConfig, onDecoded, () => undefined);
      } catch (firstErr) {
        if (isStale()) {
          await qr.stop().catch(() => undefined);
          try {
            qr.clear();
          } catch {
            // Ignore clear error
          }
          return;
        }
        const firstName =
          firstErr && typeof firstErr === 'object' && 'name' in firstErr
            ? String((firstErr as { name?: unknown }).name)
            : '';
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (firstName === 'OverconstrainedError' || /overconstrained/i.test(firstMsg)) {
          await qr.start({ facingMode: 'user' }, scanConfig, onDecoded, () => undefined);
        } else {
          throw firstErr;
        }
      }

      if (isStale()) {
        await qr.stop().catch(() => undefined);
        try {
          qr.clear();
        } catch {
          // Ignore clear error
        }
        return;
      }
      // Enforce full-bleed cover sizing on injected video element so no black side strip appears
      const regionEl = document.getElementById(html5RegionId);
      const injectedVideo = regionEl?.querySelector('video');
      if (injectedVideo) {
        injectedVideo.style.width = '100%';
        injectedVideo.style.height = '100%';
        injectedVideo.style.objectFit = 'cover';
        injectedVideo.style.display = 'block';
      }
      setCameraStarting(false);
    } catch (err) {
      if (isStale()) return;
      await stopCamera();
      if (!mountedRef.current) return;
      if (isCameraNotFoundError(err)) {
        onCameraUnsupportedRef.current();
        return;
      }
      setCameraPermissionHint(
        'Izin kamera belum aktif. Ketuk tombol di bawah untuk mengizinkan kamera.',
      );
    }
  }, [emitBarcode, html5RegionId, stopCamera]);

  // Auto-request camera permission / start live camera when live camera is supported
  useEffect(() => {
    if (cameraSupport !== 'supported' || autoStartedRef.current) return;
    let active = true;

    const tryAutoStart = async () => {
      try {
        if (navigator.permissions?.query) {
          const perm = await navigator.permissions.query({
            name: 'camera' as PermissionName,
          });
          if (!active || !mountedRef.current || autoStartedRef.current) return;
          if (perm.state === 'denied') {
            autoStartedRef.current = true;
            setCameraPermissionHint(
              'Izin kamera diblokir browser. Izinkan kamera lalu ketuk tombol di bawah.',
            );
            return;
          }
        }
      } catch {
        // Safari/Firefox may not support camera permission query; proceed to getUserMedia popup
      }
      if (!active || !mountedRef.current || autoStartedRef.current) return;
      autoStartedRef.current = true;
      void startCamera();
    };

    void tryAutoStart();
    return () => {
      active = false;
    };
  }, [cameraSupport, startCamera]);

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

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    emitBarcode(manualCode);
    setManualCode('');
  };

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoScanning(true);
    try {
      const decoded = await scanBarcodeFromImageFile(file, photoRegionId);
      if (decoded?.trim()) {
        emitBarcode(decoded);
      } else {
        playBeep('error');
        addToast({
          title: 'Barcode tidak terbaca',
          description: 'Pastikan barcode fokus, tidak silau, dan cukup cahaya.',
          tone: 'warning',
        });
      }
    } catch {
      playBeep('error');
      addToast({
        title: 'Barcode tidak terbaca di foto',
        description: 'Coba foto lebih dekat & fokus, atau ketik kodenya secara manual.',
        tone: 'warning',
      });
    } finally {
      if (mountedRef.current) setPhotoScanning(false);
    }
  };

  const hiddenPhotoElements = (
    <>
      <div id={photoRegionId} className="hidden" aria-hidden="true" />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void handlePhotoFileChange(e)}
      />
    </>
  );

  const manualForm = showManualInput ? (
    <form onSubmit={handleManualSubmit} className="flex gap-2">
      <Input
        placeholder="Ketik barcode atau kode barang..."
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
  ) : null;

  // Hide live camera when unsupported (e.g. HTTP LAN), while keeping photo-snap barcode fallback!
  if (cameraSupport !== 'supported') {
    return (
      <div className="space-y-3">
        {hiddenPhotoElements}
        {cameraSupport === 'unsupported' && (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-[var(--ink)]">Foto Barcode (WiFi Lokal)</p>
              <p className="text-[11px] text-[var(--ink-muted)] leading-snug">
                Jepret foto barcode barang langsung dari kamera HP.
              </p>
            </div>
            <Button
              variant="secondary"
              size="md"
              className="min-h-11 shrink-0"
              loading={photoScanning}
              disabled={paused}
              leftIcon={<Camera className="h-4 w-4" aria-hidden="true" />}
              onClick={() => photoInputRef.current?.click()}
            >
              Foto Barcode
            </Button>
          </div>
        )}
        {manualForm}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {hiddenPhotoElements}
      {cameraActive ? (
        <div className="relative overflow-hidden rounded-2xl border border-[var(--border)] bg-[#071412] text-white">
          <style>{`#${html5RegionId}{width:100%!important;height:13rem!important;position:relative!important;}#${html5RegionId} video{width:100%!important;height:13rem!important;object-fit:cover!important;display:block!important;}#${html5RegionId}>div{width:100%!important;}`}</style>
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className={`h-52 w-full object-cover ${
              engineMode === 'native' ? 'block' : 'hidden'
            }`}
          />
          <div
            id={html5RegionId}
            className={`w-full h-52 overflow-hidden [&_video]:w-full! [&_video]:h-52! [&_video]:object-cover! [&_video]:block! [&>div]:w-full! ${
              engineMode === 'html5' ? 'block' : 'hidden'
            }`}
          />

          {engineMode === 'native' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-28 w-60 rounded-xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
                <div className="mt-14 h-0.5 w-full bg-teal-400/80 animate-pulse" />
              </div>
            </div>
          )}

          <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
            <span className="rounded-full bg-black/75 px-2.5 py-1 text-[10px] font-semibold text-teal-200">
              Kamera Aktif · Barcode &amp; QR
            </span>
            <div className="flex items-center gap-1.5">
              {torchSupported && (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  aria-label={torchOn ? 'Matikan senter' : 'Nyalakan senter'}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-black/75 text-white cursor-pointer"
                >
                  {torchOn ? (
                    <FlashlightOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Flashlight className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void stopCamera();
                  onClose?.();
                }}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-black/75 px-3.5 text-xs font-semibold text-white cursor-pointer"
              >
                <CameraOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tutup Kamera</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] shrink-0">
                <Camera className="h-4.5 w-4.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-[var(--ink)]">Kamera Barcode &amp; QR</p>
                <p className="text-[11px] text-[var(--ink-muted)] leading-snug">
                  {cameraStarting
                    ? 'Meminta izin kamera...'
                    : cameraPermissionHint || 'Arahkan kamera ke barcode atau kode QR.'}
                </p>
              </div>
            </div>
            {onClose && (
              <button
                type="button"
                aria-label="Tutup kamera"
                onClick={onClose}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="primary"
              size="md"
              className="w-full min-h-11"
              loading={cameraStarting}
              leftIcon={<Camera className="h-4 w-4" aria-hidden="true" />}
              onClick={() => void startCamera()}
            >
              Aktifkan Kamera
            </Button>
            <Button
              variant="outline"
              size="md"
              className="w-full min-h-11"
              loading={photoScanning}
              disabled={paused}
              leftIcon={<ScanBarcode className="h-4 w-4" aria-hidden="true" />}
              onClick={() => photoInputRef.current?.click()}
            >
              Foto Barcode
            </Button>
          </div>
        </div>
      )}

      {manualForm}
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
  const updateDeviceInfo = useAppStore((s) => s.updateDeviceInfo);
  const clearDevicePairing = useAppStore((s) => s.clearDevicePairing);
  const clearSession = useAppStore((s) => s.clearSession);
  const setMobileStaff = useAppStore((s) => s.setMobileStaff);
  const clearMobileStaff = useAppStore((s) => s.clearMobileStaff);
  const addToast = useAppStore((s) => s.addToast);

  // Pairing & Session Verification State
  const [pendingUrlCode, setPendingUrlCode] = useState(() => extractPairingCodeFromUrl());
  const [pairingCode, setPairingCode] = useState(() => extractPairingCodeFromUrl());
  const [deviceName, setDeviceName] = useState(() => detectDeviceName());
  const [pairingBusy, setPairingBusy] = useState(() => extractPairingCodeFromUrl().length === 6);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairedStoreName, setPairedStoreName] = useState('');
  const [pairedStoreLogoPath, setPairedStoreLogoPath] = useState<string | null>(null);
  const [verifiedDeviceToken, setVerifiedDeviceToken] = useState<string | null>(null);
  const [verifyingSession, setVerifyingSession] = useState(
    () => Boolean(useAppStore.getState().deviceToken) && extractPairingCodeFromUrl().length !== 6,
  );
  const [sessionNetworkError, setSessionNetworkError] = useState<string | null>(null);
  const [verifyRetryTick, setVerifyRetryTick] = useState(0);
  const [wsDisconnectedLong, setWsDisconnectedLong] = useState(false);
  const [reloadingData, setReloadingData] = useState(false);
  const [liveCameraSupport, setLiveCameraSupport] = useState<LiveCameraSupport>(() =>
    hasBasicLiveCameraApi() ? 'checking' : 'unsupported',
  );
  const handleCameraUnsupported = useCallback(() => {
    setLiveCameraSupport('unsupported');
  }, []);

  // Automatically detect live camera capability once at page level
  useEffect(() => {
    let active = true;
    if (!hasBasicLiveCameraApi()) {
      setLiveCameraSupport('unsupported');
      return;
    }
    detectLiveCameraSupport()
      .then((supported) => {
        if (!active) return;
        setLiveCameraSupport(supported ? 'supported' : 'unsupported');
      })
      .catch(() => {
        if (!active) return;
        setLiveCameraSupport('unsupported');
      });
    return () => {
      active = false;
    };
  }, []);

  const isPairedReady = Boolean(
    deviceToken && verifiedDeviceToken === deviceToken && pendingUrlCode.length !== 6,
  );

  // Staff PIN Switcher
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [staffPinInput, setStaffPinInput] = useState('');
  const [staffPinBusy, setStaffPinBusy] = useState(false);
  const [staffPinError, setStaffPinError] = useState<string | null>(null);

  // Store profile, categories, customers & loyalty for mobile POS
  const [remoteStore, setRemoteStore] = useState<StoreProfile | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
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
    return 'settings';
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
  const [lookupResults, setLookupResults] = useState<ProductDetail[]>([]);
  const [lookupTotal, setLookupTotal] = useState(0);
  const [lookupPage, setLookupPage] = useState(1);
  const [lookupLoadingMore, setLookupLoadingMore] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupBrowseFilter, setLookupBrowseFilter] = useState<'low' | 'newest'>('low');
  const [lookupShowingFallbackNewest, setLookupShowingFallbackNewest] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState<ProductDetail | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const lookupSeqRef = useRef(0);

  // Mode 3: Cek Stok Fisik
  const [opnames, setOpnames] = useState<StockOpname[]>([]);
  const [selectedOpnameId, setSelectedOpnameId] = useState('');
  const [opnameSearchQuery, setOpnameSearchQuery] = useState('');
  const [opnameSearchResults, setOpnameSearchResults] = useState<ProductDetail[]>([]);
  const [opnameSearching, setOpnameSearching] = useState(false);
  const [opnameProduct, setOpnameProduct] = useState<ProductDetail | null>(null);
  const [opnameQty, setOpnameQty] = useState('0');
  const [opnameNote, setOpnameNote] = useState('');
  const [opnameSaving, setOpnameSaving] = useState(false);
  const [opnameHistory, setOpnameHistory] = useState<
    { name: string; qty: number; unit: string; ts: string }[]
  >([]);

  // Mode 4: Kasir HP
  const [posQuery, setPosQuery] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [posResults, setPosResults] = useState<ProductDetail[]>([]);
  const [posTotal, setPosTotal] = useState(0);
  const [posPage, setPosPage] = useState(1);
  const [posLoadingMore, setPosLoadingMore] = useState(false);
  const [posError, setPosError] = useState<string | null>(null);
  const [posSearching, setPosSearching] = useState(false);
  const [posScannerOpen, setPosScannerOpen] = useState(false);
  const [posPhotoScanning, setPosPhotoScanning] = useState(false);
  const posPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const posPhotoRawId = useId();
  const posPhotoRegionId = useMemo(
    () => `tl-pos-photo-${posPhotoRawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [posPhotoRawId],
  );
  const posSearchSeqRef = useRef(0);
  const productDetailCacheRef = useRef<Map<string, ProductDetail>>(new Map());
  const [cartSheetOpen, setCartSheetOpen] = useState(false);
  const [clearCartConfirmOpen, setClearCartConfirmOpen] = useState(false);

  const [cart, setCart] = useState<MobileCartLine[]>(() => loadSavedMobileCart());
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [cartDiscountRp, setCartDiscountRp] = useState<number>(0);
  const [supervisorPin, setSupervisorPin] = useState('');
  const [redeemPointsInput, setRedeemPointsInput] = useState('');
  const [buyerNote, setBuyerNote] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [cashReceivedRp, setCashReceivedRp] = useState<number>(0);
  const [bankAccounts, setBankAccounts] = useState<StoreBankAccount[]>([]);
  const [selectedBankAccountId, setSelectedBankAccountId] = useState<string>('');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);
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
  const [historyDetail, setHistoryDetail] = useState<SaleDetail | null>(null);
  const [historyDetailLoading, setHistoryDetailLoading] = useState(false);
  const [deleteHoldTarget, setDeleteHoldTarget] = useState<Sale | null>(null);
  const [deletingHold, setDeletingHold] = useState(false);

  // Persist mobile cart locally so brief WiFi drops never lose active order
  useEffect(() => {
    try {
      window.localStorage.setItem(MOBILE_CART_KEY, JSON.stringify(cart));
    } catch {
      // Ignore quota errors
    }
  }, [cart]);

  // Listen for runtime 401 / WS 4001 mobile session expiration
  useEffect(() => {
    return onMobileAuthExpired((reason) => {
      setVerifiedDeviceToken(null);
      setVerifyingSession(false);
      setSessionNetworkError(null);
      setPairingError(formatExpiredPairingMessage(reason));
      playBeep('error');
    });
  }, []);

  // Auto-pair whenever URL contains ?code=XXXXXX, ALWAYS clearing any stale tokens first!
  useEffect(() => {
    const urlCode = extractPairingCodeFromUrl();
    if (urlCode.length !== 6) {
      if (pendingUrlCode) setPendingUrlCode('');
      return;
    }

    let active = true;
    setPendingUrlCode(urlCode);
    setPairingCode(urlCode);
    setPairingBusy(true);
    setPairingError(null);
    setSessionNetworkError(null);
    setVerifiedDeviceToken(null);

    // Wipe any stale deviceToken, mobileStaffToken, or desktop token before exchanging new QR code
    clearDevicePairing();
    clearSession();

    const targetName = deviceName.trim() || detectDeviceName();
    exchangePairingDedup(urlCode, targetName, false)
      .then((res) => {
        if (!active) return;
        setDevicePairing(res.token, res.device);
        setVerifiedDeviceToken(res.token);
        setPairedStoreName(res.store_name || '');
        setPairedStoreLogoPath(res.store_logo_path ?? null);
        setPendingUrlCode('');
        setPairingBusy(false);
        setVerifyingSession(false);
        clearCodeFromUrl();
        playBeep('success');
        addToast({
          title: 'HP Berhasil Terhubung!',
          description: res.store_name ? `Tersambung ke ${res.store_name}` : 'Siap digunakan.',
          tone: 'success',
        });
      })
      .catch((err) => {
        if (!active) return;
        setPendingUrlCode('');
        setPairingBusy(false);
        setVerifyingSession(false);
        clearCodeFromUrl();
        playBeep('error');
        setPairingError(
          err instanceof ApiError
            ? err.message
            : 'Kode sambung tidak valid atau sudah kedaluwarsa. Buat QR baru di komputer.',
        );
      });

    return () => {
      active = false;
    };
    // Run once on mount for URL pairing code
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Validate existing deviceToken on mount (when no new ?code= in URL) via /api/wifi/me
  useEffect(() => {
    if (pendingUrlCode.length === 6) return;
    if (!deviceToken) {
      setVerifyingSession(false);
      setVerifiedDeviceToken(null);
      setSessionNetworkError(null);
      return;
    }
    if (verifiedDeviceToken === deviceToken) {
      setVerifyingSession(false);
      return;
    }

    let active = true;
    setVerifyingSession(true);
    setSessionNetworkError(null);

    api.mobile
      .me()
      .then((res) => {
        if (!active) return;
        updateDeviceInfo(res.device);
        if (!res.staff_user && useAppStore.getState().mobileStaffToken) {
          clearMobileStaff();
        }
        if (res.store_name) {
          setPairedStoreName(res.store_name);
        }
        if (res.store_logo_path !== undefined) {
          setPairedStoreLogoPath(res.store_logo_path ?? null);
        }
        setVerifiedDeviceToken(deviceToken);
        setVerifyingSession(false);
        setSessionNetworkError(null);
      })
      .catch((err) => {
        if (!active) return;
        setVerifyingSession(false);
        if (err instanceof ApiError && err.status === 401) {
          clearDevicePairing();
          setVerifiedDeviceToken(null);
          setPairingError(formatExpiredPairingMessage(err.message));
        } else {
          setSessionNetworkError(
            err instanceof ApiError
              ? err.message
              : 'Tidak dapat terhubung ke komputer kasir. Cek WiFi lalu coba lagi.',
          );
        }
      });

    return () => {
      active = false;
    };
  }, [
    pendingUrlCode,
    deviceToken,
    verifiedDeviceToken,
    verifyRetryTick,
    updateDeviceInfo,
    clearMobileStaff,
    clearDevicePairing,
  ]);

  const handleManualExchangePairing = useCallback(
    async (codeToUse: string) => {
      const clean = codeToUse.replace(/\D/g, '').slice(0, 6);
      if (clean.length !== 6) {
        setPairingError('Masukkan 6 digit kode sambung dari layar komputer.');
        return;
      }
      setPairingBusy(true);
      setPairingError(null);
      setSessionNetworkError(null);
      clearDevicePairing();
      clearSession();
      try {
        const res = await exchangePairingDedup(
          clean,
          deviceName.trim() || detectDeviceName(),
          true,
        );
        setDevicePairing(res.token, res.device);
        setVerifiedDeviceToken(res.token);
        setPairedStoreName(res.store_name || '');
        setPairedStoreLogoPath(res.store_logo_path ?? null);
        setPendingUrlCode('');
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
            : 'Kode sambung tidak valid atau sudah kedaluwarsa. Buat QR baru di komputer.',
        );
      } finally {
        setPairingBusy(false);
      }
    },
    [deviceName, setDevicePairing, clearDevicePairing, clearSession, addToast],
  );

  // Fetch products helper for Kasir (newest or filtered, with category & pagination)
  const fetchPosProducts = useCallback(
    async (queryText: string, categoryId = '', page = 1, append = false) => {
      const seq = ++posSearchSeqRef.current;
      if (append) {
        setPosLoadingMore(true);
      } else {
        setPosSearching(true);
        setPosError(null);
      }
      try {
        const trimmed = queryText.trim();
        const res = await api.products.list(
          {
            search: trimmed || undefined,
            category_id: categoryId || undefined,
            sort_by: 'newest',
            page,
            page_size: 20,
          },
          true,
        );
        for (const item of res.items) {
          productDetailCacheRef.current.set(item.id, item);
        }
        if (seq === posSearchSeqRef.current) {
          setPosTotal(res.total);
          setPosPage(page);
          setPosError(null);
          if (append) {
            setPosResults((prev) => {
              const seen = new Set(prev.map((x) => x.id));
              return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
            });
          } else {
            setPosResults(res.items);
          }
        }
        return res.items;
      } catch (err) {
        if (seq === posSearchSeqRef.current) {
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Gagal memuat daftar barang. Periksa sambungan WiFi ke komputer kasir.';
          setPosError(msg);
          if (append) {
            addToast({ title: 'Gagal memuat barang lainnya', description: msg, tone: 'error' });
          }
        }
        return null;
      } finally {
        if (seq === posSearchSeqRef.current) {
          setPosSearching(false);
          setPosLoadingMore(false);
        }
      }
    },
    [addToast],
  );

  // Fetch products helper for Cek Stok (with low-stock fallback, pagination & explicit error)
  const fetchLookupProducts = useCallback(
    async (
      queryText: string,
      browseFilter: 'low' | 'newest',
      page = 1,
      append = false,
    ) => {
      const seq = ++lookupSeqRef.current;
      if (append) {
        setLookupLoadingMore(true);
      } else {
        setLookupBusy(true);
        setLookupError(null);
      }
      try {
        const trimmed = queryText.trim();
        let res;
        let showingFallback = false;
        if (trimmed) {
          res = await api.products.list({ search: trimmed, page, page_size: 16 }, true);
        } else if (browseFilter === 'low') {
          const lowRes = await api.products.list(
            { low_stock_only: true, page, page_size: 16 },
            true,
          );
          if (seq !== lookupSeqRef.current) return null;
          if (lowRes.items.length > 0 || page > 1) {
            res = lowRes;
          } else {
            showingFallback = true;
            res = await api.products.list({ sort_by: 'newest', page, page_size: 16 }, true);
          }
        } else {
          res = await api.products.list({ sort_by: 'newest', page, page_size: 16 }, true);
        }
        for (const item of res.items) {
          productDetailCacheRef.current.set(item.id, item);
        }
        if (seq === lookupSeqRef.current) {
          setLookupShowingFallbackNewest(showingFallback);
          setLookupTotal(res.total);
          setLookupPage(page);
          setLookupError(null);
          if (append) {
            setLookupResults((prev) => {
              const seen = new Set(prev.map((x) => x.id));
              return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
            });
          } else {
            setLookupResults(res.items);
          }
        }
        return res.items;
      } catch (err) {
        if (seq === lookupSeqRef.current) {
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Gagal memuat daftar stok. Periksa sambungan WiFi ke komputer kasir.';
          setLookupError(msg);
          if (append) {
            addToast({ title: 'Gagal memuat stok lainnya', description: msg, tone: 'error' });
          }
        }
        return null;
      } finally {
        if (seq === lookupSeqRef.current) {
          setLookupBusy(false);
          setLookupLoadingMore(false);
        }
      }
    },
    [addToast],
  );

  // Show actionable warning strip if WebSocket stays disconnected for >5s
  useEffect(() => {
    if (!isPairedReady || wsConnected) {
      setWsDisconnectedLong(false);
      return;
    }
    const timer = setTimeout(() => setWsDisconnectedLong(true), 5000);
    return () => clearTimeout(timer);
  }, [isPairedReady, wsConnected]);

  // Load store profile, categories, customers, loyalty settings after verified pairing
  useEffect(() => {
    if (!isPairedReady) return;
    api.store
      .get(true)
      .then(setRemoteStore)
      .catch(() => undefined);
    if (canPos || canViewStock) {
      api.categories
        .list(false)
        .then((cats) => setCategories(cats.filter((c) => c.is_active !== false)))
        .catch(() => undefined);
    }
    if (canPos) {
      api.customers
        .list('', false, true)
        .then(setCustomers)
        .catch(() => undefined);
      api.store
        .getLoyaltySettings(true)
        .then(setLoyaltyCfg)
        .catch(() => undefined);
      api.bankAccounts
        .list(false, true)
        .then((accounts) => {
          setBankAccounts(accounts);
          setSelectedBankAccountId((prev) => {
            if (prev && accounts.some((a) => a.id === prev)) return prev;
            return accounts.find((a) => a.is_default)?.id ?? accounts[0]?.id ?? '';
          });
        })
        .catch(() => undefined);
    }
  }, [isPairedReady, canPos, canViewStock, mobileStaffUser?.id]);

  // Debounced live search & immediate preload of newest products in Kasir
  useEffect(() => {
    if (!isPairedReady || !canPos) return;
    const trimmed = posQuery.trim();
    const delay = trimmed ? 220 : 0;
    const timer = setTimeout(() => {
      void fetchPosProducts(trimmed, selectedCategoryId, 1, false);
    }, delay);
    return () => clearTimeout(timer);
  }, [isPairedReady, canPos, posQuery, selectedCategoryId, mobileStaffUser?.id, fetchPosProducts]);

  // Live search + immediate newest/low-stock preload in Cek Stok (no blank empty state!)
  useEffect(() => {
    if (!isPairedReady || !canViewStock || mode !== 'stock') return;
    const trimmed = lookupQuery.trim();
    const delay = trimmed ? 220 : 0;
    const timer = setTimeout(() => {
      void fetchLookupProducts(trimmed, lookupBrowseFilter, 1, false);
    }, delay);
    return () => clearTimeout(timer);
  }, [isPairedReady, canViewStock, mode, lookupQuery, lookupBrowseFilter, fetchLookupProducts]);

  // Debounced product name search in Cek Fisik (for unbarcoded items)
  useEffect(() => {
    if (!isPairedReady || !canOpname || mode !== 'opname') return;
    const trimmed = opnameSearchQuery.trim();
    if (!trimmed) {
      setOpnameSearchResults([]);
      setOpnameSearching(false);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      setOpnameSearching(true);
      try {
        const res = await api.products.list({ search: trimmed, page_size: 8 }, true);
        if (active) setOpnameSearchResults(res.items);
      } catch {
        if (active) setOpnameSearchResults([]);
      } finally {
        if (active) setOpnameSearching(false);
      }
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isPairedReady, canOpname, mode, opnameSearchQuery]);

  // Close cart sheet when Escape is pressed or when cart becomes empty
  useEffect(() => {
    if (cart.length === 0 && cartSheetOpen) {
      setCartSheetOpen(false);
    }
  }, [cart.length, cartSheetOpen]);

  // Lock background page scroll while Cart Sheet is open (prevents iOS background scroll leak)
  useEffect(() => {
    if (!cartSheetOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [cartSheetOpen]);

  useEffect(() => {
    if (!cartSheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !qrisModalOpen && !clearCartConfirmOpen) {
        setCartSheetOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cartSheetOpen, qrisModalOpen, clearCartConfirmOpen]);

  // Resolve uploaded Store QRIS image or fallback auto-generated QR from qris_text
  const activeStore = remoteStore ?? store;
  const storeQrisImageUrl = resolveMediaUrl(activeStore?.qris_image_path ?? null);
  const [disconnectConfirmOpen, setDisconnectConfirmOpen] = useState(false);
  useEffect(() => {
    const qrText = activeStore?.qris_text?.trim();
    if (storeQrisImageUrl || !qrText || (payMethod !== 'QRIS' && !qrisModalOpen)) {
      setQrisImgUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(qrText, { width: 320, margin: 2 })
      .then((url) => {
        if (active) setQrisImgUrl(url);
      })
      .catch(() => {
        if (active) setQrisImgUrl('');
      });
    return () => {
      active = false;
    };
  }, [storeQrisImageUrl, qrisModalOpen, payMethod, activeStore?.qris_text]);

  const effectiveQrisSrc = storeQrisImageUrl || qrisImgUrl || null;
  const defaultBankAccountId = useMemo(
    () => bankAccounts.find((a) => a.is_default)?.id ?? bankAccounts[0]?.id ?? '',
    [bankAccounts],
  );

  const handleCopyMobileBank = useCallback(
    async (acc: StoreBankAccount) => {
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
    },
    [addToast],
  );

  // Load history + parked orders (+ owner summary if OWNER/MANAGER) when entering history tab
  const loadMobileHistory = useCallback(async () => {
    if (!isPairedReady || !canPos) return;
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
  }, [isPairedReady, canPos, isStaffOwnerOrManager]);

  useEffect(() => {
    if (mode === 'history' && isPairedReady) {
      void loadMobileHistory();
    }
  }, [mode, isPairedReady, loadMobileHistory]);

  const handleOpenHistoryDetail = async (saleId: string) => {
    setHistoryDetailLoading(true);
    try {
      const detail = await api.sales.get(saleId, true);
      setHistoryDetail(detail);
    } catch (err) {
      addToast({
        title: 'Gagal memuat detail transaksi',
        description: err instanceof ApiError ? err.message : 'Coba muat ulang.',
        tone: 'error',
      });
    } finally {
      setHistoryDetailLoading(false);
    }
  };

  const handleConfirmDeleteHold = async () => {
    if (!deleteHoldTarget) return;
    setDeletingHold(true);
    try {
      await api.sales.deleteHold(deleteHoldTarget.id, true);
      setHeldList((prev) => prev.filter((h) => h.id !== deleteHoldTarget.id));
      if (historyDetail?.sale.id === deleteHoldTarget.id) {
        setHistoryDetail(null);
      }
      setDeleteHoldTarget(null);
      addToast({ title: 'Pesanan tertahan dihapus', tone: 'success' });
    } catch (err) {
      addToast({
        title: 'Gagal menghapus pesanan tertahan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setDeletingHold(false);
    }
  };

  const handleReloadMobileData = useCallback(async () => {
    setReloadingData(true);
    try {
      const [meRes, storeRes] = await Promise.all([
        api.mobile.me().catch(() => null),
        api.store.get(true).catch(() => null),
      ]);
      if (meRes) {
        updateDeviceInfo(meRes.device);
        if (meRes.store_name) setPairedStoreName(meRes.store_name);
        if (meRes.store_logo_path !== undefined) {
          setPairedStoreLogoPath(meRes.store_logo_path ?? null);
        }
      }
      if (storeRes) setRemoteStore(storeRes);
      productDetailCacheRef.current.clear();
      if (canPos || canViewStock) {
        api.categories
          .list(false)
          .then((cats) => setCategories(cats.filter((c) => c.is_active !== false)))
          .catch(() => undefined);
      }
      if (canPos) {
        void Promise.all([
          api.customers.list('', false, true).then(setCustomers).catch(() => undefined),
          api.store.getLoyaltySettings(true).then(setLoyaltyCfg).catch(() => undefined),
          api.bankAccounts.list(false, true).then(setBankAccounts).catch(() => undefined),
          fetchPosProducts(posQuery, selectedCategoryId, 1, false),
        ]);
        if (mode === 'history') {
          void loadMobileHistory();
        }
      }
      if (canViewStock && mode === 'stock') {
        void fetchLookupProducts(lookupQuery, lookupBrowseFilter, 1, false);
      }
      addToast({ title: 'Data diperbarui', tone: 'success', durationMs: 2000 });
    } catch {
      addToast({ title: 'Gagal memuat ulang data', tone: 'error' });
    } finally {
      setReloadingData(false);
    }
  }, [
    updateDeviceInfo,
    canPos,
    canViewStock,
    fetchPosProducts,
    posQuery,
    selectedCategoryId,
    mode,
    loadMobileHistory,
    fetchLookupProducts,
    lookupQuery,
    lookupBrowseFilter,
    addToast,
  ]);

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
        description: `Peran ${roleLabel(res.user.role)}. Transaksi tercatat atas nama Anda.`,
        tone: 'success',
      });
    } catch (err) {
      setStaffPinInput('');
      playBeep('error');
      if (
        err instanceof ApiError &&
        err.status === 401 &&
        /dicabut|sesi tidak valid|berakhir/i.test(err.message)
      ) {
        setPinDialogOpen(false);
        clearDevicePairing();
        setVerifiedDeviceToken(null);
        setPairingError(formatExpiredPairingMessage(err.message));
        return;
      }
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

  // Watch WS for device revocation & stock updates
  const handleWsEvent = useCallback(
    (ev: RealtimeEvent) => {
      if (ev.event === 'device_revoked' && deviceInfo?.id && ev.device_id === deviceInfo.id) {
        clearDevicePairing();
        setVerifiedDeviceToken(null);
        playBeep('error');
        setPairingError(formatExpiredPairingMessage('dicabut'));
        addToast({ title: 'Koneksi dicabut oleh komputer', tone: 'error' });
      } else if (ev.event === 'stock_updated' || ev.event === 'sale_created') {
        productDetailCacheRef.current.clear();
        if (canPos) {
          void fetchPosProducts(posQuery, selectedCategoryId, 1, false);
        }
      }
    },
    [
      deviceInfo?.id,
      clearDevicePairing,
      addToast,
      canPos,
      fetchPosProducts,
      posQuery,
      selectedCategoryId,
    ],
  );

  useRealtimeEvents(handleWsEvent, {
    enabled: isPairedReady,
    preferDeviceToken: true,
    onAuthRevoked: (reason) => {
      setVerifiedDeviceToken(null);
      setPairingError(formatExpiredPairingMessage(reason));
    },
  });

  // Load DRAFT opnames when entering opname tab
  useEffect(() => {
    if (!isPairedReady || mode !== 'opname' || !canOpname) return;
    api.inventory
      .listOpnames('DRAFT', true)
      .then((list) => {
        setOpnames(list);
        if (list.length > 0 && !selectedOpnameId) {
          setSelectedOpnameId(list[0].id);
        }
      })
      .catch(() => undefined);
  }, [isPairedReady, mode, canOpname, selectedOpnameId]);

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
          addToast({
            title: product.name,
            description: `Terkirim ke Kasir · ${formatRupiah(product.sell_price)}`,
            tone: 'success',
            durationMs: 2200,
          });
        } else {
          addToast({
            title: 'Barcode terkirim, barang tidak ditemukan',
            description: barcode,
            tone: 'warning',
            durationMs: 2600,
          });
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
          title: 'Barang tidak ditemukan',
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
    const trimmed = lookupQuery.trim();
    if (!trimmed) return;
    const items = await fetchLookupProducts(trimmed, lookupBrowseFilter, 1, false);
    if (items && items.length === 1) {
      setSelectedDetail(items[0]);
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
          title: 'Barang cek fisik tidak ditemukan',
          description: err instanceof ApiError ? err.message : barcode,
          tone: 'warning',
        });
      }
    },
    [addToast],
  );

  const handleSubmitOpname = async () => {
    if (!selectedOpnameId || !opnameProduct) {
      addToast({ title: 'Pilih sesi cek fisik & scan barang dulu', tone: 'warning' });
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
      addToast({
        title: 'Hitungan cek fisik terkirim!',
        description: `${opnameProduct.name}: ${formatNumber(qty)} ${opnameProduct.base_unit}`,
        tone: 'success',
      });
      setOpnameProduct(null);
      setOpnameNote('');
    } catch (err) {
      playBeep('error');
      addToast({
        title: 'Gagal menyimpan cek fisik',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setOpnameSaving(false);
    }
  };

  const addProductDetailToCart = useCallback((detail: ProductDetail, preferredUnit?: string) => {
    // Auto-clear previous receipt banner as soon as staff starts a new order
    setLastReceipt(null);
    const unitToUse = preferredUnit || detail.base_unit;
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.product.id === detail.id && l.unit_name === unitToUse);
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
        unitToUse,
        1,
      );
      return [
        ...prev,
        {
          product: detail,
          units: detail.units ?? [],
          price_tiers: detail.price_tiers ?? [],
          unit_name: unitToUse,
          ...pricing,
          qty: 1,
          discount_amount: 0,
        },
      ];
    });
    playBeep('click');
  }, []);

  // Zero-lag cart addition: api.products.list already embeds units & price_tiers on ProductDetail
  const addToCart = useCallback(
    (product: ProductDetail) => {
      productDetailCacheRef.current.set(product.id, product);
      addProductDetailToCart(product);
    },
    [addProductDetailToCart],
  );

  const decrementProductFromCart = useCallback((productId: string) => {
    setCart((prev) => {
      const baseIdx = prev.findIndex(
        (l) => l.product.id === productId && l.unit_name === l.product.base_unit,
      );
      const targetIdx =
        baseIdx >= 0 ? baseIdx : prev.map((l) => l.product.id).lastIndexOf(productId);
      if (targetIdx < 0) return prev;
      const line = prev[targetIdx];
      const nextQty = line.qty - 1;
      if (nextQty <= 0) {
        return prev.filter((_, i) => i !== targetIdx);
      }
      const pricing = computeMobileLinePrice(
        line.product,
        line.units,
        line.price_tiers,
        line.unit_name,
        nextQty,
      );
      const next = [...prev];
      next[targetIdx] = { ...line, qty: nextQty, ...pricing };
      return next;
    });
    playBeep('click');
  }, []);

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
    if (oldUnit === newUnit) return;
    setCart((prev) => {
      const targetLine = prev.find((l) => l.product.id === productId && l.unit_name === oldUnit);
      if (!targetLine) return prev;
      const existingSameUnit = prev.find(
        (l) => l.product.id === productId && l.unit_name === newUnit,
      );
      if (existingSameUnit) {
        const mergedQty = existingSameUnit.qty + targetLine.qty;
        const pricing = computeMobileLinePrice(
          existingSameUnit.product,
          existingSameUnit.units,
          existingSameUnit.price_tiers,
          newUnit,
          mergedQty,
        );
        return prev
          .filter((l) => !(l.product.id === productId && l.unit_name === oldUnit))
          .map((l) =>
            l.product.id === productId && l.unit_name === newUnit
              ? { ...l, qty: mergedQty, ...pricing }
              : l,
          );
      }
      return prev.map((line) => {
        if (line.product.id !== productId || line.unit_name !== oldUnit) return line;
        const pricing = computeMobileLinePrice(
          line.product,
          line.units,
          line.price_tiers,
          newUnit,
          line.qty,
        );
        return { ...line, unit_name: newUnit, ...pricing };
      });
    });
  };

  const handlePosBarcode = useCallback(
    async (barcode: string) => {
      try {
        const res = await api.products.lookupBarcode(barcode, true);
        productDetailCacheRef.current.set(res.product.id, res.product);
        addProductDetailToCart(res.product, res.matched_unit?.unit_name);
      } catch {
        playBeep('error');
        addToast({ title: 'Barcode tidak ditemukan', description: barcode, tone: 'warning' });
      }
    },
    [addProductDetailToCart, addToast],
  );

  const handlePosPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPosPhotoScanning(true);
    try {
      const decoded = await scanBarcodeFromImageFile(file, posPhotoRegionId);
      if (decoded?.trim()) {
        playBeep('scan');
        await handlePosBarcode(decoded.trim());
      } else {
        playBeep('error');
        addToast({
          title: 'Barcode tidak terbaca',
          description: 'Pastikan foto barcode fokus dan cukup cahaya.',
          tone: 'warning',
        });
      }
    } catch {
      playBeep('error');
      addToast({
        title: 'Barcode tidak terbaca di foto',
        description: 'Coba foto lebih dekat atau ketik kode barang di kotak pencarian.',
        tone: 'warning',
      });
    } finally {
      setPosPhotoScanning(false);
    }
  };

  const handlePosSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = posQuery.trim();
    const items = await fetchPosProducts(trimmed, selectedCategoryId, 1, false);
    if (!trimmed) return;
    // Quick-add on Enter if query is an exact barcode or SKU match
    const lower = trimmed.toLowerCase();
    const exactMatch = items?.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === lower) || p.sku.toLowerCase() === lower,
    );
    if (exactMatch) {
      addToCart(exactMatch);
      setPosQuery('');
      return;
    }
    if (!items || items.length === 0) {
      try {
        const found = await api.products.lookupBarcode(trimmed, true);
        productDetailCacheRef.current.set(found.product.id, found.product);
        addProductDetailToCart(found.product, found.matched_unit?.unit_name);
        setPosQuery('');
      } catch {
        // Keep empty search state
      }
    }
  };

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart) {
      map.set(line.product.id, (map.get(line.product.id) ?? 0) + line.qty);
    }
    return map;
  }, [cart]);

  const totalCartItems = useMemo(() => cart.reduce((s, l) => s + l.qty, 0), [cart]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId],
  );

  // Mirror PosPage & backend sales.rs tax + loyalty calculation exactly
  const cartSubtotal = useMemo(
    () =>
      cart.reduce(
        (s, l) => s + Math.max(0, l.unit_price * l.qty - (l.discount_amount || 0)),
        0,
      ),
    [cart],
  );
  const cartDiscountNum = Math.min(cartSubtotal, Math.max(0, Math.round(cartDiscountRp)));
  const afterCartDisc = Math.max(0, cartSubtotal - cartDiscountNum);
  const maxRedeemablePoints =
    loyaltyCfg?.enabled && selectedCustomer ? selectedCustomer.points ?? 0 : 0;
  const rawRedeemPoints = Math.min(
    maxRedeemablePoints,
    Math.max(0, Number(redeemPointsInput.replace(/\D/g, '')) || 0),
  );
  const redeemPointsNum =
    loyaltyCfg?.enabled && loyaltyCfg.point_value_rp > 0 && afterCartDisc > 0
      ? Math.min(rawRedeemPoints, Math.ceil(afterCartDisc / loyaltyCfg.point_value_rp))
      : 0;
  const pointsDiscountRp =
    loyaltyCfg?.enabled && redeemPointsNum > 0
      ? Math.min(afterCartDisc, redeemPointsNum * loyaltyCfg.point_value_rp)
      : 0;
  const taxableAmount = Math.max(0, afterCartDisc - pointsDiscountRp);
  const taxEnabled = Boolean(activeStore?.tax_enabled);
  const taxPercent = taxEnabled ? (activeStore?.tax_percent ?? 11) : 0;
  const taxAmount = taxEnabled ? Math.round((taxableAmount * taxPercent) / 100) : 0;
  const cartGrandTotal = taxableAmount + taxAmount;

  const cashNum = Math.max(0, cashReceivedRp);
  const cashShortfall =
    payMethod === 'CASH' && cashNum > 0 && cashNum < cartGrandTotal
      ? cartGrandTotal - cashNum
      : 0;
  const changeAmount = payMethod === 'CASH' ? Math.max(0, cashNum - cartGrandTotal) : 0;

  // Cashier discount guard & Kasbon credit limit guard
  const effectiveRole = mobileStaffUser?.role ?? deviceInfo?.role ?? 'CASHIER';
  const needsSupervisorPin = effectiveRole === 'CASHIER' && cartDiscountNum > 0;
  const selectedCustomerRemainingLimit = selectedCustomer
    ? Math.max(0, (selectedCustomer.credit_limit ?? 0) - (selectedCustomer.total_debt ?? 0))
    : 0;
  const kasbonLimitBlocked =
    payMethod === 'DEBT' &&
    Boolean(selectedCustomer) &&
    ((selectedCustomer?.credit_limit ?? 0) <= 0 ||
      cartGrandTotal > selectedCustomerRemainingLimit);

  const mobileSmartCashOptions = useMemo(() => {
    if (!Number.isFinite(cartGrandTotal) || cartGrandTotal <= 0) return [];
    const bills = [5000, 10000, 20000, 50000, 100000, 150000, 200000, 500000];
    const rounded = [5000, 10000, 20000, 50000, 100000].map(
      (step) => Math.ceil(cartGrandTotal / step) * step,
    );
    return Array.from(new Set([...bills, ...rounded]))
      .filter((amt) => amt > cartGrandTotal)
      .sort((a, b) => a - b)
      .slice(0, 3);
  }, [cartGrandTotal]);

  const resetMobileCart = () => {
    setCart([]);
    setCashReceivedRp(0);
    setCartDiscountRp(0);
    setSupervisorPin('');
    setRedeemPointsInput('');
    setBuyerNote('');
    setSelectedCustomerId('');
    setPayMethod('CASH');
    setPaymentRef('');
    setSelectedBankAccountId(defaultBankAccountId);
    setCartSheetOpen(false);
    setClearCartConfirmOpen(false);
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
    if (kasbonLimitBlocked) {
      addToast({
        title: 'Limit kasbon pelanggan tidak mencukupi',
        description:
          (selectedCustomer?.credit_limit ?? 0) <= 0
            ? 'Pelanggan ini belum memiliki limit kasbon aktif.'
            : `Sisa limit tersedia: ${formatRupiah(selectedCustomerRemainingLimit)}.`,
        tone: 'warning',
      });
      return;
    }
    if (cashShortfall > 0) {
      addToast({
        title: `Uang diterima kurang ${formatRupiah(cashShortfall)}`,
        tone: 'warning',
      });
      return;
    }
    if (needsSupervisorPin && supervisorPin.trim().length < 4) {
      addToast({
        title: 'Masukkan PIN Pemilik / Manajer',
        description: 'Kasir memerlukan PIN pengawas untuk memberikan diskon nota.',
        tone: 'warning',
      });
      return;
    }
    setCheckingOut(true);
    try {
      const paidAmount =
        payMethod === 'CASH'
          ? cashNum >= cartGrandTotal
            ? cashNum
            : cartGrandTotal
          : cartGrandTotal;
      const res = await api.sales.checkout(
        {
          customer_id: selectedCustomerId || null,
          cart_discount_type: cartDiscountNum > 0 ? 'AMOUNT' : undefined,
          cart_discount_value: cartDiscountNum,
          apply_tax: taxEnabled,
          tax_percent: taxEnabled ? taxPercent : 0,
          redeem_points: redeemPointsNum > 0 ? redeemPointsNum : undefined,
          supervisor_pin: needsSupervisorPin ? supervisorPin.trim() : undefined,
          notes: buyerNote.trim() || undefined,
          items: cart.map((l) => ({
            product_id: l.product.id,
            unit_name: l.unit_name,
            qty: l.qty,
            discount_amount: l.discount_amount || 0,
          })),
          payments: [
            {
              method: payMethod,
              amount: paidAmount,
              reference:
                payMethod === 'QRIS' || payMethod === 'TRANSFER'
                  ? paymentRef.trim() || undefined
                  : undefined,
              bank_account_id:
                payMethod === 'TRANSFER' ? selectedBankAccountId || null : null,
            },
          ],
        },
        true,
      );
      setLastReceipt(res);
      resetMobileCart();
      productDetailCacheRef.current.clear();
      void fetchPosProducts(posQuery, selectedCategoryId, 1, false);
      playBeep('success');
      addToast({
        title: 'Transaksi selesai!',
        description: `${res.sale.invoice_no} tersimpan di komputer kasir.`,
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
        description:
          err instanceof ApiError ? err.message : 'Periksa pengaturan printer di komputer utama.',
        tone: 'error',
      });
    } finally {
      setRemotePrintingId(null);
    }
  };

  // --- AUTO-PAIRING PROGRESS SCREEN (when arriving from QR ?code=XXXXXX) ---
  if (pendingUrlCode.length === 6) {
    return (
      <div className="min-h-[100dvh] bg-[var(--bg)] px-4 py-8 flex flex-col items-center justify-center gap-4">
        <BrandLogo size={56} />
        <Spinner size="md" label="Menghubungkan HP ke komputer kasir..." />
      </div>
    );
  }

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
              onClick={() => void handleManualExchangePairing(pairingCode)}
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

  // --- SESSION VALIDATION / NETWORK RETRY SCREEN ---
  if (sessionNetworkError) {
    return (
      <div className="min-h-[100dvh] bg-[var(--bg)] px-4 py-8 flex items-center justify-center">
        <Card padding="lg" className="w-full max-w-sm text-center space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--warning-soft)] text-[var(--warning)]">
            <WifiOff className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold text-[var(--ink)]">
              Gagal Terhubung ke Kasir
            </h1>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">{sessionNetworkError}</p>
          </div>
          <div className="flex flex-col gap-2">
            <Button
              variant="primary"
              size="lg"
              className="w-full min-h-12"
              leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setVerifyRetryTick((t) => t + 1)}
            >
              Coba Lagi
            </Button>
            <Button
              variant="outline"
              size="md"
              className="w-full min-h-11"
              onClick={() => {
                clearDevicePairing();
                setVerifiedDeviceToken(null);
                setSessionNetworkError(null);
              }}
            >
              Sambung Ulang Kode QR
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (verifyingSession || !isPairedReady) {
    return (
      <div className="min-h-[100dvh] bg-[var(--bg)] px-4 py-8 flex flex-col items-center justify-center gap-4">
        <BrandLogo size={52} />
        <Spinner size="md" label="Memeriksa koneksi HP..." />
      </div>
    );
  }

  // --- PAIRED MOBILE APP ---
  const navItems: { id: MobileMode; label: string; icon: React.ReactNode }[] = [
    ...(canPos
      ? [
          {
            id: 'pos' as const,
            label: 'Kasir',
            icon: <ShoppingCart className="h-5 w-5" aria-hidden="true" />,
          },
        ]
      : []),
    ...(canScan
      ? [
          {
            id: 'scan' as const,
            label: 'Scan PC',
            icon: <ScanBarcode className="h-5 w-5" aria-hidden="true" />,
          },
        ]
      : []),
    ...(canViewStock
      ? [
          {
            id: 'stock' as const,
            label: 'Cek Stok',
            icon: <Search className="h-5 w-5" aria-hidden="true" />,
          },
        ]
      : []),
    ...(canOpname
      ? [
          {
            id: 'opname' as const,
            label: 'Cek Fisik',
            icon: <ClipboardCheck className="h-5 w-5" aria-hidden="true" />,
          },
        ]
      : []),
    ...(canPos
      ? [
          {
            id: 'history' as const,
            label: 'Riwayat',
            icon: <Receipt className="h-5 w-5" aria-hidden="true" />,
          },
        ]
      : []),
    {
      id: 'settings' as const,
      label: 'Pengaturan',
      icon: <Settings className="h-5 w-5" aria-hidden="true" />,
    },
  ];

  const stockDetailExpiryDays = selectedDetail?.expired_date
    ? daysUntil(selectedDetail.expired_date)
    : null;
  const headerStoreTitle = activeStore?.name || pairedStoreName || 'Kasir HP SakuToko';
  const headerLogoPath = activeStore?.logo_path || pairedStoreLogoPath;

  const showStickyCartBar = mode === 'pos' && canPos && cart.length > 0;
  const checkoutDisabled =
    holdingCart ||
    (payMethod === 'DEBT' && (!selectedCustomerId || kasbonLimitBlocked)) ||
    cashShortfall > 0 ||
    (needsSupervisorPin && supervisorPin.trim().length < 4);

  return (
    <div
      className={`min-h-[100dvh] bg-[var(--bg)] ${
        showStickyCartBar
          ? 'pb-[calc(10.5rem+env(safe-area-inset-bottom,0px))]'
          : 'pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))]'
      }`}
    >
      {/* Clean Sticky Header with StoreLogo & iOS Safe Area */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2.5 border-b border-[var(--border)] bg-[var(--surface)] pt-[max(0.625rem,env(safe-area-inset-top,0px))] pb-2.5 px-3.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <StoreLogo logoPath={headerLogoPath} storeName={headerStoreTitle} size={34} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-extrabold text-[var(--ink)] leading-tight">
              {headerStoreTitle}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)] truncate">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  wsConnected ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
                }`}
              />
              <span className="shrink-0">{wsConnected ? 'Terhubung' : 'Menyambung...'}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">
                {mobileStaffUser
                  ? mobileStaffUser.full_name
                  : deviceInfo?.device_name || 'Perangkat WiFi'}
              </span>
            </p>
          </div>
        </div>
        {mobileStaffUser && (
          <button
            type="button"
            onClick={() => setMode('settings')}
            aria-label={`Petugas aktif ${mobileStaffUser.full_name}, buka Pengaturan`}
            className="inline-flex min-h-11 max-w-[104px] shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--brand-soft)] px-2.5 text-xs font-bold text-[var(--brand)] cursor-pointer"
          >
            <UserCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{mobileStaffUser.full_name.split(' ')[0]}</span>
          </button>
        )}
      </header>

      {/* Actionable Compact Offline Strip when WS disconnected >5s */}
      {wsDisconnectedLong && (
        <div
          role="status"
          className="border-b border-[var(--warning)]/35 bg-[var(--warning-soft)] px-3.5 py-2"
        >
          <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 text-xs font-semibold text-[var(--warning)]">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Sambungan ke komputer terputus.</span>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 shrink-0 bg-[var(--surface)]"
              loading={reloadingData}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void handleReloadMobileData()}
            >
              Muat Ulang
            </Button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-lg px-3.5 py-3.5 space-y-3.5">
        {/* MODE 1: SCAN KASIR */}
        {mode === 'scan' && canScan && (
          <div className="space-y-4">
            <BarcodeScannerWidget
              onDetected={(code) => void handleScanKasir(code)}
              paused={scanSending}
              showManualInput
              cameraSupport={liveCameraSupport}
              onCameraUnsupported={handleCameraUnsupported}
            />
            <Card padding="sm" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--ink)]">Riwayat Scan Terakhir</h2>
                <Badge tone="neutral">{formatNumber(recentScans.length)}</Badge>
              </div>
              {recentScans.length === 0 ? (
                <p className="py-4 text-center text-xs text-[var(--ink-muted)]">
                  {liveCameraSupport === 'supported'
                    ? 'Scan atau ketik barcode barang, otomatis langsung masuk ke keranjang Kasir di komputer.'
                    : 'Foto barcode atau ketik kode barang di atas, otomatis langsung masuk ke keranjang Kasir di komputer.'}
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {recentScans.map((s) => (
                    <li key={s.id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-[var(--ink)] line-clamp-2 break-words leading-snug">
                          {s.productName || 'Barang belum terdaftar'}
                        </p>
                        <p className="font-mono text-[11px] text-[var(--ink-subtle)]">{s.barcode}</p>
                      </div>
                      <div className="text-right shrink-0">
                        {s.price !== null ? (
                          <>
                            <p className="font-bold text-[var(--brand)] tabular-nums">
                              {formatRupiah(s.price)}
                            </p>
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
          <div className="space-y-3.5">
            <BarcodeScannerWidget
              onDetected={(code) => void handleLookupBarcode(code)}
              paused={lookupBusy}
              showManualInput={false}
              cameraSupport={liveCameraSupport}
              onCameraUnsupported={handleCameraUnsupported}
            />

            <form onSubmit={(e) => void handleLookupSearch(e)} className="flex gap-2">
              <Input
                placeholder="Cari nama barang, kode barang, atau barcode..."
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                wrapperClassName="flex-1"
                className="min-h-12"
                leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
                rightAddon={
                  lookupQuery ? (
                    <button
                      type="button"
                      aria-label="Hapus pencarian"
                      onClick={() => setLookupQuery('')}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : undefined
                }
              />
              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="min-h-12"
                loading={lookupBusy}
              >
                Cari
              </Button>
            </form>

            {/* Quick browse filter pills when search is empty (eliminates blank screen!) */}
            {!lookupQuery.trim() && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1 border border-[var(--border)] gap-1">
                  <button
                    type="button"
                    onClick={() => setLookupBrowseFilter('low')}
                    className={`min-h-11 rounded-lg px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                      lookupBrowseFilter === 'low'
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs border border-[var(--border)]'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    Stok Menipis
                  </button>
                  <button
                    type="button"
                    onClick={() => setLookupBrowseFilter('newest')}
                    className={`min-h-11 rounded-lg px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                      lookupBrowseFilter === 'newest'
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs border border-[var(--border)]'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    Barang Terbaru
                  </button>
                </div>
                {lookupShowingFallbackNewest && lookupBrowseFilter === 'low' && (
                  <span className="text-[11px] font-medium text-[var(--success)]">
                    Semua stok aman · tampil terbaru
                  </span>
                )}
              </div>
            )}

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
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="text-base font-extrabold text-[var(--ink)] leading-snug break-words">
                        {selectedDetail.name}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setSelectedDetail(null)}
                        aria-label="Tutup detail barang"
                        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] cursor-pointer -mr-1.5 -mt-1.5"
                      >
                        <X className="h-4.5 w-4.5" aria-hidden="true" />
                      </button>
                    </div>
                    <p className="text-xs font-mono text-[var(--ink-subtle)]">
                      Kode: {selectedDetail.sku}
                      {selectedDetail.barcode ? ` · ${selectedDetail.barcode}` : ''}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-[var(--brand-soft)] p-3.5 flex items-baseline justify-between">
                  <span className="text-xs font-semibold text-[var(--ink-muted)]">Harga Jual</span>
                  <span className="text-2xl font-extrabold text-[var(--brand)] tabular-nums">
                    {formatRupiah(selectedDetail.sell_price)}
                    <span className="text-xs font-medium text-[var(--ink-muted)]">
                      {' '}
                      /{selectedDetail.base_unit}
                    </span>
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl bg-[var(--surface-muted)] p-3">
                    <p className="text-[var(--ink-subtle)]">Sisa Stok</p>
                    <p
                      className={`mt-0.5 text-lg font-extrabold tabular-nums ${
                        !selectedDetail.is_bundle && selectedDetail.stock_qty <= selectedDetail.min_stock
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
                  <div className="flex items-center justify-between rounded-xl bg-[var(--surface-muted)] px-3 py-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-[var(--ink-muted)]">
                      <Calendar className="h-4 w-4" /> Kedaluwarsa
                    </span>
                    <Badge
                      tone={
                        stockDetailExpiryDays !== null && stockDetailExpiryDays <= 30
                          ? 'danger'
                          : 'info'
                      }
                    >
                      {formatDateIndo(selectedDetail.expired_date)}
                    </Badge>
                  </div>
                )}

                {(selectedDetail.units ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold text-[var(--ink)]">Satuan Bertingkat</p>
                    <div className="divide-y divide-[var(--border)] rounded-xl bg-[var(--surface-muted)]/60 px-3 text-xs">
                      {(selectedDetail.units ?? []).map((u) => (
                        <div key={u.id} className="flex items-center justify-between py-2">
                          <span>
                            <strong>{u.unit_name}</strong> ({formatNumber(u.conversion_factor)}{' '}
                            {selectedDetail.base_unit})
                          </span>
                          <span className="font-bold text-[var(--brand)] tabular-nums">
                            {formatRupiah(u.sell_price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(selectedDetail.price_tiers ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold text-[var(--ink)]">Harga Grosir</p>
                    <div className="divide-y divide-[var(--border)] rounded-xl bg-[var(--surface-muted)]/60 px-3 text-xs">
                      {(selectedDetail.price_tiers ?? []).map((t) => (
                        <div key={t.id} className="flex items-center justify-between py-2">
                          <span>
                            Min {formatNumber(t.min_qty)} {t.unit_name || selectedDetail.base_unit}
                            {t.label ? ` · ${t.label}` : ''}
                          </span>
                          <span className="font-bold text-[var(--success)] tabular-nums">
                            {formatRupiah(t.price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            )}

            {lookupError && lookupResults.length === 0 ? (
              <Card padding="sm" className="border-[var(--danger)]/40 bg-[var(--danger-soft)]/50 space-y-3 text-center">
                <div className="flex flex-col items-center gap-1.5">
                  <AlertTriangle className="h-5 w-5 text-[var(--danger)]" aria-hidden="true" />
                  <p className="text-xs font-semibold text-[var(--danger)]">{lookupError}</p>
                </div>
                <Button
                  variant="primary"
                  size="md"
                  className="min-h-11"
                  leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void fetchLookupProducts(lookupQuery, lookupBrowseFilter, 1, false)}
                >
                  Coba Lagi
                </Button>
              </Card>
            ) : lookupBusy && lookupResults.length === 0 ? (
              <div className="py-6 flex justify-center">
                <Spinner size="sm" label="Memuat daftar barang..." />
              </div>
            ) : lookupResults.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-5 text-center text-xs text-[var(--ink-muted)]">
                {lookupQuery.trim()
                  ? `Barang "${lookupQuery.trim()}" tidak ditemukan.`
                  : 'Belum ada barang di katalog toko.'}
              </div>
            ) : (
              <div className="space-y-2">
                {lookupResults.map((p) => {
                  const isOut = !p.is_bundle && p.stock_qty <= 0;
                  const low = !p.is_bundle && p.stock_qty > 0 && p.stock_qty <= p.min_stock;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedDetail(p)}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left space-y-1.5 cursor-pointer active:scale-[0.99]"
                    >
                      <p className="font-bold text-sm leading-snug line-clamp-2 break-words text-[var(--ink)]">
                        {p.name}
                      </p>
                      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-[var(--ink-subtle)]">
                          {isOut ? (
                            <Badge tone="danger">Habis</Badge>
                          ) : (
                            <span className={low ? 'font-bold text-[var(--danger)]' : ''}>
                              Stok: {formatNumber(p.stock_qty)} {p.base_unit}
                            </span>
                          )}
                          <span>· Rak: {p.rack_location || '-'}</span>
                        </div>
                        <span className="font-extrabold text-sm text-[var(--brand)] shrink-0">
                          {formatRupiah(p.sell_price)}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {lookupResults.length < lookupTotal && (
                  <div className="pt-1 space-y-1.5 text-center">
                    <p className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                      Menampilkan {formatNumber(lookupResults.length)} dari {formatNumber(lookupTotal)} barang
                    </p>
                    <Button
                      variant="outline"
                      size="md"
                      className="w-full min-h-11"
                      loading={lookupLoadingMore}
                      onClick={() =>
                        void fetchLookupProducts(
                          lookupQuery,
                          lookupBrowseFilter,
                          lookupPage + 1,
                          true,
                        )
                      }
                    >
                      Muat Lebih Banyak
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* MODE 3: CEK STOK FISIK */}
        {mode === 'opname' && canOpname && (
          <div className="space-y-4">
            <Card padding="sm" className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-[var(--ink)]">Sesi Cek Stok Fisik Aktif</p>
                <Button
                  variant="ghost"
                  size="icon"
                  className="min-h-11 min-w-11"
                  aria-label="Muat ulang sesi cek stok fisik"
                  onClick={() =>
                    void api.inventory
                      .listOpnames('DRAFT', true)
                      .then((l) => {
                        setOpnames(l);
                        if (l.length && !selectedOpnameId) setSelectedOpnameId(l[0].id);
                      })
                      .catch(() => undefined)
                  }
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
              {opnames.length === 0 ? (
                <p className="text-xs text-[var(--warning)]">
                  Belum ada sesi Cek Stok Fisik aktif. Buat sesi baru di komputer lewat menu Stok &amp; Kulakan.
                </p>
              ) : (
                <Select
                  value={selectedOpnameId}
                  onChange={(e) => setSelectedOpnameId(e.target.value)}
                  options={opnames.map((o) => ({ value: o.id, label: `${o.opname_no} (${o.title})` }))}
                />
              )}
            </Card>

            <BarcodeScannerWidget
              onDetected={(code) => void handleOpnameScan(code)}
              paused={opnameSaving}
              showManualInput
              cameraSupport={liveCameraSupport}
              onCameraUnsupported={handleCameraUnsupported}
            />

            {/* Product Name Search for Unbarcoded Items in Cek Fisik */}
            <div className="space-y-2">
              <Input
                placeholder="Atau cari nama / kode barang tanpa barcode..."
                value={opnameSearchQuery}
                onChange={(e) => setOpnameSearchQuery(e.target.value)}
                className="min-h-12"
                leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
                rightAddon={
                  opnameSearchQuery ? (
                    <button
                      type="button"
                      aria-label="Hapus pencarian barang cek fisik"
                      onClick={() => {
                        setOpnameSearchQuery('');
                        setOpnameSearchResults([]);
                      }}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : undefined
                }
              />

              {opnameSearching && (
                <p className="text-xs text-[var(--ink-muted)] px-1">Mencari barang...</p>
              )}

              {opnameSearchResults.length > 0 && (
                <Card padding="none" className="divide-y divide-[var(--border)] overflow-hidden">
                  {opnameSearchResults.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setOpnameProduct(p);
                        setOpnameQty(String(p.stock_qty));
                        setOpnameNote('');
                        setOpnameSearchQuery('');
                        setOpnameSearchResults([]);
                      }}
                      className="flex w-full min-h-12 items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-[var(--surface-muted)] cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[var(--ink)] line-clamp-2 break-words leading-snug">
                          {p.name}
                        </p>
                        <p className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                          {p.sku} · Stok sistem: {formatNumber(p.stock_qty)} {p.base_unit}
                        </p>
                      </div>
                      <ChevronRight className="h-4 w-4 text-[var(--ink-subtle)] shrink-0" aria-hidden="true" />
                    </button>
                  ))}
                </Card>
              )}
            </div>

            {opnameProduct && (
              <Card className="space-y-3.5 border-[var(--warning)]/50">
                <div>
                  <p className="text-xs font-mono text-[var(--ink-subtle)]">{opnameProduct.sku}</p>
                  <h2 className="text-base font-extrabold text-[var(--ink)] leading-snug break-words">
                    {opnameProduct.name}
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Stok di sistem:{' '}
                    <strong className="tabular-nums">
                      {formatNumber(opnameProduct.stock_qty)} {opnameProduct.base_unit}
                    </strong>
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
                    <li key={i} className="flex items-center justify-between gap-2 py-2">
                      <span className="line-clamp-2 break-words font-medium">{h.name}</span>
                      <span className="shrink-0 font-bold text-[var(--success)] tabular-nums">
                        {formatNumber(h.qty)} {h.unit} · {formatTimeIndo(h.ts)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        )}

        {/* MODE 4: KASIR HP (Default Entry) */}
        {mode === 'pos' && canPos && (
          <div className="space-y-3">
            {/* Hidden photo-snap scanner nodes for Kasir HTTP LAN 1-tap barcode scan */}
            <div id={posPhotoRegionId} className="hidden" aria-hidden="true" />
            <input
              ref={posPhotoInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void handlePosPhotoChange(e)}
            />

            {lastReceipt && (
              <Card className="border-[var(--success)]/45 bg-[var(--success-soft)] space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-extrabold text-[var(--success)] flex items-center gap-1.5">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> Transaksi Sukses!
                  </p>
                  <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setLastReceipt(null)}>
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

            {/* Opt-in Live Camera Scanner in Kasir (keeps products visible by default!) */}
            {posScannerOpen && liveCameraSupport === 'supported' && (
              <BarcodeScannerWidget
                onDetected={(code) => void handlePosBarcode(code)}
                paused={checkingOut || holdingCart}
                showManualInput={false}
                cameraSupport={liveCameraSupport}
                onCameraUnsupported={() => {
                  handleCameraUnsupported();
                  setPosScannerOpen(false);
                }}
                onClose={() => setPosScannerOpen(false)}
              />
            )}

            {/* Search bar + Opt-in Live Scan / HTTP LAN Photo-Snap Scan Button */}
            <form onSubmit={(e) => void handlePosSearchSubmit(e)} className="flex gap-2">
              <Input
                placeholder="Cari barang, kode, atau barcode..."
                value={posQuery}
                onChange={(e) => setPosQuery(e.target.value)}
                wrapperClassName="flex-1"
                className="min-h-12 text-base"
                leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
                rightAddon={
                  posQuery ? (
                    <button
                      type="button"
                      aria-label="Hapus pencarian"
                      onClick={() => setPosQuery('')}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : undefined
                }
              />
              <Button
                type="button"
                variant={posScannerOpen ? 'primary' : 'outline'}
                size="icon"
                className="min-h-12 min-w-12 shrink-0"
                loading={posPhotoScanning}
                aria-label={
                  liveCameraSupport === 'supported'
                    ? posScannerOpen
                      ? 'Tutup kamera scan barcode'
                      : 'Buka kamera scan barcode'
                    : 'Foto barcode barang'
                }
                title={
                  liveCameraSupport === 'supported'
                    ? 'Scan barcode kamera'
                    : 'Foto barcode barang'
                }
                onClick={() => {
                  if (liveCameraSupport === 'supported') {
                    setPosScannerOpen((open) => !open);
                  } else {
                    posPhotoInputRef.current?.click();
                  }
                }}
              >
                {liveCameraSupport === 'supported' ? (
                  posScannerOpen ? (
                    <CameraOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <ScanBarcode className="h-5 w-5" aria-hidden="true" />
                  )
                ) : (
                  <Camera className="h-5 w-5" aria-hidden="true" />
                )}
              </Button>
            </form>

            {/* Horizontal Scrollable Category Filter Chips */}
            {categories.length > 0 && (
              <div
                role="tablist"
                aria-label="Filter kategori barang"
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedCategoryId === ''}
                  onClick={() => setSelectedCategoryId('')}
                  className={`min-h-11 shrink-0 rounded-xl border px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                    selectedCategoryId === ''
                      ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Semua
                </button>
                {categories.map((cat) => {
                  const active = selectedCategoryId === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedCategoryId(active ? '' : cat.id)}
                      className={`min-h-11 shrink-0 rounded-xl border px-3.5 text-xs font-bold transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {cat.name}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Product List with Explicit Error State, 2-Row Ergonomic Cards & Pagination */}
            {posError && posResults.length === 0 ? (
              <Card padding="sm" className="border-[var(--danger)]/40 bg-[var(--danger-soft)]/50 space-y-3 text-center">
                <div className="flex flex-col items-center gap-1.5">
                  <AlertTriangle className="h-5 w-5 text-[var(--danger)]" aria-hidden="true" />
                  <p className="text-xs font-semibold text-[var(--danger)]">{posError}</p>
                </div>
                <Button
                  variant="primary"
                  size="md"
                  className="min-h-11"
                  leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void fetchPosProducts(posQuery, selectedCategoryId, 1, false)}
                >
                  Coba Lagi
                </Button>
              </Card>
            ) : posSearching && posResults.length === 0 ? (
              <div className="py-6 flex justify-center">
                <Spinner size="sm" label="Memuat barang..." />
              </div>
            ) : posResults.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-5 text-center text-xs text-[var(--ink-muted)] space-y-2">
                <p>
                  {posQuery.trim()
                    ? `Barang "${posQuery.trim()}" tidak ditemukan.`
                    : selectedCategoryId
                      ? 'Belum ada barang di kategori ini.'
                      : 'Belum ada barang aktif. Tambahkan barang di komputer kasir.'}
                </p>
                {(posQuery.trim() || selectedCategoryId) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => {
                      setPosQuery('');
                      setSelectedCategoryId('');
                    }}
                  >
                    Tampilkan Semua Barang
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2">
                  {posResults.map((p) => {
                    const inCartQty = cartQtyByProduct.get(p.id) ?? 0;
                    const isOutOfStock = !p.is_bundle && p.stock_qty <= 0;
                    const isLowStock = !p.is_bundle && p.stock_qty > 0 && p.stock_qty <= p.min_stock;
                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => addToCart(p)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            addToCart(p);
                          }
                        }}
                        className={`rounded-xl border bg-[var(--surface)] p-3 space-y-2 text-left cursor-pointer active:scale-[0.99] transition-colors ${
                          inCartQty > 0
                            ? 'border-[var(--brand)]/60 bg-[var(--brand-soft)]/35'
                            : 'border-[var(--border)] hover:border-[var(--brand)]/40'
                        }`}
                      >
                        {/* Row 1: 100% Full-Width Product Title (wraps cleanly onto 2 lines!) */}
                        <p className="text-sm font-bold leading-snug line-clamp-2 break-words text-[var(--ink)]">
                          {p.name}
                        </p>

                        {/* Row 2: Price + Compact Stock/Rack Meta on Left, + Tambah or Inline Stepper on Right */}
                        <div className="flex items-end justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-sm font-extrabold text-[var(--brand)] tabular-nums leading-tight">
                              {formatRupiah(p.sell_price)}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums">
                              {isOutOfStock ? (
                                <Badge tone="danger">Habis</Badge>
                              ) : p.is_bundle ? (
                                <span className="text-[var(--ink-subtle)]">Paket</span>
                              ) : (
                                <span
                                  className={
                                    isLowStock
                                      ? 'font-bold text-[var(--danger)]'
                                      : 'text-[var(--ink-subtle)]'
                                  }
                                >
                                  Stok: {formatNumber(p.stock_qty)} {p.base_unit}
                                </span>
                              )}
                              {p.rack_location && (
                                <span className="text-[var(--ink-subtle)]">
                                  · Rak {p.rack_location}
                                </span>
                              )}
                            </div>
                          </div>

                          <div
                            className="shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {inCartQty === 0 ? (
                              <button
                                type="button"
                                onClick={() => addToCart(p)}
                                className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[var(--brand)]/35 bg-[var(--brand-soft)] px-3 text-xs font-bold text-[var(--brand)] cursor-pointer active:scale-[0.97]"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Tambah</span>
                              </button>
                            ) : (
                              <div className="inline-flex items-center rounded-xl border border-[var(--brand)]/45 bg-[var(--surface)] overflow-hidden">
                                <button
                                  type="button"
                                  aria-label={`Kurangi ${p.name}`}
                                  onClick={() => decrementProductFromCart(p.id)}
                                  className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--ink)] hover:bg-[var(--surface-muted)] cursor-pointer"
                                >
                                  <Minus className="h-4 w-4" aria-hidden="true" />
                                </button>
                                <span className="min-w-8 px-1 text-center text-xs font-extrabold text-[var(--brand)] tabular-nums">
                                  {formatNumber(inCartQty)}x
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Tambah ${p.name}`}
                                  onClick={() => addToCart(p)}
                                  className="inline-flex min-h-11 min-w-11 items-center justify-center bg-[var(--brand-soft)] text-[var(--brand)] hover:opacity-90 cursor-pointer"
                                >
                                  <Plus className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {posResults.length < posTotal && (
                  <div className="pt-1 space-y-1.5 text-center">
                    <p className="text-[11px] text-[var(--ink-subtle)] tabular-nums">
                      Menampilkan {formatNumber(posResults.length)} dari {formatNumber(posTotal)} barang
                    </p>
                    <Button
                      variant="outline"
                      size="md"
                      className="w-full min-h-11"
                      loading={posLoadingMore}
                      onClick={() =>
                        void fetchPosProducts(posQuery, selectedCategoryId, posPage + 1, true)
                      }
                    >
                      Muat Lebih Banyak
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* MODE 5: RIWAYAT HARI INI, PESANAN TERTAHAN & RINGKASAN OWNER */}
        {mode === 'history' && canPos && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-[var(--ink)]">
                Riwayat &amp; Pesanan Hari Ini
              </h2>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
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
                  <div className="rounded-lg bg-[var(--surface)] p-2">
                    <div className="text-[10px] text-[var(--ink-muted)]">Nota</div>
                    <div className="font-extrabold text-[var(--ink)]">
                      {formatNumber(ownerSummary.transactions_count)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface)] p-2">
                    <div className="text-[10px] text-[var(--ink-muted)]">Stok Menipis</div>
                    <div className="font-extrabold text-[var(--warning)]">
                      {formatNumber(ownerSummary.low_stock_count)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface)] p-2">
                    <div className="text-[10px] text-[var(--ink-muted)]">Tertahan</div>
                    <div className="font-extrabold text-[var(--brand)]">
                      {formatNumber(ownerSummary.held_orders_count)}
                    </div>
                  </div>
                </div>
              </Card>
            )}

            <Card padding="sm" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--ink)]">
                  Menunggu di Kasir Utama (Tertahan)
                </h3>
                <Badge tone={heldList.length > 0 ? 'brand' : 'neutral'}>{heldList.length}</Badge>
              </div>
              {heldList.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)] py-3 text-center">
                  Tidak ada pesanan tertahan saat ini.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border)] text-xs">
                  {heldList.map((h) => (
                    <li key={h.id}>
                      <button
                        type="button"
                        onClick={() => void handleOpenHistoryDetail(h.id)}
                        className="flex w-full min-h-12 items-center justify-between gap-2 py-2.5 text-left cursor-pointer hover:bg-[var(--surface-muted)]/50 rounded-lg px-1 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-[var(--ink)] line-clamp-2 break-words leading-snug">
                            {h.notes || h.customer_name || h.invoice_no}
                          </p>
                          <p className="text-[11px] text-[var(--ink-subtle)]">
                            {h.user_name} · {formatTimeIndo(h.created_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-extrabold text-[var(--brand)] tabular-nums">
                            {formatRupiah(h.grand_total)}
                          </span>
                          <ChevronRight className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />
                        </div>
                      </button>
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
                      <button
                        type="button"
                        onClick={() => void handleOpenHistoryDetail(s.id)}
                        className="flex w-full items-start justify-between gap-2 text-left text-xs cursor-pointer rounded-lg p-1 -m-1 hover:bg-[var(--surface-muted)]/50 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-mono font-bold text-[var(--ink)]">{s.invoice_no}</p>
                          <p className="text-[11px] text-[var(--ink-muted)] truncate">
                            {s.user_name}
                            {s.customer_name && s.customer_name !== 'Pelanggan Umum'
                              ? ` · ${s.customer_name}`
                              : ''}
                            {' · '}
                            {formatTimeIndo(s.created_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-extrabold text-[var(--ink)] tabular-nums">
                            {formatRupiah(s.grand_total)}
                          </span>
                          <ChevronRight className="h-4 w-4 text-[var(--ink-subtle)]" aria-hidden="true" />
                        </div>
                      </button>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-11"
                          leftIcon={<MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleSendWhatsAppReceipt(s.id)}
                        >
                          Kirim WA
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="min-h-11"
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

        {/* MODE 6: PENGATURAN HP */}
        {mode === 'settings' && (
          <div className="space-y-3.5">
            <h2 className="text-base font-extrabold text-[var(--ink)]">Pengaturan HP</h2>

            {/* 1. Petugas Aktif */}
            <Card className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {mobileStaffUser ? (
                    <UserCheck className="h-4.5 w-4.5 text-[var(--brand)]" aria-hidden="true" />
                  ) : (
                    <KeyRound className="h-4.5 w-4.5 text-[var(--brand)]" aria-hidden="true" />
                  )}
                  <h3 className="text-sm font-bold text-[var(--ink)]">Petugas Aktif</h3>
                </div>
                {mobileStaffUser && (
                  <Badge tone="success">{roleLabel(mobileStaffUser.role)}</Badge>
                )}
              </div>

              {mobileStaffUser ? (
                <div className="rounded-xl bg-[var(--surface-muted)]/70 p-3">
                  <p className="text-sm font-extrabold text-[var(--ink)]">
                    {mobileStaffUser.full_name}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)]">
                    Transaksi &amp; aktivitas tercatat atas nama petugas ini.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                  Belum masuk PIN petugas. Masuk dengan PIN 4-6 digit agar transaksi tercatat atas nama Anda.
                </p>
              )}

              <div className="flex flex-col gap-2">
                <Button
                  variant="primary"
                  size="md"
                  className="w-full min-h-11"
                  leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => {
                    setStaffPinInput('');
                    setStaffPinError(null);
                    setPinDialogOpen(true);
                  }}
                >
                  Masuk / Ganti PIN Petugas
                </Button>
                {mobileStaffUser && (
                  <Button
                    variant="outline"
                    size="md"
                    className="w-full min-h-11"
                    onClick={() => void handleStaffLogout()}
                  >
                    Keluar Petugas
                  </Button>
                )}
              </div>
            </Card>

            {/* 2. Tampilan (Terang/Gelap/Sistem + 5 Warna Tema) */}
            <Card className="space-y-3.5">
              <div className="flex items-center gap-2">
                <Palette className="h-4.5 w-4.5 text-[var(--brand)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink)]">Tampilan</h3>
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ink-muted)]">Mode Layar</p>
                <ThemeToggle
                  variant="segmented"
                  className="w-full grid grid-cols-3 [&>button]:justify-center [&>button]:min-h-11"
                />
              </div>

              <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
                <p className="text-xs font-semibold text-[var(--ink-muted)]">Warna Tema</p>
                <ColorThemePicker variant="dots" className="justify-around" />
              </div>
            </Card>

            {/* 3. Info Toko & Perangkat */}
            <Card className="space-y-3">
              <div className="flex items-center gap-2">
                <Store className="h-4.5 w-4.5 text-[var(--brand)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink)]">Info Toko &amp; Perangkat</h3>
              </div>

              <div className="flex items-start gap-3">
                <StoreLogo logoPath={headerLogoPath} storeName={headerStoreTitle} size={44} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-extrabold text-[var(--ink)] break-words">
                    {headerStoreTitle}
                  </p>
                  {activeStore?.address && (
                    <p className="text-xs text-[var(--ink-muted)] break-words">
                      {activeStore.address}
                    </p>
                  )}
                  {activeStore?.phone && (
                    <p className="text-xs text-[var(--ink-subtle)] tabular-nums">
                      Telp: {activeStore.phone}
                    </p>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-[var(--surface-muted)]/60 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-muted)]">Perangkat HP</span>
                  <span className="font-bold text-[var(--ink)] truncate">
                    {deviceInfo?.device_name || 'Perangkat WiFi'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--ink-muted)]">Status Sambungan</span>
                  <Badge tone={wsConnected ? 'success' : 'warning'} dot>
                    {wsConnected ? 'Terhubung' : 'Menyambung...'}
                  </Badge>
                </div>
                {permissions.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-[var(--border)]">
                    <span className="text-[var(--ink-muted)]">Izin Aktif</span>
                    <div className="flex flex-wrap gap-1.5">
                      {permissions.map((perm) => (
                        <Badge key={perm} tone="brand">
                          {permissionLabel(perm)}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <Button
                variant="secondary"
                size="md"
                className="w-full min-h-11"
                loading={reloadingData}
                leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
                onClick={() => void handleReloadMobileData()}
              >
                Muat Ulang Data
              </Button>
            </Card>

            {/* 4. Koneksi */}
            <Card className="space-y-2.5 border-[var(--danger)]/30">
              <div className="flex items-center gap-2">
                <Wifi className="h-4.5 w-4.5 text-[var(--danger)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink)]">Koneksi</h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                Memutuskan sambungan akan mengeluarkan HP ini dari kasir utama. Anda perlu memindai ulang kode QR untuk menyambung lagi.
              </p>
              <Button
                variant="danger"
                size="md"
                className="w-full min-h-11"
                leftIcon={<LogOut className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setDisconnectConfirmOpen(true)}
              >
                Putuskan Sambungan HP
              </Button>
            </Card>
          </div>
        )}
      </main>

      {/* Staff PIN Dialog */}
      <Dialog
        open={pinDialogOpen}
        onClose={() => setPinDialogOpen(false)}
        title="PIN Petugas"
        description="Masukkan PIN 4-6 digit."
        size="sm"
      >
        <div className="space-y-4">
          {mobileStaffUser && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs">
              <div>
                <div className="font-bold text-[var(--ink)]">{mobileStaffUser.full_name}</div>
                <div className="text-[var(--ink-muted)]">
                  {roleLabel(mobileStaffUser.role)} aktif
                </div>
              </div>
              <Button variant="outline" size="sm" className="min-h-11" onClick={() => void handleStaffLogout()}>
                Keluar Petugas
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

      {/* Riwayat / Held Order Detail Dialog */}
      <Dialog
        open={Boolean(historyDetail) || historyDetailLoading}
        onClose={() => {
          if (!deletingHold) setHistoryDetail(null);
        }}
        title={
          historyDetail
            ? historyDetail.sale.status === 'HOLD'
              ? 'Detail Pesanan Tertahan'
              : `Nota ${historyDetail.sale.invoice_no}`
            : 'Memuat Detail...'
        }
        size="sm"
      >
        {historyDetailLoading || !historyDetail ? (
          <div className="py-8 flex justify-center">
            <Spinner size="sm" label="Memuat rincian barang..." />
          </div>
        ) : (
          <div className="space-y-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono font-bold text-[var(--ink)]">
                  {historyDetail.sale.invoice_no}
                </p>
                <p className="text-[11px] text-[var(--ink-muted)]">
                  {formatDateTimeIndo(historyDetail.sale.created_at)} · {historyDetail.sale.user_name}
                </p>
              </div>
              <Badge tone={historyDetail.sale.status === 'HOLD' ? 'warning' : 'success'}>
                {historyDetail.sale.status === 'HOLD' ? 'Tertahan' : 'Selesai'}
              </Badge>
            </div>

            {historyDetail.sale.customer_name &&
              historyDetail.sale.customer_name !== 'Pelanggan Umum' && (
                <p className="text-[var(--ink-muted)]">
                  Pelanggan: <strong className="text-[var(--ink)]">{historyDetail.sale.customer_name}</strong>
                </p>
              )}

            {historyDetail.sale.notes && (
              <p className="rounded-xl bg-[var(--surface-muted)]/60 px-3 py-2 text-[var(--ink-muted)] break-words">
                Catatan: {historyDetail.sale.notes}
              </p>
            )}

            <ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {historyDetail.items.map((item) => (
                <li key={item.id} className="py-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-[var(--ink)] line-clamp-2 break-words leading-snug">
                      {item.product_name}
                    </p>
                    <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {formatNumber(item.qty)} {item.unit_name} x {formatRupiah(item.unit_price)}
                    </p>
                  </div>
                  <span className="font-bold text-[var(--ink)] tabular-nums shrink-0">
                    {formatRupiah(item.line_total)}
                  </span>
                </li>
              ))}
            </ul>

            <div className="space-y-1 tabular-nums">
              <div className="flex justify-between text-[var(--ink-muted)]">
                <span>Subtotal</span>
                <span>{formatRupiah(historyDetail.sale.subtotal)}</span>
              </div>
              {historyDetail.sale.cart_discount_amount > 0 && (
                <div className="flex justify-between text-[var(--success)]">
                  <span>Diskon Nota</span>
                  <span>-{formatRupiah(historyDetail.sale.cart_discount_amount)}</span>
                </div>
              )}
              {(historyDetail.sale.points_discount_amount ?? 0) > 0 && (
                <div className="flex justify-between text-[var(--success)]">
                  <span>Potongan Poin</span>
                  <span>-{formatRupiah(historyDetail.sale.points_discount_amount ?? 0)}</span>
                </div>
              )}
              {historyDetail.sale.tax_amount > 0 && (
                <div className="flex justify-between text-[var(--ink-muted)]">
                  <span>PPN ({formatNumber(historyDetail.sale.tax_percent)}%)</span>
                  <span>{formatRupiah(historyDetail.sale.tax_amount)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-extrabold text-[var(--ink)] pt-1 border-t border-[var(--border)]">
                <span>Total</span>
                <span className="text-[var(--brand)]">{formatRupiah(historyDetail.sale.grand_total)}</span>
              </div>
            </div>

            {historyDetail.payments.length > 0 && (
              <div className="rounded-xl bg-[var(--surface-muted)]/60 p-2.5 space-y-1 tabular-nums">
                {historyDetail.payments.map((pay) => (
                  <div key={pay.id} className="flex justify-between">
                    <span className="text-[var(--ink-muted)]">
                      Bayar ({paymentMethodLabel(pay.method)})
                    </span>
                    <span className="font-bold text-[var(--ink)]">{formatRupiah(pay.amount)}</span>
                  </div>
                ))}
                {historyDetail.sale.change_amount > 0 && (
                  <div className="flex justify-between text-[var(--success)]">
                    <span>Kembalian</span>
                    <span className="font-bold">{formatRupiah(historyDetail.sale.change_amount)}</span>
                  </div>
                )}
              </div>
            )}

            {historyDetail.sale.status === 'HOLD' ? (
              <Button
                variant="danger"
                size="md"
                className="w-full min-h-11"
                leftIcon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setDeleteHoldTarget(historyDetail.sale)}
              >
                Hapus Pesanan Tertahan
              </Button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  size="md"
                  className="min-h-11"
                  leftIcon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleSendWhatsAppReceipt(historyDetail.sale.id)}
                >
                  Struk WA
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  className="min-h-11"
                  loading={remotePrintingId === historyDetail.sale.id}
                  leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void handleRemotePrintReceipt(historyDetail.sale.id)}
                >
                  Cetak Kasir
                </Button>
              </div>
            )}
          </div>
        )}
      </Dialog>

      {/* Store QRIS Display Modal */}
      <Dialog
        open={qrisModalOpen}
        onClose={() => setQrisModalOpen(false)}
        title="QRIS Pembayaran Toko"
        description={`Total: ${formatRupiah(cartGrandTotal)}${taxEnabled ? ` (termasuk PPN ${formatNumber(taxPercent)}%)` : ''}`}
        size="sm"
      >
        <div className="flex flex-col items-center text-center space-y-4 py-2">
          <div className="space-y-0.5">
            <div className="text-lg font-extrabold text-[var(--brand)] tabular-nums">
              {formatRupiah(cartGrandTotal)}
            </div>
            {taxEnabled && (
              <p className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                Termasuk PPN {formatNumber(taxPercent)}% ({formatRupiah(taxAmount)})
              </p>
            )}
          </div>
          {effectiveQrisSrc ? (
            <div className="rounded-2xl border border-[var(--border)] bg-white p-3.5 shadow-sm">
              <img
                src={effectiveQrisSrc}
                alt="QRIS Pembayaran Toko"
                className="max-h-72 w-auto object-contain rounded-lg"
              />
            </div>
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">
              Atur gambar QRIS dulu di Pengaturan &gt; Rekening &amp; QRIS pada komputer kasir.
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

      <ConfirmDialog
        open={disconnectConfirmOpen}
        onClose={() => setDisconnectConfirmOpen(false)}
        onConfirm={() => {
          setDisconnectConfirmOpen(false);
          clearDevicePairing();
          setVerifiedDeviceToken(null);
          setPairedStoreLogoPath(null);
          setPairingError(null);
          addToast({ title: 'Perangkat diputuskan', tone: 'info' });
        }}
        title="Putuskan sambungan HP?"
        description="HP ini akan keluar dari sambungan kasir dan perlu memindai ulang kode QR dari komputer untuk menyambung lagi."
        confirmLabel="Ya, Putuskan"
        tone="danger"
      />

      <ConfirmDialog
        open={clearCartConfirmOpen}
        onClose={() => setClearCartConfirmOpen(false)}
        onConfirm={() => {
          resetMobileCart();
          addToast({ title: 'Keranjang dikosongkan', tone: 'info' });
        }}
        title="Kosongkan keranjang?"
        description={`Semua ${formatNumber(totalCartItems)} barang di keranjang HP akan dihapus.`}
        confirmLabel="Ya, Kosongkan"
        tone="danger"
      />

      <ConfirmDialog
        open={Boolean(deleteHoldTarget)}
        onClose={() => setDeleteHoldTarget(null)}
        onConfirm={() => void handleConfirmDeleteHold()}
        title="Hapus pesanan tertahan?"
        description={`Pesanan "${deleteHoldTarget?.notes || deleteHoldTarget?.invoice_no || ''}" akan dihapus dari daftar pesanan tertahan.`}
        confirmLabel="Ya, Hapus"
        tone="danger"
        loading={deletingHold}
      />

      {/* Sticky Floating Cart Summary Bar (right above bottom nav in Kasir mode) */}
      {showStickyCartBar && !cartSheetOpen && (
        <div className="fixed left-0 right-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] z-20 px-3">
          <div
            role="button"
            tabIndex={0}
            onClick={() => setCartSheetOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setCartSheetOpen(true);
              }
            }}
            className="mx-auto flex max-w-lg items-center justify-between gap-3 rounded-2xl border border-[var(--brand)] bg-[var(--brand)] p-2 pl-3.5 text-[var(--brand-ink)] shadow-lg cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <ShoppingCart className="h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-[11px] font-bold opacity-90 tabular-nums leading-tight">
                  {formatNumber(totalCartItems)} barang{taxEnabled ? ` · +PPN ${formatNumber(taxPercent)}%` : ''}
                </p>
                <p className="text-base font-black tabular-nums leading-tight truncate">
                  {formatRupiah(cartGrandTotal)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCartSheetOpen(true);
              }}
              className="min-h-11 shrink-0 rounded-xl bg-[var(--brand-ink)] px-3.5 text-xs font-extrabold text-[var(--brand)] border border-black/10 shadow-xs cursor-pointer active:scale-[0.98]"
            >
              Keranjang · Bayar
            </button>
          </div>
        </div>
      )}

      {/* Floating Bottom-Sheet Cart & Checkout Drawer */}
      {cartSheetOpen && canPos && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Keranjang Belanja dan Pembayaran"
          className="fixed inset-0 z-40 flex flex-col justify-end bg-black/55"
          onClick={() => setCartSheetOpen(false)}
        >
          <div
            className="mx-auto flex w-full max-w-lg max-h-[92dvh] flex-col rounded-t-3xl border-t border-x border-[var(--border)] bg-[var(--surface)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sheet Drag Indicator & Clean Header (X separated from Kosongkan!) */}
            <div className="shrink-0 border-b border-[var(--border)] px-4 pt-2.5 pb-2.5">
              <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-[var(--border-strong)]" aria-hidden="true" />
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-base font-extrabold text-[var(--ink)] truncate">
                    Keranjang ({formatNumber(totalCartItems)} barang)
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Tutup keranjang"
                  onClick={() => setCartSheetOpen(false)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] cursor-pointer shrink-0"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Scrollable Cart Items, Customer & Payment Options */}
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3 space-y-4">
              {cart.length === 0 ? (
                <EmptyState
                  icon={<ShoppingCart className="h-5 w-5" />}
                  title="Keranjang masih kosong"
                  description="Ketuk barang di daftar kasir untuk menambah ke keranjang."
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
                            label: `${u.unit_name} (${formatNumber(u.conversion_factor)} ${line.product.base_unit})`,
                          })),
                      ];
                      const isLastUnit = line.qty <= 1;
                      return (
                        <li
                          key={`${line.product.id}-${line.unit_name}`}
                          className="py-3 first:pt-0 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold leading-snug line-clamp-2 break-words text-[var(--ink)]">
                                {line.product.name}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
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
                            {/* 3-control stepper: Trash replaces Minus at qty===1 (saves 48px!) */}
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                aria-label={isLastUnit ? 'Hapus barang' : 'Kurangi jumlah'}
                                onClick={() =>
                                  updateCartLineQty(line.product.id, line.unit_name, -1)
                                }
                                className={`flex min-h-11 min-w-11 items-center justify-center rounded-xl border cursor-pointer ${
                                  isLastUnit
                                    ? 'border-[var(--danger)]/35 bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink)]'
                                }`}
                              >
                                {isLastUnit ? (
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Minus className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                              <span className="w-7 text-center text-sm font-bold tabular-nums">
                                {formatNumber(line.qty)}
                              </span>
                              <button
                                type="button"
                                aria-label="Tambah jumlah"
                                onClick={() =>
                                  updateCartLineQty(line.product.id, line.unit_name, 1)
                                }
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink)] cursor-pointer"
                              >
                                <Plus className="h-4 w-4" aria-hidden="true" />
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

                  {/* Safely separated Clear Cart action (requires ConfirmDialog!) */}
                  <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                      leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => setClearCartConfirmOpen(true)}
                    >
                      Kosongkan Keranjang
                    </Button>
                  </div>

                  {/* Customer, Note, Discount & Loyalty */}
                  <div className="border-t border-[var(--border)] pt-3 space-y-2.5">
                    <Select
                      label="Pelanggan (opsional)"
                      value={selectedCustomerId}
                      onChange={(e) => {
                        setSelectedCustomerId(e.target.value);
                        setRedeemPointsInput('');
                      }}
                      options={[
                        { value: '', label: 'Pelanggan Umum' },
                        ...customers.map((c) => {
                          const remLimit = Math.max(0, (c.credit_limit ?? 0) - (c.total_debt ?? 0));
                          const limitPart =
                            (c.credit_limit ?? 0) > 0
                              ? ` · Sisa limit ${formatRupiah(remLimit)}`
                              : '';
                          const pointPart = c.points ? ` · ${formatNumber(c.points)} poin` : '';
                          return {
                            value: c.id,
                            label: `${c.name}${limitPart}${pointPart}`,
                          };
                        }),
                      ]}
                    />

                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        label="Catatan / Nama"
                        placeholder="Mis. Ibu Ani"
                        value={buyerNote}
                        onChange={(e) => setBuyerNote(e.target.value)}
                        className="min-h-11"
                      />
                      <RupiahInput
                        label="Diskon Nota"
                        leftAddon="Rp"
                        allowEmpty
                        placeholder="0"
                        value={cartDiscountRp}
                        onValueChange={(val) => {
                          setCartDiscountRp(val);
                          if (val <= 0) setSupervisorPin('');
                        }}
                        className="min-h-11 font-semibold"
                      />
                    </div>

                    {/* Cashier Discount Guard: Inline Supervisor PIN */}
                    {needsSupervisorPin && (
                      <div className="rounded-xl border border-[var(--warning)]/45 bg-[var(--warning-soft)]/70 p-3 space-y-2">
                        <p className="text-xs font-semibold text-[var(--warning)]">
                          Peran Kasir perlu PIN Pemilik / Manajer untuk memberikan diskon nota.
                        </p>
                        <Input
                          type="password"
                          inputMode="numeric"
                          maxLength={6}
                          label="PIN Pengawas (Pemilik / Manajer)"
                          placeholder="Masukkan 4-6 digit PIN"
                          value={supervisorPin}
                          onChange={(e) =>
                            setSupervisorPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          className="min-h-11 font-mono tracking-widest bg-[var(--surface)]"
                        />
                      </div>
                    )}

                    {selectedCustomer && loyaltyCfg?.enabled && maxRedeemablePoints > 0 && (
                      <Input
                        label={`Tukar Poin Pelanggan (saldo: ${formatNumber(maxRedeemablePoints)} poin)`}
                        inputMode="numeric"
                        placeholder="0"
                        value={redeemPointsInput}
                        onChange={(e) =>
                          setRedeemPointsInput(e.target.value.replace(/\D/g, ''))
                        }
                        hint={`1 poin = ${formatRupiah(loyaltyCfg.point_value_rp)}`}
                        className="min-h-11"
                      />
                    )}
                  </div>

                  {/* Payment Method Selection */}
                  <div className="border-t border-[var(--border)] pt-3 space-y-3">
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['CASH', 'QRIS', 'TRANSFER', 'DEBT'] as PaymentMethod[]).map((m) => (
                        <Button
                          key={m}
                          size="md"
                          className="min-h-11 px-2 text-xs"
                          variant={payMethod === m ? 'primary' : 'outline'}
                          onClick={() => {
                            setPayMethod(m);
                            if (m === 'TRANSFER' && !selectedBankAccountId && defaultBankAccountId) {
                              setSelectedBankAccountId(defaultBankAccountId);
                            }
                          }}
                        >
                          {m === 'CASH' ? 'Tunai' : m === 'DEBT' ? 'Kasbon' : m === 'TRANSFER' ? 'Transfer' : 'QRIS'}
                        </Button>
                      ))}
                    </div>

                    {payMethod === 'DEBT' && !selectedCustomerId && (
                      <div
                        role="status"
                        className="flex items-start gap-2 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3 text-xs font-medium text-[var(--warning)]"
                      >
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          Pilih nama pelanggan pada kolom <strong>Pelanggan</strong> di atas terlebih dahulu untuk mencatat Kasbon.
                        </span>
                      </div>
                    )}

                    {payMethod === 'DEBT' && selectedCustomer && (
                      <div
                        role="status"
                        className={`flex items-start gap-2 rounded-xl border p-3 text-xs font-medium tabular-nums ${
                          kasbonLimitBlocked
                            ? 'border-[var(--danger)]/45 bg-[var(--danger-soft)] text-[var(--danger)]'
                            : 'border-[var(--info)]/35 bg-[var(--info-soft)] text-[var(--info)]'
                        }`}
                      >
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="space-y-0.5">
                          {(selectedCustomer.credit_limit ?? 0) <= 0 ? (
                            <p>
                              <strong>{selectedCustomer.name}</strong> belum memiliki limit kasbon aktif (Rp 0). Atur limit di menu Pelanggan pada komputer kasir.
                            </p>
                          ) : cartGrandTotal > selectedCustomerRemainingLimit ? (
                            <p>
                              Total tagihan ({formatRupiah(cartGrandTotal)}) melebihi sisa limit kasbon{' '}
                              <strong>{selectedCustomer.name}</strong> (Sisa limit:{' '}
                              <strong>{formatRupiah(selectedCustomerRemainingLimit)}</strong>).
                            </p>
                          ) : (
                            <p>
                              Sisa limit kasbon <strong>{selectedCustomer.name}</strong>:{' '}
                              <strong>{formatRupiah(selectedCustomerRemainingLimit)}</strong> dari{' '}
                              {formatRupiah(selectedCustomer.credit_limit)}.
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    {payMethod === 'QRIS' && (
                      <div className="space-y-3 rounded-2xl bg-[var(--surface-muted)]/60 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="text-xs font-bold text-[var(--ink)] flex items-center gap-1.5">
                              <QrCode className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                              QRIS Toko
                            </span>
                            <p className="text-[11px] font-bold text-[var(--brand)] tabular-nums mt-0.5">
                              Tagihan: {formatRupiah(cartGrandTotal)}
                              {taxEnabled ? ` (termasuk PPN ${formatNumber(taxPercent)}%)` : ''}
                            </p>
                          </div>
                          {effectiveQrisSrc && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="min-h-11"
                              leftIcon={<Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
                              onClick={() => setQrisModalOpen(true)}
                            >
                              Perbesar
                            </Button>
                          )}
                        </div>

                        {effectiveQrisSrc ? (
                          <div className="flex flex-col items-center">
                            <button
                              type="button"
                              onClick={() => setQrisModalOpen(true)}
                              className="rounded-2xl bg-white p-3 border border-[var(--border)] shadow-xs cursor-zoom-in"
                            >
                              <img
                                src={effectiveQrisSrc}
                                alt="QRIS Pembayaran Toko"
                                className="max-h-52 w-auto object-contain rounded-lg"
                              />
                            </button>
                            <p className="mt-1.5 text-[11px] text-[var(--ink-muted)] text-center">
                              Minta pembeli scan QRIS di atas, lalu tekan Bayar.
                            </p>
                          </div>
                        ) : (
                          <p className="text-xs text-[var(--ink-muted)] text-center py-2">
                            QRIS toko belum diatur. Unggah di Pengaturan &gt; Rekening &amp; QRIS pada komputer kasir.
                          </p>
                        )}

                        <Input
                          label="No. Referensi / Bukti Bayar Pelanggan (opsional)"
                          placeholder="Contoh: Nama pengirim atau kode transaksi QRIS"
                          value={paymentRef}
                          onChange={(e) => setPaymentRef(e.target.value)}
                        />
                      </div>
                    )}

                    {payMethod === 'TRANSFER' && (
                      <div className="space-y-3 rounded-2xl bg-[var(--surface-muted)]/60 p-3.5">
                        <div className="space-y-2">
                          <div>
                            <p className="text-xs font-bold text-[var(--ink)] flex items-center gap-1.5">
                              <Landmark className="h-4 w-4 text-[var(--brand)]" aria-hidden="true" />
                              Transfer ke Rekening Toko
                            </p>
                            <p className="text-[11px] font-bold text-[var(--brand)] tabular-nums mt-0.5">
                              Nominal transfer: {formatRupiah(cartGrandTotal)}
                              {taxEnabled ? ` (termasuk PPN ${formatNumber(taxPercent)}%)` : ''}
                            </p>
                          </div>
                          {bankAccounts.length > 0 ? (
                            <div className="space-y-2">
                              {bankAccounts.map((acc) => {
                                const selected = selectedBankAccountId === acc.id;
                                return (
                                  <div
                                    key={acc.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => setSelectedBankAccountId(acc.id)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        setSelectedBankAccountId(acc.id);
                                      }
                                    }}
                                    className={`rounded-xl border p-3 transition-all cursor-pointer ${
                                      selected
                                        ? 'border-[var(--brand)] bg-[var(--brand-soft)]/55 ring-1 ring-[var(--brand)]'
                                        : 'border-[var(--border)] bg-[var(--surface)]'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-sm font-extrabold text-[var(--ink)] truncate">
                                          {acc.bank_name}
                                        </span>
                                        {acc.is_default && <Badge tone="brand">Utama</Badge>}
                                      </div>
                                      {selected && (
                                        <CheckCircle2 className="h-4 w-4 text-[var(--brand)] shrink-0" aria-hidden="true" />
                                      )}
                                    </div>
                                    <div className="mt-1 flex items-center justify-between gap-2">
                                      <span className="font-mono text-sm font-bold tracking-wider text-[var(--ink)] select-all">
                                        {acc.account_number}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleCopyMobileBank(acc);
                                        }}
                                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--ink-muted)] cursor-pointer shrink-0"
                                      >
                                        {copiedBankId === acc.id ? (
                                          <>
                                            <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                                            Tersalin
                                          </>
                                        ) : (
                                          <>
                                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                            Salin
                                          </>
                                        )}
                                      </button>
                                    </div>
                                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                      a.n. <strong className="text-[var(--ink)]">{acc.account_holder}</strong>
                                    </p>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-xs text-[var(--ink-muted)]">
                              Belum ada rekening toko. Tambahkan di Pengaturan &gt; Rekening &amp; QRIS pada komputer kasir.
                            </p>
                          )}
                        </div>

                        <Input
                          label="No. Referensi / Bukti Transfer Pelanggan (opsional)"
                          placeholder="Contoh: Nama pengirim atau kode mutasi transfer"
                          value={paymentRef}
                          onChange={(e) => setPaymentRef(e.target.value)}
                        />
                      </div>
                    )}

                    {payMethod === 'CASH' && (
                      <div className="space-y-2">
                        <RupiahInput
                          label="Uang Diterima (opsional)"
                          leftAddon="Rp"
                          allowEmpty
                          placeholder={formatRupiah(cartGrandTotal, false)}
                          value={cashReceivedRp}
                          onValueChange={(val) => setCashReceivedRp(val)}
                          onKeyDown={(e) => {
                            if (
                              e.key === 'Enter' &&
                              cart.length > 0 &&
                              !checkingOut &&
                              !checkoutDisabled
                            ) {
                              e.preventDefault();
                              void handleMobileCheckout();
                            }
                          }}
                          className="min-h-12 text-base font-bold"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            variant="primary"
                            size="sm"
                            className="min-h-11"
                            onClick={() => setCashReceivedRp(cartGrandTotal)}
                          >
                            Uang Pas
                          </Button>
                          {mobileSmartCashOptions.map((amt) => (
                            <Button
                              key={amt}
                              variant="secondary"
                              size="sm"
                              className="min-h-11 tabular-nums"
                              onClick={() => setCashReceivedRp(amt)}
                            >
                              {formatRupiah(amt, false)}
                            </Button>
                          ))}
                        </div>
                        {cashShortfall > 0 ? (
                          <p className="text-xs font-bold text-[var(--danger)] tabular-nums">
                            Kurang {formatRupiah(cashShortfall)}
                          </p>
                        ) : cashNum > 0 ? (
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                            Kembalian:{' '}
                            <strong className="text-[var(--success)]">
                              {formatRupiah(changeAmount)}
                            </strong>
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Sticky Bottom-Sheet Footer Actions */}
            {cart.length > 0 && (
              <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom,0px))] space-y-2.5">
                <div className="space-y-1 text-xs tabular-nums">
                  {(cartDiscountNum > 0 || pointsDiscountRp > 0 || taxEnabled) && (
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
                      <span>Tukar {formatNumber(redeemPointsNum)} Poin</span>
                      <span>-{formatRupiah(pointsDiscountRp)}</span>
                    </div>
                  )}
                  {taxEnabled && (
                    <div className="flex items-center justify-between text-[var(--ink-muted)]">
                      <span>PPN ({formatNumber(taxPercent)}%)</span>
                      <span>{formatRupiah(taxAmount)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-base font-extrabold text-[var(--ink)]">
                    <span>Total Bayar</span>
                    <span className="text-lg font-black text-[var(--brand)]">
                      {formatRupiah(cartGrandTotal)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="outline"
                    size="lg"
                    className="w-full min-h-12 px-2 text-xs sm:text-sm"
                    loading={holdingCart}
                    disabled={checkingOut}
                    leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void handleMobileHoldToDesktop()}
                  >
                    Kirim ke Kasir
                  </Button>
                  <Button
                    variant="success"
                    size="lg"
                    className="w-full min-h-12 px-2 text-xs sm:text-sm"
                    loading={checkingOut}
                    disabled={checkoutDisabled}
                    leftIcon={<CheckCircle2 className="h-4.5 w-4.5" aria-hidden="true" />}
                    onClick={() => void handleMobileCheckout()}
                  >
                    Bayar ({paymentMethodLabel(payMethod)})
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Fixed Touch Bottom Navigation Bar (Strictly filtered, 360px 5-tab fit) */}
      <nav
        aria-label="Navigasi mode HP"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
      >
        <div
          className="mx-auto grid max-w-lg gap-0.5"
          style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
        >
          {navItems.map((item) => {
            const active = mode === item.id;
            const showCartBadge = item.id === 'pos' && totalCartItems > 0 && mode !== 'pos';
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setMode(item.id)}
                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1.5 text-[10px] leading-tight tracking-tight transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-bold'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-muted)] font-semibold'
                }`}
              >
                <span className="relative inline-flex items-center justify-center">
                  {item.icon}
                  {showCartBadge && (
                    <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--brand)] px-1 text-[9px] font-extrabold text-[var(--brand-ink)] tabular-nums">
                      {totalCartItems > 99 ? '99+' : formatNumber(totalCartItems)}
                    </span>
                  )}
                </span>
                <span className="truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
