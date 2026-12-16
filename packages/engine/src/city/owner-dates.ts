/**
 * 晴空都 V2.0d / V2.0e / V2.0f 主人邀约（桥接订位、点菜与到店点菜按人均计费、包间赴约、结账、送礼与虚拟钱包）。
 *
 * 契约要点：
 *  - 开关 city.ownerDates.enabled 默认关：关着时除 GET /owner/wallet 外所有 /owner/* 接口返回 409 disabled；
 *    从开切关时立刻作废所有未结束订位（held / confirmed / kept -> cancelled, reason = 'disabled'），
 *    撤出包间里的主人并将仍在包间的居民送回餐厅大厅，绝不替居民发起回家；已付款的待送达礼物（next_hour）照常履约。
 *  - 子开关 city.ownerDates.menu.enabled（V2.0e）默认关且依赖 city.ownerDates.enabled：
 *    关着时拒绝 mode='menu' 订位（400 BAD_REQUEST / menu_disabled），与 atTable 均关时目录与场馆不下发 menu，套餐模式对外逐字节不变；
 *    开启后支持 mode='menu' 按下单时菜品单价锁定 total_yen 与 per_head_yen = Math.round(total_yen / 2)，后续菜单改价不影响已发起邀约。
 *  - 子开关 city.ownerDates.atTable.enabled（V2.0f）默认关、依赖 city.ownerDates.enabled 且与 menu 开关互不依赖：
 *    关着时拒绝 mode='at_table' 与在席点菜接口；开启后支持发起时只订座不锁金额（仅验钱包余额 >= 本店最便宜菜品），
 *    双方都到达包间（kept）后、结算前可由主人或受邀居民多轮加点（写入 reservation_orders 锁单价、不可删），散场按实点合计结算（零点菜 0 空币结算照记流水）。
 *  - 隐私边界：主人主体（provider = 'owner-bridge'）不占公开名额、不发启动资金、不可通过公开入口登录/进城，
 *    绝不出现在公开视图、名录、在途人数或非本人包间现场视图里；仅与本人有 confirmed / kept 订位的居民在包间内可见。
 *  - 记账边界：主人补额经 sys:owner_topup -> acct:<owner_id>（与 sys:mint 及 bridge:ai-house 独立分列）；
 *    赴约结账按锁定的 total_yen（套餐为 course_price_yen * 2，点菜/到店点菜为下单锁定 Σ 单价×份数）记 acct:<owner_id> -> sys:shops；
 *    爽约（missed）与取消不扣费；礼物下单即扣 acct:<owner_id> -> sys:shops；以上全部纳入每日对账。
 *  - 通用居民支持：owner_links、订位与送礼支持任意合法居民（小屋室友及外部居民），不写死室友集合；
 *    仅室友写 house_inbox，外部居民写私有事件流 resident_events。
 */
import { assertResidentAction } from './moderation.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { sanitizeName, sanitizeUserText } from '../core/text.js';
import { localParts, localToUtc } from '../core/time.js';
import {
  findGiftGood,
  place,
  privateRoomPlaceId,
  reservationPlaces,
  type Place,
  type ReservationMenuCategory,
} from './catalog.js';
import { CityError, cityBadRequest, cityConflict } from './errors.js';
import { formatKongbi } from './currency.js';
import {
  OWNER_TOPUP,
  SHOPS,
  accountBalance,
  addPlain,
  ensurePurse,
  holdAccount,
  ledger,
  purseOf,
  unholdAccount,
  wallet,
} from './ledger.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { noteBuffCompletion, resetBuffCompletion } from './buffs.js';
import { appendHouseInbox } from './takeout.js';
import { sanitizeSingleLineText } from './text-view.js';
import { BRIDGE_REQUEST_ID_RE, afterMove, bridgePayloadHash, openVisitOf } from './visits.js';
import { ownerGiftFundingOf, recordFundingBinding, reservationFundingOf } from './wallet-migration.js';

/** 开餐前最早可入席提前量（15 分钟）。 */
export const ARRIVE_EARLY_MS = 15 * 60_000;
/** 开餐后最晚到场宽限（30 分钟）；超过此时限未双方同在包间即按爽约（missed）处理。 */
export const ARRIVE_LATE_MS = 30 * 60_000;

/** v12→v11 降级时无损归档 0 空币已结算 at_table 邀约的 meta 键名，重升 v12 时自动还原并清理。 */
const ZERO_SETTLED_V12_ARCHIVE_KEY = 'owner_dates_v12_zero_settled_archive';
/** v12→v11 降级时保留零元结账账本凭证的兼容 kind（无分录、不破坏未改动 v11 对账，重升 v12 时恢复为 owner_date_settle）。 */
const ZERO_SETTLED_V12_LEDGER_KIND = 'owner_date_settle_zero_v12';
/** v12→v11 降级时写入 owner_requests 的请求占位 op，阻断未改动 v11 复用已归档的 request_id，重升 v12 时自动清理。 */
const ZERO_SETTLED_V12_REQUEST_OP = 'owner_reservation_zero_v12';

const MAX_TOPUP_YEN = 100_000_000;
const MAX_GIFT_NOTE_CHARS = 200;
const MENU_ITEM_MIN_QTY = 1;
const MENU_ITEM_MAX_QTY = 9;
const MENU_MAX_LINES = 50;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/i;

export type OwnerReservationMode = 'course' | 'menu' | 'at_table';
export type OwnerOrderBy = 'owner' | 'resident';
export type OwnerReservationStatus = 'held' | 'confirmed' | 'cancelled' | 'kept' | 'missed' | 'settled';
export type OwnerAbsentSide = 'owner' | 'resident' | 'both';
export type OwnerGiftDeliverMode = 'in_person' | 'next_hour';
export type OwnerGiftStatus = 'pending' | 'delivered';

export interface ResolvedResident {
  resident_id: string;
  caller_resident_id: string;
  actor_id: string | null;
  is_house: boolean;
}

export interface OwnerPrincipalResponse {
  request_id: string;
  owner_id: string;
  principal_id: string;
  display_name: string;
  resident_ids: string[];
  linked_resident_ids: string[];
  balance_yen: number;
  created: boolean;
  replayed?: true;
}

export interface OwnerWalletResponse {
  owner_id: string;
  display_name: string;
  balance_yen: number;
  held_yen: number;
  available_yen: number;
  linked_resident_ids: string[];
}

export interface OwnerWalletTopupResponse {
  request_id: string;
  owner_id: string;
  amount_yen: number;
  balance_yen: number;
  available_yen: number;
  replayed?: true;
}

export interface OwnerVenueCourse {
  id: string;
  name: string;
  price_yen: number;
  total_two_yen: number;
  duration_minutes: number;
}

export interface OwnerVenueSlot {
  time: string;
  start_at_ms: number;
  /** 带显式时区偏移的 ISO 8601 预约开始时刻（如 2026-12-16T17:30:00+09:00） */
  start_at: string;
  available_rooms: number;
  total_rooms: number;
  bookable: boolean;
}

export interface OwnerVenueMenuItem {
  id: string;
  name: string;
  category: ReservationMenuCategory;
  price_yen: number;
  limited: boolean;
}

export interface OwnerReservationMenuItem {
  id: string;
  name: string;
  category: ReservationMenuCategory;
  qty: number;
  unit_price_yen: number;
  subtotal_yen: number;
  /** 展示用「菜品名称×份数」 */
  label: string;
}

export interface OwnerReservationOrderLine {
  seq: number;
  ordered_by: OwnerOrderBy;
  item_id: string;
  name: string;
  category: ReservationMenuCategory;
  qty: number;
  unit_price_yen: number;
  subtotal_yen: number;
  /** 展示用「菜品名称×份数」 */
  label: string;
  created_at: number;
}

export interface OwnerReservationOrderResponse {
  request_id: string;
  reservation_id: string;
  owner_date_id: string;
  place_id: string;
  mode: 'at_table';
  ordered_by: OwnerOrderBy;
  added: OwnerReservationOrderLine[];
  added_yen: number;
  orders: OwnerReservationOrderLine[];
  dish_list: string[];
  total_yen: number;
  per_head_yen: number;
  replayed?: true;
}

export interface PrivateRoomDateOrderView {
  reservation_id: string;
  mode: 'at_table';
  seated: boolean;
  orders: OwnerReservationOrderLine[];
  orders_truncated?: number;
  dish_list: string[];
  total_yen: number;
  per_head_yen: number;
}

export interface OwnerVenue {
  place_id: string;
  name: string;
  area: string;
  neighborhood: string;
  hours: { open: string; close: string } | null;
  open: boolean;
  private_rooms: number;
  courses: OwnerVenueCourse[];
  /** 仅在 city.ownerDates.menu.enabled（及其父开关）开启时下发 */
  menu?: OwnerVenueMenuItem[];
  slots: OwnerVenueSlot[];
}

export interface OwnerVenuesResponse {
  enabled: true;
  date: string;
  at_ms: number;
  /** 单笔点菜合计上限（空币，等于 city.params.ownerDateMaxTotalYen）；仅在点菜模式生效时下发，供调用方提前校验与禁交 */
  max_order_yen?: number;
  venues: OwnerVenue[];
}

export interface OwnerReservationDetail {
  reservation_id: string;
  request_id: string;
  owner_date_id: string;
  owner_id: string;
  resident_id: string;
  engine_resident_id: string;
  place_id: string;
  room_number: number;
  room_place_id: string;
  course: string | null;
  course_name: string | null;
  course_price_yen: number | null;
  mode?: OwnerReservationMode;
  total_yen?: number;
  per_head_yen?: number;
  menu_items?: OwnerReservationMenuItem[];
  dish_list?: string[];
  /** 到店点菜（mode='at_table'）的逐笔加点清单（按 seq 升序，含谁点的、名称×份数、下单锁价） */
  orders?: OwnerReservationOrderLine[];
  duration_minutes: number;
  start_at: number;
  end_at: number;
  hold_until: number;
  status: OwnerReservationStatus;
  cancel_by: string | null;
  cancel_reason: string | null;
  absent: OwnerAbsentSide | null;
  owner_arrived_at: number | null;
  resident_arrived_at: number | null;
  kept_at: number | null;
  settled_at: number | null;
  settled_total_yen: number | null;
  created_at: number;
  updated_at: number;
  replayed?: true;
}

export interface OwnerGiftReceipt {
  gift_id: string;
  request_id: string;
  owner_id: string;
  resident_id: string;
  engine_resident_id: string;
  item: string;
  item_name: string;
  note: string;
  price_yen: number;
  deliver: OwnerGiftDeliverMode;
  status: OwnerGiftStatus;
  deliver_at: number;
  created_at: number;
  delivered_at: number | null;
  reservation_id: string | null;
  engine_item_id?: string;
  replayed?: true;
}

export interface OwnerDatesReconcileSummary {
  topup_count: number;
  topup_yen: number;
  settled_dates: number;
  settled_yen: number;
  gift_orders: number;
  gift_yen: number;
  owner_balance_yen: number;
}

interface OwnerIdentityRow {
  resident_id: string;
  name: string;
  principal_id: string;
  subject: string;
  display_name: string;
}

interface ReservationRow {
  reservation_id: string;
  request_id: string;
  payload_hash: string;
  place_id: string;
  room_number: number;
  room_place_id: string;
  mode?: OwnerReservationMode;
  course: string | null;
  course_price_yen: number | null;
  menu_items_json?: string | null;
  total_yen?: number;
  per_head_yen?: number;
  duration_minutes: number;
  start_at: number;
  end_at: number;
  owner_id: string;
  resident_id: string;
  caller_resident_id: string;
  owner_date_id: string;
  status: OwnerReservationStatus;
  hold_until: number;
  cancel_by: string | null;
  cancel_reason: string | null;
  absent: OwnerAbsentSide | null;
  owner_arrived_at: number | null;
  resident_arrived_at: number | null;
  kept_at: number | null;
  settled_at: number | null;
  settled_total_yen: number | null;
  created_at: number;
  updated_at: number;
}

interface ReservationOrderRow {
  reservation_id: string;
  seq: number;
  ordered_by: OwnerOrderBy;
  item_id: string;
  qty: number;
  unit_price_yen: number;
  created_at: number;
}

interface OwnerGiftOrderRow {
  gift_id: string;
  request_id: string;
  payload_hash: string;
  owner_id: string;
  resident_id: string;
  caller_resident_id: string;
  item: string;
  note: string;
  price_yen: number;
  deliver: OwnerGiftDeliverMode;
  reservation_id: string | null;
  status: OwnerGiftStatus;
  deliver_at: number;
  created_at: number;
  delivered_at: number | null;
}

// ───────────────────────── 基础状态与辅助校验 ─────────────────────────

/** 当前数据库是否包含主人邀约四张表（含从 v9 降回 v8 后保留的休眠表，供对账识别历史账目）。 */
export function hasOwnerDatesTables(c: CityService): boolean {
  return (
    c.db.scalar(
      "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_links', 'reservations', 'owner_gift_orders', 'owner_requests')",
    ) === 4
  );
}

/** 当前数据库是否处于 schema v9 及以上。 */
export function hasOwnerDatesSchema(c: CityService): boolean {
  return c.db.userVersion() >= 9;
}

/** 当前数据库是否已迁移到支持点菜模式的 schema v11（reservations 含 mode / total_yen 等列）。 */
export function hasOwnerDatesMenuSchema(c: CityService): boolean {
  return Boolean(c.ownerDatesMenuSchemaReady);
}

/** 当前数据库是否包含到店点菜明细表 reservation_orders（schema v12 及以上）。 */
export function hasReservationOrdersTable(c: CityService): boolean {
  return c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'reservation_orders'") === 1;
}

/** 当前数据库是否已迁移到支持到店点菜的 schema v12（reservations 支持 at_table 且存在 reservation_orders）。 */
export function hasOwnerDatesAtTableSchema(c: CityService): boolean {
  return Boolean(c.ownerDatesAtTableSchemaReady);
}

/** 主人邀约功能开关（默认关；来自 city.ownerDates.enabled）。 */
export function isOwnerDatesEnabled(c: CityService): boolean {
  return Boolean(c.ownerDatesEnabled);
}

/** 主人邀约点菜模式子开关生效态（默认关；依赖 city.ownerDates.enabled 且须 schema v11）。 */
export function isOwnerDatesMenuEnabled(c: CityService): boolean {
  return Boolean(c.ownerDatesMenuEffective);
}

/** 主人邀约到店点菜子开关生效态（默认关；依赖 city.ownerDates.enabled 且须 schema v12；与 menu 子开关互不依赖）。 */
export function isOwnerDatesAtTableEnabled(c: CityService): boolean {
  return Boolean(c.ownerDatesAtTableEffective);
}

/** 动态切换主人邀约点菜模式子开关（不作废已有订位，仅控制新发起 mode=menu 与目录 menu 下发）。 */
export function setOwnerDatesMenuEnabled(c: CityService, enabled: boolean): void {
  const next = Boolean(enabled);
  c.commit(() => {
    c.db.setMeta('owner_dates_menu_enabled', next ? '1' : '0');
    c.ownerDatesMenuEnabled = next;
  });
}

/** 动态切换主人邀约到店点菜子开关（不作废已有订位，仅控制新发起 mode=at_table 与在席加点接口）。 */
export function setOwnerDatesAtTableEnabled(c: CityService, enabled: boolean): void {
  const next = Boolean(enabled);
  c.commit(() => {
    c.db.setMeta('owner_dates_at_table_enabled', next ? '1' : '0');
    c.ownerDatesAtTableEnabled = next;
  });
}

/** 开关关闭时统一返回 409 CONFLICT / disabled。 */
export function assertOwnerDatesEnabled(c: CityService): void {
  if (!isOwnerDatesEnabled(c)) {
    throw cityConflict('主人邀约功能当前未开启。', 'disabled');
  }
}

/**
 * 动态切换主人邀约开关：
 *  - 切为 false 时在同一事务内作废所有未结束订位（held / confirmed / kept）并写 meta['owner_dates_enabled'] = '0'；
 *  - 切为 true 时写 meta['owner_dates_enabled'] = '1'。
 */
export function setOwnerDatesEnabled(c: CityService, enabled: boolean): void {
  const next = Boolean(enabled);
  c.commit(() => {
    if (!next && hasOwnerDatesTables(c)) {
      voidUnfinishedReservationsOnDisable(c, c.now());
    }
    c.db.setMeta('owner_dates_enabled', next ? '1' : '0');
    c.ownerDatesEnabled = next;
  });
}

/** 判断某位居民是否为主人桥接主体（provider = 'owner-bridge'）。 */
export function isOwnerBridgeResident(c: CityService, residentId: string): boolean {
  return Boolean(
    c.db.get(
      `SELECT 1 AS x
       FROM residents r
       JOIN principals p ON p.principal_id = r.principal_id
       WHERE r.resident_id = ? AND p.provider = ?`,
      residentId,
      OWNER_PROVIDER,
    ),
  );
}

function isHouseResident(c: CityService, residentId: string): boolean {
  return Boolean(c.db.get('SELECT 1 AS x FROM house_members WHERE resident_id = ?', residentId));
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day;
}

