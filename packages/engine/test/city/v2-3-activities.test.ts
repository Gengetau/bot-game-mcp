/**
 * 晴空都 V2.3 1/2（看板 #871 / AD-2 / §4.3）：持久活动专项与全路径测试。
 *
 * 覆盖：
 *  1. 开关门控与关开关逐字节不变（默认关；须与 capabilityRegistry 同时开启才生效；V2.0b 桥上一次性 do 不变）；
 *  2. 首批 12 条活动目录挂载与内容自检（时段/天气/季节/茶屋牌桌/居家窗景条件文案、c.rng 确定性、不发钱、yields 走 addPlain、零旧词）；
 *  3. do / stop_activity 规则：单人最多 1 个进行中、茶屋牌桌在座禁发起、忙碌期动作白名单 vs busy、
 *     全部离场路径（stop_activity / travel / go_home / leave_world / presence_expire / visit_return / return-request）统一走 departPlace 中断且无产出不退费；
 *  4. 同处同做时间重叠：双方结果各多一句 together.text 并记「遇到过」（室友 outbox 仅带 { name } 不泄露 resident_id，且不伪造 she_spoke/other_spoke）；
 *  5. 租约与专注态：活动续租到 ends_at、五处续租（cityCommand / enterCity / touchPresence / cityHeartbeat / claimCityControl）均 Math.max 不截短、
 *     没挂 world_wait 标「专注某事中（未必立刻回话）」、say 回执区分实时听众与专注留话且不扣叫醒令牌、单店离线活动 75% 容量上限；
 *  6. activity_finish 优先级 1 与 MUST_COMPLETE_JOBS（同毫秒先结算再离场/回程）、停机重启补跑按 ends_at 取时段文案、本人视图与文字视图持久提示（严守 4.5 KB / 1.5 KB 预算）；
 *  7. 室友：preflight 严查 ends_at <= effectiveVisitReturnSchedule.dueMs（leave_by_ms，不是 return_by_ms）、提前召回记 interrupted、
 *     activity_finish 进 bridge_outbox（绑 visit_id、过 bridge-v1.schema.json Ajv 校验、零隐私泄露）、全链路对账 ok=true。
 */
import { readFileSync } from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  ACTIVITIES,
  ACTIVITY_YIELD_ITEM_TYPES,
  BOARDGAME_CHAYA_ID,
  CITY_JOB_PRIORITY,
  CITY_SCHEMA_VERSION,
  HOME_PLACES,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  SHOPS,
  activitiesAtPlace,
  adminSetWeatherOverride,
  applyWeather,
  cityHeartbeat,
  claimCityControl,
  effectiveDocParams,
  effectiveVisitReturnSchedule,
  enterCity,
  findActivityDef,
  findCapability,
  heldItems,
  isFocusedActivityResident,
  leaveCity,
  ledgerImbalance,
  offlineActivityCapForPlace,
  place,
  purseOf,
  renderSelfText,
  renderWorldActDescription,
  resolveCityParams,
  runReconcile,
  runningActivity,
  selfView,
  touchPresence,
  utf8Bytes,
  validateCatalog,
  type WeatherReading,
} from '../../src/city/index.js';
import { loadConfig } from '../../src/config.js';
import { HOUR, KISSA, MIN, makeCity, rejects, type CityTest, type CityTestOpts } from './helpers.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const BRIDGE_SCHEMA = JSON.parse(
  readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(BRIDGE_SCHEMA);
const validateOutboxRecord = ajv.getSchema(`${BRIDGE_SCHEMA.$id}#/$defs/OutboxRecord`)!;
const validateOutboxActivityFinish = ajv.getSchema(`${BRIDGE_SCHEMA.$id}#/$defs/OutboxActivityFinish`)!;

const RENAME_R0 = JSON.parse(
  readFileSync(new URL('../../../../docs/city/rename-r0.json', import.meta.url), 'utf8'),
) as { forbidden_legacy_tokens_in_public_and_views: string[] };

const TMP_ROOT = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function makeActCity(opts: CityTestOpts = {}): CityTest {
  return makeCity({
    capabilityRegistry: { enabled: true },
    activities: { enabled: true },
    housing: { enabled: true },
    ...opts,
  });
}

function setAreaRain(t: CityTest, rain: boolean, at: number = t.clock.t): void {
  const readings: WeatherReading[] = (['hiyorizaka', 'ryokogai', 'kumominato'] as const).map((area) => ({
    area,
    observed_at_ms: at,
    code: rain ? 61 : 0,
    temp_c: rain ? 14 : 20,
    precip_mm: rain ? 2.5 : 0,
    hourly: [
      { at_ms: at, code: rain ? 61 : 0, temp_c: rain ? 14 : 20, precip_mm: rain ? 2.5 : 0 },
      { at_ms: at + 2 * HOUR, code: 0, temp_c: 20, precip_mm: 0 },
    ],
  }));
  applyWeather(t.c, readings, at);
}

// ───────────────────────── 1. 开关门控与关开关逐字节不变 ─────────────────────────

