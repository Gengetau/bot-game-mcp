/**
 * V2.0f Schema v11 ↔ v12 升级、--to 11 降级与真实 v11 引擎回放验收测试：
 *  1. 建立真实 v11 库并产生一笔已结算 course 与一笔已结算 menu 邀约；
 *  2. 升级至 v12 并产生：已结算多轮 at_table 邀约、未结算 kept at_table 邀约（含已点菜、双方在包间）、未结算 held at_table 邀约（零点菜）；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 11：作废未结算 at_table 邀约、清出主人与室友、写 house_inbox owner_date_void、
 *     删除 reservation_orders、将已结算 at_table 折写为 v11 兼容 menu 行、回拨 PRAGMA user_version = 11；
 *  4. 以真实 v11 引擎（截取前 11 版迁移的 CityService）打开降级后的库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账净和为 0；
 *     - 即使打开 atTable 开关也因 schema 门控自动降级为 false（拒绝 mode='at_table'），course / menu 正常可用；
 *  5. 再次升级回 v12 无损衔接并对账全绿；
 *  6. 门禁校验：存在 ¥0 已结算 at_table 邀约时拒绝降回 v11（v11 约束 total_yen > 0 无法对账）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  addOwnerReservationOrder,
  arriveOwnerReservation,
  confirmOwnerReservation,
  createOwnerPrincipal,
  createOwnerReservation,
  finishOwnerReservation,
  getOwnerWallet,
  isOwnerDatesAtTableEnabled,
  ledgerImbalance,
  place,
  runReconcile,
  topupOwnerWallet,
} from '../../src/city/index.js';
import { MIN, makeCity, rejects } from './helpers.js';

let activeSchemaVersion = 11;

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
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);
const MIZUNE = 'hiyorizaka:kappo-mizune';
const SEIRYO = 'ryokogai:seiryo';

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  activeSchemaVersion = 12;
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.0f 真实 v11 ↔ v12 升级、--to 11 回退与 v11 对账闭环', () => {
  it('v11 升 v12 → 三模式并行 → --to 11 作废未结算 at_table 并保留已结算 → 真实 v11 对账全绿 → 重升 v12 无损', () => {
    const dir = makeTmpDir('owner-at-table-dg11-');
    const file = join(dir, 'city.db');

    // 1. 真实 v11 库：建立主人，完成 1 笔 course（¥18,000）+ 1 笔 menu
    activeSchemaVersion = 11;
    const t11 = makeCity({
      dbPath: file,
      seed: 'v11-init',
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    expect(t11.c.db.userVersion()).toBe(11);
    expect(isOwnerDatesAtTableEnabled(t11.c)).toBe(false);

    const owner = createOwnerPrincipal(t11.c, {
      request_id: 'dg11-prin-01',
      display_name: '回退测试主人',
      resident_ids: ['nia', 'claire'],
    });
    topupOwnerWallet(t11.c, { request_id: 'dg11-top-01', owner_id: owner.owner_id, amount: 200_000 });

    const dish0 = place(MIZUNE)!.reservation!.menu[0]!;
    const dish1 = place(MIZUNE)!.reservation!.menu[1]!;

    const cResv = createOwnerReservation(t11.c, {
      request_id: 'dg11-course-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    confirmOwnerReservation(t11.c, cResv.reservation_id);
    t11.c.commit(() => {
      t11.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', cResv.room_place_id, t11.residentOf('nia'));
    });
    t11.run(18 * MIN);
    arriveOwnerReservation(t11.c, cResv.reservation_id);
    finishOwnerReservation(t11.c, cResv.reservation_id);

    const mResv = createOwnerReservation(t11.c, {
      request_id: 'dg11-menu-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish0.id, qty: 2 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
    });
    confirmOwnerReservation(t11.c, mResv.reservation_id);
    t11.c.commit(() => {
      t11.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', mResv.room_place_id, t11.residentOf('claire'));
    });
    arriveOwnerReservation(t11.c, mResv.reservation_id);
    finishOwnerReservation(t11.c, mResv.reservation_id);

    const menuTotal = mResv.total_yen!;
    expect(runReconcile(t11.c, 'baseline-v11').ok).toBe(true);
    t11.c.close();

    // 2. 升级到 v12 并产生：已结算多轮 at_table、未结算 kept at_table（含已点菜）、未结算 held at_table（零点菜）
    activeSchemaVersion = 12;
    const t12 = makeCity({
      dbPath: file,
      seed: 'v12-up',
      at: jst('2026-11-18', 17, 50),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    expect(t12.c.db.userVersion()).toBe(12);
    expect(isOwnerDatesAtTableEnabled(t12.c)).toBe(true);

    // 2a. 已结算 at_table（2 轮加点，含主人与室友各一轮）
    const atSettled = createOwnerReservation(t12.c, {
      request_id: 'dg11-at-settled-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
      owner_date_id: 'od-dg11-at-settled',
    });
    confirmOwnerReservation(t12.c, atSettled.reservation_id);
    t12.c.commit(() => {
      t12.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', atSettled.room_place_id, t12.residentOf('claire'));
    });
    arriveOwnerReservation(t12.c, atSettled.reservation_id);
    addOwnerReservationOrder(t12.c, atSettled.reservation_id, {
      request_id: 'dg11-at-ord-1',
      ordered_by: 'owner',
      items: [{ id: dish0.id, qty: 1 }],
    });
    addOwnerReservationOrder(t12.c, atSettled.reservation_id, {
      request_id: 'dg11-at-ord-2',
      ordered_by: 'resident',
      items: [{ id: dish1.id, qty: 2 }],
    });
    const settledAtDetail = finishOwnerReservation(t12.c, atSettled.reservation_id);
    const atSettledTotal = settledAtDetail.settled_total_yen!;
    expect(atSettledTotal).toBe(dish0.priceYen + dish1.priceYen * 2);

    // 2b. 未结算 kept at_table（含 1 笔已点菜，双方在包间内）
    const atKept = createOwnerReservation(t12.c, {
      request_id: 'dg11-at-kept-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
      owner_date_id: 'od-dg11-at-kept',
    });
    confirmOwnerReservation(t12.c, atKept.reservation_id);
    t12.c.commit(() => {
      t12.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', atKept.room_place_id, t12.residentOf('nia'));
    });
    arriveOwnerReservation(t12.c, atKept.reservation_id);
    addOwnerReservationOrder(t12.c, atKept.reservation_id, {
      request_id: 'dg11-at-kept-ord-1',
      ordered_by: 'owner',
      items: [{ id: dish0.id, qty: 1 }],
    });

    // 2c. 未结算 held at_table（零点菜）
    const atHeld = createOwnerReservation(t12.c, {
      request_id: 'dg11-at-held-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      mode: 'at_table',
      start_at: jst('2026-11-18', 19, 30),
      hold_until: jst('2026-11-18', 19, 0),
      owner_date_id: 'od-dg11-at-held',
    });

    const niaResId = t12.residentOf('nia');
    expect(runReconcile(t12.c, 'v12-before-dg11').ok).toBe(true);
    t12.c.close();

    // 3. --dry-run 预检与正式 --to 11 回退
    const dryRaw = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(JSON.parse(dryRaw.trim())).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 12,
      to_version: 11,
      at_table_reservations_total: 3,
      at_table_reservations_unfinished: 2,
      at_table_reservations_settled: 1,
    });

    const outRaw = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = JSON.parse(outRaw.trim());
    expect(out).toMatchObject({
      ok: true,
      from_version: 12,
      to_version: 11,
      voided_at_table_reservations: 2,
      evicted_owners: 1,
      evacuated_residents: 1,
      inbox_voids_written: 2,
    });
    expect(existsSync(out.backup)).toBe(true);

    // 校验降级后库结构：reservation_orders 已删，未结算均已作废，人员已撤出包间，house_inbox 收到 2 条 owner_date_void
    const checkDb = new DatabaseSync(file, { readOnly: true });
    expect(checkDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    expect(
      checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'reservation_orders'").get(),
    ).toEqual({ n: 0 });
    for (const id of [atKept.reservation_id, atHeld.reservation_id]) {
      expect(
        checkDb.prepare('SELECT status, cancel_by, cancel_reason FROM reservations WHERE reservation_id = ?').get(id),
      ).toEqual({ status: 'cancelled', cancel_by: 'system', cancel_reason: 'disabled' });
    }
    expect(checkDb.prepare('SELECT in_city, place_id FROM residents WHERE resident_id = ?').get(owner.owner_id)).toEqual({
      in_city: 0,
      place_id: null,
    });
    expect(checkDb.prepare('SELECT place_id FROM residents WHERE resident_id = ?').get(niaResId)).toEqual({
      place_id: MIZUNE,
    });
    const voidPayloads = checkDb
      .prepare("SELECT payload FROM house_inbox WHERE kind = 'owner_date_void'")
      .all()
      .map((r: any) => JSON.parse(String(r.payload)).owner_date_id)
      .sort();
    expect(voidPayloads).toEqual(['od-dg11-at-held', 'od-dg11-at-kept']);
    checkDb.close();

    // 4. 真实 v11 引擎打开降级后的库：对账全绿，schema 门控禁用 atTable，course/menu 可继续订位
    activeSchemaVersion = 11;
    const t11After = makeCity({
      dbPath: file,
      seed: 'v11-after',
      at: jst('2026-11-18', 18, 5),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    expect(t11After.c.db.userVersion()).toBe(11);
    expect(isOwnerDatesAtTableEnabled(t11After.c)).toBe(false);
    expect(ledgerImbalance(t11After.c)).toBe(0);
    const recV11 = runReconcile(t11After.c, 'v11-after-dg11');
    expect(recV11.ok).toBe(true);
    expect(recV11.findings).toEqual([]);
    expect(getOwnerWallet(t11After.c, owner.owner_id).balance_yen).toBe(200_000 - 18_000 - menuTotal - atSettledTotal);

    rejects(
      () =>
        createOwnerReservation(t11After.c, {
          request_id: 'dg11-v11-reject-at',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'at_table',
          start_at: jst('2026-11-18', 19, 30),
          hold_until: jst('2026-11-18', 19, 0),
        }),
      'BAD_REQUEST',
      'at_table_disabled',
    );
    const menuAfterV11 = createOwnerReservation(t11After.c, {
      request_id: 'dg11-v11-ok-menu',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish0.id, qty: 1 }],
      start_at: jst('2026-11-18', 19, 30),
      hold_until: jst('2026-11-18', 19, 0),
    });
    expect(menuAfterV11.mode).toBe('menu');
    t11After.c.close();

    // 5. 重升回 v12 并对账全绿
    activeSchemaVersion = 12;
    const t12Re = makeCity({ dbPath: file, seed: 'v12-re', at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } });
    expect(t12Re.c.db.userVersion()).toBe(12);
    const recV12 = runReconcile(t12Re.c, 'v12-reupgrade');
    expect(recV12.ok).toBe(true);
    expect(recV12.findings).toEqual([]);
    t12Re.c.close();

    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    ro.close();
  });

  it('--to 11 门禁拒绝存在 ¥0 已结算 at_table 邀约的库降级', () => {
    const dir = makeTmpDir('owner-at-table-dg11-zero-');
    const file = join(dir, 'city.db');
    activeSchemaVersion = 12;
    const t = makeCity({
      dbPath: file,
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const owner = createOwnerPrincipal(t.c, {
      request_id: 'dg11-zero-prin',
      display_name: '零点测试人',
      resident_ids: ['nia'],
    });
    topupOwnerWallet(t.c, { request_id: 'dg11-zero-top', owner_id: owner.owner_id, amount: 10_000 });
    const resv = createOwnerReservation(t.c, {
      request_id: 'dg11-zero-resv',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    confirmOwnerReservation(t.c, resv.reservation_id);
    t.c.commit(() => {
      t.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', resv.room_place_id, t.residentOf('nia'));
    });
    t.run(18 * MIN);
    arriveOwnerReservation(t.c, resv.reservation_id);
    finishOwnerReservation(t.c, resv.reservation_id);
    t.c.close();

    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11', '--dry-run'], { stdio: 'pipe' }),
    ).toThrow(/零元|¥0/);
  });
});
