/**
 * 晴空都 V2.0b（#694）日和坂生活圈、食材映射 v5、买菜差事、桥上活动 do、车站进出城交接与公开隐私白名单综合测试。
 */
import { readFileSync } from 'node:fs';
import Ajv2020Module from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_CATALOG_VERSION,
  HOUSE_ENTRANCE,
  HOUSE_STATION,
  MAPPINGS,
  SELF_VIEW_MAX_BYTES,
  commitVisit,
  engineTypeOf,
  formatPlaceHours,
  ingredientIdOf,
  kernelItemOf,
  ledgerImbalance,
  lockerItems,
  openAt,
  place,
  placeOpen,
  prepareVisit,
  publicCityView,
  publicPlaces,
  readOutbox,
  resolvePendingOrder,
  runReconcile,
  sceneView,
  validateCatalog,
  type BridgeReceipt,
  type VisitErrand,
  type VisitHandover,
} from '../../src/city/index.js';
import { HOUR, MIN, T0, makeCity, rejects, type FakeKernel } from './helpers.js';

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

const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

function departWithPlan(
  k: FakeKernel,
  opts: {
    yen: number;
    to: string;
    returnIn?: number;
    handover?: VisitHandover;
    station_dwell_minutes?: number;
    errand?: VisitErrand;
    items?: { ref: string; kernel: { kind: string; item: string }; qty: number }[];
    visitId?: string;
  },
): { prepare: BridgeReceipt; commit: BridgeReceipt } {
  const base = k.prepareBody({
    yen: opts.yen,
    to: opts.to,
    ...(opts.returnIn !== undefined ? { returnIn: opts.returnIn } : {}),
    ...(opts.items ? { items: opts.items } : {}),
    ...(opts.visitId ? { visitId: opts.visitId } : {}),
  });
  const plan = {
    ...(base.plan as Record<string, unknown>),
    ...(opts.handover !== undefined ? { handover: opts.handover } : {}),
    ...(opts.station_dwell_minutes !== undefined ? { station_dwell_minutes: opts.station_dwell_minutes } : {}),
    ...(opts.errand !== undefined ? { errand: opts.errand } : {}),
  };
  const body = { ...base, plan };
  expectSchemaValid('PrepareRequest', body, 'PrepareRequest');
  k.frozenYen += opts.yen;
  const prepare = prepareVisit(k.c, body);
  expectSchemaValid('PrepareReceipt', prepare, 'PrepareReceipt');
  const commit = k.commit();
  expectSchemaValid('CommitReceipt', commit, 'CommitReceipt');
  return { prepare, commit };
}

const RAW_INGREDIENTS = [
  'rice',
  'egg',
  'pork',
  'chicken',
  'beef',
  'fish',
  'potato',
  'carrot',
  'onion',
  'cabbage',
  'tofu',
  'miso',
  'curry_roux',
  'flour',
  'pasta',
  'noodle',
  'milk',
  'cheese',
  'butter',
  'pumpkin',
  'bitter_melon',
  'natto',
  'green_pepper',
] as const;

const DAILY_INGREDIENTS = [
  'bread',
  'fruit',
  'pudding_cup',
  'chocolate',
  'chips',
  'black_tea',
  'cola',
  'melon_soda',
] as const;

describe('V2.0b 1：日和坂目录、营业时间、星期公休、堂食与 4.5KB 视图预算', () => {
  it('11 处日和坂新地点对齐 §3.1，总公开地点 35，validateCatalog() 零错误，货架按规格售卖', () => {
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(HOUSE_STATION).toBe('hiyorizaka:station');
    expect(publicPlaces()).toHaveLength(35);
    expect(validateCatalog()).toEqual([]);

    const expectedNewPlaces: {
      id: string;
      name: string;
      type: string;
      walkMinutes: number;
      goodsCount: number;
    }[] = [
      { id: 'hiyorizaka:bookshop', name: '站前书店', type: 'shop', walkMinutes: 4, goodsCount: 3 },
      { id: 'hiyorizaka:shotengai', name: '日和通商店街', type: 'shop', walkMinutes: 4, goodsCount: 10 },
      { id: 'hiyorizaka:bakery', name: '面包房「小麦坡」', type: 'shop', walkMinutes: 7, goodsCount: 4 },
      { id: 'hiyorizaka:ramen-shop', name: '拉面店「坂の湯气」', type: 'restaurant', walkMinutes: 6, goodsCount: 2 },
      { id: 'hiyorizaka:sento', name: '钱汤「日和汤」', type: 'bathhouse', walkMinutes: 9, goodsCount: 2 },
      { id: 'hiyorizaka:supermarket', name: '超市', type: 'shop', walkMinutes: 8, goodsCount: 32 },
      { id: 'hiyorizaka:konbini', name: '坂上便利店', type: 'shop', walkMinutes: 9, goodsCount: 16 },
      { id: 'hiyorizaka:park', name: '坂上公园', type: 'park', walkMinutes: 19, goodsCount: 0 },
      { id: 'hiyorizaka:cafe', name: '巷口咖啡店', type: 'cafe', walkMinutes: 15, goodsCount: 3 },
      { id: 'hiyorizaka:shrine', name: '日和神社', type: 'shrine', walkMinutes: 22, goodsCount: 0 },
      { id: 'hiyorizaka:library', name: '区立图书馆', type: 'library', walkMinutes: 15, goodsCount: 0 },
    ];

    for (const spec of expectedNewPlaces) {
      const p = place(spec.id);
      expect(p, `缺少地点 ${spec.id}`).toBeDefined();
      expect(p).toMatchObject({
        id: spec.id,
        name: spec.name,
        area: 'hiyorizaka',
        type: spec.type,
        walkMinutes: spec.walkMinutes,
      });
      expect(p!.goods).toHaveLength(spec.goodsCount);
    }

    // 超市 32 件：23 raw 食材 + 9 日用食饮
    const marketSkus = place('hiyorizaka:supermarket')!.goods.map((g) => g.sku);
    expect(marketSkus).toHaveLength(32);
    for (const raw of RAW_INGREDIENTS) expect(marketSkus).toContain(raw);
    for (const extra of ['bread', 'onigiri', 'fruit', 'pudding_cup', 'chocolate', 'cookie', 'black_tea', 'coffee_beans', 'cola']) {
      expect(marketSkus).toContain(extra);
    }

    // 商店街、坂上便利店、面包房售卖清单与规格一致
    expect(place('hiyorizaka:shotengai')!.goods.map((g) => g.sku).sort()).toEqual(
      ['black_tea', 'cabbage', 'carrot', 'fish', 'fruit', 'grilled_fish_set', 'korokke', 'onion', 'potato', 'pumpkin'].sort(),
    );
    expect(place('hiyorizaka:konbini')!.goods.map((g) => g.sku).sort()).toEqual(
      ['bread', 'chips', 'chocolate', 'cola', 'cookie', 'curry_roux', 'egg', 'green_tea', 'melon_soda', 'milk', 'natto', 'noodle', 'onigiri', 'pudding_cup', 'tofu', 'umbrella'].sort(),
    );
    expect(place('hiyorizaka:bakery')!.goods.map((g) => g.sku).sort()).toEqual(
      ['bakery_set', 'bread', 'cream_bun', 'melon_pan'].sort(),
    );

    // 营业时间文案格式化
    expect(formatPlaceHours(place('hiyorizaka:ramen-shop')!)).toBe('11:00–14:00、17:00–22:00');
    expect(formatPlaceHours(place('hiyorizaka:bakery')!)).toContain('周一公休');
    expect(formatPlaceHours(place('hiyorizaka:library')!)).toContain('周一公休');
    expect(formatPlaceHours(place('hiyorizaka:sento')!)).toContain('周四公休');
    expect(formatPlaceHours(place('hiyorizaka:konbini')!)).toBe('全天');
  });

  it('拉面店午市(12:00)/午休(15:00)/晚市(19:00)分段营业；面包房和图书馆周一公休、钱汤周四公休', () => {
    const ramen = place('hiyorizaka:ramen-shop')!;
    const bakery = place('hiyorizaka:bakery')!;
    const library = place('hiyorizaka:library')!;
    const sento = place('hiyorizaka:sento')!;

    // 纯函数 openAt 检查
    expect(openAt(ramen, 12 * 60, 2)).toBe(true);
    expect(openAt(ramen, 15 * 60, 2)).toBe(false);
    expect(openAt(ramen, 19 * 60, 2)).toBe(true);
    expect(openAt(bakery, 12 * 60, 1)).toBe(false);
    expect(openAt(bakery, 12 * 60, 2)).toBe(true);
    expect(openAt(library, 12 * 60, 1)).toBe(false);
    expect(openAt(library, 12 * 60, 2)).toBe(true);
    expect(openAt(sento, 18 * 60, 4)).toBe(false);
    expect(openAt(sento, 18 * 60, 2)).toBe(true);
    expect(openAt(sento, 10 * 60, 2)).toBe(false);

    // 引擎运行态校验（2026-11-16 周一、2026-11-17 周二、2026-11-19 周四）
    const tTue = makeCity({ at: jst('2026-11-17', 12, 0) });
    expect(placeOpen(tTue.c, ramen, jst('2026-11-17', 12, 0)).open).toBe(true);
    expect(placeOpen(tTue.c, ramen, jst('2026-11-17', 15, 0))).toEqual({ open: false, why: 'closed_hours' });
    expect(placeOpen(tTue.c, ramen, jst('2026-11-17', 19, 0)).open).toBe(true);

    // 周二 15:00 午休时外部 bot 无法进拉面店
    const tBreak = makeCity({ at: jst('2026-11-17', 15, 0) });
    const botBreak = tBreak.bot('午休拉面客', { entry: 'ryokogai:station' });
    rejects(() => botBreak.act({ type: 'travel', to: 'hiyorizaka:ramen-shop' }), 'PRECONDITION_FAILED', 'place_closed');

    // 周一 12:00 面包房与图书馆公休拒入
    const tMon = makeCity({ at: jst('2026-11-16', 12, 0) });
    const botMon = tMon.bot('周一读者', { entry: 'ryokogai:station' });
    expect(placeOpen(tMon.c, bakery, tMon.clock.t)).toEqual({ open: false, why: 'closed_hours' });
    expect(placeOpen(tMon.c, library, tMon.clock.t)).toEqual({ open: false, why: 'closed_hours' });
    rejects(() => botMon.act({ type: 'travel', to: 'hiyorizaka:bakery' }), 'PRECONDITION_FAILED', 'place_closed');
    rejects(() => botMon.act({ type: 'travel', to: 'hiyorizaka:library' }), 'PRECONDITION_FAILED', 'place_closed');

    // 周四 18:00 钱汤公休拒入
    const tThu = makeCity({ at: jst('2026-11-19', 18, 0) });
    const botThu = tThu.bot('周四汤客', { entry: 'ryokogai:station' });
    expect(placeOpen(tThu.c, sento, tThu.clock.t)).toEqual({ open: false, why: 'closed_hours' });
    rejects(() => botThu.act({ type: 'travel', to: 'hiyorizaka:sento' }), 'PRECONDITION_FAILED', 'place_closed');
  });

  it('拉面店与巷口咖啡店堂食走 buy + consume 写 body_effect，未吃完返家按 carry_home=false 自动 disposed', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0) });
    const nia = t.kernel('nia');
    nia.depart({ yen: 10_000, items: [], to: 'hiyorizaka:ramen-shop' });
    t.run(10 * MIN);
    expect(nia.view().location).toEqual({ place: 'hiyorizaka:ramen-shop' });

    // 买 2 碗拉面，吃掉 1 碗（写 ate/snack body_effect），剩 1 碗不吃
    nia.act({ type: 'buy', sku: 'ramen', qty: 2 });
    const ateRamen = nia.act({ type: 'consume', item: 'ramen', qty: 1 });
    expect(ateRamen.payload).toMatchObject({ status: 'completed', consumed: { type: 'ramen', qty: 1 } });

    // 再去巷口咖啡店买蛋糕套餐（不吃）和手冲咖啡（喝掉）
    nia.act({ type: 'travel', to: 'hiyorizaka:cafe' });
    t.run(25 * MIN);
    expect(nia.view().location).toEqual({ place: 'hiyorizaka:cafe' });
    nia.act({ type: 'buy', sku: 'cake_set', qty: 1 });
    nia.act({ type: 'buy', sku: 'coffee', qty: 1 });
    nia.act({ type: 'consume', item: 'coffee', qty: 1 });

    // 回家结算
    nia.act({ type: 'go_home' });
    t.run(15 * MIN);
    nia.pull();

    const bodyEffects = nia.records('body_effect');
    expect(bodyEffects).toContainEqual(
      expect.objectContaining({ engine_kind: 'ate', engine_type: 'ramen', qty: 1, kernel_effect: 'snack' }),
    );
    expect(bodyEffects).toContainEqual(
      expect.objectContaining({ engine_kind: 'drank', engine_type: 'coffee', qty: 1, kernel_effect: 'drink_coffee' }),
    );

    const s = nia.settlement!;
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'ramen', qty: 1, fate: 'consumed' }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'ramen', qty: 1, fate: 'disposed' }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'cake_set', qty: 1, fate: 'disposed' }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'coffee', qty: 1, fate: 'consumed' }));
    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-dinein').ok).toBe(true);
  });

  it('站在 32 件商品的超市时 selfView 严格 <= 4608 字节（室友与外部 bot 均满足）', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const bot = t.bot('超市常客', { entry: 'ryokogai:station' });
    bot.go('hiyorizaka:supermarket');

    const nia = t.kernel('nia');
    nia.depart({ yen: 10_000, items: [], to: 'hiyorizaka:supermarket' });
    t.run(10 * MIN);

    const niaView = nia.view();
    const botView = bot.view();
    expect(niaView.location).toEqual({ place: 'hiyorizaka:supermarket' });
    expect(botView.location).toEqual({ place: 'hiyorizaka:supermarket' });
    expect(Buffer.byteLength(JSON.stringify(niaView), 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(botView), 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(botView.can).not.toContain('do');
  });
});

