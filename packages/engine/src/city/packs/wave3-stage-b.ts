/** Wave 3 Stage B：沿用 Stage A 的站厅、街区与线路，只添站前支路和三处观光点的活动。 */
import type { CapabilityKind, Place } from '../catalog.js';
import { PACK_BASE_ACTIONS } from './types.js';

export const WAVE3_STAGE_B_ALLOWED_CAPABILITIES: ReadonlyMap<string, readonly CapabilityKind[]> = new Map([
  ['shinonome:crystal-exchange', ['workplace', 'commission_board', 'activities']],
  ['shinonome:sky-conbini', ['shop']],
  ['sumizomecho:grand-theater', ['activities']],
  ['sumizomecho:dye-workshop', ['shop', 'workbench', 'consignment', 'trace_spot']],
  ['sumizomecho:bokkodo', ['shop', 'book_corner', 'activities']],
  ['sumizomecho:kohakutei', ['shop', 'activities', 'book_corner']],
]);

/** 只在有准入的作用域生成增补后的副本，Stage A 原始声明仍按观光白名单校验。 */
export const WAVE3_STAGE_B_LANDMARK_ACTIVITIES: ReadonlyMap<string, readonly string[]> = new Map([
  ['shinonome:twin-towers-observatory', ['observatory:skyline']],
  ['shinonome:mirror-plaza', ['mirror-plaza:clouds']],
  ['sumizomecho:canal-pier', ['canal-pier:boats']],
]);

const shinonome = {
  area: 'shinonome', neighborhood: 'shinonome:center', station: 'st:shinonome', attachedTo: ['shinonome:station'],
} as const;
const sumizomecho = {
  area: 'sumizomecho', neighborhood: 'sumizomecho:honmachi', station: 'st:sumizomecho', attachedTo: ['sumizomecho:station'],
} as const;
const indoor = {
  wave3StageB: true, indoor: true, rain: 'none', source: 'fictional', fictional: true,
} as const;

export const WAVE3_STAGE_B_PLACES: readonly Place[] = [
  {
    ...shinonome, ...indoor,
    id: 'shinonome:crystal-exchange',
    name: '晶体交易所',
    type: 'gallery',
    hours: { open: '09:00', close: '19:00' },
    capacity: 60,
    walkMinutes: 4,
    goods: [],
    capabilities: [
      { kind: 'workplace', jobs: ['shinonome:exchange-desk'] },
      { kind: 'commission_board' },
      { kind: 'activities', ids: ['exchange:samples'] },
    ],
    actions: [...PACK_BASE_ACTIONS],
    blurb: '玻璃连桥穿过交易所中庭。来往商户在长桌前交接样品，接待台旁的软木板上钉着今日收购单。',
  },
  {
    ...shinonome, ...indoor,
    id: 'shinonome:sky-conbini',
    name: '东云站口便利店',
    type: 'shop',
    hours: null,
    capacity: 24,
    walkMinutes: 2,
    goods: [
      { sku: 'onigiri', type: 'onigiri', name: '海苔饭团', priceYen: 160 },
      { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
    ],
    capabilities: [{ kind: 'shop' }],
    actions: [...PACK_BASE_ACTIONS, 'buy'],
    blurb: '站口蓝白雨棚下的小店通宵亮着灯，冷柜里一排瓶装茶，窗边留了几张赶车前吃饭团的高脚凳。',
  },
  {
    ...sumizomecho, ...indoor,
    id: 'sumizomecho:grand-theater',
    name: '晴空大剧院',
    type: 'theatre',
    hours: { open: '10:00', close: '22:00' },
    capacity: 120,
    walkMinutes: 6,
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['theater:rehearsal'] }],
    actions: [...PACK_BASE_ACTIONS],
    blurb: '沿运河南岸走到红砖拱廊，推门便是大剧院。排练厅后排留着旁听席，木墙把弦乐声送到最后一排。',
  },
  {
    ...sumizomecho, ...indoor,
    id: 'sumizomecho:dye-workshop',
    name: '古运河染坊长屋与百工市集',
    type: 'shop',
    hours: { open: '09:00', close: '18:00' },
    capacity: 36,
    walkMinutes: 5,
    goods: [
      { sku: 'undyed_cotton', type: 'undyed_cotton', name: '素棉布', priceYen: 380, craftOnly: true },
      { sku: 'indigo_dye', type: 'indigo_dye', name: '靛蓝染料包', priceYen: 260, craftOnly: true },
      { sku: 'wooden_tray_blank', type: 'wooden_tray_blank', name: '托盘木胎', priceYen: 660, craftOnly: true },
      { sku: 'lacquer_paint', type: 'lacquer_paint', name: '朱漆包', priceYen: 300, craftOnly: true },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'workbench', recipes: ['recipe:indigo_handkerchief', 'recipe:lacquer_tray'] },
      {
        kind: 'consignment',
        types: [
          'ceramic_tea_cup', 'ceramic_vase', 'handpainted_postcard_set', 'indie_zine', 'vinyl_coaster_set',
          'indigo_handkerchief', 'lacquer_tray',
        ],
        feePct: 10,
      },
      { kind: 'trace_spot', label: '百工市集手记' },
    ],
    actions: [...PACK_BASE_ACTIONS, 'buy'],
    blurb: '长屋檐下晾着深浅不一的蓝布，穿过布帘就是百工市集。临河的木架代售手作，旁边摊着一本市集手记。',
  },
  {
    ...sumizomecho, ...indoor,
    id: 'sumizomecho:bokkodo',
    name: '古书店「墨香堂」',
    type: 'shop',
    hours: { open: '10:00', close: '20:00' },
    capacity: 20,
    walkMinutes: 4,
    goods: [
      { sku: 'paperback', type: 'paperback', name: '旧版文库本', priceYen: 800 },
      { sku: 'letter_paper', type: 'letter_paper', name: '水纹信纸', priceYen: 180 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'book_corner', mode: 'shelf' },
      { kind: 'activities', ids: ['bokkodo:old-books'] },
    ],
    actions: [...PACK_BASE_ACTIONS, 'buy', 'drift_book', 'take_book'],
    blurb: '运河北岸书肆街的老铺，柜台上压着几册待装订的旧书。楼梯下的二手架收书也卖书，扉页上常留着前人的笔迹。',
  },
  {
    ...sumizomecho, ...indoor,
    id: 'sumizomecho:kohakutei',
    name: '喫茶「琥珀亭」',
    type: 'cafe',
    hours: { open: '09:00', close: '23:00' },
    capacity: 22,
    walkMinutes: 5,
    goods: [
      { sku: 'coffee', type: 'coffee', name: '琥珀深焙咖啡', priceYen: 480 },
      { sku: 'black_tea', type: 'black_tea', name: '壶泡红茶', priceYen: 420 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'activities', ids: ['kohakutei:paper-boat'] },
      { kind: 'book_corner', mode: 'drift' },
    ],
    actions: [...PACK_BASE_ACTIONS, 'buy', 'drift_book', 'take_book'],
    blurb: '北岸喫茶店的彩窗映着水光，黄铜壶在吧台后轻响。纸舟书角里可以交换漂流书，也可以坐下来折一只小船。',
  },
];

export const WAVE3_STAGE_B_PLACE_IDS: ReadonlySet<string> = new Set(WAVE3_STAGE_B_PLACES.map((p) => p.id));
