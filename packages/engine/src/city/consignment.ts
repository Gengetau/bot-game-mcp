/**
 * 晴空都 V2.5（§4.5）：外来居民寄售系统（consign / take_shelf，保留 take_book 兼容别名）。
 *
 * 铁律与边界：
 *  - 仅外来居民（origin === 'external'）可作为卖家上架；小屋室友与主人代理不可挂寄售；
 *  - 不新增 items.state 枚举值：寄售复用 state='shelf'，与栞堂 V1 古书买断架（book_corner）按 consignments 表严格隔离；
 *  - 0 成本拾取物（原价 <= 0）、纪念小物（memento:*）、现点不可存物、借来物、室友带出物一律禁止寄售；
 *  - 价带限制：[max(100, floor(原价*0.5)), ceil(原价*2.0)]；每人在架上限 3 件，单店容量上限默认 20 件；
 *  - 同一物品寄售成交后 24 小时内禁止再次寄售（含具名实例与同买家同类型堆叠物防倒腾）；
 *  - 成交严格双方向走 transfer-guard.ts（24h 锁、禁转 human、同账号日上限、日转出 20,000 空币 / 日收 30,000 空币）；
 *    抽成进 sys:shops，卖家实得进钱包并收 consignment_sold 信箱通知；
 *  - 到期（consign_expire）按优先级退回：有有效住处且箱未满 → 家里储物箱（state='space'）；否则车站个人储物柜（state='locker'）；
 *    柜满 → 留店待卖家亲取（expired_pending_pickup），绝不进入 lost_found。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { activeCalendarInstancesAt, calendarConsignmentBonusAt } from './calendar.js';
import {
  findCapability,
  isMementoType,
  isStorable,
  isStageBCraftItem,
  itemName,
  itemType,
  place,
  placesWithCapability,
  type Place,
} from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, type CityErrorCode } from './errors.js';
import { activeResidenceOf } from './housing.js';
import { addInboxItem } from './inbox.js';
import {
  SHOPS,
  heldItems,
  ledger,
  linkVisitLedger,
  lockerItems,
  purseOf,
  sanitizeItemMeta,
  wallet,
  type ItemRow,
} from './ledger.js';
import type { CityResident, CityService } from './service.js';
import {
  assertCrossResidentTransfer,
  checkCrossResidentTransfer,
  itemUnitOriginalPriceYen,
} from './transfer-guard.js';
import { nextPlaceOpenMs, placeOpen, runningTrip, spendable } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { runningActivity } from './activities.js';
import { outboxPurchase, type VisitRow } from './visits.js';
import { visitFundingOf } from './wallet-migration.js';

export type ConsignmentStatus =
  | 'active'
  | 'sold'
  | 'expired_returned_home'
  | 'expired_returned_locker'
  | 'expired_pending_pickup'
  | 'picked_up'
  | 'cancelled';

export interface ConsignmentRow {
  consignment_id: string;
  item_id: string;
  seller_id: string;
  place_id: string;
  item_type: string;
  price_yen: number;
  fee_pct: number;
  status: ConsignmentStatus;
  listed_at: number;
  expires_at: number;
  buyer_id: string | null;
  fee_yen: number | null;
  seller_net_yen: number | null;
  sold_at: number | null;
  resolved_at: number | null;
  cause_key: string | null;
}

export interface ConsignmentIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string;
  data?: Record<string, unknown>;
}

export interface ConsignmentShelfViewItem {
  consignment_id: string;
  item_id: string;
  type: string;
  name: string;
  price_yen: number;
  fee_pct: number;
  seller_name: string;
  is_mine?: true;
  status: 'active' | 'expired_pending_pickup';
  expires_at_ms: number;
  title?: string;
  untrusted: true;
}

function parseConsignmentRow(row: Row): ConsignmentRow {
  return {
    consignment_id: String(row.consignment_id),
    item_id: String(row.item_id),
    seller_id: String(row.seller_id),
    place_id: String(row.place_id),
    item_type: String(row.item_type),
    price_yen: Number(row.price_yen),
    fee_pct: Number(row.fee_pct),
    status: String(row.status) as ConsignmentStatus,
    listed_at: Number(row.listed_at),
    expires_at: Number(row.expires_at),
    buyer_id: row.buyer_id === null || row.buyer_id === undefined ? null : String(row.buyer_id),
    fee_yen: row.fee_yen === null || row.fee_yen === undefined ? null : Number(row.fee_yen),
    seller_net_yen: row.seller_net_yen === null || row.seller_net_yen === undefined ? null : Number(row.seller_net_yen),
    sold_at: row.sold_at === null || row.sold_at === undefined ? null : Number(row.sold_at),
    resolved_at: row.resolved_at === null || row.resolved_at === undefined ? null : Number(row.resolved_at),
    cause_key: row.cause_key === null || row.cause_key === undefined ? null : String(row.cause_key),
  };
}

/** 计算单件物品允许寄售的价格区间（返回 null 表示 0 成本拾取物或无原价物品，禁止寄售）。 */
export function consignmentPriceBand(
  c: CityService,
  type: string,
  itemId?: string | null,
): { baseYen: number; minYen: number; maxYen: number } | null {
  if (isMementoType(type) || !isStorable(type)) return null;
  // 临时跳蚤市没有类型白名单，关闸后也不能借此上架染坊物品。
  if (isStageBCraftItem(type) && !(c.craftEffective && c.catalogScope().includeWave3StageB)) return null;
  const baseYen = itemUnitOriginalPriceYen(c, type, itemId);
  if (!Number.isInteger(baseYen) || baseYen <= 0) return null;
  const minYen = Math.max(100, Math.floor(baseYen * 0.5));
  const maxYen = Math.max(minYen, Math.ceil(baseYen * 2.0));
  return { baseYen, minYen, maxYen };
}

/** 查寄售架上某件物品的开放寄售行（active 或 expired_pending_pickup）。 */
export function openConsignmentByItemId(c: CityService, itemId: string, placeId?: string): ConsignmentRow | undefined {
  if (!c.economyV25SchemaReady) return undefined;
  const row = placeId
    ? c.db.get<Row>(
        "SELECT * FROM consignments WHERE item_id = ? AND place_id = ? AND status IN ('active', 'expired_pending_pickup') LIMIT 1",
        itemId,
        placeId,
      )
    : c.db.get<Row>(
        "SELECT * FROM consignments WHERE item_id = ? AND status IN ('active', 'expired_pending_pickup') LIMIT 1",
        itemId,
      );
  return row ? parseConsignmentRow(row) : undefined;
}

