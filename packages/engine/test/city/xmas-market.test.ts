import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SeededRng } from '../../src/core/rng.js';
import { localToUtc } from '../../src/core/time.js';
import {
  CHRISTMAS_GOODS, calendarUpcomingForSelf, calendarWeekView, catalogOriginalPriceYen,
  cityPulseView, createCity, expandCalendarDay, goodsForPlace, isCarryHome, itemType, kernelItemOf,
  matchesCalendarRecurrence, onboardingView, place, publicCityView, renderSelfText, runReconcile,
  portalStatusView, queryCalendar, stampBookView, utf8Bytes, type CityOptions,
} from '../../src/city/index.js';
import { mountCity, renderCityPage } from '../../src/city/http.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUSE, MIN, rejects } from './helpers.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const ajv = new Ajv2020({ strict: false });
ajv.addSchema(JSON.parse(readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8')), 'bridge');
function valid(name: string, body: unknown) {
  const check = ajv.getSchema('bridge#/$defs/' + name);
  expect(check(body), JSON.stringify(check.errors)).toBe(true);
}

const plaza = 'hiyorizaka:ekimae-plaza';
const entry = 'ryokogai:station';
const stamp = { type: 'stamp_station' };
const jst = (day: number, hour: number, minute = 0, year = 2026) =>
  localToUtc('Asia/Tokyo', `${year}-12-${day}`, hour, minute);
const cities: CityTest[] = [];
afterEach(() => {
  for (const t of cities.splice(0)) t.c.close();
});

function city(at: number, options: Partial<CityOptions> = {}) {
  const clock = new FakeClock();
  clock.t = at;
  const on = { enabled: true };
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('christmas'), house: HOUSE,
    fetchWeather: null, calendar: on, capabilityRegistry: on, activities: on, transferGuard: { sameAccount: true },
    params: { transferLock24hEnabled: true },
    ...options,
  });
  const t = new CityTest(c, clock);
  cities.push(t);
  c.startSync();
  return t;
}

