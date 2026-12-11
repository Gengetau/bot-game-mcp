/**
 * V2.0c 回退闸门与真实 v7 读带历史外卖库对账回归测试：
 *  1. 终态（takeout_delivered / takeout_failed）已写入 house_inbox 但内核尚未持久消费时，--to 7 必须拒绝（含 dry-run 与带兼容标志）；
 *  2. 存在已送达外卖净额（如 ¥1,800，bridge:ai-house = -1800）时，默认 --to 7 必须阻止退回原版 v7（原版 v7 对账会报 bridge_balance_mismatch: expected=0, found=-1800）；
 *  3. 仅携带 --v7-takeout-ledger-compat（面向识别历史外卖净额的桥接回退版 v7）且确认 --kernel-inbox-seq >= last_inbox_seq 后放行降级，
 *     真实 v7 引擎（PRAGMA user_version = 7）启动并执行 runReconcile() 必须通过且后续日常访问对账保持零误差；
 *  4. 仅有超时退款单（净额为 0）时，内核消费完 takeout_failed 后默认 --to 7 放行，原版 v7 与桥接回退版 v7 对账均通过。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  BRIDGE,
  CITY_SCHEMA_VERSION,
  TAKEOUT_TIMEOUT_MS,
  accountBalance,
  appendHouseInbox,
  createTakeoutOrder,
  getTakeoutOrder,
  ledgerImbalance,
  readHouseInbox,
  runReconcile,
  type CityService,
} from '../../src/city/index.js';
import { COOKIE, KISSA, MIN, makeCity } from './helpers.js';

// 切换 schema 目标版本，使同一测试里先后用真实 v8 与真实 v7 CityService 打开同一数据库文件。
let activeSchemaVersion = 8;

vi.mock('../../src/city/db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/city/db.js')>();
  const { SqliteDb: RealSqliteDb } = await import('../../src/core/sqlite.js');
  return {
    ...actual,
    openCityDb: (path: string) =>
      new RealSqliteDb(path, {
        ...actual.CITY_SCHEMA,
        migrations: actual.CITY_SCHEMA.migrations.slice(0, activeSchemaVersion),
      }),
  };
});

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const RAMEN_SHOP = 'hiyorizaka:ramen-shop';
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

/**
 * 原版 v7（未识别 takeout_order / takeout_refund）计算 bridge:ai-house 期望余额的公式，
 * 与基线 v7 packages/engine/src/city/reconcile.ts::runReconcile() 一致。
 */
function stockV7ExpectedBridge(c: CityService): number {
  const visits = c.db.all<{ state: string; carry_yen: number; purse_final_yen: number | null }>(
    "SELECT state, carry_yen, purse_final_yen FROM visits WHERE state NOT IN ('prepared','aborted')",
  );
  let expected = 0;
  for (const v of visits) {
    const released = v.state === 'closed' || v.state === 'reconcile';
    expected += released ? Number(v.purse_final_yen ?? 0) - Number(v.carry_yen) : -Number(v.carry_yen);
  }
  expected += c.db.scalar(
    "SELECT COALESCE(SUM(e.delta), 0) FROM ledger_entries e JOIN ledger_transactions t ON t.transaction_id = e.transaction_id WHERE t.kind = 'order_refund' AND e.account_id = ?",
    BRIDGE,
  );
  return expected;
}

function runDowngradeJson(file: string, ...args: string[]): Record<string, unknown> {
  const out = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out.trim()) as Record<string, unknown>;
}

function runDowngradeExpectFail(file: string, ...args: string[]): string {
  try {
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e: any) {
    return `${String(e?.stderr ?? '')}\n${String(e?.stdout ?? '')}\n${String(e?.message ?? '')}`;
  }
  throw new Error(`预期降级脚本拒绝执行，但命令成功了：--to 7 ${args.join(' ')}`);
}

