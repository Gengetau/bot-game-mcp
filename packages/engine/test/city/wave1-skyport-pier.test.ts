/**
 * 晴空都 Wave 1 第一块（看板 #877）：云港飞艇栈桥（kumominato:skyport-pier）专项测试。
 *
 * 覆盖：
 *  1. 开关默认关（city.wave1.skyportPier.enabled / BOTGAME_CITY_WAVE1_SKYPORT_PIER）与配置覆盖；
 *  2. 开关关着时：目录、出口、selfView、文字视图、地图/公开快照、桥接目录、路线、留痕点逐字节不变；
 *  3. 目录元数据与红线：单地点并入南侧音乐翼、仅 activities + trace_spot（无 stamp_desk/商店/工位）、零现实/旧词、V2.3 现场感；
 *  4. 拓扑与预算锁死：只双向接 kumominato:station 与 kumominato:southern-terrace，三处 exits <= 24、selfView <= 4 KB、text <= 1.5 KB；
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
  cityPulseView,
  createCity,
  enterCity,
  findCapability,
  findPlaceAtmosphere,
  isTraceSpot,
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
    expect(defCfg.city.wave1).toEqual({ skyportPier: { enabled: false } });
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

  it('连接只双向接 kumominato:station 和 kumominato:southern-terrace；三处 exits <= 24 且 selfView <= 4KB', () => {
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

    // 满载功能开关开启下，检查三处 exits <= 24、selfView <= 4KB、text <= 1.5KB，且其他同区地点不挂新地点出口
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

    // 1) 云港站：出口含新地点，<= 24，selfView <= 4KB
    const stationExits = checkBudgetAt('kumominato:station');
    expect(stationExits).toContain(SKYPORT_PIER);

    // 2) 云港南口露台步道：出口含新地点，<= 24，selfView <= 4KB
    bot.go('kumominato:southern-terrace');
    const terraceExits = checkBudgetAt('kumominato:southern-terrace');
    expect(terraceExits).toContain(SKYPORT_PIER);

    // 3) 云港飞艇栈桥：出口只双向接 station 与 southern-terrace，<= 24，selfView <= 4KB
    bot.go(SKYPORT_PIER);
    const pierExits = checkBudgetAt(SKYPORT_PIER);
    expect([...pierExits].sort()).toEqual(['kumominato:southern-terrace', 'kumominato:station']);

    // 4) 同区其余地点（如麦之灯）出口不新增飞艇栈桥（支路拓扑防扇出膨胀）
    bot.go('kumominato:muginohi');
    const muginohiExits = checkBudgetAt('kumominato:muginohi');
    expect(muginohiExits).not.toContain(SKYPORT_PIER);

    t.c.close();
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
});