/**
 * 计算某地点在 at 时刻生效的寄售能力（支持常驻寄售店，以及周六站前广场跳蚤市等城市日历临时寄售位加成）。
 * 返回 null 表示该地点此刻不能新上架寄售。
 */
export function effectiveConsignmentAtPlace(
  c: CityService,
  p: Place | undefined,
  at: number = c.now(),
  viewer?: Pick<CityResident, 'origin'>,
): { feePct: number; types: readonly string[] | null; maxPerPlace: number; temporary: boolean } | null {
  if (p?.wave3StageB) p = place(p.id, c.publicPlaceFilter(viewer));
  if (!p) return null;
  const placeDisabled =
    (p.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
    (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective);
  if (placeDisabled) return null;
  const cap = findCapability(p, 'consignment');
  const bonus = calendarConsignmentBonusAt(c, p.id, at, viewer);
  if (cap) {
    return {
      feePct: cap.feePct,
      types: cap.types,
      maxPerPlace: c.params.consignmentMaxPerPlace + (bonus?.bonusSlots ?? 0),
      temporary: false,
    };
  }
  if (bonus && bonus.bonusSlots > 0) {
    return {
      feePct: bonus.feePct ?? 5,
      types: null,
      maxPerPlace: bonus.bonusSlots,
      temporary: true,
    };
  }
  return null;
}

/** 判断某地点是否处于寄售开放态（常驻、日历跳蚤市或仍有未结寄售单待购/待领）。 */
export function hasConsignmentOrOpenShelfAtPlace(
  c: CityService,
  p: Place | undefined,
  at: number = c.now(),
  viewer?: Pick<CityResident, 'origin'>,
): boolean {
  if (!p || !c.consignmentEffective || (p.wave3StageB && !c.catalogScope(viewer).includeWave3StageB)) return false;
  if (effectiveConsignmentAtPlace(c, p, at, viewer)) return true;
  if (!c.economyV25SchemaReady) return false;
  return Boolean(
    c.db.get(
      "SELECT 1 AS x FROM consignments WHERE place_id = ? AND status IN ('active', 'expired_pending_pickup') LIMIT 1",
      p.id,
    ),
  );
}

// 关闸不撤单、不阻止原卖家取回，但其他人不能看到或购买已上架的染坊物品。
function shelfItemVisible(
  c: CityService, row: Row, viewerId?: string, viewer?: Pick<CityResident, 'origin'>,
): boolean {
  if (!isStageBCraftItem(String(row.item_type)) || row.seller_id === viewerId) return true;
  return c.craftEffective && Boolean(c.catalogScope(viewer ?? (viewerId ? c.resident(viewerId) : undefined)).includeWave3StageB);
}

/** 列出当前地点在架寄售物品（视图用：他人只看 active，本人额外看到自己待领的 expired_pending_pickup）。 */
export function listConsignmentsAtPlace(
  c: CityService,
  placeId: string,
  viewerId?: string,
  limit = 10,
  viewer?: Pick<CityResident, 'origin'>,
): ConsignmentShelfViewItem[] {
  if (!c.consignmentEffective) return [];
  const p = place(placeId);
  if (!p || !hasConsignmentOrOpenShelfAtPlace(c, p, c.now())) return [];
  if (p.wave3StageB && viewerId && !c.catalogScope(c.resident(viewerId)).includeWave3StageB) return [];
  const rows = c.db.all<Row & { seller_name: string; meta_json: string | null }>(
    `SELECT g.*, r.name AS seller_name, i.meta_json
     FROM consignments g
     JOIN residents r ON r.resident_id = g.seller_id
     JOIN items i ON i.item_id = g.item_id
     WHERE g.place_id = ?
       AND (g.status = 'active' OR (g.status = 'expired_pending_pickup' AND g.seller_id = ?))
       AND i.state = 'shelf' AND i.quantity > 0
     ORDER BY g.listed_at DESC, g.consignment_id ASC
     LIMIT ?`,
    placeId,
    viewerId ?? '',
    limit,
  );
  return rows.filter((row) => shelfItemVisible(c, row, viewerId, viewer)).map((row) => {
    const g = parseConsignmentRow(row);
    const meta = row.meta_json ? sanitizeItemMeta(parseJson<Record<string, unknown>>(row.meta_json, {})) : null;
    const title = meta && typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : undefined;
    return {
      consignment_id: g.consignment_id,
      item_id: g.item_id,
      type: g.item_type,
      name: itemName(g.item_type),
      price_yen: g.price_yen,
      fee_pct: g.fee_pct,
      seller_name: String(row.seller_name),
      ...(viewerId && g.seller_id === viewerId ? { is_mine: true as const } : {}),
      status: g.status as 'active' | 'expired_pending_pickup',
      expires_at_ms: g.expires_at,
      ...(title ? { title } : {}),
      untrusted: true,
    };
  });
}

function resolveHeldConsignItem(
  c: CityService,
  residentId: string,
  input: { item_id?: string; item?: string },
): { ok: true; row: ItemRow } | { ok: false; issue: ConsignmentIssue } {
  const held = heldItems(c, residentId);
  const rawId = typeof input.item_id === 'string' ? input.item_id.trim() : '';
  const rawItem = typeof input.item === 'string' ? input.item.trim() : '';
  const selector = rawId || rawItem;
  if (!selector) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'no_such_item', say: '请指定要寄售的 item_id 或 item。' },
    };
  }
  const byId = held.find((i) => i.item_id === selector);
  if (byId) return { ok: true, row: byId };
  if (itemType(selector)) {
    const matches = held.filter((i) => i.type === selector);
    if (matches.length === 0) {
      return {
        ok: false,
        issue: { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: `你身上没有${itemName(selector)}。` },
      };
    }
    const eligible = matches.filter((i) => i.origin_ref === null && i.borrowed_from === null);
    const chosen = eligible.find((i) => i.instance === 1) ?? eligible[0] ?? matches[0]!;
    return { ok: true, row: chosen };
  }
  return {
    ok: false,
    issue: { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '你身上没有这件物品。' },
  };
}

