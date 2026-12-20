/**
 * 晴空都生态 C2（声明式 UGC）：公开沙龙（host_salon / join_salon / leave_salon）与风物手账小册（bind_booklet）。
 *
 * 设计要点：
 *  - 沙龙建在 V2.3 已上线的 activities 框架上：开场时按沙龙类别为到场主办人与报名者拉起 salon:* 活动；
 *  - 押金严格走复式 ledger() 托管进 sys:escrow：按时开场（或零人报名取消 / 露天雨天闭园豁免）原路退回，无故未开场划入 sys:civic_fund；
 *  - 所有玩家填写文本（沙龙标题、小册书名与快照条目）均过 hasForbiddenPlayerText 并显式标 untrusted: true；
 *  - 关开关（city.ugc.enabled = false）时零写库、零透出，但仍注册定时作业与恢复钩子以确保既有未结沙龙妥善收口。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { findActivityDef } from './activity-catalog.js';
import { interruptRunningActivity, runningActivity } from './activities.js';
import { ambiguousPlaceIssue } from './place-input.js';
import { itemName, place, resolvePublicPlaceInput, type Place } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, type CityErrorCode } from './errors.js';
import {
  CIVIC_ESCROW,
  CIVIC_FUND,
  ledger,
  logItem,
  purseOf,
  sanitizeItemMeta,
  wallet,
  type BookletEntry,
  type FlyleafEntry,
} from './ledger.js';
import { contentIsHidden } from './moderation.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { placeOpen, spendable } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { effectiveVisitReturnSchedule, openVisitOf, type VisitRow } from './visits.js';
import { checkHouseFinanceEligibility } from './wallet-migration.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const SALON_CATEGORIES = ['reading', 'boardgame', 'walk', 'tea', 'craft_swap'] as const;
export type SalonCategory = (typeof SALON_CATEGORIES)[number];

export const SALON_CATEGORY_LABELS: Record<SalonCategory, string> = {
  reading: '读书会',
  boardgame: '桌游局',
  walk: '散步',
  tea: '茶会',
  craft_swap: '手作交换',
};

const SALON_CATEGORY_ALIASES = new Map<string, SalonCategory>([
  ['reading', 'reading'],
  ['读书会', 'reading'],
  ['boardgame', 'boardgame'],
  ['桌游局', 'boardgame'],
  ['walk', 'walk'],
  ['散步', 'walk'],
  ['tea', 'tea'],
  ['茶会', 'tea'],
  ['craft_swap', 'craft_swap'],
  ['craft-swap', 'craft_swap'],
  ['手作交换', 'craft_swap'],
]);

export const SALON_TITLE_MAX_CHARS = 60;
export const SALON_MIN_LEAD_MS = HOUR;
export const SALON_MAX_LEAD_MS = 7 * DAY;
export const SALON_MIN_DURATION_MIN = 30;
export const SALON_MAX_DURATION_MIN = 120;
export const SALON_DEFAULT_DURATION_MIN = 60;
export const SALON_MIN_PARTICIPANTS = 2;
export const SALON_MAX_PARTICIPANTS = 12;
export const SALON_DEFAULT_MAX_PARTICIPANTS = 6;
export const SALON_MAX_DEPOSIT_YEN = 1000;

export const BOOKLET_TITLE_MAX_CHARS = 40;
export const BOOKLET_MAX_ENTRIES = 5;
export const BOOKLET_WEEKLY_LIMIT = 2;
export const BOOKLET_WEEK_MS = 7 * DAY;

export type SalonStatus = 'scheduled' | 'running' | 'completed' | 'no_show' | 'cancelled';
export type SalonDepositStatus = 'none' | 'held' | 'refunded' | 'forfeited';

export interface SalonRow {
  salon_id: string;
  host_id: string;
  category: SalonCategory;
  title: string;
  area: string;
  place_id: string;
  starts_at: number;
  ends_at: number;
  duration_minutes: number;
  max_participants: number;
  deposit_yen: number;
  deposit_status: SalonDepositStatus;
  status: SalonStatus;
  created_at: number;
  opened_at: number | null;
  resolved_at: number | null;
}

export interface SalonSignupRow {
  salon_id: string;
  resident_id: string;
  role: 'host' | 'guest';
  status: 'joined' | 'left';
  joined_at: number;
  left_at: number | null;
}

export interface SalonProjection {
  salon_id: string;
  category: SalonCategory;
  category_label: string;
  title?: string;
  untrusted: true;
  host_id: string;
  host_name: string;
  area: string;
  place_id: string;
  place_name: string;
  starts_at_ms: number;
  ends_at_ms: number;
  duration_minutes: number;
  max_participants: number;
  joined_count: number;
  deposit_yen: number;
  deposit_status: SalonDepositStatus;
  status: SalonStatus;
  created_at_ms: number;
}

export type UgcAction = 'host_salon' | 'join_salon' | 'leave_salon' | 'bind_booklet';

export interface HostSalonInput {
  category?: unknown;
  theme?: unknown;
  title?: unknown;
  place_id?: unknown;
  place?: unknown;
  starts_at_ms?: unknown;
  starts_at?: unknown;
  starts_in_minutes?: unknown;
  duration_minutes?: unknown;
  minutes?: unknown;
  max_participants?: unknown;
  deposit_yen?: unknown;
  deposit?: unknown;
}

export interface JoinLeaveSalonInput {
  salon_id?: unknown;
  id?: unknown;
}

export interface BindBookletInput {
  title?: unknown;
  sources?: unknown;
  entries?: unknown;
}

export interface UgcIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  data?: Record<string, unknown>;
}

function issue(
  code: CityErrorCode,
  reason: string,
  say: string,
  extra?: Pick<UgcIssue, 'until_ms' | 'data'>,
): UgcIssue {
  return { code, reason, say, ...extra };
}

function throwIssue(i: UgcIssue): never {
  const extra = i.data || i.until_ms !== undefined
    ? { ...(i.data ?? {}), ...(i.until_ms !== undefined ? { until_ms: i.until_ms } : {}) }
    : undefined;
  throw new CityError(i.code, i.say, i.reason, extra);
}

export function salonActivityDefId(category: SalonCategory): string {
  return category === 'craft_swap' ? 'salon:craft-swap' : `salon:${category}`;
}

export function parseSalonCategory(raw: unknown): SalonCategory | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SALON_CATEGORY_ALIASES.get(trimmed) ?? SALON_CATEGORY_ALIASES.get(trimmed.toLowerCase()) ?? null;
}

function salonById(c: CityService, salonId: string): SalonRow | undefined {
  if (!c.ugcSchemaReady) return undefined;
  return c.db.get<SalonRow>('SELECT * FROM salons WHERE salon_id = ?', salonId);
}

function joinedCountOf(c: CityService, salonId: string): number {
  return c.db.scalar("SELECT COUNT(*) FROM salon_signups WHERE salon_id = ? AND status = 'joined'", salonId);
}

function guestCountOf(c: CityService, salonId: string): number {
  return c.db.scalar(
    "SELECT COUNT(*) FROM salon_signups WHERE salon_id = ? AND role = 'guest' AND status = 'joined'",
    salonId,
  );
}

function projectSalonRow(c: CityService, row: SalonRow): SalonProjection {
  const host = c.resident(row.host_id);
  const p = place(row.place_id);
  return {
    salon_id: row.salon_id,
    category: row.category,
    category_label: SALON_CATEGORY_LABELS[row.category],
    ...(row.title ? { title: row.title } : {}),
    untrusted: true,
    host_id: row.host_id,
    host_name: host?.name ?? '居民',
    area: row.area,
    place_id: row.place_id,
    place_name: p?.name ?? row.place_id,
    starts_at_ms: Number(row.starts_at),
    ends_at_ms: Number(row.ends_at),
    duration_minutes: Number(row.duration_minutes),
    max_participants: Number(row.max_participants),
    joined_count: joinedCountOf(c, row.salon_id),
    deposit_yen: Number(row.deposit_yen),
    deposit_status: row.deposit_status,
    status: row.status,
    created_at_ms: Number(row.created_at),
  };
}

// ───────────────────────── 公开沙龙：校验与执行 ─────────────────────────

interface ParsedHostSalon {
  category: SalonCategory;
  title: string;
  place: Place;
  startsAt: number;
  durationMinutes: number;
  maxParticipants: number;
  depositYen: number;
}

function parseHostSalonInput(
  c: CityService,
  who: CityResident,
  raw: HostSalonInput,
  at: number,
): ParsedHostSalon | UgcIssue {
  const category = parseSalonCategory(raw.category ?? raw.theme);
  if (!category) {
    return issue(
      'BAD_REQUEST',
      'bad_salon_category',
      '沙龙主题须为固定 5 类之一：reading（读书会）/ boardgame（桌游局）/ walk（散步）/ tea（茶会）/ craft_swap（手作交换）。',
    );
  }
  if (typeof raw.title !== 'string') {
    return issue('BAD_REQUEST', 'bad_salon_title', `请填写沙龙标题（1～${SALON_TITLE_MAX_CHARS} 字）。`);
  }
  const title = sanitizeSingleLineText(sanitizeUserText(raw.title));
  if (hasForbiddenPlayerText(raw.title) || hasForbiddenPlayerText(title)) {
    return issue('BAD_REQUEST', 'forbidden_content', '沙龙标题包含不允许的符号、指令定界符或伪造市政公告格式。');
  }
  const titleLen = [...title].length;
  if (titleLen === 0 || titleLen > SALON_TITLE_MAX_CHARS) {
    return issue('BAD_REQUEST', 'bad_salon_title', `沙龙标题须为 1～${SALON_TITLE_MAX_CHARS} 个字符。`);
  }

  const rawPlace = raw.place_id ?? raw.place;
  let placeId: string;
  if (rawPlace === undefined || rawPlace === null || rawPlace === '') {
    placeId = who.place_id ?? '';
  } else if (typeof rawPlace === 'string') {
    placeId = rawPlace.trim();
  } else {
    return issue('BAD_REQUEST', 'bad_salon_place', 'place_id 须为公开地点编号或中文名。');
  }
  const resolved = resolvePublicPlaceInput(placeId, c.publicPlaceFilter(who));
  if (!resolved) {
    return issue('BAD_REQUEST', 'bad_salon_place', '沙龙必须开设在已开放的公开地点，不能选私有住处、入口或未开放地点。');
  }
  if ('ambiguous' in resolved) return ambiguousPlaceIssue(resolved.ambiguous);
  const targetPlace = resolved.place;

  let startsAt: number | null = null;
  const rawAbs = raw.starts_at_ms ?? raw.starts_at;
  if (rawAbs !== undefined && rawAbs !== null) {
    if (typeof rawAbs === 'number' && Number.isSafeInteger(rawAbs)) startsAt = rawAbs;
  } else if (raw.starts_in_minutes !== undefined && raw.starts_in_minutes !== null) {
    if (typeof raw.starts_in_minutes === 'number' && Number.isSafeInteger(raw.starts_in_minutes) && raw.starts_in_minutes > 0) {
      startsAt = at + raw.starts_in_minutes * MIN;
    }
  }
  if (startsAt === null || startsAt < at + SALON_MIN_LEAD_MS || startsAt > at + SALON_MAX_LEAD_MS) {
    return issue(
      'BAD_REQUEST',
      'bad_salon_time',
      '沙龙开始时间须在当前时刻起 1 小时至 7 天内（可传 starts_in_minutes 或 starts_at_ms）。',
    );
  }

  const rawDur = raw.duration_minutes ?? raw.minutes;
  let durationMinutes = SALON_DEFAULT_DURATION_MIN;
  if (rawDur !== undefined && rawDur !== null) {
    if (typeof rawDur !== 'number' || !Number.isSafeInteger(rawDur) || rawDur < SALON_MIN_DURATION_MIN || rawDur > SALON_MAX_DURATION_MIN) {
      return issue(
        'BAD_REQUEST',
        'bad_salon_duration',
        `沙龙时长须为 ${SALON_MIN_DURATION_MIN}～${SALON_MAX_DURATION_MIN} 的整数分钟。`,
      );
    }
    durationMinutes = rawDur;
  }

  const rawMax = raw.max_participants;
  let maxParticipants = SALON_DEFAULT_MAX_PARTICIPANTS;
  if (rawMax !== undefined && rawMax !== null) {
    if (typeof rawMax !== 'number' || !Number.isSafeInteger(rawMax) || rawMax < SALON_MIN_PARTICIPANTS || rawMax > SALON_MAX_PARTICIPANTS) {
      return issue(
        'BAD_REQUEST',
        'bad_salon_max_participants',
        `沙龙人数上限须为 ${SALON_MIN_PARTICIPANTS}～${SALON_MAX_PARTICIPANTS} 的整数（含主办人）。`,
      );
    }
    maxParticipants = rawMax;
  }

  const rawDep = raw.deposit_yen ?? raw.deposit;
  let depositYen = 0;
  if (rawDep !== undefined && rawDep !== null) {
    if (typeof rawDep !== 'number' || !Number.isSafeInteger(rawDep) || rawDep < 0 || rawDep > SALON_MAX_DEPOSIT_YEN) {
      return issue(
        'BAD_REQUEST',
        'bad_salon_deposit',
        `沙龙押金须为 0～${SALON_MAX_DEPOSIT_YEN.toLocaleString('en-US')} 的整数空币。`,
      );
    }
    depositYen = rawDep;
  }

  return { category, title, place: targetPlace, startsAt, durationMinutes, maxParticipants, depositYen };
}

function isUgcIssue(val: unknown): val is UgcIssue {
  return Boolean(val && typeof val === 'object' && 'code' in val && 'reason' in val && 'say' in val);
}

export function checkHostSalon(
  c: CityService,
  who: CityResident,
  raw?: HostSalonInput,
  visit?: VisitRow | null,
  at = c.now(),
): UgcIssue | null {
  if (!c.ugcEffective) return issue('BAD_REQUEST', 'unknown_action', '公开沙龙功能未开放。');
  if (who.in_city !== 1) return issue('PRECONDITION_FAILED', 'not_in_city', '你现在不在城里。');
  const existing = c.db.get<{ salon_id: string }>(
    "SELECT salon_id FROM salons WHERE host_id = ? AND status IN ('scheduled','running') LIMIT 1",
    who.resident_id,
  );
  if (existing) {
    return issue('PRECONDITION_FAILED', 'salon_host_limit', '每人同时只能主办 1 场尚未结束的公开沙龙。', {
      data: { salon_id: existing.salon_id },
    });
  }
  if (!raw) return null;
  const parsed = parseHostSalonInput(c, who, raw, at);
  if (isUgcIssue(parsed)) return parsed;
  if (parsed.depositYen > 0) {
    if (who.origin === 'house') {
      const elig = checkHouseFinanceEligibility(c, who, visit?.visit_id ?? null);
      if (!elig.eligible) {
        const reason = elig.reason === 'finance_house_disabled' ? 'house_finance_disabled' : elig.reason;
        return issue('PRECONDITION_FAILED', reason, elig.message);
      }
    }
    const can = spendable(c, who, visit ?? null);
    if (can.yen < parsed.depositYen) {
      if (wallet(c, who.resident_id).available >= parsed.depositYen) {
        return issue(
          'PRECONDITION_FAILED',
          'return_fare_reserved',
          `托管押金后就回不了家：需要 ${formatKongbi(parsed.depositYen)}，得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
          { data: { deposit_yen: parsed.depositYen, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen } },
        );
      }
      return issue(
        'PRECONDITION_FAILED',
        'insufficient_funds',
        `钱不够：押金需要 ${formatKongbi(parsed.depositYen)}，你能花的只有 ${formatKongbi(can.yen)}。`,
        { data: { deposit_yen: parsed.depositYen, spendable_yen: can.yen } },
      );
    }
  }
  return null;
}

export function executeHostSalon(
  c: CityService,
  who: CityResident,
  raw: HostSalonInput,
  visit: VisitRow | null,
  at = c.now(),
): Record<string, unknown> {
  const err = checkHostSalon(c, who, raw, visit, at);
  if (err) throwIssue(err);
  const parsed = parseHostSalonInput(c, who, raw, at);
  if (isUgcIssue(parsed)) throwIssue(parsed);

  const salonId = c.id('sal');
  const endsAt = parsed.startsAt + parsed.durationMinutes * MIN;
  const depositStatus: SalonDepositStatus = parsed.depositYen > 0 ? 'held' : 'none';

  c.db.run(
    `INSERT INTO salons(
       salon_id, host_id, category, title, area, place_id,
       starts_at, ends_at, duration_minutes, max_participants,
       deposit_yen, deposit_status, status, created_at, opened_at, resolved_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'scheduled', ?, NULL, NULL)`,
    salonId,
    who.resident_id,
    parsed.category,
    parsed.title,
    parsed.place.area,
    parsed.place.id,
    parsed.startsAt,
    endsAt,
    parsed.durationMinutes,
    parsed.maxParticipants,
    parsed.depositYen,
    depositStatus,
    at,
  );
  c.db.run(
    `INSERT INTO salon_signups(salon_id, resident_id, role, status, joined_at, left_at)
     VALUES (?, ?, 'host', 'joined', ?, NULL)`,
    salonId,
    who.resident_id,
    at,
  );

  if (parsed.depositYen > 0) {
    ledger(
      c,
      `salon:deposit:${salonId}`,
      'salon_deposit',
      '公开沙龙押金托管',
      [
        [purseOf(who.resident_id), -parsed.depositYen],
        [CIVIC_ESCROW, parsed.depositYen],
      ],
      visit?.visit_id ?? null,
    );
  }

  c.schedule('salon_start', `salon:start:${salonId}`, parsed.startsAt, { salonId });
  const row = salonById(c, salonId)!;
  return {
    status: 'completed',
    salon: projectSalonRow(c, row),
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

export function checkJoinSalon(
  c: CityService,
  who: CityResident,
  raw?: JoinLeaveSalonInput,
): UgcIssue | null {
  if (!c.ugcEffective) return issue('BAD_REQUEST', 'unknown_action', '公开沙龙功能未开放。');
  if (who.in_city !== 1) return issue('PRECONDITION_FAILED', 'not_in_city', '你现在不在城里。');
  if (!raw) {
    const avail = c.db.get<{ salon_id: string }>(
      `SELECT s.salon_id
       FROM salons s
       WHERE s.status IN ('scheduled','running')
         AND NOT EXISTS (
           SELECT 1 FROM salon_signups u WHERE u.salon_id = s.salon_id AND u.resident_id = ? AND u.status = 'joined'
         )
         AND (SELECT COUNT(*) FROM salon_signups u2 WHERE u2.salon_id = s.salon_id AND u2.status = 'joined') < s.max_participants
       LIMIT 1`,
      who.resident_id,
    );
    if (!avail) return issue('PRECONDITION_FAILED', 'salon_not_open', '当前没有可报名的公开沙龙。');
    return null;
  }
  const salonId = typeof (raw.salon_id ?? raw.id) === 'string' ? String(raw.salon_id ?? raw.id).trim() : '';
  if (!salonId) return issue('BAD_REQUEST', 'bad_salon_id', '请提供有效的沙龙编号 salon_id。');
  const salon = salonById(c, salonId);
  if (!salon) return issue('NOT_FOUND', 'salon_not_found', '找不到这场沙龙。');
  if (salon.status !== 'scheduled' && salon.status !== 'running') {
    return issue('PRECONDITION_FAILED', 'salon_not_open', '这场沙龙已结束或已取消，无法报名。');
  }
  const existing = c.db.get<SalonSignupRow>(
    'SELECT * FROM salon_signups WHERE salon_id = ? AND resident_id = ?',
    salonId,
    who.resident_id,
  );
  if (existing && existing.status === 'joined') {
    return issue('PRECONDITION_FAILED', 'salon_already_joined', '你已经报名这场沙龙了。');
  }
  if (joinedCountOf(c, salonId) >= salon.max_participants) {
    return issue('PRECONDITION_FAILED', 'salon_full', '这场沙龙的报名名额已满。');
  }
  return null;
}

export function executeJoinSalon(
  c: CityService,
  who: CityResident,
  raw: JoinLeaveSalonInput,
  at = c.now(),
): Record<string, unknown> {
  const err = checkJoinSalon(c, who, raw);
  if (err) throwIssue(err);
  const salonId = String(raw.salon_id ?? raw.id).trim();
  const salon = salonById(c, salonId)!;
  c.db.run(
    `INSERT INTO salon_signups(salon_id, resident_id, role, status, joined_at, left_at)
     VALUES (?, ?, 'guest', 'joined', ?, NULL)
     ON CONFLICT(salon_id, resident_id) DO UPDATE SET status = 'joined', joined_at = excluded.joined_at, left_at = NULL`,
    salonId,
    who.resident_id,
    at,
  );

  // 沙龙已经开场且报名者本人就在现场，立刻挂上本场 V2.3 持久活动
  if (salon.status === 'running' && who.in_city === 1 && !who.trip_id && who.place_id === salon.place_id) {
    startSalonActivityForParticipant(c, salon, who, at, false);
  }

  const recipients = [...new Set([salon.host_id, who.resident_id])];
  c.emitTo(
    recipients,
    'salon_joined',
    {
      salon_id: salon.salon_id,
      ...(salon.title ? { title: salon.title } : {}),
      untrusted: true,
      resident_id: who.resident_id,
      resident_name: who.name,
    },
    at,
  );

  return {
    status: 'completed',
    salon: projectSalonRow(c, salon),
  };
}

export function checkLeaveSalon(
  c: CityService,
  who: CityResident,
  raw?: JoinLeaveSalonInput,
): UgcIssue | null {
  if (!c.ugcEffective) return issue('BAD_REQUEST', 'unknown_action', '公开沙龙功能未开放。');
  if (who.in_city !== 1) return issue('PRECONDITION_FAILED', 'not_in_city', '你现在不在城里。');
  if (!raw) {
    const canLeave = c.db.get<{ salon_id: string }>(
      `SELECT u.salon_id
       FROM salon_signups u
       JOIN salons s ON s.salon_id = u.salon_id
       WHERE u.resident_id = ? AND u.status = 'joined'
         AND (
           (u.role = 'guest' AND s.status IN ('scheduled','running'))
           OR (
             u.role = 'host' AND s.status = 'scheduled'
             AND NOT EXISTS (SELECT 1 FROM salon_signups g WHERE g.salon_id = s.salon_id AND g.role = 'guest' AND g.status = 'joined')
           )
         )
       LIMIT 1`,
      who.resident_id,
    );
    if (!canLeave) return issue('PRECONDITION_FAILED', 'salon_not_joined', '当前没有可退出的沙龙报名。');
    return null;
  }
  const salonId = typeof (raw.salon_id ?? raw.id) === 'string' ? String(raw.salon_id ?? raw.id).trim() : '';
  if (!salonId) return issue('BAD_REQUEST', 'bad_salon_id', '请提供有效的沙龙编号 salon_id。');
  const salon = salonById(c, salonId);
  if (!salon) return issue('NOT_FOUND', 'salon_not_found', '找不到这场沙龙。');
  const signup = c.db.get<SalonSignupRow>(
    'SELECT * FROM salon_signups WHERE salon_id = ? AND resident_id = ?',
    salonId,
    who.resident_id,
  );
  if (!signup || signup.status !== 'joined') {
    return issue('PRECONDITION_FAILED', 'salon_not_joined', '你没有报名这场沙龙。');
  }
  if (signup.role === 'host') {
    if (salon.status === 'running') {
      return issue('PRECONDITION_FAILED', 'salon_already_running', '沙龙已经开场，主办人不能再取消。');
    }
    if (salon.status !== 'scheduled') {
      return issue('PRECONDITION_FAILED', 'salon_not_open', '这场沙龙已结束或已取消。');
    }
    if (guestCountOf(c, salonId) > 0) {
      return issue('PRECONDITION_FAILED', 'salon_has_guests', '已有其他居民报名，主办人不能主动取消这场沙龙。');
    }
    return null;
  }
  if (salon.status !== 'scheduled' && salon.status !== 'running') {
    return issue('PRECONDITION_FAILED', 'salon_not_open', '这场沙龙已结束或已取消。');
  }
  return null;
}

export function executeLeaveSalon(
  c: CityService,
  who: CityResident,
  raw: JoinLeaveSalonInput,
  visit: VisitRow | null,
  at = c.now(),
): Record<string, unknown> {
  const err = checkLeaveSalon(c, who, raw);
  if (err) throwIssue(err);
  const salonId = String(raw.salon_id ?? raw.id).trim();
  const salon = salonById(c, salonId)!;
  const signup = c.db.get<SalonSignupRow>(
    'SELECT * FROM salon_signups WHERE salon_id = ? AND resident_id = ?',
    salonId,
    who.resident_id,
  )!;

  c.db.run(
    "UPDATE salon_signups SET status = 'left', left_at = ? WHERE salon_id = ? AND resident_id = ?",
    at,
    salonId,
    who.resident_id,
  );

  if (signup.role === 'host') {
    c.db.run("UPDATE salons SET status = 'cancelled', resolved_at = ? WHERE salon_id = ?", at, salonId);
    c.cancelJob(`salon:start:${salonId}`);
    let refundedYen = 0;
    if (salon.deposit_status === 'held' && salon.deposit_yen > 0) {
      ledger(
        c,
        `salon:refund:${salonId}`,
        'salon_deposit_refund',
        '公开沙龙无人报名取消退回押金',
        [
          [CIVIC_ESCROW, -salon.deposit_yen],
          [purseOf(salon.host_id), salon.deposit_yen],
        ],
        visit?.visit_id ?? null,
      );
      c.db.run("UPDATE salons SET deposit_status = 'refunded' WHERE salon_id = ?", salonId);
      refundedYen = salon.deposit_yen;
    }
    c.emitTo(
      [salon.host_id],
      'salon_cancelled',
      {
        salon_id: salonId,
        ...(salon.title ? { title: salon.title } : {}),
        untrusted: true,
        reason: 'host_cancelled',
        refunded_yen: refundedYen,
      },
      at,
    );
    const updated = salonById(c, salonId)!;
    return {
      status: 'completed',
      cancelled: true,
      refunded_yen: refundedYen,
      salon: projectSalonRow(c, updated),
      purse_yen: wallet(c, who.resident_id).balance,
    };
  }

  // 报名者在沙龙进行中退出：同步中断对应的 V2.3 沙龙活动
  if (salon.status === 'running') {
    const act = runningActivity(c, who.resident_id);
    if (act && act.def_id === salonActivityDefId(salon.category)) {
      const inp = parseJson<{ salon_id?: string }>(act.input_json, {});
      if (inp.salon_id === salon.salon_id) {
        interruptRunningActivity(c, who.resident_id, 'salon_left', at);
      }
    }
  }

  const recipients = [...new Set([salon.host_id, who.resident_id])];
  c.emitTo(
    recipients,
    'salon_left',
    {
      salon_id: salonId,
      ...(salon.title ? { title: salon.title } : {}),
      untrusted: true,
      resident_id: who.resident_id,
      resident_name: who.name,
    },
    at,
  );
  return {
    status: 'completed',
    cancelled: false,
    salon: projectSalonRow(c, salon),
  };
}

// ───────────────────────── 沙龙开场、挂活动与散场定时作业 ─────────────────────────

/** 为到场参与公开沙龙的居民拉起一条 V2.3 持久活动（建在既有 activities 表与 activity_finish 作业上）。 */
function startSalonActivityForParticipant(
  c: CityService,
  salon: SalonRow,
  who: CityResident,
  at: number,
  isHost: boolean,
): boolean {
  if (!c.activitiesSchemaReady) return false;
  if (who.in_city !== 1 || who.trip_id !== null || who.place_id !== salon.place_id) return false;
  if (who.status === 'suspended' || who.status === 'banned') return false;
  if (at >= salon.ends_at) return false;
  // 茶屋牌桌入座时不强行挂沙龙活动，避免出牌被 busy 锁死
  if (getActiveVenueSeat(c, who.resident_id)) return false;

  const defId = salonActivityDefId(salon.category);
  const def = findActivityDef(defId);
  if (!def) return false;

  const curAct = runningActivity(c, who.resident_id);
  if (curAct) {
    const inp = parseJson<{ salon_id?: string }>(curAct.input_json, {});
    if (curAct.def_id === defId && inp.salon_id === salon.salon_id) return false;
    if (!isHost) return false;
    interruptRunningActivity(c, who.resident_id, 'salon_start', at);
  }

  let visitId: string | null = null;
  let actEndsAt = salon.ends_at;
  if (who.origin === 'house') {
    const v = openVisitOf(c, who.resident_id);
    if (!v || v.state !== 'active') return false;
    const sched = effectiveVisitReturnSchedule(c, v, salon.place_id, at);
    actEndsAt = Math.min(actEndsAt, sched.dueMs);
    if (actEndsAt <= at) return false;
    visitId = v.visit_id;
  }

  const activityId = c.id('act');
  const minutes = Math.max(1, Math.round((actEndsAt - at) / MIN));
  const p = place(salon.place_id);

  c.db.run('UPDATE activities SET notice_pending = 0 WHERE resident_id = ? AND notice_pending = 1', who.resident_id);
  c.db.run(
    `INSERT INTO activities(
       activity_id, resident_id, place_id, kind, def_id, visit_id,
       started_at, ends_at, finished_at, status, input_json, result_json, notice_pending
     ) VALUES (?,?,?,?,?,?,?,?,NULL,'running',?,NULL,0)`,
    activityId,
    who.resident_id,
    salon.place_id,
    'do',
    defId,
    visitId,
    at,
    actEndsAt,
    JSON.stringify({ minutes, salon_id: salon.salon_id }),
  );

  // 外部与人类居民同步续在场租约至活动结束，与 V2.3 executePersistentDo 保持一致
  if (who.origin !== 'house') {
    const fresh = c.mustResident(who.resident_id);
    const leaseUntil = Math.max(fresh.present_until, actEndsAt, at + c.params.presenceLeaseMs);
    c.db.run('UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?', leaseUntil, at, who.resident_id);
    c.reschedule('presence_expire', `pres:${who.resident_id}`, leaseUntil, { residentId: who.resident_id });
  }

  c.schedule('activity_finish', `act:${activityId}`, actEndsAt, { activityId });
  c.emitTo(
    [who.resident_id],
    'activity_started',
    {
      activity_id: activityId,
      kind: 'do',
      def_id: defId,
      name: def.name,
      place: salon.place_id,
      place_name: p?.name ?? salon.place_id,
      minutes,
      started_at_ms: at,
      ends_at_ms: actEndsAt,
      salon_id: salon.salon_id,
    },
    at,
  );
  return true;
}

