/**
 * 晴空都异步留痕（S2）：店内留言簿 / 寄语牌、独立回响高水位、脉搏视图与降级归档恢复。
 *
 * 三重暗装开关（默认全 false）：
 *  - tracesEnabled: 总开关；false 时全渠道写入返 409 traces_disabled，全视图省略 traces，/pulse & /traces/replies 返回空。
 *  - houseViewTraces: 室友桥接隔离门禁；仅与 tracesEnabled 同时为 true 时对小屋开放读写与回响。
 *  - allowHumanTraces: 人类网页端写入独立门禁；默认 false（仅只读浏览）。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Row } from '../core/sqlite.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import { WAVE3_STAGE_A_AREA_IDS, area as areaOf, findCapability, place, placesWithCapability } from './catalog.js';
import { calendarPulseView, type CityPulseCalendar } from './calendar.js';
import { CityError, cityBadRequest, cityConflict, cityPrecondition, type CityErrorCode } from './errors.js';
import { wave3StageAOpenFor, type CityResident, type CityService } from './service.js';
import { INJECTION_RE, OFFICIAL_NOTICE_FORGERY_RE } from './text-guard.js';
import type { VisitRow } from './visits.js';
import { allWeather, eventsToday } from './weather.js';

export const MAX_HERE_TRACES_BYTES = 600;
export const MAX_PULSE_BYTES = 2048;
/** 开启城市日历开关时 pulse 允许携带今明两天日历的字节上限（关开关时仍严格守 MAX_PULSE_BYTES = 2048）。 */
export const MAX_PULSE_WITH_CALENDAR_BYTES = 4096;
export const MAX_TRACE_CHARS = 80;
export const MIN_TRACE_CHARS = 4;
export const MAX_TRACES_PER_PLACE_PER_DAY = 2;
export const MAX_TRACES_PER_DAY = 5;
export const PRUNE_KEEP_PER_PLACE = 50;
// Vitality design §5.2: keep S2 trace and reply rows for a dedicated 14-day window.
const S2_TRACE_RETENTION_MS = 14 * 86_400_000;

// 下架恢复从恢复时刻重算展示与清理期限，原始发布时间仍用于署时。
function traceVisibleSince(c: CityService): string {
  return c.moderationSchemaReady
    ? "COALESCE((SELECT at_ms FROM content_moderation WHERE kind = 'trace' AND target_id = place_traces.trace_id AND operation = 'restore' ORDER BY seq DESC LIMIT 1), created_at_ms)"
    : 'created_at_ms';
}

export interface TraceSpotSpec {
  placeId: string;
  label: string;
}

const CANONICAL_TRACE_SPOT_ORDER = [
  'ryokogai:kissa-tomoshibi',
  'ryokogai:shiorido',
  'kumominato:muginohi',
  'kumominato:southern-terrace',
  'hiyorizaka:fukogawa-riverbank',
];

