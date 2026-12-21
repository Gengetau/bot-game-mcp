/**
 * 晴空都 V2.4 主人页（/city/owner 与 /city/api/owner/*）完整回归与安全红线测试：
 *  1. 开关门控（city.ownerPage.enabled 默认关 → 新路由 404，不影响既有行为）；
 *  2. 静态页面、安全响应头与纯文本节点防 XSS 静态审计；
 *  3. 同源校验（Origin / Sec-Fetch-Site）、登录/登出、Cookie 属性（HttpOnly/Secure/SameSite=Strict/Path=/city/7 天）、
 *     未入城 bot 先登录再入城自动关联；
 *  4. 按 IP 限流（10 次/分，采信可信反代 X-Forwarded-For 右侧非私网 IP）与连续失败锁定（10 次锁 15 分钟）；
 *  5. 只读令牌（owner_token）：生成、轮换、作废、只显示一次、严格只读权限边界（仅 /now 和 /notify）；
 *  6. 会话隔离与禁止代行动作（city_owner_session 与 city_session 互相隔离，只读不续期不清漏唤醒）；
 *  7. 主人页内容（口径 = world_view：现状、位置、钱包与流水、物品与储物柜、住处与门牌、活动、最近动作含 reason/fix、
 *     最近听到的话严格按 chat_audience、车站印章帐）与 /notify?cursor= 增量游标、分页与 resync；
 *  8. 跨居民隔离、室友（origin=house / city.house[].qqIds）与真人（origin=human）一律拒绝；
 *  9. 全栈 runtime 端到端：MCP 密钥作废/轮换联动失效、零新增 MCP 工具/参数、密钥与令牌不落库/不进日志/不回显。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  HOUSE_ENTRANCE,
  OWNER_LOGIN_LOCKOUT_MS,
  OWNER_LOGIN_MAX_CONSECUTIVE_FAILURES,
  OWNER_LOGIN_RATE_LIMIT,
  OWNER_LOGIN_RATE_WINDOW_MS,
  OWNER_SESSION_COOKIE,
  OWNER_TOKEN_PREFIX,
  SHOPS,
  cityCommand,
  cityPrincipal,
  enterCity,
  issueCityTicket,
  leaveCity,
  ledger,
  purseOf,
  revokeOwnerCredentialsForIdentity,
  type CityService,
} from '../../src/city/index.js';
import { configSchema } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { startHttpServer } from '../../src/server/http.js';
import { createRuntime } from '../../src/server/runtime.js';
import { HOUR, KISSA, MIN, T0, makeCity, rejects, type CityTest, type CityTestOpts } from './helpers.js';

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const OWNER_JS_PATH = fileURLToPath(new URL('../../city/owner.js', import.meta.url));

const KEY_A = 'bgk_test_owner_bot_a_0123456789abcd';
const KEY_B = 'bgk_test_owner_bot_b_0123456789abcd';
const KEY_UNENTERED = 'bgk_test_owner_bot_u_0123456789abcd';
const KEY_HOUSE_NIA = 'bgk_test_owner_house_nia_0123456789';
const KEY_HUMAN = 'bgk_test_owner_human_0123456789abcd';
const KEY_ADMIN = 'bgk_test_owner_admin_0123456789abcd';
const KEY_BRIDGE = 'bridge_test_owner_secret_0123456789';
const ADMIN_ACTOR: Identity = { id: 'admin', name: '测试管理员', admin: true };

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await Promise.resolve(fn()).catch(() => undefined);
  }
});

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeAuth(issuedKeysFile: string | null = null): { auth: Authenticator; manager: GameManager } {
  const manager = new GameManager({
    registry: createRegistry(),
    rng: new SeededRng('v2-4-owner-page'),
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: [KEY_ADMIN],
      agents: [
        { key: KEY_A, id: '7101', name: '旅人甲' },
        { key: KEY_B, id: '7102', name: '旅人乙' },
        { key: KEY_UNENTERED, id: '7103', name: '未入城小旅' },
        { key: KEY_HOUSE_NIA, id: '3001', name: '妮娅' },
        { key: KEY_HUMAN, id: '7199', name: '真人访客' },
      ],
      issuedKeysFile,
    },
    manager,
  );
  return { auth, manager };
}

async function mountTestServer(opts: {
  cityOpts?: CityTestOpts;
  httpOpts?: Partial<CityHttpOptions>;
  issuedKeysFile?: string | null;
} = {}) {
  const t: CityTest = makeCity({
    at: T0,
    ownerPage: { enabled: true },
    capabilityRegistry: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
    activities: { enabled: true },
    ...opts.cityOpts,
  });
  cleanups.push(() => t.c.close());

  const { auth } = makeAuth(opts.issuedKeysFile ?? null);
  auth.onKeyInvalidated((id) => revokeOwnerCredentialsForIdentity(t.c, id));

  const logs: string[] = [];
  const app = express();
  mountCity(app, t.c, (m) => logs.push(m), {
    bridgeKey: KEY_BRIDGE,
    adminKeys: [KEY_ADMIN],
    ownerAuth: auth,
    requestsPerMinute: 1000,
    ...opts.httpOpts,
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const sameOriginHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    origin: base,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    ...extra,
  });

  return { t, auth, logs, base, sameOriginHeaders };
}

function extractCookiePair(setCookie: string | null, name: string): { pair: string; value: string } {
  expect(setCookie, `缺少 Set-Cookie(${name})`).toBeTruthy();
  const raw = String(setCookie);
  const m = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(raw);
  expect(m, `Set-Cookie 中找不到 ${name}`).toBeTruthy();
  const value = decodeURIComponent(m![1]!);
  return { pair: `${name}=${m![1]!}`, value };
}

async function loginOwner(
  base: string,
  key: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ res: Response; body: any; setCookie: string | null; cookiePair: string; sessionToken: string }> {
  const res = await fetch(`${base}/city/api/owner/login`, {
    method: 'POST',
    headers: {
      origin: base,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify({ key }),
  });
  const setCookie = res.headers.get('set-cookie');
  const body = await res.json() as any;
  if (res.status === 200) {
    const { pair, value } = extractCookiePair(setCookie, OWNER_SESSION_COOKIE);
    return { res, body, setCookie, cookiePair: pair, sessionToken: value };
  }
  return { res, body, setCookie, cookiePair: '', sessionToken: '' };
}

function enterExternalBot(c: CityService, id: string, name: string, opts: { bio?: string; entry?: string } = {}) {
  const principal = cityPrincipal(c, { id, name });
  return enterCity(c, principal, { name, ...(opts.bio ? { bio: opts.bio } : {}), ...(opts.entry ? { entry: opts.entry } : {}) });
}

// ───────────────────────── 1. 开关门控（默认关 → 404） ─────────────────────────

describe('V2.4 主人页 1：开关门控（city.ownerPage.enabled 默认关）', () => {
  it('默认关时所有 /city/owner* 与 /city/api/owner/* 路由均返回 404，且不写 owner_action_log', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer({
      cityOpts: { ownerPage: { enabled: false } },
    });
    expect(t.c.ownerPageEnabled).toBe(false);
    expect(t.c.ownerPageEffective).toBe(false);

    for (const path of ['/city/owner', '/city/owner/', '/city/owner/owner.js', '/city/owner/owner.css', '/city/owner/icon.svg']) {
      expect((await fetch(`${base}${path}`)).status, `GET ${path}`).toBe(404);
    }

    const apiChecks: Array<[string, string, string?]> = [
      ['POST', '/city/api/owner/login', JSON.stringify({ key: KEY_A })],
      ['POST', '/city/api/owner/logout', '{}'],
      ['GET', '/city/api/owner/session'],
      ['GET', '/city/api/owner/view'],
      ['GET', '/city/api/owner/now'],
      ['GET', '/city/api/owner/notify'],
      ['GET', '/city/api/owner/token'],
      ['POST', '/city/api/owner/token', '{}'],
      ['DELETE', '/city/api/owner/token'],
      ['POST', '/city/api/owner/token/revoke', '{}'],
    ];
    for (const [method, path, body] of apiChecks) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: body !== undefined ? sameOriginHeaders() : { origin: base, 'sec-fetch-site': 'same-origin' },
        ...(body !== undefined ? { body } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }

    // 关开关时正常执行外部 bot 动作不写 owner_action_log
    const entered = enterExternalBot(t.c, '7101', '旅人甲');
    cityCommand(t.c, entered.resident.resident_id, 'req-off-1', { type: 'say', text: '关开关说话' });
    expect(t.c.db.scalar('SELECT COUNT(*) FROM owner_action_log')).toBe(0);
  });
});

// ───────────────────────── 2. 静态页面、安全头与纯文本防 XSS ─────────────────────────

describe('V2.4 主人页 2：页面静态资源、安全头、禁 URL 传参、纯文本防 XSS 审计', () => {
  it('两种主人页保留脚本使用的控件和表单字段，并通过原样式表加载官网主题', async () => {
    const { base } = await mountTestServer({
      cityOpts: { ownerPage: { enabled: true }, ownerAccounts: { enabled: true } },
    });
    const get = async (file: string) => {
      const response = await fetch(`${base}/city/owner/${file}`);
      expect(response.status, file).toBe(200);
      return response.text();
    };
    const accounts = await get('owner-accounts.html');
    const keyOnly = await get('owner.html');
    const script = await get('owner.js');
    const css = await get('owner.css');
    for (const token of ['ink', 'blue', 'sub', 'sky', 'gold']) {
      expect(css).toMatch(new RegExp(`--${token}:\\s*#[0-9a-f]{6}`, 'i'));
    }

    // 除直接查找外，还要覆盖标签页定义、改密参数和三组拼接出来的邮箱验证控件。
    const ids = new Set<string>();
    for (const match of script.matchAll(/(?:byId|maybeById|input|getElementById)\(['"]([^'"]+)['"]|(?:tab|panel): ['"]([^'"]+)['"]/g)) {
      ids.add((match[1] ?? match[2])!);
    }
    for (const call of script.matchAll(/wirePasswordForm\(([^)]+)\)/g)) {
      for (const arg of call[1]!.matchAll(/'([^']+)'/g)) ids.add(arg[1]!);
    }
    for (const [, key] of script.matchAll(/bindVerification\('([^']+)'/g)) {
      ids.add(key === 'reg' ? 'account-register-form' : `${key}-start`);
      for (const suffix of ['verify', 'target', 'code', 'email', 'back', 'resend']) ids.add(`${key}-${suffix}`);
    }

    for (const html of [accounts, keyOnly]) {
      expect(html).toContain('href="/"');
      expect(html).toContain('href="/city/owner/owner.css"');
      const markupIds = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
      expect(new Set(markupIds).size).toBe(markupIds.length);
      for (const [, ref] of html.matchAll(/(?:for|aria-controls|aria-labelledby)="([^"]+)"/g)) {
        expect(markupIds).toContain(ref);
      }
      // 举报只在纯密钥模板，账号、发放密钥和切换面板的控件只在三入口模板。
      const accountOnly = /^(account|acct|back|bind|change|claim|cp|dashboard-account|dashboard-bot|email|force|forgot|issue|issued|panel|referral|reg|reset|snippet|tab)(-|$)/;
      for (const id of ids) {
        if (html === keyOnly ? accountOnly.test(id) : id.startsWith('report-')) continue;
        expect(markupIds).toContain(id);
      }
      // 脚本按 id 读值；另外锁定两个模板中所有带 name 的字段。
      const names = [...html.matchAll(/<(?:input|select)\b[^>]*\bname="([^"]+)"/g)].map(m => m[1]);
      expect(names).toEqual(html === keyOnly
        ? ['key', 'target_kind', 'target_id', 'reason_code', 'reason_text', 'name']
        : ['username', 'password', 'username', 'password', 'confirm_password', 'key', 'name', 'bio', 'key', 'name']);
    }
  });

  it('GET /city/owner 与资源返回正确安全头；?key= 被拒绝 400；owner.js 零 innerHTML 拼接', async () => {
    const { base } = await mountTestServer();

    const htmlRes = await fetch(`${base}/city/owner`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(htmlRes.headers.get('cache-control')).toBe('no-store');
    expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(htmlRes.headers.get('referrer-policy')).toBe('no-referrer');
    const csp = htmlRes.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");

    expect((await fetch(`${base}/city/owner/`)).status).toBe(200);
    expect((await fetch(`${base}/city/owner/owner.js`)).status).toBe(200);
    expect((await fetch(`${base}/city/owner/owner.css`)).status).toBe(200);
    expect((await fetch(`${base}/city/owner/icon.svg`)).status).toBe(200);
    expect((await fetch(`${base}/city/owner/not-exist.js`)).status).toBe(404);

    // 密钥禁止出现在网址参数里
    expect((await fetch(`${base}/city/owner?key=${KEY_A}`)).status).toBe(400);
    expect((await fetch(`${base}/city/api/owner/now?key=${KEY_A}`)).status).toBe(400);
    expect((await fetch(`${base}/city/api/owner/login?key=${KEY_A}`, { method: 'POST' })).status).toBe(400);

    // 静态扫描前端可执行代码（去注释后）：绝不使用危险 HTML 写入或本地持久化存储凭据
    const ownerJsCode = readFileSync(OWNER_JS_PATH, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    for (const forbidden of [
      'innerHTML',
      'outerHTML',
      'insertAdjacentHTML',
      'document.write',
      'eval(',
      'new Function',
      'localStorage',
      'sessionStorage',
    ]) {
      expect(ownerJsCode.includes(forbidden), `owner.js 代码不应出现 ${forbidden}`).toBe(false);
    }
  });
});

// ───────────────────────── 3. 同源校验、登录/登出、Cookie 属性、未入城自动关联 ─────────────────────────

describe('V2.4 主人页 3：同源校验、Cookie 属性、7 天过期、登出与未入城 bot 流程', () => {
  it('POST /login 严格校验同源（Origin / Sec-Fetch-Site）与 Content-Type', async () => {
    const { base } = await mountTestServer();

    // 缺少 Content-Type: application/json → 400
    const noJson = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: { origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' },
      body: JSON.stringify({ key: KEY_A }),
    });
    expect(noJson.status).toBe(400);

    // Origin 与 Sec-Fetch-Site 全缺 → 403
    const noOrigin = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: KEY_A }),
    });
    expect(noOrigin.status).toBe(403);
    expect((await noOrigin.json() as any).reason).toBe('cross_origin');

    // Origin 不匹配 → 403
    const badOrigin = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ key: KEY_A }),
    });
    expect(badOrigin.status).toBe(403);

    // Origin: null → 403
    const nullOrigin = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: { origin: 'null', 'content-type': 'application/json' },
      body: JSON.stringify({ key: KEY_A }),
    });
    expect(nullOrigin.status).toBe(403);

    // Sec-Fetch-Site: cross-site / same-site → 403
    for (const site of ['cross-site', 'same-site']) {
      const res = await fetch(`${base}/city/api/owner/login`, {
        method: 'POST',
        headers: { origin: base, 'sec-fetch-site': site, 'content-type': 'application/json' },
        body: JSON.stringify({ key: KEY_A }),
      });
      expect(res.status, `Sec-Fetch-Site: ${site}`).toBe(403);
    }

    // HTTPS 反代下拒绝 http Origin 降级 → 403
    const downgrade = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: {
        origin: base,
        'sec-fetch-site': 'same-origin',
        'x-forwarded-proto': 'https',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ key: KEY_A }),
    });
    expect(downgrade.status).toBe(403);
  });

  it('登录签发严格 Cookie 属性（HttpOnly/Secure/SameSite=Strict/Path=/city/7 天）、支持登出与 7 天过期', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer();
    enterExternalBot(t.c, '7101', '旅人甲');

    const { res, body, setCookie, cookiePair } = await loginOwner(base, KEY_A);
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.identity).toEqual({ id: '7101', name: '旅人甲' });
    expect(body.resident).toMatchObject({ name: '旅人甲', in_city: true });

    // Cookie 属性完整核对
    const cookieStr = String(setCookie);
    expect(cookieStr).toContain(`${OWNER_SESSION_COOKIE}=`);
    expect(cookieStr).toMatch(/;\s*HttpOnly\b/i);
    expect(cookieStr).toMatch(/;\s*Secure\b/i);
    expect(cookieStr).toMatch(/;\s*SameSite=Strict\b/i);
    expect(cookieStr).toMatch(/;\s*Path=\/city(?:;|$)/i);
    expect(cookieStr).toMatch(/;\s*Max-Age=604800\b/i);

    // /session 识别已登录
    const s1 = await (await fetch(`${base}/city/api/owner/session`, { headers: { cookie: cookiePair } })).json() as any;
    expect(s1.logged_in).toBe(true);
    expect(s1.identity.id).toBe('7101');

    // 登出需要同源，登出后清 Cookie 且旧 Cookie 重放返回 401
    const badLogout = await fetch(`${base}/city/api/owner/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookiePair },
      body: '{}',
    });
    expect(badLogout.status).toBe(403);

    const logoutRes = await fetch(`${base}/city/api/owner/logout`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie: cookiePair }),
      body: '{}',
    });
    expect(logoutRes.status).toBe(200);
    expect(String(logoutRes.headers.get('set-cookie'))).toMatch(/Max-Age=0/);

    expect((await fetch(`${base}/city/api/owner/view`, { headers: { cookie: cookiePair } })).status).toBe(401);
    const sAfterLogout = await (await fetch(`${base}/city/api/owner/session`, { headers: { cookie: cookiePair } })).json() as any;
    expect(sAfterLogout).toEqual({ logged_in: false });

    // 重新登录后推进时钟超过 7 天 → 会话自动过期
    const login2 = await loginOwner(base, KEY_A);
    expect(login2.res.status).toBe(200);
    t.clock.advance(7 * 24 * HOUR + 1000);
    expect((await fetch(`${base}/city/api/owner/view`, { headers: { cookie: login2.cookiePair } })).status).toBe(401);
    const sExpired = await (await fetch(`${base}/city/api/owner/session`, { headers: { cookie: login2.cookiePair } })).json() as any;
    expect(sExpired).toEqual({ logged_in: false });
  });

  it('尚未入城的外来 bot 允许先登录并生成只读令牌（绝不建档发钱）；入城后会话与令牌自动关联', async () => {
    const dir = makeTmpDir('owner-unentered-');
    const issuedFile = join(dir, 'issued-keys.json');
    const { t, auth, base, sameOriginHeaders } = await mountTestServer({ issuedKeysFile: issuedFile });

    // 动态签发的密钥同样能登录
    const issued = auth.issueKey(ADMIN_ACTOR, { id: '7188', name: '新来小旅', scope: 'city' });
    const countBefore = t.c.db.scalar('SELECT COUNT(*) FROM residents');

    const { res, body, cookiePair } = await loginOwner(base, issued.key);
    expect(res.status).toBe(200);
    expect(body.resident).toBeNull();
    expect(t.c.db.scalar('SELECT COUNT(*) FROM residents')).toBe(countBefore);

    const viewBefore = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: cookiePair } })).json() as any;
    expect(viewBefore.entered).toBe(false);
    expect(viewBefore.resident).toBeNull();
    expect(viewBefore.status_line).toContain('尚未进入晴空都');

    // 未入城前即可生成只读令牌
    const tokRes = await (
      await fetch(`${base}/city/api/owner/token`, {
        method: 'POST',
        headers: sameOriginHeaders({ cookie: cookiePair }),
        body: '{}',
      })
    ).json() as any;
    expect(tokRes.ok).toBe(true);
    expect(tokRes.token.startsWith(OWNER_TOKEN_PREFIX)).toBe(true);

    const nowBefore = await (
      await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${tokRes.token}` } })
    ).json() as any;
    expect(nowBefore.entered).toBe(false);

    // 之后该 bot 首次调用 enter_world 入城 → 已有会话与只读令牌无需重新登录即自动关联
    enterExternalBot(t.c, '7188', '新来小旅');
    const nowAfter = await (
      await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${tokRes.token}` } })
    ).json() as any;
    expect(nowAfter.entered).toBe(true);
    expect(nowAfter.resident.name).toBe('新来小旅');
    expect(nowAfter.wallet.yen).toBeGreaterThan(0);

    const viewAfter = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: cookiePair } })).json() as any;
    expect(viewAfter.entered).toBe(true);
    expect(viewAfter.resident.name).toBe('新来小旅');
  });
});

// ───────────────────────── 4. 按 IP 限流（10 次/分）与连续失败锁定（10 次锁 15 分钟） ─────────────────────────

describe('V2.4 主人页 4：按 IP 限流与连续失败锁定（X-Forwarded-For）', () => {
  it('每 IP 每分钟 10 次限流、抵抗左侧伪造 XFF、不同 IP 互不干扰、1 分钟后恢复', async () => {
    const { t, base } = await mountTestServer();

    // 同一真实公网 IP 即使不断变换左侧伪造 IP，依然命中同一桶
    for (let i = 0; i < OWNER_LOGIN_RATE_LIMIT; i++) {
      const { res } = await loginOwner(base, KEY_A, {
        'x-forwarded-for': `198.51.100.${i + 1}, 203.0.113.10`,
      });
      expect(res.status, `attempt #${i + 1}`).toBe(200);
    }

    // 第 11 次触发 429 限流
    const limited = await loginOwner(base, KEY_A, { 'x-forwarded-for': '203.0.113.10' });
    expect(limited.res.status).toBe(429);
    expect(limited.body.reason).toBe('owner_login_rate_limited');

    // 另一个公网 IP 不受影响
    const otherIp = await loginOwner(base, KEY_A, { 'x-forwarded-for': '203.0.113.11' });
    expect(otherIp.res.status).toBe(200);

    // 推进时钟超过 1 分钟 → 限流解除
    t.clock.advance(OWNER_LOGIN_RATE_WINDOW_MS + 1000);
    const recovered = await loginOwner(base, KEY_A, { 'x-forwarded-for': '203.0.113.10' });
    expect(recovered.res.status).toBe(200);
  });

  it('连续失败 10 次锁定 15 分钟（锁定期内正确密钥也拒）；成功登录清零连错计数；admin/bridge 密钥也判错', async () => {
    const { t, base } = await mountTestServer();
    const ipHeader = { 'x-forwarded-for': '203.0.113.42' };

    // 9 次失败 + 1 次成功 → 连错计数清零，不触发锁定
    for (let i = 0; i < OWNER_LOGIN_MAX_CONSECUTIVE_FAILURES - 1; i++) {
      const badKey = i === 0 ? KEY_ADMIN : i === 1 ? KEY_BRIDGE : `bgk_wrong_key_${i}_0123456789`;
      const fail = await loginOwner(base, badKey, ipHeader);
      expect(fail.res.status).toBe(401);
    }
    const resetOk = await loginOwner(base, KEY_A, ipHeader);
    expect(resetOk.res.status).toBe(200);

    // 推进过 1 分钟限流窗后，跨两分钟累计连续 10 次失败 → 触发 15 分钟锁定
    t.clock.advance(2 * MIN);
    for (let i = 0; i < 5; i++) {
      expect((await loginOwner(base, `bgk_bad_a_${i}_0123456789`, ipHeader)).res.status).toBe(401);
    }
    t.clock.advance(2 * MIN);
    for (let i = 0; i < 5; i++) {
      expect((await loginOwner(base, `bgk_bad_b_${i}_0123456789`, ipHeader)).res.status).toBe(401);
    }

    // 锁定期内即使换用正确密钥也返回 429 owner_login_locked
    const lockedTry = await loginOwner(base, KEY_A, ipHeader);
    expect(lockedTry.res.status).toBe(429);
    expect(lockedTry.body.reason).toBe('owner_login_locked');

    // 推进 14 分钟仍在锁定期内
    t.clock.advance(OWNER_LOGIN_LOCKOUT_MS - MIN);
    expect((await loginOwner(base, KEY_A, ipHeader)).res.status).toBe(429);

    // 超过 15 分钟自动解锁
    t.clock.advance(MIN + 1000);
    expect((await loginOwner(base, KEY_A, ipHeader)).res.status).toBe(200);
  });
});

// ───────────────────────── 5. 只读令牌生成、轮换、作废与权限边界 ─────────────────────────

describe('V2.4 主人页 5：只读令牌（owner_token）全生命周期与严格只读权限边界', () => {
  it('生成仅显一次、只允许 Bearer 调 /now 与 /notify、轮换旧失效、作废即失效、拒绝原 MCP 密钥', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer();
    enterExternalBot(t.c, '7101', '旅人甲');
    const { cookiePair } = await loginOwner(base, KEY_A);

    // 初始无令牌
    const meta0 = await (await fetch(`${base}/city/api/owner/token`, { headers: { cookie: cookiePair } })).json() as any;
    expect(meta0).toEqual({ has_token: false, created_at_ms: null });

    // 生成令牌（仅这次返回明文）
    const gen1 = await (
      await fetch(`${base}/city/api/owner/token`, {
        method: 'POST',
        headers: sameOriginHeaders({ cookie: cookiePair }),
        body: '{}',
      })
    ).json() as any;
    expect(gen1.ok).toBe(true);
    expect(gen1.rotated).toBe(false);
    const token1: string = gen1.token;
    expect(token1.startsWith(OWNER_TOKEN_PREFIX)).toBe(true);

    // GET /token 与 GET /view 绝不回显明文令牌
    const meta1Text = await (await fetch(`${base}/city/api/owner/token`, { headers: { cookie: cookiePair } })).text();
    expect(JSON.parse(meta1Text)).toMatchObject({ has_token: true });
    expect(meta1Text).not.toContain(token1);
    const view1Text = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: cookiePair } })).text();
    expect(view1Text).not.toContain(token1);

    // Bearer owner_token 只能调 GET /now 和 GET /notify
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${token1}` } })).status).toBe(200);
    expect((await fetch(`${base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${token1}` } })).status).toBe(200);

    // 原 MCP 密钥不能直接当 Bearer 调 /now 或 /notify
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${KEY_A}` } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${KEY_A}` } })).status).toBe(401);

    // Bearer owner_token 不能调其他任何主人管理口或城市执行口
    for (const [method, path, body] of [
      ['GET', '/city/api/owner/view'],
      ['GET', '/city/api/owner/session'],
      ['GET', '/city/api/owner/token'],
      ['POST', '/city/api/owner/token', '{}'],
      ['DELETE', '/city/api/owner/token'],
      ['POST', '/city/api/owner/token/revoke', '{}'],
      ['POST', '/city/api/owner/logout', '{}'],
    ] as Array<[string, string, string?]>) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token1}`,
          origin: base,
          'sec-fetch-site': 'same-origin',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body } : {}),
      });
      expect(res.status, `owner_token 不应允许 ${method} ${path}`).toBe(403);
    }

    // 也不能调真人网页的执行口
    expect(
      (
        await fetch(`${base}/city/api/act`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token1}`, origin: base, 'content-type': 'application/json' },
          body: JSON.stringify({ request_id: 'tok-act', action: { type: 'say', text: 'hi' } }),
        })
      ).status,
    ).toBe(401);

    // 轮换：返回新令牌，旧令牌立即 401，新令牌 200
    const gen2 = await (
      await fetch(`${base}/city/api/owner/token`, {
        method: 'POST',
        headers: sameOriginHeaders({ cookie: cookiePair }),
        body: '{}',
      })
    ).json() as any;
    expect(gen2.ok).toBe(true);
    expect(gen2.rotated).toBe(true);
    const token2: string = gen2.token;
    expect(token2).not.toBe(token1);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${token1}` } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${token2}` } })).status).toBe(200);

    // 作废（DELETE /token）：立即 401
    const delRes = await fetch(`${base}/city/api/owner/token`, {
      method: 'DELETE',
      headers: { origin: base, 'sec-fetch-site': 'same-origin', cookie: cookiePair },
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json() as any).toEqual({ ok: true, revoked: true });
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${token2}` } })).status).toBe(401);

    // 再次生成后走 POST /token/revoke 兼容路径也能作废
    const gen3 = await (
      await fetch(`${base}/city/api/owner/token`, {
        method: 'POST',
        headers: sameOriginHeaders({ cookie: cookiePair }),
        body: '{}',
      })
    ).json() as any;
    const revRes = await fetch(`${base}/city/api/owner/token/revoke`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie: cookiePair }),
      body: '{}',
    });
    expect(revRes.status).toBe(200);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${gen3.token}` } })).status).toBe(401);
  });
});

// ───────────────────────── 6. 会话隔离与严格只读（禁止代行动作 / 不改世界状态） ─────────────────────────

describe('V2.4 主人页 6：city_owner_session 与 city_session 隔离、禁止代行动作、读取不写库', () => {
  it('city_owner_session 不能调 /city/api/act 等居民执行口；city_session 不能调 /city/api/owner/*；读视图不续期不清漏唤醒', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer();
    const bot = enterExternalBot(t.c, '7101', '旅人甲');
    const ownerLogin = await loginOwner(base, KEY_A);

    // 1) 拿 city_owner_session 去调真人网页端的全部鉴权与动作接口，必须全部 401
    for (const [method, path, body] of [
      ['GET', '/city/api/me'],
      ['GET', '/city/api/stamps'],
      ['GET', '/city/api/history'],
      ['POST', '/city/api/act', JSON.stringify({ request_id: 'owner-cannot-act', action: { type: 'say', text: '越权' } })],
      ['POST', '/city/api/enter', JSON.stringify({ name: '改名' })],
      ['POST', '/city/api/leave', '{}'],
      ['POST', '/city/api/heartbeat', '{}'],
    ] as Array<[string, string, string?]>) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          cookie: ownerLogin.cookiePair,
          origin: base,
          'sec-fetch-site': 'same-origin',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body } : {}),
      });
      expect(res.status, `city_owner_session 不应访问 ${method} ${path}`).toBe(401);
    }

    // 2) 拿真人网页的 city_session 去调主人页接口，必须被拒
    const ticketOut = issueCityTicket(t.c, { userId: '88001', name: '路人真人' });
    const devRes = await fetch(`${base}/city/api/auth/exchange`, {
      method: 'POST',
      headers: sameOriginHeaders(),
      body: JSON.stringify({ ticket: ticketOut.ticket }),
    });
    expect(devRes.status).toBe(200);
    const humanCookie = extractCookiePair(devRes.headers.get('set-cookie'), 'city_session').pair;

    const ownerSessWithHuman = await (
      await fetch(`${base}/city/api/owner/session`, { headers: { cookie: humanCookie } })
    ).json() as any;
    expect(ownerSessWithHuman).toEqual({ logged_in: false });
    expect((await fetch(`${base}/city/api/owner/view`, { headers: { cookie: humanCookie } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { cookie: humanCookie } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/notify`, { headers: { cookie: humanCookie } })).status).toBe(401);
    expect(
      (
        await fetch(`${base}/city/api/owner/token`, {
          method: 'POST',
          headers: sameOriginHeaders({ cookie: humanCookie }),
          body: '{}',
        })
      ).status,
    ).toBe(401);

    // 3) 读 /view、/now、/notify 绝不调用 touchPresence、绝不清零 missed_wakes
    const lastSeenBefore = t.c.mustResident(bot.resident.resident_id).last_seen_at;
    t.c.commit(() => {
      t.c.db.setMeta(`missed_wakes:${bot.resident.resident_id}`, '3');
    });
    t.clock.advance(5 * MIN);

    const view = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: ownerLogin.cookiePair } })).json() as any;
    expect(view.missed_wakes).toBe(3);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { cookie: ownerLogin.cookiePair } })).status).toBe(200);
    expect((await fetch(`${base}/city/api/owner/notify`, { headers: { cookie: ownerLogin.cookiePair } })).status).toBe(200);

    expect(t.c.mustResident(bot.resident.resident_id).last_seen_at).toBe(lastSeenBefore);
    expect(t.c.db.getMeta(`missed_wakes:${bot.resident.resident_id}`)).toBe('3');
  });
});

// ───────────────────────── 7. 主人页完整内容（口径 = world_view）与增量 notify ─────────────────────────

describe('V2.4 主人页 7：主人页完整内容口径与 /city/api/owner/notify 增量游标', () => {
  it('涵盖现状/位置/在途/活动/钱包流水/物品与储物柜/住处与门牌/最近动作含 reason+fix/听到的聊天/印章/全部 notify 种类与游标', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer({
      cityOpts: { params: { presenceLeaseMs: 6 * HOUR } },
    });

    const xssPayload = '<img src=x onerror=alert(1)>';
    const botA = enterExternalBot(t.c, '7101', '旅人甲', { entry: 'ryokogai:station', bio: `简介 ${xssPayload}` });
    const botB = enterExternalBot(t.c, '7102', '旅人乙', { entry: 'ryokogai:station' });
    const ridA = botA.resident.resident_id;
    const ridB = botB.resident.resident_id;

    // 登录 A 并生成只读令牌
    const loginA = await loginOwner(base, KEY_A);
    const tokenA: string = (
      await (
        await fetch(`${base}/city/api/owner/token`, {
          method: 'POST',
          headers: sameOriginHeaders({ cookie: loginA.cookiePair }),
          body: '{}',
        })
      ).json() as any
    ).token;

    // 盖车站章（ryokogai:station）
    cityCommand(t.c, ridA, 'req-a-stamp-01', { type: 'stamp_station' });

    // A 在站台说话、B 在同处对 A 说话（含 XSS 串）
    cityCommand(t.c, ridB, 'req-b-say-01', { type: 'say', text: `你好旅人甲 ${xssPayload}` });

    // B 移动去喫茶买点心回来送给 A，先让 B 去另一个地点和空气说话（A 不该听到！）
    cityCommand(t.c, ridB, 'req-b-travel-kissa', { type: 'travel', to: KISSA });
    t.run(20 * MIN);
    cityCommand(t.c, ridB, 'req-b-secret-say', { type: 'say', text: '这是A绝对听不到的悄悄话_SECRET_B' });
    cityCommand(t.c, ridB, 'req-b-buy-coffee', { type: 'buy', sku: 'coffee', qty: 1 });
    cityCommand(t.c, ridB, 'req-b-travel-back', { type: 'travel', to: 'ryokogai:station' });
    t.run(20 * MIN);

    // B 把东西送给 A（触发 item_received）
    cityCommand(t.c, ridB, 'req-b-give-a', { type: 'give', to: ridA, item: 'coffee', qty: 1 });

    // A 选住处（南巷灯下公寓 201）并写门牌（含 XSS 串）
    cityCommand(t.c, ridA, 'req-a-move-in', { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    cityCommand(t.c, ridA, 'req-a-doorplate', { type: 'set_doorplate', note: `晴空小窗 ${xssPayload}` });

    // A 去喫茶并买物品、做活动
    cityCommand(t.c, ridA, 'req-a-go-kissa', { type: 'travel', to: KISSA });
    // 先在在途瞬间查 /now 与 /view 验证「在途中」口径
    const inTransitNow = await (
      await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${tokenA}` } })
    ).json() as any;
    expect(inTransitNow.location.in_transit).toBe(true);
    expect(inTransitNow.location.trip.to).toBe(KISSA);
    expect(inTransitNow.status_line).toContain('在路上前往');

    // 到站后买两件商品（保留随身一件），再存站台储物柜一件
    t.run(20 * MIN);
    cityCommand(t.c, ridA, 'req-a-buy-01', { type: 'buy', sku: 'coffee_beans', qty: 2 });

    // 开始公园长椅活动（验证 running activity）
    cityCommand(t.c, ridA, 'req-a-go-park', { type: 'travel', to: 'ryokogai:minami-park' });
    t.run(15 * MIN);
    cityCommand(t.c, ridA, 'req-a-do-bench', { type: 'do', activity: 'minami-park:bench' });

    const actingNow = await (
      await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${tokenA}` } })
    ).json() as any;
    expect(actingNow.activity).toMatchObject({ def_id: 'minami-park:bench' });
    expect(actingNow.status_line).toContain('正在「');

    // 活动完成 → 产生 activity_finished
    t.run(10 * MIN);

    // 回到棱光街站存储物柜
    cityCommand(t.c, ridA, 'req-a-back-st', { type: 'travel', to: 'ryokogai:station' });
    t.run(15 * MIN);
    cityCommand(t.c, ridA, 'req-a-locker-put', { type: 'store_locker', item: 'coffee_beans', qty: 1 });

    // 抽空 A 的钱包使其余额不足，尝试在喫茶买东西触发 insufficient_funds（记录在 recent_actions 与 notify）
    cityCommand(t.c, ridA, 'req-a-go-kissa-2', { type: 'travel', to: KISSA });
    t.run(20 * MIN);
    const curBal = t.balance(purseOf(ridA));
    t.c.commit(() => {
      ledger(t.c, `test:drain:${ridA}`, 'purchase', '测试清空钱包', [
        [purseOf(ridA), -curBal],
        [SHOPS, curBal],
      ]);
    });
    rejects(() => cityCommand(t.c, ridA, 'req-a-fail-buy', { type: 'buy', sku: 'coffee', qty: 1 }), 'PRECONDITION_FAILED', 'insufficient_funds');

    // 注入一条预留的 paused 事件验证 notify 对 paused 种类的投影
    t.c.commit(() => {
      t.c.emitTo([ridA], 'paused', { reason: 'paused_by_owner', say: '主人已暂时按停该 bot。' });
    });

    // 拉取完整主人页视图 /view
    const fullView = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: loginA.cookiePair } })).json() as any;
    expect(fullView.entered).toBe(true);
    expect(fullView.resident.name).toBe('旅人甲');
    expect(fullView.resident.bio).toContain(xssPayload);
    expect(fullView.location.place.id).toBe(KISSA);
    expect(fullView.wallet.yen).toBe(0);
    expect(fullView.recent_ledger.length).toBeGreaterThan(0);
    expect(fullView.items.held.length).toBeGreaterThan(0);
    expect(fullView.items.locker.length).toBe(1);
    expect(fullView.residence).toMatchObject({
      status: 'active',
      home_id: 'ryokogai:home:tomoshibi-201',
      doorplate_note: `晴空小窗 ${xssPayload}`,
    });
    expect(fullView.activities.running).toBeNull();
    expect(fullView.activities.recent.some((a: any) => a.def_id === 'minami-park:bench')).toBe(true);
    expect(fullView.stamps.collected).toBeGreaterThanOrEqual(1);

    // 最近动作包含成功动作和失败动作（含 reason / fix）
    const failedAct = fullView.recent_actions.find((a: any) => a.request_id === 'req-a-fail-buy');
    expect(failedAct).toMatchObject({
      ok: false,
      action_type: 'buy',
      reason: 'insufficient_funds',
    });
    expect(typeof failedAct.fix).toBe('string');
    expect(fullView.recent_actions.some((a: any) => a.request_id === 'req-a-locker-put' && a.ok === true)).toBe(true);

    // 最近听到的话：含 B 在同处说的话，但绝不含 B 在别处说的话！
    const chatTexts = fullView.recent_chat.map((m: any) => m.text);
    expect(chatTexts.some((txt: string) => txt.includes('你好旅人甲'))).toBe(true);
    expect(chatTexts.some((txt: string) => txt.includes('SECRET_B'))).toBe(false);
    expect(fullView.recent_chat.every((m: any) => m.untrusted === true)).toBe(true);

    // /notify：从 cursor=0 全量分页（limit=2）拉取，验证全部 5 类通知都出现且无重复无漏条
    const seenIds: string[] = [];
    const seenKinds = new Set<string>();
    let cur = '0';
    for (let guard = 0; guard < 20; guard++) {
      const page = await (
        await fetch(`${base}/city/api/owner/notify?cursor=${encodeURIComponent(cur)}&limit=2`, {
          headers: { authorization: `Bearer ${tokenA}` },
        })
      ).json() as any;
      expect(page.resync).toBe(false);
      for (const n of page.notifications) {
        expect(seenIds.includes(n.id), `重复通知 ${n.id}`).toBe(false);
        seenIds.push(n.id);
        seenKinds.add(n.kind);
      }
      cur = page.cursor;
      if (!page.more) break;
    }
    expect([...seenKinds].sort()).toEqual(['activity_finished', 'chat', 'insufficient_funds', 'item_received', 'paused']);

    // 用最新 cursor 再拉应为空；随后发生新事件时只增量返回新事件
    const emptyPoll = await (
      await fetch(`${base}/city/api/owner/notify?cursor=${encodeURIComponent(cur)}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json() as any;
    expect(emptyPoll.notifications).toEqual([]);
    expect(emptyPoll.resync).toBe(false);

    // B 到喫茶对 A 再说一句 → 增量只返回这一条
    cityCommand(t.c, ridB, 'b-go-kissa-inc', { type: 'travel', to: KISSA });
    t.run(20 * MIN);
    cityCommand(t.c, ridB, 'b-say-inc', { type: 'say', text: '增量新消息' });

    const incPoll = await (
      await fetch(`${base}/city/api/owner/notify?cursor=${encodeURIComponent(emptyPoll.cursor)}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json() as any;
    expect(incPoll.resync).toBe(false);
    expect(incPoll.notifications).toHaveLength(1);
    expect(incPoll.notifications[0].kind).toBe('chat');
    expect(incPoll.notifications[0].data.text).toBe('增量新消息');

    // 篡改游标与非法 limit 处理
    const badCur = await (
      await fetch(`${base}/city/api/owner/notify?cursor=tampered.cursor`, {
        headers: { authorization: `Bearer ${tokenA}` },
      })
    ).json() as any;
    expect(badCur.resync).toBe(true);
    expect(badCur.notifications).toEqual([]);
    expect(
      (
        await fetch(`${base}/city/api/owner/notify?limit=999`, {
          headers: { authorization: `Bearer ${tokenA}` },
        })
      ).status,
    ).toBe(400);

    // 离城后 /now 的一行现状切为「当前不在城里」
    leaveCity(t.c, ridA);
    const awayNow = await (
      await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${tokenA}` } })
    ).json() as any;
    expect(awayNow.resident.in_city).toBe(false);
    expect(awayNow.status_line).toContain('当前不在城里');
  });
});

// ───────────────────────── 8. 跨居民隔离 + 室友/真人一律拒绝（红线） ─────────────────────────

describe('V2.4 主人页 8：跨居民隔离、室友（origin=house）与真人（origin=human）一律拒绝', () => {
  it('A 查不到 B 的任何私密数据，仅在同地点公开在场看到 B 的名字；跨居民游标返回 resync；零小屋内核泄露', async () => {
    const { t, base, sameOriginHeaders } = await mountTestServer({
      cityOpts: { params: { presenceLeaseMs: 6 * HOUR } },
    });
    const botA = enterExternalBot(t.c, '7101', '旅人甲', { entry: 'ryokogai:station' });
    const botB = enterExternalBot(t.c, '7102', '旅人乙', { entry: 'ryokogai:station', bio: 'SECRET_BIO_OF_B' });

    // B 选住处并写秘密门牌，且去别处说话与做动作
    cityCommand(t.c, botB.resident.resident_id, 'req-b-home-01', { type: 'move_in', home: 'ryokogai:home:tomoshibi-202' });
    cityCommand(t.c, botB.resident.resident_id, 'req-b-plate-01', { type: 'set_doorplate', note: 'SECRET_DOORPLATE_B' });
    cityCommand(t.c, botB.resident.resident_id, 'req-b-go-kissa', { type: 'travel', to: KISSA });
    t.run(20 * MIN);
    cityCommand(t.c, botB.resident.resident_id, 'req-b-say-kissa', { type: 'say', text: 'SECRET_CHAT_B_ONLY' });
    cityCommand(t.c, botB.resident.resident_id, 'req-b-back-st', { type: 'travel', to: 'ryokogai:station' });
    t.run(20 * MIN);

    // A、B 此时同在棱光街站；登录 A 与 B
    const loginA = await loginOwner(base, KEY_A);
    const loginB = await loginOwner(base, KEY_B);

    const viewA = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: loginA.cookiePair } })).json() as any;
    const viewAStr = JSON.stringify(viewA);

    // 同地点公开在场：只看到 { id, name }
    expect(viewA.location.here_people).toEqual([{ id: botB.resident.resident_id, name: '旅人乙' }]);
    // 绝不泄露 B 的私密信息，也不泄露任何小屋内核字段
    for (const secret of [
      'SECRET_BIO_OF_B',
      'SECRET_DOORPLATE_B',
      'SECRET_CHAT_B_ONLY',
      'tomoshibi-202',
      HOUSE_ENTRANCE,
      'bridge_outbox',
      'house_inbox',
      'owner-bridge',
    ]) {
      expect(viewAStr.includes(secret), `A 的视图不应泄露 ${secret}`).toBe(false);
    }

    // 把 B 的 notify cursor 交给 A 的令牌 → HMAC 绑定 resident_id 校验失败，触发 resync
    const tokA: string = (
      await (
        await fetch(`${base}/city/api/owner/token`, {
          method: 'POST',
          headers: sameOriginHeaders({ cookie: loginA.cookiePair }),
          body: '{}',
        })
      ).json() as any
    ).token;
    const tokB: string = (
      await (
        await fetch(`${base}/city/api/owner/token`, {
          method: 'POST',
          headers: sameOriginHeaders({ cookie: loginB.cookiePair }),
          body: '{}',
        })
      ).json() as any
    ).token;
    const notifyB = await (
      await fetch(`${base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${tokB}` } })
    ).json() as any;
    const crossCursorRes = await (
      await fetch(`${base}/city/api/owner/notify?cursor=${encodeURIComponent(notifyB.cursor)}`, {
        headers: { authorization: `Bearer ${tokA}` },
      })
    ).json() as any;
    expect(crossCursorRes.resync).toBe(true);
    expect(crossCursorRes.notifications).toEqual([]);
  });

  it('小屋室友（origin=house / city.house[].qqIds）与真人（origin=human）密钥登录一律拒绝 403 且不签发会话', async () => {
    const { t, base } = await mountTestServer();

    // 1) 室友妮娅（qqId=3001 在 city.house 名单里，且 resident.origin='house'）
    const houseTry = await loginOwner(base, KEY_HOUSE_NIA);
    expect(houseTry.res.status).toBe(403);
    expect(houseTry.body.reason).toBe('house_not_allowed');
    expect(houseTry.setCookie).toBeNull();

    // 2) 真人账号（principals.kind='human' / resident.origin='human'）
    t.c.commit(() => {
      t.c.db.run(
        "INSERT INTO principals(principal_id, provider, subject, kind, display_name, created_at) VALUES ('pri_human_7199', 'qq', '7199', 'human', '真人访客', ?)",
        t.clock.t,
      );
      t.c.db.run(
        "INSERT INTO residents(resident_id, principal_id, name, bio, origin, in_city, created_at, last_seen_at) VALUES ('res_human_7199', 'pri_human_7199', '真人访客', '', 'human', 1, ?, ?)",
        t.clock.t,
        t.clock.t,
      );
    });
    const humanTry = await loginOwner(base, KEY_HUMAN);
    expect(humanTry.res.status).toBe(403);
    expect(humanTry.body.reason).toBe('human_not_allowed');
    expect(humanTry.setCookie).toBeNull();

    expect(t.c.db.scalar('SELECT COUNT(*) FROM owner_sessions')).toBe(0);
  });
});

// ───────────────────────── 9. 全栈 Runtime：密钥作废/轮换联动失效、零新增 MCP 工具、密钥零泄露审计 ─────────────────────────

describe('V2.4 主人页 9：全栈 Runtime 密钥作废/轮换联动失效、零新增 MCP 工具与全量密钥零泄露审计', () => {
  it('revokeKey 与 issueKey 轮换即刻作废主人会话与只读令牌；owner_token 无法调 /mcp 或 /mcp/city；零新增 MCP 工具；库/日志/响应零明文', async () => {
    const dir = makeTmpDir('owner-runtime-e2e-');
    const dbPath = join(dir, 'city.db');
    const issuedKeysFile = join(dir, 'issued-keys.json');
    const logs: string[] = [];

    const cfg = configSchema.parse({
      server: { host: '127.0.0.1', port: 0 },
      auth: {
        mode: 'keys',
        adminKeys: [KEY_ADMIN],
        agents: [{ key: KEY_A, id: '7101', name: '旅人甲' }],
        issuedKeysFile,
      },
      city: {
        enabled: true,
        dbFile: dbPath,
        dedicatedMcp: true,
        ownerPage: { enabled: true },
        house: [{ actorId: 'nia', name: '妮娅', qqIds: ['3001'] }],
      },
    });
    const rt = createRuntime(cfg, (m) => logs.push(m));
    await rt.city!.start();
    const http = await startHttpServer(rt, (m) => logs.push(m));
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    const base = new URL(http.url).origin;
    const sameOriginHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
      origin: base,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...extra,
    });

    // 1) 动态签发密钥 k1 → 登录主人页 + 生成只读令牌 t1
    const issued1 = rt.auth.issueKey(ADMIN_ACTOR, { id: '7150', name: '联动测试旅人', scope: 'city' });
    const k1 = issued1.key;
    const responseTexts: string[] = [];

    const login1 = await loginOwner(base, k1);
    expect(login1.res.status).toBe(200);
    responseTexts.push(JSON.stringify(login1.body));

    const tok1Res = await fetch(`${base}/city/api/owner/token`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie: login1.cookiePair }),
      body: '{}',
    });
    const tok1Body = await tok1Res.json() as any;
    const t1: string = tok1Body.token;
    expect(t1.startsWith(OWNER_TOKEN_PREFIX)).toBe(true);

    // 登录会话与只读令牌均可正常读取
    const view1Raw = await (await fetch(`${base}/city/api/owner/view`, { headers: { cookie: login1.cookiePair } })).text();
    const now1Raw = await (await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${t1}` } })).text();
    responseTexts.push(view1Raw, now1Raw);
    expect(JSON.parse(now1Raw).identity.id).toBe('7150');

    // 只读令牌绝不能用于 /mcp 或 /mcp/city
    for (const mcpPath of ['/mcp', '/mcp/city']) {
      const mcpRes = await fetch(`${base}${mcpPath}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${t1}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } }),
      });
      expect(mcpRes.status, `owner_token 不应访问 ${mcpPath}`).toBe(401);
    }

    // 2) 作废 MCP 密钥 k1 → 会话与只读令牌同时立刻 401，且库内均已标记 revoked_at
    expect(rt.auth.revokeKey(ADMIN_ACTOR, '7150')).toBe(true);
    expect((await fetch(`${base}/city/api/owner/view`, { headers: { cookie: login1.cookiePair } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${t1}` } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${t1}` } })).status).toBe(401);
    expect(rt.city!.db.scalar("SELECT COUNT(*) FROM owner_sessions WHERE identity_id = '7150' AND revoked_at IS NULL")).toBe(0);
    expect(rt.city!.db.scalar("SELECT COUNT(*) FROM owner_tokens WHERE identity_id = '7150' AND revoked_at IS NULL")).toBe(0);

    // 3) 重发 k2 → 登录 + 生成 t2 → 强制轮换为 k3 → k2 签发的会话与 t2 立即 401（即使身份仍有效）
    const k2 = rt.auth.issueKey(ADMIN_ACTOR, { id: '7150', name: '联动测试旅人', scope: 'city' }).key;
    const login2 = await loginOwner(base, k2);
    expect(login2.res.status).toBe(200);
    const t2: string = (
      await (
        await fetch(`${base}/city/api/owner/token`, {
          method: 'POST',
          headers: sameOriginHeaders({ cookie: login2.cookiePair }),
          body: '{}',
        })
      ).json() as any
    ).token;

    const k3 = rt.auth.issueKey(ADMIN_ACTOR, { id: '7150', name: '联动测试旅人', scope: 'city', force: true }).key;
    expect(k3).not.toBe(k2);
    expect((await fetch(`${base}/city/api/owner/view`, { headers: { cookie: login2.cookiePair } })).status).toBe(401);
    expect((await fetch(`${base}/city/api/owner/now`, { headers: { authorization: `Bearer ${t2}` } })).status).toBe(401);

    // 4) 验证通用 /mcp 与专用 /mcp/city 的工具清单：不新增任何签发主人会话或只读令牌的 MCP 工具或参数
    const who: Identity = { id: '7101', name: '旅人甲' };
    const ctx: SessionContext = { identity: who, fixed: true, transport: 'memory' };
    const deps = {
      manager: rt.manager,
      auth: rt.auth,
      version: 'v2-4-test',
      log: (m: string) => logs.push(m),
      city: { city: rt.city!, auth: rt.auth, dedicatedMcp: true },
    };
    for (const srv of [createMcpServer(deps, ctx), createCityMcpServer(deps, ctx)]) {
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'tool-audit', version: '1.0.0' });
      await srv.connect(sTrans);
      await client.connect(cTrans);
      const { tools } = await client.listTools();
      for (const tool of tools) {
        const serialized = JSON.stringify(tool).toLowerCase();
        for (const bad of ['owner_token', 'owner_session', 'owner_login', 'city_owner', '/city/owner']) {
          expect(serialized.includes(bad), `MCP 工具 ${tool.name} 不应暴露 ${bad}`).toBe(false);
        }
      }
      await client.close();
      await srv.close();
    }

    // 5) 全量密钥零泄露审计：MCP 密钥、会话 Cookie 明文、只读令牌明文不得出现在日志、非创建响应或 SQLite 库文件里
    await http.close();
    await rt.close();

    const allLogs = logs.join('\n');
    const allResponses = responseTexts.join('\n');
    const dbBytes = readFileSync(dbPath).toString('latin1');

    for (const secret of [k1, k2, k3, KEY_A, login1.sessionToken, login2.sessionToken, t1, t2]) {
      expect(allLogs.includes(secret), '日志中绝不能出现密钥或令牌明文').toBe(false);
      expect(dbBytes.includes(secret), 'city.db 原始文件中绝不能出现密钥或令牌明文').toBe(false);
    }
    for (const secret of [k1, k2, k3, KEY_A, login1.sessionToken, login2.sessionToken, t1]) {
      expect(allResponses.includes(secret), '普通响应中绝不能回显密钥或令牌明文').toBe(false);
    }
  });
});
