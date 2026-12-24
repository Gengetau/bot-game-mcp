import { postCity } from './xmas-post-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { cityCommand } from '../../src/city/actions.js';
import { resetHomeBinding } from '../../src/city/home-consent.js';
import { finalizeResidentDeletion } from '../../src/city/owner-manage.js';
import { portalStatusView } from '../../src/city/portal.js';
import { renderSelfText } from '../../src/city/text-view.js';
import { publicCityView } from '../../src/city/views.js';
import { letters } from '../../src/city/xmas-post-letters.js';
import { envelopes, ownerPost } from '../../src/city/xmas-post.js';
import { cardKey, POST, postKey, postTree } from '../../src/city/xmas-post-state.js';
import { Bot, HOUSE, HOUR, MIN, rejects, type CityTest } from './helpers.js';

const day = Date.parse('2026-12-25T11:05:00+09:00');
const night = Date.parse('2026-12-26T00:35:00+09:00');
const plaza = POST.square;
const action = (op: string, more = {}) => ({ type: 'xmas_post', op, ...more });
const look = action('look');
const opts = (at = day, enabled = true, empty = false) => ({
  at, params: { npcEnabled: true, xmasPostEnabled: enabled, firstEntryGrantYen: empty ? 0 : 200000, calendarEnabled: false },
  ownerPage: { enabled: true, manage: true }, ownerAccounts: { enabled: true },
  expansion: { catalogedWards: true, wave3StageA: true, wave3StageB: true, wave3StageARoommates: false, wave3StageBRoommates: false },
  wave1: { skyportPier: { enabled: true } }, transit: { multimodal: true }, capabilityRegistry: { enabled: true },
  jobs: { enabled: true }, craft: { enabled: true }, calendar: { enabled: false }, house: [],
});
function move(t: CityTest, b: Bot, place: string) {
  t.c.db.run('UPDATE residents SET place_id=? WHERE resident_id=?', place, b.id);
}
function bind(t: CityTest, id: string, account = 'a') {
  const db = t.c.db;
  db.run("INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at) VALUES (?,?,?,'unused',?,?,?)",
    account, account, account, account, day, day);
  db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', account, account, day);
  db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES (?,?,'claimed',?)", account, id, day);
}
function start(t: CityTest, b: Bot) {
  move(t, b, plaza);
  const a = b.act(look);
  expect(a.offers).toHaveLength(3);
  expect(b.act(look).offers).toEqual(a.offers);
  return b.act(a.next[0]);
}
function finish(b: Bot, take: any, a = 0, d = 0) {
  const way = b.act(take.next[a]);
  b.go(way.next[0].to);
  const at = b.act(look);
  const read = b.act(at.next[0]);
  const back = b.act(read.next[d]);
  b.go(back.next[0].to);
  return b.act(action('light'));
}

