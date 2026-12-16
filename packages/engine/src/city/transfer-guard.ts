/**
 * 晴空都 V2（§4.5 ①②）与 LC-S4：跨居民价值流转防刷统一检查（新居民 24 小时锁 + 禁转主人代理 + 同账号日限额 + JST 日限额）。
 *
 * 架构约束（必须遵守）：
 *  - 当前城内跨居民价值流转包括当面赠送（give）、车站储物柜指定/凭条代取（store_locker / take_locker / claimLockerDeposit）与生活悬赏托管（escrow_post / escrow_confirm）；
 *  - 后续任何新增的跨居民流转动作（如 V2.5 的当面交易 offer / accept_offer、寄售成交 take_shelf、对人付现金等）
 *    都必须统一调用本模块的 checkCrossResidentTransfer / assertCrossResidentTransfer，不得另写分支或绕过。
 *  - 禁止向主人代理居民（origin === 'human'）转钱或物始终生效（约会流程内部结算不走本检查）。
 *  - 新居民冷却期由 city.params.transferLock24hEnabled 控制；同账号日限额由 city.transferGuard.sameAccount 控制；全城日限额沿用邀请码/主人账号开关。
 *  - 小屋室友（origin === 'house'）不受 24 小时锁与日限额影响：向非 human 居民转出直接放行，且其转出不计入接收方的「来自外来居民」日收额；
 *    同时室友作为接收方也不受外来接收上限拦截（外来发送方自身的 24 小时锁与日转出上限仍照常生效）。
 */
import type { Row } from '../core/sqlite.js';
import { businessDate, localToUtc, nextDate } from '../core/time.js';
import { APPAREL_CATALOG, apparelBySku, type ApparelCatalogEntry } from './apparel-catalog.js';
import { catalogOriginalPriceYen } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError } from './errors.js';
import { heldItems, trustedAssetIdOf, type ItemRow } from './ledger.js';
import type { CityResident, CityService } from './service.js';

const APPAREL_BY_ASSET = new Map<string, ApparelCatalogEntry>(APPAREL_CATALOG.map((e) => [e.assetId, e]));
const MIN_APPAREL_PRICE_YEN = APPAREL_CATALOG.reduce((min, e) => Math.min(min, e.priceYen), 6_400);

export interface CrossResidentTransferCheckInput {
  from: CityResident;
  /** 目标接收居民（如储物柜匿名凭条寄存时尚未知接收方，可传 null） */
  to: CityResident | null;
  /** 本次流转折算的原价空币金额（含物品原价 × 数量 + 现金空币） */
  valueYen: number;
  /** 本次流转包含的现金空币（> 0 时在新居民 24 小时锁期内无论金额大小均禁转出） */
  cashYen?: number;
  /** 领取指定储物柜代取单时排除该笔 active deposit，避免与自身重复计入今日额度 */
  excludeDepositId?: string;
  /** 确认悬赏结算时排除该笔已入池的悬赏，避免与自身重复计入今日转出与同账号额度 */
  excludeBountyId?: number;
  /** 双向交换（寄售成交、当面交易）同账号另一方向的附加折算额，防止单次双向交换拆分绕过同账号上限 */
  extraSameAccountYen?: number;
  /** 寄售成交与当面交易始终执行日转出 20,000 空币 / 日收 30,000 空币防刷上限（不依赖邀请码开关） */
  enforceDailyLimits?: boolean;
  at: number;
}

export type TransferGuardReason =
  | 'new_resident_transfer_lock'
  | 'transfer_to_human_forbidden'
  | 'same_account_transfer_daily_limit'
  | 'transfer_out_daily_limit'
  | 'transfer_in_daily_limit';

export interface TransferGuardIssue {
  code: 'PRECONDITION_FAILED';
  reason: TransferGuardReason;
  say: string;
  /** 仅限时间窗口类拦截（24h 锁、日限额）提供解锁时间戳；永久禁止类（如禁转 human）不填 */
  until_ms?: number;
  fix: string;
  data: Record<string, unknown>;
}

const yenFmt = formatKongbi;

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
 * 计算单件物品的原价（整数空币，折扣前原价）：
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

