import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const DEFAULT_MAX_FILE_SIZE_BYTES = 2.5 * 1024 * 1024 * 1024; // 2.5 GB (> 1 GB supported)
const ENV_MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES);
const MAX_FILE_SIZE_BYTES =
  Number.isFinite(ENV_MAX_BYTES) && ENV_MAX_BYTES > 0
    ? ENV_MAX_BYTES
    : DEFAULT_MAX_FILE_SIZE_BYTES;
const DEFAULT_CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB chunks (safe for free hosting proxies)
const MAX_CHUNK_SIZE_BYTES = 16 * 1024 * 1024; // 16 MB hard cap per chunk
const CHUNK_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours idle TTL
const MAX_ALLOWED_VIEWS_CAP = 1_000_000;
const CLEANUP_INTERVAL_MS = 60 * 1000; // Every minute
const VIEW_GRANT_TTL_MS = 30 * 60 * 1000; // 30 minutes per counted visit / creator preview

const UPLOADS_DIR = path.resolve(__dirname, 'uploads');
const DATA_FILE = path.resolve(__dirname, 'data.json');
const LEGACY_METADATA_FILE = path.resolve(__dirname, 'data', 'metadata.json');

const ID_PATTERN = /^[A-Za-z0-9_-]{8,32}$/;
const STORED_NAME_PATTERN = /^[A-Za-z0-9_-]{8,32}\.[a-z0-9]{2,5}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const HOST_PATTERN = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

type MediaKind = 'image' | 'video';
type ExpirationKey = '1h' | '24h' | '7d' | 'never';
type StoredStatus = 'active' | 'paused' | 'deleted';
type EffectiveStatus = 'active' | 'paused' | 'limit_reached' | 'expired' | 'deleted';

interface AllowedMediaSpec {
  kind: MediaKind;
  extensions: readonly string[];
  canonicalExt: string;
}

// Strict allowlist of raster images & web-safe videos (SVG intentionally excluded)
const ALLOWED_MEDIA: Record<string, AllowedMediaSpec> = {
  'image/jpeg': { kind: 'image', extensions: ['.jpg', '.jpeg'], canonicalExt: '.jpg' },
  'image/png': { kind: 'image', extensions: ['.png'], canonicalExt: '.png' },
  'image/webp': { kind: 'image', extensions: ['.webp'], canonicalExt: '.webp' },
  'image/gif': { kind: 'image', extensions: ['.gif'], canonicalExt: '.gif' },
  'image/avif': { kind: 'image', extensions: ['.avif'], canonicalExt: '.avif' },
  'video/mp4': { kind: 'video', extensions: ['.mp4'], canonicalExt: '.mp4' },
  'video/webm': { kind: 'video', extensions: ['.webm'], canonicalExt: '.webm' },
  'video/quicktime': { kind: 'video', extensions: ['.mov'], canonicalExt: '.mov' },
};

const ALL_ALLOWED_EXTENSIONS = new Set(
  Object.values(ALLOWED_MEDIA).flatMap((spec) => spec.extensions)
);

const EXPIRATION_DURATIONS_MS: Record<ExpirationKey, number | null> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  never: null,
};

interface MediaRecord {
  id: string;
  storedName: string;
  originalName: string;
  mimeType: string;
  extension: string;
  kind: MediaKind;
  size: number;
  createdAt: string;
  expiresAt: string | null;
  expiresIn: ExpirationKey;
  currentViews: number;
  maxViews: number | null; // null = unlimited (∞)
  status: StoredStatus;
  deletedAt: string | null;
  createdByCreator: boolean;
  creatorIdHash: string | null;
  deleteTokenHash: string;
}

interface DataStoreSnapshot {
  media: MediaRecord[];
}

interface ViewGrant {
  mediaId: string;
  expiresAt: number;
  isCreatorPreview: boolean;
}

interface ChunkUploadSession {
  uploadId: string;
  tempFileName: string;
  tempPath: string;
  originalName: string;
  claimedMime: string;
  claimedKind: MediaKind;
  extension: string;
  expectedSize: number;
  receivedBytes: number;
  expiresIn: ExpirationKey;
  maxViews: number | null;
  creatorId: string | null;
  verifiedHeader: boolean;
  detectedMime: string | null;
  detectedKind: MediaKind | null;
  writing: boolean;
  createdAtMs: number;
  lastActivityMs: number;
}

class HttpError extends Error {
  statusCode: number;
  code?: string;
  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const records = new Map<string, MediaRecord>();
const viewGrants = new Map<string, ViewGrant>();
const chunkUploads = new Map<string, ChunkUploadSession>();
let writeChain: Promise<void> = Promise.resolve();

// --- Hashing & ownership helpers ---

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function verifyTokenHash(candidateToken: string, storedHashHex: string): boolean {
  const candidateBuf = Buffer.from(hashToken(candidateToken), 'hex');
  const storedBuf = Buffer.from(storedHashHex, 'hex');
  if (candidateBuf.length !== storedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateBuf, storedBuf);
}

function extractBearerToken(req: Request): string {
  const authHeader = req.get('authorization') || '';
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return match?.[1] || '';
}

function extractCreatorId(req: Request): string | null {
  const raw = req.get('x-creator-id')?.trim() || '';
  if (!raw || !TOKEN_PATTERN.test(raw)) return null;
  return raw;
}

function isOwnedByCreator(record: MediaRecord, creatorId: string | null): boolean {
  if (!creatorId || !record.createdByCreator || !record.creatorIdHash) {
    return false;
  }
  return verifyTokenHash(creatorId, record.creatorIdHash);
}

function issueViewGrant(mediaId: string, isCreatorPreview: boolean): string {
  const token = crypto.randomBytes(18).toString('base64url');
  viewGrants.set(token, {
    mediaId,
    expiresAt: Date.now() + VIEW_GRANT_TTL_MS,
    isCreatorPreview,
  });
  return token;
}

function getValidViewGrant(token: string | undefined, mediaId: string): ViewGrant | null {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  const grant = viewGrants.get(token);
  if (!grant) return null;
  if (grant.expiresAt <= Date.now()) {
    viewGrants.delete(token);
    return null;
  }
  if (grant.mediaId !== mediaId) return null;
  return grant;
}

function revokeGrantsForMedia(mediaId: string): void {
  for (const [token, grant] of viewGrants.entries()) {
    if (grant.mediaId === mediaId) {
      viewGrants.delete(token);
    }
  }
}

function pruneExpiredGrants(): void {
  const now = Date.now();
  for (const [token, grant] of viewGrants.entries()) {
    if (grant.expiresAt <= now) {
      viewGrants.delete(token);
    }
  }
}

// --- ID & file utilities ---

function generateMediaId(): string {
  for (let i = 0; i < 5; i++) {
    const id = crypto.randomBytes(9).toString('base64url');
    if (!records.has(id)) {
      return id;
    }
  }
  return crypto.randomBytes(12).toString('base64url');
}

function generateDeleteToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function sanitizeOriginalName(rawName: string, fallbackExt: string): string {
  const base = path.basename(rawName || '').normalize('NFC');
  const cleaned = base
    .replace(/[\x00-\x1f\x7f"\\/<>:|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `media${fallbackExt}`;
  }
  if (cleaned.length <= 120) {
    return cleaned;
  }
  const ext = path.extname(cleaned).slice(0, 12);
  const stem = cleaned.slice(0, 120 - ext.length).trim();
  return `${stem || 'media'}${ext || fallbackExt}`;
}

function resolveSafeUploadPath(storedName: string): string {
  if (!STORED_NAME_PATTERN.test(storedName)) {
    throw new HttpError(400, 'معرّف الملف المخزّن غير صالح.');
  }
  const resolved = path.resolve(UPLOADS_DIR, storedName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    throw new HttpError(400, 'مسار الملف غير صالح.');
  }
  return resolved;
}

async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await fsp.unlink(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      console.error('Failed to remove file:', code || 'unknown error');
    }
  }
}

