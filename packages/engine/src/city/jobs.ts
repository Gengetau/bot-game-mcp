/**
 * 晴空都 V2.5（§4.4 / M2 §3）：打工系统引擎层。
 *
 * 沿用 V2.3 持久活动（activities / activity_usage / activity_finish / 在场续租 / 专注态 / departPlace 中断）框架：
 *  - 岗位由地点的 { kind: 'workplace', jobs } 声明，数值见 job-catalog.ts；
 *  - 节流与约束：全局每人每小时 2 次（滚动 60 分钟窗口）、每天 3 次（按 JST 04:00 切日）、每岗同时在岗上限 maxSlots；
 *  - 室友受 leave_by_ms 护栏约束；家用买菜差事（bridge_house_errand）禁止打工；
 *  - 结算在 activities.ts#settleActivityFinish 统一完成：从系统账户 sys:jobs 按原因键 work:<activity_id> 入账，
 *    结果写入本人信箱（activity_result）与视图提示；室友同步出站 outbox 且结算单带结构化 income_summary。
 */
import type { Row } from '../core/sqlite.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import { matchesActivityCond } from './activity-catalog.js';
import {
  activityOrJobName,
  buildActivityEvalContext,
  offlineActivityCapForPlace,
  offlineActivityCountAt,
  runningActivity,
  type ActivityPreflightIssue,
} from './activities.js';
import {
  clockMinutes,
  findCapability,
  place,
  publicPlaces,
  type Place,
} from './catalog.js';
import { CityError } from './errors.js';
import { CALENDAR_EXTRA_JOBS, findCalendarJobDef } from './calendar-catalog.js';
import { calendarExtraJobsAtPlace, calendarJobSlotBonusAt } from './calendar.js';
import { JOBS_CATALOG, findJobDef, jobsAtPlace, type JobDef } from './job-catalog.js';
import { deliverIncomeSummaryOfVisit } from './craft.js';
import { purseOf, wallet } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { nextPlaceOpenMs, nextRainClearMs, placeOpen, runningTrip } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { effectiveVisitReturnSchedule, type VisitRow } from './visits.js';
import { visitFundingOf } from './wallet-migration.js';

export interface JobQuotaSnapshot {
  hourly_used: number;
  hourly_limit: number;
  next_hourly_at_ms?: number;
  daily_used: number;
  daily_limit: number;
  business_date: string;
  day_reset_at_ms: number;
}

export interface PlaceJobSummary {
  id: string;
  name: string;
  minutes: number;
  wage_yen: number;
  hours: string;
  max_slots: number;
  active_slots: number;
  available_now: boolean;
  blocked_reason?: string;
}

export interface WorldJobQueryEntry {
  id: string;
  name: string;
  place_id: string;
  place_name: string;
  area: string;
  minutes: number;
  wage_yen: number;
  hours: string;
  max_slots: number;
  active_slots: number;
  blurb: string;
  open_now: boolean;
  available_now: boolean;
  blocked_reason?: string;
}

export interface SettlementIncomeItem {
  cause_key: string;
  activity_id: string;
  def_id: string;
  name: string;
  place_id: string;
  place_name: string;
  yen: number;
  finished_at_ms: number;
}

export interface SettlementIncomeEntry {
  kind: 'work' | 'deliver';
  cause_prefix: 'work:' | 'deliver:';
  what: string;
  yen: number;
  shifts: number;
  entries: SettlementIncomeItem[];
}

/** 计算打工业务日边界（默认按世界时区 04:00 切日，左闭右开 [startMs, endMs)）。 */
export function jobDayBounds(
  c: CityService,
  at: number,
): { startMs: number; endMs: number; businessDate: string } {
  const tz = c.params.timezone;
  const resetHour = c.params.jobDayResetHour;
  const lp = localParts(tz, at);
  const bizDate = lp.hour < resetHour ? nextDate(lp.date, -1) : lp.date;
  const startMs = localToUtc(tz, bizDate, resetHour, 0);
  const endMs = localToUtc(tz, nextDate(bizDate, 1), resetHour, 0);
  return { startMs, endMs, businessDate: bizDate };
}

