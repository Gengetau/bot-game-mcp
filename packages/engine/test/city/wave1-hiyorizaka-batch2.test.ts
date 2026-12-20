/** 晴空都 Wave 1 第二批：日和坂北岸赛艇库与东坡展望茶亭。 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SeededRng } from '../../src/core/rng.js';
import {
  CITY_CATALOG_VERSION, CITY_SCHEMA_VERSION, FARE_RULE_VERSION, HOUSE_STATION, MAPPINGS,
  SELF_TEXT_MAX_BYTES, SELF_VIEW_MAX_BYTES, TRACE_SPOTS, WALK_SHORTCUTS,
  activitiesAtPlace, applyWeather, cityPulseView, createCity, enterCity, findCapability,
  findPlaceAtmosphere, isExitVisible, isTraceSpot, leaveCity, place, placeOpen, planRoute,
  publicCityView, publicPlace, publicPlaces, renderSelfText, resolveCityParams, routePreview,
  runReconcile, selfView, utf8Bytes, validateCatalog, type CityOptions, type CityPrincipal,
} from '../../src/city/index.js';
import { mountCity, renderCityPage } from '../../src/city/http.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUSE, HOUR, MIN, T0, rejects } from './helpers.js';

const BOAT = 'hiyorizaka:north-boathouse';
const TEA = 'hiyorizaka:east-teahouse';
const BANK = 'hiyorizaka:fukogawa-riverbank';
const PARK = 'hiyorizaka:park';
const SHRINE = 'hiyorizaka:shrine';
const branches = [
  {
    id: BOAT, name: '浮光川北岸赛艇库', parents: [BANK], minutes: 6, label: '艇库留言板',
    activities: [
      { id: 'boathouse:watch-rowing', name: '看晨练划艇', minutes: 15, together: true },
      { id: 'boathouse:skip-stones', name: '打水漂', minutes: 10, together: true },
    ],
  },
  {
    id: TEA, name: '东坡展望茶亭', parents: [SHRINE, PARK], minutes: 8, label: '茶亭芳名帖',
    activities: [
      { id: 'teahouse:telescope', name: '望远镜眺望', minutes: 10, together: false },
      { id: 'teahouse:tea-rest', name: '茶座小憩', minutes: 20, together: true },
    ],
  },
];
const on = { enabled: true };
const off = { enabled: false };
const cities = new Set<CityTest>();
const dirs: string[] = [];
afterEach(() => {
  for (const t of cities) t.c.close();
  cities.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// 直接建实例，避免宿主机 BOTGAME_CITY_* 参与默认值和关闸对照组。
function city(options: Partial<CityOptions> = {}, at = T0): CityTest {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('hiyorizaka-batch2'), house: HOUSE, fetchWeather: null,
    capabilityRegistry: on, activities: on, wave1: { skyportPier: off, hiyorizakaBatch2: on },
    params: { tracesEnabled: true, houseViewTraces: true },
    ...options,
  });
  const t = new CityTest(c, clock);
  cities.add(t);
  c.startSync();
  return t;
}

function rain(t: CityTest, wet: boolean): void {
  const at = t.clock.t;
  const reading = { code: wet ? 61 : 0, temp_c: 16, precip_mm: wet ? 2 : 0 };
  t.c.commit(() => applyWeather(t.c, [{
    area: 'hiyorizaka', observed_at_ms: at, ...reading,
    hourly: [{ at_ms: at, ...reading }, { at_ms: at + 2 * HOUR, code: 0, temp_c: 18, precip_mm: 0 }],
  }], at));
}

async function bridgeCatalog(t: CityTest): Promise<string> {
  const app = express();
  const bridgeKey = randomUUID();
  const dispose = mountCity(app, t.c, () => {}, { bridgeKey });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('缺少测试端口');
    const result = await fetch('http://127.0.0.1:' + addr.port + '/city/bridge/v1/catalog', {
      headers: { authorization: 'Bearer ' + bridgeKey },
    });
    expect(result.status).toBe(200);
    return await result.text();
  } finally {
    dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Wave 1 日和坂第二批', () => {
  it('默认关，环境覆盖不影响栈桥，持久活动未生效时两地始终关闭', () => {
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(MAPPINGS.version).toBe(9);
    expect(FARE_RULE_VERSION).toBe('sim-2026-11');
    expect(validateCatalog()).toEqual([]);
    expect(loadConfig(undefined, {}).city.wave1.hiyorizakaBatch2).toEqual(off);
    expect(resolveCityParams({}).wave1HiyorizakaBatch2Enabled).toBe(false);
    for (const value of ['1', 'true', '0', 'false']) {
      const cfg = loadConfig(undefined, { BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2: value, BOTGAME_CITY_WAVE1_SKYPORT_PIER: '1' });
      expect(cfg.city.wave1).toEqual({ skyportPier: on, hiyorizakaBatch2: value === '1' || value === 'true' ? on : off });
    }
    expect(city({ wave1: {}, params: { wave1HiyorizakaBatch2Enabled: true } }).c.wave1HiyorizakaBatch2Effective).toBe(true);
    for (const t of [city({ activities: off }), city({ capabilityRegistry: off })]) {
      expect(t.c.wave1HiyorizakaBatch2Effective).toBe(false);
      for (const { id } of branches) {
        expect(publicPlace(id, t.c.publicPlaceFilter())).toBeUndefined();
        rejects(() => routePreview(t.c, HOUSE_STATION, id), 'NOT_FOUND', 'no_such_place');
      }
    }
  });

  it('未配置与显式关闭的公开快照、地图、桥接目录、父节点视图逐字节一致', async () => {
    const a = city({ wave1: {} });
    const b = city({ wave1: { hiyorizakaBatch2: off } });
    const snapshot = async (t: CityTest) => {
      const bot = t.bot('散步客');
      const views = [BANK, SHRINE, PARK].map((parent) => {
        bot.go(parent);
        // 两份独立数据库的游标签名不同。
        const view = { ...bot.view(), cursor: '' };
        return [view, renderSelfText(view)];
      });
      return JSON.stringify([publicCityView(t.c), renderCityPage(t.c), await bridgeCatalog(t), views]);
    };
    const text = await snapshot(a);
    expect(text).toBe(await snapshot(b));
    expect(publicPlaces(a.c.publicPlaceFilter())).toHaveLength(35);
    for (const { id, name } of branches) {
      expect(text).not.toContain(id);
      expect(text).not.toContain(name);
      expect(publicPlace(id)).toBeUndefined();
      expect(TRACE_SPOTS.map((s) => s.placeId)).not.toContain(id);
      expect(isTraceSpot(id)).toBe(false);
      rejects(() => routePreview(a.c, HOUSE_STATION, name), 'NOT_FOUND', 'no_such_place');
      rejects(() => a.bot('问路客' + name).act({ type: 'travel', to: id }), 'NOT_FOUND', 'no_such_place');
      rejects(() => a.kernel('nia').depart({ yen: 1000, to: id }), 'PRECONDITION_FAILED', 'no_such_place');
    }
  });

  it('两处支路仅双向挂接声明的父节点，按名称预览也必须经父节点', () => {
    const t = city();
    const visible = publicPlaces(t.c.publicPlaceFilter());
    expect(visible).toHaveLength(37);
    for (const { id, name, parents, minutes, label } of branches) {
      const p = publicPlace(id, t.c.publicPlaceFilter())!;
      expect(p).toMatchObject({ name, attachedTo: parents, goods: [] });
      expect(p.capabilities.map((x) => x.kind).sort()).toEqual(['activities', 'trace_spot']);
      expect(findCapability(p, 'trace_spot')?.label).toBe(label);
      expect(isTraceSpot(id, t.c.publicPlaceFilter())).toBe(true);
      expect(visible.filter((x) => isExitVisible(p, x)).map((x) => x.id).sort()).toEqual([...parents].sort());
      expect(visible.filter((x) => isExitVisible(x, p)).map((x) => x.id).sort()).toEqual([...parents].sort());
      expect(WALK_SHORTCUTS.filter((e) => e.a === id || e.b === id)).toHaveLength(parents.length);
      for (const parent of parents) {
        for (const [from, to] of [[parent, id], [id, parent]]) {
          expect(planRoute(from, to)?.legs).toEqual([{ mode: 'walk', from, to, minutes, fareYen: 0 }]);
        }
      }
      const via = id === BOAT ? BANK : PARK;
      expect(routePreview(t.c, HOUSE_STATION, name)).toMatchObject({
        to: id, fare_yen: 0, legs: [{ from: HOUSE_STATION, to: via }, { from: via, to: id, minutes }],
      });
      expect(routePreview(t.c, name, HOUSE_STATION)).toMatchObject({
        from: id, fare_yen: 0, legs: [{ from: id, to: via, minutes }, { from: via, to: HOUSE_STATION }],
      });
    }
  });

  it('各区与功能开关全开时，两地和三个父节点均守出口数和视图字节预算', () => {
    const t = city({
      wave1: { skyportPier: on, hiyorizakaBatch2: on },
      expansion: { catalogedWards: true, wave3StageA: true }, transit: { multimodal: true },
      housing: { ...on, houseDoor: on }, jobs: on, craft: on, consignment: on, trade: on,
      calendar: on, appointments: on, takeout: on, ownerDates: { ...on, menu: on, atTable: on },
      ownerPage: { ...on, statusCard: true, manage: true }, ownerAccounts: on, inbox: { ...on, houseLetters: true },
      treats: on, finance: { ...on, houseEnabled: true }, notices: on, invites: on, transferGuard: { sameAccount: true },
      law: { ...on, autoEnforce: true }, civic: on, ugc: on, chronicle: on, npc: on, wardrobe: on,
      buffs: true, venue: { automaton: true }, microEvents: true, regionEvents: on,
    });
    const bot = t.bot('登高客');
    for (const id of [BANK, BOAT, PARK, TEA, SHRINE]) {
      bot.go(id);
      const view = bot.view();
      expect(view.here.place.id).toBe(id);
      expect(utf8Bytes(view)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      const text = renderSelfText(view, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
      // 默认视图裁剪后仍能找到支路，放宽字节预算后仍不超过出口数上限。
      for (const here of [view.here, bot.view({ maxBytes: 32_768 }).here]) {
        const exits = here.exits.map((e: { id: string }) => e.id);
        expect(exits.length).toBeLessThanOrEqual(24);
        if (id === BOAT) expect(exits).toEqual([BANK]);
        else if (id === TEA) expect(exits.sort()).toEqual([PARK, SHRINE]);
        else expect(exits).toContain(id === BANK ? BOAT : TEA);
      }
    }
  });

  it('开闭时刻准确，雨天河岸与艇库的预览、前置检查、现场活动一致，茶亭仍可进入', () => {
    const t = city();
    for (const [id, start, end] of [[BOAT, 6, 19], [TEA, 9, 18]] as const) {
      const p = place(id)!;
      const open = T0 + (start - 10) * HOUR;
      const close = T0 + (end - 10) * HOUR;
      expect(placeOpen(t.c, p, open - MIN)).toEqual({ open: false, why: 'closed_hours' });
      expect(placeOpen(t.c, p, open)).toEqual({ open: true });
      expect(placeOpen(t.c, p, close - MIN)).toEqual({ open: true });
      expect(placeOpen(t.c, p, close)).toEqual({ open: false, why: 'closed_hours' });
    }
    expect(place(BOAT)).toMatchObject({ indoor: false, rain: place(BANK)!.rain });
    expect(place(TEA)).toMatchObject({ indoor: true, rain: 'none' });
    const visitor = t.bot('避雨客');
    const rowing = t.bot('练习生');
    const walker = t.bot('沿河客');
    rowing.go(BOAT);
    walker.go(BANK);
    const incoming = t.bot('赶路客');
    incoming.go(BANK);
    const trip = incoming.act({ type: 'travel', to: BOAT }).trip;
    const clear = rowing.view().here.ambiance;
    rain(t, true);
    expect(rowing.view().here.ambiance).not.toBe(clear);
    for (const [id, bot, activity] of [[BANK, walker, 'fukogawa:watch-river'], [BOAT, rowing, 'boathouse:watch-rowing']] as const) {
      expect(placeOpen(t.c, place(id)!, t.clock.t)).toEqual({ open: false, why: 'closed_rain' });
      expect(routePreview(t.c, HOUSE_STATION, id)).toMatchObject({ dest_open: false, closed_reason: 'rain' });
      expect(bot.view().here.place).toMatchObject({ open: false, closed_reason: 'rain' });
      rejects(() => visitor.act({ type: 'travel', to: id }), 'PRECONDITION_FAILED', 'place_closed_rain');
      rejects(() => bot.act({ type: 'do', activity }), 'PRECONDITION_FAILED', 'place_closed_rain');
    }
    t.run(6 * MIN);
    expect(t.c.mustResident(incoming.id).place_id).toBe(HOUSE_STATION);
    expect(t.c.db.get('SELECT status, stop_reason FROM trips WHERE trip_id = ?', trip.trip_id))
      .toMatchObject({ status: 'diverted', stop_reason: 'place_closed_rain' });
    expect(routePreview(t.c, HOUSE_STATION, TEA).dest_open).toBe(true);
    visitor.go(TEA);
    rain(t, true);
    expect(visitor.view().here.ambiance).toContain('雨');
    expect(visitor.act({ type: 'do', activity: 'teahouse:telescope' }).status).toBe('accepted');
    rain(t, false);
    for (const id of [BANK, BOAT]) expect(routePreview(t.c, HOUSE_STATION, id).dest_open).toBe(true);
  });

  it.each(branches)('$name 可免费做活动、同做、留痕与回复，现场没有售卖或工位', ({ id, activities }) => {
    const t = city();
    const a = t.bot('同行甲');
    const b = t.bot('同行乙');
    a.go(id);
    b.go(id);
    const view = a.view();
    expect(view.here.place.id).toBe(id);
    expect(view.here.ambiance).toBeTruthy();
    expect(view.here.activities).toEqual(activities.map(({ id, name, minutes }) => ({ id, name, minutes })));
    expect(view.can).toEqual(expect.arrayContaining(['do', 'leave_trace']));
    for (const action of ['buy', 'work', 'craft', 'stamp_station']) expect(view.can).not.toContain(action);
    const defs = activitiesAtPlace(place(id));
    for (const act of activities) {
      const def = defs.find((d) => d.id === act.id)!;
      expect(def.yields).toBeUndefined();
      expect(Boolean(def.together)).toBe(act.together);
      const start = a.act({ type: 'do', activity: act.id });
      expect(start).toMatchObject({ status: 'accepted', minutes: act.minutes, paid_yen: 0 });
      expect(t.c.mustResident(a.id).present_until).toBeGreaterThanOrEqual(start.ends_at_ms);
      if (act.together) b.act({ type: 'do', activity: act.id });
      t.run(act.minutes * MIN);
      const result = a.events().find((e) => e.type === 'activity_finish' && e.data.def_id === act.id)!.data;
      expect(result.together_with).toEqual(act.together ? [{ name: b.name }] : []);
      if (def.together) expect(result.text).toContain(def.together.text);
    }
    const tr = a.act({ type: 'leave_trace', text: '这边的风很舒服。' });
    expect(b.act({ type: 'leave_trace', reply_to: tr.trace_id, text: '下次一起再来。' }).status).toBe('completed');
    expect(a.view().here.traces).toHaveLength(2);
    expect(cityPulseView(t.c).recent_traces.some((x) => x.place_id === id)).toBe(true);
    expect(runReconcile(t.c, 'batch2_activity').ok).toBe(true);
  });

  it('茶座小憩沿用熟客来访计数，同次停留不重复计，第五次切换本人文案', () => {
    const t = city();
    const bot = t.bot('常客');
    for (let i = 1; i <= 5; i++) {
      bot.go(TEA);
      bot.act({ type: 'do', activity: 'teahouse:tea-rest' });
      t.run(20 * MIN);
      if (i === 1) {
        bot.act({ type: 'do', activity: 'teahouse:tea-rest' });
        t.run(20 * MIN);
      }
      const here = bot.view().here;
      expect(here.familiarity.visits).toBe(i);
      expect(here.place.blurb).toBe(i < 5 ? place(TEA)!.blurb : findPlaceAtmosphere(TEA)!.regularBlurb);
      if (i < 5) bot.go(PARK);
    }
  });

  it('室友可从桥接目录到访两地、完成活动、留言并返家结算，映射表仍为 v9', async () => {
    const t = city({ expansion: { catalogedWards: true, wave3StageA: true } });
    const catalog = JSON.parse(await bridgeCatalog(t));
    expect(catalog.mappings.version).toBe(9);
    const k = t.kernel('nia');
    for (const { id, name, activities } of branches) {
      expect(catalog.places).toContainEqual(expect.objectContaining({ id, name, goods: [] }));
      k.depart({ yen: 1000, to: id });
      t.run(20 * MIN);
      expect(k.view().here.place.id).toBe(id);
      const activity = activities[1];
      expect(k.act({ type: 'do', activity: activity.id }).payload).toMatchObject({ status: 'accepted', paid_yen: 0 });
      t.run(activity.minutes * MIN);
      expect(t.outbox(k.visitId).some((r) => r.kind === 'activity_finish' && r.payload.def_id === activity.id)).toBe(true);
      expect(k.act({ type: 'leave_trace', text: '沿着小径慢慢走回家。' }).payload).toMatchObject({ status: 'completed' });
      k.act({ type: 'go_home' });
      t.run(25 * MIN);
      k.release();
    }
    expect(runReconcile(t.c, 'batch2_bridge').ok).toBe(true);
  });

  it.each(['地点', '活动'])('关掉%s开关重启，疏散与在途改道回日和坂站，活动中断、留痕保留但隐藏', (gate) => {
    const dir = mkdtempSync(join(tmpdir(), 'hiyorizaka-batch2-'));
    dirs.push(dir);
    const dbPath = join(dir, 'city.db');
    const params = { tracesEnabled: true, houseViewTraces: true, presenceLeaseMs: 3 * HOUR };
    const t = city({ dbPath, params });
    const offline = t.bot('离线客', { stay: false });
    offline.go(BOAT);
    leaveCity(t.c, offline.id);
    const watching = t.bot('看艇人');
    watching.go(BOAT);
    const single = t.bot('河岸出发');
    single.go(BANK);
    const multi = t.bot('车站出发');
    multi.go(HOUSE_STATION);
    const k = t.kernel('claire');
    k.depart({ yen: 1000, to: TEA, returnIn: 3 * HOUR });
    t.run(20 * MIN);
    const roommate = t.residentOf(k.actorId);
    expect(k.view().here.place.id).toBe(TEA);
    k.act({ type: 'leave_trace', text: '檐下的茶座有风。' });
    watching.act({ type: 'leave_trace', text: '今天河水很清。' });
    expect(new Set(cityPulseView(t.c).recent_traces.map((tr) => tr.place_id))).toEqual(new Set([BOAT, TEA]));
    watching.act({ type: 'do', activity: 'boathouse:watch-rowing' });
    k.act({ type: 'do', activity: 'teahouse:tea-rest' });
    const direct = single.act({ type: 'travel', to: BOAT }).trip;
    const via = multi.act({ type: 'travel', to: TEA }).trip;
    expect(direct.legs).toHaveLength(1);
    expect(via.legs).toHaveLength(2);
    t.run(MIN);
    t.c.close();
    cities.delete(t);

    // 同时覆盖到站前重启与停机越过到站时刻后的补跑。
    const when = t.clock.t + (gate === '地点' ? 0 : 30 * MIN);
    const after = city({
      dbPath, params, activities: gate === '活动' ? off : on,
      wave1: { hiyorizakaBatch2: gate === '地点' ? off : on },
    }, when);
    const c = after.c;
    for (const resident of [watching.id, roommate]) {
      expect(c.mustResident(resident).place_id).toBe(HOUSE_STATION);
      expect(c.db.get('SELECT status FROM activities WHERE resident_id = ?', resident)?.status).toBe('interrupted');
    }
    expect(after.outbox(k.visitId)).toContainEqual(expect.objectContaining({
      kind: 'decision_wake', payload: expect.objectContaining({ reason: 'diverted', why: 'place_disabled' }),
    }));
    expect(c.mustResident(offline.id)).toMatchObject({ in_city: 0, place_id: BOAT });
    const principal = c.db.get<CityPrincipal>(
      'SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE principal_id = ?', offline.principalId,
    )!;
    expect(enterCity(c, principal).resident.place_id).toBe(HOUSE_STATION);
    expect(c.db.scalar('SELECT COUNT(*) FROM place_traces')).toBe(2);
    expect(cityPulseView(c).recent_traces).toEqual([]);
    if (gate === '地点') expect(selfView(c, c.mustResident(single.id)).here).toBeNull();
    after.run(30 * MIN);
    for (const [bot, trip, status] of [[single, direct, 'diverted'], [multi, via, 'stopped']] as const) {
      expect(c.mustResident(bot.id)).toMatchObject({ place_id: HOUSE_STATION, trip_id: null });
      expect(c.db.get('SELECT status, stop_reason FROM trips WHERE trip_id = ?', trip.trip_id))
        .toMatchObject({ status, stop_reason: 'place_disabled' });
    }
    expect(c.db.scalar("SELECT COUNT(*) FROM activities WHERE status = 'completed'")).toBe(0);
    expect(runReconcile(c, 'batch2_recovery').ok).toBe(true);
  });
});
