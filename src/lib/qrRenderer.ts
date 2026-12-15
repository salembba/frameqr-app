import QRCode from 'qrcode';
import { getPlatformSpec } from './platforms.ts';
import type { PlatformId, PlatformSpec } from './platforms.ts';

export type QrModuleStyle = 'square' | 'rounded' | 'dots';
export type QrEyeStyle = 'square' | 'rounded' | 'dots';
export type QrBadgeKind =
  | 'none'
  | 'link'
  | 'download'
  | 'app'
  | 'media'
  | PlatformId
  | 'custom';

export interface QrStyleOptions {
  fgColor: string;
  bgColor: string;
  moduleStyle: QrModuleStyle;
  eyeStyle: QrEyeStyle;
  badge: QrBadgeKind;
  customBadgeText?: string;
}

export interface ContrastAnalysis {
  ratio: number;
  isLowContrast: boolean;
  isInverted: boolean;
}

export const DEFAULT_QR_STYLE: QrStyleOptions = {
  fgColor: '#0b0f0d',
  bgColor: '#ffffff',
  moduleStyle: 'rounded',
  eyeStyle: 'rounded',
  badge: 'none',
  customBadgeText: '',
};

export interface BadgeMeta {
  id: QrBadgeKind;
  label: string;
  shortText: string;
}

// Generic non-branded + clean geometric platform badge options
export const GENERIC_BADGES: readonly BadgeMeta[] = [
  { id: 'none', label: 'بدون شارة', shortText: '' },
  { id: 'link', label: 'رابط', shortText: 'رابط' },
  { id: 'download', label: 'تحميل', shortText: 'تحميل' },
  { id: 'app', label: 'تطبيق', shortText: 'تطبيق' },
  { id: 'media', label: 'وسائط', shortText: 'وسائط' },
  { id: 'facebook', label: 'Facebook', shortText: '' },
  { id: 'instagram', label: 'Instagram', shortText: '' },
  { id: 'x', label: 'X', shortText: '' },
  { id: 'youtube', label: 'YouTube', shortText: '' },
  { id: 'custom', label: 'نص مخصص', shortText: '' },
];

export const FOREGROUND_SWATCHES = [
  '#0b0f0d',
  '#064e3b',
  '#047857',
  '#10b981',
  '#1e293b',
  '#ffffff',
] as const;

export const BACKGROUND_SWATCHES = [
  '#ffffff',
  '#f3f7f5',
  '#ecfdf5',
  '#d1fae5',
  '#111714',
  '#0b0f0d',
] as const;

const HEX_COLOR_PATTERN = /^#([0-9a-fA-F]{6})$/;