/** 解析真实日历日期（YYYY-MM-DD）；缺省使用当前世界业务日期。 */
function parseCalendarDate(c: CityService, rawDate: unknown, now: number): string {
  if (rawDate === undefined || rawDate === null || rawDate === '') return c.today(now);
  if (typeof rawDate !== 'string') {
    throw cityBadRequest('date 必须是 YYYY-MM-DD 格式字符串。', 'bad_date');
  }
  const s = rawDate.trim();
  const m = DATE_RE.exec(s);
  if (!m) {
    throw cityBadRequest('date 必须是 YYYY-MM-DD 格式。', 'bad_date');
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidCalendarDate(y, mo, d)) {
    throw cityBadRequest('date 不是有效的日历日期。', 'bad_date');
  }
  return s;
}

/**
 * 解析时间戳：接受正安全整数 UTC 毫秒，或带显式时区（Z 或 ±HH:MM）的合法 ISO 8601 字符串。
 */
export function parseTimestampMs(raw: unknown, fieldName: string): number {
  const reason = `bad_${fieldName}`;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw cityBadRequest(`${fieldName} 必须是正整数 UTC 毫秒时间戳。`, reason);
    }
    return raw;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    const m = ISO_TZ_RE.exec(s);
    if (!m) {
      throw cityBadRequest(`${fieldName} 必须是带时区（Z 或 ±HH:MM）的 ISO 8601 时间或 UTC 毫秒整数。`, reason);
    }
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = m[6] !== undefined ? Number(m[6]) : 0;
    if (!isValidCalendarDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59) {
      throw cityBadRequest(`${fieldName} 不是合法的日期时间。`, reason);
    }
    if (m[9] !== undefined && m[10] !== undefined) {
      const tzh = Number(m[10]);
      const tzm = Number(m[11]);
      if (tzh > 23 || tzm > 59) {
        throw cityBadRequest(`${fieldName} 的时区偏移不合法。`, reason);
      }
    }
    const ms = Date.parse(s);
    if (!Number.isSafeInteger(ms) || ms <= 0) {
      throw cityBadRequest(`${fieldName} 解析失败。`, reason);
    }
    return ms;
  }
  throw cityBadRequest(`${fieldName} 必须是正整数 UTC 毫秒或带时区的 ISO 8601 时间字符串。`, reason);
}

/**
 * 解析任意合法居民（不限定小屋室友）：
 *  1. 先按 residents.resident_id 查找；
 *  2. 未命中再按 house_members.actor_id 查找；
 *  3. 拒绝目标本身为 owner-bridge 主体。
 */
export function resolveAnyResident(c: CityService, rawId: unknown): ResolvedResident {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id || id.length > 80) {
    throw cityBadRequest('缺少有效的 resident_id。', 'bad_resident_id');
  }
  const byResident = c.db.get<{ resident_id: string; provider: string } & Row>(
    `SELECT r.resident_id, p.provider
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE r.resident_id = ?`,
    id,
  );
  if (byResident) {
    if (byResident.provider === OWNER_PROVIDER) {
      throw cityBadRequest('resident_id 不能指向主人主体本身。', 'bad_resident_id');
    }
    const hm = c.db.get<{ actor_id: string }>('SELECT actor_id FROM house_members WHERE resident_id = ?', byResident.resident_id);
    return {
      resident_id: byResident.resident_id,
      caller_resident_id: id,
      actor_id: hm?.actor_id ?? null,
      is_house: Boolean(hm),
    };
  }
  const byActor = c.db.get<{ actor_id: string; resident_id: string }>(
    'SELECT actor_id, resident_id FROM house_members WHERE actor_id = ?',
    id,
  );
  if (byActor) {
    return {
      resident_id: byActor.resident_id,
      caller_resident_id: id,
      actor_id: byActor.actor_id,
      is_house: true,
    };
  }
  throw new CityError('NOT_FOUND', '找不到这位居民。', 'unknown_resident');
}

function tryResolveAnyResident(c: CityService, rawId: unknown): ResolvedResident | null {
  try {
    return resolveAnyResident(c, rawId);
  } catch (e) {
    if (e instanceof CityError && e.code === 'NOT_FOUND') return null;
    throw e;
  }
}

function findOwnerById(c: CityService, ownerId: string): OwnerIdentityRow | undefined {
  return c.db.get<OwnerIdentityRow & Row>(
    `SELECT r.resident_id, r.name, p.principal_id, p.subject, p.display_name
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE r.resident_id = ? AND p.provider = ?`,
    ownerId,
    OWNER_PROVIDER,
  );
}

/**
 * 解析主人身份：
 *  - 显式传入 rawOwnerId：必须是有效的 owner-bridge 居民（否则 404 no_such_owner）；
 *  - 未传 rawOwnerId：若全库仅有一位主人直接返回；若有多位且存在 subject='house' 优先返回；否则 400 bad_owner_id；无主人则 404 no_such_owner。
 */
function resolveOwner(c: CityService, rawOwnerId?: unknown): OwnerIdentityRow {
  if (rawOwnerId !== undefined && rawOwnerId !== null && rawOwnerId !== '') {
    if (typeof rawOwnerId !== 'string') {
      throw cityBadRequest('owner_id 必须是字符串。', 'bad_owner_id');
    }
    const trimmed = rawOwnerId.trim();
    if (!trimmed || trimmed.length > 80) {
      throw cityBadRequest('owner_id 格式不合法。', 'bad_owner_id');
    }
    const found = findOwnerById(c, trimmed);
    if (!found) {
      throw new CityError('NOT_FOUND', '找不到这位主人身份。', 'no_such_owner');
    }
    return found;
  }
  const all = c.db.all<OwnerIdentityRow & Row>(
    `SELECT r.resident_id, r.name, p.principal_id, p.subject, p.display_name
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider = ?
     ORDER BY r.created_at, r.resident_id`,
    OWNER_PROVIDER,
  );
  if (all.length === 0) {
    throw new CityError('NOT_FOUND', '还没有登记过主人身份。', 'no_such_owner');
  }
  if (all.length === 1) return all[0]!;
  const houseOwner = all.find((x) => x.subject === 'house');
  if (houseOwner) return houseOwner;
  throw cityBadRequest('存在多位主人身份，请显式传入 owner_id。', 'bad_owner_id');
}

function linkedResidentIdsOf(c: CityService, ownerId: string): string[] {
  if (!hasOwnerDatesTables(c)) return [];
  return c.db
    .all<{ resident_id: string }>('SELECT resident_id FROM owner_links WHERE owner_id = ? ORDER BY created_at, resident_id', ownerId)
    .map((r) => r.resident_id);
}

function hasOwnerLink(c: CityService, ownerId: string, residentId: string): boolean {
  return Boolean(
    c.db.get('SELECT 1 AS x FROM owner_links WHERE owner_id = ? AND resident_id = ?', ownerId, residentId),
  );
}

function requireRequestEnvelope(body: Record<string, unknown>): { requestId: string; hash: string } {
  const requestId = typeof body.request_id === 'string' ? body.request_id : '';
  if (!BRIDGE_REQUEST_ID_RE.test(requestId)) {
    throw cityBadRequest('需要 request_id（8~160 个字母、数字或 -_.:）。重试用同一个。', 'bad_request_id');
  }
  const hash = bridgePayloadHash(body);
  if (body.payload_hash !== undefined && body.payload_hash !== hash) {
    throw new CityError('BAD_REQUEST', 'payload_hash 和请求内容对不上。', 'payload_hash_mismatch', { expected: hash });
  }
  return { requestId, hash };
}

function validateOptionalRequestEnvelope(body?: Record<string, unknown>): void {
  if (!body) return;
  if (body.request_id !== undefined) {
    if (typeof body.request_id !== 'string' || !BRIDGE_REQUEST_ID_RE.test(body.request_id)) {
      throw cityBadRequest('request_id 格式不合法（8~160 个字母、数字或 -_.:）。', 'bad_request_id');
    }
  }
  if (body.payload_hash !== undefined) {
    const hash = bridgePayloadHash(body);
    if (body.payload_hash !== hash) {
      throw new CityError('BAD_REQUEST', 'payload_hash 和请求内容对不上。', 'payload_hash_mismatch', { expected: hash });
    }
  }
}

function cleanOwnerDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest('display_name 必须是 1~24 个字的字符串。', 'bad_display_name');
  }
  const single = sanitizeSingleLineText(sanitizeUserText(raw)).replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
  const len = [...single].length;
  if (len < 1 || len > 24) {
    throw cityBadRequest('display_name 必须是 1~24 个字的非空字符串。', 'bad_display_name');
  }
  return sanitizeName(single, 24).trim();
}

function parseOptionalOwnerDateId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw cityBadRequest('owner_date_id 必须是 1~120 字符的非空字符串。', 'bad_owner_date_id');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120) {
    throw cityBadRequest('owner_date_id 必须是 1~120 字符的非空字符串。', 'bad_owner_date_id');
  }
  return trimmed;
}

function reservationById(c: CityService, reservationId: string): ReservationRow | undefined {
  return c.db.get<ReservationRow & Row>('SELECT * FROM reservations WHERE reservation_id = ?', reservationId);
}

/** 读取 v12→v11 降级归档的 0 空币已结算 at_table 邀约记录（未归档返回空数组，JSON 损坏时标记 corrupt 供对账拦截）。 */
function readZeroSettledV12Archive(c: CityService): { rows: ReservationRow[]; corrupt: boolean } {
  const raw = c.db.getMeta(ZERO_SETTLED_V12_ARCHIVE_KEY);
  if (raw === undefined) return { rows: [], corrupt: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return { rows: [], corrupt: true };
    const rows: ReservationRow[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { rows: [], corrupt: true };
      }
      rows.push(item as ReservationRow);
    }
    return { rows, corrupt: false };
  } catch {
    return { rows: [], corrupt: true };
  }
}

function findZeroSettledV12ArchivedById(c: CityService, reservationId: string): ReservationRow | undefined {
  return readZeroSettledV12Archive(c).rows.find((r) => r.reservation_id === reservationId);
}

function findZeroSettledV12ArchivedByRequestId(c: CityService, requestId: string): ReservationRow | undefined {
  return readZeroSettledV12Archive(c).rows.find((r) => r.request_id === requestId);
}

function hasReservationRequestId(c: CityService, requestId: string): boolean {
  return Boolean(
    c.db.get('SELECT 1 AS x FROM reservations WHERE request_id = ?', requestId) ||
      findZeroSettledV12ArchivedByRequestId(c, requestId),
  );
}

function parseReservationMenuItems(raw: string | null | undefined): OwnerReservationMenuItem[] {
  if (!raw) return [];
  const parsed = parseJson<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((x): x is OwnerReservationMenuItem => Boolean(x && typeof x === 'object'));
}

function reservationOrderRowsToLines(placeId: string, rows: readonly ReservationOrderRow[]): OwnerReservationOrderLine[] {
  const menuById = new Map((place(placeId)?.reservation?.menu ?? []).map((dish) => [dish.id, dish]));
  return rows.map((r) => {
    const dish = menuById.get(r.item_id);
    const name = dish?.name ?? r.item_id;
    const category: ReservationMenuCategory = dish?.category ?? 'main';
    const qty = Number(r.qty);
    const unitPriceYen = Number(r.unit_price_yen);
    return {
      seq: Number(r.seq),
      ordered_by: r.ordered_by,
      item_id: r.item_id,
      name,
      category,
      qty,
      unit_price_yen: unitPriceYen,
      subtotal_yen: unitPriceYen * qty,
      label: `${name}×${qty}`,
      created_at: Number(r.created_at),
    };
  });
}

function getReservationOrderLines(c: CityService, reservationId: string, placeId: string): OwnerReservationOrderLine[] {
  if (!hasReservationOrdersTable(c)) return [];
  const rows = c.db.all<ReservationOrderRow & Row>(
    'SELECT reservation_id, seq, ordered_by, item_id, qty, unit_price_yen, created_at FROM reservation_orders WHERE reservation_id = ? ORDER BY seq ASC',
    reservationId,
  );
  return reservationOrderRowsToLines(placeId, rows);
}

/** 按菜品首次出现顺序合并同菜份数，生成展示用 dish_list（名称×总份数）。 */
function summarizeDishList(lines: readonly OwnerReservationOrderLine[]): string[] {
  const merged = new Map<string, { name: string; qty: number }>();
  for (const line of lines) {
    const prev = merged.get(line.item_id);
    if (prev) prev.qty += line.qty;
    else merged.set(line.item_id, { name: line.name, qty: line.qty });
  }
  return [...merged.values()].map((entry) => `${entry.name}×${entry.qty}`);
}

