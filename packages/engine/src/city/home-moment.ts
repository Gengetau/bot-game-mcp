/**
 * Short-lived poses in the owner view. They grant no city rewards, hold no
 * resources and never extend presence. Only the current bot controller writes.
 */
import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { runningActivity } from './activities.js';
import { cityBadRequest, cityConflict, cityPrecondition } from './errors.js';
import { invalidateHome } from './home-watch.js';
import { activeResidenceOf, type ResidenceRow } from './housing.js';
import { residentActionRestriction } from './moderation.js';
import type { CityResident, CityService } from './service.js';

export const HOME_POSES = ['sofa', 'window', 'read', 'sleep', 'tea'] as const;
export type HomePose = typeof HOME_POSES[number];
const ROOM = { sofa: 'living', window: 'living', read: 'study', sleep: 'bedroom', tea: 'living' } as const;
const DURATION = 5 * 60_000;
const key = (id: string) => 'owner-home:moment:v1:' + id;

export interface HomeInvitation {
  activity: HomePose;
  until: number;
  stay: string;
  cursor: number;
}

interface Receipt {
  request: string;
  activity: HomePose | 'idle';
  until_ms: number | null;
}

interface MomentRecord {
  bond: string;
  current?: HomeInvitation & { fromMail?: true };
  receipts: Receipt[];
}

function load(c: CityService, r: CityResident, bond: string): MomentRecord {
  const raw = c.db.getMeta(key(r.resident_id));
  const record: MomentRecord | undefined = raw ? JSON.parse(raw) : undefined;
  return record?.bond === bond ? record : { bond, receipts: [] };
}

function stay(c: CityService, r: CityResident, home: ResidenceRow, bond: string) {
  return c.hmacHex(JSON.stringify([bond, home.home_id, home.moved_in_at, home.move_count, r.control_epoch, r.controller_id]));
}

export function homeInvitation(c: CityService, r: CityResident, home: ResidenceRow, bond: string, activity: unknown): HomeInvitation {
  if (!HOME_POSES.some(p => p === activity)) throw cityBadRequest('请选择一种家庭活动。', 'bad_home_activity');
  return {
    activity: activity as HomePose, until: Math.min(c.now() + DURATION, r.present_until),
    stay: stay(c, r, home, bond), cursor: c.streamHead('r:' + r.resident_id).highWater,
  };
}

/**
 * A trip can finish before an invitation or pose expires. Check the indexed
 * events since it began to avoid restoring it on return or after a real activity.
 * Reconnecting at home alone should not cancel it (resident revision changes).
 */
export function availableAtHome(c: CityService, r: CityResident, home: ResidenceRow, bond: string, pose: HomeInvitation) {
  if (pose.until <= c.now() || pose.stay !== stay(c, r, home, bond) || runningActivity(c, r.resident_id)) return false;
  const head = c.streamHead('r:' + r.resident_id);
  if (pose.cursor < head.retainedFrom - 1) return false;
  return pose.cursor === head.highWater || !c.db.get(
    "SELECT 1 FROM resident_events WHERE resident_id = ? AND cursor > ? AND type IN ('trip_started','activity_started') LIMIT 1",
    r.resident_id, pose.cursor,
  );
}

export function homeMoment(c: CityService, r: CityResident, bond: string) {
  if (!c.housingEffective || r.origin !== 'external' || !r.in_city || r.trip_id ||
      r.present_until <= c.now() || residentActionRestriction(c, r)) return null;
  const pose = load(c, r, bond).current;
  if (!pose) return null;
  const home = activeResidenceOf(c, r.resident_id);
  if (!home || home.home_id !== r.place_id || !availableAtHome(c, r, home, bond, pose)) return null;
  return { activity: pose.activity, room: ROOM[pose.activity], until_ms: pose.until };
}

export function clearHomeMoment(c: CityService, residentId: string) {
  c.db.run('DELETE FROM meta WHERE key = ?', key(residentId));
}

/** Closing the mailbox leaves the bot's own pose and its retry receipts intact. */
export function revokeInvitedMoment(c: CityService, r: CityResident, bond: string) {
  const record = load(c, r, bond);
  if (!record.current?.fromMail) return;
  delete record.current;
  c.db.setMeta(key(r.resident_id), JSON.stringify(record));
}

/** The mailbox commits the reply and handles replay and post-commit notification. */
export function acceptHomeInvitation(c: CityService, r: CityResident, home: ResidenceRow, bond: string, invite: HomeInvitation) {
  if (!availableAtHome(c, r, home, bond, invite)) return false;
  const record = load(c, r, bond);
  record.current = { ...homeInvitation(c, r, home, bond, invite.activity), fromMail: true };
  c.db.setMeta(key(r.resident_id), JSON.stringify(record));
  return true;
}

/** Explicit bot action. Replaying a receipt never restarts or extends the pose. */
export function setHomeMoment(
  c: CityService, r: CityResident, bond: string, input: Record<string, unknown>,
) {
  const { request_id: id, activity } = input;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id) ||
      Object.keys(input).some(k => !['op', 'epoch', 'request_id', 'activity'].includes(k))) {
    throw cityBadRequest('请提供家庭活动和有效的请求号。', 'bad_home_activity');
  }
  const home = activeResidenceOf(c, r.resident_id);
  if (!home || r.trip_id || r.place_id !== home.home_id) throw cityPrecondition('住户现在不在家。', 'home_activity_away');
  const record = load(c, r, bond);
  const request = sha256(id);
  const prior = record.receipts.find(x => x.request === request);
  if (prior) {
    if (prior.activity !== activity) throw cityConflict('请求号已用于另一项活动。', 'request_conflict');
    return { ok: true, activity, until_ms: prior.until_ms, replayed: true };
  }
  if (activity !== 'idle' && runningActivity(c, r.resident_id)) {
    throw cityPrecondition('请等当前活动结束。', 'home_activity_busy');
  }
  record.current = activity === 'idle' ? undefined : homeInvitation(c, r, home, bond, activity);
  const until_ms = record.current?.until ?? null;
  record.receipts = [...record.receipts.slice(-15), { request, activity: record.current?.activity ?? 'idle', until_ms }];
  c.db.setMeta(key(r.resident_id), JSON.stringify(record));
  invalidateHome(c, r.resident_id);
  return { ok: true, activity, until_ms, replayed: false };
}