afterEach(() => {
  activeSchemaVersion = 8;
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.0c 回退闸门与真实 v7 历史外卖对账', () => {
  it('¥1,800 已送达单：终态未读禁退、默认禁退原版 v7，确认内核消费后退至桥接回退版 v7 对账全绿', () => {
    const dir = makeTmpDir('takeout-rollback-delivered-');
    const file = join(dir, 'city.db');

    // 1. 真实 v8 下单一笔 ¥1,800（1050 + 450 + 300 配送费）并送达，写 house_inbox seq=1
    activeSchemaVersion = 8;
    const t8 = makeCity({ dbPath: file, at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });
    expect(CITY_SCHEMA_VERSION).toBe(18);
    expect(t8.c.db.userVersion()).toBe(8);

    const order = createTakeoutOrder(t8.c, {
      request_id: 'tko-rb-delivered-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [
        { sku: 'takeout_ramen', qty: 1 },
        { sku: 'takeout_gyoza', qty: 1 },
      ],
    });
    expect(order.total_yen).toBe(1800);

    // 模拟关新单后送达
    t8.run(40 * MIN);
    expect(getTakeoutOrder(t8.c, order.takeout_id).status).toBe('delivered');
    const inbox = readHouseInbox(t8.c, 0, 50);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({ seq: 1, kind: 'takeout_delivered' });

    // v8 对账通过；同时记录原版 v7 公式在该库上会得到 expected=0 vs found=-1800
    const repV8 = runReconcile(t8.c, 'v8_pre_rollback');
    expect(repV8.ok).toBe(true);
    expect(repV8.findings).toEqual([]);
    expect(repV8.takeout).toMatchObject({ total_orders: 1, delivered: 1, net_yen: 1800 });
    expect(accountBalance(t8.c, BRIDGE)).toBe(-1800);
    expect(stockV7ExpectedBridge(t8.c)).toBe(0);
    t8.c.close();

    // 2. 引擎 pending 已清零，但终态刚进 house_inbox（seq=1）而内核尚未持久消费 -> 禁止回退
    expect(runDowngradeExpectFail(file)).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);
    expect(runDowngradeExpectFail(file, '--dry-run')).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);
    expect(runDowngradeExpectFail(file, '--kernel-inbox-seq', '0')).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);
    expect(runDowngradeExpectFail(file, '--kernel-inbox-seq', '0', '--v7-takeout-ledger-compat')).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);
    {
      const ro = new DatabaseSync(file, { readOnly: true });
      expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 8 });
      ro.close();
    }

    // 3. 内核已持久消费 seq=1，但目标为原版 v7（未传 --v7-takeout-ledger-compat）-> 因存在 ¥1,800 已送达净额必须阻止回退
    const blockedStock = runDowngradeExpectFail(file, '--kernel-inbox-seq', '1');
    expect(blockedStock).toMatch(/bridge_balance_mismatch|原版 v7|-1800/);
    expect(runDowngradeExpectFail(file, '--kernel-inbox-seq', '1', '--dry-run')).toMatch(/bridge_balance_mismatch|原版 v7|-1800/);
    {
      const ro = new DatabaseSync(file, { readOnly: true });
      expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 8 });
      ro.close();
    }

    // 4. 面向桥接回退版 v7（确认内核消费至 seq=1 且传 --v7-takeout-ledger-compat）-> 放行降回 v7
    const dry = runDowngradeJson(file, '--kernel-inbox-seq', '1', '--v7-takeout-ledger-compat', '--dry-run');
    expect(dry).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 8,
      to_version: 7,
      delivered_orders: 1,
      takeout_bridge_delta_yen: -1800,
      last_inbox_seq: 1,
      kernel_inbox_seq: 1,
      v7_takeout_ledger_compat: true,
    });

    const rolled = runDowngradeJson(file, '--kernel-inbox-seq', '1', '--v7-takeout-ledger-compat');
    expect(rolled).toMatchObject({
      ok: true,
      from_version: 8,
      to_version: 7,
      takeout_preserved: true,
      delivered_orders: 1,
      takeout_bridge_delta_yen: -1800,
      last_inbox_seq: 1,
      kernel_inbox_seq: 1,
      v7_takeout_ledger_compat: true,
    });

    // 5. 真实 v7 引擎（schema 固定在 v7，PRAGMA user_version === 7）打开带历史外卖数据的降级库并对账
    activeSchemaVersion = 7;
    const t7 = makeCity({ dbPath: file, at: order.eta_ms + 10 * MIN, params: { takeoutEnabled: false } });
    expect(t7.c.db.userVersion()).toBe(7);
    expect(t7.c.status).toBe('running');

    // 原版 v7 公式确实会不平（expected=0 vs found=-1800），印证步骤 3 默认阻止原版 v7 回退的必要性
    expect(stockV7ExpectedBridge(t7.c)).toBe(0);
    expect(accountBalance(t7.c, BRIDGE)).toBe(-1800);

    // 识别历史外卖净额的桥接回退版 v7 runReconcile() 必须通过
    const repV7 = runReconcile(t7.c, 'rollback_v7');
    expect(repV7.ok).toBe(true);
    expect(repV7.findings).toEqual([]);
    expect(repV7.takeout).toMatchObject({
      total_orders: 1,
      pending: 0,
      delivered: 1,
      failed: 0,
      charged_yen: 1800,
      refunded_yen: 0,
      net_yen: 1800,
    });
    expect(ledgerImbalance(t7.c)).toBe(0);

    // 在降级后的真实 v7 引擎上继续跑一次正常出门访问（花 ¥480 买咖啡）并关单，每日对账仍保持零误差
    const k = t7.kernel('nia');
    k.depart({ yen: 3000, to: KISSA, items: [COOKIE] });
    t7.run(31 * MIN);
    k.act({ type: 'buy', sku: 'coffee' });
    k.act({ type: 'go_home' });
    t7.run(31 * MIN);
    k.release();

    const repV7AfterVisit = runReconcile(t7.c, 'daily');
    expect(repV7AfterVisit.ok).toBe(true);
    expect(repV7AfterVisit.findings).toEqual([]);
    expect(ledgerImbalance(t7.c)).toBe(0);
    t7.c.close();

    // 6. 再次升回 v8：保留历史外卖与 v7 期间的新访问，house_inbox.seq 从 2 单调延续
    activeSchemaVersion = 8;
    const t8Again = makeCity({ dbPath: file, at: t7.clock.t + 5 * MIN, params: { takeoutEnabled: true } });
    expect(t8Again.c.db.userVersion()).toBe(8);
    expect(getTakeoutOrder(t8Again.c, order.takeout_id).status).toBe('delivered');
    t8Again.c.commit(() => appendHouseInbox(t8Again.c, 'takeout_delivered', { takeout_id: 'tko_after_reup' }, t8Again.clock.t));
    expect(readHouseInbox(t8Again.c, 0, 50).items.map((i) => i.seq)).toEqual([1, 2]);
    const repReup = runReconcile(t8Again.c, 'daily');
    expect(repReup.ok).toBe(true);
    expect(repReup.findings).toEqual([]);
    t8Again.c.close();
  });

  it('¥1,800 超时退款单（净额 0）：takeout_failed 未被内核消费时禁止回退；确认消费后允许直接退回原版 v7 且双边对账均平', () => {
    const dir = makeTmpDir('takeout-rollback-refunded-');
    const file = join(dir, 'city.db');

    // 1. 真实 v8 下单 ¥1,800 后停机超过 90 分钟 -> 重启恢复触发超时退款并写 house_inbox seq=1 (takeout_failed)
    activeSchemaVersion = 8;
    const t0 = jst('2026-11-17', 12, 0);
    const t8 = makeCity({ dbPath: file, at: t0, params: { takeoutEnabled: true } });
    const order = createTakeoutOrder(t8.c, {
      request_id: 'tko-rb-refunded-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [
        { sku: 'takeout_ramen', qty: 1 },
        { sku: 'takeout_gyoza', qty: 1 },
      ],
    });
    expect(order.total_yen).toBe(1800);
    t8.c.close();

    const t8Recover = makeCity({ dbPath: file, at: t0 + TAKEOUT_TIMEOUT_MS + 5 * MIN, params: { takeoutEnabled: false } });
    expect(getTakeoutOrder(t8Recover.c, order.takeout_id).status).toBe('failed');
    expect(readHouseInbox(t8Recover.c, 0, 50).items).toMatchObject([{ seq: 1, kind: 'takeout_failed' }]);
    expect(accountBalance(t8Recover.c, BRIDGE)).toBe(0);
    t8Recover.c.close();

    // 2. takeout_failed 终态已进 house_inbox，但内核尚未持久消费（钱包预留未解冻）-> 禁止回退
    expect(runDowngradeExpectFail(file)).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);
    expect(runDowngradeExpectFail(file, '--kernel-inbox-seq', '0')).toMatch(/house_inbox|kernel-inbox-seq|seq=1/);

    // 3. 确认内核已持久消费 seq=1 后：由于已全额冲账（净额 0），无需 --v7-takeout-ledger-compat 即可退回原版 v7
    const rolled = runDowngradeJson(file, '--kernel-inbox-seq', '1');
    expect(rolled).toMatchObject({
      ok: true,
      from_version: 8,
      to_version: 7,
      takeout_preserved: true,
      delivered_orders: 0,
      takeout_bridge_delta_yen: 0,
      last_inbox_seq: 1,
      kernel_inbox_seq: 1,
    });

    // 4. 真实 v7 打开并对账：原版 v7 公式与桥接回退版 v7 runReconcile() 均平
    activeSchemaVersion = 7;
    const t7 = makeCity({ dbPath: file, at: t0 + TAKEOUT_TIMEOUT_MS + 10 * MIN, params: { takeoutEnabled: false } });
    expect(t7.c.db.userVersion()).toBe(7);
    expect(stockV7ExpectedBridge(t7.c)).toBe(0);
    expect(accountBalance(t7.c, BRIDGE)).toBe(0);

    const repV7 = runReconcile(t7.c, 'rollback_v7_stock');
    expect(repV7.ok).toBe(true);
    expect(repV7.findings).toEqual([]);
    expect(repV7.takeout).toMatchObject({
      total_orders: 1,
      pending: 0,
      delivered: 0,
      failed: 1,
      charged_yen: 1800,
      refunded_yen: 1800,
      net_yen: 0,
    });
    expect(ledgerImbalance(t7.c)).toBe(0);
    t7.c.close();
  });
});
