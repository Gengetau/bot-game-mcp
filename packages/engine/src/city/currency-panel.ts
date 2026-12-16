/**
 * 晴空都 V2.5（§7.3 / §8）：每日货币面板（「发行与回收」聚合视图）。
 *
 * 定位与原则：
 *  - 纯聚合查询，基于不可变账本（ledger_transactions + ledger_entries）现算，零表结构变更、不用功能开关；
 *  - 只统计全城居民钱包（accounts.kind = 'resident'）的净流入（发行 issued_yen）与净流出（回收 sunk_yen）：
 *    同一笔交易若纯属居民间转账（P2P，居民总净额 = 0），既不虚增发行也不虚增回收；
 *    若有手续费/税费/系统注入或商店/交通/房租等回收，则按居民整体净额精确落入发行或回收；
 *  - 绝不含任何居民身份或个人流水明细，仅进每日对账与管理员接口，绝不进公开页面或公开接口。
 */
import type { Row } from '../core/sqlite.js';
import { localToUtc, nextDate } from '../core/time.js';
import { formatKongbi, formatSignedKongbi } from './currency.js';
import type { CityService } from './service.js';

export type CurrencyCategoryKey =
  | 'work'
  | 'deliver'
  | 'consignment'
  | 'activity_fee'
  | 'shops'
  | 'transit'
  | 'treats'
  | 'finance'
  | 'housing'
  | 'auction'
  | 'enforcement'
  | 'salon'
  | 'grants'
  | 'bridge'
  | 'other';

interface CategoryMeta {
  key: CurrencyCategoryKey;
  label: string;
}

export const CURRENCY_CATEGORIES: readonly CategoryMeta[] = [
  { key: 'work', label: '打工' },
  { key: 'deliver', label: '委托' },
  { key: 'consignment', label: '寄售抽成' },
  { key: 'activity_fee', label: '活动收费' },
  { key: 'shops', label: '商店与餐食' },
  { key: 'transit', label: '交通与储物' },
  { key: 'treats', label: '待用饮品' },
  { key: 'finance', label: '金融与储蓄' },
  { key: 'housing', label: '住宅与搬家' },
  { key: 'auction', label: '竞拍' },
  { key: 'enforcement', label: '律法罚金' },
  { key: 'salon', label: '沙龙押金' },
  { key: 'grants', label: '启动金与补贴' },
  { key: 'bridge', label: '桥接与迁移' },
  { key: 'other', label: '其他' },
];

const CATEGORY_LABEL = new Map<CurrencyCategoryKey, string>(
  CURRENCY_CATEGORIES.map((c) => [c.key, c.label]),
);

export interface CurrencyCategoryBreakdown {
  key: CurrencyCategoryKey;
  label: string;
  /** 居民侧净发行（正数空币） */
  issued_yen: number;
  /** 居民侧净回收（正数空币） */
  sunk_yen: number;
  /** 净变动 = issued_yen - sunk_yen */
  net_yen: number;
  /** 当日该分类下产生居民钱包净变动的账本笔数 */
  tx_count: number;
}

export interface CurrencyDayPanel {
  /** 业务日期 YYYY-MM-DD（世界时区 00:00..24:00） */
  date: string;
  /** 居民侧总发行（空币） */
  issued_yen: number;
  /** 居民侧总回收（空币） */
  sunk_yen: number;
  /** 当日净变动 = issued_yen - sunk_yen */
  net_yen: number;
  /** 涉及居民总货币供应量变动的交易总笔数 */
  tx_count: number;
  /** 按原因归类的非零明细（固定顺序） */
  categories: CurrencyCategoryBreakdown[];
  /** 一行简明中文汇总（如「发行与回收：发行 +450 空币 / 回收 -160 空币 / 净 +290 空币（打工 +450 空币、商店与餐食 -160 空币）」） */
  summary_text: string;
}

