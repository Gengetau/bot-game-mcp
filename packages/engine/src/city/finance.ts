/** 晴空金库：游戏内储蓄、公益捐赠与纯只读财政投影。所有变动在调用方的城市事务内完成。 */
import { CityError, cityPrecondition } from './errors.js';
import { accountBalance, BANK_VAULT, CIVIC_FUND, CIVIC_ESCROW, ledger, purseOf } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { spendable } from './trips.js';
import { checkHouseFinanceEligibility } from './wallet-migration.js';

export const BANK_TERMINALS = new Set(['hiyorizaka:station', 'ryokogai:station', 'kumominato:station']);
const DAY = 86_400_000;
const TERM = 7 * DAY;
const MAX_PRINCIPAL = 500_000;
const MAX_INTEREST = 1_500;
type Kind = 'safe' | 'term7';
export type FinanceAction = 'bank_deposit' | 'bank_withdraw' | 'donate_civic';
export type FinanceInput = { kind?: unknown; amount?: unknown; deposit_id?: unknown };
type Issue = { code: 'BAD_REQUEST' | 'PRECONDITION_FAILED'; reason: string; say: string };
type Deposit = {
  id: number; resident_id: string; kind: Kind; principal_yen: number; eligible_yen: number;
  opened_at: number; matures_at: number | null; interest_paid_yen: number;
};

function issue(reason: string, say: string, code: Issue['code'] = 'PRECONDITION_FAILED'): Issue {
  return { code, reason, say };
}

function yen(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}
function depositId(value: unknown): number | null {
  return typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? yen(Number(value)) : yen(value);
}
function safe(c: CityService, id: string): Deposit | undefined {
  return c.db.get<Deposit>("SELECT * FROM bank_deposits WHERE resident_id=? AND kind='safe' AND status='open'", id);
}
function term(c: CityService, resident: string, id: number): Deposit | undefined {
  return c.db.get<Deposit>("SELECT * FROM bank_deposits WHERE id=? AND resident_id=? AND kind='term7' AND status='open'", id, resident);
}

/** 复用室友返程预留 / 挂起资金与单户钱包迁移资格规则；预检与执行都不允许在站外或未授权状态办理。 */
export function checkFinance(
  c: CityService, who: CityResident, type: FinanceAction, raw?: FinanceInput, visitId?: string | null,
): Issue | null {
  if (!c.financeEffective) return issue('unknown_action', '晴空金库未开放。', 'BAD_REQUEST');
  if (who.origin === 'house') {
    const elig = checkHouseFinanceEligibility(c, who, visitId);
    if (!elig.eligible) {
      // 全局室友金融总开关关闭时沿用主干既有错误码 house_finance_disabled，单户未迁/冻结/家用差事原因原样透传
      const reason = elig.reason === 'finance_house_disabled' ? 'house_finance_disabled' : elig.reason;
      return issue(reason, elig.message);
    }
  }
  if (who.trip_id || !who.place_id || !BANK_TERMINALS.has(who.place_id)) {
    return issue('bank_terminal_required', '请到日和坂站、棱光街站或云港站的晴空金库终端办理。');
  }
  if (!raw) return null;
  if (type === 'bank_withdraw' && raw.deposit_id !== undefined) {
    const id = depositId(raw.deposit_id);
    if (!id || raw.amount !== undefined) return issue('bad_bank_withdrawal', '定期支取只填有效的 deposit_id。', 'BAD_REQUEST');
    const pending = term(c, who.resident_id, id);
    if (!pending) return issue('bank_deposit_not_found', '没有这笔可取的本人定期。');
    if (pending.matures_at! <= c.now()) return issue('bank_maturity_pending', '定期已到期，待结息后请从活期支取。');
    return null;
  }
  const amount = yen(raw.amount);
  if (!amount || (type === 'donate_civic' && amount < 100)) {
    return issue('bad_bank_amount', type === 'donate_civic' ? '捐赠至少 ¥100，须为整数。' : '金额须为正整数日元。', 'BAD_REQUEST');
  }
  if (type === 'bank_deposit' && raw.kind !== 'safe' && raw.kind !== 'term7') {
    return issue('bad_bank_kind', '存款种类须为 safe（活期）或 term7（7 日定期）。', 'BAD_REQUEST');
  }
  if (type === 'bank_withdraw') {
    if ((safe(c, who.resident_id)?.principal_yen ?? 0) < amount) return issue('insufficient_bank_balance', '活期余额不足。');
  } else {
    const money = spendable(c, who);
    if (amount > money.yen) return issue(money.returnReserveYen > 0 ? 'return_fare_reserved' : 'insufficient_funds', '可用余额不足。');
  }
  return null;
}