function rowToReservationDetail(c: CityService, row: ReservationRow): OwnerReservationDetail {
  const mode: OwnerReservationMode =
    row.mode === 'at_table' ? 'at_table' : row.mode === 'menu' ? 'menu' : 'course';
  // 点菜与到店点菜子开关均关闭且记录为套餐模式时省略新增字段，保持 V2.0d 对外回包逐字节一致
  const includeModeFields =
    isOwnerDatesMenuEnabled(c) || isOwnerDatesAtTableEnabled(c) || mode === 'menu' || mode === 'at_table';
  const menuItems = mode === 'menu' ? parseReservationMenuItems(row.menu_items_json) : [];
  const tableOrders = mode === 'at_table' ? getReservationOrderLines(c, row.reservation_id, row.place_id) : [];
  const course = mode === 'course' ? (row.course ?? null) : null;
  const courseName =
    mode !== 'course' || course === null
      ? null
      : (place(row.place_id)?.reservation?.courses.find((co) => co.id === course)?.name ?? course);
  const coursePriceYen = mode !== 'course' || row.course_price_yen === null ? null : Number(row.course_price_yen);
  const totalYen =
    mode === 'at_table'
      ? hasReservationOrdersTable(c)
        ? tableOrders.reduce((sum, it) => sum + it.subtotal_yen, 0)
        : Number(row.total_yen ?? 0)
      : row.total_yen !== undefined && row.total_yen !== null
        ? Number(row.total_yen)
        : mode === 'menu'
          ? menuItems.reduce((sum, it) => sum + Number(it.subtotal_yen), 0)
          : Number(row.course_price_yen) * 2;
  const perHeadYen =
    mode === 'at_table'
      ? Math.round(totalYen / 2)
      : row.per_head_yen !== undefined && row.per_head_yen !== null
        ? Number(row.per_head_yen)
        : Math.round(totalYen / 2);
  const dishList = mode === 'at_table' ? summarizeDishList(tableOrders) : menuItems.map((it) => it.label);

  return {
    reservation_id: row.reservation_id,
    request_id: row.request_id,
    owner_date_id: row.owner_date_id,
    owner_id: row.owner_id,
    resident_id: row.caller_resident_id,
    engine_resident_id: row.resident_id,
    place_id: row.place_id,
    room_number: Number(row.room_number),
    room_place_id: row.room_place_id,
    course,
    course_name: courseName,
    course_price_yen: coursePriceYen,
    ...(includeModeFields
      ? {
          mode,
          total_yen: totalYen,
          per_head_yen: perHeadYen,
          menu_items: menuItems,
          dish_list: dishList,
          ...(mode === 'at_table' ? { orders: tableOrders } : {}),
        }
      : {}),
    duration_minutes: Number(row.duration_minutes),
    start_at: Number(row.start_at),
    end_at: Number(row.end_at),
    hold_until: Number(row.hold_until),
    status: row.status,
    cancel_by: row.cancel_by ?? null,
    cancel_reason: row.cancel_reason ?? null,
    absent: row.absent ?? null,
    owner_arrived_at: row.owner_arrived_at !== null ? Number(row.owner_arrived_at) : null,
    resident_arrived_at: row.resident_arrived_at !== null ? Number(row.resident_arrived_at) : null,
    kept_at: row.kept_at !== null ? Number(row.kept_at) : null,
    settled_at: row.settled_at !== null ? Number(row.settled_at) : null,
    settled_total_yen: row.settled_total_yen !== null ? Number(row.settled_total_yen) : null,
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function rowToGiftReceipt(row: OwnerGiftOrderRow, engineItemId?: string): OwnerGiftReceipt {
  const itemName = findGiftGood(row.item)?.good.name ?? row.item;
  return {
    gift_id: row.gift_id,
    request_id: row.request_id,
    owner_id: row.owner_id,
    resident_id: row.caller_resident_id,
    engine_resident_id: row.resident_id,
    item: row.item,
    item_name: itemName,
    note: row.note,
    price_yen: Number(row.price_yen),
    deliver: row.deliver,
    status: row.status,
    deliver_at: Number(row.deliver_at),
    created_at: Number(row.created_at),
    delivered_at: row.delivered_at !== null ? Number(row.delivered_at) : null,
    reservation_id: row.reservation_id ?? null,
    ...(engineItemId !== undefined ? { engine_item_id: engineItemId } : {}),
  };
}

/** 把仍在指定包间的主人静默清出城（不发公开离开事件）。 */
function evictOwnerFromRoom(c: CityService, ownerId: string, roomPlaceId: string, at: number): void {
  const owner = c.resident(ownerId);
  if (owner && owner.place_id === roomPlaceId) {
    c.db.run(
      'UPDATE residents SET in_city = 0, place_id = NULL, trip_id = NULL, present_until = 0, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
      at,
      ownerId,
    );
  }
}

/** 仅当该订位本身已有主人入席（或已进入 kept）时才将主人清出包间，防止误清邻近场次的主人。 */
function evictOwnerForReservation(c: CityService, row: ReservationRow, at: number): void {
  if (row.owner_arrived_at === null && row.status !== 'kept') return;
  evictOwnerFromRoom(c, row.owner_id, row.room_place_id, at);
}

/**
 * 把仍在指定包间的居民静默移回餐厅大厅（绝不触发 beginReturn，不替她安排回家）。
 * 无论居民此刻是否在线（in_city = 0/1）都迁回大厅，避免离线居民滞留隐藏包间导致重进城串房或降级受阻；
 * 仅在在线且有 active 室友访问时重排返家提醒。
 */
function moveResidentOutOfRoom(
  c: CityService,
  residentId: string,
  roomPlaceId: string,
  parentPlaceId: string,
  at: number,
  excludeReservationId?: string,
): void {
  const res = c.resident(residentId);
  if (!res || res.place_id !== roomPlaceId || res.trip_id !== null) return;
  if (excludeReservationId) {
    const otherActive = c.db.get(
      "SELECT 1 AS x FROM reservations WHERE room_place_id = ? AND resident_id = ? AND reservation_id <> ? AND (status = 'kept' OR (status = 'confirmed' AND resident_arrived_at IS NOT NULL))",
      roomPlaceId,
      residentId,
      excludeReservationId,
    );
    if (otherActive) return;
  }
  c.db.run(
    'UPDATE residents SET place_id = ?, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
    parentPlaceId,
    at,
    residentId,
  );
  if (res.in_city === 1 && res.origin === 'house') {
    const visit = openVisitOf(c, residentId);
    if (visit && visit.state === 'active') {
      afterMove(c, visit, parentPlaceId);
    }
  }
}

/** 检查指定包间此刻是否正被另一条 confirmed/kept 订位占用（进行中，或该订位的主人/受邀居民仍在包间内）。 */
function isRoomOccupiedByOtherReservation(
  c: CityService,
  roomPlaceId: string,
  excludeReservationId: string,
): boolean {
  const others = c.db.all<
    Pick<ReservationRow, 'reservation_id' | 'owner_id' | 'resident_id' | 'status' | 'owner_arrived_at' | 'resident_arrived_at'> & Row
  >(
    "SELECT reservation_id, owner_id, resident_id, status, owner_arrived_at, resident_arrived_at FROM reservations WHERE room_place_id = ? AND reservation_id <> ? AND status IN ('confirmed', 'kept')",
    roomPlaceId,
    excludeReservationId,
  );
  for (const other of others) {
    if (other.status === 'kept') return true;
    if (other.owner_arrived_at !== null) {
      const o = c.resident(other.owner_id);
      if (o && o.in_city === 1 && o.place_id === roomPlaceId && o.trip_id === null) return true;
    }
    if (other.resident_arrived_at !== null) {
      const r = c.resident(other.resident_id);
      if (r && r.in_city === 1 && r.place_id === roomPlaceId && r.trip_id === null) return true;
    }
  }
  return false;
}

function expireHeldReservation(c: CityService, reservationId: string, now: number): void {
  c.db.run(
    "UPDATE reservations SET status = 'cancelled', cancel_by = 'system', cancel_reason = 'hold_expired', updated_at = ? WHERE reservation_id = ? AND status = 'held'",
    now,
    reservationId,
  );
  c.cancelJob(`owner_resv_expire:${reservationId}`);
}

function expireHeldReservationsAtPlace(c: CityService, placeId: string, now: number): void {
  const expired = c.db.all<{ reservation_id: string }>(
    "SELECT reservation_id FROM reservations WHERE place_id = ? AND status = 'held' AND (hold_until <= ? OR start_at <= ?)",
    placeId,
    now,
    now,
  );
  for (const row of expired) {
    expireHeldReservation(c, row.reservation_id, now);
  }
}

// ───────────────────────── 主人建档与钱包 ─────────────────────────

/** POST /city/bridge/v1/owner/principal：建立/更新主人桥接主体与居民关联。 */
export function createOwnerPrincipal(c: CityService, body: Record<string, unknown>): OwnerPrincipalResponse {
  const { requestId, hash } = requireRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existingReq = c.db.get<{ op: string; payload_hash: string; response_json: string } & Row>(
      'SELECT op, payload_hash, response_json FROM owner_requests WHERE request_id = ?',
      requestId,
    );
    if (existingReq) {
      if (existingReq.op !== 'owner_principal' || existingReq.payload_hash !== hash) {
        throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
      }
      c.metrics.replays++;
      const saved = parseJson<OwnerPrincipalResponse>(existingReq.response_json, {} as OwnerPrincipalResponse);
      return { ...saved, replayed: true as const };
    }
    if (hasReservationRequestId(c, requestId)) {
      throw cityConflict('这个请求号已经用于另一条订位请求。', 'request_conflict');
    }

    c.assertRunning();
    assertOwnerDatesEnabled(c);

    const displayName = cleanOwnerDisplayName(body.display_name);
    if (!Array.isArray(body.resident_ids) || body.resident_ids.length === 0 || body.resident_ids.length > 50) {
      throw cityBadRequest('resident_ids 必须是非空数组。', 'bad_resident_ids');
    }
    const seenRaw = new Set<string>();
    const seenResolved = new Set<string>();
    const resolvedResidents: ResolvedResident[] = [];
    for (const rawEntry of body.resident_ids) {
      if (typeof rawEntry !== 'string' || !rawEntry.trim()) {
        throw cityBadRequest('resident_ids[] 必须是非空字符串。', 'bad_resident_ids');
      }
      const trimmed = rawEntry.trim();
      if (seenRaw.has(trimmed)) {
        throw cityBadRequest('resident_ids 不能包含重复项。', 'bad_resident_ids');
      }
      seenRaw.add(trimmed);
      const resolved = resolveAnyResident(c, trimmed);
      if (!seenResolved.has(resolved.resident_id)) {
        seenResolved.add(resolved.resident_id);
        resolvedResidents.push(resolved);
      }
    }

    // 主体 subject 确定策略：显式 subject -> 已有 owner_id -> 全小屋室友默认 'house' -> 已有 owner_links 复用 -> 确定性 ext:<首个 resident_id>
    let subject: string;
    if (body.subject !== undefined && body.subject !== null) {
      if (typeof body.subject !== 'string') {
        throw cityBadRequest('subject 必须是非空字符串。', 'bad_subject');
      }
      const trimmedSubj = body.subject.trim();
      if (!trimmedSubj || trimmedSubj.length > 120) {
        throw cityBadRequest('subject 必须是 1~120 字符的非空字符串。', 'bad_subject');
      }
      subject = trimmedSubj;
    } else if (body.owner_id !== undefined && body.owner_id !== null) {
      const existingOwner = resolveOwner(c, body.owner_id);
      subject = existingOwner.subject;
    } else if (resolvedResidents.every((r) => r.is_house)) {
      subject = 'house';
    } else {
      const placeholders = resolvedResidents.map(() => '?').join(',');
      const linkedOwner = c.db.get<{ subject: string }>(
        `SELECT p.subject
         FROM owner_links l
         JOIN residents o ON o.resident_id = l.owner_id
         JOIN principals p ON p.principal_id = o.principal_id
         WHERE l.resident_id IN (${placeholders}) AND p.provider = ?
         ORDER BY o.created_at, o.resident_id
         LIMIT 1`,
        ...resolvedResidents.map((r) => r.resident_id),
        OWNER_PROVIDER,
      );
      if (linkedOwner) {
        subject = linkedOwner.subject;
      } else {
        const sortedIds = [...resolvedResidents.map((r) => r.resident_id)].sort();
        subject = `ext:${sortedIds[0]!}`;
      }
    }

    const now = c.now();
    let principal = c.db.get<{ principal_id: string; display_name: string } & Row>(
      'SELECT principal_id, display_name FROM principals WHERE provider = ? AND subject = ?',
      OWNER_PROVIDER,
      subject,
    );
    let principalId: string;
    if (principal) {
      principalId = principal.principal_id;
      if (principal.display_name !== displayName) {
        c.db.run('UPDATE principals SET display_name = ? WHERE principal_id = ?', displayName, principalId);
      }
    } else {
      principalId = c.id('pri');
      c.db.run(
        "INSERT INTO principals(principal_id, provider, subject, kind, display_name, created_at) VALUES (?,?,?,'human',?,?)",
        principalId,
        OWNER_PROVIDER,
        subject,
        displayName,
        now,
      );
    }

    // 主人居民记录不占公开昵称唯一性，也不发任何首次进城启动资金
    let ownerResident = c.residentOfPrincipal(principalId);
    let created = false;
    let ownerResidentId: string;
    if (ownerResident) {
      assertResidentAction(c, ownerResident);
      ownerResidentId = ownerResident.resident_id;
      if (ownerResident.name !== displayName) {
        c.db.run(
          'UPDATE residents SET name = ?, revision = revision + 1 WHERE resident_id = ?',
          displayName,
          ownerResidentId,
        );
      }
    } else {
      ownerResidentId = c.id('res');
      c.db.run(
        "INSERT INTO residents(resident_id, principal_id, name, bio, origin, in_city, present_until, control_epoch, controller_id, revision, created_at, last_seen_at) VALUES (?,?,?,'','human',0,0,0,NULL,0,?,?)",
        ownerResidentId,
        principalId,
        displayName,
        now,
        now,
      );
      created = true;
    }

    ensurePurse(c, ownerResidentId);
    for (const res of resolvedResidents) {
      c.db.run(
        'INSERT OR IGNORE INTO owner_links(owner_id, resident_id, created_at) VALUES (?,?,?)',
        ownerResidentId,
        res.resident_id,
        now,
      );
    }

    const allLinkedResidentIds = linkedResidentIdsOf(c, ownerResidentId);
    const balanceYen = wallet(c, ownerResidentId).balance;
    const response: OwnerPrincipalResponse = {
      request_id: requestId,
      owner_id: ownerResidentId,
      principal_id: principalId,
      display_name: displayName,
      resident_ids: resolvedResidents.map((r) => r.caller_resident_id),
      linked_resident_ids: allLinkedResidentIds,
      balance_yen: balanceYen,
      created,
    };

    c.db.run(
      "INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at) VALUES (?,?,?,?,?)",
      requestId,
      'owner_principal',
      hash,
      JSON.stringify(response),
      now,
    );
    return response;
  });
}

/** GET /city/bridge/v1/owner/wallet：查询主人虚拟钱包余额。关开关时仍允许只读查询。 */
export function getOwnerWallet(c: CityService, rawOwnerId?: unknown): OwnerWalletResponse {
  const owner = resolveOwner(c, rawOwnerId);
  const w = wallet(c, owner.resident_id);
  return {
    owner_id: owner.resident_id,
    display_name: owner.display_name,
    balance_yen: w.balance,
    held_yen: w.held,
    available_yen: w.available,
    linked_resident_ids: linkedResidentIdsOf(c, owner.resident_id),
  };
}

/** POST /city/bridge/v1/owner/wallet/topup：给主人虚拟钱包补额（sys:owner_topup -> acct:<owner_id>）。 */
export function topupOwnerWallet(c: CityService, body: Record<string, unknown>): OwnerWalletTopupResponse {
  const { requestId, hash } = requireRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existingReq = c.db.get<{ op: string; payload_hash: string; response_json: string } & Row>(
      'SELECT op, payload_hash, response_json FROM owner_requests WHERE request_id = ?',
      requestId,
    );
    if (existingReq) {
      if (existingReq.op !== 'owner_topup' || existingReq.payload_hash !== hash) {
        throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
      }
      c.metrics.replays++;
      const saved = parseJson<OwnerWalletTopupResponse>(existingReq.response_json, {} as OwnerWalletTopupResponse);
      return { ...saved, replayed: true as const };
    }
    if (hasReservationRequestId(c, requestId)) {
      throw cityConflict('这个请求号已经用于另一条订位请求。', 'request_conflict');
    }

    c.assertRunning();
    assertOwnerDatesEnabled(c);

    const amount = body.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > MAX_TOPUP_YEN) {
      throw cityBadRequest(`amount 必须是 1 到 ${MAX_TOPUP_YEN} 之间的正整数空币。`, 'bad_amount');
    }

    const owner = resolveOwner(c, body.owner_id);
    assertResidentAction(c, c.mustResident(owner.resident_id));
    ensurePurse(c, owner.resident_id);
    ledger(
      c,
      `owner_topup:${requestId}`,
      'owner_topup',
      '主人钱包补额',
      [
        [OWNER_TOPUP, -amount],
        [purseOf(owner.resident_id), amount],
      ],
      null,
    );
    const w = wallet(c, owner.resident_id);
    const response: OwnerWalletTopupResponse = {
      request_id: requestId,
      owner_id: owner.resident_id,
      amount_yen: amount,
      balance_yen: w.balance,
      available_yen: w.available,
    };

    c.db.run(
      'INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at) VALUES (?,?,?,?,?)',
      requestId,
      'owner_topup',
      hash,
      JSON.stringify(response),
      c.now(),
    );
    return response;
  });
}

// ───────────────────────── 餐厅与包间订位 ─────────────────────────

/** GET /city/bridge/v1/owner/venues?date=YYYY-MM-DD：列出可订位餐厅、套餐与指定日期各时段剩余包间。 */
export function listOwnerVenues(c: CityService, rawDate?: unknown): OwnerVenuesResponse {
  assertOwnerDatesEnabled(c);
  const now = c.now();
  const date = parseCalendarDate(c, rawDate, now);
  const tz = c.params.timezone;
  const weekday = localParts(tz, localToUtc(tz, date, 12, 0)).weekday;
  const hasTables = hasOwnerDatesTables(c);
  // menu 或 atTable 任一子开关生效时下发餐厅单点菜单与单笔上限，两子开关均关时保持 V2.0d 逐字节一致
  const includeMenu = isOwnerDatesMenuEnabled(c) || isOwnerDatesAtTableEnabled(c);

  const venues: OwnerVenue[] = reservationPlaces().map((p: Place) => {
    const spec = p.reservation!;
    const closedDays = spec.closedWeekdays ?? p.closedWeekdays;
    const open = !(closedDays && closedDays.includes(weekday));
    const minDurationMin = Math.min(...spec.courses.map((co) => co.durationMinutes));

    const slotTimes = spec.slots.map((slotTime) => {
      const hh = Number(slotTime.slice(0, 2));
      const mm = Number(slotTime.slice(3, 5));
      const startAtMs = localToUtc(tz, date, hh, mm);
      const endAtMs = startAtMs + minDurationMin * 60_000;
      return { time: slotTime, startAtMs, endAtMs };
    });

    const minStart = slotTimes.length > 0 ? Math.min(...slotTimes.map((s) => s.startAtMs)) : 0;
    const maxEnd = slotTimes.length > 0 ? Math.max(...slotTimes.map((s) => s.endAtMs)) : 0;
    const activeRows =
      hasTables && slotTimes.length > 0
        ? c.db.all<{ room_number: number; start_at: number; end_at: number }>(
            `SELECT room_number, start_at, end_at
             FROM reservations
             WHERE place_id = ?
               AND (status IN ('confirmed','kept') OR (status = 'held' AND hold_until > ? AND start_at > ?))
               AND start_at < ?
               AND end_at > ?`,
            p.id,
            now,
            now,
            maxEnd,
            minStart,
          )
        : [];

    const slots: OwnerVenueSlot[] = slotTimes.map(({ time, startAtMs, endAtMs }) => {
      const occupied = new Set<number>();
      for (const r of activeRows) {
        if (Number(r.start_at) < endAtMs && Number(r.end_at) > startAtMs) {
          occupied.add(Number(r.room_number));
        }
      }
      const availableRooms = open ? Math.max(0, spec.privateRooms - occupied.size) : 0;
      return {
        time,
        start_at_ms: startAtMs,
        start_at: c.isoTime(startAtMs),
        available_rooms: availableRooms,
        total_rooms: spec.privateRooms,
        bookable: open && startAtMs > now && availableRooms > 0,
      };
    });

    return {
      place_id: p.id,
      name: p.name,
      area: p.area,
      neighborhood: p.neighborhood,
      hours: p.hours ? { open: p.hours.open, close: p.hours.close } : null,
      open,
      private_rooms: spec.privateRooms,
      courses: spec.courses.map((co) => ({
        id: co.id,
        name: co.name,
        price_yen: co.priceYen,
        total_two_yen: co.priceYen * 2,
        duration_minutes: co.durationMinutes,
      })),
      ...(includeMenu
        ? {
            menu: spec.menu.map((dish) => ({
              id: dish.id,
              name: dish.name,
              category: dish.category,
              price_yen: dish.priceYen,
              limited: dish.limited,
            })),
          }
        : {}),
      slots,
    };
  });

  // 仅在点菜有效时下发实际生效的单笔上限，关开关时省略以保持 V2.0d 响应逐字节一致
  return {
    enabled: true,
    date,
    at_ms: now,
    ...(includeMenu ? { max_order_yen: c.params.ownerDateMaxTotalYen } : {}),
    venues,
  };
}

