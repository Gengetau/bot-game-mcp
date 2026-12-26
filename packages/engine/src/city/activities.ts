/**
 * 晴空都 V2.3（AD-2 / §4.3）：持久活动引擎层。
 *
 * 职责：
 *  - 统一管理 activities / activity_usage 读写与进行中活动查询；
 *  - 活动期间忙碌守卫（仅放行 say / consume / read_item / inspect_item / travel / go_home / stop_activity / feedback）；
 *  - 活动发起 preflight / execute：单人最多 1 个进行中、茶屋牌桌在座禁发起、物品/费用/环境条件校验、
 *    单店 75% 离线活动容量上限保护、室友严查 ends_at <= effectiveVisitReturnSchedule.dueMs（leave_by_ms）；
 *  - 在场租约延长至 ends_at（配合五处续租 Math.max(present_until, now + presenceLeaseMs)）；
 *  - 专注态判定（只靠活动续租、未挂 world_wait/SSE 的外部/人类居民）；
 *  - 统一经 departPlace 钩子中断进行中活动（status = 'interrupted'，无产出、材料/费用不退）；
 *  - activity_finish 定时作业（优先级 1，进 MUST_COMPLETE_JOBS）：单事务结算，按 ends_at 挑文案，
 *    c.rng 抽小产出走 addPlain、同处同做重叠双方加句并记「遇到过」、本人视图持久提示，室友写入 bridge_outbox。
 */
import { advanceOnboarding } from './onboarding.js';
import { invalidateHome } from './home-watch.js';
import { chronicleFact } from './chronicle.js';
import { noteMicroEvent } from './micro-events.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localParts, nextDate } from '../core/time.js';
import {
  ICE_SCULPTURE_ID,
  findActivityDef,
  matchesActivityCond,
  pickActivityResultText,
  seasonFromMonth,
  timeOfDayFromHour,
  type ActivityDef,
  type ActivityEvalContext,
  type ActivityKind,
  type ActivityStatus,
} from './activity-catalog.js';
import { findCalendarActivityDef, findCalendarJobDef } from './calendar-catalog.js';
import { calendarActivityVisible, calendarExtraActivitiesAtPlace } from './calendar.js';
import {
  WAVE3_STAGE_B_LANDMARK_ACTIVITIES,
  WAVE3_STAGE_B_PLACES,
  findCapability,
  publicPlace,
  itemName,
  place,
  type Place,
} from './catalog.js';
import { formatKongbi, formatSignedKongbi } from './currency.js';
import { CityError, type CityErrorCode } from './errors.js';
import { activeResidenceOf } from './housing.js';
import { addInboxItem } from './inbox.js';
import { findJobDef, pickJobResultText } from './job-catalog.js';
import { findRecipeDef } from './recipe-catalog.js';
import { grantCraftOutputs } from './craft.js';
import { JOBS, SHOPS, addPlain, heldItems, ledger, purseOf, wallet } from './ledger.js';
import { pickPlaceAtmosphere, weatherKindFromSnapshot } from './place-atmosphere.js';
import { sanitizeSingleLineText } from './text-view.js';
import { areHouseTracesEnabled } from './traces.js';
import { OWNER_PROVIDER, wave3StageBOpenFor, type CityResident, type CityService } from './service.js';
import { noteBuffCompletion, noteSoakComplete, resetBuffCompletion, useBuffHint } from './buffs.js';
import { nextPlaceOpenMs, nextRainClearMs, placeOpen, runningTrip, spendable } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import {
  effectiveVisitReturnSchedule,
  noteActivityEncounter,
  outboxActivityFinish,
  outboxPurchase,
  visitById,
  type VisitRow,
} from './visits.js';
import { visitFundingOf } from './wallet-migration.js';
import { weatherOf } from './weather.js';

export interface ActivityRow {
  activity_id: string;
  resident_id: string;
  place_id: string;
  kind: ActivityKind;
  def_id: string;
  visit_id: string | null;
  started_at: number;
  ends_at: number;
  finished_at: number | null;
  status: ActivityStatus;
  input_json: string;
  result_json: string | null;
  notice_pending: number;
}

export interface ActivityYieldResult {
  item_id: string;
  type: string;
  name: string;
  qty: number;
}

export interface ActivityResultPayload {
  name: string;
  minutes: number;
  text: string;
  yields: ActivityYieldResult[];
  together_with: string[];
  earned_yen: number;
}

export interface ActivityPreflightIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  data?: Record<string, unknown>;
}

export interface RunningActivityView {
  activity_id: string;
  def_id: string;
  kind: ActivityKind;
  name: string;
  place_id: string;
  started_at_ms: number;
  ends_at_ms: number;
}

export interface ActivityNoticeView {
  activity_id: string;
  def_id: string;
  name: string;
  place_id: string;
  finished_at_ms: number;
  text: string;
  yields?: ActivityYieldResult[];
  together_with?: string[];
  earned_yen?: number;
}

export interface PlaceActivitySummary {
  id: string;
  name: string;
  minutes: number;
  minutes_range?: readonly [number, number];
  cost_yen?: number;
  needs_item?: string;
}

export interface FocusPersonOverlay {
  status: 'focused';
  activity_name: string;
  focus_label?: string;
}

/** V2.3（§4.3）：熟客事实投影（仅给来访次数与首次来访时刻两个数，不打分、不设等级）。 */
export interface PlaceFamiliarityView {
  visits: number;
  first_visit_at_ms: number;
}

/** 持久活动进行期间仍放行的动作：说话、吃喝、看书、看物品，以及离场/结束活动/反馈；其余一律返回 busy。 */
export const ACTIVITIES_ALLOWED_WHILE_BUSY: ReadonlySet<string> = new Set([
  'say',
  'consume',
  'read_item',
  'inspect_item',
  'travel',
  'go_home',
  'stop_activity',
  'feedback',
  'file_report',
  'appeal_case',
  'propose_civic',
  'vote_civic',
  'micro_choose',
  'host_salon',
  'join_salon',
  'leave_salon',
  'bind_booklet',
  'propose_meet',
  'accept_meet',
  'decline_meet',
  'cancel_meet',
]);

/** 单店离线/专注态活动最多占容量的 75%，为实时到访者保留至少 25% 名额。 */
export const OFFLINE_ACTIVITY_CAPACITY_RATIO = 0.75;

function parseActivityRow(row: Row): ActivityRow {
  return {
    activity_id: String(row.activity_id),
    resident_id: String(row.resident_id),
    place_id: String(row.place_id),
    kind: String(row.kind) as ActivityKind,
    def_id: String(row.def_id),
    visit_id: row.visit_id === null || row.visit_id === undefined ? null : String(row.visit_id),
    started_at: Number(row.started_at),
    ends_at: Number(row.ends_at),
    finished_at: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
    status: String(row.status) as ActivityStatus,
    input_json: String(row.input_json ?? '{}'),
    result_json: row.result_json === null || row.result_json === undefined ? null : String(row.result_json),
    notice_pending: Number(row.notice_pending ?? 0),
  };
}

