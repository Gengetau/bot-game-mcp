/**
 * 晴空都 V2（§4.5 ①②）：跨居民价值流转防刷统一检查（新居民 24 小时锁 + JST 日限额）。
 *
 * 架构约束（必须遵守）：
 *  - 当前城内跨居民价值流转包括当面赠送（give）与车站储物柜指定/凭条代取（store_locker / take_locker）；
 *  - 后续任何新增的跨居民流转动作（如 V2.5 的当面交易 offer / accept_offer、寄售成交 take_shelf、对人付现金等）
 *    都必须统一调用本模块的 checkCrossResidentTransfer / assertCrossResidentTransfer，不得另写分支或绕过。
 *  - 全部规则随 city.invites.enabled 开关一并生效；开关关闭时直接放行，行为与既有一致。
 *  - 小屋室友（origin === 'house'）完全不受影响：作为转出方直接放行，且其转出不计入接收方的「来自外来居民」日收额；
 *    同时室友作为接收方也不受外来接收上限拦截（外来发送方自身的 24 小时锁与日转出上限仍照常生效）。
 */
import type { Row } from '../core/sqlite.js';
import { businessDate, localToUtc, nextDate } from '../core/time.js';
import { APPAREL_CATALOG, apparelBySku, type ApparelCatalogEntry } from './apparel-catalog.js';
import { catalogOriginalPriceYen } from './catalog.js';
import { CityError } from './errors.js';
import { heldItems, trustedAssetIdOf, type ItemRow } from './ledger.js';
import type { CityResident, CityService } from './service.js';

const APPAREL_BY_ASSET = new Map<string, ApparelCatalogEntry>(APPAREL_CATALOG.map((e) => [e.assetId, e]));
const MIN_APPAREL_PRICE_YEN = APPAREL_CATALOG.reduce((min, e) => Math.min(min, e.priceYen), 6_400);

export interface CrossResidentTransferCheckInput {
  from: CityResident;
  /** 目标接收居民（如储物柜匿名凭条寄存时尚未知接收方，可传 null） */
  to: CityResident | null;
  /** 本次流转折算的原价日元金额（含物品原价 × 数量 + 现金日元） */
  valueYen: number;
  /** 本次流转包含的现金日元（> 0 时在新居民 24 小时锁期内无论金额大小均禁转出） */
  cashYen?: number;
  /** 领取指定储物柜代取单时排除该笔 active deposit，避免与自身重复计入今日额度 */
  excludeDepositId?: string;
  at: number;
}

export type TransferGuardReason =
  | 'new_resident_transfer_lock'
  | 'transfer_out_daily_limit'
  | 'transfer_in_daily_limit';

export interface TransferGuardIssue {
  code: 'PRECONDITION_FAILED';
  reason: TransferGuardReason;
  say: string;
  until_ms: number;
  fix: string;
  data: Record<string, unknown>;
}

const yenFmt = (n: number): string => `¥${n.toLocaleString('en-US')}`;

/** 将剩余等待毫秒数格式化为清晰中文（写进 reason/say/fix）。 */
export function formatWaitDurationZh(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalMinutes = Math.ceil(safeMs / 60_000);
  if (totalMinutes <= 1) return '约 1 分钟';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
}

/** 计算当前业务日（JST）的 [startMs, endMs) 时间范围。 */
function jstDayBounds(tz: string, at: number): { dayStartMs: number; dayEndMs: number } {
  const today = businessDate(tz, at);
  return {
    dayStartMs: localToUtc(tz, today, 0, 0),
    dayEndMs: localToUtc(tz, nextDate(today, 1), 0, 0),
  };
}

/**
 * 计算单件物品的原价（整数日元，折扣前原价）：
 *  - 服饰礼盒（apparel_bundle）：按服务端可信 origin_json 里的 asset_id / sku 查服饰目录定价；
 *  - 拍卖物品（如 antique_curio 或孤本）：查 venue_auctions 的成交价 / 起拍价与目录原价取较高值；
 *  - 其余商店物品：查 catalogOriginalPriceYen(type)；活动小产出等无价物品返回 0。
 */
