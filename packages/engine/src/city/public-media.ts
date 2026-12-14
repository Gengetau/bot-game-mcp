/**
 * 晴空都对外公开媒体索引（GET /city/api/media）与静态分发（/city/media/*、/city/scenes/*）：
 *  - 地点静帧（place_still）：沿用 owner-scenes.ts 的 manifest 白名单，排除私密店与隐藏节点，只列磁盘上确实存在的文件；
 *  - 360° 全景（pano）：5 区白名单（东云、月见标注 preview=true 及「规划预览，暂未开通」文案）；
 *  - 4K 规划地图（map）：3 张白名单规划图；
 *  - 季节空镜（macro）：M1–M4 春夏秋冬 12 张（优先读配置/目录内 macro.json，缺省回退内置 12 项白名单）；
 *  - 视频（video）：结构预留，当前不产出条目；
 *  - 启动时扫描一次宽高与字节数并缓存，请求期零读盘；静态文件仅放行白名单路径并严格校验 realpath 防穿越。
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Request, Response } from 'express';
import { area as catalogArea, publicPlace } from './catalog.js';
import { cityBadRequest } from './errors.js';
import {
  buildSceneUrl,
  listWhitelistedPublicPlaceStills,
  sanitizeRelWebpPath,
  type SceneStillTime,
} from './owner-scenes.js';
import { sanitizePublicPortalUrl } from './portal.js';
import type { CityService } from './service.js';

export const PUBLIC_MEDIA_KINDS = ['place_still', 'pano', 'map', 'macro', 'video'] as const;
export type PublicMediaKind = (typeof PUBLIC_MEDIA_KINDS)[number];
export type PublicMediaTime = SceneStillTime;
export type PublicMediaSeason = 'spring' | 'summer' | 'autumn' | 'winter';

export const PUBLIC_MEDIA_INDEX_CACHE_SECONDS = 300;
export const PUBLIC_MEDIA_STATIC_CACHE_SECONDS = 86_400;
export const PUBLIC_SCENES_DEFAULT_BASE = '/city/scenes';
export const PUBLIC_SCENES_DEDICATED_BASE = '/city/media/scenes';

export interface PublicMediaVideoSource {
  url: string;
  mime: string;
  width?: number;
  height?: number;
  bytes?: number;
}

/** 预留视频媒体结构（当前版本不产出 video 条目，字段供前端契约预留）。 */
export interface PublicMediaVideoMeta {
  poster_url: string | null;
  duration_s: number | null;
  sources: PublicMediaVideoSource[];
}

export interface PublicMediaItem {
  id: string;
  kind: PublicMediaKind;
  title: string;
  caption: string;
  subtitle?: string;
  area?: string;
  area_name?: string;
  place_id?: string;
  place_name?: string;
  time: PublicMediaTime;
  season?: PublicMediaSeason;
  /** 仅规划先导预览条目为 true（东云、月见全景） */
  preview?: boolean;
  /** 规划预览提示文案 */
  preview_note?: string;
  url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  mime: string;
  bytes: number;
  /** 预留视频扩展字段 */
  video?: PublicMediaVideoMeta;
}

export interface PublicMediaCounts {
  total: number;
  place_still: number;
  pano: number;
  map: number;
  macro: number;
  video: number;
}

export interface PublicMediaIndex {
  version: 1;
  scanned_at_ms: number;
  total: number;
  counts: PublicMediaCounts;
  items: PublicMediaItem[];
}

export interface PublicMediaConfig {
  enabled: boolean;
  scenesDir?: string | null | undefined;
  scenesBaseUrl?: string | null | undefined;
  panoDir?: string | null | undefined;
  panoThumbsDir?: string | null | undefined;
  mapsDir?: string | null | undefined;
  macroDir?: string | null | undefined;
  macroManifestFile?: string | null | undefined;
}

export interface PublicMediaQuery {
  kind?: string | undefined;
  area?: string | undefined;
  place?: string | undefined;
  season?: string | undefined;
}

export interface PublicPanoSpec {
  id: string;
  area: string;
  areaAliases?: readonly string[];
  areaName: string;
  title: string;
  subtitle: string;
  time: PublicMediaTime;
  file: string;
  thumbFile: string;
  preview: boolean;
  previewNote?: string;
}

export interface PublicMapSpec {
  id: string;
  title: string;
  subtitle: string;
  file: string;
  thumbFile?: string;
}

export interface PublicMacroSpec {
  group: string;
  key: string;
  season: PublicMediaSeason;
  title: string;
  file: string;
  thumbFile: string;
  time: PublicMediaTime;
}

const PREVIEW_NOTE = '规划预览，暂未开通';