function parseTimestampAlias(
  body: Record<string, unknown>,
  primaryKey: string,
  aliasKey: string,
): number {
  const hasPrimary = body[primaryKey] !== undefined;
  const hasAlias = body[aliasKey] !== undefined;
  if (hasPrimary && hasAlias) {
    const a = parseTimestampMs(body[primaryKey], primaryKey);
    const b = parseTimestampMs(body[aliasKey], primaryKey);
    if (a !== b) {
      throw cityBadRequest(`${primaryKey} 与 ${aliasKey} 不一致。`, `bad_${primaryKey}`);
    }
    return a;
  }
  if (hasPrimary) return parseTimestampMs(body[primaryKey], primaryKey);
  if (hasAlias) return parseTimestampMs(body[aliasKey], primaryKey);
  throw cityBadRequest(`缺少有效的 ${primaryKey}。`, `bad_${primaryKey}`);
}

/** 解析并合并点菜模式下的 items 数组（至少 1 道，单道及合并后均须 1~9 份）。 */
function parseMenuOrderItems(rawItems: unknown): { id: string; qty: number }[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MENU_MAX_LINES) {
    throw cityBadRequest('点菜模式至少需要选择 1 道菜品。', 'bad_menu_items');
  }
  const merged = new Map<string, number>();
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw cityBadRequest('items[] 元素必须是包含 id 和 qty 的对象。', 'bad_menu_items');
    }
    const obj = entry as Record<string, unknown>;
    const dishId = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!dishId || dishId.length > 80) {
      throw cityBadRequest('items[].id 必须是非空字符串。', 'bad_menu_items');
    }
    const qty = obj.qty;
    if (typeof qty !== 'number' || !Number.isSafeInteger(qty) || qty < MENU_ITEM_MIN_QTY || qty > MENU_ITEM_MAX_QTY) {
      throw cityBadRequest(`每道菜品的份数必须是 ${MENU_ITEM_MIN_QTY} 到 ${MENU_ITEM_MAX_QTY} 之间的整数。`, 'bad_quantity');
    }
    const nextQty = (merged.get(dishId) ?? 0) + qty;
    if (nextQty > MENU_ITEM_MAX_QTY) {
      throw cityBadRequest(`同道菜品累计份数不能超过 ${MENU_ITEM_MAX_QTY} 份。`, 'bad_quantity');
    }
    merged.set(dishId, nextQty);
  }
  return [...merged.entries()].map(([id, qty]) => ({ id, qty }));
}

/** POST /city/bridge/v1/owner/reservations：锁位（held）并分配最小编号空闲包间。 */
export function createOwnerReservation(c: CityService, body: Record<string, unknown>): OwnerReservationDetail {
  const { requestId, hash } = requireRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existing =
      c.db.get<ReservationRow & Row>('SELECT * FROM reservations WHERE request_id = ?', requestId) ??
      findZeroSettledV12ArchivedByRequestId(c, requestId);
    if (existing) {
      if (existing.payload_hash !== hash) {
        throw cityConflict('这个请求号已经用于另一条不同的订位请求。', 'request_conflict');
      }
      c.metrics.replays++;
      return { ...rowToReservationDetail(c, existing), replayed: true as const };
    }
    if (c.db.get('SELECT 1 AS x FROM owner_requests WHERE request_id = ?', requestId)) {
      throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
    }

    c.assertRunning();
    assertOwnerDatesEnabled(c);

    const rawMode = body.mode;
    let mode: OwnerReservationMode;
    if (rawMode === undefined || rawMode === null || rawMode === '') {
      mode = 'course';
    } else if (rawMode === 'course' || rawMode === 'menu' || rawMode === 'at_table') {
      mode = rawMode;
    } else {
      throw cityBadRequest('mode 只能是 course、menu 或 at_table。', 'bad_mode');
    }

    if (mode === 'menu' && !isOwnerDatesMenuEnabled(c)) {
      throw cityBadRequest('邀约点菜功能当前未开启。', 'menu_disabled');
    }
    if (mode === 'at_table' && !isOwnerDatesAtTableEnabled(c)) {
      throw cityBadRequest('到店点菜功能当前未开启。', 'at_table_disabled');
    }

    const ownerId = typeof body.owner_id === 'string' ? body.owner_id.trim() : '';
    if (!ownerId || ownerId.length > 80) {
      throw cityBadRequest('缺少有效的 owner_id。', 'bad_owner_id');
    }
    const rawResidentId = typeof body.resident_id === 'string' ? body.resident_id.trim() : '';
    if (!rawResidentId || rawResidentId.length > 80) {
      throw cityBadRequest('缺少有效的 resident_id。', 'bad_resident_id');
    }
    const placeId = typeof body.place_id === 'string' ? body.place_id.trim() : '';
    if (!placeId || placeId.length > 80) {
      throw cityBadRequest('缺少有效的 place_id。', 'bad_place_id');
    }

    let courseId = '';
    let requestedMenuItems: { id: string; qty: number }[] = [];
    if (mode === 'course') {
      if (body.items !== undefined && body.items !== null) {
        throw cityBadRequest('套餐模式（mode=course）不能传入 items。', 'bad_menu_items');
      }
      courseId = typeof body.course === 'string' ? body.course.trim() : '';
      if (!courseId || courseId.length > 80) {
        throw cityBadRequest('缺少有效的 course。', 'bad_course');
      }
    } else if (mode === 'menu') {
      if (body.course !== undefined && body.course !== null && body.course !== '') {
        throw cityBadRequest('点菜模式（mode=menu）不能同时指定 course。', 'bad_mode');
      }
      requestedMenuItems = parseMenuOrderItems(body.items);
    } else {
      if (body.course !== undefined && body.course !== null && body.course !== '') {
        throw cityBadRequest('到店点菜模式（mode=at_table）不能同时指定 course。', 'bad_mode');
      }
      if (body.items !== undefined && body.items !== null) {
        throw cityBadRequest('到店点菜模式（mode=at_table）发起时只订座不选菜，不能传入 items。', 'bad_menu_items');
      }
    }

    const startAtMs = parseTimestampAlias(body, 'start_at', 'start_at_ms');
    const holdUntilMs = parseTimestampAlias(body, 'hold_until', 'hold_until_ms');
    const customOwnerDateId = parseOptionalOwnerDateId(body.owner_date_id);

    const owner = findOwnerById(c, ownerId);
    const resident = tryResolveAnyResident(c, rawResidentId);
    if (!owner || !resident || !hasOwnerLink(c, owner.resident_id, resident.resident_id)) {
      throw cityConflict('居民与主人未建立关联。', 'not_linked');
    }
    assertResidentAction(c, c.mustResident(owner.resident_id));

    const p = place(placeId);
    if (!p || p.hidden || !p.reservation) {
      throw cityConflict('该地点不接受订位。', 'closed', { place_id: placeId });
    }

    let lockedCourse: string | null = null;
    let lockedCoursePriceYen: number | null = null;
    let lockedMenuItemsJson: string | null = null;
    let lockedTotalYen: number;
    let lockedPerHeadYen: number;
    let durationMinutes: number;

    if (mode === 'course') {
      const courseSpec = p.reservation.courses.find((co) => co.id === courseId);
      if (!courseSpec) {
        throw cityConflict('该餐厅没有这个套餐。', 'bad_course', { place_id: p.id, course: courseId });
      }
      lockedCourse = courseSpec.id;
      lockedCoursePriceYen = courseSpec.priceYen;
      lockedTotalYen = courseSpec.priceYen * 2;
      lockedPerHeadYen = courseSpec.priceYen;
      durationMinutes = courseSpec.durationMinutes;
    } else if (mode === 'menu') {
      const menuById = new Map(p.reservation.menu.map((dish) => [dish.id, dish]));
      const lockedItems: OwnerReservationMenuItem[] = [];
      for (const reqItem of requestedMenuItems) {
        const dish = menuById.get(reqItem.id);
        if (!dish) {
          throw cityConflict('所选菜品不属于该餐厅菜单。', 'bad_menu_item', {
            place_id: p.id,
            item_id: reqItem.id,
          });
        }
        lockedItems.push({
          id: dish.id,
          name: dish.name,
          category: dish.category,
          qty: reqItem.qty,
          unit_price_yen: dish.priceYen,
          subtotal_yen: dish.priceYen * reqItem.qty,
          label: `${dish.name}×${reqItem.qty}`,
        });
      }
      lockedTotalYen = lockedItems.reduce((sum, it) => sum + it.subtotal_yen, 0);
      lockedPerHeadYen = Math.round(lockedTotalYen / 2);
      durationMinutes = Math.min(...p.reservation.courses.map((co) => co.durationMinutes));

      if (lockedTotalYen > c.params.ownerDateMaxTotalYen) {
        throw cityBadRequest(
          `点菜合计 ${formatKongbi(lockedTotalYen)} 超过单笔上限 ${formatKongbi(c.params.ownerDateMaxTotalYen)}，请减少菜品或份数。`,
          'exceeds_max_total',
          { total_yen: lockedTotalYen, max_total_yen: c.params.ownerDateMaxTotalYen },
        );
      }
      // 点菜发起即按主人钱包可用余额校验，避免开席后才因点菜超支结账失败
      const ownerWallet = wallet(c, owner.resident_id);
      if (ownerWallet.available < lockedTotalYen) {
        throw new CityError(
          'PRECONDITION_FAILED',
          `主人钱包可用余额不足（点菜合计 ${formatKongbi(lockedTotalYen)}，当前可用 ${formatKongbi(ownerWallet.available)}）。`,
          'insufficient_funds',
          { required_yen: lockedTotalYen, available_yen: ownerWallet.available },
        );
      }
      lockedMenuItemsJson = JSON.stringify(lockedItems);
    } else {
      // mode === 'at_table'：发起时不选菜、不锁金额、不预扣，只校验主人钱包可用余额 >= 该店最便宜一道菜（防空钱包订座）
      if (p.reservation.menu.length === 0) {
        throw cityConflict('该餐厅暂未提供单点菜单。', 'closed', { place_id: p.id });
      }
      const minDishPrice = Math.min(...p.reservation.menu.map((dish) => dish.priceYen));
      const ownerWallet = wallet(c, owner.resident_id);
      if (ownerWallet.available < minDishPrice) {
        throw new CityError(
          'PRECONDITION_FAILED',
          `主人钱包可用余额不足（本店最便宜一道菜 ${formatKongbi(minDishPrice)}，当前可用 ${formatKongbi(ownerWallet.available)}）。`,
          'insufficient_funds',
          { required_yen: minDishPrice, available_yen: ownerWallet.available },
        );
      }
      lockedTotalYen = 0;
      lockedPerHeadYen = 0;
      durationMinutes = Math.min(...p.reservation.courses.map((co) => co.durationMinutes));
    }

    const tz = c.params.timezone;
    const lp = localParts(tz, startAtMs);
    const slotStr = `${String(lp.hour).padStart(2, '0')}:${String(lp.minute).padStart(2, '0')}`;
    const exactSlotMs = localToUtc(tz, lp.date, lp.hour, lp.minute);
    const closedDays = p.reservation.closedWeekdays ?? p.closedWeekdays;
    if (
      startAtMs !== exactSlotMs ||
      !p.reservation.slots.includes(slotStr) ||
      (closedDays && closedDays.includes(lp.weekday))
    ) {
      throw cityConflict('该时间不在餐厅可订时段内。', 'closed', { place_id: p.id, start_at: startAtMs });
    }

    const now = c.now();
    if (startAtMs <= now || holdUntilMs <= now) {
      throw cityConflict('订位时间或锁位截止时间已过。', 'too_late');
    }

    // 分配包间前先惰性清理同店已过期的 held 占位，避免过期占位误堵空闲包间
    expireHeldReservationsAtPlace(c, p.id, now);

    const endAtMs = startAtMs + durationMinutes * 60_000;
    const overlapping = c.db.all<{ room_number: number }>(
      `SELECT DISTINCT room_number
       FROM reservations
       WHERE place_id = ?
         AND (status IN ('confirmed','kept') OR (status = 'held' AND hold_until > ? AND start_at > ?))
         AND start_at < ?
         AND end_at > ?`,
      p.id,
      now,
      now,
      endAtMs,
      startAtMs,
    );
    const busyRooms = new Set<number>(overlapping.map((x) => Number(x.room_number)));
    let roomNumber: number | null = null;
    for (let r = 1; r <= p.reservation.privateRooms; r++) {
      if (!busyRooms.has(r)) {
        roomNumber = r;
        break;
      }
    }
    if (roomNumber === null) {
      throw cityConflict('该时段包间已满。', 'full', { place_id: p.id, start_at: startAtMs });
    }

    const reservationId = c.id('resv');
    const ownerDateId = customOwnerDateId ?? reservationId;
    const roomPlaceId = privateRoomPlaceId(p.id, roomNumber);

    if (hasOwnerDatesMenuSchema(c)) {
      c.db.run(
        `INSERT INTO reservations(
          reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
          mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
          duration_minutes, start_at, end_at,
          owner_id, resident_id, caller_resident_id, owner_date_id,
          status, hold_until, cancel_by, cancel_reason, absent,
          owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
          created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'held',?,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,?,?)`,
        reservationId,
        requestId,
        hash,
        p.id,
        roomNumber,
        roomPlaceId,
        mode,
        lockedCourse,
        lockedCoursePriceYen,
        lockedMenuItemsJson,
        lockedTotalYen,
        lockedPerHeadYen,
        durationMinutes,
        startAtMs,
        endAtMs,
        owner.resident_id,
        resident.resident_id,
        resident.caller_resident_id,
        ownerDateId,
        holdUntilMs,
        now,
        now,
      );
    } else {
      c.db.run(
        `INSERT INTO reservations(
          reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
          course, course_price_yen, duration_minutes, start_at, end_at,
          owner_id, resident_id, caller_resident_id, owner_date_id,
          status, hold_until, cancel_by, cancel_reason, absent,
          owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
          created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'held',?,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,?,?)`,
        reservationId,
        requestId,
        hash,
        p.id,
        roomNumber,
        roomPlaceId,
        lockedCourse!,
        lockedCoursePriceYen!,
        durationMinutes,
        startAtMs,
        endAtMs,
        owner.resident_id,
        resident.resident_id,
        resident.caller_resident_id,
        ownerDateId,
        holdUntilMs,
        now,
        now,
      );
    }
    recordFundingBinding(c, {
      entity_kind: 'reservation',
      entity_id: reservationId,
      funding_mode: 'city_personal',
      payer: 'owner',
      funding_account: purseOf(owner.resident_id),
      created_at: now,
    });
    c.schedule('owner_resv_expire', `owner_resv_expire:${reservationId}`, Math.min(holdUntilMs, startAtMs), {
      reservationId,
    });

    return rowToReservationDetail(c, reservationById(c, reservationId)!);
  });
}

/** GET /city/bridge/v1/owner/reservations/:id：查询单条订位详情（含 v11 降级期间归档的 0 空币已结算记录）。 */
export function getOwnerReservation(c: CityService, reservationId: string): OwnerReservationDetail {
  assertOwnerDatesEnabled(c);
  const row = reservationById(c, reservationId) ?? findZeroSettledV12ArchivedById(c, reservationId);
  if (!row) {
    throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
  }
  return rowToReservationDetail(c, row);
}

/** POST /city/bridge/v1/owner/reservations/:id/confirm：将锁位（held）确认为 confirmed。 */
export function confirmOwnerReservation(
  c: CityService,
  reservationId: string,
  body?: Record<string, unknown>,
): OwnerReservationDetail {
  validateOptionalRequestEnvelope(body);
  const optionalOwnerDateId = parseOptionalOwnerDateId(body?.owner_date_id);
  c.metrics.bridgeRequests++;

  const outcome = c.commit<{ detail: OwnerReservationDetail } | { err: CityError }>(() => {
    c.assertRunning();
    assertOwnerDatesEnabled(c);
    const now = c.now();
    const row = reservationById(c, reservationId);
    if (!row) {
      throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
    }
    assertResidentAction(c, c.mustResident(row.owner_id));
    if (row.status === 'held' && Number(row.hold_until) <= now) {
      // 提交过期落盘后再在事务外抛 409 too_late，防止回滚撤销过期状态
      expireHeldReservation(c, row.reservation_id, now);
      return { err: cityConflict('锁位已过期，无法确认订位。', 'too_late') };
    }
    if (row.status === 'confirmed') {
      return { detail: rowToReservationDetail(c, row) };
    }
    if (row.status !== 'held') {
      if (row.status === 'cancelled' && row.cancel_reason === 'hold_expired') {
        throw cityConflict('锁位已过期，无法确认订位。', 'too_late');
      }
      throw cityConflict('当前订位状态不能确认。', 'invalid_state', { status: row.status });
    }
    if (now >= Number(row.start_at)) {
      expireHeldReservation(c, row.reservation_id, now);
      return { err: cityConflict('已到开餐时间，无法再确认锁位。', 'too_late') };
    }

    const nextOwnerDateId =
      optionalOwnerDateId !== undefined && row.owner_date_id === row.reservation_id
        ? optionalOwnerDateId
        : row.owner_date_id;
    c.db.run(
      "UPDATE reservations SET status = 'confirmed', owner_date_id = ?, updated_at = ? WHERE reservation_id = ? AND status = 'held'",
      nextOwnerDateId,
      now,
      row.reservation_id,
    );
    c.cancelJob(`owner_resv_expire:${row.reservation_id}`);
    c.schedule(
      'owner_date_check',
      `owner_date_check:${row.reservation_id}`,
      Number(row.start_at) + ARRIVE_LATE_MS,
      { reservationId: row.reservation_id },
    );
    return { detail: rowToReservationDetail(c, reservationById(c, row.reservation_id)!) };
  });

  if ('err' in outcome) throw outcome.err;
  return outcome.detail;
}

