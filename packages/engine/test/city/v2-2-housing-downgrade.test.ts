/**
 * V2.2 Schema v10 -> v9 退物降级与真实 v9 引擎回放验收测试：
 *  1. 模拟贴近线上的 v9 库（含室友、外来居民、已送达外卖、主人邀约与茶屋竞拍）自动升级至 v10；
 *  2. 开启住宅开关执行入住、搬家（产生 sys:housing 账本分录）、回家、储物箱与陈设位写入；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 9 退物删表：
 *     - 在城居民物品退随身（合并普通堆叠）；
 *     - 离城居民物品退个人储物柜，柜满溢出留对应车站待领（locker_deposits），绝不进 lost_found；
 *     - 保留 v8 house_inbox、v9 主人邀约表、茶屋竞拍 space 物品与 sys:housing 复式账本；
 *     - 校验无残留后删掉 v10 五表并回拨 PRAGMA user_version = 9；
 *  4. 以真实 v9 引擎（截取前 9 版迁移的 CityService）打开降级后的库：
 *     - 启动恢复与 runReconcile() 零报错全绿（含复式记账总和为 0 与 locker_deposits 一致性）；
 *     - 柜满离城居民 C 重新进城后可在云港站用 take_locker({ deposit_id }) 完整取回待领物品；
 *     - 再次升级回 v10 无损启动。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOUSING,
  accountBalance,
  addPlain,
  appendHouseInbox,
  cityCommand,
  createVenueAuction,
  enterCity,
  heldItems,
  leaveCity,
  ledgerImbalance,
  lockerItems,
  runReconcile,
  storeToLocker,
  type CityService,
} from '../../src/city/index.js';
import { HOUR, MIN, T0, makeCity } from './helpers.js';

let activeSchemaVersion = 9;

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

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

function insertSpaceItem(
  c: CityService,
  residentId: string,
  type: string,
  qty: number,
  opts: { instance?: boolean; displaySlot?: number } = {},
): string {
  const now = c.now();
  const itemId = c.id('it');
  const inst = opts.instance || opts.displaySlot !== undefined ? 1 : 0;
  c.commit(() => {
    c.db.run(
      "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?,?,?,?,?,NULL,NULL,NULL,NULL,NULL,'space',?,?)",
      itemId,
      residentId,
      type,
      inst === 1 ? 1 : qty,
      inst,
      now,
      now,
    );
    if (opts.displaySlot !== undefined) {
      c.db.run(
        'INSERT INTO home_displays(resident_id, slot, item_id, is_public, placed_at) VALUES (?,?,?,1,?)',
        residentId,
        opts.displaySlot,
        itemId,
        now,
      );
    }
  });
  return itemId;
}

afterEach(() => {
  activeSchemaVersion = 9;
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('V2.2 真实 v9 ↔ v10 升级、--to 9 退物降级与 v9 对账领取闭环', () => {
  it('v9 库升级至 v10 → 产生住处/搬家费/箱子陈设 → --to 9 退物删表 → 真实 v9 打开对账全绿并领回车站待领物品', () => {
    const dir = makeTmpDir('housing-v9-v10-v9-');
    const file = join(dir, 'city.db');

    // 1. 建立真实 v9 基线库（含既有居民、house_inbox、茶屋竞拍）
    activeSchemaVersion = 9;
    const t9 = makeCity({ dbPath: file, at: T0 });
    expect(t9.c.db.userVersion()).toBe(9);
    const a9 = t9.bot('常客甲', { entry: 'ryokogai:station', stay: true });
    const b9 = t9.bot('旅人乙', { entry: 'ryokogai:station', stay: false });
    const c9 = t9.bot('柜满丙', { entry: 'kumominato:station', stay: false });
    t9.c.commit(() => {
      addPlain(t9.c, a9.id, 'cookie', 2, null, 'acquired');
      addPlain(t9.c, c9.id, 'postcard', 2, null, 'acquired');
      storeToLocker(t9.c, c9.id, { type: 'postcard' }, 2, null);
      addPlain(t9.c, c9.id, 'notebook', 1, null, 'acquired');
      storeToLocker(t9.c, c9.id, { type: 'notebook' }, 1, null);
      appendHouseInbox(t9.c, 'takeout_delivered', { takeout_id: 'tko_legacy_1' }, T0);
    });
    const auction = createVenueAuction(
      t9.c,
      { itemType: 'paperback', itemName: '旧书拍品', reserveYen: 400, closesAt: T0 + 4 * HOUR },
      T0,
    );
    leaveCity(t9.c, b9.id);
    leaveCity(t9.c, c9.id);
    expect(runReconcile(t9.c, 'baseline_v9').ok).toBe(true);
    t9.c.close();

    // 2. 升级到 v10 并开开关：入住、搬家（¥3,000 进 sys:housing）、回家、放箱子和陈设
    activeSchemaVersion = 10;
    const t10 = makeCity({
      dbPath: file,
      at: T0 + 2 * MIN,
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
    });
    expect(t10.c.db.userVersion()).toBe(10);
    const pA = t10.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', a9.principalId);
    const pB = t10.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', b9.principalId);
    const pC = t10.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', c9.principalId);
    enterCity(t10.c, pA);
    enterCity(t10.c, pB);
    enterCity(t10.c, pC);

    cityCommand(t10.c, a9.id, 'req-a-in', { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    cityCommand(t10.c, b9.id, 'req-b-in', { type: 'move_in', home: 'ryokogai:home:tomoshibi-202' });
    cityCommand(t10.c, c9.id, 'req-c-in', { type: 'move_in', home: 'kumominato:home:shiomidai-401' });

    // A 走到南巷街口当面搬家到 203（产生 ¥3,000 搬家费进 sys:housing）再回家
    const tripHub = cityCommand(t10.c, a9.id, 'req-a-hub', { type: 'travel', to: 'ryokogai:south-alley' }) as any;
    t10.run(tripHub.trip.ends_at_ms - t10.clock.t);
    enterCity(t10.c, pA);
    cityCommand(t10.c, a9.id, 'req-a-mh', { type: 'move_home', home: 'ryokogai:home:tomoshibi-203' });
    expect(accountBalance(t10.c, HOUSING)).toBe(3000);
    const tripHome = cityCommand(t10.c, a9.id, 'req-a-gh', { type: 'go_home' }) as any;
    t10.run(tripHome.trip.ends_at_ms - t10.clock.t);
    enterCity(t10.c, pA);

    insertSpaceItem(t10.c, a9.id, 'cookie', 3);
    const aDisp = insertSpaceItem(t10.c, a9.id, 'notebook', 1, { instance: true, displaySlot: 1 });
    insertSpaceItem(t10.c, b9.id, 'onigiri', 4);
    const bDisp = insertSpaceItem(t10.c, b9.id, 'umbrella', 1, { instance: true, displaySlot: 1 });
    const cOverflow = insertSpaceItem(t10.c, c9.id, 'umbrella', 1, { instance: true, displaySlot: 1 });

    leaveCity(t10.c, b9.id);
    leaveCity(t10.c, c9.id);
    expect(t10.c.mustResident(a9.id).in_city).toBe(1);
    expect(runReconcile(t10.c, 'v10_before_downgrade').ok).toBe(true);
    t10.c.close();

    // 3. 执行 --to 9 降级脚本（--max-locker-entries 2 使 B 入柜、C 溢出留云港站待领）
    const outRaw = execFileSync(
      process.execPath,
      [DOWNGRADE_SCRIPT, '--db', file, '--to', '9', '--max-locker-entries', '2'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const out = JSON.parse(outRaw.trim());
    expect(out).toMatchObject({
      ok: true,
      from_version: 10,
      to_version: 9,
      returned_to_held: 2,
      returned_to_locker: 2,
      parked_at_station: 1,
      house_inbox_preserved: true,
    });

    // 4. 用真实 v9 引擎打开降级后的库：对账零错误、余额恒平、C 在云港站领走待领物品
    activeSchemaVersion = 9;
    const t9After = makeCity({ dbPath: file, at: t10.clock.t + 5 * MIN });
    expect(t9After.c.db.userVersion()).toBe(9);
    expect(ledgerImbalance(t9After.c)).toBe(0);
    const recV9 = runReconcile(t9After.c, 'v9_after_downgrade');
    expect(recV9.ok).toBe(true);
    expect(recV9.findings).toEqual([]);

    // A 在城退随身（cookie 2+3=5，notebook 实例回到 held），位置已从私有住处疏散至棱光街站
    expect(t9After.c.mustResident(a9.id).place_id).toBe('ryokogai:station');
    expect(heldItems(t9After.c, a9.id).find((i) => i.type === 'cookie')?.quantity).toBe(5);
    expect(heldItems(t9After.c, a9.id).some((i) => i.item_id === aDisp)).toBe(true);

    // B 离城退个人储物柜
    expect(lockerItems(t9After.c, b9.id).find((i) => i.type === 'onigiri')?.quantity).toBe(4);
    expect(lockerItems(t9After.c, b9.id).some((i) => i.item_id === bDisp)).toBe(true);

    // C 回城到云港站凭 deposit_id 直接取回溢出待领物品
    const dep = t9After.c.db.get<any>(
      "SELECT deposit_id, place_id, status FROM locker_deposits WHERE item_id = ? AND status = 'active'",
      cOverflow,
    );
    expect(dep).toMatchObject({ place_id: 'kumominato:station', status: 'active' });
    enterCity(t9After.c, pC);
    const claimed = cityCommand(t9After.c, c9.id, 'req-c-claim', { type: 'take_locker', deposit_id: dep.deposit_id });
    expect(claimed).toMatchObject({
      ok: true,
      status: 'completed',
      retrieved: { item_id: cOverflow, deposit_id: dep.deposit_id },
    });
    expect(heldItems(t9After.c, c9.id).some((i) => i.item_id === cOverflow)).toBe(true);

    // 茶屋竞拍品与 house_inbox 完好
    expect(t9After.c.db.get<any>('SELECT state FROM items WHERE item_id = ?', auction.item_id)).toEqual({ state: 'space' });
    expect(t9After.c.db.scalar('SELECT COUNT(*) FROM house_inbox')).toBe(1);
    expect(runReconcile(t9After.c, 'v9_after_claim').ok).toBe(true);
    t9After.c.close();

    // 5. 再次升级回 v10 无损衔接
    activeSchemaVersion = 10;
    const t10Re = makeCity({ dbPath: file, at: t10.clock.t + 10 * MIN });
    expect(t10Re.c.db.userVersion()).toBe(10);
    expect(runReconcile(t10Re.c, 'v10_reupgrade').ok).toBe(true);
    t10Re.c.close();

    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    ro.close();
  });
});