/** 5 区 360° 全景白名单元数据（东云与月见标注规划预览、未开通）。 */
export const PUBLIC_PANO_CATALOG: readonly PublicPanoSpec[] = [
  {
    id: 'kumominato',
    area: 'kumominato',
    areaName: '云港',
    title: '云港 · 高空飞艇露台与钟塔',
    subtitle: '架于海湾高崖与轨道咽喉之上的古典雕花石露台，直面落日云海、56m 玻璃穹顶钟塔与巡航飞艇。',
    time: 'day',
    file: 'kumominato_pano.webp',
    thumbFile: 'kumominato_thumb.webp',
    preview: false,
  },
  {
    id: 'ryokogai',
    area: 'ryokogai',
    areaName: '棱光街',
    title: '棱光街 · 虹彩骑楼中枢广场',
    subtitle: '全城坐标绝对原点 (0, 0)：温润胡桃木老店骑楼之上，拔起流转薄膜干涉虹彩的现代玻璃塔楼与水晶连廊。',
    time: 'day',
    file: 'ryokogai_pano.webp',
    thumbFile: 'ryokogai_thumb.webp',
    preview: false,
  },
  {
    id: 'hiyorizaka',
    area: 'hiyorizaka',
    areaName: '日和坂',
    title: '日和坂 · 浮光川春樱与红砖坡道',
    subtitle: '北部低密坡道生活街区：碧蓝浮光川河岸、满开粉白春樱、蓝紫绣球、红砖图书馆与朱红神社鸟居。',
    time: 'day',
    file: 'hiyorizaka_pano.webp',
    thumbFile: 'hiyorizaka_thumb.webp',
    preview: false,
  },
  {
    id: 'shinonome',
    area: 'shinonome',
    areaAliases: ['shinonome_cbd'],
    areaName: '东云新都心',
    title: '东云新都心 · 光翼双塔观景环廊',
    subtitle: '晴空都金融与政务天际线巅峰：320m 玻璃双塔、268m 环形摩天楼与天空镜面水池在暮蓝夜色中交相辉映。（规划预览，暂未开通）',
    time: 'night',
    file: 'shinonome_pano.webp',
    thumbFile: 'shinonome_thumb.webp',
    preview: true,
    previewNote: PREVIEW_NOTE,
  },
  {
    id: 'tsukimi',
    area: 'tsukimi',
    areaAliases: ['tsukimi_island'],
    areaName: '月见岛',
    title: '月见海上花园岛 · 白金螺旋观星灯塔栈道',
    subtitle: '全城一级暗夜观星保护区：42m 白金螺旋观星灯塔、潮汐湿地木栈道、跨海悬索桥与星空剧场。（规划预览，暂未开通）',
    time: 'night',
    file: 'tsukimi_pano.webp',
    thumbFile: 'tsukimi_thumb.webp',
    preview: true,
    previewNote: PREVIEW_NOTE,
  },
];

/** 3 张 4K 城市规划地图白名单元数据。 */
export const PUBLIC_MAP_CATALOG: readonly PublicMapSpec[] = [
  {
    id: 'masterplan',
    title: '晴空都十二城区总体规划与功能分区图',
    subtitle: '12 km × 12 km 都市核空间格局、12 城区锚点与 5 条蓝绿生态廊道全景总图。',
    file: '01_qingkongdu_masterplan_zoning_4k.webp',
  },
  {
    id: 'transit',
    title: '晴空都八线二十六站立体交通路网图',
    subtitle: '6 条轨道与水上巴士线（L1–L6）叠加 2 条低空客运飞艇航路（A1–A2）的多式联运拓扑图。',
    file: '02_qingkongdu_transit_network_4k.webp',
  },
  {
    id: 'section',
    title: '晴空都六层立体空间与生态廊道纵剖面图',
    subtitle: '从 -42 m 地下防洪神殿与深层地铁，直至 +105 m 高空飞艇航道的城市垂直标高纵剖面。',
    file: '03_qingkongdu_ecosystem_3d_section_4k.webp',
  },
];