function parseMaxViewsInput(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      trimmed === '' ||
      trimmed.toLowerCase() === 'unlimited' ||
      trimmed.toLowerCase() === 'null'
    ) {
      return null;
    }
    if (!/^\d+$/.test(trimmed)) {
      throw new HttpError(400, 'الحد الأقصى للمشاهدات يجب أن يكون رقماً صحيحاً موجباً.');
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ALLOWED_VIEWS_CAP) {
      throw new HttpError(
        400,
        `الحد الأقصى للمشاهدات يجب أن يكون بين 1 و ${MAX_ALLOWED_VIEWS_CAP.toLocaleString('en-US')}.`
      );
    }
    return parsed;
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_ALLOWED_VIEWS_CAP) {
      throw new HttpError(
        400,
        `الحد الأقصى للمشاهدات يجب أن يكون بين 1 و ${MAX_ALLOWED_VIEWS_CAP.toLocaleString('en-US')}.`
      );
    }
    return raw;
  }
  throw new HttpError(400, 'قيمة الحد الأقصى للمشاهدات غير صالحة.');
}

// --- Persistent JSON storage (data.json) ---

function normalizeLoadedRecord(item: unknown): MediaRecord | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as Record<string, unknown>;
  if (
    typeof rec.id !== 'string' ||
    !ID_PATTERN.test(rec.id) ||
    typeof rec.storedName !== 'string' ||
    !STORED_NAME_PATTERN.test(rec.storedName) ||
    typeof rec.mimeType !== 'string' ||
    !(rec.mimeType in ALLOWED_MEDIA) ||
    typeof rec.deleteTokenHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(rec.deleteTokenHash)
  ) {
    return null;
  }

  const rawStatus = rec.status;
  const status: StoredStatus =
    rawStatus === 'paused' || rawStatus === 'deleted' ? rawStatus : 'active';

  const currentViews =
    typeof rec.currentViews === 'number' &&
    Number.isFinite(rec.currentViews) &&
    rec.currentViews >= 0
      ? Math.floor(rec.currentViews)
      : 0;

  const maxViews =
    typeof rec.maxViews === 'number' &&
    Number.isSafeInteger(rec.maxViews) &&
    rec.maxViews >= 1 &&
    rec.maxViews <= MAX_ALLOWED_VIEWS_CAP
      ? rec.maxViews
      : null;

  const rawExpiresIn = rec.expiresIn;
  const expiresIn: ExpirationKey =
    typeof rawExpiresIn === 'string' && rawExpiresIn in EXPIRATION_DURATIONS_MS
      ? (rawExpiresIn as ExpirationKey)
      : rec.expiresAt
        ? '24h'
        : 'never';

  const creatorIdHash =
    typeof rec.creatorIdHash === 'string' && /^[a-f0-9]{64}$/.test(rec.creatorIdHash)
      ? rec.creatorIdHash
      : null;

  const createdByCreator = rec.createdByCreator === true && creatorIdHash !== null;

  const spec = ALLOWED_MEDIA[rec.mimeType];
  return {
    id: rec.id,
    storedName: rec.storedName,
    originalName:
      typeof rec.originalName === 'string' && rec.originalName.trim()
        ? rec.originalName.slice(0, 120)
        : `media${spec.canonicalExt}`,
    mimeType: rec.mimeType,
    extension:
      typeof rec.extension === 'string' && rec.extension.startsWith('.')
        ? rec.extension.toLowerCase()
        : spec.canonicalExt,
    kind: spec.kind,
    size: typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : 0,
    createdAt:
      typeof rec.createdAt === 'string' && !Number.isNaN(Date.parse(rec.createdAt))
        ? rec.createdAt
        : new Date().toISOString(),
    expiresAt:
      typeof rec.expiresAt === 'string' && !Number.isNaN(Date.parse(rec.expiresAt))
        ? rec.expiresAt
        : null,
    expiresIn,
    currentViews,
    maxViews,
    status,
    deletedAt: typeof rec.deletedAt === 'string' ? rec.deletedAt : null,
    createdByCreator,
    creatorIdHash,
    deleteTokenHash: rec.deleteTokenHash,
  };
}

function persistDataStore(): Promise<void> {
  const payload: DataStoreSnapshot = {
    media: Array.from(records.values()),
  };
  const snapshot = JSON.stringify(payload, null, 2);
  const tempFile = `${DATA_FILE}.${process.pid}.tmp`;
  writeChain = writeChain
    .then(async () => {
      await fsp.writeFile(tempFile, snapshot, 'utf8');
      await fsp.rename(tempFile, DATA_FILE);
    })
    .catch((err) => {
      console.error('Failed to persist data.json:', (err as Error).message);
    });
  return writeChain;
}

async function loadDataStore(): Promise<void> {
  let loadedFromMain = false;
  let shouldRewrite = false;
  try {
    const raw = await fsp.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as { adminPinHash?: unknown; media?: unknown };
      if ('adminPinHash' in obj) {
        shouldRewrite = true;
      }
      if (Array.isArray(obj.media)) {
        for (const item of obj.media) {
          const normalized = normalizeLoadedRecord(item);
          if (normalized) records.set(normalized.id, normalized);
        }
      }
      loadedFromMain = true;
    } else if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const normalized = normalizeLoadedRecord(item);
        if (normalized) records.set(normalized.id, normalized);
      }
      loadedFromMain = true;
      shouldRewrite = true;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      console.error('Failed to read data.json:', code || 'unknown error');
    }
  }

  if (shouldRewrite) {
    await persistDataStore();
  }

  if (!loadedFromMain) {
    try {
      const legacyRaw = await fsp.readFile(LEGACY_METADATA_FILE, 'utf8');
      const legacyParsed = JSON.parse(legacyRaw) as unknown;
      if (Array.isArray(legacyParsed)) {
        for (const item of legacyParsed) {
          const normalized = normalizeLoadedRecord(item);
          if (normalized) records.set(normalized.id, normalized);
        }
      }
    } catch {
      // No legacy metadata
    }
    await persistDataStore();
  }
}

function isExpired(record: MediaRecord, nowMs = Date.now()): boolean {
  if (!record.expiresAt) return false;
  const expiryMs = Date.parse(record.expiresAt);
  return Number.isFinite(expiryMs) && expiryMs <= nowMs;
}

