/**
 * 晴空都 V2.0c 外卖送餐与室友家域收件流（house_inbox）。
 *
 * 契约要点：
 *  - 一期仅服务小屋室友，全部经桥接接口 /city/bridge/v1 交互，不产生任何城市公开事件、不出现配送员、城里他人不可见；
 *  - 开关 city.takeout.enabled 默认关：关着时菜单返回空、下单返回 409 disabled，已接单仍照常送达或超时退款；
 *  - house_inbox 不受外卖开关影响（只追加、seq 自增，供 V2.0c 外卖与后续 V2.2+ 共用）；
 *  - 记账：下单成功时 bridge:ai-house -> sys:shops 记总价（菜价 + 配送费），并在 orders 表记一条（visit_id 为空）；
 *    超过 90 分钟未送达（如停机太久）改 failed、反向冲账并写 takeout_failed；
 *  - 送达任务 takeout_deliver 加入 MUST_COMPLETE_JOBS，重启后按持久化作业自动补送或超时退款，绝不丢单也不重复送。
 */
import { assertResidentAction } from './moderation.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import {
  clockMinutes,
  deliveryOpenAt,
  deliveryPlaces,
  place,
  type DeliverySpec,
  type Good,
  type Place,
} from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityBadRequest, cityConflict } from './errors.js';
import { BRIDGE, SHOPS, ensurePurse, ledger, purseOf, wallet } from './ledger.js';
import type { CityService } from './service.js';
import { BRIDGE_REQUEST_ID_RE, bridgePayloadHash } from './visits.js';
import {
  isHouseWalletFrozen,
  isHouseWalletMigrated,
  orderFundingOf,
  recordFundingBinding,
  takeoutFundingOf,
  walletProjectionOf,
  type FundingMode,
  type WalletProjection,
} from './wallet-migration.js';
import { isRaining } from './weather.js';

/** 外卖最长送达时限（90 分钟）；超过此时限未送达则改 failed 并全额冲账退款。 */
export const TAKEOUT_TIMEOUT_MS = 90 * 60_000;

export interface HouseInboxItem {
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  created_at_ms: number;
}

export interface HouseInboxResponse {
  items: HouseInboxItem[];
  next_after_seq: number;
  more: boolean;
}

export interface TakeoutMenuItem {
  sku: string;
  type: string;
  name: string;
  price_yen: number;
}

export interface TakeoutShopMenu {
  place_id: string;
  name: string;
  area: string;
  open: boolean;
  hours: { open: string; close: string }[];
  delivery_fee_yen: number;
  min_order_yen: number;
  max_items: number;
  raining: boolean;
  eta_min_minutes: number;
  eta_max_minutes: number;
  earliest_eta_ms: number | null;
  next_open_at_ms?: number | null;
  items: TakeoutMenuItem[];
}

export interface TakeoutMenuResponse {
  enabled: boolean;
  at_ms: number;
  shops: TakeoutShopMenu[];
}

export interface TakeoutOrderLine {
  sku: string;
  type: string;
  name: string;
  qty: number;
  unit_price_yen: number;
  total_yen: number;
}

export interface TakeoutOrderReceipt {
  takeout_id: string;
  request_id: string;
  status: 'pending' | 'delivered' | 'failed';
  place_id: string;
  subtotal_yen: number;
  delivery_fee_yen: number;
  total_yen: number;
  eta_ms: number;
  funding_mode?: FundingMode;
  funding_account?: string;
  wallet_projection?: WalletProjection;
  replayed?: true;
}

export interface TakeoutOrderDetail {
  takeout_id: string;
  order_id: string;
  request_id: string;
  resident_id: string;
  actor_id: string;
  payer: 'house' | 'self';
  funding_mode?: FundingMode;
  funding_account?: string;
  place_id: string;
  lines: TakeoutOrderLine[];
  subtotal_yen: number;
  delivery_fee_yen: number;
  total_yen: number;
  status: 'pending' | 'delivered' | 'failed';
  eta_ms: number;
  created_at_ms: number;
  delivered_at_ms: number | null;
  failed_at_ms: number | null;
  fail_reason: string | null;
}

export interface TakeoutReconcileSummary {
  total_orders: number;
  pending: number;
  delivered: number;
  failed: number;
  charged_yen: number;
  refunded_yen: number;
  net_yen: number;
  bridge_net_yen?: number;
  personal_net_yen?: number;
}

interface TakeoutOrderRow {
  takeout_id: string;
  order_id: string;
  request_id: string;
  payload_hash: string;
  resident_id: string;
  actor_id: string;
  caller_resident_id: string;
  payer: 'house' | 'self';
  place_id: string;
  lines_json: string;
  subtotal_yen: number;
  delivery_fee_yen: number;
  total_yen: number;
  status: 'pending' | 'delivered' | 'failed';
  eta_ms: number;
  fail_reason: string | null;
  created_at: number;
  delivered_at: number | null;
  failed_at: number | null;
}

