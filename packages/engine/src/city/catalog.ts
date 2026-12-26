import { HOME_ACTIVITY_IDS, validateActivitiesCatalog } from './activity-catalog.js';
import { APPAREL_SHOP_PLACES, apparelWindowForPlace, shopApparelBySku } from './apparel-catalog.js';
import { validateJobsCatalog } from './job-catalog.js';
import { validatePlaceAtmospheres } from './place-atmosphere.js';
import { CRAFTED_ITEM_REF_PRICES, HOME_KITCHEN_RECIPE_IDS, validateRecipesCatalog } from './recipe-catalog.js';
import {
  ALL_CONTENT_PACKS,
  CATALOGED_WARD_PACKS,
  CORE_CATALOGED_SUB_STATIONS,
  DIST_ID_RE,
  EDGE_ID_RE,
  MOUNTED_CONTENT_PACKS,
  PACK_ID_RE,
  STATION_ID_RE,
  TRANSIT_LINES,
  WARD_ID_RE,
  WAVE3_STAGE_A_ALLOWED_CAPABILITIES,
  WAVE3_STAGE_A_AREA_IDS,
  WAVE3_STAGE_A_EDGE_IDS,
  WAVE3_STAGE_A_NEIGHBORHOODS,
  WAVE3_STAGE_A_OVERLAYS,
  WAVE3_STAGE_A_PLACES,
  WAVE3_STAGE_A_PLACE_IDS,
  WAVE3_STAGE_A_STAMP_IDS,
  WAVE3_STAGE_A_STATION_IDS,
  WAVE3_STAGE_B_ALLOWED_CAPABILITIES,
  WAVE3_STAGE_B_LANDMARK_ACTIVITIES,
  WAVE3_STAGE_B_PLACES,
  WAVE3_STAGE_B_PLACE_IDS,
  transportKindToTransitMode,
  validateContentPack,
  wave3StageAEvacuationPlace,
  type AreaClimateSpec,
  type CityContentPack,
  type DistrictSpec,
  type LegMode,
  type MapCenterKm,
  type OpennessLevel,
  type PackPrototypeSpec,
  type StationStampEmblem,
  type StationStampSpec,
  type TransitLineSpec,
  type TransitMode,
  type TransportKind,
  type WardSpec,
  type Wave3StageADistrictOverlay,
} from './packs/index.js';
/**
 * 晴空都城市世界的目录：片区、车站、线路、街区、地点、商品、来源。
 *
 * 架空都市拓扑与线路骨架 + 明确标注为模拟的耗时和票价。店铺都是虚构的（source: fictional）；
 * 公园、广场、河岸与露台为都市公共空间原型，天气取现实气象代表点坐标。
 *
 * 发布之后不原地改：动了地点、线路、耗时、票价或商品价格就换 CITY_CATALOG_VERSION（票价规则另有 FARE_RULE_VERSION）。
 * 这个模块是纯数据和纯函数：不读数据库、不取时间、不用随机数。
 *
 * 内部 ID 稳定（<片区>:<名字>）。小屋门口是不公开的节点：不进任何公开视图、地图或外部 bot 的视图，
 * 以后小屋做成城里的一栋建筑时，这个 ID 就是它的入口（规格 8.1）。
 */

export const CITY_WORLD_ID = 'city';
export const CITY_WORLD_NAME = '晴空都';
export const CITY_CATALOG_VERSION = 'toto-p3.13';
export const CITY_TEXT_VERSION = 'toto-text-1.1';
export const FARE_RULE_VERSION = 'sim-2026-11';

export const BOOK_SHELF_BUYBACK_YEN = 300;
export const BOOK_SHELF_RESALE_YEN = 350;
export const MAX_FLYLEAF_ENTRIES = 5;
export const MAX_FLYLEAF_NOTE_CHARS = 50;

/** 小屋门口：交接点（规格 3.1）。不公开。 */
export const HOUSE_ENTRANCE = 'hiyorizaka:ai-house:entrance';
/** 栖光馆门前：日和坂坂上与小屋相邻的门前节点，受子开关 city.housing.houseDoor.enabled 控制（默认关）。 */
export const HOUSE_DOOR = 'hiyorizaka:seikokan-door';
/** 日和坂站：一日游与过夜进出城的车站交接点。 */
export const HOUSE_STATION = 'hiyorizaka:station';
/** Wave 1 第一块扩展地点：云港飞艇栈桥（合并南侧音乐翼，受独立开关 city.wave1.skyportPier.enabled 控制，默认关）。 */
export const SKYPORT_PIER = 'kumominato:skyport-pier';
/** Wave 1 第二块扩展地点：日和坂西延陶艺工坊（随 V2.5 制作/寄售开关启用，默认关）。 */
export const POTTERY_QUARTER = 'hiyorizaka:pottery-quarter';
/** Wave 1 第三块扩展地点：棱光坊画廊副馆（随 V2.5 制作/寄售开关启用，默认关）。 */
export const RYOKOBOU_GALLERY = 'ryokogai:ryokobou-gallery';
/** Wave 1 第四块扩展地点：棱光街东侧花房与爵士黑胶行（随 V2.5 打工开关 city.jobs.enabled 启用，默认关）。 */
export const EAST_FLOWER_JAZZ = 'ryokogai:east-flower-jazz';
/** Wave 1 第二批：日和坂两条支路，共用开关，须持久活动生效。 */
export const NORTH_BOATHOUSE = 'hiyorizaka:north-boathouse';
export const EAST_TEAHOUSE = 'hiyorizaka:east-teahouse';

export type {
  AreaClimateSpec,
  CityContentPack,
  DistrictSpec,
  LegMode,
  MapCenterKm,
  OpennessLevel,
  PackPrototypeSpec,
  StationStampEmblem,
  StationStampSpec,
  TransitLineSpec,
  TransitMode,
  TransportKind,
  WardSpec,
  Wave3StageADistrictOverlay,
};
export {
  ALL_CONTENT_PACKS,
  CATALOGED_WARD_PACKS,
  CORE_CATALOGED_SUB_STATIONS,
  MOUNTED_CONTENT_PACKS,
  TRANSIT_LINES,
  WAVE3_STAGE_A_ALLOWED_CAPABILITIES,
  WAVE3_STAGE_A_AREA_IDS,
  WAVE3_STAGE_A_EDGE_IDS,
  WAVE3_STAGE_A_NEIGHBORHOODS,
  WAVE3_STAGE_A_OVERLAYS,
  WAVE3_STAGE_A_PLACES,
  WAVE3_STAGE_A_PLACE_IDS,
  WAVE3_STAGE_A_STAMP_IDS,
  WAVE3_STAGE_A_STATION_IDS,
  WAVE3_STAGE_B_ALLOWED_CAPABILITIES,
  WAVE3_STAGE_B_LANDMARK_ACTIVITIES,
  WAVE3_STAGE_B_PLACES,
  WAVE3_STAGE_B_PLACE_IDS,
  transportKindToTransitMode,
  wave3StageAEvacuationPlace,
};

export interface SourceReference {
  id: string;
  kind: 'operator' | 'public_space' | 'open_data' | 'fictional' | 'simulated';
  title: string;
  note: string;
  url?: string;
  /** 取值或核对的日期（YYYY-MM-DD） */
  retrieved?: string;
  /** 许可或使用条件（真实数据才有） */
  license?: string;
  sourcebook?: readonly string[];
}

const BASE_SOURCES: readonly SourceReference[] = [
  {
    id: 'prototype-network',
    kind: 'operator',
    title: '晴空都铁道干线骨架（北环快线、晴环线）',
    note: '日和坂、棱光街、云港三站之间的干线直达连接采用现实大都市铁道拓扑原型映射，仅刻画站间连通关系，不依赖外部实时时刻表。',
    retrieved: '2026-11-17',
    sourcebook: ['T01', 'T04'],
  },
  {
    id: 'sim-fares',
    kind: 'simulated',
    title: '模拟票价（按晴空都铁道干线营业里程分段运价档）',
    note: '按干线营业里程不足 1 km 进位模拟计价：4–6 km 档 200 空币，11–15 km 档 260 空币。日和坂—棱光街 5.5 km、棱光街—云港 4.8 km 计入 4–6 km 档（200 空币），日和坂—云港 10.3 km 进位按 11 km 计入 11–15 km 档（260 空币）。不设 IC 运价、换乘优惠或浮动调价，标注为 simulated。',
    retrieved: '2026-11-17',
    sourcebook: ['T04'],
  },
  {
    id: 'sim-times',
    kind: 'simulated',
    title: '模拟耗时',
    note: '乘车耗时参考白天时段的大致行驶时间，再加几分钟候车；步行耗时是估计。不是真实时刻表，标注为 simulated。',
    retrieved: '2026-11-17',
  },
  {
    id: 'sim-hours',
    kind: 'simulated',
    title: '模拟铁道首末班运营时间窗',
    note: '统一采用纯确定性的模拟首末班运营时间窗（首班 05:00、末班 00:20 晴空都时间 UTC+9），按每段铁道的计划上车时刻（board_at_ms）判定是否在运营窗内（如 04:56 先步行到站、05:00 准点上车获准通行；00:19 出发但 00:23 才到站上车前置拦截），不依赖有许可期限的 ODPT 实时时刻表，标注为 simulated。',
    retrieved: '2026-11-18',
  },
  {
    id: 'prototype-spaces',
    kind: 'public_space',
    title: '都市公共空间原型',
    note: '日和坂站东口站前广场、浮光川河岸、南棱光公园、云港南口露台步道等都市公共空间原型；空间内发生的事件与互动均为架空模拟。',
    retrieved: '2026-11-17',
  },
  { id: 'fictional', kind: 'fictional', title: '虚构店铺', note: '店名、商品、价格、营业时间都是虚构的，不对应任何真实商家。' },
  {
    id: 'open-meteo',
    kind: 'open_data',
    title: 'Open-Meteo 天气数据',
    note: '当前和逐小时天气来自 Open-Meteo 的预报模型，不是街区实测。晴空都统一按各片区代表坐标抓取（每 30 分钟一次请求），全城各片区共用同一份天气快照。抓不到时先沿用最近一次快照，超过 3 小时退回合成天气并标注。',
    url: 'https://open-meteo.com/',
    license: '数据 CC BY 4.0；免费托管的接口只限非商业用途（每天少于 10,000 次调用），带订阅或广告的服务要用付费接口',
    sourcebook: ['L02'],
  },
];

function mergeUniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const it of items) {
    const k = keyOf(it);
    if (!seen.has(k)) seen.set(k, it);
  }
  return [...seen.values()];
}

export const SOURCES: readonly SourceReference[] = mergeUniqueBy(
  [...BASE_SOURCES, ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.sources)],
  (s) => s.id,
);

/** 含 cataloged 骨架包来源在内的完整来源清单（供 validateCatalog 与开开关后的公开目录复用）。 */
export const ALL_SOURCES: readonly SourceReference[] = mergeUniqueBy(
  [...BASE_SOURCES, ...ALL_CONTENT_PACKS.flatMap((p) => p.sources)],
  (s) => s.id,
);

/** 片区短 slug 格式规范（AD-6 / C-03：仅允许小写字母、数字与连字符，零下划线、零冒号）。 */
export const AREA_ID_RE = /^[a-z0-9-]+$/;

/** AD-6 目录开放化：片区 ID 由目录动态派生，不再写死为三片区字面量联合。 */
export type AreaId = string;

export function isValidAreaId(id: string): boolean {
  return AREA_ID_RE.test(id);
}

export interface Area {
  id: AreaId;
  name: string;
  ward?: string;
  blurb: string;
  /** 取天气用的代表点 */
  weatherPoint: { lat: number; lon: number };
  /** 四层地理标准字段（CONTENT-PACK-SPEC） */
  districtId?: string;
  wardId?: string;
  /** 总规划 12 区对照 ward_id（如 shinonome_cbd、aoiumi_bayfront） */
  masterplanWardId?: string;
  openness?: OpennessLevel;
  hubStationId?: string;
  /** 微气候元数据（C-05，供 weather.ts 按目录读取） */
  climate?: AreaClimateSpec;
  /** 2D 地图归一化中心坐标（km，原点棱光街 (0, 0)） */
  mapCenterKm?: MapCenterKm;
  /** 站标短码（如 HY / RG / KM / SN） */
  stationCode?: string;
  /** 是否允许作为外部 bot 默认进城入口（仅 livable 片区生效） */
  externalEntry?: boolean;
  /** 外部入口排序权重（越小越靠前） */
  entryOrder?: number;
}

export const WARDS: readonly WardSpec[] = mergeUniqueBy(
  MOUNTED_CONTENT_PACKS.flatMap((p) => (p.ward ? [p.ward] : [])),
  (w) => w.id,
);

export const ALL_WARDS: readonly WardSpec[] = mergeUniqueBy(
  ALL_CONTENT_PACKS.flatMap((p) => (p.ward ? [p.ward] : [])),
  (w) => w.id,
);

function packToArea(p: CityContentPack): Area {
  return {
    id: p.district.areaId,
    name: p.district.name,
    ...(p.district.ward ? { ward: p.district.ward } : {}),
    blurb: p.district.blurb,
    weatherPoint: p.district.weatherPoint,
    districtId: p.district.id,
    ...(p.district.wardId ? { wardId: p.district.wardId } : {}),
    ...(p.district.masterplanWardId ? { masterplanWardId: p.district.masterplanWardId } : {}),
    openness: p.district.openness,
    hubStationId: p.district.hubStationId,
    ...(p.district.climate ? { climate: p.district.climate } : {}),
    ...(p.district.mapCenterKm ? { mapCenterKm: p.district.mapCenterKm } : {}),
    ...(p.district.stationCode ? { stationCode: p.district.stationCode } : {}),
    ...(p.district.externalEntry !== undefined ? { externalEntry: p.district.externalEntry } : {}),
    ...(p.district.entryOrder !== undefined ? { entryOrder: p.district.entryOrder } : {}),
  };
}

const BASE_AREAS: readonly Area[] = [
  {
    id: 'hiyorizaka',
    name: '日和坂',
    blurb: '靠北的坡道住宅区：坡两边是住家、小店和澡堂，站前热闹，往北走到浮光川就开阔了。',
    weatherPoint: { lat: 35.7776, lon: 139.7209 },
    districtId: 'dist:hiyorizaka',
    masterplanWardId: 'hiyorizaka',
    openness: 'livable',
    hubStationId: 'st:hiyorizaka',
    climate: { tempOffsetC: -0.5, morningFogShare: 0.11, windProfile: 'hill' },
    mapCenterKm: { x: -0.4, y: 2.6 },
    stationCode: 'HY',
    externalEntry: false,
  },
  {
    id: 'ryokogai',
    name: '棱光街',
    blurb: '商场外墙会随天色变色，逛街的人最多；大车站、书店和喫茶店，巷子里还有一小片草坪。',
    weatherPoint: { lat: 35.7295, lon: 139.7109 },
    districtId: 'dist:ryokogai',
    masterplanWardId: 'ryokogai',
    openness: 'livable',
    hubStationId: 'st:ryokogai',
    climate: { tempOffsetC: 0.3, morningFogShare: 0.07, windProfile: 'inland' },
    mapCenterKm: { x: 0, y: 0 },
    stationCode: 'RG',
    externalEntry: true,
    entryOrder: 2,
  },
  {
    id: 'kumominato',
    name: '云港',
    blurb: '城市的空中港口，高楼顶上停着飞艇，入夜最热闹；全晴空都人最多的车站，南口出去是一条能吹到风的露台步道。',
    weatherPoint: { lat: 35.6896, lon: 139.7006 },
    districtId: 'dist:kumominato',
    masterplanWardId: 'kumominato',
    openness: 'livable',
    hubStationId: 'st:kumominato',
    climate: { tempOffsetC: -0.2, morningFogShare: 0.07, windProfile: 'coastal', coastalBreeze: true },
    mapCenterKm: { x: 0, y: -2.6 },
    stationCode: 'KM',
    externalEntry: true,
    entryOrder: 1,
  },
];

/** 当前开放片区列表（默认三区，确保开关关闭态逐字节不变）。 */
export const AREAS: readonly Area[] = [...BASE_AREAS, ...MOUNTED_CONTENT_PACKS.map(packToArea)];

/** 全城 12 片区总目录（含 9 个 openness='cataloged' 规划骨架区）。 */
export const ALL_AREAS: readonly Area[] = [...BASE_AREAS, ...ALL_CONTENT_PACKS.map(packToArea)];

export interface StationStop {
  id: string;
  line: string;
  operator: string;
  lineId?: string;
}

export interface StationComplex {
  id: string;
  name: string;
  area: AreaId;
  /** 车站本身对应的地点 ID（开放车站必在 PLACES 中存在；cataloged 车站为规划地点 ID，不放进 PLACES） */
  placeId: string;
  stops: StationStop[];
  /** 站点开放等级（缺省继承所属片区） */
  openness?: OpennessLevel;
  /** 契约 §3.1 折叠支站（exits +0，不单独占跨区主站出口槽） */
  isSubStation?: boolean;
  /** 支站归属的唯一跨区主站 ID */
  parentStationId?: string;
  /** 站标短码（如 HY / RG / KM / SN） */
  code?: string;
  /** 总规划 3D 站点真源 ID（如 ST_HIY_STA / ST_SHN_CBD） */
  masterplanStationId?: string;
}

/** 现网永久冻结的 5 个双冒号站台 ID（主人 12-10 裁定①：门禁测试仅豁免这五个，其余新 ID 严守单冒号正则）。 */
export const FROZEN_DOUBLE_COLON_STOP_IDS: ReadonlySet<string> = new Set([
  'st:hiyorizaka:hokkan',
  'st:ryokogai:hokkan',
  'st:ryokogai:seikan',
  'st:kumominato:hokkan',
  'st:kumominato:seikan',
]);

const BASE_STATIONS: readonly StationComplex[] = [
  {
    id: 'st:hiyorizaka',
    name: '日和坂站',
    area: 'hiyorizaka',
    placeId: 'hiyorizaka:station',
    openness: 'livable',
    code: 'HY',
    masterplanStationId: 'ST_HIY_STA',
    stops: [
      { id: 'st:hiyorizaka:hokkan', line: '北环快线', operator: '晴空都铁道', lineId: 'L2_north_express' },
    ],
  },
  {
    id: 'st:ryokogai',
    name: '棱光街站',
    area: 'ryokogai',
    placeId: 'ryokogai:station',
    openness: 'livable',
    code: 'RG',
    masterplanStationId: 'ST_RYK_CEN',
    stops: [
      { id: 'st:ryokogai:hokkan', line: '北环快线', operator: '晴空都铁道', lineId: 'L2_north_express' },
      { id: 'st:ryokogai:seikan', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
    ],
  },
  {
    id: 'st:kumominato',
    name: '云港站',
    area: 'kumominato',
    placeId: 'kumominato:station',
    openness: 'livable',
    code: 'KM',
    masterplanStationId: 'ST_KMN_TRM',
    stops: [
      { id: 'st:kumominato:hokkan', line: '北环快线', operator: '晴空都铁道', lineId: 'L2_north_express' },
      { id: 'st:kumominato:seikan', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
    ],
  },
];

/** 当前开放车站列表（默认三主站）。 */
export const STATIONS: readonly StationComplex[] = [
  ...BASE_STATIONS,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.stations),
];

/** 全城 20 站总目录（3 开放主站 + 3 核心规划支站 + 9 规划主站 + 5 规划支站）。 */
export const ALL_STATIONS: readonly StationComplex[] = [
  ...BASE_STATIONS,
  ...CORE_CATALOGED_SUB_STATIONS,
  ...ALL_CONTENT_PACKS.flatMap((p) => p.stations),
];

/** 两站之间的一段车（无向）。minutes 含候车；fareYen 是这一段的票价。 */
export interface TransitHours {
  /** 首班发车时刻（世界时区 HH:MM，含） */
  first: string;
  /** 末班截止时刻（世界时区 HH:MM，不含；last < first 表示跨午夜） */
  last: string;
}

/** 合同 C-03 §3.4 服务窗（JST 距当日 00:00 分钟数，半开 [firstMin, lastMin)）。 */
export interface TransitServiceWindow {
  firstMin: number;
  lastMin: number;
}

export const TRANSIT_DEFAULT_HOURS: TransitHours = { first: '05:00', last: '00:20' };

export interface TransitEdge {
  id: string;
  a: string;
  b: string;
  line: string;
  /** 干线规范编号（如 L1_seikan_loop / L2_north_express / L4_shisei_metro / L5_fukogawa_ferry / A1_skyport_ring） */
  lineId?: string;
  /** 外环合龙后归属主线编号（仅现网冻结边兼容标注） */
  canonicalLineId?: string;
  /** 合同 C-03 §3.4 归一制式（由 transportKind 映射，不用 waterbus） */
  mode?: TransitMode;
  minutes: number;
  fareYen: number;
  hours: TransitHours;
  /** 合同 C-03 §3.4 数值服务窗 */
  serviceWindow?: TransitServiceWindow;
  /** 恶劣天气（强风/降雨）下是否停航 */
  weatherExposed?: boolean;
  /** 折叠支站/码头停靠锚点（exits +0） */
  berthStationId?: string;
  /** 仅干线故障激活的应急微驳边，常态寻路不参与 */
  emergencyOnly?: boolean;
  /** 边开放态（cataloged 边仅入图展示，不参与寻路） */
  openness?: OpennessLevel;
  sources: string[];
  operator?: string;
  transportKind?: TransportKind;
  distanceKm?: number;
}

/** 合同 C-03 §3.4 标准边视图数据结构。 */
export interface TransitEdgeContract {
  id: string;
  lineId: string;
  mode: LegMode;
  fromStationId: string;
  toStationId: string;
  distanceKm: number;
  travelMinutes: number;
  fareYen: number;
  serviceWindow: TransitServiceWindow;
  weatherExposed: boolean;
  berthStationId?: string;
  emergencyOnly?: boolean;
}

/** 现网永久冻结的三条铁道边 ID（绝不改名、绝不删边，ID 字典序校验测试列为例外）。 */
export const FROZEN_TRANSIT_EDGE_IDS: ReadonlySet<string> = new Set([
  'te:hiyorizaka-ryokogai',
  'te:hiyorizaka-kumominato',
  'te:ryokogai-kumominato',
]);

/** 契约 §3.3 同区主支站接驳边（非跨区边，跨区字典序校验列为例外）。 */
export const SUB_STATION_TRANSIT_EDGE_IDS: ReadonlySet<string> = new Set([
  'te:l1-shinonome-north-shinonome',
  'te:shuttle-shinonome-north-cbd',
]);

const BASE_TRANSIT_EDGES: readonly TransitEdge[] = [
  {
    id: 'te:hiyorizaka-ryokogai',
    a: 'st:hiyorizaka',
    b: 'st:ryokogai',
    line: '北环快线',
    lineId: 'L2_north_express',
    mode: 'train',
    operator: 'toto-rail',
    transportKind: 'rail',
    distanceKm: 5.5,
    minutes: 13,
    fareYen: 200,
    hours: TRANSIT_DEFAULT_HOURS,
    serviceWindow: { firstMin: 300, lastMin: 20 },
    weatherExposed: false,
    openness: 'livable',
    sources: ['prototype-network', 'sim-fares', 'sim-times', 'sim-hours'],
  },
  {
    id: 'te:hiyorizaka-kumominato',
    a: 'st:hiyorizaka',
    b: 'st:kumominato',
    line: '北环快线',
    lineId: 'L2_north_express',
    mode: 'train',
    operator: 'toto-rail',
    transportKind: 'rail',
    distanceKm: 10.3,
    minutes: 19,
    fareYen: 260,
    hours: TRANSIT_DEFAULT_HOURS,
    serviceWindow: { firstMin: 300, lastMin: 20 },
    weatherExposed: false,
    openness: 'livable',
    sources: ['prototype-network', 'sim-fares', 'sim-times', 'sim-hours'],
  },
  {
    id: 'te:ryokogai-kumominato',
    a: 'st:ryokogai',
    b: 'st:kumominato',
    line: '晴环线',
    lineId: 'L1_seikan_loop',
    canonicalLineId: 'L2_north_express',
    mode: 'train',
    operator: 'toto-rail',
    transportKind: 'rail',
    distanceKm: 4.8,
    minutes: 10,
    fareYen: 200,
    hours: TRANSIT_DEFAULT_HOURS,
    serviceWindow: { firstMin: 300, lastMin: 20 },
    weatherExposed: false,
    openness: 'livable',
    sources: ['prototype-network', 'sim-fares', 'sim-times', 'sim-hours'],
  },
];

/** 当前已开放交通边列表（默认 3 条冻结边）。 */
export const TRANSIT_EDGES: readonly TransitEdge[] = [
  ...BASE_TRANSIT_EDGES,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.transitEdges),
];

/** 全城 37 条交通边总目录（3 条冻结边 + 34 条契约 §3.3 规划边）。 */
export const ALL_TRANSIT_EDGES: readonly TransitEdge[] = [
  ...BASE_TRANSIT_EDGES,
  ...ALL_CONTENT_PACKS.flatMap((p) => p.transitEdges),
];

/** 归一化获取一条边的合同 C-03 §3.4 交通制式（train / ferry / airship）。 */
export function transitModeOf(edge: TransitEdge): TransitMode {
  return edge.mode ?? transportKindToTransitMode(edge.transportKind);
}

/** 判断行程段是否属于跨区公共交通段（铁道 / 水巴渡轮 / 飞艇）。 */
export function isTransitLegMode(mode: string): mode is TransitMode {
  return mode === 'train' || mode === 'ferry' || mode === 'airship';
}

/** 投影为合同 C-03 §3.4 TransitEdgeContract 对象。 */
export function toTransitEdgeContract(e: TransitEdge): TransitEdgeContract {
  const sw = e.serviceWindow ?? { firstMin: clockMinutes(e.hours.first), lastMin: clockMinutes(e.hours.last) };
  return {
    id: e.id,
    lineId: e.lineId ?? e.line,
    mode: transitModeOf(e),
    fromStationId: e.a,
    toStationId: e.b,
    distanceKm: e.distanceKm ?? 0,
    travelMinutes: e.minutes,
    fareYen: e.fareYen,
    serviceWindow: sw,
    weatherExposed: Boolean(e.weatherExposed),
    ...(e.berthStationId ? { berthStationId: e.berthStationId } : {}),
    ...(e.emergencyOnly ? { emergencyOnly: true } : {}),
  };
}

export interface Neighborhood {
  id: string;
  area: AreaId;
  name: string;
}

const BASE_NEIGHBORHOODS: readonly Neighborhood[] = [
  { id: 'hiyorizaka:ekimae', area: 'hiyorizaka', name: '日和坂站前' },
  { id: 'hiyorizaka:fukogawa', area: 'hiyorizaka', name: '浮光川河岸' },
  { id: 'hiyorizaka:residential', area: 'hiyorizaka', name: '日和坂一带的住宅区' },
  { id: 'ryokogai:east', area: 'ryokogai', name: '棱光街东口' },
  { id: 'kumominato:south', area: 'kumominato', name: '云港南口' },
];

export const NEIGHBORHOODS: readonly Neighborhood[] = [
  ...BASE_NEIGHBORHOODS,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.neighborhoods),
];