export function normalizeHexColor(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (HEX_COLOR_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#000000').slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function channelLuminance(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function analyzeQrContrast(fgHex: string, bgHex: string): ContrastAnalysis {
  const fgLum = getRelativeLuminance(fgHex);
  const bgLum = getRelativeLuminance(bgHex);
  const lighter = Math.max(fgLum, bgLum);
  const darker = Math.min(fgLum, bgLum);
  const ratio = (lighter + 0.05) / (darker + 0.05);
  return {
    ratio,
    isLowContrast: ratio < 4.5,
    isInverted: fgLum > bgLum,
  };
}

export function normalizeAndValidateWebsiteUrl(
  rawInput: string
): { url: string | null; error: string | null } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { url: null, error: null };
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('file:')
  ) {
    return {
      url: null,
      error: 'هذا النوع من الروابط غير مسموح به. أدخل رابط موقع يبدأ بـ https:// أو http://.',
    };
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        url: null,
        error: 'يُسمح فقط بروابط الويب (http:// أو https://).',
      };
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      // Allow localhost explicitly for local testing
      if (parsed.hostname !== 'localhost') {
        return {
          url: null,
          error: 'يرجى إدخال اسم نطاق صالح (مثل example.com).',
        };
      }
    }
    if (parsed.href.length > 2000) {
      return {
        url: null,
        error: 'الرابط طويل جداً لتوليد رمز QR واضح. الحد الأقصى 2000 حرف.',
      };
    }
    return { url: parsed.href, error: null };
  } catch {
    return {
      url: null,
      error: 'صيغة الرابط غير صحيحة. مثال: https://example.com',
    };
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isFinderZone(row: number, col: number, size: number): boolean {
  const inTop = row < 7;
  const inBottom = row >= size - 7;
  const inLeft = col < 7;
  const inRight = col >= size - 7;
  return (inTop && inLeft) || (inTop && inRight) || (inBottom && inLeft);
}

interface CenterOverlayBox {
  enabled: boolean;
  startMod: number;
  spanMod: number;
  label: string;
}

function getCenterOverlayBox(size: number, options: QrStyleOptions): CenterOverlayBox {
  if (options.badge === 'none') {
    return { enabled: false, startMod: 0, spanMod: 0, label: '' };
  }

  let label = '';
  if (options.badge === 'custom') {
    label = (options.customBadgeText || '').trim().slice(0, 14) || 'رابط';
  } else {
    label = GENERIC_BADGES.find((b) => b.id === options.badge)?.shortText || '';
  }

  // Keep center cutout strictly <= ~21% of matrix width so ECC Level H (30%) scans reliably
  const targetSpan = Math.max(5, Math.min(9, Math.round(size * 0.21)));
  // Match parity with matrix size so cutout is centered symmetrically
  const spanMod = targetSpan % 2 === size % 2 ? targetSpan : targetSpan - 1;
  const startMod = Math.floor((size - spanMod) / 2);

  return { enabled: true, startMod, spanMod, label };
}

function isInsideOverlay(row: number, col: number, box: CenterOverlayBox): boolean {
  if (!box.enabled) return false;
  return (
    row >= box.startMod &&
    row < box.startMod + box.spanMod &&
    col >= box.startMod &&
    col < box.startMod + box.spanMod
  );
}

// Generic 24x24 geometric vector paths (shared single source of truth)
function getGenericBadgeIconPaths(badge: QrBadgeKind): readonly string[] {
  switch (badge) {
    case 'link':
      return [
        'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
        'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
      ];
    case 'download':
      return [
        'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4',
        'M7 10l5 5 5-5',
        'M12 15V3',
      ];
    case 'app':
      return [
        'M4 4h6v6H4z',
        'M14 4h6v6h-6z',
        'M4 14h6v6H4z',
        'M14 14h6v6h-6z',
      ];
    case 'media':
      return [
        'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
        'M10 9l5 3-5 3V9z',
      ];
    default:
      return [];
  }
}

function buildPlatformSvgMarkup(
  platform: PlatformSpec,
  cx: number,
  cy: number,
  bw: number
): string {
  const iconScale = (bw * 0.72) / 24;
  const offsetX = cx - 12 * iconScale;
  const offsetY = cy - 12 * iconScale;
  const parts: string[] = [];
  const bg = platform.bgShape;
  const gradId = `frameqr-grad-${platform.id}`;

  if (bg.gradientStops && bg.gradientStops.length > 0) {
    parts.push('<defs>');
    parts.push(`<linearGradient id="${gradId}" x1="0%" y1="100%" x2="100%" y2="0%">`);
    for (const stop of bg.gradientStops) {
      parts.push(`<stop offset="${stop.offset}" stop-color="${stop.color}" />`);
    }
    parts.push('</linearGradient>');
    parts.push('</defs>');
  }

  parts.push(
    `<g transform="translate(${offsetX.toFixed(3)}, ${offsetY.toFixed(3)}) scale(${iconScale.toFixed(4)})">`
  );

  const bgFill = bg.gradientStops ? `url(#${gradId})` : bg.fill || '#000000';
  if (bg.kind === 'circle') {
    parts.push(`<circle cx="${bg.cx ?? 12}" cy="${bg.cy ?? 12}" r="${bg.r ?? 11}" fill="${bgFill}" />`);
  } else {
    parts.push(
      `<rect x="${bg.x ?? 1}" y="${bg.y ?? 1}" width="${bg.width ?? 22}" height="${bg.height ?? 22}" rx="${bg.rx ?? 5}" fill="${bgFill}" />`
    );
  }

  for (const layer of platform.layers) {
    const fillAttr = layer.fill ? ` fill="${layer.fill}"` : ' fill="none"';
    const strokeAttr = layer.stroke
      ? ` stroke="${layer.stroke}" stroke-width="${layer.strokeWidth ?? 1.8}" stroke-linecap="round" stroke-linejoin="round"`
      : '';
    if (layer.kind === 'path' && layer.d) {
      parts.push(`<path d="${layer.d}"${fillAttr}${strokeAttr} />`);
    } else if (layer.kind === 'rect') {
      parts.push(
        `<rect x="${layer.x ?? 0}" y="${layer.y ?? 0}" width="${layer.width ?? 0}" height="${layer.height ?? 0}" rx="${layer.rx ?? 0}"${fillAttr}${strokeAttr} />`
      );
    } else if (layer.kind === 'circle') {
      parts.push(
        `<circle cx="${layer.cx ?? 12}" cy="${layer.cy ?? 12}" r="${layer.r ?? 1}"${fillAttr}${strokeAttr} />`
      );
    }
  }

  parts.push('</g>');
  return parts.join('');
}

function drawPlatformOnCanvas(
  ctx: CanvasRenderingContext2D,
  platform: PlatformSpec,
  cx: number,
  cy: number,
  bw: number
): void {
  const iconScale = (bw * 0.72) / 24;
  const offsetX = cx - 12 * iconScale;
  const offsetY = cy - 12 * iconScale;
  const bg = platform.bgShape;

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(iconScale, iconScale);

  if (bg.gradientStops && bg.gradientStops.length > 0) {
    const grad = ctx.createLinearGradient(0, 24, 24, 0);
    for (const stop of bg.gradientStops) {
      grad.addColorStop(parseFloat(stop.offset) / 100, stop.color);
    }
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = bg.fill || '#000000';
  }

  if (bg.kind === 'circle') {
    ctx.beginPath();
    ctx.arc(bg.cx ?? 12, bg.cy ?? 12, bg.r ?? 11, 0, Math.PI * 2);
    ctx.fill();
  } else {
    drawRoundedRectPath(ctx, bg.x ?? 1, bg.y ?? 1, bg.width ?? 22, bg.height ?? 22, bg.rx ?? 5);
    ctx.fill();
  }

  for (const layer of platform.layers) {
    if (layer.kind === 'path' && layer.d) {
      const path = new Path2D(layer.d);
      if (layer.fill) {
        ctx.fillStyle = layer.fill;
        ctx.fill(path);
      }
      if (layer.stroke) {
        ctx.strokeStyle = layer.stroke;
        ctx.lineWidth = layer.strokeWidth ?? 1.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(path);
      }
    } else if (layer.kind === 'rect') {
      drawRoundedRectPath(
        ctx,
        layer.x ?? 0,
        layer.y ?? 0,
        layer.width ?? 0,
        layer.height ?? 0,
        layer.rx ?? 0
      );
      if (layer.fill) {
        ctx.fillStyle = layer.fill;
        ctx.fill();
      }
      if (layer.stroke) {
        ctx.strokeStyle = layer.stroke;
        ctx.lineWidth = layer.strokeWidth ?? 1.8;
        ctx.stroke();
      }
    } else if (layer.kind === 'circle') {
      ctx.beginPath();
      ctx.arc(layer.cx ?? 12, layer.cy ?? 12, layer.r ?? 1, 0, Math.PI * 2);
      if (layer.fill) {
        ctx.fillStyle = layer.fill;
        ctx.fill();
      }
      if (layer.stroke) {
        ctx.strokeStyle = layer.stroke;
        ctx.lineWidth = layer.strokeWidth ?? 1.8;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

export function buildStyledQrSvg(value: string, rawOptions: QrStyleOptions): string {
  const fgColor = normalizeHexColor(rawOptions.fgColor, DEFAULT_QR_STYLE.fgColor);
  const bgColor = normalizeHexColor(rawOptions.bgColor, DEFAULT_QR_STYLE.bgColor);
  const options: QrStyleOptions = { ...rawOptions, fgColor, bgColor };

  const qr = QRCode.create(value, { errorCorrectionLevel: 'H' });
  const size = qr.modules.size;
  const margin = 4;
  const totalUnits = size + margin * 2;
  const box = getCenterOverlayBox(size, options);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalUnits} ${totalUnits}" width="1024" height="1024" role="img" aria-label="QR Code">`
  );
  parts.push(`<rect x="0" y="0" width="${totalUnits}" height="${totalUnits}" fill="${bgColor}" />`);

  // Render data modules (skip finder zones & center badge zone)
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (isFinderZone(row, col, size)) continue;
      if (isInsideOverlay(row, col, box)) continue;
      if (!qr.modules.get(row, col)) continue;

      const x = margin + col;
      const y = margin + row;

      if (options.moduleStyle === 'dots') {
        parts.push(
          `<circle cx="${x + 0.5}" cy="${y + 0.5}" r="0.41" fill="${fgColor}" />`
        );
      } else if (options.moduleStyle === 'rounded') {
        parts.push(
          `<rect x="${x + 0.06}" y="${y + 0.06}" width="0.88" height="0.88" rx="0.26" fill="${fgColor}" />`
        );
      } else {
        parts.push(
          `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${fgColor}" />`
        );
      }
    }
  }

  // Render the three 7x7 finder eyes cleanly
  const eyeOrigins: readonly [number, number][] = [
    [margin, margin],
    [margin + size - 7, margin],
    [margin, margin + size - 7],
  ];

  for (const [ex, ey] of eyeOrigins) {
    if (options.eyeStyle === 'dots') {
      parts.push(
        `<circle cx="${ex + 3.5}" cy="${ey + 3.5}" r="3" fill="none" stroke="${fgColor}" stroke-width="1" />`
      );
      parts.push(
        `<circle cx="${ex + 3.5}" cy="${ey + 3.5}" r="1.5" fill="${fgColor}" />`
      );
    } else if (options.eyeStyle === 'rounded') {
      parts.push(
        `<rect x="${ex + 0.5}" y="${ey + 0.5}" width="6" height="6" rx="1.65" fill="none" stroke="${fgColor}" stroke-width="1" />`
      );
      parts.push(
        `<rect x="${ex + 2}" y="${ey + 2}" width="3" height="3" rx="0.85" fill="${fgColor}" />`
      );
    } else {
      parts.push(
        `<rect x="${ex + 0.5}" y="${ey + 0.5}" width="6" height="6" fill="none" stroke="${fgColor}" stroke-width="1" />`
      );
      parts.push(`<rect x="${ex + 2}" y="${ey + 2}" width="3" height="3" fill="${fgColor}" />`);
    }
  }

  // Render optional center badge overlay
  if (box.enabled) {
    const bx = margin + box.startMod;
    const by = margin + box.startMod;
    const bw = box.spanMod;
    const pad = 0.28;
    const rx = Math.min(1.2, bw * 0.18);
    const cx = bx + bw / 2;
    const cy = by + bw / 2;

    const platform = getPlatformSpec(options.badge);

    // Clean cutout frame matching background color
    parts.push(
      `<rect x="${bx}" y="${by}" width="${bw}" height="${bw}" rx="${rx}" fill="${bgColor}" />`
    );

    if (platform) {
      parts.push(buildPlatformSvgMarkup(platform, cx, cy, bw));
    } else {
      parts.push(
        `<rect x="${bx + pad}" y="${by + pad}" width="${bw - pad * 2}" height="${bw - pad * 2}" rx="${Math.max(0.4, rx - 0.15)}" fill="${bgColor}" stroke="${fgColor}" stroke-width="0.22" />`
      );

      const iconPaths = getGenericBadgeIconPaths(options.badge);
      if (iconPaths.length > 0) {
        const iconScale = (bw * (box.label ? 0.44 : 0.54)) / 24;
        const iconOffsetX = cx - 12 * iconScale;
        const iconOffsetY = box.label ? cy - 15 * iconScale : cy - 12 * iconScale;
        parts.push(
          `<g transform="translate(${iconOffsetX.toFixed(3)}, ${iconOffsetY.toFixed(3)}) scale(${iconScale.toFixed(4)})" fill="none" stroke="${fgColor}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">`
        );
        for (const d of iconPaths) {
          parts.push(`<path d="${d}" />`);
        }
        parts.push('</g>');

        if (box.label) {
          const fontSize = Math.max(0.85, bw * 0.19);
          parts.push(
            `<text x="${cx}" y="${by + bw - bw * 0.2}" text-anchor="middle" font-family="IBM Plex Sans Arabic, system-ui, sans-serif" font-size="${fontSize.toFixed(3)}" font-weight="700" fill="${fgColor}">${escapeXml(box.label)}</text>`
          );
        }
      } else if (box.label) {
        const len = box.label.length;
        const fontSize = Math.max(0.75, Math.min(bw * 0.24, (bw * 1.45) / Math.max(3, len)));
        parts.push(
          `<text x="${cx}" y="${cy + fontSize * 0.34}" text-anchor="middle" font-family="IBM Plex Sans Arabic, system-ui, sans-serif" font-size="${fontSize.toFixed(3)}" font-weight="700" fill="${fgColor}">${escapeXml(box.label)}</text>`
        );
      }
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function renderStyledQrPngBlob(
  value: string,
  rawOptions: QrStyleOptions,
  outputSizePx = 1024
): Promise<Blob> {
  const fgColor = normalizeHexColor(rawOptions.fgColor, DEFAULT_QR_STYLE.fgColor);
  const bgColor = normalizeHexColor(rawOptions.bgColor, DEFAULT_QR_STYLE.bgColor);
  const options: QrStyleOptions = { ...rawOptions, fgColor, bgColor };

  const qr = QRCode.create(value, { errorCorrectionLevel: 'H' });
  const size = qr.modules.size;
  const margin = 4;
  const totalUnits = size + margin * 2;
  const unitPx = outputSizePx / totalUnits;
  const box = getCenterOverlayBox(size, options);

  const canvas = document.createElement('canvas');
  canvas.width = outputSizePx;
  canvas.height = outputSizePx;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  // Background
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, outputSizePx, outputSizePx);

  // Data modules
  ctx.fillStyle = fgColor;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (isFinderZone(row, col, size)) continue;
      if (isInsideOverlay(row, col, box)) continue;
      if (!qr.modules.get(row, col)) continue;

      const x = (margin + col) * unitPx;
      const y = (margin + row) * unitPx;

      if (options.moduleStyle === 'dots') {
        ctx.beginPath();
        ctx.arc(x + unitPx * 0.5, y + unitPx * 0.5, unitPx * 0.41, 0, Math.PI * 2);
        ctx.fill();
      } else if (options.moduleStyle === 'rounded') {
        drawRoundedRectPath(
          ctx,
          x + unitPx * 0.06,
          y + unitPx * 0.06,
          unitPx * 0.88,
          unitPx * 0.88,
          unitPx * 0.26
        );
        ctx.fill();
      } else {
        ctx.fillRect(x, y, unitPx * 1.02, unitPx * 1.02);
      }
    }
  }

  // Finder eyes
  const eyeOrigins: readonly [number, number][] = [
    [margin, margin],
    [margin + size - 7, margin],
    [margin, margin + size - 7],
  ];

  for (const [ex, ey] of eyeOrigins) {
    const px = ex * unitPx;
    const py = ey * unitPx;
    if (options.eyeStyle === 'dots') {
      ctx.strokeStyle = fgColor;
      ctx.lineWidth = unitPx;
      ctx.beginPath();
      ctx.arc(px + 3.5 * unitPx, py + 3.5 * unitPx, 3 * unitPx, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = fgColor;
      ctx.beginPath();
      ctx.arc(px + 3.5 * unitPx, py + 3.5 * unitPx, 1.5 * unitPx, 0, Math.PI * 2);
      ctx.fill();
    } else if (options.eyeStyle === 'rounded') {
      ctx.strokeStyle = fgColor;
      ctx.lineWidth = unitPx;
      drawRoundedRectPath(ctx, px + 0.5 * unitPx, py + 0.5 * unitPx, 6 * unitPx, 6 * unitPx, 1.65 * unitPx);
      ctx.stroke();

      ctx.fillStyle = fgColor;
      drawRoundedRectPath(ctx, px + 2 * unitPx, py + 2 * unitPx, 3 * unitPx, 3 * unitPx, 0.85 * unitPx);
      ctx.fill();
    } else {
      ctx.strokeStyle = fgColor;
      ctx.lineWidth = unitPx;
      ctx.strokeRect(px + 0.5 * unitPx, py + 0.5 * unitPx, 6 * unitPx, 6 * unitPx);
      ctx.fillStyle = fgColor;
      ctx.fillRect(px + 2 * unitPx, py + 2 * unitPx, 3 * unitPx, 3 * unitPx);
    }
  }

  // Center badge overlay
  if (box.enabled) {
    const bx = (margin + box.startMod) * unitPx;
    const by = (margin + box.startMod) * unitPx;
    const bw = box.spanMod * unitPx;
    const pad = 0.28 * unitPx;
    const rx = Math.min(1.2 * unitPx, bw * 0.18);
    const cx = bx + bw / 2;
    const cy = by + bw / 2;

    const platform = getPlatformSpec(options.badge);

    ctx.fillStyle = bgColor;
    drawRoundedRectPath(ctx, bx, by, bw, bw, rx);
    ctx.fill();

    if (platform) {
      drawPlatformOnCanvas(ctx, platform, cx, cy, bw);
    } else {
      ctx.strokeStyle = fgColor;
      ctx.lineWidth = 0.22 * unitPx;
      drawRoundedRectPath(
        ctx,
        bx + pad,
        by + pad,
        bw - pad * 2,
        bw - pad * 2,
        Math.max(0.4 * unitPx, rx - 0.15 * unitPx)
      );
      ctx.fill();
      ctx.stroke();

      const iconPaths = getGenericBadgeIconPaths(options.badge);
      if (iconPaths.length > 0) {
        const iconScale = (bw * (box.label ? 0.44 : 0.54)) / 24;
        const iconOffsetX = cx - 12 * iconScale;
        const iconOffsetY = box.label ? cy - 15 * iconScale : cy - 12 * iconScale;

        ctx.save();
        ctx.translate(iconOffsetX, iconOffsetY);
        ctx.scale(iconScale, iconScale);
        ctx.strokeStyle = fgColor;
        ctx.lineWidth = 2.1;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const d of iconPaths) {
          ctx.stroke(new Path2D(d));
        }
        ctx.restore();

        if (box.label) {
          const fontSize = Math.max(0.85 * unitPx, bw * 0.19);
          ctx.fillStyle = fgColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          ctx.font = `700 ${fontSize}px "IBM Plex Sans Arabic", system-ui, sans-serif`;
          ctx.fillText(box.label, cx, by + bw - bw * 0.2);
        }
      } else if (box.label) {
        const len = box.label.length;
        const fontSize = Math.max(
          0.75 * unitPx,
          Math.min(bw * 0.24, (bw * 1.45) / Math.max(3, len))
        );
        ctx.fillStyle = fgColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${fontSize}px "IBM Plex Sans Arabic", system-ui, sans-serif`;
        ctx.fillText(box.label, cx, cy);
      }
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PNG blob'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
