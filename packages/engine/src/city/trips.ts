/**
 * 城市里的行程（规格 3.10）。
 *
 * 地点之间的移动一律是「行程」：步行到车站 → 乘车 → 步行到目的地。没有坐标、没有导航租约。
 * 行程一旦出发就是服务器的持久作业（scheduled_jobs 的 trip_leg）：每一段的出发和到达时刻在出发时就定下，
 * 没有人在线也照常到站；引擎重启后按 due_at 补跑，每一段的事件时间仍是原定的到达时刻。
 * 票价在上车时从随身钱包扣，原因键 trip:<trip_id>:leg:<n> 永久唯一，补跑不会重复扣费。
 *
 * 位置只由这个模块写（residents.place_id / trip_id）；进城、出城那两处在 residents.ts 和 visits.ts 里，也只调这里的函数。
 */
import { advanceOnboarding } from './onboarding.js';
import { viewValue } from './view-cache.js';
import { invalidateHome } from './home-watch.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { hasCalendarOpenOverrideAt } from './calendar.js';
import { formatKongbi } from './currency.js';
import { noteMicroEvent } from './micro-events.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import {
  EAST_FLOWER_JAZZ,
  EAST_TEAHOUSE,
  FARE_RULE_VERSION,
  FROZEN_TRANSIT_EDGE_IDS,
  HOUSE_ENTRANCE,
  HOUSE_STATION,
  NORTH_BOATHOUSE,
  POTTERY_QUARTER,
  RYOKOBOU_GALLERY,
  SKYPORT_PIER,
  TRANSIT_DEFAULT_HOURS,
  WAVE3_STAGE_A_PLACE_IDS,
  WAVE3_STAGE_B_PLACE_IDS,
  area,
  clockMinutes,
  effectiveEdgeOpenness,
  hasParallelTransitEdges,
  homeward,
  isTransitLegMode,
  openAt,
  place,
  planRoute,
  station,
  transitEdgeBetween,
  transitEdgeById,
  transitEdgeOpenAt,
  wave3StageAEvacuationPlace,
  type AreaId,
  type LegMode,
  type LegPlan,
  type Place,
  type PlanRouteOptions,
  type RoutePlan,
  type TransitHours,
} from './catalog.js';
import { recordPlaceVisit } from './activities.js';
import { CityError, cityPrecondition, type CityErrorCode } from './errors.js';
import { notifyHouseDoorPassage, notifyNeighborHubPassage } from './housing-door.js';
import { postalWalk, postActive } from './xmas-post-state.js';
import { TRANSIT, ledger, purseOf, walletOfAccount } from './ledger.js';
import { onResidentEnteredOwnerRoom, resolveResidentDateArrival } from './owner-dates.js';
import { card } from './residents.js';
import { wave3StageAOpenFor, wave3StageBOpenFor, type CityResident, type CityService } from './service.js';
import { wakeTracesSummary } from './traces.js';
import {
  addWalk,
  afterMove,
  completeStationDeparture,
  executeGroceryErrand,
  lastTrainSafeDepartMs,
  openVisitOf,
  outboxPurchase,
  progress,
  settle,
  transitWindowAt,
  visitById,
  wake,
  type VisitPlan,
  type VisitRow,
} from './visits.js';
import { visitFundingOf } from './wallet-migration.js';
import { isRainCode, isRaining, isTransitWeatherSuspended, weatherOf } from './weather.js';

const MISSED_LAST_TRAIN_NOTE = '错过终电（铁道夜间停运），已按夜间无列车兜底归家，未搭乘停运列车、未扣回程车费。';

/** 按当前城市实例的功能开关、居民准入（D4）与气象态构建动态子图寻路选项（AD-6 / 合同 C-03 §3.4 / Wave 3 Stage A）。 */
export function planRouteOptionsFor(
  c: CityService,
  extra?: PlanRouteOptions,
  resident?: Pick<CityResident, 'origin'> | null,
): PlanRouteOptions {
  const extraCanUse = extra?.canUseEdge;
  return {
    ...extra,
    allowMultimodal: extra?.allowMultimodal ?? c.transitMultimodalEnabled,
    allowCataloged: extra?.allowCataloged ?? false,
    includeWave3StageA: extra?.includeWave3StageA ?? wave3StageAOpenFor(c, resident),
    includeWave3StageB: extra?.includeWave3StageB !== false && wave3StageBOpenFor(c, resident),
    canUseEdge: (edge) => !isTransitWeatherSuspended(c, edge) && (extraCanUse ? extraCanUse(edge) : true),
  };
}

/** 小屋回程统一走铁道，水巴收班或停航不影响返程预留、终电与实际扣费。 */
export function houseReturnOptions(c: CityService): PlanRouteOptions {
  const house = { origin: 'house' } as const;
  return {
    includeWave3StageA: wave3StageAOpenFor(c, house),
    includeWave3StageB: wave3StageBOpenFor(c, house),
    allowMultimodal: false,
  };
}

export function visitHomeward(c: CityService, fromId: string): { fareYen: number; minutes: number } {
  return homeward(fromId, houseReturnOptions(c));
}

/** 按当前城市开关与天气子图规划路线。 */
export function planRouteFor(
  c: CityService,
  fromId: string,
  toId: string,
  extra?: PlanRouteOptions,
  resident?: Pick<CityResident, 'origin'> | null,
): RoutePlan | null {
  const opts = toId === HOUSE_ENTRANCE ? { ...extra, ...houseReturnOptions(c) } : extra;
  // Reuse the default graph path for preflight and exits. Custom edge filters
  // bypass the cache. Time and individual fare adjustments still run afterwards.
  const plan = () => planRoute(fromId, toId, planRouteOptionsFor(c, opts, resident));
  return extra ? plan() : viewValue(c, `route:${resident?.origin}:${fromId}>${toId}`, plan);
}

/**
 * 按具体出发时刻规划路线：若启用多式联运后首选路线含非铁道段（如 07:00–20:00 水上巴士）且此刻不在运营窗内，
 * 自动回退纯铁道路线，避免水巴收班时段误拒仍有铁道可走的跨区行程。
 */
export function planRouteAt(
  c: CityService,
  fromId: string,
  toId: string,
  at: number,
  extra?: PlanRouteOptions,
  resident?: Pick<CityResident, 'origin'> | null,
): RoutePlan | null {
  let primary = planRouteFor(c, fromId, toId, extra, resident);
  if (!primary) return null;
  if (primary.legs.some((l) => l.mode !== 'walk' && l.mode !== 'train') && !routeTransitCheck(c, primary, at).ok) {
    const railAlt = planRouteFor(c, fromId, toId, { ...extra, allowMultimodal: false }, resident);
    if (railAlt) primary = railAlt;
  }
  return postActive(c, at) ? postalWalk(c, resident, primary, at, routeTransitCheck(c, primary, at).ok) : primary;
}

export interface Leg {
  n: number;
  mode: LegMode;
  from: string;
  to: string;
  line?: string;
  /** 平行边或非铁路交通段精确边 ID（供 transitEdgeById O(1) 校验） */
  edge_id?: string;
  minutes: number;
  fare_yen: number;
  depart_at_ms: number;
  arrive_at_ms: number;
  rule_version: string;
  /** 耗时和票价都是模拟值，不是真实时刻表和实时运价 */
  source: 'simulated';
}

export interface TripRow {
  trip_id: string;
  resident_id: string;
  visit_id: string | null;
  purpose: 'travel' | 'return' | 'go_home';
  from_place: string;
  to_place: string;
  legs_json: string;
  leg_index: number;
  status: 'running' | 'arrived' | 'stopped' | 'cancelled' | 'diverted';
  stop_reason: string | null;
  started_at: number;
  ends_at: number;
  finished_at: number | null;
  rule_version: string;
  source: string;
}