export function itemUnitOriginalPriceYen(c: CityService, type: string, itemId?: string | null): number {
  if (type === 'apparel_bundle') {
    if (itemId) {
      const row = c.db.get<Pick<ItemRow, 'type' | 'origin_json'> & Row>(
        'SELECT type, origin_json FROM items WHERE item_id = ?',
        itemId,
      );
      if (row) {
        const assetId = trustedAssetIdOf(row);
        if (assetId) {
          const hit = APPAREL_BY_ASSET.get(assetId);
          if (hit) return hit.priceYen;
        }
        if (row.origin_json) {
          try {
            const parsed = JSON.parse(row.origin_json) as { sku?: unknown };
            if (typeof parsed?.sku === 'string') {
              const hit = apparelBySku(parsed.sku);
              if (hit) return hit.priceYen;
            }
          } catch {
            /* ignore malformed json */
          }
        }
      }
    }
    return MIN_APPAREL_PRICE_YEN;
  }

  let base = catalogOriginalPriceYen(type);
  if (itemId) {
    const auction = c.db.get<{ reserve_yen: number; winning_price: number | null } & Row>(
      'SELECT reserve_yen, winning_price FROM venue_auctions WHERE item_id = ?',
      itemId,
    );
    if (auction) {
      base = Math.max(base, Number(auction.reserve_yen ?? 0), Number(auction.winning_price ?? 0));
    }
  }
  return base;
}

/** 估算居民本次将从身上流转出去的物品原价合计（严格按 transferItems / createLockerDeposit 同顺序挑选物品行）。 */
export function estimateHeldItemsOriginalValue(
  c: CityService,
  residentId: string,
  what: { itemId?: string; type?: string },
  qty: number,
): number {
  if (!Number.isInteger(qty) || qty <= 0) return 0;
  const rows = heldItems(c, residentId).filter((i) =>
    what.itemId ? i.item_id === what.itemId : i.type === what.type,
  );
  let left = qty;
  let total = 0;
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(left, row.quantity);
    total += itemUnitOriginalPriceYen(c, row.type, row.item_id) * take;
    left -= take;
  }
  return total;
}

/** 估算某笔储物柜代取单对应的物品原价合计。 */
export function estimateLockerDepositOriginalValue(
  c: CityService,
  deposit: { item_id: string; type: string; quantity: number },
): number {
  return itemUnitOriginalPriceYen(c, deposit.type, deposit.item_id) * Math.max(0, deposit.quantity);
}

/** 统计某位外来居民在当天（JST）对其他居民已转出/在途代取的物品原价合计。 */
export function dailyExternalOutgoingYen(
  c: CityService,
  senderId: string,
  at: number,
  excludeDepositId?: string,
): number {
  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, at);
  let total = 0;

  // 1) 当日当面赠送（give）
  const givenRows = c.db.all<{ item_id: string; type: string; quantity: number } & Row>(
    `SELECT item_id, type, quantity FROM item_events
     WHERE resident_id = ? AND fate = 'given' AND counterparty IS NOT NULL AND counterparty <> ?
       AND at >= ? AND at < ?`,
    senderId,
    senderId,
    dayStartMs,
    dayEndMs,
  );
  for (const r of givenRows) {
    total += itemUnitOriginalPriceYen(c, String(r.type), String(r.item_id)) * Number(r.quantity);
  }

  // 2) 当日被他人领走的储物柜代取物品
  const claimedRows = c.db.all<{ item_id: string; type: string; quantity: number } & Row>(
    `SELECT item_id, type, quantity FROM item_events
     WHERE counterparty = ? AND fate = 'retrieved' AND resident_id <> ?
       AND at >= ? AND at < ?`,
    senderId,
    senderId,
    dayStartMs,
    dayEndMs,
  );
  for (const r of claimedRows) {
    total += itemUnitOriginalPriceYen(c, String(r.type), String(r.item_id)) * Number(r.quantity);
  }

  // 3) 当日尚未领取的活跃代取单（防拆成多格未领代取单绕过日上限）
  const activeDeposits = c.db.all<{ deposit_id: string; item_id: string; type: string; quantity: number } & Row>(
    `SELECT deposit_id, item_id, type, quantity FROM locker_deposits
     WHERE sender_id = ? AND status = 'active' AND (recipient_id IS NULL OR recipient_id <> ?)
       AND created_at >= ? AND created_at < ?`,
    senderId,
    senderId,
    dayStartMs,
    dayEndMs,
  );
  for (const d of activeDeposits) {
    if (excludeDepositId && String(d.deposit_id) === excludeDepositId) continue;
    total += itemUnitOriginalPriceYen(c, String(d.type), String(d.item_id)) * Number(d.quantity);
  }

  return total;
}