/** 含 Wave 3 Stage A 叠加层在内的全城街区目录（默认 NEIGHBORHOODS 保持三片区基线不变）。 */
export const ALL_NEIGHBORHOODS: readonly Neighborhood[] = [
  ...NEIGHBORHOODS,
  ...WAVE3_STAGE_A_NEIGHBORHOODS,
];

export type ItemKind = 'food' | 'drink' | 'thing';

export interface ItemType {
  type: string;
  name: string;
  kind: ItemKind;
  description?: string;
  /** Send this collectible home as an explicitly named gift in the visit settlement. */
  homeGift?: boolean;
  drinkEffect?: 'drink_tea' | 'drink_coffee';
  /** 是否可带回家或存入储物柜；未设默认 true，现点杯装热饮为 false */
  carry_home?: boolean;
}

// Keep item identity and valuation available after the stalls close. Only the calendar lists them for sale.
const CHRISTMAS_ITEMS: readonly (ItemType & { priceYen: number })[] = [
  { type: 'xmas_grape', name: '香料热葡萄汁（无酒精）', kind: 'drink', drinkEffect: 'drink_tea', carry_home: false, priceYen: 360,
    description: '橙片在深紫色的果汁里打着转，杯沿浮起一缕肉桂香。' },
  { type: 'xmas_cocoa', name: '棉花糖热可可', kind: 'drink', drinkEffect: 'drink_tea', carry_home: false, priceYen: 440,
    description: '两朵棉花糖挨在一起，慢慢融成可可上的一片雪。' },
  { type: 'xmas_latte', name: '姜饼拿铁', kind: 'drink', drinkEffect: 'drink_coffee', carry_home: false, priceYen: 520,
    description: '奶泡上筛了一颗姜糖星，喝到杯底还有一点微辣。' },
  { type: 'xmas_star', name: '黄铜星星挂饰', kind: 'thing', homeGift: true, priceYen: 600,
    description: '红绒绳拴着一颗薄薄的星，转个身就把灯光投上墙。' },
  { type: 'xmas_finch', name: '白山雀刺绣胸针', kind: 'thing', homeGift: true, priceYen: 820,
    description: '白绒线绣的小鸟缩着脖子，正好栖在大衣领口。' },
  { type: 'xmas_deer', name: '木雕小鹿', kind: 'thing', homeGift: true, priceYen: 1050,
    description: '小鹿回头望着身后，背上的木纹恰好绕成白斑。' },
  { type: 'xmas_candle', name: '雪松香薰蜡烛', kind: 'thing', homeGift: true, priceYen: 1280,
    description: '旋开磨砂小罐，仿佛刚推开雪后林间小屋的门。' },
  { type: 'xmas_bauble', name: '吹制玻璃彩球', kind: 'thing', homeGift: true, priceYen: 1560,
    description: '海蓝玻璃里卷着一道银线，留住了吹玻璃师傅的一口气。' },
  { type: 'xmas_mittens', name: '冬莓羊毛连指手套', kind: 'thing', homeGift: true, priceYen: 1900,
    description: '两只手套一合拢，掌心的红莓便连成一整枝。' },
  { type: 'xmas_globe', name: '日和坂飘雪水晶球', kind: 'thing', homeGift: true, priceYen: 2350,
    description: '轻轻一晃，雪就落满了小小的日和坂站台。' },
  { type: 'xmas_music_box', name: '末班电车八音盒', kind: 'thing', homeGift: true, priceYen: 2800,
    description: '转动发条，一节亮着灯的小电车随清脆的琴音绕过杉树。' },
];

export const CHRISTMAS_GOODS: readonly Good[] = CHRISTMAS_ITEMS.map(({ type, name, priceYen }) =>
  ({ sku: type, type, name, priceYen }));

const BASE_ITEM_TYPES: readonly ItemType[] = [
  { type: 'cookie', name: '曲奇', kind: 'food' },
  { type: 'onigiri', name: '饭团', kind: 'food' },
  { type: 'egg_sandwich', name: '厚烧鸡蛋三明治', kind: 'food' },
  { type: 'oden_cup', name: '热关东煮', kind: 'food' },
  { type: 'melon_pan', name: '菠萝包', kind: 'food' },
  { type: 'cream_bun', name: '奶油面包', kind: 'food' },
  { type: 'cheesecake', name: '芝士蛋糕', kind: 'food' },
  { type: 'coffee', name: '咖啡', kind: 'drink', carry_home: false },
  { type: 'milk_tea', name: '奶茶', kind: 'drink', carry_home: false },
  { type: 'green_tea', name: '瓶装绿茶', kind: 'drink' },
  { type: 'roasted_tea', name: '焙茶', kind: 'drink' },
  { type: 'hot_corn_soup', name: '热玉米浓汤', kind: 'drink' },
  { type: 'hot_red_bean_soup', name: '热红豆汤', kind: 'drink' },
  { type: 'salted_lychee', name: '盐味荔枝饮', kind: 'drink' },
  { type: 'coffee_beans', name: '咖啡豆', kind: 'thing' },
  { type: 'umbrella', name: '透明雨伞', kind: 'thing' },
  { type: 'paperback', name: '文库本', kind: 'thing' },
  { type: 'booklet', name: '风物手账小册', kind: 'thing' },
  { type: 'postcard', name: '明信片', kind: 'thing' },
  { type: 'letter_paper', name: '信纸', kind: 'thing' },
  { type: 'notebook', name: '笔记本', kind: 'thing' },
  { type: 'apparel_bundle', name: '服饰礼盒', kind: 'thing' },
  { type: 'antique_curio', name: '古董旧物', kind: 'thing' },
  // ── v2.0b：23 种生鲜/常备 raw 食材 ──
  { type: 'rice', name: '大米', kind: 'thing' },
  { type: 'egg', name: '鸡蛋', kind: 'thing' },
  { type: 'pork', name: '猪肉', kind: 'thing' },
  { type: 'chicken', name: '鸡肉', kind: 'thing' },
  { type: 'beef', name: '牛肉', kind: 'thing' },
  { type: 'fish', name: '鲜鱼', kind: 'thing' },
  { type: 'potato', name: '土豆', kind: 'thing' },
  { type: 'carrot', name: '胡萝卜', kind: 'thing' },
  { type: 'onion', name: '洋葱', kind: 'thing' },
  { type: 'cabbage', name: '卷心菜', kind: 'thing' },
  { type: 'tofu', name: '豆腐', kind: 'thing' },
  { type: 'miso', name: '味噌', kind: 'thing' },
  { type: 'curry_roux', name: '咖喱块', kind: 'thing' },
  { type: 'flour', name: '面粉', kind: 'thing' },
  { type: 'pasta', name: '意面', kind: 'thing' },
  { type: 'noodle', name: '面条', kind: 'thing' },
  { type: 'milk', name: '牛奶', kind: 'thing' },
  { type: 'cheese', name: '奶酪', kind: 'thing' },
  { type: 'butter', name: '黄油', kind: 'thing' },
  { type: 'pumpkin', name: '南瓜', kind: 'thing' },
  { type: 'bitter_melon', name: '苦瓜', kind: 'thing' },
  { type: 'natto', name: '纳豆', kind: 'thing' },
  { type: 'green_pepper', name: '青椒', kind: 'thing' },
  // ── v2.0b：8 种可带回日用食饮 ──
  { type: 'bread', name: '面包', kind: 'food' },
  { type: 'fruit', name: '水果', kind: 'food' },
  { type: 'pudding_cup', name: '布丁杯', kind: 'food' },
  { type: 'chocolate', name: '巧克力', kind: 'food' },
  { type: 'chips', name: '薯片', kind: 'food' },
  { type: 'black_tea', name: '红茶', kind: 'thing' },
  { type: 'cola', name: '可乐', kind: 'drink' },
  { type: 'melon_soda', name: '蜜瓜苏打', kind: 'drink' },
  // ── v2.0b：6 种店铺现食 / 堂食 ──
  { type: 'korokke', name: '可乐饼', kind: 'food' },
  { type: 'grilled_fish_set', name: '烤鱼定食', kind: 'food', carry_home: false },
  { type: 'bakery_set', name: '堂食面包套餐', kind: 'food', carry_home: false },
  { type: 'ramen', name: '拉面', kind: 'food', carry_home: false },
  { type: 'ramen_set', name: '拉面饺子套餐', kind: 'food', carry_home: false },
  { type: 'cake_set', name: '蛋糕套餐', kind: 'food', carry_home: false },
  // ── v2.0c：6 种外卖餐点（与堂食餐点一致，carry_home: false；外卖走 house_inbox 交付内核） ──
  { type: 'takeout_ramen', name: '出前酱油拉面', kind: 'food', carry_home: false },
  { type: 'takeout_ramen_set', name: '出前拉面饺子套餐', kind: 'food', carry_home: false },
  { type: 'takeout_gyoza', name: '煎饺（6个）', kind: 'food', carry_home: false },
  { type: 'bento_grilled_fish', name: '烤鱼便当', kind: 'food', carry_home: false },
  { type: 'bento_karaage', name: '炸鸡便当', kind: 'food', carry_home: false },
  { type: 'bento_hamburg', name: '汉堡排便当', kind: 'food', carry_home: false },
  // ── v2.0d：8 种主人礼物（显式可带回家，礼品店城内亦开放购买） ──
  { type: 'gift_bouquet_small', name: '小花束', kind: 'thing', carry_home: true },
  { type: 'gift_bouquet', name: '花束', kind: 'thing', carry_home: true },
  { type: 'gift_flower_basket', name: '花篮', kind: 'thing', carry_home: true },
  { type: 'gift_macaron_box', name: '马卡龙礼盒', kind: 'food', carry_home: true },
  { type: 'gift_whole_cake', name: '整颗蛋糕', kind: 'food', carry_home: true },
  { type: 'gift_aroma_candle', name: '香薰蜡烛', kind: 'thing', carry_home: true },
  { type: 'gift_hair_ornament', name: '发饰', kind: 'thing', carry_home: true },
  { type: 'gift_bracelet', name: '手链', kind: 'thing', carry_home: true },
  // ── v2.3：持久活动偶尔产出的小东西（无价、可送人、可存箱或摆上家里陈设位） ──
  { type: 'river_stone', name: '河边的石头', kind: 'thing' },
  { type: 'pressed_flower', name: '押花', kind: 'thing' },
  { type: 'sea_glass', name: '海玻璃', kind: 'thing' },
  { type: 'bookmark_leaf', name: '干叶书签', kind: 'thing' },
  // ── v2.5 / Wave 1 花房与爵士黑胶行小摆件（M2 §2.7 价带 580–1,480 空币，可随身带回或摆家里陈设位） ──
  { type: 'mini_bouquet', name: '小束鲜切花', kind: 'thing', carry_home: true },
  { type: 'mini_potted_plant', name: '窗台小盆栽', kind: 'thing', carry_home: true },
  { type: 'jazz_vinyl_ep', name: '爵士七寸黑胶', kind: 'thing', carry_home: true },
  { type: 'vinyl_coaster_set', name: '黑胶纹杯垫', kind: 'thing', carry_home: true },
  // ── v2.5 制作原料与手作/料理成品（M2 §3.2、§4.1 与陶艺工坊；不升 mappings.json） ──
  { type: 'drip_filter', name: '滤纸组', kind: 'thing', carry_home: true },
  { type: 'seasonal_fruit_jam', name: '时令果酱', kind: 'food', carry_home: true },
  { type: 'fountain_ink_vial', name: '分装彩墨', kind: 'thing', carry_home: true },
  { type: 'clay_bisque_cup', name: '素坯茶杯', kind: 'thing', carry_home: true },
  { type: 'clay_bisque_vase', name: '素坯花器', kind: 'thing', carry_home: true },
  { type: 'glaze_pigment', name: '釉料包', kind: 'thing', carry_home: true },
  { type: 'drip_bag_pack', name: '挂耳咖啡包', kind: 'drink', carry_home: true },
  { type: 'seasonal_pastry_box', name: '时令果酱点心盒', kind: 'food', carry_home: true },
  { type: 'handpainted_postcard_set', name: '手绘街区明信片套组', kind: 'thing', carry_home: true },
  { type: 'homemade_bento', name: '手作行乐便当', kind: 'food', carry_home: true },
  { type: 'indie_zine', name: '独立观察小刊', kind: 'thing', carry_home: true },
  { type: 'hand_drip_coffee', name: '手冲咖啡', kind: 'drink', carry_home: false },
  { type: 'ceramic_tea_cup', name: '手作釉陶茶杯', kind: 'thing', carry_home: true },
  { type: 'ceramic_vase', name: '手作釉陶花器', kind: 'thing', carry_home: true },
  // ── LC-E1：个人微事件纪念小物（无价、可赠与、可存箱或陈设，禁寄售/回收/拍卖/悬赏） ──
  { type: 'memento:city-ticket', name: '晴空纪念票根', kind: 'thing' },
  { type: 'memento:station-stub', name: '站台旧车票', kind: 'thing' },
  { type: 'memento:tea-coaster', name: '茶屋纸杯垫', kind: 'thing' },
  { type: 'memento:auction-tag', name: '落槌编号签', kind: 'thing' },
  // ── v2.6：城市日历限定饮品、出炉面包与古书市藏品（不升 mappings.json；仅在 city.calendar.enabled 生效且活动时段内陈列） ──
  { type: 'fresh_brioche', name: '现烤黄油布里欧修', kind: 'food', carry_home: true },
  { type: 'spiced_apple_tea', name: '香料苹果热茶', kind: 'drink', carry_home: false },
  { type: 'jazz_night_espresso_tonic', name: '爵士夜冷萃汤力', kind: 'drink', carry_home: false },
  { type: 'amber_irish_coffee_na', name: '琥珀焦糖咖啡特调', kind: 'drink', carry_home: false },
  { type: 'vintage_pocket_anthology', name: '绝版袖珍诗文集', kind: 'thing', carry_home: true },
  { type: 'ex_libris_bookmark_set', name: '铜版藏书票套组', kind: 'thing', carry_home: true },
];

export const GIFT_ITEM_TYPES = [
  'gift_bouquet_small',
  'gift_bouquet',
  'gift_flower_basket',
  'gift_macaron_box',
  'gift_whole_cake',
  'gift_aroma_candle',
  'gift_hair_ornament',
  'gift_bracelet',
] as const;

// 工坊关闸只撤陈列，已入包的材料和署名作品仍按原类型识别、估值和存柜。
const STAGE_B_CRAFT_ITEMS: readonly ItemType[] = [
  { type: 'undyed_cotton', name: '素棉布', kind: 'thing', carry_home: true },
  { type: 'indigo_dye', name: '靛蓝染料包', kind: 'thing', carry_home: true },
  { type: 'wooden_tray_blank', name: '托盘木胎', kind: 'thing', carry_home: true },
  { type: 'lacquer_paint', name: '朱漆包', kind: 'thing', carry_home: true },
  { type: 'indigo_handkerchief', name: '手作蓝染手帕', kind: 'thing', carry_home: true },
  { type: 'lacquer_tray', name: '手作漆器小托盘', kind: 'thing', carry_home: true },
];
const STAGE_B_CRAFT_TYPES = new Set(STAGE_B_CRAFT_ITEMS.map((i) => i.type));
export const isStageBCraftItem = (type: string): boolean => STAGE_B_CRAFT_TYPES.has(type);

export const ITEM_TYPES: readonly ItemType[] = [
  ...BASE_ITEM_TYPES,
  ...CHRISTMAS_ITEMS,
  ...STAGE_B_CRAFT_ITEMS,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.itemTypes ?? []),
];

const ITEM_BY_TYPE = new Map(ITEM_TYPES.map((i) => [i.type, i]));
export const itemType = (type: string): ItemType | undefined => ITEM_BY_TYPE.get(type);
export const itemName = (type: string): string => ITEM_BY_TYPE.get(type)?.name ?? type;
export const isCarryHome = (type: string): boolean => ITEM_BY_TYPE.get(type)?.carry_home !== false;
export const isStorable = (type: string): boolean => isCarryHome(type);
/** 纪念小物统一以 memento: 前缀识别，禁寄售/回收/拍卖/悬赏，单人持有上限 200 件。 */
export const isMementoType = (type: string): boolean => type.startsWith('memento:');

export interface Good {
  sku: string;
  /** 买到的物品类型 */
  type: string;
  name: string;
  priceYen: number;
  /** 折扣前原价（如「麦之灯」19:30 后余量八折） */
  originalPriceYen?: number;
  /** 折扣标签 */
  discountLabel?: string;
  /** 服饰礼盒绑定的可信图鉴资产 ID（仅服务端目录持有） */
  assetId?: string;
  contentTier?: 'sfw' | 'intimate';
  /** 仅在 city.craft.enabled 生效时陈列与可购的制作耗材（关开关时原货架逐字节不变） */
  craftOnly?: boolean;
}

export interface CatalogTimeContext {
  /** 世界业务日期 YYYY-MM-DD */
  dateStr?: string;
  /** 世界时区月份 1..12 */
  jstMonth?: number;
  /** 当天第几分钟 0..1439 */
  minuteOfDay?: number;
  /** 是否包含制作耗材（city.craft.enabled 生效时由 c.catalogTime 自动置 true） */
  includeCraftGoods?: boolean;
  /** 直接按地点编号查制作耗材时也要检查 Stage B 准入。 */
  includeWave3StageB?: boolean;
  /** 可选：按地点附加的城市日历临时商品（仅在 city.calendar.enabled 生效且活动时段内注入） */
  extraGoodsByPlace?: ReadonlyMap<string, readonly Good[]>;
}