export const legsOf = (t: TripRow): Leg[] => parseJson<Leg[]>(t.legs_json, []);

/**
 * V2.3（§4.3）：为在途 read_item 生成扉页批注的位置标注（线路或路段），绝不泄露隐藏节点（小屋门口、私有住处、私密包间）。
 *  - 铁道乘车段：`<线路名>（<出发站>→<到达站>）`（车站均为公开节点）；
 *  - 公开步行段：两端均为非隐藏地点时记 `步行（<起点名>→<终点名>）`；
 *  - 含隐藏端点的步行段：仅记 `<片区名>步行途中`（或兜底 `步行途中`）。
 */
export function describeTransitLegForFlyleaf(trip: TripRow): string {
  const legs = legsOf(trip);
  const cur = legs[trip.leg_index] ?? legs[0];
  if (!cur) return '途中';
  if (isTransitLegMode(cur.mode)) {
    const fromName = place(cur.from)?.name ?? cur.from;
    const toName = place(cur.to)?.name ?? cur.to;
    const edge = cur.edge_id ? transitEdgeById(cur.edge_id) : transitEdgeBetween(cur.from, cur.to);
    const defaultLabel = cur.mode === 'ferry' ? '水上巴士' : cur.mode === 'airship' ? '飞艇' : '电车';
    const line = cur.line ?? edge?.line ?? defaultLabel;
    return `${line}（${fromName}→${toName}）`;
  }
  const fp = place(cur.from);
  const tp = place(cur.to);
  if (fp && !fp.hidden && tp && !tp.hidden) {
    return `步行（${fp.name}→${tp.name}）`;
  }
  const areaId =
    (fp && !fp.hidden ? fp.area : undefined) ??
    (tp && !tp.hidden ? tp.area : undefined) ??
    fp?.area ??
    tp?.area;
  const areaName = areaId ? (area(areaId)?.name ?? '') : '';
  return areaName ? `${areaName}步行途中` : '步行途中';
}

export function runningTrip(c: CityService, residentId: string): TripRow | undefined {
  return c.db.get<TripRow & Row>("SELECT * FROM trips WHERE resident_id = ? AND status = 'running'", residentId);
}

/** 关闸后的在途视图只显示实际还能走的路段。原始行程留给到站作业和对账。 */
export function visibleRunningTrip(c: CityService, r: CityResident): TripRow | undefined {
  const trip = runningTrip(c, r.resident_id);
  if (!trip || (!WAVE3_STAGE_B_PLACE_IDS.has(trip.from_place) && !WAVE3_STAGE_B_PLACE_IDS.has(trip.to_place)) ||
      wave3StageBOpenFor(c, r)) return trip;
  const from = place(trip.from_place);
  const dest = place(trip.to_place);
  const legs = legsOf(trip);
  const leg = legs[trip.leg_index]!;
  if (from?.wave3StageB) {
    trip.from_place = disabledFallbackStation(c, from, r);
    legs[0]!.from = trip.from_place;
  }
  if (dest?.wave3StageB) {
    trip.to_place = disabledTripStop(c, r, leg.to, dest);
    trip.ends_at = leg.arrive_at_ms;
    leg.to = trip.to_place;
    legs.length = trip.leg_index + 1;
  }
  return { ...trip, legs_json: JSON.stringify(legs) };
}

/** 回程预留按哪个地点算：站着就是脚下，在路上就是这趟行程的目的地（这一路的车费已经算进行程了）。 */
export function contextPlace(c: CityService, r: CityResident): string {
  if (r.place_id) return r.place_id;
  return visibleRunningTrip(c, r)?.to_place ?? HOUSE_ENTRANCE;
}

/** 本次访问/动作对应的资金账户：室友访问中按创建时固化的 funding_account，其余居民走个人随身钱包。 */
export function activeFundingAccount(c: CityService, r: CityResident, visit?: VisitRow | null): string {
  const v = visit !== undefined ? visit : r.origin === 'house' ? (openVisitOf(c, r.resident_id) ?? null) : null;
  if (v) return visitFundingOf(c, v).funding_account;
  return purseOf(r.resident_id);
}

/** 这位居民现在能花多少钱。室友在访问期间要留出回小屋门口的车费（规格 3.5、3.6），并严格按本次访问固化的资金账户计算。 */
export function spendable(c: CityService, r: CityResident, visit?: VisitRow | null): { yen: number; returnReserveYen: number } {
  const v = visit !== undefined ? visit : r.origin === 'house' ? (openVisitOf(c, r.resident_id) ?? null) : null;
  const fundingAccount = v ? visitFundingOf(c, v).funding_account : purseOf(r.resident_id);
  const w = walletOfAccount(c, fundingAccount);
  if (r.origin === 'house' && v) {
    const reserve = visitHomeward(c, contextPlace(c, r)).fareYen;
    return { yen: Math.max(0, w.available - reserve), returnReserveYen: reserve };
  }
  return { yen: Math.max(0, w.available), returnReserveYen: 0 };
}

// Auction escrow has already left the purse. Include it on both sides of the
// displayed balance, never in the ledger or the amount available for purchases.
export function residentWalletView(c: CityService, r: CityResident, visit: VisitRow | null = null) {
  const w = walletOfAccount(c, activeFundingAccount(c, r, visit));
  const can = spendable(c, r, visit);
  const auction = r.origin === 'house' ? 0 : c.db.scalar(
    "SELECT coalesce(sum(held_yen),0) FROM venue_auction_bids WHERE resident_id=? AND status='active'", r.resident_id);
  return {
    yen: w.balance + auction, held_yen: w.held + auction, spendable_yen: can.yen,
    ...(auction > 0 ? { auction_held_yen: auction } : {}),
    ...(visit ? { return_reserve_yen: can.returnReserveYen } : {}),
  };
}

/** 这个地点这一刻开不开（营业时间 + 星期公休 + 日历临时开放时段 + 雨天策略）。 */
export function placeOpen(c: CityService, p: Place, at: number, viewer?: Pick<CityResident, 'origin'> | null): { open: boolean; why?: 'closed_hours' | 'closed_rain' } {
  const weekday = localParts(c.params.timezone, at).weekday;
  if (!openAt(p, c.minuteOfDay(at), weekday) && !hasCalendarOpenOverrideAt(c, p.id, at, viewer ?? undefined)) {
    return { open: false, why: 'closed_hours' };
  }
  if (p.rain === 'closed' && isRaining(c, p.area)) return { open: false, why: 'closed_rain' };
  return { open: true };
}

/** 能不能进这个地点：开着、没满。车站和小屋门口总能进。 */
function canEnter(c: CityService, p: Place, at: number, viewer: CityResident): { ok: true } | { ok: false; reason: string; message: string } {
  const o = placeOpen(c, p, at, viewer);
  if (!o.open) return o.why === 'closed_rain' ? { ok: false, reason: 'place_closed_rain', message: `下雨了，${p.name}暂时不开放。` } : { ok: false, reason: 'place_closed', message: `${p.name}那个时候不营业。` };
  if (c.headcount(p.id) >= p.capacity) return { ok: false, reason: 'place_full', message: `${p.name}现在满了。` };
  return { ok: true };
}

export interface TripView {
  trip_id: string;
  purpose: 'travel' | 'return' | 'go_home';
  from: string;
  to: string;
  status: TripRow['status'];
  started_at_ms: number;
  ends_at_ms: number;
  fare_yen: number;
  minutes: number;
  leg_index: number;
  legs: Leg[];
  /** 当前正处于铁道乘车段时：同线路同方向重叠时间窗内的匿名同行乘客数（不含自己） */
  same_car_travellers?: number;
  /** 当前正处于铁道乘车段时：克制的匿名车厢环境切片 */
  car_ambiance?: string;
  source: 'simulated';
  rule_version: string;
}

