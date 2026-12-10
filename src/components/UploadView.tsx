import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import {
  AlertCircle,
  ArrowUpLeft,
  Film,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  QrCode,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_ALLOWED_VIEWS_CAP,
  MAX_FILE_SIZE_LABEL,
  SUPPORTED_FORMATS_LABEL,
  TIMED_EXPIRATION_OPTIONS,
  formatBytes,
  formatFormatLabel,
  formatRemainingTime,
  formatViewRatio,
  getCreatorId,
  validateMaxViewsText,
  validateMediaFile,
} from '../lib/media.ts';
import type { UploadedMediaItem } from '../lib/media.ts';

interface UploadViewProps {
  onUploadSuccess: (item: UploadedMediaItem) => void;
  sessionUploads: UploadedMediaItem[];
  onSelectSessionItem: (item: UploadedMediaItem) => void;
  onOpenViewer: (id: string) => void;
  onDeleteSessionItem: (id: string) => Promise<string | null>;
  notice?: string | null;
  onDismissNotice?: () => void;
}

interface ActiveUploadState {
  fileName: string;
  fileSize: number;
  kind: 'image' | 'video';
  previewUrl: string | null;
  loaded: number;
  total: number;
  percent: number;
  bytesPerSecond: number;
  stage: 'uploading' | 'processing';
}

