import { human, ticketCity } from './ticket-city.js';
import { loadConfig } from '../../src/config.js';
import { applyWeather, eventsToday, isRaining } from '../../src/city/weather.js';
import { readFileSync } from 'node:fs';
import Ajv2020Module from 'ajv/dist/2020.js';
import { eventText } from '../../src/city/i18n/weather.js';
import { NORTH_BOATHOUSE } from '../../src/city/catalog.js';
import { afterEach, expect, it, vi } from 'vitest';
import { ALL_PLACES, HOME_PLACES, HOUSE_ENTRANCE, place, station } from '../../src/city/catalog.js';
import { closingMessage, sweepClosedPlaces } from '../../src/city/closing.js';
import { enterCity, findPrincipal } from '../../src/city/residents.js';
import { evaluateReconcile } from '../../src/city/reconcile.js';
import { renderSelfText } from '../../src/city/text-view.js';
import { HOUR, MIN, KISSA, T0, type CityTest } from './helpers.js';

const close = T0 + 11 * HOUR;
const stop = 'ryokogai:station';
const tables = 'ryokogai:boardgame-chaya';
let t: CityTest;
function city(at = close, enabled = true, computed = false) {
  return t = ticketCity({ at, clearClosedPlaces: enabled, fetchWeather: computed ? undefined : null,
    params: { presenceLeaseMs: HOUR, weatherSource: computed ? 'qingkong' : 'legacy_open_meteo', weatherSeed: 'river0' },
    calendar: { enabled: true }, capabilityRegistry: { enabled: true }, activities: { enabled: true },
    ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } },
    housing: { enabled: true, houseDoor: { enabled: true } },
    wave1: { skyportPier: { enabled: true }, hiyorizakaBatch2: { enabled: true } },
    expansion: { catalogedWards: true, wave3StageA: true, wave3StageARoommates: false, wave3StageB: true, wave3StageBRoommates: false }, transit: { multimodal: true },
  });
}
afterEach(() => { t?.c.close(); vi.restoreAllMocks(); });
function atPlace(name: string, id = KISSA) {
  const b = t.bot(name);
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', id, b.id));
  return b;
}

it('every place that can close has an always-open public station', () => {
  for (const p of ALL_PLACES.filter(p => p.rain === 'closed' || p.hours || p.hourWindows?.length || p.closedWeekdays?.length)) {
    const s = place(station(p.station)!.placeId)!;
    expect(s.type, p.id).toBe('station');
    expect(s.hidden || s.hours || s.hourWindows?.length || s.closedWeekdays?.length || s.rain === 'closed', p.id).toBeFalsy();
  }
});

it('warns once across recovery, clears everyone for free, preserves a running activity and tells those left', () => {
  const { c, clock } = city(close - 10 * MIN);
  const a = atPlace('甲'), b = atPlace('乙'), busy = atPlace('丙');
  const money = a.view().wallet;
  c.tick();
  c.startSync();
  expect(a.events().filter(e => e.type === 'place_closing_soon')).toMatchObject([{ data: { place: KISSA, closes_at_ms: close } }]);
  clock.t = close - MIN;
  busy.act({ type: 'do', activity: 'kissa:watch-street' });
  clock.t = close;
  c.tick();
  for (const bot of [a, b]) {
    expect(bot.events()).toContainEqual(expect.objectContaining({ type: 'you_arrived', data: expect.objectContaining({
      place: stop, diverted_from: KISSA, reason: 'place_closed', say: expect.stringContaining('21:00'),
    }) }));
    const view = bot.view();
    expect(view.wallet).toEqual(money);
    expect(renderSelfText(view)).toContain(view.say);
  }
  expect(c.mustResident(busy.id).place_id).toBe(KISSA);
  expect(busy.events().filter(e => e.type === 'left')).toHaveLength(2);
  t.run(10 * MIN);
  c.tick();
  expect(c.mustResident(busy.id).place_id).toBe(stop);
  expect(busy.events().some(e => e.type === 'activity_finish')).toBe(true);
  expect(evaluateReconcile(c).ok).toBe(true);
  const commit = vi.spyOn(c, 'commit');
  sweepClosedPlaces(c, clock.t);
  expect(commit).not.toHaveBeenCalled();
});

