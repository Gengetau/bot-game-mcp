/**
 * 晴空都 V2.6（§4.6）：跨时间结构化邀约（appointments）。
 *
 * 规则与红线：
 *  - 四个动作：propose_meet / accept_meet / decline_meet / cancel_meet，仅接收结构化时间与地点，不带长附言；
 *  - 状态流转：proposed → accepted → kept / missed / cancelled；proposed 亦可经 decline_meet → declined，
 *    或到约定时刻仍未接受自动归为 expired（不算爽约）；
 *  - 屏蔽与收件偏好完全沿用信件规则（social_blocks / social_settings.mail_policy / acquaintances）；
 *    涉及小屋室友（任一方 origin === 'house'）固定按双向熟人门禁（talked）；
 *  - 定时任务 appointment_remind：提前 10 分钟提醒一次（原子更新 reminded_at 保证最多一次），
 *    在场者走 takeWakeToken 占叫醒额度，同时写 resident_events 供 /city/api/owner/notify 投影；
 *  - 履约判定：[前 15 分钟, 后 30 分钟] 闭区间宽容窗内双方曾同时在该地点在场 → kept，过窗后未同在 → missed；
 *  - 室友侧：涉及室友的邀约状态变化（提出、接受、婉拒、取消、履约、爽约、过期）全部写 house_inbox
 *    （kind='appointment'，仅带不透明 appointment_id、熟人句柄与显示名，绝不带外部 resident_id / principal_id），
 *    由小屋记录与提醒；城里只判在不在场；
 *  - 受 city.appointments.enabled + schema v34（appointmentsEffective）控制；关着时零露出。
 */
import type { Row } from '../core/sqlite.js';
import { localClock, localParts, localToUtc } from '../core/time.js';
import { hasCalendarOpenOverrideAt } from './calendar.js';
import {
  findCatalogedAreaTarget,
  HOUSE_ENTRANCE,
  openAt,
  place,
  publicPlace,
  resolvePublicPlaceInput,
  type Place,
} from './catalog.js';
import { areaNotOpenError, CityError, type CityErrorCode } from './errors.js';
import {
  acquaintanceHandleFor,
  acquaintanceSetFor,
  addInboxItem,
  getMailPolicy,
  isAcquaintance,
  isSocialBlocked,
  recordAcquaintanceMeet,
  resolveAcquaintanceHandle,
  resolveExternalTargetResident,
  takeWakeToken,
} from './inbox.js';
import { assertResidentAction } from './moderation.js';
import { OWNER_PROVIDER, wave3StageAOpenFor, wave3StageBOpenFor, type CityResident, type CityService } from './service.js';
import { appendHouseInbox } from './takeout.js';
import { sanitizeSingleLineText } from './text-view.js';

export const APPOINTMENT_STATUSES = [
  'proposed',
  'accepted',
  'kept',
  'missed',
  'cancelled',
  'declined',
  'expired',
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export interface AppointmentRow {
  appointment_id: string;
  proposer_id: string;
  invitee_id: string;
  place_id: string;
  scheduled_at: number;
  window_start_at: number;
  window_end_at: number;
  status: AppointmentStatus;
  proposer_seen_at: number | null;
  invitee_seen_at: number | null;
  both_present_at: number | null;
  reminded_at: number | null;
  accepted_at: number | null;
  resolved_at: number | null;
  resolved_by: string | null;
  cancel_reason: string | null;
  created_at: number;
  updated_at: number;
}

export interface AppointmentIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string | Record<string, unknown>;
  data?: Record<string, unknown>;
}

export interface ProposeMeetInput {
  to?: string;
  place?: string;
  place_id?: string;
  at_ms?: number | string;
  scheduled_at_ms?: number | string;
  at?: string;
  time?: string | number;
  forbiddenFreeTextKey?: string;
}

export interface AppointmentIdInput {
  appointment_id?: string;
  id?: string;
  forbiddenFreeTextKey?: string;
}

const FORBIDDEN_APPOINTMENT_TEXT_KEYS = [
  'note',
  'text',
  'message',
  'memo',
  'comment',
  'body',
  'title',
  'remark',
  'reason',
] as const;

function findForbiddenAppointmentFreeTextKey(raw: Record<string, unknown>): string | undefined {
  for (const k of FORBIDDEN_APPOINTMENT_TEXT_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) return k;
  }
  return undefined;
}

function forbiddenFreeTextIssue(): AppointmentIssue {
  return {
    code: 'BAD_REQUEST',
    reason: 'no_free_text_allowed',
    say: '邀约仅支持结构化对象、地点与时间，不允许附带自由文本。',
  };
}

export function parseProposeMeetInput(raw: Record<string, unknown>): ProposeMeetInput {
  const forbidden = findForbiddenAppointmentFreeTextKey(raw);
  return {
    ...(raw.to !== undefined && raw.to !== null ? { to: String(raw.to).trim() } : {}),
    ...(raw.place !== undefined && raw.place !== null ? { place: String(raw.place).trim() } : {}),
    ...(raw.place_id !== undefined && raw.place_id !== null ? { place_id: String(raw.place_id).trim() } : {}),
    ...(raw.at_ms !== undefined && raw.at_ms !== null ? { at_ms: raw.at_ms as number | string } : {}),
    ...(raw.scheduled_at_ms !== undefined && raw.scheduled_at_ms !== null
      ? { scheduled_at_ms: raw.scheduled_at_ms as number | string }
      : {}),
    ...(raw.at !== undefined && raw.at !== null ? { at: String(raw.at).trim() } : {}),
    ...(raw.time !== undefined && raw.time !== null ? { time: raw.time as string | number } : {}),
    ...(forbidden ? { forbiddenFreeTextKey: forbidden } : {}),
  };
}

export function parseAppointmentIdInput(raw: Record<string, unknown>): AppointmentIdInput {
  const forbidden = findForbiddenAppointmentFreeTextKey(raw);
  return {
    ...(raw.appointment_id !== undefined && raw.appointment_id !== null
      ? { appointment_id: String(raw.appointment_id).trim() }
      : {}),
    ...(raw.id !== undefined && raw.id !== null ? { id: String(raw.id).trim() } : {}),
    ...(forbidden ? { forbiddenFreeTextKey: forbidden } : {}),
  };
}

export interface AppointmentSelfItemView {
  appointment_id: string;
  role: 'proposer' | 'invitee';
  status: AppointmentStatus;
  with_id?: string;
  with_name: string;
  with_handle: string;
  place_id: string;
  place_name: string;
  scheduled_at_ms: number;
  window_start_at_ms: number;
  window_end_at_ms: number;
  reminded: boolean;
  untrusted: true;
}

export interface AppointmentQueryItemView extends AppointmentSelfItemView {
  created_at_ms: number;
  accepted_at_ms: number | null;
  resolved_at_ms: number | null;
  both_present_at_ms: number | null;
  cancel_reason?: string;
}

const skeleton = (name: string): string => name.normalize('NFKC').toLowerCase();

const jobKeyExpire = (id: string): string => `apt:exp:${id}`;
const jobKeyRemind = (id: string): string => `apt:rem:${id}`;
const jobKeyWindowOpen = (id: string): string => `apt:open:${id}`;
const jobKeySettle = (id: string): string => `apt:settle:${id}`;

function cancelAppointmentJobs(c: CityService, appointmentId: string): void {
  c.cancelJob(jobKeyExpire(appointmentId));
  c.cancelJob(jobKeyRemind(appointmentId));
  c.cancelJob(jobKeyWindowOpen(appointmentId));
  c.cancelJob(jobKeySettle(appointmentId));
}