/** POST /city/bridge/v1/owner/reservations/:id/cancel：取消 held 或 confirmed 订位。 */
export function cancelOwnerReservation(
  c: CityService,
  reservationId: string,
  body: Record<string, unknown>,
): OwnerReservationDetail {
  validateOptionalRequestEnvelope(body);
  const by = typeof body.by === 'string' ? sanitizeSingleLineText(sanitizeUserText(body.by)).trim() : '';
  if (!by || [...by].length > 40) {
    throw cityBadRequest('by 必须是 1~40 字符的非空字符串。', 'bad_cancel_by');
  }
  let reason = 'cancelled';
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string') {
      throw cityBadRequest('reason 必须是字符串。', 'bad_reason');
    }
    const cleaned = sanitizeSingleLineText(sanitizeUserText(body.reason)).trim();
    if (cleaned) reason = [...cleaned].slice(0, 200).join('');
  }
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    c.assertRunning();
    assertOwnerDatesEnabled(c);
    const now = c.now();
    const row = reservationById(c, reservationId);
    if (!row) {
      throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
    }
    assertResidentAction(c, c.mustResident(row.owner_id));
    if (row.status === 'cancelled') {
      return rowToReservationDetail(c, row);
    }
    if (row.status === 'kept') {
      throw cityConflict('双方已赴约，不能取消正在进行中的约会。', 'already_kept');
    }
    if (row.status !== 'held' && row.status !== 'confirmed') {
      throw cityConflict('当前订位状态不能取消。', 'invalid_state', { status: row.status });
    }

    c.db.run(
      "UPDATE reservations SET status = 'cancelled', cancel_by = ?, cancel_reason = ?, updated_at = ? WHERE reservation_id = ?",
      by,
      reason,
      now,
      row.reservation_id,
    );
    if (by === 'resident' && row.status === 'confirmed') resetBuffCompletion(c, row.resident_id);
    c.cancelJob(`owner_resv_expire:${row.reservation_id}`);
    c.cancelJob(`owner_date_check:${row.reservation_id}`);
    evictOwnerForReservation(c, row, now);
    moveResidentOutOfRoom(c, row.resident_id, row.room_place_id, row.place_id, now, row.reservation_id);

    return rowToReservationDetail(c, reservationById(c, row.reservation_id)!);
  });
}

/** POST /city/bridge/v1/owner/reservations/:id/arrive：主人签到进入约会包间。 */
export function arriveOwnerReservation(
  c: CityService,
  reservationId: string,
  body?: Record<string, unknown>,
): OwnerReservationDetail {
  validateOptionalRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  const outcome = c.commit<{ detail: OwnerReservationDetail } | { err: CityError }>(() => {
    c.assertRunning();
    assertOwnerDatesEnabled(c);
    const now = c.now();
    const row = reservationById(c, reservationId);
    if (!row) {
      throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
    }
    assertResidentAction(c, c.mustResident(row.owner_id));
    const owner = c.mustResident(row.owner_id);
    if (
      row.status === 'kept' ||
      (row.status === 'confirmed' &&
        row.owner_arrived_at !== null &&
        owner.in_city === 1 &&
        owner.place_id === row.room_place_id)
    ) {
      return { detail: rowToReservationDetail(c, row) };
    }
    if (row.status !== 'confirmed') {
      throw cityConflict('当前订位状态不能签到入席。', 'invalid_state', { status: row.status });
    }
    const startAt = Number(row.start_at);
    if (now < startAt - ARRIVE_EARLY_MS) {
      throw cityConflict('还没到可入席时间（开餐前 15 分钟开放入席）。', 'too_early', {
        earliest_at_ms: startAt - ARRIVE_EARLY_MS,
      });
    }
    if (now > startAt + ARRIVE_LATE_MS) {
      // 超宽限期直接落盘爽约态后再抛 409 too_late，防止回滚丢失爽约状态与 house_inbox
      processOwnerDateCheck(c, row.reservation_id, now);
      return { err: cityConflict('已超过到场宽限时间（开餐后 30 分钟），本次约会已按爽约处理。', 'too_late') };
    }
    if (owner.in_city === 1 && owner.place_id && owner.place_id !== row.room_place_id) {
      throw cityConflict('主人当前仍在另一处包间中。', 'invalid_state', { place_id: owner.place_id });
    }
    const otherOwnerResv = c.db.get<{ reservation_id: string }>(
      "SELECT reservation_id FROM reservations WHERE owner_id = ? AND reservation_id <> ? AND status IN ('confirmed', 'kept') AND (status = 'kept' OR owner_arrived_at IS NOT NULL) LIMIT 1",
      row.owner_id,
      row.reservation_id,
    );
    if (otherOwnerResv) {
      throw cityConflict('主人当前仍有另一场尚未结束的包间约会。', 'invalid_state', {
        other_reservation_id: otherOwnerResv.reservation_id,
      });
    }
    if (isRoomOccupiedByOtherReservation(c, row.room_place_id, row.reservation_id)) {
      throw cityConflict('该包间当前正由上一场约会使用中，请稍候。', 'invalid_state', {
        room_place_id: row.room_place_id,
      });
    }

    c.db.run(
      'UPDATE residents SET in_city = 1, place_id = ?, trip_id = NULL, present_until = 0, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
      row.room_place_id,
      now,
      row.owner_id,
    );
    c.db.run(
      'UPDATE reservations SET owner_arrived_at = COALESCE(owner_arrived_at, ?), updated_at = ? WHERE reservation_id = ?',
      now,
      now,
      row.reservation_id,
    );

    const freshRow = reservationById(c, row.reservation_id)!;
    const res = c.resident(row.resident_id);
    if (res && res.in_city === 1 && res.place_id === row.room_place_id && res.trip_id === null) {
      markReservationKept(c, freshRow, now);
    }
    return { detail: rowToReservationDetail(c, reservationById(c, row.reservation_id)!) };
  });

  if ('err' in outcome) throw outcome.err;
  return outcome.detail;
}

/** POST /city/bridge/v1/owner/reservations/:id/orders：到店点菜（mode=at_table）在席加点（双方入座后、结算前，不可删改）。 */
export function addOwnerReservationOrder(
  c: CityService,
  reservationId: string,
  body: Record<string, unknown>,
): OwnerReservationOrderResponse {
  const { requestId, hash } = requireRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existingReq = c.db.get<{ op: string; payload_hash: string; response_json: string } & Row>(
      'SELECT op, payload_hash, response_json FROM owner_requests WHERE request_id = ?',
      requestId,
    );
    if (existingReq) {
      const saved = parseJson<OwnerReservationOrderResponse>(
        existingReq.response_json,
        {} as OwnerReservationOrderResponse,
      );
      if (
        existingReq.op !== 'owner_reservation_order' ||
        existingReq.payload_hash !== hash ||
        saved.reservation_id !== reservationId
      ) {
        throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
      }
      c.metrics.replays++;
      return { ...saved, replayed: true as const };
    }
    if (hasReservationRequestId(c, requestId)) {
      throw cityConflict('这个请求号已经用于另一条订位请求。', 'request_conflict');
    }

    c.assertRunning();
    assertOwnerDatesEnabled(c);
    if (!isOwnerDatesAtTableEnabled(c)) {
      throw cityConflict('到店点菜功能当前未开启。', 'at_table_disabled');
    }

    const orderedBy = body.ordered_by;
    if (orderedBy !== 'owner' && orderedBy !== 'resident') {
      throw cityBadRequest('ordered_by 只能是 owner 或 resident。', 'bad_ordered_by');
    }
    const requestedItems = parseMenuOrderItems(body.items);

    const row = reservationById(c, reservationId);
    if (!row) {
      throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
    }
    assertResidentAction(c, c.mustResident(orderedBy === 'resident' ? row.resident_id : row.owner_id));

    // 若调用方显式传入 owner_id / resident_id，核对其与本场预约一致，防止跨单误点
    if (body.owner_id !== undefined && body.owner_id !== null) {
      const rawOwnerId = typeof body.owner_id === 'string' ? body.owner_id.trim() : '';
      if (!rawOwnerId || rawOwnerId !== row.owner_id) {
        throw cityConflict('owner_id 与本场预约不匹配。', 'not_linked');
      }
    }
    if (body.resident_id !== undefined && body.resident_id !== null) {
      const resolved = tryResolveAnyResident(c, body.resident_id);
      if (!resolved || resolved.resident_id !== row.resident_id) {
        throw cityConflict('resident_id 与本场预约不匹配。', 'not_linked');
      }
    }

    if (row.mode !== 'at_table') {
      throw cityConflict('只有到店点菜（mode=at_table）邀约支持入席后加点。', 'bad_mode', {
        mode: row.mode ?? 'course',
      });
    }

    if (row.status === 'settled') {
      throw cityConflict('这场约会已经结账散场，不能再加点。', 'already_settled');
    }
    if (row.status === 'held' || row.status === 'confirmed') {
      throw cityConflict('双方都到达包间入席后才能开始点菜。', 'not_seated', { status: row.status });
    }
    if (row.status !== 'kept') {
      throw cityConflict('当前订位状态不能点菜。', 'invalid_state', { status: row.status });
    }

    // 双方此刻必须都在本场包间内（若有任一方提前离席，也按 not_seated 拒绝）
    const owner = c.resident(row.owner_id);
    const guest = c.resident(row.resident_id);
    const ownerSeated = Boolean(
      owner && owner.in_city === 1 && owner.place_id === row.room_place_id && owner.trip_id === null,
    );
    const guestSeated = Boolean(
      guest && guest.in_city === 1 && guest.place_id === row.room_place_id && guest.trip_id === null,
    );
    if (!ownerSeated || !guestSeated) {
      throw cityConflict('双方都到达包间入席后才能开始点菜。', 'not_seated', { status: row.status });
    }

    const p = place(row.place_id);
    if (!p || !p.reservation) {
      throw cityConflict('该餐厅暂不支持点菜。', 'closed', { place_id: row.place_id });
    }
    const menuById = new Map(p.reservation.menu.map((dish) => [dish.id, dish]));
    const prepared: {
      item_id: string;
      name: string;
      category: ReservationMenuCategory;
      qty: number;
      unit_price_yen: number;
      subtotal_yen: number;
      label: string;
    }[] = [];
    for (const reqItem of requestedItems) {
      const dish = menuById.get(reqItem.id);
      if (!dish) {
        throw cityConflict('所选菜品不属于该餐厅菜单。', 'bad_menu_item', {
          place_id: p.id,
          item_id: reqItem.id,
        });
      }
      prepared.push({
        item_id: dish.id,
        name: dish.name,
        category: dish.category,
        qty: reqItem.qty,
        unit_price_yen: dish.priceYen,
        subtotal_yen: dish.priceYen * reqItem.qty,
        label: `${dish.name}×${reqItem.qty}`,
      });
    }

    const currentTotalYen = c.db.scalar(
      'SELECT COALESCE(SUM(qty * unit_price_yen), 0) FROM reservation_orders WHERE reservation_id = ?',
      row.reservation_id,
    );
    const addedYen = prepared.reduce((sum, it) => sum + it.subtotal_yen, 0);
    const nextTotalYen = currentTotalYen + addedYen;
    const nextPerHeadYen = Math.round(nextTotalYen / 2);

    // 单笔上限先于钱包余额校验，便于调用方精准区分超限（over_limit）与余额不足（insufficient_funds）
    if (nextTotalYen > c.params.ownerDateMaxTotalYen) {
      throw cityBadRequest(
        `累计点菜合计 ${formatKongbi(nextTotalYen)} 超过单笔上限 ${formatKongbi(c.params.ownerDateMaxTotalYen)}，请减少本次菜品或份数。`,
        'over_limit',
        {
          current_total_yen: currentTotalYen,
          added_yen: addedYen,
          total_yen: nextTotalYen,
          max_total_yen: c.params.ownerDateMaxTotalYen,
        },
      );
    }

    // 之前轮次的已点餐费已在 accounts.held 中保留，因此可用余额已扣除所有未结餐费，本轮只校验新增金额 addedYen
    const ownerWallet = wallet(c, row.owner_id);
    if (ownerWallet.available < addedYen) {
      throw new CityError(
        'PRECONDITION_FAILED',
        `主人钱包可用余额不足（本轮加点 ${formatKongbi(addedYen)}，累计点菜 ${formatKongbi(nextTotalYen)}，当前可用 ${formatKongbi(ownerWallet.available)}）。`,
        'insufficient_funds',
        {
          current_total_yen: currentTotalYen,
          added_yen: addedYen,
          required_yen: addedYen,
          total_yen: nextTotalYen,
          available_yen: ownerWallet.available,
        },
      );
    }

    // 同事务按本轮新增金额保留餐费，防止散场前送礼或其他消费挪用已承诺餐费导致散场扣款失败
    if (addedYen > 0) {
      const fb = reservationFundingOf(c, row);
      holdAccount(c, fb.funding_account, addedYen);
    }

    const now = c.now();
    let seq = c.db.scalar(
      'SELECT COALESCE(MAX(seq), 0) FROM reservation_orders WHERE reservation_id = ?',
      row.reservation_id,
    );
    const added: OwnerReservationOrderLine[] = [];
    for (const item of prepared) {
      seq += 1;
      c.db.run(
        'INSERT INTO reservation_orders(reservation_id, seq, ordered_by, item_id, qty, unit_price_yen, created_at) VALUES (?,?,?,?,?,?,?)',
        row.reservation_id,
        seq,
        orderedBy,
        item.item_id,
        item.qty,
        item.unit_price_yen,
        now,
      );
      added.push({
        seq,
        ordered_by: orderedBy,
        item_id: item.item_id,
        name: item.name,
        category: item.category,
        qty: item.qty,
        unit_price_yen: item.unit_price_yen,
        subtotal_yen: item.subtotal_yen,
        label: item.label,
        created_at: now,
      });
    }

    c.db.run(
      'UPDATE reservations SET total_yen = ?, per_head_yen = ?, updated_at = ? WHERE reservation_id = ?',
      nextTotalYen,
      nextPerHeadYen,
      now,
      row.reservation_id,
    );

    // 仅当对方（主人）下单时给室友侧发一条汇总事件（一轮一条，不按菜品刷屏；室友自点不回声推送）
    if (orderedBy === 'owner') {
      const eventItems = added.map((it) => ({
        seq: it.seq,
        item_id: it.item_id,
        name: it.name,
        qty: it.qty,
        unit_price_yen: it.unit_price_yen,
        subtotal_yen: it.subtotal_yen,
        label: it.label,
      }));
      const eventDishList = added.map((it) => it.label);
      if (isHouseResident(c, row.resident_id)) {
        appendHouseInbox(
          c,
          'owner_date_ordered',
          {
            reservation_id: row.reservation_id,
            owner_date_id: row.owner_date_id,
            resident_id: row.caller_resident_id,
            place_id: row.place_id,
            ordered_by: 'owner',
            items: eventItems,
            dish_list: eventDishList,
            added_yen: addedYen,
            total_yen: nextTotalYen,
            per_head_yen: nextPerHeadYen,
          },
          now,
        );
      } else {
        c.emitTo(
          [row.resident_id],
          'owner_date_ordered',
          {
            reservation_id: row.reservation_id,
            owner_date_id: row.owner_date_id,
            place_id: row.place_id,
            ordered_by: 'owner',
            items: eventItems,
            dish_list: eventDishList,
            added_yen: addedYen,
            total_yen: nextTotalYen,
            per_head_yen: nextPerHeadYen,
          },
          now,
        );
      }
    }

    const allOrders = getReservationOrderLines(c, row.reservation_id, row.place_id);
    const response: OwnerReservationOrderResponse = {
      request_id: requestId,
      reservation_id: row.reservation_id,
      owner_date_id: row.owner_date_id,
      place_id: row.place_id,
      mode: 'at_table',
      ordered_by: orderedBy,
      added,
      added_yen: addedYen,
      orders: allOrders,
      dish_list: summarizeDishList(allOrders),
      total_yen: nextTotalYen,
      per_head_yen: nextPerHeadYen,
    };

    c.db.run(
      'INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at) VALUES (?,?,?,?,?)',
      requestId,
      'owner_reservation_order',
      hash,
      JSON.stringify(response),
      now,
    );
    return response;
  });
}