/** 统计某位居民在当天（JST）从其他外来居民累计收到/待领的物品原价合计。 */
export function dailyExternalIncomingYen(
  c: CityService,
  recipientId: string,
  at: number,
  excludeDepositId?: string,
): number {
  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, at);
  let total = 0;

  // 1) 当日从外来居民当面收到（received）或储物柜领走（retrieved）
  const recvRows = c.db.all<{ item_id: string; type: string; quantity: number } & Row>(
    `SELECT e.item_id, e.type, e.quantity
     FROM item_events e
     JOIN residents sender ON sender.resident_id = e.counterparty
     WHERE e.resident_id = ? AND e.fate IN ('received', 'retrieved')
       AND e.counterparty IS NOT NULL AND e.counterparty <> ?
       AND sender.origin = 'external'
       AND e.at >= ? AND e.at < ?`,
    recipientId,
    recipientId,
    dayStartMs,
    dayEndMs,
  );
  for (const r of recvRows) {
    total += itemUnitOriginalPriceYen(c, String(r.type), String(r.item_id)) * Number(r.quantity);
  }

  // 2) 当日由外来居民指定给该接收方、尚未领取的活跃代取单
  const pendingDeposits = c.db.all<{ deposit_id: string; item_id: string; type: string; quantity: number } & Row>(
    `SELECT d.deposit_id, d.item_id, d.type, d.quantity
     FROM locker_deposits d
     JOIN residents sender ON sender.resident_id = d.sender_id
     WHERE d.recipient_id = ? AND d.sender_id <> ? AND d.status = 'active'
       AND sender.origin = 'external'
       AND d.created_at >= ? AND d.created_at < ?`,
    recipientId,
    recipientId,
    dayStartMs,
    dayEndMs,
  );
  for (const d of pendingDeposits) {
    if (excludeDepositId && String(d.deposit_id) === excludeDepositId) continue;
    total += itemUnitOriginalPriceYen(c, String(d.type), String(d.item_id)) * Number(d.quantity);
  }

  return total;
}

/**
 * 跨居民价值流转防刷统一检查函数（V2-PLAN §4.5 ①②）。
 *
 * 所有跨居民流转（当前 give、储物柜代取，及后续 offer / 寄售 / 付现金等）均须经由此函数检查：
 *  - 返回 null 表示放行；
 *  - 返回 TransferGuardIssue 表示拦截（含明确 reason、还需等待多久、until_ms 与 fix）。
 */