describe('晴空都 V2.3：开关门控与关开关逐字节不变', () => {
  it('city.activities.enabled 默认为 false，且必须与 capabilityRegistry 同开才生效', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(CITY_JOB_PRIORITY.activity_finish).toBe(1);
    expect(resolveCityParams({}).activitiesEnabled).toBe(false);
    expect(loadConfig(undefined, {}).city.activities.enabled).toBe(false);

    // 仅开 activities 不开 capabilityRegistry → 不生效（显式关闭 jobs/craft 避免受 env 开关干扰 stop_activity）
    const tOnlyAct = makeCity({
      capabilityRegistry: { enabled: false },
      activities: { enabled: true },
      housing: { enabled: false },
      jobs: { enabled: false },
      craft: { enabled: false },
    });
    expect(tOnlyAct.c.activitiesEnabled).toBe(true);
    expect(tOnlyAct.c.capabilityRegistryEnabled).toBe(false);
    expect(tOnlyAct.c.activitiesEffective).toBe(false);
    const b1 = tOnlyAct.bot('甲', { entry: 'ryokogai:station' });
    b1.go(KISSA);
    rejects(() => b1.act({ type: 'do', activity: 'kissa:watch-street' }), 'BAD_REQUEST', 'unknown_action');
    rejects(() => b1.act({ type: 'stop_activity' }), 'BAD_REQUEST', 'unknown_action');
    expect(renderWorldActDescription(effectiveDocParams(tOnlyAct.c))).not.toContain('stop_activity');
    tOnlyAct.c.close();

    // 双开 → 生效
    const tBoth = makeActCity();
    expect(tBoth.c.activitiesEffective).toBe(true);
    const descOn = renderWorldActDescription(effectiveDocParams(tBoth.c));
    expect(descOn).toContain('do（');
    expect(descOn).toContain('stop_activity（');
    tBoth.c.close();
  });

  it('关开关时外部视图与 V2.0b 桥上一次性 do 行为逐字节不变', () => {
    const tOff = makeCity({
      at: jst('2026-11-17', 16, 0), // 周二 16:00，日和汤营业
      capabilityRegistry: { enabled: true },
      activities: { enabled: false },
      housing: { enabled: false },
      jobs: { enabled: false },
    });
    const b = tOff.bot('观察者', { entry: 'ryokogai:station' });
    b.go(KISSA);
    const v = b.view();
    expect(v.activity).toBeUndefined();
    expect(v.activity_notice).toBeUndefined();
    expect(v.here.activities).toBeUndefined();
    expect(v.can).not.toContain('do');
    expect(v.can).not.toContain('stop_activity');
    rejects(() => b.act({ type: 'do', activity: 'kissa:watch-street' }), 'BAD_REQUEST', 'unknown_action');

    // V2.0b 室友桥上一次性 do（onsen）保持立即 completed、写 activity_done、不落 activities 表
    const k = tOff.kernel('nia');
    k.depart({ yen: 5000, to: 'hiyorizaka:sento', returnIn: 2 * HOUR });
    tOff.run(10 * MIN);
    const res = k.act({ type: 'do', activity: 'onsen' });
    expect(res.payload).toMatchObject({ status: 'completed', activity: 'onsen', paid_yen: 520 });
    expect(tOff.outbox(k.visitId).some((r) => r.kind === 'activity_done')).toBe(true);
    expect(tOff.outbox(k.visitId).some((r) => r.kind === 'activity_finish')).toBe(false);
    expect(tOff.c.db.scalar('SELECT COUNT(*) FROM activities')).toBe(0);
    expect(runReconcile(tOff.c, 'off_flag').ok).toBe(true);
    tOff.c.close();
  });
});

// ───────────────────────── 2. 首批 12 条活动目录与文案/条件/产出 ─────────────────────────

