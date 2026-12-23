/**
 * 外出访问（规格第 3 节）：小屋的一位室友一次从家门口交给城市、再交回家门口的完整过程。
 *
 * 引擎侧的状态：prepared → active → returning → settled → closed / reconcile；commit 之前可以 aborted。
 * （settling 是协议里的状态名：到达小屋门口、生成结算清单、写 visit_settled 在同一个事务里完成，所以库里不会停在 settling。）
 *
 * 事实归属（规格第 2 节）：访问期间她的位置、随身钱包、带出来的物品由这里写；她的身体、家里的钱、计划由内核写。
 * 引擎不替她算身体：吃了什么、走了多久只写成 body_effect 记录，由内核按自己的规则结算。
 * 引擎不主动调内核：内核需要知道的事都写进 bridge_outbox（带递增 seq），和对应的状态变化同一事务提交。
 */
import { projectReceiptContent, receiptContentRefs, assertResidentAction, projectModeratedEvent } from './moderation.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { sha256, stableStringify } from '../core/ids.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import {
  CITY_CATALOG_VERSION,
  HOUSE_ENTRANCE,
  HOUSE_STATION,
  TRANSIT_DEFAULT_HOURS,
  area,
  clockMinutes,
  findCatalogedAreaTarget,
  goodsForPlace,
  isCarryHome,
  isTransitLegMode,
  itemName,
  itemType,
  place,
  planRoute,
  transitEdgeBetween,
  transitEdgeById,
  type PlanRouteOptions,
  type RoutePlan,
  type TransitHours,
} from './catalog.js';
import { CityError, areaNotOpenError, cityBadRequest, cityConflict, cityPrecondition } from './errors.js';
import { incomeSummaryOfVisit, type SettlementIncomeEntry } from './jobs.js';
import {
  BRIDGE,
  SHOPS,
  addCarried,
  addPlain,
  addPurchasedInstances,
  disposeHeldItem,
  ensurePurse,
  ensureVisitHouseAccount,
  heldItems,
  holdAccount,
  ledger,
  moveItemToLocker,
  purseOf,
  sanitizeItemMeta,
  spendSummaryOfAccount,
  trustedAssetIdOf,
  visitHouseAccountOf,
  walletOfAccount,
  type ItemRow,
} from './ledger.js';
import { engineTypeOf, ingredientIdOf, kernelItemOf, walkEffect } from './mappings.js';
import { runReconcile } from './reconcile.js';
import { uniquePublicPlace } from './place-input.js';
import { card } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { announceArrival, disabledFallbackStation, houseReturnOptions, placeOpen, planRouteFor, planRouteOptionsFor, routeReturnMissedLastTrain, runningTrip, spendable, startReturnTrip, startTrip, visibleRunningTrip, visitHomeward } from './trips.js';
import { withdrawAuctionBids } from './venue-games.js';
import {
  isHouseWalletFrozen,
  isHouseWalletMigrated,
  recordFundingBinding,
  visitFundingOf,
  walletProjectionOf,
  type FundingMode,
  type FundingPayer,
  type WalletProjection,
} from './wallet-migration.js';

export const BRIDGE_PROTOCOL = 'city-bridge/1';
/** 桥接请求号：比居民动作的请求号宽一些（visit:<visit_id>:d<n>:a<n>） */
export const BRIDGE_REQUEST_ID_RE = /^[\w.:-]{8,160}$/;
const VISIT_ID_RE = /^[\w.:-]{4,80}$/;

export type VisitState = 'prepared' | 'active' | 'returning' | 'settling' | 'settled' | 'closed' | 'reconcile' | 'aborted';

export interface VisitRow {
  visit_id: string;
  actor_id: string;
  resident_id: string;
  state: VisitState;
  protocol: string;
  vocab_version: string | null;
  city_catalog_version: string;
  mappings_version: number;
  carry_yen: number;
  carry_items_json: string;
  plan_json: string;
  source_hold_ref: string | null;
  transfer_id: string | null;
  domain_epoch: number | null;
  return_by_ms: number;
  return_reason: string | null;
  settlement_id: string | null;
  settlement_json: string | null;
  purse_final_yen: number | null;
  walk_minutes: number;
  record_seq: number;
  wake_chat_pending: number;
  prepared_at: number;
  committed_at: number | null;
  returning_at: number | null;
  settled_at: number | null;
  released_at: number | null;
  aborted_at: number | null;
}

export interface CarryItem {
  /** 内核资源 ID */
  ref: string;
  kernel: { kind: string; item: string };
  qty: number;
  engine_type: string;
  meta?: Record<string, unknown> | null;
}

export type VisitHandover = 'house' | 'depart_station' | 'arrive_station';

export interface VisitErrandItem {
  item: string;
  qty: number;
}

export interface VisitErrand {
  kind: 'grocery';
  payer?: 'house' | 'self';
  items: VisitErrandItem[];
  stay_minutes?: number;
  auto_return?: boolean;
}

export interface VisitPlan {
  destination: string;
  start_at_ms: number;
  return_by_ms: number;
  handover?: VisitHandover;
  station_dwell_minutes?: number;
  errand?: VisitErrand;
  owner_date_id?: string;
}

/** 只改当前视图的目的地，原始计划和幂等回执保留准备时的事实。 */
export function visibleVisitPlan(c: CityService, visit: VisitRow): VisitPlan {
  const plan = parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan);
  const dest = place(plan.destination);
  const house = { origin: 'house' } as const;
  return dest?.wave3StageB && !c.catalogScope(house).includeWave3StageB
    ? { ...plan, destination: disabledFallbackStation(c, dest, house) }
    : plan;
}

export function visitById(c: CityService, visitId: string): VisitRow | undefined {
  return c.db.get<VisitRow & Row>('SELECT * FROM visits WHERE visit_id = ?', visitId);
}

/** 这位室友此刻在城里的那次访问（active / returning）。不在城里返回 undefined。 */
export function openVisitOf(c: CityService, residentId: string): VisitRow | undefined {
  return c.db.get<VisitRow & Row>("SELECT * FROM visits WHERE resident_id = ? AND state IN ('active','returning')", residentId);
}

// ───────────────────────── outbox ─────────────────────────

function nextRecordId(c: CityService, visit: VisitRow): string {
  const { record_seq } = c.db.get<{ record_seq: number }>('UPDATE visits SET record_seq = record_seq + 1 WHERE visit_id = ? RETURNING record_seq', visit.visit_id)!;
  return `${visit.visit_id}:e${record_seq}`;
}

/** 写一条桥接 outbox 记录。record_id 唯一；和调用方的状态变化同一事务提交。返回 record_id。 */
function outbox(c: CityService, visit: VisitRow, kind: string, occurredAt: number, payload: Record<string, unknown>, recordId?: string): string {
  const id = recordId ?? nextRecordId(c, visit);
  c.db.run('INSERT INTO bridge_outbox(visit_id, kind, record_id, occurred_at_ms, payload) VALUES (?,?,?,?,?)', visit.visit_id, kind, id, Math.round(occurredAt), JSON.stringify({ actor_id: visit.actor_id, ...payload }));
  c.bumpOutbox();
  return id;
}

/** 给人看的一句位置说明（投影）：「在棱光街·喫茶「灯」」「乘车中，预计 14:20 到棱光街站」。 */
function statusText(c: CityService, phase: string, data: Record<string, unknown>): string {
  const name = (id: unknown): string => {
    const p = typeof id === 'string' ? place(id) : undefined;
    if (!p) return '';
    return p.type === 'station' || p.hidden ? p.name : `${areaName(p.area)}·${p.name}`;
  };
  switch (phase) {
    case 'departed':
      return `出门了，往${name(data.to)}去`;
    case 'left_place':
      return data.purpose === 'depart_station' ? `从${name(data.place)}乘车出发` : `离开${name(data.place)}，往${name(data.to)}去`;
    case 'boarded':
      return `乘车中（${String(data.line ?? '电车')}），预计 ${c.clock(Number(data.eta_ms))} 到${name(data.to)}`;
    case 'arrived_station':
      return `到了${name(data.place)}`;
    case 'arrived_place':
      return data.place === HOUSE_ENTRANCE ? '到家门口了' : `在${name(data.place)}`;
    case 'stopped':
      return `停在${name(data.place)}`;
    default:
      return '';
  }
}

const areaName = (id: string): string => area(id)?.name ?? id;

/** 行程进度（出发、上车、到站、到达地点、离开地点）。内核用它更新投影。 */
export function progress(c: CityService, visit: VisitRow, phase: 'departed' | 'left_place' | 'boarded' | 'arrived_station' | 'arrived_place' | 'stopped', at: number, data: Record<string, unknown>): void {
  outbox(c, visit, 'visit_progress', at, { phase, ...data, text: statusText(c, phase, data) });
}

/** 城里发生了值得她做决定的事。 */
export function wake(c: CityService, visit: VisitRow, reason: string, at: number, data: Record<string, unknown> = {}): void {
  // reason 是固定的几种唤醒原因；调用方带来的细分原因（place_closed、return_fare_reserved……）放在 why 里，不能盖住它
  const { reason: why, ...rest } = data;
  outbox(c, visit, 'decision_wake', at, { reason, ...rest, ...(why !== undefined ? { why } : {}) });
}

/** 随身钱包的一笔支出或收入（只做投影和当天账目展示，不改内核余额）。 */
export function outboxPurchase(c: CityService, visit: VisitRow, at: number, data: { what: string; yen: number; detail?: Record<string, unknown> }): void {
  const fb = visitFundingOf(c, visit);
  outbox(c, visit, 'purchase', at, {
    what: data.what,
    yen: data.yen,
    purse_yen: walletOfAccount(c, fb.funding_account).balance,
    funding_mode: fb.funding_mode,
    payer: fb.payer,
    funding_account: fb.funding_account,
    ...(data.detail ?? {}),
  });
}

/** 桥上一次性活动完成（泡澡/看书/参拜/散步等）。绝不写 body_effect，身体效果由内核按自己的规则计算。 */
export function outboxActivityDone(
  c: CityService,
  visit: VisitRow,
  at: number,
  data: {
    activity_id: string;
    activity: string;
    label: string;
    place: string;
    place_name: string;
    minutes: number;
    paid_yen?: number;
  },
): string {
  return outbox(c, visit, 'activity_done', at, {
    activity_id: data.activity_id,
    activity: data.activity,
    label: data.label,
    place: data.place,
    place_name: data.place_name,
    minutes: data.minutes,
    ...(data.paid_yen !== undefined && data.paid_yen > 0 ? { paid_yen: data.paid_yen } : {}),
  });
}

/**
 * 持久活动（V2.3）到点结算的 outbox 记录：严格绑定非空 visit_id，幂等 record_id 为 <visit_id>:activity_finish:<activity_id>。
 * 同场重叠参与者只带显示名 { name }，绝不泄露他人的 resident_id 或 principal_id。
 */
export function outboxActivityFinish(
  c: CityService,
  visit: VisitRow,
  at: number,
  data: {
    activity_id: string;
    kind: 'do' | 'job' | 'craft';
    def_id: string;
    name: string;
    place: string;
    place_name: string;
    minutes: number;
    started_at_ms: number;
    ends_at_ms: number;
    text: string;
    yields: readonly { item_id: string; type: string; name: string; qty: number }[];
    together_with: readonly { name: string }[];
    earned_yen?: number;
  },
): string {
  return outbox(
    c,
    visit,
    'activity_finish',
    at,
    {
      activity_id: data.activity_id,
      kind: data.kind,
      def_id: data.def_id,
      name: data.name,
      place: data.place,
      place_name: data.place_name,
      minutes: data.minutes,
      started_at_ms: data.started_at_ms,
      ends_at_ms: data.ends_at_ms,
      text: data.text,
      yields: data.yields,
      together_with: data.together_with,
      ...(data.earned_yen !== undefined && data.earned_yen > 0 ? { earned_yen: data.earned_yen } : {}),
    },
    `${visit.visit_id}:activity_finish:${data.activity_id}`,
  );
}