/** 检查一条路线在 departAtMs 出发时，其所有跨区乘车段上车时刻是否均处于模拟运营时间窗内（优先按 edgeId O(1) 查边）。 */
export function routeTransitCheck(
  c: CityService,
  route: RoutePlan,
  departAtMs: number,
): { ok: true } | { ok: false; leg: LegPlan; boardAtMs: number; hours: TransitHours; line: string | null } {
  let curMs = departAtMs;
  for (const leg of route.legs) {
    if (isTransitLegMode(leg.mode)) {
      const check = transitEdgeOpenAt(leg.from, leg.to, c.minuteOfDay(curMs), leg.edgeId);
      if (!check.open) {
        return {
          ok: false,
          leg,
          boardAtMs: curMs,
          hours: check.hours,
          line: leg.line ?? check.edge?.line ?? null,
        };
      }
    }
    curMs += leg.minutes * 60_000;
  }
  return { ok: true };
}

/**
 * 校验一段尚未持久化上车的跨区乘车段此刻是否仍可实际登车：
 *  1. 计划上车时刻本身须在模拟运营窗内（plannedWin.open）；
 *  2. 实际处理时刻（effectiveNow = max(depart_at_ms, c.now())）须在运营窗内；
 *  3. 实际处理时刻不得跨过该计划班次所属运营日的终电收班线（effectiveNow < plannedWin.closeMs），
 *     防止在步行去车站途中停机、跨过终电后恢复时补记未曾发车的终电并误扣模拟票价。
 */
function canBoardTrainLegNow(
  c: CityService,
  leg: { from: string; to: string; depart_at_ms: number; edge_id?: string },
  actualNow: number = c.now(),
): boolean {
  const edge = (leg.edge_id ? transitEdgeById(leg.edge_id) : undefined) ?? transitEdgeBetween(leg.from, leg.to);
  const hours = edge?.hours ?? TRANSIT_DEFAULT_HOURS;
  const plannedWin = transitWindowAt(c.params.timezone, hours, leg.depart_at_ms);
  if (!plannedWin.open) return false;
  const effectiveNow = Math.max(leg.depart_at_ms, actualNow);
  if (!transitEdgeOpenAt(leg.from, leg.to, c.minuteOfDay(effectiveNow), leg.edge_id).open) return false;
  if (effectiveNow >= plannedWin.closeMs) return false;
  return true;
}

/**
 * 判断一条回程路线在有效动身时刻 effectiveAt 是否已错过终电（或当前处于停运期）：
 * 纯步行回程恒返回 false；含跨区乘车段时，若当前在停运窗、或相较原排程时刻 scheduledAt 已跨过当晚终电收班线，返回 true。
 */
export function routeReturnMissedLastTrain(
  c: CityService,
  route: RoutePlan,
  effectiveAt: number,
  scheduledAt?: number,
): boolean {
  if (!route.legs.some((l) => isTransitLegMode(l.mode))) return false;
  if (!routeTransitCheck(c, route, effectiveAt).ok) return true;
  if (scheduledAt !== undefined && scheduledAt < effectiveAt) {
    let curSched = scheduledAt;
    for (const leg of route.legs) {
      if (isTransitLegMode(leg.mode)) {
        const edge = (leg.edgeId ? transitEdgeById(leg.edgeId) : undefined) ?? transitEdgeBetween(leg.from, leg.to);
        const hours = edge?.hours ?? TRANSIT_DEFAULT_HOURS;
        const win = transitWindowAt(c.params.timezone, hours, curSched);
        if (!win.open || effectiveAt >= win.closeMs) return true;
      }
      curSched += leg.minutes * 60_000;
    }
  }
  return false;
}

function carAmbiance(minuteOfDay: number, count: number): string {
  const lateNight = minuteOfDay >= 23 * 60 + 30 || minuteOfDay < 20;
  if (lateNight) {
    if (count === 0) return '终电前的车厢很安静，窗外只有掠过的街灯。';
    if (count <= 2) return '深夜的车厢里零星坐着几位同路乘客，各自安静看窗外。';
    return '赶末班车的乘客陆续上车，车厢里只有低低的轨道声。';
  }
  if (minuteOfDay >= 300 && minuteOfDay < 7 * 60) {
    return count === 0 ? '清晨的首班车厢空荡安静，晨光刚漫过窗沿。' : '早班电车上有几位早起的同路乘客，彼此安静擦肩。';
  }
  if (count === 0) return '这节车厢此刻很空，只有电车摇晃的节拍。';
  if (count <= 2) return '同一节车厢里有几位同向乘客，短暂同行、互不打扰。';
  return '车厢里有不少同向出行的乘客，随着报站声安静流动。';
}

/** 计算当前乘车段的只读匿名同车厢切片（仅在同一线路、同一有向区段、重叠时间窗且在城 running 时计数）。 */
function sameCarSlice(c: CityService, t: TripRow, legs: Leg[], at: number): { count: number; ambiance: string } | null {
  if (t.status !== 'running') return null;
  const cur = legs[t.leg_index];
  if (!cur || !isTransitLegMode(cur.mode) || at < cur.depart_at_ms || at >= cur.arrive_at_ms) return null;
  const rows = c.db.all<{ resident_id: string; leg_index: number; legs_json: string } & Row>(
    `SELECT t.resident_id AS resident_id, t.leg_index AS leg_index, t.legs_json AS legs_json
     FROM trips t
     JOIN residents r ON r.resident_id = t.resident_id
     WHERE t.status = 'running' AND r.in_city = 1 AND t.resident_id <> ?`,
    t.resident_id,
  );
  const peers = new Set<string>();
  for (const row of rows) {
    const ol = parseJson<Leg[]>(row.legs_json, [])[row.leg_index];
    if (!ol || !isTransitLegMode(ol.mode)) continue;
    if ((ol.line ?? '') !== (cur.line ?? '') || ol.from !== cur.from || ol.to !== cur.to) continue;
    if (at < ol.depart_at_ms || at >= ol.arrive_at_ms) continue;
    if (ol.depart_at_ms < cur.arrive_at_ms && ol.arrive_at_ms > cur.depart_at_ms) {
      peers.add(row.resident_id);
    }
  }
  return { count: peers.size, ambiance: carAmbiance(c.minuteOfDay(at), peers.size) };
}

export function tripView(t: TripRow, c?: CityService, at?: number): TripView {
  const legs = legsOf(t);
  const slice = c ? sameCarSlice(c, t, legs, at ?? c.now()) : null;
  return {
    trip_id: t.trip_id,
    purpose: t.purpose,
    from: t.from_place,
    to: t.to_place,
    status: t.status,
    started_at_ms: t.started_at,
    ends_at_ms: t.ends_at,
    fare_yen: legs.reduce((n, l) => n + l.fare_yen, 0),
    minutes: legs.reduce((n, l) => n + l.minutes, 0),
    leg_index: t.leg_index,
    legs,
    ...(slice ? { same_car_travellers: slice.count, car_ambiance: slice.ambiance } : {}),
    source: 'simulated',
    rule_version: t.rule_version,
  };
}