describe('晴空都 V2.3：首批 12 条活动目录、条件文案、c.rng 与小产出', () => {
  it('目录自检通过、挂齐 §4.3 全部 12 条活动与 42 间私有住处且零旧词', () => {
    expect(validateCatalog()).toEqual([]);
    // V2.3 首批 12 条 + Wave 1 云港飞艇栈桥 3 条 + Wave 1 花房与爵士黑胶行 1 条 + 日和坂第二批 4 条 + Wave 3 Stage B 4 条 + 活城 21 条
    expect(ACTIVITIES).toHaveLength(46);
    expect(ACTIVITY_YIELD_ITEM_TYPES).toEqual(['river_stone', 'pressed_flower', 'sea_glass', 'bookmark_leaf']);

    const expectedPlaces: Record<string, string[]> = {
      'hiyorizaka:fukogawa-riverbank': ['fukogawa:watch-river', 'fukogawa:stroll', 'fukogawa:ice-sculpture'],
      'ryokogai:kissa-tomoshibi': ['kissa:read', 'kissa:watch-street'],
      'ryokogai:minami-park': ['minami-park:bench'],
      'kumominato:southern-terrace': ['terrace:watch-ships'],
      'ryokogai:shiorido': ['shiorido:browse'],
      'hiyorizaka:ekimae-plaza': ['plaza:wait'],
      'ryokogai:boardgame-chaya': ['chaya:kifu'],
      'hiyorizaka:sento': ['hiyoriyu:soak'],
    };
    for (const [pid, ids] of Object.entries(expectedPlaces)) {
      const cap = findCapability(place(pid), 'activities');
      expect(cap?.ids).toEqual(ids);
      expect(activitiesAtPlace(place(pid)).map((a) => a.id)).toEqual(ids);
    }
    expect(HOME_PLACES).toHaveLength(42);
    for (const hp of HOME_PLACES) {
      expect(findCapability(hp, 'activities')?.ids).toEqual(['home:window', 'home:rest']);
    }

    // 全部活动名称与文案零旧地名残留
    const allText = ACTIVITIES.map((a) => `${a.id} ${a.name} ${a.results.map((r) => r.text).join(' ')} ${a.together?.text ?? ''}`).join('\n');
    const hits = RENAME_R0.forbidden_legacy_tokens_in_public_and_views.filter((tok) =>
      allText.toLowerCase().includes(tok.toLowerCase()),
    );
    expect(hits).toEqual([]);
  });

  it('各活动条件（下雨/海风/文库本/营业/时长区间/牌桌/泡汤 ¥520/居家窗景）与不发钱/小产出均准确生效', () => {
    // 1) 河岸下雨拦、晴天成、不发钱、多次按 c.rng 触发小产出
    const t = makeActCity({ at: jst('2026-11-17', 15, 0), seed: 'act-catalog-1' });
    const bot = t.bot('漫游者', { entry: 'ryokogai:station', stay: true });

    // 喫茶「灯」：没文库本不能读书，看街可以；买文库本后读书成功且不消耗文库本
    bot.go(KISSA);
    rejects(() => bot.act({ type: 'do', activity: 'kissa:read' }), 'PRECONDITION_FAILED', 'missing_required_item');
    const watchRec = bot.act({ type: 'do', activity: 'kissa:watch-street' });
    expect(watchRec).toMatchObject({ status: 'accepted', def_id: 'kissa:watch-street', minutes: 10, paid_yen: 0 });
    t.run(10 * MIN);
    expect(bot.events().some((e) => e.type === 'activity_finish' && e.data.def_id === 'kissa:watch-street')).toBe(true);

    // 去栞堂买文库本 + 站着翻书
    bot.go('ryokogai:shiorido');
    bot.act({ type: 'buy', sku: 'paperback' });
    const browseRec = bot.act({ type: 'do', activity: 'shiorido:browse' });
    expect(browseRec.minutes).toBe(10);
    t.run(10 * MIN);

    // 回到喫茶「灯」读书（20 分），文库本不被消耗、余额不增加（不发钱）
    bot.go(KISSA);
    const balBeforeRead = t.balance(purseOf(bot.id));
    const readRec = bot.act({ type: 'do', activity: 'kissa:read' });
    expect(readRec.minutes).toBe(20);
    t.run(20 * MIN);
    expect(t.balance(purseOf(bot.id))).toBe(balBeforeRead);
    expect(heldItems(t.c, bot.id).some((i) => i.type === 'paperback')).toBe(true);

    // 南棱光公园长椅：晴天与雨天结果文字不同
    bot.go('ryokogai:minami-park');
    setAreaRain(t, false);
    bot.act({ type: 'do', activity: 'minami-park:bench' });
    t.run(10 * MIN);
    const dryBenchText = bot.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    setAreaRain(t, true);
    bot.act({ type: 'do', activity: 'minami-park:bench' });
    t.run(10 * MIN);
    const rainBenchText = bot.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(rainBenchText).not.toBe(dryBenchText);
    expect(rainBenchText).toContain('雨');

    // 浮光川河岸：雨天拦（place_closed_rain），停雨后看河与沿河散步均正常完成且触发 yields
    setAreaRain(t, false);
    bot.go('hiyorizaka:fukogawa-riverbank');
    setAreaRain(t, true);
    rejects(() => bot.act({ type: 'do', activity: 'fukogawa:watch-river' }), 'PRECONDITION_FAILED', 'place_closed_rain');
    setAreaRain(t, false);
    // 连续做几次看河/沿河散步验证 c.rng 触发 river_stone 或 pressed_flower，且一分钱都不发
    const balBeforeRiver = t.balance(purseOf(bot.id));
    for (let i = 0; i < 8; i++) {
      bot.act({ type: 'do', activity: i % 2 === 0 ? 'fukogawa:watch-river' : 'fukogawa:stroll' });
      t.run((i % 2 === 0 ? 15 : 20) * MIN);
    }
    expect(t.balance(purseOf(bot.id))).toBe(balBeforeRiver);
    const foundSmallItems = heldItems(t.c, bot.id).filter(
      (i) => i.type === 'river_stone' || i.type === 'pressed_flower',
    );
    expect(foundSmallItems.length).toBeGreaterThan(0);

    // 站前广场等人：10–30 分自定义区间（越界拒绝，缺省 15 分）
    bot.go('hiyorizaka:ekimae-plaza');
    rejects(() => bot.act({ type: 'do', activity: 'plaza:wait', minutes: 5 }), 'BAD_REQUEST', 'bad_duration');
    rejects(() => bot.act({ type: 'do', activity: 'plaza:wait', minutes: 35 }), 'BAD_REQUEST', 'bad_duration');
    const wait25 = bot.act({ type: 'do', activity: 'plaza:wait', minutes: 25 });
    expect(wait25.minutes).toBe(25);
    expect(wait25.ends_at_ms - wait25.started_at_ms).toBe(25 * MIN);
    t.run(25 * MIN);

    // 钱汤「日和汤」泡汤：¥520 扣费进 sys:shops（走 ledger）
    const tSento = makeActCity({ at: jst('2026-11-17', 16, 0), seed: 'sento-soak' });
    const bSento = tSento.bot('汤客', { entry: 'ryokogai:station', stay: true });
    bSento.go('hiyorizaka:sento');
    const bal0 = tSento.balance(purseOf(bSento.id));
    const shops0 = tSento.balance(SHOPS);
    const soak = bSento.act({ type: 'do', activity: 'hiyoriyu:soak' });
    expect(soak).toMatchObject({ status: 'accepted', paid_yen: 520, minutes: 30, purse_yen: bal0 - 520 });
    expect(tSento.balance(SHOPS)).toBe(shops0 + 520);
    // 账本原因键为 activity:<activity_id>:fee
    const feeTx = tSento.c.db.get<any>('SELECT * FROM ledger_transactions WHERE cause_key = ?', `activity:${soak.activity_id}:fee`);
    expect(feeTx).toBeDefined();
    expect(feeTx.kind).toBe('activity_fee');
    tSento.run(30 * MIN);
    expect(runReconcile(tSento.c, 'sento_soak').ok).toBe(true);
    tSento.c.close();

    // 周四日和汤公休不能泡汤
    const tThu = makeActCity({ at: jst('2026-11-19', 16, 0) }); // 周四
    const bThu = tThu.bot('周四客', { entry: 'ryokogai:station', stay: true });
    tThu.c.commit(() => tThu.c.db.run("UPDATE residents SET place_id = 'hiyorizaka:sento' WHERE resident_id = ?", bThu.id));
    rejects(() => bThu.act({ type: 'do', activity: 'hiyoriyu:soak' }), 'PRECONDITION_FAILED', 'place_closed');
    tThu.c.close();

    // 云港南口露台看船：有海风（breezy / gusty）与无风文字不同
    const tPort = makeActCity({ at: jst('2026-11-17', 14, 0), params: { weatherSource: 'qingkong' }, seed: 'terrace-wind' });
    const bPort = tPort.bot('看船人', { entry: 'kumominato:station', stay: true });
    bPort.go('kumominato:southern-terrace');
    adminSetWeatherOverride(
      tPort.c,
      { request_id: 'wx-calm-1', area: 'kumominato', preset: 'clear', duration_minutes: 60, reason: 'test-calm' },
      'test-admin-key',
    );
    bPort.act({ type: 'do', activity: 'terrace:watch-ships' });
    tPort.run(15 * MIN);
    const calmShipText = bPort.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    adminSetWeatherOverride(
      tPort.c,
      { request_id: 'wx-breezy-1', area: 'kumominato', preset: 'breezy', duration_minutes: 60, reason: 'test-breezy' },
      'test-admin-key',
    );
    bPort.act({ type: 'do', activity: 'terrace:watch-ships' });
    tPort.run(15 * MIN);
    const breezyShipText = bPort.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(breezyShipText).not.toBe(calmShipText);
    expect(breezyShipText).toContain('海风');
    tPort.c.close();

    // 桌游茶屋摆棋谱 / 看棋：有无活跃牌桌结果文字不同
    const tChaya = makeActCity({ at: jst('2026-11-17', 14, 0), seed: 'chaya-kifu' });
    const bWatch = tChaya.bot('棋客甲', { entry: 'ryokogai:station', stay: true });
    const bPlayer = tChaya.bot('牌友乙', { entry: 'ryokogai:station', stay: true });
    bWatch.go(BOARDGAME_CHAYA_ID);
    bPlayer.go(BOARDGAME_CHAYA_ID);
    bWatch.act({ type: 'do', activity: 'chaya:kifu' });
    tChaya.run(15 * MIN);
    const soloKifuText = bWatch.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(soloKifuText).toContain('棋谱');
    bPlayer.act({ type: 'open_table', game: 'liars_dice' });
    bWatch.act({ type: 'do', activity: 'chaya:kifu' });
    tChaya.run(15 * MIN);
    const tableKifuText = bWatch.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(tableKifuText).not.toBe(soloKifuText);
    expect(tableKifuText).toContain('观战');
    tChaya.c.close();

    // 自己家看窗外与休息：文案融入自家 windowView
    const tHome = makeActCity({ at: jst('2026-11-17', 18, 0), seed: 'home-act' });
    const bHome = tHome.bot('住户甲', { entry: 'ryokogai:station', stay: true });
    bHome.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const gh = bHome.act({ type: 'go_home' });
    tHome.run(gh.trip.ends_at_ms - tHome.clock.t);
    const homeView = bHome.view();
    expect(homeView.here.activities.map((a: any) => a.id)).toEqual(['home:window', 'home:rest']);
    const expectedWindow = place('ryokogai:home:tomoshibi-201')!.homeSpec!.windowView;
    bHome.act({ type: 'do', activity: 'home:window' });
    tHome.run(10 * MIN);
    const winText = bHome.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(winText).toContain(expectedWindow);
    bHome.act({ type: 'do', activity: 'home:rest' });
    tHome.run(30 * MIN);
    const restText = bHome.events().filter((e) => e.type === 'activity_finish').at(-1)!.data.text as string;
    expect(restText).toContain(expectedWindow);
    expect(runReconcile(tHome.c, 'home_activities').ok).toBe(true);
    tHome.c.close();
    t.c.close();
  });
});