describe('V2.0b 2：mappings v5 食材回向映射、结算 fate=back 与出门禁止携带', () => {
  it('version=5，23 种 raw 食材与 8 种新食饮映射 kind=ingredient direction=home，买回家 fate=back 带正确 kernel，出门禁止带回向-only 食材', () => {
    expect(MAPPINGS.version).toBe(9);
    for (const id of [...RAW_INGREDIENTS, ...DAILY_INGREDIENTS]) {
      const m = MAPPINGS.items.find((x) => x.engine_type === id);
      expect(m, id).toMatchObject({
        kernel: { kind: 'ingredient', item: id },
        engine_type: id,
        stack: true,
        direction: 'home',
      });
      expect(kernelItemOf(id)).toEqual({ kind: 'ingredient', item: id });
      expect(engineTypeOf({ kind: 'ingredient', item: id })).toBeNull();
      expect(ingredientIdOf(id)).toBe(id);
    }

    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');

    // 出门不能携带 direction='home' 的食材
    const badCarry = nia.prepareBody({
      yen: 3000,
      items: [{ ref: 'res:ing:egg', kernel: { kind: 'ingredient', item: 'egg' }, qty: 2 }],
      to: 'hiyorizaka:supermarket',
    });
    rejects(() => prepareVisit(t.c, badCarry), 'PRECONDITION_FAILED', 'item_not_mapped');

    // 在超市买生鲜食材和日用饮品回家，结算 fate='back' 带正确 kernel
    nia.depart({ yen: 5000, items: [], to: 'hiyorizaka:supermarket' });
    t.run(8 * MIN);
    nia.act({ type: 'buy', sku: 'egg', qty: 4 });
    nia.act({ type: 'buy', sku: 'rice', qty: 1 });
    nia.act({ type: 'buy', sku: 'black_tea', qty: 1 });
    nia.act({ type: 'buy', sku: 'cola', qty: 2 });
    nia.act({ type: 'go_home' });
    t.run(10 * MIN);
    nia.pull();

    const s = nia.settlement!;
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'egg', qty: 4, fate: 'back', kernel: { kind: 'ingredient', item: 'egg' } }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'rice', qty: 1, fate: 'back', kernel: { kind: 'ingredient', item: 'rice' } }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'black_tea', qty: 1, fate: 'back', kernel: { kind: 'ingredient', item: 'black_tea' } }));
    expect(s.items).toContainEqual(expect.objectContaining({ type: 'cola', qty: 2, fate: 'back', kernel: { kind: 'ingredient', item: 'cola' } }));
    expect(nia.release().state).toBe('closed');
    expect(runReconcile(t.c, 'v20b-mappings-v5').ok).toBe(true);
  });
});

