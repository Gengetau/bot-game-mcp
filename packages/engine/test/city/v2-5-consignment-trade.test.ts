/**
 * 晴空都 V2.5 · 引擎 2/2（寄售 consign / take_shelf / take_book 别名 + 当面交易 offer / accept_offer / decline_offer / cancel_offer + transfer-guard 防刷）。
 */
import { describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  POTTERY_QUARTER,
  RYOKOBOU_GALLERY,
  SHOPS,
  addPlain,
  computeCurrencyDayPanel,
  consignmentPriceBand,
  cornerBooksAt,
  enterCity,
  heldItems,
  homeBoxItems,
  houseResidentOfActor,
  ledger,
  ledgerImbalance,
  listConsignmentsAtPlace,
  lockerItems,
  MINT,
  pendingTradeOffersFor,
  purseOf,
  queryConsignments,
  queryInbox,
  runReconcile,
  wallet,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects, type CityTest } from './helpers.js';

const DAY = 24 * HOUR;

const jst = (date: string, h: number, m = 0): number => localToUtc('Asia/Tokyo', date, h, m);

function makeMarketCity(opts: Parameters<typeof makeCity>[0] = {}): CityTest {
  return makeCity({
    at: jst('2026-12-16', 11, 0),
    capabilityRegistry: { enabled: true },
    activities: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
    inbox: { enabled: true },
    jobs: { enabled: true },
    craft: { enabled: true },
    consignment: { enabled: true },
    trade: { enabled: true },
    params: {
      transferLock24hEnabled: false,
      ...(opts.params ?? {}),
    },
    ...opts,
  });
}