function parseAppointmentRow(row: Row): AppointmentRow {
  return {
    appointment_id: String(row.appointment_id),
    proposer_id: String(row.proposer_id),
    invitee_id: String(row.invitee_id),
    place_id: String(row.place_id),
    scheduled_at: Number(row.scheduled_at),
    window_start_at: Number(row.window_start_at),
    window_end_at: Number(row.window_end_at),
    status: String(row.status) as AppointmentStatus,
    proposer_seen_at: row.proposer_seen_at == null ? null : Number(row.proposer_seen_at),
    invitee_seen_at: row.invitee_seen_at == null ? null : Number(row.invitee_seen_at),
    both_present_at: row.both_present_at == null ? null : Number(row.both_present_at),
    reminded_at: row.reminded_at == null ? null : Number(row.reminded_at),
    accepted_at: row.accepted_at == null ? null : Number(row.accepted_at),
    resolved_at: row.resolved_at == null ? null : Number(row.resolved_at),
    resolved_by: row.resolved_by == null ? null : String(row.resolved_by),
    cancel_reason: row.cancel_reason == null ? null : String(row.cancel_reason),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function throwAppointmentIssue(issue: AppointmentIssue): never {
  const data: Record<string, unknown> = { ...(issue.data ?? {}) };
  if (issue.until_ms !== undefined && data.until_ms === undefined) data.until_ms = issue.until_ms;
  if (typeof issue.fix === 'string') data.fix = issue.fix;
  else if (issue.fix && typeof issue.fix === 'object' && data.example === undefined) data.example = issue.fix;
  throw new CityError(issue.code, issue.say, issue.reason, Object.keys(data).length > 0 ? data : undefined);
}

function isOwnerBridge(c: CityService, r: CityResident): boolean {
  const p = c.db.get<{ provider: string }>('SELECT provider FROM principals WHERE principal_id = ?', r.principal_id);
  return p?.provider === OWNER_PROVIDER;
}

function placeNameOf(placeId: string): string {
  return (
    publicPlace(placeId, {
      includeHousing: true,
      includeHouseDoor: true,
      includeSkyportPier: true,
      includeHiyorizakaBatch2: true,
      includePotteryQuarter: true,
      includeRyokobouGallery: true,
      includeEastFlowerJazz: true,
      includeWave3StageA: true,
    })?.name ??
    place(placeId)?.name ??
    placeId
  );
}

function formatMeetClock(c: CityService, ms: number): string {
  return localClock(c.params.timezone, ms);
}

function formatMeetDateClock(c: CityService, ms: number): string {
  const lp = localParts(c.params.timezone, ms);
  return `${lp.date} ${String(lp.hour).padStart(2, '0')}:${String(lp.minute).padStart(2, '0')}`;
}

// ───────────────────────── 时间与目标解析 ─────────────────────────

/**
 * 解析结构化邀约时刻：
 *  - 优先接受正整数毫秒时间戳 at_ms / scheduled_at_ms；
 *  - 亦兼容 ISO 时间串（含时区）、本地日期时间（"YYYY-MM-DD HH:MM" / "YYYY-MM-DDTHH:MM"）与当天钟点（"HH:MM"）。
 */
export function parseScheduledTimeMs(
  c: CityService,
  input: ProposeMeetInput,
  now: number,
): { ok: true; ms: number } | { ok: false; issue: AppointmentIssue } {
  const raw =
    input.at_ms !== undefined
      ? input.at_ms
      : input.scheduled_at_ms !== undefined
        ? input.scheduled_at_ms
        : input.at !== undefined
          ? input.at
          : input.time;

  if (raw === undefined || raw === null || raw === '') {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'missing_appointment_time',
        say: 'propose_meet 需要提供结构化的约定时刻 at_ms（毫秒时间戳）或 at（如 "2026-12-16 20:00"）。',
        fix: { type: 'propose_meet', to: 'res_target', place: 'ryokogai:boardgame-chaya', at_ms: now + 3600_000 },
      },
    };
  }

  let ms: number | null = null;
  if (typeof raw === 'number') {
    if (Number.isFinite(raw) && raw > 0) ms = Math.round(raw);
  } else if (typeof raw === 'string') {
    const s = raw.trim();
    if (/^\d{10,16}$/.test(s)) {
      const n = Number(s);
      if (Number.isSafeInteger(n) && n > 0) ms = n;
    } else if (/^\d{2}:\d{2}$/.test(s)) {
      const [h, m] = s.split(':').map(Number) as [number, number];
      if (h >= 0 && h < 24 && m >= 0 && m < 60) {
        ms = localToUtc(c.params.timezone, c.today(now), h, m);
      }
    } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) {
      const datePart = s.slice(0, 10);
      const h = Number(s.slice(11, 13));
      const m = Number(s.slice(14, 16));
      if (h >= 0 && h < 24 && m >= 0 && m < 60) {
        ms = localToUtc(c.params.timezone, datePart, h, m);
      }
    } else {
      const parsed = Date.parse(s);
      if (Number.isFinite(parsed) && parsed > 0) ms = Math.round(parsed);
    }
  }

  if (ms === null || !Number.isSafeInteger(ms)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_appointment_time',
        say: '约定的时间格式无效，请传毫秒时间戳 at_ms 或标准时间（如 "2026-12-16 20:00"）。',
      },
    };
  }

  const minLead = c.params.appointmentMinLeadMs;
  const maxLead = c.params.appointmentMaxLeadDays * 24 * 3600_000;
  if (ms < now + minLead) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'appointment_time_in_past',
        say: '邀约时间必须在未来（至少提前 1 分钟）。',
        data: { min_at_ms: now + minLead },
      },
    };
  }
  if (ms > now + maxLead) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'appointment_time_too_far',
        say: `邀约时间不能超过未来 ${c.params.appointmentMaxLeadDays} 天。`,
        data: { max_at_ms: now + maxLead },
      },
    };
  }
  return { ok: true, ms };
}

/** 解析邀约对象：外部/真人走 resolveExternalTargetResident；小屋室友支持 acq_… 句柄、actor_id 或唯一显示名。 */
function resolveMeetTarget(
  c: CityService,
  who: CityResident,
  rawTo: string | undefined,
): { ok: true; resident: CityResident } | { ok: false; issue: AppointmentIssue } {
  const trimmed = typeof rawTo === 'string' ? rawTo.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'missing_appointment_target', say: 'propose_meet 需要指定邀约对象 to。' },
    };
  }
  if (who.origin !== 'house') {
    const res = resolveExternalTargetResident(c, who.resident_id, trimmed);
    if (!res.ok) return { ok: false, issue: res.issue };
    return { ok: true, resident: res.resident };
  }
  // 室友侧：优先熟人句柄 acq_…
  if (trimmed.startsWith('acq_')) {
    const resolvedId = resolveAcquaintanceHandle(c, who.resident_id, trimmed);
    if (!resolvedId) {
      return {
        ok: false,
        issue: { code: 'NOT_FOUND', reason: 'invalid_appointment_target', say: '找不到这个熟人句柄对应的居民。' },
      };
    }
    const target = c.resident(resolvedId);
    if (!target || isOwnerBridge(c, target)) {
      return {
        ok: false,
        issue: { code: 'NOT_FOUND', reason: 'invalid_appointment_target', say: '找不到这位居民。' },
      };
    }
    return { ok: true, resident: target };
  }
  // 室友亦可按同屋室友 actor_id 约另一位室友
  const byActor = c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', trimmed);
  if (byActor) {
    const target = c.resident(String(byActor.resident_id));
    if (target) return { ok: true, resident: target };
  }
  // 最后按显示名精确 / NFKC 唯一匹配（不接受裸外部 resident_id，避免耦合内部主键；但若名字唯一则放行）
  const allNonOwner = c.db.all<CityResident & Row>(
    `SELECT r.* FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider <> ? AND p.provider <> 'system'`,
    OWNER_PROVIDER,
  );
  const exact = allNonOwner.filter((r) => r.name === trimmed);
  if (exact.length === 1) return { ok: true, resident: exact[0]! };
  const fold = skeleton(trimmed);
  const folded = allNonOwner.filter((r) => skeleton(r.name) === fold);
  if (folded.length === 1) return { ok: true, resident: folded[0]! };
  if (folded.length > 1) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'ambiguous_appointment_target',
        say: '有不止一位居民叫这个名字，请改用熟人句柄（acq_…）指定。',
      },
    };
  }
  return {
    ok: false,
    issue: { code: 'NOT_FOUND', reason: 'invalid_appointment_target', say: '找不到这位居民。' },
  };
}

function resolveMeetPlace(
  c: CityService,
  who: CityResident,
  invitee: CityResident,
  rawPlace: string | undefined,
): { ok: true; place: Place } | { ok: false; issue: AppointmentIssue } {
  const trimmed = typeof rawPlace === 'string' ? rawPlace.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'missing_appointment_place', say: 'propose_meet 需要指定公开见面地点 place。' },
    };
  }
  const resolved = resolvePublicPlaceInput(trimmed, c.publicPlaceFilter(who));
  if (!resolved) {
    if (c.expansionCatalogedWardsEnabled) {
      const catArea = findCatalogedAreaTarget(trimmed, c.catalogScope(who));
      if (catArea) {
        const err = areaNotOpenError(catArea);
        return {
          ok: false,
          issue: { code: err.code, reason: err.reason ?? 'area_not_open', say: err.message, data: err.data },
        };
      }
    }
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_appointment_place',
        say: '只能约定在当前已开放的公开地点见面（不能约在私有住处、包间或未开放片区）。',
      },
    };
  }
  if ('ambiguous' in resolved) {
    const candidates = resolved.ambiguous.map((p) => ({ id: p.id, name: p.name }));
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'ambiguous_place',
        say: '有不止一个地点匹配这个名字，请传明确的地点编号。',
        data: { candidates },
      },
    };
  }
  const p = resolved.place;
  if ((p.wave3StageA && !wave3StageAOpenFor(c, invitee)) ||
      (p.wave3StageB && !wave3StageBOpenFor(c, invitee))) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'area_not_open',
        say: '对方目前无法前往这处片区，暂不能约在这里见面。',
      },
    };
  }
  if (p.hidden || p.reservation?.reservationOnly) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'place_not_meetable',
        say: `${p.name}不适合作为公开邀约地点，换个常规公开地点吧。`,
      },
    };
  }
  return { ok: true, place: p };
}

// ───────────────────────── 通知与 house_inbox 派发 ─────────────────────────

