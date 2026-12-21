/** 活城：普通地点、预约餐厅门前与 Stage B 片区共用持久活动和室友回程规则。 */
import { afterEach, describe, expect, it } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import {
  SELF_TEXT_MAX_BYTES, SELF_VIEW_MAX_BYTES, activitiesAtPlace, applyWeather, createCity, findActivityDef,
  openAt, pickActivityResultText, place, preflightPersistentDo, privateRoomPlaceId, publicPlace,
  renderSelfText, runReconcile, timeOfDayFromHour, utf8Bytes, validateCatalog, type CityOptions,
} from '../../src/city/index.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUR, HOUSE, MIN, T0, rejects } from './helpers.js';

const venues: Record<string, string[]> = {
  'hiyorizaka:park': ['saka-park:bench'],
  'hiyorizaka:shrine': ['hiyori-shrine:pray', 'hiyori-shrine:fortune'],
  'hiyorizaka:library': ['library:study', 'library:papers'],
  'hiyorizaka:kappo-mizune': ['mizune:menu'],
  'ryokogai:seiryo': ['seiryo:window'],
  'kumominato:kumokaidan': ['kumokaidan:menu'],
  'kumominato:station': ['kumominato:departures'],
  'kumominato:kamitsuki': ['kamitsuki:ink', 'kamitsuki:postcard'],
  'kumominato:muginohi': ['muginohi:oven'],
  'kumominato:shiobako': ['shiobako:trinkets'],
  'hiyorizaka:shotengai': ['shotengai:stroll'],
  'hiyorizaka:bookshop': ['ekimae-books:browse'],
  'hiyorizaka:cafe': ['alley-cafe:window'],
  'hiyorizaka:pottery-quarter': ['pottery:wheel'],
  'hiyorizaka:kawahana': ['kawahana:flowers'],
  'shinonome:twin-towers-observatory': ['observatory:skyline'],
  'shinonome:mirror-plaza': ['mirror-plaza:clouds'],
  'shinonome:crystal-exchange': ['exchange:samples'],
  'sumizomecho:canal-pier': ['canal-pier:boats'],
  'sumizomecho:bokkodo': ['bokkodo:old-books'],
};

const on = { enabled: true };
const expansion = {
  catalogedWards: true, wave3StageA: true, wave3StageARoommates: true, wave3StageB: true, wave3StageBRoommates: true,
};
const cities: CityTest[] = [];
afterEach(() => {
  for (const t of cities.splice(0)) t.c.close();
});

function city(at = T0, options: Partial<CityOptions> = {}) {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('place-activities'), house: HOUSE, fetchWeather: null,
    expansion, transit: { multimodal: true }, capabilityRegistry: on, activities: on, ownerDates: on,
    jobs: on, craft: on, consignment: on, calendar: { enabled: false }, ...options,
  });
  const t = new CityTest(c, clock);
  cities.push(t);
  c.startSync();
  return t;
}

