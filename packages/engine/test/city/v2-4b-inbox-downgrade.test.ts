/**
 * V2.4b（#1065）Schema v30 ↔ v31 升降级、--to 30 降级门禁与真实 v30 回放/对账/重升闭环测试：
 *  1. 用真实 v30 schema（截取前 30 版迁移）建库，写入外部居民、室友与已有律法举报/消费记录；
 *  2. 升级至 v31，开启 inbox + houseLetters，写入熟人、社交偏好、屏蔽、已投递信件、收件箱、
 *     letter 举报快照（law_cases），以及 1 封尚未投递的 queued 信件；
 *  3. 存在 queued 信件时执行 scripts/city-schema-downgrade.mjs --to 30 --dry-run 必须拒绝降级；
 *  4. 整点投递结清全部 queued 信件后，执行 --to 30 --dry-run 与正式 --to 30：
 *     - 自动 VACUUM INTO 预降级备份（user_version=31）；
 *     - 清理 letter_deliver 作业，保留 5 张历史表与 law_cases 证据快照，回拨 user_version=30；
 *     - PRAGMA foreign_key_check 与 integrity_check 全过；
 *  5. 以真实 v30 引擎（截取前 30 版迁移）打开降级库：
 *     - inboxSchemaReady=false、inboxEffective=false；
 *     - runReconcile() 零报错全绿，复式记账零差额，余额无损；
 *  6. 再次升级回 v31：全部历史收件箱、信件、熟人、社交设置、屏蔽与举报快照无损保留，
 *     runReconcile() 全绿，新信件照常发送与投递。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  addPlain,
  cityCommand,
  enterCity,
  ledgerImbalance,
  purseOf,
  queryAcquaintances,
  queryInbox,
  recordLawCase,
  runReconcile,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity } from './helpers.js';

let activeSchemaVersion = 30;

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
  activeSchemaVersion = 30;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.4b Schema v30 ↔ v31 升降级与 --to 30 真实 v30 回放闭环', () => {
  it('v30 → v31（含排队信门禁）→ --to 30 降级 → 真实 v30 对账全绿 → 重升 v31 无损可用', () => {
    const dir = makeTmpDir('v24b-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-15', 14, 15);

    // 1. 建立真实 v30 库（模拟升级前的线上库副本）
    activeSchemaVersion = 30;
    const t30 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v30-seed',
      capabilityRegistry: { enabled: true },
      law: { enabled: true },
      inbox: { enabled: true, houseLetters: true },
    });
    expect(t30.c.db.userVersion()).toBe(30);
    expect(t30.c.inboxSchemaReady).toBe(false);
    expect(t30.c.inboxEffective).toBe(false);

    const a = t30.bot('降级甲', { id: '901', entry: 'ryokogai:station', stay: true });
    const b = t30.bot('降级乙', { id: '902', entry: 'ryokogai:station', stay: true });
    const c = t30.bot('降级丙', { id: '903', entry: 'ryokogai:station', stay: true });
    a.act({ type: 'say', text: '升级前留一句话' });
    const msgId = t30.c.db.scalar('SELECT MAX(message_id) FROM chat_messages');
    // 在 v30 写入一条普通 law_case（验证 v31 重建 law_cases 表不丢既有案件且不坏外键）
    const oldCase = recordLawCase(
      t30.c,
      { reporter: b.id, viewerResident: t30.c.mustResident(b.id), isAdmin: false },
      { target_kind: 'chat_message', target_id: String(msgId), reason_code: 'ART-201' },
      t30.clock.t,
    );
    expect(runReconcile(t30.c, 'v30_init').ok).toBe(true);
    t30.c.close();

    // 2. 升级到 v31 并产生熟人、社交设置、屏蔽、已投递信件、letter 举报快照和 1 封排队中信件
    activeSchemaVersion = 31;
    const t31 = makeCity({
      dbPath: file,
      at: t0 + 5 * MIN,
      seed: 'v31-run',
      capabilityRegistry: { enabled: true },
      law: { enabled: true },
      inbox: { enabled: true, houseLetters: true },
    });
    expect(t31.c.db.userVersion()).toBe(31);
    expect(t31.c.inboxSchemaReady).toBe(true);
    expect(t31.c.inboxEffective).toBe(true);
    expect(t31.c.db.get('SELECT 1 FROM law_cases WHERE case_id = ?', oldCase.case_id)).toBeDefined();

    for (const bot of [a, b]) {
      const p = t31.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', bot.principalId);
      enterCity(t31.c, p);
      t31.online.set(bot.id, { principalId: bot.principalId });
    }
    cityCommand(t31.c, a.id, 'v31-say-1', { type: 'say', text: '升级后成为熟人吧' });
    cityCommand(t31.c, b.id, 'v31-say-2', { type: 'say', text: '好的，我们认识了' });
    cityCommand(t31.c, b.id, 'v31-social-1', { type: 'set_social', mail_policy: 'talked', block: c.id });

    t31.c.commit(() => {
      addPlain(t31.c, a.id, 'postcard', 3, null, 'acquired', 'test');
    });

    // 第 1 封信：投递并举报
    const first = cityCommand(t31.c, a.id, 'v31-ltr-1', {
      type: 'write_letter',
      to: b.id,
      body: '第一封已投递的测试信。',
    }) as any;
    t31.run(HOUR);
    const letterCase = recordLawCase(
      t31.c,
      { reporter: b.id, viewerResident: t31.c.mustResident(b.id), isAdmin: false },
      { target_kind: 'letter', target_id: first.letter_id, reason_code: 'ART-202' },
      t31.clock.t,
    );

    // 第 2 封信：停留在 queued 状态（应拦截降级）
    const queued = cityCommand(t31.c, a.id, 'v31-ltr-2', {
      type: 'write_letter',
      to: b.id,
      body: '第二封尚未整点投递的信。',
    }) as any;
    expect(queued.status).toBe('completed');
    const balABefore = t31.balance(purseOf(a.id));
    t31.c.close();

    // 3. 有 queued 信件时 --to 30 --dry-run 必须拦截
    const blocked = spawnSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30', '--dry-run'], {
      encoding: 'utf8',
    });
    expect(blocked.status).not.toBe(0);

    // 4. 整点投递结清第 2 封信后再降级
    const t31Flush = makeCity({
      dbPath: file,
      at: queued.deliver_at_ms - MIN,
      seed: 'v31-flush',
      capabilityRegistry: { enabled: true },
      law: { enabled: true },
      inbox: { enabled: true, houseLetters: true },
    });
    t31Flush.run(2 * MIN);
    expect(t31Flush.c.db.scalar("SELECT COUNT(*) FROM letters WHERE status = 'queued'")).toBe(0);
    expect(runReconcile(t31Flush.c, 'v31_ready').ok).toBe(true);
    const afterClock = t31Flush.clock.t;
    t31Flush.c.close();

    const dryOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30', '--dry-run'], { encoding: 'utf8' }),
    );
    expect(dryOut).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 31,
      to_version: 30,
      inbox_history_preserved: true,
      letters_total: 2,
      inbox_items_total: 2,
      acquaintances_total: 1,
      social_blocks_total: 1,
    });

    const backupPath = join(dir, 'pre-v30-backup.sqlite');
    const downOut = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30', '--backup', backupPath], {
        encoding: 'utf8',
      }),
    );
    expect(downOut).toMatchObject({
      ok: true,
      from_version: 31,
      to_version: 30,
      inbox_history_preserved: true,
    });
    expect(existsSync(backupPath)).toBe(true);

    const rawBackup = new DatabaseSync(backupPath);
    expect(Number((rawBackup.prepare('PRAGMA user_version').get() as any).user_version)).toBe(31);
    rawBackup.close();

    const rawDown = new DatabaseSync(file);
    expect(Number((rawDown.prepare('PRAGMA user_version').get() as any).user_version)).toBe(30);
    expect(rawDown.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect((rawDown.prepare('PRAGMA integrity_check').get() as any).integrity_check).toBe('ok');
    expect(
      Number((rawDown.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE kind = 'letter_deliver'").get() as any).n),
    ).toBe(0);
    rawDown.close();

    // 5. 以真实 v30 引擎重新打开降级库，对账全绿、余额无损
    activeSchemaVersion = 30;
    const t30Replay = makeCity({
      dbPath: file,
      at: afterClock + MIN,
      seed: 'v30-replay',
      capabilityRegistry: { enabled: true },
      law: { enabled: true },
      inbox: { enabled: true, houseLetters: true },
    });
    expect(t30Replay.c.db.userVersion()).toBe(30);
    expect(t30Replay.c.inboxSchemaReady).toBe(false);
    expect(t30Replay.c.inboxEffective).toBe(false);
    expect(ledgerImbalance(t30Replay.c)).toBe(0);
    expect(t30Replay.balance(purseOf(a.id))).toBe(balABefore);
    expect(runReconcile(t30Replay.c, 'v30_replay').ok).toBe(true);
    t30Replay.c.close();

    // 6. 重升回 v31：全部历史无损保留，对账全绿，新信件照常发送与投递
    activeSchemaVersion = 31;
    const t31Reup = makeCity({
      dbPath: file,
      at: afterClock + 2 * MIN,
      seed: 'v31-reup',
      capabilityRegistry: { enabled: true },
      law: { enabled: true },
      inbox: { enabled: true, houseLetters: true },
    });
    expect(t31Reup.c.db.userVersion()).toBe(31);
    expect(t31Reup.c.inboxEffective).toBe(true);
    expect(queryInbox(t31Reup.c, b.id)).toMatchObject({ unread: 2, total: 2 });
    expect(queryAcquaintances(t31Reup.c, a.id).total).toBe(1);
    expect(t31Reup.c.db.get('SELECT 1 FROM law_cases WHERE case_id = ?', oldCase.case_id)).toBeDefined();
    expect(t31Reup.c.db.get('SELECT 1 FROM law_cases WHERE case_id = ?', letterCase.case_id)).toBeDefined();

    const pA = t31Reup.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', a.principalId);
    enterCity(t31Reup.c, pA);
    const third = cityCommand(t31Reup.c, a.id, 'v31-ltr-3', {
      type: 'write_letter',
      to: b.id,
      body: '重升后寄出的第三封信。',
    }) as any;
    expect(third.status).toBe('completed');
    t31Reup.run(HOUR + MIN);
    expect(queryInbox(t31Reup.c, b.id)).toMatchObject({ unread: 3, total: 3 });
    expect(runReconcile(t31Reup.c, 'v31_reup').ok).toBe(true);
    t31Reup.c.close();
  });
});