function computeEffectiveStatus(record: MediaRecord, nowMs = Date.now()): EffectiveStatus {
  if (record.status === 'deleted') return 'deleted';
  if (isExpired(record, nowMs)) return 'expired';
  if (record.status === 'paused') return 'paused';
  if (record.maxViews !== null && record.currentViews >= record.maxViews) {
    return 'limit_reached';
  }
  return 'active';
}

async function permanentlyDeleteMedia(id: string): Promise<boolean> {
  const existing = records.get(id);
  if (!existing || existing.status === 'deleted') return false;

  revokeGrantsForMedia(id);
  try {
    const filePath = resolveSafeUploadPath(existing.storedName);
    await unlinkIfExists(filePath);
  } catch {
    // Ignore invalid path
  }

  existing.status = 'deleted';
  existing.deletedAt = new Date().toISOString();
  records.set(id, existing);
  await persistDataStore();
  return true;
}

async function pruneStaleChunkUploads(): Promise<void> {
  const now = Date.now();
  for (const [uploadId, session] of chunkUploads.entries()) {
    if (!session.writing && now - session.lastActivityMs > CHUNK_SESSION_TTL_MS) {
      chunkUploads.delete(uploadId);
      await unlinkIfExists(session.tempPath);
    }
  }

  // Clean up orphaned .tmp-upload-* files left behind by prior restarts
  try {
    const entries = await fsp.readdir(UPLOADS_DIR);
    const activeTemps = new Set(Array.from(chunkUploads.values()).map((s) => s.tempFileName));
    for (const name of entries) {
      if (!name.startsWith('.tmp-upload-') || activeTemps.has(name)) continue;
      const fullPath = path.resolve(UPLOADS_DIR, name);
      if (!fullPath.startsWith(UPLOADS_DIR + path.sep)) continue;
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat && now - stat.mtimeMs > CHUNK_SESSION_TTL_MS) {
        await unlinkIfExists(fullPath);
      }
    }
  } catch {
    // Ignore directory scan failures
  }
}

async function cleanupExpiredMedia(): Promise<number> {
  pruneExpiredGrants();
  await pruneStaleChunkUploads();
  const now = Date.now();
  let removedCount = 0;

  for (const [id, record] of records.entries()) {
    if (record.status === 'deleted') continue;
    if (isExpired(record, now)) {
      revokeGrantsForMedia(id);
      try {
        const filePath = resolveSafeUploadPath(record.storedName);
        await unlinkIfExists(filePath);
      } catch {
        // Ignore invalid path
      }
      record.status = 'deleted';
      record.deletedAt = new Date(now).toISOString();
      records.set(id, record);
      removedCount += 1;
    }
  }

  if (removedCount > 0) {
    await persistDataStore();
  }
  return removedCount;
}

async function checkFileExists(record: MediaRecord): Promise<boolean> {
  try {
    const filePath = resolveSafeUploadPath(record.storedName);
    await fsp.access(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

// --- Magic-byte signature verification ---

interface DetectedSignature {
  kind: MediaKind;
  mimeType: string;
}

async function detectMediaSignature(filePath: string): Promise<DetectedSignature | null> {
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(filePath, 'r');
    const buf = Buffer.alloc(32);
    const { bytesRead } = await handle.read(buf, 0, 32, 0);
    if (bytesRead < 8) return null;

    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return { kind: 'image', mimeType: 'image/jpeg' };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return { kind: 'image', mimeType: 'image/png' };
    }

    // GIF: GIF87a or GIF89a
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { kind: 'image', mimeType: 'image/gif' };
    }

    // WebP: RIFF....WEBP
    if (
      bytesRead >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return { kind: 'image', mimeType: 'image/webp' };
    }

    // WebM / Matroska EBML header: 1A 45 DF A3
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return { kind: 'video', mimeType: 'video/webm' };
    }

    // ISO Base Media File Format (MP4, MOV, AVIF): bytes 4..8 === 'ftyp'
    if (bytesRead >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const majorBrand = buf.subarray(8, 12).toString('ascii');
      const compatRegion = buf.subarray(16, bytesRead).toString('ascii');

      if (
        majorBrand === 'avif' ||
        majorBrand === 'avis' ||
        (majorBrand === 'mif1' && compatRegion.includes('avif'))
      ) {
        return { kind: 'image', mimeType: 'image/avif' };
      }

      if (majorBrand === 'qt  ') {
        return { kind: 'video', mimeType: 'video/quicktime' };
      }

      const blockedBrands = new Set([
        'M4A ', 'M4B ', 'M4P ', 'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis',
      ]);
      if (blockedBrands.has(majorBrand)) {
        return null;
      }

      const knownMp4Brands = new Set([
        'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6',
        'mp41', 'mp42', 'mp71', 'avc1', 'av01', 'M4V ',
        'M4VP', 'dash', '3gp4', '3gp5', '3gp6', '3g2a',
        'f4v ', 'MSNV', 'NDAS', 'NDSC', 'NDSH', 'NDSM',
        'NDSP', 'NDSS', 'NDXC', 'NDXH', 'NDXM', 'NDXP',
        'NDXS', 'XAVC', 'nvr1',
      ]);
      if (
        knownMp4Brands.has(majorBrand) ||
        compatRegion.includes('mp4') ||
        compatRegion.includes('isom')
      ) {
        return { kind: 'video', mimeType: 'video/mp4' };
      }
    }

    return null;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

function resolvePublicOrigin(req: Request): string {
  const rawHost =
    req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host')?.trim() || '';
  if (rawHost && HOST_PATTERN.test(rawHost)) {
    const rawProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
    const proto =
      rawProto === 'https' || rawProto === 'http' ? rawProto : isLocal ? 'http' : 'https';
    return `${proto}://${rawHost}`;
  }

  const configured = process.env.APP_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Fallback below
    }
  }

  return `http://localhost:${PORT}`;
}

async function generateQrDataUrl(targetUrl: string): Promise<string> {
  return QRCode.toDataURL(targetUrl, {
    type: 'image/png',
    width: 640,
    margin: 3,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0b0f0d',
      light: '#ffffff',
    },
  });
}

function buildMediaPayload(
  record: MediaRecord,
  origin: string,
  options: { qrDataUrl?: string; grantToken?: string }
) {
  const viewerPath = `/v/${record.id}`;
  const query = options.grantToken ? `?vt=${encodeURIComponent(options.grantToken)}` : '';
  const downloadQuery = options.grantToken
    ? `?vt=${encodeURIComponent(options.grantToken)}&download=1`
    : '?download=1';
  const effectiveStatus = computeEffectiveStatus(record);

  return {
    id: record.id,
    kind: record.kind,
    mimeType: record.mimeType,
    extension: record.extension,
    originalName: record.originalName,
    size: record.size,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    expiresIn: record.expiresIn,
    currentViews: record.currentViews,
    maxViews: record.maxViews,
    status: record.status,
    effectiveStatus,
    deletedAt: record.deletedAt,
    createdByCreator: record.createdByCreator,
    viewerPath,
    viewerUrl: `${origin}${viewerPath}`,
    mediaUrl: `/api/media/${record.id}/raw${query}`,
    downloadUrl: `/api/media/${record.id}/raw${downloadQuery}`,
    qrPngUrl: `/api/media/${record.id}/qr.png`,
    qrSvgUrl: `/api/media/${record.id}/qr.svg`,
    qrDataUrl: options.qrDataUrl ?? '',
  };
}