describe('活城：地点活动', () => {
  it('目录挂载、文案长度与时段晴雨分流，体验不收钱也不掉落物品', () => {
    expect(validateCatalog()).toEqual([]);
    const { c } = city();
    const texts = new Set<string>();
    for (const [id, ids] of Object.entries(venues)) {
      const defs = activitiesAtPlace(place(id), c);
      expect(defs.map(d => d.id)).toEqual(ids);
      for (const def of defs) {
        expect(def.costYen ?? 0).toBe(0);
        expect(def.yields ?? []).toEqual([]);
        expect(def.together?.text).toBeTruthy();
        expect(def.results.length).toBeGreaterThanOrEqual(4);
        for (const { text } of def.results) {
          expect([...text].length).toBeGreaterThanOrEqual(40);
          expect([...text].length).toBeLessThanOrEqual(90);
          expect(texts.has(text)).toBe(false);
          texts.add(text);
        }
        const dry = new Set<string>();
        for (const hour of [10, 12, 18, 21]) {
          if (!openAt(place(id)!, hour * 60)) continue;
          const timeOfDay = timeOfDayFromHour(hour);
          const ctx = { timeOfDay, season: 'autumn', breezy: false, hasActiveTable: false } as const;
          const rain = pickActivityResultText(def, { ...ctx, rain: true }, c.rng);
          expect(def.results.some(r => r.when?.rain && r.text === rain)).toBe(true);
          const clear = pickActivityResultText(def, { ...ctx, rain: false }, c.rng);
          expect(clear).not.toBe(rain);
          dry.add(clear);
        }
        expect(dry.size).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it.each(Object.entries(venues))('%s 室友到场可做，按时结算且不改变预约与包间', (to, ids) => {
    const p = place(to)!;
    const t = city(T0 + (p.reservation ? 7 : 2) * HOUR);
    const k = t.kernel('nia');
    const trip = k.depart({ to, yen: 5000 }).payload.trip as { ends_at_ms: number };
    t.run(trip.ends_at_ms - t.clock.t);
    expect(k.view().here.place.id).toBe(to);
    const purse = k.describe().purse_yen;
    for (const activity of ids) {
      const def = findActivityDef(activity)!;
      expect(k.act({ type: 'do', activity }).payload.status).toBe('accepted');
      t.run(def.minutes * MIN);
      const done = t.outbox(k.visitId).filter(r => r.kind === 'activity_finish' && r.payload.def_id === activity);
      expect(done).toHaveLength(1);
      expect(done[0]!.payload).toMatchObject({ place: to, minutes: def.minutes, yields: [] });
      expect(def.results.map(r => r.text)).toContain(done[0]!.payload.text);
      const view = k.view();
      expect(utf8Bytes(view)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(Buffer.byteLength(renderSelfText(view))).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    }
    expect(k.describe().purse_yen).toBe(purse);
    if (p.reservation) {
      expect(p.reservation.reservationOnly).toBe(true);
      expect(t.c.db.scalar('SELECT COUNT(*) FROM reservations')).toBe(0);
      expect(k.view().here.place.id).toBe(to);
      for (let n = 1; n <= p.reservation.privateRooms; n++) {
        const room = privateRoomPlaceId(to, n);
        expect(publicPlace(room, t.c.publicPlaceFilter())).toBeUndefined();
        expect(activitiesAtPlace(place(room))).toEqual([]);
      }
    }
    expect(runReconcile(t.c, 'place-activities').ok).toBe(true);
  });

  it('雨天两人同在坂上公园歇脚，双方收到避雨结果与同做文字', () => {
    const t = city();
    const visitors = [t.bot('坡上街坊'), t.bot('坡下街坊')];
    for (const b of visitors) b.go('hiyorizaka:park');
    applyWeather(t.c, [{
      area: 'hiyorizaka', observed_at_ms: t.clock.t, code: 61, temp_c: 15, precip_mm: 2, hourly: [],
    }], t.clock.t);
    const def = findActivityDef('saka-park:bench')!;
    for (const b of visitors) {
      expect(b.view().here.activities).toContainEqual({ id: def.id, minutes: def.minutes, name: def.name });
      b.act({ type: 'do', activity: def.id });
    }
    t.run(def.minutes * MIN);
    for (const b of visitors) {
      const result = b.events().find(e => e.type === 'activity_finish')!.data;
      expect(result.text).toBe(def.results.find(r => r.when?.rain)!.text + ' ' + def.together!.text);
    }
  });

  it('闭馆、公休日和室友回程前时间不足时不可开始，旧桥上动作仍能点名使用', () => {
    const t = city();
    const b = t.bot('读者');
    const to = 'hiyorizaka:library';
    b.go(to);
    const activity = 'library:study';
    for (const at of [T0 + 10 * HOUR, T0 - 24 * HOUR]) {
      expect(preflightPersistentDo(t.c, t.c.mustResident(b.id), null, at, { activity })?.reason).toBe('place_closed');
    }
    const k = t.kernel('nia');
    const trip = k.depart({ to, yen: 5000, returnIn: 2 * HOUR }).payload.trip as { ends_at_ms: number };
    t.run(trip.ends_at_ms - t.clock.t);
    expect(k.act({ type: 'do', activity: 'reading' }).payload.status).toBe('completed');
    const leaveBy = k.view().visit.leave_by_ms;
    expect(leaveBy).toBeGreaterThan(t.clock.t + MIN);
    t.run(leaveBy - t.clock.t - MIN);
    rejects(() => k.act({ type: 'do', activity }), 'PRECONDITION_FAILED', 'exceeds_leave_by');
  });

  it('片区或室友准入未开时既不展示，也不能猜编号执行', () => {
    for (const wave3StageB of [false, true]) {
      const t = city(T0, { expansion: { ...expansion, wave3StageB, wave3StageBRoommates: false } });
      const b = t.bot('访客');
      const k = t.kernel('nia');
      k.depart({ to: 'sumizomecho:canal-pier', yen: 5000 });
      t.run(HOUR);
      expect(k.view().here.activities).toBeUndefined();
      for (const [id, [activity]] of Object.entries(venues)) {
        const p = place(id)!;
        if (!p.wave3StageA && !p.wave3StageB) continue;
        expect(activitiesAtPlace(p, t.c, t.clock.t, { origin: 'house' })).toEqual([]);
        rejects(() => k.act({ type: 'do', activity }), 'BAD_REQUEST', 'unknown_activity');
        if (!wave3StageB) {
          expect(activitiesAtPlace(p, t.c)).toEqual([]);
          rejects(() => b.act({ type: 'do', activity }), 'BAD_REQUEST', 'unknown_activity');
        }
      }
    }
  });
});