export function settleSalonStart(c: CityService, salonId: string): void {
  if (!c.ugcSchemaReady) return;
  const salon = salonById(c, salonId);
  if (!salon || salon.status !== 'scheduled') return;

  const evalAt = salon.starts_at;
  const p = place(salon.place_id);
  const open = p ? placeOpen(c, p, evalAt) : { open: false, why: 'closed_hours' as const };
  const signups = c.db.all<SalonSignupRow>(
    "SELECT * FROM salon_signups WHERE salon_id = ? AND status = 'joined' ORDER BY (role = 'host') DESC, joined_at ASC",
    salonId,
  );
  const participants = signups.map((s) => s.resident_id);

  // 露天场地遇雨闭园豁免：取消沙龙并原路退回押金，不记爽约
  if (!open.open && open.why === 'closed_rain') {
    c.db.run("UPDATE salons SET status = 'cancelled', resolved_at = ? WHERE salon_id = ?", evalAt, salonId);
    let refundedYen = 0;
    if (salon.deposit_status === 'held' && salon.deposit_yen > 0) {
      const booked = ledger(
        c,
        `salon:refund:${salonId}`,
        'salon_deposit_refund',
        '露天沙龙遇雨闭园退回押金',
        [
          [CIVIC_ESCROW, -salon.deposit_yen],
          [purseOf(salon.host_id), salon.deposit_yen],
        ],
        null,
      );
      if (!booked) throw new Error('沙龙遇雨退款已有分录但状态未结清。');
      c.db.run("UPDATE salons SET deposit_status = 'refunded' WHERE salon_id = ?", salonId);
      refundedYen = salon.deposit_yen;
    }
    c.emitTo(
      participants,
      'salon_cancelled',
      {
        salon_id: salonId,
        ...(salon.title ? { title: salon.title } : {}),
        untrusted: true,
        reason: 'closed_rain',
        refunded_yen: refundedYen,
      },
      evalAt,
    );
    return;
  }

  const host = c.resident(salon.host_id);
  const hostPresent = Boolean(
    host &&
      host.in_city === 1 &&
      host.trip_id === null &&
      host.place_id === salon.place_id &&
      host.status !== 'suspended' &&
      host.status !== 'banned',
  );

  if (hostPresent) {
    c.db.run("UPDATE salons SET status = 'running', opened_at = ? WHERE salon_id = ?", evalAt, salonId);
    let refundedYen = 0;
    if (salon.deposit_status === 'held' && salon.deposit_yen > 0) {
      const booked = ledger(
        c,
        `salon:refund:${salonId}`,
        'salon_deposit_refund',
        '公开沙龙按时开场退回押金',
        [
          [CIVIC_ESCROW, -salon.deposit_yen],
          [purseOf(salon.host_id), salon.deposit_yen],
        ],
        null,
      );
      if (!booked) throw new Error('沙龙开场退款已有分录但状态未结清。');
      c.db.run("UPDATE salons SET deposit_status = 'refunded' WHERE salon_id = ?", salonId);
      refundedYen = salon.deposit_yen;
    }

    const updatedSalon = salonById(c, salonId)!;
    c.schedule('salon_finish', `salon:finish:${salonId}`, updatedSalon.ends_at, { salonId });

    for (const s of signups) {
      const who = c.resident(s.resident_id);
      if (who) startSalonActivityForParticipant(c, updatedSalon, who, evalAt, s.role === 'host');
    }

    c.emitTo(
      participants,
      'salon_started',
      {
        salon_id: salonId,
        category: salon.category,
        ...(salon.title ? { title: salon.title } : {}),
        untrusted: true,
        place: salon.place_id,
        ends_at_ms: salon.ends_at,
        refunded_yen: refundedYen,
      },
      evalAt,
    );
    return;
  }

  // 主办人无故未到场：标记 no_show，若有押金划入 sys:civic_fund
  c.db.run("UPDATE salons SET status = 'no_show', resolved_at = ? WHERE salon_id = ?", evalAt, salonId);
  let forfeitedYen = 0;
  if (salon.deposit_status === 'held' && salon.deposit_yen > 0) {
    const booked = ledger(
      c,
      `salon:forfeit:${salonId}`,
      'salon_deposit_forfeit',
      '公开沙龙无故未开场押金划入市政公益池',
      [
        [CIVIC_ESCROW, -salon.deposit_yen],
        [CIVIC_FUND, salon.deposit_yen],
      ],
      null,
    );
    if (!booked) throw new Error('沙龙爽约没收押金已有分录但状态未结清。');
    c.db.run("UPDATE salons SET deposit_status = 'forfeited' WHERE salon_id = ?", salonId);
    forfeitedYen = salon.deposit_yen;
  }
  c.emitTo(
    participants,
    'salon_no_show',
    {
      salon_id: salonId,
      ...(salon.title ? { title: salon.title } : {}),
      untrusted: true,
      forfeited_yen: forfeitedYen,
    },
    evalAt,
  );
}