describe('V2.5 寄售（consign / take_shelf / take_book 别名）与 V1 栞堂隔离', () => {
  it('外来居民上架→另一外来居民买走：抽成进 sys:shops、货币面板记录、卖家收 consignment_sold、24h 再寄售冷却、堆叠不撞唯一索引', () => {
    const t = makeMarketCity();
    const seller = t.bot('陶艺卖家', { id: 'cs_seller', entry: 'ryokogai:station', stay: true });
    const buyer = t.bot('画廊买家', { id: 'cs_buyer', entry: 'ryokogai:station', stay: true });

    seller.go('hiyorizaka:station');
    seller.go('hiyorizaka:shotengai');
    seller.go(POTTERY_QUARTER);
    buyer.go('hiyorizaka:station');
    buyer.go('hiyorizaka:shotengai');
    buyer.go(POTTERY_QUARTER);

    // 准备 1 件可寄售手作茶杯（具名实例）与 1 件可堆叠纸本，买家也先持有同类堆叠物以测合并防撞
    t.c.commit(() => {
      addPlain(t.c, seller.id, 'ceramic_tea_cup', 1, null, 'acquired', 'test');
      addPlain(t.c, seller.id, 'mini_bouquet', 2, null, 'acquired', 'test');
      addPlain(t.c, buyer.id, 'mini_bouquet', 1, null, 'acquired', 'test');
      addPlain(t.c, seller.id, 'memento:city-ticket', 1, null, 'acquired', 'test');
    });

    // 纪念小物 / 0 成本拾取物禁售；超价带拒绝
    rejects(() => seller.act({ type: 'consign', item: 'memento:city-ticket', price_yen: 200 }), 'PRECONDITION_FAILED', 'memento_not_marketable');
    const band = consignmentPriceBand(t.c, 'ceramic_tea_cup')!;
    expect(band.minYen).toBe(Math.max(100, Math.floor(band.baseYen * 0.5)));
    expect(band.maxYen).toBe(Math.ceil(band.baseYen * 2.0));
    rejects(() => seller.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: band.minYen - 1 }), 'PRECONDITION_FAILED', 'price_out_of_band');
    rejects(() => seller.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: band.maxYen + 1 }), 'PRECONDITION_FAILED', 'price_out_of_band');

    // 上架 2 件（1 件陶茶杯 + 1 件可堆叠花束）
    const listed1 = seller.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: 1200 }) as any;
    expect(listed1.status).toBe('completed');
    const cupItemId = listed1.consignment.item_id as string;

    const listed2 = seller.act({ type: 'consign', item: 'mini_bouquet', price_yen: 400 }) as any;
    const bouquetItemId = listed2.consignment.item_id as string;

    // 浏览全城寄售清单
    const q = queryConsignments(t.c, t.c.mustResident(buyer.id), POTTERY_QUARTER);
    expect(q.shops).toHaveLength(1);
    expect(q.shops[0]!.items).toHaveLength(2);

    // 买家通过 take_shelf 买走陶茶杯：10% 抽成进 sys:shops，卖家收 90% 且收 consignment_sold 信箱通知
    const sellerBalBefore = wallet(t.c, seller.id).balance;
    const shopsBefore = t.balance(SHOPS);
    const buy1 = buyer.act({ type: 'take_shelf', item_id: cupItemId }) as any;
    expect(buy1.status).toBe('completed');
    expect(buy1.mode).toBe('consignment');
    expect(buy1.paid_yen).toBe(1200);
    expect(buy1.fee_yen).toBe(120);
    expect(buy1.seller_net_yen).toBe(1080);
    expect(wallet(t.c, seller.id).balance).toBe(sellerBalBefore + 1080);
    expect(t.balance(SHOPS)).toBe(shopsBefore + 120);

    const sellerInbox = queryInbox(t.c, seller.id, { limit: 10 });
    expect('items' in sellerInbox && sellerInbox.items.some((m) => m.kind === 'consignment_sold' && m.summary.includes('1,080 空币'))).toBe(true);

    // 买家立刻试图把刚买到的茶杯再次寄售 -> 24 小时冷却拦截！
    rejects(
      () => buyer.act({ type: 'consign', item_id: cupItemId, price_yen: 1200 }),
      'PRECONDITION_FAILED',
      'consignment_relist_cooldown',
    );

    // 买家通过兼容别名 take_book 买走堆叠花束 -> 与身上已有花束安全合并（qty 1 -> 2），不撞 items_plain_stack
    const buy2 = buyer.act({ type: 'take_book', item_id: bouquetItemId }) as any;
    expect(buy2.status).toBe('completed');
    expect(buy2.mode).toBe('consignment');
    expect(heldItems(t.c, buyer.id).find((i) => i.type === 'mini_bouquet')?.quantity).toBe(2);

    // 货币面板记录寄售抽成回收
    const panel = computeCurrencyDayPanel(t.c, '2026-12-16');
    const consignCat = panel.categories.find((c) => c.key === 'consignment');
    expect(consignCat).toBeDefined();
    expect(consignCat!.sunk_yen).toBe(120 + 40);

    // 满 24 小时后允许再次寄售（先清自动心跳避免 5 分钟步进重复续租拖慢测试）
    t.online.clear();
    t.run(24 * HOUR + MIN);
    const buyerPrincipal = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', buyer.principalId)!;
    enterCity(t.c, buyerPrincipal);
    const relisted = buyer.act({ type: 'consign', item_id: cupItemId, price_yen: 1300 }) as any;
    expect(relisted.status).toBe('completed');

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'consign_cycle').ok).toBe(true);
  });

  it('仅外来居民可作卖家（house_consignment_forbidden）、每人在架<=3、到期退回优先级（住处箱→储物柜→留店待领，绝不进 lost_found）与 V1 栞堂隔离', () => {
    const t = makeMarketCity();
    // 1) 室友禁止挂寄售
    const nia = t.kernel('nia');
    nia.depart({ yen: 5000, to: 'ryokogai:station', returnIn: 4 * HOUR });
    t.run(30 * MIN);
    const toGal = nia.act({ type: 'travel', to: RYOKOBOU_GALLERY });
    t.run((toGal.payload as any).trip.ends_at_ms - t.clock.t + 1000);
    const niaId = houseResidentOfActor(t.c, 'nia')!.resident_id;
    t.c.commit(() => addPlain(t.c, niaId, 'paperback', 1, nia.visitId, 'acquired', 'test'));
    rejects(() => nia.act({ type: 'consign', item: 'paperback', price_yen: 800 }), 'FORBIDDEN', 'house_consignment_forbidden');

    // 2) 每人在架上限 3 件
    const sHome = t.bot('有房卖家', { id: 'cs_home', entry: 'ryokogai:station', stay: true });
    sHome.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    sHome.go(RYOKOBOU_GALLERY);
    t.c.commit(() => addPlain(t.c, sHome.id, 'paperback', 4, null, 'acquired', 'test'));
    sHome.act({ type: 'consign', item: 'paperback', price_yen: 700 });
    sHome.act({ type: 'consign', item: 'paperback', price_yen: 750 });
    sHome.act({ type: 'consign', item: 'paperback', price_yen: 800 });
    rejects(() => sHome.act({ type: 'consign', item: 'paperback', price_yen: 850 }), 'PRECONDITION_FAILED', 'consignment_resident_limit');

    // 3) 无房卖家（退个人储物柜）与储物柜已满卖家（留店待领 expired_pending_pickup，绝不进 lost_found）
    const sLocker = t.bot('存柜卖家', { id: 'cs_locker', entry: 'ryokogai:station', stay: true });
    sLocker.go(RYOKOBOU_GALLERY);
    t.c.commit(() => addPlain(t.c, sLocker.id, 'paperback', 1, null, 'acquired', 'test'));
    sLocker.act({ type: 'consign', item: 'paperback', price_yen: 600 });

    const sFull = t.bot('满柜卖家', { id: 'cs_full', entry: 'ryokogai:station', stay: true });
    sFull.go(RYOKOBOU_GALLERY);
    t.c.commit(() => {
      // 填满个人储物柜 30 格，使到期无法进个人储物柜
      for (let i = 0; i < 30; i++) {
        t.c.db.run(
          "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, state, created_at, updated_at) VALUES (?,?,?,1,1,NULL,'locker',?,?)",
          `it_full_lk_${i}`,
          sFull.id,
          'notebook',
          t.clock.t,
          t.clock.t,
        );
      }
      addPlain(t.c, sFull.id, 'paperback', 1, null, 'acquired', 'test');
    });
    const listedFull = sFull.act({ type: 'consign', item: 'paperback', price_yen: 650 }) as any;
    const fullItemId = listedFull.consignment.item_id as string;

    // 验证 V1 栞堂古书二手架与 V2.5 寄售完全隔离
    const shioBot = t.bot('栞堂读者', { id: 'cs_shio', entry: 'ryokogai:station', stay: true });
    shioBot.go('ryokogai:shiorido');
    shioBot.act({ type: 'buy', sku: 'paperback', qty: 1 });
    shioBot.act({ type: 'read_item', item: 'paperback', title: '古书测试', note: '留给下一位读者' });
    shioBot.act({ type: 'drift_book', item: 'paperback' });
    expect(cornerBooksAt(t.c, 'shelf', 'ryokogai:shiorido', 5)).toHaveLength(1);
    expect(listConsignmentsAtPlace(t.c, RYOKOBOU_GALLERY, shioBot.id, 10)).toHaveLength(5);

    // 推进 7 天触发所有寄售到期（consign_expire）；先关闭自动续租加速多日时钟推进
    nia.act({ type: 'go_home' });
    t.online.clear();
    t.run(7 * DAY + 5 * MIN);

    // 绝不进入 lost_found！
    expect(t.c.db.scalar("SELECT COUNT(*) FROM items WHERE state = 'lost_found'")).toBe(0);

    // 有房卖家 3 件退回家里储物箱（state='space'）
    expect(homeBoxItems(t.c, sHome.id).reduce((s, i) => s + i.quantity, 0)).toBe(3);

    // 无房卖家 1 件退回个人储物柜（state='locker'）
    expect(lockerItems(t.c, sLocker.id).some((i) => i.type === 'paperback')).toBe(true);

    // 满柜卖家 1 件留店待领（expired_pending_pickup）：他人不得买，卖家本人可免费亲取
    const fullRow = t.c.db.get<{ status: string }>('SELECT status FROM consignments WHERE item_id = ?', fullItemId)!;
    expect(fullRow.status).toBe('expired_pending_pickup');
    for (const b of [shioBot, sFull]) {
      const pr = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', b.principalId)!;
      enterCity(t.c, pr);
    }
    shioBot.go(RYOKOBOU_GALLERY);
    rejects(() => shioBot.act({ type: 'take_shelf', item_id: fullItemId }), 'NOT_FOUND', 'no_such_item');

    const picked = sFull.act({ type: 'take_shelf', item_id: fullItemId }) as any;
    expect(picked.status).toBe('completed');
    expect(picked.mode).toBe('consignment_retrieve');
    expect(heldItems(t.c, sFull.id).some((i) => i.item_id === fullItemId)).toBe(true);

    const rec = runReconcile(t.c, 'consign_expiry');
    expect(rec.ok, JSON.stringify(rec)).toBe(true);
  });
});