const stageBActivityIds = new Set([
  ...[...WAVE3_STAGE_B_LANDMARK_ACTIVITIES.values()].flat(),
  ...WAVE3_STAGE_B_PLACES.flatMap((p) => findCapability(p, 'activities')?.ids ?? []),
]);

/** 查找常驻或日历专属持久活动定义。 */
export function resolveActivityDef(id: string): ActivityDef | undefined {
  return findActivityDef(id) ?? findCalendarActivityDef(id);
}

/**
 * The activities a place offers: those mounted by its `activities` capability, plus calendar extras running now.
 * With `c`, leaves out what belongs to another season or is switched off, so a summer view spends no bytes on it.
 */
export function activitiesAtPlace(
  p: Place | undefined, c?: CityService, at?: number, viewer?: Pick<CityResident, 'origin'>,
): ActivityDef[] {
  if (c && (p?.wave3StageA || p?.wave3StageB)) p = publicPlace(p.id, c.publicPlaceFilter(viewer));
  const out: ActivityDef[] = [];
  const seen = new Set<string>();
  const cap = findCapability(p, 'activities');
  const season = c && seasonFromMonth(Number(localParts(c.params.timezone, at ?? c.now()).date.slice(5, 7)));
  if (cap) {
    for (const id of cap.ids) {
      const def = findActivityDef(id);
      if (season && def?.when?.season && !def.when.season.includes(season)) continue;
      if (c && id === ICE_SCULPTURE_ID && !c.iceSculptureEnabled) continue;
      if (def && !seen.has(def.id)) {
        seen.add(def.id);
        out.push(def);
      }
    }
  }
  if (p && c && c.calendarEffective && (!p.wave3StageB || c.activitiesEffective)) {
    for (const def of calendarExtraActivitiesAtPlace(c, p.id, at ?? c.now(), viewer)) {
      if (!seen.has(def.id)) {
        seen.add(def.id);
        out.push(def);
      }
    }
  }
  return out;
}

/** 投影某个地点可供发起的 V2.3 持久活动列表（给 sceneView.activities 用）。 */
export function projectPlaceActivities(
  p: Place | undefined, c?: CityService, at?: number, viewer?: Pick<CityResident, 'origin'>,
): PlaceActivitySummary[] {
  return activitiesAtPlace(p, c, at, viewer).map((def) => ({
    id: def.id,
    name: def.name,
    minutes: def.minutes,
    ...(def.minutesRange ? { minutes_range: def.minutesRange } : {}),
    ...(def.costYen !== undefined && def.costYen > 0 ? { cost_yen: def.costYen } : {}),
    ...(def.needsItem ? { needs_item: def.needsItem } : {}),
  }));
}

/** A finished ice sculpture stands where it was made for this long. */
const ICE_SCULPTURE_STANDS_MS = 24 * 3_600_000;

/**
 * The makers of the ice sculptures still standing at a place, newest first (at most three), as a field for the scene
 * view: `{}` when there are none. Read from the last day's finished activities, so nothing extra is stored or cleaned up.
 * Names are player text (`untrusted`). A housemate's name shows only where housemates may leave traces at all.
 */
export function iceSculpturesHere(
  c: CityService, placeId: string, at: number,
): { ice_sculptures?: { by: string[]; untrusted: true } } {
  if (!c.activitiesEffective || !c.iceSculptureEnabled) return {};
  if (!findCapability(place(placeId), 'activities')?.ids.includes(ICE_SCULPTURE_ID)) return {};
  const by = c.db.all<{ resident_id: string }>(
    `SELECT resident_id FROM activities WHERE place_id = ? AND def_id = ? AND status = 'completed' AND finished_at > ?
     GROUP BY resident_id ORDER BY MAX(finished_at) DESC, resident_id LIMIT 10`,
    placeId, ICE_SCULPTURE_ID, at - ICE_SCULPTURE_STANDS_MS,
  ).flatMap(({ resident_id: id }) => {
    const r = c.resident(id);
    if (!r || r.status === 'suspended' || r.status === 'banned' || (r.origin === 'house' && !areHouseTracesEnabled(c))) return [];
    return [sanitizeSingleLineText(r.name)];
  }).slice(0, 3);
  return by.length > 0 ? { ice_sculptures: { by, untrusted: true } } : {};
}

/**
 * V2.3（§4.3）：记录居民到访公开地点的客观事实（复用 schema v13 的 place_visits 表）。
 *  - 受 city.activities.enabled 双控开关门控（关开关零写库）；
 *  - 跳过隐藏地点（小屋门口、私有住处、私密包间）与主人桥接身份；
 *  - 乱序补跑时以 MIN/MAX 保持 first_visit_at <= last_visit_at。
 */
export function recordPlaceVisit(c: CityService, residentId: string, placeId: string, at: number): boolean {
  const p = place(placeId);
  if (!p || p.hidden) return false;
  const r = c.resident(residentId);
  if (!r) return false;
  const principal = c.db.get<{ provider: string }>('SELECT provider FROM principals WHERE principal_id = ?', r.principal_id);
  if (principal?.provider === OWNER_PROVIDER) return false;
  // 编年史统计真实到访，与是否开启 V2.3 熟客和活动无关。
  chronicleFact(c, at, 'place', placeId);
  if (!c.activitiesEffective) return false;
  c.db.run(
    `INSERT INTO place_visits(resident_id, place_id, visit_count, first_visit_at, last_visit_at)
     VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(resident_id, place_id) DO UPDATE SET
       visit_count = place_visits.visit_count + 1,
       first_visit_at = MIN(place_visits.first_visit_at, excluded.first_visit_at),
       last_visit_at = MAX(place_visits.last_visit_at, excluded.last_visit_at)`,
    residentId,
    placeId,
    at,
    at,
  );
  return true;
}

/** V2.3（§4.3）：只读查询居民在某地点的到访次数与首次来访时刻（视图专用，绝不写库）。 */
export function placeFamiliarity(c: CityService, residentId: string, placeId: string): PlaceFamiliarityView | null {
  if (!c.activitiesEffective) return null;
  const row = c.db.get<{ visit_count: number; first_visit_at: number } & Row>(
    'SELECT visit_count, first_visit_at FROM place_visits WHERE resident_id = ? AND place_id = ?',
    residentId,
    placeId,
  );
  if (!row || Number(row.visit_count) <= 0) return null;
  return {
    visits: Number(row.visit_count),
    first_visit_at_ms: Number(row.first_visit_at),
  };
}