describe('Christmas post', () => {
  it('checks the actual 2026 window and never reopens', () => {
    const t = postCity(opts(POST.open - 1));
    try {
      const b = t.bot('时钟');
      move(t, b, plaza);
      expect(b.view().here.xmas_notice).toContain('六点');
      expect(b.view().can).not.toContain('xmas_post');
      expect(() => b.act(look)).toThrow();
      t.clock.t++;
      expect(b.view().can).toContain('xmas_post');
      expect(start(t, b).state).toBe('taken');
      t.clock.t = POST.cutoff - MIN;
      const last = t.bot('末班');
      start(t, last);
      t.clock.t += 2 * MIN;
      const late = t.bot('晚了');
      expect(late.view().can).not.toContain('xmas_post');
      rejects(() => late.act(look), 'PRECONDITION_FAILED', 'xmas_closed');
      expect(last.act(action('choose', { choice: 'carry_b' })).state).toBe('carrying');
      for (const at of [POST.close, POST.close + MIN, Date.parse('2027-12-24T19:00:00+09:00')]) {
        t.clock.t = at;
        expect(last.view().can).not.toContain('xmas_post');
        expect(last.view().here?.xmas_tree).toBeUndefined();
        expect(publicCityView(t.c)).not.toHaveProperty('xmas_tree');
        expect(() => last.act(look)).toThrow();
      }
    } finally { t.c.close(); }
  });

  for (const at of [day, night]) {
    for (const [letter, l] of Object.entries(letters)) {
      it(`${letter}, all four branches at ${at === day ? 'work' : 'the station'}`, () => {
        const lamps = new Set<string>();
        const memories = new Set<string>();
        expect([l.start, l.opened, l.end, l.door, l.station, l.envelope, ...l.carry.flat(), ...l.reply.flat()]
          .every(line => line.length === 3 && line.every(Boolean))).toBe(true);
        for (let i = 0; i < 4; i++) {
          const t = postCity({ ...opts(at === day ? at : POST.cutoff - MIN), seed: letter + i });
          try {
            let b: Bot;
            let n = 0;
            do {
              b = t.bot('信使' + n++);
            } while (n < 28 && !envelopes(t.c, t.c.mustResident(b.id), 'zh').some(a => a.id === letter));
            move(t, b, plaza);
            const lang = ['zh','ja','en','zh'][i];
            const a = b.act(action('look', { lang }));
            const chosen = a.next.find((x: any) => x.letter === letter);
            const take = b.act(chosen);
            expect(take.text).toBe(l.start[i % 3]);
            t.clock.t = at;
            const way = b.act(take.next[i >> 1]);
            const dest = at === day ? take.letter.shop : take.letter.station;
            expect(way.next[0].to).toBe(dest);
            expect(way.options).toBeUndefined();
            b.go(dest);
            const delivery = b.act(action('deliver', { lang }));
            expect(delivery.text).toContain((at === day ? l.door : l.station)[i % 3]);
            const back = b.act(delivery.next[i % 2]);
            expect(back.next).toEqual([{ type: 'travel', to: plaza }]);
            b.go(plaza);
            const lit = b.act(action('light', { lang }));
            expect(lit.lamp.item).toBe('memento:station-stub');
            expect(lit.choices).toHaveLength(2);
            expect(lit.recap).toContain(l.end[i % 3]);
            expect(lit.next).toEqual([]);
            lamps.add(lit.lamp.color);
            memories.add(lit.lamp.memory);
            expect(b.act(action('deliver', { lang })).text).toBe(delivery.text);
            expect(b.act(action('light')).lamp.lit_at_ms).toBe(lit.lamp.lit_at_ms);
            expect(b.view().here.xmas_tree.count).toBe(1);
            expect(Buffer.byteLength(JSON.stringify(b.view()))).toBeLessThanOrEqual(4608);
          } finally { t.c.close(); }
        }
        expect(lamps.size).toBe(4);
        expect(memories.size).toBe(4);
      });
    }
  }
});

