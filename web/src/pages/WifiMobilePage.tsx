import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Activity,
  Check,
  ClipboardCheck,
  Copy,
  ExternalLink,
  Laptop,
  Monitor,
  Power,
  QrCode,
  RefreshCw,
  ScanBarcode,
  Search,
  Shield,
  ShoppingCart,
  Smartphone,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, ApiError, useRealtimeEvents } from '../lib/api';
import { formatRelativeIndo, formatTimeIndo, permissionLabel, roleLabel } from '../lib/format';
import { useAppStore } from '../lib/store';
import type {
  DisplayInfoResponse,
  NavRoute,
  PairedDevice,
  PairingCodeResponse,
  RealtimeEvent,
  UserRole,
  WifiDiagnostics,
  WifiPermission,
  WifiServerStatus,
} from '../types';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  Select,
  StatCard,
  TableContainer,
} from '../components/ui';

interface PermissionPreset {
  id: string;
  title: string;
  description: string;
  role: UserRole;
  permissions: WifiPermission[];
  icon: React.ReactNode;
  badgeTone: 'brand' | 'info' | 'warning' | 'success';
}

const PRESETS: PermissionPreset[] = [
  {
    id: 'scanner',
    title: 'Hanya Scanner Kasir',
    description: 'HP bekerja sebagai scanner barcode nirkabel. Setiap scan langsung masuk keranjang POS komputer.',
    role: 'CASHIER',
    permissions: ['scanner_only'],
    icon: <ScanBarcode className="h-5 w-5" aria-hidden="true" />,
    badgeTone: 'brand',
  },
  {
    id: 'scanner_stock',
    title: 'Scanner + Cek Stok',
    description: 'Cocok untuk staf toko: scan barang untuk cek harga ecer, harga grosir, lokasi rak, dan sisa stok.',
    role: 'CASHIER',
    permissions: ['scanner_only', 'stock_view'],
    icon: <Search className="h-5 w-5" aria-hidden="true" />,
    badgeTone: 'info',
  },
  {
    id: 'opname',
    title: 'Stock Opname',
    description: 'Scan barang di rak lalu masukkan hasil hitung fisik langsung ke sesi opname aktif di komputer.',
    role: 'MANAGER',
    permissions: ['scanner_only', 'stock_view', 'stock_opname'],
    icon: <ClipboardCheck className="h-5 w-5" aria-hidden="true" />,
    badgeTone: 'warning',
  },
  {
    id: 'mobile_pos',
    title: 'Kasir Mobile Penuh',
    description: 'Kasir antrean jam ramai: scan, cek stok, dan selesaikan transaksi langsung dari HP.',
    role: 'CASHIER',
    permissions: ['scanner_only', 'stock_view', 'mobile_pos'],
    icon: <ShoppingCart className="h-5 w-5" aria-hidden="true" />,
    badgeTone: 'success',
  },
];

interface ActivityItem {
  id: string;
  event: string;
  label: string;
  detail: string;
  deviceName?: string;
  ts: string;
  tone: 'brand' | 'success' | 'info' | 'warning' | 'danger';
}