/** 当前数据库是否包含外卖与家域收件表（含从 v8 降回 v7 后保留的休眠表，便于桥接回退版 v7 识别历史外卖账目）。 */
export function hasTakeoutTables(c: CityService): boolean {
  return (
    c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('takeout_orders', 'house_inbox')") === 2
  );
}

/** 当前数据库是否处于 schema v8 及以上（兼容测试中锁死旧 schema v6/v7 的套件）。 */
export function hasTakeoutSchema(c: CityService): boolean {
  return c.db.userVersion() >= 8;
}

/** 外卖送餐开关（默认关；来自 city.takeout.enabled，测试也可经 params.takeoutEnabled 开启）。 */
export function isTakeoutEnabled(c: CityService): boolean {
  return Boolean(c.takeoutEnabled);
}

// ───────────────────────── house_inbox（只追加，不受外卖开关影响） ─────────────────────────

/** 往 house_inbox 追加一条室友家域收件记录。应在 c.commit() 事务内调用。 */
export function appendHouseInbox(
  c: CityService,
  kind: string,
  payload: Record<string, unknown>,
  createdAt: number = c.now(),
): HouseInboxItem {
  const ts = Math.round(createdAt);
  const { lastInsertRowid } = c.db.run(
    'INSERT INTO house_inbox(kind, payload, created_at) VALUES (?,?,?)',
    kind,
    JSON.stringify(payload),
    ts,
  );
  return {
    seq: Number(lastInsertRowid),
    kind,
    payload,
    created_at_ms: ts,
  };
}

/** GET /city/bridge/v1/house-inbox?after_seq=N&limit=：按 seq 升序读取家域收件流。不受外卖开关影响。 */
export function readHouseInbox(c: CityService, afterSeq = 0, limit = 50): HouseInboxResponse {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
    throw cityBadRequest('after_seq 必须是非负整数。', 'bad_after_seq');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw cityBadRequest('limit 必须是 1 到 200 之间的整数。', 'bad_limit');
  }
  const rows = c.db.all<Row>(
    `SELECT seq, kind, payload, created_at FROM house_inbox WHERE seq > ?
     ${c.moderationSchemaReady ? `AND NOT EXISTS (SELECT 1 FROM door_notes WHERE length(body) = 0 AND note_id = json_extract(house_inbox.payload, '$.note_id'))` : ''}
     ${c.inboxSchemaReady ? `AND NOT EXISTS (SELECT 1 FROM letters WHERE status = 'hidden' AND letter_id = json_extract(house_inbox.payload, '$.letter_id'))` : ''}
     ORDER BY seq ASC LIMIT ?`,
    afterSeq,
    limit + 1,
  );
  const more = rows.length > limit;
  const items: HouseInboxItem[] = rows.slice(0, limit).map((row) => ({
    seq: Number(row.seq),
    kind: String(row.kind),
    payload: parseJson<Record<string, unknown>>(row.payload as string, {}),
    created_at_ms: Number(row.created_at),
  }));
  const nextAfter = items.length > 0 ? items[items.length - 1]!.seq : afterSeq;
  return { items, next_after_seq: nextAfter, more };
}

// ───────────────────────── 外卖菜单与营业时段 ─────────────────────────

/** 计算下一次配送营业窗开始时间（UTC ms）；7 天内无营业窗返回 null。 */
function nextDeliveryOpenMs(c: CityService, p: Place, now: number): number | null {
  const d = p.delivery;
  if (!d || d.hours.length === 0) return null;
  const tz = c.params.timezone;
  const closedDays = d.closedWeekdays ?? p.closedWeekdays;
  const sorted = [...d.hours].sort((a, b) => clockMinutes(a.open) - clockMinutes(b.open));
  let date = c.today(now);
  for (let dayOffset = 0; dayOffset < 8; dayOffset++) {
    const weekday = localParts(tz, localToUtc(tz, date, 12, 0)).weekday;
    if (!closedDays?.includes(weekday)) {
      for (const w of sorted) {
        const hh = Number(w.open.slice(0, 2));
        const mm = Number(w.open.slice(3, 5));
        const openMs = localToUtc(tz, date, hh, mm);
        if (openMs > now) return openMs;
      }
    }
    date = nextDate(date);
  }
  return null;
}

/** GET /city/bridge/v1/takeout/menu：两家店当前能否送餐、最早送达时间与菜单价格。开关关着时返回空。 */
export function takeoutMenu(c: CityService): TakeoutMenuResponse {
  const now = c.now();
  if (!isTakeoutEnabled(c)) {
    return { enabled: false, at_ms: now, shops: [] };
  }
  const minute = c.minuteOfDay(now);
  const weekday = localParts(c.params.timezone, now).weekday;
  const shops: TakeoutShopMenu[] = deliveryPlaces().map((p) => {
    const d = p.delivery!;
    const open = deliveryOpenAt(p, minute, weekday);
    const raining = isRaining(c, p.area);
    const extra = raining ? d.rainDelayMinutes : 0;
    const etaMin = d.etaMinutes.min + extra;
    const etaMax = d.etaMinutes.max + extra;
    return {
      place_id: p.id,
      name: p.name,
      area: p.area,
      open,
      hours: d.hours.map((w) => ({ open: w.open, close: w.close })),
      delivery_fee_yen: d.deliveryFeeYen,
      min_order_yen: d.minOrderYen,
      max_items: d.maxItems,
      raining,
      eta_min_minutes: etaMin,
      eta_max_minutes: etaMax,
      earliest_eta_ms: open ? now + etaMin * 60_000 : null,
      ...(open ? {} : { next_open_at_ms: nextDeliveryOpenMs(c, p, now) }),
      items: d.goods.map((g) => ({
        sku: g.sku,
        type: g.type,
        name: g.name,
        price_yen: g.priceYen,
      })),
    };
  });
  return { enabled: true, at_ms: now, shops };
}

