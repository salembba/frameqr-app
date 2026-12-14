import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpLeft,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Film,
  Image as ImageIcon,
  QrCode,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  buildViewerUrl,
  copyToClipboard,
  downloadQrPng,
  downloadQrSvg,
  formatBytes,
  formatExactTimestamp,
  formatFormatLabel,
  formatRemainingTime,
  formatViewRatio,
} from '../lib/media.ts';
import type { UploadedMediaItem } from '../lib/media.ts';

interface ShareResultViewProps {
  item: UploadedMediaItem;
  onUploadAnother: () => void;
  onOpenViewer: (id: string) => void;
  onOpenManage: () => void;
  onCustomizeQr?: (url: string) => void;
  onDelete: (id: string, deleteToken: string) => Promise<string | null>;
}

export function ShareResultView({
  item,
  onUploadAnother,
  onOpenViewer,
  onOpenManage,
  onCustomizeQr,
  onDelete,
}: ShareResultViewProps) {
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [downloadingQr, setDownloadingQr] = useState(false);
  const [downloadingSvg, setDownloadingSvg] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [qrFailed, setQrFailed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const viewerUrl = buildViewerUrl(item);

  useEffect(() => {
    setMediaFailed(false);
    setQrFailed(false);
    setConfirmingDelete(false);
    setShowToken(false);
    setActionError(null);
  }, [item.id]);

  useEffect(() => {
    if (!item.expiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [item.expiresAt]);

  const handleCopyLink = async () => {
    const ok = await copyToClipboard(viewerUrl);
    if (!ok) {
      setActionError('تعذّر النسخ التلقائي. حدّد الرابط وانسخه يدوياً.');
      return;
    }
    setActionError(null);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleCopyToken = async () => {
    const ok = await copyToClipboard(item.deleteToken);
    if (!ok) {
      setActionError('تعذّر نسخ مفتاح الحذف تلقائياً. اضغط إظهار وانسخه يدوياً.');
      return;
    }
    setActionError(null);
    setCopiedToken(true);
    window.setTimeout(() => setCopiedToken(false), 2000);
  };

  const handleDownloadQr = async () => {
    if (downloadingQr) return;
    setDownloadingQr(true);
    setActionError(null);
    const ok = await downloadQrPng(item);
    setDownloadingQr(false);
    if (!ok) {
      setActionError('تعذّر تحميل صورة رمز QR حالياً. حاول مرة أخرى.');
    }
  };

  const handleDownloadSvg = async () => {
    if (downloadingSvg) return;
    setDownloadingSvg(true);
    setActionError(null);
    const ok = await downloadQrSvg(item);
    setDownloadingSvg(false);
    if (!ok) {
      setActionError('تعذّر تحميل ملف SVG لرمز QR حالياً. حاول مرة أخرى.');
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    setActionError(null);
    const err = await onDelete(item.id, item.deleteToken);
    if (err) {
      setDeleting(false);
      setActionError(err);
    }
  };

  const formatLabel = formatFormatLabel(item.extension, item.mimeType);
  const remainingLabel = formatRemainingTime(item.expiresAt, nowMs);

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-8 sm:py-12">
      {/* Top breadcrumb / status line */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <button
            type="button"
            onClick={onUploadAnother}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
          >
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span>رفع ملف آخر</span>
          </button>
          <h1 className="mt-2 font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-[#f3f7f5]">
            تم إنشاء الرابط ورمز QR
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#9fb0a7]">
          <span dir="ltr" className="font-mono">
            {formatLabel}
          </span>
          <span aria-hidden="true" className="text-[#4a5c52]">·</span>
          <span dir="ltr" className="font-mono tabular-nums">
            {formatBytes(item.size)}
          </span>
          <span aria-hidden="true" className="text-[#4a5c52]">·</span>
          <span>
            المشاهدات:{' '}
            <span dir="ltr" className="font-mono tabular-nums text-[#f3f7f5]">
              {formatViewRatio(item.currentViews, item.maxViews)}
            </span>
          </span>
          <span aria-hidden="true" className="text-[#4a5c52]">·</span>
          <span className="text-[#34d399]">{remainingLabel}</span>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="mt-5 flex items-center gap-2.5 rounded-xl border border-red-500/35 bg-[#241315] px-4 py-3 text-sm text-red-200"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Balanced 2-column split */}
      <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
        {/* Media preview column */}
        <section
          aria-label="معاينة الملف المرفوع"
          className="flex flex-col justify-between overflow-hidden rounded-2xl border border-[#1f2b25] bg-[#111714] lg:col-span-7"
        >
          <div className="flex min-h-[290px] sm:min-h-[400px] flex-1 items-center justify-center bg-[#060908] p-4 sm:p-6">
            {mediaFailed ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                {item.kind === 'video' ? (
                  <Film className="h-8 w-8 text-[#76887e]" aria-hidden="true" />
                ) : (
                  <ImageIcon className="h-8 w-8 text-[#76887e]" aria-hidden="true" />
                )}
                <p className="mt-3 text-sm font-medium text-[#f3f7f5]">
                  المعاينة غير متاحة في هذا المتصفح
                </p>
                <p className="mt-1 text-xs text-[#76887e]">
                  تم رفع ملفك بنجاح. يمكنك فتح صفحة العرض أو تحميله مباشرة.
                </p>
              </div>
            ) : item.kind === 'image' ? (
              <img
                src={item.mediaUrl}
                alt={item.originalName}
                referrerPolicy="no-referrer"
                onError={() => setMediaFailed(true)}
                className="max-h-[460px] w-auto max-w-full rounded-lg object-contain"
              />
            ) : (
              <video
                src={item.mediaUrl}
                controls
                playsInline
                preload="metadata"
                onError={() => setMediaFailed(true)}
                className="max-h-[460px] w-full rounded-lg bg-black"
              />
            )}
          </div>

          <div className="flex flex-col gap-3 border-t border-[#1f2b25] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-[#f3f7f5]" title={item.originalName}>
                {item.originalName}
              </p>
              <p className="mt-0.5 text-xs text-[#76887e]">
                {item.expiresAt
                  ? `الحذف التلقائي: ${formatExactTimestamp(item.expiresAt)}`
                  : 'يبقى نشطاً دائماً ما لم يتم تعطيله أو اكتمال المشاهدات'}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <a
                href={item.downloadUrl}
                download={item.originalName}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3f36] px-3 py-2 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] hover:border-[#3d5549] transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>تحميل الملف</span>
              </a>
              <a
                href={item.viewerPath}
                onClick={(e) => {
                  e.preventDefault();
                  onOpenViewer(item.id);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#161f1a] px-3 py-2 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
              >
                <span>فتح العرض</span>
                <ArrowUpLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
        </section>

        {/* QR code, link copy & privacy controls */}
        <section
          aria-label="رمز QR وأدوات المشاركة والتحكم"
          className="flex flex-col justify-between rounded-2xl border border-[#1f2b25] bg-[#111714] p-6 lg:col-span-5"
        >
          {/* High-contrast QR */}
          <div className="flex flex-col items-center">
            <div className="rounded-xl bg-white p-3.5">
              {!qrFailed ? (
                <img
                  src={item.qrDataUrl || item.qrPngUrl}
                  alt={`رمز QR لرابط ${viewerUrl}`}
                  referrerPolicy="no-referrer"
                  onError={() => setQrFailed(true)}
                  className="h-48 w-48 sm:h-52 sm:w-52 block"
                />
              ) : (
                <div className="flex h-48 w-48 sm:h-52 sm:w-52 items-center justify-center text-center text-xs text-[#0b0f0d] p-4">
                  تعذّر عرض المعاينة — استخدم زر تحميل رمز QR أدناه.
                </div>
              )}
            </div>
            <p className="mt-3 text-xs text-[#76887e]">
              امسح الرمز بالكاميرا للفتح المباشر في أي هاتف
            </p>
          </div>

          {/* Primary QR download + Link copy */}
          <div className="mt-6 space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={downloadingQr}
                onClick={() => void handleDownloadQr()}
                className="col-span-2 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#10b981] px-4 py-2.5 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{downloadingQr ? 'جارٍ التجهيز…' : 'تحميل QR (PNG)'}</span>
              </button>

              <button
                type="button"
                disabled={downloadingSvg}
                onClick={() => void handleDownloadSvg()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2.5 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <FileCode2 className="h-4 w-4" aria-hidden="true" />
                <span>{downloadingSvg ? '…' : 'SVG'}</span>
              </button>
            </div>

            {onCustomizeQr && (
              <button
                type="button"
                onClick={() => onCustomizeQr(viewerUrl)}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-[#2d3f36] bg-[#161f1a] px-4 py-2 text-xs font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap"
              >
                <QrCode className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
                <span>تخصيص الكود بالألوان والشارات</span>
              </button>
            )}

            <div>
              <label htmlFor="share-link-input" className="sr-only">
                رابط المشاركة المباشر
              </label>
              <div className="flex items-stretch overflow-hidden rounded-lg border border-[#2d3f36] bg-[#0b0f0d]">
                <input
                  id="share-link-input"
                  type="text"
                  readOnly
                  dir="ltr"
                  value={viewerUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 bg-transparent px-3 py-2.5 font-mono text-xs text-[#f3f7f5] outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex items-center gap-1.5 border-s border-[#2d3f36] bg-[#161f1a] px-3.5 py-2.5 text-xs font-medium text-[#f3f7f5] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedLink ? (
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
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenManage}
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-4 py-2 text-xs font-medium text-[#9fb0a7] hover:border-[#10b981] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>التحكم بالرابط في إدارة الروابط والأكواد</span>
            </button>
          </div>

          {/* Owner Privacy & Deletion Control */}
          <div className="mt-6 border-t border-[#1f2b25] pt-5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[#9fb0a7] font-medium">مفتاح الحذف المباشر</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowToken((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[#76887e] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                >
                  {showToken ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>إخفاء</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>إظهار</span>
                    </>
                  )}
                </button>
                <span aria-hidden="true" className="text-[#2d3f36]">·</span>
                <button
                  type="button"
                  onClick={() => void handleCopyToken()}
                  className="text-[#76887e] hover:text-[#34d399] transition-colors whitespace-nowrap"
                >
                  {copiedToken ? 'تم النسخ' : 'نسخ'}
                </button>
              </div>
            </div>
            <p dir="ltr" className="mt-1.5 truncate text-left font-mono text-[11px] text-[#76887e]">
              {showToken ? item.deleteToken : '••••••••••••••••••••••••••••••••'}
            </p>
            <p className="mt-1 text-[11px] text-[#76887e]">
              احتفظ بهذا المفتاح لحذف الملف لاحقاً من أي جهاز دون الدخول للوحة الإدارة.
            </p>

            <div className="mt-4">
              {!confirmingDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(true)}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-red-500/30 bg-red-500/[0.06] px-4 py-2 text-xs font-medium text-red-300 hover:border-red-500/55 hover:bg-red-500/[0.12] transition-colors whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>حذف الملف الآن</span>
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-red-200">
                    هل تريد حذف الملف نهائياً وإلغاء عمل رمز QR الخاص به؟
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleConfirmDelete()}
                      className="min-h-[40px] rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white hover:bg-red-500 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {deleting ? 'جارٍ الحذف…' : 'تأكيد الحذف'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmingDelete(false)}
                      className="min-h-[40px] rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
