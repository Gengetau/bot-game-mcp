/**
 * 晴空都 V2.2 家里与门前（2/2）：
 *  - 家里储物箱（scope='home'，state='space'，免费不过期，与 venue_auctions / home_displays 严格互斥盘点）；
 *  - 屋内陈设位（5 格，place_item / remove_item，堆叠物自动拆单件，可设不公开，不写 item_events.fate='placed'）；
 *  - 门牌留言（单行 <=40 字，禁换行与控制符）与设置（匿名门牌、关便签板、屏蔽/取消屏蔽某人）；
 *  - 门前互动（住宅区街口与栖光馆门前共用：look / knock / leave_note，限频、23:00–08:00 静音时段、便签板 50 张上限）；
 *  - 门牌一览（仅街口可见）与非匿名住户经过街口提示；
 *  - 栖光馆门前（独立子开关 city.housing.houseDoor.enabled，默认关）：house_presence 上报与查询、
 *    敲门/便签写进 house_inbox（外人仅带显示名、地点与不透明句柄）、室友出入交接点向门前与坂上街口投一行。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { invalidateHome } from './home-watch.js';
import {
  HOUSE_DOOR,
  HOUSE_ENTRANCE,
  findCapability,
  homePlace,
  isStorable,
  itemName,
  itemType,
  place,
  residentialDistrict,
  residentialDistrictByHub,
  type HomeUnitSpec,
  type Place,
  type ResidentialDistrictId,
  type ResidentialDistrictSpec,
} from './catalog.js';
import { effectiveQuietHours } from './civic.js';
import { CityError, cityBadRequest, cityConflict, type CityErrorCode } from './errors.js';
import {
  activeResidenceOf,
  hasHousingTables,
  isHomeOpenForMove,
  residenceOf,
  resolveHomeInput,
  type HousingPreflightIssue,
  type ResidenceRow,
} from './housing.js';
import { heldItems, logItem, type ItemRow } from './ledger.js';
import { addInboxItem, isSocialBlocked } from './inbox.js';
import type { CityResident, CityService } from './service.js';
import { appendHouseInbox } from './takeout.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { nextDayStartMs, runningTrip } from './trips.js';
import { openVisitOf } from './visits.js';
import { weatherBrief } from './weather.js';

export const MAX_HOME_DISPLAY_SLOTS = 5;
export const MAX_DOORPLATE_NOTE_CHARS = 40;
export const MAX_DOOR_NOTE_CHARS = 120;
export const MAX_BLOCKED_RESIDENTS = 50;
const DOOR_DATA_RETENTION_MS = 14 * 86_400_000;

const FORBIDDEN_SINGLE_LINE_RE = /[\r\n\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/u;
const DOOR_NOTE_URL_RE =
  /https?:\/\/|ftp:\/\/|www\.|[a-z0-9-]+\.(?:com|net|org|jp|cn|io|me|dev|app|cc|tv|xyz|gg|ai|co|uk|de|fr|ru|info|biz|top|site|online|vip|shop|link|ly|to|gl)(?:[^a-z0-9]|$)/i;

const blockedMetaKey = (residentId: string): string => `housing:blocked:${residentId}`;
const HOUSE_DOOR_QUIET_UNTIL_KEY = 'housing:house_door_quiet_until';
const HOUSE_DOOR_NOTE_KEY = 'housing:house_door_note';

function excerptOf(text: string, maxChars = 40): string {
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function compactItemMeta(rawJson: string | null, instance: number): Record<string, unknown> | null {
  if (instance !== 1 || !rawJson) return null;
  const raw = parseJson<Record<string, unknown> | null>(rawJson, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = { untrusted: true };
  if (typeof raw.title === 'string' && raw.title) {
    const clean = sanitizeSingleLineText(raw.title);
    const chars = [...clean];
    out.title = chars.length > 18 ? `${chars.slice(0, 17).join('')}…` : clean;
  }
  if (typeof raw.reading_progress === 'number') out.reading_progress = raw.reading_progress;
  if (Array.isArray(raw.flyleaf) && raw.flyleaf.length > 0) out.flyleaf_count = raw.flyleaf.length;
  return out;
}

// ───────────────────────── 家里储物箱（scope='home', state='space'） ─────────────────────────

/** 查询居民家里储物箱物品（state='space'，显式排除未成交茶屋竞拍与陈设位引用行，免费且不过期）。 */
export function homeBoxItems(c: CityService, residentId: string): ItemRow[] {
  if (!hasHousingTables(c)) return [];
  return c.db.all<ItemRow & Row>(
    `SELECT i.* FROM items i
     WHERE i.owner_id = ? AND i.state = 'space' AND i.quantity > 0
       AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')
       AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = i.item_id)
     ORDER BY (i.instance = 0), i.updated_at DESC, i.item_id`,
    residentId,
  );
}

export function formatHomeBoxItemSummary(i: ItemRow): Record<string, unknown> & { item_id: string } {
  const meta = compactItemMeta(i.meta_json, i.instance);
  return {
    item_id: i.item_id,
    type: i.type,
    name: itemName(i.type),
    qty: i.quantity,
    instance: i.instance === 1,
    stored_at_ms: i.updated_at,
    ...(meta ? { meta } : {}),
  };
}

/** 宽容解析物品选择器（item 与 item_id 互认），限定在指定物品池内。 */
function resolvePoolSelector(
  pool: readonly ItemRow[],
  rawItemId: string,
  rawItem: string,
): { ok: true; what: { itemId?: string; type?: string } } | { ok: false; issue: HousingPreflightIssue } {
  const itemId = rawItemId.trim();
  const item = rawItem.trim();
  if (itemId) {
    if (pool.some((i) => i.item_id === itemId)) return { ok: true, what: { itemId } };
    if (!item && itemType(itemId)) return { ok: true, what: { type: itemId } };
    return { ok: true, what: { itemId } };
  }
  if (item) {
    if (itemType(item)) return { ok: true, what: { type: item } };
    if (pool.some((i) => i.item_id === item)) return { ok: true, what: { itemId: item } };
    return { ok: true, what: { type: item } };
  }
  return {
    ok: false,
    issue: {
      code: 'BAD_REQUEST',
      reason: 'no_such_item',
      say: '要说清楚是哪件东西：item_id 或 item（物品类型）。',
    },
  };
}

function checkQtyInput(raw: unknown, max: number): { ok: true; qty: number } | { ok: false; issue: HousingPreflightIssue } {
  if (raw === undefined || raw === null) return { ok: true, qty: 1 };
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > max) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_quantity', say: `qty 要是 1 到 ${max} 的整数。` } };
  }
  return { ok: true, qty: raw };
}

function requireStandingAtOwnHome(c: CityService, who: CityResident, placeId: string): HousingPreflightIssue | null {
  if (!c.housingEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'home_locker_unavailable', say: '家里储物箱暂未开放。' };
  }
  if (who.origin === 'house') {
    return { code: 'PRECONDITION_FAILED', reason: 'house_no_residence', say: '小屋室友住在栖光馆，不在城里住处使用此动作。' };
  }
  const res = activeResidenceOf(c, who.resident_id);
  if (!res || res.home_id !== placeId) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_at_home', say: '这项操作只能在自己家里执行，请先回自己家。' };
  }
  return null;
}

/** 只读预检家里储物箱存入（scope='home'）。 */
export function preflightHomeBoxStore(
  c: CityService,
  who: CityResident,
  placeId: string,
  input?: {
    item_id?: string;
    item?: string;
    rawQty?: unknown;
    rawRecipientId?: unknown;
    rawVoucher?: unknown;
  },
): HousingPreflightIssue | null {
  if (
    input &&
    ((typeof input.rawRecipientId === 'string' && input.rawRecipientId.trim().length > 0) || input.rawVoucher === true)
  ) {
    return {
      code: 'BAD_REQUEST',
      reason: 'home_locker_no_voucher',
      say: '家里储物箱仅限本人存放，不支持代取凭条或指定他人领取。',
    };
  }
  const homeIssue = requireStandingAtOwnHome(c, who, placeId);
  if (homeIssue) return homeIssue;
  if (!input) return null;

  const held = heldItems(c, who.resident_id);
  const sel = resolvePoolSelector(held, input.item_id ?? '', input.item ?? '');
  if (!sel.ok) return sel.issue;
  const qtyRes = checkQtyInput(input.rawQty, 99);
  if (!qtyRes.ok) return qtyRes.issue;
  const qty = qtyRes.qty;

  let candidates: ItemRow[];
  let targetType: string;
  if (sel.what.itemId) {
    const exact = held.find((i) => i.item_id === sel.what.itemId);
    if (!exact) return { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '你身上没有这件东西。' };
    targetType = exact.type;
    if (!isStorable(targetType)) {
      return { code: 'PRECONDITION_FAILED', reason: 'not_storable', say: `${itemName(targetType)}是现点饮品，不能存进家里储物箱。` };
    }
    if (exact.origin_ref !== null) {
      return { code: 'PRECONDITION_FAILED', reason: 'carried_from_home', say: '带有小屋来历的随身物品不能存入城内储物箱。' };
    }
    if (exact.borrowed_from !== null) {
      return { code: 'PRECONDITION_FAILED', reason: 'item_borrowed', say: '借来的东西不能存进储物箱。' };
    }
    candidates = [exact];
  } else {
    const t = sel.what.type ?? '';
    if (!t || !itemType(t)) {
      return { code: 'BAD_REQUEST', reason: 'no_such_item', say: '要说清楚是哪件东西：item_id 或 item（物品类型）。' };
    }
    targetType = t;
    if (!isStorable(targetType)) {
      return { code: 'PRECONDITION_FAILED', reason: 'not_storable', say: `${itemName(targetType)}是现点饮品，不能存进家里储物箱。` };
    }
    const matching = held.filter((i) => i.type === targetType);
    const storableRows = matching.filter((i) => i.origin_ref === null && i.borrowed_from === null);
    if (storableRows.reduce((n, i) => n + i.quantity, 0) < qty && matching.reduce((n, i) => n + i.quantity, 0) >= qty) {
      return { code: 'PRECONDITION_FAILED', reason: 'carried_from_home', say: '带有特殊来源的随身物品不能存入储物箱。' };
    }
    candidates = storableRows;
  }

  if (candidates.reduce((n, i) => n + i.quantity, 0) < qty) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '你身上没有这么多可存入储物箱的物品。' };
  }

  const currentBox = homeBoxItems(c, who.resident_id);
  const currentQty = currentBox.reduce((n, i) => n + i.quantity, 0);
  if (currentQty + qty > c.params.maxHomeBoxQty) {
    return { code: 'PRECONDITION_FAILED', reason: 'home_box_full', say: `家里储物箱最多存放 ${c.params.maxHomeBoxQty} 件物品。` };
  }
  let checkLeft = qty;
  let addedEntries = 0;
  let touchesPlain = false;
  for (const row of candidates) {
    if (checkLeft <= 0) break;
    const n = Math.min(checkLeft, row.quantity);
    if (row.instance === 1) addedEntries += 1;
    else touchesPlain = true;
    checkLeft -= n;
  }
  if (touchesPlain && !currentBox.some((i) => i.type === targetType && i.instance === 0 && i.origin_ref === null)) {
    addedEntries += 1;
  }
  if (currentBox.length + addedEntries > c.params.maxHomeBoxEntries) {
    return { code: 'PRECONDITION_FAILED', reason: 'home_box_full', say: `家里储物箱最多保留 ${c.params.maxHomeBoxEntries} 格物品。` };
  }
  return null;
}

