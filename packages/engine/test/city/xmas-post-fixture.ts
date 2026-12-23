/** Isolate the rehearsal and tests from the host's city switches, network and wall clock. */
import { createCity, type CityOptions } from '../../src/city/index.js';
import { SeededRng } from '../../src/core/rng.js';
import { FakeClock } from '../helpers.js';
import { CityTest } from './helpers.js';

export function postCity({ at, seed, ...opts }: Partial<CityOptions> & { at: number; seed?: string }) {
  const clock = new FakeClock();
  clock.t = at;
  const c = createCity({
    dbPath: ':memory:', ...opts, rng: new SeededRng(seed ?? 'city'), now: clock.now, fetchWeather: null,
  });
  c.startSync();
  return new CityTest(c, clock);
}