/** 推算地点下次营业开始时刻（支持分段营业与星期公休）；此刻已营业或无营业时间返回 undefined。 */
export function nextPlaceOpenMs(c: CityService, p: Place, at: number): number | undefined {
  const windows = p.hourWindows && p.hourWindows.length > 0 ? p.hourWindows : p.hours ? [p.hours] : [];
  if (windows.length === 0) return undefined;
  const lp = localParts(c.params.timezone, at);
  if (openAt(p, lp.hour * 60 + lp.minute, lp.weekday)) return undefined;
  // 按日推进（最多 8 天）同时兼容分段营业（如拉面店午休后 17:00）与星期公休（周一/周四）
  for (let offset = 0; offset <= 7; offset++) {
    const dateStr = offset === 0 ? lp.date : nextDate(lp.date, offset);
    const weekday = (lp.weekday + offset) % 7;
    if (p.closedWeekdays && p.closedWeekdays.includes(weekday)) continue;
    for (const w of windows) {
      const openMin = clockMinutes(w.open);
      const cand = localToUtc(c.params.timezone, dateStr, Math.floor(openMin / 60), openMin % 60);
      if (cand > at) return cand;
    }
  }
  return undefined;
}

/** 推算铁道下次首班车发车时刻。 */
export function nextTransitOpenMs(c: CityService, hours: TransitHours, at: number): number | undefined {
  const firstMin = clockMinutes(hours.first);
  const lp = localParts(c.params.timezone, at);
  const fh = Math.floor(firstMin / 60);
  const fm = firstMin % 60;
  const todayFirst = localToUtc(c.params.timezone, lp.date, fh, fm);
  if (todayFirst > at) return todayFirst;
  return localToUtc(c.params.timezone, nextDate(lp.date, 1), fh, fm);
}

/** 推算指定片区预计转晴时刻（优先取自研天象的 clear_window_at_ms，再查逐小时预报）。 */
export function nextRainClearMs(c: CityService, areaId: AreaId, at: number): number | undefined {
  const snap = weatherOf(c, areaId);
  if (!snap) return undefined;
  if (typeof snap.clear_window_at_ms === 'number' && snap.clear_window_at_ms > at) {
    return snap.clear_window_at_ms;
  }
  for (const h of snap.hourly) {
    if (h.at_ms <= at) continue;
    const raining = h.rain !== undefined ? h.rain : isRainCode(h.code, h.precip_mm);
    if (!raining) return h.at_ms;
  }
  return undefined;
}

/** 推算世界时区下一个自然日 00:00（供每日配额类阻断提供 until_ms）。 */
export function nextDayStartMs(c: CityService, at: number): number {
  const lp = localParts(c.params.timezone, at);
  return localToUtc(c.params.timezone, nextDate(lp.date, 1), 0, 0);
}

export interface TripPreflightIssue {
  code: CityErrorCode;
  reason?: string;
  say: string;
  until_ms?: number;
  data?: Record<string, unknown>;
}

/** 只读预检出发条件（供能力注册表 travel / go_home 复用；绝不写库、不消耗随机源）。 */
export function preflightStartTrip(
  c: CityService,
  r: CityResident,
  toId: string,
  at: number,
  visit: VisitRow | null,
  purpose: 'travel' | 'go_home' = 'travel',
): TripPreflightIssue | null {
  const fromId = r.place_id;
  if (!fromId || r.trip_id) {
    const curTrip = runningTrip(c, r.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到了再说。',
      ...(curTrip ? { until_ms: curTrip.ends_at } : {}),
    };
  }
  if (fromId === toId) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'already_here',
      say: purpose === 'go_home' ? '你已经在自己家里了。' : '你已经在这里了。',
    };
  }
  const route = planRouteAt(c, fromId, toId, at, undefined, r);
  const dest = place(toId);
  if (!route || !dest || isDisabledDestination(c, dest, r)) return { code: 'NOT_FOUND', say: '没有这个地方，或者现在去不了。' };
  const transitCheck = routeTransitCheck(c, route, at);
  if (!transitCheck.ok) {
    const until = nextTransitOpenMs(c, transitCheck.hours, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'transit_closed_night',
      say: `现在电车已经停运了（首班 ${transitCheck.hours.first}，末班 ${transitCheck.hours.last}）。同片区步行和全天开放的地方照常能去。`,
      ...(until !== undefined ? { until_ms: until } : {}),
      data: {
        line: transitCheck.line,
        from: transitCheck.leg.from,
        to: transitCheck.leg.to,
        board_at_ms: transitCheck.boardAtMs,
        hours: transitCheck.hours,
        source: 'simulated',
      },
    };
  }
  if (purpose === 'travel') {
    const eta = at + route.minutes * 60_000;
    const enter = canEnter(c, dest, eta, r);
    if (!enter.ok) {
      const visitPlan = visit ? parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan) : null;
      const bypassFullForDate =
        enter.reason === 'place_full' &&
        Boolean(resolveResidentDateArrival(c, r, dest.id, visitPlan?.owner_date_id ?? null, eta));
      if (!bypassFullForDate) {
        const until =
          enter.reason === 'place_closed_rain'
            ? nextRainClearMs(c, dest.area, at)
            : enter.reason === 'place_closed'
              ? nextPlaceOpenMs(c, dest, eta)
              : undefined;
        return {
          code: 'PRECONDITION_FAILED',
          reason: enter.reason,
          say: enter.message,
          ...(until !== undefined ? { until_ms: until } : {}),
          data: { place: toId },
        };
      }
    }
    if (visit) {
      const guard = lastTrainSafeDepartMs(c, toId, at, eta);
      if (guard && eta > guard.departByMs) {
        const returnTrain = planRouteFor(c, toId, HOUSE_ENTRANCE, undefined, r)?.legs.find((l) => isTransitLegMode(l.mode));
        const returnEdge = returnTrain?.edgeId
          ? transitEdgeById(returnTrain.edgeId)
          : returnTrain
            ? transitEdgeBetween(returnTrain.from, returnTrain.to)
            : undefined;
        const hours = returnEdge?.hours ?? TRANSIT_DEFAULT_HOURS;
        const until = nextTransitOpenMs(c, hours, at);
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'last_train_cutoff',
          say: c.housingEffective
            ? '太晚了，过去之后就赶不上回自己家的末班电车了。'
            : '太晚了，过去之后就赶不上回日和坂的末班电车了。',
          ...(until !== undefined ? { until_ms: until } : {}),
          data: {
            destination: toId,
            eta_ms: eta,
            safe_depart_by_ms: guard.departByMs,
            last_train_close_ms: guard.closeMs,
            source: 'simulated',
          },
        };
      }
    }
  }
  const fundingAccount = activeFundingAccount(c, r, visit);
  const w = walletOfAccount(c, fundingAccount);
  const reserve = purpose === 'travel' && visit ? visitHomeward(c, toId).fareYen : 0;
  if (w.available < route.fareYen) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'insufficient_funds',
      say: purpose === 'go_home'
        ? `回家的车费不够：回${dest.name}要 ${formatKongbi(route.fareYen)}，你手上能动的只有 ${formatKongbi(w.available)}。`
        : `车费不够：去${dest.name}要 ${formatKongbi(route.fareYen)}，你手上能动的只有 ${formatKongbi(w.available)}。`,
      data: { fare_yen: route.fareYen },
    };
  }
  if (w.available - route.fareYen < reserve) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'return_fare_reserved',
      say: `去了就回不了家：去${dest.name}要 ${formatKongbi(route.fareYen)}，从那里回家还要留 ${formatKongbi(reserve)}。`,
      data: { fare_yen: route.fareYen, return_reserve_yen: reserve },
    };
  }
  return null;
}

/**
 * 出发。调用方保证居民站在某个地点、没有进行中的行程。
 * 铁道运营时间窗按每段乘车的计划上车时刻（board_at_ms）对 travel、go_home 与 return 一致生效，停运时段绝不新发列车；
 * purpose=travel 时额外检查目的地（到达时刻营业、现在没满）、室友终电安全返家余量及回程车费预留；
 * purpose=go_home 为外来居民回自己家的独立行程，按正常票价扣费，不走室友免车费兜底。
 */