/** 返回某时刻所属的打工业务日（YYYY-MM-DD，按 04:00 切日）。 */
export function jobBusinessDate(c: CityService, at: number): string {
  return jobDayBounds(c, at).businessDate;
}

/** 岗位招工时段格式化（给视图与 world_query 展示）。 */
export function formatJobHours(def: JobDef): string {
  if (!def.hours) return '全天';
  return `${def.hours.open}–${def.hours.close}`;
}

/** 判断某时刻岗位是否处于招工时段内（左闭右开 [open, close)，支持跨午夜）。 */
export function jobHoursOpen(def: JobDef, c: CityService, at: number): boolean {
  if (!def.hours) return true;
  const lp = localParts(c.params.timezone, at);
  const mod = lp.hour * 60 + lp.minute;
  const o = clockMinutes(def.hours.open);
  const cl = clockMinutes(def.hours.close);
  return o <= cl ? mod >= o && mod < cl : mod >= o || mod < cl;
}

/** 计算岗位下一次开班招工时刻（世界时区下个 open 钟点）。 */
export function nextJobOpenMs(def: JobDef, c: CityService, at: number): number | undefined {
  if (!def.hours) return undefined;
  const tz = c.params.timezone;
  const lp = localParts(tz, at);
  const openHour = Number(def.hours.open.slice(0, 2));
  const openMin = Number(def.hours.open.slice(3, 5));
  const todayOpen = localToUtc(tz, lp.date, openHour, openMin);
  if (todayOpen > at) return todayOpen;
  return localToUtc(tz, nextDate(lp.date, 1), openHour, openMin);
}

/** 查询某岗位当前正在上岗的人数（status = 'running'）。 */
export function countRunningJobSlots(c: CityService, jobId: string): number {
  if (!c.activitiesSchemaReady) return 0;
  return c.db.scalar(
    "SELECT COUNT(*) FROM activities WHERE kind = 'job' AND def_id = ? AND status = 'running'",
    jobId,
  );
}

/** 查询某岗位最早空出名额的时刻。 */
export function nextJobSlotFreeMs(c: CityService, jobId: string): number | undefined {
  if (!c.activitiesSchemaReady) return undefined;
  const row = c.db.get<{ min_end: number | null } & Row>(
    "SELECT MIN(ends_at) AS min_end FROM activities WHERE kind = 'job' AND def_id = ? AND status = 'running'",
    jobId,
  );
  return row && row.min_end !== null && row.min_end !== undefined ? Number(row.min_end) : undefined;
}

/**
 * 读取居民当前的打工配额快照：
 *  - 滚动 60 分钟窗口（started_at > at - 3_600_000），上限 jobHourlyLimit（默认 2）；
 *  - 04:00 JST 业务日窗口 [startMs, endMs)，上限 jobDailyLimit（默认 3）；
 *  - 仅计 running 与 completed（主动或被迫中断未发薪的班次不占薪资配额）。
 */
export function jobQuotaSnapshot(c: CityService, residentId: string, at: number): JobQuotaSnapshot {
  const bounds = jobDayBounds(c, at);
  const hourlyLimit = c.params.jobHourlyLimit;
  const dailyLimit = c.params.jobDailyLimit;
  if (!c.activitiesSchemaReady) {
    return {
      hourly_used: 0,
      hourly_limit: hourlyLimit,
      daily_used: 0,
      daily_limit: dailyLimit,
      business_date: bounds.businessDate,
      day_reset_at_ms: bounds.endMs,
    };
  }
  const hourCutoff = at - 3_600_000;
  const hourRows = c.db.all<{ started_at: number } & Row>(
    `SELECT started_at
     FROM activities
     WHERE resident_id = ?
       AND kind = 'job'
       AND status IN ('running', 'completed')
       AND started_at > ?
     ORDER BY started_at ASC`,
    residentId,
    hourCutoff,
  );
  const dailyUsed = c.db.scalar(
    `SELECT COUNT(*)
     FROM activities
     WHERE resident_id = ?
       AND kind = 'job'
       AND status IN ('running', 'completed')
       AND started_at >= ?
       AND started_at < ?`,
    residentId,
    bounds.startMs,
    bounds.endMs,
  );
  const oldestInHour = hourRows[0] ? Number(hourRows[0].started_at) : undefined;
  return {
    hourly_used: hourRows.length,
    hourly_limit: hourlyLimit,
    ...(oldestInHour !== undefined ? { next_hourly_at_ms: oldestInHour + 3_600_000 } : {}),
    daily_used: dailyUsed,
    daily_limit: dailyLimit,
    business_date: bounds.businessDate,
    day_reset_at_ms: bounds.endMs,
  };
}