/** V2.3（§4.3）：按地点时段与当前天气确定性投影一句现场描写（<= 60 字，只读不消耗 c.rng）。 */
export function projectPlaceAtmosphere(c: CityService, p: Place, at: number): string | undefined {
  if (!c.activitiesEffective || p.hidden) return undefined;
  const lp = localParts(c.params.timezone, at);
  const wx = weatherOf(c, p.area);
  const breezy = wx?.breeze_level === 'breezy' || wx?.breeze_level === 'gusty';
  return pickPlaceAtmosphere(p.id, {
    timeOfDay: timeOfDayFromHour(lp.hour),
    weather: weatherKindFromSnapshot(wx),
    rain: Boolean(wx?.rain),
    breezy,
  });
}

/** 根据活动、打工或制作配方编号解析可读名称（同时兼容 do / salon / job / craft / 日历临时活动与岗位）。 */
export function activityOrJobName(defId: string): string {
  return (
    findActivityDef(defId)?.name ??
    findCalendarActivityDef(defId)?.name ??
    findJobDef(defId)?.name ??
    findCalendarJobDef(defId)?.name ??
    findRecipeDef(defId)?.name ??
    defId
  );
}

/** 查询居民当前进行中的持久活动（兼容降级库：表不存在直接返回 undefined）。 */
export function runningActivity(c: CityService, residentId: string): ActivityRow | undefined {
  if (!c.activitiesSchemaReady) return undefined;
  const row = c.db.get<Row>("SELECT * FROM activities WHERE resident_id = ? AND status = 'running'", residentId);
  return row ? parseActivityRow(row) : undefined;
}

/**
 * 专注态判定（AD-2）：
 *  - 持久活动、打工或制作开关生效时成立；
 *  - 非小屋室友（外部/人类居民）正在进行活动、打工或制作，且当前没有挂 world_wait / SSE 实时监听，
 *    视为「专注某事中（未必立刻回话）」。
 */
export function isFocusedActivityResident(c: CityService, r: CityResident): boolean {
  if (!c.activitiesEffective && !c.jobsEffective && !c.craftEffective) return false;
  if (r.origin === 'house') return false;
  if (r.in_city !== 1 || r.trip_id !== null) return false;
  if (c.hasRealtimeWaiter(r.resident_id)) return false;
  const act = runningActivity(c, r.resident_id);
  if (!act) return false;
  if (act.kind === 'job') return c.jobsEffective;
  if (act.kind === 'craft') return c.craftEffective;
  return c.activitiesEffective;
}

/** 现场视图（here.people）里为专注态同行者附带的标签。 */
export function projectFocusForScenePerson(
  c: CityService, r: CityResident, compact = false, viewer?: Pick<CityResident, 'origin'>,
): FocusPersonOverlay | null {
  if (
    (!c.activitiesEffective && !c.jobsEffective && !c.craftEffective) ||
    r.origin === 'house' ||
    r.in_city !== 1 ||
    r.trip_id !== null
  ) {
    return null;
  }
  if (c.hasRealtimeWaiter(r.resident_id)) return null;
  const act = runningActivity(c, r.resident_id);
  if (!act) return null;
  if (stageBActivityIds.has(act.def_id) && !wave3StageBOpenFor(c, viewer)) return null;
  if (!calendarActivityVisible(c, act.def_id, viewer, act.place_id)) return null;
  if (act.kind === 'job' ? !c.jobsEffective : act.kind === 'craft' ? !c.craftEffective : !c.activitiesEffective) {
    return null;
  }
  return {
    status: 'focused',
    activity_name: activityOrJobName(act.def_id),
    ...(compact ? {} : { focus_label: '专注某事中（未必立刻回话）' }),
  };
}

/** 单店允许同时进行的离线/专注活动人数上限（私有住处不限）。 */
export function offlineActivityCapForPlace(p: Place): number | null {
  if (p.homeSpec) return null;
  return Math.floor(p.capacity * OFFLINE_ACTIVITY_CAPACITY_RATIO);
}

/** 统计某地点当前正在进行活动且未挂实时监听的离线/专注居民人数。 */
export function offlineActivityCountAt(c: CityService, placeId: string): number {
  if (!c.activitiesSchemaReady) return 0;
  const rows = c.db.all<{ resident_id: string } & Row>(
    `SELECT a.resident_id
     FROM activities a
     JOIN residents r ON r.resident_id = a.resident_id
     WHERE a.place_id = ?
       AND a.status = 'running'
       AND r.in_city = 1
       AND r.trip_id IS NULL
       AND r.origin <> 'house'`,
    placeId,
  );
  let count = 0;
  for (const row of rows) {
    if (!c.hasRealtimeWaiter(String(row.resident_id))) count += 1;
  }
  return count;
}

/** 构造某时刻某地点的活动求值切面（停机补跑结算时必须传入 activity.ends_at，绝不传 c.now()）。 */
export function buildActivityEvalContext(c: CityService, p: Place, evalAt: number): ActivityEvalContext {
  const lp = localParts(c.params.timezone, evalAt);
  const month = Number(lp.date.slice(5, 7));
  const wx = weatherOf(c, p.area);
  const breezy = wx?.breeze_level === 'breezy' || wx?.breeze_level === 'gusty';
  const hasActiveTable =
    c.db.scalar(
      "SELECT COUNT(*) FROM venue_tables WHERE place_id = ? AND status IN ('forming', 'running')",
      p.id,
    ) > 0;
  return {
    timeOfDay: timeOfDayFromHour(lp.hour),
    season: seasonFromMonth(month),
    rain: Boolean(wx?.rain),
    breezy,
    hasActiveTable,
    ...(p.homeSpec ? { windowView: p.homeSpec.windowView } : {}),
  };
}

/** 投影本人视图里的进行中活动状态（开关关闭时返回 null；仅开 UGC / 打工 / 制作时各自透出对应活动）。 */
export function projectRunningActivityForSelf(c: CityService, residentId: string): RunningActivityView | null {
  if (!c.activitiesEffective && !c.ugcEffective && !c.jobsEffective && !c.craftEffective) return null;
  const act = runningActivity(c, residentId);
  if (!act || !calendarActivityVisible(c, act.def_id, c.resident(residentId), act.place_id)) return null;
  if (act.kind === 'job') {
    if (!c.jobsEffective) return null;
  } else if (act.kind === 'craft') {
    if (!c.craftEffective) return null;
  } else if (act.def_id.startsWith('salon:')) {
    if (!c.activitiesEffective && !c.ugcEffective) return null;
  } else if (!c.activitiesEffective) {
    return null;
  }
  return {
    activity_id: act.activity_id,
    def_id: act.def_id,
    kind: act.kind,
    name: activityOrJobName(act.def_id),
    place_id: act.place_id,
    started_at_ms: act.started_at,
    ends_at_ms: act.ends_at,
  };
}

