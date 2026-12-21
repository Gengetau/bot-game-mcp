/** 主人账号私宅。浏览和保存都不代住户进入城市、续租或确认事件。 */
import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { runningActivity } from './activities.js';
import { homePlace, itemType } from './catalog.js';
import { CityError, cityBadRequest, cityPrecondition } from './errors.js';
import { DEFAULT_FURNITURE, HOME_TEMPLATE, homeActivityTarget, validateFurniture, type FurniturePlacement } from './home-grid.js';
import { invalidateHome } from './home-watch.js';
import { homeBond, homeConsent } from './home-consent.js';
import { applyHomeLook, homeCloset } from './home-closet.js';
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

interface LayoutRecord {
  lease: string;
  version: number;
  items: FurniturePlacement[];
  receipts: { id: string; digest: string; version: number }[];
}

// 与陈设槽中的实物分开。每户只保留一份有界布局，旧版服务可以忽略这个 meta 键。
const layoutKey = (id: string) => 'owner-home:layout:v1:' + id;

function room(c: CityService, access: HomeAccess) {
  const r = access.resident;
  if (r && (r.origin !== 'external' || isResidentDeleted(r))) throw new CityError('NOT_FOUND', '找不到这位住户。');
  if (!r) return { state: 'unsettled' } as const;
  const home = residenceOf(c, r.resident_id);
  if (home?.status === 'sealed') return { state: 'sealed' } as const;
  const spec = home?.home_id ? homePlace(home.home_id)?.homeSpec : undefined;
  if (!home?.home_id || !spec) return { state: 'unsettled' } as const;

  const lease = JSON.stringify([r.resident_id, home.home_id, home.move_count, home.moved_in_at, HOME_TEMPLATE]);
  const bond = homeBond(c, r.resident_id, access.accountId, access.boundAtMs);
  const scope = c.hmacHex(JSON.stringify(['home:v1', bond, lease]));
  const stored = c.db.getMeta(layoutKey(r.resident_id));
  const saved: LayoutRecord | undefined = stored ? JSON.parse(stored) : undefined;
  const items = saved?.lease === lease ? saved.items : DEFAULT_FURNITURE;
  const version = saved?.version ?? 0;
  let state: 'paused' | 'offline' | 'returning' | 'away' | 'home';
  if (residentActionRestriction(c, r)) state = 'paused';
  else if (!r.in_city || r.present_until <= c.now()) state = 'offline';
  else if (r.trip_id) {
    const trip = runningTrip(c, r.resident_id);
    state = trip?.trip_id === r.trip_id && trip.to_place === home.home_id ? 'returning' : 'away';
  } else state = r.place_id === home.home_id ? 'home' : 'away';

  const activity = state === 'home' ? runningActivity(c, r.resident_id) : undefined;
  const action = activity?.place_id === home.home_id ? activity.def_id : undefined;
  return { state, r, home, spec, saved, lease, scope, items, version, action, bond } as const;
}

export function homeSnapshot(c: CityService, access: HomeAccess) {
  const ctx = room(c, access);
  if (!ctx.r) return { state: ctx.state, actor: null, residence: null, capabilities: { layout: false } };
  const { r, state, spec, action, items } = ctx;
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
    actor: state === 'home' ? {
      ...(homeActivityTarget(items, action) ?? { pose: 'idle' }),
      look: wearingName(c, r) ?? 'default',
    } : null,
    layout: { version: ctx.version, items },
    displays: ownerHomeDisplaysFiltered(c, r.resident_id)
      .filter(({ type }) => typeof type === 'string' && itemType(type))
      .map(({ slot, type }) => ({ slot, asset: type })),
    capabilities: { layout: !!c.ownerHome.layout && state !== 'paused', watch: !!c.ownerHome.watch, mail, outfit },
    ...(mail ? { mail_version: homeMailVersion(c, r, ctx.bond) } : {}),
    ...(outfit ? { closet_version: consent?.revision } : {}),
  };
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
  const { request_id: id, scope, base_version: base, items } = input;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id) || typeof scope !== 'string' ||
      typeof base !== 'number' || !Number.isSafeInteger(base) || base < 0 ||
      Object.keys(input).some(k => !['request_id', 'scope', 'base_version', 'items'].includes(k))) {
    throw cityBadRequest('请提供请求号、当前房间、版本及完整布局。', 'bad_home_request');
  }
  const ctx = room(c, access);
  if (!ctx.r) throw cityPrecondition('当前没有可用住处。', 'home_inactive');
  const restriction = residentActionRestriction(c, ctx.r);
  if (restriction) throw restriction;
  if (ctx.scope !== scope) throw new CityError('CONFLICT', '住处已变化，请重新打开房间。', 'scope_changed');

  const receipts = ctx.saved?.receipts ?? [];
  const key = sha256(JSON.stringify([scope, id]));
  const prior = receipts.find(receipt => receipt.id === key);
  if (!prior && base !== ctx.version) throw new CityError('CONFLICT', '布局已有更新，请重新读取。', 'version_conflict');
  // 先限制结构与尺寸，重试只比较原意图，不用当前活动重新判定旧座位。
  const placements = validateFurniture(items, !prior && ctx.action === 'home:rest' ? ctx.items : undefined);
  const digest = sha256(JSON.stringify([base, placements]));
  if (prior) {
    if (prior.digest !== digest) throw new CityError('CONFLICT', '请求号已用于另一份布局。', 'request_conflict');
    return { version: prior.version, replayed: true, snapshot: homeSnapshot(c, access) };
  }

  const version = base + 1;
  const next: LayoutRecord = {
    lease: ctx.lease,
    version,
    items: placements,
    receipts: [...receipts.slice(-15), { id: key, digest, version }],
  };
  c.db.setMeta(layoutKey(ctx.r.resident_id), JSON.stringify(next));
  invalidateHome(c, ctx.r.resident_id);
  return { version, replayed: false, snapshot: homeSnapshot(c, access) };
}