function creditSafe(c: CityService, id: string, amount: number, at: number): number {
  const row = safe(c, id);
  if (row) {
    c.db.run('UPDATE bank_deposits SET principal_yen=principal_yen+? WHERE id=?', amount, row.id);
    return row.id;
  }
  return c.db.run("INSERT INTO bank_deposits(resident_id,kind,principal_yen,opened_at,status) VALUES (?,'safe',?,?,'open')",
    id, amount, at).lastInsertRowid;
}
function scheduleTerm(c: CityService, due: number): void {
  c.schedule('bank_term_mature', `bank:term:${due}`, due, { due });
}

/** 同一到期时刻合批，补跑也用原定时间；以整数最大余数法分配不足的公益池。 */
function settleBatch(c: CityService, due: number): void {
  const rows = c.db.all<Deposit>("SELECT * FROM bank_deposits WHERE status='open' AND kind='term7' AND matures_at=? ORDER BY id", due);
  const room = new Map<string, number>();
  const claims = rows.map((r) => {
    const unused = room.get(r.resident_id) ?? Math.max(0, MAX_INTEREST - c.db.scalar(
      "SELECT COALESCE(SUM(interest_paid_yen),0) FROM bank_deposits WHERE resident_id=? AND status='matured' AND matures_at>? AND matures_at<=?",
      r.resident_id, due - TERM, due,
    ));
    const want = Math.min(unused, Math.floor(r.eligible_yen * 3 / 1000));
    room.set(r.resident_id, unused - want);
    return { r, want, pay: 0, rest: 0n };
  });
  const requested = claims.reduce((n, x) => n + BigInt(x.want), 0n);
  const balance = accountBalance(c, CIVIC_FUND);
  if (balance < 0) throw new Error('公益池余额异常：不可结息。');
  const pool = requested < BigInt(balance) ? requested : BigInt(balance);
  if (requested > 0n) {
    let left = Number(pool);
    for (const x of claims) {
      const share = pool * BigInt(x.want);
      x.pay = Number(share / requested);
      x.rest = share % requested;
      left -= x.pay;
    }
    for (const x of [...claims].sort((a, b) => a.rest === b.rest ? a.r.id - b.r.id : a.rest > b.rest ? -1 : 1)) {
      if (left === 0) break;
      x.pay++;
      left--;
    }
  }
  for (const { r, pay } of claims) {
    // 本金原本就在金库，只改变存款形态；利息记入该居民活期，不增加随身可花的钱。
    if (pay) {
      const acct = purseOf(r.resident_id);
      const booked = ledger(c, `bank:income:${r.id}`, 'bank_term_interest', '晴空金库定期利息',
        [[CIVIC_FUND, -pay], [acct, pay], [acct, -pay], [BANK_VAULT, pay]]);
      if (!booked) throw new Error('定期结息已有分录但存款未结清。');
    }
    creditSafe(c, r.resident_id, r.principal_yen + pay, due);
    c.db.run("UPDATE bank_deposits SET status='matured',closed_at=?,interest_paid_yen=? WHERE id=?", due, pay, r.id);
  }
}

