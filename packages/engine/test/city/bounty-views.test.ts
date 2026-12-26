import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { bountiesView, renderSelfText } from '../../src/city/index.js';
import { selfView } from '../../src/city/views.js';
import { registerCityTools } from '../../src/mcp/city.js';
import { HOUR, T0, type Bot, type CityTest } from './helpers.js';
import { human, ticketCity } from './ticket-city.js';

let t: CityTest;
let dir = '';
function city(dbPath?: string) {
  return t = ticketCity({
    at: T0, finance: { enabled: true, houseEnabled: false, creditEnabled: true } as any,
    params: { onboardingEnabled: false }, ...(dbPath ? { dbPath } : {}),
  });
}
afterEach(() => {
  t?.c.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

const seenBy = () => bountiesView(t.c).bounties[0]?.seen_by;
function post(bot: Bot) {
  // Old enough for the new-resident lock.
  t.c.commit(() => t.c.db.run('UPDATE residents SET created_at=? WHERE resident_id=?', t.clock.t - 48 * HOUR, bot.id));
  return bot.act({ type: 'escrow_post', title: '决斗挑战', reward_yen: 100, ttl_hours: 24 }).bounty;
}

const loginOf = (bot: Bot) => t.c.db.get<{ subject: string }>('SELECT subject FROM principals WHERE principal_id=?', bot.principalId)!.subject;

function query(id: string) {
  const identity = { id, name: id, scope: 'city' as const };
  let run!: (args: object) => Promise<any>;
  registerCityTools((name, _config, handler) => {
    if (name === 'world_query') run = async (args) => handler(args, { signal: new AbortController().signal });
  }, { city: t.c }, { identity, fixed: true, transport: 'memory' }, () => identity);
  return run({ what: 'bounties' });
}

it('counts each resident once, never the poster or a stranger, and says a number only', async () => {
  city();
  const poster = t.bot('挑战者'), a = t.bot('路人甲'), web = human(t, '网页旅人');
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=?', 'ryokogai:station'));
  expect(post(poster)).toMatchObject({ seen_by: 0 });
  poster.view();
  expect(seenBy()).toBe(0);
  a.view(); a.view();
  expect(seenBy()).toBe(1);
  web.view();
  expect(seenBy()).toBe(2);
  await query('nobody-we-know');
  expect(seenBy()).toBe(2);

  const shown = poster.view();
  expect((shown.here as any).bounties[0]).toMatchObject({ seen_by: 2 });
  expect(JSON.stringify((shown.here as any).bounties)).not.toContain(a.id);
  expect(renderSelfText(shown)).toContain('（挑战者，2 人看过）');
});

it('counts a look through world_query too', async () => {
  city();
  const poster = t.bot('挑战者'), reader = t.bot('查询的人');
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', 'hiyorizaka:park', reader.id));
  post(poster);
  expect(seenBy()).toBe(0);
  await query(loginOf(reader));
  expect(seenBy()).toBe(1);
});

it('points a resident without room for bounties to the board, and counts them once they have read it', async () => {
  city();
  const poster = t.bot('挑战者'), full = t.bot('口袋很满的人');
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=?', 'ryokogai:station'));
  post(poster);
  const maxBytes = 2_200;
  const view = selfView(t.c, t.c.mustResident(full.id), { maxBytes });
  expect(view.here).not.toHaveProperty('bounties');
  expect(view.here).toMatchObject({ bounties_hint: 'world_query what="bounties"' });
  expect(renderSelfText(view)).toContain('这里贴着悬赏，内容看 world_query what="bounties"');
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(maxBytes);
  expect(seenBy()).toBe(0);
  await query(loginOf(full));
  expect(seenBy()).toBe(1);
});

it('writes nothing while looking, then keeps the count across a restart', () => {
  dir = mkdtempSync(join(tmpdir(), 'bounty-views-'));
  const dbPath = join(dir, 'city.db');
  city(dbPath);
  const poster = t.bot('挑战者'), a = t.bot('路人甲');
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=?', 'ryokogai:station'));
  post(poster);
  const changes = t.c.db.scalar('SELECT total_changes()');
  a.view();
  expect(t.c.db.scalar('SELECT total_changes()')).toBe(changes);
  t.c.tick();
  expect(t.c.db.scalar("SELECT COUNT(*) FROM meta WHERE key LIKE 'bounty-views:%'")).toBe(1);
  t.c.close();
  city(dbPath);
  expect(seenBy()).toBe(1);
});

it('tells the poster the final number when it expires or is taken down, then forgets it', () => {
  city();
  const poster = t.bot('挑战者'), a = t.bot('路人甲');
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=?', 'ryokogai:station'));
  post(poster);
  a.view();
  t.c.tick();
  t.run(24 * HOUR);
  expect(poster.events().find((e) => e.type === 'escrow_expired')?.data).toMatchObject({ refunded_yen: 100, seen_by: 1 });
  const second = post(poster);
  expect(poster.act({ type: 'escrow_cancel', bounty_id: second.bounty_id })).toMatchObject({ refunded_yen: 100, seen_by: 0 });
  expect(t.c.db.scalar("SELECT COUNT(*) FROM meta WHERE key LIKE 'bounty-views:%'")).toBe(0);
});
