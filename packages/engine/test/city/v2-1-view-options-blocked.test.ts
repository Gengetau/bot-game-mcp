/**
 * 晴空都 V2.1（#757 / AD-1）：视图 options 与 blocked 双层 preflight、候选枚举、can 兼容、
 * 文字视图示例照抄能成与不变量测试。
 *
 * 覆盖：
 *  1. 开关 city.capabilityRegistry.enabled 关闭时 selfView 与 renderSelfText 逐字节不变（无 options 字段）；
 *  2. 开关开启时：
 *     - buy / travel / do / leave_trace / take_book / take_locker / 游戏桌 / 拍卖等候选枚举；
 *     - 双层检查：无参 action-level preflight → 逐候选带参 preflight，钱用 spendable()；
 *     - can === options.map(o => o.type) 向后兼容；
 *     - 四条专项场景：打烊买东西、钱不够（含室友回程预留）、下雨河岸关闭、过了末班车跨区（含夜间停运与室友终电保护）；
 *     - 文字视图「这里可以」照抄 options.example 能成，在面包店不会给出买咖啡，受阻段只列当前地点相关且最多 5 条；
 *     - 4.5 KB JSON 预算与 1.5 KB 文字视图预算（含 enforceSelfViewBudget 的 blocked → options.example → can 阶梯）；
 *  3. 全局不变量测试：对覆盖 test/city 各类典型场景的每一份视图，
 *     - options 里的每个 example 原样提交 perform（cityCommand / visitAct）均不静态失败（PRECONDITION_FAILED / BAD_REQUEST）；
 *     - blocked 里的每项 example 原样提交 perform 均得到同一个 reason；
 *     - 文字视图「这里可以」抽出的每条 JSON 示例原样提交 perform 也均成功。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import { localToUtc } from '../../src/core/time.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { createMcpServer } from '../../src/mcp/server.js';
import {
  BOARDGAME_CHAYA_ID,
  CityError,
  HOUSE_ENTRANCE,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  applyWeather,
  createVenueAuction,
  enforceSelfViewBudget,
  getActionDef,
  ledger,
  place,
  purseOf,
  renderSelfText,
  selfView,
  SHOPS,
  utf8Bytes,
  type WeatherReading,
} from '../../src/city/index.js';
import { COOKIE, HOUR, KISSA, MIN, T0, makeCity, type Bot, type CityTest, type FakeKernel } from './helpers.js';

const jst = (date: string, h: number, m: number): number => localToUtc('Asia/Tokyo', date, h, m);

interface ViewOptionItem {
  type: string;
  summary: string;
  example?: Record<string, unknown>;
}

interface ViewBlockedItem {
  action: string;
  target?: string;
  example?: Record<string, unknown>;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string | Record<string, unknown>;
}

interface ScenarioHandle {
  name: string;
  build: () => {
    t: CityTest;
    view: () => Record<string, unknown>;
    perform: (action: Record<string, unknown>) => unknown;
  };
}

function setRainWeather(t: CityTest, clearAfterHours = 2): number {
  const clearAt = t.clock.t + clearAfterHours * HOUR;
  const readings: WeatherReading[] = (['hiyorizaka', 'ryokogai', 'kumominato'] as const).map((area) => ({
    area,
    observed_at_ms: t.clock.t,
    code: 61,
    temp_c: 12,
    precip_mm: 2.0,
    hourly: [
      { at_ms: t.clock.t + HOUR, code: 61, temp_c: 12, precip_mm: 1.5 },
      { at_ms: clearAt, code: 1, temp_c: 14, precip_mm: 0 },
    ],
  }));
  t.c.commit(() => applyWeather(t.c, readings, t.clock.t));
  return clearAt;
}

function drainWalletTo(t: CityTest, residentId: string, targetYen: number): void {
  const cur = t.balance(purseOf(residentId));
  const diff = cur - targetYen;
  if (diff <= 0) return;
  t.c.commit(() => {
    ledger(t.c, `test:drain:${residentId}:${t.clock.t}:${diff}`, 'purchase', '测试扣减', [
      [purseOf(residentId), -diff],
      [SHOPS, diff],
    ]);
  });
}

/** 从文字视图「这里可以：」段落中提取所有内联 JSON 动作对象。 */
function extractCanSectionExamples(text: string): Record<string, unknown>[] {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === '这里可以：');
  if (start === -1) return [];
  const out: Record<string, unknown>[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) break;
    if (!line.startsWith('- ')) break;
    const idx = line.indexOf('{"type":');
    if (idx === -1) continue;
    const raw = line.slice(idx).trim();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    out.push(parsed);
  }
  return out;
}

