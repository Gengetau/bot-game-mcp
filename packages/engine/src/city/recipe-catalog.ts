/**
 * 晴空都 V2.5（§4.4 / M2 §3.2、§4.1）：纯数据制作配方目录与每日委托板确定性生成器。
 *
 * 约定：
 *  - 配方由地点的 { kind: 'workbench', recipes: [...] } 能力声明，不按地点 ID 写死判断；
 *  - 住处小厨房（HOME_PLACES）挂载 HOME_KITCHEN_RECIPE_IDS（料理与手冲咖啡类配方），产出可吃、可送、可交单；
 *  - 第 5 条 Zine（recipe:indie_zine）消耗已写满 >= 3 条扉页批注的具名笔记本（notebook），保留署名与摘录；
 *  - 每日委托板（commission_board）按业务日（JST 04:00 切日）与地点 ID 做确定性种子派生，不抢单，每人独立每日 3 单额度。
 */
import { createHash } from 'node:crypto';
import type { Place } from './catalog.js';

export interface RecipeIngredientSpec {
  /** 所需物品类型（BASE_ITEM_TYPES 中已登记） */
  type: string;
  /** 所需数量（正整数） */
  qty: number;
  /** 可选：要求已写满至少 N 条扉页批注的具名实例（如 notebook -> indie_zine） */
  minFlyleaf?: number;
}

export interface RecipeOutputSpec {
  /** 产出物品类型 */
  type: string;
  /** 产出数量 */
  qty: number;
  /** true 时生成独立具名实例（instance=1，带制作者署名与作品元数据）；false 为普通可堆叠物品 */
  instance: boolean;
}

export interface RecipeDef {
  id: string;
  name: string;
  /** 类别：kitchen（可进家里小厨房）、workshop（街区工坊）、pottery（陶艺工坊） */
  category: 'kitchen' | 'workshop' | 'pottery';
  /** 制作耗时（分钟，复用 V2.3 持久活动定时结算） */
  minutes: number;
  /** 所需材料（启动制作时即扣减，记 item_events.fate='crafted'，中途中断不退材料） */
  ingredients: readonly RecipeIngredientSpec[];
  /** 制作完成产出 */
  output: RecipeOutputSpec;
  /** 单件成品参考原价（空币；用于跨居民流转折算与寄售价带计算） */
  unitRefPriceYen: number;
  /** 简短说明（用于 world_query 与视图摘要） */
  blurb: string;
  /** 完成时单人结果文案 */
  resultText: string;
  /** 同场有人一起做时的结伴补句 */
  togetherText: string;
}

/** 家里小厨房支持的料理与手冲配方编号（挂载到所有私有住处的 workbench 能力）。 */
export const HOME_KITCHEN_RECIPE_IDS: readonly string[] = [
  'recipe:homemade_bento',
  'recipe:hand_drip_coffee',
];