/** 投影本人视图里的最新已完成活动/打工/制作持久提示。 */
export function latestPendingActivityNotice(c: CityService, residentId: string): ActivityNoticeView | null {
  if (!c.activitiesEffective && !c.ugcEffective && !c.jobsEffective && !c.craftEffective) return null;
  const row = c.db.get<Row>(
    `SELECT * FROM activities
     WHERE resident_id = ? AND status = 'completed' AND notice_pending = 1
     ORDER BY finished_at DESC, started_at DESC
     LIMIT 1`,
    residentId,
  );
  if (!row) return null;
  const act = parseActivityRow(row);
  if ((stageBActivityIds.has(act.def_id) || place(act.place_id)?.wave3StageB) &&
      !wave3StageBOpenFor(c, c.resident(residentId))) return null;
  if (act.kind === 'job') {
    if (!c.jobsEffective) return null;
  } else if (act.kind === 'craft') {
    if (!c.craftEffective) return null;
  } else if (act.def_id.startsWith('salon:')) {
    if (!c.activitiesEffective && !c.ugcEffective) return null;
  } else if (!c.activitiesEffective) {
    return null;
  }
  const res = parseJson<Partial<ActivityResultPayload>>(act.result_json ?? '{}', {});
  const yields = Array.isArray(res.yields) ? res.yields : [];
  const togetherWith = Array.isArray(res.together_with) ? res.together_with : [];
  const earnedYen = typeof res.earned_yen === 'number' && res.earned_yen > 0 ? res.earned_yen : 0;
  return {
    activity_id: act.activity_id,
    def_id: act.def_id,
    name: typeof res.name === 'string' && res.name ? res.name : activityOrJobName(act.def_id),
    place_id: act.place_id,
    finished_at_ms: act.finished_at ?? act.ends_at,
    text: typeof res.text === 'string' ? res.text : '',
    ...(yields.length > 0 ? { yields } : {}),
    ...(togetherWith.length > 0 ? { together_with: togetherWith } : {}),
    ...(earnedYen > 0 ? { earned_yen: earnedYen } : {}),
  };
}

/** 校验并解析活动时长（固定时长活动不可篡改，区间活动必须在 [min, max] 内）。 */
export function resolveActivityMinutes(
  def: ActivityDef,
  rawMinutes: unknown,
): { ok: true; minutes: number } | { ok: false; issue: ActivityPreflightIssue } {
  if (rawMinutes === undefined || rawMinutes === null) {
    return { ok: true, minutes: def.minutes };
  }
  if (typeof rawMinutes !== 'number' || !Number.isInteger(rawMinutes)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_duration',
        say: 'minutes 必须是整数分钟。',
      },
    };
  }
  if (def.minutesRange) {
    const [min, max] = def.minutesRange;
    if (rawMinutes < min || rawMinutes > max) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_duration',
          say: `「${def.name}」的时长需在 ${min} 到 ${max} 分钟之间。`,
          data: { min_minutes: min, max_minutes: max },
        },
      };
    }
    return { ok: true, minutes: rawMinutes };
  }
  if (rawMinutes !== def.minutes) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_duration',
        say: `「${def.name}」的时长固定为 ${def.minutes} 分钟（可省略 minutes）。`,
        data: { minutes: def.minutes },
      },
    };
  }
  return { ok: true, minutes: def.minutes };
}

/**
 * V2.3 持久活动（do）只读预检：视图与动作处理器严格共用同一段逻辑（AD-1 不变量 1）。
 *  - input 未提供时执行第一层动作级门槛（在城、不在途、未在进行活动、未在茶屋牌桌入座、地点挂有 activities 能力、营业与雨天开放、单店离线容量未满）；
 *  - input 提供时再逐项校验具体活动存在、属于本处、时长、环境条件、物品、费用与室友 leave_by_ms 护栏。
 */
