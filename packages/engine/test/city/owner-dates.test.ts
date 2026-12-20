/**
 * 晴空都 V2.0d（#747）主人邀约综合测试：
 *  1. 目录（3 家预约餐厅 + 3 家礼物商店 + 8 件礼物 carry_home:true）与 mappings v7，且关开关时全员均可逛礼物店并带回家；
 *  2. 功能开关 city.ownerDates.enabled 默认关（除 GET /owner/wallet 外均 409 disabled），运行期与重启切关作废未结账订位且已付款礼物照常送达；
 *  3. 主人建档（支持小屋室友与外部居民、幂等重放、request_conflict）、权限隔离（禁止进城/票据/网页会话、不占公开昵称）与虚拟钱包补额；
 *  4. 档期查询、订位生命周期、满房与不重叠时段复用、锁位自动过期、ISO/ms 时间与全部 409 reason 码；
 *  5. 入席窗口（too_early / too_late）、双顺序赴约（kept）、到点自动结账与提前 finish（不自动送回室友）、三类爽约（owner / resident / both 零扣费）；
 *  6. 送礼（in_person 仅 kept 有效且入随身包可带回家；next_hour 下整点送达，室友写 house_inbox、外部居民入包发私有事件且不污染 house_inbox）；
 *  7. 停机重启恢复（跨 hold_until / start_at+30m / end_at / next_hour）与 MUST_COMPLETE_JOBS 退避重试；
 *  8. 隐私隔离（包间不进公开视图/网页/名录/目录/出口；主人不进公开/旁观者视图、事件流或 orders；包间内仅约会对象可见）；
 *  9. Schema v9 → v8 降级门禁（未终结订位/待送礼物/待执行作业/主人在城均拦截）、备份、冻结保留与无损重升 v9；
 * 10. 真实 HTTP 隔离实例冒烟用例（鉴权、建档补额、查档、订位确认、室友携 owner_date_id 出门、快进、入席、当面送礼、自动结账、house-inbox、对账 + Ajv Schema 校验）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/ids.js';
import { SqliteDb } from '../../src/core/sqlite.js';
import { localToUtc } from '../../src/core/time.js';
import { CITY_SCHEMA, CITY_SCHEMA_VERSION } from '../../src/city/db.js';
import { renderCityPage } from '../../src/city/http.js';
import {
  ARRIVE_EARLY_MS,
  ARRIVE_LATE_MS,
  BRIDGE,
  CITY_CATALOG_VERSION,
  GIFT_ITEM_TYPES,
  MAPPINGS,
  OWNER_PROVIDER,
  OWNER_TOPUP,
  SHOPS,
  accountBalance,
  arriveOwnerReservation,
  cancelOwnerReservation,
  cityDirectory,
  cityHeartbeat,
  citySessionAuth,
  claimCityControl,
  commitVisit,
  confirmOwnerReservation,
  createOwnerGift,
  createOwnerPrincipal,
  createOwnerReservation,
  enterCity,
  exchangeCityTicket,
  findGiftGood,
  finishOwnerReservation,
  getOwnerReservation,
  getOwnerGiftByRequest,
  getOwnerWallet,
  giftShopPlaces,
  heldItems,
  isCarryHome,
  isOwnerDatesEnabled,
  isPrivateRoom,
  itemType,
  kernelItemOf,
  ledgerImbalance,
  listOwnerVenues,
  place,
  prepareVisit,
  privateRoomPlaceId,
  publicCityView,
  publicPlaces,
  readHouseInbox,
  reservationPlaces,
  runReconcile,
  selfView,
  setOwnerDatesEnabled,
  topupOwnerWallet,
  updateResidentProfile,
  validateCatalog,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';
import { createIsolatedCityHarness, type IsolatedCityHarness } from './test-harness.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const bridgeSchema = JSON.parse(readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(bridgeSchema);

function expectSchemaValid(def: string, value: unknown, label = def): void {
  const fn = ajv.getSchema(`${bridgeSchema.$id}#/$defs/${def}`);
  if (!fn) throw new Error(`缺少 schema 定义 $defs/${def}`);
  if (!fn(value)) {
    throw new Error(`${label} 不符合 $defs/${def}：${ajv.errorsText(fn.errors, { separator: '；' })}`);
  }
}

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const MIZUNE = 'hiyorizaka:kappo-mizune';
const SEIRYO = 'ryokogai:seiryo';
const KUMOKAIDAN = 'kumominato:kumokaidan';
const KAWAHANA = 'hiyorizaka:kawahana';
const SHIROZATO = 'ryokogai:shirozato';
const SHIOBAKO = 'kumominato:shiobako';

const tmpDirs: string[] = [];
const harnesses: IsolatedCityHarness[] = [];

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (harnesses.length) {
    await harnesses.pop()!.close({ cleanup: true });
  }
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 建档 + 补额测试辅助，避免每个用例重复样板。 */
function setupOwner(
  t: ReturnType<typeof makeCity>,
  opts: { residentIds?: string[]; displayName?: string; topupYen?: number; tag?: string } = {},
) {
  const tag = opts.tag ?? 'setup';
  const principal = createOwnerPrincipal(t.c, {
    request_id: `owner-prin-${tag}`,
    display_name: opts.displayName ?? '约会同行人',
    resident_ids: opts.residentIds ?? ['nia', 'claire'],
  });
  if ((opts.topupYen ?? 0) > 0) {
    topupOwnerWallet(t.c, {
      request_id: `owner-topup-${tag}`,
      owner_id: principal.owner_id,
      amount: opts.topupYen,
    });
  }
  return principal;
}

describe('V2.0d 1：目录（3 预约餐厅 + 3 礼物商店 + 8 件礼物）与 mappings v7', () => {
  it('3 家预约餐厅、14 间隐藏包间、3 家礼物商店与 8 件礼物规格齐全并通过 validateCatalog', () => {
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(MAPPINGS.version).toBe(9);
    expect(validateCatalog()).toEqual([]);
    expect(publicPlaces()).toHaveLength(35);

    const expectedSlots = ['17:30', '18:00', '18:30', '19:00', '19:30', '20:00'];
    const venues = reservationPlaces();
    expect(venues.map((v) => v.id)).toEqual([MIZUNE, SEIRYO, KUMOKAIDAN]);

    expect(place(MIZUNE)?.reservation).toMatchObject({
      reservationOnly: true,
      slots: expectedSlots,
      privateRooms: 6,
      courses: [
        { id: 'mizune_a', name: '水音·旬彩怀石', priceYen: 9000, durationMinutes: 120 },
        { id: 'mizune_b', name: '水音·特选割烹', priceYen: 14000, durationMinutes: 120 },
      ],
    });
    expect(place(SEIRYO)?.reservation).toMatchObject({
      reservationOnly: true,
      slots: expectedSlots,
      privateRooms: 4,
      courses: [
        { id: 'seiryo_a', name: '星棱·主厨晚宴', priceYen: 12000, durationMinutes: 120 },
        { id: 'seiryo_b', name: '星棱·甄选品鉴', priceYen: 16000, durationMinutes: 120 },
      ],
    });
    expect(place(KUMOKAIDAN)?.reservation).toMatchObject({
      reservationOnly: true,
      slots: expectedSlots,
      privateRooms: 4,
      courses: [
        { id: 'kumokaidan_a', name: '云阶·法式经典', priceYen: 15000, durationMinutes: 150 },
        { id: 'kumokaidan_b', name: '云阶·云端主厨', priceYen: 20000, durationMinutes: 150 },
      ],
    });

    // 14 间隐藏包间（6 + 4 + 4）均不出现在 publicPlaces 中
    const pubIds = new Set(publicPlaces().map((p) => p.id));
    for (const v of venues) {
      for (let n = 1; n <= v.reservation!.privateRooms; n++) {
        const room = place(privateRoomPlaceId(v.id, n));
        expect(room).toBeDefined();
        expect(room!.hidden).toBe(true);
        expect(isPrivateRoom(room)).toBe(true);
        expect(room!.privateRoomOf).toBe(v.id);
        expect(room!.roomNumber).toBe(n);
        expect(pubIds.has(room!.id)).toBe(false);
      }
    }

    // 3 家礼物商店与 8 件礼物价格与映射核对
    expect(giftShopPlaces().map((s) => s.id)).toEqual([KAWAHANA, SHIROZATO, SHIOBAKO]);
    const expectedGifts: Record<string, { placeId: string; price: number; edible: boolean; kind: 'thing' | 'food' }> = {
      gift_bouquet_small: { placeId: KAWAHANA, price: 2500, edible: false, kind: 'thing' },
      gift_bouquet: { placeId: KAWAHANA, price: 6000, edible: false, kind: 'thing' },
      gift_flower_basket: { placeId: KAWAHANA, price: 12000, edible: false, kind: 'thing' },
      gift_macaron_box: { placeId: SHIROZATO, price: 2800, edible: true, kind: 'food' },
      gift_whole_cake: { placeId: SHIROZATO, price: 4500, edible: true, kind: 'food' },
      gift_aroma_candle: { placeId: SHIOBAKO, price: 3500, edible: false, kind: 'thing' },
      gift_hair_ornament: { placeId: SHIOBAKO, price: 4800, edible: false, kind: 'thing' },
      gift_bracelet: { placeId: SHIOBAKO, price: 15000, edible: false, kind: 'thing' },
    };
    expect([...GIFT_ITEM_TYPES].sort()).toEqual(Object.keys(expectedGifts).sort());
    for (const [id, spec] of Object.entries(expectedGifts)) {
      const def = itemType(id);
      expect(def).toBeDefined();
      expect(def!.kind).toBe(spec.kind);
      expect(isCarryHome(id)).toBe(true);
      const good = findGiftGood(id);
      expect(good?.place.id).toBe(spec.placeId);
      expect(good?.good.priceYen).toBe(spec.price);
      expect(kernelItemOf(id)).toEqual({ kind: 'gift', item: id });
      const mapRow = MAPPINGS.items.find((m) => m.engine_type === id);
      expect(mapRow?.edible).toBe(spec.edible);
    }
  });

  it('关开关时礼物商店对室友与外部居民照常开放，购买的礼物可随结算带回家', () => {
    const t = makeCity({ at: jst('2026-11-17', 14, 0) });
    expect(isOwnerDatesEnabled(t.c)).toBe(false);

    // 外部居民在白砂糖房购买马卡龙礼盒并品尝
    const bot = t.bot('访客A', { entry: 'ryokogai:station' });
    bot.go(SHIROZATO);
    bot.act({ type: 'buy', sku: 'gift_macaron_box', qty: 1 });
    expect(heldItems(t.c, bot.id).some((i) => i.type === 'gift_macaron_box' && i.quantity === 1)).toBe(true);
    bot.act({ type: 'consume', item: 'gift_macaron_box' });
    expect(heldItems(t.c, bot.id).some((i) => i.type === 'gift_macaron_box')).toBe(false);

    // 小屋室友在川花买小花束并正常回家结算带回
    const k = t.kernel('nia');
    k.depart({ yen: 10_000, to: KAWAHANA, returnIn: 3 * HOUR });
    t.run(20 * MIN);
    k.act({ type: 'buy', sku: 'gift_bouquet_small', qty: 1 });
    k.returnRequest('买好花束回家');
    t.run(30 * MIN);
    k.pull();
    expect(k.settlement).not.toBeNull();
    expect(k.settlement!.items).toContainEqual(
      expect.objectContaining({
        fate: 'back',
        type: 'gift_bouquet_small',
        qty: 1,
        kernel: { kind: 'gift', item: 'gift_bouquet_small' },
      }),
    );
    k.release();
    expect(runReconcile(t.c, 'gift-shop-off').ok).toBe(true);
  });
});