// ───────────────────────── 外卖下单与查询 ─────────────────────────

/**
 * 解析下单人（仅限小屋室友）：同时接受内核侧的 actor_id（如 'nia'）与引擎侧的 resident_id（如 'res_...'），
 * 并在回执与 house_inbox 中原样回传调用方提供的 caller_resident_id，避免两侧命名差异导致对不上人。
 */
function resolveHouseResident(
  c: CityService,
  rawResidentId: unknown,
): { actor_id: string; resident_id: string; caller_resident_id: string } {
  const id = typeof rawResidentId === 'string' ? rawResidentId.trim() : '';
  if (!id || id.length > 80) {
    throw cityBadRequest('缺少有效的 resident_id。', 'bad_resident_id');
  }
  const byActor = c.db.get<{ actor_id: string; resident_id: string }>(
    'SELECT actor_id, resident_id FROM house_members WHERE actor_id = ?',
    id,
  );
  if (byActor) return { ...byActor, caller_resident_id: id };
  const byResident = c.db.get<{ actor_id: string; resident_id: string }>(
    'SELECT actor_id, resident_id FROM house_members WHERE resident_id = ?',
    id,
  );
  if (byResident) return { ...byResident, caller_resident_id: id };
  throw new CityError('NOT_FOUND', '找不到这位小屋室友的身份映射。', 'unknown_resident');
}

function parseOrderLines(
  rawLines: unknown,
  placeId: string,
  delivery: DeliverySpec,
): { lines: TakeoutOrderLine[]; totalQty: number; subtotalYen: number } {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw cityBadRequest('lines 必须是非空数组。', 'bad_lines');
  }
  const goodBySku = new Map<string, Good>(delivery.goods.map((g) => [g.sku, g]));
  const merged = new Map<string, { good: Good; qty: number }>();
  let totalQty = 0;

  for (const entry of rawLines) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw cityBadRequest('lines[] 每一项必须是包含 sku 和 qty 的对象。', 'bad_lines');
    }
    const rec = entry as Record<string, unknown>;
    const sku = typeof rec.sku === 'string' ? rec.sku.trim() : '';
    if (!sku) {
      throw cityBadRequest('lines[].sku 必须是非空字符串。', 'bad_lines');
    }
    if (typeof rec.qty !== 'number' || !Number.isSafeInteger(rec.qty) || rec.qty < 1) {
      throw cityBadRequest('lines[].qty 必须是正整数。', 'bad_quantity');
    }
    // 兼容调用方在明细里附带 place_id 的情况：与顶层 place_id 不一致按跨店拒单
    if (rec.place_id !== undefined && rec.place_id !== placeId) {
      throw cityConflict('一笔外卖只能选择同一家店的菜品。', 'bad_item', { sku, place_id: rec.place_id });
    }
    const good = goodBySku.get(sku);
    if (!good) {
      throw cityConflict(`这家店的外卖菜单里没有 ${sku}（一单只能点同一家店的外卖菜）。`, 'bad_item', { sku, place_id: placeId });
    }
    totalQty += rec.qty;
    const prev = merged.get(sku);
    if (prev) prev.qty += rec.qty;
    else merged.set(sku, { good, qty: rec.qty });
  }

  const lines: TakeoutOrderLine[] = [];
  let subtotalYen = 0;
  for (const { good, qty } of merged.values()) {
    const total = good.priceYen * qty;
    subtotalYen += total;
    lines.push({
      sku: good.sku,
      type: good.type,
      name: good.name,
      qty,
      unit_price_yen: good.priceYen,
      total_yen: total,
    });
  }
  return { lines, totalQty, subtotalYen };
}

function rowToOrderDetail(c: CityService, row: TakeoutOrderRow): TakeoutOrderDetail {
  const fb = takeoutFundingOf(c, row);
  return {
    takeout_id: row.takeout_id,
    order_id: row.order_id,
    request_id: row.request_id,
    resident_id: row.caller_resident_id,
    actor_id: row.actor_id,
    payer: row.payer,
    funding_mode: fb.funding_mode,
    funding_account: fb.funding_account,
    place_id: row.place_id,
    lines: parseJson<TakeoutOrderLine[]>(row.lines_json, []),
    subtotal_yen: Number(row.subtotal_yen),
    delivery_fee_yen: Number(row.delivery_fee_yen),
    total_yen: Number(row.total_yen),
    status: row.status,
    eta_ms: Number(row.eta_ms),
    created_at_ms: Number(row.created_at),
    delivered_at_ms: row.delivered_at !== null ? Number(row.delivered_at) : null,
    failed_at_ms: row.failed_at !== null ? Number(row.failed_at) : null,
    fail_reason: row.fail_reason,
  };
}

