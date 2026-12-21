import { runningActivity } from './activities.js';
import { DEFAULT_FURNITURE, type FurniturePlacement } from './home-grid.js';
import { household, member, privateLease, sharedKey, type Group } from './home-group.js';
import { homeMoment } from './home-moment.js';
import type { ResidenceRow } from './housing.js';
import type { CityService } from './service.js';

export interface LayoutRecord {
  lease: string;
  version: number;
  items: FurniturePlacement[];
  receipts: { id: string; digest: string; version: number }[];
}

export const ROOMS = ['living', 'bedroom', 'study'] as const;
export type RoomId = typeof ROOMS[number];
const initial: Record<RoomId, readonly FurniturePlacement[]> = {
  living: DEFAULT_FURNITURE,
  bedroom: [['closet', 8, 2, 0], ['lamp', 2, 3, 0], ['shelf', 5, 0, 0]],
  study: [['table', 3, 2, 0], ['shelf', 1, 1, 1], ['lamp', 5, 2, 0], ['sofa', 6, 5, 0]],
};

// The original single-room key remains the private living room after moving out of a group.
export const layoutKey = (id: string) => 'owner-home:layout:v1:' + id;

export function readHomeLayout(c: CityService, home: ResidenceRow, room: RoomId = 'living', group?: Group) {
  const common = room === 'living' && group?.members.some(m => m.id === home.resident_id) ? group : null;
  const lease = common ? common.generation : privateLease(home);
  const key = common ? sharedKey(common.account) : room === 'living' ? layoutKey(home.resident_id)
    : 'owner-home:room:v1:' + room + ':' + home.resident_id;
  const stored = c.db.getMeta(key);
  const saved: LayoutRecord | undefined = stored ? JSON.parse(stored) : undefined;
  const items = saved?.lease === lease ? saved.items : initial[room];
  return { lease, saved, items, version: saved?.version ?? 0, key, common };
}

/** An inbox can see only its own current room, never another resident's bedroom, identity or mail. */
export function readOccupiedLayout(c: CityService, home: ResidenceRow, bond: string) {
  const r = c.mustResident(home.resident_id);
  const at = runningActivity(c, r.resident_id) ? 'living' : homeMoment(c, r, bond)?.room ?? 'living';
  if (at !== 'living') return { ...readHomeLayout(c, home, at), room_id: at };
  const owner = c.db.get<{ account_id: string }>(
    `SELECT b.account_id FROM principals p JOIN owner_account_bots b ON b.identity_id=p.subject
      WHERE p.principal_id=? AND p.provider='qq' AND p.kind='agent'`, r.principal_id);
  const group = owner && household(c, owner.account_id);
  const tag = member(c, home, bond).tag;
  return readHomeLayout(c, home, at, group?.members.some(m => m.tag === tag) ? group : undefined);
}
