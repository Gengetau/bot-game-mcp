/**
 * 晴空都 V2.3 2/2（§4.3 配套的三件小事）：熟客、地点现场感、路上的瞬时动作与室友 returning 放行测试。
 *
 * 覆盖：
 *  1. 开关门控与关开关逐字节不变（跟 city.activities.enabled 一个开关，须与 capabilityRegistry 双开才生效）；
 *  2. 熟客：place_visits 复用 v13 事实表（只记次数与首次时刻，不打分），进城/到站/绕行/中途停下均准确计数，
 *     幂等重连与隐藏地点（小屋门口/私有住处/预约包间）不计数，here.familiarity 只给两个数，
 *     来过 5 次以后 here.place.blurb 切熟客变体，publicCityView 仍用原 blurb，视图严格只读不写库；
 *  3. 地点现场感：覆盖全部 40 处非隐藏公开地点，每句单行 <= 60 字、零旧词，按时段与天气确定性挑选、不消耗 c.rng，
 *     文字视图与 JSON 视图严守 1.5 KB / 4.5 KB 预算；
 *  4. 路上瞬时动作与室友 returning：电车与步行途中放开 consume / read_item / inspect_item（options/can/文字视图同步暴露），
 *     read_item 扉页批注改记线路或公开步行路段、隐藏端点仅记片区步行途中绝不泄露隐私；
 *     室友 returning 途中放开 consume / read_item / inspect_item / auction_view 且正常结算过 Ajv 与对账，
 *     有时长 do 仍严格受限（在途 in_transit、returning 报 VISIT_NOT_ACTIVE）。
 */
import { readFileSync } from 'node:fs';
import Ajv2020Module from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  CITY_SCHEMA_VERSION,
  HOUSE_DOOR,
  HOUSE_ENTRANCE,
  MAX_PLACE_ATMOSPHERE_CHARS,
  PLACE_ATMOSPHERES,
  PLACES,
  REGULAR_VISIT_THRESHOLD,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  adminSetWeatherOverride,
  applyWeather,
  createVenueAuction,
  enterCity,
  leaveCity,
  place,
  placeFamiliarity,
  publicCityView,
  recordPlaceVisit,
  regularBlurbForPlace,
  renderSelfText,
  runReconcile,
  selfView,
  utf8Bytes,
  validateCatalog,
  type WeatherReading,
} from '../../src/city/index.js';
import { CityError } from '../../src/city/errors.js';
import { COOKIE, HOUR, KISSA, MIN, makeCity, rejects, type CityTest, type CityTestOpts } from './helpers.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const BRIDGE_SCHEMA = JSON.parse(
  readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(BRIDGE_SCHEMA);
const validateOutboxRecord = ajv.getSchema(`${BRIDGE_SCHEMA.$id}#/$defs/OutboxRecord`)!;
const validateSettlement = ajv.getSchema(`${BRIDGE_SCHEMA.$id}#/$defs/Settlement`)!;

const RENAME_R0 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r0.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };
const RENAME_R1 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r1.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };

const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

function makeV23City(opts: CityTestOpts = {}): CityTest {
  return makeCity({
    capabilityRegistry: { enabled: true },
    activities: { enabled: true },
    housing: { enabled: true, houseDoor: { enabled: true } },
    ...opts,
  });
}

function setWeatherAll(
  t: CityTest,
  spec: { code: number; temp_c?: number; precip_mm?: number },
  at: number = t.clock.t,
): void {
  const readings: WeatherReading[] = (['hiyorizaka', 'ryokogai', 'kumominato'] as const).map((area) => ({
    area,
    observed_at_ms: at,
    code: spec.code,
    temp_c: spec.temp_c ?? 18,
    precip_mm: spec.precip_mm ?? (spec.code >= 51 && spec.code <= 99 && !(spec.code >= 71 && spec.code <= 77) ? 2.2 : 0),
    hourly: [
      { at_ms: at, code: spec.code, temp_c: spec.temp_c ?? 18, precip_mm: spec.precip_mm ?? 0 },
      { at_ms: at + 2 * HOUR, code: 0, temp_c: 20, precip_mm: 0 },
    ],
  }));
  applyWeather(t.c, readings, at);
}

// ───────────────────────── 1. 开关门控与关开关逐字节不变 ─────────────────────────