// ───────────────────────── 3. 单活动限制、牌桌拦截、忙碌动作白名单与 departPlace 中断 ─────────────────────────

describe('晴空都 V2.3：单活动上限、牌桌在座拦截、忙碌守卫与离场中断', () => {
  it('茶屋牌桌入座（forming / running）不能发起活动；活动期间仅放行 say/consume/read_item/inspect_item/离场/结束，其余返 busy', () => {
    const t = makeActCity({ at: jst('2026-11-17', 14, 0), seed: 'busy-matrix' });
    const a = t.bot('忙碌甲', { entry: 'ryokogai:station', stay: true });
    const b = t.bot('搭档乙', { entry: 'ryokogai:station', stay: true });

    // 茶屋牌桌 forming 与 running 均禁止发起活动
    a.go(BOARDGAME_CHAYA_ID);
    b.go(BOARDGAME_CHAYA_ID);
    const tbl = a.act({ type: 'open_table', game: 'liars_dice' });
    rejects(() => a.act({ type: 'do', activity: 'chaya:kifu' }), 'PRECONDITION_FAILED', 'already_seated');
    b.act({ type: 'join_table', table_id: tbl.table_id });
    a.act({ type: 'start_table', table_id: tbl.table_id });
    rejects(() => a.act({ type: 'do', activity: 'chaya:kifu' }), 'PRECONDITION_FAILED', 'already_seated');
    a.act({ type: 'leave_table' });

    // 在喫茶「灯」买咖啡、买文库本，再开始活动测试动作矩阵
    a.go('ryokogai:shiorido');
    a.act({ type: 'buy', sku: 'paperback' });
    a.go(KISSA);
    b.go(KISSA);
    a.act({ type: 'buy', sku: 'coffee' });

    const actRes = a.act({ type: 'do', activity: 'kissa:read' });
    expect(actRes.status).toBe('accepted');

    // 视图 options / blocked 与处理器保持 AD-1 不变量 1 一致
    const vBusy = a.view();
    expect(vBusy.activity).toMatchObject({ activity_id: actRes.activity_id, def_id: 'kissa:read', name: '读书' });
    const optTypes = (vBusy.options as any[]).map((o) => o.type);
    expect(optTypes).toContain('say');
    expect(optTypes).toContain('consume');
    expect(optTypes).toContain('read_item');
    expect(optTypes).toContain('inspect_item');
    expect(optTypes).toContain('travel');
    expect(optTypes).toContain('stop_activity');
    expect(optTypes).not.toContain('buy');
    expect(optTypes).not.toContain('give');
    expect(optTypes).not.toContain('do');
    expect((vBusy.blocked as any[]).some((bl) => bl.reason === 'busy' && bl.until_ms === actRes.ends_at_ms)).toBe(true);

    // 放行的动作全部成功
    expect(a.act({ type: 'say', text: '这本书很有意思。' }).status).toBe('completed');
    expect(a.act({ type: 'consume', item: 'coffee' }).status).toBe('completed');
    expect(a.act({ type: 'read_item', item: 'paperback', note: '窗边读完一节' }).status).toBe('completed');
    expect(a.act({ type: 'inspect_item', scope: 'held' }).status).toBe('completed');
    expect(a.act({ type: 'feedback', category: 'suggestion', text: '活动很舒服，希望多加几种。' })).toBeDefined();

    // 其余动作一律 PRECONDITION_FAILED / busy
    for (const blockedAct of [
      { type: 'do', activity: 'kissa:watch-street' },
      { type: 'buy', sku: 'coffee' },
      { type: 'give', to: b.id, item: 'paperback' },
      { type: 'update_profile', bio: '改个简介' },
    ]) {
      const err = rejects(() => a.act(blockedAct), 'PRECONDITION_FAILED', 'busy');
      expect(err.toJSON().ends_at_ms).toBe(actRes.ends_at_ms);
    }

    // stop_activity 主动结束：status = 'interrupted'，作业取消，无产出
    const stopRes = a.act({ type: 'stop_activity' });
    expect(stopRes).toMatchObject({ status: 'completed', activity_id: actRes.activity_id, interrupted: true, reason: 'stopped' });
    expect(runningActivity(t.c, a.id)).toBeUndefined();
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', actRes.activity_id)?.status).toBe('interrupted');
    expect(t.c.db.get<any>("SELECT status FROM scheduled_jobs WHERE dedupe_key = ?", `act:${actRes.activity_id}`)?.status).toBe('cancelled');
    expect(runReconcile(t.c, 'busy_matrix').ok).toBe(true);
    t.c.close();
  });

  it('所有离场路径（travel / go_home / leave_world / presence_expire）统一经 departPlace 中断活动，无产出且泡汤费不退', () => {
    const t = makeActCity({ at: jst('2026-11-17', 16, 0), seed: 'depart-interrupt' });
    const a = t.bot('离场甲', { entry: 'ryokogai:station', stay: true });
    a.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });

    // 1) travel 中断泡汤：¥520 不退，记 interrupted
    a.go('hiyorizaka:sento');
    const bal0 = t.balance(purseOf(a.id));
    const soak1 = a.act({ type: 'do', activity: 'hiyoriyu:soak' });
    expect(t.balance(purseOf(a.id))).toBe(bal0 - 520);
    a.act({ type: 'travel', to: 'hiyorizaka:ekimae-plaza' });
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', soak1.activity_id)?.status).toBe('interrupted');
    expect(t.balance(purseOf(a.id))).toBe(bal0 - 520); // 费用不退，仅同区步行 ¥0
    t.run(15 * MIN);

    // 2) go_home 中断等人活动
    const wait1 = a.act({ type: 'do', activity: 'plaza:wait' });
    const gh = a.act({ type: 'go_home' });
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', wait1.activity_id)?.status).toBe('interrupted');
    t.run(gh.trip.ends_at_ms - t.clock.t);

    // 3) leave_world 中断居家活动
    const rest1 = a.act({ type: 'do', activity: 'home:rest' });
    leaveCity(t.c, a.id);
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', rest1.activity_id)?.status).toBe('interrupted');
    expect(runningActivity(t.c, a.id)).toBeUndefined();

    // 4) presence_expire（强制模拟租约提前到期）也经 departPlace 中断活动
    const b = t.bot('过期乙', { entry: 'ryokogai:station', stay: false });
    b.go(KISSA);
    const w2 = b.act({ type: 'do', activity: 'kissa:watch-street' });
    // 人工将租约调早于 ends_at 以验证 presence_expire -> depart -> departPlace 兜底
    t.c.commit(() => {
      const early = t.clock.t + 2 * MIN;
      t.c.db.run('UPDATE residents SET present_until = ? WHERE resident_id = ?', early, b.id);
      t.c.reschedule('presence_expire', `pres:${b.id}`, early, { residentId: b.id });
    });
    t.run(3 * MIN);
    expect(t.c.mustResident(b.id).in_city).toBe(0);
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', w2.activity_id)?.status).toBe('interrupted');

    expect(runReconcile(t.c, 'depart_interrupt').ok).toBe(true);
    t.c.close();
  });
});