/** 统计某位外来居民在当天（JST）对其他居民已转出/在途代取的物品与悬赏赏金合计。 */
export function dailyExternalOutgoingYen(
  c: CityService,
  senderId: string,
  at: number,
  excludeDepositId?: string,
  excludeBountyId?: number,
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

  // 4) 当日发起且仍在托管中的悬赏 + 当日完成结算的悬赏（已取消/已过期退回的不占额度）
  if (c.financeCreditSchemaReady) {
    const bounties = c.db.all<{ id: number; reward_yen: number } & Row>(
      `SELECT id, reward_yen FROM escrow_bounties
       WHERE poster = ?
         AND (
           (status IN ('open', 'claimed', 'delivered') AND created_at >= ? AND created_at < ?)
           OR (status = 'done' AND resolved_at >= ? AND resolved_at < ?)
         )`,
      senderId,
      dayStartMs,
      dayEndMs,
      dayStartMs,
      dayEndMs,
    );
    for (const b of bounties) {
      if (excludeBountyId !== undefined && Number(b.id) === excludeBountyId) continue;
      total += Number(b.reward_yen);
    }
  }

  // 5) 当日寄售成交（买家支付现金 + 卖家转出物品原价，寄售物品不写 fate='given' 故无重复计数）与当面交易现金转出
  if (c.economyV25SchemaReady) {
    const boughtConsignments = c.db.all<{ price_yen: number } & Row>(
      `SELECT price_yen FROM consignments
       WHERE buyer_id = ? AND seller_id <> ? AND status = 'sold'
         AND sold_at >= ? AND sold_at < ?`,
      senderId,
      senderId,
      dayStartMs,
      dayEndMs,
    );
    for (const row of boughtConsignments) {
      total += Number(row.price_yen);
    }
    const soldConsignments = c.db.all<{ item_id: string; item_type: string } & Row>(
      `SELECT item_id, item_type FROM consignments
       WHERE seller_id = ? AND buyer_id IS NOT NULL AND buyer_id <> ? AND status = 'sold'
         AND sold_at >= ? AND sold_at < ?`,
      senderId,
      senderId,
      dayStartMs,
      dayEndMs,
    );
    for (const row of soldConsignments) {
      total += itemUnitOriginalPriceYen(c, String(row.item_type), String(row.item_id));
    }
    // 当面交易物品已由 transferItems 记入 item_events(fate='given')，此处仅补计当面交易现金净转出
    const tradeCashOut = c.db.all<{ cash_out: number } & Row>(
      `SELECT CASE
         WHEN proposer_id = ? AND give_yen > want_yen THEN give_yen - want_yen
         WHEN recipient_id = ? AND want_yen > give_yen THEN want_yen - give_yen
         ELSE 0
       END AS cash_out
       FROM trade_offers
       WHERE status = 'accepted' AND resolved_at >= ? AND resolved_at < ?
         AND (proposer_id = ? OR recipient_id = ?)`,
      senderId,
      senderId,
      dayStartMs,
      dayEndMs,
      senderId,
      senderId,
    );
    for (const row of tradeCashOut) {
      total += Number(row.cash_out);
    }
  }

  return total;
}