describe('V2.1 #757：开关关闭时视图逐字节不变', () => {
  it('capabilityRegistry.enabled = false 时无 options 字段，视图与文字视图保持原样', () => {
    const tOff = makeCity({ at: T0, capabilityRegistry: { enabled: false } });
    const bOff = tOff.bot('关开关甲', { entry: 'kumominato:station' });
    bOff.go('kumominato:muginohi');
    const vOff = bOff.view();
    expect('options' in vOff).toBe(false);
    expect(Array.isArray(vOff.can)).toBe(true);
    expect(vOff.can).toContain('buy');
    const txtOff = renderSelfText(vOff);
    expect(txtOff).toContain('这里可以：');
    expect(Buffer.byteLength(txtOff, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);

    // 同一场景开关打开后多出 options，且 can === options.map(o => o.type)
    const tOn = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
    const bOn = tOn.bot('开开关甲', { entry: 'kumominato:station' });
    bOn.go('kumominato:muginohi');
    const vOn = bOn.view();
    expect(Array.isArray(vOn.options)).toBe(true);
    const opts = vOn.options as ViewOptionItem[];
    expect(vOn.can).toEqual(opts.map((o) => o.type));
    const buyOpt = opts.find((o) => o.type === 'buy');
    expect(buyOpt).toBeDefined();
    expect(buyOpt!.example).toMatchObject({ type: 'buy' });
    expect(buyOpt!.example!.sku).not.toBe('coffee'); // 面包店绝不给出买咖啡示例
  });

  it('开关关闭时打烊/雨天/深夜场景均保持既有 can 与 blocked 结构（不新增 options、blocked 不带 example/fix）', () => {
    // 打烊咖啡馆：开关关时 buy 仍在旧 can 中，blocked 无 example/fix
    const tClosed = makeCity({ at: jst('2026-11-17', 20, 50), capabilityRegistry: { enabled: false } });
    const bClosed = tClosed.bot('旧关店客', { entry: 'ryokogai:station' });
    bClosed.go(KISSA);
    tClosed.run(20 * MIN);
    const vClosed = bClosed.view();
    expect('options' in vClosed).toBe(false);
    expect(vClosed.can).toContain('buy');
    const blkClosed = (vClosed.blocked ?? []) as ViewBlockedItem[];
    expect(blkClosed.some((x) => x.reason === 'place_closed')).toBe(true);
    for (const x of blkClosed) {
      expect('example' in x).toBe(false);
      expect('fix' in x).toBe(false);
    }

    // 深夜车站：同样不输出 options，保留原有 transit_closed_night
    const tNight = makeCity({ at: jst('2026-11-17', 1, 30), capabilityRegistry: { enabled: false } });
    const bNight = tNight.bot('旧夜客', { entry: 'ryokogai:station' });
    const vNight = bNight.view();
    expect('options' in vNight).toBe(false);
    const blkNight = (vNight.blocked ?? []) as ViewBlockedItem[];
    expect(blkNight.some((x) => x.reason === 'transit_closed_night')).toBe(true);
    for (const x of blkNight) {
      expect('example' in x).toBe(false);
    }
  });
});

describe('V2.1 #757：双层 preflight 与四类典型阻断场景', () => {
  it('1) 打烊买东西：buy 不进 options/can，进 blocked 带 place_closed 与下次营业 until_ms，照提交得同一 reason', () => {
    const t = makeCity({ at: jst('2026-11-17', 20, 30), capabilityRegistry: { enabled: true } });
    const b = t.bot('打烊客', { entry: 'ryokogai:station' });
    b.go(KISSA);
    // 推进到 21:30 JST（喫茶「灯」21:00 打烊，次日 08:00 营业）
    t.run(60 * MIN);
    const v = b.view();
    const opts = (v.options ?? []) as ViewOptionItem[];
    const blocked = (v.blocked ?? []) as ViewBlockedItem[];

    expect(v.can).toEqual(opts.map((o) => o.type));
    expect(v.can).not.toContain('buy');
    expect(opts.some((o) => o.type === 'buy')).toBe(false);

    const buyBlocked = blocked.find((x) => x.action === 'buy' && x.reason === 'place_closed');
    expect(buyBlocked).toBeDefined();
    expect(buyBlocked!.target).toBe(KISSA);
    expect(buyBlocked!.until_ms).toBe(jst('2026-11-18', 8, 0));
    expect(buyBlocked!.say.length).toBeGreaterThan(0);
    expect(buyBlocked!.example).toMatchObject({ type: 'buy' });

    // 照提交得同一个 reason
    expect(() => b.act(buyBlocked!.example!)).toThrowError(CityError);
    try {
      b.act(buyBlocked!.example!);
    } catch (e) {
      expect((e as CityError).code).toBe('PRECONDITION_FAILED');
      expect((e as CityError).reason).toBe('place_closed');
    }
  });

  it('2) 钱不够：部分买得起时 options 取首个买得起的商品、买不起的进 blocked；全买不起时 buy 移出 options；室友按 spendable() 报 return_fare_reserved', () => {
    // 2a) 外来 bot 余额 ¥460：喫茶「灯」咖啡 ¥450 买得起，芝士蛋糕 ¥520 / 咖啡豆 ¥1200 买不起（显式关 craft 以固定基线货架最低价 ¥450）
    const t = makeCity({ at: T0, capabilityRegistry: { enabled: true }, craft: { enabled: false } });
    const b = t.bot('预算客', { entry: 'ryokogai:station' });
    b.go(KISSA);
    drainWalletTo(t, b.id, 460);

    const vPart = b.view();
    const optsPart = vPart.options as ViewOptionItem[];
    const blockedPart = (vPart.blocked ?? []) as ViewBlockedItem[];
    expect(vPart.can).toEqual(optsPart.map((o) => o.type));
    const buyOpt = optsPart.find((o) => o.type === 'buy');
    expect(buyOpt).toBeDefined();
    expect(buyOpt!.example).toEqual({ type: 'buy', sku: 'coffee' });
    const tooExpensive = blockedPart.find((x) => x.action === 'buy' && x.reason === 'insufficient_funds');
    expect(tooExpensive).toBeDefined();
    expect(tooExpensive!.example).toMatchObject({ type: 'buy' });
    // 照抄 options 示例能买成
    expect(b.act(buyOpt!.example!).status).toBe('completed');

    // 2b) 买完咖啡只剩 ¥10：所有商品买不起，buy 不再进 options/can
    const vBroke = b.view();
    expect(vBroke.can).not.toContain('buy');
    const brokeBlocked = ((vBroke.blocked ?? []) as ViewBlockedItem[]).filter(
      (x) => x.action === 'buy' && x.reason === 'insufficient_funds',
    );
    expect(brokeBlocked.length).toBeGreaterThan(0);

    // 2c) 室友在喫茶「灯」手上有 ¥600（回程车费预留 ¥200，可花 ¥400 < 咖啡 ¥450）→ return_fare_reserved
    const k = t.kernel('nia');
    k.depart({ yen: 800, to: KISSA }); // 去程电车扣 ¥200，到达时钱包剩 ¥600，回程预留 ¥200 → spendable ¥400
    t.run(35 * MIN);
    const kv = k.view();
    expect(kv.can).not.toContain('buy');
    const reserveBlocked = ((kv.blocked ?? []) as ViewBlockedItem[]).find(
      (x) => x.action === 'buy' && x.reason === 'return_fare_reserved',
    );
    expect(reserveBlocked).toBeDefined();
    expect(reserveBlocked!.example).toMatchObject({ type: 'buy' });
    try {
      k.act(reserveBlocked!.example!);
      throw new Error('should fail');
    } catch (e) {
      expect((e as CityError).reason).toBe('return_fare_reserved');
    }
  });

  it('3) 下雨河岸关闭：travel 进 options 但示例避开河岸，河岸进 blocked 带 place_closed_rain 与雨停 until_ms；室友在河岸遇雨时 do 也进 blocked', () => {
    const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
    const b = t.bot('看雨客', { entry: 'ryokogai:station' });
    b.go('hiyorizaka:station');
    const k = t.kernel('nia');
    k.depart({ yen: 3000, to: 'hiyorizaka:fukogawa-riverbank' });
    t.run(15 * MIN);

    const clearAt = setRainWeather(t, 2);

    // 站在日和坂站看河岸：travel 可去别的地点，河岸在 blocked 带 place_closed_rain 与 clearAt
    const vb = b.view();
    const travelOpt = (vb.options as ViewOptionItem[]).find((o) => o.type === 'travel');
    expect(travelOpt).toBeDefined();
    expect(travelOpt!.example!.to).not.toBe('hiyorizaka:fukogawa-riverbank');
    const rainBlk = ((vb.blocked ?? []) as ViewBlockedItem[]).find(
      (x) => x.action === 'travel' && x.target === 'hiyorizaka:fukogawa-riverbank' && x.reason === 'place_closed_rain',
    );
    expect(rainBlk).toBeDefined();
    expect(rainBlk!.until_ms).toBe(clearAt);
    expect(rainBlk!.example).toEqual({ type: 'travel', to: 'hiyorizaka:fukogawa-riverbank' });

    // 室友已在河岸里遇雨：do（散步/晒太阳）移出 options，进 blocked 带 place_closed_rain 与 clearAt
    const vk = k.view();
    expect(vk.can).not.toContain('do');
    const doRainBlk = ((vk.blocked ?? []) as ViewBlockedItem[]).find(
      (x) => x.action === 'do' && x.reason === 'place_closed_rain',
    );
    expect(doRainBlk).toBeDefined();
    expect(doRainBlk!.until_ms).toBe(clearAt);
  });

  it('4) 过了末班车跨区：夜间停运报 transit_closed_night + 首班 until_ms；室友临近终电跨区报 last_train_cutoff + 首班 until_ms', () => {
    // 4a) 01:30 JST 夜间停运
    const tNight = makeCity({ at: jst('2026-11-17', 1, 30), capabilityRegistry: { enabled: true } });
    const bNight = tNight.bot('夜归客', { entry: 'ryokogai:station' });
    const vNight = bNight.view();
    const travelOpt = (vNight.options as ViewOptionItem[]).find((o) => o.type === 'travel');
    expect(travelOpt).toBeDefined();
    // 示例必须是同片区且此刻营业的地点（不能是跨区车站或已打烊店铺）
    expect(place(String(travelOpt!.example!.to))!.area).toBe('ryokogai');
    const nightBlk = ((vNight.blocked ?? []) as ViewBlockedItem[]).find(
      (x) => x.action === 'travel' && x.reason === 'transit_closed_night',
    );
    expect(nightBlk).toBeDefined();
    expect(nightBlk!.until_ms).toBe(jst('2026-11-17', 5, 0));
    expect(nightBlk!.example).toMatchObject({ type: 'travel' });

    // 4b) 室友 00:08 JST 在日和坂站想跨区去棱光街站：到达时已赶不上 00:20 末班车回日和坂 → last_train_cutoff
    const tLate2 = makeCity({ at: jst('2026-11-16', 23, 50), capabilityRegistry: { enabled: true } });
    const kLate2 = tLate2.kernel('nia');
    kLate2.depart({ yen: 3000, to: 'hiyorizaka:station', returnIn: 3 * HOUR });
    tLate2.run(18 * MIN); // 00:08 JST 已站在日和坂站（00:08 出发坐车 10 分钟 00:18 到棱光街站，赶不上回日和坂末班车安全线）
    const vLate = kLate2.view();
    const cutoffBlk = ((vLate.blocked ?? []) as ViewBlockedItem[]).find(
      (x) => x.action === 'travel' && x.reason === 'last_train_cutoff',
    );
    expect(cutoffBlk).toBeDefined();
    expect(cutoffBlk!.until_ms).toBe(jst('2026-11-17', 5, 0));
    expect(cutoffBlk!.example).toMatchObject({ type: 'travel' });
  });
});

describe('V2.1 #757：文字视图（options 示例照抄能成 + blocked 最多 5 条）与 4.5 KB 预算阶梯', () => {
  it('在面包店文字视图「这里可以」用 options 示例（绝不给买咖啡），且受阻段最多 5 条', () => {
    const t = makeCity({ at: jst('2026-11-17', 10, 0), capabilityRegistry: { enabled: true } });
    const b = t.bot('面包客', { entry: 'kumominato:station' });
    b.go('kumominato:muginohi');
    const v = b.view();
    const text = renderSelfText(v);

    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(text).toContain('这里可以：');
    expect(text).not.toContain('"sku":"coffee"');
    const examples = extractCanSectionExamples(text);
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.some((e) => e.type === 'buy')).toBe(true);

    // 抽出的每条 JSON 示例照抄执行都能成功
    for (const ex of examples) {
      const tFresh = makeCity({ at: jst('2026-11-17', 10, 0), capabilityRegistry: { enabled: true } });
      const bFresh = tFresh.bot('面包客', { entry: 'kumominato:station' });
      bFresh.go('kumominato:muginohi');
      const res = bFresh.act(ex);
      expect(res.ok).toBe(true);
    }

    // 受阻项超过 5 条时文字视图最多展示 5 条
    const manyBlocked = Array.from({ length: 9 }, (_, i) => ({
      action: 'buy',
      target: `sku_${i}`,
      reason: 'insufficient_funds',
      say: `买第 ${i + 1} 件商品：钱不够`,
    }));
    const textBlocked = renderSelfText({ ...v, blocked: manyBlocked });
    const lines = textBlocked.split('\n');
    const blkStart = lines.findIndex((l) => l.trim() === '现在不行：');
    expect(blkStart).toBeGreaterThan(-1);
    const blkItems: string[] = [];
    for (let i = blkStart + 1; i < lines.length; i++) {
      if (!lines[i]!.startsWith('- ')) break;
      blkItems.push(lines[i]!);
    }
    expect(blkItems.length).toBeLessThanOrEqual(5);
    expect(blkItems.length).toBeGreaterThan(0);
  });

  it('enforceSelfViewBudget 压紧预算时依次压缩 blocked → 剥离 options[].example → 退回 can，严守 <= 4.5 KB', () => {
    const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
    const b = t.bot('预算测试', { entry: 'ryokogai:station' });
    const base = b.view();
    expect(utf8Bytes(base)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Array.isArray(base.options)).toBe(true);

    // 注入大块 new_events 迫使 enforceSelfViewBudget 触发裁剪
    const bloated: Record<string, unknown> = {
      ...base,
      options: (base.options as ViewOptionItem[]).map((o) => ({
        ...o,
        summary: `${o.summary}${'说明补充'.repeat(25)}`,
      })),
      blocked: Array.from({ length: 20 }, (_, i) => ({
        action: 'travel',
        target: `p_${i}`,
        reason: 'place_closed',
        say: `去第 ${i} 家店铺：现在不营业，请明天再来。`,
        fix: '请等营业时间后再出发。',
        example: { type: 'travel', to: `p_${i}` },
      })),
    };
    expect(utf8Bytes(bloated)).toBeGreaterThan(SELF_VIEW_MAX_BYTES);
    const compacted = enforceSelfViewBudget(bloated, SELF_VIEW_MAX_BYTES, 0);
    expect(utf8Bytes(compacted)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Array.isArray(compacted.can)).toBe(true);
  });

  it('紧预算（900 B 回退 / enforceSelfViewBudget 删 options / 剥离 example）下开启注册表绝不从货架、出口或书架重造未预检指令；关开关旧文本逐字节不变', () => {
    // 书店「栞堂」货架首项文库本 ¥800（买不起）、次项明信片 ¥150（买得起），且二手架有 ¥350 旧书（买不起）
    const setupShop = (enabled: boolean) => {
      const t = makeCity({ at: jst('2026-11-17', 12, 0), capabilityRegistry: { enabled } });
      const seller = t.bot('寄售客', { entry: 'ryokogai:station' });
      const b = t.bot('紧预算客', { entry: 'ryokogai:station' });
      seller.go('ryokogai:shiorido');
      seller.act({ type: 'buy', sku: 'paperback' });
      seller.act({ type: 'read_item', item: 'paperback', title: '旧书一册', note: '留给下一人' });
      seller.act({ type: 'drift_book', item: 'paperback' });
      b.go('ryokogai:shiorido');
      drainWalletTo(t, b.id, 200);
      return { t, b };
    };

    // 1) 宽预算（4.5 KB）：开启注册表时给出通过预检的 postcard（¥150），照抄必成功
    const wide = setupShop(true);
    const vWide = wide.b.view();
    expect(Array.isArray(vWide.options)).toBe(true);
    const wideText = renderSelfText(vWide, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(wideText).toContain('"sku":"postcard"');
    expect(wideText).not.toContain('"sku":"paperback"');
    for (const ex of extractCanSectionExamples(wideText)) {
      const fresh = setupShop(true);
      expect(fresh.b.act(ex).ok).toBe(true);
    }

    // 2) 压到 MCP 回退预算 900 B（selfView 与 enforceSelfViewBudget 均会删掉 options，但保留 can=['say','travel','buy',...]）
    const v900 = wide.b.view({ maxBytes: 900 });
    expect(utf8Bytes(v900)).toBeLessThanOrEqual(900);
    expect('options' in v900).toBe(false);
    expect(v900.can).toContain('buy');
    const txt900 = renderSelfText(v900, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txt900).toContain('这里可以：');
    expect(txt900).toContain('- 买（buy）');
    expect(txt900).not.toContain('"sku":"paperback"');
    expect(extractCanSectionExamples(txt900)).toEqual([]);

    // 3) 即使 877 B 级紧预算投影仍保留 here.goods（首项 ¥800 买不起）/ here.exits / here.books（¥350 买不起），
    //    在删掉 options 或仅剥离 options[].example 时，V2.1 也只列动作名，绝不重造未通过预检的 JSON 指令
    const enforced = enforceSelfViewBudget(structuredClone(vWide), 900, 0);
    expect('options' in enforced).toBe(false);
    const withShelfButNoOptions: Record<string, unknown> = {
      ...enforced,
      here: {
        ...(vWide.here as Record<string, unknown>),
      },
      can: ['say', 'travel', 'buy', 'take_book'],
    };
    const txtNoOptions = renderSelfText(withShelfButNoOptions, SELF_TEXT_MAX_BYTES, {
      capabilityRegistryEnabled: true,
    });
    expect(txtNoOptions).toContain('- 买（buy）');
    expect(txtNoOptions).toContain('- 去别处（travel）');
    expect(txtNoOptions).toContain('- 淘书（take_book）');
    expect(txtNoOptions).not.toContain('"sku":"paperback"');
    expect(txtNoOptions).not.toContain('"type":"buy"');
    expect(txtNoOptions).not.toContain('"type":"travel"');
    expect(txtNoOptions).not.toContain('"type":"take_book"');
    expect(extractCanSectionExamples(txtNoOptions)).toEqual([]);

    const strippedExamples: Record<string, unknown> = {
      ...vWide,
      options: (vWide.options as ViewOptionItem[]).map(({ type, summary }) => ({ type, summary })),
    };
    const txtNoEx = renderSelfText(strippedExamples, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txtNoEx).toContain('- 买（buy）');
    expect(txtNoEx).not.toContain('"sku":"paperback"');
    expect(extractCanSectionExamples(txtNoEx)).toEqual([]);

    // 4) 在路上视图被紧预算删掉 options 时，同样不造旧版 feedback 指令
    const tTransit = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
    const bTransit = tTransit.bot('在途紧预算', { entry: 'ryokogai:station' });
    bTransit.act({ type: 'travel', to: KISSA });
    const vTransitNoOpt = { ...bTransit.view() };
    delete vTransitNoOpt.options;
    const txtTransit = renderSelfText(vTransitNoOpt, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: true });
    expect(txtTransit).not.toContain('"type":"feedback"');

    // 5) 开关关闭时：默认调用与显式 capabilityRegistryEnabled: false 均保持旧版文字逐字节不变
    const off = setupShop(false);
    const vOff = off.b.view();
    expect('options' in vOff).toBe(false);
    const legacyDefault = renderSelfText(vOff);
    const legacyExplicit = renderSelfText(vOff, SELF_TEXT_MAX_BYTES, { capabilityRegistryEnabled: false });
    expect(legacyExplicit).toBe(legacyDefault);
    expect(legacyDefault).toContain('"sku":"paperback"'); // 确认旧路径原封不动
  });

  it('MCP world_view 等待回包（带 cursor 且大事件压紧预算）下文字视图绝不造失败示例，抽出指令原样 world_act 必成功', async () => {
    const AGENTS = [
      { key: 'key-reader', id: '8101', name: '买书客' },
      { key: 'key-chatter', id: '8102', name: '话痨邻座' },
    ];
    const READER: Identity = { id: '8101', name: '买书客' };
    const CHATTER: Identity = { id: '8102', name: '话痨邻座' };

    const t = makeCity({
      at: jst('2026-11-17', 12, 0),
      params: { chatPerMinute: 100, wakeBurst: 50, wakePerHour: 100 },
      capabilityRegistry: { enabled: true },
    });
    const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('mcp-tight-view') });
    const auth = new Authenticator({ mode: 'keys', adminKeys: [], agents: AGENTS }, manager);
    const deps = { manager, auth, version: 'test', city: { city: t.c } };
    const connect = async (who: Identity) => {
      const ctx: SessionContext = { identity: who, fixed: true, transport: 'memory' };
      const server = createMcpServer(deps, ctx);
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '1.0.0' });
      await server.connect(b);
      await client.connect(a);
      return client;
    };

    const reader = await connect(READER);
    const chatter = await connect(CHATTER);

    const enterReader = (await reader.callTool({
      name: 'enter_world',
      arguments: { world_id: 'city', entry: 'ryokogai:station', format: 'json' },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(enterReader.isError).not.toBe(true);
    const readerId = JSON.parse(enterReader.content[0]!.text).resident_id as string;

    await chatter.callTool({
      name: 'enter_world',
      arguments: { world_id: 'city', entry: 'ryokogai:station', format: 'json' },
    });

    // 两人去书店「栞堂」（货架首项 paperback ¥800，次项 postcard ¥150），把买书客余额压到 ¥200
    const go1 = (await reader.callTool({
      name: 'world_act',
      arguments: { action: { type: 'travel', to: 'ryokogai:shiorido' } },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(go1.isError).not.toBe(true);
    const go2 = (await chatter.callTool({
      name: 'world_act',
      arguments: { action: { type: 'travel', to: 'ryokogai:shiorido' } },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(go2.isError).not.toBe(true);
    t.run(5 * MIN);
    drainWalletTo(t, readerId, 200);

    // 0) 宽预算下（刷长聊天前）：world_view(format="text") 给出通过预检的 postcard（¥150），绝不给 paperback（¥800）
    const wideTextRes = (await reader.callTool({
      name: 'world_view',
      arguments: { format: 'text' },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(wideTextRes.isError).not.toBe(true);
    const wideText = wideTextRes.content[0]!.text;
    expect(wideText).toContain('"sku":"postcard"');
    expect(wideText).not.toContain('"sku":"paperback"');

    // 记录旧游标，再由同场邻座刷多条长聊天把 new_events 撑满，迫使 world_view(cursor) 进入紧预算裁剪/回退路径
    const beforeRes = (await reader.callTool({
      name: 'world_view',
      arguments: { format: 'json' },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    const oldCursor = JSON.parse(beforeRes.content[0]!.text).cursor as string;

    for (let i = 0; i < 8; i++) {
      const sayRes = (await chatter.callTool({
        name: 'world_act',
        arguments: {
          action: {
            type: 'say',
            text: `第${i + 1}条长书评：` + '书店木架上摆着很多旧文库本和手绘明信片，午后光线正好。'.repeat(9),
          },
        },
      })) as { isError?: boolean; content: { type: string; text: string }[] };
      expect(sayRes.isError, sayRes.content[0]?.text).not.toBe(true);
    }

    // 先确认带 cursor 的 JSON 等待回包确实因 new_events 压紧预算删掉了 options，同时保留 can=['say','travel','buy',...]
    const waitJsonRes = (await reader.callTool({
      name: 'world_view',
      arguments: { format: 'json', cursor: oldCursor, wait_seconds: 0 },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(waitJsonRes.isError).not.toBe(true);
    const waitJson = JSON.parse(waitJsonRes.content[0]!.text) as Record<string, unknown>;
    expect(Array.isArray(waitJson.new_events) && (waitJson.new_events as unknown[]).length > 0).toBe(true);
    expect('options' in waitJson).toBe(false);
    expect(waitJson.can).toContain('buy');

    // 1) format="text" 带 cursor 等待回包：绝不能出现买不起的 paperback 示例，只列动作名或经核验示例
    const waitTextRes = (await reader.callTool({
      name: 'world_view',
      arguments: { format: 'text', cursor: oldCursor, wait_seconds: 0 },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(waitTextRes.isError).not.toBe(true);
    const waitText = waitTextRes.content[0]!.text;
    expect(Buffer.byteLength(waitText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(waitText).toContain('这里可以：');
    expect(waitText).toContain('- 买（buy）');
    expect(waitText).not.toContain('"sku":"paperback"');
    const waitTextExamples = extractCanSectionExamples(waitText);

    // 2) format="both" 带 cursor 等待回包：JSON <= 4.5 KB、文字 <= 1.5 KB，文字块同样绝不出现 paperback
    const waitBothRes = (await reader.callTool({
      name: 'world_view',
      arguments: { format: 'both', cursor: oldCursor, wait_seconds: 0 },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    expect(waitBothRes.isError).not.toBe(true);
    expect(waitBothRes.content.length).toBe(2);
    expect(Buffer.byteLength(waitBothRes.content[0]!.text, 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    const bothText = waitBothRes.content[1]!.text;
    expect(Buffer.byteLength(bothText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(bothText).not.toContain('"sku":"paperback"');
    const bothTextExamples = extractCanSectionExamples(bothText);

    // 3) 把宽预算与等待回包抽出的每条 JSON 示例原样提交 world_act，确认绝不静态失败
    const allExamples = [...extractCanSectionExamples(wideText), ...waitTextExamples, ...bothTextExamples];
    expect(allExamples.some((ex) => ex.type === 'buy' && ex.sku === 'postcard')).toBe(true);
    // 非移动类先执行，移动类最后执行，避免在途挡住后续验证
    const ordered = [
      ...allExamples.filter((ex) => ex.type !== 'travel'),
      ...allExamples.filter((ex) => ex.type === 'travel').slice(0, 1),
    ];
    let topupSeq = 0;
    for (const ex of ordered) {
      const actRes = (await reader.callTool({
        name: 'world_act',
        arguments: { action: ex },
      })) as { isError?: boolean; content: { type: string; text: string }[] };
      expect(actRes.isError, `world_view 示例 ${JSON.stringify(ex)} 提交失败：${actRes.content[0]?.text}`).not.toBe(true);
      if (ex.type === 'buy') {
        topupSeq += 1;
        t.c.commit(() => {
          ledger(t.c, `test:topup:${readerId}:${topupSeq}`, 'purchase', '测试补回', [
            [SHOPS, -150],
            [purseOf(readerId), 150],
          ]);
        });
      }
    }
  });
});

describe('V2.1 #757：候选枚举覆盖全部指定动作（buy / travel / do / leave_trace / take_book / take_locker / 游戏桌 / 拍卖）', () => {
  it('指定动作均已声明 candidates 函数', () => {
    for (const actionType of [
      'buy',
      'travel',
      'do',
      'leave_trace',
      'take_book',
      'take_locker',
      'open_table',
      'join_table',
      'start_table',
      'game_act',
      'auction_bid',
    ]) {
      const def = getActionDef(actionType);
      expect(def, `缺少动作定义 ${actionType}`).toBeDefined();
      expect(typeof def!.candidates, `动作 ${actionType} 应声明 candidates`).toBe('function');
    }
  });
});

describe('V2.1 #757 不变量测试：全场景 options 示例原样提交均成功，blocked 每项照提交得同一 reason', () => {
  const scenarios: ScenarioHandle[] = [
    {
      name: '外来 bot 在棱光街站（含售货机、印章、储物柜、跨区出口）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const b = t.bot('站厅旅人', { entry: 'ryokogai:station' });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 在面包店「麦之灯」营业中（含留痕开启与同场旅人）',
      build: () => {
        const t = makeCity({ at: T0, params: { tracesEnabled: true }, capabilityRegistry: { enabled: true } });
        const a = t.bot('面包旅人', { entry: 'kumominato:station' });
        const peer = t.bot('同行旅人', { entry: 'kumominato:station' });
        a.go('kumominato:muginohi');
        peer.go('kumominato:muginohi');
        a.act({ type: 'buy', sku: 'melon_pan' });
        peer.act({ type: 'leave_trace', text: '刚出炉的菠萝包香气扑鼻' });
        return { t, view: () => a.view(), perform: (act) => a.act(act) };
      },
    },
    {
      name: '外来 bot 在喫茶「灯」打烊后（place_closed + until_ms）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 20, 30), capabilityRegistry: { enabled: true } });
        const b = t.bot('打烊旅人', { entry: 'ryokogai:station' });
        b.go(KISSA);
        t.run(60 * MIN);
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 余额 ¥460 在喫茶「灯」（部分买得起 + 部分 insufficient_funds）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const b = t.bot('省钱旅人', { entry: 'ryokogai:station' });
        b.go(KISSA);
        drainWalletTo(t, b.id, 460);
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 在日和坂站遇雨（河岸 place_closed_rain + until_ms）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const b = t.bot('雨天旅人', { entry: 'ryokogai:station' });
        b.go('hiyorizaka:station');
        setRainWeather(t, 2);
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 深夜 01:30 在棱光街站（跨区 transit_closed_night + 店铺打烊）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 1, 30), capabilityRegistry: { enabled: true } });
        const b = t.bot('深夜旅人', { entry: 'ryokogai:station' });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 正在乘车途中（in_transit）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const b = t.bot('在途旅人', { entry: 'ryokogai:station' });
        b.act({ type: 'travel', to: 'kumominato:station' });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 在栞堂书店（含未批注新书、已批注旧书、二手架可淘书）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const seller = t.bot('卖书人', { entry: 'ryokogai:station' });
        const b = t.bot('书店旅人', { entry: 'ryokogai:station' });
        seller.go('ryokogai:shiorido');
        b.go('ryokogai:shiorido');
        seller.act({ type: 'buy', sku: 'paperback' });
        seller.act({ type: 'read_item', item: 'paperback', title: '晴空随笔', note: '很安静的午后' });
        seller.act({ type: 'drift_book', item: 'paperback' });
        // b 买两本：一本未读（not_annotated），一本读过（可 drift_book）
        b.act({ type: 'buy', sku: 'paperback', qty: 2 });
        b.act({ type: 'read_item', item: 'paperback', title: '窗边小记', note: '留给下一人' });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 在车站储物柜（含现点咖啡不可存 + 笔记本可存 + 个人柜物 + 凭条代取 + 直接代取）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const sender = t.bot('寄件人', { entry: 'ryokogai:station' });
        const b = t.bot('取件旅人', { entry: 'ryokogai:station' });
        // b 先去喫茶买咖啡（不可存）、去站前便利店买伞（可存）再去车站
        b.go(KISSA);
        b.act({ type: 'buy', sku: 'coffee' });
        b.go('ryokogai:ekimae-conbini');
        b.act({ type: 'buy', sku: 'umbrella', qty: 2 });
        b.go('ryokogai:station');
        // b 个人储物柜存一把伞，身上还留一把伞 + 一杯咖啡
        b.act({ type: 'store_locker', item: 'umbrella' });
        // sender 在便利店买伞回车站留两格代取给 b：一格直接取，一格要凭条（voucher_required）
        sender.go('ryokogai:ekimae-conbini');
        sender.act({ type: 'buy', sku: 'umbrella', qty: 2 });
        sender.go('ryokogai:station');
        sender.act({ type: 'store_locker', item: 'umbrella', recipient_id: b.id });
        sender.act({ type: 'store_locker', item: 'umbrella', recipient_id: b.id, voucher: true });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '外来 bot 在喫茶「灯」留痕当日配额用尽（trace_quota_exceeded + 明日 00:00 until_ms）',
      build: () => {
        const t = makeCity({ at: T0, params: { tracesEnabled: true }, capabilityRegistry: { enabled: true } });
        const b = t.bot('留痕满客', { entry: 'ryokogai:station' });
        b.go(KISSA);
        b.act({ type: 'leave_trace', text: '第一条咖啡馆便签记录' });
        b.act({ type: 'leave_trace', text: '第二条咖啡馆便签记录' });
        return { t, view: () => b.view(), perform: (a) => b.act(a) };
      },
    },
    {
      name: '桌游茶屋：未入座 + 凑桌中牌桌 + 开放竞拍',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 15, 0), capabilityRegistry: { enabled: true } });
        const host = t.bot('桌主', { entry: 'ryokogai:station' });
        const guest = t.bot('访客', { entry: 'ryokogai:station' });
        host.go(BOARDGAME_CHAYA_ID);
        guest.go(BOARDGAME_CHAYA_ID);
        host.act({ type: 'open_table', game: 'liars_dice' });
        return { t, view: () => guest.view(), perform: (a) => guest.act(a) };
      },
    },
    {
      name: '桌游茶屋：单人已入座凑桌（open_table already_seated + start_table cannot_start_table + 竞拍已出价 already_bid）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 15, 0), capabilityRegistry: { enabled: true } });
        const host = t.bot('独坐客', { entry: 'ryokogai:station' });
        host.go(BOARDGAME_CHAYA_ID);
        host.act({ type: 'open_table', game: 'liars_dice' });
        const auc = createVenueAuction(t.c, {
          itemType: 'antique_curio',
          itemName: '黄铜沙漏',
          reserveYen: 400,
          closesAt: t.clock.t + 30 * MIN,
        });
        host.act({ type: 'auction_bid', auction_id: auc.auction_id, yen: 500 });
        return { t, view: () => host.view(), perform: (a) => host.act(a) };
      },
    },
    {
      name: '桌游茶屋：大话骰进行中（当前回合玩家 game_act 可直接出招）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 15, 0), capabilityRegistry: { enabled: true } });
        const p1 = t.bot('骰客甲', { entry: 'ryokogai:station' });
        const p2 = t.bot('骰客乙', { entry: 'ryokogai:station' });
        p1.go(BOARDGAME_CHAYA_ID);
        p2.go(BOARDGAME_CHAYA_ID);
        const opened = p1.act({ type: 'open_table', game: 'liars_dice' });
        p2.act({ type: 'join_table', table_id: opened.table_id });
        p1.act({ type: 'start_table', table_id: opened.table_id });
        // 挑当前轮到行动的那位玩家
        const v1 = p1.view();
        const actor: Bot = v1.venue_table?.todo ? p1 : p2;
        return { t, view: () => actor.view(), perform: (a) => actor.act(a) };
      },
    },
    {
      name: '桌游茶屋：彩牌接龙进行中（当前回合玩家 game_act 可直接出招）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 15, 0), capabilityRegistry: { enabled: true } });
        const p1 = t.bot('牌客甲', { entry: 'ryokogai:station' });
        const p2 = t.bot('牌客乙', { entry: 'ryokogai:station' });
        p1.go(BOARDGAME_CHAYA_ID);
        p2.go(BOARDGAME_CHAYA_ID);
        const opened = p1.act({ type: 'open_table', game: 'color_chain' });
        p2.act({ type: 'join_table', table_id: opened.table_id });
        p1.act({ type: 'start_table', table_id: opened.table_id });
        const v1 = p1.view();
        const actor: Bot = v1.venue_table?.todo ? p1 : p2;
        return { t, view: () => actor.view(), perform: (a) => actor.act(a) };
      },
    },
    {
      name: '桥上室友在日和汤（do 泡澡通过 + 可回家）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-17', 18, 0), capabilityRegistry: { enabled: true } });
        const k = t.kernel('nia');
        k.depart({ yen: 2000, items: [COOKIE], to: 'hiyorizaka:sento' });
        t.run(5 * MIN);
        return { t, view: () => k.view(), perform: (a) => k.act(a) };
      },
    },
    {
      name: '桥上室友在喫茶「灯」只剩回程预留（buy return_fare_reserved）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const k = t.kernel('nia');
        k.depart({ yen: 800, to: KISSA });
        t.run(35 * MIN);
        return { t, view: () => k.view(), perform: (a) => k.act(a) };
      },
    },
    {
      name: '桥上室友在日和坂站临近终电（跨区 last_train_cutoff）',
      build: () => {
        const t = makeCity({ at: jst('2026-11-16', 23, 50), capabilityRegistry: { enabled: true } });
        const k: FakeKernel = t.kernel('nia');
        k.depart({ yen: 3000, to: 'hiyorizaka:station', returnIn: 3 * HOUR });
        t.run(18 * MIN);
        return { t, view: () => k.view(), perform: (a) => k.act(a) };
      },
    },
    {
      name: '桥上室友停在门口（计划被挡，仅 say/travel/go_home）',
      build: () => {
        const t = makeCity({ at: T0, capabilityRegistry: { enabled: true } });
        const k = t.kernel('nia');
        k.depart({ yen: 300, to: KISSA });
        return { t, view: () => k.view(), perform: (a) => k.act(a) };
      },
    },
  ];

  for (const sc of scenarios) {
    it(`不变量：${sc.name}`, () => {
      const first = sc.build();
      const v = first.view();
      expect(utf8Bytes(v)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(Array.isArray(v.options)).toBe(true);
      const opts = v.options as ViewOptionItem[];
      const blocked = (v.blocked ?? []) as ViewBlockedItem[];

      // 1. can 与 options.map(o => o.type) 完全一致
      expect(v.can).toEqual(opts.map((o) => o.type));

      // 2. 每个 option 都有非空 summary 与合法 example，且原样提交 perform 不静态失败
      for (const opt of opts) {
        expect(opt.summary.trim().length).toBeGreaterThan(0);
        expect(opt.example, `${sc.name} 的 ${opt.type} 缺少 example`).toBeDefined();
        const fresh = sc.build();
        try {
          fresh.perform(opt.example!);
        } catch (e) {
          throw new Error(
            `不变量破坏 [${sc.name}] options[${opt.type}] example=${JSON.stringify(opt.example)} 提交失败：${
              e instanceof CityError ? `${e.code}/${e.reason}: ${e.message}` : String(e)
            }`,
          );
        }
      }

      // 3. 每个带 example 的 blocked 原样提交 perform 均得到同一个 reason
      for (const blk of blocked) {
        expect(blk.reason.length).toBeGreaterThan(0);
        expect(blk.say.length).toBeGreaterThan(0);
        expect(blk.example, `${sc.name} 的 blocked[${blk.action}/${blk.reason}] 缺少 example`).toBeDefined();
        const fresh = sc.build();
        let caught: CityError | null = null;
        try {
          fresh.perform(blk.example!);
        } catch (e) {
          if (e instanceof CityError) caught = e;
          else throw e;
        }
        expect(
          caught,
          `不变量破坏 [${sc.name}] blocked[${blk.action}/${blk.reason}] example=${JSON.stringify(blk.example)} 竟成功执行`,
        ).not.toBeNull();
        expect(
          caught!.reason,
          `不变量破坏 [${sc.name}] blocked[${blk.action}] 预期 reason=${blk.reason}，实际 ${caught!.code}/${caught!.reason}: ${caught!.message}`,
        ).toBe(blk.reason);
      }

      // 4. 文字视图严守 <= 1536 B，且「这里可以」抽出的每个 JSON 示例原样提交均成功
      const text = renderSelfText(v);
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
      for (const ex of extractCanSectionExamples(text)) {
        const fresh = sc.build();
        try {
          fresh.perform(ex);
        } catch (e) {
          throw new Error(
            `文字视图示例失败 [${sc.name}] example=${JSON.stringify(ex)}：${
              e instanceof CityError ? `${e.code}/${e.reason}: ${e.message}` : String(e)
            }`,
          );
        }
      }

      // 5. 额外检查：绝不泄露 HOUSE_ENTRANCE 给外来居民
      if ((v.me as { origin?: string } | undefined)?.origin === 'external') {
        expect(JSON.stringify(v)).not.toContain(HOUSE_ENTRANCE);
      }
    });
  }

  it('隐私红线：未获授权居民被置入预约包间时，options/blocked/文字视图绝不泄露包间内其他人的编号或名字', () => {
    const t = makeCity({ at: jst('2026-11-17', 12, 0), capabilityRegistry: { enabled: true } });
    const ownerLike = t.bot('包间主客', { entry: 'ryokogai:station' });
    const intruder = t.bot('未授权访客', { entry: 'ryokogai:station' });
    intruder.go(KISSA);
    intruder.act({ type: 'buy', sku: 'coffee' });
    const roomId = 'ryokogai:seiryo:room-1';
    expect(place(roomId)?.privateRoomOf).toBe('ryokogai:seiryo');
    // 直接将两人写入未授权隐藏包间，核对 give.candidates 与视图严格遵循 canViewOwnerInRoom 门禁
    t.c.commit(() => {
      t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id IN (?, ?)', roomId, ownerLike.id, intruder.id);
    });
    const v = intruder.view();
    const raw = JSON.stringify(v);
    expect(raw).not.toContain(ownerLike.id);
    expect(raw).not.toContain('包间主客');
    expect((v.can as string[])).not.toContain('give');
    const text = renderSelfText(v);
    expect(text).not.toContain(ownerLike.id);
    expect(text).not.toContain('包间主客');
  });
});