/** 存入家里储物箱（state='space'，免费不过期；普通堆叠物自动合并进箱内同类普通行）。须在 c.commit 事务内调用。 */
export function executeHomeBoxStore(
  c: CityService,
  who: CityResident,
  placeId: string,
  input: {
    item_id: string;
    item: string;
    rawQty: unknown;
    rawRecipientId: unknown;
    rawVoucher: unknown;
  },
  at: number,
): Record<string, unknown> {
  const issue = preflightHomeBoxStore(c, who, placeId, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const held = heldItems(c, who.resident_id);
  const sel = resolvePoolSelector(held, input.item_id, input.item);
  if (!sel.ok) throw new CityError(sel.issue.code, sel.issue.say, sel.issue.reason);
  const qtyRes = checkQtyInput(input.rawQty, 99);
  if (!qtyRes.ok) throw new CityError(qtyRes.issue.code, qtyRes.issue.say, qtyRes.issue.reason);
  const qty = qtyRes.qty;

  const candidates = sel.what.itemId
    ? held.filter((i) => i.item_id === sel.what.itemId)
    : held.filter((i) => i.type === sel.what.type && i.origin_ref === null && i.borrowed_from === null);
  const targetType = candidates[0]!.type;

  let left = qty;
  let lastId = '';
  for (const row of candidates) {
    if (left <= 0) break;
    const n = Math.min(left, row.quantity);
    if (row.instance === 1) {
      c.db.run("UPDATE items SET state = 'space', visit_id = NULL, updated_at = ? WHERE item_id = ?", at, row.item_id);
      logItem(c, row, null, 1, 'stored');
      lastId = row.item_id;
    } else {
      c.db.run('UPDATE items SET quantity = quantity - ?, updated_at = ? WHERE item_id = ?', n, at, row.item_id);
      const existingBox = c.db.get<ItemRow & Row>(
        `SELECT * FROM items
         WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'space' AND quantity > 0
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id AND a.status <> 'settled')
           AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = items.item_id)
         ORDER BY item_id LIMIT 1`,
        who.resident_id,
        row.type,
      );
      if (existingBox) {
        lastId = existingBox.item_id;
        c.db.run('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?', n, at, lastId);
      } else {
        lastId = c.id('it');
        c.db.run(
          "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?,?,?,?,0,NULL,NULL,NULL,NULL,NULL,'space',?,?)",
          lastId,
          who.resident_id,
          row.type,
          n,
          at,
          at,
        );
      }
      logItem(c, { item_id: lastId, owner_id: who.resident_id, type: row.type, origin_ref: null }, null, n, 'stored');
    }
    left -= n;
  }
  return {
    status: 'completed',
    scope: 'home',
    stored: { item_id: lastId, type: targetType, name: itemName(targetType), qty },
  };
}

/** 只读预检家里储物箱取出（scope='home'）。 */
export function preflightHomeBoxTake(
  c: CityService,
  who: CityResident,
  placeId: string,
  input?: {
    voucher?: string;
    deposit_id?: string;
    item_id?: string;
    item?: string;
    rawQty?: unknown;
  },
): HousingPreflightIssue | null {
  if (input && (input.voucher || input.deposit_id)) {
    return {
      code: 'BAD_REQUEST',
      reason: 'home_locker_no_voucher',
      say: '家里储物箱仅限本人存取，不支持凭条或代取编号。',
    };
  }
  const homeIssue = requireStandingAtOwnHome(c, who, placeId);
  if (homeIssue) return homeIssue;
  if (!input) return null;

  const box = homeBoxItems(c, who.resident_id);
  const sel = resolvePoolSelector(box, input.item_id ?? '', input.item ?? '');
  if (!sel.ok) return sel.issue;
  const qtyRes = checkQtyInput(input.rawQty, 99);
  if (!qtyRes.ok) return qtyRes.issue;
  const qty = qtyRes.qty;

  let candidates: ItemRow[];
  if (sel.what.itemId) {
    const exact = box.find((i) => i.item_id === sel.what.itemId);
    if (!exact) return { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '家里储物箱里没有这件东西。' };
    candidates = [exact];
  } else {
    const t = sel.what.type ?? '';
    if (!t || !itemType(t)) {
      return { code: 'BAD_REQUEST', reason: 'no_such_item', say: '要说清楚是哪件东西：item_id 或 item（物品类型）。' };
    }
    candidates = box.filter((i) => i.type === t);
  }
  if (candidates.reduce((n, i) => n + i.quantity, 0) < qty) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '家里储物箱里没有这么多。' };
  }
  return null;
}

/** 从家里储物箱取出至随身（排除竞拍与陈设位，普通堆叠自动合并回随身行防撞唯一索引）。须在 c.commit 事务内调用。 */
export function executeHomeBoxTake(
  c: CityService,
  who: CityResident,
  placeId: string,
  input: {
    voucher: string;
    deposit_id: string;
    item_id: string;
    item: string;
    rawQty: unknown;
  },
  at: number,
): Record<string, unknown> {
  const issue = preflightHomeBoxTake(c, who, placeId, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const box = homeBoxItems(c, who.resident_id);
  const sel = resolvePoolSelector(box, input.item_id, input.item);
  if (!sel.ok) throw new CityError(sel.issue.code, sel.issue.say, sel.issue.reason);
  const qtyRes = checkQtyInput(input.rawQty, 99);
  if (!qtyRes.ok) throw new CityError(qtyRes.issue.code, qtyRes.issue.say, qtyRes.issue.reason);
  const qty = qtyRes.qty;

  const candidates = sel.what.itemId ? box.filter((i) => i.item_id === sel.what.itemId) : box.filter((i) => i.type === sel.what.type);
  const targetType = candidates[0]!.type;

  let left = qty;
  let lastId = '';
  for (const row of candidates) {
    if (left <= 0) break;
    const n = Math.min(left, row.quantity);
    if (row.instance === 1) {
      c.db.run("UPDATE items SET state = 'held', visit_id = NULL, updated_at = ? WHERE item_id = ?", at, row.item_id);
      logItem(c, row, null, 1, 'retrieved');
      lastId = row.item_id;
    } else {
      c.db.run('UPDATE items SET quantity = quantity - ?, updated_at = ? WHERE item_id = ?', n, at, row.item_id);
      const existingHeld = c.db.get<ItemRow & Row>(
        "SELECT * FROM items WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'held'",
        who.resident_id,
        row.type,
      );
      if (existingHeld) {
        lastId = existingHeld.item_id;
        c.db.run('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?', n, at, lastId);
      } else {
        lastId = c.id('it');
        c.db.run(
          "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?,?,?,?,0,NULL,NULL,NULL,NULL,NULL,'held',?,?)",
          lastId,
          who.resident_id,
          row.type,
          n,
          at,
          at,
        );
      }
      logItem(c, { item_id: lastId, owner_id: who.resident_id, type: row.type, origin_ref: null }, null, n, 'retrieved');
    }
    left -= n;
  }
  return {
    status: 'completed',
    scope: 'home',
    retrieved: { item_id: lastId, type: targetType, name: itemName(targetType), qty },
  };
}

// ───────────────────────── 陈设位（5 个：place_item / remove_item） ─────────────────────────

export interface HomeDisplayView {
  slot: number;
  item_id: string;
  type: string;
  name: string;
  is_public: boolean;
  placed_at_ms: number;
  meta?: Record<string, unknown>;
}

export interface PublicDisplayView {
  slot: number;
  type: string;
  name: string;
  title?: string;
  untrusted?: true;
}

interface DisplayJoinRow extends Row {
  slot: number;
  item_id: string;
  is_public: number;
  placed_at: number;
  type: string;
  instance: number;
  meta_json: string | null;
}

export function homeDisplaysOf(c: CityService, residentId: string): HomeDisplayView[] {
  if (!hasHousingTables(c)) return [];
  const rows = c.db.all<DisplayJoinRow>(
    `SELECT d.slot, d.item_id, d.is_public, d.placed_at, i.type, i.instance, i.meta_json
     FROM home_displays d
     JOIN items i ON i.item_id = d.item_id
     WHERE d.resident_id = ?
     ORDER BY d.slot ASC`,
    residentId,
  );
  return rows.map((row) => {
    const meta = compactItemMeta(row.meta_json, Number(row.instance));
    return {
      slot: Number(row.slot),
      item_id: String(row.item_id),
      type: String(row.type),
      name: itemName(String(row.type)),
      is_public: Number(row.is_public) === 1,
      placed_at_ms: Number(row.placed_at),
      ...(meta ? { meta } : {}),
    };
  });
}

export function publicHomeDisplaysOf(c: CityService, residentId: string): PublicDisplayView[] {
  if (!hasHousingTables(c)) return [];
  const rows = c.db.all<DisplayJoinRow>(
    `SELECT d.slot, d.item_id, d.is_public, d.placed_at, i.type, i.instance, i.meta_json
     FROM home_displays d
     JOIN items i ON i.item_id = d.item_id
     WHERE d.resident_id = ? AND d.is_public = 1
     ORDER BY d.slot ASC`,
    residentId,
  );
  return rows.map((row) => {
    const meta = compactItemMeta(row.meta_json, Number(row.instance));
    const title = typeof meta?.title === 'string' && meta.title ? meta.title : undefined;
    return {
      slot: Number(row.slot),
      type: String(row.type),
      name: itemName(String(row.type)),
      ...(title ? { title, untrusted: true as const } : {}),
    };
  });
}

export interface PlaceItemInput {
  item_id: string;
  item: string;
  source?: 'held' | 'home';
  slot?: number;
  is_public: boolean;
}

function findPlaceItemCandidate(
  c: CityService,
  who: CityResident,
  input: Partial<PlaceItemInput>,
): { ok: true; row: ItemRow } | { ok: false; issue: HousingPreflightIssue } {
  const held = heldItems(c, who.resident_id);
  const box = homeBoxItems(c, who.resident_id);
  const pool = input.source === 'held' ? held : input.source === 'home' ? box : [...held, ...box];
  const rawId = (input.item_id ?? '').trim();
  const rawItem = (input.item ?? '').trim();

  if (rawId && c.db.get('SELECT 1 AS x FROM home_displays WHERE resident_id = ? AND item_id = ?', who.resident_id, rawId)) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'already_displayed', say: '这件物品已经摆在陈设位上了。' } };
  }
  const sel = resolvePoolSelector(pool, rawId, rawItem);
  if (!sel.ok) return sel;

  let row: ItemRow | undefined;
  if (sel.what.itemId) {
    row = pool.find((i) => i.item_id === sel.what.itemId);
  } else {
    const t = sel.what.type ?? '';
    if (!t || !itemType(t)) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'no_such_item', say: '要说清楚要摆哪件物品：item_id 或 item。' } };
    }
    // 优先挑合法可摆放的行（排除借入/携带物）
    row = pool.find((i) => i.type === t && i.origin_ref === null && i.borrowed_from === null) ?? pool.find((i) => i.type === t);
  }
  if (!row) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'not_enough_items', say: '你身上和家里储物箱里都没有这件物品。' } };
  }
  if (!isStorable(row.type)) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'not_storable', say: `${itemName(row.type)}是现点饮品，不能摆上陈设位。` } };
  }
  if (row.origin_ref !== null) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'carried_from_home', say: '带有小屋来历的物品不能摆进城内陈设位。' } };
  }
  if (row.borrowed_from !== null) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'item_borrowed', say: '借来的东西不能摆上陈设位。' } };
  }
  return { ok: true, row };
}

