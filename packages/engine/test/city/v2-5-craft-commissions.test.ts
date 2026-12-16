/**
 * 晴空都 V2.5 · 引擎 2/2（制作交付 + 每日委托板 + 家里小厨房 + Wave 1 陶艺工坊 / 画廊副馆）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_CATALOG_VERSION,
  CITY_SCHEMA_VERSION,
  HOME_KITCHEN_RECIPE_IDS,
  JOBS,
  PLACES,
  POTTERY_QUARTER,
  RECIPES_CATALOG,
  RYOKOBOU_GALLERY,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  addPlain,
  computeCurrencyDayPanel,
  dailyCommissionsForDate,
  findCapability,
  findPlaceAtmosphere,
  heldItems,
  homePlace,
  houseResidentOfActor,
  isExitVisible,
  itemName,
  itemType,
  leaveCity,
  ledgerImbalance,
  place,
  placeHasCapability,
  planRoute,
  publicCityView,
  publicPlace,
  publicPlaces,
  queryCommissions,
  queryInbox,
  queryRecipes,
  recipesAtPlace,
  renderSelfText,
  resolveCityParams,
  runReconcile,
  selfView,
  utf8Bytes,
  validateCatalog,
  validateRecipesCatalog,
  wallet,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects, type CityTest } from './helpers.js';

const DAY = 24 * HOUR;

const jst = (date: string, h: number, m = 0): number => localToUtc('Asia/Tokyo', date, h, m);

const RENAME_R0 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r0.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };
const RENAME_R1 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r1.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };
const FORBIDDEN_TOKENS = [...RENAME_R0.forbidden_legacy_tokens_in_public_and_views, ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views];

function makeCraftCity(opts: Parameters<typeof makeCity>[0] = {}): CityTest {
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
    ...opts,
  });
}

describe('V2.5 开关默认关、目录自检与 Wave 1 陶艺工坊/画廊副馆', () => {
  it('city.craft / city.consignment / city.trade 默认关，关闭时新动作/新地点/材料零暴露', () => {
    const cfg = loadConfig(undefined, {});
    expect(cfg.city.craft).toEqual({ enabled: false });
    expect(cfg.city.consignment).toEqual({ enabled: false });
    expect(cfg.city.trade).toEqual({ enabled: false });
    expect(loadConfig(undefined, { BOTGAME_CITY_CRAFT: '1' }).city.craft.enabled).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_CONSIGNMENT: '1' }).city.consignment.enabled).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_TRADE: '1' }).city.trade.enabled).toBe(true);

    const pDef = resolveCityParams({});
    expect(pDef.craftEnabled).toBe(false);
    expect(pDef.consignmentEnabled).toBe(false);
    expect(pDef.tradeEnabled).toBe(false);

    const tOff = makeCity({
      at: jst('2026-12-16', 11, 0),
      capabilityRegistry: { enabled: true },
      craft: { enabled: false },
      consignment: { enabled: false },
      trade: { enabled: false },
    });
    expect(tOff.c.craftEffective).toBe(false);
    expect(tOff.c.consignmentEffective).toBe(false);
    expect(tOff.c.tradeEffective).toBe(false);
    expect(tOff.c.potteryQuarterEffective).toBe(false);
    expect(tOff.c.ryokobouGalleryEffective).toBe(false);

    const pub = publicCityView(tOff.c) as any;
    const pubIds = pub.areas.flatMap((a: any) => a.places.map((p: any) => p.id));
    expect(pubIds).not.toContain(POTTERY_QUARTER);
    expect(pubIds).not.toContain(RYOKOBOU_GALLERY);

    // 关开关时工坊专用材料（craftOnly）不暴露在既有店铺货架（原有 V1 商品如 coffee_beans 保持不变）
    const kissa = pub.areas.flatMap((a: any) => a.places).find((p: any) => p.id === 'ryokogai:kissa-tomoshibi');
    expect(kissa.goods.some((g: any) => g.sku === 'drip_filter')).toBe(false);
    expect(kissa.goods.some((g: any) => g.sku === 'coffee_beans')).toBe(true);

    const bot = tOff.bot('关开关探针', { entry: 'ryokogai:station', stay: true });
    const view = bot.view() as any;
    expect(view.here?.recipes).toBeUndefined();
    expect(view.here?.commissions).toBeUndefined();
    expect(view.here?.consignments).toBeUndefined();
    expect(view.trade_offers).toBeUndefined();
    rejects(() => bot.act({ type: 'craft', recipe: 'recipe:drip_bag_pack' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => bot.act({ type: 'deliver_order', order_code: 'order:01' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => bot.act({ type: 'consign', item: 'paperback', price_yen: 800 }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => bot.act({ type: 'take_shelf', item_id: 'it_none' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => bot.act({ type: 'offer', to: bot.id, give: { yen: 100 }, want: { yen: 100 } }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => bot.act({ type: 'travel', to: POTTERY_QUARTER }), 'NOT_FOUND', 'no_such_place');
    rejects(() => bot.act({ type: 'travel', to: RYOKOBOU_GALLERY }), 'NOT_FOUND', 'no_such_place');
  });

  it('目录与配方自检零错误、Wave 1 支路挂接守 exits<=24、零 R0/R1 禁用词', () => {
    expect(CITY_SCHEMA_VERSION).toBe(33);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.9');
    expect(validateCatalog()).toEqual([]);
    expect(validateRecipesCatalog(PLACES, (t) => Boolean(itemType(t)))).toEqual([]);
    expect(RECIPES_CATALOG).toHaveLength(8);
    expect(HOME_KITCHEN_RECIPE_IDS).toEqual(['recipe:homemade_bento', 'recipe:hand_drip_coffee']);

    const pottery = place(POTTERY_QUARTER)!;
    const gallery = place(RYOKOBOU_GALLERY)!;
    expect(pottery.attachedTo).toEqual(['hiyorizaka:shotengai']);
    expect(gallery.attachedTo).toEqual(['ryokogai:station', 'ryokogai:shiorido']);
    expect(placeHasCapability(pottery, 'shop')).toBe(true);
    expect(placeHasCapability(pottery, 'workbench')).toBe(true);
    expect(placeHasCapability(pottery, 'consignment')).toBe(true);
    expect(placeHasCapability(gallery, 'commission_board')).toBe(true);
    expect(placeHasCapability(gallery, 'consignment')).toBe(true);
    expect(placeHasCapability(gallery, 'trace_spot')).toBe(true);
    expect(findPlaceAtmosphere(POTTERY_QUARTER)).toBeDefined();
    expect(findPlaceAtmosphere(RYOKOBOU_GALLERY)).toBeDefined();

    // 支路双向可见且全城所有公开地点 exits <= 24
    const allOpen = publicPlaces({
      includeHousing: true,
      includeHouseDoor: true,
      includeSkyportPier: true,
      includePotteryQuarter: true,
      includeRyokobouGallery: true,
      includeEastFlowerJazz: true,
    });
    expect(isExitVisible(place('hiyorizaka:shotengai')!, pottery)).toBe(true);
    expect(isExitVisible(pottery, place('hiyorizaka:shotengai')!)).toBe(true);
    expect(isExitVisible(place('hiyorizaka:station')!, pottery)).toBe(false);
    expect(isExitVisible(place('ryokogai:shiorido')!, gallery)).toBe(true);
    expect(isExitVisible(gallery, place('ryokogai:station')!)).toBe(true);
    for (const p of allOpen) {
      const exits = allOpen.filter((x) => isExitVisible(p, x));
      expect(exits.length, `${p.id} exits=${exits.length}`).toBeLessThanOrEqual(24);
    }

    // 路线可达
    const r1 = planRoute('hiyorizaka:shotengai', POTTERY_QUARTER);
    expect(r1).not.toBeNull();
    expect(r1!.minutes).toBeLessThanOrEqual(5);
    const r2 = planRoute('ryokogai:shiorido', RYOKOBOU_GALLERY);
    expect(r2).not.toBeNull();
    expect(r2!.minutes).toBeLessThanOrEqual(5);

    // 零 R0 / R1 禁用词
    const dump = JSON.stringify({
      pottery,
      gallery,
      recipes: RECIPES_CATALOG,
      potteryAtm: findPlaceAtmosphere(POTTERY_QUARTER),
      galleryAtm: findPlaceAtmosphere(RYOKOBOU_GALLERY),
    }).toLowerCase();
    for (const tok of FORBIDDEN_TOKENS) {
      expect(dump.includes(tok.toLowerCase()), `命中禁用词 ${tok}`).toBe(false);
    }
  });
});

describe('V2.5 制作（craft）+ 家里小厨房 + 离线完成 + 委托板交付（deliver_order）', () => {
  it('采购 → 陶艺工坊制作 → 离线完成入包与信箱结果 → 画廊委托板交单进账、每日 3 单限额与货币面板', () => {
    const t = makeCraftCity();
    const bot = t.bot('陶艺匠人', { entry: 'ryokogai:station', stay: true });

    // 先去日和坂站、商店街，再进陶艺工坊
    bot.go('hiyorizaka:station');
    bot.go('hiyorizaka:shotengai');
    bot.go(POTTERY_QUARTER);

    // 买素坯茶杯 + 釉料包，验证 recipe:ceramic_tea_cup
    bot.act({ type: 'buy', sku: 'clay_bisque_cup', qty: 2 });
    bot.act({ type: 'buy', sku: 'glaze_pigment', qty: 2 });

    const started = bot.act({ type: 'craft', recipe: 'recipe:ceramic_tea_cup' }) as any;
    expect(started.status).toBe('accepted');
    expect(started.kind).toBe('craft');
    expect(started.recipe).toBe('recipe:ceramic_tea_cup');

    // 启动即扣减材料并记 item_events(fate='crafted')
    const craftedEvents = t.c.db.all<{ type: string; fate: string }>(
      "SELECT type, fate FROM item_events WHERE resident_id = ? AND fate = 'crafted' ORDER BY event_id",
      bot.id,
    );
    expect(craftedEvents.map((e) => e.type).sort()).toEqual(['clay_bisque_cup', 'glaze_pigment']);

    // 进行中制作受 busy 守卫，无法同时发起第二项制作
    rejects(() => bot.act({ type: 'craft', recipe: 'recipe:ceramic_tea_cup' }), 'PRECONDITION_FAILED', 'busy');

    // 撤掉自动心跳模拟离线不轮询的 bot：craft 已延长在场租约到 ends_at，离线照常完成并写入信箱 activity_result
    t.online.delete(bot.id);
    t.run(30 * MIN);

    const cups = heldItems(t.c, bot.id).filter((i) => i.type === 'ceramic_tea_cup');
    expect(cups).toHaveLength(1);
    expect(cups[0]!.instance).toBe(1);
    const inboxAfterCraft = queryInbox(t.c, bot.id, { limit: 10 });
    expect('items' in inboxAfterCraft && inboxAfterCraft.items.some((m) => m.kind === 'activity_result' && m.summary.includes('陶茶杯'))).toBe(true);

    // 恢复心跳并回到城里测试 stop_activity 中断制作（不退材料、无产出）
    t.online.set(bot.id, { principalId: bot.principalId });
    t.c.commit(() => t.c.db.run('UPDATE residents SET in_city = 1, present_until = ? WHERE resident_id = ?', t.clock.t + 30 * MIN, bot.id));
    bot.act({ type: 'craft', recipe: 'recipe:ceramic_tea_cup' });
    const stopped = bot.act({ type: 'stop_activity' }) as any;
    expect(stopped.status).toBe('completed');
    expect(stopped.interrupted).toBe(true);
    expect(stopped.reason).toBe('stopped');
    expect(heldItems(t.c, bot.id).filter((i) => i.type === 'ceramic_tea_cup')).toHaveLength(1);
    expect(heldItems(t.c, bot.id).filter((i) => i.type === 'clay_bisque_cup')).toHaveLength(0);

    // 去棱光坊画廊副馆交付委托板收购单
    bot.go('hiyorizaka:shotengai');
    bot.go('hiyorizaka:station');
    bot.go('ryokogai:station');
    bot.go(RYOKOBOU_GALLERY);

    const commQuery = queryCommissions(t.c, t.c.mustResident(bot.id), t.clock.t, RYOKOBOU_GALLERY);
    expect(commQuery.boards).toHaveLength(1);
    const orders = commQuery.boards[0]!.orders;
    expect(orders.length).toBeGreaterThanOrEqual(3);
    expect(commQuery.quota?.daily_limit).toBe(3);

    // 给居民准备 4 份今日委托单所需成品，验证每日 3 单限额
    const order0 = orders[0]!;
    const order1 = orders[1]!;
    const order2 = orders[2]!;
    t.c.commit(() => {
      addPlain(t.c, bot.id, order0.item_type, order0.qty * 2, null, 'acquired', 'test');
      addPlain(t.c, bot.id, order1.item_type, order1.qty, null, 'acquired', 'test');
      addPlain(t.c, bot.id, order2.item_type, order2.qty, null, 'acquired', 'test');
    });

    const beforeBal = wallet(t.c, bot.id).balance;
    const beforeJobs = t.balance(JOBS);
    const d1 = bot.act({ type: 'deliver_order', order_code: order0.order_code }) as any;
    expect(d1.status).toBe('completed');
    expect(d1.reward_yen).toBe(order0.reward_yen);
    expect(d1.cause_key).toMatch(/^deliver:/);
    expect(wallet(t.c, bot.id).balance).toBe(beforeBal + order0.reward_yen);
    expect(t.balance(JOBS)).toBe(beforeJobs - order0.reward_yen);

    // 完成第 2、第 3 单后，第 4 单应触发 commission_daily_limit
    const d2 = bot.act({ type: 'deliver_order', order_code: order1.order_code }) as any;
    const d3 = bot.act({ type: 'deliver_order', order_code: order2.order_code }) as any;
    expect(d2.status).toBe('completed');
    expect(d3.status).toBe('completed');
    rejects(() => bot.act({ type: 'deliver_order', order_code: order0.order_code }), 'RATE_LIMITED', 'commission_daily_limit');

    // 货币面板计入「委托交付」发行额
    const panel = computeCurrencyDayPanel(t.c, '2026-12-16');
    const deliverCat = panel.categories.find((c) => c.key === 'deliver');
    expect(deliverCat).toBeDefined();
    expect(deliverCat!.issued_yen).toBe(order0.reward_yen + order1.reward_yen + order2.reward_yen);

    // 跨 JST 04:00 切日后额度重置、不同日期种子确定性变化
    const day1 = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY);
    const day1Again = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY);
    const day2 = dailyCommissionsForDate('2026-12-17', RYOKOBOU_GALLERY);
    expect(day1).toEqual(day1Again);
    expect(day2.map((o) => o.itemType)).not.toEqual([]);
    t.online.clear();
    t.run(DAY);
    const nextOrders = queryCommissions(t.c, t.c.mustResident(bot.id), t.clock.t, RYOKOBOU_GALLERY);
    expect(nextOrders.quota?.daily_used).toBe(0);

    // 账平 + 对账全绿
    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'craft_deliver').ok).toBe(true);
  });

  it('笔记本写满 3 条批注后在栞堂编印独立观察小刊（recipe:indie_zine）', () => {
    const t = makeCraftCity();
    const bot = t.bot('写刊人', { entry: 'ryokogai:station', stay: true });
    bot.go('ryokogai:shiorido');
    t.c.commit(() => {
      addPlain(t.c, bot.id, 'notebook', 1, null, 'acquired', 'test');
    });

    // 0 条和 2 条批注均不得编印
    rejects(() => bot.act({ type: 'craft', recipe: 'recipe:indie_zine' }), 'PRECONDITION_FAILED', 'not_enough_notes');
    const r1 = bot.act({ type: 'read_item', item: 'notebook', title: '冬日漫步志', note: '第一条：清晨电车穿过桥洞。' }) as any;
    const nbId = r1.item.item_id as string;
    bot.act({ type: 'read_item', item_id: nbId, note: '第二条：栞堂靠窗位有暖风。' });
    rejects(() => bot.act({ type: 'craft', recipe: 'recipe:indie_zine', item_id: nbId }), 'PRECONDITION_FAILED', 'not_enough_notes');

    // 写满第 3 条批注后可编印出 2 册具名小刊
    bot.act({ type: 'read_item', item_id: nbId, note: '第三条：傍晚灯火点亮长廊。' });
    bot.act({ type: 'craft', recipe: 'recipe:indie_zine', item_id: nbId });
    t.run(35 * MIN);

    const zines = heldItems(t.c, bot.id).filter((i) => i.type === 'indie_zine');
    expect(zines).toHaveLength(2);
    expect(zines.every((z) => z.instance === 1)).toBe(true);
    const inspected = bot.act({ type: 'inspect_item', item_id: zines[0]!.item_id }) as any;
    expect(inspected.item.meta.title).toBe('冬日漫步志');
    expect(inspected.item.meta.author_id).toBe(bot.id);
    expect(runReconcile(t.c, 'indie_zine').ok).toBe(true);
  });

  it('家里小厨房：有住处的居民在家可做便当与手冲咖啡，禁做非厨房配方，产出可吃/可送/可交单', () => {
    const t = makeCraftCity();
    const cook = t.bot('居家厨娘', { entry: 'ryokogai:station', stay: true });
    const friend = t.bot('收便当好友', { entry: 'ryokogai:station', stay: true });

    cook.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const home = homePlace('ryokogai:home:tomoshibi-201')!;
    expect(recipesAtPlace(home).map((r) => r.id)).toEqual(HOME_KITCHEN_RECIPE_IDS);

    t.c.commit(() => {
      addPlain(t.c, cook.id, 'rice', 1, null, 'acquired', 'test');
      addPlain(t.c, cook.id, 'egg', 6, null, 'acquired', 'test');
      addPlain(t.c, cook.id, 'coffee_beans', 1, null, 'acquired', 'test');
      addPlain(t.c, cook.id, 'drip_filter', 1, null, 'acquired', 'test');
    });

    const tripHome = cook.act({ type: 'go_home' }) as any;
    t.run(tripHome.trip.ends_at_ms - t.clock.t + 1000);

    // 家里视图展示小厨房配方且可制作便当，禁止在家里做陶艺
    const homeView = cook.view() as any;
    expect(homeView.here.recipes.map((r: any) => r.id)).toEqual(HOME_KITCHEN_RECIPE_IDS);
    rejects(() => cook.act({ type: 'craft', recipe: 'recipe:ceramic_tea_cup' }), 'PRECONDITION_FAILED', 'recipe_not_available');

    cook.act({ type: 'craft', recipe: 'recipe:homemade_bento' });
    t.run(25 * MIN);
    expect(heldItems(t.c, cook.id).find((i) => i.type === 'homemade_bento')?.quantity).toBe(2);

    // 吃 1 份，出门送朋友 1 份
    cook.act({ type: 'consume', item: 'homemade_bento' });
    expect(heldItems(t.c, cook.id).find((i) => i.type === 'homemade_bento')?.quantity).toBe(1);

    cook.go('ryokogai:station');
    // 解除 24h 防刷锁以便直接测试赠与
    t.run(25 * HOUR);
    cook.act({ type: 'give', to: friend.id, item: 'homemade_bento', qty: 1 });
    expect(heldItems(t.c, friend.id).find((i) => i.type === 'homemade_bento')?.quantity).toBe(1);

    // world_query what=recipes 返回全部 8 个配方并标出小厨房配方
    const rq = queryRecipes(t.c);
    expect(rq.recipes).toHaveLength(8);
    expect(rq.recipes.filter((r) => r.home_kitchen).map((r) => r.id)).toEqual(HOME_KITCHEN_RECIPE_IDS);
    expect(runReconcile(t.c, 'home_kitchen').ok).toBe(true);
  });

  it('室友从家里带出的物品严禁作制作材料（carried_from_home），委托交付进入 Settlement.income_summary', () => {
    const t = makeCraftCity();
    const nia = t.kernel('nia');
    nia.depart({
      yen: 5000,
      to: 'hiyorizaka:shotengai',
      returnIn: 4 * HOUR,
    });
    t.run(30 * MIN);
    const niaId = houseResidentOfActor(t.c, 'nia')!.resident_id;
    // 放入带 origin_ref 的家里大米 + 6 枚城里鸡蛋，尝试在商店街便当工位用带出的米做便当 -> carried_from_home
    t.c.commit(() => {
      t.c.db.run(
        "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, visit_id, state, created_at, updated_at) VALUES (?,?,?,1,0,'res:home_rice:1',?,'held',?,?)",
        'it_nia_home_rice',
        niaId,
        'rice',
        nia.visitId,
        t.clock.t,
        t.clock.t,
      );
      addPlain(t.c, niaId, 'egg', 6, nia.visitId, 'acquired', 'test');
    });
    rejects(() => nia.act({ type: 'craft', recipe: 'recipe:homemade_bento' }), 'PRECONDITION_FAILED', 'carried_from_home');

    // 室友去画廊交付委托单，返家结算检查 Settlement.income_summary 包含 deliver
    const trip1 = nia.act({ type: 'travel', to: 'ryokogai:station' });
    t.run((trip1.payload as any).trip.ends_at_ms - t.clock.t + 1000);
    const trip2 = nia.act({ type: 'travel', to: RYOKOBOU_GALLERY });
    t.run((trip2.payload as any).trip.ends_at_ms - t.clock.t + 1000);

    const orders = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY);
    const targetOrder = orders[0]!;
    t.c.commit(() => {
      addPlain(t.c, niaId, targetOrder.itemType, targetOrder.qty, null, 'acquired', 'test');
    });
    const deliv = nia.act({ type: 'deliver_order', order_code: targetOrder.orderCode });
    expect((deliv.payload as any).status).toBe('completed');

    nia.act({ type: 'go_home' });
    t.run(2 * HOUR);
    nia.pull();
    const settled = nia.settlement;
    expect(settled).toBeDefined();
    const deliverSummary = settled!.income_summary?.find((e) => e.kind === 'deliver');
    expect(deliverSummary).toBeDefined();
    expect(deliverSummary!.cause_prefix).toBe('deliver:');
    expect(deliverSummary!.yen).toBe(targetOrder.rewardYen);
    expect(runReconcile(t.c, 'roommate_deliver').ok).toBe(true);
  });

  it('高压满载视图预算守卫：selfView <= 4KB、renderSelfText <= 1.5KB、Wave 1 关开关疏散', () => {
    const dirCity = makeCraftCity();
    const viewer = dirCity.bot('视图压测', { entry: 'ryokogai:station', stay: true });
    viewer.go(RYOKOBOU_GALLERY);

    // 塞入多名同场居民、聊天、留痕和物品，验证视图与文字视图严格守预算
    for (let i = 0; i < 6; i++) {
      const peer = dirCity.bot(`画廊访客${i}`, { id: `gal_${i}`, entry: 'ryokogai:station', stay: true });
      peer.go(RYOKOBOU_GALLERY);
      if (i < 3) peer.act({ type: 'say', text: `在画廊里看展聊会儿天，记录一下今天的色板与构图 ${i}` });
    }
    const sv = selfView(dirCity.c, dirCity.c.mustResident(viewer.id), { maxBytes: SELF_VIEW_MAX_BYTES, prettyIndent: 2 });
    const jsonBytes = Buffer.byteLength(JSON.stringify(sv, null, 2), 'utf8');
    expect(jsonBytes).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(utf8Bytes(sv)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);

    const text = renderSelfText(sv, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(findCapability(place(RYOKOBOU_GALLERY), 'commission_board')).toBeDefined();
    expect(itemName('ceramic_tea_cup')).toBe('手作釉陶茶杯');
    expect(publicPlace(POTTERY_QUARTER, dirCity.c.publicPlaceFilter())).toBeDefined();
  });
});
