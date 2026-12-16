/**
 * 晴空都 Wave 2（AD-6）：12 片区 cataloged 骨架注册表（04–12 九个规划片区 + 核心三区规划支站 + 契约 §3.3 交通边）。
 *
 * 严格约束：
 *  - 九个新片区均为 openness: 'cataloged'，不放任何可停留的 Place 节点（places: []）；
 *  - 仅挂载唯一跨区主站与契约 §3.1 规定的折叠支站（isSubStation: true，exits +0）；
 *  - 全部新 ID 严格符合单冒号正则 ^(pack|ward|dist|st|te):[a-z0-9-]+$，跨区边严格 ASCII 字典序；
 *  - 交通边 mode 按契约 C-03 §3.4 与裁定归一化为 'train' | 'ferry' | 'airship'（不使用 waterbus）；
 *  - 所有文案零现实日本地名、零 R0/R1 禁用词；仅当 city.expansion.catalogedWards 开关打开时对地图与公开接口可见。
 */
import type { StationComplex, TransitHours } from '../catalog.js';
import type { CityContentPack, PackTransitEdge, TransportKind } from './types.js';
import { transportKindToTransitMode } from './types.js';

export interface TransitLineSpec {
  id: string;
  code: string;
  name: string;
  mode: 'train' | 'ferry' | 'airship';
  operator: string;
  color: string;
  /** 是否为环线定义（实际运营环态由 deriveLoopOperationalState 按沿线片区开放态动态判定） */
  loopCandidate: boolean;
  /** 环线闭环所需的沿线全部片区 slug（仅 loopCandidate=true 时使用） */
  loopAreas?: readonly string[];
}

/** 全城 8 条主干线路 + 1 条应急微驳元数据（供 /city/api/config 图例与环线闭环判定复用）。 */
export const TRANSIT_LINES: readonly TransitLineSpec[] = [
  {
    id: 'L1_seikan_loop',
    code: 'L1',
    name: '晴环线',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#15803d',
    loopCandidate: true,
    loopAreas: ['ryokogai', 'kumominato', 'sumizomecho', 'kagurazaka', 'hotaruzawa', 'hoshioka', 'shinonome', 'shirakawa'],
  },
  {
    id: 'L2_north_express',
    code: 'L2',
    name: '北环快线',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#1d4ed8',
    loopCandidate: false,
  },
  {
    id: 'L3_bayfront_line',
    code: 'L3',
    name: '碧海湾岸线',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#0891b2',
    loopCandidate: false,
  },
  {
    id: 'L4_shisei_metro',
    code: 'L4',
    name: '紫星深层地铁',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#7c3aed',
    loopCandidate: false,
  },
  {
    id: 'L5_fukogawa_ferry',
    code: 'L5',
    name: '浮光川水上巴士',
    mode: 'ferry',
    operator: '晴空都水运',
    color: '#0284c7',
    loopCandidate: false,
  },
  {
    id: 'L6_qingkong_express',
    code: 'L6',
    name: '晴空新干线',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#dc2626',
    loopCandidate: false,
  },
  {
    id: 'A1_skyport_ring',
    code: 'A1',
    name: '环城飞艇航路',
    mode: 'airship',
    operator: '晴空都航运',
    color: '#d97706',
    loopCandidate: true,
    loopAreas: ['kumominato', 'shinonome', 'hoshioka', 'hiyorizaka', 'hotaruzawa', 'kagurazaka'],
  },
  {
    id: 'A2_bay_airship',
    code: 'A2',
    name: '跨湾星海飞艇',
    mode: 'airship',
    operator: '晴空都航运',
    color: '#ea580c',
    loopCandidate: false,
  },
  {
    id: 'S1_shinonome_shuttle',
    code: 'S1',
    name: '东云应急微驳',
    mode: 'train',
    operator: '晴空都铁道',
    color: '#64748b',
    loopCandidate: false,
  },
];

const LINE_BY_ID: ReadonlyMap<string, TransitLineSpec> = new Map(TRANSIT_LINES.map((l) => [l.id, l]));