function emitWithWakeBudget(
  c: CityService,
  resident: CityResident,
  eventType: string,
  payload: Record<string, unknown>,
  at: number,
): { woke: boolean } {
  if (resident.in_city === 1) {
    const granted = takeWakeToken(
      c,
      resident.resident_id,
      'wake',
      c.params.wakeBurst,
      c.params.wakePerHour,
      at,
    );
    if (granted) {
      c.emitTo([resident.resident_id], eventType, payload, at, { wake: true });
      return { woke: true };
    }
    const key = `missed_wakes:${resident.resident_id}`;
    const prev = Number(c.db.getMeta(key) ?? 0);
    const next = (Number.isFinite(prev) && prev > 0 ? Math.floor(prev) : 0) + 1;
    c.db.setMeta(key, String(next));
    c.emitTo([resident.resident_id], eventType, payload, at, { wake: false });
    return { woke: false };
  }
  c.emitTo([resident.resident_id], eventType, payload, at, { wake: false });
  return { woke: false };
}

function actorIdOfHouseResident(c: CityService, residentId: string): string | null {
  const row = c.db.get<{ actor_id: string }>('SELECT actor_id FROM house_members WHERE resident_id = ?', residentId);
  return row ? String(row.actor_id) : null;
}

/**
 * 涉及室友的邀约状态变化统一写 house_inbox（kind='appointment'）：
 *  - 绝不写 bridge_outbox；
 *  - 绝不携带外部 resident_id / principal_id；
 *  - 带不透明 appointment_id、熟人句柄、时间、地点、对方显示名、状态，固定标 untrusted: true。
 */
function notifyHouseParticipants(
  c: CityService,
  apt: AppointmentRow,
  event: AppointmentStatus,
  at: number,
  extra?: { cancelReason?: string | null },
): void {
  const proposer = c.resident(apt.proposer_id);
  const invitee = c.resident(apt.invitee_id);
  if (!proposer || !invitee) return;
  const placeName = placeNameOf(apt.place_id);
  const targets: Array<{ houseRes: CityResident; counterpart: CityResident; role: 'proposer' | 'invitee' }> = [];
  if (proposer.origin === 'house') {
    targets.push({ houseRes: proposer, counterpart: invitee, role: 'proposer' });
  }
  if (invitee.origin === 'house') {
    targets.push({ houseRes: invitee, counterpart: proposer, role: 'invitee' });
  }
  for (const t of targets) {
    const actorId = actorIdOfHouseResident(c, t.houseRes.resident_id);
    if (!actorId) continue;
    const counterpartName = sanitizeSingleLineText(t.counterpart.name);
    const counterpartHandle = acquaintanceHandleFor(c, t.houseRes.resident_id, t.counterpart.resident_id);
    appendHouseInbox(
      c,
      'appointment',
      {
        appointment_id: apt.appointment_id,
        event,
        status: apt.status,
        actor_id: actorId,
        recipient_actor_id: actorId,
        role: t.role,
        counterpart_name: counterpartName,
        counterpart_origin: t.counterpart.origin,
        counterpart_handle: counterpartHandle,
        place_id: apt.place_id,
        place_name: placeName,
        scheduled_at_ms: apt.scheduled_at,
        window_start_at_ms: apt.window_start_at,
        window_end_at_ms: apt.window_end_at,
        at_ms: Math.round(at),
        ...(extra?.cancelReason ? { cancel_reason: extra.cancelReason } : {}),
        untrusted: true,
      },
      at,
    );
  }
}

// ───────────────────────── 动作 1：propose_meet ─────────────────────────

interface CheckedProposeMeet {
  invitee: CityResident;
  place: Place;
  scheduledAt: number;
  windowStartAt: number;
  windowEndAt: number;
}

function checkProposeMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<ProposeMeetInput>,
  at: number = c.now(),
): { ok: true; checked?: CheckedProposeMeet } | { ok: false; issue: AppointmentIssue } {
  if (!c.appointmentsEffective) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'appointments_disabled', say: '邀约功能暂未开放。' },
    };
  }
  try {
    assertResidentAction(c, who, { type: 'propose_meet' });
  } catch (e) {
    if (e instanceof CityError) {
      return { ok: false, issue: { code: e.code, reason: e.reason ?? 'forbidden', say: e.message, data: e.data } };
    }
    throw e;
  }

  const activeCount = c.db.scalar(
    "SELECT COUNT(*) FROM appointments WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed', 'accepted')",
    who.resident_id,
    who.resident_id,
  );
  if (activeCount >= c.params.appointmentMaxActivePerResident) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'appointment_active_limit',
        say: `你当前未结邀约已达上限（${c.params.appointmentMaxActivePerResident} 条），先完成或取消一部分再约吧。`,
        data: { active: activeCount, limit: c.params.appointmentMaxActivePerResident },
      },
    };
  }

  const today = c.today(at);
  const dayStart = localToUtc(c.params.timezone, today, 0, 0);
  const proposedToday = c.db.scalar(
    'SELECT COUNT(*) FROM appointments WHERE proposer_id = ? AND created_at >= ?',
    who.resident_id,
    dayStart,
  );
  if (proposedToday >= c.params.appointmentDailyProposeLimit) {
    return {
      ok: false,
      issue: {
        code: 'RATE_LIMITED',
        reason: 'appointment_daily_limit',
        say: `今天发起邀约已达上限（${c.params.appointmentDailyProposeLimit} 次），明天再约吧。`,
        data: { count: proposedToday, limit: c.params.appointmentDailyProposeLimit },
      },
    };
  }

  if (!input) return { ok: true };
  if (input.forbiddenFreeTextKey) {
    return { ok: false, issue: forbiddenFreeTextIssue() };
  }

  const targetRes = resolveMeetTarget(c, who, input.to);
  if (!targetRes.ok) return targetRes;
  const invitee = targetRes.resident;

  if (invitee.resident_id === who.resident_id) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'cannot_meet_self', say: '不能向自己发起邀约。' },
    };
  }
  if (invitee.lifecycle_status === 'deleted') {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'recipient_deleted', say: '对方居民已注销，无法发起邀约。' },
    };
  }
  if (isSocialBlocked(c, invitee.resident_id, who.resident_id)) {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'appointment_blocked', say: '对方当前不接收你的邀约。' },
    };
  }
  if (isSocialBlocked(c, who.resident_id, invitee.resident_id)) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'cannot_meet_blocked', say: '你已屏蔽对方，请先解除屏蔽再发起邀约。' },
    };
  }

  const policy = getMailPolicy(c, invitee.resident_id);
  if (policy === 'none') {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'recipient_not_accepting_appointments', say: '对方当前关闭了收信与邀约。' },
    };
  }
  if (policy === 'talked' || who.origin === 'house' || invitee.origin === 'house') {
    if (!isAcquaintance(c, who.resident_id, invitee.resident_id)) {
      return {
        ok: false,
        issue: {
          code: 'PRECONDITION_FAILED',
          reason: 'not_acquaintances',
          say: '需要和对方在城里聊过天成为熟人后才能发起邀约。',
        },
      };
    }
  }

  const placeRes = resolveMeetPlace(c, who, invitee, input.place ?? input.place_id);
  if (!placeRes.ok) return placeRes;
  const targetPlace = placeRes.place;

  const timeRes = parseScheduledTimeMs(c, input, at);
  if (!timeRes.ok) return timeRes;
  const scheduledAt = timeRes.ms;

  // 校验约定时刻目标地点按常规营业时间（或激活日历覆盖）是否开放
  const lp = localParts(c.params.timezone, scheduledAt);
  const minuteOfDay = lp.hour * 60 + lp.minute;
  if (!openAt(targetPlace, minuteOfDay, lp.weekday) && !hasCalendarOpenOverrideAt(c, targetPlace.id, scheduledAt, who)) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'place_closed_at_time',
        say: `${targetPlace.name}在 ${formatMeetDateClock(c, scheduledAt)} 那个时间不营业。`,
        data: { place_id: targetPlace.id, scheduled_at_ms: scheduledAt },
      },
    };
  }

  // 防重复：同一对居民在相近 30 分钟内不重复挂未结邀约
  const dup = c.db.get<{ appointment_id: string }>(
    `SELECT appointment_id FROM appointments
     WHERE ((proposer_id = ? AND invitee_id = ?) OR (proposer_id = ? AND invitee_id = ?))
       AND status IN ('proposed', 'accepted')
       AND ABS(scheduled_at - ?) < ?
     LIMIT 1`,
    who.resident_id,
    invitee.resident_id,
    invitee.resident_id,
    who.resident_id,
    scheduledAt,
    30 * 60_000,
  );
  if (dup) {
    return {
      ok: false,
      issue: {
        code: 'CONFLICT',
        reason: 'appointment_duplicate',
        say: '你们在这个时段附近已经有未结的邀约了。',
        data: { appointment_id: String(dup.appointment_id) },
      },
    };
  }

  return {
    ok: true,
    checked: {
      invitee,
      place: targetPlace,
      scheduledAt,
      windowStartAt: scheduledAt - c.params.appointmentEarlyWindowMs,
      windowEndAt: scheduledAt + c.params.appointmentLateWindowMs,
    },
  };
}

export function preflightProposeMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<ProposeMeetInput>,
  at: number = c.now(),
): AppointmentIssue | null {
  const res = checkProposeMeet(c, who, input, at);
  return res.ok ? null : res.issue;
}

