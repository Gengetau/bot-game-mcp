/**
 * 晴空都 V2.6 · Schema v33 ↔ v34 升降级与 scripts/city-schema-downgrade.mjs --to 33 演练测试。
 *
 * 覆盖：
 *  1. 真实 v33 库启动（calendarSchemaReady / appointmentsSchemaReady 均为 false，对账全绿）→ 升级至 v34；
 *  2. 写入 v34 数据：calendar_instances、已履约/未结 appointments、进行中仅限日历期活动（kissa:jazz-listen）；
 *  3. 存在未结邀约（proposed/accepted）时，--to 33 --dry-run 必须拒绝；
 *  4. 存在进行中日历专属活动时，--to 33 --dry-run 必须拒绝；
 *  5. 排空后 --to 33 --dry-run 与正式 --to 33 执行成功：预降级备份仍为 v34，降级库 user_version=33，
 *     calendar_instances / appointments 两表及历史记录完整保留，v34 scheduled_jobs 清理干净；
 *  6. 真实 v33 引擎重开降级库对账全绿，再重升回 v34 历史数据无损且对账全绿。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localToUtc } from '../../src/core/time.js';

let activeSchemaVersion = 34;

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

import { CITY_SCHEMA_VERSION, runReconcile } from '../../src/city/index.js';
import { HOUR, MIN, makeCity } from './helpers.js';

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
  activeSchemaVersion = 34;
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('V2.6 Schema v33 ↔ v34 升降级与 --to 33 保留表降级闭环', () => {
  it('v33 → v34 → 门禁拦阻未结邀约与日历活动 → 排空降级至 v33（保留两表）→ 真实 v33 对账全绿 → 重升 v34', () => {
    expect(CITY_SCHEMA_VERSION).toBe(34);
    const dir = makeTmpDir('v26-cal-apt-downgrade-');
    const file = join(dir, 'city.db');
    const t0 = jst('2026-12-16', 19, 15); // 周三爵士夜时段

    // 1. 建立真实 v33 库
    activeSchemaVersion = 33;
    const t33 = makeCity({
      dbPath: file,
      at: t0,
      seed: 'v33-base',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    expect(t33.c.db.userVersion()).toBe(33);
    expect(t33.c.calendarSchemaReady).toBe(false);
    expect(t33.c.appointmentsSchemaReady).toBe(false);
    expect(t33.c.calendarEffective).toBe(false);
    expect(t33.c.appointmentsEffective).toBe(false);

    const a = t33.bot('降级邀约甲', { id: 'dg26_a', entry: 'ryokogai:station', stay: true });
    const b = t33.bot('降级邀约乙', { id: 'dg26_b', entry: 'ryokogai:station', stay: true });
    expect(runReconcile(t33.c, 'v33_init').ok).toBe(true);
    t33.c.close();

    // 2. 升级到 v34 并产生日历实例、1 条已取消历史邀约、1 条进行中已接受邀约、1 个进行中日历专属活动
    activeSchemaVersion = 34;
    const t34 = makeCity({
      dbPath: file,
      at: t0 + 5 * MIN,
      seed: 'v34-live',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    expect(t34.c.db.userVersion()).toBe(34);
    expect(t34.c.calendarSchemaReady).toBe(true);
    expect(t34.c.appointmentsSchemaReady).toBe(true);
    expect(t34.c.calendarEffective).toBe(true);
    expect(t34.c.appointmentsEffective).toBe(true);

    const calCountBefore = t34.c.db.scalar('SELECT COUNT(*) FROM calendar_instances');
    expect(calCountBefore).toBeGreaterThan(0);

    const botA = t34.bot('降级邀约甲', { id: 'dg26_a', entry: 'ryokogai:station', stay: true });
    const botB = t34.bot('降级邀约乙', { id: 'dg26_b', entry: 'ryokogai:station', stay: true });
    botA.act({ type: 'say', text: '先打个招呼' });
    botB.act({ type: 'say', text: '你好' });

    // 一条历史完结邀约（declined）
    const pHist = botA.act({
      type: 'propose_meet',
      to: botB.id,
      place: 'ryokogai:station',
      at_ms: jst('2026-12-16', 21, 0),
    });
    botB.act({ type: 'decline_meet', appointment_id: String(pHist.appointment_id) });

    // 一条未结邀约（accepted）
    const pOpen = botA.act({
      type: 'propose_meet',
      to: botB.id,
      place: 'ryokogai:station',
      at_ms: jst('2026-12-16', 22, 0),
    });
    botB.act({ type: 'accept_meet', appointment_id: String(pOpen.appointment_id) });

    // 一个进行中的日历专属活动（喫茶「灯」爵士夜听爵士）
    t34.c.commit(() => {
      t34.c.db.run("UPDATE residents SET in_city = 1, place_id = 'ryokogai:kissa-tomoshibi' WHERE resident_id = ?", botA.id);
    });
    expect(botA.act({ type: 'do', activity: 'kissa:jazz-listen' }).status).toBe('accepted');
    expect(runReconcile(t34.c, 'v34_live').ok).toBe(true);
    t34.c.close();

    // 3. 门禁 1：存在未结邀约时，--to 33 --dry-run 必须拒绝
    const blockedApt = spawnSync('node', [DOWNGRADE_SCRIPT, file, '--to', '33', '--dry-run'], { encoding: 'utf8' });
    expect(blockedApt.status).not.toBe(0);
    expect(blockedApt.stderr).toContain('未结清邀约');

    // 取消未结邀约，但保留进行中的日历专属活动
    const t34Step2 = makeCity({
      dbPath: file,
      at: t0 + 10 * MIN,
      seed: 'v34-drain-1',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    const botA2 = t34Step2.bot('降级邀约甲', { id: 'dg26_a', entry: 'ryokogai:station', stay: true });
    botA2.act({ type: 'cancel_meet', appointment_id: String(pOpen.appointment_id) }, 'dg26_cancel_open');
    t34Step2.c.close();

    // 4. 门禁 2：存在进行中日历专属活动时，--to 33 --dry-run 必须拒绝
    const blockedAct = spawnSync('node', [DOWNGRADE_SCRIPT, file, '--to', '33', '--dry-run'], { encoding: 'utf8' });
    expect(blockedAct.status).not.toBe(0);
    expect(blockedAct.stderr).toContain('日历专属活动');

    // 结束日历专属活动
    const t34Step3 = makeCity({
      dbPath: file,
      at: t0 + 12 * MIN,
      seed: 'v34-drain-2',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    const botA3 = t34Step3.bot('降级邀约甲', { id: 'dg26_a', entry: 'ryokogai:station', stay: true });
    botA3.act({ type: 'stop_activity' }, 'dg26_stop_jazz');
    t34Step3.c.close();

    // 5. 排空后 --to 33 --dry-run 与正式 --to 33 均通过
    const dryJson = JSON.parse(
      execFileSync('node', [DOWNGRADE_SCRIPT, file, '--to', '33', '--dry-run'], { encoding: 'utf8' }),
    );
    expect(dryJson).toMatchObject({ ok: true, dry_run: true, from_version: 34, to_version: 33 });

    const backupPath = join(dir, 'city.v34.bak.db');
    const outJson = JSON.parse(
      execFileSync('node', [DOWNGRADE_SCRIPT, file, '--to', '33', '--backup', backupPath], { encoding: 'utf8' }),
    );
    expect(outJson).toMatchObject({ ok: true, from_version: 34, to_version: 33 });
    expect(existsSync(backupPath)).toBe(true);

    // 验证预降级备份仍是 v34
    const bk = new DatabaseSync(backupPath, { readOnly: true });
    expect(Number((bk.prepare('PRAGMA user_version').get() as any).user_version)).toBe(34);
    bk.close();

    // 验证降级库回到 v33、保留两张表及历史数据、清理所有 v34 scheduled_jobs
    const after = new DatabaseSync(file, { readOnly: true });
    expect(Number((after.prepare('PRAGMA user_version').get() as any).user_version)).toBe(33);
    const preservedTables = Number(
      (
        after
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('calendar_instances','appointments')",
          )
          .get() as any
      ).n,
    );
    expect(preservedTables).toBe(2);
    expect(Number((after.prepare('SELECT count(*) AS n FROM calendar_instances').get() as any).n)).toBe(calCountBefore);
    expect(Number((after.prepare('SELECT count(*) AS n FROM appointments').get() as any).n)).toBe(2);
    expect(
      Number(
        (
          after
            .prepare(
              "SELECT count(*) AS n FROM scheduled_jobs WHERE kind IN ('calendar_tick','appointment_window_open','appointment_remind','appointment_expire','appointment_settle')",
            )
            .get() as any
        ).n,
      ),
    ).toBe(0);
    after.close();

    // 6. 真实 v33 引擎重开降级库：对账全绿
    activeSchemaVersion = 33;
    const t33Replay = makeCity({
      dbPath: file,
      at: t0 + HOUR,
      seed: 'v33-replay',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    expect(t33Replay.c.db.userVersion()).toBe(33);
    expect(t33Replay.c.calendarSchemaReady).toBe(false);
    expect(t33Replay.c.appointmentsSchemaReady).toBe(false);
    expect(runReconcile(t33Replay.c, 'v33_replay').ok).toBe(true);
    t33Replay.c.close();

    // 7. 重升回 v34：历史数据完好无损且对账全绿
    activeSchemaVersion = 34;
    const t34Again = makeCity({
      dbPath: file,
      at: t0 + 2 * HOUR,
      seed: 'v34-reupgrade',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });
    expect(t34Again.c.db.userVersion()).toBe(34);
    expect(t34Again.c.calendarSchemaReady).toBe(true);
    expect(t34Again.c.appointmentsSchemaReady).toBe(true);
    expect(t34Again.c.db.scalar('SELECT COUNT(*) FROM appointments')).toBe(2);
    expect(t34Again.c.db.scalar('SELECT COUNT(*) FROM calendar_instances')).toBeGreaterThanOrEqual(calCountBefore);
    expect(runReconcile(t34Again.c, 'v34_reupgrade').ok).toBe(true);
    t34Again.c.close();
  });
});
