/**
 * 晴空都公开地点静帧 WebP 解析（LC-O1 复用 #880 公开静帧 manifest.json）：
 *  - 严格只读已有公开静帧，绝不挂载或访问私有静帧卷（private_scenes_city/）；
 *  - 仅放行 catalog 中当前可见的公开地点（排除 hidden 节点、HOUSE_ENTRANCE、私有住处与 velours-intime）；
 *  - 严格校验相对路径与扩展名（仅 .webp），防路径穿越与越权读文件。
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, normalize, relative, resolve } from 'node:path';
import { localParts } from '../core/time.js';
import { publicPlace } from './catalog.js';
import { isIntimatePlaceId } from './owner-privacy.js';
import type { CityService } from './service.js';

export type SceneStillTime = 'day' | 'night' | 'any';

export interface PublicPlaceStill {
  url: string;
  thumb_url?: string;
  caption?: string;
  time: SceneStillTime;
}

export interface ParsedSceneEntry {
  key?: string;
  file: string;
  thumb?: string;
  caption?: string;
  time: SceneStillTime;
}

export interface PublicPlaceManifestRow {
  placeId: string;
  entries: readonly ParsedSceneEntry[];
}

interface CachedManifest {
  mtimeMs: number;
  byPlace: Map<string, ParsedSceneEntry[]>;
  allowedFiles: Set<string>;
}

const manifestCache = new Map<string, CachedManifest>();

const SAFE_WEBP_REL_RE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,200}\.webp$/i;

export function sanitizeRelWebpPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.includes('\0')) return null;
  const cleaned = raw.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\\') || !SAFE_WEBP_REL_RE.test(cleaned)) return null;
  const norm = normalize(cleaned).replace(/\\/g, '/');
  if (norm.startsWith('../') || norm === '..' || norm.startsWith('/')) return null;
  return norm;
}

function normalizeTime(raw: unknown): SceneStillTime {
  if (raw === 'day' || raw === 'dawn') return 'day';
  if (raw === 'night' || raw === 'dusk') return 'night';
  return 'any';
}

function parseEntry(raw: unknown): ParsedSceneEntry | null {
  if (typeof raw === 'string') {
    const file = sanitizeRelWebpPath(raw);
    return file ? { file, time: 'any' } : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const file = sanitizeRelWebpPath(obj.file ?? obj.webp ?? obj.src ?? obj.url);
  if (!file) return null;
  const key = typeof obj.key === 'string' && obj.key.trim() ? obj.key.trim() : undefined;
  const thumb = sanitizeRelWebpPath(obj.thumb) ?? undefined;
  const caption = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined;
  return {
    ...(key ? { key } : {}),
    file,
    ...(thumb ? { thumb } : {}),
    ...(caption ? { caption } : {}),
    time: normalizeTime(obj.time),
  };
}

function parseManifestObject(raw: unknown): Map<string, ParsedSceneEntry[]> {
  const byPlace = new Map<string, ParsedSceneEntry[]>();
  const add = (placeId: string, val: unknown) => {
    const id = placeId.trim();
    if (!id) return;
    const list = Array.isArray(val) ? val : [val];
    const parsed = list.map(parseEntry).filter((x): x is ParsedSceneEntry => x !== null);
    if (parsed.length > 0) {
      const prev = byPlace.get(id) ?? [];
      byPlace.set(id, [...prev, ...parsed]);
    }
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const pid = String(obj.place_id ?? obj.placeId ?? obj.place ?? '').trim();
      if (pid) add(pid, obj);
    }
    return byPlace;
  }

  if (!raw || typeof raw !== 'object') return byPlace;
  const root = raw as Record<string, unknown>;
  const mapSource =
    root.places && typeof root.places === 'object' && !Array.isArray(root.places)
      ? (root.places as Record<string, unknown>)
      : root.scenes && typeof root.scenes === 'object' && !Array.isArray(root.scenes)
        ? (root.scenes as Record<string, unknown>)
        : root;

  for (const [placeId, val] of Object.entries(mapSource)) {
    if (placeId.includes(':')) {
      add(placeId, val);
    }
  }
  return byPlace;
}

function loadPublicScenesManifest(c: CityService, scenesDirOverride?: string | null): CachedManifest | null {
  const dir = (typeof scenesDirOverride === 'string' && scenesDirOverride.trim()) || c.ownerPageScenesDir;
  if (!dir) return null;
  const manifestPath = join(dir, 'manifest.json');
  try {
    if (!existsSync(manifestPath)) return null;
    const stat = statSync(manifestPath);
    const cacheKey = `${resolve(dir)}|${JSON.stringify(c.publicPlaceFilter())}`;
    const cached = manifestCache.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached;

    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
    const parsed = parseManifestObject(raw);
    const filter = c.publicPlaceFilter();
    const byPlace = new Map<string, ParsedSceneEntry[]>();
    const allowedFiles = new Set<string>();

    // 严格白名单过滤：只保留公开且非隐藏、非私密精品店的地点静帧
    for (const [placeId, entries] of parsed) {
      if (isIntimatePlaceId(placeId)) continue;
      const pub = publicPlace(placeId, filter);
      if (!pub || pub.hidden) continue;
      byPlace.set(pub.id, entries);
      for (const e of entries) {
        allowedFiles.add(e.file);
        if (e.thumb) allowedFiles.add(e.thumb);
      }
    }

    const next: CachedManifest = { mtimeMs: stat.mtimeMs, byPlace, allowedFiles };
    manifestCache.set(cacheKey, next);
    return next;
  } catch {
    return null;
  }
}

export function buildSceneUrl(baseUrl: string, relFile: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  const encoded = relFile
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${trimmed}/${encoded}`;
}

/** 列出当前 manifest 白名单内全部公开地点静帧条目（排除私密精品店与隐藏节点，供公开媒体索引复用）。 */
export function listWhitelistedPublicPlaceStills(
  c: CityService,
  scenesDirOverride?: string | null,
): PublicPlaceManifestRow[] {
  const manifest = loadPublicScenesManifest(c, scenesDirOverride);
  if (!manifest) return [];
  const rows: PublicPlaceManifestRow[] = [];
  for (const [placeId, entries] of manifest.byPlace) {
    rows.push({ placeId, entries });
  }
  return rows;
}