describe('V2.0b 3：买菜差事（plan.errand，零模型决策）与直接 buy 回执', () => {
  it('a) plan.errand 完整购买（含 qty>9 如 egg×12、black_tea×20）：零 decision_wake，写 errand_completed 与 purchase，自动返家结算且 Settlement.purchases 完整', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');

    departWithPlan(nia, {
      yen: 15_000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 12 },
          { item: 'black_tea', qty: 20 },
          { item: 'coffee', qty: 1 }, // 匹配 supermarket 的 coffee_beans
        ],
        stay_minutes: 0,
        auto_return: true,
      },
    });

    // 去程 6 分钟 + 自动买齐 + 回程 6 分钟
    t.run(20 * MIN);
    nia.pull();

    // 校验所有 outbox 记录符合 bridge-v1.schema.json
    const allOutbox = readOutbox(t.c, 0, 200).records;
    for (const rec of allOutbox) expectSchemaValid('OutboxRecord', rec, `outbox ${String(rec.kind)}`);

    // 零模型决策：全程无任何 decision_wake（特别是没有 arrived）
    expect(nia.records('decision_wake')).toEqual([]);

    // errand_completed 完整核验
    const errandRecs = nia.records('errand_completed');
    expect(errandRecs).toHaveLength(1);
    const ec = errandRecs[0]!;
    const expectedPaid = 12 * 32 + 20 * 420 + 1 * 520; // 384 + 8400 + 520 = 9304
    expect(ec).toMatchObject({
      status: 'completed',
      place: 'hiyorizaka:supermarket',
      payer: 'house',
      missing: [],
      pending: [],
      paid_yen: expectedPaid,
      purse_yen: 15_000 - expectedPaid,
    });
    expect(ec.items).toHaveLength(3);
    expect(ec.items[0]).toMatchObject({
      sku: 'egg',
      type: 'egg',
      requested_qty: 12,
      qty: 12,
      unit_price_yen: 32,
      total_yen: 384,
      ingredient_id: 'egg',
      kernel: { kind: 'ingredient', item: 'egg' },
    });
    expect(ec.items[1]).toMatchObject({
      sku: 'black_tea',
      type: 'black_tea',
      requested_qty: 20,
      qty: 20,
      ingredient_id: 'black_tea',
      kernel: { kind: 'ingredient', item: 'black_tea' },
    });
    expect(ec.items[2]).toMatchObject({
      sku: 'coffee_beans',
      type: 'coffee_beans',
      requested_qty: 1,
      qty: 1,
      ingredient_id: 'coffee',
      kernel: { kind: 'food', item: 'coffee' },
    });
    for (const it of ec.items) {
      expect(typeof it.receipt_id).toBe('string');
      expect(it.receipt_id.length).toBeGreaterThan(0);
      expect(typeof it.order_id).toBe('string');
      expect(typeof it.item_key).toBe('string');
      expect(typeof it.engine_item_id).toBe('string');
    }

    // purchase outbox 记录逐笔带回执信息
    const purchasesOutbox = nia.records('purchase');
    expect(purchasesOutbox).toHaveLength(3);
    for (const p of purchasesOutbox) {
      expect(p.errand).toBe(true);
      expect(typeof p.receipt_id).toBe('string');
      expect(typeof p.order_id).toBe('string');
      expect(typeof p.item_key).toBe('string');
      expect(typeof p.ingredient_id).toBe('string');
    }

    // 自动回家结算，Settlement.purchases 带足逐件入库信息
    expect(nia.describe().state).toBe('settled');
    const s = nia.settlement!;
    expectSchemaValid('Settlement', s, 'errand Settlement');
    expect(s.purse_final_yen).toBe(15_000 - expectedPaid);
    expect(s.purchases).toHaveLength(3);
    expect(s.purchases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          order_id: ec.items[0].order_id,
          receipt_id: ec.items[0].receipt_id,
          item_key: ec.items[0].item_key,
          sku: 'egg',
          type: 'egg',
          qty: 12,
          yen: 384,
          ingredient_id: 'egg',
          kernel: { kind: 'ingredient', item: 'egg' },
        }),
        expect.objectContaining({
          order_id: ec.items[1].order_id,
          receipt_id: ec.items[1].receipt_id,
          item_key: ec.items[1].item_key,
          sku: 'black_tea',
          type: 'black_tea',
          qty: 20,
          yen: 8400,
          ingredient_id: 'black_tea',
        }),
        expect.objectContaining({
          order_id: ec.items[2].order_id,
          receipt_id: ec.items[2].receipt_id,
          item_key: ec.items[2].item_key,
          sku: 'coffee_beans',
          type: 'coffee_beans',
          qty: 1,
          yen: 520,
          ingredient_id: 'coffee',
        }),
      ]),
    );

    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-errand-full').ok).toBe(true);
  });

  it('b) 部分买到（余额只够买一部分）：confirmed 仅记实际买到数，差额进 missing', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');

    // egg ¥32/个，带 ¥200 最多买 6 个（¥192），差额 4 个进 missing
    departWithPlan(nia, {
      yen: 200,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'self',
        items: [{ item: 'egg', qty: 10 }],
      },
    });

    t.run(20 * MIN);
    nia.pull();

    expect(nia.records('decision_wake')).toEqual([]);
    const ec = nia.records('errand_completed')[0]!;
    expect(ec).toMatchObject({
      status: 'partial',
      payer: 'self',
      paid_yen: 192,
      purse_yen: 8,
      pending: [],
    });
    expect(ec.items).toHaveLength(1);
    expect(ec.items[0]).toMatchObject({ sku: 'egg', requested_qty: 10, qty: 6, total_yen: 192, ingredient_id: 'egg' });
    expect(ec.missing).toHaveLength(1);
    expect(ec.missing[0]).toMatchObject({ item: 'egg', requested_qty: 10, qty: 4, missing_qty: 4, reason: 'insufficient_funds' });

    const s = nia.settlement!;
    expect(s.purse_final_yen).toBe(8);
    expect(s.purchases).toHaveLength(1);
    expect(s.purchases![0]).toMatchObject({ sku: 'egg', qty: 6, yen: 192, ingredient_id: 'egg' });
    expect(nia.release().state).toBe('closed');
    expect(runReconcile(t.c, 'v20b-errand-partial').ok).toBe(true);
  });

  it('c) pending（failpoints.purchaseUnknown）：未确认订单留在 Settlement.pending，绝不进入 Settlement.purchases', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
    const nia = t.kernel('nia');

    departWithPlan(nia, {
      yen: 3000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 3 },
          { item: 'milk', qty: 2 },
        ],
      },
    });

    t.run(20 * MIN);
    nia.pull();

    const ec = nia.records('errand_completed')[0]!;
    expect(ec.status).toBe('partial');
    expect(ec.items).toHaveLength(1);
    expect(ec.items[0]).toMatchObject({ sku: 'egg', qty: 3 });
    expect(ec.pending).toHaveLength(1);
    expect(ec.pending[0]).toMatchObject({ sku: 'milk', qty: 2, reason: 'outcome_unknown' });

    const s = nia.settlement!;
    expectSchemaValid('Settlement', s, 'pending errand Settlement');
    expect(s.pending).toHaveLength(1);
    expect(s.pending[0]).toMatchObject({ yen: 520, place: 'hiyorizaka:supermarket' });
    expect(s.purchases).toHaveLength(1);
    expect(s.purchases![0]).toMatchObject({ sku: 'egg', qty: 3, yen: 96 });
    expect(s.purchases!.some((p) => p.sku === 'milk')).toBe(false);
    expect(s.purse_final_yen).toBe(3000 - 96 - 520);

    expect(nia.release().state).toBe('reconcile');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-errand-pending').ok).toBe(true);
  });

  it('c2) 关单后家用差事 pending 订单确认成功：发幂等 order_completed 且不留城市储物柜；确认失败继续走 order_refunded', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    // 两笔 pending（牛奶和鸡蛋），第一笔关单后确认成功，第二笔关单后分别验证补结算与退款收口
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk' || sku === 'egg';
    const nia = t.kernel('nia');

    departWithPlan(nia, {
      yen: 3000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'tofu', qty: 1 },
          { item: 'milk', qty: 2 },
          { item: 'egg', qty: 3 },
        ],
      },
    });

    t.run(20 * MIN);
    nia.pull();
    t.c.failpoints.purchaseUnknown = undefined;

    const ec = nia.records('errand_completed')[0]!;
    expect(ec.status).toBe('partial');
    expect(ec.pending).toHaveLength(2);
    const pendingMilk = ec.pending.find((p: any) => p.sku === 'milk');
    const pendingEgg = ec.pending.find((p: any) => p.sku === 'egg');
    expect(typeof pendingMilk.receipt_id).toBe('string');
    expect(pendingMilk.item_key).toBe(`${pendingMilk.order_id}:1`);
    expect(typeof pendingEgg.receipt_id).toBe('string');
    expect(pendingEgg.item_key).toBe(`${pendingEgg.order_id}:2`);

    expect(nia.release().state).toBe('reconcile');
    const firstVisitId = nia.visitId;
    const niaResidentId = String(t.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', 'nia')!.resident_id);

    // 1) 第一笔（milk）关单后确认成功：写幂等 order_completed（all_pending_cleared: false），食材记为 returned 绝不入储物柜
    const r1 = resolvePendingOrder(t.c, String(pendingMilk.order_id), 'completed');
    expect(r1).toMatchObject({ order_id: pendingMilk.order_id, status: 'completed', visit_state: 'reconcile', reconcile_ok: true });
    expect(lockerItems(t.c, niaResidentId).some((it) => it.type === 'milk')).toBe(false);

    // 重复确认同一订单被拒绝，outbox 只有一条 order_completed
    expect(() => resolvePendingOrder(t.c, String(pendingMilk.order_id), 'completed')).toThrow();

    const out1 = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === firstVisitId && rec.kind === 'order_completed');
    expect(out1).toHaveLength(1);
    expectSchemaValid('OutboxRecord', out1[0], 'post-close order_completed (1st)');
    expect(out1[0]).toMatchObject({
      kind: 'order_completed',
      record_id: `${firstVisitId}:order_completed:${pendingMilk.order_id}`,
      payload: {
        actor_id: 'nia',
        order_id: pendingMilk.order_id,
        receipt_id: pendingMilk.receipt_id,
        item_key: pendingMilk.item_key,
        line_index: 1,
        place: 'hiyorizaka:supermarket',
        sku: 'milk',
        type: 'milk',
        ingredient_id: 'milk',
        kernel: { kind: 'ingredient', item: 'milk' },
        qty: 2,
        yen: 520,
        unit_price_yen: 260,
        errand: true,
        payer: 'house',
        all_pending_cleared: false,
      },
    });
    expect(typeof (out1[0] as any).payload.engine_item_id).toBe('string');
    const returnedRow = t.c.db.get<{ state: string; quantity: number }>('SELECT state, quantity FROM items WHERE item_id = ?', (out1[0] as any).payload.engine_item_id)!;
    expect(returnedRow).toEqual({ state: 'returned', quantity: 2 });

    // 2) 第二笔（egg）关单后确认失败：继续走原 order_refunded 退款流程并收口 visit 为 closed
    const r2 = resolvePendingOrder(t.c, String(pendingEgg.order_id), 'failed');
    expect(r2).toMatchObject({ order_id: pendingEgg.order_id, status: 'failed', visit_state: 'closed', reconcile_ok: true });
    const refunds = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === firstVisitId && rec.kind === 'order_refunded');
    expect(refunds).toHaveLength(1);
    expectSchemaValid('OutboxRecord', refunds[0], 'post-close order_refunded');
    expect(refunds[0]).toMatchObject({
      record_id: `${firstVisitId}:refund:${pendingEgg.order_id}`,
      payload: { actor_id: 'nia', order_id: pendingEgg.order_id, yen: 96, all_pending_cleared: true },
    });

    // 下次进城查储物柜：既没有 milk 也没有 egg，杜绝同批食材同时留柜又入库
    nia.depart({ yen: 1000, items: [], to: 'hiyorizaka:station' });
    t.run(20 * MIN);
    expect((nia.view() as any).locker_items).toEqual([]);
    nia.act({ type: 'go_home' });
    t.run(20 * MIN);
    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-errand-postclose-resolved').ok).toBe(true);
  });

  it('c3) 相同食材按付款归属严格隔离：家用差事(payer=house)迟到确认走 order_completed 入公共冰箱；自费闲逛/自费差事/未声明 payer=house 均保留个人储物柜不发 order_completed', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');
    const claire = t.kernel('claire');
    const niaRid = String(t.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', 'nia')!.resident_id);
    const claireRid = String(t.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', 'claire')!.resident_id);

    // A) 家用差事（明确 plan.errand.kind='grocery' 且 payer='house'）买 milk×2 遇 pending 后关单确认成功 -> 发 order_completed + returned，绝不留储物柜
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
    departWithPlan(nia, {
      yen: 2000,
      to: 'hiyorizaka:supermarket',
      errand: { kind: 'grocery', payer: 'house', items: [{ item: 'milk', qty: 2 }] },
    });
    t.run(20 * MIN);
    nia.pull();
    t.c.failpoints.purchaseUnknown = undefined;
    const houseOrdId = String(nia.settlement!.pending[0]!.order_id);
    const housePending = nia.records('errand_completed')[0]!.pending[0];
    expect(nia.release().state).toBe('reconcile');
    const houseVisitId = nia.visitId;

    const houseRes = resolvePendingOrder(t.c, houseOrdId, 'completed');
    expect(houseRes).toMatchObject({ order_id: houseOrdId, status: 'completed', visit_state: 'closed', reconcile_ok: true });
    const houseCompleted = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === houseVisitId && rec.kind === 'order_completed');
    expect(houseCompleted).toHaveLength(1);
    expectSchemaValid('OutboxRecord', houseCompleted[0], 'household errand post-close order_completed');
    expect(houseCompleted[0]).toMatchObject({
      record_id: `${houseVisitId}:order_completed:${houseOrdId}`,
      payload: {
        actor_id: 'nia',
        order_id: houseOrdId,
        receipt_id: housePending.receipt_id,
        item_key: housePending.item_key,
        ingredient_id: 'milk',
        qty: 2,
        yen: 520,
        errand: true,
        payer: 'house',
        all_pending_cleared: true,
      },
    });
    expect(lockerItems(t.c, niaRid)).toEqual([]);

    // B) 正常自费闲逛（无 plan.errand）购买相同食材 milk×2 遇 pending 后关单确认成功 -> 严禁按食材类型推断为家用，保留个人储物柜，绝不发 order_completed
    nia.depart({ yen: 2000, items: [], to: 'hiyorizaka:supermarket' });
    t.run(8 * MIN);
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
    const actRcpt = nia.act({ type: 'buy', sku: 'milk', qty: 2 });
    t.c.failpoints.purchaseUnknown = undefined;
    expect(actRcpt.payload).toMatchObject({ status: 'pending', receipt_id: actRcpt.receipt_id });
    const milkOrderId = String(actRcpt.payload.order_id);
    nia.act({ type: 'go_home' });
    t.run(10 * MIN);
    expect(nia.release().state).toBe('reconcile');
    const leisureVisitId = nia.visitId;

    const leisureRes = resolvePendingOrder(t.c, milkOrderId, 'completed');
    expect(leisureRes).toMatchObject({ order_id: milkOrderId, status: 'completed', visit_state: 'closed', reconcile_ok: true });
    const leisureCompleted = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === leisureVisitId && rec.kind === 'order_completed');
    expect(leisureCompleted).toEqual([]);
    const leisureResolved = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === leisureVisitId && rec.kind === 'order_resolved');
    expect(leisureResolved).toHaveLength(1);
    expectSchemaValid('OutboxRecord', leisureResolved[0], 'self-paid leisure post-close order_resolved');
    expect(leisureResolved[0]).toMatchObject({
      kind: 'order_resolved',
      record_id: `${leisureVisitId}:order_resolved:${milkOrderId}`,
      payload: {
        actor_id: 'nia',
        order_id: milkOrderId,
        receipt_id: actRcpt.receipt_id,
        item_key: `${milkOrderId}:0`,
        outcome: 'completed',
        delivery: 'locker',
        place: 'hiyorizaka:supermarket',
        sku: 'milk',
        type: 'milk',
        qty: 2,
        yen: 520,
        all_pending_cleared: true,
      },
    });
    expect(lockerItems(t.c, niaRid)).toEqual([expect.objectContaining({ type: 'milk', quantity: 2 })]);

    // C) 显式自费差事（payer: 'self'）与未显式声明 payer='house' 的差事买相同食材 milk×2：均保留个人储物柜，发 order_resolved 收口，绝不发家用 order_completed
    for (const errand of [
      { kind: 'grocery' as const, payer: 'self' as const, items: [{ item: 'milk', qty: 2 }] },
      { kind: 'grocery' as const, items: [{ item: 'milk', qty: 2 }] },
    ]) {
      t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'milk';
      departWithPlan(claire, {
        yen: 2000,
        to: 'hiyorizaka:supermarket',
        errand,
      });
      t.run(20 * MIN);
      claire.pull();
      t.c.failpoints.purchaseUnknown = undefined;
      const claireOrdId = String(claire.settlement!.pending[0]!.order_id);
      expect(claire.release().state).toBe('reconcile');
      const claireVisitId = claire.visitId;

      const claireRes = resolvePendingOrder(t.c, claireOrdId, 'completed');
      expect(claireRes).toMatchObject({ order_id: claireOrdId, status: 'completed', visit_state: 'closed', reconcile_ok: true });
      const claireCompleted = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === claireVisitId && rec.kind === 'order_completed');
      expect(claireCompleted).toEqual([]);
      const claireResolved = readOutbox(t.c, 0, 200).records.filter((rec: any) => rec.visit_id === claireVisitId && rec.kind === 'order_resolved');
      expect(claireResolved).toHaveLength(1);
      expectSchemaValid('OutboxRecord', claireResolved[0], 'self-paid errand post-close order_resolved');
      expect(claireResolved[0]).toMatchObject({
        record_id: `${claireVisitId}:order_resolved:${claireOrdId}`,
        payload: {
          actor_id: 'claire',
          order_id: claireOrdId,
          outcome: 'completed',
          delivery: 'locker',
          sku: 'milk',
          qty: 2,
          yen: 520,
          all_pending_cleared: true,
        },
      });
    }
    expect(lockerItems(t.c, claireRid)).toEqual([expect.objectContaining({ type: 'milk', quantity: 4 })]);
    expect(runReconcile(t.c, 'v20b-self-vs-house-pending').ok).toBe(true);
  });

  it('c4) 成对对账闭环：最后一张未决单分别为自费与家用时，引擎与内核两侧均 closed、物品只存在一处、重放与重试不重复', () => {
    /** 模拟内核侧消费 post-close 终态事件的幂等状态机（对齐 ai-house-world city_bridge.py + order_resolved 收口约定）。 */
    const makeKernelReconciler = (visitId: string, pendingOrders: { order_id: string; yen: number }[]) => {
      const pendingById = new Map(pendingOrders.map((p) => [p.order_id, p.yen]));
      const seenRecords = new Set<string>();
      const publicFridgeUnits = new Map<string, string>(); // item_ident -> ingredient_id
      const personalHomeUnits = new Map<string, string>();
      const closeOps: string[] = [];
      let state: 'reconcile' | 'closed' = pendingOrders.length > 0 ? 'reconcile' : 'closed';

      const applyRecord = (rec: any, opts: { bypassRecordDedupe?: boolean } = {}) => {
        if (rec.visit_id !== visitId) return;
        const recordId = String(rec.record_id);
        if (!opts.bypassRecordDedupe && seenRecords.has(recordId)) return;
        const p = rec.payload ?? {};
        if (rec.kind === 'order_completed') {
          expect(p.errand).toBe(true);
          expect(p.payer).toBe('house');
          expect(pendingById.get(String(p.order_id))).toBe(p.yen);
          for (let i = 0; i < Number(p.qty); i++) {
            const ident = `${visitId}:${p.receipt_id}:${p.item_key}#${i}`;
            if (!publicFridgeUnits.has(ident)) {
              publicFridgeUnits.set(ident, String(p.ingredient_id));
            }
          }
          if (p.all_pending_cleared === true && state === 'reconcile') {
            state = 'closed';
            closeOps.push(`local:${recordId}:close`);
          }
          seenRecords.add(recordId);
        } else if (rec.kind === 'order_resolved') {
          expect(p.outcome).toBe('completed');
          expect(['locker', 'disposed']).toContain(p.delivery);
          expect(pendingById.get(String(p.order_id))).toBe(p.yen);
          // 自费/非家用终态：内核只收口、绝不写入公共冰箱或家庭个人库存
          if (p.all_pending_cleared === true && state === 'reconcile') {
            state = 'closed';
            closeOps.push(`local:${recordId}:close`);
          }
          seenRecords.add(recordId);
        }
      };

      const countByItem = (bag: Map<string, string>): Record<string, number> => {
        const counts: Record<string, number> = {};
        for (const item of bag.values()) counts[item] = (counts[item] ?? 0) + 1;
        return counts;
      };

      return {
        get state() {
          return state;
        },
        get publicFridge() {
          return countByItem(publicFridgeUnits);
        },
        get personalHome() {
          return countByItem(personalHomeUnits);
        },
        get closeOps() {
          return closeOps;
        },
        applyRecord,
      };
    };

    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');
    const claire = t.kernel('claire');
    const niaRid = String(t.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', 'nia')!.resident_id);
    const claireRid = String(t.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', 'claire')!.resident_id);

    // ── 成对用例 1：最后一张未决单是自费（多笔 pending 顺序收口：egg×3 -> milk×2） ──
    nia.depart({ yen: 3000, items: [], to: 'hiyorizaka:supermarket' });
    t.run(8 * MIN);
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'egg' || sku === 'milk';
    const selfEggRcpt = nia.act({ type: 'buy', sku: 'egg', qty: 3 });
    const selfMilkRcpt = nia.act({ type: 'buy', sku: 'milk', qty: 2 });
    t.c.failpoints.purchaseUnknown = undefined;
    const selfEggOrd = String(selfEggRcpt.payload.order_id);
    const selfMilkOrd = String(selfMilkRcpt.payload.order_id);
    nia.act({ type: 'go_home' });
    t.run(10 * MIN);
    nia.pull();
    const selfSettlement = nia.settlement!;
    expect(selfSettlement.pending).toHaveLength(2);
    expect(nia.release().state).toBe('reconcile');
    const selfVisitId = nia.visitId;
    const selfKernel = makeKernelReconciler(selfVisitId, selfSettlement.pending);
    expect(selfKernel.state).toBe('reconcile');

    // 第 1 张自费 pending（egg×3）迟到确认：发 order_resolved(all_pending_cleared: false)，两边仍保持 reconcile
    const sr1 = resolvePendingOrder(t.c, selfEggOrd, 'completed');
    expect(sr1).toMatchObject({ order_id: selfEggOrd, status: 'completed', visit_state: 'reconcile', reconcile_ok: true });
    const selfRecs1 = readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === selfVisitId && r.kind === 'order_resolved');
    expect(selfRecs1).toHaveLength(1);
    expectSchemaValid('OutboxRecord', selfRecs1[0], 'self pair 1st order_resolved');
    expect((selfRecs1[0] as any).payload).toMatchObject({ order_id: selfEggOrd, delivery: 'locker', all_pending_cleared: false });
    selfKernel.applyRecord(selfRecs1[0]);
    expect(selfKernel.state).toBe('reconcile');

    // 最后一张自费 pending（milk×2）迟到确认：引擎与内核两边均 closed，物品仅存在个人储物柜，绝不入家庭库存
    const sr2 = resolvePendingOrder(t.c, selfMilkOrd, 'completed');
    expect(sr2).toMatchObject({ order_id: selfMilkOrd, status: 'completed', visit_state: 'closed', reconcile_ok: true });
    expect(readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === selfVisitId && r.kind === 'order_completed')).toEqual([]);
    const selfRecsAll = readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === selfVisitId && r.kind === 'order_resolved');
    expect(selfRecsAll).toHaveLength(2);
    expectSchemaValid('OutboxRecord', selfRecsAll[1], 'self pair last order_resolved');
    expect((selfRecsAll[1] as any).payload).toMatchObject({
      order_id: selfMilkOrd,
      receipt_id: selfMilkRcpt.receipt_id,
      item_key: `${selfMilkOrd}:0`,
      outcome: 'completed',
      delivery: 'locker',
      qty: 2,
      yen: 520,
      all_pending_cleared: true,
    });
    selfKernel.applyRecord(selfRecsAll[1]);

    // 两边都 closed；物品只在引擎个人储物柜一处（无 returned、无家庭入库）
    expect(nia.describe().state).toBe('closed');
    expect(selfKernel.state).toBe('closed');
    expect(selfKernel.publicFridge).toEqual({});
    expect(selfKernel.personalHome).toEqual({});
    expect(lockerItems(t.c, niaRid).map((it) => ({ type: it.type, qty: it.quantity })).sort((a, b) => a.type.localeCompare(b.type))).toEqual([
      { type: 'egg', qty: 3 },
      { type: 'milk', qty: 2 },
    ]);
    const selfReturnedCount = Number(
      t.c.db.scalar("SELECT COUNT(*) FROM items WHERE visit_id = ? AND state = 'returned'", selfVisitId),
    );
    expect(selfReturnedCount).toBe(0);

    // 重放 outbox 与重试 resolvePendingOrder：不重复、状态与数量不变
    selfKernel.applyRecord(selfRecsAll[0]);
    selfKernel.applyRecord(selfRecsAll[1]);
    selfKernel.applyRecord(selfRecsAll[1], { bypassRecordDedupe: true });
    expect(() => resolvePendingOrder(t.c, selfMilkOrd, 'completed')).toThrow();
    expect(selfKernel.state).toBe('closed');
    expect(selfKernel.closeOps).toHaveLength(1);
    expect(selfKernel.publicFridge).toEqual({});
    expect(selfKernel.personalHome).toEqual({});
    expect(lockerItems(t.c, niaRid).find((it) => it.type === 'milk')?.quantity).toBe(2);
    expect(readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === selfVisitId && r.kind === 'order_resolved')).toHaveLength(2);

    // 补充自费不可带回热饮（carry_home: false -> delivery: 'disposed'）作为最后一张未决单：两边 closed、零入柜零入库
    nia.depart({ yen: 2000, items: [], to: 'hiyorizaka:cafe' });
    t.run(8 * MIN);
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'coffee';
    const coffeeRcpt = nia.act({ type: 'buy', sku: 'coffee', qty: 1 });
    t.c.failpoints.purchaseUnknown = undefined;
    const coffeeOrd = String(coffeeRcpt.payload.order_id);
    nia.act({ type: 'go_home' });
    t.run(10 * MIN);
    nia.pull();
    const coffeeSettlement = nia.settlement!;
    expect(nia.release().state).toBe('reconcile');
    const coffeeVisitId = nia.visitId;
    const coffeeKernel = makeKernelReconciler(coffeeVisitId, coffeeSettlement.pending);
    const coffeeRes = resolvePendingOrder(t.c, coffeeOrd, 'completed');
    expect(coffeeRes).toMatchObject({ order_id: coffeeOrd, status: 'completed', visit_state: 'closed', reconcile_ok: true });
    const coffeeOut = readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === coffeeVisitId && r.kind === 'order_resolved');
    expect(coffeeOut).toHaveLength(1);
    expectSchemaValid('OutboxRecord', coffeeOut[0], 'disposed drink post-close order_resolved');
    expect((coffeeOut[0] as any).payload).toMatchObject({
      order_id: coffeeOrd,
      outcome: 'completed',
      delivery: 'disposed',
      sku: 'coffee',
      qty: 1,
      all_pending_cleared: true,
    });
    coffeeKernel.applyRecord(coffeeOut[0]);
    coffeeKernel.applyRecord(coffeeOut[0]);
    expect(coffeeKernel.state).toBe('closed');
    expect(coffeeKernel.publicFridge).toEqual({});
    expect(coffeeKernel.personalHome).toEqual({});
    expect(lockerItems(t.c, niaRid).some((it) => it.type === 'coffee')).toBe(false);

    // ── 成对用例 2：最后一张未决单是家用差事（payer='house'，多笔 pending 顺序收口：egg×3 -> milk×2） ──
    t.c.failpoints.purchaseUnknown = ({ sku }) => sku === 'egg' || sku === 'milk';
    departWithPlan(claire, {
      yen: 3000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 3 },
          { item: 'milk', qty: 2 },
        ],
      },
    });
    t.run(20 * MIN);
    claire.pull();
    t.c.failpoints.purchaseUnknown = undefined;
    const houseSettlement = claire.settlement!;
    expect(houseSettlement.pending).toHaveLength(2);
    const houseErrandPending = claire.records('errand_completed')[0]!.pending;
    const houseEggOrd = String(houseErrandPending.find((p: any) => p.sku === 'egg').order_id);
    const houseMilkOrd = String(houseErrandPending.find((p: any) => p.sku === 'milk').order_id);
    expect(claire.release().state).toBe('reconcile');
    const houseVisitId = claire.visitId;
    const houseKernel = makeKernelReconciler(houseVisitId, houseSettlement.pending);
    expect(houseKernel.state).toBe('reconcile');

    // 第 1 张家用 pending（egg×3）迟到确认：发 order_completed(all_pending_cleared: false)，绝不发 order_resolved、绝不留储物柜
    const hr1 = resolvePendingOrder(t.c, houseEggOrd, 'completed');
    expect(hr1).toMatchObject({ order_id: houseEggOrd, status: 'completed', visit_state: 'reconcile', reconcile_ok: true });
    const houseRecs1 = readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === houseVisitId && r.kind === 'order_completed');
    expect(houseRecs1).toHaveLength(1);
    expectSchemaValid('OutboxRecord', houseRecs1[0], 'house pair 1st order_completed');
    expect((houseRecs1[0] as any).payload).toMatchObject({ order_id: houseEggOrd, errand: true, payer: 'house', all_pending_cleared: false });
    houseKernel.applyRecord(houseRecs1[0]);
    expect(houseKernel.state).toBe('reconcile');
    expect(houseKernel.publicFridge).toEqual({ egg: 3 });

    // 最后一张家用 pending（milk×2）迟到确认：引擎与内核两边均 closed，物品仅存在公共冰箱一处（引擎储物柜为空）
    const hr2 = resolvePendingOrder(t.c, houseMilkOrd, 'completed');
    expect(hr2).toMatchObject({ order_id: houseMilkOrd, status: 'completed', visit_state: 'closed', reconcile_ok: true });
    expect(readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === houseVisitId && r.kind === 'order_resolved')).toEqual([]);
    const houseRecsAll = readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === houseVisitId && r.kind === 'order_completed');
    expect(houseRecsAll).toHaveLength(2);
    expectSchemaValid('OutboxRecord', houseRecsAll[1], 'house pair last order_completed');
    expect((houseRecsAll[1] as any).payload).toMatchObject({
      order_id: houseMilkOrd,
      ingredient_id: 'milk',
      qty: 2,
      yen: 520,
      errand: true,
      payer: 'house',
      all_pending_cleared: true,
    });
    houseKernel.applyRecord(houseRecsAll[1]);

    // 两边都 closed；物品只在公共冰箱一处（个人储物柜 0 件，引擎 items 全部为 returned）
    expect(claire.describe().state).toBe('closed');
    expect(houseKernel.state).toBe('closed');
    expect(houseKernel.publicFridge).toEqual({ egg: 3, milk: 2 });
    expect(houseKernel.personalHome).toEqual({});
    expect(lockerItems(t.c, claireRid)).toEqual([]);
    const houseReturnedRows = t.c.db.all<{ type: string; quantity: number; state: string }>(
      "SELECT type, quantity, state FROM items WHERE visit_id = ? AND state = 'returned' ORDER BY type",
      houseVisitId,
    );
    expect(houseReturnedRows).toEqual([
      { type: 'egg', quantity: 3, state: 'returned' },
      { type: 'milk', quantity: 2, state: 'returned' },
    ]);

    // 重放 outbox（含绕过 record_id 缓存模拟进程重启重放）与重试 resolvePendingOrder：公共冰箱不翻倍、状态不变
    houseKernel.applyRecord(houseRecsAll[0]);
    houseKernel.applyRecord(houseRecsAll[1]);
    houseKernel.applyRecord(houseRecsAll[1], { bypassRecordDedupe: true });
    expect(() => resolvePendingOrder(t.c, houseMilkOrd, 'completed')).toThrow();
    expect(houseKernel.state).toBe('closed');
    expect(houseKernel.closeOps).toHaveLength(1);
    expect(houseKernel.publicFridge).toEqual({ egg: 3, milk: 2 });
    expect(lockerItems(t.c, claireRid)).toEqual([]);
    expect(readOutbox(t.c, 0, 500).records.filter((r: any) => r.visit_id === houseVisitId && r.kind === 'order_completed')).toHaveLength(2);

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-paired-postclose-reconcile').ok).toBe(true);
  });

  it('d) stay_minutes > 0 时停在超市可被外部 bot 搭话唤醒 wakeForChat，到期后自动回家', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const bot = t.bot('热心街坊', { entry: 'ryokogai:station' });
    bot.go('hiyorizaka:supermarket');

    const nia = t.kernel('nia');
    departWithPlan(nia, {
      yen: 2000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        items: [{ item: 'egg', qty: 2 }],
        stay_minutes: 15,
        auto_return: true,
      },
    });

    // 走 6 分钟到超市：自动买完鸡蛋，不发 arrived 唤醒，留在超市
    t.run(6 * MIN);
    expect(nia.describe()).toMatchObject({ state: 'active', location: { place: 'hiyorizaka:supermarket' } });
    expect(nia.records('errand_completed')).toHaveLength(1);
    expect(nia.records('decision_wake')).toEqual([]);

    // 停留期间外部 bot 搭话，触发 wakeForChat -> decision_wake('heard_chat')
    bot.act({ type: 'say', text: '今天超市鸡蛋挺新鲜的呀！' });
    expect(nia.records('decision_wake')).toContainEqual(
      expect.objectContaining({ reason: 'heard_chat', place: 'hiyorizaka:supermarket', from: { name: '热心街坊' } }),
    );

    // 15 分钟停留到期 + 6 分钟步行回家 -> 自动结算
    t.run(25 * MIN);
    expect(nia.describe().state).toBe('settled');
    expect(nia.release().state).toBe('closed');
    expect(runReconcile(t.c, 'v20b-errand-stay').ok).toBe(true);
  });

  it('e) 直接调 visitAct({type:"buy", sku:"egg", qty:6}) 回执与 Settlement.purchases 带完整字段，同一食材买两单有不同 item_key/order_id/receipt_id', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');
    nia.depart({ yen: 3000, items: [], to: 'hiyorizaka:supermarket' });
    t.run(8 * MIN);

    const b1 = nia.act({ type: 'buy', sku: 'egg', qty: 6 });
    const b2 = nia.act({ type: 'buy', sku: 'egg', qty: 6 });

    for (const b of [b1, b2]) {
      expect(b.payload).toMatchObject({
        status: 'completed',
        receipt_id: b.receipt_id,
        ingredient_id: 'egg',
        kernel: { kind: 'ingredient', item: 'egg' },
        paid_yen: 192,
      });
      expect(typeof b.payload.order_id).toBe('string');
      expect(typeof b.payload.item_key).toBe('string');
      expect((b.payload as any).item).toMatchObject({ type: 'egg', qty: 6, ingredient_id: 'egg' });
      expect((b.payload as any).receipt_items).toHaveLength(1);
      expect((b.payload as any).receipt_items[0]).toMatchObject({
        receipt_id: b.receipt_id,
        order_id: b.payload.order_id,
        item_key: b.payload.item_key,
        sku: 'egg',
        qty: 6,
        ingredient_id: 'egg',
      });
    }

    // 同一食材两单必须拥有不同的 receipt_id / order_id / item_key
    expect(b1.receipt_id).not.toBe(b2.receipt_id);
    expect(b1.payload.order_id).not.toBe(b2.payload.order_id);
    expect(b1.payload.item_key).not.toBe(b2.payload.item_key);

    nia.act({ type: 'go_home' });
    t.run(10 * MIN);
    nia.pull();

    const s = nia.settlement!;
    expectSchemaValid('Settlement', s, 'direct buy Settlement');
    expect(s.purchases).toHaveLength(2);
    expect(s.purchases![0]).toMatchObject({
      order_id: b1.payload.order_id,
      receipt_id: b1.receipt_id,
      item_key: b1.payload.item_key,
      sku: 'egg',
      type: 'egg',
      qty: 6,
      yen: 192,
      ingredient_id: 'egg',
      kernel: { kind: 'ingredient', item: 'egg' },
    });
    expect(s.purchases![1]).toMatchObject({
      order_id: b2.payload.order_id,
      receipt_id: b2.receipt_id,
      item_key: b2.payload.item_key,
      sku: 'egg',
      type: 'egg',
      qty: 6,
      yen: 192,
      ingredient_id: 'egg',
      kernel: { kind: 'ingredient', item: 'egg' },
    });
    expect(new Set(s.purchases!.map((p) => p.item_key)).size).toBe(2);
    expect(new Set(s.purchases!.map((p) => p.order_id)).size).toBe(2);
    expect(new Set(s.purchases!.map((p) => p.receipt_id)).size).toBe(2);

    expect(nia.release().state).toBe('closed');
    expect(runReconcile(t.c, 'v20b-direct-buy').ok).toBe(true);
  });

  it('f) 差事目的地关门（23:00 去超市）diverted 后自动返家，不发 decision_wake', () => {
    const t = makeCity({ at: jst('2026-11-17', 23, 0) });
    const nia = t.kernel('nia');

    const { commit } = departWithPlan(nia, {
      yen: 3000,
      to: 'hiyorizaka:supermarket',
      returnIn: 2 * HOUR,
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 6 },
          { item: 'milk', qty: 1 },
        ],
        auto_return: true,
      },
    });
    expect(commit.state).toBe('active');

    t.run(5 * MIN);
    nia.pull();

    // 绝不发任何 decision_wake
    expect(nia.records('decision_wake')).toEqual([]);

    const ec = nia.records('errand_completed')[0]!;
    expect(ec).toMatchObject({
      status: 'diverted',
      reason: 'place_closed',
      payer: 'house',
      items: [],
      pending: [],
      paid_yen: 0,
      purse_yen: 3000,
    });
    expect(ec.missing).toHaveLength(2);

    expect(nia.describe().state).toBe('settled');
    expect(nia.settlement!.purse_final_yen).toBe(3000);
    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-errand-diverted').ok).toBe(true);
  });
});