/** 4 季 × 3 张季节空镜默认白名单（若配置目录含 macro.json 则优先读磁盘元数据）。 */
export const DEFAULT_MACRO_CATALOG: readonly PublicMacroSpec[] = [
  { group: 'm1', key: 'a', season: 'spring', title: '晴空都·春景空镜 A', file: 'm1/a.webp', thumbFile: 'm1/a_thumb.webp', time: 'any' },
  { group: 'm1', key: 'b', season: 'spring', title: '晴空都·春景空镜 B', file: 'm1/b.webp', thumbFile: 'm1/b_thumb.webp', time: 'any' },
  { group: 'm1', key: 'c', season: 'spring', title: '晴空都·春景空镜 C', file: 'm1/c.webp', thumbFile: 'm1/c_thumb.webp', time: 'any' },
  { group: 'm2', key: 'a', season: 'summer', title: '晴空都·夏景空镜 A', file: 'm2/a.webp', thumbFile: 'm2/a_thumb.webp', time: 'day' },
  { group: 'm2', key: 'b', season: 'summer', title: '晴空都·夏景空镜 B', file: 'm2/b.webp', thumbFile: 'm2/b_thumb.webp', time: 'day' },
  { group: 'm2', key: 'c', season: 'summer', title: '晴空都·夏景空镜 C', file: 'm2/c.webp', thumbFile: 'm2/c_thumb.webp', time: 'day' },
  { group: 'm3', key: 'a', season: 'autumn', title: '晴空都·秋景空镜 A', file: 'm3/a.webp', thumbFile: 'm3/a_thumb.webp', time: 'any' },
  { group: 'm3', key: 'b', season: 'autumn', title: '晴空都·秋景空镜 B', file: 'm3/b.webp', thumbFile: 'm3/b_thumb.webp', time: 'any' },
  { group: 'm3', key: 'c', season: 'autumn', title: '晴空都·秋景空镜 C', file: 'm3/c.webp', thumbFile: 'm3/c_thumb.webp', time: 'any' },
  { group: 'm4', key: 'a', season: 'winter', title: '晴空都·冬景空镜 A', file: 'm4/a.webp', thumbFile: 'm4/a_thumb.webp', time: 'night' },
  { group: 'm4', key: 'b', season: 'winter', title: '晴空都·冬景空镜 B', file: 'm4/b.webp', thumbFile: 'm4/b_thumb.webp', time: 'night' },
  { group: 'm4', key: 'c', season: 'winter', title: '晴空都·冬景空镜 C', file: 'm4/c.webp', thumbFile: 'm4/c_thumb.webp', time: 'night' },
];

const VALID_KINDS = new Set<string>(PUBLIC_MEDIA_KINDS);
const VALID_SEASONS = new Set<string>(['spring', 'summer', 'autumn', 'winter']);

/**
 * 解析 WebP 文件头（前 32 字节）提取画布宽高：支持 VP8X、VP8L 与 VP8 关键帧。
 * 畸形或非 WebP 载荷返回 null，绝不抛异常。
 */
export function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 25) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;

  const chunk = buf.toString('ascii', 12, 16);
  let width = 0;
  let height = 0;

  if (chunk === 'VP8X') {
    if (buf.length < 30) return null;
    width = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
    height = (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1;
  } else if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === 'VP8 ') {
    if (buf.length < 30) return null;
    // Bit 0 === 0 表示关键帧，随后 3 字节为 VP8 同步码 0x9d 0x01 0x2a
    if ((buf[20]! & 1) !== 0 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else {
    return null;
  }

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16_384 || height > 16_384) {
    return null;
  }
  return { width, height };
}

function readWebpDimensionsFromFile(filePath: string): { width: number; height: number } | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(32);
    const n = readSync(fd, buf, 0, 32, 0);
    return parseWebpDimensions(buf.subarray(0, n));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

interface VerifiedFileInfo {
  realPath: string;
  size: number;
  mtimeMs: number;
}