/** 按地点与当前世界时刻解析已有公开静帧 WebP 地址；无素材、隐藏地点或私密店一律返回 null。 */
export function resolvePublicPlaceStill(
  c: CityService,
  placeId: string | null | undefined,
  at: number,
): PublicPlaceStill | null {
  if (!placeId || isIntimatePlaceId(placeId)) return null;
  const pub = publicPlace(placeId, c.publicPlaceFilter());
  if (!pub || pub.hidden) return null;

  const manifest = loadPublicScenesManifest(c);
  if (!manifest) return null;
  const entries = manifest.byPlace.get(pub.id);
  if (!entries || entries.length === 0) return null;

  const hour = localParts(c.params.timezone, at).hour;
  const desired: 'day' | 'night' = hour >= 6 && hour < 18 ? 'day' : 'night';
  const picked =
    entries.find((e) => e.time === desired) ??
    entries.find((e) => e.time === 'any') ??
    entries[0]!;

  const baseUrl = (c.ownerPageScenesBaseUrl && c.ownerPageScenesBaseUrl.trim()) || '/city/scenes';
  return {
    url: buildSceneUrl(baseUrl, picked.file),
    ...(picked.thumb ? { thumb_url: buildSceneUrl(baseUrl, picked.thumb) } : {}),
    ...(picked.caption ? { caption: picked.caption } : {}),
    time: picked.time,
  };
}

/**
 * 校验并解析 /city/scenes/* 请求对应的磁盘文件路径：
 * 只允许读取 manifest.json 白名单中公开地点登记过的 .webp 文件，绝不允许路径穿越或读取未登记文件。
 */
export function resolveAllowedPublicSceneFile(
  c: CityService,
  rawRelPath: string,
  scenesDirOverride?: string | null,
): string | null {
  const dir = (typeof scenesDirOverride === 'string' && scenesDirOverride.trim()) || c.ownerPageScenesDir;
  if (!dir) return null;
  const rel = sanitizeRelWebpPath(rawRelPath);
  if (!rel) return null;
  const manifest = loadPublicScenesManifest(c, dir);
  if (!manifest || !manifest.allowedFiles.has(rel)) return null;

  const root = resolve(dir);
  const full = resolve(root, rel);
  const relBack = relative(root, full).replace(/\\/g, '/');
  if (!relBack || relBack.startsWith('../') || relBack === '..') return null;
  if (!existsSync(full)) return null;
  try {
    const realRoot = realpathSync(root);
    const realFull = realpathSync(full);
    const realRel = relative(realRoot, realFull).replace(/\\/g, '/');
    if (!realRel || realRel.startsWith('../') || realRel === '..') return null;
    return realFull;
  } catch {
    return null;
  }
}
