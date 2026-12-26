/** 晴空金库：游戏内储蓄、公益捐赠、微型周转贷、生活悬赏托管与纯只读财政投影。所有变动在调用方的城市事务内完成。 */
import { sanitizeUserText } from '../core/text.js';
import { bountySeenBy, forgetBountyViews } from './bounty-views.js';
import { ambiguousPlaceIssue } from './place-input.js';
import { resolvePublicPlaceInput } from './catalog.js';
import { CityError, cityPrecondition } from './errors.js';
import { accountBalance, BANK_VAULT, CIVIC_FUND, CIVIC_ESCROW, ledger, purseOf, wallet } from './ledger.js';
import { card } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { assertCrossResidentTransfer, checkCrossResidentTransfer } from './transfer-guard.js';
import { spendable } from './trips.js';
import { unsettledSalonDepositYen } from './ugc.js';
import { openVisitOf } from './visits.js';
import { checkHouseFinanceEligibility, visitFundingOf } from './wallet-migration.js';

export const BANK_TERMINALS = new Set(['hiyorizaka:station', 'ryokogai:station', 'kumominato:station']);
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TERM = 7 * DAY;
const MAX_PRINCIPAL = 500_000;
const MAX_INTEREST = 1_500;
const LOAN_MIN_TENURE = 7 * DAY;
const LOAN_TERM = 14 * DAY;
const LOAN_MAX_YEN = 10_000;
const LOAN_FEE_PCT = 2;
const LOAN_WITHHOLD_PCT = 30;
const BOUNTY_MAX_REWARD_YEN = 5_000;
const BOUNTY_MAX_TITLE_CHARS = 40;
const BOUNTY_DEFAULT_TTL_HOURS = 72;
const BOUNTY_MAX_TTL_HOURS = 7 * 24;

type Kind = 'safe' | 'term7';
export type FinanceAction = 'bank_deposit' | 'bank_withdraw' | 'donate_civic' | 'bank_borrow' | 'bank_repay';
export type FinanceInput = { kind?: unknown; amount?: unknown; deposit_id?: unknown; loan_id?: unknown };
export type EscrowAction = 'escrow_post' | 'escrow_claim' | 'escrow_confirm' | 'escrow_cancel';
export type EscrowInput = {
  title?: unknown;
  reward_yen?: unknown;
  reward?: unknown;
  place_id?: unknown;
  ttl_hours?: unknown;
  expires_at?: unknown;
  expires_at_ms?: unknown;
  bounty_id?: unknown;
  id?: unknown;
};

type Issue = {
  code: 'BAD_REQUEST' | 'PRECONDITION_FAILED';
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string;
  data?: Record<string, unknown>;
};

type Deposit = {
  id: number; resident_id: string; kind: Kind; principal_yen: number; eligible_yen: number;
  opened_at: number; matures_at: number | null; interest_paid_yen: number;
};

type LoanRow = {
  id: number; resident_id: string; principal_yen: number; fee_yen: number;
  opened_at: number; due_at: number; repaid_yen: number; closed_at: number | null;
  status: 'open' | 'overdue' | 'repaid';
};

type BountyRow = {
  id: number; poster: string; title: string; reward_yen: number; place_id: string | null;
  status: 'open' | 'claimed' | 'delivered' | 'done' | 'expired' | 'cancelled';
  claimer: string | null; created_at: number; claimed_at: number | null;
  expires_at: number; resolved_at: number | null;
};