// ───────────────────────── 4. 同处同做时间重叠与「遇到过」 ─────────────────────────

describe('晴空都 V2.3：同处同做时间重叠双方多一句并记「遇到过」', () => {
  it('重叠时段双方均得 together.text 与 encounter；室友 outbox 仅带显示名且不篡改 she_spoke/other_spoke', () => {
    const t = makeActCity({ at: jst('2026-11-17', 10, 0), seed: 'overlap-enc' });
    const bot = t.bot('同行旅人', { entry: 'ryokogai:station', stay: true });
    bot.go('hiyorizaka:fukogawa-riverbank');

    const k = t.kernel('nia');
    k.depart({ yen: 5000, to: 'hiyorizaka:fukogawa-riverbank', returnIn: 2 * HOUR });
    t.run(15 * MIN); // 妮娅抵达河岸

    // 旅人 10:15..10:30 看河；妮娅 10:22..10:37 看河 → 重叠 8 分钟
    const botAct = bot.act({ type: 'do', activity: 'fukogawa:watch-river' });
    t.run(7 * MIN);
    const niaAct = k.act({ type: 'do', activity: 'fukogawa:watch-river' });
    expect(niaAct.payload.status).toBe('accepted');

    // 先到 10:30：旅人完成，拿到 together.text 与 encounter
    t.run(8 * MIN);
    const def = findActivityDef('fukogawa:watch-river')!;
    const botFinish = bot.events().find((e) => e.type === 'activity_finish' && e.data.activity_id === botAct.activity_id)!;
    expect(botFinish.data.text).toContain(def.together!.text);
    expect(botFinish.data.together_with).toEqual([{ name: '妮娅' }]);
    expect(bot.events().some((e) => e.type === 'encounter' && e.data.with.name === '妮娅' && e.data.via === 'activity')).toBe(true);

    // 再到 10:37：妮娅完成，同样拿到 together.text + outbox encounter + outbox activity_finish（均无 resident_id 泄露）
    t.run(7 * MIN);
    const outbox = t.outbox(k.visitId);
    const finishRec = outbox.find((r) => r.kind === 'activity_finish')!;
    expect(finishRec).toBeDefined();
    expect(finishRec.payload.text).toContain(def.together!.text);
    expect(finishRec.payload.together_with).toEqual([{ name: '同行旅人' }]);
    expect(JSON.stringify(finishRec.payload)).not.toContain(bot.id);
    expect(JSON.stringify(finishRec.payload)).not.toContain(bot.principalId);
    expect(validateOutboxRecord(finishRec)).toBe(true);
    expect(validateOutboxActivityFinish(finishRec)).toBe(true);

    const encRec = outbox.find((r) => r.kind === 'encounter')!;
    expect(encRec).toBeDefined();
    expect(encRec.payload.with).toEqual({ name: '同行旅人' });
    expect(JSON.stringify(encRec.payload)).not.toContain(bot.id);
    // 关键：visit_encounters 的 she_spoke / other_spoke 保持 0，避免绕过 V2.4 双向交谈写信门槛
    const veRow = t.c.db.get<any>(
      'SELECT she_spoke, other_spoke, emitted FROM visit_encounters WHERE visit_id = ? AND other_id = ?',
      k.visitId,
      bot.id,
    );
    expect(veRow).toEqual({ she_spoke: 0, other_spoke: 0, emitted: 1 });

    // 非重叠时段（10:40..10:55）单独做不再触发 together.text
    t.run(3 * MIN);
    const soloAct = bot.act({ type: 'do', activity: 'fukogawa:watch-river' });
    t.run(15 * MIN);
    const soloFinish = bot.events().find((e) => e.type === 'activity_finish' && e.data.activity_id === soloAct.activity_id)!;
    expect(soloFinish.data.text).not.toContain(def.together!.text);
    expect(soloFinish.data.together_with).toEqual([]);
    expect(runReconcile(t.c, 'overlap').ok).toBe(true);
    t.c.close();
  });
});

