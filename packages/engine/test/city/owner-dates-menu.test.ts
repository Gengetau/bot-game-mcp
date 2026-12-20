/**
 * 晴空都 V2.0e（#813）主人邀约点菜模式综合测试：
 *  1. 目录与 mappings v8：三家预约餐厅各自具备 8~16 道菜品（含前菜/主菜/甜点/饮品、整数日元单价、是否限量），
 *     随 mappings v8（restaurant_menus）下发并与 docs/city/mappings.json 逐字一致；
 *  2. 开关门控（city.ownerDates.menu.enabled / BOTGAME_CITY_OWNER_DATES_MENU，默认关且依赖 city.ownerDates.enabled）：
 *     关时拒绝 mode=menu（BAD_REQUEST / menu_disabled）、目录与场馆均不下发 menu、套餐模式对外逐字节不变；
 *  3. 发起校验：至少 1 道菜、每道份数 1~9（含重复项合并校验）、菜品必须属于本店、主人钱包余额校验、单笔合计上限校验；
 *  4. 锁价不变量：发起时锁定 total_yen 与 per_head_yen = Math.round(total_yen / 2)，后续菜单改价不影响已发起邀约与结账金额；
 *  5. 结算与账本：自动到点与提前 /finish 均按锁定 total_yen 扣款，账本流水备注带 mode，对账零误差，套餐模式回归不变；
 *  6. 真实 HTTP 隔离实例冒烟 + Ajv Schema 校验 + 隐私隔离；
 *  7. Schema v10 → v11 迁移、--to 10 降级脚本（作废未结算 menu 邀约并清场、保留已结算账务）与真实 v10 引擎对账闭环。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { SqliteDb } from '../../src/core/sqlite.js';
import { localToUtc } from '../../src/core/time.js';
import { loadConfig } from '../../src/config.js';
import { CITY_SCHEMA, CITY_SCHEMA_VERSION } from '../../src/city/db.js';
import { renderCityPage } from '../../src/city/http.js';
import {
  CITY_CATALOG_VERSION,
  MAPPINGS,
  SHOPS,
  accountBalance,
  arriveOwnerReservation,
  confirmOwnerReservation,
  createOwnerPrincipal,
  createOwnerReservation,
  finishOwnerReservation,
  getOwnerReservation,
  getOwnerWallet,
  isOwnerDatesMenuEnabled,
  ledgerImbalance,
  listOwnerVenues,
  mappingsForBridge,
  place,
  prepareVisit,
  publicCityView,
  readHouseInbox,
  reservationPlaces,
  runReconcile,
  setOwnerDatesMenuEnabled,
  topupOwnerWallet,
  validateCatalog,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';
import { createIsolatedCityHarness, type IsolatedCityHarness } from './test-harness.js';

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
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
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
  const tag = opts.tag ?? 'menu';
  const principal = createOwnerPrincipal(t.c, {
    request_id: `menu-prin-${tag}`,
    display_name: opts.displayName ?? '晚宴同行人',
    resident_ids: opts.residentIds ?? ['nia', 'claire'],
  });
  if ((opts.topupYen ?? 0) > 0) {
    topupOwnerWallet(t.c, {
      request_id: `menu-topup-${tag}`,
      owner_id: principal.owner_id,
      amount: opts.topupYen,
    });
  }
  return principal;
}

describe('V2.0e 1：餐厅菜单目录与 mappings v8', () => {
  it('三家预约餐厅各有 8~16 道菜品、覆盖四类分类，并与 mappings v8 逐字对齐', () => {
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(MAPPINGS.version).toBe(9);
    expect(validateCatalog()).toEqual([]);

    const venues = reservationPlaces();
    expect(venues.map((v) => v.id)).toEqual([MIZUNE, SEIRYO, KUMOKAIDAN]);

    const seenIds = new Set<string>();
    const validCategories = new Set(['appetizer', 'main', 'dessert', 'drink']);
    for (const v of venues) {
      const menu = v.reservation!.menu;
      expect(menu.length, v.id).toBeGreaterThanOrEqual(8);
      expect(menu.length, v.id).toBeLessThanOrEqual(16);
      const cats = new Set<string>();
      for (const dish of menu) {
        expect(dish.id.length).toBeGreaterThan(0);
        expect(seenIds.has(dish.id), `重复菜品 id ${dish.id}`).toBe(false);
        seenIds.add(dish.id);
        expect(dish.name.length).toBeGreaterThan(0);
        expect(validCategories.has(dish.category), dish.id).toBe(true);
        expect(Number.isInteger(dish.priceYen) && dish.priceYen > 0, dish.id).toBe(true);
        expect(typeof dish.limited, dish.id).toBe('boolean');
        cats.add(dish.category);
      }
      expect([...cats].sort()).toEqual(['appetizer', 'dessert', 'drink', 'main']);
      expect(MAPPINGS.restaurant_menus?.[v.id]).toEqual(
        menu.map((d) => ({
          id: d.id,
          name: d.name,
          category: d.category,
          price_yen: d.priceYen,
          limited: d.limited,
        })),
      );
    }

    // 开关关时 mappingsForBridge(false) 不下发 restaurant_menus；开菜单时含 restaurant_menus，全开时与 MAPPINGS 一致
    expect(mappingsForBridge(false)).toEqual({
      version: 9,
      items: MAPPINGS.items,
      effects: MAPPINGS.effects,
    });
    expect('restaurant_menus' in mappingsForBridge(false)).toBe(false);
    expect(mappingsForBridge(true)).toEqual({
      version: 9,
      items: MAPPINGS.items,
      effects: MAPPINGS.effects,
      restaurant_menus: MAPPINGS.restaurant_menus,
    });
    expect(mappingsForBridge(true, true)).toEqual(MAPPINGS);
  });
});

describe('V2.0e 2：开关 city.ownerDates.menu.enabled（默认关与父开关依赖）', () => {
  it('配置默认 false，支持环境变量 BOTGAME_CITY_OWNER_DATES_MENU 且依赖 city.ownerDates.enabled', () => {
    const defCfg = loadConfig(undefined, {});
    expect(defCfg.city.ownerDates).toEqual({ enabled: false, menu: { enabled: false }, atTable: { enabled: false } });

    const envMenuOnly = loadConfig(undefined, { BOTGAME_CITY_OWNER_DATES_MENU: '1' });
    expect(envMenuOnly.city.ownerDates).toEqual({ enabled: false, menu: { enabled: true }, atTable: { enabled: false } });

    const envBoth = loadConfig(undefined, { BOTGAME_CITY_OWNER_DATES: '1', BOTGAME_CITY_OWNER_DATES_MENU: 'true' });
    expect(envBoth.city.ownerDates).toEqual({ enabled: true, menu: { enabled: true }, atTable: { enabled: false } });

    // 父开关关闭时，即使子开关为 true 也不生效
    const tParentOff = makeCity({ at: jst('2026-11-18', 15, 0), ownerDates: { enabled: false, menu: { enabled: true } } });
    expect(isOwnerDatesMenuEnabled(tParentOff.c)).toBe(false);
    rejects(() => listOwnerVenues(tParentOff.c, '2026-11-18'), 'CONFLICT', 'disabled');
  });

  it('关开关时拒绝 mode=menu（BAD_REQUEST/menu_disabled）、venues 不下发 menu、套餐模式回归逐字节不变', () => {
    const t = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: false } },
    });
    expect(isOwnerDatesMenuEnabled(t.c)).toBe(false);
    const owner = setupOwner(t, { topupYen: 100_000, tag: 'menu-off' });

    const venues = listOwnerVenues(t.c, '2026-11-18');
    expectSchemaValid('OwnerVenuesResponse', venues);
    expect('max_order_yen' in venues).toBe(false);
    for (const v of venues.venues) {
      expect('menu' in v).toBe(false);
    }

    const mizuneDish = place(MIZUNE)!.reservation!.menu[0]!;
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'menu-off-req-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: mizuneDish.id, qty: 2 }],
          start_at: jst('2026-11-18', 18, 0),
          hold_until: jst('2026-11-18', 17, 0),
        }),
      'BAD_REQUEST',
      'menu_disabled',
    );

    // 套餐模式完全不变：响应中不新增 mode / total_yen / per_head_yen / menu_items / dish_list
    const courseResv = createOwnerReservation(t.c, {
      request_id: 'course-off-req-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 0),
    });
    expectSchemaValid('OwnerReservationDetail', courseResv);
    expect('mode' in courseResv).toBe(false);
    expect('total_yen' in courseResv).toBe(false);
    expect('per_head_yen' in courseResv).toBe(false);
    expect('menu_items' in courseResv).toBe(false);
    expect('dish_list' in courseResv).toBe(false);
    expect(courseResv.course).toBe('mizune_a');
    expect(courseResv.course_price_yen).toBe(9000);
  });
});

describe('V2.0e 3：点菜发起校验、锁价不变量与结算账本', () => {
  it('校验空菜单/份数越界/重复项合并超9/非本店菜品/余额不足/超单笔上限/混传模式', () => {
    const t = makeCity({
      at: jst('2026-11-18', 15, 0),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    expect(isOwnerDatesMenuEnabled(t.c)).toBe(true);
    const owner = setupOwner(t, { topupYen: 15_000, tag: 'validate' });

    const mizuneMenu = place(MIZUNE)!.reservation!.menu;
    const seiryoMenu = place(SEIRYO)!.reservation!.menu;
    const kumoMenu = place(KUMOKAIDAN)!.reservation!.menu;
    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 0);

    // 1. 至少 1 道菜
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-empty-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'bad_menu_items',
    );

    // 2. 每道份数 1~9（0、10、小数、合并后 > 9 均拒）
    for (const [idx, badItems] of [
      [{ id: mizuneMenu[0]!.id, qty: 0 }],
      [{ id: mizuneMenu[0]!.id, qty: 10 }],
      [{ id: mizuneMenu[0]!.id, qty: 1.5 }],
      [
        { id: mizuneMenu[0]!.id, qty: 5 },
        { id: mizuneMenu[0]!.id, qty: 5 },
      ],
    ].entries()) {
      rejects(
        () =>
          createOwnerReservation(t.c, {
            request_id: `val-qty-00${idx}`,
            owner_id: owner.owner_id,
            resident_id: 'nia',
            place_id: MIZUNE,
            mode: 'menu',
            items: badItems,
            start_at: startAt,
            hold_until: holdUntil,
          }),
        'BAD_REQUEST',
        'bad_quantity',
      );
    }

    // 3. 非本店菜品（点星棱的菜到水音）与不存在菜品
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-other-shop-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: seiryoMenu[0]!.id, qty: 1 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'CONFLICT',
      'bad_menu_item',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-unknown-dish-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: 'no_such_dish', qty: 1 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'CONFLICT',
      'bad_menu_item',
    );

    // 4. 余额不足（钱包 ¥15,000，点 ¥5,800 × 3 = ¥17,400）
    const wagyu = mizuneMenu.find((d) => d.priceYen >= 5000)!;
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-poor-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          items: [{ id: wagyu.id, qty: 3 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );

    // 5. 超过单笔上限（默认 ¥200,000）：给主人充足余额，点云阶最贵几道各 9 份超 ¥200,000
    topupOwnerWallet(t.c, { request_id: 'val-topup-rich', owner_id: owner.owner_id, amount: 500_000 });
    const expensive = [...kumoMenu].sort((a, b) => b.priceYen - a.priceYen).slice(0, 4);
    const overErr = rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-over-cap-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: KUMOKAIDAN,
          mode: 'menu',
          items: expensive.map((d) => ({ id: d.id, qty: 9 })),
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'exceeds_max_total',
    );
    expect(overErr.data?.max_total_yen).toBe(200_000);
    expect(Number(overErr.data?.total_yen)).toBeGreaterThan(200_000);

    // 6. 混传 mode=menu + course 或 mode=course + items
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-mix-001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'menu',
          course: 'mizune_a',
          items: [{ id: mizuneMenu[0]!.id, qty: 1 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'bad_mode',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'val-mix-002',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          mode: 'course',
          course: 'mizune_a',
          items: [{ id: mizuneMenu[0]!.id, qty: 1 }],
          start_at: startAt,
          hold_until: holdUntil,
        }),
      'BAD_REQUEST',
      'bad_menu_items',
    );
  });

  it('菜单改价不影响已锁定金额与结算扣款；账本备注带 mode；奇数合计 per_head 四舍五入', () => {
    const t = makeCity({
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    const owner = setupOwner(t, { topupYen: 100_000, tag: 'pricelock' });

    const mizuneMenu = place(MIZUNE)!.reservation!.menu as readonly { id: string; name: string; priceYen: number }[];
    const dishA = mizuneMenu[0]!;
    const dishB = mizuneMenu[1]!;
    const origPriceA = dishA.priceYen;
    const origPriceB = dishB.priceYen;

    const startAt = jst('2026-11-18', 18, 0);
    const holdUntil = jst('2026-11-18', 17, 50);

    try {
      // 1. 发起点菜邀约（含同菜重复项自动合并：dishA 1+1=2，dishB 1）
      const expectedTotal = origPriceA * 2 + origPriceB;
      const expectedPerHead = Math.round(expectedTotal / 2);
      const resv = createOwnerReservation(t.c, {
        request_id: 'pl-menu-resv-001',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        place_id: MIZUNE,
        mode: 'menu',
        items: [
          { id: dishA.id, qty: 1 },
          { id: dishB.id, qty: 1 },
          { id: dishA.id, qty: 1 },
        ],
        start_at: startAt,
        hold_until: holdUntil,
        owner_date_id: 'od-menu-pricelock',
      });
      expectSchemaValid('OwnerReservationDetail', resv);
      expect(resv.mode).toBe('menu');
      expect(resv.course).toBeNull();
      expect(resv.course_name).toBeNull();
      expect(resv.course_price_yen).toBeNull();
      expect(resv.total_yen).toBe(expectedTotal);
      expect(resv.per_head_yen).toBe(expectedPerHead);
      expect(resv.menu_items).toEqual([
        expect.objectContaining({
          id: dishA.id,
          name: dishA.name,
          qty: 2,
          unit_price_yen: origPriceA,
          subtotal_yen: origPriceA * 2,
          label: `${dishA.name}×2`,
        }),
        expect.objectContaining({
          id: dishB.id,
          name: dishB.name,
          qty: 1,
          unit_price_yen: origPriceB,
          subtotal_yen: origPriceB,
          label: `${dishB.name}×1`,
        }),
      ]);
      expect(resv.dish_list).toEqual([`${dishA.name}×2`, `${dishB.name}×1`]);

      // 2. 发起后把两道菜都大幅涨价，再走确认 → 赴约 → 结算
      dishA.priceYen = origPriceA + 5000;
      dishB.priceYen = origPriceB + 3001; // 顺便造一个奇数单价给新单测四舍五入

      // 查询旧单金额仍为下单时锁定价
      const fetched = getOwnerReservation(t.c, resv.reservation_id);
      expect(fetched.total_yen).toBe(expectedTotal);
      expect(fetched.per_head_yen).toBe(expectedPerHead);
      expect(fetched.menu_items![0]!.unit_price_yen).toBe(origPriceA);

      confirmOwnerReservation(t.c, resv.reservation_id);
      const kNia = t.kernel('nia');
      prepareVisit(t.c, {
        ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
        owner_date_id: 'od-menu-pricelock',
      });
      kNia.commit();
      t.run(15 * MIN); // 17:45，入席窗开启
      const kept = arriveOwnerReservation(t.c, resv.reservation_id);
      expect(kept.status).toBe('kept');

      // 提前 /finish 结算：严格按锁定 total 扣，不按涨价后重算
      const settled = finishOwnerReservation(t.c, resv.reservation_id);
      expectSchemaValid('OwnerReservationDetail', settled);
      expect(settled.status).toBe('settled');
      expect(settled.settled_total_yen).toBe(expectedTotal);
      expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(100_000 - expectedTotal);
      expect(accountBalance(t.c, SHOPS)).toBe(expectedTotal);

      // 账本流水备注带 mode
      const tx = t.c.db.get<{ kind: string; label: string }>(
        'SELECT kind, label FROM ledger_transactions WHERE cause_key = ?',
        `owner_date:${resv.reservation_id}:settle`,
      );
      expect(tx?.kind).toBe('owner_date_settle');
      expect(tx?.label).toContain('menu');

      // house_inbox 收到带 mode / per_head_yen / dish_list 的 owner_date_settled
      const settledInbox = readHouseInbox(t.c, 0, 50).items.find((i) => i.kind === 'owner_date_settled');
      expect(settledInbox?.payload).toMatchObject({
        reservation_id: resv.reservation_id,
        owner_date_id: 'od-menu-pricelock',
        total_yen: expectedTotal,
        mode: 'menu',
        per_head_yen: expectedPerHead,
        dish_list: [`${dishA.name}×2`, `${dishB.name}×1`],
      });

      // 3. 改价后新发起的一单锁定新价，且奇数合计 per_head = Math.round(total / 2)
      const oddResv = createOwnerReservation(t.c, {
        request_id: 'pl-menu-odd-001',
        owner_id: owner.owner_id,
        resident_id: 'claire',
        place_id: MIZUNE,
        mode: 'menu',
        items: [{ id: dishB.id, qty: 1 }],
        start_at: jst('2026-11-18', 19, 0),
        hold_until: jst('2026-11-18', 18, 30),
      });
      const newPriceB = origPriceB + 3001;
      expect(oddResv.total_yen).toBe(newPriceB);
      expect(oddResv.per_head_yen).toBe(Math.round(newPriceB / 2));

      // 4. 开启点菜开关时，套餐模式照常工作且账本备注带 course
      const courseResv = createOwnerReservation(t.c, {
        request_id: 'pl-course-001',
        owner_id: owner.owner_id,
        resident_id: 'claire',
        place_id: SEIRYO,
        course: 'seiryo_a',
        start_at: jst('2026-11-18', 19, 0),
        hold_until: jst('2026-11-18', 18, 30),
        owner_date_id: 'od-course-reg',
      });
      expect(courseResv.mode).toBe('course');
      expect(courseResv.total_yen).toBe(24_000);
      expect(courseResv.per_head_yen).toBe(12_000);
      expect(courseResv.menu_items).toEqual([]);
      expect(courseResv.dish_list).toEqual([]);

      expect(runReconcile(t.c, 'menu-pricelock').ok).toBe(true);
    } finally {
      dishA.priceYen = origPriceA;
      dishB.priceYen = origPriceB;
    }
  });
});

describe('V2.0e 4：HTTP 桥接全链路与隐私隔离', () => {
  it('GET /catalog 与 GET /owner/venues 随开关控制 menu 下发；点菜全程 HTTP + Ajv + 对账全过且零公开泄漏', async () => {
    const workDir = makeTmpDir('owner-menu-http-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 17, 30),
      enableControlRoutes: true,
      cityOverrides: { ownerDates: { enabled: true, menu: { enabled: true } } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${h.bridgeUrl}${path}`, {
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
      const res = await fetch(`${h.baseUrl}/__test/city/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms }),
      });
      expect(res.status).toBe(200);
    };

    // 1. GET /catalog 含 mappings v8 及 restaurant_menus
    const cat = await call('GET', '/catalog');
    expect(cat.status).toBe(200);
    expectSchemaValid('Catalog', cat.body, 'HTTP GET /catalog (menu enabled)');
    expect(cat.body.mappings.version).toBe(9);
    expect(Object.keys(cat.body.mappings.restaurant_menus).sort()).toEqual([MIZUNE, KUMOKAIDAN, SEIRYO].sort());

    // 2. GET /owner/venues 含顶层 max_order_yen 与三家餐厅 menu
    const venuesRes = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venuesRes.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venuesRes.body);
    expect(venuesRes.body.max_order_yen).toBe(200_000);
    const seiryoVenue = venuesRes.body.venues.find((v: any) => v.place_id === SEIRYO);
    expect(seiryoVenue.menu.length).toBeGreaterThanOrEqual(8);

    // 3. 建档、充值、发起点菜邀约、确认、室友赴约、主人入席、自动到点结算
    const prin = await call('POST', '/owner/principal', {
      request_id: 'http-menu-prin-01',
      display_name: '点菜同行人',
      resident_ids: ['nia'],
    });
    expect(prin.status).toBe(200);
    const ownerId = prin.body.owner_id as string;
    expect((await call('POST', '/owner/wallet/topup', { request_id: 'http-menu-top-01', owner_id: ownerId, amount: 80_000 })).status).toBe(200);

    const d1 = seiryoVenue.menu[0];
    const d2 = seiryoVenue.menu[3];
    const expectedTotal = d1.price_yen * 2 + d2.price_yen * 1;
    const expectedPerHead = Math.round(expectedTotal / 2);

    const startAt = jst('2026-11-18', 18, 0);
    const createReq = {
      request_id: 'http-menu-resv-01',
      owner_id: ownerId,
      resident_id: 'nia',
      place_id: SEIRYO,
      mode: 'menu',
      items: [
        { id: d1.id, qty: 2 },
        { id: d2.id, qty: 1 },
      ],
      start_at: startAt,
      hold_until: jst('2026-11-18', 17, 50),
      owner_date_id: 'http-od-menu-01',
    };
    expectSchemaValid('OwnerReservationCreateRequest', createReq);
    const created = await call('POST', '/owner/reservations', createReq);
    expect(created.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', created.body);
    expect(created.body).toMatchObject({
      mode: 'menu',
      total_yen: expectedTotal,
      per_head_yen: expectedPerHead,
      dish_list: [`${d1.name}×2`, `${d2.name}×1`],
    });
    const resvId = created.body.reservation_id as string;

    expect((await call('POST', `/owner/reservations/${resvId}/confirm`, { request_id: 'http-menu-conf-01' })).status).toBe(200);

    // 室友赴约
    const prep = await call('POST', '/visits/prepare', {
      request_id: 'http-menu-prep-01',
      protocol: 'city-bridge/1',
      vocab_version: 'vocab-test',
      mappings_version: 9,
      visit_id: 'v-http-menu-01',
      actor_id: 'nia',
      owner_date_id: 'http-od-menu-01',
      carry: { yen: 5000, items: [] },
      plan: {
        destination: SEIRYO,
        start_at_ms: h.clock.t,
        return_by_ms: startAt + 4 * HOUR,
        owner_date_id: 'http-od-menu-01',
      },
      source_hold_ref: 'hold:v-http-menu-01',
    });
    expect(prep.status).toBe(200);
    expect(
      (
        await call('POST', '/visits/v-http-menu-01/commit', {
          request_id: 'http-menu-comm-01',
          transfer_id: 'tr-http-menu-01',
          domain_epoch: 1,
        })
      ).status,
    ).toBe(200);

    // 快进 35 分钟（18:05，室友已抵达棱光街星棱包间）→ 主人入席 → kept
    await advanceHttp(35 * MIN);
    const arrived = await call('POST', `/owner/reservations/${resvId}/arrive`, { request_id: 'http-menu-arr-01' });
    expect(arrived.status).toBe(200);
    expect(arrived.body.status).toBe('kept');

    // 公开视图和 HTML 绝不泄露菜品邀约或主人
    const pubText = `${JSON.stringify(publicCityView(h.city))}\n${renderCityPage(h.city)}`;
    expect(pubText).not.toContain('点菜同行人');
    expect(pubText).not.toContain(resvId);

    // 快进越过 20:00 自动结账
    await advanceHttp(2 * HOUR + 5 * MIN);
    const settled = await call('GET', `/owner/reservations/${resvId}`);
    expect(settled.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', settled.body);
    expect(settled.body.status).toBe('settled');
    expect(settled.body.settled_total_yen).toBe(expectedTotal);

    const rec = await call('GET', '/reconcile');
    expect(rec.status).toBe(200);
    expectSchemaValid('ReconcileResponse', rec.body);
    expect(rec.body.owner_dates).toMatchObject({
      settled_dates: 1,
      settled_yen: expectedTotal,
      owner_balance_yen: 80_000 - expectedTotal,
    });
  });

  it('非默认单笔上限（ownerDateMaxTotalYen=100）：点菜有效时 /owner/venues 顶层返回 max_order_yen 且与拦截口径一致，关开关不下发', async () => {
    // 1. 关点菜开关时即使配了非默认上限，listOwnerVenues 也不下发 max_order_yen
    const tOff = makeCity({
      at: jst('2026-11-18', 15, 0),
      params: { ownerDateMaxTotalYen: 100 },
      ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: false } },
    });
    const venuesOff = listOwnerVenues(tOff.c, '2026-11-18');
    expectSchemaValid('OwnerVenuesResponse', venuesOff);
    expect('max_order_yen' in venuesOff).toBe(false);

    // 2. 隔离 HTTP 实例开启点菜并设非默认上限 ¥100：GET /owner/venues 返回 max_order_yen: 100，点 ¥1,800 菜被拒
    const workDir = makeTmpDir('owner-menu-custom-cap-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 17, 30),
      cityParams: { ownerDateMaxTotalYen: 100 },
      cityOverrides: { ownerDates: { enabled: true, menu: { enabled: true } } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${h.bridgeUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${h.bridgeKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };

    const venuesRes = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venuesRes.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venuesRes.body, 'HTTP GET /owner/venues (custom cap)');
    expect(venuesRes.body.max_order_yen).toBe(100);

    const prin = await call('POST', '/owner/principal', {
      request_id: 'custom-cap-prin-01',
      display_name: '限额校验人',
      resident_ids: ['nia'],
    });
    expect(prin.status).toBe(200);
    expect(
      (await call('POST', '/owner/wallet/topup', { request_id: 'custom-cap-top-01', owner_id: prin.body.owner_id, amount: 50_000 })).status,
    ).toBe(200);

    const dish = place(MIZUNE)!.reservation!.menu[0]!; // ¥1,800
    const rejected = await call('POST', '/owner/reservations', {
      request_id: 'custom-cap-resv-01',
      owner_id: prin.body.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish.id, qty: 1 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe('BAD_REQUEST');
    expect(rejected.body.reason).toBe('exceeds_max_total');
    expect(rejected.body.max_total_yen).toBe(100);
    expect(rejected.body.total_yen).toBe(dish.priceYen);
  });
});

describe('V2.0e 5：Schema v10 → v11 迁移与 --to 10 回退脚本', () => {
  it('v10 升级 v11 → 产生未结算与已结算 menu 邀约 → --to 10 作废未结算并保留已结算 → v10 打开对账全绿 → 重升 v11 无损', () => {
    const dir = makeTmpDir('owner-menu-downgrade-');
    const file = join(dir, 'city.db');
    const v10Schema = { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 10) };

    const runDowngrade = (...args: string[]) =>
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10', ...args], { encoding: 'utf8' }).trim());

    // 1. 建立真实 v10 库并写入一条既有套餐预约
    const v10Db = new SqliteDb(file, v10Schema);
    expect(v10Db.userVersion()).toBe(10);
    v10Db.close();

    // 2. 用最新版（v15）打开并产生：1 笔已结算 course、1 笔已结算 menu、1 笔 kept menu（主人与室友在包间）、1 笔 held menu
    const t11 = makeCity({
      dbPath: file,
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    expect(t11.c.db.userVersion()).toBe(36);
    const owner = setupOwner(t11, { topupYen: 150_000, tag: 'dg10' });
    const mizuneMenu = place(MIZUNE)!.reservation!.menu;
    const seiryoMenu = place(SEIRYO)!.reservation!.menu;

    // 2a. 已结算 course 邀约（¥18,000）
    const rCourse = createOwnerReservation(t11.c, {
      request_id: 'dg10-course-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
      owner_date_id: 'od-dg10-course',
    });
    confirmOwnerReservation(t11.c, rCourse.reservation_id);

    // 2b. 已结算 menu 邀约（2 × dish0 + 1 × dish1）
    const rMenuSettled = createOwnerReservation(t11.c, {
      request_id: 'dg10-menu-settled-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: MIZUNE,
      mode: 'menu',
      items: [
        { id: mizuneMenu[0]!.id, qty: 2 },
        { id: mizuneMenu[1]!.id, qty: 1 },
      ],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
      owner_date_id: 'od-dg10-menu-settled',
    });
    confirmOwnerReservation(t11.c, rMenuSettled.reservation_id);

    // nia 和 claire 出门赴约并完成这两单结算
    const kNia = t11.kernel('nia');
    prepareVisit(t11.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-dg10-course',
    });
    kNia.commit();

    const kClaire = t11.kernel('claire');
    prepareVisit(t11.c, {
      ...kClaire.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-dg10-menu-settled',
    });
    kClaire.commit();

    t11.run(18 * MIN); // 17:48，两人均进入各自包间
    expect(arriveOwnerReservation(t11.c, rCourse.reservation_id).status).toBe('kept');
    finishOwnerReservation(t11.c, rCourse.reservation_id);
    expect(arriveOwnerReservation(t11.c, rMenuSettled.reservation_id).status).toBe('kept');
    finishOwnerReservation(t11.c, rMenuSettled.reservation_id);

    // 2c. 未结算 kept menu 邀约（主人与 nia 在水音包间内）
    const rMenuKept = createOwnerReservation(t11.c, {
      request_id: 'dg10-menu-kept-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: mizuneMenu[2]!.id, qty: 2 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 55),
      owner_date_id: 'od-dg10-menu-kept',
    });
    confirmOwnerReservation(t11.c, rMenuKept.reservation_id);
    // 让 nia 进入 rMenuKept 的包间，主人也入席 → kept
    t11.c.commit(() => {
      t11.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', rMenuKept.room_place_id, t11.residentOf('nia'));
    });
    expect(arriveOwnerReservation(t11.c, rMenuKept.reservation_id).status).toBe('kept');

    // 2d. 未结算 held menu 邀约（星棱）
    const rMenuHeld = createOwnerReservation(t11.c, {
      request_id: 'dg10-menu-held-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      mode: 'menu',
      items: [{ id: seiryoMenu[0]!.id, qty: 1 }],
      start_at: jst('2026-11-18', 19, 30),
      hold_until: jst('2026-11-18', 19, 0),
      owner_date_id: 'od-dg10-menu-held',
    });

    const settledMenuTotal = rMenuSettled.total_yen!;
    const niaResId = t11.residentOf('nia');
    expect(runReconcile(t11.c, 'v11-before-dg10').ok).toBe(true);
    t11.c.close();

    // 3. 先栈顶逐级降至 v11，再 --dry-run 预检报告未结算与已结算数量
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '35']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '34']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '33']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '29']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '28']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '27']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '26']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '25']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '24']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '23']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '22']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '21']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '20']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '19']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '18']);
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '17'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 18, to_version: 17 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '16'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 17, to_version: 16 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '15'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 16, to_version: 15 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 15, to_version: 14 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 14, to_version: 13 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 13, to_version: 12 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 12, to_version: 11 });
    const dry = runDowngrade('--dry-run');
    expect(dry).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 11,
      to_version: 10,
      menu_reservations_total: 3,
      menu_reservations_unfinished: 2,
      menu_reservations_settled: 1,
    });

    // 4. 正式执行 --to 10
    const rolled = runDowngrade();
    expect(rolled).toMatchObject({
      ok: true,
      from_version: 11,
      to_version: 10,
      voided_menu_reservations: 2,
      evicted_owners: 1,
      evacuated_residents: 1,
      inbox_voids_written: 2,
    });
    expect(existsSync(rolled.backup)).toBe(true);
    const bak = new DatabaseSync(rolled.backup, { readOnly: true });
    expect(bak.prepare('PRAGMA user_version').get()).toEqual({ user_version: 11 });
    bak.close();

    // 5. 降级后用 v10 schema 打开并检查：完整性、外键、表结构、作废状态、人员疏散、零和账本
    const v10After = new SqliteDb(file, v10Schema);
    expect(v10After.userVersion()).toBe(10);
    expect(v10After.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    expect(v10After.all('PRAGMA foreign_key_check')).toEqual([]);
    expect(v10After.scalar('SELECT COALESCE(SUM(balance), 0) FROM accounts')).toBe(0);

    // 未结算的 2 笔 menu 邀约全部作废（cancelled / system / disabled），未扣款
    for (const id of [rMenuKept.reservation_id, rMenuHeld.reservation_id]) {
      expect(v10After.get('SELECT status, cancel_by, cancel_reason FROM reservations WHERE reservation_id = ?', id)).toEqual({
        status: 'cancelled',
        cancel_by: 'system',
        cancel_reason: 'disabled',
      });
    }
    // 主人已离场，nia 已退回水音大厅
    expect(v10After.get('SELECT in_city, place_id FROM residents WHERE resident_id = ?', owner.owner_id)).toEqual({
      in_city: 0,
      place_id: null,
    });
    expect(v10After.get<{ place_id: string }>('SELECT place_id FROM residents WHERE resident_id = ?', niaResId)?.place_id).toBe(
      MIZUNE,
    );
    // 已结算 menu 邀约保留且 course_price_yen * 2 === settled_total_yen（兼容 v10 对账）
    const settledRow = v10After.get<{ course_price_yen: number; settled_total_yen: number; status: string }>(
      'SELECT course_price_yen, settled_total_yen, status FROM reservations WHERE reservation_id = ?',
      rMenuSettled.reservation_id,
    );
    expect(settledRow).toEqual({
      course_price_yen: settledMenuTotal / 2,
      settled_total_yen: settledMenuTotal,
      status: 'settled',
    });
    // house_inbox 收到 2 条 owner_date_void
    const voidRows = v10After.all<{ payload: string }>("SELECT payload FROM house_inbox WHERE kind = 'owner_date_void'");
    expect(voidRows.map((r) => JSON.parse(r.payload).owner_date_id).sort()).toEqual(['od-dg10-menu-held', 'od-dg10-menu-kept']);
    v10After.close();

    // 6. 重升回最新版（v15）：历史账务与对账全部通过
    const t11Re = makeCity({ dbPath: file, at: jst('2026-11-18', 18, 10), ownerDates: { enabled: true } });
    expect(t11Re.c.db.userVersion()).toBe(36);
    expect(ledgerImbalance(t11Re.c)).toBe(0);
    expect(runReconcile(t11Re.c, 'reupgrade-v11').ok).toBe(true);
    expect(getOwnerWallet(t11Re.c, owner.owner_id).balance_yen).toBe(150_000 - 18_000 - settledMenuTotal);
    t11Re.c.close();
  });

  it('HTTP 关开关时 GET /catalog 不下发 restaurant_menus，POST mode=menu 返回 400 BAD_REQUEST/menu_disabled；运行期切关仍放行既有 menu 结账', async () => {
    const workDir = makeTmpDir('owner-menu-http-off-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 17, 30),
      cityOverrides: { ownerDates: { enabled: true, menu: { enabled: false }, atTable: { enabled: false } } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${h.bridgeUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${h.bridgeKey}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };

    const cat = await call('GET', '/catalog');
    expect(cat.status).toBe(200);
    expectSchemaValid('Catalog', cat.body, 'HTTP GET /catalog (menu disabled)');
    expect(cat.body.mappings.version).toBe(9);
    expect('restaurant_menus' in cat.body.mappings).toBe(false);

    const venues = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venues.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venues.body);
    expect('max_order_yen' in venues.body).toBe(false);
    expect(venues.body.venues.every((v: Record<string, unknown>) => !('menu' in v))).toBe(true);

    const prin = await call('POST', '/owner/principal', {
      request_id: 'http-off-prin-01',
      display_name: '关开关同行人',
      resident_ids: ['nia'],
    });
    expect(prin.status).toBe(200);

    const bad = await call('POST', '/owner/reservations', {
      request_id: 'http-off-menu-01',
      owner_id: prin.body.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: place(MIZUNE)!.reservation!.menu[0]!.id, qty: 1 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('BAD_REQUEST');
    expect(bad.body.reason).toBe('menu_disabled');

    // 动态开关切换：开启后 GET /owner/venues 下发 max_order_yen 并可发起点菜，随后切关则不再下发且新点菜被拒、旧点菜照常结账
    setOwnerDatesMenuEnabled(h.city, true);
    expect(isOwnerDatesMenuEnabled(h.city)).toBe(true);
    const venuesOn = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venuesOn.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venuesOn.body);
    expect(venuesOn.body.max_order_yen).toBe(200_000);
    expect((await call('POST', '/owner/wallet/topup', { request_id: 'http-off-top-01', owner_id: prin.body.owner_id, amount: 50_000 })).status).toBe(200);
    const dish = place(MIZUNE)!.reservation!.menu[0]!;
    const created = await call('POST', '/owner/reservations', {
      request_id: 'http-toggle-menu-01',
      owner_id: prin.body.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish.id, qty: 2 }],
      start_at: jst('2026-11-18', 18, 0),
      hold_until: jst('2026-11-18', 17, 50),
    });
    expect(created.status).toBe(200);
    setOwnerDatesMenuEnabled(h.city, false);
    expect(isOwnerDatesMenuEnabled(h.city)).toBe(false);
    const venuesOffAgain = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venuesOffAgain.status).toBe(200);
    expect('max_order_yen' in venuesOffAgain.body).toBe(false);

    const blocked = await call('POST', '/owner/reservations', {
      request_id: 'http-toggle-menu-02',
      owner_id: prin.body.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      mode: 'menu',
      items: [{ id: dish.id, qty: 1 }],
      start_at: jst('2026-11-18', 19, 0),
      hold_until: jst('2026-11-18', 18, 30),
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.reason).toBe('menu_disabled');

    // 旧单详情仍保留 mode/menu_items/dish_list
    const detail = await call('GET', `/owner/reservations/${created.body.reservation_id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.mode).toBe('menu');
    expect(detail.body.total_yen).toBe(dish.priceYen * 2);
  });

  it('--to 10 门禁拒绝存在奇数日元已结算点菜邀约的库降级', () => {
    const dir = makeTmpDir('owner-menu-dg10-odd-');
    const file = join(dir, 'city.db');
    const t = makeCity({
      dbPath: file,
      at: jst('2026-11-18', 17, 30),
      ownerDates: { enabled: true, menu: { enabled: true } },
    });
    const owner = setupOwner(t, { topupYen: 50_000, tag: 'odd' });
    const dish = place(MIZUNE)!.reservation!.menu[0] as { id: string; priceYen: number };
    const orig = dish.priceYen;
    try {
      dish.priceYen = 1801;
      const resv = createOwnerReservation(t.c, {
        request_id: 'odd-dg10-resv-01',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        place_id: MIZUNE,
        mode: 'menu',
        items: [{ id: dish.id, qty: 1 }],
        start_at: jst('2026-11-18', 18, 0),
        hold_until: jst('2026-11-18', 17, 50),
        owner_date_id: 'od-odd-dg10',
      });
      confirmOwnerReservation(t.c, resv.reservation_id);
      t.c.commit(() => {
        t.c.db.run('UPDATE residents SET in_city = 1, place_id = ? WHERE resident_id = ?', resv.room_place_id, t.residentOf('nia'));
      });
      t.run(18 * MIN);
      arriveOwnerReservation(t.c, resv.reservation_id);
      finishOwnerReservation(t.c, resv.reservation_id);
    } finally {
      dish.priceYen = orig;
    }
    t.c.close();

    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '35']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '34']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '33']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '29']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '28']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '27']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '26']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '25']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '24']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '23']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '22']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '21']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '20']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '19']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '18']);
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '17'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 18, to_version: 17 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '16'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 17, to_version: 16 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '15'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 16, to_version: 15 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 15, to_version: 14 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 14, to_version: 13 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 13, to_version: 12 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 12, to_version: 11 });
    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10', '--dry-run'], { stdio: 'pipe' }),
    ).toThrow(/奇数日元/);
  });
});
