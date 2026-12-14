import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUpLeft,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCode2,
  Film,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  Pause,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_ALLOWED_VIEWS_CAP,
  STATUS_LABELS,
  buildViewerUrl,
  copyToClipboard,
  downloadQrPng,
  downloadQrSvg,
  formatBytes,
  formatFormatLabel,
  formatRemainingTime,
  formatShortDate,
  formatViewRatio,
  getCreatorId,
  validateMaxViewsText,
} from '../lib/media.ts';
import type { EffectiveStatus, LinksSummary, MediaItem } from '../lib/media.ts';

interface ManageLinksViewProps {
  onNavigateUpload: () => void;
  onOpenViewer: (id: string) => void;
  onCustomizeQr?: (url: string) => void;
  onItemDeleted?: (id: string) => void;
  onItemUpdated?: (item: MediaItem) => void;
}

type FilterKey = 'all' | 'active' | 'paused' | 'limit_reached' | 'deleted';

interface QrModalState {
  item: MediaItem;
  loading: boolean;
  qrDataUrl: string;
  viewerUrl: string;
  error: string | null;
}

interface EditModalState {
  item: MediaItem;
  maxViewsText: string;
  unlimitedViews: boolean;
  makePermanent: boolean;
  saving: boolean;
  error: string | null;
}