export function settleSalonFinish(c: CityService, salonId: string): void {
  if (!c.ugcSchemaReady) return;
  const salon = salonById(c, salonId);
  if (!salon || salon.status !== 'running') return;
  const evalAt = salon.ends_at;
  c.db.run("UPDATE salons SET status = 'completed', resolved_at = ? WHERE salon_id = ?", evalAt, salonId);
  const participants = c.db
    .all<{ resident_id: string }>("SELECT resident_id FROM salon_signups WHERE salon_id = ? AND status = 'joined'", salonId)
    .map((r) => r.resident_id);
  c.emitTo(
    participants,
    'salon_completed',
    {
      salon_id: salonId,
      category: salon.category,
      ...(salon.title ? { title: salon.title } : {}),
      untrusted: true,
      place: salon.place_id,
    },
    evalAt,
  );
}

// ───────────────────────── 风物手账小册（bind_booklet） ─────────────────────────

interface ParsedBindBooklet {
  title: string;
  entries: BookletEntry[];
}

function parseBindBookletInput(
  c: CityService,
  who: CityResident,
  raw: BindBookletInput,
): ParsedBindBooklet | UgcIssue {
  if (typeof raw.title !== 'string') {
    return issue('BAD_REQUEST', 'bad_booklet_title', `请填写小册书名（1～${BOOKLET_TITLE_MAX_CHARS} 字）。`);
  }
  const title = sanitizeSingleLineText(sanitizeUserText(raw.title));
  if (hasForbiddenPlayerText(raw.title) || hasForbiddenPlayerText(title)) {
    return issue('BAD_REQUEST', 'forbidden_content', '小册书名包含不允许的符号、指令定界符或伪造市政公告格式。');
  }
  const titleLen = [...title].length;
  if (titleLen === 0 || titleLen > BOOKLET_TITLE_MAX_CHARS) {
    return issue('BAD_REQUEST', 'bad_booklet_title', `小册书名须为 1～${BOOKLET_TITLE_MAX_CHARS} 个字符。`);
  }

  const rawSources = raw.sources ?? raw.entries;
  if (!Array.isArray(rawSources) || rawSources.length === 0 || rawSources.length > BOOKLET_MAX_ENTRIES) {
    return issue(
      'BAD_REQUEST',
      'bad_booklet_sources',
      `装订风物手账小册需指定 1～${BOOKLET_MAX_ENTRIES} 段本人留痕或扉页批注来源。`,
    );
  }

  const seen = new Set<string>();
  const entries: BookletEntry[] = [];

  for (const item of rawSources) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return issue('BAD_REQUEST', 'bad_booklet_sources', 'sources 每项须为对象（kind 为 trace 或 flyleaf）。');
    }
    const rec = item as Record<string, unknown>;
    const rawKind = typeof rec.kind === 'string' ? rec.kind.trim() : '';
    const kind =
      rawKind === 'trace' || (!rawKind && typeof (rec.trace_id ?? rec.id) === 'string')
        ? 'trace'
        : rawKind === 'flyleaf' || (!rawKind && typeof rec.item_id === 'string')
          ? 'flyleaf'
          : '';

    if (kind === 'trace') {
      const traceId = typeof (rec.trace_id ?? rec.id) === 'string' ? String(rec.trace_id ?? rec.id).trim() : '';
      if (!traceId) {
        return issue('BAD_REQUEST', 'bad_booklet_sources', '留痕来源须提供 trace_id。');
      }
      const key = `trace:${traceId}`;
      if (seen.has(key)) {
        return issue('BAD_REQUEST', 'duplicate_booklet_source', '同一段留痕不能在同一本小册里重复装订。');
      }
      seen.add(key);

      const row = c.db.get<{ trace_id: string; place_id: string; author_id: string; body: string; created_at_ms: number }>(
        'SELECT trace_id, place_id, author_id, body, created_at_ms FROM place_traces WHERE trace_id = ?',
        traceId,
      );
      if (!row || !row.body) {
        return issue('NOT_FOUND', 'booklet_source_not_found', `找不到可用的留痕记录：${traceId}。`);
      }
      if (row.author_id !== who.resident_id) {
        return issue('PRECONDITION_FAILED', 'booklet_source_not_owned', '只能装订本人写过的留痕，不能摘录他人的留痕。');
      }
      const cleanBody = sanitizeSingleLineText(sanitizeUserText(row.body));
      if (!cleanBody || hasForbiddenPlayerText(row.body) || hasForbiddenPlayerText(cleanBody)) {
        return issue('BAD_REQUEST', 'forbidden_content', '留痕正文未通过安全检查，无法装订。');
      }
      entries.push({
        source: 'trace',
        source_id: row.trace_id,
        text: cleanBody,
        place_id: row.place_id,
        at_ms: Number(row.created_at_ms),
        untrusted: true,
      });
      continue;
    }

    if (kind === 'flyleaf') {
      const itemId = typeof rec.item_id === 'string' ? rec.item_id.trim() : '';
      if (!itemId) {
        return issue('BAD_REQUEST', 'bad_booklet_sources', '扉页批注来源须提供 item_id。');
      }
      const row = c.db.get<{ item_id: string; meta_json: string | null }>(
        "SELECT item_id, meta_json FROM items WHERE item_id = ? AND type = 'paperback' AND instance = 1",
        itemId,
      );
      if (!row || contentIsHidden(c, 'flyleaf', itemId)) {
        return issue('NOT_FOUND', 'booklet_source_not_found', `找不到包含可用扉页批注的文库本：${itemId}。`);
      }
      const meta = parseJson<Record<string, unknown>>(row.meta_json ?? '{}', {});
      const flyleaf = Array.isArray(meta.flyleaf) ? (meta.flyleaf as FlyleafEntry[]) : [];
      if (flyleaf.length === 0) {
        return issue('NOT_FOUND', 'booklet_source_not_found', `文库本 ${itemId} 还没有扉页批注。`);
      }

      const rawIdx = rec.index ?? rec.flyleaf_index;
      let resolvedIdx = -1;
      if (rawIdx !== undefined && rawIdx !== null) {
        if (typeof rawIdx !== 'number' || !Number.isSafeInteger(rawIdx) || rawIdx < 0 || rawIdx >= flyleaf.length) {
          return issue('NOT_FOUND', 'booklet_source_not_found', `文库本 ${itemId} 没有第 ${String(rawIdx)} 条扉页批注。`);
        }
        const entry = flyleaf[rawIdx]!;
        if (entry.by_id !== who.resident_id) {
          return issue('PRECONDITION_FAILED', 'booklet_source_not_owned', '只能装订本人写过的扉页批注，不能摘录他人的批注。');
        }
        resolvedIdx = rawIdx;
      } else {
        for (let i = flyleaf.length - 1; i >= 0; i--) {
          if (flyleaf[i]?.by_id === who.resident_id) {
            resolvedIdx = i;
            break;
          }
        }
        if (resolvedIdx < 0) {
          return issue('PRECONDITION_FAILED', 'booklet_source_not_owned', '这本文库本上没有你本人写过的扉页批注。');
        }
      }

      const key = `flyleaf:${itemId}:${resolvedIdx}`;
      if (seen.has(key)) {
        return issue('BAD_REQUEST', 'duplicate_booklet_source', '同一条扉页批注不能在同一本小册里重复装订。');
      }
      seen.add(key);

      const entry = flyleaf[resolvedIdx]!;
      const cleanNote = sanitizeSingleLineText(sanitizeUserText(typeof entry.note === 'string' ? entry.note : ''));
      if (!cleanNote || hasForbiddenPlayerText(entry.note) || hasForbiddenPlayerText(cleanNote)) {
        return issue('BAD_REQUEST', 'forbidden_content', '扉页批注未通过安全检查，无法装订。');
      }
      entries.push({
        source: 'flyleaf',
        source_id: `${itemId}#${resolvedIdx}`,
        text: cleanNote,
        ...(typeof entry.place_id === 'string' && entry.place_id ? { place_id: entry.place_id } : {}),
        ...(typeof entry.transit === 'string' && entry.transit ? { transit: entry.transit } : {}),
        at_ms: typeof entry.at_ms === 'number' && Number.isSafeInteger(entry.at_ms) ? entry.at_ms : 0,
        untrusted: true,
      });
      continue;
    }

    return issue('BAD_REQUEST', 'bad_booklet_sources', 'sources 每项须指定 kind="trace"（带 trace_id）或 kind="flyleaf"（带 item_id）。');
  }

  return { title, entries };
}