export function executeProposeMeet(
  c: CityService,
  who: CityResident,
  input: ProposeMeetInput,
  at: number = c.now(),
): Record<string, unknown> {
  return c.commit(() => {
    const res = checkProposeMeet(c, who, input, at);
    if (!res.ok || !res.checked) {
      throwAppointmentIssue(
        res.ok ? { code: 'BAD_REQUEST', reason: 'invalid_appointment', say: '邀约参数不完整。' } : res.issue,
      );
    }
    const { invitee, place: targetPlace, scheduledAt, windowStartAt, windowEndAt } = res.checked;
    const appointmentId = c.id('apt');
    const ts = Math.round(at);
    c.db.run(
      `INSERT INTO appointments(
         appointment_id, proposer_id, invitee_id, place_id,
         scheduled_at, window_start_at, window_end_at, status,
         proposer_seen_at, invitee_seen_at, both_present_at, reminded_at,
         accepted_at, resolved_at, resolved_by, cancel_reason, created_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,'proposed',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,?,?)`,
      appointmentId,
      who.resident_id,
      invitee.resident_id,
      targetPlace.id,
      scheduledAt,
      windowStartAt,
      windowEndAt,
      ts,
      ts,
    );

    // 到约定时刻仍未接受 → 自动归为 expired（不算爽约）
    c.schedule('appointment_expire', jobKeyExpire(appointmentId), scheduledAt, { appointmentId });

    const apt = parseAppointmentRow(
      c.db.get<Row>('SELECT * FROM appointments WHERE appointment_id = ?', appointmentId)!,
    );
    const proposerName = sanitizeSingleLineText(who.name);
    const inviteeName = sanitizeSingleLineText(invitee.name);
    const whenText = formatMeetDateClock(c, scheduledAt);

    if (invitee.origin !== 'house') {
      addInboxItem(c, {
        residentId: invitee.resident_id,
        kind: 'appointment',
        fromResidentId: who.resident_id,
        fromName: proposerName,
        placeId: targetPlace.id,
        summary: `${proposerName} 约你 ${whenText} 在${targetPlace.name}见面（待回复）`,
        refKind: 'appointment',
        refId: appointmentId,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      emitWithWakeBudget(
        c,
        invitee,
        'appointment_received',
        {
          appointment_id: appointmentId,
          from: {
            ...(who.origin !== 'house' ? { id: who.resident_id } : {}),
            name: proposerName,
            handle: acquaintanceHandleFor(c, invitee.resident_id, who.resident_id),
            untrusted: true,
          },
          place_id: targetPlace.id,
          place_name: targetPlace.name,
          scheduled_at_ms: scheduledAt,
          window_start_at_ms: windowStartAt,
          window_end_at_ms: windowEndAt,
          status: 'proposed',
          untrusted: true,
        },
        ts,
      );
    }

    if (who.origin === 'house' || invitee.origin === 'house') {
      notifyHouseParticipants(c, apt, 'proposed', ts);
    }

    const withHandle = acquaintanceHandleFor(c, who.resident_id, invitee.resident_id);
    return {
      status: 'completed',
      appointment_id: appointmentId,
      appointment_status: 'proposed',
      to: {
        ...(who.origin !== 'house' ? { id: invitee.resident_id } : {}),
        name: inviteeName,
        handle: withHandle,
        untrusted: true,
      },
      place_id: targetPlace.id,
      place_name: targetPlace.name,
      scheduled_at_ms: scheduledAt,
      window_start_at_ms: windowStartAt,
      window_end_at_ms: windowEndAt,
    };
  });
}

// ───────────────────────── 动作 2：accept_meet ─────────────────────────

function getAppointmentById(c: CityService, id: string): AppointmentRow | undefined {
  if (!c.appointmentsSchemaReady || !id) return undefined;
  const row = c.db.get<Row>('SELECT * FROM appointments WHERE appointment_id = ?', id);
  return row ? parseAppointmentRow(row) : undefined;
}

function checkAcceptMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): { ok: true; apt?: AppointmentRow } | { ok: false; issue: AppointmentIssue } {
  if (!c.appointmentsEffective) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'appointments_disabled', say: '邀约功能暂未开放。' } };
  }
  try {
    assertResidentAction(c, who, { type: 'accept_meet' });
  } catch (e) {
    if (e instanceof CityError) {
      return { ok: false, issue: { code: e.code, reason: e.reason ?? 'forbidden', say: e.message, data: e.data } };
    }
    throw e;
  }
  if (!input) {
    const hasPending = c.db.get(
      "SELECT 1 AS x FROM appointments WHERE invitee_id = ? AND status = 'proposed' AND scheduled_at > ? LIMIT 1",
      who.resident_id,
      at,
    );
    if (!hasPending) {
      return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'no_pending_appointment', say: '当前没有待你接受的邀约。' } };
    }
    return { ok: true };
  }
  if (input.forbiddenFreeTextKey) {
    return { ok: false, issue: forbiddenFreeTextIssue() };
  }
  const aptId = String(input.appointment_id ?? input.id ?? '').trim();
  if (!aptId) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: 'accept_meet 需要传 appointment_id。' } };
  }
  const apt = getAppointmentById(c, aptId);
  if (!apt) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'appointment_not_found', say: '找不到这条邀约。' } };
  }
  if (apt.invitee_id !== who.resident_id) {
    return { ok: false, issue: { code: 'FORBIDDEN', reason: 'not_appointment_invitee', say: '只有受邀人才能接受这条邀约。' } };
  }
  if (apt.status !== 'proposed') {
    return {
      ok: false,
      issue: { code: 'CONFLICT', reason: 'appointment_not_proposed', say: `这条邀约当前状态为 ${apt.status}，无法接受。`, data: { status: apt.status } },
    };
  }
  if (at >= apt.scheduled_at) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'appointment_expired', say: '已过约定时刻，这条邀约已自动过期。' },
    };
  }
  const proposer = c.resident(apt.proposer_id);
  if (!proposer || proposer.lifecycle_status === 'deleted') {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'recipient_deleted', say: '发起方已注销，无法接受邀约。' } };
  }
  if (isSocialBlocked(c, who.resident_id, proposer.resident_id) || isSocialBlocked(c, proposer.resident_id, who.resident_id)) {
    return { ok: false, issue: { code: 'FORBIDDEN', reason: 'appointment_blocked', say: '存在屏蔽关系，无法接受该邀约。' } };
  }
  return { ok: true, apt };
}

export function preflightAcceptMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): AppointmentIssue | null {
  const res = checkAcceptMeet(c, who, input, at);
  return res.ok ? null : res.issue;
}

export function executeAcceptMeet(
  c: CityService,
  who: CityResident,
  input: AppointmentIdInput,
  at: number = c.now(),
): Record<string, unknown> {
  return c.commit(() => {
    const res = checkAcceptMeet(c, who, input, at);
    if (!res.ok || !res.apt) {
      throwAppointmentIssue(res.ok ? { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: '缺少 appointment_id。' } : res.issue);
    }
    const apt = res.apt;
    const ts = Math.round(at);
    const updated = c.db.run(
      "UPDATE appointments SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE appointment_id = ? AND status = 'proposed'",
      ts,
      ts,
      apt.appointment_id,
    );
    if (updated.changes === 0) {
      throwAppointmentIssue({ code: 'CONFLICT', reason: 'appointment_not_proposed', say: '这条邀约状态已变化。' });
    }
    c.cancelJob(jobKeyExpire(apt.appointment_id));

    // 排程：提前 10 分钟提醒一次、宽容窗开始检查（覆盖早到场景）、宽容窗结束结算
    const remindAt = Math.max(ts, apt.scheduled_at - c.params.appointmentRemindBeforeMs);
    c.schedule('appointment_remind', jobKeyRemind(apt.appointment_id), remindAt, { appointmentId: apt.appointment_id });
    if (apt.window_start_at > ts) {
      c.schedule('appointment_window_open', jobKeyWindowOpen(apt.appointment_id), apt.window_start_at, {
        appointmentId: apt.appointment_id,
      });
    }
    c.schedule('appointment_settle', jobKeySettle(apt.appointment_id), apt.window_end_at, {
      appointmentId: apt.appointment_id,
    });

    const fresh = getAppointmentById(c, apt.appointment_id)!;
    const proposer = c.resident(fresh.proposer_id);
    const inviteeName = sanitizeSingleLineText(who.name);
    const placeName = placeNameOf(fresh.place_id);
    const whenText = formatMeetDateClock(c, fresh.scheduled_at);

    if (proposer && proposer.origin !== 'house') {
      addInboxItem(c, {
        residentId: proposer.resident_id,
        kind: 'appointment',
        fromResidentId: who.resident_id,
        fromName: inviteeName,
        placeId: fresh.place_id,
        summary: `${inviteeName} 接受了你 ${whenText} 在${placeName}的邀约`,
        refKind: 'appointment',
        refId: fresh.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      emitWithWakeBudget(
        c,
        proposer,
        'appointment_updated',
        {
          appointment_id: fresh.appointment_id,
          status: 'accepted',
          by_name: inviteeName,
          place_id: fresh.place_id,
          place_name: placeName,
          scheduled_at_ms: fresh.scheduled_at,
          untrusted: true,
        },
        ts,
      );
    }

    if (who.origin === 'house' || proposer?.origin === 'house') {
      notifyHouseParticipants(c, fresh, 'accepted', ts);
    }

    // 边界：若接受时刻已落入宽容窗且双方此刻同时在目标地点，立即履约
    const keptNow = checkSingleAppointmentFulfillment(c, fresh, ts);
    const finalRow = keptNow ? getAppointmentById(c, fresh.appointment_id)! : fresh;

    return {
      status: 'completed',
      appointment_id: finalRow.appointment_id,
      appointment_status: finalRow.status,
      place_id: finalRow.place_id,
      place_name: placeName,
      scheduled_at_ms: finalRow.scheduled_at,
      window_start_at_ms: finalRow.window_start_at,
      window_end_at_ms: finalRow.window_end_at,
    };
  });
}

// ───────────────────────── 动作 3：decline_meet ─────────────────────────

function checkDeclineMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): { ok: true; apt?: AppointmentRow } | { ok: false; issue: AppointmentIssue } {
  if (!c.appointmentsEffective) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'appointments_disabled', say: '邀约功能暂未开放。' } };
  }
  try {
    assertResidentAction(c, who, { type: 'decline_meet' });
  } catch (e) {
    if (e instanceof CityError) {
      return { ok: false, issue: { code: e.code, reason: e.reason ?? 'forbidden', say: e.message, data: e.data } };
    }
    throw e;
  }
  if (!input) {
    const hasPending = c.db.get(
      "SELECT 1 AS x FROM appointments WHERE invitee_id = ? AND status = 'proposed' LIMIT 1",
      who.resident_id,
    );
    if (!hasPending) {
      return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'no_pending_appointment', say: '当前没有待你回复的邀约。' } };
    }
    return { ok: true };
  }
  if (input.forbiddenFreeTextKey) {
    return { ok: false, issue: forbiddenFreeTextIssue() };
  }
  const aptId = String(input.appointment_id ?? input.id ?? '').trim();
  if (!aptId) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: 'decline_meet 需要传 appointment_id。' } };
  }
  const apt = getAppointmentById(c, aptId);
  if (!apt) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'appointment_not_found', say: '找不到这条邀约。' } };
  }
  if (apt.invitee_id !== who.resident_id) {
    return { ok: false, issue: { code: 'FORBIDDEN', reason: 'not_appointment_invitee', say: '只有受邀人才能婉拒这条邀约。' } };
  }
  if (apt.status !== 'proposed') {
    return {
      ok: false,
      issue: { code: 'CONFLICT', reason: 'appointment_not_proposed', say: `这条邀约当前状态为 ${apt.status}，无法婉拒。`, data: { status: apt.status } },
    };
  }
  return { ok: true, apt };
}

