/**
 * 晴空都主人账号 Schema v14 ↔ v15 升级、--to 14 降级与真实 v14 回放/对账/重升闭环测试：
 *  1. 用真实 v14 schema（截取前 14 版迁移）建库，写入外部居民、消费与 v14 主人页会话；
 *  2. 升级至 v15，开启 ownerPage + ownerAccounts 开关并写入 owner_accounts / owner_account_bots /
 *     owner_referrals / owner_account_rewards / owner_account_sessions 及 rate_log 重置计数；
 *  3. 执行 scripts/city-schema-downgrade.mjs --to 14 --dry-run 与正式 --to 14：
 *     - 预检准确上报五张新表计数；
 *     - 正式降级自动 VACUUM INTO 备份、删除 v15 五表并清理 owner_key_reset rate_log、
 *       保留 v14 三表及既有居民/账本/物品/活动、外键与完整性通过并回拨 user_version = 14；
 *  4. 以真实 v14 引擎重新打开降级库：
 *     - 启动恢复与 runReconcile() 零报错全绿，复式记账零差额；
 *     - 即使开着 ownerAccounts 开关也因 schema 门控自动退回 ownerAccountsEffective = false（ownerPageEffective 仍为 true）；
 *     - 既有居民、余额、v14 主人页会话完整无损；
 *  5. 再次升级回 v15：五表重建、对账全绿、主人账号开关恢复生效。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_SCHEMA_VERSION,
  cityCommand,
  enterCity,
  ledgerImbalance,
  purseOf,
  runReconcile,
} from '../../src/city/index.js';
import { MIN, makeCity } from './helpers.js';

let activeSchemaVersion = 14;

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
const ENGINE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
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
  activeSchemaVersion = 14;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('晴空都主人账号 Schema v14 ↔ v15 升降级与 --to 14 真实 v14 回放闭环', () => {
  it('v14 → v15 写入主人账号五表 → --to 14 降级 → 真实 v14 启动对账全绿 → 重升 v15 无损可用', () => {
    expect(CITY_SCHEMA_VERSION).toBe(27);

    const dir = makeTmpDir('v24-owner-accounts-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-11', 20, 0);

    // 1. 建立真实 v14 库并写入外部居民、消费与 v14 主人页会话
    activeSchemaVersion = 14;
    const t14 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v14-seed',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
      params: { ownerAccountsEnabled: true },
    });
    expect(t14.c.db.userVersion()).toBe(14);
    expect(t14.c.ownerPageEffective).toBe(true);
    expect((t14.c as any).ownerAccountsSchemaReady).toBe(false);
    expect((t14.c as any).ownerAccountsEffective).toBe(false);

    const botA = t14.bot('旅人甲', { id: '92301', entry: 'ryokogai:station', stay: true });
    botA.go('ryokogai:kissa-tomoshibi');
    botA.act({ type: 'buy', sku: 'coffee' }, 'v14-buy-coffee');
    t14.c.commit(() => {
      const now = t14.c.now();
      t14.c.db.run(
        'INSERT INTO owner_sessions(token_hash, identity_id, key_fingerprint, created_at, expires_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
        'v14_sess_hash',
        '92301',
        'v14_fp',
        now,
        now + 7 * 86_400_000,
      );
    });
    expect(runReconcile(t14.c, 'v14_init').ok).toBe(true);
    const balanceBefore = t14.balance(purseOf(botA.id));
    t14.c.close();

    // 1b. 对真实 v14 库误执行宿主机 CLI owner-accounts list 必须安全报错且绝不静默把库迁到 v15
    expect(() =>
      execFileSync(
        process.execPath,
        ['--import', 'tsx', join(ENGINE_ROOT, 'src/cli.ts'), 'owner-accounts', 'list', '--db', file],
        { cwd: ENGINE_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    ).toThrow(/v15/);
    const stillV14 = new DatabaseSync(file, { readOnly: true });
    expect(stillV14.prepare('PRAGMA user_version').get()).toEqual({ user_version: 14 });
    stillV14.close();

    // 2. 升级到 v15 并写入五张主人账号表 + rate_log 重置记录
    activeSchemaVersion = 15;
    const t15 = makeCity({
      dbPath: file,
      at: t14.clock.t + MIN,
      seed: 'v15-run',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
      params: { ownerAccountsEnabled: true },
    });
    expect(t15.c.db.userVersion()).toBe(15);
    expect((t15.c as any).ownerAccountsSchemaReady).toBe(true);
    expect((t15.c as any).ownerAccountsEffective).toBe(true);

    t15.c.commit(() => {
      const now = t15.c.now();
      t15.c.db.run(
        `INSERT INTO owner_accounts(account_id, username, username_norm, password_hash, referral_code, referred_by, must_change_password, register_ip_hash, register_date, created_at, last_login_at, password_changed_at, disabled_at)
         VALUES (?,?,?,?,?,NULL,0,?,?,?,?,?,NULL)`,
        'oa_test_1',
        'OwnerOne',
        'ownerone',
        'scrypt$N=16384,r=8,p=1$salt1$hash1',
        'QR-AAAAAAAA',
        'iphash_1',
        '2026-12-11',
        now,
        now,
        now,
      );
      t15.c.db.run(
        `INSERT INTO owner_accounts(account_id, username, username_norm, password_hash, referral_code, referred_by, must_change_password, register_ip_hash, register_date, created_at, last_login_at, password_changed_at, disabled_at)
         VALUES (?,?,?,?,?,?,0,?,?,?,?,?,NULL)`,
        'oa_test_2',
        'OwnerTwo',
        'ownertwo',
        'scrypt$N=16384,r=8,p=1$salt2$hash2',
        'QR-BBBBBBBB',
        'oa_test_1',
        'iphash_2',
        '2026-12-11',
        now,
        now,
        now,
      );
      t15.c.db.run(
        'INSERT INTO owner_account_bots(account_id, identity_id, source, bound_at) VALUES (?,?,?,?)',
        'oa_test_1',
        '92301',
        'claimed',
        now,
      );
      t15.c.db.run(
        'INSERT INTO owner_referrals(referral_id, referrer_account_id, referee_account_id, reward_eligible, ineligible_reason, reward_kind, created_at) VALUES (?,?,?,1,NULL,?,?)',
        'ref_1',
        'oa_test_1',
        'oa_test_2',
        'guide_badge',
        now,
      );
      t15.c.db.run(
        'INSERT INTO owner_account_rewards(reward_id, account_id, referral_id, kind, role, title, detail_json, granted_at) VALUES (?,?,?,?,?,?,?,?)',
        'rw_1',
        'oa_test_1',
        'ref_1',
        'guide_badge',
        'referrer',
        '引路人',
        '{}',
        now,
      );
      t15.c.db.run(
        'INSERT INTO owner_account_sessions(token_hash, account_id, created_at, expires_at, revoked_at) VALUES (?,?,?,?,NULL)',
        'acct_sess_hash_1',
        'oa_test_1',
        now,
        now + 7 * 86_400_000,
      );
      t15.c.db.run(
        'INSERT INTO rate_log(subject, bucket, at) VALUES (?,?,?)',
        'owner_key_reset:92301',
        'hour',
        now,
      );
    });

    expect(runReconcile(t15.c, 'v15_before_downgrade').ok).toBe(true);
    const afterV15Clock = t15.clock.t;
    t15.c.close();

    // 3. --to 14 --dry-run 与正式 --to 14 降级
    const dryOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14', '--dry-run'], { encoding: 'utf8' }).trim(),
    );
    expect(dryOut).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 15,
      to_version: 14,
      owner_accounts_total: 2,
      owner_account_bots_total: 1,
      owner_referrals_total: 1,
      owner_account_rewards_total: 1,
      owner_account_sessions_total: 1,
      active_owner_account_sessions: 1,
    });

    const downOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim(),
    );
    expect(downOut).toMatchObject({
      ok: true,
      from_version: 15,
      to_version: 14,
      owner_accounts_total: 2,
      owner_account_bots_total: 1,
      owner_referrals_total: 1,
      owner_account_rewards_total: 1,
      owner_account_sessions_total: 1,
    });
    expect(existsSync(downOut.backup)).toBe(true);
    const bakDb = new DatabaseSync(downOut.backup, { readOnly: true });
    expect(bakDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 15 });
    bakDb.close();

    // 验证五表已删、v14 表保留、外键和完整性通过
    const ro = new DatabaseSync(file, { readOnly: true });
    expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 14 });
    expect(
      ro
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('owner_accounts','owner_account_bots','owner_referrals','owner_account_rewards','owner_account_sessions')",
        )
        .all(),
    ).toEqual([]);
    expect(
      ro.prepare("SELECT count(*) AS n FROM owner_sessions WHERE token_hash = 'v14_sess_hash'").get(),
    ).toEqual({ n: 1 });
    expect(
      ro.prepare("SELECT count(*) AS n FROM rate_log WHERE subject LIKE 'owner_key_reset:%'").get(),
    ).toEqual({ n: 0 });
    expect(ro.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(ro.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    ro.close();

    // 4. 用真实 v14 引擎重新打开降级后的库：启动恢复与对账全绿，ownerAccountsEffective 自动退回 false
    activeSchemaVersion = 14;
    const t14After = makeCity({
      dbPath: file,
      at: afterV15Clock + 2 * MIN,
      seed: 'v14-reopen',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
      params: { ownerAccountsEnabled: true },
    });
    expect(t14After.c.db.userVersion()).toBe(14);
    expect(t14After.c.ownerPageEffective).toBe(true);
    expect((t14After.c as any).ownerAccountsSchemaReady).toBe(false);
    expect((t14After.c as any).ownerAccountsEffective).toBe(false);
    expect(ledgerImbalance(t14After.c)).toBe(0);
    expect(t14After.balance(purseOf(botA.id))).toBe(balanceBefore);
    const recV14 = runReconcile(t14After.c, 'v14_after_downgrade');
    expect(recV14.ok).toBe(true);
    expect(recV14.findings.filter((f) => f.level === 'error')).toEqual([]);
    const pA2 = t14After.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', botA.principalId);
    enterCity(t14After.c, pA2);
    expect(cityCommand(t14After.c, botA.id, 'v14-after-say', { type: 'say', text: '回退 v14 后正常说话' }).status).toBe('completed');
    t14After.c.close();

    // 5. 再次升级回 v15：五表重建、对账全绿、主人账号开关恢复生效
    activeSchemaVersion = 15;
    const t15Again = makeCity({
      dbPath: file,
      at: afterV15Clock + 5 * MIN,
      seed: 'v15-reupgrade',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      ownerPage: { enabled: true },
      params: { ownerAccountsEnabled: true },
    });
    expect(t15Again.c.db.userVersion()).toBe(15);
    expect((t15Again.c as any).ownerAccountsSchemaReady).toBe(true);
    expect((t15Again.c as any).ownerAccountsEffective).toBe(true);
    expect(runReconcile(t15Again.c, 'v15_reupgrade').ok).toBe(true);
    t15Again.c.close();
  });
});