export const RECIPES_CATALOG: readonly RecipeDef[] = [
  {
    id: 'recipe:drip_bag_pack',
    name: '研磨挂耳咖啡包',
    category: 'workshop',
    minutes: 20,
    ingredients: [
      { type: 'coffee_beans', qty: 1 },
      { type: 'drip_filter', qty: 1 },
    ],
    output: { type: 'drip_bag_pack', qty: 2, instance: false },
    unitRefPriceYen: 880,
    blurb: '把咖啡豆现磨装袋封口，制成两盒挂耳咖啡包，可自冲、赠友或交委托单。',
    resultText: '细细称豆研磨并封好两盒挂耳咖啡包，袋口还留着烘烤香气。',
    togetherText: '旁边正好也有人在台前称豆装袋，顺口交流了几句磨度。',
  },
  {
    id: 'recipe:seasonal_pastry_box',
    name: '烘焙时令果酱点心盒',
    category: 'workshop',
    minutes: 30,
    ingredients: [
      { type: 'flour', qty: 1 },
      { type: 'butter', qty: 1 },
      { type: 'egg', qty: 6 },
      { type: 'seasonal_fruit_jam', qty: 1 },
    ],
    output: { type: 'seasonal_pastry_box', qty: 2, instance: false },
    unitRefPriceYen: 1120,
    blurb: '以面粉、黄油、鸡蛋与时令果酱烘出两盒手作茶点，香气饱满。',
    resultText: '烤箱叮的一声，两盒金黄酥香的时令果酱点心盒刚晾凉装好。',
    togetherText: '同在烘焙台旁照看炉温的伙伴帮忙递了油纸盒。',
  },
  {
    id: 'recipe:handpainted_postcards',
    name: '手绘街区明信片套组',
    category: 'workshop',
    minutes: 25,
    ingredients: [
      { type: 'postcard', qty: 3 },
      { type: 'fountain_ink_vial', qty: 1 },
    ],
    output: { type: 'handpainted_postcard_set', qty: 1, instance: true },
    unitRefPriceYen: 1580,
    blurb: '用分装彩墨在三张明信片上绘制街景套组，产出带作者署名的具名作品。',
    resultText: '墨色干透后收拢成套，一套署名的手绘街区明信片套组完成了。',
    togetherText: '同桌试色的朋友也凑近看了看刚晕开的彩墨色卡。',
  },
  {
    id: 'recipe:homemade_bento',
    name: '制作手作行乐便当',
    category: 'kitchen',
    minutes: 20,
    ingredients: [
      { type: 'rice', qty: 1 },
      { type: 'egg', qty: 6 },
    ],
    output: { type: 'homemade_bento', qty: 2, instance: false },
    unitRefPriceYen: 720,
    blurb: '蒸好米饭配厚烧玉子装盒，制成两份手作行乐便当，可食用、送人或交单。',
    resultText: '热腾腾的米饭和厚烧玉子码进盒里，两份手作行乐便当已经装妥。',
    togetherText: '灶台边有人搭手摆盒，锅气里聊了几句家常。',
  },
  {
    id: 'recipe:indie_zine',
    name: '编印独立观察小刊',
    category: 'workshop',
    minutes: 30,
    ingredients: [{ type: 'notebook', qty: 1, minFlyleaf: 3 }],
    output: { type: 'indie_zine', qty: 2, instance: true },
    unitRefPriceYen: 1350,
    blurb: '把写满至少 3 条扉页批注的笔记本排版装订，印出两册同刊署名的独立观察小刊。',
    resultText: '裁纸、折页、骑马钉装订完毕，两册带着原笔记摘录的独立观察小刊新鲜出炉。',
    togetherText: '书桌对面也有人在校样裁边，彼此交换着看了一眼目录页。',
  },
  {
    id: 'recipe:hand_drip_coffee',
    name: '现冲手冲咖啡',
    category: 'kitchen',
    minutes: 15,
    ingredients: [
      { type: 'coffee_beans', qty: 1 },
      { type: 'drip_filter', qty: 1 },
    ],
    output: { type: 'hand_drip_coffee', qty: 2, instance: false },
    unitRefPriceYen: 600,
    blurb: '手冲两杯热腾腾的现煮咖啡（现冲热饮不可存柜，适合自饮或当面请朋友）。',
    resultText: '闷蒸起泡、缓流注水，两杯香气清透的手冲咖啡刚刚倒好。',
    togetherText: '热气顺着杯沿散开，同场的人闻着豆香也多聊了几句。',
  },
  {
    id: 'recipe:ceramic_tea_cup',
    name: '施釉烧制陶茶杯',
    category: 'pottery',
    minutes: 25,
    ingredients: [
      { type: 'clay_bisque_cup', qty: 1 },
      { type: 'glaze_pigment', qty: 1 },
    ],
    output: { type: 'ceramic_tea_cup', qty: 1, instance: true },
    unitRefPriceYen: 1180,
    blurb: '给素坯茶杯细细施釉并入小窑快烧，制成一件具名手作釉陶茶杯。',
    resultText: '窑温退下后取出茶杯，釉面温润泛着微光，底足刻着你的落款。',
    togetherText: '工坊长桌旁另一位施釉的常客赞了一句这次的釉色火候。',
  },
  {
    id: 'recipe:ceramic_vase',
    name: '施釉烧制陶花器',
    category: 'pottery',
    minutes: 30,
    ingredients: [
      { type: 'clay_bisque_vase', qty: 1 },
      { type: 'glaze_pigment', qty: 1 },
    ],
    output: { type: 'ceramic_vase', qty: 1, instance: true },
    unitRefPriceYen: 1560,
    blurb: '给素坯花器调釉烧成，制成一件适合摆陈设或寄售的具名手作釉陶花器。',
    resultText: '花器出窑时带着淡淡窑变纹理，收口利落，正好能插一枝季节花材。',
    togetherText: '工坊里一起看窑的同伴帮忙拿了隔热垫。',
  },
  {
    id: 'recipe:indigo_handkerchief',
    name: '扎染靛蓝手帕',
    category: 'workshop',
    minutes: 25,
    ingredients: [
      { type: 'undyed_cotton', qty: 1 },
      { type: 'indigo_dye', qty: 1 },
    ],
    output: { type: 'indigo_handkerchief', qty: 1, instance: true },
    unitRefPriceYen: 1120,
    blurb: '把素棉布扎成小束，浸染后拆线晾干，做成一方署名的蓝染手帕。',
    resultText: '拆开棉线，靛蓝里露出一圈圈白花，像雨点落在运河上。',
    togetherText: '邻座把手帕挨着你的挂上竹竿，比较起两块布上的花纹。',
  },
  {
    id: 'recipe:lacquer_tray',
    name: '描绘漆器小托盘',
    category: 'workshop',
    minutes: 30,
    ingredients: [
      { type: 'wooden_tray_blank', qty: 1 },
      { type: 'lacquer_paint', qty: 1 },
    ],
    output: { type: 'lacquer_tray', qty: 1, instance: true },
    unitRefPriceYen: 1580,
    blurb: '在上好底漆的木胎上用朱漆描出水纹，制成一件署名的漆器小托盘。',
    resultText: '沿着盘缘收住最后一道朱线，在盘底落了款。',
    togetherText: '同桌的伙伴帮忙转了转托盘，迎着窗光看水纹是否首尾相接。',
  },
];

