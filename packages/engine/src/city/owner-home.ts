/** 主人账号私宅。浏览和保存都不代住户进入城市、续租或确认事件。 */
import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { runningActivity } from './activities.js';
import { homePlace, itemType } from './catalog.js';
import { CityError, cityBadRequest, cityPrecondition } from './errors.js';
import { HOME_TEMPLATE, homeActivityTarget, validateFurniture } from './home-grid.js';
import { readHomeLayout, ROOMS, type LayoutRecord, type RoomId } from './home-layout.js';
import { changeHousehold, groupRevision, household, member, privateLease, type Group, type Member } from './home-group.js';
import { homeMoment } from './home-moment.js';
import { invalidateHome } from './home-watch.js';
import { homeBond } from './home-bond.js';
import { homeConsent } from './home-consent.js';
import { appearanceSummary, readAppearance, saveAppearance } from './home-appearance.js';
import { applyHomeLook, homeCloset, publicLooks } from './home-closet.js';
import { homeMailVersion, readHomeMail, sendHomeMail } from './home-mail.js';
import { residenceOf } from './housing.js';
import { isResidentDeleted } from './owner-manage.js';
import { residentActionRestriction } from './moderation.js';
import { ownerHomeDisplaysFiltered } from './owner-page.js';
import type { CityResident, CityService } from './service.js';
import { runningTrip } from './trips.js';
import { wearingName } from './wardrobe.js';

export interface HomeAccess {
  accountId: string;
  expiresAtMs: number;
  boundAtMs: number;
  resident: CityResident | null;
}

function room(c: CityService, access: HomeAccess, group = household(c, access.accountId)) {
  const r = access.resident;
  if (r && (r.origin !== 'external' || isResidentDeleted(r))) throw new CityError('NOT_FOUND', '找不到这位住户。');
  if (!r) return { state: 'unsettled', r: undefined } as const;
  const home = residenceOf(c, r.resident_id);
  if (home?.status === 'sealed') return { state: 'sealed', r: undefined } as const;
  const spec = home?.home_id ? homePlace(home.home_id)?.homeSpec : undefined;
  if (!home?.home_id || !spec) return { state: 'unsettled', r: undefined } as const;

  const layout = readHomeLayout(c, home, 'living', group);
  const bond = homeBond(c, r.resident_id, access.accountId, access.boundAtMs);
  const tag = member(c, home, bond).tag;
  const joined = group.joinedAt.find(entry => entry.tag === tag);
  const token = ['home:v1', bond, privateLease(home)];
  if (joined) token.push(joined.generation, layout.common ? 'shared' : 'private');
  const scope = c.hmacHex(JSON.stringify(token));
  let state: 'paused' | 'offline' | 'returning' | 'away' | 'home';
  if (residentActionRestriction(c, r)) state = 'paused';
  else if (!r.in_city || r.present_until <= c.now()) state = 'offline';
  else if (r.trip_id) {
    const trip = runningTrip(c, r.resident_id);
    state = trip?.trip_id === r.trip_id && trip.to_place === home.home_id ? 'returning' : 'away';
  } else state = r.place_id === home.home_id ? 'home' : 'away';

  const activity = state === 'home' ? runningActivity(c, r.resident_id) : undefined;
  const moment = state === 'home' && !activity ? homeMoment(c, r, bond) : null;
  const action = activity?.place_id === home.home_id ? activity.def_id
    : moment?.activity === 'sofa' ? 'home:rest' : moment?.activity === 'window' ? 'home:window' : undefined;
  return { state, r, home, spec, ...layout, scope, action, bond, moment } as const;
}

type Room = ReturnType<typeof room>;

function actor(c: CityService, ctx: Room) {
  if (!ctx.r || ctx.state !== 'home') return null;
  return {
    ...(homeActivityTarget(ctx.items, ctx.action) ?? { pose: ctx.moment?.activity ?? 'idle' }),
    look: wearingName(c, ctx.r) ?? 'default',
    ...(ctx.moment ? { room_id: ctx.moment.room, until_ms: ctx.moment.until_ms } : {}),
  };
}

export function homeSnapshot(c: CityService, access: HomeAccess, ctx = room(c, access)) {
  if (!ctx.r) return { state: ctx.state, actor: null, residence: null, capabilities: { layout: false } };
  const { r, state, spec, items } = ctx;
  const consent = state !== 'paused' && (c.ownerHome.outfit || c.ownerHome.mail)
    ? homeConsent(c, r.resident_id, ctx.bond) : undefined;
  const mail = !!(c.ownerHome.mail && consent?.mail);
  const outfit = !!(c.ownerHome.outfit && c.wardrobeEffective && consent?.shared.length);
  return {
    scope: ctx.scope,
    state,
    residence: {
      home_id: ctx.home.home_id,
      doorplate: spec.doorplate,
      floor: spec.floor,
      template_id: HOME_TEMPLATE,
      window_view: spec.windowView,
    },
    actor: actor(c, ctx),
    layout: { version: ctx.version, items },
    displays: ownerHomeDisplaysFiltered(c, r.resident_id)
      .filter(({ type }) => typeof type === 'string' && itemType(type))
      .map(({ slot, type }) => ({ slot, asset: type })),
    capabilities: { layout: !!c.ownerHome.layout && state !== 'paused', watch: !!c.ownerHome.watch, mail, outfit },
    ...(mail ? { mail_version: homeMailVersion(c, r, ctx.bond) } : {}),
    ...(outfit ? { closet_version: consent?.revision } : {}),
  };
}