describe('V2.0d 2：功能开关 city.ownerDates.enabled（默认关与开切关作废）', () => {
  it('默认关：除 GET /owner/wallet 外所有 /owner/* 均返回 409 disabled', () => {
    const t = makeCity({ at: jst('2026-11-17', 15, 0) });
    expect(isOwnerDatesEnabled(t.c)).toBe(false);

    rejects(
      () => createOwnerPrincipal(t.c, { request_id: 'off-prin-0001', display_name: '同行人', resident_ids: ['nia'] }),
      'CONFLICT',
      'disabled',
    );
    rejects(() => listOwnerVenues(t.c, '2026-11-17'), 'CONFLICT', 'disabled');

    // 先开启建档并补额，再切回关闭
    setOwnerDatesEnabled(t.c, true);
    const owner = setupOwner(t, { topupYen: 50_000, tag: 'off-check' });
    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t.c, {
      request_id: 'off-resv-0001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 0),
    });
    setOwnerDatesEnabled(t.c, false);

    // 仅钱包查询在关开关时仍可用
    const w = getOwnerWallet(t.c, owner.owner_id);
    expect(w.balance_yen).toBe(50_000);
    expect(w.available_yen).toBe(50_000);

    // 其余全部返回 409 disabled
    rejects(
      () => topupOwnerWallet(t.c, { request_id: 'off-topup-0001', owner_id: owner.owner_id, amount: 1000 }),
      'CONFLICT',
      'disabled',
    );
    rejects(() => listOwnerVenues(t.c, '2026-11-17'), 'CONFLICT', 'disabled');
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'off-resv-0002',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          course: 'mizune_a',
          start_at: startAt,
          hold_until: jst('2026-11-17', 17, 0),
        }),
      'CONFLICT',
      'disabled',
    );
    rejects(() => getOwnerReservation(t.c, resv.reservation_id), 'CONFLICT', 'disabled');
    rejects(() => confirmOwnerReservation(t.c, resv.reservation_id), 'CONFLICT', 'disabled');
    rejects(() => cancelOwnerReservation(t.c, resv.reservation_id, { by: 'owner' }), 'CONFLICT', 'disabled');
    rejects(() => arriveOwnerReservation(t.c, resv.reservation_id), 'CONFLICT', 'disabled');
    rejects(() => finishOwnerReservation(t.c, resv.reservation_id), 'CONFLICT', 'disabled');
    rejects(
      () =>
        createOwnerGift(t.c, {
          request_id: 'off-gift-0001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          item: 'gift_bouquet_small',
          deliver: 'next_hour',
        }),
      'CONFLICT',
      'disabled',
    );
  });

  it('运行期 ON → OFF：held/confirmed/kept 统一作废为 disabled、移出包间不送回家、已付款 next_hour 礼物照常送达', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 30), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { topupYen: 100_000, tag: 'toggle-off' });
    const startAt = jst('2026-11-17', 18, 0);

    // 1. kept 订位（nia 与主人均已在包间）
    const keptResv = createOwnerReservation(t.c, {
      request_id: 'tog-resv-kept-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-kept-001',
    });
    confirmOwnerReservation(t.c, keptResv.reservation_id);

    // 2. confirmed 订位
    const confResv = createOwnerReservation(t.c, {
      request_id: 'tog-resv-conf-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-17', 19, 30),
      hold_until: jst('2026-11-17', 19, 0),
      owner_date_id: 'od-conf-001',
    });
    confirmOwnerReservation(t.c, confResv.reservation_id);

    // 3. held 订位
    const heldResv = createOwnerReservation(t.c, {
      request_id: 'tog-resv-held-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: KUMOKAIDAN,
      course: 'kumokaidan_a',
      start_at: jst('2026-11-17', 20, 0),
      hold_until: jst('2026-11-17', 19, 30),
      owner_date_id: 'od-held-001',
    });

    // nia 携 owner_date_id 出门赴约并进入包间
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-kept-001',
    });
    kNia.commit();
    t.run(20 * MIN); // 17:50，nia 已在 room-1，且在入席窗口内
    const arrived = arriveOwnerReservation(t.c, keptResv.reservation_id);
    expect(arrived.status).toBe('kept');

    // 下一笔 next_hour 礼物（17:50 下单 → 18:00 送达）
    const gift = createOwnerGift(t.c, {
      request_id: 'tog-gift-next-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      item: 'gift_bouquet_small',
      note: '关开关后也要送到',
      deliver: 'next_hour',
    });
    expect(gift.status).toBe('pending');
    expect(gift.deliver_at).toBe(jst('2026-11-17', 18, 0));

    // 切关功能开关
    setOwnerDatesEnabled(t.c, false);

    // 3 条未结束订位全部变为 cancelled / disabled
    const rows = t.c.db.all<any>(
      'SELECT reservation_id, status, cancel_by, cancel_reason FROM reservations WHERE reservation_id IN (?,?,?)',
      keptResv.reservation_id,
      confResv.reservation_id,
      heldResv.reservation_id,
    );
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.status).toBe('cancelled');
      expect(r.cancel_by).toBe('system');
      expect(r.cancel_reason).toBe('disabled');
    }

    // 主人已离场，nia 回到餐厅大厅且访问保持 active（绝不自动回家）
    const ownerRow = t.c.mustResident(owner.owner_id);
    expect(ownerRow.in_city).toBe(0);
    expect(ownerRow.place_id).toBeNull();
    const niaRow = t.c.mustResident(t.residentOf('nia'));
    expect(niaRow.place_id).toBe(MIZUNE);
    expect(kNia.describe().state).toBe('active');

    // 未结账的 kept 作废不扣套餐费，仅扣了礼物的 ¥2,500
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(100_000 - 2500);

    // house_inbox 收到 3 条 owner_date_void
    const voids = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_date_void');
    expect(voids.map((v) => v.payload.owner_date_id).sort()).toEqual(['od-conf-001', 'od-held-001', 'od-kept-001']);
    for (const v of voids) expect(v.payload.reason).toBe('disabled');

    // 推进到 18:00：已付款的 next_hour 礼物在关开关状态下依然准时送达
    t.run(15 * MIN);
    const giftRow = t.c.db.get<any>('SELECT status, delivered_at FROM owner_gift_orders WHERE gift_id = ?', gift.gift_id);
    expect(giftRow.status).toBe('delivered');
    expect(giftRow.delivered_at).toBe(jst('2026-11-17', 18, 0));
    const delivered = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_gift_delivered');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.payload).toMatchObject({
      gift_id: gift.gift_id,
      resident_id: 'claire',
      item: 'gift_bouquet_small',
      note: '关开关后也要送到',
      deliver: 'next_hour',
    });
    expect(runReconcile(t.c, 'toggle-off-after-gift').ok).toBe(true);
  });

  it('重启切关 ON → OFF：文件库关开关重启后自动作废未结束订位，已付款礼物照常补送', () => {
    const dir = makeTmpDir('owner-restart-off-');
    const file = join(dir, 'city.db');
    const t1 = makeCity({ dbPath: file, at: jst('2026-11-17', 17, 40), ownerDates: { enabled: true } });
    const owner = setupOwner(t1, { topupYen: 50_000, tag: 'rst-off' });
    const resv = createOwnerReservation(t1.c, {
      request_id: 'rst-off-resv-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst('2026-11-17', 18, 0),
      hold_until: jst('2026-11-17', 17, 55),
      owner_date_id: 'od-rst-off-1',
    });
    confirmOwnerReservation(t1.c, resv.reservation_id);
    const gift = createOwnerGift(t1.c, {
      request_id: 'rst-off-gift-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      item: 'gift_aroma_candle',
      deliver: 'next_hour',
    });
    t1.c.close();

    // 以关闭开关方式在 18:05 重启
    const t2 = makeCity({ dbPath: file, at: jst('2026-11-17', 18, 5), ownerDates: { enabled: false } });
    const rRow = t2.c.db.get<any>('SELECT status, cancel_reason FROM reservations WHERE reservation_id = ?', resv.reservation_id);
    expect(rRow).toEqual({ status: 'cancelled', cancel_reason: 'disabled' });
    const gRow = t2.c.db.get<any>('SELECT status FROM owner_gift_orders WHERE gift_id = ?', gift.gift_id);
    expect(gRow.status).toBe('delivered');
    const inbox = readHouseInbox(t2.c, 0, 50).items;
    expect(inbox.some((i) => i.kind === 'owner_date_void' && i.payload.owner_date_id === 'od-rst-off-1')).toBe(true);
    expect(inbox.some((i) => i.kind === 'owner_gift_delivered' && i.payload.gift_id === gift.gift_id)).toBe(true);
    expect(runReconcile(t2.c, 'rst-off').ok).toBe(true);
    t2.c.close();
  });
});