/** 查找常驻或城市日历专属打工岗位定义。 */
export function resolveJobDef(id: string): JobDef | undefined {
  return findJobDef(id) ?? findCalendarJobDef(id);
}

/** 查询某地点在 at 时刻生效的打工岗位列表（含激活的城市日历早班岗位）。 */
export function effectiveJobsAtPlace(
  c: CityService, p: Place | undefined, at: number, viewer?: Pick<CityResident, 'origin'>,
): JobDef[] {
  if (p?.wave3StageB && (!c.jobsEffective || !c.catalogScope(viewer).includeWave3StageB)) return [];
  const base = jobsAtPlace(p);
  if (!p || !c.calendarEffective) return base;
  const extra = calendarExtraJobsAtPlace(c, p.id, at, viewer);
  if (extra.length === 0) return base;
  const seen = new Set(base.map((j) => j.id));
  return [...base, ...extra.filter((j) => !seen.has(j.id))];
}

/** 计算岗位在 at 时刻的每班有效人数上限（叠加活跃日历的岗位名额加成）。 */
export function effectiveJobMaxSlots(
  c: CityService, def: JobDef, at: number, viewer?: Pick<CityResident, 'origin'>,
): number {
  return def.maxSlots + calendarJobSlotBonusAt(c, def.placeId, def.id, at, viewer);
}

function checkJobEnvAndSlots(
  c: CityService,
  p: Place,
  def: JobDef,
  at: number,
  viewer?: Pick<CityResident, 'origin'>,
): ActivityPreflightIssue | null {
  if (!jobHoursOpen(def, c, at)) {
    const until = nextJobOpenMs(def, c, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_closed_hours',
      say: `「${def.name}」现在不在招工时段（${formatJobHours(def)}）。`,
      ...(until !== undefined ? { until_ms: until } : {}),
      data: { job: def.id, hours: formatJobHours(def), ...(until !== undefined ? { until_ms: until } : {}) },
    };
  }
  if (def.when) {
    const ctx = buildActivityEvalContext(c, p, at);
    if (!matchesActivityCond(def.when, ctx)) {
      const rainBlocked = def.when.rain === false && ctx.rain;
      const until = rainBlocked ? nextRainClearMs(c, p.area, at) : undefined;
      return {
        code: 'PRECONDITION_FAILED',
        reason: rainBlocked ? 'job_closed_rain' : 'job_condition_not_met',
        say: rainBlocked ? `正在下雨，「${def.name}」暂停招工。` : `现在不满足「${def.name}」的上岗条件。`,
        ...(until !== undefined ? { until_ms: until } : {}),
        data: { job: def.id, ...(until !== undefined ? { until_ms: until } : {}) },
      };
    }
  }
  const maxSlots = effectiveJobMaxSlots(c, def, at, viewer);
  const activeSlots = countRunningJobSlots(c, def.id);
  if (activeSlots >= maxSlots) {
    const until = nextJobSlotFreeMs(c, def.id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_slots_full',
      say: `「${def.name}」这一班人手已满（${activeSlots}/${maxSlots}），等有人交班再来吧。`,
      ...(until !== undefined ? { until_ms: until } : {}),
      data: { job: def.id, active_slots: activeSlots, max_slots: maxSlots, ...(until !== undefined ? { until_ms: until } : {}) },
    };
  }
  return null;
}