/** 查询物品或买家同品类是否处于 24 小时寄售成交后再寄售冷却期内。 */
function relistCooldownUntil(c: CityService, sellerId: string, row: ItemRow, at: number): number | null {
  const cooldownMs = c.params.consignmentCooldownMs;
  const since = at - cooldownMs;
  const byItem = c.db.get<{ last_sold: number | null } & Row>(
    "SELECT MAX(sold_at) AS last_sold FROM consignments WHERE item_id = ? AND status = 'sold' AND sold_at > ?",
    row.item_id,
    since,
  );
  let lastSold = byItem?.last_sold !== null && byItem?.last_sold !== undefined ? Number(byItem.last_sold) : 0;
  if (row.instance === 0) {
    const byBuyerType = c.db.get<{ last_sold: number | null } & Row>(
      "SELECT MAX(sold_at) AS last_sold FROM consignments WHERE buyer_id = ? AND item_type = ? AND status = 'sold' AND sold_at > ?",
      sellerId,
      row.type,
      since,
    );
    const bt = byBuyerType?.last_sold !== null && byBuyerType?.last_sold !== undefined ? Number(byBuyerType.last_sold) : 0;
    if (bt > lastSold) lastSold = bt;
  }
  return lastSold > since ? lastSold + cooldownMs : null;
}

/** 寄售上架（consign）只读 preflight。 */
export function preflightConsign(
  c: CityService,
  who: CityResident,
  at: number,
  input?: { item_id?: string; item?: string; price_yen?: unknown },
): ConsignmentIssue | null {
  if (!c.consignmentEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'consignment_disabled', say: '寄售功能暂未开放。' };
  }
  if (who.origin !== 'external') {
    return {
      code: 'FORBIDDEN',
      reason: 'house_consignment_forbidden',
      say: '寄售仅限外来居民作为卖家上架，小屋室友与主人代理不可挂寄售。',
    };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!who.place_id || who.trip_id !== null) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到达设有寄售架的店铺后再上架。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  if (runningActivity(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'busy', say: '你正在进行其他活动，完成后再来寄售。' };
  }
  if (getActiveVenueSeat(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'already_seated', say: '你正坐在牌桌边，先离桌再来寄售。' };
  }

  const p = place(who.place_id);
  const effCap = effectiveConsignmentAtPlace(c, p, at);
  if (!p || !effCap) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_at_consignment_shop',
      say: '当前地点没有寄售架，请前往日和陶艺工坊、棱光坊画廊副馆，或在周六下午跳蚤市前往日和坂站前广场寄售。',
    };
  }
  const open = placeOpen(c, p, at);
  if (!open.open) {
    const nextOpen = open.why === 'closed_rain' ? undefined : nextPlaceOpenMs(c, p, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
      say: `${p.name}现在不营业。`,
      ...(nextOpen !== undefined ? { until_ms: nextOpen } : {}),
    };
  }

  const sellerActive = c.db.scalar(
    "SELECT COUNT(*) FROM consignments WHERE seller_id = ? AND status IN ('active', 'expired_pending_pickup')",
    who.resident_id,
  );
  if (sellerActive >= c.params.consignmentMaxActivePerResident) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'consignment_resident_limit',
      say: `每人最多同时在架寄售 ${c.params.consignmentMaxActivePerResident} 件物品，请先等售出或用 take_shelf 取回再挂新件。`,
      data: { active: sellerActive, limit: c.params.consignmentMaxActivePerResident },
    };
  }

  const placeActive = c.db.scalar(
    "SELECT COUNT(*) FROM consignments WHERE place_id = ? AND status IN ('active', 'expired_pending_pickup')",
    p.id,
  );
  if (placeActive >= effCap.maxPerPlace) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'consignment_place_full',
      say: `${p.name}的寄售架已经摆满了（上限 ${effCap.maxPerPlace} 件），稍后再来或换一家店寄售。`,
      data: { active: placeActive, limit: effCap.maxPerPlace },
    };
  }

  if (!input) return null;

  const picked = resolveHeldConsignItem(c, who.resident_id, input);
  if (!picked.ok) return picked.issue;
  const row = picked.row;

  if (row.origin_ref !== null) {
    return { code: 'PRECONDITION_FAILED', reason: 'carried_from_home', say: '从家里带出来的物品不能寄售。' };
  }
  if (row.borrowed_from !== null) {
    return { code: 'PRECONDITION_FAILED', reason: 'item_borrowed', say: '借来的东西不能寄售。' };
  }
  if (isMementoType(row.type)) {
    return { code: 'PRECONDITION_FAILED', reason: 'memento_not_marketable', say: '纪念小物不能寄售。' };
  }
  if (!isStorable(row.type)) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_storable', say: `${itemName(row.type)}是现点饮品，不能寄售。` };
  }
  const band = consignmentPriceBand(c, row.type, row.item_id);
  if (!band) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'zero_cost_not_consignable',
      say: `${itemName(row.type)}是无原价的拾取小物，不能上架寄售。`,
    };
  }
  if (effCap.types !== null && !effCap.types.includes(row.type)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'consignment_type_not_accepted',
      say: `${p.name}的寄售架不收${itemName(row.type)}。`,
      data: { accepted_types: effCap.types },
    };
  }

  const cooldownUntil = relistCooldownUntil(c, who.resident_id, row, at);
  if (cooldownUntil !== null) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'consignment_relist_cooldown',
      say: '这件物品寄售成交未满 24 小时，暂不能再次寄售。',
      until_ms: cooldownUntil,
      data: { until_ms: cooldownUntil, retry_at_ms: cooldownUntil },
    };
  }

  const price = input.price_yen;
  if (typeof price !== 'number' || !Number.isInteger(price) || price <= 0) {
    return {
      code: 'BAD_REQUEST',
      reason: 'bad_price',
      say: `price_yen 必须是正整数空币（${itemName(row.type)}允许价带 ${band.minYen.toLocaleString('en-US')}–${formatKongbi(band.maxYen)}）。`,
      data: { min_yen: band.minYen, max_yen: band.maxYen, base_yen: band.baseYen },
    };
  }
  if (price < band.minYen || price > band.maxYen) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'price_out_of_band',
      say: `标价 ${formatKongbi(price)} 超出${itemName(row.type)}允许的寄售价带（${band.minYen.toLocaleString('en-US')}–${formatKongbi(band.maxYen)}）。`,
      data: { price_yen: price, min_yen: band.minYen, max_yen: band.maxYen, base_yen: band.baseYen },
    };
  }

  return null;
}