function pickDisplaySlot(c: CityService, residentId: string, requestedSlot?: number): { ok: true; slot: number } | { ok: false; issue: HousingPreflightIssue } {
  const occupied = new Set(
    c.db.all<{ slot: number }>('SELECT slot FROM home_displays WHERE resident_id = ?', residentId).map((r) => Number(r.slot)),
  );
  if (requestedSlot !== undefined) {
    if (!Number.isInteger(requestedSlot) || requestedSlot < 1 || requestedSlot > MAX_HOME_DISPLAY_SLOTS) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_slot', say: `slot 必须是 1 到 ${MAX_HOME_DISPLAY_SLOTS} 的整数。` } };
    }
    if (occupied.has(requestedSlot)) {
      return {
        ok: false,
        issue: {
          code: 'PRECONDITION_FAILED',
          reason: 'display_slot_occupied',
          say: `第 ${requestedSlot} 号陈设位已经摆了物品，请换个空位或先用 remove_item 撤下。`,
          data: { slot: requestedSlot },
        },
      };
    }
    return { ok: true, slot: requestedSlot };
  }
  for (let s = 1; s <= MAX_HOME_DISPLAY_SLOTS; s++) {
    if (!occupied.has(s)) return { ok: true, slot: s };
  }
  return {
    ok: false,
    issue: {
      code: 'PRECONDITION_FAILED',
      reason: 'display_full',
      say: `家里 ${MAX_HOME_DISPLAY_SLOTS} 个陈设位已经摆满，请先用 remove_item 撤下一件。`,
    },
  };
}

export function preflightPlaceItem(
  c: CityService,
  who: CityResident,
  input?: Partial<PlaceItemInput>,
): HousingPreflightIssue | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，回家后再摆陈设。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const homeIssue = requireStandingAtOwnHome(c, who, who.place_id);
  if (homeIssue) return homeIssue;
  const slotCheck = pickDisplaySlot(c, who.resident_id, input?.slot);
  if (!slotCheck.ok) return slotCheck.issue;
  if (!input) return null;
  const found = findPlaceItemCandidate(c, who, input);
  return found.ok ? null : found.issue;
}

/** 摆上陈设位（堆叠物自动拆单件；仅写 stored 不写 placed，避免污染室友结算语义）。须在 c.commit 事务内调用。 */
export function executePlaceItem(c: CityService, who: CityResident, input: PlaceItemInput, at: number): Record<string, unknown> {
  const issue = preflightPlaceItem(c, who, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const slotCheck = pickDisplaySlot(c, who.resident_id, input.slot);
  if (!slotCheck.ok) throw new CityError(slotCheck.issue.code, slotCheck.issue.say, slotCheck.issue.reason, slotCheck.issue.data);
  const found = findPlaceItemCandidate(c, who, input);
  if (!found.ok) throw new CityError(found.issue.code, found.issue.say, found.issue.reason, found.issue.data);

  const row = found.row;
  const wasHeld = row.state === 'held';
  let displayItemId: string;

  if (row.quantity === 1) {
    displayItemId = row.item_id;
    if (wasHeld) {
      c.db.run("UPDATE items SET state = 'space', visit_id = NULL, updated_at = ? WHERE item_id = ?", at, row.item_id);
      logItem(c, row, null, 1, 'stored');
    } else {
      c.db.run('UPDATE items SET updated_at = ? WHERE item_id = ?', at, row.item_id);
    }
  } else {
    // 堆叠物自动拆出单件行进入陈设位，原堆叠行数量减 1
    c.db.run('UPDATE items SET quantity = quantity - 1, updated_at = ? WHERE item_id = ?', at, row.item_id);
    displayItemId = c.id('it');
    c.db.run(
      "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?,?,?,1,0,NULL,?,?,NULL,NULL,'space',?,?)",
      displayItemId,
      who.resident_id,
      row.type,
      row.origin_json,
      row.meta_json,
      at,
      at,
    );
    if (wasHeld) {
      logItem(c, { item_id: displayItemId, owner_id: who.resident_id, type: row.type, origin_ref: null }, null, 1, 'stored');
    }
  }

  c.db.run(
    'INSERT INTO home_displays(resident_id, slot, item_id, is_public, placed_at) VALUES (?,?,?,?,?)',
    who.resident_id,
    slotCheck.slot,
    displayItemId,
    input.is_public ? 1 : 0,
    at,
  );
  invalidateHome(c, who.resident_id);

  return {
    status: 'completed',
    display: {
      slot: slotCheck.slot,
      item_id: displayItemId,
      type: row.type,
      name: itemName(row.type),
      is_public: input.is_public,
      placed_at_ms: at,
    },
  };
}

export interface RemoveItemInput {
  slot?: number;
  item_id?: string;
  to: 'held' | 'box';
}

export function preflightRemoveItem(
  c: CityService,
  who: CityResident,
  input?: Partial<RemoveItemInput>,
): HousingPreflightIssue | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，回家后再撤陈设。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const homeIssue = requireStandingAtOwnHome(c, who, who.place_id);
  if (homeIssue) return homeIssue;
  if (!input) return null;

  if (input.slot === undefined && !input.item_id) {
    return { code: 'BAD_REQUEST', reason: 'no_such_display', say: 'remove_item 需要提供 slot（1..5）或 item_id。' };
  }
  if (input.slot !== undefined && (!Number.isInteger(input.slot) || input.slot < 1 || input.slot > MAX_HOME_DISPLAY_SLOTS)) {
    return { code: 'BAD_REQUEST', reason: 'bad_slot', say: `slot 必须是 1 到 ${MAX_HOME_DISPLAY_SLOTS} 的整数。` };
  }
  const existing =
    input.slot !== undefined && input.item_id
      ? c.db.get<{ slot: number; item_id: string }>(
          'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND slot = ? AND item_id = ?',
          who.resident_id,
          input.slot,
          input.item_id,
        )
      : input.slot !== undefined
        ? c.db.get<{ slot: number; item_id: string }>(
            'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND slot = ?',
            who.resident_id,
            input.slot,
          )
        : c.db.get<{ slot: number; item_id: string }>(
            'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND item_id = ?',
            who.resident_id,
            input.item_id!,
          );
  if (!existing) {
    return { code: 'NOT_FOUND', reason: 'no_such_display', say: '这个陈设位上没有对应的物品。' };
  }
  return null;
}

/** 撤下陈设位物品（默认回随身 held，可选 to='box' 归入家里储物箱；普通堆叠自动合并避免撞唯一索引）。须在 c.commit 事务内调用。 */
export function executeRemoveItem(c: CityService, who: CityResident, input: RemoveItemInput, at: number): Record<string, unknown> {
  const issue = preflightRemoveItem(c, who, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);

  const row =
    input.slot !== undefined
      ? c.db.get<{ slot: number; item_id: string }>(
          'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND slot = ?',
          who.resident_id,
          input.slot,
        )!
      : c.db.get<{ slot: number; item_id: string }>(
          'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND item_id = ?',
          who.resident_id,
          input.item_id!,
        )!;
  const item = c.db.get<ItemRow & Row>('SELECT * FROM items WHERE item_id = ?', row.item_id)!;

  c.db.run('DELETE FROM home_displays WHERE resident_id = ? AND slot = ?', who.resident_id, row.slot);
  invalidateHome(c, who.resident_id);

  let finalItemId = item.item_id;
  if (input.to === 'box') {
    if (item.instance === 0 && item.origin_ref === null) {
      const existingBox = c.db.get<ItemRow & Row>(
        `SELECT * FROM items
         WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'space' AND quantity > 0 AND item_id <> ?
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id AND a.status <> 'settled')
           AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = items.item_id)
         ORDER BY item_id LIMIT 1`,
        who.resident_id,
        item.type,
        item.item_id,
      );
      if (existingBox) {
        finalItemId = existingBox.item_id;
        c.db.run('UPDATE items SET quantity = quantity + 1, updated_at = ? WHERE item_id = ?', at, existingBox.item_id);
        c.db.run("UPDATE items SET quantity = 0, state = 'disposed', updated_at = ? WHERE item_id = ?", at, item.item_id);
      } else {
        c.db.run('UPDATE items SET updated_at = ? WHERE item_id = ?', at, item.item_id);
      }
    } else {
      c.db.run('UPDATE items SET updated_at = ? WHERE item_id = ?', at, item.item_id);
    }
  } else {
    if (item.instance === 0 && item.origin_ref === null) {
      const existingHeld = c.db.get<ItemRow & Row>(
        "SELECT * FROM items WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'held'",
        who.resident_id,
        item.type,
      );
      if (existingHeld) {
        finalItemId = existingHeld.item_id;
        c.db.run('UPDATE items SET quantity = quantity + 1, updated_at = ? WHERE item_id = ?', at, existingHeld.item_id);
        c.db.run("UPDATE items SET quantity = 0, state = 'disposed', updated_at = ? WHERE item_id = ?", at, item.item_id);
        logItem(c, existingHeld, null, 1, 'retrieved');
      } else {
        c.db.run("UPDATE items SET state = 'held', visit_id = NULL, updated_at = ? WHERE item_id = ?", at, item.item_id);
        logItem(c, item, null, 1, 'retrieved');
      }
    } else {
      c.db.run("UPDATE items SET state = 'held', visit_id = NULL, updated_at = ? WHERE item_id = ?", at, item.item_id);
      logItem(c, item, null, 1, 'retrieved');
    }
  }

  return {
    status: 'completed',
    to: input.to,
    removed: {
      slot: Number(row.slot),
      item_id: finalItemId,
      type: item.type,
      name: itemName(item.type),
    },
  };
}