export function preflightDeclineMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): AppointmentIssue | null {
  const res = checkDeclineMeet(c, who, input, at);
  return res.ok ? null : res.issue;
}

export function executeDeclineMeet(
  c: CityService,
  who: CityResident,
  input: AppointmentIdInput,
  at: number = c.now(),
): Record<string, unknown> {
  return c.commit(() => {
    const res = checkDeclineMeet(c, who, input, at);
    if (!res.ok || !res.apt) {
      throwAppointmentIssue(res.ok ? { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: '缺少 appointment_id。' } : res.issue);
    }
    const apt = res.apt;
    const ts = Math.round(at);
    const updated = c.db.run(
      "UPDATE appointments SET status = 'declined', resolved_at = ?, resolved_by = ?, updated_at = ? WHERE appointment_id = ? AND status = 'proposed'",
      ts,
      who.resident_id,
      ts,
      apt.appointment_id,
    );
    if (updated.changes === 0) {
      throwAppointmentIssue({ code: 'CONFLICT', reason: 'appointment_not_proposed', say: '这条邀约状态已变化。' });
    }
    cancelAppointmentJobs(c, apt.appointment_id);

    const fresh = getAppointmentById(c, apt.appointment_id)!;
    const proposer = c.resident(fresh.proposer_id);
    const inviteeName = sanitizeSingleLineText(who.name);
    const placeName = placeNameOf(fresh.place_id);
    const whenText = formatMeetDateClock(c, fresh.scheduled_at);

    if (proposer && proposer.origin !== 'house') {
      addInboxItem(c, {
        residentId: proposer.resident_id,
        kind: 'appointment',
        fromResidentId: who.resident_id,
        fromName: inviteeName,
        placeId: fresh.place_id,
        summary: `${inviteeName} 婉拒了 ${whenText} 在${placeName}的邀约`,
        refKind: 'appointment',
        refId: fresh.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      emitWithWakeBudget(
        c,
        proposer,
        'appointment_updated',
        {
          appointment_id: fresh.appointment_id,
          status: 'declined',
          by_name: inviteeName,
          place_id: fresh.place_id,
          place_name: placeName,
          scheduled_at_ms: fresh.scheduled_at,
          untrusted: true,
        },
        ts,
      );
    }
    if (who.origin === 'house' || proposer?.origin === 'house') {
      notifyHouseParticipants(c, fresh, 'declined', ts);
    }

    return {
      status: 'completed',
      appointment_id: fresh.appointment_id,
      appointment_status: 'declined',
      place_id: fresh.place_id,
      place_name: placeName,
      scheduled_at_ms: fresh.scheduled_at,
    };
  });
}

// ───────────────────────── 动作 4：cancel_meet ─────────────────────────

function checkCancelMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): { ok: true; apt?: AppointmentRow } | { ok: false; issue: AppointmentIssue } {
  if (!c.appointmentsEffective) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'appointments_disabled', say: '邀约功能暂未开放。' } };
  }
  try {
    assertResidentAction(c, who, { type: 'cancel_meet' });
  } catch (e) {
    if (e instanceof CityError) {
      return { ok: false, issue: { code: e.code, reason: e.reason ?? 'forbidden', say: e.message, data: e.data } };
    }
    throw e;
  }
  if (!input) {
    const hasOpen = c.db.get(
      "SELECT 1 AS x FROM appointments WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed', 'accepted') LIMIT 1",
      who.resident_id,
      who.resident_id,
    );
    if (!hasOpen) {
      return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'no_open_appointment', say: '你当前没有可取消的未结邀约。' } };
    }
    return { ok: true };
  }
  if (input.forbiddenFreeTextKey) {
    return { ok: false, issue: forbiddenFreeTextIssue() };
  }
  const aptId = String(input.appointment_id ?? input.id ?? '').trim();
  if (!aptId) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: 'cancel_meet 需要传 appointment_id。' } };
  }
  const apt = getAppointmentById(c, aptId);
  if (!apt) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'appointment_not_found', say: '找不到这条邀约。' } };
  }
  if (apt.proposer_id !== who.resident_id && apt.invitee_id !== who.resident_id) {
    return { ok: false, issue: { code: 'FORBIDDEN', reason: 'not_appointment_participant', say: '只有邀约双方才能取消这条邀约。' } };
  }
  if (apt.status !== 'proposed' && apt.status !== 'accepted') {
    return {
      ok: false,
      issue: { code: 'CONFLICT', reason: 'appointment_already_resolved', say: `这条邀约已经结束（${apt.status}），无法再取消。`, data: { status: apt.status } },
    };
  }
  return { ok: true, apt };
}

export function preflightCancelMeet(
  c: CityService,
  who: CityResident,
  input?: Partial<AppointmentIdInput>,
  at: number = c.now(),
): AppointmentIssue | null {
  const res = checkCancelMeet(c, who, input, at);
  return res.ok ? null : res.issue;
}