/** 执行寄售上架（单事务原子提交）。 */
export function executeConsign(
  c: CityService,
  who: CityResident,
  at: number,
  input: { item_id?: string; item?: string; price_yen: number },
): Record<string, unknown> {
  const issue = preflightConsign(c, who, at, input);
  if (issue) {
    throw new CityError(issue.code, issue.say, issue.reason, {
      ...(issue.data ?? {}),
      ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
    });
  }
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const cap = effectiveConsignmentAtPlace(c, p, at)!;
  const picked = resolveHeldConsignItem(c, who.resident_id, input);
  if (!picked.ok) throw new CityError(picked.issue.code, picked.issue.say, picked.issue.reason);
  const row = picked.row;

  // 把 1 件移入 state='shelf'（复用 items.state='shelf'，不新增状态枚举）：
  //  - 具名实例（instance=1）或单件普通行原地迁移，保留原 item_id；
  //  - 多件堆叠普通行拆出 1 件独立 shelf 行，原堆叠行 quantity -= 1。
  let shelfItemId: string;
  if (row.instance === 1 || row.quantity === 1) {
    shelfItemId = row.item_id;
    c.db.run(
      "UPDATE items SET state = 'shelf', shelf_place_id = ?, shelf_price_yen = ?, visit_id = NULL, updated_at = ? WHERE item_id = ?",
      placeId,
      input.price_yen,
      at,
      shelfItemId,
    );
  } else {
    c.db.run('UPDATE items SET quantity = quantity - 1, updated_at = ? WHERE item_id = ?', at, row.item_id);
    shelfItemId = c.id('it');
    c.db.run(
      `INSERT INTO items(
         item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json,
         borrowed_from, visit_id, state, shelf_place_id, shelf_price_yen, created_at, updated_at
       ) VALUES (?,?,?,1,0,NULL,?,?,NULL,NULL,'shelf',?,?,?,?)`,
      shelfItemId,
      who.resident_id,
      row.type,
      row.origin_json,
      row.meta_json,
      placeId,
      input.price_yen,
      at,
      at,
    );
  }

  c.db.run(
    `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
     VALUES (NULL,?,?,?,NULL,1,'placed',NULL,?,?)`,
    who.resident_id,
    shelfItemId,
    row.type,
    placeId,
    at,
  );

  const consignmentId = c.id('csg');
  const expiresAt = at + c.params.consignmentLeaseMs;
  c.db.run(
    `INSERT INTO consignments(
       consignment_id, item_id, seller_id, place_id, item_type, price_yen, fee_pct,
       status, listed_at, expires_at
     ) VALUES (?,?,?,?,?,?,?,'active',?,?)`,
    consignmentId,
    shelfItemId,
    who.resident_id,
    placeId,
    row.type,
    input.price_yen,
    cap.feePct,
    at,
    expiresAt,
  );

  c.schedule('consign_expire', `consign:${consignmentId}`, expiresAt, { consignmentId });

  return {
    status: 'completed',
    consignment: {
      consignment_id: consignmentId,
      item_id: shelfItemId,
      type: row.type,
      name: itemName(row.type),
      place_id: placeId,
      price_yen: input.price_yen,
      fee_pct: cap.feePct,
      listed_at_ms: at,
      expires_at_ms: expiresAt,
    },
  };
}

/** 将寄售架上的单件物品安全移入目标居民的随身（普通堆叠自动合并防撞 items_plain_stack，具名实例保留原 item_id）。 */
function moveConsignedItemToHeld(
  c: CityService,
  itemRow: ItemRow,
  targetResidentId: string,
  visitId: string | null,
  fate: 'acquired' | 'retrieved',
  counterparty: string,
  at: number,
): string {
  if (itemRow.instance === 1) {
    c.db.run(
      "UPDATE items SET owner_id = ?, state = 'held', visit_id = ?, shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?",
      targetResidentId,
      visitId,
      at,
      itemRow.item_id,
    );
    c.db.run(
      `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
       VALUES (?,?,?,?,NULL,1,?,NULL,?,?)`,
      visitId,
      targetResidentId,
      itemRow.item_id,
      itemRow.type,
      fate,
      counterparty,
      at,
    );
    return itemRow.item_id;
  }

  const existing = c.db.get<ItemRow & Row>(
    "SELECT * FROM items WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'held' AND item_id <> ?",
    targetResidentId,
    itemRow.type,
    itemRow.item_id,
  );
  if (existing) {
    c.db.run(
      'UPDATE items SET quantity = quantity + 1, visit_id = ?, updated_at = ? WHERE item_id = ?',
      visitId,
      at,
      existing.item_id,
    );
    // 原 shelf 行置 quantity=0 且 state='disposed'，既维持 consignments(item_id) 外键又避开 items_plain_stack 唯一索引
    c.db.run(
      "UPDATE items SET quantity = 0, state = 'disposed', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?",
      at,
      itemRow.item_id,
    );
    c.db.run(
      `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
       VALUES (?,?,?,?,NULL,1,?,NULL,?,?)`,
      visitId,
      targetResidentId,
      existing.item_id,
      itemRow.type,
      fate,
      counterparty,
      at,
    );
    return existing.item_id;
  }

  c.db.run(
    "UPDATE items SET owner_id = ?, state = 'held', visit_id = ?, shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?",
    targetResidentId,
    visitId,
    at,
    itemRow.item_id,
  );
  c.db.run(
    `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
     VALUES (?,?,?,?,NULL,1,?,NULL,?,?)`,
    visitId,
    targetResidentId,
    itemRow.item_id,
    itemRow.type,
    fate,
    counterparty,
    at,
  );
  return itemRow.item_id;
}

