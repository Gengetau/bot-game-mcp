import { viewValue } from './view-cache.js';
/**
 * 晴空都 V2.6（§4.7）：城市日历引擎层（calendar_instances / calendar_tick / 公开本周 / 本人 upcoming / 桥接 pulse / 生效效果）。
 *
 * 设计要点：
 *  - 受开关 city.calendar.enabled + schema v34（calendarEffective）双重控制；关着时公开视图、本人视图、pulse、店铺/岗位/寄售零变化；
 *  - calendar_tick materializes today and tomorrow once per business date at 04:00 local time.
 *  - 所有视图查询（calendarWeekView / calendarUpcomingForSelf / calendarPulseView / queryCalendar）严格只读不写库；
 *  - 本人视图 upcoming 严格上限 2 条，字段紧凑以守护 4.5KB 预算；
 *  - 桥接 pulse 返回今天与明天两日日历（字段名对齐 docs/city/bridge-v1.schema.json）。
 */
import { AUCTION_DAY_RESET_HOUR, auctionBusinessDate } from './venue-games.js';
import { calendarText } from './i18n/calendar.js';
import { activities } from './i18n/goods.js';
import { stampMotifs, stampTitles } from './i18n/transit.js';
import { placeNames } from './i18n/places.js';
import { word, type Lang } from './i18n/words.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localClock, localToUtc, nextDate } from '../core/time.js';
import type { ActivityDef } from './activity-catalog.js';
import {
  CALENDAR_CATALOG,
  expandCalendarDaySpecs,
  findCalendarActivityDef,
  findCalendarDef,
  findCalendarJobDef,
  type CalendarConsignmentSlotBonusEffect,
  type CalendarEffects,
  type ExpandedCalendarSpec,
} from './calendar-catalog.js';
import { place, publicPlace, type Good, type Place } from './catalog.js';
import type { JobDef } from './job-catalog.js';
import type { CityResident, CityService } from './service.js';

export interface CalendarInstanceRow {
  instance_id: string;
  def_id: string;
  business_date: string;
  place_id: string;
  title: string;
  summary: string;
  starts_at: number;
  ends_at: number;
  effects_json: string;
  source: 'catalog' | 'manual';
  created_at: number;
}

export interface CalendarPublicItem {
  instance_id: string;
  def_id: string;
  business_date: string;
  title: string;
  summary: string;
  place_id: string;
  place_name: string;
  area: string;
  starts_at_ms: number;
  ends_at_ms: number;
  /** 开始时间（ISO 8601，含晴空都时区偏移如 +09:00） */
  starts_at: string;
  /** 结束时间（ISO 8601，含晴空都时区偏移如 +09:00） */
  ends_at: string;
  start_clock: string;
  end_clock: string;
  active: boolean;
  note?: string;
  status?: 'upcoming' | 'active' | 'ended';
  activities?: { id: string; name: string }[];
  limited_stamp?: { stamp_id: string; title: string; motif: string; ink_color: string; emblem: string };
}

export interface CalendarSelfUpcomingItem {
  business_date?: string;
  id: string;
  def_id: string;
  title: string;
  place_id: string;
  place_name: string;
  starts_at_ms: number;
  ends_at_ms: number;
  active: boolean;
}

export interface CityPulseCalendarItem {
  instance_id: string;
  def_id: string;
  business_date: string;
  title: string;
  summary: string;
  place_id: string;
  place_name: string;
  area: string;
  starts_at_ms: number;
  ends_at_ms: number;
  active: boolean;
}

export interface CityPulseCalendar {
  today: CityPulseCalendarItem[];
  tomorrow: CityPulseCalendarItem[];
}

export const CALENDAR_TICK_DEDUPE_KEY = 'calendar_tick:daily';
export const SELF_UPCOMING_MAX_ITEMS = 2;

type CalendarViewer = Pick<CityResident, 'origin'>;

/** 展开按城域准入，读取时按查看者重新判定（含旧实例与手动场次）。 */
export function calendarPlaceFilter(c: CityService, viewer?: CalendarViewer) {
  const filter = c.publicPlaceFilter(viewer);
  return (placeId: string) => Boolean(publicPlace(placeId, filter));
}

