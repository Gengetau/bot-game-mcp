/**
 * 物品、效果与预约餐厅菜单映射表（规格 3.5.1，依赖点 D1；v8 新增 restaurant_menus 随 mappings 下发给内核）。
 *
 * 权威文本是仓库里的 docs/city/mappings.json（内核侧读同一份的副本）；引擎打包后读不到 docs/，
 * 所以这里放一份逐字相同的常量，test/city/mappings.test.ts 保证两边一致。改映射时两处一起改，并且 version 加一。
 */
import { reservationPlaces, type ReservationMenuCategory } from './catalog.js';

export interface ItemMapping {
  /** 内核侧的资源种类 */
  kernel: { kind: string; item: string };
  /** 引擎侧的物品类型（catalog.ts 的 ITEM_TYPES） */
  engine_type: string;
  stack: boolean;
  edible: boolean;
  /**
   * 方向。不写：双向（出门能带、回家能带）。`home`：只用于回家——城里得到的这类物品回家时变成 `kernel`，
   * 出门时不按这一行换算（几种城里的物品可以对到同一种内核资源，反过来没法唯一确定）。
   */
  direction?: 'home';
}

export interface EffectMapping {
  engine_kind: 'ate' | 'drank' | 'walked';
  engine_type?: string;
  /** walked：累计步行满这么多分钟算一次 */
  min_minutes?: number;
  kernel_effect: string;
}

export interface RestaurantMenuItemMapping {
  id: string;
  name: string;
  category: ReservationMenuCategory;
  price_yen: number;
  limited: boolean;
}

export interface Mappings {
  version: number;
  items: ItemMapping[];
  effects: EffectMapping[];
  /** V2.0e（v8）：按预约餐厅 place_id 索引的单点菜单目录；city.ownerDates.menu.enabled 关闭时桥接 GET /catalog 不下发此键。 */
  restaurant_menus?: Record<string, RestaurantMenuItemMapping[]>;
}

function buildRestaurantMenus(): Record<string, RestaurantMenuItemMapping[]> {
  const out: Record<string, RestaurantMenuItemMapping[]> = {};
  for (const p of reservationPlaces()) {
    out[p.id] = p.reservation!.menu.map((dish) => ({
      id: dish.id,
      name: dish.name,
      category: dish.category,
      price_yen: dish.priceYen,
      limited: dish.limited,
    }));
  }
  return out;
}

export const MAPPINGS: Mappings = {
  version: 8,
  items: [
    // 双向：内核词表里有同名或同义的资源
    { kernel: { kind: 'food', item: 'cookie' }, engine_type: 'cookie', stack: true, edible: true },
    { kernel: { kind: 'food', item: 'onigiri' }, engine_type: 'onigiri', stack: true, edible: true },
    { kernel: { kind: 'food', item: 'bottled_tea' }, engine_type: 'green_tea', stack: true, edible: true },
    // 只回家：城里的具体品种归到内核已有的大类
    { kernel: { kind: 'food', item: 'coffee' }, engine_type: 'coffee_beans', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'food', item: 'bread' }, engine_type: 'melon_pan', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'food', item: 'bread' }, engine_type: 'cream_bun', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'food', item: 'dessert' }, engine_type: 'cheesecake', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'wardrobe_asset', item: '*' }, engine_type: 'apparel_bundle', stack: false, edible: false, direction: 'home' },
    // v4：城里买的透明雨伞回家变成她自己的一件配饰（内核衣柜），下雨天出门就有伞可带
    { kernel: { kind: 'garment', item: 'umbrella' }, engine_type: 'umbrella', stack: false, edible: false, direction: 'home' },
    // v5：23 种生鲜/常备 raw 食材 1:1 映射内核食材，只回家入冰箱
    { kernel: { kind: 'ingredient', item: 'rice' }, engine_type: 'rice', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'egg' }, engine_type: 'egg', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'pork' }, engine_type: 'pork', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'chicken' }, engine_type: 'chicken', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'beef' }, engine_type: 'beef', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'fish' }, engine_type: 'fish', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'potato' }, engine_type: 'potato', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'carrot' }, engine_type: 'carrot', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'onion' }, engine_type: 'onion', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'cabbage' }, engine_type: 'cabbage', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'tofu' }, engine_type: 'tofu', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'miso' }, engine_type: 'miso', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'curry_roux' }, engine_type: 'curry_roux', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'flour' }, engine_type: 'flour', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'pasta' }, engine_type: 'pasta', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'noodle' }, engine_type: 'noodle', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'milk' }, engine_type: 'milk', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'cheese' }, engine_type: 'cheese', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'butter' }, engine_type: 'butter', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'pumpkin' }, engine_type: 'pumpkin', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'bitter_melon' }, engine_type: 'bitter_melon', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'natto' }, engine_type: 'natto', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'green_pepper' }, engine_type: 'green_pepper', stack: true, edible: false, direction: 'home' },
    // v5：茶叶与可带回日用食饮（回程按食材/饮品入库）
    { kernel: { kind: 'ingredient', item: 'black_tea' }, engine_type: 'black_tea', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'bread' }, engine_type: 'bread', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'fruit' }, engine_type: 'fruit', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'pudding_cup' }, engine_type: 'pudding_cup', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'chocolate' }, engine_type: 'chocolate', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'chips' }, engine_type: 'chips', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'cola' }, engine_type: 'cola', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'ingredient', item: 'melon_soda' }, engine_type: 'melon_soda', stack: true, edible: true, direction: 'home' },
    // v6：V2.0c 外卖 6 样餐点（kind: dish），1:1 对内核物品 id（内核同时接受 v5 和 v6）
    { kernel: { kind: 'dish', item: 'takeout_ramen' }, engine_type: 'takeout_ramen', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'dish', item: 'takeout_ramen_set' }, engine_type: 'takeout_ramen_set', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'dish', item: 'takeout_gyoza' }, engine_type: 'takeout_gyoza', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'dish', item: 'bento_grilled_fish' }, engine_type: 'bento_grilled_fish', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'dish', item: 'bento_karaage' }, engine_type: 'bento_karaage', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'dish', item: 'bento_hamburg' }, engine_type: 'bento_hamburg', stack: true, edible: true, direction: 'home' },
    // v7：V2.0d 主人礼物 8 样（kind: gift），1:1 对内核礼物 id，仅回家方向
    { kernel: { kind: 'gift', item: 'gift_bouquet_small' }, engine_type: 'gift_bouquet_small', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_bouquet' }, engine_type: 'gift_bouquet', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_flower_basket' }, engine_type: 'gift_flower_basket', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_macaron_box' }, engine_type: 'gift_macaron_box', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_whole_cake' }, engine_type: 'gift_whole_cake', stack: true, edible: true, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_aroma_candle' }, engine_type: 'gift_aroma_candle', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_hair_ornament' }, engine_type: 'gift_hair_ornament', stack: true, edible: false, direction: 'home' },
    { kernel: { kind: 'gift', item: 'gift_bracelet' }, engine_type: 'gift_bracelet', stack: true, edible: false, direction: 'home' },
  ],
  effects: [
    { engine_kind: 'ate', engine_type: 'cookie', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'onigiri', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'melon_pan', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'cream_bun', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'cheesecake', kernel_effect: 'snack' },
    { engine_kind: 'drank', engine_type: 'coffee', kernel_effect: 'drink_coffee' },
    { engine_kind: 'drank', engine_type: 'milk_tea', kernel_effect: 'drink_tea' },
    { engine_kind: 'drank', engine_type: 'green_tea', kernel_effect: 'drink_tea' },
    { engine_kind: 'walked', min_minutes: 15, kernel_effect: 'walk_15m' },
    { engine_kind: 'ate', engine_type: 'bread', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'fruit', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'pudding_cup', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'chocolate', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'chips', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'korokke', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'grilled_fish_set', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'bakery_set', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'ramen', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'ramen_set', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'cake_set', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'gift_macaron_box', kernel_effect: 'snack' },
    { engine_kind: 'ate', engine_type: 'gift_whole_cake', kernel_effect: 'snack' },
  ],
  restaurant_menus: buildRestaurantMenus(),
};