const RECIPE_BY_ID = new Map<string, RecipeDef>(RECIPES_CATALOG.map((r) => [r.id, r]));

/** 成品参考原价映射（供 transfer-guard 估值与寄售价带使用，仅覆盖商店不直接售卖的制作成品）。 */
export const CRAFTED_ITEM_REF_PRICES: Readonly<Record<string, number>> = Object.fromEntries(
  RECIPES_CATALOG.map((r) => [r.output.type, r.unitRefPriceYen]),
);

export function findRecipeDef(recipeId: string): RecipeDef | undefined {
  return RECIPE_BY_ID.get(recipeId);
}

/** 查询地点通过 { kind: 'workbench', recipes } 声明的制作配方定义列表。 */
export function recipesAtPlace(p: Place | undefined): RecipeDef[] {
  if (!p) return [];
  const cap = p.capabilities.find(
    (c): c is Extract<Place['capabilities'][number], { kind: 'workbench' }> => c.kind === 'workbench',
  );
  if (!cap) return [];
  const out: RecipeDef[] = [];
  for (const rid of cap.recipes) {
    const def = RECIPE_BY_ID.get(rid);
    if (def) out.push(def);
  }
  return out;
}

// ───────────────────────── 每日收购委托板确定性种子生成 ─────────────────────────

