import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Link2,
  RotateCcw,
  Share2,
  X,
} from 'lucide-react';
import { copyToClipboard } from '../lib/media.ts';
import { PLATFORMS, detectPlatformFromUrl, getPlatformSpec } from '../lib/platforms.ts';
import type { PlatformSpec } from '../lib/platforms.ts';
import {
  BACKGROUND_SWATCHES,
  DEFAULT_QR_STYLE,
  FOREGROUND_SWATCHES,
  GENERIC_BADGES,
  analyzeQrContrast,
  buildStyledQrSvg,
  downloadBlob,
  normalizeAndValidateWebsiteUrl,
  normalizeHexColor,
  renderStyledQrPngBlob,
} from '../lib/qrRenderer.ts';
import type { QrEyeStyle, QrModuleStyle, QrStyleOptions } from '../lib/qrRenderer.ts';
import {
  buildStatelessQrShareUrl,
  deleteVaultQr,
  deriveDefaultTitle,
  encodeQrHashToken,
  listVaultQrs,
  sanitizeQrStyle,
  saveQrToVault,
} from '../lib/qrVault.ts';
import type { VaultQrRecord } from '../lib/qrVault.ts';
import { SavedQrsDrawer } from './SavedQrsDrawer.tsx';

interface WebsiteQrViewProps {
  initialUrl?: string;
  initialTitle?: string;
  initialStyle?: QrStyleOptions;
  savedQrId?: string;
  restoredFromHash?: boolean;
}

const MODULE_STYLES: readonly { value: QrModuleStyle; label: string }[] = [
  { value: 'square', label: 'مربّع' },
  { value: 'rounded', label: 'دائري الحواف' },
  { value: 'dots', label: 'نقاط' },
];

const EYE_STYLES: readonly { value: QrEyeStyle; label: string }[] = [
  { value: 'square', label: 'مربّع' },
  { value: 'rounded', label: 'دائري الحواف' },
  { value: 'dots', label: 'دائري' },
];

