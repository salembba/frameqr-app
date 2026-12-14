import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  Clock,
  Copy,
  Download,
  FileX2,
  Film,
  Image as ImageIcon,
  PauseCircle,
  QrCode,
  Trash2,
  X,
} from 'lucide-react';
import { Header } from './Header.tsx';
import {
  buildViewerUrl,
  copyToClipboard,
  downloadQrPng,
  formatBytes,
  formatExactTimestamp,
  formatFormatLabel,
  formatRemainingTime,
  formatViewRatio,
} from '../lib/media.ts';
import type { MediaItem } from '../lib/media.ts';

interface MediaViewerPageProps {
  mediaId: string;
  ownerDeleteToken?: string;
  onNavigateHome: () => void;
  onDeleted: (id: string) => void;
}

type BlockedCode = 'PAUSED' | 'LIMIT_REACHED' | 'EXPIRED' | 'DELETED' | 'NOT_FOUND';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; item: MediaItem }
  | {
      status: 'blocked';
      code: BlockedCode;
      message: string;
      currentViews?: number;
      maxViews?: number | null;
    }
  | { status: 'deleted' };

export function MediaViewerPage({
  mediaId,
  ownerDeleteToken,
  onNavigateHome,
  onDeleted,
}: MediaViewerPageProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [qrOpen, setQrOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloadingQr, setDownloadingQr] = useState(false);
  const [deletePanelOpen, setDeletePanelOpen] = useState(false);
  const [manualToken, setManualToken] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Prevent duplicate view increments for the exact same mounted visit
  const fetchedForIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (fetchedForIdRef.current === mediaId) return;
    fetchedForIdRef.current = mediaId;

    let cancelled = false;
    setState({ status: 'loading' });
    setQrOpen(false);
    setDeletePanelOpen(false);
    setDeleteError(null);
    setManualToken('');
    setMediaFailed(false);

    async function fetchMedia() {
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(mediaId)}`, {
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => null)) as
          | MediaItem
          | {
              code?: string;
              error?: string;
              currentViews?: number;
              maxViews?: number | null;
            }
          | null;

        if (cancelled) return;

        if (res.ok && data && 'id' in data) {
          setState({ status: 'ready', item: data });
          return;
        }

        const rawCode = data && 'code' in data ? data.code : undefined;
        let code: BlockedCode = 'NOT_FOUND';
        if (rawCode === 'PAUSED' || res.status === 423) {
          code = 'PAUSED';
        } else if (rawCode === 'LIMIT_REACHED') {
          code = 'LIMIT_REACHED';
        } else if (rawCode === 'EXPIRED') {
          code = 'EXPIRED';
        } else if (rawCode === 'DELETED') {
          code = 'DELETED';
        }

        const defaultMessages: Record<BlockedCode, string> = {
          PAUSED: 'هذا الرابط معطّل مؤقتاً من قِبل المالك',
          LIMIT_REACHED: 'تم الوصول للحد الأقصى للمشاهدات',
          EXPIRED: 'انتهت صلاحية هذا الرابط وتم حذف الملف تلقائياً.',
          DELETED: 'تم حذف هذا الملف نهائياً من قِبل المالك.',
          NOT_FOUND: 'هذا الرابط غير موجود أو تم حذفه.',
        };

        const message =
          data && 'error' in data && typeof data.error === 'string'
            ? data.error
            : defaultMessages[code];

        setState({
          status: 'blocked',
          code,
          message,
          currentViews:
            data && 'currentViews' in data && typeof data.currentViews === 'number'
              ? data.currentViews
              : undefined,
          maxViews:
            data && 'maxViews' in data && (typeof data.maxViews === 'number' || data.maxViews === null)
              ? data.maxViews
              : undefined,
        });
      } catch {
        if (!cancelled) {
          setState({
            status: 'blocked',
            code: 'NOT_FOUND',
            message: 'تعذّر تحميل هذا الملف حالياً. يرجى المحاولة مرة أخرى.',
          });
        }
      }
    }

    void fetchMedia();
    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  useEffect(() => {
    if (state.status !== 'ready' || !state.item.expiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [state]);

  useEffect(() => {
    if (!qrOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQrOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [qrOpen]);

  const executeDelete = async (tokenToUse: string) => {
    const trimmed = tokenToUse.trim();
    if (!trimmed) {
      setDeleteError('يرجى إدخال مفتاح الحذف الخاص بالمالك.');
      return;
    }

    setDeleting(true);
    setDeleteError(null);

    try {
      const res = await fetch(`/api/media/${encodeURIComponent(mediaId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${trimmed}`,
        },
      });
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;

      if (!res.ok) {
        setDeleting(false);
        setDeleteError(payload?.error || 'تعذّر حذف الملف. تأكد من صحة مفتاح الحذف.');
        return;
      }

      setDeleting(false);
      setDeletePanelOpen(false);
      setState({ status: 'deleted' });
      onDeleted(mediaId);
    } catch {
      setDeleting(false);
      setDeleteError('حدث خطأ في الاتصال أثناء الحذف. حاول مجدداً.');
    }
  };

  const handleManualDeleteSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeDelete(manualToken);
  };

  const handleCopyLink = async (item: MediaItem) => {
    const ok = await copyToClipboard(buildViewerUrl(item));
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownloadQr = async (item: MediaItem) => {
    setDownloadingQr(true);
    await downloadQrPng(item);
    setDownloadingQr(false);
  };

  const rightSlot =
    state.status === 'ready' ? (
      <>
        <button
          type="button"
          onClick={() => setQrOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#111714] px-3 py-2 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
        >
          <QrCode className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
          <span className="hidden sm:inline">رمز QR</span>
        </button>
        <a
          href={state.item.downloadUrl}
          download={state.item.originalName}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#10b981] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>تحميل</span>
        </a>
      </>
    ) : null;

  return (
    <div className="flex min-h-dvh flex-col bg-[#0b0f0d] text-[#f3f7f5]">
      {/* Visitors scanning QR never see the management navigation tabs */}
      <Header
        onNavigateHome={onNavigateHome}
        showNav={false}
        rightSlot={rightSlot}
        compact
      />

      {state.status === 'loading' && (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-5 py-12 sm:px-8">
          <div className="h-[54vh] w-full max-w-4xl animate-pulse rounded-2xl border border-[#1f2b25] bg-[#111714]" />
          <div className="mt-4 h-4 w-48 animate-pulse rounded bg-[#161f1a]" />
        </main>
      )}

      {state.status === 'deleted' && (
        <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-5 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#1f2b25] bg-[#111714] text-[#76887e]">
            <FileX2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-[#f3f7f5]">
            تم حذف الملف نهائياً
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#9fb0a7]">
            تمت إزالة هذا الملف وإلغاء رابط العرض ورمز QR الخاص به من الخادم بشكل دائم.
          </p>
        </main>
      )}

      {state.status === 'blocked' && (
        <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-5 py-16 text-center">
          <div
            className={`flex h-12 w-12 items-center justify-center rounded-xl border bg-[#111714] ${
              state.code === 'PAUSED'
                ? 'border-amber-400/35 text-amber-300'
                : state.code === 'LIMIT_REACHED'
                  ? 'border-rose-400/35 text-rose-300'
                  : 'border-[#1f2b25] text-[#76887e]'
            }`}
          >
            {state.code === 'PAUSED' ? (
              <PauseCircle className="h-5 w-5" aria-hidden="true" />
            ) : state.code === 'LIMIT_REACHED' ? (
              <Ban className="h-5 w-5" aria-hidden="true" />
            ) : state.code === 'EXPIRED' ? (
              <Clock className="h-5 w-5" aria-hidden="true" />
            ) : (
              <FileX2 className="h-5 w-5" aria-hidden="true" />
            )}
          </div>

          <h1 className="mt-5 font-display text-xl sm:text-2xl font-semibold leading-snug text-[#f3f7f5] [text-wrap:balance]">
            {state.code === 'PAUSED'
              ? 'هذا الرابط معطّل مؤقتاً من قِبل المالك'
              : state.code === 'LIMIT_REACHED'
                ? 'تم الوصول للحد الأقصى للمشاهدات'
                : state.code === 'EXPIRED'
                  ? 'انتهت صلاحية هذا الرابط'
                  : 'الملف غير متوفر'}
          </h1>

          <p className="mt-2.5 text-sm leading-relaxed text-[#9fb0a7]">
            {state.code === 'PAUSED'
              ? 'الملف ما زال محفوظاً، ويمكنك فتح نفس رمز QR لاحقاً فور إعادة تفعيله من قِبل المالك.'
              : state.code === 'LIMIT_REACHED'
                ? 'تم إيقاف عرض هذا الملف تلقائياً بعد استنفاد عدد المشاهدات المسموح به.'
                : state.message}
          </p>

          {state.code === 'LIMIT_REACHED' &&
            typeof state.currentViews === 'number' &&
            typeof state.maxViews === 'number' && (
              <p className="mt-4 text-xs text-[#76887e]">
                المشاهدات المكتملة:{' '}
                <span dir="ltr" className="font-mono tabular-nums text-rose-300">
                  {formatViewRatio(state.currentViews, state.maxViews)}
                </span>
              </p>
            )}
        </main>
      )}

      {state.status === 'ready' && (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-between px-4 py-6 sm:px-8 sm:py-8">
          {/* Direct Cinema Media Stage */}
          <div className="flex flex-1 items-center justify-center overflow-hidden rounded-2xl border border-[#1f2b25] bg-[#050706] p-3 sm:p-6">
            {mediaFailed ? (
              <div className="flex flex-col items-center justify-center py-16 text-center px-4">
                {state.item.kind === 'video' ? (
                  <Film className="h-8 w-8 text-[#76887e]" aria-hidden="true" />
                ) : (
                  <ImageIcon className="h-8 w-8 text-[#76887e]" aria-hidden="true" />
                )}
                <p className="mt-3 text-sm font-medium text-[#f3f7f5]">
                  لا يدعم هذا المتصفح تشغيل ترميز الملف مباشرة
                </p>
                <a
                  href={state.item.downloadUrl}
                  download={state.item.originalName}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#10b981] px-4 py-2 text-xs font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    تحميل {formatFormatLabel(state.item.extension, state.item.mimeType)}
                  </span>
                </a>
              </div>
            ) : state.item.kind === 'image' ? (
              <img
                src={state.item.mediaUrl}
                alt={state.item.originalName}
                referrerPolicy="no-referrer"
                onError={() => setMediaFailed(true)}
                className="max-h-[74dvh] w-auto max-w-full rounded-lg object-contain"
              />
            ) : (
              <video
                src={state.item.mediaUrl}
                controls
                playsInline
                preload="metadata"
                onError={() => setMediaFailed(true)}
                className="max-h-[74dvh] w-full max-w-5xl rounded-lg bg-black"
              />
            )}
          </div>

          {/* Quiet metadata & optional owner-delete bar */}
          <div className="mt-5 flex flex-col gap-3 border-t border-[#1f2b25] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p
                className="truncate text-sm font-medium text-[#f3f7f5]"
                title={state.item.originalName}
              >
                {state.item.originalName}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[#76887e]">
                <span dir="ltr" className="font-mono">
                  {formatFormatLabel(state.item.extension, state.item.mimeType)}
                </span>
                <span aria-hidden="true">·</span>
                <span dir="ltr" className="font-mono tabular-nums">
                  {formatBytes(state.item.size)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  المشاهدات:{' '}
                  <span dir="ltr" className="font-mono tabular-nums text-[#9fb0a7]">
                    {formatViewRatio(state.item.currentViews, state.item.maxViews)}
                  </span>
                </span>
                <span aria-hidden="true">·</span>
                <span title={formatExactTimestamp(state.item.expiresAt)}>
                  {formatRemainingTime(state.item.expiresAt, nowMs)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-4 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setDeletePanelOpen((prev) => !prev);
                  setDeleteError(null);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#76887e] hover:text-red-300 transition-colors whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>حذف الملف الآن</span>
              </button>
            </div>
          </div>

          {/* Inline owner delete confirmation / token entry */}
          {deletePanelOpen && (
            <div className="mt-4 rounded-xl border border-red-500/30 bg-[#1a1112] p-4 sm:p-5">
              {ownerDeleteToken ? (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-medium text-[#f3f7f5]">
                      هل تريد حذف هذا الملف نهائياً؟
                    </p>
                    <p className="mt-0.5 text-xs text-[#9fb0a7]">
                      تحتفظ جلستك بمفتاح حذف المالك. لا يمكن التراجع عن هذا الإجراء.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void executeDelete(ownerDeleteToken)}
                      className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {deleting ? 'جارٍ الحذف…' : 'تأكيد الحذف'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setDeletePanelOpen(false)}
                      className="rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3.5 py-2 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleManualDeleteSubmit}
                  className="flex flex-col gap-3 sm:flex-row sm:items-end"
                >
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor="owner-delete-token"
                      className="block text-xs font-medium text-[#f3f7f5]"
                    >
                      أدخل مفتاح حذف المالك
                    </label>
                    <input
                      id="owner-delete-token"
                      type="password"
                      autoComplete="off"
                      dir="ltr"
                      placeholder="الصق مفتاح الحذف الذي ظهر عند رفع الملف"
                      value={manualToken}
                      onChange={(e) => setManualToken(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 font-mono text-xs text-[#f3f7f5] placeholder:font-sans placeholder:text-[#5c6d64] focus:border-[#10b981] focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="submit"
                      disabled={deleting || !manualToken.trim()}
                      className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {deleting ? 'جارٍ الحذف…' : 'حذف نهائي'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setDeletePanelOpen(false)}
                      className="rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3.5 py-2 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                    >
                      إلغاء
                    </button>
                  </div>
                </form>
              )}

              {deleteError && (
                <p role="alert" className="mt-2.5 flex items-center gap-1.5 text-xs text-red-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{deleteError}</span>
                </p>
              )}
            </div>
          )}
        </main>
      )}

      {/* Share QR Modal */}
      {qrOpen && state.status === 'ready' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="viewer-qr-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setQrOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#2d3f36] bg-[#111714] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4">
              <h2
                id="viewer-qr-title"
                className="font-display text-base font-semibold text-[#f3f7f5]"
              >
                مشاركة عبر رمز QR
              </h2>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="rounded-md p-1 text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors"
                aria-label="إغلاق"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 flex justify-center">
              <div className="rounded-xl bg-white p-3.5">
                <img
                  src={state.item.qrDataUrl || state.item.qrPngUrl}
                  alt={`رمز QR لـ ${state.item.originalName}`}
                  referrerPolicy="no-referrer"
                  className="h-52 w-52 block"
                />
              </div>
            </div>

            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                disabled={downloadingQr}
                onClick={() => void handleDownloadQr(state.item)}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#10b981] px-4 py-2 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{downloadingQr ? 'جارٍ التجهيز…' : 'تحميل رمز QR (PNG)'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyLink(state.item)}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-4 py-2 text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] transition-colors whitespace-nowrap"
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4 text-[#34d399]" aria-hidden="true" />
                    <span className="text-[#34d399]">تم نسخ الرابط</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>نسخ الرابط</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