/** 访问关单后未决订单确认为 failed：桥接模式钱退回桥接账户并补回家庭钱包；city_personal 直接解锁原个人账户（bridge_refunded=false）。 */
export function outboxOrderRefunded(
  c: CityService,
  visit: VisitRow,
  at: number,
  data: {
    order_id: string;
    yen: number;
    all_pending_cleared: boolean;
    funding_mode?: FundingMode;
    payer?: FundingPayer;
    funding_account?: string;
    bridge_refunded?: boolean;
  },
): string {
  return outbox(c, visit, 'order_refunded', at, data, `${visit.visit_id}:refund:${data.order_id}`);
}

/**
 * 访问关单（reconcile / closed）后，原访问明确记录家用买菜差事且付款方为 house 的未决订单确认为 completed 时写入幂等补结算事件：
 * record_id 为 <visit_id>:order_completed:<order_id>，携带原订单/回执/件标识、食材 ID、数量与金额，
 * 供内核逐件补入公共冰箱并在 all_pending_cleared=true 时收口访问；引擎侧记为 returned 不留储物柜。
 */
export function outboxOrderCompleted(
  c: CityService,
  visit: VisitRow,
  at: number,
  data: {
    order_id: string;
    receipt_id: string;
    item_key: string;
    engine_item_id: string;
    place: string;
    sku: string;
    type: string;
    ingredient_id: string;
    qty: number;
    yen: number;
    unit_price_yen: number;
    all_pending_cleared: boolean;
    errand: true;
    payer: 'house';
    line_index?: number;
    kernel?: { kind: string; item: string };
  },
): string {
  return outbox(c, visit, 'order_completed', at, data, `${visit.visit_id}:order_completed:${data.order_id}`);
}

/**
 * 访问关单（reconcile / closed）后，非家用买菜差事（自费闲逛、自费差事、未显式声明 payer=house 或非回向/不可带回商品）
 * 的未决订单确认为 completed 时写入幂等终态通知事件：
 * record_id 为 <visit_id>:order_resolved:<order_id>，物品仅留在引擎侧（个人储物柜 locker 或已处理 disposed），
 * 通知内核只收口（all_pending_cleared=true 时将 reconcile 置为 closed）、绝不入库也不退款。
 */
export function outboxOrderResolved(
  c: CityService,
  visit: VisitRow,
  at: number,
  data: {
    order_id: string;
    receipt_id: string;
    item_key: string;
    engine_item_id?: string;
    line_index?: number;
    outcome: 'completed';
    delivery: 'locker' | 'disposed';
    place: string;
    sku: string;
    type: string;
    qty: number;
    yen: number;
    all_pending_cleared: boolean;
  },
): string {
  return outbox(c, visit, 'order_resolved', at, data, `${visit.visit_id}:order_resolved:${data.order_id}`);
}

/** 身体效果：吃喝、步行、活动。effect_id = <visit_id>:<引擎记录号>，内核按它去重。返回 effect_id。 */
export function bodyEffect(c: CityService, visit: VisitRow, at: number, effect: { engine_kind: 'ate' | 'drank' | 'walked'; engine_type?: string; qty?: number; minutes?: number; kernel_effect: string | null }): string {
  const effectId = nextRecordId(c, visit);
  outbox(c, visit, 'body_effect', at, { effect_id: effectId, ...effect }, effectId);
  return effectId;
}

/** 累计步行时间；每满一个单位（映射表的 min_minutes）写一条 walked。 */
export function addWalk(c: CityService, visit: VisitRow, minutes: number, at: number): void {
  const unit = walkEffect();
  let acc = visit.walk_minutes + minutes;
  if (unit) {
    while (acc >= unit.minutes) {
      bodyEffect(c, visit, at, { engine_kind: 'walked', minutes: unit.minutes, kernel_effect: unit.kernel_effect });
      acc -= unit.minutes;
    }
  }
  c.db.run('UPDATE visits SET walk_minutes = ? WHERE visit_id = ?', acc, visit.visit_id);
}

/** 听到有人说话：同一段安静里只叫一次，她做了下一个动作之后才会再叫。 */
export function wakeForChat(c: CityService, visit: VisitRow, at: number, data: Record<string, unknown>): void {
  if (visit.wake_chat_pending) return;
  c.db.run('UPDATE visits SET wake_chat_pending = 1 WHERE visit_id = ?', visit.visit_id);
  wake(c, visit, 'heard_chat', at, data);
}

export function clearChatWake(c: CityService, visit: VisitRow): void {
  if (visit.wake_chat_pending) c.db.run('UPDATE visits SET wake_chat_pending = 0 WHERE visit_id = ?', visit.visit_id);
}

/**
 * 当面交谈的记录：她和某位居民在同一个地点各说过一句（对方在场时），就是「第一次当面交谈」，每次访问每个人只记一次。
 * 只带对方的显示名和地点，不带对方的任何私有信息。
 */
export function noteSpeech(c: CityService, visit: VisitRow, other: CityResident, who: 'she' | 'other', placeId: string, at: number): void {
  c.db.run('INSERT OR IGNORE INTO visit_encounters(visit_id, other_id) VALUES (?,?)', visit.visit_id, other.resident_id);
  c.db.run(`UPDATE visit_encounters SET ${who === 'she' ? 'she_spoke' : 'other_spoke'} = 1 WHERE visit_id = ? AND other_id = ?`, visit.visit_id, other.resident_id);
  const row = c.db.get<{ she_spoke: number; other_spoke: number; emitted: number }>('SELECT she_spoke, other_spoke, emitted FROM visit_encounters WHERE visit_id = ? AND other_id = ?', visit.visit_id, other.resident_id)!;
  if (row.she_spoke && row.other_spoke && !row.emitted) {
    c.db.run('UPDATE visit_encounters SET emitted = 1 WHERE visit_id = ? AND other_id = ?', visit.visit_id, other.resident_id);
    const p = place(placeId);
    outbox(c, visit, 'encounter', at, { with: { name: other.name }, place: placeId, place_name: p?.name ?? placeId, area: p?.area ?? null });
  }
}

/**
 * 持久活动同处同做重叠的「遇到过」记录：不篡改 she_spoke / other_spoke（保留给 V2.4 写信双向交谈门槛），
 * 仅在本次访问未发过 encounter 时写一条 outbox encounter（只带对方显示名与地点）。
 */
export function noteActivityEncounter(c: CityService, visit: VisitRow, other: CityResident, placeId: string, at: number): void {
  c.db.run('INSERT OR IGNORE INTO visit_encounters(visit_id, other_id) VALUES (?,?)', visit.visit_id, other.resident_id);
  const row = c.db.get<{ emitted: number }>('SELECT emitted FROM visit_encounters WHERE visit_id = ? AND other_id = ?', visit.visit_id, other.resident_id)!;
  if (!row.emitted) {
    c.db.run('UPDATE visit_encounters SET emitted = 1 WHERE visit_id = ? AND other_id = ?', visit.visit_id, other.resident_id);
    const p = place(placeId);
    outbox(c, visit, 'encounter', at, { with: { name: other.name }, place: placeId, place_name: p?.name ?? placeId, area: p?.area ?? null });
  }
}

// ───────────────────────── 自动回程 ─────────────────────────

/**
 * 计算参考时刻所在（或刚刚结束）的跨区交通运营窗口起止 UTC 毫秒时间戳（半开区间 [firstMin, lastMin)）。
 *  - 日内不跨午夜运营窗（firstMin < lastMin，如水巴 07:00–20:00、飞艇 08:00–21:00）：
 *    严格按当日挂钟判定 firstMin <= m && m < lastMin，绝不回卷昨日；
 *  - 跨午夜运营窗（firstMin >= lastMin，如铁道 05:00–00:20）：
 *    - 05:00..23:59（m >= firstMin）：当日 05:00 开启，次日 00:20 收班；
 *    - 00:00..00:19（m < lastMin）：前一日 05:00 开启，当日 00:20 收班；
 *    - 00:20..04:59（停运期）：上一运营窗已于当日 00:20 收班（closeMs <= refMs）。
 */
export function transitWindowAt(
  tz: string,
  hours: TransitHours,
  refMs: number,
): { open: boolean; openMs: number; closeMs: number } {
  const p = localParts(tz, refMs);
  const min = p.hour * 60 + p.minute;
  const f = clockMinutes(hours.first);
  const l = clockMinutes(hours.last);
  const fh = Math.floor(f / 60);
  const fm = f % 60;
  const lh = Math.floor(l / 60);
  const lm = l % 60;
  if (f < l) {
    const openMs = localToUtc(tz, p.date, fh, fm);
    const closeMs = localToUtc(tz, p.date, lh, lm);
    return { open: f <= min && min < l, openMs, closeMs };
  }
  if (min >= f) {
    return {
      open: true,
      openMs: localToUtc(tz, p.date, fh, fm),
      closeMs: localToUtc(tz, nextDate(p.date, 1), lh, lm),
    };
  }
  if (min < l) {
    return {
      open: true,
      openMs: localToUtc(tz, nextDate(p.date, -1), fh, fm),
      closeMs: localToUtc(tz, p.date, lh, lm),
    };
  }
  return {
    open: false,
    openMs: localToUtc(tz, nextDate(p.date, -1), fh, fm),
    closeMs: localToUtc(tz, p.date, lh, lm),
  };
}

/**
 * 从某个地点回到目标住处（小屋门口或外来居民的私有住处），在当前运营日末班停运前安全踏上归途的最晚动身时刻。
 *  - 同片区纯步行返家（无需乘车）返回 null；
 *  - 按边 ID（transitEdgeById）O(1) 精确查询每段服务窗，避免平行边（如 L1/L5、L4/L6）互相覆盖；
 *  - 多式联运场景下按动态末班包络迭代试探：若默认最快路径走了 20:00 水巴或 21:00 飞艇，
 *    自动越过早收班边缘改选仍开放的铁道（00:20），确保不被早收班线路误截断。
 */