function buildPairingUrl(rawUrl: string, selectedIp: string, fallbackPort: number): string {
  if (!rawUrl) return '';
  if (!selectedIp) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.hostname = selectedIp;
    if (!parsed.port && fallbackPort) parsed.port = String(fallbackPort);
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export default function WifiMobilePage({ onNavigate: _onNavigate }: { onNavigate?: (route: NavRoute) => void }) {
  const addToast = useAppStore((s) => s.addToast);
  const wsConnected = useAppStore((s) => s.wsConnected);
  const setApiPort = useAppStore((s) => s.setApiPort);

  const [status, setStatus] = useState<WifiServerStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<WifiDiagnostics | null>(null);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);

  const [portInput, setPortInput] = useState('8787');
  const [selectedIp, setSelectedIp] = useState('');

  // QR Dialog state
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [presetId, setPresetId] = useState<string>('scanner_stock');
  const [generatingQr, setGeneratingQr] = useState(false);
  const [pairing, setPairing] = useState<PairingCodeResponse | null>(null);
  const [qrImageUrl, setQrImageUrl] = useState<string>('');
  const [remainingSecs, setRemainingSecs] = useState<number>(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Revoke confirmation
  const [revokeTarget, setRevokeTarget] = useState<PairedDevice | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Live activity feed
  const [activities, setActivities] = useState<ActivityItem[]>([]);

  // Customer Display (read-only tablet/phone screen)
  const [displayInfo, setDisplayInfo] = useState<DisplayInfoResponse | null>(null);
  const [displayQrUrl, setDisplayQrUrl] = useState<string>('');
  const [displayLoading, setDisplayLoading] = useState(false);

  const loadDisplayInfo = useCallback(async () => {
    setDisplayLoading(true);
    try {
      const info = await api.wifi.displayInfo();
      setDisplayInfo(info);
    } catch {
      setDisplayInfo(null);
    } finally {
      setDisplayLoading(false);
    }
  }, []);

  const loadData = useCallback(async () => {
    try {
      const [st, devs, diag] = await Promise.all([
        api.wifi.status(),
        api.wifi.listDevices(),
        api.wifi.diagnostics().catch(() => null),
      ]);
      setStatus(st);
      setDevices(devs);
      if (diag) setDiagnostics(diag);
      if (st.port) {
        setPortInput(String(st.port));
        setApiPort(st.port);
      }
      if (st.lan_ips?.length) {
        setSelectedIp((prev) => prev || st.lan_ips[0]);
      }
      if (st.running) {
        void loadDisplayInfo();
      }
    } catch (err) {
      addToast({
        title: 'Gagal memuat status WiFi Companion',
        description: err instanceof ApiError ? err.message : 'Pastikan server lokal berjalan.',
        tone: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast, loadDisplayInfo]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Realtime WS feed & device refresh
  const handleRealtime = useCallback((ev: RealtimeEvent) => {
    const ts = ev.ts || new Date().toISOString();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (ev.event === 'barcode_scanned') {
      setActivities((prev) => [
        {
          id,
          event: ev.event,
          label: `Scan Barcode (${ev.mode === 'opname' ? 'Opname' : ev.mode === 'lookup' ? 'Cek Stok' : 'Kasir'})`,
          detail: ev.barcode || '-',
          deviceName: ev.device_name || 'Perangkat WiFi',
          ts,
          tone: 'brand',
        },
        ...prev.slice(0, 29),
      ]);
      void api.wifi.listDevices().then(setDevices).catch(() => undefined);
    } else if (ev.event === 'device_paired') {
      setActivities((prev) => [
        {
          id,
          event: ev.event,
          label: 'Perangkat Baru Terhubung',
          detail: ev.device_name || 'HP baru berhasil dipairing',
          deviceName: ev.device_name,
          ts,
          tone: 'success',
        },
        ...prev.slice(0, 29),
      ]);
      void api.wifi.listDevices().then(setDevices).catch(() => undefined);
      setQrDialogOpen(false);
      addToast({
        title: 'HP Berhasil Terhubung!',
        description: ev.device_name ? `${ev.device_name} sekarang aktif di jaringan WiFi lokal.` : 'Perangkat baru siap digunakan.',
        tone: 'success',
      });
    } else if (ev.event === 'device_revoked') {
      setActivities((prev) => [
        {
          id,
          event: ev.event,
          label: 'Akses Perangkat Dicabut',
          detail: ev.device_name || ev.device_id || '-',
          ts,
          tone: 'danger',
        },
        ...prev.slice(0, 29),
      ]);
      void api.wifi.listDevices().then(setDevices).catch(() => undefined);
    } else if (ev.event === 'opname_submitted') {
      setActivities((prev) => [
        {
          id,
          event: ev.event,
          label: 'Hitungan Opname Masuk',
          detail: `Qty fisik: ${ev.counted_qty ?? '-'}`,
          deviceName: ev.device_name,
          ts,
          tone: 'warning',
        },
        ...prev.slice(0, 29),
      ]);
    } else if (ev.event === 'sale_created') {
      setActivities((prev) => [
        {
          id,
          event: ev.event,
          label: 'Transaksi Baru',
          detail: ev.invoice_no || ev.sale_id || '-',
          deviceName: ev.device_name,
          ts,
          tone: 'info',
        },
        ...prev.slice(0, 29),
      ]);
    }
  }, [addToast]);

  useRealtimeEvents(handleRealtime);

  // Countdown timer for pairing QR
  useEffect(() => {
    if (!qrDialogOpen || !pairing?.expires_at) {
      setRemainingSecs(0);
      return;
    }
    const tick = () => {
      const target = new Date(pairing.expires_at).getTime();
      const diff = Math.max(0, Math.floor((target - Date.now()) / 1000));
      setRemainingSecs(diff);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [qrDialogOpen, pairing?.expires_at]);

  const activePairingUrl = useMemo(() => {
    if (!pairing) return '';
    return buildPairingUrl(pairing.url, selectedIp, status?.port ?? (Number(portInput) || 8787));
  }, [pairing, selectedIp, status?.port, portInput]);

  const activeDisplayUrl = useMemo(() => {
    if (!displayInfo?.url) return '';
    return buildPairingUrl(displayInfo.url, selectedIp, status?.port ?? (Number(portInput) || 8787));
  }, [displayInfo?.url, selectedIp, status?.port, portInput]);

  // Render crisp SVG QR code as safe data URI
  useEffect(() => {
    if (!activePairingUrl) {
      setQrImageUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toString(activePairingUrl, {
      type: 'svg',
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#042f2e', light: '#ffffff' },
    })
      .then((svg) => {
        if (!cancelled) {
          setQrImageUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (!cancelled) setQrImageUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [activePairingUrl]);

  // Render crisp SVG QR code for read-only Customer Display
  useEffect(() => {
    if (!activeDisplayUrl) {
      setDisplayQrUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toString(activeDisplayUrl, {
      type: 'svg',
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#042f2e', light: '#ffffff' },
    })
      .then((svg) => {
        if (!cancelled) {
          setDisplayQrUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (!cancelled) setDisplayQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeDisplayUrl]);

  const handleToggleServer = async () => {
    setToggling(true);
    try {
      if (status?.running) {
        const next = await api.wifi.stop();
        setStatus(next);
        setDisplayInfo(null);
        addToast({ title: 'Server WiFi Lokal dihentikan', tone: 'info' });
      } else {
        const port = Number(portInput);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          addToast({ title: 'Port tidak valid', description: 'Gunakan angka port antara 1024–65535.', tone: 'warning' });
          return;
        }
        const next = await api.wifi.start(port);
        setStatus(next);
        if (next.port) setApiPort(next.port);
        if (next.lan_ips?.length && !selectedIp) setSelectedIp(next.lan_ips[0]);
        void loadDisplayInfo();
        api.wifi.diagnostics().then(setDiagnostics).catch(() => undefined);
        addToast({ title: 'Server WiFi Lokal aktif!', description: `Berjalan di port ${next.port}.`, tone: 'success' });
      }
    } catch (err) {
      addToast({
        title: 'Gagal mengubah status server',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setToggling(false);
    }
  };

  const handleGenerateQr = async (customPresetId?: string) => {
    const targetPreset = PRESETS.find((p) => p.id === (customPresetId ?? presetId)) ?? PRESETS[0];
    setPresetId(targetPreset.id);
    setGeneratingQr(true);
    setQrDialogOpen(true);
    try {
      const res = await api.wifi.createPairing({
        role: targetPreset.role,
        permissions: targetPreset.permissions,
        ttl_secs: 300,
        selected_ip: selectedIp || undefined,
      });
      setPairing(res);
      if (res.lan_ips?.length && !selectedIp) setSelectedIp(res.lan_ips[0]);
    } catch (err) {
      addToast({
        title: 'Gagal membuat kode pairing',
        description: err instanceof ApiError ? err.message : 'Pastikan Server WiFi Lokal sedang aktif.',
        tone: 'error',
      });
    } finally {
      setGeneratingQr(false);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await api.wifi.revokeDevice(revokeTarget.id);
      setDevices((prev) => prev.filter((d) => d.id !== revokeTarget.id));
      addToast({
        title: 'Akses perangkat dicabut',
        description: `${revokeTarget.device_name} langsung terputus dari server.`,
        tone: 'success',
      });
      setRevokeTarget(null);
    } catch (err) {
      addToast({
        title: 'Gagal mencabut akses',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan.',
        tone: 'error',
      });
    } finally {
      setRevoking(false);
    }
  };

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      addToast({ title: `${label} disalin`, tone: 'success', durationMs: 2000 });
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      addToast({ title: 'Gagal menyalin teks', tone: 'warning' });
    }
  };

  const activeDevices = devices.filter((d) => !d.revoked_at);
  const onlineCount = activeDevices.filter((d) => d.online).length;
  const totalScans = activeDevices.reduce((sum, d) => sum + (d.scan_count || 0), 0);
  const currentPort = status?.port || Number(portInput) || 8787;
  const firewallCmd = `netsh advfirewall firewall add rule name="TokoLoka LAN (${currentPort})" dir=in action=allow protocol=TCP localport=${currentPort} profile=private`;

  const mins = String(Math.floor(remainingSecs / 60)).padStart(2, '0');
  const secs = String(remainingSecs % 60).padStart(2, '0');
  const activePreset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <Card className="border-[var(--brand)]/30 bg-gradient-to-br from-[var(--brand-soft)] via-[var(--surface)] to-[var(--surface)]">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={status?.running ? 'success' : 'neutral'} dot>
                {status?.running ? 'Server WiFi Lokal Aktif' : 'Server Nonaktif'}
              </Badge>
              <Badge tone={wsConnected ? 'brand' : 'warning'} dot>
                {wsConnected ? 'Realtime WebSocket Terhubung' : 'Menunggu WebSocket'}
              </Badge>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--ink)] flex items-center gap-2.5">
              <Wifi className="h-7 w-7 text-[var(--brand)] shrink-0" aria-hidden="true" />
              WiFi Companion &amp; Scanner HP
            </h1>
            <p className="text-sm sm:text-base text-[var(--ink-muted)] leading-relaxed">
              Ubah HP Anda jadi <strong>Scanner Barcode Nirkabel</strong>, Alat <strong>Cek Stok</strong>,{' '}
              <strong>Stock Opname</strong>, dan <strong>Kasir Keliling</strong> lewat WiFi Lokal:{' '}
              <span className="font-semibold text-[var(--brand)]">Tanpa Internet &amp; Tanpa Install Aplikasi.</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button
              variant="primary"
              size="lg"
              disabled={!status?.running}
              leftIcon={<QrCode className="h-5 w-5" aria-hidden="true" />}
              onClick={() => void handleGenerateQr()}
            >
              Buat QR Pairing HP
            </Button>
            <Button
              variant={status?.running ? 'outline' : 'success'}
              size="lg"
              loading={toggling || loading}
              leftIcon={<Power className="h-5 w-5" aria-hidden="true" />}
              onClick={() => void handleToggleServer()}
            >
              {status?.running ? 'Stop Server' : 'Mulai Server'}
            </Button>
          </div>
        </div>
      </Card>

      {/* Stats */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Status Server"
          value={status?.running ? `Port ${currentPort}` : 'Berhenti'}
          sublabel={selectedIp || status?.lan_ips?.[0] || 'localhost'}
          tone={status?.running ? 'success' : 'neutral'}
          icon={status?.running ? <Wifi className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
        />
        <StatCard
          label="HP Online"
          value={onlineCount}
          sublabel={`${activeDevices.length} terdaftar`}
          tone="brand"
          icon={<Smartphone className="h-5 w-5" />}
        />
        <StatCard
          label="Koneksi Live"
          value={status?.connected_ws_clients ?? 0}
          sublabel="WebSocket aktif"
          tone="info"
          icon={<Laptop className="h-5 w-5" />}
        />
        <StatCard
          label="Total Scan HP"
          value={totalScans}
          sublabel="Semua perangkat"
          tone="warning"
          icon={<ScanBarcode className="h-5 w-5" />}
        />
      </div>

      {/* Server Config + Quick QR Presets */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-1 space-y-4">
          <CardHeader
            title="Konfigurasi Jaringan Lokal"
            subtitle="Pilih adapter WiFi yang sama dengan HP Anda"
          />
          <Input
            label="Port Server LAN"
            type="number"
            min={1024}
            max={65535}
            value={portInput}
            onChange={(e) => setPortInput(e.target.value)}
            hint="Default: 8787 (ubah jika bentrok dengan aplikasi lain)"
          />
          <Select
            label="Alamat IP LAN (Untuk QR Code)"
            value={selectedIp}
            onChange={(e) => setSelectedIp(e.target.value)}
            options={
              status?.lan_ips?.length
                ? status.lan_ips.map((ip) => ({ value: ip, label: `${ip}:${currentPort}` }))
                : [{ value: '', label: 'Terdeteksi otomatis saat server aktif' }]
            }
          />
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void loadData()}
            >
              Segarkan IP &amp; Perangkat
            </Button>
            <Button
              variant={status?.running ? 'danger' : 'primary'}
              size="sm"
              loading={toggling}
              onClick={() => void handleToggleServer()}
            >
              {status?.running ? 'Matikan LAN Server' : 'Nyalakan LAN Server'}
            </Button>
          </div>
          <p className="text-[11px] text-[var(--ink-subtle)] flex items-start gap-1.5 leading-relaxed">
            <Shield className="h-3.5 w-3.5 text-[var(--brand)] shrink-0 mt-0.5" aria-hidden="true" />
            Keamanan berlapis: kode pairing 6 digit hanya berlaku 5 menit &amp; sekali pakai. Token HP disimpan ter-hash SHA-256.
          </p>

          {diagnostics && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 space-y-2 text-xs">
              <div className="font-bold text-[var(--ink)] flex items-center justify-between">
                <span>Cek Kesiapan HP &amp; Firewall</span>
                <Badge tone={diagnostics.server_running && !diagnostics.is_loopback_only ? 'success' : 'warning'}>
                  {diagnostics.server_running && !diagnostics.is_loopback_only ? 'Siap Scan' : 'Perlu Cek'}
                </Badge>
              </div>
              <ul className="space-y-1 text-[11px] text-[var(--ink-muted)]">
                <li>
                  • Server LAN: <strong className="text-[var(--ink)]">{diagnostics.server_running ? `Aktif (Port ${diagnostics.port})` : 'Mati'}</strong>
                </li>
                <li>
                  • IP WiFi Utama: <strong className="font-mono text-[var(--ink)]">{diagnostics.primary_ip}</strong>
                  {diagnostics.is_loopback_only && ' (pastikan PC terhubung ke WiFi toko)'}
                </li>
                <li>
                  • Cetak dari HP ke Printer Kasir:{' '}
                  <strong className="text-[var(--ink)]">
                    {diagnostics.remote_print_available
                      ? diagnostics.printer_name || 'Siap (atur nama printer di Pengaturan)'
                      : 'Tersedia di aplikasi .exe Windows'}
                  </strong>
                </li>
              </ul>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={copiedKey === 'fw-diag' ? <Check className="h-3.5 w-3.5" /> : <Terminal className="h-3.5 w-3.5" />}
                  onClick={() => void copyText('fw-diag', diagnostics.firewall_ps_command, 'Perintah firewall')}
                >
                  {copiedKey === 'fw-diag' ? 'Perintah Firewall Disalin' : 'Salin Izin Firewall Windows'}
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card className="xl:col-span-2">
          <CardHeader
            title="Buat QR Code Berdasarkan Hak Akses"
            subtitle="Pilih peran yang diizinkan untuk HP yang akan dipairing"
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {PRESETS.map((preset) => (
              <div
                key={preset.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/45 p-4 hover:border-[var(--brand)] transition-colors"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--brand)] border border-[var(--border)]">
                      {preset.icon}
                    </div>
                    <Badge tone={preset.badgeTone}>{roleLabel(preset.role)}</Badge>
                  </div>
                  <h3 className="text-sm font-bold text-[var(--ink)]">{preset.title}</h3>
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">{preset.description}</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!status?.running}
                  leftIcon={<QrCode className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => void handleGenerateQr(preset.id)}
                >
                  Tampilkan QR Code
                </Button>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Connected Devices + Live Feed */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Daftar Perangkat Terhubung"
            subtitle="Cabut akses kapan saja — koneksi WebSocket HP akan langsung diputus"
            action={
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void loadData()}
              >
                Refresh
              </Button>
            }
          />
          {activeDevices.length === 0 ? (
            <EmptyState
              icon={<Smartphone className="h-6 w-6" />}
              title="Belum ada HP yang dipairing"
              description="Klik 'Buat QR Pairing HP' lalu scan kode QR menggunakan kamera HP yang terhubung di WiFi yang sama."
              action={
                <Button
                  variant="primary"
                  disabled={!status?.running}
                  onClick={() => void handleGenerateQr()}
                >
                  Buat QR Sekarang
                </Button>
              }
            />
          ) : (
            <TableContainer caption="Tabel perangkat HP terhubung">
              <thead>
                <tr>
                  <th>Perangkat</th>
                  <th>IP Address</th>
                  <th>Hak Akses</th>
                  <th>Terakhir Aktif</th>
                  <th className="text-right">Scan</th>
                  <th className="text-right">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {activeDevices.map((dev) => (
                  <tr key={dev.id}>
                    <th>
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                            dev.online ? 'bg-[var(--success)]' : 'bg-[var(--ink-subtle)]/50'
                          }`}
                          title={dev.online ? 'Online' : 'Offline'}
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--ink)] truncate">{dev.device_name}</p>
                          <p className="text-[11px] font-normal text-[var(--ink-subtle)]">
                            {dev.online ? 'Online' : 'Offline'} • {roleLabel(dev.role)}
                          </p>
                        </div>
                      </div>
                    </th>
                    <td className="font-mono text-xs text-[var(--ink-muted)]">{dev.ip_address || '-'}</td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {dev.permissions.map((perm) => (
                          <Badge key={perm} tone="brand">
                            {permissionLabel(perm)}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="text-xs text-[var(--ink-muted)] whitespace-nowrap">
                      {dev.last_seen_at ? formatRelativeIndo(dev.last_seen_at) : 'Belum aktif'}
                    </td>
                    <td className="text-right font-bold tabular-nums">{dev.scan_count ?? 0}</td>
                    <td className="text-right">
                      <Button
                        variant="danger"
                        size="sm"
                        leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => setRevokeTarget(dev)}
                      >
                        Cabut Akses
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableContainer>
          )}
        </Card>

        <Card className="xl:col-span-1">
          <CardHeader
            title="Aktivitas Live HP"
            subtitle="Scan barcode & aksi terbaru secara real-time"
          />
          {activities.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-6 text-center text-xs text-[var(--ink-muted)]">
              <Activity className="mx-auto mb-2 h-6 w-6 text-[var(--ink-subtle)]" aria-hidden="true" />
              Belum ada aktivitas masuk. Saat HP melakukan scan barcode atau opname, akan muncul otomatis di sini.
            </div>
          ) : (
            <ul className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {activities.map((item) => (
                <li
                  key={item.id}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/55 p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={item.tone}>{item.label}</Badge>
                    <span className="text-[10px] text-[var(--ink-subtle)] tabular-nums">
                      {formatTimeIndo(item.ts)}
                    </span>
                  </div>
                  <p className="font-mono font-bold text-[var(--ink)]">{item.detail}</p>
                  {item.deviceName && (
                    <p className="text-[11px] text-[var(--ink-muted)]">Dari: {item.deviceName}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Read-Only Customer Display Card */}
      <Card className="border-[var(--info)]/35 bg-gradient-to-br from-[var(--info-soft)]/55 via-[var(--surface)] to-[var(--surface)]">
        <CardHeader
          title="Layar Pembeli di Tablet / HP (Gratis!)"
          subtitle="Ubah tablet Android bekas atau HP kedua jadi layar harga pembeli tanpa kabel tambahan"
          action={
            <div className="flex items-center gap-2">
              <Badge tone="info" dot>
                100% Read-Only
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                loading={displayLoading}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void loadDisplayInfo()}
              >
                Segarkan
              </Button>
            </div>
          }
        />
        {!status?.running ? (
          <p className="text-sm text-[var(--ink-muted)]">
            Nyalakan <strong>Server WiFi Lokal</strong> terlebih dahulu untuk mendapatkan tautan &amp; QR Code Layar Pembeli.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-[auto_1fr] items-center">
            <div className="flex flex-col items-center rounded-2xl border border-[var(--border)] bg-white p-4 text-slate-900 mx-auto md:mx-0">
              {displayQrUrl ? (
                <img
                  src={displayQrUrl}
                  alt={`QR Code Layar Pembeli ${activeDisplayUrl}`}
                  className="h-44 w-44 rounded-lg"
                />
              ) : (
                <div className="flex h-44 w-44 items-center justify-center text-xs text-slate-500">
                  Menyiapkan QR...
                </div>
              )}
              <span className="mt-1.5 text-[11px] font-semibold text-slate-600 inline-flex items-center gap-1">
                <Monitor className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                Scan dari tablet pembeli
              </span>
            </div>
            <div className="space-y-3 min-w-0">
              <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
                Tautan khusus ini bersifat <strong>100% read-only</strong>: tablet hanya menampilkan{' '}
                <strong>keranjang belanja, total, dan ucapan terima kasih</strong> secara real-time tanpa akses ke menu kasir, stok, atau laporan.
              </p>
              {activeDisplayUrl ? (
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-subtle)]">
                    Alamat Layar Pembeli
                  </p>
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
                    <a
                      href={activeDisplayUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex-1 min-w-0 text-xs font-mono text-[var(--brand)] underline [overflow-wrap:anywhere]"
                    >
                      {activeDisplayUrl}
                    </a>
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={copiedKey === 'display' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      onClick={() => void copyText('display', activeDisplayUrl, 'URL Layar Pembeli')}
                    >
                      {copiedKey === 'display' ? 'Tersalin' : 'Salin Link'}
                    </Button>
                    <a
                      href={activeDisplayUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface-muted)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Buka
                    </a>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[var(--warning)]">
                  Klik Segarkan untuk membuat token Layar Pembeli.
                </p>
              )}
              <p className="text-[11px] text-[var(--ink-subtle)] flex items-start gap-1.5">
                <Shield className="h-3.5 w-3.5 text-[var(--info)] shrink-0 mt-0.5" aria-hidden="true" />
                Aman untuk pelanggan: token tampilan tidak bisa memanggil API transaksi atau membaca data toko lain.
              </p>
            </div>
          </div>
        )}
      </Card>

      {/* Windows Firewall Helper Guide */}
      <Card>
        <CardHeader
          title="Panduan Jika HP Tidak Bisa Membuka Alamat (Windows Firewall)"
          subtitle="Izinkan port TokoLoka di jaringan Private/WiFi toko hanya sekali"
        />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ol className="list-decimal list-inside space-y-1.5 text-sm text-[var(--ink-muted)]">
            <li>Pastikan komputer &amp; HP tersambung ke <strong>jaringan WiFi / router yang sama</strong>.</li>
            <li>Saat jendela <em>Windows Defender Firewall</em> muncul pertama kali, centang <strong>Private networks</strong> lalu klik <strong>Allow access</strong>.</li>
            <li>Jika terblokir, buka <strong>Command Prompt (Run as Administrator)</strong> dan jalankan perintah di samping.</li>
            <li>Catatan kamera HP: jika browser menampilkan peringatan HTTP, aplikasi HP otomatis menyediakan tombol <strong>Foto Barcode</strong> &amp; <strong>Input Manual</strong>.</li>
          </ol>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                <Terminal className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
                Perintah Allow Port Windows Firewall
              </span>
              <Button
                variant="outline"
                size="sm"
                leftIcon={copiedKey === 'fw' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                onClick={() => void copyText('fw', firewallCmd, 'Perintah firewall')}
              >
                {copiedKey === 'fw' ? 'Tersalin' : 'Salin'}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-[#0b1514] px-3 py-2.5 text-[11px] font-mono text-emerald-300">
              {firewallCmd}
            </pre>
          </div>
        </div>
      </Card>

      {/* Pairing QR Dialog */}
      <Dialog
        open={qrDialogOpen}
        onClose={() => setQrDialogOpen(false)}
        title="Scan QR Code dengan HP Anda"
        description={`Preset aktif: ${activePreset.title} • Kode berlaku 5 menit & sekali pakai`}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setQrDialogOpen(false)}>
              Tutup
            </Button>
            <Button
              variant="primary"
              loading={generatingQr}
              leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              onClick={() => void handleGenerateQr(presetId)}
            >
              Buat Kode Baru
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label="Preset Hak Akses"
              value={presetId}
              onChange={(e) => void handleGenerateQr(e.target.value)}
              options={PRESETS.map((p) => ({ value: p.id, label: p.title }))}
            />
            <Select
              label="Pilih IP WiFi"
              value={selectedIp}
              onChange={(e) => setSelectedIp(e.target.value)}
              options={
                (pairing?.lan_ips?.length ? pairing.lan_ips : status?.lan_ips ?? []).map((ip) => ({
                  value: ip,
                  label: ip,
                }))
              }
            />
          </div>

          <div className="flex flex-col items-center rounded-2xl border border-[var(--border)] bg-white p-5 text-center text-slate-900">
            {generatingQr || !qrImageUrl ? (
              <div className="flex h-64 w-64 items-center justify-center text-sm text-slate-500">
                Menyiapkan QR Code...
              </div>
            ) : (
              <img
                src={qrImageUrl}
                alt={`QR Code pairing ${activePairingUrl}`}
                className="h-64 w-64 rounded-lg"
              />
            )}
            <p className="mt-2 text-xs font-medium text-slate-600">
              {remainingSecs > 0 ? (
                <>
                  Berlaku selama <strong className="font-mono text-teal-700">{mins}:{secs}</strong>
                </>
              ) : (
                <span className="font-semibold text-rose-600">Kode kedaluwarsa — klik Buat Kode Baru</span>
              )}
            </p>
          </div>

          {pairing && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-center">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-subtle)]">
                  Kode Pairing 6 Digit
                </p>
                <p className="mt-1 font-mono text-3xl font-extrabold tracking-[0.22em] text-[var(--brand)] tabular-nums">
                  {pairing.pairing_code}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-1"
                  leftIcon={copiedKey === 'code' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  onClick={() => void copyText('code', pairing.pairing_code, 'Kode pairing')}
                >
                  {copiedKey === 'code' ? 'Tersalin' : 'Salin Kode'}
                </Button>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 flex flex-col justify-between">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-subtle)]">
                    URL Pairing Langsung
                  </p>
                  <a
                    href={activePairingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-xs font-mono text-[var(--brand)] underline [overflow-wrap:anywhere]"
                  >
                    {activePairingUrl}
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 self-start"
                  leftIcon={copiedKey === 'url' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  onClick={() => void copyText('url', activePairingUrl, 'URL pairing')}
                >
                  {copiedKey === 'url' ? 'Tersalin' : 'Salin URL'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Dialog>

      {/* Revoke Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void handleRevoke()}
        title="Cabut Akses Perangkat?"
        description={`Perangkat "${revokeTarget?.device_name ?? ''}" akan langsung diputus dan tidak dapat melakukan scan atau transaksi lagi hingga dipairing ulang.`}
        confirmLabel="Ya, Cabut Akses"
        tone="danger"
        loading={revoking}
      />
    </div>
  );
}