export interface CommissionOrderSpec {
  orderCode: string;
  businessDate: string;
  placeId: string;
  title: string;
  itemType: string;
  qty: number;
  rewardYen: number;
  maxPerResident: number;
  featured: boolean;
}

interface CommissionTemplate {
  slotKey: string;
  title: string;
  itemType: string;
  qty: number;
  baseRewardYen: number;
  featuredBonusYen: number;
  maxPerResident: number;
}

/** 委托板基础收购池（对照 M2 §3.2 1–5 线与陶艺工坊 2 线）。 */
const COMMISSION_TEMPLATES: readonly CommissionTemplate[] = [
  {
    slotKey: 'drip',
    title: '展厅手冲挂耳咖啡包收购',
    itemType: 'drip_bag_pack',
    qty: 2,
    baseRewardYen: 1760,
    featuredBonusYen: 80,
    maxPerResident: 1,
  },
  {
    slotKey: 'pastry',
    title: '茶歇时令果酱点心盒收购',
    itemType: 'seasonal_pastry_box',
    qty: 2,
    baseRewardYen: 2240,
    featuredBonusYen: 100,
    maxPerResident: 1,
  },
  {
    slotKey: 'postcards',
    title: '画廊角手绘明信片套组征集',
    itemType: 'handpainted_postcard_set',
    qty: 1,
    baseRewardYen: 1580,
    featuredBonusYen: 80,
    maxPerResident: 1,
  },
  {
    slotKey: 'bento',
    title: '布展午间手作便当预订',
    itemType: 'homemade_bento',
    qty: 2,
    baseRewardYen: 1440,
    featuredBonusYen: 60,
    maxPerResident: 1,
  },
  {
    slotKey: 'zine',
    title: '独立观察小刊专架征集',
    itemType: 'indie_zine',
    qty: 1,
    baseRewardYen: 1350,
    featuredBonusYen: 70,
    maxPerResident: 1,
  },
  {
    slotKey: 'teacup',
    title: '手作釉陶茶杯陈列收购',
    itemType: 'ceramic_tea_cup',
    qty: 1,
    baseRewardYen: 1240,
    featuredBonusYen: 60,
    maxPerResident: 1,
  },
  {
    slotKey: 'vase',
    title: '展台手作釉陶花器收购',
    itemType: 'ceramic_vase',
    qty: 1,
    baseRewardYen: 1620,
    featuredBonusYen: 80,
    maxPerResident: 1,
  },
];

function deterministicHashInt(seed: string): number {
  const buf = createHash('sha256').update(seed).digest();
  return buf.readUInt32BE(0);
}

/**
 * 按业务日（YYYY-MM-DD，JST 04:00 切日）与地点 ID 确定性生成当日收购委托单列表。
 *  - 同日同地结果完全稳定（重启/跨进程一致）；
 *  - 不同日期会确定性轮换顺序、编号与 2 条当日加价主推单（featured），同时覆盖全部可交付制作线，确保单人闭环永不卡死。
 */
export function dailyCommissionsForDate(businessDate: string, placeId: string): CommissionOrderSpec[] {
  const dateCompact = businessDate.replace(/-/g, '');
  const ranked = COMMISSION_TEMPLATES.map((tpl) => ({
    tpl,
    score: deterministicHashInt(`commission:${businessDate}:${placeId}:${tpl.slotKey}`),
  })).sort((a, b) => (a.score !== b.score ? a.score - b.score : a.tpl.slotKey.localeCompare(b.tpl.slotKey)));

  return ranked.map(({ tpl }, idx) => {
    const featured = idx < 2;
    return {
      orderCode: `com_${dateCompact}_${tpl.slotKey}`,
      businessDate,
      placeId,
      title: featured ? `${tpl.title}（今日加价）` : tpl.title,
      itemType: tpl.itemType,
      qty: tpl.qty,
      rewardYen: tpl.baseRewardYen + (featured ? tpl.featuredBonusYen : 0),
      maxPerResident: tpl.maxPerResident,
      featured,
    };
  });
}

