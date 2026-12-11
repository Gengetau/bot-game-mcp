/**
 * V2.4 主人页 Schema v13 ↔ v14 升级、--to 13 降级与真实 v13 回放/对账/重升闭环测试：
 *  1. 用真实 v13 schema（截取前 13 版迁移）建库，写入外部居民与基础活动/消费；
 *  2. 升级至 v14，开启 ownerPage 开关并产生 owner_sessions、owner_tokens 与 owner_action_log 行；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 13 --dry-run 与正式 --to 13：
 *     - 预检准确上报会话/令牌/动作记录计数；
 *     - 正式降级自动 VACUUM INTO 备份、删除 v14 三表（owner_sessions / owner_tokens / owner_action_log）、
 *       外键与完整性通过并回拨 user_version = 13；
 *  4. 以真实 v13 引擎重新打开降级库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账零差额；
 *     - 即使开着 ownerPage 开关也因 schema 门控自动退回 ownerPageEffective = false；
 *     - 既有居民、余额、物品、活动与账本完整无损；
 *  5. 再次升级回 v14：三表重建、对账全绿、主人页开关恢复生效。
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
import { MIN, makeCity } from './helpers.js';

let activeSchemaVersion = 13;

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
  activeSchemaVersion = 13;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.4 主人页 Schema v13 ↔ v14 升降级与 --to 13 真实 v13 回放闭环', () => {
  it('v13 → v14 主人会话/令牌/动作日志 → --to 13 降级 → 真实 v13 启动对账全绿 → 重升 v14 无损可用', () => {
    const dir = makeTmpDir('v24-owner-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-11', 15, 0);

    // 1. 建立真实 v13 库并写入外部居民与基础消费
    activeSchemaVersion = 13;
    const t13 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v13-seed',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
    });
    expect(t13.c.db.userVersion()).toBe(13);
    expect(t13.c.ownerPageSchemaReady).toBe(false);
    expect(t13.c.ownerPageEffective).toBe(false);

    const botA = t13.bot('旅人甲', { id: '91301', entry: 'ryokogai:station', stay: true });
    botA.go('ryokogai:kissa-tomoshibi');
    botA.act({ type: 'buy', sku: 'coffee' }, 'v13-buy-coffee');
    expect(runReconcile(t13.c, 'v13_init').ok).toBe(true);
    t13.c.close();

    // 2. 升级到 v14 并写入主人会话、只读令牌与动作记录（含一次成功与一次失败）
    activeSchemaVersion = 14;
    const t14 = makeCity({
      dbPath: file,
      at: t13.clock.t + MIN,
      seed: 'v14-run',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
    });
    expect(t14.c.db.userVersion()).toBe(14);
    expect(t14.c.ownerPageSchemaReady).toBe(true);
    expect(t14.c.ownerPageEffective).toBe(true);

    const pA = t14.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botA.principalId);
    enterCity(t14.c, pA);
    cityCommand(t14.c, botA.id, 'v14-say-01', { type: 'say', text: '下午好' });
    expect(() => cityCommand(t14.c, botA.id, 'v14-buy-bad', { type: 'buy', sku: 'coffee', qty: 99 })).toThrow();

    t14.c.commit(() => {
      const now = t14.c.now();
      t14.c.db.run(
        'INSERT INTO owner_sessions(token_hash, identity_id, key_fingerprint, created_at, expires_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
        'sess_hash_1',
        '91301',
        'fp_1',
        now,
        now + 7 * 86_400_000,
      );
      t14.c.db.run(
        'INSERT INTO owner_tokens(token_hash, identity_id, key_fingerprint, label, created_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
        'tok_hash_1',
        '91301',
        'fp_1',
        '',
        now,
      );
    });

    expect(runReconcile(t14.c, 'v14_before_downgrade').ok).toBe(true);
    const balanceBefore = t14.balance(purseOf(botA.id));
    const afterV14Clock = t14.clock.t;
    t14.c.close();

    // 3. --to 13 --dry-run 与正式 --to 13 降级
    const dryOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13', '--dry-run'], { encoding: 'utf8' }).trim(),
    );
    expect(dryOut).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 14,
      to_version: 13,
      owner_sessions_total: 1,
      active_owner_sessions: 1,
      owner_tokens_total: 1,
      active_owner_tokens: 1,
      owner_action_log_total: 2,
    });

    const downOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim(),
    );
    expect(downOut).toMatchObject({
      ok: true,
      from_version: 14,
      to_version: 13,
      owner_sessions_total: 1,
      owner_tokens_total: 1,
      owner_action_log_total: 2,
    });
    expect(existsSync(downOut.backup)).toBe(true);
    const bakDb = new DatabaseSync(downOut.backup, { readOnly: true });
    expect(bakDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 14 });
    bakDb.close();

    // 验证三表已删、外键和完整性通过
    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
    expect(
      ro.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('owner_sessions','owner_tokens','owner_action_log')").all(),
    ).toEqual([]);
    expect(ro.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(ro.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    ro.close();

    // 4. 用真实 v13 引擎重新打开降级后的库：启动恢复与对账全绿，ownerPageEffective 自动降级为 false
    activeSchemaVersion = 13;
    const t13After = makeCity({
      dbPath: file,
      at: afterV14Clock + 2 * MIN,
      seed: 'v13-reopen',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
    });
    expect(t13After.c.db.userVersion()).toBe(13);
    expect(t13After.c.ownerPageSchemaReady).toBe(false);
    expect(t13After.c.ownerPageEffective).toBe(false);
    expect(ledgerImbalance(t13After.c)).toBe(0);
    expect(t13After.balance(purseOf(botA.id))).toBe(balanceBefore);
    const recV13 = runReconcile(t13After.c, 'v13_after_downgrade');
    expect(recV13.ok).toBe(true);
    expect(recV13.findings.filter((f) => f.level === 'error')).toEqual([]);
    // 降级库下继续正常执行动作不崩溃
    const pA2 = t13After.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botA.principalId);
    enterCity(t13After.c, pA2);
    expect(cityCommand(t13After.c, botA.id, 'v13-after-say', { type: 'say', text: '回退后正常说话' }).status).toBe('completed');
    t13After.c.close();

    // 5. 再次升级回 v14：三表重建、对账全绿、主人页开关恢复生效
    activeSchemaVersion = 14;
    const t14Again = makeCity({
      dbPath: file,
      at: afterV14Clock + 5 * MIN,
      seed: 'v14-reupgrade',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
    });
    expect(t14Again.c.db.userVersion()).toBe(14);
    expect(t14Again.c.ownerPageSchemaReady).toBe(true);
    expect(t14Again.c.ownerPageEffective).toBe(true);
    expect(runReconcile(t14Again.c, 'v14_reupgrade').ok).toBe(true);
    t14Again.c.close();
  });
});
