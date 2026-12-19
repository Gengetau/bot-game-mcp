/** Wave 3 Stage B：染坊工位、百工市集与小屋结算。 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import * as engine from '../../src/city/index.js';
import { mountCity } from '../../src/city/http.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUSE, HOUR, MIN, T0, rejects, type Bot } from './helpers.js';

const DYE = 'sumizomecho:dye-workshop';
const house = { origin: 'house' } as const;
const on = { enabled: true };
const off = { enabled: false };
const works = [
  { type: 'indigo_handkerchief', materials: ['undyed_cotton', 'indigo_dye'], cost: 640, minutes: 25, price: 1120 },
  { type: 'lacquer_tray', materials: ['wooden_tray_blank', 'lacquer_paint'], cost: 960, minutes: 30, price: 1580 },
];
const types = works.flatMap(w => [w.type, ...w.materials]);
const cities = new Set<CityTest>();
const dirs: string[] = [];
afterEach(() => {
  for (const t of cities) t.c.close();
  cities.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function city({ stageB = true, roommates = true, craft = true, registry = true, dbPath = ':memory:', at = T0 } = {},
  create = engine.createCity) {
  const clock = new FakeClock();
  clock.t = at;
  const c = create({
    dbPath, now: clock.now, rng: new SeededRng('dye-workshop'), house: HOUSE, fetchWeather: null,
    expansion: { catalogedWards: true, wave3StageA: true, wave3StageARoommates: true,
      wave3StageB: stageB, wave3StageBRoommates: roommates },
    transit: { multimodal: true }, capabilityRegistry: { enabled: registry }, activities: on,
    craft: { enabled: craft }, jobs: on, consignment: on, trade: off, calendar: off, housing: off,
    wave1: { skyportPier: off, hiyorizakaBatch2: off }, inbox: { ...on, houseLetters: false },
    params: { tracesEnabled: true, houseViewTraces: true, transferLock24hEnabled: false },
  });
  const t = new CityTest(c, clock);
  cities.add(t);
  c.startSync();
  return t;
}

async function bridge(t: CityTest, mount = mountCity) {
  const app = express();
  const bridgeKey = randomUUID();
  const dispose = mount(app, t.c, () => {}, { bridgeKey });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('测试端口不可用');
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${addr.port}/city/bridge/v1/${path}`, {
        headers: { authorization: `Bearer ${bridgeKey}` },
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    const catalog = await get('catalog') as { mappings: unknown; item_types: { type: string }[] };
    return { catalog, weather: await get('weather'), pulse: await get('pulse') };
  } finally {
    await dispose();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function snapshot(t: CityTest, api = engine, mount = mountCity) {
  const { c } = t;
  return {
    recipes: api.queryRecipes(c), jobs: api.queryJobs(c, undefined, c.now()),
    shops: api.placesWithCapability('shop', c.publicPlaceFilter()).map(({ place }) =>
      [place.id, api.goodsForPlace(place, c.catalogTime())]),
    consignments: api.queryConsignments(c, undefined), commissions: api.queryCommissions(c, undefined, c.now()),
    bridge: await bridge(t, mount),
  };
}

// 隔离加载另一份目录，启动后仅在对照实例移除本次新增的声明。两边执行完全相同的查询和 HTTP 路由。
async function beforeWorkshop(stageB: boolean, craft: boolean) {
  vi.resetModules();
  try {
    const base = await import('../../src/city/index.js');
    const http = await import('../../src/city/http.js');
    const t = city({ stageB, craft }, base.createCity);
    const p = base.place(DYE)!;
    Object.assign(p, {
      goods: [], actions: [...base.PACK_BASE_ACTIONS],
      capabilities: [
        { kind: 'consignment', types: ['ceramic_tea_cup', 'ceramic_vase', 'handpainted_postcard_set',
          'indie_zine', 'vinyl_coaster_set'], feePct: 10 },
        { kind: 'trace_spot', label: '百工市集手记' },
      ],
    });
    for (const list of [base.ITEM_TYPES, base.RECIPES_CATALOG]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const entry = list[i]!;
        if (types.includes('output' in entry ? entry.output.type : entry.type)) Array.prototype.splice.call(list, i, 1);
      }
    }
    return await snapshot(t, base, http.mountCity);
  } finally {
    vi.resetModules();
  }
}

function persistentCity() {
  const dir = mkdtempSync(join(process.cwd(), '.dye-'));
  dirs.push(dir);
  return city({ dbPath: join(dir, 'city.db') });
}

function restart(t: CityTest, stageB: boolean, craft: boolean) {
  const dbPath = t.c.db.path;
  t.c.close();
  cities.delete(t);
  return city({ dbPath, at: t.clock.t, stageB, roommates: stageB, craft });
}

function balanced(t: CityTest) {
  expect(t.c.db.scalar('SELECT COALESCE(SUM(balance), 0) FROM accounts')).toBe(0);
  expect(engine.runReconcile(t.c, 'dye-workshop')).toMatchObject({ ok: true });
}

function start(t: CityTest, b: Bot, work: typeof works[number]) {
  const before = engine.wallet(t.c, b.id).balance;
  for (const sku of work.materials) b.act({ type: 'buy', sku });
  expect(engine.wallet(t.c, b.id).balance).toBe(before - work.cost);
  const result = b.act({ type: 'craft', recipe: `recipe:${work.type}` });
  expect(result).toMatchObject({ status: 'accepted', minutes: work.minutes, output: { type: work.type, qty: 1 } });
  expect(engine.heldItems(t.c, b.id).filter(i => work.materials.includes(i.type))).toEqual([]);
  return result.activity_id;
}

describe('古运河染坊长屋与百工市集', () => {
  it.each([[true, false], [false, true], [false, false]])(
    '与原目录逐项比较（Stage B %s，制作 %s）', async (stageB, craft) => {
      const t = city({ stageB, craft });
      const result = await snapshot(t);
      expect(result).toEqual(await beforeWorkshop(stageB, craft));
      for (const type of types) {
        expect(JSON.stringify(result)).not.toContain(type);
        expect(engine.findGoodAtPlace(DYE, type, t.c.catalogTime())).toBeUndefined();
      }
      if (stageB) {
        for (const registry of [true, false]) {
          const b = (registry ? t : city({ craft, registry })).bot('赶集人');
          b.go(DYE);
          const v = b.view({ maxBytes: 32768 });
          expect(v.here.goods).toEqual([]);
          expect(v.here.recipes).toBeUndefined();
          expect(v.here.actions).not.toContain('buy');
          expect(v.can).not.toContain('buy');
          rejects(() => b.act({ type: 'buy', sku: 'undyed_cotton' }), 'PRECONDITION_FAILED', 'no_such_good');
          rejects(() => b.act({ type: 'craft', recipe: 'recipe:indigo_handkerchief' }), 'BAD_REQUEST', 'unknown_action');
        }
      } else if (craft) {
        const b = t.bot('陶工');
        b.go(engine.POTTERY_QUARTER);
        rejects(() => b.act({ type: 'craft', recipe: 'recipe:lacquer_tray' }), 'BAD_REQUEST', 'unknown_recipe');
      }
    }, 60_000,
  );

  it('按人过滤配方与桥接，室友未开放时仅外来居民能看到工位', async () => {
    const t = city({ roommates: false });
    const base = city({ stageB: false, roommates: false });
    expect(engine.queryRecipes(t.c).recipes).toHaveLength(10);
    expect(engine.queryRecipes(t.c, undefined, house)).toEqual(engine.queryRecipes(base.c));
    expect(engine.queryRecipes(t.c, 'sumizomecho', house).recipes).toEqual([]);
    expect(engine.queryConsignments(t.c, undefined, DYE, house).shops).toEqual([]);
    expect(await bridge(t)).toEqual(await bridge(base));
    const k = t.kernel('nia');
    rejects(() => k.depart({ to: DYE, yen: 3000 }), 'PRECONDITION_FAILED', 'no_such_place');
  }, 60_000);

  it('买料、署名制作两件、寄售成交与对账，固定委托池不随工位扩展', () => {
    const t = city();
    const a = t.bot('染匠');
    a.go(DYE);
    expect(engine.queryRecipes(t.c, 'sumizomecho').recipes.map(r => r.id)).toEqual(works.map(w => `recipe:${w.type}`));
    expect(a.view().here.recipes.map((r: { id: string }) => r.id)).toEqual(works.map(w => `recipe:${w.type}`));
    const market = engine.queryConsignments(t.c, t.c.mustResident(a.id), DYE).shops[0]!;
    for (const w of works) {
      expect(market.accepted_types).toContain(w.type);
      const id = start(t, a, w);
      t.run(w.minutes * MIN);
      const item = engine.heldItems(t.c, a.id).find(i => i.type === w.type)!;
      expect(item).toMatchObject({ quantity: 1, instance: 1, origin_ref: null });
      expect(JSON.parse(item.origin_json!)).toMatchObject({ place_id: DYE, activity_id: id, recipe_id: `recipe:${w.type}` });
      expect(JSON.parse(item.meta_json!)).toMatchObject({ author_name: a.name });
      expect(engine.consignmentPriceBand(t.c, w.type, item.item_id))
        .toEqual({ baseYen: w.price, minYen: w.price / 2, maxYen: w.price * 2 });
      balanced(t);
    }
    const b = t.bot('买家');
    b.go(DYE);
    const before = engine.wallet(t.c, a.id).balance;
    const listing = a.act({ type: 'consign', item: 'indigo_handkerchief', price_yen: 1120 }).consignment;
    expect(b.act({ type: 'take_shelf', item_id: listing.item_id }))
      .toMatchObject({ paid_yen: 1120, fee_yen: 112, seller_net_yen: 1008 });
    expect(engine.wallet(t.c, a.id).balance).toBe(before + 1008);
    expect(engine.heldItems(t.c, b.id).some(i => i.item_id === listing.item_id)).toBe(true);
    const boards = engine.queryCommissions(t.c, t.c.mustResident(a.id), t.c.now()).boards;
    expect(boards).toHaveLength(2);
    for (const board of boards) {
      expect(board.orders).toHaveLength(7);
      expect(board.orders.some(o => types.includes(o.item_type))).toBe(false);
    }
    balanced(t);
  });

  it('室友携署名作品返家，和陶杯一样只入城市个人柜', async () => {
    const t = city();
    const { catalog } = await bridge(t);
    expect(catalog.mappings).toEqual(t.c.bridgeMappings);
    for (const type of types) expect(catalog.item_types).toContainEqual(expect.objectContaining({ type }));
    const k = t.kernel('nia');
    k.depart({ to: DYE, yen: 4000 });
    t.run(HOUR);
    const w = works[1]!;
    for (const sku of w.materials) k.act({ type: 'buy', sku });
    k.act({ type: 'craft', recipe: `recipe:${w.type}` });
    t.run(w.minutes * MIN);
    const item = engine.heldItems(t.c, t.residentOf('nia')).find(i => i.type === w.type)!;
    expect(engine.kernelItemOf('ceramic_tea_cup')).toBeNull();
    expect(engine.kernelItemOf(w.type)).toBeNull();
    k.returnRequest();
    t.run(HOUR);
    k.pull();
    expect(k.settlement?.items).toEqual([{ engine_item_id: item.item_id, origin_ref: null, type: w.type,
      qty: 1, fate: 'locker', instance: true, meta: JSON.parse(item.meta_json!) }]);
    expect(k.release().payload.reconcile_ok).toBe(true);
    expect(engine.lockerItems(t.c, t.residentOf('nia')).map(i => i.item_id)).toContain(item.item_id);
    balanced(t);
  });

  it('只关制作时旧作品保留在架，买家不可见，卖家可免费取回', () => {
    const t = persistentCity();
    const a = t.bot('摊主');
    const b = t.bot('逛市人');
    a.go(DYE);
    b.go(DYE);
    start(t, a, works[0]!);
    t.run(25 * MIN);
    const listing = a.act({ type: 'consign', item: 'indigo_handkerchief', price_yen: 1120 }).consignment;
    const next = restart(t, true, false);
    const { c } = next;
    expect(engine.queryConsignments(c, c.mustResident(b.id), DYE).shops[0]!.items).toEqual([]);
    const take = { type: 'take_shelf', item_id: listing.item_id };
    rejects(() => engine.cityCommand(c, b.id, randomUUID(), take), 'NOT_FOUND', 'no_such_item');
    expect(engine.cityCommand(c, a.id, randomUUID(), take)).toMatchObject({
      mode: 'consignment_retrieve', paid_yen: 0, item: { item_id: listing.item_id },
    });
    balanced(next);
  });

  it('关 B 重启疏散并中断在制作品，不退料、不补发，已制成的作品保留', () => {
    const t = persistentCity();
    const b = t.bot('木工');
    b.go(DYE);
    start(t, b, works[0]!);
    t.run(25 * MIN);
    const finished = engine.heldItems(t.c, b.id)[0]!;
    const id = start(t, b, works[1]!);
    const balance = engine.wallet(t.c, b.id).balance;
    const next = restart(t, false, true);
    const { c } = next;
    expect(c.mustResident(b.id).place_id).toBe('sumizomecho:station');
    expect(engine.runningActivity(c, b.id)).toBeUndefined();
    expect(c.db.get("SELECT status, json_extract(result_json, '$.reason') AS reason FROM activities WHERE activity_id = ?", id))
      .toMatchObject({ status: 'interrupted', reason: 'place_disabled' });
    next.run(HOUR);
    expect(engine.heldItems(c, b.id)).toEqual([finished]);
    expect(engine.itemName(finished.type)).toBe('手作蓝染手帕');
    expect(engine.isStorable(finished.type)).toBe(true);
    expect(engine.catalogOriginalPriceYen(finished.type)).toBe(1120);
    expect(engine.wallet(c, b.id).balance).toBe(balance);
    expect(engine.queryConsignments(c, c.mustResident(b.id), DYE).shops).toEqual([]);
    balanced(next);
  });
});
