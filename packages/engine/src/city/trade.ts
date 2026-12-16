/**
 * 晴空都 V2.5（§4.5）：同地点结构化当面交易（offer / accept_offer / decline_offer / cancel_offer）。
 *
 * 铁律与边界：
 *  - 纯结构化「给什么（yen / items）、要什么（yen / items）」，严禁任何自由文本附言字段（防提示词注入与内容审计缺口）；
 *  - 双方必须在同一地点、在城且不在途、均未进入 returning；家用差事（bridge_house_errand）禁止交易；
 *  - 报价默认 5 分钟过期（offer_expire 定时作业，进 MUST_COMPLETE_JOBS）；任一方离场/掉线/进入 returning 经 departPlace 钩子自动取消；
 *  - accept_offer 在单个 SQLite 事务内原子完成：双方向复核物品与可用余额 → 双方向走 transfer-guard.ts 防刷检查 →
 *    物品交换（transferItems）+ 净现金划转（ledger 原因键 offer:<offer_id>）+ 写 visit_ledger_links 关联双方室友访问。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { runningActivity } from './activities.js';
import { itemName, itemType, place } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, type CityErrorCode } from './errors.js';
import { canViewOwnerInRoom } from './owner-dates.js';
import {
  heldItems,
  ledger,
  linkVisitLedger,
  purseOf,
  transferItems,
  wallet,
  type ItemRow,
} from './ledger.js';
import type { CityResident, CityService } from './service.js';
import {
  assertCrossResidentTransfer,
  checkCrossResidentTransfer,
  estimateHeldItemsOriginalValue,
  itemUnitOriginalPriceYen,
} from './transfer-guard.js';
import { runningTrip, spendable } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { openVisitOf, type VisitRow } from './visits.js';
import { visitFundingOf } from './wallet-migration.js';

export type TradeOfferStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';

export interface TradeItemSpec {
  item_id?: string;
  item?: string;
  qty: number;
}

export interface TradeSideSpec {
  yen: number;
  items: TradeItemSpec[];
}

export interface TradeOfferRow {
  offer_id: string;
  proposer_id: string;
  recipient_id: string;
  place_id: string;
  give_yen: number;
  give_items_json: string;
  want_yen: number;
  want_items_json: string;
  status: TradeOfferStatus;
  cancel_reason: string | null;
  cause_key: string | null;
  created_at: number;
  expires_at: number;
  resolved_at: number | null;
}

export interface TradeIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string;
  data?: Record<string, unknown>;
}

export interface TradeOfferView {
  offer_id: string;
  role: 'proposer' | 'recipient';
  counterparty_id: string;
  counterparty_name: string;
  place_id: string;
  give: { yen: number; items: Array<{ item_id?: string; type?: string; name: string; qty: number }> };
  want: { yen: number; items: Array<{ item_id?: string; type?: string; name: string; qty: number }> };
  status: TradeOfferStatus;
  created_at_ms: number;
  expires_at_ms: number;
}

const MAX_TRADE_YEN = 500_000;
const MAX_ITEMS_PER_SIDE = 5;
const MAX_QTY_PER_LINE = 20;

const FORBIDDEN_FREE_TEXT_KEYS = ['note', 'text', 'message', 'memo', 'comment', 'title', 'remark', 'reason'] as const;

function parseTradeOfferRow(row: Row): TradeOfferRow {
  return {
    offer_id: String(row.offer_id),
    proposer_id: String(row.proposer_id),
    recipient_id: String(row.recipient_id),
    place_id: String(row.place_id),
    give_yen: Number(row.give_yen),
    give_items_json: String(row.give_items_json ?? '[]'),
    want_yen: Number(row.want_yen),
    want_items_json: String(row.want_items_json ?? '[]'),
    status: String(row.status) as TradeOfferStatus,
    cancel_reason: row.cancel_reason === null || row.cancel_reason === undefined ? null : String(row.cancel_reason),
    cause_key: row.cause_key === null || row.cause_key === undefined ? null : String(row.cause_key),
    created_at: Number(row.created_at),
    expires_at: Number(row.expires_at),
    resolved_at: row.resolved_at === null || row.resolved_at === undefined ? null : Number(row.resolved_at),
  };
}

/** 拒绝任何自由文本附言字段（防跨玩家未审计文本注入）。 */
export function assertNoTradeFreeText(raw: Record<string, unknown>): TradeIssue | null {
  for (const k of FORBIDDEN_FREE_TEXT_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) {
      return {
        code: 'BAD_REQUEST',
        reason: 'no_free_text_allowed',
        say: '当面交易仅支持结构化物品与金额（give / want），不允许附带自由文本。',
      };
    }
  }
  for (const sideKey of ['give', 'want']) {
    const side = raw[sideKey];
    if (side && typeof side === 'object' && !Array.isArray(side)) {
      const rec = side as Record<string, unknown>;
      for (const k of FORBIDDEN_FREE_TEXT_KEYS) {
        if (rec[k] !== undefined && rec[k] !== null) {
          return {
            code: 'BAD_REQUEST',
            reason: 'no_free_text_allowed',
            say: '当面交易仅支持结构化物品与金额（give / want），不允许附带自由文本。',
          };
        }
      }
    }
  }
  return null;
}