it('recovers after closing, skips offline residents and redirects both explicit and automatic re-entry', () => {
  const { c, clock } = city();
  const a = atPlace('重启'), b = atPlace('离线'), d = atPlace('续租');
  c.commit(() => c.db.run('UPDATE residents SET in_city=0,present_until=? WHERE resident_id IN (?,?)', clock.t-1,b.id,d.id));
  c.startSync();
  expect(c.mustResident(a.id).place_id).toBe(stop);
  expect(c.mustResident(b.id).place_id).toBe(KISSA);
  expect(enterCity(c, findPrincipal(c, { id: '902' })!)).toMatchObject({ say: expect.stringContaining('打烊'), resident: { place_id: stop } });
  expect(d.act({ type: 'travel', to: tables })).toMatchObject({ resumed: true, trip: { from: stop } });
  const trip = c.mustResident(d.id).trip_id;
  expect(enterCity(c, findPrincipal(c, { id: '903' })!).resident.trip_id).toBe(trip);
});

it('does nothing with the switch off', () => {
  const { c, clock } = city(close - MIN, false);
  const b = atPlace('晚客');
  c.tick();
  clock.t = close;
  c.startSync();
  c.tick();
  expect(c.mustResident(b.id).place_id).toBe(KISSA);
  expect(b.events().some(e => e.type === 'place_closing_soon')).toBe(false);
});

it('respects lunch breaks, closed weekdays, private places and overnight hours', () => {
  const { c, clock } = city(T0 - 24 * HOUR);
  const bakery = atPlace('周一', 'hiyorizaka:bakery');
  c.tick();
  expect(c.mustResident(bakery.id).place_id).toBe('hiyorizaka:station');
  const lunch = atPlace('中午', 'hiyorizaka:ramen-shop');
  const hidden = [HOME_PLACES[0]!.id, HOUSE_ENTRANCE, ALL_PLACES.find(p => p.privateRoomOf)!.id]
    .map((id,i) => [id, atPlace('客' + i, id).id] as const);
  sweepClosedPlaces(c, T0 + 4 * HOUR);
  expect(c.mustResident(lunch.id).place_id).toBe('hiyorizaka:station');
  for (const [id, rid] of hidden) expect(c.mustResident(rid).place_id).toBe(id);
  const p = place(KISSA)!;
  const hours = p.hours;
  try {
    p.hours = { open: '18:00', close: '02:00' };
    const late = atPlace('夜客');
    clock.t = T0 + 15 * HOUR;
    sweepClosedPlaces(c, clock.t);
    expect(c.mustResident(late.id).place_id).toBe(KISSA);
    sweepClosedPlaces(c, clock.t + HOUR);
    expect(c.mustResident(late.id).place_id).toBe(stop);
  } finally { p.hours = hours; }
});

it('keeps a running table and releases a forming one', () => {
  const { c } = city();
  const a = atPlace('桌主', tables), b = atPlace('桌友', tables), d = atPlace('等候', tables);
  const table = a.act({ type: 'open_table', game: 'liars_dice' });
  b.act({ type: 'join_table', table_id: table.table_id });
  a.act({ type: 'start_table', table_id: table.table_id });
  d.act({ type: 'open_table', game: 'liars_dice' });
  const p = place(tables)!;
  const hours = p.hours;
  try {
    p.hours = place(KISSA)!.hours;
    c.tick();
    expect(c.mustResident(d.id).place_id).toBe(stop);
    expect(c.mustResident(a.id).place_id).toBe(tables);
    expect(c.mustResident(b.id).place_id).toBe(tables);
  } finally { p.hours = hours; }
});