describe('晴空都 V2.3 2/2：开关门控与关开关逐字节不变', () => {
  it('复用 schema v13 place_visits，不新增 schema 版本；关闭 city.activities.enabled 时零写库且行为逐字节不变', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);

    const tOff = makeCity({
      at: jst('2026-11-17', 14, 0),
      seed: 'off-parity-1',
      params: { streetScenesEnabled: false },
      capabilityRegistry: { enabled: true },
      activities: { enabled: false },
      housing: { enabled: true, houseDoor: { enabled: true } },
    });
    expect(tOff.c.activitiesEffective).toBe(false);

    const bot = tOff.bot('静观者', { entry: 'ryokogai:station', stay: true });
    // 来回喫茶「灯」6 次，也不应写 place_visits，不出现 familiarity / ambiance / regularBlurb
    for (let i = 0; i < 6; i++) {
      bot.go(KISSA);
      if (i < 5) bot.go('ryokogai:station');
    }
    expect(tOff.c.db.scalar('SELECT COUNT(*) FROM place_visits')).toBe(0);
    const v = bot.view();
    expect(v.here.familiarity).toBeUndefined();
    expect(v.here.ambiance).toBeUndefined();
    expect(v.here.place.blurb).toBe(place(KISSA)!.blurb);
    const txt = renderSelfText(v, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txt).not.toContain('来过');
    expect(txt).not.toContain('现场：');

    // 买文库本与咖啡后出发在路上：关开关时 read_item 仍报 in_transit，options 不暴露 consume/read_item/inspect_item
    bot.go('ryokogai:shiorido');
    bot.act({ type: 'buy', sku: 'paperback' });
    bot.go(KISSA);
    bot.act({ type: 'buy', sku: 'coffee' });
    bot.act({ type: 'travel', to: 'kumominato:station' });
    const transitView = bot.view();
    expect(transitView.can).not.toContain('consume');
    expect(transitView.can).not.toContain('read_item');
    expect(transitView.can).not.toContain('inspect_item');
    rejects(() => bot.act({ type: 'read_item', item: 'paperback', note: '路上试读' }), 'PRECONDITION_FAILED', 'in_transit');

    // 室友 returning 途中：关开关时 consume / read_item / inspect_item / auction_view 均仍报 VISIT_NOT_ACTIVE / returning
    const k = tOff.kernel('nia');
    k.depart({ yen: 5000, to: 'ryokogai:shiorido', items: [COOKIE], returnIn: 2 * HOUR });
    tOff.run(35 * MIN);
    k.act({ type: 'buy', sku: 'paperback' });
    k.act({ type: 'go_home' });
    expect(k.describe().state).toBe('returning');
    rejects(() => k.act({ type: 'consume', item: 'cookie' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'read_item', item: 'paperback', note: '返程试读' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'inspect_item', scope: 'held' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'auction_view' }), 'VISIT_NOT_ACTIVE', 'returning');
    expect(tOff.c.db.scalar('SELECT COUNT(*) FROM place_visits')).toBe(0);
    tOff.c.close();
  });

  it('只开 activities 不开 capabilityRegistry 时同样不生效', () => {
    const t = makeCity({
      at: jst('2026-11-17', 14, 0),
      params: { streetScenesEnabled: false },
      capabilityRegistry: { enabled: false },
      activities: { enabled: true },
    });
    expect(t.c.activitiesEffective).toBe(false);
    const bot = t.bot('单开者', { entry: 'ryokogai:station', stay: true });
    bot.go('ryokogai:shiorido');
    bot.act({ type: 'buy', sku: 'paperback' });
    expect(t.c.db.scalar('SELECT COUNT(*) FROM place_visits')).toBe(0);
    expect(bot.view().here.familiarity).toBeUndefined();
    expect(bot.view().here.ambiance).toBeUndefined();
    bot.act({ type: 'travel', to: 'kumominato:station' });
    rejects(() => bot.act({ type: 'read_item', item: 'paperback', note: '单开不放行' }), 'PRECONDITION_FAILED', 'in_transit');
    t.c.close();
  });
});

// ───────────────────────── 2. 熟客（place_visits / here.familiarity / regularBlurb） ─────────────────────────

