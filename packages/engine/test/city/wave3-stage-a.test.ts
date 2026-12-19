/**
 * 晴空都 Wave 3 · Stage A 引擎 1/2（东云新都心 shinonome + 墨染町 sumizomecho 升 transitable）全链路测试。
 *
 * 覆盖核心门禁：
 *  1. 开关默认关闭（city.expansion.wave3StageA / BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A），不升 schema（v34）、不升票价版本、mappings 保持 v9，目录版本升至 toto-p3.13；
 *  2. D1 四行组合真值表全接口验证（travel / route / enter_world / housing / exits / options / stamp_book / connect.txt / portal / config / public / /city/）；
 *  3. 核心三区路线、票价与末班车在开关前后逐字节不变；开关关闭态在 catalogedWards 开关两态下逐字节不变；
 *  4. 城域居民端到端（L4 紫星深层地铁、L1 晴环线、多式联运 L5 水上巴士、单段幂等扣费、双站印章、留痕、车站储物柜、自动贩卖机、水巴时段/强风停航切铁道兜底、展望台营业时段）；
 *  5. 室友访问（origin='house'）在 Stage A 开启时全部视图与回复与关闭态一致（D4），桥接 /catalog /weather /pulse 与 bridge_outbox 逐字节不变（D5），邀约与代存不泄露 Stage A 地点；
 *  6. 其余 7 个规划片区、st:shinonome-north 及仍关闭的规划边（含连到 shinonome/sumizomecho 的其余未开边）不可用、不泄露；
 *  7. 全三开关开启时 5 处新地点严守 D6 预算（exits <= 24，selfView <= 4.5 KB，renderSelfText <= 1.5 KB）且零 R0/R1 禁词；
 *  8. D7 关开关重启撤离（5 处地点逐一撤离、免费、you_arrived + diverted_from + place_disabled；在途行程干净结束不重复扣费不丢钱；储物柜与站章持久化）；
 *  9. 环线状态：deriveLoopOperationalState('L1_seikan_loop') 与 ('A1_skyport_ring') 仍为 false。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SeededRng } from '../../src/core/rng.js';
import {
  ALL_PLACE_ATMOSPHERES,
  ALL_PLACES,
  AREAS,
  CITY_CATALOG_VERSION,
  CITY_SCHEMA_VERSION,
  ENTRY_PLACES,
  FARE_RULE_VERSION,
  MAPPINGS,
  PLACE_ATMOSPHERES,
  PLACES,
  SELF_VIEW_MAX_BYTES,
  STATION_STAMPS,
  STATIONS,
  TRANSIT_EDGES,
  WAVE3_STAGE_A_PLACES,
  cityCommand,
  cityPrincipal,
  createCity,
  deriveLoopOperationalState,
  enterCity,
  lastTrainSafeDepartMs,
  lastTrainSafeDepartToMs,
  lockerItems,
  place,
  planRoute,
  planRouteFor,
  prepareVisit,
  publicCityView,
  publicPlaces,
  readOutbox,
  renderSelfText,
  resolveCityParams,
  routePreview,
  runReconcile,
  selfView,
  stampBookView,
  validateCatalog,
  wave3StageAOpenFor,
} from '../../src/city/index.js';
import {
  effectiveDocParams,
  renderAgentKitCityPromptTemplate,
  renderCityBotsDoc,
  renderCityGuide,
} from '../../src/city/action-docs.js';
import { renderConnectText } from '../../src/city/connect.js';
import { mountCity } from '../../src/city/http.js';
import { applyWeather } from '../../src/city/weather.js';
import { FakeClock } from '../helpers.js';
import { COOKIE, HOUSE, HOUR, KISSA, MIN, T0, makeCity, rejects } from './helpers.js';

const BRIDGE_KEY = 'test-wave3-stage-a-bridge-key';
const ROOT_DIR = new URL('../../../../', import.meta.url);

const STAGE_A_PLACES = [
  'shinonome:station',
  'shinonome:twin-towers-observatory',
  'shinonome:mirror-plaza',
  'sumizomecho:station',
  'sumizomecho:canal-pier',
] as const;

const OTHER_PLANNED_DISTRICTS = [
  'hotaruzawa',
  'aoiumi',
  'tsukimi',
  'hoshioka',
  'kagurazaka',
  'shirakawa',
  'tenku',
] as const;

const OTHER_PLANNED_NAMES = [
  '萤泽森林',
  '碧海湾岸',
  '月见丘',
  '星丘高地',
  '神乐坂新巷',
  '白川水乡',
  '天穹空港',
  '东云北站',
] as const;

function jst(date: string, h: number, m: number): number {
  const [y, mo, d] = date.split('-').map(Number);
  return Date.UTC(y!, mo! - 1, d!, h - 9, m, 0);
}

describe('Wave 3 · Stage A 引擎 1/2（shinonome + sumizomecho 升 transitable）', () => {
  const servers: Server[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function startHttp(opts: Parameters<typeof makeCity>[0] = {}) {
    const t = makeCity({
      ...opts,
      expansion: { catalogedWards: false, wave3StageA: false, ...opts.expansion },
      transit: { multimodal: false, ...opts.transit },
    });
    const app = express();
    app.use(express.json());
    mountCity(app, t.c, () => {}, {
      bridgeKey: BRIDGE_KEY,
      publicPortal: { enabled: true },
    });
    const srv = createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const port = (srv.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    return { t, base };
  }

  it('1. 开关默认关闭、环境变量解析生效、版本与静态基线守恒、validateCatalog 零错误', () => {
    expect(CITY_SCHEMA_VERSION).toBe(35);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(FARE_RULE_VERSION).toBe('sim-2026-11');
    expect(MAPPINGS.version).toBe(9);
    expect(ENTRY_PLACES).toEqual(['kumominato:station', 'ryokogai:station']);
    expect(validateCatalog()).toEqual([]);

    // 静态基线常量不变（D2）
    expect(AREAS).toHaveLength(3);
    expect(STATIONS).toHaveLength(3);
    expect(TRANSIT_EDGES).toHaveLength(3);
    expect(STATION_STAMPS).toHaveLength(3);
    expect(PLACES.some((p) => p.area === 'shinonome' || p.area === 'sumizomecho')).toBe(false);
    expect(WAVE3_STAGE_A_PLACES).toHaveLength(5);
    expect(ALL_PLACES).toHaveLength(PLACES.length + 5 + 6);
    expect(ALL_PLACE_ATMOSPHERES).toHaveLength(PLACE_ATMOSPHERES.length + 5 + 6);

    const cfgDefault = loadConfig(undefined, {});
    expect(cfgDefault.city.expansion.wave3StageA).toBe(false);
    expect(resolveCityParams({}).expansionWave3StageA).toBe(false);

    const cfg1 = loadConfig(undefined, { BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A: '1' });
    expect(cfg1.city.expansion.wave3StageA).toBe(true);
    const cfgTrue = loadConfig(undefined, { BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A: 'true' });
    expect(cfgTrue.city.expansion.wave3StageA).toBe(true);
    const cfgZero = loadConfig(undefined, { BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A: '0' });
    expect(cfgZero.city.expansion.wave3StageA).toBe(false);

    const tDefault = makeCity({ expansion: { catalogedWards: false, wave3StageA: false }, transit: { multimodal: false } });
    expect(tDefault.c.expansionWave3StageAEnabled).toBe(false);
    const tOn = makeCity({ expansion: { catalogedWards: false, wave3StageA: true, wave3StageARoommates: false }, transit: { multimodal: false } });
    expect(tOn.c.expansionWave3StageAEnabled).toBe(true);
  });

  it('2. D1 四行组合真值表：travel / route / enter_world / housing / exits / options / stamp_book / connect.txt / portal / config / public / /city/', async () => {
    const matrix = [
      { catalogedWards: false, wave3StageA: false },
      { catalogedWards: true, wave3StageA: false },
      { catalogedWards: false, wave3StageA: true },
      { catalogedWards: true, wave3StageA: true },
    ] as const;

    for (const row of matrix) {
      const { t, base } = await startHttp({
        at: jst('2026-11-17', 11, 0),
        housing: { enabled: true },
        capabilityRegistry: { enabled: true },
        expansion: { catalogedWards: row.catalogedWards, wave3StageA: row.wave3StageA, wave3StageARoommates: false },
        transit: { multimodal: false },
      });
      const b = t.bot('旅人', { entry: 'ryokogai:station' });
      const bLegacyTest = makeCity({
        at: jst('2026-11-17', 11, 0),
        housing: { enabled: true },
        capabilityRegistry: { enabled: false },
        expansion: { catalogedWards: row.catalogedWards, wave3StageA: row.wave3StageA, wave3StageARoommates: false },
        transit: { multimodal: false },
      });
      const bLegacy = bLegacyTest.bot('旧链旅人', { entry: 'ryokogai:station' });

      // (a) travel + route（注册表与旧链一致）
      if (row.wave3StageA) {
        const preview = routePreview(t.c, 'ryokogai:station', 'shinonome:station');
        expect(preview).toMatchObject({ fare_yen: 200, minutes: 11 });
        const httpRoute = await fetch(`${base}/city/api/route?from=ryokogai:station&to=shinonome:station`);
        expect(httpRoute.status).toBe(200);
        const rAct = b.act({ type: 'travel', to: 'shinonome:station' });
        expect(rAct).toMatchObject({ status: 'accepted' });
        const rLegacy = bLegacy.act({ type: 'travel', to: 'shinonome:station' });
        expect(rLegacy).toMatchObject({ status: 'accepted' });
      } else {
        const expectedCode = row.catalogedWards ? 'PRECONDITION_FAILED' : 'NOT_FOUND';
        const expectedReason = row.catalogedWards ? 'area_not_open' : 'no_such_place';
        rejects(() => routePreview(t.c, 'ryokogai:station', 'shinonome:station'), expectedCode, expectedReason);
        const httpRoute = await fetch(`${base}/city/api/route?from=ryokogai:station&to=shinonome:station`);
        expect(httpRoute.status).toBe(row.catalogedWards ? 422 : 404);
        rejects(() => b.act({ type: 'travel', to: 'shinonome:station' }), expectedCode, expectedReason);
        rejects(() => bLegacy.act({ type: 'travel', to: 'shinonome:station' }), expectedCode, expectedReason);
      }

      // (b) enter_world：Stage A 站绝不是进城口（D6）
      const pEntry = cityPrincipal(t.c, { id: `entry-${row.catalogedWards}-${row.wave3StageA}`, name: '新来客' });
      if (!row.wave3StageA && row.catalogedWards) {
        rejects(
          () => enterCity(t.c, pEntry, { name: '新来客', entry: 'shinonome:station' }),
          'PRECONDITION_FAILED',
          'area_not_open',
        );
      } else {
        rejects(
          () => enterCity(t.c, pEntry, { name: '新来客', entry: 'shinonome:station' }),
          'BAD_REQUEST',
          'bad_entry',
        );
      }

      // (c) housing move_in / move_home 指向 Stage A 与其余规划片区
      const bHouse = t.bot('看房客', { entry: 'ryokogai:station' });
      if (row.wave3StageA || row.catalogedWards) {
        rejects(() => bHouse.act({ type: 'move_in', home: 'shinonome' }), 'PRECONDITION_FAILED', 'area_not_open');
        rejects(() => bHouse.act({ type: 'move_in', home: 'sumizomecho' }), 'PRECONDITION_FAILED', 'area_not_open');
      } else {
        rejects(() => bHouse.act({ type: 'move_in', home: 'shinonome' }), 'NOT_FOUND', 'no_such_home');
      }
      if (row.catalogedWards) {
        rejects(() => bHouse.act({ type: 'move_in', home: 'hotaruzawa' }), 'PRECONDITION_FAILED', 'area_not_open');
      } else {
        rejects(() => bHouse.act({ type: 'move_in', home: 'hotaruzawa' }), 'NOT_FOUND', 'no_such_home');
      }

      // 先入住合法住处再测 move_home
      bHouse.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
      if (row.wave3StageA || row.catalogedWards) {
        rejects(() => bHouse.act({ type: 'move_home', home: 'shinonome' }), 'PRECONDITION_FAILED', 'area_not_open');
      } else {
        rejects(() => bHouse.act({ type: 'move_home', home: 'shinonome' }), 'NOT_FOUND', 'no_such_home');
      }

      // (d) exits / options / stamp_book
      const view = bHouse.view() as any;
      const exitIds = (view.here.exits as Array<{ id: string }>).map((e) => e.id);
      if (row.wave3StageA) {
        expect(exitIds).toContain('shinonome:station');
      } else {
        expect(exitIds).not.toContain('shinonome:station');
        expect(exitIds).not.toContain('sumizomecho:station');
      }
      const book = stampBookView(t.c, bHouse.id);
      expect(book.total).toBe(row.wave3StageA ? 5 : 3);
      expect(book.stamps.map((s) => s.stamp_id).includes('stamp:shinonome')).toBe(row.wave3StageA);
      expect(book.stamps.map((s) => s.stamp_id).includes('stamp:sumizomecho')).toBe(row.wave3StageA);

      // (e) connect.txt & action-docs
      const docParams = effectiveDocParams(t.c);
      const connectTxt = renderConnectText(docParams, { mcpPublicUrl: 'https://example.invalid/mcp', requestsPerMinute: 120 });
      const guideTxt = renderCityGuide(docParams);
      const botsDoc = renderCityBotsDoc(docParams);
      const kitPrompt = renderAgentKitCityPromptTemplate(docParams);
      for (const txt of [connectTxt, guideTxt, botsDoc, kitPrompt]) {
        if (row.wave3StageA) {
          expect(txt).toContain('shinonome:station');
          expect(txt).toContain('sumizomecho:station');
        } else {
          expect(txt).not.toContain('shinonome:station');
          expect(txt).not.toContain('sumizomecho:station');
        }
        // 其余 7 个规划片区在任何文档中绝不泄露
        for (const planned of OTHER_PLANNED_NAMES) {
          expect(txt).not.toContain(planned);
        }
      }

      // (f) /city/api/config, /city/api/public, /city/api/portal, /city/welcome, /city/
      const cfg = (await (await fetch(`${base}/city/api/config`)).json()) as any;
      const pub = (await (await fetch(`${base}/city/api/public`)).json()) as any;
      const portal = (await (await fetch(`${base}/city/api/portal`)).json()) as any;
      const welcomeHtml = await (await fetch(`${base}/city/welcome`)).text();
      const cityHtml = await (await fetch(`${base}/city/`)).text();

      const expectedAreaCount = row.catalogedWards ? 12 : row.wave3StageA ? 5 : 3;
      expect(cfg.areas).toHaveLength(expectedAreaCount);
      expect(pub.areas).toHaveLength(expectedAreaCount);
      expect(portal.weather).toHaveLength(row.wave3StageA ? 5 : 3);

      if (row.wave3StageA) {
        expect(cfg.flags.wave3_stage_a).toBe(true);
        expect(pub.areas.find((a: any) => a.id === 'shinonome')?.openness).toBe('transitable');
        expect(pub.areas.find((a: any) => a.id === 'sumizomecho')?.openness).toBe('transitable');
        expect(cityHtml).toContain('东云新都心');
        expect(cityHtml).toContain('墨染町');
        expect(welcomeHtml).toContain('东云新都心');
        expect(welcomeHtml).toContain('墨染町');
        if (!row.catalogedWards) {
          for (const other of OTHER_PLANNED_DISTRICTS) {
            expect(pub.areas.some((a: any) => a.id === other)).toBe(false);
            expect(cfg.areas.some((a: any) => a.id === other)).toBe(false);
          }
          for (const plannedName of OTHER_PLANNED_NAMES) {
            expect(cityHtml).not.toContain(plannedName);
            expect(welcomeHtml).not.toContain(plannedName);
          }
        }
      } else {
        expect('wave3_stage_a' in cfg.flags).toBe(false);
        expect(welcomeHtml).not.toContain('东云新都心');
        expect(welcomeHtml).not.toContain('墨染町');
        if (!row.catalogedWards) {
          expect(cityHtml).not.toContain('东云新都心');
          expect(cityHtml).not.toContain('墨染町');
        }
      }
    }
  }, 60_000);

  it('3. 核心三区路线、票价、末班车在 Stage A 开关前后完全不变；关开关态两组合快照一致', () => {
    const tOff = makeCity({ at: jst('2026-11-17', 11, 0), expansion: { catalogedWards: false, wave3StageA: false }, transit: { multimodal: false } });
    const tOn = makeCity({
      at: jst('2026-11-17', 11, 0),
      expansion: { catalogedWards: true, wave3StageA: true },
      transit: { multimodal: true },
    });

    const coreStations = ['hiyorizaka:station', 'ryokogai:station', 'kumominato:station'] as const;
    for (const from of coreStations) {
      for (const to of coreStations) {
        if (from === to) continue;
        const rOff = planRouteFor(tOff.c, from, to);
        const rOn = planRouteFor(tOn.c, from, to);
        expect(rOn).toEqual(rOff);
      }
    }
    const corePlaces = [
      'hiyorizaka:shotengai',
      'ryokogai:kissa-tomoshibi',
      'kumominato:books-umibe',
    ] as const;
    for (const p of corePlaces) {
      expect(lastTrainSafeDepartToMs(tOn.c, p, 'hiyorizaka:station', tOn.c.now())).toEqual(
        lastTrainSafeDepartToMs(tOff.c, p, 'hiyorizaka:station', tOff.c.now()),
      );
      expect(lastTrainSafeDepartMs(tOn.c, p, tOn.c.now())).toEqual(
        lastTrainSafeDepartMs(tOff.c, p, tOff.c.now()),
      );
    }

    // 开关关闭时在 catalogedWards 关/开下分别与基线一致
    const tCatOffA = makeCity({ at: T0, expansion: { catalogedWards: false, wave3StageA: false }, transit: { multimodal: false } });
    const tCatOffB = makeCity({ at: T0, params: { expansionCatalogedWards: false, expansionWave3StageA: false }, transit: { multimodal: false } });
    expect(publicCityView(tCatOffA.c)).toEqual(publicCityView(tCatOffB.c));
    expect(
      renderConnectText(effectiveDocParams(tCatOffA.c), { mcpPublicUrl: 'https://example.invalid/mcp', requestsPerMinute: 120 }),
    ).toBe(
      renderConnectText(effectiveDocParams(tCatOffB.c), { mcpPublicUrl: 'https://example.invalid/mcp', requestsPerMinute: 120 }),
    );
  });

  it('4. 城域居民端到端：L4/L1/L5 出行、幂等单段扣费、双站印章、留痕、储物柜、贩卖机、水巴夜间/强风降级铁道与展望台闭馆', () => {
    const t = makeCity({
      at: jst('2026-11-17', 11, 0),
      expansion: { catalogedWards: false, wave3StageA: true, wave3StageARoommates: false },
      transit: { multimodal: true },
      params: { tracesEnabled: true },
    });
    const b = t.bot('东云旅人', { entry: 'ryokogai:station' });
    const purseBefore = (b.view() as any).wallet.yen as number;

    // 4a. ryokogai -> shinonome (L4 紫星深层地铁, 11m, 200 空币)
    const rGo = b.act({ type: 'travel', to: 'shinonome:station' }) as any;
    expect(rGo.status).toBe('accepted');
    expect(rGo.trip.fare_yen).toBe(200);
    expect(rGo.trip.minutes).toBe(11);
    const goTripId = rGo.trip.trip_id as string;
    t.run(12 * MIN);
    expect((b.view() as any).here.place.id).toBe('shinonome:station');
    expect((b.view() as any).wallet.yen).toBe(purseBefore - 200);
    // 核验幂等键 trip:<id>:leg:0 只扣一次
    const legEntries = t.c.db.all<{ cause_key: string; kind: string }>(
      'SELECT cause_key, kind FROM ledger_transactions WHERE cause_key LIKE ?',
      `trip:${goTripId}:leg:%`,
    );
    expect(legEntries).toEqual([{ cause_key: `trip:${goTripId}:leg:0`, kind: 'fare' }]);

    // 4b. 收集东云新都心站章 + 使用车站贩卖机 + 车站储物柜
    const st1 = b.act({ type: 'stamp_station' }) as any;
    expect(st1.newly_stamped).toBe(true);
    expect(st1.stamp.stamp_id).toBe('stamp:shinonome');
    expect(st1.stamp.emblem).toBe('wings');

    const buyRes = b.act({ type: 'buy', sku: 'green_tea' }) as any;
    expect(buyRes.status).toBe('completed');
    const waterId = buyRes.item.item_id as string;
    const storeRes = b.act({ type: 'store_locker', item_id: waterId }) as any;
    expect(storeRes.status).toBe('completed');
    const takeRes = b.act({ type: 'take_locker', item_id: storeRes.stored.item_id }) as any;
    expect(takeRes.status).toBe('completed');

    // 4c. 步行去东云双塔展望台留痕（10:00–21:00 营业）
    b.act({ type: 'travel', to: 'shinonome:twin-towers-observatory' });
    t.run(8 * MIN);
    expect((b.view() as any).here.place.id).toBe('shinonome:twin-towers-observatory');
    const traceObs = b.act({ type: 'leave_trace', text: '今天东云海风清澈。' }) as any;
    expect(traceObs.status).toBe('completed');

    // 镜面广场不在 trace_spot 白名单中
    b.act({ type: 'travel', to: 'shinonome:mirror-plaza' });
    t.run(12 * MIN);
    expect((b.view() as any).here.place.id).toBe('shinonome:mirror-plaza');
    rejects(() => b.act({ type: 'leave_trace', text: '这里不能留痕' }), 'PRECONDITION_FAILED', 'not_at_trace_spot');

    // 4d. 经 L4 回棱光坊站，再乘 L5 浮光川水上巴士到墨染町站（白天晴天）
    b.act({ type: 'travel', to: 'ryokogai:station' });
    t.run(20 * MIN);
    expect((b.view() as any).here.place.id).toBe('ryokogai:station');

    const ferryPreview = routePreview(t.c, 'ryokogai:station', 'sumizomecho:station') as any;
    expect(ferryPreview.legs.some((l: any) => l.mode === 'ferry' && l.line === '浮光川水上巴士')).toBe(true);
    expect(ferryPreview.fare_yen).toBe(220);

    const ferryAct = b.act({ type: 'travel', to: 'sumizomecho:station' }) as any;
    expect(ferryAct.trip.fare_yen).toBe(220);
    t.run(20 * MIN);
    expect((b.view() as any).here.place.id).toBe('sumizomecho:station');

    // 墨染町站无自动贩卖机，有印章台与储物柜
    rejects(() => b.act({ type: 'buy', sku: 'green_tea' }), 'PRECONDITION_FAILED', 'no_such_good');
    const st2 = b.act({ type: 'stamp_station' }) as any;
    expect(st2.newly_stamped).toBe(true);
    expect(st2.stamp.stamp_id).toBe('stamp:sumizomecho');
    expect(st2.stamp.emblem).toBe('books');

    // 步行去墨染运河码头留痕
    b.act({ type: 'travel', to: 'sumizomecho:canal-pier' });
    t.run(6 * MIN);
    expect((b.view() as any).here.place.id).toBe('sumizomecho:canal-pier');
    const tracePier = b.act({ type: 'leave_trace', text: '运河水色泛着靛青。' }) as any;
    expect(tracePier.status).toBe('completed');

    // 4e. L1 晴环线：墨染町 -> 云港（200 空币, 11m）
    const b2 = t.bot('云港旅人', { entry: 'kumominato:station' });
    const l1Go = b2.act({ type: 'travel', to: 'sumizomecho:station' }) as any;
    expect(l1Go.trip.fare_yen).toBe(200);
    expect(l1Go.trip.minutes).toBe(11);
    t.run(12 * MIN);
    expect((b2.view() as any).here.place.id).toBe('sumizomecho:station');

    // 4f. 强风/暴雨导致水巴停航时，从棱光坊去墨染町自动改走铁道（L1 经云港）
    const stormAt = t.clock.t;
    const stormAreas = ['hiyorizaka', 'ryokogai', 'kumominato', 'shinonome', 'sumizomecho'];
    t.c.commit(() =>
      applyWeather(
        t.c,
        stormAreas.map((area) => ({
          area,
          code: 65,
          temp_c: 15,
          precip_mm: 12,
          observed_at_ms: stormAt,
          hourly: [],
        })),
        stormAt,
      ),
    );
    const stormRoute = routePreview(t.c, 'ryokogai:station', 'sumizomecho:station') as any;
    expect(stormRoute.legs.every((l: any) => l.mode === 'train')).toBe(true);
    expect(stormRoute.fare_yen).toBe(400);

    // 4g. 21:00 JST（水巴 07:00–20:00 收航之后 + 展望台 10:00–21:00 闭馆之后）
    const tNight = makeCity({
      at: jst('2026-11-17', 21, 30),
      expansion: { catalogedWards: false, wave3StageA: true, wave3StageARoommates: false },
      transit: { multimodal: true },
    });
    const bNight = tNight.bot('夜行客', { entry: 'ryokogai:station' });
    const nightRoute = routePreview(tNight.c, 'ryokogai:station', 'sumizomecho:station') as any;
    expect(nightRoute.legs.every((l: any) => l.mode === 'train')).toBe(true);
    expect(nightRoute.fare_yen).toBe(400);
    const nightTravel = bNight.act({ type: 'travel', to: 'sumizomecho:station' }) as any;
    expect(nightTravel.status).toBe('accepted');
    expect(nightTravel.trip.fare_yen).toBe(400);
    // 展望台 21:30 闭馆拒入
    const bObsNight = tNight.bot('夜望客', { entry: 'ryokogai:station' });
    rejects(
      () => bObsNight.act({ type: 'travel', to: 'shinonome:twin-towers-observatory' }),
      'PRECONDITION_FAILED',
      'place_closed',
    );
  });

  it('5. D4/D5 室友与内核桥接完全隔离：两态下室友视图同关开关，桥接 /catalog /weather /pulse 与 outbox 逐字节不变', async () => {
    for (const catalogedWards of [false, true]) {
      const sOff = await startHttp({
        at: jst('2026-11-17', 11, 0),
        expansion: { catalogedWards, wave3StageA: false, wave3StageARoommates: false },
        transit: { multimodal: true },
        appointments: { enabled: true },
        params: { tracesEnabled: true },
      });
      const sOn = await startHttp({
        at: jst('2026-11-17', 11, 0),
        expansion: { catalogedWards, wave3StageA: true, wave3StageARoommates: false },
        transit: { multimodal: true },
        appointments: { enabled: true },
        params: { tracesEnabled: true },
      });

      // 在开启实例里让外来 bot 去 Stage A 地点并留痕，确保不会污染桥接 /pulse 或室友视图
      const extOn = sOn.t.bot('城域先遣', { entry: 'ryokogai:station' });
      extOn.act({ type: 'travel', to: 'shinonome:twin-towers-observatory' });
      sOn.t.run(25 * MIN);
      extOn.act({ type: 'leave_trace', text: '室友不应看见这条东云留痕' });

      // 保持两实例时钟一致（也推进 sOff 25 分钟）
      sOff.t.run(25 * MIN);

      // (a) 桥接三接口逐字节一致（D5）
      const headers = { authorization: `Bearer ${BRIDGE_KEY}` };
      for (const ep of ['/city/bridge/v1/catalog', '/city/bridge/v1/weather', '/city/bridge/v1/pulse']) {
        const txtOff = await (await fetch(`${sOff.base}${ep}`, { headers })).text();
        const txtOn = await (await fetch(`${sOn.base}${ep}`, { headers })).text();
        expect(txtOn, `${ep} (catalogedWards=${catalogedWards})`).toBe(txtOff);
        expect(txtOn).not.toContain('shinonome:station');
        expect(txtOn).not.toContain('sumizomecho:station');
        expect(txtOn).not.toContain('室友不应看见这条东云留痕');
      }

      // (b) 室友 prepareVisit 指向 Stage A 被拒且原因与关开关完全一致
      const kOff = sOff.t.kernel('nia');
      const kOn = sOn.t.kernel('nia');
      const expectedErrCode = catalogedWards ? 'PRECONDITION_FAILED' : 'NOT_FOUND';
      const expectedReason = catalogedWards ? 'area_not_open' : 'no_such_place';
      rejects(
        () => prepareVisit(sOff.t.c, kOff.prepareBody({ yen: 10_000, items: [COOKIE], to: 'shinonome:station' })),
        'PRECONDITION_FAILED',
        expectedReason,
      );
      rejects(
        () => prepareVisit(sOn.t.c, kOn.prepareBody({ yen: 10_000, items: [COOKIE], to: 'shinonome:station' })),
        'PRECONDITION_FAILED',
        expectedReason,
      );

      // (c) 室友正常出行到棱光坊站，比较 selfView / renderSelfText / stamp_book / travel / route / outbox
      kOff.depart({ yen: 10_000, items: [COOKIE], to: 'ryokogai:station' });
      kOn.depart({ yen: 10_000, items: [COOKIE], to: 'ryokogai:station' });
      sOff.t.run(25 * MIN);
      sOn.t.run(25 * MIN);

      const niaIdOff = sOff.t.residentOf('nia');
      const niaIdOn = sOn.t.residentOf('nia');
      const niaResOff = sOff.t.c.mustResident(niaIdOff);
      const niaResOn = sOn.t.c.mustResident(niaIdOn);
      expect(wave3StageAOpenFor(sOn.t.c, niaResOn)).toBe(false);

      const vOff = selfView(sOff.t.c, niaResOff) as any;
      const vOn = selfView(sOn.t.c, niaResOn) as any;
      expect(vOn.here.exits).toEqual(vOff.here.exits);
      expect(vOn.stamp_book).toEqual(vOff.stamp_book);
      expect(stampBookView(sOn.t.c, niaIdOn)).toEqual(stampBookView(sOff.t.c, niaIdOff));
      // 去掉 visit_id 与实例签名 cursor 后对比紧凑文字视图
      const normText = (v: any) =>
        renderSelfText({ ...v, cursor: 'CUR', visit: v.visit ? { ...v.visit, visit_id: 'V' } : undefined });
      expect(normText(vOn)).toBe(normText(vOff));

      // 室友查路线与尝试 travel 去 Stage A
      rejects(
        () => routePreview(sOn.t.c, 'ryokogai:station', 'shinonome:station', { origin: 'house' }),
        expectedErrCode,
        expectedReason,
      );
      rejects(() => kOn.act({ type: 'travel', to: 'shinonome:station' }), expectedErrCode, expectedReason);

      // 先让外来 bot 到棱光坊站与室友打个招呼建立熟人关系，再验证不可把 Stage A 地点作为邀约地点发给室友（防 house_inbox 泄露）
      const extMeet = sOn.t.bot('邀约客', { entry: 'ryokogai:station' });
      extMeet.act({ type: 'say', text: '你好呀妮娅' });
      kOn.act({ type: 'say', text: '你好！' });
      rejects(
        () =>
          extMeet.act({
            type: 'propose_meet',
            to: niaIdOn,
            place: 'shinonome:mirror-plaza',
            at_ms: sOn.t.clock.t + 2 * HOUR,
          }),
        'PRECONDITION_FAILED',
        'area_not_open',
      );

      // 外来 bot 在东云站不可把室友指定为储物柜代存收件人（防 locker_pickups 泄露 Stage A）
      extOn.act({ type: 'travel', to: 'shinonome:station' });
      sOn.t.run(10 * MIN);
      const buyDrink = extOn.act({ type: 'buy', sku: 'green_tea' }) as any;
      rejects(
        () =>
          extOn.act({
            type: 'store_locker',
            item_id: buyDrink.item.item_id,
            recipient_id: niaIdOn,
          }),
        'PRECONDITION_FAILED',
        'area_not_open',
      );

      // 桥接 outbox 事件不含任何 Stage A 字样
      const outOn = readOutbox(sOn.t.c, 0, 100);
      const outJson = JSON.stringify(outOn);
      expect(outJson).not.toContain('shinonome');
      expect(outJson).not.toContain('sumizomecho');
    }
  });

  it('6. 其余 7 个规划片区、st:shinonome-north 与仍关闭的规划边（含连到 shinonome/sumizomecho 的其余边）不可用不泄露', () => {
    const t = makeCity({
      at: jst('2026-11-17', 11, 0),
      expansion: { catalogedWards: true, wave3StageA: true },
      transit: { multimodal: true },
    });
    const b = t.bot('探路客', { entry: 'ryokogai:station' });

    // 其余 7 片区不可前往
    for (const slug of OTHER_PLANNED_DISTRICTS) {
      rejects(() => b.act({ type: 'travel', to: `${slug}:station` }), 'PRECONDITION_FAILED', 'area_not_open');
    }
    // st:shinonome-north 保持 cataloged，不可前往
    rejects(() => b.act({ type: 'travel', to: 'shinonome:station-north' }), 'PRECONDITION_FAILED', 'area_not_open');

    // 从日和坂去东云新都心必须经棱光坊换乘（te:l4-hiyorizaka-shinonome 仍关闭，不可直达）
    const routeHiyoToShn = planRouteFor(t.c, 'hiyorizaka:station', 'shinonome:station')!;
    expect(routeHiyoToShn.legs.map((l) => l.edgeId)).toEqual(['te:hiyorizaka-ryokogai', 'te:l4-ryokogai-shinonome']);

    // 从云港去东云新都心必须经棱光坊换乘（te:l4-kumominato-shinonome 与 te:a1-kumominato-shinonome 仍关闭）
    const routeKumoToShn = planRouteFor(t.c, 'kumominato:station', 'shinonome:station')!;
    expect(routeKumoToShn.legs.map((l) => l.edgeId)).toEqual(['te:ryokogai-kumominato', 'te:l4-ryokogai-shinonome']);

    // 从云港去墨染町只能走 L1 铁道（te:l5-kumominato-sumizomecho 仍关闭，不可走水巴）
    const routeKumoToSmz = planRouteFor(t.c, 'kumominato:station', 'sumizomecho:station')!;
    expect(routeKumoToSmz.legs.map((l) => l.edgeId)).toEqual(['te:l1-kumominato-sumizomecho']);

    // /city/api/public 中 st:shinonome-north 与未开边保持 cataloged
    const pub = publicCityView(t.c) as any;
    const northSt = pub.transit.stations.find((s: any) => s.id === 'st:shinonome-north');
    expect(northSt?.openness).toBe('cataloged');
    for (const closedEdgeId of [
      'te:l4-hiyorizaka-shinonome',
      'te:l4-kumominato-shinonome',
      'te:a1-kumominato-shinonome',
      'te:l5-kumominato-sumizomecho',
    ]) {
      const e = pub.transit.edges.find((x: any) => x.id === closedEdgeId);
      expect(e?.openness).toBe('cataloged');
      expect(e?.open).toBe(false);
    }
  });

  it('7. D6 预算压测（全三开关开，5 处新地点 exits <= 24 / selfView <= 4.5KB / renderSelfText <= 1.5KB）与零 R0/R1 禁词', () => {
    const t = makeCity({
      at: jst('2026-11-17', 12, 0),
      expansion: { catalogedWards: true, wave3StageA: true },
      transit: { multimodal: true },
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      housing: { enabled: true },
      params: { tracesEnabled: true },
    });
    const b = t.bot('预算审计员', { entry: 'ryokogai:station' });

    for (const pid of STAGE_A_PLACES) {
      b.act({ type: 'travel', to: pid });
      t.run(45 * MIN);
      const v = b.view() as any;
      expect(v.here.place.id).toBe(pid);
      expect(v.here.exits.length, `${pid} exits`).toBeLessThanOrEqual(24);
      const jsonBytes = Buffer.byteLength(JSON.stringify(v), 'utf8');
      const textBytes = Buffer.byteLength(renderSelfText(v), 'utf8');
      expect(jsonBytes, `${pid} selfView bytes=${jsonBytes}`).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(textBytes, `${pid} renderSelfText bytes=${textBytes}`).toBeLessThanOrEqual(1536);
    }

    // 校验 5 处新地点及氛围文本不含任何 R0/R1 禁词
    const r0 = JSON.parse(readFileSync(new URL('docs/city/rename-r0.json', ROOT_DIR), 'utf8'));
    const r1 = JSON.parse(readFileSync(new URL('docs/city/rename-r1.json', ROOT_DIR), 'utf8'));
    const banned = new Set<string>();
    const collectOld = (obj: unknown) => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) {
        for (const x of obj) collectOld(x);
        return;
      }
      const rec = obj as Record<string, unknown>;
      if (typeof rec.old === 'string' && rec.old.length >= 2) banned.add(rec.old);
      for (const v of Object.values(rec)) collectOld(v);
    };
    collectOld(r0);
    collectOld(r1);
    const stageAText = JSON.stringify({
      places: WAVE3_STAGE_A_PLACES,
      atmospheres: ALL_PLACE_ATMOSPHERES.filter((a) => (STAGE_A_PLACES as readonly string[]).includes(a.placeId)),
    });
    for (const token of banned) {
      expect(stageAText, `Stage A 文案命中禁词 ${token}`).not.toContain(token);
    }
  });

  it('8. D7 关开关重启：5 处地点免费撤离（含 you_arrived/diverted_from/place_disabled）、在途行程不重复扣费不丢钱、储物柜与站章持久化', () => {
    const dir = mkdtempSync(join(tmpdir(), 'city-wave3-d7-'));
    tmpDirs.push(dir);
    const dbPath = join(dir, 'city.db');
    const clock = new FakeClock();
    clock.t = jst('2026-11-17', 11, 0);

    // Phase 1：开开关启动，安排 5 名居民分驻 5 处 Stage A 地点 + 3 名在途居民 + 存储物柜 + 盖两枚站章
    const c1 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('d7-1'),
      house: HOUSE,
      fetchWeather: null,
      params: { presenceLeaseMs: 4 * HOUR },
      expansion: { catalogedWards: false, wave3StageA: true, wave3StageARoommates: false },
      transit: { multimodal: true },
    });
    c1.startSync();

    const makeBot = (c: typeof c1, key: string, name: string, entry: string) => {
      const p = cityPrincipal(c, { id: key, name });
      const { resident } = enterCity(c, p, { name, entry });
      return resident;
    };

    const advanceDue = (c: typeof c1, ms: number) => {
      const target = clock.t + ms;
      while (clock.t < target) {
        const next = c.db.get<{ due_at: number }>(
          "SELECT MIN(due_at) AS due_at FROM scheduled_jobs WHERE status = 'pending'",
        )?.due_at;
        const step = Math.min(target, clock.t + 5 * MIN, next ?? target);
        if (step > clock.t) clock.t = step;
        c.runDue();
      }
    };

    // 5 名站立在 5 处 Stage A 地点的居民
    const standing: Array<{ id: string; place: string; expectedEvac: string; purseBefore: number; cursor: string }> = [];
    for (let i = 0; i < STAGE_A_PLACES.length; i++) {
      const pid = STAGE_A_PLACES[i]!;
      const entry = pid.startsWith('shinonome:') ? 'ryokogai:station' : 'kumominato:station';
      const r = makeBot(c1, `stand-${i}`, `驻留者${i}`, entry);
      cityCommand(c1, r.resident_id, `d7-go-00${i}`, { type: 'travel', to: pid });
      advanceDue(c1, 40 * MIN);
      expect(c1.resident(r.resident_id)!.place_id).toBe(pid);

      // 第一位在东云站买瓶装绿茶存入个人储物柜并盖东云站章；第四位在墨染站盖墨染站章
      if (pid === 'shinonome:station') {
        const bought = cityCommand(c1, r.resident_id, 'd7-buy-water', { type: 'buy', sku: 'green_tea' }) as any;
        cityCommand(c1, r.resident_id, 'd7-store-water', { type: 'store_locker', item_id: bought.item.item_id });
        cityCommand(c1, r.resident_id, 'd7-stamp-shn', { type: 'stamp_station' });
      }
      if (pid === 'sumizomecho:station') {
        cityCommand(c1, r.resident_id, 'd7-stamp-smz', { type: 'stamp_station' });
      }
      const vNow = selfView(c1, c1.mustResident(r.resident_id)) as any;
      const cur = c1.readResidentEvents(r.resident_id, null, 50).cursor;
      standing.push({
        id: r.resident_id,
        place: pid,
        expectedEvac: pid.startsWith('shinonome:') ? 'ryokogai:station' : 'kumominato:station',
        purseBefore: vNow.wallet.yen,
        cursor: cur,
      });
    }

    // 在途 A：正在从棱光坊坐 L4 去东云新都心站（已扣 200 空币）
    const rTripA = makeBot(c1, 'trip-a', '在途单段', 'ryokogai:station');
    const purseABefore = (selfView(c1, c1.mustResident(rTripA.resident_id)) as any).wallet.yen as number;
    cityCommand(c1, rTripA.resident_id, 'd7-trip-a-go', { type: 'travel', to: 'shinonome:station' });
    const purseAAfterDepart = (selfView(c1, c1.mustResident(rTripA.resident_id)) as any).wallet.yen as number;
    expect(purseAAfterDepart).toBe(purseABefore - 200);

    // 在途 B：多段行程从日和坂站去东云双塔展望台（第 0 段走 hiyorizaka-ryokogai 仍合法，第 1 段是 L4 已关闭）
    const rTripB = makeBot(c1, 'trip-b', '在途多段', 'ryokogai:station');
    cityCommand(c1, rTripB.resident_id, 'd7-trip-b-pre', { type: 'travel', to: 'hiyorizaka:station' });
    advanceDue(c1, 20 * MIN);
    const purseBBefore = (selfView(c1, c1.mustResident(rTripB.resident_id)) as any).wallet.yen as number;
    cityCommand(c1, rTripB.resident_id, 'd7-trip-b-go', { type: 'travel', to: 'shinonome:twin-towers-observatory' });
    const purseBAfterLeg0 = (selfView(c1, c1.mustResident(rTripB.resident_id)) as any).wallet.yen as number;
    expect(purseBAfterLeg0).toBe(purseBBefore - 200); // 只扣了第 0 段北环快线 200

    // 在途 C：坐 L5 水巴从棱光坊去墨染町站（已扣 220）
    const rTripC = makeBot(c1, 'trip-c', '在途水巴', 'ryokogai:station');
    const purseCBefore = (selfView(c1, c1.mustResident(rTripC.resident_id)) as any).wallet.yen as number;
    cityCommand(c1, rTripC.resident_id, 'd7-trip-c-go', { type: 'travel', to: 'sumizomecho:station' });
    const purseCAfterDepart = (selfView(c1, c1.mustResident(rTripC.resident_id)) as any).wallet.yen as number;
    expect(purseCAfterDepart).toBe(purseCBefore - 220);

    c1.close();

    // Phase 2：关闭 wave3StageA 重启
    const c2 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('d7-2'),
      house: HOUSE,
      fetchWeather: null,
      params: { presenceLeaseMs: 4 * HOUR },
      expansion: { catalogedWards: false, wave3StageA: false },
      transit: { multimodal: false },
    });
    c2.startSync();

    // 5 名站立居民全部免费撤离到约定核心站，并收到 you_arrived（diverted_from + reason:'place_disabled'）
    for (const s of standing) {
      const row = c2.mustResident(s.id);
      expect(row.place_id).toBe(s.expectedEvac);
      const vAfter = selfView(c2, row) as any;
      expect(vAfter.wallet.yen).toBe(s.purseBefore);
      const evs = c2.readResidentEvents(s.id, s.cursor, 20).events;
      const arrived = evs.find((e) => e.type === 'you_arrived');
      expect(arrived?.data).toMatchObject({
        place: s.expectedEvac,
        diverted_from: s.place,
        reason: 'place_disabled',
      });
    }

    // 推进时钟让全部在途行程结算：不得抛错、不得重复扣费、不丢钱、最终落在合法核心站
    advanceDue(c2, 40 * MIN);
    expect(c2.resident(rTripA.resident_id)!.place_id).toBe('ryokogai:station');
    expect((selfView(c2, c2.mustResident(rTripA.resident_id)) as any).wallet.yen).toBe(purseAAfterDepart);
    expect(c2.resident(rTripB.resident_id)!.place_id).toBe('ryokogai:station');
    expect((selfView(c2, c2.mustResident(rTripB.resident_id)) as any).wallet.yen).toBe(purseBAfterLeg0);
    expect(c2.resident(rTripC.resident_id)!.place_id).toBe('kumominato:station');
    expect((selfView(c2, c2.mustResident(rTripC.resident_id)) as any).wallet.yen).toBe(purseCAfterDepart);

    // 账实对账零异常
    const rec = runReconcile(c2, 'test-d7');
    expect(rec.ok).toBe(true);

    // 存在东云站的储物柜物品在关开关后可在棱光坊站直接取出
    const stand0 = standing[0]!;
    const storedItems = lockerItems(c2, stand0.id);
    expect(storedItems).toHaveLength(1);
    const takeAfterOff = cityCommand(c2, stand0.id, 'take-after-off', {
      type: 'take_locker',
      item_id: storedItems[0]!.item_id,
    }) as any;
    expect(takeAfterOff.status).toBe('completed');

    // 已盖的 Stage A 站章留在库里，但关开关时 stamp_book 隐藏且 total=3
    const rawStampRows = c2.db.all<{ stamp_id: string }>('SELECT stamp_id FROM resident_stamps');
    expect(rawStampRows.map((r) => r.stamp_id).sort()).toEqual(['stamp:shinonome', 'stamp:sumizomecho']);
    expect(stampBookView(c2, stand0.id)).toMatchObject({ collected: 0, total: 3 });
    expect((selfView(c2, c2.mustResident(stand0.id)) as any).stamp_book).toMatchObject({ collected: 0, total: 3 });
    c2.close();

    // Phase 3：重新开启 wave3StageA 后，已盖站章完整恢复可见
    const c3 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('d7-3'),
      house: HOUSE,
      fetchWeather: null,
      expansion: { catalogedWards: false, wave3StageA: true, wave3StageARoommates: false },
      transit: { multimodal: false },
    });
    c3.startSync();
    expect(stampBookView(c3, stand0.id)).toMatchObject({ collected: 1, total: 5 });
    expect(stampBookView(c3, standing[3]!.id)).toMatchObject({ collected: 1, total: 5 });
    c3.close();
  });

  it('9. 环线闭环状态：wave3StageA 开启后 L1 晴环线与 A1 环城飞艇仍保持未闭环（false）', () => {
    expect(deriveLoopOperationalState('L1_seikan_loop', { includeWave3StageA: true })).toBe(false);
    expect(deriveLoopOperationalState('A1_skyport_ring', { includeWave3StageA: true })).toBe(false);
    expect(
      deriveLoopOperationalState('L1_seikan_loop', { includeCataloged: true, includeWave3StageA: true }),
    ).toBe(false);
    expect(
      deriveLoopOperationalState('A1_skyport_ring', { includeCataloged: true, includeWave3StageA: true }),
    ).toBe(false);
  });
});