/**
 * POST /city/bridge/v1/takeout/orders：外卖下单。
 *
 * 幂等顺序：先按 request_id 查已有订单（同载荷直接重放原结果，不受后续打烊或关开关影响；不同载荷 409 request_conflict），
 * 再校验服务状态、开关、室友身份、店铺/菜品归属、送餐时段、份数上限、起送金额；
 * 全部通过后在同一事务内记账（bridge:ai-house -> sys:shops）、写 orders（visit_id 为空）、写 takeout_orders 并排 takeout_deliver 作业。
 */
export function createTakeoutOrder(c: CityService, body: Record<string, unknown>): TakeoutOrderReceipt {
  const requestId = typeof body.request_id === 'string' ? body.request_id : '';
  if (!BRIDGE_REQUEST_ID_RE.test(requestId)) {
    throw cityBadRequest('需要 request_id（8~160 个字母、数字或 -_.:）。重试用同一个。', 'bad_request_id');
  }
  const hash = bridgePayloadHash(body);
  if (body.payload_hash !== undefined && body.payload_hash !== hash) {
    throw new CityError('BAD_REQUEST', 'payload_hash 和请求内容对不上。', 'payload_hash_mismatch', { expected: hash });
  }
  c.metrics.bridgeRequests++;

  return c.commit(() => {
    const existing = c.db.get<TakeoutOrderRow & Row>('SELECT * FROM takeout_orders WHERE request_id = ?', requestId);
    if (existing) {
      if (existing.payload_hash !== hash) {
        throw cityConflict('这个请求号已经用于另一笔不同的外卖订单。', 'request_conflict');
      }
      c.metrics.replays++;
      const fb = takeoutFundingOf(c, existing);
      return {
        takeout_id: existing.takeout_id,
        request_id: existing.request_id,
        status: 'pending' as const,
        place_id: existing.place_id,
        subtotal_yen: Number(existing.subtotal_yen),
        delivery_fee_yen: Number(existing.delivery_fee_yen),
        total_yen: Number(existing.total_yen),
        eta_ms: Number(existing.eta_ms),
        funding_mode: fb.funding_mode,
        funding_account: fb.funding_account,
        replayed: true as const,
      };
    }

    c.assertRunning();
    if (!isTakeoutEnabled(c)) {
      throw cityConflict('外卖功能当前未开启。', 'disabled');
    }

    const member = resolveHouseResident(c, body.resident_id);
    assertResidentAction(c, c.mustResident(member.resident_id));
    const payer = body.payer;
    if (payer !== 'house' && payer !== 'self') {
      throw cityBadRequest('payer 只能是 house 或 self。', 'bad_payer');
    }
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
    const migrated = isHouseWalletMigrated(c, member.actor_id);
    const frozen = isHouseWalletFrozen(c, member.actor_id);
    let fundingMode: FundingMode;
    let fundingAccount: string;
    if (payer === 'self') {
      if (frozen) {
        throw cityConflict('该室友钱包正在迁移或回迁冻结中，暂不能发起自费外卖下单。', 'wallet_frozen');
      }
      if (migrated) {
        if (explicitFundingMode !== undefined && explicitFundingMode !== 'city_personal') {
          throw cityConflict('已迁移室友的自费外卖必须使用 city_personal 资金模式。', 'funding_mode_mismatch');
        }
        fundingMode = 'city_personal';
        fundingAccount = purseOf(member.resident_id);
      } else {
        if (explicitFundingMode === 'city_personal') {
          throw cityConflict('该室友钱包尚未迁入晴空都账本，不能使用 city_personal 资金模式。', 'wallet_not_migrated');
        }
        if (explicitFundingMode !== undefined && explicitFundingMode !== 'bridge_legacy') {
          throw cityConflict('未迁移室友的自费外卖必须使用 bridge_legacy 资金模式。', 'funding_mode_mismatch');
        }
        fundingMode = 'bridge_legacy';
        fundingAccount = BRIDGE;
      }
    } else {
      if (explicitFundingMode === 'city_personal') {
        throw cityConflict('家用外卖（payer=house）不能使用 city_personal 资金模式。', 'funding_mode_mismatch');
      }
      fundingMode = explicitFundingMode ?? (migrated ? 'bridge_house_errand' : 'bridge_legacy');
      fundingAccount = BRIDGE;
    }
    const placeId = typeof body.place_id === 'string' ? body.place_id.trim() : '';
    if (!placeId) {
      throw cityBadRequest('缺少有效的 place_id。', 'bad_place_id');
    }
    // 先校验 lines 基本数组形态，避免非数组或空数组被误判为 bad_item
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw cityBadRequest('lines 必须是非空数组。', 'bad_lines');
    }

    const shop = place(placeId);
    if (!shop || shop.hidden || !shop.delivery) {
      throw cityConflict('该店铺不提供外卖送餐服务。', 'bad_item', { place_id: placeId });
    }
    const delivery = shop.delivery;
    const { lines, totalQty, subtotalYen } = parseOrderLines(body.lines, shop.id, delivery);

    const now = c.now();
    const minute = c.minuteOfDay(now);
    const weekday = localParts(c.params.timezone, now).weekday;
    if (!deliveryOpenAt(shop, minute, weekday)) {
      throw cityConflict(`${shop.name}当前不在送餐时段。`, 'closed', { place_id: shop.id });
    }
    if (totalQty > delivery.maxItems) {
      throw cityConflict(`每单最多点 ${delivery.maxItems} 份，当前共 ${totalQty} 份。`, 'too_many', {
        max_items: delivery.maxItems,
        requested_items: totalQty,
      });
    }
    if (subtotalYen < delivery.minOrderYen) {
      throw cityConflict(`菜价合计 ${formatKongbi(subtotalYen)} 未达起送金额 ${formatKongbi(delivery.minOrderYen)}（不含配送费）。`, 'below_minimum', {
        min_order_yen: delivery.minOrderYen,
        subtotal_yen: subtotalYen,
      });
    }

    const deliveryFeeYen = delivery.deliveryFeeYen;
    const totalYen = subtotalYen + deliveryFeeYen;
    // 送达耗时取自城市自身随机数 c.rng，下雨额外 +rainDelayMinutes
    const span = delivery.etaMinutes.max - delivery.etaMinutes.min + 1;
    const baseMinutes = delivery.etaMinutes.min + c.rng.int(span);
    const rainDelay = isRaining(c, shop.area) ? delivery.rainDelayMinutes : 0;
    const etaMs = now + (baseMinutes + rainDelay) * 60_000;

    const takeoutId = c.id('tko');
    const orderId = c.id('ord');

    if (fundingMode === 'city_personal') {
      ensurePurse(c, member.resident_id);
      const w = wallet(c, member.resident_id);
      if (w.available < totalYen) {
        throw new CityError(
          'PRECONDITION_FAILED',
          `个人账户可用余额不足：外卖合计 ${formatKongbi(totalYen)}，当前可用 ${formatKongbi(w.available)}。`,
          'insufficient_funds',
          { required_yen: totalYen, available_yen: w.available },
        );
      }
    }

    // 下单即记账：city_personal 直接扣 acct:<resident_id>，桥接模式扣 bridge:ai-house，并固化资金绑定
    ledger(
      c,
      `takeout:${takeoutId}:charge`,
      'takeout_order',
      `外卖·${shop.name}`,
      [
        [fundingAccount, -totalYen],
        [SHOPS, totalYen],
      ],
      null,
    );
    c.db.run(
      `INSERT INTO orders(order_id, resident_id, visit_id, place_id, sku, type, quantity, yen, status, created_at, resolved_at)
       VALUES (?,?,NULL,?,?,?,?,?,?,?,?)`,
      orderId,
      member.resident_id,
      shop.id,
      'takeout',
      'takeout',
      totalQty,
      totalYen,
      'completed',
      now,
      now,
    );
    c.db.run(
      `INSERT INTO takeout_orders(
        takeout_id, order_id, request_id, payload_hash, resident_id, actor_id, caller_resident_id,
        payer, place_id, lines_json, subtotal_yen, delivery_fee_yen, total_yen,
        status, eta_ms, fail_reason, created_at, delivered_at, failed_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,NULL,?,NULL,NULL)`,
      takeoutId,
      orderId,
      requestId,
      hash,
      member.resident_id,
      member.actor_id,
      member.caller_resident_id,
      payer,
      shop.id,
      JSON.stringify(lines),
      subtotalYen,
      deliveryFeeYen,
      totalYen,
      etaMs,
      now,
    );
    recordFundingBinding(c, {
      entity_kind: 'takeout_order',
      entity_id: takeoutId,
      funding_mode: fundingMode,
      payer,
      funding_account: fundingAccount,
      created_at: now,
    });
    recordFundingBinding(c, {
      entity_kind: 'order',
      entity_id: orderId,
      funding_mode: fundingMode,
      payer,
      funding_account: fundingAccount,
      created_at: now,
    });
    c.schedule('takeout_deliver', `takeout:${takeoutId}`, etaMs, { takeoutId });

    return {
      takeout_id: takeoutId,
      request_id: requestId,
      status: 'pending',
      place_id: shop.id,
      subtotal_yen: subtotalYen,
      delivery_fee_yen: deliveryFeeYen,
      total_yen: totalYen,
      eta_ms: etaMs,
      funding_mode: fundingMode,
      funding_account: fundingAccount,
      ...(fundingMode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, member.resident_id, now) } : {}),
    };
  });
}