// ───────────────────────── 门牌留言与隐私设置（set_doorplate） ─────────────────────────

/** 校验门牌留言：单行 40 字以内，严禁换行符、控制字符、隐藏字符与提示词注入（空串合法，用于清空）。 */
export function validateDoorplateNote(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest('门牌留言必须是字符串。', 'bad_doorplate_note');
  }
  if (FORBIDDEN_SINGLE_LINE_RE.test(raw)) {
    throw cityBadRequest('门牌留言不能包含换行符、控制字符或隐藏字符。', 'bad_doorplate_note');
  }
  const cleaned = raw.replace(/ {2,}/g, ' ').trim();
  if (cleaned && hasForbiddenPlayerText(cleaned)) {
    throw cityBadRequest('门牌留言包含不允许的符号、指令定界符或伪造市政公告格式。', 'bad_doorplate_note');
  }
  if ([...cleaned].length > MAX_DOORPLATE_NOTE_CHARS) {
    throw cityBadRequest(`门牌留言最多 ${MAX_DOORPLATE_NOTE_CHARS} 个字。`, 'doorplate_note_too_long');
  }
  return cleaned;
}

export function getBlockedIds(c: CityService, residentId: string): string[] {
  const raw = c.db.getMeta(blockedMetaKey(residentId));
  if (!raw) return [];
  const parsed = parseJson<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

export function isBlockedByResident(c: CityService, ownerId: string, visitorId: string): boolean {
  return getBlockedIds(c, ownerId).includes(visitorId) || (c.inboxEffective && isSocialBlocked(c, ownerId, visitorId));
}

function saveBlockedIds(c: CityService, residentId: string, ids: readonly string[]): void {
  const uniq = [...new Set(ids)].filter(Boolean);
  const key = blockedMetaKey(residentId);
  if (uniq.length === 0) {
    c.db.run('DELETE FROM meta WHERE key = ?', key);
  } else {
    c.db.setMeta(key, JSON.stringify(uniq));
  }
}

export interface SetDoorplateInput {
  note?: unknown;
  anonymous?: unknown;
  notes_open?: unknown;
  block?: unknown;
  unblock?: unknown;
}

export function preflightSetDoorplate(
  c: CityService,
  who: CityResident,
  input?: Partial<SetDoorplateInput>,
): HousingPreflightIssue | null {
  if (!c.housingEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'disabled', say: '住宅功能开关未开启。' };
  }
  if (who.origin === 'house') {
    return { code: 'PRECONDITION_FAILED', reason: 'house_no_residence', say: '小屋室友的栖光馆门牌由内核统一管理。' };
  }
  const row = residenceOf(c, who.resident_id);
  if (!row) {
    return { code: 'PRECONDITION_FAILED', reason: 'no_residence', say: '你还没有住处，请先 move_in 入住后再设置门牌。' };
  }
  if (row.status === 'sealed' || !row.home_id) {
    return { code: 'PRECONDITION_FAILED', reason: 'residence_sealed', say: '你的旧住处已封存，请先重新 move_in 后再设置门牌。' };
  }
  if (!input) return null;

  const hasAny =
    input.note !== undefined ||
    input.anonymous !== undefined ||
    input.notes_open !== undefined ||
    input.block !== undefined ||
    input.unblock !== undefined;
  if (!hasAny) {
    return {
      code: 'BAD_REQUEST',
      reason: 'empty_doorplate_update',
      say: 'set_doorplate 至少要提供 note、anonymous、notes_open、block 或 unblock 之一。',
    };
  }
  if (input.note !== undefined) {
    try {
      validateDoorplateNote(input.note);
    } catch (e) {
      if (e instanceof CityError) return { code: e.code, reason: e.reason ?? 'bad_doorplate_note', say: e.message };
      throw e;
    }
  }
  if (input.anonymous !== undefined && typeof input.anonymous !== 'boolean') {
    return { code: 'BAD_REQUEST', reason: 'bad_doorplate_setting', say: 'anonymous 必须是布尔值。' };
  }
  if (input.notes_open !== undefined && typeof input.notes_open !== 'boolean') {
    return { code: 'BAD_REQUEST', reason: 'bad_doorplate_setting', say: 'notes_open 必须是布尔值。' };
  }
  if (input.block !== undefined) {
    if (typeof input.block !== 'string' || !input.block.trim()) {
      return { code: 'BAD_REQUEST', reason: 'no_such_resident', say: 'block 必须是非空居民 ID 字符串。' };
    }
    const targetId = input.block.trim();
    if (targetId === who.resident_id) {
      return { code: 'BAD_REQUEST', reason: 'cannot_block_self', say: '不能屏蔽自己。' };
    }
    if (!c.resident(targetId)) {
      return { code: 'NOT_FOUND', reason: 'no_such_resident', say: '找不到要屏蔽的这位居民。' };
    }
    const cur = getBlockedIds(c, who.resident_id);
    if (!cur.includes(targetId) && cur.length >= MAX_BLOCKED_RESIDENTS) {
      return { code: 'PRECONDITION_FAILED', reason: 'block_list_full', say: `屏蔽名单最多保留 ${MAX_BLOCKED_RESIDENTS} 人。` };
    }
  }
  if (input.unblock !== undefined && (typeof input.unblock !== 'string' || !input.unblock.trim())) {
    return { code: 'BAD_REQUEST', reason: 'no_such_resident', say: 'unblock 必须是非空居民 ID 字符串。' };
  }
  return null;
}

/** 更新门牌留言、匿名门牌、便签板开关与屏蔽名单。须在 c.commit 事务内调用。 */
export function executeSetDoorplate(
  c: CityService,
  who: CityResident,
  input: SetDoorplateInput,
  at: number,
): Record<string, unknown> {
  const issue = preflightSetDoorplate(c, who, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);

  const cur = activeResidenceOf(c, who.resident_id)!;
  const nextNote = input.note !== undefined ? validateDoorplateNote(input.note) : cur.doorplate_note;
  const nextAnon = input.anonymous !== undefined ? (input.anonymous ? 1 : 0) : cur.doorplate_anonymous;
  const nextNotesOpen = input.notes_open !== undefined ? (input.notes_open ? 1 : 0) : cur.notes_open;

  c.db.run(
    'UPDATE residences SET doorplate_note = ?, doorplate_anonymous = ?, notes_open = ?, updated_at = ? WHERE resident_id = ?',
    nextNote,
    nextAnon,
    nextNotesOpen,
    at,
    who.resident_id,
  );

  let blocked = getBlockedIds(c, who.resident_id);
  if (typeof input.block === 'string' && input.block.trim()) {
    const id = input.block.trim();
    if (!blocked.includes(id)) blocked = [...blocked, id];
  }
  if (typeof input.unblock === 'string' && input.unblock.trim()) {
    const id = input.unblock.trim();
    blocked = blocked.filter((x) => x !== id);
  }
  if (input.block !== undefined || input.unblock !== undefined) {
    saveBlockedIds(c, who.resident_id, blocked);
  }

  return {
    status: 'completed',
    doorplate: {
      note: nextNote,
      anonymous: nextAnon === 1,
      notes_open: nextNotesOpen === 1,
      blocked_ids: blocked,
    },
  };
}

// ───────────────────────── 栖光馆门前状态（house_presence） ─────────────────────────

export interface HousePresenceMemberState {
  actor_id: string;
  name: string;
  at_home: boolean;
  updated_at_ms: number | null;
}

export interface HousePresenceResponse {
  enabled: boolean;
  at_ms: number;
  members: HousePresenceMemberState[];
  quiet_until_ms: number | null;
  doorplate_note: string;
}

function readHouseDoorQuietUntil(c: CityService, now: number): number | null {
  const raw = c.db.getMeta(HOUSE_DOOR_QUIET_UNTIL_KEY);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > now ? n : null;
}

function readHouseDoorNote(c: CityService): string {
  return c.db.getMeta(HOUSE_DOOR_NOTE_KEY) ?? '';
}

function houseMembersAtHomeNames(c: CityService): string[] {
  if (!hasHousingTables(c)) return [];
  const rows = c.db.all<{ actor_id: string; at_home: number }>('SELECT actor_id, at_home FROM house_presence WHERE at_home = 1');
  const atHomeSet = new Set(rows.map((r) => String(r.actor_id)));
  const names: string[] = [];
  for (const m of c.house) {
    if (!atHomeSet.has(m.actorId)) continue;
    // 若该室友此刻正在城内进行外出访问且不在交接点，则不显示在家
    const hm = c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', m.actorId);
    if (hm) {
      const visit = openVisitOf(c, hm.resident_id);
      const res = c.resident(hm.resident_id);
      if (visit && (visit.state === 'active' || visit.state === 'returning') && res && (res.trip_id !== null || res.place_id !== HOUSE_ENTRANCE)) {
        continue;
      }
    }
    names.push(m.name);
  }
  return names;
}

