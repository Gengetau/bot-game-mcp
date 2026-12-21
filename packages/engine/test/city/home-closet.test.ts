import { describe, expect, it, onTestFinished } from 'vitest';
import { apparelWindowForPlace } from '../../src/city/apparel-catalog.js';
import { applyHomeLook, homeCloset, validateSharedLooks } from '../../src/city/home-closet.js';
import { wearingName } from '../../src/city/wardrobe.js';
import { KISSA, makeCity, rejects } from './helpers.js';

const regular = apparelWindowForPlace('ryokogai:suzuran-closet');
const a = regular[0]!;
const b = regular[1]!;
const hidden = apparelWindowForPlace('kumominato:velours-intime')[0]!;
const shared = [a.sku, b.sku];
const home = 'ryokogai:home:tomoshibi-201';

function fixture() {
  const t = makeCity({
    params: { wardrobeEnabled: true, capabilityRegistryEnabled: true },
    housing: { enabled: true }, activities: { enabled: true },
  });
  const { c } = t;
  onTestFinished(() => c.close());
  const bot = t.bot('小花', { entry: 'ryokogai:station' });
  bot.act({ type: 'move_in', home });
  const returnHome = () => t.run(bot.act({ type: 'go_home' }).trip.ends_at_ms - t.clock.t);
  returnHome();
  c.commit(() => {
    for (const sku of [...shared, hidden.sku]) {
      c.db.run('INSERT INTO resident_wardrobe(resident_id,outfit_sku,acquired_at) VALUES (?,?,?)', bot.id, sku, c.now());
    }
  });
  const who = () => c.mustResident(bot.id);
  const view = (skus = shared) => homeCloset(c, who(), 'bond', 'room', skus, 1);
  const draft = (request_id = 'confirm-1') => ({ request_id, guard: view().guard, scope: 'room', sku: a.sku });
  const apply = (input: Record<string, unknown>, skus = shared, revision = 1, bond = 'bond') =>
    c.commit(() => applyHomeLook(c, who(), bond, 'room', skus, revision, input));
  return { t, c, bot, returnHome, who, view, draft, apply };
}