// Lightweight sliding-window in-memory rate limiter
function createRateLimiter(maxRequests: number, windowMs: number, message: string) {
  const buckets = new Map<string, number[]>();

  const pruneTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const recent = timestamps.filter((t) => t > cutoff);
      if (recent.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, recent);
      }
    }
  }, windowMs);
  pruneTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: message });
      return;
    }
    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}

function buildContentDisposition(originalName: string, download: boolean): string {
  const asciiFallback =
    originalName
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;]/g, '_')
      .trim() || 'media';
  const encoded = encodeURIComponent(originalName).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  const type = download ? 'attachment' : 'inline';
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

interface UploadRequest extends Request {
  generatedMediaId?: string;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const spec = ALLOWED_MEDIA[file.mimetype.toLowerCase()];
    const safeExt = spec && spec.extensions.includes(ext) ? ext : spec?.canonicalExt || '';
    if (!safeExt) {
      cb(new HttpError(400, 'امتداد الملف غير مدعوم.'), '');
      return;
    }
    const id = generateMediaId();
    (req as UploadRequest).generatedMediaId = id;
    cb(null, `${id}${safeExt}`);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
    fields: 10,
    fieldSize: 1024,
  },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase().trim();
    const ext = path.extname(file.originalname || '').toLowerCase().trim();

    if (mime === 'image/svg+xml' || ext === '.svg') {
      cb(
        new HttpError(
          400,
          'ملفات SVG محظورة لأسباب أمنية. يرجى رفع صورة أو فيديو بصيغة JPG أو PNG أو WebP أو GIF أو AVIF أو MP4 أو WebM أو MOV.'
        )
      );
      return;
    }

    if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
      cb(
        new HttpError(
          400,
          'يُسمح برفع الصور ومقاطع الفيديو فقط. المستندات والملفات الصوتية والمضغوطة غير مدعومة.'
        )
      );
      return;
    }

    const spec = ALLOWED_MEDIA[mime];
    if (!spec || !ALL_ALLOWED_EXTENSIONS.has(ext) || !spec.extensions.includes(ext)) {
      cb(
        new HttpError(
          400,
          'صيغة الملف غير مدعومة. الصيغ المسموحة: JPG، JPEG، PNG، WebP، GIF، AVIF، MP4، WebM، MOV.'
        )
      );
      return;
    }

    cb(null, true);
  },
});