export interface CurrencyRecentPanel {
  window_days: number;
  from_date: string;
  to_date: string;
  /** 倒序排列：days[0] 为当日（to_date），向前共 window_days 天 */
  days: CurrencyDayPanel[];
  totals: {
    issued_yen: number;
    sunk_yen: number;
    net_yen: number;
    tx_count: number;
    categories: CurrencyCategoryBreakdown[];
  };
}

/** 将 ledger_transactions.kind 归入稳定的「发行与回收」分类键。 */
export function classifyLedgerKind(kind: string): CurrencyCategoryKey {
  switch (kind) {
    case 'work':
      return 'work';
    case 'deliver':
    case 'escrow_post':
    case 'escrow_refund':
    case 'escrow_payout':
    case 'commission':
    case 'commission_reward':
    case 'commission_escrow':
      return 'deliver';
    case 'consign':
    case 'consign_fee':
      return 'consignment';
    case 'activity_fee':
      return 'activity_fee';
    case 'purchase':
    case 'shelf_sell':
    case 'order_refund':
    case 'region_refund':
    case 'buy':
    case 'buyback':
    case 'takeout_order':
    case 'takeout_refund':
    case 'owner_date_booking':
    case 'owner_date_settle':
    case 'owner_date_refund':
    case 'owner_date_no_show':
    case 'owner_date_menu_order':
    case 'owner_gift':
    case 'house_personal_charge':
    case 'house_personal_refund':
      return 'shops';
    case 'fare':
    case 'locker':
      return 'transit';
    case 'treat_leave':
    case 'treat_claim':
    case 'treat_refund':
      return 'treats';
    case 'bank_deposit':
    case 'bank_withdraw':
    case 'bank_term_interest':
    case 'bank_loan':
    case 'loan_fee':
    case 'loan_withholding':
    case 'bank_repay':
    case 'civic_donation':
    case 'finance_deposit':
    case 'finance_withdraw':
    case 'finance_interest':
    case 'finance_credit_draw':
    case 'finance_credit_repay':
    case 'finance_credit_fee':
      return 'finance';
    case 'housing_rent':
    case 'housing_move':
    case 'housing_deposit':
    case 'housing_refund':
      return 'housing';
    case 'auction_hold':
    case 'auction_bid':
    case 'auction_refund':
    case 'auction_settle':
      return 'auction';
    case 'civic_fine':
    case 'civic_fine_refund':
    case 'enforcement_fine':
    case 'fine':
      return 'enforcement';
    case 'salon_deposit':
    case 'salon_deposit_refund':
    case 'salon_deposit_forfeit':
      return 'salon';
    case 'grant':
    case 'civic_grant':
    case 'owner_topup':
    case 'house_allowance':
    case 'stipend':
    case 'owner_stipend':
      return 'grants';
    case 'visit_in':
    case 'visit_out':
    case 'bridge_in':
    case 'bridge_out':
    case 'wallet_migration':
    case 'wallet_migration_in':
    case 'wallet_migration_rollback':
      return 'bridge';
    default:
      return 'other';
  }
}

function buildSummaryText(
  issued: number,
  sunk: number,
  net: number,
  categories: readonly CurrencyCategoryBreakdown[],
): string {
  if (categories.length === 0) {
    return '发行与回收：当日无居民侧发行或回收变动。';
  }
  const parts = categories.map((cat) => `${cat.label} ${formatSignedKongbi(cat.net_yen)}`);
  return `发行与回收：发行 +${formatKongbi(issued)} / 回收 -${formatKongbi(sunk)} / 净 ${formatSignedKongbi(net)}（${parts.join('、')}）`;
}