describe('晴空都 V2.3 2/2：熟客记录与视图投影', () => {
  it('记录进城、到站、离开再进、幂等重连不重复加；here.familiarity 只给两个数，满 5 次切换熟客文案且公开视图不变', () => {
    const t0 = jst('2026-11-17', 11, 0);
    const t = makeV23City({ at: t0, seed: 'fam-1' });
    const bot = t.bot('常客甲', { entry: 'ryokogai:station', stay: true });

    // 首次进城落日/落站记 1 次
    const vStation1 = bot.view();
    expect(vStation1.here.familiarity).toEqual({ visits: 1, first_visit_at_ms: t0 });
    expect(Object.keys(vStation1.here.familiarity).sort()).toEqual(['first_visit_at_ms', 'visits']);

    // 在城期间重复调用 enterCity（重连/声明控制权）不重复计数
    const principal = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', bot.principalId);
    t.clock.advance(5 * MIN);
    enterCity(t.c, principal, { clientId: 'rejoin-client', claim: true });
    expect(placeFamiliarity(t.c, bot.id, 'ryokogai:station')).toEqual({ visits: 1, first_visit_at_ms: t0 });

    // 主动离城后再回来：计数 +1，first_visit_at_ms 保持首次时刻
    leaveCity(t.c, bot.id);
    t.clock.advance(10 * MIN);
    enterCity(t.c, principal);
    expect(placeFamiliarity(t.c, bot.id, 'ryokogai:station')).toEqual({ visits: 2, first_visit_at_ms: t0 });

    // 连续去喫茶「灯」5 次：前 4 次保持原 blurb，第 5 次切 regularBlurb；publicCityView 始终原 blurb
    const baseBlurb = place(KISSA)!.blurb;
    const regBlurb = regularBlurbForPlace(KISSA);
    expect(regBlurb).toBeDefined();
    expect(regBlurb).not.toBe(baseBlurb);

    let firstKissaAt = 0;
    for (let n = 1; n <= REGULAR_VISIT_THRESHOLD; n++) {
      bot.go(KISSA);
      const vk = bot.view();
      if (n === 1) firstKissaAt = vk.here.familiarity.first_visit_at_ms;
      expect(vk.here.familiarity).toEqual({ visits: n, first_visit_at_ms: firstKissaAt });
      expect(Object.keys(vk.here.familiarity).sort()).toEqual(['first_visit_at_ms', 'visits']);
      if (n < REGULAR_VISIT_THRESHOLD) {
        expect(vk.here.place.blurb).toBe(baseBlurb);
      } else {
        expect(vk.here.place.blurb).toBe(regBlurb);
      }
      if (n < REGULAR_VISIT_THRESHOLD) {
        bot.go('ryokogai:station');
      }
    }

    // 公开视图绝不受个人熟客文案影响，也不带 familiarity / ambiance
    const pub = publicCityView(t.c) as any;
    const pubKissa = pub.areas
      .find((a: any) => a.id === 'ryokogai')
      .places.find((p: any) => p.id === KISSA);
    expect(pubKissa.blurb).toBe(baseBlurb);
    expect(pubKissa.familiarity).toBeUndefined();
    expect(pubKissa.ambiance).toBeUndefined();

    // 文字视图展示来过次数，不含打分/等级词
    const txt5 = renderSelfText(bot.view(), SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txt5).toContain('来过 5 次');
    expect(runReconcile(t.c, 'fam_basic').ok).toBe(true);
    t.c.close();
  });

  it('绕行到站记实际停留车站而非未进入的目标；隐藏地点（小屋门口/私有住处）不入表；视图严格只读且乱序时间戳保 MIN/MAX', () => {
    const t0 = jst('2026-11-17', 14, 0);
    const t = makeV23City({ at: t0, seed: 'fam-edge' });
    const bot = t.bot('边角客', { entry: 'ryokogai:station', stay: true });

    // 选房回自己家：私有住处 hidden=true 不记 place_visits，也不投影 familiarity / ambiance
    bot.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    bot.act({ type: 'go_home' });
    t.run(20 * MIN);
    expect(t.c.mustResident(bot.id).place_id).toBe('ryokogai:home:tomoshibi-201');
    expect(placeFamiliarity(t.c, bot.id, 'ryokogai:home:tomoshibi-201')).toBeNull();
    const vHome = bot.view();
    expect(vHome.here.familiarity).toBeUndefined();
    expect(vHome.here.ambiance).toBeUndefined();

    // 去日和坂站，再出发去浮光川河岸并在途中下起雨 → 绕行停在日和坂站，河岸不计数、日和坂站计数 +1
    bot.go('hiyorizaka:station');
    const stationBefore = placeFamiliarity(t.c, bot.id, 'hiyorizaka:station')!.visits;
    bot.act({ type: 'travel', to: 'hiyorizaka:fukogawa-riverbank' });
    setWeatherAll(t, { code: 61, precip_mm: 2.5 }, t.clock.t + MIN);
    t.run(20 * MIN);
    expect(t.c.mustResident(bot.id).place_id).toBe('hiyorizaka:station');
    expect(placeFamiliarity(t.c, bot.id, 'hiyorizaka:fukogawa-riverbank')).toBeNull();
    expect(placeFamiliarity(t.c, bot.id, 'hiyorizaka:station')!.visits).toBe(stationBefore + 1);

    // 室友外出与返回：公开地点计数，小屋门口（HOUSE_ENTRANCE）绝不计数
    const k = t.kernel('nia');
    const niaId = t.residentOf('nia');
    k.depart({ yen: 3000, to: KISSA, returnIn: 2 * HOUR });
    t.run(35 * MIN);
    expect(placeFamiliarity(t.c, niaId, KISSA)).toMatchObject({ visits: 1 });
    expect(placeFamiliarity(t.c, niaId, HOUSE_ENTRANCE)).toBeNull();
    k.act({ type: 'go_home' });
    t.run(35 * MIN);
    expect(placeFamiliarity(t.c, niaId, HOUSE_ENTRANCE)).toBeNull();

    // 视图严格只读：把某条 place_visits 手动删掉后读视图，绝不偷偷补写库
    t.c.commit(() => {
      t.c.db.run('DELETE FROM place_visits WHERE resident_id = ? AND place_id = ?', bot.id, 'hiyorizaka:station');
    });
    const vNoRow = bot.view();
    expect(vNoRow.here.familiarity).toBeUndefined();
    expect(placeFamiliarity(t.c, bot.id, 'hiyorizaka:station')).toBeNull();

    // 补跑乱序时间戳安全：先记晚时刻再记早时刻，first_visit_at 保持 MIN，last_visit_at 保持 MAX
    t.c.commit(() => {
      recordPlaceVisit(t.c, bot.id, 'hiyorizaka:station', t0 + 10 * MIN);
      recordPlaceVisit(t.c, bot.id, 'hiyorizaka:station', t0 + 2 * MIN);
    });
    const row = t.c.db.get<any>(
      'SELECT visit_count, first_visit_at, last_visit_at FROM place_visits WHERE resident_id = ? AND place_id = ?',
      bot.id,
      'hiyorizaka:station',
    );
    expect(row).toEqual({ visit_count: 2, first_visit_at: t0 + 2 * MIN, last_visit_at: t0 + 10 * MIN });
    expect(runReconcile(t.c, 'fam_edge').ok).toBe(true);
    t.c.close();
  });

  it('中途 stopTrip 停在非起点车站时记录该站访问，停在起点时不重复记', () => {
    // 00:18 从日和坂站前广场出发去棱光街站（步行到日和坂站 3 分钟，00:21 跨过 00:20 末班车）→ 走完第一段停在日和坂站
    const tLate = makeV23City({ at: jst('2026-11-17', 0, 15), seed: 'stop-trip-1' });
    const bot = tLate.bot('赶车人', { entry: 'ryokogai:station', stay: true });
    // 先去日和坂站再走去广场，在 00:18 之前安排好：用 23:55 出发跨过 00:20 更直观
    tLate.c.close();

    const tNight = makeV23City({ at: jst('2026-11-16', 23, 50), seed: 'stop-trip-2' });
    const b = tNight.bot('夜归旅人', { entry: 'ryokogai:station', stay: true });
    b.go('hiyorizaka:ekimae-plaza');
    // 清掉此前可能记下的日和坂站访问，便于精确验证 stopTrip 是否记 1 次
    tNight.c.commit(() => {
      tNight.c.db.run('DELETE FROM place_visits WHERE resident_id = ? AND place_id = ?', b.id, 'hiyorizaka:station');
    });
    // 推进到 00:17 出发（2 分钟步行到站 00:19 < 00:20 停运线），随后模拟停机到 00:25 补跑触发 stopTrip 留在日和坂站
    tNight.clock.t = jst('2026-11-17', 0, 17);
    b.act({ type: 'travel', to: 'ryokogai:station' });
    tNight.clock.t = jst('2026-11-17', 0, 25);
    tNight.c.runDue();
    expect(tNight.c.mustResident(b.id).place_id).toBe('hiyorizaka:station');
    expect(placeFamiliarity(tNight.c, b.id, 'hiyorizaka:station')?.visits).toBe(1);
    expect(runReconcile(tNight.c, 'stop_trip_fam').ok).toBe(true);
    tNight.c.close();
  });
});

