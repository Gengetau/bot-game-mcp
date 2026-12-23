import { human, ticketCity } from './ticket-city.js';
import { it, expect } from 'vitest';
import { MIN } from './helpers.js';
import { settleVenueAuction } from '../../src/city/venue-games.js';
import { evaluateReconcile } from '../../src/city/reconcile.js';

it.each([true, false])('sends one private refund notice per offline bidder (sold=%s)', sold => {
  const t = ticketCity({ inbox: { enabled: true }, calendar: { enabled: false }, capabilityRegistry: { enabled: true } });
  const { c } = t;
  try {
    const a = t.bot('甲号藏家', { entry: 'ryokogai:station', stay: false });
    const b = human(t, '乙号藏家');
    for (const bot of [a,b]) bot.act({ type: 'travel', to: 'ryokogai:boardgame-chaya' });
    t.run(6 * MIN);
    const lot = c.db.get<any>("SELECT * FROM venue_auctions WHERE status='open' AND opens_at<=? ORDER BY closes_at LIMIT 1", c.now())!;
    const id = lot.auction_id;
    a.act({ type: 'auction_bid', auction_id: id, yen: 950 });
    b.act({ type: 'auction_bid', auction_id: id, yen: 800 });
    expect(b.view().wallet.auction_held_yen).toBe(800);
    t.run(12 * MIN);
    expect(c.mustResident(b.id).in_city).toBe(0);
    c.commit(() => c.db.run("UPDATE venue_auctions SET price_mode='second',reserve_yen=? WHERE auction_id=?", sold ? 500 : 990, id));
    for (let i = 0; i < 2; i++) settleVenueAuction(c, id, lot.closes_at);
    const items = (rid: string) => c.db.all("SELECT kind,body_text FROM inbox_items WHERE resident_id=? AND ref_kind='auction' AND ref_id=?", rid, id);
    expect(items(b.id)).toHaveLength(1);
    const notice = items(b.id)[0]!;
    expect(notice.kind).toBe('system_notice');
    for (const s of ['桌游茶屋', lot.item_name, '800', '已退回', sold ? '成交' : '流拍']) expect(notice.body_text).toContain(s);
    expect(notice.body_text).not.toContain(a.name);
    expect(items(a.id)).toMatchObject([{ kind: sold ? 'auction_won' : 'system_notice', body_text: expect.stringContaining(sold ? '150' : '950') }]);
    expect(evaluateReconcile(c).ok).toBe(true);
  } finally { c.close(); }
});