/** 投影某个地点当前可做的打工岗位列表（给 sceneView.jobs 用）。 */
export function projectPlaceJobs(
  c: CityService, p: Place | undefined, at: number, viewer?: Pick<CityResident, 'origin'>,
): PlaceJobSummary[] {
  if (!c.jobsEffective || !p) return [];
  const defs = effectiveJobsAtPlace(c, p, at, viewer);
  if (defs.length === 0) return [];
  const open = placeOpen(c, p, at, viewer);
  return defs.map((def) => {
    const maxSlots = effectiveJobMaxSlots(c, def, at, viewer);
    const activeSlots = countRunningJobSlots(c, def.id);
    let blockedReason: string | undefined;
    if (!open.open) {
      blockedReason = open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed';
    } else {
      const issue = checkJobEnvAndSlots(c, p, def, at, viewer);
      if (issue) blockedReason = issue.reason;
    }
    // 与 PlaceActivitySummary 一致省略长 blurb 以守护 4.5KB 视图预算；完整岗位说明见 world_query(what="jobs")
    return {
      id: def.id,
      name: def.name,
      minutes: def.minutes,
      wage_yen: def.wageYen,
      hours: formatJobHours(def),
      max_slots: maxSlots,
      active_slots: activeSlots,
      available_now: blockedReason === undefined,
      ...(blockedReason ? { blocked_reason: blockedReason } : {}),
    };
  });
}

/**
 * V2.5 打工（work）只读预检：视图与动作处理器严格共用同一段逻辑（AD-1 不变量 1）。
 *  - input 未提供时执行动作级门槛（在城、不在途、未在进行活动、未在茶屋牌桌入座、非家用差事、地点挂有 workplace、营业开放、小时/日上限、单店离线容量）；
 *  - input 提供时再逐项校验岗位存在、属于本处、岗位招工时段、天气、每班名额与室友 leave_by_ms 护栏。
 */
