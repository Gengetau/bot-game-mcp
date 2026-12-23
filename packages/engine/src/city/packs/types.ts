/**
 * 晴空都城市世界 · 标准街区内容包接口（对齐 docs/city/CONTENT-PACK-SPEC.md §4.1）。
 *
 * 纯只读数据契约：新增街区只需在 packs/ 下挂载一份符合本接口的标准包，
 * 零修改 ledger.ts / visits.ts / residents.ts 核心状态机。
 */
import type {
  AreaId,
  ItemType,
  Neighborhood,
  Place,
  SourceReference,
  StationComplex,
  TransitEdge,
} from '../catalog.js';

export type OpennessLevel = 'cataloged' | 'transitable' | 'livable';

export type TransportKind = 'rail' | 'subway' | 'monorail' | 'bus' | 'ferry' | 'airport_link';

/** 交通段运行方式（合同 C-03 §3.4 与主人 12-10 裁定：不用 waterbus，统一由 transportKind 归一）。 */
export type TransitMode = 'train' | 'ferry' | 'airship';
export type LegMode = 'walk' | TransitMode;

/** 将内容包 transportKind 归一为合同 C-03 §3.4 的 TransitMode。 */
export function transportKindToTransitMode(kind?: TransportKind): TransitMode {
  if (kind === 'ferry') return 'ferry';
  if (kind === 'airport_link') return 'airship';
  return 'train';
}

/** 片区微气候元数据（合同 C-05，供 weather.ts 按目录读取而不再写死三片区）。 */
export interface AreaClimateSpec {
  /** 相对晴空都基准气温的偏置（°C），缺省 0 */
  tempOffsetC: number;
  /** 04:00–09:59 晨雾概率份额（如 0.11 / 0.07 / 0.18），缺省 0.07 */
  morningFogShare?: number;
  /** 风场特征：coastal 海湾、canal 运河、hill 山坡、inland 内陆 */
  windProfile?: 'coastal' | 'canal' | 'hill' | 'inland';
  /** 是否进入海风/运河风自然风速计算（C-05 COASTAL_BREEZE_AREAS / 运河风） */
  coastalBreeze?: boolean;
  /** 是否为一级暗夜观星保护区 */
  darkSkyZone?: boolean;
}

/** 城市地图中心坐标（km，原点为棱光街 (0, 0)，东 +x、北 +y）。 */
export interface MapCenterKm {
  x: number;
  y: number;
  /** 09–12 远期片区尚无 3D 建模坐标时标 true，表示规划大致位置 */
  approx?: boolean;
}

export interface WardSpec {
  /** 架空行政区 ID，格式 ^ward:[a-z0-9-]+$（R0 不设区，M4 开新片区时由主人定名） */
  id: string;
  name: string;
  source: string;
}

/** 仅在引擎内部使用的现实原型参照字段（严禁序列化进公开输出、外部 bot 视图或网页端）。 */
export interface PackPrototypeSpec {
  weatherPoint: { lat: number; lon: number };
  distanceRef?: string;
}

export interface DistrictSpec {
  /** 标准四层街区 ID，如 'dist:ryokogai' */
  id: string;
  /** 兼容引擎 AreaId 的短别名，如 'ryokogai' */
  areaId: AreaId;
  name: string;
  /** 可选架空区归属短名（R0 不设） */
  ward?: string;
  /** 可选架空区 ID（格式 ^ward:[a-z0-9-]+$，R0 不设） */
  wardId?: string;
  /** 总规划 12 区对照 ward_id（如 'shinonome_cbd'、'aoiumi_bayfront'） */
  masterplanWardId?: string;
  openness: OpennessLevel;
  hubStationId: string;
  weatherPoint: { lat: number; lon: number };
  blurb: string;
  /** 微气候元数据（C-05） */
  climate?: AreaClimateSpec;
  /** 2D 地图归一化中心坐标（km） */
  mapCenterKm?: MapCenterKm;
  /** 地图站标两字母短码（如 HY / RG / KM / SN） */
  stationCode?: string;
  /** 是否允许作为外部 bot 默认进城入口（仅 livable 片区生效） */
  externalEntry?: boolean;
  /** 多个外部入口站时的展示/默认排序权重（越小越靠前） */
  entryOrder?: number;
}