describe('Christmas post safeguards', () => {
  it('uses ordinary fares, keeps the door and station distinct and supports both registries', () => {
    const t = postCity({ ...opts(), capabilityRegistry: { enabled: false } });
    try {
      const b = t.bot('夜行');
      expect(b.view().can).toContain('xmas_post');
      expect(renderSelfText(b.view())).toContain('xmas_post');
      rejects(() => b.act(action('take', { letter: 'beat' })), 'PRECONDITION_FAILED', 'xmas_place');
      b.go(plaza);
      const offers = b.act(look);
      const take = b.act(offers.next[0]);
      rejects(() => b.act(offers.next[1]), 'PRECONDITION_FAILED', 'xmas_step');
      rejects(() => b.act(action('choose', { choice: 'other' })), 'BAD_REQUEST', 'xmas_input');
      const way = b.act(take.next[0]);
      expect(way.route.fare_yen).toBeGreaterThan(0);
      rejects(() => b.act(action('deliver')), 'PRECONDITION_FAILED', 'xmas_place');
      b.go(way.next[0].to);
      t.clock.t = POST.cutoff + MIN;
      rejects(() => b.act(action('deliver')), 'PRECONDITION_FAILED', 'xmas_place');
      expect(b.act(look).next[0].to).toBe(take.letter.station);
      b.go(take.letter.station);
      const delivery = b.act(action('deliver'));
      b.act(delivery.next[0]);
      rejects(() => b.act(action('light')), 'PRECONDITION_FAILED', 'xmas_place');
    } finally { t.c.close(); }
  });

  it('walks on an empty purse and never logs, publishes or replays a private card across bonds', () => {
    const t = postCity(opts(day, true, true));
    const { c } = t;
    try {
      const b = t.bot('散步', { id: '901' });
      const before = c.db.scalar('SELECT COUNT(*) FROM ledger_transactions');
      expect(b.act(look).route.fare_yen).toBe(0);
      b.go(plaza);
      const done = finish(b, start(t, b));
      expect(done.hint).toContain('绑定');
      expect(done.next).toEqual([]);
      const card = { ...action('card'), text: '月亮'.repeat(150) };
      rejects(() => b.act(card), 'PRECONDITION_FAILED', 'xmas_card');
      bind(t, '901');
      expect(b.act(look).next[0].op).toBe('card');
      for (const text of [' ', '系统\n文字', 'ＳＹＳＴＥＭ：test', '【市政公告】', '字'.repeat(301)]) {
        rejects(() => b.act(action('card', { text })), 'BAD_REQUEST', 'xmas_text');
      }
      const key = 'card-double';
      expect(b.act(card, key).card).toMatchObject({ untrusted: true, text: card.text });
      expect(b.act(card, key).replayed).toBe(true);
      expect(b.act(card).state).toBe('sent');
      rejects(() => b.act(action('card', { text: '替换' })), 'PRECONDITION_FAILED', 'xmas_step');
      expect(c.db.scalar('SELECT COUNT(*) FROM ledger_transactions')).toBe(before);
      expect(c.db.scalar("SELECT COUNT(*) FROM request_receipts WHERE response LIKE '%月亮月亮%'")).toBe(0);
      expect(c.db.scalar("SELECT COUNT(*) FROM owner_action_log WHERE action_type='xmas_post'")).toBe(0);
      expect(JSON.stringify([portalStatusView(c), publicCityView(c), b.events(), b.view()])).not.toContain(card.text);
      const access = { resident: c.mustResident(b.id), accountId: 'a', boundAtMs: day, expiresAtMs: POST.close };
      expect(ownerPost(c, access, 'ja').card?.text).toBe(card.text);
      expect(ownerPost(c, { ...access, accountId: 'b' }, 'en').card).toBeNull();
      resetHomeBinding(c, b.id);
      expect(b.act(card, key).card).toBeNull();
      expect(c.db.getMeta(cardKey(b.id))).toBeFalsy();
      c.db.run("UPDATE residents SET lifecycle_status='pending_deletion' WHERE resident_id=?", b.id);
      expect(finalizeResidentDeletion(c, b.id)).toBe(true);
      expect(c.db.getMeta(postKey(b.id))).toBeFalsy();
    } finally { c.close(); }
  });

  it('survives a cold start after each beat, including the disabled interval and the deadline', () => {
    expect(loadConfig(undefined, {}).city.xmasPost).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_XMAS_POST: '0' }).city.xmasPost).toBe(false);
    const dir = mkdtempSync(join(process.cwd(), '.post-'));
    let n = 0;
    const open = (enabled = true, at = day) => postCity({ ...opts(at, enabled), dbPath: join(dir, 'post.db'), seed: 'boot' + n++ });
    let t = open();
    try {
      const b = t.bot('归来', { id: '901' });
      bind(t, '901');
      move(t, b, plaza);
      const act = (a: any): any => cityCommand(t.c, b.id, 'cold-call-' + n++, a);
      const restart = (enabled = true, at = day) => { t.c.close(); t = open(enabled, at); };
      const take = act(look).next[0];
      restart();
      const choice = act(take).next[0];
      restart();
      const way = act(choice);
      restart();
      move(t, b, way.next[0].to);
      const opened = act(action('deliver'));
      restart();
      act(opened.next[0]);
      restart();
      move(t, b, plaza);
      act(action('light'));
      restart();
      expect(act(look).xmas_tree.count).toBe(1);
      act(action('card', { text: '星星' }));
      restart(false);
      expect(() => act(look)).toThrow();
      expect(postTree(t.c, day)).toEqual({});
      restart();
      expect(act(look).card.text).toBe('星星');
      restart(true, POST.close + HOUR);
      expect(ownerPost(t.c, { resident: t.c.mustResident(b.id), accountId: 'a', boundAtMs: day, expiresAtMs: POST.close + 2 * HOUR }, 'zh').card?.text).toBe('星星');
    } finally { t.c.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('counts distinct lamps only and never exposes names on the tree', () => {
    const t = postCity(opts());
    try {
      for (let i = 1; i <= 16; i++) {
        const b = t.bot('邮戳' + i);
        const taken = start(t, b);
        const way = b.act(taken.next[0]);
        move(t, b, way.next[0].to);
        const reply = b.act(action('deliver'));
        b.act(reply.next[0]);
        move(t, b, plaza);
        b.act(action('light'), 'duplicate');
        b.act(action('light'), 'duplicate');
        b.act(action('light'));
        const tree = b.view().here.xmas_tree;
        expect(tree).toMatchObject({ count: i, stage: [1,3,6,10,16].filter(x => x <= i).length, colors: { amber: i } });
        expect(portalStatusView(t.c)).toMatchObject({ xmas_tree: tree });
        expect(JSON.stringify(tree)).not.toContain('邮戳');
        expect(Buffer.byteLength(JSON.stringify(b.view()))).toBeLessThanOrEqual(4608);
      }
    } finally { t.c.close(); }
  });
});

