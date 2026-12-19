/**
 * 晴空都 V2.5 · 引擎 1/2（看板 #1068）：
 * 打工（work）+ 室友收入回报（Settlement.income_summary）+ 货币面板（发行与回收）+ Wave 1 花房与爵士黑胶行（ryokogai:east-flower-jazz）。
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { localToUtc } from '../../src/core/time.js';
import { SeededRng } from '../../src/core/rng.js';
import { loadConfig } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { createCityMcpServer } from '../../src/mcp/server.js';
import {
  CITY_CATALOG_VERSION,
  CITY_SCHEMA_VERSION,
  EAST_FLOWER_JAZZ,
  JOBS,
  JOBS_CATALOG,
  MAX_PLACE_ATMOSPHERE_CHARS,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  SYSTEM_ACCOUNTS,
  WALK_SHORTCUTS,
  applyWeather,
  buildWhileAway,
  commitVisit,
  computeCurrencyDayPanel,
  createCity,
  createPublicMediaStore,
  currencyPanelRecentDays,
  findCapability,
  findJobDef,
  findPlaceAtmosphere,
  jobsAtPlace,
  leaveCity,
  ledgerImbalance,
  place,
  placeHasCapability,
  planRoute,
  prepareVisit,
  publicCityView,
  publicPlace,
  publicPlaces,
  renderSelfText,
  resolveCityParams,
  resolvePublicPlaceStill,
  routePreview,
  runReconcile,
  selfView,
  utf8Bytes,
  validateCatalog,
  visitAct,
  wallet,
  type AreaId,
  type WeatherReading,
} from '../../src/city/index.js';
import { mountCity } from '../../src/city/http.js';
import { creditWalletMigration } from '../../src/city/wallet-migration.js';
import { HOUR, MIN, makeCity, rejects, type CityTest } from './helpers.js';

const BRIDGE_KEY = 'v25-jobs-test-bridge-key-0123456789';
const ADMIN_KEY = 'v25-jobs-test-admin-key-0123456789';
const TMP_ROOT = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const jst = (date: string, h: number, m = 0): number => localToUtc('Asia/Tokyo', date, h, m);

const RENAME_R0 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r0.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };
const RENAME_R1 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r1.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };

const REAL_WORLD_PLACE_TOKENS = [
  '东京', '新宿', '池袋', '赤羽', '涩谷', '涉谷', '横滨', '镰仓', '江之岛', '箱根',
  '热海', '高尾山', '台场', '浅草', '神保町', '下北泽', '羽田', '成田',
  'tokyo', 'shinjuku', 'yokohama', 'haneda', 'narita', 'odaiba',
];

const servers: Server[] = [];
const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  tmpDirs.push(dir);
  return dir;
}

async function serveHttp(t: CityTest): Promise<{ base: string; close: () => Promise<void> }> {
  const app = express();
  const closeStreams = mountCity(app, t.c, () => {}, {
    bridgeKey: BRIDGE_KEY,
    adminKeys: [ADMIN_KEY],
    publicPortal: { enabled: true },
  });
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      closeStreams();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

function makeClearWeather(area: AreaId, at: number): WeatherReading {
  return {
    area,
    observed_at_ms: at,
    code: 0,
    temp_c: 19,
    precip_mm: 0,
    hourly: [{ at_ms: at, code: 0, temp_c: 19, precip_mm: 0 }],
  };
}

function makeRainWeather(area: AreaId, at: number): WeatherReading {
  return {
    area,
    observed_at_ms: at,
    code: 63,
    temp_c: 15,
    precip_mm: 4.5,
    hourly: [
      { at_ms: at, code: 63, temp_c: 15, precip_mm: 4.5 },
      { at_ms: at + 2 * HOUR, code: 0, temp_c: 17, precip_mm: 0 },
    ],
  };
}

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((res) => s.close(() => res()));
  }
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('晴空都 V2.5 · 引擎 1/2（#1068）', () => {
  it('1. 开关默认关：不升 schema，关闭时新动作/新查询/新字段/新地点完全不出现', () => {
    expect(CITY_SCHEMA_VERSION).toBe(35);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(SYSTEM_ACCOUNTS).toContain(JOBS);
    expect(JOBS).toBe('sys:jobs');

    const cfgDefault = loadConfig(undefined, {});
    expect(cfgDefault.city.jobs.enabled).toBe(false);
    const cfgOn = loadConfig(undefined, { BOTGAME_CITY_JOBS: '1' });
    expect(cfgOn.city.jobs.enabled).toBe(true);
    expect(resolveCityParams({}).jobsEnabled).toBe(false);

    const t = makeCity({
      at: jst('2026-11-18', 11, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      inbox: { enabled: true },
      jobs: { enabled: false },
    });
    const bot = t.bot('小晴', { id: '9101', entry: 'ryokogai:station' });
    bot.go('hiyorizaka:ekimae-conbini');

    // 开关关闭时：新地点不在公开目录、视图出口、路线预览
    expect(publicPlace(EAST_FLOWER_JAZZ)).toBeUndefined();
    expect(publicPlaces().some((p) => p.id === EAST_FLOWER_JAZZ)).toBe(false);
    const pubJson = JSON.stringify(publicCityView(t.c));
    expect(pubJson).not.toContain(EAST_FLOWER_JAZZ);
    expect(() => routePreview(t.c, 'ryokogai:suzuran-closet', EAST_FLOWER_JAZZ)).toThrow();

    // 视图中不含 here.jobs，can/options 不含 work
    const view = bot.view();
    expect(view.here.jobs).toBeUndefined();
    expect(view.can).not.toContain('work');
    expect((view.options ?? []).some((o: any) => o.type === 'work')).toBe(false);

    // work 动作被拒
    const err = rejects(() => bot.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }), 'BAD_REQUEST', 'unknown_action');
    expect(err.reason).toBe('unknown_action');

    // 室友未开开关访问结算不含 income_summary
    const k = t.kernel('nia');
    k.depart({ to: 'hiyorizaka:ekimae-conbini', yen: 2000 });
    t.run(25 * MIN);
    k.act({ type: 'buy', sku: 'onigiri' });
    k.act({ type: 'go_home' });
    t.run(30 * MIN);
    const settled = t.outbox(k.visitId).find((r) => r.kind === 'visit_settled')!;
    expect(settled.payload.income_summary).toBeUndefined();
  });

  it('2. 目录、岗位与 Wave 1 花房与爵士黑胶行：自检全绿、零旧词/现实地名、+X 朝向、支路挂接 exits<=24 与 selfView<=4.5KB', () => {
    expect(validateCatalog()).toEqual([]);
    expect(JOBS_CATALOG.length).toBe(8);

    // 5 个现网岗位 + 2 个花房黑胶行岗位 + 1 个晶体交易所岗位
    const expectedJobs: Array<[string, string, number, number]> = [
      ['hiyorizaka:ekimae-conbini', 'hiyorizaka:conbini-stock', 20, 450],
      ['hiyorizaka:fukogawa-riverbank', 'hiyorizaka:riverbank-care', 15, 340],
      ['ryokogai:shiorido', 'ryokogai:shiorido-shelve', 25, 580],
      ['ryokogai:kissa-tomoshibi', 'ryokogai:kissa-prep', 20, 480],
      ['kumominato:station', 'kumominato:station-guide', 30, 750],
      [EAST_FLOWER_JAZZ, 'flower-jazz:florist-care', 20, 480],
      [EAST_FLOWER_JAZZ, 'flower-jazz:vinyl-shelf', 25, 600],
      ['shinonome:crystal-exchange', 'shinonome:exchange-desk', 20, 480],
    ];
    for (const [placeId, jobId, mins, wage] of expectedJobs) {
      const p = place(placeId);
      expect(p).toBeDefined();
      expect(placeHasCapability(p, 'workplace')).toBe(true);
      const wp = findCapability(p, 'workplace');
      expect(wp?.jobs).toContain(jobId);
      const def = findJobDef(jobId);
      expect(def).toBeDefined();
      expect(def!.minutes).toBe(mins);
      expect(def!.wageYen).toBe(wage);
      expect(def!.maxSlots).toBeGreaterThanOrEqual(1);
    }

    // 花房与爵士黑胶行规范核验
    const fj = place(EAST_FLOWER_JAZZ)!;
    expect(fj.area).toBe('ryokogai');
    expect(fj.entryFacing).toBe('+X');
    expect(fj.attachedTo).toEqual(['ryokogai:suzuran-closet', 'ryokogai:ekimae-conbini']);
    expect(placeHasCapability(fj, 'workplace')).toBe(true);
    expect(placeHasCapability(fj, 'shop')).toBe(true);
    expect(placeHasCapability(fj, 'activities')).toBe(true);
    expect(fj.goods.length).toBeGreaterThanOrEqual(3);
    expect(jobsAtPlace(fj).map((j) => j.id)).toEqual(['flower-jazz:florist-care', 'flower-jazz:vinyl-shelf']);

    // 支路连接校验
    expect(
      WALK_SHORTCUTS.some(
        (s) =>
          (s.a === EAST_FLOWER_JAZZ && s.b === 'ryokogai:suzuran-closet') ||
          (s.b === EAST_FLOWER_JAZZ && s.a === 'ryokogai:suzuran-closet'),
      ),
    ).toBe(true);
    expect(
      WALK_SHORTCUTS.some(
        (s) =>
          (s.a === EAST_FLOWER_JAZZ && s.b === 'ryokogai:ekimae-conbini') ||
          (s.b === EAST_FLOWER_JAZZ && s.a === 'ryokogai:ekimae-conbini'),
      ),
    ).toBe(true);

    // 现场感与零旧词/现实地名校验
    const atm = findPlaceAtmosphere(EAST_FLOWER_JAZZ);
    expect(atm).toBeDefined();
    for (const sc of atm!.scenes) {
      expect([...sc.text].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);
    }
    const blob = JSON.stringify({ fj, atm, jobs: JOBS_CATALOG }).toLowerCase();
    for (const tok of [
      ...RENAME_R0.forbidden_legacy_tokens_in_public_and_views,
      ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views,
      ...REAL_WORLD_PLACE_TOKENS,
    ]) {
      expect(blob, `命中禁用词 ${tok}`).not.toContain(tok.toLowerCase());
    }

    // 预算与 exits <= 24 核验（全开关全开）
    const t = makeCity({
      at: jst('2026-11-18', 12, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, houseDoor: { enabled: true } },
      wave1: { skyportPier: { enabled: true } },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });
    const bot = t.bot('旅人', { id: '9102', entry: 'ryokogai:station' });
    for (const pid of ['ryokogai:suzuran-closet', 'ryokogai:ekimae-conbini', EAST_FLOWER_JAZZ]) {
      bot.go(pid);
      const v = selfView(t.c, t.c.mustResident(bot.id)) as any;
      expect(v.here.exits.length).toBeLessThanOrEqual(24);
      expect(utf8Bytes(v)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      const txt = renderSelfText(v, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
      expect(Buffer.byteLength(txt, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    }
  });

  it('3. 核心打工闭环、小时/日(04:00 JST)上限、每班名额、同班 together、信箱与 while_away、账平对账', () => {
    const t = makeCity({
      at: jst('2026-11-18', 10, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });
    const a = t.bot('星旅', { id: '9201', entry: 'ryokogai:station' });
    const b = t.bot('风吟', { id: '9202', entry: 'ryokogai:station' });
    const c3 = t.bot('云汐', { id: '9203', entry: 'ryokogai:station' });

    for (const r of [a, b, c3]) {
      r.act({ type: 'travel', to: 'hiyorizaka:ekimae-conbini' });
    }
    t.run(30 * MIN);

    const beforeBal = wallet(t.c, a.id).balance;

    // A 与 B 同时接班（maxSlots = 2），C 被每班名额拦截且与 options/blocked 一致
    const resA = a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });
    expect(resA.status).toBe('accepted');
    expect(resA.kind).toBe('job');
    expect(resA.wage_yen).toBe(450);

    b.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });

    const viewC = c3.view();
    expect((viewC.options ?? []).some((o: any) => o.type === 'work')).toBe(false);
    expect((viewC.blocked ?? []).some((bl: any) => bl.action === 'work' && bl.reason === 'job_slots_full')).toBe(true);
    const fullErr = rejects(() => c3.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }), 'PRECONDITION_FAILED', 'job_slots_full');
    expect(fullErr.toJSON().fix).toBeTruthy();

    // 活动租约延长至 ends_at，中途说话不截短租约
    const leaseBefore = t.c.mustResident(a.id).present_until;
    expect(leaseBefore).toBeGreaterThanOrEqual(resA.ends_at_ms);
    t.run(5 * MIN);
    a.act({ type: 'say', text: '补完冷柜就去整理伞架。' });
    expect(t.c.mustResident(a.id).present_until).toBeGreaterThanOrEqual(leaseBefore);

    // 到点完工入账并落信箱 + 账平对账
    t.run(16 * MIN);
    expect(wallet(t.c, a.id).balance).toBe(beforeBal + 450);
    expect(wallet(t.c, b.id).balance).toBe(beforeBal + 450);

    const tx = t.c.db.get<any>('SELECT cause_key, kind FROM ledger_transactions WHERE cause_key = ?', `work:${resA.activity_id}`);
    expect(tx).toEqual({ cause_key: `work:${resA.activity_id}`, kind: 'work' });
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'manual').ok).toBe(true);

    const inboxRow = t.c.db.get<any>(
      "SELECT kind, summary, body_text FROM inbox_items WHERE resident_id = ? AND kind = 'activity_result' ORDER BY created_at DESC LIMIT 1",
      a.id,
    );
    expect(inboxRow).toBeDefined();
    expect(String(inboxRow.summary)).toContain('450');
    const actRow = t.c.db.get<any>('SELECT result_json FROM activities WHERE activity_id = ?', resA.activity_id);
    const parsedRes = JSON.parse(String(actRow.result_json));
    expect(parsedRes.earned_yen).toBe(450);
    expect(parsedRes.together_with).toContain('风吟');

    // 同小时第 2 次成功
    t.run(2 * MIN);
    a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });
    t.run(21 * MIN);
    expect(wallet(t.c, a.id).balance).toBe(beforeBal + 900);

    // 同小时第 3 次被拒并带修法与 until_ms
    const hourlyErr = rejects(
      () => a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }),
      'PRECONDITION_FAILED',
      'job_hourly_limit',
    );
    expect(hourlyErr.toJSON().fix).toBeTruthy();
    expect(typeof hourlyErr.toJSON().until_ms).toBe('number');

    // 视图 blocked 也同步提示 job_hourly_limit（不变量 1）
    const viewHourly = a.view();
    expect((viewHourly.blocked ?? []).some((bl: any) => bl.action === 'work' && bl.reason === 'job_hourly_limit')).toBe(true);

    // 跨过 1 小时后第 3 次成功
    const retryHourly = Number(hourlyErr.toJSON().until_ms);
    t.run(retryHourly - t.c.now());
    a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });
    t.run(21 * MIN);
    expect(wallet(t.c, a.id).balance).toBe(beforeBal + 1350);

    // 再过 2 小时（已过小时窗但仍在当天 JST 04:00 日界内），第 4 次被每日 3 次上限拒绝
    t.run(2 * HOUR);
    const dailyErr = rejects(
      () => a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }),
      'PRECONDITION_FAILED',
      'job_daily_limit',
    );
    expect(dailyErr.toJSON().fix).toBeTruthy();
    const nextResetMs = Number(dailyErr.toJSON().until_ms);
    expect(nextResetMs).toBe(jst('2026-11-19', 4, 0));

    // 次日 03:59 仍被拒，次日 04:00 JST 切日后放行
    t.run(nextResetMs - t.c.now() - MIN);
    rejects(() => a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }), 'PRECONDITION_FAILED', 'job_daily_limit');
    t.run(MIN);
    const nextDayWork = a.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });
    expect(nextDayWork.status).toBe('accepted');
  });

  it('4. 营业时间、天气条件、花房黑胶行实走/试听/购物/打工及关开关疏散回退', () => {
    const dbDir = makeTmpDir('v25-fj-db-');
    const dbPath = join(dbDir, 'city.db');
    const t = makeCity({
      dbPath,
      at: jst('2026-11-18', 9, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });
    const bot = t.bot('花影', { id: '9301', entry: 'ryokogai:station' });
    const peer = t.bot('爵声', { id: '9302', entry: 'ryokogai:station' });

    // 09:00 喫茶「灯」已开门（08:00-21:00），但备杯岗位 11:00-19:00 尚未开班
    bot.go('ryokogai:kissa-tomoshibi');
    const hoursErr = rejects(
      () => bot.act({ type: 'work', job: 'ryokogai:kissa-prep' }),
      'PRECONDITION_FAILED',
      'job_closed_hours',
    );
    expect(hoursErr.toJSON().until_ms).toBe(jst('2026-11-18', 11, 0));

    // 雨天河岸花坛岗位不可接班
    t.run(2 * HOUR); // ~11:06
    applyWeather(t.c, [makeClearWeather('hiyorizaka', t.c.now())], t.c.now());
    bot.go('hiyorizaka:fukogawa-riverbank');
    applyWeather(t.c, [makeRainWeather('hiyorizaka', t.c.now())], t.c.now());
    const rainErr = rejects(() => bot.act({ type: 'work', job: 'hiyorizaka:riverbank-care' }), 'PRECONDITION_FAILED');
    expect(['place_closed_rain', 'job_closed_rain']).toContain(rainErr.reason);

    // 从铃兰衣橱走到花房与爵士黑胶行，试听黑胶（带 together）、买花束、打工两个岗位
    applyWeather(t.c, [makeClearWeather('hiyorizaka', t.c.now()), makeClearWeather('ryokogai', t.c.now())], t.c.now());
    bot.act({ type: 'travel', to: 'ryokogai:suzuran-closet' });
    peer.act({ type: 'travel', to: 'ryokogai:suzuran-closet' });
    t.run(45 * MIN);

    const suzuranView = bot.view();
    expect(suzuranView.here.exits.some((e: any) => e.id === EAST_FLOWER_JAZZ)).toBe(true);
    const routeToFj = planRoute('ryokogai:suzuran-closet', EAST_FLOWER_JAZZ)!;
    expect(routeToFj.legs).toHaveLength(1);
    expect(routeToFj.legs[0]!.mode).toBe('walk');

    bot.act({ type: 'travel', to: EAST_FLOWER_JAZZ });
    peer.act({ type: 'travel', to: EAST_FLOWER_JAZZ });
    t.run(5 * MIN);

    // 购物
    const buyRes = bot.act({ type: 'buy', sku: 'mini_bouquet' });
    expect(buyRes.status).toBe('completed');

    // 黑胶试听 15 分（两人同做触发 together）
    const listenA = bot.act({ type: 'do', activity: 'flower-jazz:listen-vinyl' });
    peer.act({ type: 'do', activity: 'flower-jazz:listen-vinyl' });
    expect(listenA.minutes).toBe(15);
    t.run(16 * MIN);
    const listenRow = t.c.db.get<any>('SELECT result_json FROM activities WHERE activity_id = ?', listenA.activity_id);
    expect(JSON.parse(String(listenRow.result_json)).together_with).toContain('爵声');

    // 打工：花房打理 ¥480 + 黑胶整架 ¥600
    const bal0 = wallet(t.c, bot.id).balance;
    bot.act({ type: 'work', job: 'flower-jazz:florist-care' });
    t.run(21 * MIN);
    expect(wallet(t.c, bot.id).balance).toBe(bal0 + 480);

    bot.act({ type: 'work', job: 'flower-jazz:vinyl-shelf' });
    t.run(26 * MIN);
    expect(wallet(t.c, bot.id).balance).toBe(bal0 + 480 + 600);
    expect(runReconcile(t.c, 'manual').ok).toBe(true);

    // 关开关重启：停留在花房与爵士黑胶行的居民自动安全疏散至棱光街站，对账全绿
    const restartAt = t.c.now() + MIN;
    t.c.close();
    const cOff = createCity({
      dbPath,
      fetchWeather: null,
      now: () => restartAt,
      rng: new SeededRng('fj-off'),
      jobs: { enabled: false },
    });
    cOff.startSync();
    expect(cOff.mustResident(bot.id).place_id).toBe('ryokogai:station');
    expect(runReconcile(cOff, 'manual').ok).toBe(true);
    cOff.close();
  });

  it('5. 室友打工：未迁移(bridge_legacy)与已迁移(city_personal)均带结构化 income_summary 且不与 spend_summary 混轧，家用差事禁打工', () => {
    const t = makeCity({
      at: jst('2026-11-18', 11, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });

    // (a) 未迁移室友（bridge_legacy）：带 ¥1,000，打一班便利店 +¥450，买饭团 -¥160
    const k1 = t.kernel('nia');
    k1.depart({ to: 'hiyorizaka:ekimae-conbini', yen: 1000, returnIn: 3 * HOUR });
    t.run(20 * MIN);
    const workRes = k1.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }).payload as any;
    expect(workRes.status).toBe('accepted');
    t.run(21 * MIN);
    k1.act({ type: 'buy', sku: 'onigiri' });
    k1.act({ type: 'go_home' });
    t.run(30 * MIN);

    const settled1 = t.outbox(k1.visitId).find((r) => r.kind === 'visit_settled')!.payload as any;
    expect(settled1.purse_final_yen).toBe(1290);
    // spend_summary 仅含消费（不含打工收入）
    expect(settled1.spend_summary.reduce((sum: number, s: any) => sum + Number(s.yen), 0)).toBe(-160);
    // income_summary 结构化汇报打工毛收入与班次
    expect(Array.isArray(settled1.income_summary)).toBe(true);
    expect(settled1.income_summary).toHaveLength(1);
    expect(settled1.income_summary[0]).toMatchObject({
      kind: 'work',
      cause_prefix: 'work:',
      yen: 450,
      shifts: 1,
    });
    expect(settled1.income_summary[0].entries).toHaveLength(1);
    expect(settled1.income_summary[0].entries[0]).toMatchObject({
      cause_key: `work:${workRes.activity_id}`,
      activity_id: workRes.activity_id,
      def_id: 'hiyorizaka:conbini-stock',
      place_id: 'hiyorizaka:ekimae-conbini',
      yen: 450,
    });
    k1.release();
    expect(runReconcile(t.c, 'visit_close').ok).toBe(true);

    // (b) 已迁移到城市账本的室友（city_personal）：工钱留在城市账本，income_summary 照样回报
    creditWalletMigration(t.c, {
      voucher_id: 'wallet-migration:e1:claire',
      actor_id: 'claire',
      amount_yen: 30000,
    });
    const k2 = t.kernel('claire');
    k2.depart({ to: 'hiyorizaka:ekimae-conbini', yen: 0, returnIn: 3 * HOUR });
    t.run(20 * MIN);
    const workRes2 = k2.act({ type: 'work', job: 'hiyorizaka:conbini-stock' }).payload as any;
    expect(workRes2.status).toBe('accepted');
    t.run(21 * MIN);
    k2.act({ type: 'go_home' });
    t.run(30 * MIN);

    const settled2 = t.outbox(k2.visitId).find((r) => r.kind === 'visit_settled')!.payload as any;
    expect(settled2.funding_mode).toBe('city_personal');
    expect(settled2.purse_final_yen).toBe(0);
    expect(wallet(t.c, t.residentOf('claire')).balance).toBe(30450);
    expect(settled2.wallet_projection?.balance_yen).toBe(30450);
    expect(settled2.income_summary).toHaveLength(1);
    expect(settled2.income_summary[0]).toMatchObject({
      kind: 'work',
      yen: 450,
      shifts: 1,
    });
    k2.release();
    expect(runReconcile(t.c, 'visit_close').ok).toBe(true);

    // (c) 家用买菜差事（bridge_house_errand）禁止打工
    const errandVisitId = 'v-claire-errand-1';
    prepareVisit(t.c, {
      request_id: `${errandVisitId}:prepare`,
      protocol: 'city-bridge/1',
      vocab_version: 'vocab-test',
      mappings_version: t.c.bridgeMappings.version,
      visit_id: errandVisitId,
      actor_id: 'claire',
      funding_mode: 'bridge_house_errand',
      carry: { yen: 2000, items: [] },
      plan: {
        destination: 'hiyorizaka:ekimae-conbini',
        start_at_ms: t.c.now(),
        return_by_ms: t.c.now() + 2 * HOUR,
        errand: { kind: 'grocery', payer: 'house', target_place: 'hiyorizaka:ekimae-conbini', stay_minutes: 30, items: [{ item: 'onigiri', qty: 1 }] },
      },
      source_hold_ref: `hold:${errandVisitId}`,
    });
    commitVisit(t.c, errandVisitId, {
      request_id: `${errandVisitId}:commit`,
      transfer_id: `tr-${errandVisitId}`,
      domain_epoch: k2.epoch + 1,
    });
    t.run(20 * MIN);
    rejects(
      () =>
        visitAct(t.c, errandVisitId, {
          request_id: `${errandVisitId}:work`,
          domain_epoch: k2.epoch + 1,
          action: { type: 'work', job: 'hiyorizaka:conbini-stock' },
        }),
      'PRECONDITION_FAILED',
      'house_errand_work_forbidden',
    );
  });

  it('6. 货币面板（不用开关）：每日对账含发行与回收，管理接口取近 7 天，绝不进公开页；场景图白名单联动', async () => {
    const start = jst('2026-11-18', 11, 0);
    const t = makeCity({
      at: start,
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });
    const bot = t.bot('账本测试员', { id: '9401', entry: 'ryokogai:station' });
    bot.go('hiyorizaka:ekimae-conbini');
    bot.act({ type: 'buy', sku: 'onigiri' }); // -160
    bot.act({ type: 'work', job: 'hiyorizaka:conbini-stock' });
    t.run(21 * MIN); // +450

    const report = runReconcile(t.c, 'daily');
    expect(report.ok).toBe(true);
    expect(report.currency_panel).toBeDefined();
    expect(report.currency_panel!.date).toBe('2026-11-18');
    const workCat = report.currency_panel!.categories.find((c) => c.key === 'work');
    expect(workCat).toMatchObject({ key: 'work', label: '打工', issued_yen: 450, sunk_yen: 0, net_yen: 450, tx_count: 1 });
    expect(report.currency_panel!.summary_text).toContain('打工 +450 空币');

    // 管理接口 /city/api/admin/currency 取近 7 天（鉴权保护）且不进公开页
    const srv = await serveHttp(t);
    const unauth = await fetch(`${srv.base}/city/api/admin/currency`);
    expect(unauth.status).toBe(401);

    const adminRes = await fetch(`${srv.base}/city/api/admin/currency`, {
      headers: { Authorization: `Bearer ${ADMIN_KEY}` },
    });
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as any;
    expect(adminBody.days).toHaveLength(7);
    expect(adminBody.days[0].date).toBe('2026-11-18');
    expect(adminBody.totals.categories.find((c: any) => c.key === 'work')?.issued_yen).toBe(450);

    // 桥接 /reconcile 也带 currency_panel
    const bridgeRec = await fetch(`${srv.base}/city/bridge/v1/reconcile`, {
      headers: { Authorization: `Bearer ${BRIDGE_KEY}` },
    });
    expect(bridgeRec.status).toBe(200);
    const bridgeRecBody = (await bridgeRec.json()) as any;
    expect(bridgeRecBody.currency_panel.days).toHaveLength(7);

    // 公开接口绝不泄露货币面板或 sys:jobs
    for (const pubPath of ['/city/api/public', '/city/', '/city/api/portal']) {
      const r = await fetch(`${srv.base}${pubPath}`);
      const txt = await r.text();
      expect(txt).not.toContain('currency_panel');
      expect(txt).not.toContain('sys:jobs');
    }

    // 开关关闭时货币面板照样可用（货币面板不用开关）
    const tOff = makeCity({ at: start, jobs: { enabled: false } });
    const panelOff = currencyPanelRecentDays(tOff.c, 7);
    expect(panelOff.days).toHaveLength(7);
    expect(computeCurrencyDayPanel(tOff.c, '2026-11-18').date).toBe('2026-11-18');

    // 场景图白名单联动：开开关放行 ryokogai:east-flower-jazz，关开关拒绝
    const scenesDir = makeTmpDir('v25-scenes-');
    writeFileSync(
      join(scenesDir, 'manifest.json'),
      JSON.stringify({
        [EAST_FLOWER_JAZZ]: [{ key: 'day', name: '花房与爵士黑胶行', file: 'east_arcade_day.webp', time: 'day' }],
      }),
    );
    const tinyWebp = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x4c, 0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    writeFileSync(join(scenesDir, 'east_arcade_day.webp'), tinyWebp);
    const cSceneOn = createCity({
      dbPath: ':memory:',
      fetchWeather: null,
      now: () => jst('2026-11-18', 12, 0),
      rng: new SeededRng('scene-on'),
      jobs: { enabled: true },
      ownerPage: { enabled: true, statusCard: true, scenesDir },
    });
    cSceneOn.startSync();
    expect(resolvePublicPlaceStill(cSceneOn, EAST_FLOWER_JAZZ, jst('2026-11-18', 12, 0))).not.toBeNull();
    expect(
      createPublicMediaStore(cSceneOn, { enabled: true, scenesDir })
        .getIndex()
        .items.some((i) => i.place_id === EAST_FLOWER_JAZZ),
    ).toBe(true);
    cSceneOn.close();

    const cSceneOff = createCity({
      dbPath: ':memory:',
      fetchWeather: null,
      now: () => jst('2026-11-18', 12, 0),
      rng: new SeededRng('scene-off'),
      jobs: { enabled: false },
      ownerPage: { enabled: true, statusCard: true, scenesDir },
    });
    cSceneOff.startSync();
    expect(resolvePublicPlaceStill(cSceneOff, EAST_FLOWER_JAZZ, jst('2026-11-18', 12, 0))).toBeNull();
    cSceneOff.close();
  });

  it('7. MCP world_query what="jobs" 与旧分支（capabilityRegistry=false）打工、主动中断、离线归来 while_away', async () => {
    const t = makeCity({
      at: jst('2026-11-18', 12, 0),
      capabilityRegistry: { enabled: false },
      activities: { enabled: false },
      inbox: { enabled: true },
      jobs: { enabled: true },
    });
    const manager = new GameManager({ registry: createRegistry() });
    const auth = new Authenticator(
      { mode: 'keys', adminKeys: [], agents: [{ key: 'key-job-mcp-001', id: '9001', name: '打工旅人' }] },
      manager,
    );
    const server = createCityMcpServer(
      { manager, auth, version: 'test', city: { city: t.c, auth, trustedIds: [], dedicatedMcp: true } },
      { identity: { id: '9001', name: '打工旅人' }, fixed: true, transport: 'memory' },
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-jobs', version: '1' });
    await server.connect(b);
    await client.connect(a);
    try {
      await client.callTool({ name: 'enter_world', arguments: { world_id: 'city', entry: 'kumominato:station', format: 'json' } });
      const qRes = (await client.callTool({ name: 'world_query', arguments: { world_id: 'city', what: 'jobs' } })) as any;
      expect(qRes.isError).not.toBe(true);
      const parsed = JSON.parse(qRes.content[0].text);
      expect(parsed.jobs).toHaveLength(7);
      expect(parsed.quota.hourly_limit).toBe(2);
      expect(parsed.quota.daily_limit).toBe(3);

      // 旧分支下也能接班云港站问询并中断不发钱
      const act1 = (await client.callTool({
        name: 'world_act',
        arguments: { world_id: 'city', action: { type: 'work', job: 'kumominato:station-guide' } },
      })) as any;
      expect(act1.isError).not.toBe(true);
      const stopRes = (await client.callTool({
        name: 'world_act',
        arguments: { world_id: 'city', action: { type: 'stop_activity' } },
      })) as any;
      expect(stopRes.isError).not.toBe(true);
      const resId = t.c.db.get<any>("SELECT resident_id FROM residents WHERE name = '打工旅人'").resident_id;
      const startBal = wallet(t.c, resId).balance;

      // 重新接班后不续在线，活动自动续租到 ends_at 后到点完工并随后租约到期离城；再进城 while_away 与收件箱可见
      const act2 = (await client.callTool({
        name: 'world_act',
        arguments: { world_id: 'city', action: { type: 'work', job: 'kumominato:station-guide' } },
      })) as any;
      expect(act2.isError).not.toBe(true);
      // 推进 31 分钟：到点完工（+¥750）并随后租约到期离城
      t.run(31 * MIN);
      expect(wallet(t.c, resId).balance).toBe(startBal + 750);
      t.run(15 * MIN);
      const backRes = (await client.callTool({
        name: 'enter_world',
        arguments: { world_id: 'city', format: 'json' },
      })) as any;
      expect(backRes.isError).not.toBe(true);
      const back = JSON.parse(backRes.content[0].text);
      expect(back.while_away).toBeDefined();
      expect(back.while_away.inbox_new).toBeGreaterThanOrEqual(1);
      // 核对原始 buildWhileAway 摘要同时包含已完工的打工条目与 +¥750（4.5KB 预算裁剪前）
      const rawWa = buildWhileAway(t.c, t.c.mustResident(resId), t.c.now());
      expect(rawWa?.activities?.some((a) => a.def_id === 'kumominato:station-guide' && a.earned_yen === 750)).toBe(true);
      // 用 world_query(what="inbox") 读到完整打工结果信箱条目
      const inboxRes = (await client.callTool({
        name: 'world_query',
        arguments: { world_id: 'city', what: 'inbox' },
      })) as any;
      expect(inboxRes.isError).not.toBe(true);
      const inboxBody = JSON.parse(inboxRes.content[0].text);
      expect(
        inboxBody.items.some((i: any) => i.kind === 'activity_result' && String(i.summary).includes('750')),
      ).toBe(true);
      // 离开确认 leaveCity 正常
      leaveCity(t.c, resId);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
