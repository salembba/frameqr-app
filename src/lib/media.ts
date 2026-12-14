export type MediaKind = 'image' | 'video';
export type ExpirationKey = '1h' | '24h' | '7d' | 'never';
export type StoredStatus = 'active' | 'paused' | 'deleted';
export type EffectiveStatus = 'active' | 'paused' | 'limit_reached' | 'expired' | 'deleted';

export interface MediaItem {
  id: string;
  kind: MediaKind;
  mimeType: string;
  extension: string;
  originalName: string;
  size: number;
  createdAt: string;
  expiresAt: string | null;
  expiresIn: ExpirationKey;
  currentViews: number;
  maxViews: number | null;
  status: StoredStatus;
  effectiveStatus: EffectiveStatus;
  deletedAt: string | null;
  createdByCreator?: boolean;
  viewerPath: string;
  viewerUrl: string;
  mediaUrl: string;
  downloadUrl: string;
  qrPngUrl: string;
  qrSvgUrl?: string;
  qrDataUrl: string;
}

export interface UploadedMediaItem extends MediaItem {
  deleteToken: string;
}

export interface LinksSummary {
  total: number;
  active: number;
  paused: number;
  limitReached: number;
  deleted: number;
  totalViews: number;
}

const CREATOR_ID_STORAGE_KEY = 'frameqr_creator_id';
const CREATOR_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
let memoryCreatorId: string | null = null;

function generateBrowserCreatorId(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getCreatorId(): string {
  if (memoryCreatorId) return memoryCreatorId;
  try {
    const existing = window.localStorage.getItem(CREATOR_ID_STORAGE_KEY)?.trim();
    if (existing && CREATOR_ID_PATTERN.test(existing)) {
      memoryCreatorId = existing;
      return existing;
    }
    const created = generateBrowserCreatorId();
    window.localStorage.setItem(CREATOR_ID_STORAGE_KEY, created);
    memoryCreatorId = created;
    return created;
  } catch {
    const fallback = generateBrowserCreatorId();
    memoryCreatorId = fallback;
    return fallback;
  }
}

export interface ExpirationOption {
  value: Exclude<ExpirationKey, 'never'>;
  label: string;
}

export const MAX_FILE_SIZE_BYTES = 2.5 * 1024 * 1024 * 1024; // 2.5 GB (> 1 GB)
export const MAX_FILE_SIZE_LABEL = '2.5 جيجابايت';
export const MAX_ALLOWED_VIEWS_CAP = 1_000_000;

export const TIMED_EXPIRATION_OPTIONS: readonly ExpirationOption[] = [
  { value: '1h', label: 'ساعة واحدة' },
  { value: '24h', label: '24 ساعة' },
  { value: '7d', label: '7 أيام' },
];

export const ALLOWED_MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/avif': ['.avif'],
  'video/mp4': ['.mp4'],
  'video/webm': ['.webm'],
  'video/quicktime': ['.mov'],
};

export const SUPPORTED_FORMATS_LABEL = 'JPG · PNG · WebP · GIF · AVIF · MP4 · WebM · MOV';

export const STATUS_LABELS: Record<EffectiveStatus, string> = {
  active: 'شغّال',
  paused: 'معطّل مؤقتاً',
  limit_reached: 'اكتمل العدد',
  expired: 'منتهي الصلاحية',
  deleted: 'محذوف نهائياً',
};

export function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  return filename.slice(dot).toLowerCase();
}

export function validateMediaFile(file: File): string | null {
  if (!file) return 'يرجى اختيار صورة أو مقطع فيديو.';

  if (file.size === 0) {
    return 'هذا الملف فارغ. يرجى اختيار صورة أو فيديو صالح.';
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    return `حجم الملف كبير جداً (${formatBytes(file.size)}). الحد الأقصى المسموح به هو ${MAX_FILE_SIZE_LABEL}.`;
  }

  const mime = (file.type || '').toLowerCase().trim();
  const ext = getFileExtension(file.name);

  if (mime === 'image/svg+xml' || ext === '.svg') {
    return 'ملفات SVG محظورة لأسباب أمنية. يرجى رفع صورة أو فيديو بصيغة JPG أو PNG أو WebP أو GIF أو AVIF أو MP4 أو WebM أو MOV.';
  }

  if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
    return 'يُسمح برفع الصور ومقاطع الفيديو فقط. المستندات والملفات الصوتية والمضغوطة غير مدعومة.';
  }

  const allowedExts = ALLOWED_MIME_EXTENSIONS[mime];
  if (!allowedExts || !allowedExts.includes(ext)) {
    return `صيغة الملف غير مدعومة (${ext || mime || 'غير معروفة'}). الصيغ المسموحة: JPG، PNG، WebP، GIF، AVIF، MP4، WebM، MOV.`;
  }

  return null;
}

