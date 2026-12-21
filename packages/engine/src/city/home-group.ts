import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { cityBadRequest, cityConflict } from './errors.js';
import { homeBond } from './home-bond.js';
import { HOME_TEMPLATE } from './home-grid.js';
import { invalidateHome } from './home-watch.js';
import { activeResidenceOf, type ResidenceRow } from './housing.js';
import type { CityService } from './service.js';

export type Member = { id: string; tag: string };
type Household = {
  members: Member[];
  generation: string;
  joinedAt: { tag: string; generation: string }[];
  receipts: { key: string; digest: string }[];
};

export function privateLease(home: ResidenceRow) {
  return JSON.stringify([home.resident_id, home.home_id, home.move_count, home.moved_in_at, HOME_TEMPLATE]);
}

export function member(c: CityService, home: ResidenceRow, bond: string): Member {
  return { id: home.resident_id, tag: c.hmacHex(JSON.stringify([bond, privateLease(home)])) };
}

const groupKey = (account: string) => 'owner-home:household:v1:' + account;
export const sharedKey = (account: string) => 'owner-home:common:v1:' + account;

// A shared lounge belongs to this account only. Never change the city's exclusive leases or travel endpoints.
export function household(c: CityService, account: string) {
  const raw = c.db.getMeta(groupKey(account));
  const saved: Household = raw ? JSON.parse(raw) : { members: [], generation: '', joinedAt: [], receipts: [] };
  const active = saved.members.filter(({ id, tag }) => {
    const r = c.resident(id);
    if (!r || r.origin !== 'external' || r.lifecycle_status === 'deleted') return false;
    const key = c.db.get<{ bound_at: number }>(
      `SELECT b.bound_at FROM principals p JOIN owner_account_bots b ON b.identity_id=p.subject
       WHERE p.principal_id=? AND p.provider='qq' AND p.kind='agent' AND b.account_id=?`, r.principal_id, account);
    const home = key && activeResidenceOf(c, id);
    return !!home && member(c, home, homeBond(c, id, account, key.bound_at)).tag === tag;
  });
  return { ...saved, account, members: active.length >= 2 ? active : [] };
}

export type Group = ReturnType<typeof household>;

export function groupRevision(c: CityService, group: Group, eligible: Map<string, Member>) {
  return c.hmacHex(JSON.stringify(['household:v1', group.account, group.generation, group.members, [...eligible]]));
}

// Replacing the roster is a single optimistic write. Replayed requests never revive a dissolved group.
export function changeHousehold(
  c: CityService, group: Group, eligible: Map<string, Member>, input: Record<string, unknown>,
  checkAvailable: (ids: string[]) => void,
) {
  const { request_id: id, revision, member_ids: ids } = input;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id) || typeof revision !== 'string' ||
      !Array.isArray(ids) || ids.length === 1 || ids.length > 3 || new Set(ids).size !== ids.length ||
      !ids.every(k => typeof k === 'string' && eligible.has(k)) ||
      Object.keys(input).some(k => !['request_id', 'revision', 'member_ids'].includes(k))) {
    throw cityBadRequest('请选择自己名下两至三位已入住的住户，或清空名单结束合居。', 'bad_household');
  }
  const members = [...ids].sort().map(k => eligible.get(k)!);
  const key = sha256(id);
  const digest = sha256(JSON.stringify([revision, members]));
  const prior = group.receipts.find(r => r.key === key);
  if (prior) {
    if (prior.digest !== digest) throw cityConflict('这个请求号已经用过。', 'request_conflict');
    return { replayed: true };
  }
  if (revision !== groupRevision(c, group, eligible)) throw cityConflict('住户名单已变化，请重新选择。', 'household_changed');
  checkAvailable(ids);
  const generation = c.id('hh');
  // Preserve the original scopes of uninvolved residents. A participant's pre-join drafts stay invalid after leaving.
  const joinedAt = [...eligible.values()].flatMap(({ tag }) => {
    const previous = group.joinedAt.find(entry => entry.tag === tag);
    if (members.some(m => m.tag === tag)) return [{ tag, generation }];
    return previous ? [previous] : [];
  });
  const next: Household = { members, generation, joinedAt, receipts: [...group.receipts.slice(-15), { key, digest }] };
  c.db.setMeta(groupKey(group.account), JSON.stringify(next));
  // Keep common furniture on a roster change only when a current member stays.
  const layout = c.db.getMeta(sharedKey(group.account));
  if (layout && members.some(m => group.members.some(was => was.tag === m.tag))) {
    const saved = JSON.parse(layout);
    if (saved.lease === group.generation) {
      c.db.setMeta(sharedKey(group.account), JSON.stringify({ ...saved, lease: generation, receipts: [] }));
    }
  } else if (layout) {
    c.db.run('DELETE FROM meta WHERE key=?', sharedKey(group.account));
  }
  for (const m of eligible.values()) invalidateHome(c, m.id);
  return { replayed: false };
}
