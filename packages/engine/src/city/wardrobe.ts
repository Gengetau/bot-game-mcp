import { apparelBySku, type ApparelCatalogEntry } from './apparel-catalog.js';
import { cityPrecondition } from './errors.js';
import { invalidateHome } from './home-watch.js';
import { heldItems, takeItems, trustedAssetIdOf, type ItemRow } from './ledger.js';
import type { CityResident, CityService } from './service.js';

export function wardrobeAvailable(c: CityService, r: CityResident): boolean {
  return c.wardrobeEffective && r.origin !== 'house';
}

function bundleOutfit(row: ItemRow | undefined): ApparelCatalogEntry | undefined {
  if (!row || row.borrowed_from !== null || row.origin_ref !== null) return undefined;
  const assetId = trustedAssetIdOf(row);
  if (!assetId) return undefined;
  // 服饰编号只取自商店原始凭据，不相信客户端的标签和可修改的物品元数据。
  const origin = JSON.parse(row.origin_json!) as { sku?: unknown };
  const item = typeof origin.sku === 'string' ? apparelBySku(origin.sku) : undefined;
  return item?.assetId === assetId ? item : undefined;
}

function owns(c: CityService, resident: string, sku: string): boolean {
  return c.db.scalar('SELECT COUNT(*) FROM resident_wardrobe WHERE resident_id = ? AND outfit_sku = ?', resident, sku) > 0;
}

function wearingSku(c: CityService, resident: string): string | undefined {
  return c.db.get<{ outfit_sku: string }>(
    'SELECT outfit_sku FROM resident_wardrobe WHERE resident_id = ? AND is_worn = 1', resident,
  )?.outfit_sku;
}

/** 对外投影只给公开款名字；连贴身款的编号、类别和是否穿着都不返回。 */
export function wearingName(c: CityService, r: CityResident, self = false): string | undefined {
  if (!wardrobeAvailable(c, r)) return undefined;
  const sku = wearingSku(c, r.resident_id);
  const outfit = sku ? apparelBySku(sku) : undefined;
  return outfit && (self || outfit.tier === 'sfw') ? outfit.name : undefined;
}

export function unpackIssue(c: CityService, r: CityResident, itemId: string): { reason: string; say: string } | undefined {
  const outfit = bundleOutfit(heldItems(c, r.resident_id).find((row) => row.item_id === itemId));
  if (!outfit) return { reason: 'wardrobe_bundle_unavailable', say: '只能拆自己随身携带、不是借来且有商店记录的服饰礼盒。' };
  if (owns(c, r.resident_id, outfit.sku)) return { reason: 'wardrobe_outfit_owned', say: '衣橱里已有这一套，礼盒没有拆。' };
}

export function unpackCandidates(c: CityService, r: CityResident): { item_id: string }[] {
  return heldItems(c, r.resident_id).flatMap((row) => {
    const outfit = bundleOutfit(row);
    return outfit && !owns(c, r.resident_id, outfit.sku) ? [{ item_id: row.item_id }] : [];
  }).slice(0, 6);
}

export function unpackBundle(c: CityService, r: CityResident, itemId: string): Record<string, unknown> {
  const issue = unpackIssue(c, r, itemId);
  if (issue) throw cityPrecondition(issue.say, issue.reason);
  const outfit = bundleOutfit(heldItems(c, r.resident_id).find((row) => row.item_id === itemId))!;
  c.db.run('INSERT INTO resident_wardrobe(resident_id, outfit_sku, acquired_at) VALUES (?, ?, ?)', r.resident_id, outfit.sku, c.now());
  // 衣橱不是物品表，但原盒仍按既有 consumed 流水记账，双方在同一事务提交。
  takeItems(c, r.resident_id, { itemId }, 1, null, 'consumed');
  return { status: 'completed', outfit: { sku: outfit.sku, name: outfit.name } };
}

export function wearIssue(c: CityService, r: CityResident, sku: string | null): { reason: string; say: string } | undefined {
  if (sku !== null && (!apparelBySku(sku) || !owns(c, r.resident_id, sku))) {
    return { reason: 'wardrobe_outfit_unavailable', say: '只能穿自己衣橱里的套装。' };
  }
}

export function wearCandidates(c: CityService, r: CityResident): { outfit_sku: string | null }[] {
  const other = c.db.all<{ outfit_sku: string }>(
    'SELECT outfit_sku FROM resident_wardrobe WHERE resident_id = ? AND is_worn = 0 ORDER BY acquired_at DESC, outfit_sku LIMIT 6',
    r.resident_id,
  ).filter((row) => apparelBySku(row.outfit_sku));
  return wearingSku(c, r.resident_id) ? [{ outfit_sku: null }, ...other] : other;
}

export function wearOutfit(c: CityService, r: CityResident, sku: string | null): Record<string, unknown> {
  const issue = wearIssue(c, r, sku);
  if (issue) throw cityPrecondition(issue.say, issue.reason);
  const outfit = sku === null ? undefined : apparelBySku(sku);
  c.db.run('UPDATE resident_wardrobe SET is_worn = 0 WHERE resident_id = ? AND is_worn = 1', r.resident_id);
  if (outfit) c.db.run('UPDATE resident_wardrobe SET is_worn = 1 WHERE resident_id = ? AND outfit_sku = ?', r.resident_id, outfit.sku);
  invalidateHome(c, r.resident_id);
  return { status: 'completed', outfit: outfit ? { sku: outfit.sku, name: outfit.name } : null };
}