export function preflightPersistentDo(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input?: { activity?: string; rawMinutes?: unknown },
): ActivityPreflightIssue | null {
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (who.trip_id || !who.place_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到了再说。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const active = runningActivity(c, who.resident_id);
  if (active) {
    const activeName = activityOrJobName(active.def_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'busy',
      say: `你正在「${activeName}」（预计 ${c.clock(active.ends_at)} 结束），同一时间只能做一件事。`,
      until_ms: active.ends_at,
      data: { activity_id: active.activity_id, def_id: active.def_id, ends_at_ms: active.ends_at },
    };
  }
  // AD-2：已在茶屋牌桌入座（forming / running）时不能发起活动，避免回合出牌被 busy 锁死
  const seat = getActiveVenueSeat(c, who.resident_id);
  if (seat) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'already_seated',
      say: '你已经在桌游茶屋的牌桌上入座了，先离开或打完这一局再发起活动。',
      data: { table_id: seat.table_id, status: seat.status },
    };
  }

  const p = place(who.place_id);
  if (!input) {
    if (
      !p ||
      (p.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
      (p.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
      (p.wave1EastFlowerJazz && !c.jobsEffective) ||
      (p.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
      (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective)
    ) {
      return { code: 'PRECONDITION_FAILED', reason: 'activity_not_available', say: '当前位置没有可做的活动。' };
    }
    // 私有住处仅住户本人可用
    if (p.homeSpec) {
      const owned = activeResidenceOf(c, who.resident_id);
      if (!owned || owned.home_id !== p.id) {
        return { code: 'PRECONDITION_FAILED', reason: 'activity_not_available', say: '这里不是你的住处，不能发起居家活动。' };
      }
    }
    const availActs = activitiesAtPlace(p, c, at, who);
    if (availActs.length === 0) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'activity_not_available',
        say: `在${p.name}没有可做的持久活动。`,
        data: { place: p.id },
      };
    }
    const open = placeOpen(c, p, at, who);
    if (!open.open) {
      const until = open.why === 'closed_rain' ? nextRainClearMs(c, p.area, at) : nextPlaceOpenMs(c, p, at);
      return {
        code: 'PRECONDITION_FAILED',
        reason: open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
        say: open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
        ...(until !== undefined ? { until_ms: until } : {}),
      };
    }
    // AD-2：单店容量紧张时，离线/专注态活动最多占 75% 名额，给实时到访者留空位
    if (who.origin !== 'house' && !c.hasRealtimeWaiter(who.resident_id)) {
      const capLimit = offlineActivityCapForPlace(p);
      if (capLimit !== null) {
        const offlineNow = offlineActivityCountAt(c, p.id);
        if (offlineNow >= capLimit) {
          return {
            code: 'PRECONDITION_FAILED',
            reason: 'activity_capacity_full',
            say: `${p.name}里正在专注活动的人较多（已达离线活动上限 ${capLimit}/${p.capacity}），请稍后再试或保持 world_wait 在线。`,
            data: { place: p.id, offline_activities: offlineNow, offline_cap: capLimit, capacity: p.capacity },
          };
        }
      }
    }
    return null;
  }

  // 带具名输入时先做参数合法性校验（BAD_REQUEST 优先于地点前置条件，与 V2.0b 桥上 do 保持一致）
  const actId = (input.activity ?? '').trim();
  const def = actId && (!stageBActivityIds.has(actId) || wave3StageBOpenFor(c, who))
    ? resolveActivityDef(actId) : undefined;
  if (!def || !calendarActivityVisible(c, def.id, who)) {
    return { code: 'BAD_REQUEST', reason: 'unknown_activity', say: '不认识这个活动。' };
  }
  const dur = resolveActivityMinutes(def, input.rawMinutes);
  if (!dur.ok) return dur.issue;
  const minutes = dur.minutes;

  if (
    !p ||
    (p.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
    (p.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
    (p.wave1EastFlowerJazz && !c.jobsEffective) ||
    (p.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
    (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective)
  ) {
    return { code: 'PRECONDITION_FAILED', reason: 'activity_not_available', say: '当前位置没有可做的活动。' };
  }
  if (p.homeSpec) {
    const owned = activeResidenceOf(c, who.resident_id);
    if (!owned || owned.home_id !== p.id) {
      return { code: 'PRECONDITION_FAILED', reason: 'activity_not_available', say: '这里不是你的住处，不能发起居家活动。' };
    }
  }
  const availActs = activitiesAtPlace(p, c, at, who);
  if (!availActs.some((x) => x.id === def.id)) {
    const inSeason = matchesActivityCond({ season: def.when?.season ?? [] }, buildActivityEvalContext(c, p, at));
    if (!inSeason && findCapability(p, 'activities')?.ids.includes(def.id)) {
      const names = { spring: '春天', summer: '夏天', autumn: '秋天', winter: '冬天' };
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'activity_condition_not_met',
        say: `「${def.name}」只有${def.when!.season!.map((s) => names[s]).join('、')}能做。`,
        data: { activity: def.id },
      };
    }
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'activity_not_available',
      say: `在${p.name}不能做「${def.name}」。`,
      data: { place: p.id, activity: def.id },
    };
  }
  const open = placeOpen(c, p, at, who);
  if (!open.open) {
    const until = open.why === 'closed_rain' ? nextRainClearMs(c, p.area, at) : nextPlaceOpenMs(c, p, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
      say: open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
      ...(until !== undefined ? { until_ms: until } : {}),
    };
  }
  if (who.origin !== 'house' && !c.hasRealtimeWaiter(who.resident_id)) {
    const capLimit = offlineActivityCapForPlace(p);
    if (capLimit !== null) {
      const offlineNow = offlineActivityCountAt(c, p.id);
      if (offlineNow >= capLimit) {
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'activity_capacity_full',
          say: `${p.name}里正在专注活动的人较多（已达离线活动上限 ${capLimit}/${p.capacity}），请稍后再试或保持 world_wait 在线。`,
          data: { place: p.id, offline_activities: offlineNow, offline_cap: capLimit, capacity: p.capacity },
        };
      }
    }
  }

  // 环境前置条件（例如河岸活动要求不下雨）
  if (def.when) {
    const ctx = buildActivityEvalContext(c, p, at);
    if (!matchesActivityCond(def.when, ctx)) {
      const rainBlocked = def.when.rain === false && ctx.rain;
      const until = rainBlocked ? nextRainClearMs(c, p.area, at) : undefined;
      return {
        code: 'PRECONDITION_FAILED',
        reason: rainBlocked ? 'place_closed_rain' : 'activity_condition_not_met',
        say: rainBlocked ? `现在正在下雨，不适合做「${def.name}」。` : `现在不满足「${def.name}」的进行条件。`,
        ...(until !== undefined ? { until_ms: until } : {}),
        data: { activity: def.id },
      };
    }
  }

  // 物品前置条件（如喫茶「灯」读书要带文库本）
  if (def.needsItem) {
    const has = heldItems(c, who.resident_id).some((i) => i.type === def.needsItem && i.quantity > 0);
    if (!has) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'missing_required_item',
        say: `做「${def.name}」需要先随身带着${itemName(def.needsItem)}。`,
        data: { activity: def.id, required_item: def.needsItem, required_item_name: itemName(def.needsItem) },
      };
    }
  }

  // 费用校验（走 spendable()，室友自动扣留回程车费；家用差事隔离访问禁止付费活动）
  const costYen = def.costYen ?? 0;
  if (costYen > 0) {
    if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_errand_spending_forbidden',
        say: '家用差事访问中禁止消费付费活动。',
      };
    }
    const can = spendable(c, who);
    if (can.yen < costYen) {
      if (wallet(c, who.resident_id).available >= costYen) {
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'return_fare_reserved',
          say: `花了就回不了家：做「${def.name}」要 ${formatKongbi(costYen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
          data: { price_yen: costYen, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen },
        };
      }
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'insufficient_funds',
        say: `钱不够：做「${def.name}」要 ${formatKongbi(costYen)}，你能花的只有 ${formatKongbi(can.yen)}。`,
        data: { price_yen: costYen, spendable_yen: can.yen },
      };
    }
  }

  // AD-2 室友护栏：严格检查 ends_at <= effectiveVisitReturnSchedule.dueMs（leave_by_ms，不是 return_by_ms）
  if (visit) {
    const endsAt = at + minutes * 60_000;
    const sched = effectiveVisitReturnSchedule(c, visit, p.id, at);
    if (endsAt > sched.dueMs) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'exceeds_leave_by',
        say: `来不及做完「${def.name}」：预计 ${c.clock(endsAt)} 才结束，但最晚 ${c.clock(sched.dueMs)} 就得动身回家。`,
        data: {
          activity: def.id,
          ends_at_ms: endsAt,
          leave_by_ms: sched.dueMs,
          return_by_ms: visit.return_by_ms,
          schedule_reason: sched.reason,
        },
      };
    }
  }

  return null;
}

/** 发起一项持久活动（须在 c.commit() 单事务内执行，且已通过 preflightPersistentDo）。 */
export function executePersistentDo(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input: { activity: string; rawMinutes?: unknown },
): Record<string, unknown> {
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const def = resolveActivityDef(input.activity)!;
  const dur = resolveActivityMinutes(def, input.rawMinutes);
  if (!dur.ok) {
    throw new CityError(dur.issue.code, dur.issue.say, dur.issue.reason, dur.issue.data);
  }
  const minutes = dur.minutes;
  const endsAt = at + minutes * 60_000;
  const activityId = c.id('act');
  const costYen = def.costYen ?? 0;

  if (costYen > 0) {
    if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
      throw new CityError('PRECONDITION_FAILED', '家用差事访问中禁止消费付费活动。', 'house_errand_spending_forbidden');
    }
    ledger(
      c,
      `activity:${activityId}:fee`,
      'activity_fee',
      def.name,
      [[purseOf(who.resident_id), -costYen], [SHOPS, costYen]],
      visit?.visit_id ?? null,
    );
    if (visit) {
      outboxPurchase(c, visit, at, {
        what: def.name,
        yen: -costYen,
        detail: { activity_id: activityId, def_id: def.id, place: placeId, minutes },
      });
    }
  }

  // 开始新活动时清除旧的已完成提示，避免视图长期堆积过时条目
  c.db.run('UPDATE activities SET notice_pending = 0 WHERE resident_id = ? AND notice_pending = 1', who.resident_id);

  const inputPayload = {
    minutes,
    ...(def.needsItem ? { needs_item: def.needsItem } : {}),
    ...(costYen > 0 ? { cost_yen: costYen } : {}),
  };
  c.db.run(
    `INSERT INTO activities(
       activity_id, resident_id, place_id, kind, def_id, visit_id,
       started_at, ends_at, finished_at, status, input_json, result_json, notice_pending
     ) VALUES (?,?,?,?,?,?,?,?,NULL,'running',?,NULL,0)`,
    activityId,
    who.resident_id,
    placeId,
    'do',
    def.id,
    visit?.visit_id ?? null,
    at,
    endsAt,
    JSON.stringify(inputPayload),
  );

  // AD-2：活动开始时把在场租约续到 ends_at（与五处续租的 Math.max 配合，不会在活动途中被截短）
  if (who.origin !== 'house') {
    const fresh = c.mustResident(who.resident_id);
    const leaseUntil = Math.max(fresh.present_until, endsAt, at + c.params.presenceLeaseMs);
    c.db.run('UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?', leaseUntil, at, who.resident_id);
    c.reschedule('presence_expire', `pres:${who.resident_id}`, leaseUntil, { residentId: who.resident_id });
  }

  // 排入优先级 1 的 activity_finish 定时作业
  c.schedule('activity_finish', `act:${activityId}`, endsAt, { activityId });
  if (p.homeSpec) invalidateHome(c, who.resident_id);

  c.emitTo(
    [who.resident_id],
    'activity_started',
    {
      activity_id: activityId,
      kind: 'do',
      def_id: def.id,
      name: def.name,
      place: placeId,
      place_name: p.name,
      minutes,
      started_at_ms: at,
      ends_at_ms: endsAt,
      ...(costYen > 0 ? { paid_yen: costYen } : {}),
    },
    at,
  );

  return {
    status: 'accepted',
    activity_id: activityId,
    kind: 'do',
    def_id: def.id,
    activity: def.id,
    name: def.name,
    place: placeId,
    minutes,
    started_at_ms: at,
    ends_at_ms: endsAt,
    paid_yen: costYen,
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

/**
 * 中断居民当前进行中的持久活动（由 stop_activity 或 departPlace 钩子统一调用）：
 * 标记 status = 'interrupted'、取消 activity_finish 作业，无产出且费用/材料不退。
 */
export function interruptRunningActivity(
  c: CityService,
  residentId: string,
  reason: string,
  at: number,
): ActivityRow | null {
  if (!c.activitiesSchemaReady) return null;
  const act = runningActivity(c, residentId);
  if (!act) return null;
  const visible = calendarActivityVisible(c, act.def_id, c.resident(residentId), act.place_id);
  const resJson = JSON.stringify({ interrupted: true, reason });
  c.db.run(
    "UPDATE activities SET status = 'interrupted', finished_at = ?, result_json = ?, notice_pending = 0 WHERE activity_id = ? AND status = 'running'",
    at,
    resJson,
    act.activity_id,
  );
  c.cancelJob(`act:${act.activity_id}`);
  if (place(act.place_id)?.homeSpec) invalidateHome(c, residentId);
  resetBuffCompletion(c, residentId);
  c.emitTo(
    [residentId],
    'activity_interrupted',
    {
      activity_id: act.activity_id,
      kind: act.kind,
      ...(visible ? { def_id: act.def_id, name: activityOrJobName(act.def_id), place: act.place_id } : {}),
      reason,
      interrupted_at_ms: at,
    },
    at,
  );
  return { ...act, status: 'interrupted', finished_at: at, result_json: resJson, notice_pending: 0 };
}

/** 主动中断当前活动（stop_activity）的只读 preflight。 */
export function preflightStopActivity(c: CityService, who: CityResident): ActivityPreflightIssue | null {
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!runningActivity(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'no_running_activity', say: '你现在没有正在进行的活动。' };
  }
  return null;
}

/** 主动中断当前活动（stop_activity）执行。 */
export function executeStopActivity(c: CityService, who: CityResident, at: number): Record<string, unknown> {
  const stopped = interruptRunningActivity(c, who.resident_id, 'stopped', at);
  if (!stopped) {
    throw new CityError('PRECONDITION_FAILED', '你现在没有正在进行的活动。', 'no_running_activity');
  }
  return {
    status: 'completed',
    activity_id: stopped.activity_id,
    def_id: stopped.def_id,
    name: activityOrJobName(stopped.def_id),
    place: stopped.place_id,
    interrupted: true,
    reason: 'stopped',
  };
}

/**
 * activity_finish 定时作业结算（单事务内执行，由 runDue() 包裹 commit）：
 *  - 停机重启补跑时严格按 activity.ends_at（而非 c.now()）计算时段与季节文案；
 *  - do 活动不发钱，小物品走 addPlain；V2.5 打工（kind='job'）由 sys:jobs 按原因键 work:<activity_id> 统一走 ledger() 发薪；
 *  - 同处同做且时间段有重叠的居民双方结果各多一句 together.text 并记一次「遇到过」；
 *  - 写 activity_finish 事件、在本人视图留一行持久提示（notice_pending = 1），并写本人收件箱 activity_result；
 *  - 室友同步写 bridge_outbox（绑 visit_id，绝不泄露他人 resident_id）。
 */
export function settleActivityFinish(c: CityService, activityId: string): void {
  if (!c.activitiesSchemaReady) return;
  const raw = c.db.get<Row>('SELECT * FROM activities WHERE activity_id = ?', activityId);
  if (!raw) return;
  const row = parseActivityRow(raw);
  if (row.status !== 'running') return;

  const who = c.resident(row.resident_id);
  const p = place(row.place_id);
  if (p?.homeSpec) invalidateHome(c, row.resident_id);
  const isJob = row.kind === 'job';
  const isCraft = row.kind === 'craft';
  const jobDef = isJob ? (findJobDef(row.def_id) ?? findCalendarJobDef(row.def_id)) : undefined;
  const recipeDef = isCraft ? findRecipeDef(row.def_id) : undefined;
  const actDef = isJob || isCraft ? undefined : resolveActivityDef(row.def_id);
  const placeDisabled =
    !calendarActivityVisible(c, row.def_id, who, row.place_id) ||
    ((p?.wave3StageB || stageBActivityIds.has(row.def_id)) && !wave3StageBOpenFor(c, who)) ||
    (p?.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
    (p?.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
    (p?.wave1EastFlowerJazz && !c.jobsEffective) ||
    (p?.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
    (p?.wave1RyokobouGallery && !c.ryokobouGalleryEffective);
  if (!who || !p || (isJob ? !jobDef : isCraft ? !recipeDef : !actDef) || placeDisabled) {
    c.db.run(
      "UPDATE activities SET status = 'interrupted', finished_at = ?, result_json = ? WHERE activity_id = ?",
      row.ends_at,
      JSON.stringify({ interrupted: true, reason: placeDisabled ? 'place_disabled' : 'missing_ref' }),
      row.activity_id,
    );
    return;
  }

  // 防御性校验：室友打工若在极罕见情况下访问已结束或属家用差事，不入账，直接按 interrupted 收口
  const houseVisit = who.origin === 'house' && row.visit_id ? visitById(c, row.visit_id) : undefined;
  if (isJob && who.origin === 'house') {
    const fb = houseVisit ? visitFundingOf(c, houseVisit) : undefined;
    if (
      !houseVisit ||
      (houseVisit.state !== 'active' && houseVisit.state !== 'returning') ||
      fb?.funding_mode === 'bridge_house_errand' ||
      fb?.payer === 'house'
    ) {
      c.db.run(
        "UPDATE activities SET status = 'interrupted', finished_at = ?, result_json = ? WHERE activity_id = ?",
        row.ends_at,
        JSON.stringify({ interrupted: true, reason: 'visit_closed' }),
        row.activity_id,
      );
      return;
    }
  }

  const defName = isJob ? jobDef!.name : isCraft ? recipeDef!.name : actDef!.name;
  const togetherText = isJob ? jobDef!.together?.text : isCraft ? recipeDef!.togetherText : actDef!.together?.text;

  // 停机补跑按原定结束时刻 ends_at 取时段/季节文案
  const evalAt = row.ends_at;
  const evalCtx = buildActivityEvalContext(c, p, evalAt);
  let text = isJob
    ? pickJobResultText(jobDef!, evalCtx, c.rng)
    : isCraft
      ? recipeDef!.resultText
      : pickActivityResultText(actDef!, evalCtx, c.rng);

  // 同处同做且时间有重叠（started_at < row.ends_at AND ends_at > row.started_at）
  const overlapRows = c.db.all<{ resident_id: string } & Row>(
    `SELECT DISTINCT resident_id
     FROM activities
     WHERE place_id = ?
       AND def_id = ?
       AND resident_id <> ?
       AND status IN ('running', 'completed')
       AND started_at < ?
       AND ends_at > ?
     ORDER BY started_at ASC, resident_id ASC`,
    row.place_id,
    row.def_id,
    row.resident_id,
    row.ends_at,
    row.started_at,
  );
  const peers: CityResident[] = [];
  for (const orow of overlapRows) {
    const peer = c.resident(String(orow.resident_id));
    if (peer) peers.push(peer);
  }
  if (peers.length > 0 && togetherText) {
    text = `${text} ${togetherText}`;
  }

  // 制作产出（fate='crafted'）或日常活动掉落（addPlain，仅非打工活动）
  const yields: ActivityYieldResult[] = [];
  if (isCraft && recipeDef) {
    yields.push(...grantCraftOutputs(c, row, who, recipeDef, p, evalAt));
  } else if (!isJob && actDef!.yields && actDef!.yields.length > 0) {
    for (const y of actDef!.yields) {
      if (c.rng.int(10_000) < Math.round(y.chance * 10_000)) {
        const itemId = addPlain(c, who.resident_id, y.type, 1, row.visit_id, 'acquired', `activity:${actDef!.id}`);
        yields.push({ item_id: itemId, type: y.type, name: itemName(y.type), qty: 1 });
      }
    }
  }

  // V2.5 打工（kind='job'）统一由 sys:jobs 按原因键 work:<activity_id> 记复式账发薪
  let earnedYen = 0;
  if (isJob && jobDef!.wageYen > 0) {
    earnedYen = jobDef!.wageYen;
    ledger(
      c,
      `work:${row.activity_id}`,
      'work',
      jobDef!.name,
      [
        [JOBS, -earnedYen],
        [purseOf(who.resident_id), earnedYen],
      ],
      row.visit_id,
    );
  }

  const parsedInput = parseJson<{ minutes?: number }>(row.input_json, {});
  const minutes =
    typeof parsedInput.minutes === 'number' && Number.isInteger(parsedInput.minutes) && parsedInput.minutes > 0
      ? parsedInput.minutes
      : Math.max(1, Math.round((row.ends_at - row.started_at) / 60_000));

  const togetherNames = peers.map((peer) => peer.name);
  const resultPayload: ActivityResultPayload = {
    name: defName,
    minutes,
    text,
    yields,
    together_with: togetherNames,
    earned_yen: earnedYen,
  };

  // 只保留最新一条持久提示，避免视图被旧记录占据
  c.db.run(
    'UPDATE activities SET notice_pending = 0 WHERE resident_id = ? AND notice_pending = 1 AND activity_id <> ?',
    who.resident_id,
    row.activity_id,
  );
  c.db.run(
    "UPDATE activities SET status = 'completed', finished_at = ?, result_json = ?, notice_pending = 1 WHERE activity_id = ?",
    evalAt,
    JSON.stringify(resultPayload),
    row.activity_id,
  );

  if (isJob) advanceOnboarding(c, who, evalAt);

  // 手作先领取既有状态的提示，完成本身随后才计入下一轮灵感。
  if (row.kind === 'craft') useBuffHint(c, who.resident_id, evalAt);
  if (row.def_id === 'hiyoriyu:soak') noteSoakComplete(c, who.resident_id, evalAt);
  noteBuffCompletion(c, who.resident_id, evalAt);
  noteMicroEvent(c, who.resident_id, `activity:${row.activity_id}`, 'activity');

  // 记录当日次数：打工按 04:00 业务日切日，其余活动按自然日
  let bizDate = c.today(evalAt);
  if (isJob) {
    const lp = localParts(c.params.timezone, row.started_at);
    bizDate = lp.hour < c.params.jobDayResetHour ? nextDate(lp.date, -1) : lp.date;
  }
  c.db.run(
    `INSERT INTO activity_usage(resident_id, business_date, kind, def_id, count)
     VALUES (?,?,?,?,1)
     ON CONFLICT(resident_id, business_date, kind, def_id) DO UPDATE SET count = count + 1`,
    who.resident_id,
    bizDate,
    row.kind,
    row.def_id,
  );

  c.emitTo(
    [who.resident_id],
    'activity_finish',
    {
      activity_id: row.activity_id,
      kind: row.kind,
      def_id: row.def_id,
      name: defName,
      place: row.place_id,
      place_name: p.name,
      minutes,
      started_at_ms: row.started_at,
      ends_at_ms: row.ends_at,
      text,
      yields,
      together_with: togetherNames.map((name) => ({ name })),
      ...(earnedYen > 0 ? { earned_yen: earnedYen } : {}),
    },
    evalAt,
  );

  // 同处同做重叠：记一次「遇到过」事件（外加室友桥接 encounter）
  for (const peer of peers) {
    c.emitTo(
      [who.resident_id],
      'encounter',
      {
        with: { id: peer.resident_id, name: peer.name },
        place: row.place_id,
        place_name: p.name,
        via: 'activity',
        activity_id: row.activity_id,
        def_id: row.def_id,
      },
      evalAt,
    );
  }

  if (who.origin !== 'house') {
    const yieldHint =
      yields.length > 0 ? `（获得 ${yields.map((y) => `${y.name}×${y.qty}`).join('、')}）` : '';
    const wageHint = earnedYen > 0 ? `（${formatSignedKongbi(earnedYen)}）` : '';
    const summary = isJob
      ? `在${p.name}打完「${defName}」${wageHint}：${text}`
      : `在${p.name}完成了「${defName}」${yieldHint}：${text}`;
    addInboxItem(c, {
      residentId: who.resident_id,
      kind: 'activity_result',
      placeId: row.place_id,
      summary,
      refKind: 'activity',
      refId: row.activity_id,
      bodyText: earnedYen > 0 ? `${text}（报酬 ${formatSignedKongbi(earnedYen)}）` : text,
      untrusted: false,
      createdAt: evalAt,
    });
  }

  if (who.origin === 'house' && row.visit_id && houseVisit) {
    if (houseVisit.state === 'active' || houseVisit.state === 'returning') {
      for (const peer of peers) {
        noteActivityEncounter(c, houseVisit, peer, row.place_id, evalAt);
      }
      outboxActivityFinish(c, houseVisit, evalAt, {
        activity_id: row.activity_id,
        kind: row.kind,
        def_id: row.def_id,
        name: defName,
        place: row.place_id,
        place_name: p.name,
        minutes,
        started_at_ms: row.started_at,
        ends_at_ms: row.ends_at,
        text,
        yields,
        together_with: togetherNames.map((name) => ({ name })),
        ...(earnedYen > 0 ? { earned_yen: earnedYen } : {}),
      });
    }
  }
}

/** 对账核对：运行中的活动必须具备待跑 activity_finish 作业，且居民仍在场并在对应地点。 */
export function checkActivitiesReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.activitiesSchemaReady) return;
  const rows = c.db.all<Row>(
    `SELECT a.activity_id, a.resident_id, a.place_id, a.visit_id,
            r.in_city, r.place_id AS cur_place, r.trip_id, r.origin,
            (SELECT COUNT(*) FROM scheduled_jobs j WHERE j.dedupe_key = 'act:' || a.activity_id AND j.status = 'pending') AS pending_jobs
     FROM activities a
     JOIN residents r ON r.resident_id = a.resident_id
     WHERE a.status = 'running'`,
  );
  for (const r of rows) {
    if (Number(r.pending_jobs) !== 1) {
      err('activity_missing_job', { activity_id: r.activity_id, pending_jobs: Number(r.pending_jobs) });
    }
    if (Number(r.in_city) !== 1 || r.trip_id !== null || String(r.cur_place ?? '') !== String(r.place_id)) {
      err('activity_resident_mismatch', {
        activity_id: r.activity_id,
        resident_id: r.resident_id,
        activity_place: r.place_id,
        resident_place: r.cur_place ?? null,
        in_city: Number(r.in_city),
        trip_id: r.trip_id ?? null,
      });
    }
    if (String(r.origin) === 'house') {
      const v = r.visit_id ? visitById(c, String(r.visit_id)) : undefined;
      if (!v || v.state !== 'active') {
        err('activity_visit_mismatch', {
          activity_id: r.activity_id,
          visit_id: r.visit_id ?? null,
          visit_state: v?.state ?? null,
        });
      }
    }
  }
  const badVisits = c.db.all<Row>(
    'SELECT resident_id, place_id, visit_count, first_visit_at, last_visit_at FROM place_visits WHERE visit_count <= 0 OR first_visit_at > last_visit_at',
  );
  for (const bv of badVisits) {
    err('place_visit_invalid', {
      resident_id: bv.resident_id,
      place_id: bv.place_id,
      visit_count: Number(bv.visit_count),
      first_visit_at: Number(bv.first_visit_at),
      last_visit_at: Number(bv.last_visit_at),
    });
  }
}

/** 注册持久活动定时作业与 departPlace / arrivePlace / recover 钩子（无论开关是否开启，确保关开关重启后已开始的活动也能干净收口）。 */
export function installActivities(c: CityService): void {
  c.jobHandlers.set('activity_finish', (payload) => {
    const id = typeof payload.activityId === 'string' ? payload.activityId : '';
    if (!id) return;
    settleActivityFinish(c, id);
  });

  // 所有公开地点到站路径（行程到站、绕行停靠车站、室友车站交接进城）统一经 arrivePlace 记熟客事实
  c.hooks.arrivePlace.push((residentId, placeId, at) => {
    recordPlaceVisit(c, residentId, placeId, at);
  });

  // 所有离场路径（travel / go_home / leave_world / presence_expire / visit_return / return-request / 未来主人暂停注销）
  // 统一走 departPlace 钩子先中断活动（interrupted，无产出、费用材料不退）
  c.hooks.departPlace.push((residentId, _placeId, reason, at) => {
    interruptRunningActivity(c, residentId, reason, at);
  });

  // 启动恢复兜底：若库中有 running 活动缺少对应 pending 作业，补排一次按原定 ends_at 补跑
  c.hooks.recover.push((now) => {
    if (!c.activitiesSchemaReady) return;
    // 观光点在回退到 Stage A 后仍开放，没有离场事件，仅中断失效的 Stage B 活动。
    if (!wave3StageBOpenFor(c, { origin: 'house' })) {
      for (const [placeId, ids] of WAVE3_STAGE_B_LANDMARK_ACTIVITIES) {
        const active = c.db.all<{ resident_id: string; def_id: string }>(
          "SELECT resident_id, def_id FROM activities WHERE status = 'running' AND place_id = ?", placeId,
        );
        for (const row of active) {
          if (ids.includes(row.def_id) && !wave3StageBOpenFor(c, c.resident(row.resident_id))) {
            interruptRunningActivity(c, row.resident_id, 'place_disabled', now);
          }
        }
      }
    }
    const rows = c.db.all<{ activity_id: string; ends_at: number } & Row>(
      `SELECT a.activity_id, a.ends_at
       FROM activities a
       WHERE a.status = 'running'
         AND NOT EXISTS (
           SELECT 1 FROM scheduled_jobs j WHERE j.dedupe_key = 'act:' || a.activity_id AND j.status = 'pending'
         )`,
    );
    for (const row of rows) {
      c.schedule('activity_finish', `act:${row.activity_id}`, Number(row.ends_at), { activityId: row.activity_id });
    }
  });
}