describe('V2.0d 3：主人建档、权限隔离与虚拟钱包补额', () => {
  it('建档支持室友与外部居民、幂等重放/冲突、增量绑定且严禁公开入口登录或占用公开昵称', () => {
    const t = makeCity({ at: jst('2026-11-17', 14, 0), ownerDates: { enabled: true } });
    const extBot = t.bot('外部伙伴', { entry: 'ryokogai:station' });

    // 首次建档绑定 nia
    const p1 = createOwnerPrincipal(t.c, {
      request_id: 'prin-req-0001',
      display_name: '星夜同行人',
      resident_ids: ['nia'],
    });
    expect(p1.created).toBe(true);
    expect(p1.balance_yen).toBe(0); // 不发 firstEntryGrantYen
    expect(p1.linked_resident_ids).toEqual([t.residentOf('nia')]);

    // 验证数据库行属性
    const pRow = t.c.db.get<any>('SELECT provider, kind FROM principals WHERE principal_id = ?', p1.principal_id);
    expect(pRow).toEqual({ provider: OWNER_PROVIDER, kind: 'human' });
    const rRow = t.c.mustResident(p1.owner_id);
    expect(rRow.origin).toBe('human');
    expect(rRow.in_city).toBe(0);

    // 同 request_id 同载荷重放
    const p1Replay = createOwnerPrincipal(t.c, {
      request_id: 'prin-req-0001',
      display_name: '星夜同行人',
      resident_ids: ['nia'],
    });
    expect(p1Replay).toEqual({ ...p1, replayed: true });

    // 同 request_id 不同载荷 → 409 request_conflict
    rejects(
      () =>
        createOwnerPrincipal(t.c, {
          request_id: 'prin-req-0001',
          display_name: '另一个名字',
          resident_ids: ['nia'],
        }),
      'CONFLICT',
      'request_conflict',
    );

    // 新 request_id 追加绑定 claire（复用同一主人主体，不重复新建）
    const p2 = createOwnerPrincipal(t.c, {
      request_id: 'prin-req-0002',
      display_name: '星夜同行人',
      resident_ids: ['nia', 'claire'],
    });
    expect(p2.created).toBe(false);
    expect(p2.owner_id).toBe(p1.owner_id);
    expect(p2.linked_resident_ids).toHaveLength(2);

    // 同样支持为外部居民建档（不写死小屋室友）
    const extOwner = createOwnerPrincipal(t.c, {
      request_id: 'prin-ext-0001',
      display_name: '外部主人',
      resident_ids: [extBot.id],
    });
    expect(extOwner.created).toBe(true);
    expect(extOwner.owner_id).not.toBe(p1.owner_id);
    expect(extOwner.linked_resident_ids).toEqual([extBot.id]);

    // 公开昵称唯一性检查忽略 OWNER_PROVIDER：外部 bot 仍可使用同名「星夜同行人」进城
    const sameNameBot = t.bot('星夜同行人', { entry: 'kumominato:station' });
    expect(sameNameBot.name).toBe('星夜同行人');

    // 主人主体严禁通过公开 MCP / 网页票据 / 会话 / 心跳 / 控制权 / 改名入口操作
    const ownerPrincipal = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', p1.principal_id);
    rejects(() => enterCity(t.c, ownerPrincipal), 'FORBIDDEN', 'owner_principal_restricted');
    rejects(() => claimCityControl(t.c, p1.owner_id, 'web-client-1'), 'FORBIDDEN', 'owner_principal_restricted');
    rejects(() => updateResidentProfile(t.c, t.c.mustResident(p1.owner_id), { bio: 'test' }), 'FORBIDDEN', 'owner_principal_restricted');

    // 即使手工往库里塞一张指向主人主体的票据或会话，兑换与鉴权也会被拒
    const rawTicket = 'forged-owner-ticket-12345';
    t.c.db.run(
      'INSERT INTO login_tickets(ticket_hash, principal_id, created_at, expires_at, redeemed_at) VALUES (?,?,?,?,NULL)',
      sha256(rawTicket),
      p1.principal_id,
      t.clock.t,
      t.clock.t + 5 * MIN,
    );
    rejects(() => exchangeCityTicket(t.c, rawTicket), 'UNAUTHENTICATED', 'invalid_ticket');

    const rawSession = 'forged-owner-session-12345';
    t.c.db.run(
      'INSERT INTO web_sessions(token_hash, principal_id, csrf_token, created_at, expires_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
      sha256(rawSession),
      p1.principal_id,
      'csrf-1',
      t.clock.t,
      t.clock.t + HOUR,
    );
    expect(citySessionAuth(t.c, rawSession)).toBeNull();
    rejects(() => cityHeartbeat(t.c, p1.owner_id, 'web-client-1'), 'FORBIDDEN', 'owner_principal_restricted');
  });

  it('钱包补额（sys:owner_topup）幂等重放、冲突拒绝并正确纳入每日对账', () => {
    const t = makeCity({ at: jst('2026-11-17', 14, 0), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { tag: 'wallet' });

    const top1 = topupOwnerWallet(t.c, {
      request_id: 'topup-req-0001',
      owner_id: owner.owner_id,
      amount: 35_000,
    });
    expect(top1).toMatchObject({ owner_id: owner.owner_id, amount_yen: 35_000, balance_yen: 35_000, available_yen: 35_000 });

    // 同 request_id 幂等重放，不重复入账
    const top1Replay = topupOwnerWallet(t.c, {
      request_id: 'topup-req-0001',
      owner_id: owner.owner_id,
      amount: 35_000,
    });
    expect(top1Replay).toEqual({ ...top1, replayed: true });
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(35_000);

    // 同 request_id 不同金额 → 409 request_conflict
    rejects(
      () => topupOwnerWallet(t.c, { request_id: 'topup-req-0001', owner_id: owner.owner_id, amount: 40_000 }),
      'CONFLICT',
      'request_conflict',
    );

    // 账务平衡与对账核对（与 bridge:ai-house 及 sys:mint 完全分列）
    expect(accountBalance(t.c, OWNER_TOPUP)).toBe(-35_000);
    expect(accountBalance(t.c, BRIDGE)).toBe(0);
    expect(ledgerImbalance(t.c)).toBe(0);
    const rec = runReconcile(t.c, 'owner-topup');
    expect(rec.ok).toBe(true);
    expect(rec.owner_dates).toEqual({
      topup_count: 1,
      topup_yen: 35_000,
      settled_dates: 0,
      settled_yen: 0,
      gift_orders: 0,
      gift_yen: 0,
      owner_balance_yen: 35_000,
    });
  });
});

describe('V2.0d 4：档期查询、订位生命周期、满房与全部 409 reason 码', () => {
  it('档期动态扣减/释放、满房 409 full、不重叠时段可用、锁位自动释放与全部 409 reason 码', () => {
    const t = makeCity({ at: jst('2026-11-17', 15, 0), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { residentIds: ['nia'], topupYen: 100_000, tag: 'resv' });

    // 查档：3 家餐厅，星棱 18:00 有 4 间空闲
    const v0 = listOwnerVenues(t.c, '2026-11-17');
    expectSchemaValid('OwnerVenuesResponse', v0);
    expect(v0.venues).toHaveLength(3);
    const seiryoSlot = (v: ReturnType<typeof listOwnerVenues>, time: string) =>
      v.venues.find((x) => x.place_id === SEIRYO)!.slots.find((s) => s.time === time)!;
    expect(seiryoSlot(v0, '18:00').available_rooms).toBe(4);
    expect(seiryoSlot(v0, '18:00').bookable).toBe(true);

    // 支持带时区的 ISO 8601 字符串时间戳
    const r1 = createOwnerReservation(t.c, {
      request_id: 'resv-full-0001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: '2026-11-17T18:00:00+09:00',
      hold_until: '2026-11-17T16:00:00+09:00',
    });
    expect(r1.room_number).toBe(1);
    expect(r1.status).toBe('held');
    expect(r1.start_at).toBe(jst('2026-11-17', 18, 0));
    expect(r1.end_at).toBe(jst('2026-11-17', 20, 0));

    // 同 request_id 幂等重放 & 不同载荷冲突
    expect(
      createOwnerReservation(t.c, {
        request_id: 'resv-full-0001',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        place_id: SEIRYO,
        course: 'seiryo_a',
        start_at: '2026-11-17T18:00:00+09:00',
        hold_until: '2026-11-17T16:00:00+09:00',
      }),
    ).toEqual({ ...r1, replayed: true });
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'resv-full-0001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: SEIRYO,
          course: 'seiryo_b',
          start_at: '2026-11-17T18:00:00+09:00',
          hold_until: '2026-11-17T16:00:00+09:00',
        }),
      'CONFLICT',
      'request_conflict',
    );

    // 占满其余 3 间（18:00 确认 2 间 + 18:30 确认 1 间，与 18:00/19:00 均重叠）
    const r2 = createOwnerReservation(t.c, {
      request_id: 'resv-full-0002',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-17', 18, 0),
      hold_until: jst('2026-11-17', 16, 30),
    });
    confirmOwnerReservation(t.c, r2.reservation_id);
    // confirm 幂等
    expect(confirmOwnerReservation(t.c, r2.reservation_id).status).toBe('confirmed');

    const r3 = createOwnerReservation(t.c, {
      request_id: 'resv-full-0003',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-17', 18, 0),
      hold_until: jst('2026-11-17', 16, 30),
    });
    confirmOwnerReservation(t.c, r3.reservation_id);

    const r4 = createOwnerReservation(t.c, {
      request_id: 'resv-full-0004',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-17', 18, 30),
      hold_until: jst('2026-11-17', 16, 30),
    });
    confirmOwnerReservation(t.c, r4.reservation_id);
    expect([r1.room_number, r2.room_number, r3.room_number, r4.room_number]).toEqual([1, 2, 3, 4]);

    // 此时 18:00 满房（0 间），第 5 笔 18:00 与重叠的 19:00 均 409 full
    const vFull = listOwnerVenues(t.c, '2026-11-17');
    expect(seiryoSlot(vFull, '18:00').available_rooms).toBe(0);
    expect(seiryoSlot(vFull, '18:00').bookable).toBe(false);
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'resv-full-0005',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: SEIRYO,
          course: 'seiryo_a',
          start_at: jst('2026-11-17', 18, 0),
          hold_until: jst('2026-11-17', 16, 30),
        }),
      'CONFLICT',
      'full',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'resv-full-overlap-1900',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: SEIRYO,
          course: 'seiryo_a',
          start_at: jst('2026-11-17', 19, 0),
          hold_until: jst('2026-11-17', 16, 30),
        }),
      'CONFLICT',
      'full',
    );

    // 不重叠时段 20:00（18:00+120m=20:00，room 1/2/3 均已结束）可直接订到 room 1
    const rNonOverlap = createOwnerReservation(t.c, {
      request_id: 'resv-non-overlap-2000',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: jst('2026-11-17', 20, 0),
      hold_until: jst('2026-11-17', 19, 0),
    });
    expect(rNonOverlap.room_number).toBe(1);

    // 取消 r2 释放 room 2（含 cancel 幂等校验）
    const cancelled = cancelOwnerReservation(t.c, r2.reservation_id, { by: 'owner', reason: '改期' });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancel_by).toBe('owner');
    expect(cancelled.cancel_reason).toBe('改期');
    expect(cancelOwnerReservation(t.c, r2.reservation_id, { by: 'owner' }).status).toBe('cancelled');
    expect(seiryoSlot(listOwnerVenues(t.c, '2026-11-17'), '18:00').available_rooms).toBe(1);

    // 推进过 r1.hold_until (16:00)：锁位自动释放，状态变 cancelled / hold_expired，再确认返回 409 too_late
    t.run(65 * MIN);
    const r1Expired = getOwnerReservation(t.c, r1.reservation_id);
    expect(r1Expired.status).toBe('cancelled');
    expect(r1Expired.cancel_reason).toBe('hold_expired');
    expect(seiryoSlot(listOwnerVenues(t.c, '2026-11-17'), '18:00').available_rooms).toBe(2);
    rejects(() => confirmOwnerReservation(t.c, r1.reservation_id), 'CONFLICT', 'too_late');

    // 其余全部 409 reason 码校验：closed（非整档时间 & 非订位场所）、bad_course、too_late、not_linked
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'err-closed-slot',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          course: 'mizune_a',
          start_at: jst('2026-11-17', 17, 45),
          hold_until: jst('2026-11-17', 17, 0),
        }),
      'CONFLICT',
      'closed',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'err-closed-place',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: 'ryokogai:kissa-tomoshibi',
          course: 'mizune_a',
          start_at: jst('2026-11-17', 18, 0),
          hold_until: jst('2026-11-17', 17, 0),
        }),
      'CONFLICT',
      'closed',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'err-bad-course',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          course: 'no_such_course',
          start_at: jst('2026-11-17', 18, 0),
          hold_until: jst('2026-11-17', 17, 0),
        }),
      'CONFLICT',
      'bad_course',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'err-too-late',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          place_id: MIZUNE,
          course: 'mizune_a',
          start_at: jst('2026-11-17', 18, 0),
          hold_until: jst('2026-11-17', 16, 0), // 此时已是 16:05
        }),
      'CONFLICT',
      'too_late',
    );
    rejects(
      () =>
        createOwnerReservation(t.c, {
          request_id: 'err-not-linked',
          owner_id: owner.owner_id,
          resident_id: 'claire', // setupOwner 仅绑定了 nia
          place_id: MIZUNE,
          course: 'mizune_a',
          start_at: jst('2026-11-17', 18, 0),
          hold_until: jst('2026-11-17', 17, 0),
        }),
      'CONFLICT',
      'not_linked',
    );
  });
});

