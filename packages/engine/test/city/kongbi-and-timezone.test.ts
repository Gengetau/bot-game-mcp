/**
 * #1104 晴空都货币改名（「虚拟日元」→「空币」）与东八区友好时区展示/接口偏移回归测试。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { formatIsoWithOffset, formatUtcOffset, localToUtc } from '../../src/core/time.js';
import { renderConnectJson, renderConnectText } from '../../src/city/connect.js';
import { feedbackSubmitterOf, listFeedback, recordFeedback, showFeedback } from '../../src/city/feedback.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  cityGuideSections,
  computeCurrencyDayPanel,
  formatKongbi,
  formatSignedKongbi,
  listOwnerVenues,
  ownerNowView,
  ownerStatusCardView,
  portalStatusView,
  renderAgentKitCityPromptTemplate,
  renderCityBotsDoc,
  renderSelfText,
  resolveCityParams,
  selfView,
  type CityService,
} from '../../src/city/index.js';
import { KISSA, makeCity, type CityTest } from './helpers.js';

const HOUR = 3_600_000;

const CITY_WEB_DIR = fileURLToPath(new URL('../../city', import.meta.url));
const CITY_BOTS_DOC_PATH = fileURLToPath(new URL('../../../../docs/CITY-BOTS.md', import.meta.url));
const AGENT_KIT_PROMPT_PATH = fileURLToPath(new URL('../../../agent-kit/prompts/city-resident-zh.md', import.meta.url));

const servers: Server[] = [];
const extraCities: CityService[] = [];
const closers: Array<() => void> = [];

afterEach(async () => {
  while (closers.length) closers.pop()!();
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (extraCities.length) extraCities.pop()!.close();
});

async function serveCity(c: CityService, opts: Partial<CityHttpOptions> = {}): Promise<string> {
  const app = express();
  const close = mountCity(app, c, () => undefined, {
    bridgeKey: 'bridge-key-1104-test-0123456789',
    adminKeys: ['admin-key-1104-test-0123456789'],
    ...opts,
  });
  closers.push(close);
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('#1104 货币格式化与时区偏移基础工具', () => {
  it('formatKongbi / formatSignedKongbi 按千分位 + 空格 + 空币格式输出', () => {
    expect(formatKongbi(200_000)).toBe('200,000 空币');
    expect(formatKongbi(300)).toBe('300 空币');
    expect(formatKongbi(0)).toBe('0 空币');
    expect(formatSignedKongbi(450)).toBe('+450 空币');
    expect(formatSignedKongbi(-1_600)).toBe('-1,600 空币');
  });

  it('formatIsoWithOffset / formatUtcOffset 生成带显式时区偏移的 ISO 8601 字符串', () => {
    const at = Date.UTC(2026, 11, 16, 5, 0, 0); // 2026-12-16 14:00:00+09:00
    expect(formatUtcOffset('Asia/Tokyo', at)).toBe('+09:00');
    expect(formatIsoWithOffset('Asia/Tokyo', at)).toBe('2026-12-16T14:00:00+09:00');

    const crossDay = Date.UTC(2026, 11, 16, 15, 30, 5); // 2026-12-17 00:30:05+09:00
    expect(formatIsoWithOffset('Asia/Tokyo', crossDay)).toBe('2026-12-17T00:30:05+09:00');
    expect(formatIsoWithOffset('UTC', at)).toBe('2026-12-16T05:00:00+00:00');
    expect(formatIsoWithOffset('America/New_York', at)).toBe('2026-12-16T00:00:00-05:00');
  });
});

describe('#1104 接口带时区偏移与向后兼容', () => {
  it('public / config / portal / selfView / ownerNow / ownerStatusCard / feedback / ownerVenues 返回 ISO 8601 +09:00 且保留原有字段', async () => {
    const at = localToUtc('Asia/Tokyo', '2026-12-16', 14, 0);
    const t: CityTest = makeCity({
      at,
      calendar: { enabled: true },
      activities: { enabled: true },
      capabilityRegistry: { enabled: true },
      ownerDates: { enabled: true },
      ownerPage: { enabled: true, statusCard: true },
    });
    const bot = t.bot('时区旅人', { entry: 'ryokogai:station' });
    t.c.commit(() => {
      t.c.db.run(
        'INSERT INTO city_events(event_id, def_id, area, place_id, business_date, title, body, starts_at, ends_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        'ev_tz_1104',
        'riverbank_evening',
        'hiyorizaka',
        'hiyorizaka:fukogawa-riverbank',
        '2026-12-16',
        '晴空午后市集',
        '测试城市事件',
        at,
        at + 2 * HOUR,
        at,
      );
    });
    const r = t.c.mustResident(bot.id);
    const fb = t.c.commit(() =>
      recordFeedback(
        t.c,
        feedbackSubmitterOf(t.c, r),
        { category: 'suggestion', text: '测试反馈时间格式带时区偏移' },
        'mcp_tool',
        at,
      ),
    );

    const base = await serveCity(t.c, { publicPortal: { enabled: true }, ownerPageEnabled: true });

    const pub = (await (await fetch(`${base}/city/api/public`)).json()) as any;
    expect(pub.at_ms).toBe(at);
    expect(pub.local_time).toBe('14:00');
    expect(pub.local_time_at).toBe('2026-12-16T14:00:00+09:00');
    expect(pub.timezone).toBe('JST');
    const pubEv = (pub.events_today as any[]).find((e) => e.event_id === 'ev_tz_1104');
    expect(pubEv).toMatchObject({
      starts_at_ms: at,
      ends_at_ms: at + 2 * HOUR,
      starts_at: '2026-12-16T14:00:00+09:00',
      ends_at: '2026-12-16T16:00:00+09:00',
    });
    expect(Array.isArray(pub.calendar_week)).toBe(true);
    const calAuction = (pub.calendar_week as any[]).find((c) => String(c.def_id).startsWith('chaya-auction-'));
    expect(calAuction).toBeDefined();
    expect(calAuction.starts_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/);
    expect(calAuction.ends_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/);
    expect(calAuction.summary).toContain('空币');
    expect(calAuction.summary).not.toMatch(/¥|￥|日元/);
    expect(calAuction.note).toContain('空币');
    expect(calAuction.note).not.toMatch(/¥|￥|日元/);

    const cfg = (await (await fetch(`${base}/city/api/config`)).json()) as any;
    expect(cfg.world).toMatchObject({ id: 'city', name: '晴空都', timezone: 'JST', utc_offset: '+09:00' });

    const portal = portalStatusView(t.c);
    expect(portal.at_ms).toBe(at);
    expect(portal.local_time).toBe('14:00');
    expect(portal.local_time_at).toBe('2026-12-16T14:00:00+09:00');
    expect(portal.events_today).toContainEqual(
      expect.objectContaining({
        title: '晴空午后市集',
        time_range: '14:00–16:00',
        starts_at: '2026-12-16T14:00:00+09:00',
        ends_at: '2026-12-16T16:00:00+09:00',
      }),
    );

    const sv = selfView(t.c, r) as any;
    expect(sv.at_ms).toBe(at);
    expect(sv.local_time).toBe('14:00');
    expect(sv.local_time_at).toBe('2026-12-16T14:00:00+09:00');

    const nowOwner = ownerNowView(t.c, {
      kind: 'session',
      tokenHash: 'test_hash',
      keyFingerprint: 'test_fp',
      identity: { id: bot.id, name: '时区旅人' },
      principal: null,
      resident: r,
    }) as any;
    expect(nowOwner.local_time).toBe('14:00');
    expect(nowOwner.local_time_at).toBe('2026-12-16T14:00:00+09:00');

    const card = ownerStatusCardView(t.c, r) as any;
    expect(card.local_time).toBe('14:00');
    expect(card.local_time_at).toBe('2026-12-16T14:00:00+09:00');

    const fbList = listFeedback(t.c) as any;
    expect(fbList.items[0].created).toBe('2026-12-16T14:00:00+09:00');
    expect(fbList.items[0].last).toBe('2026-12-16T14:00:00+09:00');
    const fbDetail = showFeedback(t.c, fb.feedback_id) as any;
    expect(fbDetail.submits[0].at).toBe('2026-12-16T14:00:00+09:00');

    const venues = listOwnerVenues(t.c, '2026-12-16');
    const firstSlot = venues.venues[0]!.slots[0]!;
    expect(firstSlot.time).toMatch(/^\d{2}:\d{2}$/);
    expect(firstSlot.start_at).toBe(`2026-12-16T${firstSlot.time}:00+09:00`);

    // status_line 在途与活动预计时刻均标明「晴空都时间」
    const travelRes = bot.act({ type: 'travel', to: KISSA }) as any;
    const transitOwner = ownerNowView(t.c, {
      kind: 'session',
      tokenHash: 'test_hash',
      keyFingerprint: 'test_fp',
      identity: { id: bot.id, name: '时区旅人' },
      principal: null,
      resident: t.c.mustResident(bot.id),
    }) as any;
    expect(transitOwner.status_line).toMatch(/预计 \d{2}:\d{2} 晴空都时间到站/);

    t.run(travelRes.trip.ends_at_ms - t.clock.t + 1000);
    bot.act({ type: 'do', activity: 'kissa:watch-street' });
    const actOwner = ownerNowView(t.c, {
      kind: 'session',
      tokenHash: 'test_hash',
      keyFingerprint: 'test_fp',
      identity: { id: bot.id, name: '时区旅人' },
      principal: null,
      resident: t.c.mustResident(bot.id),
    }) as any;
    expect(actOwner.status_line).toMatch(/预计 \d{2}:\d{2} 晴空都时间结束/);
  });
});

describe('#1104 全站货币改名「空币」与网页文案', () => {
  it('城市页、门户页、接入页、指南、提示词与文字视图统一用「空币」且不出现 ¥/日元/JST', async () => {
    const at = localToUtc('Asia/Tokyo', '2026-12-16', 14, 0);
    const t = makeCity({ at, calendar: { enabled: true }, finance: { enabled: true }, jobs: { enabled: true } });
    const bot = t.bot('空币旅人', { entry: 'ryokogai:station' });
    bot.go(KISSA);
    bot.act({ type: 'buy', sku: 'coffee', qty: 1 });
    const base = await serveCity(t.c, { publicPortal: { enabled: true }, ownerPageEnabled: true });

    const cityHtml = await (await fetch(`${base}/city/`)).text();
    expect(cityHtml).toContain('晴空都时间（UTC+9）');
    expect(cityHtml).toContain('<h2>本周</h2>');
    expect(cityHtml).toMatch(/<h2>本周<\/h2>[\s\S]*data-city-start="\d+" data-city-end="\d+">\d{2}:\d{2}–\d{2}:\d{2} 晴空都时间<\/span>/);
    expect(cityHtml).toContain('450 空币');
    expect(cityHtml).toContain('200 空币');
    expect(cityHtml).not.toMatch(/¥|￥|日元|东京时间|\bJST\b/);

    const welcomeHtml = await (await fetch(`${base}/city/welcome`)).text();
    expect(welcomeHtml).toContain('晴空都时间（UTC+9）');
    expect(welcomeHtml).toContain('200,000 空币');
    expect(welcomeHtml).not.toMatch(/¥|￥|日元|东京时间|\bJST\b/);

    const params = resolveCityParams({ financeEnabled: true, jobsEnabled: true });
    const connectJson = renderConnectJson(params, { requestsPerMinute: 240, publicPortalEnabled: true });
    const connectTxt = renderConnectText(params, { requestsPerMinute: 240, publicPortalEnabled: true });
    const botsDoc = renderCityBotsDoc(params, { requestsPerMinute: 240 });
    const promptTpl = renderAgentKitCityPromptTemplate(params);
    const guideText = cityGuideSections(params).map((s) => `${s.title}\n${s.body}`).join('\n');

    for (const [label, body] of [
      ['/city/connect', connectJson],
      ['/city/connect.txt', connectTxt],
      ['renderCityBotsDoc', botsDoc],
      ['renderAgentKitCityPromptTemplate', promptTpl],
      ['cityGuideSections', guideText],
      ['docs/CITY-BOTS.md', readFileSync(CITY_BOTS_DOC_PATH, 'utf8')],
      ['agent-kit/prompts/city-resident-zh.md', readFileSync(AGENT_KIT_PROMPT_PATH, 'utf8')],
    ] as const) {
      expect(body, `${label} 不应再出现 ¥ / ￥ / 日元`).not.toMatch(/¥|￥|日元/);
      expect(body, `${label} 应包含空币`).toContain('空币');
      expect(body, `${label} 应包含 UTC+9 时区说明`).toContain('UTC+9');
    }

    // bot 文档写清 UTC+9、东八区减一小时、接口时间带偏移
    for (const doc of [connectJson, connectTxt, botsDoc, guideText]) {
      expect(doc).toContain('东八区');
      expect(doc).toContain('+09:00');
    }

    // 文字视图与货币面板均使用空币
    const sv = selfView(t.c, t.c.mustResident(bot.id));
    const txt = renderSelfText(sv);
    expect(txt).toContain('空币');
    expect(txt).not.toMatch(/¥|￥|日元/);

    const panel = computeCurrencyDayPanel(t.c, '2026-12-16');
    expect(panel.summary_text).toContain('空币');
    expect(panel.summary_text).not.toMatch(/¥|￥|日元/);

    // 前端静态源码检查
    for (const rel of ['index.html', 'app.js', 'owner.js']) {
      const src = readFileSync(`${CITY_WEB_DIR}/${rel}`, 'utf8');
      expect(src, `city/${rel} 不应再出现 ¥ / ￥ / 日元`).not.toMatch(/¥|￥|日元/);
    }
  });
});

describe('#1104 网页浏览器时区换算（UTC+8 显示「你的时间」，UTC+9 不重复显示）', () => {
  it('city-time.js 在 TZ=Asia/Shanghai 换算东八区、跨日显示日期，在 TZ=Asia/Tokyo 不重复显示', () => {
    const cityTimeJs = readFileSync(`${CITY_WEB_DIR}/city-time.js`, 'utf8');
    expect(cityTimeJs).not.toContain('Asia/Tokyo');

    const runInTz = (tz: string) => {
      const script = `
        const globalThisMock = globalThis;
        ${cityTimeJs}
        const api = globalThisMock.__qingkongTime;
        const t14 = Date.UTC(2026, 11, 16, 5, 0, 0);     // 2026-12-16 14:00 UTC+9 (13:00 UTC+8)
        const t16 = Date.UTC(2026, 11, 16, 7, 0, 0);     // 2026-12-16 16:00 UTC+9 (15:00 UTC+8)
        const tCross = Date.UTC(2026, 11, 16, 15, 30, 0); // 2026-12-17 00:30 UTC+9 (12-16 23:30 UTC+8)
        process.stdout.write(JSON.stringify({
          clock: api.fmtCityClock(t14),
          clockHeader: api.fmtCityClock(t14, { withOffset: true }),
          clockCross: api.fmtCityClock(tCross),
          dateTime: api.fmtCityDateTime(t14),
          dateTimeCross: api.fmtCityDateTime(tCross),
          range: api.fmtCityRange(t14, t16),
          hoursNormal: api.fmtCityHours('08:00–21:00', t14),
          hoursCross: api.fmtCityHours('05:00–00:20', t14),
          hoursRest: api.fmtCityHours('10:00–21:00（周四公休）', t14),
          hoursAllDay: api.fmtCityHours('全天', t14),
        }));
      `;
      const out = execFileSync(process.execPath, ['-e', script], {
        env: { ...process.env, TZ: tz },
        encoding: 'utf8',
      });
      return JSON.parse(out) as Record<string, string>;
    };

    const utc8 = runInTz('Asia/Shanghai');
    expect(utc8.clock).toBe('14:00 晴空都时间（你的时间 13:00）');
    expect(utc8.clockHeader).toBe('14:00 晴空都时间（UTC+9，你的时间 13:00）');
    expect(utc8.clockCross).toBe('00:30 晴空都时间（你的时间 12-16 23:30）');
    expect(utc8.dateTime).toBe('12-16 14:00 晴空都时间（你的时间 13:00）');
    expect(utc8.dateTimeCross).toBe('12-17 00:30 晴空都时间（你的时间 12-16 23:30）');
    expect(utc8.range).toBe('14:00–16:00 晴空都时间（你的时间 13:00–15:00）');
    expect(utc8.hoursNormal).toBe('08:00–21:00 晴空都时间（你的时间 07:00–20:00）');
    expect(utc8.hoursCross).toBe('05:00–00:20 晴空都时间（你的时间 04:00–23:20）');
    expect(utc8.hoursRest).toBe('10:00–21:00 晴空都时间（你的时间 09:00–20:00，周四公休）');
    expect(utc8.hoursAllDay).toBe('全天');

    const utc9 = runInTz('Asia/Tokyo');
    expect(utc9.clock).toBe('14:00 晴空都时间');
    expect(utc9.clockHeader).toBe('14:00 晴空都时间（UTC+9）');
    expect(utc9.clockCross).toBe('00:30 晴空都时间');
    expect(utc9.dateTime).toBe('12-16 14:00 晴空都时间');
    expect(utc9.dateTimeCross).toBe('12-17 00:30 晴空都时间');
    expect(utc9.range).toBe('14:00–16:00 晴空都时间');
    expect(utc9.hoursNormal).toBe('08:00–21:00 晴空都时间');
    expect(utc9.hoursCross).toBe('05:00–00:20 晴空都时间');
    expect(utc9.hoursRest).toBe('10:00–21:00 晴空都时间（周四公休）');
    expect(utc9.hoursAllDay).toBe('全天');
    for (const v of Object.values(utc9)) {
      expect(v).not.toContain('你的时间');
    }
  });

  it('/city/city-time.js 正常提供脚本；owner.js 与 /city/welcome 脚本在 UTC+8 与 UTC+9 换算一致', async () => {
    const at = localToUtc('Asia/Tokyo', '2026-12-16', 14, 0);
    const t = makeCity({ at });
    const base = await serveCity(t.c, { publicPortal: { enabled: true } });

    const jsRes = await fetch(`${base}/city/city-time.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('text/javascript');
    expect(await jsRes.text()).toContain('__qingkongTime');

    // 从 owner.js 提取时间与空币格式化函数并在子进程 TZ=Asia/Shanghai / Asia/Tokyo 下执行
    const ownerJs = readFileSync(`${CITY_WEB_DIR}/owner.js`, 'utf8');
    const sliceStart = ownerJs.indexOf('const CITY_OFFSET_MS =');
    const sliceEnd = ownerJs.indexOf('/** @param {string} msg */\nfunction showError');
    expect(sliceStart).toBeGreaterThan(-1);
    expect(sliceEnd).toBeGreaterThan(sliceStart);
    const ownerHelpers = ownerJs.slice(sliceStart, sliceEnd);

    const runOwner = (tz: string) => {
      const code = `
        ${ownerHelpers}
        const t14 = Date.UTC(2026, 11, 16, 5, 0, 0);
        const tCross = Date.UTC(2026, 11, 16, 15, 30, 0);
        process.stdout.write(JSON.stringify({
          yen: fmtYen(200000),
          time: fmtTime(t14),
          timeCross: fmtTime(tCross),
          header: fmtHeaderClock(t14, '14:00'),
        }));
      `;
      return JSON.parse(
        execFileSync(process.execPath, ['-e', code], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }),
      ) as Record<string, string>;
    };

    const ownerUtc8 = runOwner('Asia/Shanghai');
    expect(ownerUtc8.yen).toBe('200,000 空币');
    expect(ownerUtc8.time).toBe('12-16 14:00 晴空都时间（你的时间 13:00）');
    expect(ownerUtc8.timeCross).toBe('12-17 00:30 晴空都时间（你的时间 12-16 23:30）');
    expect(ownerUtc8.header).toBe('14:00 晴空都时间（UTC+9，你的时间 13:00）');

    const ownerUtc9 = runOwner('Asia/Tokyo');
    expect(ownerUtc9.time).toBe('12-16 14:00 晴空都时间');
    expect(ownerUtc9.timeCross).toBe('12-17 00:30 晴空都时间');
    expect(ownerUtc9.header).toBe('14:00 晴空都时间（UTC+9）');
  });
});