export function lastTrainSafeDepartToMs(
  c: CityService,
  fromPlaceId: string,
  targetPlaceId: string,
  refMs: number = c.now(),
  arrivalAtMs?: number,
  routeOpts?: PlanRouteOptions,
  resident?: Pick<CityResident, 'origin'> | null,
): { departByMs: number; closeMs: number } | null {
  if (fromPlaceId === targetPlaceId) return null;
  const opts = targetPlaceId === HOUSE_ENTRANCE ? { ...routeOpts, ...houseReturnOptions(c) } : routeOpts;
  const baseOpts = planRouteOptionsFor(c, opts, resident);
  const initialRoute = planRoute(fromPlaceId, targetPlaceId, baseOpts);
  if (!initialRoute) return null;
  const marginMs = Math.max(60_000, c.params.returnMarginMs);
  const tz = c.params.timezone;
  const customEdgesById = baseOpts.edges ? new Map(baseOpts.edges.map((e) => [e.id, e])) : null;

  const edgeHoursOf = (leg: RoutePlan['legs'][number]): TransitHours => {
    const byId = leg.edgeId ? (customEdgesById?.get(leg.edgeId) ?? transitEdgeById(leg.edgeId)) : undefined;
    const edge = byId ?? transitEdgeBetween(leg.from, leg.to);
    return edge?.hours ?? TRANSIT_DEFAULT_HOURS;
  };

  const evaluateRouteCutoff = (route: RoutePlan): { departByMs: number; closeMs: number; effectiveRefMs: number } | null => {
    let offsetMin = 0;
    let tightest: { departByMs: number; closeMs: number; effectiveRefMs: number } | null = null;
    for (const leg of route.legs) {
      if (isTransitLegMode(leg.mode)) {
        const hours = edgeHoursOf(leg);
        const winAt = transitWindowAt(tz, hours, refMs);
        // 若出发时刻处于夜间停运窗（如 04:50 步行去车站衔接 05:00+ 首班车），按实际抵达时刻所在的新运营窗计算当晚终电
        const useArrival = !winAt.open && arrivalAtMs !== undefined && arrivalAtMs > refMs;
        const win = useArrival ? transitWindowAt(tz, hours, arrivalAtMs) : winAt;
        const departByMs = win.closeMs - offsetMin * 60_000 - marginMs;
        const effRef = useArrival ? arrivalAtMs : refMs;
        if (!tightest || departByMs < tightest.departByMs) {
          tightest = { departByMs, closeMs: win.closeMs, effectiveRefMs: effRef };
        }
      }
      offsetMin += leg.minutes;
    }
    return tightest;
  };

  let best = evaluateRouteCutoff(initialRoute);
  if (!best) return null;

  // 动态末班包络：在当前瓶颈边收班时刻（probeMs）重新筛边，若存在更晚收班的可达回程（如 20:00 水巴后仍有 00:20 铁道），则顺延锚定
  const baseCanUse = baseOpts.canUseEdge;
  const maxProbes = 8;
  for (let step = 0; step < maxProbes; step++) {
    const probeMs = Math.max(best.effectiveRefMs, best.closeMs);
    const altRoute = planRoute(fromPlaceId, targetPlaceId, {
      ...baseOpts,
      canUseEdge: (edge) =>
        (baseCanUse ? baseCanUse(edge) : true) && transitWindowAt(tz, edge.hours, probeMs).open,
    });
    if (!altRoute) break;
    const altCutoff = evaluateRouteCutoff(altRoute);
    if (!altCutoff) break;
    // 只接受同运营日内更晚收班且更宽松的安全动身时刻，确保严格单调推进且绝不跨到次日
    if (
      altCutoff.closeMs <= best.closeMs ||
      altCutoff.departByMs <= best.departByMs ||
      altCutoff.closeMs - best.effectiveRefMs >= 24 * 3600_000
    ) {
      break;
    }
    best = altCutoff;
  }

  return { departByMs: best.departByMs, closeMs: best.closeMs };
}

/**
 * 从某个地点回日和坂小屋门口，在当前运营日终电停运前安全踏上归途的最晚动身时刻。
 */
export function lastTrainSafeDepartMs(
  c: CityService,
  fromPlaceId: string,
  refMs: number = c.now(),
  arrivalAtMs?: number,
): { departByMs: number; closeMs: number } | null {
  return lastTrainSafeDepartToMs(c, fromPlaceId, HOUSE_ENTRANCE, refMs, arrivalAtMs, undefined, { origin: 'house' });
}

/** 室友访问的实际自动返程截止时刻：min(原访问到期时刻回推, 当日终电前安全返程最晚动身时刻)。 */
export function effectiveVisitReturnSchedule(
  c: CityService,
  visit: VisitRow,
  contextPlaceId: string,
  refMs: number = c.now(),
): { dueMs: number; reason: 'return_by' | 'last_train'; lastTrainCloseMs: number | null } {
  const normalDue = visit.return_by_ms - visitHomeward(c, contextPlaceId).minutes * 60_000 - c.params.returnMarginMs;
  const trip = runningTrip(c, visit.resident_id);
  const arrivalAtMs = trip && trip.purpose === 'travel' && trip.to_place === contextPlaceId ? trip.ends_at : undefined;
  const guard = lastTrainSafeDepartMs(c, contextPlaceId, refMs, arrivalAtMs);
  if (guard && guard.departByMs < normalDue) {
    return { dueMs: guard.departByMs, reason: 'last_train', lastTrainCloseMs: guard.closeMs };
  }
  return { dueMs: normalDue, reason: 'return_by', lastTrainCloseMs: guard?.closeMs ?? null };
}

/**
 * 她的位置（或正在去的目的地）变了：重排「到点回家」的作业。
 * 出发时刻取 min(原访问到期回推时刻, 当日终电前安全返程最晚动身时刻)。已经过了就立刻到期。
 */
export function afterMove(c: CityService, visit: VisitRow, contextPlaceId: string): void {
  const fresh = visitById(c, visit.visit_id);
  if (!fresh || fresh.state !== 'active') return;
  const key = `visit:${fresh.visit_id}:return`;
  const existing = c.db.get<{ due_at: number }>("SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ? AND status = 'pending'", key);
  if (existing && Number(existing.due_at) <= c.now()) return;
  const plan = parseJson<VisitPlan>(fresh.plan_json, {} as VisitPlan);
  // depart_station 在日和坂站直接出城结算，不走回小屋门口，因此不扣除从车站回小屋的步行回程余量
  if (plan.handover === 'depart_station') {
    c.reschedule('visit_return', key, fresh.return_by_ms, { visitId: fresh.visit_id, reason: 'return_by' });
    return;
  }
  const sched = effectiveVisitReturnSchedule(c, fresh, contextPlaceId, c.now());
  c.reschedule('visit_return', key, sched.dueMs, { visitId: fresh.visit_id, reason: sched.reason });
}

/** 进入 returning：不再接受新交易和新动作；回程行程开始（在路上的话，这一段走完就改走回程）。 */
export function beginReturn(c: CityService, visit: VisitRow, reason: string, at: number, scheduledAt?: number): boolean {
  const fresh = visitById(c, visit.visit_id);
  if (!fresh || fresh.state !== 'active') return false;
  const r = c.mustResident(fresh.resident_id);
  const departAt = Math.max(at, c.now());
  const fromPlace = r.place_id ?? visibleRunningTrip(c, r)?.to_place ?? null;
  let effectiveReason = reason;
  if (fromPlace && fromPlace !== HOUSE_ENTRANCE && reason === 'last_train') {
    const route = planRouteFor(c, fromPlace, HOUSE_ENTRANCE, undefined, r);
    if (route && routeReturnMissedLastTrain(c, route, departAt, scheduledAt)) {
      effectiveReason = 'missed_last_train';
    }
  }
  const cleanReason = effectiveReason.slice(0, 120);
  c.db.run("UPDATE visits SET state = 'returning', return_reason = ?, returning_at = ? WHERE visit_id = ?", cleanReason, departAt, fresh.visit_id);
  c.cancelJob(`visit:${fresh.visit_id}:return`);
  const returning = visitById(c, fresh.visit_id)!;
  for (const fn of c.hooks.departPlace) fn(r.resident_id, r.place_id, `return:${cleanReason}`, departAt);
  outbox(c, returning, 'return_started', departAt, { reason: cleanReason, from: fromPlace });
  c.emitTo([r.resident_id], 'returning', { reason: cleanReason, return_by_ms: fresh.return_by_ms }, departAt);
  // 站在某个地点：立刻动身。在路上：这一段照常走完，到站作业会改走回程（trips.ts）
  if (r.place_id) startReturnTrip(c, r, returning, departAt, scheduledAt);
  return true;
}

/**
 * 一日游/过夜经日和坂站出城交接：校验访问在 active 且居民站在日和坂站，
 * 给同站旁观者发出 left 事件（不泄露目的地），写 visit_progress(left_place)，执行 departPlace hooks，直接结算。
 */
export function completeStationDeparture(c: CityService, visit: VisitRow, at: number): Settlement | null {
  const fresh = visitById(c, visit.visit_id);
  if (!fresh || fresh.state !== 'active') return null;
  const r = c.mustResident(fresh.resident_id);
  if (r.place_id !== HOUSE_STATION || r.trip_id !== null) return null;
  for (const fn of c.hooks.departPlace) fn(r.resident_id, HOUSE_STATION, 'depart_station', at);
  if (!place(HOUSE_STATION)?.hidden && r.in_city) {
    const others = c.presentAt(HOUSE_STATION).filter((x) => x.resident_id !== r.resident_id);
    c.emitTo(others.map((x) => x.resident_id), 'left', { who: card(r), place: HOUSE_STATION }, at);
  }
  progress(c, fresh, 'left_place', at, { place: HOUSE_STATION, to: HOUSE_STATION, eta_ms: at, purpose: 'depart_station' });
  c.db.run("UPDATE visits SET return_reason = COALESCE(return_reason, 'depart_station') WHERE visit_id = ?", fresh.visit_id);
  return settle(c, visitById(c, fresh.visit_id)!, at);
}

/**
 * 买菜差事（城里 0 次模型决策）：抵达店铺后按 plan.errand.items 逐行自动购买、写 outboxPurchase 和 errand_completed，
 * 并按 stay_minutes / auto_return 自动返家。绝不发 public_events 或给旁观者广播任何购买信息。
 */