describe('V2.0d 5：入席、双顺序赴约、自动结账、提前 finish 与三类爽约', () => {
  it('入席窗口 too_early + 顺序 A（主人先到 → 室友后到）→ kept → end_at 自动结账（不自动送回）', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 0), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { topupYen: 50_000, tag: 'order-a' });
    const bystander = t.bot('大厅路人', { entry: 'ryokogai:station' });
    bystander.go(MIZUNE);
    const bystanderEvBefore = bystander.events().length;

    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t.c, {
      request_id: 'ord-a-resv-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-order-a',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);

    // 17:40 < start_at - 15m (17:45) → 409 too_early
    t.run(jst('2026-11-17', 17, 40) - t.clock.t);
    rejects(() => arriveOwnerReservation(t.c, resv.reservation_id), 'CONFLICT', 'too_early');

    // 17:45 主人先入席（仍在 confirmed 等待室友）
    t.run(5 * MIN);
    const a1 = arriveOwnerReservation(t.c, resv.reservation_id);
    expect(a1.status).toBe('confirmed');
    expect(a1.owner_arrived_at).toBe(startAt - ARRIVE_EARLY_MS);

    // 17:45 nia 携 owner_date_id 出门，步行 10 分钟于 17:55 直接进入包间（不向大厅路人广播）
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-order-a',
    });
    kNia.commit();
    t.run(12 * MIN);

    // 路人零事件；订位已转 kept，不能再取消（409 already_kept）
    expect(bystander.events().length).toBe(bystanderEvBefore);
    const kept = getOwnerReservation(t.c, resv.reservation_id);
    expect(kept.status).toBe('kept');
    expect(kept.resident_arrived_at).toBe(jst('2026-11-17', 17, 55));
    expect(kept.kept_at).toBe(jst('2026-11-17', 17, 55));
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(resv.room_place_id);
    rejects(() => cancelOwnerReservation(t.c, resv.reservation_id, { by: 'owner' }), 'CONFLICT', 'already_kept');

    // 推进至 end_at (20:00) 自动结账（9000 * 2 = 18000）
    t.run(resv.end_at - t.clock.t + MIN);
    const settled = getOwnerReservation(t.c, resv.reservation_id);
    expect(settled.status).toBe('settled');
    expect(settled.settled_total_yen).toBe(18_000);
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(50_000 - 18_000);
    expect(accountBalance(t.c, SHOPS)).toBe(18_000);

    // 主人已离场，nia 回到餐厅大厅且 visit 仍是 active（引擎绝不自动送她回家）
    expect(t.c.mustResident(owner.owner_id).in_city).toBe(0);
    expect(t.c.mustResident(owner.owner_id).place_id).toBeNull();
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(MIZUNE);
    expect(kNia.describe().state).toBe('active');

    // house_inbox 按序包含 owner_date_kept 与 owner_date_settled
    const inbox = readHouseInbox(t.c, 0, 50).items;
    expect(inbox.map((i) => i.kind)).toEqual(['owner_date_kept', 'owner_date_settled']);
    expect(inbox[0]!.payload).toEqual({
      reservation_id: resv.reservation_id,
      owner_date_id: 'od-order-a',
      resident_id: 'nia',
      place_id: MIZUNE,
    });
    expect(inbox[1]!.payload).toEqual({
      reservation_id: resv.reservation_id,
      owner_date_id: 'od-order-a',
      resident_id: 'nia',
      place_id: MIZUNE,
      total_yen: 18_000,
      ...(t.c.ownerDatesMenuEffective ? { mode: 'course', per_head_yen: 9_000 } : {}),
    });
    expect(runReconcile(t.c, 'order-a-settled').ok).toBe(true);
  });

  it('顺序 B（室友先到 → 主人后到）→ kept → 提前 /finish 结账并幂等', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 35), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { topupYen: 60_000, tag: 'order-b' });
    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t.c, {
      request_id: 'ord-b-resv-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_b', // 14,000 × 2 = 28,000
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-order-b',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);

    // 17:35 nia 出发，17:45 率先进入包间（早到 15 分钟）
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-order-b',
    });
    kNia.commit();
    t.run(20 * MIN); // 17:55
    expect(getOwnerReservation(t.c, resv.reservation_id).status).toBe('confirmed');
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(resv.room_place_id);

    // 17:55 主人后到 → 立刻转 kept
    const kept = arriveOwnerReservation(t.c, resv.reservation_id);
    expect(kept.status).toBe('kept');

    // 18:30 提前 /finish 结账，重复调用幂等不双扣
    t.run(35 * MIN);
    const finished = finishOwnerReservation(t.c, resv.reservation_id);
    expect(finished.status).toBe('settled');
    expect(finished.settled_total_yen).toBe(28_000);
    expect(finishOwnerReservation(t.c, resv.reservation_id).status).toBe('settled');

    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(60_000 - 28_000);
    expect(t.c.mustResident(owner.owner_id).in_city).toBe(0);
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(MIZUNE);
    expect(kNia.describe().state).toBe('active');

    // 推进越过原定 end_at 也不重复扣费或重复写 inbox
    t.run(2 * HOUR);
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(60_000 - 28_000);
    expect(readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_date_settled')).toHaveLength(1);
    expect(runReconcile(t.c, 'order-b-finish').ok).toBe(true);
  });

  it('三种爽约（absent = owner / resident / both）与超宽限 /arrive（409 too_late）：零扣费并清场', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 30), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { topupYen: 80_000, tag: 'missed' });
    const startAt = jst('2026-11-17', 18, 0);

    // 1) absent = 'owner'（室友到了，主人没到）
    const rMissOwner = createOwnerReservation(t.c, {
      request_id: 'miss-owner-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-miss-owner',
    });
    confirmOwnerReservation(t.c, rMissOwner.reservation_id);

    // 2) absent = 'both'（双方都没到）
    const rMissBoth = createOwnerReservation(t.c, {
      request_id: 'miss-both-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: KUMOKAIDAN,
      course: 'kumokaidan_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-miss-both',
    });
    confirmOwnerReservation(t.c, rMissBoth.reservation_id);

    // nia 进包间等候，主人不来
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 3000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-miss-owner',
    });
    kNia.commit();

    // 推进至 18:31（超过 start_at + 30m 宽限）
    t.run(61 * MIN);
    expect(getOwnerReservation(t.c, rMissOwner.reservation_id)).toMatchObject({ status: 'missed', absent: 'owner' });
    expect(getOwnerReservation(t.c, rMissBoth.reservation_id)).toMatchObject({ status: 'missed', absent: 'both' });
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(MIZUNE);

    // 3) absent = 'resident'（主人到了 19:00 档，claire 没到）
    const start2 = jst('2026-11-17', 19, 0);
    const rMissRes = createOwnerReservation(t.c, {
      request_id: 'miss-res-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: start2,
      hold_until: jst('2026-11-17', 18, 50),
      owner_date_id: 'od-miss-res',
    });
    confirmOwnerReservation(t.c, rMissRes.reservation_id);
    t.run(25 * MIN); // 18:56，入席窗口内
    arriveOwnerReservation(t.c, rMissRes.reservation_id);
    expect(t.c.mustResident(owner.owner_id).in_city).toBe(1);

    t.run(36 * MIN); // 19:32，超过宽限
    expect(getOwnerReservation(t.c, rMissRes.reservation_id)).toMatchObject({ status: 'missed', absent: 'resident' });
    expect(t.c.mustResident(owner.owner_id).in_city).toBe(0);
    expect(t.c.mustResident(owner.owner_id).place_id).toBeNull();

    // 4) 超宽限直接调 /arrive（未跑作业场景下也返回 409 too_late 并落盘 missed）
    const start3 = jst('2026-11-17', 20, 0);
    const rLateArrive = createOwnerReservation(t.c, {
      request_id: 'miss-late-arrive',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: start3,
      hold_until: jst('2026-11-17', 19, 50),
      owner_date_id: 'od-late-arrive',
    });
    confirmOwnerReservation(t.c, rLateArrive.reservation_id);
    // 直接跳钟到 20:31 而不先跑作业，测 /arrive 自身兜底落盘 missed + 409 too_late
    t.clock.t = start3 + ARRIVE_LATE_MS + MIN;
    rejects(() => arriveOwnerReservation(t.c, rLateArrive.reservation_id), 'CONFLICT', 'too_late');
    expect(getOwnerReservation(t.c, rLateArrive.reservation_id)).toMatchObject({ status: 'missed', absent: 'both' });

    // 全部爽约零扣费
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(80_000);
    expect(accountBalance(t.c, SHOPS)).toBe(0);

    const missedItems = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'owner_date_missed');
    expect(missedItems.map((m) => ({ id: m.payload.owner_date_id, absent: m.payload.absent }))).toEqual([
      { id: 'od-miss-owner', absent: 'owner' },
      { id: 'od-miss-both', absent: 'both' },
      { id: 'od-miss-res', absent: 'resident' },
      { id: 'od-late-arrive', absent: 'both' },
    ]);
    expect(runReconcile(t.c, 'missed-all').ok).toBe(true);
  });
});