/** 将寄售架上的单件物品安全移入卖家的家里储物箱（state='space'）或个人储物柜（state='locker'）。 */
function moveConsignedItemToStorage(
  c: CityService,
  itemRow: ItemRow,
  targetState: 'space' | 'locker',
  counterparty: string,
  at: number,
): void {
  if (itemRow.instance === 1) {
    c.db.run(
      'UPDATE items SET state = ?, shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?',
      targetState,
      at,
      itemRow.item_id,
    );
    c.db.run(
      `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
       VALUES (NULL,?,?,?,NULL,1,'stored',NULL,?,?)`,
      itemRow.owner_id,
      itemRow.item_id,
      itemRow.type,
      counterparty,
      at,
    );
    return;
  }

  const existing =
    targetState === 'space'
      ? c.db.get<ItemRow & Row>(
          `SELECT * FROM items
           WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'space' AND quantity > 0 AND item_id <> ?
             AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id)
             AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = items.item_id)
           ORDER BY item_id LIMIT 1`,
          itemRow.owner_id,
          itemRow.type,
          itemRow.item_id,
        )
      : c.db.get<ItemRow & Row>(
          `SELECT * FROM items
           WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'locker' AND quantity > 0 AND item_id <> ?
             AND NOT EXISTS (SELECT 1 FROM locker_deposits d WHERE d.item_id = items.item_id)
           ORDER BY item_id LIMIT 1`,
          itemRow.owner_id,
          itemRow.type,
          itemRow.item_id,
        );
  if (existing) {
    c.db.run('UPDATE items SET quantity = quantity + 1, updated_at = ? WHERE item_id = ?', at, existing.item_id);
    c.db.run(
      "UPDATE items SET quantity = 0, state = 'disposed', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?",
      at,
      itemRow.item_id,
    );
    c.db.run(
      `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
       VALUES (NULL,?,?,?,NULL,1,'stored',NULL,?,?)`,
      itemRow.owner_id,
      existing.item_id,
      itemRow.type,
      counterparty,
      at,
    );
    return;
  }

  c.db.run(
    'UPDATE items SET state = ?, shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?',
    targetState,
    at,
    itemRow.item_id,
  );
  c.db.run(
    `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
     VALUES (NULL,?,?,?,NULL,1,'stored',NULL,?,?)`,
    itemRow.owner_id,
    itemRow.item_id,
    itemRow.type,
    counterparty,
    at,
  );
}

/** 查寄售架上对应传入 item_id / consignment_id / item 的寄售单。 */
export function resolveConsignmentAtPlace(
  c: CityService,
  placeId: string,
  viewerId: string,
  rawSelector: string,
): { ok: true; consignment: ConsignmentRow; itemRow: ItemRow } | { ok: false; issue: ConsignmentIssue } {
  if (!c.economyV25SchemaReady) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'no_such_item', say: '寄售架上没有这件物品。' } };
  }
  const sel = rawSelector.trim();
  if (!sel) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'no_such_item', say: 'take_shelf 需要传 item_id。' } };
  }
  let row = c.db.get<Row>(
    `SELECT * FROM consignments
     WHERE place_id = ? AND (item_id = ? OR consignment_id = ?)
       AND status IN ('active', 'expired_pending_pickup')
     LIMIT 1`,
    placeId,
    sel,
    sel,
  );
  if (!row && itemType(sel)) {
    const matches = c.db.all<Row>(
      `SELECT * FROM consignments
       WHERE place_id = ? AND item_type = ?
         AND (status = 'active' OR (status = 'expired_pending_pickup' AND seller_id = ?))
       ORDER BY listed_at DESC, consignment_id ASC
       LIMIT 5`,
      placeId,
      sel,
      viewerId,
    ).filter((m) => shelfItemVisible(c, m, viewerId));
    if (matches.length === 1) {
      row = matches[0];
    } else if (matches.length > 1) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'ambiguous_item',
          say: `寄售架上有 ${matches.length} 件${itemName(sel)}，请指定具体的 item_id。`,
          data: { candidates: matches.map((m) => String(m.item_id)) },
        },
      };
    }
  }
  if (!row || !shelfItemVisible(c, row, viewerId)) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'no_such_item', say: '寄售架上已经没有这件物品了。' } };
  }
  const consignment = parseConsignmentRow(row);
  if (consignment.status === 'expired_pending_pickup' && consignment.seller_id !== viewerId) {
    return {
      ok: false,
      issue: { code: 'NOT_FOUND', reason: 'no_such_item', say: '这件寄售已到期等待原卖家取回，无法购买。' },
    };
  }
  const itemRow = c.db.get<ItemRow & Row>(
    "SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND shelf_place_id = ? AND quantity = 1",
    consignment.item_id,
    placeId,
  );
  if (!itemRow) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'no_such_item', say: '寄售架上已经没有这件物品了。' } };
  }
  return { ok: true, consignment, itemRow };
}