/**
 * 构造桥接 GET /catalog 下发的 mappings 对象：
 * 当 city.ownerDates.menu.enabled（及其父开关）开启时附带 restaurant_menus；
 * 关闭时省略 restaurant_menus，保证关开关时目录里不下发 menu。
 */
export function mappingsForBridge(includeRestaurantMenus: boolean): Mappings {
  if (includeRestaurantMenus) return MAPPINGS;
  return {
    version: MAPPINGS.version,
    items: MAPPINGS.items,
    effects: MAPPINGS.effects,
  };
}

const FOOD_INGREDIENT_ITEMS = new Set(['cookie', 'onigiri', 'coffee', 'bread']);

/** 内核资源种类 → 引擎物品类型；表里没有、或者只有「只回家」的行，返回 null（出门不能带）。 */
export function engineTypeOf(kernel: { kind?: unknown; item?: unknown }): string | null {
  const m = MAPPINGS.items.find((i) => i.direction !== 'home' && i.kernel.kind === kernel.kind && i.kernel.item === kernel.item);
  return m ? m.engine_type : null;
}

/** 引擎物品类型 → 内核资源种类；表里没有返回 null（回不了家，留在寄存包裹）。 */
export function kernelItemOf(engineType: string): { kind: string; item: string } | null {
  const m = MAPPINGS.items.find((i) => i.engine_type === engineType);
  return m ? { ...m.kernel } : null;
}

/** 引擎物品类型 → 内核食材 ID（用于冰箱入库与买菜差事匹配）；非食材返回 null。 */
export function ingredientIdOf(engineType: string): string | null {
  const k = kernelItemOf(engineType);
  if (!k) return null;
  if (k.kind === 'ingredient') return k.item;
  if (k.kind === 'food' && FOOD_INGREDIENT_ITEMS.has(k.item)) return k.item;
  return null;
}

/** 一次进食 / 饮用对应的内核效果名；表里没有返回 null（照样写 body_effect，由内核决定忽略）。 */
export function kernelEffectOf(kind: 'ate' | 'drank', engineType: string): string | null {
  return MAPPINGS.effects.find((e) => e.engine_kind === kind && e.engine_type === engineType)?.kernel_effect ?? null;
}

export function walkEffect(): { minutes: number; kernel_effect: string } | null {
  const m = MAPPINGS.effects.find((e) => e.engine_kind === 'walked');
  return m ? { minutes: m.min_minutes ?? 15, kernel_effect: m.kernel_effect } : null;
}