export interface BountyProjection {
  bounty_id: number;
  /** How many residents other than the poster have been shown it (bounty-views.ts). A number only, never who. */
  seen_by: number;
  poster_id: string;
  poster_name: string;
  title: string;
  untrusted: true;
  reward_yen: number;
  place_id: string | null;
  status: BountyRow['status'];
  claimer_id: string | null;
  claimer_name?: string;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface LoanWithholdingResult {
  withheld_yen: number;
  loan_id: number | null;
  remaining_yen: number;
  repaid: boolean;
}

function issue(
  reason: string,
  say: string,
  code: Issue['code'] = 'PRECONDITION_FAILED',
  extra?: Pick<Issue, 'until_ms' | 'fix' | 'data'>,
): Issue {
  return { code, reason, say, ...extra };
}

function throwIssue(i: Issue): never {
  const extra = (i.data || i.until_ms !== undefined || i.fix !== undefined)
    ? {
        ...(i.data ?? {}),
        ...(i.until_ms !== undefined ? { until_ms: i.until_ms } : {}),
        ...(i.fix !== undefined ? { fix: i.fix } : {}),
      }
    : undefined;
  throw new CityError(i.code, i.say, i.reason, extra);
}

function yen(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function positiveId(value: unknown): number | null {
  return typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? yen(Number(value)) : yen(value);
}

function effectiveResidentStatus(who: CityResident, at: number): CityResident['status'] {
  // 到期禁言尚未写回表时按恢复后的 active 处理，与 moderation.ts 一致。
  if (who.status === 'muted' && who.muted_until !== null && who.muted_until <= at) return 'active';
  return who.status;
}

function safe(c: CityService, id: string): Deposit | undefined {
  return c.db.get<Deposit>("SELECT * FROM bank_deposits WHERE resident_id=? AND kind='safe' AND status='open'", id);
}

function term(c: CityService, resident: string, id: number): Deposit | undefined {
  return c.db.get<Deposit>("SELECT * FROM bank_deposits WHERE id=? AND resident_id=? AND kind='term7' AND status='open'", id, resident);
}

function houseFinanceIssue(c: CityService, who: CityResident, visitId?: string | null): Issue | null {
  if (who.origin !== 'house') return null;
  const elig = checkHouseFinanceEligibility(c, who, visitId);
  if (elig.eligible) return null;
  // 全局室友金融总开关关闭时沿用主干既有错误码 house_finance_disabled，单户未迁/冻结/家用差事原因原样透传
  const reason = elig.reason === 'finance_house_disabled' ? 'house_finance_disabled' : elig.reason;
  return issue(reason, elig.message);
}

function personalOpenVisitId(c: CityService, residentId: string): string | null {
  const open = openVisitOf(c, residentId);
  if (!open) return null;
  return visitFundingOf(c, open).funding_mode === 'bridge_house_errand' ? null : open.visit_id;
}

function activeLoan(c: CityService, residentId: string): LoanRow | undefined {
  if (!c.financeCreditSchemaReady) return undefined;
  return c.db.get<LoanRow>("SELECT * FROM bank_loans WHERE resident_id=? AND status IN ('open','overdue') LIMIT 1", residentId);
}

function bountyById(c: CityService, id: number): BountyRow | undefined {
  if (!c.financeCreditSchemaReady) return undefined;
  return c.db.get<BountyRow>('SELECT * FROM escrow_bounties WHERE id=?', id);
}

function outstandingLoanPrincipal(c: CityService): number {
  if (!c.financeCreditSchemaReady) return 0;
  return c.db.scalar("SELECT COALESCE(SUM(principal_yen - repaid_yen), 0) FROM bank_loans WHERE status IN ('open','overdue')");
}

function unsettledEscrowYen(c: CityService): number {
  const bounties = c.financeCreditSchemaReady
    ? c.db.scalar("SELECT COALESCE(SUM(reward_yen), 0) FROM escrow_bounties WHERE status IN ('open','claimed','delivered')")
    : 0;
  return bounties + unsettledSalonDepositYen(c);
}

const loanDueKey = (id: number): string => `bank:loan:${id}`;
const bountyExpireKey = (id: number): string => `escrow:expire:${id}`;

function scheduleTerm(c: CityService, due: number): void {
  c.schedule('bank_term_mature', `bank:term:${due}`, due, { due });
}

function scheduleLoanDue(c: CityService, id: number, due: number): void {
  c.schedule('bank_loan_due', loanDueKey(id), due, { loan_id: id });
}

function scheduleBountyExpire(c: CityService, id: number, expiresAt: number): void {
  c.schedule('escrow_bounty_expire', bountyExpireKey(id), expiresAt, { bounty_id: id });
}

/** 复用室友返程预留 / 挂起资金与单户钱包迁移资格规则；预检与执行都不允许在站外或未授权状态办理。 */
export function checkFinance(
  c: CityService, who: CityResident, type: FinanceAction, raw?: FinanceInput, visitId?: string | null, at = c.now(),
): Issue | null {
  const isLoanAction = type === 'bank_borrow' || type === 'bank_repay';
  if (isLoanAction ? !c.financeCreditEffective : !c.financeEffective) {
    return issue('unknown_action', '晴空金库未开放。', 'BAD_REQUEST');
  }
  const houseBlocked = houseFinanceIssue(c, who, visitId);
  if (houseBlocked) return houseBlocked;
  if (who.trip_id || !who.place_id || !BANK_TERMINALS.has(who.place_id)) {
    return issue('bank_terminal_required', '请到日和坂站、棱光街站或云港站的晴空金库终端办理。');
  }

  const now = at;
  if (type === 'bank_borrow') {
    if (effectiveResidentStatus(who, now) !== 'active') {
      return issue('loan_status_not_active', '当前处于处分状态，暂不能申请周转贷。');
    }
    const eligibleAt = who.created_at + LOAN_MIN_TENURE;
    if (now < eligibleAt) {
      return issue('loan_tenure_required', '在籍满 7 天后才能申请微型周转贷。', 'PRECONDITION_FAILED', { until_ms: eligibleAt });
    }
    const existing = activeLoan(c, who.resident_id);
    if (existing) {
      if (existing.status === 'overdue' || existing.due_at <= now) {
        return issue('loan_overdue_blocked', '当前有逾期未还的周转贷，还清后方可再次借款。');
      }
      return issue('loan_already_open', '每人同时只能持有 1 笔未结清的周转贷。');
    }
    if (!raw) return null;
    const amount = yen(raw.amount);
    if (!amount || amount > LOAN_MAX_YEN) {
      return issue('bad_loan_amount', `借款金额须为 1～${LOAN_MAX_YEN.toLocaleString('en-US')} 的整数空币。`, 'BAD_REQUEST');
    }
    if (accountBalance(c, BANK_VAULT) < amount) {
      return issue('insufficient_vault_funds', '晴空金库可用资金不足，暂无法放款。');
    }
    return null;
  }

  if (type === 'bank_repay') {
    const loan = activeLoan(c, who.resident_id);
    if (!loan) return issue('loan_not_found', '当前没有待还的周转贷。');
    if (!raw) return null;
    if (raw.loan_id !== undefined) {
      const lid = positiveId(raw.loan_id);
      if (!lid || lid !== loan.id) return issue('loan_not_found', '没有这笔待还的本人周转贷。');
    }
    const remaining = loan.principal_yen - loan.repaid_yen;
    let pay = remaining;
    if (raw.amount !== undefined) {
      const amount = yen(raw.amount);
      if (!amount) return issue('bad_loan_amount', '还款金额须为正整数空币。', 'BAD_REQUEST');
      pay = Math.min(amount, remaining);
    }
    const money = spendable(c, who);
    if (pay > money.yen) return issue(money.returnReserveYen > 0 ? 'return_fare_reserved' : 'insufficient_funds', '可用余额不足。');
    return null;
  }

  if (!raw) return null;
  if (type === 'bank_withdraw' && raw.deposit_id !== undefined) {
    const id = positiveId(raw.deposit_id);
    if (!id || raw.amount !== undefined) return issue('bad_bank_withdrawal', '定期支取只填有效的 deposit_id。', 'BAD_REQUEST');
    const pending = term(c, who.resident_id, id);
    if (!pending) return issue('bank_deposit_not_found', '没有这笔可取的本人定期。');
    if (pending.matures_at! <= now) return issue('bank_maturity_pending', '定期已到期，待结息后请从活期支取。');
    return null;
  }
  const amount = yen(raw.amount);
  if (!amount || (type === 'donate_civic' && amount < 100)) {
    return issue('bad_bank_amount', type === 'donate_civic' ? '捐赠至少 100 空币，须为整数。' : '金额须为正整数空币。', 'BAD_REQUEST');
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

function markLoanOverdue(c: CityService, loanId: number): void {
  const row = c.db.get<LoanRow>("SELECT * FROM bank_loans WHERE id=? AND status='open'", loanId);
  if (!row) return;
  c.db.run("UPDATE bank_loans SET status='overdue' WHERE id=? AND status='open'", loanId);
  c.emitTo([row.resident_id], 'loan_overdue', {
    loan_id: row.id,
    remaining_yen: row.principal_yen - row.repaid_yen,
    due_at_ms: row.due_at,
  }, row.due_at);
}

/**
 * 逾期贷款收入代扣钩子：每笔打工/寄售/委托/悬赏收入触发 30% 自动还款（仅逾期生效，不复利、不扣穿钱包）。
 * 必须在入账收入之后于事务内或独立调用；还清最后一笔时立刻恢复借款资格。
 */
export function applyLoanWithholding(
  c: CityService,
  resident: string | Pick<CityResident, 'resident_id'>,
  incomeYen: number,
  opts?: { causeKey?: string; visitId?: string | null; at?: number },
): LoanWithholdingResult {
  const empty: LoanWithholdingResult = { withheld_yen: 0, loan_id: null, remaining_yen: 0, repaid: false };
  if (!c.financeCreditSchemaReady || !Number.isSafeInteger(incomeYen) || incomeYen <= 0) return empty;
  const residentId = typeof resident === 'string' ? resident : resident.resident_id;
  return c.commit(() => {
    const at = opts?.at ?? c.now();
    const loan = activeLoan(c, residentId);
    if (!loan) return empty;
    if (loan.status === 'open') {
      if (loan.due_at > at) return empty;
      // 到期瞬间若到期作业尚未轮到执行，先切为 overdue 再代扣，保证时钟推进后的口径一致。
      c.db.run("UPDATE bank_loans SET status='overdue' WHERE id=? AND status='open'", loan.id);
      c.cancelJob(loanDueKey(loan.id));
    }
    const remaining = loan.principal_yen - loan.repaid_yen;
    const target = Math.floor(incomeYen * LOAN_WITHHOLD_PCT / 100);
    const available = Math.max(0, wallet(c, residentId).available);
    const withheld = Math.min(remaining, target, available);
    if (withheld <= 0) return { withheld_yen: 0, loan_id: loan.id, remaining_yen: remaining, repaid: false };
    const causeKey = opts?.causeKey ?? c.id('withhold');
    const booked = ledger(
      c,
      causeKey,
      'loan_withholding',
      '逾期周转贷收入代扣',
      [[purseOf(residentId), -withheld], [BANK_VAULT, withheld]],
      opts?.visitId ?? null,
    );
    if (!booked) return { withheld_yen: 0, loan_id: loan.id, remaining_yen: remaining, repaid: false };
    const newRepaid = loan.repaid_yen + withheld;
    const repaid = newRepaid >= loan.principal_yen;
    if (repaid) {
      c.db.run("UPDATE bank_loans SET repaid_yen=?, status='repaid', closed_at=? WHERE id=?", newRepaid, at, loan.id);
      c.cancelJob(loanDueKey(loan.id));
    } else {
      c.db.run('UPDATE bank_loans SET repaid_yen=? WHERE id=?', newRepaid, loan.id);
    }
    return {
      withheld_yen: withheld,
      loan_id: loan.id,
      remaining_yen: loan.principal_yen - newRepaid,
      repaid,
    };
  });
}

export function performFinance(c: CityService, who: CityResident, type: FinanceAction, raw: FinanceInput, at: number, visitId: string | null) {
  const gate = checkFinance(c, who, type, undefined, visitId, at);
  if (gate) throwIssue(gate);
  const invalid = checkFinance(c, who, type, raw, visitId, at);
  if (invalid) throwIssue(invalid);
  const acct = purseOf(who.resident_id);
  const amount = yen(raw.amount);

  if (type === 'bank_borrow') {
    const principal = amount!;
    // 一次性 2% 手续费（向下取整，不复利）；放款与手续费在同一事务分两笔记账，确保公益池按 loan_fee 归类统计。
    const fee = Math.floor(principal * LOAN_FEE_PCT / 100);
    const due = at + LOAN_TERM;
    const id = c.db.run(
      "INSERT INTO bank_loans(resident_id,principal_yen,fee_yen,opened_at,due_at,repaid_yen,status) VALUES (?,?,?,?,?,0,'open')",
      who.resident_id, principal, fee, at, due,
    ).lastInsertRowid;
    if (!ledger(c, `loan:disburse:${id}`, 'bank_loan', '晴空金库周转贷放款', [[BANK_VAULT, -principal], [acct, principal]], visitId)) {
      throw new Error('周转贷放款分录编号重复。');
    }
    if (fee > 0 && !ledger(c, `loan:fee:${id}`, 'loan_fee', '周转贷手续费', [[acct, -fee], [CIVIC_FUND, fee]], visitId)) {
      throw new Error('周转贷手续费分录编号重复。');
    }
    scheduleLoanDue(c, id, due);
    return { status: 'completed', loan_id: id, principal_yen: principal, fee_yen: fee, net_yen: principal - fee, due_at_ms: due };
  }

  if (type === 'bank_repay') {
    const loan = activeLoan(c, who.resident_id)!;
    const remaining = loan.principal_yen - loan.repaid_yen;
    const pay = amount !== null ? Math.min(amount, remaining) : remaining;
    if (!ledger(c, c.id('repay'), 'bank_repay', '晴空金库还款', [[acct, -pay], [BANK_VAULT, pay]], visitId)) {
      throw new Error('周转贷还款分录编号重复。');
    }
    const newRepaid = loan.repaid_yen + pay;
    const done = newRepaid >= loan.principal_yen;
    if (done) {
      c.db.run("UPDATE bank_loans SET repaid_yen=?, status='repaid', closed_at=? WHERE id=?", newRepaid, at, loan.id);
      c.cancelJob(loanDueKey(loan.id));
    } else {
      c.db.run('UPDATE bank_loans SET repaid_yen=? WHERE id=?', newRepaid, loan.id);
    }
    return {
      status: 'completed',
      loan_id: loan.id,
      repaid_yen: pay,
      total_repaid_yen: newRepaid,
      remaining_yen: loan.principal_yen - newRepaid,
      loan_status: done ? 'repaid' : loan.status,
    };
  }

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
  const row = raw.deposit_id !== undefined ? term(c, who.resident_id, positiveId(raw.deposit_id)!)! : safe(c, who.resident_id)!;
  const withdrawn = row.kind === 'term7' ? row.principal_yen : amount!;
  // 金库现金 + 未还贷款本金 = 全部存款本金；放贷期间仍保障储户随时提取自己的存款，同时保持账实一致校验。
  if (accountBalance(c, BANK_VAULT) + outstandingLoanPrincipal(c) < withdrawn) {
    throw cityPrecondition('金库余额待核对，暂不能支取。', 'bank_reconcile_required');
  }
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

// ───────────────────────── 生活悬赏托管（sys:escrow） ─────────────────────────

type ParsedEscrowPost = { title: string; rewardYen: number; placeId: string | null; expiresAt: number };

function parseEscrowPostInput(c: CityService, who: CityResident, raw: EscrowInput, now: number): ParsedEscrowPost | Issue {
  if (typeof raw.title !== 'string') return issue('bad_bounty_title', '请填写悬赏标题（1～40 字）。', 'BAD_REQUEST');
  const title = sanitizeSingleLineText(sanitizeUserText(raw.title));
  const titleChars = [...title].length;
  if (titleChars === 0 || titleChars > BOUNTY_MAX_TITLE_CHARS) {
    return issue('bad_bounty_title', `悬赏标题须为 1～${BOUNTY_MAX_TITLE_CHARS} 个字符。`, 'BAD_REQUEST');
  }
  if (hasForbiddenPlayerText(raw.title) || hasForbiddenPlayerText(title)) {
    return issue('forbidden_content', '悬赏标题包含不允许的符号、指令定界符或伪造市政公告格式。', 'BAD_REQUEST');
  }
  const rewardYen = yen(raw.reward_yen ?? raw.reward);
  if (!rewardYen || rewardYen > BOUNTY_MAX_REWARD_YEN) {
    return issue('bad_bounty_reward', `悬赏赏金须为 1～${BOUNTY_MAX_REWARD_YEN.toLocaleString('en-US')} 的整数空币。`, 'BAD_REQUEST');
  }
  let placeId: string | null = null;
  if (raw.place_id !== undefined && raw.place_id !== null && raw.place_id !== '') {
    if (typeof raw.place_id !== 'string') return issue('bad_bounty_place', 'place_id 须为公开地点编号或中文名。', 'BAD_REQUEST');
    const resolved = resolvePublicPlaceInput(raw.place_id, c.publicPlaceFilter(who));
    if (!resolved) return issue('bad_bounty_place', '指定的悬赏地点不存在或未开放。', 'BAD_REQUEST');
    if ('ambiguous' in resolved) return ambiguousPlaceIssue(resolved.ambiguous);
    placeId = resolved.place.id;
  }
  const rawExp = raw.expires_at_ms ?? raw.expires_at;
  if (raw.ttl_hours !== undefined && rawExp !== undefined) {
    return issue('bad_bounty_expiry', 'ttl_hours 与 expires_at_ms 只能填一个。', 'BAD_REQUEST');
  }
  let expiresAt = now + BOUNTY_DEFAULT_TTL_HOURS * HOUR;
  if (raw.ttl_hours !== undefined) {
    const hrs = yen(raw.ttl_hours);
    if (!hrs || hrs > BOUNTY_MAX_TTL_HOURS) {
      return issue('bad_bounty_expiry', `悬赏有效期须为 1～${BOUNTY_MAX_TTL_HOURS} 小时（最长 7 天）。`, 'BAD_REQUEST');
    }
    expiresAt = now + hrs * HOUR;
  } else if (rawExp !== undefined) {
    if (typeof rawExp !== 'number' || !Number.isSafeInteger(rawExp) || rawExp <= now || rawExp > now + BOUNTY_MAX_TTL_HOURS * HOUR) {
      return issue('bad_bounty_expiry', '悬赏到期时间须在当前之后且不超过 7 天。', 'BAD_REQUEST');
    }
    expiresAt = rawExp;
  }
  return { title, rewardYen, placeId, expiresAt };
}

function projectBountyRow(c: CityService, row: BountyRow): BountyProjection {
  const poster = c.resident(row.poster);
  const claimer = row.claimer ? c.resident(row.claimer) : undefined;
  return {
    bounty_id: row.id,
    poster_id: row.poster,
    poster_name: sanitizeSingleLineText(poster?.name ?? ''),
    title: row.title,
    untrusted: true,
    reward_yen: row.reward_yen,
    place_id: row.place_id,
    status: row.status,
    claimer_id: row.claimer,
    ...(claimer ? { claimer_name: sanitizeSingleLineText(claimer.name) } : {}),
    seen_by: bountySeenBy(c, row.id),
    created_at_ms: row.created_at,
    expires_at_ms: row.expires_at,
  };
}

/** 预检悬赏托管动作（只读，与 performEscrow 共用同一套门控、单户钱包迁移资格与 transfer-guard 校验）。 */
export function checkEscrow(
  c: CityService, who: CityResident, type: EscrowAction, raw?: EscrowInput, visitId?: string | null, at = c.now(),
): Issue | null {
  if (!c.financeCreditEffective) return issue('unknown_action', '生活悬赏托管未开放。', 'BAD_REQUEST');
  const houseBlocked = houseFinanceIssue(c, who, visitId);
  if (houseBlocked) return houseBlocked;
  // 禁止向主人代理居民（origin='human'）转钱或物，在领取悬赏预检时提前拒绝，避免后续确认交付被拒导致悬赏卡死至过期。
  if (type === 'escrow_claim' && who.origin === 'human') {
    return issue('transfer_to_human_forbidden', '不能向主人代理居民转钱或转送物品，主人代理居民不能领取悬赏。', 'PRECONDITION_FAILED', {
      fix: '请勿向主人代理居民发起赠送、转账、代取或悬赏结算；约会相关费用由约会流程自动结算。',
      data: { to_resident_id: who.resident_id, to_origin: who.origin },
    });
  }
  if (!raw) return null;

  const now = at;
  if (type === 'escrow_post') {
    const parsed = parseEscrowPostInput(c, who, raw, now);
    if ('code' in parsed) return parsed;
    const money = spendable(c, who);
    if (parsed.rewardYen > money.yen) {
      return issue(money.returnReserveYen > 0 ? 'return_fare_reserved' : 'insufficient_funds', '可用余额不足。');
    }
    const guard = checkCrossResidentTransfer(c, {
      from: who,
      to: null,
      valueYen: parsed.rewardYen,
      cashYen: parsed.rewardYen,
      at: now,
    });
    if (guard) {
      return issue(guard.reason, guard.say, guard.code, { until_ms: guard.until_ms, fix: guard.fix, data: guard.data });
    }
    return null;
  }

  const bid = positiveId(raw.bounty_id ?? raw.id);
  if (!bid) return issue('bad_bounty_id', '请提供有效的悬赏编号 bounty_id。', 'BAD_REQUEST');
  const bounty = bountyById(c, bid);
  if (!bounty) return issue('bounty_not_found', '找不到这条悬赏。');

  if (type === 'escrow_claim') {
    if (bounty.status !== 'open') return issue('bounty_not_open', '这条悬赏已被领取或已结束。');
    if (bounty.expires_at <= now) return issue('bounty_expired', '这条悬赏已过期，不能再领取。');
    if (bounty.poster === who.resident_id) return issue('cannot_claim_own_bounty', '不能领取自己发布的悬赏。');
    return null;
  }

  if (bounty.poster !== who.resident_id) {
    return issue('bounty_not_poster', type === 'escrow_cancel' ? '只有悬赏发布者才能取消悬赏。' : '只有悬赏发布者才能确认交付。');
  }

  if (type === 'escrow_cancel') {
    if (bounty.status !== 'open') return issue('bounty_cannot_cancel', '悬赏已被领取或已结束，不能取消。');
    if (bounty.expires_at <= now) return issue('bounty_expired', '这条悬赏已过期，赏金将自动退回。');
    return null;
  }

  // escrow_confirm
  if ((bounty.status !== 'claimed' && bounty.status !== 'delivered') || !bounty.claimer) {
    return issue('bounty_not_claimed', '悬赏尚未被领取或已结束。');
  }
  if (bounty.expires_at <= now) return issue('bounty_expired', '这条悬赏已过期，赏金将自动退回。');
  const claimer = c.resident(bounty.claimer);
  if (!claimer) return issue('bounty_not_claimed', '领取人不存在。');
  const claimerHouseBlocked = houseFinanceIssue(c, claimer);
  if (claimerHouseBlocked) return claimerHouseBlocked;
  const guard = checkCrossResidentTransfer(c, {
    from: who,
    to: claimer,
    valueYen: bounty.reward_yen,
    cashYen: bounty.reward_yen,
    excludeBountyId: bounty.id,
    at: now,
  });
  if (guard) {
    return issue(guard.reason, guard.say, guard.code, { until_ms: guard.until_ms, fix: guard.fix, data: guard.data });
  }
  return null;
}

export function performEscrow(
  c: CityService, who: CityResident, type: EscrowAction, raw: EscrowInput, at: number, visitId: string | null,
): Record<string, unknown> {
  const gate = checkEscrow(c, who, type, undefined, visitId, at);
  if (gate) throwIssue(gate);
  const invalid = checkEscrow(c, who, type, raw, visitId, at);
  if (invalid) throwIssue(invalid);

  if (type === 'escrow_post') {
    const parsed = parseEscrowPostInput(c, who, raw, at);
    if ('code' in parsed) throwIssue(parsed);
    // 强制经过跨居民价值流转守卫（24 小时锁 + 日转出上限），防止借悬赏绕过限额。
    assertCrossResidentTransfer(c, {
      from: who,
      to: null,
      valueYen: parsed.rewardYen,
      cashYen: parsed.rewardYen,
      at,
    });
    const id = c.db.run(
      "INSERT INTO escrow_bounties(poster,title,reward_yen,place_id,status,claimer,created_at,expires_at) VALUES (?,?,?,?,'open',NULL,?,?)",
      who.resident_id, parsed.title, parsed.rewardYen, parsed.placeId, at, parsed.expiresAt,
    ).lastInsertRowid;
    if (!ledger(c, `escrow:post:${id}`, 'escrow_post', '悬赏托管押金', [[purseOf(who.resident_id), -parsed.rewardYen], [CIVIC_ESCROW, parsed.rewardYen]], visitId)) {
      throw new Error('悬赏托管分录编号重复。');
    }
    scheduleBountyExpire(c, id, parsed.expiresAt);
    return { status: 'completed', bounty: projectBountyRow(c, bountyById(c, id)!) };
  }

  const bid = positiveId(raw.bounty_id ?? raw.id)!;
  const bounty = bountyById(c, bid)!;

  if (type === 'escrow_claim') {
    c.db.run("UPDATE escrow_bounties SET status='claimed', claimer=?, claimed_at=? WHERE id=? AND status='open'", who.resident_id, at, bounty.id);
    const updated = bountyById(c, bounty.id)!;
    c.emitTo([bounty.poster], 'escrow_claimed', {
      bounty_id: bounty.id,
      title: bounty.title,
      untrusted: true,
      claimer: card(who),
      reward_yen: bounty.reward_yen,
    }, at);
    return { status: 'completed', bounty: projectBountyRow(c, updated) };
  }

  if (type === 'escrow_cancel') {
    c.cancelJob(bountyExpireKey(bounty.id));
    c.db.run("UPDATE escrow_bounties SET status='cancelled', resolved_at=? WHERE id=? AND status='open'", at, bounty.id);
    if (!ledger(c, `escrow:refund:${bounty.id}`, 'escrow_refund', '悬赏取消退款', [[CIVIC_ESCROW, -bounty.reward_yen], [purseOf(who.resident_id), bounty.reward_yen]], visitId)) {
      throw new Error('悬赏取消退款分录编号重复。');
    }
    const seenBy = bountySeenBy(c, bounty.id);
    forgetBountyViews(c, bounty.id);
    return { status: 'completed', bounty_id: bounty.id, refunded_yen: bounty.reward_yen, seen_by: seenBy };
  }

  // escrow_confirm：原子释放托管赏金给领取人，并立即触发逾期贷款 30% 收入代扣钩子。
  const claimer = c.resident(bounty.claimer!)!;
  assertCrossResidentTransfer(c, {
    from: who,
    to: claimer,
    valueYen: bounty.reward_yen,
    cashYen: bounty.reward_yen,
    excludeBountyId: bounty.id,
    at,
  });
  c.cancelJob(bountyExpireKey(bounty.id));
  c.db.run("UPDATE escrow_bounties SET status='done', resolved_at=? WHERE id=? AND status IN ('claimed','delivered')", at, bounty.id);
  forgetBountyViews(c, bounty.id);
  const claimerVisitId = claimer.origin === 'house' ? personalOpenVisitId(c, claimer.resident_id) : null;
  if (!ledger(c, `escrow:payout:${bounty.id}`, 'escrow_payout', '悬赏赏金结算', [[CIVIC_ESCROW, -bounty.reward_yen], [purseOf(claimer.resident_id), bounty.reward_yen]], claimerVisitId)) {
    throw new Error('悬赏结算分录编号重复。');
  }
  const withholding = applyLoanWithholding(c, claimer.resident_id, bounty.reward_yen, {
    causeKey: `escrow:withhold:${bounty.id}`,
    visitId: claimerVisitId,
    at,
  });
  const netPaid = bounty.reward_yen - withholding.withheld_yen;
  c.emitTo([claimer.resident_id], 'escrow_confirmed', {
    bounty_id: bounty.id,
    title: bounty.title,
    untrusted: true,
    reward_yen: bounty.reward_yen,
    withheld_yen: withholding.withheld_yen,
    net_yen: netPaid,
  }, at);
  return {
    status: 'completed',
    bounty_id: bounty.id,
    paid_yen: bounty.reward_yen,
    claimer_id: claimer.resident_id,
    withheld_yen: withholding.withheld_yen,
    net_paid_yen: netPaid,
  };
}

function expireBounty(c: CityService, bountyId: number): void {
  const row = c.db.get<BountyRow>("SELECT * FROM escrow_bounties WHERE id=? AND status IN ('open','claimed','delivered')", bountyId);
  if (!row) return;
  c.db.run("UPDATE escrow_bounties SET status='expired', resolved_at=? WHERE id=? AND status IN ('open','claimed','delivered')", row.expires_at, row.id);
  const posterVisitId = c.resident(row.poster)?.origin === 'house' ? personalOpenVisitId(c, row.poster) : null;
  const booked = ledger(
    c,
    `escrow:refund:${row.id}`,
    'escrow_refund',
    '悬赏到期退款',
    [[CIVIC_ESCROW, -row.reward_yen], [purseOf(row.poster), row.reward_yen]],
    posterVisitId,
  );
  if (!booked) throw new Error('悬赏到期退款已有分录但状态未结清。');
  const recipients = row.claimer ? [row.poster, row.claimer] : [row.poster];
  c.emitTo(recipients, 'escrow_expired', {
    bounty_id: row.id,
    title: row.title,
    untrusted: true,
    refunded_yen: row.reward_yen,
    seen_by: bountySeenBy(c, row.id),
  }, row.expires_at);
  forgetBountyViews(c, row.id);
}

export function installFinance(c: CityService): void {
  if (!c.financeSchemaReady) return;
  // 关闭入口后仍须结清已受理的定期、贷款与悬赏；不得因关开关而吞掉原作业。
  c.jobHandlers.set('bank_term_mature', (payload) => {
    if (typeof payload.due === 'number' && Number.isSafeInteger(payload.due)) settleBatch(c, payload.due);
  });
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ matures_at: number }>("SELECT DISTINCT matures_at FROM bank_deposits WHERE kind='term7' AND status='open'")) {
      scheduleTerm(c, r.matures_at);
    }
  });
  if (!c.financeCreditSchemaReady) return;
  c.jobHandlers.set('bank_loan_due', (payload) => {
    if (typeof payload.loan_id === 'number' && Number.isSafeInteger(payload.loan_id)) markLoanOverdue(c, payload.loan_id);
  });
  c.jobHandlers.set('escrow_bounty_expire', (payload) => {
    if (typeof payload.bounty_id === 'number' && Number.isSafeInteger(payload.bounty_id)) expireBounty(c, payload.bounty_id);
  });
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ id: number; due_at: number }>("SELECT id, due_at FROM bank_loans WHERE status='open'")) {
      scheduleLoanDue(c, r.id, r.due_at);
    }
    for (const r of c.db.all<{ id: number; expires_at: number }>("SELECT id, expires_at FROM escrow_bounties WHERE status IN ('open','claimed','delivered')")) {
      scheduleBountyExpire(c, r.id, r.expires_at);
    }
  });
}

