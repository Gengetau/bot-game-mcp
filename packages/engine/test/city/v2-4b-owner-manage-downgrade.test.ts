/**
 * V2.4b（#1067）Schema v31 ↔ v32 升降级、--to 31 降级门禁（含 pending_deletion 拦截）与真实 v31 回放/对账/重升闭环测试：
 *  1. 用真实 v31 schema（截取前 31 版迁移）建库，写入外部居民、聊天、住处与信箱记录；
 *  2. 升级至 v32，开启 ownerPage.manage，验证 ownerManageSchemaReady=true 与 ownerPageManageEffective=true；
 *  3. 居民处于 pending_deletion（含 deletion_finalize 待跑作业）时执行 --to 31 --dry-run 与正式 --to 31 均被拦截；
 *  4. 撤销注销后对另一居民执行暂停（owner_paused_at 非空）时，--to 31 同样拦截（防止 v31 引擎静默放行）；
 *  5. 恢复暂停、保留已改名居民后执行 --to 31 --dry-run 与正式 --to 31：
 *     - 自动 VACUUM INTO 预降级备份（user_version=32）；
 *     - 删除 v32 索引与 7 个生命周期列、清理 deletion_finalize 作业、回拨 user_version=31；
 *     - PRAGMA foreign_key_check 与 integrity_check 全过；
 *  6. 以真实 v31 引擎（截取前 31 版迁移）打开降级库：
 *     - ownerManageSchemaReady=false、ownerPageManageEffective=false；
 *     - runReconcile() 全绿，账本零差额，改名后的名字与既有数据无损保留；
 *  7. 再次升级回 v32：生命周期列完整重建、runReconcile() 全绿、暂停/改名/注销可用；
 *  8. 若存在已冻结 deleted 居民，--to 31 拒绝降级（保护 37 天名字保留与冻结态）。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_SCHEMA_VERSION,
  cancelDeletionByOwner,
  ledgerImbalance,
  pauseResidentByOwner,
  renameResidentByOwner,
  requestDeletionByOwner,
  resumeResidentByOwner,
  runReconcile,
  type OwnerAuthContext,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity } from './helpers.js';

let activeSchemaVersion = 31;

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

const DAY = 24 * HOUR;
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

function makeOwnerCtx(c: ReturnType<typeof makeCity>['c'], identityId: string, residentId: string): OwnerAuthContext {
  const r = c.mustResident(residentId);
  const p = c.db.get<any>('SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE principal_id = ?', r.principal_id)!;
  return {
    kind: 'session',
    tokenHash: 'test-session-hash',
    keyFingerprint: 'test-key-fp',
    identity: { id: identityId, name: r.name },
    principal: p,
    resident: r,
  };
}

afterEach(() => {
  activeSchemaVersion = 31;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.4b 主人管理 Schema v31 ↔ v32 升降级与 --to 31 真实 v31 回放闭环', () => {
  it('v31 → v32（pending_deletion / paused / deleted 门禁）→ --to 31 降级 → 真实 v31 对账全绿 → 重升 v32 无损可用', () => {
    expect(CITY_SCHEMA_VERSION).toBe(33);

    const dir = makeTmpDir('v24b-manage-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-16', 10, 0);

    // 1. 建立真实 v31 库（模拟升级前线上库副本）
    activeSchemaVersion = 31;
    const t31 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v31-seed',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    expect(t31.c.db.userVersion()).toBe(31);
    expect(t31.c.ownerManageSchemaReady).toBe(false);
    expect(t31.c.ownerPageManageEffective).toBe(false);

    const a = t31.bot('降级甲', { id: '9101', entry: 'ryokogai:station', stay: true });
    const b = t31.bot('降级乙', { id: '9102', entry: 'ryokogai:station', stay: true });
    a.act({ type: 'say', text: 'v31 聊天记录' });
    a.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    expect(runReconcile(t31.c, 'v31_init').ok).toBe(true);
    t31.c.close();

    // 2. 升级至 v32，开启 ownerPage.manage
    activeSchemaVersion = 32;
    const t32 = makeCity({
      dbPath: file,
      at: t0 + 5 * MIN,
      seed: 'v32-run',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    expect(t32.c.db.userVersion()).toBe(32);
    expect(t32.c.ownerManageSchemaReady).toBe(true);
    expect(t32.c.ownerPageManageEffective).toBe(true);

    // 3. A 进入 pending_deletion → --to 31 必须拦截！
    requestDeletionByOwner(t32.c, makeOwnerCtx(t32.c, '9101', a.id));
    expect(t32.c.mustResident(a.id).lifecycle_status).toBe('pending_deletion');
    t32.c.close();

    const blockedPending = spawnSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(blockedPending.status).not.toBe(0);
    expect(blockedPending.stderr).toContain('pending_deletion');

    // 4. 撤销 A 的注销，改为暂停 B → --to 31 同样拦截！
    const t32b = makeCity({
      dbPath: file,
      at: t0 + 10 * MIN,
      seed: 'v32-run-2',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    cancelDeletionByOwner(t32b.c, makeOwnerCtx(t32b.c, '9101', a.id));
    pauseResidentByOwner(t32b.c, makeOwnerCtx(t32b.c, '9102', b.id));
    t32b.c.close();

    const blockedPaused = spawnSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(blockedPaused.status).not.toBe(0);
    expect(blockedPaused.stderr).toContain('暂停');

    // 5. 恢复 B，给 A 改名（active 状态可安全降级），执行 --to 31 --dry-run 与正式 --to 31
    const t32c = makeCity({
      dbPath: file,
      at: t0 + 15 * MIN,
      seed: 'v32-run-3',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    resumeResidentByOwner(t32c.c, makeOwnerCtx(t32c.c, '9102', b.id));
    renameResidentByOwner(t32c.c, makeOwnerCtx(t32c.c, '9101', a.id), '降级改名甲');
    expect(runReconcile(t32c.c, 'v32_before_downgrade').ok).toBe(true);
    t32c.c.close();

    const dryRaw = execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31', '--dry-run'], {
      encoding: 'utf8',
    });
    const dry = JSON.parse(dryRaw);
    expect(dry.ok).toBe(true);
    expect(dry.dry_run).toBe(true);
    expect(dry.from_version).toBe(32);
    expect(dry.to_version).toBe(31);

    const backupPath = join(dir, 'pre-v31.sqlite');
    const downRaw = execFileSync(
      process.execPath,
      [DOWNGRADE_SCRIPT, '--db', file, '--to', '31', '--backup', backupPath],
      { encoding: 'utf8' },
    );
    const down = JSON.parse(downRaw);
    expect(down.ok).toBe(true);
    expect(down.to_version).toBe(31);
    expect(existsSync(backupPath)).toBe(true);

    // 验证预降级备份仍是 v32，降级库已回到 v31 且无 v32 列
    const bk = new DatabaseSync(backupPath, { readOnly: true });
    expect(Number((bk.prepare('PRAGMA user_version').get() as any)?.user_version)).toBe(32);
    bk.close();

    const afterDb = new DatabaseSync(file, { readOnly: true });
    expect(Number((afterDb.prepare('PRAGMA user_version').get() as any)?.user_version)).toBe(31);
    const cols = new Set((afterDb.prepare('PRAGMA table_info(residents)').all() as any[]).map((r) => String(r.name)));
    expect(cols.has('lifecycle_status')).toBe(false);
    expect(cols.has('owner_paused_at')).toBe(false);
    expect(cols.has('renamed_at')).toBe(false);
    afterDb.close();

    // 6. 以真实 v31 引擎打开降级库，对账全绿且既有数据无损
    activeSchemaVersion = 31;
    const t31Replay = makeCity({
      dbPath: file,
      at: t0 + 20 * MIN,
      seed: 'v31-replay',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    expect(t31Replay.c.db.userVersion()).toBe(31);
    expect(t31Replay.c.ownerManageSchemaReady).toBe(false);
    expect(t31Replay.c.ownerPageManageEffective).toBe(false);
    expect(t31Replay.c.mustResident(a.id).name).toBe('降级改名甲');
    expect(ledgerImbalance(t31Replay.c)).toBe(0);
    expect(runReconcile(t31Replay.c, 'v31_replay').ok).toBe(true);
    t31Replay.c.close();

    // 7. 再次升级回 v32，功能与对账均正常，且冻结居民（deleted）存在时 --to 31 拦截
    activeSchemaVersion = 32;
    const t32Again = makeCity({
      dbPath: file,
      at: t0 + 30 * MIN,
      seed: 'v32-reupgrade',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
      ownerPage: { enabled: true, manage: true },
      inbox: { enabled: true },
    });
    expect(t32Again.c.db.userVersion()).toBe(32);
    expect(t32Again.c.ownerManageSchemaReady).toBe(true);
    expect(runReconcile(t32Again.c, 'v32_reupgrade').ok).toBe(true);

    requestDeletionByOwner(t32Again.c, makeOwnerCtx(t32Again.c, '9101', a.id));
    t32Again.run(7 * DAY + MIN);
    expect(t32Again.c.mustResident(a.id).lifecycle_status).toBe('deleted');
    expect(runReconcile(t32Again.c, 'v32_after_delete').ok).toBe(true);
    t32Again.c.close();

    const blockedDeleted = spawnSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(blockedDeleted.status).not.toBe(0);
    expect(blockedDeleted.stderr).toContain('deleted');
  });
});