describe('Hiyorizaka Christmas Market', () => {
  it('matches literal business dates, fills missing rows once and never repeats next year', () => {
    const { c } = city(jst(24, 3, 59));
    const dates = ['2026-12-24', '2026-12-25'];
    const rec = { kind: 'dates', dates } as const;
    expect(queryCalendar(c).today).toBe('2026-12-23');
    expect(queryCalendar(c, {}, jst(24, 4)).today).toBe(dates[0]);
    expect(matchesCalendarRecurrence(rec, String(queryCalendar(c).today), c.params.timezone)).toBe(false);
    for (const day of dates) {
      expect(matchesCalendarRecurrence(rec, day, c.params.timezone)).toBe(true);
      for (let i = 0; i < 2; i++) {
        expect(expandCalendarDay(c, day).filter(s => s.place_id === plaza)).toHaveLength(1);
      }
    }
    expect(matchesCalendarRecurrence(rec, '2027-12-24', c.params.timezone)).toBe(false);
    for (const [at, open, next] of [
      [jst(24, 12, 59), false, dates[0]], [jst(24, 13), true, dates[0]],
      [jst(24, 21, 59), true, dates[0]], [jst(24, 22), false, dates[1]],
      [jst(25, 3, 59), false, dates[1]], [jst(25, 10, 59), false, dates[1]],
      [jst(25, 11), true, dates[1]], [jst(25, 22), false, undefined],
      [jst(26, 12), false, undefined], [jst(24, 13, 0, 2027), false, undefined],
    ] as const) {
      expect(goodsForPlace(place(plaza)!, c.catalogTime(at))).toHaveLength(open ? 11 : 0);
      const upcoming = calendarUpcomingForSelf(c, at).filter(e => e.def_id.startsWith('xmas-'));
      expect(upcoming[0]?.business_date).toBe(next);
      if (next) expect(upcoming[0]?.active).toBe(open);
    }
  });

  it('advertises both windows in the public schedule, bot view and bounded house pulse', () => {
    const t = city(jst(23, 18), {
      expansion: { catalogedWards: true, wave3StageA: true, wave3StageARoommates: true, wave3StageB: true, wave3StageBRoommates: true },
      transit: { multimodal: true },
    });
    const bot = t.bot('旅客', { entry });
    for (const [at, active, date] of [
      [jst(23, 18), false, '2026-12-24'], [jst(24, 11), false, '2026-12-24'],
      [jst(24, 13), true, '2026-12-24'], [jst(24, 22), false, '2026-12-25'],
      [jst(25, 11), true, '2026-12-25'],
    ] as const) {
      t.clock.t = at;
      const pulse = cityPulseView(t.c);
      expect(utf8Bytes(pulse)).toBeLessThanOrEqual(4096);
      const events = [...pulse.calendar!.today, ...pulse.calendar!.tomorrow];
      expect(events.find(e => e.place_id === plaza && e.business_date === date)).toMatchObject({ active });
      const view = bot.view();
      expect(view.upcoming[0]).toMatchObject({ active, business_date: date, place_id: plaza });
      expect(utf8Bytes(view)).toBeLessThanOrEqual(4608);
      expect(renderSelfText(view)).toContain('圣诞市集');
      expect(portalStatusView(t.c).upcoming?.[0]).toMatchObject({ active, business_date: date });
      expect(renderCityPage(t.c)).toContain(active ? '正在举行' : '即将举行');
      expect(calendarWeekView(t.c).find(e => e.place_id === plaza && e.business_date === date))
        .toMatchObject({ active, status: active ? 'active' : 'upcoming' });
    }
  });

  it.each([true, false])('retains the book and inventory across closing (registry %s)', enabled => {
    const t = city(jst(24, 12, 20), { capabilityRegistry: { enabled } });
    const bot = t.bot('集章客', { entry });
    bot.go('hiyorizaka:station');
    const regular = bot.act(stamp);
    expect(regular.newly_stamped).toBe(true);
    expect(bot.act(stamp).newly_stamped).toBe(false);
    bot.go(plaza);
    const buy = (sku: string) => bot.act({ type: 'buy', sku });
    t.clock.t = jst(24, 12, 59);
    rejects(() => buy('xmas_star'), 'PRECONDITION_FAILED', 'no_such_good');
    rejects(() => bot.act(stamp), 'PRECONDITION_FAILED', 'not_at_stamp_desk');
    t.run(MIN);
    const v = bot.view();
    expect(v.can).toEqual(expect.arrayContaining(['buy', 'stamp_station']));
    expect(v.here.goods).toHaveLength(11);
    expect(v.upcoming[0].active).toBe(true);
    expect(utf8Bytes(v)).toBeLessThanOrEqual(4608);
    expect(buy('xmas_cocoa').paid_yen).toBe(440);
    expect(bot.act({ type: 'consume', item: 'xmas_cocoa' }).consumed.type).toBe('xmas_cocoa');
    expect(buy('xmas_star').paid_yen).toBe(600);
    expect(bot.act({ type: 'inspect_item', item: 'xmas_star' }).item.description).toContain('红绒绳');
    if (enabled) {
      expect(bot.act({ type: 'do', activity: 'plaza:wish-card' }).status).toBe('accepted');
      t.run(5 * MIN);
    }
    const firstAt = t.clock.t;
    const first = bot.act(stamp);
    expect(first.stamp_book).toMatchObject({ collected: 2, total: 4, here_stamped: true });
    rejects(() => bot.act(stamp), 'PRECONDITION_FAILED', 'limited_stamp_collected');
    t.clock.t = jst(24, 22);
    rejects(() => buy('xmas_cocoa'), 'PRECONDITION_FAILED', 'no_such_good');
    rejects(() => bot.act(stamp), 'PRECONDITION_FAILED', 'limited_stamp_collected');
    t.clock.t = jst(25, 11);
    rejects(() => bot.act(stamp), 'PRECONDITION_FAILED', 'limited_stamp_collected');
    t.clock.t = jst(26, 12);
    const book = stampBookView(t.c, bot.id);
    expect(book).toMatchObject({ collected: 2, total: 4 });
    expect(book.stamps.filter(s => s.limited)).toEqual([expect.objectContaining({
      stamp_id: 'stamp:xmas-2026', stamped_at_ms: firstAt, collected: true,
    })]);
    expect(bot.view().items).toContainEqual(expect.objectContaining({ type: 'xmas_star' }));
    expect(stampBookView(t.c, t.bot('后来者').id).total).toBe(3);
  });

  it.each([true, false])('never moves the count of a resident without the stamp and says when it is gone (registry %s)', enabled => {
    const t = city(jst(24, 12, 20), { capabilityRegistry: { enabled } });
    const [owner, missed] = [t.bot('盖到的', { entry }), t.bot('没盖的', { entry })];
    for (const b of [owner, missed]) b.go(plaza);
    const limited = (b: typeof owner) => stampBookView(t.c, b.id).stamps.find(s => s.limited);
    const expectBook = (at: number, status: string | undefined, note: string) => {
      t.clock.t = at;
      expect(stampBookView(t.c, missed.id)).toMatchObject({ collected: 0, total: 3 });
      expect(limited(missed)?.limited_status).toBe(status);
      if (status) expect(limited(missed)).toMatchObject({ collected: false, limited_note: expect.stringContaining(note) });
    };
    expectBook(jst(24, 12, 59), undefined, '');
    rejects(() => missed.act(stamp), 'PRECONDITION_FAILED', 'not_at_stamp_desk');
    expectBook(jst(24, 13), 'open', '12月24日 22:00');
    expect(missed.view().stamp_book).toMatchObject({ collected: 0, total: 3 });
    expect(owner.act(stamp).stamp_book).toMatchObject({ collected: 1, total: 4 });
    expectBook(jst(24, 22), 'paused', '12月25日 11:00 再开');
    rejects(() => missed.act(stamp), 'PRECONDITION_FAILED', 'limited_stamp_closed');
    expectBook(jst(25, 21, 59), 'open', '之后不能补盖');
    expectBook(jst(25, 22), 'ended', '已于 12月25日 22:00 结束，不能补盖');
    expect(rejects(() => missed.act(stamp), 'PRECONDITION_FAILED', 'limited_stamp_closed').message).toContain('星灯树');
    expect(stampBookView(t.c, owner.id)).toMatchObject({ collected: 1, total: 4 });
    expect(limited(owner)).toMatchObject({ collected: true, limited_status: 'ended', limited_note: expect.stringContaining('一直留在') });
    // Two weeks later the missed stamp is no longer listed. The owned one stays for good.
    expectBook(localToUtc('Asia/Tokyo', '2027-01-08', 21, 59), 'ended', '不能补盖');
    expectBook(localToUtc('Asia/Tokyo', '2027-01-08', 22), undefined, '');
    rejects(() => missed.act(stamp), 'PRECONDITION_FAILED', 'not_at_stamp_desk');
    expect(stampBookView(t.c, owner.id)).toMatchObject({ collected: 1, total: 4 });
    expect(limited(owner)?.limited_status).toBe('ended');
  });

  it('offers every gift to six simultaneous visitors within the self view budget', () => {
    const house = Array.from({ length: 6 }, (_, i) => ({ actorId: `visitor${i}`, name: `访客${i}`, qqIds: [] }));
    const t = city(jst(24, 13), { calendar: {}, house });
    const visitors = house.map(h => t.kernel(h.actorId));
    for (const visitor of visitors) visitor.depart({ yen: 20_000, to: plaza });
    t.run(20 * MIN);
    for (const visitor of visitors) {
      const view = visitor.view();
      expect(utf8Bytes(view)).toBeLessThanOrEqual(4608);
      expect(view.upcoming[0]).toMatchObject({ active: true, place_id: plaza });
      expect(view.here.goods).toHaveLength(11);
      expect(view.can).toEqual(expect.arrayContaining(['buy', 'stamp_station']));
    }
  });

  it('settles only the final holder’s gifts, including a transfer after closing', () => {
    const t = city(jst(24, 21, 30));
    const a = t.kernel(HOUSE[0]!.actorId);
    const b = t.kernel(HOUSE[1]!.actorId);
    for (const k of [a, b]) k.depart({ yen: 20_000, to: plaza });
    t.run(20 * MIN);
    const give = (item: string) => a.act({ type: 'give', to: t.residentOf(b.actorId), item });
    expect(a.view().here.goods).toHaveLength(11);
    expect(a.act(stamp).payload.newly_stamped).toBe(true);
    a.act({ type: 'buy', sku: 'xmas_cocoa' });
    a.act({ type: 'consume', item: 'xmas_cocoa' });
    expect(a.records('body_effect')).toContainEqual(expect.objectContaining({
      engine_kind: 'drank', engine_type: 'xmas_cocoa', kernel_effect: 'drink_tea',
    }));
    for (const sku of ['xmas_music_box', 'xmas_deer', 'xmas_latte', 'xmas_star']) a.act({ type: 'buy', sku });
    expect(give('xmas_music_box').payload.given).toMatchObject({ name: '末班电车八音盒' });
    t.run(10 * MIN);
    expect(a.view().here.goods).toHaveLength(0);
    expect(give('xmas_deer').payload.given).toMatchObject({ name: '木雕小鹿' });
    for (const k of [a, b]) k.returnRequest();
    t.run(20 * MIN);
    for (const k of [a, b]) k.pull();
    const returned = (type: string, title: string) => expect.objectContaining({
      type, qty: 1, origin_ref: null, fate: 'back', kernel: { kind: 'gift', item: type }, meta: { title },
    });
    expect(a.settlement!.items.filter(i => i.fate === 'back')).toEqual([returned('xmas_star', '黄铜星星挂饰')]);
    expect(a.settlement!.items.filter(i => i.fate === 'given')).toHaveLength(2);
    expect(a.settlement!.items).toContainEqual(expect.objectContaining({ type: 'xmas_latte', fate: 'disposed' }));
    expect(b.settlement!.items).toEqual(expect.arrayContaining([
      returned('xmas_music_box', '末班电车八音盒'), returned('xmas_deer', '木雕小鹿'),
    ]));
    for (const k of [a, b]) {
      valid('Settlement', k.settlement);
      k.release();
    }
    expect(stampBookView(t.c, t.residentOf(a.actorId)).collected).toBe(1);
    expect(runReconcile(t.c, 'market').ok).toBe(true);
  });

  it('localizes descriptions and stamps and values every item independently of the calendar', () => {
    const { c } = city(jst(25, 12));
    for (const [lang, name] of [['zh', '圣诞市集'], ['ja', 'クリスマスマーケット'], ['en', 'Christmas Market']] as const) {
      const pub = publicCityView(c, undefined, lang) as Record<string, any>;
      const market = pub.calendar_week.find((e: any) => e.business_date === c.today() && e.place_id === plaza);
      expect(market.title).toContain(name);
      expect(market.limited_stamp.title).toContain(name);
      const original = calendarWeekView(c).find(e => e.instance_id === market.instance_id)!;
      for (const [actual, zh] of [
        [market.summary, original.summary], [market.note, original.note],
        [market.limited_stamp.motif, original.limited_stamp!.motif],
        [market.activities[0].name, original.activities![0]!.name],
      ]) {
        expect(actual).toBeTruthy();
        if (lang !== 'zh') expect(actual).not.toBe(zh);
      }
      const goods = pub.areas.flatMap((a: any) => a.places).find((p: any) => p.id === plaza).goods;
      expect(goods).toHaveLength(11);
      for (const g of goods) {
        expect(g.description).toBeTruthy();
        if (lang !== 'zh') {
          expect(g.description).not.toBe(itemType(g.sku)!.description);
          expect(g.name).not.toBe(itemType(g.sku)!.name);
        }
      }
    }
    expect(CHRISTMAS_GOODS.filter(g => isCarryHome(g.type))).toHaveLength(8);
    for (const g of CHRISTMAS_GOODS) {
      expect(catalogOriginalPriceYen(g.type)).toBe(g.priceYen);
      if (isCarryHome(g.type)) expect(kernelItemOf(g.type)).toEqual({ kind: 'gift', item: g.type });
    }
  });

  it('enables just the one-off market by default and wakes an already running server', () => {
    const t = city(jst(23, 3, 59), { calendar: loadConfig(undefined, {}).city.calendar });
    expect(t.c.calendarEffective).toBe(false);
    t.run(MIN);
    expect(calendarWeekView(t.c).map(e => e.business_date)).toEqual(['2026-12-24', '2026-12-25']);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM calendar_instances')).toBe(1);
    t.clock.t = jst(24, 13);
    expect(goodsForPlace(place(plaza)!, t.c.catalogTime())).toHaveLength(11);
    t.clock.t = jst(25, 22);
    expect(t.c.calendarEffective).toBe(false);
    expect(calendarWeekView(t.c)).toEqual([]);
  });

  it('changes the public and house HTTP projections at the exact boundaries', async () => {
    const t = city(jst(24, 13) - 1000, { calendar: {} });
    const app = express();
    const bridgeKey = randomUUID();
    const close = mountCity(app, t.c, () => {}, { bridgeKey, publicPortal: { enabled: true } });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const read = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/city/${path}`, {
        headers: path.startsWith('bridge/') ? { authorization: `Bearer ${bridgeKey}` } : {},
      });
      expect(res.status).toBe(200);
      return await res.json() as Record<string, any>;
    };
    try {
      expect((await read('api/portal')).upcoming[0].status).toBe('upcoming');
      const pulse = await read('bridge/v1/pulse');
      valid('CityPulseResponse', pulse);
      expect(pulse.calendar.today[0].starts_at_ms).toBe(jst(24, 13));
      expect(pulse.calendar.tomorrow[0].starts_at_ms).toBe(jst(25, 11));
      t.clock.t = jst(24, 13);
      expect((await read('api/portal')).upcoming[0].status).toBe('active');
      expect((await read('api/public?lang=ja')).calendar_week[0].title).toContain('クリスマスマーケット');
      const cat = await read('bridge/v1/catalog');
      valid('Catalog', cat);
      const gifts = cat.places.find((p: any) => p.id === plaza).goods.filter((g: any) => g.kernel?.kind === 'gift');
      expect(gifts).toHaveLength(8);
      t.clock.t = jst(25, 22) - 1000;
      expect((await read('api/portal')).upcoming[0].status).toBe('active');
      t.clock.t += 1000;
      expect((await read('api/portal')).upcoming).toBeUndefined();
    } finally {
      close();
      server.close();
    }
  });

  it('keeps the limited stamp through a restart with the calendar off', () => {
    const dir = mkdtempSync(join(process.cwd(), 'market-'));
    const dbPath = join(dir, 'market.db');
    try {
      const before = city(jst(24, 14), { dbPath, calendar: {}, onboarding: { enabled: true }, notices: { enabled: false } });
      const bot = before.bot('收藏家', { entry });
      bot.go(plaza);
      bot.act(stamp);
      const book = stampBookView(before.c, bot.id);
      const steps = onboardingView(before.c, before.c.mustResident(bot.id))!.steps;
      expect(steps.find(s => s.id === 'stamp')?.done).toBe(false);
      expect(steps.some(s => s.id === 'news')).toBe(false);
      expect(book.stamps.find(s => s.stamp_id === 'stamp:hiyorizaka')?.collected).toBe(false);
      before.c.close();
      cities.splice(cities.indexOf(before), 1);
      const after = city(jst(26, 11), { dbPath, calendar: { enabled: false } });
      const limited = (b: typeof book) => b.stamps.find(s => s.limited);
      expect(limited(book)).toMatchObject({ limited_status: 'open' });
      expect(stampBookView(after.c, bot.id)).toMatchObject({ collected: book.collected, total: book.total });
      expect(limited(stampBookView(after.c, bot.id))).toEqual({
        ...limited(book), limited_status: 'ended', limited_note: expect.stringContaining('一直留在'),
      });
      after.c.close();
      cities.splice(cities.indexOf(after), 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('honors the calendar switch without adding permanent capabilities to the plaza', () => {
    const t = city(jst(24, 14), { calendar: { enabled: false } });
    const bot = t.bot('过客', { entry });
    bot.go(plaza);
    expect(bot.view().can).not.toContain('buy');
    expect(bot.view().can).not.toContain('stamp_station');
    expect(bot.view().here.goods).toEqual([]);
    expect(calendarWeekView(t.c)).toEqual([]);
    expect(cityPulseView(t.c).calendar).toBeUndefined();
  });
});
