/**
 * 车站印章帐（駅スタンプ帳）：
 *  - 每个开放车站大厅配置一枚确定性唯一站章（catalog.ts 的 STATION_STAMPS）；
 *  - 居民站在车站大厅时执行 stamp_station 记入个人站章帐（resident_stamps 表），
 *    同站重复盖章幂等（保留首次盖章时间、不报错、绝不重复占随身背包或储物柜物品上限）；
 *  - selfView 仅附带精炼已集章数摘要（collected / total / here_stamped），
 *    完整印章帐明细通过 world_query(what="stamps") 或 GET /city/api/stamps 按需查询。
 */
import { activeCalendarInstancesAt, calendarPlaceFilter } from './calendar.js';
import { CALENDAR_CATALOG, type CalendarLimitedStampEffect } from './calendar-catalog.js';
import {
  CITY_CATALOG_VERSION,
  FARE_RULE_VERSION,
  MOUNTED_CONTENT_PACKS,
  area,
  collectibleStamps,
  place,
  publicPlaces,
  station,
  stationStampAtPlace,
  visibleStations,
  type StationStampSpec,
} from './catalog.js';
import { cityPrecondition } from './errors.js';
import type { CityResident, CityService } from './service.js';
import { useBuffHint } from './buffs.js';

export interface StampSummary {
  collected: number;
  total: number;
  here_stamped?: boolean;
  limited_title?: string;
}

export interface StampBookEntry {
  stamp_id: string;
  station_id: string;
  station_name: string;
  place_id: string;
  area: string;
  area_name: string;
  title: string;
  motif: string;
  ink_color: string;
  emblem: StationStampSpec['emblem'];
  limited?: boolean;
  collected: boolean;
  stamped_at_ms: number | null;
}

export interface StampBookView {
  collected: number;
  total: number;
  stamps: StampBookEntry[];
}

/** 启动恢复时记录当前生效的目录版本摘要（CONTENT-PACK-SPEC §4.2.3）。 */
export function recordCatalogActivation(c: CityService, at: number): void {
  const scope = c.catalogScope();
  const openStations = visibleStations({ includeWave3StageA: scope.includeWave3StageA });
  const activeStamps = collectibleStamps(scope);
  const summary = {
    packs: MOUNTED_CONTENT_PACKS.map((p) => ({ pack_id: p.packId, version: p.version, district_id: p.district.id })),
    stations: openStations.length,
    places: publicPlaces(c.publicPlaceFilter()).length,
    stamps: activeStamps.length,
  };
  c.db.run(
    `INSERT INTO catalog_versions(catalog_version, fare_rule_version, summary_json, activated_at)
     VALUES (?,?,?,?)
     ON CONFLICT(catalog_version) DO NOTHING`,
    CITY_CATALOG_VERSION,
    FARE_RULE_VERSION,
    JSON.stringify(summary),
    at,
  );
}

// resident_stamps is keyed by (resident, station). Reserve a separate key for each
// limited design, but expose the real station in the book, map and receipts.
type Desk = StationStampSpec & { limited?: boolean };
const deskKey = (s: Desk) => s.limited ? `limited:${s.stampId}` : s.stationId;

function limitedDesk(placeId: string, effect?: CalendarLimitedStampEffect): Desk | undefined {
  if (!effect) return undefined;
  const stationId = place(placeId)?.station;
  if (stationId) return { ...effect, placeId, stationId, limited: true };
}

export function limitedStampAt(c: CityService, r: CityResident, placeId: string, at: number): Desk | undefined {
  const event = activeCalendarInstancesAt(c, at, r).find(s => s.placeId === placeId && s.effects.limitedStamp);
  return limitedDesk(placeId, event?.effects.limitedStamp);
}

function stampInventory(c: CityService, residentId: string) {
  const resident = c.mustResident(residentId);
  const byDesk = new Map(c.db.all<{ station_id: string; stamped_at: number }>(
    'SELECT station_id, stamped_at FROM resident_stamps WHERE resident_id = ?', residentId,
  ).map(row => [row.station_id, row.stamped_at]));
  const permanent: readonly Desk[] = collectibleStamps(c.catalogScope(resident));
  const specials = new Map<string, Desk>();
  const visible = calendarPlaceFilter(c, resident);
  // Keep earned designs when the event ends or the calendar switch is turned off.
  for (const def of CALENDAR_CATALOG) {
    const desk = limitedDesk(def.placeId, def.effects.limitedStamp);
    if (desk && byDesk.has(deskKey(desk)) && visible(def.placeId)) specials.set(desk.stampId, desk);
  }
  const open = new Map<string, Desk>();
  for (const event of activeCalendarInstancesAt(c, c.now(), resident)) {
    const desk = limitedDesk(event.placeId, event.effects.limitedStamp);
    if (!desk) continue;
    specials.set(desk.stampId, desk);
    open.set(desk.placeId, desk);
  }
  return { byDesk, desks: [...permanent, ...specials.values()], open };
}