/** GET /city/bridge/v1/takeout/orders/:id：查询单笔外卖订单状态。不受外卖开关限制。 */
export function getTakeoutOrder(c: CityService, takeoutId: string): TakeoutOrderDetail {
  const row = c.db.get<TakeoutOrderRow & Row>('SELECT * FROM takeout_orders WHERE takeout_id = ?', takeoutId);
  if (!row) {
    throw new CityError('NOT_FOUND', '找不到这笔外卖订单。', 'no_such_takeout_order');
  }
  return rowToOrderDetail(c, row);
}

/**
 * GET /city/bridge/v1/takeout/orders/by-request/:request_id：按下单时的 request_id 只读查订单。
 *
 * 给内核核对「回包丢失、手里没有 takeout_id」的单用：查到就返回订单（内核据此补上 takeout_id 继续对账）；
 * 查不到返回 404 NOT_FOUND，reason 固定为 no_such_request，内核只认这个 reason 判「引擎没接这单」。
 * 下单在同一事务里写 takeout_orders，所以查不到即没有扣款。不受外卖开关影响（关开关后仍要能对账）。
 */
export function getTakeoutOrderByRequest(c: CityService, requestId: string): TakeoutOrderDetail {
  if (!BRIDGE_REQUEST_ID_RE.test(requestId)) {
    throw cityBadRequest('request_id 格式不合法（8~160 个字母、数字或 -_.:）。', 'bad_request_id');
  }
  const row = c.db.get<TakeoutOrderRow & Row>('SELECT * FROM takeout_orders WHERE request_id = ?', requestId);
  if (!row) {
    throw new CityError('NOT_FOUND', '引擎没有这个请求号的外卖单。', 'no_such_request');
  }
  return rowToOrderDetail(c, row);
}

