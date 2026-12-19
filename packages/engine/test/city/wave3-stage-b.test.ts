/** Wave 3 Stage B：两层准入、站前生活、桥接映射与关闸恢复。 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SeededRng } from '../../src/core/rng.js';
import {
  CITY_CATALOG_VERSION, HOUSE_ENTRANCE, MAPPINGS, MAPPINGS_V10, MAPPINGS_V11,
  SELF_TEXT_MAX_BYTES, SELF_VIEW_MAX_BYTES, WAVE3_STAGE_A_PLACES, WAVE3_STAGE_B_PLACES,
  acquaintanceHandleFor, activitiesAtPlace, addPlain, createCity, createLockerDeposit,
  effectiveAreaOpenness, effectiveDocParams, effectiveEdgeOpenness, effectiveStationOpenness,
  enterCity, findCapability, leaveCity, place, planRouteFor, prepareVisit, publicCityView,
  publicPlace, publicPlaces, queryCommissions, queryConsignments, queryJobs, readHouseInbox,
  readOutbox, renderCityGuide, renderSelfText, resolveCityParams, routePreview, runReconcile,
  runningActivity, selfView, utf8Bytes, validateCatalog, wallet, wave3StageBOpenFor,
  type CityOptions, type CityPrincipal,
} from '../../src/city/index.js';
import { mountCity, renderCityPage } from '../../src/city/http.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUSE, HOUR, MIN, T0, rejects } from './helpers.js';

const RYO = 'ryokogai:station';
const KUMO = 'kumominato:station';
const SHIN = 'shinonome:station';
const SUMI = 'sumizomecho:station';
const TOWER = 'shinonome:twin-towers-observatory';
const PLAZA = 'shinonome:mirror-plaza';
const DESK = 'shinonome:crystal-exchange';
const SHOP = 'shinonome:sky-conbini';
const STAGE = 'sumizomecho:grand-theater';
const DYE = 'sumizomecho:dye-workshop';
const BOOK = 'sumizomecho:bokkodo';
const CAFE = 'sumizomecho:kohakutei';
const house = { origin: 'house' } as const;
const on = { enabled: true };
const off = { enabled: false };
const expansion = { catalogedWards: true, wave3StageA: true, wave3StageARoommates: true,
  wave3StageB: true, wave3StageBRoommates: true };
const cities = new Set<CityTest>();
const dirs: string[] = [];
afterEach(() => {
  for (const t of cities) t.c.close();
  cities.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// 直接传入实例选项，不经过会根据宿主环境补齐开关的 makeCity。
function city(options: Partial<CityOptions> = {}, at = T0) {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('stage-b'), house: HOUSE, fetchWeather: null,
    expansion, transit: { multimodal: true }, capabilityRegistry: on, activities: on,
    jobs: on, craft: on, consignment: on, appointments: on, inbox: { ...on, houseLetters: false },
    calendar: off, housing: off, wave1: { skyportPier: off, hiyorizakaBatch2: off },
    params: { tracesEnabled: true, houseViewTraces: true, transferLock24hEnabled: false, consignmentLeaseMs: HOUR },
    ...options,
  });
  const t = new CityTest(c, clock);
  cities.add(t);
  c.startSync();
  return t;
}

function persistentCity() {
  const dir = mkdtempSync(join(process.cwd(), '.stage-b-'));
  dirs.push(dir);
  return city({ dbPath: join(dir, 'city.db') });
}

function restart(t: CityTest, switches: CityOptions['expansion']) {
  const dbPath = t.c.db.path;
  t.c.close();
  cities.delete(t);
  return city({ dbPath, expansion: { ...expansion, ...switches } }, t.clock.t);
}

function balanced(t: CityTest) {
  expect(t.c.db.scalar('SELECT COALESCE(SUM(balance), 0) FROM accounts')).toBe(0);
  expect(runReconcile(t.c, 'stage-b')).toMatchObject({ ok: true });
}

async function bridge(t: CityTest) {
  const app = express();
  const bridgeKey = randomUUID();
  const dispose = mountCity(app, t.c, () => {}, { bridgeKey });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('测试端口不可用');
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${addr.port}/city${path}`, {
        headers: { authorization: `Bearer ${bridgeKey}` },
      });
      expect(res.status).toBe(200);
      return res.text();
    };
    return {
      catalog: await get('/bridge/v1/catalog'), weather: await get('/bridge/v1/weather'),
      pulse: await get('/bridge/v1/pulse'), config: await get('/api/config'),
    };
  } finally {
    await dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const docs = new URL('../../../../docs/city/', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('bridge-v1.schema.json', docs), 'utf8'));
const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(schema);
function valid(def: string, value: unknown) {
  const check = ajv.getSchema(`${schema.$id}#/$defs/${def}`);
  const ok = check(value);
  expect(ok, ajv.errorsText(check.errors)).toBe(true);
}

describe('Wave 3 Stage B', () => {
  it('默认关、环境变量与参数覆盖、前置开关和启动提示', () => {
    expect(loadConfig(undefined, {}).city.expansion).toMatchObject({ wave3StageB: false, wave3StageBRoommates: false });
    expect(resolveCityParams({})).toMatchObject({ expansionWave3StageB: false, expansionWave3StageBRoommates: false });
    for (const value of ['1', 'true', 'false', '0']) {
      const enabled = ['1', 'true'].includes(value);
      expect(loadConfig(undefined, {
        BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B: value, BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B_ROOMMATES: value,
      }).city.expansion).toMatchObject({ wave3StageB: enabled, wave3StageBRoommates: enabled });
    }
    const logs: string[] = [];
    const ignored = city({ expansion: { ...expansion, wave3StageA: false }, log: s => logs.push(s) }).c;
    expect(ignored.expansionWave3StageBEnabled).toBe(true);
    expect(wave3StageBOpenFor(ignored)).toBe(false);
    expect(ignored.bridgeMappings.version).toBe(9);
    expect(logs.join('')).toContain('忽略 city.expansion.wave3StageB。');
    for (const missing of ['wave3StageB', 'wave3StageARoommates'] as const) {
      logs.length = 0;
      const t = city({ expansion: { ...expansion, [missing]: false }, log: s => logs.push(s) });
      expect(wave3StageBOpenFor(t.c, house)).toBe(false);
      expect(t.c.bridgeMappings.version).toBe(missing === 'wave3StageB' ? 10 : 9);
      expect(logs.join('')).toContain('忽略 city.expansion.wave3StageBRoommates');
    }
    expect(city({ expansion: { wave3StageA: true }, params: { expansionWave3StageB: true } }).c.catalogScope())
      .toMatchObject({ includeWave3StageB: true });
    expect(() => city({ expansion: { ...expansion, catalogedWards: false } })).toThrow('catalogedWards');
    expect(() => city({ transit: { multimodal: false } })).toThrow('multimodal');
  });

  // 每次比较会依次启动两套本机 HTTP 服务，沿用 Stage A 桥接测试的 60 秒预算。
  it.each([[false, false], [false, true], [true, false], [true, true]])(
    '显式关闭与不传新参数完全一致（Stage A %s，室友 %s）', async (wave3StageA, wave3StageARoommates) => {
      const base = { catalogedWards: true, wave3StageA, wave3StageARoommates };
      const before = city({ expansion: base });
      const after = city({ expansion: { ...base, wave3StageB: false, wave3StageBRoommates: false } });
      const snapshot = async (t: CityTest) => ({
        places: publicPlaces(t.c.publicPlaceFilter()), map: publicCityView(t.c), page: renderCityPage(t.c),
        guide: renderCityGuide(effectiveDocParams(t.c)), endpoints: await bridge(t),
      });
      const result = await snapshot(after);
      expect(result).toEqual(await snapshot(before));
      for (const p of WAVE3_STAGE_B_PLACES) {
        expect(JSON.stringify(result)).not.toContain(p.id);
        expect(planRouteFor(after.c, RYO, p.id)).toBeNull();
      }
      for (const id of [TOWER, PLAZA]) expect(activitiesAtPlace(place(id), after.c)).toEqual([]);
    }, 60_000,
  );

  it('仅两区、三站、三边升格，六处支路必须经过本区主站，回家只走铁道和步行', () => {
    const { c } = city();
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(validateCatalog()).toEqual([]);
    const scope = c.catalogScope();
    for (const id of ['shinonome', 'sumizomecho']) {
      expect(effectiveAreaOpenness(id)).toBe('cataloged');
      expect(effectiveAreaOpenness(id, scope)).toBe('livable');
    }
    for (const id of ['st:shinonome', 'st:sumizomecho', 'st:sumizomecho-canal']) {
      expect(effectiveStationOpenness(id)).toBe('cataloged');
      expect(effectiveStationOpenness(id, scope)).toBe('livable');
    }
    expect(effectiveStationOpenness('st:shinonome-north', scope)).toBe('cataloged');
    for (const id of ['te:l4-ryokogai-shinonome', 'te:l1-kumominato-sumizomecho', 'te:l5-ryokogai-sumizomecho']) {
      expect(effectiveEdgeOpenness(id)).toBe('cataloged');
      expect(effectiveEdgeOpenness(id, scope)).toBe('livable');
    }
    expect(WAVE3_STAGE_B_PLACES.map(p => p.id)).toEqual([DESK, SHOP, STAGE, DYE, BOOK, CAFE]);
    for (const p of WAVE3_STAGE_B_PLACES) {
      const hub = p.area === 'shinonome' ? SHIN : SUMI;
      expect(publicPlace(p.id, c.publicPlaceFilter())?.attachedTo).toEqual([hub]);
      expect(planRouteFor(c, RYO, p.id)?.legs.at(-1)).toMatchObject({ from: hub, to: p.id, minutes: p.walkMinutes });
      const back = planRouteFor(c, p.id, HOUSE_ENTRANCE, undefined, house)!;
      expect(back.legs[0]).toMatchObject({ from: p.id, to: hub });
      expect(back.legs.every(l => l.mode === 'train' || l.mode === 'walk')).toBe(true);
      expect(renderCityGuide(effectiveDocParams(c))).toContain(p.name);
    }
    expect(WAVE3_STAGE_A_PLACES.some(p => findCapability(p, 'activities'))).toBe(false);
    const noFerry = city({ expansion: { ...expansion, wave3StageARoommates: false, wave3StageBRoommates: false },
      transit: { multimodal: false } });
    expect(planRouteFor(noFerry.c, RYO, STAGE)!.legs.some(l => l.mode === 'ferry')).toBe(false);
  });

  it('关闭模块时保留地点，能力、候选和现场卡片随开关隐藏', () => {
    const t = city({ jobs: off, craft: off, consignment: off, capabilityRegistry: off, activities: on });
    for (const id of [STAGE, TOWER, PLAZA, CAFE]) {
      expect(findCapability(publicPlace(id, t.c.publicPlaceFilter()), 'activities')).toBeUndefined();
    }
    expect(publicPlace(DESK, t.c.publicPlaceFilter())?.capabilities).toEqual([]);
    expect(findCapability(publicPlace(DYE, t.c.publicPlaceFilter()), 'consignment')).toBeUndefined();
    const b = t.bot('过路客');
    b.go(DESK);
    expect(b.view().here.jobs).toBeUndefined();
    expect(b.view().here.commissions).toBeUndefined();
    expect(b.view().can).not.toContain('work');
    expect(b.view().can).not.toContain('deliver_order');
    const noActs = city({ activities: off });
    expect(activitiesAtPlace(place(TOWER), noActs.c)).toEqual([]);
  });

  it('便利店购买、交易所打工和交单、四处活动分别完成并对账', () => {
    const t = city();
    const b = t.bot('连桥访客', { entry: RYO });
    b.go(SHOP);
    const before = b.view().wallet.yen;
    b.act({ type: 'buy', sku: 'onigiri' });
    expect(b.view().wallet.yen).toBe(before - 160);
    balanced(t);
    b.go(DESK);
    expect(b.view().here.jobs[0].id).toBe('shinonome:exchange-desk');
    const shift = b.act({ type: 'work', job: 'shinonome:exchange-desk' });
    expect(shift.wage_yen).toBe(480);
    t.run(20 * MIN);
    expect(wallet(t.c, b.id).balance).toBe(before - 160 + 480);
    balanced(t);
    const board = queryCommissions(t.c, t.c.mustResident(b.id), t.clock.t, DESK).boards[0]!;
    const order = board.orders[0]!;
    t.c.commit(() => addPlain(t.c, b.id, order.item_type, order.qty, null, 'acquired', 'test'));
    expect(b.act({ type: 'deliver_order', order_code: order.order_code })).toMatchObject({
      status: 'completed', reward_yen: order.reward_yen,
    });
    expect(wallet(t.c, b.id).balance).toBe(before - 160 + 480 + order.reward_yen);
    balanced(t);
    for (const [id, activity, minutes] of [
      [TOWER, 'observatory:skyline', 15], [PLAZA, 'mirror-plaza:clouds', 10],
      [STAGE, 'theater:rehearsal', 25], [CAFE, 'kohakutei:paper-boat', 15],
    ] as const) {
      b.go(id);
      expect(b.view().here.activities[0].id).toBe(activity);
      expect(b.act({ type: 'do', activity }).status).toBe('accepted');
      t.run(minutes * MIN);
      expect(b.events().some(e => e.type === 'activity_finish' && e.data.def_id === activity)).toBe(true);
      balanced(t);
    }
  });

  it('染坊寄售、成交和留痕，墨香堂买断、转售，再到琥珀亭漂流', () => {
    const t = city();
    const a = t.bot('制陶人', { entry: KUMO });
    const b = t.bot('读书人', { entry: KUMO });
    a.go(DYE);
    b.go(DYE);
    t.c.commit(() => addPlain(t.c, a.id, 'ceramic_tea_cup', 1, null, 'acquired', 'test'));
    const listing = a.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: 1200 }).consignment;
    expect(b.view().here.consignments[0].item_id).toBe(listing.item_id);
    balanced(t);
    const before = wallet(t.c, a.id).balance;
    expect(b.act({ type: 'take_shelf', item_id: listing.item_id }))
      .toMatchObject({ paid_yen: 1200, fee_yen: 120, seller_net_yen: 1080 });
    expect(wallet(t.c, a.id).balance).toBe(before + 1080);
    balanced(t);
    expect(a.act({ type: 'leave_trace', text: '桥下的水也是蓝的。' }).status).toBe('completed');
    expect(b.view().here.traces).toHaveLength(1);
    balanced(t);
    a.go(BOOK);
    b.go(BOOK);
    a.act({ type: 'buy', sku: 'paperback' });
    const book = a.act({ type: 'read_item', item: 'paperback', title: '百工手记', note: '从一只陶杯说起' }).item;
    expect(a.act({ type: 'drift_book', item_id: book.item_id })).toMatchObject({ mode: 'shelf', received_yen: 300 });
    expect(b.act({ type: 'take_book', item_id: book.item_id })).toMatchObject({ paid_yen: 350 });
    balanced(t);
    b.go(CAFE);
    expect(b.act({ type: 'drift_book', item_id: book.item_id }).mode).toBe('drift');
    balanced(t);
  });

  it.each([false, true])('室友 B 关闭时桥接与 Stage A 完全相同（A 室友 %s）', async wave3StageARoommates => {
    const gates = { ...expansion, wave3StageARoommates, wave3StageBRoommates: false };
    const base = city({ expansion: { ...gates, wave3StageB: false } });
    const t = city({ expansion: gates });
    const b = t.bot('运河访客', { entry: KUMO });
    b.go(DYE);
    b.act({ type: 'leave_trace', text: '木架上有新作。' });
    base.run(t.clock.t - base.clock.t);
    const { config: _, ...before } = await bridge(base);
    const { config, ...after } = await bridge(t);
    expect(JSON.parse(config).flags.wave3_stage_b).toBe(true);
    expect(after).toEqual(before);
    expect(JSON.parse(before.catalog).mappings.version).toBe(wave3StageARoommates ? 10 : 9);
    const k = t.kernel('nia');
    const body = k.prepareBody({ to: SHOP, yen: 2000 });
    const reason = wave3StageARoommates ? 'no_such_place' : 'area_not_open';
    rejects(() => prepareVisit(t.c, body), 'PRECONDITION_FAILED', reason);
    k.depart({ to: RYO, yen: 2000 });
    b.go(RYO);
    t.run(25 * MIN);
    b.act({ type: 'say', text: '下次一起逛逛吧。' });
    k.act({ type: 'say', text: '好啊。' });
    const rid = t.residentOf('nia');
    const who = t.c.mustResident(rid);
    for (const p of WAVE3_STAGE_B_PLACES) {
      expect(planRouteFor(t.c, RYO, p.id, undefined, who)).toBeNull();
      rejects(() => routePreview(t.c, RYO, p.id, who), wave3StageARoommates ? 'NOT_FOUND' : 'PRECONDITION_FAILED', reason);
      rejects(() => k.act({ type: 'travel', to: p.id }), wave3StageARoommates ? 'NOT_FOUND' : 'PRECONDITION_FAILED', reason);
      rejects(() => b.act({ type: 'propose_meet', to: acquaintanceHandleFor(t.c, b.id, rid),
        place: p.id, at_ms: t.clock.t + HOUR }), 'PRECONDITION_FAILED', 'area_not_open');
      rejects(() => t.c.commit(() => createLockerDeposit(t.c, b.id, { type: 'green_tea' }, 1, p.id,
        { recipientId: rid, visitId: null }, t.clock.t)), 'PRECONDITION_FAILED', 'area_not_open');
    }
    if (wave3StageARoommates) {
      k.act({ type: 'travel', to: TOWER });
      t.run(17 * MIN);
      b.go(TOWER);
      b.act({ type: 'do', activity: 'observatory:skyline' });
      expect(k.view().here.activities).toBeUndefined();
      expect(JSON.stringify(k.view())).not.toContain('辨认天际线');
      rejects(() => k.act({ type: 'do', activity: 'observatory:skyline' }), 'BAD_REQUEST', 'unknown_activity');
    }
    // 规划片区简介在基线便提到晴空大剧院。公开地图逐区对照原简介，桥接和室友视图逐字查漏。
    const mapAreas = (c: CityTest['c']) => (publicCityView(c, house).areas as Array<{
      id: string; blurb: string; places: Array<{ id: string; name: string }>;
    }>).map(a => ({ id: a.id, blurb: a.blurb, places: a.places.map(p => [p.id, p.name]) }));
    expect(mapAreas(t.c)).toEqual(mapAreas(base.c));
    const outputs = JSON.stringify([after, k.view(), readHouseInbox(t.c, 0, 50),
      queryJobs(t.c, who, t.clock.t), queryCommissions(t.c, who, t.clock.t), queryConsignments(t.c, who), t.outbox()]);
    for (const p of WAVE3_STAGE_B_PLACES) {
      expect(outputs).not.toContain(p.id);
      expect(outputs).not.toContain(p.name);
    }
    balanced(t);
  }, 60_000);

  it('v11 仅提升 v10 的八处开放级别，三份映射与常量逐字节相同，室友买饭团后按铁路回家', async () => {
    const t = city();
    for (const [file, table] of [['mappings.json', MAPPINGS], ['mappings-v10.json', MAPPINGS_V10],
      ['mappings-v11.json', MAPPINGS_V11]] as const) {
      expect(readFileSync(new URL(file, docs), 'utf8')).toBe(JSON.stringify(table, null, 2) + '\n');
      valid('MappingsTable', table);
    }
    const v10 = JSON.stringify(MAPPINGS_V10);
    expect(v10.match(/"transitable"/g)).toHaveLength(8);
    expect(MAPPINGS_V11).toEqual({ ...JSON.parse(v10.replaceAll('"transitable"', '"livable"')), version: 11 });
    const catalog = JSON.parse((await bridge(t)).catalog);
    valid('Catalog', catalog);
    expect(catalog.mappings).toEqual(t.c.bridgeMappings);
    expect(catalog.mappings.version).toBe(11);
    expect(catalog.places.find((p: { id: string }) => p.id === SHOP).homeward).toEqual({ fare_yen: 400, minutes: 38 });
    const k = t.kernel('nia');
    const body = k.prepareBody({ to: SHOP, yen: 1200 });
    valid('PrepareRequest', body);
    rejects(() => prepareVisit(t.c, { ...body, mappings_version: 10 }), 'VERSION_MISMATCH', 'mappings_version');
    valid('PrepareReceipt', prepareVisit(t.c, body));
    k.commit();
    t.run(38 * MIN);
    expect(k.view()).toMatchObject({ mappings_version: 11, here: { place: { id: SHOP } } });
    k.act({ type: 'buy', sku: 'onigiri' });
    k.returnRequest();
    t.run(38 * MIN);
    k.pull();
    expect(k.records('purchase').filter(r => r.line).map(r => r.yen)).toEqual([-200, -200, -200, -200]);
    expect(k.settlement?.items).toContainEqual(expect.objectContaining({ fate: 'back' }));
    valid('OutboxPage', readOutbox(t.c, 0, 200));
    expect(k.release()).toMatchObject({ state: 'closed', payload: { reconcile_ok: true, purse_final_yen: 240 } });
    balanced(t);
  });

  it.each([false, true])('重启关 B，Stage A %s，疏散在线、离线和在途居民，已得工资保留', wave3StageA => {
    const t = persistentCity();
    const offline = t.bot('离线客');
    offline.go(BOOK);
    leaveCity(t.c, offline.id);
    const worker = t.bot('登记员');
    worker.go(DESK);
    const earnedBefore = wallet(t.c, worker.id).balance;
    worker.act({ type: 'work', job: 'shinonome:exchange-desk' });
    t.run(20 * MIN);
    expect(wallet(t.c, worker.id).balance).toBe(earnedBefore + 480);
    const theater = t.bot('听众');
    theater.go(STAGE);
    const tower = t.bot('观云人');
    tower.go(TOWER);
    const walker = t.bot('赶路人');
    walker.go(SHIN);
    const seller = t.bot('市集摊主');
    seller.go(DYE);
    t.c.commit(() => addPlain(t.c, seller.id, 'ceramic_tea_cup', 1, null, 'acquired', 'test'));
    const listed = seller.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: 1200 }).consignment;
    worker.act({ type: 'work', job: 'shinonome:exchange-desk' });
    theater.act({ type: 'do', activity: 'theater:rehearsal' });
    tower.act({ type: 'do', activity: 'observatory:skyline' });
    walker.act({ type: 'travel', to: SHOP });
    const next = restart(t, { wave3StageA, wave3StageB: false, wave3StageBRoommates: false });
    const c = next.c;
    expect(c.mustResident(worker.id).place_id).toBe(wave3StageA ? SHIN : RYO);
    expect(c.mustResident(seller.id).place_id).toBe(wave3StageA ? SUMI : KUMO);
    expect(c.mustResident(theater.id).place_id).toBe(wave3StageA ? SUMI : KUMO);
    expect(c.mustResident(tower.id).place_id).toBe(wave3StageA ? TOWER : RYO);
    for (const b of [worker, theater, tower]) {
      expect(runningActivity(c, b.id)).toBeUndefined();
      expect(c.db.scalar("SELECT COUNT(*) FROM activities WHERE resident_id = ? AND status = 'interrupted'", b.id)).toBe(1);
    }
    expect(c.mustResident(offline.id).in_city).toBe(0);
    const principal = c.db.get<CityPrincipal>('SELECT * FROM principals WHERE principal_id = ?', offline.principalId)!;
    expect(enterCity(c, principal).resident.place_id).toBe(wave3StageA ? SUMI : KUMO);
    next.run(2 * MIN);
    expect(c.mustResident(walker.id).place_id).toBe(wave3StageA ? SHIN : RYO);
    expect(queryConsignments(c, c.mustResident(seller.id), DYE).shops).toEqual([]);
    const stock = () => c.db.get('SELECT g.status, i.state FROM consignments g JOIN items i ON i.item_id=g.item_id WHERE g.item_id=?', listed.item_id);
    expect(stock()).toMatchObject({ status: 'active', state: 'shelf' });
    balanced(next);
    next.run(HOUR);
    expect(stock()).toMatchObject({ status: 'expired_returned_locker', state: 'locker' });
    expect(wallet(c, worker.id).balance).toBe(earnedBefore + 480);
    balanced(next);
  });

  it.each([false, true])('只关 B 室友开关，室友回本区站、外来居民留店，准备版本不变（准备中 %s）', prepared => {
    const t = persistentCity();
    const b = t.bot('书店客');
    b.go(BOOK);
    const k = t.kernel('nia');
    const body = k.prepareBody({ to: BOOK, yen: 1800 });
    const receipt = prepareVisit(t.c, body);
    if (!prepared) {
      k.commit();
      t.run(HOUR);
      expect(k.view().here.place.id).toBe(BOOK);
    }
    const previous = t.outbox().length;
    const next = restart(t, { wave3StageBRoommates: false });
    expect(next.c.bridgeMappings.version).toBe(10);
    expect(next.c.mustResident(b.id).place_id).toBe(BOOK);
    const resumed = next.kernel('nia');
    resumed.visitId = k.visitId;
    resumed.epoch = k.epoch;
    if (prepared) {
      expect(prepareVisit(next.c, body)).toEqual({ ...receipt, replayed: true });
      expect(resumed.commit().payload.trip).toBeNull();
    } else {
      expect(resumed.view().location.place).toBe(SUMI);
      expect(resumed.view().wallet.return_reserve_yen).toBe(460);
    }
    expect(JSON.stringify(next.outbox().slice(previous))).not.toContain(BOOK);
    expect(resumed.view().mappings_version).toBe(11);
    expect(JSON.stringify(resumed.view())).not.toContain(BOOK);
    expect(resumed.describe().plan.destination).toBe(SUMI);
    resumed.returnRequest();
    next.run(HOUR);
    expect(resumed.describe().mappings_version).toBe(11);
    expect(resumed.release().payload.reconcile_ok).toBe(true);
    balanced(next);
  });

  it.each([false, true])('去程或返程步行中关掉室友开关，实时行程和新回执不再引用支路（返程 %s）', returning => {
    const t = persistentCity();
    const k = t.kernel('nia');
    k.depart({ to: SHOP, yen: 1200 });
    t.run((returning ? 38 : 37) * MIN);
    if (returning) k.returnRequest();
    const previous = t.outbox().length;
    const next = restart(t, { wave3StageBRoommates: false });
    const resumed = next.kernel('nia');
    resumed.visitId = k.visitId;
    resumed.epoch = k.epoch;
    const view = resumed.view();
    expect(JSON.stringify(view)).not.toContain(SHOP);
    expect(view.visit.plan.destination).toBe(SHIN);
    expect(resumed.describe().location.to).toBe(returning ? HOUSE_ENTRANCE : SHIN);
    if (!returning) {
      expect(view.wallet.return_reserve_yen).toBe(400);
      resumed.returnRequest();
    }
    next.run(HOUR);
    expect(JSON.stringify(next.outbox().slice(previous))).not.toContain(SHOP);
    expect(resumed.release().payload).toMatchObject({ reconcile_ok: true, purse_final_yen: 400 });
    balanced(next);
  });

  it('全部功能打开时逐个公开地点实测完整出口、本人视图和文字预算', () => {
    const t = city({
      wave1: { skyportPier: on, hiyorizakaBatch2: on }, housing: { ...on, houseDoor: on }, trade: on,
      calendar: on, takeout: on, ownerDates: { ...on, menu: on, atTable: on },
      ownerPage: { ...on, statusCard: true, manage: true }, ownerAccounts: on, inbox: { ...on, houseLetters: true },
      treats: on, finance: { ...on, houseEnabled: true }, notices: on, invites: on, transferGuard: { sameAccount: true },
      law: { ...on, autoEnforce: true }, civic: on, ugc: on, chronicle: on, npc: on, wardrobe: on,
      buffs: true, venue: { automaton: true }, microEvents: true, regionEvents: on,
      params: { tracesEnabled: true, houseViewTraces: true, transferLock24hEnabled: true },
    });
    const b = t.bot('全城旅人');
    const places = publicPlaces(t.c.publicPlaceFilter());
    expect(places).toHaveLength(57);
    let exits = 0, json = 0, text = 0;
    for (const p of places) {
      // 固定时刻逐个采样，含未营业场所。实际寻路和到达在前面的用例单独验证。
      const r = { ...t.c.mustResident(b.id), place_id: p.id };
      const view = selfView(t.c, r);
      const wide = selfView(t.c, r, { maxBytes: 32768 });
      const here = wide.here as { exits: unknown[]; place: { id: string } };
      expect(here.place.id).toBe(p.id);
      exits = Math.max(exits, here.exits.length);
      json = Math.max(json, utf8Bytes(view));
      text = Math.max(text, Buffer.byteLength(renderSelfText(view, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true })));
    }
    console.info('Stage B 公开地点与最大值', { places: places.length, exits, json, text });
    expect(exits).toBeLessThanOrEqual(24);
    expect(json).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(text).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
  }, 120_000);
});
