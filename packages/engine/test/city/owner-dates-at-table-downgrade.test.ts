/**
 * V2.0f Schema v11 ↔ v12 升级、--to 11 无损降级（含零元与非零混合结账、未结餐费解锁）与旧版对账/重升闭环测试：
 *  1. 建立真实 v11 库并产生 1 笔已结算 course 与 1 笔已结算 menu 邀约；
 *  2. 升级至 v12 并产生混合场景：
 *     - 1 笔已结算多轮非零 at_table 邀约；
 *     - 1 笔已结算 ¥0 at_table 邀约（零点菜，零元账本凭证 + house_inbox 零元回执）；
 *     - 1 笔未结算 kept at_table 邀约（含已点菜并已保留餐费在 accounts.held，双方在包间）；
 *     - 1 笔未结算 held at_table 邀约（零点菜）；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 11：
 *     - 作废未结算 at_table 邀约、按本单解锁 accounts.held、清出主人与室友、写 house_inbox owner_date_void；
 *     - 非零已结算 at_table 投影为 v11 兼容 menu 行；
 *     - ¥0 已结算 at_table 不伪造非零金额，无损归档至 meta['owner_dates_v12_zero_settled_archive']，
 *       零元账本凭证保留原 transaction_id/cause_key/label 并标记 kind='owner_date_settle_zero_v12'，house_inbox 回执原样保留；
 *  4. 校验未改动 v11 不变量 + 以真实 v11 引擎（截取前 11 版迁移的 CityService）打开降级库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账净和为 0，accounts.held 归零；
 *     - getOwnerReservation 可无损查回 ¥0 已结算邀约，createOwnerReservation 保持 request_id 幂等与冲突拦截；
 *     - 即使打开 atTable 开关也因 schema 门控自动降级为 false（拒绝 mode='at_table'），course / menu 正常可用；
 *  5. 再次升级回 v12：¥0 已结算邀约自动无损还原至 reservations、账本凭证恢复 kind='owner_date_settle'、
 *     归档键清理干净、对账全绿，并再跑一次 --to 11 → v12 验证多次升降级幂等；
 *  6. 篡改/损坏防护：零元凭证缺失或含非零分录时 --to 11 门禁拦截；v11 侧孤儿零元凭证被 runReconcile() 检出。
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
  getOwnerReservation,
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

describe('V2.0f 真实 v11 ↔ v12 升级、--to 11 回退（含零元与非零混合结账）与旧版对账/重升闭环', () => {
  it('v11 升 v12 → 混合零元与非零结账及未结算持仓 → --to 11 无损兼容降级与解锁 → 旧版对账全绿 → 重升 v12 无损还原', () => {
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

    // 2. 升级到 v12 并产生混合数据：非零已结算 at_table、¥0 已结算 at_table、未结算 kept at_table（含餐费保留）、未结算 held at_table
    activeSchemaVersion = 12;
    const t12 = makeCity({
      dbPath: file,
      seed: 'v12-up',
      at: jst('2026-11-18', 17, 50),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    expect(t12.c.db.userVersion()).toBe(12);
    expect(isOwnerDatesAtTableEnabled(t12.c)).toBe(true);

    // 2a. 已结算非零 at_table（2 轮加点，含主人与室友各一轮）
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

    // 2b. 已结算 ¥0 at_table（零点菜，不扣款但留零元结账凭证与 house_inbox 回执）
    const zeroCreatePayload = {
      request_id: 'dg11-at-zero-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'at_table' as const,
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
      owner_date_id: 'od-dg11-at-zero',
    };
    const atZero = createOwnerReservation(t12.c, zeroCreatePayload);
    confirmOwnerReservation(t12.c, atZero.reservation_id);
    t12.c.commit(() => {
      t12.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', atZero.room_place_id, t12.residentOf('claire'));
    });
    arriveOwnerReservation(t12.c, atZero.reservation_id);
    const settledZeroBefore = finishOwnerReservation(t12.c, atZero.reservation_id);
    expect(settledZeroBefore.status).toBe('settled');
    expect(settledZeroBefore.total_yen).toBe(0);
    expect(settledZeroBefore.per_head_yen).toBe(0);
    expect(settledZeroBefore.settled_total_yen).toBe(0);

    // 2c. 未结算 kept at_table（含 1 笔已点菜，餐费保留在 accounts.held，双方在包间内）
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
    expect(getOwnerWallet(t12.c, owner.owner_id).held_yen).toBe(dish0.priceYen);

    // 2d. 未结算 held at_table（零点菜）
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

    // 3. --dry-run 预检与正式 --to 11 回退（含零元与非零混合结账，不得拒退，也不得伪造非零金额）
    const dryRaw = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(JSON.parse(dryRaw.trim())).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 12,
      to_version: 11,
      at_table_reservations_total: 4,
      at_table_reservations_unfinished: 2,
      at_table_reservations_settled: 2,
      at_table_reservations_zero_settled: 1,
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
      released_held_yen: dish0.priceYen,
      archived_zero_settled_reservations: 1,
      evicted_owners: 1,
      evacuated_residents: 1,
      inbox_voids_written: 2,
    });
    expect(existsSync(out.backup)).toBe(true);

    // 校验降级后 SQLite 库结构与未改动 v11 不变量：
    const checkDb = new DatabaseSync(file, { readOnly: true });
    expect(checkDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    expect(checkDb.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(checkDb.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(
      checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'reservation_orders'").get(),
    ).toEqual({ n: 0 });
    // 主人未结算餐费保留已按本单解锁归零
    expect(
      checkDb.prepare('SELECT held FROM accounts WHERE account_id = ?').get(`acct:${owner.owner_id}`),
    ).toEqual({ held: 0 });
    // 未结算 at_table 已按现行作废流程置 cancelled 并撤出人员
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

    // ¥0 已结算邀约不伪造非零行进 reservations，而是无损归档至 meta + 在 owner_requests 保留旧版可识别请求占位 + 保留零元账本凭证与 house_inbox 回执
    expect(checkDb.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(atZero.reservation_id)).toBeUndefined();
    const zeroReqPlaceholder = checkDb
      .prepare('SELECT request_id, op, payload_hash FROM owner_requests WHERE request_id = ?')
      .get('dg11-at-zero-01') as { request_id: string; op: string; payload_hash: string } | undefined;
    expect(zeroReqPlaceholder).toMatchObject({
      request_id: 'dg11-at-zero-01',
      op: 'owner_reservation_zero_v12',
    });
    const archiveRaw = checkDb
      .prepare("SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'")
      .get() as { value: string } | undefined;
    expect(archiveRaw).toBeTruthy();
    const archivedRows = JSON.parse(archiveRaw!.value);
    expect(archivedRows).toHaveLength(1);
    expect(archivedRows[0]).toMatchObject({
      reservation_id: atZero.reservation_id,
      owner_date_id: 'od-dg11-at-zero',
      mode: 'at_table',
      status: 'settled',
      total_yen: 0,
      per_head_yen: 0,
      settled_total_yen: 0,
    });
    const zeroTxV11 = checkDb
      .prepare('SELECT transaction_id, kind, label FROM ledger_transactions WHERE cause_key = ?')
      .get(`owner_date:${atZero.reservation_id}:settle`) as { transaction_id: number; kind: string; label: string } | undefined;
    expect(zeroTxV11?.kind).toBe('owner_date_settle_zero_v12');
    expect(zeroTxV11?.label).toContain('mode=at_table');
    expect(
      checkDb.prepare('SELECT count(*) AS n FROM ledger_entries WHERE transaction_id = ?').get(zeroTxV11!.transaction_id),
    ).toEqual({ n: 0 });
    const zeroInboxV11 = checkDb
      .prepare("SELECT payload FROM house_inbox WHERE kind = 'owner_date_settled'")
      .all()
      .map((r: any) => JSON.parse(String(r.payload)))
      .find((p: any) => p.reservation_id === atZero.reservation_id);
    expect(zeroInboxV11).toMatchObject({
      reservation_id: atZero.reservation_id,
      owner_date_id: 'od-dg11-at-zero',
      mode: 'at_table',
      total_yen: 0,
      per_head_yen: 0,
      dish_list: [],
    });
    // 未改动 v11 核对语义：reservations 全满足 total_yen > 0 且所有 kind='owner_date_settle' 与 reservations.settled 一一对应
    const v11SettleCauses = checkDb
      .prepare("SELECT cause_key FROM ledger_transactions WHERE kind = 'owner_date_settle' ORDER BY cause_key")
      .all()
      .map((r: any) => String(r.cause_key));
    const v11SettledResvCauses = checkDb
      .prepare("SELECT 'owner_date:' || reservation_id || ':settle' AS cause_key FROM reservations WHERE status = 'settled' ORDER BY cause_key")
      .all()
      .map((r: any) => String(r.cause_key));
    expect(v11SettleCauses).toEqual(v11SettledResvCauses);
    checkDb.close();

    // 4. 真实 v11 引擎打开降级后的库：对账全绿（含零元凭证校验）、可查询零元预约与 request_id 幂等、schema 门控禁用 atTable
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
    const expectedSettledTotal = 18_000 + menuTotal + atSettledTotal;
    expect(recV11.owner_dates).toMatchObject({
      settled_dates: 4, // course + menu + 非零 at_table + ¥0 at_table
      settled_yen: expectedSettledTotal,
      owner_balance_yen: 200_000 - expectedSettledTotal,
    });
    expect(getOwnerWallet(t11After.c, owner.owner_id)).toMatchObject({
      balance_yen: 200_000 - expectedSettledTotal,
      held_yen: 0,
      available_yen: 200_000 - expectedSettledTotal,
    });

    // v11 回退构建可无损查询 ¥0 已结算预约详情，并保持 request_id 幂等与冲突校验
    const zeroDetailInV11 = getOwnerReservation(t11After.c, atZero.reservation_id);
    expect(zeroDetailInV11).toMatchObject({
      reservation_id: atZero.reservation_id,
      owner_date_id: 'od-dg11-at-zero',
      mode: 'at_table',
      status: 'settled',
      total_yen: 0,
      per_head_yen: 0,
      settled_total_yen: 0,
      orders: [],
      dish_list: [],
    });
    const zeroReplayInV11 = createOwnerReservation(t11After.c, zeroCreatePayload);
    expect(zeroReplayInV11.replayed).toBe(true);
    expect(zeroReplayInV11.reservation_id).toBe(atZero.reservation_id);
    rejects(
      () =>
        createOwnerReservation(t11After.c, {
          ...zeroCreatePayload,
          place_id: SEIRYO,
        }),
      'CONFLICT',
      'request_conflict',
    );

    // schema v11 门控拒绝新发起 at_table，course/menu 正常可用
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

    // 5. 重升回 v12：¥0 已结算邀约自动还原到 reservations、账本凭证恢复 kind='owner_date_settle'、归档键清理、对账全绿
    activeSchemaVersion = 12;
    const t12Re = makeCity({
      dbPath: file,
      seed: 'v12-re',
      at: jst('2026-11-18', 18, 10),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    expect(t12Re.c.db.userVersion()).toBe(12);
    expect(t12Re.c.db.getMeta('owner_dates_v12_zero_settled_archive')).toBeUndefined();
    expect(
      t12Re.c.db.scalar("SELECT COUNT(*) FROM owner_requests WHERE op = 'owner_reservation_zero_v12'"),
    ).toBe(0);
    const restoredRow = t12Re.c.db.get<{ mode: string; status: string; total_yen: number; per_head_yen: number; settled_total_yen: number }>(
      'SELECT mode, status, total_yen, per_head_yen, settled_total_yen FROM reservations WHERE reservation_id = ?',
      atZero.reservation_id,
    );
    expect(restoredRow).toEqual({
      mode: 'at_table',
      status: 'settled',
      total_yen: 0,
      per_head_yen: 0,
      settled_total_yen: 0,
    });
    const restoredTx = t12Re.c.db.get<{ kind: string; label: string }>(
      'SELECT kind, label FROM ledger_transactions WHERE cause_key = ?',
      `owner_date:${atZero.reservation_id}:settle`,
    );
    expect(restoredTx?.kind).toBe('owner_date_settle');
    expect(restoredTx?.label).toContain('mode=at_table');

    const zeroDetailRestored = getOwnerReservation(t12Re.c, atZero.reservation_id);
    expect(zeroDetailRestored).toMatchObject({
      reservation_id: atZero.reservation_id,
      owner_date_id: 'od-dg11-at-zero',
      mode: 'at_table',
      status: 'settled',
      total_yen: 0,
      per_head_yen: 0,
      settled_total_yen: 0,
      orders: [],
      dish_list: [],
    });
    const recV12 = runReconcile(t12Re.c, 'v12-reupgrade');
    expect(recV12.ok).toBe(true);
    expect(recV12.findings).toEqual([]);
    expect(recV12.owner_dates).toMatchObject({
      settled_dates: 4,
      settled_yen: expectedSettledTotal,
    });
    t12Re.c.close();

    // 6. 二次降级与重升幂等验证
    const out2 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    );
    expect(out2).toMatchObject({ ok: true, from_version: 12, to_version: 11, archived_zero_settled_reservations: 1 });

    activeSchemaVersion = 12;
    const t12Re2 = makeCity({ dbPath: file, seed: 'v12-re-2', at: jst('2026-11-18', 18, 12), ownerDates: { enabled: true } });
    expect(runReconcile(t12Re2.c, 'v12-reupgrade-2').ok).toBe(true);
    t12Re2.c.close();

    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(ro.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    ro.close();
  });

  it('零元凭证损坏拦截：--to 11 门禁拒绝缺失零元账本凭证的库，v11 对账检出孤儿零元凭证', () => {
    const dir = makeTmpDir('owner-at-table-dg11-zero-guard-');
    const file = join(dir, 'city.db');
    activeSchemaVersion = 12;
    const t = makeCity({
      dbPath: file,
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const owner = createOwnerPrincipal(t.c, {
      request_id: 'dg11-zg-prin',
      display_name: '凭证校验人',
      resident_ids: ['nia'],
    });
    topupOwnerWallet(t.c, { request_id: 'dg11-zg-top', owner_id: owner.owner_id, amount: 10_000 });
    const resv = createOwnerReservation(t.c, {
      request_id: 'dg11-zg-resv',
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

    // 1. 正常降级成功，然后人工在 v11 库删掉归档键制造孤儿零元凭证，v11 对账必须报 owner_date_orphan_ledger
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { stdio: 'pipe' });
    const tamperDb = new DatabaseSync(file);
    const savedArchive = (tamperDb.prepare("SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'").get() as any).value;
    tamperDb.prepare("DELETE FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'").run();
    tamperDb.close();

    activeSchemaVersion = 11;
    const tV11Bad = makeCity({ dbPath: file, at: jst('2026-11-18', 18, 5), ownerDates: { enabled: true } });
    const badRec = runReconcile(tV11Bad.c, 'v11-orphan-zero-voucher');
    expect(badRec.ok).toBe(false);
    expect(badRec.findings.some((f) => f.code === 'owner_date_orphan_ledger')).toBe(true);
    // 恢复归档后重升 v12，再删除零元账本头验证 --to 11 门禁拦截损坏库
    tV11Bad.c.commit(() => {
      tV11Bad.c.db.setMeta('owner_dates_v12_zero_settled_archive', savedArchive);
    });
    tV11Bad.c.close();

    activeSchemaVersion = 12;
    const tV12 = makeCity({ dbPath: file, at: jst('2026-11-18', 18, 6), ownerDates: { enabled: true } });
    tV12.c.commit(() => {
      tV12.c.db.run('DELETE FROM ledger_transactions WHERE cause_key = ?', `owner_date:${resv.reservation_id}:settle`);
    });
    tV12.c.close();

    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11', '--dry-run'], { stdio: 'pipe' }),
    ).toThrow(/凭证|不一致/);
  });

  it('重升 v12 严禁静默丢弃归档：request_id 冲突、凭证缺失或孤儿凭证均整笔回滚并保留归档与 v11 状态', () => {
    const setupDowngradedZeroDb = (prefix: string) => {
      const dir = makeTmpDir(prefix);
      const file = join(dir, 'city.db');
      activeSchemaVersion = 12;
      const t = makeCity({
        dbPath: file,
        at: jst('2026-11-18', 17, 30),
        ownerDates: { enabled: true, atTable: { enabled: true } } as any,
      });
      const owner = createOwnerPrincipal(t.c, {
        request_id: `${prefix}-prin`,
        display_name: '回滚冲突测试',
        resident_ids: ['nia'],
      });
      topupOwnerWallet(t.c, { request_id: `${prefix}-top`, owner_id: owner.owner_id, amount: 50_000 });
      const resv = createOwnerReservation(t.c, {
        request_id: `${prefix}-zero-req`,
        owner_id: owner.owner_id,
        resident_id: 'nia',
        place_id: MIZUNE,
        mode: 'at_table',
        start_at: jst('2026-11-18', 18, 0),
        hold_until: jst('2026-11-18', 17, 50),
        owner_date_id: `${prefix}-od-zero`,
      });
      confirmOwnerReservation(t.c, resv.reservation_id);
      t.c.commit(() => {
        t.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', resv.room_place_id, t.residentOf('nia'));
      });
      t.run(18 * MIN);
      arriveOwnerReservation(t.c, resv.reservation_id);
      finishOwnerReservation(t.c, resv.reservation_id);
      const niaResId = t.residentOf('nia');
      t.c.close();

      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { stdio: 'pipe' });
      return { file, ownerId: owner.owner_id, niaResId, resvId: resv.reservation_id, reqId: `${prefix}-zero-req` };
    };

    // 场景 1：人为移除占位并在 v11 插入碰撞同 request_id 的普通预约 → 重升 v12 必须失败回滚，绝不丢归档、不留孤儿凭证
    const s1 = setupDowngradedZeroDb('rb-conflict');
    const db1 = new DatabaseSync(s1.file);
    db1.prepare('DELETE FROM owner_requests WHERE request_id = ?').run(s1.reqId);
    db1
      .prepare(
        `INSERT INTO reservations(
          reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
          mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
          duration_minutes, start_at, end_at,
          owner_id, resident_id, caller_resident_id, owner_date_id,
          status, hold_until, cancel_by, cancel_reason, absent,
          owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
          created_at, updated_at
        ) VALUES ('resv_collide', ?, 'collidehash', ?, 2, ?, 'course', 'mizune_a', 9000, NULL, 18000, 9000, 120, ?, ?, ?, ?, 'nia', 'od-collide', 'held', ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        s1.reqId,
        MIZUNE,
        `${MIZUNE}:room-2`,
        jst('2026-11-19', 18, 0),
        jst('2026-11-19', 20, 0),
        s1.ownerId,
        s1.niaResId,
        jst('2026-11-19', 17, 30),
        jst('2026-11-18', 18, 5),
        jst('2026-11-18', 18, 5),
      );
    db1.close();

    activeSchemaVersion = 12;
    expect(() => makeCity({ dbPath: s1.file, at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } })).toThrow(
      /迁移到 v12 失败/,
    );
    const after1 = new DatabaseSync(s1.file, { readOnly: true });
    expect(after1.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    expect(after1.prepare("SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'").get()).toBeTruthy();
    expect(
      after1.prepare('SELECT kind FROM ledger_transactions WHERE cause_key = ?').get(`owner_date:${s1.resvId}:settle`),
    ).toEqual({ kind: 'owner_date_settle_zero_v12' });
    after1.close();

    // 场景 2：v11 侧零元账本凭证缺失 → 重升 v12 必须失败回滚并保留归档
    const s2 = setupDowngradedZeroDb('rb-novoucher');
    const db2 = new DatabaseSync(s2.file);
    db2.prepare('DELETE FROM ledger_transactions WHERE cause_key = ?').run(`owner_date:${s2.resvId}:settle`);
    db2.close();

    activeSchemaVersion = 12;
    expect(() => makeCity({ dbPath: s2.file, at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } })).toThrow(
      /迁移到 v12 失败/,
    );
    const after2 = new DatabaseSync(s2.file, { readOnly: true });
    expect(after2.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    expect(after2.prepare("SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'").get()).toBeTruthy();
    after2.close();

    // 场景 3：v11 侧存在孤儿 owner_date_settle_zero_v12 凭证 → 重升 v12 必须失败回滚并保留归档
    const s3 = setupDowngradedZeroDb('rb-orphan');
    const db3 = new DatabaseSync(s3.file);
    db3
      .prepare(
        "INSERT INTO ledger_transactions(cause_key, kind, label, visit_id, created_at) VALUES ('owner_date:resv_ghost:settle', 'owner_date_settle_zero_v12', '孤儿零元凭证', NULL, ?)",
      )
      .run(jst('2026-11-18', 18, 4));
    db3.close();

    activeSchemaVersion = 12;
    expect(() => makeCity({ dbPath: s3.file, at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } })).toThrow(
      /迁移到 v12 失败/,
    );
    const after3 = new DatabaseSync(s3.file, { readOnly: true });
    expect(after3.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    expect(after3.prepare("SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'").get()).toBeTruthy();
    expect(
      after3.prepare('SELECT kind FROM ledger_transactions WHERE cause_key = ?').get(`owner_date:${s3.resvId}:settle`),
    ).toEqual({ kind: 'owner_date_settle_zero_v12' });
    after3.close();
  });
});