it('waits for a calendar extension to end and warns at the extended time', () => {
  const { c, clock } = city(close - 10 * MIN);
  const a = atPlace('延时');
  c.commit(() => c.db.run(`INSERT INTO calendar_instances(instance_id,def_id,business_date,place_id,title,summary,
    starts_at,ends_at,effects_json,source,created_at) VALUES ('manual','extra',?,?,'夜场','夜场',?,?,?,'manual',?)`,
    c.today(), KISSA, close, close + HOUR, JSON.stringify({ openOverride: { open: '21:00', close: '22:00' } }), clock.t));
  sweepClosedPlaces(c, clock.t);
  expect(a.events().some(e => e.type === 'place_closing_soon')).toBe(false);
  sweepClosedPlaces(c, close + 50 * MIN);
  expect(a.events().at(-1)?.data.closes_at_ms).toBe(close + HOUR);
  expect(c.mustResident(a.id).place_id).toBe(KISSA);
  sweepClosedPlaces(c, close + HOUR);
  expect(c.mustResident(a.id).place_id).toBe(stop);
});

it('uses existing progress and wake records for a visiting house resident', () => {
  const { c } = city(close - HOUR);
  const k = t.kernel('nia');
  k.depart({ to: KISSA, yen: 20000 });
  t.run(50 * MIN);
  c.tick();
  t.run(10 * MIN);
  c.tick();
  expect(c.db.scalar("SELECT count(*) FROM resident_events WHERE type='place_closing_soon'")).toBe(0);
  expect(t.outbox(k.visitId).map(e => e.payload)).toEqual(expect.arrayContaining([
    expect.objectContaining({ place: stop, diverted_from: KISSA, reason: 'place_closed' }),
    expect.objectContaining({ reason: 'diverted', why: 'place_closed' }),
  ]));
  expect(evaluateReconcile(c).ok).toBe(true);
});

it('defaults on and honors an isolated environment override', () => {
  expect(loadConfig(undefined, {}).city.clearClosedPlaces).toBe(true);
  expect(loadConfig(undefined, { BOTGAME_CITY_CLEAR_CLOSED_PLACES: '0' }).city.clearClosedPlaces).toBe(false);
});

it('clears observed rain without forecasting it and respects owner principals and live regional events', () => {
  const { c, clock } = city(T0);
  const rain = atPlace('雨客', NORTH_BOATHOUSE);
  const wet = { at_ms: T0 + MIN, code: 63, temp_c: 15, precip_mm: 4 };
  c.commit(() => applyWeather(c, [{ area: 'hiyorizaka', observed_at_ms: T0, code: 0, temp_c: 15, precip_mm: 0, hourly: [wet] }], T0));
  sweepClosedPlaces(c, T0);
  expect(rain.events().some(e => e.type === 'place_closing_soon')).toBe(false);
  c.commit(() => applyWeather(c, [{ area: 'hiyorizaka', observed_at_ms: T0, ...wet, hourly: [] }], T0));
  c.tick();
  expect(c.mustResident(rain.id).place_id).toBe('hiyorizaka:station');
  expect(rain.events().at(-1)?.data.say).toContain('下雨了');
  const owner = atPlace('桥接'), guest = atPlace('参加者');
  c.commit(() => {
    c.db.run("UPDATE principals SET provider='owner-bridge' WHERE principal_id=?", owner.principalId);
    c.db.run(`INSERT INTO dynamic_event_instances(event_id,slug,area,place_id,business_date,status,starts_at,wind_at,ends_at)
      VALUES ('e','shiorido-bag','ryokogai',?,?,'active',?,?,?)`, KISSA, c.today(), close-MIN, close+MIN, close+2*MIN);
  });
  clock.t = close;
  sweepClosedPlaces(c, clock.t);
  expect(c.mustResident(guest.id).place_id).toBe(KISSA);
  sweepClosedPlaces(c, close + 2 * MIN);
  expect(c.mustResident(guest.id).place_id).toBe(stop);
  expect(c.mustResident(owner.id).place_id).toBe(KISSA);
});