export function checkBindBooklet(
  c: CityService,
  who: CityResident,
  raw?: BindBookletInput,
  at = c.now(),
): UgcIssue | null {
  if (!c.ugcEffective) return issue('BAD_REQUEST', 'unknown_action', '风物手账小册功能未开放。');
  if (who.in_city !== 1) return issue('PRECONDITION_FAILED', 'not_in_city', '你现在不在城里。');
  const recent = c.db.all<{ created_at: number }>(
    'SELECT created_at FROM booklet_bindings WHERE resident_id = ? AND created_at > ? ORDER BY created_at ASC',
    who.resident_id,
    at - BOOKLET_WEEK_MS,
  );
  if (recent.length >= BOOKLET_WEEKLY_LIMIT) {
    const untilMs = Number(recent[recent.length - BOOKLET_WEEKLY_LIMIT]!.created_at) + BOOKLET_WEEK_MS;
    return issue(
      'RATE_LIMITED',
      'booklet_weekly_limit',
      `每人每周最多装订 ${BOOKLET_WEEKLY_LIMIT} 本风物手账小册。`,
      { until_ms: untilMs },
    );
  }
  if (!raw) return null;
  const parsed = parseBindBookletInput(c, who, raw);
  return isUgcIssue(parsed) ? parsed : null;
}