describe('V2.0b 4：桥上一次性动作 do（正例与全部反例）', () => {
  it('a) 日和汤泡澡（onsen）：扣 ¥520，写 activity_done 与 purchase，绝不写 body_effect，对账全绿', () => {
    const t = makeCity({ at: jst('2026-11-17', 18, 0) });
    const nia = t.kernel('nia');
    nia.depart({ yen: 2000, items: [], to: 'hiyorizaka:sento' });
    t.run(4 * MIN);

    const v = nia.view();
    expect(v.location).toEqual({ place: 'hiyorizaka:sento' });
    expect(v.can).toContain('do');

    const beforeBodyEffects = nia.records('body_effect').length;
    const res = nia.act({ type: 'do', activity: 'onsen' });
    expect(res.payload).toMatchObject({
      status: 'completed',
      activity: 'onsen',
      label: '泡澡',
      place: 'hiyorizaka:sento',
      minutes: 60,
      paid_yen: 520,
      purse_yen: 1480,
    });
    expect(typeof res.payload.activity_id).toBe('string');

    // outbox 含 activity_done 与 purchase，绝不写 body_effect
    const actDone = nia.records('activity_done');
    expect(actDone).toHaveLength(1);
    expect(actDone[0]).toMatchObject({
      activity_id: res.payload.activity_id,
      activity: 'onsen',
      label: '泡澡',
      place: 'hiyorizaka:sento',
      place_name: '钱汤「日和汤」',
      minutes: 60,
      paid_yen: 520,
    });
    const purchases = nia.records('purchase');
    expect(purchases).toContainEqual(expect.objectContaining({ what: '泡澡', yen: -520, purse_yen: 1480 }));
    expect(nia.records('body_effect')).toHaveLength(beforeBodyEffects);

    for (const rec of readOutbox(t.c, 0, 200).records) {
      expectSchemaValid('OutboxRecord', rec, `onsen outbox ${String(rec.kind)}`);
    }

    nia.act({ type: 'go_home' });
    t.run(5 * MIN);
    nia.pull();
    expect(nia.settlement!.purse_final_yen).toBe(1480);
    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-do-onsen').ok).toBe(true);
  });

  it('b) 图书馆看书（reading）、神社参拜（pray/sightseeing）、公园与河岸散步（stroll）均写 activity_done 且绝不写 body_effect', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia = t.kernel('nia');
    nia.depart({ yen: 2000, items: [], to: 'hiyorizaka:library' });
    t.run(6 * MIN);

    const doAndAssertNoBodyEffect = (action: Record<string, unknown>, expected: Record<string, unknown>) => {
      const before = nia.records('body_effect').length;
      const out = nia.act(action);
      expect(out.payload).toMatchObject({ status: 'completed', paid_yen: 0, ...expected });
      expect(nia.records('body_effect')).toHaveLength(before);
    };

    doAndAssertNoBodyEffect({ type: 'do', activity: 'reading', minutes: 45 }, { activity: 'reading', place: 'hiyorizaka:library', minutes: 45 });

    nia.act({ type: 'travel', to: 'hiyorizaka:shrine' });
    t.run(40 * MIN);
    doAndAssertNoBodyEffect({ type: 'do', activity: 'pray' }, { activity: 'pray', place: 'hiyorizaka:shrine', minutes: 15 });
    doAndAssertNoBodyEffect({ type: 'do', activity: 'sightseeing', minutes: 25 }, { activity: 'sightseeing', place: 'hiyorizaka:shrine', minutes: 25 });

    nia.act({ type: 'travel', to: 'hiyorizaka:park' });
    t.run(45 * MIN);
    doAndAssertNoBodyEffect({ type: 'do', activity: 'stroll', minutes: 20 }, { activity: 'stroll', place: 'hiyorizaka:park', minutes: 20 });

    nia.act({ type: 'travel', to: 'hiyorizaka:fukogawa-riverbank' });
    t.run(40 * MIN);
    doAndAssertNoBodyEffect({ type: 'do', activity: 'stroll', minutes: 30 }, { activity: 'stroll', place: 'hiyorizaka:fukogawa-riverbank', minutes: 30 });

    const doneList = nia.records('activity_done');
    expect(doneList.map((d) => `${d.place}:${d.activity}:${d.minutes}`)).toEqual([
      'hiyorizaka:library:reading:45',
      'hiyorizaka:shrine:pray:15',
      'hiyorizaka:shrine:sightseeing:25',
      'hiyorizaka:park:stroll:20',
      'hiyorizaka:fukogawa-riverbank:stroll:30',
    ]);
    // 免费活动不写 paid_yen
    for (const d of doneList) expect(d.paid_yen).toBeUndefined();

    nia.act({ type: 'go_home' });
    t.run(15 * MIN);
    expect(nia.release().state).toBe('closed');
    expect(runReconcile(t.c, 'v20b-do-free').ok).toBe(true);
  });

  it('c) do 反例：超市调 onsen、未知动作、非法 minutes(0/241)、周四/上午去日和汤、余额不足、returning 状态、外部 bot 调 do', () => {
    // 1) 在超市调 onsen / 未知动作 / 非法 minutes
    const t1 = makeCity({ at: jst('2026-11-17', 10, 0) });
    const nia1 = t1.kernel('nia');
    nia1.depart({ yen: 2000, items: [], to: 'hiyorizaka:supermarket' });
    t1.run(8 * MIN);
    rejects(() => nia1.act({ type: 'do', activity: 'onsen' }), 'PRECONDITION_FAILED', 'activity_not_available');
    rejects(() => nia1.act({ type: 'do', activity: 'no_such_activity' }), 'BAD_REQUEST', 'unknown_activity');
    rejects(() => nia1.act({ type: 'do', activity: 'onsen', minutes: 0 }), 'BAD_REQUEST', 'bad_duration');
    rejects(() => nia1.act({ type: 'do', activity: 'onsen', minutes: 241 }), 'BAD_REQUEST', 'bad_duration');

    // 2) 周二上午 10:00 去日和汤：plan_blocked = place_closed；周四 18:00 去日和汤：plan_blocked = place_closed
    const morningCommit = t1.kernel('claire').depart({ yen: 2000, items: [], to: 'hiyorizaka:sento' });
    expect(morningCommit.payload).toMatchObject({ trip: null, plan_blocked: 'place_closed' });

    const tThu = makeCity({ at: jst('2026-11-19', 18, 0) });
    const thuCommit = tThu.kernel('nia').depart({ yen: 2000, items: [], to: 'hiyorizaka:sento' });
    expect(thuCommit.payload).toMatchObject({ trip: null, plan_blocked: 'place_closed' });

    // 3) 营业中进日和汤但余额不足（¥400 < ¥520）-> insufficient_funds；打烊后/跨进周四在店内调 onsen -> place_closed；returning 状态调 do -> VISIT_NOT_ACTIVE
    const t2 = makeCity({ at: jst('2026-11-18', 22, 40) }); // 周三 22:40，日和汤 23:00 关门且次日周四公休
    const nia2 = t2.kernel('nia');
    nia2.depart({ yen: 400, items: [], to: 'hiyorizaka:sento', returnIn: 3 * HOUR });
    t2.run(5 * MIN); // 22:45 到达日和汤
    rejects(() => nia2.act({ type: 'do', activity: 'onsen', minutes: 0 }), 'BAD_REQUEST', 'bad_duration');
    rejects(() => nia2.act({ type: 'do', activity: 'onsen', minutes: 241 }), 'BAD_REQUEST', 'bad_duration');
    rejects(() => nia2.act({ type: 'do', activity: 'onsen' }), 'PRECONDITION_FAILED', 'insufficient_funds');

    // 推进至 23:05 打烊后再试 -> place_closed
    t2.run(20 * MIN);
    rejects(() => nia2.act({ type: 'do', activity: 'onsen' }), 'PRECONDITION_FAILED', 'place_closed');

    // 推进至周四 00:05 再试 -> place_closed（周四公休）
    t2.run(60 * MIN);
    rejects(() => nia2.act({ type: 'do', activity: 'onsen' }), 'PRECONDITION_FAILED', 'place_closed');

    // 进入 returning 状态调 do -> VISIT_NOT_ACTIVE
    nia2.act({ type: 'go_home' });
    rejects(() => nia2.act({ type: 'do', activity: 'onsen' }), 'VISIT_NOT_ACTIVE', 'returning');

    // 4) 外部 bot 在关闭持久活动开关的日和汤调 do -> BAD_REQUEST / unknown_action
    const t3 = makeCity({ at: jst('2026-11-17', 18, 0), activities: { enabled: false } });
    const ext = t3.bot('外来汤客', { entry: 'ryokogai:station' });
    ext.go('hiyorizaka:sento');
    expect(ext.view().can).not.toContain('do');
    rejects(() => ext.act({ type: 'do', activity: 'onsen' }), 'BAD_REQUEST', 'unknown_action');
  });
});

