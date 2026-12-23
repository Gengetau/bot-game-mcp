/**
 * 晴空都 V2.6 · 引擎 2/2（§4.7 城市日历）：
 *  1. Catalog validation, explicit opt-out and environment overrides.
 *  2. calendar_tick 确定性幂等展开与跨日续排；
 *  3. 首批 6 项完整验收：麦之灯每日 07:00 出炉（早开 + 限定货 + 早班名额加成）、每晚桌游之夜、
 *     每日两场竞拍（与 C6-A dailyAuctionsFor 同源）、周三晚喫茶「灯」爵士夜（含周三傍晚 upcoming 露出 + 限定饮品）、
 *     周六下午日和坂站前广场跳蚤市（临时寄售摊位 + 散市后可取回）、每月第一个周末栞堂古书市（含 1 号为周日边界 + 岗位扩容对账）；
 *  4. 公开「本周」与 /city 首页渲染、本人视图 upcoming <= 2 且 4.5KB/1.5KB 预算守恒、
 *     桥接 /pulse 带今明两天日历并通过 bridge-v1.schema.json Ajv 校验。
 */
import Ajv2020Module from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { localToUtc } from '../../src/core/time.js';
import {
  CALENDAR_CATALOG,
  CITY_SCHEMA_VERSION,
  PLACES,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  addPlain,
  cityPulseView,
  dailyAuctionsFor,
  effectiveJobMaxSlots,
  expandCalendarDay,
  expandCalendarDaySpecs,
  goodsForPlace,
  matchesCalendarRecurrence,
  place,
  placeOpen,
  publicCityView,
  queryCalendar,
  renderSelfText,
  resolveJobDef,
  runCalendarTick,
  runReconcile,
  selfView,
  utf8Bytes,
  validateCalendarCatalog,
  validateCatalog,
} from '../../src/city/index.js';
import { renderCityPage } from '../../src/city/http.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const bridgeSchema = JSON.parse(
  readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(bridgeSchema, 'bridge-v1');
const validatePulse = ajv.compile({ $ref: 'bridge-v1#/$defs/CityPulseResponse' });

const jst = (date: string, hour: number, minute = 0): number => localToUtc('Asia/Tokyo', date, hour, minute);

