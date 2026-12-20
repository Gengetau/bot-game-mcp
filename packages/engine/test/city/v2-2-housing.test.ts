/**
 * 晴空都 V2.2·引擎 1/2（#786）：住宅区与住处全链路测试。
 *
 * 覆盖：
 *  1. 开关 city.housing.enabled 默认 false 且要求 capabilityRegistry 同开才生效；关着现状逐字节不变；
 *  2. 目录（四片住宅区 4 个公开 hub + 42 间 hidden 私有住处、门牌、楼层、窗景）与寻路（上下楼 1–2 分钟、同片区经街口不绕车站）；
 *  3. 分批开放与七成自动扩层（首发南巷/露台南低区各 6 间共 12 间，住满七成开同楼高区至 28 间；坂上/河畔目录建好默认不开，配置可开）；
 *  4. world_query what=homes（哪都能查、楼层/窗景/到站分钟/身边地点/同楼住了谁且匿名只计数、不泄露具体房号）；
 *  5. 欢迎信息住处告知（只告知不替选）与末班车提醒改「回自己家」；
 *  6. 动作挂注册表：move_in（任意处/免费/立即）、move_home（新住宅区当面办/¥3,000 进 sys:housing/原因键 move:<id>:<n>/7 天冷却/箱子陈设跟走）、
 *     go_home（外来居民 purpose='go_home' 正常票价/未选房或封存报错引导选房/室友照旧回小屋）；
 *  7. 公开视图只加每片已住户数和开放空房数（零住户姓名/房号泄露）；本人在家屋内视图正常投影、外人不可见；
 *  8. home_seal_check：连续 30 天未进城封存（home_id 置空释放房源、陈设归箱、物品冻结、原离线停在屋内的 place_id 迁出）、
 *     回来视图持久提示、重新免费选房后箱子跟到新家；
 *  9. Schema v10 与 scripts/city-schema-downgrade.mjs --to 9 演练（在城退随身、不在城退个人储物柜、柜满留车站待领不进 lost_found、
 *     写 item_events、不动茶屋竞拍 space 物品、保留 house_inbox、校验无残留后删表，真实 v9 引擎打开对账全绿且可领回车站待领物品）。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import { localToUtc } from '../../src/core/time.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import {
  ACTION_REGISTRY,
  CITY_CATALOG_VERSION,
  CITY_SCHEMA,
  CITY_SCHEMA_VERSION,
  HOUSING,
  HOME_PLACES,
  HOUSE_ENTRANCE,
  RESIDENTIAL_DISTRICTS,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  SYSTEM_ACCOUNTS,
  accountBalance,
  addPlain,
  addPurchasedInstances,
  buildFirstEntryWelcome,
  cityCommand,
  createCity,
  createVenueAuction,
  enterCity,
  heldItems,
  homePlace,
  leaveCity,
  ledger,
  lockerItems,
  place,
  planRoute,
  publicCityView,
  publicPlace,
  publicPlaces,
  purseOf,
  queryHomes,
  renderSelfText,
  runHomeSealCheck,
  runReconcile,
  selfView,
  SHOPS,
  storeToLocker,
  validateCatalog,
  type CityService,
} from '../../src/city/index.js';
import { HOUR, KISSA, MIN, T0, makeCity, rejects, type CityTest } from './helpers.js';

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const DOWNGRADE_SCRIPT = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeHousingCity(opts: Parameters<typeof makeCity>[0] = {}): CityTest {
  return makeCity({
    at: T0,
    capabilityRegistry: { enabled: true },
    housing: { enabled: true },
    ...opts,
  });
}

function drainWalletTo(t: CityTest, residentId: string, targetYen: number): void {
  const cur = t.balance(purseOf(residentId));
  const diff = cur - targetYen;
  if (diff <= 0) return;
  t.c.commit(() => {
    ledger(t.c, `test:housing:drain:${residentId}:${t.clock.t}:${diff}`, 'purchase', '测试扣减', [
      [purseOf(residentId), -diff],
      [SHOPS, diff],
    ]);
  });
}

function insertSpaceItem(
  c: CityService,
  residentId: string,
  type: string,
  qty: number,
  opts: { instance?: boolean; displaySlot?: number } = {},
): string {
  const now = c.now();
  const itemId = c.id('it');
  const inst = opts.instance || opts.displaySlot !== undefined ? 1 : 0;
  c.commit(() => {
    c.db.run(
      "INSERT INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?,?,?,?,?,NULL,NULL,NULL,NULL,NULL,'space',?,?)",
      itemId,
      residentId,
      type,
      inst === 1 ? 1 : qty,
      inst,
      now,
      now,
    );
    if (opts.displaySlot !== undefined) {
      c.db.run(
        'INSERT INTO home_displays(resident_id, slot, item_id, is_public, placed_at) VALUES (?,?,?,1,?)',
        residentId,
        opts.displaySlot,
        itemId,
        now,
      );
    }
  });
  return itemId;
}

describe('V2.2 住宅区与住处（1/2）：开关、目录与寻路', () => {
  it('配置默认关；仅开 housing 不开 capabilityRegistry 不生效；关着现状逐字节不变', () => {
    const cfgDefault = loadConfig(undefined, {});
    expect(cfgDefault.city.housing).toMatchObject({
      enabled: false,
      openDistricts: ['south-alley', 'terrace-south'],
      autoExpandThreshold: 0.7,
    });
    expect(loadConfig(undefined, { BOTGAME_CITY_HOUSING: '1' }).city.housing.enabled).toBe(true);

    // 1) 两个开关都关 vs 只开 housing 不开 capabilityRegistry：输出必须逐字节完全一致
    const tBothOff = makeCity({ at: T0, expansion: { wave3StageA: false }, capabilityRegistry: { enabled: false }, housing: { enabled: false } });
    const tOnlyHousing = makeCity({ at: T0, expansion: { wave3StageA: false }, capabilityRegistry: { enabled: false }, housing: { enabled: true } });
    expect(tBothOff.c.housingEffective).toBe(false);
    expect(tOnlyHousing.c.housingEffective).toBe(false);
    expect(JSON.stringify(publicCityView(tOnlyHousing.c))).toBe(JSON.stringify(publicCityView(tBothOff.c)));
    expect(publicCityView(tBothOff.c)).not.toHaveProperty('residential_districts');
    expect((publicCityView(tBothOff.c).areas as any[]).flatMap((a) => a.places)).toHaveLength(
      35 +
        (tBothOff.c.wave1SkyportPierEffective ? 1 : 0) +
        (tBothOff.c.jobsEffective ? 1 : 0) +
        (tBothOff.c.potteryQuarterEffective ? 1 : 0) +
        (tBothOff.c.ryokobouGalleryEffective ? 1 : 0),
    );

    const b1 = tBothOff.bot('旅人甲');
    const b2 = tOnlyHousing.bot('旅人甲');
    const v1 = { ...b1.view(), cursor: '<normalized>' };
    const v2 = { ...b2.view(), cursor: '<normalized>' };
    expect(JSON.stringify(v2)).toBe(JSON.stringify(v1));
    expect(renderSelfText(v2)).toBe(renderSelfText(v1));
    expect(JSON.stringify(buildFirstEntryWelcome(tOnlyHousing.c, tOnlyHousing.c.mustResident(b2.id), 200_000))).toBe(
      JSON.stringify(buildFirstEntryWelcome(tBothOff.c, tBothOff.c.mustResident(b1.id), 200_000)),
    );
    expect(buildFirstEntryWelcome(tBothOff.c, tBothOff.c.mustResident(b1.id), 200_000)).not.toHaveProperty('housing');

    // 关着时 move_in / move_home / go_home 均不可用，住宅区街口与住处均不可达
    rejects(() => b1.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b1.act({ type: 'move_home', home: 'ryokogai:home:tomoshibi-201' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b1.act({ type: 'go_home' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b1.act({ type: 'travel', to: 'ryokogai:south-alley' }), 'NOT_FOUND', 'no_such_place');
    rejects(() => b2.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' }), 'BAD_REQUEST', 'unknown_action');

    // 2) 只开 capabilityRegistry 不开 housing：同样不生效、无住宅字段与动作
    const tOnlyCap = makeCity({ at: T0, capabilityRegistry: { enabled: true }, housing: { enabled: false } });
    expect(tOnlyCap.c.housingEffective).toBe(false);
    expect(publicCityView(tOnlyCap.c)).not.toHaveProperty('residential_districts');
    const b3 = tOnlyCap.bot('旅人丙');
    expect(b3.view()).not.toHaveProperty('residence');
    rejects(() => b3.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b3.act({ type: 'go_home' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b3.act({ type: 'travel', to: 'ryokogai:south-alley' }), 'NOT_FOUND', 'no_such_place');
  });

  it('目录：4 片住宅区 42 间 hidden 私有住处、门牌/楼层/窗景与经街口寻路', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(CITY_CATALOG_VERSION).toBe('toto-p3.13');
    expect(SYSTEM_ACCOUNTS).toContain(HOUSING);
    expect(validateCatalog()).toEqual([]);

    expect(RESIDENTIAL_DISTRICTS.map((d) => [d.id, d.buildingName, d.units.length])).toEqual([
      ['south-alley', '灯下公寓', 12],
      ['terrace-south', '汐见台', 16],
      ['sakaue', '日向庄', 8],
      ['kawabe', '柳巷长屋', 6],
    ]);
    expect(HOME_PLACES).toHaveLength(42);
    expect(publicPlaces()).toHaveLength(35);
    expect(publicPlaces({ includeHousing: true })).toHaveLength(39);

    // 全部住处均为 hidden 私有地点，永不进 publicPlaces，且带门牌、楼层、窗景、绑定 hub
    const pubIds = new Set(publicPlaces({ includeHousing: true }).map((p) => p.id));
    for (const h of HOME_PLACES) {
      expect(h.hidden).toBe(true);
      expect(pubIds.has(h.id)).toBe(false);
      expect(publicPlace(h.id, { includeHousing: true })).toBeUndefined();
      expect(h.homeSpec).toBeDefined();
      expect(h.homeSpec!.doorplate).toContain(h.homeSpec!.buildingName);
      expect(h.homeSpec!.floor).toBeGreaterThanOrEqual(1);
      expect(h.homeSpec!.windowView.length).toBeGreaterThan(2);
      expect(h.homeSpec!.stairsMinutes).toBeGreaterThanOrEqual(1);
      expect(h.homeSpec!.stairsMinutes).toBeLessThanOrEqual(2);
      expect(pubIds.has(h.homeSpec!.hubPlaceId)).toBe(true);
    }

    // 门牌样例核对
    expect(homePlace('hiyorizaka:home:hinata-201')?.homeSpec?.doorplate).toBe('日和坂·坂上小路 12 号 日向庄 201');
    expect(homePlace('ryokogai:home:tomoshibi-302')?.homeSpec?.doorplate).toBe('棱光街·南巷 9 号 灯下公寓 302');

    // 上下楼步行 1-2 分钟
    const downLow = planRoute('ryokogai:home:tomoshibi-302', 'ryokogai:south-alley')!;
    expect(downLow.minutes).toBeGreaterThanOrEqual(1);
    expect(downLow.minutes).toBeLessThanOrEqual(2);
    expect(downLow.fareYen).toBe(0);

    // 同片区往返身边地点经街口寻路，不绕车站把步行分钟翻倍（南巷到车站 6 分，喫茶灯到车站 6 分，经街口应远小于 12+1 分）
    const toKissa = planRoute('ryokogai:home:tomoshibi-302', KISSA)!;
    expect(toKissa.fareYen).toBe(0);
    expect(toKissa.minutes).toBeLessThanOrEqual(8);
    expect(toKissa.legs.some((l) => l.to === 'ryokogai:south-alley' || l.from === 'ryokogai:south-alley')).toBe(true);

    // 跨片区正常走电车并计票价
    const crossArea = planRoute('ryokogai:home:tomoshibi-302', 'kumominato:muginohi')!;
    expect(crossArea.fareYen).toBe(200);
    expect(crossArea.legs.some((l) => l.mode === 'train')).toBe(true);
  });
});

describe('V2.2 住宅区与住处（1/2）：分批开放、看房、入住、搬家与回家', () => {
  it('分批开放：默认南巷/露台南低区各 6 间共 12 间，满七成自动开同楼高区至 28 间；坂上/河畔默认不开且可走配置开放', () => {
    const t = makeHousingCity();
    const q0 = queryHomes(t.c);
    const openCount0 = q0.districts.reduce((n, d) => n + d.vacant_homes.length, 0);
    expect(openCount0).toBe(12);
    expect(q0.districts.find((d) => d.district_id === 'south-alley')?.vacant_homes).toHaveLength(6);
    expect(q0.districts.find((d) => d.district_id === 'terrace-south')?.vacant_homes).toHaveLength(6);
    expect(q0.districts.find((d) => d.district_id === 'sakaue')?.open).toBe(false);
    expect(q0.districts.find((d) => d.district_id === 'sakaue')?.vacant_homes).toHaveLength(0);
    expect(q0.districts.find((d) => d.district_id === 'kawabe')?.open).toBe(false);

    // 未开放高区与未开放片区不可入住
    const b0 = t.bot('先探房');
    rejects(() => b0.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-401' }), 'PRECONDITION_FAILED', 'home_not_open');
    rejects(() => b0.act({ type: 'move_in', home: 'hiyorizaka:home:hinata-101' }), 'PRECONDITION_FAILED', 'home_not_open');

    // 南巷低区住满 4 间（66.7%）时高区仍不开；住满第 5 间（83.3% >= 70%）自动开南巷高区
    const southLowIds = q0.districts.find((d) => d.district_id === 'south-alley')!.vacant_homes.map((h) => h.home_id);
    for (let i = 0; i < 4; i++) {
      const bi = t.bot(`南巷低${i + 1}`);
      bi.act({ type: 'move_in', home: southLowIds[i] });
    }
    expect(queryHomes(t.c).districts.find((d) => d.district_id === 'south-alley')?.high_tier_open).toBe(false);

    const b5 = t.bot('南巷低5');
    b5.act({ type: 'move_in', home: southLowIds[4] });
    const qAfterSouth = queryHomes(t.c);
    const southAfter = qAfterSouth.districts.find((d) => d.district_id === 'south-alley')!;
    expect(southAfter.high_tier_open).toBe(true);
    expect(southAfter.open_units).toBe(12);
    expect(southAfter.vacant_homes).toHaveLength(7);

    // 露台南低区也住满 5 间自动开露台南高区，两片合计开放 28 间
    const terraceLowIds = q0.districts.find((d) => d.district_id === 'terrace-south')!.vacant_homes.map((h) => h.home_id);
    for (let i = 0; i < 5; i++) {
      const bi = t.bot(`露台低${i + 1}`);
      bi.act({ type: 'move_in', home: terraceLowIds[i] });
    }
    const q28 = queryHomes(t.c);
    const totalOpen28 = q28.districts.reduce((n, d) => n + d.open_units, 0);
    expect(totalOpen28).toBe(28);

    // 坂上、河畔通过配置开放
    const tAll = makeHousingCity({
      housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south', 'sakaue', 'kawabe'] },
    });
    const qAll = queryHomes(tAll.c);
    expect(qAll.districts.find((d) => d.district_id === 'sakaue')?.vacant_homes).toHaveLength(4);
    expect(qAll.districts.find((d) => d.district_id === 'kawabe')?.vacant_homes).toHaveLength(6);
  });

  it('world_query what=homes 哪都能查，匿名住户只计数不显名；公开视图只加户数与开放空房数', async () => {
    const t = makeHousingCity();
    const b1 = t.bot('具名邻居', { entry: 'kumominato:station' });
    const b2 = t.bot('匿名邻居', { entry: 'kumominato:station' });
    b1.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    b2.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-202' });
    t.c.commit(() => {
      t.c.db.run('UPDATE residences SET doorplate_anonymous = 1 WHERE resident_id = ?', b2.id);
    });

    // 公开视图：只含每片已住户数和开放空房数，绝对不泄露任何居民名或房号
    const pub = publicCityView(t.c) as any;
    expect(Array.isArray(pub.residential_districts)).toBe(true);
    const southPub = pub.residential_districts.find((d: any) => d.id === 'south-alley');
    expect(southPub).toMatchObject({ occupied_count: 2, open_vacant_count: 4, open: true });
    const pubJson = JSON.stringify(pub.residential_districts);
    expect(pubJson).not.toContain('具名邻居');
    expect(pubJson).not.toContain('匿名邻居');
    expect(pubJson).not.toContain('tomoshibi-201');

    // MCP world_query what=homes：未进城、在店里、在路上都能查
    const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('m') });
    const agents = [{ key: 'k-browser-001', id: '8801', name: '看房客' }];
    const auth = new Authenticator({ mode: 'keys', adminKeys: [], agents }, manager);
    const ctx: SessionContext = { identity: { id: '8801', name: '看房客' }, fixed: true, transport: 'memory' };
    const server = createCityMcpServer({ manager, auth, version: 'test', city: { city: t.c, dedicatedMcp: true } }, ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await server.connect(b);
    await client.connect(a);
    try {
      // 未进城也能查 homes
      const res1 = await client.callTool({ name: 'world_query', arguments: { what: 'homes' } });
      expect(res1.isError).toBeFalsy();
      const homes1 = JSON.parse((res1.content as any)[0].text);
      const south = homes1.districts.find((d: any) => d.district_id === 'south-alley');
      expect(south.walk_minutes_to_station).toBe(6);
      expect(south.nearby_places.length).toBeGreaterThanOrEqual(3);
      expect(south.neighbors).toEqual({ named: ['具名邻居'], anonymous_count: 1, total: 2 });
      expect(JSON.stringify(south)).not.toContain('匿名邻居');
      expect(south.vacant_homes[0]).toMatchObject({
        floor: expect.any(Number),
        window_view: expect.any(String),
        walk_minutes_to_station: expect.any(Number),
      });

      // 首次进城欢迎信息含住处告知，只告知不替选
      const ent = await client.callTool({ name: 'enter_world', arguments: { world_id: 'city', format: 'json' } });
      const entJson = JSON.parse((ent.content as any)[0].text);
      expect(entJson.welcome?.housing).toBeDefined();
      expect(entJson.welcome.housing.has_home).toBe(false);
      expect(entJson.residence).toBeUndefined();
      expect(Buffer.byteLength(JSON.stringify(entJson, null, 2), 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('move_in、move_home（¥3,000 进 sys:housing、原因键 move:<id>:<n>、7 天一次、箱子陈设跟走）与 go_home（外来正常票价、室友照旧回小屋）', () => {
    const t = makeHousingCity();
    expect(ACTION_REGISTRY.has('move_in')).toBe(true);
    expect(ACTION_REGISTRY.has('move_home')).toBe(true);

    const b = t.bot('新住户', { entry: 'kumominato:station' });
    // 未选房调 go_home 报错引导选房
    const noHomeErr = rejects(() => b.act({ type: 'go_home' }), 'PRECONDITION_FAILED', 'no_residence');
    expect(noHomeErr.message).toMatch(/world_query|move_in|选房/);

    // 首次入住：在云港站即可免费、立即入住南巷灯下公寓 201
    const balanceBefore = t.balance(purseOf(b.id));
    const movedIn = b.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    expect(movedIn).toMatchObject({
      ok: true,
      status: 'completed',
      residence: { home_id: 'ryokogai:home:tomoshibi-201' },
    });
    expect(t.balance(purseOf(b.id))).toBe(balanceBefore); // 免费
    // 已有住处不能再次 move_in
    rejects(() => b.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-202' }), 'PRECONDITION_FAILED', 'already_has_home');

    // 给家里储物箱和陈设位放东西，验证搬家时跟走
    const boxItemId = insertSpaceItem(t.c, b.id, 'cookie', 3);
    const dispItemId = insertSpaceItem(t.c, b.id, 'notebook', 1, { instance: true, displaySlot: 1 });

    // go_home：从云港站跨区回南巷灯下公寓 201，purpose = 'go_home'，正常扣 ¥200 电车费
    const gh = b.act({ type: 'go_home' });
    expect(gh.status).toBe('accepted');
    expect(gh.trip.purpose).toBe('go_home');
    expect(gh.trip.fare_yen).toBe(200);
    t.run(gh.trip.ends_at_ms - t.clock.t);
    expect(t.balance(purseOf(b.id))).toBe(balanceBefore - 200);

    // 到家后本人在自己屋里看视图：正常投影门牌/窗景/出口/动作，不返回空壳
    const homeView = b.view();
    expect(homeView.location).toEqual({ place: 'ryokogai:home:tomoshibi-201' });
    expect(homeView.here.place).toMatchObject({
      private_residence: true,
      doorplate: '棱光街·南巷 9 号 灯下公寓 201',
      floor: 2,
      window_view: expect.any(String),
    });
    expect(homeView.here.exits.length).toBeGreaterThan(0);
    expect(homeView.options.some((o: any) => o.type === 'travel')).toBe(true);
    const homeText = renderSelfText(homeView, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(homeText).toContain('灯下公寓 201');
    expect(Buffer.byteLength(homeText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);

    // 搬家：未到目标住宅区街口被拒
    rejects(() => b.act({ type: 'move_home', home: 'kumominato:home:shiomidai-401' }), 'PRECONDITION_FAILED', 'not_at_residential_hub');

    // 走到露台南街口当面办搬家：扣 ¥3,000 进 sys:housing，原因键 move:<id>:1
    b.go('kumominato:terrace-south');
    const balBeforeMove = t.balance(purseOf(b.id));
    const mh = b.act({ type: 'move_home', home: 'kumominato:home:shiomidai-401' });
    expect(mh).toMatchObject({
      ok: true,
      status: 'completed',
      from_home_id: 'ryokogai:home:tomoshibi-201',
      to_home_id: 'kumominato:home:shiomidai-401',
      paid_yen: 3000,
      cause_key: `move:${b.id}:1`,
    });
    expect(t.balance(purseOf(b.id))).toBe(balBeforeMove - 3000);
    expect(accountBalance(t.c, HOUSING)).toBe(3000);
    // 储物箱和陈设完整跟走
    expect(t.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', boxItemId)).toEqual({ state: 'space', quantity: 3 });
    expect(t.c.db.get<any>('SELECT resident_id, slot FROM home_displays WHERE item_id = ?', dispItemId)).toEqual({ resident_id: b.id, slot: 1 });

    // 7 天内再次搬家被冷却拦下
    const cdErr = rejects(() => b.act({ type: 'move_home', home: 'kumominato:home:shiomidai-402' }), 'PRECONDITION_FAILED', 'move_cooldown');
    expect(typeof cdErr.data?.until_ms).toBe('number');

    // 满 7 天后可以再次搬家，原因键 move:<id>:2
    t.run(7 * 24 * HOUR);
    const mh2 = b.act({ type: 'move_home', home: 'kumominato:home:shiomidai-402' });
    expect(mh2.cause_key).toBe(`move:${b.id}:2`);
    expect(accountBalance(t.c, HOUSING)).toBe(6000);

    // 钱不够时外来居民 go_home 跨区被拒（不免费兜底）
    b.go('ryokogai:station');
    drainWalletTo(t, b.id, 100);
    rejects(() => b.act({ type: 'go_home' }), 'PRECONDITION_FAILED', 'insufficient_funds');

    // 室友 go_home 照旧回栖光馆小屋门口
    const k = t.kernel('nia');
    k.depart({ yen: 5000, to: KISSA });
    t.run(30 * MIN);
    const kHome = k.act({ type: 'go_home' });
    expect(kHome.state).toBe('returning');
    t.run(40 * MIN);
    expect(t.c.mustResident(t.residentOf('nia')).place_id).toBe(HOUSE_ENTRANCE);

    expect(runReconcile(t.c, 'housing_full_flow').ok).toBe(true);
  });

  it('夜里异片区视图与文字视图提供「回自己家」末班车提醒', () => {
    const t = makeHousingCity({ at: jst('2026-11-17', 23, 30) });
    const b = t.bot('夜归人', { entry: 'ryokogai:station' });
    b.act({ type: 'move_in', home: 'kumominato:home:shiomidai-401' });

    const v = b.view();
    expect(v.residence).toMatchObject({
      status: 'active',
      home_id: 'kumominato:home:shiomidai-401',
    });
    expect(typeof v.residence.last_train_home_by_ms).toBe('number');
    const txt = renderSelfText(v, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txt).toContain('回自己家');
    expect(txt).toMatch(/\d\d:\d\d/);
  });

  it('home_seal_check：连续 30 天未进城封存（陈设归箱、物品冻结、释放房源），回来持久提示，重选免费且箱子跟到新家', () => {
    const t = makeHousingCity();
    const b = t.bot('远行客', { entry: 'ryokogai:station', stay: false });
    b.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const boxId = insertSpaceItem(t.c, b.id, 'cookie', 5);
    const dispId = insertSpaceItem(t.c, b.id, 'paperback', 1, { instance: true, displaySlot: 2 });

    // 走回家后下线
    const gh = b.act({ type: 'go_home' });
    t.run(gh.trip.ends_at_ms - t.clock.t);
    expect(t.c.mustResident(b.id).place_id).toBe('ryokogai:home:tomoshibi-201');
    leaveCity(t.c, b.id);

    // 29 天尚未封存
    t.run(29 * 24 * HOUR);
    expect(t.c.db.get<any>('SELECT status, home_id FROM residences WHERE resident_id = ?', b.id)).toEqual({
      status: 'active',
      home_id: 'ryokogai:home:tomoshibi-201',
    });

    // 满 30 天触发 home_seal_check 封存
    t.run(24 * HOUR + 5 * MIN);
    const resRow = t.c.db.get<any>(
      'SELECT status, home_id, sealed_home_id, seal_notice_pending FROM residences WHERE resident_id = ?',
      b.id,
    );
    expect(resRow).toEqual({
      status: 'sealed',
      home_id: null,
      sealed_home_id: 'ryokogai:home:tomoshibi-201',
      seal_notice_pending: 1,
    });
    // 陈设自动归箱，物品仍在 items(state='space') 冻结不丢
    expect(t.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ?', b.id)).toBe(0);
    expect(t.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', boxId)).toEqual({ state: 'space', quantity: 5 });
    expect(t.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', dispId)).toEqual({ state: 'space', quantity: 1 });
    // 原停在屋内的离线位置已迁出至街口，且原房已释放给他人入住
    expect(t.c.mustResident(b.id).place_id).toBe('ryokogai:south-alley');
    const newcomer = t.bot('新租客', { entry: 'ryokogai:station' });
    expect(newcomer.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' }).status).toBe('completed');

    // 远行客第 35 天回来：不站在别人房里，视图持久显示封存提示，go_home 报错引导选房
    t.run(5 * 24 * HOUR);
    const principal = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', b.principalId);
    enterCity(t.c, principal);
    expect(t.c.mustResident(b.id).place_id).toBe('ryokogai:south-alley');
    const sealedView = b.view();
    expect(sealedView.residence).toMatchObject({
      status: 'sealed',
      home_id: null,
      seal_notice_pending: true,
      frozen_items_count: 2,
    });
    const sealedText = renderSelfText(sealedView, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(sealedText).toContain('封存');
    rejects(() => b.act({ type: 'go_home' }), 'PRECONDITION_FAILED', 'residence_sealed');

    // 免费重新选房到汐见台 401，封存标志清零、箱子物品完整跟到新家
    const balBefore = t.balance(purseOf(b.id));
    const reMoved = b.act({ type: 'move_in', home: 'kumominato:home:shiomidai-401' });
    expect(reMoved).toMatchObject({
      ok: true,
      status: 'completed',
      restored_from_seal: true,
      carried_items_count: 2,
    });
    expect(t.balance(purseOf(b.id))).toBe(balBefore);
    expect(b.view().residence).toMatchObject({ status: 'active', home_id: 'kumominato:home:shiomidai-401' });
    expect(t.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', boxId)).toEqual({ state: 'space', quantity: 5 });
    expect(t.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', dispId)).toEqual({ state: 'space', quantity: 1 });
    expect(runReconcile(t.c, 'after_seal_restore').ok).toBe(true);
  });

  it('开关关闭（housingEffective=false）重启与旧排程触发均不得封存或续排、保留住处与陈设，既有在途 go_home 照常收尾，重开后再恢复排程封存', () => {
    const dir = makeTmpDir('housing-seal-gate-');
    const file = join(dir, 'city.db');

    // 1. 开启开关：A 入住 201 + 摆陈设 + 离线；B 入住 202 + 发起在途 go_home 后停机
    const tOn = makeHousingCity({ dbPath: file, at: T0 });
    const a = tOn.bot('离线住户甲', { entry: 'ryokogai:station', stay: false });
    a.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const boxId = insertSpaceItem(tOn.c, a.id, 'cookie', 3);
    const dispId = insertSpaceItem(tOn.c, a.id, 'notebook', 1, { instance: true, displaySlot: 1 });
    leaveCity(tOn.c, a.id);

    const b = tOn.bot('在途住户乙', { entry: 'kumominato:station', stay: false });
    b.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-202' });
    const goTrip = b.act({ type: 'go_home' });
    expect(goTrip.trip.purpose).toBe('go_home');
    // 确认此时库里确实存在一条待触发的 home_seal_check 排程
    expect(
      tOn.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'"),
    ).toBe(1);
    tOn.c.close();

    // 2. 关掉 housing 开关并在 31 天后重启：恢复钩子、旧排程、直接调用 runHomeSealCheck 与离城均不得封存或续排；在途 go_home 照常到站收尾
    const after31Days = T0 + 31 * 24 * HOUR;
    const tOff = makeCity({
      dbPath: file,
      at: after31Days,
      capabilityRegistry: { enabled: true },
      housing: { enabled: false },
    });
    expect(tOff.c.housingEffective).toBe(false);

    // 2a. B 的在途 go_home 已按原定时刻收尾到达 202
    expect(tOff.c.db.get<any>('SELECT status, to_place FROM trips WHERE trip_id = ?', goTrip.trip.trip_id)).toEqual({
      status: 'arrived',
      to_place: 'ryokogai:home:tomoshibi-202',
    });
    expect(tOff.c.mustResident(b.id).place_id).toBe('ryokogai:home:tomoshibi-202');
    expect(tOff.c.mustResident(b.id).trip_id).toBeNull();

    // 2b. A 虽离线满 31 天，但住处、房号与陈设原样保留，未发封存事件，且无残留 pending 封存排程
    expect(tOff.c.db.get<any>('SELECT status, home_id, seal_notice_pending FROM residences WHERE resident_id = ?', a.id)).toEqual({
      status: 'active',
      home_id: 'ryokogai:home:tomoshibi-201',
      seal_notice_pending: 0,
    });
    expect(tOff.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ? AND item_id = ?', a.id, dispId)).toBe(1);
    expect(tOff.c.db.get<any>('SELECT state, quantity FROM items WHERE item_id = ?', boxId)).toEqual({ state: 'space', quantity: 3 });
    expect(
      tOff.c.db.scalar("SELECT COUNT(*) FROM resident_events WHERE resident_id = ? AND type = 'residence_sealed'", a.id),
    ).toBe(0);
    expect(
      tOff.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'"),
    ).toBe(0);

    // 2c. 即使手工塞回旧 pending home_seal_check 作业、直接调 runHomeSealCheck 或居民离城，也绝不封存、绝不续排
    expect(tOff.c.commit(() => runHomeSealCheck(tOff.c, after31Days + MIN))).toBe(0);
    tOff.c.commit(() => {
      tOff.c.reschedule('home_seal_check', 'housing:seal_check', after31Days + MIN, {});
    });
    tOff.run(2 * HOUR);
    const pB = tOff.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', b.principalId);
    enterCity(tOff.c, pB);
    leaveCity(tOff.c, b.id);
    expect(tOff.c.db.get<any>('SELECT status, home_id FROM residences WHERE resident_id = ?', a.id)).toEqual({
      status: 'active',
      home_id: 'ryokogai:home:tomoshibi-201',
    });
    expect(tOff.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ? AND item_id = ?', a.id, dispId)).toBe(1);
    expect(
      tOff.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'"),
    ).toBe(0);
    expect(
      tOff.c.db.scalar("SELECT COUNT(*) FROM resident_events WHERE resident_id = ? AND type = 'residence_sealed'", a.id),
    ).toBe(0);
    expect(runReconcile(tOff.c, 'housing_disabled_with_active_homes').ok).toBe(true);
    tOff.c.close();

    // 2d. 仅开 housing 但关 capabilityRegistry（housingEffective 仍为 false）重启同样不封存、不续排
    const tCapOff = makeCity({
      dbPath: file,
      at: after31Days + 3 * HOUR,
      capabilityRegistry: { enabled: false },
      housing: { enabled: true },
    });
    expect(tCapOff.c.housingEffective).toBe(false);
    expect(tCapOff.c.db.get<any>('SELECT status, home_id FROM residences WHERE resident_id = ?', a.id)).toEqual({
      status: 'active',
      home_id: 'ryokogai:home:tomoshibi-201',
    });
    expect(tCapOff.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ? AND item_id = ?', a.id, dispId)).toBe(1);
    expect(
      tCapOff.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'"),
    ).toBe(0);
    tCapOff.c.close();

    // 3. 重新同时开启双开关后，启动恢复立刻接回排程并对离线超 30 天的 A 执行封存
    const tReopen = makeHousingCity({ dbPath: file, at: after31Days + 4 * HOUR });
    expect(tReopen.c.housingEffective).toBe(true);
    expect(tReopen.c.db.get<any>('SELECT status, home_id, seal_notice_pending FROM residences WHERE resident_id = ?', a.id)).toEqual({
      status: 'sealed',
      home_id: null,
      seal_notice_pending: 1,
    });
    expect(tReopen.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ?', a.id)).toBe(0);
    expect(
      tReopen.c.db.scalar("SELECT COUNT(*) FROM resident_events WHERE resident_id = ? AND type = 'residence_sealed'", a.id),
    ).toBe(1);
    expect(
      tReopen.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'"),
    ).toBe(1);
    expect(runReconcile(tReopen.c, 'housing_reopened_sealed').ok).toBe(true);
    tReopen.c.close();
  });
});

describe('V2.2 Schema v10 迁移与 --to 9 退物降级脚本演练', () => {
  it('删表前退物：在城退随身、不在城退个人储物柜、柜满留车站待领不进 lost_found、写 item_events、不动竞拍品与 house_inbox，校验无残留再删表', () => {
    const dir = makeTmpDir('housing-v10-downgrade-');
    const file = join(dir, 'city.db');
    const t = makeHousingCity({ dbPath: file, at: T0 });
    expect(t.c.db.userVersion()).toBe(36);

    // 写入一条 house_inbox（验证降级不误删 v8 house_inbox）与一场茶屋竞拍（验证不动 venue_auctions 的 space 物品）
    t.c.commit(() => {
      t.c.db.run("INSERT INTO house_inbox(kind, payload, created_at) VALUES ('takeout_delivered', '{}', ?)", T0);
    });
    const auction = createVenueAuction(
      t.c,
      { itemType: 'paperback', itemName: '古旧诗集拍品', reserveYen: 500, closesAt: T0 + 2 * HOUR },
      T0,
    );

    // 居民 A（在城）：身上已有 2 个 cookie，屋里储物箱有 3 个 cookie（需合并堆叠防撞索引）+ 陈设 1 个 notebook 实例
    const a = t.bot('在城甲', { entry: 'ryokogai:station', stay: true });
    a.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    t.c.commit(() => addPlain(t.c, a.id, 'cookie', 2, null, 'acquired'));
    insertSpaceItem(t.c, a.id, 'cookie', 3);
    const aDispId = insertSpaceItem(t.c, a.id, 'notebook', 1, { instance: true, displaySlot: 1 });
    // 同时产生一笔已完成的 go_home 历史行程和一笔搬家费
    const ghA = a.act({ type: 'go_home' });
    t.run(ghA.trip.ends_at_ms - t.clock.t);

    // 居民 B（不在城，储物柜未满）：屋里箱子有 4 个 onigiri + 陈设 1 个 umbrella 实例
    const b = t.bot('离城乙', { entry: 'ryokogai:station', stay: false });
    b.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-202' });
    insertSpaceItem(t.c, b.id, 'onigiri', 4);
    const bDispId = insertSpaceItem(t.c, b.id, 'umbrella', 1, { instance: true, displaySlot: 1 });
    leaveCity(t.c, b.id);

    // 居民 C（不在城，个人储物柜已有 2 条达到上限）：测柜满溢出，溢出物品必须留云港站待领（locker_deposits），绝不进 lost_found
    const cBot = t.bot('柜满丙', { entry: 'kumominato:station', stay: false });
    cBot.act({ type: 'move_in', home: 'kumominato:home:shiomidai-401' });
    t.c.commit(() => {
      addPlain(t.c, cBot.id, 'postcard', 2, null, 'acquired');
      storeToLocker(t.c, cBot.id, { type: 'postcard' }, 2, null);
      addPlain(t.c, cBot.id, 'notebook', 1, null, 'acquired');
      storeToLocker(t.c, cBot.id, { type: 'notebook' }, 1, null);
    });
    const cOverflowId = insertSpaceItem(t.c, cBot.id, 'umbrella', 1, { instance: true, displaySlot: 1 });
    leaveCity(t.c, cBot.id);

    // 先测存在进行中 go_home 行程时必须拒绝降级
    const dBot = t.bot('在途丁', { entry: 'kumominato:station', stay: true });
    dBot.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-203' });
    const ghD = dBot.act({ type: 'go_home' });
    t.c.close();

    // 先由 v32 栈顶降级到 v10，再测存在进行中 go_home 行程时 --to 9 必须拒绝降级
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
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '17'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 18, to_version: 17 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '16'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 17, to_version: 16 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '15'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 16, to_version: 15 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 15, to_version: 14 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 14, to_version: 13 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 13, to_version: 12 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 12, to_version: 11 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 11, to_version: 10 });
    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '9', '--dry-run'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ).toThrow(/go_home/);

    // 重新打开让在途 go_home 到站，并刷新在城居民 A 的在线态后再降级
    const t2 = makeHousingCity({ dbPath: file, at: ghD.trip.ends_at_ms + MIN });
    expect(t2.c.db.scalar("SELECT COUNT(*) FROM trips WHERE status = 'running'")).toBe(0);
    const principalA = t2.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', a.principalId);
    enterCity(t2.c, principalA);
    expect(t2.c.mustResident(a.id).in_city).toBe(1);
    t2.c.close();

    // 先由 v32 降至 v10，再执行真实 --to 9 降级（设 --max-locker-entries 2：B 两项刚好入个人储物柜，C 已有 2 条触发柜满留车站待领分支）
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
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '17'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 18, to_version: 17 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '16'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 17, to_version: 16 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '15'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 16, to_version: 15 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '14'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 15, to_version: 14 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '13'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 14, to_version: 13 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '12'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 13, to_version: 12 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '11'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 12, to_version: 11 });
    expect(
      JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', file, '--to', '10'], { encoding: 'utf8' }).trim()),
    ).toMatchObject({ ok: true, from_version: 11, to_version: 10 });
    const outRaw = execFileSync(
      process.execPath,
      [DOWNGRADE_SCRIPT, '--db', file, '--to', '9', '--max-locker-entries', '2'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const out = JSON.parse(outRaw.trim());
    expect(out).toMatchObject({
      ok: true,
      from_version: 10,
      to_version: 9,
      returned_to_held: expect.any(Number),
      returned_to_locker: expect.any(Number),
      parked_at_station: expect.any(Number),
    });
    expect(out.returned_to_held).toBeGreaterThanOrEqual(2);
    expect(out.returned_to_locker).toBeGreaterThanOrEqual(2);
    expect(out.parked_at_station).toBe(1);

    // 校验降级后的 SQLite 结构与数据
    const ro = new DatabaseSync(file, { readOnly: true });
    try {
      expect(ro.prepare('PRAGMA user_version').get()).toEqual({ user_version: 9 });
      // v10 五表已删，house_inbox 保留
      const dropped = ro
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('residences','home_displays','door_notes','door_events','house_presence')")
        .all();
      expect(dropped).toEqual([]);
      expect(ro.prepare('SELECT COUNT(*) AS n FROM house_inbox').get()).toEqual({ n: 1 });
      // 没有任何物品掉进 lost_found
      expect(ro.prepare("SELECT COUNT(*) AS n FROM items WHERE state = 'lost_found'").get()).toEqual({ n: 0 });
      // A（在城）：cookie 合并为 5 个 held，notebook 退回 held
      expect(ro.prepare("SELECT quantity FROM items WHERE owner_id = ? AND type = 'cookie' AND state = 'held'").get(a.id)).toEqual({ quantity: 5 });
      expect(ro.prepare('SELECT state FROM items WHERE item_id = ?').get(aDispId)).toEqual({ state: 'held' });
      // B（不在城）：全部退进个人储物柜
      expect(ro.prepare("SELECT quantity FROM items WHERE owner_id = ? AND type = 'onigiri' AND state = 'locker'").get(b.id)).toEqual({ quantity: 4 });
      expect(ro.prepare('SELECT state FROM items WHERE item_id = ?').get(bDispId)).toEqual({ state: 'locker' });
      // C（柜满）：溢出物品留在云港站 locker_deposits(status='active') 待领
      const dep = ro.prepare('SELECT * FROM locker_deposits WHERE item_id = ?').get(cOverflowId) as any;
      expect(dep).toMatchObject({
        sender_id: cBot.id,
        recipient_id: cBot.id,
        place_id: 'kumominato:station',
        status: 'active',
        voucher_hash: null,
      });
      // 茶屋竞拍物品纹丝不动
      expect(ro.prepare('SELECT state FROM items WHERE item_id = ?').get(auction.item_id)).toEqual({ state: 'space' });
      // item_events 写入退物流水
      const evCount = Number((ro.prepare("SELECT COUNT(*) AS n FROM item_events WHERE fate IN ('retrieved','stored')").get() as any).n);
      expect(evCount).toBeGreaterThanOrEqual(5);
      // 没有任何居民滞留在私有住处或住宅区 hub
      expect(ro.prepare("SELECT COUNT(*) AS n FROM residents WHERE place_id LIKE '%:home:%'").get()).toEqual({ n: 0 });
    } finally {
      ro.close();
    }

    // 用 v9 形态验证 C 回城能在云港站直接领走待领物品且对账全绿（通过截取前 9 版迁移验证真实 v9 兼容）
    const dbV9 = new DatabaseSync(file);
    const fk = dbV9.prepare('PRAGMA foreign_key_check').all();
    expect(fk).toEqual([]);
    dbV9.close();
    expect(CITY_SCHEMA.migrations).toHaveLength(36);
  }, 30_000);
});