export function startTrip(
  c: CityService,
  r: CityResident,
  toId: string,
  purpose: 'travel' | 'return' | 'go_home',
  at: number,
  visit: VisitRow | null,
): TripRow {
  const fromId = r.place_id;
  if (!fromId || r.trip_id) throw cityPrecondition('你还在路上，到了再说。', 'in_transit');
  if (fromId === toId) {
    throw cityPrecondition(purpose === 'go_home' ? '你已经在自己家里了。' : '你已经在这里了。', 'already_here');
  }
  const route = planRouteAt(c, fromId, toId, at, undefined, r);
  const dest = place(toId);
  if (!route || !dest || isDisabledDestination(c, dest, r)) throw new CityError('NOT_FOUND', '没有这个地方，或者现在去不了。');
  const transitCheck = routeTransitCheck(c, route, at);
  if (!transitCheck.ok) {
    throw cityPrecondition(
      `现在电车已经停运了（首班 ${transitCheck.hours.first}，末班 ${transitCheck.hours.last}）。同片区步行和全天开放的地方照常能去。`,
      'transit_closed_night',
      {
        line: transitCheck.line,
        from: transitCheck.leg.from,
        to: transitCheck.leg.to,
        board_at_ms: transitCheck.boardAtMs,
        hours: transitCheck.hours,
        source: 'simulated',
      },
    );
  }
  if (purpose === 'travel') {
    const eta = at + route.minutes * 60_000;
    const enter = canEnter(c, dest, eta, r);
    if (!enter.ok) {
      const visitPlan = visit ? parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan) : null;
      const bypassFullForDate =
        enter.reason === 'place_full' &&
        Boolean(resolveResidentDateArrival(c, r, dest.id, visitPlan?.owner_date_id ?? null, eta));
      if (!bypassFullForDate) {
        throw cityPrecondition(enter.message, enter.reason, { place: toId });
      }
    }
    if (visit) {
      const guard = lastTrainSafeDepartMs(c, toId, at, eta);
      if (guard && eta > guard.departByMs) {
        throw cityPrecondition(
          c.housingEffective
            ? '太晚了，过去之后就赶不上回自己家的末班电车了。'
            : '太晚了，过去之后就赶不上回日和坂的末班电车了。',
          'last_train_cutoff',
          {
            destination: toId,
            eta_ms: eta,
            safe_depart_by_ms: guard.departByMs,
            last_train_close_ms: guard.closeMs,
            source: 'simulated',
          },
        );
      }
    }
    const fundingAccount = activeFundingAccount(c, r, visit);
    const w = walletOfAccount(c, fundingAccount);
    const reserve = visit ? visitHomeward(c, toId).fareYen : 0;
    if (w.available < route.fareYen) throw cityPrecondition(`车费不够：去${dest.name}要 ${formatKongbi(route.fareYen)}，你手上能动的只有 ${formatKongbi(w.available)}。`, 'insufficient_funds', { fare_yen: route.fareYen });
    if (w.available - route.fareYen < reserve) {
      throw cityPrecondition(`去了就回不了家：去${dest.name}要 ${formatKongbi(route.fareYen)}，从那里回家还要留 ${formatKongbi(reserve)}。`, 'return_fare_reserved', { fare_yen: route.fareYen, return_reserve_yen: reserve });
    }
  } else if (purpose === 'go_home') {
    // 外来居民回家走正常票价校验，不复用室友 return 的免兜底分支
    const fundingAccount = activeFundingAccount(c, r, visit);
    const w = walletOfAccount(c, fundingAccount);
    if (w.available < route.fareYen) {
      throw cityPrecondition(
        `回家的车费不够：回${dest.name}要 ${formatKongbi(route.fareYen)}，你手上能动的只有 ${formatKongbi(w.available)}。`,
        'insufficient_funds',
        { fare_yen: route.fareYen },
      );
    }
  }
  let t = at;
  const scope = c.catalogScope(r);
  const legs: Leg[] = route.legs.map((l, n) => {
    const depart = t;
    t += l.minutes * 60_000;
    const includeEdgeId = Boolean(
      l.edgeId &&
        (!FROZEN_TRANSIT_EDGE_IDS.has(l.edgeId) ||
          l.mode !== 'train' ||
          hasParallelTransitEdges(l.from, l.to, scope)),
    );
    return {
      n,
      mode: l.mode,
      from: l.from,
      to: l.to,
      ...(l.line ? { line: l.line } : {}),
      ...(includeEdgeId ? { edge_id: l.edgeId } : {}),
      minutes: l.minutes,
      fare_yen: l.fareYen,
      depart_at_ms: depart,
      arrive_at_ms: t,
      rule_version: FARE_RULE_VERSION,
      source: 'simulated' as const,
    };
  });
  const tripId = c.id('trip');
  c.db.run(
    "INSERT INTO trips(trip_id, resident_id, visit_id, purpose, from_place, to_place, legs_json, leg_index, status, started_at, ends_at, rule_version, source) VALUES (?,?,?,?,?,?,?,0,'running',?,?,?,'simulated')",
    tripId,
    r.resident_id,
    visit?.visit_id ?? null,
    purpose,
    fromId,
    toId,
    JSON.stringify(legs),
    at,
    t,
    FARE_RULE_VERSION,
  );
  c.db.run('UPDATE residents SET place_id = NULL, trip_id = ?, revision = revision + 1 WHERE resident_id = ?', tripId, r.resident_id);
  invalidateHome(c, r.resident_id);
  for (const fn of c.hooks.departPlace) fn(r.resident_id, fromId, purpose === 'return' ? 'trip_return' : 'trip_depart', at);
  // 别人只知道「走了」，不知道去哪儿（目的地可能是不公开的节点）
  if (!place(fromId)?.hidden && r.in_city) {
    const others = c.presentAt(fromId).filter((x) => x.resident_id !== r.resident_id);
    c.emitTo(others.map((x) => x.resident_id), 'left', { who: card(r), place: fromId }, at);
  }
  // 室友从栖光馆交接点出发：仅向此刻在栖光馆门前与坂上街口的人投一行，不进全城公开事件
  if (r.origin === 'house' && fromId === HOUSE_ENTRANCE) {
    notifyHouseDoorPassage(c, r, 'out', at);
  }
  // 非匿名住户从所属住宅区街口直接上楼回家：向此刻在街口的人投「回来了」（匿名住户静默）
  if (purpose === 'go_home' && place(toId)?.homeSpec?.hubPlaceId === fromId) {
    notifyNeighborHubPassage(c, r, fromId, 'home', at);
  }
  const trip = c.db.get<TripRow & Row>('SELECT * FROM trips WHERE trip_id = ?', tripId)!;
  if (visit) {
    progress(c, visit, fromId === HOUSE_ENTRANCE ? 'departed' : 'left_place', at, { place: fromId, to: toId, eta_ms: t, purpose });
    afterMove(c, visit, toId);
  }
  c.emitTo([r.resident_id], 'trip_started', { trip: tripView(trip, c, at) }, at);
  beginLeg(c, trip, legs, 0, visit);
  return c.db.get<TripRow & Row>('SELECT * FROM trips WHERE trip_id = ?', tripId)!;
}

