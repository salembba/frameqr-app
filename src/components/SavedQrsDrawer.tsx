import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  QrCode,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { copyToClipboard, formatShortDate } from '../lib/media.ts';
import {
  GENERIC_BADGES,
  buildStyledQrSvg,
  downloadBlob,
  renderStyledQrPngBlob,
} from '../lib/qrRenderer.ts';
import { buildStatelessQrShareUrl } from '../lib/qrVault.ts';
import type { VaultQrRecord } from '../lib/qrVault.ts';

interface SavedQrsDrawerProps {
  open: boolean;
  items: VaultQrRecord[];
  loading: boolean;
  onClose: () => void;
  onReloadItem: (item: VaultQrRecord) => void;
  onDeleteItem: (id: string) => Promise<void>;
}

function getSafeFilenameStem(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'frameqr';
}

export function SavedQrsDrawer({
  open,
  items,
  loading,
  onClose,
  onReloadItem,
  onDeleteItem,
}: SavedQrsDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyPngId, setBusyPngId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, open]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.targetUrl.toLowerCase().includes(q)
    );
  }, [items, searchQuery]);

  if (!open) return null;

  const handleCopyShareLink = async (item: VaultQrRecord) => {
    const shareUrl = buildStatelessQrShareUrl({
      targetUrl: item.targetUrl,
      title: item.title,
      styleConfig: item.qrStyleConfig,
    });
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopiedId(item.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === item.id ? null : prev));
      }, 2000);
    }
  };

  const handleDownloadPng = async (item: VaultQrRecord) => {
    if (busyPngId) return;
    setBusyPngId(item.id);
    try {
      const blob = await renderStyledQrPngBlob(item.targetUrl, item.qrStyleConfig, 1024);
      downloadBlob(blob, `${getSafeFilenameStem(item.title)}.png`);
    } finally {
      setBusyPngId(null);
    }
  };

  const handleDownloadSvg = (item: VaultQrRecord) => {
    const svg = buildStyledQrSvg(item.targetUrl, item.qrStyleConfig);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(blob, `${getSafeFilenameStem(item.title)}.svg`);
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await onDeleteItem(id);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="saved-qrs-drawer-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-md flex-col border-s border-[#1f2b25] bg-[#0b0f0d] text-[#f3f7f5]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#1f2b25] px-5 py-4">
          <div className="min-w-0">
            <h2
              id="saved-qrs-drawer-title"
              className="font-display text-base font-semibold text-[#f3f7f5]"
            >
              الأكواد المحفوظة
            </h2>
            <p className="mt-0.5 text-xs text-[#76887e]">
              محفوظة محلياً بصمت في المتصفح ·{' '}
              <span dir="ltr" className="font-mono tabular-nums text-[#9fb0a7]">
                {items.length}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق قائمة المحفوظات"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#25332c] bg-[#111714] text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Search */}
        {items.length > 0 && (
          <div className="border-b border-[#1f2b25] px-5 py-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#76887e]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث بالعنوان أو الرابط…"
                className="min-h-[38px] w-full rounded-lg border border-[#25332c] bg-[#111714] ps-9 pe-3 py-1.5 text-xs text-[#f3f7f5] placeholder:text-[#76887e] focus:border-[#10b981] focus:outline-none"
              />
            </div>
          </div>
        )}

        {/* List */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading && items.length === 0 ? (
            <div className="space-y-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-3 rounded-xl border border-[#1f2b25] bg-[#111714] p-3.5"
                >
                  <div className="h-14 w-14 shrink-0 animate-pulse rounded-lg bg-[#161f1a]" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-[#161f1a]" />
                    <div className="h-3 w-48 animate-pulse rounded bg-[#161f1a]" />
                  </div>
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center py-12 text-center">
              <FolderOpen className="h-8 w-8 text-[#4a5c52]" aria-hidden="true" />
              <p className="mt-3 font-display text-sm font-semibold text-[#f3f7f5]">
                لا توجد أكواد QR محفوظة بعد
              </p>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[#76887e]">
                اضغط «حفظ رمز QR» لحفظ تصميماتك هنا بصمت داخل المتصفح دون ملء مجلد التنزيلات.
              </p>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-xs text-[#76887e]">لا توجد نتائج مطابقة للبحث الحالي.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {filteredItems.map((item) => {
                const badgeLabel =
                  item.qrStyleConfig.badge === 'custom'
                    ? item.qrStyleConfig.customBadgeText || 'مخصص'
                    : GENERIC_BADGES.find((b) => b.id === item.qrStyleConfig.badge)?.label ||
                      'بدون شارة';
                const isCopied = copiedId === item.id;
                const isDownloadingPng = busyPngId === item.id;
                const isDeleting = deletingId === item.id;

                return (
                  <li
                    key={item.id}
                    className="rounded-xl border border-[#1f2b25] bg-[#111714] p-3.5 transition-colors hover:border-[#2d3f36]"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#25332c] p-1"
                        style={{ backgroundColor: item.qrStyleConfig.bgColor }}
                      >
                        {item.thumbnailDataUrl ? (
                          <img
                            src={item.thumbnailDataUrl}
                            alt={`معاينة ${item.title}`}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <QrCode className="h-6 w-6 text-[#10b981]" aria-hidden="true" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-sm font-semibold text-[#f3f7f5]"
                          title={item.title}
                        >
                          {item.title}
                        </p>
                        <p
                          dir="ltr"
                          className="mt-0.5 truncate text-left font-mono text-[11px] text-[#9fb0a7]"
                          title={item.targetUrl}
                        >
                          {item.targetUrl}
                        </p>
                        <p className="mt-1 text-[11px] text-[#76887e]">
                          <span>{formatShortDate(item.createdAt)}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{badgeLabel}</span>
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#1f2b25] pt-3">
                      <button
                        type="button"
                        onClick={() => onReloadItem(item)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#10b981] px-2.5 py-1.5 text-xs font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>استعادة</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyShareLink(item)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
                      >
                        {isCopied ? (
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
                        disabled={isDownloadingPng}
                        onClick={() => void handleDownloadPng(item)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>PNG</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownloadSvg(item)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors whitespace-nowrap shrink-0"
                      >
                        <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>SVG</span>
                      </button>

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleDelete(item.id)}
                        aria-label={`حذف ${item.title}`}
                        title="حذف من المحفوظات"
                        className="ms-auto inline-flex min-h-[34px] items-center justify-center rounded-lg border border-[#25332c] bg-[#0b0f0d] px-2.5 py-1.5 text-[#76887e] hover:border-red-500/45 hover:text-red-300 transition-colors disabled:opacity-50 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