// ───────────────────────── 5. 租约延长、五处 Math.max、专注态、say 区分与 75% 容量上限 ─────────────────────────

describe('晴空都 V2.3：活动租约、五处续租 Math.max、专注态与 75% 容量上限', () => {
  it('30 分钟活动把 present_until 续到 ends_at，五处续租绝不截短，不轮询也能活到结束', () => {
    const t = makeActCity({ at: jst('2026-11-17', 15, 0), seed: 'lease-5-sites' });
    // 先乘车抵达日和汤，然后撤掉自动心跳（t.online.delete）模拟不轮询的离线 bot
    const a = t.bot('泡汤离线者', { entry: 'ryokogai:station', stay: true });
    a.go('hiyorizaka:sento');
    t.online.delete(a.id);
    const startAt = t.clock.t;
    const soak = a.act({ type: 'do', activity: 'hiyoriyu:soak' });
    const endsAt = startAt + 30 * MIN;
    expect(soak.ends_at_ms).toBe(endsAt);
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);

    // 推进 2 分钟后依次测试全部五处续租（默认 presenceLeaseMs = 10m，now + 10m = startAt + 12m < endsAt）
    t.run(2 * MIN);
    // 1) cityCommand（说一句话）
    a.act({ type: 'say', text: '水温刚刚好。' });
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);
    // 2) enterCity
    const pA = t.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', a.principalId);
    enterCity(t.c, pA);
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);
    // 3) touchPresence
    touchPresence(t.c, a.id);
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);
    // 4) cityHeartbeat
    const hb = cityHeartbeat(t.c, a.id);
    expect(hb.present_until_ms).toBe(endsAt);
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);
    // 5) claimCityControl
    claimCityControl(t.c, a.id, 'mcp.test.lease');
    expect(t.c.mustResident(a.id).present_until).toBe(endsAt);

    // 不再发任何调用，推进 25 分钟（远超默认 10 分钟租约），依然在场且活动正常进行
    t.run(25 * MIN);
    expect(t.c.mustResident(a.id).in_city).toBe(1);
    expect(runningActivity(t.c, a.id)?.activity_id).toBe(soak.activity_id);

    // 推进到第 30 分钟：activity_finish（优先级 1）先于 presence_expire（优先级 3）结算！
    t.run(3 * MIN);
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', soak.activity_id)?.status).toBe('completed');
    expect(t.c.mustResident(a.id).in_city).toBe(0); // 同毫秒结算完后按时离场
    expect(a.events().some((e) => e.type === 'activity_finish' && e.data.activity_id === soak.activity_id)).toBe(true);
    expect(runReconcile(t.c, 'lease_5_sites').ok).toBe(true);
    t.c.close();
  });

  it('专注态标记、say 回执区分实时听众与专注留话且不扣专注者叫醒令牌', () => {
    const t = makeActCity({ at: jst('2026-11-17', 14, 0), seed: 'focus-say', params: { wakeBurst: 3, wakePerHour: 3, chatPerMinute: 20 } });
    const focusedBot = t.bot('专注甲', { entry: 'ryokogai:station', stay: true });
    const liveBot = t.bot('在线乙', { entry: 'ryokogai:station', stay: true });
    const speaker = t.bot('搭话丙', { entry: 'ryokogai:station', stay: true });

    focusedBot.go(KISSA);
    liveBot.go(KISSA);
    speaker.go(KISSA);
    // 撤掉专注甲的自动心跳，且不挂 world_wait 监听
    t.online.delete(focusedBot.id);

    // 在线乙挂上实时监听（模拟 world_wait / SSE）
    const offLive = t.c.onResidentBump(liveBot.id, () => undefined);
    try {
      focusedBot.act({ type: 'do', activity: 'kissa:watch-street' });
      expect(isFocusedActivityResident(t.c, t.c.mustResident(focusedBot.id))).toBe(true);
      expect(isFocusedActivityResident(t.c, t.c.mustResident(liveBot.id))).toBe(false);

      // 搭话丙的现场 JSON 与文字视图均标明专注甲为专注态
      const spView = speaker.view();
      const focusedPerson = (spView.here.people as any[]).find((p) => p.id === focusedBot.id);
      const livePerson = (spView.here.people as any[]).find((p) => p.id === liveBot.id);
      expect(focusedPerson).toMatchObject({
        status: 'focused',
        activity_name: '看街',
        focus_label: '专注某事中（未必立刻回话）',
      });
      expect(livePerson.status).toBeUndefined();
      const spText = renderSelfText(spView, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
      expect(spText).toContain('专注甲（专注看街中，未必立刻回话）');

      // 搭话丙连续说 5 句（超过 wakeBurst = 3）：
      //  - 回执区分 realtime_heard_by=1 与 focused_left_for=1；
      //  - 在线乙消耗完 3 次叫醒额度并记 2 条 missed_wakes；
      //  - 专注甲不扣叫醒令牌、missed_wakes = 0，且 5 句话全部写入 chat_audience 供回来查看！
      for (let i = 1; i <= 5; i++) {
        const sayRes = speaker.act({ type: 'say', text: `第 ${i} 句问候` });
        expect(sayRes).toMatchObject({
          status: 'completed',
          heard_by: 2,
          realtime_heard_by: 1,
          focused_left_for: 1,
          focused_recipients: ['专注甲'],
        });
      }
      expect(liveBot.view().missed_wakes).toBe(2);
      expect(focusedBot.view().missed_wakes).toBeUndefined();
      // 专注甲的 wake 令牌桶丝毫未扣（仍为 0 条消耗记录）
      const focusedWakeRow = t.c.db.get<any>(
        "SELECT tokens FROM rate_buckets WHERE subject = ? AND bucket = 'wake'",
        focusedBot.id,
      );
      expect(focusedWakeRow).toBeUndefined();
      // 留话照常进 recent_chat
      expect((focusedBot.view().here.recent_chat as any[]).length).toBe(5);

      // 一旦专注甲挂上 world_wait / 实时监听，立刻切回实时在线（不再标专注态）
      const offFocused = t.c.onResidentBump(focusedBot.id, () => undefined);
      try {
        expect(isFocusedActivityResident(t.c, t.c.mustResident(focusedBot.id))).toBe(false);
        const sayLive = speaker.act({ type: 'say', text: '你回来啦' });
        expect(sayLive).toMatchObject({ heard_by: 2, realtime_heard_by: 2, focused_left_for: 0 });
      } finally {
        offFocused();
      }
    } finally {
      offLive();
    }
    t.c.close();
  });

  it('单店容量紧张时离线活动最多占 75%，为实时到访者保留空位', () => {
    // 喫茶「灯」容量 16 → 75% 上限 = 12
    expect(offlineActivityCapForPlace(place(KISSA)!)).toBe(12);
    const t = makeActCity({
      at: jst('2026-11-17', 14, 0),
      seed: 'cap-75',
      params: { maxPresentExternal: 30 },
    });
    const bots = Array.from({ length: 14 }, (_, idx) => {
      const b = t.bot(`咖啡客${idx + 1}`, { id: `88${String(idx + 1).padStart(2, '0')}`, entry: 'ryokogai:station', stay: false });
      t.c.commit(() => t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', KISSA, b.id));
      return b;
    });

    // 前 12 位离线居民（无 world_wait）均可开启活动
    for (let i = 0; i < 12; i++) {
      expect(bots[i]!.act({ type: 'do', activity: 'kissa:watch-street' }).status).toBe('accepted');
    }

    // 第 13 位离线居民发起活动被 75% 上限拦截（activity_capacity_full），视图 blocked 与执行一致
    const v13 = bots[12]!.view();
    expect((v13.blocked as any[]).some((bl) => bl.action === 'do' && bl.reason === 'activity_capacity_full')).toBe(true);
    rejects(() => bots[12]!.act({ type: 'do', activity: 'kissa:watch-street' }), 'PRECONDITION_FAILED', 'activity_capacity_full');

    // 但实时访客（挂着 world_wait）仍可进店并正常发起活动（预留了 25% = 4 个名额）
    const off13 = t.c.onResidentBump(bots[12]!.id, () => undefined);
    try {
      expect(bots[12]!.act({ type: 'do', activity: 'kissa:watch-street' }).status).toBe('accepted');
    } finally {
      off13();
    }
    const visitor = t.bot('实时访客', { id: '8899', entry: 'ryokogai:station', stay: true });
    expect(visitor.act({ type: 'travel', to: KISSA }).status).toBe('accepted');
    t.c.close();
  });
});