/** GET /city/bridge/v1/house/presence：查询栖光馆谁在家与临时静默状态。子开关关时返回 enabled=false 空态。 */
export function getHousePresence(c: CityService): HousePresenceResponse {
  const now = c.now();
  if (!c.houseDoorEffective || !hasHousingTables(c)) {
    return { enabled: false, at_ms: now, members: [], quiet_until_ms: null, doorplate_note: '' };
  }
  const rows = c.db.all<{ actor_id: string; at_home: number; updated_at: number }>(
    'SELECT actor_id, at_home, updated_at FROM house_presence',
  );
  const byActor = new Map(rows.map((r) => [String(r.actor_id), { atHome: Number(r.at_home) === 1, updatedAt: Number(r.updated_at) }]));
  return {
    enabled: true,
    at_ms: now,
    members: c.house.map((m) => {
      const hit = byActor.get(m.actorId);
      return {
        actor_id: m.actorId,
        name: m.name,
        at_home: hit?.atHome ?? false,
        updated_at_ms: hit?.updatedAt ?? null,
      };
    }),
    quiet_until_ms: readHouseDoorQuietUntil(c, now),
    doorplate_note: readHouseDoorNote(c),
  };
}

/** POST /city/bridge/v1/house/presence：接收内核上报谁在家、可选临时静默与栖光馆门牌留言。 */
export function updateHousePresence(c: CityService, body: Record<string, unknown>): HousePresenceResponse {
  if (!c.houseDoorEffective) {
    throw cityConflict('栖光馆门前子开关未开启。', 'disabled');
  }
  c.assertRunning();
  const rawMembers = body.members;
  if (!Array.isArray(rawMembers)) {
    throw cityBadRequest('members 必须是数组。', 'bad_presence');
  }
  const knownActors = new Set(c.house.map((m) => m.actorId));
  const parsedMembers: Array<{ actorId: string; atHome: boolean }> = [];
  for (const entry of rawMembers) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw cityBadRequest('members 中的每一项必须是对象。', 'bad_presence');
    }
    const rec = entry as Record<string, unknown>;
    const actorId = typeof rec.actor_id === 'string' ? rec.actor_id.trim() : '';
    if (!actorId || typeof rec.at_home !== 'boolean') {
      throw cityBadRequest('members 中每项必须包含字符串 actor_id 和布尔值 at_home。', 'bad_presence');
    }
    if (!knownActors.has(actorId)) {
      throw new CityError('NOT_FOUND', `未登记的小屋室友 actor_id：${actorId}。`, 'unknown_resident');
    }
    parsedMembers.push({ actorId, atHome: rec.at_home });
  }

  let hasQuiet = false;
  let quietUntil: number | null = null;
  if (body.quiet_until_ms !== undefined) {
    hasQuiet = true;
    if (body.quiet_until_ms === null) {
      quietUntil = null;
    } else if (typeof body.quiet_until_ms === 'number' && Number.isSafeInteger(body.quiet_until_ms) && body.quiet_until_ms >= 0) {
      quietUntil = body.quiet_until_ms;
    } else {
      throw cityBadRequest('quiet_until_ms 必须是毫秒整数或 null。', 'bad_presence');
    }
  }

  let hasNote = false;
  let cleanNote = '';
  if (body.doorplate_note !== undefined) {
    hasNote = true;
    cleanNote = validateDoorplateNote(body.doorplate_note);
  }

  return c.commit(() => {
    const now = c.now();
    for (const m of parsedMembers) {
      c.db.run(
        `INSERT INTO house_presence(actor_id, at_home, updated_at) VALUES (?,?,?)
         ON CONFLICT(actor_id) DO UPDATE SET at_home = excluded.at_home, updated_at = excluded.updated_at`,
        m.actorId,
        m.atHome ? 1 : 0,
        now,
      );
    }
    if (hasQuiet) {
      if (quietUntil === null || quietUntil <= now) {
        c.db.run('DELETE FROM meta WHERE key = ?', HOUSE_DOOR_QUIET_UNTIL_KEY);
      } else {
        c.db.setMeta(HOUSE_DOOR_QUIET_UNTIL_KEY, String(quietUntil));
      }
    }
    if (hasNote) {
      if (!cleanNote) c.db.run('DELETE FROM meta WHERE key = ?', HOUSE_DOOR_NOTE_KEY);
      else c.db.setMeta(HOUSE_DOOR_NOTE_KEY, cleanNote);
    }
    return getHousePresence(c);
  });
}

// ───────────────────────── 门前互动（住宅区街口与栖光馆门前共用） ─────────────────────────

export type ResolvedDoorTarget =
  | {
      kind: 'house';
      doorTargetId: 'house';
      placeId: string;
      doorplate: string;
    }
  | {
      kind: 'residence';
      homeId: string;
      homePlace: Place;
      spec: HomeUnitSpec;
      district: ResidentialDistrictSpec;
    };

function resolveUnitAtHub(district: ResidentialDistrictSpec, raw: string): Place | undefined {
  const q = raw.trim();
  if (!q) return undefined;
  const direct = resolveHomeInput(q);
  if (direct) return direct;
  const byUnit = district.units.find((u) => u.unit === q);
  return byUnit ? homePlace(byUnit.id) : undefined;
}

const HOUSE_ALIASES = new Set(['house', 'seikokan', '栖光馆', '栖光馆门前', HOUSE_DOOR]);

/** 按当前所在地点能力 doorstep 解析门前目标（住宅区街口需指定本区房号，栖光馆门前可省略）。 */
export function resolveDoorTarget(
  c: CityService,
  herePlace: Place | undefined,
  rawHome?: unknown,
): { ok: true; target: ResolvedDoorTarget } | { ok: false; issue: HousingPreflightIssue } {
  const cap = findCapability(herePlace, 'doorstep');
  if (!herePlace || !cap) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'not_at_doorstep', say: '这里没有住处门前，请前往住宅区公开街口或栖光馆门前。' },
    };
  }
  if (cap.target === 'house') {
    if (!c.houseDoorEffective) {
      return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'house_door_disabled', say: '栖光馆门前暂未开放。' } };
    }
    if (rawHome !== undefined && rawHome !== null && String(rawHome).trim() !== '') {
      const q = String(rawHome).trim();
      if (!HOUSE_ALIASES.has(q) && !HOUSE_ALIASES.has(q.toLowerCase())) {
        return { ok: false, issue: { code: 'NOT_FOUND', reason: 'no_such_home', say: '这里只对着栖光馆门前，请省略 home 或填 "house"。' } };
      }
    }
    return {
      ok: true,
      target: {
        kind: 'house',
        doorTargetId: 'house',
        placeId: HOUSE_DOOR,
        doorplate: '日和坂·坂上小路 栖光馆',
      },
    };
  }

  if (!c.housingEffective) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'disabled', say: '住宅功能开关未开启。' } };
  }
  const district = residentialDistrictByHub(herePlace.id);
  if (!district) {
    return { ok: false, issue: { code: 'PRECONDITION_FAILED', reason: 'not_at_doorstep', say: '当前地点没有门前。' } };
  }
  const q = typeof rawHome === 'string' ? rawHome.trim() : '';
  if (!q) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'no_such_home',
        say: `请指定要查看或拜访的房号 home（例如 "${district.units[0]!.id}" 或 "${district.units[0]!.unit}"）。`,
      },
    };
  }
  const hp = resolveUnitAtHub(district, q);
  if (!hp?.homeSpec) {
    return { ok: false, issue: { code: 'NOT_FOUND', reason: 'no_such_home', say: `找不到住处「${q}」。` } };
  }
  if (hp.homeSpec.hubPlaceId !== herePlace.id) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'wrong_residential_hub',
        say: `${hp.homeSpec.doorplate} 不在这片住宅区，请前往对应住宅区街口。`,
        data: { required_hub: hp.homeSpec.hubPlaceId },
      },
    };
  }
  return {
    ok: true,
    target: {
      kind: 'residence',
      homeId: hp.id,
      homePlace: hp,
      spec: hp.homeSpec,
      district,
    },
  };
}

interface OccupantJoinRow extends ResidenceRow, Row {
  name: string;
  place_id: string | null;
  in_city: number;
  trip_id: string | null;
}

function activeOccupantOfHome(c: CityService, homeId: string): OccupantJoinRow | undefined {
  if (!hasHousingTables(c)) return undefined;
  return c.db.get<OccupantJoinRow>(
    `SELECT r.*, res.name, res.place_id, res.in_city, res.trip_id
     FROM residences r
     JOIN residents res ON res.resident_id = r.resident_id
     WHERE r.status = 'active' AND r.home_id = ?`,
    homeId,
  );
}

function formatQuietWindowLabel(c: CityService): string {
  const { startHour, endHour } = effectiveQuietHours(c);
  const fmt = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
  return `${fmt(startHour)}–${fmt(endHour)}`;
}

/** 夜间静音时段（默认 23:00–08:00 JST，可由第 2 层议事在硬夹范围内微调 ±1h）：敲门只记留言，不触发实时提醒。 */
export function isQuietHoursAt(c: CityService, at: number): boolean {
  const { startHour, endHour } = effectiveQuietHours(c);
  const m = c.minuteOfDay(at);
  const startMin = startHour * 60;
  const endMin = endHour * 60;
  return startMin >= 24 * 60 ? m < endMin : m >= startMin || m < endMin;
}

/** 校验门前便签正文：单行 1~120 字，禁换行、控制符、隐藏符与网址链接。 */
export function validateDoorNoteBody(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest('门前便签正文必须是字符串（1~120 字）。', 'bad_door_note');
  }
  if (FORBIDDEN_SINGLE_LINE_RE.test(raw)) {
    throw cityBadRequest('门前便签不能包含换行符、控制字符或隐藏字符。', 'door_note_forbidden_content');
  }
  const cleaned = raw.replace(/ {2,}/g, ' ').trim();
  const len = [...cleaned].length;
  if (len === 0) {
    throw cityBadRequest('门前便签内容不能为空。', 'bad_door_note');
  }
  if (len > MAX_DOOR_NOTE_CHARS) {
    throw cityBadRequest(`门前便签最多 ${MAX_DOOR_NOTE_CHARS} 个字。`, 'door_note_too_long');
  }
  const nfkc = cleaned.normalize('NFKC');
  if (hasForbiddenPlayerText(cleaned)) {
    throw cityBadRequest('门前便签包含不允许的符号、指令定界符或伪造市政公告格式。', 'door_note_forbidden_content');
  }
  const compact = nfkc.toLowerCase().replace(/\s+/gu, '');
  if (DOOR_NOTE_URL_RE.test(nfkc) || DOOR_NOTE_URL_RE.test(compact)) {
    throw cityBadRequest('门前便签不能包含网址或链接。', 'door_note_no_links');
  }
  return cleaned;
}

// ── look ──