/** 统计某位居民在当天（JST）从其他外来居民累计收到/待领的物品与悬赏赏金合计。 */
export function dailyExternalIncomingYen(
  c: CityService,
  recipientId: string,
  at: number,
  excludeDepositId?: string,
  excludeBountyId?: number,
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

  // 3) 当日从外来发布者确认收款的悬赏赏金
  if (c.financeCreditSchemaReady) {
    const receivedBounties = c.db.all<{ id: number; reward_yen: number } & Row>(
      `SELECT b.id, b.reward_yen
       FROM escrow_bounties b
       JOIN residents poster ON poster.resident_id = b.poster
       WHERE b.claimer = ? AND b.poster <> ? AND b.status = 'done'
         AND poster.origin = 'external'
         AND b.resolved_at >= ? AND b.resolved_at < ?`,
      recipientId,
      recipientId,
      dayStartMs,
      dayEndMs,
    );
    for (const b of receivedBounties) {
      if (excludeBountyId !== undefined && Number(b.id) === excludeBountyId) continue;
      total += Number(b.reward_yen);
    }
  }

  // 4) 当日来自外来居民的寄售收款（卖家实得）与寄售买得物品原价，以及当面交易现金净收入
  if (c.economyV25SchemaReady) {
    const soldToExternal = c.db.all<{ seller_net_yen: number | null; price_yen: number } & Row>(
      `SELECT g.seller_net_yen, g.price_yen
       FROM consignments g
       JOIN residents buyer ON buyer.resident_id = g.buyer_id
       WHERE g.seller_id = ? AND g.buyer_id <> ? AND g.status = 'sold'
         AND buyer.origin = 'external'
         AND g.sold_at >= ? AND g.sold_at < ?`,
      recipientId,
      recipientId,
      dayStartMs,
      dayEndMs,
    );
    for (const row of soldToExternal) {
      total += Number(row.seller_net_yen ?? row.price_yen);
    }
    const boughtFromExternal = c.db.all<{ item_id: string; item_type: string } & Row>(
      `SELECT g.item_id, g.item_type
       FROM consignments g
       JOIN residents seller ON seller.resident_id = g.seller_id
       WHERE g.buyer_id = ? AND g.seller_id <> ? AND g.status = 'sold'
         AND seller.origin = 'external'
         AND g.sold_at >= ? AND g.sold_at < ?`,
      recipientId,
      recipientId,
      dayStartMs,
      dayEndMs,
    );
    for (const row of boughtFromExternal) {
      total += itemUnitOriginalPriceYen(c, String(row.item_type), String(row.item_id));
    }
    const tradeCashIn = c.db.all<{ cash_in: number } & Row>(
      `SELECT CASE
         WHEN o.proposer_id = ? AND o.want_yen > o.give_yen AND rec.origin = 'external' THEN o.want_yen - o.give_yen
         WHEN o.recipient_id = ? AND o.give_yen > o.want_yen AND prop.origin = 'external' THEN o.give_yen - o.want_yen
         ELSE 0
       END AS cash_in
       FROM trade_offers o
       JOIN residents prop ON prop.resident_id = o.proposer_id
       JOIN residents rec ON rec.resident_id = o.recipient_id
       WHERE o.status = 'accepted' AND o.resolved_at >= ? AND o.resolved_at < ?
         AND (o.proposer_id = ? OR o.recipient_id = ?)`,
      recipientId,
      recipientId,
      dayStartMs,
      dayEndMs,
      recipientId,
      recipientId,
    );
    for (const row of tradeCashIn) {
      total += Number(row.cash_in);
    }
  }

  return total;
}

/** 查询居民所属的主人账号 ID（经 principals(qq/agent) 关联 owner_account_bots；表未就绪或未绑定返回 null）。 */
export function ownerAccountIdOfResident(c: CityService, residentId: string): string | null {
  if (!c.ownerAccountsSchemaReady) return null;
  const row = c.db.get<{ account_id: string } & Row>(
    `SELECT b.account_id
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     JOIN owner_account_bots b ON b.identity_id = p.subject
     WHERE r.resident_id = ? AND p.provider = 'qq' AND p.kind = 'agent'`,
    residentId,
  );
  return row ? String(row.account_id) : null;
}

/** 列出同一主人账号名下所有已建档的外来居民 ID。 */
function residentIdsOfOwnerAccount(c: CityService, accountId: string): string[] {
  if (!c.ownerAccountsSchemaReady) return [];
  return c.db
    .all<{ resident_id: string } & Row>(
      `SELECT r.resident_id
       FROM owner_account_bots b
       JOIN principals p ON p.provider = 'qq' AND p.kind = 'agent' AND p.subject = b.identity_id
       JOIN residents r ON r.principal_id = p.principal_id
       WHERE b.account_id = ?`,
      accountId,
    )
    .map((row) => String(row.resident_id));
}

