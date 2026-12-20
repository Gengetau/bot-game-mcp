/**
 * 晴空都对外门户页（GET /city/welcome）与状态聚合接口（GET /city/api/portal）回归测试（#912）。
 *
 * 覆盖：
 *  1. 开关关闭时（默认）：新路由 404，/city/、/city/connect、/city/connect.txt、/city/api/public 逐字节不变；
 *  2. 开关开启时：四块按顺序完整渲染（不跑脚本即可读）、<head> 元信息、严格 CSP + per-request nonce、零外部资源；
 *  3. 地址严格由配置推导且不泄露内网地址（127.0.0.1 / 100.x / ts.net），不写死主机名；
 *  4. joinHowTo 默认文案与 HTML 转义；ownerPage.enabled 控制主人页入口显隐；
 *  5. GET /city/api/portal 结构、热门地点 Top 5 排序与并列按名称、Cache-Control 与服务端 30 秒缓存；
 *  6. /city/ 与 /city/connect 在开关开时出现 /city/welcome 链接；
 *  7. 隐私红线：带钱包/物品/储物柜/流水/聊天/留痕/门牌便签/反馈/主人邀约/密钥/QQ 号/居民名的脏库下全零泄露。
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { localToUtc } from '../../src/core/time.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  AREAS,
  HOUSE_ENTRANCE,
  arriveOwnerReservation,
  confirmOwnerReservation,
  createCity,
  createOwnerPrincipal,
  createOwnerReservation,
  prepareVisit,
  publicCityView,
  topupOwnerWallet,
  type CityService,
  type PortalStatusSnapshot,
} from '../../src/city/index.js';
import { createRuntime, startHttpServer } from '../../src/index.js';
import { HOUR, MIN, makeCity, type CityTest } from './helpers.js';

const BRIDGE_SENTINEL = 'bridge-portal-sentinel-0123456789';
const ADMIN_SENTINEL = 'admin-portal-sentinel-0123456789';

const RENAME_R0 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r0.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const RENAME_R1 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r1.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const FORBIDDEN_TOKENS = [
  ...new Set([...RENAME_R0.forbidden_legacy_tokens_in_public_and_views, ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views]),
];

const servers: Server[] = [];
const extraCities: CityService[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (closers.length) {
    await closers.pop()!();
  }
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (extraCities.length) {
    extraCities.pop()!.close();
  }
});

async function serveCity(c: CityService, opts: Partial<CityHttpOptions> = {}): Promise<string> {
  const app = express();
  const closeStreams = mountCity(app, c, () => undefined, {
    bridgeKey: BRIDGE_SENTINEL,
    adminKeys: [ADMIN_SENTINEL],
    ...opts,
  });
  closers.push(closeStreams);
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function serve(t: CityTest, opts: Partial<CityHttpOptions> = {}): Promise<string> {
  return serveCity(t.c, opts);
}

const legacyHits = (raw: string): string[] => FORBIDDEN_TOKENS.filter((tok) => raw.toLowerCase().includes(tok.toLowerCase()));

describe('对外门户开关关闭（默认）', () => {
  it('默认关：新路由 404，既有页面与公开接口逐字节不变', async () => {
    const tDefault = makeCity();
    const tOff = makeCity();
    const baseDefault = await serve(tDefault);
    const baseOff = await serve(tOff, { publicPortal: { enabled: false }, ownerPageEnabled: false });

    for (const base of [baseDefault, baseOff]) {
      expect((await fetch(`${base}/city/welcome`)).status).toBe(404);
      expect((await fetch(`${base}/city/welcome/`)).status).toBe(404);
      expect((await fetch(`${base}/city/api/portal`)).status).toBe(404);
    }

    for (const path of ['/city/', '/city/connect', '/city/connect.txt', '/city/api/public']) {
      const a = await (await fetch(`${baseDefault}${path}`)).text();
      const b = await (await fetch(`${baseOff}${path}`)).text();
      expect(b).toBe(a);
      expect(a).not.toContain('/city/welcome');
    }
  });
});

describe('对外门户页面 GET /city/welcome 与 GET /city/api/portal', () => {
  it('四块按顺序完整渲染（无脚本即可读）、<head> 完整、CSP nonce 严格且每次不同、无外部资源', async () => {
    const c = createCity({
      dbPath: ':memory:',
      fetchWeather: undefined,
      publicUrl: 'https://portal.example.org/city/play/',
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      params: { weatherSource: 'qingkong', firstEntryGrantYen: 123_456 },
    });
    c.startSync();
    extraCities.push(c);

    const base = await serveCity(c, {
      dedicatedMcp: true,
      admissionList: true,
      publicPortal: { enabled: true },
      ownerPageEnabled: false,
    });

    const res1 = await fetch(`${base}/city/welcome`);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toContain('text/html');
    expect(res1.headers.get('content-type')).toContain('utf-8');
    expect(res1.headers.get('cache-control')).toBe('no-store');
    expect(res1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res1.headers.get('referrer-policy')).toBe('no-referrer');

    const csp1 = res1.headers.get('content-security-policy') ?? '';
    expect(csp1).toContain("default-src 'none'");
    expect(csp1).toContain("connect-src 'self'");
    expect(csp1).toContain("base-uri 'none'");
    expect(csp1).toContain("form-action 'none'");
    const nonceMatch1 = /script-src 'nonce-([A-Za-z0-9+/=_-]+)'/.exec(csp1);
    expect(nonceMatch1).not.toBeNull();
    expect(csp1).not.toMatch(/script-src[^;]*'unsafe-inline'/);

    const html1 = await res1.text();
    const scripts = [...html1.matchAll(/<script\b([^>]*)>/gi)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]![1]).toContain(`nonce="${nonceMatch1![1]}"`);
    expect(html1).toContain('/city/api/portal');
    expect(html1).toContain('60000');
    expect(html1).not.toContain('innerHTML');

    // 末尾斜杠同样 200，且每次请求的 CSP nonce 不同
    const res2 = await fetch(`${base}/city/welcome/`);
    expect(res2.status).toBe(200);
    const csp2 = res2.headers.get('content-security-policy') ?? '';
    const nonceMatch2 = /script-src 'nonce-([A-Za-z0-9+/=_-]+)'/.exec(csp2);
    expect(nonceMatch2).not.toBeNull();
    expect(nonceMatch2![1]).not.toBe(nonceMatch1![1]);

    // 只读：POST 拒绝
    expect((await fetch(`${base}/city/welcome`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${base}/city/api/portal`, { method: 'POST' })).status).toBe(404);

    // <head> 元信息完整，不带 og:image，不引外部资源，没有表单
    expect(html1).toMatch(/<title>[^<]*晴空都[^<]*<\/title>/);
    expect(html1).toMatch(/<meta\s+name="viewport"\s+content="[^"]*width=device-width/);
    expect(html1).toMatch(/<meta\s+name="description"\s+content="[^"]+"/);
    expect(html1).toMatch(/<meta\s+property="og:title"\s+content="[^"]+"/);
    expect(html1).toMatch(/<meta\s+property="og:description"\s+content="[^"]+"/);
    expect(html1).not.toContain('og:image');
    expect(html1).not.toMatch(/<(?:link|img|iframe)\b/i);
    expect(html1).not.toMatch(/<script[^>]+src=/i);
    expect(html1).not.toMatch(/<(?:form|input|textarea)\b/i);
    expect(html1).not.toContain('@import');

    // 四块顺序：a（晴空都是什么）→ b（怎么加入）→ c（城市现在怎么样）→ d（已经进城了？看看你的 agent）
    const idxA = html1.indexOf('晴空都是什么');
    const idxB = html1.indexOf('怎么加入');
    const idxC = html1.indexOf('城市现在怎么样');
    const idxD = html1.indexOf('看看你的 agent');
    expect(idxA).toBeGreaterThan(-1);
    expect(idxB).toBeGreaterThan(idxA);
    expect(idxC).toBeGreaterThan(idxB);
    expect(idxD).toBeGreaterThan(idxC);

    // a 块：底层规则、晴空都时间（UTC+9）、三片街区 name/blurb、住宅区、交通模拟值说明
    expect(html1).toContain('你只提出想做的事，成不成由程序算');
    expect(html1).toContain('晴空都时间（UTC+9）');
    for (const area of AREAS) {
      expect(html1).toContain(area.name);
      expect(html1).toContain(area.blurb);
    }
    const pub = publicCityView(c) as { transit: { note: string } };
    expect(html1).toContain(pub.transit.note);

    // b 块：与 /city/connect 同一份事实、默认 joinHowTo、不显示不生成密钥、自定义启动资金、准入名单、住处不收租、24h 转出锁、详细链接
    expect(html1).toContain('目前由管理员手动发放密钥，请联系管理员');
    expect(html1).toContain('本页不显示也不生成任何密钥');
    expect(html1).toContain('https://portal.example.org/mcp/city');
    expect(html1).toContain('55 秒以上');
    expect(html1).toContain('kumominato:station');
    expect(html1).toContain('ryokogai:station');
    expect(html1).toContain('123,456 空币');
    expect(html1).not.toContain('200,000 空币');
    expect(html1).toContain('city.allowedAgents');
    expect(html1).toContain('不收租');
    expect(html1).toContain('24 小时转出锁');
    expect(html1).toContain('Claude Code');
    expect(html1).toContain('Cursor');
    expect(html1).toContain('bot-game-check --city');
    expect(html1).toContain('href="/city/connect"');
    expect(html1).toContain('href="/city/connect.txt"');

    // c 块：时间、三片天气含明天白天、在城人数、路上人数、住宅区空房（不跑脚本也完整可读）
    expect(html1).toContain('明天白天');
    expect(html1).toContain('小屋居民');
    expect(html1).toContain('外来居民');
    expect(html1).toContain('南巷');
    expect(html1).toContain('露台南');

    // d 块：ownerPage 关闭时不显示 /city/owner 链接
    expect(html1).toContain('主人页即将开放');
    expect(html1).not.toContain('href="/city/owner"');

    // 零旧词、零 undefined；仅出现由配置推导出的公网主机名
    expect(legacyHits(html1)).toEqual([]);
    expect(html1).not.toContain('undefined');
    const urlsInHtml = [...html1.matchAll(/https?:\/\/([^/"'\s<>]+)/g)].map((m) => m[1]);
    expect(urlsInHtml.length).toBeGreaterThan(0);
    for (const host of urlsInHtml) {
      expect(host).toBe('portal.example.org');
    }
  });

  it('ownerPage.enabled=true 时出 /city/owner 链接；joinHowTo 严格 HTML 转义；内网地址不出现在门户页', async () => {
    const c = createCity({
      dbPath: ':memory:',
      fetchWeather: null,
      publicUrl: 'https://my-node.tail999.ts.net/city/play/',
    });
    c.startSync();
    extraCities.push(c);

    const xssPayload = '私聊<script>alert("xss")</script> & 找\'管理员\'';
    const base = await serveCity(c, {
      dedicatedMcp: true,
      publicPortal: { enabled: true, joinHowTo: xssPayload },
      ownerPageEnabled: true,
    });

    const html = await (await fetch(`${base}/city/welcome`)).text();
    expect(html).toContain('href="/city/owner"');
    expect(html).not.toContain('主人页即将开放');

    // joinHowTo 被转义，脚本标签只剩门户自带的那一个
    expect(html).toContain('私聊&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; 找&#39;管理员&#39;');
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect([...html.matchAll(/<script\b/gi)]).toHaveLength(1);

    // 内网地址绝不泄出（ts.net、127.0.0.1、100.x）
    expect(html).not.toContain('ts.net');
    expect(html).not.toContain('127.0.0.1');
    expect(html).not.toContain('100.');

    // 显式 mcpPublicUrl 为内网 IP 时同样屏蔽
    const baseIp = await serveCity(c, {
      mcpPublicUrl: 'http://100.88.12.34:7700/mcp/city',
      publicPortal: { enabled: true },
    });
    const htmlIp = await (await fetch(`${baseIp}/city/welcome`)).text();
    expect(htmlIp).not.toContain('100.88.12.34');
    expect(htmlIp).not.toContain('127.0.0.1');
    expect(htmlIp).toContain('https://&lt;主机&gt;/mcp');
  });

  it('边界组合：显式公网 mcpPublicUrl 优先、空城/无住宅/退路天气、空白 joinHowTo 回退默认、内联脚本语法合法', async () => {
    const c = createCity({
      dbPath: ':memory:',
      fetchWeather: null,
      publicUrl: 'https://ignored.example.org/city/play/',
    });
    c.startSync();
    extraCities.push(c);

    const base = await serveCity(c, {
      dedicatedMcp: false,
      admissionList: false,
      mcpPublicUrl: 'https://mcp.example.org/custom/mcp/',
      publicPortal: { enabled: true, joinHowTo: '   ' },
      ownerPageEnabled: false,
    });

    const html = await (await fetch(`${base}/city/welcome`)).text();
    expect(html).toContain('https://mcp.example.org/custom/mcp');
    expect(html).not.toContain('https://ignored.example.org');
    expect(html).toContain('目前由管理员手动发放密钥，请联系管理员');
    expect(html).toContain('当前未设准入名单');
    expect(html).toContain('住宅区当前暂未开放');
    expect(html).toContain('明天白天：暂未提供预报');
    expect(html).toContain('此刻暂时还没有人在公开地点停留');
    expect(html).toContain('今天暂无特别城市事件');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('NaN');

    // 验证唯一内联脚本语法合法，可直接被浏览器解析
    const scriptMatch = /<script\s+nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    const api = (await (await fetch(`${base}/city/api/portal`)).json()) as PortalStatusSnapshot;
    expect(api.residents).toEqual({ total: 0, house: 0, external: 0, in_transit: 0 });
    expect(api.hot_places).toEqual([]);
    expect(api.residential_districts).toEqual([]);
    expect(api.events_today).toEqual([]);
    for (const w of api.weather) {
      expect(w.current?.tomorrow_daytime).toBeNull();
    }
  });

  it('/city/ 和 /city/connect 在开关开时出现 /city/welcome 链接', async () => {
    const t = makeCity();
    const base = await serve(t, { publicPortal: { enabled: true } });

    const cityHtml = await (await fetch(`${base}/city/`)).text();
    expect(cityHtml).toContain('href="/city/welcome"');
    expect(cityHtml).not.toContain('小屋');
    expect(legacyHits(cityHtml)).toEqual([]);

    const { timezone, ...guide } = JSON.parse(await (await fetch(`${base}/city/connect`)).text());
    expect(timezone).toBe('Asia/Tokyo');
    expect(guide.links.portal).toBe('/city/welcome');
    expect(JSON.stringify(guide)).not.toContain('小屋');
    expect(legacyHits(JSON.stringify(guide))).toEqual([]);
  });

  it('GET /city/api/portal：结构完整、Top 5 热门地点排序与并列按名称、缓存头与服务端 30 秒缓存', async () => {
    const t = makeCity({
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      expansion: { wave3StageA: false },
      params: { weatherSource: 'qingkong' },
    });

    // 安排 6 处有人在场：含并列人数验证按名称排序，外加 1 位小屋居民在路上、1 位外来居民在家
    const b1 = t.bot('访客一', { entry: 'kumominato:station' });
    const b2 = t.bot('访客二', { entry: 'kumominato:station' });
    const b3 = t.bot('访客三', { entry: 'kumominato:station' });
    b1.go('ryokogai:kissa-tomoshibi');
    b2.go('ryokogai:kissa-tomoshibi');
    b3.go('ryokogai:kissa-tomoshibi'); // 3 人

    const b4 = t.bot('访客四', { entry: 'kumominato:station' });
    const b5 = t.bot('访客五', { entry: 'kumominato:station' });
    b4.go('ryokogai:shiorido');
    b5.go('ryokogai:shiorido'); // 2 人（书店「栞堂」）

    const b6 = t.bot('访客六', { entry: 'kumominato:station' });
    const b7 = t.bot('访客七', { entry: 'kumominato:station' });
    b6.go('kumominato:muginohi');
    b7.go('kumominato:muginohi'); // 2 人（面包店「麦之灯」）

    const b8 = t.bot('访客八', { entry: 'kumominato:station' });
    b8.go('kumominato:kamitsuki'); // 1 人（文具店「纸月」）

    const b9 = t.bot('访客九', { entry: 'kumominato:station' });
    b9.go('hiyorizaka:ekimae-plaza'); // 1 人（日和坂站东口站前广场）

    const b10 = t.bot('访客十', { entry: 'kumominato:station' });
    b10.go('ryokogai:minami-park'); // 1 人（南棱光公园）

    // 1 位外来居民选房入住并回家（私有住处不进 hot_places，但计入在城外来居民）
    const bHome = t.bot('宅家旅人', { entry: 'ryokogai:station' });
    bHome.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const goHomeRes = bHome.act({ type: 'go_home' });
    t.run(goHomeRes.trip.ends_at_ms - t.clock.t);

    // 1 位小屋居民在路上（计入小屋居民与 in_transit）
    const k = t.kernel('nia');
    k.depart({ yen: 5000, to: 'hiyorizaka:ekimae-plaza' });

    // 插入一条今日城市事件验证透出
    t.c.commit(() => {
      t.c.db.run(
        'INSERT INTO city_events(event_id, def_id, area, place_id, business_date, title, body, starts_at, ends_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        'ev_portal_test',
        'riverbank_evening',
        'hiyorizaka',
        'hiyorizaka:fukogawa-riverbank',
        t.c.today(),
        '浮光川河岸的傍晚',
        '傍晚放晴的公开小事件',
        t.clock.t,
        t.clock.t + 2 * HOUR,
        t.clock.t,
      );
    });

    const base = await serve(t, { publicPortal: { enabled: true } });
    const res1 = await fetch(`${base}/city/api/portal`);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toContain('application/json');
    expect(res1.headers.get('cache-control')).toBe('public, max-age=30');
    expect(res1.headers.get('x-content-type-options')).toBe('nosniff');

    const body1 = (await res1.json()) as PortalStatusSnapshot;
    expect(body1.timezone).toBe('JST');
    expect(body1.local_time).toMatch(/^\d{2}:\d{2}$/);
    expect(body1.weather).toHaveLength(3);
    for (const w of body1.weather) {
      expect(w.current).toBeTruthy();
      expect(w.current?.tomorrow_daytime).toMatchObject({
        summary_text: expect.any(String),
        min_temp_c: expect.any(Number),
        max_temp_c: expect.any(Number),
      });
    }

    // 11 位外来居民（10 在公开地点 + 1 在家）+ 1 位小屋居民（在路上）= 12
    expect(body1.residents).toEqual({
      total: 12,
      house: 1,
      external: 11,
      in_transit: 1,
    });

    // Top 5 热门地点：按人数降序，同人数按中文名称升序；不含私有住处、带在场公开显示名 names[]（只给名字，不含 id）
    expect(body1.hot_places).toHaveLength(5);
    expect(body1.hot_places.map((p) => p.count)).toEqual([3, 2, 2, 1, 1]);
    expect(body1.hot_places[0]!.id).toBe('ryokogai:kissa-tomoshibi');
    expect([...body1.hot_places[0]!.names].sort()).toEqual(['访客一', '访客三', '访客二']);
    // 2 人组（面包店「麦之灯」 vs 书店「栞堂」）与 1 人组按 zh-Hans-CN 稳定排序
    const twoNames = [body1.hot_places[1]!.name, body1.hot_places[2]!.name];
    expect(twoNames).toEqual([...twoNames].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
    const oneNames = [body1.hot_places[3]!.name, body1.hot_places[4]!.name];
    expect(oneNames).toEqual([...oneNames].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
    for (const p of body1.hot_places) {
      expect(Object.keys(p).sort()).toEqual(['area', 'area_name', 'count', 'id', 'name', 'names']);
      expect(p.names).toHaveLength(p.count);
      for (const nm of p.names) {
        expect(typeof nm).toBe('string');
        expect(nm.startsWith('res_')).toBe(false);
      }
    }

    // 住宅区空房计数
    expect(body1.residential_districts.length).toBeGreaterThanOrEqual(2);
    const southAlley = body1.residential_districts.find((d) => d.id === 'south-alley');
    expect(southAlley).toMatchObject({ open: true, occupied_count: 1 });
    expect(southAlley!.open_vacant_count).toBeGreaterThan(0);

    // 当天还可能有天气生成的事件；这里检查手动插入的事件是否完整透出。
    expect(body1.events_today).toContainEqual(
      expect.objectContaining({
        title: '浮光川河岸的傍晚',
        starts_at_ms: t.clock.t,
        ends_at_ms: t.clock.t + 2 * HOUR,
      }),
    );

    // 服务端 30 秒缓存：新增居民后 10 秒内仍返回缓存；超过 30 秒后刷新
    t.bot('缓存后新访客', { entry: 'kumominato:station' });
    t.clock.t += 10_000;
    const resCached = await fetch(`${base}/city/api/portal`);
    expect(((await resCached.json()) as PortalStatusSnapshot).residents.total).toBe(12);

    t.clock.t += 21_000; // 累计 31 秒 > 30 秒
    const resFresh = await fetch(`${base}/city/api/portal`);
    expect(((await resFresh.json()) as PortalStatusSnapshot).residents.total).toBe(13);
  });

  it('隐私红线：含钱包/物品/储物柜/流水/聊天/留痕/门牌便签/反馈/主人邀约/密钥/QQ号/居民名的库零泄露', async () => {
    const jst = (h: number, m: number): number => localToUtc('Asia/Tokyo', '2026-11-17', h, m);
    const MIZUNE = 'hiyorizaka:kappo-mizune';
    const t = makeCity({
      at: jst(17, 0),
      capabilityRegistry: { enabled: true },
      housing: { enabled: true },
      ownerDates: { enabled: true },
      params: { tracesEnabled: true, weatherSource: 'qingkong' },
    });

    // 1. 外来居民：购买物品（改变钱包余额）、读文库本写私密书名与扉页批注、存车站储物柜、聊天、留痕、住处门牌与门前便签、提反馈
    const alice = t.bot('外来绝密星尘', { id: '88776655', entry: 'ryokogai:station' });
    const bob = t.bot('外来绝密微风', { id: '99887766', entry: 'ryokogai:station' });

    alice.go('ryokogai:shiorido');
    alice.act({ type: 'buy', sku: 'paperback', qty: 1 }); // -800 -> 199,200
    alice.act({ type: 'read_item', item: 'paperback', title: '绝密文库书名Q1', note: '绝密扉页批注Q2' });
    alice.act({ type: 'say', text: '绝密聊天正文CHAT99' });

    alice.go('ryokogai:kissa-tomoshibi');
    alice.act({ type: 'buy', sku: 'coffee', qty: 1 }); // -450 -> 198,750
    alice.act({ type: 'leave_trace', text: '绝密留痕正文TRACE88' });

    alice.go('ryokogai:station');
    alice.act({ type: 'buy', sku: 'green_tea', qty: 1 });
    alice.act({ type: 'store_locker', item: 'green_tea', qty: 1 });

    // 住处门牌留言 + 门前便签
    alice.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const aliceHome = alice.act({ type: 'go_home' });
    t.run(aliceHome.trip.ends_at_ms - t.clock.t);
    alice.act({ type: 'set_doorplate', note: '绝密门牌留言DOOR77' });
    bob.go('ryokogai:south-alley');
    bob.act({ type: 'leave_note', home: 'ryokogai:home:tomoshibi-201', text: '绝密门前便签NOTE66' });

    alice.act({ type: 'feedback', category: 'suggestion', text: '绝密反馈正文FB55' });

    // 2. 小屋室友外出 + 主人邀约包间（小屋主人相关绝不出现在门户或计数中）
    const owner = createOwnerPrincipal(t.c, {
      request_id: 'owner-prin-portal-01',
      display_name: '隐身小屋主人W5',
      resident_ids: ['nia', 'claire'],
    });
    topupOwnerWallet(t.c, { request_id: 'owner-topup-portal-01', owner_id: owner.owner_id, amount: 50_000 });
    const resv = createOwnerReservation(t.c, {
      request_id: 'owner-resv-portal-01',
      owner_id: owner.owner_id,
      resident_id: 'nia',
      place_id: MIZUNE,
      course: 'mizune_a',
      start_at: jst(18, 0),
      hold_until: jst(17, 55),
      owner_date_id: 'od-portal-01',
    });
    confirmOwnerReservation(t.c, resv.reservation_id);

    const departAt = jst(17, 40);
    if (departAt > t.clock.t) t.run(departAt - t.clock.t);
    const k = t.kernel('nia');
    prepareVisit(t.c, {
      ...k.prepareBody({ yen: 5000, to: MIZUNE, returnIn: 4 * HOUR }),
      owner_date_id: 'od-portal-01',
    });
    k.commit();
    t.run(12 * MIN);
    arriveOwnerReservation(t.c, resv.reservation_id);

    const base = await serve(t, {
      publicPortal: { enabled: true },
      mcpPublicUrl: 'https://secret-box.tail42.ts.net/mcp/city',
    });

    const html = await (await fetch(`${base}/city/welcome`)).text();
    const apiRes = await fetch(`${base}/city/api/portal`);
    const apiText = await apiRes.text();
    const apiJson = JSON.parse(apiText);

    // 主人主体（owner-bridge）不得被计入任何人数：在城仅 alice + bob + nia = 3
    expect(apiJson.residents.total).toBe(3);
    expect(apiJson.residents.house).toBe(1);
    expect(apiJson.residents.external).toBe(2);

    // 公开地点（南巷街口）在场居民显示名可出现在 hot_places[].names（只给名字，不含 resident_id）；
    // 私有住处（alice）、私密店与包间（nia）、未入城室友（claire）、主人主体绝不出现在门户中。
    const bobPlace = (apiJson.hot_places as Array<{ id: string; names: string[] }>).find(
      (p) => p.id === 'ryokogai:south-alley',
    );
    expect(bobPlace?.names).toEqual(['外来绝密微风']);

    // 另有居民在私密精品店（velours-intime）时，私密店和在场者都不进入 hot_places
    const veloursVisitor = t.bot('丝绒隐身客', { id: '77665544', entry: 'kumominato:station' });
    veloursVisitor.go('kumominato:velours-intime');
    t.clock.t += 35_000;
    const apiAfterVelours = await (await fetch(`${base}/city/api/portal`)).text();
    expect(apiAfterVelours).not.toContain('velours-intime');
    expect(apiAfterVelours).not.toContain('丝绒私语');
    expect(apiAfterVelours).not.toContain('丝绒隐身客');

    const forbiddenSecrets = [
      // 非公开地点（私有住处/私密包间/未入城）的居民名字不得出现
      '外来绝密星尘',
      '妮娅',
      '克蕾雅',
      // 在场公开居民的内部 resident_id 不得出现
      bob.id,
      alice.id,
      // 钱包/余额/流水
      '198750',
      '198,750',
      '198600',
      '198,600',
      '199200',
      '199,200',
      '50000',
      '50,000',
      // 物品/书籍/储物柜
      '绝密文库书名Q1',
      '绝密扉页批注Q2',
      'locker_deposits',
      // 聊天/留痕/门牌/便签/反馈
      '绝密聊天正文CHAT99',
      '绝密留痕正文TRACE88',
      '绝密门牌留言DOOR77',
      '绝密门前便签NOTE66',
      '绝密反馈正文FB55',
      // 小屋主人相关
      '隐身小屋主人W5',
      owner.owner_id,
      'owner-bridge',
      resv.reservation_id,
      'od-portal-01',
      HOUSE_ENTRANCE,
      ':room-',
      // 内部地址
      '127.0.0.1',
      'ts.net',
      '100.',
      // 密钥与 QQ 号
      BRIDGE_SENTINEL,
      ADMIN_SENTINEL,
      '88776655',
      '99887766',
      '3001',
      '3002',
    ];

    for (const [label, payload] of [
      ['GET /city/welcome', html],
      ['GET /city/api/portal', apiText],
    ] as const) {
      for (const secret of forbiddenSecrets) {
        expect(payload.includes(secret), `${label} 不得包含敏感信息：${secret}`).toBe(false);
      }
      expect(legacyHits(payload), `${label} 不得包含旧词`).toEqual([]);
    }

    // /city/api/portal JSON 绝不含私有字段名
    for (const badKey of ['wallet', 'items', 'locker', 'ledger', 'chat', 'traces', 'letters', 'mail', 'owner_id', 'here']) {
      expect(apiText.includes(`"${badKey}"`), `/city/api/portal 不得包含字段 "${badKey}"`).toBe(false);
    }
  });

  it('端到端配置接线（startHttpServer + loadConfig）：按 city.publicPortal / city.ownerPage 开关生效', async () => {
    const cfg = loadConfig(undefined, {
      BOTGAME_HOST: '127.0.0.1',
      BOTGAME_PORT: '0',
      BOTGAME_STATE_FILE: '',
      BOTGAME_CITY: '1',
      BOTGAME_CITY_DB: ':memory:',
      BOTGAME_CITY_PUBLIC_URL: 'https://public.example.org/city/play/',
      BOTGAME_CITY_DEDICATED_MCP: '1',
      BOTGAME_CITY_PUBLIC_PORTAL: '1',
      BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO: '找值班管理员领取专属密钥',
      BOTGAME_CITY_OWNER_PAGE: '1',
    });
    const rt = createRuntime({ ...cfg, city: { ...cfg.city, weather: false } }, () => undefined);
    const srv = await startHttpServer(rt, () => undefined);
    closers.push(async () => {
      await srv.close();
      rt.close();
    });

    const origin = new URL(srv.url).origin;
    const html = await (await fetch(`${origin}/city/welcome`)).text();
    expect(html).toContain('https://public.example.org/mcp/city');
    expect(html).toContain('找值班管理员领取专属密钥');
    expect(html).toContain('href="/city/owner"');

    const apiRes = await fetch(`${origin}/city/api/portal`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('cache-control')).toBe('public, max-age=30');
  });
});
