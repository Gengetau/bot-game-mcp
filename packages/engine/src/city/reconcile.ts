/**
 * 对账（引擎这一侧）。每天一次、每次访问关闭后一次。**只报告，不自动修**：发现不一致就写进报告，由人来看。
 *
 * 引擎能自己核对的不变量：
 *  1. 全部账户余额之和为零（复式记账）。
 *  2. 桥接系统账户余额 = Σ(已交回的访问：带回的钱 − 带出的钱) − Σ(已交接还没交回的访问：带出的钱) − Σ(未退款外卖：总价)。
 *  3. 每次已交回的访问：出门入账、回家扣回两笔都在，金额对得上。
 *  4. 室友不在访问里的时候，随身钱包里只剩被结果未知的交易锁住的钱，而且等于她名下 pending 订单的合计。
 *  5. 带着内核来历（origin_ref）的物品只会在进行中的访问里处于 held 状态。
 *  6. 被锁住的钱 = pending 订单合计 + 未结算到店点菜（at_table）已点餐费合计（所有居民）。
 *  7. 外卖订单：每笔 takeout_orders 都有对应的扣款分录（bridge:ai-house → sys:shops）和 orders 行，failed 订单有对应冲账分录。
 *  8. 主人邀约：sys:owner_topup 余额等于补额总额之负；settled 订位有双人套餐费结账分录，owner_gift_orders 有礼物扣款分录。
 *  9. 待用饮品：sys:treats 托管余额等于未领取且未退款待用饮品金额之和，且未决记录均有到期退款作业。
 * 另外列出要人处理的事（不算错误）：到家很久还没被内核确认的访问、留着寄存包裹或 pending 订单的访问。
 * 内核那一侧的核对（家里的钱和带出带回对不对得上）由内核做，两边按 visit_id 对。
 */
import { checkCivicReconcile } from './civic.js';
import { checkFinanceReconcile } from './finance.js';
import { checkEnforcementReconcile, decayViolationPoints } from './enforcement.js';
import { checkTreatsReconcile } from './treats.js';
import { checkUgcReconcile } from './ugc.js';
import { checkInboxReconcile } from './inbox.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localToUtc, nextDate } from '../core/time.js';
import { checkActivitiesReconcile } from './activities.js';
import { checkAppointmentsReconcile } from './appointments.js';
import { checkCalendarReconcile } from './calendar.js';
import { checkConsignmentReconcile } from './consignment.js';
import { checkCraftCommissionsReconcile } from './craft.js';
import { computeCurrencyDayPanel, type CurrencyDayPanel } from './currency-panel.js';
import { checkHousingReconcile } from './housing.js';
import { checkJobsReconcile } from './jobs.js';
import { checkTradeReconcile } from './trade.js';
import { BRIDGE, VISIT_HOUSE_ACCOUNT_PREFIX, accountBalance, ledgerImbalance, purseOf, visitHouseAccountOf } from './ledger.js';
import { checkOwnerDatesReconcile, type OwnerDatesReconcileSummary } from './owner-dates.js';
import { checkOwnerManageReconcile } from './owner-manage.js';
import type { CityService } from './service.js';
import { checkTakeoutReconcile, type TakeoutReconcileSummary } from './takeout.js';
import { checkVenueAuctionReconcile } from './venue-games.js';
import {
  checkHouseAllowanceReconcile,
  checkWalletMigrationReconcile,
  hasWalletMigrationTables,
  houseWalletStateOf,
  visitFundingOf,
  type HouseAllowanceReconcileSummary,
  type WalletMigrationReconcileSummary,
} from './wallet-migration.js';

export interface ReconcileFinding {
  level: 'error' | 'info';
  code: string;
  detail: Record<string, unknown>;
}

export interface ReconcileEvaluation {
  ran_at_ms: number;
  ok: boolean;
  findings: ReconcileFinding[];
  takeout: TakeoutReconcileSummary;
  owner_dates: OwnerDatesReconcileSummary;
  wallet_migration: WalletMigrationReconcileSummary;
  house_allowance: HouseAllowanceReconcileSummary;
  /** V2.5 每日货币面板「发行与回收」（纯聚合，不含居民个人明细） */
  currency_panel: CurrencyDayPanel;
}

