/**
 * 晴空都 V2.1（#756 / AD-1）：能力注册表、地点能力声明、储物 scope 分离与新旧逐字节对拍测试。
 *
 * 覆盖：
 *  1. catalog 地点能力声明全量审计（棱光街、云港、日和坂含 V2.0b 11 处与浮光川河岸，零挂载 V2 预留能力）；
 *  2. 能力注册表 24 个动作定义契约、默认开关 false、preflight 纯只读无副作用、储物 station/home 隔离、
 *     do/go_home 受众隐藏与 owner_principal_restricted 守卫；
 *  3. 新旧对拍（city.capabilityRegistry.enabled = false vs true）：
 *     - 全部 24 个动作各至少成功执行 1 次；
 *     - 全部 44 个现有 PRECONDITION_FAILED 细分原因各至少触发 1 次；
 *     - 每次调用的回执 JSON、错误 code / reason / message / envelope / JSON、钱包余额与账本流水逐字节一致。
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { localToUtc } from '../../src/core/time.js';
import {
  ACTION_DEFS,
  ACTION_REGISTRY,
  BOARDGAME_CHAYA_ID,
  CityError,
  HOUSE_ENTRANCE,
  PLACES,
  TRACE_SPOTS,
  applyWeather,
  bookCornerMode,
  cityCommand,
  createCity,
  createOwnerPrincipal,
  createVenueAuction,
  executeLockerByScope,
  findCapability,
  findGoodAtPlace,
  getActionDef,
  goodsForPlace,
  isTraceSpot,
  leaveCity,
  ledgerImbalance,
  lockerScopeAt,
  place,
  placeHasAnyCapability,
  placeHasCapability,
  placesWithCapability,
  preflightLockerByScope,
  publicPlaces,
  resolveCityParams,
  runReconcile,
  traceSpotLabel,
  validateCatalog,
  type CapabilityKind,
  type CityService,
} from '../../src/city/index.js';
import { COOKIE, HOUR, KISSA, MIN, T0, makeCity, rejects, type Bot, type CityTest, type CityTestOpts, type FakeKernel } from './helpers.js';

const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const ALL_24_ACTIONS = [
  'travel',
  'say',
  'buy',
  'consume',
  'give',
  'read_item',
  'inspect_item',
  'drift_book',
  'take_book',
  'store_locker',
  'take_locker',
  'stamp_station',
  'leave_trace',
  'update_profile',
  'feedback',
  'do',
  'go_home',
  'open_table',
  'join_table',
  'start_table',
  'game_act',
  'leave_table',
  'auction_bid',
  'auction_view',
] as const;

const ALL_PRECONDITION_REASONS = [
  'in_transit',
  'already_here',
  'transit_closed_night',
  'place_closed',
  'place_closed_rain',
  'place_full',
  'last_train_cutoff',
  'insufficient_funds',
  'return_fare_reserved',
  'no_such_good',
  'not_enough_items',
  'not_edible',
  'not_here',
  'item_borrowed',
  'not_at_locker',
  'not_storable',
  'carried_from_home',
  'locker_full',
  'locker_deposit_limit',
  'voucher_required',
  'already_claimed',
  'voucher_expired',
  'wrong_station',
  'not_readable',
  'not_at_book_corner',
  'not_driftable',
  'not_annotated',
  'not_at_stamp_desk',
  'not_at_trace_spot',
  'house_profile_managed',
  'name_taken',
  'activity_not_available',
  'not_in_city',
  'not_at_venue',
  'already_seated',
  'table_not_forming',
  'table_full',
  'not_seated',
  'player_not_at_venue',
  'cannot_start_table',
  'table_not_running',
  'no_seat',
  'auction_closed',
  'already_bid',
] as const;

const RESERVED_V2_CAPABILITIES: readonly CapabilityKind[] = [];

// ───────────────────────── 新旧双实例对拍器 ─────────────────────────

interface DualBot {
  readonly off: Bot;
  readonly on: Bot;
}

interface DualKernel {
  readonly off: FakeKernel;
  readonly on: FakeKernel;
}

function walletAndLedgerSnapshot(c: CityService): string {
  const accounts = c.db.all('SELECT account_id, balance, held FROM accounts ORDER BY account_id');
  const txs = c.db.all('SELECT cause_key, kind, label, visit_id, created_at FROM ledger_transactions ORDER BY transaction_id');
  const entries = c.db.all(
    `SELECT e.account_id, e.delta, t.cause_key
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
     ORDER BY e.entry_id`,
  );
  return JSON.stringify({ accounts, txs, entries });
}

class DualCity {
  readonly off: CityTest;
  readonly on: CityTest;
  private reqSeq = 0;

  constructor(
    opts: Omit<CityTestOpts, 'capabilityRegistry'>,
    private readonly coveredActions: Set<string>,
    private readonly coveredReasons: Set<string>,
  ) {
    this.off = makeCity({ ...opts, capabilityRegistry: { enabled: false }, housing: { enabled: false }, activities: { enabled: false } });
    this.on = makeCity({ ...opts, capabilityRegistry: { enabled: true }, housing: { enabled: false }, activities: { enabled: false } });
    expect(this.off.c.capabilityRegistryEnabled).toBe(false);
    expect(this.on.c.capabilityRegistryEnabled).toBe(true);
  }

  run(ms: number): void {
    this.off.run(ms);
    this.on.run(ms);
  }

  bot(name: string, opts: { id?: string; entry?: string; stay?: boolean } = {}): DualBot {
    return {
      off: this.off.bot(name, opts),
      on: this.on.bot(name, opts),
    };
  }

  kernel(actorId: string): DualKernel {
    return {
      off: this.off.kernel(actorId),
      on: this.on.kernel(actorId),
    };
  }

  depart(
    k: DualKernel,
    o: { yen: number; items?: (typeof COOKIE)[]; to: string; returnIn?: number; visitId?: string },
  ): void {
    const rOff = k.off.depart(o);
    const rOn = k.on.depart(o);
    expect(JSON.stringify(rOn)).toBe(JSON.stringify(rOff));
  }

  assertWalletsAndLedgerIdentical(): void {
    expect(ledgerImbalance(this.off.c)).toBe(0);
    expect(ledgerImbalance(this.on.c)).toBe(0);
    expect(walletAndLedgerSnapshot(this.on.c)).toBe(walletAndLedgerSnapshot(this.off.c));
  }

  /** 执行外部 bot 动作并逐字节对拍回执、错误信封与钱包账本流水。 */
  act(b: DualBot, action: Record<string, unknown>, expectFail?: { code: string; reason?: string }): any {
    const reqId = `parity-bot-${++this.reqSeq}`;
    let resOff: unknown;
    let resOn: unknown;
    let errOff: unknown;
    let errOn: unknown;

    try {
      resOff = b.off.act(action, reqId);
    } catch (e) {
      errOff = e;
    }
    try {
      resOn = b.on.act(action, reqId);
    } catch (e) {
      errOn = e;
    }

    if (errOff || errOn) {
      if (!errOff || !errOn) {
        throw new Error(
          `新旧实现结果不一致（${String(action.type)}）：off=${errOff ? String(errOff) : JSON.stringify(resOff)}, on=${errOn ? String(errOn) : JSON.stringify(resOn)}`,
        );
      }
      expect(errOff).toBeInstanceOf(CityError);
      expect(errOn).toBeInstanceOf(CityError);
      const eo = errOff as CityError;
      const en = errOn as CityError;
      expect(en.code).toBe(eo.code);
      expect(en.reason).toBe(eo.reason);
      expect(en.message).toBe(eo.message);
      expect(JSON.stringify(en.toEnvelope())).toBe(JSON.stringify(eo.toEnvelope()));
      expect(JSON.stringify(en.toJSON())).toBe(JSON.stringify(eo.toJSON()));
      if (expectFail) {
        expect(eo.code).toBe(expectFail.code);
        if (expectFail.reason !== undefined) expect(eo.reason).toBe(expectFail.reason);
      } else {
        throw new Error(`期望动作 ${String(action.type)} 成功，但双端均报错：${eo.code}/${eo.reason ?? ''} ${eo.message}`);
      }
      if (eo.code === 'PRECONDITION_FAILED' && eo.reason) {
        this.coveredReasons.add(eo.reason);
      }
      this.assertWalletsAndLedgerIdentical();
      return null;
    }

    if (expectFail) {
      throw new Error(`期望失败 ${expectFail.code}/${expectFail.reason ?? ''}，但动作 ${String(action.type)} 成功了`);
    }
    expect(JSON.stringify(resOn)).toBe(JSON.stringify(resOff));
    if (typeof action.type === 'string') this.coveredActions.add(action.type);
    this.assertWalletsAndLedgerIdentical();
    return resOff;
  }

  /** 执行桥上室友动作并逐字节对拍回执、错误信封、钱包账本流水与 outbox。 */
  kernelAct(k: DualKernel, action: Record<string, unknown>, expectFail?: { code: string; reason?: string }): any {
    const reqId = `parity-house-${++this.reqSeq}`;
    let resOff: unknown;
    let resOn: unknown;
    let errOff: unknown;
    let errOn: unknown;

    try {
      resOff = k.off.act(action, reqId);
    } catch (e) {
      errOff = e;
    }
    try {
      resOn = k.on.act(action, reqId);
    } catch (e) {
      errOn = e;
    }

    if (errOff || errOn) {
      if (!errOff || !errOn) {
        throw new Error(
          `新旧桥接结果不一致（${String(action.type)}）：off=${errOff ? String(errOff) : JSON.stringify(resOff)}, on=${errOn ? String(errOn) : JSON.stringify(resOn)}`,
        );
      }
      expect(errOff).toBeInstanceOf(CityError);
      expect(errOn).toBeInstanceOf(CityError);
      const eo = errOff as CityError;
      const en = errOn as CityError;
      expect(en.code).toBe(eo.code);
      expect(en.reason).toBe(eo.reason);
      expect(en.message).toBe(eo.message);
      expect(JSON.stringify(en.toEnvelope())).toBe(JSON.stringify(eo.toEnvelope()));
      expect(JSON.stringify(en.toJSON())).toBe(JSON.stringify(eo.toJSON()));
      if (expectFail) {
        expect(eo.code).toBe(expectFail.code);
        if (expectFail.reason !== undefined) expect(eo.reason).toBe(expectFail.reason);
      } else {
        throw new Error(`期望动作 ${String(action.type)} 成功，但双端均报错：${eo.code}/${eo.reason ?? ''} ${eo.message}`);
      }
      if (eo.code === 'PRECONDITION_FAILED' && eo.reason) {
        this.coveredReasons.add(eo.reason);
      }
      this.assertWalletsAndLedgerIdentical();
      return null;
    }

    if (expectFail) {
      throw new Error(`期望桥接失败 ${expectFail.code}/${expectFail.reason ?? ''}，但动作 ${String(action.type)} 成功了`);
    }
    expect(JSON.stringify(resOn)).toBe(JSON.stringify(resOff));
    expect(JSON.stringify(this.on.outbox(k.on.visitId))).toBe(JSON.stringify(this.off.outbox(k.off.visitId)));
    if (typeof action.type === 'string') this.coveredActions.add(action.type);
    this.assertWalletsAndLedgerIdentical();
    return resOff;
  }

  /** 同步移动外部 bot 并在到达后继续。 */
  go(b: DualBot, to: string): void {
    const r = this.act(b, { type: 'travel', to });
    this.run(r.trip.ends_at_ms - this.off.clock.t);
  }

  close(): void {
    expect(runReconcile(this.off.c, 'parity').ok).toBe(true);
    expect(runReconcile(this.on.c, 'parity').ok).toBe(true);
    this.off.c.close();
    this.on.c.close();
  }
}