export function preflightWork(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input?: { job?: string },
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
  const seat = getActiveVenueSeat(c, who.resident_id);
  if (seat) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'already_seated',
      say: '你已经在桌游茶屋的牌桌上入座了，先离开或打完这一局再去打工。',
      data: { table_id: seat.table_id, status: seat.status },
    };
  }

  // 带具名输入时先校验岗位 ID 本身（未知岗位直接 BAD_REQUEST，不误报地点条件）
  let def: JobDef | undefined;
  if (input !== undefined) {
    const jobId = (input.job ?? '').trim();
    def = jobId ? resolveJobDef(jobId) : undefined;
    if (!def || (place(def.placeId)?.wave3StageB && !c.catalogScope(who).includeWave3StageB)) {
      return { code: 'BAD_REQUEST', reason: 'unknown_job', say: '不认识这个打工岗位。' };
    }
  }

  // 家用买菜差事（bridge_house_errand 或 payer === 'house'）禁止打工，避免工钱混入家用专款或家用结算
  if (visit) {
    const fb = visitFundingOf(c, visit);
    if (fb.funding_mode === 'bridge_house_errand' || fb.payer === 'house') {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_errand_work_forbidden',
        say: '家用差事外出期间不能接打工班次，先把采购办完回家。',
      };
    }
  }

  const p = place(who.place_id);
  if (
    !p ||
    (p.wave3StageB && !c.catalogScope(who).includeWave3StageB) ||
    (p.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
    (p.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
    (p.wave1EastFlowerJazz && !c.jobsEffective) ||
    (p.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
    (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective)
  ) {
    return { code: 'PRECONDITION_FAILED', reason: 'job_not_available', say: '当前位置没有可做的打工岗位。' };
  }
  const availJobs = effectiveJobsAtPlace(c, p, at, who);
  if (availJobs.length === 0) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_not_available',
      say: `在${p.name}没有招工岗位。`,
      data: { place: p.id },
    };
  }
  if (def && !availJobs.some((j) => j.id === def!.id)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_not_available',
      say: `在${p.name}没有「${def.name}」这个岗位，请前往${place(def.placeId)?.name ?? def.placeId}。`,
      data: { place: p.id, job: def.id, job_place: def.placeId },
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

  // 先查日上限（04:00 JST 切日），再查滚动小时上限，确保给出的 until_ms 真实可用
  const quota = jobQuotaSnapshot(c, who.resident_id, at);
  if (quota.daily_used >= quota.daily_limit) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_daily_limit',
      say: `今天已经打了 ${quota.daily_used}/${quota.daily_limit} 班工，明天 04:00 后再来吧。`,
      until_ms: quota.day_reset_at_ms,
      data: {
        daily_used: quota.daily_used,
        daily_limit: quota.daily_limit,
        business_date: quota.business_date,
        day_reset_at_ms: quota.day_reset_at_ms,
        until_ms: quota.day_reset_at_ms,
      },
    };
  }
  if (quota.hourly_used >= quota.hourly_limit) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'job_hourly_limit',
      say: `这一小时已经打了 ${quota.hourly_used}/${quota.hourly_limit} 班工，先歇一会儿再来。`,
      ...(quota.next_hourly_at_ms !== undefined ? { until_ms: quota.next_hourly_at_ms } : {}),
      data: {
        hourly_used: quota.hourly_used,
        hourly_limit: quota.hourly_limit,
        ...(quota.next_hourly_at_ms !== undefined
          ? { next_hourly_at_ms: quota.next_hourly_at_ms, until_ms: quota.next_hourly_at_ms }
          : {}),
      },
    };
  }

  // 单店离线/专注活动容量保护（与 V2.3 持久活动一致）
  if (who.origin !== 'house' && !c.hasRealtimeWaiter(who.resident_id)) {
    const capLimit = offlineActivityCapForPlace(p);
    if (capLimit !== null) {
      const offlineNow = offlineActivityCountAt(c, p.id);
      if (offlineNow >= capLimit) {
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'activity_capacity_full',
          say: `${p.name}里正在专注做事的人较多（已达离线活动上限 ${capLimit}/${p.capacity}），请稍后再试或保持 world_wait 在线。`,
          data: { place: p.id, offline_activities: offlineNow, offline_cap: capLimit, capacity: p.capacity },
        };
      }
    }
  }

  if (!def) return null;

  const envIssue = checkJobEnvAndSlots(c, p, def, at, who);
  if (envIssue) return envIssue;

  // 室友护栏：严格检查 ends_at <= effectiveVisitReturnSchedule.dueMs（leave_by_ms）
  if (visit) {
    const endsAt = at + def.minutes * 60_000;
    const sched = effectiveVisitReturnSchedule(c, visit, p.id, at);
    if (endsAt > sched.dueMs) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'exceeds_leave_by',
        say: `来不及打完「${def.name}」：预计 ${c.clock(endsAt)} 才收工，但最晚 ${c.clock(sched.dueMs)} 就得动身回家。`,
        data: {
          job: def.id,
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

/** 发起一班打工（须在 c.commit() 单事务内执行，且已通过 preflightWork）。 */
export function executeWork(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input: { job: string },
): Record<string, unknown> {
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const def = resolveJobDef(input.job);
  if (!def) {
    throw new CityError('BAD_REQUEST', '不认识这个打工岗位。', 'unknown_job');
  }
  const minutes = def.minutes;
  const endsAt = at + minutes * 60_000;
  const activityId = c.id('act');

  // 开始新班次时清掉旧的已完成提示，避免视图长期堆积
  c.db.run('UPDATE activities SET notice_pending = 0 WHERE resident_id = ? AND notice_pending = 1', who.resident_id);

  const inputPayload = {
    minutes,
    wage_yen: def.wageYen,
    cause_key: `work:${activityId}`,
  };
  c.db.run(
    `INSERT INTO activities(
       activity_id, resident_id, place_id, kind, def_id, visit_id,
       started_at, ends_at, finished_at, status, input_json, result_json, notice_pending
     ) VALUES (?,?,?,?,?,?,?,?,NULL,'running',?,NULL,0)`,
    activityId,
    who.resident_id,
    placeId,
    'job',
    def.id,
    visit?.visit_id ?? null,
    at,
    endsAt,
    JSON.stringify(inputPayload),
  );

  // AD-2：打工开始时把外部/人类居民的在场租约续到 ends_at，避免离线打工途中被 presence_expire 中断
  if (who.origin !== 'house') {
    const fresh = c.mustResident(who.resident_id);
    const leaseUntil = Math.max(fresh.present_until, endsAt, at + c.params.presenceLeaseMs);
    c.db.run('UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?', leaseUntil, at, who.resident_id);
    c.reschedule('presence_expire', `pres:${who.resident_id}`, leaseUntil, { residentId: who.resident_id });
  }

  // 排入优先级 1 的 activity_finish 定时作业（与 V2.3 共用同一结算入口）
  c.schedule('activity_finish', `act:${activityId}`, endsAt, { activityId });

  c.emitTo(
    [who.resident_id],
    'activity_started',
    {
      activity_id: activityId,
      kind: 'job',
      def_id: def.id,
      job: def.id,
      name: def.name,
      place: placeId,
      place_name: p.name,
      minutes,
      wage_yen: def.wageYen,
      started_at_ms: at,
      ends_at_ms: endsAt,
    },
    at,
  );

  return {
    status: 'accepted',
    activity_id: activityId,
    kind: 'job',
    def_id: def.id,
    job: def.id,
    name: def.name,
    place: placeId,
    minutes,
    wage_yen: def.wageYen,
    started_at_ms: at,
    ends_at_ms: endsAt,
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

/**
 * world_query what="jobs"：列出全城（或指定片区）所有已启用公开地点的打工岗位、当前剩余名额、时段与个人剩余配额。
 */
export function queryJobs(
  c: CityService,
  who: CityResident | undefined,
  at: number,
  areaFilter?: string,
  viewer: Pick<CityResident, 'origin'> | undefined = who,
): {
  jobs: WorldJobQueryEntry[];
  quota?: JobQuotaSnapshot;
} {
  const visibleIds = new Set(publicPlaces(c.publicPlaceFilter(viewer))
    .filter((p) => !p.wave3StageB || c.jobsEffective).map((p) => p.id));
  const list: WorldJobQueryEntry[] = [];
  const allDefs: JobDef[] = [...JOBS_CATALOG];
  if (c.calendarEffective) {
    for (const extra of CALENDAR_EXTRA_JOBS) {
      const p = place(extra.placeId);
      if (p && calendarExtraJobsAtPlace(c, p.id, at, viewer).some((x) => x.id === extra.id)) {
        allDefs.push(extra);
      }
    }
  }
  for (const def of allDefs) {
    if (!visibleIds.has(def.placeId)) continue;
    const p = place(def.placeId);
    if (!p) continue;
    if (areaFilter && p.area !== areaFilter) continue;
    const open = placeOpen(c, p, at, viewer);
    const maxSlots = effectiveJobMaxSlots(c, def, at, viewer);
    const activeSlots = countRunningJobSlots(c, def.id);
    let blockedReason: string | undefined;
    if (!open.open) {
      blockedReason = open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed';
    } else {
      const env = checkJobEnvAndSlots(c, p, def, at, viewer);
      if (env) blockedReason = env.reason;
    }
    list.push({
      id: def.id,
      name: def.name,
      place_id: p.id,
      place_name: p.name,
      area: p.area,
      minutes: def.minutes,
      wage_yen: def.wageYen,
      hours: formatJobHours(def),
      max_slots: maxSlots,
      active_slots: activeSlots,
      blurb: def.blurb,
      open_now: open.open && jobHoursOpen(def, c, at),
      available_now: blockedReason === undefined,
      ...(blockedReason ? { blocked_reason: blockedReason } : {}),
    });
  }
  return {
    jobs: list,
    ...(who ? { quota: jobQuotaSnapshot(c, who.resident_id, at) } : {}),
  };
}

/**
 * 计算单次室友访问期间的结构化收入汇总（Settlement.income_summary）：
 *  - 以不可变账本（ledger_transactions.kind = 'work' & e.delta > 0）为准，与 spend_summary 严格分列；
 *  - 无论室友是未迁移（bridge_personal，钱带回）还是已迁移（city_personal，钱留城里），只要本趟打过工就照样回报。
 */
export function incomeSummaryOfVisit(c: CityService, visit: VisitRow): SettlementIncomeEntry[] {
  const out: SettlementIncomeEntry[] = [];
  if (c.jobsEffective) {
    const accountId = purseOf(visit.resident_id);
    const rows = c.db.all<
      {
        cause_key: string;
        label: string;
        delta: number;
        created_at: number;
      } & Row
    >(
      `SELECT t.cause_key, t.label, e.delta, t.created_at
       FROM ledger_transactions t
       JOIN ledger_entries e ON e.transaction_id = t.transaction_id
       WHERE t.visit_id = ?
         AND t.kind = 'work'
         AND e.account_id = ?
         AND e.delta > 0
       ORDER BY t.created_at ASC, t.transaction_id ASC`,
      visit.visit_id,
      accountId,
    );
    if (rows.length > 0) {
      const entries: SettlementIncomeItem[] = [];
      let totalYen = 0;
      for (const r of rows) {
        const causeKey = String(r.cause_key);
        const yen = Number(r.delta);
        totalYen += yen;
        const activityId = causeKey.startsWith('work:') ? causeKey.slice('work:'.length) : causeKey;
        const act = c.activitiesSchemaReady
          ? c.db.get<{ def_id: string; place_id: string; finished_at: number | null; ends_at: number } & Row>(
              'SELECT def_id, place_id, finished_at, ends_at FROM activities WHERE activity_id = ?',
              activityId,
            )
          : undefined;
        const defId = act ? String(act.def_id) : '';
        const def = defId ? resolveJobDef(defId) : undefined;
        const placeId = act ? String(act.place_id) : (def?.placeId ?? '');
        const p = placeId ? place(placeId) : undefined;
        entries.push({
          cause_key: causeKey,
          activity_id: activityId,
          def_id: defId,
          name: def?.name ?? String(r.label),
          place_id: placeId,
          place_name: p?.name ?? placeId,
          yen,
          finished_at_ms: act ? Number(act.finished_at ?? act.ends_at) : Number(r.created_at),
        });
      }
      out.push({
        kind: 'work',
        cause_prefix: 'work:',
        what: '打工',
        yen: totalYen,
        shifts: entries.length,
        entries,
      });
    }
  }
  const deliverEntry = deliverIncomeSummaryOfVisit(c, visit);
  if (deliverEntry) out.push(deliverEntry);
  return out;
}

/** 对账核对：检查打工名额未超载、且每笔已完成打工均对应唯一一笔 work:<activity_id> 账本入账。 */
export function checkJobsReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.activitiesSchemaReady) return;
  const runningByJob = c.db.all<{ def_id: string; cnt: number } & Row>(
    "SELECT def_id, COUNT(*) AS cnt FROM activities WHERE kind = 'job' AND status = 'running' GROUP BY def_id",
  );
  const now = c.now();
  for (const row of runningByJob) {
    const def = resolveJobDef(String(row.def_id));
    if (def) {
      const maxSlots = effectiveJobMaxSlots(c, def, now);
      if (Number(row.cnt) > maxSlots) {
        err('job_slots_overflow', { job: def.id, running: Number(row.cnt), max_slots: maxSlots });
      }
    }
  }
  const unpaidCompleted = c.db.all<{ activity_id: string; def_id: string; resident_id: string } & Row>(
    `SELECT a.activity_id, a.def_id, a.resident_id
     FROM activities a
     WHERE a.kind = 'job'
       AND a.status = 'completed'
       AND NOT EXISTS (
         SELECT 1 FROM ledger_transactions t
         WHERE t.cause_key = 'work:' || a.activity_id
           AND t.kind = 'work'
       )`,
  );
  for (const row of unpaidCompleted) {
    err('job_missing_payout', {
      activity_id: String(row.activity_id),
      def_id: String(row.def_id),
      resident_id: String(row.resident_id),
    });
  }
}
