import { ticketCity } from './ticket-city.js';
import { expect, it } from 'vitest';
import { routePreview } from '../../src/city/views.js';
import { homePlace } from '../../src/city/catalog.js';
import { registerCityTools } from '../../src/mcp/city.js';

it('resolves only the authenticated active home at either end, matching both trips', async () => {
  const t = ticketCity({ capabilityRegistry: { enabled: true }, housing: { enabled: true }, transit: { multimodal: true } });
  const { c } = t;
  try {
    const from = 'kumominato:station';
    const a = t.bot('甲', { entry: from });
    const b = t.bot('乙');
    const id = 'ryokogai:home:tomoshibi-201';
    const home = homePlace(id)!;
    a.act({ type: 'move_in', home: id });
    const r = c.mustResident(a.id);
    const identity = { id: '901', name: a.name };
    let query!: () => unknown;
    registerCityTools((name, _, handler) => {
      if (name === 'world_query') query = () => handler({ what: 'route', from, to: '家' }, { signal: new AbortController().signal });
    }, { city: c }, { identity, fixed: true, transport: 'memory' }, () => identity);
    const incoming = routePreview(c, from, id, r);
    expect(await query()).toEqual(incoming);
    const outgoing = routePreview(c, id, from, r);
    const denied = expect.objectContaining({ reason: 'no_such_place' });
    for (const alias of [id, home.name, home.homeSpec!.doorplate, '家', 'home']) {
      expect(routePreview(c, alias, from, r)).toEqual(outgoing);
      expect(routePreview(c, from, alias, r)).toEqual(incoming);
      for (const other of [undefined, c.mustResident(b.id), { origin: 'house' as const, resident_id: a.id }]) {
        expect(() => routePreview(c, alias, from, other)).toThrow(denied);
        expect(() => routePreview(c, from, alias, other)).toThrow(denied);
      }
    }
    const trip = a.act({ type: 'go_home' }).trip;
    expect(trip).toMatchObject({ minutes: incoming.minutes, fare_yen: incoming.fare_yen });
    t.run(trip.ends_at_ms - c.now());
    expect(a.act({ type: 'travel', to: from }).trip).toMatchObject({ minutes: outgoing.minutes, fare_yen: outgoing.fare_yen });
    c.commit(() => c.db.run("UPDATE residences SET status='sealed',home_id=NULL WHERE resident_id=?", a.id));
    expect(() => routePreview(c, from, id, r)).toThrow(denied);
  } finally { c.close(); }
});
