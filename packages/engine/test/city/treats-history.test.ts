import { afterEach, expect, it } from 'vitest';
import { creditWalletMigration, performLeaveTreat, queryTreats, renderSelfText } from '../../src/city/index.js';
import { evaluateReconcile } from '../../src/city/reconcile.js';
import { registerCityTools } from '../../src/mcp/city.js';
import { KISSA, T0, type Bot, type CityTest } from './helpers.js';
import { human, ticketCity } from './ticket-city.js';

let t: CityTest;
function city(inbox = true, treats = true) {
  return t = ticketCity({
    at: T0, treats: { enabled: treats }, inbox: { enabled: inbox, houseLetters: false },
    finance: { enabled: true, houseEnabled: true }, params: { onboardingEnabled: false },
  });
}
afterEach(() => t?.c.close());

function atCafe(bot: Bot) {
  t.c.commit(() => t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', KISSA, bot.id));
  return bot;
}

function tools(id: string) {
  const identity = { id, name: id, scope: 'city' as const };
  let query!: (args?: object) => Promise<any>;
  let description = '';
  registerCityTools((name, config, handler) => {
    if (name === 'world_query') {
      description = config.description;
      query = async args => handler({ what: 'treats', ...args }, { signal: new AbortController().signal });
    }
  }, { city: t.c }, { identity, fixed: true, transport: 'memory' }, () => identity);
  return { query, description };
}

function notices(id: string) {
  return t.c.db.all("SELECT * FROM inbox_items WHERE resident_id=? AND ref_kind='treat'", id);
}

it.each([true, false])('keeps the guest anonymous on claim and replay, even offline (signed=%s)', async signed => {
  const { c, clock } = city();
  const a = atCafe(t.bot('留杯人')), b = atCafe(t.bot('匿名领取者'));
  const left = a.act({ type: 'leave_treat', sku: 'coffee', signed, note: '顺心如意' });
  c.commit(() => c.db.run('UPDATE residents SET in_city=0 WHERE resident_id=?', a.id));
  clock.t += 1000;
  b.act({ type: 'claim_treat' }, 'claim-once');
  expect(b.act({ type: 'claim_treat' }, 'claim-once')).toMatchObject({ replayed: true });
  const say = '你在喫茶「灯」留下的混合咖啡，已被一位客人领走。';
  const cup = { treat_id: left.treat_id, place_id: KISSA, sku: 'coffee', name: '混合咖啡', say };
  expect(a.events().filter(e => e.type === 'treat_taken').map(e => e.data)).toEqual([{ ...cup, claimed_at_ms: clock.t }]);
  expect(notices(a.id)).toMatchObject([{ kind: 'system_notice', ref_id: left.treat_id, summary: say, body_text: say,
    from_name: null, from_resident_id: null }]);
  const { query, description } = tools('901');
  expect(description).toContain('what="treats"');
  expect((await query({ what: 'guide', section: 'quickstart' })).text).toContain('what="treats"');
  const changes = c.db.scalar('SELECT total_changes()');
  expect(await query({ resident_id: b.id })).toEqual({ treats: [{ ...cup, place: '喫茶「灯」', price_yen: 450,
    status: 'taken', left_at_ms: T0, expires_at_ms: left.expires_at_ms, taken_at_ms: clock.t }] });
  expect(await tools('902').query({ giver_id: a.id })).toEqual({ treats: [] });
  expect(c.db.scalar('SELECT total_changes()')).toBe(changes);
  expect(c.mustResident(a.id).in_city).toBe(0);
  expect(renderSelfText(b.view())).toContain('待用饮品：0 杯（现在可领的杯数）');
  expect(evaluateReconcile(c).ok).toBe(true);
});

it('rolls back the claim and event together if the inbox write fails', () => {
  const { c } = city();
  const a = atCafe(human(t, '旅人')), b = atCafe(t.bot('客人'));
  a.act({ type: 'leave_treat', sku: 'coffee' });
  c.commit(() => c.db.run(`CREATE TEMP TRIGGER fail_notice BEFORE INSERT ON inbox_items
    WHEN NEW.ref_kind='treat' BEGIN SELECT RAISE(ABORT, 'notice failed'); END`));
  expect(() => b.act({ type: 'claim_treat' })).toThrow('notice failed');
  expect(a.events().some(e => e.type === 'treat_taken')).toBe(false);
  expect(queryTreats(c, c.mustResident(a.id)).treats).toMatchObject([{ status: 'waiting' }]);
  expect(evaluateReconcile(c).ok).toBe(true);
});

it('shows a pending refund until settlement and delivers a single notice to a human', () => {
  const { c, clock } = city();
  const a = atCafe(human(t, '常客'));
  const left = a.act({ type: 'leave_treat', sku: 'coffee' });
  const history = () => queryTreats(c, c.mustResident(a.id)).treats;
  expect(history()).toMatchObject([{ status: 'waiting', say: expect.stringContaining('等客人') }]);
  clock.t = left.expires_at_ms + 1;
  expect(history()).toMatchObject([{ status: 'waiting', say: expect.stringContaining('正在办理退款') }]);
  expect(notices(a.id)).toHaveLength(0);
  c.runDue();
  c.startSync();
  c.runDue();
  const events = a.events().filter(e => e.type === 'treat_refunded');
  expect(events).toHaveLength(1);
  expect(notices(a.id)).toMatchObject([{ kind: 'system_notice', ref_id: left.treat_id, summary: events[0]!.data.say }]);
  expect(history()).toMatchObject([{ status: 'refunded', refunded_at_ms: clock.t, say: events[0]!.data.say }]);
  expect(evaluateReconcile(c).ok).toBe(true);
});

it('limits history to the ten latest cups and still emits events with inbox disabled', async () => {
  const { clock } = city(false);
  const a = atCafe(t.bot('店客')), b = atCafe(t.bot('领杯人'));
  const ids = Array.from({ length: 11 }, () => {
    clock.t++;
    return a.act({ type: 'leave_treat', sku: 'coffee' }).treat_id;
  });
  b.act({ type: 'claim_treat' });
  expect(a.events().filter(e => e.type === 'treat_taken')).toHaveLength(1);
  expect(notices(a.id)).toHaveLength(0);
  expect((await tools('901').query()).treats.map((cup: any) => cup.treat_id)).toEqual(ids.slice(1).reverse());
});

it('keeps the new query behind the treats switch', async () => {
  city(true, false);
  t.bot('常客');
  const { query, description } = tools('901');
  expect(description).not.toContain('what="treats"');
  await expect(query()).rejects.toThrow();
});

it('sends neither a claim event nor a treat inbox item to a house giver', () => {
  const { c, clock } = city();
  const id = t.residentOf('nia');
  creditWalletMigration(c, { voucher_id: 'wallet-migration:treats:nia', actor_id: 'nia', amount_yen: 5000 });
  const giver = { ...c.mustResident(id), place_id: KISSA, trip_id: null };
  c.commit(() => performLeaveTreat(c, giver, { sku: 'coffee' }, clock.t, null));
  atCafe(t.bot('客人')).act({ type: 'claim_treat' });
  expect(c.db.scalar("SELECT count(*) FROM resident_events WHERE type='treat_taken' AND resident_id=?", id)).toBe(0);
  expect(notices(id)).toHaveLength(0);
  expect(evaluateReconcile(c).ok).toBe(true);
});