/**
 * 统计同一主人账号（owner_account_bots）名下全部 bot 之间当天（JST）累计流转折算总额：
 *  1. 当面赠送（item_events.fate = 'given'）；
 *  2. 储物柜代取 / 匿名凭条已领取（item_events.fate = 'retrieved'）；
 *  3. 当日指定给同账号另一 bot 且尚未领取的活跃代取单（locker_deposits，排除 excludeDepositId 避免领取时重复计入）；
 *  4. 同账号两只 bot 钱包间的账本资金流转（直接转账 / 寄售互买等通过 ledger() 发生的同事务跨钱包划转）；
 *  5. 当日同账号两只 bot 间已结算（done）与已领未结（claimed/delivered）的生活悬赏托管赏金（排除 excludeBountyId 避免确认时重复计入）。
 */
export function dailySameAccountTransferYen(
  c: CityService,
  accountId: string,
  at: number,
  excludeDepositId?: string,
  excludeBountyId?: number,
): number {
  const ids = residentIdsOfOwnerAccount(c, accountId);
  if (ids.length < 2) return 0;

  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, at);
  const ph = ids.map(() => '?').join(',');
  let total = 0;

  // 1) 当日同账号 bot 之间的当面赠送（只按 given 侧计一次，避免与 received 重复统计）
  const givenRows = c.db.all<{ item_id: string; type: string; quantity: number } & Row>(
    `SELECT item_id, type, quantity FROM item_events
     WHERE fate = 'given'
       AND resident_id IN (${ph})
       AND counterparty IN (${ph})
       AND counterparty <> resident_id
       AND at >= ? AND at < ?`,
    ...ids,
    ...ids,
    dayStartMs,
    dayEndMs,
  );
  for (const r of givenRows) {
    total += itemUnitOriginalPriceYen(c, String(r.type), String(r.item_id)) * Number(r.quantity);
  }

  // 2) 当日同账号 bot 之间已领取的储物柜代取 / 匿名凭条（retrieved 仅在领取人侧记一次）
  const claimedRows = c.db.all<{ item_id: string; type: string; quantity: number } & Row>(
    `SELECT item_id, type, quantity FROM item_events
     WHERE fate = 'retrieved'
       AND resident_id IN (${ph})
       AND counterparty IN (${ph})
       AND counterparty <> resident_id
       AND at >= ? AND at < ?`,
    ...ids,
    ...ids,
    dayStartMs,
    dayEndMs,
  );
  for (const r of claimedRows) {
    total += itemUnitOriginalPriceYen(c, String(r.type), String(r.item_id)) * Number(r.quantity);
  }

  // 3) 当日指定给同账号另一 bot 且尚未领取的活跃代取单（防未领代取单叠加绕过上限）
  const activeDeposits = c.db.all<{ deposit_id: string; item_id: string; type: string; quantity: number } & Row>(
    `SELECT deposit_id, item_id, type, quantity FROM locker_deposits
     WHERE status = 'active'
       AND sender_id IN (${ph})
       AND recipient_id IN (${ph})
       AND recipient_id <> sender_id
       AND created_at >= ? AND created_at < ?`,
    ...ids,
    ...ids,
    dayStartMs,
    dayEndMs,
  );
  for (const d of activeDeposits) {
    if (excludeDepositId && String(d.deposit_id) === excludeDepositId) continue;
    total += itemUnitOriginalPriceYen(c, String(d.type), String(d.item_id)) * Number(d.quantity);
  }

  // 4) 当日同账号两只 bot 钱包间的账本资金划转（覆盖直接转账与寄售互买等居民间现金流转）
  const ledgerRows = c.db.all<{ out_yen: number; in_yen: number } & Row>(
    `SELECT SUM(CASE WHEN e.delta < 0 THEN -e.delta ELSE 0 END) AS out_yen,
            SUM(CASE WHEN e.delta > 0 THEN e.delta ELSE 0 END) AS in_yen
     FROM ledger_transactions t
     JOIN ledger_entries e ON e.transaction_id = t.transaction_id
     JOIN accounts a ON a.account_id = e.account_id
     WHERE t.created_at >= ? AND t.created_at < ?
       AND a.kind = 'resident'
       AND a.resident_id IN (${ph})
     GROUP BY t.transaction_id
     HAVING out_yen > 0 AND in_yen > 0 AND COUNT(DISTINCT a.resident_id) >= 2`,
    dayStartMs,
    dayEndMs,
    ...ids,
  );
  for (const row of ledgerRows) {
    total += Math.min(Number(row.out_yen), Number(row.in_yen));
  }

  // 5) 当日同账号两只 bot 间的两段式生活悬赏托管（经 sys:escrow 中转，单笔分录只含 1 位居民，需单独补计防绕过同账号上限）
  if (c.financeCreditSchemaReady) {
    const bountyRows = c.db.all<{ id: number; reward_yen: number } & Row>(
      `SELECT id, reward_yen FROM escrow_bounties
       WHERE poster IN (${ph})
         AND claimer IN (${ph})
         AND claimer <> poster
         AND (
           (status = 'done' AND resolved_at >= ? AND resolved_at < ?)
           OR (status IN ('claimed', 'delivered') AND COALESCE(claimed_at, created_at) >= ? AND COALESCE(claimed_at, created_at) < ?)
         )`,
      ...ids,
      ...ids,
      dayStartMs,
      dayEndMs,
      dayStartMs,
      dayEndMs,
    );
    for (const b of bountyRows) {
      if (excludeBountyId !== undefined && Number(b.id) === excludeBountyId) continue;
      total += Number(b.reward_yen);
    }
  }

  // 6) 当日同账号两只 bot 间寄售成交的物品原价（现金侧已由第 4 项 ledgerRows 计入，此处只计物品原价不重算）
  if (c.economyV25SchemaReady) {
    const sameAcctConsignments = c.db.all<{ item_id: string; item_type: string } & Row>(
      `SELECT item_id, item_type FROM consignments
       WHERE status = 'sold'
         AND seller_id IN (${ph})
         AND buyer_id IN (${ph})
         AND buyer_id <> seller_id
         AND sold_at >= ? AND sold_at < ?`,
      ...ids,
      ...ids,
      dayStartMs,
      dayEndMs,
    );
    for (const row of sameAcctConsignments) {
      total += itemUnitOriginalPriceYen(c, String(row.item_type), String(row.item_id));
    }
  }

  return total;
}