// ───────────────────────── 1. 目录地点能力声明审计 ─────────────────────────

describe('晴空都 V2.1：地点能力声明（AD-1）', () => {
  it('全部地点均声明 capabilities，且未挂载任何 V2 预留能力', () => {
    expect(validateCatalog()).toEqual([]);

    // 公开地点（棱光街 9 + 云港 9 + 日和坂 17 = 35）+ 小屋门口 + 14 个隐藏私有房间
    expect(publicPlaces()).toHaveLength(35);
    expect(PLACES.length).toBeGreaterThanOrEqual(50);

    for (const p of PLACES) {
      expect(Array.isArray(p.capabilities)).toBe(true);
      // V2 预留能力类型仅定义类型，不挂载任何地点
      for (const reserved of RESERVED_V2_CAPABILITIES) {
        expect(placeHasCapability(p, reserved)).toBe(false);
      }
      // 有商品表的地点必然声明 shop 能力
      if (p.goods.length > 0) {
        expect(placeHasCapability(p, 'shop')).toBe(true);
      }
    }

    // 小屋门口不挂载公共场所能力
    expect(place(HOUSE_ENTRANCE)!.capabilities).toEqual([]);
  });

  it('三座车站、栞堂、桌游茶屋、5 处留痕点与 V2.0b 日和坂 11 处能力声明完整准确', () => {
    // 1) 三座开放车站均声明 vending + locker(station) + stamp_desk + book_corner(drift)
    for (const stId of ['hiyorizaka:station', 'ryokogai:station', 'kumominato:station']) {
      const p = place(stId)!;
      expect(placeHasCapability(p, 'vending')).toBe(true);
      expect(lockerScopeAt(p)).toBe('station');
      expect(placeHasCapability(p, 'stamp_desk')).toBe(true);
      expect(bookCornerMode(p)).toBe('drift');
      // 售货机商品通过 vending 能力解析
      expect(goodsForPlace(p).length).toBeGreaterThan(0);
      expect(findGoodAtPlace(stId, 'green_tea')).toBeDefined();
    }

    // 2) 栞堂：shop + book_corner(shelf) + trace_spot
    const shiorido = place('ryokogai:shiorido')!;
    expect(placeHasCapability(shiorido, 'shop')).toBe(true);
    expect(bookCornerMode(shiorido)).toBe('shelf');
    expect(findCapability(shiorido, 'trace_spot')?.label).toBe('荐书黑板');

    // 3) 桌游茶屋：game_tables + auction_house
    const chaya = place(BOARDGAME_CHAYA_ID)!;
    expect(findCapability(chaya, 'game_tables')?.games).toEqual(['liars_dice', 'color_chain']);
    expect(placeHasCapability(chaya, 'auction_house')).toBe(true);

    // 4) 5 处留痕点从 trace_spot 能力派生且保持规范顺序（含浮光川河岸）
    expect(TRACE_SPOTS.map((s) => s.placeId)).toEqual([
      'ryokogai:kissa-tomoshibi',
      'ryokogai:shiorido',
      'kumominato:muginohi',
      'kumominato:southern-terrace',
      'hiyorizaka:fukogawa-riverbank',
    ]);
    expect(placesWithCapability('trace_spot').map((x) => x.place.id).sort()).toEqual(TRACE_SPOTS.map((s) => s.placeId).sort());
    for (const spot of TRACE_SPOTS) {
      expect(isTraceSpot(spot.placeId)).toBe(true);
      expect(traceSpotLabel(spot.placeId)).toBe(findCapability(place(spot.placeId), 'trace_spot')?.label);
    }
    expect(isTraceSpot('ryokogai:station')).toBe(false);

    // 5) V2.0b 日和坂 11 处 + 浮光川河岸能力声明
    const hiyorizakaShops = [
      'hiyorizaka:bookshop',
      'hiyorizaka:shotengai',
      'hiyorizaka:bakery',
      'hiyorizaka:ramen-shop',
      'hiyorizaka:sento',
      'hiyorizaka:supermarket',
      'hiyorizaka:konbini',
      'hiyorizaka:cafe',
    ];
    for (const id of hiyorizakaShops) {
      expect(placeHasCapability(place(id), 'shop')).toBe(true);
      expect(placeHasAnyCapability(place(id), ['shop', 'vending'])).toBe(true);
    }
    for (const id of ['hiyorizaka:park', 'hiyorizaka:shrine', 'hiyorizaka:library']) {
      expect(place(id)!.capabilities.map((cap) => cap.kind)).toEqual(['activities']);
    }
    expect(findCapability(place('hiyorizaka:fukogawa-riverbank'), 'trace_spot')?.label).toBe('河堤木牌');
  });
});