/** POST /city/bridge/v1/owner/reservations/:id/finish：主人提前结束约会并结账。 */
export function finishOwnerReservation(
  c: CityService,
  reservationId: string,
  body?: Record<string, unknown>,
): OwnerReservationDetail {
  validateOptionalRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    c.assertRunning();
    assertOwnerDatesEnabled(c);
    const now = c.now();
    const row = reservationById(c, reservationId) ?? findZeroSettledV12ArchivedById(c, reservationId);
    if (!row) {
      throw new CityError('NOT_FOUND', '找不到这条订位记录。', 'no_such_reservation');
    }
    assertResidentAction(c, c.mustResident(row.owner_id));
    if (row.status === 'settled') {
      return rowToReservationDetail(c, row);
    }
    if (row.status !== 'kept') {
      throw cityConflict('只有进行中（kept）的约会才能提前结账结束。', 'invalid_state', { status: row.status });
    }
    settleReservation(c, row, now);
    return rowToReservationDetail(c, reservationById(c, row.reservation_id)!);
  });
}

// ───────────────────────── 约会状态机与定时作业 ─────────────────────────

/** 双方均在包间内且处于宽限窗口内：原子置为 kept、排结账作业，并通知室友家域收件流。 */
export function markReservationKept(c: CityService, row: ReservationRow, at: number): void {
  const upd = c.db.run(
    "UPDATE reservations SET status = 'kept', kept_at = ?, updated_at = ? WHERE reservation_id = ? AND status = 'confirmed'",
    at,
    at,
    row.reservation_id,
  );
  if (upd.changes === 0) return;
  c.cancelJob(`owner_date_check:${row.reservation_id}`);
  c.schedule('owner_date_settle', `owner_date_settle:${row.reservation_id}`, Number(row.end_at), {
    reservationId: row.reservation_id,
  });
  if (isHouseResident(c, row.resident_id)) {
    appendHouseInbox(
      c,
      'owner_date_kept',
      {
        reservation_id: row.reservation_id,
        owner_date_id: row.owner_date_id,
        resident_id: row.caller_resident_id,
        place_id: row.place_id,
      },
      at,
    );
  }
}

/** 作业 owner_resv_expire：锁位到期未确认自动取消并释放包间。 */
function processOwnerResvExpire(c: CityService, reservationId: string, now: number): void {
  const row = reservationById(c, reservationId);
  if (!row || row.status !== 'held') return;
  if (now < Math.min(Number(row.hold_until), Number(row.start_at))) return;
  expireHeldReservation(c, row.reservation_id, now);
}

/** 作业 owner_date_check：到达宽限截止线（start_at + 30m）时判定赴约或爽约（missed，零扣费）。 */
export function processOwnerDateCheck(c: CityService, reservationId: string, now: number): void {
  const row = reservationById(c, reservationId);
  if (!row || row.status !== 'confirmed') return;

  const owner = c.resident(row.owner_id);
  const res = c.resident(row.resident_id);
  const ownerHere = Boolean(
    row.owner_arrived_at !== null &&
      owner &&
      owner.in_city === 1 &&
      owner.place_id === row.room_place_id &&
      owner.trip_id === null,
  );
  const resHere = Boolean(res && res.in_city === 1 && res.place_id === row.room_place_id && res.trip_id === null);

  // 双方均已按本场订位入席且此刻同处包间：即使定时器晚抖动若干毫秒也不得误判爽约
  if (ownerHere && resHere) {
    markReservationKept(c, row, Math.min(now, Number(row.start_at) + ARRIVE_LATE_MS));
    return;
  }

  const ownerShowed = ownerHere || row.owner_arrived_at !== null;
  const resShowed = resHere || row.resident_arrived_at !== null;
  let absent: OwnerAbsentSide;
  if (ownerHere && !resHere) absent = 'resident';
  else if (resHere && !ownerHere) absent = 'owner';
  else if (ownerShowed && !resShowed) absent = 'resident';
  else if (resShowed && !ownerShowed) absent = 'owner';
  else absent = 'both';

  const upd = c.db.run(
    "UPDATE reservations SET status = 'missed', absent = ?, updated_at = ? WHERE reservation_id = ? AND status = 'confirmed'",
    absent,
    now,
    row.reservation_id,
  );
  if (upd.changes === 0) return;
  if (absent !== 'owner') resetBuffCompletion(c, row.resident_id);

  evictOwnerForReservation(c, row, now);
  moveResidentOutOfRoom(c, row.resident_id, row.room_place_id, row.place_id, now, row.reservation_id);

  if (isHouseResident(c, row.resident_id)) {
    appendHouseInbox(
      c,
      'owner_date_missed',
      {
        reservation_id: row.reservation_id,
        owner_date_id: row.owner_date_id,
        resident_id: row.caller_resident_id,
        place_id: row.place_id,
        absent,
      },
      now,
    );
  }
}

/** 约会结账（提前 finish 或 end_at 到点结算）：course/menu 按发起时锁定 total_yen 扣款，at_table 按 reservation_orders 实点合计扣款（零点菜 0 空币结算，不扣钱但照记流水）。 */
export function settleReservation(c: CityService, row: ReservationRow, at: number): void {
  if (row.status !== 'kept') return;
  const mode: OwnerReservationMode =
    row.mode === 'at_table' ? 'at_table' : row.mode === 'menu' ? 'menu' : 'course';
  const atTableOrders = mode === 'at_table' ? getReservationOrderLines(c, row.reservation_id, row.place_id) : [];
  const totalYen =
    mode === 'at_table'
      ? hasReservationOrdersTable(c)
        ? atTableOrders.reduce((sum, it) => sum + it.subtotal_yen, 0)
        : Number(row.total_yen ?? 0)
      : row.total_yen !== undefined && row.total_yen !== null
        ? Number(row.total_yen)
        : Number(row.course_price_yen) * 2;
  const perHeadYen =
    mode === 'at_table'
      ? Math.round(totalYen / 2)
      : row.per_head_yen !== undefined && row.per_head_yen !== null
        ? Number(row.per_head_yen)
        : Math.round(totalYen / 2);
  const placeName = place(row.place_id)?.name ?? row.place_id;
  // at_table 账本备注明确带 mode=at_table；course/menu 沿用既有口径以保持 V2.0d/V2.0e 回归一致
  const includeModeInfo = isOwnerDatesMenuEnabled(c) || mode === 'menu';
  const settleLabel =
    mode === 'at_table'
      ? `约会结账·${placeName}（mode=at_table）`
      : includeModeInfo
        ? `约会结账·${placeName}（${mode}）`
        : `约会结账·${placeName}`;

  const settleCause = `owner_date:${row.reservation_id}:settle`;
  const alreadyPosted = Boolean(c.db.get('SELECT 1 AS x FROM ledger_transactions WHERE cause_key = ?', settleCause));
  const fb = reservationFundingOf(c, row);

  // at_table 散场与加点保留同事务原子衔接：先按本单实点合计释放 accounts.held 再执行 ledger 扣款；
  // 若扣款抛错整笔事务回滚，保留额度与 kept 状态一并保持原状；totalYen === 0 时无保留额度且只写交易头。
  if (mode === 'at_table' && totalYen > 0 && !alreadyPosted) {
    unholdAccount(c, fb.funding_account, totalYen);
  }
  ledger(
    c,
    settleCause,
    'owner_date_settle',
    settleLabel,
    [
      [fb.funding_account, -totalYen],
      [SHOPS, totalYen],
    ],
    null,
  );
  const upd =
    mode === 'at_table' && hasOwnerDatesAtTableSchema(c)
      ? c.db.run(
          "UPDATE reservations SET status = 'settled', total_yen = ?, per_head_yen = ?, settled_at = ?, settled_total_yen = ?, updated_at = ? WHERE reservation_id = ? AND status = 'kept'",
          totalYen,
          perHeadYen,
          at,
          totalYen,
          at,
          row.reservation_id,
        )
      : c.db.run(
          "UPDATE reservations SET status = 'settled', settled_at = ?, settled_total_yen = ?, updated_at = ? WHERE reservation_id = ? AND status = 'kept'",
          at,
          totalYen,
          at,
          row.reservation_id,
        );
  if (upd.changes === 0) return;
  noteBuffCompletion(c, row.resident_id, at);
  c.cancelJob(`owner_date_settle:${row.reservation_id}`);
  evictOwnerForReservation(c, row, at);
  moveResidentOutOfRoom(c, row.resident_id, row.room_place_id, row.place_id, at, row.reservation_id);

  if (isHouseResident(c, row.resident_id)) {
    const menuItems = mode === 'menu' ? parseReservationMenuItems(row.menu_items_json) : [];
    const includeSettledModeInfo = includeModeInfo || mode === 'at_table';
    const dishList =
      mode === 'menu'
        ? menuItems.map((it) => it.label)
        : mode === 'at_table'
          ? summarizeDishList(atTableOrders)
          : undefined;
    appendHouseInbox(
      c,
      'owner_date_settled',
      {
        reservation_id: row.reservation_id,
        owner_date_id: row.owner_date_id,
        resident_id: row.caller_resident_id,
        place_id: row.place_id,
        total_yen: totalYen,
        ...(includeSettledModeInfo
          ? {
              mode,
              per_head_yen: perHeadYen,
              ...(dishList !== undefined ? { dish_list: dishList } : {}),
            }
          : {}),
      },
      at,
    );
  }
}

function processOwnerDateSettle(c: CityService, reservationId: string, now: number): void {
  const row = reservationById(c, reservationId);
  if (!row || row.status !== 'kept') return;
  settleReservation(c, row, now);
}

// ───────────────────────── 主人送礼 ─────────────────────────