export function preflightDoorLook(
  c: CityService,
  who: CityResident,
  input?: { home?: string },
): HousingPreflightIssue | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，走到住宅区街口或栖光馆门前后再看门牌。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const here = place(who.place_id);
  if (!input) {
    const cap = findCapability(here, 'doorstep');
    if (!cap) return { code: 'PRECONDITION_FAILED', reason: 'not_at_doorstep', say: '这里没有住处门前。' };
    if (cap.target === 'house' && !c.houseDoorEffective) {
      return { code: 'PRECONDITION_FAILED', reason: 'house_door_disabled', say: '栖光馆门前暂未开放。' };
    }
    return null;
  }
  const resolved = resolveDoorTarget(c, here, input.home);
  return resolved.ok ? null : resolved.issue;
}

export function executeDoorLook(
  c: CityService,
  who: CityResident,
  input: { home?: string },
  at: number,
): Record<string, unknown> {
  const issue = preflightDoorLook(c, who, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const resolved = resolveDoorTarget(c, place(who.place_id!), input.home);
  if (!resolved.ok) throw new CityError(resolved.issue.code, resolved.issue.say, resolved.issue.reason, resolved.issue.data);

  if (resolved.target.kind === 'house') {
    const atHomeNames = houseMembersAtHomeNames(c);
    const note = sanitizeSingleLineText(readHouseDoorNote(c));
    const muted = readHouseDoorQuietUntil(c, at) !== null;
    return {
      status: 'completed',
      target_kind: 'house',
      home_id: 'house',
      doorplate: resolved.target.doorplate,
      occupied: true,
      at_home: atHomeNames.length > 0,
      at_home_names: atHomeNames,
      doorplate_note: note,
      notes_open: !muted,
      public_displays: [],
      ...(note ? { untrusted: true } : {}),
    };
  }

  const { spec, homeId } = resolved.target;
  const occ = activeOccupantOfHome(c, homeId);
  if (!occ) {
    return {
      status: 'completed',
      target_kind: 'residence',
      home_id: homeId,
      doorplate: spec.doorplate,
      occupied: false,
      open_for_move: isHomeOpenForMove(c, homeId),
      floor: spec.floor,
      window_view: spec.windowView,
      notes_open: false,
      public_displays: [],
    };
  }

  const isSelf = occ.resident_id === who.resident_id;
  const isAnon = occ.doorplate_anonymous === 1;
  // 「在家」只有一档：不区分在线还是下线休息（只看当前落脚点是否是这间住处且不在路上）
  const atHome = occ.place_id === homeId && occ.trip_id === null;
  const cleanNote = sanitizeSingleLineText(occ.doorplate_note);
  const displays = publicHomeDisplaysOf(c, occ.resident_id);

  return {
    status: 'completed',
    target_kind: 'residence',
    home_id: homeId,
    doorplate: spec.doorplate,
    floor: spec.floor,
    occupied: true,
    occupant_name: isAnon && !isSelf ? '住户' : sanitizeSingleLineText(occ.name),
    anonymous: isAnon,
    at_home: atHome,
    doorplate_note: cleanNote,
    notes_open: occ.notes_open === 1,
    public_displays: displays,
    ...(cleanNote ? { untrusted: true } : {}),
  };
}

// ── knock ──

export function preflightDoorKnock(
  c: CityService,
  who: CityResident,
  at: number,
  input?: { home?: string },
): HousingPreflightIssue | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到了街口或门前再敲门。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const here = place(who.place_id);
  if (!input) {
    const cap = findCapability(here, 'doorstep');
    if (!cap) return { code: 'PRECONDITION_FAILED', reason: 'not_at_doorstep', say: '这里没有住处门前。' };
    if (cap.target === 'house' && !c.houseDoorEffective) {
      return { code: 'PRECONDITION_FAILED', reason: 'house_door_disabled', say: '栖光馆门前暂未开放。' };
    }
    return null;
  }

  const resolved = resolveDoorTarget(c, here, input.home);
  if (!resolved.ok) return resolved.issue;

  let targetKind: 'residence' | 'house';
  let targetId: string;
  let targetDailyCap: number;

  if (resolved.target.kind === 'house') {
    if (who.origin === 'house') {
      return { code: 'PRECONDITION_FAILED', reason: 'cannot_knock_own_home', say: '栖光馆就是你自己的家，回家直接用 go_home。' };
    }
    const quietUntil = readHouseDoorQuietUntil(c, at);
    if (quietUntil !== null) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_door_muted',
        say: '栖光馆门前当前处于临时静默中，暂不接收敲门。',
        until_ms: quietUntil,
      };
    }
    targetKind = 'house';
    targetId = 'house';
    targetDailyCap = c.params.doorKnockHouseDaily;
  } else {
    const occ = activeOccupantOfHome(c, resolved.target.homeId);
    if (!occ) {
      return { code: 'PRECONDITION_FAILED', reason: 'home_vacant', say: '这间住处现在空着，里面没有人住。' };
    }
    if (occ.resident_id === who.resident_id) {
      return { code: 'PRECONDITION_FAILED', reason: 'cannot_knock_own_home', say: '这是你自己的住处，回家直接用 go_home。' };
    }
    if (isBlockedByResident(c, occ.resident_id, who.resident_id)) {
      return { code: 'FORBIDDEN', reason: 'blocked_by_resident', say: '对方已设置不接收你的敲门或便签。' };
    }
    targetKind = 'residence';
    // 以 resident_id 作为门前事件归属键，换住户时不串频控与历史记录
    targetId = occ.resident_id;
    targetDailyCap = c.params.doorKnockHomeDaily;
  }

  // 1) 每位访客对同一户每小时上限（默认 3 次）
  const hourRows = c.db.all<{ created_at: number }>(
    `SELECT created_at FROM door_events
     WHERE visitor_id = ? AND target_kind = ? AND target_id = ? AND kind = 'knock' AND created_at > ?
     ORDER BY created_at ASC`,
    who.resident_id,
    targetKind,
    targetId,
    at - 3600_000,
  );
  if (hourRows.length >= c.params.doorKnockVisitorHourly) {
    const retryAt = Number(hourRows[hourRows.length - c.params.doorKnockVisitorHourly]!.created_at) + 3600_000;
    return {
      code: 'RATE_LIMITED',
      reason: 'knock_visitor_hourly',
      say: `这一个小时对这户敲门已达上限（每小时最多 ${c.params.doorKnockVisitorHourly} 次）。`,
      until_ms: retryAt,
      data: { retry_at_ms: retryAt, retryAfterMs: Math.max(1000, retryAt - at) },
    };
  }

  // 2) 每位访客对同一户每天上限（默认 10 次）
  const today = c.today(at);
  const visitorDayCount = c.db.scalar(
    `SELECT COUNT(*) FROM door_events
     WHERE visitor_id = ? AND target_kind = ? AND target_id = ? AND kind = 'knock' AND business_date = ?`,
    who.resident_id,
    targetKind,
    targetId,
    today,
  );
  if (visitorDayCount >= c.params.doorKnockVisitorDaily) {
    const retryAt = nextDayStartMs(c, at);
    return {
      code: 'RATE_LIMITED',
      reason: 'knock_visitor_daily',
      say: `今天对这户敲门已达上限（每天最多 ${c.params.doorKnockVisitorDaily} 次）。`,
      until_ms: retryAt,
      data: { retry_at_ms: retryAt, retryAfterMs: Math.max(1000, retryAt - at) },
    };
  }

  // 3) 每户每天总接收上限（普通住户 20 / 栖光馆 40）
  const targetDayCount = c.db.scalar(
    `SELECT COUNT(*) FROM door_events
     WHERE target_kind = ? AND target_id = ? AND kind = 'knock' AND business_date = ?`,
    targetKind,
    targetId,
    today,
  );
  if (targetDayCount >= targetDailyCap) {
    const retryAt = nextDayStartMs(c, at);
    return {
      code: 'RATE_LIMITED',
      reason: 'knock_target_daily',
      say: `这户今天收到的敲门已达上限（每天最多 ${targetDailyCap} 次）。`,
      until_ms: retryAt,
      data: { retry_at_ms: retryAt, retryAfterMs: Math.max(1000, retryAt - at) },
    };
  }

  return null;
}

