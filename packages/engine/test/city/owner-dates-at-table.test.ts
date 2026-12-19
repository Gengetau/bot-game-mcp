/**
 * 晴空都 V2.0f（#822）主人邀约「到店点菜」（mode='at_table'）综合测试：
 *  1. 开关门控（city.ownerDates.atTable.enabled / BOTGAME_CITY_OWNER_DATES_AT_TABLE，默认关，依赖 city.ownerDates.enabled，
 *     与 city.ownerDates.menu.enabled 互不依赖）：关时拒绝 mode=at_table 与在席点菜接口，对外行为与现行一致；
 *  2. 发起校验：不选菜、不锁金额、不预扣，仅查主人钱包可用余额 >= 本店最便宜一道菜；course / menu 回归不变；
 *  3. 在席点菜接口：未双方入座被拒（not_seated）、结算后被拒（already_settled）、已取消/爽约或非 at_table 被拒；
 *     主人与受邀室友均可多轮加点；校验本店菜品、份数 1~9（含同轮合并）、累计不超单笔上限（over_limit）与钱包余额（insufficient_funds）；
 *     不可删改；单价锁在 reservation_orders.unit_price_yen，菜单改价不影响已点；request_id 幂等重放与冲突拦截；
 *  4. 结算与账本：沿用 kept -> settle 时机（提前 /finish、到点自动结算与重启恢复补结算），按实点合计扣主人钱包，
 *     账本备注带 mode=at_table，per_head_yen = Math.round(total / 2)；一道没点 ¥0 结算（不扣钱，流水照记），对账零误差；
 *  5. 视图与桥接事件：邀约详情含已点清单（谁点的、名称×份数）、合计、人均；包间视图向受邀居民投影已点清单且零公开泄露；
 *     对方（主人）单轮点多道只给室友侧写一条 owner_date_ordered 事件（不刷屏），室友自点不回声刷屏，外部居民走私有事件流；
 *  6. 真实 HTTP 隔离实例全链路 + Ajv Schema 校验 + 动态关开关后阻断加点且放行既有约会结算。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import { loadConfig } from '../../src/config.js';
import { CITY_SCHEMA_VERSION } from '../../src/city/db.js';
import { moderateResident } from '../../src/city/moderation.js';
import { renderCityPage } from '../../src/city/http.js';
import {
  SHOPS,
  accountBalance,
  addOwnerReservationOrder,
  arriveOwnerReservation,
  cancelOwnerReservation,
  confirmOwnerReservation,
  createOwnerGift,
  createOwnerPrincipal,
  createOwnerReservation,
  finishOwnerReservation,
  getOwnerReservation,
  getOwnerWallet,
  isOwnerDatesAtTableEnabled,
  isOwnerDatesMenuEnabled,
  ledgerImbalance,
  listOwnerVenues,
  place,
  prepareVisit,
  publicCityView,
  readHouseInbox,
  runReconcile,
  selfView,
  setOwnerDatesAtTableEnabled,
  setOwnerDatesEnabled,
  topupOwnerWallet,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';
import { createIsolatedCityHarness, type IsolatedCityHarness } from './test-harness.js';
import { fetchForRestart } from '../restart-http.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const bridgeSchema = JSON.parse(readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(bridgeSchema);

function expectSchemaValid(def: string, value: unknown, label = def): void {
  const fn = ajv.getSchema(`${bridgeSchema.$id}#/$defs/${def}`);
  if (!fn) throw new Error(`缺少 schema 定义 $defs/${def}`);
  if (!fn(value)) {
    throw new Error(`${label} 不符合 $defs/${def}：${ajv.errorsText(fn.errors, { separator: '；' })}`);
  }
}

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const MIZUNE = 'hiyorizaka:kappo-mizune';
const SEIRYO = 'ryokogai:seiryo';
const KUMOKAIDAN = 'kumominato:kumokaidan';

const tmpDirs: string[] = [];
const harnesses: IsolatedCityHarness[] = [];

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (harnesses.length) {
    await harnesses.pop()!.close({ cleanup: true });
  }
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupOwner(
  t: ReturnType<typeof makeCity>,
  opts: { residentIds?: string[]; displayName?: string; topupYen?: number; tag?: string } = {},
) {
  const tag = opts.tag ?? 'attable';
  const principal = createOwnerPrincipal(t.c, {
    request_id: `at-prin-${tag}`,
    display_name: opts.displayName ?? '到店同行人',
    resident_ids: opts.residentIds ?? ['nia', 'claire'],
  });
  if ((opts.topupYen ?? 0) > 0) {
    topupOwnerWallet(t.c, {
      request_id: `at-topup-${tag}`,
      owner_id: principal.owner_id,
      amount: opts.topupYen,
    });
  }
  return principal;
}

describe('V2.0f 1：开关 city.ownerDates.atTable.enabled、schema v12 与独立性', () => {
  it('schema 升级至 v12，配置默认 false，支持 BOTGAME_CITY_OWNER_DATES_AT_TABLE，依赖父开关且与 menu 互不依赖', () => {
    expect(CITY_SCHEMA_VERSION).toBe(35);

    const defCfg = loadConfig(undefined, {});
    expect(defCfg.city.ownerDates).toEqual({
      enabled: false,
      menu: { enabled: false },
      atTable: { enabled: false },
    });

    const envAtTableOnly = loadConfig(undefined, { BOTGAME_CITY_OWNER_DATES_AT_TABLE: '1' });
    expect(envAtTableOnly.city.ownerDates).toEqual({
      enabled: false,
      menu: { enabled: false },
      atTable: { enabled: true },
    });

    const envParentAndAtTable = loadConfig(undefined, {
      BOTGAME_CITY_OWNER_DATES: 'true',
      BOTGAME_CITY_OWNER_DATES_AT_TABLE: 'true',
    });
    expect(envParentAndAtTable.city.ownerDates).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: true },
    });

    // 父开关关时即使 atTable=true 也不生效
    const tParentOff = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: false, atTable: { enabled: true } } as any,
    });
    expect(isOwnerDatesAtTableEnabled(tParentOff.c)).toBe(false);
    rejects(() => listOwnerVenues(tParentOff.c, '2026-11-18'), 'CONFLICT', 'disabled');

    // menu=false、atTable=true：独立生效（venues 下发 menu 与 max_order_yen，拒 mode=menu，放行 mode=at_table）
    const tAtOnly = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: true } } as any,
    });
    expect(isOwnerDatesMenuEnabled(tAtOnly.c)).toBe(false);
    expect(isOwnerDatesAtTableEnabled(tAtOnly.c)).toBe(true);
    const venuesAtOnly = listOwnerVenues(tAtOnly.c, '2026-11-18');
    expectSchemaValid('OwnerVenuesResponse', venuesAtOnly);
    expect(venuesAtOnly.max_order_yen).toBe(200_000);
    expect(venuesAtOnly.venues.every((v) => Array.isArray(v.menu) && v.menu.length >= 8)).toBe(true);

    const owner = setupOwner(tAtOnly, { topupYen: 30_000, tag: 'indep' });
    rejects(
      () =>
        createOwnerReservation(tAtOnly.c, {
          request_id: 'indep-menu-01',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: place(MIZUNE)!.reservation!.menu[0]!.id, qty: 1 }],
          start_at: jst('2026-11-18', 18, 0),
          hold_until: jst('2026-11-18', 17, 0),
        }),
      'BAD_REQUEST',
      'menu_disabled',
    );
    const atResv = createOwnerReservation(tAtOnly.c, {
      request_id: 'indep-at-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 0),
    });
    expectSchemaValid('OwnerReservationDetail', atResv);
    expect(atResv.mode).toBe('at_table');
  });

  it('atTable 开关关闭时拒绝 mode=at_table 和点菜接口，course 与 menu 行为回归不变', () => {
    // 1. menu=false, atTable=false：完全回归 V2.0d
    const tBothOff = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: false } } as any,
    });
    expect(isOwnerDatesAtTableEnabled(tBothOff.c)).toBe(false);
    const ownerOff = setupOwner(tBothOff, { topupYen: 50_000, tag: 'both-off' });
    const venuesOff = listOwnerVenues(tBothOff.c, '2026-11-18');
    expect('max_order_yen' in venuesOff).toBe(false);
    expect(venuesOff.venues.every((v) => !('menu' in v))).toBe(true);

    rejects(
      () =>
        createOwnerReservation(tBothOff.c, {
          request_id: 'off-at-create-01',
          owner_id: ownerOff.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'at_table',
          start_at: jst('2026-11-18', 18, 0),
          hold_until: jst('2026-11-18', 17, 0),
        }),
      'BAD_REQUEST',
      'at_table_disabled',
    );

    const courseResv = createOwnerReservation(tBothOff.c, {
      request_id: 'off-course-01',
      owner_id: ownerOff.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 0),
    });
    expect('mode' in courseResv).toBe(false);
    expect('orders' in courseResv).toBe(false);
    rejects(
      () =>
        addOwnerReservationOrder(tBothOff.c, courseResv.reservation_id, {
          request_id: 'off-order-01',
          ordered_by: 'owner',
          items: [{ id: place(MIZUNE)!.reservation!.menu[0]!.id, qty: 1 }],
        }),
      'CONFLICT',
      'at_table_disabled',
    );

    // 2. menu=true, atTable=false：menu 正常、at_table 与点菜接口被拒
    const tMenuOnly = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: false } } as any,
    });
    const ownerMenu = setupOwner(tMenuOnly, { topupYen: 50_000, tag: 'menu-only' });
    const dish = place(MIZUNE)!.reservation!.menu[0]!;
    const menuResv = createOwnerReservation(tMenuOnly.c, {
      request_id: 'menu-only-01',
      owner_id: ownerMenu.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish.id, qty: 2 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 0),
    });
    expect(menuResv.mode).toBe('menu');
    expect('orders' in menuResv).toBe(false);
    rejects(
      () =>
        createOwnerReservation(tMenuOnly.c, {
          request_id: 'menu-only-at-01',
          owner_id: ownerMenu.owner_id,
          resident_id: 'claire',
          place_id: MIZUNE,
          mode: 'at_table',
          start_at: jst('2026-11-18', 18, 0),
          hold_until: jst('2026-11-18', 17, 0),
        }),
      'BAD_REQUEST',
      'at_table_disabled',
    );
  });
});

describe('V2.0f 2：at_table 发起校验与入座门禁', () => {
  it('发起只校验钱包余额 >= 该店最便宜一道菜且不预扣；拒绝混传 course / items', () => {
    const t = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const mizuneMin = Math.min(...place(MIZUNE)!.reservation!.menu.map((d) => d.priceYen));
    const seiryoMin = Math.min(...place(SEIRYO)!.reservation!.menu.map((d) => d.priceYen));
    expect(mizuneMin).toBeLessThan(seiryoMin);

    // 余额低于水音最便宜一道菜（¥900）→ 拒绝 insufficient_funds
    const owner = setupOwner(t, { topupYen: mizuneMin - 1, tag: 'minbal' });
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 0);

    const lowErr = rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'minbal-fail-01',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'at_table',
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    expect(lowErr.data?.required_yen).toBe(mizuneMin);

    // 补足 1 日元刚好等于水音最便宜一道菜：订水音成功且不预扣，订星棱仍被拒
    topupOwnerWallet(t.c, { request_id: 'minbal-top-1', owner_id: owner.owner_id, amount: 1 });
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'minbal-seiryo-fail',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: SEIRYO,
          mode: 'at_table',
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );

    // 混传 course 或 items 被拒
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'minbal-mix-course',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'at_table',
          course: 'mizune_a',
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'bad_mode',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'minbal-mix-items',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'at_table',
          items: [{ id: place(MIZUNE)!.reservation!.menu[0]!.id, qty: 1 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'bad_menu_items',
    );

    const resv = createOwnerReservation(t.c, {
      request_id: 'minbal-ok-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
    });
    expectSchemaValid('OwnerReservationDetail', resv);
    expect(resv).toMatchObject({
      mode: 'at_table',
      course: null,
      course_name: null,
      course_price_yen: null,
      total_yen: 0,
      per_head_yen: 0,
      menu_items: [],
      dish_list: [],
      orders: [],
      status: 'held',
    });
    // 发起不预扣
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: mizuneMin,
      held_yen: 0,
      available_yen: mizuneMin,
    });
  });

  it('双方都到达包间之前点菜被拒（not_seated），结算后点菜被拒（already_settled），非 at_table / 已取消被拒', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    const owner = setupOwner(t, { topupYen: 100_000, tag: 'seatgate' });
    const dish = place(MIZUNE)!.reservation!.menu[0]!;
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    const resv = createOwnerReservation(t.c, {
      request_id: 'seat-resv-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
      owner_date_id: 'od-seat-01',
    });

    // 1. held 状态 → not_seated
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv.reservation_id, {
          request_id: 'seat-ord-held',
          ordered_by: 'owner',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'not_seated',
    );

    // 2. confirmed 无人到场 → not_seated
    confirmOwnerReservation(t.c, resv.reservation_id);
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv.reservation_id, {
          request_id: 'seat-ord-conf',
          ordered_by: 'resident',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'not_seated',
    );

    // 3. 仅主人到场（室友未到）→ not_seated
    t.run(16 * MIN); // 17:46 入席窗内
    const ownerArr = arriveOwnerReservation(t.c, resv.reservation_id);
    expect(ownerArr.status).toBe('confirmed');
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv.reservation_id, {
          request_id: 'seat-ord-owner-only',
          ordered_by: 'owner',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'not_seated',
    );

    // 4. 另开一单：仅室友先到场（主人未到）→ not_seated
    const resv2 = createOwnerReservation(t.c, {
      request_id: 'seat-resv-02',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: jst('2026-11-18', 17, 55),
      owner_date_id: 'od-seat-02',
    });
    confirmOwnerReservation(t.c, resv2.reservation_id);
    const kClaire = t.kernel('claire');
    prepareVisit(t.c, {
      ...kClaire.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-seat-02',
    });
    kClaire.commit();
    t.run(12 * MIN); // 17:58，claire 走 10 分钟抵达水音包间，但主人未到该场
    expect(t.c.mustResident(t.residentOf('claire')).place_id).toBe(resv2.room_place_id);
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv2.reservation_id, {
          request_id: 'seat-ord-res-only',
          ordered_by: 'resident',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'not_seated',
    );

    // 5. 室友 nia 抵达 resv → 双方都在包间（kept），允许点菜，结算后再点 → already_settled
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-seat-01',
    });
    kNia.commit();
    t.run(12 * MIN); // 18:10，nia 抵达包间 → kept
    expect(getOwnerReservation(t.c, resv.reservation_id).status).toBe('kept');

    const okOrder = addOwnerReservationOrder(t.c, resv.reservation_id, {
      request_id: 'seat-ord-ok-1',
      ordered_by: 'owner',
      items: [{ id: dish.id, qty: 1 }],
    });
    expect(okOrder.total_yen).toBe(dish.priceYen);

    finishOwnerReservation(t.c, resv.reservation_id);
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv.reservation_id, {
          request_id: 'seat-ord-after-settle',
          ordered_by: 'owner',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'already_settled',
    );

    // 6. 已取消邀约 → invalid_state；套餐邀约 → bad_mode
    cancelOwnerReservation(t.c, resv2.reservation_id, { by: 'owner', reason: 'test' });
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv2.reservation_id, {
          request_id: 'seat-ord-cancelled',
          ordered_by: 'owner',
          items: [{ id: dish.id, qty: 1 }],
        }),
      'CONFLICT',
      'invalid_state',
    );

    const courseResv = createOwnerReservation(t.c, {
      request_id: 'seat-course-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-18', 19, 30),
      hold_until: jst('2026-11-18', 19, 0),
    });
    rejects(
      () =>
        addOwnerReservationOrder(t.c, courseResv.reservation_id, {
          request_id: 'seat-ord-on-course',
          ordered_by: 'owner',
          items: [{ id: place(SEIRYO)!.reservation!.menu[0]!.id, qty: 1 }],
        }),
      'CONFLICT',
      'bad_mode',
    );
  });
});

describe('V2.0f 3：双方多轮加点、校验、锁价、零点菜结算与桥接事件', () => {
  it('主人与室友多轮加点、菜品/份数/上限/余额校验、改价锁价、一条桥接事件、实点结算与对账全绿', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      params: { ownerDateMaxTotalYen: 20_000 },
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const owner = setupOwner(t, { topupYen: 15_000, tag: 'multi' });
    const mizuneMenu = place(MIZUNE)!.reservation!.menu as readonly { id: string; name: string; priceYen: number }[];
    const seiryoMenu = place(SEIRYO)!.reservation!.menu;
    const dishA = mizuneMenu[0]!; // ¥1,800
    const dishB = mizuneMenu[1]!; // ¥2,200
    const dishExp = mizuneMenu.find((d) => d.priceYen >= 5000)!; // ¥5,800
    const origA = dishA.priceYen;
    const origB = dishB.priceYen;

    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    try {
      const resv = createOwnerReservation(t.c, {
        request_id: 'multi-resv-01',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        place_id: MIZUNE,
        mode: 'at_table',
        start_at: startAt,
        hold_until: holdUntil,
        owner_date_id: 'od-multi-01',
      });
      confirmOwnerReservation(t.c, resv.reservation_id);

      const kNia = t.kernel('nia');
      prepareVisit(t.c, {
        ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
        owner_date_id: 'od-multi-01',
      });
      kNia.commit();
      t.run(18 * MIN); // 17:48，nia 已到水音包间
      expect(arriveOwnerReservation(t.c, resv.reservation_id).status).toBe('kept');

      // 负例校验：跨店菜品、份数越界、同轮重复合并超 9、非法 ordered_by
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-bad-shop',
            ordered_by: 'owner',
            items: [{ id: seiryoMenu[0]!.id, qty: 1 }],
          }),
        'CONFLICT',
        'bad_menu_item',
      );
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-bad-qty-0',
            ordered_by: 'owner',
            items: [{ id: dishA.id, qty: 0 }],
          }),
        'BAD_REQUEST',
        'bad_quantity',
      );
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-bad-qty-10',
            ordered_by: 'resident',
            items: [{ id: dishA.id, qty: 10 }],
          }),
        'BAD_REQUEST',
        'bad_quantity',
      );
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-bad-merge-10',
            ordered_by: 'resident',
            items: [
              { id: dishA.id, qty: 5 },
              { id: dishA.id, qty: 5 },
            ],
          }),
        'BAD_REQUEST',
        'bad_quantity',
      );
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-bad-by',
            ordered_by: 'stranger',
            items: [{ id: dishA.id, qty: 1 }],
          }),
        'BAD_REQUEST',
        'bad_ordered_by',
      );

      // 第 1 轮：主人一次点 2 道菜（dishA×1 + dishB×2）→ 仅写 1 条 owner_date_ordered 到 house_inbox（不刷屏）
      const r1Expected = origA * 1 + origB * 2;
      const r1 = addOwnerReservationOrder(t.c, resv.reservation_id, {
        request_id: 'multi-round-1',
        ordered_by: 'owner',
        items: [
          { id: dishA.id, qty: 1 },
          { id: dishB.id, qty: 2 },
        ],
      });
      expectSchemaValid('OwnerReservationOrderResponse', r1);
      expect(r1.added).toHaveLength(2);
      expect(r1.added.map((x: any) => x.seq)).toEqual([1, 2]);
      expect(r1.added_yen).toBe(r1Expected);
      expect(r1.total_yen).toBe(r1Expected);
      expect(r1.per_head_yen).toBe(Math.round(r1Expected / 2));

      // 同 request_id 幂等重放不重复加菜也不重复发事件
      const r1Replay = addOwnerReservationOrder(t.c, resv.reservation_id, {
        request_id: 'multi-round-1',
        ordered_by: 'owner',
        items: [
          { id: dishA.id, qty: 1 },
          { id: dishB.id, qty: 2 },
        ],
      });
      expect(r1Replay.replayed).toBe(true);
      expect(r1Replay.total_yen).toBe(r1Expected);

      // 同 request_id 换内容返回 409 request_conflict
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-round-1',
            ordered_by: 'owner',
            items: [{ id: dishA.id, qty: 2 }],
          }),
        'CONFLICT',
        'request_conflict',
      );

      const inboxAfterR1 = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_date_ordered');
      expect(inboxAfterR1).toHaveLength(1);
      expect(inboxAfterR1[0]!.payload).toMatchObject({
        reservation_id: resv.reservation_id,
        owner_date_id: 'od-multi-01',
        resident_id: 'nia',
        place_id: MIZUNE,
        ordered_by: 'owner',
        dish_list: [`${dishA.name}×1`, `${dishB.name}×2`],
        added_yen: r1Expected,
        total_yen: r1Expected,
        per_head_yen: Math.round(r1Expected / 2),
      });

      // 菜单改价（dishA 涨成奇数价格）后第 2 轮室友加点：第 1 轮单价锁住不变，第 2 轮锁定新价，且室友自点不回声发 house_inbox
      const newPriceA = origA + 501;
      dishA.priceYen = newPriceA;
      moderateResident(t.c, t.residentOf('nia'), 'suspend', null);
      rejects(() => addOwnerReservationOrder(t.c, resv.reservation_id, {
        request_id: 'multi-suspended-order', ordered_by: 'resident', items: [{ id: dishA.id, qty: 1 }],
      }), 'FORBIDDEN', 'resident_suspended');
      moderateResident(t.c, t.residentOf('nia'), 'restore', null);
      const r2 = addOwnerReservationOrder(t.c, resv.reservation_id, {
        request_id: 'multi-round-2',
        ordered_by: 'resident',
        items: [{ id: dishA.id, qty: 1 }],
      });
      expectSchemaValid('OwnerReservationOrderResponse', r2);
      const r2Total = r1Expected + newPriceA;
      expect(r2.added).toHaveLength(1);
      expect(r2.added[0]).toMatchObject({
        seq: 3,
        ordered_by: 'resident',
        item_id: dishA.id,
        qty: 1,
        unit_price_yen: newPriceA,
        subtotal_yen: newPriceA,
        label: `${dishA.name}×1`,
      });
      expect(r2.total_yen).toBe(r2Total);
      expect(r2.per_head_yen).toBe(Math.round(r2Total / 2));

      // 室友自点不新增 owner_date_ordered 事件
      expect(readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_date_ordered')).toHaveLength(1);

      // 校验余额不足（钱包 ¥15,000，已点 r2Total，再点 dishExp×1 落在 (15000, 20000] 内 → insufficient_funds）
      expect(r2Total + dishExp.priceYen).toBeGreaterThan(15_000);
      expect(r2Total + dishExp.priceYen).toBeLessThanOrEqual(20_000);
      rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-poor-01',
            ordered_by: 'owner',
            items: [{ id: dishExp.id, qty: 1 }],
          }),
        'PRECONDITION_FAILED',
        'insufficient_funds',
      );

      // 补额至充足后，再点超单笔上限（¥20,000）→ over_limit
      topupOwnerWallet(t.c, { request_id: 'multi-top-rich', owner_id: owner.owner_id, amount: 100_000 });
      const overErr = rejects(
        () =>
          addOwnerReservationOrder(t.c, resv.reservation_id, {
            request_id: 'multi-over-limit-01',
            ordered_by: 'resident',
            items: [{ id: dishExp.id, qty: 3 }],
          }),
        'BAD_REQUEST',
        'over_limit',
      );
      expect(overErr.data?.max_total_yen).toBe(20_000);

      // 当面送礼消耗部分余额后余额仍足，但若某方离席则继续点菜返回 not_seated
      createOwnerGift(t.c, {
        request_id: 'multi-gift-01',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        item: 'gift_bouquet_small',
        note: '小花束',
        deliver: 'in_person',
      });

      // 邀约详情含已点清单（谁点的、名称×份数）、合计、人均；包间视图可见，公开视图零泄露
      const detail = getOwnerReservation(t.c, resv.reservation_id);
      expectSchemaValid('OwnerReservationDetail', detail);
      expect(detail.total_yen).toBe(r2Total);
      expect(detail.per_head_yen).toBe(Math.round(r2Total / 2));
      expect((detail as any).orders).toEqual([
        expect.objectContaining({ seq: 1, ordered_by: 'owner', item_id: dishA.id, unit_price_yen: origA, label: `${dishA.name}×1` }),
        expect.objectContaining({ seq: 2, ordered_by: 'owner', item_id: dishB.id, unit_price_yen: origB, label: `${dishB.name}×2` }),
        expect.objectContaining({ seq: 3, ordered_by: 'resident', item_id: dishA.id, unit_price_yen: newPriceA, label: `${dishA.name}×1` }),
      ]);
      expect(detail.dish_list).toEqual([`${dishA.name}×2`, `${dishB.name}×2`]);

      const niaView = kNia.view() as any;
      expect(niaView.here.date_order).toMatchObject({
        reservation_id: resv.reservation_id,
        mode: 'at_table',
        seated: true,
        total_yen: r2Total,
        per_head_yen: Math.round(r2Total / 2),
      });
      expect(niaView.here.date_order.orders).toHaveLength(3);

      const pubText = `${JSON.stringify(publicCityView(t.c))}\n${renderCityPage(t.c)}`;
      expect(pubText).not.toContain(resv.reservation_id);
      expect(pubText).not.toContain('到店同行人');

      // 结算：扣款 = 实点合计，账本备注带 mode=at_table，人均 = Math.round(total / 2)，并释放全部餐费保留
      expect(getOwnerWallet(t.c, owner.owner_id).held_yen).toBe(r2Total);
      const balBefore = getOwnerWallet(t.c, owner.owner_id).balance_yen;
      const shopsBefore = accountBalance(t.c, SHOPS);
      const settled = finishOwnerReservation(t.c, resv.reservation_id);
      expectSchemaValid('OwnerReservationDetail', settled);
      expect(settled.status).toBe('settled');
      expect(settled.settled_total_yen).toBe(r2Total);
      expect(settled.per_head_yen).toBe(Math.round(r2Total / 2));
      expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
        balance_yen: balBefore - r2Total,
        held_yen: 0,
        available_yen: balBefore - r2Total,
      });
      expect(accountBalance(t.c, SHOPS)).toBe(shopsBefore + r2Total);

      const tx = t.c.db.get<{ kind: string; label: string }>(
        'SELECT kind, label FROM ledger_transactions WHERE cause_key = ?',
        `owner_date:${resv.reservation_id}:settle`,
      );
      expect(tx?.kind).toBe('owner_date_settle');
      expect(tx?.label).toContain('mode=at_table');

      const settledInbox = readHouseInbox(t.c, 0, 50).items.find((i) => i.kind === 'owner_date_settled');
      expect(settledInbox?.payload).toMatchObject({
        reservation_id: resv.reservation_id,
        total_yen: r2Total,
        mode: 'at_table',
        per_head_yen: Math.round(r2Total / 2),
        dish_list: [`${dishA.name}×2`, `${dishB.name}×2`],
      });

      expect(ledgerImbalance(t.c)).toBe(0);
      const rec = runReconcile(t.c, 'at-table-multi');
      expect(rec.ok).toBe(true);
      expect(rec.findings).toEqual([]);
    } finally {
      dishA.priceYen = origA;
      dishB.priceYen = origB;
    }
  });

  it('一道没点就 ¥0 结算（不扣钱，流水照记带 mode=at_table，对账全绿）；外部居民走私有事件流', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const ext = t.bot('外部旅人', { entry: 'kumominato:station' });
    const owner = setupOwner(t, { residentIds: ['nia', ext.id], topupYen: 10_000, tag: 'zero' });
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    // 1. 室友零点菜自动到点结算
    const resvZero = createOwnerReservation(t.c, {
      request_id: 'zero-resv-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
      owner_date_id: 'od-zero-01',
    });
    confirmOwnerReservation(t.c, resvZero.reservation_id);
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-zero-01',
    });
    kNia.commit();
    t.run(18 * MIN); // 17:48
    expect(arriveOwnerReservation(t.c, resvZero.reservation_id).status).toBe('kept');

    // 推进至 20:05 触发自动结算（全程一道未点）
    t.run(2 * HOUR + 17 * MIN);
    const settledZero = getOwnerReservation(t.c, resvZero.reservation_id);
    expectSchemaValid('OwnerReservationDetail', settledZero);
    expect(settledZero.status).toBe('settled');
    expect(settledZero.settled_total_yen).toBe(0);
    expect(settledZero.total_yen).toBe(0);
    expect(settledZero.per_head_yen).toBe(0);
    expect((settledZero as any).orders).toEqual([]);
    expect(settledZero.dish_list).toEqual([]);

    // 钱包不扣钱，账本流水照记
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(10_000);
    expect(accountBalance(t.c, SHOPS)).toBe(0);
    const txZero = t.c.db.get<{ transaction_id: number; kind: string; label: string }>(
      'SELECT transaction_id, kind, label FROM ledger_transactions WHERE cause_key = ?',
      `owner_date:${resvZero.reservation_id}:settle`,
    );
    expect(txZero).toBeDefined();
    expect(txZero?.kind).toBe('owner_date_settle');
    expect(txZero?.label).toContain('mode=at_table');
    expect(t.c.db.scalar('SELECT COUNT(*) FROM ledger_entries WHERE transaction_id = ?', txZero!.transaction_id)).toBe(0);

    const settledInbox = readHouseInbox(t.c, 0, 50).items.find((i) => i.kind === 'owner_date_settled');
    expect(settledInbox?.payload).toMatchObject({
      reservation_id: resvZero.reservation_id,
      total_yen: 0,
      mode: 'at_table',
      per_head_yen: 0,
      dish_list: [],
    });

    // 2. 外部居民：主人点菜写私有 resident_events（不写 house_inbox），旁观者闯入包间看不到 date_order
    const tExt = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const extGuest = tExt.bot('客座食客', { entry: 'kumominato:station' });
    const intruder = tExt.bot('旁观者', { entry: 'kumominato:station' });
    const extOwner = setupOwner(tExt, { residentIds: [extGuest.id], topupYen: 50_000, tag: 'ext' });
    const extResv = createOwnerReservation(tExt.c, {
      request_id: 'ext-at-01',
      owner_id: extOwner.owner_id,
      resident_id: extGuest.id,
      place_id: KUMOKAIDAN,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
    });
    confirmOwnerReservation(tExt.c, extResv.reservation_id);
    tExt.c.commit(() => {
      tExt.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', extResv.room_place_id, extGuest.id);
    });
    tExt.run(18 * MIN);
    expect(arriveOwnerReservation(tExt.c, extResv.reservation_id).status).toBe('kept');

    const curBefore = tExt.c.cursorOf(extGuest.id);
    const inboxBefore = readHouseInbox(tExt.c, 0, 50).items.length;
    const kumoDish = place(KUMOKAIDAN)!.reservation!.menu[0]!;
    addOwnerReservationOrder(tExt.c, extResv.reservation_id, {
      request_id: 'ext-ord-01',
      ordered_by: 'owner',
      items: [{ id: kumoDish.id, qty: 2 }],
    });
    expect(readHouseInbox(tExt.c, 0, 50).items.length).toBe(inboxBefore);
    const extEvs = tExt.c.readResidentEvents(extGuest.id, curBefore, 20).events.filter((e) => e.type === 'owner_date_ordered');
    expect(extEvs).toHaveLength(1);
    expect(extEvs[0]!.data).toMatchObject({
      reservation_id: extResv.reservation_id,
      ordered_by: 'owner',
      dish_list: [`${kumoDish.name}×2`],
    });

    // 无预约第三方强行放到同包间看不到 date_order
    tExt.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', extResv.room_place_id, intruder.id);
    const intruderView = selfView(tExt.c, tExt.c.mustResident(intruder.id)) as any;
    expect(intruderView.here.date_order).toBeUndefined();

    const rec = runReconcile(t.c, 'at-table-zero');
    expect(rec.ok).toBe(true);
    expect(rec.findings).toEqual([]);
  });
});

describe('V2.0f 4：HTTP 桥接全链路、重启恢复补结算与动态切关', () => {
  it('HTTP 全流程 + 重启恢复按实点合计自动结算 + 动态切关阻断新单/加点但放行既有约会结算', async () => {
    const workDir = makeTmpDir('owner-at-table-http-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 17, 30),
      enableControlRoutes: true,
      cityOverrides: { ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: true } } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetchForRestart(`${h.bridgeUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${h.bridgeKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };

    const advanceHttp = async (ms: number) => {
      const res = await fetchForRestart(`${h.baseUrl}/__test/city/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms }),
      });
      expect(res.status).toBe(200);
    };

    // 1. GET /catalog（menu 关、atTable 开仍下发 restaurant_menus）
    const cat = await call('GET', '/catalog');
    expect(cat.status).toBe(200);
    expectSchemaValid('Catalog', cat.body, 'HTTP GET /catalog (atTable only)');
    expect(Object.keys(cat.body.mappings.restaurant_menus).sort()).toEqual([MIZUNE, KUMOKAIDAN, SEIRYO].sort());

    const venues = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venues.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venues.body);
    expect(venues.body.max_order_yen).toBe(200_000);

    const prin = await call('POST', '/owner/principal', {
      request_id: 'http-at-prin-01',
      display_name: 'HTTP到店主人',
      resident_ids: ['nia', 'claire'],
    });
    expect(prin.status).toBe(200);
    const ownerId = prin.body.owner_id as string;
    expect((await call('POST', '/owner/wallet/topup', { request_id: 'http-at-top-01', owner_id: ownerId, amount: 80_000 })).status).toBe(200);

    const startAt = jst('2026-11-18', 18, 0);
    const createReq = {
      request_id: 'http-at-resv-01',
      owner_id: ownerId,
      resident_id: 'nia',
      place_id: SEIRYO,
      mode: 'at_table',
      start_at: startAt,
      hold_until: jst('2026-11-18', 17, 50),
      owner_date_id: 'http-od-at-01',
    };
    expectSchemaValid('OwnerReservationCreateRequest', createReq);
    const created = await call('POST', '/owner/reservations', createReq);
    expect(created.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', created.body);
    const resvId = created.body.reservation_id as string;

    expect((await call('POST', `/owner/reservations/${resvId}/confirm`, { request_id: 'http-at-conf-01' })).status).toBe(200);

    // 室友赴约
    expect(
      (
        await call('POST', '/visits/prepare', {
          request_id: 'http-at-prep-01',
          protocol: 'city-bridge/1',
          vocab_version: 'vocab-test',
          mappings_version: 9,
          visit_id: 'v-http-at-01',
          actor_id: 'nia',
          owner_date_id: 'http-od-at-01',
          carry: { yen: 5000, items: [] },
          plan: {
            destination: SEIRYO,
            start_at_ms: h.clock.t,
            return_by_ms: startAt + 4 * HOUR,
            owner_date_id: 'http-od-at-01',
          },
          source_hold_ref: 'hold:v-http-at-01',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('POST', '/visits/v-http-at-01/commit', {
          request_id: 'http-at-comm-01',
          transfer_id: 'tr-http-at-01',
          domain_epoch: 1,
        })
      ).status,
    ).toBe(200);

    // 快进 35 分钟（18:05，室友已抵达星棱包间）→ 主人入席 → kept
    await advanceHttp(35 * MIN);
    const arrived = await call('POST', `/owner/reservations/${resvId}/arrive`, { request_id: 'http-at-arr-01' });
    expect(arrived.status).toBe(200);
    expect(arrived.body.status).toBe('kept');

    // 主人点第 1 轮，室友点第 2 轮
    const seiryoMenu = place(SEIRYO)!.reservation!.menu;
    const d1 = seiryoMenu[0]!;
    const d2 = seiryoMenu[2]!;
    const orderReq1 = {
      request_id: 'http-at-ord-01',
      ordered_by: 'owner',
      items: [{ id: d1.id, qty: 2 }],
    };
    expectSchemaValid('OwnerReservationOrderCreateRequest', orderReq1);
    const ord1 = await call('POST', `/owner/reservations/${resvId}/orders`, orderReq1);
    expect(ord1.status).toBe(200);
    expectSchemaValid('OwnerReservationOrderResponse', ord1.body);

    const ord2 = await call('POST', `/owner/reservations/${resvId}/orders`, {
      request_id: 'http-at-ord-02',
      ordered_by: 'resident',
      items: [{ id: d2.id, qty: 1 }],
    });
    expect(ord2.status).toBe(200);
    expectSchemaValid('OwnerReservationOrderResponse', ord2.body);
    const expectedTotal = d1.priceYen * 2 + d2.priceYen;
    expect(ord2.body.total_yen).toBe(expectedTotal);

    // 动态切关 atTable 开关：阻断继续加点，但不作废已有约会；模拟停机越过 20:00 重启恢复后按实点合计自动结算
    setOwnerDatesAtTableEnabled(h.city, false);
    const blockedOrd = await call('POST', `/owner/reservations/${resvId}/orders`, {
      request_id: 'http-at-ord-blocked',
      ordered_by: 'owner',
      items: [{ id: d1.id, qty: 1 }],
    });
    expect(blockedOrd.status).toBe(409);
    expect(blockedOrd.body.reason).toBe('at_table_disabled');

    // 停机 2 小时（越过 20:00 end_at）重启，启动恢复补跑自动结账
    await h.restart(2 * HOUR);
    const settled = await call('GET', `/owner/reservations/${resvId}`);
    expect(settled.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', settled.body);
    expect(settled.body.status).toBe('settled');
    expect(settled.body.settled_total_yen).toBe(expectedTotal);
    expect(settled.body.orders).toHaveLength(2);

    const rec = await call('GET', '/reconcile');
    expect(rec.status).toBe(200);
    expect(rec.body.owner_dates).toMatchObject({
      settled_dates: 1,
      settled_yen: expectedTotal,
      owner_balance_yen: 80_000 - expectedTotal,
    });

    // 父开关关闭时，未结束 at_table 邀约按现行流程作废
    setOwnerDatesAtTableEnabled(h.city, true);
    const resvVoid = await call('POST', '/owner/reservations', {
      request_id: 'http-at-void-01',
      owner_id: ownerId,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: jst('2026-11-19', 18, 0),
      hold_until: jst('2026-11-19', 17, 0),
      owner_date_id: 'http-od-at-void',
    });
    expect(resvVoid.status).toBe(200);
    setOwnerDatesEnabled(h.city, false);
    const voidedRow = h.city.db.get<{ status: string; cancel_reason: string }>(
      'SELECT status, cancel_reason FROM reservations WHERE reservation_id = ?',
      resvVoid.body.reservation_id,
    );
    expect(voidedRow).toEqual({ status: 'cancelled', cancel_reason: 'disabled' });
  });
});

describe('V2.0f 7：加点餐费预留保护、先点餐后送礼、自动散场与作废按本单解锁', () => {
  it('钱包 ¥5,000 订座不预扣，加点 ¥3,600 同步保留餐费，拦 ¥2,500 花束，补足后送礼并到点自动散场原子释放', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true }, atTable: { enabled: true } } as any,
    });
    const owner = setupOwner(t, { topupYen: 5_000, tag: 'hold-guard' });
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    // 1. 订座不预扣
    const resv = createOwnerReservation(t.c, {
      request_id: 'hold-guard-resv-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
      owner_date_id: 'od-hold-guard-01',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 5_000,
      held_yen: 0,
      available_yen: 5_000,
    });

    // 室友开 visit 并入包间，主人入席 → kept
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 2_000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-hold-guard-01',
    });
    kNia.commit();
    t.run(35 * MIN); // 18:05，室友已落座
    const kept = arriveOwnerReservation(t.c, resv.reservation_id);
    expect(kept.status).toBe('kept');

    // 2. 两轮加点合计 ¥3,600（¥1,800 × 1 + ¥1,800 × 1），每轮同事务保留餐费
    addOwnerReservationOrder(t.c, resv.reservation_id, {
      request_id: 'hold-guard-ord-01',
      ordered_by: 'owner',
      items: [{ id: 'mizune_app_chawanmushi', qty: 1 }],
    });
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 5_000,
      held_yen: 1_800,
      available_yen: 3_200,
    });

    addOwnerReservationOrder(t.c, resv.reservation_id, {
      request_id: 'hold-guard-ord-02',
      ordered_by: 'resident',
      items: [{ id: 'mizune_app_chawanmushi', qty: 1 }],
    });
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 5_000,
      held_yen: 3_600,
      available_yen: 1_400,
    });
    // 进行中对账：accounts.held 与未结算 at_table 餐费一致
    const recDuring = runReconcile(t.c, 'at-table-held-during');
    expect(recDuring.ok).toBe(true);
    expect(recDuring.findings).toEqual([]);

    // 3. 随后尝试送 ¥2,500 小花束（当面与下整点均须因可用余额 ¥1,400 < ¥2,500 被拒，保护已承诺餐费）
    rejects(
      () =>
        createOwnerGift(t.c, {
          request_id: 'hold-guard-gift-inperson-fail',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          item: 'gift_bouquet_small',
          note: '超可用余额送花',
          deliver: 'in_person',
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    rejects(
      () =>
        createOwnerGift(t.c, {
          request_id: 'hold-guard-gift-nexthour-fail',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          item: 'gift_bouquet_small',
          note: '超可用余额送花',
          deliver: 'next_hour',
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    // 可用余额 ¥1,400 也不足以新订 ¥1,800 的点菜预约或再加点 ¥1,800 茶碗蒸
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'hold-guard-new-resv-fail',
          owner_id: owner.owner_id,
          resident_id: 'claire',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: 'mizune_app_chawanmushi', qty: 1 }],
          start_at: jst('2026-11-19', 18, 0),
          hold_until: jst('2026-11-19', 17, 0),
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    rejects(
      () =>
        addOwnerReservationOrder(t.c, resv.reservation_id, {
          request_id: 'hold-guard-ord-03-fail',
          ordered_by: 'owner',
          items: [{ id: 'mizune_app_chawanmushi', qty: 1 }],
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 5_000,
      held_yen: 3_600,
      available_yen: 1_400,
    });

    // 4. 补额 ¥1,100 使可用余额恰好 ¥2,500 → 送 ¥2,500 花束成功，余额降至 ¥3,600 且餐费保留仍为 ¥3,600
    topupOwnerWallet(t.c, { request_id: 'hold-guard-top-1100', owner_id: owner.owner_id, amount: 1_100 });
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 6_100,
      held_yen: 3_600,
      available_yen: 2_500,
    });
    const giftOk = createOwnerGift(t.c, {
      request_id: 'hold-guard-gift-ok',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      item: 'gift_bouquet_small',
      note: '预算内小花束',
      deliver: 'in_person',
    });
    expect(giftOk.status).toBe('delivered');
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 3_600,
      held_yen: 3_600,
      available_yen: 0,
    });

    // 5. 到 end_at 自动散场：原子释放 ¥3,600 保留并扣 ¥3,600 实际餐费，不会报 insufficient_funds 或卡死在 kept
    t.run(2 * HOUR); // 18:05 + 2h = 20:05，越过 20:00 end_at 触发 owner_date_settle
    const settled = getOwnerReservation(t.c, resv.reservation_id);
    expect(settled.status).toBe('settled');
    expect(settled.settled_total_yen).toBe(3_600);
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 0,
      held_yen: 0,
      available_yen: 0,
    });
    const recAfter = runReconcile(t.c, 'at-table-auto-settle-after-gift');
    expect(recAfter.ok).toBe(true);
    expect(recAfter.findings).toEqual([]);
    expect(ledgerImbalance(t.c)).toBe(0);
  });

  it('关父开关作废未结算 at_table 邀约时按本单解锁已保留餐费且对账全绿', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, atTable: { enabled: true } } as any,
    });
    const owner = setupOwner(t, { topupYen: 10_000, tag: 'void-unhold' });
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    const resv = createOwnerReservation(t.c, {
      request_id: 'void-unhold-resv-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'at_table',
      start_at: startAt,
      hold_until: holdUntil,
      owner_date_id: 'od-void-unhold-01',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);
    t.c.commit(() => {
      t.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', resv.room_place_id, t.residentOf('nia'));
    });
    t.run(20 * MIN);
    arriveOwnerReservation(t.c, resv.reservation_id);

    addOwnerReservationOrder(t.c, resv.reservation_id, {
      request_id: 'void-unhold-ord-01',
      ordered_by: 'owner',
      items: [{ id: 'mizune_app_sashimi', qty: 1 }],
    });
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 10_000,
      held_yen: 3_600,
      available_yen: 6_400,
    });

    // 关闭父开关作废本单：按本单解锁 ¥3,600，余额完整回到可用余额
    setOwnerDatesEnabled(t.c, false);
    expect(getOwnerWallet(t.c, owner.owner_id)).toMatchObject({
      balance_yen: 10_000,
      held_yen: 0,
      available_yen: 10_000,
    });
    const rec = runReconcile(t.c, 'at-table-void-unhold');
    expect(rec.ok).toBe(true);
    expect(rec.findings).toEqual([]);
  });
});
