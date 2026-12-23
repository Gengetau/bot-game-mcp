import { ticketCity } from './ticket-city.js';
import { it, expect } from 'vitest';
import { ownerNowView } from '../../src/city/owner-page.js';
import { wallet } from '../../src/city/ledger.js';
import { renderSelfText } from '../../src/city/text-view.js';

it('reports the escrow in total and frozen money, with no change to purchasing power', () => {
  const t = ticketCity({ capabilityRegistry: { enabled: true }, calendar: { enabled: false }, ownerPage: { enabled: true } });
  const { c } = t;
  try {
    const a = t.bot('投标人', { entry: 'ryokogai:station' });
    a.go('ryokogai:boardgame-chaya');
    const before = a.view().wallet;
    expect(before.auction_held_yen).toBeUndefined();
    a.act({ type: 'auction_bid', yen: 900 });
    const view = a.view();
    expect(view.wallet).toEqual({ yen: before.yen, held_yen: 900, spendable_yen: before.yen - 900, auction_held_yen: 900 });
    expect(wallet(c, a.id).balance).toBe(before.yen - 900);
    expect(renderSelfText(view)).toContain('竞拍');
    expect(ownerNowView(c, { kind: 'session', tokenHash: '', keyFingerprint: '', identity: { id: '901', name: a.name },
      principal: null, resident: c.mustResident(a.id) }).wallet).toEqual(view.wallet);
  } finally { c.close(); }
});