/** 启动目录自检：校验全部制作配方、原料/成品类型及地点 workbench 声明一致。 */
export function validateRecipesCatalog(
  places: readonly Place[],
  hasItemType: (type: string) => boolean,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const mounted = new Set<string>();

  for (const r of RECIPES_CATALOG) {
    if (seen.has(r.id)) problems.push(`重复的制作配方编号：${r.id}`);
    seen.add(r.id);
    if (!r.name.trim()) problems.push(`制作配方 ${r.id} 缺少名称`);
    if (!Number.isInteger(r.minutes) || r.minutes < 5 || r.minutes > 120) {
      problems.push(`制作配方 ${r.id} 的时长不对：${String(r.minutes)}`);
    }
    if (!Number.isInteger(r.unitRefPriceYen) || r.unitRefPriceYen <= 0) {
      problems.push(`制作配方 ${r.id} 的参考原价必须是正整数空币`);
    }
    if (r.ingredients.length === 0) {
      problems.push(`制作配方 ${r.id} 的材料清单不能为空`);
    }
    for (const ing of r.ingredients) {
      if (!hasItemType(ing.type)) problems.push(`制作配方 ${r.id} 的材料类型 ${ing.type} 不存在`);
      if (!Number.isInteger(ing.qty) || ing.qty <= 0) {
        problems.push(`制作配方 ${r.id} 的材料 ${ing.type} 数量必须是正整数`);
      }
      if (ing.minFlyleaf !== undefined && (!Number.isInteger(ing.minFlyleaf) || ing.minFlyleaf < 1)) {
        problems.push(`制作配方 ${r.id} 的批注条数下限不对`);
      }
    }
    if (!hasItemType(r.output.type)) problems.push(`制作配方 ${r.id} 的产出类型 ${r.output.type} 不存在`);
    if (!Number.isInteger(r.output.qty) || r.output.qty <= 0) {
      problems.push(`制作配方 ${r.id} 的产出数量必须是正整数`);
    }
  }

  for (const rid of HOME_KITCHEN_RECIPE_IDS) {
    if (!RECIPE_BY_ID.has(rid)) problems.push(`家里小厨房引用了不存在的配方 ${rid}`);
  }

  for (const p of places) {
    const cap = p.capabilities.find(
      (c): c is Extract<Place['capabilities'][number], { kind: 'workbench' }> => c.kind === 'workbench',
    );
    if (!cap) continue;
    if (cap.recipes.length === 0) {
      problems.push(`地点 ${p.id} 声明了 workbench 能力但配方列表为空`);
      continue;
    }
    const localSeen = new Set<string>();
    for (const rid of cap.recipes) {
      if (localSeen.has(rid)) problems.push(`地点 ${p.id} 的 workbench 重复挂接配方 ${rid}`);
      localSeen.add(rid);
      if (!RECIPE_BY_ID.has(rid)) {
        problems.push(`地点 ${p.id} 的 workbench 挂接了不存在的配方 ${rid}`);
      } else {
        mounted.add(rid);
      }
    }
  }

  for (const r of RECIPES_CATALOG) {
    if (!mounted.has(r.id)) problems.push(`制作配方 ${r.id} 未挂接到任何地点的 workbench 能力`);
  }

  for (const tpl of COMMISSION_TEMPLATES) {
    if (!hasItemType(tpl.itemType)) problems.push(`委托板收购模板 ${tpl.slotKey} 的物品类型 ${tpl.itemType} 不存在`);
    if (!Number.isInteger(tpl.qty) || tpl.qty <= 0) problems.push(`委托板收购模板 ${tpl.slotKey} 数量不对`);
    if (!Number.isInteger(tpl.baseRewardYen) || tpl.baseRewardYen <= 0) {
      problems.push(`委托板收购模板 ${tpl.slotKey} 报酬不对`);
    }
  }

  return problems;
}