/** 严格限制在 rootDir 真实目录树内的已存在 .webp 文件解析（防目录穿越与符号链接越界）。 */
function resolveExistingWebpInRoot(rootDir: string | null | undefined, rawRelPath: string): VerifiedFileInfo | null {
  if (!rootDir) return null;
  const rel = sanitizeRelWebpPath(rawRelPath);
  if (!rel) return null;
  const root = resolve(rootDir);
  if (!existsSync(root)) return null;
  const full = resolve(root, rel);
  const relBack = relative(root, full).replace(/\\/g, '/');
  if (!relBack || relBack.startsWith('../') || relBack === '..') return null;
  if (!existsSync(full)) return null;
  try {
    const realRoot = realpathSync(root);
    const realFull = realpathSync(full);
    const realRel = relative(realRoot, realFull).replace(/\\/g, '/');
    if (!realRel || realRel.startsWith('../') || realRel === '..') return null;
    const stat = statSync(realFull);
    if (!stat.isFile()) return null;
    return { realPath: realFull, size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function normalizeTimeValue(raw: unknown): PublicMediaTime {
  if (raw === 'day' || raw === 'dawn') return 'day';
  if (raw === 'night' || raw === 'dusk') return 'night';
  return 'any';
}

function stripMacroPrefix(rel: string): string {
  return rel.replace(/^images\/macro\//i, '');
}

/** 若磁盘存在 macro.json，解析并严格校验为合法季节空镜白名单；缺失或损坏时回退内置 12 项。 */
function loadMacroCatalog(macroManifestCandidates: readonly (string | null | undefined)[]): readonly PublicMacroSpec[] {
  for (const candidate of macroManifestCandidates) {
    if (!candidate) continue;
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const out: PublicMacroSpec[] = [];
      for (const [groupKey, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        const group = groupKey.trim().toLowerCase();
        if (!/^[a-z0-9_-]{1,24}$/.test(group)) continue;
        for (const raw of list) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const obj = raw as Record<string, unknown>;
          const key = typeof obj.key === 'string' && /^[a-z0-9_-]{1,32}$/i.test(obj.key.trim()) ? obj.key.trim().toLowerCase() : '';
          const season = typeof obj.season === 'string' && VALID_SEASONS.has(obj.season.trim().toLowerCase())
            ? (obj.season.trim().toLowerCase() as PublicMediaSeason)
            : null;
          const rawFile = sanitizeRelWebpPath(obj.file);
          if (!key || !season || !rawFile) continue;
          const file = sanitizeRelWebpPath(stripMacroPrefix(rawFile));
          if (!file) continue;
          const rawThumb = sanitizeRelWebpPath(obj.thumb);
          const thumbFile = rawThumb ? sanitizeRelWebpPath(stripMacroPrefix(rawThumb)) ?? file : file;
          const title = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : `${group.toUpperCase()} ${key}`;
          out.push({
            group,
            key,
            season,
            title,
            file,
            thumbFile,
            time: normalizeTimeValue(obj.time),
          });
        }
      }
      if (out.length > 0) return out;
    } catch {
      /* 回退内置定义 */
    }
  }
  return DEFAULT_MACRO_CATALOG;
}

function sameDirectoryPath(a: string, b: string): boolean {
  const norm = (dir: string): string => {
    const abs = resolve(dir);
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  };
  return norm(a) === norm(b);
}

/**
 * 校验公开媒体索引的静帧 URL 前缀：
 *  - 绝不继承主人页 scenesBaseUrl，防止把内部主机名或内部路径泄入公开接口；
 *  - 相对路径仅接受本应用已挂载的公开路径（/city/media/scenes，或未与主人页目录冲突时的 /city/scenes）；
 *  - 绝对 URL 经 sanitizePublicPortalUrl 校验，拒绝内网/回环/ts.net 主机、非 http(s) 协议与含凭据/查询/片段的 URL；
 *  - 未填或不合法时一律回退 defaultBase。
 */
export function sanitizePublicMediaBaseUrl(
  raw: string | null | undefined,
  defaultBase: typeof PUBLIC_SCENES_DEFAULT_BASE | typeof PUBLIC_SCENES_DEDICATED_BASE = PUBLIC_SCENES_DEFAULT_BASE,
  opts: { allowDefaultScenesPath?: boolean } = {},
): string {
  if (typeof raw !== 'string') return defaultBase;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return defaultBase;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return defaultBase;
    if (trimmed === PUBLIC_SCENES_DEDICATED_BASE) return PUBLIC_SCENES_DEDICATED_BASE;
    if (trimmed === PUBLIC_SCENES_DEFAULT_BASE && opts.allowDefaultScenesPath !== false) {
      return PUBLIC_SCENES_DEFAULT_BASE;
    }
    return defaultBase;
  }
  const safeExternal = sanitizePublicPortalUrl(trimmed);
  if (!safeExternal) return defaultBase;
  try {
    const u = new URL(safeExternal);
    if (u.username || u.password || u.search || u.hash) return defaultBase;
    return safeExternal.replace(/\/+$/, '');
  } catch {
    return defaultBase;
  }
}

function resolveMediaDirectories(c: CityService, cfg: PublicMediaConfig): {
  scenesDir: string | null;
  scenesBaseUrl: string;
  usesDefaultScenesRoute: boolean;
  usesDedicatedScenesRoute: boolean;
  panoDir: string | null;
  panoThumbsDir: string | null;
  mapsDir: string | null;
  macroDir: string | null;
  macroManifestCandidates: Array<string | null>;
} {
  const cleanDir = (v: string | null | undefined): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null;

  const scenesDir = cleanDir(cfg.scenesDir) ?? c.ownerPageScenesDir;
  // 若主人页已启用并占用本地 /city/scenes，且公开媒体指向不同目录，则保留主人页 /city/scenes，
  // 公开媒体改挂独立路径 /city/media/scenes，避免两个目录抢同一路由导致旧链接 404
  const ownerOwnsDefaultScenesRoute =
    c.ownerPageStatusCardEffective && Boolean(c.ownerPageScenesDir) && !c.ownerPageScenesBaseUrl;
  const conflictWithOwnerScenes = Boolean(
    ownerOwnsDefaultScenesRoute &&
      scenesDir &&
      c.ownerPageScenesDir &&
      !sameDirectoryPath(scenesDir, c.ownerPageScenesDir),
  );
  const defaultScenesBase = conflictWithOwnerScenes ? PUBLIC_SCENES_DEDICATED_BASE : PUBLIC_SCENES_DEFAULT_BASE;
  // 绝不继承 c.ownerPageScenesBaseUrl，确保公开媒体索引与内部/主人页地址完全隔离
  const scenesBaseUrl = sanitizePublicMediaBaseUrl(cfg.scenesBaseUrl, defaultScenesBase, {
    allowDefaultScenesPath: !conflictWithOwnerScenes,
  });
  const usesDefaultScenesRoute = Boolean(scenesDir) && scenesBaseUrl === PUBLIC_SCENES_DEFAULT_BASE;
  const usesDedicatedScenesRoute = Boolean(scenesDir) && scenesBaseUrl === PUBLIC_SCENES_DEDICATED_BASE;

  const rawPanoDir = cleanDir(cfg.panoDir);
  let panoDir: string | null = null;
  if (rawPanoDir) {
    const nestedPanos = join(rawPanoDir, 'panos');
    panoDir = existsSync(nestedPanos) ? nestedPanos : rawPanoDir;
  }

  let panoThumbsDir = cleanDir(cfg.panoThumbsDir);
  if (!panoThumbsDir && rawPanoDir) {
    const nestedThumbs = join(rawPanoDir, 'thumbs');
    if (existsSync(nestedThumbs)) {
      panoThumbsDir = nestedThumbs;
    } else if (basename(resolve(rawPanoDir)) === 'panos') {
      // 允许运维仅配 panoDir=.../panos 而不重复配 panoThumbsDir，自动识别同级 thumbs/
      const siblingThumbs = join(dirname(resolve(rawPanoDir)), 'thumbs');
      panoThumbsDir = existsSync(siblingThumbs) ? siblingThumbs : panoDir;
    } else {
      panoThumbsDir = panoDir;
    }
  }

  let mapsDir = cleanDir(cfg.mapsDir);
  if (!mapsDir && rawPanoDir) {
    const nestedMaps = join(rawPanoDir, 'maps');
    if (existsSync(nestedMaps)) mapsDir = nestedMaps;
  }

  const macroDir = cleanDir(cfg.macroDir) ?? (scenesDir ? join(scenesDir, 'images', 'macro') : null);
  const macroManifestCandidates = [
    cleanDir(cfg.macroManifestFile),
    scenesDir ? join(scenesDir, 'macro.json') : null,
    macroDir ? join(macroDir, 'macro.json') : null,
  ];

  return {
    scenesDir,
    scenesBaseUrl,
    usesDefaultScenesRoute,
    usesDedicatedScenesRoute,
    panoDir,
    panoThumbsDir,
    mapsDir,
    macroDir,
    macroManifestCandidates,
  };
}

function countByKind(items: readonly PublicMediaItem[]): PublicMediaCounts {
  const counts: PublicMediaCounts = {
    total: items.length,
    place_still: 0,
    pano: 0,
    map: 0,
    macro: 0,
    video: 0,
  };
  for (const item of items) {
    counts[item.kind] += 1;
  }
  return counts;
}

export interface PublicMediaStore {
  readonly scenesDir: string | null;
  readonly scenesBaseUrl: string;
  readonly usesDefaultScenesRoute: boolean;
  readonly etag: string;
  readonly serializedFullIndex: string;
  getIndex(): PublicMediaIndex;
  getCounts(): PublicMediaCounts;
  query(filters: PublicMediaQuery): PublicMediaIndex;
  /** 校验并返回 /city/media/* 白名单文件在磁盘上的真实路径；越权、穿越或未登记均返回 null。 */
  resolveMediaFile(rawRelPath: string): string | null;
}

/**
 * 启动时一次性扫描全部公开媒体并建立内存索引与白名单映射表。
 */
export function createPublicMediaStore(c: CityService, cfg: PublicMediaConfig): PublicMediaStore {
  const dirs = resolveMediaDirectories(c, cfg);
  const items: PublicMediaItem[] = [];
  const mediaFiles = new Map<string, string>();
  const areaAliasesByItemId = new Map<string, Set<string>>();
  const usedIds = new Set<string>();

  const claimId = (baseId: string): string => {
    if (!usedIds.has(baseId)) {
      usedIds.add(baseId);
      return baseId;
    }
    let idx = 2;
    while (usedIds.has(`${baseId}:${idx}`)) idx += 1;
    const next = `${baseId}:${idx}`;
    usedIds.add(next);
    return next;
  };

  // 1. 地点静帧（沿用 owner-scenes.ts 白名单：已排除私密精品店与隐藏节点，且此处严格核对文件存在）
  if (dirs.scenesDir) {
    const filter = c.publicPlaceFilter();
    const manifestRows = listWhitelistedPublicPlaceStills(c, dirs.scenesDir);
    for (const row of manifestRows) {
      const pub = publicPlace(row.placeId, filter);
      if (!pub || pub.hidden) continue;
      const areaObj = catalogArea(pub.area);
      const areaName = areaObj?.name ?? pub.area;
      for (const entry of row.entries) {
        const fileInfo = resolveExistingWebpInRoot(dirs.scenesDir, entry.file);
        if (!fileInfo) continue;
        const thumbInfo = entry.thumb ? resolveExistingWebpInRoot(dirs.scenesDir, entry.thumb) : null;
        const dims = readWebpDimensionsFromFile(fileInfo.realPath);
        const url = buildSceneUrl(dirs.scenesBaseUrl, entry.file);
        const thumbUrl = thumbInfo && entry.thumb ? buildSceneUrl(dirs.scenesBaseUrl, entry.thumb) : url;
        if (dirs.usesDedicatedScenesRoute) {
          mediaFiles.set(`scenes/${entry.file}`, fileInfo.realPath);
          if (thumbInfo && entry.thumb) {
            mediaFiles.set(`scenes/${entry.thumb}`, thumbInfo.realPath);
          }
        }
        const keyPart = entry.key ?? basename(entry.file, '.webp');
        const id = claimId(`still:${pub.id}:${keyPart}`);
        const title = entry.caption ?? pub.name;
        const caption = entry.caption ?? pub.blurb;
        items.push({
          id,
          kind: 'place_still',
          title,
          caption,
          ...(pub.blurb && pub.blurb !== caption ? { subtitle: pub.blurb } : {}),
          area: pub.area,
          area_name: areaName,
          place_id: pub.id,
          place_name: pub.name,
          time: entry.time,
          url,
          thumb_url: thumbUrl,
          width: dims?.width ?? null,
          height: dims?.height ?? null,
          mime: 'image/webp',
          bytes: fileInfo.size,
        });
      }
    }
  }

  // 2. 5 区 360° 全景（/city/media/pano/<file> 与 /city/media/pano/thumbs/<thumb>）
  if (dirs.panoDir) {
    for (const spec of PUBLIC_PANO_CATALOG) {
      const fileInfo = resolveExistingWebpInRoot(dirs.panoDir, spec.file);
      if (!fileInfo) continue;
      const relUrlPath = `pano/${spec.file}`;
      mediaFiles.set(relUrlPath, fileInfo.realPath);
      const url = buildSceneUrl('/city/media', relUrlPath);

      let thumbUrl = url;
      const thumbInfo = resolveExistingWebpInRoot(dirs.panoThumbsDir, spec.thumbFile);
      if (thumbInfo) {
        const thumbRelPath = `pano/thumbs/${spec.thumbFile}`;
        mediaFiles.set(thumbRelPath, thumbInfo.realPath);
        thumbUrl = buildSceneUrl('/city/media', thumbRelPath);
      }

      const dims = readWebpDimensionsFromFile(fileInfo.realPath);
      const id = claimId(`pano:${spec.id}`);
      if (spec.areaAliases && spec.areaAliases.length > 0) {
        areaAliasesByItemId.set(id, new Set([spec.area, ...spec.areaAliases]));
      }
      items.push({
        id,
        kind: 'pano',
        title: spec.title,
        caption: spec.subtitle,
        subtitle: spec.subtitle,
        area: spec.area,
        area_name: spec.areaName,
        time: spec.time,
        ...(spec.preview ? { preview: true, preview_note: spec.previewNote ?? PREVIEW_NOTE } : {}),
        url,
        thumb_url: thumbUrl,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        mime: 'image/webp',
        bytes: fileInfo.size,
      });
    }
  }

  // 3. 3 张 4K 规划地图（/city/media/maps/<file>）
  if (dirs.mapsDir) {
    for (const spec of PUBLIC_MAP_CATALOG) {
      const fileInfo = resolveExistingWebpInRoot(dirs.mapsDir, spec.file);
      if (!fileInfo) continue;
      const relUrlPath = `maps/${spec.file}`;
      mediaFiles.set(relUrlPath, fileInfo.realPath);
      const url = buildSceneUrl('/city/media', relUrlPath);

      let thumbUrl = url;
      if (spec.thumbFile) {
        const thumbInfo = resolveExistingWebpInRoot(dirs.mapsDir, spec.thumbFile);
        if (thumbInfo) {
          const thumbRelPath = `maps/${spec.thumbFile}`;
          mediaFiles.set(thumbRelPath, thumbInfo.realPath);
          thumbUrl = buildSceneUrl('/city/media', thumbRelPath);
        }
      }

      const dims = readWebpDimensionsFromFile(fileInfo.realPath);
      items.push({
        id: claimId(`map:${spec.id}`),
        kind: 'map',
        title: spec.title,
        caption: spec.subtitle,
        subtitle: spec.subtitle,
        time: 'any',
        url,
        thumb_url: thumbUrl,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        mime: 'image/webp',
        bytes: fileInfo.size,
      });
    }
  }

  // 4. 季节空镜（/city/media/macro/<group>/<file>）
  if (dirs.macroDir) {
    const macroSpecs = loadMacroCatalog(dirs.macroManifestCandidates);
    for (const spec of macroSpecs) {
      const fileInfo = resolveExistingWebpInRoot(dirs.macroDir, spec.file);
      if (!fileInfo) continue;
      const relUrlPath = `macro/${spec.file}`;
      mediaFiles.set(relUrlPath, fileInfo.realPath);
      const url = buildSceneUrl('/city/media', relUrlPath);

      let thumbUrl = url;
      const thumbInfo = resolveExistingWebpInRoot(dirs.macroDir, spec.thumbFile);
      if (thumbInfo) {
        const thumbRelPath = `macro/${spec.thumbFile}`;
        mediaFiles.set(thumbRelPath, thumbInfo.realPath);
        thumbUrl = buildSceneUrl('/city/media', thumbRelPath);
      }

      const dims = readWebpDimensionsFromFile(fileInfo.realPath);
      items.push({
        id: claimId(`macro:${spec.group}:${spec.key}`),
        kind: 'macro',
        title: spec.title,
        caption: spec.title,
        time: spec.time,
        season: spec.season,
        url,
        thumb_url: thumbUrl,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        mime: 'image/webp',
        bytes: fileInfo.size,
      });
    }
  }

  const scannedAtMs = c.now();
  const counts = countByKind(items);
  const fullIndex: PublicMediaIndex = {
    version: 1,
    scanned_at_ms: scannedAtMs,
    total: items.length,
    counts,
    items,
  };
  const serializedFullIndex = JSON.stringify(fullIndex);
  const etag = `"${createHash('sha256').update(serializedFullIndex).digest('hex').slice(0, 24)}"`;

  const query = (filters: PublicMediaQuery): PublicMediaIndex => {
    const rawKind = typeof filters.kind === 'string' ? filters.kind.trim().toLowerCase() : '';
    let kindSet: Set<string> | null = null;
    if (rawKind) {
      const tokens = rawKind
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const tok of tokens) {
        if (!VALID_KINDS.has(tok)) {
          throw cityBadRequest(
            `不支持的媒体类型 kind=${tok}，可选：${PUBLIC_MEDIA_KINDS.join('、')}。`,
            'invalid_media_kind',
          );
        }
      }
      kindSet = new Set(tokens);
    }

    const areaFilter = typeof filters.area === 'string' ? filters.area.trim().toLowerCase() : '';
    const placeFilter = typeof filters.place === 'string' ? filters.place.trim() : '';
    const seasonFilter = typeof filters.season === 'string' ? filters.season.trim().toLowerCase() : '';

    if (!kindSet && !areaFilter && !placeFilter && !seasonFilter) {
      return fullIndex;
    }

    const filtered = items.filter((item) => {
      if (kindSet && !kindSet.has(item.kind)) return false;
      if (areaFilter) {
        const aliases = areaAliasesByItemId.get(item.id);
        const directMatch = item.area?.toLowerCase() === areaFilter;
        const aliasMatch = aliases?.has(areaFilter) === true;
        if (!directMatch && !aliasMatch) return false;
      }
      if (placeFilter && item.place_id !== placeFilter) return false;
      if (seasonFilter && item.season !== seasonFilter) return false;
      return true;
    });

    return {
      version: 1,
      scanned_at_ms: scannedAtMs,
      total: filtered.length,
      counts: countByKind(filtered),
      items: filtered,
    };
  };

  const resolveMediaFile = (rawRelPath: string): string | null => {
    const rel = sanitizeRelWebpPath(rawRelPath);
    if (!rel) return null;
    return mediaFiles.get(rel) ?? null;
  };

  return {
    scenesDir: dirs.scenesDir,
    scenesBaseUrl: dirs.scenesBaseUrl,
    usesDefaultScenesRoute: dirs.usesDefaultScenesRoute,
    etag,
    serializedFullIndex,
    getIndex: () => fullIndex,
    getCounts: () => counts,
    query,
    resolveMediaFile,
  };
}

/** 比对 If-None-Match 与目标 ETag（按 RFC 9110 §13.1.2 弱比较）。 */
export function etagMatchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  const stripWeak = (v: string): string => v.trim().replace(/^W\//i, '');
  const target = stripWeak(etag);
  return trimmed.split(',').some((part) => stripWeak(part) === target);
}

interface ParsedByteRange {
  start: number;
  end: number;
}

/** 解析单个 HTTP Range: bytes=<start>-<end>；多段返回 'ignore'（按完整 200 下发），越界或非法返回 'invalid'（416）。 */
function parseSingleByteRange(rawHeader: string, totalSize: number): ParsedByteRange | 'ignore' | 'invalid' {
  const m = /^bytes=(.+)$/i.exec(rawHeader.trim());
  if (!m) return 'invalid';
  const spec = m[1]!.trim();
  if (spec.includes(',')) return 'ignore';
  if (totalSize <= 0) return 'invalid';
  const dashIdx = spec.indexOf('-');
  if (dashIdx < 0) return 'invalid';
  const startRaw = spec.slice(0, dashIdx).trim();
  const endRaw = spec.slice(dashIdx + 1).trim();

  if (!startRaw && !endRaw) return 'invalid';

  if (!startRaw) {
    // 后缀范围 bytes=-N
    if (!/^\d+$/.test(endRaw)) return 'invalid';
    const suffixLen = Number(endRaw);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return 'invalid';
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(startRaw)) return 'invalid';
  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return 'invalid';

  if (!endRaw) {
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(endRaw)) return 'invalid';
  const end = Math.min(totalSize - 1, Number(endRaw));
  if (!Number.isSafeInteger(end) || end < start) return 'invalid';
  return { start, end };
}

/**
 * 统一静态 WebP 响应器（/city/scenes/* 与 /city/media/* 共用）：
 *  - Cache-Control: public, max-age=86400
 *  - ETag + Last-Modified + If-None-Match / If-Modified-Since（304）
 *  - Accept-Ranges: bytes + Range / If-Range（206 / 416）
 *  - 流式读取（createReadStream），避免大体积 4K 全景占用内存峰值
 */
export function sendStaticWebpFile(req: Request, res: Response, filePath: string): void {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(filePath);
    if (!stat.isFile()) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
  } catch {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }

  const size = stat.size;
  const mtimeMs = stat.mtimeMs;
  const etag = `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
  const lastModified = new Date(mtimeMs).toUTCString();

  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', `public, max-age=${PUBLIC_MEDIA_STATIC_CACHE_SECONDS}`);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', lastModified);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  // 条件请求：If-None-Match 优先于 If-Modified-Since（RFC 9110 §13.1.3）
  const inm = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined;
  if (inm !== undefined) {
    if (etagMatchesIfNoneMatch(inm, etag)) {
      res.status(304).end();
      return;
    }
  } else if (typeof req.headers['if-modified-since'] === 'string') {
    const imsMs = Date.parse(req.headers['if-modified-since']);
    if (Number.isFinite(imsMs) && Math.floor(mtimeMs / 1000) * 1000 <= imsMs) {
      res.status(304).end();
      return;
    }
  }

  // Range 与 If-Range 校验
  let range: ParsedByteRange | null = null;
  const rawRange = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  if (rawRange) {
    const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'].trim() : undefined;
    let rangeAllowed = true;
    if (ifRange) {
      if (ifRange.startsWith('"') || ifRange.startsWith('W/"')) {
        rangeAllowed = ifRange === etag;
      } else {
        const ifRangeMs = Date.parse(ifRange);
        rangeAllowed = Number.isFinite(ifRangeMs) && Math.floor(mtimeMs / 1000) * 1000 <= ifRangeMs;
      }
    }
    if (rangeAllowed) {
      const parsed = parseSingleByteRange(rawRange, size);
      if (parsed === 'invalid') {
        res.setHeader('Content-Range', `bytes */${size}`);
        res.status(416).end();
        return;
      }
      if (parsed !== 'ignore') {
        range = parsed;
      }
    }
  }

  if (range) {
    const chunkLen = range.end - range.start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader('Content-Length', String(chunkLen));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(filePath, { start: range.start, end: range.end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).type('text/plain').send('Not Found');
      else res.destroy();
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(size));
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.status(404).type('text/plain').send('Not Found');
    else res.destroy();
  });
  stream.pipe(res);
}