const CONBINI_GOODS: Good[] = [
  { sku: 'umbrella', type: 'umbrella', name: '透明雨伞', priceYen: 550 },
  { sku: 'onigiri', type: 'onigiri', name: '饭团', priceYen: 160 },
  { sku: 'egg_sandwich', type: 'egg_sandwich', name: '厚烧鸡蛋三明治', priceYen: 290 },
  { sku: 'oden_cup', type: 'oden_cup', name: '热关东煮', priceYen: 360 },
  { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
  { sku: 'cookie', type: 'cookie', name: '小袋曲奇', priceYen: 220 },
];

const VENDING_WINTER_GOODS: readonly Good[] = [
  { sku: 'hot_corn_soup', type: 'hot_corn_soup', name: '热玉米浓汤', priceYen: 160 },
  { sku: 'hot_red_bean_soup', type: 'hot_red_bean_soup', name: '热红豆汤', priceYen: 160 },
  { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
];

const VENDING_SUMMER_GOODS: readonly Good[] = [
  { sku: 'salted_lychee', type: 'salted_lychee', name: '盐味荔枝饮', priceYen: 160 },
  { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
];

const VENDING_MILD_GOODS: readonly Good[] = [
  { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
  { sku: 'roasted_tea', type: 'roasted_tea', name: '焙茶', priceYen: 150 },
];

const ALL_VENDING_GOODS: readonly Good[] = [
  ...VENDING_WINTER_GOODS,
  ...VENDING_SUMMER_GOODS,
  ...VENDING_MILD_GOODS,
];

/** 24h 自动售货机纯函数冬夏轮换：冬季（11–3 月）热玉米浓汤/红豆汤，夏季（6–9 月）盐味荔枝饮，其余春秋常驻茶饮。 */
export function vendingGoodsForMonth(jstMonth: number): readonly Good[] {
  if (jstMonth >= 11 || jstMonth <= 3) return VENDING_WINTER_GOODS;
  if (jstMonth >= 6 && jstMonth <= 9) return VENDING_SUMMER_GOODS;
  return VENDING_MILD_GOODS;
}

/** 19:30 后「麦之灯」晚间余量八折判断（纯函数）。 */
export function isMuginohiEveningDiscount(minuteOfDay?: number): boolean {
  return minuteOfDay !== undefined && minuteOfDay >= 19 * 60 + 30;
}

export type PlaceType =
  | 'station'
  | 'cafe'
  | 'shop'
  | 'park'
  | 'plaza'
  | 'riverside'
  | 'promenade'
  | 'theatre'
  | 'restaurant'
  | 'bathhouse'
  | 'shrine'
  | 'library'
  | 'gallery'
  | 'entrance'
  | 'residence';

/** AD-6 目录开放化：住宅区标识由目录派生，不再写死四片区字面量联合。 */
export type ResidentialDistrictId = string;

export type HomeTier = 'low' | 'high';

/** 单间私有住处的静态目录属性（不进库，由目录按楼生成并绑定所属 residentialHub）。 */
export interface HomeUnitSpec {
  id: string;
  districtId: ResidentialDistrictId;
  buildingId: string;
  buildingName: string;
  hubPlaceId: string;
  unit: string;
  /** 虚构门牌（沿用二期空间设计规则：<片区>·<街名> <号> 号 <楼名> <房号>） */
  doorplate: string;
  floor: number;
  tier: HomeTier;
  windowView: string;
  /** 上下楼到所属 residentialHub 的固定步行分钟（1–2 分钟） */
  stairsMinutes: 1 | 2;
}

/** 住宅区定义：每片一个公开 residentialHub 街口与一栋住宅楼。 */
export interface ResidentialDistrictSpec {
  id: ResidentialDistrictId;
  name: string;
  area: AreaId;
  neighborhood: string;
  hubPlaceId: string;
  hubName: string;
  hubBlurb: string;
  station: string;
  walkMinutes: number;
  buildingId: string;
  buildingName: string;
  streetAddress: string;
  blurb: string;
  nearbyPlaceIds: readonly string[];
  units: readonly HomeUnitSpec[];
}
/** 雨天策略：none 不受影响；notice 照常开放但提示；closed 下雨时关闭（已经在里面的人不赶，只是不能再进） */
export type RainPolicy = 'none' | 'notice' | 'closed';

/** 外卖配送配置（V2.0c；字段结构预留，方便 V2.1 迁移成 { kind: 'delivery', ... } 地点能力） */
export interface DeliverySpec {
  /** 送餐营业时段（世界时区 HH:MM，左闭右开 [open, close)） */
  hours: readonly { open: string; close: string }[];
  /** 可选每周送餐公休日（0 = 周日 … 6 = 周六；未设时继承地点的 closedWeekdays） */
  closedWeekdays?: readonly number[];
  /** 可配送菜单（独立于店内 goods，不改变城内堂食货架） */
  goods: readonly Good[];
  /** 配送费（整数空币） */
  deliveryFeeYen: number;
  /** 起送门槛（菜价合计，不含配送费，整数空币） */
  minOrderYen: number;
  /** 每单总份数上限 */
  maxItems: number;
  /** 晴天/无雨时的送达耗时范围（分钟，闭区间 [min, max]） */
  etaMinutes: { min: number; max: number };
  /** 下雨时额外增加的送达分钟数 */
  rainDelayMinutes: number;
}

/** 预约制餐厅套餐配置（V2.0d；字段结构预留，方便 V2.1 迁移成 { kind: 'reservation', ... } 地点能力） */
export interface ReservationCourseSpec {
  id: string;
  name: string;
  /** 单人套餐价格（整数空币；双人约会结账按 2 份计） */
  priceYen: number;
  /** 套餐用餐时长（分钟） */
  durationMinutes: number;
}

/** 预约制餐厅单点菜品分类（V2.0e：前菜/主菜/甜点/饮品）。 */
export const RESERVATION_MENU_CATEGORIES = ['appetizer', 'main', 'dessert', 'drink'] as const;
export type ReservationMenuCategory = (typeof RESERVATION_MENU_CATEGORIES)[number];

/** 预约制餐厅单点菜单条目（V2.0e）。 */
export interface ReservationMenuItemSpec {
  id: string;
  name: string;
  category: ReservationMenuCategory;
  /** 单份价格（正整数空币） */
  priceYen: number;
  /** 是否限量供应 */
  limited: boolean;
}

/** 预约制餐厅配置（V2.0d / V2.0e；预留给 V2.1 能力注册表 { kind: 'reservation' }） */
export interface ReservationSpec {
  reservationOnly: true;
  /** 每日可预约的入座时刻（世界时区 HH:MM） */
  slots: readonly string[];
  /** 隐藏包间数量（自动生成 room-1 .. room-N） */
  privateRooms: number;
  /** 可选套餐列表 */
  courses: readonly ReservationCourseSpec[];
  /** 单点菜单列表（V2.0e，每家 8~16 道，随 mappings v8 下发给内核） */
  menu: readonly ReservationMenuItemSpec[];
  /** 可选每周公休日（0 = 周日 … 6 = 周六；未设时继承地点的 closedWeekdays） */
  closedWeekdays?: readonly number[];
}

/** 地点能力定义（V2.1 / AD-1）：地点用数据声明能力，动作处理器按能力而非地点 ID/类型写死判断。 */
export type Capability =
  | { kind: 'shop' }
  | { kind: 'vending' }
  | { kind: 'locker'; scope: 'station' | 'home' }
  | { kind: 'stamp_desk' }
  | { kind: 'book_corner'; mode: 'shelf' | 'drift' }
  | { kind: 'trace_spot'; label: string }
  | { kind: 'game_tables'; games: readonly string[] }
  | { kind: 'auction_house' }
  // V2 后续期预留能力类型：V2.1 只定义类型，不挂地点
  | { kind: 'activities'; ids: readonly string[] }
  | { kind: 'workplace'; jobs: readonly string[] }
  | { kind: 'workbench'; recipes: readonly string[] }
  | { kind: 'commission_board' }
  | { kind: 'consignment'; types: readonly string[]; feePct: number }
  | { kind: 'postbox' }
  | { kind: 'doorstep'; target: 'house' | 'residential_hub' };

export type CapabilityKind = Capability['kind'];

export interface Place {
  id: string;
  area: AreaId;
  neighborhood: string;
  name: string;
  type: PlaceType;
  indoor: boolean;
  /** 营业时间（世界时区的 HH:MM）；null = 全天。close 小于 open 表示跨过午夜 */
  hours: { open: string; close: string } | null;
  /** 分段营业时间窗（世界时区的 HH:MM，如拉面店午晚两市）；设置时优先于 hours */
  hourWindows?: readonly { open: string; close: string }[];
  /** 每周公休日（0 = 周日 … 6 = 周六，严格对齐 core/time.ts localParts().weekday；注意不同于 Python weekday 的 0 = 周一） */
  closedWeekdays?: readonly number[];
  capacity: number;
  /** 最近的车站，和从车站走过来要几分钟（车站自己是 0） */
  station: string;
  walkMinutes: number;
  rain: RainPolicy;
  goods: Good[];
  /** 外卖送餐配置（V2.0c；预留给 V2.1 能力注册表 { kind: 'delivery' }） */
  delivery?: DeliverySpec;
  /** 预约制餐厅配置（V2.0d；预留给 V2.1 能力注册表 { kind: 'reservation' }） */
  reservation?: ReservationSpec;
  /** 若为预约制餐厅自动生成的隐藏包间节点，指向所属主餐厅编号 */
  privateRoomOf?: string;
  /** 隐藏包间编号（1..reservation.privateRooms） */
  roomNumber?: number;
  /** 若为住宅区公开街口（residentialHub），标识所属住宅区编号（开关关闭时对公开列表与寻路隐身） */
  residentialDistrict?: ResidentialDistrictId;
  /** 若为栖光馆门前节点，受独立子开关 city.housing.houseDoor.enabled 控制（默认关） */
  houseDoor?: boolean;
  /** 若为 Wave 1 云港飞艇栈桥试点地点，受独立开关 city.wave1.skyportPier.enabled 控制（默认关） */
  wave1SkyportPier?: boolean;
  /** 日和坂第二批支路，受 city.wave1.hiyorizakaBatch2.enabled 与持久活动共同控制 */
  wave1HiyorizakaBatch2?: boolean;
  /** 若为 Wave 1 日和坂西延陶艺工坊扩展地点，随 V2.5 制作/寄售开关启用（默认关） */
  wave1PotteryQuarter?: boolean;
  /** 若为 Wave 1 棱光坊画廊副馆扩展地点，随 V2.5 制作/寄售开关启用（默认关） */
  wave1RyokobouGallery?: boolean;
  /** 若为 Wave 1 花房与爵士黑胶行扩展地点，随 V2.5 打工开关 city.jobs.enabled 启用（默认关） */
  wave1EastFlowerJazz?: boolean;
  /** 若为 Wave 3 Stage A（东云新都心 / 墨染町）可经过观光地点，受独立开关 city.expansion.wave3StageA 与城市域准入谓词门控（默认关） */
  wave3StageA?: boolean;
  /** Stage B 的六处站前支路，准入依赖 Stage A 和 Stage B。 */
  wave3StageB?: boolean;
  /** 建筑/立面主入口朝向（EXPANSION-ROADMAP 决定 ④-c：东侧花房与爵士黑胶行固定朝向 +X） */
  entryFacing?: '+X' | '-X' | '+Z' | '-Z';
  /**
   * 若为支路扩展地点，声明仅双向挂接的父节点列表（防同区扇出膨胀突破 exits <= 24 红线）。
   * 双向挂接同时约束 here.exits / travel 候选出口与 planRoute 路径拼接：进出支路必须经由挂接父节点，禁止普通同站步行兜底绕过。
   */
  attachedTo?: readonly string[];
  /** 若为私有住处（hidden: true），绑定所属住宅区公开街口地点编号 */
  residentialHub?: string;
  /** 若为私有住处，附带门牌、楼层、窗景与上下楼分钟元数据 */
  homeSpec?: HomeUnitSpec;
  /** 地点声明的能力（V2.1 / AD-1）：动作注册表按此判定地点能否执行对应能力动作 */
  capabilities: readonly Capability[];
  /** 这里能做的动作（给视图看的提示；真正的判定在动作处理器里） */
  actions: string[];
  blurb: string;
  source: string;
  fictional: boolean;
  /** 不公开的节点：不进公开视图、现场视图的去处、外部 bot 的任何视图；外部 bot 走不到 */
  hidden?: boolean;
}

const BASE_ACTIONS = ['say', 'travel', 'consume', 'give', 'read_item', 'inspect_item'];
const STATION_ACTIONS = [...BASE_ACTIONS, 'buy', 'store_locker', 'take_locker', 'drift_book', 'take_book', 'stamp_station'];
const STATION_CAPABILITIES: readonly Capability[] = [
  { kind: 'vending' },
  { kind: 'locker', scope: 'station' },
  { kind: 'stamp_desk' },
  { kind: 'book_corner', mode: 'drift' },
  { kind: 'postbox' },
];
const RESERVATION_SLOTS: readonly string[] = ['17:30', '18:00', '18:30', '19:00', '19:30', '20:00'];

const BASE_PLACES: readonly Place[] = [
  // ── 日和坂 ──
  {
    id: 'hiyorizaka:station',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '日和坂站',
    type: 'station',
    indoor: true,
    hours: null,
    capacity: 400,
    station: 'st:hiyorizaka',
    walkMinutes: 0,
    rain: 'none',
    goods: [],
    capabilities: STATION_CAPABILITIES,
    actions: STATION_ACTIONS,
    blurb: '检票口外的大厅，人来人往，角落摆着 24 小时自动售货机、投币储物柜和漂流书角。',
    source: 'prototype-network',
    fictional: false,
  },
  {
    id: 'hiyorizaka:ekimae-plaza',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '日和坂站东口站前广场',
    type: 'plaza',
    indoor: false,
    hours: null,
    capacity: 80,
    station: 'st:hiyorizaka',
    walkMinutes: 2,
    rain: 'notice',
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['plaza:wait'] }, { kind: 'postbox' }],
    actions: BASE_ACTIONS,
    blurb: '等人的地方。长椅不多，傍晚最热闹。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'hiyorizaka:ekimae-conbini',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '便利店「灯笼屋·日和坂站前」',
    type: 'shop',
    indoor: true,
    hours: null,
    capacity: 20,
    station: 'st:hiyorizaka',
    walkMinutes: 3,
    rain: 'none',
    goods: [
      ...CONBINI_GOODS,
      { sku: 'seasonal_fruit_jam', type: 'seasonal_fruit_jam', name: '时令果酱', priceYen: 420, craftOnly: true },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'workplace', jobs: ['hiyorizaka:conbini-stock'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '二十四小时开着，提供透明雨伞与夜间歇脚简餐。下雨天门口的伞架会空得很快。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:fukogawa-riverbank',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '浮光川河岸',
    type: 'riverside',
    indoor: false,
    hours: null,
    capacity: 120,
    station: 'st:hiyorizaka',
    walkMinutes: 18,
    rain: 'closed',
    goods: [],
    capabilities: [
      { kind: 'trace_spot', label: '河堤木牌' },
      // The first one offered becomes the example in every view here, so the winter one leads while it is in season.
      { kind: 'activities', ids: ['fukogawa:ice-sculpture', 'fukogawa:watch-river', 'fukogawa:stroll'] },
      { kind: 'workplace', jobs: ['hiyorizaka:riverbank-care'] },
    ],
    actions: BASE_ACTIONS,
    blurb: '河堤上的步道，天晴的傍晚能看到很远的桥。下雨时堤上很滑，不开放。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'hiyorizaka:bookshop',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '站前书店',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '21:00' },
    capacity: 28,
    station: 'st:hiyorizaka',
    walkMinutes: 4,
    rain: 'none',
    goods: [
      { sku: 'paperback', type: 'paperback', name: '文库本', priceYen: 800 },
      { sku: 'notebook', type: 'notebook', name: '笔记本', priceYen: 600 },
      { sku: 'postcard', type: 'postcard', name: '明信片', priceYen: 150 },
    ],
    capabilities: [{ kind: 'shop' }, { kind: 'activities', ids: ['ekimae-books:browse'] }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '车站出口拐个弯就到的小书店，门口摆着当月新刊与文具架，雨天也常有人进来翻两页书。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:shotengai',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '日和通商店街',
    type: 'shop',
    indoor: false,
    hours: { open: '10:00', close: '20:00' },
    capacity: 60,
    station: 'st:hiyorizaka',
    walkMinutes: 4,
    rain: 'none',
    goods: [
      { sku: 'black_tea', type: 'black_tea', name: '红茶', priceYen: 420 },
      { sku: 'cabbage', type: 'cabbage', name: '卷心菜', priceYen: 195 },
      { sku: 'carrot', type: 'carrot', name: '胡萝卜', priceYen: 75 },
      { sku: 'fish', type: 'fish', name: '鲜鱼', priceYen: 480 },
      { sku: 'fruit', type: 'fruit', name: '水果', priceYen: 200 },
      { sku: 'onion', type: 'onion', name: '洋葱', priceYen: 80 },
      { sku: 'potato', type: 'potato', name: '土豆', priceYen: 85 },
      { sku: 'pumpkin', type: 'pumpkin', name: '南瓜', priceYen: 260 },
      { sku: 'korokke', type: 'korokke', name: '可乐饼', priceYen: 120 },
      { sku: 'grilled_fish_set', type: 'grilled_fish_set', name: '烤鱼定食', priceYen: 800 },
    ],
    delivery: {
      hours: [{ open: '10:30', close: '19:30' }],
      goods: [
        { sku: 'bento_grilled_fish', type: 'bento_grilled_fish', name: '烤鱼便当', priceYen: 850 },
        { sku: 'bento_karaage', type: 'bento_karaage', name: '炸鸡便当', priceYen: 800 },
        { sku: 'bento_hamburg', type: 'bento_hamburg', name: '汉堡排便当', priceYen: 900 },
      ],
      deliveryFeeYen: 300,
      minOrderYen: 1500,
      maxItems: 8,
      etaMinutes: { min: 20, max: 30 },
      rainDelayMinutes: 10,
    },
    capabilities: [
      { kind: 'shop' },
      { kind: 'workbench', recipes: ['recipe:homemade_bento'] },
      { kind: 'activities', ids: ['shotengai:stroll'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '从站前一路延伸到坡脚的老商店街，八百屋、鲜鱼摊、炸物铺和小食堂挨在一起，傍晚最有烟火气。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:bakery',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '面包房「小麦坡」',
    type: 'shop',
    indoor: true,
    hours: { open: '08:00', close: '19:00' },
    closedWeekdays: [1],
    capacity: 16,
    station: 'st:hiyorizaka',
    walkMinutes: 7,
    rain: 'none',
    goods: [
      { sku: 'bread', type: 'bread', name: '面包', priceYen: 60 },
      { sku: 'melon_pan', type: 'melon_pan', name: '菠萝包', priceYen: 220 },
      { sku: 'cream_bun', type: 'cream_bun', name: '奶油面包', priceYen: 240 },
      { sku: 'bakery_set', type: 'bakery_set', name: '堂食面包套餐', priceYen: 600 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'workbench', recipes: ['recipe:seasonal_pastry_box'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '坡道半腰的木框小面包房，早上刚出炉时整条巷子都是黄油香，靠窗留着两张可以堂食的小桌。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:ramen-shop',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '拉面店「坂の湯气」',
    type: 'restaurant',
    indoor: true,
    hours: { open: '11:00', close: '22:00' },
    hourWindows: [
      { open: '11:00', close: '14:00' },
      { open: '17:00', close: '22:00' },
    ],
    capacity: 14,
    station: 'st:hiyorizaka',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'ramen', type: 'ramen', name: '拉面', priceYen: 950 },
      { sku: 'ramen_set', type: 'ramen_set', name: '拉面饺子套餐', priceYen: 1200 },
    ],
    delivery: {
      hours: [
        { open: '11:00', close: '13:30' },
        { open: '17:00', close: '21:30' },
      ],
      goods: [
        { sku: 'takeout_ramen', type: 'takeout_ramen', name: '出前酱油拉面', priceYen: 1050 },
        { sku: 'takeout_ramen_set', type: 'takeout_ramen_set', name: '出前拉面饺子套餐', priceYen: 1300 },
        { sku: 'takeout_gyoza', type: 'takeout_gyoza', name: '煎饺（6个）', priceYen: 450 },
      ],
      deliveryFeeYen: 300,
      minOrderYen: 1500,
      maxItems: 8,
      etaMinutes: { min: 25, max: 35 },
      rainDelayMinutes: 10,
    },
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '挂着藏青暖帘的窄门面拉面店，吧台后一直冒着热汤白气，分午市与晚市两段营业。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:sento',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '钱汤「日和汤」',
    type: 'bathhouse',
    indoor: true,
    hours: { open: '15:00', close: '23:00' },
    closedWeekdays: [4],
    capacity: 24,
    station: 'st:hiyorizaka',
    walkMinutes: 9,
    rain: 'none',
    goods: [
      { sku: 'milk', type: 'milk', name: '牛奶', priceYen: 260 },
      { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
    ],
    capabilities: [{ kind: 'shop' }, { kind: 'activities', ids: ['hiyoriyu:soak'] }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '带老式砖砌烟囱的街坊澡堂，池水清亮，泡完澡可以在番台旁的冷柜拿一瓶冰牛奶。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:supermarket',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '超市',
    type: 'shop',
    indoor: true,
    hours: { open: '09:00', close: '22:00' },
    capacity: 50,
    station: 'st:hiyorizaka',
    walkMinutes: 8,
    rain: 'none',
    goods: [
      { sku: 'rice', type: 'rice', name: '大米', priceYen: 680 },
      { sku: 'egg', type: 'egg', name: '鸡蛋', priceYen: 32 },
      { sku: 'pork', type: 'pork', name: '猪肉', priceYen: 720 },
      { sku: 'chicken', type: 'chicken', name: '鸡肉', priceYen: 510 },
      { sku: 'beef', type: 'beef', name: '牛肉', priceYen: 980 },
      { sku: 'fish', type: 'fish', name: '鲜鱼', priceYen: 480 },
      { sku: 'potato', type: 'potato', name: '土豆', priceYen: 85 },
      { sku: 'carrot', type: 'carrot', name: '胡萝卜', priceYen: 75 },
      { sku: 'onion', type: 'onion', name: '洋葱', priceYen: 80 },
      { sku: 'cabbage', type: 'cabbage', name: '卷心菜', priceYen: 195 },
      { sku: 'tofu', type: 'tofu', name: '豆腐', priceYen: 120 },
      { sku: 'miso', type: 'miso', name: '味噌', priceYen: 320 },
      { sku: 'curry_roux', type: 'curry_roux', name: '咖喱块', priceYen: 280 },
      { sku: 'flour', type: 'flour', name: '面粉', priceYen: 280 },
      { sku: 'pasta', type: 'pasta', name: '意面', priceYen: 250 },
      { sku: 'noodle', type: 'noodle', name: '面条', priceYen: 160 },
      { sku: 'milk', type: 'milk', name: '牛奶', priceYen: 260 },
      { sku: 'cheese', type: 'cheese', name: '奶酪', priceYen: 340 },
      { sku: 'butter', type: 'butter', name: '黄油', priceYen: 480 },
      { sku: 'pumpkin', type: 'pumpkin', name: '南瓜', priceYen: 260 },
      { sku: 'bitter_melon', type: 'bitter_melon', name: '苦瓜', priceYen: 220 },
      { sku: 'natto', type: 'natto', name: '纳豆', priceYen: 120 },
      { sku: 'green_pepper', type: 'green_pepper', name: '青椒', priceYen: 45 },
      { sku: 'bread', type: 'bread', name: '面包', priceYen: 60 },
      { sku: 'onigiri', type: 'onigiri', name: '饭团', priceYen: 170 },
      { sku: 'fruit', type: 'fruit', name: '水果', priceYen: 200 },
      { sku: 'pudding_cup', type: 'pudding_cup', name: '布丁杯', priceYen: 160 },
      { sku: 'chocolate', type: 'chocolate', name: '巧克力', priceYen: 180 },
      { sku: 'cookie', type: 'cookie', name: '曲奇', priceYen: 230 },
      { sku: 'black_tea', type: 'black_tea', name: '红茶', priceYen: 420 },
      { sku: 'coffee_beans', type: 'coffee_beans', name: '咖啡豆', priceYen: 520 },
      { sku: 'cola', type: 'cola', name: '可乐', priceYen: 160 },
    ],
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '住宅区主路旁的中型生鲜超市，生鲜蔬果、肉蛋乳品与日常粮油一应俱全，傍晚常能遇到下班采买的街坊。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:konbini',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '坂上便利店',
    type: 'shop',
    indoor: true,
    hours: null,
    capacity: 20,
    station: 'st:hiyorizaka',
    walkMinutes: 9,
    rain: 'none',
    goods: [
      { sku: 'bread', type: 'bread', name: '面包', priceYen: 60 },
      { sku: 'chips', type: 'chips', name: '薯片', priceYen: 170 },
      { sku: 'chocolate', type: 'chocolate', name: '巧克力', priceYen: 180 },
      { sku: 'cola', type: 'cola', name: '可乐', priceYen: 160 },
      { sku: 'cookie', type: 'cookie', name: '曲奇', priceYen: 230 },
      { sku: 'curry_roux', type: 'curry_roux', name: '咖喱块', priceYen: 280 },
      { sku: 'egg', type: 'egg', name: '鸡蛋', priceYen: 32 },
      { sku: 'melon_soda', type: 'melon_soda', name: '蜜瓜苏打', priceYen: 160 },
      { sku: 'milk', type: 'milk', name: '牛奶', priceYen: 260 },
      { sku: 'natto', type: 'natto', name: '纳豆', priceYen: 120 },
      { sku: 'noodle', type: 'noodle', name: '面条', priceYen: 160 },
      { sku: 'onigiri', type: 'onigiri', name: '饭团', priceYen: 170 },
      { sku: 'pudding_cup', type: 'pudding_cup', name: '布丁杯', priceYen: 160 },
      { sku: 'tofu', type: 'tofu', name: '豆腐', priceYen: 120 },
      { sku: 'umbrella', type: 'umbrella', name: '透明雨伞', priceYen: 550 },
      { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
    ],
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '日和坂坡上的二十四小时便利店，深夜也亮着白灯，零嘴饮料、应急食材与透明雨伞随时都能买到。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:park',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '坂上公园',
    type: 'park',
    indoor: false,
    hours: null,
    capacity: 80,
    station: 'st:hiyorizaka',
    walkMinutes: 19,
    rain: 'notice',
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['saka-park:bench'] }],
    actions: BASE_ACTIONS,
    blurb: '坡顶一带被樱木与长椅围起来的小公园，晴天晒太阳很舒服，傍晚能望见坡下的屋顶灯火。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'hiyorizaka:cafe',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '巷口咖啡店',
    type: 'cafe',
    indoor: true,
    hours: { open: '08:00', close: '19:00' },
    capacity: 14,
    station: 'st:hiyorizaka',
    walkMinutes: 15,
    rain: 'none',
    goods: [
      { sku: 'coffee', type: 'coffee', name: '手冲咖啡', priceYen: 500 },
      { sku: 'cake_set', type: 'cake_set', name: '蛋糕套餐', priceYen: 950 },
      { sku: 'coffee_beans', type: 'coffee_beans', name: '咖啡豆', priceYen: 520 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'workbench', recipes: ['recipe:drip_bag_pack', 'recipe:hand_drip_coffee'] },
      { kind: 'activities', ids: ['alley-cafe:window'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '通往浮光川巷口的安静小咖啡店，木桌配手冲咖啡和现切蛋糕，适合带本书坐一个下午。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:shrine',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '日和神社',
    type: 'shrine',
    indoor: false,
    hours: { open: '06:00', close: '17:00' },
    capacity: 50,
    station: 'st:hiyorizaka',
    walkMinutes: 22,
    rain: 'notice',
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['hiyori-shrine:pray', 'hiyori-shrine:fortune'] }],
    actions: BASE_ACTIONS,
    blurb: '石阶之上藏在樟树影里的安静神社，朱红鸟居后挂着绘马架，晨间常能听见清脆的风铃声。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'hiyorizaka:library',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '区立图书馆',
    type: 'library',
    indoor: true,
    hours: { open: '09:00', close: '20:00' },
    closedWeekdays: [1],
    capacity: 60,
    station: 'st:hiyorizaka',
    walkMinutes: 15,
    rain: 'none',
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['library:study', 'library:papers'] }],
    actions: BASE_ACTIONS,
    blurb: '浮光川畔明亮安静的社区图书馆，两层阅览室窗外就是河岸树影，周一闭馆整理书架。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'hiyorizaka:kappo-mizune',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '割烹「水音」',
    type: 'restaurant',
    indoor: true,
    hours: { open: '17:00', close: '22:30' },
    capacity: 24,
    station: 'st:hiyorizaka',
    walkMinutes: 14,
    rain: 'none',
    goods: [],
    reservation: {
      reservationOnly: true,
      slots: RESERVATION_SLOTS,
      privateRooms: 6,
      courses: [
        { id: 'mizune_a', name: '水音·旬彩怀石', priceYen: 9000, durationMinutes: 120 },
        { id: 'mizune_b', name: '水音·特选割烹', priceYen: 14000, durationMinutes: 120 },
      ],
      menu: [
        { id: 'mizune_app_chawanmushi', name: '海胆松叶蟹茶碗蒸', category: 'appetizer', priceYen: 1800, limited: false },
        { id: 'mizune_app_sashimi', name: '旬鱼刺身五点盛', category: 'appetizer', priceYen: 3600, limited: false },
        { id: 'mizune_app_ankimo', name: '柚子醋蒸鮟鱇鱼肝', category: 'appetizer', priceYen: 2200, limited: true },
        { id: 'mizune_main_nodoguro', name: '炭火盐烤喉黑鱼', category: 'main', priceYen: 4800, limited: true },
        { id: 'mizune_main_wagyu', name: '黑毛和牛西京烧', category: 'main', priceYen: 5800, limited: false },
        { id: 'mizune_main_tempura', name: '当季野菜与车虾天妇罗', category: 'main', priceYen: 3400, limited: false },
        { id: 'mizune_main_taimeshi', name: '土锅鲷鱼炊饭', category: 'main', priceYen: 3800, limited: false },
        { id: 'mizune_des_warabi', name: '本蕨饼配黑蜜焙茶冰淇淋', category: 'dessert', priceYen: 1200, limited: false },
        { id: 'mizune_des_yuzu_monaka', name: '柚子白豆沙最中', category: 'dessert', priceYen: 1400, limited: true },
        { id: 'mizune_drk_junmai', name: '纯米大吟酿（一合）', category: 'drink', priceYen: 1800, limited: false },
        { id: 'mizune_drk_yuzu_soda', name: '鲜榨柚子气泡饮', category: 'drink', priceYen: 900, limited: false },
        { id: 'mizune_drk_gyokuro', name: '冰滴宇治玉露茶', category: 'drink', priceYen: 1200, limited: true },
      ],
    },
    capabilities: [{ kind: 'activities', ids: ['mizune:menu'] }],
    actions: BASE_ACTIONS,
    blurb: '浮光川畔藏在竹篱后的全预约制割烹料理，木廊深处设有多间静谧包间，傍晚门前亮起暖黄提灯。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'hiyorizaka:kawahana',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '花店「川花」',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '20:00' },
    capacity: 16,
    station: 'st:hiyorizaka',
    walkMinutes: 12,
    rain: 'none',
    goods: [
      { sku: 'gift_bouquet_small', type: 'gift_bouquet_small', name: '小花束', priceYen: 2500 },
      { sku: 'gift_bouquet', type: 'gift_bouquet', name: '花束', priceYen: 6000 },
      { sku: 'gift_flower_basket', type: 'gift_flower_basket', name: '花篮', priceYen: 12000 },
    ],
    capabilities: [{ kind: 'shop' }, { kind: 'activities', ids: ['kawahana:flowers'] }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '浮光川畔摆满当季鲜切花的小花店，门口水桶里浸着清晨刚理好的花枝，也能现扎花束与礼篮。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: HOUSE_ENTRANCE,
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '小屋门口',
    type: 'entrance',
    indoor: false,
    hours: null,
    capacity: 12,
    station: 'st:hiyorizaka',
    walkMinutes: 12,
    rain: 'none',
    goods: [],
    capabilities: [],
    actions: [],
    blurb: '',
    source: 'fictional',
    fictional: true,
    hidden: true,
  },
  // ── 棱光街 ──
  {
    id: 'ryokogai:station',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '棱光街站',
    type: 'station',
    indoor: true,
    hours: null,
    capacity: 500,
    station: 'st:ryokogai',
    walkMinutes: 0,
    rain: 'none',
    goods: [],
    capabilities: STATION_CAPABILITIES,
    actions: STATION_ACTIONS,
    blurb: '东口的检票口外，头顶是百货店的连廊，角落设 24 小时自动售货机、投币储物柜与漂流书角。',
    source: 'prototype-network',
    fictional: false,
  },
  {
    id: 'ryokogai:kissa-tomoshibi',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '喫茶「灯」',
    type: 'cafe',
    indoor: true,
    hours: { open: '08:00', close: '21:00' },
    capacity: 16,
    station: 'st:ryokogai',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'coffee', type: 'coffee', name: '混合咖啡', priceYen: 450 },
      { sku: 'milk_tea', type: 'milk_tea', name: '皇家奶茶', priceYen: 500 },
      { sku: 'cheesecake', type: 'cheesecake', name: '烤芝士蛋糕', priceYen: 520 },
      { sku: 'coffee_beans', type: 'coffee_beans', name: '店里的咖啡豆（100 克）', priceYen: 900 },
      { sku: 'drip_filter', type: 'drip_filter', name: '滤纸组', priceYen: 240, craftOnly: true },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'trace_spot', label: '吧台留言簿' },
      { kind: 'activities', ids: ['kissa:read', 'kissa:watch-street'] },
      { kind: 'workplace', jobs: ['ryokogai:kissa-prep'] },
      { kind: 'workbench', recipes: ['recipe:drip_bag_pack', 'recipe:hand_drip_coffee'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '一楼只有吧台和四张小桌，墙上挂着一盏老煤油灯。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:shiorido',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '书店「栞堂」',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '21:00' },
    capacity: 30,
    station: 'st:ryokogai',
    walkMinutes: 5,
    rain: 'none',
    goods: [
      { sku: 'paperback', type: 'paperback', name: '文库本', priceYen: 800 },
      { sku: 'postcard', type: 'postcard', name: '明信片', priceYen: 150 },
      { sku: 'letter_paper', type: 'letter_paper', name: '信纸', priceYen: 180 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'book_corner', mode: 'shelf' },
      { kind: 'trace_spot', label: '荐书黑板' },
      { kind: 'activities', ids: ['shiorido:browse'] },
      { kind: 'postbox' },
      { kind: 'workplace', jobs: ['ryokogai:shiorido-shelve'] },
      { kind: 'workbench', recipes: ['recipe:indie_zine'] },
    ],
    actions: [...BASE_ACTIONS, 'buy', 'drift_book', 'take_book'],
    blurb: '两层的小书店，楼梯转角摆着店员手写的推荐卡，一角还设着古书二手架。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:ekimae-conbini',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '便利店「灯笼屋·棱光街东口」',
    type: 'shop',
    indoor: true,
    hours: null,
    capacity: 20,
    station: 'st:ryokogai',
    walkMinutes: 3,
    rain: 'none',
    goods: [
      ...CONBINI_GOODS,
      { sku: 'drip_filter', type: 'drip_filter', name: '滤纸组', priceYen: 240, craftOnly: true },
    ],
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '二十四小时亮着灯的街角便利店，深夜也能买到透明雨伞与热简餐。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:suzuran-closet',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '服饰店「铃兰衣橱」',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '21:00' },
    capacity: 24,
    station: 'st:ryokogai',
    walkMinutes: 5,
    rain: 'none',
    goods: apparelWindowForPlace('ryokogai:suzuran-closet', '2026-11-18').map((e) => ({
      sku: e.sku,
      type: 'apparel_bundle',
      name: e.name,
      priceYen: e.priceYen,
      assetId: e.assetId,
      contentTier: e.tier,
    })),
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '挂满当季针织衫、百褶裙与通勤外套的街角衣橱，木衣架按色系排得很整齐。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:boardgame-chaya',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '桌游茶屋「路地裏」',
    type: 'cafe',
    indoor: true,
    hours: null,
    capacity: 24,
    station: 'st:ryokogai',
    walkMinutes: 5,
    rain: 'none',
    goods: [
      { sku: 'green_tea', type: 'green_tea', name: '瓶装绿茶', priceYen: 150 },
      { sku: 'cookie', type: 'cookie', name: '小袋曲奇', priceYen: 220 },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'game_tables', games: ['liars_dice', 'color_chain'] },
      { kind: 'auction_house' },
      { kind: 'activities', ids: ['chaya:kifu'] },
    ],
    actions: [...BASE_ACTIONS, 'buy', 'open_table', 'join_table', 'start_table', 'game_act', 'leave_table', 'auction_bid', 'auction_view'],
    blurb: '巷子深处的木门帘后摆着几张原木桌与旧物展柜，雨天也点着暖灯照常营业。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:minami-park',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '南棱光公园',
    type: 'park',
    indoor: false,
    hours: null,
    capacity: 100,
    station: 'st:ryokogai',
    walkMinutes: 7,
    rain: 'notice',
    goods: [],
    capabilities: [{ kind: 'activities', ids: ['minami-park:bench'] }],
    actions: BASE_ACTIONS,
    blurb: '楼群中间的一片草坪，天好的时候坐满了人。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'ryokogai:seiryo',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '意式「星棱」',
    type: 'restaurant',
    indoor: true,
    hours: { open: '17:00', close: '22:30' },
    capacity: 18,
    station: 'st:ryokogai',
    walkMinutes: 7,
    rain: 'none',
    goods: [],
    reservation: {
      reservationOnly: true,
      slots: RESERVATION_SLOTS,
      privateRooms: 4,
      courses: [
        { id: 'seiryo_a', name: '星棱·主厨晚宴', priceYen: 12000, durationMinutes: 120 },
        { id: 'seiryo_b', name: '星棱·甄选品鉴', priceYen: 16000, durationMinutes: 120 },
      ],
      menu: [
        { id: 'seiryo_app_burrata', name: '水牛布拉塔奶酪配无花果火腿', category: 'appetizer', priceYen: 2400, limited: false },
        { id: 'seiryo_app_carpaccio', name: '真鲷薄切配柑橘橄榄油', category: 'appetizer', priceYen: 2800, limited: false },
        { id: 'seiryo_app_uni_bruschetta', name: '海胆黑松露意式烤面包', category: 'appetizer', priceYen: 3200, limited: true },
        { id: 'seiryo_main_truffle_tagliolini', name: '手工细面配黑松露黄油酱', category: 'main', priceYen: 4600, limited: true },
        { id: 'seiryo_main_lobster_risotto', name: '龙虾高汤藏红花烩饭', category: 'main', priceYen: 5400, limited: false },
        { id: 'seiryo_main_bistecca', name: '炭烤熟成和牛里脊配迷迭香', category: 'main', priceYen: 7200, limited: false },
        { id: 'seiryo_main_acqua_pazza', name: '意式海鲜白葡萄酒煮金目鲷', category: 'main', priceYen: 5600, limited: false },
        { id: 'seiryo_des_tiramisu', name: '星棱手打马斯卡彭提拉米苏', category: 'dessert', priceYen: 1600, limited: false },
        { id: 'seiryo_des_pistachio_gelato', name: '西西里开心果意式冰淇淋', category: 'dessert', priceYen: 1500, limited: true },
        { id: 'seiryo_drk_barolo', name: '皮埃蒙特红葡萄酒（杯）', category: 'drink', priceYen: 2200, limited: false },
        { id: 'seiryo_drk_blood_orange', name: '西西里血橙苏打', category: 'drink', priceYen: 1000, limited: false },
        { id: 'seiryo_drk_espresso_tonic', name: '冷萃浓缩汤力特调', category: 'drink', priceYen: 1100, limited: false },
      ],
    },
    capabilities: [{ kind: 'activities', ids: ['seiryo:window'] }],
    actions: BASE_ACTIONS,
    blurb: '棱光街东口安静小楼二层的预约制意式餐厅，黄铜壁灯与深胡桃木餐桌之间留出独立包间。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'ryokogai:shirozato',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '洋果子「白砂糖房」',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '20:00' },
    capacity: 18,
    station: 'st:ryokogai',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'gift_macaron_box', type: 'gift_macaron_box', name: '马卡龙礼盒', priceYen: 2800 },
      { sku: 'gift_whole_cake', type: 'gift_whole_cake', name: '整颗蛋糕', priceYen: 4500 },
    ],
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '橱窗干净明亮的洋果子工坊，冷藏柜里排着马卡龙礼盒与现裱整颗蛋糕，系上缎带就能拎走。',
    source: 'fictional',
    fictional: true,
  },
  // ── 云港 ──
  {
    id: 'kumominato:station',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '云港站',
    type: 'station',
    indoor: true,
    hours: null,
    capacity: 600,
    station: 'st:kumominato',
    walkMinutes: 0,
    rain: 'none',
    goods: [],
    capabilities: [
      ...STATION_CAPABILITIES,
      { kind: 'workplace', jobs: ['kumominato:station-guide'] },
      { kind: 'activities', ids: ['kumominato:departures'] },
    ],
    actions: STATION_ACTIONS,
    blurb: '南口的检票口外，立着 24 小时自动售货机、投币储物柜与漂流书角。',
    source: 'prototype-network',
    fictional: false,
  },
  {
    id: 'kumominato:south-conbini',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '便利店「灯笼屋·云港南口」',
    type: 'shop',
    indoor: true,
    hours: null,
    capacity: 20,
    station: 'st:kumominato',
    walkMinutes: 3,
    rain: 'none',
    goods: CONBINI_GOODS,
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '二十四小时开着，备有 550 空币透明雨伞与晚归歇脚简餐。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:southern-terrace',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '云港南口露台步道',
    type: 'promenade',
    indoor: false,
    hours: null,
    capacity: 120,
    station: 'st:kumominato',
    walkMinutes: 4,
    rain: 'notice',
    goods: [],
    capabilities: [
      { kind: 'trace_spot', label: '露台寄语牌' },
      { kind: 'activities', ids: ['terrace:watch-ships'] },
    ],
    actions: BASE_ACTIONS,
    blurb: '架在铁轨上方的步道，能看见电车一列一列地进站。',
    source: 'prototype-spaces',
    fictional: false,
  },
  {
    id: 'kumominato:muginohi',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '面包店「麦之灯」',
    type: 'shop',
    indoor: true,
    hours: { open: '08:00', close: '20:00' },
    capacity: 18,
    station: 'st:kumominato',
    walkMinutes: 5,
    rain: 'none',
    goods: [
      { sku: 'melon_pan', type: 'melon_pan', name: '菠萝包', priceYen: 230 },
      { sku: 'cream_bun', type: 'cream_bun', name: '奶油面包', priceYen: 260 },
      { sku: 'cookie', type: 'cookie', name: '手工曲奇', priceYen: 280 },
      { sku: 'seasonal_fruit_jam', type: 'seasonal_fruit_jam', name: '时令果酱', priceYen: 420, craftOnly: true },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'trace_spot', label: '食客便签墙' },
      { kind: 'workbench', recipes: ['recipe:seasonal_pastry_box'] },
      { kind: 'activities', ids: ['muginohi:oven'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '出炉的时间写在门口的小黑板上。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:kamitsuki',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '文具店「纸月」',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '20:00' },
    capacity: 20,
    station: 'st:kumominato',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'notebook', type: 'notebook', name: '线装笔记本', priceYen: 600 },
      { sku: 'postcard', type: 'postcard', name: '明信片', priceYen: 150 },
      { sku: 'letter_paper', type: 'letter_paper', name: '信纸', priceYen: 180 },
      { sku: 'fountain_ink_vial', type: 'fountain_ink_vial', name: '分装彩墨', priceYen: 480, craftOnly: true },
    ],
    capabilities: [
      { kind: 'shop' },
      { kind: 'postbox' },
      { kind: 'workbench', recipes: ['recipe:handpainted_postcards'] },
      { kind: 'activities', ids: ['kamitsuki:ink', 'kamitsuki:postcard'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '试写台上放着几十种墨水，纸是随便用的。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:lumiere-atelier',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '买手店「光廊成衣」',
    type: 'shop',
    indoor: true,
    hours: { open: '11:00', close: '21:00' },
    capacity: 22,
    station: 'st:kumominato',
    walkMinutes: 6,
    rain: 'none',
    goods: apparelWindowForPlace('kumominato:lumiere-atelier', '2026-11-18').map((e) => ({
      sku: e.sku,
      type: 'apparel_bundle',
      name: e.name,
      priceYen: e.priceYen,
      assetId: e.assetId,
      contentTier: e.tier,
    })),
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '落地玻璃橱窗里陈列着都会连衣裙、派对礼服与度假泳装，试衣镜旁点着暖光灯。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:velours-intime',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '私密精品店「丝绒私语」',
    type: 'shop',
    indoor: true,
    hours: { open: '12:00', close: '22:00' },
    capacity: 14,
    station: 'st:kumominato',
    walkMinutes: 7,
    rain: 'none',
    goods: apparelWindowForPlace('kumominato:velours-intime', '2026-11-18').map((e) => ({
      sku: e.sku,
      type: 'apparel_bundle',
      name: e.name,
      priceYen: e.priceYen,
      assetId: e.assetId,
      contentTier: e.tier,
    })),
    capabilities: [{ kind: 'shop' }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '深色丝绒帘幕后的安静买手店，所有贴身内衣与私密礼服都装在无字缎带礼盒里交付。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:kumokaidan',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '法式「云阶」',
    type: 'restaurant',
    indoor: true,
    hours: { open: '17:00', close: '23:00' },
    capacity: 18,
    station: 'st:kumominato',
    walkMinutes: 8,
    rain: 'none',
    goods: [],
    reservation: {
      reservationOnly: true,
      slots: RESERVATION_SLOTS,
      privateRooms: 4,
      courses: [
        { id: 'kumokaidan_a', name: '云阶·法式经典', priceYen: 15000, durationMinutes: 150 },
        { id: 'kumokaidan_b', name: '云阶·云端主厨', priceYen: 20000, durationMinutes: 150 },
      ],
      menu: [
        { id: 'kumokaidan_app_consomme', name: '法式澄清牛尾清汤冻配鱼子酱', category: 'appetizer', priceYen: 4200, limited: true },
        { id: 'kumokaidan_app_foie_gras', name: '香煎鹅肝配焦糖苹果酱', category: 'appetizer', priceYen: 4600, limited: false },
        { id: 'kumokaidan_app_scallop', name: '北海道帆立贝塔塔配香槟冻', category: 'appetizer', priceYen: 3600, limited: false },
        { id: 'kumokaidan_main_lobster', name: '布列塔尼蓝龙虾配白兰地奶油汁', category: 'main', priceYen: 8800, limited: true },
        { id: 'kumokaidan_main_rossini', name: '罗西尼风格菲力牛排', category: 'main', priceYen: 9600, limited: false },
        { id: 'kumokaidan_main_duck', name: '低温慢烤油封鸭腿配黑樱桃汁', category: 'main', priceYen: 6400, limited: false },
        { id: 'kumokaidan_main_turbot', name: '香草黄油煎多宝鱼配白葡萄酒汁', category: 'main', priceYen: 7400, limited: false },
        { id: 'kumokaidan_des_millefeuille', name: '焦糖香草千层酥', category: 'dessert', priceYen: 2200, limited: false },
        { id: 'kumokaidan_des_souffle', name: '现烤大溪地香草舒芙蕾', category: 'dessert', priceYen: 2600, limited: true },
        { id: 'kumokaidan_drk_champagne', name: '年份香槟（杯）', category: 'drink', priceYen: 3200, limited: true },
        { id: 'kumokaidan_drk_burgundy', name: '勃艮第黑皮诺（杯）', category: 'drink', priceYen: 2800, limited: false },
        { id: 'kumokaidan_drk_white_grape', name: '霞多丽无酒精起泡葡萄汁', category: 'drink', priceYen: 1500, limited: false },
      ],
    },
    capabilities: [{ kind: 'activities', ids: ['kumokaidan:menu'] }],
    actions: BASE_ACTIONS,
    blurb: '云港南口高楼之上的全预约制法式餐厅，宽阔落地窗映着夜色与泊港航灯，设有独立私密包间。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: 'kumominato:shiobako',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '饰品杂货「潮汐匣」',
    type: 'shop',
    indoor: true,
    hours: { open: '11:00', close: '21:00' },
    capacity: 20,
    station: 'st:kumominato',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'gift_aroma_candle', type: 'gift_aroma_candle', name: '香薰蜡烛', priceYen: 3500 },
      { sku: 'gift_hair_ornament', type: 'gift_hair_ornament', name: '发饰', priceYen: 4800 },
      { sku: 'gift_bracelet', type: 'gift_bracelet', name: '手链', priceYen: 15000 },
    ],
    capabilities: [{ kind: 'shop' }, { kind: 'activities', ids: ['shiobako:trinkets'] }],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '云港南口安静的礼饰杂货店，玻璃展台里陈列着香薰蜡烛、发饰与细银手链，每件都配浅色礼盒。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: SKYPORT_PIER,
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    name: '云港飞艇栈桥',
    type: 'promenade',
    indoor: false,
    hours: null,
    capacity: 120,
    station: 'st:kumominato',
    walkMinutes: 4,
    rain: 'notice',
    goods: [],
    wave1SkyportPier: true,
    attachedTo: ['kumominato:station', 'kumominato:southern-terrace'],
    capabilities: [
      { kind: 'trace_spot', label: '栈桥栏杆留言牌' },
      {
        kind: 'activities',
        ids: ['skyport:watch-airships', 'skyport:listen-buskers', 'skyport:watch-sea'],
      },
    ],
    actions: BASE_ACTIONS,
    blurb: '架在云港高处的飞艇栈桥，系留塔与候船廊连着看海的观景台，南侧廊下傍晚常有街头乐手演奏。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: NORTH_BOATHOUSE,
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    name: '浮光川北岸赛艇库',
    type: 'riverside',
    indoor: false,
    hours: { open: '06:00', close: '19:00' },
    capacity: 40,
    station: 'st:hiyorizaka',
    walkMinutes: 24,
    rain: 'closed',
    goods: [],
    wave1HiyorizakaBatch2: true,
    attachedTo: ['hiyorizaka:fukogawa-riverbank'],
    capabilities: [
      { kind: 'trace_spot', label: '艇库留言板' },
      { kind: 'activities', ids: ['boathouse:watch-rowing', 'boathouse:skip-stones'] },
    ],
    actions: BASE_ACTIONS,
    blurb: '沿河堤下到水中的石砌驳岸，木桩栈桥一直伸到艇库门前。清早能看见赛艇出库，雨天随河岸关闭。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: EAST_TEAHOUSE,
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    name: '东坡展望茶亭',
    type: 'cafe',
    indoor: true,
    hours: { open: '09:00', close: '18:00' },
    capacity: 24,
    station: 'st:hiyorizaka',
    walkMinutes: 27,
    rain: 'none',
    goods: [],
    wave1HiyorizakaBatch2: true,
    attachedTo: ['hiyorizaka:shrine', 'hiyorizaka:park'],
    capabilities: [
      { kind: 'trace_spot', label: '茶亭芳名帖' },
      { kind: 'activities', ids: ['teahouse:telescope', 'teahouse:tea-rest'] },
    ],
    actions: BASE_ACTIONS,
    blurb: '神社与公园的小径在东坡亭下会合。宽檐遮着一排茶座，栏边的望远镜正对坡下的铁桥。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: EAST_FLOWER_JAZZ,
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '花房与爵士黑胶行',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '21:00' },
    capacity: 24,
    station: 'st:ryokogai',
    walkMinutes: 6,
    rain: 'none',
    goods: [
      { sku: 'mini_bouquet', type: 'mini_bouquet', name: '小束鲜切花', priceYen: 680 },
      { sku: 'mini_potted_plant', type: 'mini_potted_plant', name: '窗台小盆栽', priceYen: 980 },
      { sku: 'jazz_vinyl_ep', type: 'jazz_vinyl_ep', name: '爵士七寸黑胶', priceYen: 1480 },
      { sku: 'vinyl_coaster_set', type: 'vinyl_coaster_set', name: '黑胶纹杯垫', priceYen: 580 },
    ],
    wave1EastFlowerJazz: true,
    entryFacing: '+X',
    attachedTo: ['ryokogai:suzuran-closet', 'ryokogai:ekimae-conbini'],
    capabilities: [
      { kind: 'workplace', jobs: ['flower-jazz:florist-care', 'flower-jazz:vinyl-shelf'] },
      { kind: 'shop' },
      { kind: 'activities', ids: ['flower-jazz:listen-vinyl'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '棱光街东侧拱廊里的玻璃花房兼黑胶唱片行，门口朝向东侧拱廊，花架与木质唱片箱挨在一起，飘着淡花香与低缓的爵士乐。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: POTTERY_QUARTER,
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:ekimae',
    name: '日和陶艺工坊',
    type: 'shop',
    indoor: true,
    hours: { open: '10:00', close: '19:00' },
    capacity: 20,
    station: 'st:hiyorizaka',
    walkMinutes: 7,
    rain: 'none',
    goods: [
      { sku: 'clay_bisque_cup', type: 'clay_bisque_cup', name: '素坯茶杯', priceYen: 420 },
      { sku: 'clay_bisque_vase', type: 'clay_bisque_vase', name: '素坯花器', priceYen: 680 },
      { sku: 'glaze_pigment', type: 'glaze_pigment', name: '釉料包', priceYen: 260 },
    ],
    wave1PotteryQuarter: true,
    attachedTo: ['hiyorizaka:shotengai'],
    capabilities: [
      { kind: 'shop' },
      { kind: 'workbench', recipes: ['recipe:ceramic_tea_cup', 'recipe:ceramic_vase'] },
      {
        kind: 'consignment',
        types: [
          'ceramic_tea_cup',
          'ceramic_vase',
          'handpainted_postcard_set',
          'indie_zine',
          'mini_bouquet',
          'mini_potted_plant',
          'jazz_vinyl_ep',
          'vinyl_coaster_set',
        ],
        feePct: 10,
      },
      { kind: 'activities', ids: ['pottery:wheel'] },
    ],
    actions: [...BASE_ACTIONS, 'buy'],
    blurb: '日和通商店街西延坡巷里的红砖陶艺工坊，院里摆着素坯架、施釉工作台和一方手作陈设寄售木架。',
    source: 'fictional',
    fictional: true,
  },
  {
    id: RYOKOBOU_GALLERY,
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    name: '棱光坊画廊副馆',
    type: 'gallery',
    indoor: true,
    hours: { open: '10:00', close: '20:00' },
    capacity: 28,
    station: 'st:ryokogai',
    walkMinutes: 5,
    rain: 'none',
    goods: [],
    wave1RyokobouGallery: true,
    attachedTo: ['ryokogai:station', 'ryokogai:shiorido'],
    capabilities: [
      { kind: 'commission_board' },
      {
        kind: 'consignment',
        types: [
          'handpainted_postcard_set',
          'indie_zine',
          'ceramic_tea_cup',
          'ceramic_vase',
          'paperback',
          'booklet',
          'notebook',
        ],
        feePct: 10,
      },
      { kind: 'trace_spot', label: '观展留言簿' },
    ],
    actions: BASE_ACTIONS,
    blurb: '棱光街西向连廊旁的小巧画廊副馆，白墙展台边立着每日收购委托板、创作者寄售架与一本观展留言簿。',
    source: 'fictional',
    fictional: true,
  },
];

/** 预约制餐厅隐藏包间的稳定节点 ID：<主餐厅 ID>:room-<包间号>。 */
export const privateRoomPlaceId = (placeId: string, roomNumber: number): string => `${placeId}:room-${roomNumber}`;

/** 自动为每家带 reservation 的餐厅派生隐藏包间节点（hidden: true，不进公开视图与外人列表）。 */
function buildPrivateRoomPlaces(places: readonly Place[]): Place[] {
  const rooms: Place[] = [];
  for (const p of places) {
    const resv = p.reservation;
    if (!resv) continue;
    const count = Number.isInteger(resv.privateRooms) && resv.privateRooms > 0 ? resv.privateRooms : 0;
    for (let n = 1; n <= count; n++) {
      rooms.push({
        id: privateRoomPlaceId(p.id, n),
        area: p.area,
        neighborhood: p.neighborhood,
        name: `${p.name}·包间 ${n}`,
        type: 'restaurant',
        indoor: true,
        hours: null,
        capacity: 4,
        station: p.station,
        walkMinutes: p.walkMinutes,
        rain: 'none',
        goods: [],
        capabilities: [],
        actions: BASE_ACTIONS,
        blurb: '',
        source: 'fictional',
        fictional: true,
        hidden: true,
        privateRoomOf: p.id,
        roomNumber: n,
      });
    }
  }
  return rooms;
}

// ───────────────────────── 住宅区与私有住处目录（V2.2） ─────────────────────────

function makeUnits(
  districtId: ResidentialDistrictId,
  area: AreaId,
  buildingId: string,
  buildingName: string,
  hubPlaceId: string,
  streetAddress: string,
  slug: string,
  specs: readonly { unit: string; floor: number; tier: HomeTier; stairsMinutes: 1 | 2; windowView: string }[],
): HomeUnitSpec[] {
  return specs.map((s) => ({
    id: `${area}:home:${slug}-${s.unit}`,
    districtId,
    buildingId,
    buildingName,
    hubPlaceId,
    unit: s.unit,
    doorplate: `${streetAddress} ${buildingName} ${s.unit}`,
    floor: s.floor,
    tier: s.tier,
    windowView: s.windowView,
    stairsMinutes: s.stairsMinutes,
  }));
}

/** 四片住宅区目录：南巷「灯下公寓」12 间、露台南「汐见台」16 间、坂上「日向庄」8 间、河畔「柳巷长屋」6 间（共 42 间）。 */
export const RESIDENTIAL_DISTRICTS: readonly ResidentialDistrictSpec[] = [
  {
    id: 'south-alley',
    name: '南巷',
    area: 'ryokogai',
    neighborhood: 'ryokogai:east',
    hubPlaceId: 'ryokogai:south-alley',
    hubName: '棱光街·南巷',
    hubBlurb: '商业区背后的安静公寓街口，立着门牌一览、邻里板和两张长椅，下楼走几步就是书店和喫茶店。',
    station: 'st:ryokogai',
    walkMinutes: 6,
    buildingId: 'bldg:tomoshibi-apt',
    buildingName: '灯下公寓',
    streetAddress: '棱光街·南巷 9 号',
    blurb: '商业区背后的五层公寓，下楼就是书店和喫茶店，两条铁道线都到。',
    nearbyPlaceIds: ['ryokogai:minami-park', 'ryokogai:shiorido', 'ryokogai:kissa-tomoshibi', 'ryokogai:boardgame-chaya'],
    units: makeUnits(
      'south-alley',
      'ryokogai',
      'bldg:tomoshibi-apt',
      '灯下公寓',
      'ryokogai:south-alley',
      '棱光街·南巷 9 号',
      'tomoshibi',
      [
        // 低区 6 间（2–3 楼）
        { unit: '201', floor: 2, tier: 'low', stairsMinutes: 1, windowView: '南棱光公园树冠与巷口路灯' },
        { unit: '202', floor: 2, tier: 'low', stairsMinutes: 1, windowView: '商业街背面的街灯和招牌' },
        { unit: '203', floor: 2, tier: 'low', stairsMinutes: 1, windowView: '喫茶店暖黄窗格与石砖窄巷' },
        { unit: '301', floor: 3, tier: 'low', stairsMinutes: 1, windowView: '南棱光公园草坪与斜阳' },
        { unit: '302', floor: 3, tier: 'low', stairsMinutes: 1, windowView: '街灯和招牌交错的棱光街屋顶' },
        { unit: '303', floor: 3, tier: 'low', stairsMinutes: 1, windowView: '书店檐廊与晚间亮灯的茶屋巷口' },
        // 高区 6 间（4–5 楼）
        { unit: '401', floor: 4, tier: 'high', stairsMinutes: 2, windowView: '南棱光公园全景与东口连廊' },
        { unit: '402', floor: 4, tier: 'high', stairsMinutes: 2, windowView: '随天色变幻的商场外墙与街灯' },
        { unit: '403', floor: 4, tier: 'high', stairsMinutes: 2, windowView: '东口街区错落的瓦顶与灯火' },
        { unit: '501', floor: 5, tier: 'high', stairsMinutes: 2, windowView: '整片棱光街灯海与远处铁道光带' },
        { unit: '502', floor: 5, tier: 'high', stairsMinutes: 2, windowView: '变色商场立面与开阔夜空' },
        { unit: '503', floor: 5, tier: 'high', stairsMinutes: 2, windowView: '南巷屋脊与远眺云港方向的航灯' },
      ],
    ),
  },
  {
    id: 'terrace-south',
    name: '露台南',
    area: 'kumominato',
    neighborhood: 'kumominato:south',
    hubPlaceId: 'kumominato:terrace-south',
    hubName: '云港·露台南',
    hubBlurb: '吹得到海风的高层住宅中庭，设有门牌一览、邻里板和面向港湾的长椅，走几分钟就是露台步道与面包店。',
    station: 'st:kumominato',
    walkMinutes: 7,
    buildingId: 'bldg:shiomidai',
    buildingName: '汐见台',
    streetAddress: '云港·露台南路 18 号',
    blurb: '吹得到海风的高层公寓，高层看得到泊港飞艇和整片海湾，两条铁道线都到。',
    nearbyPlaceIds: ['kumominato:southern-terrace', 'kumominato:muginohi', 'kumominato:kamitsuki'],
    units: makeUnits(
      'terrace-south',
      'kumominato',
      'bldg:shiomidai',
      '汐见台',
      'kumominato:terrace-south',
      '云港·露台南路 18 号',
      'shiomidai',
      [
        // 低区 6 间（4–6 楼）
        { unit: '401', floor: 4, tier: 'low', stairsMinutes: 1, windowView: '露台步道灯柱与并列进站的电车' },
        { unit: '402', floor: 4, tier: 'low', stairsMinutes: 1, windowView: '港湾海风与面包店暖灯' },
        { unit: '501', floor: 5, tier: 'low', stairsMinutes: 1, windowView: '南口跨线轨道与黄昏云影' },
        { unit: '502', floor: 5, tier: 'low', stairsMinutes: 1, windowView: '海面薄雾与文具店屋檐' },
        { unit: '601', floor: 6, tier: 'low', stairsMinutes: 1, windowView: '云港南口步道与站前钟塔' },
        { unit: '602', floor: 6, tier: 'low', stairsMinutes: 1, windowView: '远方海湾与低空滑过的飞艇影' },
        // 高区 10 间（10–14 楼）
        { unit: '1001', floor: 10, tier: 'high', stairsMinutes: 2, windowView: '高楼天际线与缓缓入港的飞艇' },
        { unit: '1002', floor: 10, tier: 'high', stairsMinutes: 2, windowView: '整片云港海湾与泊港航灯' },
        { unit: '1101', floor: 11, tier: 'high', stairsMinutes: 2, windowView: '跨线轨道光带与海风吹过的云海' },
        { unit: '1102', floor: 11, tier: 'high', stairsMinutes: 2, windowView: '港湾波光与楼顶泊位灯标' },
        { unit: '1201', floor: 12, tier: 'high', stairsMinutes: 2, windowView: '云港全貌与南口钟塔远景' },
        { unit: '1202', floor: 12, tier: 'high', stairsMinutes: 2, windowView: '广阔海面与飞艇起降航道' },
        { unit: '1301', floor: 13, tier: 'high', stairsMinutes: 2, windowView: '层叠云海、航灯与远方棱光街光晕' },
        { unit: '1302', floor: 13, tier: 'high', stairsMinutes: 2, windowView: '晴空海港与高空泊船桅灯' },
        { unit: '1401', floor: 14, tier: 'high', stairsMinutes: 2, windowView: '顶层俯瞰泊港飞艇与整片云港海湾' },
        { unit: '1402', floor: 14, tier: 'high', stairsMinutes: 2, windowView: '无遮挡海天一线与入夜星灯' },
      ],
    ),
  },
  {
    id: 'sakaue',
    name: '坂上',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:residential',
    hubPlaceId: 'hiyorizaka:sakaue',
    hubName: '日和坂·坂上',
    hubBlurb: '坡上的安静小路街口，和栖光馆在同一条街上，木牌门牌一览旁摆着邻里板和树荫长椅。',
    station: 'st:hiyorizaka',
    walkMinutes: 12,
    buildingId: 'bldg:hinata-so',
    buildingName: '日向庄',
    streetAddress: '日和坂·坂上小路 12 号',
    blurb: '坡上安静小路的二层木造公寓，和栖光馆做邻居，身边是便利店、公园和神社。',
    nearbyPlaceIds: ['hiyorizaka:konbini', 'hiyorizaka:park', 'hiyorizaka:shrine', 'hiyorizaka:supermarket'],
    units: makeUnits(
      'sakaue',
      'hiyorizaka',
      'bldg:hinata-so',
      '日向庄',
      'hiyorizaka:sakaue',
      '日和坂·坂上小路 12 号',
      'hinata',
      [
        // 低区 4 间（1 楼）
        { unit: '101', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '坡道石阶与院墙边的山茶树' },
        { unit: '102', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '坂上小路的木篱与午后阳光' },
        { unit: '103', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '庭院青苔与邻街老洋房屋檐' },
        { unit: '104', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '坡道转角路灯与樟树绿荫' },
        // 高区 4 间（2 楼）
        { unit: '201', floor: 2, tier: 'high', stairsMinutes: 1, windowView: '坡道尽头的樱木与远方屋顶灯火' },
        { unit: '202', floor: 2, tier: 'high', stairsMinutes: 1, windowView: '日和坂连绵坡道与晚霞天空' },
        { unit: '203', floor: 2, tier: 'high', stairsMinutes: 1, windowView: '神社石阶树影与钱汤砖砌烟囱' },
        { unit: '204', floor: 2, tier: 'high', stairsMinutes: 1, windowView: '坡下商店街灯火与远处浮光川' },
      ],
    ),
  },
  {
    id: 'kawabe',
    name: '河畔',
    area: 'hiyorizaka',
    neighborhood: 'hiyorizaka:fukogawa',
    hubPlaceId: 'hiyorizaka:kawabe',
    hubName: '日和坂·河畔',
    hubBlurb: '柳巷以东靠河的安静小巷口，摆着门牌一览、邻里板和望得见河堤的长椅，出门便是浮光川。',
    station: 'st:hiyorizaka',
    walkMinutes: 16,
    buildingId: 'bldg:yanagi-nagaya',
    buildingName: '柳巷长屋',
    streetAddress: '日和坂·柳巷 6 号',
    blurb: '柳巷以东靠河的带小院连排长屋，出门就是浮光川河岸、咖啡店与图书馆。',
    nearbyPlaceIds: ['hiyorizaka:fukogawa-riverbank', 'hiyorizaka:cafe', 'hiyorizaka:library'],
    units: makeUnits(
      'kawabe',
      'hiyorizaka',
      'bldg:yanagi-nagaya',
      '柳巷长屋',
      'hiyorizaka:kawabe',
      '日和坂·柳巷 6 号',
      'yanagi',
      [
        // 一层长屋 6 间（全低区）
        { unit: '101', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '浮光川河面波光与垂柳小院' },
        { unit: '102', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '河堤步道与铁桥上的晚霞' },
        { unit: '103', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '小院石灯与河岸归巢水鸟' },
        { unit: '104', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '浮光川下游灯影与静谧竹篱' },
        { unit: '105', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '河岸草坡与图书馆暖色窗灯' },
        { unit: '106', floor: 1, tier: 'low', stairsMinutes: 1, windowView: '柳巷石板路与巷口咖啡香气' },
      ],
    ),
  },
];

function buildResidentialPlaces(): { hubs: Place[]; homes: Place[] } {
  const hubs: Place[] = [];
  const homes: Place[] = [];
  for (const d of RESIDENTIAL_DISTRICTS) {
    hubs.push({
      id: d.hubPlaceId,
      area: d.area,
      neighborhood: d.neighborhood,
      name: d.hubName,
      type: 'plaza',
      indoor: false,
      hours: null,
      capacity: 60,
      station: d.station,
      walkMinutes: d.walkMinutes,
      rain: 'notice',
      goods: [],
      residentialDistrict: d.id,
      capabilities: [
        { kind: 'doorstep', target: 'residential_hub' },
        { kind: 'trace_spot', label: '邻里板' },
      ],
      actions: [...BASE_ACTIONS, 'look', 'knock', 'leave_note'],
      blurb: d.hubBlurb,
      source: 'fictional',
      fictional: true,
    });
    for (const u of d.units) {
      homes.push({
        id: u.id,
        area: d.area,
        neighborhood: d.neighborhood,
        name: `${u.buildingName} ${u.unit}`,
        type: 'residence',
        indoor: true,
        hours: null,
        capacity: 4,
        station: d.station,
        walkMinutes: d.walkMinutes + u.stairsMinutes,
        rain: 'none',
        goods: [],
        residentialHub: d.hubPlaceId,
        homeSpec: u,
        capabilities: [
          { kind: 'locker', scope: 'home' },
          { kind: 'activities', ids: HOME_ACTIVITY_IDS },
          { kind: 'workbench', recipes: HOME_KITCHEN_RECIPE_IDS },
        ],
        actions: ['travel', 'store_locker', 'take_locker', 'place_item', 'remove_item', 'set_doorplate', 'consume', 'read_item', 'inspect_item'],
        blurb: `${u.doorplate}（${u.floor} 楼），窗外可见${u.windowView}。`,
        source: 'fictional',
        fictional: true,
        hidden: true,
      });
    }
  }
  return { hubs, homes };
}

/** 栖光馆门前（V2.2 2/2）：与坂上街口相邻，屋内归小屋内核，门前归城市并受 city.housing.houseDoor.enabled 子开关门控。 */
export const HOUSE_DOOR_PLACE: Place = {
  id: HOUSE_DOOR,
  area: 'hiyorizaka',
  neighborhood: 'hiyorizaka:residential',
  name: '栖光馆门前',
  type: 'plaza',
  indoor: false,
  hours: null,
  capacity: 20,
  station: 'st:hiyorizaka',
  walkMinutes: 12,
  rain: 'notice',
  goods: [],
  houseDoor: true,
  capabilities: [{ kind: 'doorstep', target: 'house' }],
  actions: [...BASE_ACTIONS, 'look', 'knock', 'leave_note'],
  blurb: '坂上老洋房「栖光馆」的木栅门前，和坂上街口相邻；门旁挂着门牌与便签板，访客可以在此看门牌、敲门或留一张便签。',
  source: 'fictional',
  fictional: true,
};

const RESIDENTIAL_BUILT = buildResidentialPlaces();
/** 四片住宅区的公开街口节点（开关关闭时对公开视图与常规寻路隐身）。 */
export const RESIDENTIAL_HUB_PLACES: readonly Place[] = RESIDENTIAL_BUILT.hubs;
/** 全部 42 间不公开私有住处节点（hidden: true）。 */
export const HOME_PLACES: readonly Place[] = RESIDENTIAL_BUILT.homes;
export const RESIDENTIAL_HUB_IDS: ReadonlySet<string> = new Set(RESIDENTIAL_HUB_PLACES.map((p) => p.id));

const RAW_PLACES: readonly Place[] = [
  ...BASE_PLACES,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.places),
];

export const PLACES: readonly Place[] = [
  ...RAW_PLACES,
  ...buildPrivateRoomPlaces(RAW_PLACES),
  ...RESIDENTIAL_HUB_PLACES,
  HOUSE_DOOR_PLACE,
  ...HOME_PLACES,
];

/** 全城注册地点总表（含 Wave 3 两层扩展地点；默认导出 PLACES 维持三片区基线不变）。 */
export const ALL_PLACES: readonly Place[] = [...PLACES, ...WAVE3_STAGE_A_PLACES, ...WAVE3_STAGE_B_PLACES];

const BASE_STAMPS: readonly StationStampSpec[] = [
  {
    stampId: 'stamp:hiyorizaka',
    stationId: 'st:hiyorizaka',
    placeId: 'hiyorizaka:station',
    title: '日和坂站 · 浮光川铁桥与晚霞',
    motif: '跨越浮光川河堤的桁架铁桥与归巢水鸟',
    inkColor: '#b91c1c',
    emblem: 'bridge',
  },
  {
    stampId: 'stamp:ryokogai',
    stationId: 'st:ryokogai',
    placeId: 'ryokogai:station',
    title: '棱光街站 · 木雕猫头鹰与书灯',
    motif: '东口相聚的猫头鹰像与喫茶煤油灯',
    inkColor: '#1d4ed8',
    emblem: 'owl',
  },
  {
    stampId: 'stamp:kumominato',
    stationId: 'st:kumominato',
    placeId: 'kumominato:station',
    title: '云港站 · 南口跨线露台与钟塔',
    motif: '并列进站的轨道线群与南口步道灯柱',
    inkColor: '#15803d',
    emblem: 'terrace',
  },
];

export const STATION_STAMPS: readonly StationStampSpec[] = [
  ...BASE_STAMPS,
  ...MOUNTED_CONTENT_PACKS.flatMap((p) => p.stamps ?? []),
];

/** 全城已登记站章（含 cataloged 规划片区 C-04 / 裁定② 站章，供地图/配置与目录自检使用；collectible 仍只认 STATION_STAMPS）。 */
export const ALL_STATION_STAMPS: readonly StationStampSpec[] = [
  ...BASE_STAMPS,
  ...ALL_CONTENT_PACKS.flatMap((p) => p.stamps ?? []),
];

/** 不经过车站的步行近路（无向）。小屋和四片住宅区街口去周边日常地点直接经街口步行，不用绕回站前。 */
export const WALK_SHORTCUTS: readonly { a: string; b: string; minutes: number }[] = [
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:fukogawa-riverbank', minutes: 9 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:shotengai', minutes: 9 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:bakery', minutes: 7 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:ramen-shop', minutes: 10 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:sento', minutes: 4 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:supermarket', minutes: 6 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:konbini', minutes: 4 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:park', minutes: 7 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:cafe', minutes: 8 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:shrine', minutes: 10 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:library', minutes: 6 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:kappo-mizune', minutes: 10 },
  { a: HOUSE_ENTRANCE, b: 'hiyorizaka:kawahana', minutes: 8 },
  // ── 南巷（灯下公寓）街口步行近路 ──
  { a: 'ryokogai:south-alley', b: 'ryokogai:minami-park', minutes: 3 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:shiorido', minutes: 4 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:kissa-tomoshibi', minutes: 5 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:boardgame-chaya', minutes: 5 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:suzuran-closet', minutes: 5 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:shirozato', minutes: 5 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:seiryo', minutes: 6 },
  { a: 'ryokogai:south-alley', b: 'ryokogai:ekimae-conbini', minutes: 5 },
  // ── 露台南（汐见台）街口步行近路 ──
  { a: 'kumominato:terrace-south', b: 'kumominato:southern-terrace', minutes: 3 },
  { a: 'kumominato:terrace-south', b: 'kumominato:muginohi', minutes: 4 },
  { a: 'kumominato:terrace-south', b: 'kumominato:kamitsuki', minutes: 5 },
  { a: 'kumominato:terrace-south', b: 'kumominato:lumiere-atelier', minutes: 5 },
  { a: 'kumominato:terrace-south', b: 'kumominato:shiobako', minutes: 5 },
  { a: 'kumominato:terrace-south', b: 'kumominato:velours-intime', minutes: 6 },
  { a: 'kumominato:terrace-south', b: 'kumominato:kumokaidan', minutes: 6 },
  { a: 'kumominato:terrace-south', b: 'kumominato:south-conbini', minutes: 6 },
  // ── 坂上（日向庄）街口步行近路 ──
  { a: 'hiyorizaka:sakaue', b: HOUSE_ENTRANCE, minutes: 2 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:konbini', minutes: 4 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:sento', minutes: 4 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:supermarket', minutes: 6 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:park', minutes: 6 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:shrine', minutes: 9 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:bakery', minutes: 7 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:library', minutes: 7 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:cafe', minutes: 8 },
  { a: 'hiyorizaka:sakaue', b: 'hiyorizaka:kawabe', minutes: 8 },
  // ── 栖光馆门前步行近路（与坂上街口相邻） ──
  { a: HOUSE_DOOR, b: 'hiyorizaka:sakaue', minutes: 1 },
  { a: HOUSE_DOOR, b: HOUSE_ENTRANCE, minutes: 1 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:konbini', minutes: 4 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:sento', minutes: 4 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:supermarket', minutes: 6 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:park', minutes: 7 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:library', minutes: 6 },
  { a: HOUSE_DOOR, b: 'hiyorizaka:cafe', minutes: 8 },
  // ── 河畔（柳巷长屋）街口步行近路 ──
  { a: 'hiyorizaka:kawabe', b: HOUSE_ENTRANCE, minutes: 8 },
  { a: 'hiyorizaka:kawabe', b: 'hiyorizaka:fukogawa-riverbank', minutes: 3 },
  { a: 'hiyorizaka:kawabe', b: 'hiyorizaka:cafe', minutes: 4 },
  { a: 'hiyorizaka:kawabe', b: 'hiyorizaka:library', minutes: 5 },
  { a: 'hiyorizaka:kawabe', b: 'hiyorizaka:kawahana', minutes: 6 },
  { a: 'hiyorizaka:kawabe', b: 'hiyorizaka:kappo-mizune', minutes: 6 },
  // ── Wave 1 云港飞艇栈桥支路步行连接（仅双向接云港站与云港南口露台步道） ──
  { a: SKYPORT_PIER, b: 'kumominato:station', minutes: 4 },
  { a: SKYPORT_PIER, b: 'kumominato:southern-terrace', minutes: 3 },
  // Wave 1 第二批：赛艇库只接河岸，茶亭只接神社与公园
  { a: NORTH_BOATHOUSE, b: 'hiyorizaka:fukogawa-riverbank', minutes: 6 },
  { a: EAST_TEAHOUSE, b: 'hiyorizaka:shrine', minutes: 8 },
  { a: EAST_TEAHOUSE, b: 'hiyorizaka:park', minutes: 8 },
  // ── Wave 1 花房与爵士黑胶行支路步行连接（仅双向接铃兰衣橱与站前便利店，避免主干扇出膨胀） ──
  { a: EAST_FLOWER_JAZZ, b: 'ryokogai:suzuran-closet', minutes: 2 },
  { a: EAST_FLOWER_JAZZ, b: 'ryokogai:ekimae-conbini', minutes: 3 },
  // ── Wave 1 日和陶艺工坊支路步行连接（仅双向接日和通商店街） ──
  { a: POTTERY_QUARTER, b: 'hiyorizaka:shotengai', minutes: 3 },
  // ── Wave 1 棱光坊画廊副馆支路步行连接（仅双向接棱光街站与书店「栞堂」） ──
  { a: RYOKOBOU_GALLERY, b: 'ryokogai:station', minutes: 3 },
  { a: RYOKOBOU_GALLERY, b: 'ryokogai:shiorido', minutes: 2 },
  ...WAVE3_STAGE_B_PLACES.flatMap((p) =>
    (p.attachedTo ?? []).map((b) => ({ a: p.id, b, minutes: p.walkMinutes })),
  ),
];

/** 桥上一次性动作定义（纯数据；身体效果由内核按 life1 规则计算，引擎不写 body_effect）。 */
export interface BridgeActivityDef {
  id: string;
  label: string;
  places: readonly string[];
  costYen: number;
  defaultMinutes: number;
}

export const BRIDGE_ACTIVITIES: readonly BridgeActivityDef[] = [
  { id: 'onsen', label: '泡澡', places: ['hiyorizaka:sento'], costYen: 520, defaultMinutes: 60 },
  { id: 'bath', label: '泡澡', places: ['hiyorizaka:sento'], costYen: 520, defaultMinutes: 60 },
  {
    id: 'reading',
    label: '看书',
    places: ['hiyorizaka:library', 'hiyorizaka:cafe', 'hiyorizaka:bookshop', 'ryokogai:kissa-tomoshibi', 'ryokogai:shiorido'],
    costYen: 0,
    defaultMinutes: 30,
  },
  { id: 'library_visit', label: '去图书馆', places: ['hiyorizaka:library'], costYen: 0, defaultMinutes: 60 },
  { id: 'cafe_time', label: '咖啡店坐坐', places: ['hiyorizaka:cafe', 'ryokogai:kissa-tomoshibi'], costYen: 0, defaultMinutes: 30 },
  { id: 'pray', label: '参拜', places: ['hiyorizaka:shrine'], costYen: 0, defaultMinutes: 15 },
  { id: 'worship', label: '参拜', places: ['hiyorizaka:shrine'], costYen: 0, defaultMinutes: 15 },
  { id: 'sightseeing', label: '观光', places: ['hiyorizaka:shrine', 'kumominato:southern-terrace'], costYen: 0, defaultMinutes: 30 },
  {
    id: 'stroll',
    label: '散步',
    places: [
      'hiyorizaka:park',
      'hiyorizaka:fukogawa-riverbank',
      'hiyorizaka:shrine',
      'hiyorizaka:shotengai',
      'hiyorizaka:bookshop',
      'hiyorizaka:ekimae-plaza',
      'ryokogai:minami-park',
      'ryokogai:shiorido',
      'kumominato:southern-terrace',
    ],
    costYen: 0,
    defaultMinutes: 20,
  },
  {
    id: 'sunbathing',
    label: '晒太阳',
    places: ['hiyorizaka:park', 'hiyorizaka:fukogawa-riverbank', 'ryokogai:minami-park'],
    costYen: 0,
    defaultMinutes: 30,
  },
];

const BRIDGE_ACTIVITY_BY_ID = new Map(BRIDGE_ACTIVITIES.map((a) => [a.id, a]));

export function findBridgeActivity(id: string): BridgeActivityDef | undefined {
  return BRIDGE_ACTIVITY_BY_ID.get(id);
}

export function bridgeActivitiesAtPlace(placeId: string): readonly BridgeActivityDef[] {
  return BRIDGE_ACTIVITIES.filter((a) => a.places.includes(placeId));
}

const PLACE_BY_ID = new Map(ALL_PLACES.map((p) => [p.id, p]));
const STATION_BY_ID = new Map(ALL_STATIONS.map((s) => [s.id, s]));
const AREA_BY_ID = new Map(ALL_AREAS.map((a) => [a.id, a]));
const AREA_BY_MASTERPLAN_ID = new Map(
  ALL_AREAS.filter((a) => Boolean(a.masterplanWardId)).map((a) => [a.masterplanWardId!, a]),
);
const TRANSIT_EDGE_BY_ID = new Map(ALL_TRANSIT_EDGES.map((e) => [e.id, e]));
const STAMP_BY_STATION = new Map(ALL_STATION_STAMPS.map((s) => [s.stationId, s]));
const STAMP_BY_PLACE = new Map(ALL_STATION_STAMPS.map((s) => [s.placeId, s]));
const RESIDENTIAL_DISTRICT_BY_ID = new Map(RESIDENTIAL_DISTRICTS.map((d) => [d.id, d]));
const RESIDENTIAL_DISTRICT_BY_HUB = new Map(RESIDENTIAL_DISTRICTS.map((d) => [d.hubPlaceId, d]));
const HOME_PLACE_BY_ID = new Map(HOME_PLACES.map((p) => [p.id, p]));

// 传入当前视角时裁剪 Stage B 能力，保留私有住处等非公开节点。
export function place(id: string, opts?: PublicPlaceFilterOpts): Place | undefined {
  const p = PLACE_BY_ID.get(id);
  return opts && p ? stageBPlace(p, opts) : p;
}
export const station = (id: string): StationComplex | undefined => STATION_BY_ID.get(id);
export const area = (id: string): Area | undefined => AREA_BY_ID.get(id);
export const areaByMasterplanId = (wardId: string): Area | undefined => AREA_BY_MASTERPLAN_ID.get(wardId) ?? AREA_BY_ID.get(wardId);
export const isKnownAreaId = (id: string): boolean => AREA_BY_ID.has(id);
export const isCatalogedArea = (id: string): boolean => AREA_BY_ID.get(id)?.openness === 'cataloged';
export const isKnownResidentialDistrictId = (id: string): boolean => RESIDENTIAL_DISTRICT_BY_ID.has(id);

/** 运行期有效开放级别计算选项（D2：静态基线不变，由运行期开关组合决定有效开放态）。 */
export interface EffectiveOpennessOpts {
  includeWave3StageA?: boolean;
  includeWave3StageB?: boolean;
  includeMultimodal?: boolean;
  allowMultimodal?: boolean;
}

/** 计算片区在当前作用域下的有效开放级别。 */
export function effectiveAreaOpenness(
  areaOrId: Area | AreaId | undefined,
  opts?: EffectiveOpennessOpts,
): OpennessLevel {
  const a = typeof areaOrId === 'string' ? AREA_BY_ID.get(areaOrId) : areaOrId;
  if (!a) return 'cataloged';
  const base: OpennessLevel = a.openness ?? 'livable';
  if (opts?.includeWave3StageA && base === 'cataloged' && WAVE3_STAGE_A_AREA_IDS.has(a.id)) {
    return opts.includeWave3StageB ? 'livable' : 'transitable';
  }
  return base;
}

/** 计算车站在当前作用域下的有效开放级别。 */
export function effectiveStationOpenness(
  stationOrId: StationComplex | string | undefined,
  opts?: EffectiveOpennessOpts,
): OpennessLevel {
  const s = typeof stationOrId === 'string' ? STATION_BY_ID.get(stationOrId) : stationOrId;
  if (!s) return 'cataloged';
  const base: OpennessLevel = s.openness ?? AREA_BY_ID.get(s.area)?.openness ?? 'livable';
  if (opts?.includeWave3StageA && base === 'cataloged' && WAVE3_STAGE_A_STATION_IDS.has(s.id)) {
    return opts.includeWave3StageB ? 'livable' : 'transitable';
  }
  return base;
}

/** 计算交通边在当前作用域下的有效开放级别（Stage A 非铁道边须开多式联运；Stage B 三边一并升格，乘船仍由 isTransitEdgeUsable 控制）。 */
export function effectiveEdgeOpenness(
  edgeOrId: TransitEdge | string | undefined,
  opts?: EffectiveOpennessOpts,
): OpennessLevel {
  const e = typeof edgeOrId === 'string' ? TRANSIT_EDGE_BY_ID.get(edgeOrId) : edgeOrId;
  if (!e) return 'cataloged';
  const base: OpennessLevel = e.openness ?? 'livable';
  if (opts?.includeWave3StageA && base === 'cataloged' && WAVE3_STAGE_A_EDGE_IDS.has(e.id)) {
    if (opts.includeWave3StageB) return 'livable';
    const multimodalAllowed = opts.includeMultimodal === true || opts.allowMultimodal === true;
    if (transitModeOf(e) !== 'train' && !multimodalAllowed) return 'cataloged';
    return 'transitable';
  }
  return base;
}

/** 判断片区在当前作用域下是否仍处于未开放的 cataloged 态。 */
export const isEffectiveCatalogedArea = (
  areaOrId: Area | AreaId | undefined,
  opts?: EffectiveOpennessOpts,
): boolean => effectiveAreaOpenness(areaOrId, opts) === 'cataloged';

/**
 * 识别用户输入（片区 slug、ward_id、ward:/dist:/st: 编号、规划地点前缀 <area>:*、站名或片区中文名）
 * 是否指向当前作用域下有效开放态仍为 `cataloged` 的规划片区或未开放支站。仅在未命中开放地点后调用，绝不遮蔽开放地点。
 */
export function findCatalogedAreaTarget(raw: string, opts?: EffectiveOpennessOpts): Area | undefined {
  const q = raw.trim();
  if (!q) return undefined;
  const ql = q.toLowerCase();
  const st = STATION_BY_ID.get(ql);
  if (st) {
    const a = AREA_BY_ID.get(st.area);
    if (a && (effectiveStationOpenness(st, opts) === 'cataloged' || effectiveAreaOpenness(a, opts) === 'cataloged')) {
      return a;
    }
  }
  for (const s of ALL_STATIONS) {
    const a = AREA_BY_ID.get(s.area);
    if (!a) continue;
    if (effectiveStationOpenness(s, opts) !== 'cataloged' && effectiveAreaOpenness(a, opts) !== 'cataloged') continue;
    if (s.placeId.toLowerCase() === ql || s.name === q) return a;
  }
  for (const a of ALL_AREAS) {
    if (effectiveAreaOpenness(a, opts) !== 'cataloged') continue;
    if (
      a.id === ql ||
      a.masterplanWardId === ql ||
      a.wardId === ql ||
      a.districtId === ql ||
      ql.startsWith(`${a.id}:`) ||
      a.name === q
    ) {
      return a;
    }
  }
  if ([...q].length >= 2) {
    const prefixHits = ALL_AREAS.filter((a) => effectiveAreaOpenness(a, opts) === 'cataloged' && a.name.startsWith(q));
    if (prefixHits.length === 1) return prefixHits[0];
  }
  return undefined;
}

/**
 * 识别住房输入是否指向当前作用域下可见但尚非 `livable`（即 `cataloged` 或 `transitable`）的片区。
 * 用于 move_in / move_home：仅对当前开关下可见的非可居住片区返回 422 area_not_open，绝不泄露未开启开关的规划区。
 */
export function findNonLivableAreaTarget(
  raw: string,
  opts?: CatalogScopeOpts,
): { area: Area; openness: Extract<OpennessLevel, 'cataloged' | 'transitable'> } | undefined {
  const q = raw.trim();
  if (!q) return undefined;
  const ql = q.toLowerCase();
  const nonLivableAreas = visibleAreas(opts).filter((a) => effectiveAreaOpenness(a, opts) !== 'livable');
  if (nonLivableAreas.length === 0) return undefined;
  const areaMap = new Map(nonLivableAreas.map((a) => [a.id, a]));
  const st = STATION_BY_ID.get(ql);
  if (st) {
    const a = areaMap.get(st.area);
    if (a) {
      const openness = effectiveAreaOpenness(a, opts);
      if (openness !== 'livable') return { area: a, openness };
    }
  }
  for (const s of visibleStations(opts)) {
    const a = areaMap.get(s.area);
    if (!a) continue;
    if (s.placeId.toLowerCase() === ql || s.name === q) {
      const openness = effectiveAreaOpenness(a, opts);
      if (openness !== 'livable') return { area: a, openness };
    }
  }
  for (const a of nonLivableAreas) {
    if (
      a.id === ql ||
      a.masterplanWardId === ql ||
      a.wardId === ql ||
      a.districtId === ql ||
      ql.startsWith(`${a.id}:`) ||
      a.name === q
    ) {
      const openness = effectiveAreaOpenness(a, opts);
      if (openness !== 'livable') return { area: a, openness };
    }
  }
  if ([...q].length >= 2) {
    const prefixHits = nonLivableAreas.filter((a) => a.name.startsWith(q));
    if (prefixHits.length === 1) {
      const a = prefixHits[0]!;
      const openness = effectiveAreaOpenness(a, opts);
      if (openness !== 'livable') return { area: a, openness };
    }
  }
  return undefined;
}
/** 按边 ID O(1) 精确查找交通边（合同 C-03 §3.4：杜绝平行边仅凭站对查边互相覆盖）。 */
export const transitEdgeById = (edgeId: string): TransitEdge | undefined => TRANSIT_EDGE_BY_ID.get(edgeId);
export const stationStamp = (stationId: string): StationStampSpec | undefined => STAMP_BY_STATION.get(stationId);
export const stationStampAtPlace = (
  placeId: string,
  opts?: EffectiveOpennessOpts,
): StationStampSpec | undefined => {
  const spec = STAMP_BY_PLACE.get(placeId);
  if (!spec) return undefined;
  return effectiveStationOpenness(spec.stationId, opts) !== 'cataloged' ? spec : undefined;
};
export const residentialDistrict = (id: string): ResidentialDistrictSpec | undefined =>
  RESIDENTIAL_DISTRICT_BY_ID.get(id);
export const residentialDistrictByHub = (hubPlaceId: string): ResidentialDistrictSpec | undefined =>
  RESIDENTIAL_DISTRICT_BY_HUB.get(hubPlaceId);
export const homePlace = (id: string): Place | undefined => HOME_PLACE_BY_ID.get(id);
export const isHomePlace = (p: Place | undefined): boolean => Boolean(p?.homeSpec);
export const isResidentialHub = (p: Place | undefined): boolean => Boolean(p?.residentialDistrict);
export const isHouseDoor = (p: Place | undefined): boolean => Boolean(p?.houseDoor);
export const isWave1SkyportPier = (p: Place | undefined): boolean => Boolean(p?.wave1SkyportPier);
export const isWave1HiyorizakaBatch2 = (p: Place | undefined): boolean => Boolean(p?.wave1HiyorizakaBatch2);
export const isWave1PotteryQuarter = (p: Place | undefined): boolean => Boolean(p?.wave1PotteryQuarter);
export const isWave1RyokobouGallery = (p: Place | undefined): boolean => Boolean(p?.wave1RyokobouGallery);
export const isWave1EastFlowerJazz = (p: Place | undefined): boolean => Boolean(p?.wave1EastFlowerJazz);
export const isWave3StageAPlace = (p: Place | undefined): boolean => Boolean(p?.wave3StageA);

/** 按开关状态决定地图、公开目录与居民视角可见的片区/站点/边/站章范围。 */
export interface CatalogScopeOpts extends EffectiveOpennessOpts {
  includeCataloged?: boolean;
}

export const visibleAreas = (opts?: CatalogScopeOpts): readonly Area[] => {
  if (opts?.includeCataloged) return ALL_AREAS;
  if (opts?.includeWave3StageA) return ALL_AREAS.filter((a) => effectiveAreaOpenness(a, opts) !== 'cataloged');
  return AREAS;
};

export const visibleStations = (opts?: CatalogScopeOpts): readonly StationComplex[] => {
  if (opts?.includeCataloged) return ALL_STATIONS;
  if (opts?.includeWave3StageA) return ALL_STATIONS.filter((s) => effectiveStationOpenness(s, opts) !== 'cataloged');
  return STATIONS;
};

export const visibleTransitEdges = (opts?: CatalogScopeOpts): readonly TransitEdge[] => {
  if (opts?.includeCataloged) return ALL_TRANSIT_EDGES;
  if (opts?.includeWave3StageA) return ALL_TRANSIT_EDGES.filter((e) => effectiveEdgeOpenness(e, opts) !== 'cataloged');
  return TRANSIT_EDGES;
};

export const visibleStamps = (opts?: CatalogScopeOpts): readonly StationStampSpec[] => {
  if (opts?.includeCataloged) return ALL_STATION_STAMPS;
  if (opts?.includeWave3StageA) return collectibleStamps(opts);
  return STATION_STAMPS;
};

/** 当前作用域下可收集的站章清单（仅含有效开放态非 cataloged 的车站，绝不含规划中未开放站章）。 */
export const collectibleStamps = (opts?: EffectiveOpennessOpts): readonly StationStampSpec[] =>
  opts?.includeWave3StageA
    ? ALL_STATION_STAMPS.filter((st) => effectiveStationOpenness(st.stationId, opts) !== 'cataloged')
    : STATION_STAMPS;

/**
 * 判断环线（L1 晴环线 / A1 环城飞艇）当前是否处于闭环运营态（合同 C-03 §3.4 / 路线 §3.5-B）：
 * 仅当沿环全部片区均已脱离 cataloged（即均为 transitable 或 livable）时返回 true。
 */
export function deriveLoopOperationalState(
  lineId: string,
  areasOrOpts?: readonly Area[] | CatalogScopeOpts,
): boolean {
  const spec = TRANSIT_LINES.find((l) => l.id === lineId);
  if (!spec || !spec.loopCandidate || !spec.loopAreas || spec.loopAreas.length === 0) return false;
  if (Array.isArray(areasOrOpts)) {
    const byId = new Map(areasOrOpts.map((a) => [a.id, a]));
    return spec.loopAreas.every((aid) => {
      const a = byId.get(aid);
      return a !== undefined && a.openness !== 'cataloged';
    });
  }
  const opts = areasOrOpts as CatalogScopeOpts | undefined;
  return spec.loopAreas.every((aid) => {
    const a = AREA_BY_ID.get(aid);
    return a !== undefined && effectiveAreaOpenness(a, opts) !== 'cataloged';
  });
}

/**
 * 从目录里 openness === 'livable' 且标记为外部进城口的片区派生入城车站地点列表（AD-6）。
 * 当前三区配置下结果锁定为 ['kumominato:station', 'ryokogai:station']。
 */
export function deriveExternalEntryPlaces(
  areas: readonly Area[] = AREAS,
  stations: readonly StationComplex[] = STATIONS,
): readonly string[] {
  const stById = new Map(stations.map((s) => [s.id, s]));
  return [...areas]
    .filter((a) => a.openness === 'livable' && a.externalEntry === true && Boolean(a.hubStationId))
    .sort((a, b) => (a.entryOrder ?? 999) - (b.entryOrder ?? 999) || a.id.localeCompare(b.id))
    .map((a) => stById.get(a.hubStationId!)?.placeId)
    .filter((pid): pid is string => typeof pid === 'string' && PLACE_BY_ID.has(pid));
}

/** 外部 bot 可选进城入口车站列表（由 livable 片区目录动态派生）。 */
export const ENTRY_PLACES: readonly string[] = deriveExternalEntryPlaces();

/** 候选出口裁剪输入契约（同时兼容 views.ts 出口对象与 action-registry.ts 候选对象）。 */
export interface BoundedExitCandidate {
  id: string;
  area?: AreaId;
  sameArea?: boolean;
  type?: PlaceType | string;
}

const MAIN_STATION_PLACE_IDS: ReadonlySet<string> = new Set(
  ALL_STATIONS.filter((s) => !s.isSubStation).map((s) => s.placeId),
);

/**
 * 将候选出口截断至上限 cap（默认 24）：
 *  - 当数量不超过 cap 时原样返回，保证现有三片区顺序逐字节不变；
 *  - 超出上限时优先 100% 保留全部跨片区主站（type === 'station' 或登记在 ALL_STATIONS 的跨区主站，且非当前片区），
 *    剩余槽位再按原排序顺序填满同片区地点，并按原相对顺序输出，根治 7/8/12 区截丢跨区车站。
 */
export function selectBoundedExits<T extends BoundedExitCandidate>(
  allExits: readonly T[],
  cap = 24,
  currentArea?: AreaId,
): T[] {
  const limit = Math.max(0, Math.floor(cap));
  if (limit === 0) return [];
  if (allExits.length <= limit) return [...allExits];
  const isCrossAreaHub = (item: T): boolean => {
    const isOtherArea =
      item.sameArea !== undefined
        ? !item.sameArea
        : currentArea !== undefined && item.area !== undefined
          ? item.area !== currentArea
          : false;
    if (!isOtherArea) return false;
    if (MAIN_STATION_PLACE_IDS.has(item.id)) return true;
    const itemType = item.type ?? PLACE_BY_ID.get(item.id)?.type;
    return itemType === 'station';
  };
  const crossAreaHubs: T[] = [];
  const rest: T[] = [];
  for (const item of allExits) {
    if (isCrossAreaHub(item)) crossAreaHubs.push(item);
    else rest.push(item);
  }
  const keep = new Set<T>([
    ...crossAreaHubs.slice(0, limit),
    ...rest.slice(0, Math.max(0, limit - crossAreaHubs.length)),
  ]);
  return allExits.filter((item) => keep.has(item));
}

/** 公开地点与能力枚举的开关过滤选项（未传对应项时默认关闭，确保关开关时现状逐字节不变）。 */
export interface PublicPlaceFilterOpts {
  includeHousing?: boolean;
  includeHouseDoor?: boolean;
  includeSkyportPier?: boolean;
  includeHiyorizakaBatch2?: boolean;
  includePotteryQuarter?: boolean;
  includeRyokobouGallery?: boolean;
  includeEastFlowerJazz?: boolean;
  /** Stage B 运行时按已有模块的生效态裁剪能力；静态目录校验保留全部声明。 */
  stageBFeatures?: Partial<Record<CapabilityKind, boolean>>;
  includeWave3StageA?: boolean;
  includeWave3StageB?: boolean;
}

function stageBPlace(p: Place, opts?: PublicPlaceFilterOpts): Place | undefined {
  if (!(opts?.includeWave3StageA && opts.includeWave3StageB)) return p.wave3StageB ? undefined : p;
  const features = opts.stageBFeatures;
  if (p.wave3StageB && features) {
    // 染坊的店铺只卖制作耗材。关制作时保留原有市集寄售与留痕，不影响其他商店。
    if (features.workbench === false && placeHasCapability(p, 'workbench')) {
      const goods = p.goods.filter((g) => !g.craftOnly);
      const capabilities = p.capabilities
        .filter(({ kind }) => features[kind] !== false && (kind !== 'shop' || goods.length > 0))
        .map((cap) => cap.kind === 'consignment' ? { ...cap, types: cap.types.filter((t) => !isStageBCraftItem(t)) } : cap);
      return { ...p, capabilities, goods, actions: goods.length ? p.actions : p.actions.filter((a) => a !== 'buy') };
    }
    const capabilities = p.capabilities.filter(({ kind }) => features[kind] !== false);
    return capabilities.length === p.capabilities.length ? p : { ...p, capabilities };
  }
  const ids = p.wave3StageA && WAVE3_STAGE_B_LANDMARK_ACTIVITIES.get(p.id);
  return ids && features?.activities !== false
    ? { ...p, capabilities: [...p.capabilities, { kind: 'activities', ids }] }
    : p;
}

/** 公开的地点（外部 bot 能去、能看到的）。默认不含住宅区街口、栖光馆门前、Wave 1 试点地点与 Wave 3 地点，保证关开关时现状逐字节不变。 */
export const publicPlace = (id: string, opts?: PublicPlaceFilterOpts): Place | undefined => {
  const p = PLACE_BY_ID.get(id);
  if (!p || p.hidden) return undefined;
  if (p.residentialDistrict && opts?.includeHousing !== true) return undefined;
  if (p.houseDoor && opts?.includeHouseDoor !== true) return undefined;
  if (p.wave1SkyportPier && opts?.includeSkyportPier !== true) return undefined;
  if (p.wave1HiyorizakaBatch2 && opts?.includeHiyorizakaBatch2 !== true) return undefined;
  if (p.wave1PotteryQuarter && opts?.includePotteryQuarter !== true) return undefined;
  if (p.wave1RyokobouGallery && opts?.includeRyokobouGallery !== true) return undefined;
  if (p.wave1EastFlowerJazz && opts?.includeEastFlowerJazz !== true) return undefined;
  if (p.wave3StageA && opts?.includeWave3StageA !== true) return undefined;
  return stageBPlace(p, opts);
};
export const publicPlaces = (opts?: PublicPlaceFilterOpts): Place[] => {
  const places: Place[] = [];
  for (const p of ALL_PLACES) {
    if (p.hidden) continue;
    const visible = publicPlace(p.id, opts);
    if (visible) places.push(visible);
  }
  return places;
};

/**
 * 判断从当前地点 `from` 出发，公开地点 `candidate` 是否应出现在 `here.exits` / `travel` 候选列表里。
 * 支路扩展地点（声明了 `attachedTo`）仅与其挂接父节点双向互现，防止同片区扩展后突破 exits <= 24 红线；
 * 其余常规地点遵循 CONTENT-PACK-SPEC §3.2：同片区公开地点 + 其他开放片区的代表车站。
 */
export function isExitVisible(from: Place, candidate: Place, opts?: EffectiveOpennessOpts): boolean {
  if (candidate.id === from.id) return false;
  if ((candidate.wave3StageB || from.wave3StageB) && !(opts?.includeWave3StageA && opts.includeWave3StageB)) return false;
  if (from.attachedTo) {
    return from.attachedTo.includes(candidate.id);
  }
  if (candidate.attachedTo) {
    return candidate.attachedTo.includes(from.id);
  }
  return (
    candidate.area === from.area ||
    (candidate.type === 'station' && effectiveAreaOpenness(candidate.area, opts) !== 'cataloged')
  );
}

/** 地点声明的能力列表（纯函数；未定义地点返回空数组）。 */
export const placeCapabilities = (p: Place | undefined): readonly Capability[] => (p ? p.capabilities : []);

/** 查找地点上指定种类的能力声明。 */
export function findCapability<K extends CapabilityKind>(
  p: Place | undefined,
  kind: K,
): Extract<Capability, { kind: K }> | undefined {
  if (!p) return undefined;
  return p.capabilities.find((c): c is Extract<Capability, { kind: K }> => c.kind === kind);
}

/** 地点是否声明了指定能力。 */
export function placeHasCapability(p: Place | undefined, kind: CapabilityKind): boolean {
  return findCapability(p, kind) !== undefined;
}

/** 地点是否声明了指定能力之一（支持单能力或能力数组）。 */
export function placeHasAnyCapability(p: Place | undefined, kinds: CapabilityKind | readonly CapabilityKind[]): boolean {
  if (!p) return false;
  return typeof kinds === 'string' ? placeHasCapability(p, kinds) : kinds.some((k) => placeHasCapability(p, k));
}

/** 查找目录中全部声明了指定能力的地点（默认不含住宅区/私有住处/栖光馆门前/Wave 1 试点/Wave 3 Stage A 地点，避免关开关时污染既有留痕与能力枚举）。 */
export function placesWithCapability<K extends CapabilityKind>(
  kind: K,
  opts?: PublicPlaceFilterOpts,
): Array<{ place: Place; capability: Extract<Capability, { kind: K }> }> {
  const out: Array<{ place: Place; capability: Extract<Capability, { kind: K }> }> = [];
  for (const p of ALL_PLACES) {
    if ((p.residentialDistrict || p.homeSpec) && opts?.includeHousing !== true) continue;
    if (p.houseDoor && opts?.includeHouseDoor !== true) continue;
    if (p.wave1SkyportPier && opts?.includeSkyportPier !== true) continue;
    if (p.wave1HiyorizakaBatch2 && opts?.includeHiyorizakaBatch2 !== true) continue;
    if (p.wave1PotteryQuarter && opts?.includePotteryQuarter !== true) continue;
    if (p.wave1RyokobouGallery && opts?.includeRyokobouGallery !== true) continue;
    if (p.wave1EastFlowerJazz && opts?.includeEastFlowerJazz !== true) continue;
    if (p.wave3StageA && opts?.includeWave3StageA !== true) continue;
    const visible = stageBPlace(p, opts);
    if (!visible) continue;
    const cap = findCapability(visible, kind);
    if (cap) out.push({ place: visible, capability: cap });
  }
  return out;
}

/** 地点声明的漂流书角 / 古书二手架模式（替代按地点 ID/类型写死判断）。 */
export const bookCornerMode = (p: Place | undefined): 'shelf' | 'drift' | null =>
  findCapability(p, 'book_corner')?.mode ?? null;

/** 地点声明的储物能力作用域（'station' 车站柜 vs 'home' 家里储物箱）。 */
export const lockerScopeAt = (p: Place | undefined): 'station' | 'home' | null =>
  findCapability(p, 'locker')?.scope ?? null;

/** 支持外卖配送的公开地点。 */
export const deliveryPlaces = (): Place[] => PLACES.filter((p) => !p.hidden && Boolean(p.delivery));
/** 判断地点是否为预约制餐厅的隐藏包间节点。 */
export const isPrivateRoom = (p: Place | undefined): boolean => Boolean(p?.privateRoomOf);
/** 支持主人邀约订位的公开预约制餐厅。 */
export const reservationPlaces = (): Place[] => PLACES.filter((p) => !p.hidden && Boolean(p.reservation));

const GIFT_SHOP_IDS: ReadonlySet<string> = new Set([
  'hiyorizaka:kawahana',
  'ryokogai:shirozato',
  'kumominato:shiobako',
]);
const GIFT_ITEM_TYPE_SET: ReadonlySet<string> = new Set(GIFT_ITEM_TYPES);

/** 销售主人礼物的公开礼品店列表。 */
export const giftShopPlaces = (): Place[] => PLACES.filter((p) => !p.hidden && GIFT_SHOP_IDS.has(p.id));

/** 按礼物物品类型查找所属礼品店与商品条目（非礼物类型返回 undefined）。 */
export function findGiftGood(itemType: string): { place: Place; good: Good } | undefined {
  if (!GIFT_ITEM_TYPE_SET.has(itemType)) return undefined;
  for (const p of giftShopPlaces()) {
    const good = p.goods.find((g) => g.type === itemType || g.sku === itemType);
    if (good) return { place: p, good };
  }
  return undefined;
}

// ───────────────────────── 行程规划（纯函数） ─────────────────────────

export interface LegPlan {
  mode: LegMode;
  /** 这一段从哪个地点到哪个地点（车站用它的地点 ID） */
  from: string;
  to: string;
  line?: string;
  /** 精确交通边 ID（合同 C-03 §3.4：供末班窗与运营窗按边 ID O(1) 校验，避免平行边冲突） */
  edgeId?: string;
  lineId?: string;
  transportKind?: TransportKind;
  minutes: number;
  fareYen: number;
}

export interface RoutePlan {
  from: string;
  to: string;
  legs: LegPlan[];
  minutes: number;
  fareYen: number;
}

/** 寻路动态子图裁剪选项（合同 C-03 §3.4 / AD-6 / Wave 3 Stage A）。 */
export interface PlanRouteOptions {
  /** 自定义边可用性谓词（例如剔除恶劣天气停航的 weatherExposed 边或已收班的晚间边） */
  canUseEdge?: (edge: TransitEdge) => boolean;
  /** 是否允许非铁路制式（ferry / airship）参与寻路；默认 false（关开关时仅铁路参与） */
  allowMultimodal?: boolean;
  /** 是否允许 cataloged 规划边参与寻路；默认 false（生产永不为 true，仅离线图论检查可用） */
  allowCataloged?: boolean;
  /** 是否允许 emergencyOnly 应急微驳边参与寻路；默认 false */
  allowEmergency?: boolean;
  /** 是否按 Wave 3 Stage A 叠加层激活东云/墨染町 transitable 子图；默认 false */
  includeWave3StageA?: boolean;
  includeWave3StageB?: boolean;
  /** 可选边集覆盖（默认使用 ALL_TRANSIT_EDGES，经子图规则过滤） */
  edges?: readonly TransitEdge[];
}

/** 判断一条交通边在当前子图选项下是否允许参与寻路。 */
export function isTransitEdgeUsable(edge: TransitEdge, opts?: PlanRouteOptions): boolean {
  if (!opts?.allowEmergency && edge.emergencyOnly) return false;
  if (!opts?.allowCataloged) {
    if (effectiveEdgeOpenness(edge, opts) === 'cataloged') return false;
    const sa = STATION_BY_ID.get(edge.a);
    const sb = STATION_BY_ID.get(edge.b);
    if (!sa || !sb) return false;
    if (effectiveStationOpenness(sa, opts) === 'cataloged' || effectiveStationOpenness(sb, opts) === 'cataloged') {
      return false;
    }
    if (effectiveAreaOpenness(sa.area, opts) === 'cataloged' || effectiveAreaOpenness(sb.area, opts) === 'cataloged') {
      return false;
    }
  }
  if (!opts?.allowMultimodal && transitModeOf(edge) !== 'train') return false;
  if (opts?.canUseEdge && !opts.canUseEdge(edge)) return false;
  return true;
}

/** 判断两站之间是否存在多条并行的开放/可用交通边（用于决定是否持久化 edge_id 区分平行边）。 */
export function hasParallelTransitEdges(
  fromPlaceOrStation: string,
  toPlaceOrStation: string,
  opts?: EffectiveOpennessOpts,
): boolean {
  const sa = STATION_BY_ID.get(fromPlaceOrStation)?.id ?? PLACE_BY_ID.get(fromPlaceOrStation)?.station;
  const sb = STATION_BY_ID.get(toPlaceOrStation)?.id ?? PLACE_BY_ID.get(toPlaceOrStation)?.station;
  if (!sa || !sb || sa === sb) return false;
  const pool = opts?.includeWave3StageA ? visibleTransitEdges(opts) : TRANSIT_EDGES;
  let count = 0;
  for (const e of pool) {
    if ((e.a === sa && e.b === sb) || (e.a === sb && e.b === sa)) {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}

/** 两站之间最省时间的换乘（Dijkstra；动态按 canUseEdge 子图过滤）。到不了返回 null。 */
function trainPath(fromStation: string, toStation: string, opts?: PlanRouteOptions): TransitEdge[] | null {
  if (fromStation === toStation) return [];
  const edgePool = opts?.edges ?? ALL_TRANSIT_EDGES;
  const dist = new Map<string, number>([[fromStation, 0]]);
  const prev = new Map<string, { edge: TransitEdge; from: string }>();
  const done = new Set<string>();
  for (;;) {
    let cur: string | null = null;
    for (const [id, d] of dist) if (!done.has(id) && (cur === null || d < dist.get(cur)!)) cur = id;
    if (cur === null) return null;
    if (cur === toStation) break;
    done.add(cur);
    for (const e of edgePool) {
      if (!isTransitEdgeUsable(e, opts)) continue;
      const next = e.a === cur ? e.b : e.b === cur ? e.a : null;
      if (next === null || done.has(next)) continue;
      const d = dist.get(cur)! + e.minutes;
      const bestDist = dist.get(next) ?? Infinity;
      const prevEdge = prev.get(next)?.edge;
      if (d < bestDist || (d === bestDist && prevEdge && e.fareYen < prevEdge.fareYen)) {
        dist.set(next, d);
        prev.set(next, { edge: e, from: cur });
      }
    }
  }
  const out: TransitEdge[] = [];
  for (let at = toStation; at !== fromStation; ) {
    const p = prev.get(at)!;
    out.unshift(p.edge);
    at = p.from;
  }
  return out;
}

function findWalkShortcut(a: string, b: string): { a: string; b: string; minutes: number } | undefined {
  return WALK_SHORTCUTS.find((s) => (s.a === a && s.b === b) || (s.b === a && s.a === b));
}

function isBetterRoute(cand: RoutePlan, best: RoutePlan | null): boolean {
  if (!best) return true;
  if (cand.minutes !== best.minutes) return cand.minutes < best.minutes;
  if (cand.fareYen !== best.fareYen) return cand.fareYen < best.fareYen;
  return cand.legs.length < best.legs.length;
}

function buildRoutePlan(from: string, to: string, legs: LegPlan[]): RoutePlan {
  return {
    from,
    to,
    legs,
    minutes: legs.reduce((n, l) => n + l.minutes, 0),
    fareYen: legs.reduce((n, l) => n + l.fareYen, 0),
  };
}

function planRouteInternal(
  fromId: string,
  toId: string,
  visited: ReadonlySet<string>,
  opts?: PlanRouteOptions,
): RoutePlan | null {
  const from = PLACE_BY_ID.get(fromId);
  const to = PLACE_BY_ID.get(toId);
  if (!from || !to || fromId === toId) return null;
  if ((from.wave3StageB || to.wave3StageB) && !(opts?.includeWave3StageA && opts.includeWave3StageB)) return null;
  if (!opts?.allowCataloged) {
    if (isEffectiveCatalogedArea(from.area, opts) || isEffectiveCatalogedArea(to.area, opts)) return null;
    if ((from.wave3StageA || to.wave3StageA) && !opts?.includeWave3StageA) return null;
  }
  const legs: LegPlan[] = [];
  // 1) 私有住处与所属 residentialHub 之间上下楼固定步行 1–2 分钟
  if (from.homeSpec && from.homeSpec.hubPlaceId === toId) {
    legs.push({ mode: 'walk', from: fromId, to: toId, minutes: from.homeSpec.stairsMinutes, fareYen: 0 });
  } else if (to.homeSpec && to.homeSpec.hubPlaceId === fromId) {
    legs.push({ mode: 'walk', from: fromId, to: toId, minutes: to.homeSpec.stairsMinutes, fareYen: 0 });
  } else if (from.privateRoomOf === toId || to.privateRoomOf === fromId) {
    // 2) 隐藏包间与所属主餐厅之间直接 1 分钟步行可达
    legs.push({ mode: 'walk', from: fromId, to: toId, minutes: 1, fareYen: 0 });
  } else if (from.homeSpec || to.homeSpec) {
    // 3) 涉及私有住处的路线：先下楼到所属街口，再走街口地面/铁道路网，最后上楼到目标住处
    const groundFromId = from.homeSpec?.hubPlaceId ?? fromId;
    const groundToId = to.homeSpec?.hubPlaceId ?? toId;
    if (from.homeSpec) {
      legs.push({ mode: 'walk', from: fromId, to: groundFromId, minutes: from.homeSpec.stairsMinutes, fareYen: 0 });
    }
    if (groundFromId !== groundToId) {
      const groundRoute = planRouteInternal(groundFromId, groundToId, visited, opts);
      if (!groundRoute) return null;
      legs.push(...groundRoute.legs);
    }
    if (to.homeSpec) {
      legs.push({ mode: 'walk', from: groundToId, to: toId, minutes: to.homeSpec.stairsMinutes, fareYen: 0 });
    }
  } else if (from.attachedTo || to.attachedTo) {
    // 4) attachedTo 支路地点：只允许经由声明的挂接父节点进出，禁止落入普通同站步行兜底生成绕过挂接点的直达单腿
    if (from.attachedTo?.includes(toId) || to.attachedTo?.includes(fromId)) {
      const edge = findWalkShortcut(fromId, toId);
      if (!edge) return null;
      return buildRoutePlan(fromId, toId, [{ mode: 'walk', from: fromId, to: toId, minutes: edge.minutes, fareYen: 0 }]);
    }
    if (from.attachedTo) {
      const nextVisited = new Set(visited);
      nextVisited.add(fromId);
      let best: RoutePlan | null = null;
      for (const anchorId of from.attachedTo) {
        if (nextVisited.has(anchorId)) continue;
        const edge = findWalkShortcut(fromId, anchorId);
        if (!edge) continue;
        const rest = planRouteInternal(anchorId, toId, nextVisited, opts);
        if (!rest) continue;
        const cand = buildRoutePlan(fromId, toId, [
          { mode: 'walk', from: fromId, to: anchorId, minutes: edge.minutes, fareYen: 0 },
          ...rest.legs,
        ]);
        if (isBetterRoute(cand, best)) best = cand;
      }
      return best;
    }
    const nextVisited = new Set(visited);
    nextVisited.add(toId);
    let best: RoutePlan | null = null;
    for (const anchorId of to.attachedTo!) {
      if (nextVisited.has(anchorId)) continue;
      const edge = findWalkShortcut(anchorId, toId);
      if (!edge) continue;
      const prefix = planRouteInternal(fromId, anchorId, nextVisited, opts);
      if (!prefix) continue;
      const cand = buildRoutePlan(fromId, toId, [
        ...prefix.legs,
        { mode: 'walk', from: anchorId, to: toId, minutes: edge.minutes, fareYen: 0 },
      ]);
      if (isBetterRoute(cand, best)) best = cand;
    }
    return best;
  } else {
    // 5) 常规地点与隐藏包间：查步行近路时将隐藏包间折算到所属主餐厅，确保从包间回小屋门口同样走近路
    const effFrom = from.privateRoomOf ?? fromId;
    const effTo = to.privateRoomOf ?? toId;
    const shortcut = findWalkShortcut(effFrom, effTo);
    if (shortcut) {
      legs.push({ mode: 'walk', from: fromId, to: toId, minutes: shortcut.minutes, fareYen: 0 });
    } else if (from.station === to.station) {
      legs.push({ mode: 'walk', from: fromId, to: toId, minutes: Math.max(1, from.walkMinutes + to.walkMinutes), fareYen: 0 });
    } else {
      const sa = STATION_BY_ID.get(from.station);
      const sb = STATION_BY_ID.get(to.station);
      if (!sa || !sb) return null;
      const edges = trainPath(sa.id, sb.id, opts);
      if (!edges) return null;
      if (from.walkMinutes > 0) legs.push({ mode: 'walk', from: fromId, to: sa.placeId, minutes: from.walkMinutes, fareYen: 0 });
      let at = sa.id;
      for (const e of edges) {
        const next = e.a === at ? e.b : e.a;
        const fromSt = STATION_BY_ID.get(at);
        const toSt = STATION_BY_ID.get(next);
        if (!fromSt || !toSt) return null;
        legs.push({
          mode: transitModeOf(e),
          from: fromSt.placeId,
          to: toSt.placeId,
          line: e.line,
          edgeId: e.id,
          ...(e.lineId ? { lineId: e.lineId } : {}),
          ...(e.transportKind ? { transportKind: e.transportKind } : {}),
          minutes: e.minutes,
          fareYen: e.fareYen,
        });
        at = next;
      }
      if (to.walkMinutes > 0) legs.push({ mode: 'walk', from: sb.placeId, to: toId, minutes: to.walkMinutes, fareYen: 0 });
    }
  }
  return buildRoutePlan(fromId, toId, legs);
}

/**
 * 从一个地点到另一个地点怎么走：步行到车站 → 乘车（铁道/水巴/飞艇）→ 步行到目的地。同一个车站周边的两个地点直接步行；
 * 私有住处绑定所属 residentialHub，上下楼固定 1–2 分钟，同片区往返身边地点经街口寻路（不绕车站翻倍）；
 * 声明了 attachedTo 的支路地点按实际挂接点拼接多腿，禁止普通同站兜底生成绕过挂接点的直达单腿。
 * 支持通过 opts.canUseEdge / allowMultimodal 做动态子图裁剪；cataloged 片区与边默认永不参与寻路。
 * 这里不判断营业、容量、公开与否（那是调用方的事），只算路。到不了或地点不存在返回 null。
 */
export function planRoute(fromId: string, toId: string, opts?: PlanRouteOptions): RoutePlan | null {
  return planRouteInternal(fromId, toId, new Set(), opts);
}

/** 从某个地点回小屋门口要多少车费（回程预留额）和多久。已经在门口是 0。 */
export function homeward(fromId: string, opts?: PlanRouteOptions): { fareYen: number; minutes: number } {
  if (fromId === HOUSE_ENTRANCE) return { fareYen: 0, minutes: 0 };
  const r = planRoute(fromId, HOUSE_ENTRANCE, opts);
  return r ? { fareYen: r.fareYen, minutes: r.minutes } : { fareYen: 0, minutes: 0 };
}

/** 营业时间判断：minuteOfDay 是世界时区里这一刻是当天第几分钟；weekday 为 0=周日..6=周六（对齐 core/time.ts localParts().weekday）。 */
export function clockMinutes(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function inTimeWindow(w: { open: string; close: string }, minuteOfDay: number): boolean {
  const o = clockMinutes(w.open);
  const c = clockMinutes(w.close);
  return o <= c ? minuteOfDay >= o && minuteOfDay < c : minuteOfDay >= o || minuteOfDay < c;
}

export function openAt(p: Place, minuteOfDay: number, weekday?: number): boolean {
  if (weekday !== undefined && p.closedWeekdays?.includes(weekday)) return false;
  if (p.hourWindows && p.hourWindows.length > 0) {
    return p.hourWindows.some((w) => inTimeWindow(w, minuteOfDay));
  }
  if (!p.hours) return true;
  return inTimeWindow(p.hours, minuteOfDay);
}

/** 配送时段判断：按 delivery.hours 与 delivery.closedWeekdays（未设则继承地点 closedWeekdays）判定。 */
export function deliveryOpenAt(p: Place, minuteOfDay: number, weekday?: number): boolean {
  const d = p.delivery;
  if (!d || d.hours.length === 0) return false;
  const closedDays = d.closedWeekdays ?? p.closedWeekdays;
  if (weekday !== undefined && closedDays?.includes(weekday)) return false;
  return d.hours.some((w) => inTimeWindow(w, minuteOfDay));
}

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** 将地点的营业时间、分段时段与公休日格式化为展示文案。 */
export function formatPlaceHours(p: Place): string {
  const base =
    p.hourWindows && p.hourWindows.length > 0
      ? p.hourWindows.map((w) => `${w.open}–${w.close}`).join('、')
      : p.hours
        ? `${p.hours.open}–${p.hours.close}`
        : '全天';
  if (p.closedWeekdays && p.closedWeekdays.length > 0) {
    const days = p.closedWeekdays
      .map((d) => WEEKDAY_ZH[d])
      .filter((s): s is (typeof WEEKDAY_ZH)[number] => Boolean(s));
    if (days.length > 0) return `${base}（${days.join('、')}公休）`;
  }
  return base;
}

/** 交通运营时间窗判断：first < last 为日内区间 [first, last)，first >= last 为跨午夜区间 [first, 24:00) ∪ [00:00, last)。 */
export function transitHoursOpenAt(hours: TransitHours, minuteOfDay: number): boolean {
  const f = clockMinutes(hours.first);
  const l = clockMinutes(hours.last);
  return f < l ? minuteOfDay >= f && minuteOfDay < l : minuteOfDay >= f || minuteOfDay < l;
}

/** 按两端的车站编号或车站地点编号查找直连开放交通边（平行边场景请优先使用 O(1) 的 transitEdgeById）。 */
export function transitEdgeBetween(
  fromPlaceOrStation: string,
  toPlaceOrStation: string,
  opts?: EffectiveOpennessOpts,
): TransitEdge | undefined {
  const sa = STATION_BY_ID.get(fromPlaceOrStation)?.id ?? PLACE_BY_ID.get(fromPlaceOrStation)?.station;
  const sb = STATION_BY_ID.get(toPlaceOrStation)?.id ?? PLACE_BY_ID.get(toPlaceOrStation)?.station;
  if (!sa || !sb || sa === sb) return undefined;
  const pool = opts?.includeWave3StageA ? visibleTransitEdges(opts) : TRANSIT_EDGES;
  return pool.find((e) => (e.a === sa && e.b === sb) || (e.a === sb && e.b === sa));
}

/** 判断一段交通在某个本地分钟是否处于运营时间窗内（优先按 edgeId O(1) 精确查找，缺省按起止站回退）。 */
export function transitEdgeOpenAt(
  fromPlaceOrStation: string,
  toPlaceOrStation: string,
  minuteOfDay: number,
  edgeId?: string,
): { open: boolean; edge?: TransitEdge; hours: TransitHours } {
  const edge = (edgeId ? transitEdgeById(edgeId) : undefined) ?? transitEdgeBetween(fromPlaceOrStation, toPlaceOrStation);
  const hours = edge?.hours ?? TRANSIT_DEFAULT_HOURS;
  return { open: transitHoursOpenAt(hours, minuteOfDay), ...(edge ? { edge } : {}), hours };
}

function validClock(hhmm: string): boolean {
  if (!/^\d\d:\d\d$/.test(hhmm)) return false;
  const h = Number(hhmm.slice(0, 2));
  const m = Number(hhmm.slice(3, 5));
  return h >= 0 && h < 24 && m >= 0 && m < 60;
}

/** 目录自检：启动时跑一次，写错了直接拒绝启动（比运行中走到坏数据再报错好查）。返回问题列表。 */
export function validateCatalog(): string[] {
  const problems: string[] = [];
  for (const pack of ALL_CONTENT_PACKS) {
    problems.push(...validateContentPack(pack));
  }
  const dup = (ids: string[], what: string) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) problems.push(`${what}编号重复：${id}`);
      seen.add(id);
    }
  };
  dup(ALL_AREAS.map((a) => a.id), '片区');
  dup(ALL_AREAS.map((a) => a.districtId ?? a.id), '四层街区');
  dup(ALL_CONTENT_PACKS.map((p) => p.packId), '内容包');
  dup(ALL_STATIONS.map((s) => s.id), '车站');
  dup(ALL_PLACES.map((p) => p.id), '地点');
  dup(ALL_NEIGHBORHOODS.map((n) => n.id), '街区');
  dup(ALL_TRANSIT_EDGES.map((e) => e.id), '线路段');
  dup(ITEM_TYPES.map((i) => i.type), '物品类型');
  dup(ALL_STATION_STAMPS.map((s) => s.stampId), '车站印章');
  dup(ALL_STATION_STAMPS.map((s) => s.stationId), '车站印章所属车站');
  dup(ALL_STATION_STAMPS.map((s) => s.placeId), '车站印章所属地点');
  const sourceIds = new Set(ALL_SOURCES.map((s) => s.id));
  const wardIds = new Set(ALL_WARDS.map((w) => w.id));
  for (const w of ALL_WARDS) {
    if (!WARD_ID_RE.test(w.id)) problems.push(`架空区 ID 不符合单冒号规范：${w.id}`);
    if (!sourceIds.has(w.source)) problems.push(`架空区 ${w.id} 的来源 ${w.source} 不存在`);
  }
  for (const p of ALL_CONTENT_PACKS) {
    if (!PACK_ID_RE.test(p.packId)) problems.push(`内容包 ID 不符合单冒号规范：${p.packId}`);
  }
  for (const a of ALL_AREAS) {
    if (!isValidAreaId(a.id)) problems.push(`片区 ${a.id} 不符合 ^[a-z0-9-]+$`);
    if (a.districtId && !DIST_ID_RE.test(a.districtId)) problems.push(`片区 ${a.id} 的四层街区 ID 不合法：${a.districtId}`);
    if (a.wardId && !wardIds.has(a.wardId)) problems.push(`片区 ${a.id} 的架空区 ${a.wardId} 不存在`);
    if (a.hubStationId && !STATION_BY_ID.has(a.hubStationId)) problems.push(`片区 ${a.id} 的主车站 ${a.hubStationId} 不存在`);
  }
  for (const s of ALL_STATIONS) {
    if (!STATION_ID_RE.test(s.id)) problems.push(`车站 ID 不符合单冒号规范：${s.id}`);
    for (const stop of s.stops) {
      if (!FROZEN_DOUBLE_COLON_STOP_IDS.has(stop.id) && !STATION_ID_RE.test(stop.id)) {
        problems.push(`车站 ${s.id} 的站台 ID 违反单冒号规范：${stop.id}`);
      }
    }
    if (!AREA_BY_ID.has(s.area)) problems.push(`车站 ${s.id} 的片区不存在`);
    if (s.isSubStation && (!s.parentStationId || !STATION_BY_ID.has(s.parentStationId))) {
      problems.push(`支站 ${s.id} 缺少合法的 parentStationId：${String(s.parentStationId)}`);
    }
    const a = AREA_BY_ID.get(s.area);
    const isCatalogedStation = s.openness === 'cataloged' || a?.openness === 'cataloged';
    const p = PLACE_BY_ID.get(s.placeId);
    if (!isCatalogedStation && !s.isSubStation) {
      if (!p || p.type !== 'station' || p.station !== s.id || p.walkMinutes !== 0) {
        problems.push(`车站 ${s.id} 的地点 ${s.placeId} 不对`);
      }
      if (!STAMP_BY_STATION.has(s.id)) {
        problems.push(`开放车站 ${s.id} 缺少唯一站章配置`);
      }
    } else if (a?.openness === 'cataloged' && p && !p.wave3StageA) {
      problems.push(`规划中片区 ${s.area} 的车站 ${s.id} 不得注册可停留地点 ${s.placeId}`);
    }
  }
  for (const st of ALL_STATION_STAMPS) {
    const s = STATION_BY_ID.get(st.stationId);
    if (!s || s.placeId !== st.placeId) problems.push(`站章 ${st.stampId} 绑定的车站/地点不匹配`);
  }
  for (const e of ALL_TRANSIT_EDGES) {
    if (!EDGE_ID_RE.test(e.id)) problems.push(`线路段 ID 不符合单冒号规范：${e.id}`);
    const sa = STATION_BY_ID.get(e.a);
    const sb = STATION_BY_ID.get(e.b);
    if (!sa || !sb) problems.push(`线路段 ${e.id} 的车站不存在`);
    if (e.berthStationId && !STATION_BY_ID.has(e.berthStationId)) {
      problems.push(`线路段 ${e.id} 的停靠支站 ${e.berthStationId} 不存在`);
    }
    if (!Number.isInteger(e.fareYen) || e.fareYen < 0 || !Number.isInteger(e.minutes) || e.minutes <= 0) {
      problems.push(`线路段 ${e.id} 的耗时或票价不对`);
    }
    if (!e.hours || !validClock(e.hours.first) || !validClock(e.hours.last) || e.hours.first === e.hours.last) {
      problems.push(`线路段 ${e.id} 的首末班时间格式不对`);
    } else if (e.serviceWindow) {
      if (
        e.serviceWindow.firstMin !== clockMinutes(e.hours.first) ||
        e.serviceWindow.lastMin !== clockMinutes(e.hours.last)
      ) {
        problems.push(`线路段 ${e.id} 的 serviceWindow 与 hours 不一致`);
      }
    }
    if (sa && sb && !FROZEN_TRANSIT_EDGE_IDS.has(e.id) && !SUB_STATION_TRANSIT_EDGE_IDS.has(e.id)) {
      const [slugA, slugB] = sa.area < sb.area ? [sa.area, sb.area] : [sb.area, sa.area];
      if (!e.id.endsWith(`-${slugA}-${slugB}`)) {
        problems.push(`新增跨区边 ${e.id} 未遵循字典升序命名律 te:<line>-${slugA}-${slugB}`);
      }
    }
    for (const s of e.sources) if (!sourceIds.has(s)) problems.push(`线路段 ${e.id} 的来源 ${s} 不存在`);
  }
  const stageBRailOnly = { includeWave3StageA: true, includeWave3StageB: true, allowMultimodal: false };
  for (const id of WAVE3_STAGE_B_ALLOWED_CAPABILITIES.keys()) {
    if (!WAVE3_STAGE_B_PLACE_IDS.has(id)) problems.push(`Wave 3 Stage B 缺少地点 ${id}`);
  }
  for (const p of [...PLACES, ...WAVE3_STAGE_B_PLACES]) {
    const pa = AREA_BY_ID.get(p.area);
    if (!pa) problems.push(`地点 ${p.id} 的片区不存在`);
    if (WAVE3_STAGE_B_PLACE_IDS.has(p.id)) {
      const allowed = WAVE3_STAGE_B_ALLOWED_CAPABILITIES.get(p.id);
      if (!p.wave3StageB || p.hidden || !allowed || p.capabilities.some((cap) => !allowed.includes(cap.kind)) ||
          allowed.some((kind) => !placeHasCapability(p, kind))) {
        problems.push(`Wave 3 Stage B 地点 ${p.id} 公开标记或能力白名单不符`);
      }
      if (!p.fictional || p.source !== 'fictional' || p.homeSpec || p.residentialDistrict || p.reservation || p.delivery ||
          (p.goods.length && !placeHasCapability(p, 'shop'))) {
        problems.push(`Wave 3 Stage B 地点 ${p.id} 配置超出开放范围`);
      }
      const hub = STATION_BY_ID.get(p.station);
      if (!WAVE3_STAGE_A_AREA_IDS.has(p.area) || p.station !== pa?.hubStationId || !hub ||
          p.attachedTo?.length !== 1 || p.attachedTo[0] !== hub.placeId) {
        problems.push(`Wave 3 Stage B 地点 ${p.id} 必须只连接本区主站`);
      }
      if (publicPlace(p.id, { includeWave3StageA: true }) || planRoute(p.id, HOUSE_ENTRANCE, { includeWave3StageA: true })) {
        problems.push(`Wave 3 Stage B 地点 ${p.id} 在 Stage A 不得开放`);
      }
    } else if (pa?.openness === 'cataloged') problems.push(`地点 ${p.id} 不得归属规划中（cataloged）片区 ${p.area}`);
    const neighborhoods = p.wave3StageB ? ALL_NEIGHBORHOODS : NEIGHBORHOODS;
    if (!neighborhoods.some((n) => n.id === p.neighborhood && n.area === p.area)) problems.push(`地点 ${p.id} 的街区不存在`);
    if (!STATION_BY_ID.has(p.station)) problems.push(`地点 ${p.id} 的车站不存在`);
    if (!sourceIds.has(p.source)) problems.push(`地点 ${p.id} 的来源不存在`);
    if (p.hours && !(validClock(p.hours.open) && validClock(p.hours.close))) problems.push(`地点 ${p.id} 的营业时间格式不对`);
    if (p.hourWindows !== undefined) {
      if (p.hourWindows.length === 0) problems.push(`地点 ${p.id} 的分段营业时间不能为空`);
      for (const w of p.hourWindows) {
        if (!w || !validClock(w.open) || !validClock(w.close) || w.open === w.close) {
          problems.push(`地点 ${p.id} 的分段营业时间格式不对`);
        }
      }
    }
    if (p.closedWeekdays !== undefined) {
      for (const d of p.closedWeekdays) {
        if (!Number.isInteger(d) || d < 0 || d > 6) {
          problems.push(`地点 ${p.id} 的公休日星期值不对：${String(d)}`);
        }
      }
    }
    dup(p.goods.map((g) => g.sku), `地点 ${p.id} 的商品`);
    for (const g of p.goods) {
      if (!ITEM_BY_TYPE.has(g.type)) problems.push(`地点 ${p.id} 的商品 ${g.sku} 的物品类型不存在`);
      if (!Number.isInteger(g.priceYen) || g.priceYen <= 0) problems.push(`地点 ${p.id} 的商品 ${g.sku} 价格不是正整数空币`);
    }
    if (p.delivery !== undefined) {
      const d = p.delivery;
      if (d.hours.length === 0) problems.push(`地点 ${p.id} 的配送时段不能为空`);
      for (const w of d.hours) {
        if (!w || !validClock(w.open) || !validClock(w.close) || w.open === w.close) {
          problems.push(`地点 ${p.id} 的配送时段格式不对`);
        }
      }
      if (d.closedWeekdays !== undefined) {
        for (const day of d.closedWeekdays) {
          if (!Number.isInteger(day) || day < 0 || day > 6) {
            problems.push(`地点 ${p.id} 的配送公休日星期值不对：${String(day)}`);
          }
        }
      }
      if (d.goods.length === 0) problems.push(`地点 ${p.id} 的配送菜单不能为空`);
      dup(d.goods.map((g) => g.sku), `地点 ${p.id} 的配送菜品`);
      for (const g of d.goods) {
        if (!ITEM_BY_TYPE.has(g.type)) problems.push(`地点 ${p.id} 的配送菜品 ${g.sku} 的物品类型不存在`);
        if (!Number.isInteger(g.priceYen) || g.priceYen <= 0) problems.push(`地点 ${p.id} 的配送菜品 ${g.sku} 价格不是正整数空币`);
      }
      if (!Number.isInteger(d.deliveryFeeYen) || d.deliveryFeeYen < 0) problems.push(`地点 ${p.id} 的配送费不对`);
      if (!Number.isInteger(d.minOrderYen) || d.minOrderYen < 0) problems.push(`地点 ${p.id} 的起送金额不对`);
      if (!Number.isInteger(d.maxItems) || d.maxItems <= 0) problems.push(`地点 ${p.id} 的每单份数上限不对`);
      if (
        !Number.isInteger(d.etaMinutes.min) ||
        !Number.isInteger(d.etaMinutes.max) ||
        d.etaMinutes.min <= 0 ||
        d.etaMinutes.max < d.etaMinutes.min
      ) {
        problems.push(`地点 ${p.id} 的送达时长区间不对`);
      }
      if (!Number.isInteger(d.rainDelayMinutes) || d.rainDelayMinutes < 0) problems.push(`地点 ${p.id} 的雨天加时不对`);
    }
    if (p.reservation !== undefined) {
      const r = p.reservation;
      if (r.reservationOnly !== true) problems.push(`地点 ${p.id} 的预约配置 reservationOnly 必须为 true`);
      if (r.slots.length === 0) problems.push(`地点 ${p.id} 的预约时段不能为空`);
      dup([...r.slots], `地点 ${p.id} 的预约时段`);
      for (const slot of r.slots) {
        if (!validClock(slot)) problems.push(`地点 ${p.id} 的预约时段格式不对：${slot}`);
      }
      if (!Number.isInteger(r.privateRooms) || r.privateRooms < 1) {
        problems.push(`地点 ${p.id} 的包间数必须是正整数`);
      }
      if (r.courses.length === 0) problems.push(`地点 ${p.id} 的预约套餐不能为空`);
      dup(r.courses.map((c) => c.id), `地点 ${p.id} 的预约套餐`);
      for (const c of r.courses) {
        if (!c.id || !c.name) problems.push(`地点 ${p.id} 的预约套餐缺少编号或名称`);
        if (!Number.isInteger(c.priceYen) || c.priceYen <= 0) problems.push(`地点 ${p.id} 的预约套餐 ${c.id} 价格不是正整数空币`);
        if (!Number.isInteger(c.durationMinutes) || c.durationMinutes <= 0) {
          problems.push(`地点 ${p.id} 的预约套餐 ${c.id} 时长不是正整数分钟`);
        }
      }
      if (!Array.isArray(r.menu) || r.menu.length < 8 || r.menu.length > 16) {
        problems.push(`地点 ${p.id} 的单点菜单数量须为 8~16 道`);
      } else {
        dup(r.menu.map((m) => m.id), `地点 ${p.id} 的单点菜单`);
        const validCats = new Set<string>(RESERVATION_MENU_CATEGORIES);
        for (const m of r.menu) {
          if (!m.id || !m.name) problems.push(`地点 ${p.id} 的单点菜品缺少编号或名称`);
          if (!validCats.has(m.category)) problems.push(`地点 ${p.id} 的单点菜品 ${m.id} 分类不合法：${String(m.category)}`);
          if (!Number.isInteger(m.priceYen) || m.priceYen <= 0) {
            problems.push(`地点 ${p.id} 的单点菜品 ${m.id} 单价不是正整数空币`);
          }
          if (typeof m.limited !== 'boolean') {
            problems.push(`地点 ${p.id} 的单点菜品 ${m.id} limited 必须是布尔值`);
          }
        }
      }
      if (r.closedWeekdays !== undefined) {
        for (const day of r.closedWeekdays) {
          if (!Number.isInteger(day) || day < 0 || day > 6) {
            problems.push(`地点 ${p.id} 的预约公休日星期值不对：${String(day)}`);
          }
        }
      }
      if (Number.isInteger(r.privateRooms) && r.privateRooms >= 1) {
        for (let n = 1; n <= r.privateRooms; n++) {
          const rid = privateRoomPlaceId(p.id, n);
          const room = PLACE_BY_ID.get(rid);
          if (!room || room.hidden !== true || room.privateRoomOf !== p.id || room.roomNumber !== n) {
            problems.push(`地点 ${p.id} 缺少合法的隐藏包间节点 ${rid}`);
          }
        }
      }
    }
    if (p.privateRoomOf !== undefined || p.roomNumber !== undefined) {
      if (p.hidden !== true) problems.push(`包间地点 ${p.id} 必须是不公开的节点`);
      const parent = p.privateRoomOf ? PLACE_BY_ID.get(p.privateRoomOf) : undefined;
      if (!parent || !parent.reservation) {
        problems.push(`包间地点 ${p.id} 指向的所属餐厅 ${String(p.privateRoomOf)} 不存在或不支持预约`);
      } else if (!Number.isInteger(p.roomNumber) || p.roomNumber! < 1 || p.roomNumber! > parent.reservation.privateRooms) {
        problems.push(`包间地点 ${p.id} 的包间编号不对：${String(p.roomNumber)}`);
      }
    }
    if (!Array.isArray(p.capabilities)) {
      problems.push(`地点 ${p.id} 缺少 capabilities 声明`);
    } else {
      const capKinds = new Set<string>();
      for (const cap of p.capabilities) {
        if (capKinds.has(cap.kind)) {
          problems.push(`地点 ${p.id} 重复声明能力：${cap.kind}`);
        }
        capKinds.add(cap.kind);
        switch (cap.kind) {
          case 'shop':
            if (p.goods.length === 0 && !(p.id in APPAREL_SHOP_PLACES)) {
              problems.push(`地点 ${p.id} 声明了 shop 能力但没有在售商品`);
            }
            break;
          case 'locker':
            if (cap.scope !== 'station' && cap.scope !== 'home') {
              problems.push(`地点 ${p.id} 的 locker.scope 不合法：${String(cap.scope)}`);
            }
            break;
          case 'stamp_desk':
            if (!STAMP_BY_PLACE.has(p.id)) {
              problems.push(`地点 ${p.id} 声明了 stamp_desk 能力但没有对应车站印章`);
            }
            break;
          case 'book_corner':
            if (cap.mode !== 'shelf' && cap.mode !== 'drift') {
              problems.push(`地点 ${p.id} 的 book_corner.mode 不合法：${String(cap.mode)}`);
            }
            break;
          case 'trace_spot':
            if (typeof cap.label !== 'string' || !cap.label.trim()) {
              problems.push(`地点 ${p.id} 的 trace_spot.label 不能为空`);
            }
            break;
          case 'game_tables':
            if (!Array.isArray(cap.games) || cap.games.length === 0 || (cap.games as readonly unknown[]).some((g) => typeof g !== 'string' || !g.trim())) {
              problems.push(`地点 ${p.id} 的 game_tables.games 必须是非空游戏列表`);
            }
            break;
          case 'doorstep':
            if (cap.target !== 'house' && cap.target !== 'residential_hub') {
              problems.push(`地点 ${p.id} 的 doorstep.target 不合法：${String(cap.target)}`);
            }
            break;
          case 'postbox':
            break;
          case 'consignment':
            if (!Array.isArray(cap.types) || cap.types.length === 0) {
              problems.push(`地点 ${p.id} 的 consignment.types 不能为空`);
            } else {
              for (const t of cap.types) {
                if (!ITEM_BY_TYPE.has(t)) problems.push(`地点 ${p.id} 的 consignment 物品类型 ${t} 不存在`);
              }
            }
            if (!Number.isInteger(cap.feePct) || cap.feePct < 0 || cap.feePct > 50) {
              problems.push(`地点 ${p.id} 的 consignment.feePct 不合法：${String(cap.feePct)}`);
            }
            break;
          default:
            break;
        }
      }
    }
    if (p.attachedTo !== undefined) {
      if (p.attachedTo.length === 0) {
        problems.push(`支路地点 ${p.id} 的 attachedTo 不能为空`);
      } else {
        dup([...p.attachedTo], `地点 ${p.id} 的 attachedTo`);
        for (const tid of p.attachedTo) {
          const target = PLACE_BY_ID.get(tid);
          if (!target || target.hidden || tid === p.id) {
            problems.push(`支路地点 ${p.id} 的挂接目标 ${tid} 不合法`);
          }
          const hasEdge = WALK_SHORTCUTS.some((s) => (s.a === p.id && s.b === tid) || (s.b === p.id && s.a === tid));
          if (!hasEdge) {
            problems.push(`支路地点 ${p.id} 与挂接目标 ${tid} 缺少双向步行连接`);
          }
        }
      }
    }
    if (p.id !== HOUSE_ENTRANCE && !planRoute(p.id, HOUSE_ENTRANCE, p.wave3StageB ? stageBRailOnly : undefined)) problems.push(`地点 ${p.id} 回不了小屋门口`);
  }
  dup(
    reservationPlaces().flatMap((p) => p.reservation!.menu.map((m) => m.id)),
    '全城餐厅单点菜品',
  );
  for (const gt of GIFT_ITEM_TYPES) {
    const it = ITEM_BY_TYPE.get(gt);
    if (!it) problems.push(`礼物物品类型 ${gt} 不存在`);
    else if (it.carry_home !== true) problems.push(`礼物物品类型 ${gt} 必须显式标注 carry_home: true`);
    if (!findGiftGood(gt)) problems.push(`礼物物品类型 ${gt} 未在礼品店上架`);
  }
  for (const g of ALL_VENDING_GOODS) {
    if (!ITEM_BY_TYPE.has(g.type)) problems.push(`售货机商品 ${g.sku} 的物品类型不存在`);
    if (!Number.isInteger(g.priceYen) || g.priceYen <= 0) problems.push(`售货机商品 ${g.sku} 价格不是正整数空币`);
  }
  for (const s of WALK_SHORTCUTS) {
    if (!PLACE_BY_ID.has(s.a) || !PLACE_BY_ID.has(s.b)) problems.push(`步行近路 ${s.a} ↔ ${s.b} 的地点不存在`);
    if (!Number.isInteger(s.minutes) || s.minutes <= 0) problems.push(`步行近路 ${s.a} ↔ ${s.b} 的耗时不对`);
  }
  dup(BRIDGE_ACTIVITIES.map((a) => a.id), '桥上动作');
  for (const act of BRIDGE_ACTIVITIES) {
    if (!Number.isInteger(act.costYen) || act.costYen < 0) problems.push(`桥上动作 ${act.id} 的费用不对`);
    if (!Number.isInteger(act.defaultMinutes) || act.defaultMinutes <= 0) problems.push(`桥上动作 ${act.id} 的默认时长不对`);
    for (const pid of act.places) {
      if (!PLACE_BY_ID.has(pid)) problems.push(`桥上动作 ${act.id} 的地点 ${pid} 不存在`);
    }
  }
  for (const id of WAVE3_STAGE_B_LANDMARK_ACTIVITIES.keys()) {
    if (!WAVE3_STAGE_A_PLACE_IDS.has(id)) problems.push(`Stage B 活动引用了不存在的观光点 ${id}`);
  }
  const expandedPlaces = ALL_PLACES.map((p) => stageBPlace(p, stageBRailOnly)!);
  problems.push(...validateActivitiesCatalog(expandedPlaces, (t) => ITEM_BY_TYPE.has(t)));
  problems.push(...validateJobsCatalog(expandedPlaces));
  problems.push(...validateRecipesCatalog(expandedPlaces, (t) => ITEM_BY_TYPE.has(t)));
  problems.push(...validatePlaceAtmospheres(ALL_PLACES));

  // Wave 3 Stage A 叠加层自检（D8）：编号、引用、允许能力白名单、纯铁道连通 HOUSE_ENTRANCE 与双入口站、默认关隔离
  const stageARailOnlyOpts: PlanRouteOptions = { includeWave3StageA: true, allowMultimodal: false };
  const stageAOverlayAreas = new Set<string>();
  for (const overlay of WAVE3_STAGE_A_OVERLAYS) {
    if (stageAOverlayAreas.has(overlay.areaId)) {
      problems.push(`Wave 3 Stage A 叠加层重复声明片区：${overlay.areaId}`);
    }
    stageAOverlayAreas.add(overlay.areaId);
    if (overlay.effectiveOpenness !== 'transitable') {
      problems.push(`Wave 3 Stage A 片区 ${overlay.areaId} 的有效开放态必须为 transitable`);
    }
    const baseArea = AREA_BY_ID.get(overlay.areaId);
    if (!baseArea) {
      problems.push(`Wave 3 Stage A 叠加层引用的片区不存在：${overlay.areaId}`);
    } else if (baseArea.openness !== 'cataloged') {
      problems.push(`Wave 3 Stage A 片区 ${overlay.areaId} 的静态基线必须维持 cataloged`);
    }
    const evac = PLACE_BY_ID.get(overlay.evacuationPlaceId);
    if (!evac || evac.hidden || evac.type !== 'station' || AREA_BY_ID.get(evac.area)?.openness !== 'livable') {
      problems.push(`Wave 3 Stage A 片区 ${overlay.areaId} 的疏散车站 ${overlay.evacuationPlaceId} 必须是开放 livable 车站`);
    }
    for (const stId of overlay.promotedStationIds) {
      const st = STATION_BY_ID.get(stId);
      if (!st || st.area !== overlay.areaId) {
        problems.push(`Wave 3 Stage A 晋升车站 ${stId} 不存在或不归属片区 ${overlay.areaId}`);
        continue;
      }
      const sp = PLACE_BY_ID.get(st.placeId);
      if (!sp || !sp.wave3StageA) {
        problems.push(`Wave 3 Stage A 晋升车站 ${stId} 的地点 ${st.placeId} 未注册为 Stage A 地点`);
      } else if (!st.isSubStation && (sp.type !== 'station' || sp.station !== st.id || sp.walkMinutes !== 0)) {
        problems.push(`Wave 3 Stage A 主车站 ${stId} 的站厅地点 ${st.placeId} 须满足 type='station' 且 walkMinutes=0`);
      }
    }
    for (const edgeId of overlay.promotedEdgeIds) {
      const edge = TRANSIT_EDGE_BY_ID.get(edgeId);
      if (!edge) {
        problems.push(`Wave 3 Stage A 晋升交通边 ${edgeId} 不存在`);
        continue;
      }
      if (effectiveEdgeOpenness(edge, { includeWave3StageA: true, includeMultimodal: true }) !== 'transitable') {
        problems.push(`Wave 3 Stage A 晋升交通边 ${edgeId} 未正确升格为 transitable`);
      }
      const sa = STATION_BY_ID.get(edge.a);
      const sb = STATION_BY_ID.get(edge.b);
      if (
        !sa ||
        !sb ||
        effectiveStationOpenness(sa, { includeWave3StageA: true }) === 'cataloged' ||
        effectiveStationOpenness(sb, { includeWave3StageA: true }) === 'cataloged'
      ) {
        problems.push(`Wave 3 Stage A 晋升交通边 ${edgeId} 的端点车站未全部开放`);
      }
    }
    const stampSpec = ALL_STATION_STAMPS.find((s) => s.stampId === overlay.stampId);
    if (!stampSpec) {
      problems.push(`Wave 3 Stage A 站章 ${overlay.stampId} 不存在`);
    } else {
      if (!overlay.promotedStationIds.includes(stampSpec.stationId)) {
        problems.push(`Wave 3 Stage A 站章 ${overlay.stampId} 的车站 ${stampSpec.stationId} 未列入晋升车站`);
      }
      const sp = PLACE_BY_ID.get(stampSpec.placeId);
      if (!sp || !sp.wave3StageA || !placeHasCapability(sp, 'stamp_desk')) {
        problems.push(`Wave 3 Stage A 站章 ${overlay.stampId} 对应地点 ${stampSpec.placeId} 必须声明 stamp_desk 能力`);
      }
    }
    for (const p of overlay.places) {
      if (!p.wave3StageA || p.hidden) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 必须标记 wave3StageA=true 且非隐藏`);
      }
      if (p.area !== overlay.areaId) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 的片区 ${p.area} 与叠加层 ${overlay.areaId} 不一致`);
      }
      if (!ALL_NEIGHBORHOODS.some((n) => n.id === p.neighborhood && n.area === p.area)) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 的街区 ${p.neighborhood} 不存在`);
      }
      if (!STATION_BY_ID.has(p.station) || !WAVE3_STAGE_A_STATION_IDS.has(p.station)) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 的绑定车站 ${p.station} 不在晋升车站清单内`);
      }
      if (!sourceIds.has(p.source)) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 的来源 ${p.source} 不存在`);
      }
      if (p.hours && !(validClock(p.hours.open) && validClock(p.hours.close))) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 的营业时间格式不对`);
      }
      if (p.goods.length > 0 || p.delivery || p.reservation || p.homeSpec || p.residentialDistrict) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 不得挂接商品、外卖、预约或住宅配置`);
      }
      const capKinds = new Set<string>();
      for (const cap of p.capabilities) {
        if (capKinds.has(cap.kind)) {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 重复声明能力：${cap.kind}`);
        }
        capKinds.add(cap.kind);
        if (!WAVE3_STAGE_A_ALLOWED_CAPABILITIES.has(cap.kind)) {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 声明了超出本阶段白名单的能力：${cap.kind}`);
        }
        if (cap.kind === 'locker' && cap.scope !== 'station') {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 的 locker.scope 必须为 station`);
        }
        if (cap.kind === 'stamp_desk' && !STAMP_BY_PLACE.has(p.id)) {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 声明了 stamp_desk 但没有对应站章`);
        }
        if (cap.kind === 'trace_spot' && (typeof cap.label !== 'string' || !cap.label.trim())) {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 的 trace_spot.label 不能为空`);
        }
      }
      // 默认关开关隔离校验
      if (publicPlace(p.id) !== undefined) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 在默认关开关时不得出现在 publicPlace`);
      }
      if (planRoute(p.id, HOUSE_ENTRANCE) !== null) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 在默认关开关时不得连通小屋门口`);
      }
      // 纯铁道可达性校验（不依赖水上巴士）：必须能回 HOUSE_ENTRANCE 及全部外部入城口
      const toHouse = planRoute(p.id, HOUSE_ENTRANCE, stageARailOnlyOpts);
      if (!toHouse || toHouse.legs.some((l) => l.mode !== 'walk' && l.mode !== 'train')) {
        problems.push(`Wave 3 Stage A 地点 ${p.id} 无法仅经铁道连通回小屋门口`);
      }
      for (const ep of ENTRY_PLACES) {
        const toEntry = planRoute(p.id, ep, stageARailOnlyOpts);
        if (!toEntry || toEntry.legs.some((l) => l.mode !== 'walk' && l.mode !== 'train')) {
          problems.push(`Wave 3 Stage A 地点 ${p.id} 无法仅经铁道连通至入口站 ${ep}`);
        }
      }
    }
  }
  for (const st of STATION_STAMPS) {
    const sp = PLACE_BY_ID.get(st.placeId);
    if (!sp || !placeHasCapability(sp, 'stamp_desk')) {
      problems.push(`车站印章 ${st.stampId} 对应地点 ${st.placeId} 必须存在并声明 stamp_desk 能力`);
    }
  }
  if (!PLACE_BY_ID.get(HOUSE_STATION) || PLACE_BY_ID.get(HOUSE_STATION)?.type !== 'station') {
    problems.push('日和坂站交接点必须存在且为车站');
  }
  if (!PLACE_BY_ID.get(HOUSE_ENTRANCE)?.hidden) problems.push('小屋门口必须是不公开的节点');
  const hd = PLACE_BY_ID.get(HOUSE_DOOR);
  if (!hd || hd.hidden || !hd.houseDoor || findCapability(hd, 'doorstep')?.target !== 'house') {
    problems.push('栖光馆门前节点缺失或未正确声明 houseDoor 与 doorstep(house) 能力');
  }
  const rDoorSakaue = planRoute(HOUSE_DOOR, 'hiyorizaka:sakaue');
  if (!rDoorSakaue || rDoorSakaue.minutes !== 1 || rDoorSakaue.fareYen !== 0) {
    problems.push('栖光馆门前与坂上街口之间必须 1 分钟步行直连');
  }
  const pier = PLACE_BY_ID.get(SKYPORT_PIER);
  if (
    !pier ||
    pier.hidden ||
    !pier.wave1SkyportPier ||
    !placeHasCapability(pier, 'activities') ||
    !placeHasCapability(pier, 'trace_spot') ||
    placeHasAnyCapability(pier, ['stamp_desk', 'shop', 'vending', 'workplace', 'workbench', 'commission_board', 'consignment'])
  ) {
    problems.push('云港飞艇栈桥节点缺失或能力声明不合 Wave 1 规范');
  }
  for (const id of [NORTH_BOATHOUSE, EAST_TEAHOUSE]) {
    const branch = PLACE_BY_ID.get(id);
    if (
      !branch?.wave1HiyorizakaBatch2 || branch.hidden || !branch.attachedTo ||
      branch.goods.length || branch.capabilities.length !== 2 ||
      !placeHasCapability(branch, 'activities') || !placeHasCapability(branch, 'trace_spot')
    ) {
      problems.push(`日和坂第二批支路 ${id} 缺失或能力声明不合 Wave 1 规范`);
    }
  }
  const flowerJazz = PLACE_BY_ID.get(EAST_FLOWER_JAZZ);
  if (
    !flowerJazz ||
    flowerJazz.hidden ||
    !flowerJazz.wave1EastFlowerJazz ||
    flowerJazz.entryFacing !== '+X' ||
    !placeHasCapability(flowerJazz, 'workplace') ||
    !placeHasCapability(flowerJazz, 'shop') ||
    !placeHasCapability(flowerJazz, 'activities') ||
    !flowerJazz.attachedTo ||
    flowerJazz.attachedTo.length !== 2 ||
    !flowerJazz.attachedTo.includes('ryokogai:suzuran-closet') ||
    !flowerJazz.attachedTo.includes('ryokogai:ekimae-conbini')
  ) {
    problems.push('花房与爵士黑胶行节点缺失或能力/挂接/朝向不合 Wave 1 规范');
  }
  const pottery = PLACE_BY_ID.get(POTTERY_QUARTER);
  if (
    !pottery ||
    pottery.hidden ||
    !pottery.wave1PotteryQuarter ||
    !placeHasCapability(pottery, 'shop') ||
    !placeHasCapability(pottery, 'workbench') ||
    !placeHasCapability(pottery, 'consignment') ||
    !pottery.attachedTo ||
    pottery.attachedTo.length !== 1 ||
    !pottery.attachedTo.includes('hiyorizaka:shotengai')
  ) {
    problems.push('日和陶艺工坊节点缺失或能力/挂接不合 Wave 1 规范');
  }
  const gallery = PLACE_BY_ID.get(RYOKOBOU_GALLERY);
  if (
    !gallery ||
    gallery.hidden ||
    !gallery.wave1RyokobouGallery ||
    !placeHasCapability(gallery, 'commission_board') ||
    !placeHasCapability(gallery, 'consignment') ||
    !placeHasCapability(gallery, 'trace_spot') ||
    !gallery.attachedTo ||
    gallery.attachedTo.length !== 2 ||
    !gallery.attachedTo.includes('ryokogai:station') ||
    !gallery.attachedTo.includes('ryokogai:shiorido')
  ) {
    problems.push('棱光坊画廊副馆节点缺失或能力/挂接不合 Wave 1 规范');
  }
  // 住宅区与私有住处目录自检：四片区、唯一门牌、楼层与上下楼耗时、街口寻路可达
  dup(RESIDENTIAL_DISTRICTS.map((d) => d.id), '住宅区');
  dup(RESIDENTIAL_DISTRICTS.map((d) => d.buildingId), '住宅楼');
  dup(RESIDENTIAL_DISTRICTS.map((d) => d.hubPlaceId), '住宅区街口');
  const seenDoorplates = new Set<string>();
  const expectedCounts: Record<ResidentialDistrictId, number> = {
    'south-alley': 12,
    'terrace-south': 16,
    sakaue: 8,
    kawabe: 6,
  };
  for (const d of RESIDENTIAL_DISTRICTS) {
    if (!AREA_BY_ID.has(d.area)) problems.push(`住宅区 ${d.id} 的片区 ${d.area} 不存在`);
    if (!STATION_BY_ID.has(d.station)) problems.push(`住宅区 ${d.id} 的车站 ${d.station} 不存在`);
    const hub = PLACE_BY_ID.get(d.hubPlaceId);
    if (!hub || hub.hidden || hub.residentialDistrict !== d.id) {
      problems.push(`住宅区 ${d.id} 的公开街口 ${d.hubPlaceId} 不存在或未绑定 residentialDistrict`);
    }
    for (const np of d.nearbyPlaceIds) {
      const target = PLACE_BY_ID.get(np);
      if (!target || target.hidden) problems.push(`住宅区 ${d.id} 的身边地点 ${np} 不存在或非公开`);
    }
    if (d.units.length !== expectedCounts[d.id]) {
      problems.push(`住宅区 ${d.id} 应有 ${expectedCounts[d.id]} 间住处，实际为 ${d.units.length}`);
    }
    for (const u of d.units) {
      if (seenDoorplates.has(u.doorplate)) problems.push(`住处门牌重复：${u.doorplate}`);
      seenDoorplates.add(u.doorplate);
      if (!u.doorplate.trim() || !u.windowView.trim()) problems.push(`住处 ${u.id} 缺少门牌或窗景描述`);
      if (!Number.isInteger(u.floor) || u.floor < 1) problems.push(`住处 ${u.id} 楼层不对：${String(u.floor)}`);
      if (!Number.isInteger(u.stairsMinutes) || u.stairsMinutes < 1 || u.stairsMinutes > 2) {
        problems.push(`住处 ${u.id} 上下楼步行耗时须为 1–2 分钟，实际为 ${String(u.stairsMinutes)}`);
      }
      const hp = PLACE_BY_ID.get(u.id);
      if (!hp || !hp.hidden || hp.type !== 'residence' || hp.residentialHub !== d.hubPlaceId || !hp.homeSpec) {
        problems.push(`住处地点 ${u.id} 未正确注册为隐藏私有住处`);
      }
      const rHub = planRoute(u.id, d.hubPlaceId);
      if (!rHub || rHub.minutes !== u.stairsMinutes || rHub.fareYen !== 0) {
        problems.push(`住处 ${u.id} 到所属街口 ${d.hubPlaceId} 的步行路线不对`);
      }
    }
  }
  if (ENTRY_PLACES.length === 0) {
    problems.push('目录必须至少派生一个 livable 入城口（ENTRY_PLACES 为空）');
  }
  for (const ep of ENTRY_PLACES) {
    const p = PLACE_BY_ID.get(ep);
    if (!p || p.type !== 'station' || AREA_BY_ID.get(p.area)?.openness !== 'livable') {
      problems.push(`外部入城口 ${ep} 必须是 livable 片区的车站`);
    }
  }
  return problems;
}