function StatusIndicator({ status }: { status: EffectiveStatus }) {
  const label = STATUS_LABELS[status];
  if (status === 'active') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#34d399] whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'paused') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap">
        <PauseCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'limit_reached') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-300 whitespace-nowrap">
        <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9fb0a7] whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#76887e] whitespace-nowrap">
      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function MediaThumb({ item }: { item: MediaItem }) {
  const [failed, setFailed] = useState(false);

  if (item.effectiveStatus === 'deleted' || failed) {
    return (
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#1f2b25] bg-[#0b0f0d] text-[#76887e]">
        {item.kind === 'video' ? (
          <Film className="h-4 w-4" aria-hidden="true" />
        ) : (
          <ImageIcon className="h-4 w-4" aria-hidden="true" />
        )}
      </div>
    );
  }

  if (item.kind === 'image') {
    return (
      <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#1f2b25] bg-[#060908]">
        <img
          src={item.mediaUrl}
          alt={item.originalName}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#1f2b25] bg-[#060908] text-[#34d399]">
      <Film className="h-4 w-4" aria-hidden="true" />
    </div>
  );
}

export function ManageLinksView({
  onNavigateUpload,
  onOpenViewer,
  onCustomizeQr,
  onItemDeleted,
  onItemUpdated,
}: ManageLinksViewProps) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [summary, setSummary] = useState<LinksSummary>({
    total: 0,
    active: 0,
    paused: 0,
    limitReached: 0,
    deleted: 0,
    totalViews: 0,
  });
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [purgingDeleted, setPurgingDeleted] = useState(false);

  const [qrModal, setQrModal] = useState<QrModalState | null>(null);
  const [copiedModalLink, setCopiedModalLink] = useState(false);
  const [downloadingModalQr, setDownloadingModalQr] = useState(false);
  const [downloadingModalSvg, setDownloadingModalSvg] = useState(false);
  const [editModal, setEditModal] = useState<EditModalState | null>(null);

  const creatorHeaders = useCallback(
    () => ({ 'X-Creator-Id': getCreatorId() }),
    []
  );

  const fetchMediaList = useCallback(
    async (includeDeleted: boolean) => {
      setLoadingList(true);
      setListError(null);
      try {
        const res = await fetch(
          `/api/links${includeDeleted ? '?includeDeleted=1' : ''}`,
          {
            cache: 'no-store',
            headers: creatorHeaders(),
          }
        );

        const data = (await res.json().catch(() => null)) as {
          items?: MediaItem[];
          summary?: LinksSummary;
          error?: string;
        } | null;

        if (!res.ok || !data || !Array.isArray(data.items)) {
          setListError(data?.error || 'تعذّر تحميل قائمة الروابط. حاول مجدداً.');
          setLoadingList(false);
          return;
        }

        setItems(data.items);
        if (data.summary) setSummary(data.summary);
        setLoadingList(false);
      } catch {
        setListError('حدث خطأ في الاتصال أثناء جلب الروابط.');
        setLoadingList(false);
      }
    },
    [creatorHeaders]
  );

  useEffect(() => {
    void fetchMediaList(filter === 'deleted');
  }, [fetchMediaList, filter]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!qrModal && !editModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQrModal(null);
        setEditModal(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editModal, qrModal]);

  const handleTogglePause = async (item: MediaItem) => {
    if (item.status === 'deleted') return;
    const nextStatus = item.status === 'paused' ? 'active' : 'paused';
    setBusyRowId(item.id);
    setListError(null);
    try {
      const res = await fetch(`/api/links/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...creatorHeaders(),
        },
        body: JSON.stringify({ status: nextStatus }),
      });

      const data = (await res.json().catch(() => null)) as {
        item?: MediaItem;
        error?: string;
      } | null;

      if (!res.ok || !data?.item) {
        setListError(data?.error || 'تعذّر تحديث حالة الرابط.');
        return;
      }

      onItemUpdated?.(data.item);
      await fetchMediaList(filter === 'deleted');
    } catch {
      setListError('تعذّر الاتصال بالخادم لتحديث الحالة.');
    } finally {
      setBusyRowId(null);
    }
  };

  const handlePermanentDelete = async (id: string) => {
    setBusyRowId(id);
    setListError(null);
    try {
      const res = await fetch(`/api/links/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: creatorHeaders(),
      });

      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok && res.status !== 404) {
        setListError(data?.error || 'تعذّر حذف الملف نهائياً.');
        return;
      }

      setConfirmDeleteId(null);
      onItemDeleted?.(id);
      await fetchMediaList(filter === 'deleted');
    } catch {
      setListError('تعذّر الاتصال بالخادم أثناء الحذف.');
    } finally {
      setBusyRowId(null);
    }
  };

  const handlePurgeDeleted = async () => {
    if (purgingDeleted) return;
    setPurgingDeleted(true);
    setListError(null);
    try {
      const res = await fetch('/api/links/purge-deleted', {
        method: 'POST',
        headers: creatorHeaders(),
      });
      if (!res.ok) {
        setListError('تعذّر مسح سجل المحذوفات.');
        return;
      }
      setFilter('all');
      await fetchMediaList(false);
    } catch {
      setListError('تعذّر الاتصال بالخادم.');
    } finally {
      setPurgingDeleted(false);
    }
  };

  const handleOpenQrModal = async (item: MediaItem) => {
    const localViewerUrl = buildViewerUrl(item);
    setCopiedModalLink(false);
    setQrModal({
      item,
      loading: true,
      qrDataUrl: '',
      viewerUrl: localViewerUrl,
      error: null,
    });
    try {
      const res = await fetch(`/api/links/${encodeURIComponent(item.id)}/qr`, {
        cache: 'no-store',
        headers: creatorHeaders(),
      });
      const data = (await res.json().catch(() => null)) as {
        qrDataUrl?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.qrDataUrl) {
        setQrModal((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: data?.error || 'تعذّر توليد رمز QR.',
              }
            : null
        );
        return;
      }
      setQrModal((prev) =>
        prev ? { ...prev, loading: false, qrDataUrl: data.qrDataUrl || '' } : null
      );
    } catch {
      setQrModal((prev) =>
        prev ? { ...prev, loading: false, error: 'تعذّر الاتصال بالخادم.' } : null
      );
    }
  };

  const handleOpenEditModal = (item: MediaItem) => {
    setEditModal({
      item,
      maxViewsText: item.maxViews !== null ? String(item.maxViews) : '',
      unlimitedViews: item.maxViews === null,
      makePermanent: item.expiresAt === null,
      saving: false,
      error: null,
    });
  };

  const handleSaveEditModal = async (e: FormEvent) => {
    e.preventDefault();
    if (!editModal) return;

    let nextMaxViews: number | null = null;
    if (!editModal.unlimitedViews) {
      const parsed = validateMaxViewsText(editModal.maxViewsText);
      if (parsed.error) {
        setEditModal((prev) => (prev ? { ...prev, error: parsed.error } : null));
        return;
      }
      if (parsed.value === null) {
        setEditModal((prev) =>
          prev
            ? {
                ...prev,
                error: 'أدخل رقماً للحد الأقصى للمشاهدات أو فعّل خيار «بلا حد (∞)».',
              }
            : null
        );
        return;
      }
      nextMaxViews = parsed.value;
    }

    setEditModal((prev) => (prev ? { ...prev, saving: true, error: null } : null));
    try {
      const body: Record<string, unknown> = { maxViews: nextMaxViews };
      if (editModal.makePermanent && editModal.item.expiresAt !== null) {
        body.neverExpire = true;
      }
      const res = await fetch(`/api/links/${encodeURIComponent(editModal.item.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...creatorHeaders(),
        },
        body: JSON.stringify(body),
      });

      const data = (await res.json().catch(() => null)) as {
        item?: MediaItem;
        error?: string;
      } | null;

      if (!res.ok || !data?.item) {
        setEditModal((prev) =>
          prev
            ? {
                ...prev,
                saving: false,
                error: data?.error || 'تعذّر حفظ التغييرات.',
              }
            : null
        );
        return;
      }

      onItemUpdated?.(data.item);
      setEditModal(null);
      await fetchMediaList(filter === 'deleted');
    } catch {
      setEditModal((prev) =>
        prev ? { ...prev, saving: false, error: 'تعذّر الاتصال بالخادم.' } : null
      );
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'deleted') {
        if (item.effectiveStatus !== 'deleted') return false;
      } else {
        if (item.effectiveStatus === 'deleted') return false;
        if (filter !== 'all' && item.effectiveStatus !== filter) return false;
      }
      if (!q) return true;
      return (
        item.originalName.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      );
    });
  }, [filter, items, searchQuery]);

  const filterTabs: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'الكل', count: summary.total },
    { key: 'active', label: 'شغّال', count: summary.active },
    { key: 'paused', label: 'معطّل مؤقتاً', count: summary.paused },
    { key: 'limit_reached', label: 'اكتمل العدد', count: summary.limitReached },
  ];
  if (summary.deleted > 0) {
    filterTabs.push({ key: 'deleted', label: 'المحذوفة', count: summary.deleted });
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-8 sm:py-11">
      {/* Page Title & Refresh Action */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-[#f3f7f5]">
            إدارة الروابط والأكواد
          </h1>
          <p className="mt-1.5 text-sm text-[#9fb0a7]">
            تعرض هذه القائمة الروابط وأكواد QR التي أنشأتها من هذا المتصفح، مع تحديث فوري دون تغيير الكود.
          </p>
        </div>

        <button
          type="button"
          disabled={loadingList}
          onClick={() => void fetchMediaList(filter === 'deleted')}
          className="inline-flex min-h-[38px] w-fit items-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#111714] px-3.5 py-2 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] hover:border-[#3d5549] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>تحديث</span>
        </button>
      </div>

      {/* Unboxed hairline summary strip */}
      <div className="mt-7 grid grid-cols-2 gap-y-4 gap-x-6 border-y border-[#1f2b25] py-4 sm:grid-cols-4">
        <div>
          <p className="text-xs text-[#76887e]">روابطك المنشأة</p>
          <p dir="ltr" className="mt-1 w-fit font-mono text-xl font-medium tabular-nums text-[#f3f7f5]">
            {summary.total}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#76887e]">شغّال حالياً</p>
          <p dir="ltr" className="mt-1 w-fit font-mono text-xl font-medium tabular-nums text-[#34d399]">
            {summary.active}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#76887e]">معطّل مؤقتاً</p>
          <p dir="ltr" className="mt-1 w-fit font-mono text-xl font-medium tabular-nums text-amber-300">
            {summary.paused}
          </p>
        </div>
        <div>
          <p className="text-xs text-[#76887e]">إجمالي المشاهدات</p>
          <p dir="ltr" className="mt-1 w-fit font-mono text-xl font-medium tabular-nums text-[#f3f7f5]">
            {summary.totalViews}
          </p>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="mt-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div
          role="tablist"
          aria-label="تصفية الروابط حسب الحالة"
          className="inline-flex items-center gap-1 overflow-x-auto rounded-lg border border-[#1f2b25] bg-[#111714] p-1"
        >
          {filterTabs.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#10b981] text-[#04150e]'
                    : 'text-[#9fb0a7] hover:text-[#f3f7f5] hover:bg-[#161f1a]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  dir="ltr"
                  className={`font-mono text-[11px] tabular-nums ${
                    active ? 'text-[#04150e]/80' : 'text-[#76887e]'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 md:w-64">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#76887e]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم الملف أو المعرّف…"
              className="min-h-[38px] w-full rounded-lg border border-[#1f2b25] bg-[#111714] ps-8 pe-3 py-1.5 text-xs text-[#f3f7f5] placeholder:text-[#76887e] focus:border-[#10b981] focus:outline-none"
            />
          </div>

          {filter === 'deleted' && summary.deleted > 0 && (
            <button
              type="button"
              disabled={purgingDeleted}
              onClick={() => void handlePurgeDeleted()}
              className="min-h-[38px] rounded-lg border border-[#2d3f36] px-3 py-1.5 text-xs font-medium text-[#9fb0a7] hover:border-red-500/40 hover:text-red-300 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {purgingDeleted ? 'جارٍ المسح…' : 'مسح السجل'}
            </button>
          )}
        </div>
      </div>

      {listError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-red-500/35 bg-[#241315] px-4 py-3 text-xs sm:text-sm text-red-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <span>{listError}</span>
          </div>
          <button
            type="button"
            onClick={() => setListError(null)}
            className="rounded p-1 text-red-300 hover:text-red-100"
            aria-label="إغلاق"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Table / List Container */}
      <section className="mt-5 overflow-hidden rounded-2xl border border-[#1f2b25] bg-[#111714]">
        <div className="hidden lg:grid lg:grid-cols-12 lg:items-center lg:gap-4 border-b border-[#1f2b25] px-5 py-3 text-xs font-medium text-[#76887e]">
          <div className="col-span-5">الملف</div>
          <div className="col-span-2">المشاهدات</div>
          <div className="col-span-2">الحالة</div>
          <div className="col-span-3 text-left">التحكم</div>
        </div>

        {loadingList && items.length === 0 ? (
          <div className="divide-y divide-[#1f2b25]">
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 animate-pulse rounded-lg bg-[#161f1a]" />
                  <div className="space-y-2">
                    <div className="h-3.5 w-44 animate-pulse rounded bg-[#161f1a]" />
                    <div className="h-3 w-28 animate-pulse rounded bg-[#161f1a]" />
                  </div>
                </div>
                <div className="h-7 w-28 animate-pulse rounded bg-[#161f1a]" />
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <QrCode className="h-7 w-7 text-[#4a5c52]" aria-hidden="true" />
            <p className="mt-4 font-display text-base font-medium text-[#f3f7f5]">
              {summary.total === 0 && filter !== 'deleted'
                ? 'لم تُنشئ أي روابط QR بعد'
                : 'لا توجد نتائج مطابقة للتصفية الحالية'}
            </p>
            <p className="mt-1 text-xs sm:text-sm text-[#76887e] max-w-sm">
              {summary.total === 0 && filter !== 'deleted'
                ? 'ارفع أول صورة أو مقطع فيديو وسيظهر هنا مباشرة مع عدّاد المشاهدات وأدوات التحكم.'
                : 'جرّب تغيير حالة التصفية أو مسح نص البحث.'}
            </p>
            {summary.total === 0 && filter !== 'deleted' ? (
              <button
                type="button"
                onClick={onNavigateUpload}
                className="mt-6 inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#10b981] px-5 py-2 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>رفع أول ملف</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setSearchQuery('');
                }}
                className="mt-5 rounded-lg border border-[#2d3f36] px-4 py-2 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] transition-colors"
              >
                عرض جميع الروابط
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-[#1f2b25]">
            {filteredItems.map((item) => {
              const isDeleted = item.effectiveStatus === 'deleted';
              const isPaused = item.status === 'paused';
              const isBusy = busyRowId === item.id;
              const isConfirming = confirmDeleteId === item.id;
              const ratioPct =
                item.maxViews !== null && item.maxViews > 0
                  ? Math.min(100, Math.round((item.currentViews / item.maxViews) * 100))
                  : null;

              return (
                <li
                  key={item.id}
                  className="px-4 py-4 sm:px-5 transition-colors hover:bg-[#141c18]"
                >
                  <div className="flex flex-col gap-3.5 lg:grid lg:grid-cols-12 lg:items-center lg:gap-4">
                    {/* File info + Preview */}
                    <div className="flex min-w-0 items-center gap-3 lg:col-span-5">
                      <MediaThumb item={item} />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-sm font-medium ${
                            isDeleted ? 'text-[#76887e] line-through' : 'text-[#f3f7f5]'
                          }`}
                          title={item.originalName}
                        >
                          {item.originalName}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] sm:text-xs text-[#76887e]">
                          <span dir="ltr" className="font-mono">
                            {formatFormatLabel(item.extension, item.mimeType)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr" className="font-mono tabular-nums">
                            {formatBytes(item.size)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortDate(item.createdAt)}</span>
                          {!isDeleted && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatRemainingTime(item.expiresAt, nowMs)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Views + Status */}
                    <div className="flex items-center justify-between gap-4 lg:contents">
                      <div className="lg:col-span-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-[#76887e] lg:hidden">المشاهدات:</span>
                          <span
                            dir="ltr"
                            className={`font-mono text-xs sm:text-[13px] font-medium tabular-nums ${
                              item.effectiveStatus === 'limit_reached'
                                ? 'text-rose-300'
                                : 'text-[#f3f7f5]'
                            }`}
                          >
                            {formatViewRatio(item.currentViews, item.maxViews)}
                          </span>
                        </div>
                        {ratioPct !== null && !isDeleted && (
                          <div className="mt-1.5 h-1 w-24 overflow-hidden rounded-full bg-[#1c2722]">
                            <div
                              className={`h-full w-full origin-right rounded-full transition-transform ${
                                item.effectiveStatus === 'limit_reached'
                                  ? 'bg-rose-400'
                                  : 'bg-[#10b981]'
                              }`}
                              style={{ transform: `scaleX(${ratioPct / 100})` }}
                            />
                          </div>
                        )}
                      </div>

                      <div className="lg:col-span-2">
                        <StatusIndicator status={item.effectiveStatus} />
                      </div>
                    </div>

                    {/* Action Controls */}
                    <div className="flex flex-wrap items-center gap-1.5 lg:col-span-3 lg:justify-end">
                      {isDeleted ? (
                        <span className="text-[11px] text-[#76887e]">
                          {item.deletedAt
                            ? `حُذف في ${formatShortDate(item.deletedAt)}`
                            : 'تمت إزالة الملف'}
                        </span>
                      ) : isConfirming ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePermanentDelete(item.id)}
                            className="min-h-[34px] rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            {isBusy ? 'جارٍ الحذف…' : 'تأكيد الحذف'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[34px] rounded-md border border-[#2d3f36] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap shrink-0"
                          >
                            إلغاء
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleOpenQrModal(item)}
                            title="عرض وتحميل رمز QR"
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
                          >
                            <QrCode className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
                            <span>QR</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleTogglePause(item)}
                            title={isPaused ? 'إعادة تفعيل الرابط' : 'تعطيل مؤقت'}
                            className={`inline-flex min-h-[34px] items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                              isPaused
                                ? 'border-[#10b981]/50 bg-[#10b981]/10 text-[#34d399] hover:bg-[#10b981]/20'
                                : 'border-[#25332c] bg-[#0b0f0d] text-[#9fb0a7] hover:border-amber-400/50 hover:text-amber-200'
                            }`}
                          >
                            {isPaused ? (
                              <>
                                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>تفعيل</span>
                              </>
                            ) : (
                              <>
                                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>تعطيل</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleOpenEditModal(item)}
                            title="تعديل عدد المشاهدات والصلاحية"
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="lg:hidden xl:inline">تعديل</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(item.id)}
                            title="حذف نهائي"
                            aria-label={`حذف نهائي لـ ${item.originalName}`}
                            className="inline-flex min-h-[34px] items-center justify-center rounded-md border border-[#25332c] bg-[#0b0f0d] p-2 text-[#76887e] hover:border-red-500/45 hover:text-red-300 transition-colors disabled:opacity-50 shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* QR Code Preview Modal */}
      {qrModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manage-qr-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setQrModal(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#2d3f36] bg-[#111714] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="manage-qr-title"
                  className="truncate font-display text-base font-semibold text-[#f3f7f5]"
                  title={qrModal.item.originalName}
                >
                  {qrModal.item.originalName}
                </h2>
                <div className="mt-1 flex items-center gap-2 text-xs text-[#76887e]">
                  <StatusIndicator status={qrModal.item.effectiveStatus} />
                  <span aria-hidden="true">·</span>
                  <span dir="ltr" className="font-mono tabular-nums">
                    {formatViewRatio(qrModal.item.currentViews, qrModal.item.maxViews)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="rounded-md p-1 text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors shrink-0"
                aria-label="إغلاق"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 flex justify-center">
              {qrModal.loading ? (
                <div className="h-56 w-56 animate-pulse rounded-xl bg-[#161f1a]" />
              ) : qrModal.error ? (
                <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-red-500/30 bg-[#241315] p-4 text-center text-xs text-red-200">
                  {qrModal.error}
                </div>
              ) : (
                <div className="rounded-xl bg-white p-3.5">
                  <img
                    src={qrModal.qrDataUrl}
                    alt={`رمز QR لـ ${qrModal.item.originalName}`}
                    referrerPolicy="no-referrer"
                    className="block h-52 w-52"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 space-y-2.5">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={downloadingModalQr}
                  onClick={async () => {
                    setDownloadingModalQr(true);
                    await downloadQrPng({
                      id: qrModal.item.id,
                      qrPngUrl: qrModal.item.qrPngUrl,
                      qrDataUrl: qrModal.qrDataUrl,
                    });
                    setDownloadingModalQr(false);
                  }}
                  className="col-span-2 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#10b981] px-4 py-2 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{downloadingModalQr ? 'جارٍ التجهيز…' : 'تحميل QR (PNG)'}</span>
                </button>

                <button
                  type="button"
                  disabled={downloadingModalSvg}
                  onClick={async () => {
                    setDownloadingModalSvg(true);
                    await downloadQrSvg(qrModal.item);
                    setDownloadingModalSvg(false);
                  }}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
                >
                  <FileCode2 className="h-4 w-4" aria-hidden="true" />
                  <span>{downloadingModalSvg ? '…' : 'SVG'}</span>
                </button>
              </div>

              {onCustomizeQr && (
                <button
                  type="button"
                  onClick={() => {
                    const url = qrModal.viewerUrl;
                    setQrModal(null);
                    onCustomizeQr(url);
                  }}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-[#2d3f36] bg-[#161f1a] px-3 py-2 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap"
                >
                  <QrCode className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
                  <span>تخصيص الكود بالألوان والشارات</span>
                </button>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(qrModal.viewerUrl);
                    if (ok) {
                      setCopiedModalLink(true);
                      window.setTimeout(() => setCopiedModalLink(false), 2000);
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] transition-colors whitespace-nowrap"
                >
                  {copiedModalLink ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
                      <span className="text-[#34d399]">تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>نسخ الرابط</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const targetId = qrModal.item.id;
                    setQrModal(null);
                    onOpenViewer(targetId);
                  }}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs font-medium text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                >
                  <span>فتح العرض</span>
                  <ArrowUpLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit View Limit & Permanence Modal */}
      {editModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-limit-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => !editModal.saving && setEditModal(null)}
        >
          <form
            onSubmit={handleSaveEditModal}
            className="w-full max-w-md rounded-2xl border border-[#2d3f36] bg-[#111714] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="edit-limit-title"
                  className="font-display text-base font-semibold text-[#f3f7f5]"
                >
                  تعديل عدد المشاهدات
                </h2>
                <p
                  className="mt-1 truncate text-xs text-[#76887e]"
                  title={editModal.item.originalName}
                >
                  {editModal.item.originalName} · المشاهدات الحالية:{' '}
                  <span dir="ltr" className="font-mono tabular-nums text-[#f3f7f5]">
                    {editModal.item.currentViews}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={editModal.saving}
                onClick={() => setEditModal(null)}
                className="rounded-md p-1 text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors shrink-0"
                aria-label="إغلاق"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1f2b25] bg-[#0b0f0d] px-4 py-3">
                <div className="flex items-center gap-2">
                  <InfinityIcon
                    className={`h-4 w-4 ${
                      editModal.unlimitedViews ? 'text-[#34d399]' : 'text-[#76887e]'
                    }`}
                    aria-hidden="true"
                  />
                  <span
                    id="edit-unlimited-label"
                    className="text-xs sm:text-sm font-medium text-[#f3f7f5]"
                  >
                    مشاهدات غير محدودة (للأبد ∞)
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editModal.unlimitedViews}
                  aria-labelledby="edit-unlimited-label"
                  onClick={() =>
                    setEditModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            unlimitedViews: !prev.unlimitedViews,
                            maxViewsText:
                              prev.unlimitedViews && !prev.maxViewsText
                                ? String(Math.max(10, prev.item.currentViews + 10))
                                : prev.maxViewsText,
                            error: null,
                          }
                        : null
                    )
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                    editModal.unlimitedViews
                      ? 'border-[#10b981] bg-[#10b981]'
                      : 'border-[#2d3f36] bg-[#111714]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-4 w-4 rounded-full transition-transform ${
                      editModal.unlimitedViews
                        ? '-translate-x-5 bg-[#04150e]'
                        : '-translate-x-1 bg-[#76887e]'
                    }`}
                  />
                </button>
              </div>

              {!editModal.unlimitedViews && (
                <div>
                  <label
                    htmlFor="edit-max-views-input"
                    className="block text-xs font-medium text-[#f3f7f5]"
                  >
                    الحد الأقصى الجديد للمشاهدات
                  </label>
                  <input
                    id="edit-max-views-input"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_ALLOWED_VIEWS_CAP}
                    step={1}
                    dir="ltr"
                    autoFocus
                    value={editModal.maxViewsText}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[^\d]/g, '');
                      setEditModal((prev) =>
                        prev ? { ...prev, maxViewsText: cleaned, error: null } : null
                      );
                    }}
                    placeholder="مثال: 25"
                    className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-center font-mono text-sm tabular-nums text-[#f3f7f5] focus:border-[#10b981] focus:outline-none"
                  />

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {[5, 10, 25, 50].map((delta) => {
                      const target = editModal.item.currentViews + delta;
                      return (
                        <button
                          key={delta}
                          type="button"
                          onClick={() =>
                            setEditModal((prev) =>
                              prev
                                ? { ...prev, maxViewsText: String(target), error: null }
                                : null
                            )
                          }
                          className="rounded-md border border-[#1f2b25] bg-[#0b0f0d] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[#9fb0a7] hover:border-[#10b981] hover:text-[#34d399] transition-colors"
                          dir="ltr"
                        >
                          +{delta} ({target})
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {editModal.item.expiresAt !== null && (
                <label className="flex items-center gap-2.5 text-xs text-[#9fb0a7] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editModal.makePermanent}
                    onChange={(e) =>
                      setEditModal((prev) =>
                        prev ? { ...prev, makePermanent: e.target.checked } : null
                      )
                    }
                    className="h-4 w-4 rounded border-[#2d3f36] bg-[#0b0f0d] accent-[#10b981]"
                  />
                  <span>إلغاء الانتهاء الزمني وجعل الرابط يعمل للأبد</span>
                </label>
              )}

              {editModal.error && (
                <p role="alert" className="flex items-center gap-1.5 text-xs text-red-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{editModal.error}</span>
                </p>
              )}
            </div>

            <div className="mt-6 grid grid-cols-2 gap-2.5">
              <button
                type="submit"
                disabled={editModal.saving}
                className="min-h-[42px] rounded-lg bg-[#10b981] px-4 py-2 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                {editModal.saving ? 'جارٍ الحفظ…' : 'حفظ التغييرات'}
              </button>
              <button
                type="button"
                disabled={editModal.saving}
                onClick={() => setEditModal(null)}
                className="min-h-[42px] rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-4 py-2 text-sm font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