// ───────────────────────── 送达、超时退款与调度安装 ─────────────────────────

/**
 * 执行一笔外卖送达作业（运行在 runDue 的单事务中）：
 *  - 已终结（delivered / failed）直接幂等跳过；
 *  - 不检查店铺是否打烊、不检查外卖开关（已接单照常送完或超时退款）；
 *  - 距下单超过 90 分钟未送达 -> 改 failed、反向冲账（sys:shops -> bridge:ai-house）、写 takeout_failed；
 *  - 否则改 delivered、往 house_inbox 写 takeout_delivered；全程零公开事件、零外部居民事件。
 */
function processTakeoutDeliver(c: CityService, takeoutId: string, now: number): void {
  const row = c.db.get<TakeoutOrderRow & Row>('SELECT * FROM takeout_orders WHERE takeout_id = ?', takeoutId);
  if (!row || row.status !== 'pending') return;

  const totalYen = Number(row.total_yen);
  const createdAt = Number(row.created_at);
  const fb = takeoutFundingOf(c, row);

  if (now - createdAt > TAKEOUT_TIMEOUT_MS) {
    const reason = 'delivery_timeout';
    const upd = c.db.run(
      "UPDATE takeout_orders SET status = 'failed', fail_reason = ?, failed_at = ? WHERE takeout_id = ? AND status = 'pending'",
      reason,
      now,
      row.takeout_id,
    );
    if (upd.changes === 0) return;
    c.db.run("UPDATE orders SET status = 'failed', resolved_at = ? WHERE order_id = ?", now, row.order_id);
    // 严格按订单创建时固化的 funding_account 原路冲账退款，不按迁移现态改道
    ledger(
      c,
      `takeout:${row.takeout_id}:refund`,
      'takeout_refund',
      `外卖退款·${place(row.place_id)?.name ?? row.place_id}`,
      [
        [SHOPS, -totalYen],
        [fb.funding_account, totalYen],
      ],
      null,
    );
    appendHouseInbox(
      c,
      'takeout_failed',
      {
        takeout_id: row.takeout_id,
        request_id: row.request_id,
        resident_id: row.caller_resident_id,
        payer: row.payer,
        funding_mode: fb.funding_mode,
        funding_account: fb.funding_account,
        ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, row.resident_id, now) } : {}),
        place_id: row.place_id,
        total_yen: totalYen,
        reason,
      },
      now,
    );
    return;
  }

  const upd = c.db.run(
    "UPDATE takeout_orders SET status = 'delivered', delivered_at = ? WHERE takeout_id = ? AND status = 'pending'",
    now,
    row.takeout_id,
  );
  if (upd.changes === 0) return;
  c.db.run('UPDATE orders SET resolved_at = ? WHERE order_id = ?', now, row.order_id);
  appendHouseInbox(
    c,
    'takeout_delivered',
    {
      takeout_id: row.takeout_id,
      request_id: row.request_id,
      resident_id: row.caller_resident_id,
      payer: row.payer,
      funding_mode: fb.funding_mode,
      funding_account: fb.funding_account,
      ...(fb.funding_mode === 'city_personal' ? { wallet_projection: walletProjectionOf(c, row.resident_id, now) } : {}),
      place_id: row.place_id,
      lines: parseJson<TakeoutOrderLine[]>(row.lines_json, []),
      total_yen: totalYen,
    },
    now,
  );
}

