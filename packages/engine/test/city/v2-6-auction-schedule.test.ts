import { describe, expect, it } from 'vitest';
import {
  AUCTION_DAY_RESET_HOUR,
  AUCTION_ESCROW,
  BOARDGAME_CHAYA_ID,
  DAILY_AUCTION_SLOTS,
  SELF_VIEW_MAX_BYTES,
  accountBalance,
  auctionBusinessDate,
  createVenueAuction,
  dailyAuctionsFor,
  enterCity,
  expireLockerDeposit,
  homeBoxItems,
  ledgerImbalance,
  leaveCity,
  lockerItems,
  queryInbox,
  renderSelfText,
  requestDeletionByOwner,
  runReconcile,
  storeToLocker,
  utf8Bytes,
} from '../../src/city/index.js';
import { addPlain, addPurchasedInstances } from '../../src/city/ledger.js';
import { localToUtc } from '../../src/core/time.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';

const jst = (date: string, hour: number, minute = 0) => localToUtc('Asia/Tokyo', date, hour, minute);

function makeAuctionCity(opts: Parameters<typeof makeCity>[0] = {}) {
  return makeCity({
    at: jst('2026-11-19', 9, 0),
    capabilityRegistry: { enabled: true },
    housing: { enabled: true },
    inbox: { enabled: true },
    ownerPage: { enabled: true, manage: true },
    ...opts,
  });
}

