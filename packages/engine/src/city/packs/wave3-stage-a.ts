/**
 * 晴空都 Wave 3 · Stage A（引擎 1/2）：东云新都心与墨染町 `transitable` 运行期叠加层。
 *
 * 严格遵循 D2 / D3 / D8 契约：
 *  - 静态基线（cataloged-wards.ts、MAPPINGS v9、AREAS/STATIONS/TRANSIT_EDGES/PLACES）保持不动；
 *  - 仅在 city.expansion.wave3StageA 开启且当前居民获准进入（wave3StageAOpenFor）时，
 *    将东云新都心与墨染町及其指定主/支站、指定交通边、站章与 5 处公开地点按 `transitable` 态激活；
 *  - 5 处地点仅声明本阶段白名单能力（stamp_desk、locker、可选 vending、trace_spot），
 *    零商品、零打工、零活动、零配方、零日历、零 NPC、零住房、零新物品类型；
 *  - Stage B 的观光点活动另在 wave3-stage-b.ts 中声明，绝不改写本层地点；
 *  - 所有文案零现实地名、零 rename-r0 / rename-r1 禁用词。
 */
import type { AreaId, CapabilityKind, Neighborhood, Place } from '../catalog.js';
import type { OpennessLevel } from './types.js';
import { PACK_BASE_ACTIONS } from './types.js';

export interface Wave3StageADistrictOverlay {
  areaId: AreaId;
  effectiveOpenness: Extract<OpennessLevel, 'transitable'>;
  /** 关闸重启疏散与离线重登时回退的核心开放车站地点 ID */
  evacuationPlaceId: string;
  promotedStationIds: readonly string[];
  promotedEdgeIds: readonly string[];
  stampId: string;
  neighborhoods: readonly Neighborhood[];
  places: readonly Place[];
}

const BASE_ACTIONS: string[] = [...PACK_BASE_ACTIONS];

/** Wave 3 Stage A 地点允许声明的能力白名单（D8 自检强制校验）。 */
export const WAVE3_STAGE_A_ALLOWED_CAPABILITIES: ReadonlySet<CapabilityKind> = new Set([
  'stamp_desk',
  'locker',
  'vending',
  'trace_spot',
]);