describe('V2.0d 6：主人送礼（in_person 与 next_hour，含余额、幂等、外部居民）', () => {
  it('余额不足拒单、in_person 仅 kept 有效且入随身包可带回家、next_hour 室友写 inbox 而外部居民写私有事件', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 35), ownerDates: { enabled: true } });
    const extBot = t.bot('外部收礼人', { entry: 'ryokogai:station' });
    const owner = setupOwner(t, { residentIds: ['nia', 'claire'], topupYen: 1000, tag: 'gift-house' });
    const extOwner = createOwnerPrincipal(t.c, {
      request_id: 'gift-ext-prin-001',
      display_name: '外部送礼主人',
      resident_ids: [extBot.id],
    });
    topupOwnerWallet(t.c, { request_id: 'gift-ext-topup-001', owner_id: extOwner.owner_id, amount: 20_000 });

    // 1. 余额不足（¥1,000 < ¥2,500）拒单，不建单不扣费
    rejects(
      () =>
        createOwnerGift(t.c, {
          request_id: 'gift-poor-0001',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          item: 'gift_bouquet_small',
          deliver: 'next_hour',
        }),
      'PRECONDITION_FAILED',
      'insufficient_funds',
    );
    expect(t.c.db.scalar('SELECT COUNT(*) FROM owner_gift_orders')).toBe(0);
    expect(getOwnerWallet(t.c, owner.owner_id).balance_yen).toBe(1000);

    // 补足余额
    topupOwnerWallet(t.c, { request_id: 'gift-topup-more', owner_id: owner.owner_id, amount: 50_000 });

    // 2. 非 kept 状态调用 in_person → 409 not_in_date
    rejects(
      () =>
        createOwnerGift(t.c, {
          request_id: 'gift-not-in-date',
          owner_id: owner.owner_id,
          resident_id: 'nia',
          item: 'gift_bouquet',
          deliver: 'in_person',
        }),
      'CONFLICT',
      'not_in_date',
    );

    // 3. 进入 kept 约会后当面送礼（gift_bouquet ¥6,000）
    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t.c, {
      request_id: 'gift-date-0001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-gift-date',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-gift-date',
    });
    kNia.commit();
    t.run(15 * MIN); // 17:50
    expect(arriveOwnerReservation(t.c, resv.reservation_id).status).toBe('kept');

    const inPerson = createOwnerGift(t.c, {
      request_id: 'gift-inperson-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      item: 'gift_bouquet',
      note: '今天见面的小礼物',
      deliver: 'in_person',
    });
    expectSchemaValid('OwnerGiftReceipt', inPerson);
    expect(inPerson.status).toBe('delivered');
    expect(inPerson.price_yen).toBe(6000);
    expect(inPerson.reservation_id).toBe(resv.reservation_id);
    expect(inPerson.engine_item_id).toBeTruthy();

    // 同 request_id 幂等重放
    expect(
      createOwnerGift(t.c, {
        request_id: 'gift-inperson-001',
        owner_id: owner.owner_id,
        resident_id: 'nia',
        item: 'gift_bouquet',
        note: '今天见面的小礼物',
        deliver: 'in_person',
      }),
    ).toEqual({ ...inPerson, replayed: true });

    // 礼物已直接进入 nia 随身背包，且结账回家后可带回内核
    expect(heldItems(t.c, t.residentOf('nia')).some((i) => i.type === 'gift_bouquet' && i.quantity === 1)).toBe(true);
    finishOwnerReservation(t.c, resv.reservation_id);
    kNia.returnRequest('带着花束回家');
    t.run(25 * MIN); // 18:15
    kNia.pull();
    expect(kNia.settlement!.items).toContainEqual(
      expect.objectContaining({
        fate: 'back',
        type: 'gift_bouquet',
        qty: 1,
        kernel: { kind: 'gift', item: 'gift_bouquet' },
      }),
    );
    kNia.release();

    // 4. next_hour 送礼（18:15 下单 → 精确 19:00 送达）：室友写 house_inbox，外部居民入包发私有事件且不写 house_inbox
    const nextHouse = createOwnerGift(t.c, {
      request_id: 'gift-next-house-01',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      item: 'gift_macaron_box',
      note: '留给晚上的点心',
      deliver: 'next_hour',
    });
    expect(nextHouse.status).toBe('pending');
    expect(nextHouse.deliver_at).toBe((Math.floor(t.clock.t / 3_600_000) + 1) * 3_600_000);
    expect(nextHouse.deliver_at).toBe(jst('2026-11-17', 19, 0));

    const nextExt = createOwnerGift(t.c, {
      request_id: 'gift-next-ext-01',
      owner_id: extOwner.owner_id,
      resident_id: extBot.id,
      item: 'gift_bracelet',
      note: '给外部居民的礼物',
      deliver: 'next_hour',
    });
    expect(nextExt.status).toBe('pending');
    expect(nextExt.deliver_at).toBe(jst('2026-11-17', 19, 0));

    const inboxBeforeNext = readHouseInbox(t.c, 0, 50).items.length;
    t.run(50 * MIN); // 19:05

    const inboxAfter = readHouseInbox(t.c, 0, 50).items;
    expect(inboxAfter.length).toBe(inboxBeforeNext + 1); // 仅室友那条进了 house_inbox
    expect(inboxAfter[inboxAfter.length - 1]!).toMatchObject({
      kind: 'owner_gift_delivered',
      payload: {
        gift_id: nextHouse.gift_id,
        request_id: 'gift-next-house-01',
        resident_id: 'claire',
        item: 'gift_macaron_box',
        note: '留给晚上的点心',
        deliver: 'next_hour',
      },
    });
    // 按 request_id 只读查礼物单：查得到返回回执；查不到 404 no_such_request（内核据此判「引擎没接」）
    expect(getOwnerGiftByRequest(t.c, 'gift-next-house-01')).toMatchObject({
      gift_id: nextHouse.gift_id,
      request_id: 'gift-next-house-01',
      status: 'delivered',
    });
    expect(() => getOwnerGiftByRequest(t.c, 'gift-never-sent-01')).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND', reason: 'no_such_request' }),
    );
    // 外部居民收到私有事件与背包物品，不污染 house_inbox
    expect(inboxAfter.some((i) => i.payload.gift_id === nextExt.gift_id)).toBe(false);
    expect(heldItems(t.c, extBot.id).some((i) => i.type === 'gift_bracelet' && i.quantity === 1)).toBe(true);
    expect(extBot.events().some((e) => e.type === 'owner_gift_delivered' && e.data.gift_id === nextExt.gift_id)).toBe(true);

    const rec = runReconcile(t.c, 'gifts-complete');
    expect(rec.ok).toBe(true);
    expect(rec.owner_dates).toMatchObject({
      gift_orders: 3,
      gift_yen: 6000 + 2800 + 15000,
      settled_dates: 1,
      settled_yen: 18000,
    });
  });
});

