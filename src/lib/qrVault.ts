import {
  DEFAULT_QR_STYLE,
  GENERIC_BADGES,
  buildStyledQrSvg,
  normalizeAndValidateWebsiteUrl,
  normalizeHexColor,
} from './qrRenderer.ts';
import type { QrBadgeKind, QrEyeStyle, QrModuleStyle, QrStyleOptions } from './qrRenderer.ts';

export interface VaultQrRecord {
  id: string;
  title: string;
  targetUrl: string;
  qrStyleConfig: QrStyleOptions;
  thumbnailDataUrl: string;
  createdAt: string;
}

export interface DecodedQrPayload {
  targetUrl: string;
  title: string;
  styleConfig: QrStyleOptions;
}

const DB_NAME = 'frameqr_vault_db';
const DB_VERSION = 1;
const STORE_NAME = 'saved_qrs';
const FALLBACK_STORAGE_KEY = 'frameqr_vault_fallback_v1';
const MAX_RECORD_BYTES = 512 * 1024; // Strictly < 1 MB per record (no large media stored)
const MAX_THUMBNAIL_BYTES = 256 * 1024;

const VALID_MODULE_STYLES = new Set<QrModuleStyle>(['square', 'rounded', 'dots']);
const VALID_EYE_STYLES = new Set<QrEyeStyle>(['square', 'rounded', 'dots']);
const VALID_BADGES = new Set<QrBadgeKind>(GENERIC_BADGES.map((b) => b.id));

interface CompactHashPayloadV1 {
  v: 1;
  u: string;
  t?: string;
  f?: string;
  b?: string;
  m?: QrModuleStyle;
  e?: QrEyeStyle;
  g?: QrBadgeKind;
  c?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLen);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function sanitizeQrStyle(raw: Partial<QrStyleOptions> | null | undefined): QrStyleOptions {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_QR_STYLE };
  }
  const fgColor = normalizeHexColor(
    typeof raw.fgColor === 'string' ? raw.fgColor : '',
    DEFAULT_QR_STYLE.fgColor
  );
  const bgColor = normalizeHexColor(
    typeof raw.bgColor === 'string' ? raw.bgColor : '',
    DEFAULT_QR_STYLE.bgColor
  );
  const moduleStyle: QrModuleStyle = VALID_MODULE_STYLES.has(raw.moduleStyle as QrModuleStyle)
    ? (raw.moduleStyle as QrModuleStyle)
    : DEFAULT_QR_STYLE.moduleStyle;
  const eyeStyle: QrEyeStyle = VALID_EYE_STYLES.has(raw.eyeStyle as QrEyeStyle)
    ? (raw.eyeStyle as QrEyeStyle)
    : DEFAULT_QR_STYLE.eyeStyle;
  const badge: QrBadgeKind = VALID_BADGES.has(raw.badge as QrBadgeKind)
    ? (raw.badge as QrBadgeKind)
    : DEFAULT_QR_STYLE.badge;
  const customBadgeText =
    badge === 'custom' && typeof raw.customBadgeText === 'string'
      ? raw.customBadgeText.trim().slice(0, 14)
      : '';

  return {
    fgColor,
    bgColor,
    moduleStyle,
    eyeStyle,
    badge,
    customBadgeText,
  };
}

export function deriveDefaultTitle(targetUrl: string, rawTitle?: string): string {
  const cleaned = (rawTitle || '').trim().slice(0, 120);
  if (cleaned) return cleaned;
  try {
    const host = new URL(targetUrl).hostname.replace(/^www\./, '');
    return host || 'رمز QR';
  } catch {
    return 'رمز QR';
  }
}

export function encodeQrHashToken(payload: {
  targetUrl: string;
  title?: string;
  styleConfig: QrStyleOptions;
}): string {
  const style = sanitizeQrStyle(payload.styleConfig);
  const compact: CompactHashPayloadV1 = {
    v: 1,
    u: payload.targetUrl,
  };
  const cleanTitle = (payload.title || '').trim().slice(0, 120);
  if (cleanTitle) compact.t = cleanTitle;
  if (style.fgColor !== DEFAULT_QR_STYLE.fgColor) compact.f = style.fgColor;
  if (style.bgColor !== DEFAULT_QR_STYLE.bgColor) compact.b = style.bgColor;
  if (style.moduleStyle !== DEFAULT_QR_STYLE.moduleStyle) compact.m = style.moduleStyle;
  if (style.eyeStyle !== DEFAULT_QR_STYLE.eyeStyle) compact.e = style.eyeStyle;
  if (style.badge !== DEFAULT_QR_STYLE.badge) compact.g = style.badge;
  if (style.badge === 'custom' && style.customBadgeText) {
    compact.c = style.customBadgeText.slice(0, 14);
  }

  const json = JSON.stringify(compact);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function buildStatelessQrShareUrl(payload: {
  targetUrl: string;
  title?: string;
  styleConfig: QrStyleOptions;
}): string {
  const token = encodeQrHashToken(payload);
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return `${origin}/website-qr#q=${token}`;
}

export function decodeQrHash(hashOrToken: string): DecodedQrPayload | null {
  if (!hashOrToken || typeof hashOrToken !== 'string') return null;
  let token = hashOrToken.trim();
  if (!token) return null;

  if (token.startsWith('#')) {
    const params = new URLSearchParams(token.slice(1));
    token = params.get('q')?.trim() || '';
  } else if (token.includes('q=')) {
    const idx = token.indexOf('#');
    const fragment = idx >= 0 ? token.slice(idx + 1) : token;
    const params = new URLSearchParams(fragment);
    token = params.get('q')?.trim() || '';
  }

  if (!token || token.length > 8192) return null;

  try {
    const bytes = base64UrlToBytes(token);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as Partial<CompactHashPayloadV1>;
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || typeof parsed.u !== 'string') {
      return null;
    }

    const urlValidation = normalizeAndValidateWebsiteUrl(parsed.u);
    if (!urlValidation.url) {
      return null;
    }

    const styleConfig = sanitizeQrStyle({
      fgColor: parsed.f,
      bgColor: parsed.b,
      moduleStyle: parsed.m,
      eyeStyle: parsed.e,
      badge: parsed.g,
      customBadgeText: parsed.c,
    });

    const title = deriveDefaultTitle(urlValidation.url, parsed.t);
    return {
      targetUrl: urlValidation.url,
      title,
      styleConfig,
    };
  } catch {
    return null;
  }
}