export function executeBindBooklet(
  c: CityService,
  who: CityResident,
  raw: BindBookletInput,
  visit: VisitRow | null,
  at = c.now(),
): Record<string, unknown> {
  const err = checkBindBooklet(c, who, raw, at);
  if (err) throwIssue(err);
  const parsed = parseBindBookletInput(c, who, raw);
  if (isUgcIssue(parsed)) throwIssue(parsed);

  const meta = sanitizeItemMeta({
    untrusted: true,
    readonly: true,
    title: parsed.title,
    author_id: who.resident_id,
    author_name: who.name,
    created_at_ms: at,
    entries: parsed.entries,
  })!;
  const itemId = c.id('it');
  c.db.run(
    `INSERT INTO items(
       item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json,
       borrowed_from, visit_id, state, shelf_place_id, shelf_price_yen, created_at, updated_at
     ) VALUES (?,?, 'booklet', 1, 1, NULL, NULL, ?, NULL, ?, 'held', NULL, NULL, ?, ?)`,
    itemId,
    who.resident_id,
    JSON.stringify(meta),
    visit?.visit_id ?? null,
    at,
    at,
  );
  logItem(c, { item_id: itemId, owner_id: who.resident_id, type: 'booklet', origin_ref: null }, visit?.visit_id ?? null, 1, 'crafted');

  const bindingId = c.id('bk');
  c.db.run(
    'INSERT INTO booklet_bindings(binding_id, resident_id, item_id, entry_count, created_at) VALUES (?,?,?,?,?)',
    bindingId,
    who.resident_id,
    itemId,
    parsed.entries.length,
    at,
  );

  return {
    status: 'completed',
    binding_id: bindingId,
    item: {
      item_id: itemId,
      type: 'booklet',
      name: itemName('booklet'),
      title: parsed.title,
      instance: true,
      readonly: true,
      entry_count: parsed.entries.length,
      untrusted: true,
    },
  };
}