describe('V2.0d 7：停机重启恢复与 MUST_COMPLETE_JOBS 退避重试', () => {
  it('文件库跨 hold_until / start_at+30m / end_at / next_hour 停机重启：全部一次补跑且不重复扣费', () => {
    const dir = makeTmpDir('owner-recovery-');
    const file = join(dir, 'city.db');
    const t1 = makeCity({ dbPath: file, at: jst('2026-11-17', 17, 45), ownerDates: { enabled: true } });
    const owner = setupOwner(t1, { topupYen: 100_000, tag: 'recover' });
    const startAt = jst('2026-11-17', 18, 0);

    // 1. held 订位（hold_until = 17:55）
    const rHeld = createOwnerReservation(t1.c, {
      request_id: 'rec-held-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: KUMOKAIDAN,
      course: 'kumokaidan_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 55),
    });

    // 2. confirmed 订位（双方不到，18:30 应判 missed）
    const rConf = createOwnerReservation(t1.c, {
      request_id: 'rec-conf-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 55),
      owner_date_id: 'od-rec-miss',
    });
    confirmOwnerReservation(t1.c, rConf.reservation_id);

    // 3. kept 订位（end_at = 20:00 应自动结账 ¥18,000）
    const rKept = createOwnerReservation(t1.c, {
      request_id: 'rec-kept-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 55),
      owner_date_id: 'od-rec-kept',
    });
    confirmOwnerReservation(t1.c, rKept.reservation_id);
    const kNia = t1.kernel('nia');
    prepareVisit(t1.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-rec-kept',
    });
    kNia.commit();
    t1.run(10 * MIN); // 17:55，nia 进入 room-1
    expect(arriveOwnerReservation(t1.c, rKept.reservation_id).status).toBe('kept');

    // 4. pending next_hour 礼物（deliver_at = 18:00）
    const gift = createOwnerGift(t1.c, {
      request_id: 'rec-gift-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      item: 'gift_hair_ornament',
      deliver: 'next_hour',
    });

    t1.c.close();

    // 停机到 20:10 重启恢复：4 类作业一次性追赶完成
    const t2 = makeCity({ dbPath: file, at: jst('2026-11-17', 20, 10), ownerDates: { enabled: true } });
    expect(getOwnerReservation(t2.c, rHeld.reservation_id)).toMatchObject({ status: 'cancelled', cancel_reason: 'hold_expired' });
    expect(getOwnerReservation(t2.c, rConf.reservation_id)).toMatchObject({ status: 'missed', absent: 'both' });
    expect(getOwnerReservation(t2.c, rKept.reservation_id)).toMatchObject({ status: 'settled', settled_total_yen: 18_000 });
    expect(t2.c.db.get<any>('SELECT status FROM owner_gift_orders WHERE gift_id = ?', gift.gift_id).status).toBe('delivered');
    expect(getOwnerWallet(t2.c, owner.owner_id).balance_yen).toBe(100_000 - 18_000 - 4800);
    expect(runReconcile(t2.c, 'recovery-1').ok).toBe(true);
    const inboxCount1 = readHouseInbox(t2.c, 0, 50).items.length;
    t2.c.close();

    // 再次重启，幂等无重复记账、无重复 inbox
    const t3 = makeCity({ dbPath: file, at: jst('2026-11-17', 20, 15), ownerDates: { enabled: true } });
    expect(getOwnerWallet(t3.c, owner.owner_id).balance_yen).toBe(100_000 - 18_000 - 4800);
    expect(readHouseInbox(t3.c, 0, 50).items.length).toBe(inboxCount1);
    expect(runReconcile(t3.c, 'recovery-2').ok).toBe(true);
    t3.c.close();
  });

  it('owner_date_check / owner_date_settle / owner_gift_deliver 属于 MUST_COMPLETE_JOBS：5 次失败后退避重试而非标 failed', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 40), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { topupYen: 100_000, tag: 'must-complete' });
    const startAt = jst('2026-11-17', 18, 0);

    // 1. owner_date_check
    const rCheck = createOwnerReservation(t.c, {
      request_id: 'mc-check-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      place_id: SEIRYO,
      course: 'seiryo_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
    });
    confirmOwnerReservation(t.c, rCheck.reservation_id);

    // 2. owner_date_settle
    const rSettle = createOwnerReservation(t.c, {
      request_id: 'mc-settle-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 50),
      owner_date_id: 'od-mc-settle',
    });
    confirmOwnerReservation(t.c, rSettle.reservation_id);
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-mc-settle',
    });
    kNia.commit();
    t.run(12 * MIN); // 17:52
    arriveOwnerReservation(t.c, rSettle.reservation_id);

    // 3. owner_gift_deliver
    const gift = createOwnerGift(t.c, {
      request_id: 'mc-gift-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      item: 'gift_bouquet_small',
      deliver: 'next_hour',
    });

    const testMustComplete = (kind: string, dedupeKey: string, dueAt: number, verifyDone: () => void) => {
      const orig = t.c.jobHandlers.get(kind)!;
      let boom = true;
      t.c.jobHandlers.set(kind, (payload, job, now) => {
        if (boom) throw new Error(`transient-${kind}`);
        orig(payload, job, now);
      });
      t.clock.t = dueAt;
      for (let i = 0; i < 5; i++) t.c.runDue();
      const jobRow = t.c.db.get<any>('SELECT status, attempts, due_at FROM scheduled_jobs WHERE dedupe_key = ?', dedupeKey);
      expect(jobRow.status).toBe('pending');
      expect(jobRow.attempts).toBe(5);
      expect(jobRow.due_at).toBeGreaterThan(t.clock.t);

      boom = false;
      t.clock.t = jobRow.due_at;
      t.c.runDue();
      verifyDone();
      t.c.jobHandlers.set(kind, orig);
    };

    testMustComplete('owner_gift_deliver', `owner_gift:${gift.gift_id}`, gift.deliver_at, () => {
      expect(t.c.db.get<any>('SELECT status FROM owner_gift_orders WHERE gift_id = ?', gift.gift_id).status).toBe('delivered');
    });
    testMustComplete('owner_date_check', `owner_date_check:${rCheck.reservation_id}`, startAt + ARRIVE_LATE_MS, () => {
      expect(getOwnerReservation(t.c, rCheck.reservation_id).status).toBe('missed');
    });
    testMustComplete('owner_date_settle', `owner_date_settle:${rSettle.reservation_id}`, rSettle.end_at, () => {
      expect(getOwnerReservation(t.c, rSettle.reservation_id).status).toBe('settled');
    });
  });
});