export function generateCompactQrThumbnail(targetUrl: string, style: QrStyleOptions): string {
  try {
    const svg = buildStyledQrSvg(targetUrl, style);
    const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    if (uri.length > MAX_THUMBNAIL_BYTES) {
      return '';
    }
    return uri;
  } catch {
    return '';
  }
}

function generateVaultId(): string {
  const bytes = new Uint8Array(9);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return `qr_${bytesToBase64Url(bytes)}`;
}

function normalizeVaultRecord(raw: unknown): VaultQrRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== 'string' || typeof rec.targetUrl !== 'string') {
    return null;
  }
  const urlCheck = normalizeAndValidateWebsiteUrl(rec.targetUrl);
  if (!urlCheck.url) return null;

  const styleConfig = sanitizeQrStyle(
    rec.qrStyleConfig && typeof rec.qrStyleConfig === 'object'
      ? (rec.qrStyleConfig as Partial<QrStyleOptions>)
      : undefined
  );

  const thumb =
    typeof rec.thumbnailDataUrl === 'string' &&
    rec.thumbnailDataUrl.startsWith('data:image/') &&
    rec.thumbnailDataUrl.length <= MAX_THUMBNAIL_BYTES
      ? rec.thumbnailDataUrl
      : generateCompactQrThumbnail(urlCheck.url, styleConfig);

  return {
    id: rec.id,
    title: deriveDefaultTitle(urlCheck.url, typeof rec.title === 'string' ? rec.title : ''),
    targetUrl: urlCheck.url,
    qrStyleConfig: styleConfig,
    thumbnailDataUrl: thumb,
    createdAt:
      typeof rec.createdAt === 'string' && !Number.isNaN(Date.parse(rec.createdAt))
        ? rec.createdAt
        : new Date().toISOString(),
  };
}

function readFallbackList(): VaultQrRecord[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeVaultRecord)
      .filter((item): item is VaultQrRecord => item !== null)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch {
    return [];
  }
}

function writeFallbackList(items: VaultQrRecord[]): void {
  try {
    window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'));
  });
}

export async function listVaultQrs(): Promise<VaultQrRecord[]> {
  try {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (Array.isArray(req.result) ? req.result : [])
          .map(normalizeVaultRecord)
          .filter((item): item is VaultQrRecord => item !== null)
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        db.close();
        resolve(list);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return readFallbackList();
  }
}

export async function saveQrToVault(input: {
  id?: string;
  title?: string;
  targetUrl: string;
  qrStyleConfig: QrStyleOptions;
  thumbnailDataUrl?: string;
}): Promise<VaultQrRecord> {
  const urlCheck = normalizeAndValidateWebsiteUrl(input.targetUrl);
  if (!urlCheck.url) {
    throw new Error(urlCheck.error || 'رابط غير صالح للحفظ.');
  }

  const styleConfig = sanitizeQrStyle(input.qrStyleConfig);
  const title = deriveDefaultTitle(urlCheck.url, input.title);

  let thumbnailDataUrl = '';
  if (
    typeof input.thumbnailDataUrl === 'string' &&
    input.thumbnailDataUrl.startsWith('data:image/') &&
    input.thumbnailDataUrl.length <= MAX_THUMBNAIL_BYTES
  ) {
    thumbnailDataUrl = input.thumbnailDataUrl;
  } else {
    thumbnailDataUrl = generateCompactQrThumbnail(urlCheck.url, styleConfig);
  }

  const existingList = await listVaultQrs();
  const duplicate = existingList.find(
    (item) =>
      (input.id && item.id === input.id) ||
      (item.targetUrl === urlCheck.url &&
        item.title === title &&
        JSON.stringify(item.qrStyleConfig) === JSON.stringify(styleConfig))
  );

  const record: VaultQrRecord = {
    id: duplicate?.id || input.id || generateVaultId(),
    title,
    targetUrl: urlCheck.url,
    qrStyleConfig: styleConfig,
    thumbnailDataUrl,
    createdAt: new Date().toISOString(),
  };

  // Enforce strict < 1 MB lightweight storage invariant
  const estimatedBytes = new Blob([JSON.stringify(record)]).size;
  if (estimatedBytes > MAX_RECORD_BYTES) {
    record.thumbnailDataUrl = '';
  }

  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    });
    return record;
  } catch {
    const updated = [record, ...existingList.filter((item) => item.id !== record.id)];
    writeFallbackList(updated);
    return record;
  }
}

export async function deleteVaultQr(id: string): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    });
  } catch {
    const existing = readFallbackList();
    writeFallbackList(existing.filter((item) => item.id !== id));
  }
}