export function performFinance(c: CityService, who: CityResident, type: FinanceAction, raw: FinanceInput, at: number, visitId: string | null) {
  const gate = checkFinance(c, who, type, undefined, visitId);
  if (gate) throw new CityError(gate.code, gate.say, gate.reason);
  const invalid = checkFinance(c, who, type, raw, visitId);
  if (invalid) throw new CityError(invalid.code, invalid.say, invalid.reason);
  const acct = purseOf(who.resident_id);
  const amount = yen(raw.amount);
  if (type === 'donate_civic') {
    if (!ledger(c, c.id('donation'), 'civic_donation', '公益捐赠', [[acct, -amount!], [CIVIC_FUND, amount!]], visitId)) {
      throw new Error('公益捐赠分录编号重复。');
    }
    return { status: 'completed', donated_yen: amount };
  }
  if (type === 'bank_deposit') {
    if (!ledger(c, c.id('bank'), 'bank_deposit', '晴空金库存款', [[acct, -amount!], [BANK_VAULT, amount!]], visitId)) {
      throw new Error('存款分录编号重复。');
    }
    if (raw.kind === 'safe') {
      return { status: 'completed', deposit_id: creditSafe(c, who.resident_id, amount!, at), principal_yen: amount };
    }
    const held = c.db.scalar("SELECT COALESCE(SUM(eligible_yen),0) FROM bank_deposits WHERE resident_id=? AND status='open' AND kind='term7'", who.resident_id);
    const eligible = Math.min(amount!, Math.max(0, MAX_PRINCIPAL - held));
    const due = at + TERM;
    const id = c.db.run(`INSERT INTO bank_deposits(resident_id,kind,principal_yen,eligible_yen,opened_at,matures_at,status)
      VALUES (?,'term7',?,?,?,?,'open')`, who.resident_id, amount!, eligible, at, due).lastInsertRowid;
    scheduleTerm(c, due);
    return { status: 'completed', deposit_id: id, principal_yen: amount, eligible_yen: eligible, matures_at_ms: due };
  }
  const row = raw.deposit_id !== undefined ? term(c, who.resident_id, depositId(raw.deposit_id)!)! : safe(c, who.resident_id)!;
  const withdrawn = row.kind === 'term7' ? row.principal_yen : amount!;
  if (accountBalance(c, BANK_VAULT) < withdrawn) throw cityPrecondition('金库余额待核对，暂不能支取。', 'bank_reconcile_required');
  if (!ledger(c, c.id('bank'), 'bank_withdraw', '晴空金库支取', [[BANK_VAULT, -withdrawn], [acct, withdrawn]], visitId)) {
    throw new Error('支取分录编号重复。');
  }
  if (withdrawn === row.principal_yen) {
    c.db.run("UPDATE bank_deposits SET status='withdrawn',closed_at=? WHERE id=?", at, row.id);
  } else {
    c.db.run('UPDATE bank_deposits SET principal_yen=principal_yen-? WHERE id=?', withdrawn, row.id);
  }
  return { status: 'completed', withdrawn_yen: withdrawn, ...(row.kind === 'term7' ? { interest_yen: 0 } : {}) };
}

export function installFinance(c: CityService): void {
  if (!c.financeSchemaReady) return;
  // 关闭入口后仍须结清已受理的定期；不得因关开关而吞掉原作业。
  c.jobHandlers.set('bank_term_mature', (payload) => {
    if (typeof payload.due === 'number' && Number.isSafeInteger(payload.due)) settleBatch(c, payload.due);
  });
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ matures_at: number }>("SELECT DISTINCT matures_at FROM bank_deposits WHERE kind='term7' AND status='open'")) {
      scheduleTerm(c, r.matures_at);
    }
  });
}

const categories = {
  civic_fine: 'fines', civic_donation: 'donations', loan_fee: 'fees', consignment_fee: 'service_fees',
  bank_term_interest: 'interest', civic_grant: 'grants',
} as const;

export function treasuryView(c: CityService, now = c.now()) {
  const income = { fines: 0, donations: 0, fees: 0, service_fees: 0, other: 0 };
  const expenses = { interest: 0, grants: 0, other: 0 };
  for (const r of c.db.all<{ kind: string; delta: number }>(`
    SELECT t.kind,SUM(e.delta) AS delta FROM ledger_entries e JOIN ledger_transactions t ON e.transaction_id=t.transaction_id
    WHERE e.account_id=? AND t.created_at>? AND t.created_at<=?
    GROUP BY t.kind,e.delta>0`, CIVIC_FUND, now - TERM, now)) {
    const k = categories[r.kind as keyof typeof categories];
    if (r.delta > 0) {
      income[k && k in income ? k as keyof typeof income : 'other'] += r.delta;
    } else {
      expenses[k && k in expenses ? k as keyof typeof expenses : 'other'] -= r.delta;
    }
  }
  return {
    civic_fund_yen: accountBalance(c, CIVIC_FUND),
    bank_deposits_yen: c.db.scalar("SELECT COALESCE(SUM(principal_yen),0) FROM bank_deposits WHERE status='open'"),
    last_7_days: { income, expenses },
  };
}

export function checkFinanceReconcile(c: CityService, err: (kind: string, data: Record<string, unknown>) => void): void {
  if (!c.financeSchemaReady) return;
  const state = treasuryView(c);
  if (accountBalance(c, BANK_VAULT) !== state.bank_deposits_yen) {
    err('bank_vault_mismatch', { expected: state.bank_deposits_yen, found: accountBalance(c, BANK_VAULT) });
  }
  const net = c.db.scalar('SELECT COALESCE(SUM(delta),0) FROM ledger_entries WHERE account_id=?', CIVIC_FUND);
  if (state.civic_fund_yen !== net || net < 0) err('civic_fund_mismatch', { expected: net, found: state.civic_fund_yen });
  if (accountBalance(c, CIVIC_ESCROW) !== 0) err('civic_escrow_unsettled', { found: accountBalance(c, CIVIC_ESCROW) });
}
