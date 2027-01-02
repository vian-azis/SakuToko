import React, { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Barcode,
  Boxes,
  CalendarClock,
  CheckCircle2,
  Edit3,
  ImagePlus,
  Layers,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { ApiError, api, printHtmlDocument, resolveMediaUrl } from '../lib/api';
import {
  daysUntil,
  formatBytes,
  formatDateIndo,
  formatNumber,
  formatRupiah,
  generateEan13,
  generateSku,
} from '../lib/format';
import { useAppStore } from '../lib/store';
import { cn } from '../lib/cn';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  Pagination,
  RupiahInput,
  Select,
  Skeleton,
  Spinner,
  TableContainer,
  Tabs,
  Textarea,
} from '../components/ui';
import type {
  BarcodeLabelItem,
  Category,
  MediaSaveResult,
  NavRoute,
  Product,
  UpsertBundleComponentInput,
  UpsertPriceTierInput,
  UpsertProductRequest,
  UpsertProductUnitInput,
} from '../types';

const COMMON_UNITS = [
  'Pcs',
  'Kg',
  'Gram',
  'Liter',
  'Ml',
  'Bungkus',
  'Botol',
  'Sachet',
  'Dus',
  'Sak',
  'Pack',
  'Box',
  'Lusin',
  'Kaleng',
  'Roll',
  'Meter',
];

type ProductModalTab = 'info' | 'media' | 'units' | 'tiers' | 'bundle';

interface ProductFormState {
  sku: string;
  barcode: string;
  name: string;
  category_id: string;
  base_unit: string;
  buy_price_avg: string;
  buy_price_last: string;
  sell_price: string;
  stock_qty: string;
  min_stock: string;
  rack_location: string;
  description: string;
  expired_date: string;
  image_path: string | null;
  thumb_path: string | null;
  is_active: boolean;
  is_bundle: boolean;
  units: UpsertProductUnitInput[];
  price_tiers: UpsertPriceTierInput[];
  bundle_items: UpsertBundleComponentInput[];
}

function emptyForm(): ProductFormState {
  return {
    sku: '',
    barcode: '',
    name: '',
    category_id: '',
    base_unit: 'Pcs',
    buy_price_avg: '0',
    buy_price_last: '0',
    sell_price: '0',
    stock_qty: '0',
    min_stock: '5',
    rack_location: '',
    description: '',
    expired_date: '',
    image_path: null,
    thumb_path: null,
    is_active: true,
    is_bundle: false,
    units: [],
    price_tiers: [],
    bundle_items: [],
  };
}

function readProductsHashFilter(): string | null {
  if (typeof window === 'undefined') return null;
  const qIdx = window.location.hash.indexOf('?');
  if (qIdx === -1) return null;
  return new URLSearchParams(window.location.hash.slice(qIdx + 1)).get('filter');
}