it('warns human visitors and throttles the tick hook to one sweep per 30 seconds', () => {
  const { c, clock } = city(close - 10 * MIN);
  const b = human(t, '旅人');
  c.commit(() => c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', KISSA, b.id));
  c.tick();
  expect(b.events().filter(e => e.type === 'place_closing_soon')).toHaveLength(1);
  clock.t = close - 1;
  c.tick();
  clock.t = close;
  c.tick();
  expect(c.mustResident(b.id).place_id).toBe(KISSA);
  clock.t += 30_000;
  c.tick();
  expect(c.mustResident(b.id).place_id).toBe(stop);
});

// Seed river0 has a dry afternoon followed by rain from 16:00 to 18:00 JST.
const onset = T0 + 6 * HOUR;
const bank = 'hiyorizaka:fukogawa-riverbank';
const localStop = 'hiyorizaka:station';

function override(start: number, end: number, rain: boolean) {
  t.c.commit(() => t.c.db.run(`INSERT INTO weather_overrides
    (area,preset,code,precip_mm,rain,actor_tag,starts_at_ms,created_at_ms,expires_at_ms)
    VALUES ('hiyorizaka',?,?,?,?,'test',?,?,?)`, rain ? 'rain' : 'clear', rain ? 61 : 0, rain ? 2 : 0,
    Number(rain), start, t.clock.t, end));
}

it('warns at most ten minutes ahead across recovery, waits for activities and redirects re-entry', () => {
  const { c, clock } = city(onset - 11 * MIN, true, true);
  const idle = atPlace('河边', bank), busy = atPlace('看河', bank), away = atPlace('离线', bank);
  const plaza = atPlace('广场', 'hiyorizaka:ekimae-plaza');
  const visitor = human(t, '过客');
  c.commit(() => {
    c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', bank, visitor.id);
    c.db.run('UPDATE residents SET in_city=0,present_until=? WHERE resident_id=?', clock.t - 1, away.id);
  });
  const commit = vi.spyOn(c, 'commit');
  sweepClosedPlaces(c, clock.t);
  expect(commit).not.toHaveBeenCalled();
  clock.t += MIN;
  c.tick();
  c.startSync();
  for (const bot of [idle, busy, visitor]) {
    expect(bot.events().filter(e => e.type === 'place_closing_soon')).toMatchObject([
      { data: { closes_at_ms: onset, say: '快下雨了，浮光川河岸 16:00 起暂时关闭，请准备离开。' } },
    ]);
  }
  busy.act({ type: 'do', activity: 'fukogawa:watch-river' });
  clock.t = onset;
  c.tick();
  const say = '下雨了，浮光川河岸暂时关闭，你来到了日和坂站。';
  expect(idle.events().find(e => e.type === 'you_arrived' && e.data.diverted_from === bank)?.data)
    .toEqual({ place: localStop, diverted_from: bank, reason: 'place_closed', say });
  expect(c.mustResident(visitor.id).place_id).toBe(localStop);
  expect(c.mustResident(busy.id).place_id).toBe(bank);
  expect(c.mustResident(away.id).place_id).toBe(bank);
  expect(enterCity(c, findPrincipal(c, { id: '903' })!)).toMatchObject({ say, resident: { place_id: localStop } });
  expect(c.mustResident(plaza.id).place_id).toBe('hiyorizaka:ekimae-plaza');
  expect(plaza.events().some(e => e.type === 'place_closing_soon')).toBe(false);
  const event = eventsToday(c).find(e => e.kind === 'rain_started' && e.area === 'hiyorizaka')!;
  expect(event.body).toContain('引导到车站');
  for (const lang of ['ja', 'en'] as const) {
    expect(eventText(lang, event, false).body).toContain(lang === 'ja' ? '駅' : 'station');
    expect(closingMessage(place(bank)!, true, '', place(localStop), lang)).toContain(lang === 'ja' ? '日和坂駅' : 'Hiyorizaka Station');
  }
  t.run(6 * MIN);
  c.tick();
  expect(busy.events().some(e => e.type === 'activity_finish')).toBe(true);
  expect(c.mustResident(busy.id).place_id).toBe(localStop);
  expect(evaluateReconcile(c).ok).toBe(true);
});

it('diverts a house visit without a warning or a new bridge reason', () => {
  const { c } = city(onset - 30 * MIN, true, true);
  const k = t.kernel('nia');
  k.depart({ to: bank, yen: 20000 });
  t.run(20 * MIN);
  c.tick();
  t.run(10 * MIN);
  c.tick();
  expect(c.db.scalar("SELECT count(*) FROM resident_events WHERE type='place_closing_soon'")).toBe(0);
  const records = t.outbox(k.visitId);
  expect(records.map(e => e.payload)).toEqual(expect.arrayContaining([
    expect.objectContaining({ place: localStop, diverted_from: bank, reason: 'place_closed' }),
    expect.objectContaining({ reason: 'diverted', why: 'place_closed' }),
  ]));
  const schema = JSON.parse(readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'));
  const Ajv = (Ajv2020Module as any).default ?? Ajv2020Module;
  const validate = new Ajv({ strict: false }).addSchema(schema).getSchema(schema.$id + '#/$defs/OutboxRecord');
  for (const record of records) expect(validate(record), JSON.stringify(validate.errors)).toBe(true);
  expect(evaluateReconcile(c).ok).toBe(true);
});

it.each(['start', 'expiry', 'cancel'] as const)('uses the exact override boundary (%s)', mode => {
  const { c, clock } = city(onset - 5 * MIN, true, true);
  const a = atPlace('过路', bank);
  const at = mode === 'start' ? onset - MIN + 123 : onset + MIN + 456;
  if (mode === 'start') override(at, onset + HOUR, true);
  else if (mode === 'expiry') override(clock.t - HOUR, at, false);
  else override(onset, onset + HOUR, false);
  sweepClosedPlaces(c, clock.t);
  const warnings = a.events().filter(e => e.type === 'place_closing_soon');
  expect(warnings.map(e => e.data.closes_at_ms)).toEqual(mode === 'cancel' ? [] : [at]);
  clock.t = at - 1;
  expect(isRaining(c, 'hiyorizaka')).toBe(false);
  clock.t = at;
  expect(isRaining(c, 'hiyorizaka')).toBe(mode !== 'cancel');
  sweepClosedPlaces(c, clock.t);
  expect(c.mustResident(a.id).place_id).toBe(mode === 'cancel' ? bank : localStop);
});

it.each([0, 1])('prioritizes boathouse hours if rain starts %i minutes later', delay => {
  const end = T0 + 9 * HOUR;
  const { c, clock } = city(end - 5 * MIN, true, true);
  const b = atPlace('划船', NORTH_BOATHOUSE);
  override(end + delay * MIN, end + HOUR, true);
  sweepClosedPlaces(c, clock.t);
  expect(b.events().at(-1)?.data).toMatchObject({ closes_at_ms: end, say: expect.stringContaining('打烊') });
  clock.t = end + delay * MIN;
  sweepClosedPlaces(c, clock.t);
  expect(b.events().at(-1)?.data.say).toContain('19:00 打烊');
});

it('does not warn or clear the riverbank with the switch off', () => {
  const { c, clock } = city(onset - MIN, false, true);
  const a = atPlace('散步', bank);
  c.tick();
  clock.t = onset;
  c.tick();
  expect(c.mustResident(a.id).place_id).toBe(bank);
  expect(a.events().some(e => e.type === 'place_closing_soon')).toBe(false);
});