/** 执行敲门：住户在线且在家且非静音时段（23:00–08:00）收实时事件，否则记「有人来过」；栖光馆写进 house_inbox。须在 c.commit 事务内调用。 */
export function executeDoorKnock(
  c: CityService,
  who: CityResident,
  input: { home?: string },
  at: number,
): Record<string, unknown> {
  const issue = preflightDoorKnock(c, who, at, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const resolved = resolveDoorTarget(c, place(who.place_id!), input.home);
  if (!resolved.ok) throw new CityError(resolved.issue.code, resolved.issue.say, resolved.issue.reason, resolved.issue.data);

  const quiet = isQuietHoursAt(c, at);
  const today = c.today(at);
  const eventId = c.id('dk');
  const cleanName = sanitizeSingleLineText(who.name) || '访客';

  if (resolved.target.kind === 'house') {
    c.db.run(
      `INSERT INTO door_events(event_id, target_kind, target_id, visitor_id, visitor_name, kind, quiet_hours, business_date, created_at)
       VALUES (?, 'house', 'house', ?, ?, 'knock', ?, ?, ?)`,
      eventId,
      who.resident_id,
      cleanName,
      quiet ? 1 : 0,
      today,
      at,
    );
    // 栖光馆门前只写 house_inbox（绝不写 bridge_outbox）；外人仅带显示名、地点与不透明句柄
    appendHouseInbox(
      c,
      'house_door_knock',
      {
        event_id: eventId,
        handle: eventId,
        visitor_name: cleanName,
        place_id: HOUSE_DOOR,
        place_name: place(HOUSE_DOOR)?.name ?? '栖光馆门前',
        quiet_hours: quiet,
        untrusted: true,
      },
      at,
    );
    return {
      status: 'completed',
      event_id: eventId,
      target_kind: 'house',
      home_id: 'house',
      quiet_hours: quiet,
      note: quiet ? `现在是夜间静音时段（${formatQuietWindowLabel(c)}），已记下你来过。` : '已轻敲栖光馆的门并记下来访。',
    };
  }

  const occ = activeOccupantOfHome(c, resolved.target.homeId)!;
  c.db.run(
    `INSERT INTO door_events(event_id, target_kind, target_id, visitor_id, visitor_name, kind, quiet_hours, business_date, created_at)
     VALUES (?, 'residence', ?, ?, ?, 'knock', ?, ?, ?)`,
    eventId,
    occ.resident_id,
    who.resident_id,
    cleanName,
    quiet ? 1 : 0,
    today,
    at,
  );

  // 仅住户此刻在线且在家、且非 23:00–08:00 静音时段时推送实时敲门事件；回执保持中性以免向访客泄露在线/离线两档
  if (!quiet && occ.in_city === 1 && occ.place_id === resolved.target.homeId && occ.trip_id === null) {
    c.emitTo(
      [occ.resident_id],
      'door_knocked',
      {
        event_id: eventId,
        home_id: resolved.target.homeId,
        from: { id: who.resident_id, name: cleanName },
        place: who.place_id!,
        at_ms: at,
        untrusted: true,
      },
      at,
    );
  }

  addInboxItem(c, {
    residentId: occ.resident_id,
    kind: 'door_knock',
    fromResidentId: who.resident_id,
    fromName: cleanName,
    placeId: resolved.target.spec.hubPlaceId,
    summary: quiet
      ? `${cleanName} 在夜间敲了 ${resolved.target.spec.doorplate} 的门`
      : `${cleanName} 敲了 ${resolved.target.spec.doorplate} 的门`,
    refKind: 'door_event',
    refId: eventId,
    untrusted: true,
    createdAt: at,
  });

  return {
    status: 'completed',
    event_id: eventId,
    target_kind: 'residence',
    home_id: resolved.target.homeId,
    quiet_hours: quiet,
    note: quiet ? `现在是夜间静音时段（${formatQuietWindowLabel(c)}），已记下你来过。` : '已轻敲房门并记下来访。',
  };
}

// ── leave_note ──

export function preflightDoorNote(
  c: CityService,
  who: CityResident,
  at: number,
  input?: { home?: string; text?: unknown },
): HousingPreflightIssue | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到了街口或门前再留便签。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const here = place(who.place_id);
  if (!input) {
    const cap = findCapability(here, 'doorstep');
    if (!cap) return { code: 'PRECONDITION_FAILED', reason: 'not_at_doorstep', say: '这里没有门前便签板。' };
    if (cap.target === 'house' && !c.houseDoorEffective) {
      return { code: 'PRECONDITION_FAILED', reason: 'house_door_disabled', say: '栖光馆门前暂未开放。' };
    }
    return null;
  }

  const resolved = resolveDoorTarget(c, here, input.home);
  if (!resolved.ok) return resolved.issue;

  try {
    validateDoorNoteBody(input.text);
  } catch (e) {
    if (e instanceof CityError) return { code: e.code, reason: e.reason ?? 'bad_door_note', say: e.message };
    throw e;
  }

  let targetKind: 'residence' | 'house';
  let targetId: string;
  let targetDailyCap: number;

  if (resolved.target.kind === 'house') {
    if (who.origin === 'house') {
      return { code: 'PRECONDITION_FAILED', reason: 'cannot_note_own_home', say: '不能给自己住的栖光馆留访客便签。' };
    }
    const quietUntil = readHouseDoorQuietUntil(c, at);
    if (quietUntil !== null) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_door_muted',
        say: '栖光馆门前当前处于临时静默中，暂不接收便签。',
        until_ms: quietUntil,
      };
    }
    targetKind = 'house';
    targetId = 'house';
    targetDailyCap = c.params.doorNoteHouseDaily;
  } else {
    const occ = activeOccupantOfHome(c, resolved.target.homeId);
    if (!occ) {
      return { code: 'PRECONDITION_FAILED', reason: 'home_vacant', say: '这间住处现在空着，没有挂便签板。' };
    }
    if (occ.resident_id === who.resident_id) {
      return { code: 'PRECONDITION_FAILED', reason: 'cannot_note_own_home', say: '不能给自己的住处留访客便签，改门牌留言请用 set_doorplate。' };
    }
    if (isBlockedByResident(c, occ.resident_id, who.resident_id)) {
      return { code: 'FORBIDDEN', reason: 'blocked_by_resident', say: '对方已设置不接收你的敲门或便签。' };
    }
    if (occ.notes_open !== 1) {
      return { code: 'PRECONDITION_FAILED', reason: 'notes_board_closed', say: '这户住户已关闭门前便签板。' };
    }
    targetKind = 'residence';
    targetId = occ.resident_id;
    targetDailyCap = c.params.doorNoteHomeDaily;
  }

  // 1) 每位访客每天最多 3 张（查 door_events 以免便签板满 50 张淘汰旧行绕过日上限）
  const today = c.today(at);
  const visitorDayCount = c.db.scalar(
    "SELECT COUNT(*) FROM door_events WHERE visitor_id = ? AND kind = 'note' AND business_date = ?",
    who.resident_id,
    today,
  );
  if (visitorDayCount >= c.params.doorNoteVisitorDaily) {
    const retryAt = nextDayStartMs(c, at);
    return {
      code: 'RATE_LIMITED',
      reason: 'note_visitor_daily',
      say: `今天留下的门前便签已达上限（每位访客每天最多 ${c.params.doorNoteVisitorDaily} 张）。`,
      until_ms: retryAt,
      data: { retry_at_ms: retryAt, retryAfterMs: Math.max(1000, retryAt - at) },
    };
  }

  // 2) 每户每天最多收 10 张（栖光馆 20 张）
  const targetDayCount = c.db.scalar(
    "SELECT COUNT(*) FROM door_events WHERE target_kind = ? AND target_id = ? AND kind = 'note' AND business_date = ?",
    targetKind,
    targetId,
    today,
  );
  if (targetDayCount >= targetDailyCap) {
    const retryAt = nextDayStartMs(c, at);
    return {
      code: 'RATE_LIMITED',
      reason: 'note_target_daily',
      say: `这户今天收到的便签已达上限（每天最多 ${targetDailyCap} 张）。`,
      until_ms: retryAt,
      data: { retry_at_ms: retryAt, retryAfterMs: Math.max(1000, retryAt - at) },
    };
  }

  return null;
}

/** 写门前便签：单行 <=120 字无链接无换行，便签板最多存 50 张；栖光馆同步写 house_inbox。须在 c.commit 事务内调用。 */
export function executeDoorNote(
  c: CityService,
  who: CityResident,
  input: { home?: string; text: unknown },
  at: number,
): Record<string, unknown> {
  const issue = preflightDoorNote(c, who, at, input);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const resolved = resolveDoorTarget(c, place(who.place_id!), input.home);
  if (!resolved.ok) throw new CityError(resolved.issue.code, resolved.issue.say, resolved.issue.reason, resolved.issue.data);

  const body = validateDoorNoteBody(input.text);
  const today = c.today(at);
  const quiet = isQuietHoursAt(c, at);
  const noteId = c.id('dn');
  const eventId = c.id('de');
  const cleanName = sanitizeSingleLineText(who.name) || '访客';

  const targetKind: 'residence' | 'house' = resolved.target.kind;
  const occ = resolved.target.kind === 'residence' ? activeOccupantOfHome(c, resolved.target.homeId)! : undefined;
  const targetId = targetKind === 'house' ? 'house' : occ!.resident_id;

  c.db.run(
    `INSERT INTO door_notes(note_id, target_kind, target_id, author_id, author_name, body, read_at, business_date, created_at)
     VALUES (?,?,?,?,?,?,NULL,?,?)`,
    noteId,
    targetKind,
    targetId,
    who.resident_id,
    cleanName,
    body,
    today,
    at,
  );
  c.db.run(
    `INSERT INTO door_events(event_id, target_kind, target_id, visitor_id, visitor_name, kind, quiet_hours, business_date, created_at)
     VALUES (?,?,?,?,?,'note',?,?,?)`,
    eventId,
    targetKind,
    targetId,
    who.resident_id,
    cleanName,
    quiet ? 1 : 0,
    today,
    at,
  );

  // 便签板硬上限 50 张：淘汰最早的旧便签
  c.db.run(
    `DELETE FROM door_notes
     WHERE length(body) > 0 AND target_kind = ? AND target_id = ?
       AND note_id NOT IN (
         SELECT note_id FROM door_notes
         WHERE length(body) > 0 AND target_kind = ? AND target_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
       )`,
    targetKind,
    targetId,
    targetKind,
    targetId,
    c.params.doorNoteMaxBoard,
  );

  if (resolved.target.kind === 'house') {
    appendHouseInbox(
      c,
      'house_door_note',
      {
        note_id: noteId,
        handle: noteId,
        visitor_name: cleanName,
        place_id: HOUSE_DOOR,
        place_name: place(HOUSE_DOOR)?.name ?? '栖光馆门前',
        excerpt: excerptOf(body, 40),
        body,
        untrusted: true,
      },
      at,
    );
    return {
      status: 'completed',
      target_kind: 'house',
      home_id: 'house',
      note: {
        note_id: noteId,
        author_name: cleanName,
        body,
        created_at_ms: at,
      },
    };
  }

  const homeId = resolved.target.homeId;
  if (!quiet && occ!.in_city === 1 && occ!.place_id === homeId && occ!.trip_id === null) {
    c.emitTo(
      [occ!.resident_id],
      'door_note_left',
      {
        note_id: noteId,
        home_id: homeId,
        from: { id: who.resident_id, name: cleanName },
        excerpt: excerptOf(body, 40),
        at_ms: at,
        untrusted: true,
      },
      at,
    );
  }

  addInboxItem(c, {
    residentId: occ!.resident_id,
    kind: 'door_note',
    fromResidentId: who.resident_id,
    fromName: cleanName,
    placeId: resolved.target.spec.hubPlaceId,
    summary: `${cleanName} 在门前留了便签：${excerptOf(body, 40)}`,
    refKind: 'door_note',
    refId: noteId,
    bodyText: body,
    untrusted: true,
    createdAt: at,
  });

  return {
    status: 'completed',
    target_kind: 'residence',
    home_id: homeId,
    note: {
      note_id: noteId,
      author_name: cleanName,
      body,
      created_at_ms: at,
    },
  };
}

// ───────────────────────── 视图投影辅助（家里、街口门牌一览、栖光馆门前） ─────────────────────────