export type PackTransitEdge = TransitEdge & {
  operator: string;
  transportKind: TransportKind;
  /** 营业里程（km，精确到 0.1 km） */
  distanceKm?: number;
};

/** 开放车站大厅的一枚确定性纪念站章（駅スタンプ）。 */
export type StationStampEmblem =
  | 'star-tree'
  | 'bridge'
  | 'owl'
  | 'terrace'
  | 'books'
  | 'stage'
  | 'wings'
  | 'firefly'
  | 'ferris'
  | 'lighthouse';

export interface StationStampSpec {
  /** 全局唯一站章 ID，如 'stamp:ryokogai' */
  stampId: string;
  /** 绑定车站综合体 ID，如 'st:ryokogai' */
  stationId: string;
  /** 盖章台所在的车站大厅地点 ID，如 'ryokogai:station' */
  placeId: string;
  /** 站章题名 */
  title: string;
  /** 站章纹样意象说明 */
  motif: string;
  /** 印泥色调（CSS 十六进制色，仅用于印章视觉呈现） */
  inkColor: string;
  /** 几何徽记代号（供网页端绘制确定性 SVG 印面纹样，对齐 C-04 与裁定②） */
  emblem: StationStampEmblem;
}

export type NpcRole =
  | 'bookseller' | 'barista' | 'chaya_host' | 'station_staff'
  | 'baker' | 'florist' | 'sento_keeper' | 'librarian' | 'shrine_keeper' | 'shopkeeper'
  | 'conbini_clerk' | 'pier_staff' | 'gallery_staff' | 'exchange_clerk' | 'dyer' | 'usher';
export type NpcLinePool = 'welcome' | 'specialty' | 'weather' | 'break' | 'closing' | 'route' | 'familiar' | 'event' | 'morning' | 'farewell';

export interface NpcSpec {
  id: `npc:${string}`;
  name: string;
  role_key: NpcRole;
  placeId: string;
  /** 店铺营业时段优先于默认轮班。分钟为当地时刻，可以跨午夜。 */
  shift: readonly [openMinute: number, closeMinute: number];
  breakAt: number;
  routeVia?: string;
  routePlaceId?: string;
  lines: Readonly<Record<NpcLinePool, readonly string[]>> & {
    readonly treat?: readonly string[];
    /** 仅告知店里还有待用饮品、不承诺当前视角可直接领取的固定台词（如未迁移或冻结室友视角）。 */
    readonly treatNotice?: readonly string[];
  };
}

export interface CityContentPack {
  /** 内容包唯一标识，如 'pack:ryokogai-ext' */
  packId: string;
  /** 内容包语义版本，任何地点/票价/商品价格变动必须递增 */
  version: string;
  /** 遵循的内容包规范版本 */
  specVersion: 1;
  /** 可选架空行政区定义（R0 不设） */
  ward?: WardSpec;
  /** 仅在内部使用的现实气象与里程参照（严禁出现在公开输出或视图中） */
  prototype: PackPrototypeSpec;
  district: DistrictSpec;
  stations: StationComplex[];
  transitEdges: PackTransitEdge[];
  neighborhoods: Neighborhood[];
  places: Place[];
  itemTypes?: ItemType[];
  stamps?: StationStampSpec[];
  npcs?: readonly NpcSpec[];
  jobs?: Record<string, unknown>[];
  recipes?: Record<string, unknown>[];
  explorations?: Record<string, unknown>[];
  communityProjects?: Record<string, unknown>[];
  sources: SourceReference[];
}

export const PACK_BASE_ACTIONS = ['say', 'travel', 'consume', 'give', 'read_item', 'inspect_item'] as const;
export const PACK_STATION_ACTIONS = [...PACK_BASE_ACTIONS, 'buy', 'store_locker', 'take_locker', 'drift_book', 'take_book', 'stamp_station'] as const;