/** 计算指定业务日（YYYY-MM-DD，世界时区 00:00..24:00）的「发行与回收」聚合面板。 */
export function computeCurrencyDayPanel(c: CityService, date: string): CurrencyDayPanel {
  const tz = c.params.timezone;
  const startMs = localToUtc(tz, date, 0, 0);
  const endMs = localToUtc(tz, nextDate(date, 1), 0, 0);

  // 先按交易归并所有居民钱包分录净额，再按 kind 汇总；纯居民间转账 tx_net=0 自动忽略。
  const rows = c.db.all<{ kind: string; tx_net: number } & Row>(
    `SELECT t.kind AS kind, SUM(e.delta) AS tx_net
     FROM ledger_transactions t
     JOIN ledger_entries e ON e.transaction_id = t.transaction_id
     JOIN accounts a ON a.account_id = e.account_id
     WHERE t.created_at >= ?
       AND t.created_at < ?
       AND a.kind = 'resident'
     GROUP BY t.transaction_id, t.kind
     HAVING SUM(e.delta) <> 0`,
    startMs,
    endMs,
  );

  const buckets = new Map<CurrencyCategoryKey, { issued: number; sunk: number; txCount: number }>();
  for (const r of rows) {
    const key = classifyLedgerKind(String(r.kind));
    const txNet = Number(r.tx_net);
    const cur = buckets.get(key) ?? { issued: 0, sunk: 0, txCount: 0 };
    if (txNet > 0) cur.issued += txNet;
    else cur.sunk += -txNet;
    cur.txCount += 1;
    buckets.set(key, cur);
  }

  let totalIssued = 0;
  let totalSunk = 0;
  let totalTx = 0;
  const categories: CurrencyCategoryBreakdown[] = [];
  for (const meta of CURRENCY_CATEGORIES) {
    const b = buckets.get(meta.key);
    if (!b || (b.issued === 0 && b.sunk === 0)) continue;
    totalIssued += b.issued;
    totalSunk += b.sunk;
    totalTx += b.txCount;
    categories.push({
      key: meta.key,
      label: CATEGORY_LABEL.get(meta.key) ?? meta.label,
      issued_yen: b.issued,
      sunk_yen: b.sunk,
      net_yen: b.issued - b.sunk,
      tx_count: b.txCount,
    });
  }

  const net = totalIssued - totalSunk;
  return {
    date,
    issued_yen: totalIssued,
    sunk_yen: totalSunk,
    net_yen: net,
    tx_count: totalTx,
    categories,
    summary_text: buildSummaryText(totalIssued, totalSunk, net, categories),
  };
}

/** 计算最近 N 天（默认 7 天，限制 1..30 天，倒序）的「发行与回收」聚合面板。 */
export function currencyPanelRecentDays(
  c: CityService,
  windowDays = 7,
  at = c.now(),
): CurrencyRecentPanel {
  const n = Math.max(1, Math.min(30, Math.floor(windowDays)));
  const today = c.today(at);
  const days: CurrencyDayPanel[] = [];
  const totalsByKey = new Map<CurrencyCategoryKey, { issued: number; sunk: number; txCount: number }>();
  let totalIssued = 0;
  let totalSunk = 0;
  let totalTx = 0;

  for (let i = 0; i < n; i++) {
    const date = nextDate(today, -i);
    const day = computeCurrencyDayPanel(c, date);
    days.push(day);
    totalIssued += day.issued_yen;
    totalSunk += day.sunk_yen;
    totalTx += day.tx_count;
    for (const cat of day.categories) {
      const cur = totalsByKey.get(cat.key) ?? { issued: 0, sunk: 0, txCount: 0 };
      cur.issued += cat.issued_yen;
      cur.sunk += cat.sunk_yen;
      cur.txCount += cat.tx_count;
      totalsByKey.set(cat.key, cur);
    }
  }

  const categories: CurrencyCategoryBreakdown[] = [];
  for (const meta of CURRENCY_CATEGORIES) {
    const b = totalsByKey.get(meta.key);
    if (!b || (b.issued === 0 && b.sunk === 0)) continue;
    categories.push({
      key: meta.key,
      label: meta.label,
      issued_yen: b.issued,
      sunk_yen: b.sunk,
      net_yen: b.issued - b.sunk,
      tx_count: b.txCount,
    });
  }

  return {
    window_days: n,
    from_date: days[days.length - 1]!.date,
    to_date: days[0]!.date,
    days,
    totals: {
      issued_yen: totalIssued,
      sunk_yen: totalSunk,
      net_yen: totalIssued - totalSunk,
      tx_count: totalTx,
      categories,
    },
  };
}
