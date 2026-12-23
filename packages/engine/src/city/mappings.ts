/**
 * 物品、效果、预约餐厅菜单与 12 片区/站点/交通边映射表（规格 3.5.1，依赖点 D1；v8 新增 restaurant_menus，v9 新增 AD-6 12 片区/站/边映射）。
 *
 * 权威文本是仓库里的 docs/city/mappings.json、mappings-v10.json 与 mappings-v11.json（内核侧读同一份的副本）；引擎打包后读不到 docs/，
 * 所以这里放一份逐字相同的常量，由 mappings 与 Wave 3 各阶段桥接测试保证两边一致。改映射时两处一起改，并且 version 加一。
 */
import {
  ALL_AREAS,
  ALL_STATIONS,
  ALL_TRANSIT_EDGES,
  effectiveAreaOpenness,
  itemType,
  effectiveEdgeOpenness,
  effectiveStationOpenness,
  reservationPlaces,
  transitModeOf,
  type EffectiveOpennessOpts,
  type OpennessLevel,
  type ReservationMenuCategory,
  type TransitMode,
} from './catalog.js';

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

/** v9（AD-6）：总规划 12 片区 ward_id ↔ 服务端短 area_slug 对照条目。 */
export interface WardMapping {
  area_slug: string;
  ward_id: string;
  name: string;
  openness: OpennessLevel;
  hub_station_id: string;
}

/** v9（AD-6）：总规划站点真源 ID（ST_*）↔ 服务端单冒号站点 ID（st:*）对照条目。 */
export interface StationMapping {
  station_id: string;
  masterplan_id: string;
  area_slug: string;
  name: string;
  openness: OpennessLevel;
  is_sub_station: boolean;
  parent_station_id?: string;
}

/** v9（AD-6）：全城 8 线多式联运交通边对照条目。 */
export interface TransitEdgeMapping {
  edge_id: string;
  line_id: string;
  mode: TransitMode;
  from_station_id: string;
  to_station_id: string;
  openness: OpennessLevel;
  weather_exposed: boolean;
  emergency_only?: boolean;
}

export interface Mappings {
  version: number;
  items: ItemMapping[];
  effects: EffectMapping[];
  /** V2.0e（v8）：按预约餐厅 place_id 索引的单点菜单目录；city.ownerDates.menu.enabled 关闭时桥接 GET /catalog 不下发此键。 */
  restaurant_menus?: Record<string, RestaurantMenuItemMapping[]>;
  /** Wave 2（v9 / AD-6）：12 片区 ward_id ↔ area_slug 映射；city.expansion.catalogedWards 关闭时桥接 GET /catalog 不下发此键。 */
  wards?: WardMapping[];
  /** Wave 2（v9 / AD-6）：全城主站与折叠支站映射；city.expansion.catalogedWards 关闭时桥接 GET /catalog 不下发此键。 */
  stations?: StationMapping[];
  /** Wave 2（v9 / AD-6）：全城交通边映射（含冻结 3 边与 §3.3 规划边）；city.expansion.catalogedWards 关闭时桥接 GET /catalog 不下发此键。 */
  transit_edges?: TransitEdgeMapping[];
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

function buildWardMappings(scope?: EffectiveOpennessOpts): WardMapping[] {
  return ALL_AREAS.map((a) => ({
    area_slug: a.id,
    ward_id: a.masterplanWardId ?? a.id,
    name: a.name,
    openness: effectiveAreaOpenness(a, scope),
    hub_station_id: a.hubStationId ?? `st:${a.id}`,
  }));
}

function buildStationMappings(scope?: EffectiveOpennessOpts): StationMapping[] {
  return ALL_STATIONS.map((s) => ({
    station_id: s.id,
    masterplan_id: s.masterplanStationId ?? s.id,
    area_slug: s.area,
    name: s.name,
    openness: effectiveStationOpenness(s, scope),
    is_sub_station: Boolean(s.isSubStation),
    ...(s.parentStationId ? { parent_station_id: s.parentStationId } : {}),
  }));
}

function buildTransitEdgeMappings(scope?: EffectiveOpennessOpts): TransitEdgeMapping[] {
  return ALL_TRANSIT_EDGES.map((e) => ({
    edge_id: e.id,
    line_id: e.lineId ?? e.line,
    mode: transitModeOf(e),
    from_station_id: e.a,
    to_station_id: e.b,
    openness: effectiveEdgeOpenness(e, scope),
    weather_exposed: Boolean(e.weatherExposed),
    ...(e.emergencyOnly ? { emergency_only: true } : {}),
  }));
}

export const MAPPINGS: Mappings = {
  version: 9,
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
  wards: buildWardMappings(),
  stations: buildStationMappings(),
  transit_edges: buildTransitEdgeMappings(),
};

// v10 只改变三张扩展表的开放级别。作用域固定，不能让不同城市实例互相改写版本内容。
const V10_SCOPE = { includeWave3StageA: true, includeMultimodal: true };
export const MAPPINGS_V10: Mappings = {
  ...MAPPINGS,
  version: 10,
  wards: buildWardMappings(V10_SCOPE),
  stations: buildStationMappings(V10_SCOPE),
  transit_edges: buildTransitEdgeMappings(V10_SCOPE),
};

// v11 沿用 v10 的线路和物品，只提升同一批片区、站、边的开放级别。
const V11_SCOPE = { ...V10_SCOPE, includeWave3StageB: true };
export const MAPPINGS_V11: Mappings = {
  ...MAPPINGS_V10,
  version: 11,
  wards: buildWardMappings(V11_SCOPE),
  stations: buildStationMappings(V11_SCOPE),
  transit_edges: buildTransitEdgeMappings(V11_SCOPE),
};

/**
 * 构造桥接 GET /catalog 下发的 mappings 对象：
 *  - 当 city.ownerDates.menu.enabled（或 atTable）开启时附带 restaurant_menus；
 *  - 当 city.expansion.catalogedWards 开启时附带 wards / stations / transit_edges；
 *  - 对应开关关闭时省略相关键，保证关开关时目录零额外暴露。
 */
export function mappingsForBridge(
  includeRestaurantMenus: boolean,
  includeExpansionMappings = false,
  table: Mappings = MAPPINGS,
): Mappings {
  return {
    version: table.version,
    items: table.items,
    effects: table.effects,
    ...(includeRestaurantMenus && table.restaurant_menus ? { restaurant_menus: table.restaurant_menus } : {}),
    ...(includeExpansionMappings
      ? {
          ...(table.wards ? { wards: table.wards } : {}),
          ...(table.stations ? { stations: table.stations } : {}),
          ...(table.transit_edges ? { transit_edges: table.transit_edges } : {}),
        }
      : {}),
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
  // One-way collectibles use the bridge's explicit kernel field, never the outbound carry map.
  if (itemType(engineType)?.homeGift) return { kind: 'gift', item: engineType };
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
  const mapped = MAPPINGS.effects.find((e) => e.engine_kind === kind && e.engine_type === engineType);
  return mapped?.kernel_effect ?? (kind === 'drank' ? itemType(engineType)?.drinkEffect : null) ?? null;
}

export function walkEffect(): { minutes: number; kernel_effect: string } | null {
  const m = MAPPINGS.effects.find((e) => e.engine_kind === 'walked');
  return m ? { minutes: m.min_minutes ?? 15, kernel_effect: m.kernel_effect } : null;
}