function parseTradeSide(
  raw: unknown,
  label: string,
): { ok: true; side: TradeSideSpec } | { ok: false; issue: TradeIssue } {
  if (raw === undefined || raw === null) {
    return { ok: true, side: { yen: 0, items: [] } };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'bad_trade_offer', say: `${label} 必须是包含 yen 与 items 的对象。` },
    };
  }
  const rec = raw as Record<string, unknown>;
  let yen = 0;
  if (rec.yen !== undefined && rec.yen !== null) {
    if (typeof rec.yen !== 'number' || !Number.isInteger(rec.yen) || rec.yen < 0 || rec.yen > MAX_TRADE_YEN) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_amount',
          say: `${label}.yen 必须是 0 到 ${MAX_TRADE_YEN} 的整数空币。`,
        },
      };
    }
    yen = rec.yen;
  }

  const items: TradeItemSpec[] = [];
  if (rec.items !== undefined && rec.items !== null) {
    if (!Array.isArray(rec.items)) {
      return {
        ok: false,
        issue: { code: 'BAD_REQUEST', reason: 'bad_trade_offer', say: `${label}.items 必须是物品条目数组。` },
      };
    }
    if (rec.items.length > MAX_ITEMS_PER_SIDE) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_trade_offer',
          say: `单侧最多包含 ${MAX_ITEMS_PER_SIDE} 项物品。`,
        },
      };
    }
    for (const entry of rec.items) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return {
          ok: false,
          issue: { code: 'BAD_REQUEST', reason: 'bad_trade_offer', say: `${label}.items 每项必须是对象。` },
        };
      }
      const er = entry as Record<string, unknown>;
      const rawId = typeof er.item_id === 'string' ? er.item_id.trim() : '';
      const rawItem = typeof er.item === 'string' ? er.item.trim() : '';
      if (!rawId && !rawItem) {
        return {
          ok: false,
          issue: { code: 'BAD_REQUEST', reason: 'no_such_item', say: `${label}.items 每项需要传 item_id 或 item。` },
        };
      }
      if (!rawId && !itemType(rawItem)) {
        return {
          ok: false,
          issue: { code: 'BAD_REQUEST', reason: 'no_such_item', say: `不认识物品类型 ${rawItem}。` },
        };
      }
      const rawQty = er.qty === undefined || er.qty === null ? 1 : er.qty;
      if (typeof rawQty !== 'number' || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > MAX_QTY_PER_LINE) {
        return {
          ok: false,
          issue: { code: 'BAD_REQUEST', reason: 'bad_quantity', say: `物品数量必须是 1 到 ${MAX_QTY_PER_LINE} 的整数。` },
        };
      }
      items.push({
        ...(rawId ? { item_id: rawId } : {}),
        ...(rawItem ? { item: rawItem } : {}),
        qty: rawQty,
      });
    }
  }
  return { ok: true, side: { yen, items } };
}

/** 校验某位居民身上是否具备一整侧所需物品（支持同一物品类型多条叠加，且严格排除借来物）。 */
function checkResidentHoldsSideItems(
  c: CityService,
  residentId: string,
  items: readonly TradeItemSpec[],
  ownerLabel: string,
): { ok: true; totalValueYen: number } | { ok: false; issue: TradeIssue } {
  if (items.length === 0) return { ok: true, totalValueYen: 0 };
  const held = heldItems(c, residentId);
  const remaining = new Map<string, { row: ItemRow; left: number }>(
    held.map((row) => [row.item_id, { row, left: row.quantity }]),
  );
  let totalValueYen = 0;

  for (const spec of items) {
    if (spec.item_id) {
      const slot = remaining.get(spec.item_id);
      if (!slot || slot.left < spec.qty) {
        return {
          ok: false,
          issue: {
            code: 'PRECONDITION_FAILED',
            reason: 'not_enough_items',
            say: `${ownerLabel}身上没有足够数量的目标物品（${spec.item_id}）。`,
          },
        };
      }
      if (slot.row.borrowed_from !== null) {
        return {
          ok: false,
          issue: {
            code: 'PRECONDITION_FAILED',
            reason: 'item_borrowed',
            say: '借来的东西不能拿来当面交易。',
          },
        };
      }
      slot.left -= spec.qty;
      totalValueYen += itemUnitOriginalPriceYen(c, slot.row.type, slot.row.item_id) * spec.qty;
    } else {
      const t = spec.item!;
      const candidates = held.filter((r) => r.type === t);
      const nonBorrowed = candidates.filter((r) => r.borrowed_from === null);
      const avail = nonBorrowed.reduce((sum, r) => sum + (remaining.get(r.item_id)?.left ?? 0), 0);
      if (avail < spec.qty) {
        const allAvail = candidates.reduce((sum, r) => sum + (remaining.get(r.item_id)?.left ?? 0), 0);
        if (allAvail >= spec.qty) {
          return {
            ok: false,
            issue: {
              code: 'PRECONDITION_FAILED',
              reason: 'item_borrowed',
              say: '借来的东西不能拿来当面交易。',
            },
          };
        }
        return {
          ok: false,
          issue: {
            code: 'PRECONDITION_FAILED',
            reason: 'not_enough_items',
            say: `${ownerLabel}身上没有足够的${itemName(t)}（需要 ${spec.qty} 件）。`,
          },
        };
      }
      let need = spec.qty;
      for (const r of nonBorrowed) {
        if (need <= 0) break;
        const slot = remaining.get(r.item_id)!;
        const take = Math.min(need, slot.left);
        if (take <= 0) continue;
        slot.left -= take;
        totalValueYen += itemUnitOriginalPriceYen(c, r.type, r.item_id) * take;
        need -= take;
      }
    }
  }
  return { ok: true, totalValueYen };
}