describe('主人代换公开款', () => {
  it('只允许明确授权且已持有的公开款，失效授权再过滤，空数组可全部撤销', () => {
    const { c, who, view, draft, apply } = fixture();
    const validate = (raw: unknown) => validateSharedLooks(c, who(), raw);
    expect(validate([])).toEqual([]);
    expect(validate(shared)).toEqual(shared);
    for (const invalid of [null, [null], Array(25).fill(a.sku)]) rejects(() => validate(invalid), 'BAD_REQUEST');
    for (const sku of [a.sku, hidden.sku, regular[2]!.sku, 'unknown']) {
      rejects(() => validate([a.sku, sku]), 'CONFLICT', 'not_available');
    }
    expect(view([hidden.sku, a.sku, regular[2]!.sku]).looks).toEqual([{ name: a.name, sku: a.sku }]);
    for (const sku of [hidden.sku, regular[2]!.sku, 'unknown', b.sku]) {
      const err = rejects(() => apply({ ...draft(), guard: view([a.sku]).guard, sku }, [a.sku]), 'CONFLICT', 'not_available');
      expect(JSON.stringify(err.toJSON())).not.toContain(sku);
    }
    rejects(() => apply({ ...draft(), sku: null }), 'BAD_REQUEST');
    rejects(() => apply({ ...draft(), resident_id: who().resident_id }), 'BAD_REQUEST');
    expect(wearingName(c, who(), true)).toBeUndefined();
  });

  it('默认穿着与不可见款只呈现同一份投影，确认后与城市同步且不续租', () => {
    const { c, who, bot, view, draft, apply } = fixture();
    const initial = view();
    bot.act({ type: 'wear_outfit', outfit_sku: hidden.sku });
    expect(view()).toEqual(initial);
    const before = who();
    const body = draft();
    expect(apply(body)).toEqual({ applied: true, replayed: false });
    expect(wearingName(c, who())).toBe(a.name);
    expect(who()).toEqual(before);
    const meta = c.db.getMeta('owner-home:outfit:v1:' + bot.id)!;
    expect(meta).not.toContain(a.sku);
    expect(meta).not.toContain(body.request_id);
    expect(meta).not.toContain(hidden.sku);
  });

  it('出门、折返、活动中与暂停后不允许套用旧试穿', () => {
    const { t, c, bot, apply, draft, returnHome } = fixture();
    const old = draft();
    const trip = bot.act({ type: 'travel', to: KISSA });
    rejects(() => apply(draft()), 'CONFLICT', 'not_available');
    t.run(trip.trip.ends_at_ms - t.clock.t);
    rejects(() => apply(draft()), 'CONFLICT', 'not_available');
    returnHome();
    rejects(() => apply(old), 'CONFLICT', 'not_available');
    bot.act({ type: 'do', activity: 'home:rest' });
    rejects(() => apply(draft()), 'CONFLICT', 'not_available');
    t.run(30 * 60_000);
    c.commit(() => c.db.run('UPDATE residents SET owner_paused_at=? WHERE resident_id=?', c.now(), bot.id));
    rejects(() => apply(draft()), 'CONFLICT', 'not_available');
  });

  it('授权版本、绑定、住房和公开穿着变化都使之前的试穿失效', () => {
    const { apply, draft, bot, c } = fixture();
    const old = draft();
    rejects(() => apply(old, []), 'CONFLICT', 'not_available');
    rejects(() => apply(old, shared, 2), 'CONFLICT', 'not_available');
    rejects(() => apply(old, shared, 1, 'rebound'), 'CONFLICT', 'not_available');
    rejects(() => apply({ ...old, scope: 'other' }), 'CONFLICT', 'scope_changed');
    bot.act({ type: 'wear_outfit', outfit_sku: b.sku });
    rejects(() => apply(old), 'CONFLICT', 'not_available');
    const another = draft();
    c.commit(() => c.db.run('DELETE FROM resident_wardrobe WHERE resident_id=? AND outfit_sku=?', bot.id, a.sku));
    rejects(() => apply(another), 'CONFLICT', 'not_available');
  });

  it('拒绝开放访问中的住户，租约到期但离场作业还未执行时也拒绝', () => {
    const { c, bot, apply, draft, who, t } = fixture();
    const body = draft();
    c.commit(() => c.db.run(
      `INSERT INTO visits(visit_id,actor_id,resident_id,state,protocol,city_catalog_version,mappings_version,
                          carry_yen,carry_items_json,plan_json,return_by_ms,prepared_at)
       VALUES ('test-visit','nia',?,'active','test','test',1,0,'[]','{}',?,?)`,
      bot.id, c.now() + 60_000, c.now(),
    ));
    rejects(() => apply(body), 'CONFLICT', 'not_available');
    c.commit(() => c.db.run("UPDATE visits SET state='closed' WHERE visit_id='test-visit'"));
    t.clock.t = who().present_until;
    expect(who().in_city).toBe(1);
    rejects(() => apply(body), 'CONFLICT', 'not_available');
    expect(wearingName(c, who())).toBeUndefined();
  });

  it('失败回滚，重试不覆盖新穿着，同号异内容拒绝，滚出最近 16 笔仍拦截旧凭据', () => {
    const { c, bot, apply, draft, who } = fixture();
    const body = draft();
    expect(() => c.commit(() => {
      apply(body);
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(wearingName(c, who())).toBeUndefined();
    expect(apply(body).replayed).toBe(false);
    bot.act({ type: 'wear_outfit', outfit_sku: b.sku });
    expect(apply(body).replayed).toBe(true);
    expect(wearingName(c, who())).toBe(b.name);
    rejects(() => apply({ ...body, sku: b.sku }), 'CONFLICT', 'request_conflict');
    for (let i = 0; i < 16; i++) apply(draft('fresh-look-' + i));
    expect(JSON.parse(c.db.getMeta('owner-home:outfit:v1:' + bot.id)!)).toHaveLength(16);
    bot.act({ type: 'wear_outfit', outfit_sku: null });
    rejects(() => apply(body), 'CONFLICT', 'not_available');
  });
});