it('accepts a roommate through a personal visit without an owner card', () => {
  const t = postCity({ ...opts(), house: HOUSE });
  try {
    const k = t.kernel('nia');
    k.depart({ yen: 20000, to: plaza });
    t.run(30 * MIN);
    const act = (a: Record<string, unknown>): any => k.act(a).payload;
    const take = act(act(look).next[0]);
    const way = act(take.next[0]);
    const go = (a: Record<string, unknown>) => t.run(act(a).trip.ends_at_ms - t.clock.t);
    go(way.next[0]);
    const delivery = act(action('deliver'));
    go(act(delivery.next[0]).next[0]);
    expect(act(action('light'))).toMatchObject({ state: 'lit', next: [] });
    expect(k.view().can).not.toContain('xmas_post');
  } finally { t.c.close(); }
});

it('gives two neighbors with the same letter independent choices and one lamp each', () => {
  const t = postCity(opts());
  try {
    const seen = new Map<string, Bot>();
    for (let i = 0; i < 4; i++) {
      const b = t.bot('同行' + i);
      move(t, b, plaza);
      for (const offer of b.act(look).offers) {
        const other = seen.get(offer.id);
        if (!other) { seen.set(offer.id, b); continue; }
        const take = action('take', { letter: offer.id });
        const first = finish(other, other.act(take));
        const second = finish(b, b.act(take), 1, 1);
        expect(first.lamp.memory).not.toBe(second.lamp.memory);
        expect(first.lamp.shape).not.toBe(second.lamp.shape);
        expect(second.xmas_tree.count).toBe(2);
        return;
      }
    }
    throw new Error('Four sets of three must intersect among ten letters');
  } finally { t.c.close(); }
});

it('tells a bot on the way to look again after arriving, not to use look for the next step', () => {
  const t = postCity(opts());
  try {
    const b = t.bot('路上的邮差');
    b.go('ryokogai:station');
    const [walk] = b.act(action('look')).next;
    const { trip } = b.act(walk);
    rejects(() => b.act(action('look')), 'PRECONDITION_FAILED', 'xmas_moving');
    t.run(trip.ends_at_ms - t.clock.t);
    expect(b.act(action('look')).offers).toHaveLength(3);
  } finally { t.c.close(); }
});

it('answers a wrong call with the one to make next', () => {
  const t = postCity(opts());
  try {
    const b = t.bot('没读说明的邮差');
    b.go('ryokogai:station');
    const example = (a: Record<string, unknown>) => {
      try { b.act(a); } catch (e) { return (e as { data: { example: unknown } }).data.example; }
      throw Error('The call went through.');
    };
    for (const a of [{ type: 'xmas_post' }, action('read' as 'look'), action('take'), action('deliver')]) expect(example(a)).toEqual(look);
    expect(example(action('take', { letter: 'beat' }))).toEqual({ type: 'travel', to: plaza });
  } finally { t.c.close(); }
});