/** 已开始的日历活动按实际地点判断；具名 do 在解析参数时尚无实例，按目录检查，防止报错透露活动名。 */
export function calendarActivityVisible(
  c: CityService, id: string, viewer?: CalendarViewer, placeId?: string,
): boolean {
  if (!findCalendarActivityDef(id) && !findCalendarJobDef(id)) return true;
  const visible = calendarPlaceFilter(c, viewer);
  if (placeId) return visible(placeId);
  return CALENDAR_CATALOG.some(({ effects, placeId }) =>
    (effects.tempActivities?.includes(id) || effects.extraJobs?.includes(id)) && visible(placeId));
}

function parseInstanceRow(row: Row): CalendarInstanceRow {
  return {
    instance_id: String(row.instance_id),
    def_id: String(row.def_id),
    business_date: String(row.business_date),
    place_id: String(row.place_id),
    title: String(row.title),
    summary: String(row.summary),
    starts_at: Number(row.starts_at),
    ends_at: Number(row.ends_at),
    effects_json: String(row.effects_json ?? '{}'),
    source: row.source === 'manual' ? 'manual' : 'catalog',
    created_at: Number(row.created_at),
  };
}

function rowToSpec(row: CalendarInstanceRow): ExpandedCalendarSpec {
  return {
    instanceId: row.instance_id,
    defId: row.def_id,
    businessDate: row.business_date,
    placeId: row.place_id,
    title: row.title,
    summary: row.summary,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    effects: parseJson<CalendarEffects>(row.effects_json, {}),
    source: row.source,
  };
}

/**
 * 确定性幂等展开指定业务日期（YYYY-MM-DD）的城市日历实例并写入 calendar_instances。
 * 同一天重复执行不会重复写入（依据 instance_id 主键与 UNIQUE(business_date, def_id)）。
 */
