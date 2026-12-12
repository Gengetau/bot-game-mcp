import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { CITY_SCHEMA, CITY_SCHEMA_VERSION } from '../../src/city/db.js';
import { setFeedbackStatus, showFeedback } from '../../src/city/feedback.js';
import { SqliteDb } from '../../src/core/sqlite.js';
import { T0, makeCity } from './helpers.js';

// 本测试专门校验 v6↔v7 反馈迁移，将 openCityDb 固定在 v7 避免被后续 v8/v9 迁移干扰。
vi.mock('../../src/city/db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/city/db.js')>();
  const { SqliteDb: RealSqliteDb } = await import('../../src/core/sqlite.js');
  return {
    ...actual,
    openCityDb: (path: string) => new RealSqliteDb(path, { ...actual.CITY_SCHEMA, migrations: actual.CITY_SCHEMA.migrations.slice(0, 7) }),
  };
});

const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const oldSchema = { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 6) };

function snapshot(db: SqliteDb, tables: readonly string[]) {
  return Object.fromEntries(tables.map((table) => [table, db.all(`SELECT * FROM ${table} ORDER BY 1`)]));
}

const core = ['venue_tables', 'venue_table_seats', 'place_traces', 'place_trace_daily_usage', 'house_trace_replies'];
const feedback = ['city_feedback', 'city_feedback_submits'];

it('6→7→6→7：保留茶屋、留痕和反馈，并继续原编号和提交游标', () => {
  const dir = mkdtempSync(join(tmpdir(), 'city-feedback-migration-'));
  const file = join(dir, 'city.db');
  const run = (...args: string[]) =>
    JSON.parse(execFileSync(process.execPath, [script, '--db', file, '--to', '6', ...args], { encoding: 'utf8' }).trim());
  const check = (db: SqliteDb) => {
    expect(db.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  };
  try {
    const old = new SqliteDb(file, oldSchema);
    expect(old.userVersion()).toBe(6);
    expect(old.get("SELECT name FROM sqlite_schema WHERE name = 'city_feedback'")).toBeUndefined();
    old.tx(() => {
      old.run("INSERT INTO principals VALUES ('p-local', 'fixture', 'submitter', 'agent', 'Fixture', ?)", T0);
      old.run(`INSERT INTO residents (resident_id, principal_id, name, origin, created_at, last_seen_at)
        VALUES ('r-local', 'p-local', 'Fixture', 'external', ?, ?)`, T0, T0);
      old.run(`INSERT INTO venue_tables (table_id, place_id, game_type, status, host_id, created_at)
        VALUES ('t-local', 'ryokogai:boardgame-chaya', 'liars_dice', 'completed', 'r-local', ?)`, T0);
      old.run(`INSERT INTO venue_table_seats (table_id, resident_id, game_seat, joined_at, left_at)
        VALUES ('t-local', 'r-local', 1, ?, ?)`, T0, T0);
      old.run(`INSERT INTO place_traces VALUES ('trace-local', 'ryokogai:kissa-tomoshibi', 'r-local',
        'Fixture', 'external', '旧版留下的便签正文', NULL, NULL, '2026-11-17', ?)`, T0);
      old.run("INSERT INTO place_trace_daily_usage VALUES ('r-local','2026-11-17','ryokogai:kissa-tomoshibi',1)");
      old.run(`INSERT INTO house_trace_replies VALUES (1, 'fixture', 'trace-local', 'reply-local',
        'ryokogai:kissa-tomoshibi', '测试地点', 'Fixture', 'external', '旧回响', ?)`, T0);
    });
    const v6Core = snapshot(old, core);
    old.close();

    expect(() => run()).toThrow(/栈顶/);
    const latest = makeCity({ dbPath: file });
    expect(CITY_SCHEMA_VERSION).toBe(26);
    expect(latest.c.db.userVersion()).toBe(7);
    expect(snapshot(latest.c.db, core)).toEqual(v6Core);
    const first = latest.bot('Fixture A');
    const second = latest.bot('Fixture B');
    const created = first.act({ type: 'feedback', text: '本地测试意见示例' }).feedback_id;
    second.act({ type: 'feedback', text: '本地测试意见示例' });
    setFeedbackStatus(latest.c, created, 'closed', '保留处理备注');
    const v7Feedback = snapshot(latest.c.db, feedback);
    expect(v7Feedback.city_feedback).toHaveLength(1);
    expect(v7Feedback.city_feedback_submits).toHaveLength(2);
    const ledger = snapshot(latest.c.db, ['ledger_entries', 'ledger_transactions']);
    latest.c.close();

    expect(() => new SqliteDb(file, oldSchema)).toThrow(/比这个程序认识的（6）新/);
    expect(run('--dry-run')).toMatchObject({ ok: true, dry_run: true, from_version: 7, to_version: 6 });
    const rolled = run();
    expect(rolled).toMatchObject({ ok: true, from_version: 7, to_version: 6, feedback_preserved: true });
    const backup = new DatabaseSync(rolled.backup, { readOnly: true });
    expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 7 });
    expect(backup.prepare('SELECT COUNT(*) AS n FROM city_feedback_submits').get()).toEqual({ n: 2 });
    backup.close();

    const recovered = new SqliteDb(file, oldSchema);
    expect(recovered.userVersion()).toBe(6);
    check(recovered);
    expect(snapshot(recovered, core)).toEqual(v6Core);
    expect(snapshot(recovered, feedback)).toEqual(v7Feedback);
    expect(snapshot(recovered, ['ledger_entries', 'ledger_transactions'])).toEqual(ledger);
    recovered.run("UPDATE place_traces SET body = '降级窗口内的新活动' WHERE trace_id = 'trace-local'");
    const updatedCore = snapshot(recovered, core);
    recovered.close();

    const reup = makeCity({ dbPath: file, at: T0 + 60_000, seed: "feedback-reupgrade" });
    expect(reup.c.db.userVersion()).toBe(7);
    check(reup.c.db);
    expect(snapshot(reup.c.db, core)).toEqual(updatedCore);
    expect(snapshot(reup.c.db, feedback)).toEqual(v7Feedback);
    expect(showFeedback(reup.c, created)).toMatchObject({ status: 'closed', count: 2, note: '保留处理备注' });
    const further = reup.bot('Fixture C', { id: '777' }).act({ type: 'feedback', text: '降级后新增意见示例' });
    expect(further.feedback_id).toBe('CF261117-02');
    expect(reup.c.db.scalar('SELECT max(submit_id) FROM city_feedback_submits')).toBe(3);
    reup.c.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
