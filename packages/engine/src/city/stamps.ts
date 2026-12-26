/**
 * Station stamp book:
 *  - Every open station has one permanent stamp (STATION_STAMPS in catalog.ts). `stamp_station` in its
 *    hall writes it to resident_stamps. Repeating it keeps the first time and uses no bag space.
 *  - A dated calendar event can add a limited stamp at its own place, once per design and resident.
 *  - `collected / total` counts the permanent stamps plus the limited ones this resident owns. A limited
 *    stamp they do not own is listed but not counted, so an event that opens or closes never moves
 *    anyone's numbers.
 *  - selfView carries only the summary (collected / total / here_stamped). The whole book, with a
 *    sentence on each limited stamp, is world_query(what="stamps"), GET /city/api/stamps and the owner page.
 */
import { activeCalendarInstancesAt, calendarPlaceFilter } from './calendar.js';
import { CALENDAR_CATALOG, expandCalendarDaySpecs, type CalendarLimitedStampEffect } from './calendar-catalog.js';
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
import { localClock, localParts } from '../core/time.js';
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
  /** Limited stamps only. `paused`: closed for now, opens again on a later day of the same event. */
  limited_status?: LimitedStatus;
  /** Limited stamps only: one Chinese sentence on until when it can be had, or that it is over. */
  limited_note?: string;
  collected: boolean;
  stamped_at_ms: number | null;
}

export type LimitedStatus = 'open' | 'paused' | 'ended';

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

// How long the book still lists a limited stamp the resident missed, so that they learn it is gone.
const MISSED_STAMP_SHOWN_MS = 14 * 86_400_000;

interface LimitedRun { desk: Desk; windows: { startsAt: number; endsAt: number }[] }

/** Limited stamps of dated events that have opened at least once, with all their opening hours in order.
 *  Earlier than that the calendar announces them. Empty while the calendar is switched off. */
function startedLimitedRuns(c: CityService, at: number): LimitedRun[] {
  if (!c.calendarSchemaReady || (!c.datedEventsOnly && !c.calendarEnabled)) return [];
  return limitedRuns(c).filter(run => run.windows[0]!.startsAt <= at);
}

function limitedRuns(c: CityService): LimitedRun[] {
  const runs = new Map<string, LimitedRun>();
  for (const def of CALENDAR_CATALOG) {
    const desk = limitedDesk(def.placeId, def.effects.limitedStamp);
    if (!desk || def.recurrence.kind !== 'dates') continue;
    const run = runs.get(desk.stampId) ?? { desk, windows: [] };
    for (const day of def.recurrence.dates) {
      const spec = expandCalendarDaySpecs(day, c.params.timezone).find(s => s.defId === def.id);
      if (spec) run.windows.push({ startsAt: spec.startsAt, endsAt: spec.endsAt });
    }
    runs.set(desk.stampId, run);
  }
  for (const run of runs.values()) run.windows.sort((a, b) => a.startsAt - b.startsAt);
  return [...runs.values()].filter(run => run.windows.length > 0);
}

const lastEnd = (run: LimitedRun) => run.windows[run.windows.length - 1]!.endsAt;

function limitedState(c: CityService, run: LimitedRun, at: number, owned: boolean): { limited_status: LimitedStatus; limited_note: string } {
  const say = (ms: number) => {
    const [, month, day] = localParts(c.params.timezone, ms).date.split('-').map(Number);
    return `${month}月${day}日 ${localClock(c.params.timezone, ms)}`;
  };
  const end = say(lastEnd(run));
  const next = run.windows.find(w => at < w.endsAt);
  if (!next) {
    return {
      limited_status: 'ended',
      limited_note: owned ? `限定章，活动已于 ${end} 结束，这枚一直留在印章帐里。` : `限定章，活动已于 ${end} 结束，不能补盖，不计入总数。`,
    };
  }
  const open = next.startsAt <= at;
  const when = open ? `这次开到 ${say(next.endsAt)}` : `现在收摊了，${say(next.startsAt)} 再开`;
  return {
    limited_status: open ? 'open' : 'paused',
    limited_note: owned ? `限定章，活动到 ${end} 结束，这枚会一直留在印章帐里。`
      : `限定章，${when}${lastEnd(run) === next.endsAt ? '，之后不能补盖' : `，活动到 ${end} 结束`}。盖到才计入总数。`,
  };
}

/** Why the limited stamp of this place cannot be had right now although its event has already opened once.
 *  Undefined while it is open, long after the event, and at places that never had one. */
export function limitedStampClosed(
  c: CityService, r: CityResident, placeId: string, at: number,
): { reason: string; say: string } | undefined {
  if (limitedStampAt(c, r, placeId, at) || !calendarPlaceFilter(c, r)(placeId)) return undefined;
  const run = startedLimitedRuns(c, at).find(x => x.desk.placeId === placeId && at < lastEnd(x) + MISSED_STAMP_SHOWN_MS);
  if (!run) return undefined;
  if (c.db.get('SELECT 1 FROM resident_stamps WHERE resident_id=? AND station_id=?', r.resident_id, deskKey(run.desk))) {
    return { reason: 'limited_stamp_collected', say: '你已经盖过这枚限定站章了。' };
  }
  return { reason: 'limited_stamp_closed', say: `「${run.desk.title}」是${limitedState(c, run, at, false).limited_note}` };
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
    if (desk) open.set(desk.placeId, desk);
  }
  return { byDesk, desks: [...permanent, ...specials.values()], open, visible };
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
  const { byDesk, desks, open, visible } = stampInventory(c, residentId);
  const now = c.now();
  const runs = limitedRuns(c);
  const owns = (s: Desk) => byDesk.has(deskKey(s));
  // Not owned, so listed without being counted: open now, closed for the night, or missed a short while ago.
  const others = new Map([...open.values()].filter(s => !owns(s)).map(s => [s.stampId, s]));
  for (const run of startedLimitedRuns(c, now)) {
    if (!owns(run.desk) && visible(run.desk.placeId) && now < lastEnd(run) + MISSED_STAMP_SHOWN_MS) others.set(run.desk.stampId, run.desk);
  }
  const stamps: StampBookEntry[] = [...desks, ...others.values()].map((spec) => {
    const run = spec.limited ? runs.find(x => x.desk.stampId === spec.stampId) : undefined;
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
      ...(run ? limitedState(c, run, now, owns(spec)) : {}),
      collected: stampedAt !== null,
      stamped_at_ms: stampedAt,
    };
  });
  return {
    collected: desks.filter(owns).length,
    total: desks.length,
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
    const closed = limitedStampClosed(c, r, placeId, at);
    if (closed) throw cityPrecondition(closed.say, closed.reason);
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