export function checkCrossResidentTransfer(
  c: CityService,
  input: CrossResidentTransferCheckInput,
): TransferGuardIssue | null {
  // 开关关闭时完全不生效，行为与既有一致；邀请码或主人账号任一开启时对新外来居民流转启用保护
  if (!c.invitesEnabled && !c.ownerAccountsEffective) return null;
  // 小屋室友与非外部居民不受转出限制
  if (input.from.origin !== 'external') return null;

  const at = input.at;
  const valueYen = Math.max(0, Math.floor(input.valueYen));
  const cashYen = Math.max(0, Math.floor(input.cashYen ?? 0));
  const lockMs = c.params.newResidentLockMs;
  const minItemYen = c.params.newResidentLockMinItemYen;
  const unlockAt = input.from.created_at + lockMs;

  // ① 新居民 24 小时锁：不满 24 小时禁止转出现金与原价 >= ¥1,000 的物品；低于 ¥1,000 的小东西照常可送
  if (at < unlockAt && (cashYen > 0 || valueYen >= minItemYen)) {
    const remainingMs = unlockAt - at;
    const waitText = formatWaitDurationZh(remainingMs);
    const lockHours = Math.round(lockMs / 3_600_000);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'new_resident_transfer_lock',
      say: `进城未满 ${lockHours} 小时，暂时不能向其他居民转出原价 ≥ ${yenFmt(minItemYen)} 的物品或现金（还需等待 ${waitText}）。`,
      until_ms: unlockAt,
      fix: `还需等待 ${waitText}（约 ${c.clock(unlockAt)} 解锁）；期间可以照常赠送原价低于 ${yenFmt(minItemYen)} 的小物品。`,
      data: {
        until_ms: unlockAt,
        retry_at_ms: unlockAt,
        remaining_ms: remainingMs,
        remaining_text: waitText,
        value_yen: valueYen,
        lock_min_yen: minItemYen,
      },
    };
  }

  if (valueYen <= 0) return null;

  const { dayEndMs } = jstDayBounds(c.params.timezone, at);
  const waitResetText = formatWaitDurationZh(dayEndMs - at);

  // ②-a 外来居民每日（JST）对人转出折算上限（默认 ¥20,000）
  const maxOutYen = c.params.externalTransferOutDailyYen;
  const usedOutYen = dailyExternalOutgoingYen(c, input.from.resident_id, at, input.excludeDepositId);
  if (usedOutYen + valueYen > maxOutYen) {
    const remainingYen = Math.max(0, maxOutYen - usedOutYen);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'transfer_out_daily_limit',
      say: `今日对其他居民转出已达上限（今日已转出 ${yenFmt(usedOutYen)} / 上限 ${yenFmt(maxOutYen)}，本次折算 ${yenFmt(valueYen)}）。`,
      until_ms: dayEndMs,
      fix: `今日还可转出 ${yenFmt(remainingYen)}，明天 00:00 JST（还需等待 ${waitResetText}）重置额度。`,
      data: {
        until_ms: dayEndMs,
        retry_at_ms: dayEndMs,
        used_yen: usedOutYen,
        limit_yen: maxOutYen,
        remaining_yen: remainingYen,
        requested_yen: valueYen,
      },
    };
  }

  // ②-b 每位居民每日（JST）从其他外来居民累计接收折算上限（默认 ¥30,000；室友不受影响）
  if (input.to && input.to.origin !== 'house') {
    const maxInYen = c.params.externalTransferInDailyYen;
    const usedInYen = dailyExternalIncomingYen(c, input.to.resident_id, at, input.excludeDepositId);
    if (usedInYen + valueYen > maxInYen) {
      const remainingYen = Math.max(0, maxInYen - usedInYen);
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'transfer_in_daily_limit',
        say: `对方今日从外来居民接收物品的额度不足（上限 ${yenFmt(maxInYen)}/天，本次折算 ${yenFmt(valueYen)}）。`,
        until_ms: dayEndMs,
        fix: `对方今日从外来居民还可接收 ${yenFmt(remainingYen)}，明天 00:00 JST（还需等待 ${waitResetText}）重置额度。`,
        data: {
          until_ms: dayEndMs,
          retry_at_ms: dayEndMs,
          used_yen: usedInYen,
          limit_yen: maxInYen,
          remaining_yen: remainingYen,
          requested_yen: valueYen,
        },
      };
    }
  }

  return null;
}

/** 校验跨居民价值流转；若触发 24 小时锁或日限额，直接抛出带明确原因、等待时长与 until_ms 的 CityError。 */
export function assertCrossResidentTransfer(c: CityService, input: CrossResidentTransferCheckInput): void {
  const issue = checkCrossResidentTransfer(c, input);
  if (!issue) return;
  throw new CityError(issue.code, issue.say, issue.reason, {
    ...issue.data,
    until_ms: issue.until_ms,
    fix: issue.fix,
  });
}