function PlatformSvgIcon({
  platform,
  gradPrefix = 'ui',
}: {
  platform: PlatformSpec;
  gradPrefix?: string;
}) {
  const bg = platform.bgShape;
  const gradId = `${gradPrefix}-platform-grad-${platform.id}`;
  const fill = bg.gradientStops ? `url(#${gradId})` : bg.fill || '#000000';

  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      {bg.gradientStops && (
        <defs>
          <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
            {bg.gradientStops.map((stop) => (
              <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        </defs>
      )}

      {bg.kind === 'circle' ? (
        <circle cx={bg.cx ?? 12} cy={bg.cy ?? 12} r={bg.r ?? 11} fill={fill} />
      ) : (
        <rect
          x={bg.x ?? 1}
          y={bg.y ?? 1}
          width={bg.width ?? 22}
          height={bg.height ?? 22}
          rx={bg.rx ?? 5}
          fill={fill}
          stroke={bg.uiBorder}
          strokeWidth={bg.uiBorder ? 1 : undefined}
        />
      )}

      {platform.layers.map((layer, index) => {
        if (layer.kind === 'path' && layer.d) {
          return (
            <path
              key={index}
              d={layer.d}
              fill={layer.fill ?? 'none'}
              stroke={layer.stroke}
              strokeWidth={layer.strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        }
        if (layer.kind === 'rect') {
          return (
            <rect
              key={index}
              x={layer.x ?? 0}
              y={layer.y ?? 0}
              width={layer.width ?? 0}
              height={layer.height ?? 0}
              rx={layer.rx ?? 0}
              fill={layer.fill ?? 'none'}
              stroke={layer.stroke}
              strokeWidth={layer.strokeWidth}
            />
          );
        }
        if (layer.kind === 'circle') {
          return (
            <circle
              key={index}
              cx={layer.cx ?? 12}
              cy={layer.cy ?? 12}
              r={layer.r ?? 1}
              fill={layer.fill ?? 'none'}
              stroke={layer.stroke}
              strokeWidth={layer.strokeWidth}
            />
          );
        }
        return null;
      })}
    </svg>
  );
}

export function WebsiteQrView({
  initialUrl = '',
  initialTitle = '',
  initialStyle,
  savedQrId,
  restoredFromHash = false,
}: WebsiteQrViewProps) {
  const [urlInput, setUrlInput] = useState(initialUrl || 'https://example.com');
  const [titleInput, setTitleInput] = useState(initialTitle);
  const [style, setStyle] = useState<QrStyleOptions>(() =>
    initialStyle ? sanitizeQrStyle(initialStyle) : DEFAULT_QR_STYLE
  );
  const [activeVaultId, setActiveVaultId] = useState<string | undefined>(undefined);
  const [downloadingPng, setDownloadingPng] = useState(false);
  const [copiedSvg, setCopiedSvg] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedLoadError, setSavedLoadError] = useState<string | null>(null);

  const [vaultItems, setVaultItems] = useState<VaultQrRecord[]>([]);
  const [loadingVault, setLoadingVault] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const urlCheck = useMemo(() => normalizeAndValidateWebsiteUrl(urlInput), [urlInput]);
  const detectedPlatform = useMemo(
    () => detectPlatformFromUrl(urlCheck.url),
    [urlCheck.url]
  );
  const contrast = useMemo(
    () => analyzeQrContrast(style.fgColor, style.bgColor),
    [style.fgColor, style.bgColor]
  );

  const svgMarkup = useMemo(() => {
    if (!urlCheck.url) return null;
    try {
      return buildStyledQrSvg(urlCheck.url, style);
    } catch {
      return null;
    }
  }, [style, urlCheck.url]);

  const svgDataUri = useMemo(() => {
    if (!svgMarkup) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  }, [svgMarkup]);

  const statelessShareUrl = useMemo(() => {
    if (!urlCheck.url) return '';
    return buildStatelessQrShareUrl({
      targetUrl: urlCheck.url,
      title: titleInput,
      styleConfig: style,
    });
  }, [style, titleInput, urlCheck.url]);

  const refreshVault = useCallback(async () => {
    setLoadingVault(true);
    try {
      const items = await listVaultQrs();
      setVaultItems(items);
    } finally {
      setLoadingVault(false);
    }
  }, []);

  useEffect(() => {
    void refreshVault();
  }, [refreshVault]);

  useEffect(() => {
    if (!savedQrId) return;
    const qrId = savedQrId;
    let mounted = true;
    async function loadSaved() {
      try {
        const res = await fetch(`/api/qr/${encodeURIComponent(qrId)}`, { cache: 'no-store' });
        const data = (await res.json().catch(() => null)) as {
          title?: string;
          targetUrl?: string;
          styleConfig?: QrStyleOptions;
          error?: string;
        } | null;
        if (!mounted) return;
        if (!res.ok || !data?.targetUrl) {
          setSavedLoadError(data?.error || 'تعذّر تحميل رمز QR المحفوظ.');
          return;
        }
        setUrlInput(data.targetUrl);
        if (data.title) {
          setTitleInput(data.title);
        }
        if (data.styleConfig && typeof data.styleConfig === 'object') {
          setStyle(sanitizeQrStyle(data.styleConfig));
        }
      } catch {
        if (mounted) setSavedLoadError('تعذّر الاتصال بالخادم.');
      }
    }
    void loadSaved();
    return () => {
      mounted = false;
    };
  }, [savedQrId]);

  const syncUrlHashSilently = useCallback(
    (targetUrl: string, title: string, qrStyle: QrStyleOptions) => {
      if (typeof window === 'undefined') return;
      if (window.location.pathname === '/website-qr' || window.location.hash.includes('q=')) {
        const token = encodeQrHashToken({ targetUrl, title, styleConfig: qrStyle });
        const nextHash = `#q=${token}`;
        if (window.location.hash !== nextHash) {
          window.history.replaceState(null, '', `${window.location.pathname}${nextHash}`);
        }
      }
    },
    []
  );

  // Keep URL hash synced silently when editing on /website-qr or when restored from #q=
  useEffect(() => {
    if (!urlCheck.url) return;
    const timer = window.setTimeout(() => {
      syncUrlHashSilently(urlCheck.url!, titleInput, style);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [style, syncUrlHashSilently, titleInput, urlCheck.url]);

  const persistQuietlyToVault = useCallback(async () => {
    if (!urlCheck.url) return null;
    const saved = await saveQrToVault({
      id: activeVaultId,
      title: deriveDefaultTitle(urlCheck.url, titleInput),
      targetUrl: urlCheck.url,
      qrStyleConfig: style,
      thumbnailDataUrl: svgDataUri || undefined,
    });
    setActiveVaultId(saved.id);
    setVaultItems((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
    return saved;
  }, [activeVaultId, style, svgDataUri, titleInput, urlCheck.url]);

  const handleSaveQr = async () => {
    if (!urlCheck.url || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await persistQuietlyToVault();
      syncUrlHashSilently(urlCheck.url, titleInput, style);
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 2600);
    } catch (err) {
      setSaveError((err as Error).message || 'تعذّر حفظ رمز QR في الخزنة المحلية.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyShareLink = async () => {
    if (!urlCheck.url || !statelessShareUrl) return;
    syncUrlHashSilently(urlCheck.url, titleInput, style);
    const ok = await copyToClipboard(statelessShareUrl);
    if (ok) {
      setCopiedShareLink(true);
      window.setTimeout(() => setCopiedShareLink(false), 2200);
    }
  };

  const handleSelectDestination = (platform: PlatformSpec) => {
    setExportError(null);
    setActiveVaultId(undefined);
    const trimmed = urlInput.trim();
    const isPresetOrDefault =
      !trimmed ||
      trimmed === 'https://example.com' ||
      PLATFORMS.some((p) => p.defaultUrl === trimmed);

    if (isPresetOrDefault || detectedPlatform !== platform.id) {
      setUrlInput(platform.defaultUrl);
    }
    setStyle((prev) => ({ ...prev, badge: platform.id }));
  };

  const handleDownloadPng = async () => {
    if (!urlCheck.url || downloadingPng) return;
    setDownloadingPng(true);
    setExportError(null);
    try {
      const pngBlob = await renderStyledQrPngBlob(urlCheck.url, style, 1024);
      downloadBlob(pngBlob, 'frameqr-website.png');
      void persistQuietlyToVault().catch(() => undefined);
    } catch {
      setExportError('تعذّر تصدير ملف PNG حالياً. جرّب تحميل نسخة SVG أو المحاولة مجدداً.');
    } finally {
      setDownloadingPng(false);
    }
  };

  const handleDownloadSvg = () => {
    if (!svgMarkup) return;
    setExportError(null);
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(blob, 'frameqr-website.svg');
    void persistQuietlyToVault().catch(() => undefined);
  };

  const handleCopySvg = async () => {
    if (!svgMarkup) return;
    const ok = await copyToClipboard(svgMarkup);
    if (ok) {
      setCopiedSvg(true);
      window.setTimeout(() => setCopiedSvg(false), 2000);
    }
  };

  const handleCopyUrl = async () => {
    if (!urlCheck.url) return;
    const ok = await copyToClipboard(urlCheck.url);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    }
  };

  const handleSwapColors = () => {
    setStyle((prev) => ({
      ...prev,
      fgColor: prev.bgColor,
      bgColor: prev.fgColor,
    }));
  };

  const handleResetStyle = () => {
    setStyle(DEFAULT_QR_STYLE);
    setActiveVaultId(undefined);
    setExportError(null);
  };

  const handleReloadVaultItem = (item: VaultQrRecord) => {
    setUrlInput(item.targetUrl);
    setTitleInput(item.title);
    setStyle(sanitizeQrStyle(item.qrStyleConfig));
    setActiveVaultId(item.id);
    setSaveError(null);
    setExportError(null);
    syncUrlHashSilently(item.targetUrl, item.title, item.qrStyleConfig);
    setDrawerOpen(false);
  };

  const handleDeleteVaultItem = async (id: string) => {
    await deleteVaultQr(id);
    setVaultItems((prev) => prev.filter((item) => item.id !== id));
    if (activeVaultId === id) {
      setActiveVaultId(undefined);
    }
  };

  const hasContrastWarning = contrast.isLowContrast || contrast.isInverted;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-8 sm:py-12">
      {/* Page Heading + Saved Vault Drawer Trigger */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <h1 className="font-display text-2xl sm:text-[2rem] font-semibold leading-tight tracking-tight text-[#f3f7f5] [text-wrap:balance]">
            مولّد رموز QR للروابط والمواقع
          </h1>
          <p className="mt-2.5 text-sm sm:text-[15px] leading-relaxed text-[#9fb0a7] max-w-[58ch]">
            أدخل رابط موقع أو اختر منصة وخصّص الألوان والوحدات والشارة الوسطية، ثم احفظه محلياً أو شاركه عبر الرابط الدائم بين الأجهزة.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex min-h-[40px] w-fit items-center gap-2 rounded-lg border border-[#2d3f36] bg-[#111714] px-3.5 py-2 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors whitespace-nowrap shrink-0"
        >
          <FolderOpen className="h-4 w-4 text-[#10b981]" aria-hidden="true" />
          <span>المحفوظات</span>
          <span
            dir="ltr"
            className="font-mono text-xs tabular-nums text-[#9fb0a7]"
          >
            ({vaultItems.length})
          </span>
        </button>
      </div>

      {restoredFromHash && (
        <div
          role="status"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#10b981]/35 bg-[#10b981]/[0.07] px-4 py-2.5 text-xs text-[#d1fae5]"
        >
          <span>تمت استعادة تصميم رمز QR والرابط تلقائياً من رابط المشاركة.</span>
          <button
            type="button"
            onClick={() => void handleSaveQr()}
            className="font-semibold text-[#34d399] hover:underline whitespace-nowrap"
          >
            حفظ في محفوظات هذا الجهاز
          </button>
        </div>
      )}

      {/* Balanced 2-Column Workspace */}
      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Controls Column */}
        <section
          aria-label="إعدادات وتخصيص رمز QR"
          className="space-y-6 rounded-2xl border border-[#1f2b25] bg-[#111714] p-5 sm:p-6 lg:col-span-7"
        >
          {/* 1. Website URL Input + Platform Destination Selector */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="website-url-input" className="text-xs sm:text-sm font-medium text-[#f3f7f5]">
                رابط الموقع أو الوجهة
              </label>
              {urlCheck.url && (
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#9fb0a7] hover:text-[#34d399] transition-colors whitespace-nowrap"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3 w-3 text-[#34d399]" aria-hidden="true" />
                      <span className="text-[#34d399]">تم نسخ الرابط</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>نسخ الرابط</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="relative mt-2 flex items-center">
              <Link2
                className="pointer-events-none absolute start-3.5 h-4 w-4 text-[#76887e]"
                aria-hidden="true"
              />
              <input
                id="website-url-input"
                type="url"
                dir="ltr"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  setExportError(null);
                }}
                placeholder="https://example.com"
                className="min-h-[44px] w-full rounded-xl border border-[#2d3f36] bg-[#0b0f0d] ps-10 pe-10 py-2.5 text-left font-mono text-xs sm:text-sm text-[#f3f7f5] placeholder:text-[#5c6d64] focus:border-[#10b981] focus:outline-none"
              />
              {urlInput && (
                <button
                  type="button"
                  onClick={() => setUrlInput('')}
                  className="absolute end-3 rounded-md p-1 text-[#76887e] hover:text-[#f3f7f5] transition-colors"
                  aria-label="مسح الرابط"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Platform Destination Selectors */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[#76887e] ms-1">وجهات سريعة:</span>
              {PLATFORMS.map((platform) => {
                const active = detectedPlatform === platform.id;
                return (
                  <button
                    key={platform.id}
                    type="button"
                    onClick={() => handleSelectDestination(platform)}
                    dir="ltr"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-[#10b981] bg-[#10b981]/15 text-[#34d399]'
                        : 'border-[#25332c] bg-[#0b0f0d] text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5]'
                    }`}
                  >
                    <PlatformSvgIcon platform={platform} gradPrefix="dest" />
                    <span>{platform.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Optional QR Title */}
            <div className="mt-3">
              <label htmlFor="website-title-input" className="block text-xs font-medium text-[#9fb0a7]">
                عنوان الرمز (اختياري)
              </label>
              <input
                id="website-title-input"
                type="text"
                maxLength={120}
                value={titleInput}
                onChange={(e) => {
                  setTitleInput(e.target.value);
                  setActiveVaultId(undefined);
                }}
                placeholder="مثال: صفحتي الرسمية أو رابط المتجر"
                className="mt-1.5 min-h-[40px] w-full rounded-xl border border-[#25332c] bg-[#0b0f0d] px-3.5 py-2 text-xs sm:text-sm text-[#f3f7f5] placeholder:text-[#5c6d64] focus:border-[#10b981] focus:outline-none"
              />
            </div>

            {urlCheck.error && (
              <p role="alert" className="mt-2 text-xs text-red-300">
                {urlCheck.error}
              </p>
            )}
          </div>

          {/* 2. Center Badge Selector (Generic + Clean Geometric Platform Badges) */}
          <div className="border-t border-[#1f2b25] pt-5">
            <div className="flex items-center justify-between gap-2">
              <span id="badge-selector-label" className="text-xs sm:text-sm font-medium text-[#f3f7f5]">
                الشارة الوسطية داخل الرمز
              </span>
              <span className="text-[11px] text-[#76887e]">تصحيح أخطاء H</span>
            </div>

            <div
              role="radiogroup"
              aria-labelledby="badge-selector-label"
              className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-5"
            >
              {GENERIC_BADGES.map((badge) => {
                const active = style.badge === badge.id;
                const platform = getPlatformSpec(badge.id);
                return (
                  <button
                    key={badge.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setStyle((prev) => ({ ...prev, badge: badge.id }))}
                    dir={platform ? 'ltr' : undefined}
                    className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-[#10b981] bg-[#10b981] text-[#04150e]'
                        : 'border-[#25332c] bg-[#0b0f0d] text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5]'
                    }`}
                  >
                    {platform && <PlatformSvgIcon platform={platform} gradPrefix="badge" />}
                    <span>{badge.label}</span>
                  </button>
                );
              })}
            </div>

            {style.badge === 'custom' && (
              <div className="mt-3">
                <label htmlFor="custom-badge-input" className="sr-only">
                  نص الشارة المختصر
                </label>
                <input
                  id="custom-badge-input"
                  type="text"
                  maxLength={14}
                  value={style.customBadgeText || ''}
                  onChange={(e) =>
                    setStyle((prev) => ({ ...prev, customBadgeText: e.target.value }))
                  }
                  placeholder="أدخل نصاً قصيراً (مثل: امسح هنا)"
                  className="min-h-[40px] w-full rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs sm:text-sm text-[#f3f7f5] placeholder:text-[#5c6d64] focus:border-[#10b981] focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* 3. Module & Eye Geometry */}
          <div className="grid grid-cols-1 gap-5 border-t border-[#1f2b25] pt-5 sm:grid-cols-2">
            <div>
              <span id="module-style-label" className="block text-xs sm:text-sm font-medium text-[#f3f7f5]">
                نمط الوحدات (Modules)
              </span>
              <div
                role="radiogroup"
                aria-labelledby="module-style-label"
                className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg border border-[#1f2b25] bg-[#0b0f0d] p-1"
              >
                {MODULE_STYLES.map((opt) => {
                  const active = style.moduleStyle === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setStyle((prev) => ({ ...prev, moduleStyle: opt.value }))}
                      className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#10b981] text-[#04150e]'
                          : 'text-[#9fb0a7] hover:text-[#f3f7f5]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span id="eye-style-label" className="block text-xs sm:text-sm font-medium text-[#f3f7f5]">
                نمط الزوايا (Eyes)
              </span>
              <div
                role="radiogroup"
                aria-labelledby="eye-style-label"
                className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg border border-[#1f2b25] bg-[#0b0f0d] p-1"
              >
                {EYE_STYLES.map((opt) => {
                  const active = style.eyeStyle === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setStyle((prev) => ({ ...prev, eyeStyle: opt.value }))}
                      className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#10b981] text-[#04150e]'
                          : 'text-[#9fb0a7] hover:text-[#f3f7f5]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 4. Colors & Contrast Guard */}
          <div className="border-t border-[#1f2b25] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs sm:text-sm font-medium text-[#f3f7f5]">
                الألوان والتباين
              </span>
              <div className="flex items-center gap-3">
                <span
                  dir="ltr"
                  className={`font-mono text-xs tabular-nums ${
                    hasContrastWarning ? 'text-amber-300' : 'text-[#34d399]'
                  }`}
                >
                  {contrast.ratio.toFixed(1)}:1
                </span>
                <button
                  type="button"
                  onClick={handleSwapColors}
                  className="inline-flex items-center gap-1 text-xs text-[#9fb0a7] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>تبديل</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetStyle}
                  className="inline-flex items-center gap-1 text-xs text-[#76887e] hover:text-[#f3f7f5] transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>افتراضي</span>
                </button>
              </div>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Foreground color */}
              <div className="rounded-xl border border-[#1f2b25] bg-[#0b0f0d] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="qr-fg-color" className="text-xs font-medium text-[#9fb0a7]">
                    لون الرمز
                  </label>
                  <span dir="ltr" className="font-mono text-xs text-[#f3f7f5]">
                    {style.fgColor}
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {FOREGROUND_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setStyle((prev) => ({ ...prev, fgColor: hex }))}
                      aria-label={`اختيار لون الرمز ${hex}`}
                      className={`h-6 w-6 rounded-md border transition-transform hover:scale-105 ${
                        style.fgColor === hex
                          ? 'border-[#10b981] ring-2 ring-[#10b981]/50'
                          : 'border-[#2d3f36]'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <input
                    id="qr-fg-color"
                    type="color"
                    value={normalizeHexColor(style.fgColor, '#0b0f0d')}
                    onChange={(e) =>
                      setStyle((prev) => ({ ...prev, fgColor: e.target.value.toLowerCase() }))
                    }
                    className="h-6 w-8 cursor-pointer rounded border border-[#2d3f36] bg-transparent p-0"
                    aria-label="مختار لون الرمز المخصص"
                  />
                </div>
              </div>

              {/* Background / Frame color */}
              <div className="rounded-xl border border-[#1f2b25] bg-[#0b0f0d] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="qr-bg-color" className="text-xs font-medium text-[#9fb0a7]">
                    لون الخلفية والإطار
                  </label>
                  <span dir="ltr" className="font-mono text-xs text-[#f3f7f5]">
                    {style.bgColor}
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {BACKGROUND_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setStyle((prev) => ({ ...prev, bgColor: hex }))}
                      aria-label={`اختيار لون الخلفية ${hex}`}
                      className={`h-6 w-6 rounded-md border transition-transform hover:scale-105 ${
                        style.bgColor === hex
                          ? 'border-[#10b981] ring-2 ring-[#10b981]/50'
                          : 'border-[#2d3f36]'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <input
                    id="qr-bg-color"
                    type="color"
                    value={normalizeHexColor(style.bgColor, '#ffffff')}
                    onChange={(e) =>
                      setStyle((prev) => ({ ...prev, bgColor: e.target.value.toLowerCase() }))
                    }
                    className="h-6 w-8 cursor-pointer rounded border border-[#2d3f36] bg-transparent p-0"
                    aria-label="مختار لون الخلفية المخصص"
                  />
                </div>
              </div>
            </div>

            {hasContrastWarning && (
              <div
                role="status"
                className="mt-3.5 flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                <span>
                  {contrast.isLowContrast
                    ? `تحذير تباين منخفض (${contrast.ratio.toFixed(1)}:1): قد يصعب على بعض الكاميرات مسح الرمز. يُنصح بتباين 4.5:1 فأعلى.`
                    : 'ملاحظة: لون الرمز أفتح من لون الخلفية. الكاميرات الحديثة تقرأه غالباً، لكن الرمز الداكن على خلفية فاتحة يضمن أسرع مسح.'}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Live QR Preview & Download Column */}
        <section
          aria-label="معاينة وتحميل رمز QR"
          className="flex flex-col justify-between rounded-2xl border border-[#1f2b25] bg-[#111714] p-6 lg:col-span-5"
        >
          <div className="flex flex-col items-center">
            <div
              className="flex aspect-square w-full max-w-[280px] items-center justify-center overflow-hidden rounded-2xl border border-[#25332c] p-3"
              style={{ backgroundColor: style.bgColor }}
            >
              {svgDataUri ? (
                <img
                  src={svgDataUri}
                  alt={`رمز QR لـ ${urlCheck.url}`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full block object-contain"
                />
              ) : (
                <div className="px-4 text-center text-xs text-[#76887e]">
                  أدخل رابط موقع صالحاً في الحقل المجاور لمعاينة رمز QR فوراً.
                </div>
              )}
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-x-2 text-xs text-[#76887e]">
              <span>تصحيح أخطاء H</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="font-mono text-[11px]">
                1024×1024 PNG / SVG
              </span>
            </div>
          </div>

          {exportError && (
            <p role="alert" className="mt-4 text-center text-xs text-red-300">
              {exportError}
            </p>
          )}

          {savedLoadError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-red-500/35 bg-[#241315] p-3 text-xs text-red-200"
            >
              {savedLoadError}
            </div>
          )}

          <div className="mt-6 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!urlCheck.url || saving}
                onClick={() => void handleSaveQr()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#10b981] bg-[#10b981]/15 px-3 py-2.5 text-xs sm:text-sm font-semibold text-[#34d399] hover:bg-[#10b981]/25 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {savedToast ? (
                  <>
                    <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
                    <span>تم الحفظ</span>
                  </>
                ) : (
                  <>
                    <Bookmark className="h-4 w-4" aria-hidden="true" />
                    <span>{saving ? 'جارٍ الحفظ…' : 'حفظ رمز QR'}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={!urlCheck.url}
                onClick={() => void handleCopyShareLink()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2.5 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {copiedShareLink ? (
                  <>
                    <Check className="h-4 w-4 text-[#34d399]" aria-hidden="true" />
                    <span className="text-[#34d399]">تم نسخ الرابط</span>
                  </>
                ) : (
                  <>
                    <Share2 className="h-4 w-4" aria-hidden="true" />
                    <span>نسخ رابط المشاركة</span>
                  </>
                )}
              </button>
            </div>

            {savedToast && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-lg border border-[#10b981]/35 bg-[#10b981]/10 px-3 py-2 text-xs text-[#d1fae5]"
              >
                <span>تم الحفظ بصمت في المتصفح</span>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className="font-semibold text-[#34d399] hover:underline whitespace-nowrap"
                >
                  عرض المحفوظات
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={!urlCheck.url || downloadingPng}
              onClick={() => void handleDownloadPng()}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#10b981] px-4 py-2.5 text-sm font-semibold text-[#04150e] hover:bg-[#34d399] transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{downloadingPng ? 'جارٍ تصدير PNG…' : 'تحميل PNG'}</span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!svgMarkup}
                onClick={handleDownloadSvg}
                className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs sm:text-sm font-medium text-[#f3f7f5] hover:border-[#10b981] hover:text-[#34d399] transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                <FileCode2 className="h-4 w-4" aria-hidden="true" />
                <span>تحميل SVG</span>
              </button>

              <button
                type="button"
                disabled={!svgMarkup}
                onClick={() => void handleCopySvg()}
                className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[#2d3f36] bg-[#0b0f0d] px-3 py-2 text-xs sm:text-sm font-medium text-[#9fb0a7] hover:border-[#3d5549] hover:text-[#f3f7f5] transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {copiedSvg ? (
                  <>
                    <Check className="h-4 w-4 text-[#34d399]" aria-hidden="true" />
                    <span className="text-[#34d399]">تم النسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>نسخ SVG</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {saveError && (
            <p role="alert" className="mt-3 text-center text-xs text-red-300">
              {saveError}
            </p>
          )}
        </section>
      </div>

      <SavedQrsDrawer
        open={drawerOpen}
        items={vaultItems}
        loading={loadingVault}
        onClose={() => setDrawerOpen(false)}
        onReloadItem={handleReloadVaultItem}
        onDeleteItem={handleDeleteVaultItem}
      />
    </main>
  );
}