export interface ReconcileReport {
  report_id: number;
  ran_at_ms: number;
  trigger: string;
  ok: boolean;
  findings: ReconcileFinding[];
  /** 外卖对账汇总（实时跑出的报告包含该节，历史库行可缺省） */
  takeout?: TakeoutReconcileSummary;
  /** 主人邀约对账汇总（实时跑出的报告包含该节，历史库行可缺省） */
  owner_dates?: OwnerDatesReconcileSummary;
  /** 室友钱包迁移对账汇总（实时跑出的报告包含该节，历史库行可缺省） */
  wallet_migration?: WalletMigrationReconcileSummary;
  /** 室友零花钱发行账户对账汇总（实时跑出的报告包含该节，历史库行可缺省） */
  house_allowance?: HouseAllowanceReconcileSummary;
  /** V2.5 每日货币面板「发行与回收」（由不可变账本按当日聚合生成，不改表结构） */
  currency_panel?: CurrencyDayPanel;
}

/**
 * 纯只读执行全套不变量核对（不写任何表，可用于影子快照或生产库副本离线校验）。
 */
export function evaluateReconcile(c: CityService): ReconcileEvaluation {
  const now = c.now();
  const findings: ReconcileFinding[] = [];
  const err = (code: string, detail: Record<string, unknown>) => findings.push({ level: 'error', code, detail });
  const info = (code: string, detail: Record<string, unknown>) => findings.push({ level: 'info', code, detail });

  // I1：全账本复式记账零和
  const imbalance = ledgerImbalance(c);
  if (imbalance !== 0) err('ledger_imbalance', { sum: imbalance });

  const txEntries = (cause: string): { account_id: string; delta: number }[] | null => {
    const t = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', cause);
    if (!t) return null;
    return c.db.all<{ account_id: string; delta: number }>(
      'SELECT account_id, delta FROM ledger_entries WHERE transaction_id = ?',
      t.transaction_id,
    );
  };
  const deltaOf = (entries: { account_id: string; delta: number }[] | null, accountId: string): number | null => {
    if (!entries) return null;
    return entries.filter((e) => e.account_id === accountId).reduce((s, e) => s + Number(e.delta), 0);
  };

  // I2 & I3：按访问创建时固化的 funding_mode 分账核对桥接池和进出分录
  const visits = c.db.all<Row>(
    "SELECT visit_id, actor_id, resident_id, state, carry_yen, purse_final_yen, settled_at, settlement_json, plan_json FROM visits WHERE state NOT IN ('prepared','aborted')",
  );
  let expectedBridge = 0;
  for (const v of visits) {
    const visitId = String(v.visit_id);
    const residentId = String(v.resident_id);
    const fb = visitFundingOf(c, { visit_id: visitId, resident_id: residentId, plan_json: String(v.plan_json) });
    const released = v.state === 'closed' || v.state === 'reconcile';
    const carryYen = Number(v.carry_yen);
    const finalYen = Number(v.purse_final_yen ?? 0);

    if (fb.funding_mode === 'city_personal') {
      if (fb.payer !== 'self' || fb.funding_account !== purseOf(residentId)) {
        err('visit_funding_binding_mismatch', { visit_id: visitId, binding: fb, expected_account: purseOf(residentId) });
      }
      if (carryYen !== 0) {
        err('visit_in_mismatch', { visit_id: visitId, funding_mode: fb.funding_mode, expected: 0, found: carryYen });
      }
      const inEntries = txEntries(`visit:${visitId}:in`);
      if (inEntries !== null) {
        err('visit_in_mismatch', { visit_id: visitId, funding_mode: fb.funding_mode, unexpected_tx: `visit:${visitId}:in` });
      }
      const outEntries = txEntries(`visit:${visitId}:out`);
      if (outEntries !== null) {
        err('visit_out_mismatch', { visit_id: visitId, funding_mode: fb.funding_mode, unexpected_tx: `visit:${visitId}:out` });
      }
      if ((released || v.state === 'settled') && finalYen !== 0) {
        err('visit_out_mismatch', { visit_id: visitId, funding_mode: fb.funding_mode, expected: 0, found: finalYen });
      }
      const badBridgeRefund = c.db.scalar(
        `SELECT COUNT(*) FROM ledger_transactions t
         JOIN ledger_entries e ON e.transaction_id = t.transaction_id
         WHERE t.visit_id = ? AND t.kind = 'order_refund' AND e.account_id = ?`,
        visitId,
        BRIDGE,
      );
      if (badBridgeRefund > 0) {
        err('city_personal_bridge_refund', { visit_id: visitId, count: badBridgeRefund });
      }
    } else {
      const expectedAccount =
        fb.funding_mode === 'bridge_house_errand' ? visitHouseAccountOf(visitId) : purseOf(residentId);
      if (
        (fb.funding_mode === 'bridge_house_errand' && fb.payer !== 'house') ||
        fb.funding_account !== expectedAccount
      ) {
        err('visit_funding_binding_mismatch', { visit_id: visitId, binding: fb, expected_account: expectedAccount });
      }
      expectedBridge += released ? finalYen - carryYen : -carryYen;
      const inEntries = txEntries(`visit:${visitId}:in`);
      const inBridge = deltaOf(inEntries, BRIDGE);
      const inTarget = deltaOf(inEntries, fb.funding_account);
      const inAccountsOk =
        inEntries !== null && inEntries.every((e) => e.account_id === BRIDGE || e.account_id === fb.funding_account);
      // 带出 0 日元的访问没有入账分录，只有交易头（inEntries = []，deltaOf = 0）
      if (!inAccountsOk || inBridge !== -carryYen || inTarget !== carryYen) {
        err('visit_in_mismatch', {
          visit_id: visitId,
          funding_mode: fb.funding_mode,
          funding_account: fb.funding_account,
          expected: -carryYen,
          found: inBridge,
          found_target: inTarget,
        });
      }
      if (released) {
        const outEntries = txEntries(`visit:${visitId}:out`);
        const outBridge = deltaOf(outEntries, BRIDGE);
        const outTarget = deltaOf(outEntries, fb.funding_account);
        const outAccountsOk =
          outEntries !== null && outEntries.every((e) => e.account_id === BRIDGE || e.account_id === fb.funding_account);
        if (!outAccountsOk || outBridge !== finalYen || outTarget !== -finalYen) {
          err('visit_out_mismatch', {
            visit_id: visitId,
            funding_mode: fb.funding_mode,
            funding_account: fb.funding_account,
            expected: finalYen,
            found: outBridge,
            found_target: outTarget,
          });
        }
      }
    }

    if (v.state === 'settled' && now - Number(v.settled_at ?? now) > 60 * 60_000) {
      info('awaiting_release', { visit_id: visitId, settled_at_ms: Number(v.settled_at) });
    }
    if (v.state === 'reconcile') {
      const pendingCount = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", visitId);
      const s = parseJson<{ pending?: unknown[]; items?: { fate: string }[] }>(v.settlement_json as string, {});
      info('visit_needs_attention', {
        visit_id: visitId,
        pending_orders: pendingCount || (s.pending?.length ?? 0),
        locker_items: (s.items ?? []).filter((i) => i.fate === 'locker').length,
      });
    }
  }
  // 关单后确认为 failed 的桥接未决订单会通过 order_refund 分录把解锁日元退回桥接池
  expectedBridge += c.db.scalar(
    "SELECT COALESCE(SUM(e.delta), 0) FROM ledger_entries e JOIN ledger_transactions t ON t.transaction_id = e.transaction_id WHERE t.kind = 'order_refund' AND e.account_id = ?",
    BRIDGE,
  );
  // I7：核对外卖订单与资金绑定，仅将桥接模式未退款外卖净额计入桥接池期望余额
  const takeoutCheck = checkTakeoutReconcile(c, err);
  expectedBridge += takeoutCheck.expectedBridgeDelta;
  const bridge = accountBalance(c, BRIDGE);
  if (bridge !== expectedBridge) err('bridge_balance_mismatch', { expected: expectedBridge, found: bridge });

  // I4：分户核对室友个人钱包与按次隔离的家用差事系统账户 visit-house:<visit_id>
  for (const m of c.db.all<{ actor_id: string; resident_id: string }>('SELECT actor_id, resident_id FROM house_members')) {
    const purseAcctId = purseOf(m.resident_id);
    const acct = c.db.get<{ balance: number; held: number }>('SELECT balance, held FROM accounts WHERE account_id = ?', purseAcctId);
    const balance = Number(acct?.balance ?? 0);
    const held = Number(acct?.held ?? 0);
    if (balance < 0 || held < 0 || held > balance) {
      err('resident_account_bounds', { actor_id: m.actor_id, account_id: purseAcctId, balance, held });
    }
    const st = houseWalletStateOf(c, m.actor_id);
    const cityOwnedPersonal = st?.status === 'migrated' || st?.status === 'rollback_frozen';
    if (!cityOwnedPersonal) {
      const openRows = c.db.all<{ visit_id: string; resident_id: string; state: string; purse_final_yen: number | null; plan_json: string }>(
        "SELECT visit_id, resident_id, state, purse_final_yen, plan_json FROM visits WHERE resident_id = ? AND state IN ('active','returning','settled')",
        m.resident_id,
      );
      const openOnPurse = openRows.find((ov) => visitFundingOf(c, ov).funding_account === purseAcctId);
      if (!openOnPurse && balance !== held) err('purse_not_empty_at_home', { actor_id: m.actor_id, balance, held });
      if (openOnPurse?.state === 'settled' && balance !== Number(openOnPurse.purse_final_yen ?? 0) + held) {
        err('purse_mismatch_at_door', { actor_id: m.actor_id, balance, held, purse_final_yen: openOnPurse.purse_final_yen });
      }
    }
  }

  const visitHouseAccounts = c.db.all<{ account_id: string; kind: string; resident_id: string | null; balance: number; held: number }>(
    "SELECT account_id, kind, resident_id, balance, held FROM accounts WHERE account_id LIKE 'visit-house:%' ORDER BY account_id",
  );
  for (const vh of visitHouseAccounts) {
    const visitId = vh.account_id.slice(VISIT_HOUSE_ACCOUNT_PREFIX.length);
    const balance = Number(vh.balance);
    const held = Number(vh.held);
    if (vh.kind !== 'system' || vh.resident_id !== null) {
      err('visit_house_account_invalid', { account_id: vh.account_id, kind: vh.kind, resident_id: vh.resident_id });
    }
    if (balance < 0 || held < 0 || held > balance) {
      err('visit_house_account_bounds', { account_id: vh.account_id, balance, held });
    }
    const vRow = c.db.get<{ visit_id: string; resident_id: string; state: string; purse_final_yen: number | null; plan_json: string }>(
      'SELECT visit_id, resident_id, state, purse_final_yen, plan_json FROM visits WHERE visit_id = ?',
      visitId,
    );
    const fb = vRow ? visitFundingOf(c, vRow) : null;
    if (!vRow || !fb || fb.funding_mode !== 'bridge_house_errand' || fb.funding_account !== vh.account_id) {
      err('visit_house_account_orphan', { account_id: vh.account_id, visit_id: visitId, visit_state: vRow?.state ?? null });
      continue;
    }
    if (vRow.state === 'closed' || vRow.state === 'reconcile' || vRow.state === 'aborted' || vRow.state === 'prepared') {
      if (balance !== held) {
        err('visit_house_not_empty_after_close', {
          account_id: vh.account_id,
          visit_id: visitId,
          visit_state: vRow.state,
          balance,
          held,
        });
      }
    } else if (vRow.state === 'settled') {
      if (balance !== Number(vRow.purse_final_yen ?? 0) + held) {
        err('visit_house_mismatch_at_door', {
          account_id: vh.account_id,
          visit_id: visitId,
          balance,
          held,
          purse_final_yen: vRow.purse_final_yen,
        });
      }
    }
  }

  // I6：按资金账户分列核对 accounts.held（居民个人账户与 visit-house:* 隔离账户互不串账）
  const hasFundingTbl = hasWalletMigrationTables(c);
  const pendingOrders = hasFundingTbl
    ? c.db.all<{ order_id: string; resident_id: string; visit_id: string | null; yen: number; funding_account: string }>(
        `SELECT o.order_id, o.resident_id, o.visit_id, o.yen,
                COALESCE(fb.funding_account, 'acct:' || o.resident_id) AS funding_account
         FROM orders o
         LEFT JOIN funding_bindings fb ON fb.entity_kind = 'order' AND fb.entity_id = o.order_id
         WHERE o.status = 'pending'`,
      )
    : c.db.all<{ order_id: string; resident_id: string; visit_id: string | null; yen: number; funding_account: string }>(
        "SELECT order_id, resident_id, visit_id, yen, ('acct:' || resident_id) AS funding_account FROM orders WHERE status = 'pending'",
      );

  const pendingByAccount = new Map<string, number>();
  for (const po of pendingOrders) {
    const acctId = String(po.funding_account);
    pendingByAccount.set(acctId, (pendingByAccount.get(acctId) ?? 0) + Number(po.yen));
    if (acctId.startsWith(VISIT_HOUSE_ACCOUNT_PREFIX)) {
      const boundVisitId = acctId.slice(VISIT_HOUSE_ACCOUNT_PREFIX.length);
      if (po.visit_id !== boundVisitId) {
        err('house_errand_order_mismatch', {
          order_id: po.order_id,
          order_visit_id: po.visit_id,
          funding_account: acctId,
        });
      }
    }
  }

  const hasAtTableHeld =
    c.db.scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'reservations'") > 0 &&
    c.db.all<{ name: string }>('PRAGMA table_info(reservations)').some((col) => col.name === 'total_yen');
  const pendingDatesByResident = new Map<string, number>();
  if (hasAtTableHeld) {
    for (const row of c.db.all<{ owner_id: string; total: number }>(
      "SELECT owner_id, COALESCE(SUM(total_yen), 0) AS total FROM reservations WHERE mode = 'at_table' AND status IN ('held','confirmed','kept') GROUP BY owner_id",
    )) {
      pendingDatesByResident.set(row.owner_id, Number(row.total));
    }
  }

  const checkedHeldAccounts = new Set<string>();
  for (const acct of c.db.all<{ account_id: string; resident_id: string; held: number }>(
    "SELECT account_id, resident_id, held FROM accounts WHERE kind = 'resident'",
  )) {
    checkedHeldAccounts.add(acct.account_id);
    const pendingOrd = pendingByAccount.get(acct.account_id) ?? 0;
    const pendingDates = pendingDatesByResident.get(acct.resident_id) ?? 0;
    const expectedHeld = pendingOrd + pendingDates;
    if (Number(acct.held) !== expectedHeld) {
      err('held_mismatch', {
        resident_id: acct.resident_id,
        account_id: acct.account_id,
        held: Number(acct.held),
        pending_orders_yen: pendingOrd,
        ...(pendingDates > 0 ? { pending_at_table_yen: pendingDates } : {}),
      });
    }
  }
  for (const vh of visitHouseAccounts) {
    checkedHeldAccounts.add(vh.account_id);
    const pendingOrd = pendingByAccount.get(vh.account_id) ?? 0;
    if (Number(vh.held) !== pendingOrd) {
      err('house_errand_held_mismatch', {
        account_id: vh.account_id,
        held: Number(vh.held),
        pending_orders_yen: pendingOrd,
      });
    }
  }
  for (const [acctId, pendingOrd] of pendingByAccount) {
    if (!checkedHeldAccounts.has(acctId) && pendingOrd > 0) {
      err('held_mismatch', { account_id: acctId, held: 0, pending_orders_yen: pendingOrd });
    }
  }

  const stray = c.db.all<Row>(
    `SELECT i.item_id, i.owner_id, i.visit_id
     FROM items i
     JOIN residents r ON r.resident_id = i.owner_id
     LEFT JOIN visits v ON v.visit_id = i.visit_id
     WHERE r.origin = 'house'
       AND i.state = 'held'
       AND i.quantity > 0
       AND (v.state IS NULL OR v.state NOT IN ('active','returning','settled') OR v.resident_id <> i.owner_id)`,
  );
  for (const s of stray) err('carried_item_outside_visit', { item_id: s.item_id, visit_id: s.visit_id });

  const badDeposits = c.db.all<Row>(
    `SELECT d.deposit_id, d.item_id, d.sender_id, d.type, d.quantity AS dep_qty,
            i.owner_id, i.state, i.quantity AS item_qty
     FROM locker_deposits d
     LEFT JOIN items i ON i.item_id = d.item_id
     WHERE d.status = 'active'
       AND (
         i.item_id IS NULL
         OR i.state <> 'locker'
         OR i.owner_id <> d.sender_id
         OR i.type <> d.type
         OR i.quantity <> d.quantity
         OR (SELECT COUNT(*) FROM locker_deposits d2 WHERE d2.item_id = d.item_id AND d2.status = 'active') <> 1
       )`,
  );
  for (const bd of badDeposits) {
    err('locker_deposit_mismatch', {
      deposit_id: bd.deposit_id,
      item_id: bd.item_id,
      deposit_qty: Number(bd.dep_qty),
      item_qty: bd.item_qty === null ? null : Number(bd.item_qty),
      item_state: bd.state ?? null,
    });
  }

  const failedJobs = c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE status = 'failed'");
  if (failedJobs > 0) err('failed_jobs', { count: failedJobs });
  const stuckJobs = c.db.scalar(
    "SELECT COUNT(*) FROM scheduled_jobs WHERE status = 'pending' AND attempts >= 5 AND (? OR kind NOT IN ('chronicle_daily','chronicle_weekly'))",
    c.chronicleEffective ? 1 : 0,
  );
  if (stuckJobs > 0) err('stuck_jobs', { count: stuckJobs });

  // 主人邀约一节：核对补额来源 sys:owner_topup、约会双人结账与礼物扣款分录
  const ownerDatesCheck = checkOwnerDatesReconcile(c, err);

  // V2.2 住宅区与住处：核对住处状态、陈设位与空间物品归属一致性
  checkHousingReconcile(c, err);
  checkFinanceReconcile(c, err);
  checkTreatsReconcile(c, err);
  checkEnforcementReconcile(c, err);
  checkCivicReconcile(c, err);
  checkUgcReconcile(c, err);
  checkInboxReconcile(c, err);
  checkOwnerManageReconcile(c, err);

  // V2.3 持久活动、V2.5 打工/制作委托/寄售/当面交易与 V2.6 旧物密封竞拍对账
  checkActivitiesReconcile(c, err);
  checkJobsReconcile(c, err);
  checkCraftCommissionsReconcile(c, err);
  checkConsignmentReconcile(c, err);
  checkTradeReconcile(c, err);
  // V2.6 C6-A：核对旧物密封竞拍托管账户 sys:auction 与活跃出价押金之和一致
  checkVenueAuctionReconcile(c, err);
  // V2.6 C6-E：核对城市日历时间窗合法性与未结邀约定时任务完整性
  checkCalendarReconcile(c, err);
  checkAppointmentsReconcile(c, err);

  // 室友钱包迁移与零花钱发行账户对账
  const walletMigrationSummary = checkWalletMigrationReconcile(c, err);
  const houseAllowanceSummary = checkHouseAllowanceReconcile(c, err);
  const currencyPanel = computeCurrencyDayPanel(c, c.today(now));

  const ok = !findings.some((f) => f.level === 'error');
  return {
    ran_at_ms: now,
    ok,
    findings,
    takeout: takeoutCheck.summary,
    owner_dates: ownerDatesCheck.summary,
    wallet_migration: walletMigrationSummary,
    house_allowance: houseAllowanceSummary,
    currency_panel: currencyPanel,
  };
}

