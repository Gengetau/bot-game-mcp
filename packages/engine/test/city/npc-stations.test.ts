import { afterEach, describe, expect, it } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import { createCity, renderSelfText, SELF_VIEW_MAX_BYTES, type CityOptions } from '../../src/city/index.js';
import { ENTRY_PLACES, placeHasCapability, publicPlace, stationStampAtPlace } from '../../src/city/catalog.js';
import { BANK_TERMINALS } from '../../src/city/finance.js';
import { NPCS, NPC_TOPICS, deriveNpcState, npcPresenceAt, npcTopicFor, talkNpc } from '../../src/city/npcs.js';
import { onboardingView } from '../../src/city/onboarding.js';
import { RYOKOGAI_NPC_PACK } from '../../src/city/packs/npcs-ryokogai.js';
import type { NpcRole } from '../../src/city/packs/types.js';
import { regionRoll } from '../../src/city/region-events.js';
import { planRouteAt, routeTransitCheck } from '../../src/city/trips.js';
import { applyWeather } from '../../src/city/weather.js';
import { isRawToolResult, registerCityTools } from '../../src/mcp/city.js';
import { FakeClock } from '../helpers.js';
import { CityTest, MIN, rejects } from './helpers.js';

const noon = Date.parse('2026-12-12T12:00:00+09:00');
const on = { enabled: true };
const port = 'kumominato:station';
const stations = NPCS.filter(n => n.role_key === 'station_staff');
const additions = stations.filter(n => n.placeId !== 'ryokogai:station');
const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

// 直接构造开关，不继承运行测试的机器上的 BOTGAME_CITY_*。
function city(options: Partial<CityOptions> = {}, at = noon) {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('station'), fetchWeather: null,
    npc: on, onboarding: on, finance: on, capabilityRegistry: on,
    expansion: { wave3StageA: true, wave3StageARoommates: false, wave3StageB: false },
    ...options,
  });
  c.startSync();
  cleanups.push(() => c.close());
  return new CityTest(c, clock);
}

it('新增角色能处理每个白名单话题，非本行的问话有固定回答，不触发饮品或错误偏好', () => {
  const roles: NpcRole[] = [
    'baker', 'florist', 'sento_keeper', 'librarian', 'shrine_keeper', 'shopkeeper',
    'conbini_clerk', 'pier_staff', 'gallery_staff', 'exchange_clerk', 'dyer', 'usher',
  ];
  for (const role of roles) {
    for (const topic of NPC_TOPICS) {
      const reply = npcTopicFor(role, topic);
      if (['greet', 'weather', 'event'].includes(topic)) expect(reply.kind).toBe('common');
      else if (topic === 'book' && role === 'librarian') expect(reply).toEqual({ kind: 'specialty', favorite: 'paperback' });
      else expect(reply).toEqual({ kind: 'other', line: expect.stringMatching(/\S/) });
    }
    const spec = { ...additions[0], role_key: role };
    const weather = { rain: false, minuteOfDay: spec.breakAt };
    expect(deriveNpcState(spec, noon, weather, [{ key: 'evt:shop:main', npc_role_hints: [role] }], 0)).toBe('working');
    expect(deriveNpcState(spec, noon, weather, [{ key: 'evt:tea:main', npc_role_hints: ['barista'] }], 0)).toBe('break');
  }
  expect(npcTopicFor('barista', 'drink')).toEqual({ kind: 'specialty', favorite: 'coffee' });
});

it('一站一人；四个新增站务的固定池不重复，跨日班次覆盖本站首末班', () => {
  expect(new Set(NPCS.map(n => n.id)).size).toBe(NPCS.length);
  expect(stations.map(n => n.placeId).sort()).toEqual([
    'hiyorizaka:station', port, 'ryokogai:station', 'shinonome:station', 'sumizomecho:station',
  ]);
  const lines = new Set(RYOKOGAI_NPC_PACK.npcs.flatMap(n => Object.values(n.lines).flat()));
  for (const spec of additions) {
    expect(Object.keys(spec.lines)).toHaveLength(10);
    for (const [pool, texts] of Object.entries(spec.lines)) {
      expect(texts).toHaveLength(pool === 'farewell' ? 2 : 5);
      for (const line of texts) {
        expect(lines.has(line)).toBe(false);
        expect(line.trim()).toBeTruthy();
        expect([...line].length).toBeLessThanOrEqual(60);
        lines.add(line);
      }
    }
    const end = spec.placeId === 'sumizomecho:station' ? 15 : 20;
    const state = (minuteOfDay: number) => deriveNpcState(spec, noon, { rain: false, minuteOfDay }, [], 0);
    expect([state(299), state(300), state(spec.breakAt), state(end - 1), state(end), state(end + 20)])
      .toEqual(['prep', 'working', 'break', 'closing', 'walking_home', 'off']);
  }
});