export default function ProductsPage({
  onNavigate,
}: {
  onNavigate?: (route: NavRoute, query?: string) => void;
}) {
  const queryClient = useQueryClient();
  const user = useAppStore((s) => s.user);
  const store = useAppStore((s) => s.store);
  const addToast = useAppStore((s) => s.addToast);

  // RBAC: hide HPP/buy price & margin columns from CASHIER
  const canSeeCost = user?.role !== 'CASHIER';
  const canManage = user?.role !== 'CASHIER';

  // Filters
  const initialFilter = useMemo(() => readProductsHashFilter(), []);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(initialFilter === 'low_stock');
  const [expiringOnly, setExpiringOnly] = useState(initialFilter === 'expiring');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [sortBy, setSortBy] = useState('newest');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  useEffect(() => {
    const syncFilter = () => {
      const f = readProductsHashFilter();
      if (f === 'expiring') {
        setExpiringOnly(true);
        setPage(1);
      } else if (f === 'low_stock') {
        setLowStockOnly(true);
        setPage(1);
      }
    };
    window.addEventListener('hashchange', syncFilter);
    return () => window.removeEventListener('hashchange', syncFilter);
  }, []);

  // Bulk selection (id -> Product snapshot)
  const [selectedMap, setSelectedMap] = useState<Map<string, Product>>(new Map());

  // Add/Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modalTab, setModalTab] = useState<ProductModalTab>('info');
  const [form, setForm] = useState<ProductFormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [mediaStats, setMediaStats] = useState<MediaSaveResult | null>(null);
  const [barcodeSvg, setBarcodeSvg] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const keepOpenAfterSaveRef = useRef(false);
  const editReqIdRef = useRef(0);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Barcode labels modal
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [labelItems, setLabelItems] = useState<BarcodeLabelItem[]>([]);
  const [labelShowStore, setLabelShowStore] = useState(true);
  const [labelShowPrice, setLabelShowPrice] = useState(true);
  const [labelShowRack, setLabelShowRack] = useState(true);
  const [labelColumns, setLabelColumns] = useState(3);
  const [labelHtml, setLabelHtml] = useState('');
  const [labelLoading, setLabelLoading] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 200);
    return () => clearTimeout(t);
  }, [search]);

  const categoriesQuery = useQuery({
    queryKey: ['categories', false],
    queryFn: () => api.categories.list(false),
    staleTime: 60_000,
  });

  const productsQuery = useQuery({
    queryKey: [
      'products',
      debouncedSearch,
      categoryId,
      lowStockOnly,
      expiringOnly,
      includeInactive,
      sortBy,
      page,
    ],
    queryFn: () =>
      api.products.list({
        search: debouncedSearch || undefined,
        category_id: categoryId || undefined,
        low_stock_only: lowStockOnly || undefined,
        expiring_within_days: expiringOnly ? 30 : undefined,
        include_inactive: includeInactive || undefined,
        sort_by: sortBy,
        page,
        page_size: pageSize,
      }),
    placeholderData: keepPreviousData,
  });

  const products = productsQuery.data?.items ?? [];
  const total = productsQuery.data?.total ?? 0;
  const categories: Category[] = categoriesQuery.data ?? [];

  // Fetch non-bundle products for bundle BOM picker
  const bundleCandidatesQuery = useQuery({
    queryKey: ['bundle-candidates'],
    queryFn: () => api.products.list({ include_inactive: false, page: 1, page_size: 200 }),
    enabled: modalOpen && form.is_bundle,
    staleTime: 30_000,
  });

  const bundleCandidates = useMemo(
    () =>
      (bundleCandidatesQuery.data?.items ?? []).filter(
        (cand) => !cand.is_bundle && cand.id !== editingId,
      ),
    [bundleCandidatesQuery.data?.items, editingId],
  );

  const bundleHppTotal = useMemo(() => {
    const byId = new Map((bundleCandidatesQuery.data?.items ?? []).map((x) => [x.id, x]));
    return form.bundle_items.reduce((sum, item) => {
      const p = byId.get(item.component_product_id);
      return sum + (p ? p.buy_price_avg * item.qty : 0);
    }, 0);
  }, [form.bundle_items, bundleCandidatesQuery.data?.items]);

  // Preview barcode SVG inside modal
  useEffect(() => {
    if (!modalOpen || !form.barcode.trim()) {
      setBarcodeSvg('');
      return;
    }
    const code = form.barcode.trim();
    const timer = setTimeout(() => {
      api.products
        .barcodeSvg(code)
        .then((svg) => setBarcodeSvg(svg))
        .catch(() => setBarcodeSvg(''));
    }, 300);
    return () => clearTimeout(timer);
  }, [modalOpen, form.barcode]);

  // Margin preview calculation (uses component sum HPP for bundles)
  const marginInfo = useMemo(() => {
    const buy = form.is_bundle
      ? bundleHppTotal
      : parseFloat(form.buy_price_avg) || parseFloat(form.buy_price_last) || 0;
    const sell = parseFloat(form.sell_price) || 0;
    const profit = sell - buy;
    const pct = sell > 0 ? (profit / sell) * 100 : 0;
    return { buy, sell, profit, pct };
  }, [form.is_bundle, bundleHppTotal, form.buy_price_avg, form.buy_price_last, form.sell_price]);

  const openCreateModal = () => {
    setEditingId(null);
    setForm(emptyForm());
    setMediaStats(null);
    setModalTab('info');
    setModalOpen(true);
  };

  const openEditModal = async (p: Product) => {
    const reqId = ++editReqIdRef.current;
    setEditingId(p.id);
    setModalTab('info');
    setMediaStats(null);
    setModalOpen(true);
    setLoadingDetail(true);
    try {
      const detail = await api.products.get(p.id);
      if (editReqIdRef.current !== reqId) return;
      setForm({
        sku: detail.sku,
        barcode: detail.barcode ?? '',
        name: detail.name,
        category_id: detail.category_id ?? '',
        base_unit: detail.base_unit,
        buy_price_avg: String(detail.buy_price_avg),
        buy_price_last: String(detail.buy_price_last),
        sell_price: String(detail.sell_price),
        stock_qty: String(detail.stock_qty),
        min_stock: String(detail.min_stock),
        rack_location: detail.rack_location,
        description: detail.description,
        expired_date: detail.expired_date ?? '',
        image_path: detail.image_path,
        thumb_path: detail.thumb_path,
        is_active: detail.is_active,
        is_bundle: Boolean(detail.is_bundle),
        units: detail.units.map((u) => ({
          unit_name: u.unit_name,
          conversion_factor: u.conversion_factor,
          barcode: u.barcode,
          sell_price: u.sell_price,
          is_default: u.is_default,
        })),
        price_tiers: detail.price_tiers.map((t) => ({
          unit_name: t.unit_name,
          min_qty: t.min_qty,
          price: t.price,
          label: t.label,
        })),
        bundle_items: (detail.bundle_items ?? []).map((b) => ({
          component_product_id: b.component_product_id,
          qty: b.qty,
        })),
      });
    } catch (err) {
      if (editReqIdRef.current !== reqId) return;
      const msg = err instanceof ApiError ? err.message : 'Gagal memuat detail produk.';
      addToast({ title: 'Gagal membuka produk', description: msg, tone: 'error' });
      setModalOpen(false);
    } finally {
      if (editReqIdRef.current === reqId) setLoadingDetail(false);
    }
  };

  const handleAutoSku = async () => {
    try {
      const res = await api.products.generateSku('TL');
      setForm((f) => ({ ...f, sku: res.sku }));
    } catch {
      setForm((f) => ({ ...f, sku: generateSku('TL') }));
    }
  };

  const handleAutoBarcode = async () => {
    try {
      const res = await api.products.generateEan13();
      setForm((f) => ({ ...f, barcode: res.barcode }));
    } catch {
      setForm((f) => ({ ...f, barcode: generateEan13() }));
    }
  };

  const handleImageUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const res = await api.products.uploadImage(file);
      setMediaStats(res);
      setForm((f) => ({
        ...f,
        image_path: res.relative_path,
        thumb_path: res.thumb_path,
      }));
      addToast({
        title: 'Foto disimpan',
        description: `Hemat ${Math.round(res.saved_percent)}% (${formatBytes(res.original_bytes)} -> ${formatBytes(res.compressed_bytes)})`,
        tone: 'success',
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal mengunggah gambar.';
      addToast({ title: 'Unggah foto gagal', description: msg, tone: 'error' });
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setModalTab('info');
      addToast({ title: 'Nama produk wajib diisi', tone: 'warning' });
      return;
    }
    const validBundleItems = form.bundle_items
      .filter((b) => b.component_product_id && b.qty > 0)
      .map((b) => ({
        component_product_id: b.component_product_id,
        qty: Number(b.qty),
      }));
    if (form.is_bundle && validBundleItems.length === 0) {
      setModalTab('bundle');
      addToast({
        title: 'Pilih minimal 1 komponen paket',
        description: 'Produk paket membutuhkan daftar barang penyusunnya.',
        tone: 'warning',
      });
      return;
    }

    const payload: UpsertProductRequest = {
      sku: form.sku.trim() || undefined,
      barcode: form.barcode.trim() || null,
      name: form.name.trim(),
      category_id: form.category_id || null,
      base_unit: form.base_unit.trim() || 'Pcs',
      buy_price_avg: canSeeCost ? Math.max(0, Math.round(parseFloat(form.buy_price_avg) || 0)) : undefined,
      buy_price_last: canSeeCost ? Math.max(0, Math.round(parseFloat(form.buy_price_last) || 0)) : undefined,
      sell_price: Math.max(0, Math.round(parseFloat(form.sell_price) || 0)),
      stock_qty: editingId ? undefined : Math.max(0, parseFloat(form.stock_qty) || 0),
      min_stock: Math.max(0, parseFloat(form.min_stock) || 0),
      rack_location: form.rack_location.trim(),
      description: form.description.trim(),
      expired_date: form.expired_date || null,
      image_path: form.image_path,
      thumb_path: form.thumb_path,
      is_active: form.is_active,
      is_bundle: form.is_bundle,
      bundle_items: form.is_bundle ? validBundleItems : [],
      units: form.units
        .filter((u) => u.unit_name.trim() && u.conversion_factor > 0)
        .map((u) => ({
          unit_name: u.unit_name.trim(),
          conversion_factor: Number(u.conversion_factor),
          barcode: u.barcode?.trim() || null,
          sell_price: Math.max(0, Math.round(u.sell_price || 0)),
          is_default: Boolean(u.is_default),
        })),
      price_tiers: form.price_tiers
        .filter((t) => t.min_qty > 0 && t.price >= 0)
        .map((t) => ({
          unit_name: t.unit_name?.trim() || null,
          min_qty: Number(t.min_qty),
          price: Math.max(0, Math.round(t.price || 0)),
          label: t.label?.trim() || '',
        })),
    };

    setSaving(true);
    const keepOpen = keepOpenAfterSaveRef.current && !editingId;
    keepOpenAfterSaveRef.current = false;
    try {
      if (editingId) {
        await api.products.update(editingId, payload);
        addToast({ title: 'Barang berhasil diperbarui', description: payload.name, tone: 'success' });
        setModalOpen(false);
      } else {
        await api.products.create(payload);
        addToast({ title: 'Barang baru ditambahkan', description: payload.name, tone: 'success' });
        if (keepOpen) {
          setForm(emptyForm());
          setMediaStats(null);
          setBarcodeSvg('');
          setModalTab('info');
          setTimeout(() => nameInputRef.current?.focus(), 60);
        } else {
          setModalOpen(false);
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['bundle-candidates'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
      void queryClient.invalidateQueries({ queryKey: ['reorder-suggestions'] });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menyimpan barang.';
      addToast({ title: 'Gagal menyimpan barang', description: msg, tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.products.remove(deleteTarget.id);
      addToast({
        title: 'Produk dinonaktifkan',
        description: `"${deleteTarget.name}" disembunyikan dari kasir (riwayat tetap aman).`,
        tone: 'info',
      });
      setSelectedMap((prev) => {
        const next = new Map(prev);
        next.delete(deleteTarget.id);
        return next;
      });
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['pos-products'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['bundle-candidates'] });
      void queryClient.invalidateQueries({ queryKey: ['inventory-products-lookup'] });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Gagal menonaktifkan produk.';
      addToast({ title: 'Gagal menghapus produk', description: msg, tone: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  // Bulk selection helpers
  const allOnPageSelected = products.length > 0 && products.every((p) => selectedMap.has(p.id));
  const toggleSelectAllPage = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (allOnPageSelected) {
        for (const p of products) next.delete(p.id);
      } else {
        for (const p of products) next.set(p.id, p);
      }
      return next;
    });
  };
  const toggleSelectOne = (p: Product) => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(p.id)) next.delete(p.id);
      else next.set(p.id, p);
      return next;
    });
  };

  // Open Barcode Label Designer
  const openLabelsModal = (targets: Product[]) => {
    const items: BarcodeLabelItem[] = targets.map((p) => ({
      product_id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode || p.sku,
      sell_price: p.sell_price,
      base_unit: p.base_unit,
      rack_location: p.rack_location,
      quantity: 1,
    }));
    setLabelItems(items);
    setLabelsOpen(true);
  };

  useEffect(() => {
    if (!labelsOpen || labelItems.length === 0) {
      setLabelHtml('');
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setLabelLoading(true);
      api.printer
        .labelsHtml(labelItems, {
          store_name: store?.name || 'SakuToko',
          show_store_name: labelShowStore,
          show_price: labelShowPrice,
          show_rack: labelShowRack,
          columns: labelColumns,
        })
        .then((html) => {
          if (!cancelled) setLabelHtml(html);
        })
        .catch(() => {
          if (!cancelled) setLabelHtml('');
        })
        .finally(() => {
          if (!cancelled) setLabelLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [labelsOpen, labelItems, labelShowStore, labelShowPrice, labelShowRack, labelColumns, store?.name]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-[var(--ink)] tracking-tight">Daftar Barang</h1>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Kelola barang, stok, harga grosir, dan label barcode.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedMap.size > 0 && (
            <Button
              variant="outline"
              leftIcon={<Barcode className="h-4 w-4" />}
              onClick={() => openLabelsModal(Array.from(selectedMap.values()))}
            >
              Cetak Label ({selectedMap.size})
            </Button>
          )}
          {onNavigate && canManage && (
            <Button
              variant="secondary"
              leftIcon={<Upload className="h-4 w-4" />}
              onClick={() => onNavigate('excel')}
            >
              Import Excel
            </Button>
          )}
          {canManage && (
            <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCreateModal}>
              Tambah Barang
            </Button>
          )}
        </div>
      </div>

      {/* Filter Bar */}
      <Card padding="sm" className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <search className="md:col-span-5">
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama, SKU, atau barcode..."
              leftAddon={<Search className="h-4 w-4" aria-hidden="true" />}
              aria-label="Cari produk"
            />
          </search>
          <div className="md:col-span-3">
            <Select
              aria-label="Filter kategori"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Semua Kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.product_count})
                </option>
              ))}
            </Select>
          </div>
          <div className="md:col-span-4">
            <Select
              aria-label="Urutkan produk"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value);
                setPage(1);
              }}
            >
              <option value="newest">Urutkan: Terbaru Ditambahkan</option>
              <option value="updated_desc">Urutkan: Terbaru Diubah</option>
              <option value="name">Urutkan: Nama A-Z</option>
              <option value="stock_asc">Urutkan: Stok Terendah</option>
              <option value="price_desc">Urutkan: Harga Tertinggi</option>
              <option value="price_asc">Urutkan: Harga Terendah</option>
              <option value="oldest">Urutkan: Terlama</option>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setLowStockOnly((v) => !v);
              setPage(1);
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors',
              lowStockOnly
                ? 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:text-[var(--ink)]',
            )}
          >
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            Stok Menipis
          </button>
          <button
            type="button"
            onClick={() => {
              setExpiringOnly((v) => !v);
              setPage(1);
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors',
              expiringOnly
                ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'
                : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:text-[var(--ink)]',
            )}
          >
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            Segera Kedaluwarsa (30 hari)
          </button>
          <label className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => {
                setIncludeInactive(e.target.checked);
                setPage(1);
              }}
            />
            Tampilkan Nonaktif
          </label>
          {selectedMap.size > 0 && (
            <button
              type="button"
              onClick={() => setSelectedMap(new Map())}
              className="ml-auto text-xs font-semibold text-[var(--brand)] hover:underline cursor-pointer"
            >
              Batal pilih ({selectedMap.size})
            </button>
          )}
        </div>
      </Card>

      {/* Product Table */}
      <Card padding="none" className="overflow-hidden">
        {productsQuery.data?.fuzzy_matched && debouncedSearch && (
          <div className="flex items-center gap-2 border-b border-[var(--info)]/30 bg-[var(--info-soft)] px-4 py-2 text-xs text-[var(--info)]">
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Menampilkan hasil mirip untuk{' '}
              <strong>&ldquo;{debouncedSearch}&rdquo;</strong>.
            </span>
          </div>
        )}
        {productsQuery.isError ? (
          <div className="p-6">
            <EmptyState
              icon={<AlertTriangle className="h-6 w-6" />}
              title="Gagal memuat katalog produk"
              description={
                productsQuery.error instanceof Error
                  ? productsQuery.error.message
                  : 'Periksa koneksi ke server lokal.'
              }
              action={
                <Button variant="secondary" onClick={() => void productsQuery.refetch()}>
                  Coba Lagi
                </Button>
              }
            />
          </div>
        ) : productsQuery.isLoading ? (
          <div className="p-4 space-y-2.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : products.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Package className="h-6 w-6" />}
              title="Belum ada produk yang cocok"
              description="Ubah filter pencarian atau tambahkan produk baru ke toko Anda."
              action={
                canManage ? (
                  <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCreateModal}>
                    Tambah Barang Pertama
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            <TableContainer ariaLabel="Tabel daftar barang" className="border-0 rounded-none">
              <thead>
                <tr>
                  <th className="w-9">
                    <input
                      type="checkbox"
                      aria-label="Pilih semua di halaman ini"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllPage}
                    />
                  </th>
                  <th>Barang</th>
                  <th className="hidden 2xl:table-cell">Kategori</th>
                  {canSeeCost && <th className="text-right">Modal</th>}
                  <th className="text-right">Harga Jual</th>
                  {canSeeCost && <th className="text-right">Untung</th>}
                  <th className="text-right">Stok</th>
                  <th className="hidden xl:table-cell">Kedaluwarsa</th>
                  <th className="hidden 2xl:table-cell">Status</th>
                  <th className="text-right sticky right-0 z-10 bg-[var(--surface-muted)] shadow-[-6px_0_10px_-6px_rgba(0,0,0,0.08)]">
                    Aksi
                  </th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => {
                  const thumb = resolveMediaUrl(p.thumb_path || p.image_path);
                  const isBundle = Boolean(p.is_bundle);
                  const isLow = !isBundle && p.stock_qty <= p.min_stock;
                  const expDays = daysUntil(p.expired_date);
                  const marginRp = p.sell_price - p.buy_price_avg;
                  const marginPct = p.sell_price > 0 ? (marginRp / p.sell_price) * 100 : 0;
                  return (
                    <tr key={p.id} className={!p.is_active ? 'opacity-65' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Pilih ${p.name}`}
                          checked={selectedMap.has(p.id)}
                          onChange={() => toggleSelectOne(p)}
                        />
                      </td>
                      <td>
                        <div className="flex items-center gap-2.5 min-w-[170px] max-w-[260px]">
                          {thumb && (
                            <div className="h-9 w-9 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] flex items-center justify-center overflow-hidden shrink-0">
                              <img src={thumb} alt={p.name} loading="lazy" className="h-full w-full object-cover" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1">
                              <p className="font-bold text-xs text-[var(--ink)] truncate">{p.name}</p>
                              {isBundle && (
                                <Badge tone="brand" className="px-1.5 py-0 text-[10px]">
                                  Paket
                                </Badge>
                              )}
                              {!p.is_active && (
                                <Badge tone="neutral" className="px-1.5 py-0 text-[10px] 2xl:hidden">
                                  Nonaktif
                                </Badge>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--ink-subtle)] font-mono">
                              <span>{p.sku}</span>
                              {p.category_name && (
                                <span className="font-sans text-[10px] text-[var(--ink-muted)] 2xl:hidden">
                                  · {p.category_name}
                                </span>
                              )}
                              {p.rack_location && (
                                <span className="font-sans rounded bg-[var(--surface-muted)] px-1 py-0 text-[10px]">
                                  Rak {p.rack_location}
                                </span>
                              )}
                              {p.expired_date && expDays !== null && expDays <= 30 && (
                                <span
                                  className={cn(
                                    'font-sans font-semibold text-[10px] xl:hidden',
                                    expDays <= 0 ? 'text-[var(--danger)]' : 'text-[var(--warning)]',
                                  )}
                                >
                                  · Exp {expDays < 0 ? 'Lewat!' : `${expDays}h`}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="hidden 2xl:table-cell text-xs text-[var(--ink-muted)] whitespace-nowrap">
                        {p.category_name || '-'}
                      </td>
                      {canSeeCost && (
                        <td className="text-right text-xs tabular-nums text-[var(--ink-muted)] whitespace-nowrap">
                          {isBundle ? 'Otomatis' : formatRupiah(p.buy_price_avg)}
                        </td>
                      )}
                      <td className="text-right text-xs font-extrabold tabular-nums text-[var(--ink)] whitespace-nowrap">
                        {formatRupiah(p.sell_price)}
                        <span className="ml-0.5 font-normal text-[var(--ink-subtle)]">/{p.base_unit}</span>
                      </td>
                      {canSeeCost && (
                        <td className="text-right text-xs tabular-nums whitespace-nowrap">
                          {isBundle ? (
                            <span className="text-[var(--ink-subtle)]">Paket</span>
                          ) : (
                            <span
                              className={cn(
                                'font-bold',
                                marginRp < 0
                                  ? 'text-[var(--danger)]'
                                  : marginPct >= 15
                                    ? 'text-[var(--success)]'
                                    : 'text-[var(--warning)]',
                              )}
                            >
                              {marginPct.toFixed(1)}%
                            </span>
                          )}
                        </td>
                      )}
                      <td className="text-right whitespace-nowrap">
                        {isBundle ? (
                          <Badge tone="info">Paket</Badge>
                        ) : (
                          <Badge tone={p.stock_qty <= 0 ? 'danger' : isLow ? 'warning' : 'success'} className="tabular-nums">
                            {formatNumber(p.stock_qty)} {p.base_unit}
                          </Badge>
                        )}
                      </td>
                      <td className="hidden xl:table-cell text-xs whitespace-nowrap">
                        {p.expired_date ? (
                          <span
                            className={cn(
                              'font-semibold',
                              expDays !== null && expDays <= 0
                                ? 'text-[var(--danger)]'
                                : expDays !== null && expDays <= 30
                                  ? 'text-[var(--warning)]'
                                  : 'text-[var(--ink-muted)]',
                            )}
                          >
                            {formatDateIndo(p.expired_date)}
                            {expDays !== null && expDays <= 30 && (
                              <span className="ml-1 text-[10px]">
                                ({expDays < 0 ? 'Lewat!' : `${expDays}h`})
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-[var(--ink-subtle)]">-</span>
                        )}
                      </td>
                      <td className="hidden 2xl:table-cell">
                        <Badge tone={p.is_active ? 'brand' : 'neutral'}>
                          {p.is_active ? 'Aktif' : 'Nonaktif'}
                        </Badge>
                      </td>
                      <td className="text-right whitespace-nowrap sticky right-0 bg-[var(--surface)] shadow-[-6px_0_10px_-6px_rgba(0,0,0,0.08)]">
                        <div className="inline-flex items-center gap-0.5">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="min-h-8 min-w-8"
                            title="Cetak label barcode"
                            aria-label={`Cetak label ${p.name}`}
                            onClick={() => openLabelsModal([p])}
                          >
                            <Barcode className="h-4 w-4" />
                          </Button>
                          {canManage && (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="min-h-8 min-w-8"
                                title="Edit barang"
                                aria-label={`Edit ${p.name}`}
                                onClick={() => void openEditModal(p)}
                              >
                                <Edit3 className="h-4 w-4" />
                              </Button>
                              {p.is_active && (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="min-h-8 min-w-8 text-[var(--danger)]"
                                  title="Nonaktifkan barang"
                                  aria-label={`Nonaktifkan ${p.name}`}
                                  onClick={() => setDeleteTarget(p)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </TableContainer>
            <div className="px-4 pb-3 border-t border-[var(--border)]">
              <Pagination
                page={page}
                pageSize={pageSize}
                total={total}
                onPageChange={setPage}
              />
            </div>
          </>
        )}
      </Card>

      {/* ===== DIALOG: ADD / EDIT PRODUCT ===== */}
      <Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? 'Edit Barang' : 'Tambah Barang'}
        description="Atur nama, harga, stok, foto, dan satuan."
        size="xl"
        closedBy={saving ? 'none' : 'closerequest'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)} disabled={saving}>
              Batal
            </Button>
            {!editingId && (
              <Button
                type="submit"
                form="product-form"
                variant="outline"
                loading={saving}
                disabled={loadingDetail}
                onClick={() => {
                  keepOpenAfterSaveRef.current = true;
                }}
              >
                Simpan &amp; Tambah Lagi
              </Button>
            )}
            <Button
              type="submit"
              form="product-form"
              loading={saving}
              disabled={loadingDetail}
              onClick={() => {
                keepOpenAfterSaveRef.current = false;
              }}
            >
              {editingId ? 'Simpan Perubahan' : 'Simpan Barang'}
            </Button>
          </>
        }
      >
        {loadingDetail ? (
          <div className="py-16 flex justify-center">
            <Spinner label="Memuat detail produk..." />
          </div>
        ) : (
          <form id="product-form" onSubmit={handleSaveProduct} className="space-y-4">
            <Tabs<ProductModalTab>
              ariaLabel="Bagian formulir produk"
              variant="pill"
              value={modalTab}
              onChange={setModalTab}
              tabs={[
                { id: 'info', label: 'Info Utama', icon: <Tag className="h-4 w-4" /> },
                { id: 'media', label: 'Foto', icon: <ImagePlus className="h-4 w-4" /> },
                {
                  id: 'units',
                  label: 'Multi-Satuan',
                  icon: <Layers className="h-4 w-4" />,
                  badge: form.units.length || undefined,
                },
                {
                  id: 'tiers',
                  label: 'Harga Grosir',
                  icon: <Sparkles className="h-4 w-4" />,
                  badge: form.price_tiers.length || undefined,
                },
                ...(form.is_bundle
                  ? [
                      {
                        id: 'bundle' as const,
                        label: 'Komponen Paket',
                        icon: <Boxes className="h-4 w-4" />,
                        badge: form.bundle_items.length || undefined,
                      },
                    ]
                  : []),
              ]}
            />

            {/* TAB 1: INFO UTAMA */}
            {modalTab === 'info' && (
              <div className="grid grid-cols-1 md:grid-cols-12 items-start gap-x-3.5 gap-y-4 pt-1">
                <div className="md:col-span-5">
                  <Input
                    ref={nameInputRef}
                    label="Nama Barang"
                    required
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Contoh: Beras Pandan Wangi 5 Kg"
                    autoFocus
                  />
                </div>
                <div className="md:col-span-4">
                  <Select
                    label="Kategori"
                    value={form.category_id}
                    onChange={(e) => setForm((f) => ({ ...f, category_id: e.target.value }))}
                    className="pr-8"
                  >
                    <option value="">Tidak ada</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="md:col-span-3">
                  <Input
                    label="Satuan Dasar"
                    required
                    list="sakutoko-common-units"
                    value={form.base_unit}
                    onChange={(e) => setForm((f) => ({ ...f, base_unit: e.target.value }))}
                    placeholder="Pcs, Kg, Liter..."
                  />
                  <datalist id="sakutoko-common-units">
                    {COMMON_UNITS.map((u) => (
                      <option key={u} value={u} />
                    ))}
                  </datalist>
                </div>

                {/* SKU + Barcode */}
                <div className="md:col-span-4">
                  <div className="flex items-end gap-1.5">
                    <Input
                      label="SKU"
                      value={form.sku}
                      onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
                      placeholder="TL-10293"
                      wrapperClassName="flex-1"
                      className="font-mono"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => void handleAutoSku()}
                      title="Buat SKU otomatis"
                      aria-label="Buat SKU otomatis"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ink-subtle)]">
                    Kosongkan agar dibuat otomatis.
                  </p>
                </div>

                <div className="md:col-span-5">
                  <div className="flex items-end gap-1.5">
                    <Input
                      label="Barcode"
                      value={form.barcode}
                      onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value }))}
                      placeholder="8991234567890"
                      wrapperClassName="flex-1"
                      className="font-mono"
                    />
                    <Button variant="outline" onClick={() => void handleAutoBarcode()}>
                      Buat Otomatis
                    </Button>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ink-subtle)]">
                    Dukungan EAN-13 &amp; Code128.
                  </p>
                </div>

                <div className="md:col-span-3 flex flex-col gap-1">
                  <span className="text-sm font-medium text-[var(--ink)]">Pratinjau Barcode</span>
                  <div className="h-10 w-full rounded-[10px] border border-[var(--border)] bg-white flex items-center justify-center px-2 overflow-hidden">
                    {barcodeSvg ? (
                      <div
                        className="h-full flex items-center justify-center [&>svg]:max-h-8 [&>svg]:w-auto"
                        dangerouslySetInnerHTML={{ __html: barcodeSvg }}
                      />
                    ) : (
                      <span className="text-[11px] text-slate-600">Belum ada barcode</span>
                    )}
                  </div>
                </div>

                {/* Pricing (aligned single-line row) */}
                <div
                  className={cn(
                    'md:col-span-12 grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end',
                    canSeeCost ? 'lg:grid-cols-4' : 'lg:grid-cols-2',
                  )}
                >
                  {canSeeCost && (
                    <>
                      <RupiahInput
                        label="Harga Modal"
                        leftAddon="Rp"
                        value={form.buy_price_avg}
                        onValueChange={(_, digits) =>
                          setForm((f) => ({
                            ...f,
                            buy_price_avg: digits,
                            buy_price_last: editingId ? f.buy_price_last : digits,
                          }))
                        }
                      />
                      <RupiahInput
                        label="Beli Terakhir"
                        leftAddon="Rp"
                        value={form.buy_price_last}
                        onValueChange={(_, digits) => setForm((f) => ({ ...f, buy_price_last: digits }))}
                      />
                    </>
                  )}

                  <RupiahInput
                    label="Harga Jual"
                    leftAddon="Rp"
                    required
                    value={form.sell_price}
                    onValueChange={(_, digits) => setForm((f) => ({ ...f, sell_price: digits }))}
                    className="font-bold"
                  />

                  {canSeeCost && (
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-[var(--ink)]">Untung</span>
                      <div
                        className={cn(
                          'rounded-[10px] border px-3 text-xs min-h-10 flex items-center justify-between gap-2',
                          marginInfo.profit < 0
                            ? 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)]'
                            : 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success)]',
                        )}
                      >
                        <span className="font-extrabold tabular-nums">{marginInfo.pct.toFixed(1)}%</span>
                        <span className="font-semibold tabular-nums truncate">
                          {formatRupiah(marginInfo.profit)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Stock, Min, Rack, Expired */}
                <div className="md:col-span-3">
                  <Input
                    label={editingId ? 'Stok Saat Ini' : 'Stok Awal'}
                    type="number"
                    step="any"
                    min="0"
                    disabled={Boolean(editingId)}
                    value={form.stock_qty}
                    onChange={(e) => setForm((f) => ({ ...f, stock_qty: e.target.value }))}
                    className="tabular-nums"
                  />
                  <p className="mt-1 text-[11px] text-[var(--ink-subtle)]">
                    {editingId ? 'Ubah via Pembelian / Opname.' : 'Boleh desimal (mis: 2.5 Kg).'}
                  </p>
                </div>
                <div className="md:col-span-3">
                  <Input
                    label="Stok Minimum"
                    type="number"
                    step="any"
                    min="0"
                    value={form.min_stock}
                    onChange={(e) => setForm((f) => ({ ...f, min_stock: e.target.value }))}
                    className="tabular-nums"
                  />
                  <p className="mt-1 text-[11px] text-[var(--ink-subtle)]">
                    Batas peringatan stok menipis.
                  </p>
                </div>
                <div className="md:col-span-3">
                  <Input
                    label="Lokasi Rak"
                    value={form.rack_location}
                    onChange={(e) => setForm((f) => ({ ...f, rack_location: e.target.value }))}
                    placeholder="Contoh: A-02"
                  />
                </div>
                <div className="md:col-span-3">
                  <Input
                    label="Kedaluwarsa"
                    type="date"
                    value={form.expired_date}
                    onChange={(e) => setForm((f) => ({ ...f, expired_date: e.target.value }))}
                  />
                </div>

                <div className="md:col-span-9">
                  <Textarea
                    label="Deskripsi / Catatan Produk"
                    rows={2}
                    value={form.description}
                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                    placeholder="Informasi tambahan, merek, varian, dll."
                  />
                </div>
                <div className="md:col-span-3 flex flex-col gap-2 pt-5">
                  <label className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-2 text-xs font-semibold text-[var(--ink)] cursor-pointer w-full">
                    <input
                      type="checkbox"
                      checked={form.is_active}
                      onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
                    />
                    Produk Aktif
                  </label>
                  <label className="inline-flex items-center gap-2 rounded-xl border border-[var(--brand)]/35 bg-[var(--brand-soft)]/50 px-3 py-2 text-xs font-bold text-[var(--brand)] cursor-pointer w-full">
                    <input
                      type="checkbox"
                      checked={form.is_bundle}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setForm((f) => ({ ...f, is_bundle: next }));
                      }}
                    />
                    Produk Paket
                  </label>
                </div>
              </div>
            )}

            {/* TAB 2: FOTO WEBP */}
            {modalTab === 'media' && (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 pt-1">
                <div className="md:col-span-5 flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-muted)]/40 p-4 min-h-[240px]">
                  {form.image_path ? (
                    <div className="space-y-2.5 text-center w-full">
                      <img
                        src={resolveMediaUrl(form.image_path) ?? undefined}
                        alt={form.name || 'Foto produk'}
                        className="mx-auto h-48 w-48 rounded-xl object-cover border border-[var(--border)] bg-white"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setForm((f) => ({ ...f, image_path: null, thumb_path: null }));
                          setMediaStats(null);
                        }}
                      >
                        Hapus Foto
                      </Button>
                    </div>
                  ) : (
                    <div className="text-center space-y-2">
                      <ImagePlus className="h-10 w-10 mx-auto text-[var(--ink-subtle)]" aria-hidden="true" />
                      <p className="text-sm font-semibold text-[var(--ink)]">Belum ada foto</p>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Ukuran foto otomatis diperkecil.
                      </p>
                    </div>
                  )}
                </div>

                <div className="md:col-span-7 flex flex-col justify-center gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
                    className="hidden"
                    onChange={(e) => void handleImageUpload(e.target.files?.[0])}
                  />
                  <Button
                    size="lg"
                    variant="primary"
                    loading={uploadingImage}
                    leftIcon={<Upload className="h-5 w-5" />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Unggah Foto
                  </Button>
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                    Format JPG/PNG (maks. 10 MB). Foto otomatis dikompresi agar hemat penyimpanan.
                  </p>

                  {mediaStats && (
                    <div className="rounded-xl border border-[var(--success)]/40 bg-[var(--success-soft)] p-3.5 space-y-1">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--success)]">
                        <CheckCircle2 className="h-4.5 w-4.5 shrink-0" />
                        <span>
                          Hemat {Math.round(mediaStats.saved_percent)}%: {formatBytes(mediaStats.original_bytes)} →{' '}
                          {formatBytes(mediaStats.compressed_bytes)}!
                        </span>
                      </div>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Resolusi akhir: {mediaStats.width}×{mediaStats.height} px · Thumb:{' '}
                        {formatBytes(mediaStats.thumb_bytes)}
                        {mediaStats.deduplicated ? ' · Foto sudah tersimpan sebelumnya.' : ''}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 3: MULTI-SATUAN */}
            {modalTab === 'units' && (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-muted)]">
                    Tambahkan satuan kemasan lebih besar (contoh: <strong>Lusin = 12 {form.base_unit}</strong>,{' '}
                    <strong>Dus = 24 {form.base_unit}</strong>) lengkap dengan barcode & harga jual sendiri.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        units: [
                          ...f.units,
                          {
                            unit_name: '',
                            conversion_factor: 12,
                            barcode: '',
                            sell_price: Math.round((parseFloat(f.sell_price) || 0) * 12),
                            is_default: false,
                          },
                        ],
                      }))
                    }
                  >
                    Tambah Satuan
                  </Button>
                </div>

                {form.units.length === 0 ? (
                  <EmptyState
                    icon={<Layers className="h-6 w-6" />}
                    title="Hanya memakai satuan dasar"
                    description={`Saat ini produk hanya dijual per ${form.base_unit}. Klik "Tambah Satuan" jika ada harga per Lusin/Pack/Dus.`}
                  />
                ) : (
                  <div className="space-y-2.5">
                    {form.units.map((u, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-12 gap-2 items-end rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3"
                      >
                        <div className="col-span-6 sm:col-span-3">
                          <Input
                            label="Nama Satuan"
                            value={u.unit_name}
                            placeholder="Dus / Lusin"
                            onChange={(e) => {
                              const val = e.target.value;
                              setForm((f) => ({
                                ...f,
                                units: f.units.map((x, i) => (i === idx ? { ...x, unit_name: val } : x)),
                              }));
                            }}
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-2">
                          <Input
                            label={`Isi (${form.base_unit})`}
                            type="number"
                            min="0.001"
                            step="any"
                            value={u.conversion_factor}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value) || 0;
                              setForm((f) => ({
                                ...f,
                                units: f.units.map((x, i) => (i === idx ? { ...x, conversion_factor: val } : x)),
                              }));
                            }}
                            className="tabular-nums"
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-3">
                          <Input
                            label="Barcode Satuan"
                            value={u.barcode ?? ''}
                            placeholder="Opsional"
                            onChange={(e) => {
                              const val = e.target.value;
                              setForm((f) => ({
                                ...f,
                                units: f.units.map((x, i) => (i === idx ? { ...x, barcode: val } : x)),
                              }));
                            }}
                            className="font-mono"
                          />
                        </div>
                        <div className="col-span-5 sm:col-span-3">
                          <RupiahInput
                            label="Harga Jual"
                            leftAddon="Rp"
                            value={u.sell_price}
                            onValueChange={(val) => {
                              setForm((f) => ({
                                ...f,
                                units: f.units.map((x, i) => (i === idx ? { ...x, sell_price: val } : x)),
                              }));
                            }}
                            className="font-bold"
                          />
                        </div>
                        <div className="col-span-1 flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Hapus satuan"
                            onClick={() =>
                              setForm((f) => ({ ...f, units: f.units.filter((_, i) => i !== idx) }))
                            }
                          >
                            <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: HARGA GROSIR */}
            {modalTab === 'tiers' && (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-muted)]">
                    Kasir otomatis menerapkan harga grosir lebih murah ketika jumlah beli mencapai batas minimum.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        price_tiers: [
                          ...f.price_tiers,
                          {
                            unit_name: f.base_unit,
                            min_qty: 10,
                            price: Math.max(0, Math.round((parseFloat(f.sell_price) || 0) * 0.92)),
                            label: 'Grosir',
                          },
                        ],
                      }))
                    }
                  >
                    Tambah Tingkat Harga
                  </Button>
                </div>

                {form.price_tiers.length === 0 ? (
                  <EmptyState
                    icon={<Sparkles className="h-6 w-6" />}
                    title="Belum ada harga grosir"
                    description="Contoh: beli ≥ 6 Pcs jadi Rp 14.500, beli ≥ 24 Pcs jadi Rp 13.800."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {form.price_tiers.map((t, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-12 gap-2 items-end rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3"
                      >
                        <div className="col-span-6 sm:col-span-3">
                          <Select
                            label="Berlaku Satuan"
                            value={t.unit_name ?? form.base_unit}
                            onChange={(e) => {
                              const val = e.target.value;
                              setForm((f) => ({
                                ...f,
                                price_tiers: f.price_tiers.map((x, i) => (i === idx ? { ...x, unit_name: val } : x)),
                              }));
                            }}
                          >
                            <option value={form.base_unit}>{form.base_unit} (Dasar)</option>
                            {form.units
                              .filter((u) => u.unit_name.trim())
                              .map((u) => (
                                <option key={u.unit_name} value={u.unit_name}>
                                  {u.unit_name}
                                </option>
                              ))}
                          </Select>
                        </div>
                        <div className="col-span-6 sm:col-span-2">
                          <Input
                            label="Min. Qty"
                            type="number"
                            min="1"
                            step="any"
                            value={t.min_qty}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value) || 0;
                              setForm((f) => ({
                                ...f,
                                price_tiers: f.price_tiers.map((x, i) => (i === idx ? { ...x, min_qty: val } : x)),
                              }));
                            }}
                            className="tabular-nums"
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-3">
                          <RupiahInput
                            label="Harga Grosir"
                            leftAddon="Rp"
                            value={t.price}
                            onValueChange={(val) => {
                              setForm((f) => ({
                                ...f,
                                price_tiers: f.price_tiers.map((x, i) => (i === idx ? { ...x, price: val } : x)),
                              }));
                            }}
                            className="font-bold"
                          />
                        </div>
                        <div className="col-span-5 sm:col-span-3">
                          <Input
                            label="Label Grosir"
                            value={t.label ?? ''}
                            placeholder="Grosir / Partai"
                            onChange={(e) => {
                              const val = e.target.value;
                              setForm((f) => ({
                                ...f,
                                price_tiers: f.price_tiers.map((x, i) => (i === idx ? { ...x, label: val } : x)),
                              }));
                            }}
                          />
                        </div>
                        <div className="col-span-1 flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Hapus tingkat harga"
                            onClick={() =>
                              setForm((f) => ({ ...f, price_tiers: f.price_tiers.filter((_, i) => i !== idx) }))
                            }
                          >
                            <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 5: KOMPONEN PAKET / BUNDLE (BOM) */}
            {modalTab === 'bundle' && form.is_bundle && (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[var(--ink-muted)]">
                    Saat paket terjual di kasir, stok setiap komponen di bawah akan otomatis dikurangi.
                    Produk paket tidak boleh berisi paket lain.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        bundle_items: [
                          ...f.bundle_items,
                          {
                            component_product_id: bundleCandidates[0]?.id ?? '',
                            qty: 1,
                          },
                        ],
                      }))
                    }
                    disabled={bundleCandidates.length === 0}
                  >
                    Tambah Komponen
                  </Button>
                </div>

                {bundleCandidatesQuery.isLoading ? (
                  <div className="py-6 flex justify-center">
                    <Spinner label="Memuat daftar produk..." />
                  </div>
                ) : form.bundle_items.length === 0 ? (
                  <EmptyState
                    icon={<Boxes className="h-6 w-6" />}
                    title="Belum ada komponen paket"
                    description="Contoh: Paket Sembako Hemat = 1x Beras 5Kg + 1x Minyak 2L + 1x Gula 1Kg."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {form.bundle_items.map((item, idx) => {
                      const prod = bundleCandidates.find((c) => c.id === item.component_product_id);
                      return (
                        <div
                          key={idx}
                          className="grid grid-cols-12 gap-2 items-end rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-3"
                        >
                          <div className="col-span-7 sm:col-span-6">
                            <Select
                              label="Produk Komponen"
                              value={item.component_product_id}
                              onChange={(e) => {
                                const val = e.target.value;
                                setForm((f) => ({
                                  ...f,
                                  bundle_items: f.bundle_items.map((x, i) =>
                                    i === idx ? { ...x, component_product_id: val } : x,
                                  ),
                                }));
                              }}
                            >
                              <option value="">Pilih produk...</option>
                              {bundleCandidates.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} ({formatNumber(c.stock_qty)} {c.base_unit})
                                </option>
                              ))}
                            </Select>
                          </div>
                          <div className="col-span-4 sm:col-span-2">
                            <Input
                              label={`Qty${prod ? ` (${prod.base_unit})` : ''}`}
                              type="number"
                              min="0.001"
                              step="any"
                              value={item.qty}
                              onChange={(e) => {
                                const val = Math.max(0, parseFloat(e.target.value) || 0);
                                setForm((f) => ({
                                  ...f,
                                  bundle_items: f.bundle_items.map((x, i) =>
                                    i === idx ? { ...x, qty: val } : x,
                                  ),
                                }));
                              }}
                              className="tabular-nums font-bold"
                            />
                          </div>
                          {canSeeCost && (
                            <div className="col-span-10 sm:col-span-3 flex flex-col justify-end pb-1.5 text-xs">
                              <span className="text-[10px] uppercase text-[var(--ink-subtle)]">
                                Subtotal HPP
                              </span>
                              <span className="font-bold tabular-nums text-[var(--ink)]">
                                {formatRupiah(prod ? prod.buy_price_avg * item.qty : 0)}
                              </span>
                            </div>
                          )}
                          <div className={canSeeCost ? 'col-span-2 sm:col-span-1 flex justify-end' : 'col-span-1 flex justify-end'}>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label="Hapus komponen paket"
                              onClick={() =>
                                setForm((f) => ({
                                  ...f,
                                  bundle_items: f.bundle_items.filter((_, i) => i !== idx),
                                }))
                              }
                            >
                              <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}

                    {canSeeCost && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-4 py-3 text-xs">
                        <div>
                          <span className="font-semibold text-[var(--brand)]">
                            Total HPP Komponen Otomatis
                          </span>
                          <p className="text-base font-black text-[var(--brand)] tabular-nums">
                            {formatRupiah(bundleHppTotal)}
                          </p>
                        </div>
                        <div className="text-right">
                          <span className="text-[var(--ink-muted)]">Harga Jual Paket:</span>{' '}
                          <strong className="tabular-nums">{formatRupiah(marginInfo.sell)}</strong>
                          <p
                            className={cn(
                              'font-bold tabular-nums',
                              marginInfo.profit < 0 ? 'text-[var(--danger)]' : 'text-[var(--success)]',
                            )}
                          >
                            Margin: {marginInfo.pct.toFixed(1)}% ({formatRupiah(marginInfo.profit)})
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </form>
        )}
      </Dialog>

      {/* ===== DIALOG: CETAK LABEL BARCODE ===== */}
      <Dialog
        open={labelsOpen}
        onClose={() => setLabelsOpen(false)}
        title="Cetak Label Barcode"
        description="Atur jumlah stiker per produk lalu cetak langsung ke kertas label atau A4."
        size="xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setLabelsOpen(false)}>
              Tutup
            </Button>
            <Button
              variant="primary"
              disabled={!labelHtml}
              leftIcon={<Printer className="h-4 w-4" />}
              onClick={() => printHtmlDocument(labelHtml, 'labels')}
            >
              Cetak Stiker Barcode
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={labelShowStore}
                  onChange={(e) => setLabelShowStore(e.target.checked)}
                />
                Nama Toko
              </label>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={labelShowPrice}
                  onChange={(e) => setLabelShowPrice(e.target.checked)}
                />
                Harga Jual
              </label>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={labelShowRack}
                  onChange={(e) => setLabelShowRack(e.target.checked)}
                />
                Lokasi Rak
              </label>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <Select
                label="Kolom Stiker"
                value={String(labelColumns)}
                onChange={(e) => setLabelColumns(Number(e.target.value))}
                wrapperClassName="w-32 shrink-0"
              >
                <option value="2">2 kolom</option>
                <option value="3">3 kolom</option>
                <option value="4">4 kolom</option>
                <option value="5">5 kolom</option>
              </Select>
              <div className="flex flex-wrap gap-1.5">
                {[1, 5, 10].map((n) => (
                  <Button
                    key={n}
                    size="sm"
                    variant="outline"
                    className="whitespace-nowrap"
                    onClick={() => setLabelItems((prev) => prev.map((it) => ({ ...it, quantity: n })))}
                  >
                    Semua {n}x
                  </Button>
                ))}
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {labelItems.map((it, idx) => (
                <div
                  key={it.product_id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/35 p-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-[var(--ink)] truncate">{it.name}</p>
                    <p className="font-mono text-[10px] text-[var(--ink-subtle)] truncate">
                      {it.barcode} ·{' '}
                      <span className="font-sans font-semibold text-[var(--ink-muted)] whitespace-nowrap tabular-nums">
                        {formatRupiah(it.sell_price)}/{it.base_unit}
                      </span>
                    </p>
                  </div>
                  <input
                    type="number"
                    min="1"
                    max="200"
                    aria-label={`Jumlah label ${it.name}`}
                    value={it.quantity}
                    onChange={(e) => {
                      const qty = Math.min(200, Math.max(1, parseInt(e.target.value, 10) || 1));
                      setLabelItems((prev) => prev.map((x, i) => (i === idx ? { ...x, quantity: qty } : x)));
                    }}
                    className="h-8 w-16 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] text-center font-bold tabular-nums"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-3 min-h-[360px] flex flex-col">
            {labelLoading ? (
              <div className="flex-1 flex items-center justify-center">
                <Spinner label="Menyiapkan lembaran stiker..." />
              </div>
            ) : labelHtml ? (
              <iframe
                title="Pratinjau label barcode"
                srcDoc={labelHtml}
                sandbox=""
                className="w-full h-[380px] rounded-lg border border-[var(--border-strong)] bg-white"
              />
            ) : (
              <p className="text-xs text-[var(--ink-muted)] m-auto">Pratinjau stiker belum tersedia.</p>
            )}
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
        loading={deleting}
        title="Nonaktifkan produk ini?"
        description={`"${deleteTarget?.name}" akan disembunyikan dari layar kasir, namun seluruh riwayat transaksi & kartu stok tetap tersimpan aman.`}
        confirmLabel="Ya, Nonaktifkan"
      />
    </div>
  );
}