function normalizeCatalogTime(ctx?: string | CatalogTimeContext): {
  dateStr: string;
  jstMonth: number;
  minuteOfDay: number;
  includeCraftGoods: boolean;
  extraGoodsByPlace?: ReadonlyMap<string, readonly Good[]>;
} {
  if (typeof ctx === 'string') {
    const m = Number(ctx.slice(5, 7));
    return {
      dateStr: ctx,
      jstMonth: Number.isInteger(m) && m >= 1 && m <= 12 ? m : 11,
      minuteOfDay: 10 * 60,
      includeCraftGoods: false,
    };
  }
  const dateStr = ctx?.dateStr ?? '2026-11-18';
  const parsedMonth = Number(dateStr.slice(5, 7));
  const jstMonth = ctx?.jstMonth ?? (Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : 11);
  const minuteOfDay = ctx?.minuteOfDay ?? 10 * 60;
  return {
    dateStr,
    jstMonth,
    minuteOfDay,
    includeCraftGoods: ctx?.includeCraftGoods === true,
    ...(ctx?.extraGoodsByPlace ? { extraGoodsByPlace: ctx.extraGoodsByPlace } : {}),
  };
}

/** 按晴空都世界日与时段返回地点当前陈列商品（纯函数，无随机与外部状态）。 */
export function goodsForPlace(p: Place, ctx?: string | CatalogTimeContext): readonly Good[] {
  const t = normalizeCatalogTime(ctx);
  if (p.id in APPAREL_SHOP_PLACES) {
    return apparelWindowForPlace(p.id, t.dateStr).map((e) => ({
      sku: e.sku,
      type: 'apparel_bundle',
      name: e.name,
      priceYen: e.priceYen,
      assetId: e.assetId,
      contentTier: e.tier,
    }));
  }
  if (placeHasCapability(p, 'vending')) {
    return vendingGoodsForMonth(t.jstMonth);
  }
  const showMaterials = t.includeCraftGoods && (!p.wave3StageB || (typeof ctx === 'object' && ctx.includeWave3StageB));
  const visibleGoods = showMaterials ? p.goods : p.goods.filter((g) => !g.craftOnly);
  const extraGoods = t.extraGoodsByPlace?.get(p.id);
  const baseGoods =
    extraGoods && extraGoods.length > 0
      ? [
          ...visibleGoods,
          ...extraGoods.filter((eg) => !visibleGoods.some((vg) => vg.sku === eg.sku)),
        ]
      : visibleGoods;
  if (p.id === 'kumominato:muginohi' && isMuginohiEveningDiscount(t.minuteOfDay)) {
    return baseGoods.map((g) => ({
      ...g,
      priceYen: Math.floor((g.priceYen * 8) / 10),
      originalPriceYen: g.priceYen,
      discountLabel: '晚间八折',
    }));
  }
  return baseGoods;
}