describe('V2.0b 5：一日游/过夜经日和坂站进出城交接（handover）', () => {
  it('a) handover="depart_station"：步行至日和坂站，站内外部 bot 收到 arrived 与 left，停留期 publicCityView 可见，随后在车站结算（不走回小屋），对账全绿', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0) });
    const watcher = t.bot('站台送行人', { entry: 'ryokogai:station' });
    watcher.go(HOUSE_STATION);
    const nia = t.kernel('nia');

    departWithPlan(nia, {
      yen: 5000,
      to: HOUSE_STATION,
      handover: 'depart_station',
      station_dwell_minutes: 5,
    });

    // 步行 12 分钟到达日和坂站，进入 5 分钟站内停留
    t.run(12 * MIN);
    expect(nia.describe()).toMatchObject({ state: 'active', location: { place: HOUSE_STATION } });
    expect(nia.records('decision_wake')).toEqual([]);

    // 停留期：同站外部 bot 收到 arrived，publicCityView 在日和坂站可见她
    expect(watcher.events().some((e) => e.type === 'arrived' && e.data.place === HOUSE_STATION && e.data.who?.name === '妮娅')).toBe(true);
    const pubDuringDwell = publicCityView(t.c) as any;
    const hiyoriStationPub = pubDuringDwell.areas
      .find((a: any) => a.id === 'hiyorizaka')
      .places.find((p: any) => p.id === HOUSE_STATION);
    expect(hiyoriStationPub.here.some((r: any) => r.name === '妮娅')).toBe(true);

    // 推进 5 分钟：在车站直接结算离城（不走回小屋门口）
    t.run(5 * MIN);
    nia.pull();
    expect(nia.describe().state).toBe('settled');
    expect(watcher.events().some((e) => e.type === 'left' && e.data.place === HOUSE_STATION && e.data.who?.name === '妮娅')).toBe(true);
    // 没有任何回程行程、也没有 return_started
    expect(t.c.db.scalar("SELECT COUNT(*) FROM trips WHERE visit_id = ? AND purpose = 'return'", nia.visitId)).toBe(0);
    expect(nia.records('return_started')).toEqual([]);
    expect(nia.records('visit_progress')).toContainEqual(
      expect.objectContaining({ phase: 'left_place', place: HOUSE_STATION, purpose: 'depart_station' }),
    );
    // 所有 outbox 过 Ajv schema 校验
    for (const rec of readOutbox(t.c, 0, 200).records) expectSchemaValid('OutboxRecord', rec, `depart_station ${String(rec.kind)}`);

    // 离城后 publicCityView 不再显示她在站内
    const pubAfter = publicCityView(t.c) as any;
    const stAfter = pubAfter.areas.find((a: any) => a.id === 'hiyorizaka').places.find((p: any) => p.id === HOUSE_STATION);
    expect(stAfter.here.some((r: any) => r.name === '妮娅')).toBe(false);

    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-depart-station').ok).toBe(true);
  });

  it('b) handover="arrive_station"：直接进城在日和坂站出现（站内外部 bot 收到 arrived），随后步行回小屋门口结算，对账全绿', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 0) });
    const watcher = t.bot('站台迎接人', { entry: 'ryokogai:station' });
    watcher.go(HOUSE_STATION);
    const nia = t.kernel('nia');

    const { commit } = departWithPlan(nia, {
      yen: 3000,
      to: HOUSE_STATION,
      handover: 'arrive_station',
      station_dwell_minutes: 3,
    });
    expect(commit.state).toBe('active');
    expect(commit.payload).toMatchObject({ trip: null, return_reserve_yen: 0 });
    expect(nia.describe()).toMatchObject({ state: 'active', location: { place: HOUSE_STATION } });

    // 进城瞬间就在日和坂站出现，同站外部 bot 收到 arrived，publicCityView 可见
    expect(watcher.events().some((e) => e.type === 'arrived' && e.data.place === HOUSE_STATION && e.data.who?.name === '妮娅')).toBe(true);
    const pubAtArrival = publicCityView(t.c) as any;
    const stNow = pubAtArrival.areas.find((a: any) => a.id === 'hiyorizaka').places.find((p: any) => p.id === HOUSE_STATION);
    expect(stNow.here.some((r: any) => r.name === '妮娅')).toBe(true);

    // 3 分钟后开始步行回小屋门口（12 分钟）
    t.run(3 * MIN);
    expect(nia.describe()).toMatchObject({ state: 'returning', return_reason: 'station_arrival' });
    expect(watcher.events().some((e) => e.type === 'left' && e.data.place === HOUSE_STATION && e.data.who?.name === '妮娅')).toBe(true);

    t.run(12 * MIN);
    nia.pull();
    expect(nia.describe().state).toBe('settled');
    expect(nia.settlement!.purse_final_yen).toBe(3000);
    for (const rec of readOutbox(t.c, 0, 200).records) expectSchemaValid('OutboxRecord', rec, `arrive_station ${String(rec.kind)}`);
    expect(nia.release().state).toBe('closed');
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-arrive-station').ok).toBe(true);
  });

  it('c) 反例：handover="depart_station"/"arrive_station" 目标非日和坂站拒，且不能与 errand 同时携带', () => {
    const t = makeCity({ at: T0 });
    const nia = t.kernel('nia');

    const badDepart = nia.prepareBody({ yen: 1000, to: 'hiyorizaka:supermarket' });
    (badDepart.plan as Record<string, unknown>).handover = 'depart_station';
    rejects(() => prepareVisit(t.c, badDepart), 'BAD_REQUEST', 'bad_handover_destination');

    const badArrive = nia.prepareBody({ yen: 1000, to: 'ryokogai:station' });
    (badArrive.plan as Record<string, unknown>).handover = 'arrive_station';
    rejects(() => prepareVisit(t.c, badArrive), 'BAD_REQUEST', 'bad_handover_destination');

    const badConflict = nia.prepareBody({ yen: 1000, to: HOUSE_STATION });
    (badConflict.plan as Record<string, unknown>).handover = 'depart_station';
    (badConflict.plan as Record<string, unknown>).errand = { kind: 'grocery', items: [{ item: 'egg', qty: 1 }] };
    rejects(() => prepareVisit(t.c, badConflict), 'BAD_REQUEST', 'handover_errand_conflict');
  });
});