it('指路实地核对：仅开放观光片区，逐处验证台词地名、公开性、步行或乘车时间与站内设施', () => {
  const { c } = city();
  const destinations: Record<string, [string, number][]> = {
    [port]: [['kumominato:southern-terrace', 4], ['kumominato:muginohi', 5], ['ryokogai:station', 10]],
    'hiyorizaka:station': [
      ['hiyorizaka:ekimae-plaza', 2], ['hiyorizaka:shotengai', 4], ['hiyorizaka:fukogawa-riverbank', 18],
      ['ryokogai:station', 13], [port, 19],
    ],
    'shinonome:station': [['shinonome:mirror-plaza', 4], ['shinonome:twin-towers-observatory', 6], ['ryokogai:station', 11]],
    'sumizomecho:station': [['sumizomecho:canal-pier', 5], [port, 11]],
  };
  const scope = c.publicPlaceFilter();
  for (const spec of additions) {
    const text = Object.values(spec.lines).flat().join('\n');
    const station = publicPlace(spec.placeId, scope)!;
    expect(station.type).toBe('station');
    expect(stationStampAtPlace(station.id, scope)).toBeDefined();
    expect(placeHasCapability(station, 'locker')).toBe(true);
    for (const [id, minutes] of destinations[station.id]!) {
      const dest = publicPlace(id, scope)!;
      expect(text).toContain(dest.name);
      const path = planRouteAt(c, station.id, id, noon)!;
      expect(path.minutes).toBe(minutes);
      expect(routeTransitCheck(c, path, noon).ok).toBe(true);
    }
  }
  expect(ENTRY_PLACES).toContain(port);
  expect(BANK_TERMINALS.has(port)).toBe(true);
  const guide = additions.find(n => n.placeId === port)!.lines;
  for (const pool of [guide.welcome, guide.route]) {
    for (const hint of ['办手机号', '盖站章', '储物柜', '晴空金库', '启动金', '云港南口露台步道']) {
      expect(pool.join('')).toContain(hint);
    }
  }
});