// ───────────────────────── 只读投影与对账 ─────────────────────────

/** 本人当前未结清的周转贷摘要（无贷款时返回 null，避免占用视图字节预算）。 */
export function activeLoanView(c: CityService, residentId: string, now = c.now()) {
  if (!c.financeCreditEffective) return null;
  const loan = activeLoan(c, residentId);
  if (!loan) return null;
  return {
    loan_id: loan.id,
    principal_yen: loan.principal_yen,
    repaid_yen: loan.repaid_yen,
    remaining_yen: loan.principal_yen - loan.repaid_yen,
    due_at_ms: loan.due_at,
    status: loan.status === 'open' && loan.due_at <= now ? 'overdue' : loan.status,
  };
}

/** 现场视图的开放悬赏投影（含 untrusted: true）；车站/广场附带不限地点的全城悬赏。 */
export function placeBountiesView(
  c: CityService, placeId: string, includeCitywide: boolean, limit = 3, now = c.now(),
): BountyProjection[] {
  if (!c.financeCreditEffective || limit <= 0) return [];
  const rows = includeCitywide
    ? c.db.all<BountyRow>(
        `SELECT * FROM escrow_bounties
         WHERE status = 'open' AND expires_at > ? AND (place_id = ? OR place_id IS NULL)
         ORDER BY (place_id = ?) DESC, created_at DESC, id DESC LIMIT ?`,
        now, placeId, placeId, limit,
      )
    : c.db.all<BountyRow>(
        `SELECT * FROM escrow_bounties
         WHERE status = 'open' AND expires_at > ? AND place_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?`,
        now, placeId, limit,
      );
  return rows.map((r) => projectBountyRow(c, r));
}