export const WAVE3_STAGE_A_OVERLAYS: readonly Wave3StageADistrictOverlay[] = [
  {
    areaId: 'shinonome',
    effectiveOpenness: 'transitable',
    evacuationPlaceId: 'ryokogai:station',
    promotedStationIds: ['st:shinonome'],
    promotedEdgeIds: ['te:l4-ryokogai-shinonome'],
    stampId: 'stamp:shinonome',
    neighborhoods: [{ id: 'shinonome:center', area: 'shinonome', name: '东云中心区' }],
    places: [
      {
        id: 'shinonome:station',
        area: 'shinonome',
        neighborhood: 'shinonome:center',
        name: '东云新都心站',
        type: 'station',
        indoor: true,
        hours: null,
        capacity: 400,
        station: 'st:shinonome',
        walkMinutes: 0,
        rain: 'none',
        goods: [],
        wave3StageA: true,
        capabilities: [
          { kind: 'vending' },
          { kind: 'locker', scope: 'station' },
          { kind: 'stamp_desk' },
        ],
        actions: [...BASE_ACTIONS, 'buy', 'store_locker', 'take_locker', 'stamp_station'],
        blurb: '紫星深层地铁直通的高挑玻璃站厅，通透穹顶引来海湾天光，角落设着车站印章台、投币储物柜与 24 小时自动售货机。',
        source: 'prototype-network',
        fictional: false,
      },
      {
        id: 'shinonome:twin-towers-observatory',
        area: 'shinonome',
        neighborhood: 'shinonome:center',
        name: '双塔市民展望厅',
        type: 'promenade',
        indoor: true,
        hours: { open: '10:00', close: '21:00' },
        capacity: 120,
        station: 'st:shinonome',
        walkMinutes: 6,
        rain: 'none',
        goods: [],
        wave3StageA: true,
        capabilities: [{ kind: 'trace_spot', label: '展望厅留言簿' }],
        actions: BASE_ACTIONS,
        blurb: '位于 310 米高空的免费市民展望厅，环景落地玻璃俯瞰东云天际线与海湾航道，窗台边摆着一本供来客落笔的展望留言簿。',
        source: 'prototype-spaces',
        fictional: false,
      },
      {
        id: 'shinonome:mirror-plaza',
        area: 'shinonome',
        neighborhood: 'shinonome:center',
        name: '天空镜面水池',
        type: 'plaza',
        indoor: false,
        hours: null,
        capacity: 120,
        station: 'st:shinonome',
        walkMinutes: 4,
        rain: 'notice',
        goods: [],
        wave3StageA: true,
        capabilities: [],
        actions: BASE_ACTIONS,
        blurb: '双塔脚下开阔的浅水镜面广场与海风草坪，晴天倒映着流云与玻璃幕墙，傍晚常有清风掠过水面。',
        source: 'prototype-spaces',
        fictional: false,
      },
    ],
  },
  {
    areaId: 'sumizomecho',
    effectiveOpenness: 'transitable',
    evacuationPlaceId: 'kumominato:station',
    promotedStationIds: ['st:sumizomecho', 'st:sumizomecho-canal'],
    promotedEdgeIds: ['te:l1-kumominato-sumizomecho', 'te:l5-ryokogai-sumizomecho'],
    stampId: 'stamp:sumizomecho',
    neighborhoods: [{ id: 'sumizomecho:honmachi', area: 'sumizomecho', name: '墨染町本町' }],
    places: [
      {
        id: 'sumizomecho:station',
        area: 'sumizomecho',
        neighborhood: 'sumizomecho:honmachi',
        name: '墨染町本町站',
        type: 'station',
        indoor: true,
        hours: null,
        capacity: 300,
        station: 'st:sumizomecho',
        walkMinutes: 0,
        rain: 'none',
        goods: [],
        wave3StageA: true,
        capabilities: [
          { kind: 'locker', scope: 'station' },
          { kind: 'stamp_desk' },
        ],
        actions: [...BASE_ACTIONS, 'store_locker', 'take_locker', 'stamp_station'],
        blurb: '木构飞檐与青砖相映的晴环线车站大厅，检票口旁摆着墨染町纪念印章台与一排投币储物柜，出站便是古运河街巷。',
        source: 'prototype-network',
        fictional: false,
      },
      {
        id: 'sumizomecho:canal-pier',
        area: 'sumizomecho',
        neighborhood: 'sumizomecho:honmachi',
        name: '染织运河码头',
        type: 'promenade',
        indoor: false,
        hours: null,
        capacity: 80,
        station: 'st:sumizomecho',
        walkMinutes: 5,
        rain: 'notice',
        goods: [],
        wave3StageA: true,
        capabilities: [{ kind: 'trace_spot', label: '运河码头木牌' }],
        actions: BASE_ACTIONS,
        blurb: '古运河石拱桥畔的亲水木栈码头，对应墨染运河码头站，石栏边挂着一块写满旅人手记的运河码头木牌。',
        source: 'prototype-spaces',
        fictional: false,
      },
    ],
  },
];

export const WAVE3_STAGE_A_AREA_IDS: ReadonlySet<string> = new Set(WAVE3_STAGE_A_OVERLAYS.map((o) => o.areaId));
export const WAVE3_STAGE_A_STATION_IDS: ReadonlySet<string> = new Set(
  WAVE3_STAGE_A_OVERLAYS.flatMap((o) => o.promotedStationIds),
);
export const WAVE3_STAGE_A_EDGE_IDS: ReadonlySet<string> = new Set(
  WAVE3_STAGE_A_OVERLAYS.flatMap((o) => o.promotedEdgeIds),
);
export const WAVE3_STAGE_A_STAMP_IDS: ReadonlySet<string> = new Set(WAVE3_STAGE_A_OVERLAYS.map((o) => o.stampId));
export const WAVE3_STAGE_A_NEIGHBORHOODS: readonly Neighborhood[] = WAVE3_STAGE_A_OVERLAYS.flatMap(
  (o) => o.neighborhoods,
);
export const WAVE3_STAGE_A_PLACES: readonly Place[] = WAVE3_STAGE_A_OVERLAYS.flatMap((o) => o.places);
export const WAVE3_STAGE_A_PLACE_IDS: ReadonlySet<string> = new Set(WAVE3_STAGE_A_PLACES.map((p) => p.id));

const EVACUATION_BY_AREA: ReadonlyMap<string, string> = new Map(
  WAVE3_STAGE_A_OVERLAYS.map((o) => [o.areaId, o.evacuationPlaceId]),
);

/** 返回 Wave 3 Stage A 片区关闸重启或离线重登时的核心车站回退地点。 */
export function wave3StageAEvacuationPlace(areaId: string): string | undefined {
  return EVACUATION_BY_AREA.get(areaId);
}
