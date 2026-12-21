import { describe, expect, it, vi } from 'vitest';
import { runningActivity } from '../../src/city/activities.js';
import { invalidateHome, watchHome } from '../../src/city/home-watch.js';
import { addPlain } from '../../src/city/ledger.js';
import { leaveCity } from '../../src/city/residents.js';
import { KISSA, MIN, makeCity } from './helpers.js';

describe('私宅提交后通知', () => {
  it('隔离住户和城市，提交后才通知，回滚与中途取消丢弃回调', () => {
    const { c } = makeCity();
    const other = makeCity().c;
    const dirty = vi.fn(() => c.db.inTx);
    const off = watchHome(c, 'a', dirty);
    try {
      expect(c.hasRealtimeWaiter('a')).toBe(false);
      c.commit(() => invalidateHome(c, 'b'));
      other.commit(() => invalidateHome(other, 'a'));
      expect(() => c.commit(() => {
        invalidateHome(c, 'a');
        throw new Error('rollback');
      })).toThrow('rollback');
      c.commit(() => {
        c.commit(() => invalidateHome(c, 'a'));
        expect(dirty).not.toHaveBeenCalled();
      });
      expect(dirty).toHaveBeenCalledTimes(1);
      expect(dirty).toHaveReturnedWith(false);
      const second = watchHome(c, 'a', dirty);
      c.commit(() => {
        invalidateHome(c, 'a');
        off();
      });
      expect(dirty).toHaveBeenCalledTimes(2);
      second();
      off();
      c.commit(() => invalidateHome(c, 'a'));
      expect(dirty).toHaveBeenCalledTimes(2);
    } finally {
      off();
      c.close();
      other.close();
    }
  });

  it('只看房不会阻止租约自然到期', () => {
    const t = makeCity();
    const bot = t.bot('晚安', { stay: false });
    const until = t.c.mustResident(bot.id).present_until;
    const dirty = vi.fn();
    const off = watchHome(t.c, bot.id, dirty);
    try {
      t.run(until - t.clock.t);
      expect(t.c.mustResident(bot.id).in_city).toBe(0);
      expect(dirty).toHaveBeenCalledTimes(1);
    } finally {
      off();
      t.c.close();
    }
  });

  it('入住、返程、到家、居家活动、陈设和出门只读取已提交状态', () => {
    const t = makeCity({
      housing: { enabled: true },
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
    });
    const { c } = t;
    const bot = t.bot('小窗', { entry: 'ryokogai:station' });
    const before = c.mustResident(bot.id);
    const seen: (string | null)[] = [];
    const off = watchHome(c, bot.id, () => {
      const r = c.mustResident(bot.id);
      seen.push(!r.in_city ? 'offline' : r.trip_id ? 'travel' : runningActivity(c, bot.id)?.def_id ?? r.place_id);
    });
    try {
      expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
      expect(c.mustResident(bot.id)).toEqual(before);
      const home = 'ryokogai:home:tomoshibi-201';
      bot.act({ type: 'move_in', home });
      const back = bot.act({ type: 'go_home' });
      expect(seen).toEqual(['ryokogai:station', 'travel']);
      t.run(back.trip.ends_at_ms - t.clock.t);
      bot.act({ type: 'do', activity: 'home:window' });
      t.run(10 * MIN);
      expect(seen.slice(2)).toEqual([home, 'home:window', home]);
      c.commit(() => addPlain(c, bot.id, 'cookie', 1, null, 'acquired'));
      bot.act({ type: 'place_item', item: 'cookie' });
      bot.act({ type: 'remove_item', slot: 1 });
      expect(seen.slice(5)).toEqual([home, home]);
      bot.go(KISSA);
      leaveCity(c, bot.id);
      expect(seen.slice(7)).toEqual(['travel', KISSA, 'offline']);
      expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
    } finally {
      off();
      c.close();
    }
  });
});