export function expandCalendarDay(
  c: CityService,
  businessDate: string,
  at: number = c.now(),
): CalendarInstanceRow[] {
  if (!c.calendarSchemaReady) return [];
  const visible = calendarPlaceFilter(c);
  const specs = expandCalendarDaySpecs(businessDate, c.params.timezone);
  const ts = Math.round(at);
  c.commit(() => {
    for (const spec of specs) {
      if (!visible(spec.placeId) || (c.datedEventsOnly && !isDatedEvent(spec.defId))) continue;
      c.db.run(
        `INSERT OR IGNORE INTO calendar_instances(
           instance_id, def_id, business_date, place_id, title, summary,
           starts_at, ends_at, effects_json, source, created_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        spec.instanceId,
        spec.defId,
        spec.businessDate,
        spec.placeId,
        spec.title,
        spec.summary,
        spec.startsAt,
        spec.endsAt,
        JSON.stringify(spec.effects),
        spec.source,
        ts,
      );
    }
  });
  return c.db
    .all<Row>(
      'SELECT * FROM calendar_instances WHERE business_date = ? ORDER BY starts_at ASC, ends_at ASC, instance_id ASC',
      businessDate,
    )
    .map(parseInstanceRow)
    .filter(row => visible(row.place_id) && (!c.datedEventsOnly || isDatedEvent(row.def_id)));
}

/** 只读获取指定业务日期的日历实例：已落库的直接读表（含可能的手动活动），未落库的按目录纯函数确定性投影。 */
export function readCalendarDaySpecs(
  c: CityService, businessDate: string, viewer?: CalendarViewer,
): ExpandedCalendarSpec[] {
  if (!c.calendarEffective) return [];
  return viewValue(c, `day:${viewer?.origin}:${businessDate}`, () => daySpecs(c, businessDate, viewer));
}

function daySpecs(c: CityService, businessDate: string, viewer?: CalendarViewer) {
  const rows = c.db
    .all<Row>(
      'SELECT * FROM calendar_instances WHERE business_date = ? ORDER BY starts_at ASC, ends_at ASC, instance_id ASC',
      businessDate,
    )
    .map(parseInstanceRow);
  const catalogSpecs = expandCalendarDaySpecs(businessDate, c.params.timezone);
  const visible = calendarPlaceFilter(c, viewer);
  const show = (s: ExpandedCalendarSpec) => visible(s.placeId) && (!c.datedEventsOnly || isDatedEvent(s.defId));
  if (rows.length === 0) return catalogSpecs.filter(show);
  const byDef = new Map<string, ExpandedCalendarSpec>();
  for (const r of rows) byDef.set(r.def_id, rowToSpec(r));
  for (const s of catalogSpecs) {
    if (!byDef.has(s.defId)) byDef.set(s.defId, s);
  }
  // 先合并再过滤，避免被手动实例覆盖的同名目录项重新出现。
  return [...byDef.values()].filter(show).sort(
    (a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt || a.instanceId.localeCompare(b.instanceId),
  );
}

/** 查询某一时刻正在生效中的日历实例（startsAt <= at < endsAt，只读）。 */
export function activeCalendarInstancesAt(c: CityService, at: number = c.now(), viewer?: CalendarViewer): ExpandedCalendarSpec[] {
  if (!c.calendarEffective) return [];
  return viewValue(c, `active:${viewer?.origin}:${at}`, () => activeInstances(c, at, viewer));
}

function activeInstances(c: CityService, at: number, viewer?: CalendarViewer) {
  const today = auctionBusinessDate(c.params.timezone, at);
  const yesterday = nextDate(today, -1);
  // 兼顾跨午夜活动：检查昨天和今天的展开实例
  const combined = [...readCalendarDaySpecs(c, yesterday, viewer), ...readCalendarDaySpecs(c, today, viewer)];
  const seen = new Set<string>();
  const out: ExpandedCalendarSpec[] = [];
  for (const inst of combined) {
    if (seen.has(inst.instanceId)) continue;
    seen.add(inst.instanceId);
    if (inst.startsAt <= at && at < inst.endsAt) {
      out.push(inst);
    }
  }
  return out;
}

/** 计算某一时刻各公开地点因活跃日历实例新增的临时商品映射（供 service.catalogTime 注入 goodsForPlace）。 */
export function calendarTempGoodsByPlaceAt(c: CityService, at: number, viewer?: CalendarViewer): Map<string, readonly Good[]> {
  const out = new Map<string, Good[]>();
  if (!c.calendarEffective) return out;
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    const goods = inst.effects.tempGoods;
    if (!goods || goods.length === 0) continue;
    const list = out.get(inst.placeId) ?? [];
    for (const g of goods) {
      if (!list.some((x) => x.sku === g.sku)) list.push(g);
    }
    out.set(inst.placeId, list);
  }
  return out;
}

/** 查询某地点在 at 时刻是否因活跃日历实例获得临时开门放行（例如麦之灯每天 07:00–09:00 早班/出炉）。 */
export function hasCalendarOpenOverrideAt(
  c: CityService, placeId: string, at: number, viewer?: CalendarViewer,
): boolean {
  if (!c.calendarEffective) return false;
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    if (inst.placeId === placeId && inst.effects.openOverride) return true;
  }
  return false;
}

/** 查询某地点在 at 时刻因活跃日历实例额外开放的临时活动定义列表。 */
export function calendarExtraActivitiesAtPlace(
  c: CityService, placeId: string, at: number, viewer?: CalendarViewer,
): ActivityDef[] {
  if (!c.calendarEffective) return [];
  const out: ActivityDef[] = [];
  const seen = new Set<string>();
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    if (inst.placeId !== placeId || !inst.effects.tempActivities) continue;
    for (const actId of inst.effects.tempActivities) {
      if (seen.has(actId)) continue;
      const def = findCalendarActivityDef(actId);
      if (def) {
        seen.add(actId);
        out.push(def);
      }
    }
  }
  return out;
}

/** 查询某地点在 at 时刻因活跃日历实例额外开放的临时打工岗位定义列表（如麦之灯早班岗位）。 */
export function calendarExtraJobsAtPlace(
  c: CityService, placeId: string, at: number, viewer?: CalendarViewer,
): JobDef[] {
  if (!c.calendarEffective) return [];
  const out: JobDef[] = [];
  const seen = new Set<string>();
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    if (inst.placeId !== placeId || !inst.effects.extraJobs) continue;
    for (const jobId of inst.effects.extraJobs) {
      if (seen.has(jobId)) continue;
      const def = findCalendarJobDef(jobId);
      if (def) {
        seen.add(jobId);
        out.push(def);
      }
    }
  }
  return out;
}

/** 查询某岗位在 at 时刻因活跃日历实例获得的额外每班名额加成（如古书市栞堂 +2、麦之灯早班 +1）。 */
export function calendarJobSlotBonusAt(
  c: CityService, placeId: string, jobId: string, at: number, viewer?: CalendarViewer,
): number {
  if (!c.calendarEffective) return 0;
  let bonus = 0;
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    if (inst.placeId !== placeId || !inst.effects.jobSlotBonus) continue;
    const b = inst.effects.jobSlotBonus;
    if (!b.jobId || b.jobId === jobId) {
      bonus += Math.max(0, Math.floor(b.bonusSlots));
    }
  }
  return bonus;
}

/** 查询某地点在 at 时刻因活跃日历实例获得的寄售位加成（如周六站前广场跳蚤市 +10 架位）。 */
export function calendarConsignmentBonusAt(
  c: CityService,
  placeId: string,
  at: number,
  viewer?: CalendarViewer,
): CalendarConsignmentSlotBonusEffect | null {
  if (!c.calendarEffective) return null;
  let totalSlots = 0;
  let feePct: number | undefined;
  for (const inst of activeCalendarInstancesAt(c, at, viewer)) {
    if (inst.placeId !== placeId || !inst.effects.consignmentSlotBonus) continue;
    const b = inst.effects.consignmentSlotBonus;
    totalSlots += Math.max(0, Math.floor(b.bonusSlots));
    if (b.feePct !== undefined && feePct === undefined) feePct = b.feePct;
  }
  if (totalSlots <= 0) return null;
  return { bonusSlots: totalSlots, ...(feePct !== undefined ? { feePct } : {}) };
}

// ───────────────────────── 视图投影（全部只读） ─────────────────────────

export function isDatedEvent(defId: string): boolean {
  return findCalendarDef(defId)?.recurrence.kind === 'dates';
}

function toPublicItem(c: CityService, spec: ExpandedCalendarSpec, now: number, lang: Lang = 'zh'): CalendarPublicItem {
  const p: Place | undefined = place(spec.placeId);
  const end = localClock(c.params.timezone, spec.endsAt);
  const text = calendarText(lang, spec, end);
  const stamp = spec.effects.limitedStamp;
  const extras = isDatedEvent(spec.defId) && c.activitiesEffective ? spec.effects.tempActivities : undefined;
  return {
    instance_id: spec.instanceId,
    def_id: spec.defId,
    business_date: spec.businessDate,
    title: text.title,
    summary: text.summary,
    place_id: spec.placeId,
    place_name: word(lang, placeNames, spec.placeId, p?.name ?? spec.placeId),
    area: p?.area ?? '',
    starts_at_ms: spec.startsAt,
    ends_at_ms: spec.endsAt,
    starts_at: c.isoTime(spec.startsAt),
    ends_at: c.isoTime(spec.endsAt),
    start_clock: localClock(c.params.timezone, spec.startsAt),
    end_clock: end,
    active: spec.startsAt <= now && now < spec.endsAt,
    ...(spec.effects.note ? { note: text.note } : {}),
    ...(isDatedEvent(spec.defId) ? { status: now < spec.startsAt ? 'upcoming' : now < spec.endsAt ? 'active' : 'ended' } as const : {}),
    ...(extras?.length ? { activities: extras.map(id => ({
      id, name: word(lang, activities, id, findCalendarActivityDef(id)?.name ?? id),
    })) } : {}),
    ...(stamp ? { limited_stamp: {
      stamp_id: stamp.stampId,
      title: word(lang, stampTitles, stamp.stampId, stamp.title),
      motif: word(lang, stampMotifs, stamp.stampId, stamp.motif),
      ink_color: stamp.inkColor,
      emblem: stamp.emblem,
    } } : {}),
  };
}

function toPulseItem(spec: ExpandedCalendarSpec, now: number): CityPulseCalendarItem {
  const p = place(spec.placeId);
  return {
    instance_id: spec.instanceId,
    def_id: spec.defId,
    business_date: spec.businessDate,
    title: spec.title,
    summary: spec.summary,
    place_id: spec.placeId,
    place_name: p?.name ?? spec.placeId,
    area: p?.area ?? '',
    starts_at_ms: spec.startsAt,
    ends_at_ms: spec.endsAt,
    active: spec.startsAt <= now && now < spec.endsAt,
  };
}

/** 公开视图与 /city 首页「本周」日历（从今天起连续 7 天，只读）。 */
export function calendarWeekView(c: CityService, now: number = c.now(), days = 7, viewer?: CalendarViewer, lang: Lang = 'zh'): CalendarPublicItem[] {
  if (!c.calendarEffective) return [];
  const count = Math.max(1, Math.min(14, Math.floor(days)));
  const startDay = auctionBusinessDate(c.params.timezone, now);
  const items: CalendarPublicItem[] = [];
  for (let i = 0; i < count; i++) {
    const day = i === 0 ? startDay : nextDate(startDay, i);
    for (const spec of readCalendarDaySpecs(c, day, viewer)) {
      items.push(toPublicItem(c, spec, now, lang));
    }
  }
  return items;
}

/**
 * 本人视图 upcoming 日历摘要：最多 2 条，涵盖今明两天内尚未结束的场次（正在进行或即将开始）。
 * 字段尽量紧凑，守护本人视图 4.5KB 硬预算。
 */
export function calendarUpcomingForSelf(
  c: CityService,
  now: number = c.now(),
  maxItems = SELF_UPCOMING_MAX_ITEMS,
  viewer?: CalendarViewer,
): CalendarSelfUpcomingItem[] {
  if (!c.calendarEffective) return [];
  const cap = Math.max(0, Math.min(SELF_UPCOMING_MAX_ITEMS, Math.floor(maxItems)));
  if (cap === 0) return [];
  const today = auctionBusinessDate(c.params.timezone, now);
  const tomorrow = nextDate(today, 1);
  const candidates = [...readCalendarDaySpecs(c, today, viewer), ...readCalendarDaySpecs(c, tomorrow, viewer)].filter(
    (s) => s.endsAt > now,
  );
  const isSpecial = (s: ExpandedCalendarSpec): number => {
    const def = findCalendarDef(s.defId);
    return def && def.recurrence.kind !== 'daily' ? 0 : 1;
  };
  candidates.sort(
    (a, b) =>
      Number(isDatedEvent(b.defId)) - Number(isDatedEvent(a.defId)) ||
      a.businessDate.localeCompare(b.businessDate) ||
      isSpecial(a) - isSpecial(b) ||
      a.startsAt - b.startsAt ||
      a.endsAt - b.endsAt ||
      a.instanceId.localeCompare(b.instanceId),
  );
  return candidates.slice(0, cap).map((spec) => {
    const p = place(spec.placeId);
    return {
      id: spec.instanceId,
      ...(isDatedEvent(spec.defId) ? { business_date: spec.businessDate } : {}),
      def_id: spec.defId,
      title: spec.title,
      place_id: spec.placeId,
      place_name: p?.name ?? spec.placeId,
      starts_at_ms: spec.startsAt,
      ends_at_ms: spec.endsAt,
      active: spec.startsAt <= now && now < spec.endsAt,
    };
  });
}

/** 桥接 GET /city/bridge/v1/pulse 携带的今天和明天两天日历（只读；关开关时由调用方省略该字段）。 */
export function calendarPulseView(c: CityService, now: number = c.now()): CityPulseCalendar {
  const viewer = { origin: 'house' } as const;
  const today = auctionBusinessDate(c.params.timezone, now);
  const tomorrow = nextDate(today, 1);
  return {
    today: readCalendarDaySpecs(c, today, viewer).map((s) => toPulseItem(s, now)),
    tomorrow: readCalendarDaySpecs(c, tomorrow, viewer).map((s) => toPulseItem(s, now)),
  };
}

/** world_query(what="calendar")：返回今天、明天及本周日历。 */
export function queryCalendar(
  c: CityService,
  opts: { days?: number; date?: string } = {},
  now: number = c.now(),
  viewer?: CalendarViewer,
): Record<string, unknown> {
  const today = auctionBusinessDate(c.params.timezone, now);
  if (opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
    const items = readCalendarDaySpecs(c, opts.date, viewer).map((s) => toPublicItem(c, s, now));
    return {
      at_ms: now,
      date: opts.date,
      items,
      total: items.length,
    };
  }
  const days = opts.days !== undefined ? Math.max(1, Math.min(14, Math.floor(opts.days))) : 7;
  const items = calendarWeekView(c, now, days, viewer);
  return {
    at_ms: now,
    today,
    days,
    upcoming: calendarUpcomingForSelf(c, now, SELF_UPCOMING_MAX_ITEMS, viewer),
    items,
    total: items.length,
  };
}

// ───────────────────────── 定时任务 calendar_tick 与安装 ─────────────────────────

/** Expand both business days and schedule the next tick at the 04:00 boundary. */
export function runCalendarTick(c: CityService, at: number = c.now()): { today: string; tomorrow: string; count: number } {
  const today = auctionBusinessDate(c.params.timezone, at);
  const tomorrow = nextDate(today, 1);
  if (!c.calendarEffective) {
    // A server already running before the announcement must not need a restart.
    const next = c.calendarWindows.find(w => w.from > at);
    if (next) c.reschedule('calendar_tick', CALENDAR_TICK_DEDUPE_KEY, next.from, {});
    return { today, tomorrow, count: 0 };
  }
  const a = expandCalendarDay(c, today, at);
  const b = expandCalendarDay(c, tomorrow, at);
  const nextTickAt = localToUtc(c.params.timezone, tomorrow, AUCTION_DAY_RESET_HOUR, 0);
  c.reschedule('calendar_tick', CALENDAR_TICK_DEDUPE_KEY, Math.max(nextTickAt, at + 60_000), {
    scheduledForDate: tomorrow,
  });
  return { today, tomorrow, count: a.length + b.length };
}

/** 对账核查（只读）：校验已落盘日历实例时间窗合法。 */
export function checkCalendarReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.calendarSchemaReady) return;
  const badWindow = c.db.scalar('SELECT COUNT(*) FROM calendar_instances WHERE ends_at <= starts_at');
  if (badWindow > 0) {
    err('calendar_invalid_window', { count: badWindow });
  }
}

/** 挂载日历模块：注册临时商品提供器、calendar_tick 作业处理器与启动恢复展开钩子。 */
export function installCalendar(c: CityService): void {
  c.calendarTempGoodsProvider = (at, viewer) => calendarTempGoodsByPlaceAt(c, at, viewer);
  if (!c.calendarSchemaReady) return;
  if (c.datedEventsOnly) {
    const tz = c.params.timezone;
    const days = new Set(CALENDAR_CATALOG.flatMap(d => d.recurrence.kind === 'dates' ? d.recurrence.dates : []));
    for (const day of [...days].sort()) {
      const from = localToUtc(tz, nextDate(day, -1), AUCTION_DAY_RESET_HOUR);
      for (const event of expandCalendarDaySpecs(day, tz)) {
        if (isDatedEvent(event.defId)) c.calendarWindows.push({ from, until: event.endsAt });
      }
    }
  }
  c.jobHandlers.set('calendar_tick', (_payload, _job, now) => { runCalendarTick(c, now); });
  c.hooks.recover.push(now => { runCalendarTick(c, now); });
}