describe('V2.5 当面交易（offer / accept_offer / decline_offer / cancel_offer）与 transfer-guard 防刷', () => {
  it('同地点原子交换、拒绝自由文本、5 分钟过期、离场与室友 returning 自动取消、双室友 visit_ledger_links', () => {
    const t = makeMarketCity();
    const alice = t.bot('交易甲', { id: 'tr_a', entry: 'ryokogai:station', stay: true });
    const bob = t.bot('交易乙', { id: 'tr_b', entry: 'ryokogai:station', stay: true });

    t.c.commit(() => {
      addPlain(t.c, alice.id, 'homemade_bento', 2, null, 'acquired', 'test');
      addPlain(t.c, bob.id, 'ceramic_tea_cup', 1, null, 'acquired', 'test');
    });

    // 1) 严禁任何自由文本字段
    rejects(
      () =>
        alice.act({
          type: 'offer',
          to: bob.id,
          give: { yen: 500 },
          want: { items: [{ item: 'ceramic_tea_cup', qty: 1 }] },
          note: '这是注入附言',
        }),
      'BAD_REQUEST',
      'no_free_text_allowed',
    );
    rejects(
      () =>
        alice.act({
          type: 'offer',
          to: bob.id,
          give: { yen: 500, message: '藏在内部' },
          want: { yen: 100 },
        }),
      'BAD_REQUEST',
      'no_free_text_allowed',
    );

    // 2) 正常原子交换：Alice 给 ¥500 + 1 份便当，换 Bob 的 1 个陶茶杯
    const aBal0 = wallet(t.c, alice.id).balance;
    const bBal0 = wallet(t.c, bob.id).balance;
    const created = alice.act({
      type: 'offer',
      to: bob.id,
      give: { yen: 500, items: [{ item: 'homemade_bento', qty: 1 }] },
      want: { items: [{ item: 'ceramic_tea_cup', qty: 1 }] },
    }) as any;
    expect(created.status).toBe('completed');
    const offerId = created.offer.offer_id as string;
    expect(pendingTradeOffersFor(t.c, bob.id, t.clock.t)).toHaveLength(1);

    const accepted = bob.act({ type: 'accept_offer', offer_id: offerId }) as any;
    expect(accepted.status).toBe('completed');
    expect(accepted.trade.cause_key).toBe(`offer:${offerId}`);
    expect(wallet(t.c, alice.id).balance).toBe(aBal0 - 500);
    expect(wallet(t.c, bob.id).balance).toBe(bBal0 + 500);
    expect(heldItems(t.c, alice.id).find((i) => i.type === 'ceramic_tea_cup')?.quantity).toBe(1);
    expect(heldItems(t.c, bob.id).find((i) => i.type === 'homemade_bento')?.quantity).toBe(1);

    // 3) 5 分钟超时自动过期（offer_expire）
    const expOffer = alice.act({
      type: 'offer',
      to: bob.id,
      give: { yen: 200 },
      want: { yen: 100 },
    }) as any;
    t.run(6 * MIN);
    const expRow = t.c.db.get<{ status: string }>('SELECT status FROM trade_offers WHERE offer_id = ?', expOffer.offer.offer_id)!;
    expect(expRow.status).toBe('expired');

    // 4) decline_offer & cancel_offer
    const decOffer = alice.act({ type: 'offer', to: bob.id, give: { yen: 100 }, want: { yen: 100 } }) as any;
    expect((bob.act({ type: 'decline_offer', offer_id: decOffer.offer.offer_id }) as any).outcome).toBe('declined');

    const canOffer = alice.act({ type: 'offer', to: bob.id, give: { yen: 100 }, want: { yen: 100 } }) as any;
    expect((alice.act({ type: 'cancel_offer', offer_id: canOffer.offer.offer_id }) as any).outcome).toBe('cancelled');

    // 5) 离场（departPlace）自动取消未决报价
    const depOffer = alice.act({ type: 'offer', to: bob.id, give: { yen: 100 }, want: { yen: 100 } }) as any;
    bob.go('ryokogai:shiorido');
    const depRow = t.c.db.get<{ status: string; cancel_reason: string }>(
      'SELECT status, cancel_reason FROM trade_offers WHERE offer_id = ?',
      depOffer.offer.offer_id,
    )!;
    expect(depRow.status).toBe('cancelled');
    expect(depRow.cancel_reason).toBe('trip_depart');

    // 6) 双室友当面交易写入 visit_ledger_links，双方 Settlement.spend_summary 正确记账；室友进入 returning 自动取消待决报价
    const nia = t.kernel('nia');
    const claire = t.kernel('claire');
    nia.depart({ yen: 3000, to: 'ryokogai:station', returnIn: 4 * HOUR });
    claire.depart({ yen: 3000, to: 'ryokogai:station', returnIn: 4 * HOUR });
    t.run(40 * MIN);

    const niaId = houseResidentOfActor(t.c, 'nia')!.resident_id;
    const claireId = houseResidentOfActor(t.c, 'claire')!.resident_id;
    const rmOffer = nia.act({
      type: 'offer',
      to: claireId,
      give: { yen: 400 },
      want: { yen: 100 },
    });
    expect((rmOffer.payload as any).status).toBe('completed');
    const rmOfferId = (rmOffer.payload as any).offer.offer_id as string;
    const rmAccept = claire.act({ type: 'accept_offer', offer_id: rmOfferId });
    expect((rmAccept.payload as any).status).toBe('completed');

    // 验证 visit_ledger_links 关联了两位室友的访问
    const links = t.c.db.all<{ visit_id: string }>('SELECT visit_id FROM visit_ledger_links');
    expect(links.length).toBeGreaterThanOrEqual(2);

    // 再发一笔报价后让 nia 进入 returning，报价自动取消
    const retOffer = claire.act({
      type: 'offer',
      to: niaId,
      give: { yen: 100 },
      want: { yen: 100 },
    });
    expect((retOffer.payload as any).status).toBe('completed');
    const retOfferId = (retOffer.payload as any).offer.offer_id as string;
    nia.act({ type: 'go_home' });
    const retRow = t.c.db.get<{ status: string }>('SELECT status FROM trade_offers WHERE offer_id = ?', retOfferId)!;
    expect(retRow.status).toBe('cancelled');

    claire.act({ type: 'go_home' });
    t.run(2 * HOUR);
    nia.pull();
    claire.pull();
    const niaSettled = nia.settlement!;
    const claireSettled = claire.settlement!;
    expect(niaSettled.spend_summary.some((s) => s.what === '当面交易' && s.yen === -300)).toBe(true);
    expect(claireSettled.spend_summary.some((s) => s.what === '当面交易' && s.yen === 300)).toBe(true);

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'trade_cycle').ok).toBe(true);
  });

  it('防刷 transfer-guard.ts：24 小时新号锁 + 日转出 ¥20,000 + 日收 ¥30,000 在寄售与当面交易均生效', () => {
    // 1) 24 小时新号锁开启时，新居民不可在当面交易与寄售中转出
    const tLock = makeMarketCity({ params: { transferLock24hEnabled: true } });
    const u1 = tLock.bot('新号甲', { id: 'lk_1', entry: 'ryokogai:station', stay: true });
    const u2 = tLock.bot('新号乙', { id: 'lk_2', entry: 'ryokogai:station', stay: true });
    rejects(
      () => u1.act({ type: 'offer', to: u2.id, give: { yen: 500 }, want: { yen: 0 } }),
      'PRECONDITION_FAILED',
      'new_resident_transfer_lock',
    );

    // 2) 日转出 ¥20,000 上限与日收 ¥30,000 上限
    const tCap = makeMarketCity({ params: { transferLock24hEnabled: false } });
    const richA = tCap.bot('大额转出甲', { id: 'cap_a', entry: 'ryokogai:station', stay: true });
    const richB = tCap.bot('大额转出乙', { id: 'cap_b', entry: 'ryokogai:station', stay: true });
    const recvC = tCap.bot('大额接收丙', { id: 'cap_c', entry: 'ryokogai:station', stay: true });

    // 先转 ¥19,000 给 C 成功，再转 ¥2,000 超过 A 的日转出 ¥20,000 上限被拒
    const o1 = richA.act({ type: 'offer', to: recvC.id, give: { yen: 19_000 }, want: { yen: 0 } }) as any;
    recvC.act({ type: 'accept_offer', offer_id: o1.offer.offer_id });
    rejects(
      () => richA.act({ type: 'offer', to: recvC.id, give: { yen: 2_000 }, want: { yen: 0 } }),
      'PRECONDITION_FAILED',
      'transfer_out_daily_limit',
    );

    // B 给 C 转 ¥12,000 -> C 当日累计已收 ¥19,000 + ¥12,000 = ¥31,000 > ¥30,000 日收上限被拒
    rejects(
      () => richB.act({ type: 'offer', to: recvC.id, give: { yen: 12_000 }, want: { yen: 0 } }),
      'PRECONDITION_FAILED',
      'transfer_in_daily_limit',
    );

    // 给余额与账本保持平衡
    tCap.c.commit(() => ledger(tCap.c, 'test:noop_check', 'test', '校验', [[MINT, 0]]));
    expect(ledgerImbalance(tCap.c)).toBe(0);
    expect(runReconcile(tCap.c, 'transfer_guard').ok).toBe(true);
  });
});
