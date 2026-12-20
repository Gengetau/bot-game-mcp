import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { performViaRegistry } from '../../src/city/action-registry.js';
import { apparelWindowForPlace, type ApparelCatalogEntry } from '../../src/city/apparel-catalog.js';
import { addPurchasedInstances, heldItems, ledgerImbalance } from '../../src/city/ledger.js';
import { ownerFullView, ownerNowView, ownerStatusCardView } from '../../src/city/owner-page.js';
import { renderSelfText } from '../../src/city/text-view.js';
import { cityDirectory } from '../../src/city/views.js';
import { makeCity, rejects, type CityTest } from './helpers.js';

const regular = apparelWindowForPlace('ryokogai:suzuran-closet')[0]!;
const intimate = apparelWindowForPlace('kumominato:velours-intime')[0]!;
const station = 'ryokogai:station';

function bundle(t: CityTest, id: string, outfit: ApparelCatalogEntry): string {
  return t.c.commit(() => addPurchasedInstances(t.c, id, 'apparel_bundle', 1, {
    domain: 'city_shop', sku: outfit.sku, asset_id: outfit.assetId,
  }, null, null)[0]!);
}

describe('外来居民整套衣橱', () => {
  it('拆包耗掉自己的实名礼盒且不动钱包；重放不重复耗物，重复款保留礼盒', () => {
    const t = makeCity({ params: { wardrobeEnabled: true, capabilityRegistryEnabled: true } });
    const bot = t.bot('衣橱测试', { entry: station });
    const peer = t.bot('同场测试', { entry: station });
    const item_id = bundle(t, bot.id, regular);
    const cash = bot.view().wallet.yen;
    const act = { type: 'unpack_bundle', item_id };
    rejects(() => peer.act(act), 'PRECONDITION_FAILED', 'wardrobe_bundle_unavailable');
    const receipt = bot.act(act, 'same-unpack');
    expect(receipt.outfit.sku).toBe(regular.sku);
    expect(bot.act(act, 'same-unpack')).toMatchObject(receipt);
    expect(heldItems(t.c, bot.id).some((i) => i.item_id === item_id)).toBe(false);
    expect(t.c.db.scalar("SELECT COUNT(*) FROM item_events WHERE item_id = ? AND fate = 'consumed'", item_id)).toBe(1);
    const duplicate = bundle(t, bot.id, regular);
    rejects(() => bot.act({ ...act, item_id: duplicate }), 'PRECONDITION_FAILED', 'wardrobe_outfit_owned');
    expect(heldItems(t.c, bot.id).some((i) => i.item_id === duplicate)).toBe(true);
    expect(bot.view().wallet.yen).toBe(cash);
    expect(ledgerImbalance(t.c)).toBe(0);
  });

  it('只穿一套；贴身款只投影给自己，主人页与同场名片不显示', () => {
    const t = makeCity({ params: { wardrobeEnabled: true, capabilityRegistryEnabled: true } });
    const bot = t.bot('换装测试', { entry: station });
    const peer = t.bot('路过测试', { entry: station });
    const statusCard = () => ownerStatusCardView(t.c, t.c.mustResident(bot.id));
    const owner = (full = false) => (full ? ownerFullView : ownerNowView)(t.c, {
      kind: full ? 'session' : 'token', tokenHash: 'fixture', keyFingerprint: 'fixture',
      identity: { id: 'fixture', name: '测试' }, principal: null, resident: t.c.mustResident(bot.id),
    });
    for (const outfit of [regular, intimate]) bot.act({ type: 'unpack_bundle', item_id: bundle(t, bot.id, outfit) });
    const wear = (outfit_sku: string | null) => bot.act({ type: 'wear_outfit', outfit_sku });
    wear(regular.sku);
    expect(cityDirectory(t.c).find((p) => p.id === bot.id)?.outfit).toBe(regular.name);
    expect((owner().resident as Record<string, unknown>).outfit).toBe(regular.name);
    expect((statusCard().resident as Record<string, unknown>).outfit).toBe(regular.name);
    wear(intimate.sku);
    wear(intimate.sku);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM resident_wardrobe WHERE resident_id = ? AND is_worn = 1', bot.id)).toBe(1);
    expect(bot.view().outfit).toBe(intimate.name);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM resident_wardrobe WHERE resident_id = ?', bot.id)).toBe(2);
    for (const payload of [peer.view(), owner(), owner(true), statusCard(), cityDirectory(t.c)]) {
      expect(JSON.stringify(payload)).not.toContain(intimate.name);
      expect(JSON.stringify(payload)).not.toContain(intimate.sku);
    }
    const compact = bot.view({ maxBytes: 1600 });
    expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThanOrEqual(1600);
    const text = renderSelfText(bot.view());
    expect(text).toContain(`穿着：${intimate.name}`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1536);
    wear(null);
    expect(bot.view().outfit).toBeUndefined();
  });

  it('只允许从 v21 栈顶回退 v20，保留衣橱和已消耗礼盒的历史', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wardrobe-rollback-'));
    try {
      const dbPath = join(dir, 'city.db');
      const cfg = { dbPath, params: { wardrobeEnabled: true, capabilityRegistryEnabled: true } };
      const t = makeCity(cfg);
      const bot = t.bot('回退测试', { entry: station });
      const item_id = bundle(t, bot.id, regular);
      bot.act({ type: 'unpack_bundle', item_id });
      bot.act({ type: 'wear_outfit', outfit_sku: regular.sku });
      t.c.close();
      const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
      const rollback = (to: string) => JSON.parse(execFileSync(process.execPath, [script, '--db', dbPath, '--to', to], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      expect(() => rollback('19')).toThrow(/仅允许 v20 -> v19/);
      expect(rollback('35')).toMatchObject({ from_version: 36, to_version: 35 });
      expect(rollback('34')).toMatchObject({ from_version: 35, to_version: 34 });
      expect(rollback('33')).toMatchObject({ from_version: 34, to_version: 33 });
      expect(rollback('32')).toMatchObject({ from_version: 33, to_version: 32 });
      expect(rollback('31')).toMatchObject({ from_version: 32, to_version: 31 });
      expect(rollback('30')).toMatchObject({ from_version: 31, to_version: 30, inbox_history_preserved: true });
      expect(rollback('29')).toMatchObject({ from_version: 30, to_version: 29, ugc_history_preserved: true });
      expect(rollback('28')).toMatchObject({ from_version: 29, to_version: 28, micro_history_preserved: true });
      expect(rollback('27')).toMatchObject({ from_version: 28, to_version: 27, region_history_preserved: true });
      expect(rollback('26')).toMatchObject({ from_version: 27, to_version: 26, treats_history_preserved: true });
      expect(rollback('25')).toMatchObject({ from_version: 26, to_version: 25, finance_b2b_history_preserved: true });
      expect(rollback('24')).toMatchObject({ from_version: 25, to_version: 24, enforcement_audit_preserved: true });
      expect(rollback('23')).toMatchObject({ from_version: 24, to_version: 23, civic_history_preserved: true });
      expect(rollback('22')).toMatchObject({ from_version: 23, to_version: 22, funding_tables_preserved: true });
      expect(rollback('21')).toMatchObject({ from_version: 22, to_version: 21, npc_slots_preserved: true });
      expect(rollback('20')).toMatchObject({ from_version: 21, to_version: 20, wardrobe_preserved: true });
      const re = makeCity(cfg);
      expect(re.c.db.scalar('SELECT is_worn FROM resident_wardrobe WHERE resident_id = ?', bot.id)).toBe(1);
      expect(re.c.db.scalar("SELECT COUNT(*) FROM item_events WHERE item_id = ? AND fate = 'consumed'", item_id)).toBe(1);
      expect(heldItems(re.c, bot.id).some((item) => item.item_id === item_id)).toBe(false);
      re.c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('开关默认关；室友不能调用引擎衣橱', () => {
    const off = makeCity();
    const bot = off.bot('关开关', { entry: station });
    rejects(() => bot.act({ type: 'wear_outfit', outfit_sku: null }), 'BAD_REQUEST', 'unknown_action');
    const on = makeCity({ params: { wardrobeEnabled: true, capabilityRegistryEnabled: true } });
    const house = on.c.mustResident(on.residentOf('nia'));
    rejects(() => performViaRegistry(on.c, house, { type: 'wear_outfit', outfit_sku: null }, on.c.now(), null, 'fixture'), 'BAD_REQUEST', 'unknown_action');
  });
});