export function installTakeout(c: CityService): void {
  c.jobHandlers.set('takeout_deliver', (payload, _job, now) => {
    processTakeoutDeliver(c, String(payload.takeoutId ?? ''), now);
  });
  c.hooks.recover.push(() => {
    if (!hasTakeoutSchema(c)) return;
    for (const row of c.db.all<{ takeout_id: string; eta_ms: number }>(
      "SELECT takeout_id, eta_ms FROM takeout_orders WHERE status = 'pending'",
    )) {
      c.schedule('takeout_deliver', `takeout:${row.takeout_id}`, Number(row.eta_ms), { takeoutId: row.takeout_id });
    }
  });
}

// ───────────────────────── 每日对账外卖一节 ─────────────────────────

/** 统计外卖订单汇总（供每日对账与 GET /city/bridge/v1/reconcile 返回；按资金模式分账，降级至 v7 后若保留历史表仍可读出）。 */
export function takeoutReconcileSummary(c: CityService): TakeoutReconcileSummary {
  if (!hasTakeoutTables(c)) {
    return {
      total_orders: 0,
      pending: 0,
      delivered: 0,
      failed: 0,
      charged_yen: 0,
      refunded_yen: 0,
      net_yen: 0,
      bridge_net_yen: 0,
      personal_net_yen: 0,
    };
  }
  const rows = c.db.all<{ takeout_id: string; resident_id: string; payer: 'house' | 'self'; status: string; total_yen: number }>(
    'SELECT takeout_id, resident_id, payer, status, total_yen FROM takeout_orders',
  );
  let pending = 0;
  let delivered = 0;
  let failed = 0;
  let chargedYen = 0;
  let refundedYen = 0;
  let bridgeNetYen = 0;
  let personalNetYen = 0;
  for (const r of rows) {
    const yen = Number(r.total_yen);
    const fb = takeoutFundingOf(c, r);
    const isPersonal = fb.funding_mode === 'city_personal';
    chargedYen += yen;
    if (isPersonal) personalNetYen += yen;
    else bridgeNetYen += yen;
    if (r.status === 'pending') pending++;
    else if (r.status === 'delivered') delivered++;
    else if (r.status === 'failed') {
      failed++;
      refundedYen += yen;
      if (isPersonal) personalNetYen -= yen;
      else bridgeNetYen -= yen;
    }
  }
  return {
    total_orders: rows.length,
    pending,
    delivered,
    failed,
    charged_yen: chargedYen,
    refunded_yen: refundedYen,
    net_yen: chargedYen - refundedYen,
    bridge_net_yen: bridgeNetYen,
    personal_net_yen: personalNetYen,
  };
}

/**
 * 核对所有外卖订单与账本、orders 表及持久化资金绑定的一致性（I7），返回期望的 bridge:ai-house 外卖净变动额与汇总。
 * 仅桥接模式（funding_mode !== 'city_personal'）外卖净额计入 expectedBridgeDelta；city_personal 外卖独立核对 acct:<resident_id>。
 * 即使数据库已通过 --to 7 回拨到 user_version = 7，只要保留了历史 takeout_orders 表仍照常核对并计入净额，
 * 让识别历史外卖净额的桥接回退版 v7 对账不报 bridge_balance_mismatch。
 */
