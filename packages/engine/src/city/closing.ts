import { localParts } from '../core/time.js';
import { runningActivity } from './activities.js';
import { activeCalendarInstancesAt } from './calendar.js';
import { clockMinutes, openAt, place, station, type Place } from './catalog.js';
import { placeNames } from './i18n/places.js';
import { word, type Lang } from './i18n/words.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { divertResident, placeOpen } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { rainStartBefore } from './weather.js';

const MIN = 60_000;

function runningEvent(c: CityService, id: string, at: number): number | undefined {
  if (!c.regionEventsSchemaReady) return;
  return c.db.get<{ end: number }>(
    `SELECT max(ends_at) AS end FROM dynamic_event_instances WHERE place_id=?
     AND status IN ('active','degraded','winding_down') AND ends_at>?`, id, at)?.end ?? undefined;
}

function destination(c: CityService, r: CityResident, p: Place, now: number) {
  if (!c.clearClosedPlaces || p.hidden || r.trip_id) return;
  const { why } = placeOpen(c, p, now, r);
  if (!why) return;
  if (runningEvent(c, p.id, now) || runningActivity(c, r.resident_id)?.place_id === p.id) return;
  const seat = getActiveVenueSeat(c, r.resident_id);
  if (seat?.status === 'running' && seat.place_id === p.id) return;
  const to = place(station(p.station)!.placeId);
  if (to) return { to, why };
}

export function closingMessage(p: Place, rain: boolean, time: string, to?: Place, lang: Lang = 'zh') {
  const name = word(lang, placeNames, p.id, p.name);
  const stop = to && word(lang, placeNames, to.id, to.name);
  if (rain) {
    if (lang === 'en') return stop ? `${name} is temporarily closed due to rain. You’re now at ${stop}.`
      : `Rain is coming. ${name} will close temporarily at ${time}. Please get ready to leave.`;
    if (lang === 'ja') return stop ? `雨のため${name}は一時閉鎖されました。${stop}に着きました。`
      : `まもなく雨が降ります。${name}は${time}から一時閉鎖されます。お帰りの準備をお願いします。`;
    return stop ? `下雨了，${name}暂时关闭，你来到了${stop}。` : `快下雨了，${name} ${time} 起暂时关闭，请准备离开。`;
  }
  if (lang === 'en') return stop ? `${name} closed${time ? ' at ' + time : ''}. You’re now at ${stop}.` : `${name} closes at ${time}.`;
  if (lang === 'ja') return stop ? `${name}は${time && time + 'に'}閉店しました。${stop}に着きました。` : `${name}は${time}に閉店します。`;
  return stop ? `${name}${time && ' ' + time} 打烊了，你来到了${stop}。` : `${name} 将于 ${time} 打烊，请准备离开。`;
}

export function closedPlaceExit(c: CityService, r: CityResident, p: Place, now: number) {
  const exit = destination(c, r, p, now);
  if (!exit) return;
  const { to, why } = exit;
  if (why === 'closed_rain') return { place: to.id, say: closingMessage(p, true, '', to) };
  // Omit the clock on days off and after exceptional hours instead of quoting a false closing time.
  const today = localParts(c.params.timezone, now);
  const minute = today.hour * 60 + today.minute;
  const windows = p.hourWindows?.length ? p.hourWindows : p.hours ? [p.hours] : [];
  const last = windows.map(w => clockMinutes(w.close)).filter(m => m <= minute && openAt(p, m - 1, today.weekday)).sort((a,b) => b-a)[0];
  const end = last === undefined ? undefined : (Math.floor(now / MIN) - minute + last) * MIN;
  const time = end !== undefined && placeOpen(c, p, end, r).why === 'closed_hours' ? c.clock(end) : '';
  return { place: to.id, say: closingMessage(p, false, time, to) };
}

function warningTime(c: CityService, r: CityResident, p: Place, now: number) {
  const limit = now + 10 * MIN;
  const hours = hoursWarningTime(c, r, p, now, limit);
  const rain = p.rain === 'closed' && rainStartBefore(c, p.area, now, limit);
  if (rain && (!hours || rain < hours) && rain >= (runningEvent(c, p.id, now) ?? now)) return { end: rain, rain: true };
  if (hours) return { end: hours, rain: false };
}

function hoursWarningTime(c: CityService, r: CityResident, p: Place, now: number, limit: number) {
  if (!(p.hours || p.hourWindows?.length || p.closedWeekdays?.length)) return;
  const candidates = new Set<number>();
  // Use actual minute boundaries (including midnight, weekday changes and split shifts).
  for (let t = (Math.floor(now / MIN) + 1) * MIN; t <= limit; t += MIN) {
    const l = localParts(c.params.timezone, t);
    if (!openAt(p, l.hour * 60 + l.minute, l.weekday)) {
      candidates.add(t);
      break;
    }
  }
  if (!candidates.size) return;
  const eventEnd = runningEvent(c, p.id, now);
  if (eventEnd) candidates.add(eventEnd);
  // Overrides can overlap, and may end between two minute boundaries.
  for (const t of candidates) {
    if (t > limit) continue;
    if (eventEnd && t < eventEnd) continue;
    if (placeOpen(c, p, t, r).why === 'closed_hours') return t;
    for (const i of activeCalendarInstancesAt(c, t, r)) {
      if (i.placeId === p.id && i.effects.openOverride) candidates.add(i.endsAt);
    }
  }
}

export function sweepClosedPlaces(c: CityService, now: number) {
  if (!c.clearClosedPlaces) return;
  const writes: (() => void)[] = [];
  const warnings = new Map<string, ReturnType<typeof warningTime>>();
  for (const r of c.db.all<CityResident & Record<string, unknown>>(
    `SELECT r.* FROM residents r JOIN principals p ON p.principal_id=r.principal_id
     WHERE r.in_city=1 AND r.trip_id IS NULL AND r.place_id IS NOT NULL AND p.provider<>? ORDER BY r.resident_id`, OWNER_PROVIDER)) {
    const p = place(r.place_id!);
    if (!p || p.hidden || !(p.rain === 'closed' || p.hours || p.hourWindows?.length || p.closedWeekdays?.length)) continue;
    const exit = closedPlaceExit(c, r, p, now);
    if (exit) {
      writes.push(() => divertResident(c, r, p, exit.place, 'place_closed', now, exit.say));
      continue;
    }
    if (r.origin === 'house') continue;
    const key = r.origin + ':' + p.id;
    if (!warnings.has(key)) {
      warnings.set(key, placeOpen(c, p, now, r).open || runningEvent(c, p.id, now) ? warningTime(c, r, p, now) : undefined);
    }
    const warning = warnings.get(key);
    if (!warning) continue;
    const { end, rain } = warning;
    if (c.db.get(`SELECT 1 FROM resident_events WHERE resident_id=? AND type='place_closing_soon'
      AND json_extract(projection,'$.place')=? AND json_extract(projection,'$.closes_at_ms')=?`, r.resident_id, p.id, end)) continue;
    writes.push(() => c.emitTo([r.resident_id], 'place_closing_soon', {
      place: p.id, name: p.name, closes_at_ms: end, say: closingMessage(p, rain, c.clock(end)),
    }, now));
  }
  if (writes.length) c.commit(() => { for (const write of writes) write(); });
}

export function installClosing(c: CityService) {
  if (!c.clearClosedPlaces) return;
  let next = 0;
  c.hooks.recover.push(now => sweepClosedPlaces(c, now));
  c.hooks.tick.push(now => {
    if (now < next) return;
    next = now + 30_000;
    sweepClosedPlaces(c, now);
  });
}