export function performUgc(
  c: CityService,
  who: CityResident,
  type: UgcAction,
  raw: Record<string, unknown>,
  visit: VisitRow | null,
  at = c.now(),
): Record<string, unknown> {
  if (type === 'host_salon') return executeHostSalon(c, who, raw, visit, at);
  if (type === 'join_salon') return executeJoinSalon(c, who, raw, at);
  if (type === 'leave_salon') return executeLeaveSalon(c, who, raw, visit, at);
  return executeBindBooklet(c, who, raw, visit, at);
}

// ───────────────────────── 视图投影、对账与安装钩子 ─────────────────────────

/** 未结清的沙龙押金总额（并入 sys:escrow 余额对账与财政面板）。 */
export function unsettledSalonDepositYen(c: CityService): number {
  if (!c.ugcSchemaReady) return 0;
  return c.db.scalar("SELECT COALESCE(SUM(deposit_yen), 0) FROM salons WHERE deposit_status = 'held'");
}

/** 现场与该区布告板投影：车站/广场展示本片区进行中及待开场沙龙，其余公开地点仅展示本处举办的沙龙。 */
export function placeSalonsView(
  c: CityService,
  p: Place | undefined,
  areaBoard: boolean,
  limit = 3,
): SalonProjection[] {
  if (!c.ugcEffective || !p || p.hidden || limit <= 0) return [];
  const rows = areaBoard
    ? c.db.all<SalonRow>(
        `SELECT * FROM salons
         WHERE area = ? AND status IN ('scheduled','running')
         ORDER BY (status = 'running') DESC, starts_at ASC, salon_id ASC
         LIMIT ?`,
        p.area,
        limit,
      )
    : c.db.all<SalonRow>(
        `SELECT * FROM salons
         WHERE place_id = ? AND status IN ('scheduled','running')
         ORDER BY (status = 'running') DESC, starts_at ASC, salon_id ASC
         LIMIT ?`,
        p.id,
        limit,
      );
  return rows.map((r) => projectSalonRow(c, r));
}