/** 悬赏查询视图（供 world_query what="bounties" 与测试复用，所有标题带 untrusted: true）。 */
export function bountiesView(
  c: CityService,
  opts: { status?: unknown; place_id?: unknown; limit?: number } = {},
  now = c.now(),
): { world_id: string; bounties: BountyProjection[]; total: number } {
  if (!c.financeCreditSchemaReady) return { world_id: c.worldId, bounties: [], total: 0 };
  const limit = Math.min(50, Math.max(1, Math.floor(opts.limit ?? 20)));
  const statusFilter = typeof opts.status === 'string' && ['open', 'claimed', 'delivered', 'all'].includes(opts.status)
    ? opts.status
    : 'open';
  const placeFilter = typeof opts.place_id === 'string' && opts.place_id.trim() ? opts.place_id.trim() : null;
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (statusFilter === 'all') {
    clauses.push("status IN ('open','claimed','delivered')");
  } else {
    clauses.push('status = ?');
    params.push(statusFilter);
  }
  clauses.push('expires_at > ?');
  params.push(now);
  if (placeFilter) {
    clauses.push('place_id = ?');
    params.push(placeFilter);
  }
  const where = clauses.join(' AND ');
  const total = c.db.scalar(`SELECT COUNT(*) FROM escrow_bounties WHERE ${where}`, ...params);
  const rows = c.db.all<BountyRow>(
    `SELECT * FROM escrow_bounties WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ...params, limit,
  );
  return {
    world_id: c.worldId,
    bounties: rows.map((r) => projectBountyRow(c, r)),
    total,
  };
}

const categories = {
  civic_fine: 'fines', salon_deposit_forfeit: 'fines', civic_donation: 'donations', loan_fee: 'fees', consignment_fee: 'service_fees',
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
    ...(c.financeCreditSchemaReady
      ? {
          bank_loans_yen: outstandingLoanPrincipal(c),
          escrow_locked_yen: unsettledEscrowYen(c),
        }
      : {}),
    last_7_days: { income, expenses },
  };
}

export function checkFinanceReconcile(c: CityService, err: (kind: string, data: Record<string, unknown>) => void): void {
  if (!c.financeSchemaReady) return;
  const state = treasuryView(c);
  // 按 ledger.ts 正向口径：金库存款入账为正、放贷出账为负，故 sys:bank_vault = +Σ未结存款本金 − Σ未还贷款本金。
  const unpaidLoans = outstandingLoanPrincipal(c);
  const expectedVault = state.bank_deposits_yen - unpaidLoans;
  if (accountBalance(c, BANK_VAULT) !== expectedVault) {
    err('bank_vault_mismatch', {
      expected: expectedVault,
      found: accountBalance(c, BANK_VAULT),
      bank_deposits_yen: state.bank_deposits_yen,
      unpaid_loans_yen: unpaidLoans,
    });
  }
  const net = c.db.scalar('SELECT COALESCE(SUM(delta),0) FROM ledger_entries WHERE account_id=?', CIVIC_FUND);
  if (state.civic_fund_yen !== net || net < 0) err('civic_fund_mismatch', { expected: net, found: state.civic_fund_yen });
  // 按 ledger.ts 正向口径：悬赏锁入托管户为正、释放或退回为负，故 sys:escrow = +Σ未结悬赏赏金。
  const expectedEscrow = unsettledEscrowYen(c);
  if (accountBalance(c, CIVIC_ESCROW) !== expectedEscrow) {
    err('civic_escrow_mismatch', { expected: expectedEscrow, found: accountBalance(c, CIVIC_ESCROW) });
  }
}