// ───────────────────────── 6. 停机补跑按 ends_at 取文案与本人视图持久提示 ─────────────────────────

describe('晴空都 V2.3：停机重启补跑按 ends_at 结算与本人视图持久提示', () => {
  it('下午 14:15 到期的活动在晚间 19:30 重启补跑时按 ends_at（午后）取文案，并在本人视图与文字视图保留持久提示', () => {
    const dir = makeTmpDir('v23-recovery-');
    const file = join(dir, 'city.db');
    const startMs = jst('2026-11-17', 14, 0);
    const endsMs = startMs + 15 * MIN; // 14:15 JST（afternoon）

    const t1 = makeActCity({ dbPath: file, at: startMs, seed: 'downtime-ends-at' });
    const bot = t1.bot('补跑者', { entry: 'ryokogai:station', stay: false });
    t1.c.commit(() =>
      t1.c.db.run("UPDATE residents SET place_id = 'hiyorizaka:fukogawa-riverbank' WHERE resident_id = ?", bot.id),
    );
    const act = bot.act({ type: 'do', activity: 'fukogawa:watch-river' });
    expect(act.ends_at_ms).toBe(endsMs);
    t1.c.close();

    // 模拟停机 5 小时，在 19:30（evening）重启恢复
    const restartMs = jst('2026-11-17', 19, 30);
    const t2 = makeActCity({ dbPath: file, at: restartMs, seed: 'downtime-ends-at-2' });
    const row = t2.c.db.get<any>('SELECT * FROM activities WHERE activity_id = ?', act.activity_id);
    expect(row.status).toBe('completed');
    expect(row.finished_at).toBe(endsMs);
    expect(row.notice_pending).toBe(1);
    const res = JSON.parse(row.result_json);
    // 应为 afternoon 文案（含「午后」），而不是 evening 文案（含「夕阳」）
    expect(res.text).toContain('午后');
    expect(res.text).not.toContain('夕阳');

    // 重新进城后，本人视图 JSON（<=4.5 KB）与文字视图（<=1.5 KB）持续显示活动完成提示
    const pBot = t2.c.db.get<any>('SELECT * FROM principals WHERE principal_id = ?', bot.principalId);
    enterCity(t2.c, pBot);
    const view1 = selfView(t2.c, t2.c.mustResident(bot.id));
    expect(utf8Bytes(view1)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(view1.activity_notice).toMatchObject({
      activity_id: act.activity_id,
      def_id: 'fukogawa:watch-river',
      name: '看河',
      finished_at_ms: endsMs,
    });
    // 再次只读查看依然持久存在
    const view2 = selfView(t2.c, t2.c.mustResident(bot.id));
    expect(view2.activity_notice).toEqual(view1.activity_notice);

    const textView = renderSelfText(view1, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(Buffer.byteLength(textView, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(textView).toContain('活动完成：看河');
    expect(runReconcile(t2.c, 'downtime_recovery').ok).toBe(true);
    t2.c.close();
  });
});

// ───────────────────────── 7. 室友 leave_by_ms 严查、提前召回与 bridge_outbox ─────────────────────────

describe('晴空都 V2.3：室友 leave_by_ms 护栏、提前召回中断与 bridge_outbox 结算', () => {
  it('preflight 严查 ends_at <= leave_by_ms（拒绝 leave_by_ms < ends_at <= return_by_ms），贴边到期先结算再回程，提前召回记 interrupted', () => {
    const t = makeActCity({ at: jst('2026-11-17', 15, 0), seed: 'house-leave-by' });
    const k = t.kernel('nia');
    // 去喫茶「灯」：去程与回程加缓冲共约 67m；returnIn=73m 时抵达后剩余 return_by≈42m、leave_by≈6m（< 10m 看街）
    const dep1 = k.depart({ yen: 5000, to: KISSA, returnIn: 73 * MIN });
    t.run((dep1.payload.trip as any).ends_at_ms - t.clock.t); // 抵达喫茶「灯」
    expect(t.c.mustResident(t.residentOf(k.actorId)).place_id).toBe(KISSA);
    const visit = t.c.db.get<any>('SELECT * FROM visits WHERE visit_id = ?', k.visitId);
    const sched = effectiveVisitReturnSchedule(t.c, visit, KISSA, t.clock.t);
    // 确认此时 return_by_ms - now > 25m，但 leave_by_ms - now < 10m（验证查的是 leave_by_ms 而非 return_by_ms！）
    expect(visit.return_by_ms - t.clock.t).toBeGreaterThan(25 * MIN);
    expect(sched.dueMs - t.clock.t).toBeLessThan(10 * MIN);

    // 10 分钟活动 ends_at > leave_by_ms 且 <= return_by_ms → 必须被 exceeds_leave_by 拒绝！
    const err = rejects(() => k.act({ type: 'do', activity: 'kissa:watch-street' }), 'PRECONDITION_FAILED', 'exceeds_leave_by');
    expect(err.toJSON().leave_by_ms).toBe(sched.dueMs);
    expect(err.toJSON().return_by_ms).toBe(visit.return_by_ms);

    // 回家结算完，再测一次「刚好 ends_at === leave_by_ms」的贴边完成 + 提前召回中断
    t.run(60 * MIN);
    k.pull();
    expect(k.release().payload).toBeDefined();

    // 第二趟：去钱汤「日和汤」，抵达后按实际 return_by 与 homeward 算出刚好 30m 到 leave_by 的时间点
    const dep2 = k.depart({ yen: 5000, to: 'hiyorizaka:sento', returnIn: 55 * MIN, visitId: 'v-nia-edge' });
    t.run((dep2.payload.trip as any).ends_at_ms - t.clock.t); // 抵达日和汤
    const v2 = t.c.db.get<any>('SELECT * FROM visits WHERE visit_id = ?', k.visitId);
    const sched2 = effectiveVisitReturnSchedule(t.c, v2, 'hiyorizaka:sento', t.clock.t);
    // 推进到距离 leave_by_ms 刚好 30 分钟
    const waitToEdge = sched2.dueMs - 30 * MIN - t.clock.t;
    expect(waitToEdge).toBeGreaterThanOrEqual(0);
    if (waitToEdge > 0) t.run(waitToEdge);
    expect(effectiveVisitReturnSchedule(t.c, v2, 'hiyorizaka:sento', t.clock.t).dueMs).toBe(t.clock.t + 30 * MIN);

    // 刚好 ends_at === leave_by_ms：允许发起，且到点同一毫秒 activity_finish（优先级 1）先于 visit_return（优先级 2）结算！
    const soakRes = k.act({ type: 'do', activity: 'hiyoriyu:soak' });
    expect(soakRes.payload).toMatchObject({ status: 'accepted', def_id: 'hiyoriyu:soak', paid_yen: 520 });
    t.run(30 * MIN);
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', String(soakRes.payload.activity_id))?.status).toBe('completed');
    const out2 = t.outbox(k.visitId);
    const afIdx = out2.findIndex((r) => r.kind === 'activity_finish');
    const retIdx = out2.findIndex((r) => r.kind === 'return_started');
    expect(afIdx).toBeGreaterThanOrEqual(0);
    expect(retIdx).toBeGreaterThan(afIdx);
    expect(validateOutboxRecord(out2[afIdx])).toBe(true);
    expect(validateOutboxActivityFinish(out2[afIdx])).toBe(true);
    t.run(20 * MIN);
    k.pull();
    k.release();

    // 第三趟：提前召回（returnRequest）中断进行中活动，记 interrupted 且不写 activity_finish outbox
    const dep3 = k.depart({ yen: 5000, to: 'hiyorizaka:sento', returnIn: 2 * HOUR, visitId: 'v-nia-recall' });
    t.run((dep3.payload.trip as any).ends_at_ms - t.clock.t);
    const soak3 = k.act({ type: 'do', activity: 'hiyoriyu:soak' });
    t.run(5 * MIN);
    k.returnRequest('主人提前叫她回家');
    expect(t.c.db.get<any>('SELECT status FROM activities WHERE activity_id = ?', String(soak3.payload.activity_id))?.status).toBe('interrupted');
    t.run(40 * MIN);
    expect(t.outbox(k.visitId).some((r) => r.kind === 'activity_finish')).toBe(false);
    k.pull();
    k.release();

    expect(ledgerImbalance(t.c)).toBe(0);
    expect(runReconcile(t.c, 'house_activities').ok).toBe(true);
    t.c.close();
  });
});
