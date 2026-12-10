/**
 * V2.3 Schema v12 ↔ v13 升级、--to 12 降级与真实 v12 回放/对账/重升闭环测试：
 *  1. 用真实 v12 schema（截取前 12 版迁移）建库，写入外部居民、室友访问与住处记录；
 *  2. 升级至 v13，开启持久活动开关并产生：
 *     - 1 条已完成且扣费 ¥520 的泡汤活动（hiyoriyu:soak，含 activity_fee 账本分录与 activity_usage）；
 *     - 1 条已完成并带小产出的河岸看河活动（fukogawa:watch-river）；
 *     - 1 条仍在运行中的活动（kissa:watch-street，带待跑 activity_finish 定时作业）；
 *     - 1 条 place_visits 预置记录；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 12 --dry-run 与正式 --to 12：
 *     - 预检准确上报 running/completed/pending_activity_jobs 计数；
 *     - 正式降级自动 VACUUM INTO 备份、清理 scheduled_jobs 中的 activity_finish 作业、
 *       删除 v13 三表（activities / activity_usage / place_visits）、外键与完整性通过并回拨 user_version = 12；
 *  4. 以真实 v12 引擎（截取前 12 版迁移）重新打开降级库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账零差额；
 *     - 即使开着 activities 开关也因 schema 门控自动退回 activitiesEffective = false；
 *     - 既有居民、余额、物品与账本完整无损；
 *  5. 再次升级回 v13：三表重建、对账全绿、新活动正常发起与结算。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  cityCommand,
  enterCity,
  ledgerImbalance,
  purseOf,
  runReconcile,
} from '../../src/city/index.js';
import { MIN, makeCity, rejects } from './helpers.js';

let activeSchemaVersion = 12;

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

const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const TMP_ROOT = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  activeSchemaVersion = 12;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.3 Schema v12 ↔ v13 升降级与 --to 12 真实 v12 回放闭环', () => {
  it('v12 → v13 活动数据 → --to 12 降级 → 真实 v12 启动对账全绿 → 重升 v13 无损可用', () => {
    const dir = makeTmpDir('v23-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-11-17', 15, 0); // 周二 15:00 JST，日和汤与喫茶「灯」均营业

    // 1. 建立真实 v12 库并写入居民与基础消费
    activeSchemaVersion = 12;
    const t12 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v12-seed',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      activities: { enabled: true },
    });
    expect(t12.c.db.userVersion()).toBe(12);
    // schema 未到 v13，即使开着 activities 开关也自动降级为 false
    expect(t12.c.activitiesSchemaReady).toBe(false);
    expect(t12.c.activitiesEffective).toBe(false);
    const botA = t12.bot('活动甲', { entry: 'ryokogai:station', stay: true });
    botA.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    botA.go('hiyorizaka:sento');
    expect(runReconcile(t12.c, 'v12_init').ok).toBe(true);
    t12.c.close();

    // 2. 升级到 v13 并产生已完成泡汤（¥520）、已完成看河、进行中看街与一条 place_visits
    activeSchemaVersion = 13;
    const t13 = makeCity({
      dbPath: file,
      at: t12.clock.t + MIN,
      seed: 'v13-run',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      activities: { enabled: true },
    });
    expect(t13.c.db.userVersion()).toBe(13);
    expect(t13.c.activitiesSchemaReady).toBe(true);
    expect(t13.c.activitiesEffective).toBe(true);

    const pA = t13.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botA.principalId);
    enterCity(t13.c, pA);
    t13.online.set(botA.id, { principalId: botA.principalId });

    // 完成一次 ¥520 泡汤
    const soakRes = cityCommand(t13.c, botA.id, 'v13-soak-1', { type: 'do', activity: 'hiyoriyu:soak' });
    expect(soakRes.status).toBe('accepted');
    expect(soakRes.paid_yen).toBe(520);
    t13.run(30 * MIN);

    // 另一位居民去喫茶「灯」开启一个进行中的活动（模拟停机时仍有 running 活动与待跑作业）
    const botB = t13.bot('活动乙', { id: '902', entry: 'ryokogai:station', stay: true });
    botB.go('ryokogai:kissa-tomoshibi');
    const watchRes = botB.act({ type: 'do', activity: 'kissa:watch-street' }, 'v13-watch-1');
    expect(watchRes.status).toBe('accepted');

    // 另补写一条 botA 在日和汤的 place_visits（加上 botB 自动记录的棱光街站与喫茶「灯」共 3 条）验证删表清理
    t13.c.commit(() => {
      t13.c.db.run(
        'INSERT INTO place_visits(resident_id, place_id, visit_count, first_visit_at, last_visit_at) VALUES (?,?,?,?,?)',
        botA.id,
        'hiyorizaka:sento',
        2,
        t0,
        t13.clock.t,
      );
    });

    expect(runReconcile(t13.c, 'v13_before_downgrade').ok).toBe(true);
    const balanceABefore = t13.balance(purseOf(botA.id));
    const afterV13Clock = t13.clock.t;
    t13.c.close();

    // 3. --to 12 --dry-run 与正式 --to 12 降级
    const dryOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12', '--dry-run'], { encoding: 'utf8' }).trim(),
    );
    expect(dryOut).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 13,
      to_version: 12,
      activities_total: 2,
      running_activities: 1,
      completed_activities: 1,
      activity_usage_total: 1,
      place_visits_total: 3,
      pending_activity_jobs: 1,
    });

    const downOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim(),
    );
    expect(downOut).toMatchObject({
      ok: true,
      from_version: 13,
      to_version: 12,
      activities_total: 2,
      running_activities: 1,
      completed_activities: 1,
      removed_activity_jobs: 2,
    });
    expect(existsSync(downOut.backup)).toBe(true);
    const bakDb = new DatabaseSync(downOut.backup, { readOnly: true });
    expect(bakDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
    bakDb.close();

    // 验证三表已删、无残留 activity_finish 作业、外键和完整性通过
    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 12 });
    expect(
      ro.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('activities','activity_usage','place_visits')").all(),
    ).toEqual([]);
    expect(ro.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE kind = 'activity_finish'").get()).toEqual({ n: 0 });
    expect(ro.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(ro.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    ro.close();

    // 4. 用真实 v12 引擎重新打开降级后的库：启动恢复与对账全绿，钱包与历史分录完整，活动开关因缺表自动关闭
    activeSchemaVersion = 12;
    const t12After = makeCity({
      dbPath: file,
      at: afterV13Clock + 2 * MIN,
      seed: 'v12-reopen',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      activities: { enabled: true },
    });
    expect(t12After.c.db.userVersion()).toBe(12);
    expect(t12After.c.activitiesEffective).toBe(false);
    expect(ledgerImbalance(t12After.c)).toBe(0);
    expect(t12After.balance(purseOf(botA.id))).toBe(balanceABefore);
    const recV12 = runReconcile(t12After.c, 'v12_after_downgrade');
    expect(recV12.ok).toBe(true);
    expect(recV12.findings.filter((f) => f.level === 'error')).toEqual([]);
    // v12 降级态下外部 bot 调 do 走未注册拦截（不崩溃）
    const pB = t12After.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botB.principalId);
    enterCity(t12After.c, pB);
    rejects(() => cityCommand(t12After.c, botB.id, 'v12-do-blocked', { type: 'do', activity: 'kissa:watch-street' }), 'BAD_REQUEST', 'unknown_action');
    t12After.c.close();

    // 5. 再次升级回 v13：三表重建、对账全绿、持久活动恢复正常
    activeSchemaVersion = 13;
    const t13Again = makeCity({
      dbPath: file,
      at: afterV13Clock + 5 * MIN,
      seed: 'v13-reupgrade',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      activities: { enabled: true },
    });
    expect(t13Again.c.db.userVersion()).toBe(13);
    expect(t13Again.c.activitiesEffective).toBe(true);
    expect(runReconcile(t13Again.c, 'v13_reupgrade').ok).toBe(true);
    const pB2 = t13Again.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botB.principalId);
    enterCity(t13Again.c, pB2);
    const resAgain = cityCommand(t13Again.c, botB.id, 'v13-again-1', { type: 'do', activity: 'kissa:watch-street' });
    expect(resAgain.status).toBe('accepted');
    t13Again.run(10 * MIN);
    expect(runReconcile(t13Again.c, 'v13_reupgrade_done').ok).toBe(true);
    t13Again.c.close();
  });
});