export function executeGroceryErrand(
  c: CityService,
  r: CityResident,
  visit: VisitRow,
  errand: VisitErrand,
  arriveAt: string,
  at: number,
  diverted: string | null,
  opts?: { deferReturn?: boolean },
): void {
  const fresh = visitById(c, visit.visit_id);
  if (!fresh || fresh.state !== 'active') return;
  const fb = visitFundingOf(c, fresh);

  if (diverted) {
    const missing = errand.items.map((req, lineIndex) => ({
      line_index: lineIndex,
      item: req.item,
      requested_qty: req.qty,
      qty: req.qty,
      missing_qty: req.qty,
      reason: diverted,
    }));
    outbox(c, fresh, 'errand_completed', at, {
      status: 'diverted',
      reason: diverted,
      place: arriveAt,
      ...(errand.payer ? { payer: errand.payer } : {}),
      funding_mode: fb.funding_mode,
      funding_account: fb.funding_account,
      items: [],
      missing,
      pending: [],
      paid_yen: 0,
      purse_yen: walletOfAccount(c, fb.funding_account).balance,
    });
    if (errand.auto_return !== false) {
      const returnReason = `errand_diverted:${diverted}`;
      if (opts?.deferReturn) {
        c.reschedule('visit_return', `visit:${fresh.visit_id}:return`, at, { visitId: fresh.visit_id, reason: returnReason });
      } else {
        beginReturn(c, fresh, returnReason, at);
      }
    } else {
      afterMove(c, fresh, arriveAt);
    }
    return;
  }

  const dest = place(arriveAt);
  const open = dest ? placeOpen(c, dest, at, { origin: 'house' }) : { open: false as const, why: 'closed_hours' as const };
  const items: Record<string, unknown>[] = [];
  const missing: Record<string, unknown>[] = [];
  const pending: Record<string, unknown>[] = [];
  let paidYen = 0;

  if (!dest || !open.open) {
    const reason = open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed';
    for (let lineIndex = 0; lineIndex < errand.items.length; lineIndex++) {
      const req = errand.items[lineIndex]!;
      missing.push({
        line_index: lineIndex,
        item: req.item,
        requested_qty: req.qty,
        qty: req.qty,
        missing_qty: req.qty,
        reason,
      });
    }
  } else {
    const goods = goodsForPlace(dest, c.catalogTime(at, { origin: 'house' }));
    for (let lineIndex = 0; lineIndex < errand.items.length; lineIndex++) {
      const req = errand.items[lineIndex]!;
      const good =
        goods.find((g) => g.sku === req.item) ??
        goods.find((g) => g.type === req.item) ??
        goods.find((g) => {
          const k = kernelItemOf(g.type);
          if (k && k.item === req.item) return true;
          return ingredientIdOf(g.type) === req.item;
        });
      if (!good) {
        missing.push({
          line_index: lineIndex,
          item: req.item,
          requested_qty: req.qty,
          qty: req.qty,
          missing_qty: req.qty,
          reason: 'no_such_good',
        });
        continue;
      }
      const can = spendable(c, r, fresh);
      const w = walletOfAccount(c, fb.funding_account);
      const maxAffordable = Math.floor(can.yen / good.priceYen);
      const buyQty = Math.min(req.qty, maxAffordable);
      if (buyQty < req.qty) {
        const shortReason = w.available >= good.priceYen * (buyQty + 1) ? 'return_fare_reserved' : 'insufficient_funds';
        const missingQty = req.qty - buyQty;
        missing.push({
          line_index: lineIndex,
          item: req.item,
          requested_qty: req.qty,
          qty: missingQty,
          missing_qty: missingQty,
          reason: shortReason,
        });
      }
      if (buyQty <= 0) continue;

      const total = good.priceYen * buyQty;
      const orderId = c.id('ord');
      const itemKey = `${orderId}:${lineIndex}`;
      const insertOrder = (orderStatus: 'pending' | 'completed') => {
        c.db.run(
          'INSERT INTO orders(order_id, resident_id, visit_id, place_id, sku, type, quantity, yen, status, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          orderId,
          r.resident_id,
          fresh.visit_id,
          arriveAt,
          good.sku,
          good.type,
          buyQty,
          total,
          orderStatus,
          at,
          orderStatus === 'completed' ? at : null,
        );
        // 订单创建时固化与本次访问一致的资金模式/付款人/资金账户，避免关单或回迁后再推断
        recordFundingBinding(c, {
          entity_kind: 'order',
          entity_id: orderId,
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
          created_at: at,
        });
      };

      if (c.failpoints.purchaseUnknown?.({ residentId: r.resident_id, sku: good.sku })) {
        // 预先分配回执号，确保关单后若确认为 completed，补结算事件与原差事待决条目保持同一回执标识
        const pendingReceiptId = c.id('rcpt');
        const pendingIngredientId = ingredientIdOf(good.type);
        holdAccount(c, fb.funding_account, total);
        insertOrder('pending');
        c.emitTo([r.resident_id], 'order_pending', { order_id: orderId, what: good.name, yen: total }, at);
        pending.push({
          line_index: lineIndex,
          receipt_id: pendingReceiptId,
          order_id: orderId,
          item_key: itemKey,
          item: req.item,
          sku: good.sku,
          type: good.type,
          requested_qty: req.qty,
          qty: buyQty,
          unit_price_yen: good.priceYen,
          held_yen: total,
          yen: total,
          ...(pendingIngredientId ? { ingredient_id: pendingIngredientId } : {}),
          reason: 'outcome_unknown',
        });
        continue;
      }

      insertOrder('completed');
      ledger(
        c,
        `order:${orderId}`,
        'purchase',
        good.assetId ? good.name : itemName(good.type),
        [[fb.funding_account, -total], [SHOPS, total]],
        fresh.visit_id,
      );
      let engineItemId: string;
      if (good.assetId) {
        const ids = addPurchasedInstances(
          c,
          r.resident_id,
          good.type,
          buyQty,
          { domain: 'city_shop', sku: good.sku, asset_id: good.assetId, place_id: arriveAt },
          { title: good.name, created_at_ms: at },
          fresh.visit_id,
          'held',
        );
        engineItemId = ids[0]!;
      } else {
        engineItemId = addPlain(c, r.resident_id, good.type, buyQty, fresh.visit_id, 'acquired');
      }
      const receiptId = c.id('rcpt');
      const rawKernel = kernelItemOf(good.type);
      const kernel =
        rawKernel?.kind === 'wardrobe_asset'
          ? good.assetId
            ? { kind: 'wardrobe_asset', item: good.assetId }
            : null
          : rawKernel;
      const ingredientId = ingredientIdOf(good.type);
      outboxPurchase(c, fresh, at, {
        what: good.name,
        yen: -total,
        detail: {
          order_id: orderId,
          receipt_id: receiptId,
          item_key: itemKey,
          line_index: lineIndex,
          engine_item_id: engineItemId,
          place: arriveAt,
          sku: good.sku,
          type: good.type,
          qty: buyQty,
          requested_qty: req.qty,
          unit_price_yen: good.priceYen,
          ...(kernel ? { kernel } : {}),
          ...(ingredientId ? { ingredient_id: ingredientId } : {}),
          errand: true,
        },
      });
      items.push({
        receipt_id: receiptId,
        order_id: orderId,
        item_key: itemKey,
        line_index: lineIndex,
        engine_item_id: engineItemId,
        sku: good.sku,
        type: good.type,
        requested_qty: req.qty,
        qty: buyQty,
        unit_price_yen: good.priceYen,
        total_yen: total,
        ...(kernel ? { kernel } : {}),
        ...(ingredientId ? { ingredient_id: ingredientId } : {}),
      });
      paidYen += total;
    }
  }

  const status: 'completed' | 'partial' | 'failed' =
    missing.length === 0 && pending.length === 0 && items.length > 0
      ? 'completed'
      : items.length > 0 || pending.length > 0
        ? 'partial'
        : 'failed';

  outbox(c, fresh, 'errand_completed', at, {
    status,
    place: arriveAt,
    ...(errand.payer ? { payer: errand.payer } : {}),
    funding_mode: fb.funding_mode,
    funding_account: fb.funding_account,
    items,
    missing,
    pending,
    paid_yen: paidYen,
    purse_yen: walletOfAccount(c, fb.funding_account).balance,
  });

  if (errand.auto_return !== false) {
    const stay = typeof errand.stay_minutes === 'number' && errand.stay_minutes > 0 ? errand.stay_minutes : 0;
    if (stay > 0) {
      const sched = effectiveVisitReturnSchedule(c, fresh, arriveAt, at);
      const due = Math.min(at + stay * 60_000, sched.dueMs);
      c.reschedule('visit_return', `visit:${fresh.visit_id}:return`, due, { visitId: fresh.visit_id, reason: 'errand_done' });
    } else {
      beginReturn(c, fresh, 'errand_done', at);
    }
  } else {
    afterMove(c, fresh, arriveAt);
  }
}

// ───────────────────────── 结算 ─────────────────────────

export interface SettlementPurchase {
  order_id: string;
  receipt_id: string;
  item_key: string;
  engine_item_id: string | null;
  place: string;
  sku: string;
  type: string;
  qty: number;
  yen: number;
  kernel?: { kind: string; item: string };
  ingredient_id?: string;
}

export interface Settlement {
  settlement_id: string;
  visit_id: string;
  actor_id: string;
  /** 这次访问在 visit_settled 之前的最后一条 outbox 记录的 seq */
  cutoff_seq: number;
  carry_yen: number;
  purse_final_yen: number;
  funding_mode?: FundingMode;
  payer?: FundingPayer;
  funding_account?: string;
  wallet_projection?: WalletProjection;
  items: {
    engine_item_id: string;
    origin_ref: string | null;
    type: string;
    qty: number;
    fate: 'back' | 'consumed' | 'given' | 'sold' | 'locker' | 'disposed';
    kernel?: { kind: string; item: string };
    instance?: boolean;
    meta?: Record<string, unknown> | null;
  }[];
  consumed: { type: string; qty: number; effect_id: string | null; origin_ref: string | null }[];
  given: { type: string; qty: number; origin_ref: string | null; to: string }[];
  pending: { order_id: string; what: string; yen: number; place: string }[];
  purchases?: SettlementPurchase[];
  spend_summary: { what: string; yen: number }[];
  /** V2.5 打工（及后续委托）结构化收入汇总；与 spend_summary 严格分列，无收入时省略。 */
  income_summary?: SettlementIncomeEntry[];
  notes?: string[];
  settled_at_ms: number;
}

/**
 * 到达小屋门口：在一个事务里生成结算清单、写 visit_settled、状态变成 settled。之后她在城里不能再做任何动作，等内核确认。
 * 结算清单一旦写入不再改。
 */
