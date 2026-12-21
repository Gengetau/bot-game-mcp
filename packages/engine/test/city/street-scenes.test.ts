import { describe, expect, it } from 'vitest';
import {
  ALL_PLACES,
  ALL_PLACE_ATMOSPHERES,
  MAX_PLACE_ATMOSPHERE_CHARS,
  MAX_SELF_VIEW_BYTES,
  SELF_TEXT_MAX_BYTES,
  pickStreetScene,
  projectPlaceAtmosphere,
  renderSelfText,
  resolveCityParams,
  sceneView,
  streetPeriod,
  validateCatalog,
} from '../../src/city/index.js';
import { STREET_PERIODS, STREET_SCENES } from '../../src/city/street-scenes.js';
import { KISSA, MIN, T0, makeCity } from './helpers.js';

const station = 'ryokogai:station';
const params = { ...resolveCityParams(), weatherSource: 'legacy_open_meteo', regionEventsEnabled: false };
const clear = { date: '2026-11-17', hour: 10, weather: 'clear', breezy: false, eventToday: false } as const;

describe('活城 S1 · 街景', () => {
  it('只覆盖公开地点，每段三句均可选到，晴雨及活动组合无重句、无换行且不超过 60 字', () => {
    expect(validateCatalog()).toEqual([]);
    const ids = ALL_PLACES.filter((p) => !p.hidden).map((p) => p.id);
    expect(ids).toHaveLength(57);
    expect(Object.keys(STREET_SCENES).sort()).toEqual(ids.sort());
    for (const p of ALL_PLACES.filter((p) => p.hidden)) expect(pickStreetScene(p.id, clear)).toBeUndefined();
    const seen = new Set(ALL_PLACE_ATMOSPHERES.flatMap((p) => p.scenes.map((s) => s.text)));
    const hours = [5, 7, 9, 11, 14, 16, 19, 22];
    expect(hours.map(streetPeriod)).toEqual(STREET_PERIODS);
    expect(streetPeriod(0)).toBe('late');
    for (const [id, pool] of Object.entries(STREET_SCENES)) {
      const skies = [...pool.rain, ...pool.clear];
      const lines = STREET_PERIODS.flatMap((s) => pool[s]);
      for (const text of [...lines, ...skies, pool.event]) {
        expect(text).toMatch(/^[^\r\n]+。$/);
        expect(seen.has(text), text).toBe(false);
        seen.add(text);
      }
      for (const line of lines) {
        for (const sky of skies) {
          expect([...(line + sky + pool.event)].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);
        }
      }
      for (const [i, hour] of hours.entries()) {
        const slot = pool[STREET_PERIODS[i]];
        const picks = [1, 2, 3].map((n) => pickStreetScene(id, { ...clear, hour, date: `2026-11-0${n}` }));
        expect(new Set(picks).size).toBe(3);
        for (const line of slot) expect(picks.some((s) => s?.startsWith(line))).toBe(true);
        const next = hours[i + 1] ?? 24;
        expect(pickStreetScene(id, { ...clear, hour })).toBe(pickStreetScene(id, { ...clear, hour: next - 1 }));
        const rain = pickStreetScene(id, { ...clear, hour, weather: 'rain', eventToday: true });
        expect(pool.rain.some((r) => rain?.endsWith(r + pool.event))).toBe(true);
      }
    }
  });

  it('默认开，独立于活动；同场同句，名单、NPC 和动作仍以原投影为准，反复读取不写库', () => {
    expect(params.streetScenesEnabled).toBe(true);
    const t = makeCity({ at: T0, params: { ...params, npcEnabled: true, activitiesEnabled: false } });
    const a = t.bot('读者', { entry: station });
    const first = a.view();
    expect(first.here.people).toEqual([]);
    expect(first.here.npcs).toMatchObject([{ name: '棱光街站务员' }]);
    const text = renderSelfText(first);
    expect(text).toContain('眼下没有可以搭话的其他住户。\n现场：' + first.here.ambiance);
    expect(text).toContain('NPC：棱光街站务员');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(MAX_SELF_VIEW_BYTES);
    const b = t.bot('旅客', { entry: station });
    const changes = () => t.c.db.scalar('SELECT total_changes()');
    const before = changes();
    const next = a.view();
    expect(next.here.people).toMatchObject([{ name: '旅客', untrusted: true }]);
    expect(next.here.ambiance).toBe(first.here.ambiance);
    expect(b.view().here.ambiance).toBe(first.here.ambiance);
    expect(renderSelfText(next)).not.toContain(first.here.alone);
    expect(changes()).toBe(before);
    t.c.close();
  });

  it('当日按地点取日历，不等到开场才切换；世界时区跨段更新', () => {
    const t = makeCity({ at: T0 + 24 * 60 * MIN, params: { ...params, calendarEnabled: true } }); // 周三，爵士夜
    const a = t.bot('听众', { entry: station });
    const viewer = t.c.mustResident(a.id);
    const at = (place: string, min: number) => sceneView(t.c, place, viewer, t.clock.t + min * MIN).ambiance;
    const morning = at(KISSA, 0);
    expect(morning).toContain(STREET_SCENES[KISSA].event);
    expect(at(KISSA, 59)).toBe(morning);
    expect(at(KISSA, 60)).not.toBe(morning);
    expect(at(KISSA, -1440)).not.toContain(STREET_SCENES[KISSA].event);
    expect(at(station, 0)).not.toContain(STREET_SCENES[station].event);
    t.c.close();
  });

  it.each([true, false])('关闭街景恢复旧提示和现场，活动开关为 %s', (activitiesEnabled) => {
    const make = (streetScenesEnabled: boolean) => makeCity({
      at: T0, params: { ...params, streetScenesEnabled, capabilityRegistryEnabled: true, activitiesEnabled },
    });
    const off = make(false);
    const on = make(true);
    const old = off.bot('过客', { entry: station }).view();
    const fresh = on.bot('过客', { entry: station }).view();
    const p = ALL_PLACES.find((place) => place.id === station)!;
    expect(old.here.ambiance).toBe(projectPlaceAtmosphere(off.c, p, T0));
    expect(old.here).not.toHaveProperty('alone');
    expect(renderSelfText(old)).toContain('此刻这里没有其他人。');
    expect(fresh.here.ambiance).toBeTypeOf('string');
    expect(fresh.here.people).toEqual(old.here.people);
    expect(fresh.can).toEqual(old.can);
    expect(fresh.options).toEqual(old.options);
    on.c.close();
    off.c.close();
  });
});
