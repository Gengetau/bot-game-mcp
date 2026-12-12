/**
 * 晴空都主人侧隐私过滤（LC-O1 / S2）：
 * 对 tier === 'intimate' 的服饰及 kumominato:velours-intime（「丝绒私语」）店内购买，
 * 在主人页所有输出（随身/储物柜/寄存/家中箱/陈设、流水、最近动作、位置与通知流）完全隐身，连计数也不显示。
 *
 * 安全原则：
 *  - 只影响主人页与主人通知，绝不修改 bot 自己的视图与游戏状态；
 *  - 所有判断遵循 fail-closed：输入异常、JSON 损坏、服饰来源无法核验为 sfw 时一律按隐身（true）处理。
 */
import type { Row } from '../core/sqlite.js';
import { APPAREL_CATALOG, apparelBySku, type ApparelCatalogEntry } from './apparel-catalog.js';
import { itemType } from './catalog.js';
import { trustedAssetIdOf } from './ledger.js';
import type { CityService } from './service.js';

export const INTIMATE_SHOP_PLACE_ID = 'kumominato:velours-intime';
export const INTIMATE_SHOP_NAME = '丝绒私语';
export const INTIMATE_LEDGER_NEUTRAL_LABEL = '在云港逛街';

export const INTIMATE_PLACE_GENERALIZED = {
  id: 'kumominato',
  name: '云港街区',
  area: 'kumominato',
  area_name: '云港',
} as const;

const APPAREL_BY_ASSET = new Map<string, ApparelCatalogEntry>(APPAREL_CATALOG.map((e) => [e.assetId, e]));
const INTIMATE_APPAREL_NAMES = new Set<string>(
  APPAREL_CATALOG.filter((e) => e.tier === 'intimate' || e.shop === 'velours').map((e) => e.name),
);

const APPAREL_SKU_TOKEN_RE = /\bapparel:[a-z0-9_-]+\b/gi;
const APPAREL_ASSET_RE = /^pa_[a-z]+_\d+$/i;
const ITEM_ID_TOKEN_RE = /\bit_[23456789abcdefghjkmnpqrstuvwxyz]{8,20}\b/gi;
const INTIMATE_TEXT_RE = /velours-intime|丝绒私语|pa_lng_|pa_sxy_|【内衣·|【性感·|\b(?:LNG|SXY)-\d+\b/i;

export function isIntimatePlaceId(placeId: unknown): boolean {
  return typeof placeId === 'string' && placeId.trim() === INTIMATE_SHOP_PLACE_ID;
}

/** 粗粒文本兜底检测：用于历史流水/动作摘要防御性识别贴身衣物或丝绒私语文案。 */
export function isIntimateText(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (INTIMATE_TEXT_RE.test(trimmed)) return true;
  if (INTIMATE_APPAREL_NAMES.has(trimmed)) return true;
  const skuMatches = trimmed.match(APPAREL_SKU_TOKEN_RE);
  if (skuMatches) {
    for (const sku of skuMatches) {
      const entry = lookupApparelEntry(sku, undefined);
      // 未知 apparel SKU 同样按 fail-closed 隐身处理
      if (!entry || isEntryIntimate(entry)) return true;
    }
  }
  return false;
}

function lookupApparelEntry(sku?: unknown, assetId?: unknown): ApparelCatalogEntry | undefined {
  if (typeof sku === 'string' && sku.trim()) {
    const bySku = apparelBySku(sku.trim());
    if (bySku) return bySku;
  }
  if (typeof assetId === 'string' && assetId.trim()) {
    const byAsset = APPAREL_BY_ASSET.get(assetId.trim());
    if (byAsset) return byAsset;
  }
  return undefined;
}

function isEntryIntimate(entry: ApparelCatalogEntry): boolean {
  return entry.tier === 'intimate' || entry.shop === 'velours';
}

function parseOriginObject(raw: unknown): { ok: true; obj: Record<string, unknown> } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: false };
  if (typeof raw === 'string') {
    if (!raw.trim()) return { ok: false };
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, obj: parsed as Record<string, unknown> };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ok: true, obj: raw as Record<string, unknown> };
  }
  return { ok: false };
}

