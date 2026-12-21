/**
 * 晴空都 Wave 1 第一块（看板 #877）：云港飞艇栈桥（kumominato:skyport-pier）专项测试。
 *
 * 覆盖：
 *  1. 开关默认关（city.wave1.skyportPier.enabled / BOTGAME_CITY_WAVE1_SKYPORT_PIER）与配置覆盖；
 *  2. 开关关着时：目录、出口、selfView、文字视图、地图/公开快照、桥接目录、路线、留痕点逐字节不变；
 *  3. 目录元数据与红线：单地点并入南侧音乐翼、仅 activities + trace_spot（无 stamp_desk/商店/工位）、零现实/旧词、V2.3 现场感；
 *  4. 拓扑与预算锁死：只双向接 kumominato:station 与 kumominato:southern-terrace，三处 exits <= 24、selfView <= 4.5 KB、text <= 1.5 KB；
 *  5. 开关开着时：地点出现、能走进去（含旧分支与能力注册表分支）、3 项活动可做且同做触发 together、留痕可写可读、室友可到访、关开关重启安全回退。
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import { SeededRng } from '../../src/core/rng.js';
import { loadConfig } from '../../src/config.js';
import {
  ACTIVITIES,
  MAX_PLACE_ATMOSPHERE_CHARS,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  TRACE_SPOTS,
  WALK_SHORTCUTS,
  activitiesAtPlace,
  applyWeather,
  cityCommand,
  cityPulseView,
  createCity,
  enterCity,
  findCapability,
  findPlaceAtmosphere,
  isTraceSpot,
  leaveCity,
  place,
  placeHasCapability,
  planRoute,
  publicCityView,
  publicPlace,
  publicPlaces,
  renderSelfText,
  resolveCityParams,
  routePreview,
  runReconcile,
  selfView,
  stationStampAtPlace,
  utf8Bytes,
  validateCatalog,
  visitAct,
  type WeatherReading,
} from '../../src/city/index.js';
import { mountCity, renderCityPage } from '../../src/city/http.js';
import { HOUR, MIN, T0, makeCity, rejects, type CityTest } from './helpers.js';

const SKYPORT_PIER = 'kumominato:skyport-pier';
const BRIDGE_KEY = 'wave1-skyport-test-bridge-key-0123456789';
const TMP_ROOT = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const RENAME_R0 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r0.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };
const RENAME_R1 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r1.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };

const REAL_WORLD_PLACE_TOKENS = [
  '东京',
  '新宿',
  '池袋',
  '赤羽',
  '涩谷',
  '涉谷',
  '横滨',
  '镰仓',
  '江之岛',
  '箱根',
  '热海',
  '高尾山',
  '台场',
  '浅草',
  '神保町',
  '下北泽',
  '羽田',
  '成田',
  'tokyo',
  'shinjuku',
  'yokohama',
  'haneda',
  'narita',
  'odaiba',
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
  const closeStreams = mountCity(app, t.c, () => {}, { bridgeKey: BRIDGE_KEY });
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

function setWeatherAll(t: CityTest, spec: { code: number; temp_c?: number; precip_mm?: number }, at: number = t.clock.t): void {
  const readings: WeatherReading[] = (['hiyorizaka', 'ryokogai', 'kumominato'] as const).map((area) => ({
    area,
    observed_at_ms: at,
    code: spec.code,
    temp_c: spec.temp_c ?? 18,
    precip_mm: spec.precip_mm ?? (spec.code >= 51 ? 2.0 : 0),
    hourly: [
      { at_ms: at, code: spec.code, temp_c: spec.temp_c ?? 18, precip_mm: spec.precip_mm ?? (spec.code >= 51 ? 2.0 : 0) },
      { at_ms: at + 2 * HOUR, code: spec.code, temp_c: spec.temp_c ?? 18, precip_mm: spec.precip_mm ?? (spec.code >= 51 ? 2.0 : 0) },
    ],
  }));
  applyWeather(t.c, readings, at);
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((res) => s.close(() => res()));
  }
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 1 云港飞艇栈桥：配置开关与关开关逐字节不变', () => {
  it('city.wave1.skyportPier.enabled 默认关，支持配置与环境变量 BOTGAME_CITY_WAVE1_SKYPORT_PIER 覆盖', () => {
    const defCfg = loadConfig(undefined, {});
    expect(defCfg.city.wave1).toEqual({ skyportPier: { enabled: false }, hiyorizakaBatch2: { enabled: false } });
    expect(resolveCityParams({}).wave1SkyportPierEnabled).toBe(false);

    expect(loadConfig(undefined, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: '1' }).city.wave1.skyportPier.enabled).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: 'true' }).city.wave1.skyportPier.enabled).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: '0' }).city.wave1.skyportPier.enabled).toBe(false);
    expect(loadConfig(undefined, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: 'false' }).city.wave1.skyportPier.enabled).toBe(false);
  });

  it('关着时目录、出口、selfView、文字视图、地图页、公开快照与桥接目录均不含新地点且与显式关逐字节一致', async () => {
    expect(publicPlaces()).toHaveLength(35);
    expect(publicPlace(SKYPORT_PIER)).toBeUndefined();
    expect(publicPlace(SKYPORT_PIER, { includeHousing: true, includeHouseDoor: true })).toBeUndefined();
    expect(publicPlace(SKYPORT_PIER, { includeSkyportPier: true })?.id).toBe(SKYPORT_PIER);

    expect(TRACE_SPOTS.map((s) => s.placeId)).not.toContain(SKYPORT_PIER);
    expect(isTraceSpot(SKYPORT_PIER)).toBe(false);
    expect(isTraceSpot(SKYPORT_PIER, { includeHousing: true })).toBe(false);
    expect(isTraceSpot(SKYPORT_PIER, { includeSkyportPier: true })).toBe(true);

    // createCity() 不带 wave1 入参默认关闭（不受外部测试环境变量影响）
    const cRawDefault = createCity({
      dbPath: ':memory:',
      now: () => T0,
      rng: new SeededRng('w1-raw-default'),
      fetchWeather: null,
    });
    cRawDefault.startSync();
    expect(cRawDefault.wave1SkyportPierEffective).toBe(false);
    expect((publicCityView(cRawDefault) as any).areas.flatMap((a: any) => a.places)).toHaveLength(35);
    cRawDefault.close();

    const tDefault = makeCity({
      at: T0,
      seed: 'w1-off-parity',
      wave1: { skyportPier: { enabled: false } },
    });
    const tExplicitOff = makeCity({
      at: T0,
      seed: 'w1-off-parity',
      params: { wave1SkyportPierEnabled: false },
    });
    expect(tDefault.c.wave1SkyportPierEffective).toBe(false);
    expect(tExplicitOff.c.wave1SkyportPierEffective).toBe(false);

    const b1 = tDefault.bot('守旧客', { entry: 'kumominato:station' });
    const b2 = tExplicitOff.bot('守旧客', { entry: 'kumominato:station' });
    const stripCursor = (v: Record<string, unknown>) => {
      const { cursor: _c, ...rest } = v;
      return rest;
    };
    const stripTextCursor = (txt: string) => txt.replace(/"cursor":"[^"]+"/g, '"cursor":"<hmac>"');

    // 公开快照、HTML 地图页、云港站 selfView & 文字视图、露台 selfView & 文字视图全部逐字节一致（仅剔除每库随机 stream_secret 生成的 cursor HMAC）
    const pub1 = JSON.stringify(publicCityView(tDefault.c));
    const pub2 = JSON.stringify(publicCityView(tExplicitOff.c));
    expect(pub1).toBe(pub2);
    expect(pub1).not.toContain(SKYPORT_PIER);
    expect(pub1).not.toContain('云港飞艇栈桥');
    expect((publicCityView(tDefault.c) as any).areas.find((a: any) => a.id === 'kumominato').places.map((p: any) => p.id)).toEqual([
      'kumominato:station',
      'kumominato:south-conbini',
      'kumominato:southern-terrace',
      'kumominato:muginohi',
      'kumominato:kamitsuki',
      'kumominato:lumiere-atelier',
      'kumominato:velours-intime',
      'kumominato:kumokaidan',
      'kumominato:shiobako',
    ]);

    const html1 = renderCityPage(tDefault.c);
    const html2 = renderCityPage(tExplicitOff.c);
    expect(html1).toBe(html2);
    expect(html1).not.toContain('云港飞艇栈桥');

    const vStation1 = JSON.stringify(stripCursor(b1.view()));
    const vStation2 = JSON.stringify(stripCursor(b2.view()));
    expect(vStation1).toBe(vStation2);
    expect(vStation1).not.toContain(SKYPORT_PIER);
    expect(stripTextCursor(renderSelfText(b1.view()))).toBe(stripTextCursor(renderSelfText(b2.view())));

    b1.go('kumominato:southern-terrace');
    b2.go('kumominato:southern-terrace');
    const vTerrace1 = JSON.stringify(stripCursor(b1.view()));
    const vTerrace2 = JSON.stringify(stripCursor(b2.view()));
    expect(vTerrace1).toBe(vTerrace2);
    expect(vTerrace1).not.toContain(SKYPORT_PIER);
    expect(stripTextCursor(renderSelfText(b1.view()))).toBe(stripTextCursor(renderSelfText(b2.view())));

    // 关开关时尝试 travel、routePreview、桥接 prepareVisit 全部报 no_such_place
    rejects(() => b1.act({ type: 'travel', to: SKYPORT_PIER }), 'NOT_FOUND', 'no_such_place');
    rejects(() => b1.act({ type: 'travel', to: '云港飞艇栈桥' }), 'NOT_FOUND', 'no_such_place');
    rejects(() => routePreview(tDefault.c, 'kumominato:station', SKYPORT_PIER), 'NOT_FOUND', 'no_such_place');
    rejects(() => routePreview(tDefault.c, 'kumominato:station', '云港飞艇栈桥'), 'NOT_FOUND', 'no_such_place');

    const k = tDefault.kernel('nia');
    rejects(() => k.depart({ yen: 5000, to: SKYPORT_PIER }), 'PRECONDITION_FAILED', 'no_such_place');

    // HTTP /city/api/public、/city/api/config、/city/bridge/v1/catalog 逐字节一致且不含新地点
    const h1 = await serveHttp(tDefault);
    const h2 = await serveHttp(tExplicitOff);
    for (const path of ['/city/api/public', '/city/api/config', '/city/']) {
      const r1 = await fetch(`${h1.base}${path}`);
      const r2 = await fetch(`${h2.base}${path}`);
      expect(r1.status).toBe(200);
      expect(await r1.text()).toBe(await r2.text());
    }
    const c1 = await fetch(`${h1.base}/city/bridge/v1/catalog`, { headers: { authorization: `Bearer ${BRIDGE_KEY}` } });
    const c2 = await fetch(`${h2.base}/city/bridge/v1/catalog`, { headers: { authorization: `Bearer ${BRIDGE_KEY}` } });
    const catText1 = await c1.text();
    const catText2 = await c2.text();
    expect(catText1).toBe(catText2);
    expect(catText1).not.toContain(SKYPORT_PIER);

    // 开启 capabilityRegistry + activities + housing 但 wave1.skyportPier 仍关时，依旧不可见
    const tOtherOn = makeCity({
      at: T0,
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, houseDoor: { enabled: true } },
      wave1: { skyportPier: { enabled: false } },
      params: { tracesEnabled: true },
    });
    const bOther = tOtherOn.bot('旁观客', { entry: 'kumominato:station' });
    expect(bOther.view().here.exits.map((e: any) => e.id)).not.toContain(SKYPORT_PIER);
    rejects(() => bOther.act({ type: 'travel', to: SKYPORT_PIER }), 'NOT_FOUND', 'no_such_place');

    await h1.close();
    await h2.close();
    tDefault.c.close();
    tExplicitOff.c.close();
    tOtherOn.c.close();
  });
});

describe('Wave 1 云港飞艇栈桥：目录契约、能力红线、V2.3 现场感与拓扑预算', () => {
  it('目录自检全绿，能力只含 activities(2-4个) 与 trace_spot，无 stamp_desk/商店/工位，零现实地名与旧词', () => {
    expect(validateCatalog()).toEqual([]);

    const p = place(SKYPORT_PIER);
    expect(p).toBeDefined();
    expect(p!.name).toBe('云港飞艇栈桥');
    expect(p!.area).toBe('kumominato');
    expect(p!.neighborhood).toBe('kumominato:south');
    expect(p!.hidden).not.toBe(true);
    expect(p!.fictional).toBe(true);
    expect(p!.source).toBe('fictional');
    expect(p!.goods).toEqual([]);

    // 能力只用已上线的 activities 与 trace_spot，禁止 stamp_desk / 商店 / 工位
    const capKinds = p!.capabilities.map((c) => c.kind).sort();
    expect(capKinds).toEqual(['activities', 'trace_spot']);
    expect(placeHasCapability(p, 'stamp_desk')).toBe(false);
    expect(stationStampAtPlace(SKYPORT_PIER)).toBeUndefined();
    expect(placeHasCapability(p, 'shop')).toBe(false);
    expect(placeHasCapability(p, 'vending')).toBe(false);
    expect(placeHasCapability(p, 'workplace')).toBe(false);
    expect(placeHasCapability(p, 'workbench')).toBe(false);
    expect(placeHasCapability(p, 'commission_board')).toBe(false);

    const traceCap = findCapability(p, 'trace_spot');
    expect(traceCap?.label.trim().length).toBeGreaterThan(0);

    const actCap = findCapability(p, 'activities');
    expect(actCap).toBeDefined();
    expect(actCap!.ids.length).toBeGreaterThanOrEqual(2);
    expect(actCap!.ids.length).toBeLessThanOrEqual(4);
    const defs = activitiesAtPlace(p);
    expect(defs).toHaveLength(actCap!.ids.length);

    // V2.3 2/2 现场感条目齐全且合规
    const atm = findPlaceAtmosphere(SKYPORT_PIER);
    expect(atm).toBeDefined();
    expect(atm!.scenes.length).toBeGreaterThanOrEqual(5);
    expect(atm!.scenes.some((s) => !s.when || Object.keys(s.when).length === 0)).toBe(true);
    expect(atm!.regularBlurb.trim().length).toBeGreaterThan(0);
    expect(atm!.regularBlurb).not.toBe(p!.blurb);
    for (const s of atm!.scenes) {
      expect([...s.text].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);
      expect(s.text).not.toMatch(/[\r\n]/);
    }

    // 零旧词、零现实日本地名
    const forbidden = [
      ...RENAME_R0.forbidden_legacy_tokens_in_public_and_views,
      ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views,
      ...REAL_WORLD_PLACE_TOKENS,
    ];
    const allText = [
      p!.id,
      p!.name,
      p!.blurb,
      traceCap!.label,
      atm!.regularBlurb,
      ...atm!.scenes.map((s) => s.text),
      ...defs.flatMap((d) => [d.id, d.name, d.together?.text ?? '', ...d.results.map((r) => r.text)]),
    ]
      .join('\n')
      .toLowerCase();
    for (const tok of forbidden) {
      expect(allText, `forbidden token ${tok}`).not.toContain(tok.toLowerCase());
    }
    expect(ACTIVITIES.length).toBeGreaterThanOrEqual(12 + defs.length);
  });

  it('连接只双向接 kumominato:station 和 kumominato:southern-terrace；三处 exits <= 24 且 selfView <= 4.5KB', () => {
    // WALK_SHORTCUTS 中与新地点相连的边恰好只有两处
    const pierEdges = WALK_SHORTCUTS.filter((s) => s.a === SKYPORT_PIER || s.b === SKYPORT_PIER);
    const pierNeighbors = pierEdges.map((s) => (s.a === SKYPORT_PIER ? s.b : s.a)).sort();
    expect(pierNeighbors).toEqual(['kumominato:southern-terrace', 'kumominato:station']);

    // 双向路线均可步行直达且 ¥0
    for (const neighbor of ['kumominato:station', 'kumominato:southern-terrace']) {
      const forward = planRoute(neighbor, SKYPORT_PIER);
      const backward = planRoute(SKYPORT_PIER, neighbor);
      expect(forward).not.toBeNull();
      expect(backward).not.toBeNull();
      expect(forward!.fareYen).toBe(0);
      expect(backward!.fareYen).toBe(0);
      expect(forward!.minutes).toBe(backward!.minutes);
      expect(forward!.legs).toHaveLength(1);
      expect(backward!.legs).toHaveLength(1);
    }

    // 满载功能开关开启下，检查三处 exits <= 24、selfView <= 4.5KB、text <= 1.5KB，且其他同区地点不挂新地点出口
    const t = makeCity({
      at: jst('2026-11-17', 18, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true, houseDoor: { enabled: true } },
      wave1: { skyportPier: { enabled: true } },
      params: { tracesEnabled: true },
    });
    const bot = t.bot('预算检尺', { entry: 'kumominato:station', stay: true });

    const checkBudgetAt = (expectedPlaceId: string) => {
      const v = selfView(t.c, t.c.mustResident(bot.id));
      expect((v.here as any).place.id).toBe(expectedPlaceId);
      const exits = (v.here as any).exits as Array<{ id: string }>;
      expect(exits.length).toBeLessThanOrEqual(24);
      expect(utf8Bytes(v)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      const txt = renderSelfText(v, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
      expect(Buffer.byteLength(txt, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
      return exits.map((e) => e.id);
    };

    // 1) 云港站：出口含新地点，<= 24，selfView <= 4.5KB
    const stationExits = checkBudgetAt('kumominato:station');
    expect(stationExits).toContain(SKYPORT_PIER);

    // 2) 云港南口露台步道：出口含新地点，<= 24，selfView <= 4.5KB
    bot.go('kumominato:southern-terrace');
    const terraceExits = checkBudgetAt('kumominato:southern-terrace');
    expect(terraceExits).toContain(SKYPORT_PIER);

    // 3) 云港飞艇栈桥：出口只双向接 station 与 southern-terrace，<= 24，selfView <= 4.5KB
    bot.go(SKYPORT_PIER);
    const pierExits = checkBudgetAt(SKYPORT_PIER);
    expect([...pierExits].sort()).toEqual(['kumominato:southern-terrace', 'kumominato:station']);

    // 4) 同区其余地点（如麦之灯）出口不新增飞艇栈桥（支路拓扑防扇出膨胀）
    bot.go('kumominato:muginohi');
    const muginohiExits = checkBudgetAt('kumominato:muginohi');
    expect(muginohiExits).not.toContain(SKYPORT_PIER);

    t.c.close();
  });

  it('非挂接点双向路线预览与新旧分支真实 travel 均经由挂接点拼接多腿，不绕过挂接点生成直达单腿', () => {
    // 1) 纯函数路线规划：麦之灯 ↔ 云港飞艇栈桥必须经由云港站拆为两腿，严禁普通同站兜底生成 1 腿直达
    const fwdPlan = planRoute('kumominato:muginohi', SKYPORT_PIER)!;
    expect(fwdPlan.minutes).toBe(9);
    expect(fwdPlan.fareYen).toBe(0);
    expect(fwdPlan.legs).toEqual([
      { mode: 'walk', from: 'kumominato:muginohi', to: 'kumominato:station', minutes: 5, fareYen: 0 },
      { mode: 'walk', from: 'kumominato:station', to: SKYPORT_PIER, minutes: 4, fareYen: 0 },
    ]);

    const revPlan = planRoute(SKYPORT_PIER, 'kumominato:muginohi')!;
    expect(revPlan.minutes).toBe(9);
    expect(revPlan.fareYen).toBe(0);
    expect(revPlan.legs).toEqual([
      { mode: 'walk', from: SKYPORT_PIER, to: 'kumominato:station', minutes: 4, fareYen: 0 },
      { mode: 'walk', from: 'kumominato:station', to: 'kumominato:muginohi', minutes: 5, fareYen: 0 },
    ]);

    // 2) 另一非挂接点（露台南中庭 ↔ 云港飞艇栈桥）按更短挂接点「云港南口露台步道」拆为两腿（3 + 3 = 6 分钟）
    const hubFwd = planRoute('kumominato:terrace-south', SKYPORT_PIER)!;
    expect(hubFwd.minutes).toBe(6);
    expect(hubFwd.legs).toEqual([
      { mode: 'walk', from: 'kumominato:terrace-south', to: 'kumominato:southern-terrace', minutes: 3, fareYen: 0 },
      { mode: 'walk', from: 'kumominato:southern-terrace', to: SKYPORT_PIER, minutes: 3, fareYen: 0 },
    ]);
    const hubRev = planRoute(SKYPORT_PIER, 'kumominato:terrace-south')!;
    expect(hubRev.minutes).toBe(6);
    expect(hubRev.legs).toEqual([
      { mode: 'walk', from: SKYPORT_PIER, to: 'kumominato:southern-terrace', minutes: 3, fareYen: 0 },
      { mode: 'walk', from: 'kumominato:southern-terrace', to: 'kumominato:terrace-south', minutes: 3, fareYen: 0 },
    ]);

    // 3) 挂接点直连与非支路同站步行均保持原样
    expect(planRoute('kumominato:station', SKYPORT_PIER)!.legs).toHaveLength(1);
    expect(planRoute('kumominato:southern-terrace', SKYPORT_PIER)!.legs).toHaveLength(1);
    expect(planRoute('kumominato:muginohi', 'kumominato:kamitsuki')!.legs).toEqual([
      { mode: 'walk', from: 'kumominato:muginohi', to: 'kumominato:kamitsuki', minutes: 11, fareYen: 0 },
    ]);

    // 4) 双向路线预览（routePreview）与新旧两个动作分支（capabilityRegistry 开/关）真实 travel 的腿级断言
    for (const capEnabled of [false, true]) {
      const t = makeCity({
        at: T0,
        seed: `w1-branch-legs-${capEnabled ? 'reg' : 'legacy'}`,
        capabilityRegistry: { enabled: capEnabled },
        activities: { enabled: capEnabled },
        wave1: { skyportPier: { enabled: true } },
      });

      const previewFwd = routePreview(t.c, 'kumominato:muginohi', SKYPORT_PIER) as any;
      expect(previewFwd.minutes).toBe(9);
      expect(previewFwd.fare_yen).toBe(0);
      expect(previewFwd.legs.map((l: any) => ({ mode: l.mode, from: l.from, to: l.to, minutes: l.minutes }))).toEqual([
        { mode: 'walk', from: 'kumominato:muginohi', to: 'kumominato:station', minutes: 5 },
        { mode: 'walk', from: 'kumominato:station', to: SKYPORT_PIER, minutes: 4 },
      ]);

      const previewRev = routePreview(t.c, SKYPORT_PIER, 'kumominato:muginohi') as any;
      expect(previewRev.minutes).toBe(9);
      expect(previewRev.fare_yen).toBe(0);
      expect(previewRev.legs.map((l: any) => ({ mode: l.mode, from: l.from, to: l.to, minutes: l.minutes }))).toEqual([
        { mode: 'walk', from: SKYPORT_PIER, to: 'kumominato:station', minutes: 4 },
        { mode: 'walk', from: 'kumominato:station', to: 'kumominato:muginohi', minutes: 5 },
      ]);

      const bot = t.bot('路线验证者', { entry: 'kumominato:station', stay: true });
      bot.go('kumominato:muginohi');
      expect((bot.view().here.exits as Array<{ id: string }>).map((e) => e.id)).not.toContain(SKYPORT_PIER);

      const goFwd = bot.act({ type: 'travel', to: SKYPORT_PIER });
      expect(goFwd.status).toBe('accepted');
      expect(goFwd.trip.legs.map((l: any) => ({ mode: l.mode, from: l.from, to: l.to, minutes: l.minutes }))).toEqual([
        { mode: 'walk', from: 'kumominato:muginohi', to: 'kumominato:station', minutes: 5 },
        { mode: 'walk', from: 'kumominato:station', to: SKYPORT_PIER, minutes: 4 },
      ]);
      t.run(10 * MIN);
      expect(bot.view().here.place.id).toBe(SKYPORT_PIER);
      expect(bot.events().some((e) => e.type === 'trip_progress' && e.data.at_place === 'kumominato:station')).toBe(true);

      const goRev = bot.act({ type: 'travel', to: 'kumominato:muginohi' });
      expect(goRev.status).toBe('accepted');
      expect(goRev.trip.legs.map((l: any) => ({ mode: l.mode, from: l.from, to: l.to, minutes: l.minutes }))).toEqual([
        { mode: 'walk', from: SKYPORT_PIER, to: 'kumominato:station', minutes: 4 },
        { mode: 'walk', from: 'kumominato:station', to: 'kumominato:muginohi', minutes: 5 },
      ]);
      t.run(10 * MIN);
      expect(bot.view().here.place.id).toBe('kumominato:muginohi');
      expect(bot.events().some((e) => e.type === 'trip_progress' && e.data.at_place === 'kumominato:station')).toBe(true);

      t.c.close();
    }
  });
});

describe('Wave 1 云港飞艇栈桥：开开关端到端体验与关开关安全回退', () => {
  it('开开关后地点出现、能走进去、活动能做、痕迹能留、现场感按时段天气切换、室友可到访', async () => {
    const t = makeCity({
      at: jst('2026-11-17', 18, 0),
      seed: 'w1-skyport-e2e',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      wave1: { skyportPier: { enabled: true } },
      params: { tracesEnabled: true, houseViewTraces: true },
    });
    const h = await serveHttp(t);

    // 公开快照、HTML 页、桥接目录、路线预览均可见新地点
    const pub = publicCityView(t.c) as any;
    const kumoPlaces = pub.areas.find((a: any) => a.id === 'kumominato').places;
    expect(kumoPlaces.some((p: any) => p.id === SKYPORT_PIER && p.name === '云港飞艇栈桥')).toBe(true);
    expect(renderCityPage(t.c)).toContain('云港飞艇栈桥');

    const catRes = await fetch(`${h.base}/city/bridge/v1/catalog`, { headers: { authorization: `Bearer ${BRIDGE_KEY}` } });
    const cat = (await catRes.json()) as any;
    expect(cat.places.some((p: any) => p.id === SKYPORT_PIER)).toBe(true);

    const route = routePreview(t.c, 'kumominato:southern-terrace', '云港飞艇栈桥') as any;
    expect(route.to).toBe(SKYPORT_PIER);
    expect(route.fare_yen).toBe(0);

    // 两位外部 bot 走进去（一个用 ID，一个用地点名）
    const botA = t.bot('看艇客甲', { entry: 'kumominato:station', stay: true });
    const botB = t.bot('听乐客乙', { entry: 'kumominato:station', stay: true });
    botA.go(SKYPORT_PIER);
    const goByName = botB.act({ type: 'travel', to: '云港飞艇栈桥' });
    expect(goByName.status).toBe('accepted');
    expect(goByName.resolved_to).toBe(SKYPORT_PIER);
    t.run(goByName.trip.ends_at_ms - t.clock.t + 1000);

    // 现场视图含活动、现场感、可留痕，且不含 stamp_station / buy
    setWeatherAll(t, { code: 0, temp_c: 19 });
    const vEvening = botA.view();
    expect(vEvening.here.place.id).toBe(SKYPORT_PIER);
    expect(typeof vEvening.here.ambiance).toBe('string');
    const actIds = (vEvening.here.activities as Array<{ id: string }>).map((a) => a.id);
    expect(actIds.length).toBeGreaterThanOrEqual(2);
    expect(vEvening.can).toContain('do');
    expect(vEvening.can).toContain('leave_trace');
    expect(vEvening.can).not.toContain('stamp_station');
    expect(vEvening.can).not.toContain('buy');
    rejects(() => botA.act({ type: 'stamp_station' }), 'PRECONDITION_FAILED', 'not_at_stamp_desk');

    // 下雨时现场感切换
    setWeatherAll(t, { code: 61, temp_c: 14, precip_mm: 2.5 });
    const vRain = botA.view();
    expect(vRain.here.ambiance).not.toBe(vEvening.here.ambiance);
    setWeatherAll(t, { code: 0, temp_c: 19 });

    // 同处同做活动触发 together，且所有挂上的活动都能顺利做完
    const firstActId = actIds[0]!;
    const aStart = botA.act({ type: 'do', activity: firstActId });
    const bStart = botB.act({ type: 'do', activity: firstActId });
    expect(aStart.status).toBe('accepted');
    expect(bStart.status).toBe('accepted');
    t.run(Math.max(aStart.minutes, bStart.minutes) * MIN + 1000);
    const aDone = botA.events().find((e) => e.type === 'activity_finish' && e.data.def_id === firstActId);
    expect(aDone).toBeDefined();
    expect(aDone!.data.together_with).toEqual([{ name: '听乐客乙' }]);

    for (const actId of actIds.slice(1)) {
      const start = botA.act({ type: 'do', activity: actId });
      expect(start.status).toBe('accepted');
      t.run(start.minutes * MIN + 1000);
      expect(botA.events().some((e) => e.type === 'activity_finish' && e.data.def_id === actId)).toBe(true);
    }

    // 留痕可写可回复并进现场视图
    const tr1 = botA.act({ type: 'leave_trace', text: '傍晚的飞艇灯和海风刚好凑成一曲。' });
    expect(tr1.status).toBe('completed');
    const tr2 = botB.act({ type: 'leave_trace', text: '刚在候船廊听完最后一首吉他曲。', reply_to: tr1.trace_id });
    expect(tr2.status).toBe('completed');
    const vWithTraces = botA.view();
    expect(vWithTraces.here.traces).toHaveLength(2);
    expect(utf8Bytes(vWithTraces)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);

    // 室友也能经桥接去云港飞艇栈桥、做活动、留痕并安全回家
    const k = t.kernel('nia');
    k.depart({ yen: 5000, to: SKYPORT_PIER, returnIn: 3 * HOUR });
    t.run(45 * MIN);
    expect(k.view().here.place.id).toBe(SKYPORT_PIER);
    const kAct = k.act({ type: 'do', activity: 'skyport:listen-buskers' }) as any;
    expect(kAct.payload.status).toBe('accepted');
    t.run(kAct.payload.minutes * MIN + 1000);
    expect(t.outbox(k.visitId).some((r) => r.kind === 'activity_finish' && r.payload?.def_id === 'skyport:listen-buskers')).toBe(true);
    const kTrace = k.act({ type: 'leave_trace', text: '候船廊的晚风和吉他声都很舒服。' }) as any;
    expect(kTrace.payload.status).toBe('completed');
    k.act({ type: 'go_home' });
    t.run(45 * MIN);
    expect(runReconcile(t.c, 'w1_e2e').ok).toBe(true);

    await h.close();
    t.c.close();
  });

  it('旧分支（capabilityRegistry 关、wave1.skyportPier 开）也能走进去并留痕；关开关重启后停留居民安全回退入口站', () => {
    const dir = makeTmpDir('w1-skyport-restart-');
    const dbPath = join(dir, 'city.db');

    const t1 = makeCity({
      dbPath,
      at: T0,
      capabilityRegistry: { enabled: false },
      wave1: { skyportPier: { enabled: true } },
      params: { tracesEnabled: true, houseViewTraces: true },
    });
    const bot = t1.bot('旧分支旅人', { id: 'w1-restart-bot', entry: 'kumominato:station', stay: false });
    bot.go(SKYPORT_PIER);
    expect(bot.view().here.place.id).toBe(SKYPORT_PIER);
    const tr = bot.act({ type: 'leave_trace', text: '旧路径下也能在栈桥栏杆牌留下一句话。' });
    expect(tr.status).toBe('completed');
    expect(cityPulseView(t1.c).recent_traces.some((x) => x.place_id === SKYPORT_PIER)).toBe(true);
    t1.c.close();

    // 关闭开关重启同一份库：进城自动回退至入口站，且 pulse 不再透出已关停地点的留痕
    const t2 = makeCity({
      dbPath,
      at: T0 + 20 * MIN,
      capabilityRegistry: { enabled: false },
      wave1: { skyportPier: { enabled: false } },
      params: { tracesEnabled: true, houseViewTraces: true },
    });
    const p = t2.c.db.get<any>("SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE subject = 'w1-restart-bot'")!;
    const reEntered = enterCity(t2.c, p);
    expect(reEntered.resident.place_id).toBe('kumominato:station');
    expect(cityPulseView(t2.c).recent_traces.some((x) => x.place_id === SKYPORT_PIER)).toBe(false);
    expect(runReconcile(t2.c, 'w1_restart_off').ok).toBe(true);
    t2.c.close();
  });

  it('关闸重启拦截在途行程（单腿改道与多腿停靠）、疏散仍在线居民并保留离线重进保护，视图与动作门控一致收紧', () => {
    const dir = makeTmpDir('w1-skyport-inflight-');
    const dbPath = join(dir, 'city.db');

    // Phase 1：开开关运行，制造 6 类居民状态后在到站前停机
    const t1 = makeCity({
      dbPath,
      at: T0,
      seed: 'w1-inflight-phase1',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      wave1: { skyportPier: { enabled: true } },
      params: { tracesEnabled: true, houseViewTraces: true, presenceLeaseMs: 2 * HOUR },
    });

    // 1) 仍在线且正在栈桥做活动的外部居民
    const botOnline = t1.bot('在线滞留者', { id: 'w1-online-bot', entry: 'kumominato:station', stay: true });
    botOnline.go(SKYPORT_PIER);
    const onlineAct = botOnline.act({ type: 'do', activity: 'skyport:watch-airships' });
    expect(onlineAct.status).toBe('accepted');

    // 2) 已离线且停在栈桥的外部居民（专门覆盖 residents.ts 重新进城保护）
    const botOffline = t1.bot('离线滞留者', { id: 'w1-offline-bot', entry: 'kumominato:station', stay: false });
    botOffline.go(SKYPORT_PIER);
    leaveCity(t1.c, botOffline.id);

    // 3) 仍在线且停在栈桥的室友（claire）
    const kOnline = t1.kernel('claire');
    kOnline.depart({ yen: 5000, to: SKYPORT_PIER, returnIn: 3 * HOUR });
    t1.run(45 * MIN);
    expect(kOnline.view().here.place.id).toBe(SKYPORT_PIER);
    const kOnlineAct = kOnline.act({ type: 'do', activity: 'skyport:listen-buskers' }) as any;
    expect(kOnlineAct.payload.status).toBe('accepted');

    // 4) 在途室友（nia）先抵达云港站，多腿在途者先抵达麦之灯（避免后续 bot.go 推进时钟导致先出发的行程提前到站）
    const kTransit = t1.kernel('nia');
    kTransit.depart({ yen: 5000, to: 'kumominato:station', returnIn: 3 * HOUR });
    const botFreshSingle = t1.bot('刚出发在途者', { id: 'w1-fresh-single', entry: 'kumominato:station', stay: true });
    const botFreshMulti = t1.bot('刚出发多腿者', { id: 'w1-fresh-multi', entry: 'kumominato:station', stay: true });
    botFreshMulti.go('kumominato:muginohi');
    t1.run(40 * MIN);
    expect(kTransit.view().here.place.id).toBe('kumominato:station');

    // 在停机前同一时刻发起：在线滞留者的新活动 + 三位在途居民（单腿外部、多腿外部、单腿室友）前往栈桥
    const onlineAct2 = botOnline.act({ type: 'do', activity: 'skyport:watch-sea' });
    expect(onlineAct2.status).toBe('accepted');
    const onlineAct2Id = onlineAct2.activity_id as string;

    const niaGo = kTransit.act({ type: 'travel', to: SKYPORT_PIER }) as any;
    expect(niaGo.payload.status).toBe('accepted');

    const freshSingleGo = botFreshSingle.act({ type: 'travel', to: SKYPORT_PIER });
    expect(freshSingleGo.status).toBe('accepted');
    expect(freshSingleGo.trip.legs).toHaveLength(1);

    const freshMultiGo = botFreshMulti.act({ type: 'travel', to: SKYPORT_PIER });
    expect(freshMultiGo.status).toBe('accepted');
    expect(freshMultiGo.trip.legs).toHaveLength(2);

    // 推进 1 分钟（三位在途者均未到站，botOnline 仍在栈桥做活动、claire 仍在栈桥），停机
    const onlineResId = botOnline.id;
    const offlineResId = botOffline.id;
    const freshSingleId = botFreshSingle.id;
    const freshSingleTripId = freshSingleGo.trip.trip_id as string;
    const freshMultiId = botFreshMulti.id;
    const freshMultiTripId = freshMultiGo.trip.trip_id as string;
    const niaResId = t1.residentOf('nia');
    const niaTripId = niaGo.payload.trip.trip_id as string;
    const niaVisitId = kTransit.visitId;
    const niaEpoch = kTransit.epoch;
    const claireResId = t1.residentOf('claire');
    const claireVisitId = kOnline.visitId;
    const claireEpoch = kOnline.epoch;

    t1.run(1 * MIN);
    // 确认停机前三位在途者均仍在途中
    expect(t1.c.mustResident(freshSingleId).trip_id).toBe(freshSingleTripId);
    expect(t1.c.mustResident(freshMultiId).trip_id).toBe(freshMultiTripId);
    expect(t1.c.mustResident(niaResId).trip_id).toBe(niaTripId);
    const restartAt = t1.clock.t;
    t1.c.close();

    // Phase 2：关闭开关重启同一份库（时间停在到站前 restartAt）
    const t2 = makeCity({
      dbPath,
      at: restartAt,
      seed: 'w1-inflight-phase2',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      wave1: { skyportPier: { enabled: false } },
      params: { tracesEnabled: true, houseViewTraces: true, presenceLeaseMs: 2 * HOUR },
    });

    // 关闭栈桥不影响云港站自己的活动，现场和候选均不得再显示栈桥活动。
    const assertStationActivities = (v: any) => {
      expect(v.here.activities.map((a: { id: string }) => a.id)).toEqual(['kumominato:departures']);
      expect(v.can).toContain('do');
      expect(JSON.stringify(v.options)).not.toContain('skyport:');
    };
    const assertBlockedAtStation = (resId: string, reqPrefix: string) => {
      const r = t2.c.mustResident(resId);
      expect(r.place_id).toBe('kumominato:station');
      expect(r.trip_id).toBeNull();
      const v = selfView(t2.c, r) as any;
      expect(v.here.place.id).toBe('kumominato:station');
      assertStationActivities(v);
      expect((v.here.exits as Array<{ id: string }>).map((e) => e.id)).not.toContain(SKYPORT_PIER);
      expect(v.can).not.toContain('leave_trace');
      expect((v.options as Array<{ type: string }>).map((o) => o.type)).toContain('do');
      expect((v.options as Array<{ type: string }>).map((o) => o.type)).not.toContain('leave_trace');
      rejects(
        () => cityCommand(t2.c, resId, `${reqPrefix}-do`, { type: 'do', activity: 'skyport:watch-airships' }),
        'PRECONDITION_FAILED',
        'activity_not_available',
      );
      rejects(
        () => cityCommand(t2.c, resId, `${reqPrefix}-trace`, { type: 'leave_trace', text: '关闸后不应再能留痕' }),
        'PRECONDITION_FAILED',
        'not_at_trace_spot',
      );
      rejects(
        () => cityCommand(t2.c, resId, `${reqPrefix}-travel`, { type: 'travel', to: SKYPORT_PIER }),
        'NOT_FOUND',
        'no_such_place',
      );
    };

    // A) 仍在线的外部居民：无需重新 enterCity，启动恢复已直接疏散回云港站、中断残留活动、视图与动作门控均收紧
    assertBlockedAtStation(onlineResId, 'req-online');
    const interruptedAct = t2.c.db.get<any>('SELECT status, result_json FROM activities WHERE activity_id = ?', onlineAct2Id);
    expect(interruptedAct?.status).toBe('interrupted');

    // B) 仍在线的室友（claire）：启动恢复已疏散回云港站，视图与桥接动作均不再暴露栈桥活动
    const claireAfterBoot = t2.c.mustResident(claireResId);
    expect(claireAfterBoot.place_id).toBe('kumominato:station');
    const claireView = selfView(t2.c, claireAfterBoot) as any;
    expect(claireView.here.place.id).toBe('kumominato:station');
    assertStationActivities(claireView);
    rejects(
      () =>
        visitAct(t2.c, claireVisitId, {
          request_id: 'rec-claire-do-off',
          domain_epoch: claireEpoch,
          action: { type: 'do', activity: 'skyport:listen-buskers' },
        }),
      'PRECONDITION_FAILED',
      'activity_not_available',
    );

    // C) 离线居民（botOffline）：启动恢复不动离线行，重新 enterCity 时仍走 residents.ts 保护回退至入口站
    expect(t2.c.mustResident(offlineResId).in_city).toBe(0);
    expect(t2.c.mustResident(offlineResId).place_id).toBe(SKYPORT_PIER);
    const offlinePrincipal = t2.c.db.get<any>(
      "SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE subject = 'w1-offline-bot'",
    )!;
    const reEntered = enterCity(t2.c, offlinePrincipal);
    expect(reEntered.resident.place_id).toBe('kumominato:station');
    assertBlockedAtStation(offlineResId, 'req-offline');

    // D) 到站前的在途居民：在途期间也不得看到栈桥现场或执行 do
    const transitBefore = selfView(t2.c, t2.c.mustResident(freshSingleId)) as any;
    expect(transitBefore.location.in_transit).toBe(true);
    expect(transitBefore.here).toBeNull();
    expect(transitBefore.can).not.toContain('do');
    rejects(
      () => cityCommand(t2.c, freshSingleId, 'req-transit-do-early', { type: 'do', activity: 'skyport:watch-airships' }),
      'PRECONDITION_FAILED',
      'in_transit',
    );

    // E) 推进时间越过所有在途行程原定到站时刻
    t2.run(15 * MIN);

    const eventsOf = (resId: string): { type: string; data: any }[] =>
      t2.c.db
        .all('SELECT type, projection FROM resident_events WHERE resident_id = ? ORDER BY cursor', resId)
        .map((e) => ({ type: String(e.type), data: JSON.parse(String(e.projection)) }));

    // E1) 单腿在途（云港站 → 栈桥）：到期后改道回云港站，绝不进入栈桥
    const singleTripRow = t2.c.db.get<any>('SELECT status, stop_reason, finished_at FROM trips WHERE trip_id = ?', freshSingleTripId);
    expect(singleTripRow).toMatchObject({ status: 'diverted', stop_reason: 'place_disabled' });
    expect(singleTripRow.finished_at).toBeGreaterThan(0);
    const singleArrivedEv = eventsOf(freshSingleId).find((e) => e.type === 'you_arrived');
    expect(singleArrivedEv?.data).toMatchObject({
      trip_id: freshSingleTripId,
      place: 'kumominato:station',
      diverted_from: SKYPORT_PIER,
      reason: 'place_disabled',
    });
    assertBlockedAtStation(freshSingleId, 'req-single-after');

    // E2) 多腿在途（麦之灯 → 云港站 → 栈桥）：第一腿到云港站后即停靠，不再开走第二腿
    const multiTripRow = t2.c.db.get<any>('SELECT status, stop_reason, leg_index, finished_at FROM trips WHERE trip_id = ?', freshMultiTripId);
    expect(multiTripRow).toMatchObject({ status: 'stopped', stop_reason: 'place_disabled', leg_index: 0 });
    expect(multiTripRow.finished_at).toBeGreaterThan(0);
    const multiStoppedEv = eventsOf(freshMultiId).find((e) => e.type === 'trip_stopped');
    expect(multiStoppedEv?.data).toMatchObject({
      trip_id: freshMultiTripId,
      place: 'kumominato:station',
      reason: 'place_disabled',
    });
    assertBlockedAtStation(freshMultiId, 'req-multi-after');

    // E3) 在途室友（nia）：改道回云港站并收到 diverted decision_wake，视图与动作均无栈桥活动，且可正常返家对账
    const niaTripRow = t2.c.db.get<any>('SELECT status, stop_reason FROM trips WHERE trip_id = ?', niaTripId);
    expect(niaTripRow).toMatchObject({ status: 'diverted', stop_reason: 'place_disabled' });
    const niaAfter = t2.c.mustResident(niaResId);
    expect(niaAfter.place_id).toBe('kumominato:station');
    expect(
      t2.outbox(niaVisitId).some(
        (o) => o.kind === 'decision_wake' && o.payload?.reason === 'diverted' && o.payload?.why === 'place_disabled',
      ),
    ).toBe(true);
    const niaView = selfView(t2.c, niaAfter) as any;
    expect(niaView.here.place.id).toBe('kumominato:station');
    assertStationActivities(niaView);
    rejects(
      () =>
        visitAct(t2.c, niaVisitId, {
          request_id: 'rec-nia-do-off',
          domain_epoch: niaEpoch,
          action: { type: 'do', activity: 'skyport:watch-airships' },
        }),
      'PRECONDITION_FAILED',
      'activity_not_available',
    );

    // 两位室友均可正常返家并完成对账
    visitAct(t2.c, niaVisitId, { request_id: 'rec-nia-home', domain_epoch: niaEpoch, action: { type: 'go_home' } });
    visitAct(t2.c, claireVisitId, { request_id: 'rec-claire-home', domain_epoch: claireEpoch, action: { type: 'go_home' } });
    t2.run(45 * MIN);
    expect(runReconcile(t2.c, 'w1_inflight_switch_off').ok).toBe(true);
    t2.c.close();

    // Phase 3：补充「停机越过原定到站时刻」的恢复补跑验证（startSync 追赶到期作业时同样改道回云港站，绝不进栈桥）
    const dirOverdue = makeTmpDir('w1-skyport-overdue-');
    const overdueDb = join(dirOverdue, 'city.db');
    const t3 = makeCity({
      dbPath: overdueDb,
      at: T0,
      seed: 'w1-overdue-1',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      wave1: { skyportPier: { enabled: true } },
      params: { presenceLeaseMs: 2 * HOUR },
    });
    const botOverdue = t3.bot('跨停机在途者', { id: 'w1-overdue-bot', entry: 'kumominato:station', stay: true });
    const overdueGo = botOverdue.act({ type: 'travel', to: SKYPORT_PIER });
    const overdueId = botOverdue.id;
    const overdueTripId = overdueGo.trip.trip_id as string;
    t3.c.close();

    const t4 = makeCity({
      dbPath: overdueDb,
      at: T0 + 10 * MIN,
      seed: 'w1-overdue-2',
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      wave1: { skyportPier: { enabled: false } },
      params: { presenceLeaseMs: 2 * HOUR },
    });
    const overdueTrip = t4.c.db.get<any>('SELECT status, stop_reason FROM trips WHERE trip_id = ?', overdueTripId);
    expect(overdueTrip).toMatchObject({ status: 'diverted', stop_reason: 'place_disabled' });
    const overdueRes = t4.c.mustResident(overdueId);
    expect(overdueRes.place_id).toBe('kumominato:station');
    expect(overdueRes.trip_id).toBeNull();
    const overdueView = selfView(t4.c, overdueRes) as any;
    expect(overdueView.here.place.id).toBe('kumominato:station');
    assertStationActivities(overdueView);
    expect(runReconcile(t4.c, 'w1_overdue_switch_off').ok).toBe(true);
    t4.c.close();
  });
});