function roomScope(c: CityService, scope: string, id: RoomId) {
  return id === 'living' ? scope : c.hmacHex(JSON.stringify([scope, id]));
}

function sofaOccupied(c: CityService, ctx: Room, group: Group) {
  if (!ctx.r) return false;
  if (!ctx.common) return ctx.action === 'home:rest';
  return group.members.some(m => {
    const r = c.mustResident(m.id);
    if (!r.in_city || r.trip_id || r.present_until <= c.now() || residentActionRestriction(c, r)) return false;
    const seat = runningActivity(c, m.id);
    if (seat) return seat.def_id === 'home:rest' && seat.place_id === r.place_id;
    const row = c.db.get<{ bound_at: number }>(
      'SELECT bound_at FROM owner_account_bots b JOIN principals p ON b.identity_id=p.subject WHERE p.principal_id=? AND b.account_id=?',
      r.principal_id, group.account);
    return !!row && homeMoment(c, r, homeBond(c, m.id, group.account, row.bound_at))?.activity === 'sofa';
  });
}

function appearanceLooks(c: CityService, r: CityResident, bond: string) {
  if (!c.ownerHome.outfit || !c.wardrobeEffective) return [];
  return publicLooks(c, r, homeConsent(c, r.resident_id, bond).shared).map(look => look.name);
}

function residentAppearance(c: CityService, r: CityResident, bond: string, look?: string) {
  const summary = appearanceSummary(c, r.resident_id, bond);
  const slots = new Set(summary.slots.map(slot => slot.startsWith('outfit:') ? 'outfit' : slot));
  const variant = look && summary.slots.includes('outfit:' + look) && appearanceLooks(c, r, bond).includes(look);
  return { ...summary, slots: [...slots], ...(variant ? { variant: true } : {}) };
}

// The HTTP adapter verifies each active key. Identities in a submitted roster are never used to fetch residents.
export function homeRooms(c: CityService, access: HomeAccess, peers: Map<string, HomeAccess>, update?: Record<string, unknown>) {
  const group = household(c, access.accountId);
  const current = room(c, access, group);
  const eligible = new Map<string, Member>();
  const residents = [...peers].map(([identity_id, peer]) => {
    if (peer.accountId !== access.accountId) throw new CityError('FORBIDDEN', '请重新登录。');
    const ctx = peer.resident?.resident_id === current.r?.resident_id ? current : room(c, peer, group);
    if (ctx.r && ctx.state !== 'paused') eligible.set(identity_id, member(c, ctx.home, ctx.bond));
    const visible = actor(c, ctx);
    return {
      identity_id, name: peer.resident?.name ?? identity_id, state: ctx.state, eligible: eligible.has(identity_id),
      joined: !!ctx.r && !!ctx.common, actor: visible,
      ...(c.ownerHome.appearance && ctx.r && ctx.state !== 'paused' && !update
        ? { appearance: residentAppearance(c, ctx.r, ctx.bond, visible?.look) } : {}),
    };
  });
  if (update) {
    if (!current.r || current.state === 'paused') throw cityPrecondition('当前无法更改合居设置。', 'home_inactive');
    return changeHousehold(c, group, eligible, update, ids => {
      if ((current.common && sofaOccupied(c, current, group)) || residents.some(m =>
        (m.joined || ids.includes(m.identity_id)) && (m.actor?.pose === 'sit' || m.actor?.pose === 'rest'))) {
        throw cityPrecondition('有住户正在休息，请稍后再调整合居。', 'furniture_occupied');
      }
    });
  }
  const snapshot = homeSnapshot(c, access, current);
  if (!current.r) return { ...snapshot, residents };
  const rooms = ROOMS.map(id => {
    const { items, version } = id === 'living' ? current : readHomeLayout(c, current.home, id);
    return { id, version, items, scope: roomScope(c, current.scope, id), locked: id === 'living' && sofaOccupied(c, current, group) };
  });
  return { ...snapshot, residents, rooms, household_revision: groupRevision(c, group, eligible) };
}

function authorizedRoom(c: CityService, access: HomeAccess, feature: 'outfit' | 'mail') {
  const ctx = room(c, access);
  if (!ctx.r) throw cityPrecondition('当前没有可用住处。', 'home_inactive');
  const restriction = residentActionRestriction(c, ctx.r);
  if (restriction) throw restriction;
  const consent = homeConsent(c, ctx.r.resident_id, ctx.bond);
  if (!c.ownerHome[feature] || !(feature === 'mail' ? consent.mail : c.wardrobeEffective && consent.shared.length)) {
    throw new CityError('FORBIDDEN', '住户尚未开放这项互动。', 'home_consent_required');
  }
  return { ...ctx, consent };
}

