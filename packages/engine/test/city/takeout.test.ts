/**
 * 晴空都 V2.0c（#734）外卖系统综合测试：
 *  1. 目录配送菜单（两家店、6 样菜 carry_home:false）与 mappings v6（kind: dish 1:1）；
 *  2. 开关 city.takeout.enabled 默认关闭（菜单空、下单 409 disabled、house_inbox 不受影响、已接单不受关开关影响）；
 *  3. 正常下单 → 按时送达 → house_inbox（含营业时段边界、下雨 +10 分钟、中途打烊不影响已接单、游标分页）；
 *  4. 各类拒单（409: closed / below_minimum / too_many / bad_item / disabled；400 参数错；404 非室友）；
 *  5. 重复 request_id 幂等重放（含打烊/关开关后重放）与不同载荷 409 request_conflict；
 *  6. 重启恢复补送（不丢单、不重复送）与 MUST_COMPLETE_JOBS 退避重试；
 *  7. 超过 90 分钟超时失败 → 冲账（bridge:ai-house ↔ sys:shops）→ takeout_failed → 每日对账；
 *  8. 隐私隔离：零 public_events、零其他居民事件、零 bridge_outbox、公开/他人视图无外卖信息；
 *  9. Schema v7 → v8 → v7 → v8 升级与降级脚本（含挂单门禁与 seq 单调延续）；
 * 10. 冒烟用例：真实 HTTP 隔离实例下单 → 快进时间 → 送达 → house-inbox 查到记录 + JSON Schema 校验。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import { SqliteDb } from '../../src/core/sqlite.js';
import { localToUtc } from '../../src/core/time.js';
import { CITY_SCHEMA, CITY_SCHEMA_VERSION } from '../../src/city/db.js';
import {
  AREAS,
  BRIDGE,
  CITY_CATALOG_VERSION,
  MAPPINGS,
  SHOPS,
  TAKEOUT_TIMEOUT_MS,
  accountBalance,
  appendHouseInbox,
  applyWeather,
  bridgePayloadHash,
  cityPulseView,
  createCity,
  createTakeoutOrder,
  engineTypeOf,
  getTakeoutOrder,
  getTakeoutOrderByRequest,
  ingredientIdOf,
  isCarryHome,
  isTakeoutEnabled,
  itemType,
  kernelItemOf,
  ledgerImbalance,
  place,
  publicCityView,
  readHouseInbox,
  readOutbox,
  runReconcile,
  takeoutMenu,
  validateCatalog,
  type WeatherReading,
} from '../../src/city/index.js';
import { FakeClock } from '../helpers.js';
import { HOUR, HOUSE, MIN, makeCity, rejects } from './helpers.js';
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

const RAMEN_SHOP = 'hiyorizaka:ramen-shop';
const SHOTENGAI = 'hiyorizaka:shotengai';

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

function setRain(c: ReturnType<typeof createCity>, at: number, raining: boolean): void {
  const readings: WeatherReading[] = AREAS.map((a) => ({
    area: a.id,
    observed_at_ms: at,
    code: raining ? 61 : 1,
    temp_c: raining ? 13 : 18,
    precip_mm: raining ? 2.0 : 0,
    hourly: [{ at_ms: at, code: raining ? 61 : 1, temp_c: raining ? 13 : 18, precip_mm: raining ? 2.0 : 0 }],
  }));
  c.commit(() => applyWeather(c, readings, at));
}

describe('V2.0c 1：目录外卖配置、6 样菜与 mappings v6', () => {
  it('两家店带 delivery 字段，6 样菜 carry_home=false，不污染堂食 goods，validateCatalog 通过', () => {
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(validateCatalog()).toEqual([]);

    const ramen = place(RAMEN_SHOP)!;
    const shotengai = place(SHOTENGAI)!;
    expect(ramen.goods.map((g) => g.sku)).toEqual(['ramen', 'ramen_set']);
    expect(shotengai.goods).toHaveLength(10);

    expect(ramen.delivery).toMatchObject({
      hours: [
        { open: '11:00', close: '13:30' },
        { open: '17:00', close: '21:30' },
      ],
      deliveryFeeYen: 300,
      minOrderYen: 1500,
      maxItems: 8,
      etaMinutes: { min: 25, max: 35 },
      rainDelayMinutes: 10,
    });
    expect(ramen.delivery!.goods).toEqual([
      { sku: 'takeout_ramen', type: 'takeout_ramen', name: '出前酱油拉面', priceYen: 1050 },
      { sku: 'takeout_ramen_set', type: 'takeout_ramen_set', name: '出前拉面饺子套餐', priceYen: 1300 },
      { sku: 'takeout_gyoza', type: 'takeout_gyoza', name: '煎饺（6个）', priceYen: 450 },
    ]);

    expect(shotengai.delivery).toMatchObject({
      hours: [{ open: '10:30', close: '19:30' }],
      deliveryFeeYen: 300,
      minOrderYen: 1500,
      maxItems: 8,
      etaMinutes: { min: 20, max: 30 },
      rainDelayMinutes: 10,
    });
    expect(shotengai.delivery!.goods).toEqual([
      { sku: 'bento_grilled_fish', type: 'bento_grilled_fish', name: '烤鱼便当', priceYen: 850 },
      { sku: 'bento_karaage', type: 'bento_karaage', name: '炸鸡便当', priceYen: 800 },
      { sku: 'bento_hamburg', type: 'bento_hamburg', name: '汉堡排便当', priceYen: 900 },
    ]);

    const dishIds = [
      'takeout_ramen',
      'takeout_ramen_set',
      'takeout_gyoza',
      'bento_grilled_fish',
      'bento_karaage',
      'bento_hamburg',
    ];
    for (const id of dishIds) {
      const t = itemType(id);
      expect(t, `缺少物品类型 ${id}`).toBeDefined();
      expect(t!.kind).toBe('food');
      expect(isCarryHome(id)).toBe(false);
    }

    expect(MAPPINGS.version).toBe(9);
    for (const id of dishIds) {
      expect(kernelItemOf(id)).toEqual({ kind: 'dish', item: id });
      expect(engineTypeOf({ kind: 'dish', item: id })).toBeNull();
      expect(ingredientIdOf(id)).toBeNull();
    }
  });
});

describe('V2.0c 2：开关默认关、菜单查询、营业时段与下雨加成', () => {
  it('默认关闭：菜单返回空、下单返回 409 disabled、house_inbox 照常可读', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0) });
    expect(isTakeoutEnabled(t.c)).toBe(false);
    const menu = takeoutMenu(t.c);
    expect(menu).toEqual({ enabled: false, at_ms: t.clock.t, shops: [] });
    expectSchemaValid('TakeoutMenuResponse', menu);

    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-disabled-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen', qty: 2 }],
        }),
      'CONFLICT',
      'disabled',
    );
    expect(accountBalance(t.c, BRIDGE)).toBe(0);
    expect(accountBalance(t.c, SHOPS)).toBe(0);

    // house_inbox 不受外卖开关影响（以后 V2.2 也用）
    t.c.commit(() => appendHouseInbox(t.c, 'door_knock', { actor_id: 'nia', note: 'test' }, t.clock.t));
    const inbox = readHouseInbox(t.c, 0, 50);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({ seq: 1, kind: 'door_knock', payload: { actor_id: 'nia', note: 'test' } });
    expect(inbox.next_after_seq).toBe(1);
    expect(inbox.more).toBe(false);
  });

  it('开启后菜单反映营业时段边界与下雨 +10 分钟最早送达时间', () => {
    // 10:29：两家都没开
    const t = makeCity({ at: jst('2026-11-17', 10, 29), params: { takeoutEnabled: true } });
    expect(isTakeoutEnabled(t.c)).toBe(true);
    let m = takeoutMenu(t.c);
    expect(m.enabled).toBe(true);
    expect(m.shops).toHaveLength(2);
    expect(m.shops.find((s) => s.place_id === SHOTENGAI)).toMatchObject({
      open: false,
      earliest_eta_ms: null,
      next_open_at_ms: jst('2026-11-17', 10, 30),
    });
    expect(m.shops.find((s) => s.place_id === RAMEN_SHOP)).toMatchObject({
      open: false,
      earliest_eta_ms: null,
      next_open_at_ms: jst('2026-11-17', 11, 0),
    });

    // 10:30：小食堂开、拉面店未开
    t.clock.t = jst('2026-11-17', 10, 30);
    m = takeoutMenu(t.c);
    expect(m.shops.find((s) => s.place_id === SHOTENGAI)).toMatchObject({
      open: true,
      eta_min_minutes: 20,
      eta_max_minutes: 30,
      earliest_eta_ms: t.clock.t + 20 * MIN,
      delivery_fee_yen: 300,
      min_order_yen: 1500,
      max_items: 8,
    });
    expect(m.shops.find((s) => s.place_id === RAMEN_SHOP)!.open).toBe(false);

    // 12:00 下雨：两家都开且 ETA +10 分钟
    t.clock.t = jst('2026-11-17', 12, 0);
    setRain(t.c, t.clock.t, true);
    m = takeoutMenu(t.c);
    expectSchemaValid('TakeoutMenuResponse', m);
    expect(m.shops.find((s) => s.place_id === RAMEN_SHOP)).toMatchObject({
      open: true,
      raining: true,
      eta_min_minutes: 35,
      eta_max_minutes: 45,
      earliest_eta_ms: t.clock.t + 35 * MIN,
    });
    expect(m.shops.find((s) => s.place_id === SHOTENGAI)).toMatchObject({
      open: true,
      raining: true,
      eta_min_minutes: 30,
      eta_max_minutes: 40,
      earliest_eta_ms: t.clock.t + 30 * MIN,
    });

    // 13:30：拉面店午市截止（闭区间左开右闭 [11:00, 13:30)），下次 17:00
    t.clock.t = jst('2026-11-17', 13, 30);
    m = takeoutMenu(t.c);
    expect(m.shops.find((s) => s.place_id === RAMEN_SHOP)).toMatchObject({
      open: false,
      earliest_eta_ms: null,
      next_open_at_ms: jst('2026-11-17', 17, 0),
    });
    expect(m.shops.find((s) => s.place_id === SHOTENGAI)!.open).toBe(true);

    // 21:30：两家都打烊，下次营业在次日
    t.clock.t = jst('2026-11-17', 21, 30);
    m = takeoutMenu(t.c);
    expect(m.shops.find((s) => s.place_id === RAMEN_SHOP)).toMatchObject({
      open: false,
      next_open_at_ms: jst('2026-11-18', 11, 0),
    });
    expect(m.shops.find((s) => s.place_id === SHOTENGAI)).toMatchObject({
      open: false,
      next_open_at_ms: jst('2026-11-18', 10, 30),
    });
  });
});

describe('V2.0c 3：正常下单、送达、打烊不受影响、记账对账与游标分页', () => {
  it('两家店正常下单到送达、下雨加时、中途打烊照常送达、记账与对账一致', () => {
    // 13:20 下单拉面店（13:30 打烊），验证中途打烊不影响已接单
    const t = makeCity({ at: jst('2026-11-17', 13, 20), params: { takeoutEnabled: true }, seed: 'takeout-happy-1' });

    const r1 = createTakeoutOrder(t.c, {
      request_id: 'tko-order-ramen-001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [
        { sku: 'takeout_ramen', qty: 1 },
        { sku: 'takeout_gyoza', qty: 1 },
      ],
    });
    expectSchemaValid('TakeoutOrderReceipt', r1);
    expect(r1.subtotal_yen).toBe(1500);
    expect(r1.delivery_fee_yen).toBe(300);
    expect(r1.total_yen).toBe(1800);
    const delay1 = (r1.eta_ms - t.clock.t) / MIN;
    expect(delay1).toBeGreaterThanOrEqual(25);
    expect(delay1).toBeLessThanOrEqual(35);
    expect(r1.eta_ms).toBeGreaterThan(jst('2026-11-17', 13, 30)); // 送达时间在打烊之后

    // 下单即记账 bridge:ai-house -> sys:shops 且 orders 表记一条 visit_id 为空
    expect(accountBalance(t.c, BRIDGE)).toBe(-1800);
    expect(accountBalance(t.c, SHOPS)).toBe(1800);
    expect(ledgerImbalance(t.c)).toBe(0);
    const ordRow = t.c.db.get<any>('SELECT * FROM orders WHERE visit_id IS NULL');
    expect(ordRow).toMatchObject({
      resident_id: t.residentOf('nia'),
      visit_id: null,
      place_id: RAMEN_SHOP,
      quantity: 2,
      yen: 1800,
      status: 'completed',
    });

    // 在途状态可查询且对账通过
    const pendingView = getTakeoutOrder(t.c, r1.takeout_id);
    expectSchemaValid('TakeoutOrderDetail', pendingView);
    expect(pendingView.status).toBe('pending');
    // 按 request_id 只读核对：查得到同一笔；查不到 404 no_such_request（内核人工放款前据此确认引擎没接）
    expect(getTakeoutOrderByRequest(t.c, 'tko-order-ramen-001')).toEqual(pendingView);
    expect(() => getTakeoutOrderByRequest(t.c, 'tko-never-sent-01')).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND', reason: 'no_such_request' }),
    );
    expect(runReconcile(t.c, 'pending-takeout').ok).toBe(true);

    // 13:25 下雨时再点一单小食堂（用引擎 resident_id，payer = self）
    t.run(5 * MIN);
    setRain(t.c, t.clock.t, true);
    const claireResId = t.residentOf('claire');
    const r2 = createTakeoutOrder(t.c, {
      request_id: 'tko-order-bento-002',
      resident_id: claireResId,
      payer: 'self',
      place_id: SHOTENGAI,
      lines: [
        { sku: 'bento_grilled_fish', qty: 1 },
        { sku: 'bento_karaage', qty: 1 },
      ],
    });
    expect(r2.total_yen).toBe(850 + 800 + 300);
    const delay2 = (r2.eta_ms - t.clock.t) / MIN;
    expect(delay2).toBeGreaterThanOrEqual(30); // 20 + 10 rain
    expect(delay2).toBeLessThanOrEqual(40); // 30 + 10 rain

    // 推进 45 分钟，两单都已到点（期间拉面店已在 13:30 打烊）
    t.run(45 * MIN);

    const d1 = getTakeoutOrder(t.c, r1.takeout_id);
    const d2 = getTakeoutOrder(t.c, r2.takeout_id);
    expect(d1.status).toBe('delivered');
    expect(d1.delivered_at_ms).toBe(r1.eta_ms);
    expect(d2.status).toBe('delivered');
    expect(d2.delivered_at_ms).toBe(r2.eta_ms);

    // house_inbox 按 seq 升序分页读取
    const page1 = readHouseInbox(t.c, 0, 1);
    expectSchemaValid('HouseInboxResponse', page1);
    expect(page1.items).toHaveLength(1);
    expect(page1.more).toBe(true);
    expect(page1.items[0]!.seq).toBe(1);

    const page2 = readHouseInbox(t.c, page1.next_after_seq, 50);
    expectSchemaValid('HouseInboxResponse', page2);
    expect(page2.items).toHaveLength(1);
    expect(page2.more).toBe(false);
    expect(page2.items[0]!.seq).toBe(2);

    const allInbox = [...page1.items, ...page2.items];
    const deliv1 = allInbox.find((x) => x.payload.takeout_id === r1.takeout_id)!;
    expect(deliv1.kind).toBe('takeout_delivered');
    expect(deliv1.payload).toMatchObject({
      takeout_id: r1.takeout_id,
      request_id: 'tko-order-ramen-001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      total_yen: 1800,
    });
    expect(deliv1.payload.lines).toEqual([
      { sku: 'takeout_ramen', type: 'takeout_ramen', name: '出前酱油拉面', qty: 1, unit_price_yen: 1050, total_yen: 1050 },
      { sku: 'takeout_gyoza', type: 'takeout_gyoza', name: '煎饺（6个）', qty: 1, unit_price_yen: 450, total_yen: 450 },
    ]);

    const deliv2 = allInbox.find((x) => x.payload.takeout_id === r2.takeout_id)!;
    expect(deliv2.kind).toBe('takeout_delivered');
    expect(deliv2.payload).toMatchObject({
      takeout_id: r2.takeout_id,
      request_id: 'tko-order-bento-002',
      resident_id: claireResId,
      payer: 'self',
      place_id: SHOTENGAI,
      total_yen: 1950,
    });

    // 每日对账通过且汇总准确
    const rec = runReconcile(t.c, 'daily');
    expect(rec.ok).toBe(true);
    expect(rec.findings).toEqual([]);
    expect(rec.takeout).toEqual({
      total_orders: 2,
      pending: 0,
      delivered: 2,
      failed: 0,
      charged_yen: 3750,
      refunded_yen: 0,
      net_yen: 3750,
      bridge_net_yen: 3750,
      personal_net_yen: 0,
    });
    expect(accountBalance(t.c, BRIDGE)).toBe(-3750);
    expect(accountBalance(t.c, SHOPS)).toBe(3750);
  });
});

describe('V2.0c 4：各种拒单与重复 request_id 幂等', () => {
  it('覆盖 closed / below_minimum / too_many / bad_item / disabled，拒单不记账且不占 request_id', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });

    // below_minimum：菜价合计 ¥1,300（加配送费虽 ¥1,600 但菜价未满 ¥1,500）
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen_set', qty: 1 }],
        }),
      'CONFLICT',
      'below_minimum',
    );

    // too_many：超过 8 份（单行 9 份 / 跨行 5+4=9 份）
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_gyoza', qty: 9 }],
        }),
      'CONFLICT',
      'too_many',
    );
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [
            { sku: 'takeout_ramen', qty: 5 },
            { sku: 'takeout_gyoza', qty: 4 },
          ],
        }),
      'CONFLICT',
      'too_many',
    );

    // bad_item：跨店混点（一单一家）、店内堂食 sku、未知 sku、不支持配送的店
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [
            { sku: 'takeout_ramen', qty: 1 },
            { sku: 'bento_karaage', qty: 1 },
          ],
        }),
      'CONFLICT',
      'bad_item',
    );
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'ramen', qty: 2 }],
        }),
      'CONFLICT',
      'bad_item',
    );
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: 'hiyorizaka:supermarket',
          lines: [{ sku: 'bento_karaage', qty: 2 }],
        }),
      'CONFLICT',
      'bad_item',
    );

    // closed：14:00 拉面店不在送餐时段
    t.clock.t = jst('2026-11-17', 14, 0);
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen', qty: 2 }],
        }),
      'CONFLICT',
      'closed',
    );

    // 非室友（外部 bot）被拒 404
    const ext = t.bot('外来客');
    t.clock.t = jst('2026-11-17', 12, 0);
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: ext.id,
          payer: 'self',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen', qty: 2 }],
        }),
      'NOT_FOUND',
      'unknown_resident',
    );

    // 参数格式错误 400
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'bad',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen', qty: 2 }],
        }),
      'BAD_REQUEST',
    );
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'other',
          place_id: RAMEN_SHOP,
          lines: [{ sku: 'takeout_ramen', qty: 2 }],
        }),
      'BAD_REQUEST',
      'bad_payer',
    );
    rejects(
      () =>
        createTakeoutOrder(t.c, {
          request_id: 'tko-rej-0001',
          resident_id: 'nia',
          payer: 'house',
          place_id: RAMEN_SHOP,
          lines: [],
        }),
      'BAD_REQUEST',
      'bad_lines',
    );

    // 以上全部拒单没有写账、没有写订单，且同一个 request_id 修正后可以成功提交（刚好 8 份）
    expect(accountBalance(t.c, BRIDGE)).toBe(0);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM takeout_orders')).toBe(0);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM orders')).toBe(0);

    const ok = createTakeoutOrder(t.c, {
      request_id: 'tko-rej-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [{ sku: 'takeout_gyoza', qty: 8 }],
    });
    expect(ok.total_yen).toBe(8 * 450 + 300);
  });

  it('重复 request_id 返回同一结果（不重复扣款不重复排单），换载荷返回 409 request_conflict', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });
    const body = {
      request_id: 'tko-idem-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: SHOTENGAI,
      lines: [{ sku: 'bento_hamburg', qty: 2 }],
    };
    const hashed = { ...body, payload_hash: bridgePayloadHash(body) };

    const first = createTakeoutOrder(t.c, hashed);
    expect(first.replayed).toBeUndefined();

    // 同 request_id 同内容重放
    const second = createTakeoutOrder(t.c, body);
    expect(second).toEqual({ ...first, replayed: true });
    expect(accountBalance(t.c, BRIDGE)).toBe(-first.total_yen);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM takeout_orders')).toBe(1);
    expect(t.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'takeout_deliver'")).toBe(1);

    // 打烊后重放同一个 request_id 仍返回原结果
    t.clock.t = jst('2026-11-17', 22, 0);
    const lateReplay = createTakeoutOrder(t.c, body);
    expect(lateReplay).toEqual({ ...first, replayed: true });

    // 同 request_id 不同载荷 -> 409 request_conflict
    rejects(
      () => createTakeoutOrder(t.c, { ...body, lines: [{ sku: 'bento_hamburg', qty: 3 }] }),
      'CONFLICT',
      'request_conflict',
    );

    // 错误 payload_hash -> 400 payload_hash_mismatch
    rejects(
      () => createTakeoutOrder(t.c, { ...body, request_id: 'tko-idem-0002', payload_hash: 'deadbeef' }),
      'BAD_REQUEST',
      'payload_hash_mismatch',
    );
  });
});

describe('V2.0c 5：重启补送、关开关继续履约、超时退款与对账', () => {
  it('重启后自动补送（不丢单、不重复送）；关开关后已接单仍照常送达', async () => {
    const dir = makeTmpDir('takeout-restart-');
    const dbPath = join(dir, 'city.db');
    const clock = new FakeClock();
    clock.t = jst('2026-11-17', 12, 0);

    const c1 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('tko-restart-1'),
      house: HOUSE,
      fetchWeather: null,
      takeout: { enabled: true },
    });
    await c1.start();

    const order = createTakeoutOrder(c1, {
      request_id: 'tko-restart-001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [{ sku: 'takeout_ramen', qty: 2 }],
    });
    expect(getTakeoutOrder(c1, order.takeout_id).status).toBe('pending');
    c1.close();

    // 停机 40 分钟（跨过 ETA 但 <= 90 分钟），且重启时把外卖开关关掉
    clock.t += 40 * MIN;
    const c2 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('tko-restart-2'),
      house: HOUSE,
      fetchWeather: null,
      takeout: { enabled: false },
    });
    await c2.start();

    // 已接单照常送达，且不重送
    expect(getTakeoutOrder(c2, order.takeout_id).status).toBe('delivered');
    const inbox1 = readHouseInbox(c2, 0, 50);
    expect(inbox1.items).toHaveLength(1);
    expect(inbox1.items[0]!.kind).toBe('takeout_delivered');
    expect(inbox1.items[0]!.payload.takeout_id).toBe(order.takeout_id);
    expect(runReconcile(c2, 'after-restart-deliver').ok).toBe(true);

    // 关着开关重放原 request_id 仍返回原结果
    const replay = createTakeoutOrder(c2, {
      request_id: 'tko-restart-001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [{ sku: 'takeout_ramen', qty: 2 }],
    });
    expect(replay.takeout_id).toBe(order.takeout_id);
    expect(replay.replayed).toBe(true);
    c2.close();

    // 再次重启：绝不重复投递
    clock.t += 10 * MIN;
    const c3 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('tko-restart-3'),
      house: HOUSE,
      fetchWeather: null,
      takeout: { enabled: false },
    });
    await c3.start();
    expect(readHouseInbox(c3, 0, 50).items).toHaveLength(1);
    expect(runReconcile(c3, 'after-second-restart').ok).toBe(true);
    c3.close();
  });

  it('停机超过 90 分钟未送成：订单改 failed、反向冲账、写 takeout_failed、每日对账通过', async () => {
    const dir = makeTmpDir('takeout-timeout-');
    const dbPath = join(dir, 'city.db');
    const clock = new FakeClock();
    clock.t = jst('2026-11-17', 12, 0);

    const c1 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('tko-timeout-1'),
      house: HOUSE,
      fetchWeather: null,
      takeout: { enabled: true },
    });
    await c1.start();

    const order = createTakeoutOrder(c1, {
      request_id: 'tko-timeout-001',
      resident_id: 'nia',
      payer: 'house',
      place_id: SHOTENGAI,
      lines: [{ sku: 'bento_hamburg', qty: 2 }],
    });
    expect(order.total_yen).toBe(2100);
    expect(accountBalance(c1, BRIDGE)).toBe(-2100);
    expect(accountBalance(c1, SHOPS)).toBe(2100);
    c1.close();

    // 停机 95 分钟（> TAKEOUT_TIMEOUT_MS = 90 分钟）
    expect(TAKEOUT_TIMEOUT_MS).toBe(90 * MIN);
    clock.t += 95 * MIN;
    const c2 = createCity({
      dbPath,
      now: clock.now,
      rng: new SeededRng('tko-timeout-2'),
      house: HOUSE,
      fetchWeather: null,
      takeout: { enabled: true },
    });
    await c2.start();

    const detail = getTakeoutOrder(c2, order.takeout_id);
    expectSchemaValid('TakeoutOrderDetail', detail);
    expect(detail.status).toBe('failed');
    expect(detail.fail_reason).toBe('delivery_timeout');
    expect(detail.failed_at_ms).toBe(clock.t);
    expect(detail.delivered_at_ms).toBeNull();

    // orders 同步置为 failed，账本完整冲回
    expect(c2.db.get<any>('SELECT status FROM orders WHERE order_id = ?', detail.order_id)?.status).toBe('failed');
    expect(accountBalance(c2, BRIDGE)).toBe(0);
    expect(accountBalance(c2, SHOPS)).toBe(0);
    expect(ledgerImbalance(c2)).toBe(0);

    // house_inbox 写入 takeout_failed
    const inbox = readHouseInbox(c2, 0, 50);
    expectSchemaValid('HouseInboxResponse', inbox);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]!.kind).toBe('takeout_failed');
    expect(inbox.items[0]!.payload).toMatchObject({
      takeout_id: order.takeout_id,
      request_id: 'tko-timeout-001',
      reason: 'delivery_timeout',
    });

    // 对账通过且外卖节汇总匹配
    const rec = runReconcile(c2, 'daily');
    expect(rec.ok).toBe(true);
    expect(rec.findings).toEqual([]);
    expect(rec.takeout).toEqual({
      total_orders: 1,
      pending: 0,
      delivered: 0,
      failed: 1,
      charged_yen: 2100,
      refunded_yen: 2100,
      net_yen: 0,
      bridge_net_yen: 0,
      personal_net_yen: 0,
    });

    // 故障检测：若篡改外卖状态为 failed 但缺少冲账分录，对账必须报警
    const order2 = createTakeoutOrder(c2, {
      request_id: 'tko-tamper-002',
      resident_id: 'nia',
      payer: 'house',
      place_id: SHOTENGAI,
      lines: [{ sku: 'bento_hamburg', qty: 2 }],
    });
    c2.db.tx(() => {
      c2.db.run("UPDATE takeout_orders SET status = 'failed', fail_reason = 'tamper' WHERE takeout_id = ?", order2.takeout_id);
    });
    const badRec = runReconcile(c2, 'tamper-check');
    expect(badRec.ok).toBe(false);
    const codes = badRec.findings.filter((f) => f.level === 'error').map((f) => f.code);
    expect(codes).toContain('takeout_refund_mismatch');
    expect(codes).toContain('bridge_balance_mismatch');
    c2.close();
  });

  it('takeout_deliver 在 MUST_COMPLETE_JOBS 中：连续失败 5 次不标 failed，改为退避重试', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });
    const order = createTakeoutOrder(t.c, {
      request_id: 'tko-must-complete-1',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [{ sku: 'takeout_ramen', qty: 2 }],
    });
    const orig = t.c.jobHandlers.get('takeout_deliver')!;
    let boom = true;
    t.c.jobHandlers.set('takeout_deliver', (payload, job, now) => {
      if (boom) throw new Error('transient');
      orig(payload, job, now);
    });

    t.clock.t = order.eta_ms;
    for (let i = 0; i < 5; i++) t.c.runDue();
    const job = t.c.db.get<any>("SELECT status, attempts, due_at FROM scheduled_jobs WHERE kind = 'takeout_deliver'");
    expect(job.status).toBe('pending');
    expect(job.attempts).toBe(5);
    expect(job.due_at).toBeGreaterThan(t.clock.t);

    // 故障恢复后在 90 分钟内成功补送
    boom = false;
    t.clock.t = job.due_at;
    t.c.runDue();
    expect(getTakeoutOrder(t.c, order.takeout_id).status).toBe('delivered');
    expect(readHouseInbox(t.c, 0, 50).items).toHaveLength(1);
  });
});

describe('V2.0c 6：隐私隔离（城里其他人完全不可见）', () => {
  it('下单、送达、超时均不写 public_events / resident_events / bridge_outbox，公开与他人视图零暴露', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });
    const bystander = t.bot('店里旁观者', { entry: 'ryokogai:station' });
    bystander.go(RAMEN_SHOP);
    const pubBefore = t.c.db.scalar('SELECT COUNT(*) FROM public_events');
    const botEvBefore = bystander.events().length;
    const outboxBefore = readOutbox(t.c, 0, 200).records.length;

    const order = createTakeoutOrder(t.c, {
      request_id: 'tko-privacy-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [
        { sku: 'takeout_ramen', qty: 1 },
        { sku: 'takeout_gyoza', qty: 1 },
      ],
    });
    t.run(40 * MIN);
    expect(getTakeoutOrder(t.c, order.takeout_id).status).toBe('delivered');

    expect(t.c.db.scalar('SELECT COUNT(*) FROM public_events')).toBe(pubBefore);
    expect(bystander.events().length).toBe(botEvBefore);
    expect(readOutbox(t.c, 0, 200).records.length).toBe(outboxBefore);

    const pubJson = JSON.stringify(publicCityView(t.c));
    const botViewJson = JSON.stringify(bystander.view());
    const pulseJson = JSON.stringify(cityPulseView(t.c));
    for (const text of [pubJson, botViewJson, pulseJson]) {
      expect(text).not.toContain(order.takeout_id);
      expect(text).not.toContain('tko-privacy-0001');
      expect(text).not.toContain('takeout_ramen');
    }
    // 地图与居民列表不出现配送员
    expect(t.c.db.scalar('SELECT COUNT(*) FROM residents')).toBe(HOUSE.length + 1);
  });
});

describe('V2.0c 7：Schema v7 → v8 → v7 → v8 升级与受控降级', () => {
  it('v7 升级到 v8，存在 pending/未消费 house_inbox/已送达净额时按门禁拦截，确认后降回 v7 并在再升 v8 时延续 seq', () => {
    const dir = makeTmpDir('takeout-mig-');
    const file = join(dir, 'city.db');
    const v7Schema = { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 7) };
    const runDowngrade = (...args: string[]) =>
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7', ...args], { encoding: 'utf8' }).trim());

    // 1. 先建 v7 库
    const oldDb = new SqliteDb(file, v7Schema);
    expect(oldDb.userVersion()).toBe(7);
    expect(oldDb.get("SELECT name FROM sqlite_schema WHERE name = 'takeout_orders'")).toBeUndefined();
    expect(oldDb.get("SELECT name FROM sqlite_schema WHERE name = 'house_inbox'")).toBeUndefined();
    oldDb.close();

    // 2. 用新版（v19）打开自动升级
    const t = makeCity({ dbPath: file, at: jst('2026-11-17', 12, 0), params: { takeoutEnabled: true } });
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(t.c.db.userVersion()).toBe(36);

    // 下一单（pending 状态）
    const order = createTakeoutOrder(t.c, {
      request_id: 'tko-mig-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [{ sku: 'takeout_ramen', qty: 2 }],
    });
    t.c.close();

    // 先由 v32 栈顶降级至 v8，再验证存在 pending 外卖单时 --to 7 门禁拒绝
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
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 11, to_version: 10 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '9'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 10, to_version: 9, house_inbox_preserved: true });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '8'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 9, to_version: 8, owner_dates_preserved: true });
    expect(() => execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7'], { stdio: 'pipe' })).toThrow();

    // 重新打开送达后再降级
    const t2 = makeCity({ dbPath: file, at: order.eta_ms + MIN, params: { takeoutEnabled: false } });
    expect(getTakeoutOrder(t2.c, order.takeout_id).status).toBe('delivered');
    expect(readHouseInbox(t2.c, 0, 50).items.map((i) => i.seq)).toEqual([1]);
    t2.c.close();

    // 旧 v7 引擎拒绝直接打开新版库
    expect(() => new SqliteDb(file, v7Schema)).toThrow(/比这个程序认识的（7）新/);

    // 先由 v32 栈顶逐级降至 v8，再校验 v8 → v7 的全部回退闸门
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
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 11, to_version: 10 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '9'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 10, to_version: 9, house_inbox_preserved: true });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '8'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 9, to_version: 8, owner_dates_preserved: true });

    // 终态已写 house_inbox 但内核未消费（缺 --kernel-inbox-seq 或 < 1）-> 拒绝
    expect(() => execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7'], { stdio: 'pipe' })).toThrow();
    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7', '--kernel-inbox-seq', '0'], { stdio: 'pipe' }),
    ).toThrow();
    // 存在已送达净额但未声明桥接回退版 v7（缺 --v7-takeout-ledger-compat）-> 阻止退回原版 v7
    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '7', '--kernel-inbox-seq', '1'], { stdio: 'pipe' }),
    ).toThrow();

    // 确认内核消费至 seq=1 且面向识别历史外卖净额的桥接回退版 v7：dry-run + 正式 --to 7 放行
    expect(runDowngrade('--kernel-inbox-seq', '1', '--v7-takeout-ledger-compat', '--dry-run')).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 8,
      to_version: 7,
      last_inbox_seq: 1,
      kernel_inbox_seq: 1,
      v7_takeout_ledger_compat: true,
    });
    const rolled = runDowngrade('--kernel-inbox-seq', '1', '--v7-takeout-ledger-compat');
    expect(rolled).toMatchObject({
      ok: true,
      from_version: 8,
      to_version: 7,
      takeout_preserved: true,
      last_inbox_seq: 1,
      kernel_inbox_seq: 1,
      v7_takeout_ledger_compat: true,
    });

    const backup = new DatabaseSync(rolled.backup, { readOnly: true });
    expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 8 });
    backup.close();

    // 降级后 v7 引擎可正常打开且完整性/外键全过
    const v7Reopen = new SqliteDb(file, v7Schema);
    expect(v7Reopen.userVersion()).toBe(7);
    expect(v7Reopen.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    expect(v7Reopen.all('PRAGMA foreign_key_check')).toEqual([]);
    v7Reopen.close();

    // 再升回新版（v15）：保留旧订单，house_inbox.seq 从 2 继续单调增长
    const t3 = makeCity({ dbPath: file, at: order.eta_ms + 2 * MIN, params: { takeoutEnabled: true } });
    expect(t3.c.db.userVersion()).toBe(36);
    expect(getTakeoutOrder(t3.c, order.takeout_id).status).toBe('delivered');
    t3.c.commit(() => appendHouseInbox(t3.c, 'takeout_delivered', { takeout_id: 'tko_next' }, t3.clock.t));
    expect(readHouseInbox(t3.c, 0, 50).items.map((i) => i.seq)).toEqual([1, 2]);
    t3.c.close();
  });
});

describe('V2.0c 8：冒烟用例（真实 HTTP 桥接下单 → 快进时间 → 送达 → house-inbox）', () => {
  it('桥鉴权 + 菜单 + 下单 + 快进 + 查单 + house-inbox 全链路通过并符合 bridge-v1.schema.json', async () => {
    const workDir = makeTmpDir('takeout-smoke-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 12, 0),
      enableControlRoutes: true,
      cityOverrides: { takeout: { enabled: true } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown, key: string | null = h.bridgeKey) => {
      const res = await fetch(`${h.bridgeUrl}${path}`, {
        method,
        headers: {
          ...(key ? { authorization: `Bearer ${key}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };

    // 1. 缺桥 token 全返回 401
    expect((await call('GET', '/takeout/menu', undefined, null)).status).toBe(401);
    expect((await call('POST', '/takeout/orders', {}, null)).status).toBe(401);
    expect((await call('GET', '/takeout/orders/tko_missing', undefined, null)).status).toBe(401);
    expect((await call('GET', '/house-inbox', undefined, null)).status).toBe(401);

    // 2. 查菜单
    const menuRes = await call('GET', '/takeout/menu');
    expect(menuRes.status).toBe(200);
    expectSchemaValid('TakeoutMenuResponse', menuRes.body, 'HTTP GET /takeout/menu');
    expect(menuRes.body.enabled).toBe(true);
    expect(menuRes.body.shops).toHaveLength(2);

    // 3. 下单
    const orderReq = {
      request_id: 'smoke-takeout-0001',
      resident_id: 'nia',
      payer: 'house',
      place_id: RAMEN_SHOP,
      lines: [
        { sku: 'takeout_ramen', qty: 1 },
        { sku: 'takeout_gyoza', qty: 1 },
      ],
    };
    expectSchemaValid('TakeoutOrderRequest', orderReq, 'TakeoutOrderRequest');
    const orderRes = await call('POST', '/takeout/orders', orderReq);
    expect(orderRes.status).toBe(200);
    expectSchemaValid('TakeoutOrderReceipt', orderRes.body, 'HTTP POST /takeout/orders');
    expect(orderRes.body.total_yen).toBe(1800);
    const takeoutId = orderRes.body.takeout_id as string;

    // 4. 查单（pending）
    const statusPending = await call('GET', `/takeout/orders/${takeoutId}`);
    expect(statusPending.status).toBe(200);
    expectSchemaValid('TakeoutOrderDetail', statusPending.body, 'HTTP GET /takeout/orders/:id (pending)');
    expect(statusPending.body.status).toBe('pending');

    // 5. 快进时间（走控制端点 /__test/city/advance）
    const adv = await fetch(`${h.baseUrl}/__test/city/advance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ms: 40 * MIN }),
    });
    expect(adv.status).toBe(200);

    // 6. 查单（delivered）
    const statusDelivered = await call('GET', `/takeout/orders/${takeoutId}`);
    expect(statusDelivered.status).toBe(200);
    expectSchemaValid('TakeoutOrderDetail', statusDelivered.body, 'HTTP GET /takeout/orders/:id (delivered)');
    expect(statusDelivered.body.status).toBe('delivered');

    // 7. 查 house-inbox 里有这条 takeout_delivered
    const inboxRes = await call('GET', '/house-inbox?after_seq=0&limit=50');
    expect(inboxRes.status).toBe(200);
    expectSchemaValid('HouseInboxResponse', inboxRes.body, 'HTTP GET /house-inbox');
    expect(inboxRes.body.items).toHaveLength(1);
    expect(inboxRes.body.items[0]).toMatchObject({
      seq: 1,
      kind: 'takeout_delivered',
      payload: {
        takeout_id: takeoutId,
        request_id: 'smoke-takeout-0001',
        resident_id: 'nia',
        payer: 'house',
        place_id: RAMEN_SHOP,
        total_yen: 1800,
      },
    });

    // 8. 对账接口通过
    const recRes = await call('GET', '/reconcile');
    expect(recRes.status).toBe(200);
    expectSchemaValid('ReconcileResponse', recRes.body, 'HTTP GET /reconcile');
    expect(recRes.body.takeout).toMatchObject({ total_orders: 1, delivered: 1, net_yen: 1800 });
  });
});
