import { it, expect } from 'vitest';
import { viewFixture, digest } from '../../scripts/view-bench.js';
import { withViewCache } from '../../src/city/view-cache.js';
import { weatherOf } from '../../src/city/weather.js';
import { readCalendarDaySpecs } from '../../src/city/calendar.js';

// SHA-256 over the raw JSON.stringify bytes on engine 45d094a, fixed clock and seed.
const baseline = {
  selfView: '6954f115a07679959d27896dcac6a37dc4543e9648cfd2511870b40dea87adf0',
  publicCityView: 'f4c12984c3d1daca06e4e1e2a9ce3a7c221e306d5e2170169a09e58576fb1009',
  sceneView: '74fdeb1779803178555f7a0a4ed9c13eb3df5cc69a3cff19142968b8fd37522d',
  evaluateViewCapabilities: '1c9ec707b3a3817909cb1c1d143d841d957b0552fc2a9e11d1cde5cbdfe5abab',
};

it('keeps fixed view bytes identical to the uncached engine', () => {
  const { c, views } = viewFixture();
  try {
    for (const [key, read] of Object.entries(views)) {
      let view = read();
      if (key === 'selfView') {
        const { in_city, ...rest } = view as Record<string, unknown>; // added after the baseline
        expect(in_city).toBe(true);
        view = rest;
      }
      expect(digest(view), key).toBe(baseline[key as keyof typeof baseline]);
    }
  } finally { c.close(); }
});

it('shares reads only within a synchronous projection and separates audiences', () => {
  const { c, r } = viewFixture();
  try {
    const day = () => readCalendarDaySpecs(c, c.today(), r);
    const sky = () => weatherOf(c, 'ryokogai');
    const old = withViewCache(c, () => {
      expect(day()).toBe(day());
      expect(day()).not.toBe(readCalendarDaySpecs(c, c.today(), { origin: 'house' }));
      expect(sky()).toBe(sky());
      return sky();
    });
    expect(sky()).not.toBe(old);
    const original = day();
    expect(() => withViewCache(c, () => { day(); throw Error('abort'); })).toThrow('abort');
    c.commit(() => c.db.run("UPDATE calendar_instances SET title='试演' WHERE business_date=?", c.today()));
    expect(withViewCache(c, day)).not.toEqual(original);
  } finally { c.close(); }
});
