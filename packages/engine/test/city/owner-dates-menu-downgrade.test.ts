/**
 * V2.0e Schema v10 ↔ v11 升级、--to 10 降级与真实 v10 引擎回放验收测试：
 *  1. 建立真实 v10 库并产生一笔已结算套餐邀约；
 *  2. 升级至 v11 并产生已结算点菜邀约与未结算（kept / held）点菜邀约；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 10：作废未结算点菜邀约、疏散包间人员、写 house_inbox owner_date_void、
 *     保留已结算点菜邀约并折算为 v10 兼容行（course='menu', course_price_yen=total_yen/2）；
 *  4. 以真实 v10 引擎（截取前 10 版迁移的 CityService）打开降级后的库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账净和为 0；
 *     - 即使打开 menu 开关也因 schema 门控自动降级为 false（拒绝 mode='menu'），套餐模式可正常新订；
 *  5. 再次升级回 v11 无损衔接并对账全绿。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  arriveOwnerReservation,
  confirmOwnerReservation,
  createOwnerPrincipal,
  createOwnerReservation,
  finishOwnerReservation,
  getOwnerWallet,
  isOwnerDatesMenuEnabled,
  ledgerImbalance,
  place,
  runReconcile,
  topupOwnerWallet,
} from '../../src/city/index.js';
import { MIN, makeCity, rejects } from './helpers.js';

let activeSchemaVersion = 10;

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

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  activeSchemaVersion = 11;
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.0e 真实 v10 ↔ v11 升级、--to 10 回退与 v10 对账闭环', () => {
  it('v10 升 v11 → 点菜与套餐并行 → --to 10 回退 → 真实 v10 引擎启动对账全绿并兼容套餐订位 → 重升 v11 无损', () => {
    const dir = makeTmpDir('owner-menu-real-v10-');
    const file = join(dir, 'city.db');

    // 1. 真实 v10 库：建立主人并完成一笔套餐邀约（¥18,000）
    activeSchemaVersion = 10;
    const t10 = makeCity({ dbPath: file, seed: 'v10-init', at: jst('2026-11-18', 17, 30), ownerDates: { enabled: true } });
    expect(t10.c.db.userVersion()).toBe(10);
    expect(isOwnerDatesMenuEnabled(t10.c)).toBe(false);

    const owner = createOwnerPrincipal(t10.c, {
      request_id: 'real-v10-prin-01',
      display_name: '回退校验人',
      resident_ids: ['nia', 'claire'],
    });
    topupOwnerWallet(t10.c, { request_id: 'real-v10-top-01', owner_id: owner.owner_id, amount: 120_000 });
    const cResv = createOwnerReservation(t10.c, {
      request_id: 'real-v10-course-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    confirmOwnerReservation(t10.c, cResv.reservation_id);
    t10.c.commit(() => {
      t10.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', cResv.room_place_id, t10.residentOf('nia'));
    });
    t10.run(18 * MIN);
    arriveOwnerReservation(t10.c, cResv.reservation_id);
    finishOwnerReservation(t10.c, cResv.reservation_id);
    expect(runReconcile(t10.c, 'baseline_v10').ok).toBe(true);
    t10.c.close();

    // 2. 升级到 v11 并完成一笔已结算 menu 邀约 + 一笔未结算 kept menu 邀约
    activeSchemaVersion = 11;
    const t11 = makeCity({
      dbPath: file,
      seed: 'v11-up',
      at: jst('2026-11-18', 17, 50),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    expect(t11.c.db.userVersion()).toBe(11);
    expect(isOwnerDatesMenuEnabled(t11.c)).toBe(true);

    const dish0 = place(MIZUNE)!.reservation!.menu[0]!;
    const dish1 = place(MIZUNE)!.reservation!.menu[1]!;
    const mSettled = createOwnerReservation(t11.c, {
      request_id: 'real-v11-menu-settled',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'menu',
      items: [
        { id: dish0.id, qty: 2 },
        { id: dish1.id, qty: 1 },
      ],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
    });
    confirmOwnerReservation(t11.c, mSettled.reservation_id);
    t11.c.commit(() => {
      t11.c.db.run(
        'UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?',
        mSettled.room_place_id,
        t11.residentOf('claire'),
      );
    });
    arriveOwnerReservation(t11.c, mSettled.reservation_id);
    finishOwnerReservation(t11.c, mSettled.reservation_id);

    const mKept = createOwnerReservation(t11.c, {
      request_id: 'real-v11-menu-kept',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish0.id, qty: 1 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
    });
    confirmOwnerReservation(t11.c, mKept.reservation_id);
    t11.c.commit(() => {
      t11.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', mKept.room_place_id, t11.residentOf('nia'));
    });
    arriveOwnerReservation(t11.c, mKept.reservation_id);

    const menuTotal = mSettled.total_yen!;
    expect(runReconcile(t11.c, 'v11_before_downgrade').ok).toBe(true);
    t11.c.close();

    // 3. 执行 --to 10 回退
    const outRaw = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(JSON.parse(outRaw.trim())).toMatchObject({
      ok: true,
      from_version: 11,
      to_version: 10,
      voided_menu_reservations: 1,
      evicted_owners: 1,
      evacuated_residents: 1,
      inbox_voids_written: 1,
    });

    // 4. 以真实 v10 引擎打开：对账全绿，schema 门控禁用 menu，套餐模式可正常发起
    activeSchemaVersion = 10;
    const t10After = makeCity({
      dbPath: file,
      seed: 'v10-after',
      at: jst('2026-11-18', 18, 5),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    expect(t10After.c.db.userVersion()).toBe(10);
    expect(isOwnerDatesMenuEnabled(t10After.c)).toBe(false);
    expect(ledgerImbalance(t10After.c)).toBe(0);
    const recV10 = runReconcile(t10After.c, 'v10_after_downgrade');
    expect(recV10.ok).toBe(true);
    expect(recV10.findings).toEqual([]);
    expect(getOwnerWallet(t10After.c, owner.owner_id).balance_yen).toBe(120_000 - 18_000 - menuTotal);

    rejects(
      () =>
        createOwnerReservation(t10After.c, {
          request_id: 'real-v10-after-menu-01',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: dish0.id, qty: 1 }],
          start_at: jst('2026-11-18', 19, 30),
          hold_until: jst('2026-11-18', 19, 0),
        }),
      'BAD_REQUEST',
      'menu_disabled',
    );
    const courseOnV10 = createOwnerReservation(t10After.c, {
      request_id: 'real-v10-after-course-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 19, 30),
      hold_until: jst('2026-11-18', 19, 0),
    });
    expect(courseOnV10.status).toBe('held');
    expect(courseOnV10.course).toBe('mizune_a');
    t10After.c.close();

    // 5. 重升回 v11 并对账
    activeSchemaVersion = 11;
    const t11Re = makeCity({ dbPath: file, seed: 'v11-re', at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } });
    expect(t11Re.c.db.userVersion()).toBe(11);
    const recV11 = runReconcile(t11Re.c, 'v11_reupgrade');
    expect(recV11.ok).toBe(true);
    expect(recV11.findings).toEqual([]);
    t11Re.c.close();

    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    ro.close();
  });
});