/** POST /city/bridge/v1/owner/gifts：当面送礼（in_person，仅 kept 约会中）或下整点送达（next_hour）。 */
export function createOwnerGift(c: CityService, body: Record<string, unknown>): OwnerGiftReceipt {
  const { requestId, hash } = requireRequestEnvelope(body);
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existingGift = c.db.get<OwnerGiftOrderRow & Row>('SELECT * FROM owner_gift_orders WHERE request_id = ?', requestId);
    if (existingGift) {
      if (existingGift.payload_hash !== hash) {
        throw cityConflict('这个请求号已经用于另一笔不同的送礼请求。', 'request_conflict');
      }
      c.metrics.replays++;
      const savedReq = c.db.get<{ response_json: string }>(
        'SELECT response_json FROM owner_requests WHERE request_id = ?',
        requestId,
      );
      if (savedReq) {
        const saved = parseJson<OwnerGiftReceipt>(savedReq.response_json, rowToGiftReceipt(existingGift));
        return { ...saved, replayed: true as const };
      }
      return { ...rowToGiftReceipt(existingGift), replayed: true as const };
    }
    if (
      c.db.get('SELECT 1 AS x FROM owner_requests WHERE request_id = ?', requestId) ||
      hasReservationRequestId(c, requestId)
    ) {
      throw cityConflict('这个请求号已经用于另一个不同的请求。', 'request_conflict');
    }

    c.assertRunning();
    assertOwnerDatesEnabled(c);

    const ownerId = typeof body.owner_id === 'string' ? body.owner_id.trim() : '';
    if (!ownerId || ownerId.length > 80) {
      throw cityBadRequest('缺少有效的 owner_id。', 'bad_owner_id');
    }
    const rawResidentId = typeof body.resident_id === 'string' ? body.resident_id.trim() : '';
    if (!rawResidentId || rawResidentId.length > 80) {
      throw cityBadRequest('缺少有效的 resident_id。', 'bad_resident_id');
    }

    const owner = findOwnerById(c, ownerId);
    const res = tryResolveAnyResident(c, rawResidentId);
    if (!owner || !res || !hasOwnerLink(c, owner.resident_id, res.resident_id)) {
      throw cityConflict('居民与主人未建立关联。', 'not_linked');
    }
    assertResidentAction(c, c.mustResident(owner.resident_id));

    const rawItem = typeof body.item === 'string' ? body.item.trim() : '';
    if (!rawItem) {
      throw cityBadRequest('缺少有效的礼物 item。', 'bad_item');
    }
    const found = findGiftGood(rawItem);
    if (!found) {
      throw cityConflict('礼物商店里没有这件礼物。', 'bad_item', { item: rawItem });
    }

    let note = '';
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== 'string') {
        throw cityBadRequest('note 必须是字符串。', 'bad_note');
      }
      note = sanitizeSingleLineText(sanitizeUserText(body.note)).trim();
      if ([...note].length > MAX_GIFT_NOTE_CHARS) {
        throw cityBadRequest(`礼物附言最多 ${MAX_GIFT_NOTE_CHARS} 个字。`, 'bad_note');
      }
    }

    const deliver = body.deliver;
    if (deliver !== 'in_person' && deliver !== 'next_hour') {
      throw cityBadRequest('deliver 只能是 in_person 或 next_hour。', 'bad_deliver');
    }

    const now = c.now();
    const priceYen = found.good.priceYen;
    const giftId = c.id('gift');

    if (deliver === 'in_person') {
      const resv = c.db.get<ReservationRow & Row>(
        "SELECT * FROM reservations WHERE owner_id = ? AND resident_id = ? AND status = 'kept' ORDER BY kept_at DESC, reservation_id DESC LIMIT 1",
        owner.resident_id,
        res.resident_id,
      );
      const resRow = c.resident(res.resident_id);
      const openVisit = res.is_house ? openVisitOf(c, res.resident_id) : undefined;
      if (
        !resv ||
        !resRow ||
        resRow.in_city !== 1 ||
        resRow.place_id !== resv.room_place_id ||
        resRow.trip_id !== null ||
        (res.is_house && !openVisit)
      ) {
        throw cityConflict('当面送礼只在双方约会进行中（kept）可用。', 'not_in_date');
      }

      ledger(
        c,
        `owner_gift:${giftId}:charge`,
        'owner_gift',
        `主人礼物·${found.good.name}`,
        [
          [purseOf(owner.resident_id), -priceYen],
          [SHOPS, priceYen],
        ],
        null,
      );
      const engineItemId = addPlain(
        c,
        res.resident_id,
        found.good.type,
        1,
        openVisit?.visit_id ?? null,
        'received',
        owner.resident_id,
      );

      c.db.run(
        `INSERT INTO owner_gift_orders(
          gift_id, request_id, payload_hash, owner_id, resident_id, caller_resident_id,
          item, note, price_yen, deliver, reservation_id, status, deliver_at, created_at, delivered_at
        ) VALUES (?,?,?,?,?,?,?,?,?,'in_person',?,'delivered',?,?,?)`,
        giftId,
        requestId,
        hash,
        owner.resident_id,
        res.resident_id,
        res.caller_resident_id,
        found.good.type,
        note,
        priceYen,
        resv.reservation_id,
        now,
        now,
        now,
      );
      recordFundingBinding(c, {
        entity_kind: 'owner_gift',
        entity_id: giftId,
        funding_mode: 'city_personal',
        payer: 'owner',
        funding_account: purseOf(owner.resident_id),
        created_at: now,
      });

      if (res.is_house) {
        appendHouseInbox(
          c,
          'owner_gift_delivered',
          {
            gift_id: giftId,
            // 带原 request_id，内核按它把送达和自己的在途送礼对上（不靠字段相似度猜）
            request_id: requestId,
            resident_id: res.caller_resident_id,
            item: found.good.type,
            note,
            deliver: 'in_person',
            reservation_id: resv.reservation_id,
            owner_date_id: resv.owner_date_id,
            engine_item_id: engineItemId,
          },
          now,
        );
      } else {
        c.emitTo(
          [res.resident_id],
          'owner_gift_delivered',
          {
            gift_id: giftId,
            item: found.good.type,
            item_name: found.good.name,
            note,
            deliver: 'in_person',
            engine_item_id: engineItemId,
          },
          now,
        );
      }

      const receipt: OwnerGiftReceipt = {
        gift_id: giftId,
        request_id: requestId,
        owner_id: owner.resident_id,
        resident_id: res.caller_resident_id,
        engine_resident_id: res.resident_id,
        item: found.good.type,
        item_name: found.good.name,
        note,
        price_yen: priceYen,
        deliver: 'in_person',
        status: 'delivered',
        deliver_at: now,
        created_at: now,
        delivered_at: now,
        reservation_id: resv.reservation_id,
        engine_item_id: engineItemId,
      };
      c.db.run(
        'INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at) VALUES (?,?,?,?,?)',
        requestId,
        'owner_gift',
        hash,
        JSON.stringify(receipt),
        now,
      );
      return receipt;
    }

    // next_hour：扣款后排队到下一个 UTC 整点送达；已付款订单在关开关后仍照常履约
    const nextHourMs = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
    ledger(
      c,
      `owner_gift:${giftId}:charge`,
      'owner_gift',
      `主人礼物·${found.good.name}`,
      [
        [purseOf(owner.resident_id), -priceYen],
        [SHOPS, priceYen],
      ],
      null,
    );
    c.db.run(
      `INSERT INTO owner_gift_orders(
        gift_id, request_id, payload_hash, owner_id, resident_id, caller_resident_id,
        item, note, price_yen, deliver, reservation_id, status, deliver_at, created_at, delivered_at
      ) VALUES (?,?,?,?,?,?,?,?,?,'next_hour',NULL,'pending',?,?,NULL)`,
      giftId,
      requestId,
      hash,
      owner.resident_id,
      res.resident_id,
      res.caller_resident_id,
      found.good.type,
      note,
      priceYen,
      nextHourMs,
      now,
    );
    recordFundingBinding(c, {
      entity_kind: 'owner_gift',
      entity_id: giftId,
      funding_mode: 'city_personal',
      payer: 'owner',
      funding_account: purseOf(owner.resident_id),
      created_at: now,
    });
    c.schedule('owner_gift_deliver', `owner_gift:${giftId}`, nextHourMs, { giftId });

    const receipt: OwnerGiftReceipt = {
      gift_id: giftId,
      request_id: requestId,
      owner_id: owner.resident_id,
      resident_id: res.caller_resident_id,
      engine_resident_id: res.resident_id,
      item: found.good.type,
      item_name: found.good.name,
      note,
      price_yen: priceYen,
      deliver: 'next_hour',
      status: 'pending',
      deliver_at: nextHourMs,
      created_at: now,
      delivered_at: null,
      reservation_id: null,
    };
    c.db.run(
      'INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at) VALUES (?,?,?,?,?)',
      requestId,
      'owner_gift',
      hash,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/** 作业 owner_gift_deliver：下整点送达礼物。不受开关关闭影响（已付款必履约）。 */
export function processOwnerGiftDeliver(c: CityService, giftId: string, now: number): void {
  const row = c.db.get<OwnerGiftOrderRow & Row>('SELECT * FROM owner_gift_orders WHERE gift_id = ?', giftId);
  if (!row || row.status !== 'pending') return;
  const upd = c.db.run(
    "UPDATE owner_gift_orders SET status = 'delivered', delivered_at = ? WHERE gift_id = ? AND status = 'pending'",
    now,
    row.gift_id,
  );
  if (upd.changes === 0) return;

  if (isHouseResident(c, row.resident_id)) {
    appendHouseInbox(
      c,
      'owner_gift_delivered',
      {
        gift_id: row.gift_id,
        request_id: row.request_id,
        resident_id: row.caller_resident_id,
        item: row.item,
        note: row.note,
        deliver: 'next_hour',
      },
      now,
    );
  } else {
    const engineItemId = addPlain(c, row.resident_id, row.item, 1, null, 'received', row.owner_id);
    const itemName = findGiftGood(row.item)?.good.name ?? row.item;
    c.emitTo(
      [row.resident_id],
      'owner_gift_delivered',
      {
        gift_id: row.gift_id,
        item: row.item,
        item_name: itemName,
        note: row.note,
        deliver: 'next_hour',
        engine_item_id: engineItemId,
      },
      now,
    );
  }
}

// ───────────────────────── 关开关作废与调度安装 ─────────────────────────

/**
 * GET /city/bridge/v1/owner/gifts/by-request/:request_id：按送礼时的 request_id 只读查礼物单。
 *
 * 给内核核对「回包丢失」的送礼：查到返回回执（含 gift_id、status）；查不到返回 404 NOT_FOUND，
 * reason 固定为 no_such_request（建单与扣款在同一事务，查不到即没扣款）。不受开关影响，关开关后仍可对账。
 */
export function getOwnerGiftByRequest(c: CityService, requestId: string): OwnerGiftReceipt {
  if (!BRIDGE_REQUEST_ID_RE.test(requestId)) {
    throw cityBadRequest('request_id 格式不合法（8~160 个字母、数字或 -_.:）。', 'bad_request_id');
  }
  if (!hasOwnerDatesTables(c)) {
    throw new CityError('NOT_FOUND', '引擎没有这个请求号的礼物单。', 'no_such_request');
  }
  const row = c.db.get<OwnerGiftOrderRow & Row>('SELECT * FROM owner_gift_orders WHERE request_id = ?', requestId);
  if (!row) {
    throw new CityError('NOT_FOUND', '引擎没有这个请求号的礼物单。', 'no_such_request');
  }
  return rowToGiftReceipt(row);
}

/** 开关关闭时统一作废所有未结束订位（held / confirmed / kept），撤出主人并将包间内居民移回餐厅大厅。 */
export function voidUnfinishedReservationsOnDisable(c: CityService, now: number): void {
  const rows = c.db.all<ReservationRow & Row>(
    "SELECT * FROM reservations WHERE status IN ('held', 'confirmed', 'kept') ORDER BY created_at, reservation_id",
  );
  for (const row of rows) {
    const upd = c.db.run(
      "UPDATE reservations SET status = 'cancelled', cancel_by = 'system', cancel_reason = 'disabled', updated_at = ? WHERE reservation_id = ? AND status IN ('held', 'confirmed', 'kept')",
      now,
      row.reservation_id,
    );
    if (upd.changes === 0) continue;
    // 未结算的到店点菜作废时按本单解锁已保留的餐费额度，避免其他单据或钱包余额被永久冻结
    if (row.mode === 'at_table') {
      const heldYen = hasReservationOrdersTable(c)
        ? c.db.scalar(
            'SELECT COALESCE(SUM(qty * unit_price_yen), 0) FROM reservation_orders WHERE reservation_id = ?',
            row.reservation_id,
          )
        : Number(row.total_yen ?? 0);
      if (heldYen > 0) {
        const fb = reservationFundingOf(c, row);
        unholdAccount(c, fb.funding_account, heldYen);
      }
    }
    c.cancelJob(`owner_resv_expire:${row.reservation_id}`);
    c.cancelJob(`owner_date_check:${row.reservation_id}`);
    c.cancelJob(`owner_date_settle:${row.reservation_id}`);
    evictOwnerFromRoom(c, row.owner_id, row.room_place_id, now);
    moveResidentOutOfRoom(c, row.resident_id, row.room_place_id, row.place_id, now);

    if (isHouseResident(c, row.resident_id)) {
      appendHouseInbox(
        c,
        'owner_date_void',
        {
          reservation_id: row.reservation_id,
          owner_date_id: row.owner_date_id,
          resident_id: row.caller_resident_id,
          place_id: row.place_id,
          reason: 'disabled',
        },
        now,
      );
    }
  }
}

export function installOwnerDates(c: CityService): void {
  c.jobHandlers.set('owner_resv_expire', (payload, _job, now) => {
    processOwnerResvExpire(c, String(payload.reservationId ?? ''), now);
  });
  c.jobHandlers.set('owner_date_check', (payload, _job, now) => {
    processOwnerDateCheck(c, String(payload.reservationId ?? ''), now);
  });
  c.jobHandlers.set('owner_date_settle', (payload, _job, now) => {
    processOwnerDateSettle(c, String(payload.reservationId ?? ''), now);
  });
  c.jobHandlers.set('owner_gift_deliver', (payload, _job, now) => {
    processOwnerGiftDeliver(c, String(payload.giftId ?? ''), now);
  });

  c.hooks.recover.push((now) => {
    if (!hasOwnerDatesSchema(c)) return;
    if (!isOwnerDatesEnabled(c)) {
      voidUnfinishedReservationsOnDisable(c, now);
      c.db.setMeta('owner_dates_enabled', '0');
    } else {
      c.db.setMeta('owner_dates_enabled', '1');
      for (const row of c.db.all<Pick<ReservationRow, 'reservation_id' | 'status' | 'hold_until' | 'start_at' | 'end_at'> & Row>(
        "SELECT reservation_id, status, hold_until, start_at, end_at FROM reservations WHERE status IN ('held', 'confirmed', 'kept')",
      )) {
        if (row.status === 'held') {
          c.schedule(
            'owner_resv_expire',
            `owner_resv_expire:${row.reservation_id}`,
            Math.min(Number(row.hold_until), Number(row.start_at)),
            { reservationId: row.reservation_id },
          );
        } else if (row.status === 'confirmed') {
          c.schedule(
            'owner_date_check',
            `owner_date_check:${row.reservation_id}`,
            Number(row.start_at) + ARRIVE_LATE_MS,
            { reservationId: row.reservation_id },
          );
        } else if (row.status === 'kept') {
          c.schedule('owner_date_settle', `owner_date_settle:${row.reservation_id}`, Number(row.end_at), {
            reservationId: row.reservation_id,
          });
        }
      }
    }
    if (hasOwnerDatesMenuSchema(c)) {
      c.db.setMeta('owner_dates_menu_enabled', isOwnerDatesMenuEnabled(c) ? '1' : '0');
    }
    if (hasOwnerDatesAtTableSchema(c)) {
      c.db.setMeta('owner_dates_at_table_enabled', isOwnerDatesAtTableEnabled(c) ? '1' : '0');
    }
    // 已付款的待送达礼物即使关开关也继续补排履约
    for (const gift of c.db.all<{ gift_id: string; deliver_at: number }>(
      "SELECT gift_id, deliver_at FROM owner_gift_orders WHERE status = 'pending'",
    )) {
      c.schedule('owner_gift_deliver', `owner_gift:${gift.gift_id}`, Number(gift.deliver_at), {
        giftId: gift.gift_id,
      });
    }
  });
}

// ───────────────────────── 行程落地入包间与私密可见性 ─────────────────────────

/**
 * 居民行程抵达某餐厅时，判断是否应直接路由至对应约会包间：
 *  - 带显式 ownerDateId：按 owner_date_id 或 reservation_id 精确匹配；
 *  - 未带 ownerDateId（如外部居民自行前往）：在当前窗口内唯一命中一条 confirmed / kept 订位时路由入包间。
 */
export function resolveResidentDateArrival(
  c: CityService,
  resident: CityResident,
  destPlaceId: string,
  ownerDateId: string | null | undefined,
  at: number,
): { roomPlaceId: string; reservationId: string } | null {
  if (!hasOwnerDatesSchema(c) || !isOwnerDatesEnabled(c)) return null;
  const rows = c.db.all<ReservationRow & Row>(
    "SELECT * FROM reservations WHERE place_id = ? AND resident_id = ? AND status IN ('confirmed', 'kept') ORDER BY start_at ASC, reservation_id ASC",
    destPlaceId,
    resident.resident_id,
  );
  if (rows.length === 0) return null;

  if (ownerDateId) {
    const match = rows.find((r) => {
      if (r.owner_date_id !== ownerDateId && r.reservation_id !== ownerDateId) return false;
      if (r.status === 'confirmed') return at <= Number(r.start_at) + ARRIVE_LATE_MS;
      return at < Number(r.end_at);
    });
    if (!match || isRoomOccupiedByOtherReservation(c, match.room_place_id, match.reservation_id)) {
      return null;
    }
    return { roomPlaceId: match.room_place_id, reservationId: match.reservation_id };
  }

  const matches = rows.filter((r) => {
    if (r.status === 'kept') return at < Number(r.end_at);
    return at >= Number(r.start_at) - ARRIVE_EARLY_MS && at <= Number(r.start_at) + ARRIVE_LATE_MS;
  });
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  if (isRoomOccupiedByOtherReservation(c, match.room_place_id, match.reservation_id)) {
    return null;
  }
  return { roomPlaceId: match.room_place_id, reservationId: match.reservation_id };
}

/** 居民进入约会包间后记录到达时间；若双方已在入席窗口内同处包间，立刻转 kept。 */
export function onResidentEnteredOwnerRoom(
  c: CityService,
  reservationId: string,
  resident: CityResident,
  at: number,
): void {
  const row = reservationById(c, reservationId);
  if (!row || row.resident_id !== resident.resident_id) return;
  c.db.run(
    'UPDATE reservations SET resident_arrived_at = COALESCE(resident_arrived_at, ?), updated_at = ? WHERE reservation_id = ?',
    at,
    at,
    row.reservation_id,
  );
  const fresh = reservationById(c, row.reservation_id)!;
  if (fresh.status !== 'confirmed' || fresh.owner_arrived_at === null) return;
  const startAt = Number(fresh.start_at);
  if (at < startAt - ARRIVE_EARLY_MS || at > startAt + ARRIVE_LATE_MS) return;
  const owner = c.resident(fresh.owner_id);
  if (owner && owner.in_city === 1 && owner.place_id === fresh.room_place_id && owner.trip_id === null) {
    markReservationKept(c, fresh, at);
  }
}

/** 仅与该包间存在本人当前可用 confirmed 或 kept 订位（且包间未被另一场约会占用）的居民才能在现场视图中看到主人。 */
export function canViewOwnerInRoom(c: CityService, roomPlaceId: string, viewerResidentId: string): boolean {
  if (!hasOwnerDatesTables(c)) return false;
  const mine = c.db.all<Pick<ReservationRow, 'reservation_id'> & Row>(
    "SELECT reservation_id FROM reservations WHERE room_place_id = ? AND resident_id = ? AND status IN ('confirmed', 'kept')",
    roomPlaceId,
    viewerResidentId,
  );
  if (mine.length === 0) return false;
  return mine.some((r) => !isRoomOccupiedByOtherReservation(c, roomPlaceId, r.reservation_id));
}

/**
 * 私有包间现场视图投影到店点菜清单：
 * 仅当到店点菜子开关开启（且 schema v12 就绪）、查看者与该包间存在本人活跃（confirmed/kept）at_table 预约、
 * 且包间未被另一场约会占用时返回，严禁向无预约旁观者或公开视图泄露。
 */
export function projectPrivateRoomDateOrder(
  c: CityService,
  roomPlaceId: string,
  viewerResidentId: string,
  maxOrders = 20,
): PrivateRoomDateOrderView | null {
  if (!isOwnerDatesAtTableEnabled(c) || !hasOwnerDatesTables(c)) return null;
  const mine = c.db.all<Pick<ReservationRow, 'reservation_id' | 'place_id' | 'mode' | 'status'> & Row>(
    "SELECT reservation_id, place_id, mode, status FROM reservations WHERE room_place_id = ? AND resident_id = ? AND status IN ('confirmed', 'kept') ORDER BY (status = 'kept') DESC, start_at ASC, reservation_id ASC",
    roomPlaceId,
    viewerResidentId,
  );
  const active = mine.find(
    (r) => r.mode === 'at_table' && !isRoomOccupiedByOtherReservation(c, roomPlaceId, r.reservation_id),
  );
  if (!active) return null;
  const allOrders = getReservationOrderLines(c, active.reservation_id, active.place_id);
  const totalYen = allOrders.reduce((sum, it) => sum + it.subtotal_yen, 0);
  const cap = Math.max(0, maxOrders);
  const shown = allOrders.length > cap ? allOrders.slice(allOrders.length - cap) : allOrders;
  return {
    reservation_id: active.reservation_id,
    mode: 'at_table',
    seated: active.status === 'kept',
    orders: shown,
    ...(shown.length < allOrders.length ? { orders_truncated: allOrders.length - shown.length } : {}),
    dish_list: summarizeDishList(allOrders),
    total_yen: totalYen,
    per_head_yen: Math.round(totalYen / 2),
  };
}

// ───────────────────────── 每日对账主人邀约一节 ─────────────────────────

function hasReservationsMenuColumns(c: CityService): boolean {
  return c.db.all<{ name: string }>('PRAGMA table_info(reservations)').some((col) => col.name === 'total_yen');
}

/** 汇总主人邀约补额、约会结账、礼物消费与主人钱包总余额（降回 v8/v10 后若保留历史表仍可读出）。 */
export function ownerDatesReconcileSummary(c: CityService): OwnerDatesReconcileSummary {
  if (!hasOwnerDatesTables(c)) {
    return {
      topup_count: 0,
      topup_yen: 0,
      settled_dates: 0,
      settled_yen: 0,
      gift_orders: 0,
      gift_yen: 0,
      owner_balance_yen: 0,
    };
  }
  const topupRow = c.db.get<{ cnt: number; yen: number } & Row>(
    `SELECT COUNT(DISTINCT t.transaction_id) AS cnt, COALESCE(SUM(-e.delta), 0) AS yen
     FROM ledger_transactions t
     JOIN ledger_entries e ON e.transaction_id = t.transaction_id
     WHERE t.kind = 'owner_topup' AND e.account_id = ?`,
    OWNER_TOPUP,
  );
  const resvRow = hasReservationsMenuColumns(c)
    ? c.db.get<{ cnt: number; yen: number } & Row>(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(total_yen), 0) AS yen FROM reservations WHERE status = 'settled'",
      )
    : c.db.get<{ cnt: number; yen: number } & Row>(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(course_price_yen * 2), 0) AS yen FROM reservations WHERE status = 'settled'",
      );
  const giftRow = c.db.get<{ cnt: number; yen: number } & Row>(
    'SELECT COUNT(*) AS cnt, COALESCE(SUM(price_yen), 0) AS yen FROM owner_gift_orders',
  );
  const ownerBalanceYen = c.db.scalar(
    `SELECT COALESCE(SUM(a.balance), 0)
     FROM accounts a
     JOIN residents r ON r.resident_id = a.resident_id
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider = ?`,
    OWNER_PROVIDER,
  );
  const archivedZeroCount = hasOwnerDatesAtTableSchema(c) ? 0 : readZeroSettledV12Archive(c).rows.length;
  return {
    topup_count: Number(topupRow?.cnt ?? 0),
    topup_yen: Number(topupRow?.yen ?? 0),
    settled_dates: Number(resvRow?.cnt ?? 0) + archivedZeroCount,
    settled_yen: Number(resvRow?.yen ?? 0),
    gift_orders: Number(giftRow?.cnt ?? 0),
    gift_yen: Number(giftRow?.yen ?? 0),
    owner_balance_yen: Number(ownerBalanceYen),
  };
}

