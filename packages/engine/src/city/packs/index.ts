/**
 * 标准街区内容包注册表与插件校验器（CONTENT-PACK-SPEC.md §4）。
 */
import type { CityContentPack } from './types.js';
import { CATALOGED_WARD_PACKS, CORE_CATALOGED_SUB_STATIONS, TRANSIT_LINES, type TransitLineSpec } from './cataloged-wards.js';
import {
  WAVE3_STAGE_A_ALLOWED_CAPABILITIES,
  WAVE3_STAGE_A_AREA_IDS,
  WAVE3_STAGE_A_EDGE_IDS,
  WAVE3_STAGE_A_NEIGHBORHOODS,
  WAVE3_STAGE_A_OVERLAYS,
  WAVE3_STAGE_A_PLACES,
  WAVE3_STAGE_A_PLACE_IDS,
  WAVE3_STAGE_A_STAMP_IDS,
  WAVE3_STAGE_A_STATION_IDS,
  wave3StageAEvacuationPlace,
  type Wave3StageADistrictOverlay,
} from './wave3-stage-a.js';

export * from './types.js';
export * from './wave3-stage-b.js';
export {
  CATALOGED_WARD_PACKS,
  CORE_CATALOGED_SUB_STATIONS,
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
  wave3StageAEvacuationPlace,
  type TransitLineSpec,
  type Wave3StageADistrictOverlay,
};

/** 当前已开放（transitable / livable）挂载的标准街区内容包列表（Wave 2 新增 9 片区处于 cataloged 骨架态，见 CATALOGED_WARD_PACKS）。 */
export const MOUNTED_CONTENT_PACKS: readonly CityContentPack[] = [];

/** 全城已登记的扩展内容包（含已开放包与 cataloged 骨架包，统一受 validateContentPack 与目录自检约束）。 */
export const ALL_CONTENT_PACKS: readonly CityContentPack[] = [...MOUNTED_CONTENT_PACKS, ...CATALOGED_WARD_PACKS];

export const PACK_ID_RE = /^pack:[a-z0-9-]+$/;
export const WARD_ID_RE = /^ward:[a-z0-9-]+$/;
export const DIST_ID_RE = /^dist:[a-z0-9-]+$/;
export const STATION_ID_RE = /^st:[a-z0-9-]+$/;
export const EDGE_ID_RE = /^te:[a-z0-9-]+$/;

/** 校验单个标准街区内容包的架空地理 ID、原型隔离字段与模拟数值规范。 */
export function validateContentPack(pack: CityContentPack): string[] {
  const problems: string[] = [];
  if (pack.specVersion !== 1) problems.push(`内容包 ${pack.packId} specVersion 必须为 1`);
  if (!PACK_ID_RE.test(pack.packId)) problems.push(`内容包 ID 格式不合法：${pack.packId}`);
  if (pack.ward !== undefined) {
    if (!WARD_ID_RE.test(pack.ward.id)) problems.push(`内容包 ${pack.packId} 架空区 ID 不符合 ^ward:[a-z0-9-]+$：${pack.ward.id}`);
    if (pack.district.wardId !== undefined && pack.district.wardId !== pack.ward.id) {
      problems.push(`内容包 ${pack.packId} 的 district.wardId 与 ward.id 不一致`);
    }
  }
  if (pack.district.wardId !== undefined && !WARD_ID_RE.test(pack.district.wardId)) {
    problems.push(`内容包 ${pack.packId} 的 district.wardId 不符合 ^ward:[a-z0-9-]+$：${pack.district.wardId}`);
  }
  if (
    !pack.prototype ||
    !Number.isFinite(pack.prototype.weatherPoint?.lat) ||
    !Number.isFinite(pack.prototype.weatherPoint?.lon)
  ) {
    problems.push(`内容包 ${pack.packId} 缺少有效的内部 prototype.weatherPoint 坐标`);
  }
  if (!DIST_ID_RE.test(pack.district.id)) problems.push(`内容包 ${pack.packId} 街区 ID 不符合 ^dist:[a-z0-9-]+$：${pack.district.id}`);
  if (pack.district.openness === 'cataloged' && pack.places.length > 0) {
    problems.push(`规划中内容包 ${pack.packId}（openness=cataloged）不得包含可停留的地点节点`);
  }
  for (const s of pack.stations) {
    if (!STATION_ID_RE.test(s.id)) problems.push(`内容包 ${pack.packId} 车站 ID 格式不合法：${s.id}`);
    for (const stop of s.stops) {
      if (!STATION_ID_RE.test(stop.id)) {
        problems.push(`内容包 ${pack.packId} 站台 ID 违反单冒号规范 ^st:[a-z0-9-]+$：${stop.id}`);
      }
    }
  }
  for (const e of pack.transitEdges) {
    if (!EDGE_ID_RE.test(e.id)) problems.push(`内容包 ${pack.packId} 交通边 ID 格式不合法：${e.id}`);
    if (!e.operator) problems.push(`内容包 ${pack.packId} 交通边 ${e.id} 缺少 operator`);
    if (e.distanceKm !== undefined && (!Number.isFinite(e.distanceKm) || e.distanceKm <= 0)) {
      problems.push(`内容包 ${pack.packId} 交通边 ${e.id} 的营业里程 distanceKm 无效`);
    }
  }
  for (const p of pack.places) {
    if (p.fictional && p.source !== 'fictional') {
      problems.push(`内容包 ${pack.packId} 虚构场所 ${p.id} 的 source 必须为 "fictional"`);
    }
    if (!p.fictional && p.source === 'fictional') {
      problems.push(`内容包 ${pack.packId} 非虚构场所 ${p.id} 不能使用 source="fictional"`);
    }
    if (!p.fictional && p.goods.length > 0) {
      problems.push(`内容包 ${pack.packId} 公共空间场所 ${p.id} 不得直接挂虚构商业商品`);
    }
  }
  const npcIds = new Set<string>();
  for (const npc of pack.npcs ?? []) {
    if (!/^npc:[a-z0-9-]+$/.test(npc.id) || npcIds.has(npc.id)) problems.push(`内容包 ${pack.packId} NPC 编号非法或重复：${npc.id}`);
    npcIds.add(npc.id);
    if (new Set(Object.values(npc.lines).flat()).size < 40) problems.push(`NPC ${npc.id} 固定台词少于 40 句`);
  }
  return problems;
}
