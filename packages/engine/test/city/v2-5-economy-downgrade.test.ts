/**
 * 晴空都 V2.5 · Schema v32 ↔ v33 升降级与 scripts/city-schema-downgrade.mjs --to 32 演练测试。
 *
 * 覆盖：
 *  1. 真实 v32 库启动 → 升级至 v33（5 张新表创建、不新增 items.state 枚举值）；
 *  2. 写入全量 v33 运行态数据：未结寄售（有房退住处箱、在城无房退随身、离线满柜退车站待领不进 lost_found、expired_pending_pickup）、
 *     待处理当面交易报价、进行中制作活动、委托板交付、visit_ledger_links、停留在陶艺工坊/画廊副馆的居民；
 *  3. 存在前往陶艺工坊/画廊副馆的在途行程时，--to 32 --dry-run 必须拒绝；
 *  4. 行程到站后 --to 32 --dry-run 与正式 --to 32 执行成功，预降级备份仍为 v33，降级库 user_version=32、v33 五表已删、
 *     全部寄售物品安全退回（零 lost_found）、报价取消、制作中断、定时作业清理、新地点停留居民疏散至片区车站；
 *  5. 真实 v32 引擎重开降级库对账全绿，再重升 v33 无损运行。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';

let activeSchemaVersion = 33;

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

import {
  CITY_SCHEMA_VERSION,
  POTTERY_QUARTER,
  RYOKOBOU_GALLERY,
  addPlain,
  cityCommand,
  dailyCommissionsForDate,
  heldItems,
  homeBoxItems,
  leaveCity,
  ledgerImbalance,
  runReconcile,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity } from './helpers.js';

const DAY = 24 * HOUR;

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const jst = (date: string, h: number, m = 0): number => localToUtc('Asia/Tokyo', date, h, m);

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  activeSchemaVersion = 33;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.5 Schema v32 ↔ v33 升降级与 --to 32 退物回放闭环', () => {
  it('v32 → v33 → 退物/取消/疏散降级至 v32 → 真实 v32 对账全绿 → 重升 v33', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    const dir = makeTmpDir('v25-economy-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-16', 11, 0);

    // 1. 建立真实 v32 库
    activeSchemaVersion = 32;
    const t32 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v32-base',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      inbox: { enabled: true },
      jobs: { enabled: true },
      craft: { enabled: true },
      consignment: { enabled: true },
      trade: { enabled: true },
    });
    expect(t32.c.db.userVersion()).toBe(32);
    expect(t32.c.economyV25SchemaReady).toBe(false);
    expect(t32.c.craftEffective).toBe(false);
    expect(t32.c.consignmentEffective).toBe(false);
    expect(t32.c.tradeEffective).toBe(false);

    const sellerHome = t32.bot('有房降级甲', { id: 'dg_home', entry: 'ryokogai:station', stay: true });
    const sellerHeld = t32.bot('在城降级乙', { id: 'dg_held', entry: 'ryokogai:station', stay: true });
    const sellerOfflineFull = t32.bot('离线满柜丙', { id: 'dg_full', entry: 'ryokogai:station', stay: true });
    sellerHome.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    expect(runReconcile(t32.c, 'v32_init').ok).toBe(true);
    t32.c.close();

    // 2. 升级到 v33 并产生完整 v33 业务数据
    activeSchemaVersion = 33;
    const t33 = makeCity({
      dbPath: file,
      at: t0 + 5 * MIN,
      seed: 'v33-live',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      inbox: { enabled: true },
      jobs: { enabled: true },
      craft: { enabled: true },
      consignment: { enabled: true },
      trade: { enabled: true },
      params: { transferLock24hEnabled: false },
    });
    expect(t33.c.db.userVersion()).toBe(33);
    expect(t33.c.economyV25SchemaReady).toBe(true);
    expect(t33.c.craftEffective).toBe(true);
    expect(t33.c.consignmentEffective).toBe(true);
    expect(t33.c.tradeEffective).toBe(true);

    // 移动至画廊副馆与陶艺工坊
    t33.c.commit(() => {
      t33.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id IN (?,?,?)', RYOKOBOU_GALLERY, sellerHome.id, sellerHeld.id, sellerOfflineFull.id);
      addPlain(t33.c, sellerHome.id, 'paperback', 2, null, 'acquired', 'test');
      addPlain(t33.c, sellerHeld.id, 'paperback', 2, null, 'acquired', 'test');
      addPlain(t33.c, sellerOfflineFull.id, 'paperback', 1, null, 'acquired', 'test');
      for (let i = 0; i < 30; i++) {
        t33.c.db.run(
          "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, state, created_at, updated_at) VALUES (?,?,?,1,1,NULL,'locker',?,?)",
          `it_dg_lk_${i}`,
          sellerOfflineFull.id,
          'notebook',
          t33.clock.t,
          t33.clock.t,
        );
      }
    });

    // 三人各上架 1 件寄售（且在城无房者身上还留有 1 本 paperback，验证降级合并堆叠不撞唯一索引）
    let dgSeq = 0;
    const act33 = (residentId: string, cmd: Record<string, unknown>) =>
      cityCommand(t33.c, residentId, `dg_cmd_${++dgSeq}`, cmd);
    act33(sellerHome.id, { type: 'consign', item: 'paperback', price_yen: 700 });
    act33(sellerHeld.id, { type: 'consign', item: 'paperback', price_yen: 720 });
    act33(sellerOfflineFull.id, { type: 'consign', item: 'paperback', price_yen: 740 });
    leaveCity(t33.c, sellerOfflineFull.id);

    // 交付 1 单委托
    const order0 = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY)[0]!;
    t33.c.commit(() => addPlain(t33.c, sellerHome.id, order0.itemType, order0.qty, null, 'acquired', 'test'));
    act33(sellerHome.id, { type: 'deliver_order', order_code: order0.orderCode });

    // 让一位居民在陶艺工坊发起进行中制作，另一位发起前往陶艺工坊的在途行程
    const potter = t33.bot('陶坊工匠', { id: 'dg_potter', entry: 'ryokogai:station', stay: true });
    const traveler = t33.bot('在途旅人', { id: 'dg_trav', entry: 'ryokogai:station', stay: true });
    potter.go('hiyorizaka:station');
    potter.go('hiyorizaka:shotengai');
    potter.go(POTTERY_QUARTER);
    potter.act({ type: 'buy', sku: 'clay_bisque_cup', qty: 1 });
    potter.act({ type: 'buy', sku: 'glaze_pigment', qty: 1 });
    potter.act({ type: 'craft', recipe: 'recipe:ceramic_tea_cup' });

    traveler.go('hiyorizaka:station');
    traveler.go('hiyorizaka:shotengai');
    const inFlight = traveler.act({ type: 'travel', to: POTTERY_QUARTER }) as any;
    expect(inFlight.trip.to).toBe(POTTERY_QUARTER);

    // 在行程出发后发起 1 笔 5 分钟有效期的待处理当面交易报价（确保 3 分钟行程到站时仍处于 pending）
    t33.c.commit(() =>
      t33.c.db.run(
        'UPDATE residents SET in_city = 1, present_until = ? WHERE resident_id IN (?, ?)',
        t33.clock.t + HOUR,
        sellerHome.id,
        sellerHeld.id,
      ),
    );
    act33(sellerHome.id, { type: 'offer', to: sellerHeld.id, give: { yen: 200 }, want: { yen: 100 } });
    expect(runReconcile(t33.c, 'v33_active').ok).toBe(true);
    t33.c.close();

    // 3. 有前往陶艺工坊的在途行程时，--to 32 --dry-run 必须拒绝
    const blocked = spawnSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain('在途行程');

    // 4. 推进时间让在途行程到站（保留进行中制作与寄售/报价），再执行 --to 32 --dry-run 与正式 --to 32
    const t33Arr = makeCity({
      dbPath: file,
      at: inFlight.trip.ends_at_ms + 1000,
      seed: 'v33-arrive',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      inbox: { enabled: true },
      jobs: { enabled: true },
      craft: { enabled: true },
      consignment: { enabled: true },
      trade: { enabled: true },
    });
    t33Arr.run(1000);
    t33Arr.c.close();

    const dryOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32', '--dry-run'], { encoding: 'utf8' }),
    );
    expect(dryOut).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 33,
      to_version: 32,
      open_consignments: 3,
      pending_trade_offers: 1,
      running_craft_activities: 1,
      wave1_standing_residents: 5,
    });

    const backupPath = join(dir, 'pre-v32-backup.sqlite');
    const downOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32', '--backup', backupPath], {
        encoding: 'utf8',
      }),
    );
    expect(downOut).toMatchObject({
      ok: true,
      from_version: 33,
      to_version: 32,
      returned_to_home: 1,
      returned_to_held: 1,
      parked_at_station: 1,
      cancelled_trade_offers: 1,
      interrupted_craft_activities: 1,
      evacuated_residents: 5,
    });
    expect(existsSync(backupPath)).toBe(true);

    // 验证预降级备份仍是 v33，降级库已回到 v32、删光 v33 五表且零 lost_found
    const bk = new DatabaseSync(backupPath, { readOnly: true });
    expect(Number((bk.prepare('PRAGMA user_version').get() as any).user_version)).toBe(33);
    bk.close();

    const after = new DatabaseSync(file, { readOnly: true });
    expect(Number((after.prepare('PRAGMA user_version').get() as any).user_version)).toBe(32);
    const v33TablesLeft = Number(
      (
        after
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('commission_orders','commission_deliveries','consignments','trade_offers','visit_ledger_links')",
          )
          .get() as any
      ).n,
    );
    expect(v33TablesLeft).toBe(0);
    expect(Number((after.prepare("SELECT count(*) AS n FROM items WHERE state = 'lost_found'").get() as any).n)).toBe(0);
    expect(Number((after.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind IN ('consign_expire','offer_expire')").get() as any).n)).toBe(0);
    expect(
      Number(
        (
          after
            .prepare("SELECT count(*) AS n FROM residents WHERE place_id IN ('hiyorizaka:pottery-quarter','ryokogai:ryokobou-gallery')")
            .get() as any
        ).n,
      ),
    ).toBe(0);
    after.close();

    // 5. 真实 v32 引擎重开降级库：对账全绿、所有退物完整可读
    activeSchemaVersion = 32;
    const t32Replay = makeCity({
      dbPath: file,
      at: inFlight.trip.ends_at_ms + 5 * MIN,
      seed: 'v32-replay',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      inbox: { enabled: true },
      jobs: { enabled: true },
      craft: { enabled: true },
      consignment: { enabled: true },
      trade: { enabled: true },
    });
    expect(t32Replay.c.db.userVersion()).toBe(32);
    expect(t32Replay.c.economyV25SchemaReady).toBe(false);
    expect(homeBoxItems(t32Replay.c, sellerHome.id).some((i) => i.type === 'paperback')).toBe(true);
    expect(heldItems(t32Replay.c, sellerHeld.id).find((i) => i.type === 'paperback')?.quantity).toBe(2);
    expect(
      t32Replay.c.db.scalar(
        "SELECT COUNT(*) FROM locker_deposits WHERE recipient_id = ? AND status = 'active' AND voucher_hash IS NULL",
        sellerOfflineFull.id,
      ),
    ).toBe(1);
    expect(ledgerImbalance(t32Replay.c)).toBe(0);
    expect(runReconcile(t32Replay.c, 'v32_replay').ok).toBe(true);
    t32Replay.c.close();

    // 6. 再次重升回 v33 无损衔接且对账全绿
    activeSchemaVersion = 33;
    const t33Again = makeCity({
      dbPath: file,
      at: inFlight.trip.ends_at_ms + DAY,
      seed: 'v33-reupgrade',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      inbox: { enabled: true },
      jobs: { enabled: true },
      craft: { enabled: true },
      consignment: { enabled: true },
      trade: { enabled: true },
    });
    expect(t33Again.c.db.userVersion()).toBe(33);
    expect(t33Again.c.economyV25SchemaReady).toBe(true);
    expect(runReconcile(t33Again.c, 'v33_reupgrade').ok).toBe(true);
    t33Again.c.close();
  });
});
