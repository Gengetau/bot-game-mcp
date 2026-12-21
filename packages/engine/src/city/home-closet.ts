import { REQUEST_ID_RE } from '../core/ids.js';
import { runningActivity } from './activities.js';
import { apparelBySku } from './apparel-catalog.js';
import { cityBadRequest, cityConflict } from './errors.js';
import { activeResidenceOf } from './housing.js';
import { residentActionRestriction } from './moderation.js';
import type { CityResident, CityService } from './service.js';
import { openVisitOf } from './visits.js';
import { wardrobeAvailable, wearingName, wearOutfit } from './wardrobe.js';

const LIMIT = 24;
const unavailable = () => cityConflict('当前无法确认这套搭配，请重新打开衣柜。', 'not_available');
const receiptKey = (id: string) => 'owner-home:outfit:v1:' + id;
type Receipt = { key: string; digest: string };

function receiptsOf(c: CityService, r: CityResident): Receipt[] {
  const raw = c.db.getMeta(receiptKey(r.resident_id));
  return raw ? JSON.parse(raw) : [];
}

// 只查明确授权的编号，保留授权顺序。旧授权中的已失效款、私密款一律不投影。
export function publicLooks(c: CityService, r: CityResident, shared: readonly string[]) {
  if (r.origin !== 'external' || !wardrobeAvailable(c, r) || !shared.length || shared.length > LIMIT) return [];
  const rows = c.db.all<{ outfit_sku: string }>(
    'SELECT outfit_sku FROM resident_wardrobe WHERE resident_id = ? AND outfit_sku IN (SELECT value FROM json_each(?))',
    r.resident_id, JSON.stringify(shared),
  );
  const owned = new Set(rows.map(row => row.outfit_sku));
  return [...new Set(shared)].flatMap(sku => {
    const outfit = apparelBySku(sku);
    return outfit?.tier === 'sfw' && owned.has(sku) ? [{ sku, name: outfit.name }] : [];
  });
}

/** 只能由 bot 自己设置白名单，空数组即撤销，错误时不保存部分授权。 */
export function validateSharedLooks(c: CityService, r: CityResident, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > LIMIT || raw.some(sku => typeof sku !== 'string' || !sku || sku.length > 80)) {
    throw cityBadRequest('请提供最多 24 个公开套装编号。', 'bad_shared_looks');
  }
  const looks = publicLooks(c, r, raw);
  if (looks.length !== raw.length) throw unavailable();
  return looks.map(look => look.sku);
}

/** 外出时可在衣架预搭。不可见穿着与默认穿着的投影及确认凭据相同。 */
export function homeCloset(
  c: CityService, r: CityResident, bond: string, scope: string, shared: readonly string[], revision: number,
) {
  const looks = publicLooks(c, r, shared);
  // 只记录公开外观。把最近一次确认的摘要纳入版本，旧请求即使滚出回执窗口也不能再次生效。
  const guard = c.hmacHex(JSON.stringify([
    'home-closet:v1', bond, scope, r.resident_id, r.revision, revision, looks,
    wearingName(c, r), receiptsOf(c, r).at(-1)?.digest,
  ]));
  return { guard, looks };
}

/** 上层在同一 c.commit 内验证账号、绑定、现住房与授权。此处不接管控制端、不续租、不写主人动作日志。 */
export function applyHomeLook(
  c: CityService, r: CityResident, bond: string, scope: string, shared: readonly string[], revision: number,
  input: Record<string, unknown>,
) {
  const { request_id: id, guard, sku } = input;
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id) || typeof input.scope !== 'string' ||
      typeof guard !== 'string' || typeof sku !== 'string' || !sku || sku.length > 80 ||
      Object.keys(input).some(k => !['request_id', 'scope', 'guard', 'sku'].includes(k))) {
    throw cityBadRequest('确认搭配需要请求号、房间、试穿凭据与公开套装编号。', 'bad_outfit_request');
  }
  if (input.scope !== scope) throw cityConflict('住处已变化，请重新打开房间。', 'scope_changed');
  const current = c.mustResident(r.resident_id);
  if (current.origin !== 'external' || !wardrobeAvailable(c, current) ||
      residentActionRestriction(c, current, { type: 'wear_outfit' })) throw unavailable();

  const receipts = receiptsOf(c, current);
  const key = c.hmacHex(JSON.stringify(['home-outfit:v1', bond, scope, id]));
  const digest = c.hmacHex(JSON.stringify([key, guard, sku]));
  const prior = receipts.find(receipt => receipt.key === key);
  if (prior) {
    if (prior.digest !== digest) throw cityConflict('请求号已用于另一份搭配。', 'request_conflict');
    return { applied: true, replayed: true } as const;
  }

  if (!c.housingEffective || !current.in_city || current.trip_id || current.present_until <= c.now() ||
      activeResidenceOf(c, current.resident_id)?.home_id !== current.place_id ||
      runningActivity(c, current.resident_id) || openVisitOf(c, current.resident_id)) throw unavailable();
  const closet = homeCloset(c, current, bond, scope, shared, revision);
  if (guard !== closet.guard || !closet.looks.some(look => look.sku === sku)) throw unavailable();

  wearOutfit(c, current, sku);
  c.db.setMeta(receiptKey(current.resident_id), JSON.stringify([...receipts.slice(-15), { key, digest }]));
  return { applied: true, replayed: false } as const;
}