/** 开始第 n 段：乘车的那一段在上车时扣票价，然后排到站作业。 */
function beginLeg(c: CityService, trip: TripRow, legs: Leg[], n: number, visit: VisitRow | null): void {
  const leg = legs[n]!;
  const r = c.mustResident(trip.resident_id);
  const isTransit = isTransitLegMode(leg.mode);
  if (isTransit && isDisabledTransitLeg(c, leg, r)) {
    const actualAt = Math.max(leg.depart_at_ms, c.now());
    const fromP = place(leg.from);
    const stopPlace =
      fromP && fromP.type === 'station' && !isDisabledDestination(c, fromP, r)
        ? leg.from
        : disabledFallbackStation(c, fromP ?? place(trip.to_place)!, r);
    stopTrip(c, trip, stopPlace, actualAt, 'place_disabled', visit);
    return;
  }
  if (isTransit && !canBoardTrainLegNow(c, leg, c.now())) {
    const actualAt = Math.max(leg.depart_at_ms, c.now());
    if (trip.purpose === 'return' || (visit && visit.state === 'returning')) {
      const stoppedRes = finishTrip(c, trip, 'stopped', actualAt, leg.from, 'missed_last_train');
      c.emitTo([trip.resident_id], 'trip_stopped', { trip_id: trip.trip_id, place: leg.from, reason: 'missed_last_train' }, actualAt);
      if (visit) {
        progress(c, visit, 'stopped', actualAt, { place: leg.from, reason: 'missed_last_train' });
        completeMissedLastTrainReturn(c, stoppedRes, visit, leg.from, actualAt, {
          emitLeftFromPlace: false,
          recordLeftPlace: false,
        });
      }
      return;
    }
    stopTrip(c, trip, leg.from, actualAt, 'transit_closed_night', visit);
    return;
  }
  if (isTransit && leg.fare_yen > 0) {
    const fundingAccount = activeFundingAccount(c, r, visit);
    const w = walletOfAccount(c, fundingAccount);
    let pay = leg.fare_yen;
    if (trip.purpose === 'return') {
      // 回程用预留的车费。预留额由规则保证够；万一不够（不该发生），有多少付多少，人照样回家，差额记进日志等对账
      if (w.available < pay) {
        c.log(`[city] 回程车费不足：${trip.trip_id} 第 ${n} 段要 ${formatKongbi(pay)}，只有 ${formatKongbi(w.available)}`);
        pay = Math.max(0, w.available);
      }
    } else if (w.available < pay || (visit && w.available - pay < visitHomeward(c, leg.to).fareYen)) {
      // 上车前再确认一次（出发时已经查过，这里只是兜底）：钱不够就不能上车，停在这一站
      stopTrip(c, trip, leg.from, leg.depart_at_ms, 'insufficient_fare', visit);
      return;
    }
    const modeLabel = leg.mode === 'ferry' ? '水上巴士' : leg.mode === 'airship' ? '飞艇' : '电车';
    const posted = pay > 0 && ledger(c, `trip:${trip.trip_id}:leg:${n}`, 'fare', modeLabel, [[fundingAccount, -pay], [TRANSIT, pay]], visit?.visit_id ?? null);
    if (visit && posted) outboxPurchase(c, visit, leg.depart_at_ms, { what: modeLabel, yen: -pay, detail: { line: leg.line ?? null, from: leg.from, to: leg.to, rule_version: leg.rule_version, source: 'simulated' } });
    if (visit) progress(c, visit, 'boarded', leg.depart_at_ms, { line: leg.line ?? null, from: leg.from, to: leg.to, eta_ms: leg.arrive_at_ms, fare_yen: pay });
  }
  c.db.run('UPDATE trips SET leg_index = ? WHERE trip_id = ?', n, trip.trip_id);
  c.schedule('trip_leg', `trip:${trip.trip_id}:leg:${n}`, leg.arrive_at_ms, { tripId: trip.trip_id, n });
}

function finishTrip(c: CityService, trip: TripRow, status: TripRow['status'], at: number, placeId: string, reason: string | null): CityResident {
  c.db.run('UPDATE trips SET status = ?, stop_reason = ?, finished_at = ? WHERE trip_id = ?', status, reason, at, trip.trip_id);
  c.db.run('UPDATE residents SET place_id = ?, trip_id = NULL, revision = revision + 1 WHERE resident_id = ?', placeId, trip.resident_id);
  invalidateHome(c, trip.resident_id);
  return c.mustResident(trip.resident_id);
}

export function announceArrival(c: CityService, r: CityResident, placeId: string, at: number): void {
  if (place(placeId)?.hidden || !r.in_city) return;
  const others = c.presentAt(placeId).filter((x) => x.resident_id !== r.resident_id);
  c.emitTo(others.map((x) => x.resident_id), 'arrived', { who: card(r), place: placeId }, at);
}

/** 行程中途停下（钱不够上车或遇夜间停运）：人留在这一段的起点；若已离开原出发点，记录停靠处的熟客事实。 */
function stopTrip(c: CityService, trip: TripRow, placeId: string, at: number, reason: string, visit: VisitRow | null): void {
  const r = finishTrip(c, trip, 'stopped', at, placeId, reason);
  if (placeId !== trip.from_place) {
    recordPlaceVisit(c, r.resident_id, placeId, at);
  }
  announceArrival(c, r, placeId, at);
  c.emitTo([r.resident_id], 'trip_stopped', { trip_id: trip.trip_id, place: placeId, reason }, at);
  if (visit) {
    progress(c, visit, 'stopped', at, { place: placeId, reason });
    // 返程步行到站时关闸：从撤离站续走，returning 已没有自动返程作业。
    if (trip.purpose === 'return' && reason === 'place_disabled') {
      startReturnTrip(c, r, visit, Math.max(at, c.now()), at);
      return;
    }
    wake(c, visit, 'trip_stopped', at, { place: placeId, reason });
    afterMove(c, visit, placeId);
  }
}