/** 估算需求侧物品折算原价（即使发起方尚未验对方背包也能预估，用于报价阶段防刷检查）。 */
function estimateSpecItemsValue(c: CityService, holderId: string, items: readonly TradeItemSpec[]): number {
  let total = 0;
  for (const spec of items) {
    if (spec.item_id) {
      total += estimateHeldItemsOriginalValue(c, holderId, { itemId: spec.item_id }, spec.qty);
    } else if (spec.item) {
      total += itemUnitOriginalPriceYen(c, spec.item) * spec.qty;
    }
  }
  return total;
}

function isResidentReturning(c: CityService, resident: CityResident): boolean {
  if (resident.origin !== 'house') return false;
  const v = openVisitOf(c, resident.resident_id);
  return Boolean(v && v.state === 'returning');
}

function isResidentHouseErrand(c: CityService, resident: CityResident, visit?: VisitRow | null): boolean {
  const v = visit !== undefined ? visit : resident.origin === 'house' ? openVisitOf(c, resident.resident_id) : null;
  if (!v) return false;
  const fb = visitFundingOf(c, v);
  return fb.funding_mode === 'bridge_house_errand' || fb.payer === 'house';
}

function isResidentRestrictedFromTrading(r: CityResident, at: number): boolean {
  if (r.lifecycle_status === 'deleted' || r.lifecycle_status === 'pending_deletion') return true;
  if (r.owner_paused_at !== null && r.owner_paused_at !== undefined) return true;
  if (r.status === 'banned' || r.status === 'suspended') return true;
  void at;
  return false;
}

function formatSideForView(c: CityService, side: TradeSideSpec): TradeOfferView['give'] {
  return {
    yen: side.yen,
    items: side.items.map((it) => {
      let type = it.item;
      if (!type && it.item_id) {
        const row = c.db.get<{ type: string }>('SELECT type FROM items WHERE item_id = ?', it.item_id);
        type = row?.type;
      }
      return {
        ...(it.item_id ? { item_id: it.item_id } : {}),
        ...(type ? { type } : {}),
        name: type ? itemName(type) : (it.item_id ?? '物品'),
        qty: it.qty,
      };
    }),
  };
}

/** 投影居民当前关联的待处理当面交易报价（发出与收到的 pending 报价，供视图与 world_query）。 */
export function pendingTradeOffersFor(c: CityService, residentId: string, at: number): TradeOfferView[] {
  if (!c.tradeEffective) return [];
  const rows = c.db.all<Row>(
    `SELECT * FROM trade_offers
     WHERE status = 'pending' AND expires_at > ?
       AND (proposer_id = ? OR recipient_id = ?)
     ORDER BY created_at DESC, offer_id ASC
     LIMIT 10`,
    at,
    residentId,
    residentId,
  );
  return rows.map((raw) => {
    const o = parseTradeOfferRow(raw);
    const isProposer = o.proposer_id === residentId;
    const otherId = isProposer ? o.recipient_id : o.proposer_id;
    const other = c.resident(otherId);
    const giveItems = parseJson<TradeItemSpec[]>(o.give_items_json, []);
    const wantItems = parseJson<TradeItemSpec[]>(o.want_items_json, []);
    return {
      offer_id: o.offer_id,
      role: isProposer ? 'proposer' : 'recipient',
      counterparty_id: otherId,
      counterparty_name: other?.name ?? otherId,
      place_id: o.place_id,
      give: formatSideForView(c, { yen: o.give_yen, items: giveItems }),
      want: formatSideForView(c, { yen: o.want_yen, items: wantItems }),
      status: o.status,
      created_at_ms: o.created_at,
      expires_at_ms: o.expires_at,
    };
  });
}

