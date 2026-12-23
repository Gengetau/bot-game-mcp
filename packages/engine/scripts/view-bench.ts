/** Run with tsx scripts/view-bench.ts [samples]. No network or production data. */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { SeededRng } from '../src/core/rng.js';
import { createCity, enterCity, cityPrincipal } from '../src/city/index.js';
import { publicCityView, sceneView, selfView } from '../src/city/views.js';
import { evaluateViewCapabilities } from '../src/city/action-registry.js';

export function viewFixture() {
  const at = Date.UTC(2026, 11, 22, 5, 15);
  const on = { enabled: true };
  const c = createCity({
    dbPath: ':memory:', now: () => at, rng: new SeededRng('bench'),
    params: { weatherSource: 'qingkong', weatherSeed: 'bench' },
    takeout: on, ownerDates: { ...on, menu: on, atTable: on }, capabilityRegistry: on,
    venue: { automaton: true }, buffs: true, microEvents: true, regionEvents: on, activities: on,
    housing: { ...on, houseDoor: on }, wave1: { skyportPier: on, hiyorizakaBatch2: on },
    ownerPage: { ...on, statusCard: true, manage: true }, ownerAccounts: on,
    wardrobe: on, onboarding: on, chronicle: on, npc: on, finance: { ...on, houseEnabled: true },
    treats: on, notices: on, invites: on, transferGuard: { sameAccount: true },
    law: { ...on, autoEnforce: true }, civic: on, ugc: on, inbox: { ...on, houseLetters: true },
    jobs: on, craft: on, consignment: on, trade: on, calendar: on, appointments: on,
    expansion: { catalogedWards: true, wave3StageA: true, wave3StageARoommates: true,
      wave3StageB: true, wave3StageBRoommates: true }, transit: { multimodal: true },
  });
  // The stream key is intentionally random even with a seeded RNG. Pin it only in this disposable fixture.
  Object.defineProperty(c, 'secret', { value: 'fixed-benchmark-key' });
  c.startSync();
  const r = enterCity(c, cityPrincipal(c, { id: '901', name: '晴' }, {}), { name: '晴' }).resident;
  return { c, r, views: {
    selfView: () => selfView(c, r),
    publicCityView: () => publicCityView(c),
    sceneView: () => sceneView(c, r.place_id!, r, at),
    evaluateViewCapabilities: () => evaluateViewCapabilities(c, r, undefined, undefined, at),
  } };
}

export const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { c, r, views } = viewFixture();
  const count = Number(process.argv[2] ?? 20);
  console.log(r.place_id, count, 'samples');
  for (const [name, run] of Object.entries(views)) {
    const hash = digest(run());
    const times = Array.from({ length: count }, () => {
      const start = performance.now();
      const result = run();
      const elapsed = performance.now() - start;
      if (digest(result) !== hash) throw Error('unstable ' + name);
      return elapsed;
    }).sort((a, b) => a - b);
    const ms = (fraction: number) => times[Math.ceil(count * fraction) - 1]!.toFixed(2);
    console.log(name, 'median', ms(.5), 'p95', ms(.95), 'ms', hash);
  }
  c.close();
}
