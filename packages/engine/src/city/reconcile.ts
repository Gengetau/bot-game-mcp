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
 * 另外列出要人处理的事（不算错误）：到家很久还没被内核确认的访问、留着寄存包裹或 pending 订单的访问。
 * 内核那一侧的核对（家里的钱和带出带回对不对得上）由内核做，两边按 visit_id 对。
 */
import { checkFinanceReconcile } from './finance.js';
import { checkEnforcementReconcile, decayViolationPoints } from './enforcement.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localToUtc, nextDate } from '../core/time.js';
import { checkActivitiesReconcile } from './activities.js';
import { checkHousingReconcile } from './housing.js';
import { BRIDGE, accountBalance, ledgerImbalance, purseOf } from './ledger.js';
import { checkOwnerDatesReconcile, type OwnerDatesReconcileSummary } from './owner-dates.js';
import type { CityService } from './service.js';
import { checkTakeoutReconcile, type TakeoutReconcileSummary } from './takeout.js';

export interface ReconcileFinding {
  level: 'error' | 'info';
  code: string;
  detail: Record<string, unknown>;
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
}

/** 跑一次对账并写报告。在调用方的事务里（或自己开一个）。 */
export function runReconcile(c: CityService, trigger: string): ReconcileReport {
  return c.commit(() => {
    const now = c.now();
    const findings: ReconcileFinding[] = [];
    const err = (code: string, detail: Record<string, unknown>) => findings.push({ level: 'error', code, detail });
    const info = (code: string, detail: Record<string, unknown>) => findings.push({ level: 'info', code, detail });

    const imbalance = ledgerImbalance(c);
    if (imbalance !== 0) err('ledger_imbalance', { sum: imbalance });

    const visits = c.db.all<Row>("SELECT visit_id, actor_id, resident_id, state, carry_yen, purse_final_yen, settled_at, settlement_json FROM visits WHERE state NOT IN ('prepared','aborted')");
    let expectedBridge = 0;
    for (const v of visits) {
      const released = v.state === 'closed' || v.state === 'reconcile';
      expectedBridge += released ? Number(v.purse_final_yen ?? 0) - Number(v.carry_yen) : -Number(v.carry_yen);
      const sumOf = (cause: string): number | null => {
        const t = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', cause);
        if (!t) return null;
        return c.db.scalar('SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?', t.transaction_id, BRIDGE);
      };
      const inn = sumOf(`visit:${v.visit_id}:in`);
      // 带出 0 日元的访问没有入账分录，只有交易头
      if (inn === null || inn !== -Number(v.carry_yen)) err('visit_in_mismatch', { visit_id: v.visit_id, expected: -Number(v.carry_yen), found: inn });
      if (released) {
        const out = sumOf(`visit:${v.visit_id}:out`);
        if (out === null || out !== Number(v.purse_final_yen ?? 0)) err('visit_out_mismatch', { visit_id: v.visit_id, expected: Number(v.purse_final_yen ?? 0), found: out });
      }
      if (v.state === 'settled' && now - Number(v.settled_at ?? now) > 60 * 60_000) info('awaiting_release', { visit_id: v.visit_id, settled_at_ms: Number(v.settled_at) });
      if (v.state === 'reconcile') {
        const pendingCount = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", v.visit_id);
        const s = parseJson<{ pending?: unknown[]; items?: { fate: string }[] }>(v.settlement_json as string, {});
        info('visit_needs_attention', {
          visit_id: v.visit_id,
          pending_orders: pendingCount || (s.pending?.length ?? 0),
          locker_items: (s.items ?? []).filter((i) => i.fate === 'locker').length,
        });
      }
    }
    // 关单后确认为 failed 的未决订单会通过 order_refund 分录把解锁日元退回桥接池
    expectedBridge += c.db.scalar(
      "SELECT COALESCE(SUM(e.delta), 0) FROM ledger_entries e JOIN ledger_transactions t ON t.transaction_id = e.transaction_id WHERE t.kind = 'order_refund' AND e.account_id = ?",
      BRIDGE,
    );
    // 外卖一节：核对每笔外卖订单的扣款、冲账与 orders 记录，并将未退款外卖净额计入桥接池期望余额
    const takeoutCheck = checkTakeoutReconcile(c, err);
    expectedBridge += takeoutCheck.expectedBridgeDelta;
    const bridge = accountBalance(c, BRIDGE);
    if (bridge !== expectedBridge) err('bridge_balance_mismatch', { expected: expectedBridge, found: bridge });

    for (const m of c.db.all<{ actor_id: string; resident_id: string }>('SELECT actor_id, resident_id FROM house_members')) {
      const acct = c.db.get<{ balance: number; held: number }>('SELECT balance, held FROM accounts WHERE account_id = ?', purseOf(m.resident_id));
      const open = c.db.get<{ state: string; purse_final_yen: number | null }>("SELECT state, purse_final_yen FROM visits WHERE resident_id = ? AND state IN ('active','returning','settled')", m.resident_id);
      const balance = acct?.balance ?? 0;
      const held = acct?.held ?? 0;
      if (!open && balance !== held) err('purse_not_empty_at_home', { actor_id: m.actor_id, balance, held });
      if (open?.state === 'settled' && balance !== Number(open.purse_final_yen ?? 0) + held) err('purse_mismatch_at_door', { actor_id: m.actor_id, balance, held, purse_final_yen: open.purse_final_yen });
    }

    const hasAtTableHeld =
      c.db.scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'reservations'") > 0 &&
      c.db.all<{ name: string }>('PRAGMA table_info(reservations)').some((col) => col.name === 'total_yen');
    const heldRows = hasAtTableHeld
      ? c.db.all<Row>(
          `SELECT a.resident_id AS resident_id,
                  a.held AS held,
                  COALESCE((SELECT SUM(yen) FROM orders o WHERE o.resident_id = a.resident_id AND o.status = 'pending'), 0) AS pending,
                  COALESCE((SELECT SUM(r.total_yen) FROM reservations r WHERE r.owner_id = a.resident_id AND r.mode = 'at_table' AND r.status IN ('held','confirmed','kept')), 0) AS pending_dates
           FROM accounts a
           WHERE a.kind = 'resident'`,
        )
      : c.db.all<Row>(
          "SELECT a.resident_id AS resident_id, a.held AS held, COALESCE((SELECT SUM(yen) FROM orders o WHERE o.resident_id = a.resident_id AND o.status = 'pending'), 0) AS pending, 0 AS pending_dates FROM accounts a WHERE a.kind = 'resident'",
        );
    for (const row of heldRows) {
      const expectedHeld = Number(row.pending) + Number(row.pending_dates);
      if (Number(row.held) !== expectedHeld) {
        err('held_mismatch', {
          resident_id: row.resident_id,
          held: Number(row.held),
          pending_orders_yen: Number(row.pending),
          ...(Number(row.pending_dates) > 0 ? { pending_at_table_yen: Number(row.pending_dates) } : {}),
        });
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
    checkEnforcementReconcile(c, err);

    // V2.3 持久活动：核对进行中活动与 activity_finish 定时作业及居民位置一致性
    checkActivitiesReconcile(c, err);

    const ok = !findings.some((f) => f.level === 'error');
    const { lastInsertRowid } = c.db.run('INSERT INTO reconcile_reports(ran_at, trigger, ok, findings_json) VALUES (?,?,?,?)', now, trigger, ok ? 1 : 0, JSON.stringify(findings));
    if (!ok) c.log(`[city] 对账发现不一致（${trigger}）：${findings.filter((f) => f.level === 'error').map((f) => f.code).join('、')}`);
    return {
      report_id: Number(lastInsertRowid),
      ran_at_ms: now,
      trigger,
      ok,
      findings,
      takeout: takeoutCheck.summary,
      owner_dates: ownerDatesCheck.summary,
    };
  });
}

export function latestReconcile(c: CityService, limit = 5): ReconcileReport[] {
  return c.db
    .all<Row>('SELECT * FROM reconcile_reports ORDER BY report_id DESC LIMIT ?', limit)
    .map((r) => ({ report_id: Number(r.report_id), ran_at_ms: Number(r.ran_at), trigger: String(r.trigger), ok: Number(r.ok) === 1, findings: parseJson<ReconcileFinding[]>(r.findings_json as string, []) }));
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