describe('V2.0d 8：隐私隔离与包间可见性', () => {
  it('包间与主人绝不泄漏至公开视图、HTML 页面、名录、旁观者视图、事件流或 orders；包间内仅约会对象可见', () => {
    const t = makeCity({ at: jst('2026-11-17', 17, 0), ownerDates: { enabled: true } });
    const owner = setupOwner(t, { displayName: '隐身同行人', topupYen: 80_000, tag: 'privacy' });
    const bystander = t.bot('餐厅旁观者', { entry: 'ryokogai:station' });
    bystander.go(MIZUNE);
    const intruder = t.bot('无预约访客', { entry: 'ryokogai:station' });

    const pubEventsBefore = t.c.db.scalar('SELECT COUNT(*) FROM public_events');
    const ordersBefore = t.c.db.scalar('SELECT COUNT(*) FROM orders');

    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t.c, {
      request_id: 'priv-resv-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 55),
      owner_date_id: 'od-priv-001',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);

    // 推进至 17:40 再让 nia 出门，17:50 入包间（处于 [17:45, 18:30] 入席窗口内）
    t.run(jst('2026-11-17', 17, 40) - t.clock.t);
    const kNia = t.kernel('nia');
    prepareVisit(t.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-priv-001',
    });
    kNia.commit();
    t.run(12 * MIN); // 17:52
    arriveOwnerReservation(t.c, resv.reservation_id);
    createOwnerGift(t.c, {
      request_id: 'priv-gift-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      item: 'gift_bouquet_small',
      deliver: 'in_person',
    });

    // 1. 公开投影、HTML、名录、旁观者视图均不含包间与主人
    const pubJson = JSON.stringify(publicCityView(t.c));
    const htmlPage = renderCityPage(t.c);
    const dirJson = JSON.stringify(cityDirectory(t.c));
    const bystanderView = bystander.view();
    const bystanderJson = JSON.stringify(bystanderView);

    for (const text of [pubJson, htmlPage, dirJson, bystanderJson]) {
      expect(text).not.toContain('隐身同行人');
      expect(text).not.toContain(owner.owner_id);
      expect(text).not.toContain(resv.reservation_id);
      expect(text).not.toContain(':room-');
    }
    // 旁观者站在同一家餐厅大厅里，既看不到主人也看不到包间里的 nia
    expect(bystanderView.here.people).toEqual([]);
    expect(bystanderView.here.exits.length).toBeGreaterThan(0);
    expect(bystanderView.here.exits.some((e: { id: string }) => e.id.includes(':room-'))).toBe(false);

    // 零 public_events、零 city_events 泄露与零 orders 写入
    expect(t.c.db.scalar('SELECT COUNT(*) FROM public_events')).toBe(pubEventsBefore);
    const cityEventsJson = JSON.stringify(t.c.db.all('SELECT * FROM city_events'));
    expect(cityEventsJson).not.toContain('隐身同行人');
    expect(cityEventsJson).not.toContain(':room-');
    expect(t.c.db.scalar('SELECT COUNT(*) FROM orders')).toBe(ordersBefore);

    // 2. 包间内的 nia 可看到她的约会同行人及包间元信息
    const niaView = kNia.view();
    expect(niaView.here.place).toMatchObject({
      id: resv.room_place_id,
      private_room: true,
      parent_place_id: MIZUNE,
    });
    expect(niaView.here.people).toEqual([
      expect.objectContaining({ id: owner.owner_id, name: '隐身同行人' }),
    ]);

    // 3. 即使强制把无预约第三方放进该包间，sceneView 也不向其展示包间内人物
    t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', resv.room_place_id, intruder.id);
    const intruderView = selfView(t.c, t.c.mustResident(intruder.id)) as { here: { people: unknown[] } };
    expect(intruderView.here.people).toEqual([]);

    // 4. CityService 底层防线：即便主人误入公开场所，presentAt 与 headcount 也强制屏蔽
    t.c.db.run('UPDATE residents SET place_id = ?, in_city = 1 WHERE resident_id = ?', MIZUNE, owner.owner_id);
    expect(t.c.presentAt(MIZUNE).some((r) => r.resident_id === owner.owner_id)).toBe(false);
    expect(t.c.headcount(MIZUNE)).toBe(1); // 只有 bystander
  });
});

describe('V2.0d 9：Schema v9 → v8 受控降级脚本与无损重升', () => {
  it('四道门禁全拦截，清零后 --to 8 备份并冻结保留数据，v8 正常打开，重升 v9 无损衔接', () => {
    const dir = makeTmpDir('owner-downgrade-');
    const file = join(dir, 'city.db');
    const v8Schema = { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 8) };
    const runDowngrade = (...args: string[]) =>
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '8', ...args], { encoding: 'utf8' }).trim());
    const expectDowngradeFails = (...args: string[]) => {
      expect(() =>
        execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '8', ...args], { stdio: 'pipe' }),
      ).toThrow();
    };

    const t1 = makeCity({ dbPath: file, at: jst('2026-11-17', 17, 45), ownerDates: { enabled: true } });
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(t1.c.db.userVersion()).toBe(36);

    const owner = setupOwner(t1, { topupYen: 80_000, tag: 'dg' });
    const startAt = jst('2026-11-17', 18, 0);
    const resv = createOwnerReservation(t1.c, {
      request_id: 'dg-resv-001',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-17', 17, 55),
      owner_date_id: 'od-dg-001',
    });
    confirmOwnerReservation(t1.c, resv.reservation_id);
    const kNia = t1.kernel('nia');
    prepareVisit(t1.c, {
      ...kNia.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-dg-001',
    });
    kNia.commit();
    t1.run(10 * MIN); // 17:55
    arriveOwnerReservation(t1.c, resv.reservation_id);

    const gift = createOwnerGift(t1.c, {
      request_id: 'dg-gift-001',
      owner_id: owner.owner_id,
      resident_id: 'claire',
      item: 'gift_bouquet_small',
      deliver: 'next_hour',
    });
    t1.c.close();

    // 门禁拦截：存在 kept 订位 + pending 礼物 + 待执行作业 + 主人 in_city = 1
    expectDowngradeFails('--dry-run');
    expectDowngradeFails();

    // 仅关闭开关：订位作废且主人离场，但 pending 礼物仍在 → 仍被拦截
    const t2 = makeCity({ dbPath: file, at: jst('2026-11-17', 17, 56), ownerDates: { enabled: false } });
    t2.c.close();
    expectDowngradeFails('--dry-run');

    // 推进过 18:00 送达礼物后，所有门禁清零
    const t3 = makeCity({ dbPath: file, at: jst('2026-11-17', 18, 5), ownerDates: { enabled: false } });
    expect(t3.c.db.get<any>('SELECT status FROM owner_gift_orders WHERE gift_id = ?', gift.gift_id).status).toBe('delivered');
    t3.c.close();

    // 门禁检查：手工插入一条待执行 owner 作业或置主人在城均会被拦截
    const raw = new DatabaseSync(file);
    raw.prepare("UPDATE residents SET in_city = 1 WHERE resident_id = ?").run(owner.owner_id);
    raw.close();
    expectDowngradeFails('--dry-run');

    const raw2 = new DatabaseSync(file);
    raw2.prepare("UPDATE residents SET in_city = 0 WHERE resident_id = ?").run(owner.owner_id);
    raw2
      .prepare(
        "INSERT INTO scheduled_jobs(dedupe_key, due_at, priority, kind, payload, status, created_at) VALUES ('dg-dummy-job', 9999999999999, 2, 'owner_gift_deliver', '{}', 'pending', 1)",
      )
      .run();
    raw2.close();
    expectDowngradeFails('--dry-run');

    const raw3 = new DatabaseSync(file);
    raw3.prepare("DELETE FROM scheduled_jobs WHERE dedupe_key = 'dg-dummy-job'").run();
    const claireRow = raw3.prepare("SELECT resident_id FROM house_members WHERE actor_id = 'claire'").get() as { resident_id: string };
    raw3.prepare("UPDATE residents SET place_id = 'hiyorizaka:kappo-mizune:room-1', in_city = 0 WHERE resident_id = ?").run(claireRow.resident_id);
    raw3.close();
    expectDowngradeFails('--dry-run');

    const raw4 = new DatabaseSync(file);
    raw4.prepare('UPDATE residents SET place_id = NULL WHERE resident_id = ?').run(claireRow.resident_id);
    raw4.close();

    // 先由 v32 栈顶降级至 v9，再验证 v9 -> v8 正式放行
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '35']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '34']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '33']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '32']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '31']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '30']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '29']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '28']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '27']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '26']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '25']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '24']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '23']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '22']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '21']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '20']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '19']);
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '18']);
    const rolled17 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '17'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled17).toMatchObject({ ok: true, from_version: 18, to_version: 17 });
    const rolled16 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '16'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled16).toMatchObject({ ok: true, from_version: 17, to_version: 16 });
    const rolled15 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '15'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled15).toMatchObject({ ok: true, from_version: 16, to_version: 15 });
    const rolled14 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled14).toMatchObject({ ok: true, from_version: 15, to_version: 14 });
    const rolled13 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled13).toMatchObject({ ok: true, from_version: 14, to_version: 13 });
    const rolled12 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled12).toMatchObject({ ok: true, from_version: 13, to_version: 12 });
    const rolled11 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled11).toMatchObject({ ok: true, from_version: 12, to_version: 11 });
    const rolled10 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled10).toMatchObject({ ok: true, from_version: 11, to_version: 10 });
    const rolled9 = JSON.parse(
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '9'], { encoding: 'utf8' }).trim(),
    );
    expect(rolled9).toMatchObject({ ok: true, from_version: 10, to_version: 9, house_inbox_preserved: true });

    // dry-run 与正式 --to 8 均放行
    expect(runDowngrade('--dry-run')).toMatchObject({
      ok: true,
      dry_run: true,
      from_version: 9,
      to_version: 8,
      owner_principals: 1,
      gifts_delivered: 1,
    });
    const rolled = runDowngrade();
    expect(rolled).toMatchObject({
      ok: true,
      from_version: 9,
      to_version: 8,
      owner_dates_preserved: true,
      owner_principals: 1,
      gifts_delivered: 1,
    });
    expect(existsSync(rolled.backup)).toBe(true);
    const bak = new DatabaseSync(rolled.backup, { readOnly: true });
    expect(bak.prepare('PRAGMA user_version').get()).toEqual({ user_version: 9 });
    bak.close();

    // v8 引擎正常打开，完整性/外键通过，主人主体与账本冻结保留且复式记账平衡
    const v8Db = new SqliteDb(file, v8Schema);
    expect(v8Db.userVersion()).toBe(8);
    expect(v8Db.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
    expect(v8Db.all('PRAGMA foreign_key_check')).toEqual([]);
    expect(v8Db.scalar('SELECT COALESCE(SUM(balance), 0) FROM accounts')).toBe(0);
    expect(v8Db.scalar('SELECT COUNT(*) FROM owner_links')).toBe(2);
    v8Db.close();

    // 重升回最新版（v19）：历史钱包余额与账目原样保留且对账通过
    const t4 = makeCity({ dbPath: file, at: jst('2026-11-17', 18, 10), ownerDates: { enabled: true } });
    expect(t4.c.db.userVersion()).toBe(36);
    expect(getOwnerWallet(t4.c, owner.owner_id).balance_yen).toBe(80_000 - 2500);
    expect(runReconcile(t4.c, 'reupgrade-v9').ok).toBe(true);
    t4.c.close();
  });
});

