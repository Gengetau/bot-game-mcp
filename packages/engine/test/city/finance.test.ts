import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { visitAct } from '../../src/city/actions.js';
import { chronicleView } from '../../src/city/chronicle.js';
import { checkFinance, performFinance, treasuryView } from '../../src/city/finance.js';
import { BANK_VAULT, CIVIC_ESCROW, CIVIC_FUND, MINT, ledger, ledgerImbalance, purseOf } from '../../src/city/ledger.js';
import { runReconcile } from '../../src/city/reconcile.js';
import { creditWalletMigration, freezeHouseWallet, unfreezeHouseWallet } from '../../src/city/wallet-migration.js';
import { commitVisit, prepareVisit } from '../../src/city/visits.js';
import { HOUR, MIN, makeCity, rejects, type CityTestOpts } from './helpers.js';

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
    // 打开全局开关后，未迁室友仍须被单户资格检查拦截
    expect(checkFinance(enabled.c, { ...resident, origin: 'house' }, 'bank_deposit')?.reason).toBe('wallet_not_migrated');
    const niaId = enabled.residentOf('nia');
    creditWalletMigration(enabled.c, { voucher_id: 'wallet-migration:fin1:nia', actor_id: 'nia', amount_yen: 10_000 });
    const migratedNia = { ...enabled.c.mustResident(niaId), place_id: BANK, trip_id: null };
    expect(checkFinance(enabled.c, migratedNia, 'bank_deposit')).toBeNull();
    freezeHouseWallet(enabled.c, 'nia', { reason: 'freeze_check' });
    expect(checkFinance(enabled.c, migratedNia, 'bank_deposit')?.reason).toBe('wallet_frozen');
    unfreezeHouseWallet(enabled.c, 'nia');
    expect(checkFinance(enabled.c, migratedNia, 'bank_deposit')).toBeNull();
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
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '35']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '34']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '33']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '32']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '31']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '30']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '29']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '28']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '27']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '26']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '25']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '24']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '23']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '22']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '21']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '20']);
      execFileSync(process.execPath, [script, '--db', dbPath, '--to', '19']);
      expect(() => downgrade(['--dry-run'])).toThrow(/存在未结存款/);
      a.act({ type: 'bank_withdraw', amount: 100 });
      t.c.close();
      expect(JSON.parse(downgrade([]))).toMatchObject({ from_version: 19, to_version: 18, finance_history_preserved: true });
      const re = makeFinance({ dbPath, seed: 'finance-reupgrade' });
      expect(re.c.db.scalar('SELECT COUNT(*) FROM bank_deposits')).toBe(1);
      expect(runReconcile(re.c, 'finance_rollback').ok).toBe(true);
      re.c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('室友金融执行入口单户授权门控：未迁、冻结与家用差事均被拒，已迁个人访问可正常存取与捐赠（注册表=%s）', (capabilityRegistryEnabled) => {
    const t = makeFinance({
      house: [
        { actorId: 'nia', name: '妮娅', qqIds: ['3001'] },
        { actorId: 'claire', name: '克蕾雅', qqIds: ['3002'] },
        { actorId: 'mika', name: '米卡', qqIds: ['3003'] },
      ],
      params: { financeHouseEnabled: true, capabilityRegistryEnabled },
    });
    const niaId = t.residentOf('nia');
    const claireId = t.residentOf('claire');

    // 1) 未迁室友（claire）：进站后即使开了全局开关，bank_deposit / bank_withdraw / donate_civic 均被 wallet_not_migrated 拦截
    const kClaire = t.kernel('claire');
    prepareVisit(t.c, kClaire.prepareBody({ yen: 5_000, to: BANK, visitId: 'v-fin-unmigrated' }));
    kClaire.commit();
    t.run(40 * MIN);
    expect(t.c.mustResident(claireId).place_id).toBe(BANK);
    expect(checkFinance(t.c, t.c.mustResident(claireId), 'bank_deposit', undefined, 'v-fin-unmigrated')?.reason).toBe('wallet_not_migrated');
    rejects(() => kClaire.act({ type: 'bank_deposit', kind: 'safe', amount: 500 }), 'PRECONDITION_FAILED', 'wallet_not_migrated');
    rejects(() => kClaire.act({ type: 'donate_civic', amount: 200 }), 'PRECONDITION_FAILED', 'wallet_not_migrated');
    rejects(
      () => performFinance(t.c, t.c.mustResident(claireId), 'bank_withdraw', { amount: 100 }, t.clock.t, 'v-fin-unmigrated'),
      'PRECONDITION_FAILED',
      'wallet_not_migrated',
    );

    // 2) 已迁室友（nia）在 city_personal 访问中：正常存/捐/取；冻结（frozen / rollback_frozen）后立即全部拒绝
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 20_000 });
    const kNia = t.kernel('nia');
    prepareVisit(t.c, kNia.prepareBody({ yen: 0, to: BANK, visitId: 'v-fin-personal' }));
    kNia.commit();
    t.run(40 * MIN);
    expect(t.c.mustResident(niaId).place_id).toBe(BANK);
    expect(kNia.act({ type: 'bank_deposit', kind: 'safe', amount: 3_000 }).payload).toMatchObject({ status: 'completed', principal_yen: 3_000 });
    expect(kNia.act({ type: 'donate_civic', amount: 500 }).payload).toMatchObject({ status: 'completed', donated_yen: 500 });
    expect(kNia.act({ type: 'bank_withdraw', amount: 1_000 }).payload).toMatchObject({ status: 'completed', withdrawn_yen: 1_000 });

    freezeHouseWallet(t.c, 'nia', { reason: 'maintenance' });
    expect(checkFinance(t.c, t.c.mustResident(niaId), 'bank_deposit', undefined, 'v-fin-personal')?.reason).toBe('wallet_frozen');
    rejects(() => kNia.act({ type: 'bank_deposit', kind: 'safe', amount: 500 }), 'PRECONDITION_FAILED', 'wallet_frozen');
    rejects(() => kNia.act({ type: 'bank_withdraw', amount: 500 }), 'PRECONDITION_FAILED', 'wallet_frozen');
    rejects(() => kNia.act({ type: 'donate_civic', amount: 100 }), 'PRECONDITION_FAILED', 'wallet_frozen');

    freezeHouseWallet(t.c, 'nia', { mode: 'rollback_frozen', reason: 'rollback_check' });
    rejects(() => kNia.act({ type: 'bank_deposit', kind: 'safe', amount: 500 }), 'PRECONDITION_FAILED', 'wallet_frozen');
    unfreezeHouseWallet(t.c, 'nia');
    expect(kNia.act({ type: 'bank_withdraw', amount: 500 }).payload).toMatchObject({ status: 'completed', withdrawn_yen: 500 });

    // 3) 已迁室友（mika）在家用差事（bridge_house_errand）访问中即使身处金库终端（hiyorizaka:station）也禁止办理个人财政
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:mika', actor_id: 'mika', amount_yen: 15_000 });
    const mikaId = t.residentOf('mika');
    const now = t.clock.t;
    prepareVisit(t.c, {
      request_id: 'v-fin-errand:prep',
      protocol: 'city-bridge/1',
      mappings_version: t.c.bridgeMappings.version,
      visit_id: 'v-fin-errand',
      actor_id: 'mika',
      carry: { yen: 2_000, items: [] },
      plan: {
        destination: 'hiyorizaka:supermarket',
        start_at_ms: now,
        return_by_ms: now + 4 * HOUR,
        errand: { kind: 'grocery', payer: 'house', items: [{ item: 'egg', qty: 1 }], auto_return: false },
      },
    });
    commitVisit(t.c, 'v-fin-errand', { request_id: 'v-fin-errand:commit', transfer_id: 'tr-fin-errand', domain_epoch: 1 });
    // 家用差事起始位于日和坂站（金库终端之一），模拟直接发起个人金融动作
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET place_id = 'hiyorizaka:station', trip_id = NULL WHERE resident_id = ?", mikaId);
    });
    expect(checkFinance(t.c, t.c.mustResident(mikaId), 'bank_deposit', undefined, 'v-fin-errand')?.reason).toBe('house_errand_funding_isolated');
    rejects(
      () => visitAct(t.c, 'v-fin-errand', { request_id: 'v-fin-errand:act1', domain_epoch: 1, action: { type: 'bank_deposit', kind: 'safe', amount: 500 } }),
      'PRECONDITION_FAILED',
      'house_errand_funding_isolated',
    );
    rejects(
      () => visitAct(t.c, 'v-fin-errand', { request_id: 'v-fin-errand:act2', domain_epoch: 1, action: { type: 'donate_civic', amount: 100 } }),
      'PRECONDITION_FAILED',
      'house_errand_funding_isolated',
    );
    rejects(
      () => performFinance(t.c, t.c.mustResident(mikaId), 'bank_withdraw', { amount: 100 }, t.clock.t, 'v-fin-errand'),
      'PRECONDITION_FAILED',
      'house_errand_funding_isolated',
    );

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'finance_house_eligibility_fixture').ok).toBe(true);
  });
});