/**
 * 跨居民价值流转防刷统一检查函数（V2-PLAN §4.5 ①② + LC-S4）。
 *
 * 所有跨居民流转（当前 give、储物柜代取与匿名凭条领取，及后续 offer / 寄售 / 付现金等）均须经由此函数检查：
 *  - 返回 null 表示放行；
 *  - 返回 TransferGuardIssue 表示拦截（含明确 reason、还需等待多久、until_ms 与 fix）。
 */
export function checkCrossResidentTransfer(
  c: CityService,
  input: CrossResidentTransferCheckInput,
): TransferGuardIssue | null {
  // 本人取回或自转不属于跨居民流转
  if (input.to && input.to.resident_id === input.from.resident_id) return null;

  // LC-S4 ②：禁止向主人代理居民（origin='human'）转钱或物（约会流程内部结算不走本检查）
  if (input.to && input.to.origin === 'human') {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'transfer_to_human_forbidden',
      say: '不能向主人代理居民转钱或转送物品。',
      fix: '请勿向主人代理居民发起赠送、转账或代取；约会相关费用由约会流程自动结算。',
      data: {
        to_resident_id: input.to.resident_id,
        to_origin: input.to.origin,
      },
    };
  }

  // 小屋室友与非外部居民不受后续外来转出冷却与日限额限制
  if (input.from.origin !== 'external') return null;

  const at = input.at;
  const rawValueYen = Math.max(0, Math.floor(input.valueYen));
  const cashYen = Math.max(0, Math.floor(input.cashYen ?? 0));
  const valueYen = Math.max(rawValueYen, cashYen);
  const lockMs = c.params.newResidentLockMs;
  const minItemYen = c.params.newResidentLockMinItemYen;
  const unlockAt = input.from.created_at + lockMs;

  // ① 新居民 24 小时锁：不满 24 小时禁止转出现金与原价 >= 1,000 空币的物品；低于 1,000 空币的小东西照常可送
  if (c.params.transferLock24hEnabled && at < unlockAt && (cashYen > 0 || valueYen >= minItemYen)) {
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

  // LC-S4 ①：同一主人账号（owner_account_bots）名下 bot 之间每日（JST）总额上限（默认 5,000 空币，独立由 city.transferGuard.sameAccount 控制）
  if (c.transferGuardSameAccountEffective && input.to && input.to.origin === 'external') {
    const fromAccountId = ownerAccountIdOfResident(c, input.from.resident_id);
    if (fromAccountId) {
      const toAccountId = ownerAccountIdOfResident(c, input.to.resident_id);
      if (toAccountId && fromAccountId === toAccountId) {
        const maxSameAcctYen = c.params.sameAccountTransferDailyYen;
        const usedSameAcctYen = dailySameAccountTransferYen(c, fromAccountId, at, input.excludeDepositId, input.excludeBountyId);
        const sameAcctRequested = valueYen + Math.max(0, Math.floor(input.extraSameAccountYen ?? 0));
        if (usedSameAcctYen + sameAcctRequested > maxSameAcctYen) {
          const remainingYen = Math.max(0, maxSameAcctYen - usedSameAcctYen);
          return {
            code: 'PRECONDITION_FAILED',
            reason: 'same_account_transfer_daily_limit',
            say: `同一主人账号名下 bot 之间今日流转已达上限（今日已用 ${yenFmt(usedSameAcctYen)} / 上限 ${yenFmt(maxSameAcctYen)}，本次折算 ${yenFmt(sameAcctRequested)}）。`,
            until_ms: dayEndMs,
            fix: `同账号名下 bot 今日还可互转 ${yenFmt(remainingYen)}，明天 00:00 晴空都时间（UTC+9，还需等待 ${waitResetText}）重置额度。`,
            data: {
              until_ms: dayEndMs,
              retry_at_ms: dayEndMs,
              used_yen: usedSameAcctYen,
              limit_yen: maxSameAcctYen,
              remaining_yen: remainingYen,
              requested_yen: sameAcctRequested,
            },
          };
        }
      }
    }
  }

  if (!input.enforceDailyLimits && !c.invitesEnabled && !c.ownerAccountsEffective) return null;

  // ②-a 外来居民每日（JST）对人转出折算上限（默认 20,000 空币）
  const maxOutYen = c.params.externalTransferOutDailyYen;
  const usedOutYen = dailyExternalOutgoingYen(c, input.from.resident_id, at, input.excludeDepositId, input.excludeBountyId);
  if (usedOutYen + valueYen > maxOutYen) {
    const remainingYen = Math.max(0, maxOutYen - usedOutYen);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'transfer_out_daily_limit',
      say: `今日对其他居民转出已达上限（今日已转出 ${yenFmt(usedOutYen)} / 上限 ${yenFmt(maxOutYen)}，本次折算 ${yenFmt(valueYen)}）。`,
      until_ms: dayEndMs,
      fix: `今日还可转出 ${yenFmt(remainingYen)}，明天 00:00 晴空都时间（UTC+9，还需等待 ${waitResetText}）重置额度。`,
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

  // ②-b 每位居民每日（JST）从其他外来居民累计接收折算上限（默认 30,000 空币；室友不受影响）
  if (input.to && input.to.origin !== 'house') {
    const maxInYen = c.params.externalTransferInDailyYen;
    const usedInYen = dailyExternalIncomingYen(c, input.to.resident_id, at, input.excludeDepositId, input.excludeBountyId);
    if (usedInYen + valueYen > maxInYen) {
      const remainingYen = Math.max(0, maxInYen - usedInYen);
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'transfer_in_daily_limit',
        say: `对方今日从外来居民接收物品的额度不足（上限 ${yenFmt(maxInYen)}/天，本次折算 ${yenFmt(valueYen)}）。`,
        until_ms: dayEndMs,
        fix: `对方今日从外来居民还可接收 ${yenFmt(remainingYen)}，明天 00:00 晴空都时间（UTC+9，还需等待 ${waitResetText}）重置额度。`,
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

/** 校验跨居民价值流转；若触发防刷规则，直接抛出带明确原因与提示信息的 CityError。 */
export function assertCrossResidentTransfer(c: CityService, input: CrossResidentTransferCheckInput): void {
  const issue = checkCrossResidentTransfer(c, input);
  if (!issue) return;
  throw new CityError(issue.code, issue.say, issue.reason, {
    ...issue.data,
    ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
    fix: issue.fix,
  });
}
