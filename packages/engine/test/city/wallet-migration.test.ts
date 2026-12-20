/**
 * 室友钱包迁移（引擎账本与资金模式）：
 *  - 资金模式固化（city_personal / bridge_legacy / bridge_house_errand）、付款人与资金账户不可变；
 *  - 已迁室友个人访问直接走 acct:<resident_id>，家用差事走按 visit_id 隔离的 visit-house:<visit_id> 系统账户；
 *  - 家用带出 / 交通 / 买菜 / 返还 / 迟到退款与补结，以及 0 <= held <= balance 硬约束；
 *  - 并行个人金融/零花钱/外卖与家用差事严格不串账，差事期间禁止个人消费与跨账户兜底；
 *  - 迁移入账、凭证撤销、按实际可退余额回迁（不抹未清金融/托管义务）、同载荷幂等重放与不同载荷冲突；
 *  - 零花钱入账（sys:house_allowance 允许记负，沿用内核周期键，同键同额重放、同键不同额冲突）；
 *  - 金融资格判断 houseEnabled && migrated(resident_id)；
 *  - I1–I4 按资金模式分账 + I6 按资金账户分账 + I7 外卖分账 + 迁移来源/零花钱对账 + 纯只读影子快照/回放；
 *  - Schema v23 栈顶降级 --to 22（未回迁户与未决义务阻断；成对回迁后仅剩历史数据时放行并保留资金表）与重升无损验证。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { mountCity } from '../../src/city/http.js';
import {
  BRIDGE,
  BRIDGE_WALLET_MIGRATION,
  CITY_SCHEMA_VERSION,
  HOUSE_ALLOWANCE,
  MAPPINGS,
  SHOPS,
  accountBalance,
  assertHouseFinanceEligible,
  bridgePayloadHash,
  chargeHousePersonal,
  checkHouseFinanceEligibility,
  commitVisit,
  createCity,
  createOwnerGift,
  createOwnerPrincipal,
  createOwnerReservation,
  createTakeoutOrder,
  creditHouseAllowance,
  creditWalletMigration,
  describeHouseWallet,
  describeVisit,
  evaluateReconcile,
  freezeHouseWallet,
  getHouseAllowance,
  getHousePersonalTx,
  getMigrationVoucher,
  getTakeoutOrder,
  holdAccount,
  inspectWalletShadowSnapshot,
  isHouseFinanceEligible,
  isHouseWalletMigrated,
  ledger,
  prepareVisit,
  purseOf,
  readHouseInbox,
  readHouseWalletLedger,
  readOutbox,
  refundHousePersonal,
  releaseVisit,
  replayWalletLedgerCheck,
  resolveCityParams,
  resolvePendingOrder,
  revokeWalletMigrationVoucher,
  rollbackWalletMigration,
  runReconcile,
  selfView,
  topupOwnerWallet,
  unfreezeHouseWallet,
  visitAct,
  visitHouseAccountOf,
  wallet,
  walletOfAccount,
  type CityService,
} from '../../src/city/index.js';
import { loadConfig } from '../../src/config.js';
import { COOKIE, HOUR, KISSA, MIN, T0, makeCity, rejects } from './helpers.js';

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const SUPERMARKET = 'hiyorizaka:supermarket';
const SHIORIDO = 'ryokogai:shiorido';
const SENTO = 'hiyorizaka:sento';
const TAKEOUT_SHOP = 'hiyorizaka:ramen-shop';
const BRIDGE_KEY = 'wallet-migration-bridge-key-0123456789';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await Promise.resolve(fn()).catch(() => undefined);
  }
});

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function mountBridgeServer(c: CityService): Promise<{ base: string; call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }> }> {
  const app = express();
  mountCity(app, c, () => undefined, { bridgeKey: BRIDGE_KEY, requestsPerMinute: 1200 });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/city/bridge/v1`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${BRIDGE_KEY}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: JSON.parse(await res.text()) };
  };
  return { base, call };
}

describe('室友钱包迁移 1：配置、金融资格与迁移凭证幂等/冲突/撤销', () => {
  it('city.finance.houseEnabled 默认关，支持环境变量覆盖；金融资格须同时满足开关与单户已迁移', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(resolveCityParams({}).financeHouseEnabled).toBe(false);
    expect(loadConfig(undefined, {}).city.finance).toEqual({ enabled: false, houseEnabled: false });
    expect(loadConfig(undefined, { BOTGAME_CITY_FINANCE_HOUSE_ENABLED: '1' }).city.finance).toEqual({ enabled: false, houseEnabled: true });
    expect(loadConfig(undefined, { BOTGAME_CITY_FINANCE_HOUSE_ENABLED: '0' }).city.finance).toEqual({ enabled: false, houseEnabled: false });
    expect(loadConfig(undefined, { BOTGAME_CITY_FINANCE: '1', BOTGAME_CITY_FINANCE_HOUSE: '1' }).city.finance).toEqual({ enabled: true, houseEnabled: true });

    // 开关打开时，未迁室友仍不可用；仅迁移该户后放行，未迁的其他室友仍被拒
    const t = makeCity({ finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');
    const claireId = t.residentOf('claire');
    const bot = t.bot('外来客');

    // 外来居民不受 houseEnabled 限制
    expect(isHouseFinanceEligible(t.c, bot.id)).toBe(true);
    expect(isHouseWalletMigrated(t.c, 'nia')).toBe(false);
    expect(isHouseFinanceEligible(t.c, niaId)).toBe(false);
    expect(checkHouseFinanceEligibility(t.c, niaId)).toMatchObject({ eligible: false, reason: 'wallet_not_migrated' });
    rejects(() => assertHouseFinanceEligible(t.c, niaId), 'PRECONDITION_FAILED', 'wallet_not_migrated');

    // 仅迁移 nia
    creditWalletMigration(t.c, {
      voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 25_000,
    });
    expect(isHouseWalletMigrated(t.c, 'nia')).toBe(true);
    expect(isHouseWalletMigrated(t.c, niaId)).toBe(true);
    expect(isHouseFinanceEligible(t.c, niaId)).toBe(true);
    expect(() => assertHouseFinanceEligible(t.c, niaId)).not.toThrow();

    // claire 仍未迁，被拒
    expect(isHouseWalletMigrated(t.c, 'claire')).toBe(false);
    expect(isHouseFinanceEligible(t.c, claireId)).toBe(false);

    // 开关关闭时，即使已迁也被拒
    const tOff = makeCity({ finance: { houseEnabled: false } });
    cleanups.push(() => tOff.c.close());
    const niaOff = tOff.residentOf('nia');
    creditWalletMigration(tOff.c, {
      voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 10_000,
    });
    expect(isHouseWalletMigrated(tOff.c, 'nia')).toBe(true);
    expect(isHouseFinanceEligible(tOff.c, niaOff)).toBe(false);
    expect(checkHouseFinanceEligibility(tOff.c, niaOff)).toMatchObject({ eligible: false, reason: 'finance_house_disabled' });
  });

  it('迁移凭证：正金额/零金额写回执与分录、同载荷重放回原结果、不同载荷冲突、撤销后永久拒绝', () => {
    const t = makeCity({ finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');
    const claireId = t.residentOf('claire');

    // 查无凭证返回 404 no_such_voucher
    rejects(() => getMigrationVoucher(t.c, 'wallet-migration:e1:nia'), 'NOT_FOUND', 'no_such_voucher');

    // 正金额迁入（含 payload_hash 校验）
    const body = {
      request_id: 'mig-req-nia-0001',
      voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 38_900,
    };
    const r1 = creditWalletMigration(t.c, { ...body, payload_hash: bridgePayloadHash(body) });
    expect(r1.status).toBe('applied');
    expect(r1.replayed).toBeUndefined();
    expect(r1.amount_yen).toBe(38_900);
    expect(r1.funding_account).toBe(purseOf(niaId));
    expect(r1.counterparty_account).toBe(BRIDGE_WALLET_MIGRATION);
    expect(wallet(t.c, niaId)).toEqual({ balance: 38_900, held: 0, available: 38_900 });
    expect(accountBalance(t.c, BRIDGE_WALLET_MIGRATION)).toBe(-38_900);
    expect(accountBalance(t.c, BRIDGE)).toBe(0);

    // 同凭证同载荷重放（即使用新 request_id）返回原回执且不二次记账
    const r2 = creditWalletMigration(t.c, {
      request_id: 'mig-req-nia-0002',
      voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 38_900,
    });
    expect(r2.replayed).toBe(true);
    expect(r2.ledger_tx_id).toBe(r1.ledger_tx_id);
    expect(wallet(t.c, niaId).balance).toBe(38_900);
    expect(accountBalance(t.c, BRIDGE_WALLET_MIGRATION)).toBe(-38_900);

    // 同凭证不同金额 -> 409 CONFLICT
    rejects(
      () =>
        creditWalletMigration(t.c, {
          voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          amount_yen: 39_000,
        }),
      'CONFLICT',
      'voucher_conflict',
    );

    // 已入账凭证不可撤销
    rejects(
      () =>
        revokeWalletMigrationVoucher(t.c, {
          voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          reason: 'late-cancel',
        }),
      'CONFLICT',
      'voucher_already_applied',
    );

    // 未入账凭证撤销后永久禁止再用同一凭证入账
    const rev1 = revokeWalletMigrationVoucher(t.c, {
      voucher_id: 'wallet-migration:e1:claire',
      actor_id: 'claire',
      reason: 'kernel_abort_before_city',
    });
    expect(rev1.status).toBe('revoked');
    const rev2 = revokeWalletMigrationVoucher(t.c, {
      voucher_id: 'wallet-migration:e1:claire',
      actor_id: 'claire',
      reason: 'kernel_abort_before_city',
    });
    expect(rev2.replayed).toBe(true);
    rejects(
      () =>
        creditWalletMigration(t.c, {
          voucher_id: 'wallet-migration:e1:claire',
          actor_id: 'claire',
          amount_yen: 5000,
        }),
      'CONFLICT',
      'voucher_revoked',
    );

    // 换新批次凭证迁入 0 日元：同样写回执与零元交易头并标记已迁
    const rZero = creditWalletMigration(t.c, {
      voucher_id: 'wallet-migration:e2:claire',
      actor_id: 'claire',
      amount_yen: 0,
    });
    expect(rZero.status).toBe('applied');
    expect(rZero.amount_yen).toBe(0);
    expect(rZero.ledger_tx_id).toBeGreaterThan(0);
    expect(isHouseWalletMigrated(t.c, 'claire')).toBe(true);
    expect(wallet(t.c, claireId).balance).toBe(0);
    expect(getMigrationVoucher(t.c, 'wallet-migration:e2:claire').amount_yen).toBe(0);
    expect(runReconcile(t.c, 'after_migration').ok).toBe(true);
  });

  it('零花钱入账：sys:house_allowance 允许为负、重复周期键同额幂等、不同额冲突、未迁/冻结/house 被拒', () => {
    const t = makeCity();
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');

    // 未迁时拒绝
    rejects(
      () =>
        creditHouseAllowance(t.c, {
          cycle_key: 'allowance:2026-12:nia',
          actor_id: 'nia',
          amount_yen: 10_000,
        }),
      'CONFLICT',
      'wallet_not_migrated',
    );
    // cycle_key 账户与 actor_id 不匹配拒绝
    rejects(
      () =>
        creditHouseAllowance(t.c, {
          cycle_key: 'allowance:2026-12:house',
          actor_id: 'nia',
          amount_yen: 10_000,
        }),
      'BAD_REQUEST',
    );

    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 5_000 });

    const a1 = creditHouseAllowance(t.c, {
      cycle_key: 'allowance:2026-12:nia',
      actor_id: 'nia',
      amount_yen: 10_000,
    });
    expect(a1.amount_yen).toBe(10_000);
    expect(a1.source_account).toBe(HOUSE_ALLOWANCE);
    expect(a1.replayed).toBeUndefined();
    expect(wallet(t.c, niaId).balance).toBe(15_000);
    expect(accountBalance(t.c, HOUSE_ALLOWANCE)).toBe(-10_000);

    // 同周期键同金额 -> 原结果重放
    const a2 = creditHouseAllowance(t.c, {
      cycle_key: 'allowance:2026-12:nia',
      actor_id: 'nia',
      amount_yen: 10_000,
    });
    expect(a2.replayed).toBe(true);
    expect(a2.ledger_tx_id).toBe(a1.ledger_tx_id);
    expect(wallet(t.c, niaId).balance).toBe(15_000);
    expect(accountBalance(t.c, HOUSE_ALLOWANCE)).toBe(-10_000);

    // 同周期键不同金额 -> 409 CONFLICT
    rejects(
      () =>
        creditHouseAllowance(t.c, {
          cycle_key: 'allowance:2026-12:nia',
          actor_id: 'nia',
          amount_yen: 12_000,
        }),
      'CONFLICT',
      'allowance_conflict',
    );

    expect(getHouseAllowance(t.c, 'allowance:2026-12:nia').amount_yen).toBe(10_000);
    rejects(() => getHouseAllowance(t.c, 'allowance:2026-11:nia'), 'NOT_FOUND', 'no_such_allowance');
    expect(runReconcile(t.c, 'after_allowance').ok).toBe(true);
  });
});

describe('室友钱包迁移 2：资金模式、家用差事隔离账户、迟到退款与并行不串账', () => {
  it('已迁室友个人访问（city_personal）：不走 bridge 进出、返家不扫余额、迟到退款仅解冻个人钱包不碰桥接池', () => {
    const t = makeCity({ finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 20_000 });

    const k = t.kernel('nia');
    // city_personal 带非零 carry.yen 被拒；强传 bridge_legacy 被拒
    rejects(() => prepareVisit(t.c, k.prepareBody({ yen: 1000, to: KISSA, visitId: 'v-nia-bad-carry' })), 'CONFLICT', 'city_personal_nonzero_carry');
    rejects(
      () => prepareVisit(t.c, { ...k.prepareBody({ yen: 0, to: KISSA, visitId: 'v-nia-bad-mode' }), funding_mode: 'bridge_legacy' }),
      'CONFLICT',
      'funding_mode_mismatch',
    );

    // 正常个人访问（carry.yen = 0）
    const prep = prepareVisit(t.c, k.prepareBody({ yen: 0, to: KISSA, visitId: 'v-nia-pers-1' }));
    expect(prep.payload.funding_mode).toBe('city_personal');
    expect(prep.payload.payer).toBe('self');
    expect(prep.payload.funding_account).toBe(purseOf(niaId));

    const cm = k.commit();
    expect(cm.payload.funding_mode).toBe('city_personal');
    expect(cm.payload.purse_yen).toBe(20_000);
    // 绝不写 visit:in 桥接分录
    expect(t.c.db.get('SELECT 1 FROM ledger_transactions WHERE cause_key = ?', 'visit:v-nia-pers-1:in')).toBeUndefined();
    expect(accountBalance(t.c, BRIDGE)).toBe(0);

    // 乘车到咖啡馆（电车 ¥200 直接从个人账户扣）
    t.run(35 * MIN);
    expect(wallet(t.c, niaId).balance).toBe(19_800);

    // 买一杯咖啡（正常成交）+ 再买一杯触发结果未知（pending 冻结个人账户）
    const buy1 = k.act({ type: 'buy', sku: 'coffee' });
    expect(buy1.payload.status).toBe('completed');
    const balAfterBuy1 = wallet(t.c, niaId).balance;
    expect(balAfterBuy1).toBeLessThan(19_800);

    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'coffee';
    const buyPending = k.act({ type: 'buy', sku: 'coffee' });
    t.c.failpoints.purchaseUnknown = undefined;
    expect(buyPending.payload.status).toBe('pending');
    const pendingOrderId = String(buyPending.payload.order_id);
    const heldYen = Number(buyPending.payload.held_yen);
    expect(wallet(t.c, niaId).held).toBe(heldYen);

    // 回家并 release：不扫个人余额、不写 visit:out
    k.act({ type: 'go_home' });
    t.run(40 * MIN);
    k.pull();
    expect(k.settlement).not.toBeNull();
    expect(k.settlement!.carry_yen).toBe(0);
    expect(k.settlement!.purse_final_yen).toBe(0);
    expect((k.settlement as any).funding_mode).toBe('city_personal');
    const balAtDoor = wallet(t.c, niaId).balance;
    expect(balAtDoor).toBeGreaterThan(10_000);

    const rel = releaseVisit(t.c, 'v-nia-pers-1', {
      request_id: 'v-nia-pers-1:release',
      settlement_id: k.settlement!.settlement_id,
      domain_epoch: k.epoch + 1,
    });
    expect(rel.state).toBe('reconcile');
    expect(rel.payload.reconcile_ok).toBe(true);
    expect(wallet(t.c, niaId).balance).toBe(balAtDoor);
    expect(wallet(t.c, niaId).held).toBe(heldYen);
    expect(t.c.db.get('SELECT 1 FROM ledger_transactions WHERE cause_key = ?', 'visit:v-nia-pers-1:out')).toBeUndefined();
    expect(accountBalance(t.c, BRIDGE)).toBe(0);

    // 关单后 pending 订单确认为 failed：只解锁个人账户 held，绝不往 bridge:ai-house 退钱
    const resFail = resolvePendingOrder(t.c, pendingOrderId, 'failed');
    expect(resFail.visit_state).toBe('closed');
    expect(resFail.reconcile_ok).toBe(true);
    expect(wallet(t.c, niaId)).toEqual({ balance: balAtDoor, held: 0, available: balAtDoor });
    expect(accountBalance(t.c, BRIDGE)).toBe(0);
    const refundRec = readOutbox(t.c, 0, 200).records.find(
      (r: any) => r.visit_id === 'v-nia-pers-1' && r.kind === 'order_refunded',
    ) as any;
    expect(refundRec).toBeDefined();
    expect(refundRec.payload.bridge_refunded).toBe(false);
    expect(refundRec.payload.funding_mode).toBe('city_personal');
  });

  it('家用差事（bridge_house_errand）：独立隔离账户、带出/消费/返还/迟到退款、禁个人消费与跨账户兜底、与并行个人金融不串账', () => {
    for (const capabilityRegistryEnabled of [false, true]) {
      const t = makeCity({
        at: T0 + 90 * MIN,
        takeout: { enabled: true },
        finance: { houseEnabled: true },
        capabilityRegistry: { enabled: capabilityRegistryEnabled },
      });
      cleanups.push(() => t.c.close());
      const niaId = t.residentOf('nia');
      creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 30_000 });

      const k = t.kernel('nia');
      const visitId = `v-nia-house-${capabilityRegistryEnabled ? 'reg' : 'leg'}`;
      const isolatedAcct = visitHouseAccountOf(visitId);

      // 模式/付款人不符即拒绝
      rejects(
        () =>
          prepareVisit(t.c, {
            ...k.prepareBody({ yen: 5_000, to: SUPERMARKET, visitId: `${visitId}-bad1` }),
            funding_mode: 'city_personal',
            plan: {
              destination: SUPERMARKET,
              start_at_ms: t.clock.t,
              return_by_ms: t.clock.t + 4 * HOUR,
              errand: { kind: 'grocery', payer: 'house', items: [{ item: 'egg', qty: 2 }] },
            },
          }),
        'CONFLICT',
        'funding_mode_mismatch',
      );
      rejects(
        () =>
          prepareVisit(t.c, {
            ...k.prepareBody({ yen: 5_000, to: SUPERMARKET, visitId: `${visitId}-bad2` }),
            payer: 'self',
            plan: {
              destination: SUPERMARKET,
              start_at_ms: t.clock.t,
              return_by_ms: t.clock.t + 4 * HOUR,
              errand: { kind: 'grocery', payer: 'house', items: [{ item: 'egg', qty: 2 }] },
            },
          }),
        'CONFLICT',
        'payer_mismatch',
      );

      // 正式准备家用买菜差事（带出 ¥5,000，其中第二件商品触发 pending）
      const prep = prepareVisit(t.c, {
        ...k.prepareBody({ yen: 5_000, to: SUPERMARKET, visitId }),
        plan: {
          destination: SUPERMARKET,
          start_at_ms: t.clock.t,
          return_by_ms: t.clock.t + 4 * HOUR,
          errand: {
            kind: 'grocery',
            payer: 'house',
            items: [
              { item: 'egg', qty: 2 },
              { item: 'milk', qty: 1 },
            ],
            stay_minutes: 20,
            auto_return: true,
          },
        },
      });
      expect(prep.payload.funding_mode).toBe('bridge_house_errand');
      expect(prep.payload.payer).toBe('house');
      expect(prep.payload.funding_account).toBe(isolatedAcct);

      // commit：在 visit-house:<visit_id>（system, resident_id=NULL）入账 ¥5,000，不动个人钱包 ¥30,000
      const cm = k.commit();
      expect(cm.payload.funding_mode).toBe('bridge_house_errand');
      expect(cm.payload.funding_account).toBe(isolatedAcct);
      expect(cm.payload.purse_yen).toBe(5_000);
      const acctRow = t.c.db.get<any>('SELECT account_id, resident_id, kind, balance, held FROM accounts WHERE account_id = ?', isolatedAcct);
      expect(acctRow).toEqual({ account_id: isolatedAcct, resident_id: null, kind: 'system', balance: 5_000, held: 0 });
      expect(wallet(t.c, niaId)).toEqual({ balance: 30_000, held: 0, available: 30_000 });
      expect(accountBalance(t.c, BRIDGE)).toBe(-5_000);

      // 差事期间不允许用家用账户办理金融，且显式检查隔离系统账户 0 <= held <= balance
      expect(checkHouseFinanceEligibility(t.c, niaId)).toMatchObject({ eligible: false, reason: 'house_errand_funding_isolated' });
      rejects(() => holdAccount(t.c, isolatedAcct, 5_001), 'PRECONDITION_FAILED', 'insufficient_funds');
      rejects(
        () =>
          t.c.commit(() =>
            ledger(t.c, `test-overdraw:${visitId}`, 'purchase', '超支测试', [[isolatedAcct, -5_001], [SHOPS, 5_001]], visitId),
          ),
        'PRECONDITION_FAILED',
        'insufficient_funds',
      );

      // 到达超市执行自动买菜：milk 走 pending 冻结在 visit-house:<visit_id>
      t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
      t.run(15 * MIN);
      t.c.failpoints.purchaseUnknown = undefined;

      // 此时个人账户仍为 ¥30,000、held=0；隔离账户有购买扣款与 milk 冻结
      expect(wallet(t.c, niaId)).toEqual({ balance: 30_000, held: 0, available: 30_000 });
      const isoAfterErrand = walletOfAccount(t.c, isolatedAcct);
      expect(isoAfterErrand.balance).toBeLessThan(5_000);
      expect(isoAfterErrand.held).toBeGreaterThan(0);
      expect(isoAfterErrand.held).toBeLessThanOrEqual(isoAfterErrand.balance);

      // 差事访问的本人视图展示隔离账户余额而非个人钱包
      const view = selfView(t.c, t.c.mustResident(niaId)) as any;
      expect(view.wallet.yen).toBe(isoAfterErrand.balance);
      expect(view.wallet.held_yen).toBe(isoAfterErrand.held);

      // 差事期间禁止手工个人消费（buy）
      rejects(() => k.act({ type: 'buy', sku: 'egg', qty: 1 }), 'PRECONDITION_FAILED', 'house_errand_spending_forbidden');
      expect(wallet(t.c, niaId)).toEqual({ balance: 30_000, held: 0, available: 30_000 });

      // 【并行个人金融/资金变动与家用差事不串账】
      // 在差事仍在进行时：发月度零花钱 +5,000、发起个人外卖（扣个人账户）、个人住家消费 -1,000
      creditHouseAllowance(t.c, {
        cycle_key: 'allowance:2026-12:nia',
        actor_id: 'nia',
        amount_yen: 5_000,
      });
      const homeSpend = chargeHousePersonal(t.c, {
        action_id: `home-spend-${capabilityRegistryEnabled ? 'reg' : 'leg'}`,
        actor_id: 'nia',
        amount_yen: 1_000,
        label: '住家日用品',
      });
      expect(homeSpend.wallet.balance_yen).toBe(34_000);
      const tkoPersonal = createTakeoutOrder(t.c, {
        request_id: `tko-parallel-self-${capabilityRegistryEnabled ? 'reg' : 'leg'}`,
        resident_id: 'nia',
        payer: 'self',
        place_id: TAKEOUT_SHOP,
        lines: [{ sku: 'takeout_ramen_set', qty: 2 }],
      });
      expect(tkoPersonal.funding_mode).toBe('city_personal');
      expect(tkoPersonal.funding_account).toBe(purseOf(niaId));
      const personalBalAfterTakeout = 34_000 - tkoPersonal.total_yen;
      expect(wallet(t.c, niaId)).toEqual({ balance: personalBalAfterTakeout, held: 0, available: personalBalAfterTakeout });
      // 隔离账户完全不受并行个人资金变动影响！
      expect(walletOfAccount(t.c, isolatedAcct)).toEqual(isoAfterErrand);
      expect(runReconcile(t.c, 'parallel_active').ok).toBe(true);

      // 停留结束自动返家并结算、release
      t.run(40 * MIN);
      k.pull();
      expect(k.settlement).not.toBeNull();
      expect((k.settlement as any).funding_mode).toBe('bridge_house_errand');
      expect((k.settlement as any).payer).toBe('house');
      expect((k.settlement as any).funding_account).toBe(isolatedAcct);
      expect(k.settlement!.purse_final_yen).toBe(isoAfterErrand.available);

      const rel = releaseVisit(t.c, visitId, {
        request_id: `${visitId}:release`,
        settlement_id: k.settlement!.settlement_id,
        domain_epoch: k.epoch + 1,
      });
      expect(rel.state).toBe('reconcile');
      expect(rel.payload.reconcile_ok).toBe(true);
      // 隔离账户仅剩 pending 冻结额；个人账户余额纹丝不动
      expect(walletOfAccount(t.c, isolatedAcct)).toEqual({
        balance: isoAfterErrand.held,
        held: isoAfterErrand.held,
        available: 0,
      });
      expect(wallet(t.c, niaId).balance).toBe(personalBalAfterTakeout);

      // 关单后迟到退款：milk pending 订单确认为 failed -> 钱从 visit-house:<visit_id> 退回 bridge:ai-house，绝不动个人账户
      const milkOrderId = k.settlement!.pending[0]!.order_id;
      const resolved = resolvePendingOrder(t.c, milkOrderId, 'failed');
      expect(resolved.visit_state).toBe('closed');
      expect(resolved.reconcile_ok).toBe(true);
      expect(walletOfAccount(t.c, isolatedAcct)).toEqual({ balance: 0, held: 0, available: 0 });
      expect(wallet(t.c, niaId).balance).toBe(personalBalAfterTakeout);

      const outRecs = readOutbox(t.c, 0, 200).records as any[];
      const refundRec = outRecs.find((r) => r.visit_id === visitId && r.kind === 'order_refunded');
      expect(refundRec).toBeDefined();
      expect(refundRec.payload).toMatchObject({
        order_id: milkOrderId,
        yen: isoAfterErrand.held,
        payer: 'house',
        funding_mode: 'bridge_house_errand',
        funding_account: isolatedAcct,
        bridge_refunded: true,
        all_pending_cleared: true,
      });
    }
  });

  it('家用差事预算不足时不跨账户兜底到个人常驻钱包，且关单后迟到成功确认补结走原隔离账户', () => {
    const t = makeCity();
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 50_000 });

    const k = t.kernel('nia');
    const visitId = 'v-nia-house-short';
    const isolatedAcct = visitHouseAccountOf(visitId);

    // 仅带出 ¥400（够买 1 份 milk ¥260，不够买 5 份 milk），个人钱包有 ¥50,000
    prepareVisit(t.c, {
      ...k.prepareBody({ yen: 400, to: SUPERMARKET, visitId }),
      plan: {
        destination: SUPERMARKET,
        start_at_ms: t.clock.t,
        return_by_ms: t.clock.t + 4 * HOUR,
        errand: {
          kind: 'grocery',
          payer: 'house',
          items: [{ item: 'milk', qty: 5 }],
          auto_return: true,
        },
      },
    });
    k.commit();

    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
    t.run(30 * MIN);
    t.c.failpoints.purchaseUnknown = undefined;

    // 个人钱包 ¥50,000 完全未被挪用；只按家用 ¥400 买了 1 份 milk（pending）
    expect(wallet(t.c, niaId)).toEqual({ balance: 50_000, held: 0, available: 50_000 });
    k.pull();
    const errandEvt = readOutbox(t.c, 0, 200).records.find((r: any) => r.visit_id === visitId && r.kind === 'errand_completed') as any;
    expect(errandEvt.payload.pending).toHaveLength(1);
    expect(errandEvt.payload.pending[0].qty).toBe(1);
    expect(errandEvt.payload.missing[0].missing_qty).toBe(4);
    expect(errandEvt.payload.missing[0].reason).toBe('insufficient_funds');

    const rel = releaseVisit(t.c, visitId, {
      request_id: `${visitId}:release`,
      settlement_id: k.settlement!.settlement_id,
      domain_epoch: k.epoch + 1,
    });
    expect(rel.state).toBe('reconcile');
    expect(rel.payload.reconcile_ok).toBe(true);

    // 迟到确认 completed：从 visit-house:<visit_id> 扣给 SHOPS，发 order_completed (payer='house')
    const ordId = k.settlement!.pending[0]!.order_id;
    const resDone = resolvePendingOrder(t.c, ordId, 'completed');
    expect(resDone.visit_state).toBe('closed');
    expect(resDone.reconcile_ok).toBe(true);
    expect(walletOfAccount(t.c, isolatedAcct)).toEqual({ balance: 0, held: 0, available: 0 });
    expect(wallet(t.c, niaId)).toEqual({ balance: 50_000, held: 0, available: 50_000 });
    const completedRec = readOutbox(t.c, 0, 200).records.find(
      (r: any) => r.visit_id === visitId && r.kind === 'order_completed',
    ) as any;
    expect(completedRec.payload).toMatchObject({ order_id: ordId, payer: 'house', errand: true, all_pending_cleared: true });
  });
});

describe('室友钱包迁移 3：外卖 I7 分账、邀约固化、冻结/回迁不抹义务与对账/影子回放', () => {
  it('外卖按创建时资金模式分账：已迁自费走个人钱包、家用走桥接池、超时原路退款且 I2/I7 精确核对', () => {
    const t = makeCity({ at: T0 + 90 * MIN, takeout: { enabled: true } });
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');

    // 迁移前：未迁自费外卖走 bridge_legacy / bridge:ai-house
    const preLegacy = createTakeoutOrder(t.c, {
      request_id: 'tko-pre-legacy-01',
      resident_id: 'nia',
      payer: 'self',
      place_id: TAKEOUT_SHOP,
      lines: [{ sku: 'takeout_ramen_set', qty: 2 }],
    });
    expect(preLegacy.funding_mode).toBe('bridge_legacy');
    expect(preLegacy.funding_account).toBe(BRIDGE);
    // 送达完成后才能迁移
    t.run(60 * MIN);
    expect(getTakeoutOrder(t.c, preLegacy.takeout_id).status).toBe('delivered');
    const bridgeAfterLegacy = accountBalance(t.c, BRIDGE);
    expect(bridgeAfterLegacy).toBe(-preLegacy.total_yen);

    // 迁移 nia（带入 ¥5,000）
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 5_000 });

    // 已迁后：家用外卖走 bridge_house_errand / bridge:ai-house（进 I2）
    const houseTko = createTakeoutOrder(t.c, {
      request_id: 'tko-post-house-01',
      resident_id: 'nia',
      payer: 'house',
      place_id: TAKEOUT_SHOP,
      lines: [{ sku: 'takeout_ramen_set', qty: 2 }],
    });
    expect(houseTko.funding_mode).toBe('bridge_house_errand');
    expect(houseTko.funding_account).toBe(BRIDGE);
    expect(wallet(t.c, niaId).balance).toBe(5_000);
    expect(accountBalance(t.c, BRIDGE)).toBe(bridgeAfterLegacy - houseTko.total_yen);

    // 已迁后：个人自费外卖走 city_personal / acct:<nia>（不进 I2）
    const selfTko = createTakeoutOrder(t.c, {
      request_id: 'tko-post-self-01',
      resident_id: 'nia',
      payer: 'self',
      place_id: TAKEOUT_SHOP,
      lines: [{ sku: 'takeout_ramen_set', qty: 2 }],
    });
    expect(selfTko.funding_mode).toBe('city_personal');
    expect(selfTko.funding_account).toBe(purseOf(niaId));
    expect(wallet(t.c, niaId).balance).toBe(5_000 - selfTko.total_yen);
    expect(accountBalance(t.c, BRIDGE)).toBe(bridgeAfterLegacy - houseTko.total_yen);

    // 个人自费外卖超时（90 分钟后）：原路退回 acct:<nia>，不碰 BRIDGE
    t.clock.t += 95 * MIN;
    t.c.runDue();
    expect(getTakeoutOrder(t.c, selfTko.takeout_id).status).toBe('failed');
    expect(getTakeoutOrder(t.c, houseTko.takeout_id).status).toBe('failed');
    expect(wallet(t.c, niaId).balance).toBe(5_000);
    expect(accountBalance(t.c, BRIDGE)).toBe(bridgeAfterLegacy);
    const inbox = readHouseInbox(t.c, 0, 50).items;
    const failedSelf = inbox.find((i) => i.kind === 'takeout_failed' && i.payload.takeout_id === selfTko.takeout_id);
    expect(failedSelf?.payload.funding_mode).toBe('city_personal');
    expect(failedSelf?.payload.funding_account).toBe(purseOf(niaId));

    const rep = runReconcile(t.c, 'takeout_split');
    expect(rep.ok).toBe(true);
    expect(rep.takeout?.bridge_net_yen).toBe(preLegacy.total_yen);
    expect(rep.takeout?.personal_net_yen).toBe(0);
  });

  it('回迁按实际可退余额反向搬迁、幂等/冲突、有未清金融义务（存贷/托管）或冻结时拒绝回迁绝不抹账', () => {
    const t = makeCity({ ownerDates: { enabled: true }, finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    const niaId = t.residentOf('nia');

    // 先建一笔主人邀约 + 延时礼物，确认迁移与回迁期间均保留且资金归属不变
    const owner = createOwnerPrincipal(t.c, {
      request_id: 'own-pri-mig-001',
      display_name: '主人',
      resident_ids: ['nia'],
    });
    topupOwnerWallet(t.c, { request_id: 'own-top-mig-001', owner_id: owner.owner_id, amount: 50_000 });
    const gift = createOwnerGift(t.c, {
      request_id: 'own-gift-mig-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      item: 'gift_bouquet_small',
      deliver: 'next_hour',
    });
    expect(gift.status).toBe('pending');
    const resv = createOwnerReservation(t.c, {
      request_id: 'own-resv-mig-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: 'hiyorizaka:kappo-mizune',
      course: 'mizune_a',
      start_at: T0 + 8 * HOUR,
      duration_minutes: 60,
      hold_until: t.clock.t + HOUR,
      owner_date_id: 'od-mig-keep-1',
    });
    expect(resv.status).toBe('held');

    // 迁入 ¥10,000 -> 领零花钱 ¥5,000 -> 住家消费 ¥2,000 -> 退款 ¥500 => 实际余额 ¥13,500
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 10_000 });
    creditHouseAllowance(t.c, { cycle_key: 'allowance:2026-12:nia', actor_id: 'nia', amount_yen: 5_000 });
    chargeHousePersonal(t.c, { action_id: 'home-act-001', actor_id: 'nia', amount_yen: 2_000, label: '买零食' });
    refundHousePersonal(t.c, {
      action_id: 'home-act-001:refund',
      orig_action_id: 'home-act-001',
      actor_id: 'nia',
      amount_yen: 500,
      label: '部分退款',
    });
    expect(getHousePersonalTx(t.c, 'home-act-001').amount_yen).toBe(2_000);
    expect(wallet(t.c, niaId).balance).toBe(13_500);

    // 冻结准备回迁：停新个人写入
    freezeHouseWallet(t.c, 'nia', { reason: 'prepare_rollback' });
    rejects(
      () => chargeHousePersonal(t.c, { action_id: 'home-act-blocked', actor_id: 'nia', amount_yen: 100 }),
      'CONFLICT',
      'wallet_frozen',
    );
    expect(isHouseFinanceEligible(t.c, niaId)).toBe(false);

    // 模拟存在未结清金融义务（如存单 / 贷款 / 悬赏）：通过钩子注入阻断，拒绝回迁且不抹余额
    let hasUnsettledLoan = true;
    t.c.hooks.checkWalletRollbackBlockers.push((rid) =>
      rid === niaId && hasUnsettledLoan ? [{ code: 'unsettled_loan', detail: '未结清周转贷 ¥3,000' }] : [],
    );
    rejects(
      () =>
        rollbackWalletMigration(t.c, {
          voucher_id: 'wallet-migration-rollback:r1:nia',
          orig_voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          amount_yen: 13_500,
        }),
      'CONFLICT',
      'unsettled_obligations',
    );
    expect(wallet(t.c, niaId).balance).toBe(13_500);

    // 义务结清后：若按迁移时旧快照（¥10,000）回迁 -> 金额不符拒绝
    hasUnsettledLoan = false;
    rejects(
      () =>
        rollbackWalletMigration(t.c, {
          voucher_id: 'wallet-migration-rollback:r1:nia',
          orig_voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          amount_yen: 10_000,
        }),
      'CONFLICT',
      'rollback_amount_mismatch',
    );

    // 按实际可退余额 ¥13,500 回迁成功
    const rb1 = rollbackWalletMigration(t.c, {
      voucher_id: 'wallet-migration-rollback:r1:nia',
      orig_voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 13_500,
    });
    expect(rb1.status).toBe('applied');
    expect(rb1.amount_yen).toBe(13_500);
    expect(rb1.orig_voucher_id).toBe('wallet-migration:e1:nia');
    expect(wallet(t.c, niaId)).toEqual({ balance: 0, held: 0, available: 0 });
    expect(isHouseWalletMigrated(t.c, 'nia')).toBe(false);
    // 迁移桥接账户净额 = -(10_000 - 13_500) = +3_500（因领了零花钱后余额大于迁移初值，净值依然精确平衡！）
    expect(accountBalance(t.c, BRIDGE_WALLET_MIGRATION)).toBe(3_500);

    // 同回迁凭证重放 -> 原结果；不同载荷 -> 409 冲突；换新回迁凭证二次回迁同一原凭证 -> 409 already_rolled_back
    const rb2 = rollbackWalletMigration(t.c, {
      voucher_id: 'wallet-migration-rollback:r1:nia',
      orig_voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 13_500,
    });
    expect(rb2.replayed).toBe(true);
    rejects(
      () =>
        rollbackWalletMigration(t.c, {
          voucher_id: 'wallet-migration-rollback:r1:nia',
          orig_voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          amount_yen: 13_000,
        }),
      'CONFLICT',
      'voucher_conflict',
    );
    rejects(
      () =>
        rollbackWalletMigration(t.c, {
          voucher_id: 'wallet-migration-rollback:r2:nia',
          orig_voucher_id: 'wallet-migration:e1:nia',
          actor_id: 'nia',
          amount_yen: 0,
        }),
      'CONFLICT',
      'already_rolled_back',
    );

    // 延时礼物按整点正常投递，对账全绿
    t.run(65 * MIN);
    expect(runReconcile(t.c, 'after_rollback').ok).toBe(true);
  });

  it('纯只读影子快照与账本全量回放校验不落库，且能检出篡改异常', () => {
    const t = makeCity({ takeout: { enabled: true }, finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    creditWalletMigration(t.c, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 12_000 });
    creditHouseAllowance(t.c, { cycle_key: 'allowance:2026-12:nia', actor_id: 'nia', amount_yen: 3_000 });

    const beforeReports = t.c.db.scalar('SELECT COUNT(*) FROM reconcile_reports');
    const shadow = inspectWalletShadowSnapshot(t.c, { includeReplay: true });
    const afterReports = t.c.db.scalar('SELECT COUNT(*) FROM reconcile_reports');
    expect(afterReports).toBe(beforeReports); // 纯只读，绝不写 reconcile_reports
    expect(shadow.reconcile.ok).toBe(true);
    expect(shadow.replay?.ok).toBe(true);
    expect(shadow.members.find((m) => m.actor_id === 'nia')).toMatchObject({
      migrated: true,
      balance_yen: 15_000,
      held_yen: 0,
    });

    // 篡改账户余额模拟账实不符 -> evaluateReconcile 与 replayWalletLedgerCheck 均检出
    t.c.db.run('UPDATE accounts SET balance = balance + 100 WHERE account_id = ?', HOUSE_ALLOWANCE);
    const ev = evaluateReconcile(t.c);
    expect(ev.ok).toBe(false);
    expect(ev.findings.map((f) => f.code)).toContain('ledger_imbalance');
    expect(ev.findings.map((f) => f.code)).toContain('house_allowance_balance_mismatch');
    const rp = replayWalletLedgerCheck(t.c);
    expect(rp.ok).toBe(false);
    expect(rp.findings.some((f) => f.code === 'replay_balance_mismatch')).toBe(true);
  });
});

describe('室友钱包迁移 4：HTTP 桥接接口与 Schema v23 栈顶降级 --to 22', () => {
  it('HTTP 桥接接口全链路：catalog 能力协商、freeze/unfreeze、credit、voucher 查询、allowance、personal、ledger、shadow-report', async () => {
    const t = makeCity({ finance: { houseEnabled: true } });
    cleanups.push(() => t.c.close());
    const { call } = await mountBridgeServer(t.c);

    const cat = await call('GET', '/catalog');
    expect(cat.status).toBe(200);
    expect(cat.body.capabilities).toMatchObject({
      wallet_migration: true,
      wallet_migration_version: 1,
      finance_house_enabled: true,
    });

    // pause -> unfreeze -> credit -> status -> allowance -> ledger -> shadow-report
    expect((await call('POST', '/wallet/house/nia/freeze', { reason: 'pilot' })).status).toBe(200);
    expect((await call('GET', '/wallet/house/nia')).body).toMatchObject({
      actor_id: 'nia',
      migration_status: 'frozen',
      migrated: false,
      frozen: true,
    });
    expect((await call('POST', '/wallet/house/nia/unfreeze', {})).status).toBe(200);

    const cred = await call('POST', '/wallet/migration/credit', {
      voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 8_000,
    });
    expect(cred.status).toBe(200);
    expect(cred.body.status).toBe('applied');

    const vq = await call('GET', '/wallet/migration/vouchers/wallet-migration%3Ae1%3Ania');
    expect(vq.status).toBe(200);
    expect(vq.body.amount_yen).toBe(8_000);

    const alw = await call('POST', '/wallet/allowance', {
      cycle_key: 'allowance:2026-12:nia',
      actor_id: 'nia',
      amount_yen: 4_000,
    });
    expect(alw.status).toBe(200);
    expect(alw.body.wallet.balance_yen).toBe(12_000);

    const chg = await call('POST', '/wallet/personal/charge', {
      action_id: 'http-home-charge-1',
      actor_id: 'nia',
      amount_yen: 1_500,
      label: '家庭网购',
    });
    expect(chg.status).toBe(200);
    expect(chg.body.wallet.balance_yen).toBe(10_500);

    const led = await call('GET', '/wallet/house/nia/ledger?after_entry_id=0&limit=10');
    expect(led.status).toBe(200);
    expect(led.body.entries.length).toBe(3);

    const sh = await call('GET', '/wallet/shadow-report?actor_id=nia&replay=1');
    expect(sh.status).toBe(200);
    expect(sh.body.reconcile.ok).toBe(true);
    expect(sh.body.replay.ok).toBe(true);

    const rec = await call('GET', '/reconcile');
    expect(rec.status).toBe(200);
    expect(rec.body.wallet_migration.credited_yen).toBe(8_000);
    expect(rec.body.house_allowance.total_credited_yen).toBe(4_000);

    // 确认单户状态与直接函数调用一致
    expect(describeHouseWallet(t.c, 'nia').wallet.balance_yen).toBe(10_500);
    expect(readHouseWalletLedger(t.c, 'nia', 0, 10).entries.length).toBe(3);
    expect(unfreezeHouseWallet(t.c, 'nia').migration_status).toBe('migrated');
  });

  it('Schema v23 栈顶降级 --to 22：未回迁户（即使无活跃访问）、未决个人支付/退款、未结存贷/托管与家用隔离账户均阻断；成对回迁后仅剩历史数据时可降级且重升无损', () => {
    const runDryFail = (dbFile: string): string => {
      try {
        execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '22', '--dry-run'], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
        return '';
      } catch (e: any) {
        return `${e.stdout ?? ''}${e.stderr ?? ''}`;
      }
    };

    const stepToV23 = (dbFile: string): void => {
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '35'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '34'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '33'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '32'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '31'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '30'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '29'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '28'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '27'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '26'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '25'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '24'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbFile, '--to', '23'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
    };

    // 1) 进行中家用差事隔离账户（visit-house:* 非零）阻断降级
    const dirErrand = makeTmpDir('wallet-mig-dg-errand-');
    const fileErrand = join(dirErrand, 'city.db');
    const cErrand = createCity({
      dbPath: fileErrand,
      fetchWeather: null,
      house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      finance: { enabled: true, houseEnabled: true },
    });
    cErrand.startSync();
    expect(cErrand.db.userVersion()).toBe(36);
    creditWalletMigration(cErrand, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 10_000 });
    const nowErrand = cErrand.now();
    prepareVisit(cErrand, {
      request_id: 'v-dg-errand:prepare',
      protocol: 'city-bridge/1',
      mappings_version: MAPPINGS.version,
      visit_id: 'v-dg-errand',
      actor_id: 'nia',
      carry: { yen: 1_000, items: [] },
      plan: {
        destination: SUPERMARKET,
        start_at_ms: nowErrand,
        return_by_ms: nowErrand + 4 * HOUR,
        errand: { kind: 'grocery', payer: 'house', items: [{ item: 'egg', qty: 1 }], auto_return: false },
      },
    });
    commitVisit(cErrand, 'v-dg-errand', { request_id: 'v-dg-errand:commit', transfer_id: 'tr-dg-errand', domain_epoch: 1 });
    cErrand.close();
    stepToV23(fileErrand);
    expect(runDryFail(fileErrand)).toMatch(/visit-house|家用差事|隔离/);

    // 2) 无活跃访问，但仍有已迁户（migrated / rollback_frozen）：--to 22 必须拒绝
    const dirMig = makeTmpDir('wallet-mig-dg-migrated-');
    const fileMig = join(dirMig, 'city.db');
    const cMig = createCity({
      dbPath: fileMig,
      fetchWeather: null,
      house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      finance: { enabled: true, houseEnabled: true },
    });
    cMig.startSync();
    creditWalletMigration(cMig, { voucher_id: 'wallet-migration:e1:nia', actor_id: 'nia', amount_yen: 10_000 });
    creditHouseAllowance(cMig, { cycle_key: 'allowance:2026-12:nia', actor_id: 'nia', amount_yen: 2_000 });
    chargeHousePersonal(cMig, { action_id: 'house-dg-chg-1', actor_id: 'nia', amount_yen: 500, label: '家用耗材自费' });
    expect(runReconcile(cMig, 'v23_migrated_idle').ok).toBe(true);
    cMig.close();
    stepToV23(fileMig);

    expect(runDryFail(fileMig)).toMatch(/尚未完成成对回迁.*nia\(migrated\)/);
    let realMigratedErr = '';
    try {
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', fileMig, '--to', '22'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e: any) {
      realMigratedErr = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
    expect(realMigratedErr).toMatch(/尚未完成成对回迁/);

    // 仅冻结进入 rollback_frozen 但尚未完成回迁 -> 仍拒绝降级
    const cFreeze = createCity({
      dbPath: fileMig,
      fetchWeather: null,
      house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      finance: { enabled: true, houseEnabled: true },
    });
    cFreeze.startSync();
    freezeHouseWallet(cFreeze, 'nia', { mode: 'rollback_frozen', reason: 'prepare_downgrade' });
    cFreeze.close();
    stepToV23(fileMig);
    expect(runDryFail(fileMig)).toMatch(/尚未完成成对回迁.*nia\(rollback_frozen\)/);

    // 3) 完成成对回迁（按城里实际可退余额 ¥11,500 反向搬迁）后，验证未决个人支付/退款、未结存款/贷款/托管逐项仍阻断降级
    const cRb = createCity({
      dbPath: fileMig,
      fetchWeather: null,
      house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      finance: { enabled: true, houseEnabled: true },
    });
    cRb.startSync();
    const niaId = cRb.db.get<{ resident_id: string }>("SELECT resident_id FROM house_members WHERE actor_id = 'nia'")!.resident_id;
    const rbReceipt = rollbackWalletMigration(cRb, {
      voucher_id: 'wallet-migration-rollback:e1:nia',
      orig_voucher_id: 'wallet-migration:e1:nia',
      actor_id: 'nia',
      amount_yen: 11_500,
    });
    expect(rbReceipt.status).toBe('applied');
    expect(rbReceipt.wallet.balance_yen).toBe(0);
    expect(describeHouseWallet(cRb, 'nia').migration_status).toBe('rolled_back');
    expect(runReconcile(cRb, 'v23_after_paired_rollback').ok).toBe(true);
    cRb.close();
    stepToV23(fileMig);

    // 注入未决个人支付/退款订单、未决个人外卖、未结室友存款、未结室友贷款、未结室友悬赏托管，逐项确认门禁拒绝并清除后放行
    const rawDb = new DatabaseSync(fileMig);
    try {
      const ts = Date.now();
      // 3a) 未决个人订单（待支付/待退款）
      rawDb
        .prepare("INSERT INTO orders(order_id, resident_id, visit_id, place_id, sku, type, quantity, yen, status, created_at) VALUES ('ord-dg-1', ?, NULL, 'ryokogai:kissa-tomoshibi', 'coffee', 'coffee', 1, 400, 'pending', ?)")
        .run(niaId, ts);
      rawDb
        .prepare("INSERT INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at) VALUES ('order', 'ord-dg-1', 'city_personal', 'self', ?, ?)")
        .run(purseOf(niaId), ts);
      expect(runDryFail(fileMig)).toMatch(/未决室友个人\/家用差事订单/);
      rawDb.exec("DELETE FROM funding_bindings WHERE entity_kind = 'order' AND entity_id = 'ord-dg-1'; DELETE FROM orders WHERE order_id = 'ord-dg-1';");

      // 3b) 未决 city_personal 外卖
      rawDb
        .prepare(
          "INSERT INTO takeout_orders(takeout_id, order_id, request_id, payload_hash, resident_id, actor_id, caller_resident_id, payer, place_id, lines_json, subtotal_yen, delivery_fee_yen, total_yen, status, eta_ms, created_at) VALUES ('tko-dg-1', 'ord-tko-dg-1', 'req-tko-dg-1', 'hash-dg-1', ?, 'nia', ?, 'self', 'hiyorizaka:ramen-shop', '[]', 1500, 200, 1700, 'pending', ?, ?)",
        )
        .run(niaId, niaId, ts + 1800_000, ts);
      rawDb
        .prepare("INSERT INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at) VALUES ('takeout_order', 'tko-dg-1', 'city_personal', 'self', ?, ?)")
        .run(purseOf(niaId), ts);
      expect(runDryFail(fileMig)).toMatch(/未决个人资金模式外卖单/);
      rawDb.exec("DELETE FROM funding_bindings WHERE entity_kind = 'takeout_order' AND entity_id = 'tko-dg-1'; DELETE FROM takeout_orders WHERE takeout_id = 'tko-dg-1';");

      // 3c) 未结清室友金库存款
      rawDb
        .prepare("INSERT INTO bank_deposits(resident_id, kind, principal_yen, eligible_yen, opened_at, status) VALUES (?, 'safe', 1000, 0, ?, 'open')")
        .run(niaId, ts);
      expect(runDryFail(fileMig)).toMatch(/未结清的室友金库存款/);
      rawDb.exec('DELETE FROM bank_deposits');

      // 3d) 未还清室友周转贷（v24 已建表，降级回 v23 保留历史表）
      rawDb
        .prepare("INSERT INTO bank_loans(resident_id, principal_yen, fee_yen, opened_at, due_at, repaid_yen, status) VALUES (?, 1000, 20, ?, ?, 0, 'open')")
        .run(niaId, ts, ts + 14 * 24 * HOUR);
      expect(runDryFail(fileMig)).toMatch(/未还清的室友周转贷/);
      rawDb.exec('DELETE FROM bank_loans');

      // 3e) 未结清室友悬赏托管（v24 已建表，降级回 v23 保留历史表）
      rawDb
        .prepare("INSERT INTO escrow_bounties(poster, title, reward_yen, place_id, status, claimer, created_at, expires_at) VALUES (?, '门禁测试', 500, NULL, 'open', NULL, ?, ?)")
        .run(niaId, ts, ts + 72 * HOUR);
      expect(runDryFail(fileMig)).toMatch(/未结清的室友悬赏托管/);
      rawDb.exec('DELETE FROM escrow_bounties');
    } finally {
      rawDb.close();
    }

    // 4) 所有已迁户完成成对回迁、仅剩历史数据时，--to 22 放行并保留全部资金/凭证表，重升 v24 无损且对账通过
    const dry = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', fileMig, '--to', '22', '--dry-run'], { encoding: 'utf8' }).trim(),
    );
    expect(dry).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 23,
      to_version: 22,
      migrated_house_members: 0,
      rolled_back_house_members: 1,
    });

    const out = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', fileMig, '--to', '22'], { encoding: 'utf8' }).trim(),
    );
    expect(out).toMatchObject({
      ok: true,
      from_version: 23,
      to_version: 22,
      funding_tables_preserved: true,
      migrated_house_members: 0,
      rolled_back_house_members: 1,
    });

    // 重升 v24：历史迁移/回迁凭证、零花钱回执与住家个人交易回执全部完整留存，对账通过
    const cRe = createCity({
      dbPath: fileMig,
      fetchWeather: null,
      house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      finance: { enabled: true, houseEnabled: true },
    });
    cRe.startSync();
    cleanups.push(() => cRe.close());
    expect(cRe.db.userVersion()).toBe(36);
    expect(isHouseWalletMigrated(cRe, 'nia')).toBe(false);
    expect(describeHouseWallet(cRe, 'nia').migration_status).toBe('rolled_back');
    expect(getMigrationVoucher(cRe, 'wallet-migration:e1:nia').amount_yen).toBe(10_000);
    expect(getMigrationVoucher(cRe, 'wallet-migration-rollback:e1:nia').amount_yen).toBe(11_500);
    expect(getHouseAllowance(cRe, 'allowance:2026-12:nia').amount_yen).toBe(2_000);
    expect(getHousePersonalTx(cRe, 'house-dg-chg-1').amount_yen).toBe(500);
    expect(runReconcile(cRe, 'v23_after_reupgrade').ok).toBe(true);
  });
});