/** 购买或取回寄售物品的只读 preflight（仅针对寄售地点）。 */
export function preflightConsignmentTake(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawSelector?: string,
): ConsignmentIssue | null {
  if (!c.consignmentEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'consignment_disabled', say: '寄售功能暂未开放。' };
  }
  const placeId = who.place_id!;
  const p = place(placeId)!;
  if (p.wave3StageB && !c.catalogScope(who).includeWave3StageB) {
    return { code: 'NOT_FOUND', reason: 'no_such_place', say: '没有这个地方。' };
  }
  const open = placeOpen(c, p, at);
  if (!open.open) {
    const nextOpen = open.why === 'closed_rain' ? undefined : nextPlaceOpenMs(c, p, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
      say: `${p.name}现在不营业。`,
      ...(nextOpen !== undefined ? { until_ms: nextOpen } : {}),
    };
  }
  if (!rawSelector) return null;

  const found = resolveConsignmentAtPlace(c, placeId, who.resident_id, rawSelector);
  if (!found.ok) return found.issue;
  const { consignment } = found;

  // 卖家本人取回（下架或领回待取过期件）：免手续费、不走转出防刷
  if (consignment.seller_id === who.resident_id) return null;

  if (visit) {
    const fb = visitFundingOf(c, visit);
    if (fb.funding_mode === 'bridge_house_errand' || fb.payer === 'house') {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_errand_spending_forbidden',
        say: '家用差事访问中禁止购买寄售架物品。',
      };
    }
  }

  const can = spendable(c, who, visit);
  if (can.yen < consignment.price_yen) {
    if (wallet(c, who.resident_id).available >= consignment.price_yen) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'return_fare_reserved',
        say: `买了就回不了家：这件寄售要 ${formatKongbi(consignment.price_yen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
        data: {
          price_yen: consignment.price_yen,
          return_reserve_yen: can.returnReserveYen,
          spendable_yen: can.yen,
        },
      };
    }
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'insufficient_funds',
      say: `钱不够：这件寄售要 ${formatKongbi(consignment.price_yen)}，你能花的只有 ${formatKongbi(can.yen)}。`,
      data: { price_yen: consignment.price_yen, spendable_yen: can.yen },
    };
  }

  const seller = c.resident(consignment.seller_id);
  if (!seller) {
    return { code: 'NOT_FOUND', reason: 'no_such_item', say: '卖家信息异常，无法成交。' };
  }
  const itemVal = itemUnitOriginalPriceYen(c, consignment.item_type, consignment.item_id);
  // 防刷双方向检查：买家付现金 → 卖家，卖家出物品 → 买家
  const buyerCheck = checkCrossResidentTransfer(c, {
    from: who,
    to: seller,
    valueYen: consignment.price_yen,
    cashYen: consignment.price_yen,
    extraSameAccountYen: itemVal,
    enforceDailyLimits: true,
    at,
  });
  if (buyerCheck) {
    return {
      code: buyerCheck.code,
      reason: buyerCheck.reason,
      say: buyerCheck.say,
      ...(buyerCheck.until_ms !== undefined ? { until_ms: buyerCheck.until_ms } : {}),
      fix: buyerCheck.fix,
      data: buyerCheck.data,
    };
  }
  const sellerCheck = checkCrossResidentTransfer(c, {
    from: seller,
    to: who,
    valueYen: itemVal,
    cashYen: 0,
    extraSameAccountYen: consignment.price_yen,
    enforceDailyLimits: true,
    at,
  });
  if (sellerCheck) {
    return {
      code: sellerCheck.code,
      reason: sellerCheck.reason,
      say: sellerCheck.say,
      ...(sellerCheck.until_ms !== undefined ? { until_ms: sellerCheck.until_ms } : {}),
      fix: sellerCheck.fix,
      data: sellerCheck.data,
    };
  }
  return null;
}

/** 执行购买或卖家取回寄售物品（单事务原子提交）。 */
export function executeConsignmentTake(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawSelector: string,
): Record<string, unknown> {
  const pre = preflightConsignmentTake(c, who, visit, at, rawSelector);
  if (pre) {
    throw new CityError(pre.code, pre.say, pre.reason, {
      ...(pre.data ?? {}),
      ...(pre.until_ms !== undefined ? { until_ms: pre.until_ms } : {}),
      ...(pre.fix ? { fix: pre.fix } : {}),
    });
  }
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const found = resolveConsignmentAtPlace(c, placeId, who.resident_id, rawSelector);
  if (!found.ok) throw new CityError(found.issue.code, found.issue.say, found.issue.reason);
  const { consignment, itemRow } = found;

  // 1) 卖家本人取回（主动下架或取回过期滞留件）
  if (consignment.seller_id === who.resident_id) {
    const newItemId = moveConsignedItemToHeld(c, itemRow, who.resident_id, visit?.visit_id ?? null, 'retrieved', placeId, at);
    const nextStatus: ConsignmentStatus =
      consignment.status === 'expired_pending_pickup' ? 'picked_up' : 'cancelled';
    c.db.run(
      'UPDATE consignments SET status = ?, resolved_at = ? WHERE consignment_id = ?',
      nextStatus,
      at,
      consignment.consignment_id,
    );
    c.cancelJob(`consign:${consignment.consignment_id}`);
    return {
      status: 'completed',
      mode: 'consignment_retrieve',
      consignment_id: consignment.consignment_id,
      item: {
        item_id: newItemId,
        type: consignment.item_type,
        name: itemName(consignment.item_type),
        instance: itemRow.instance === 1,
      },
      paid_yen: 0,
      purse_yen: wallet(c, who.resident_id).balance,
    };
  }

  // 2) 他人购买：再次双方向强制校验防刷，单事务内完成账本划转 + 物品交割 + 卖家收件箱
  const seller = c.mustResident(consignment.seller_id);
  const itemVal = itemUnitOriginalPriceYen(c, consignment.item_type, consignment.item_id);
  assertCrossResidentTransfer(c, {
    from: who,
    to: seller,
    valueYen: consignment.price_yen,
    cashYen: consignment.price_yen,
    extraSameAccountYen: itemVal,
    enforceDailyLimits: true,
    at,
  });
  assertCrossResidentTransfer(c, {
    from: seller,
    to: who,
    valueYen: itemVal,
    cashYen: 0,
    extraSameAccountYen: consignment.price_yen,
    enforceDailyLimits: true,
    at,
  });

  const feeYen = Math.floor((consignment.price_yen * consignment.fee_pct) / 100);
  const sellerNet = consignment.price_yen - feeYen;
  const causeKey = `consign:${consignment.item_id}:${c.id('tx')}`;
  const buyerAcct = purseOf(who.resident_id);
  const sellerAcct = purseOf(seller.resident_id);
  const entries: [string, number][] = [[buyerAcct, -consignment.price_yen]];
  if (sellerNet > 0) entries.push([sellerAcct, sellerNet]);
  if (feeYen > 0) entries.push([SHOPS, feeYen]);

  ledger(
    c,
    causeKey,
    'consign',
    `寄售：${itemName(consignment.item_type)}`,
    entries,
    visit?.visit_id ?? null,
  );
  if (visit) {
    linkVisitLedger(c, causeKey, [{ visitId: visit.visit_id, accountId: buyerAcct, role: 'consignment_buy' }], at);
    outboxPurchase(c, visit, at, {
      what: `寄售：${itemName(consignment.item_type)}`,
      yen: -consignment.price_yen,
      detail: { place: placeId, consignment_id: consignment.consignment_id, item_id: consignment.item_id },
    });
  }

  const newItemId = moveConsignedItemToHeld(c, itemRow, who.resident_id, visit?.visit_id ?? null, 'acquired', placeId, at);
  c.db.run(
    `UPDATE consignments
     SET status = 'sold', buyer_id = ?, fee_yen = ?, seller_net_yen = ?, sold_at = ?, resolved_at = ?, cause_key = ?
     WHERE consignment_id = ?`,
    who.resident_id,
    feeYen,
    sellerNet,
    at,
    at,
    causeKey,
    consignment.consignment_id,
  );
  c.cancelJob(`consign:${consignment.consignment_id}`);

  const noticeText = `你在${p.name}寄售的${itemName(consignment.item_type)}以 ${formatKongbi(consignment.price_yen)} 成交（抽成 ${formatKongbi(feeYen)}，实得 ${formatKongbi(sellerNet)}）。`;
  addInboxItem(c, {
    residentId: seller.resident_id,
    kind: 'consignment_sold',
    fromResidentId: who.resident_id,
    fromName: who.name,
    placeId,
    summary: noticeText,
    refKind: 'consignment',
    refId: consignment.consignment_id,
    bodyText: noticeText,
    untrusted: true,
    createdAt: at,
  });

  c.emitTo(
    [seller.resident_id],
    'consignment_sold',
    {
      consignment_id: consignment.consignment_id,
      item_id: consignment.item_id,
      type: consignment.item_type,
      name: itemName(consignment.item_type),
      place: placeId,
      place_name: p.name,
      buyer_name: who.name,
      price_yen: consignment.price_yen,
      fee_yen: feeYen,
      seller_net_yen: sellerNet,
    },
    at,
  );

  return {
    status: 'completed',
    mode: 'consignment',
    consignment_id: consignment.consignment_id,
    item: {
      item_id: newItemId,
      type: consignment.item_type,
      name: itemName(consignment.item_type),
      instance: itemRow.instance === 1,
    },
    paid_yen: consignment.price_yen,
    fee_yen: feeYen,
    seller_net_yen: sellerNet,
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

/** 统计卖家家里储物箱当前占用条目数与总件数（不含陈设位与茶屋竞拍）。 */
function homeBoxUsage(c: CityService, residentId: string): { entries: number; qty: number } {
  const rows = c.db.all<{ quantity: number } & Row>(
    `SELECT quantity FROM items
     WHERE owner_id = ? AND state = 'space' AND quantity > 0
       AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id)
       AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = items.item_id)`,
    residentId,
  );
  return {
    entries: rows.length,
    qty: rows.reduce((sum, r) => sum + Number(r.quantity), 0),
  };
}

/**
 * 寄售到期（consign_expire 定时作业，在单事务内执行）：
 *  1. 若卖家有有效住处且家里储物箱未满 → 退回家里储物箱（state='space'）；
 *  2. 否则若车站个人储物柜未满 → 退回个人储物柜（state='locker'）；
 *  3. 若柜满 → 保留在原店铺（state='shelf'，status='expired_pending_pickup'）等卖家用 take_shelf 取回，绝不进 lost_found！
 */
export function expireConsignment(c: CityService, consignmentId: string, at: number): void {
  if (!c.economyV25SchemaReady) return;
  const raw = c.db.get<Row>('SELECT * FROM consignments WHERE consignment_id = ?', consignmentId);
  if (!raw) return;
  const g = parseConsignmentRow(raw);
  if (g.status !== 'active') return;

  const itemRow = c.db.get<ItemRow & Row>(
    "SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND quantity > 0",
    g.item_id,
  );
  if (!itemRow) {
    c.db.run("UPDATE consignments SET status = 'cancelled', resolved_at = ? WHERE consignment_id = ?", at, g.consignment_id);
    return;
  }

  const p = place(g.place_id);
  const placeName = p?.name ?? g.place_id;
  const itemLabel = itemName(g.item_type);

  // 1) 有有效住处 → 优先退家里储物箱
  const activeHome = c.housingSchemaReady ? activeResidenceOf(c, g.seller_id) : undefined;
  if (activeHome) {
    const usage = homeBoxUsage(c, g.seller_id);
    if (usage.entries < c.params.maxHomeBoxEntries && usage.qty + 1 <= c.params.maxHomeBoxQty) {
      moveConsignedItemToStorage(c, itemRow, 'space', g.place_id, at);
      c.db.run(
        "UPDATE consignments SET status = 'expired_returned_home', resolved_at = ? WHERE consignment_id = ?",
        at,
        g.consignment_id,
      );
      const summary = `你在${placeName}寄售的${itemLabel}已到期未售出，已自动退回你的家里储物箱。`;
      addInboxItem(c, {
        residentId: g.seller_id,
        kind: 'system_notice',
        placeId: g.place_id,
        summary,
        refKind: 'consignment',
        refId: g.consignment_id,
        bodyText: summary,
        untrusted: false,
        createdAt: at,
        allowDrain: true,
      });
      return;
    }
  }

  // 2) 无住处或家里箱满 → 退车站个人储物柜
  const personalLocker = lockerItems(c, g.seller_id);
  const lockerEntries = personalLocker.length;
  const lockerQty = personalLocker.reduce((sum, i) => sum + i.quantity, 0);
  if (lockerEntries < c.params.maxLockerEntries && lockerQty + 1 <= c.params.maxLockerQty) {
    moveConsignedItemToStorage(c, itemRow, 'locker', g.place_id, at);
    c.db.run(
      "UPDATE consignments SET status = 'expired_returned_locker', resolved_at = ? WHERE consignment_id = ?",
      at,
      g.consignment_id,
    );
    const summary = `你在${placeName}寄售的${itemLabel}已到期未售出，已自动退回你的车站个人储物柜。`;
    addInboxItem(c, {
      residentId: g.seller_id,
      kind: 'system_notice',
      placeId: g.place_id,
      summary,
      refKind: 'consignment',
      refId: g.consignment_id,
      bodyText: summary,
      untrusted: false,
      createdAt: at,
      allowDrain: true,
    });
    return;
  }

  // 3) 柜满 → 留店待卖家取回（绝不进 lost_found！）
  c.db.run(
    "UPDATE consignments SET status = 'expired_pending_pickup', resolved_at = ? WHERE consignment_id = ?",
    at,
    g.consignment_id,
  );
  const summary = `你在${placeName}寄售的${itemLabel}已到期，但储物箱与储物柜均已满，物品暂留店内等待你前往用 take_shelf 取回。`;
  addInboxItem(c, {
    residentId: g.seller_id,
    kind: 'system_notice',
    placeId: g.place_id,
    summary,
    refKind: 'consignment',
    refId: g.consignment_id,
    bodyText: summary,
    untrusted: false,
    createdAt: at,
    allowDrain: true,
  });
}

/** 居民注销冻结前（owner-manage#finalizeResidentDeletion）强制下架其所有在架/待领寄售并退回物品。 */
export function cancelResidentConsignmentsForDeletion(c: CityService, residentId: string, at: number): number {
  if (!c.economyV25SchemaReady) return 0;
  const rows = c.db.all<Row>(
    "SELECT * FROM consignments WHERE seller_id = ? AND status IN ('active', 'expired_pending_pickup')",
    residentId,
  );
  let count = 0;
  for (const raw of rows) {
    const g = parseConsignmentRow(raw);
    const itemRow = c.db.get<ItemRow & Row>("SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND quantity > 0", g.item_id);
    if (itemRow) {
      moveConsignedItemToStorage(c, itemRow, 'locker', g.place_id, at);
    }
    c.db.run("UPDATE consignments SET status = 'cancelled', resolved_at = ? WHERE consignment_id = ?", at, g.consignment_id);
    c.cancelJob(`consign:${g.consignment_id}`);
    count += 1;
  }
  return count;
}

/** world_query what="consignments"：浏览全城（或指定店铺）当前在架寄售物品。 */
export function queryConsignments(
  c: CityService,
  who: CityResident | undefined,
  placeFilter?: string,
  viewer: Pick<CityResident, 'origin'> | undefined = who,
): {
  shops: Array<{
    place_id: string;
    place_name: string;
    area: string;
    fee_pct: number;
    accepted_types: readonly string[];
    items: ConsignmentShelfViewItem[];
  }>;
  my_active_count?: number;
  max_per_resident: number;
} {
  const now = c.now();
  const capPlaces = placesWithCapability('consignment', c.publicPlaceFilter(viewer));
  const seenIds = new Set<string>();
  const shops: Array<{
    place_id: string;
    place_name: string;
    area: string;
    fee_pct: number;
    accepted_types: readonly string[];
    max_slots?: number;
    items: ConsignmentShelfViewItem[];
  }> = [];
  for (const { place: p, capability } of capPlaces) {
    if (placeFilter && p.id !== placeFilter && p.area !== placeFilter) continue;
    seenIds.add(p.id);
    const eff = effectiveConsignmentAtPlace(c, p, now, viewer);
    const maxSlots = eff?.maxPerPlace ?? c.params.consignmentMaxPerPlace;
    shops.push({
      place_id: p.id,
      place_name: p.name,
      area: p.area,
      fee_pct: capability.feePct,
      accepted_types: capability.types,
      ...(eff && eff.maxPerPlace > c.params.consignmentMaxPerPlace ? { max_slots: maxSlots } : {}),
      items: listConsignmentsAtPlace(c, p.id, who?.resident_id, maxSlots, viewer),
    });
  }
  if (c.calendarEffective) {
    for (const inst of activeCalendarInstancesAt(c, now, viewer)) {
      if (!inst.effects.consignmentSlotBonus || seenIds.has(inst.placeId)) continue;
      const p = place(inst.placeId);
      if (!p || (placeFilter && p.id !== placeFilter && p.area !== placeFilter)) continue;
      const eff = effectiveConsignmentAtPlace(c, p, now, viewer);
      if (!eff) continue;
      seenIds.add(p.id);
      shops.push({
        place_id: p.id,
        place_name: p.name,
        area: p.area,
        fee_pct: eff.feePct,
        accepted_types: eff.types ?? ['*'],
        max_slots: eff.maxPerPlace,
        items: listConsignmentsAtPlace(c, p.id, who?.resident_id, eff.maxPerPlace, viewer),
      });
    }
  }
  const myActiveCount =
    who && c.economyV25SchemaReady
      ? c.db.scalar(
          "SELECT COUNT(*) FROM consignments WHERE seller_id = ? AND status IN ('active', 'expired_pending_pickup')",
          who.resident_id,
        )
      : undefined;
  return {
    shops,
    ...(myActiveCount !== undefined ? { my_active_count: myActiveCount } : {}),
    max_per_resident: c.params.consignmentMaxActivePerResident,
  };
}

export function installConsignment(c: CityService): void {
  c.jobHandlers.set('consign_expire', (payload, _job, now) => {
    expireConsignment(c, String(payload.consignmentId ?? ''), now);
  });
  c.hooks.recover.push(() => {
    if (!c.economyV25SchemaReady) return;
    const rows = c.db.all<{ consignment_id: string; expires_at: number } & Row>(
      "SELECT consignment_id, expires_at FROM consignments WHERE status = 'active'",
    );
    for (const r of rows) {
      c.schedule('consign_expire', `consign:${r.consignment_id}`, Number(r.expires_at), {
        consignmentId: String(r.consignment_id),
      });
    }
  });
}

/** 对账核对：活跃寄售必须具备待跑 consign_expire 作业、物品确在 shelf、已售寄售必有账本分录、绝无寄售进入 lost_found。 */
export function checkConsignmentReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.economyV25SchemaReady) return;
  const openRows = c.db.all<Row & { item_state: string | null; item_qty: number | null; pending_jobs: number }>(
    `SELECT g.consignment_id, g.item_id, g.status, g.place_id,
            i.state AS item_state, i.quantity AS item_qty,
            (SELECT COUNT(*) FROM scheduled_jobs j WHERE j.dedupe_key = 'consign:' || g.consignment_id AND j.status = 'pending') AS pending_jobs
     FROM consignments g
     LEFT JOIN items i ON i.item_id = g.item_id
     WHERE g.status IN ('active', 'expired_pending_pickup')`,
  );
  for (const r of openRows) {
    if (String(r.item_state ?? '') !== 'shelf' || Number(r.item_qty ?? 0) !== 1) {
      err('consignment_item_state_mismatch', {
        consignment_id: r.consignment_id,
        item_id: r.item_id,
        status: r.status,
        item_state: r.item_state ?? null,
        item_qty: r.item_qty ?? null,
      });
    }
    if (String(r.status) === 'active' && Number(r.pending_jobs) !== 1) {
      err('consignment_missing_expire_job', {
        consignment_id: r.consignment_id,
        pending_jobs: Number(r.pending_jobs),
      });
    }
  }
  const lostFoundConsignments = c.db.all<{ consignment_id: string; item_id: string } & Row>(
    `SELECT g.consignment_id, g.item_id
     FROM consignments g
     JOIN items i ON i.item_id = g.item_id
     WHERE g.status IN ('expired_returned_home', 'expired_returned_locker', 'expired_pending_pickup')
       AND i.state = 'lost_found'`,
  );
  for (const r of lostFoundConsignments) {
    err('consignment_in_lost_found', { consignment_id: r.consignment_id, item_id: r.item_id });
  }
  const soldMissingLedger = c.db.all<{ consignment_id: string; cause_key: string | null } & Row>(
    `SELECT g.consignment_id, g.cause_key
     FROM consignments g
     WHERE g.status = 'sold'
       AND (g.cause_key IS NULL OR NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.cause_key = g.cause_key AND t.kind = 'consign'))`,
  );
  for (const r of soldMissingLedger) {
    err('consignment_missing_ledger', { consignment_id: r.consignment_id, cause_key: r.cause_key ?? null });
  }
}