function isIntimateItemInner(input: unknown, c: CityService | undefined, depth: number): boolean {
  if (depth > 2) return true;
  if (input === null || input === undefined) return true;

  if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return true;
    if (isIntimatePlaceId(s) || isIntimateText(s)) return true;

    const entry = lookupApparelEntry(s, s);
    if (entry) return isEntryIntimate(entry);

    // 疑似服饰 SKU/资产号但目录查不到 → fail-closed
    if (s.startsWith('apparel:') || APPAREL_ASSET_RE.test(s)) return true;
    // 光凭 'apparel_bundle' 无法证实是 sfw → fail-closed
    if (s === 'apparel_bundle') return true;

    if (c && /^it_[a-z0-9]+$/i.test(s)) {
      const row = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
        'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
        s,
      );
      if (!row) return true;
      return isIntimateItemInner(row, c, depth + 1);
    }

    // 已知非服饰目录物品（coffee / cookie / paperback 等）
    if (itemType(s)) return false;
    return true;
  }

  if (typeof input !== 'object' || Array.isArray(input)) {
    return true;
  }

  const rec = input as Record<string, unknown>;

  // 显式分级、店铺或地点先判（只要任一信号指向私密店/贴身，立即隐身）
  if (rec.tier === 'intimate' || rec.contentTier === 'intimate' || rec.shop === 'velours') return true;
  if (isIntimatePlaceId(rec.place_id) || isIntimatePlaceId(rec.placeId)) return true;

  // 解析 origin_json（可信来源优先）
  const hasOrigin = rec.origin_json !== undefined && rec.origin_json !== null;
  const originParsed = hasOrigin ? parseOriginObject(rec.origin_json) : null;
  if (hasOrigin && !originParsed?.ok) {
    // origin_json 损坏或结构异常 → fail-closed
    return true;
  }
  const originObj = originParsed?.ok ? originParsed.obj : null;
  if (originObj) {
    if (isIntimatePlaceId(originObj.place_id) || isIntimatePlaceId(originObj.placeId)) return true;
    if (originObj.tier === 'intimate' || originObj.shop === 'velours') return true;
  }

  const directSku = typeof rec.sku === 'string' && rec.sku.trim() ? rec.sku.trim() : undefined;
  const directAsset =
    typeof rec.asset_id === 'string' && rec.asset_id.trim()
      ? rec.asset_id.trim()
      : typeof rec.assetId === 'string' && rec.assetId.trim()
        ? rec.assetId.trim()
        : undefined;
  const originSku = originObj && typeof originObj.sku === 'string' && originObj.sku.trim() ? originObj.sku.trim() : undefined;
  const originAsset =
    originObj && typeof originObj.asset_id === 'string' && originObj.asset_id.trim()
      ? originObj.asset_id.trim()
      : undefined;

  // 若显式提供了 sku 或 asset_id，先按目录核对
  const explicitEntry = lookupApparelEntry(originSku ?? directSku, originAsset ?? directAsset);
  if (explicitEntry && isEntryIntimate(explicitEntry)) return true;
  if ((directSku || originSku) && !lookupApparelEntry(originSku ?? directSku, undefined)) {
    if ((originSku ?? directSku)!.startsWith('apparel:')) return true;
  }
  if ((directAsset || originAsset) && !lookupApparelEntry(undefined, originAsset ?? directAsset)) {
    if (APPAREL_ASSET_RE.test((originAsset ?? directAsset)!)) return true;
  }

  const rawType = typeof rec.type === 'string' ? rec.type.trim() : '';

  if (rawType === 'apparel_bundle') {
    // 服饰礼盒必须能核验到确切的 sfw 条目且来源不是 velours-intime，否则一律 fail-closed
    const trustedAsset =
      typeof rec.origin_json === 'string'
        ? trustedAssetIdOf({ type: 'apparel_bundle', origin_json: rec.origin_json })
        : null;
    const verified = lookupApparelEntry(originSku ?? directSku, trustedAsset ?? originAsset ?? directAsset);
    if (verified) {
      return isEntryIntimate(verified);
    }
    // 对象里没带完整 origin_json（例如 locker_deposits / gift_received / home_displays）时，尝试按 item_id 查库核验
    if (c && typeof rec.item_id === 'string' && rec.item_id.trim() && depth === 0) {
      const row = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
        'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
        rec.item_id.trim(),
      );
      if (row) return isIntimateItemInner(row, c, depth + 1);
    }
    return true;
  }

  if (rawType) {
    // 非服饰类目物品：额外防 name/meta 误含私密店标记
    if (isIntimateText(rec.name)) return true;
    if (typeof rec.meta_json === 'string' && isIntimateText(rec.meta_json)) return true;
    if (rec.meta && typeof rec.meta === 'object' && !Array.isArray(rec.meta)) {
      const m = rec.meta as Record<string, unknown>;
      if (isIntimateText(m.title)) return true;
    }
    return false;
  }

  // 缺 type：如果显式传了合法 sfw 的 sku/assetId 则放行，否则尝试查 item_id，仍无法核验就 fail-closed
  if (explicitEntry) return isEntryIntimate(explicitEntry);
  if (c && typeof rec.item_id === 'string' && rec.item_id.trim() && depth === 0) {
    const row = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
      'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
      rec.item_id.trim(),
    );
    if (row) return isIntimateItemInner(row, c, depth + 1);
  }
  return true;
}