describe('V2.0b 6：公开隐私白名单（外部 bot 旁观买菜、泡澡、说话、离开）', () => {
  it('外部 bot 在超市/日和汤/日和坂站旁观室友买菜、泡澡、说话、离开：resident_events、public_events、publicCityView、sceneView 绝不泄露商品/价格/payer/errand/小屋门口', () => {
    const t = makeCity({ at: jst('2026-11-17', 16, 0) }); // 16:00 JST：超市与日和汤均营业
    const botShop = t.bot('超市旁观者', { entry: 'ryokogai:station' });
    const botSento = t.bot('钱汤旁观者', { entry: 'ryokogai:station' });
    const botStation = t.bot('站台旁观者', { entry: 'ryokogai:station' });
    botShop.go('hiyorizaka:supermarket');
    botSento.go('hiyorizaka:sento');
    botStation.go(HOUSE_STATION);

    const nia = t.kernel('nia');

    // 1) 买菜差事（超市）：stay_minutes=5 方便说话并采集在场投影
    departWithPlan(nia, {
      yen: 5000,
      to: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 12 },
          { item: 'bitter_melon', qty: 2 },
        ],
        stay_minutes: 5,
        auto_return: true,
      },
    });
    t.run(6 * MIN);
    nia.act({ type: 'say', text: '今天超市灯光好亮呀' });
    const pubAtShop = publicCityView(t.c);
    const sceneAtShop = sceneView(t.c, 'hiyorizaka:supermarket', t.c.mustResident(botShop.id), t.clock.t);
    t.run(15 * MIN);
    nia.release();

    // 2) 日和汤泡澡 + 买牛奶 + 说话 + 离开
    nia.depart({ yen: 3000, items: [], to: 'hiyorizaka:sento' });
    t.run(4 * MIN);
    nia.act({ type: 'do', activity: 'onsen' });
    nia.act({ type: 'buy', sku: 'milk', qty: 1 });
    nia.act({ type: 'say', text: '热汤泡完真舒服' });
    const pubAtSento = publicCityView(t.c);
    const sceneAtSento = sceneView(t.c, 'hiyorizaka:sento', t.c.mustResident(botSento.id), t.clock.t);
    nia.act({ type: 'go_home' });
    t.run(6 * MIN);
    nia.release();

    // 3) 日和坂站 depart_station 说话并离开
    departWithPlan(nia, {
      yen: 2000,
      to: HOUSE_STATION,
      handover: 'depart_station',
      station_dwell_minutes: 3,
    });
    t.run(12 * MIN);
    nia.act({ type: 'say', text: '准备搭车去远足啦' });
    const pubAtStation = publicCityView(t.c);
    const sceneAtStation = sceneView(t.c, HOUSE_STATION, t.c.mustResident(botStation.id), t.clock.t);
    t.run(5 * MIN);
    nia.release();

    // 正向核验：三位旁观者确实看到了到达、说话、离开
    expect(botShop.events().map((e) => e.type)).toEqual(expect.arrayContaining(['arrived', 'chat', 'left']));
    expect(botShop.events().some((e) => e.type === 'chat' && e.data.text === '今天超市灯光好亮呀')).toBe(true);
    expect(botSento.events().map((e) => e.type)).toEqual(expect.arrayContaining(['arrived', 'chat', 'left']));
    expect(botSento.events().some((e) => e.type === 'chat' && e.data.text === '热汤泡完真舒服')).toBe(true);
    expect(botStation.events().map((e) => e.type)).toEqual(expect.arrayContaining(['arrived', 'chat', 'left']));
    expect(botStation.events().some((e) => e.type === 'chat' && e.data.text === '准备搭车去远足啦')).toBe(true);

    // 严格隐私白名单核验 1：所有旁观者的 resident_events 只允许位置/行程/对话事件，绝不含购买、食材、数量、价格、payer、errand、泡澡或小屋门口
    const allowedWatcherEvents = new Set(['arrived', 'chat', 'left', 'trip_started', 'trip_progress', 'you_arrived']);
    const privateLeakTokens = [
      'egg',
      '鸡蛋',
      'bitter_melon',
      '苦瓜',
      'milk',
      '牛奶',
      '384',
      '440',
      '520',
      '260',
      'payer',
      'errand',
      'onsen',
      '泡澡',
      'activity_done',
      'purchase',
      'order_id',
      'receipt_id',
      HOUSE_ENTRANCE,
      'ai-house',
      '小屋',
    ];
    for (const [label, evs] of [
      ['botShop', botShop.events()],
      ['botSento', botSento.events()],
      ['botStation', botStation.events()],
    ] as const) {
      for (const e of evs) expect(allowedWatcherEvents.has(e.type), `${label} 收到非白名单事件 ${e.type}`).toBe(true);
      const raw = JSON.stringify(evs);
      for (const tok of privateLeakTokens) {
        expect(raw, `${label} resident_events 泄露隐私词 ${tok}`).not.toContain(tok);
      }
    }

    // 严格隐私白名单核验 2：public_events 表绝不含任何私有买菜/泡澡/消费/小屋门口信息
    const pubEvents = t.c.db.all('SELECT * FROM public_events');
    const pubEventsRaw = JSON.stringify(pubEvents);
    for (const tok of privateLeakTokens) {
      expect(pubEventsRaw, `public_events 泄露隐私词 ${tok}`).not.toContain(tok);
    }

    // 严格隐私白名单核验 3：publicCityView 与 sceneView 中居民列表只暴露 id/name/bio，绝不暴露购买/payer/errand/onsen/小屋门口
    const nonCatalogLeakTokens = ['payer', 'errand', 'onsen', 'activity_done', 'receipt_id', 'order_id', HOUSE_ENTRANCE, 'ai-house', '小屋'];
    for (const [label, snap] of [
      ['pubAtShop', pubAtShop],
      ['pubAtSento', pubAtSento],
      ['pubAtStation', pubAtStation],
      ['sceneAtShop', sceneAtShop],
      ['sceneAtSento', sceneAtSento],
      ['sceneAtStation', sceneAtStation],
    ] as const) {
      const raw = JSON.stringify(snap);
      for (const tok of nonCatalogLeakTokens) {
        expect(raw, `${label} 泄露隐私词 ${tok}`).not.toContain(tok);
      }
    }

    // 核验 sceneView.people 中室友卡片只含基础公开字段，不含钱包/背包/差事/消费
    for (const sc of [sceneAtShop, sceneAtSento, sceneAtStation] as any[]) {
      const niaCard = sc.people.find((p: any) => p.name === '妮娅');
      expect(niaCard).toBeDefined();
      expect(niaCard.untrusted).toBe(true);
      expect(Object.keys(niaCard).sort()).toEqual(['bio', 'id', 'name', 'untrusted']);
    }

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'v20b-privacy').ok).toBe(true);
  });
});