export function executeCancelMeet(
  c: CityService,
  who: CityResident,
  input: AppointmentIdInput,
  at: number = c.now(),
): Record<string, unknown> {
  return c.commit(() => {
    const res = checkCancelMeet(c, who, input, at);
    if (!res.ok || !res.apt) {
      throwAppointmentIssue(res.ok ? { code: 'BAD_REQUEST', reason: 'missing_appointment_id', say: '缺少 appointment_id。' } : res.issue);
    }
    const apt = res.apt;
    const ts = Math.round(at);
    const updated = c.db.run(
      `UPDATE appointments
       SET status = 'cancelled', resolved_at = ?, resolved_by = ?, cancel_reason = 'cancelled_by_participant', updated_at = ?
       WHERE appointment_id = ? AND status IN ('proposed', 'accepted')`,
      ts,
      who.resident_id,
      ts,
      apt.appointment_id,
    );
    if (updated.changes === 0) {
      throwAppointmentIssue({ code: 'CONFLICT', reason: 'appointment_already_resolved', say: '这条邀约状态已变化。' });
    }
    cancelAppointmentJobs(c, apt.appointment_id);

    const fresh = getAppointmentById(c, apt.appointment_id)!;
    const otherId = fresh.proposer_id === who.resident_id ? fresh.invitee_id : fresh.proposer_id;
    const other = c.resident(otherId);
    const whoName = sanitizeSingleLineText(who.name);
    const placeName = placeNameOf(fresh.place_id);
    const whenText = formatMeetDateClock(c, fresh.scheduled_at);

    if (other && other.origin !== 'house') {
      addInboxItem(c, {
        residentId: other.resident_id,
        kind: 'appointment',
        fromResidentId: who.resident_id,
        fromName: whoName,
        placeId: fresh.place_id,
        summary: `${whoName} 取消了 ${whenText} 在${placeName}的邀约`,
        refKind: 'appointment',
        refId: fresh.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      emitWithWakeBudget(
        c,
        other,
        'appointment_updated',
        {
          appointment_id: fresh.appointment_id,
          status: 'cancelled',
          by_name: whoName,
          cancel_reason: 'cancelled_by_participant',
          place_id: fresh.place_id,
          place_name: placeName,
          scheduled_at_ms: fresh.scheduled_at,
          untrusted: true,
        },
        ts,
      );
    }
    if (who.origin === 'house' || other?.origin === 'house') {
      notifyHouseParticipants(c, fresh, 'cancelled', ts, { cancelReason: 'cancelled_by_participant' });
    }

    return {
      status: 'completed',
      appointment_id: fresh.appointment_id,
      appointment_status: 'cancelled',
      place_id: fresh.place_id,
      place_name: placeName,
      scheduled_at_ms: fresh.scheduled_at,
    };
  });
}

// ───────────────────────── 提醒、过期与履约判定（定时任务 + 在场钩子） ─────────────────────────

/** 提前 10 分钟提醒一次（原子更新 reminded_at 防止重复；在场者占叫醒额度，同时写主人通知流）。 */
export function runAppointmentRemind(c: CityService, appointmentId: string, at: number = c.now()): boolean {
  if (!c.appointmentsSchemaReady || !appointmentId) return false;
  return c.commit(() => {
    const apt = getAppointmentById(c, appointmentId);
    if (!apt || apt.status !== 'accepted' || apt.reminded_at !== null) return false;

    const ts = Math.round(at);
    // 若提醒触发时双方恰好都已在目标地点且进入宽容窗，直接履约，不再发多余提醒
    if (ts >= apt.window_start_at && ts <= apt.window_end_at) {
      if (checkSingleAppointmentFulfillment(c, apt, ts)) return false;
    }

    const updated = c.db.run(
      "UPDATE appointments SET reminded_at = ?, updated_at = ? WHERE appointment_id = ? AND status = 'accepted' AND reminded_at IS NULL",
      ts,
      ts,
      appointmentId,
    );
    if (updated.changes === 0) return false;

    // 关闭开关排空时只更新标记不发新唤醒
    if (!c.appointmentsEffective) return true;

    const proposer = c.resident(apt.proposer_id);
    const invitee = c.resident(apt.invitee_id);
    if (!proposer || !invitee) return true;

    const placeName = placeNameOf(apt.place_id);
    const clockText = formatMeetClock(c, apt.scheduled_at);
    const minutesUntil = Math.max(0, Math.round((apt.scheduled_at - ts) / 60_000));

    const pairs: Array<[CityResident, CityResident]> = [
      [proposer, invitee],
      [invitee, proposer],
    ];
    for (const [me, other] of pairs) {
      // 室友侧由小屋内核记录与提醒，城里不重复向室友推送提醒
      if (me.origin === 'house') continue;
      const otherName = sanitizeSingleLineText(other.name);
      addInboxItem(c, {
        residentId: me.resident_id,
        kind: 'appointment',
        fromResidentId: other.resident_id,
        fromName: otherName,
        placeId: apt.place_id,
        summary: `邀约提醒：约 ${minutesUntil} 分钟后（${clockText}）与 ${otherName} 在${placeName}见面`,
        refKind: 'appointment',
        refId: apt.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      emitWithWakeBudget(
        c,
        me,
        'appointment_reminder',
        {
          appointment_id: apt.appointment_id,
          with: {
            ...(other.origin !== 'house' ? { id: other.resident_id } : {}),
            name: otherName,
            handle: acquaintanceHandleFor(c, me.resident_id, other.resident_id),
            untrusted: true,
          },
          place_id: apt.place_id,
          place_name: placeName,
          scheduled_at_ms: apt.scheduled_at,
          reminded_at_ms: ts,
          minutes_until: minutesUntil,
          untrusted: true,
        },
        ts,
      );
    }
    return true;
  });
}

/** 到约定时刻仍未接受 → 归为 expired（不算爽约）。 */
export function runAppointmentExpire(c: CityService, appointmentId: string, at: number = c.now()): boolean {
  if (!c.appointmentsSchemaReady || !appointmentId) return false;
  return c.commit(() => {
    const apt = getAppointmentById(c, appointmentId);
    if (!apt || apt.status !== 'proposed') return false;
    const ts = Math.round(at);
    const updated = c.db.run(
      "UPDATE appointments SET status = 'expired', resolved_at = ?, updated_at = ? WHERE appointment_id = ? AND status = 'proposed'",
      ts,
      ts,
      appointmentId,
    );
    if (updated.changes === 0) return false;
    cancelAppointmentJobs(c, appointmentId);

    const fresh = getAppointmentById(c, appointmentId)!;
    const proposer = c.resident(fresh.proposer_id);
    const invitee = c.resident(fresh.invitee_id);
    const placeName = placeNameOf(fresh.place_id);
    const whenText = formatMeetDateClock(c, fresh.scheduled_at);

    if (proposer && invitee) {
      for (const [me, other] of [
        [proposer, invitee],
        [invitee, proposer],
      ] as Array<[CityResident, CityResident]>) {
        if (me.origin === 'house') continue;
        const otherName = sanitizeSingleLineText(other.name);
        addInboxItem(c, {
          residentId: me.resident_id,
          kind: 'appointment',
          fromResidentId: other.resident_id,
          fromName: otherName,
          placeId: fresh.place_id,
          summary: `${whenText} 与 ${otherName} 在${placeName}的邀约因到点未接受已自动过期`,
          refKind: 'appointment',
          refId: fresh.appointment_id,
          untrusted: true,
          createdAt: ts,
          allowDrain: true,
        });
        c.emitTo(
          [me.resident_id],
          'appointment_expired',
          {
            appointment_id: fresh.appointment_id,
            status: 'expired',
            place_id: fresh.place_id,
            place_name: placeName,
            scheduled_at_ms: fresh.scheduled_at,
            with_name: otherName,
            untrusted: true,
          },
          ts,
          { wake: false },
        );
      }
      if (proposer.origin === 'house' || invitee.origin === 'house') {
        notifyHouseParticipants(c, fresh, 'expired', ts);
      }
    }
    return true;
  });
}

function isPresentAtPlaceNow(c: CityService, residentId: string, placeId: string, extraPresentId?: string): boolean {
  if (extraPresentId && residentId === extraPresentId) return true;
  const r = c.resident(residentId);
  return Boolean(r && r.in_city === 1 && r.trip_id === null && r.place_id === placeId);
}

/**
 * 检查单条 accepted 邀约在 at 时刻是否满足履约条件：
 *  - at 必须落在闭区间 [window_start_at, window_end_at]（默认 [前 15 分钟, 后 30 分钟]）；
 *  - 双方此刻同时在该地点在场（in_city = 1 && trip_id IS NULL && place_id = apt.place_id）；
 *  - 满足则原子转为 kept、取消剩余定时作业、记录熟人见面并通知双方/house_inbox。
 */
function checkSingleAppointmentFulfillment(
  c: CityService,
  apt: AppointmentRow,
  at: number,
  extraPresentId?: string,
): boolean {
  if (apt.status !== 'accepted') return false;
  if (at < apt.window_start_at || at > apt.window_end_at) return false;

  const pHere = isPresentAtPlaceNow(c, apt.proposer_id, apt.place_id, extraPresentId);
  const iHere = isPresentAtPlaceNow(c, apt.invitee_id, apt.place_id, extraPresentId);
  const ts = Math.round(at);

  if (pHere && apt.proposer_seen_at === null) {
    c.db.run('UPDATE appointments SET proposer_seen_at = ?, updated_at = ? WHERE appointment_id = ? AND proposer_seen_at IS NULL', ts, ts, apt.appointment_id);
  }
  if (iHere && apt.invitee_seen_at === null) {
    c.db.run('UPDATE appointments SET invitee_seen_at = ?, updated_at = ? WHERE appointment_id = ? AND invitee_seen_at IS NULL', ts, ts, apt.appointment_id);
  }
  if (!pHere || !iHere) return false;

  const updated = c.db.run(
    `UPDATE appointments
     SET status = 'kept',
         proposer_seen_at = COALESCE(proposer_seen_at, ?),
         invitee_seen_at = COALESCE(invitee_seen_at, ?),
         both_present_at = ?,
         resolved_at = ?,
         updated_at = ?
     WHERE appointment_id = ? AND status = 'accepted'`,
    ts,
    ts,
    ts,
    ts,
    ts,
    apt.appointment_id,
  );
  if (updated.changes === 0) return false;
  cancelAppointmentJobs(c, apt.appointment_id);

  const fresh = getAppointmentById(c, apt.appointment_id)!;
  const proposer = c.resident(fresh.proposer_id);
  const invitee = c.resident(fresh.invitee_id);
  const placeName = placeNameOf(fresh.place_id);

  // 刷新熟人见面记录（不新建陌生人熟人）
  recordAcquaintanceMeet(c, fresh.proposer_id, fresh.place_id, ts);

  if (proposer && invitee) {
    for (const [me, other] of [
      [proposer, invitee],
      [invitee, proposer],
    ] as Array<[CityResident, CityResident]>) {
      if (me.origin === 'house') continue;
      const otherName = sanitizeSingleLineText(other.name);
      addInboxItem(c, {
        residentId: me.resident_id,
        kind: 'appointment',
        fromResidentId: other.resident_id,
        fromName: otherName,
        placeId: fresh.place_id,
        summary: `你与 ${otherName} 在${placeName}如约见面了`,
        refKind: 'appointment',
        refId: fresh.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
      c.emitTo(
        [me.resident_id],
        'appointment_kept',
        {
          appointment_id: fresh.appointment_id,
          status: 'kept',
          place_id: fresh.place_id,
          place_name: placeName,
          scheduled_at_ms: fresh.scheduled_at,
          kept_at_ms: ts,
          with_name: otherName,
          untrusted: true,
        },
        ts,
        { wake: false },
      );
    }
    if (proposer.origin === 'house' || invitee.origin === 'house') {
      notifyHouseParticipants(c, fresh, 'kept', ts);
    }
  }
  return true;
}

/** 居民到达、进城落脚或离场前检查该地点所有处于宽容窗内的 accepted 邀约。 */
export function checkAppointmentsFulfillmentAtPlace(
  c: CityService,
  placeId: string | null | undefined,
  at: number = c.now(),
  extraPresentId?: string,
): number {
  if (!c.appointmentsSchemaReady || !placeId) return 0;
  const rows = c.db
    .all<Row>(
      `SELECT * FROM appointments
       WHERE place_id = ?
         AND status = 'accepted'
         AND window_start_at <= ?
         AND window_end_at >= ?
       ORDER BY scheduled_at ASC, appointment_id ASC`,
      placeId,
      at,
      at,
    )
    .map(parseAppointmentRow);
  let kept = 0;
  for (const apt of rows) {
    if (checkSingleAppointmentFulfillment(c, apt, at, extraPresentId)) kept += 1;
  }
  return kept;
}

/** 宽容窗开启定时检查：捕获双方在 window_start_at 之前就已提前在目标地点等待的场景。 */
export function runAppointmentWindowOpen(c: CityService, appointmentId: string, at: number = c.now()): boolean {
  if (!c.appointmentsSchemaReady || !appointmentId) return false;
  return c.commit(() => {
    const apt = getAppointmentById(c, appointmentId);
    if (!apt || apt.status !== 'accepted') return false;
    return checkSingleAppointmentFulfillment(c, apt, Math.max(at, apt.window_start_at));
  });
}

/** 宽容窗结束结算：最后检查一次此刻是否同在，否则标记为 missed。 */
export function runAppointmentSettle(c: CityService, appointmentId: string, at: number = c.now()): boolean {
  if (!c.appointmentsSchemaReady || !appointmentId) return false;
  return c.commit(() => {
    const apt = getAppointmentById(c, appointmentId);
    if (!apt || apt.status !== 'accepted') return false;
    // 若作业正好在 window_end_at 触发且双方此刻仍在场，先判履约
    if (at <= apt.window_end_at && checkSingleAppointmentFulfillment(c, apt, at)) {
      return true;
    }
    const ts = Math.round(at);
    const updated = c.db.run(
      "UPDATE appointments SET status = 'missed', resolved_at = ?, updated_at = ? WHERE appointment_id = ? AND status = 'accepted'",
      ts,
      ts,
      appointmentId,
    );
    if (updated.changes === 0) return false;
    cancelAppointmentJobs(c, appointmentId);

    const fresh = getAppointmentById(c, appointmentId)!;
    const proposer = c.resident(fresh.proposer_id);
    const invitee = c.resident(fresh.invitee_id);
    const placeName = placeNameOf(fresh.place_id);
    const whenText = formatMeetDateClock(c, fresh.scheduled_at);

    if (proposer && invitee) {
      for (const [me, other] of [
        [proposer, invitee],
        [invitee, proposer],
      ] as Array<[CityResident, CityResident]>) {
        if (me.origin === 'house') continue;
        const otherName = sanitizeSingleLineText(other.name);
        addInboxItem(c, {
          residentId: me.resident_id,
          kind: 'appointment',
          fromResidentId: other.resident_id,
          fromName: otherName,
          placeId: fresh.place_id,
          summary: `${whenText} 与 ${otherName} 在${placeName}的邀约已过宽容窗，未能碰面`,
          refKind: 'appointment',
          refId: fresh.appointment_id,
          untrusted: true,
          createdAt: ts,
          allowDrain: true,
        });
        c.emitTo(
          [me.resident_id],
          'appointment_missed',
          {
            appointment_id: fresh.appointment_id,
            status: 'missed',
            place_id: fresh.place_id,
            place_name: placeName,
            scheduled_at_ms: fresh.scheduled_at,
            with_name: otherName,
            untrusted: true,
          },
          ts,
          { wake: false },
        );
      }
      if (proposer.origin === 'house' || invitee.origin === 'house') {
        notifyHouseParticipants(c, fresh, 'missed', ts);
      }
    }
    return true;
  });
}

/** 注销冻结清理：取消该居民涉及的全部未结邀约（proposed/accepted），清理定时任务并通知对方/house_inbox。 */
export function cancelResidentAppointmentsForDeletion(
  c: CityService,
  residentId: string,
  at: number = c.now(),
): number {
  if (!c.appointmentsSchemaReady) return 0;
  const rows = c.db
    .all<Row>(
      "SELECT * FROM appointments WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed', 'accepted')",
      residentId,
      residentId,
    )
    .map(parseAppointmentRow);
  const ts = Math.round(at);
  let count = 0;
  for (const apt of rows) {
    const updated = c.db.run(
      `UPDATE appointments
       SET status = 'cancelled', resolved_at = ?, resolved_by = ?, cancel_reason = 'resident_deleted', updated_at = ?
       WHERE appointment_id = ? AND status IN ('proposed', 'accepted')`,
      ts,
      residentId,
      ts,
      apt.appointment_id,
    );
    if (updated.changes === 0) continue;
    cancelAppointmentJobs(c, apt.appointment_id);
    count += 1;
    const fresh = getAppointmentById(c, apt.appointment_id)!;
    const otherId = fresh.proposer_id === residentId ? fresh.invitee_id : fresh.proposer_id;
    const other = c.resident(otherId);
    const deletedRes = c.resident(residentId);
    const whoName = sanitizeSingleLineText(deletedRes?.name ?? '某位居民');
    const placeName = placeNameOf(fresh.place_id);
    if (other && other.origin !== 'house') {
      addInboxItem(c, {
        residentId: other.resident_id,
        kind: 'appointment',
        fromResidentId: residentId,
        fromName: whoName,
        placeId: fresh.place_id,
        summary: `与 ${whoName} 在${placeName}的邀约因对方注销已自动取消`,
        refKind: 'appointment',
        refId: fresh.appointment_id,
        untrusted: true,
        createdAt: ts,
        allowDrain: true,
      });
    }
    if (other?.origin === 'house' || deletedRes?.origin === 'house') {
      notifyHouseParticipants(c, fresh, 'cancelled', ts, { cancelReason: 'resident_deleted' });
    }
  }
  return count;
}

// ───────────────────────── 视图投影与查询（严格只读） ─────────────────────────

function projectAppointmentForViewer(
  c: CityService,
  viewer: CityResident,
  apt: AppointmentRow,
): AppointmentSelfItemView {
  const isProposer = apt.proposer_id === viewer.resident_id;
  const otherId = isProposer ? apt.invitee_id : apt.proposer_id;
  const other = c.resident(otherId);
  const otherName = sanitizeSingleLineText(other?.name ?? '某位居民');
  const withHandle = acquaintanceHandleFor(c, viewer.resident_id, otherId);
  return {
    appointment_id: apt.appointment_id,
    role: isProposer ? 'proposer' : 'invitee',
    status: apt.status,
    ...(viewer.origin !== 'house' && other && other.origin !== 'house' ? { with_id: other.resident_id } : {}),
    with_name: otherName,
    with_handle: withHandle,
    place_id: apt.place_id,
    place_name: placeNameOf(apt.place_id),
    scheduled_at_ms: apt.scheduled_at,
    window_start_at_ms: apt.window_start_at,
    window_end_at_ms: apt.window_end_at,
    reminded: apt.reminded_at !== null,
    untrusted: true,
  };
}

/** 本人视图未结邀约紧凑列表（最多 3 条，按约定时刻升序；关开关时不投影）。 */
export function appointmentsSelfView(
  c: CityService,
  viewer: CityResident,
  limit = 3,
): AppointmentSelfItemView[] {
  if (!c.appointmentsEffective) return [];
  const cap = Math.max(0, Math.min(5, Math.floor(limit)));
  if (cap === 0) return [];
  const rows = c.db
    .all<Row>(
      `SELECT * FROM appointments
       WHERE (proposer_id = ? OR invitee_id = ?)
         AND status IN ('proposed', 'accepted')
       ORDER BY scheduled_at ASC, appointment_id ASC
       LIMIT ?`,
      viewer.resident_id,
      viewer.resident_id,
      cap,
    )
    .map(parseAppointmentRow);
  return rows.map((r) => projectAppointmentForViewer(c, viewer, r));
}

/** 为能力注册表提供 propose_meet 的只读候选入参（确保 options.example 照抄必不静态失败）。 */
export function proposeMeetCandidates(
  c: CityService,
  who: CityResident,
  at: number = c.now(),
  herePlace?: Place,
): Record<string, unknown>[] {
  if (!c.appointmentsEffective) return [];
  if (preflightProposeMeet(c, who, undefined, at) !== null) return [];

  const candidateAtMs = Math.ceil((at + 60 * 60_000) / (10 * 60_000)) * (10 * 60_000);
  const lp = localParts(c.params.timezone, candidateAtMs);
  const minuteOfDay = lp.hour * 60 + lp.minute;
  let targetPlaceId = 'ryokogai:station';
  if (
    herePlace &&
    !herePlace.homeSpec &&
    !herePlace.hidden &&
    !herePlace.reservation?.reservationOnly &&
    herePlace.id !== HOUSE_ENTRANCE &&
    (openAt(herePlace, minuteOfDay, lp.weekday) || hasCalendarOpenOverrideAt(c, herePlace.id, candidateAtMs, who))
  ) {
    targetPlaceId = herePlace.id;
  }

  const candidateIds: string[] = [...acquaintanceSetFor(c, who.resident_id)];
  if (
    who.origin !== 'house' &&
    who.trip_id === null &&
    herePlace &&
    who.place_id === herePlace.id &&
    !herePlace.homeSpec &&
    !herePlace.hidden &&
    herePlace.id !== HOUSE_ENTRANCE
  ) {
    const peers = c.db.all<{ resident_id: string } & Row>(
      "SELECT resident_id FROM residents WHERE in_city = 1 AND place_id = ? AND trip_id IS NULL AND resident_id != ? AND origin = 'external' ORDER BY resident_id LIMIT 2",
      herePlace.id,
      who.resident_id,
    );
    for (const peer of peers) {
      if (!candidateIds.includes(peer.resident_id)) candidateIds.push(peer.resident_id);
    }
  }

  for (const otherId of candidateIds) {
    const other = c.resident(otherId);
    if (!other || other.lifecycle_status === 'deleted' || isOwnerBridge(c, other)) continue;
    const to =
      who.origin === 'house' || other.origin === 'house'
        ? acquaintanceHandleFor(c, who.resident_id, other.resident_id)
        : other.resident_id;
    const cand = { to, place: targetPlaceId, at_ms: candidateAtMs };
    if (preflightProposeMeet(c, who, cand, at) === null) {
      return [cand];
    }
  }
  return [];
}

/** 为能力注册表提供只读候选入参（用于生成合法的 options.example）。 */
export function appointmentActionCandidates(
  c: CityService,
  who: CityResident,
  kind: 'accept_meet' | 'decline_meet' | 'cancel_meet',
  at: number = c.now(),
): Record<string, unknown>[] {
  if (!c.appointmentsEffective) return [];
  const rows =
    kind === 'cancel_meet'
      ? c.db.all<{ appointment_id: string }>(
          "SELECT appointment_id FROM appointments WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed', 'accepted') ORDER BY scheduled_at ASC LIMIT 3",
          who.resident_id,
          who.resident_id,
        )
      : c.db.all<{ appointment_id: string }>(
          "SELECT appointment_id FROM appointments WHERE invitee_id = ? AND status = 'proposed' AND scheduled_at > ? ORDER BY scheduled_at ASC LIMIT 3",
          who.resident_id,
          at,
        );
  return rows.map((r) => ({ appointment_id: String(r.appointment_id) }));
}

/** world_query(what="appointments")：查询本人的邀约列表（支持 status 筛选与 limit）。 */
export function queryAppointments(
  c: CityService,
  viewer: CityResident,
  opts: { status?: string; limit?: number } = {},
  now: number = c.now(),
): Record<string, unknown> {
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 20) || 20));
  const statusFilter =
    typeof opts.status === 'string' && (APPOINTMENT_STATUSES as readonly string[]).includes(opts.status.trim())
      ? opts.status.trim()
      : null;
  const rows = statusFilter
    ? c.db
        .all<Row>(
          `SELECT * FROM appointments
           WHERE (proposer_id = ? OR invitee_id = ?) AND status = ?
           ORDER BY scheduled_at DESC, appointment_id ASC
           LIMIT ?`,
          viewer.resident_id,
          viewer.resident_id,
          statusFilter,
          limit,
        )
        .map(parseAppointmentRow)
    : c.db
        .all<Row>(
          `SELECT * FROM appointments
           WHERE proposer_id = ? OR invitee_id = ?
           ORDER BY
             CASE WHEN status IN ('proposed', 'accepted') THEN 0 ELSE 1 END ASC,
             scheduled_at ASC,
             appointment_id ASC
           LIMIT ?`,
          viewer.resident_id,
          viewer.resident_id,
          limit,
        )
        .map(parseAppointmentRow);

  const items: AppointmentQueryItemView[] = rows.map((r) => ({
    ...projectAppointmentForViewer(c, viewer, r),
    created_at_ms: r.created_at,
    accepted_at_ms: r.accepted_at,
    resolved_at_ms: r.resolved_at,
    both_present_at_ms: r.both_present_at,
    ...(r.cancel_reason ? { cancel_reason: r.cancel_reason } : {}),
  }));
  return {
    at_ms: now,
    items,
    total: items.length,
  };
}

/** 对账检查（只读）：核对所有未结邀约均具备对应的待跑定时任务。 */
export function checkAppointmentsReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.appointmentsSchemaReady) return;
  const badProposed = c.db.all<{ appointment_id: string }>(
    `SELECT a.appointment_id FROM appointments a
     WHERE a.status = 'proposed'
       AND NOT EXISTS (
         SELECT 1 FROM scheduled_jobs j
         WHERE j.dedupe_key = 'apt:exp:' || a.appointment_id AND j.status = 'pending'
       )`,
  );
  for (const r of badProposed) {
    err('appointment_missing_expire_job', { appointment_id: String(r.appointment_id) });
  }
  const badAccepted = c.db.all<{ appointment_id: string }>(
    `SELECT a.appointment_id FROM appointments a
     WHERE a.status = 'accepted'
       AND NOT EXISTS (
         SELECT 1 FROM scheduled_jobs j
         WHERE j.dedupe_key = 'apt:settle:' || a.appointment_id AND j.status = 'pending'
       )`,
  );
  for (const r of badAccepted) {
    err('appointment_missing_settle_job', { appointment_id: String(r.appointment_id) });
  }
}

/** 安装邀约定时作业与到场/离场/启动恢复钩子（即使关开关也挂处理器，确保关开关后已立邀约可干净结清）。 */
export function installAppointments(c: CityService): void {
  c.jobHandlers.set('appointment_remind', (payload, _job, now) => {
    runAppointmentRemind(c, String(payload.appointmentId ?? ''), now);
  });
  c.jobHandlers.set('appointment_expire', (payload, _job, now) => {
    runAppointmentExpire(c, String(payload.appointmentId ?? ''), now);
  });
  c.jobHandlers.set('appointment_window_open', (payload, _job, now) => {
    runAppointmentWindowOpen(c, String(payload.appointmentId ?? ''), now);
  });
  c.jobHandlers.set('appointment_settle', (payload, _job, now) => {
    runAppointmentSettle(c, String(payload.appointmentId ?? ''), now);
  });

  // 抵达公开地点时立即检查该地点宽容窗内的 accepted 邀约
  c.hooks.arrivePlace.push((_residentId, placeId, at) => {
    checkAppointmentsFulfillmentAtPlace(c, placeId, at);
  });
  // 离开地点前补判一次：防止一方在窗内已和对方同场、但在开窗检查与离开之间的间隙离场导致误判 missed
  c.hooks.departPlace.push((residentId, placeId, _reason, at) => {
    checkAppointmentsFulfillmentAtPlace(c, placeId, at, residentId);
  });

  // 启动恢复时补齐所有未结邀约的定时作业（幂等 ON CONFLICT DO NOTHING）
  c.hooks.recover.push((now) => {
    if (!c.appointmentsSchemaReady) return;
    const proposed = c.db
      .all<Row>("SELECT * FROM appointments WHERE status = 'proposed'")
      .map(parseAppointmentRow);
    for (const apt of proposed) {
      c.schedule('appointment_expire', jobKeyExpire(apt.appointment_id), apt.scheduled_at, {
        appointmentId: apt.appointment_id,
      });
    }
    const accepted = c.db
      .all<Row>("SELECT * FROM appointments WHERE status = 'accepted'")
      .map(parseAppointmentRow);
    for (const apt of accepted) {
      if (apt.reminded_at === null) {
        const remindAt = Math.max(apt.accepted_at ?? apt.created_at, apt.scheduled_at - c.params.appointmentRemindBeforeMs);
        c.schedule('appointment_remind', jobKeyRemind(apt.appointment_id), remindAt, {
          appointmentId: apt.appointment_id,
        });
      }
      if (apt.window_start_at > now) {
        c.schedule('appointment_window_open', jobKeyWindowOpen(apt.appointment_id), apt.window_start_at, {
          appointmentId: apt.appointment_id,
        });
      }
      c.schedule('appointment_settle', jobKeySettle(apt.appointment_id), apt.window_end_at, {
        appointmentId: apt.appointment_id,
      });
    }
  });
}