describe('V2.6 城市日历（§4.7）', () => {
  it('1. Schema v34、目录自检与显式关闭零露出', () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(() => validateCatalog()).not.toThrow();
    expect(() => validateCalendarCatalog(PLACES)).not.toThrow();
    expect(CALENDAR_CATALOG.length).toBeGreaterThanOrEqual(5);

    // 默认配置与 env 开关解析
    const defaultCfg = loadConfig(undefined, {});
    expect(defaultCfg.city.calendar.enabled).toBeUndefined();
    expect(loadConfig(undefined, { BOTGAME_CITY_CALENDAR: '0' }).city.calendar.enabled).toBe(false);
    expect(defaultCfg.city.appointments.enabled).toBe(false);
    const envCfg = loadConfig(undefined, {
      BOTGAME_CITY_CALENDAR: '1',
      BOTGAME_CITY_APPOINTMENTS: 'true',
    });
    expect(envCfg.city.calendar.enabled).toBe(true);
    expect(envCfg.city.appointments.enabled).toBe(true);

    // 开关关闭时：公开视图、首页 HTML、本人视图、pulse 均零露出，麦之灯 07:30 仍打烊
    const tOff = makeCity({
      at: jst('2026-12-16', 7, 30), // 周三 07:30 JST
      calendar: { enabled: false },
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      jobs: { enabled: true },
      consignment: { enabled: true },
    });
    expect(tOff.c.db.userVersion()).toBe(36);
    expect(tOff.c.calendarEnabled).toBe(false);
    expect(tOff.c.calendarEffective).toBe(false);
    expect(placeOpen(tOff.c, place('kumominato:muginohi')!, tOff.clock.t).open).toBe(false);
    expect(goodsForPlace(place('kumominato:muginohi')!, tOff.c.catalogTime(tOff.clock.t)).some((g) => g.sku === 'fresh_brioche')).toBe(false);

    const pubOff = publicCityView(tOff.c);
    expect('calendar_week' in pubOff).toBe(false);
    expect(renderCityPage(tOff.c)).not.toContain('<h2>本周</h2>');

    const bot = tOff.bot('关灯旅人', { id: 'cal_off_bot', entry: 'ryokogai:station', stay: true });
    const svOff = bot.view() as Record<string, unknown>;
    expect('upcoming' in svOff).toBe(false);
    expect('appointments' in svOff).toBe(false);

    const pulseOff = cityPulseView(tOff.c);
    expect('calendar' in pulseOff).toBe(false);
    expect(utf8Bytes(pulseOff)).toBeLessThanOrEqual(2048);
    expect(validatePulse(pulseOff)).toBe(true);

    tOff.c.close();
  });

  it('2. calendar_tick 确定性幂等展开与 monthly_nth_weekend 边界（含 1 号为周日）', () => {
    // 2026-11-01 是周日：第 1 个完整周末应是 2026-11-07（周六）与 2026-11-08（周日），而非 11-01
    const firstWeekendRule = { kind: 'monthly_nth_weekend' as const, nth: 1 };
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-11-01', 'Asia/Tokyo')).toBe(false);
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-11-07', 'Asia/Tokyo')).toBe(true);
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-11-08', 'Asia/Tokyo')).toBe(true);
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-11-14', 'Asia/Tokyo')).toBe(false);

    // 2026-12-01 是周二：第 1 个完整周末是 2026-12-05（周六）与 2026-12-06（周日）
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-12-05', 'Asia/Tokyo')).toBe(true);
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-12-06', 'Asia/Tokyo')).toBe(true);
    expect(matchesCalendarRecurrence(firstWeekendRule, '2026-12-12', 'Asia/Tokyo')).toBe(false);

    // 同日重复展开幂等：行数不变、instance_id 与跨库展开完全一致
    const t1 = makeCity({ at: jst('2026-12-16', 10, 0), calendar: { enabled: true }, seed: 'cal-det-a' });
    const t2 = makeCity({ at: jst('2026-12-16', 10, 0), calendar: { enabled: true }, seed: 'cal-det-b' });
    const countAfterBoot = t1.c.db.scalar('SELECT COUNT(*) FROM calendar_instances');
    expect(countAfterBoot).toBeGreaterThan(0);

    runCalendarTick(t1.c, t1.clock.t);
    expandCalendarDay(t1.c, '2026-12-16', t1.clock.t);
    expect(t1.c.db.scalar('SELECT COUNT(*) FROM calendar_instances')).toBe(countAfterBoot);

    const ids1 = t1.c.db
      .all<{ instance_id: string }>('SELECT instance_id FROM calendar_instances ORDER BY instance_id')
      .map((r) => r.instance_id);
    const ids2 = t2.c.db
      .all<{ instance_id: string }>('SELECT instance_id FROM calendar_instances ORDER BY instance_id')
      .map((r) => r.instance_id);
    expect(ids1).toEqual(ids2);

    // 推进一整天：calendar_tick 自动展开后天，对账全绿
    t1.run(24 * HOUR + 5 * MIN);
    expect(
      t1.c.db.scalar("SELECT COUNT(*) FROM calendar_instances WHERE business_date = '2026-12-18'"),
    ).toBeGreaterThan(0);
    expect(runReconcile(t1.c, 'calendar_tick_rollover').ok).toBe(true);

    t1.c.close();
    t2.c.close();
  });

  it('3. 每日 07:00 麦之灯出炉 + 每日两场竞拍（同源 C6-A）+ 每晚桌游之夜', () => {
    const t = makeCity({
      at: jst('2026-12-16', 7, 15), // 周三 07:15 JST
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      jobs: { enabled: true },
      calendar: { enabled: true },
    });

    // 每日两场竞拍与 dailyAuctionsFor 严格同源
    const specsToday = expandCalendarDaySpecs('2026-12-16', 'Asia/Tokyo');
    const expectedAuctions = dailyAuctionsFor('2026-12-16', { timezone: 'Asia/Tokyo' });
    const auctionSpecs = specsToday.filter((s) => s.defId.startsWith('chaya-auction-'));
    expect(auctionSpecs).toHaveLength(2);
    for (const auc of expectedAuctions) {
      const matched = auctionSpecs.find((s) => s.defId === `chaya-auction-${auc.slot}`);
      expect(matched).toBeDefined();
      expect(matched!.startsAt).toBe(auc.opens_at_ms);
      expect(matched!.endsAt).toBe(auc.closes_at_ms);
      expect(matched!.title).toContain(auc.item_name);
    }

    // 07:15 麦之灯经日历 openOverride 提前营业，可买现烤奶油面包，早班岗名额 = 2 + 1 = 3
    const muginohi = place('kumominato:muginohi')!;
    expect(placeOpen(t.c, muginohi, t.clock.t).open).toBe(true);
    expect(goodsForPlace(muginohi, t.c.catalogTime(t.clock.t)).some((g) => g.sku === 'fresh_brioche')).toBe(true);
    expect(effectiveJobMaxSlots(t.c, resolveJobDef('kumominato:muginohi-bake-shift')!, t.clock.t)).toBe(3);

    const earlyBot = t.bot('早起食客', { id: 'cal_early', entry: 'ryokogai:station', stay: true });
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET in_city = 1, place_id = 'kumominato:muginohi' WHERE resident_id = ?", earlyBot.id);
    });
    const buyRes = earlyBot.act({ type: 'buy', sku: 'fresh_brioche' });
    expect(buyRes.status).toBe('completed');
    const workRes = earlyBot.act({ type: 'work', job: 'kumominato:muginohi-bake-shift' });
    expect(workRes.status).toBe('accepted');
    earlyBot.act({ type: 'stop_activity' });

    // 推进到 09:30 JST：早出炉已结束，限定面包与早班岗位下架
    t.run(2 * HOUR + 15 * MIN);
    expect(goodsForPlace(muginohi, t.c.catalogTime(t.clock.t)).some((g) => g.sku === 'fresh_brioche')).toBe(false);
    rejects(() => earlyBot.act({ type: 'work', job: 'kumominato:muginohi-bake-shift' }), 'PRECONDITION_FAILED', 'job_not_available');

    // 推进到 20:30 JST：桌游茶屋桌游之夜开启（限定苹果茶 + 桌游之夜活动）
    t.run(11 * HOUR);
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET in_city = 1, place_id = 'ryokogai:boardgame-chaya' WHERE resident_id = ?", earlyBot.id);
    });
    expect(
      goodsForPlace(place('ryokogai:boardgame-chaya')!, t.c.catalogTime(t.clock.t)).some((g) => g.sku === 'spiced_apple_tea'),
    ).toBe(true);
    expect(earlyBot.act({ type: 'buy', sku: 'spiced_apple_tea' }).status).toBe('completed');
    expect(earlyBot.act({ type: 'do', activity: 'chaya:boardgame-night' }).status).toBe('accepted');
    earlyBot.act({ type: 'stop_activity' });

    expect(runReconcile(t.c, 'calendar_daily_events').ok).toBe(true);
    t.c.close();
  });

  it('4. 核心验收：周三傍晚本人视图 upcoming 有爵士夜 + 周三晚喫茶「灯」限定饮品与听爵士 + pulse/本周/预算全绿', () => {
    // 2026-12-16 周三 18:00 JST（傍晚）
    const t = makeCity({
      at: jst('2026-12-16', 18, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      calendar: { enabled: true },
    });

    const bot = t.bot('爵士听众', { id: 'cal_jazz', entry: 'ryokogai:station', stay: true });
    const sv = bot.view() as Record<string, any>;
    expect(Array.isArray(sv.upcoming)).toBe(true);
    expect(sv.upcoming.length).toBeGreaterThanOrEqual(1);
    expect(sv.upcoming.length).toBeLessThanOrEqual(2);
    expect(sv.upcoming.some((u: any) => u.def_id === 'kissa-jazz-night' && String(u.title).includes('爵士夜'))).toBe(true);
    expect(utf8Bytes(sv)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);

    const rendered = renderSelfText(sv as any);
    expect(rendered).toContain('爵士夜');
    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);

    // 公开视图「本周」与 /city 首页渲染均包含本周日程
    const pub = publicCityView(t.c) as Record<string, any>;
    expect(Array.isArray(pub.calendar_week)).toBe(true);
    expect(pub.calendar_week.some((e: any) => e.def_id === 'kissa-jazz-night')).toBe(true);
    const html = renderCityPage(t.c);
    expect(html).toContain('<h2>本周</h2>');
    expect(html).toContain('喫茶「灯」爵士夜');

    // pulse 带今明两天日历并通过 bridge-v1.schema.json 校验
    const pulse = cityPulseView(t.c);
    expect(pulse.calendar).toBeDefined();
    expect(pulse.calendar!.today.some((e) => e.def_id === 'kissa-jazz-night')).toBe(true);
    expect(pulse.calendar!.tomorrow.some((e) => e.def_id === 'kissa-jazz-night')).toBe(false);
    expect(pulse.calendar!.tomorrow.some((e) => e.def_id === 'muginohi-morning-bake')).toBe(true);
    expect(validatePulse(pulse)).toBe(true);

    // world_query(what="calendar") 返回 7 天与单日查询
    const qWeek = queryCalendar(t.c, { days: 7 }, t.clock.t) as Record<string, any>;
    expect(qWeek.total).toBeGreaterThanOrEqual(20);
    const qWed = queryCalendar(t.c, { date: '2026-12-16' }, t.clock.t) as Record<string, any>;
    expect(qWed.items.some((e: any) => e.def_id === 'kissa-jazz-night')).toBe(true);

    // 推进到 19:30 JST：前往喫茶「灯」可买两款爵士夜限定特调并参与听爵士活动
    t.run(90 * MIN);
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET in_city = 1, place_id = 'ryokogai:kissa-tomoshibi' WHERE resident_id = ?", bot.id);
    });
    const kissaPlace = place('ryokogai:kissa-tomoshibi')!;
    const kissaGoods = goodsForPlace(kissaPlace, t.c.catalogTime(t.clock.t));
    expect(kissaGoods.some((g) => g.sku === 'jazz_night_espresso_tonic')).toBe(true);
    expect(kissaGoods.some((g) => g.sku === 'amber_irish_coffee_na')).toBe(true);
    expect(bot.act({ type: 'buy', sku: 'jazz_night_espresso_tonic' }).status).toBe('completed');
    expect(bot.act({ type: 'buy', sku: 'amber_irish_coffee_na' }).status).toBe('completed');
    expect(bot.act({ type: 'do', activity: 'kissa:jazz-listen' }).status).toBe('accepted');
    bot.act({ type: 'stop_activity' });

    // 推进到周四 19:30 JST：限定饮品下架
    t.run(24 * HOUR);
    const thuGoods = goodsForPlace(kissaPlace, t.c.catalogTime(t.clock.t));
    expect(thuGoods.some((g) => g.sku === 'jazz_night_espresso_tonic')).toBe(false);
    expect(runReconcile(t.c, 'calendar_jazz').ok).toBe(true);
    t.c.close();
  });

  it('5. 周六下午跳蚤市（临时寄售摊位 + 散市取回）与每月首周末栞堂古书市（限定货 + 岗位扩容对账）', () => {
    // 2026-12-05 是 12 月第 1 个周六：同时覆盖古书市（10:00-20:00）与跳蚤市（13:00-17:00）
    const t = makeCity({
      at: jst('2026-12-05', 14, 0),
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      jobs: { enabled: true },
      consignment: { enabled: true },
      calendar: { enabled: true },
      params: { transferLock24hEnabled: false },
    });

    // (a) 日和坂站前广场跳蚤市：开放临时 10 格寄售摊位（5% 抽成），上架、购买与散市取回全链路畅通
    const seller = t.bot('跳蚤摊主', { id: 'flea_seller', entry: 'ryokogai:station', stay: true });
    const buyer = t.bot('跳蚤逛客', { id: 'flea_buyer', entry: 'ryokogai:station', stay: true });
    t.c.commit(() => {
      t.c.db.run(
        "UPDATE residents SET in_city = 1, place_id = 'hiyorizaka:ekimae-plaza' WHERE resident_id IN (?,?)",
        seller.id,
        buyer.id,
      );
      addPlain(t.c, seller.id, 'paperback', 2, null, 'acquired', 'test');
    });
    const c1 = seller.act({ type: 'consign', item: 'paperback', price_yen: 500 }) as any;
    expect(c1.status).toBe('completed');
    const c2 = seller.act({ type: 'consign', item: 'paperback', price_yen: 600 }) as any;
    expect(c2.status).toBe('completed');

    // 逛客当场通过 take_shelf 买走第 1 件
    const buyFlea = buyer.act({ type: 'take_shelf', item_id: String(c1.consignment.item_id) });
    expect(buyFlea.status).toBe('completed');

    // (b) 栞堂古书市：限定货品 + 古书整理岗位扩容（常驻 2 + 2 = 4），3 人同干对账零错误
    expect(effectiveJobMaxSlots(t.c, resolveJobDef('ryokogai:shiorido-shelve')!, t.clock.t)).toBe(4);
    const shioridoGoods = goodsForPlace(place('ryokogai:shiorido')!, t.c.catalogTime(t.clock.t));
    expect(shioridoGoods.some((g) => g.sku === 'vintage_pocket_anthology')).toBe(true);
    expect(shioridoGoods.some((g) => g.sku === 'ex_libris_bookmark_set')).toBe(true);

    const w1 = t.bot('古书工甲', { id: 'bf_w1', entry: 'ryokogai:station', stay: true });
    const w2 = t.bot('古书工乙', { id: 'bf_w2', entry: 'ryokogai:station', stay: true });
    const w3 = t.bot('古书工丙', { id: 'bf_w3', entry: 'ryokogai:station', stay: true });
    t.c.commit(() => {
      t.c.db.run(
        "UPDATE residents SET in_city = 1, place_id = 'ryokogai:shiorido' WHERE resident_id IN (?,?,?)",
        w1.id,
        w2.id,
        w3.id,
      );
    });
    expect(w1.act({ type: 'work', job: 'ryokogai:shiorido-shelve' }).status).toBe('accepted');
    expect(w2.act({ type: 'work', job: 'ryokogai:shiorido-shelve' }).status).toBe('accepted');
    expect(w3.act({ type: 'work', job: 'ryokogai:shiorido-shelve' }).status).toBe('accepted');
    expect(runReconcile(t.c, 'bookfair_job_bonus').ok).toBe(true);

    // 推进到 17:30 JST（跳蚤市结束）：不能在广场继续新上架，但原摊主仍可用 take_shelf 取回第 2 件
    t.run(3 * HOUR + 30 * MIN);
    t.c.commit(() => {
      addPlain(t.c, seller.id, 'paperback', 1, null, 'acquired', 'test');
    });
    rejects(() => seller.act({ type: 'consign', item: 'paperback', price_yen: 500 }), 'PRECONDITION_FAILED', 'not_at_consignment_shop');
    const takeBack = seller.act({ type: 'take_shelf', item_id: String(c2.consignment.item_id) });
    expect(takeBack.status).toBe('completed');

    expect(runReconcile(t.c, 'flea_and_bookfair_end').ok).toBe(true);
    t.c.close();
  });
});