async function startServer(): Promise<void> {
  await loadDataStore();
  await cleanupExpiredMedia();

  const cleanupTimer = setInterval(() => {
    void cleanupExpiredMedia();
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers (avoid X-Frame-Options so preview iframes work cleanly)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  const uploadLimiter = createRateLimiter(
    40,
    15 * 60 * 1000,
    'تم تجاوز عدد محاولات الرفع المسموحة. يرجى الانتظار بضع دقائق ثم المحاولة مجدداً.'
  );
  const deleteLimiter = createRateLimiter(
    60,
    15 * 60 * 1000,
    'تم تجاوز عدد طلبات الحذف. يرجى الانتظار بضع دقائق ثم المحاولة مجدداً.'
  );
  const manageLimiter = createRateLimiter(
    180,
    15 * 60 * 1000,
    'طلبات كثيرة جداً. يرجى الانتظار لحظات ثم المحاولة مجدداً.'
  );

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      chunkSizeBytes: DEFAULT_CHUNK_SIZE_BYTES,
    });
  });

  // Validate website URL and optionally generate QR on the server
  app.post('/api/qr/website', manageLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!rawUrl) {
        res.status(400).json({ error: 'يرجى إدخال رابط موقع صالح.' });
        return;
      }
      const lower = rawUrl.toLowerCase();
      if (
        lower.startsWith('javascript:') ||
        lower.startsWith('data:') ||
        lower.startsWith('vbscript:') ||
        lower.startsWith('file:')
      ) {
        res.status(400).json({ error: 'رابط غير مسموح به. استخدم http:// أو https:// فقط.' });
        return;
      }
      const candidate = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        res.status(400).json({ error: 'صيغة الرابط غير صالحة.' });
        return;
      }
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.href.length > 2000) {
        res.status(400).json({ error: 'يُسمح فقط بروابط الويب الصالحة (http/https).' });
        return;
      }

      const qrDataUrl = await QRCode.toDataURL(parsed.href, {
        type: 'image/png',
        width: 1024,
        margin: 4,
        errorCorrectionLevel: 'H',
      });
      const svgString = await QRCode.toString(parsed.href, {
        type: 'svg',
        margin: 4,
        errorCorrectionLevel: 'H',
      });

      res.json({
        url: parsed.href,
        qrDataUrl,
        svg: svgString,
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // Direct Creator QR Links Management Routes (No password wall — scoped to
  // the browser's persistent creator ID hashed in data.json)
  // =========================================================================

  app.get('/api/links', manageLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      await cleanupExpiredMedia();

      const creatorId = extractCreatorId(req);
      if (!creatorId) {
        res.json({
          items: [],
          summary: {
            total: 0,
            active: 0,
            paused: 0,
            limitReached: 0,
            deleted: 0,
            totalViews: 0,
          },
        });
        return;
      }

      const origin = resolvePublicOrigin(req);
      const includeDeleted = req.query.includeDeleted === '1';

      const ownedRecords = Array.from(records.values()).filter((rec) =>
        isOwnedByCreator(rec, creatorId)
      );

      const sorted = ownedRecords
        .filter((rec) => includeDeleted || rec.status !== 'deleted')
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

      const items = sorted.map((rec) => {
        const previewGrant = rec.status !== 'deleted' ? issueViewGrant(rec.id, true) : undefined;
        return buildMediaPayload(rec, origin, { grantToken: previewGrant });
      });

      const nonDeleted = ownedRecords.filter((r) => r.status !== 'deleted');
      const summary = {
        total: nonDeleted.length,
        active: nonDeleted.filter((r) => computeEffectiveStatus(r) === 'active').length,
        paused: nonDeleted.filter((r) => computeEffectiveStatus(r) === 'paused').length,
        limitReached: nonDeleted.filter((r) => computeEffectiveStatus(r) === 'limit_reached')
          .length,
        deleted: ownedRecords.length - nonDeleted.length,
        totalViews: nonDeleted.reduce((sum, r) => sum + r.currentViews, 0),
      };

      res.json({ items, summary });
    } catch (err) {
      next(err);
    }
  });

  // Fetch QR code preview for a creator's link (does not increment views)
  app.get('/api/links/:id/qr', manageLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const id = req.params.id;
      const creatorId = extractCreatorId(req);
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الرابط غير موجود.' });
        return;
      }
      const record = records.get(id);
      if (!record || record.status === 'deleted' || !isOwnedByCreator(record, creatorId)) {
        res.status(404).json({ error: 'الرابط غير موجود أو تم حذفه.' });
        return;
      }
      const origin = resolvePublicOrigin(req);
      const viewerUrl = `${origin}/v/${record.id}`;
      const qrDataUrl = await generateQrDataUrl(viewerUrl);
      res.json({ viewerUrl, qrDataUrl, qrPngUrl: `/api/media/${record.id}/qr.png` });
    } catch (err) {
      next(err);
    }
  });

  // Pause/resume link, edit maxViews, or switch expiration to forever
  app.patch('/api/links/:id', manageLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const id = req.params.id;
      const creatorId = extractCreatorId(req);
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الرابط غير موجود.' });
        return;
      }
      const record = records.get(id);
      if (!record || record.status === 'deleted' || !isOwnedByCreator(record, creatorId)) {
        res.status(404).json({ error: 'هذا الرابط غير موجود أو لا يمكنك تعديله.' });
        return;
      }

      if (isExpired(record)) {
        await permanentlyDeleteMedia(id);
        res.status(410).json({ error: 'انتهت صلاحية هذا الرابط وتم حذفه.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;

      if ('status' in body) {
        if (body.status !== 'active' && body.status !== 'paused') {
          res.status(400).json({ error: 'الحالة المطلوبة غير صالحة.' });
          return;
        }
        record.status = body.status;
        if (body.status === 'paused') {
          // Immediately terminate active visitor playback grants
          for (const [token, grant] of viewGrants.entries()) {
            if (grant.mediaId === id && !grant.isCreatorPreview) {
              viewGrants.delete(token);
            }
          }
        }
      }

      if ('maxViews' in body) {
        record.maxViews = parseMaxViewsInput(body.maxViews);
      }

      if ('neverExpire' in body && body.neverExpire === true) {
        record.expiresAt = null;
        record.expiresIn = 'never';
      } else if ('expiresIn' in body && typeof body.expiresIn === 'string') {
        const key = body.expiresIn.trim();
        if (!(key in EXPIRATION_DURATIONS_MS)) {
          res.status(400).json({ error: 'خيار مدة الصلاحية غير صالح.' });
          return;
        }
        const typedKey = key as ExpirationKey;
        const durationMs = EXPIRATION_DURATIONS_MS[typedKey];
        record.expiresIn = typedKey;
        record.expiresAt = durationMs ? new Date(Date.now() + durationMs).toISOString() : null;
      }

      records.set(id, record);
      await persistDataStore();

      const origin = resolvePublicOrigin(req);
      const previewGrant = issueViewGrant(record.id, true);
      res.json({ item: buildMediaPayload(record, origin, { grantToken: previewGrant }) });
    } catch (err) {
      next(err);
    }
  });

  // Permanently delete a link created by this browser
  app.delete('/api/links/:id', deleteLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const id = req.params.id;
      const creatorId = extractCreatorId(req);
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الرابط غير موجود.' });
        return;
      }
      const record = records.get(id);
      if (!record || record.status === 'deleted' || !isOwnedByCreator(record, creatorId)) {
        res.status(404).json({ error: 'هذا الملف غير موجود أو تم حذفه مسبقاً.' });
        return;
      }
      await permanentlyDeleteMedia(id);
      res.json({ deleted: true, id });
    } catch (err) {
      next(err);
    }
  });

  // Clear deleted-history records belonging to this creator from data.json
  app.post('/api/links/purge-deleted', manageLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const creatorId = extractCreatorId(req);
      let purged = 0;
      if (creatorId) {
        for (const [id, rec] of records.entries()) {
          if (rec.status === 'deleted' && isOwnedByCreator(rec, creatorId)) {
            records.delete(id);
            purged += 1;
          }
        }
        if (purged > 0) {
          await persistDataStore();
        }
      }
      res.json({ purged });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // Streaming Chunked Large-File Upload Routes (> 1 GB Safe on Free Hosting)
  // =========================================================================

  app.post('/api/uploads/init', uploadLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = (req.body || {}) as Record<string, unknown>;
      const rawName = typeof body.fileName === 'string' ? body.fileName.trim() : '';
      const rawMime = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : '';
      const fileSize = typeof body.fileSize === 'number' ? body.fileSize : Number(body.fileSize);

      if (!rawName || !Number.isFinite(fileSize) || fileSize <= 0) {
        res.status(400).json({ error: 'بيانات الملف غير مكتملة أو الملف فارغ.' });
        return;
      }

      if (fileSize > MAX_FILE_SIZE_BYTES) {
        const maxGb = (MAX_FILE_SIZE_BYTES / (1024 * 1024 * 1024)).toFixed(1);
        res.status(413).json({
          code: 'FILE_TOO_LARGE',
          error: `يتجاوز الملف الحد الأقصى المسموح به على الخادم (${maxGb} جيجابايت).`,
        });
        return;
      }

      const ext = path.extname(rawName).toLowerCase().trim();
      if (rawMime === 'image/svg+xml' || ext === '.svg') {
        res.status(400).json({
          error:
            'ملفات SVG محظورة لأسباب أمنية. يرجى رفع صورة أو فيديو بصيغة JPG أو PNG أو WebP أو GIF أو AVIF أو MP4 أو WebM أو MOV.',
        });
        return;
      }

      if (!rawMime.startsWith('image/') && !rawMime.startsWith('video/')) {
        res.status(400).json({
          error:
            'يُسمح برفع الصور ومقاطع الفيديو فقط. المستندات والملفات الصوتية والمضغوطة غير مدعومة.',
        });
        return;
      }

      const spec = ALLOWED_MEDIA[rawMime];
      if (!spec || !ALL_ALLOWED_EXTENSIONS.has(ext) || !spec.extensions.includes(ext)) {
        res.status(400).json({
          error:
            'صيغة الملف غير مدعومة. الصيغ المسموحة: JPG، JPEG، PNG، WebP، GIF، AVIF، MP4، WebM، MOV.',
        });
        return;
      }

      // Check available disk space before accepting gigabyte-scale uploads
      try {
        const stats = await fsp.statfs(UPLOADS_DIR);
        const freeBytes = Number(stats.bavail) * Number(stats.bsize);
        const safetyMargin = 64 * 1024 * 1024;
        if (Number.isFinite(freeBytes) && freeBytes < fileSize + safetyMargin) {
          const freeMb = Math.max(0, Math.floor(freeBytes / (1024 * 1024)));
          res.status(507).json({
            code: 'INSUFFICIENT_STORAGE',
            error: `المساحة المتاحة على الخادم غير كافية لهذا الملف (المتبقي تقريباً ${freeMb} ميجابايت).`,
          });
          return;
        }
      } catch {
        // Continue if filesystem doesn't expose statfs
      }

      const maxViews = parseMaxViewsInput(body.maxViews);
      const isNeverExpire =
        body.neverExpire === true || body.neverExpire === 'true' || body.neverExpire === '1';
      const rawExpires = typeof body.expiresIn === 'string' ? body.expiresIn.trim() : 'never';
      const expiresIn: ExpirationKey = isNeverExpire
        ? 'never'
        : rawExpires in EXPIRATION_DURATIONS_MS
          ? (rawExpires as ExpirationKey)
          : '24h';

      const uploadId = crypto.randomBytes(12).toString('base64url');
      const safeExt = spec.extensions.includes(ext) ? ext : spec.canonicalExt;
      const tempFileName = `.tmp-upload-${uploadId}${safeExt}`;
      const tempPath = path.resolve(UPLOADS_DIR, tempFileName);
      if (!tempPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'مسار التخزين غير صالح.' });
        return;
      }

      await fsp.writeFile(tempPath, Buffer.alloc(0));

      const nowMs = Date.now();
      chunkUploads.set(uploadId, {
        uploadId,
        tempFileName,
        tempPath,
        originalName: sanitizeOriginalName(rawName, safeExt),
        claimedMime: rawMime,
        claimedKind: spec.kind,
        extension: safeExt,
        expectedSize: fileSize,
        receivedBytes: 0,
        expiresIn,
        maxViews,
        creatorId: extractCreatorId(req),
        verifiedHeader: false,
        detectedMime: null,
        detectedKind: null,
        writing: false,
        createdAtMs: nowMs,
        lastActivityMs: nowMs,
      });

      res.status(201).json({
        uploadId,
        chunkSize: DEFAULT_CHUNK_SIZE_BYTES,
        maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      });
    } catch (err) {
      next(err);
    }
  });

  // Stream raw binary chunk straight to disk at exact byte offset (constant minimal RAM)
  app.put('/api/uploads/:uploadId/chunk', async (req, res, next) => {
    const uploadId = req.params.uploadId;
    if (!TOKEN_PATTERN.test(uploadId)) {
      res.status(404).json({ error: 'جلسة الرفع غير صالحة.' });
      return;
    }

    const session = chunkUploads.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'انتهت جلسة الرفع أو تم إلغاؤها.' });
      return;
    }

    if (session.writing) {
      res.status(409).json({ error: 'يوجد جزء قيد الكتابة حالياً لهذه الجلسة.' });
      return;
    }

    const offset = Number(req.query.offset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > session.expectedSize) {
      res.status(400).json({ error: 'إزاحة الجزء (offset) غير صالحة.' });
      return;
    }

    // Allow exact sequential append OR idempotent retry of an interrupted offset <= receivedBytes
    if (offset > session.receivedBytes) {
      res.status(409).json({
        error: 'ترتيب أجزاء الرفع غير متسلسل.',
        receivedBytes: session.receivedBytes,
      });
      return;
    }

    session.writing = true;
    session.lastActivityMs = Date.now();

    let handle: fsp.FileHandle | null = null;
    let chunkBytes = 0;
    let writePos = offset;
    let aborted = false;

    try {
      handle = await fsp.open(session.tempPath, 'r+');

      for await (const rawBuf of req) {
        const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
        chunkBytes += buf.length;

        if (chunkBytes > MAX_CHUNK_SIZE_BYTES) {
          aborted = true;
          throw new HttpError(413, 'حجم الجزء يتجاوز الحد المسموح به للخادم.');
        }

        if (writePos + buf.length > session.expectedSize) {
          aborted = true;
          throw new HttpError(400, 'حجم البيانات المرسلة يتجاوز الحجم المتوقع للملف.');
        }

        let written = 0;
        while (written < buf.length) {
          const result = await handle.write(buf, written, buf.length - written, writePos + written);
          written += result.bytesWritten;
        }
        writePos += buf.length;
      }

      await handle.close();
      handle = null;

      if (writePos > session.receivedBytes) {
        session.receivedBytes = writePos;
      }
      session.lastActivityMs = Date.now();

      // Verify media magic bytes as soon as the initial header arrives (reject fake multi-GB files early!)
      if (!session.verifiedHeader && session.receivedBytes >= 32) {
        const detected = await detectMediaSignature(session.tempPath);
        if (!detected || detected.kind !== session.claimedKind) {
          chunkUploads.delete(uploadId);
          await unlinkIfExists(session.tempPath);
          res.status(400).json({
            error:
              'محتوى الملف لا يطابق صورة أو فيديو صالحاً. تم إيقاف الرفع فوراً لحماية الخادم.',
          });
          return;
        }
        session.verifiedHeader = true;
        session.detectedMime = detected.mimeType;
        session.detectedKind = detected.kind;
      }

      res.json({
        ok: true,
        receivedBytes: session.receivedBytes,
      });
    } catch (err) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      const fsCode = (err as NodeJS.ErrnoException)?.code;
      if (fsCode === 'ENOSPC') {
        chunkUploads.delete(uploadId);
        await unlinkIfExists(session.tempPath);
        res.status(507).json({
          code: 'INSUFFICIENT_STORAGE',
          error: 'نفدت المساحة التخزينية المتاحة على الخادم أثناء رفع الملف.',
        });
        return;
      }
      if (!aborted && !res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof HttpError && !res.headersSent) {
        res.status(err.statusCode).json({ error: err.message });
      }
    } finally {
      if (chunkUploads.has(uploadId)) {
        session.writing = false;
      }
    }
  });

  app.post('/api/uploads/:uploadId/complete', async (req, res, next) => {
    const uploadId = req.params.uploadId;
    if (!TOKEN_PATTERN.test(uploadId)) {
      res.status(404).json({ error: 'جلسة الرفع غير صالحة.' });
      return;
    }

    const session = chunkUploads.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'انتهت جلسة الرفع أو تم إلغاؤها.' });
      return;
    }

    if (session.writing) {
      res.status(409).json({ error: 'لا يزال هناك جزء قيد الكتابة. انتظر لحظة وحاول مجدداً.' });
      return;
    }

    try {
      res.setHeader('Cache-Control', 'no-store');
      const stat = await fsp.stat(session.tempPath).catch(() => null);
      if (!stat || stat.size !== session.expectedSize || session.receivedBytes !== session.expectedSize) {
        res.status(400).json({
          error: 'لم تكتمل جميع أجزاء الملف بعد.',
          receivedBytes: session.receivedBytes,
          expectedSize: session.expectedSize,
        });
        return;
      }

      const detected = await detectMediaSignature(session.tempPath);
      if (!detected || detected.kind !== session.claimedKind) {
        chunkUploads.delete(uploadId);
        await unlinkIfExists(session.tempPath);
        res.status(400).json({
          error:
            'محتوى الملف لا يطابق صورة أو فيديو صالحاً. يرجى رفع ملف أصلي بصيغة مدعومة.',
        });
        return;
      }

      const mediaId = generateMediaId();
      const storedName = `${mediaId}${session.extension}`;
      const finalPath = resolveSafeUploadPath(storedName);

      await fsp.rename(session.tempPath, finalPath);
      chunkUploads.delete(uploadId);

      const durationMs = EXPIRATION_DURATIONS_MS[session.expiresIn];
      const now = new Date();
      const expiresAt = durationMs ? new Date(now.getTime() + durationMs).toISOString() : null;
      const deleteToken = generateDeleteToken();

      const record: MediaRecord = {
        id: mediaId,
        storedName,
        originalName: session.originalName,
        mimeType: detected.mimeType,
        extension: session.extension,
        kind: detected.kind,
        size: stat.size,
        createdAt: now.toISOString(),
        expiresAt,
        expiresIn: session.expiresIn,
        currentViews: 0,
        maxViews: session.maxViews,
        status: 'active',
        deletedAt: null,
        createdByCreator: session.creatorId !== null,
        creatorIdHash: session.creatorId ? hashToken(session.creatorId) : null,
        deleteTokenHash: hashToken(deleteToken),
      };

      records.set(mediaId, record);
      await persistDataStore();

      const origin = resolvePublicOrigin(req);
      const viewerUrl = `${origin}/v/${mediaId}`;
      const qrDataUrl = await generateQrDataUrl(viewerUrl);
      const previewGrant = issueViewGrant(mediaId, true);

      res.status(201).json({
        ...buildMediaPayload(record, origin, { qrDataUrl, grantToken: previewGrant }),
        deleteToken,
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/uploads/:uploadId', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const uploadId = req.params.uploadId;
      if (!TOKEN_PATTERN.test(uploadId)) {
        res.status(404).json({ error: 'جلسة الرفع غير صالحة.' });
        return;
      }
      const session = chunkUploads.get(uploadId);
      if (session) {
        chunkUploads.delete(uploadId);
        await unlinkIfExists(session.tempPath);
      }
      res.json({ cancelled: true });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // Public Single-Request Upload & Direct Viewer Routes
  // =========================================================================

  app.post(
    '/api/upload',
    uploadLimiter,
    (req, res, next) => {
      uploadMiddleware.single('media')(req, res, (err: unknown) => {
        if (err) {
          next(err);
          return;
        }
        next();
      });
    },
    async (req: Request, res: Response, next: NextFunction) => {
      res.setHeader('Cache-Control', 'no-store');
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'لم يتم استلام أي ملف. يرجى اختيار صورة أو فيديو.' });
        return;
      }

      const uploadedPath = path.resolve(file.path);
      if (!uploadedPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'وجهة الرفع غير صالحة.' });
        return;
      }

      try {
        if (file.size === 0) {
          await unlinkIfExists(uploadedPath);
          res.status(400).json({ error: 'الملف المرفوع فارغ.' });
          return;
        }

        const claimedSpec = ALLOWED_MEDIA[file.mimetype.toLowerCase()];
        if (!claimedSpec) {
          await unlinkIfExists(uploadedPath);
          res.status(400).json({ error: 'نوع الملف غير مدعوم.' });
          return;
        }

        // Magic-byte signature check prevents renamed non-media files
        const detected = await detectMediaSignature(uploadedPath);
        if (!detected || detected.kind !== claimedSpec.kind) {
          await unlinkIfExists(uploadedPath);
          res.status(400).json({
            error:
              'محتوى الملف لا يطابق صورة أو فيديو صالحاً. يرجى رفع ملف أصلي بصيغة JPG أو PNG أو WebP أو GIF أو AVIF أو MP4 أو WebM أو MOV.',
          });
          return;
        }

        const maxViews = parseMaxViewsInput(req.body?.maxViews);

        const rawNeverExpire = req.body?.neverExpire;
        const isNeverExpire =
          rawNeverExpire === 'true' || rawNeverExpire === '1' || rawNeverExpire === true;

        const rawExpires =
          typeof req.body?.expiresIn === 'string' ? req.body.expiresIn.trim() : 'never';
        const expiresIn: ExpirationKey = isNeverExpire
          ? 'never'
          : rawExpires in EXPIRATION_DURATIONS_MS
            ? (rawExpires as ExpirationKey)
            : '24h';

        const durationMs = EXPIRATION_DURATIONS_MS[expiresIn];
        const now = new Date();
        const expiresAt = durationMs ? new Date(now.getTime() + durationMs).toISOString() : null;

        const id = (req as UploadRequest).generatedMediaId || path.parse(file.filename).name;
        const storedExt = path.extname(file.filename).toLowerCase();
        const deleteToken = generateDeleteToken();
        const creatorId = extractCreatorId(req);

        const record: MediaRecord = {
          id,
          storedName: file.filename,
          originalName: sanitizeOriginalName(file.originalname, storedExt),
          mimeType: detected.mimeType,
          extension: storedExt,
          kind: detected.kind,
          size: file.size,
          createdAt: now.toISOString(),
          expiresAt,
          expiresIn,
          currentViews: 0,
          maxViews,
          status: 'active',
          deletedAt: null,
          createdByCreator: creatorId !== null,
          creatorIdHash: creatorId ? hashToken(creatorId) : null,
          deleteTokenHash: hashToken(deleteToken),
        };

        records.set(id, record);
        await persistDataStore();

        const origin = resolvePublicOrigin(req);
        const viewerUrl = `${origin}/v/${id}`;
        const qrDataUrl = await generateQrDataUrl(viewerUrl);
        // Non-counting preview grant so uploader's own preview stays at 0 views
        const previewGrant = issueViewGrant(id, true);

        res.status(201).json({
          ...buildMediaPayload(record, origin, { qrDataUrl, grantToken: previewGrant }),
          deleteToken,
        });
      } catch (err) {
        await unlinkIfExists(uploadedPath);
        next(err);
      }
    }
  );

  // Visitor access to /v/:id — accurately increments currentViews while Active
  app.get('/api/media/:id', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const id = req.params.id;
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({
          code: 'NOT_FOUND',
          error: 'هذا الرابط غير موجود أو تم حذفه.',
        });
        return;
      }

      const record = records.get(id);
      if (!record) {
        res.status(404).json({
          code: 'NOT_FOUND',
          error: 'هذا الرابط غير موجود أو تم حذفه.',
        });
        return;
      }

      if (record.status === 'deleted') {
        res.status(404).json({
          code: 'DELETED',
          error: 'تم حذف هذا الملف نهائياً من قِبل المالك.',
        });
        return;
      }

      if (isExpired(record)) {
        await permanentlyDeleteMedia(id);
        res.status(410).json({
          code: 'EXPIRED',
          error: 'انتهت صلاحية هذا الرابط وتم حذف الملف تلقائياً.',
        });
        return;
      }

      if (record.status === 'paused') {
        res.status(423).json({
          code: 'PAUSED',
          error: 'هذا الرابط معطّل مؤقتاً من قِبل المالك',
        });
        return;
      }

      const existsOnDisk = await checkFileExists(record);
      if (!existsOnDisk) {
        record.status = 'deleted';
        record.deletedAt = new Date().toISOString();
        await persistDataStore();
        res.status(404).json({
          code: 'DELETED',
          error: 'هذا الملف غير متوفر أو تم حذفه.',
        });
        return;
      }

      if (record.maxViews !== null && record.currentViews >= record.maxViews) {
        res.status(410).json({
          code: 'LIMIT_REACHED',
          error: 'تم الوصول للحد الأقصى للمشاهدات',
          currentViews: record.currentViews,
          maxViews: record.maxViews,
        });
        return;
      }

      record.currentViews += 1;
      records.set(id, record);
      await persistDataStore();

      const origin = resolvePublicOrigin(req);
      const viewerUrl = `${origin}/v/${record.id}`;
      const qrDataUrl = await generateQrDataUrl(viewerUrl);
      const grantToken = issueViewGrant(record.id, false);

      res.json(buildMediaPayload(record, origin, { qrDataUrl, grantToken }));
    } catch (err) {
      next(err);
    }
  });

  // Stream raw image or video safely with HTTP Range support for video seeking
  app.get('/api/media/:id/raw', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الملف غير موجود.' });
        return;
      }

      const record = records.get(id);
      if (!record || record.status === 'deleted') {
        res.status(404).json({ error: 'تم حذف هذا الملف نهائياً.' });
        return;
      }

      if (isExpired(record)) {
        await permanentlyDeleteMedia(id);
        res.status(410).json({ error: 'انتهت صلاحية هذا الرابط.' });
        return;
      }

      const grantParam = typeof req.query.vt === 'string' ? req.query.vt : undefined;
      const grant = getValidViewGrant(grantParam, id);
      const creatorId = extractCreatorId(req);
      const isCreatorPreview =
        Boolean(grant?.isCreatorPreview) || isOwnedByCreator(record, creatorId);

      // Creator thumbnails still load while paused; visitors are immediately blocked
      if (record.status === 'paused' && !isCreatorPreview) {
        res.status(423).json({
          code: 'PAUSED',
          error: 'هذا الرابط معطّل مؤقتاً من قِبل المالك',
        });
        return;
      }

      if (!grant && !isCreatorPreview) {
        if (record.maxViews !== null && record.currentViews >= record.maxViews) {
          res.status(410).json({
            code: 'LIMIT_REACHED',
            error: 'تم الوصول للحد الأقصى للمشاهدات',
          });
          return;
        }
        if (record.maxViews !== null) {
          res.status(403).json({
            error: 'يرجى فتح الرابط عبر صفحة العرض الرسمية لمشاهدة هذا الملف.',
          });
          return;
        }
      }

      const existsOnDisk = await checkFileExists(record);
      if (!existsOnDisk) {
        res.status(404).json({ error: 'الملف غير متوفر.' });
        return;
      }

      const filePath = resolveSafeUploadPath(record.storedName);
      const isDownload = req.query.download === '1';

      res.setHeader('Content-Type', record.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self'; media-src 'self'; sandbox"
      );
      res.setHeader('Content-Disposition', buildContentDisposition(record.originalName, isDownload));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Accept-Ranges', 'bytes');

      res.sendFile(filePath, (err) => {
        if (err && !res.headersSent) {
          next(err);
        }
      });
    } catch (err) {
      next(err);
    }
  });

  // High-resolution downloadable PNG QR code pointing to /v/:id
  app.get('/api/media/:id/qr.png', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الملف غير موجود.' });
        return;
      }
      const record = records.get(id);
      if (!record || record.status === 'deleted' || isExpired(record)) {
        res.status(404).json({ error: 'الملف غير موجود أو منتهي الصلاحية.' });
        return;
      }

      const origin = resolvePublicOrigin(req);
      const viewerUrl = `${origin}/v/${record.id}`;
      const pngBuffer = await QRCode.toBuffer(viewerUrl, {
        type: 'png',
        width: 1024,
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0b0f0d',
          light: '#ffffff',
        },
      });

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="frameqr-${record.id}.png"`);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(pngBuffer);
    } catch (err) {
      next(err);
    }
  });

  // Downloadable vector SVG QR code pointing to /v/:id
  app.get('/api/media/:id/qr.svg', async (req, res, next) => {
    try {
      const id = req.params.id;
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'الملف غير موجود.' });
        return;
      }
      const record = records.get(id);
      if (!record || record.status === 'deleted' || isExpired(record)) {
        res.status(404).json({ error: 'الملف غير موجود أو منتهي الصلاحية.' });
        return;
      }

      const origin = resolvePublicOrigin(req);
      const viewerUrl = `${origin}/v/${record.id}`;
      const svgString = await QRCode.toString(viewerUrl, {
        type: 'svg',
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0b0f0d',
          light: '#ffffff',
        },
      });

      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="frameqr-${record.id}.svg"`);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(svgString);
    } catch (err) {
      next(err);
    }
  });

  // Per-file owner-token permanent media deletion (works from any device with the delete key)
  app.delete('/api/media/:id', deleteLimiter, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const id = req.params.id;
      if (!ID_PATTERN.test(id)) {
        res.status(404).json({ error: 'هذا الملف غير موجود.' });
        return;
      }

      const providedToken = extractBearerToken(req);
      if (!providedToken || !TOKEN_PATTERN.test(providedToken)) {
        res.status(401).json({
          error: 'مطلوب مفتاح حذف صالح من المالك لإتمام عملية الحذف.',
        });
        return;
      }

      const record = records.get(id);
      if (!record || record.status === 'deleted') {
        res.status(404).json({
          error: 'هذا الملف غير موجود أو تم حذفه مسبقاً.',
        });
        return;
      }

      if (!verifyTokenHash(providedToken, record.deleteTokenHash)) {
        res.status(403).json({
          error: 'مفتاح الحذف غير صحيح. تم رفض العملية.',
        });
        return;
      }

      await permanentlyDeleteMedia(record.id);
      res.json({ deleted: true, id: record.id });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });

  // Frontend mounting: Vite middleware in dev, static dist/ in production
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtml = path.resolve(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));

    app.get('/v/:id', async (req, res) => {
      const id = req.params.id;
      const rec = ID_PATTERN.test(id) ? records.get(id) : undefined;
      const status = !rec || rec.status === 'deleted' ? 404 : 200;
      res.status(status).sendFile(indexHtml);
    });

    app.get('*', (_req, res) => {
      res.sendFile(indexHtml);
    });
  }

  // Unified API error handler (never exposes stack traces or internal paths)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const maxGb = (MAX_FILE_SIZE_BYTES / (1024 * 1024 * 1024)).toFixed(1);
        res.status(413).json({
          error: `يتجاوز الملف الحد الأقصى المسموح به (${maxGb} جيجابايت). يرجى اختيار ملف أصغر.`,
        });
        return;
      }
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        res.status(400).json({
          error: 'يرجى رفع صورة واحدة أو مقطع فيديو واحد في كل مرة.',
        });
        return;
      }
      res.status(400).json({ error: 'طلب الرفع غير صالح.' });
      return;
    }

    if (err instanceof HttpError) {
      res
        .status(err.statusCode)
        .json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      return;
    }

    console.error('Server error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'حدث خطأ غير متوقع أثناء معالجة الطلب.' });
  });

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`FrameQR listening on http://0.0.0.0:${PORT}`);
  });
  // Allow long-running >1 GB streaming uploads/downloads without Node premature timeouts
  server.requestTimeout = 0;
}

void startServer();