for (const enabled of [false, true]) describe('能力注册表 ' + enabled, () => {
  it('首次进城和本人视图都能照抄搭话，手续不变', async () => {
    const { c } = city({ capabilityRegistry: { enabled }, expansion: { wave3StageA: false } });
    const identity = { id: '旅人', name: '旅人' };
    const calls = new Map<string, (args: Record<string, unknown>) => unknown>();
    registerCityTools((name, _, handler) => {
      calls.set(name, args => handler(args, { signal: new AbortController().signal }));
    }, { city: c }, { identity, fixed: true, transport: 'memory' }, () => identity, { dedicated: true });
    for (const name of ['enter_world', 'world_view']) {
      const result = await calls.get(name)!({ format: 'both' });
      if (!isRawToolResult(result)) throw new Error('缺少文字和 JSON 视图');
      const [json, text] = result.content.map(part => part.text);
      expect(Buffer.byteLength(json)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1536);
      const view = JSON.parse(json);
      const npc = view.here.npcs[0];
      expect(text).toContain('NPC：云港站务员');
      expect(text).toContain(npc.line);
      expect(text.split(JSON.stringify(npc.act))).toHaveLength(2);
      expect(npc.act).toEqual({ type: 'talk_npc', npc_id: npc.id, topic: 'greet' });
      expect(await calls.get('world_act')!({ action: npc.act })).toMatchObject({ status: 'completed', npc_id: npc.id });
      expect(onboardingView(c, c.mustResident(view.me.id))).toMatchObject({ done: 1 });
    }
  });

  it('五站和棱光街店内均给出有效动作，三轮后保留在场信息并隐藏动作', () => {
    const t = city({ capabilityRegistry: { enabled } });
    for (const spec of [...stations, ...RYOKOGAI_NPC_PACK.npcs.filter(n => n.role_key !== 'station_staff')]) {
      const b = t.bot(spec.name + '的客人');
      t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', spec.placeId, b.id);
      const view = b.view();
      const npc = view.here.npcs.find((n: { id: string }) => n.id === spec.id);
      const body = renderSelfText(view, 1536, { capabilityRegistryEnabled: enabled });
      expect(body).toContain(npc.line);
      expect(body).toContain(JSON.stringify(npc.act));
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(1536);
      expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(view.can).toContain('talk_npc');
      for (let i = 0; i < 3; i++) expect(b.act(npc.act).npc_id).toBe(spec.id);
      const rest = b.view();
      expect(rest.here.npcs[0].act).toBeUndefined();
      expect(rest.can).not.toContain('talk_npc');
      expect(renderSelfText(rest)).not.toContain('"type":"talk_npc"');
    }
  });

  it('店员下班途经车站，同场示例会跳过冷却中的人', () => {
    const t = city({ capabilityRegistry: { enabled } }, noon + (9 * 60 + 5) * MIN);
    const b = t.bot('晚归', { entry: 'ryokogai:station' });
    const view = b.view();
    expect(view.here.npcs.length).toBeGreaterThan(1);
    const first = view.here.npcs.find((n: { act?: unknown }) => n.act);
    for (let i = 0; i < 3; i++) b.act(first.act);
    const secondView = b.view();
    const second = secondView.here.npcs.find((n: { act?: unknown }) => n.act);
    expect(second.id).not.toBe(first.id);
    expect(renderSelfText(secondView)).toContain(JSON.stringify(second.act));
    expect(b.act(second.act).npc_id).toBe(second.id);
  });

  it('目录已登记但未开放时，残留地点和直接指定编号均不能绕过片区开关', () => {
    const t = city({ capabilityRegistry: { enabled }, expansion: { catalogedWards: true, wave3StageA: false } });
    const b = t.bot('等车');
    const open = city();
    for (const n of additions.filter(n => n.placeId.startsWith('shinonome:') || n.placeId.startsWith('sumizomecho:'))) {
      t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', n.placeId, b.id);
      expect(npcPresenceAt(t.c, n.placeId)).toEqual([]);
      rejects(() => b.act({ type: 'talk_npc', npc_id: n.id }), 'PRECONDITION_FAILED', 'npc_not_here');
      const house = { ...t.c.mustResident(b.id), origin: 'house' as const };
      expect(npcPresenceAt(open.c, n.placeId, noon, house)).toEqual([]);
      rejects(() => talkNpc(open.c, house, { npcId: n.id, topic: 'greet' }), 'PRECONDITION_FAILED', 'npc_not_here');
    }
  });
});

it('按本站天气和本区真实活动选池，不适用的话题不记偏好', () => {
  const day = '2026-12-20';
  const weatherSeed = Array.from({ length: 100 }, (_, i) => 'npc-' + i).find(s => regionRoll(s, 'hiyori-tasting', day) < 0.75)!;
  const t = city({ params: { regionEventsEnabled: true, weatherSeed, weatherSource: 'legacy_open_meteo' } },
    Date.parse(day + 'T16:59:00+09:00'));
  const b = t.bot('等雨停');
  const at = t.c.now();
  t.c.commit(() => applyWeather(t.c, [
    { area: 'kumominato', observed_at_ms: at, code: 61, temp_c: 14, precip_mm: 2, hourly: [] },
    { area: 'ryokogai', observed_at_ms: at, code: 0, temp_c: 14, precip_mm: 0, hourly: [] },
  ], at));
  const spec = stations.find(n => n.placeId === port)!;
  const act = { type: 'talk_npc', npc_id: spec.id, topic: 'weather' };
  expect(spec.lines.weather).toContain(b.act(act).line);
  const other = t.bot('书客');
  const book = { ...act, topic: 'book' };
  expect(other.act(book).line).toContain('挑书');
  expect(other.act(book).line).toContain('挑书');
  expect(t.c.db.get('SELECT fav_item_id FROM npc_memory_slots WHERE resident_id=?', other.id)).toEqual({ fav_item_id: null });
  const h = stations.find(n => n.placeId === 'hiyorizaka:station')!;
  t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', h.placeId, b.id);
  const event = { ...act, npc_id: h.id, topic: 'event' };
  expect(b.act(event).line).toContain('还没听到');
  t.run(2 * MIN);
  expect(h.lines.event).toContain(b.act(event).line);
});