/** 发起当面交易（offer）只读 preflight。 */
export function preflightOffer(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawInput?: Record<string, unknown>,
): TradeIssue | null {
  if (!c.tradeEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'trade_disabled', say: '当面交易功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!who.place_id || who.trip_id !== null) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到达同一地点后再发起当面交易。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  if (runningActivity(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'busy', say: '你正在进行其他活动，完成后再发起当面交易。' };
  }
  if (getActiveVenueSeat(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'already_seated', say: '你正坐在牌桌边，先离桌再交易。' };
  }
  if (isResidentReturning(c, who)) {
    return { code: 'PRECONDITION_FAILED', reason: 'returning', say: '正在回家途中，不能发起新的当面交易。' };
  }
  if (isResidentHouseErrand(c, who, visit)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_errand_spending_forbidden',
      say: '家用买菜差事外出期间不能参与当面交易。',
    };
  }

  const pendingOut = c.db.scalar(
    "SELECT COUNT(*) FROM trade_offers WHERE proposer_id = ? AND status = 'pending' AND expires_at > ?",
    who.resident_id,
    at,
  );
  if (pendingOut >= c.params.tradeMaxPendingPerResident) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'trade_offer_limit',
      say: `你最多同时保留 ${c.params.tradeMaxPendingPerResident} 笔待回应的当面交易报价，请先取消或等待过期。`,
    };
  }

  if (!rawInput) return null;

  const freeTextErr = assertNoTradeFreeText(rawInput);
  if (freeTextErr) return freeTextErr;

  const toId = typeof rawInput.to === 'string' ? rawInput.to.trim() : '';
  if (!toId) {
    return { code: 'BAD_REQUEST', reason: 'no_such_resident', say: '请指定交易对象的居民编号（to）。' };
  }
  if (toId === who.resident_id) {
    return { code: 'BAD_REQUEST', reason: 'cannot_trade_self', say: '不能和自己发起当面交易。' };
  }
  const curPlace = place(who.place_id);
  if (curPlace?.hidden && (!curPlace.privateRoomOf || !canViewOwnerInRoom(c, curPlace.id, who.resident_id))) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_here',
      say: '对方此刻不在这个地点，双方必须在同一处才能当面交易。',
    };
  }
  const target = c.resident(toId);
  if (!target || target.in_city !== 1 || target.trip_id !== null || target.place_id !== who.place_id) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_here',
      say: '对方此刻不在这个地点，双方必须在同一处才能当面交易。',
    };
  }
  if (isResidentRestrictedFromTrading(target, at)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'counterparty_unavailable',
      say: '对方当前处于暂停、受限或注销状态，无法发起交易。',
    };
  }
  if (isResidentReturning(c, target)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'counterparty_returning',
      say: '对方已经在回家途中，不能再发起新的当面交易。',
    };
  }
  if (isResidentHouseErrand(c, target)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_errand_spending_forbidden',
      say: '对方正在执行家用买菜差事，不能参与当面交易。',
    };
  }

  const parsedGive = parseTradeSide(rawInput.give, 'give');
  if (!parsedGive.ok) return parsedGive.issue;
  const parsedWant = parseTradeSide(rawInput.want, 'want');
  if (!parsedWant.ok) return parsedWant.issue;

  const give = parsedGive.side;
  const want = parsedWant.side;
  if (give.yen === 0 && give.items.length === 0 && want.yen === 0 && want.items.length === 0) {
    return {
      code: 'BAD_REQUEST',
      reason: 'empty_trade_offer',
      say: '交易报价不能两边都是空的，请至少填写 give 或 want 中的金额或物品。',
    };
  }

  if (give.yen > 0) {
    const can = spendable(c, who, visit);
    if (can.yen < give.yen) {
      if (wallet(c, who.resident_id).available >= give.yen) {
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'return_fare_reserved',
          say: `出这笔钱就回不了家：报价要付 ${formatKongbi(give.yen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
          data: { price_yen: give.yen, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen },
        };
      }
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'insufficient_funds',
        say: `可用余额不足：报价要付 ${formatKongbi(give.yen)}，你能花的只有 ${formatKongbi(can.yen)}。`,
        data: { price_yen: give.yen, spendable_yen: can.yen },
      };
    }
  }

  const giveItemsCheck = checkResidentHoldsSideItems(c, who.resident_id, give.items, '你');
  if (!giveItemsCheck.ok) return giveItemsCheck.issue;

  const netGiveCash = Math.max(0, give.yen - want.yen);
  const netWantCash = Math.max(0, want.yen - give.yen);
  const wantItemsEst = estimateSpecItemsValue(c, target.resident_id, want.items);

  // 报价阶段即做防刷预检（阻止明显违规的 24h 锁、禁转 human、日上限报价）
  const outGuard = checkCrossResidentTransfer(c, {
    from: who,
    to: target,
    valueYen: giveItemsCheck.totalValueYen + netGiveCash,
    cashYen: netGiveCash,
    extraSameAccountYen: wantItemsEst + netWantCash,
    enforceDailyLimits: true,
    at,
  });
  if (outGuard) {
    return {
      code: outGuard.code,
      reason: outGuard.reason,
      say: outGuard.say,
      ...(outGuard.until_ms !== undefined ? { until_ms: outGuard.until_ms } : {}),
      fix: outGuard.fix,
      data: outGuard.data,
    };
  }
  const inGuard = checkCrossResidentTransfer(c, {
    from: target,
    to: who,
    valueYen: wantItemsEst + netWantCash,
    cashYen: netWantCash,
    extraSameAccountYen: giveItemsCheck.totalValueYen + netGiveCash,
    enforceDailyLimits: true,
    at,
  });
  if (inGuard) {
    return {
      code: inGuard.code,
      reason: inGuard.reason,
      say: inGuard.say,
      ...(inGuard.until_ms !== undefined ? { until_ms: inGuard.until_ms } : {}),
      fix: inGuard.fix,
      data: inGuard.data,
    };
  }

  return null;
}

/** 发起当面交易报价（单事务创建 trade_offers + 排程 5 分钟 offer_expire）。 */
export function executeOffer(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawInput: Record<string, unknown>,
): Record<string, unknown> {
  const issue = preflightOffer(c, who, visit, at, rawInput);
  if (issue) {
    throw new CityError(issue.code, issue.say, issue.reason, {
      ...(issue.data ?? {}),
      ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
      ...(issue.fix ? { fix: issue.fix } : {}),
    });
  }
  const toId = String(rawInput.to).trim();
  const target = c.mustResident(toId);
  const placeId = who.place_id!;
  const give = parseTradeSide(rawInput.give, 'give');
  const want = parseTradeSide(rawInput.want, 'want');
  if (!give.ok || !want.ok) {
    throw new CityError('BAD_REQUEST', '交易报价参数不合法。', 'bad_trade_offer');
  }

  const offerId = c.id('trd');
  const expiresAt = at + c.params.tradeOfferTtlMs;
  c.db.run(
    `INSERT INTO trade_offers(
       offer_id, proposer_id, recipient_id, place_id,
       give_yen, give_items_json, want_yen, want_items_json,
       status, created_at, expires_at
     ) VALUES (?,?,?,?,?,?,?,?,'pending',?,?)`,
    offerId,
    who.resident_id,
    target.resident_id,
    placeId,
    give.side.yen,
    JSON.stringify(give.side.items),
    want.side.yen,
    JSON.stringify(want.side.items),
    at,
    expiresAt,
  );
  c.schedule('offer_expire', `offer:${offerId}`, expiresAt, { offerId });

  const offerSummary = {
    offer_id: offerId,
    from: { id: who.resident_id, name: who.name },
    to: { id: target.resident_id, name: target.name },
    place_id: placeId,
    give: formatSideForView(c, give.side),
    want: formatSideForView(c, want.side),
    created_at_ms: at,
    expires_at_ms: expiresAt,
  };
  c.emitTo([target.resident_id], 'trade_offer_received', offerSummary, at);

  return {
    status: 'completed',
    offer: offerSummary,
  };
}

/** 接受当面交易报价（accept_offer）只读 preflight。 */
export function preflightAcceptOffer(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawInput?: Record<string, unknown>,
): TradeIssue | null {
  if (!c.tradeEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'trade_disabled', say: '当面交易功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!who.place_id || who.trip_id !== null) {
    return { code: 'PRECONDITION_FAILED', reason: 'in_transit', say: '你还在路上，到达同一地点后再确认交易。' };
  }
  if (runningActivity(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'busy', say: '你正在进行其他活动，完成后再确认交易。' };
  }
  if (getActiveVenueSeat(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'already_seated', say: '你正坐在牌桌边，先离桌再交易。' };
  }
  if (isResidentReturning(c, who)) {
    return { code: 'PRECONDITION_FAILED', reason: 'returning', say: '正在回家途中，不能接受当面交易。' };
  }
  if (isResidentHouseErrand(c, who, visit)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_errand_spending_forbidden',
      say: '家用买菜差事外出期间不能参与当面交易。',
    };
  }
  if (!rawInput) return null;

  const freeTextErr = assertNoTradeFreeText(rawInput);
  if (freeTextErr) return freeTextErr;

  const offerId = typeof rawInput.offer_id === 'string' ? rawInput.offer_id.trim() : '';
  if (!offerId) {
    return { code: 'BAD_REQUEST', reason: 'no_such_offer', say: 'accept_offer 需要传 offer_id。' };
  }
  const rawRow = c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId);
  if (!rawRow) {
    return { code: 'NOT_FOUND', reason: 'no_such_offer', say: '找不到这笔当面交易报价。' };
  }
  const offer = parseTradeOfferRow(rawRow);
  if (offer.recipient_id !== who.resident_id) {
    return { code: 'FORBIDDEN', reason: 'not_offer_recipient', say: '只有这笔交易的接收方才能接受报价。' };
  }
  if (offer.status !== 'pending') {
    return {
      code: 'PRECONDITION_FAILED',
      reason: offer.status === 'expired' ? 'offer_expired' : 'offer_not_pending',
      say: offer.status === 'expired' ? '这笔当面交易报价已经过期。' : '这笔当面交易报价已不再等待处理。',
    };
  }
  if (at >= offer.expires_at) {
    return { code: 'PRECONDITION_FAILED', reason: 'offer_expired', say: '这笔当面交易报价已经过期（超过 5 分钟）。' };
  }

  const proposer = c.resident(offer.proposer_id);
  if (
    !proposer ||
    proposer.in_city !== 1 ||
    proposer.trip_id !== null ||
    proposer.place_id !== offer.place_id ||
    who.place_id !== offer.place_id
  ) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_here',
      say: '双方已不在同一地点，无法完成这笔当面交易。',
    };
  }
  if (isResidentRestrictedFromTrading(proposer, at)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'counterparty_unavailable',
      say: '发起方当前状态受限，无法完成交易。',
    };
  }
  if (isResidentReturning(c, proposer)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'counterparty_returning',
      say: '发起方已经在回家途中，这笔当面交易无法成交。',
    };
  }
  const proposerVisit = proposer.origin === 'house' ? openVisitOf(c, proposer.resident_id) : null;
  if (isResidentHouseErrand(c, proposer, proposerVisit)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_errand_spending_forbidden',
      say: '发起方正在执行家用差事，不能参与当面交易。',
    };
  }

  const giveItems = parseJson<TradeItemSpec[]>(offer.give_items_json, []);
  const wantItems = parseJson<TradeItemSpec[]>(offer.want_items_json, []);

  // 双方向校验余额与物品
  if (offer.give_yen > 0) {
    const pCan = spendable(c, proposer, proposerVisit);
    if (pCan.yen < offer.give_yen) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'insufficient_funds',
        say: `发起方可用余额不足以支付 ${formatKongbi(offer.give_yen)}，无法成交。`,
      };
    }
  }
  if (offer.want_yen > 0) {
    const rCan = spendable(c, who, visit);
    if (rCan.yen < offer.want_yen) {
      if (wallet(c, who.resident_id).available >= offer.want_yen) {
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'return_fare_reserved',
          say: `付这笔钱就回不了家：需要支付 ${formatKongbi(offer.want_yen)}，你得留 ${formatKongbi(rCan.returnReserveYen)} 的回程车费。`,
          data: { price_yen: offer.want_yen, return_reserve_yen: rCan.returnReserveYen, spendable_yen: rCan.yen },
        };
      }
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'insufficient_funds',
        say: `可用余额不足：需要支付 ${formatKongbi(offer.want_yen)}，你能花的只有 ${formatKongbi(rCan.yen)}。`,
        data: { price_yen: offer.want_yen, spendable_yen: rCan.yen },
      };
    }
  }

  const pItemsCheck = checkResidentHoldsSideItems(c, proposer.resident_id, giveItems, '发起方');
  if (!pItemsCheck.ok) return pItemsCheck.issue;
  const rItemsCheck = checkResidentHoldsSideItems(c, who.resident_id, wantItems, '你');
  if (!rItemsCheck.ok) return rItemsCheck.issue;

  const netProposerCash = Math.max(0, offer.give_yen - offer.want_yen);
  const netRecipientCash = Math.max(0, offer.want_yen - offer.give_yen);

  // 严格双方向防刷检查
  const leg1 = checkCrossResidentTransfer(c, {
    from: proposer,
    to: who,
    valueYen: pItemsCheck.totalValueYen + netProposerCash,
    cashYen: netProposerCash,
    extraSameAccountYen: rItemsCheck.totalValueYen + netRecipientCash,
    enforceDailyLimits: true,
    at,
  });
  if (leg1) {
    return {
      code: leg1.code,
      reason: leg1.reason,
      say: leg1.say,
      ...(leg1.until_ms !== undefined ? { until_ms: leg1.until_ms } : {}),
      fix: leg1.fix,
      data: leg1.data,
    };
  }
  const leg2 = checkCrossResidentTransfer(c, {
    from: who,
    to: proposer,
    valueYen: rItemsCheck.totalValueYen + netRecipientCash,
    cashYen: netRecipientCash,
    extraSameAccountYen: pItemsCheck.totalValueYen + netProposerCash,
    enforceDailyLimits: true,
    at,
  });
  if (leg2) {
    return {
      code: leg2.code,
      reason: leg2.reason,
      say: leg2.say,
      ...(leg2.until_ms !== undefined ? { until_ms: leg2.until_ms } : {}),
      fix: leg2.fix,
      data: leg2.data,
    };
  }

  return null;
}

/** 在单事务内原子完成当面交易：物品交换 + 净现金划转 + visit_ledger_links。 */
export function executeAcceptOffer(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  rawInput: Record<string, unknown>,
): Record<string, unknown> {
  const issue = preflightAcceptOffer(c, who, visit, at, rawInput);
  if (issue) {
    throw new CityError(issue.code, issue.say, issue.reason, {
      ...(issue.data ?? {}),
      ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
      ...(issue.fix ? { fix: issue.fix } : {}),
    });
  }
  const offerId = String(rawInput.offer_id).trim();
  const offer = parseTradeOfferRow(c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId)!);
  const proposer = c.mustResident(offer.proposer_id);
  const proposerVisit = proposer.origin === 'house' ? openVisitOf(c, proposer.resident_id) : null;
  const recipientVisit = visit ?? (who.origin === 'house' ? openVisitOf(c, who.resident_id) : null);

  const giveItems = parseJson<TradeItemSpec[]>(offer.give_items_json, []);
  const wantItems = parseJson<TradeItemSpec[]>(offer.want_items_json, []);
  const pItemsCheck = checkResidentHoldsSideItems(c, proposer.resident_id, giveItems, '发起方');
  const rItemsCheck = checkResidentHoldsSideItems(c, who.resident_id, wantItems, '你');
  if (!pItemsCheck.ok) throw new CityError(pItemsCheck.issue.code, pItemsCheck.issue.say, pItemsCheck.issue.reason);
  if (!rItemsCheck.ok) throw new CityError(rItemsCheck.issue.code, rItemsCheck.issue.say, rItemsCheck.issue.reason);

  const netProposerCash = Math.max(0, offer.give_yen - offer.want_yen);
  const netRecipientCash = Math.max(0, offer.want_yen - offer.give_yen);

  assertCrossResidentTransfer(c, {
    from: proposer,
    to: who,
    valueYen: pItemsCheck.totalValueYen + netProposerCash,
    cashYen: netProposerCash,
    extraSameAccountYen: rItemsCheck.totalValueYen + netRecipientCash,
    enforceDailyLimits: true,
    at,
  });
  assertCrossResidentTransfer(c, {
    from: who,
    to: proposer,
    valueYen: rItemsCheck.totalValueYen + netRecipientCash,
    cashYen: netRecipientCash,
    extraSameAccountYen: pItemsCheck.totalValueYen + netProposerCash,
    enforceDailyLimits: true,
    at,
  });

  const causeKey = `offer:${offer.offer_id}`;
  // 1) 净现金划转（若有）并写入 visit_ledger_links 关联双方室友访问
  if (netProposerCash > 0 || netRecipientCash > 0) {
    const payer = netProposerCash > 0 ? proposer : who;
    const payee = netProposerCash > 0 ? who : proposer;
    const netCash = netProposerCash > 0 ? netProposerCash : netRecipientCash;
    const payerAcct = purseOf(payer.resident_id);
    const payeeAcct = purseOf(payee.resident_id);
    const primaryVisitId = proposerVisit?.visit_id ?? recipientVisit?.visit_id ?? null;

    ledger(
      c,
      causeKey,
      'trade',
      '当面交易',
      [
        [payerAcct, -netCash],
        [payeeAcct, netCash],
      ],
      primaryVisitId,
    );

    const links: { visitId: string; accountId: string; role: string }[] = [];
    if (proposerVisit) {
      links.push({
        visitId: proposerVisit.visit_id,
        accountId: purseOf(proposer.resident_id),
        role: 'proposer',
      });
    }
    if (recipientVisit) {
      links.push({
        visitId: recipientVisit.visit_id,
        accountId: purseOf(who.resident_id),
        role: 'recipient',
      });
    }
    if (links.length > 0) {
      linkVisitLedger(c, causeKey, links, at);
    }
  }

  // 2) 物品原子交换：先暂存发起方与接收方待交换清单，依次通过 transferItems 交割
  // 注意：若双方交错交换同一堆叠类型，第二轮 transferItems 必须不能误动第一轮刚收进来的行。
  // 为此，我们先把第二方要交出的明确 itemId 快照在第一轮转入之前锁定，保证纯原子无串味。
  const lockedWantPicks = lockSideItemPicks(c, who.resident_id, wantItems);
  const lockedGivePicks = lockSideItemPicks(c, proposer.resident_id, giveItems);

  for (const pick of lockedGivePicks) {
    transferItems(
      c,
      proposer.resident_id,
      who.resident_id,
      { itemId: pick.itemId },
      pick.qty,
      proposerVisit?.visit_id ?? null,
      recipientVisit?.visit_id ?? null,
    );
  }
  for (const pick of lockedWantPicks) {
    transferItems(
      c,
      who.resident_id,
      proposer.resident_id,
      { itemId: pick.itemId },
      pick.qty,
      recipientVisit?.visit_id ?? null,
      proposerVisit?.visit_id ?? null,
    );
  }

  c.db.run(
    "UPDATE trade_offers SET status = 'accepted', cause_key = ?, resolved_at = ? WHERE offer_id = ?",
    causeKey,
    at,
    offer.offer_id,
  );
  c.cancelJob(`offer:${offer.offer_id}`);

  const payload = {
    offer_id: offer.offer_id,
    place_id: offer.place_id,
    proposer: { id: proposer.resident_id, name: proposer.name },
    recipient: { id: who.resident_id, name: who.name },
    give: formatSideForView(c, { yen: offer.give_yen, items: giveItems }),
    want: formatSideForView(c, { yen: offer.want_yen, items: wantItems }),
    cause_key: causeKey,
    settled_at_ms: at,
  };
  c.emitTo([proposer.resident_id, who.resident_id], 'trade_completed', payload, at);

  return {
    status: 'completed',
    trade: payload,
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

/** 预先锁定具体要转出的 (itemId, qty)，防止双向交换同一堆叠品类时第二轮误抽第一轮刚收到的物品。 */
function lockSideItemPicks(
  c: CityService,
  residentId: string,
  items: readonly TradeItemSpec[],
): { itemId: string; qty: number }[] {
  const held = heldItems(c, residentId);
  const remaining = new Map<string, { row: ItemRow; left: number }>(
    held.map((r) => [r.item_id, { row: r, left: r.quantity }]),
  );
  const picks: { itemId: string; qty: number }[] = [];
  for (const spec of items) {
    if (spec.item_id) {
      const slot = remaining.get(spec.item_id)!;
      slot.left -= spec.qty;
      picks.push({ itemId: spec.item_id, qty: spec.qty });
    } else {
      let need = spec.qty;
      for (const r of held) {
        if (need <= 0) break;
        if (r.type !== spec.item || r.borrowed_from !== null) continue;
        const slot = remaining.get(r.item_id)!;
        const take = Math.min(need, slot.left);
        if (take <= 0) continue;
        slot.left -= take;
        picks.push({ itemId: r.item_id, qty: take });
        need -= take;
      }
    }
  }
  return picks;
}

/** 拒绝收到的当面交易报价（decline_offer）。 */
export function preflightDeclineOffer(
  c: CityService,
  who: CityResident,
  at: number,
  rawInput?: Record<string, unknown>,
): TradeIssue | null {
  if (!c.tradeEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'trade_disabled', say: '当面交易功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!rawInput) return null;
  const freeTextErr = assertNoTradeFreeText(rawInput);
  if (freeTextErr) return freeTextErr;
  const offerId = typeof rawInput.offer_id === 'string' ? rawInput.offer_id.trim() : '';
  if (!offerId) return { code: 'BAD_REQUEST', reason: 'no_such_offer', say: 'decline_offer 需要传 offer_id。' };
  const rawRow = c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId);
  if (!rawRow) return { code: 'NOT_FOUND', reason: 'no_such_offer', say: '找不到这笔当面交易报价。' };
  const offer = parseTradeOfferRow(rawRow);
  if (offer.recipient_id !== who.resident_id) {
    return { code: 'FORBIDDEN', reason: 'not_offer_recipient', say: '只有接收方可以拒绝这笔报价。' };
  }
  if (offer.status !== 'pending' || at >= offer.expires_at) {
    return { code: 'PRECONDITION_FAILED', reason: 'offer_not_pending', say: '这笔报价已经结束或过期。' };
  }
  return null;
}

export function executeDeclineOffer(
  c: CityService,
  who: CityResident,
  at: number,
  rawInput: Record<string, unknown>,
): Record<string, unknown> {
  const issue = preflightDeclineOffer(c, who, at, rawInput);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason);
  const offerId = String(rawInput.offer_id).trim();
  const offer = parseTradeOfferRow(c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId)!);
  c.db.run(
    "UPDATE trade_offers SET status = 'declined', resolved_at = ? WHERE offer_id = ?",
    at,
    offer.offer_id,
  );
  c.cancelJob(`offer:${offer.offer_id}`);
  c.emitTo([offer.proposer_id], 'trade_offer_declined', { offer_id: offer.offer_id, by: who.name }, at);
  return { status: 'completed', offer_id: offer.offer_id, outcome: 'declined' };
}

/** 撤回自己发出的当面交易报价（cancel_offer）。 */
export function preflightCancelOffer(
  c: CityService,
  who: CityResident,
  at: number,
  rawInput?: Record<string, unknown>,
): TradeIssue | null {
  if (!c.tradeEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'trade_disabled', say: '当面交易功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!rawInput) return null;
  const freeTextErr = assertNoTradeFreeText(rawInput);
  if (freeTextErr) return freeTextErr;
  const offerId = typeof rawInput.offer_id === 'string' ? rawInput.offer_id.trim() : '';
  if (!offerId) return { code: 'BAD_REQUEST', reason: 'no_such_offer', say: 'cancel_offer 需要传 offer_id。' };
  const rawRow = c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId);
  if (!rawRow) return { code: 'NOT_FOUND', reason: 'no_such_offer', say: '找不到这笔当面交易报价。' };
  const offer = parseTradeOfferRow(rawRow);
  if (offer.proposer_id !== who.resident_id) {
    return { code: 'FORBIDDEN', reason: 'not_offer_proposer', say: '只有发起方可以撤回这笔报价。' };
  }
  if (offer.status !== 'pending' || at >= offer.expires_at) {
    return { code: 'PRECONDITION_FAILED', reason: 'offer_not_pending', say: '这笔报价已经结束或过期。' };
  }
  return null;
}

export function executeCancelOffer(
  c: CityService,
  who: CityResident,
  at: number,
  rawInput: Record<string, unknown>,
): Record<string, unknown> {
  const issue = preflightCancelOffer(c, who, at, rawInput);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason);
  const offerId = String(rawInput.offer_id).trim();
  const offer = parseTradeOfferRow(c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId)!);
  c.db.run(
    "UPDATE trade_offers SET status = 'cancelled', cancel_reason = 'proposer_cancelled', resolved_at = ? WHERE offer_id = ?",
    at,
    offer.offer_id,
  );
  c.cancelJob(`offer:${offer.offer_id}`);
  c.emitTo(
    [offer.recipient_id],
    'trade_offer_cancelled',
    { offer_id: offer.offer_id, reason: 'proposer_cancelled' },
    at,
  );
  return { status: 'completed', offer_id: offer.offer_id, outcome: 'cancelled' };
}

/** 定时作业 offer_expire：5 分钟未成交自动过期。 */
export function expireTradeOffer(c: CityService, offerId: string, at: number): void {
  if (!c.economyV25SchemaReady) return;
  const raw = c.db.get<Row>('SELECT * FROM trade_offers WHERE offer_id = ?', offerId);
  if (!raw) return;
  const offer = parseTradeOfferRow(raw);
  if (offer.status !== 'pending') return;
  c.db.run(
    "UPDATE trade_offers SET status = 'expired', resolved_at = ? WHERE offer_id = ?",
    at,
    offer.offer_id,
  );
  c.emitTo([offer.proposer_id, offer.recipient_id], 'trade_offer_expired', { offer_id: offer.offer_id }, at);
}

/** 离场、掉线、室友进入 returning 或注销时自动取消该居民名下所有待处理当面交易报价。 */
export function cancelResidentPendingTradeOffers(
  c: CityService,
  residentId: string,
  reason: string,
  at: number,
): number {
  if (!c.economyV25SchemaReady) return 0;
  const rows = c.db.all<Row>(
    "SELECT * FROM trade_offers WHERE status = 'pending' AND (proposer_id = ? OR recipient_id = ?)",
    residentId,
    residentId,
  );
  let cancelled = 0;
  for (const raw of rows) {
    const o = parseTradeOfferRow(raw);
    c.db.run(
      "UPDATE trade_offers SET status = 'cancelled', cancel_reason = ?, resolved_at = ? WHERE offer_id = ?",
      reason,
      at,
      o.offer_id,
    );
    c.cancelJob(`offer:${o.offer_id}`);
    const otherId = o.proposer_id === residentId ? o.recipient_id : o.proposer_id;
    c.emitTo([otherId], 'trade_offer_cancelled', { offer_id: o.offer_id, reason }, at);
    cancelled += 1;
  }
  return cancelled;
}

export function installTrade(c: CityService): void {
  c.jobHandlers.set('offer_expire', (payload, _job, now) => {
    expireTradeOffer(c, String(payload.offerId ?? ''), now);
  });
  c.hooks.recover.push(() => {
    if (!c.economyV25SchemaReady) return;
    const rows = c.db.all<{ offer_id: string; expires_at: number } & Row>(
      "SELECT offer_id, expires_at FROM trade_offers WHERE status = 'pending'",
    );
    for (const r of rows) {
      c.schedule('offer_expire', `offer:${r.offer_id}`, Number(r.expires_at), { offerId: String(r.offer_id) });
    }
  });
  // 任一方离开地点、掉线或室友进入 returning 时自动取消其待处理报价
  c.hooks.departPlace.push((residentId, _placeId, reason, at) => {
    cancelResidentPendingTradeOffers(c, residentId, reason, at);
  });
}

/** 对账核对：pending 交易必须有待跑 offer_expire 作业，且有净现金的已成交交易必有对应账本分录。 */
export function checkTradeReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.economyV25SchemaReady) return;
  const pendingRows = c.db.all<{ offer_id: string; pending_jobs: number } & Row>(
    `SELECT o.offer_id,
            (SELECT COUNT(*) FROM scheduled_jobs j WHERE j.dedupe_key = 'offer:' || o.offer_id AND j.status = 'pending') AS pending_jobs
     FROM trade_offers o
     WHERE o.status = 'pending'`,
  );
  for (const r of pendingRows) {
    if (Number(r.pending_jobs) !== 1) {
      err('trade_offer_missing_expire_job', { offer_id: r.offer_id, pending_jobs: Number(r.pending_jobs) });
    }
  }
  const missingCashLedger = c.db.all<{ offer_id: string; cause_key: string | null } & Row>(
    `SELECT o.offer_id, o.cause_key
     FROM trade_offers o
     WHERE o.status = 'accepted'
       AND o.give_yen <> o.want_yen
       AND (o.cause_key IS NULL OR NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.cause_key = o.cause_key AND t.kind = 'trade'))`,
  );
  for (const r of missingCashLedger) {
    err('trade_missing_ledger', { offer_id: r.offer_id, cause_key: r.cause_key ?? null });
  }
}