describe('晴空都 V2.6·引擎 1/2（单 C6-A）：竞拍每日两场 + 去掉离场撤标', () => {
  it('1. 每天固定两场（12:30 午间 / 20:30 晚间，JST 04:00 切日），dailyAuctionsFor(day) 确定性且无人到场也能自动生成', () => {
    expect(AUCTION_DAY_RESET_HOUR).toBe(4);
    expect(DAILY_AUCTION_SLOTS.map((s) => [s.key, s.closeHour, s.closeMinute])).toEqual([
      ['noon', 12, 30],
      ['evening', 20, 30],
    ]);

    // JST 04:00 切日边界：03:59 归前一天，04:00 归当天
    expect(auctionBusinessDate('Asia/Tokyo', jst('2026-11-19', 3, 59))).toBe('2026-11-18');
    expect(auctionBusinessDate('Asia/Tokyo', jst('2026-11-19', 4, 0))).toBe('2026-11-19');

    // dailyAuctionsFor(day) 纯函数确定性：同日返回两场不同拍品、可推算 auction_id、时间严格落在 12:30 / 20:30
    const d1a = dailyAuctionsFor('2026-11-19');
    const d1b = dailyAuctionsFor('2026-11-19');
    expect(d1a).toEqual(d1b);
    expect(d1a).toHaveLength(2);
    expect(d1a[0]!.slot).toBe('noon');
    expect(d1a[1]!.slot).toBe('evening');
    expect(d1a[0]!.opens_at_ms).toBe(jst('2026-11-19', 4, 0));
    expect(d1a[0]!.closes_at_ms).toBe(jst('2026-11-19', 12, 30));
    expect(d1a[1]!.opens_at_ms).toBe(jst('2026-11-19', 12, 30));
    expect(d1a[1]!.closes_at_ms).toBe(jst('2026-11-19', 20, 30));
    expect(d1a[0]!.auction_id).toMatch(/^auc:2026-11-19:noon:/);
    expect(d1a[1]!.auction_id).toMatch(/^auc:2026-11-19:evening:/);
    expect(d1a[0]!.item_name).not.toBe(d1a[1]!.item_name);

    // 跨过 04:00 切日，茶屋完全无人（headcount=0）也会自动生成当天两场
    const t = makeAuctionCity({ at: jst('2026-11-19', 3, 55) });
    expect(t.c.headcount(BOARDGAME_CHAYA_ID)).toBe(0);
    t.run(10 * MIN); // 04:05 JST
    const rows = t.c.db.all<{ auction_id: string; opens_at: number; closes_at: number; status: string }>(
      'SELECT auction_id, opens_at, closes_at, status FROM venue_auctions WHERE place_id = ? ORDER BY closes_at ASC',
      BOARDGAME_CHAYA_ID,
    );
    expect(rows.map((r) => r.auction_id)).toEqual(d1a.map((s) => s.auction_id));
    expect(rows.map((r) => [r.opens_at, r.closes_at, r.status])).toEqual([
      [jst('2026-11-19', 4, 0), jst('2026-11-19', 12, 30), 'open'],
      [jst('2026-11-19', 12, 30), jst('2026-11-19', 20, 30), 'open'],
    ]);

    // 即使无人到场，推进过 12:30 仍自动流拍结清，且不会按 15 分钟再生新场
    t.run(9 * HOUR); // 13:05 JST
    const noonAfter = t.c.db.get<{ status: string }>('SELECT status FROM venue_auctions WHERE auction_id = ?', d1a[0]!.auction_id)!;
    const eveMid = t.c.db.get<{ status: string }>('SELECT status FROM venue_auctions WHERE auction_id = ?', d1a[1]!.auction_id)!;
    expect(noonAfter.status).toBe('unsold');
    expect(eveMid.status).toBe('open');
    expect(t.c.db.scalar('SELECT COUNT(*) FROM venue_auctions')).toBe(2);

    // 启动在 09:00 且无人到场时，首次 tick() 同样自动补齐当天两场
    const t2 = makeAuctionCity({ at: jst('2026-11-20', 9, 0) });
    expect(t2.c.headcount(BOARDGAME_CHAYA_ID)).toBe(0);
    t2.c.tick();
    const d2 = dailyAuctionsFor('2026-11-20');
    const rows2 = t2.c.db.all<{ auction_id: string }>('SELECT auction_id FROM venue_auctions ORDER BY closes_at ASC');
    expect(rows2.map((r) => r.auction_id)).toEqual(d2.map((s) => s.auction_id));
    expect(runReconcile(t.c, 'c6a-schedule').ok).toBe(true);
    expect(runReconcile(t2.c, 'c6a-tick-empty').ok).toBe(true);
    t.c.close();
    t2.c.close();
  });

  it.each([
    { activities: true, fullPack: false },
    { activities: false, fullPack: false },
    { activities: true, fullPack: true },
  ])('2. 离场与离线不撤标：午间投标后立刻离开茶屋并下线，截标照常中标、有住处进家里储物箱、写信箱 auction_won、未中退押且账平（活动=$activities，满载=$fullPack）', ({ activities, fullPack }) => {
    const off = { enabled: false };
    const t = makeAuctionCity({
      at: jst('2026-11-19', 10, 0),
      activities: { enabled: activities },
      wave1: { skyportPier: { enabled: fullPack }, hiyorizakaBatch2: { enabled: fullPack } },
      expansion: {
        catalogedWards: fullPack, wave3StageA: fullPack, wave3StageARoommates: fullPack,
        wave3StageB: fullPack, wave3StageBRoommates: fullPack,
      },
      transit: { multimodal: fullPack },
      ownerDates: { ...off, menu: off, atTable: off },
      notices: off, law: off, civic: off, ugc: off, finance: { ...off, houseEnabled: false },
      jobs: off, craft: off, consignment: off, trade: off, calendar: off, appointments: off,
    });
    const winner = t.bot('有房藏家', { id: 'c6a-home', entry: 'ryokogai:station', stay: false });
    const loser = t.bot('陪跑藏家', { id: 'c6a-lose', entry: 'ryokogai:station', stay: false });

    // winner 先入住城里住处，两人一同走去茶屋
    winner.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    winner.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
    loser.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
    t.run(6 * MIN); // 10:06 JST 两人均已到店且均在 10 分钟租约内

    const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
    const bidWin = noonSpec.reserve_yen + 300;
    const bidLose = noonSpec.reserve_yen + 100;
    const expectedPrice = noonSpec.price_mode === 'second' ? bidLose : bidWin;

    winner.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: bidWin });
    loser.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: bidLose });
    expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(bidWin + bidLose);

    // winner 立刻离开茶屋去车站，随后直接下线（leaveCity）；loser 触发 10 分钟离线超时（presence_expire）
    winner.go('ryokogai:station');
    leaveCity(t.c, winner.id);
    t.run(15 * MIN); // loser 租约过期自动离城（此时约 10:26 JST，尚未到 12:30 截标）
    expect(t.c.mustResident(winner.id).in_city).toBe(0);
    expect(t.c.mustResident(loser.id).in_city).toBe(0);

    // 两人离场 + 离线后押金仍锁在 sys:auction，未被撤回
    expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(bidWin + bidLose);
    expect(
      t.c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status = 'active'", noonSpec.auction_id),
    ).toBe(2);

    // 推进过 12:30 JST 截标结算
    t.run(2 * HOUR + 15 * MIN);
    expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(0);
    expect(ledgerImbalance(t.c)).toBe(0);

    const aucRow = t.c.db.get<{ status: string; winner_id: string; winning_price: number; item_id: string }>(
      'SELECT status, winner_id, winning_price, item_id FROM venue_auctions WHERE auction_id = ?',
      noonSpec.auction_id,
    )!;
    expect(aucRow.status).toBe('settled');
    expect(aucRow.winner_id).toBe(winner.id);
    expect(aucRow.winning_price).toBe(expectedPrice);

    // 未中标者全额退押，中标者按成交价扣款（二价差额退回）
    expect(accountBalance(t.c, `acct:${loser.id}`)).toBe(200_000);
    expect(accountBalance(t.c, `acct:${winner.id}`)).toBe(200_000 - expectedPrice);

    // 有住处得主：拍品直接进家里储物箱（state='space'），且 homeBoxItems 可见、可 inspect_item、回家可取出与陈设
    const itemRow = t.c.db.get<{ owner_id: string; state: string; instance: number }>(
      'SELECT owner_id, state, instance FROM items WHERE item_id = ?',
      aucRow.item_id,
    )!;
    expect(itemRow).toEqual({ owner_id: winner.id, state: 'space', instance: 1 });
    expect(homeBoxItems(t.c, winner.id).some((i) => i.item_id === aucRow.item_id)).toBe(true);

    // 得主回来：信箱与离线摘要有 auction_won
    const pWinner = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', winner.principalId)!;
    enterCity(t.c, pWinner);
    if (fullPack) {
      t.c.commit(() => addPurchasedInstances(t.c, winner.id, 'paperback', 12, {}, { title: '满载旧书' }, null));
      const wide = winner.view({ maxBytes: 32768 });
      expect(wide.items).toHaveLength(12);
      expect(utf8Bytes(wide)).toBeGreaterThan(SELF_VIEW_MAX_BYTES);
    }
    const vBack = winner.view();
    expect(utf8Bytes(vBack)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(vBack.inbox?.unread).toBeGreaterThanOrEqual(1);
    expect(vBack.inbox?.latest?.[0]).toMatchObject({
      kind: 'auction_won', unread: true, summary: expect.stringContaining(noonSpec.item_name),
    });
    expect(vBack.while_away?.inbox_new).toBeGreaterThanOrEqual(1);
    const inboxList = queryInbox(t.c, winner.id, {}) as any;
    const wonMail = inboxList.items.find((m: any) => m.kind === 'auction_won');
    expect(wonMail).toBeDefined();
    expect(wonMail.summary).toContain(noonSpec.item_name);
    expect(wonMail.summary).toContain('家里储物箱');

    // 可正常 inspect_item、回家从储物箱取出、放上陈设位，且对账全绿
    expect((winner.act({ type: 'inspect_item', item_id: aucRow.item_id }) as any).item.item_id).toBe(aucRow.item_id);
    const gh = winner.act({ type: 'go_home' }) as any;
    t.run(gh.trip.ends_at_ms - t.clock.t);
    winner.act({ type: 'take_locker', item_id: aucRow.item_id });
    winner.act({ type: 'place_item', item_id: aucRow.item_id, slot: 1 });
    expect(runReconcile(t.c, 'c6a-home-box-display').ok).toBe(true);
    t.c.close();
  });

  it('3. 无住处进个人储物柜；柜满时留原茶屋待领（不送车站、不进 lost_found），到期仍满续期，本人到茶屋可领、他人领不到（注册表开/关一致）', () => {
    for (const capOn of [true, false]) {
      const t = makeAuctionCity({
        at: jst('2026-11-19', 10, 0),
        capabilityRegistry: { enabled: capOn },
        params: { maxLockerEntries: 2, maxLockerQty: 10, maxActiveLockerDeposits: 1 },
      });
      const noHome = t.bot('无房旅人', { id: `c6a-nohome-${capOn ? 'on' : 'off'}`, entry: 'ryokogai:station', stay: false });
      const fullLocker = t.bot('满柜旅人', { id: `c6a-full-${capOn ? 'on' : 'off'}`, entry: 'ryokogai:station', stay: false });
      const otherBot = t.bot('茶屋路人', { id: `c6a-other-${capOn ? 'on' : 'off'}`, entry: 'ryokogai:station', stay: false });

      // 先把 fullLocker 的个人储物柜塞满 2 格
      t.c.commit(() => {
        addPlain(t.c, fullLocker.id, 'cookie', 1, null, 'acquired');
        storeToLocker(t.c, fullLocker.id, { type: 'cookie' }, 1, null);
        addPlain(t.c, fullLocker.id, 'notebook', 1, null, 'acquired');
        storeToLocker(t.c, fullLocker.id, { type: 'notebook' }, 1, null);
        addPlain(t.c, fullLocker.id, 'onigiri', 1, null, 'acquired');
      });
      expect(lockerItems(t.c, fullLocker.id)).toHaveLength(2);

      // 场次 A（午间）：无住处旅人中标 → 进个人储物柜
      noHome.go(BOARDGAME_CHAYA_ID);
      const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
      noHome.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: noonSpec.reserve_yen + 50 });
      leaveCity(t.c, noHome.id);

      // 推进过 12:30 截标
      t.run(3 * HOUR);
      const noonItem = t.c.db.get<{ owner_id: string; state: string }>(
        'SELECT owner_id, state FROM items WHERE item_id = ?',
        noonSpec.item_id,
      )!;
      expect(noonItem).toEqual({ owner_id: noHome.id, state: 'locker' });
      expect(lockerItems(t.c, noHome.id).some((i) => i.item_id === noonSpec.item_id)).toBe(true);
      const noHomeMail = (queryInbox(t.c, noHome.id, {}) as any).items.find((m: any) => m.kind === 'auction_won');
      expect(noHomeMail).toBeDefined();
      expect(noHomeMail.summary).toContain('个人储物柜');

      // 场次 B（晚间，此刻 13:05 JST 已开场）：满柜旅人重新进城去茶屋出价 → 中标后留原茶屋待领，不送车站、不进 lost_found
      const pFull = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', fullLocker.principalId)!;
      enterCity(t.c, pFull);
      fullLocker.go(BOARDGAME_CHAYA_ID);
      const eveSpec = dailyAuctionsFor('2026-11-19')[1]!;
      fullLocker.act({ type: 'auction_bid', auction_id: eveSpec.auction_id, yen: eveSpec.reserve_yen + 80 });
      leaveCity(t.c, fullLocker.id);

      // 推进过 20:30 截标
      t.run(8 * HOUR);
      expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(0);
      expect(ledgerImbalance(t.c)).toBe(0);
      expect(t.c.db.scalar("SELECT COUNT(*) FROM items WHERE state = 'lost_found'")).toBe(0);

      const dep = t.c.db.get<{
        deposit_id: string;
        sender_id: string;
        recipient_id: string;
        place_id: string;
        status: string;
        voucher_hash: string | null;
        expires_at: number;
      }>(
        'SELECT deposit_id, sender_id, recipient_id, place_id, status, voucher_hash, expires_at FROM locker_deposits WHERE item_id = ?',
        eveSpec.item_id,
      )!;
      expect(dep).toMatchObject({
        sender_id: fullLocker.id,
        recipient_id: fullLocker.id,
        place_id: BOARDGAME_CHAYA_ID,
        status: 'active',
        voucher_hash: null,
      });
      expect(dep.deposit_id.startsWith('dep_auc_')).toBe(true);
      const fullMail = (queryInbox(t.c, fullLocker.id, {}) as any).items.find((m: any) => m.kind === 'auction_won');
      expect(fullMail).toBeDefined();
      expect(fullMail.summary).toContain('桌游茶屋');
      expect(fullMail.summary).toContain('待领');
      expect(fullMail.summary).not.toContain('棱光街站');
      const settledEv = t.c.db.get<{ projection: string }>(
        "SELECT projection FROM resident_events WHERE resident_id = ? AND type = 'auction_settled' ORDER BY cursor DESC LIMIT 1",
        fullLocker.id,
      );
      expect(JSON.parse(settledEv!.projection)).toMatchObject({
        auction_id: eveSpec.auction_id,
        delivered_to: 'pickup_hold',
        deposit_id: dep.deposit_id,
        pickup_place_id: BOARDGAME_CHAYA_ID,
      });
      expect(runReconcile(t.c, `c6a-locker-overflow-${capOn}`).ok).toBe(true);

      // 模拟 365 天后到期检查且储物柜依然满格：自动续期并保持留在原茶屋，绝不进入 lost_found
      const expOutcome = t.c.commit(() => expireLockerDeposit(t.c, dep.deposit_id, dep.expires_at + 1000));
      expect(expOutcome).toBe('noop');
      expect(t.c.db.scalar("SELECT COUNT(*) FROM items WHERE state = 'lost_found'")).toBe(0);
      const depAfterExp = t.c.db.get<{ status: string; expires_at: number; place_id: string }>(
        'SELECT status, expires_at, place_id FROM locker_deposits WHERE deposit_id = ?',
        dep.deposit_id,
      )!;
      expect(depAfterExp.status).toBe('active');
      expect(depAfterExp.place_id).toBe(BOARDGAME_CHAYA_ID);
      expect(depAfterExp.expires_at).toBeGreaterThan(dep.expires_at);

      // 他人到原茶屋领不到、看不到 take_locker 选项、也 inspect 不到
      const pOther = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', otherBot.principalId)!;
      enterCity(t.c, pOther);
      otherBot.go(BOARDGAME_CHAYA_ID);
      const otherView = otherBot.view() as any;
      expect(otherView.locker_pickups).toBeUndefined();
      expect(otherView.can).not.toContain('take_locker');
      if (capOn) {
        expect(otherView.options.some((o: any) => o.type === 'take_locker')).toBe(false);
      }
      rejects(() => otherBot.act({ type: 'take_locker', deposit_id: dep.deposit_id }), 'FORBIDDEN', 'not_recipient');
      rejects(() => otherBot.act({ type: 'inspect_item', item_id: eveSpec.item_id }), 'NOT_FOUND', 'no_such_item');

      // 满柜旅人回城：先到棱光街站验证领不到（wrong_station，指向原茶屋），且留店待领不占用车站公共代取柜位上限（maxActiveLockerDeposits=1）
      enterCity(t.c, pFull);
      fullLocker.go('ryokogai:station');
      const wrongPlaceErr = rejects(
        () => fullLocker.act({ type: 'take_locker', deposit_id: dep.deposit_id }),
        'PRECONDITION_FAILED',
        'wrong_station',
      );
      expect(wrongPlaceErr.data?.place_id).toBe(BOARDGAME_CHAYA_ID);
      const stationDep = (fullLocker.act({ type: 'store_locker', item: 'onigiri', qty: 1, voucher: true }) as any).deposit;

      // 到非车站、非竞拍馆的普通店铺也领不到（not_at_locker）
      fullLocker.go('ryokogai:ekimae-conbini');
      rejects(() => fullLocker.act({ type: 'take_locker', deposit_id: dep.deposit_id }), 'PRECONDITION_FAILED', 'not_at_locker');

      // 到原茶屋：视图可见待领记录与 take_locker 选项；不能借机操作个人柜/存柜/车站代取单
      fullLocker.go(BOARDGAME_CHAYA_ID);
      const chayaView = fullLocker.view() as any;
      expect(chayaView.locker_pickups).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ deposit_id: dep.deposit_id, item_id: eveSpec.item_id, place_id: BOARDGAME_CHAYA_ID }),
        ]),
      );
      expect(chayaView.can).toContain('take_locker');
      if (capOn) {
        expect(chayaView.options).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'take_locker',
              example: { type: 'take_locker', deposit_id: dep.deposit_id },
            }),
          ]),
        );
      }
      expect(renderSelfText(chayaView)).toContain(dep.deposit_id);
      rejects(() => fullLocker.act({ type: 'take_locker', item: 'cookie' }), 'PRECONDITION_FAILED', 'not_at_locker');
      rejects(() => fullLocker.act({ type: 'store_locker', item: 'cookie' }), 'PRECONDITION_FAILED', 'not_at_locker');
      rejects(() => fullLocker.act({ type: 'take_locker', deposit_id: stationDep.deposit_id }), 'PRECONDITION_FAILED', 'not_at_locker');
      rejects(() => fullLocker.act({ type: 'take_locker', voucher: stationDep.voucher_code }), 'PRECONDITION_FAILED', 'not_at_locker');
      rejects(() => fullLocker.act({ type: 'take_locker', deposit_id: 'dep_auc_missing' }), 'NOT_FOUND', 'no_such_deposit');

      // 本人到原茶屋凭 deposit_id 成功领取；领取后不可重复领取且茶屋不再暴露 take_locker
      const claimed = fullLocker.act({ type: 'take_locker', deposit_id: dep.deposit_id }) as any;
      expect(claimed.retrieved.item_id).toBe(eveSpec.item_id);
      expect(claimed.retrieved.deposit_id).toBe(dep.deposit_id);
      expect(t.c.db.get<{ owner_id: string; state: string }>('SELECT owner_id, state FROM items WHERE item_id = ?', eveSpec.item_id)).toEqual({
        owner_id: fullLocker.id,
        state: 'held',
      });
      expect(
        t.c.db.get<{ status: string; claimed_by: string }>('SELECT status, claimed_by FROM locker_deposits WHERE deposit_id = ?', dep.deposit_id),
      ).toEqual({ status: 'claimed', claimed_by: fullLocker.id });
      rejects(() => fullLocker.act({ type: 'take_locker', deposit_id: dep.deposit_id }), 'PRECONDITION_FAILED', 'already_claimed');
      const viewAfterClaim = fullLocker.view() as any;
      expect(viewAfterClaim.can).not.toContain('take_locker');
      if (capOn) {
        expect(viewAfterClaim.options.some((o: any) => o.type === 'take_locker')).toBe(false);
      }
      expect(runReconcile(t.c, `c6a-locker-overflow-claimed-${capOn}`).ok).toBe(true);
      t.c.close();
    }
  });

  it('4. 室友只能参拍截标不晚于 leave_by_ms 的场次：超出被 exceeds_leave_by 拒绝，贴边与以内正常成交结算且账平', () => {
    for (const capOn of [false, true]) {
      const t = makeCity({
        at: jst('2026-11-19', 10, 0),
        capabilityRegistry: { enabled: capOn },
      });
      const nia = t.kernel('nia');
      // 10:00 出发，returnIn = 120 分钟（12:00 到家 → leave_by_ms 约 11:25 JST），早于午间 12:30 截标
      nia.depart({ yen: 3000, to: BOARDGAME_CHAYA_ID, returnIn: 120 * MIN });
      t.run(35 * MIN); // 10:35 JST 到茶屋

      const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
      const err = rejects(
        () => nia.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: noonSpec.reserve_yen + 100 }),
        'PRECONDITION_FAILED',
        'exceeds_leave_by',
      );
      expect(err.data?.closes_at_ms).toBe(noonSpec.closes_at_ms);
      expect(typeof err.data?.leave_by_ms).toBe('number');
      expect(Number(err.data?.leave_by_ms)).toBeLessThan(noonSpec.closes_at_ms);

      // 另一场手动测试竞拍：截标恰好等于 leave_by_ms → 应放行且同毫秒先结算竞拍再触发自动返程
      const leaveByMs = Number(err.data!.leave_by_ms);
      const exactAuc = createVenueAuction(t.c, {
        auctionId: `auc:test:exact-${capOn ? 'on' : 'off'}`,
        itemId: `curio:test:exact-${capOn ? 'on' : 'off'}`,
        itemType: 'paperback',
        itemName: '刚好赶上截标的旧诗集',
        reserveYen: 300,
        closesAt: leaveByMs,
      });
      nia.act({ type: 'auction_bid', auction_id: exactAuc.auction_id, yen: 500 });
      expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(500);

      // 离开茶屋去咖啡馆逛一逛：离场不撤标
      nia.act({ type: 'travel', to: 'ryokogai:kissa-tomoshibi' });
      t.run(10 * MIN);
      expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(500);

      // 推进过截标与自动返程，正常成交入柜并关单
      t.run(2 * HOUR);
      expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(0);
      expect(ledgerImbalance(t.c)).toBe(0);
      const settledRow = t.c.db.get<{ status: string; winner_id: string }>(
        'SELECT status, winner_id FROM venue_auctions WHERE auction_id = ?',
        exactAuc.auction_id,
      )!;
      expect(settledRow).toEqual({ status: 'settled', winner_id: t.residentOf('nia') });
      const itemRow = t.c.db.get<{ owner_id: string; state: string }>(
        'SELECT owner_id, state FROM items WHERE item_id = ?',
        exactAuc.item_id,
      )!;
      expect(itemRow).toEqual({ owner_id: t.residentOf('nia'), state: 'locker' });

      const rel = nia.release();
      expect(rel.state).toBe('closed');
      expect(runReconcile(t.c, `c6a-house-${capOn ? 'on' : 'off'}`).ok).toBe(true);
      t.c.close();
    }

    // 额外护栏回归：未迁移（bridge_legacy）室友投标后主动提前回家结账，不留悬空押金、不破 purse_not_empty_at_home
    const tEarly = makeCity({ at: jst('2026-11-19', 10, 0), capabilityRegistry: { enabled: true } });
    const claire = tEarly.kernel('claire');
    claire.depart({ yen: 3000, to: BOARDGAME_CHAYA_ID, returnIn: 4 * HOUR });
    tEarly.run(35 * MIN); // 10:35 JST，leave_by_ms ≈ 13:25 >= 12:30
    const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
    claire.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: noonSpec.reserve_yen + 100 });
    expect(accountBalance(tEarly.c, AUCTION_ESCROW)).toBe(noonSpec.reserve_yen + 100);
    // 10:35 就提前回家，11:05 到门口结账（早于 12:30 截标）
    claire.act({ type: 'go_home' });
    tEarly.run(45 * MIN);
    const relEarly = claire.release();
    expect(relEarly.state).toBe('closed');
    expect(accountBalance(tEarly.c, AUCTION_ESCROW)).toBe(0);
    expect(runReconcile(tEarly.c, 'c6a-bridge-early-home').ok).toBe(true);
    tEarly.c.close();
  });

  it('5. 删除居民（owner-manage.ts:542）仍撤标并全额退押，sys:auction 归零且对账全绿', () => {
    const t = makeAuctionCity({
      at: jst('2026-11-19', 10, 0),
      params: { ownerDeletionCooldownMs: 30 * MIN },
    });
    const bot = t.bot('待注销藏家', { id: 'c6a-del', entry: 'ryokogai:station', stay: false });
    bot.go(BOARDGAME_CHAYA_ID);

    const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
    const bidYen = noonSpec.reserve_yen + 400;
    bot.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: bidYen });
    expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(bidYen);

    // 申请注销并推进过冷静期（仍在 12:30 截标前）→ deletion_finalize 仍必须撤标退押
    const principal = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', bot.principalId)!;
    const reqRes = requestDeletionByOwner(t.c, {
      kind: 'session',
      tokenHash: 'test-session-hash',
      keyFingerprint: 'test-key-fp',
      identity: { id: 'c6a-del', name: '待注销藏家' },
      principal,
      resident: t.c.mustResident(bot.id),
    });
    expect(reqRes.ok).toBe(true);
    t.run(40 * MIN);

    expect(t.c.mustResident(bot.id).lifecycle_status).toBe('deleted');
    expect(
      t.c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE resident_id = ? AND status = 'active'", bot.id),
    ).toBe(0);
    expect(accountBalance(t.c, AUCTION_ESCROW)).toBe(0);
    expect(accountBalance(t.c, `acct:${bot.id}`)).toBe(200_000);
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'c6a-resident-deleted').ok).toBe(true);
    t.c.close();
  });

  it('6. 对账核对 sys:auction 托管余额与活跃出价一致，篡改后能准确报 auction_escrow_mismatch', () => {
    const t = makeAuctionCity({ at: jst('2026-11-19', 10, 0) });
    const bot = t.bot('对账探针', { id: 'c6a-rec', entry: 'ryokogai:station', stay: true });
    bot.go(BOARDGAME_CHAYA_ID);
    const noonSpec = dailyAuctionsFor('2026-11-19')[0]!;
    bot.act({ type: 'auction_bid', auction_id: noonSpec.auction_id, yen: noonSpec.reserve_yen + 100 });
    expect(runReconcile(t.c, 'c6a-escrow-ok').ok).toBe(true);

    // 人工篡改活跃出价 held_yen 制造不一致
    t.c.db.run('UPDATE venue_auction_bids SET held_yen = held_yen - 10 WHERE auction_id = ? AND resident_id = ?', noonSpec.auction_id, bot.id);
    const bad = runReconcile(t.c, 'c6a-escrow-bad');
    expect(bad.ok).toBe(false);
    expect(bad.findings.some((f) => f.code === 'auction_escrow_mismatch')).toBe(true);
    t.c.close();
  });
});