export function stampSummary(c: CityService, residentId: string, currentPlaceId: string | null): StampSummary {
  const { byDesk, desks, open } = stampInventory(c, residentId);
  const here = currentPlaceId && (open.get(currentPlaceId) ?? desks.find(s => !s.limited && s.placeId === currentPlaceId));
  return {
    collected: desks.filter(s => byDesk.has(deskKey(s))).length,
    total: desks.length,
    ...(here ? { here_stamped: byDesk.has(deskKey(here)) } : {}),
    ...(here && here.limited ? { limited_title: here.title } : {}),
  };
}

export function stampBookView(c: CityService, residentId: string): StampBookView {
  const { byDesk, desks } = stampInventory(c, residentId);
  const stamps: StampBookEntry[] = desks.map((spec) => {
    const st = station(spec.stationId);
    const a = st ? area(st.area) : undefined;
    const stampedAt = byDesk.get(deskKey(spec)) ?? null;
    return {
      stamp_id: spec.stampId,
      station_id: spec.stationId,
      station_name: st?.name ?? spec.stationId,
      place_id: spec.placeId,
      area: st?.area ?? '',
      area_name: a?.name ?? st?.area ?? '',
      title: spec.title,
      motif: spec.motif,
      ink_color: spec.inkColor,
      emblem: spec.emblem,
      ...(spec.limited ? { limited: true } : {}),
      collected: stampedAt !== null,
      stamped_at_ms: stampedAt,
    };
  });
  return {
    collected: stamps.filter((s) => s.collected).length,
    total: stamps.length,
    stamps,
  };
}

/** 在当前车站大厅加盖纪念章（同站重复调用幂等，不重复入库、不占背包）。必须在事务内调用。 */
export function stampAtStation(
  c: CityService,
  r: CityResident,
  placeId: string,
  at: number,
  visitId: string | null,
): Record<string, unknown> {
  const spec: Desk | undefined = limitedStampAt(c, r, placeId, at) ?? stationStampAtPlace(placeId, c.catalogScope(r));
  if (!spec) {
    throw cityPrecondition('这里没有车站印章台，请先前往开放车站的大厅。', 'not_at_stamp_desk');
  }
  const st = station(spec.stationId);
  const existing = c.db.get<{ stamped_at: number }>(
    'SELECT stamped_at FROM resident_stamps WHERE resident_id = ? AND station_id = ?',
    r.resident_id,
    deskKey(spec),
  );
  if (existing && spec.limited) {
    throw cityPrecondition('你已经盖过这枚限定站章了。', 'limited_stamp_collected');
  }
  let newlyStamped = false;
  let stampedAt = existing ? Number(existing.stamped_at) : at;
  if (!existing) {
    c.db.run(
      'INSERT INTO resident_stamps(resident_id, station_id, stamp_id, place_id, stamped_at, visit_id) VALUES (?,?,?,?,?,?)',
      r.resident_id,
      deskKey(spec),
      spec.stampId,
      placeId,
      at,
      visitId,
    );
    newlyStamped = true;
    stampedAt = at;
    c.emitTo(
      [r.resident_id],
      'station_stamped',
      {
        stamp_id: spec.stampId,
        station_id: spec.stationId,
        station_name: st?.name ?? spec.stationId,
        title: spec.title,
      },
      at,
    );
  }
  const hint = newlyStamped ? useBuffHint(c, r.resident_id, at) : undefined;
  const summary = stampSummary(c, r.resident_id, placeId);
  return {
    status: 'completed',
    newly_stamped: newlyStamped,
    ...(hint ? { buff_hint: hint } : {}),
    stamp: {
      stamp_id: spec.stampId,
      station_id: spec.stationId,
      station_name: st?.name ?? spec.stationId,
      place_id: spec.placeId,
      title: spec.title,
      motif: spec.motif,
      ink_color: spec.inkColor,
      emblem: spec.emblem,
      stamped_at_ms: stampedAt,
    },
    stamp_book: summary,
  };
}