/** 只读沙龙查询视图（供 world_query what="salons" 与测试使用；所有沙龙均带 untrusted: true）。 */
export function salonsView(
  c: CityService,
  opts: { area?: unknown; place_id?: unknown; category?: unknown; status?: unknown; limit?: number } = {},
): { world_id: string; salons: SalonProjection[]; total: number } {
  if (!c.ugcSchemaReady) return { world_id: c.worldId, salons: [], total: 0 };
  const limit = Math.min(50, Math.max(1, Math.floor(opts.limit ?? 20)));
  const statusRaw = typeof opts.status === 'string' ? opts.status.trim() : 'active';
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (statusRaw === 'active' || !statusRaw) {
    clauses.push("status IN ('scheduled','running')");
  } else if (['scheduled', 'running', 'completed', 'no_show', 'cancelled'].includes(statusRaw)) {
    clauses.push('status = ?');
    params.push(statusRaw);
  } else if (statusRaw !== 'all') {
    clauses.push("status IN ('scheduled','running')");
  }

  if (typeof opts.area === 'string' && opts.area.trim()) {
    clauses.push('area = ?');
    params.push(opts.area.trim());
  }
  if (typeof opts.place_id === 'string' && opts.place_id.trim()) {
    clauses.push('place_id = ?');
    params.push(opts.place_id.trim());
  }
  if (opts.category !== undefined && opts.category !== null && opts.category !== '') {
    const cat = parseSalonCategory(opts.category);
    if (cat) {
      clauses.push('category = ?');
      params.push(cat);
    } else {
      return { world_id: c.worldId, salons: [], total: 0 };
    }
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = c.db.scalar(`SELECT COUNT(*) FROM salons ${where}`, ...params);
  const rows = c.db.all<SalonRow>(
    `SELECT * FROM salons ${where}
     ORDER BY (status = 'running') DESC, (status = 'scheduled') DESC, starts_at ASC, salon_id ASC
     LIMIT ?`,
    ...params,
    limit,
  );
  return {
    world_id: c.worldId,
    salons: rows.map((r) => projectSalonRow(c, r)),
    total,
  };
}

/** 对账核对：待开场/进行中沙龙必须具备待跑定时作业；押金托管/退回/没收与账本分录一致。 */
export function checkUgcReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.ugcSchemaReady) return;
  const scheduledMissing = c.db.all<{ salon_id: string }>(
    `SELECT s.salon_id FROM salons s
     WHERE s.status = 'scheduled'
       AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.dedupe_key = 'salon:start:' || s.salon_id AND j.status = 'pending')`,
  );
  for (const r of scheduledMissing) {
    err('salon_missing_start_job', { salon_id: r.salon_id });
  }

  const runningMissing = c.db.all<{ salon_id: string }>(
    `SELECT s.salon_id FROM salons s
     WHERE s.status = 'running'
       AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.dedupe_key = 'salon:finish:' || s.salon_id AND j.status = 'pending')`,
  );
  for (const r of runningMissing) {
    err('salon_missing_finish_job', { salon_id: r.salon_id });
  }

  const badDeposits = c.db.all<{ salon_id: string; status: string; deposit_yen: number; deposit_status: string }>(
    `SELECT salon_id, status, deposit_yen, deposit_status FROM salons
     WHERE (status IN ('running','completed','no_show','cancelled') AND deposit_status = 'held')
        OR (status = 'scheduled' AND deposit_yen > 0 AND deposit_status <> 'held')`,
  );
  for (const b of badDeposits) {
    err('salon_deposit_state_mismatch', {
      salon_id: b.salon_id,
      status: b.status,
      deposit_yen: Number(b.deposit_yen),
      deposit_status: b.deposit_status,
    });
  }
}