export function checkTakeoutReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): { expectedBridgeDelta: number; summary: TakeoutReconcileSummary } {
  const empty: TakeoutReconcileSummary = {
    total_orders: 0,
    pending: 0,
    delivered: 0,
    failed: 0,
    charged_yen: 0,
    refunded_yen: 0,
    net_yen: 0,
    bridge_net_yen: 0,
    personal_net_yen: 0,
  };
  if (!hasTakeoutTables(c)) {
    for (const tx of c.db.all<{ cause_key: string; kind: string }>(
      "SELECT cause_key, kind FROM ledger_transactions WHERE kind IN ('takeout_order', 'takeout_refund')",
    )) {
      err('takeout_orphan_ledger', { cause_key: tx.cause_key, kind: tx.kind });
    }
    return { expectedBridgeDelta: 0, summary: empty };
  }

  const rows = c.db.all<TakeoutOrderRow & Row>('SELECT * FROM takeout_orders ORDER BY created_at, takeout_id');
  const expectedCauses = new Set<string>();
  let pending = 0;
  let delivered = 0;
  let failed = 0;
  let chargedYen = 0;
  let refundedYen = 0;
  let bridgeNetYen = 0;
  let personalNetYen = 0;

  const txEntriesOf = (causeKey: string): { account_id: string; delta: number }[] | null => {
    const tx = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', causeKey);
    if (!tx) return null;
    return c.db.all<{ account_id: string; delta: number }>(
      'SELECT account_id, delta FROM ledger_entries WHERE transaction_id = ?',
      tx.transaction_id,
    );
  };
  const sumAccount = (entries: { account_id: string; delta: number }[] | null, accountId: string): number | null => {
    if (!entries) return null;
    return entries.filter((e) => e.account_id === accountId).reduce((s, e) => s + Number(e.delta), 0);
  };

  for (const row of rows) {
    const yen = Number(row.total_yen);
    const fb = takeoutFundingOf(c, row);
    const isPersonal = fb.funding_mode === 'city_personal';
    const expectedAccount = isPersonal ? purseOf(row.resident_id) : BRIDGE;
    if (
      fb.payer !== row.payer ||
      (isPersonal && row.payer !== 'self') ||
      fb.funding_account !== expectedAccount
    ) {
      err('takeout_funding_binding_mismatch', {
        takeout_id: row.takeout_id,
        row_payer: row.payer,
        binding: fb,
        expected_account: expectedAccount,
      });
    }

    chargedYen += yen;
    if (isPersonal) personalNetYen += yen;
    else bridgeNetYen += yen;

    const chargeCause = `takeout:${row.takeout_id}:charge`;
    const refundCause = `takeout:${row.takeout_id}:refund`;
    expectedCauses.add(chargeCause);

    const chargeEntries = txEntriesOf(chargeCause);
    const chargeFunding = sumAccount(chargeEntries, fb.funding_account);
    const chargeShops = sumAccount(chargeEntries, SHOPS);
    const chargeAccountsOk =
      chargeEntries !== null &&
      chargeEntries.every((e) => e.account_id === fb.funding_account || e.account_id === SHOPS);
    if (!chargeAccountsOk || chargeFunding !== -yen || chargeShops !== yen) {
      err('takeout_charge_mismatch', {
        takeout_id: row.takeout_id,
        funding_mode: fb.funding_mode,
        funding_account: fb.funding_account,
        expected_funding: -yen,
        found_funding: chargeFunding,
        expected_shops: yen,
        found_shops: chargeShops,
      });
    }

    if (row.status === 'pending') pending++;
    else if (row.status === 'delivered') delivered++;
    else if (row.status === 'failed') {
      failed++;
      refundedYen += yen;
      if (isPersonal) personalNetYen -= yen;
      else bridgeNetYen -= yen;
      expectedCauses.add(refundCause);
      const refundEntries = txEntriesOf(refundCause);
      const refundFunding = sumAccount(refundEntries, fb.funding_account);
      const refundShops = sumAccount(refundEntries, SHOPS);
      const refundAccountsOk =
        refundEntries !== null &&
        refundEntries.every((e) => e.account_id === fb.funding_account || e.account_id === SHOPS);
      if (!refundAccountsOk || refundFunding !== yen || refundShops !== -yen) {
        err('takeout_refund_mismatch', {
          takeout_id: row.takeout_id,
          funding_mode: fb.funding_mode,
          funding_account: fb.funding_account,
          expected_funding: yen,
          found_funding: refundFunding,
          expected_shops: -yen,
          found_shops: refundShops,
        });
      }
    }

    if (row.status !== 'failed') {
      const strayRefundEntries = txEntriesOf(refundCause);
      if (strayRefundEntries !== null) {
        err('takeout_unexpected_refund', {
          takeout_id: row.takeout_id,
          status: row.status,
          funding_mode: fb.funding_mode,
          entries: strayRefundEntries,
        });
      }
    }

    const orderRow = c.db.get<{ visit_id: string | null; yen: number; status: string }>(
      'SELECT visit_id, yen, status FROM orders WHERE order_id = ?',
      row.order_id,
    );
    const expectedOrderStatus = row.status === 'failed' ? 'failed' : 'completed';
    if (!orderRow || orderRow.visit_id !== null || Number(orderRow.yen) !== yen || orderRow.status !== expectedOrderStatus) {
      err('takeout_order_row_mismatch', {
        takeout_id: row.takeout_id,
        order_id: row.order_id,
        expected_status: expectedOrderStatus,
        expected_yen: yen,
        found: orderRow ?? null,
      });
    } else {
      const orderFb = orderFundingOf(c, {
        order_id: row.order_id,
        resident_id: row.resident_id,
        visit_id: null,
        sku: 'takeout',
      });
      if (
        orderFb.funding_mode !== fb.funding_mode ||
        orderFb.payer !== fb.payer ||
        orderFb.funding_account !== fb.funding_account
      ) {
        err('takeout_funding_binding_mismatch', {
          takeout_id: row.takeout_id,
          order_id: row.order_id,
          takeout_binding: fb,
          order_binding: orderFb,
        });
      }
    }
  }

  for (const tx of c.db.all<{ cause_key: string; kind: string }>(
    "SELECT cause_key, kind FROM ledger_transactions WHERE kind IN ('takeout_order', 'takeout_refund')",
  )) {
    if (!expectedCauses.has(tx.cause_key)) {
      err('takeout_orphan_ledger', { cause_key: tx.cause_key, kind: tx.kind });
    }
  }

  const netYen = chargedYen - refundedYen;
  return {
    expectedBridgeDelta: -bridgeNetYen,
    summary: {
      total_orders: rows.length,
      pending,
      delivered,
      failed,
      charged_yen: chargedYen,
      refunded_yen: refundedYen,
      net_yen: netYen,
      bridge_net_yen: bridgeNetYen,
      personal_net_yen: personalNetYen,
    },
  };
}