/**
 * 公共贴身衣物判定函数（fail-closed）：
 * 返回 true 表示该物品/SKU/来源属于 intimate 服饰或丝绒私语店内购买，或信息异常/不可核验，主人侧必须隐身。
 */
export function isIntimateItem(input: unknown, c?: CityService): boolean {
  try {
    return isIntimateItemInner(input, c, 0);
  } catch {
    return true;
  }
}

/** 判定某笔账本流水是否属于 intimate 服饰或丝绒私语店内购买（异常按 true 处理，折叠为中性词）。 */
export function isIntimateLedgerRow(
  c: CityService,
  row: { cause_key?: string | null; kind?: string | null; label?: string | null },
): boolean {
  try {
    const causeKey = typeof row.cause_key === 'string' ? row.cause_key : '';
    if (causeKey.startsWith('order:')) {
      const orderId = causeKey.slice('order:'.length).split(':')[0] ?? '';
      if (orderId) {
        const order = c.db.get<{ place_id: string; sku: string; type: string } & Row>(
          'SELECT place_id, sku, type FROM orders WHERE order_id = ?',
          orderId,
        );
        if (order) {
          if (isIntimatePlaceId(order.place_id)) return true;
          if (isIntimateItem({ sku: order.sku, type: order.type, place_id: order.place_id }, c)) return true;
        }
      }
    }
    if (isIntimateText(row.label)) return true;
    return false;
  } catch {
    return true;
  }
}

