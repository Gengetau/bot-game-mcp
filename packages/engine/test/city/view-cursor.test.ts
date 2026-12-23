import { ticketCity } from './ticket-city.js';
import { expect, it } from 'vitest';
import { cityView, registerCityTools } from '../../src/mcp/city.js';
import { MIN } from './helpers.js';

it.each(['you_arrived', 'trip_stopped'])('wait gets the newest %s once, even across intervening views', async type => {
  const t = ticketCity({ capabilityRegistry: { enabled: true }, inbox: { enabled: false } });
  const { c, clock } = t;
  try {
    const identity = { id: '901', name: '晴' };
    const ctx = { identity, fixed: true, transport: 'memory' as const };
    const calls: Record<string, (a?: object) => Promise<any>> = {};
    registerCityTools((name, _, handler) => {
      calls[name] = async (a = {}) => handler(a, { signal: new AbortController().signal });
    }, { city: c }, ctx, () => identity);
    const entered = await calls.enter_world!({ world_id: 'city' });
    const rid = entered.resident_id;
    const emit = (kind: string) => c.commit(() => c.emitTo([rid], kind, {}));
    emit('you_arrived');
    emit('chat');
    const start = c.cursorOf(rid);
    emit(type);
    emit('chat');
    expect(c.readResidentEvents(rid, undefined).events).toEqual([]);
    expect((await calls.world_view!()).cursor).toBe(start);
    expect((await cityView({ city: c }, ctx, identity, {}) as any).cursor).toBe(start);
    expect((await calls.enter_world!({ world_id: 'city' })).cursor).toBe(start);
    const got = await calls.world_wait!({ cursor: start, wait_seconds: 1 });
    expect(got.events.map((e: any) => e.type)).toEqual([type, 'chat']);
    const next = await calls.world_view!();
    expect(next.cursor).toBe(c.cursorOf(rid));
    expect(await calls.world_wait!({ cursor: next.cursor, wait_seconds: 0 })).toMatchObject({ reason: 'timeout', events: [] });
    emit('chat');
    const before = c.cursorOf(rid);
    emit(type);
    expect(c.readResidentEvents(rid, next.cursor, 1).more).toBe(true);
    expect(c.viewCursor(rid)).toBe(before);
    clock.t += 10 * MIN;
    expect(c.viewCursor(rid)).toBe(c.cursorOf(rid));
  } finally { c.close(); }
});

it('acknowledges only events that fit in a cursor-bearing JSON view', async () => {
  const t = ticketCity();
  const { c } = t;
  try {
    const b = t.bot('晴');
    const identity = { id: '901', name: b.name };
    const ctx = { identity, fixed: true, transport: 'memory' as const };
    const read = (cursor: string) => cityView({ city: c }, ctx, identity, { cursor }) as Promise<any>;
    const initial = c.cursorOf(b.id);
    c.commit(() => c.emitTo([b.id], 'chat', { text: '长'.repeat(3000) }));
    const before = c.cursorOf(b.id);
    c.commit(() => c.emitTo([b.id], 'you_arrived', {}));
    expect(await read(initial)).toMatchObject({ more: true, cursor: before });
    expect(c.viewCursor(b.id)).toBe(before);
    expect((await read(before)).new_events[0].type).toBe('you_arrived');
    expect(c.viewCursor(b.id)).toBe(c.cursorOf(b.id));
  } finally { c.close(); }
});