// ───────────────────────── 2. 注册表契约、默认开关、只读预检与储物隔离 ─────────────────────────

describe('晴空都 V2.1：能力注册表契约、储物 scope 隔离与权限边界', () => {
  it('开关 city.capabilityRegistry.enabled 默认为 false', () => {
    expect(resolveCityParams({}).capabilityRegistryEnabled).toBe(false);
    expect(loadConfig(undefined, {}).city.capabilityRegistry.enabled).toBe(false);
    const c = createCity({ dbPath: ':memory:', fetchWeather: null });
    try {
      expect(c.capabilityRegistryEnabled).toBe(false);
    } finally {
      c.close();
    }
  });

  it('ACTION_REGISTRY 精确注册全部 76 个动作，全局动作不设 needs，文档与结构齐全', () => {
    const all76 = [
      'xmas_date',
      ...ALL_24_ACTIONS,
      'get_phone_number', 'collect_start_fund',
      'file_report',
      'appeal_case',
      'propose_civic',
      'vote_civic',
      'host_salon',
      'join_salon',
      'leave_salon',
      'bind_booklet',
      'write_letter',
      'set_social',
      'propose_meet',
      'accept_meet',
      'decline_meet',
      'cancel_meet',
      'stop_activity',
      'work',
      'craft',
      'deliver_order',
      'consign',
      'take_shelf',
      'offer',
      'accept_offer',
      'decline_offer',
      'cancel_offer',
      'move_in',
      'move_home',
      'place_item',
      'remove_item',
      'set_doorplate',
      'look',
      'knock',
      'leave_note',
      'chronicle_note',
      'xmas_post', 'micro_choose',
      'talk_npc',
      'bank_deposit', 'bank_withdraw', 'donate_civic',
      'bank_borrow', 'bank_repay',
      'escrow_post', 'escrow_claim', 'escrow_confirm', 'escrow_cancel',
      'leave_treat', 'claim_treat', 'region_join',
      'unpack_bundle', 'wear_outfit',
    ];
    expect(ACTION_DEFS).toHaveLength(76);
    expect(ACTION_REGISTRY.size).toBe(76);
    expect(ACTION_DEFS.map((d) => d.type).sort()).toEqual([...all76].sort());
    expect(getActionDef('work')!.needs).toBe('workplace');
    expect(getActionDef('craft')!.needs).toBe('workbench');
    expect(getActionDef('deliver_order')!.needs).toBe('commission_board');
    expect(getActionDef('consign')!.needs).toBe('consignment');
    expect(getActionDef('take_shelf')!.needs).toEqual(['consignment', 'book_corner']);

    for (const type of all76) {
      const def = getActionDef(type);
      expect(def).toBeDefined();
      expect(def!.doc.summary.trim().length).toBeGreaterThan(0);
      expect(typeof def!.doc.example).toBe('object');
      expect(typeof def!.input.parse).toBe('function');
      expect(typeof def!.preflight).toBe('function');
      expect(typeof def!.execute).toBe('function');
    }

    // 全局动作不设 needs
    for (const globalType of ['auction_view', 'feedback', 'file_report', 'appeal_case', 'propose_civic', 'vote_civic', 'host_salon', 'join_salon', 'leave_salon', 'bind_booklet', 'set_social', 'propose_meet', 'accept_meet', 'decline_meet', 'cancel_meet', 'micro_choose', 'update_profile', 'inspect_item', 'travel', 'say', 'consume', 'give', 'read_item', 'leave_table', 'go_home', 'do', 'stop_activity', 'offer', 'accept_offer', 'decline_offer', 'cancel_offer', 'unpack_bundle', 'wear_outfit', 'bank_borrow', 'bank_repay', 'escrow_post', 'escrow_claim', 'escrow_confirm', 'escrow_cancel']) {
      expect(getActionDef(globalType)!.needs).toBeUndefined();
    }
    // 能力门控动作精确声明 needs
    expect(getActionDef('buy')!.needs).toEqual(['shop', 'vending']);
    expect(getActionDef('drift_book')!.needs).toBe('book_corner');
    expect(getActionDef('take_book')!.needs).toBe('book_corner');
    expect(getActionDef('store_locker')!.needs).toBe('locker');
    expect(getActionDef('take_locker')!.needs).toBe('locker');
    expect(getActionDef('stamp_station')!.needs).toBe('stamp_desk');
    expect(getActionDef('leave_trace')!.needs).toBe('trace_spot');
    expect(getActionDef('open_table')!.needs).toBe('game_tables');
    expect(getActionDef('join_table')!.needs).toBe('game_tables');
    expect(getActionDef('start_table')!.needs).toBe('game_tables');
    expect(getActionDef('game_act')!.needs).toBe('game_tables');
    expect(getActionDef('auction_bid')!.needs).toBe('auction_house');
    expect(getActionDef('look')!.needs).toBe('doorstep');
    expect(getActionDef('knock')!.needs).toBe('doorstep');
    expect(getActionDef('leave_note')!.needs).toBe('doorstep');
    expect(getActionDef('write_letter')!.needs).toBe('postbox');
  });

  it('preflight 严格纯只读：不写库、不生成竞拍场次/订单/行程、不消耗随机源', () => {
    const t = makeCity({ capabilityRegistry: { enabled: true }, params: { tracesEnabled: true } });
    const bot = t.bot('只读探针', { entry: 'ryokogai:station', stay: true });
    bot.go(BOARDGAME_CHAYA_ID);
    // 清空自动生成的每日竞拍，验证 auction_bid.preflight 走 previewDailyAuctionAt 而不写表
    t.c.db.run('DELETE FROM venue_auctions');
    t.c.db.run("DELETE FROM scheduled_jobs WHERE kind = 'venue_auction_settle'");

    const countState = () => ({
      auctions: t.c.db.scalar('SELECT COUNT(*) FROM venue_auctions'),
      orders: t.c.db.scalar('SELECT COUNT(*) FROM orders'),
      trips: t.c.db.scalar('SELECT COUNT(*) FROM trips'),
      traces: t.c.db.scalar('SELECT COUNT(*) FROM place_traces'),
      rates: t.c.db.scalar('SELECT COUNT(*) FROM rate_log'),
      txs: t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions'),
      jobs: t.c.db.scalar('SELECT COUNT(*) FROM scheduled_jobs'),
    });

    const before = countState();
    const who = t.c.mustResident(bot.id);
    const ctx = { city: t.c, at: t.clock.t, visit: null, subject: who.resident_id };

    expect(getActionDef('auction_bid')!.preflight(ctx, who, { auction_id: '', rawYen: 500 })).toEqual([]);
    expect(getActionDef('open_table')!.preflight(ctx, who, { game: 'liars_dice', options: {} })).toEqual([]);
    expect(getActionDef('travel')!.preflight(ctx, who, { to: KISSA })).toEqual([]);
    expect(getActionDef('say')!.preflight(ctx, who, { text: '你好' })).toEqual([]);
    expect(getActionDef('buy')!.preflight(ctx, who, { sku: 'coffee', rawQty: 1 })).toHaveLength(1);
    expect(getActionDef('leave_trace')!.preflight(ctx, who, { text: '你好', reply_to: undefined })).toHaveLength(1);

    expect(countState()).toEqual(before);

    // 验证 start_table.preflight() 直接调用命中 cannot_start_table 时同样严格只读且绝不消耗随机源
    const refCity = makeCity({ seed: 'preflight-rng-parity', capabilityRegistry: { enabled: true } });
    const probeCity = makeCity({ seed: 'preflight-rng-parity', capabilityRegistry: { enabled: true } });
    const refBot = refCity.bot('探针A', { id: 'pf1', entry: 'ryokogai:station', stay: true });
    const probeBot = probeCity.bot('探针A', { id: 'pf1', entry: 'ryokogai:station', stay: true });
    refBot.go(BOARDGAME_CHAYA_ID);
    probeBot.go(BOARDGAME_CHAYA_ID);
    refBot.act({ type: 'open_table', game: 'liars_dice' });
    const probeTbl = probeBot.act({ type: 'open_table', game: 'liars_dice' });
    const probeWho = probeCity.c.mustResident(probeBot.id);
    const probeBlockers = getActionDef('start_table')!.preflight(
      { city: probeCity.c, at: probeCity.clock.t, visit: null, subject: probeWho.resident_id },
      probeWho,
      { table_id: probeTbl.table_id },
    );
    expect(probeBlockers[0]?.reason).toBe('cannot_start_table');
    // preflight 未消耗随机源：两个同种子实例的下一次 ID 分配仍完全一致
    expect(probeCity.c.id('vg')).toBe(refCity.c.id('vg'));
    refCity.c.close();
    probeCity.c.close();
    t.c.close();
  });

  it('储物按 locker.scope 完全隔离：home 储物箱与 station 车站柜互不串线', () => {
    // 该用例专门验证住处开关关闭时 home 作用域走 V2.1 隔离分支（住处开启后的储物箱测试见 v2-2-housing-door.test.ts）
    const t = makeCity({ capabilityRegistry: { enabled: true }, housing: { enabled: false } });
    const bot = t.bot('储物客', { entry: 'ryokogai:station', stay: true });
    const who = t.c.mustResident(bot.id);
    const ctx = { city: t.c, at: t.clock.t, visit: null, subject: who.resident_id };

    // home 分支禁止代取凭条/受托人，不碰 locker_deposits
    const bStoreVoucher = preflightLockerByScope('home', 'store', ctx, who, 'home:room-test', {
      item_id: '',
      item: 'notebook',
      rawQty: 1,
      rawRecipientId: undefined,
      rawVoucher: true,
    });
    expect(bStoreVoucher[0]).toMatchObject({ reason: 'home_locker_no_voucher', code: 'BAD_REQUEST' });

    const bStoreRecipient = preflightLockerByScope('home', 'store', ctx, who, 'home:room-test', {
      item_id: '',
      item: 'notebook',
      rawQty: 1,
      rawRecipientId: bot.id,
      rawVoucher: undefined,
    });
    expect(bStoreRecipient[0]).toMatchObject({ reason: 'home_locker_no_voucher', code: 'BAD_REQUEST' });

    const bStorePlain = preflightLockerByScope('home', 'store', ctx, who, 'home:room-test', {
      item_id: '',
      item: 'notebook',
      rawQty: 1,
      rawRecipientId: undefined,
      rawVoucher: undefined,
    });
    expect(bStorePlain[0]).toMatchObject({ reason: 'home_locker_unavailable' });

    const bTakeVoucher = preflightLockerByScope('home', 'take', ctx, who, 'home:room-test', {
      voucher: 'ABC123',
      deposit_id: '',
      item_id: '',
      item: '',
      rawQty: 1,
    });
    expect(bTakeVoucher[0]).toMatchObject({ reason: 'home_locker_no_voucher', code: 'BAD_REQUEST' });

    const bTakePlain = preflightLockerByScope('home', 'take', ctx, who, 'home:room-test', {
      voucher: '',
      deposit_id: '',
      item_id: '',
      item: 'notebook',
      rawQty: 1,
    });
    expect(bTakePlain[0]).toMatchObject({ reason: 'home_locker_unavailable' });

    rejects(
      () =>
        executeLockerByScope('home', 'store', ctx, who, 'home:room-test', {
          item_id: '',
          item: 'notebook',
          rawQty: 1,
          rawRecipientId: undefined,
          rawVoucher: undefined,
        }),
      'PRECONDITION_FAILED',
      'home_locker_unavailable',
    );
    rejects(
      () =>
        executeLockerByScope('home', 'take', ctx, who, 'home:room-test', {
          voucher: '',
          deposit_id: '',
          item_id: '',
          item: 'notebook',
          rawQty: 1,
        }),
      'PRECONDITION_FAILED',
      'home_locker_unavailable',
    );

    // station 分支正常检查车站储物柜（空手报 not_enough_items，绝不串到 home）
    const bStation = preflightLockerByScope('station', 'store', ctx, who, 'ryokogai:station', {
      item_id: '',
      item: 'notebook',
      rawQty: 1,
      rawRecipientId: undefined,
      rawVoucher: undefined,
    });
    expect(bStation[0]).toMatchObject({ reason: 'not_enough_items' });
    t.c.close();
  });

  it('do / go_home 对外部 bot 报错不可见，owner_principal_restricted 在新旧实现下逐字节一致', () => {
    for (const enabled of [false, true]) {
      const t = makeCity({ capabilityRegistry: { enabled }, housing: { enabled: false }, activities: { enabled: false }, ownerDates: { enabled: true } });
      const ext = t.bot('访客甲', { entry: 'ryokogai:station', stay: true });

      const errDo = rejects(() => ext.act({ type: 'do', activity: 'stroll' }), 'BAD_REQUEST', 'unknown_action');
      const errHome = rejects(() => ext.act({ type: 'go_home' }), 'BAD_REQUEST', 'unknown_action');
      expect(errDo.message).not.toMatch(/\bdo\b/);
      expect(errDo.message).not.toContain('go_home');
      expect(errHome.message).toBe(errDo.message);

      // 主人桥接身份走公开动作入口一律 FORBIDDEN / owner_principal_restricted
      const owner = createOwnerPrincipal(t.c, {
        request_id: 'owner-guard-req',
        display_name: '测试主人',
        resident_ids: [ext.id],
      });
      const errOwner = rejects(
        () => cityCommand(t.c, owner.owner_id, 'owner-act-1', { type: 'say', text: 'hello' }),
        'FORBIDDEN',
        'owner_principal_restricted',
      );
      expect(errOwner.message).toBe('主人桥接身份不能通过公开动作接口行动。');
      t.c.close();
    }
  });
});

