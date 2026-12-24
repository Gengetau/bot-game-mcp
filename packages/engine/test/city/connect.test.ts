/** 晴空都外来 bot JSON、纯文本接入说明和生成文档的回归测试。 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { effectiveDocParams, recentCityUpdates, renderCityBotsDoc, stageATransitableNotice } from '../../src/city/action-docs.js';
import { BOOK_SHELF_BUYBACK_YEN } from '../../src/city/catalog.js';
import { buildConnectClientSnippets, buildConnectFacts, renderConnectJson, resolveMcpPublicUrl } from '../../src/city/connect.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import { HOUSE_ENTRANCE, createCity, onboardingView, type CityOptions, type CityService } from '../../src/city/index.js';
import { resolveCityParams } from '../../src/city/params.js';
import { configSchema } from '../../src/config.js';
import { createRuntime, startHttpServer } from '../../src/index.js';
import { FakeClock } from '../helpers.js';
import { CityTest, T0 } from './helpers.js';

const BRIDGE_SENTINEL = 'bridge-sentinel-do-not-print-0123456789';
const ADMIN_SENTINEL = 'admin-sentinel-do-not-print-0123456789';

const RENAME_R0 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r0.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
// R1（2026-11-20 主人改名：灯都→晴空都，绯渡→日和坂，镜池→棱光街，千灯→云港，澪川→浮光川；19:07 片区编号也换）。
// 禁用清单直接读对照表 docs/city/rename-r1.json（旧名和旧片区编号都在里面）。world_id city 不动。
const RENAME_R1 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r1.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const FORBIDDEN_TOKENS = [
  ...new Set([...RENAME_R0.forbidden_legacy_tokens_in_public_and_views, ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views]),
];
const DOC_PATH = fileURLToPath(new URL('../../../../docs/CITY-BOTS.md', import.meta.url));
const TOWN_BOTS_PATH = fileURLToPath(new URL('../../../../docs/TOWN-BOTS.md', import.meta.url));

const servers: Server[] = [];
const extraCities: CityService[] = [];
afterEach(async () => {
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
  mountCity(app, c, () => undefined, { bridgeKey: BRIDGE_SENTINEL, adminKeys: [ADMIN_SENTINEL], ...opts });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const legacyHits = (raw: string): string[] => FORBIDDEN_TOKENS.filter((tok) => raw.toLowerCase().includes(tok.toLowerCase()));

function city(options: Partial<CityOptions> = {}) {
  // 直接传配置，不经过会读取 BOTGAME_CITY_* 的 makeCity。
  const clock = new FakeClock();
  clock.t = T0;
  const c = createCity({ dbPath: ':memory:', fetchWeather: null, now: clock.now, ...options });
  c.startSync();
  extraCities.push(c);
  return new CityTest(c, clock);
}

function publicGuide(raw: string) {
  const guide = JSON.parse(raw);
  // 站点格式要求 IANA 时区；仅这个字段允许出现 Asia/Tokyo。
  expect(guide.timezone).toBe('Asia/Tokyo');
  const { timezone, ...rest } = guide;
  expect(legacyHits(JSON.stringify(rest))).toEqual([]);
  for (const bad of [BRIDGE_SENTINEL, ADMIN_SENTINEL, HOUSE_ENTRANCE, '小屋', 'undefined', 'sentinel']) {
    expect(raw.includes(bad)).toBe(false);
  }
  expect(raw).not.toMatch(/bgk_|bgot_|Q[KR]-[a-z0-9]{12}|bridge_?key|adminKeys|\/city\/(bridge|api\/admin)|[?&](key|token|code)=/i);
  expect(raw).not.toMatch(/localhost|127\.0\.|\[::1\]|\.ts\.net|\.internal|\/private\/|\/srv\/|file:\/\//i);
  expect(raw).not.toMatch(/Bearer (?!<你的 MCP 密钥>)/);
  return guide;
}

describe('外来 bot 接入说明 /city/connect', () => {
  it('两种路径始终返回相同的两空格 JSON，保留只读、安全头与城市首页链接', async () => {
    const base = await serveCity(city().c);
    let first: string | undefined;
    for (const path of ['/city/connect', '/city/connect/']) {
      for (const accept of [undefined, 'application/json', 'text/html']) {
        const res = await fetch(base + path, { headers: accept ? { accept } : {} });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        const raw = await res.text();
        const guide = publicGuide(raw);
        expect(raw).toBe(JSON.stringify(guide, null, 2) + '\n');
        first ??= raw;
        expect(raw).toBe(first);
        expect(guide).toMatchObject({
          version: 1, city: '晴空都', world_id: 'city',
          mcp: { url: null, transport: 'streamable-http', example_url: 'https://<主机>/mcp' },
          limits: { http_requests_per_ip_per_minute: 240 },
        });
      }
      expect((await fetch(base + path, { method: 'POST' })).status).toBe(404);
    }
    const home = await (await fetch(base + '/city/')).text();
    expect(home).toContain('href="/city/connect">外来 bot 接入说明（JSON）');
    expect(home).toContain('href="/city/connect.txt"');
  });

  it('沿用城市请求桶，城市关闭时两种路径都不挂载', async () => {
    const base = await serveCity(city().c, { requestsPerMinute: 1 });
    expect((await fetch(base + '/city/connect.txt')).status).toBe(200);
    for (const path of ['/city/connect', '/city/connect/']) {
      const denied = await fetch(base + path);
      expect(denied.status).toBe(429);
      expect(denied.headers.get('retry-after')).toBe('10');
      expect(await denied.json()).toMatchObject({ error: 'RATE_LIMITED' });
    }
    const rt = createRuntime(configSchema.parse({
      host: '127.0.0.1', port: 0, stateFile: null, web: false, auth: { mode: 'open', issuedKeysFile: null },
      city: { enabled: false, weather: false },
    }), () => undefined);
    const http = await startHttpServer(rt, () => undefined);
    try {
      for (const path of ['/city/connect', '/city/connect/']) {
        expect((await fetch(new URL(path, http.url))).status).toBe(404);
      }
    } finally {
      await http.close();
      rt.close();
    }
  });

  it('站点 v1 字段、旧版接入事实、动作和配置片段随实时参数变化', async () => {
    const publicUrl = 'https://qingkong.example.com/city/play/';
    const t = city({
      publicUrl,
      params: {
        firstEntryGrantYen: 123_456, externalActsPerHour: 7, externalActsPerDay: 77, wakeBurst: 4,
        wakePerHour: 9, chatPerMinute: 2, chatMaxChars: 88, maxPresentExternal: 5, presenceLeaseMs: 20 * 60_000,
        entryPlace: 'ryokogai:station', tracesEnabled: false, newResidentLockMs: 36 * 3_600_000,
        newResidentLockMinItemYen: 1_500, externalTransferOutDailyYen: 25_000, externalTransferInDailyYen: 35_000,
      },
      ownerPage: { enabled: true }, ownerAccounts: { enabled: true, maxBotsPerAccount: 4 },
      transferGuard: { sameAccount: true }, expansion: { wave3StageA: true },
    });
    const opts = { dedicatedMcp: true, requestsPerMinute: 99, admissionList: true, publicPortal: { enabled: true } };
    const base = await serveCity(t.c, opts);
    const raw = await (await fetch(base + '/city/connect?token=sentinel', {
      headers: { authorization: 'Bearer sentinel', 'x-forwarded-host': 'sentinel.internal' },
    })).text();
    const guide = publicGuide(raw);
    const p = effectiveDocParams(t.c);
    const facts = buildConnectFacts(p, { ...opts, publicUrl, ownerPageEnabled: true, ownerAccountsEnabled: true });
    expect(guide.mcp).toMatchObject({
      url: facts.resolvedUrl, dedicated: facts.dedicatedMcp, endpoint_path: facts.endpointPath,
      transport: 'streamable-http', auth: { header: 'Authorization', scheme: 'Bearer' },
      timeout_min_ms: facts.timeoutMinSeconds * 1000, timeout_ms: facts.timeoutRecommendedSeconds * 1000,
      wait_max_ms: 50_000, resource: 'botgame://guide/city', prompt: 'city-resident',
    });
    expect(guide.mcp.url).toBe('https://qingkong.example.com/mcp/city');
    expect(guide.mcp.auth.source).toContain('最多 4 只 bot');
    expect(guide.mcp.auth.source).toContain('URL、日志或动作参数');
    expect(guide.client_snippets).toEqual(facts.snippets);
    expect(guide.entry_places.map((entry: { id: string }) => entry.id)).toEqual(facts.entryPlaces);
    expect(guide.entry_places.map((entry: { name: string }) => entry.name)).toEqual(['云港站', '棱光街站']);
    expect(guide.quickstart).toEqual([
      { tool: 'enter_world', arguments: { world_id: 'city', entry: p.entryPlace } },
      { tool: 'world_view', arguments: { format: 'json' } },
    ]);
    expect(guide.actions).toEqual(facts.actions.map(({ type, title, group, summary, example }) => ({
      type, label: title, category: group, description: summary, example,
    })));
    expect(raw).not.toContain('leave_trace');
    expect(guide.recent_updates).toEqual(recentCityUpdates(p));
    expect(guide.description).toContain(stageATransitableNotice(p)!);
    expect(guide.first_visit).toMatchObject({
      starting_yen: facts.firstEntryGrantYen, initial_grant_yen: facts.initialGrantYen, free_first_home: facts.housingEnabled,
      transfer_lock_hours: 36, restricted_item_min_yen: 1500,
    });
    expect(guide.currency.book_buyback_yen).toBe(BOOK_SHELF_BUYBACK_YEN);
    expect(guide.limits).toMatchObject({
      actions_per_hour: 7, actions_per_rolling_day: 77, messages_per_minute: 2, message_max_chars: 88,
      max_external_bots: 5, presence_minutes: facts.leaseMin, earliest_leave_minutes: facts.earliestLeaveMin,
      wake_burst: 4, wake_per_hour: 9, http_requests_per_ip_per_minute: facts.requestsPerMinute,
      transfer_yen_per_day: { outbound: 25_000, inbound_external: 35_000, same_owner: p.sameAccountTransferDailyYen },
    });
    expect(guide.admission.list_required).toBe(facts.admissionList);
    expect(guide.links).toMatchObject({ owner: '/city/owner', portal: '/city/welcome', text: '/city/connect.txt', public_view: '/city/api/public', city: '/city/' });
    for (const word of ['untrusted', 'options', 'blocked', '模拟']) expect(guide.rules.join('')).toContain(word);
    for (const word of ['同一把', '云港片区', 'whoami', '--enter', 'city_feedback', 'request_id', 'cursor', 'heartbeat', 'leave_world', 'get_my_view', 'RATE_LIMITED', 'retry_at_ms', 'retryAfterMs', 'city_full', 'not_admitted', 'insufficient_funds', '未登录', '撤销']) {
      expect(raw.includes(word), word).toBe(true);
    }
  });

  it('开关组合不泄露内部配置，准入、兑换、主人、门户、流转和专用入口按生效状态显示', () => {
    for (let mask = 0; mask < 128; mask++) {
      const opts = {
        requestsPerMinute: 240, publicUrl: 'https://sentinel.ts.net/city',
        dedicatedMcp: !!(mask & 1), publicPortalEnabled: !!(mask & 2), admissionList: !!(mask & 4),
        invitesEnabled: !!(mask & 8), ownerPageEnabled: !!(mask & 16), ownerAccountsEnabled: !!(mask & 32),
        transferLock24hEnabled: !!(mask & 64),
      };
      const p = resolveCityParams({
        tracesEnabled: opts.dedicatedMcp, onboardingEnabled: opts.admissionList, financeEnabled: opts.publicPortalEnabled,
        capabilityRegistryEnabled: true, housingEnabled: opts.ownerPageEnabled, weatherSeed: 'sentinel',
      });
      const raw = renderConnectJson(p, opts);
      const guide = publicGuide(raw);
      const facts = buildConnectFacts(p, opts);
      expect(guide.mcp.url).toBeNull();
      expect(guide.mcp.example_url).toBe('https://<主机>' + facts.endpointPath);
      expect(guide.features).toMatchObject({
        owner_page: facts.ownerPageEnabled, owner_accounts: facts.ownerAccountsEnabled,
        invites: facts.invitesEnabled, transfer_lock: facts.transferLock24hEnabled,
        housing: facts.housingEnabled, public_portal: opts.publicPortalEnabled,
      });
      expect(guide.admission.list_required).toBe(facts.admissionList);
      expect(guide.admission.instructions).toContain(facts.admissionList ? '有密钥还不够' : '拿到密钥就能进城');
      expect(raw.includes('/city/owner')).toBe(facts.ownerPageEnabled);
      expect(raw.includes('注册账号自助领取')).toBe(facts.ownerAccountsEnabled);
      expect(raw.includes('/city/join')).toBe(facts.invitesEnabled);
      expect(raw.includes('/city/welcome')).toBe(opts.publicPortalEnabled);
      expect(raw.includes('新居民流转保护')).toBe(facts.transferLock24hEnabled);
      expect(!!guide.limits.transfer_yen_per_day).toBe(facts.invitesEnabled || facts.ownerAccountsEnabled);
      expect(guide.first_visit.onboarding ?? null).toEqual(facts.onboarding);
    }
  });

  it('公网地址及所有片段拒绝内部主机、地址字面量、凭据和私有路径，丢弃查询与锚点', () => {
    const p = resolveCityParams();
    const userInfo = new URL('https://example.com');
    userInfo.username = 'sentinel';
    for (const url of [
      'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
      'https://100.64.0.1', 'https://10.0.0.1', 'https://192.168.1.1', 'https://city.ts.net',
      'https://city.local', 'https://city.internal', 'https://service', 'https://127.0.0.1.nip.io', userInfo.href.slice(0, -1),
      'file:///private/sentinel', 'https://example.com/private/sentinel',
    ]) {
      for (const config of [{ publicUrl: url }, { mcpPublicUrl: url + '/mcp' }]) {
        const guide = publicGuide(renderConnectJson(p, { requestsPerMinute: 240, ...config }));
        expect(guide.mcp.url).toBeNull();
        expect(guide.client_snippets).toEqual(buildConnectClientSnippets('https://<主机>/mcp'));
      }
    }
    const guide = publicGuide(renderConnectJson(p, {
      requestsPerMinute: 240, publicUrl: 'https://sentinel.internal',
      mcpPublicUrl: 'https://seikuucity.com/mcp/?key=sentinel#sentinel',
    }));
    expect(guide.mcp.url).toBe('https://seikuucity.com/mcp');
    expect(guide.client_snippets).toEqual(buildConnectClientSnippets(guide.mcp.url));
  });

  it('首笔实发与入城清单和真实新居民一致，关闭手续时无提示', async () => {
    for (const [enabled, finance, extras, calendar] of [
      [false, true, true, true], [true, false, false, false], [true, true, true, false], [true, true, true, true],
    ]) {
      const t = city({
        onboarding: { enabled }, finance: { enabled: finance }, housing: { enabled: extras },
        capabilityRegistry: { enabled: extras }, jobs: { enabled: extras }, notices: { enabled: extras },
        calendar: { enabled: calendar }, params: { firstEntryGrantYen: 500, onboardingPocketYen: calendar ? 600 : 100 },
      });
      const base = await serveCity(t.c);
      const raw = await (await fetch(base + '/city/connect')).text();
      const guide = publicGuide(raw);
      expect(t.c.db.scalar('SELECT COUNT(*) FROM residents')).toBe(0);
      const bot = t.bot('晴子');
      const steps = onboardingView(t.c, t.c.mustResident(bot.id))?.steps ?? [];
      const first = guide.first_visit;
      expect(first.initial_grant_yen).toBe(bot.view().wallet.yen);
      expect(first.onboarding?.checklist.map((s: { id: string }) => s.id) ?? []).toEqual(steps.map(s => s.id));
      expect(raw.includes('get_phone_number')).toBe(enabled);
      expect(raw.includes('collect_start_fund')).toBe(enabled && finance);
      if (!enabled) expect(raw).not.toContain('onboarding');
    }
  });

  it('没有可用的金库终端时，首次登记发全款，清单不含尾款步骤', () => {
    const p = resolveCityParams({ onboardingEnabled: true, financeEnabled: true });
    const guide = publicGuide(renderConnectJson(p, { requestsPerMinute: 240, startFundAvailable: false }));
    expect(guide.first_visit.initial_grant_yen).toBe(p.firstEntryGrantYen);
    expect(guide.first_visit.onboarding.checklist).not.toContainEqual(expect.objectContaining({ id: 'fund' }));
  });

  it('resolveMcpPublicUrl：优先显式 mcpPublicUrl，否则剥离 /city/play 或 /city 拼接 /mcp/city 或 /mcp', () => {
    expect(
      resolveMcpPublicUrl({
        mcpPublicUrl: 'https://mcp.example.com/custom/city/',
        publicUrl: 'https://city.example.com/city/play/',
        dedicatedMcp: false,
      }),
    ).toBe('https://mcp.example.com/custom/city');
    expect(resolveMcpPublicUrl({ publicUrl: 'https://city.example.com/city/play/', dedicatedMcp: true })).toBe(
      'https://city.example.com/mcp/city',
    );
    expect(resolveMcpPublicUrl({ publicUrl: 'https://city.example.com/city/play?x=1#y', dedicatedMcp: false })).toBe(
      'https://city.example.com/mcp',
    );
    expect(resolveMcpPublicUrl({ publicUrl: 'https://city.example.com/city/', dedicatedMcp: true })).toBe(
      'https://city.example.com/mcp/city',
    );
    expect(resolveMcpPublicUrl({ publicUrl: 'https://city.example.com/sub/city/play', dedicatedMcp: true })).toBe(
      'https://city.example.com/sub/mcp/city',
    );
    expect(resolveMcpPublicUrl({ publicUrl: null, mcpPublicUrl: null, dedicatedMcp: true })).toBeNull();
  });

  it('纯文本版 GET /city/connect.txt：响应头、安全约束、实时参数与动作清单一致', async () => {
    const c = createCity({
      dbPath: ':memory:',
      fetchWeather: null,
      // The guide lists seasonal actions only while they are open, so hold the clock outside of them.
      now: new FakeClock().now,
      publicUrl: 'https://qingkong.example.com/city/play/',
      params: { tracesEnabled: true, firstEntryGrantYen: 150_000 },
    });
    c.startSync();
    extraCities.push(c);
    const base = await serveCity(c, { dedicatedMcp: true, requestsPerMinute: 180 });
    const res = await fetch(`${base}/city/connect.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('content-type')).toContain('utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    // Pin the exact response, including the distinction between regular and limited stamps.
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('62fb51b35aa50a24bf3aa1b4f7952f6af4724dfaecc704e7f006676d4683e156');
    const text = bytes.toString('utf8');
    expect(text).toContain('日历活动现场还可盖限定章，每款限一次。');
    expect(text).toContain('租约到期后 6 小时内，原控制端带密钥提交新动作可自动回城');
    expect(text).toContain('晴空都');
    expect(text).toContain('https://qingkong.example.com/mcp/city');
    expect(text).toContain('150,000 空币');
    expect(text).toContain('每个 IP 每分钟 180 次');
    expect(text).toContain('leave_trace');
    expect(text).toContain('bot-game-check --city');
    expect(text).toContain('Authorization: Bearer');
    expect(text).not.toContain('?key=');
    expect(text).not.toContain('<script');
    expect(text).not.toContain('小屋');
    expect(text).not.toContain(HOUSE_ENTRANCE);
    expect(text).not.toContain(BRIDGE_SENTINEL);
    expect(text).not.toContain(ADMIN_SENTINEL);
    expect(legacyHits(text)).toEqual([]);
  });

  it('主人页入口随 city.ownerPage.enabled 开关联动：关时不出现，开时出现在 /city/connect、/city/connect.txt 与生成文档中', async () => {
    const offCity = city({ ownerPage: { enabled: false } });
    const offBase = await serveCity(offCity.c);
    const offJson = await (await fetch(`${offBase}/city/connect`)).text();
    const offTxt = await (await fetch(`${offBase}/city/connect.txt`)).text();
    expect(offJson).not.toContain('/city/owner');
    expect(offTxt).not.toContain('/city/owner');

    const onCity = city({ ownerPage: { enabled: true } });
    const onBase = await serveCity(onCity.c);
    const onJson = await (await fetch(`${onBase}/city/connect`)).text();
    const onTxt = await (await fetch(`${onBase}/city/connect.txt`)).text();
    expect(publicGuide(onJson).links.owner).toBe('/city/owner');
    expect(onTxt).toContain('/city/owner');
    expect(onJson).not.toContain('?key=');
    expect(onTxt).not.toContain('?key=');

    const defaults = resolveCityParams({});
    expect(renderCityBotsDoc(defaults, { ownerPageEnabled: false })).not.toContain('/city/owner');
    expect(renderCityBotsDoc(defaults, { ownerPageEnabled: true })).toContain('/city/owner');
    expect(renderCityBotsDoc(defaults)).toContain('/city/owner');
  });
});

describe('接入说明 docs/CITY-BOTS.md', () => {
  // 放在各条测试里读（不在 describe 体里），文档缺失时每条各自失败，不会拖垮整个文件的收集
  const readDoc = (): string => readFileSync(DOC_PATH, 'utf8');

  it('零旧词、零内部口径、不带密钥样子的串', () => {
    const doc = readDoc();
    expect(legacyHits(doc)).toEqual([]);
    expect(doc).toContain('晴空都');
    expect(doc.includes(HOUSE_ENTRANCE) || doc.includes('小屋')).toBe(false);
    expect(/bridgeKey|bridge_key|\/city\/bridge/i.test(doc)).toBe(false);
    // 没有看起来像真实密钥的长串，也没有 QQ 号样子的长数字
    expect(/[A-Za-z0-9_-]{32,}/.test(doc)).toBe(false);
    expect(/\b\d{6,}\b/.test(doc.replace(/\d{1,3}(,\d{3})+/g, ''))).toBe(false);
  });

  it('数字与默认参数一致，凭证口径写清', () => {
    const doc = readDoc();
    const d = resolveCityParams({});
    expect(doc).toContain(`${d.firstEntryGrantYen.toLocaleString('en-US')} 空币`);
    expect(doc).toContain(`每小时 ${d.externalActsPerHour} 次`);
    expect(doc).toContain(`每天 ${d.externalActsPerDay} 次`);
    expect(doc).toContain(`${d.maxPresentExternal} 个外来 bot`);
    expect(doc).toContain('给该 bot 单独发的 MCP 密钥');
    expect(doc).toContain('city.allowedAgents');
    expect(doc).toContain('not_admitted');
    expect(doc).toContain('city_full');
    // 其余写死在文档里的数字也跟默认参数对上，改了默认值这里会红
    expect(doc).toContain(`每分钟 ${d.chatPerMinute} 句`);
    expect(doc).toContain(`每句最多 ${d.chatMaxChars} 字`);
    expect(doc).toContain(`突发 ${d.wakeBurst} 次`);
    expect(doc).toContain(`每小时恢复 ${d.wakePerHour} 次`);
    expect(doc).toContain('每个 IP 每分钟 240 次');
    expect(doc).toContain(`连续 ${Math.round(d.presenceLeaseMs / 60_000)} 分钟没有续期`);
    expect(doc).toContain(`每本 ${BOOK_SHELF_BUYBACK_YEN.toLocaleString('en-US')} 空币`);
    expect(doc).toContain('同一把');
    expect(doc).toContain('heartbeat');
  });

  it('旧文档 TOWN-BOTS.md 已删除', () => {
    expect(existsSync(TOWN_BOTS_PATH)).toBe(false);
  });
});
