/** Wave 3 Stage A 引擎 2/2：小屋桥接版本、准入、铁路返程与关闸恢复。 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  HOUSE_ENTRANCE, MAPPINGS, MAPPINGS_V10, WAVE3_STAGE_A_PLACES, acquaintanceHandleFor,
  cityPulseView, createCity, lastTrainSafeDepartToMs, planRouteFor, prepareVisit, readHouseInbox,
  readOutbox, runReconcile, stampBookView, wave3StageAOpenFor,
} from '../../src/city/index.js';
import { mountCity } from '../../src/city/http.js';
import { COOKIE, HOUR, MIN, T0, makeCity, rejects, type CityTest, type CityTestOpts } from './helpers.js';

const SHIN = 'shinonome:station';
const TOWER = 'shinonome:twin-towers-observatory';
const SUMI = 'sumizomecho:station';
const PIER = 'sumizomecho:canal-pier';
const RYO = 'ryokogai:station';
const KUMO = 'kumominato:station';
const house = { origin: 'house' } as const;
const docs = new URL('../../../../docs/city/', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('bridge-v1.schema.json', docs), 'utf8'));
const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(schema);
function valid(def: string, value: unknown) {
  const check = ajv.getSchema(`${schema.$id}#/$defs/${def}`);
  const ok = check(value);
  expect(ok, `${def}: ${ajv.errorsText(check.errors)}`).toBe(true);
}

const cities = new Set<CityTest>();
const dirs: string[] = [];
afterEach(() => {
  for (const t of cities) t.c.close();
  cities.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function city(roommates: boolean, opts: CityTestOpts = {}) {
  const t = makeCity({
    at: T0, transit: { multimodal: true },
    params: { tracesEnabled: true, houseViewTraces: true },
    ownerDates: { enabled: false, menu: { enabled: false }, atTable: { enabled: false } },
    capabilityRegistry: { enabled: true }, activities: { enabled: false }, housing: { enabled: false },
    wave1: { skyportPier: { enabled: false } }, jobs: { enabled: false }, craft: { enabled: false },
    finance: { enabled: false, houseEnabled: false }, inbox: { enabled: true, houseLetters: false },
    appointments: { enabled: true }, calendar: { enabled: false },
    ownerPage: { enabled: false }, notices: { enabled: false }, law: { enabled: false },
    civic: { enabled: false }, ugc: { enabled: false }, consignment: { enabled: false }, trade: { enabled: false },
    ...opts,
    expansion: { catalogedWards: true, wave3StageA: true, wave3StageARoommates: roommates, ...opts.expansion },
  });
  cities.add(t);
  return t;
}

function fileCity(roommates: boolean) {
  const dir = mkdtempSync(join(process.cwd(), '.stage-a-'));
  dirs.push(dir);
  return city(roommates, { dbPath: join(dir, 'city.db') });
}

function restart(t: CityTest, roommates: boolean, wave3StageA = true) {
  const dbPath = t.c.db.path;
  t.c.close();
  cities.delete(t);
  return city(roommates, { dbPath, clock: t.clock, seed: 'stage-a-restart', expansion: { wave3StageA } });
}

async function bridge(t: CityTest) {
  const app = express();
  const key = randomUUID();
  const closeStreams = mountCity(app, t.c, () => {}, { bridgeKey: key });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/city/bridge/v1`;
    const get = async (path: string) => {
      const response = await fetch(base + path, { headers: { authorization: `Bearer ${key}` } });
      expect(response.status).toBe(200);
      return response.text();
    };
    return { catalog: await get('/catalog'), weather: await get('/weather'), pulse: await get('/pulse') };
  } finally {
    await closeStreams();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Wave 3 Stage A 室友桥接', () => {
  it('默认关，主开关关则启动提示并忽略；拒绝不能唯一确定 v10 的组合', () => {
    const flag = 'BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES';
    expect(loadConfig(undefined, {}).city.expansion.wave3StageARoommates).toBe(false);
    for (const value of ['1', 'true', '0', 'false']) {
      expect(loadConfig(undefined, { [flag]: value }).city.expansion.wave3StageARoommates)
        .toBe(['1', 'true'].includes(value));
    }
    const logs: string[] = [];
    const c = createCity({ dbPath: ':memory:', fetchWeather: null, log: (line) => logs.push(line),
      expansion: { wave3StageA: false, wave3StageARoommates: true, catalogedWards: false },
      transit: { multimodal: false } });
    try {
      expect(logs.join('')).toContain('忽略 city.expansion.wave3StageARoommates');
      expect(wave3StageAOpenFor(c, house)).toBe(false);
      expect(c.bridgeMappings.version).toBe(9);
    } finally { c.close(); }
    expect(() => city(true, { expansion: { catalogedWards: false } })).toThrow('catalogedWards');
    expect(() => city(true, { transit: { multimodal: false } })).toThrow('multimodal');
  });

  it('D5 室友关时目录、天气、脉搏逐字节一致，室友开时只多五处、三边和两区天气', async () => {
    const off = city(false);
    const before = await bridge(off);
    expect(before).toEqual(await bridge(city(false, { expansion: { wave3StageA: false } })));
    const after = await bridge(city(true));
    const v9 = JSON.parse(before.catalog);
    const v10 = JSON.parse(after.catalog);
    valid('Catalog', v9);
    valid('Catalog', v10);
    expect(v9.mappings.version).toBe(9);
    expect(v10.mappings.version).toBe(10);
    expect(v10.places.slice(v9.places.length).map((p: any) => p.id)).toEqual(WAVE3_STAGE_A_PLACES.map(p => p.id));
    expect(v10.places.find((p: any) => p.id === SHIN).homeward).toEqual({ fare_yen: 400, minutes: 36 });
    expect(v10.places.find((p: any) => p.id === PIER).homeward).toEqual({ fare_yen: 460, minutes: 47 });
    expect(v10.transit).toHaveLength(v9.transit.length + 3);
    expect(JSON.parse(after.weather).areas).toHaveLength(5);
    expect(JSON.parse(after.pulse).weather_summary).toContain('东云');
    expect(await bridge(off)).toEqual(before);
  }, 60_000);

  it.each([false, true])('静态表、目录、prepare 和回执版本一致，拒绝另一版本（室友 %s）', (enabled) => {
    const t = city(enabled);
    const table = enabled ? MAPPINGS_V10 : MAPPINGS;
    const file = enabled ? 'mappings-v10.json' : 'mappings.json';
    expect(readFileSync(new URL(file, docs), 'utf8')).toBe(JSON.stringify(table, null, 2) + '\n');
    valid('MappingsTable', table);
    const { restaurant_menus, ...projection } = table;
    expect(t.c.bridgeMappings).toEqual(projection);
    expect(table.wards!.filter(w => w.openness === 'transitable')).toHaveLength(enabled ? 2 : 0);
    expect(table.stations!.filter(s => s.openness === 'transitable')).toHaveLength(enabled ? 3 : 0);
    expect(table.transit_edges!.filter(e => e.openness === 'transitable')).toHaveLength(enabled ? 3 : 0);
    const k = t.kernel('nia');
    const body = k.prepareBody({ yen: 1000, to: enabled ? SHIN : RYO });
    valid('PrepareRequest', body);
    rejects(() => prepareVisit(t.c, { ...body, mappings_version: enabled ? 9 : 10 }), 'VERSION_MISMATCH', 'mappings_version');
    if (!enabled) rejects(() => prepareVisit(t.c, { ...body, plan: { destination: SHIN } }), 'PRECONDITION_FAILED', 'area_not_open');
    const receipt = prepareVisit(t.c, body);
    valid('PrepareReceipt', receipt);
    expect(receipt.payload.mappings_version).toBe(table.version);
    expect(k.describe().mappings_version).toBe(table.version);
  });

  it('小屋往返东云，逐腿扣费、留足回程、盖章、存取、留痕、交还物品及余额', () => {
    const t = city(true);
    const k = t.kernel('nia');
    const initial = k.homeYen;
    const commit = k.depart({ to: SHIN, yen: 950, items: [COOKIE] });
    expect(commit.payload.return_reserve_yen).toBe(400);
    t.run(36 * MIN);
    expect(k.view()).toMatchObject({ mappings_version: 10, here: { place: { id: SHIN } },
      wallet: { yen: 550, return_reserve_yen: 400, spendable_yen: 150 } });
    expect(k.act({ type: 'stamp_station' }).payload.stamp_book).toMatchObject({ collected: 1, total: 5 });
    expect(stampBookView(t.c, t.residentOf('nia')).stamps.find(s => s.place_id === SHIN)?.collected).toBe(true);
    k.act({ type: 'buy', sku: 'green_tea' });
    expect(k.view().wallet.spendable_yen).toBe(0);
    rejects(() => k.act({ type: 'buy', sku: 'green_tea' }), 'PRECONDITION_FAILED', 'return_fare_reserved');
    k.act({ type: 'store_locker', item: 'green_tea' });
    k.act({ type: 'take_locker', item: 'green_tea' });
    k.act({ type: 'travel', to: TOWER });
    t.run(6 * MIN);
    expect(k.view().visit.homeward).toEqual({ minutes: 42, fare_yen: 400 });
    k.act({ type: 'leave_trace', text: '远处的海港真美。' });
    expect(cityPulseView(t.c).recent_traces[0]?.place_id).toBe(TOWER);
    k.returnRequest();
    t.run(42 * MIN);
    k.pull();
    expect(k.records('purchase').filter(r => r.line).map(r => [r.from, r.to, r.yen])).toEqual([
      ['hiyorizaka:station', RYO, -200], [RYO, SHIN, -200], [SHIN, RYO, -200], [RYO, 'hiyorizaka:station', -200],
    ]);
    const fares = t.c.db.all("SELECT cause_key FROM ledger_transactions WHERE kind = 'fare' AND visit_id = ?", k.visitId);
    expect(new Set(fares.map(row => row.cause_key)).size).toBe(4);
    expect(k.settlement?.items).toContainEqual(expect.objectContaining({ origin_ref: COOKIE.ref, fate: 'back' }));
    expect(k.settlement?.purse_final_yen).toBe(0);
    valid('OutboxPage', readOutbox(t.c, 0, 200));
    expect(k.release()).toMatchObject({ state: 'closed', payload: { reconcile_ok: true } });
    expect(k.homeYen).toBe(initial - 950);
    expect(k.frozenYen).toBe(0);
  });

  it('室友可以接收东云代存和广场邀约，其他居民身份不进 outbox', () => {
    const t = city(true);
    const b = t.bot('旅人', { entry: RYO });
    const k = t.kernel('nia');
    k.depart({ to: SHIN, yen: 1000 });
    b.go(SHIN);
    t.run(25 * MIN);
    const rid = t.residentOf('nia');
    b.act({ type: 'buy', sku: 'green_tea' });
    const { deposit } = b.act({ type: 'store_locker', item: 'green_tea', recipient_id: rid });
    expect(k.act({ type: 'take_locker', deposit_id: deposit.deposit_id }).payload.status).toBe('completed');
    b.act({ type: 'say', text: '一起去看看水池吧。' });
    k.act({ type: 'say', text: '好呀。' });
    const offer = b.act({ type: 'propose_meet', to: acquaintanceHandleFor(t.c, b.id, rid),
      place: 'shinonome:mirror-plaza', at_ms: t.clock.t + HOUR });
    expect(k.act({ type: 'accept_meet', appointment_id: offer.appointment_id }).payload.appointment_status).toBe('accepted');
    const inbox = readHouseInbox(t.c, 0, 50).items.filter(item => item.kind === 'appointment');
    expect(inbox.length).toBeGreaterThan(0);
    const serialized = JSON.stringify([inbox, t.outbox()]);
    expect(serialized).not.toContain(b.id);
    expect(serialized).not.toContain(b.principalId);
  });

  it('游览可乘 L5，墨染町码头返程按 L1 预留并实际经云港回家', () => {
    const t = city(true);
    const k = t.kernel('nia');
    k.depart({ to: RYO, yen: 880 });
    t.run(25 * MIN);
    k.act({ type: 'travel', to: PIER });
    t.run(23 * MIN);
    expect(k.view()).toMatchObject({
      location: { place: PIER }, wallet: { return_reserve_yen: 460, spendable_yen: 0 },
      visit: { homeward: { fare_yen: 460, minutes: 47 } },
    });
    k.act({ type: 'leave_trace', text: '运河边看船。' });
    k.returnRequest();
    t.run(47 * MIN);
    expect(k.records('purchase').map(p => [p.to, p.yen])).toEqual([
      [RYO, -200], [SUMI, -220], [KUMO, -200], ['hiyorizaka:station', -260],
    ]);
    expect(k.release().payload.purse_final_yen).toBe(0);
  });

  it.each([[SHIN, RYO, 400], [SUMI, KUMO, 460]] as const)('从 %s 返家不依赖水巴，终电按换乘留余量', (from, via, fare) => {
    const t = city(true);
    const route = planRouteFor(t.c, from, HOUSE_ENTRANCE, undefined, house)!;
    expect(route.legs[0]).toMatchObject({ mode: 'train', to: via });
    expect(route.fareYen).toBe(fare);
    const midnight = T0 + 14 * HOUR;
    const guard = lastTrainSafeDepartToMs(t.c, from, HOUSE_ENTRANCE, T0, undefined, undefined, house);
    expect(guard).toEqual({ departByMs: midnight + 4 * MIN, closeMs: midnight + 20 * MIN });
    const k = t.kernel('nia');
    expect(k.depart({ to: from, yen: fare * 2 - 1 }).payload.plan_blocked).toBe('return_fare_reserved');
    k.returnRequest();
    k.release();
    k.depart({ to: from, yen: fare * 2, returnIn: 16 * HOUR });
    t.run(HOUR);
    expect(k.view().visit.leave_by_ms).toBe(guard!.departByMs);
    t.run(guard!.departByMs - t.clock.t + HOUR);
    expect(k.describe().return_reason).toBe('last_train');
    expect(k.records('purchase').at(-2)).toMatchObject({ from, to: via });
    expect(k.release().payload.purse_final_yen).toBe(0);
  }, 60_000);

  it.each([false, true])('prepare 后重启改开关（原室友 %s），回放与结算沿用原版本', (enabled) => {
    const t = fileCity(enabled);
    const before = t.kernel('nia');
    const body = before.prepareBody({ to: enabled ? SHIN : RYO, yen: 1000 });
    const receipt = prepareVisit(t.c, body);
    const next = restart(t, !enabled);
    const k = next.kernel('nia');
    k.visitId = before.visitId;
    expect(prepareVisit(next.c, body)).toEqual({ ...receipt, replayed: true });
    const commit = k.commit();
    expect(k.view().mappings_version).toBe(body.mappings_version);
    if (enabled) expect(commit.payload.trip).toBeNull();
    else {
      next.run(25 * MIN);
      k.act({ type: 'travel', to: SHIN });
      next.run(11 * MIN);
    }
    k.returnRequest();
    next.run(HOUR);
    expect(k.release().payload.purse_final_yen).toBe(enabled ? 1000 : 200);
    expect(k.describe().mappings_version).toBe(body.mappings_version);
  });

  it.each(['停留', '去程', '返程', '主开关关闭'])('%s时重启关闸，疏散后能回家交账', (phase) => {
    const t = fileCity(true);
    const k = t.kernel('nia');
    const b = t.bot('同站旅人', { entry: RYO });
    k.depart({ to: TOWER, yen: 1000 });
    b.go(SHIN);
    t.run((phase === '去程' ? 16 : 31) * MIN);
    if (phase === '返程') k.returnRequest();
    const next = restart(t, false, phase !== '主开关关闭');
    const resumed = next.kernel('nia');
    resumed.visitId = k.visitId;
    resumed.epoch = k.epoch;
    expect(next.c.mustResident(b.id).place_id).toBe(phase === '主开关关闭' ? RYO : SHIN);
    if (phase === '去程') next.run(10 * MIN);
    if (phase !== '返程') {
      expect(resumed.view().location.place).toBe(RYO);
      expect(resumed.view().wallet.return_reserve_yen).toBe(200);
      resumed.returnRequest();
    }
    next.run(HOUR);
    expect(resumed.describe().mappings_version).toBe(10);
    expect(resumed.records('purchase').map(p => p.yen)).toEqual([-200, -200, -200]);
    expect(resumed.release()).toMatchObject({ state: 'closed', payload: { purse_final_yen: 400 } });
    expect(runReconcile(next.c, 'stage-a').ok).toBe(true);
  }, 60_000);
});