function hhmmToMin(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

const H_RAIL: TransitHours = { first: '05:00', last: '00:20' };
const H_L1_SMZ: TransitHours = { first: '05:00', last: '00:15' };
const H_L3: TransitHours = { first: '05:20', last: '00:10' };
const H_L6: TransitHours = { first: '06:00', last: '23:30' };
const H_FERRY: TransitHours = { first: '07:00', last: '20:00' };
const H_AIRSHIP: TransitHours = { first: '08:00', last: '21:00' };

const EDGE_SOURCES = ['expansion-contract', 'sim-fares', 'sim-times', 'sim-hours'];

interface EdgeDefInput {
  id: string;
  lineId: string;
  transportKind: TransportKind;
  a: string;
  b: string;
  distanceKm: number;
  minutes: number;
  fareYen: number;
  hours: TransitHours;
  weatherExposed: boolean;
  berthStationId?: string;
  emergencyOnly?: boolean;
}

function makeCatalogedEdge(def: EdgeDefInput): PackTransitEdge {
  const lineSpec = LINE_BY_ID.get(def.lineId)!;
  const mode = transportKindToTransitMode(def.transportKind);
  const operator =
    def.transportKind === 'ferry'
      ? 'toto-ferry'
      : def.transportKind === 'airport_link'
        ? 'toto-airship'
        : 'toto-rail';
  return {
    id: def.id,
    a: def.a,
    b: def.b,
    line: lineSpec.name,
    lineId: def.lineId,
    mode,
    operator,
    transportKind: def.transportKind,
    distanceKm: def.distanceKm,
    minutes: def.minutes,
    fareYen: def.fareYen,
    hours: def.hours,
    serviceWindow: { firstMin: hhmmToMin(def.hours.first), lastMin: hhmmToMin(def.hours.last) },
    weatherExposed: def.weatherExposed,
    ...(def.berthStationId ? { berthStationId: def.berthStationId } : {}),
    ...(def.emergencyOnly ? { emergencyOnly: true } : {}),
    openness: 'cataloged',
    sources: [...EDGE_SOURCES],
  };
}

/** 核心三区按契约 §3.1 登记的规划折叠支站（均为 cataloged、exits +0，不新增 Place 节点）。 */
export const CORE_CATALOGED_SUB_STATIONS: readonly StationComplex[] = [
  {
    id: 'st:hiyorizaka-river',
    name: '浮光川水运站',
    area: 'hiyorizaka',
    placeId: 'hiyorizaka:fukogawa-riverbank',
    openness: 'cataloged',
    isSubStation: true,
    parentStationId: 'st:hiyorizaka',
    masterplanStationId: 'ST_HIY_RIV',
    stops: [{ id: 'st:hiyorizaka-river-l5', line: '浮光川水上巴士', operator: '晴空都水运', lineId: 'L5_fukogawa_ferry' }],
  },
  {
    id: 'st:hiyorizaka-shrine',
    name: '日和神社前站',
    area: 'hiyorizaka',
    placeId: 'hiyorizaka:shrine',
    openness: 'cataloged',
    isSubStation: true,
    parentStationId: 'st:hiyorizaka',
    masterplanStationId: 'ST_HIY_SHR',
    stops: [{ id: 'st:hiyorizaka-shrine-l2', line: '北环快线', operator: '晴空都铁道', lineId: 'L2_north_express' }],
  },
  {
    id: 'st:kumominato-shiomidai',
    name: '汐见台站',
    area: 'kumominato',
    placeId: 'kumominato:terrace-south',
    openness: 'cataloged',
    isSubStation: true,
    parentStationId: 'st:kumominato',
    masterplanStationId: 'ST_KMN_SHM',
    stops: [{ id: 'st:kumominato-shiomidai-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' }],
  },
];

const EXPANSION_SOURCE = {
  id: 'expansion-contract',
  kind: 'fictional' as const,
  title: '晴空都 12 片区扩展契约骨架（AD-6）',
  url: 'internal:qingkong-expansion-12wards',
  note: '仅登记片区、站点与规划交通边骨架，未放可停留地点节点。',
};

/** 04–12 九个规划片区标准内容包骨架（全部 openness: 'cataloged'，places: []）。 */
export const CATALOGED_WARD_PACKS: readonly CityContentPack[] = [
  // ── 04 东云新都心（shinonome / shinonome_cbd） ──
  {
    packId: 'pack:shinonome',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:shinonome', name: '东云新都心', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7313, lon: 139.7441 }, distanceRef: 'center_km=(3.0, 0.2)' },
    district: {
      id: 'dist:shinonome',
      areaId: 'shinonome',
      name: '东云新都心',
      ward: '东云新都心',
      wardId: 'ward:shinonome',
      masterplanWardId: 'shinonome_cbd',
      openness: 'cataloged',
      hubStationId: 'st:shinonome',
      weatherPoint: { lat: 35.7313, lon: 139.7441 },
      blurb: '东翼玻璃天际线与市政展望双塔所在的中心商务区，规划深层地铁与环城飞艇接驳。',
      climate: { tempOffsetC: 0.4, morningFogShare: 0.07, windProfile: 'coastal', coastalBreeze: true },
      mapCenterKm: { x: 3.0, y: 0.2 },
      stationCode: 'SN',
    },
    stations: [
      {
        id: 'st:shinonome',
        name: '东云新都心站',
        area: 'shinonome',
        placeId: 'shinonome:station',
        openness: 'cataloged',
        code: 'SN',
        masterplanStationId: 'ST_SHN_CBD',
        stops: [
          { id: 'st:shinonome-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
          { id: 'st:shinonome-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:shinonome-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
          { id: 'st:shinonome-a1', line: '环城飞艇航路', operator: '晴空都航运', lineId: 'A1_skyport_ring' },
        ],
      },
      {
        id: 'st:shinonome-north',
        name: '东云北站',
        area: 'shinonome',
        placeId: 'shinonome:station-north',
        openness: 'cataloged',
        isSubStation: true,
        parentStationId: 'st:shinonome',
        masterplanStationId: 'ST_SHN_NTH',
        stops: [
          { id: 'st:shinonome-north-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
        ],
      },
    ],
    transitEdges: [
      makeCatalogedEdge({ id: 'te:l4-ryokogai-shinonome', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:ryokogai', b: 'st:shinonome', distanceKm: 5.6, minutes: 11, fareYen: 200, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l4-hiyorizaka-shinonome', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:hiyorizaka', b: 'st:shinonome', distanceKm: 10.8, minutes: 20, fareYen: 260, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l4-kumominato-shinonome', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:kumominato', b: 'st:shinonome', distanceKm: 9.6, minutes: 16, fareYen: 240, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:a1-kumominato-shinonome', lineId: 'A1_skyport_ring', transportKind: 'airport_link', a: 'st:kumominato', b: 'st:shinonome', distanceKm: 9.6, minutes: 19, fareYen: 480, hours: H_AIRSHIP, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l4-shinonome-shirakawa', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:shinonome', b: 'st:shirakawa', distanceKm: 4.5, minutes: 9, fareYen: 200, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l1-shinonome-shirakawa', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:shinonome', b: 'st:shirakawa', distanceKm: 4.5, minutes: 11, fareYen: 200, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l1-hoshioka-shinonome', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:hoshioka', b: 'st:shinonome', distanceKm: 5.8, minutes: 14, fareYen: 200, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:a1-hoshioka-shinonome', lineId: 'A1_skyport_ring', transportKind: 'airport_link', a: 'st:hoshioka', b: 'st:shinonome', distanceKm: 5.8, minutes: 16, fareYen: 450, hours: H_AIRSHIP, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l3-shinonome-shirakawa', lineId: 'L3_bayfront_line', transportKind: 'rail', a: 'st:shinonome', b: 'st:shirakawa', distanceKm: 3.6, minutes: 10, fareYen: 200, hours: H_RAIL, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l1-shinonome-north-shinonome', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:shinonome-north', b: 'st:shinonome', distanceKm: 2.4, minutes: 6, fareYen: 160, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:shuttle-shinonome-north-cbd', lineId: 'S1_shinonome_shuttle', transportKind: 'bus', a: 'st:shinonome-north', b: 'st:shinonome', distanceKm: 2.4, minutes: 6, fareYen: 0, hours: H_RAIL, weatherExposed: false, emergencyOnly: true }),
    ],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:shinonome',
        stationId: 'st:shinonome',
        placeId: 'shinonome:station',
        title: '东云新都心站 · 光翼双塔',
        motif: '双塔连桥与晴空海风折翼',
        inkColor: '#2B7CE6',
        emblem: 'wings',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 05 墨染町（sumizomecho） ──
  {
    packId: 'pack:sumizomecho',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:sumizomecho', name: '墨染町', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7097, lon: 139.6799 }, distanceRef: 'center_km=(-2.8, -2.2)' },
    district: {
      id: 'dist:sumizomecho',
      areaId: 'sumizomecho',
      name: '墨染町',
      ward: '墨染町',
      wardId: 'ward:sumizomecho',
      masterplanWardId: 'sumizomecho',
      openness: 'cataloged',
      hubStationId: 'st:sumizomecho',
      weatherPoint: { lat: 35.7097, lon: 139.6799 },
      blurb: '古运河两岸的传统工艺下町与北岸古书肆街，兼具染坊、漆艺、古籍书肆与晴空大剧院。',
      climate: { tempOffsetC: -0.1, morningFogShare: 0.09, windProfile: 'canal', coastalBreeze: true },
      mapCenterKm: { x: -2.8, y: -2.2 },
      stationCode: 'SM',
    },
    stations: [
      {
        id: 'st:sumizomecho',
        name: '墨染町本町站',
        area: 'sumizomecho',
        placeId: 'sumizomecho:station',
        openness: 'cataloged',
        code: 'SM',
        masterplanStationId: 'ST_SMZ_OLD',
        stops: [
          { id: 'st:sumizomecho-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:sumizomecho-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
        ],
      },
      {
        id: 'st:sumizomecho-canal',
        name: '墨染运河码头站',
        area: 'sumizomecho',
        placeId: 'sumizomecho:canal-pier',
        openness: 'cataloged',
        isSubStation: true,
        parentStationId: 'st:sumizomecho',
        masterplanStationId: 'ST_SMZ_CNL',
        stops: [
          { id: 'st:sumizomecho-canal-l5', line: '浮光川水上巴士', operator: '晴空都水运', lineId: 'L5_fukogawa_ferry' },
        ],
      },
    ],
    transitEdges: [
      makeCatalogedEdge({ id: 'te:l1-kumominato-sumizomecho', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:kumominato', b: 'st:sumizomecho', distanceKm: 4.8, minutes: 11, fareYen: 200, hours: H_L1_SMZ, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l5-ryokogai-sumizomecho', lineId: 'L5_fukogawa_ferry', transportKind: 'ferry', a: 'st:ryokogai', b: 'st:sumizomecho', distanceKm: 5.2, minutes: 18, fareYen: 220, hours: H_FERRY, weatherExposed: true, berthStationId: 'st:sumizomecho-canal' }),
      makeCatalogedEdge({ id: 'te:l5-kumominato-sumizomecho', lineId: 'L5_fukogawa_ferry', transportKind: 'ferry', a: 'st:kumominato', b: 'st:sumizomecho', distanceKm: 3.4, minutes: 13, fareYen: 180, hours: H_FERRY, weatherExposed: true, berthStationId: 'st:sumizomecho-canal' }),
      makeCatalogedEdge({ id: 'te:l3-aoiumi-sumizomecho', lineId: 'L3_bayfront_line', transportKind: 'rail', a: 'st:aoiumi', b: 'st:sumizomecho', distanceKm: 3.0, minutes: 7, fareYen: 160, hours: H_L3, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l5-aoiumi-sumizomecho', lineId: 'L5_fukogawa_ferry', transportKind: 'ferry', a: 'st:aoiumi', b: 'st:sumizomecho', distanceKm: 3.2, minutes: 12, fareYen: 220, hours: H_FERRY, weatherExposed: true, berthStationId: 'st:aoiumi-port' }),
      makeCatalogedEdge({ id: 'te:l1-kagurazaka-sumizomecho', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:kagurazaka', b: 'st:sumizomecho', distanceKm: 3.0, minutes: 7, fareYen: 160, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l3-kagurazaka-sumizomecho', lineId: 'L3_bayfront_line', transportKind: 'rail', a: 'st:kagurazaka', b: 'st:sumizomecho', distanceKm: 3.0, minutes: 8, fareYen: 160, hours: H_L3, weatherExposed: true }),
    ],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:sumizomecho',
        stationId: 'st:sumizomecho',
        placeId: 'sumizomecho:station',
        title: '墨染町站 · 运河古籍',
        motif: '三拱石桥、蓝染旗帘与线装旧书',
        inkColor: '#1E3A5F',
        emblem: 'books',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 06 萤泽（hotaruzawa） ──
  {
    packId: 'pack:hotaruzawa',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:hotaruzawa', name: '萤泽', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7655, lon: 139.6733 }, distanceRef: 'center_km=(-3.4, 4.0)' },
    district: {
      id: 'dist:hotaruzawa',
      areaId: 'hotaruzawa',
      name: '萤泽',
      ward: '萤泽',
      wardId: 'ward:hotaruzawa',
      masterplanWardId: 'hotaruzawa',
      openness: 'cataloged',
      hubStationId: 'st:hotaruzawa',
      weatherPoint: { lat: 35.7655, lon: 139.6733 },
      blurb: '西北古杉生态涵养区与千层山林温泉梯田，深层地热供能并保留一级暗夜观星步道。',
      climate: { tempOffsetC: -2.2, morningFogShare: 0.18, windProfile: 'hill', darkSkyZone: true },
      mapCenterKm: { x: -3.4, y: 4.0 },
      stationCode: 'HZ',
    },
    stations: [
      {
        id: 'st:hotaruzawa',
        name: '萤泽生态公园站',
        area: 'hotaruzawa',
        placeId: 'hotaruzawa:station',
        openness: 'cataloged',
        code: 'HZ',
        masterplanStationId: 'ST_HTR_ECO',
        stops: [
          { id: 'st:hotaruzawa-l2', line: '北环快线', operator: '晴空都铁道', lineId: 'L2_north_express' },
          { id: 'st:hotaruzawa-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:hotaruzawa-a1', line: '环城飞艇航路', operator: '晴空都航运', lineId: 'A1_skyport_ring' },
        ],
      },
      {
        id: 'st:hotaruzawa-gate',
        name: '萤泽南门溪谷站',
        area: 'hotaruzawa',
        placeId: 'hotaruzawa:valley-gate',
        openness: 'cataloged',
        isSubStation: true,
        parentStationId: 'st:hotaruzawa',
        masterplanStationId: 'ST_HTR_GTW',
        stops: [
          { id: 'st:hotaruzawa-gate-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
        ],
      },
    ],
    transitEdges: [
      makeCatalogedEdge({ id: 'te:l2-hiyorizaka-hotaruzawa', lineId: 'L2_north_express', transportKind: 'rail', a: 'st:hiyorizaka', b: 'st:hotaruzawa', distanceKm: 3.8, minutes: 8, fareYen: 180, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l4-hiyorizaka-hotaruzawa', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:hiyorizaka', b: 'st:hotaruzawa', distanceKm: 4.0, minutes: 11, fareYen: 200, hours: H_RAIL, weatherExposed: false, berthStationId: 'st:hotaruzawa-gate' }),
      makeCatalogedEdge({ id: 'te:a1-hiyorizaka-hotaruzawa', lineId: 'A1_skyport_ring', transportKind: 'airport_link', a: 'st:hiyorizaka', b: 'st:hotaruzawa', distanceKm: 3.5, minutes: 14, fareYen: 420, hours: H_AIRSHIP, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l1-hotaruzawa-kagurazaka', lineId: 'L1_seikan_loop', transportKind: 'rail', a: 'st:hotaruzawa', b: 'st:kagurazaka', distanceKm: 5.0, minutes: 11, fareYen: 200, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:a1-hotaruzawa-kagurazaka', lineId: 'A1_skyport_ring', transportKind: 'airport_link', a: 'st:hotaruzawa', b: 'st:kagurazaka', distanceKm: 3.8, minutes: 15, fareYen: 420, hours: H_AIRSHIP, weatherExposed: true }),
    ],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:hotaruzawa',
        stationId: 'st:hotaruzawa',
        placeId: 'hotaruzawa:station',
        title: '萤泽站 · 山林萤火',
        motif: '古杉溪谷、梯田温泉与夏夜流萤',
        inkColor: '#2E6E52',
        emblem: 'firefly',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 07 碧海湾岸（aoiumi / aoiumi_bayfront） ──
  {
    packId: 'pack:aoiumi',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:aoiumi', name: '碧海湾岸', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.6881, lon: 139.6932 }, distanceRef: 'center_km=(-1.6, -4.6)' },
    district: {
      id: 'dist:aoiumi',
      areaId: 'aoiumi',
      name: '碧海湾岸',
      ward: '碧海湾岸',
      wardId: 'ward:aoiumi',
      masterplanWardId: 'aoiumi_bayfront',
      openness: 'cataloged',
      hubStationId: 'st:aoiumi',
      weatherPoint: { lat: 35.6881, lon: 139.6932 },
      blurb: '南部亲水会展湾岸与海滨摩天轮「晴空之轮」所在港区，临海潮汤与白沙海滩沿湾铺开。',
      climate: { tempOffsetC: -0.3, morningFogShare: 0.07, windProfile: 'coastal', coastalBreeze: true },
      mapCenterKm: { x: -1.6, y: -4.6 },
      stationCode: 'AO',
    },
    stations: [
      {
        id: 'st:aoiumi',
        name: '碧海湾岸站',
        area: 'aoiumi',
        placeId: 'aoiumi:station',
        openness: 'cataloged',
        code: 'AO',
        masterplanStationId: 'ST_AOI_BAY',
        stops: [
          { id: 'st:aoiumi-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
          { id: 'st:aoiumi-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
          { id: 'st:aoiumi-l6', line: '晴空新干线', operator: '晴空都铁道', lineId: 'L6_qingkong_express' },
          { id: 'st:aoiumi-a2', line: '跨湾星海飞艇', operator: '晴空都航运', lineId: 'A2_bay_airship' },
        ],
      },
      {
        id: 'st:aoiumi-port',
        name: '碧海水上总站',
        area: 'aoiumi',
        placeId: 'aoiumi:ferry-terminal',
        openness: 'cataloged',
        isSubStation: true,
        parentStationId: 'st:aoiumi',
        masterplanStationId: 'ST_AOI_PRT',
        stops: [
          { id: 'st:aoiumi-port-l5', line: '浮光川水上巴士', operator: '晴空都水运', lineId: 'L5_fukogawa_ferry' },
        ],
      },
    ],
    transitEdges: [
      makeCatalogedEdge({ id: 'te:l4-aoiumi-kumominato', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:aoiumi', b: 'st:kumominato', distanceKm: 2.9, minutes: 6, fareYen: 160, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l6-aoiumi-ryokogai', lineId: 'L6_qingkong_express', transportKind: 'rail', a: 'st:aoiumi', b: 'st:ryokogai', distanceKm: 5.5, minutes: 7, fareYen: 320, hours: H_L6, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l6-aoiumi-kumominato', lineId: 'L6_qingkong_express', transportKind: 'rail', a: 'st:aoiumi', b: 'st:kumominato', distanceKm: 2.9, minutes: 5, fareYen: 260, hours: H_L6, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:a2-aoiumi-kumominato', lineId: 'A2_bay_airship', transportKind: 'airport_link', a: 'st:aoiumi', b: 'st:kumominato', distanceKm: 2.7, minutes: 11, fareYen: 420, hours: H_AIRSHIP, weatherExposed: true }),
    ],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:aoiumi',
        stationId: 'st:aoiumi',
        placeId: 'aoiumi:station',
        title: '碧海湾岸站 · 晴空之轮',
        motif: '海湾摩天轮、贝壳穹馆与白帆波纹',
        inkColor: '#1A86E8',
        emblem: 'ferris',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 08 月见花园岛（tsukimi / tsukimi_island） ──
  {
    packId: 'pack:tsukimi',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:tsukimi', name: '月见花园岛', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.6845, lon: 139.7286 }, distanceRef: 'center_km=(1.6, -5.0)' },
    district: {
      id: 'dist:tsukimi',
      areaId: 'tsukimi',
      name: '月见花园岛',
      ward: '月见花园岛',
      wardId: 'ward:tsukimi',
      masterplanWardId: 'tsukimi_island',
      openness: 'cataloged',
      hubStationId: 'st:tsukimi',
      weatherPoint: { lat: 35.6845, lon: 139.7286 },
      blurb: '南部离岸海上花园岛与一级暗夜观星极，白金螺旋灯塔、潮汐湿地木栈道与星空剧场面向海湾。',
      climate: { tempOffsetC: -0.6, morningFogShare: 0.08, windProfile: 'coastal', coastalBreeze: true, darkSkyZone: true },
      mapCenterKm: { x: 1.6, y: -5.0 },
      stationCode: 'TM',
    },
    stations: [
      {
        id: 'st:tsukimi',
        name: '月见花园岛站',
        area: 'tsukimi',
        placeId: 'tsukimi:station',
        openness: 'cataloged',
        code: 'TM',
        masterplanStationId: 'ST_TSK_ISL',
        stops: [
          { id: 'st:tsukimi-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
          { id: 'st:tsukimi-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
          { id: 'st:tsukimi-a2', line: '跨湾星海飞艇', operator: '晴空都航运', lineId: 'A2_bay_airship' },
        ],
      },
      {
        id: 'st:tsukimi-beach',
        name: '月见东滩站',
        area: 'tsukimi',
        placeId: 'tsukimi:tidal-boardwalk',
        openness: 'cataloged',
        isSubStation: true,
        parentStationId: 'st:tsukimi',
        masterplanStationId: 'ST_TSK_BCH',
        stops: [
          { id: 'st:tsukimi-beach-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
        ],
      },
    ],
    transitEdges: [
      makeCatalogedEdge({ id: 'te:l4-aoiumi-tsukimi', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:aoiumi', b: 'st:tsukimi', distanceKm: 3.6, minutes: 6, fareYen: 180, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l3-aoiumi-tsukimi', lineId: 'L3_bayfront_line', transportKind: 'rail', a: 'st:aoiumi', b: 'st:tsukimi', distanceKm: 3.6, minutes: 7, fareYen: 180, hours: H_L3, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l5-aoiumi-tsukimi', lineId: 'L5_fukogawa_ferry', transportKind: 'ferry', a: 'st:aoiumi', b: 'st:tsukimi', distanceKm: 3.4, minutes: 11, fareYen: 200, hours: H_FERRY, weatherExposed: true, berthStationId: 'st:aoiumi-port' }),
      makeCatalogedEdge({ id: 'te:a2-aoiumi-tsukimi', lineId: 'A2_bay_airship', transportKind: 'airport_link', a: 'st:aoiumi', b: 'st:tsukimi', distanceKm: 3.4, minutes: 11, fareYen: 420, hours: H_AIRSHIP, weatherExposed: true }),
      makeCatalogedEdge({ id: 'te:l4-tenku-tsukimi', lineId: 'L4_shisei_metro', transportKind: 'subway', a: 'st:tenku', b: 'st:tsukimi', distanceKm: 3.3, minutes: 6, fareYen: 180, hours: H_RAIL, weatherExposed: false }),
      makeCatalogedEdge({ id: 'te:l3-tenku-tsukimi', lineId: 'L3_bayfront_line', transportKind: 'rail', a: 'st:tenku', b: 'st:tsukimi', distanceKm: 3.3, minutes: 7, fareYen: 180, hours: H_L3, weatherExposed: true, berthStationId: 'st:tsukimi-beach' }),
      makeCatalogedEdge({ id: 'te:a2-tenku-tsukimi', lineId: 'A2_bay_airship', transportKind: 'airport_link', a: 'st:tenku', b: 'st:tsukimi', distanceKm: 3.3, minutes: 11, fareYen: 420, hours: H_AIRSHIP, weatherExposed: true }),
    ],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:tsukimi',
        stationId: 'st:tsukimi',
        placeId: 'tsukimi:station',
        title: '月见花园岛站 · 白金灯塔',
        motif: '白金螺旋观星灯塔、潮汐栈道与海月',
        inkColor: '#8A6518',
        emblem: 'lighthouse',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 09 星冈（hoshioka / hoshioka_campus，远期预留，暂不设站章） ──
  {
    packId: 'pack:hoshioka',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:hoshioka', name: '星冈', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7637, lon: 139.7353 }, distanceRef: 'approx center_km=(2.2, 3.8)' },
    district: {
      id: 'dist:hoshioka',
      areaId: 'hoshioka',
      name: '星冈',
      ward: '星冈',
      wardId: 'ward:hoshioka',
      masterplanWardId: 'hoshioka_campus',
      openness: 'cataloged',
      hubStationId: 'st:hoshioka',
      weatherPoint: { lat: 35.7637, lon: 139.7353 },
      blurb: '东北高地学园都市与银穹天文台规划区，聚集大学林荫道、总图书馆与研学工坊。',
      climate: { tempOffsetC: -0.4, morningFogShare: 0.08, windProfile: 'hill', darkSkyZone: true },
      mapCenterKm: { x: 2.2, y: 3.8, approx: true },
      stationCode: 'HO',
    },
    stations: [
      {
        id: 'st:hoshioka',
        name: '星冈学园站',
        area: 'hoshioka',
        placeId: 'hoshioka:station',
        openness: 'cataloged',
        code: 'HO',
        masterplanStationId: 'ST_HSK_CAM',
        stops: [
          { id: 'st:hoshioka-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:hoshioka-a1', line: '环城飞艇航路', operator: '晴空都航运', lineId: 'A1_skyport_ring' },
        ],
      },
    ],
    transitEdges: [],
    neighborhoods: [],
    places: [],
    sources: [EXPANSION_SOURCE],
  },

  // ── 10 镜花（kagurazaka / kagurazaka_media，按裁定②承接 'stage' 站章） ──
  {
    packId: 'pack:kagurazaka',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:kagurazaka', name: '镜花', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7367, lon: 139.6755 }, distanceRef: 'approx center_km=(-3.2, 0.8)' },
    district: {
      id: 'dist:kagurazaka',
      areaId: 'kagurazaka',
      name: '镜花',
      ward: '镜花',
      wardId: 'ward:kagurazaka',
      masterplanWardId: 'kagurazaka_media',
      openness: 'cataloged',
      hubStationId: 'st:kagurazaka',
      weatherPoint: { lat: 35.7367, lon: 139.6755 },
      blurb: '西翼创意文化与不夜艺文街区，规划小剧场「幕间座」、深夜喫茶与独立影院窄巷。',
      climate: { tempOffsetC: 0.1, morningFogShare: 0.07, windProfile: 'inland' },
      mapCenterKm: { x: -3.2, y: 0.8, approx: true },
      stationCode: 'KG',
    },
    stations: [
      {
        id: 'st:kagurazaka',
        name: '镜花艺文站',
        area: 'kagurazaka',
        placeId: 'kagurazaka:station',
        openness: 'cataloged',
        code: 'KG',
        masterplanStationId: 'ST_KGR_ART',
        stops: [
          { id: 'st:kagurazaka-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:kagurazaka-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
          { id: 'st:kagurazaka-a1', line: '环城飞艇航路', operator: '晴空都航运', lineId: 'A1_skyport_ring' },
        ],
      },
    ],
    transitEdges: [],
    neighborhoods: [],
    places: [],
    stamps: [
      {
        stampId: 'stamp:kagurazaka',
        stationId: 'st:kagurazaka',
        placeId: 'kagurazaka:station',
        title: '镜花站 · 幕间舞台',
        motif: '窄巷小剧场帷幕与舞台聚光灯',
        inkColor: '#7c3aed',
        emblem: 'stage',
      },
    ],
    sources: [EXPANSION_SOURCE],
  },

  // ── 11 白川（shirakawa / shirakawa_civic，远期预留，暂不设站章） ──
  {
    packId: 'pack:shirakawa',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:shirakawa', name: '白川', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.7079, lon: 139.7485 }, distanceRef: 'approx center_km=(3.4, -2.4)' },
    district: {
      id: 'dist:shirakawa',
      areaId: 'shirakawa',
      name: '白川',
      ward: '白川',
      wardId: 'ward:shirakawa',
      masterplanWardId: 'shirakawa_civic',
      openness: 'cataloged',
      hubStationId: 'st:shirakawa',
      weatherPoint: { lat: 35.7079, lon: 139.7485 },
      blurb: '东翼医疗民生与光农供给规划区，布局中央医学中心、垂直光农塔与地下防洪枢。',
      climate: { tempOffsetC: 0.0, morningFogShare: 0.08, windProfile: 'inland' },
      mapCenterKm: { x: 3.4, y: -2.4, approx: true },
      stationCode: 'SR',
    },
    stations: [
      {
        id: 'st:shirakawa',
        name: '白川民生站',
        area: 'shirakawa',
        placeId: 'shirakawa:station',
        openness: 'cataloged',
        code: 'SR',
        masterplanStationId: 'ST_SRK_MED',
        stops: [
          { id: 'st:shirakawa-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
          { id: 'st:shirakawa-l1', line: '晴环线', operator: '晴空都铁道', lineId: 'L1_seikan_loop' },
          { id: 'st:shirakawa-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
        ],
      },
    ],
    transitEdges: [],
    neighborhoods: [],
    places: [],
    sources: [EXPANSION_SOURCE],
  },

  // ── 12 天穹（tenku / tenku_skyhub，远期预留，暂不设站章） ──
  {
    packId: 'pack:tenku',
    version: '0.1.0-cataloged',
    specVersion: 1,
    ward: { id: 'ward:tenku', name: '天穹', source: 'expansion-contract' },
    prototype: { weatherPoint: { lat: 35.6881, lon: 139.7552 }, distanceRef: 'approx center_km=(4.0, -4.6)' },
    district: {
      id: 'dist:tenku',
      areaId: 'tenku',
      name: '天穹',
      ward: '天穹',
      wardId: 'ward:tenku',
      masterplanWardId: 'tenku_skyhub',
      openness: 'cataloged',
      hubStationId: 'st:tenku',
      weatherPoint: { lat: 35.6881, lon: 139.7552 },
      blurb: '东南临海航空能源枢纽规划区，承接飞艇船坞、清洁能源微网与跨湾门户。',
      climate: { tempOffsetC: -0.3, morningFogShare: 0.07, windProfile: 'coastal', coastalBreeze: true },
      mapCenterKm: { x: 4.0, y: -4.6, approx: true },
      stationCode: 'TK',
    },
    stations: [
      {
        id: 'st:tenku',
        name: '天穹航空枢纽站',
        area: 'tenku',
        placeId: 'tenku:station',
        openness: 'cataloged',
        code: 'TK',
        masterplanStationId: 'ST_TNK_AIR',
        stops: [
          { id: 'st:tenku-l4', line: '紫星深层地铁', operator: '晴空都铁道', lineId: 'L4_shisei_metro' },
          { id: 'st:tenku-l3', line: '碧海湾岸线', operator: '晴空都铁道', lineId: 'L3_bayfront_line' },
          { id: 'st:tenku-a2', line: '跨湾星海飞艇', operator: '晴空都航运', lineId: 'A2_bay_airship' },
        ],
      },
    ],
    transitEdges: [],
    neighborhoods: [],
    places: [],
    sources: [EXPANSION_SOURCE],
  },
];
