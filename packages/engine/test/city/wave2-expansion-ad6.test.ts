/**
 * 晴空都 Wave 2 · 引擎（AD-6 目录开放化 + 12 片区 cataloged 骨架 + mappings v9）全链路测试。
 *
 * 覆盖核心门禁：
 *  1. 开关默认关闭（city.expansion.catalogedWards / city.transit.multimodal）与环境变量解析；不升 schema（v32）；
 *  2. 12 片区 / 20 站 / 37 边 / 9 站章骨架完整性、ID 正则与冻结例外、跨区边 ASCII 字典序、零现实地名/R0-R1 禁词、零 cataloged Place；
 *  3. 三区逐字节不变快照（开关关 vs 开关开：路线、票价、末班车、exits、selfView、connect.txt、stamp_book、homes、portal）；
 *  4. cataloged 片区 go/travel、route、prepareVisit、move_in/move_home、enter_world 统一 422 area_not_open（中文原因 + 修法）；
 *     关开关时返回 404 no_such_place，且 connect.txt / action-docs / options / exits / stamps / portal 零泄露；
 *  5. transitWindowAt 跨午夜与不跨午夜边界矩阵；
 *  6. transitEdgeById 平行边精确命中、planRoute canUseEdge 动态子图过滤（多式联运/强风降雨/应急边/环线闭环状态）、
 *     lastTrainSafeDepartToMs 跨 20:00 水巴 / 21:00 飞艇锚定 00:20 铁道末班；
 *  7. selectBoundedExits 在 3/6/7/8/12 区压测下零丢跨区主站；ENTRY_PLACES 由 livable 动态派生；
 *  8. weather 温度偏移按元数据派生（含 12 区与未知区回退）与 isValidWmoCode(0)；
 *  9. /city/api/config、/city/api/public、/city/、/city/bridge/v1/catalog 与 /city/play/ 前端去硬编码 + C-04 印泥色表与 4 个新纹章。
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  ALL_AREAS,
  ALL_STATION_STAMPS,
  ALL_STATIONS,
  ALL_TRANSIT_EDGES,
  AREAS,
  CATALOGED_WARD_PACKS,
  CITY_CATALOG_VERSION,
  CITY_HTTP_STATUS,
  CITY_SCHEMA_VERSION,
  CORE_CATALOGED_SUB_STATIONS,
  EDGE_ID_RE,
  ENTRY_PLACES,
  EXTERNAL_ENTRY_PLACES,
  FROZEN_DOUBLE_COLON_STOP_IDS,
  FROZEN_TRANSIT_EDGE_IDS,
  HOME_PLACES,
  MAPPINGS,
  PLACES,
  STATION_ID_RE,
  STATION_STAMPS,
  STATIONS,
  SUB_STATION_TRANSIT_EDGE_IDS,
  TRANSIT_EDGES,
  TRANSIT_LINES,
  WARD_ID_RE,
  areaTempOffset,
  cityPrincipal,
  deriveExternalEntryPlaces,
  deriveLoopOperationalState,
  enterCity,
  isKnownResidentialDistrictId,
  isTransitWeatherSuspended,
  isValidAreaId,
  isValidWmoCode,
  lastTrainSafeDepartToMs,
  mappingsForBridge,
  planRoute,
  prepareVisit,
  publicCityView,
  publicPlaces,
  renderSelfText,
  resolveCityParams,
  routePreview,
  selectBoundedExits,
  transitEdgeById,
  transitModeOf,
  transitWindowAt,
  validateCatalog,
  type TransitEdge,
} from '../../src/city/index.js';
import {
  renderAgentKitCityPromptTemplate,
  renderCityBotsDoc,
  renderCityGuide,
} from '../../src/city/action-docs.js';
import { mountCity } from '../../src/city/http.js';
import { applyWeather } from '../../src/city/weather.js';
import { COOKIE, HOUR, KISSA, MIN, T0, makeCity, rejects } from './helpers.js';

const BRIDGE_KEY = 'test-wave2-bridge-key';
const CITY_WEB_DIR = new URL('../../city/', import.meta.url);
const ROOT_DIR = new URL('../../../../', import.meta.url);

function jst(date: string, h: number, m: number): number {
  const [y, mo, d] = date.split('-').map(Number);
  return Date.UTC(y!, mo! - 1, d!, h - 9, m, 0);
}

const CATALOGED_WARD_SLUGS = [
  'shinonome',
  'sumizomecho',
  'hotaruzawa',
  'aoiumi',
  'tsukimi',
  'hoshioka',
  'kagurazaka',
  'shirakawa',
  'tenku',
] as const;

describe('Wave 2 · AD-6 目录开放化 + 12 片区 cataloged 骨架 + mappings v9', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  async function startHttp(opts: Parameters<typeof makeCity>[0] = {}, httpExtra: Record<string, unknown> = {}) {
    const t = makeCity(opts);
    const app = express();
    app.use(express.json());
    mountCity(app, t.c, () => {}, {
      bridgeKey: BRIDGE_KEY,
      publicPortal: { enabled: true },
      ...httpExtra,
    });
    const srv = createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const port = (srv.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    return { t, base };
  }

  it('1. 开关默认关闭、环境变量生效、不升 schema（v35 随主线）、目录与映射表升级至 toto-p3.13 / mappings v9', () => {
    expect(CITY_SCHEMA_VERSION).toBe(35);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(MAPPINGS.version).toBe(9);

    const cfgDefault = loadConfig(undefined, {});
    expect(cfgDefault.city.expansion.catalogedWards).toBe(false);
    expect(cfgDefault.city.transit.multimodal).toBe(false);
    expect(resolveCityParams({}).expansionCatalogedWards).toBe(false);
    expect(resolveCityParams({}).transitMultimodal).toBe(false);

    const cfgOn = loadConfig(undefined, {
      BOTGAME_CITY_EXPANSION_CATALOGED_WARDS: '1',
      BOTGAME_CITY_TRANSIT_MULTIMODAL: 'true',
    });
    expect(cfgOn.city.expansion.catalogedWards).toBe(true);
    expect(cfgOn.city.transit.multimodal).toBe(true);

    // ResidentialDistrictId 开放校验（不再 4 区 enum 写死）
    expect(isKnownResidentialDistrictId('south-alley')).toBe(true);
    expect(isKnownResidentialDistrictId('kawabe')).toBe(true);
    expect(isKnownResidentialDistrictId('unknown-district')).toBe(false);

    // mappings.json 磁盘文件与运行时 MAPPINGS 完全一致
    const diskMappings = JSON.parse(readFileSync(new URL('docs/city/mappings.json', ROOT_DIR), 'utf8'));
    expect(diskMappings).toEqual(MAPPINGS);
    expect(MAPPINGS.wards).toHaveLength(12);
    expect(MAPPINGS.stations).toHaveLength(20);
    expect(MAPPINGS.transit_edges).toHaveLength(37);
    // 开关关闭时 mappingsForBridge 不暴露扩城表，开启后透出
    const offMap = mappingsForBridge(false, false);
    expect('wards' in offMap).toBe(false);
    expect('stations' in offMap).toBe(false);
    expect('transit_edges' in offMap).toBe(false);
    const onMap = mappingsForBridge(false, true);
    expect(onMap.wards).toHaveLength(12);
    expect(onMap.stations).toHaveLength(20);
    expect(onMap.transit_edges).toHaveLength(37);
  });

  it('2. 12 片区骨架、20 站、37 边、ID 正则与冻结例外、跨区边字典序与零禁用词红线全过', () => {
    expect(validateCatalog()).toEqual([]);

    // 核心默认导出保持 3 片区不变；ALL_* 囊括全部 12 片区骨架
    expect(AREAS.map((a) => a.id)).toEqual(['hiyorizaka', 'ryokogai', 'kumominato']);
    expect(STATIONS).toHaveLength(3);
    expect(TRANSIT_EDGES).toHaveLength(3);
    expect(STATION_STAMPS).toHaveLength(3);

    expect(ALL_AREAS).toHaveLength(12);
    expect(ALL_AREAS.filter((a) => a.openness === 'cataloged').map((a) => a.id)).toEqual([...CATALOGED_WARD_SLUGS]);
    expect(CATALOGED_WARD_PACKS).toHaveLength(9);
    for (const pack of CATALOGED_WARD_PACKS) {
      expect(pack.district.openness).toBe('cataloged');
      expect(pack.places).toEqual([]);
      expect(pack.neighborhoods).toEqual([]);
    }
    // 核心 3 区折叠支站 + 9 区站总计 20 站
    expect(CORE_CATALOGED_SUB_STATIONS).toHaveLength(3);
    expect(ALL_STATIONS).toHaveLength(20);
    expect(ALL_TRANSIT_EDGES).toHaveLength(37);
    // 站章：3 核心 + 04/05/06/07/08（C-04）+ 10 kagurazaka（stage）= 9；09/11/12 暂留空
    expect(ALL_STATION_STAMPS.map((s) => s.stationId)).toEqual([
      'st:hiyorizaka',
      'st:ryokogai',
      'st:kumominato',
      'st:shinonome',
      'st:sumizomecho',
      'st:hotaruzawa',
      'st:aoiumi',
      'st:tsukimi',
      'st:kagurazaka',
    ]);
    expect(ALL_STATION_STAMPS.find((s) => s.stationId === 'st:kagurazaka')?.emblem).toBe('stage');

    // 零 cataloged Place 进入可停留地点表
    const catalogedSet = new Set<string>(CATALOGED_WARD_SLUGS);
    expect(PLACES.some((p) => catalogedSet.has(p.area))).toBe(false);
    expect(publicPlaces().some((p) => catalogedSet.has(p.area))).toBe(false);

    // ID 正则与冻结例外
    for (const a of ALL_AREAS) {
      expect(isValidAreaId(a.id), a.id).toBe(true);
      if (a.wardId) expect(WARD_ID_RE.test(a.wardId), a.wardId).toBe(true);
    }
    for (const s of ALL_STATIONS) {
      expect(STATION_ID_RE.test(s.id), s.id).toBe(true);
      for (const stop of s.stops) {
        if (FROZEN_DOUBLE_COLON_STOP_IDS.has(stop.id)) continue;
        expect(stop.id, `新增站台不应含双冒号: ${stop.id}`).not.toContain('::');
        expect(STATION_ID_RE.test(stop.id), stop.id).toBe(true);
      }
    }
    for (const e of ALL_TRANSIT_EDGES) {
      expect(EDGE_ID_RE.test(e.id), e.id).toBe(true);
      const mode = transitModeOf(e);
      expect(['train', 'ferry', 'airship']).toContain(mode);
      expect(String(mode)).not.toBe('waterbus');
      if (!FROZEN_TRANSIT_EDGE_IDS.has(e.id) && !SUB_STATION_TRANSIT_EDGE_IDS.has(e.id)) {
        const sa = ALL_STATIONS.find((s) => s.id === e.a)!;
        const sb = ALL_STATIONS.find((s) => s.id === e.b)!;
        expect(sa.area < sb.area, `跨区边应严格 ASCII 字典序: ${e.id} (${sa.area} vs ${sb.area})`).toBe(true);
      }
    }

    // 3 条旧边冻结且旧线路名不变，仅补齐 lineId
    expect(TRANSIT_EDGES.map((e) => [e.id, e.line, e.lineId])).toEqual([
      ['te:hiyorizaka-ryokogai', '北环快线', 'L2_north_express'],
      ['te:hiyorizaka-kumominato', '北环快线', 'L2_north_express'],
      ['te:ryokogai-kumominato', '晴环线', 'L1_seikan_loop'],
    ]);

    // 09–12 骨架坐标标 approx: true
    for (const approxId of ['hoshioka', 'kagurazaka', 'shirakawa', 'tenku']) {
      expect(ALL_AREAS.find((a) => a.id === approxId)?.mapCenterKm?.approx).toBe(true);
    }

    // 零现实日本地名 / R0-R1 禁词
    const dump = JSON.stringify({
      areas: ALL_AREAS,
      stations: ALL_STATIONS,
      edges: ALL_TRANSIT_EDGES,
      stamps: ALL_STATION_STAMPS,
      lines: TRANSIT_LINES,
      wards: MAPPINGS.wards,
      mStations: MAPPINGS.stations,
      mEdges: MAPPINGS.transit_edges,
    });
    for (const banned of [
      'akabane',
      'ikebukuro',
      'shinjuku',
      'jinbocho',
      'shimokitazawa',
      'waterbus',
      '赤羽',
      '池袋',
      '新宿',
      '神保町',
      '下北泽',
      '东京都',
    ]) {
      expect(dump.toLowerCase()).not.toContain(banned.toLowerCase());
    }

    // 遗留暂卸包仍被 tsconfig 排除
    const tsconfig = JSON.parse(readFileSync(new URL('packages/engine/tsconfig.json', ROOT_DIR), 'utf8'));
    expect(tsconfig.exclude).toEqual(
      expect.arrayContaining(['src/city/packs/jinbocho.ts', 'src/city/packs/shimokitazawa.ts']),
    );
  });

  it('3. 三区逐字节不变快照：开关关 vs 开关开下三区路线、票价、末班、exits、selfView、connect.txt 与门户完全一致', async () => {
    const offSrv = await startHttp({
      at: T0,
      seed: 'snap-eq',
      expansion: { catalogedWards: false, wave3StageA: false, wave3StageARoommates: false },
      transit: { multimodal: false },
    });
    const onSrv = await startHttp({
      at: T0,
      seed: 'snap-eq',
      expansion: { catalogedWards: true, wave3StageA: false, wave3StageARoommates: false },
      transit: { multimodal: true },
    });

    // 3 区所有起终点对 planRoute 逐字节一致（且不向 3 区腿塞多余 edge_id）
    const samplePlaces = [
      'hiyorizaka:station',
      'ryokogai:station',
      'kumominato:station',
      'hiyorizaka:ekimae-plaza',
      'ryokogai:kissa-tomoshibi',
      'kumominato:terrace-south',
    ];
    for (const a of samplePlaces) {
      for (const b of samplePlaces) {
        const rOff = planRoute(a, b);
        const rOn = planRoute(a, b, { allowMultimodal: true });
        expect(rOn).toEqual(rOff);
        expect(lastTrainSafeDepartToMs(onSrv.t.c, a, b, T0)).toEqual(lastTrainSafeDepartToMs(offSrv.t.c, a, b, T0));
      }
    }

    // 同一外部居民入城后的 selfView JSON、纯文本、exits、stamp_book 完全一致
    const botOff = offSrv.t.bot('快照旅人');
    const botOn = onSrv.t.bot('快照旅人');
    const viewOff = botOff.view();
    const viewOn = botOn.view();
    expect({ ...viewOn, cursor: 'r0.fixed' }).toEqual({ ...viewOff, cursor: 'r0.fixed' });
    expect(renderSelfText({ ...viewOn, cursor: 'r0.fixed' })).toBe(renderSelfText({ ...viewOff, cursor: 'r0.fixed' }));

    // /city/connect.txt 与 /city/api/portal 逐字节一致且零泄露 cataloged 片区
    const connectOff = await (await fetch(`${offSrv.base}/city/connect.txt`)).text();
    const connectOn = await (await fetch(`${onSrv.base}/city/connect.txt`)).text();
    expect(connectOn).toBe(connectOff);

    const portalOff = await (await fetch(`${offSrv.base}/city/api/portal`)).text();
    const portalOn = await (await fetch(`${onSrv.base}/city/api/portal`)).text();
    expect(portalOn).toBe(portalOff);

    const docsText = [
      renderCityBotsDoc(onSrv.t.c.params),
      renderCityGuide(onSrv.t.c.params),
      renderAgentKitCityPromptTemplate(onSrv.t.c.params),
    ].join('\n');
    for (const slug of CATALOGED_WARD_SLUGS) {
      expect(connectOn).not.toContain(slug);
      expect(portalOn).not.toContain(slug);
      expect(docsText).not.toContain(slug);
      expect(JSON.stringify(viewOn)).not.toContain(slug);
    }

    // /city/api/public 开关关仅 3 区、开关开 12 区 20 站 37 边
    const pubOff = (await (await fetch(`${offSrv.base}/city/api/public`)).json()) as any;
    const pubOn = (await (await fetch(`${onSrv.base}/city/api/public`)).json()) as any;
    expect(pubOff.areas).toHaveLength(3);
    expect(pubOff.transit.stations).toHaveLength(3);
    expect(pubOff.transit.edges).toHaveLength(3);
    expect('lines' in pubOff.transit).toBe(false);

    expect(pubOn.areas).toHaveLength(12);
    expect(pubOn.transit.stations).toHaveLength(20);
    expect(pubOn.transit.edges).toHaveLength(37);
    expect(pubOn.transit.lines).toHaveLength(TRANSIT_LINES.length);
    for (const a of pubOn.areas.filter((x: any) => x.openness === 'cataloged')) {
      expect(a.places).toEqual([]);
      expect(a.weather).toBeNull();
    }
    // 开关关闭时 publicCityView 本身与无开关选项完全一致
    expect(publicCityView(offSrv.t.c)).toEqual(pubOff);
  });

  it('4. cataloged 片区在开关开时统一返回 422 area_not_open（中文原因+修法），开关关时返回 404 no_such_place', async () => {
    const tOn = makeCity({
      at: T0,
      expansion: { catalogedWards: true, wave3StageA: false, wave3StageARoommates: false },
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
    });
    const tOnLegacy = makeCity({
      at: T0,
      expansion: { catalogedWards: true, wave3StageA: false, wave3StageARoommates: false },
      capabilityRegistry: { enabled: false },
      housing: { enabled: true },
    });
    const tOff = makeCity({
      at: T0,
      expansion: { catalogedWards: false, wave3StageA: false, wave3StageARoommates: false },
      transit: { multimodal: false },
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
    });

    const bOn = tOn.bot('探路旅人');
    const bOnLegacy = tOnLegacy.bot('传统旅人');
    const bOff = tOff.bot('探路旅人');

    // (a) travel（含 capability registry 与 legacy 双路径、slug/station/masterplanId 别名）
    for (const target of ['shinonome:station', 'shinonome', 'st:shinonome', 'shinonome_cbd', 'aoiumi:station', 'tenku']) {
      const err = rejects(
        () => bOn.act({ type: 'travel', to: target }),
        'PRECONDITION_FAILED',
        'area_not_open',
      );
      expect(CITY_HTTP_STATUS[err.code]).toBe(422);
      expect(err.message).toContain('这片区还在建，暂时去不了');
      expect(err.toEnvelope().fix).toBeTruthy();

      rejects(
        () => bOnLegacy.act({ type: 'travel', to: target }),
        'PRECONDITION_FAILED',
        'area_not_open',
      );

      rejects(
        () => bOff.act({ type: 'travel', to: target }),
        'NOT_FOUND',
        'no_such_place',
      );
    }

    // (b) routePreview（寻路）
    const routeErr = rejects(
      () => routePreview(tOn.c, 'kumominato:station', 'shinonome:station'),
      'PRECONDITION_FAILED',
      'area_not_open',
    );
    expect(CITY_HTTP_STATUS[routeErr.code]).toBe(422);
    expect(routeErr.message).toContain('这片区还在建，暂时去不了');
    rejects(() => routePreview(tOff.c, 'kumominato:station', 'shinonome:station'), 'NOT_FOUND', 'no_such_place');

    // (c) prepareVisit（桥接出行）
    const prepBase = {
      request_id: 'prep-cat-1',
      protocol: 'city-bridge/1' as const,
      vocab_version: 'life1-0.2',
      mappings_version: MAPPINGS.version,
      visit_id: 'v-nia-cat',
      actor_id: 'nia',
      carry: { yen: 10_000, items: [COOKIE] },
      plan: { destination: 'shinonome:station', start_at_ms: T0, return_by_ms: T0 + 2 * HOUR },
    };
    const prepErr = rejects(() => prepareVisit(tOn.c, prepBase), 'PRECONDITION_FAILED', 'area_not_open');
    expect(CITY_HTTP_STATUS[prepErr.code]).toBe(422);
    rejects(() => prepareVisit(tOff.c, prepBase), 'PRECONDITION_FAILED', 'no_such_place');

    // (d) move_in / move_home（入住/换房）
    const moveErr = rejects(
      () => bOn.act({ type: 'move_in', home: 'shinonome:home-1' }),
      'PRECONDITION_FAILED',
      'area_not_open',
    );
    expect(CITY_HTTP_STATUS[moveErr.code]).toBe(422);
    const openHome = HOME_PLACES.find((h) => h.area === 'ryokogai')!;
    bOn.act({ type: 'move_in', home: openHome.id });
    const swapErr = rejects(
      () => bOn.act({ type: 'move_home', home: 'tsukimi:home-1' }),
      'PRECONDITION_FAILED',
      'area_not_open',
    );
    expect(CITY_HTTP_STATUS[swapErr.code]).toBe(422);

    // (e) enter_world(entry)
    const pNewOn = cityPrincipal(tOn.c, { id: 'newbie-cat-on', name: '新旅人' }, {});
    const enterErr = rejects(
      () => enterCity(tOn.c, pNewOn, { name: '新旅人', entry: 'shinonome:station' }),
      'PRECONDITION_FAILED',
      'area_not_open',
    );
    expect(CITY_HTTP_STATUS[enterErr.code]).toBe(422);
    const pNewOff = cityPrincipal(tOff.c, { id: 'newbie-cat-off', name: '新旅人关' }, {});
    rejects(
      () => enterCity(tOff.c, pNewOff, { name: '新旅人关', entry: 'shinonome:station' }),
      'BAD_REQUEST',
      'bad_entry',
    );
  });

  it('5. transitWindowAt 跨午夜（05:00–00:20）与日间不跨午夜（07:00–20:00）临界点全覆', () => {
    const tz = 'Asia/Tokyo';
    const ferryHours = { first: '07:00', last: '20:00' };
    const railHours = { first: '05:00', last: '00:20' };

    // 日间不跨午夜（07:00–20:00）：00:30 绝不回卷到前一日！
    const w0030 = transitWindowAt(tz, ferryHours, jst('2026-11-18', 0, 30));
    expect(w0030).toEqual({
      open: false,
      openMs: jst('2026-11-18', 7, 0),
      closeMs: jst('2026-11-18', 20, 0),
    });
    expect(transitWindowAt(tz, ferryHours, jst('2026-11-18', 6, 59)).open).toBe(false);
    expect(transitWindowAt(tz, ferryHours, jst('2026-11-18', 7, 0)).open).toBe(true);
    expect(transitWindowAt(tz, ferryHours, jst('2026-11-18', 19, 59)).open).toBe(true);
    expect(transitWindowAt(tz, ferryHours, jst('2026-11-18', 20, 0)).open).toBe(false);
    expect(transitWindowAt(tz, ferryHours, jst('2026-11-18', 20, 30))).toEqual({
      open: false,
      openMs: jst('2026-11-18', 7, 0),
      closeMs: jst('2026-11-18', 20, 0),
    });

    // 跨午夜（05:00–00:20）：00:00–00:19 属于前一日运营窗口且 open=true；00:20 停运；04:59 停运；05:00 首班开
    const w0000 = transitWindowAt(tz, railHours, jst('2026-11-18', 0, 0));
    expect(w0000).toEqual({
      open: true,
      openMs: jst('2026-11-17', 5, 0),
      closeMs: jst('2026-11-18', 0, 20),
    });
    expect(transitWindowAt(tz, railHours, jst('2026-11-18', 0, 19)).open).toBe(true);
    expect(transitWindowAt(tz, railHours, jst('2026-11-18', 0, 20)).open).toBe(false);
    expect(transitWindowAt(tz, railHours, jst('2026-11-18', 4, 59)).open).toBe(false);
    expect(transitWindowAt(tz, railHours, jst('2026-11-18', 5, 0))).toEqual({
      open: true,
      openMs: jst('2026-11-18', 5, 0),
      closeMs: jst('2026-11-19', 0, 20),
    });
    expect(transitWindowAt(tz, railHours, jst('2026-11-18', 23, 59)).open).toBe(true);
  });

  it('6. transitEdgeById 平行边精确查找、planRoute canUseEdge 动态子图与 lastTrainSafeDepartToMs 多式末班包络', () => {
    // 平行边精确按 id 区分，互不覆盖
    expect(transitEdgeById('te:l1-kumominato-sumizomecho')?.mode).toBe('train');
    expect(transitEdgeById('te:l5-kumominato-sumizomecho')?.mode).toBe('ferry');
    expect(transitEdgeById('te:l5-ryokogai-sumizomecho')?.mode).toBe('ferry');
    expect(transitEdgeById('te:l2-hiyorizaka-hotaruzawa')?.lineId).toBe('L2_north_express');
    expect(transitEdgeById('te:l4-hiyorizaka-hotaruzawa')?.lineId).toBe('L4_shisei_metro');
    expect(transitEdgeById('te:a1-hiyorizaka-hotaruzawa')?.mode).toBe('airship');
    expect(transitEdgeById('te:l4-aoiumi-kumominato')?.mode).toBe('train');
    expect(transitEdgeById('te:l6-aoiumi-kumominato')?.mode).toBe('train');
    expect(transitEdgeById('te:a2-aoiumi-kumominato')?.mode).toBe('airship');
    expect(transitEdgeById('te:l4-aoiumi-tsukimi')?.mode).toBe('train');
    expect(transitEdgeById('te:l3-aoiumi-tsukimi')?.mode).toBe('train');
    expect(transitEdgeById('te:l5-aoiumi-tsukimi')?.mode).toBe('ferry');
    expect(transitEdgeById('te:a2-aoiumi-tsukimi')?.mode).toBe('airship');

    // 环线在 cataloged 阶段按沿线片区开放态动态判定：不按闭环宣传
    expect(deriveLoopOperationalState('L1_seikan_loop')).toBe(false);
    expect(deriveLoopOperationalState('A1_skyport_ring')).toBe(false);

    // 构造三区内模拟平行多式联运边（云港 ↔ 棱光街：水巴 07:00-20:00 8分、飞艇 08:00-21:00 6分、铁道 05:00-00:20 10分）
    const baseRail = transitEdgeById('te:ryokogai-kumominato')!;
    const mockFerry: TransitEdge = {
      id: 'te:mock-ferry-kumominato-ryokogai',
      a: 'st:kumominato',
      b: 'st:ryokogai',
      line: '测试水上巴士',
      lineId: 'L5_fukogawa_ferry',
      mode: 'ferry',
      transportKind: 'ferry',
      minutes: 8,
      fareYen: 260,
      hours: { first: '07:00', last: '20:00' },
      serviceWindow: { firstMin: 420, lastMin: 1200 },
      weatherExposed: true,
      openness: 'livable',
      sources: ['sim-fares', 'sim-times', 'sim-hours'],
    };
    const mockAirship: TransitEdge = {
      id: 'te:mock-airship-kumominato-ryokogai',
      a: 'st:kumominato',
      b: 'st:ryokogai',
      line: '测试飞艇快线',
      lineId: 'A2_bay_express',
      mode: 'airship',
      transportKind: 'airport_link',
      minutes: 6,
      fareYen: 420,
      hours: { first: '08:00', last: '21:00' },
      serviceWindow: { firstMin: 480, lastMin: 1260 },
      weatherExposed: true,
      openness: 'livable',
      sources: ['sim-fares', 'sim-times', 'sim-hours'],
    };
    const customEdges = [...TRANSIT_EDGES, mockFerry, mockAirship];

    // (a) allowMultimodal=false 时过滤水巴/飞艇，仅走铁道（10 分）
    const railOnly = planRoute('kumominato:station', 'ryokogai:station', {
      edges: customEdges,
      allowMultimodal: false,
    });
    expect(railOnly?.minutes).toBe(10);
    expect(railOnly?.legs[0]).toMatchObject({ mode: 'train', edgeId: baseRail.id });

    // (b) allowMultimodal=true 时选更快飞艇（6 分）
    const withAirship = planRoute('kumominato:station', 'ryokogai:station', {
      edges: customEdges,
      allowMultimodal: true,
    });
    expect(withAirship?.minutes).toBe(6);
    expect(withAirship?.legs[0]).toMatchObject({ mode: 'airship', edgeId: mockAirship.id });

    // (c) 暴雨/强风下 isTransitWeatherSuspended 双端校验停航暴露边，自动回退地下/铁道
    const t = makeCity({ at: jst('2026-11-18', 15, 0) });
    t.c.commit(() => {
      applyWeather(
        t.c,
        [
          { area: 'kumominato', code: 63, temp_c: 15, precip_mm: 4.2, observed_at_ms: t.clock.t, hourly: [] },
          { area: 'ryokogai', code: 0, temp_c: 16, precip_mm: 0, observed_at_ms: t.clock.t, hourly: [] },
        ],
        t.clock.t,
      );
    });
    expect(isTransitWeatherSuspended(t.c, mockAirship)).toBe(true);
    expect(isTransitWeatherSuspended(t.c, mockFerry)).toBe(true);
    expect(isTransitWeatherSuspended(t.c, baseRail)).toBe(false);

    const stormRoute = planRoute('kumominato:station', 'ryokogai:station', {
      edges: customEdges,
      allowMultimodal: true,
      canUseEdge: (edge) => !isTransitWeatherSuspended(t.c, edge),
    });
    expect(stormRoute?.minutes).toBe(10);
    expect(stormRoute?.legs[0]).toMatchObject({ mode: 'train', edgeId: baseRail.id });

    // (d) lastTrainSafeDepartToMs：
    //   1) 暴雨天仅含暴露飞艇边时自动判停航（null）；
    //   2) 晴天仅含飞艇边时锚定 21:00；含多式平行边时动态包络越过 20:00 水巴与 21:00 飞艇，精确锚定 00:20 铁道末班
    expect(
      lastTrainSafeDepartToMs(
        t.c,
        'kumominato:station',
        'ryokogai:station',
        jst('2026-11-18', 15, 0),
        undefined,
        { edges: [mockAirship], allowMultimodal: true },
      ),
    ).toBeNull();

    const tClear = makeCity({ at: jst('2026-11-18', 15, 0) });
    const airshipOnlyCutoff = lastTrainSafeDepartToMs(
      tClear.c,
      'kumominato:station',
      'ryokogai:station',
      jst('2026-11-18', 15, 0),
      undefined,
      { edges: [mockAirship], allowMultimodal: true },
    );
    expect(airshipOnlyCutoff).toEqual({
      departByMs: jst('2026-11-18', 20, 55),
      closeMs: jst('2026-11-18', 21, 0),
    });

    const safeCutoff = lastTrainSafeDepartToMs(
      tClear.c,
      'kumominato:station',
      'ryokogai:station',
      jst('2026-11-18', 15, 0),
      undefined,
      { edges: customEdges, allowMultimodal: true },
    );
    expect(safeCutoff).toEqual({
      departByMs: jst('2026-11-19', 0, 15),
      closeMs: jst('2026-11-19', 0, 20),
    });
  });

  it('7. selectBoundedExits 在 3/6/7/8/12 区压测下零丢跨区主站；ENTRY_PLACES 严格由 livable 派生', () => {
    // ENTRY_PLACES 派生锁定
    expect(ENTRY_PLACES).toEqual(['kumominato:station', 'ryokogai:station']);
    expect(EXTERNAL_ENTRY_PLACES).toEqual(['kumominato:station', 'ryokogai:station']);
    expect(deriveExternalEntryPlaces(ALL_AREAS)).toEqual(['kumominato:station', 'ryokogai:station']);

    // 小于等于上限时原样保序返回
    const small = [
      { id: 'kumominato:terrace-south', area: 'kumominato', minutes: 4 },
      { id: 'ryokogai:station', area: 'ryokogai', minutes: 10 },
    ];
    expect(selectBoundedExits(small, 24, 'kumominato')).toEqual(small);

    // 3 / 6 / 7 / 8 / 12 区压测：模拟本地 25 个地点 + N-1 个跨区主站，裁剪至 24 后 0 丢跨区主站
    for (const wardCount of [3, 6, 7, 8, 12]) {
      const wards = ALL_AREAS.slice(0, wardCount);
      const currentArea = wards[0]!.id;
      const localExits = Array.from({ length: 25 }, (_, i) => ({
        id: `${currentArea}:shop-${i + 1}`,
        area: currentArea,
        minutes: 2 + i,
      }));
      const crossHubExits = wards.slice(1).map((w, idx) => ({
        id: `${w.id}:station`,
        area: w.id,
        minutes: 10 + idx * 3,
      }));
      const allExits = [...localExits, ...crossHubExits];
      const bounded = selectBoundedExits(allExits, 24, currentArea);
      expect(bounded.length).toBeLessThanOrEqual(24);
      const boundedIds = new Set(bounded.map((x) => x.id));
      for (const hub of crossHubExits) {
        expect(boundedIds.has(hub.id), `${wardCount} 区压测丢了跨区主站 ${hub.id}`).toBe(true);
      }
    }
  });

  it('8. weather 温度偏移按目录元数据派生（12 区对齐 C-05，未知区默认 0）与 WMO 0 晴空显式空值校验', () => {
    const expectedOffsets: Record<string, number> = {
      hiyorizaka: -0.5,
      ryokogai: 0.3,
      kumominato: -0.2,
      shinonome: 0.4,
      sumizomecho: -0.1,
      hotaruzawa: -2.2,
      aoiumi: -0.3,
      tsukimi: -0.6,
      hoshioka: -0.4,
      kagurazaka: 0.1,
      shirakawa: 0.0,
      tenku: -0.3,
    };
    for (const [id, offset] of Object.entries(expectedOffsets)) {
      expect(areaTempOffset(id), id).toBe(offset);
    }
    expect(areaTempOffset('future-unknown-ward')).toBe(0);

    expect(isValidWmoCode(0)).toBe(true);
    expect(isValidWmoCode(61)).toBe(true);
    expect(isValidWmoCode(null)).toBe(false);
    expect(isValidWmoCode(undefined)).toBe(false);
    expect(isValidWmoCode(Number.NaN)).toBe(false);
  });

  it('9. HTTP (/config、/public、/city/、/bridge/v1/catalog) 与 /city/play/ 前端去硬编码 + C-04 印泥色表与纹章', async () => {
    const offSrv = await startHttp({
      at: T0,
      expansion: { catalogedWards: false, wave3StageA: false, wave3StageARoommates: false },
      transit: { multimodal: false },
    });
    const onSrv = await startHttp({ at: T0, expansion: { catalogedWards: true, wave3StageA: false, wave3StageARoommates: false }, transit: { multimodal: true } });

    // /city/api/config
    const cfgOff = (await (await fetch(`${offSrv.base}/city/api/config`)).json()) as any;
    const cfgOn = (await (await fetch(`${onSrv.base}/city/api/config`)).json()) as any;
    expect(cfgOff.entry_stations.map((s: any) => s.place_id)).toEqual(['kumominato:station', 'ryokogai:station']);
    expect(cfgOff.areas).toHaveLength(3);
    expect(cfgOff.stations).toHaveLength(3);
    expect(cfgOff.flags).toEqual({ cataloged_wards: false, multimodal_transit: false });

    expect(cfgOn.entry_stations.map((s: any) => s.place_id)).toEqual(['kumominato:station', 'ryokogai:station']);
    expect(cfgOn.areas).toHaveLength(12);
    expect(cfgOn.stations).toHaveLength(20);
    expect(cfgOn.lines).toHaveLength(TRANSIT_LINES.length);
    expect(cfgOn.flags).toEqual({ cataloged_wards: true, multimodal_transit: true });

    // GET /city/ 公开页：开关开时显示规划在建灰显标签，但不把 cataloged 边混入开通铁道列表
    const cityHtmlOff = await (await fetch(`${offSrv.base}/city/`)).text();
    const cityHtmlOn = await (await fetch(`${onSrv.base}/city/`)).text();
    expect(cityHtmlOff).not.toContain('规划在建 · 暂未开放');
    expect(cityHtmlOn).toContain('规划在建 · 暂未开放');
    expect(cityHtmlOn).toContain('东云新都心');
    expect(cityHtmlOn).not.toContain('紫星深层地铁');

    // GET /city/api/route 对 cataloged 返回 422 area_not_open
    const badRoute = await fetch(`${onSrv.base}/city/api/route?from=kumominato:station&to=shinonome:station`);
    expect(badRoute.status).toBe(422);
    const badRouteBody = (await badRoute.json()) as any;
    expect(badRouteBody.reason).toBe('area_not_open');
    expect(badRouteBody.message).toContain('这片区还在建，暂时去不了');

    // Bridge GET /catalog 门控 mappings v9 扩城字段
    const catOff = (
      await (
        await fetch(`${offSrv.base}/city/bridge/v1/catalog`, {
          headers: { authorization: `Bearer ${BRIDGE_KEY}` },
        })
      ).json()
    ) as any;
    const catOn = (
      await (
        await fetch(`${onSrv.base}/city/bridge/v1/catalog`, {
          headers: { authorization: `Bearer ${BRIDGE_KEY}` },
        })
      ).json()
    ) as any;
    expect(catOff.mappings.version).toBe(9);
    expect('wards' in catOff.mappings).toBe(false);
    expect(catOn.mappings.version).toBe(9);
    expect(catOn.mappings.wards).toHaveLength(12);
    expect(catOn.mappings.stations).toHaveLength(20);
    expect(catOn.mappings.transit_edges).toHaveLength(37);

    // /city/play/ 前端静态红线检查
    const html = readFileSync(new URL('index.html', CITY_WEB_DIR), 'utf8');
    const css = readFileSync(new URL('style.css', CITY_WEB_DIR), 'utf8');
    const js = readFileSync(new URL('app.js', CITY_WEB_DIR), 'utf8');
    const jsCode = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    // index.html 零三区硬编码入口站与三站标题，具备动态容器与只读规划详情槽
    expect(html).toContain('id="entry-station-radios"');
    expect(html).toContain('id="travel-map-legend"');
    expect(html).toContain('id="travel-ward-detail"');
    expect(html).not.toContain('id="entry-kumominato"');
    expect(html).not.toContain('id="entry-ryokogai"');
    expect(html).not.toContain('三站铁道');

    // style.css 具备全局 [hidden] 保护与全部 C-04 印泥色表（--stamp-ink + color）+ 灰显规划节点类
    expect(css).toMatch(/\[hidden\]\s*\{[^}]*display:\s*none\s*!important/i);
    for (const ward of [
      'hiyorizaka',
      'ryokogai',
      'kumominato',
      'shinonome',
      'sumizomecho',
      'hotaruzawa',
      'aoiumi',
      'tsukimi',
      'kagurazaka',
    ]) {
      expect(css, `缺少 .stamp-ink-${ward}`).toContain(`.stamp-ink-${ward}`);
    }
    expect(css).toContain('--stamp-ink:');
    expect(css).toContain('.station-node-cataloged');
    expect(css).toContain('.rail-edge-cataloged');
    expect(css).toContain('.area-card-cataloged');
    expect(css).not.toMatch(/font-size\s*:\s*[\d.]+px/i);

    // app.js 零 RAIL_STATIONS/RAIL_EDGES，具备 4 个新增 C-04 纹章与零 innerHTML / .style
    expect(jsCode).not.toContain('RAIL_STATIONS');
    expect(jsCode).not.toContain('RAIL_EDGES');
    expect(jsCode).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/);
    expect(jsCode).not.toMatch(/\.style\b/);
    for (const emblem of ["'wings'", "'firefly'", "'ferris'", "'lighthouse'"]) {
      expect(jsCode, `缺少纹章分支 ${emblem}`).toContain(emblem);
    }
  });
});
