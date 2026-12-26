import { afterEach, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { renderSelfText, SELF_TEXT_MAX_BYTES, SELF_VIEW_MAX_BYTES } from '../../src/city/index.js';
import { evaluateReconcile } from '../../src/city/reconcile.js';
import { localToUtc } from '../../src/core/time.js';
import { MIN, HOUR, rejects, type Bot, type CityTest } from './helpers.js';
import { ticketCity } from './ticket-city.js';

const RIVERBANK = 'hiyorizaka:fukogawa-riverbank';
const ICE = 'fukogawa:ice-sculpture';
const on = { enabled: true };
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

let t: CityTest;
function city(at = jst('2026-12-27', 13, 0), iceSculpture = true) {
  return t = ticketCity({ at, capabilityRegistry: on, activities: on, iceSculpture, params: { onboardingEnabled: false } });
}
afterEach(() => t?.c.close());

function atRiver(name: string): Bot {
  const bot = t.bot(name);
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', RIVERBANK, bot.id));
  return bot;
}
const offered = (bot: Bot) => ((bot.view().here as any).activities ?? []).map((a: { id: string }) => a.id);
const standing = (bot: Bot) => (bot.view().here as any).ice_sculptures;

it('leaves a sculpture with the maker\'s name for a day, and freezes nothing alive', () => {
  city();
  const cirno = atRiver('冰妖精'), guest = atRiver('过路人');
  expect(offered(guest)).toContain(ICE);
  expect(renderSelfText(guest.view(), undefined, { capabilityRegistryEnabled: true })).toContain(`{"type":"do","activity":"${ICE}"}`);
  expect(standing(guest)).toBeUndefined();
  const before = t.balance(`acct:${cirno.id}`);
  expect(cirno.act({ type: 'do', activity: ICE })).toMatchObject({ status: 'accepted', name: '做冰雕', minutes: 20, paid_yen: 0 });
  expect(standing(guest)).toBeUndefined(); // still being carved
  t.run(20 * MIN);
  const done = cirno.events().find((e) => e.type === 'activity_finish')!;
  expect(done.data).toMatchObject({ def_id: ICE, yields: [] });
  expect(done.data.text).toContain('底座刻上你的名字');
  expect(t.balance(`acct:${cirno.id}`)).toBe(before);

  t.c.commit(() => t.c.db.run('UPDATE residents SET present_until=? WHERE resident_id=?', t.clock.t + 48 * HOUR, guest.id));
  expect(standing(guest)).toEqual({ by: ['冰妖精'], untrusted: true });
  const view = guest.view();
  expect(renderSelfText(view)).toContain('│ 还没化的冰雕，作者：冰妖精');
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
  expect(Buffer.byteLength(renderSelfText(view))).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);

  t.clock.t += 24 * HOUR;
  expect(standing(guest)).toBeUndefined();
  expect(evaluateReconcile(t.c).ok).toBe(true);
});

it('names each maker once, newest first, and never a banned one', () => {
  city();
  const a = atRiver('甲'), b = atRiver('乙');
  a.act({ type: 'do', activity: ICE });
  t.run(20 * MIN);
  for (const bot of [a, b]) bot.act({ type: 'do', activity: ICE });
  t.run(20 * MIN);
  expect(standing(a).by).toHaveLength(2);
  t.c.commit(() => t.c.db.run("UPDATE residents SET status='banned' WHERE resident_id=?", b.id));
  expect(standing(a)).toEqual({ by: ['甲'], untrusted: true });
});

it('is a winter activity: other seasons neither list it nor start it', () => {
  city(jst('2026-11-17', 15, 0));
  const bot = atRiver('等冬天的人');
  expect(offered(bot)).toEqual(['fukogawa:watch-river', 'fukogawa:stroll']);
  rejects(() => bot.act({ type: 'do', activity: ICE }), 'PRECONDITION_FAILED', 'activity_condition_not_met');
  expect(() => bot.act({ type: 'do', activity: ICE })).toThrow('「做冰雕」只有冬天能做。');
});

it('can be switched off', () => {
  city(undefined, false);
  const bot = atRiver('空手的人');
  expect(offered(bot)).toEqual(['fukogawa:watch-river', 'fukogawa:stroll']);
  rejects(() => bot.act({ type: 'do', activity: ICE }), 'PRECONDITION_FAILED', 'activity_not_available');
  expect(loadConfig(undefined, {}).city.iceSculpture).toBe(true);
  expect(loadConfig(undefined, { BOTGAME_CITY_ICE_SCULPTURE: '0' }).city.iceSculpture).toBe(false);
});