/** 跑一次对账并写报告。在调用方的事务里（或自己开一个）。 */
export function runReconcile(c: CityService, trigger: string): ReconcileReport {
  return c.commit(() => {
    const evalRes = evaluateReconcile(c);
    const { lastInsertRowid } = c.db.run(
      'INSERT INTO reconcile_reports(ran_at, trigger, ok, findings_json) VALUES (?,?,?,?)',
      evalRes.ran_at_ms,
      trigger,
      evalRes.ok ? 1 : 0,
      JSON.stringify(evalRes.findings),
    );
    if (!evalRes.ok) {
      c.log(
        `[city] 对账发现不一致（${trigger}）：${evalRes.findings
          .filter((f) => f.level === 'error')
          .map((f) => f.code)
          .join('、')}`,
      );
    }
    return {
      report_id: Number(lastInsertRowid),
      ran_at_ms: evalRes.ran_at_ms,
      trigger,
      ok: evalRes.ok,
      findings: evalRes.findings,
      takeout: evalRes.takeout,
      owner_dates: evalRes.owner_dates,
      wallet_migration: evalRes.wallet_migration,
      house_allowance: evalRes.house_allowance,
      currency_panel: evalRes.currency_panel,
    };
  });
}

export function latestReconcile(c: CityService, limit = 5): ReconcileReport[] {
  return c.db
    .all<Row>('SELECT * FROM reconcile_reports ORDER BY report_id DESC LIMIT ?', limit)
    .map((r) => {
      const ranAt = Number(r.ran_at);
      return {
        report_id: Number(r.report_id),
        ran_at_ms: ranAt,
        trigger: String(r.trigger),
        ok: Number(r.ok) === 1,
        findings: parseJson<ReconcileFinding[]>(r.findings_json as string, []),
        currency_panel: computeCurrencyDayPanel(c, c.today(ranAt)),
      };
    });
}