export function settle(c: CityService, visit: VisitRow, at: number, opts?: { extraNotes?: readonly string[] }): Settlement {
  const fresh = visitById(c, visit.visit_id)!;
  if (fresh.state !== 'returning' && fresh.state !== 'active') throw new Error(`访问 ${fresh.visit_id} 不在可结算的状态：${fresh.state}`);
  const fb = visitFundingOf(c, fresh);
  // 未迁城内账本的桥接访问（bridge_legacy）结账时随身钱包将清零交回桥接池：
  // 若室友主动提前回家导致截标前就到门口结账，先解冻未结竞拍押金归还钱包再汇总余额，避免事后退款破坏零余额不变量。
  if (fb.funding_mode === 'bridge_legacy') {
    withdrawAuctionBids(c, fresh.resident_id, 'visit_settled_before_close', at);
  }
  const w = walletOfAccount(c, fb.funding_account);
  const items: Settlement['items'] = [];
  const notes: string[] = [...(opts?.extraNotes ?? [])];
  for (const it of heldItems(c, fresh.resident_id)) {
    const meta = it.instance === 1 ? parseJson<Record<string, unknown> | null>(it.meta_json, null) : null;
    if (!isCarryHome(it.type)) {
      // carry_home: false 的现点杯装热饮：返家前清理，绝不代喝写 body_effect，也不进储物柜
      notes.push(`未饮完的${itemName(it.type)}（${it.quantity} 份）已在返家前处理，未带回或寄存。`);
      items.push({
        engine_item_id: it.item_id,
        origin_ref: it.origin_ref,
        type: it.type,
        qty: it.quantity,
        fate: 'disposed',
        ...(meta ? { instance: true, meta } : {}),
      });
      continue;
    }
    const rawKernel = kernelItemOf(it.type);
    let resolvedKernel = rawKernel;
    if (it.origin_ref === null && rawKernel?.kind === 'wardrobe_asset') {
      const aid = trustedAssetIdOf(it);
      resolvedKernel = aid ? { kind: 'wardrobe_asset', item: aid } : null;
    }
    // 借来的东西不是她的，不能变成家里的东西（v4 起雨伞能回家，借来的伞仍然留在城里）
    if (it.origin_ref === null && it.borrowed_from !== null) resolvedKernel = null;
    // 带出来的物品原样回家；城里得到的要映射表里有（且具名服饰具备可信 asset_id）才能回家，否则留在城市储物柜
    // Plain gifts may be split or merged on transfer. Restore the trusted display name from the type.
    const giftTitle = resolvedKernel?.kind === 'gift' && itemType(it.type)?.homeGift ? itemName(it.type) : undefined;
    const fate = it.origin_ref !== null || resolvedKernel ? 'back' : 'locker';
    items.push({
      engine_item_id: it.item_id,
      origin_ref: it.origin_ref,
      type: it.type,
      qty: it.quantity,
      fate,
      ...(resolvedKernel && it.origin_ref === null ? { kernel: resolvedKernel } : {}),
      ...(giftTitle ? { meta: { title: giftTitle } } : {}),
      ...(meta ? { instance: true, meta } : {}),
    });
  }
  // 本次访问期间她在车站主动存入储物柜且仍留在柜中的物品，也记入结算摘要（fate = 'locker'）
  const manualStored = c.db.all<ItemRow & Row>(
    "SELECT * FROM items WHERE owner_id = ? AND visit_id = ? AND state = 'locker' AND quantity > 0 ORDER BY item_id",
    fresh.resident_id,
    fresh.visit_id,
  );
  for (const it of manualStored) {
    const meta = it.instance === 1 ? parseJson<Record<string, unknown> | null>(it.meta_json, null) : null;
    items.push({
      engine_item_id: it.item_id,
      origin_ref: null,
      type: it.type,
      qty: it.quantity,
      fate: 'locker',
      ...(meta ? { instance: true, meta } : {}),
    });
  }
  const moves = c.db.all<Row>("SELECT item_id, type, origin_ref, quantity, fate, effect_id, counterparty FROM item_events WHERE visit_id = ? AND resident_id = ? AND fate IN ('consumed','given','sold') ORDER BY event_id", fresh.visit_id, fresh.resident_id);
  const consumed: Settlement['consumed'] = [];
  const given: Settlement['given'] = [];
  for (const m of moves) {
    items.push({ engine_item_id: String(m.item_id), origin_ref: m.origin_ref as string | null, type: String(m.type), qty: Number(m.quantity), fate: m.fate as 'consumed' | 'given' | 'sold' });
    if (m.fate === 'consumed') consumed.push({ type: String(m.type), qty: Number(m.quantity), effect_id: (m.effect_id as string | null) ?? null, origin_ref: m.origin_ref as string | null });
    if (m.fate === 'given') given.push({ type: String(m.type), qty: Number(m.quantity), origin_ref: m.origin_ref as string | null, to: c.resident(String(m.counterparty))?.name ?? '' });
  }
  const pending = c.db
    .all<Row>("SELECT order_id, sku, type, quantity, yen, place_id FROM orders WHERE visit_id = ? AND status = 'pending' ORDER BY created_at, order_id", fresh.visit_id)
    .map((o) => ({ order_id: String(o.order_id), what: itemName(String(o.type)), yen: Number(o.yen), place: String(o.place_id) }));
  const completedOrders = c.db.all<Row>(
    "SELECT order_id, place_id, sku, type, quantity, yen FROM orders WHERE visit_id = ? AND status = 'completed' ORDER BY created_at, order_id",
    fresh.visit_id,
  );
  const purchases: SettlementPurchase[] = [];
  if (completedOrders.length > 0) {
    const outboxMetaByOrder = new Map<
      string,
      { receipt_id?: string; item_key?: string; engine_item_id?: string; kernel?: { kind: string; item: string } }
    >();
    for (const row of c.db.all<{ payload: string } & Row>(
      "SELECT payload FROM bridge_outbox WHERE visit_id = ? AND kind = 'purchase' ORDER BY seq",
      fresh.visit_id,
    )) {
      const p = parseJson<Record<string, unknown>>(row.payload, {});
      if (typeof p.order_id !== 'string' || !p.order_id) continue;
      const prev = outboxMetaByOrder.get(p.order_id) ?? {};
      const k = p.kernel as { kind?: unknown; item?: unknown } | undefined;
      outboxMetaByOrder.set(p.order_id, {
        ...(prev.receipt_id ? { receipt_id: prev.receipt_id } : {}),
        ...(prev.item_key ? { item_key: prev.item_key } : {}),
        ...(prev.engine_item_id ? { engine_item_id: prev.engine_item_id } : {}),
        ...(prev.kernel ? { kernel: prev.kernel } : {}),
        ...(typeof p.receipt_id === 'string' && p.receipt_id ? { receipt_id: p.receipt_id } : {}),
        ...(typeof p.item_key === 'string' && p.item_key ? { item_key: p.item_key } : {}),
        ...(typeof p.engine_item_id === 'string' && p.engine_item_id ? { engine_item_id: p.engine_item_id } : {}),
        ...(k && typeof k.kind === 'string' && typeof k.item === 'string' && k.item !== '*' ? { kernel: { kind: k.kind, item: k.item } } : {}),
      });
    }
    const receiptMetaByOrder = new Map<string, { receipt_id: string; item_key?: string; engine_item_id?: string }>();
    for (const row of c.db.all<{ receipt_id: string; response: string } & Row>(
      "SELECT receipt_id, response FROM bridge_receipts WHERE visit_id = ? AND op = 'act' ORDER BY rowid",
      fresh.visit_id,
    )) {
      const rec = parseJson<{ payload?: Record<string, unknown> }>(row.response, {});
      const pl = rec.payload;
      if (!pl || typeof pl.order_id !== 'string' || !pl.order_id) continue;
      const itemObj = pl.item as { item_id?: unknown } | undefined;
      receiptMetaByOrder.set(pl.order_id, {
        receipt_id: String(row.receipt_id),
        ...(typeof pl.item_key === 'string' && pl.item_key ? { item_key: pl.item_key } : {}),
        ...(typeof itemObj?.item_id === 'string' && itemObj.item_id ? { engine_item_id: itemObj.item_id } : {}),
      });
    }
    const acquiredItemByType = new Map<string, string>();
    for (const it of c.db.all<{ item_id: string; type: string } & Row>(
      'SELECT item_id, type FROM items WHERE owner_id = ? AND visit_id = ? AND origin_ref IS NULL ORDER BY created_at, item_id',
      fresh.resident_id,
      fresh.visit_id,
    )) {
      if (!acquiredItemByType.has(String(it.type))) acquiredItemByType.set(String(it.type), String(it.item_id));
    }
    for (const o of completedOrders) {
      const orderId = String(o.order_id);
      const orderType = String(o.type);
      const om = outboxMetaByOrder.get(orderId);
      const rm = receiptMetaByOrder.get(orderId);
      const receiptId = om?.receipt_id ?? rm?.receipt_id ?? `ord:${orderId}`;
      const itemKey = om?.item_key ?? rm?.item_key ?? `${orderId}:0`;
      const engineItemId = om?.engine_item_id ?? rm?.engine_item_id ?? acquiredItemByType.get(orderType) ?? null;
      let resolvedKernel: { kind: string; item: string } | null = om?.kernel ?? kernelItemOf(orderType);
      if (resolvedKernel?.kind === 'wardrobe_asset' && resolvedKernel.item === '*') {
        const itemRow = engineItemId
          ? c.db.get<Pick<ItemRow, 'type' | 'origin_json'> & Row>('SELECT type, origin_json FROM items WHERE item_id = ?', engineItemId)
          : undefined;
        const aid = itemRow ? trustedAssetIdOf(itemRow) : null;
        resolvedKernel = aid ? { kind: 'wardrobe_asset', item: aid } : null;
      }
      const ingredientId = ingredientIdOf(orderType);
      purchases.push({
        order_id: orderId,
        receipt_id: receiptId,
        item_key: itemKey,
        engine_item_id: engineItemId,
        place: String(o.place_id),
        sku: String(o.sku),
        type: orderType,
        qty: Number(o.quantity),
        yen: Number(o.yen),
        ...(resolvedKernel ? { kernel: resolvedKernel } : {}),
        ...(ingredientId ? { ingredient_id: ingredientId } : {}),
      });
    }
  }
  const incomeSummary = incomeSummaryOfVisit(c, fresh);
  const settlement: Settlement = {
    settlement_id: c.id('set'),
    visit_id: fresh.visit_id,
    actor_id: fresh.actor_id,
    cutoff_seq: c.db.scalar('SELECT COALESCE(MAX(seq), 0) FROM bridge_outbox WHERE visit_id = ?', fresh.visit_id),
    carry_yen: fresh.carry_yen,
    // city_personal 直接花城里个人账户，回家不做桥接清零划回（purse_final_yen 恒为 0）；桥接模式照旧带回可用余额
    purse_final_yen: fb.funding_mode === 'city_personal' ? 0 : w.available,
    funding_mode: fb.funding_mode,
    payer: fb.payer,
    funding_account: fb.funding_account,
    ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, fresh.resident_id, at) } : {}),
    items,
    consumed,
    given,
    pending,
    ...(purchases.length > 0 ? { purchases } : {}),
    spend_summary: spendSummaryOfAccount(c, fresh.visit_id, fb.funding_account),
    ...(incomeSummary.length > 0 ? { income_summary: incomeSummary } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    settled_at_ms: at,
  };
  c.db.run(
    "UPDATE visits SET state = 'settled', settlement_id = ?, settlement_json = ?, purse_final_yen = ?, settled_at = ?, returning_at = COALESCE(returning_at, ?) WHERE visit_id = ?",
    settlement.settlement_id,
    JSON.stringify(settlement),
    settlement.purse_final_yen,
    at,
    at,
    fresh.visit_id,
  );
  c.db.run('UPDATE residents SET in_city = 0, revision = revision + 1 WHERE resident_id = ?', fresh.resident_id);
  c.cancelJob(`visit:${fresh.visit_id}:return`);
  outbox(c, visitById(c, fresh.visit_id)!, 'visit_settled', at, { ...settlement }, `${fresh.visit_id}:settled`);
  c.emitTo([fresh.resident_id], 'visit_settled', { visit_id: fresh.visit_id }, at);
  return settlement;
}

// ───────────────────────── 回执 ─────────────────────────

export interface BridgeReceipt {
  receipt_id: string;
  request_id: string;
  visit_id: string;
  state: string;
  accepted_at_ms: number;
  payload: Record<string, unknown>;
  replayed?: true;
}

/** 规范化 JSON 的 SHA-256：请求体去掉 request_id 和 payload_hash 之后，键按字典序、无空白。 */
export function bridgePayloadHash(body: Record<string, unknown>): string {
  const { request_id: _r, payload_hash: _h, ...rest } = body;
  return sha256(stableStringify(rest));
}

/**
 * 桥接写请求的统一外壳：校验请求号和内容哈希 → 查永久回执（同号同内容返回原回执，同号不同内容 409）→ 执行 → 写回执。
 * 执行和回执在同一个事务里。执行抛错时不留回执：调用方修正后可以用同一个请求号再试。
 */
export function withReceipt(
  c: CityService,
  op: string,
  visitId: string,
  body: Record<string, unknown>,
  run: (receiptId: string) => { state: string; payload: Record<string, unknown> },
): BridgeReceipt {
  const requestId = typeof body.request_id === 'string' ? body.request_id : '';
  if (!BRIDGE_REQUEST_ID_RE.test(requestId)) throw cityBadRequest('需要 request_id（8~160 个字母、数字或 -_.:）。重试用同一个。');
  if (!VISIT_ID_RE.test(visitId)) throw cityBadRequest('visit_id 不合法。');
  const hash = bridgePayloadHash(body);
  if (body.payload_hash !== undefined && body.payload_hash !== hash) {
    throw new CityError('BAD_REQUEST', 'payload_hash 和请求内容对不上。', 'payload_hash_mismatch', { expected: hash });
  }
  c.metrics.bridgeRequests++;
  return c.commit(() => {
    const existing = c.db.get<Row>('SELECT * FROM bridge_receipts WHERE request_id = ?', requestId);
    if (existing) {
      if (existing.payload_hash !== hash || existing.op !== op || existing.visit_id !== visitId) {
        throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
      }
      c.metrics.replays++;
      const receipt = parseJson<BridgeReceipt>(existing.response as string, {} as BridgeReceipt);
      if (op === 'act') projectReceiptContent(c, receipt.payload, visitById(c, visitId)?.resident_id);
      return { ...receipt, replayed: true as const };
    }
    c.assertRunning();
    const receiptId = c.id('rcpt');
    const out = run(receiptId);
    const receipt: BridgeReceipt = { receipt_id: receiptId, request_id: requestId, visit_id: visitId, state: out.state, accepted_at_ms: c.now(), payload: out.payload };
    const stored = op === 'act' ? { ...receipt, payload: { ...receipt.payload, ...receiptContentRefs(c, receipt.payload) } } : receipt;
    c.db.run('INSERT INTO bridge_receipts(request_id, receipt_id, op, visit_id, payload_hash, state, accepted_at_ms, response) VALUES (?,?,?,?,?,?,?,?)', requestId, receipt.receipt_id, op, visitId, hash, out.state, receipt.accepted_at_ms, JSON.stringify(stored));
    return receipt;
  });
}