/** 查找地点可售或历史已下单商品（allowOffWindow=true 供跨日未决订单结算查找全池）。 */
export function findGoodAtPlace(placeId: string, sku: string, ctx?: string | CatalogTimeContext, allowOffWindow = false): Good | undefined {
  const p = place(placeId);
  if (!p) return undefined;
  const active = goodsForPlace(p, ctx).find((g) => g.sku === sku);
  if (active) return active;
  if (allowOffWindow && placeId in APPAREL_SHOP_PLACES) {
    const hit = shopApparelBySku(placeId, sku);
    if (hit) {
      return {
        sku: hit.sku,
        type: 'apparel_bundle',
        name: hit.name,
        priceYen: hit.priceYen,
        assetId: hit.assetId,
        contentTier: hit.tier,
      };
    }
  }
  if (allowOffWindow && placeHasCapability(p, 'vending')) {
    return ALL_VENDING_GOODS.find((g) => g.sku === sku);
  }
  if (allowOffWindow) {
    return p.goods.find((g) => g.sku === sku);
  }
  return undefined;
}

const ITEM_ORIGINAL_PRICE_BY_TYPE: ReadonlyMap<string, number> = (() => {
  const prices = new Map<string, number>();
  const record = (g: Good) => {
    const base = g.originalPriceYen ?? g.priceYen;
    const prev = prices.get(g.type) ?? 0;
    if (base > prev) prices.set(g.type, base);
  };
  for (const g of CONBINI_GOODS) record(g);
  for (const g of CHRISTMAS_GOODS) record(g);
  for (const g of ALL_VENDING_GOODS) record(g);
  for (const p of PLACES) {
    for (const g of p.goods) record(g);
    if (p.delivery) {
      for (const g of p.delivery.goods) record(g);
    }
  }
  for (const p of WAVE3_STAGE_B_PLACES) {
    for (const g of p.goods) if (g.craftOnly) record(g);
  }
  for (const [type, refYen] of Object.entries(CRAFTED_ITEM_REF_PRICES)) {
    const prev = prices.get(type) ?? 0;
    if (refYen > prev) prices.set(type, refYen);
  }
  for (const [type, refYen] of Object.entries({
    fresh_brioche: 320,
    spiced_apple_tea: 380,
    jazz_night_espresso_tonic: 620,
    amber_irish_coffee_na: 680,
    vintage_pocket_anthology: 950,
    ex_libris_bookmark_set: 420,
  })) {
    const prev = prices.get(type) ?? 0;
    if (refYen > prev) prices.set(type, refYen);
  }
  return prices;
})();

