/**
 * 晴空都 V2.5 · 引擎 2/2（制作交付 + 每日委托板 + 家里小厨房 + Wave 1 陶艺工坊 / 画廊副馆）。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_CATALOG_VERSION,
  CITY_SCHEMA_VERSION,
  HOME_KITCHEN_RECIPE_IDS,
  JOBS,
  ALL_PLACES,
  POTTERY_QUARTER,
  RECIPES_CATALOG,
  RYOKOBOU_GALLERY,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  addPlain,
  citySessionAuth,
  computeCurrencyDayPanel,
  dailyCommissionsForDate,
  devLoginCitySession,
  enforceSelfViewBudget,
  enterCity,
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
  readHouseInbox,
  readOutbox,
  recipesAtPlace,
  renderSelfText,
  resolveCityParams,
  runReconcile,
  selfView,
  utf8Bytes,
  validateCatalog,
  validateRecipesCatalog,
  visitAct,
  wallet,
  type Settlement,
} from '../../src/city/index.js';
import { FakeClock } from '../helpers.js';
import { HOUR, MIN, makeCity, rejects, type CityTest } from './helpers.js';

const DAY = 24 * HOUR;
const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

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
    expect(CITY_SCHEMA_VERSION).toBe(34);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(validateCatalog()).toEqual([]);
    expect(validateRecipesCatalog(ALL_PLACES, (t) => Boolean(itemType(t)))).toEqual([]);
    expect(RECIPES_CATALOG).toHaveLength(10);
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
      includeHiyorizakaBatch2: true,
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

    // 室友先在商店街买一份食材、去栞堂打一班工，再去画廊交付委托单，验证打工/交单/消费严格分账 + 幂等重放 + 回家结算 + house_inbox 单次到达
    nia.act({ type: 'buy', sku: 'carrot' });
    const trip1 = nia.act({ type: 'travel', to: 'ryokogai:shiorido' });
    t.run((trip1.payload as any).trip.ends_at_ms - t.clock.t + 1000);
    const workStart = nia.act({ type: 'work', job: 'ryokogai:shiorido-shelve' });
    t.run((workStart.payload as any).ends_at_ms - t.clock.t + 1000);
    const trip2 = nia.act({ type: 'travel', to: RYOKOBOU_GALLERY });
    t.run((trip2.payload as any).trip.ends_at_ms - t.clock.t + 1000);

    const orders = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY);
    const targetOrder = orders[0]!;
    t.c.commit(() => {
      addPlain(t.c, niaId, targetOrder.itemType, targetOrder.qty, null, 'acquired', 'test');
    });
    const deliverReqId = `${nia.visitId}:deliver:001`;
    const deliv = nia.act({ type: 'deliver_order', order_code: targetOrder.orderCode }, deliverReqId);
    expect((deliv.payload as any).status).toBe('completed');
    const deliveryId = String((deliv.payload as any).delivery_id);
    // 同 request_id 幂等重放不重复发款、不重复写 house_inbox
    const delivReplay = nia.act({ type: 'deliver_order', order_code: targetOrder.orderCode }, deliverReqId);
    expect(delivReplay.replayed).toBe(true);
    expect((delivReplay.payload as any).delivery_id).toBe(deliveryId);

    nia.act({ type: 'go_home' });
    t.run(2 * HOUR);
    nia.pull();
    const settled = nia.settlement;
    expect(settled).toBeDefined();
    const workSummary = settled!.income_summary?.find((e) => e.kind === 'work');
    expect(workSummary).toBeDefined();
    expect(workSummary!.cause_prefix).toBe('work:');
    expect(workSummary!.yen).toBe(580);
    const deliverSummary = settled!.income_summary?.find((e) => e.kind === 'deliver');
    expect(deliverSummary).toBeDefined();
    expect(deliverSummary!.cause_prefix).toBe('deliver:');
    expect(deliverSummary!.yen).toBe(targetOrder.rewardYen);
    expect(deliverSummary!.shifts).toBe(1);
    // 消费汇总与打工、委托交付收入严格分账（只含购买支出，不混入 work/deliver 收入）
    expect(settled!.spend_summary.length).toBeGreaterThan(0);
    expect(settled!.spend_summary.every((s) => s.yen < 0)).toBe(true);
    expect(settled!.spend_summary.some((s) => s.what.includes(targetOrder.title))).toBe(false);

    // 室友交单回执通过 house_inbox 单次到达，且不泄露内部 resident_id / principal_id
    const houseInbox = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'commission_delivered');
    expect(houseInbox).toHaveLength(1);
    const inboxPayload = houseInbox[0]!.payload as Record<string, unknown>;
    expect(inboxPayload.delivery_id).toBe(deliveryId);
    expect(inboxPayload.cause_key).toBe(`deliver:${deliveryId}`);
    expect(inboxPayload.actor_id).toBe('nia');
    expect(inboxPayload.recipient_actor_id).toBe('nia');
    expect(inboxPayload.recipient_name).toBe('妮娅');
    expect(inboxPayload.visit_id).toBe(nia.visitId);
    expect(inboxPayload.order_code).toBe(targetOrder.orderCode);
    expect(inboxPayload.title).toBe(targetOrder.title);
    expect(inboxPayload.place_id).toBe(RYOKOBOU_GALLERY);
    expect(inboxPayload.item_type).toBe(targetOrder.itemType);
    expect(inboxPayload.qty).toBe(targetOrder.qty);
    expect(inboxPayload.reward_yen).toBe(targetOrder.rewardYen);
    expect(inboxPayload.untrusted).toBe(false);
    expect(String(inboxPayload.summary)).toContain(targetOrder.title);
    expect(inboxPayload).not.toHaveProperty('resident_id');
    expect(inboxPayload).not.toHaveProperty('principal_id');
    expect(runReconcile(t.c, 'roommate_deliver').ok).toBe(true);
  });

  it('关 city.craft.enabled 重启后，未返程室友的已入账委托交付明细仍在返家结算 income_summary 中投影', () => {
    const dir = makeTmpDir('v25-craft-off-deliver-');
    const dbPath = join(dir, 'city.sqlite');
    const clock = new FakeClock();
    clock.t = jst('2026-12-16', 11, 0);

    let t1: CityTest | null = null;
    let t2: CityTest | null = null;
    try {
      t1 = makeCraftCity({ dbPath, clock });
      const nia = t1.kernel('nia');
      nia.depart({
        yen: 3000,
        to: RYOKOBOU_GALLERY,
        returnIn: 4 * HOUR,
      });
      t1.run(45 * MIN);

      const niaId = houseResidentOfActor(t1.c, 'nia')!.resident_id;
      const orders = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY);
      const targetOrder = orders[0]!;
      t1.c.commit(() => {
        addPlain(t1!.c, niaId, targetOrder.itemType, targetOrder.qty, null, 'acquired', 'test');
      });
      const deliv = nia.act({ type: 'deliver_order', order_code: targetOrder.orderCode }, `${nia.visitId}:deliver:off-check`);
      expect((deliv.payload as any).status).toBe('completed');
      const deliveryId = String((deliv.payload as any).delivery_id);
      const visitId = nia.visitId;
      const epoch = nia.epoch;

      t1.c.close();
      t1 = null;

      // 关掉 city.craft.enabled 重启引擎（schema 仍为 v33，已入账访程账本不受新增功能开关门控）
      t2 = makeCity({
        dbPath,
        clock,
        capabilityRegistry: { enabled: true },
        activities: { enabled: true },
        jobs: { enabled: true },
        craft: { enabled: false },
        consignment: { enabled: false },
        trade: { enabled: false },
      });
      expect(t2.c.craftEffective).toBe(false);
      expect(t2.c.economyV25SchemaReady).toBe(true);
      // 关开关重启时，滞留在画廊副馆的室友被安全疏散至棱光街站，但仍处于本次访程中
      expect(t2.c.mustResident(niaId).place_id).toBe('ryokogai:station');

      visitAct(t2.c, visitId, {
        request_id: `${visitId}:go_home:after_off`,
        domain_epoch: epoch,
        action: { type: 'go_home' },
      });
      t2.run(2 * HOUR);

      const outbox = readOutbox(t2.c, 0, 200).records as Array<{ kind: string; visit_id: string; payload: unknown }>;
      const settledRec = outbox.find((r) => r.kind === 'visit_settled' && r.visit_id === visitId);
      expect(settledRec).toBeDefined();
      const settled = settledRec!.payload as Settlement;
      const deliverSummary = settled.income_summary?.find((e) => e.kind === 'deliver');
      expect(deliverSummary).toBeDefined();
      expect(deliverSummary!.cause_prefix).toBe('deliver:');
      expect(deliverSummary!.yen).toBe(targetOrder.rewardYen);
      expect(deliverSummary!.shifts).toBe(1);
      expect(deliverSummary!.entries[0]!.cause_key).toBe(`deliver:${deliveryId}`);
      expect(deliverSummary!.entries[0]!.place_id).toBe(RYOKOBOU_GALLERY);

      // 重启后 house_inbox 仍保留唯一一条交单回执
      const houseInbox = readHouseInbox(t2.c, 0, 50).items.filter((i) => i.kind === 'commission_delivered');
      expect(houseInbox).toHaveLength(1);
      expect((houseInbox[0]!.payload as Record<string, unknown>).delivery_id).toBe(deliveryId);
      expect(runReconcile(t2.c, 'craft_off_pending_deliver').ok).toBe(true);
    } finally {
      t1?.c.close();
      t2?.c.close();
    }
  });

  it('高压满载视图预算守卫：selfView <= 4.5KB、renderSelfText <= 1.5KB、Wave 1 关开关疏散', () => {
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

  it('三项经济开关全开时，栞堂 selfView 保留 here.jobs、画廊副馆 selfView 保留 here.commissions，且严守 <= 4.5KB', () => {
    const t = makeCraftCity({
      at: jst('2026-12-16', 13, 0),
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'], houseDoor: { enabled: true } },
      wave1: { skyportPier: { enabled: true } },
      inbox: { enabled: true, houseLetters: true },
      treats: { enabled: true },
      finance: { enabled: true },
      ugc: { enabled: true },
      notices: { enabled: true },
      chronicle: { enabled: true },
      buffs: true,
      expansion: { catalogedWards: true },
      transit: { multimodal: true },
    });
    (t.c as any).devLogin = true;

    const humanSession = devLoginCitySession(t.c, '自测旅人甲');
    const humanPrincipal = citySessionAuth(t.c, humanSession.sessionToken)!.principal;
    const human = enterCity(t.c, humanPrincipal, { name: '自测旅人甲', entry: 'ryokogai:station' }).resident;
    const ext = t.bot('外访旅人乙', { id: 'econ_ext_1', entry: 'ryokogai:station', stay: true });
    const peer = t.bot('同场书客丙', { id: 'econ_peer_1', entry: 'ryokogai:station', stay: true });
    const seller = t.bot('寄售摊主丁', { id: 'econ_seller_1', entry: 'ryokogai:station', stay: true });
    const seller2 = t.bot('寄售摊主戊', { id: 'econ_seller_2', entry: 'ryokogai:station', stay: true });
    const k = t.kernel('nia');
    k.depart({ yen: 3000, to: 'ryokogai:station', returnIn: 4 * HOUR });
    t.run(60 * MIN);
    const houseResId = houseResidentOfActor(t.c, 'nia')!.resident_id;

    // 1) 栞堂：放入同场书客、二手架旧书与随身物品，核验人类网页 / 外来 bot（含 prettyIndent=2）/ 室友 均带 here.jobs 与 here.recipes
    peer.go('ryokogai:shiorido');
    peer.act({ type: 'buy', sku: 'paperback' });
    peer.act({ type: 'read_item', item: 'paperback', title: '冬日书单', note: '留给下一位读者' });
    peer.act({ type: 'drift_book', item: 'paperback' });
    t.c.commit(() => {
      addPlain(t.c, human.resident_id, 'postcard', 2, null, 'acquired', 'test');
      addPlain(t.c, ext.id, 'postcard', 2, null, 'acquired', 'test');
    });

    const moveTo = (resId: string, pid: string) => {
      t.c.commit(() => {
        t.c.db.run('UPDATE residents SET place_id = ?, trip_id = NULL, in_city = 1 WHERE resident_id = ?', pid, resId);
      });
    };
    const assertView = (resId: string, pid: string, prettyIndent: number) => {
      moveTo(resId, pid);
      const sv = selfView(t.c, t.c.mustResident(resId), { maxBytes: SELF_VIEW_MAX_BYTES, prettyIndent }) as any;
      const bytes = Buffer.byteLength(
        prettyIndent > 0 ? JSON.stringify(sv, null, prettyIndent) : JSON.stringify(sv),
        'utf8',
      );
      expect(bytes, `${pid} (res=${resId}, indent=${prettyIndent}) 超出 4.5KB`).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(utf8Bytes(sv)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      const txt = renderSelfText(sv, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
      expect(Buffer.byteLength(txt, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
      return sv;
    };

    for (const [resId, indent] of [
      [human.resident_id, 0],
      [ext.id, 0],
      [ext.id, 2],
      [houseResId, 0],
    ] as const) {
      const sv = assertView(resId, 'ryokogai:shiorido', indent);
      expect(Array.isArray(sv.here?.jobs), `shiorido indent=${indent} 丢失 here.jobs`).toBe(true);
      expect(sv.here.jobs.some((j: any) => j.id === 'ryokogai:shiorido-shelve')).toBe(true);
      expect(Array.isArray(sv.here?.recipes), `shiorido indent=${indent} 丢失 here.recipes`).toBe(true);
      expect(sv.here.recipes.some((r: any) => r.id === 'recipe:indie_zine')).toBe(true);
    }

    // 2) 棱光坊画廊副馆：空寄售架下人类 / 外来 bot（含 prettyIndent=2）/ 室友 均能看到今日委托板（含今日加价主推单）
    const expectedFeatured = dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY)
      .filter((o) => o.featured)
      .map((o) => o.orderCode);
    for (const [resId, indent] of [
      [human.resident_id, 0],
      [ext.id, 0],
      [ext.id, 2],
      [houseResId, 0],
    ] as const) {
      const sv = assertView(resId, RYOKOBOU_GALLERY, indent);
      expect(Array.isArray(sv.here?.commissions), `gallery indent=${indent} 丢失 here.commissions`).toBe(true);
      expect(sv.here.commissions.length).toBeGreaterThanOrEqual(expectedFeatured.length);
      const codes = sv.here.commissions.map((o: any) => o.order_code);
      for (const fc of expectedFeatured) {
        expect(codes).toContain(fc);
      }
      for (const o of sv.here.commissions) {
        expect(typeof o.order_code).toBe('string');
        expect(typeof o.title).toBe('string');
        expect(typeof o.item_type).toBe('string');
        expect(typeof o.qty).toBe('number');
        expect(typeof o.reward_yen).toBe('number');
      }
    }

    // 3) 棱光坊画廊副馆上架 4 件寄售物 + 同场访客：here.commissions 与 here.consignments 同时可见且严守 <= 4.5KB
    seller.go(RYOKOBOU_GALLERY);
    seller2.go(RYOKOBOU_GALLERY);
    t.c.commit(() => {
      addPlain(t.c, seller.id, 'paperback', 3, null, 'acquired', 'test');
      addPlain(t.c, seller2.id, 'ceramic_tea_cup', 2, null, 'acquired', 'test');
    });
    seller.act({ type: 'consign', item: 'paperback', price_yen: 720 });
    seller.act({ type: 'consign', item: 'paperback', price_yen: 760 });
    seller.act({ type: 'consign', item: 'paperback', price_yen: 800 });
    seller2.act({ type: 'consign', item: 'ceramic_tea_cup', price_yen: 900 });

    for (const [resId, indent] of [
      [human.resident_id, 0],
      [ext.id, 0],
      [ext.id, 2],
    ] as const) {
      const sv = assertView(resId, RYOKOBOU_GALLERY, indent);
      expect(Array.isArray(sv.here?.commissions) && sv.here.commissions.length > 0).toBe(true);
      expect(Array.isArray(sv.here?.consignments) && sv.here.consignments.length > 0).toBe(true);
      for (const g of sv.here.consignments) {
        expect(g.untrusted).toBe(true);
        expect(typeof g.consignment_id).toBe('string');
        expect(typeof g.price_yen).toBe('number');
      }
    }

    // 4) 日和陶艺工坊上架寄售物后同时保留 here.recipes 与 here.consignments；喫茶「灯」同时保留 here.jobs 与 here.recipes
    seller2.go(POTTERY_QUARTER);
    t.c.commit(() => addPlain(t.c, seller2.id, 'ceramic_vase', 2, null, 'acquired', 'test'));
    seller2.act({ type: 'consign', item: 'ceramic_vase', price_yen: 1200 });
    seller2.act({ type: 'consign', item: 'ceramic_vase', price_yen: 1300 });
    const svPottery = assertView(human.resident_id, POTTERY_QUARTER, 0);
    expect(svPottery.here.recipes.map((r: any) => r.id)).toEqual(['recipe:ceramic_tea_cup', 'recipe:ceramic_vase']);
    expect(Array.isArray(svPottery.here.consignments) && svPottery.here.consignments.length > 0).toBe(true);
    expect(svPottery.here.consignments.every((g: any) => g.untrusted === true)).toBe(true);

    const svKissa = assertView(human.resident_id, 'ryokogai:kissa-tomoshibi', 0);
    expect(svKissa.here.jobs.some((j: any) => j.id === 'ryokogai:kissa-prep')).toBe(true);
    expect(svKissa.here.recipes.map((r: any) => r.id)).toEqual(['recipe:drip_bag_pack', 'recipe:hand_drip_coffee']);
  });

  it('enforceSelfViewBudget 先裁 exits/people/actions/familiarity 并压缩经济卡片，最后才删地点主卡片', () => {
    const sample: Record<string, unknown> = {
      world_id: 'city',
      local_time: '13:00',
      wallet: { yen: 3000, held_yen: 0, spendable_yen: 3000 },
      can: ['say', 'travel', 'work', 'deliver_order', 'craft', 'take_shelf'],
      cursor: 'r1.100',
      here: {
        place: { id: 'ryokogai:ryokobou-gallery', name: '棱光坊画廊副馆', area: 'ryokogai', type: 'gallery' },
        familiarity: { visits: 6, first_visit_at_ms: 1797400000000 },
        actions: ['say', 'travel', 'work', 'deliver_order', 'craft', 'take_shelf', 'offer'],
        people: Array.from({ length: 6 }, (_, i) => ({
          id: `res_p_${i}`,
          name: `画廊访客${i}`,
          bio: '喜欢在午后逛展并记录颜色搭配的居民。',
          untrusted: true,
        })),
        exits: Array.from({ length: 12 }, (_, i) => ({
          id: `ryokogai:place-${i}`,
          name: `棱光街邻近地点${i}`,
          area: 'ryokogai',
          type: 'shop',
          minutes: i + 2,
          fare_yen: 0,
          open: true,
        })),
        jobs: [
          {
            id: 'ryokogai:shiorido-shelve',
            name: '新刊上架与荐书卡整理',
            minutes: 25,
            wage_yen: 580,
            hours: '10:00–20:30',
            max_slots: 2,
            active_slots: 0,
            available_now: true,
          },
        ],
        recipes: [
          { id: 'recipe:indie_zine', name: '编印独立观察小刊', minutes: 30, output_name: '独立观察小刊', output_qty: 2 },
        ],
        commissions: dailyCommissionsForDate('2026-12-16', RYOKOBOU_GALLERY).map((spec) => ({
          order_code: spec.orderCode,
          title: spec.title,
          item_type: spec.itemType,
          item_name: itemName(spec.itemType),
          qty: spec.qty,
          reward_yen: spec.rewardYen,
          featured: spec.featured,
          delivered_today: 0,
          max_per_resident: spec.maxPerResident,
        })),
        consignments: Array.from({ length: 4 }, (_, i) => ({
          consignment_id: `csg_${i}`,
          item_id: `it_${i}`,
          type: 'ceramic_tea_cup',
          name: '手作釉陶茶杯',
          price_yen: 800 + i * 50,
          fee_pct: 10,
          seller_name: `卖家${i}`,
          status: 'active',
          expires_at_ms: 1798000000000,
          untrusted: true,
        })),
      },
    };
    const fullBytes = utf8Bytes(sample);
    expect(fullBytes).toBeGreaterThan(SELF_VIEW_MAX_BYTES);

    // 压到 2200 B：足以在裁掉 actions/exits/familiarity/people 并压缩/收紧列表后保住四类主卡片
    const mid = enforceSelfViewBudget(structuredClone(sample), 2200, 0) as any;
    expect(utf8Bytes(mid)).toBeLessThanOrEqual(2200);
    expect(Array.isArray(mid.here.jobs) && mid.here.jobs.length).toBe(1);
    expect(Array.isArray(mid.here.recipes) && mid.here.recipes.length).toBe(1);
    expect(Array.isArray(mid.here.commissions) && mid.here.commissions.length).toBeGreaterThan(0);
    expect(Array.isArray(mid.here.consignments) && mid.here.consignments.length).toBeGreaterThan(0);
    expect(mid.here.consignments.every((g: any) => g.untrusted === true)).toBe(true);

    // 极端预算 600 B：兜底仍严守字节上限
    const tiny = enforceSelfViewBudget(structuredClone(sample), 600, 0);
    expect(utf8Bytes(tiny)).toBeLessThanOrEqual(600);
  });
});
