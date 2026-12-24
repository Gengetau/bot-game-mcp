/** 家庭授权与私信只认固定外来身份及主人账号的当前绑定。 */
import { cardKey } from './xmas-post-state.js';
import { homePlace } from './catalog.js';
import { clearAppearance } from './home-appearance.js';
import { generationKey, homeBond } from './home-bond.js';
import { CityError, cityBadRequest } from './errors.js';
import { validateSharedLooks } from './home-closet.js';
import { botHomeMail, clearHomeMail, hasUnreadHomeMail } from './home-mail.js';
import { clearHomeMoment, revokeInvitedMoment, setHomeMoment } from './home-moment.js';
import { invalidateHome } from './home-watch.js';
import { residentActionRestriction } from './moderation.js';
import type { CityResident, CityService } from './service.js';
import { deleteVoices } from './xmas-voice.js';

interface Consent {
  bond: string;
  revision: number;
  shared: string[];
  mail: boolean;
}

const key = (id: string) => 'owner-home:consent:v1:' + id;

/** 重新认领时旧账号的搭配授权、信件及表单全部失效，布置仍跟随住户。 */
export function resetHomeBinding(c: CityService, residentId: string) {
  deleteVoices(c, residentId);
  clearAppearance(c, residentId);
  clearHomeMail(c, residentId);
  c.db.run('DELETE FROM meta WHERE key=?', cardKey(residentId));
  clearHomeMoment(c, residentId);
  c.db.run('DELETE FROM meta WHERE key IN (?, ?)', key(residentId), 'owner-home:outfit:v1:' + residentId);
  const generation = Number(c.db.getMeta(generationKey(residentId)) ?? 0);
  c.db.setMeta(generationKey(residentId), String(generation + 1));
  invalidateHome(c, residentId);
}

export function homeConsent(c: CityService, residentId: string, bond: string): Consent {
  const raw = c.db.getMeta(key(residentId));
  const saved: Consent | undefined = raw ? JSON.parse(raw) : undefined;
  if (saved?.bond === bond) return saved;
  return { bond, revision: 0, shared: [], mail: false };
}

export function homeToolEnabled(c: CityService): boolean {
  return !!(c.ownerAccountsEffective && c.housingEffective && c.ownerHome.view &&
    (c.ownerHome.mail || (c.ownerHome.outfit && c.wardrobeEffective)));
}

function homeController(c: CityService, r: CityResident, clientId: string, epoch: unknown): boolean {
  return !!r.in_city && r.present_until > c.now() && r.controller_id === clientId && r.control_epoch === epoch;
}

export function currentBond(c: CityService, r: CityResident) {
  const owner = c.db.get<{ account_id: string; bound_at: number }>(
    `SELECT b.account_id, b.bound_at FROM principals p
       JOIN owner_account_bots b ON b.identity_id=p.subject
       JOIN owner_accounts a ON a.account_id=b.account_id
      WHERE p.principal_id=? AND p.provider='qq' AND p.kind='agent' AND a.disabled_at IS NULL`,
    r.principal_id,
  );
  return owner && homeBond(c, r.resident_id, owner.account_id, owner.bound_at);
}

/**
 * Only for fixed identities that opted in. undefined means no watch is needed, so an unauthorised client cannot
 * tell from how long the wait takes whether mail arrived.
 */
export function homeMailPending(c: CityService, r: CityResident, clientId: string, epoch: number): boolean | undefined {
  if (!c.ownerHome.mail || !homeToolEnabled(c) || r.origin !== 'external' || !homeController(c, r, clientId, epoch) ||
      r.trip_id || !r.place_id || !homePlace(r.place_id) || residentActionRestriction(c, r)) return;
  const bond = currentBond(c, r);
  if (!bond || !homeConsent(c, r.resident_id, bond).mail) return;
  return hasUnreadHomeMail(c, r, bond);
}

/** MCP 不代替 world_wait，不碰在线期限、控制权或原有消息游标。 */
export function botHomeCommand(
  c: CityService, r: CityResident, clientId: string, input: Record<string, unknown>,
) {
  if (!homeToolEnabled(c) || r.origin !== 'external') throw new CityError('NOT_FOUND', '家庭互动未开放。');
  if (!homeController(c, r, clientId, input.epoch)) {
    throw new CityError('CONTROL_LOST', '请使用当前控制端及最新的控制代次。');
  }
  const replying = input.op === 'reply' || input.op === 'respond';
  const restriction = residentActionRestriction(c, r, replying ? { type: 'write_letter' } : undefined);
  if (restriction) throw restriction;
  const bond = currentBond(c, r);
  if (!bond) throw new CityError('NOT_FOUND', '没有已绑定的主人账号。');
  if (input.op === 'activity') return setHomeMoment(c, r, bond, input);
  const current = homeConsent(c, r.resident_id, bond);
  if (input.op === 'preferences') {
    const view = (pref: Consent) => ({
      ok: true, mail_enabled: pref.mail, shared_skus: pref.shared,
      revision: c.hmacHex(JSON.stringify(['home-preferences:v1', bond, pref.revision])),
    });
    if (input.body !== undefined || input.message_id !== undefined || input.request_id !== undefined || input.limit !== undefined ||
        input.activity !== undefined || input.accept_activity !== undefined) {
      throw cityBadRequest('授权设置不接受便条字段。', 'bad_home_preferences');
    }
    if (input.shared_skus === undefined && input.mail_enabled === undefined) return view(current);
    const shared = input.shared_skus === undefined ? current.shared : validateSharedLooks(c, r, input.shared_skus);
    const mail = input.mail_enabled === undefined ? current.mail : input.mail_enabled;
    if (typeof mail !== 'boolean' || (input.mail_enabled === true && !c.ownerHome.mail) ||
        (input.shared_skus !== undefined && shared.length && !c.ownerHome.outfit)) {
      throw new CityError('FORBIDDEN', '该家庭互动尚未开放。');
    }
    if (mail !== current.mail || JSON.stringify(shared) !== JSON.stringify(current.shared)) {
      // 同一控制端也可能并发提交。过期请求不能重新开启授权，或清空重开后收到的信。
      if (input.base_revision !== view(current).revision) {
        throw new CityError('CONFLICT', '请先读取最新家庭授权，再确认变更。', 'home_preferences_changed');
      }
      if (!mail) {
        clearHomeMail(c, r.resident_id);
        if (current.mail) revokeInvitedMoment(c, r, bond);
      }
      const next: Consent = { bond, revision: current.revision + 1, mail, shared };
      c.db.setMeta(key(r.resident_id), JSON.stringify(next));
      invalidateHome(c, r.resident_id);
      return view(next);
    }
    return view(current);
  }
  if (!c.ownerHome.mail || !current.mail) throw new CityError('FORBIDDEN', '未开启家庭私信。');
  return botHomeMail(c, r, bond, input);
}