export function validateMaxViewsText(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: null };
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, error: 'الحد الأقصى للمشاهدات يجب أن يكون رقماً صحيحاً موجباً.' };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ALLOWED_VIEWS_CAP) {
    return {
      value: null,
      error: `يجب أن يكون عدد المشاهدات بين 1 و ${MAX_ALLOWED_VIEWS_CAP.toLocaleString('en-US')}.`,
    };
  }
  return { value: parsed, error: null };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const precision = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unitIdx]}`;
}

export function formatEtaSeconds(secondsRemaining: number): string {
  if (!Number.isFinite(secondsRemaining) || secondsRemaining <= 0) return 'أقل من ثانية';
  const total = Math.ceil(secondsRemaining);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours} س ${mins} د`;
  }
  if (mins > 0) {
    return `${mins} د ${secs} ث`;
  }
  return `${secs} ث`;
}

export function formatFormatLabel(extension: string, mimeType: string): string {
  const cleanExt = extension.replace(/^\./, '').trim();
  if (cleanExt) return cleanExt.toUpperCase();
  const subtype = mimeType.split('/')[1];
  return subtype ? subtype.toUpperCase() : 'MEDIA';
}

export function formatViewRatio(currentViews: number, maxViews: number | null): string {
  const current = Math.max(0, Math.floor(currentViews));
  return maxViews === null ? `${current} / ∞` : `${current} / ${maxViews}`;
}

export function formatRemainingTime(expiresAt: string | null, nowMs: number): string {
  if (!expiresAt) return 'يعمل للأبد';
  const targetMs = Date.parse(expiresAt);
  if (!Number.isFinite(targetMs)) return 'يعمل للأبد';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return 'منتهي الصلاحية';

  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    const dayText = days === 1 ? 'يوم' : days === 2 ? 'يومين' : `${days} أيام`;
    if (hours > 0) {
      const hrText = hours === 1 ? 'ساعة' : `${hours} س`;
      return `ينتهي خلال ${dayText} و${hrText}`;
    }
    return `ينتهي خلال ${dayText}`;
  }
  if (hours > 0) {
    const hrText = hours === 1 ? 'ساعة' : hours === 2 ? 'ساعتين' : `${hours} س`;
    return minutes > 0 ? `ينتهي خلال ${hrText} و${minutes} د` : `ينتهي خلال ${hrText}`;
  }
  if (minutes > 0) {
    return minutes === 1 ? 'ينتهي خلال دقيقة' : `ينتهي خلال ${minutes} دقيقة`;
  }
  const seconds = Math.max(1, Math.ceil(diffMs / 1000));
  return `ينتهي خلال ${seconds} ث`;
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('ar-EG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatExactTimestamp(iso: string | null): string {
  if (!iso) return 'يبقى نشطاً دائماً حتى التعطيل أو الحذف';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'مجدول للحذف';
  return date.toLocaleString('ar-EG', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function buildViewerUrl(item: Pick<MediaItem, 'viewerPath' | 'viewerUrl'>): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${item.viewerPath}`;
  }
  return item.viewerUrl;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for restricted iframe clipboard permissions
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export async function downloadQrPng(
  item: Pick<MediaItem, 'id' | 'qrPngUrl' | 'qrDataUrl'>
): Promise<boolean> {
  const filename = `frameqr-${item.id}.png`;
  try {
    const response = await fetch(item.qrPngUrl, { credentials: 'same-origin' });
    if (!response.ok) throw new Error('QR fetch failed');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return true;
  } catch {
    if (item.qrDataUrl && item.qrDataUrl.startsWith('data:image/png;base64,')) {
      const link = document.createElement('a');
      link.href = item.qrDataUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return true;
    }
    return false;
  }
}

export async function downloadQrSvg(item: Pick<MediaItem, 'id' | 'qrSvgUrl'>): Promise<boolean> {
  const filename = `frameqr-${item.id}.svg`;
  const url = item.qrSvgUrl || `/api/media/${item.id}/qr.svg`;
  try {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error('QR SVG fetch failed');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return true;
  } catch {
    return false;
  }
}