// ───────────────────────── 桥接操作 ─────────────────────────

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

function memberOf(c: CityService, actorId: unknown): { actor_id: string; resident_id: string; last_epoch: number } {
  const row = typeof actorId === 'string' ? c.db.get<{ actor_id: string; resident_id: string; last_epoch: number }>('SELECT * FROM house_members WHERE actor_id = ?', actorId) : undefined;
  if (!row) throw new CityError('NOT_FOUND', '没有这位室友的身份映射。', 'unknown_actor');
  return row;
}

/** POST /visits/prepare：建待接收记录。随身钱包和物品此时还没有激活。 */
export function prepareVisit(c: CityService, body: Record<string, unknown>): BridgeReceipt {
  const visitId = typeof body.visit_id === 'string' ? body.visit_id : '';
  return withReceipt(c, 'prepare', visitId, body, () => {
    const now = c.now();
    if (c.db.get('SELECT 1 AS x FROM business_keys WHERE key = ?', `visit-aborted:${visitId}`)) throw cityConflict('这次访问已经取消了。', 'visit_aborted');
    if (visitById(c, visitId)) throw cityConflict('这个 visit_id 已经用过了。', 'visit_exists');
    if (body.protocol !== BRIDGE_PROTOCOL) throw new CityError('VERSION_MISMATCH', `协议版本不对，这里是 ${BRIDGE_PROTOCOL}。`, 'protocol', { protocol: BRIDGE_PROTOCOL });
    const mappingsVersion = c.bridgeMappings.version;
    if (body.mappings_version !== mappingsVersion) {
      throw new CityError('VERSION_MISMATCH', '物品与效果映射表的版本不一致。', 'mappings_version', { mappings_version: mappingsVersion, city_catalog_version: CITY_CATALOG_VERSION });
    }
    const member = memberOf(c, body.actor_id);
    assertResidentAction(c, c.mustResident(member.resident_id));
    const carry = (body.carry ?? {}) as { yen?: unknown; items?: unknown };
    if (!isInt(carry.yen) || carry.yen < 0 || carry.yen > 10_000_000) throw cityBadRequest('carry.yen 要是 0 到一千万之间的整数空币。');
    const rawItems = carry.items ?? [];
    if (!Array.isArray(rawItems) || rawItems.length > 20) throw cityBadRequest('carry.items 要是一个列表，最多 20 项。');
    const items: CarryItem[] = [];
    const refs = new Set<string>();
    for (const raw of rawItems as Record<string, unknown>[]) {
      const ref = typeof raw?.ref === 'string' ? raw.ref : '';
      const kernel = (raw?.kernel ?? {}) as { kind?: unknown; item?: unknown };
      if (!/^[^\s]{1,160}$/.test(ref) || refs.has(ref)) throw cityBadRequest('carry.items[].ref 要是不重复的内核资源 ID。');
      if (!isInt(raw.qty) || raw.qty < 1 || raw.qty > 99) throw cityBadRequest('carry.items[].qty 要是 1 到 99 的整数。');
      const engineType = engineTypeOf(kernel);
      // 映射表里没有的类型出门不能带（规格 3.5.1）。内核出门前就该拦下，这里再拦一次
      if (!engineType) throw cityPrecondition('这件东西不在映射表里，不能带进城。', 'item_not_mapped', { ref });
      refs.add(ref);
      const meta = raw.meta !== undefined ? sanitizeItemMeta(raw.meta) : null;
      items.push({ ref, kernel: { kind: String(kernel.kind), item: String(kernel.item) }, qty: raw.qty, engine_type: engineType, ...(meta ? { meta } : {}) });
    }
    const plan = (body.plan ?? {}) as Record<string, unknown>;
    const houseScope = c.catalogScope({ origin: 'house' });
    const dest =
      typeof plan.destination === 'string'
        ? uniquePublicPlace(plan.destination, c.publicPlaceFilter({ origin: 'house' }))?.place
        : undefined;
    if (!dest) {
      if (c.expansionCatalogedWardsEnabled && typeof plan.destination === 'string') {
        const catArea = findCatalogedAreaTarget(plan.destination, houseScope);
        if (catArea) throw areaNotOpenError(catArea);
      }
      throw cityPrecondition('计划里的目的地不存在。也可以写地点的中文名。', 'no_such_place');
    }
    if (!isInt(plan.start_at_ms) || !isInt(plan.return_by_ms) || plan.return_by_ms <= plan.start_at_ms || plan.return_by_ms <= now) {
      throw cityBadRequest('plan.start_at_ms / plan.return_by_ms 要是 UTC 毫秒整数，return_by 要晚于出发时间和现在。');
    }
    let handover: VisitHandover | undefined;
    if (plan.handover !== undefined) {
      if (plan.handover !== 'house' && plan.handover !== 'depart_station' && plan.handover !== 'arrive_station') {
        throw cityBadRequest('plan.handover 只能是 house、depart_station 或 arrive_station。', 'bad_handover');
      }
      handover = plan.handover;
    }
    let stationDwell: number | undefined;
    if (plan.station_dwell_minutes !== undefined) {
      if (!isInt(plan.station_dwell_minutes) || plan.station_dwell_minutes < 0 || plan.station_dwell_minutes > 30) {
        throw cityBadRequest('plan.station_dwell_minutes 要是 0 到 30 的整数。', 'bad_station_dwell');
      }
      stationDwell = plan.station_dwell_minutes;
    }
    if (handover === 'depart_station' || handover === 'arrive_station') {
      if (dest.id !== HOUSE_STATION) {
        throw cityBadRequest('handover 为 depart_station / arrive_station 时，plan.destination 必须是日和坂站（hiyorizaka:station）。', 'bad_handover_destination');
      }
      if (plan.errand !== undefined) {
        throw cityBadRequest('handover 为 depart_station / arrive_station 时不能同时带 errand。', 'handover_errand_conflict');
      }
    }
    let errand: VisitErrand | undefined;
    if (plan.errand !== undefined) {
      if (!plan.errand || typeof plan.errand !== 'object' || Array.isArray(plan.errand)) {
        throw cityBadRequest('plan.errand 要是一个对象。', 'bad_errand');
      }
      const rawErrand = plan.errand as Record<string, unknown>;
      if (rawErrand.kind !== 'grocery') {
        throw cityBadRequest('plan.errand.kind 只能是 grocery。', 'bad_errand');
      }
      if (!Array.isArray(rawErrand.items) || rawErrand.items.length < 1 || rawErrand.items.length > 30) {
        throw cityBadRequest('plan.errand.items 要是 1 到 30 项的清单。', 'bad_errand_items');
      }
      const parsedItems: VisitErrandItem[] = [];
      for (const rawEntry of rawErrand.items) {
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
          throw cityBadRequest('plan.errand.items[] 要是包含 item 和 qty 的对象。', 'bad_errand_items');
        }
        const entry = rawEntry as Record<string, unknown>;
        const itemStr = typeof entry.item === 'string' ? entry.item.trim() : '';
        if (!itemStr || itemStr.length > 80) {
          throw cityBadRequest('plan.errand.items[].item 要是非空字符串。', 'bad_errand_items');
        }
        if (!isInt(entry.qty) || entry.qty < 1 || entry.qty > 99) {
          throw cityBadRequest('plan.errand.items[].qty 要是 1 到 99 的整数。', 'bad_errand_items');
        }
        parsedItems.push({ item: itemStr, qty: entry.qty });
      }
      let payer: 'house' | 'self' | undefined;
      if (rawErrand.payer !== undefined) {
        if (rawErrand.payer !== 'house' && rawErrand.payer !== 'self') {
          throw cityBadRequest('plan.errand.payer 只能是 house 或 self。', 'bad_errand_payer');
        }
        payer = rawErrand.payer;
      }
      let stayMinutes: number | undefined;
      if (rawErrand.stay_minutes !== undefined) {
        if (!isInt(rawErrand.stay_minutes) || rawErrand.stay_minutes < 0 || rawErrand.stay_minutes > 120) {
          throw cityBadRequest('plan.errand.stay_minutes 要是 0 到 120 的整数。', 'bad_errand_stay');
        }
        stayMinutes = rawErrand.stay_minutes;
      }
      let autoReturn: boolean | undefined;
      if (rawErrand.auto_return !== undefined) {
        if (typeof rawErrand.auto_return !== 'boolean') {
          throw cityBadRequest('plan.errand.auto_return 必须是布尔值。', 'bad_errand_auto_return');
        }
        autoReturn = rawErrand.auto_return;
      }
      errand = {
        kind: 'grocery',
        ...(payer !== undefined ? { payer } : {}),
        items: parsedItems,
        ...(stayMinutes !== undefined ? { stay_minutes: stayMinutes } : {}),
        ...(autoReturn !== undefined ? { auto_return: autoReturn } : {}),
      };
    }
    const parseOwnerDateId = (raw: unknown): string | undefined => {
      if (raw === undefined || raw === null) return undefined;
      if (typeof raw !== 'string') {
        throw cityBadRequest('owner_date_id 必须是 1~120 字符的非空字符串。', 'bad_owner_date_id');
      }
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 120) {
        throw cityBadRequest('owner_date_id 必须是 1~120 字符的非空字符串。', 'bad_owner_date_id');
      }
      return trimmed;
    };
    const topOwnerDateId = parseOwnerDateId(body.owner_date_id);
    const planOwnerDateId = parseOwnerDateId(plan.owner_date_id);
    if (topOwnerDateId !== undefined && planOwnerDateId !== undefined && topOwnerDateId !== planOwnerDateId) {
      throw cityBadRequest('顶层 owner_date_id 与 plan.owner_date_id 不一致。', 'bad_owner_date_id');
    }
    const ownerDateId = topOwnerDateId ?? planOwnerDateId;

    const open = c.db.get<{ visit_id: string }>("SELECT visit_id FROM visits WHERE actor_id = ? AND state IN ('prepared','active','returning','settling','settled')", member.actor_id);
    if (open) throw cityConflict('这位室友还有一次没结束的访问。', 'visit_open', { visit_id: open.visit_id });

    // 解析并在访问创建时固化 (funding_mode, payer, funding_account)，创建后不可更改
    let explicitFundingMode: FundingMode | undefined;
    if (body.funding_mode !== undefined) {
      if (
        body.funding_mode !== 'city_personal' &&
        body.funding_mode !== 'bridge_legacy' &&
        body.funding_mode !== 'bridge_house_errand'
      ) {
        throw cityBadRequest('funding_mode 只能是 city_personal、bridge_legacy 或 bridge_house_errand。', 'bad_funding_mode');
      }
      explicitFundingMode = body.funding_mode;
    }
    let explicitPayer: 'self' | 'house' | undefined;
    if (body.payer !== undefined) {
      if (body.payer !== 'self' && body.payer !== 'house') {
        throw cityBadRequest('payer 只能是 self 或 house。', 'bad_payer');
      }
      explicitPayer = body.payer;
    }
    if (explicitPayer !== undefined && errand?.payer !== undefined && explicitPayer !== errand.payer) {
      throw cityConflict('顶层 payer 与 plan.errand.payer 不一致。', 'payer_mismatch');
    }
    const isHouseGroceryErrand = errand?.kind === 'grocery' && errand.payer === 'house';
    if (!isHouseGroceryErrand && explicitPayer === 'house') {
      throw cityConflict('只有家用买菜差事（plan.errand.kind=grocery 且 payer=house）才能使用 house 付款。', 'payer_mismatch');
    }
    if (isHouseWalletFrozen(c, member.actor_id)) {
      throw cityConflict('该室友钱包正在迁移或回迁冻结中，暂不能发起新访问。', 'wallet_frozen');
    }
    const migrated = isHouseWalletMigrated(c, member.actor_id);
    let fundingMode: FundingMode;
    let fundingPayer: FundingPayer;
    let fundingAccount: string;
    if (migrated) {
      if (isHouseGroceryErrand) {
        if (explicitFundingMode !== undefined && explicitFundingMode !== 'bridge_house_errand') {
          throw cityConflict('已迁移室友的家用买菜差事必须使用 bridge_house_errand 资金模式。', 'funding_mode_mismatch');
        }
        if (explicitPayer !== undefined && explicitPayer !== 'house') {
          throw cityConflict('家用买菜差事的付款人必须为 house。', 'payer_mismatch');
        }
        fundingMode = 'bridge_house_errand';
        fundingPayer = 'house';
        fundingAccount = visitHouseAccountOf(visitId);
      } else {
        if (explicitFundingMode !== undefined && explicitFundingMode !== 'city_personal') {
          throw cityConflict('已迁移室友的个人外出必须使用 city_personal 资金模式。', 'funding_mode_mismatch');
        }
        if (explicitPayer !== undefined && explicitPayer !== 'self') {
          throw cityConflict('个人外出的付款人必须为 self。', 'payer_mismatch');
        }
        if (carry.yen !== 0) {
          throw cityConflict(
            '已迁移室友的个人外出直接花费城里个人账户，carry.yen 必须为 0，不能经桥接带出现金。',
            'city_personal_nonzero_carry',
          );
        }
        fundingMode = 'city_personal';
        fundingPayer = 'self';
        fundingAccount = purseOf(member.resident_id);
      }
    } else {
      if (explicitFundingMode === 'city_personal') {
        throw cityConflict('该室友钱包尚未迁入晴空都账本，不能使用 city_personal 资金模式。', 'wallet_not_migrated');
      }
      if (explicitFundingMode === 'bridge_house_errand') {
        if (!isHouseGroceryErrand) {
          throw cityConflict('只有家用买菜差事（plan.errand.payer=house）才能使用 bridge_house_errand 资金模式。', 'funding_mode_mismatch');
        }
        fundingMode = 'bridge_house_errand';
        fundingPayer = 'house';
        fundingAccount = visitHouseAccountOf(visitId);
      } else {
        fundingMode = 'bridge_legacy';
        fundingPayer = isHouseGroceryErrand ? 'house' : 'self';
        fundingAccount = purseOf(member.resident_id);
      }
    }

    const storedPlan: VisitPlan = {
      destination: dest.id,
      start_at_ms: plan.start_at_ms,
      return_by_ms: plan.return_by_ms,
      ...(handover !== undefined ? { handover } : {}),
      ...(stationDwell !== undefined ? { station_dwell_minutes: stationDwell } : {}),
      ...(errand !== undefined ? { errand } : {}),
      ...(ownerDateId !== undefined ? { owner_date_id: ownerDateId } : {}),
    };
    c.db.run(
      `INSERT INTO visits(visit_id, actor_id, resident_id, state, protocol, vocab_version, city_catalog_version, mappings_version, carry_yen, carry_items_json, plan_json, source_hold_ref, return_by_ms, prepared_at)
       VALUES (?,?,?,'prepared',?,?,?,?,?,?,?,?,?,?)`,
      visitId,
      member.actor_id,
      member.resident_id,
      BRIDGE_PROTOCOL,
      typeof body.vocab_version === 'string' ? body.vocab_version.slice(0, 80) : null,
      CITY_CATALOG_VERSION,
      mappingsVersion,
      carry.yen,
      JSON.stringify(items),
      JSON.stringify(storedPlan),
      typeof body.source_hold_ref === 'string' ? body.source_hold_ref.slice(0, 160) : null,
      plan.return_by_ms,
      now,
    );
    recordFundingBinding(c, {
      entity_kind: 'visit',
      entity_id: visitId,
      funding_mode: fundingMode,
      payer: fundingPayer,
      funding_account: fundingAccount,
      created_at: now,
    });
    // 兜底：内核 prepare 之后再也没来（既不 commit 也不 abort），到最晚回家时刻这条记录自动作废，不挡她下一次出门
    c.schedule('visit_prepared_expire', `prep:${visitId}`, plan.return_by_ms, { visitId });
    return {
      state: 'prepared',
      payload: {
        city_catalog_version: CITY_CATALOG_VERSION,
        mappings_version: mappingsVersion,
        carry_yen: carry.yen,
        funding_mode: fundingMode,
        payer: fundingPayer,
        funding_account: fundingAccount,
        items: items.map((i) => ({ ref: i.ref, engine_type: i.engine_type, qty: i.qty })),
        plan: storedPlan,
      },
    };
  });
}