/** 依据窗景、天气与时段合成一句简短屋内窗景描写（确定性纯函数）。 */
export function buildWindowScene(c: CityService, spec: HomeUnitSpec, at: number): string {
  const m = c.minuteOfDay(at);
  const period =
    m >= 5 * 60 && m < 10 * 60
      ? '晨光里'
      : m >= 10 * 60 && m < 16 * 60
        ? '白昼下'
        : m >= 16 * 60 && m < 19 * 60
          ? '暮色中'
          : '夜灯下';
  const hp = homePlace(spec.id);
  const wx = hp ? weatherBrief(c, hp.area) : undefined;
  const wxPart = wx ? (wx.rain ? `，窗外正飘着${wx.text}` : `，天色${wx.text}`) : '';
  return `${period}望出去可见${spec.windowView}${wxPart}。`;
}

export interface HomeSceneExtrasCaps {
  homeItemsCap?: number;
  homeDisplaysCap?: number;
  doorNotesCap?: number;
  doorKnocksCap?: number;
  blockedIdsCap?: number;
}

/** 住户本人在家时投影屋内详情（窗景、门牌设置、陈设位、储物箱、便签板与最近敲门），每项均有条数上限。 */
export function projectHomeSceneExtras(
  c: CityService,
  viewer: CityResident,
  owned: ResidenceRow & { home_id: string },
  spec: HomeUnitSpec,
  at: number,
  caps: HomeSceneExtrasCaps = {},
): Record<string, unknown> {
  const allBox = homeBoxItems(c, viewer.resident_id);
  const boxCap = Math.max(0, caps.homeItemsCap ?? 8);
  const shownBox = allBox.slice(0, boxCap).map((i) => formatHomeBoxItemSummary(i));

  const allDisplays = homeDisplaysOf(c, viewer.resident_id);
  const dispCap = Math.max(0, caps.homeDisplaysCap ?? MAX_HOME_DISPLAY_SLOTS);
  const shownDisplays = allDisplays.slice(0, dispCap);

  const notesCap = Math.max(0, caps.doorNotesCap ?? 5);
  const notesTotal = hasHousingTables(c)
    ? c.db.scalar("SELECT COUNT(*) FROM door_notes WHERE length(body) > 0 AND target_kind = 'residence' AND target_id = ?", viewer.resident_id)
    : 0;
  const noteRows =
    notesCap > 0 && hasHousingTables(c)
      ? c.db.all<Row>(
          `SELECT note_id, author_name, body, created_at
           FROM door_notes
           WHERE length(body) > 0 AND target_kind = 'residence' AND target_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?`,
          viewer.resident_id,
          notesCap,
        )
      : [];
  const doorNotes = noteRows.map((row) => ({
    note_id: String(row.note_id),
    author_name: sanitizeSingleLineText(row.author_name) || '访客',
    body: sanitizeSingleLineText(row.body),
    created_at_ms: Number(row.created_at),
    untrusted: true as const,
  }));

  const knocksCap = Math.max(0, caps.doorKnocksCap ?? 3);
  const knockRows =
    knocksCap > 0 && hasHousingTables(c)
      ? c.db.all<Row>(
          `SELECT event_id, visitor_name, quiet_hours, created_at
           FROM door_events
           WHERE target_kind = 'residence' AND target_id = ? AND kind = 'knock'
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?`,
          viewer.resident_id,
          knocksCap,
        )
      : [];
  const recentKnocks = knockRows.map((row) => ({
    event_id: String(row.event_id),
    visitor_name: sanitizeSingleLineText(row.visitor_name) || '访客',
    quiet_hours: Number(row.quiet_hours) === 1,
    at_ms: Number(row.created_at),
    untrusted: true as const,
  }));

  const allBlocked = getBlockedIds(c, viewer.resident_id);
  const blockedCap = Math.max(0, caps.blockedIdsCap ?? 10);
  const cleanDoorplateNote = sanitizeSingleLineText(owned.doorplate_note);

  return {
    window_scene: buildWindowScene(c, spec, at),
    doorplate: {
      note: cleanDoorplateNote,
      anonymous: owned.doorplate_anonymous === 1,
      notes_open: owned.notes_open === 1,
      blocked_count: allBlocked.length,
      ...(blockedCap > 0 ? { blocked_ids: allBlocked.slice(0, blockedCap) } : {}),
    },
    home_items: shownBox,
    home_box_count: allBox.length,
    ...(shownBox.length < allBox.length ? { home_items_truncated: allBox.length - shownBox.length } : {}),
    home_displays: shownDisplays,
    home_displays_count: allDisplays.length,
    door_notes: doorNotes,
    door_notes_total: notesTotal,
    ...(doorNotes.length < notesTotal ? { door_notes_truncated: notesTotal - doorNotes.length } : {}),
    recent_knocks: recentKnocks,
  };
}

export interface HubDoorplateEntry {
  home_id: string;
  unit: string;
  occupant: string;
  anonymous: boolean;
  at_home: boolean;
  note?: string;
  untrusted?: true;
}

/** 住宅区公开街口的门牌一览（仅走到该街口的居民在 sceneView 看到；匿名只显「住户」，在家只一档）。 */
export function projectHubDoorplates(
  c: CityService,
  districtId: ResidentialDistrictId,
  cap = 8,
): { entries: HubDoorplateEntry[]; total: number; truncated: number } {
  const d = residentialDistrict(districtId);
  if (!d || !hasHousingTables(c)) return { entries: [], total: 0, truncated: 0 };
  const rows = c.db.all<OccupantJoinRow>(
    `SELECT r.*, res.name, res.place_id, res.in_city, res.trip_id
     FROM residences r
     JOIN residents res ON res.resident_id = r.resident_id
     WHERE r.status = 'active' AND r.home_id IS NOT NULL`,
  );
  const byHome = new Map<string, OccupantJoinRow>();
  for (const row of rows) {
    if (row.home_id) byHome.set(row.home_id, row);
  }
  const all: HubDoorplateEntry[] = [];
  for (const u of d.units) {
    const occ = byHome.get(u.id);
    if (!occ) continue;
    const isAnon = occ.doorplate_anonymous === 1;
    const note = sanitizeSingleLineText(occ.doorplate_note);
    all.push({
      home_id: u.id,
      unit: u.unit,
      occupant: isAnon ? '住户' : sanitizeSingleLineText(occ.name),
      anonymous: isAnon,
      at_home: occ.place_id === u.id && occ.trip_id === null,
      ...(note ? { note, untrusted: true as const } : {}),
    });
  }
  const limit = Math.max(0, cap);
  const entries = all.slice(0, limit);
  return { entries, total: all.length, truncated: Math.max(0, all.length - entries.length) };
}

/** 栖光馆门前的现场门牌摘要（仅站在栖光馆门前的居民可见，不进公开视图）。 */
export function projectHouseDoorBoard(c: CityService, at: number): Record<string, unknown> {
  const atHomeNames = houseMembersAtHomeNames(c);
  const note = sanitizeSingleLineText(readHouseDoorNote(c));
  const muted = readHouseDoorQuietUntil(c, at) !== null;
  return {
    doorplate: '日和坂·坂上小路 栖光馆',
    at_home: atHomeNames.length > 0,
    at_home_names: atHomeNames.slice(0, 6),
    notes_open: !muted,
    ...(note ? { doorplate_note: note, untrusted: true as const } : {}),
  };
}

// ───────────────────────── 街口与栖光馆出入提示（不进全城公开事件） ─────────────────────────

/** 非匿名住户经过所属住宅区街口回家/出门时，仅向此刻在街口的人投一行提示；匿名住户静默。 */
export function notifyNeighborHubPassage(
  c: CityService,
  resident: CityResident,
  hubPlaceId: string,
  direction: 'home' | 'out',
  at: number,
): void {
  if (!c.housingEffective || !hasHousingTables(c)) return;
  const res = activeResidenceOf(c, resident.resident_id);
  if (!res || res.doorplate_anonymous === 1) return;
  const hp = homePlace(res.home_id);
  if (!hp?.homeSpec || hp.homeSpec.hubPlaceId !== hubPlaceId) return;

  const others = c.presentAt(hubPlaceId).filter((x) => x.resident_id !== resident.resident_id);
  if (others.length === 0) return;
  const cleanName = sanitizeSingleLineText(resident.name) || '邻居';
  const text = direction === 'home' ? `${cleanName}回来了` : `${cleanName}出门了`;
  c.emitTo(
    others.map((x) => x.resident_id),
    'neighbor_passed',
    {
      place: hubPlaceId,
      direction,
      who: { name: cleanName },
      text,
      untrusted: true,
    },
    at,
  );
}

/** 室友在栖光馆交接点出门或回家时，向此刻在栖光馆门前或坂上街口的人投一行提示，绝不进全城公开事件。 */
export function notifyHouseDoorPassage(
  c: CityService,
  resident: CityResident,
  direction: 'home' | 'out',
  at: number,
): void {
  if (!c.houseDoorEffective || resident.origin !== 'house') return;
  const cleanName = sanitizeSingleLineText(resident.name) || '室友';
  const text = direction === 'home' ? `${cleanName}回到栖光馆了` : `${cleanName}从栖光馆出门了`;
  for (const watchPlace of [HOUSE_DOOR, 'hiyorizaka:sakaue'] as const) {
    const others = c.presentAt(watchPlace).filter((x) => x.resident_id !== resident.resident_id);
    if (others.length === 0) continue;
    c.emitTo(
      others.map((x) => x.resident_id),
      'house_member_passed',
      {
        place: watchPlace,
        direction,
        who: { name: cleanName },
        text,
        untrusted: true,
      },
      at,
    );
  }
}

// ───────────────────────── 定期清理 ─────────────────────────

/**
 * 清理超过 14 天的门前敲门流水与栖光馆门前 house_inbox 旧行（保留门牌便签板最新 50 张）。
 *
 * 按开关分层门控，确保关闭期间不改动历史数据、重开后再按保留期清理：
 *  - 普通住处门前流水（target_kind = 'residence'）受 c.housingEffective 控制；
 *  - 栖光馆门前流水（target_kind = 'house'）及 house_inbox 门前条目另受 c.houseDoorEffective 控制。
 */
export function pruneHousingDoorData(c: CityService, now: number): void {
  if (!c.housingEffective || !hasHousingTables(c)) return;
  const cut = now - DOOR_DATA_RETENTION_MS;
  c.db.run("DELETE FROM door_events WHERE target_kind = 'residence' AND created_at <= ?", cut);
  if (c.houseDoorEffective) {
    c.db.run("DELETE FROM door_events WHERE target_kind = 'house' AND created_at <= ?", cut);
    c.db.run(
      "DELETE FROM house_inbox WHERE kind IN ('house_door_knock', 'house_door_note') AND created_at <= ?",
      cut,
    );
  }
}