export function UploadView({
  onUploadSuccess,
  sessionUploads,
  onSelectSessionItem,
  onOpenViewer,
  onDeleteSessionItem,
  notice,
  onDismissNotice,
}: UploadViewProps) {
  // Upload settings before generating QR
  const [neverExpire, setNeverExpire] = useState(true);
  const [timedExpiry, setTimedExpiry] = useState<'1h' | '24h' | '7d'>('24h');
  const [maxViewsInput, setMaxViewsInput] = useState('');

  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeUpload, setActiveUpload] = useState<ActiveUploadState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (sessionUploads.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [sessionUploads.length]);

  useEffect(() => {
    return () => {
      xhrRef.current?.abort();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const clearPreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  const startUpload = useCallback(
    (file: File) => {
      if (activeUpload) return;
      onDismissNotice?.();

      const { value: parsedMaxViews, error: maxViewsError } = validateMaxViewsText(maxViewsInput);
      if (maxViewsError) {
        setError(maxViewsError);
        return;
      }

      const validationError = validateMediaFile(file);
      if (validationError) {
        setError(validationError);
        return;
      }

      setError(null);
      clearPreviewUrl();

      const isImage = file.type.startsWith('image/');
      let localPreview: string | null = null;
      if (isImage) {
        localPreview = URL.createObjectURL(file);
        previewUrlRef.current = localPreview;
      }

      const startTime = performance.now();
      setActiveUpload({
        fileName: file.name,
        fileSize: file.size,
        kind: isImage ? 'image' : 'video',
        previewUrl: localPreview,
        loaded: 0,
        total: file.size,
        percent: 0,
        bytesPerSecond: 0,
        stage: 'uploading',
      });

      const formData = new FormData();
      formData.append('neverExpire', neverExpire ? 'true' : 'false');
      formData.append('expiresIn', neverExpire ? 'never' : timedExpiry);
      if (parsedMaxViews !== null) {
        formData.append('maxViews', String(parsedMaxViews));
      }
      formData.append('media', file);

      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;

      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable) return;
        const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.05);
        const speed = event.loaded / elapsedSec;
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        setActiveUpload((prev) =>
          prev
            ? {
                ...prev,
                loaded: event.loaded,
                total: event.total,
                percent: pct,
                bytesPerSecond: speed,
                stage: pct >= 100 ? 'processing' : 'uploading',
              }
            : null
        );
      });

      xhr.addEventListener('load', () => {
        xhrRef.current = null;
        clearPreviewUrl();

        let payload: unknown = null;
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {
          payload = null;
        }

        if (xhr.status >= 200 && xhr.status < 300 && payload && typeof payload === 'object') {
          setActiveUpload(null);
          onUploadSuccess(payload as UploadedMediaItem);
          return;
        }

        const serverMessage =
          payload &&
          typeof payload === 'object' &&
          'error' in payload &&
          typeof payload.error === 'string'
            ? payload.error
            : xhr.status === 413
              ? `يتجاوز الملف الحد الأقصى المسموح به (${MAX_FILE_SIZE_LABEL}).`
              : 'فشل رفع الملف. تأكد من أنه صورة أو فيديو مدعوم وحاول مرة أخرى.';

        setActiveUpload(null);
        setError(serverMessage);
      });

      xhr.addEventListener('error', () => {
        xhrRef.current = null;
        clearPreviewUrl();
        setActiveUpload(null);
        setError('تعذّر الاتصال بالخادم أثناء الرفع. تحقّق من الإنترنت وحاول مجدداً.');
      });

      xhr.addEventListener('abort', () => {
        xhrRef.current = null;
        clearPreviewUrl();
        setActiveUpload(null);
      });

      xhr.open('POST', '/api/upload');
      xhr.setRequestHeader('X-Creator-Id', getCreatorId());
      xhr.send(formData);
    },
    [activeUpload, clearPreviewUrl, maxViewsInput, neverExpire, onDismissNotice, onUploadSuccess, timedExpiry]
  );

  // Support pasting an image or video directly with Ctrl/Cmd+V
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (activeUpload) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const files = event.clipboardData?.files;
      if (files && files.length > 0 && files[0]) {
        event.preventDefault();
        startUpload(files[0]);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeUpload, startUpload]);

  const handleCancelUpload = () => {
    xhrRef.current?.abort();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    startUpload(selected);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (activeUpload) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = activeUpload ? 'none' : 'copy';
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (activeUpload) return;

    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    if (files.length > 1) {
      setError('يرجى إفلات صورة واحدة أو مقطع فيديو واحد في كل مرة.');
      return;
    }
    startUpload(files[0]);
  };

  const openFilePicker = () => {
    if (activeUpload) return;
    fileInputRef.current?.click();
  };

  const handleConfirmDelete = async (id: string) => {
    setDeletingId(id);
    const errMsg = await onDeleteSessionItem(id);
    setDeletingId(null);
    setConfirmDeleteId(null);
    if (errMsg) {
      setError(errMsg);
    }
  };

  const parsedMaxPreview = maxViewsInput.trim() ? Number(maxViewsInput.trim()) : null;
  const expirySummary = neverExpire
    ? 'يعمل للأبد'
    : TIMED_EXPIRATION_OPTIONS.find((o) => o.value === timedExpiry)?.label ?? '24 ساعة';

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-4 py-9 sm:px-8 sm:py-14">
      {/* Intro heading */}
      <div className="max-w-2xl">
        <h1 className="font-display text-[clamp(1.85rem,3.8vw,2.75rem)] font-semibold leading-[1.2] tracking-[-0.015em] text-[#f3f7f5] [text-wrap:balance]">
          شارك الصور والفيديو عبر رمز QR.
        </h1>
        <p className="mt-3 text-[15px] sm:text-base leading-relaxed text-[#9fb0a7] max-w-[54ch]">
          ارفع صورة أو مقطع فيديو واحد لتحصل فوراً على رابط عرض مباشر في المتصفح ورمز QR عالي الدقة قابل للتحميل، مع تحكم كامل بعدد المشاهدات والصلاحية.
        </p>
      </div>

      {/* Transient confirmation notice */}
      {notice && (
        <div
          role="status"
          className="mt-6 flex items-center justify-between gap-4 rounded-xl border border-[#10b981]/35 bg-[#10b981]/10 px-4 py-3 text-sm text-[#d1fae5]"
        >
          <span>{notice}</span>
          {onDismissNotice && (
            <button
              type="button"
              onClick={onDismissNotice}
              className="rounded-md p-1 text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors shrink-0"
              aria-label="إغلاق الإشعار"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {/* Pre-upload Settings Bar (Max Views + Never Expire / Duration) */}
      <section
        aria-label="إعدادات الرابط قبل الرفع"
        className="mt-7 rounded-xl border border-[#1f2b25] bg-[#111714] px-4 py-4 sm:px-5"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          {/* Maximum Allowed Views input */}
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <label
              htmlFor="max-views-input"
              className="text-xs sm:text-[13px] font-medium text-[#f3f7f5] whitespace-nowrap shrink-0"
            >
              الحد الأقصى للمشاهدات
            </label>
            <div className="relative flex items-center w-full sm:w-44">
              <input
                id="max-views-input"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_ALLOWED_VIEWS_CAP}
                step={1}
                disabled={Boolean(activeUpload)}
                value={maxViewsInput}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[^\d]/g, '');
                  setMaxViewsInput(cleaned);
                  if (error) setError(null);
                }}
                placeholder="بلا حد (∞)"
                dir="ltr"
                className="min-h-[38px] w-full rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-1.5 text-center font-mono text-xs sm:text-[13px] tabular-nums text-[#f3f7f5] placeholder:font-sans placeholder:text-[#76887e] focus:border-[#10b981] focus:outline-none disabled:opacity-50"
              />
              {maxViewsInput && !activeUpload && (
                <button
                  type="button"
                  onClick={() => setMaxViewsInput('')}
                  className="absolute start-2 rounded p-0.5 text-[#76887e] hover:text-[#f3f7f5] transition-colors"
                  aria-label="إلغاء الحد الأقصى للمشاهدات"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <span className="text-[11px] text-[#76887e] whitespace-nowrap">
              {parsedMaxPreview && parsedMaxPreview > 0
                ? `يتوقف بعد ${parsedMaxPreview} مشاهدة`
                : 'اختياري'}
            </span>
          </div>

          <div className="hidden h-6 w-px bg-[#1f2b25] md:block" aria-hidden="true" />

          {/* Never Expire / Unlimited toggle */}
          <div className="flex items-center justify-between gap-3 md:justify-end">
            <div className="flex items-center gap-2">
              <InfinityIcon
                className={`h-4 w-4 shrink-0 ${
                  neverExpire ? 'text-[#34d399]' : 'text-[#76887e]'
                }`}
                aria-hidden="true"
              />
              <span id="never-expire-label" className="text-xs sm:text-[13px] font-medium text-[#f3f7f5] whitespace-nowrap">
                يعمل للأبد / بدون انتهاء
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={neverExpire}
              aria-labelledby="never-expire-label"
              disabled={Boolean(activeUpload)}
              onClick={() => setNeverExpire((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                neverExpire
                  ? 'border-[#10b981] bg-[#10b981]'
                  : 'border-[#2d3f36] bg-[#0b0f0d]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-4 w-4 rounded-full transition-transform ${
                  neverExpire
                    ? '-translate-x-5 bg-[#04150e]'
                    : '-translate-x-1 bg-[#76887e]'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Timed expiration selector (shown when "Never Expire" is turned off) */}
        {!neverExpire && (
          <div className="mt-3.5 flex flex-col gap-2 border-t border-[#1f2b25] pt-3.5 sm:flex-row sm:items-center sm:justify-between">
            <span id="expiration-label" className="text-xs text-[#9fb0a7]">
              مدة صلاحية الرابط قبل الحذف التلقائي
            </span>
            <div
              role="radiogroup"
              aria-labelledby="expiration-label"
              className="inline-flex items-center gap-1 rounded-lg border border-[#1f2b25] bg-[#0b0f0d] p-1"
            >
              {TIMED_EXPIRATION_OPTIONS.map((option) => {
                const active = timedExpiry === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={Boolean(activeUpload)}
                    onClick={() => setTimedExpiry(option.value)}
                    className={`flex-1 sm:flex-none rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                      active
                        ? 'bg-[#10b981] text-[#04150e]'
                        : 'text-[#9fb0a7] hover:text-[#f3f7f5] hover:bg-[#161f1a]'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Primary Upload Dropzone */}
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative mt-3.5 rounded-2xl border transition-colors duration-150 ${
          isDragging
            ? 'border-solid border-[#10b981] bg-[#10b981]/[0.07]'
            : activeUpload
              ? 'border-solid border-[#2d3f36] bg-[#111714]'
              : 'border-dashed border-[#2d3f36] bg-[#111714] hover:border-[#10b981]/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*"
          onChange={handleFileChange}
          className="sr-only"
          aria-label="اختيار صورة أو مقطع فيديو للرفع"
          disabled={Boolean(activeUpload)}
        />

        {!activeUpload ? (
          <div
            role="button"
            tabIndex={0}
            onClick={openFilePicker}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openFilePicker();
              }
            }}
            className="flex min-h-[275px] sm:min-h-[305px] flex-col items-center justify-center px-6 py-11 text-center outline-none rounded-2xl focus-visible:ring-2 focus-visible:ring-[#34d399] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f0d]"
          >
            <div
              className={`flex h-12 w-12 items-center justify-center rounded-xl border transition-colors ${
                isDragging
                  ? 'border-[#10b981] bg-[#10b981]/15 text-[#34d399]'
                  : 'border-[#25332c] bg-[#0b0f0d] text-[#9fb0a7]'
              }`}
            >
              <Upload className="h-5 w-5" aria-hidden="true" />
            </div>

            <p className="mt-5 font-display text-lg sm:text-xl font-medium text-[#f3f7f5]">
              {isDragging ? 'أفلت الملف لبدء الرفع' : 'اسحب وأفلت صورة أو فيديو هنا'}
            </p>
            <p className="mt-1.5 text-sm text-[#9fb0a7]">
              أو اضغط للاختيار من جهازك، أو الصق مباشرة من الحافظة
            </p>

            <span className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#10b981] px-6 py-2.5 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors whitespace-nowrap">
              اختيار صورة أو فيديو
            </span>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs text-[#76887e]">
              <span dir="ltr" className="font-mono text-[11px]">
                {SUPPORTED_FORMATS_LABEL}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-[#9fb0a7]">الحد الأقصى {MAX_FILE_SIZE_LABEL}</span>
            </div>
          </div>
        ) : (
          <div className="flex min-h-[275px] sm:min-h-[305px] flex-col justify-center px-6 py-10 sm:px-10">
            <div className="mx-auto w-full max-w-lg">
              <div className="flex items-center gap-4">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#25332c] bg-[#0b0f0d]">
                  {activeUpload.previewUrl ? (
                    <img
                      src={activeUpload.previewUrl}
                      alt={activeUpload.fileName}
                      className="h-full w-full object-cover"
                    />
                  ) : activeUpload.kind === 'video' ? (
                    <Film className="h-5 w-5 text-[#34d399]" aria-hidden="true" />
                  ) : (
                    <ImageIcon className="h-5 w-5 text-[#34d399]" aria-hidden="true" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm sm:text-[15px] font-medium text-[#f3f7f5]">
                    {activeUpload.fileName}
                  </p>
                  <p className="mt-0.5 text-xs text-[#9fb0a7]">
                    {activeUpload.stage === 'processing' ? (
                      'جارٍ التحقق من سلامة الملف وتوليد رمز QR…'
                    ) : (
                      <span dir="ltr" className="inline-block font-mono tabular-nums">
                        {`${formatBytes(activeUpload.loaded)} / ${formatBytes(activeUpload.total)}${
                          activeUpload.bytesPerSecond > 0
                            ? ` · ${formatBytes(activeUpload.bytesPerSecond)}/s`
                            : ''
                        }`}
                      </span>
                    )}
                  </p>
                </div>

                <span dir="ltr" className="font-mono text-sm font-medium tabular-nums text-[#34d399] shrink-0">
                  {activeUpload.percent}%
                </span>
              </div>

              {/* Progress Track (compositor scaleX) */}
              <div
                role="progressbar"
                aria-valuenow={activeUpload.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="نسبة تقدّم الرفع"
                className="mt-5 h-2 w-full overflow-hidden rounded-full bg-[#1c2722]"
              >
                <div
                  className="h-full w-full origin-right rounded-full bg-[#10b981] transition-transform duration-150 ease-out"
                  style={{ transform: `scaleX(${Math.max(activeUpload.percent, 3) / 100})` }}
                />
              </div>

              <div className="mt-5 flex items-center justify-between gap-4 text-xs text-[#76887e]">
                <span>
                  {activeUpload.stage === 'processing'
                    ? 'لحظات ويكون جاهزاً'
                    : `${expirySummary} · ${
                        parsedMaxPreview ? `حد ${parsedMaxPreview} مشاهدة` : 'مشاهدات بلا حد'
                      }`}
                </span>
                <button
                  type="button"
                  onClick={handleCancelUpload}
                  className="font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                >
                  إلغاء الرفع
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Validation / Server Error Banner */}
      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start justify-between gap-3 rounded-xl border border-red-500/35 bg-[#241315] px-4 py-3 text-sm text-red-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="rounded-md p-1 text-red-300/80 hover:text-red-100 transition-colors shrink-0"
            aria-label="إغلاق رسالة الخطأ"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Quiet 3-column principles strip (unboxed, hairline divider) */}
      <div className="mt-11 grid grid-cols-1 gap-6 border-t border-[#1f2b25] pt-7 sm:grid-cols-3 sm:gap-8">
        <div>
          <h2 className="text-sm font-medium text-[#f3f7f5]">فحص صارم للوسائط فقط</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[#76887e]">
            يتم التحقق من نوع الملف والامتداد والتوقيع الفعلي للبيانات. تُرفض ملفات SVG وأي ملف غير وسائط فوراً.
          </p>
        </div>
        <div>
          <h2 className="text-sm font-medium text-[#f3f7f5]">تحكم مرن بالمشاهدات</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[#76887e]">
            حدّد عدداً أقصى للزوار أو اترك الكود يعمل للأبد، وعدّل الحد أو عطّل الرابط مؤقتاً في أي وقت.
          </p>
        </div>
        <div>
          <h2 className="text-sm font-medium text-[#f3f7f5]">خصوصية كاملة وحذف فوري</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[#76887e]">
            روابط عشوائية غير قابلة للتخمين بدون تسجيل دخول، وقائمة إدارة تعرض روابطك المنشأة فقط مع حذف فوري.
          </p>
        </div>
      </div>

      {/* Current-session uploads */}
      {sessionUploads.length > 0 && (
        <section
          className="mt-11 border-t border-[#1f2b25] pt-7"
          aria-label="ملفاتك المرفوعة في هذه الجلسة"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
            <h2 className="text-sm font-medium text-[#f3f7f5]">مرفوعات هذه الجلسة</h2>
            <span className="text-xs text-[#76887e]">
              تجد جميع روابطك الدائمة في قائمة إدارة الروابط والأكواد
            </span>
          </div>

          <ul className="mt-4 divide-y divide-[#1f2b25] border-y border-[#1f2b25]">
            {sessionUploads.map((item) => {
              const isConfirming = confirmDeleteId === item.id;
              const isDeleting = deletingId === item.id;
              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onSelectSessionItem(item)}
                      className="block max-w-full truncate text-right text-sm font-medium text-[#f3f7f5] hover:text-[#34d399] transition-colors"
                    >
                      {item.originalName}
                    </button>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[#76887e]">
                      <span dir="ltr" className="font-mono">
                        {formatFormatLabel(item.extension, item.mimeType)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr" className="font-mono tabular-nums">
                        {formatBytes(item.size)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr" className="font-mono tabular-nums text-[#9fb0a7]">
                        {formatViewRatio(item.currentViews, item.maxViews)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatRemainingTime(item.expiresAt, nowMs)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isConfirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectSessionItem(item)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[#1f2b25] px-2.5 py-1.5 text-xs font-medium text-[#f3f7f5] hover:border-[#2d3f36] hover:bg-[#161f1a] transition-colors whitespace-nowrap shrink-0"
                        >
                          <QrCode className="h-3.5 w-3.5 text-[#34d399]" aria-hidden="true" />
                          <span>الكود والرابط</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenViewer(item.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#1f2b25] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:border-[#2d3f36] hover:text-[#f3f7f5] transition-colors whitespace-nowrap shrink-0"
                        >
                          <span>عرض</span>
                          <ArrowUpLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="inline-flex items-center justify-center rounded-md border border-[#1f2b25] p-1.5 text-[#76887e] hover:border-red-500/40 hover:text-red-300 transition-colors shrink-0"
                          aria-label={`حذف ${item.originalName}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleConfirmDelete(item.id)}
                          className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {isDeleting ? 'جارٍ الحذف…' : 'تأكيد الحذف'}
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-md border border-[#2d3f36] px-2.5 py-1.5 text-xs font-medium text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap shrink-0"
                        >
                          إلغاء
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}