/** POST /visits/{id}/commit：激活随身钱包和物品，动作权交给城市。 */
export function commitVisit(c: CityService, visitId: string, body: Record<string, unknown>): BridgeReceipt {
  return withReceipt(c, 'commit', visitId, body, () => {
    const now = c.now();
    const visit = visitById(c, visitId);
    if (!visit) throw new CityError('NOT_FOUND', '没有这次访问。请先 prepare。', 'no_such_visit');
    const transferId = typeof body.transfer_id === 'string' ? body.transfer_id : '';
    if (!BRIDGE_REQUEST_ID_RE.test(transferId)) throw cityBadRequest('需要 transfer_id。');
    if (!isInt(body.domain_epoch) || body.domain_epoch < 1) throw cityBadRequest('需要 domain_epoch（正整数）。');
    if (visit.state !== 'prepared') {
      if (visit.state === 'aborted') throw cityConflict('这次访问已经取消了。', 'visit_aborted');
      // 换了请求号重发同一次交接：返回当时的回执，不会二次入账
      if (visit.transfer_id === transferId && visit.domain_epoch === body.domain_epoch) {
        const original = c.db.get<Row>("SELECT response FROM bridge_receipts WHERE visit_id = ? AND op = 'commit' ORDER BY rowid LIMIT 1", visitId);
        if (original) {
          const rec = parseJson<BridgeReceipt>(original.response as string, {} as BridgeReceipt);
          return { state: rec.state, payload: { ...rec.payload, original_receipt_id: rec.receipt_id, original_request_id: rec.request_id } };
        }
      }
      throw cityConflict('这次访问已经交接过了，内容和这次请求不一样。', 'already_committed', { state: visit.state });
    }
    if (c.db.get('SELECT 1 AS x FROM visits WHERE transfer_id = ?', transferId)) throw cityConflict('这个 transfer_id 已经用于另一次访问。', 'transfer_conflict');
    const member = memberOf(c, visit.actor_id);
    assertResidentAction(c, c.mustResident(member.resident_id));
    if (body.domain_epoch <= member.last_epoch) {
      throw new CityError('STALE_DOMAIN_EPOCH', '动作权代次是旧的。', undefined, { last_epoch: member.last_epoch });
    }
    const r = c.mustResident(visit.resident_id);
    ensurePurse(c, r.resident_id);
    const fb = visitFundingOf(c, visit);
    // 按创建时固化的 funding_mode 激活资金账户：
    //  - city_personal：直接花城里 acct:<resident_id>，绝不写 visit:<id>:in 桥接分录；
    //  - bridge_house_errand：只给本次访问建隔离系统账户 visit-house:<visit_id>，与个人账户物理隔开；
    //  - bridge_legacy：沿用既有桥接带入 acct:<resident_id>。
    if (fb.funding_mode === 'bridge_house_errand') {
      ensureVisitHouseAccount(c, visitId);
      ledger(c, `visit:${visitId}:in`, 'visit_in', '出门（家用差事）', [[BRIDGE, -visit.carry_yen], [fb.funding_account, visit.carry_yen]], visitId);
    } else if (fb.funding_mode === 'bridge_legacy') {
      ledger(c, `visit:${visitId}:in`, 'visit_in', '出门', [[BRIDGE, -visit.carry_yen], [fb.funding_account, visit.carry_yen]], visitId);
    }
    const purseYen = fb.funding_mode === 'city_personal' ? walletOfAccount(c, fb.funding_account).balance : visit.carry_yen;
    // 物品：每件带出来的资源一行，记着它在内核里的来历
    const carried = parseJson<CarryItem[]>(visit.carry_items_json, []).map((it) => ({
      ref: it.ref,
      engine_type: it.engine_type,
      qty: it.qty,
      engine_item_id: addCarried(c, r.resident_id, it.engine_type, it.qty, it.ref, { domain: 'ai-house', ref: it.ref, transfer_id: transferId }, visitId, it.meta),
    }));
    c.db.run('UPDATE house_members SET last_epoch = ? WHERE actor_id = ?', body.domain_epoch, member.actor_id);
    c.db.run("UPDATE visits SET state = 'active', transfer_id = ?, domain_epoch = ?, committed_at = ? WHERE visit_id = ?", transferId, body.domain_epoch, now, visitId);
    const plan = parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan);
    if (plan.handover === 'arrive_station') {
      // 一日游/过夜从日和坂站归来进城：直接出现在日和坂站，短暂驻足后步行回小屋门口并结算
      c.db.run('UPDATE residents SET in_city = 1, place_id = ?, trip_id = NULL, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?', HOUSE_STATION, now, r.resident_id);
      const arrivedRes = c.mustResident(r.resident_id);
      for (const fn of c.hooks.arrivePlace) fn(arrivedRes.resident_id, HOUSE_STATION, now);
      announceArrival(c, arrivedRes, HOUSE_STATION, now);
      const active = visitById(c, visitId)!;
      progress(c, active, 'arrived_station', now, { place: HOUSE_STATION });
      const dwell = plan.station_dwell_minutes ?? 1;
      const due = Math.min(now + dwell * 60_000, effectiveVisitReturnSchedule(c, active, HOUSE_STATION, now).dueMs);
      c.reschedule('visit_return', `visit:${active.visit_id}:return`, due, { visitId: active.visit_id, reason: 'station_arrival' });
      return {
        state: 'active',
        payload: {
          transfer_id: transferId,
          domain_epoch: body.domain_epoch,
          purse_yen: purseYen,
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
          ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, r.resident_id, now) } : {}),
          return_reserve_yen: 0,
          items: carried,
          trip: null,
        },
      };
    }
    c.db.run('UPDATE residents SET in_city = 1, place_id = ?, trip_id = NULL, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?', HOUSE_ENTRANCE, now, r.resident_id);
    const active = visitById(c, visitId)!;
    afterMove(c, active, HOUSE_ENTRANCE);
    // 按计划自动排一段到目的地的行程。排不了（目的地关门、满了）不算交接失败：她留在门口，由她自己改主意
    let trip: Record<string, unknown> | null = null;
    let planBlocked: string | null = null;
    try {
      const t = startTrip(c, c.mustResident(r.resident_id), plan.destination, 'travel', now, active);
      trip = { trip_id: t.trip_id, to: t.to_place, ends_at_ms: t.ends_at };
    } catch (e) {
      if (!(e instanceof CityError)) throw e;
      planBlocked = e.reason ?? e.code;
      // 旧访问保留准备版本与原计划，关闸后新发的通知不再指向室友不可见的支路。
      const hiddenBranch = place(plan.destination)?.wave3StageB && !c.catalogScope(r).includeWave3StageB;
      if (plan.errand?.kind === 'grocery') {
        const here = hiddenBranch ? HOUSE_ENTRANCE : plan.destination;
        executeGroceryErrand(c, c.mustResident(r.resident_id), active, plan.errand, here, now, planBlocked, { deferReturn: true });
      } else {
        wake(c, active, 'plan_blocked', now, {
          ...(!hiddenBranch ? { destination: plan.destination } : {}), reason: planBlocked, message: e.message,
        });
      }
    }
    return {
      state: 'active',
      payload: {
        transfer_id: transferId,
        domain_epoch: body.domain_epoch,
        purse_yen: purseYen,
        funding_mode: fb.funding_mode,
        payer: fb.payer,
        funding_account: fb.funding_account,
        ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, r.resident_id, now) } : {}),
        return_reserve_yen: visitHomeward(c, trip ? plan.destination : HOUSE_ENTRANCE).fareYen,
        items: carried,
        trip,
        ...(planBlocked ? { plan_blocked: planBlocked } : {}),
      },
    };
  });
}