// ───────────────────────── 3. 全量新旧对拍（24 动作 + 44 个 PRECONDITION_FAILED） ─────────────────────────

describe('晴空都 V2.1：新旧实现逐字节对拍（24 动作全覆盖 + 全量 PRECONDITION_FAILED）', () => {
  const coveredActions = new Set<string>();
  const coveredReasons = new Set<string>();

  it('对拍 1：旅行、营业时间、夜班停运、雨天关闭、满员、说话、消费、赠送、读书、查看、二手书架/漂流角、盖章、留痕、资料与反馈', () => {
    const dual = new DualCity(
      { at: T0, seed: 'parity-core-1', params: { tracesEnabled: true, maxPresentExternal: 40 } },
      coveredActions,
      coveredReasons,
    );
    const a = dual.bot('对拍甲', { id: 'p1', entry: 'ryokogai:station', stay: true });
    const b = dual.bot('对拍乙', { id: 'p2', entry: 'ryokogai:station', stay: true });

    // travel: already_here & no_such_place & ambiguous_place
    dual.act(a, { type: 'travel', to: 'ryokogai:station' }, { code: 'PRECONDITION_FAILED', reason: 'already_here' });
    dual.act(a, { type: 'travel', to: 'no:such-place' }, { code: 'NOT_FOUND', reason: 'no_such_place' });

    // stamp_station 在车站成功（首次 + 幂等重复）
    dual.act(a, { type: 'stamp_station' });
    dual.act(a, { type: 'stamp_station' });

    // leave_trace 在非留痕点（车站）报 not_at_trace_spot
    dual.act(a, { type: 'leave_trace', text: '车站不能留痕' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_trace_spot' });

    // buy：车站售货机（vending 能力）
    dual.act(a, { type: 'buy', sku: 'green_tea', qty: 1 });
    dual.act(a, { type: 'buy', sku: 'nonexistent_sku' }, { code: 'PRECONDITION_FAILED', reason: 'no_such_good' });

    // 走到灯火喫茶途中测 in_transit
    dual.act(a, { type: 'travel', to: KISSA });
    dual.act(a, { type: 'say', text: '路上说话' }, { code: 'PRECONDITION_FAILED', reason: 'in_transit' });
    dual.act(a, { type: 'buy', sku: 'coffee' }, { code: 'PRECONDITION_FAILED', reason: 'in_transit' });
    dual.run(10 * MIN);

    // say + give (not_here)
    dual.act(a, { type: 'say', text: '灯火喫茶早安' });
    dual.act(a, { type: 'give', to: b.off.id, item: 'green_tea' }, { code: 'PRECONDITION_FAILED', reason: 'not_here' });

    // 非车站地点测 not_at_locker / not_at_book_corner / not_at_stamp_desk
    dual.act(a, { type: 'store_locker', item: 'green_tea' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_locker' });
    dual.act(a, { type: 'take_locker', item: 'green_tea' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_locker' });
    dual.act(a, { type: 'drift_book', item: 'paperback' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_book_corner' });
    dual.act(a, { type: 'take_book', item_id: 'it_none' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_book_corner' });
    dual.act(a, { type: 'stamp_station' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_stamp_desk' });

    // leave_trace（留痕 + 回复）
    const trace1 = dual.act(a, { type: 'leave_trace', text: '靠窗的咖啡香气很温柔。' });
    // b 也来喫茶并互赠、消费、回复
    dual.go(b, KISSA);
    dual.act(b, { type: 'leave_trace', text: '同感，今天雨前很安静。', reply_to: trace1.trace_id });

    // buy 咖啡 & 饼干，consume 咖啡 & 测 not_enough_items / insufficient_funds
    dual.act(a, { type: 'buy', sku: 'coffee', qty: 1 });
    dual.act(a, { type: 'consume', item: 'coffee', qty: 1 });
    dual.act(a, { type: 'consume', item: 'cookie', qty: 2 }, { code: 'PRECONDITION_FAILED', reason: 'not_enough_items' });
    dual.act(a, { type: 'give', to: b.off.id, item: 'green_tea', qty: 1 });

    // 去栞堂：买文库本与明信片，测 not_edible / not_readable / read_item / inspect_item / drift_book / take_book
    dual.go(a, 'ryokogai:shiorido');
    dual.go(b, 'ryokogai:shiorido');
    dual.act(a, { type: 'buy', sku: 'paperback', qty: 2 });
    dual.act(a, { type: 'buy', sku: 'postcard', qty: 1 });
    dual.act(a, { type: 'consume', item: 'postcard' }, { code: 'PRECONDITION_FAILED', reason: 'not_edible' });
    dual.act(a, { type: 'read_item', item: 'postcard', note: '不行' }, { code: 'PRECONDITION_FAILED', reason: 'not_readable' });
    dual.act(a, { type: 'drift_book', item: 'postcard' }, { code: 'PRECONDITION_FAILED', reason: 'not_driftable' });
    dual.act(a, { type: 'drift_book', item: 'paperback' }, { code: 'PRECONDITION_FAILED', reason: 'not_annotated' });

    // read_item 写扉页批注，再 inspect_item（分页 + 单件），再 drift_book（shelf 模式卖出收款）与 take_book（shelf 模式买入）
    const readRes = dual.act(a, { type: 'read_item', item: 'paperback', title: '晴空手记', note: '在栞堂窗边读完。' });
    dual.act(a, { type: 'inspect_item', scope: 'held', offset: 0, limit: 10 });
    dual.act(a, { type: 'inspect_item', item_id: readRes.item.item_id });
    const shelfRes = dual.act(a, { type: 'drift_book', item_id: readRes.item.item_id, note: '留给下一位读者。' });
    dual.act(b, { type: 'take_book', item_id: shelfRes.item.item_id });

    // 漂流模式（车站 book_corner mode=drift）
    dual.go(b, 'ryokogai:station');
    dual.go(a, 'ryokogai:station');
    const driftRes = dual.act(b, { type: 'drift_book', item_id: shelfRes.item.item_id, note: '从站厅继续漂流。' });
    dual.act(a, { type: 'take_book', item_id: driftRes.item.item_id });

    // 借来物品禁止赠送（item_borrowed）
    dual.off.c.db.run('UPDATE items SET borrowed_from = ? WHERE item_id = ?', b.off.id, driftRes.item.item_id);
    dual.on.c.db.run('UPDATE items SET borrowed_from = ? WHERE item_id = ?', b.on.id, driftRes.item.item_id);
    dual.act(a, { type: 'give', to: b.off.id, item_id: driftRes.item.item_id }, { code: 'PRECONDITION_FAILED', reason: 'item_borrowed' });

    // update_profile（成功 + name_taken）
    dual.act(a, { type: 'update_profile', bio: '喜欢在晴空都散步的旅人。' });
    dual.act(b, { type: 'update_profile', name: '对拍甲' }, { code: 'PRECONDITION_FAILED', reason: 'name_taken' });

    // feedback（成功 + BAD_REQUEST 空内容）
    dual.act(a, { type: 'feedback', category: 'suggestion', text: '希望能看到更多旧书批注。' });
    dual.act(a, { type: 'feedback', category: 'suggestion', text: '太短' }, { code: 'BAD_REQUEST', reason: 'text_too_short' });

    // insufficient_funds（在低启动资金对拍实例中买高价商品触发，走正规账本零篡改）
    const poorDual = new DualCity({ at: T0, seed: 'parity-poor', params: { firstEntryGrantYen: 100 } }, coveredActions, coveredReasons);
    const poor = poorDual.bot('囊中涩', { id: 'poor1', entry: 'ryokogai:station', stay: true });
    poorDual.act(poor, { type: 'buy', sku: 'green_tea', qty: 1 }, { code: 'PRECONDITION_FAILED', reason: 'insufficient_funds' });
    poorDual.close();

    // 测雨天关闭（place_closed_rain：浮光川河岸在日和坂下雨时关闭）
    const rainReadings = [
      { area: 'hiyorizaka' as const, observed_at_ms: dual.off.clock.t, code: 61, temp_c: 13, precip_mm: 3.0, hourly: [] },
      { area: 'ryokogai' as const, observed_at_ms: dual.off.clock.t, code: 1, temp_c: 16, precip_mm: 0, hourly: [] },
      { area: 'kumominato' as const, observed_at_ms: dual.off.clock.t, code: 1, temp_c: 16, precip_mm: 0, hourly: [] },
    ];
    dual.off.c.commit(() => applyWeather(dual.off.c, rainReadings, dual.off.clock.t));
    dual.on.c.commit(() => applyWeather(dual.on.c, rainReadings, dual.on.clock.t));
    dual.act(a, { type: 'travel', to: 'hiyorizaka:fukogawa-riverbank' }, { code: 'PRECONDITION_FAILED', reason: 'place_closed_rain' });

    // place_full（把灯火喫茶 16 个位子坐满，再尝试前往）
    for (let i = 0; i < 16; i++) {
      const filler = dual.bot(`满员客${i}`, { id: `fill_${i}`, entry: 'ryokogai:station', stay: true });
      dual.act(filler, { type: 'travel', to: KISSA });
    }
    dual.run(10 * MIN);
    dual.act(a, { type: 'travel', to: KISSA }, { code: 'PRECONDITION_FAILED', reason: 'place_full' });

    // 推到 01:00 JST 测 transit_closed_night 与 place_closed
    dual.run(jst('2026-11-18', 1, 0) - dual.off.clock.t);
    dual.act(a, { type: 'travel', to: 'kumominato:station' }, { code: 'PRECONDITION_FAILED', reason: 'transit_closed_night' });
    dual.act(a, { type: 'travel', to: 'ryokogai:shiorido' }, { code: 'PRECONDITION_FAILED', reason: 'place_closed' });

    // leaveCity 后测 not_in_city
    leaveCity(dual.off.c, a.off.id);
    leaveCity(dual.on.c, a.on.id);
    dual.act(a, { type: 'say', text: '离城说话' }, { code: 'PRECONDITION_FAILED', reason: 'not_in_city' });

    dual.close();
  });

  it('对拍 2：车站储物柜全分支（store_locker / take_locker 个人、受托人、凭条与全部储物阻断原因）', () => {
    const dual = new DualCity(
      { at: T0, seed: 'parity-locker', params: { maxLockerQty: 1, maxActiveLockerDeposits: 1 } },
      coveredActions,
      coveredReasons,
    );
    const a = dual.bot('存物甲', { id: 'lk1', entry: 'ryokogai:station', stay: true });
    const b = dual.bot('取物乙', { id: 'lk2', entry: 'ryokogai:station', stay: true });

    // 买现点饮品（not_storable）与可存物品（cookie / onigiri）
    dual.go(a, KISSA);
    dual.act(a, { type: 'buy', sku: 'coffee', qty: 1 });
    dual.go(a, 'ryokogai:ekimae-conbini');
    dual.act(a, { type: 'buy', sku: 'cookie', qty: 3 });
    dual.act(a, { type: 'buy', sku: 'onigiri', qty: 2 });
    dual.go(a, 'ryokogai:station');

    // not_storable
    dual.act(a, { type: 'store_locker', item: 'coffee' }, { code: 'PRECONDITION_FAILED', reason: 'not_storable' });

    // 个人储物柜：存入 1 件 → locker_full → 取出
    dual.act(a, { type: 'store_locker', item: 'cookie', qty: 1 });
    dual.act(a, { type: 'store_locker', item: 'onigiri', qty: 1 }, { code: 'PRECONDITION_FAILED', reason: 'locker_full' });
    dual.act(a, { type: 'take_locker', item: 'cookie', qty: 1 });

    // 凭条代取：存入 → locker_deposit_limit → voucher_required → wrong_station → 成功领取 → already_claimed
    const dep = dual.act(a, { type: 'store_locker', item: 'cookie', qty: 1, voucher: true });
    dual.act(a, { type: 'store_locker', item: 'onigiri', qty: 1, voucher: true }, { code: 'PRECONDITION_FAILED', reason: 'locker_deposit_limit' });
    dual.act(b, { type: 'take_locker', deposit_id: dep.deposit.deposit_id }, { code: 'PRECONDITION_FAILED', reason: 'voucher_required' });

    dual.go(b, 'kumominato:station');
    dual.act(b, { type: 'take_locker', voucher: dep.deposit.voucher_code }, { code: 'PRECONDITION_FAILED', reason: 'wrong_station' });
    dual.go(b, 'ryokogai:station');
    dual.act(b, { type: 'take_locker', voucher: dep.deposit.voucher_code });
    dual.act(b, { type: 'take_locker', deposit_id: dep.deposit.deposit_id }, { code: 'PRECONDITION_FAILED', reason: 'already_claimed' });

    // 受托人寄存超时 → voucher_expired
    const depExp = dual.act(a, { type: 'store_locker', item: 'onigiri', qty: 1, recipient_id: b.off.id });
    dual.run(depExp.deposit.expires_at_ms - dual.off.clock.t + MIN);
    dual.act(b, { type: 'take_locker', deposit_id: depExp.deposit.deposit_id }, { code: 'PRECONDITION_FAILED', reason: 'voucher_expired' });

    dual.close();
  });

  it('对拍 3：桥上室友全流程（do、go_home、carried_from_home、return_fare_reserved、house_profile_managed、activity_not_available、last_train_cutoff）', () => {
    // 15:00 JST 钱汤（14:00–23:00）与灯火喫茶均在营业
    const dual = new DualCity({ at: jst('2026-11-17', 15, 0), seed: 'parity-house' }, coveredActions, coveredReasons);
    const nia = dual.kernel('nia');

    // 带家里饼干去日和坂站（回程免费），再测 carried_from_home & house_profile_managed & do(activity_not_available)
    dual.depart(nia, { yen: 3000, items: [COOKIE], to: 'hiyorizaka:station', returnIn: 4 * HOUR });
    dual.run(15 * MIN);

    dual.kernelAct(nia, { type: 'store_locker', item: 'cookie', qty: 1 }, { code: 'PRECONDITION_FAILED', reason: 'carried_from_home' });
    dual.kernelAct(nia, { type: 'store_locker', item: 'cookie', qty: 1, voucher: true }, { code: 'PRECONDITION_FAILED', reason: 'carried_from_home' });
    dual.kernelAct(nia, { type: 'update_profile', bio: '改简介' }, { code: 'PRECONDITION_FAILED', reason: 'house_profile_managed' });
    dual.kernelAct(nia, { type: 'do', activity: 'onsen' }, { code: 'PRECONDITION_FAILED', reason: 'activity_not_available' });

    // 去日和坂钱汤执行 do(onsen) 成功（费用 520）
    const tripSento = dual.kernelAct(nia, { type: 'travel', to: 'hiyorizaka:sento' });
    dual.run(tripSento.payload.trip.ends_at_ms - dual.off.clock.t);
    dual.kernelAct(nia, { type: 'do', activity: 'onsen', minutes: 45 });

    // go_home 返程
    dual.kernelAct(nia, { type: 'go_home' });
    dual.run(2 * HOUR);
    dual.close();

    // 单独用精准携带金额测 return_fare_reserved（去灯火喫茶车费 ¥200，剩余 ¥560，须留回程 ¥200，买 ¥480 咖啡触发 return_fare_reserved）
    const fareDual = new DualCity({ at: jst('2026-11-17', 15, 0), seed: 'parity-fare' }, coveredActions, coveredReasons);
    const niaFare = fareDual.kernel('nia');
    fareDual.depart(niaFare, { yen: 760, to: KISSA, returnIn: 3 * HOUR });
    fareDual.run(45 * MIN);
    fareDual.kernelAct(niaFare, { type: 'buy', sku: 'coffee', qty: 1 }, { code: 'PRECONDITION_FAILED', reason: 'return_fare_reserved' });
    fareDual.kernelAct(niaFare, { type: 'go_home' });
    fareDual.run(2 * HOUR);
    fareDual.close();

    // 单独在 23:55 JST 测跨区终电护栏（last_train_cutoff）
    const nightDual = new DualCity({ at: jst('2026-11-18', 23, 50), seed: 'parity-night' }, coveredActions, coveredReasons);
    const claire = nightDual.kernel('claire');
    nightDual.depart(claire, { yen: 3000, to: 'kumominato:station', returnIn: 3 * HOUR });
    nightDual.run(12 * MIN); // 00:02 JST 已到达云港站
    nightDual.kernelAct(claire, { type: 'travel', to: 'ryokogai:minami-park' }, { code: 'PRECONDITION_FAILED', reason: 'last_train_cutoff' });
    nightDual.kernelAct(claire, { type: 'go_home' });
    nightDual.run(2 * HOUR);
    nightDual.close();
  });

  it('对拍 4：桌游茶屋牌桌与密封竞拍（open_table / join_table / start_table / game_act / leave_table / auction_bid / auction_view 及全部场馆阻断）', () => {
    const dual = new DualCity(
      { at: T0, seed: 'parity-venue', params: { maxPresentExternal: 30 } },
      coveredActions,
      coveredReasons,
    );
    const p1 = dual.bot('棋手一', { id: 'vg1', entry: 'ryokogai:station', stay: true });
    const p2 = dual.bot('棋手二', { id: 'vg2', entry: 'ryokogai:station', stay: true });

    // 不在茶屋：not_at_venue（open_table / auction_bid），以及 auction_view 全局可查
    dual.act(p1, { type: 'open_table', game: 'liars_dice' }, { code: 'PRECONDITION_FAILED', reason: 'not_at_venue' });
    dual.act(p1, { type: 'auction_bid', yen: 500 }, { code: 'PRECONDITION_FAILED', reason: 'not_at_venue' });
    dual.act(p1, { type: 'auction_view' });

    // 前往茶屋（先让 p1/p2/p3 全部到位，避免开局后推时钟导致回合超时）
    const p3 = dual.bot('棋手三', { id: 'vg3', entry: 'ryokogai:station', stay: true });
    dual.go(p1, BOARDGAME_CHAYA_ID);
    dual.go(p2, BOARDGAME_CHAYA_ID);
    dual.go(p3, BOARDGAME_CHAYA_ID);

    // 未入座：not_seated（start_table / game_act / leave_table）
    dual.act(p1, { type: 'start_table' }, { code: 'PRECONDITION_FAILED', reason: 'not_seated' });
    dual.act(p1, { type: 'game_act', input: { action: 'challenge' } }, { code: 'PRECONDITION_FAILED', reason: 'not_seated' });
    dual.act(p1, { type: 'leave_table' }, { code: 'PRECONDITION_FAILED', reason: 'not_seated' });

    // open_table + already_seated + cannot_start_table(单人开局失败，与后续成功开局同序列对拍) + table_not_running(forming 时 game_act)
    const tbl = dual.act(p1, {
      type: 'open_table',
      game: 'liars_dice',
      options: { lives: 1, dice_per_player: 2, random_seats: false },
    });
    dual.act(p1, { type: 'open_table', game: 'liars_dice' }, { code: 'PRECONDITION_FAILED', reason: 'already_seated' });
    dual.act(p1, { type: 'start_table', table_id: tbl.table_id }, { code: 'PRECONDITION_FAILED', reason: 'cannot_start_table' });
    dual.act(p1, { type: 'game_act', table_id: tbl.table_id, input: { action: 'challenge' } }, { code: 'PRECONDITION_FAILED', reason: 'table_not_running' });

    // join_table + player_not_at_venue 守卫（临时把 p2 地点置离后马上还原）
    dual.act(p2, { type: 'join_table', table_id: tbl.table_id });
    dual.off.c.db.run("UPDATE residents SET place_id = 'ryokogai:station' WHERE resident_id = ?", p2.off.id);
    dual.on.c.db.run("UPDATE residents SET place_id = 'ryokogai:station' WHERE resident_id = ?", p2.on.id);
    dual.act(p1, { type: 'start_table', table_id: tbl.table_id }, { code: 'PRECONDITION_FAILED', reason: 'player_not_at_venue' });
    dual.off.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', BOARDGAME_CHAYA_ID, p2.off.id);
    dual.on.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', BOARDGAME_CHAYA_ID, p2.on.id);

    // 紧接在单人开局失败之后由第二人补齐并成功开局：验证同一 seeded 序列下 game_id 与回执逐字节一致
    const started = dual.act(p1, { type: 'start_table', table_id: tbl.table_id });
    expect(started.game_id).toMatch(/^vg_/);
    dual.act(p1, { type: 'start_table', table_id: tbl.table_id }, { code: 'PRECONDITION_FAILED', reason: 'table_not_forming' });
    dual.act(p3, { type: 'join_table', table_id: tbl.table_id }, { code: 'PRECONDITION_FAILED', reason: 'table_not_forming' });

    // no_seat 守卫（读取原座位号后临时置空再还原）
    const origSeatOff = dual.off.c.db.get<{ game_seat: number }>(
      'SELECT game_seat FROM venue_table_seats WHERE table_id = ? AND resident_id = ?',
      tbl.table_id,
      p1.off.id,
    )!.game_seat;
    const origSeatOn = dual.on.c.db.get<{ game_seat: number }>(
      'SELECT game_seat FROM venue_table_seats WHERE table_id = ? AND resident_id = ?',
      tbl.table_id,
      p1.on.id,
    )!.game_seat;
    expect(origSeatOn).toBe(origSeatOff);
    dual.off.c.db.run('UPDATE venue_table_seats SET game_seat = NULL WHERE table_id = ? AND resident_id = ?', tbl.table_id, p1.off.id);
    dual.on.c.db.run('UPDATE venue_table_seats SET game_seat = NULL WHERE table_id = ? AND resident_id = ?', tbl.table_id, p1.on.id);
    dual.act(p1, { type: 'game_act', table_id: tbl.table_id, input: { action: 'bid', quantity: 2, face: 6 } }, { code: 'PRECONDITION_FAILED', reason: 'no_seat' });
    dual.off.c.db.run('UPDATE venue_table_seats SET game_seat = ? WHERE table_id = ? AND resident_id = ?', origSeatOff, tbl.table_id, p1.off.id);
    dual.on.c.db.run('UPDATE venue_table_seats SET game_seat = ? WHERE table_id = ? AND resident_id = ?', origSeatOn, tbl.table_id, p1.on.id);

    // game_act 正常出招（按当前轮到谁行动选人）+ leave_table 正常退出
    const turnActor = (p1.off.view() as any).venue_table?.todo ? p1 : p2;
    const otherActor = turnActor === p1 ? p2 : p1;
    dual.act(turnActor, { type: 'game_act', table_id: tbl.table_id, input: { action: 'bid', quantity: 2, face: 6 } });
    dual.act(otherActor, { type: 'leave_table' });

    // table_full：liars_dice 最多 8 人，坐满 8 人后第 9 人 join 报 table_full
    const fullTbl = dual.act(p1, { type: 'open_table', game: 'liars_dice' });
    dual.act(p2, { type: 'join_table', table_id: fullTbl.table_id });
    dual.act(p3, { type: 'join_table', table_id: fullTbl.table_id });
    const extras: DualBot[] = [];
    for (let i = 4; i <= 9; i++) {
      const b = dual.bot(`桌客${i}`, { id: `vg${i}`, entry: 'ryokogai:station', stay: true });
      dual.go(b, BOARDGAME_CHAYA_ID);
      extras.push(b);
    }
    for (let i = 0; i < 5; i++) {
      dual.act(extras[i]!, { type: 'join_table', table_id: fullTbl.table_id });
    }
    dual.act(extras[5]!, { type: 'join_table', table_id: fullTbl.table_id }, { code: 'PRECONDITION_FAILED', reason: 'table_full' });

    // auction_bid + already_bid + auction_view + auction_closed
    dual.act(p1, { type: 'auction_bid', yen: 1000 });
    dual.act(p1, { type: 'auction_bid', yen: 1200 }, { code: 'PRECONDITION_FAILED', reason: 'already_bid' });
    dual.act(p1, { type: 'auction_view' });

    const futureAucSpec = {
      auctionId: 'auc:parity:future',
      itemType: 'antique_curio',
      itemName: '未开场铜怀表',
      reserveYen: 400,
      opensAt: dual.off.clock.t + HOUR,
      closesAt: dual.off.clock.t + 2 * HOUR,
    };
    createVenueAuction(dual.off.c, futureAucSpec, dual.off.clock.t);
    createVenueAuction(dual.on.c, futureAucSpec, dual.on.clock.t);
    dual.act(p2, { type: 'auction_bid', auction_id: 'auc:parity:future', yen: 500 }, { code: 'PRECONDITION_FAILED', reason: 'auction_closed' });

    dual.close();
  });

  it('对拍完备性校验：全部 24 个动作与全部 44 个现有 PRECONDITION_FAILED 原因均完成至少 1 次逐字节对拍', () => {
    const missingActions = ALL_24_ACTIONS.filter((a) => !coveredActions.has(a));
    const missingReasons = ALL_PRECONDITION_REASONS.filter((r) => !coveredReasons.has(r));
    expect(missingActions).toEqual([]);
    expect(missingReasons).toEqual([]);
  });
});