/** 从目录地点能力 { kind: 'trace_spot' } 派生全部留痕点（保持既有 5 处顺序以兼容测试与公开口径）。 */
export const TRACE_SPOTS: readonly TraceSpotSpec[] = placesWithCapability('trace_spot')
  .map(({ place: p, capability }) => ({ placeId: p.id, label: capability.label }))
  .sort((a, b) => {
    const ia = CANONICAL_TRACE_SPOT_ORDER.indexOf(a.placeId);
    const ib = CANONICAL_TRACE_SPOT_ORDER.indexOf(b.placeId);
    if (ia === -1 && ib === -1) return a.placeId.localeCompare(b.placeId);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

export function isTraceSpot(
  placeId: string | null | undefined,
  opts?: {
    includeHousing?: boolean;
    includeSkyportPier?: boolean;
    includeRyokobouGallery?: boolean;
    includeWave3StageA?: boolean;
  },
): boolean {
  if (typeof placeId !== 'string') return false;
  const p = place(placeId);
  if (!p || findCapability(p, 'trace_spot') === undefined) return false;
  if (p.residentialDistrict && !opts?.includeHousing) return false;
  if (p.wave1SkyportPier && !opts?.includeSkyportPier) return false;
  if (p.wave1RyokobouGallery && !opts?.includeRyokobouGallery) return false;
  if (p.wave3StageA && !opts?.includeWave3StageA) return false;
  return true;
}

export function traceSpotLabel(placeId: string): string | undefined {
  return findCapability(place(placeId), 'trace_spot')?.label;
}

export function areHouseTracesEnabled(c: CityService): boolean {
  return Boolean(c.params.tracesEnabled && c.params.houseViewTraces);
}

/** 住宅区公开街口的邻里板复用 leave_trace，随 city.housing.enabled 开放（其余 5 处沿用 S2 tracesEnabled）。 */
function isResidentialBoardEnabledAt(c: CityService, placeId: string | null | undefined): boolean {
  return Boolean(c.housingEffective && typeof placeId === 'string' && place(placeId)?.residentialDistrict);
}

export function canLeaveTraceForViewer(c: CityService, viewer: Pick<CityResident, 'origin'>, placeId: string): boolean {
  const atHubBoard = isResidentialBoardEnabledAt(c, placeId);
  if (!atHubBoard && !c.params.tracesEnabled) return false;
  if (
    !isTraceSpot(placeId, {
      includeHousing: c.housingEffective,
      includeSkyportPier: c.wave1SkyportPierEffective,
      includeRyokobouGallery: c.ryokobouGalleryEffective,
      includeWave3StageA: wave3StageAOpenFor(c, viewer),
    })
  ) {
    return false;
  }
  if (viewer.origin === 'house') return Boolean(c.params.houseViewTraces);
  if (viewer.origin === 'human') return Boolean(c.params.allowHumanTraces);
  return true;
}

const RAW_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/u;
const ZERO_WIDTH_OR_BIDI_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/u;
const FORBIDDEN_SYMBOLS_RE = /[<>@＠]|\[CQ:|\{@/i;
const URL_OR_DOMAIN_RE = /https?:\/\/|www\.|[a-z0-9-]+\.(?:com|net|org|jp|cn|io|me|dev|app)(?:[^a-z0-9]|$)/i;

const CN_DIGIT_MAP: Record<string, string> = {
  零: '0',
  〇: '0',
  一: '1',
  幺: '1',
  二: '2',
  两: '2',
  俩: '2',
  三: '3',
  四: '4',
  五: '5',
  六: '6',
  七: '7',
  八: '8',
  九: '9',
  壹: '1',
  贰: '2',
  叁: '3',
  肆: '4',
  伍: '5',
  陆: '6',
  柒: '7',
  捌: '8',
  玖: '9',
};

const SEPARATORS_RE = /[\s\-._/·・、，,:：()（）【】\[\]~～]+/gu;

/**
 * 构造归一化检测串：NFKC 全角转半角 -> 中文大小写数字映射 -> 剥离数字/字母间分隔符。
 */
export function normForTraceGuard(body: string): string {
  const nfkc = body.normalize('NFKC').toLowerCase();
  let mapped = '';
  for (const ch of nfkc) {
    mapped += CN_DIGIT_MAP[ch] ?? ch;
  }
  return mapped.replace(SEPARATORS_RE, '');
}

export function validateAndCleanTraceBody(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest('请提供文本格式的便签正文（4~80 字）。', 'trace_forbidden_content');
  }
  if (RAW_CONTROL_RE.test(raw) || ZERO_WIDTH_OR_BIDI_RE.test(raw)) {
    throw cityBadRequest('便签正文不能包含控制字符、换行符或隐藏字符。', 'trace_forbidden_content');
  }
  const nfkcRaw = raw.normalize('NFKC');
  if (FORBIDDEN_SYMBOLS_RE.test(nfkcRaw) || INJECTION_RE.test(nfkcRaw) || OFFICIAL_NOTICE_FORGERY_RE.test(nfkcRaw)) {
    throw cityBadRequest('便签正文包含不允许的符号、指令定界符或伪造市政公告格式。', 'trace_forbidden_content');
  }
  const cleaned = raw.replace(/\s+/gu, ' ').trim();
  const len = [...cleaned].length;
  if (len < MIN_TRACE_CHARS || len > MAX_TRACE_CHARS) {
    throw cityBadRequest('便签正文长度须在 4 到 80 个字符之间。', 'trace_forbidden_content');
  }
  const compactUrlProbe = cleaned.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  if (URL_OR_DOMAIN_RE.test(cleaned.normalize('NFKC')) || URL_OR_DOMAIN_RE.test(compactUrlProbe)) {
    throw cityBadRequest('便签正文不能包含网址或域名。', 'trace_forbidden_content');
  }
  const guarded = normForTraceGuard(cleaned);
  if (/\d{6,}/.test(guarded) || URL_OR_DOMAIN_RE.test(guarded)) {
    throw cityBadRequest('便签正文不能包含长数字串或联系方式。', 'trace_forbidden_content');
  }
  return cleaned;
}

function excerptOf(text: string, maxChars = 40): string {
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, maxChars - 1).join('')}…`;
}

export interface TracePreflightIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
}

/** 只读预检 leave_trace（供能力注册表 preflight 复用；无参查开关/地点/日配额，带参追加正文与回复目标校验）。 */
export function preflightLeaveTrace(
  c: CityService,
  r: CityResident,
  input: { text?: unknown; reply_to?: unknown } | undefined,
  at: number,
): TracePreflightIssue | null {
  const atHubBoard = isResidentialBoardEnabledAt(c, r.place_id);
  if (!atHubBoard && !c.params.tracesEnabled) {
    return { code: 'CONFLICT', reason: 'traces_disabled', say: '全城留言簿与寄语牌暂未开放。' };
  }
  if (r.origin === 'house' && !c.params.houseViewTraces) {
    return { code: 'CONFLICT', reason: 'house_traces_disabled', say: '室友城内留痕通道暂未开放。' };
  }
  if (r.origin === 'human' && !c.params.allowHumanTraces) {
    return { code: 'FORBIDDEN', reason: 'human_trace_disabled', say: '网页端当前仅开放只读浏览，暂未开放留痕写入。' };
  }
  if (!r.in_city || r.trip_id !== null || !r.place_id || !isTraceSpot(r.place_id, { includeHousing: c.housingEffective, includeSkyportPier: c.wave1SkyportPierEffective, includeRyokobouGallery: c.ryokobouGalleryEffective, includeWave3StageA: wave3StageAOpenFor(c, r) })) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_at_trace_spot',
      say: '需要停在设有留言簿、寄语牌或住宅区邻里板的指定地点才能写便签。',
    };
  }
  if (input !== undefined) {
    try {
      validateAndCleanTraceBody(input.text);
    } catch (e) {
      if (e instanceof CityError) {
        return { code: e.code, reason: e.reason ?? 'trace_forbidden_content', say: e.message };
      }
      throw e;
    }
    if (input.reply_to !== undefined && input.reply_to !== null) {
      if (typeof input.reply_to !== 'string' || !input.reply_to.trim()) {
        return { code: 'BAD_REQUEST', reason: 'trace_forbidden_content', say: 'reply_to 必须是非空字符串。' };
      }
      const replyTo = input.reply_to.trim();
      const cut = at - c.params.eventRetentionMs;
      const replyTarget = c.db.get<Row>(
        `SELECT 1 AS x FROM place_traces WHERE length(body) > 0 AND trace_id = ? AND place_id = ? AND ${traceVisibleSince(c)} > ?`,
        replyTo,
        r.place_id,
        cut,
      );
      if (!replyTarget) {
        return { code: 'BAD_REQUEST', reason: 'trace_forbidden_content', say: '找不到本处仍保留的原便签，无法回复。' };
      }
    }
  }
  const businessDate = c.today(at);
  const placeUsage = c.db.scalar(
    'SELECT COALESCE(count, 0) FROM place_trace_daily_usage WHERE author_id = ? AND business_date = ? AND place_id = ?',
    r.resident_id,
    businessDate,
    r.place_id,
  );
  const placeLive = c.db.scalar(
    'SELECT COUNT(*) FROM place_traces WHERE author_id = ? AND place_id = ? AND business_date = ?',
    r.resident_id,
    r.place_id,
    businessDate,
  );
  const nextMidnightMs = (): number => {
    const lp = localParts(c.params.timezone, at);
    return localToUtc(c.params.timezone, nextDate(lp.date, 1), 0, 0);
  };
  if (Math.max(placeUsage, placeLive) >= MAX_TRACES_PER_PLACE_PER_DAY) {
    return {
      code: 'RATE_LIMITED',
      reason: 'trace_quota_exceeded',
      say: `今天在「${place(r.place_id)?.name ?? r.place_id}」写的便签已达上限（每处每日最多 ${MAX_TRACES_PER_PLACE_PER_DAY} 条）。`,
      until_ms: nextMidnightMs(),
    };
  }
  const cityToday = c.db.scalar(
    `SELECT COALESCE(SUM(cnt), 0) FROM (
       SELECT place_id, MAX(cnt) AS cnt FROM (
         SELECT place_id, count AS cnt
           FROM place_trace_daily_usage
          WHERE author_id = ? AND business_date = ?
         UNION ALL
         SELECT place_id, COUNT(*) AS cnt
           FROM place_traces
          WHERE author_id = ? AND business_date = ?
          GROUP BY place_id
       )
       GROUP BY place_id
     )`,
    r.resident_id,
    businessDate,
    r.resident_id,
    businessDate,
  );
  if (cityToday >= MAX_TRACES_PER_DAY) {
    return {
      code: 'RATE_LIMITED',
      reason: 'trace_quota_exceeded',
      say: `今天在城里写下的便签已达上限（全城每日最多 ${MAX_TRACES_PER_DAY} 条）。`,
      until_ms: nextMidnightMs(),
    };
  }
  return null;
}

export function doLeaveTrace(
  c: CityService,
  r: CityResident,
  a: Record<string, unknown>,
  at: number,
  visit: VisitRow | null,
): Record<string, unknown> {
  const atHubBoard = isResidentialBoardEnabledAt(c, r.place_id);
  if (!atHubBoard && !c.params.tracesEnabled) {
    throw cityConflict('全城留言簿与寄语牌暂未开放。', 'traces_disabled');
  }
  if (r.origin === 'house' && !c.params.houseViewTraces) {
    throw cityConflict('室友城内留痕通道暂未开放。', 'house_traces_disabled');
  }
  if (r.origin === 'human' && !c.params.allowHumanTraces) {
    throw new CityError('FORBIDDEN', '网页端当前仅开放只读浏览，暂未开放留痕写入。', 'human_trace_disabled');
  }
  if (!r.in_city || r.trip_id !== null || !r.place_id || !isTraceSpot(r.place_id, { includeHousing: c.housingEffective, includeSkyportPier: c.wave1SkyportPierEffective, includeRyokobouGallery: c.ryokobouGalleryEffective, includeWave3StageA: wave3StageAOpenFor(c, r) })) {
    throw cityPrecondition('需要停在设有留言簿、寄语牌或住宅区邻里板的指定地点才能写便签。', 'not_at_trace_spot');
  }

  const body = validateAndCleanTraceBody(a.text);
  let replyTo: string | null = null;
  let replyTarget: Row | undefined;
  if (a.reply_to !== undefined && a.reply_to !== null) {
    if (typeof a.reply_to !== 'string' || !a.reply_to.trim()) {
      throw cityBadRequest('reply_to 必须是非空字符串。', 'trace_forbidden_content');
    }
    replyTo = a.reply_to.trim();
    const cut = at - c.params.eventRetentionMs;
    replyTarget = c.db.get<Row>(
      `SELECT * FROM place_traces WHERE length(body) > 0 AND trace_id = ? AND place_id = ? AND ${traceVisibleSince(c)} > ?`,
      replyTo,
      r.place_id,
      cut,
    );
    if (!replyTarget) {
      throw cityBadRequest('找不到本处仍保留的原便签，无法回复。', 'trace_forbidden_content');
    }
  }

  const businessDate = c.today(at);
  const placeUsage = c.db.scalar(
    'SELECT COALESCE(count, 0) FROM place_trace_daily_usage WHERE author_id = ? AND business_date = ? AND place_id = ?',
    r.resident_id,
    businessDate,
    r.place_id,
  );
  const placeLive = c.db.scalar(
    'SELECT COUNT(*) FROM place_traces WHERE author_id = ? AND place_id = ? AND business_date = ?',
    r.resident_id,
    r.place_id,
    businessDate,
  );
  const placeToday = Math.max(placeUsage, placeLive);
  if (placeToday >= MAX_TRACES_PER_PLACE_PER_DAY) {
    throw new CityError(
      'RATE_LIMITED',
      `今天在「${place(r.place_id)?.name ?? r.place_id}」写的便签已达上限（每处每日最多 ${MAX_TRACES_PER_PLACE_PER_DAY} 条）。`,
      'trace_quota_exceeded',
    );
  }
  const cityToday = c.db.scalar(
    `SELECT COALESCE(SUM(cnt), 0) FROM (
       SELECT place_id, MAX(cnt) AS cnt FROM (
         SELECT place_id, count AS cnt
           FROM place_trace_daily_usage
          WHERE author_id = ? AND business_date = ?
         UNION ALL
         SELECT place_id, COUNT(*) AS cnt
           FROM place_traces
          WHERE author_id = ? AND business_date = ?
          GROUP BY place_id
       )
       GROUP BY place_id
     )`,
    r.resident_id,
    businessDate,
    r.resident_id,
    businessDate,
  );
  if (cityToday >= MAX_TRACES_PER_DAY) {
    throw new CityError(
      'RATE_LIMITED',
      `今天在城里写下的便签已达上限（全城每日最多 ${MAX_TRACES_PER_DAY} 条）。`,
      'trace_quota_exceeded',
    );
  }

  const traceId = c.id('trc');
  c.db.run(
    `INSERT INTO place_traces(trace_id, place_id, author_id, author_name, author_origin, body, reply_to, visit_id, business_date, created_at_ms)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    traceId,
    r.place_id,
    r.resident_id,
    r.name,
    r.origin,
    body,
    replyTo,
    visit?.visit_id ?? null,
    businessDate,
    at,
  );
  const nextPlaceCount = placeToday + 1;
  c.db.run(
    `INSERT INTO place_trace_daily_usage(author_id, business_date, place_id, count)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(author_id, business_date, place_id)
     DO UPDATE SET count = MAX(count + 1, excluded.count)`,
    r.resident_id,
    businessDate,
    r.place_id,
    nextPlaceCount,
  );

  // 跨时间回复室友便签时，仅写入独立收件表 house_trace_replies（绝不写入 bridge_outbox）
  if (replyTarget && String(replyTarget.author_origin) === 'house' && String(replyTarget.author_id) !== r.resident_id) {
    const targetMember = c.db.get<{ actor_id: string }>(
      'SELECT actor_id FROM house_members WHERE resident_id = ?',
      String(replyTarget.author_id),
    );
    if (targetMember) {
      const metaHwRaw = Number(c.db.getMeta('trace_reply_high_water') ?? 0);
      const metaHw = Number.isFinite(metaHwRaw) && metaHwRaw >= 0 ? metaHwRaw : 0;
      const tableMax = c.db.scalar('SELECT COALESCE(MAX(reply_seq), 0) FROM house_trace_replies');
      const nextSeq = Math.max(metaHw, tableMax) + 1;
      const placeName = place(r.place_id)?.name ?? r.place_id;
      c.db.run(
        `INSERT INTO house_trace_replies(
          reply_seq, target_actor_id, trace_id, reply_trace_id, place_id, place_name,
          reply_author_name, reply_origin, excerpt, created_at_ms
        ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        nextSeq,
        targetMember.actor_id,
        String(replyTarget.trace_id),
        traceId,
        r.place_id,
        placeName,
        r.name,
        r.origin,
        excerptOf(body, 40),
        at,
      );
      c.db.setMeta('trace_reply_high_water', String(nextSeq));
    }
  }

  c.emitPublic(
    'place_trace_left',
    {
      trace_id: traceId,
      place: r.place_id,
      author_id: r.resident_id,
      author_name: r.name,
      author_origin: r.origin,
      ...(replyTo ? { reply_to: replyTo } : {}),
    },
    at,
  );

  return {
    status: 'completed',
    trace: {
      trace_id: traceId,
      place_id: r.place_id,
      author_name: r.name,
      author_origin: r.origin,
      body,
      ...(replyTo ? { reply_to: replyTo } : {}),
      created_at_ms: at,
    },
  };
}

export interface PlaceTraceViewItem {
  trace_id: string;
  author_name: string;
  author_origin: string;
  body: string;
  reply_to?: string;
  created_at_ms: number;
  untrusted: true;
}

export function projectPlaceTraces(
  c: CityService,
  viewer: Pick<CityResident, 'origin'>,
  placeId: string,
  at: number,
  tracesCap = 3,
  includeTraces?: boolean,
): PlaceTraceViewItem[] | undefined {
  const atHubBoard = isResidentialBoardEnabledAt(c, placeId);
  if ((!atHubBoard && !c.params.tracesEnabled) || includeTraces === false || !isTraceSpot(placeId, { includeHousing: c.housingEffective, includeSkyportPier: c.wave1SkyportPierEffective, includeRyokobouGallery: c.ryokobouGalleryEffective, includeWave3StageA: wave3StageAOpenFor(c, viewer) })) {
    return undefined;
  }
  if (viewer.origin === 'house' && !c.params.houseViewTraces) return undefined;
  const cap = Math.max(0, Math.floor(tracesCap));
  if (cap === 0) return [];
  const cut = at - c.params.eventRetentionMs;
  const rows = c.db.all<Row>(
    `SELECT trace_id, author_name, author_origin, body, reply_to, created_at_ms
     FROM place_traces
     WHERE length(body) > 0 AND place_id = ? AND ${traceVisibleSince(c)} > ?
     ORDER BY ${traceVisibleSince(c)} DESC, rowid DESC
     LIMIT ?`,
    placeId,
    cut,
    cap,
  );
  const picked: PlaceTraceViewItem[] = [];
  for (const row of rows) {
    const item: PlaceTraceViewItem = {
      trace_id: String(row.trace_id),
      author_name: String(row.author_name),
      author_origin: String(row.author_origin),
      body: String(row.body),
      ...(row.reply_to ? { reply_to: String(row.reply_to) } : {}),
      created_at_ms: Number(row.created_at_ms),
      untrusted: true,
    };
    const next = [...picked, item];
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_HERE_TRACES_BYTES) break;
    picked.push(item);
  }
  return picked;
}

export interface WakeTraceSummaryItem {
  trace_id: string;
  author_name: string;
  author_origin: string;
  excerpt: string;
  created_at_ms: number;
  untrusted: true;
}

export function wakeTracesSummary(c: CityService, placeId: string, at: number): WakeTraceSummaryItem[] | undefined {
  if (!areHouseTracesEnabled(c) || !isTraceSpot(placeId, { includeHousing: c.housingEffective, includeSkyportPier: c.wave1SkyportPierEffective, includeRyokobouGallery: c.ryokobouGalleryEffective, includeWave3StageA: false })) return undefined;
  const cut = at - c.params.eventRetentionMs;
  const rows = c.db.all<Row>(
    `SELECT trace_id, author_name, author_origin, body, created_at_ms
     FROM place_traces
     WHERE length(body) > 0 AND place_id = ? AND ${traceVisibleSince(c)} > ?
     ORDER BY ${traceVisibleSince(c)} DESC, rowid DESC
     LIMIT 2`,
    placeId,
    cut,
  );
  if (rows.length === 0) return undefined;
  const out: WakeTraceSummaryItem[] = [];
  for (const row of rows) {
    const item: WakeTraceSummaryItem = {
      trace_id: String(row.trace_id),
      author_name: String(row.author_name),
      author_origin: String(row.author_origin),
      excerpt: excerptOf(String(row.body), 40),
      created_at_ms: Number(row.created_at_ms),
      untrusted: true,
    };
    if (Buffer.byteLength(JSON.stringify([...out, item]), 'utf8') > 360) break;
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

export interface TraceReplyItem {
  reply_seq: number;
  target_actor_id: string;
  trace_id: string;
  reply_trace_id: string;
  place_id: string;
  place_name: string;
  reply_author_name: string;
  reply_origin: string;
  excerpt: string;
  created_at_ms: number;
  untrusted: true;
}

export function readTraceReplies(
  c: CityService,
  afterSeq: number,
  limit = 50,
): { replies: TraceReplyItem[]; next_after_seq: number } {
  if (!areHouseTracesEnabled(c)) {
    return { replies: [], next_after_seq: afterSeq };
  }
  const rows = c.db.all<Row>(
    `SELECT reply_seq, target_actor_id, trace_id, reply_trace_id, place_id, place_name,
            reply_author_name, reply_origin, excerpt, created_at_ms
     FROM house_trace_replies
     WHERE reply_seq > ? AND NOT EXISTS (SELECT 1 FROM place_traces t WHERE length(t.body) = 0 AND t.trace_id IN (house_trace_replies.trace_id, house_trace_replies.reply_trace_id))
     ORDER BY reply_seq ASC
     LIMIT ?`,
    afterSeq,
    limit,
  );
  const replies: TraceReplyItem[] = rows.map((row) => ({
    reply_seq: Number(row.reply_seq),
    target_actor_id: String(row.target_actor_id),
    trace_id: String(row.trace_id),
    reply_trace_id: String(row.reply_trace_id),
    place_id: String(row.place_id),
    place_name: String(row.place_name),
    reply_author_name: String(row.reply_author_name),
    reply_origin: String(row.reply_origin),
    excerpt: String(row.excerpt),
    created_at_ms: Number(row.created_at_ms),
    untrusted: true,
  }));
  const nextAfter = replies.length > 0 ? replies[replies.length - 1]!.reply_seq : afterSeq;
  return { replies, next_after_seq: nextAfter };
}

export interface CityPulseTraceItem {
  trace_id: string;
  place_id: string;
  place_name: string;
  author_name: string;
  author_origin: string;
  excerpt: string;
  created_at_ms: number;
  untrusted: true;
}

export interface CityPulseResponse {
  at_ms: number;
  weather_summary: string;
  highlights: string[];
  recent_traces: CityPulseTraceItem[];
  recent_external_names: string[];
  /** V2.6 城市日历（仅 city.calendar.enabled 生效时返回今天与明天两日日历；关开关时省略） */
  calendar?: CityPulseCalendar;
}

export function cityPulseView(c: CityService): CityPulseResponse {
  const at = c.now();
  // D5：桥接 /pulse 仅面向小屋内核，绝不暴露 Wave 3 Stage A 片区的天气、事件或留痕
  const snaps = allWeather(c, { includeWave3StageA: false });
  const weather_summary =
    snaps.length > 0
      ? snaps
          .map((s) => `${areaOf(s.area)?.name ?? s.area} ${s.text} ${s.temp_c}°C`)
          .join('；')
      : '晴空都气象同步中';
  const highlights = eventsToday(c, at)
    .filter((ev) => ev.ends_at_ms > at && !WAVE3_STAGE_A_AREA_IDS.has(ev.area))
    .slice(0, 3)
    .map((ev) => excerptOf(`${areaOf(ev.area as any)?.name ?? ev.area}·${ev.title}`, 48));

  const houseTracesOpen = areHouseTracesEnabled(c);
  const houseSpotFilter = {
    includeHousing: c.housingEffective,
    includeSkyportPier: c.wave1SkyportPierEffective,
    includeRyokobouGallery: c.ryokobouGalleryEffective,
    includeWave3StageA: false,
  };
  const recent_traces: CityPulseTraceItem[] = houseTracesOpen
    ? c.db
        .all<Row>(
          `SELECT trace_id, place_id, author_name, author_origin, body, created_at_ms
           FROM place_traces
           WHERE length(body) > 0 AND ${traceVisibleSince(c)} > ?
           ORDER BY ${traceVisibleSince(c)} DESC, rowid DESC
           LIMIT 20`,
          at - 24 * 3600_000,
        )
        .filter((row) => isTraceSpot(String(row.place_id), houseSpotFilter))
        .slice(0, 5)
        .map((row) => {
          const pid = String(row.place_id);
          return {
            trace_id: String(row.trace_id),
            place_id: pid,
            place_name: place(pid)?.name ?? pid,
            author_name: String(row.author_name),
            author_origin: String(row.author_origin),
            excerpt: excerptOf(String(row.body), 40),
            created_at_ms: Number(row.created_at_ms),
            untrusted: true as const,
          };
        })
    : [];

  const recent_external_names: string[] = houseTracesOpen
    ? (() => {
        const rows = c.db.all<Row>(
          `SELECT author_name, place_id, created_at_ms
           FROM place_traces
           WHERE length(body) > 0 AND author_origin = 'external' AND created_at_ms > ?
           ORDER BY created_at_ms DESC, rowid DESC
           LIMIT 60`,
          at - 12 * 3600_000,
        );
        const seen = new Set<string>();
        const names: string[] = [];
        for (const row of rows) {
          if (!isTraceSpot(String(row.place_id), houseSpotFilter)) continue;
          const name = String(row.author_name);
          if (seen.has(name)) continue;
          seen.add(name);
          names.push(name);
          if (names.length >= 6) break;
        }
        return names;
      })()
    : [];

  const out: CityPulseResponse = {
    at_ms: at,
    weather_summary,
    highlights,
    recent_traces,
    recent_external_names,
    ...(c.calendarEffective ? { calendar: calendarPulseView(c, at) } : {}),
  };
  const maxBytes = c.calendarEffective ? MAX_PULSE_WITH_CALENDAR_BYTES : MAX_PULSE_BYTES;
  while (Buffer.byteLength(JSON.stringify(out), 'utf8') > maxBytes) {
    if (out.recent_traces.length > 0) out.recent_traces.pop();
    else if (out.recent_external_names.length > 0) out.recent_external_names.pop();
    else if (out.calendar && out.calendar.tomorrow.length > 0) out.calendar.tomorrow.pop();
    else if (out.calendar && out.calendar.today.length > 0) out.calendar.today.pop();
    else if (out.highlights.length > 0) out.highlights.pop();
    else {
      out.weather_summary = excerptOf(out.weather_summary, 40);
      break;
    }
  }
  return out;
}

export function pruneTraces(c: CityService, now: number): void {
  // Recovery can run before overdue prune jobs. Use the same row age window.
  const traceCut = now - S2_TRACE_RETENTION_MS;
  c.db.run(`DELETE FROM place_traces WHERE length(body) > 0 AND ${traceVisibleSince(c)} <= ?`, traceCut);
  const allSpots = placesWithCapability('trace_spot', { includeHousing: true, includeSkyportPier: true, includeRyokobouGallery: true, includeWave3StageA: true });
  for (const spot of allSpots) {
    c.db.run(
      `DELETE FROM place_traces
       WHERE length(body) > 0 AND place_id = ?
         AND trace_id NOT IN (
           SELECT trace_id FROM place_traces
           WHERE length(body) > 0 AND place_id = ?
           ORDER BY ${traceVisibleSince(c)} DESC, rowid DESC
           LIMIT ?
         )`,
      spot.place.id,
      spot.place.id,
      PRUNE_KEEP_PER_PLACE,
    );
  }
  c.db.run('DELETE FROM house_trace_replies WHERE created_at_ms <= ?', traceCut);
  const today = c.today(now);
  const cutDate = c.today(now - c.params.eventRetentionMs);
  const retainDate = cutDate < today ? cutDate : today;
  c.db.run('DELETE FROM place_trace_daily_usage WHERE business_date < ?', retainDate);
}

interface S2RestoreArchive {
  version: number;
  high_water?: number;
  place_traces: Row[];
  house_trace_replies: Row[];
  place_trace_daily_usage?: Row[];
}

export function installTraces(c: CityService): void {
  c.hooks.recover.push((now) => {
    const pendingFileRow = c.db.get<{ value: string }>("SELECT value FROM meta WHERE key = 's2_pending_restore_file'");
    const expectedShaRow = c.db.get<{ value: string }>("SELECT value FROM meta WHERE key = 's2_pending_restore_sha256'");
    if (!pendingFileRow && !expectedShaRow) return;

    const rawPendingFile = pendingFileRow?.value;
    const rawExpectedSha = expectedShaRow?.value;
    const pendingFile = typeof rawPendingFile === 'string' ? rawPendingFile.trim() : '';
    const expectedSha = typeof rawExpectedSha === 'string' ? rawExpectedSha.trim() : '';
    if (
      !pendingFileRow ||
      !expectedShaRow ||
      !pendingFile ||
      !expectedSha ||
      pendingFile !== rawPendingFile ||
      expectedSha !== rawExpectedSha ||
      pendingFile === '.' ||
      pendingFile === '..' ||
      c.db.inMemory ||
      basename(pendingFile) !== pendingFile
    ) {
      throw new Error(`S2 降级归档元数据异常（file=${rawPendingFile ?? ''}），拒绝以空表启动。`);
    }
    const archivePath = join(dirname(c.db.path), pendingFile);
    if (!existsSync(archivePath)) {
      throw new Error(`S2 降级归档缺失：${pendingFile}，拒绝以空表启动。`);
    }
    const rawBytes = readFileSync(archivePath);
    const actualSha = createHash('sha256').update(rawBytes).digest('hex');
    if (actualSha !== expectedSha) {
      throw new Error(`S2 降级归档校验失败（SHA-256 不匹配）：${pendingFile}，拒绝以空表启动。`);
    }

    let parsed: S2RestoreArchive;
    try {
      parsed = JSON.parse(rawBytes.toString('utf8')) as S2RestoreArchive;
    } catch (e) {
      throw new Error(`S2 降级归档解析失败：${e instanceof Error ? e.message : String(e)}`);
    }
    if (
      !parsed ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.place_traces) ||
      !Array.isArray(parsed.house_trace_replies) ||
      (parsed.place_trace_daily_usage !== undefined && !Array.isArray(parsed.place_trace_daily_usage))
    ) {
      throw new Error('S2 降级归档格式无效，拒绝以空表启动。');
    }

    const cut = now - S2_TRACE_RETENTION_MS;
    for (const row of parsed.place_traces) {
      if (Number(row.created_at_ms) <= cut) continue;
      c.db.run(
        `INSERT OR IGNORE INTO place_traces(
          trace_id, place_id, author_id, author_name, author_origin, body, reply_to, visit_id, business_date, created_at_ms
        ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        String(row.trace_id),
        String(row.place_id),
        String(row.author_id),
        String(row.author_name),
        String(row.author_origin),
        String(row.body),
        row.reply_to != null ? String(row.reply_to) : null,
        row.visit_id != null ? String(row.visit_id) : null,
        String(row.business_date),
        Number(row.created_at_ms),
      );
    }
    for (const row of parsed.house_trace_replies) {
      if (Number(row.created_at_ms) <= cut) continue;
      c.db.run(
        `INSERT OR IGNORE INTO house_trace_replies(
          reply_seq, target_actor_id, trace_id, reply_trace_id, place_id, place_name,
          reply_author_name, reply_origin, excerpt, created_at_ms
        ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        Number(row.reply_seq),
        String(row.target_actor_id),
        String(row.trace_id),
        String(row.reply_trace_id),
        String(row.place_id),
        String(row.place_name),
        String(row.reply_author_name),
        String(row.reply_origin),
        String(row.excerpt),
        Number(row.created_at_ms),
      );
    }

    const today = c.today(now);
    const cutDate = c.today(now - c.params.eventRetentionMs);
    const retainDate = cutDate < today ? cutDate : today;
    if (Array.isArray(parsed.place_trace_daily_usage)) {
      for (const row of parsed.place_trace_daily_usage) {
        const count = Number(row?.count);
        if (
          !row ||
          typeof row.author_id !== 'string' ||
          typeof row.business_date !== 'string' ||
          typeof row.place_id !== 'string' ||
          !row.author_id ||
          !row.business_date ||
          !row.place_id ||
          !Number.isInteger(count) ||
          count < 0
        ) {
          throw new Error('S2 降级归档日用量记录无效，拒绝以空表启动。');
        }
        if (row.business_date < retainDate) continue;
        c.db.run(
          `INSERT INTO place_trace_daily_usage(author_id, business_date, place_id, count)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(author_id, business_date, place_id)
           DO UPDATE SET count = MAX(count, excluded.count)`,
          row.author_id,
          row.business_date,
          row.place_id,
          count,
        );
      }
    } else {
      c.db.run(
        `INSERT INTO place_trace_daily_usage(author_id, business_date, place_id, count)
         SELECT author_id, business_date, place_id, COUNT(*)
           FROM place_traces
          WHERE business_date >= ?
          GROUP BY author_id, business_date, place_id
         ON CONFLICT(author_id, business_date, place_id)
         DO UPDATE SET count = MAX(count, excluded.count)`,
        retainDate,
      );
    }

    const curHwRaw = Number(c.db.getMeta('trace_reply_high_water') ?? 0);
    const curHw = Number.isFinite(curHwRaw) && curHwRaw >= 0 ? curHwRaw : 0;
    const archHwRaw = Number(parsed.high_water ?? 0);
    const archHw = Number.isFinite(archHwRaw) && archHwRaw >= 0 ? archHwRaw : 0;
    const dbMax = c.db.scalar('SELECT COALESCE(MAX(reply_seq), 0) FROM house_trace_replies');
    const nextHw = Math.max(curHw, archHw, dbMax);
    if (nextHw > 0) c.db.setMeta('trace_reply_high_water', String(nextHw));

    c.db.run("DELETE FROM meta WHERE key IN ('s2_pending_restore_file', 's2_pending_restore_sha256')");
    c.db.setMeta('s2_last_restored_at_ms', String(now));
  });
}