/** POST /visits/{id}/abort：只在 commit 之前有效。没见过的 visit_id 也记下来，之后迟到的 prepare 会被拒绝。 */
export function abortVisit(c: CityService, visitId: string, body: Record<string, unknown>): BridgeReceipt {
  return withReceipt(c, 'abort', visitId, body, () => {
    const visit = visitById(c, visitId);
    if (!visit) {
      c.once(`visit-aborted:${visitId}`);
      return { state: 'aborted', payload: { known: false } };
    }
    if (visit.state === 'aborted') return { state: 'aborted', payload: { known: true } };
    if (visit.state !== 'prepared') throw cityConflict('已经交接过的访问不能取消，只能让她回家。', 'already_committed', { state: visit.state });
    c.db.run("UPDATE visits SET state = 'aborted', aborted_at = ?, return_reason = ? WHERE visit_id = ?", c.now(), typeof body.reason === 'string' ? body.reason.slice(0, 120) : null, visitId);
    return { state: 'aborted', payload: { known: true } };
  });
}

/** POST /visits/{id}/return-request：内核要求她回家。已经在回家路上或已经到家就什么都不做。 */
export function requestReturn(c: CityService, visitId: string, body: Record<string, unknown>): BridgeReceipt {
  return withReceipt(c, 'return-request', visitId, body, () => {
    const visit = visitById(c, visitId);
    if (!visit) throw new CityError('NOT_FOUND', '没有这次访问。', 'no_such_visit');
    if (visit.state === 'prepared' || visit.state === 'aborted') throw cityConflict('这次访问没有交接过。', 'not_committed', { state: visit.state });
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'requested';
    const started = visit.state === 'active' ? beginReturn(c, visit, `kernel:${reason}`, c.now()) : false;
    return { state: visitById(c, visitId)!.state, payload: { started } };
  });
}

/** POST /visits/{id}/release：内核已应用结算。扣回随身钱包，动作权记为家域，访问关闭。 */
export function releaseVisit(c: CityService, visitId: string, body: Record<string, unknown>): BridgeReceipt {
  return withReceipt(c, 'release', visitId, body, () => {
    const now = c.now();
    const visit = visitById(c, visitId);
    if (!visit) throw new CityError('NOT_FOUND', '没有这次访问。', 'no_such_visit');
    if (visit.state !== 'settled') {
      if (visit.state === 'closed' || visit.state === 'reconcile') throw cityConflict('这次访问已经关闭了。', 'already_released', { state: visit.state });
      throw new CityError('VISIT_NOT_ACTIVE', '她还没有到家，不能结束这次访问。', 'not_settled', { state: visit.state });
    }
    if (body.settlement_id !== visit.settlement_id) throw cityConflict('settlement_id 对不上。', 'settlement_mismatch');
    if (!isInt(body.domain_epoch) || body.domain_epoch <= (visit.domain_epoch ?? 0)) {
      throw new CityError('STALE_DOMAIN_EPOCH', '动作权代次是旧的：交回时要用新的代次。', undefined, { domain_epoch: visit.domain_epoch });
    }
    const settlement = parseJson<Settlement>(visit.settlement_json, {} as Settlement);
    const fb = visitFundingOf(c, visit);
    const final = visit.purse_final_yen ?? 0;
    // city_personal 回家绝不写 visit:<id>:out，也不清零个人余额；桥接模式从本次访问的 funding_account 划回桥接池
    if (fb.funding_mode !== 'city_personal') {
      ledger(c, `visit:${visitId}:out`, 'visit_out', '回家', [[fb.funding_account, -final], [BRIDGE, final]], visitId);
    }
    for (const it of settlement.items) {
      if (it.fate === 'back') c.db.run("UPDATE items SET state = 'returned', updated_at = ? WHERE item_id = ? AND state = 'held'", now, it.engine_item_id);
      else if (it.fate === 'locker') moveItemToLocker(c, it.engine_item_id, now);
      else if (it.fate === 'disposed') disposeHeldItem(c, it.engine_item_id, now);
    }
    // 储物柜寄存属正常流转；仅存在结果未知的 pending 订单时访问进入异常态 reconcile
    const needsReconcile = settlement.pending.length > 0;
    const state: VisitState = needsReconcile ? 'reconcile' : 'closed';
    c.db.run('UPDATE visits SET state = ?, released_at = ? WHERE visit_id = ?', state, now, visitId);
    c.db.run('UPDATE house_members SET last_epoch = MAX(last_epoch, ?) WHERE actor_id = ?', body.domain_epoch, visit.actor_id);
    const report = runReconcile(c, 'visit_closed');
    return {
      state,
      payload: {
        settlement_id: visit.settlement_id,
        purse_final_yen: final,
        funding_mode: fb.funding_mode,
        payer: fb.payer,
        funding_account: fb.funding_account,
        ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, visit.resident_id, now) } : {}),
        home_epoch: body.domain_epoch,
        reconcile_ok: report.ok,
      },
    };
  });
}

/** GET /visits/{id}：状态和全部回执（故障恢复用）。 */
export function describeVisit(c: CityService, visitId: string): Record<string, unknown> {
  const visit = visitById(c, visitId);
  if (!visit) {
    if (c.db.get('SELECT 1 AS x FROM business_keys WHERE key = ?', `visit-aborted:${visitId}`)) return { visit_id: visitId, state: 'aborted', known: false, receipts: receiptsOf(c, visitId) };
    throw new CityError('NOT_FOUND', '没有这次访问。', 'no_such_visit');
  }
  const r = c.mustResident(visit.resident_id);
  const fb = visitFundingOf(c, visit);
  const trip = visibleRunningTrip(c, r);
  const inCity = visit.state === 'active' || visit.state === 'returning';
  return {
    visit_id: visit.visit_id,
    actor_id: visit.actor_id,
    state: visit.state,
    protocol: visit.protocol,
    city_catalog_version: visit.city_catalog_version,
    mappings_version: visit.mappings_version,
    vocab_version: visit.vocab_version,
    transfer_id: visit.transfer_id,
    domain_epoch: visit.domain_epoch,
    carry_yen: visit.carry_yen,
    funding_mode: fb.funding_mode,
    payer: fb.payer,
    funding_account: fb.funding_account,
    plan: visibleVisitPlan(c, visit),
    return_by_ms: visit.return_by_ms,
    return_reason: visit.return_reason,
    ...(inCity ? { location: trip ? { in_transit: true, to: trip.to_place, eta_ms: trip.ends_at } : { place: r.place_id }, purse_yen: walletOfAccount(c, fb.funding_account).balance } : {}),
    settlement: parseJson(visit.settlement_json, null),
    times: { prepared_at_ms: visit.prepared_at, committed_at_ms: visit.committed_at, returning_at_ms: visit.returning_at, settled_at_ms: visit.settled_at, released_at_ms: visit.released_at, aborted_at_ms: visit.aborted_at },
    receipts: receiptsOf(c, visitId),
  };
}

function receiptsOf(c: CityService, visitId: string): unknown[] {
  // 代行动作的回执量大，这里只列交接类的；单条动作的回执用同一个 request_id 重发就能取回
  return c.db
    .all<Row>("SELECT op, response FROM bridge_receipts WHERE visit_id = ? AND op <> 'act' ORDER BY rowid", visitId)
    .map((row) => ({ op: row.op, ...parseJson<Record<string, unknown>>(row.response as string, {}) }));
}

/** GET /outbox?after=<seq>&limit=<n> */
export function readOutbox(c: CityService, after: number, limit: number): { records: Record<string, unknown>[]; next_after: number; more: boolean } {
  const rows = c.db.all<Row>('SELECT seq, visit_id, kind, record_id, occurred_at_ms, payload FROM bridge_outbox WHERE seq > ? ORDER BY seq LIMIT ?', after, limit + 1);
  const more = rows.length > limit;
  const records = rows.slice(0, limit).map((row) => ({
    seq: Number(row.seq),
    visit_id: String(row.visit_id),
    kind: String(row.kind),
    record_id: String(row.record_id),
    occurred_at_ms: Number(row.occurred_at_ms),
    payload: projectModeratedEvent(c, parseJson<Record<string, unknown>>(row.payload as string, {})),
  }));
  return { records, next_after: records.length ? Number(records[records.length - 1]!.seq) : after, more };
}

export function installVisits(c: CityService): void {
  // 到点回家或车站出城结算：还在城里就按排期原因执行（适配器掉线也一样）
  c.jobHandlers.set('visit_return', (payload, job, now) => {
    const visit = visitById(c, String(payload.visitId));
    if (!visit || visit.state !== 'active') return;
    const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : 'return_by';
    if (reason === 'station_depart') {
      const r = c.mustResident(visit.resident_id);
      if (r.place_id === HOUSE_STATION && r.trip_id === null) {
        completeStationDeparture(c, visit, now);
        return;
      }
    }
    beginReturn(c, visit, reason, now, job.due_at);
  });
  // prepare 之后一直没有交接：到最晚回家时刻自动作废。迟到的 commit 会得到 409 visit_aborted，内核按取消处理（释放冻结）
  c.jobHandlers.set('visit_prepared_expire', (payload, _job, now) => {
    const visit = visitById(c, String(payload.visitId));
    if (!visit || visit.state !== 'prepared') return;
    c.db.run("UPDATE visits SET state = 'aborted', aborted_at = ?, return_reason = 'expired' WHERE visit_id = ?", now, visit.visit_id);
    c.log(`[city] 访问 ${visit.visit_id}（${visit.actor_id}）prepare 之后一直没有交接，已自动作废`);
  });
}