/** 判定一条动作入参是否涉及 intimate 服饰或丝绒私语（用于写 owner_action_log 前拦截）。 */
export function isIntimateActionPayload(
  c: CityService,
  action: unknown,
  currentPlaceId?: string | null,
): boolean {
  try {
    if (!action || typeof action !== 'object' || Array.isArray(action)) return false;
    const a = action as Record<string, unknown>;
    const type = typeof a.type === 'string' ? a.type.trim() : '';

    if (typeof a.to === 'string' && (isIntimatePlaceId(a.to) || isIntimateText(a.to))) return true;
    if (typeof a.place === 'string' && (isIntimatePlaceId(a.place) || isIntimateText(a.place))) return true;
    if (typeof a.sku === 'string' && a.sku.trim() && isIntimateItem(a.sku.trim(), c)) return true;
    if (type === 'buy' && isIntimatePlaceId(currentPlaceId)) return true;

    const itemId = typeof a.item_id === 'string' ? a.item_id.trim() : '';
    if (itemId) {
      if (itemId === 'apparel_bundle' || isIntimateText(itemId)) return true;
      const row = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
        'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
        itemId,
      );
      if (row && isIntimateItem(row, c)) return true;
    }
    const item = typeof a.item === 'string' ? a.item.trim() : '';
    if (item) {
      if (item === 'apparel_bundle' || isIntimateText(item)) return true;
      const row = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
        'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
        item,
      );
      if (row && isIntimateItem(row, c)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** 判定一条回执 JSON（request_receipts.response）是否涉及 intimate 服饰或丝绒私语。 */
export function isIntimateReceiptResponse(c: CityService, resp: Record<string, unknown>): boolean {
  try {
    if (isIntimatePlaceId(resp.resolved_to)) return true;

    if (resp.trip && typeof resp.trip === 'object' && !Array.isArray(resp.trip)) {
      const trip = resp.trip as Record<string, unknown>;
      if (isIntimatePlaceId(trip.from) || isIntimatePlaceId(trip.to)) return true;
      if (Array.isArray(trip.legs)) {
        for (const leg of trip.legs) {
          if (leg && typeof leg === 'object') {
            const l = leg as Record<string, unknown>;
            if (isIntimatePlaceId(l.from) || isIntimatePlaceId(l.to)) return true;
          }
        }
      }
    }

    if (typeof resp.order_id === 'string' && resp.order_id.trim()) {
      const order = c.db.get<{ place_id: string; sku: string; type: string } & Row>(
        'SELECT place_id, sku, type FROM orders WHERE order_id = ?',
        resp.order_id.trim(),
      );
      if (order && (isIntimatePlaceId(order.place_id) || isIntimateItem({ sku: order.sku, type: order.type, place_id: order.place_id }, c))) {
        return true;
      }
    }

    for (const key of ['item', 'given', 'stored', 'taken', 'placed', 'removed', 'deposit'] as const) {
      const sub = resp[key];
      if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
        const s = sub as Record<string, unknown>;
        if (isIntimatePlaceId(s.place_id) || isIntimatePlaceId(s.place)) return true;
        if (s.type !== undefined || s.item_id !== undefined || s.sku !== undefined) {
          if (isIntimateItem(s, c)) return true;
        }
      }
    }

    return false;
  } catch {
    return true;
  }
}

/** 判定一条 owner_action_log 行是否涉及 intimate 服饰或丝绒私语（读时二次兜底，保护历史记录）。 */
export function isIntimateActionLogRow(
  c: CityService,
  residentId: string,
  row: {
    request_id?: string | null;
    action_type?: string | null;
    action_summary?: string | null;
    say?: string | null;
    fix?: string | null;
    detail_json?: string | null;
  },
): boolean {
  try {
    const summary = typeof row.action_summary === 'string' ? row.action_summary : '';
    if (isIntimateText(summary) || isIntimateText(row.say) || isIntimateText(row.fix) || isIntimateText(row.detail_json)) {
      return true;
    }

    const itemIds = summary.match(ITEM_ID_TOKEN_RE);
    if (itemIds) {
      for (const id of itemIds) {
        const itemRow = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
          'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
          id,
        );
        if (itemRow && isIntimateItem(itemRow, c)) return true;
      }
    }

    if (summary.includes('apparel_bundle')) {
      // 未能从具体 item_id 证实为 sfw → fail-closed
      if (!itemIds || itemIds.length === 0) return true;
      const allVerifiedSfw = itemIds.every((id) => {
        const itemRow = c.db.get<{ item_id: string; type: string; origin_json: string | null; meta_json: string | null } & Row>(
          'SELECT item_id, type, origin_json, meta_json FROM items WHERE item_id = ?',
          id,
        );
        return Boolean(itemRow) && !isIntimateItem(itemRow, c);
      });
      if (!allVerifiedSfw) return true;
    }

    const reqId = typeof row.request_id === 'string' ? row.request_id.trim() : '';
    if (reqId) {
      const receipt = c.db.get<{ response: string } & Row>(
        'SELECT response FROM request_receipts WHERE resident_id = ? AND request_id = ?',
        residentId,
        reqId,
      );
      if (receipt) {
        try {
          const parsed = JSON.parse(String(receipt.response ?? '{}')) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && isIntimateReceiptResponse(c, parsed)) return true;
        } catch {
          return true;
        }
      }
    }

    return false;
  } catch {
    return true;
  }
}