describe('V2.0d 10：真实 HTTP 隔离实例冒烟用例（全链路 + house-inbox + Ajv Schema 校验）', () => {
  it('桥鉴权 + 建档补额 + 查档 + 订位确认 + 室友赴约 + 当面送礼 + 快进结账 + house-inbox + 对账全过', async () => {
    const workDir = makeTmpDir('owner-dates-smoke-');
    const h = await createIsolatedCityHarness({
      workDir,
      at: jst('2026-11-18', 17, 30),
      enableControlRoutes: true,
      cityOverrides: { ownerDates: { enabled: true } },
    });
    harnesses.push(h);

    const call = async (method: string, path: string, body?: unknown, key: string | null = h.bridgeKey) => {
      const res = await fetch(`${h.bridgeUrl}${path}`, {
        method,
        headers: {
          ...(key ? { authorization: `Bearer ${key}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };

    const advanceHttp = async (ms: number) => {
      const res = await fetch(`${h.baseUrl}/__test/city/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms }),
      });
      expect(res.status).toBe(200);
    };

    // 1. 缺桥 token 全返回 401
    expect((await call('POST', '/owner/principal', {}, null)).status).toBe(401);
    expect((await call('GET', '/owner/wallet', undefined, null)).status).toBe(401);
    expect((await call('GET', '/owner/venues', undefined, null)).status).toBe(401);
    expect((await call('POST', '/owner/reservations', {}, null)).status).toBe(401);
    expect((await call('POST', '/owner/gifts', {}, null)).status).toBe(401);

    // 2. GET /catalog 不暴露任何隐藏包间，但包含 3 家餐厅与 3 家礼物商店
    const catRes = await call('GET', '/catalog');
    expect(catRes.status).toBe(200);
    expectSchemaValid('Catalog', catRes.body, 'HTTP GET /catalog');
    const placeIds = (catRes.body.places as { id: string }[]).map((p) => p.id);
    expect(placeIds.some((id) => id.includes(':room-'))).toBe(false);
    for (const id of [MIZUNE, SEIRYO, KUMOKAIDAN, KAWAHANA, SHIROZATO, SHIOBAKO]) {
      expect(placeIds).toContain(id);
    }

    // 3. 建档 + 补额 + 查钱包
    const prinReq = { request_id: 'smoke-od-prin-01', display_name: '晚宴同行人', resident_ids: ['nia', 'claire'] };
    expectSchemaValid('OwnerPrincipalRequest', prinReq);
    const prinRes = await call('POST', '/owner/principal', prinReq);
    expect(prinRes.status).toBe(200);
    expectSchemaValid('OwnerPrincipalResponse', prinRes.body);
    const ownerId = prinRes.body.owner_id as string;

    const topupReq = { request_id: 'smoke-od-topup-01', owner_id: ownerId, amount: 50_000 };
    expectSchemaValid('OwnerWalletTopupRequest', topupReq);
    const topupRes = await call('POST', '/owner/wallet/topup', topupReq);
    expect(topupRes.status).toBe(200);
    expectSchemaValid('OwnerWalletTopupResponse', topupRes.body);

    const walletRes = await call('GET', `/owner/wallet?owner_id=${encodeURIComponent(ownerId)}`);
    expect(walletRes.status).toBe(200);
    expectSchemaValid('OwnerWalletResponse', walletRes.body);
    expect(walletRes.body.balance_yen).toBe(50_000);

    // 4. 查档 → 锁位 → 查单 → 确认
    const venuesRes = await call('GET', '/owner/venues?date=2026-11-18');
    expect(venuesRes.status).toBe(200);
    expectSchemaValid('OwnerVenuesResponse', venuesRes.body);
    expect(venuesRes.body.venues).toHaveLength(3);

    const startAt = jst('2026-11-18', 18, 0);
    const resvReq = {
      request_id: 'smoke-od-resv-01',
      owner_id: ownerId,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: startAt,
      hold_until: jst('2026-11-18', 17, 50),
      owner_date_id: 'smoke-owner-date-01',
    };
    expectSchemaValid('OwnerReservationCreateRequest', resvReq);
    const resvRes = await call('POST', '/owner/reservations', resvReq);
    expect(resvRes.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', resvRes.body);
    const resvId = resvRes.body.reservation_id as string;

    const getResv = await call('GET', `/owner/reservations/${resvId}`);
    expect(getResv.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', getResv.body);

    const confirmReq = { request_id: 'smoke-od-confirm-01' };
    expectSchemaValid('OwnerReservationConfirmRequest', confirmReq);
    const confirmRes = await call('POST', `/owner/reservations/${resvId}/confirm`, confirmReq);
    expect(confirmRes.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', confirmRes.body);
    expect(confirmRes.body.status).toBe('confirmed');

    // 5. 室友携 owner_date_id 经桥 prepare + commit 出门赴约
    const prepReq = {
      request_id: 'smoke-od-visit-prep',
      protocol: 'city-bridge/1',
      vocab_version: 'vocab-test',
      mappings_version: MAPPINGS.version,
      visit_id: 'v-smoke-od-1',
      actor_id: 'nia',
      owner_date_id: 'smoke-owner-date-01',
      carry: { yen: 5000, items: [] },
      plan: {
        destination: MIZUNE,
        start_at_ms: h.clock.t,
        return_by_ms: startAt + 4 * HOUR,
        owner_date_id: 'smoke-owner-date-01',
      },
      source_hold_ref: 'hold:v-smoke-od-1',
    };
    expectSchemaValid('PrepareRequest', prepReq);
    const prepRes = await call('POST', '/visits/prepare', prepReq);
    expect(prepRes.status).toBe(200);
    expectSchemaValid('Receipt', prepRes.body);

    const commitRes = await call('POST', '/visits/v-smoke-od-1/commit', {
      request_id: 'smoke-od-visit-commit',
      transfer_id: 'tr-smoke-od-1',
      domain_epoch: 1,
    });
    expect(commitRes.status).toBe(200);
    expectSchemaValid('Receipt', commitRes.body);

    // 6. 快进 20 分钟至 17:50（入席窗口内，室友已入包间）→ 主人 /arrive → kept
    await advanceHttp(20 * MIN);
    const arriveReq = { request_id: 'smoke-od-arrive-01' };
    expectSchemaValid('OwnerReservationActionRequest', arriveReq);
    const arriveRes = await call('POST', `/owner/reservations/${resvId}/arrive`, arriveReq);
    expect(arriveRes.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', arriveRes.body);
    expect(arriveRes.body.status).toBe('kept');

    // 7. 约会中当面送礼
    const giftReq = {
      request_id: 'smoke-od-gift-01',
      owner_id: ownerId,
      resident_id: 'nia',
      item: 'gift_bouquet_small',
      note: '冒烟纪念花束',
      deliver: 'in_person',
    };
    expectSchemaValid('OwnerGiftCreateRequest', giftReq);
    const giftRes = await call('POST', '/owner/gifts', giftReq);
    expect(giftRes.status).toBe(200);
    expectSchemaValid('OwnerGiftReceipt', giftRes.body);
    expect(giftRes.body.status).toBe('delivered');

    // 8. 快进至 20:05（超过 end_at 20:00）→ 自动结账 settled
    await advanceHttp(2 * HOUR + 15 * MIN);
    const settledRes = await call('GET', `/owner/reservations/${resvId}`);
    expect(settledRes.status).toBe(200);
    expectSchemaValid('OwnerReservationDetail', settledRes.body);
    expect(settledRes.body.status).toBe('settled');
    expect(settledRes.body.settled_total_yen).toBe(18_000);

    // 9. 查 house-inbox 包含 owner_date_kept、owner_gift_delivered 与 owner_date_settled
    const inboxRes = await call('GET', '/house-inbox?after_seq=0&limit=50');
    expect(inboxRes.status).toBe(200);
    expectSchemaValid('HouseInboxResponse', inboxRes.body);
    const items = inboxRes.body.items as { kind: string; payload: Record<string, unknown> }[];
    expect(items.some((i) => i.kind === 'owner_date_kept' && i.payload.owner_date_id === 'smoke-owner-date-01')).toBe(true);
    expect(items.some((i) => i.kind === 'owner_gift_delivered' && i.payload.gift_id === giftRes.body.gift_id)).toBe(true);
    expect(
      items.some(
        (i) =>
          i.kind === 'owner_date_settled' &&
          i.payload.owner_date_id === 'smoke-owner-date-01' &&
          i.payload.total_yen === 18_000,
      ),
    ).toBe(true);

    // 10. 对账接口与控制面状态全过
    const stateRes = await fetch(`${h.baseUrl}/__test/city/state`);
    expect(stateRes.status).toBe(200);
    const stateBody = JSON.parse(await stateRes.text());
    expect(stateBody.reconcile_ok).toBe(true);
    expect(stateBody.ledger_imbalance).toBe(0);
    expect(stateBody.findings).toEqual([]);

    const recRes = await call('GET', '/reconcile');
    expect(recRes.status).toBe(200);
    expectSchemaValid('ReconcileResponse', recRes.body);
    expect(recRes.body.owner_dates).toEqual({
      topup_count: 1,
      topup_yen: 50_000,
      settled_dates: 1,
      settled_yen: 18_000,
      gift_orders: 1,
      gift_yen: 2500,
      owner_balance_yen: 50_000 - 18_000 - 2500,
    });
  });
});