function scheduleDaily(c: CityService, now: number): void {
  const today = c.today(now);
  let due = localToUtc(c.params.timezone, today, c.params.reconcileHour, 0);
  let date = today;
  if (due <= now) {
    date = nextDate(today);
    due = localToUtc(c.params.timezone, date, c.params.reconcileHour, 0);
  }
  c.schedule('reconcile_daily', `reconcile:${date}`, due);
}

export function installReconcile(c: CityService): void {
  c.jobHandlers.set('reconcile_daily', (_payload, _job, now) => {
    // 律法 A2：每日检查 30 天无新违规的居民并自动清零违规分
    decayViolationPoints(c, now);
    runReconcile(c, 'daily');
    scheduleDaily(c, now);
  });
  c.hooks.recover.push((now) => scheduleDaily(c, now));

  // 每个世界日做一次一致备份（在事务之外）。备份失败只记日志，不影响城市运行
  c.hooks.tick.push((now) => {
    if (c.db.inMemory || c.params.backupKeep <= 0) return;
    const today = c.today(now);
    if (c.db.getMeta('last_backup_ok_date') === today || c.db.getMeta('last_backup_date') === today) return;
    const lastAttempt = Number(c.db.getMeta('last_backup_attempt_ms') ?? 0);
    if (lastAttempt > 0 && now - lastAttempt < 5 * 60_000) return;
    try {
      const out = c.backup();
      if (out) {
        c.db.tx(() => {
          c.db.setMeta('last_backup_ok_date', today);
          c.db.setMeta('last_backup_date', today);
          c.db.setMeta('last_backup_attempt_ms', String(now));
          c.db.setMeta('last_backup_error', '');
        });
        c.log(`[city] 已备份到 ${out.path}（${Math.round(out.bytes / 1024)} KiB，${Math.round(out.ms)} ms，已验证可恢复）`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      c.log(`[city] 备份失败：${msg}`);
      try {
        c.db.tx(() => {
          c.db.setMeta('last_backup_attempt_ms', String(now));
          c.db.setMeta('last_backup_error', msg.slice(0, 300));
        });
      } catch {
        /* 数据库不可写时跳过元数据更新，待恢复后继续重试 */
      }
    }
  });
}