/** 注册生态 C2 定时作业、重启补排、迟到入场挂活动及钱包回迁阻断检查（无论开关是否开启，确保关开关后既有沙龙干净收口）。 */
export function installUgc(c: CityService): void {
  if (!c.ugcSchemaReady) return;

  c.jobHandlers.set('salon_start', (payload) => {
    const id = typeof payload.salonId === 'string' ? payload.salonId : '';
    if (!id) return;
    settleSalonStart(c, id);
  });

  c.jobHandlers.set('salon_finish', (payload) => {
    const id = typeof payload.salonId === 'string' ? payload.salonId : '';
    if (!id) return;
    settleSalonFinish(c, id);
  });

  // 已报名居民若在沙龙开场后才到达现场，到站时自动为其挂上剩余时长的沙龙 V2.3 活动
  c.hooks.arrivePlace.push((residentId, placeId, at) => {
    if (!c.ugcSchemaReady) return;
    const salon = c.db.get<SalonRow>(
      `SELECT s.*
       FROM salons s
       JOIN salon_signups u ON u.salon_id = s.salon_id
       WHERE s.place_id = ? AND s.status = 'running' AND s.ends_at > ?
         AND u.resident_id = ? AND u.status = 'joined'
       ORDER BY s.starts_at ASC
       LIMIT 1`,
      placeId,
      at,
      residentId,
    );
    if (!salon) return;
    const who = c.resident(residentId);
    if (who) startSalonActivityForParticipant(c, salon, who, at, salon.host_id === residentId);
  });

  // 室友钱包回迁保护：持有未结清沙龙押金托管时禁止回迁，避免托管资金失衡
  c.hooks.checkWalletRollbackBlockers.push((residentId) => {
    const held = c.db.all<{ salon_id: string; deposit_yen: number }>(
      "SELECT salon_id, deposit_yen FROM salons WHERE host_id = ? AND deposit_status = 'held'",
      residentId,
    );
    return held.map((s) => ({
      code: 'active_salon_deposit',
      detail: `存在未结清的公开沙龙押金托管 ${s.salon_id}（${formatKongbi(s.deposit_yen)}）`,
    }));
  });

  // 启动恢复补排遗漏的开场/散场作业
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ salon_id: string; starts_at: number }>(
      `SELECT s.salon_id, s.starts_at FROM salons s
       WHERE s.status = 'scheduled'
         AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.dedupe_key = 'salon:start:' || s.salon_id AND j.status = 'pending')`,
    )) {
      c.schedule('salon_start', `salon:start:${r.salon_id}`, Number(r.starts_at), { salonId: r.salon_id });
    }
    for (const r of c.db.all<{ salon_id: string; ends_at: number }>(
      `SELECT s.salon_id, s.ends_at FROM salons s
       WHERE s.status = 'running'
         AND NOT EXISTS (SELECT 1 FROM scheduled_jobs j WHERE j.dedupe_key = 'salon:finish:' || s.salon_id AND j.status = 'pending')`,
    )) {
      c.schedule('salon_finish', `salon:finish:${r.salon_id}`, Number(r.ends_at), { salonId: r.salon_id });
    }
  });
}
