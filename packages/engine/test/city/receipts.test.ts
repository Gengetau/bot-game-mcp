import { ticketCity } from './ticket-city.js';
import { expect, it } from 'vitest';
import { registerCityTools } from '../../src/mcp/city.js';
import { queryReceipts } from '../../src/city/actions.js';
import { moderateContent } from '../../src/city/moderation.js';
import { HOUR } from './helpers.js';

it('lists only my latest ten receipts offline, reads saved results and respects expiry', async () => {
  const t = ticketCity();
  const { c, clock } = t;
  const bot = t.bot('晴', { id: '901', entry: 'ryokogai:station' });
  const other = t.bot('乙', { id: '902' });
  try {
    const identity = { id: '901', name: '晴' };
    let query!: (arg: object) => unknown;
    registerCityTools((name, _, handler) => {
      if (name === 'world_query') query = arg => handler({ what: 'receipts', ...arg }, { signal: new AbortController().signal });
    }, { city: c }, { identity, fixed: true, transport: 'memory' }, () => identity);
    const action = { type: 'auction_view' };
    for (let i = 0; i < 10; i++) {
      bot.act(action, 'receipt-' + i);
      clock.t++;
    }
    const answer = bot.act(action, 'receipt-final');
    c.commit(() => c.db.run('UPDATE residents SET in_city=0 WHERE resident_id=?', bot.id));
    const { receipts } = await query({ resident_id: 'someone-else' }) as any;
    expect(receipts).toHaveLength(10);
    expect(receipts[0]).toMatchObject({ request_id: 'receipt-final', at_ms: clock.t, action_type: 'auction_view', status: answer.status, summary: expect.any(String) });
    expect(receipts[9].request_id).toBe('receipt-1');
    expect(await query({ request_id: 'receipt-final' })).toEqual(answer);
    expect(bot.act(action, 'receipt-final')).toMatchObject({ ...answer, replayed: true });
    expect(() => queryReceipts(c, c.mustResident(other.id), 'receipt-final'))
      .toThrow(expect.objectContaining({ reason: 'no_such_receipt' }));
    clock.t += 24 * HOUR;
    expect(await query({})).toEqual({ receipts: [] });
    await expect(query({ request_id: 'receipt-final' })).rejects.toThrow();
  } finally { c.close(); }
});

it('applies the replay moderation projection to saved and legacy receipts', () => {
  const t = ticketCity();
  const { c } = t;
  try {
    const b = t.bot('旅客');
    const action = { type: 'update_profile', bio: '隐藏简介' };
    const id = 'retry-profile';
    b.act(action, id);
    moderateContent(c, 'bio', b.id, 'hide');
    for (const legacy of [false, true]) {
      if (legacy) c.commit(() => c.db.run("UPDATE request_receipts SET response=json_remove(response,'$._content_refs')"));
      const result = queryReceipts(c, c.mustResident(b.id), id);
      expect(JSON.stringify(result)).not.toContain('隐藏简介');
      expect(result).not.toHaveProperty('_content_refs');
      expect(b.act(action, id)).toMatchObject(result);
    }
  } finally { c.close(); }
});