/**
 * 物品类型的目录原价（整数空币；折扣前原价，多店销售取最高目录原价；无价活动小物返回 0）。
 * 服饰礼盒（apparel_bundle）与拍卖孤品由 transfer-guard 按单件实例的资产/拍卖记录精算。
 */
export function catalogOriginalPriceYen(type: string): number {
  return ITEM_ORIGINAL_PRICE_BY_TYPE.get(type) ?? 0;
}

const normPlaceName = (raw: string): string =>
  raw.normalize('NFKC').toLowerCase().replace(/[\s「」『』""''·・()（）]+/g, '');

/**
 * 宽容解析公开地点入参（V2.0 5.6）：
 *  1. 精确 ID 匹配 publicPlace；
 *  2. 规范化名称精确匹配；
 *  3. 唯一子串匹配（仅搜 publicPlaces()，绝不暴露 HOUSE_ENTRANCE 或隐藏节点）。
 */
export function resolvePublicPlaceInput(
  raw: string,
  opts?: PublicPlaceFilterOpts,
): { place: Place; matchedByName: boolean } | { ambiguous: Place[] } | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const exactId = publicPlace(trimmed, opts);
  if (exactId) return { place: exactId, matchedByName: false };
  // 带冒号的视为地点 ID 写法，未命中精确 ID 直接判无，避免意外子串撞上名称或旧编号
  if (trimmed.includes(':')) return null;

  const norm = normPlaceName(trimmed);
  if (!norm) return null;
  const all = publicPlaces(opts);

  const exactNames = all.filter((p) => normPlaceName(p.name) === norm);
  if (exactNames.length === 1) return { place: exactNames[0]!, matchedByName: true };
  if (exactNames.length > 1) return { ambiguous: exactNames };

  const partial = all.filter((p) => normPlaceName(p.name).includes(norm));
  if (partial.length === 1) return { place: partial[0]!, matchedByName: true };
  if (partial.length > 1) return { ambiguous: partial };
  return null;
}