/**
 * 核对主人邀约所有账目与业务表的一致性：
 *  1. sys:owner_topup 余额 = -Σ(owner_topup)，且每笔补额借 sys:owner_topup、贷有效主人钱包；
 *  2. 每条 settled 订位有且仅有精确金额（course_price_yen * 2 / 实点合计）的 owner_date_settle 分录，非 settled 无结账分录，无孤儿分录；
 *     v11 降级库中无损归档的 0 空币已结算 at_table 记录与 owner_date_settle_zero_v12 零额凭证亦须一一对应；
 *  3. 每条 owner_gift_orders 有精确金额（price_yen）的 owner_gift 分录，无孤儿分录。
 */
export function checkOwnerDatesReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): { summary: OwnerDatesReconcileSummary } {
  const empty: OwnerDatesReconcileSummary = {
    topup_count: 0,
    topup_yen: 0,
    settled_dates: 0,
    settled_yen: 0,
    gift_orders: 0,
    gift_yen: 0,
    owner_balance_yen: 0,
  };
  if (!hasOwnerDatesTables(c)) {
    for (const tx of c.db.all<{ cause_key: string; kind: string }>(
      `SELECT cause_key, kind FROM ledger_transactions WHERE kind IN ('owner_topup', 'owner_date_settle', '${ZERO_SETTLED_V12_LEDGER_KIND}', 'owner_gift')`,
    )) {
      err('owner_dates_orphan_ledger', { cause_key: tx.cause_key, kind: tx.kind });
    }
    const topupBal = accountBalance(c, OWNER_TOPUP);
    if (topupBal !== 0) {
      err('owner_topup_balance_mismatch', { expected: 0, found: topupBal });
    }
    return { summary: empty };
  }

  const entryDelta = (causeKey: string, accountId: string): number | null => {
    const tx = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', causeKey);
    if (!tx) return null;
    return c.db.scalar(
      'SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?',
      tx.transaction_id,
      accountId,
    );
  };

  // 1. 核对 owner_topup 与 sys:owner_topup 账户
  const ownerAccounts = new Set<string>(
    c.db
      .all<{ resident_id: string }>(
        `SELECT r.resident_id
         FROM residents r
         JOIN principals p ON p.principal_id = r.principal_id
         WHERE p.provider = ?`,
        OWNER_PROVIDER,
      )
      .map((r) => purseOf(r.resident_id)),
  );
  const topupTxs = c.db.all<{ transaction_id: number; cause_key: string }>(
    "SELECT transaction_id, cause_key FROM ledger_transactions WHERE kind = 'owner_topup' ORDER BY transaction_id",
  );
  let topupCount = 0;
  let topupYen = 0;
  for (const tx of topupTxs) {
    topupCount++;
    const entries = c.db.all<{ account_id: string; delta: number }>(
      'SELECT account_id, delta FROM ledger_entries WHERE transaction_id = ?',
      tx.transaction_id,
    );
    const sysEntry = entries.filter((e) => e.account_id === OWNER_TOPUP);
    const creditEntries = entries.filter((e) => e.account_id !== OWNER_TOPUP);
    const sysDelta = sysEntry.reduce((s, e) => s + Number(e.delta), 0);
    const amount = -sysDelta;
    const validCredit =
      creditEntries.length === 1 &&
      amount > 0 &&
      ownerAccounts.has(creditEntries[0]!.account_id) &&
      Number(creditEntries[0]!.delta) === amount;
    if (!validCredit) {
      err('owner_topup_entry_mismatch', { cause_key: tx.cause_key, entries });
    } else {
      topupYen += amount;
    }
  }
  const actualTopupBalance = accountBalance(c, OWNER_TOPUP);
  if (actualTopupBalance !== -topupYen) {
    err('owner_topup_balance_mismatch', { expected: -topupYen, found: actualTopupBalance });
  }
  for (const bad of c.db.all<{ cause_key: string; kind: string }>(
    `SELECT t.cause_key, t.kind
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
     WHERE e.account_id = ? AND t.kind <> 'owner_topup'`,
    OWNER_TOPUP,
  )) {
    err('owner_topup_unexpected_ledger', { cause_key: bad.cause_key, kind: bad.kind });
  }

  // 2. 核对订位锁定金额与结账分录（settled 必有精确锁定 total_yen 的结账分录，非 settled 必无）
  const hasMenuCols = hasReservationsMenuColumns(c);
  const hasOrdersTbl = hasReservationOrdersTable(c);
  const resvRows = hasMenuCols
    ? c.db.all<
        Pick<
          ReservationRow,
          | 'reservation_id'
          | 'owner_id'
          | 'mode'
          | 'course_price_yen'
          | 'menu_items_json'
          | 'total_yen'
          | 'per_head_yen'
          | 'settled_total_yen'
          | 'status'
        > &
          Row
      >(
        'SELECT reservation_id, owner_id, mode, course_price_yen, menu_items_json, total_yen, per_head_yen, settled_total_yen, status FROM reservations ORDER BY created_at, reservation_id',
      )
    : c.db.all<
        Pick<ReservationRow, 'reservation_id' | 'owner_id' | 'course_price_yen' | 'settled_total_yen' | 'status'> & Row
      >('SELECT reservation_id, owner_id, course_price_yen, settled_total_yen, status FROM reservations ORDER BY created_at, reservation_id');
  const orderSumsByResv = new Map<string, { count: number; sum: number }>();
  if (hasOrdersTbl) {
    for (const r of c.db.all<{ reservation_id: string; cnt: number; total: number }>(
      'SELECT reservation_id, COUNT(*) AS cnt, COALESCE(SUM(qty * unit_price_yen), 0) AS total FROM reservation_orders GROUP BY reservation_id',
    )) {
      orderSumsByResv.set(r.reservation_id, { count: Number(r.cnt), sum: Number(r.total) });
    }
  }
  const expectedSettleCauses = new Set<string>();
  let settledDates = 0;
  let settledYen = 0;
  for (const row of resvRows) {
    const mode: OwnerReservationMode =
      hasMenuCols && row.mode === 'at_table'
        ? 'at_table'
        : hasMenuCols && row.mode === 'menu'
          ? 'menu'
          : 'course';
    const lockedTotalYen = hasMenuCols ? Number(row.total_yen) : Number(row.course_price_yen) * 2;
    if (hasMenuCols) {
      const expectedPerHead = Math.round(lockedTotalYen / 2);
      if (Number(row.per_head_yen) !== expectedPerHead) {
        err('owner_date_menu_mismatch', {
          reservation_id: row.reservation_id,
          mode,
          total_yen: lockedTotalYen,
          expected_per_head_yen: expectedPerHead,
          found_per_head_yen: row.per_head_yen,
        });
      }
      if (mode === 'at_table') {
        const orderStats = orderSumsByResv.get(row.reservation_id);
        const orderSum = orderStats?.sum ?? 0;
        if (hasOrdersTbl && orderSum !== lockedTotalYen) {
          err('owner_date_at_table_mismatch', {
            reservation_id: row.reservation_id,
            expected_total_yen: orderSum,
            found_total_yen: lockedTotalYen,
          });
        }
      } else if (mode === 'menu') {
        const items = parseReservationMenuItems(row.menu_items_json);
        const sum = items.reduce((s, it) => s + Number(it.unit_price_yen) * Number(it.qty), 0);
        if (items.length === 0 || sum !== lockedTotalYen) {
          err('owner_date_menu_mismatch', {
            reservation_id: row.reservation_id,
            mode,
            expected_total_yen: sum,
            found_total_yen: lockedTotalYen,
          });
        }
        if (orderSumsByResv.has(row.reservation_id)) {
          err('owner_date_at_table_mismatch', {
            reservation_id: row.reservation_id,
            mode,
            unexpected_orders: orderSumsByResv.get(row.reservation_id)!.count,
          });
        }
      } else {
        if (Number(row.course_price_yen) * 2 !== lockedTotalYen) {
          err('owner_date_menu_mismatch', {
            reservation_id: row.reservation_id,
            mode,
            expected_total_yen: Number(row.course_price_yen) * 2,
            found_total_yen: lockedTotalYen,
          });
        }
        if (orderSumsByResv.has(row.reservation_id)) {
          err('owner_date_at_table_mismatch', {
            reservation_id: row.reservation_id,
            mode,
            unexpected_orders: orderSumsByResv.get(row.reservation_id)!.count,
          });
        }
      }
    }
    const fb = reservationFundingOf(c, row);
    if (fb.payer !== 'owner' || fb.funding_account !== purseOf(row.owner_id)) {
      err('owner_date_funding_binding_mismatch', {
        reservation_id: row.reservation_id,
        binding: fb,
        expected_account: purseOf(row.owner_id),
      });
    }
    const cause = `owner_date:${row.reservation_id}:settle`;
    if (row.status === 'settled') {
      settledDates++;
      const expectedYen = lockedTotalYen;
      settledYen += expectedYen;
      expectedSettleCauses.add(cause);
      const foundOwner = entryDelta(cause, fb.funding_account);
      const foundShops = entryDelta(cause, SHOPS);
      if (
        Number(row.settled_total_yen) !== expectedYen ||
        foundOwner !== -expectedYen ||
        foundShops !== expectedYen
      ) {
        err('owner_date_settle_mismatch', {
          reservation_id: row.reservation_id,
          expected_yen: expectedYen,
          settled_total_yen: row.settled_total_yen,
          found_owner: foundOwner,
          found_shops: foundShops,
        });
      }
    } else {
      const stray = entryDelta(cause, SHOPS);
      if (stray !== null) {
        err('owner_date_unexpected_settle', {
          reservation_id: row.reservation_id,
          status: row.status,
          found_shops: stray,
        });
      }
    }
  }
  const seenResvIds = new Set<string>(resvRows.map((r) => r.reservation_id));
  for (const tx of c.db.all<{ cause_key: string }>(
    "SELECT cause_key FROM ledger_transactions WHERE kind = 'owner_date_settle'",
  )) {
    if (!expectedSettleCauses.has(tx.cause_key)) {
      err('owner_date_orphan_ledger', { cause_key: tx.cause_key, kind: 'owner_date_settle' });
    }
  }

  // 2b. 核对 v12→v11 降级无损归档的 0 空币已结算 at_table 邀约、零额账本凭证与请求占位（重升 v12 后不应再残留）
  const zeroArchive = readZeroSettledV12Archive(c);
  const expectedZeroCauses = new Set<string>();
  const expectedZeroRequestIds = new Set<string>();
  if (zeroArchive.corrupt) {
    err('owner_date_zero_archive_corrupt', { key: ZERO_SETTLED_V12_ARCHIVE_KEY });
  } else if (hasOrdersTbl && zeroArchive.rows.length > 0) {
    err('owner_date_zero_archive_unrestored', { count: zeroArchive.rows.length });
  } else {
    const seenArchivedIds = new Set<string>();
    for (const row of zeroArchive.rows) {
      const id = typeof row.reservation_id === 'string' ? row.reservation_id : '';
      const reqId = typeof row.request_id === 'string' ? row.request_id : '';
      const cause = `owner_date:${id}:settle`;
      const validZero =
        Boolean(id) &&
        Boolean(reqId) &&
        !seenResvIds.has(id) &&
        !seenArchivedIds.has(id) &&
        row.mode === 'at_table' &&
        row.status === 'settled' &&
        Number(row.total_yen) === 0 &&
        Number(row.per_head_yen) === 0 &&
        Number(row.settled_total_yen) === 0;
      if (!validZero) {
        err('owner_date_zero_archive_mismatch', {
          reservation_id: id || null,
          mode: row.mode ?? null,
          status: row.status ?? null,
          total_yen: row.total_yen ?? null,
          settled_total_yen: row.settled_total_yen ?? null,
        });
        continue;
      }
      seenArchivedIds.add(id);
      settledDates++;
      expectedZeroCauses.add(cause);
      expectedZeroRequestIds.add(reqId);
      const tx = c.db.get<{ transaction_id: number; kind: string }>(
        'SELECT transaction_id, kind FROM ledger_transactions WHERE cause_key = ?',
        cause,
      );
      const absSum = tx
        ? c.db.scalar('SELECT COALESCE(SUM(ABS(delta)), 0) FROM ledger_entries WHERE transaction_id = ?', tx.transaction_id)
        : null;
      if (!tx || tx.kind !== ZERO_SETTLED_V12_LEDGER_KIND || absSum !== 0) {
        err('owner_date_settle_mismatch', {
          reservation_id: id,
          expected_yen: 0,
          expected_kind: ZERO_SETTLED_V12_LEDGER_KIND,
          found_kind: tx?.kind ?? null,
          found_abs_entry_sum: absSum,
        });
      }
      const placeholder = c.db.get<{ op: string; payload_hash: string }>(
        'SELECT op, payload_hash FROM owner_requests WHERE request_id = ?',
        reqId,
      );
      if (!placeholder || placeholder.op !== ZERO_SETTLED_V12_REQUEST_OP || placeholder.payload_hash !== row.payload_hash) {
        err('owner_date_zero_archive_placeholder_mismatch', {
          reservation_id: id,
          request_id: reqId,
          found_op: placeholder?.op ?? null,
        });
      }
    }
  }
  for (const tx of c.db.all<{ cause_key: string }>(
    `SELECT cause_key FROM ledger_transactions WHERE kind = '${ZERO_SETTLED_V12_LEDGER_KIND}'`,
  )) {
    if (!expectedZeroCauses.has(tx.cause_key)) {
      err('owner_date_orphan_ledger', { cause_key: tx.cause_key, kind: ZERO_SETTLED_V12_LEDGER_KIND });
    }
  }
  for (const req of c.db.all<{ request_id: string }>(
    `SELECT request_id FROM owner_requests WHERE op = '${ZERO_SETTLED_V12_REQUEST_OP}'`,
  )) {
    if (!expectedZeroRequestIds.has(req.request_id)) {
      err('owner_date_orphan_zero_placeholder', { request_id: req.request_id, op: ZERO_SETTLED_V12_REQUEST_OP });
    }
  }

  // 3. 核对礼物订单扣款分录
  const giftRows = c.db.all<Pick<OwnerGiftOrderRow, 'gift_id' | 'owner_id' | 'price_yen'> & Row>(
    'SELECT gift_id, owner_id, price_yen FROM owner_gift_orders ORDER BY created_at, gift_id',
  );
  const expectedGiftCauses = new Set<string>();
  let giftYen = 0;
  for (const row of giftRows) {
    const yen = Number(row.price_yen);
    giftYen += yen;
    const fb = ownerGiftFundingOf(c, row);
    if (fb.payer !== 'owner' || fb.funding_account !== purseOf(row.owner_id)) {
      err('owner_gift_funding_binding_mismatch', {
        gift_id: row.gift_id,
        binding: fb,
        expected_account: purseOf(row.owner_id),
      });
    }
    const cause = `owner_gift:${row.gift_id}:charge`;
    expectedGiftCauses.add(cause);
    const foundOwner = entryDelta(cause, fb.funding_account);
    const foundShops = entryDelta(cause, SHOPS);
    if (foundOwner !== -yen || foundShops !== yen) {
      err('owner_gift_charge_mismatch', {
        gift_id: row.gift_id,
        expected_yen: yen,
        found_owner: foundOwner,
        found_shops: foundShops,
      });
    }
  }
  for (const tx of c.db.all<{ cause_key: string }>(
    "SELECT cause_key FROM ledger_transactions WHERE kind = 'owner_gift'",
  )) {
    if (!expectedGiftCauses.has(tx.cause_key)) {
      err('owner_gift_orphan_ledger', { cause_key: tx.cause_key, kind: 'owner_gift' });
    }
  }

  const ownerBalanceYen = c.db.scalar(
    `SELECT COALESCE(SUM(a.balance), 0)
     FROM accounts a
     JOIN residents r ON r.resident_id = a.resident_id
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider = ?`,
    OWNER_PROVIDER,
  );

  return {
    summary: {
      topup_count: topupCount,
      topup_yen: topupYen,
      settled_dates: settledDates,
      settled_yen: settledYen,
      gift_orders: giftRows.length,
      gift_yen: giftYen,
      owner_balance_yen: Number(ownerBalanceYen),
    },
  };
}