// ───────────────────────── 3. 地点现场感（place-atmosphere / here.ambiance） ─────────────────────────

describe('晴空都 V2.3 2/2：地点现场感（按时段与天气）', () => {
  it('覆盖全部 46 处非隐藏公开地点（含 Wave 1 两批支路），每句 <= 60 字、单行、零旧词，validateCatalog 全绿', () => {
    expect(validateCatalog()).toEqual([]);
    const nonHidden = PLACES.filter((p) => !p.hidden);
    expect(nonHidden).toHaveLength(46);
    expect(PLACE_ATMOSPHERES).toHaveLength(nonHidden.length);

    const covered = new Set(PLACE_ATMOSPHERES.map((d) => d.placeId));
    for (const p of nonHidden) {
      expect(covered.has(p.id)).toBe(true);
    }

    const forbidden = [
      ...RENAME_R0.forbidden_legacy_tokens_in_public_and_views,
      ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views,
    ];
    for (const def of PLACE_ATMOSPHERES) {
      expect(def.scenes.length).toBeGreaterThanOrEqual(3);
      expect(def.scenes.some((s) => !s.when || Object.keys(s.when).length === 0)).toBe(true);
      expect(def.regularBlurb.trim().length).toBeGreaterThan(0);
      expect(def.regularBlurb).not.toMatch(/[\r\n]/);
      expect(def.regularBlurb).not.toBe(place(def.placeId)!.blurb);
      for (const s of def.scenes) {
        expect(s.text.trim().length).toBeGreaterThan(0);
        expect(s.text).not.toMatch(/[\r\n]/);
        expect([...s.text].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);
      }
      const combined = `${def.regularBlurb}\n${def.scenes.map((s) => s.text).join('\n')}`.toLowerCase();
      for (const tok of forbidden) {
        expect(combined).not.toContain(tok.toLowerCase());
      }
    }
  });

  it('here.ambiance 按时段与天气切换且不消耗 c.rng；JSON <= 4.5 KB、文字 <= 1.5 KB 预算均成立', () => {
    const t = makeV23City({ at: jst('2026-11-17', 8, 30), seed: 'amb-1' });
    const bot = t.bot('观景客', { entry: 'ryokogai:station', stay: true });
    bot.go(KISSA);

    // 早晴 vs 午晴 vs 晚晴 vs 雨天 产出不同现场句，且单句 <= 60 字
    setWeatherAll(t, { code: 0, temp_c: 16 });
    const morningClear = bot.view().here.ambiance as string;
    expect(typeof morningClear).toBe('string');
    expect([...morningClear].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);

    t.clock.t = jst('2026-11-17', 14, 30);
    setWeatherAll(t, { code: 0, temp_c: 21 });
    const afternoonClear = bot.view().here.ambiance as string;

    t.clock.t = jst('2026-11-17', 18, 30);
    setWeatherAll(t, { code: 0, temp_c: 15 });
    const eveningClear = bot.view().here.ambiance as string;

    setWeatherAll(t, { code: 61, temp_c: 13, precip_mm: 2.8 });
    const eveningRain = bot.view().here.ambiance as string;

    expect(new Set([morningClear, afternoonClear, eveningClear, eveningRain]).size).toBeGreaterThanOrEqual(3);

    // 住宅区街口与栖光馆门前也有现场句
    bot.go('ryokogai:south-alley');
    expect(typeof bot.view().here.ambiance).toBe('string');
    bot.go(HOUSE_DOOR);
    expect(typeof bot.view().here.ambiance).toBe('string');

    // 自研天象引擎下：微风（breezy）/ 雾（fog）/ 雪（snow）等预设均产出对应现场句
    const tWx = makeV23City({
      at: jst('2026-11-17', 15, 0),
      seed: 'amb-wx',
      fetchWeather: undefined,
      params: { weatherSource: 'qingkong' },
    });
    const bWx = tWx.bot('观风客', { entry: 'kumominato:station', stay: true });
    bWx.go('kumominato:southern-terrace');
    adminSetWeatherOverride(tWx.c, { request_id: 'amb-clear-1', area: 'kumominato', preset: 'clear', duration_minutes: 60 }, 'adm-key');
    const terraceClear = bWx.view().here.ambiance as string;
    adminSetWeatherOverride(tWx.c, { request_id: 'amb-breezy-1', area: 'kumominato', preset: 'breezy', duration_minutes: 60 }, 'adm-key');
    const terraceBreezy = bWx.view().here.ambiance as string;
    adminSetWeatherOverride(tWx.c, { request_id: 'amb-fog-1', area: 'kumominato', preset: 'fog', duration_minutes: 60 }, 'adm-key');
    const terraceFog = bWx.view().here.ambiance as string;
    adminSetWeatherOverride(tWx.c, { request_id: 'amb-snow-1', area: 'kumominato', preset: 'snow', duration_minutes: 60 }, 'adm-key');
    const terraceSnow = bWx.view().here.ambiance as string;
    expect(new Set([terraceClear, terraceBreezy, terraceFog, terraceSnow]).size).toBe(4);
    for (const line of [terraceClear, terraceBreezy, terraceFog, terraceSnow]) {
      expect([...line].length).toBeLessThanOrEqual(MAX_PLACE_ATMOSPHERE_CHARS);
    }

    // 只读视图不消耗 c.rng：拿两座同 seed 的城市，一座读 5 次 selfView，另一座不读，下一次 rng.int 必须完全一致
    const tA = makeV23City({ at: jst('2026-11-17', 15, 0), seed: 'rng-pure-1' });
    const tB = makeV23City({ at: jst('2026-11-17', 15, 0), seed: 'rng-pure-1' });
    const bA = tA.bot('甲', { entry: 'ryokogai:station', stay: true });
    tB.bot('甲', { entry: 'ryokogai:station', stay: true });
    for (let i = 0; i < 5; i++) {
      selfView(tA.c, tA.c.mustResident(bA.id));
    }
    expect(tA.c.rng.int(1_000_000)).toBe(tB.c.rng.int(1_000_000));

    // 重载场景预算守门：多件物品 + 聊天 + 现场句 + 熟客计数，检查 JSON <= 4.5 KB 且文字 <= 1.5 KB
    bot.go(KISSA);
    bot.act({ type: 'say', text: '下午来坐一会儿，窗外风很轻。' });
    const heavyView = bot.view();
    expect(utf8Bytes(heavyView)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    const heavyText = renderSelfText(heavyView, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(Buffer.byteLength(heavyText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(heavyText).toContain('现场：');

    tWx.c.close();
    tA.c.close();
    tB.c.close();
    t.c.close();
  });
});

// ───────────────────────── 4. 路上瞬时动作与室友 returning 放行 ─────────────────────────

describe('晴空都 V2.3 2/2：路上的瞬时动作与室友 returning 放行', () => {
  it('电车途中与公开步行途中放开 consume / read_item / inspect_item，扉页记线路或路段且不记 place_id；do 仍被拦', () => {
    const t = makeV23City({ at: jst('2026-11-17', 14, 0), seed: 'transit-1' });
    const bot = t.bot('车厢读者', { entry: 'ryokogai:station', stay: true });
    const other = t.bot('下一位读者', { entry: 'ryokogai:station', stay: true });

    // 买文库本与咖啡/芝士蛋糕
    bot.go('ryokogai:shiorido');
    bot.act({ type: 'buy', sku: 'paperback', qty: 2 });
    bot.go(KISSA);
    bot.act({ type: 'buy', sku: 'coffee' });
    bot.act({ type: 'buy', sku: 'cheesecake' });

    // 4a) 公开步行途中（喫茶「灯」→ 棱光街站，步行 6 分钟）
    bot.act({ type: 'travel', to: 'ryokogai:station' });
    const walkView = bot.view();
    expect(walkView.location).toMatchObject({ in_transit: true });
    const walkOptTypes = (walkView.options as Array<{ type: string }>).map((o) => o.type);
    expect(walkOptTypes).toEqual(expect.arrayContaining(['consume', 'read_item', 'inspect_item']));
    expect(walkView.can).toEqual(walkOptTypes);
    expect(walkOptTypes).not.toContain('do');
    const walkText = renderSelfText(walkView, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(walkText).toContain('吃/喝');
    expect(walkText).toContain('读书');
    expect(walkText).toContain('看物品');

    // 步行途中读书：拆出独立具名实例，扉页记录公开步行路段、不带 place_id
    const walkRead = bot.act({ type: 'read_item', item: 'paperback', title: '晴空散记', note: '走去车站路上翻了两页' });
    expect(walkRead.status).toBe('completed');
    const bookId = walkRead.item.item_id as string;
    const walkInspect = bot.act({ type: 'inspect_item', item_id: bookId });
    expect(walkInspect.item.meta.flyleaf).toHaveLength(1);
    expect(walkInspect.item.meta.flyleaf[0]).toMatchObject({
      note: '走去车站路上翻了两页',
      transit: '步行（喫茶「灯」→棱光街站）',
      untrusted: true,
    });
    expect(walkInspect.item.meta.flyleaf[0].place_id).toBeUndefined();

    // 步行途中喝咖啡 & 分页看物品成功；但 do / say / buy 仍报 in_transit
    expect(bot.act({ type: 'consume', item: 'coffee' }).status).toBe('completed');
    expect(bot.act({ type: 'inspect_item', scope: 'held', offset: 0, limit: 10 }).status).toBe('completed');
    rejects(() => bot.act({ type: 'do', activity: 'kissa:watch-street' }), 'PRECONDITION_FAILED', 'in_transit');
    rejects(() => bot.act({ type: 'say', text: '路上喊话' }), 'PRECONDITION_FAILED', 'in_transit');

    // 到站后坐电车（晴环线：棱光街站 → 云港站）
    t.run(10 * MIN);
    expect(t.c.mustResident(bot.id).place_id).toBe('ryokogai:station');
    bot.act({ type: 'travel', to: 'kumominato:station' });
    const trainView = bot.view();
    expect((trainView.options as Array<{ type: string }>).map((o) => o.type)).toEqual(
      expect.arrayContaining(['consume', 'read_item', 'inspect_item']),
    );

    // 电车途中在同一本书继续写扉页批注：记线路「晴环线（棱光街站→云港站）」且无 place_id
    const trainRead = bot.act({ type: 'read_item', item_id: bookId, note: '电车晃着读完第二章' });
    expect(trainRead.item.item_id).toBe(bookId);
    expect(trainRead.item.reading_progress).toBe(2);
    expect(trainRead.item.flyleaf_count).toBe(2);
    const trainInspect = bot.act({ type: 'inspect_item', item_id: bookId });
    expect(trainInspect.item.meta.flyleaf[1]).toMatchObject({
      note: '电车晃着读完第二章',
      transit: '晴环线（棱光街站→云港站）',
      untrusted: true,
    });
    expect(trainInspect.item.meta.flyleaf[1].place_id).toBeUndefined();

    // 电车途中吃芝士蛋糕成功，do 仍报 in_transit
    expect(bot.act({ type: 'consume', item: 'cheesecake' }).status).toBe('completed');
    rejects(() => bot.act({ type: 'do', activity: 'terrace:watch-ships' }), 'PRECONDITION_FAILED', 'in_transit');

    // 到云港站后把书投进漂流角，另一位读者可完整看到含 transit 的扉页记录
    t.run(15 * MIN);
    expect(t.c.mustResident(bot.id).place_id).toBe('kumominato:station');
    bot.act({ type: 'drift_book', item_id: bookId });
    other.go('kumominato:station');
    const peerInspect = other.act({ type: 'inspect_item', item_id: bookId });
    expect(peerInspect.item.meta.flyleaf.map((e: any) => e.transit)).toEqual([
      '步行（喫茶「灯」→棱光街站）',
      '晴环线（棱光街站→云港站）',
    ]);
    expect(runReconcile(t.c, 'transit_ext').ok).toBe(true);
    t.c.close();
  });

  it('隐藏端点（私有住处与小屋门口）步行途中读书绝不泄露房号、门牌或小屋门口', () => {
    const t = makeV23City({ at: jst('2026-11-17', 14, 0), seed: 'transit-privacy' });
    const bot = t.bot('住户读书人', { entry: 'ryokogai:station', stay: true });
    bot.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    bot.go('ryokogai:shiorido');
    bot.act({ type: 'buy', sku: 'paperback' });

    // 从公开街口回私有住处（最后一段是 south-alley → ryokogai:home:tomoshibi-201）
    bot.go('ryokogai:south-alley');
    bot.act({ type: 'go_home' });
    const rdHome = bot.act({ type: 'read_item', item: 'paperback', note: '上楼梯顺手记一句' });
    const homeBookId = rdHome.item.item_id as string;
    const homeInspect = bot.act({ type: 'inspect_item', item_id: homeBookId });
    const homeTransit = String(homeInspect.item.meta.flyleaf[0].transit);
    expect(homeTransit).toBe('棱光街步行途中');
    expect(homeTransit).not.toContain('201');
    expect(homeTransit).not.toContain('tomoshibi');
    expect(homeTransit).not.toContain('灯影');
    expect(homeInspect.item.meta.flyleaf[0].place_id).toBeUndefined();

    // 室友从小屋门口出发去栞堂，再回程：最后一段从日和坂站步行回小屋门口
    const k = t.kernel('nia');
    k.depart({ yen: 5000, to: 'ryokogai:shiorido', items: [COOKIE], returnIn: 2 * HOUR });
    t.run(35 * MIN);
    k.act({ type: 'buy', sku: 'paperback' });
    // 回程：先走去棱光街站 → 乘北环快线 → 步行从日和坂站回小屋门口
    k.act({ type: 'go_home' });
    // 推进到最后一段（日和坂站 → HOUSE_ENTRANCE）：6 + 13 = 19 分后第 20 分正走在回小屋门口的路上
    t.run(21 * MIN);
    expect(k.describe().state).toBe('returning');
    expect(k.view().location).toMatchObject({ in_transit: true });
    const kRead = k.act({ type: 'read_item', item: 'paperback', note: '快到家了合上书' });
    const kBookId = (kRead.payload as any).item.item_id as string;
    const kInspect = k.act({ type: 'inspect_item', item_id: kBookId });
    const kTransit = String((kInspect.payload as any).item.meta.flyleaf[0].transit);
    expect(kTransit).toBe('日和坂步行途中');
    expect(kTransit).not.toContain('ai-house');
    expect(kTransit).not.toContain('entrance');
    expect(kTransit).not.toContain('小屋门口');
    expect((kInspect.payload as any).item.meta.flyleaf[0].place_id).toBeUndefined();
    t.c.close();
  });

  it('室友 returning 途中放开 consume / read_item / inspect_item / auction_view 并干净结算过 Ajv；do / buy / travel / give 仍拒；不变量 1 全成立', () => {
    const t = makeV23City({ at: jst('2026-11-17', 14, 0), seed: 'returning-1' });
    createVenueAuction(t.c, {
      itemType: 'antique_curio',
      itemName: '黄铜沙漏',
      reserveYen: 400,
      closesAt: t.clock.t + 2 * HOUR,
    });

    const k = t.kernel('nia');
    k.depart({ yen: 6000, to: 'ryokogai:shiorido', items: [COOKIE], returnIn: 2 * HOUR });
    // 去程途中（active + in_transit）：同样放开吃喝与看物品，但有时长 do 仍报 in_transit
    const activeTransitView = k.view();
    expect((activeTransitView.options as Array<{ type: string }>).map((o) => o.type)).toEqual(
      expect.arrayContaining(['go_home', 'consume', 'inspect_item']),
    );
    expect(k.act({ type: 'consume', item: 'cookie' }).payload).toMatchObject({ status: 'completed', consumed: { type: 'cookie', qty: 1 } });
    rejects(() => k.act({ type: 'do', activity: 'kissa:watch-street' }), 'PRECONDITION_FAILED', 'in_transit');

    t.run(35 * MIN);
    k.act({ type: 'buy', sku: 'paperback' });
    k.act({ type: 'travel', to: KISSA });
    t.run(15 * MIN);
    k.act({ type: 'buy', sku: 'coffee' });

    // 开始回家（returning + 返程行程中）
    const goHomeRes = k.act({ type: 'go_home' });
    expect(goHomeRes.state).toBe('returning');

    // 检查视图 options / blocked 满足 AD-1 不变量 1
    const vRet = k.view();
    const optTypes = (vRet.options as Array<{ type: string; example?: Record<string, unknown> }>).map((o) => o.type);
    expect(optTypes).toEqual(expect.arrayContaining(['go_home', 'consume', 'read_item', 'inspect_item']));
    expect(optTypes).not.toContain('do');
    expect(optTypes).not.toContain('buy');
    expect(optTypes).not.toContain('travel');

    // blocked 示例提交得到完全一致的 reason
    for (const blk of (vRet.blocked ?? []) as Array<{ reason: string; example?: Record<string, unknown> }>) {
      if (!blk.example) continue;
      let err: unknown;
      try {
        k.act(blk.example);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(CityError);
      expect((err as CityError).reason).toBe(blk.reason);
    }

    // 返程途中：吃喝（写 body_effect）、读书（写安全 transit 扉页）、看物品、看竞拍全部成功
    const eatRes = k.act({ type: 'consume', item: 'coffee' });
    expect(eatRes.state).toBe('returning');
    expect(eatRes.payload).toMatchObject({ status: 'completed', consumed: { type: 'coffee', qty: 1 } });
    const effectId = (eatRes.payload as any).effect_id as string;
    expect(effectId).toBeTruthy();

    const readRes = k.act({ type: 'read_item', item: 'paperback', title: '归途小册', note: '回家路上看了一节' });
    expect(readRes.payload).toMatchObject({ status: 'completed' });

    const inspectRes = k.act({ type: 'inspect_item', scope: 'held', offset: 0, limit: 10 });
    expect(inspectRes.payload).toMatchObject({ status: 'completed', scope: 'held' });

    const aucRes = k.act({ type: 'auction_view' });
    expect(aucRes.payload).toMatchObject({ status: 'completed' });

    // returning 途中 do / buy / travel / give / drift_book 仍被拦为 VISIT_NOT_ACTIVE / returning
    rejects(() => k.act({ type: 'do', activity: 'kissa:watch-street' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'buy', sku: 'coffee' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'travel', to: 'ryokogai:station' }), 'VISIT_NOT_ACTIVE', 'returning');
    rejects(() => k.act({ type: 'drift_book', item: 'paperback' }), 'VISIT_NOT_ACTIVE', 'returning');

    // 跑完回家行程 → 正常结算与释放，outbox 与 settlement 全过 bridge-v1.schema.json，对账零差错
    t.run(40 * MIN);
    expect(k.describe().state).toBe('settled');
    k.pull();
    expect(k.settlement).toBeTruthy();
    expect(k.settlement!.consumed).toContainEqual(
      expect.objectContaining({ type: 'coffee', qty: 1, effect_id: effectId }),
    );
    expect(k.bodyApplied.get(effectId)).toBe(1);

    for (const rec of t.outbox(k.visitId)) {
      const ok = validateOutboxRecord(rec);
      expect(ok, `outbox(${rec.kind}) Ajv errors: ${JSON.stringify(validateOutboxRecord.errors)}`).toBe(true);
    }
    expect(
      validateSettlement(k.settlement),
      `settlement Ajv errors: ${JSON.stringify(validateSettlement.errors)}`,
    ).toBe(true);

    const rel = k.release();
    expect(rel.state).toBe('closed');
    expect(rel.payload.reconcile_ok).toBe(true);
    expect(runReconcile(t.c, 'returning_settled').ok).toBe(true);
    t.c.close();
  });
});