function appearanceRoom(c: CityService, access: HomeAccess) {
  if (!c.ownerHome.appearance) throw new CityError('NOT_FOUND', '没有这个接口。');
  const ctx = room(c, access);
  if (!ctx.r) throw cityPrecondition('当前没有可用住处。', 'home_inactive');
  const restriction = residentActionRestriction(c, ctx.r);
  if (restriction) throw restriction;
  const { r, bond } = ctx;
  return { id: r.resident_id, bond, looks: appearanceLooks(c, r, bond) };
}

export function ownerAppearance(c: CityService, access: HomeAccess) {
  const { id, bond, looks } = appearanceRoom(c, access);
  return { ...readAppearance(c, id, bond), looks };
}

export function ownerSaveAppearance(c: CityService, access: HomeAccess, input: Record<string, unknown>) {
  const { id, bond, looks } = appearanceRoom(c, access);
  return saveAppearance(c, id, bond, input, looks);
}

export function ownerCloset(c: CityService, access: HomeAccess) {
  const { r, bond, scope, consent } = authorizedRoom(c, access, 'outfit');
  return homeCloset(c, r, bond, scope, consent.shared, consent.revision);
}

export function ownerOutfit(c: CityService, access: HomeAccess, input: Record<string, unknown>) {
  const { r, bond, scope, consent } = authorizedRoom(c, access, 'outfit');
  const receipt = applyHomeLook(c, r, bond, scope, consent.shared, consent.revision, input);
  return { ...receipt, snapshot: homeSnapshot(c, access) };
}

export function ownerMailbox(c: CityService, access: HomeAccess, cursor: unknown) {
  const { r, bond } = authorizedRoom(c, access, 'mail');
  return readHomeMail(c, r, bond, cursor);
}

export function ownerPostMail(c: CityService, access: HomeAccess, input: Record<string, unknown>) {
  const { r, bond, scope } = authorizedRoom(c, access, 'mail');
  if (input.scope !== scope) throw new CityError('CONFLICT', '住处已变化，请重新打开房间。', 'scope_changed');
  return sendHomeMail(c, r, bond, input);
}

/** 由 HTTP 层在 c.commit 内重新验证会话和绑定后调用。只保留最近 16 次保存的幂等回执。 */
export function saveHomeLayout(c: CityService, access: HomeAccess, input: Record<string, unknown>) {
  const { request_id: id, scope, base_version: base, items, room_id: requested = 'living' } = input;
  const roomId = ROOMS.find(room => room === requested);
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id) || typeof scope !== 'string' ||
      typeof base !== 'number' || !Number.isSafeInteger(base) || base < 0 ||
      !roomId || Object.keys(input).some(k => !['request_id', 'scope', 'base_version', 'items', 'room_id'].includes(k))) {
    throw cityBadRequest('请提供请求号、当前房间、版本及完整布局。', 'bad_home_request');
  }
  const group = household(c, access.accountId);
  const ctx = room(c, access, group);
  if (!ctx.r) throw cityPrecondition('当前没有可用住处。', 'home_inactive');
  const restriction = residentActionRestriction(c, ctx.r);
  if (restriction) throw restriction;
  if (roomScope(c, ctx.scope, roomId) !== scope) throw new CityError('CONFLICT', '住处已变化，请重新打开房间。', 'scope_changed');

  const layout = roomId === 'living' ? ctx : readHomeLayout(c, ctx.home, roomId);
  const receipts = layout.saved?.receipts ?? [];
  const key = sha256(JSON.stringify([scope, id]));
  const prior = receipts.find(receipt => receipt.id === key);
  if (!prior && base !== layout.version) throw new CityError('CONFLICT', '布局已有更新，请重新读取。', 'version_conflict');
  // 先限制结构与尺寸，重试只比较原意图，不用当前活动重新判定旧座位。
  const placements = validateFurniture(items, !prior && roomId === 'living' && sofaOccupied(c, ctx, group) ? ctx.items : undefined);
  const digest = sha256(JSON.stringify([base, placements]));
  if (prior) {
    if (prior.digest !== digest) throw new CityError('CONFLICT', '请求号已用于另一份布局。', 'request_conflict');
    return { version: prior.version, replayed: true, snapshot: homeSnapshot(c, access) };
  }

  const version = base + 1;
  const next: LayoutRecord = {
    lease: layout.lease,
    version,
    items: placements,
    receipts: [...receipts.slice(-15), { id: key, digest, version }],
  };
  c.db.setMeta(layout.key, JSON.stringify(next));
  if (layout.common) for (const m of group.members) invalidateHome(c, m.id);
  else invalidateHome(c, ctx.r.resident_id);
  return { version, replayed: false, snapshot: homeSnapshot(c, access) };
}
