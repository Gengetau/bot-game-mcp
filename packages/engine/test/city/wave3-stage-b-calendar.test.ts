/** Wave 3 Stage B：日历与场次效果按查看者准入，剧院活动复用持久活动和关闸恢复。 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import { localToUtc } from '../../src/core/time.js';
import {
  ALL_PLACES, MAX_PULSE_WITH_CALENDAR_BYTES, SELF_TEXT_MAX_BYTES, SELF_VIEW_MAX_BYTES, SKYPORT_PIER,
  activeCalendarInstancesAt, activitiesAtPlace, calendarConsignmentBonusAt, calendarExtraActivitiesAtPlace,
  calendarExtraJobsAtPlace, calendarJobSlotBonusAt, calendarPulseView, calendarUpcomingForSelf, calendarWeekView,
  cityPulseView, createCity, hasCalendarOpenOverrideAt, place, publicCityView, publicPlaces, queryCalendar,
  ownerInboxViewFor, queryInbox, readCalendarDaySpecs, readHouseInbox, renderSelfText, runReconcile,
  runningActivity, selfView, utf8Bytes, validateCalendarCatalog, wallet, type CityOptions,
} from '../../src/city/index.js';
import { renderCityPage } from '../../src/city/http.js';
import { registerCityTools, type ToolExtra } from '../../src/mcp/city.js';
import { FakeClock } from '../helpers.js';
import { CityTest, HOUSE, HOUR, MIN, rejects } from './helpers.js';

const theater = 'sumizomecho:grand-theater';
const house = { origin: 'house' } as const;
const on = { enabled: true };
const off = { enabled: false };
const expansion = { catalogedWards: true, wave3StageA: true, wave3StageARoommates: true,
  wave3StageB: true, wave3StageBRoommates: true };
const dates = [
  { date: '2026-12-17', start: 14, def: 'theater-matinee', title: '午场公开合排', activity: 'theater:matinee-listen' },
  { date: '2026-12-19', start: 19, def: 'theater-weekend-concert', title: '运河夜曲音乐会', activity: 'theater:canal-concert' },
] as const;
const jst = (day: string, hour: number) => localToUtc('Asia/Tokyo', day, hour, 0);
const cities = new Set<CityTest>();
const dirs: string[] = [];
afterEach(() => {
  for (const t of cities) t.c.close();
  cities.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// 直接创建实例，不让 makeCity 从环境变量补齐省略的开关。
function city(at: number, options: Partial<CityOptions> = {}) {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('theater'), house: HOUSE, fetchWeather: null,
    expansion, transit: { multimodal: true }, calendar: on, capabilityRegistry: on, activities: on,
    jobs: on, craft: on, consignment: on, appointments: on, inbox: { ...on, houseLetters: true },
    housing: off, wave1: { skyportPier: off, hiyorizakaBatch2: off },
    params: { tracesEnabled: true, houseViewTraces: true, transferLock24hEnabled: false },
    ...options,
  });
  const t = new CityTest(c, clock);
  cities.add(t);
  c.startSync();
  return t;
}

function balanced(t: CityTest) {
  expect(t.c.db.scalar('SELECT COALESCE(SUM(balance), 0) FROM accounts')).toBe(0);
  expect(runReconcile(t.c, 'theater').ok).toBe(true);
}

function noDates(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(theater);
  expect(text).not.toContain('听运河夜曲');
  expect(text).not.toContain('旁听午场合排');
  for (const event of dates) {
    expect(text).not.toContain(event.def);
    expect(text).not.toContain(event.title);
    expect(text).not.toContain(event.activity);
  }
}

function projections(t: CityTest) {
  const { c } = t;
  const now = c.now();
  const bot = t.bot('访客');
  // 两个内存库的游标签名独立，保留游标位置和全文中的其他内容。
  const { cursor, ...self } = bot.view();
  const text = renderSelfText({ ...self, cursor }).replace(cursor, String(c.decodeCursor('r', bot.id, cursor)));
  return {
    day: readCalendarDaySpecs(c, c.today()), active: activeCalendarInstancesAt(c), week: calendarWeekView(c),
    dateQuery: queryCalendar(c, { date: c.today() }), weekQuery: queryCalendar(c), public: publicCityView(c),
    home: renderCityPage(c), upcoming: calendarUpcomingForSelf(c), self, text,
    pulse: cityPulseView(c), days: calendarPulseView(c), house: publicCityView(c, house),
    activities: calendarExtraActivitiesAtPlace(c, theater, now), jobs: calendarExtraJobsAtPlace(c, theater, now),
    rows: c.db.all('SELECT * FROM calendar_instances ORDER BY instance_id'),
  };
}

function houseQuery(t: CityTest) {
  const member = HOUSE[0]!;
  const identity = { id: member.qqIds![0]!, name: member.name };
  let query!: (args: Record<string, unknown>, extra: ToolExtra) => unknown;
  registerCityTools((name, _config, handler) => {
    if (name === 'world_query') query = handler;
  }, { city: t.c }, { identity, fixed: true, transport: 'memory' }, () => identity);
  return (args: Record<string, unknown>) => query(args, { signal: new AbortController().signal });
}

describe('Wave 3 Stage B 城市日历', () => {
  it.each([[false, false], [false, true], [true, false], [true, true]])(
    '关闭与省略 Stage B 参数逐项一致（Stage A %s，日历 %s）', (wave3StageA, enabled) => {
      const at = jst(dates[1].date, 19);
      const base = { catalogedWards: true, wave3StageA, wave3StageARoommates: wave3StageA };
      const before = city(at, { expansion: base, calendar: { enabled } });
      const after = city(at, { expansion: { ...base, wave3StageB: false, wave3StageBRoommates: false }, calendar: { enabled } });
      const result = projections(after);
      expect(result).toEqual(projections(before));
      noDates(result);
      expect(result.week.length > 0).toBe(enabled);
      expect(result.week).toEqual(result.public.calendar_week ?? []);
    },
  );

  it('按地点开关过滤手动场次及其全部效果，不能挤掉原来的本人摘要', () => {
    const at = jst(dates[0].date, 14);
    for (const enabled of [false, true]) {
      const { c } = city(at, { wave1: { skyportPier: { enabled }, hiyorizakaBatch2: off } });
      const before = calendarUpcomingForSelf(c);
      c.commit(() => c.db.run(
        `INSERT INTO calendar_instances(instance_id, def_id, business_date, place_id, title, summary,
           starts_at, ends_at, effects_json, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,'manual',?)`,
        'manual', 'pier', c.today(), SKYPORT_PIER, '栈桥试演', '试演', at, at + HOUR, JSON.stringify({
          tempActivities: ['kissa:jazz-listen'], extraJobs: ['kumominato:muginohi-bake-shift'],
          openOverride: { open: '14:00', close: '15:00' }, tempGoods: [{ sku: 'trial' }],
          jobSlotBonus: { bonusSlots: 1 }, consignmentSlotBonus: { bonusSlots: 2 },
        }), at,
      ));
      expect(readCalendarDaySpecs(c, c.today()).some(s => s.defId === 'pier')).toBe(enabled);
      expect(calendarPulseView(c).today.some(s => s.def_id === 'pier')).toBe(enabled);
      expect(calendarExtraActivitiesAtPlace(c, SKYPORT_PIER, at, house)).toHaveLength(Number(enabled));
      expect(calendarExtraJobsAtPlace(c, SKYPORT_PIER, at, house)).toHaveLength(Number(enabled));
      expect(hasCalendarOpenOverrideAt(c, SKYPORT_PIER, at)).toBe(enabled);
      expect(c.catalogTime(at, house).extraGoodsByPlace?.has(SKYPORT_PIER) ?? false).toBe(enabled);
      expect(calendarJobSlotBonusAt(c, SKYPORT_PIER, 'job', at)).toBe(Number(enabled));
      expect(calendarConsignmentBonusAt(c, SKYPORT_PIER, at)?.bonusSlots ?? 0).toBe(enabled ? 2 : 0);
      if (!enabled) expect(calendarUpcomingForSelf(c)).toEqual(before);
    }
  });

  it('仅开 Stage B 主开关、未开日历或未开活动时，现场没有临时活动', () => {
    const at = jst(dates[0].date, 14);
    for (const options of [{ expansion: { ...expansion, wave3StageA: false, wave3StageARoommates: false } },
      { calendar: off }, { activities: off }, { capabilityRegistry: off }]) {
      const { c } = city(at, options);
      expect(activitiesAtPlace(place(theater), c).some(a => a.id === dates[0].activity)).toBe(false);
      if (!c.calendarEffective || !c.catalogScope().includeWave3StageB) noDates(queryCalendar(c));
    }
  });

  it('每周四午场、周六晚场，已落库和未来两周只读投影的日期相符', () => {
    const { c } = city(jst(dates[0].date, 14));
    expect(validateCalendarCatalog(ALL_PLACES)).toEqual([]);
    const week = calendarWeekView(c, c.now(), 14).filter(e => e.place_id === theater);
    expect(week.map(e => [e.business_date, e.def_id])).toEqual([
      [dates[0].date, dates[0].def], [dates[1].date, dates[1].def],
      ['2026-12-24', dates[0].def], ['2026-12-26', dates[1].def],
    ]);
    expect(c.db.scalar('SELECT COUNT(*) FROM calendar_instances WHERE place_id = ?', theater)).toBe(1);
    for (const event of dates) expect(renderCityPage(c)).toContain(event.title);
  });

  it.each(dates)('$title 只在时段内开放，免费完成，无物品或报酬', ({ date, start, def, activity }) => {
    const at = jst(date, start);
    const t = city(at);
    const b = t.bot('听众', { entry: 'kumominato:station' });
    const extra = (ms: number) => calendarExtraActivitiesAtPlace(t.c, theater, ms).map(a => a.id);
    expect(extra(at - 1)).toEqual([]);
    expect(extra(at)).toEqual([activity]);
    expect(extra(at + 2 * HOUR)).toEqual([]);
    expect(queryCalendar(t.c, { date }).items).toContainEqual(expect.objectContaining({ def_id: def, active: true }));
    expect(b.view({ maxBytes: 32768 }).upcoming[0].def_id).toBe(def);
    b.go(theater);
    expect(b.view().here.activities).toContainEqual(expect.objectContaining({ id: activity, minutes: 15 }));
    const before = wallet(t.c, b.id).balance;
    expect(b.act({ type: 'do', activity })).toMatchObject({ status: 'accepted', paid_yen: 0 });
    t.run(15 * MIN);
    const result = b.events().find(e => e.type === 'activity_finish')!.data;
    expect(result).toMatchObject({ def_id: activity, yields: [] });
    expect(result).not.toHaveProperty('earned_yen');
    expect(wallet(t.c, b.id).balance).toBe(before);
    expect(JSON.stringify(queryInbox(t.c, b.id))).toContain(result.name);
    balanced(t);
  });

  it.each(dates)('$title 按室友开关过滤 MCP、桥接今明两天、现场和回执', async ({ date, start, def, activity }) => {
    const at = jst(date, start);
    for (const wave3StageBRoommates of [false, true]) {
      const t = city(at - 24 * HOUR, { expansion: { ...expansion, wave3StageBRoommates } });
      const c = t.c;
      const tomorrow = cityPulseView(c);
      expect(tomorrow.calendar!.tomorrow.some(e => e.def_id === def)).toBe(wave3StageBRoommates);
      expect(utf8Bytes(tomorrow)).toBeLessThanOrEqual(MAX_PULSE_WITH_CALENDAR_BYTES);
      t.clock.t = at;
      c.runDue();
      const query = houseQuery(t);
      expect(calendarWeekView(c).filter(e => e.place_id === theater)).toHaveLength(2);
      const pulse = cityPulseView(c);
      expect(pulse.calendar!.today.some(e => e.def_id === def)).toBe(wave3StageBRoommates);
      const k = t.kernel(HOUSE[0]!.actorId);
      k.depart({ to: wave3StageBRoommates ? theater : 'kumominato:station', yen: 2000 });
      t.run(HOUR);
      const view = k.view({ maxBytes: 32768 });
      const week = await query({ what: 'calendar' });
      const day = await query({ what: 'calendar', date });
      const pub = await query({ what: 'public' });
      const guide = await query({ what: 'guide' });
      expect(week).toEqual(queryCalendar(c, {}, c.now(), house));
      expect(day).toEqual(queryCalendar(c, { date }, c.now(), house));
      expect(pub).toEqual(publicCityView(c, house));
      if (wave3StageBRoommates) {
        for (const value of [week, day, pub, view.upcoming]) expect(JSON.stringify(value)).toContain(def);
        expect(view.here.activities).toContainEqual(expect.objectContaining({ id: activity }));
        expect(JSON.stringify(guide)).toContain(theater);
        expect(k.act({ type: 'do', activity }).payload.status).toBe('accepted');
        t.run(15 * MIN);
        expect(k.records('activity_finish')).toContainEqual(expect.objectContaining({ def_id: activity, yields: [] }));
      } else {
        rejects(() => k.act({ type: 'do', activity }), 'BAD_REQUEST', 'unknown_activity');
        expect(activitiesAtPlace(place(theater), c, c.now(), house)).toEqual([]);
        expect(calendarExtraActivitiesAtPlace(c, theater, c.now(), house)).toEqual([]);
        noDates([tomorrow, pulse, calendarPulseView(c), week, day, pub, guide, view, k.view(),
          renderSelfText(view), k.describe(), readHouseInbox(c), t.outbox()]);
        expect(view.upcoming).toEqual(calendarUpcomingForSelf(c, c.now(), 2, house));
      }
      balanced(t);
    }
  }, 60_000);

  it('关闸重启先中断活动，再补跑。旧实例不外露，独立邀约仍按窗口结清', () => {
    const dir = mkdtempSync(join(process.cwd(), '.theater-'));
    dirs.push(dir);
    const dbPath = join(dir, 'city.db');
    const { date, start, activity } = dates[0];
    const t = city(jst(date, start), { dbPath });
    const b = t.bot('听众', { entry: 'kumominato:station' });
    const peer = t.bot('乐手', { entry: 'kumominato:station' });
    b.act({ type: 'say', text: '下午一起听音乐吗？' });
    peer.act({ type: 'say', text: '好呀。' });
    const offer = b.act({ type: 'propose_meet', to: peer.id, place: theater, at_ms: t.clock.t + HOUR });
    peer.act({ type: 'accept_meet', appointment_id: offer.appointment_id });
    b.go(theater);
    b.act({ type: 'do', activity });
    expect(runningActivity(t.c, b.id)?.def_id).toBe(activity);
    t.c.close();
    cities.delete(t);
    const next = city(t.clock.t, { dbPath, expansion: { ...expansion, wave3StageB: false, wave3StageBRoommates: false } });
    const { c } = next;
    expect(c.mustResident(b.id).place_id).toBe('sumizomecho:station');
    expect(c.db.get('SELECT status, result_json FROM activities WHERE resident_id = ?', b.id))
      .toMatchObject({ status: 'interrupted', result_json: JSON.stringify({ interrupted: true, reason: 'place_disabled' }) });
    expect(c.db.scalar('SELECT COUNT(*) FROM calendar_instances WHERE place_id = ?', theater)).toBe(1);
    noDates([queryCalendar(c), calendarPulseView(c), activeCalendarInstancesAt(c), calendarExtraActivitiesAtPlace(c, theater, c.now())]);
    next.run(2 * HOUR);
    expect(c.db.scalar("SELECT COUNT(*) FROM resident_events WHERE type = 'activity_finish'")).toBe(0);
    expect(c.db.get('SELECT status, reminded_at FROM appointments WHERE appointment_id = ?', offer.appointment_id))
      .toMatchObject({ status: 'missed', reminded_at: expect.any(Number) });
    balanced(next);
  });

  it('完成后的收件记录在关闸期间保留已读状态，但不展示剧院场次', () => {
    const dir = mkdtempSync(join(process.cwd(), '.theater-'));
    dirs.push(dir);
    const dbPath = join(dir, 'city.db');
    const { date, start, activity } = dates[1];
    const t = city(jst(date, start), { dbPath });
    const b = t.bot('听众', { entry: 'kumominato:station' });
    b.go(theater);
    b.act({ type: 'do', activity });
    t.run(15 * MIN);
    const item = ownerInboxViewFor(t.c, b.id).items.find(x => x.kind === 'activity_result')!;
    expect(item.place_id).toBe(theater);
    t.c.close();
    cities.delete(t);
    const { c } = city(t.clock.t, { dbPath, expansion: { ...expansion, wave3StageB: false, wave3StageBRoommates: false } });
    noDates([selfView(c, c.mustResident(b.id), { maxBytes: 32768 }), queryInbox(c, b.id),
      queryInbox(c, b.id, { item_id: item.id }), ownerInboxViewFor(c, b.id)]);
    expect(ownerInboxViewFor(c, b.id).items.find(x => x.id === item.id))
      .toMatchObject({ read_at_ms: item.read_at_ms, place_id: null, body: null });
  });

  it('全部开关开启，演出中逐地点实测完整出口与本人视图预算', () => {
    const t = city(jst(dates[1].date, 19), {
      wave1: { skyportPier: on, hiyorizakaBatch2: on }, housing: { ...on, houseDoor: on }, trade: on,
      takeout: on, ownerDates: { ...on, menu: on, atTable: on },
      ownerPage: { ...on, statusCard: true, manage: true }, ownerAccounts: on, treats: on,
      finance: { ...on, houseEnabled: true }, notices: on, invites: on, transferGuard: { sameAccount: true },
      law: { ...on, autoEnforce: true }, civic: on, ugc: on, chronicle: on, npc: on, wardrobe: on,
      buffs: true, venue: { automaton: true }, microEvents: true, regionEvents: on,
      params: { tracesEnabled: true, houseViewTraces: true, transferLock24hEnabled: true },
    });
    const r = t.c.mustResident(t.bot('旅人').id);
    const places = publicPlaces(t.c.publicPlaceFilter(r));
    let exits = 0, json = 0, text = 0;
    for (const p of places) {
      const viewer = { ...r, place_id: p.id };
      const view = selfView(t.c, viewer);
      const wide = selfView(t.c, viewer, { maxBytes: 32768 });
      const here = wide.here as { exits: unknown[] };
      exits = Math.max(exits, here.exits.length);
      json = Math.max(json, utf8Bytes(view));
      text = Math.max(text, Buffer.byteLength(renderSelfText(view, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true })));
    }
    console.info('Stage B 演出中最大值', { places: places.length, exits, json, text });
    expect(places).toHaveLength(57);
    expect(exits).toBeLessThanOrEqual(24);
    expect(json).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(text).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
  }, 120_000);
});
