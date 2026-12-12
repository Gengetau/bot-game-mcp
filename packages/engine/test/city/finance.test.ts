import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chronicleView } from '../../src/city/chronicle.js';
import { checkFinance, treasuryView } from '../../src/city/finance.js';
import { BANK_VAULT, CIVIC_ESCROW, CIVIC_FUND, MINT, ledger, ledgerImbalance, purseOf } from '../../src/city/ledger.js';
import { runReconcile } from '../../src/city/reconcile.js';
import { makeCity, rejects, type CityTestOpts } from './helpers.js';

const DAY = 86_400_000;
const BANK = 'kumominato:station';
const makeFinance = (opts: CityTestOpts = {}) =>
  makeCity({ ...opts, params: { ...opts.params, financeEnabled: true } });

describe('晴空金库', () => {
  it.each([false, true])('活期存取、提前支取和捐赠守住零和（注册表=%s）', (enabled) => {
    const t = makeFinance({ capabilityRegistry: { enabled } });
    const a = t.bot('银行甲', { entry: BANK });
    const b = t.bot('银行乙', { entry: BANK });
    const before = t.balance(purseOf(a.id));
    expect(before).toBeGreaterThan(1000);
    a.act({ type: 'bank_deposit', kind: 'safe', amount: 300 }, 'deposit-once');
    a.act({ type: 'bank_deposit', kind: 'safe', amount: 300 }, 'deposit-once');
    const term = a.act({ type: 'bank_deposit', kind: 'term7', amount: 700 });
    rejects(() => b.act({ type: 'bank_withdraw', deposit_id: term.deposit_id }), 'PRECONDITION_FAILED', 'bank_deposit_not_found');
    expect(a.act({ type: 'bank_withdraw', deposit_id: term.deposit_id })).toMatchObject({ withdrawn_yen: 700, interest_yen: 0 });
    a.act({ type: 'bank_withdraw', amount: 200 });
    rejects(() => a.act({ type: 'donate_civic', amount: 99 }), 'BAD_REQUEST', 'bad_bank_amount');
    a.act({ type: 'donate_civic', amount: 100 });
    expect(t.balance(purseOf(a.id))).toBe(before - 200);
    expect(t.balance(BANK_VAULT)).toBe(100);
    expect(t.balance(CIVIC_ESCROW)).toBe(0);
    expect(ledgerImbalance(t.c)).toBe(0);
    const panel = treasuryView(t.c);
    expect(panel).toMatchObject({ civic_fund_yen: 100, bank_deposits_yen: 100, last_7_days: { income: { donations: 100 } } });
    expect(runReconcile(t.c, 'bank_fixture').ok).toBe(true);
  });

  it('补跑按同一到期时刻合批；资金不足按比例分摊，不动发行账户', () => {
    const dir = mkdtempSync(join(tmpdir(), 'finance-recover-'));
    const dbPath = join(dir, 'city.db');
    try {
      const t = makeFinance({ dbPath });
      const a = t.bot('定期甲', { entry: BANK });
      const b = t.bot('定期乙', { entry: BANK });
      const aa = a.act({ type: 'bank_deposit', kind: 'term7', amount: 50_000 });
      const bb = b.act({ type: 'bank_deposit', kind: 'term7', amount: 100_000 });
      a.act({ type: 'donate_civic', amount: 100 });
      const mint = t.balance(MINT);
      t.c.close();
      // 关入口也要先把此前受理的定期正常结清。
      const resumed = makeCity({ dbPath, at: aa.matures_at_ms + DAY, seed: 'finance-resume' });
      try {
        const row = (id: number) => resumed.c.db.get(
          "SELECT status,closed_at,interest_paid_yen FROM bank_deposits WHERE id=?", id);
        expect(row(aa.deposit_id)).toMatchObject({ status: 'matured', closed_at: aa.matures_at_ms, interest_paid_yen: 33 });
        expect(row(bb.deposit_id)).toMatchObject({ status: 'matured', interest_paid_yen: 67 });
        resumed.c.runDue();
        expect(resumed.balance(MINT)).toBe(mint);
        expect(resumed.balance(CIVIC_FUND)).toBe(0);
        expect(resumed.balance(BANK_VAULT)).toBe(150_100);
        expect(treasuryView(resumed.c).last_7_days.expenses.interest).toBe(100);
        expect(runReconcile(resumed.c, 'bank_recovery_fixture').ok).toBe(true);
      } finally {
        resumed.c.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('按每名居民的未结计息本金封顶；周息上限和终端/室友门控', () => {
    const t = makeFinance();
    const a = t.bot('存款甲', { entry: BANK });
    t.c.commit(() => ledger(t.c, 'synthetic-start', 'test', '合成测试资金', [[MINT, -900_000], [purseOf(a.id), 900_000]]));
    const first = a.act({ type: 'bank_deposit', kind: 'term7', amount: 450_000 });
    const second = a.act({ type: 'bank_deposit', kind: 'term7', amount: 100_000 });
    expect([first.eligible_yen, second.eligible_yen]).toEqual([450_000, 50_000]);
    a.act({ type: 'donate_civic', amount: 2_000 });
    const resident = t.c.mustResident(a.id);
    expect(checkFinance(t.c, { ...resident, place_id: 'ryokogai:kissa-tomoshibi' }, 'bank_withdraw')?.reason).toBe('bank_terminal_required');
    expect(checkFinance(t.c, { ...resident, origin: 'house' }, 'bank_deposit')?.reason).toBe('house_finance_disabled');
    const enabled = makeFinance({ params: { financeHouseEnabled: true } });
    expect(checkFinance(enabled.c, { ...resident, origin: 'house' }, 'bank_deposit')).toBeNull();
    t.clock.t = first.matures_at_ms;
    t.c.runDue();
    expect(treasuryView(t.c).last_7_days.expenses.interest).toBe(1_500);
    expect(t.balance(CIVIC_FUND)).toBe(500);
  });

  it('捐赠是可汇总、不带个人明细的编年史素材', () => {
    const at = Date.parse('2026-12-12T05:10:00+09:00');
    const t = makeFinance({ at, params: { chronicleEnabled: true } });
    const a = t.bot('捐赠者不进入日报', { entry: BANK });
    a.act({ type: 'donate_civic', amount: 100 });
    t.clock.t = at + DAY;
    t.c.runDue();
    const out = chronicleView(t.c).issue;
    expect(out?.lines).toContain('公益捐赠 1 次');
    expect(JSON.stringify(out)).not.toContain(a.name);
  });

  it('有未结余额拒绝降级，结清后保留历史并可重升', () => {
    const dir = mkdtempSync(join(tmpdir(), 'finance-downgrade-'));
    const dbPath = join(dir, 'city.db');
    const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
    const downgrade = (extra: string[]) => execFileSync(process.execPath, [script, '--db', dbPath, '--to', '18', ...extra], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const t = makeFinance({ dbPath });
      const a = t.bot('回退验收', { entry: BANK });
      a.act({ type: 'bank_deposit', kind: 'safe', amount: 100 });
      t.c.close();
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '22'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '21'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '20'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '19'], { stdio: ['ignore', 'pipe', 'pipe'] });
      expect(() => downgrade(['--dry-run'])).toThrow(/存在未结存款/);
      const t2 = makeFinance({ dbPath, seed: 'finance-withdraw' });
      const a2 = t2.bot('回退验收', { id: '901', entry: BANK });
      a2.act({ type: 'bank_withdraw', amount: 100 }, 'withdraw-for-downgrade');
      t2.c.close();
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '22'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '21'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '20'], { stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '19'], { stdio: ['ignore', 'pipe', 'pipe'] });
      expect(JSON.parse(downgrade([]))).toMatchObject({ from_version: 19, to_version: 18, finance_history_preserved: true });
      const re = makeFinance({ dbPath, seed: 'finance-reupgrade' });
      expect(re.c.db.scalar('SELECT COUNT(*) FROM bank_deposits')).toBe(1);
      expect(runReconcile(re.c, 'finance_rollback').ok).toBe(true);
      re.c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