/** 判断地点是否因当前功能开关关闭（或居民准入规则）而不可进入（如 Wave 1 / Wave 3 Stage A 关闸后）。 */
function isDisabledDestination(
  c: CityService,
  p: Place | undefined,
  resident?: Pick<CityResident, 'origin'> | null,
): boolean {
  return Boolean(
    (p?.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
      (p?.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
      (p?.wave1EastFlowerJazz && !c.jobsEffective) ||
      (p?.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
      (p?.wave1RyokobouGallery && !c.ryokobouGalleryEffective) ||
      (p?.wave3StageA && !wave3StageAOpenFor(c, resident)) ||
      (p?.wave3StageB && !wave3StageBOpenFor(c, resident)),
  );
}

/** 判断尚未上车的跨区乘车段是否依赖当前已关闭的交通边（如关闸重启后剩余 Stage A 边）。 */
function isDisabledTransitLeg(
  c: CityService,
  leg: Pick<Leg, 'mode' | 'from' | 'to' | 'edge_id'>,
  resident?: Pick<CityResident, 'origin'> | null,
): boolean {
  if (!isTransitLegMode(leg.mode)) return false;
  const edge =
    (leg.edge_id ? transitEdgeById(leg.edge_id) : undefined) ??
    transitEdgeBetween(leg.from, leg.to, { includeWave3StageA: true, includeMultimodal: true });
  if (!edge) return false;
  const scope = c.catalogScope(resident);
  return effectiveEdgeOpenness(edge, scope) === 'cataloged' || (leg.mode !== 'train' && !scope.includeMultimodal);
}

/** 目的地因开关关闭无法进入时的约定回退车站（Stage A 片区回退至约定核心主站，其余优先取所属片区车站，兜底默认入口站）。 */
export function disabledFallbackStation(c: CityService, p: Place, resident: Pick<CityResident, 'origin'>): string {
  if (p.wave3StageA || (p.wave3StageB && !wave3StageAOpenFor(c, resident))) {
    return wave3StageAEvacuationPlace(p.area) ?? c.params.entryPlace;
  }
  return PLACE_OF_STATION(p) ?? c.params.entryPlace;
}

/** 下一段无法继续时优先停靠本段终点站，站点关闭时一并疏散。 */
function disabledTripStop(c: CityService, r: CityResident, legTo: string, dest: Place): string {
  const stop = place(legTo);
  if (stop && isDisabledDestination(c, stop, r)) return disabledFallbackStation(c, stop, r);
  return stop?.type === 'station' ? legTo : disabledFallbackStation(c, dest, r);
}

// Both kinds of evacuation are immediate, fare-free moves inside the caller's transaction.
export function divertResident(
  c: CityService, r: CityResident, from: Place, fallback: string,
  reason: 'place_disabled' | 'place_closed', now: number, say?: string,
) {
  for (const fn of c.hooks.departPlace) fn(r.resident_id, from.id, reason, now);
  if (reason === 'place_closed') {
    const others = c.presentAt(from.id).filter(x => x.resident_id !== r.resident_id);
    c.emitTo(others.map(x => x.resident_id), 'left', { who: card(r), place: from.id }, now);
  }
  invalidateHome(c, r.resident_id);
  c.db.run(
    'UPDATE residents SET place_id = ?, revision = revision + 1 WHERE resident_id = ?',
    fallback,
    r.resident_id,
  );
  const moved = c.mustResident(r.resident_id);
  for (const fn of c.hooks.arrivePlace) fn(moved.resident_id, fallback, now);
  announceArrival(c, moved, fallback, now);
  c.emitTo(
    [moved.resident_id],
    'you_arrived',
    { place: fallback, diverted_from: from.id, reason, ...(say ? { say } : {}) },
    now,
  );
  if (moved.origin === 'house') {
    const visit = openVisitOf(c, moved.resident_id);
    if (visit && visit.state === 'active') {
      progress(c, visit, 'arrived_place', now, {
        place: fallback,
        ...((!from.wave3StageB || reason === 'place_closed') ? { diverted_from: from.id } : {}),
        reason,
      });
      wake(c, visit, 'diverted', now, { place: fallback, reason });
      afterMove(c, visit, fallback);
    }
  }
}

export function installTrips(c: CityService): void {
  // 关闸重启疏散：对仍在线且停留在已关停地点的居民（含访问中室友），在恢复追赶到期作业前迁回约定回退车站；
  // 离线居民（in_city = 0）不动，继续由 residents.ts::enterCity 在重新进城时回退。
  c.hooks.recover.push((now) => {
    const disabledIds: string[] = [];
    if (!c.wave1SkyportPierEffective) disabledIds.push(SKYPORT_PIER);
    if (!c.wave1HiyorizakaBatch2Effective) disabledIds.push(NORTH_BOATHOUSE, EAST_TEAHOUSE);
    if (!c.jobsEffective) disabledIds.push(EAST_FLOWER_JAZZ);
    if (!c.potteryQuarterEffective) disabledIds.push(POTTERY_QUARTER);
    if (!c.ryokobouGalleryEffective) disabledIds.push(RYOKOBOU_GALLERY);
    if (!wave3StageAOpenFor(c, { origin: 'house' })) disabledIds.push(...WAVE3_STAGE_A_PLACE_IDS);
    if (!wave3StageBOpenFor(c, { origin: 'house' })) disabledIds.push(...WAVE3_STAGE_B_PLACE_IDS);
    for (const disabledId of disabledIds) {
      const disabledPlace = place(disabledId);
      if (!disabledPlace) continue;
      const stranded = c.db.all<CityResident & Row>(
        'SELECT * FROM residents WHERE in_city = 1 AND trip_id IS NULL AND place_id = ? ORDER BY resident_id',
        disabledId,
      );
      if (stranded.length === 0) continue;
      for (const r of stranded) {
        if (!isDisabledDestination(c, disabledPlace, r)) continue;
        divertResident(c, r, disabledPlace, disabledFallbackStation(c, disabledPlace, r), 'place_disabled', now);
      }
    }
  });

  c.jobHandlers.set('trip_leg', (payload) => {
    const trip = c.db.get<TripRow & Row>('SELECT * FROM trips WHERE trip_id = ?', String(payload.tripId));
    const n = Number(payload.n);
    if (!trip || trip.status !== 'running' || trip.leg_index !== n) return;
    const legs = legsOf(trip);
    const leg = legs[n];
    if (!leg) return;
    // 事件时间是原定的到达时刻：停机后补跑也一样（已出发的电车照常到站）
    const at = leg.arrive_at_ms;
    let visit = trip.visit_id ? (visitById(c, trip.visit_id) ?? null) : null;
    if (visit && leg.mode === 'walk') {
      addWalk(c, visit, leg.minutes, at);
      visit = visitById(c, visit.visit_id)!;
    }
    const last = n === legs.length - 1;

    // 路上被叫回家（到点、内核要求、她自己决定）：这一段照常走完，到了就改走回程；若本段终点已被关闸则改在回退车站折返
    const curRes = c.mustResident(trip.resident_id);
    if (visit && visit.state === 'returning' && trip.purpose !== 'return') {
      const legDest = place(leg.to);
      const turnaround = isDisabledDestination(c, legDest, curRes) ? disabledFallbackStation(c, legDest!, curRes) : leg.to;
      const r = finishTrip(c, trip, 'cancelled', at, turnaround, 'returning');
      progress(c, visit, last ? 'arrived_place' : 'arrived_station', at, { place: turnaround });
      const plannedTurnaround = Math.max(at, visit.returning_at ?? at);
      startReturnTrip(c, r, visit, Math.max(plannedTurnaround, c.now()), plannedTurnaround);
      return;
    }

    if (!last) {
      // 关闸重启后，在途多腿行程在进入下一腿前按当前开关校验目的地与剩余乘车段；已关停则直接在当前开放车站或约定回退车站停靠
      const plannedDest = place(trip.to_place);
      const nextLeg = legs[n + 1];
      const legToPlace = place(leg.to);
      const nextLegDisabled = Boolean(nextLeg && isDisabledTransitLeg(c, nextLeg, curRes));
      const destDisabled = trip.purpose === 'travel' && isDisabledDestination(c, plannedDest, curRes);
      if (destDisabled || nextLegDisabled || isDisabledDestination(c, legToPlace, curRes)) {
        const stopPlace = disabledTripStop(c, curRes, leg.to, (plannedDest ?? legToPlace)!);
        stopTrip(c, trip, stopPlace, at, 'place_disabled', visit);
        return;
      }
      if (visit) progress(c, visit, 'arrived_station', at, { place: leg.to });
      // 非匿名住户途经所属住宅区街口（回自己家或刚下楼出门）：仅向此刻在街口的人投一行，不进全城公开事件
      if (nextLeg && place(nextLeg.to)?.homeSpec?.hubPlaceId === leg.to) {
        notifyNeighborHubPassage(c, curRes, leg.to, 'home', at);
      } else if (place(leg.from)?.homeSpec?.hubPlaceId === leg.to) {
        notifyNeighborHubPassage(c, curRes, leg.to, 'out', at);
      }
      c.emitTo([trip.resident_id], 'trip_progress', { trip_id: trip.trip_id, at_place: leg.to, next: nextLeg }, at);
      beginLeg(c, trip, legs, n + 1, visit);
      return;
    }

    // 最后一段：到了
    const dest = place(trip.to_place)!;
    let arriveAt = dest.id;
    let status: TripRow['status'] = 'arrived';
    let diverted: string | null = null;
    let matchedOwnerDateReservationId: string | null = null;
    if (trip.purpose === 'travel' && isDisabledDestination(c, dest, curRes)) {
      // 关闸重启后在途行程到达前校验（含已关停车站与观光点）：走既有改道回执将居民引到约定回退车站
      arriveAt = disabledFallbackStation(c, dest, curRes);
      status = 'diverted';
      diverted = 'place_disabled';
    } else if (trip.purpose === 'travel' && dest.type !== 'station') {
      const currentResident = curRes;
      const visitPlan = visit ? parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan) : null;
      const openCheck = placeOpen(c, dest, at, currentResident);
      const dateArrival = openCheck.open
        ? resolveResidentDateArrival(c, currentResident, dest.id, visitPlan?.owner_date_id ?? null, at)
        : null;
      if (dateArrival) {
        // 命中已确认/进行中的主人邀约且餐厅营业中：直接入隐藏包间（不受大厅满员容量影响，且 hidden=true 自动屏蔽大厅公开播报）
        arriveAt = dateArrival.roomPlaceId;
        matchedOwnerDateReservationId = dateArrival.reservationId;
      } else {
        const enter = canEnter(c, dest, at, currentResident);
        if (!enter.ok) {
          // 到了才发现进不去（关门了、满了、下雨不开放）：留在最近的车站
          const sp = place(leg.to === dest.id ? leg.from : leg.to);
          arriveAt = sp && sp.type === 'station' ? sp.id : (PLACE_OF_STATION(dest) ?? dest.id);
          status = 'diverted';
          diverted = enter.reason;
        }
      }
    }
    const r = finishTrip(c, trip, status, at, arriveAt, diverted);
    if (status === 'arrived') advanceOnboarding(c, r, at, { from: trip.from_place, to: arriveAt });
    if (trip.purpose === 'travel' && status !== 'diverted' && !matchedOwnerDateReservationId && !place(arriveAt)?.hidden) {
      noteMicroEvent(c, r.resident_id, `arrival:${trip.trip_id}`, 'arrival');
    }
    if (matchedOwnerDateReservationId) {
      onResidentEnteredOwnerRoom(c, matchedOwnerDateReservationId, r, at);
    }
    for (const fn of c.hooks.arrivePlace) fn(r.resident_id, arriveAt, at);
    announceArrival(c, r, arriveAt, at);
    if (place(trip.from_place)?.homeSpec?.hubPlaceId === arriveAt) {
      notifyNeighborHubPassage(c, r, arriveAt, 'out', at);
    }
    c.emitTo([r.resident_id], 'you_arrived', { trip_id: trip.trip_id, place: arriveAt, ...(diverted ? { diverted_from: dest.id, reason: diverted } : {}) }, at);
    if (!visit) return;
    progress(c, visit, 'arrived_place', at, {
      place: arriveAt,
      ...(diverted ? { reason: diverted } : {}),
      ...(diverted && !(dest.wave3StageB && diverted === 'place_disabled') ? { diverted_from: dest.id } : {}),
    });
    if (trip.purpose === 'return') {
      if (arriveAt === HOUSE_ENTRANCE) {
        notifyHouseDoorPassage(c, r, 'home', at);
        settle(c, visit, at);
      }
      return;
    }
    const plan = parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan);
    // a) 一日游/过夜经日和坂站出城交接：不发 decision_wake('arrived')，停留后或立即在站内结算
    if (plan.handover === 'depart_station' && dest.id === HOUSE_STATION && arriveAt === HOUSE_STATION) {
      const dwell = typeof plan.station_dwell_minutes === 'number' && plan.station_dwell_minutes > 0 ? plan.station_dwell_minutes : 0;
      if (dwell > 0) {
        const due = Math.min(at + dwell * 60_000, visit.return_by_ms);
        c.reschedule('visit_return', `visit:${visit.visit_id}:return`, due, { visitId: visit.visit_id, reason: 'station_depart' });
      } else {
        completeStationDeparture(c, visit, at);
      }
      return;
    }
    // b) 买菜差事：零模型决策照单购买后自动返家（同一访问只自动执行一次）
    if (
      plan.errand?.kind === 'grocery' &&
      dest.id === plan.destination &&
      !c.db.get("SELECT 1 AS x FROM bridge_outbox WHERE visit_id = ? AND kind = 'errand_completed'", visit.visit_id)
    ) {
      executeGroceryErrand(c, r, visit, plan.errand, arriveAt, at, diverted);
      return;
    }
    const tracesSummary = !diverted ? wakeTracesSummary(c, arriveAt, at) : undefined;
    wake(c, visit, diverted ? 'diverted' : 'arrived', at, {
      place: arriveAt,
      ...(diverted ? { reason: diverted } : {}),
      ...(tracesSummary ? { traces_summary: tracesSummary } : {}),
    });
    afterMove(c, visit, arriveAt);
  });
}

/** 一个地点最近的车站对应的地点编号。 */
function PLACE_OF_STATION(p: Place): string | null {
  const st = station(p.station);
  return st && place(st.placeId) ? st.placeId : null;
}

function completeMissedLastTrainReturn(
  c: CityService,
  r: CityResident,
  visit: VisitRow,
  fromPlaceId: string,
  at: number,
  opts: { emitLeftFromPlace: boolean; recordLeftPlace: boolean },
): void {
  if (opts.emitLeftFromPlace && !place(fromPlaceId)?.hidden && r.in_city) {
    const others = c.presentAt(fromPlaceId).filter((x) => x.resident_id !== r.resident_id);
    c.emitTo(others.map((x) => x.resident_id), 'left', { who: card(r), place: fromPlaceId }, at);
  }
  c.db.run(
    'UPDATE residents SET place_id = ?, trip_id = NULL, revision = revision + 1 WHERE resident_id = ?',
    HOUSE_ENTRANCE,
    r.resident_id,
  );
  if (visit.return_reason === 'last_train') {
    c.db.run("UPDATE visits SET return_reason = 'missed_last_train' WHERE visit_id = ?", visit.visit_id);
  }
  const freshVisit = visitById(c, visit.visit_id)!;
  if (opts.recordLeftPlace) {
    progress(c, freshVisit, 'left_place', at, {
      place: fromPlaceId,
      to: HOUSE_ENTRANCE,
      eta_ms: at,
      purpose: 'return',
    });
  }
  progress(c, freshVisit, 'arrived_place', at, {
    place: HOUSE_ENTRANCE,
    reason: 'missed_last_train',
  });
  notifyHouseDoorPassage(c, r, 'home', at);
  settle(c, freshVisit, at, {
    extraNotes: [MISSED_LAST_TRAIN_NOTE],
  });
}

/**
 * 走回小屋门口。已经在门口就直接结算；
 * 若因引擎停机或夜间召回导致出发时铁道已停运（错过终电），走无列车零扣费归家兜底：
 * 绝不凭空新发停运列车或误扣回程电车票价，同时将室友安全接回小屋门口结算，避免滞留外区。
 */
export function startReturnTrip(c: CityService, r: CityResident, visit: VisitRow, at: number, scheduledAt?: number): void {
  const effectiveAt = Math.max(at, c.now());
  const fromId = r.place_id;
  if (!fromId || fromId === HOUSE_ENTRANCE) {
    settle(c, visit, effectiveAt);
    return;
  }
  const route = planRouteFor(c, fromId, HOUSE_ENTRANCE, undefined, r);
  if (route && routeReturnMissedLastTrain(c, route, effectiveAt, scheduledAt)) {
    completeMissedLastTrainReturn(c, r, visit, fromId, effectiveAt, {
      emitLeftFromPlace: true,
      recordLeftPlace: true,
    });
    return;
  }
  startTrip(c, r, HOUSE_ENTRANCE, 'return', effectiveAt, visit);
}
