/**
 * 晴空都 V2.4 主人账号（/city/owner 注册/登录 + 自助领取与重置 bot 密钥 ≤3 + 认领 + 邮箱验证 + CLI）
 * 完整回归与安全红线测试（看板 #923）：
 *  1. 开关门控（ownerAccounts.enabled 默认关、依赖 ownerPage.enabled：关时新路由 404，/city/owner 逐字节同 owner.html，
 *     门户/接入页/兑换页不变，v15 五表保持空白）；
 *  2. 注册、用户名规范化（NFKC+小写唯一、禁空白/控制符/保留名）、密码 scrypt 带盐哈希与校验、IP 注册限流（5/10m、3/日）；
 *  3. 登录防枚举（不存在用户与错密码同提示同 scrypt 路径）、双维度 IP+用户名限流与连错 10 次锁 15 分钟、
 *     同源/no-store/Cookie 安全属性/URL 传秘拒 400、账号会话与密钥直登会话隔离、前端零 innerHTML 审计；
 *  4. 自助领取新 bot（≤3 只、每日上限、validateInviteBotName、scope=city、owner=account:<id>、只显示一次 + 同源片段、bio 带入首进）；
 *  5. 每日全服新外来身份计数与 /city/join 共用（认领与重置不占位，跨 JST 零点清零，被拒 QK- 码不消耗）；
 *  6. 重置密钥（旧 MCP 密钥 + 该 bot 密钥直登会话 + 只读 owner_token 立刻失效，账号会话不掉；每 bot 每小时 ≤3 次）；
 *  7. 认领已有外来 bot（不换密钥、占 3 只名额、可继续查看与重置；拒已认领/室友/配置内置/真人/管理员）；
 *  8. 跨账号零越权与 #913 只读视图/通知/owner_token 联动；
 *  9. 旧邀请码字段忽略，历史关系与徽章仍可查看。
 * 10. 改密码撤销本账号其他会话保留当前会话、退出清会话；
 * 11. 宿主机 CLI owner-accounts（list 不输出密码哈希、disable 踢会话但 bot 密钥照常可用、enable 恢复、reset-password 强制改密）；
 * 12. 零新增 MCP 工具、DB 与日志零明文秘密审计、新居民 24 小时流转锁（室友豁免）、开关开时门户/connect/join 联动。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { registerWithMail } from './owner-mail-helper.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  HOUSE_ENTRANCE,
  OWNER_ACCOUNT_SESSION_COOKIE,
  OWNER_SESSION_COOKIE,
  OWNER_TOKEN_PREFIX,
  addPlain,
  cityCommand,
  cityPrincipal,
  enterCity,
  issueCityTicket,
  prepareVisit,
  recordOwnerReferral,
  revokeOwnerCredentialsForIdentity,
  type CityService,
} from '../../src/city/index.js';
import { configSchema, resolveAuth, resolveInvitesFile } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { InviteStore, invitePolicyFromConfig } from '../../src/mcp/invites.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { startHttpServer, type HttpHandle } from '../../src/server/http.js';
import { createRuntime } from '../../src/server/runtime.js';
import { FakeClock } from '../helpers.js';
import { HOUR, KISSA, MIN, T0, makeCity, type CityTest, type CityTestOpts } from './helpers.js';

const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const ENGINE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const REPO_TMP = join(REPO_ROOT, '.tmp');
const OWNER_HTML_PATH = fileURLToPath(new URL('../../city/owner.html', import.meta.url));
const OWNER_ACCOUNTS_HTML_PATH = fileURLToPath(new URL('../../city/owner-accounts.html', import.meta.url));
const OWNER_JS_PATH = fileURLToPath(new URL('../../city/owner.js', import.meta.url));

const KEY_CONFIG_BOT = 'bgk_acct_test_cfg_bot_0123456789ab';
const KEY_HOUSE_NIA = 'bgk_acct_test_house_nia_0123456789';
const KEY_HUMAN = 'bgk_acct_test_human_0123456789abcd';
const KEY_ADMIN = 'bgk_acct_test_admin_0123456789abcd';
const KEY_BRIDGE = 'bridge_acct_test_secret_0123456789';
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

function extractCookiePair(setCookie: string | null, name: string): { pair: string; value: string } {
  expect(setCookie, `缺少 Set-Cookie(${name})`).toBeTruthy();
  const raw = String(setCookie);
  const m = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(raw);
  expect(m, `Set-Cookie 中找不到 ${name}`).toBeTruthy();
  const value = decodeURIComponent(m![1]!);
  return { pair: `${name}=${m![1]!}`, value };
}

interface TestHarnessOpts {
  ownerPageEnabled?: boolean;
  ownerAccountsEnabled?: boolean;
  ownerAccountsOverride?: Record<string, unknown>;
  invitesEnabled?: boolean;
  invitesOverride?: Record<string, unknown>;
  publicPortalEnabled?: boolean;
  publicPortalJoinHowTo?: string | null;
  cityOpts?: CityTestOpts;
  httpOpts?: Partial<CityHttpOptions>;
}

async function mountAccountServer(opts: TestHarnessOpts = {}) {
  const dir = makeTmpDir('owner-accounts-');
  const issuedKeysFile = join(dir, 'botgame-issued-keys.json');
  const invitesFile = join(dir, 'botgame-invites.json');
  const dbPath = join(dir, 'city.db');

  const parsedCfg = configSchema.parse({
    auth: { mode: 'keys', adminKeys: [KEY_ADMIN], issuedKeysFile, invitesFile },
    city: {
      enabled: true,
      dbFile: dbPath,
      publicUrl: 'https://qingkong.example.test/city/play/',
      dedicatedMcp: true,
      ownerPage: { enabled: opts.ownerPageEnabled ?? true },
      ownerAccounts: {
        enabled: opts.ownerAccountsEnabled ?? true,
        ...(opts.ownerAccountsOverride ?? {}),
      },
      invites: {
        enabled: opts.invitesEnabled ?? false,
        ...(opts.invitesOverride ?? {}),
      },
      publicPortal: {
        enabled: opts.publicPortalEnabled ?? true,
        ...(opts.publicPortalJoinHowTo !== undefined ? { joinHowTo: opts.publicPortalJoinHowTo } : {}),
      },
    },
  });

  const t: CityTest = makeCity({
    dbPath,
    at: T0,
    ownerPage: parsedCfg.city.ownerPage,
    ownerAccounts: parsedCfg.city.ownerAccounts,
    capabilityRegistry: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
    activities: { enabled: true },
    params: {
      ...(opts.invitesEnabled ? { invitesEnabled: true } : {}),
      ...(opts.cityOpts?.params ?? {}),
    },
    ...opts.cityOpts,
  });
  cleanups.push(() => t.c.close());

  const manager = new GameManager({
    registry: createRegistry(),
    rng: new SeededRng('v2-4-owner-accounts'),
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: [KEY_ADMIN],
      agents: [
        { key: KEY_CONFIG_BOT, id: '8101', name: '配置老住客' },
        { key: KEY_HOUSE_NIA, id: '3001', name: '妮娅' },
        { key: KEY_HUMAN, id: '8199', name: '真人旅者' },
      ],
      issuedKeysFile,
    },
    manager,
  );
  auth.onKeyInvalidated((id) => revokeOwnerCredentialsForIdentity(t.c, id));

  const inviteStore = new InviteStore(
    parsedCfg.city.invites.enabled ? invitesFile : null,
    invitePolicyFromConfig(parsedCfg),
    t.clock.now,
  );

  const logs: string[] = [];
  const app = express();
  mountCity(app, t.c, (m) => logs.push(m), {
    bridgeKey: KEY_BRIDGE,
    adminKeys: [KEY_ADMIN],
    dedicatedMcp: true,
    ownerAuth: auth,
    ownerPageEnabled: parsedCfg.city.ownerPage.enabled,
    ownerAccounts: {
      auth,
      inviteStore: parsedCfg.city.invites.enabled ? inviteStore : undefined,
      maxDailyNewIdentities: parsedCfg.city.invites.maxDailyRedemptions,
      inviteReservedNames: parsedCfg.city.invites.reservedNames,
    },
    ...(parsedCfg.city.invites.enabled
      ? {
          invites: {
            enabled: true,
            store: inviteStore,
            auth,
            config: parsedCfg.city.invites,
            ownerPageEnabled: parsedCfg.city.ownerPage.enabled,
            ownerAccountsEnabled: t.c.ownerAccountsEffective,
          },
        }
      : {}),
    publicPortal: parsedCfg.city.publicPortal,
    requestsPerMinute: 2000,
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

  const sameOrigin = (extra: Record<string, string> = {}): Record<string, string> => ({
    origin: base,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    ...extra,
  });

  async function registerAccount(
    username: string,
    password: string,
    extra: { confirm_password?: string; referral_code?: string; ip?: string; cookie?: string } = {},
  ) {
    const headers = sameOrigin({
      ...(extra.ip ? { 'x-forwarded-for': extra.ip } : {}),
      ...(extra.cookie ? { cookie: extra.cookie } : {}),
    });
    const r = await registerWithMail(`${base}/city/api/owner/account/register`, {
      headers,
      body: JSON.stringify({
        username,
        password,
        confirm_password: extra.confirm_password ?? password,
        ...(extra.referral_code !== undefined ? { referral_code: extra.referral_code } : {}),
      }),
    });
    const body = await r.json() as any;
    const setCookie = r.headers.get('set-cookie');
    const cookie = r.status === 201 ? extractCookiePair(setCookie, OWNER_ACCOUNT_SESSION_COOKIE).pair : '';
    return { status: r.status, body, cookie, setCookie, headers: r.headers };
  }

  return { dir, dbPath, issuedKeysFile, invitesFile, t, auth, inviteStore, logs, base, sameOrigin, registerAccount };
}

// ───────────────────────── 1. 开关门控与关开关逐字节不变 ─────────────────────────

describe('主人账号 1：开关门控（默认关、依赖 ownerPage.enabled）与关开关逐字节不变', () => {
  it('ownerAccounts=false 时所有 /account/* 返回 404，/city/owner 逐字节同 owner.html，v15 五表为空，门户/接入页不变', async () => {
    const hOff = await mountAccountServer({
      ownerPageEnabled: true,
      ownerAccountsEnabled: false,
      invitesEnabled: true,
      publicPortalEnabled: true,
    });
    expect(hOff.t.c.ownerPageEffective).toBe(true);
    expect(hOff.t.c.ownerAccountsEffective).toBe(false);

    // /city/owner 与原始 owner.html 逐字节一致；owner-accounts.html 直接 404
    const ownerHtml = await fetch(`${hOff.base}/city/owner`);
    expect(ownerHtml.status).toBe(200);
    expect(await ownerHtml.text()).toBe(readFileSync(OWNER_HTML_PATH, 'utf8'));
    expect((await fetch(`${hOff.base}/city/owner/owner-accounts.html`)).status).toBe(404);

    // 所有新账号路由均 404
    for (const [method, path] of [
      ['POST', '/city/api/owner/account/register'],
      ['POST', '/city/api/owner/account/login'],
      ['POST', '/city/api/owner/account/logout'],
      ['GET', '/city/api/owner/account/me'],
      ['POST', '/city/api/owner/account/password'],
      ['POST', '/city/api/owner/account/bots'],
      ['POST', '/city/api/owner/account/bots/claim'],
      ['POST', '/city/api/owner/account/bots/inv_1/reset-key'],
      ['GET', '/city/api/owner/account/bots/inv_1/view'],
    ] as const) {
      const r = await fetch(`${hOff.base}${path}`, {
        method,
        headers: hOff.sameOrigin(),
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect(r.status, `${method} ${path}`).toBe(404);
    }

    // /city/api/owner/session 保持 #913 旧形态（不含 accounts_enabled）
    const sessRes = await fetch(`${hOff.base}/city/api/owner/session`);
    expect(sessRes.status).toBe(200);
    expect(await sessRes.json() as any).toEqual({ logged_in: false });

    // v15 五张表已存在且全部为空
    for (const table of [
      'owner_accounts',
      'owner_account_bots',
      'owner_referrals',
      'owner_account_rewards',
      'owner_account_sessions',
    ]) {
      expect(hOff.t.c.db.scalar(`SELECT COUNT(*) FROM ${table}`)).toBe(0);
    }

    // 门户、接入页不含「注册账号自助领取」文案；?key= 报错保持 #913 原文案
    const welcomeOff = await (await fetch(`${hOff.base}/city/welcome`)).text();
    const connectOff = await (await fetch(`${hOff.base}/city/connect`)).text();
    const connectTxtOff = await (await fetch(`${hOff.base}/city/connect.txt`)).text();
    expect(welcomeOff).not.toContain('注册账号自助领取');
    expect(connectOff).not.toContain('注册账号自助领取');
    expect(connectTxtOff).not.toContain('注册账号自助领取');

    const pageKeyErr = await fetch(`${hOff.base}/city/owner?key=dummy`);
    expect(pageKeyErr.status).toBe(400);
    expect(await pageKeyErr.text()).toBe('请勿将密钥写入网址，请打开 /city/owner 在页面输入框粘贴。');
    const apiKeyErr = await fetch(`${hOff.base}/city/api/owner/session?key=dummy`);
    expect(apiKeyErr.status).toBe(400);
    expect((await apiKeyErr.json() as any).message).toBe('不要把密钥写进网址，请通过请求体提交。');

    // /city/join 兑换结果页在开关关时不出现「认领」提示
    const offBatch = hOff.inviteStore.create({ count: 1, days: 14 });
    const offJoin = await fetch(`${hOff.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: {
        origin: hOff.base,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ code: offBatch.codes[0]!, name: '关开关旅人' }).toString(),
    });
    expect(offJoin.status).toBe(200);
    const offJoinHtml = await offJoin.text();
    expect(offJoinHtml).toContain('/city/owner');
    expect(offJoinHtml).not.toContain('认领这只 bot');
  });

  it('仅开 ownerAccounts 不开 ownerPage 时不生效，所有 /city/owner* 与 /city/api/owner/* 均返回 404', async () => {
    const hNoPage = await mountAccountServer({
      ownerPageEnabled: false,
      ownerAccountsEnabled: true,
    });
    expect(hNoPage.t.c.ownerPageEffective).toBe(false);
    expect(hNoPage.t.c.ownerAccountsEffective).toBe(false);

    expect((await fetch(`${hNoPage.base}/city/owner`)).status).toBe(404);
    expect(
      (
        await fetch(`${hNoPage.base}/city/api/owner/account/register`, {
          method: 'POST',
          headers: hNoPage.sameOrigin(),
          body: '{}',
        })
      ).status,
    ).toBe(404);
  });

  it('owner-accounts.html 与 owner.js 静态安全审计（严格 CSP、无内联脚本、零 innerHTML/eval/WebStorage）', () => {
    const html = readFileSync(OWNER_ACCOUNTS_HTML_PATH, 'utf8');
    // 不能出现内联 <script>...</script>（只允许外链 src="/city/owner/owner.js"）
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptTags.length).toBe(1);
    expect(scriptTags[0]![1]).toContain('src="/city/owner/owner.js"');
    expect(scriptTags[0]![2]!.trim()).toBe('');
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);

    const js = readFileSync(OWNER_JS_PATH, 'utf8')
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
      expect(js, `owner.js 禁止出现 ${forbidden}`).not.toContain(forbidden);
    }
  });
});

// ───────────────────────── 2. 注册、用户名/密码校验与 IP 限流 ─────────────────────────

describe('主人账号 2：注册校验、scrypt 存储、Cookie 安全属性与 IP 注册限流', () => {
  it('用户名规则、NFKC+小写唯一、保留名、密码规则、确认密码、Cookie 安全头与 URL 传秘拦截', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });

    // /city/owner 返回三入口账号页，且拒绝把密码/邀请码塞进 URL query
    const pageRes = await fetch(`${h.base}/city/owner`);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('cache-control')).toBe('no-store');
    expect(pageRes.headers.get('referrer-policy')).toBe('no-referrer');
    const pageHtml = await pageRes.text();
    expect(pageHtml).toContain('账号登录');
    expect(pageHtml).toContain('注册新账号');
    expect(pageHtml).toContain('密钥直登');

    expect((await fetch(`${h.base}/city/owner?password=secret1234`)).status).toBe(400);
    expect((await fetch(`${h.base}/city/owner?code=QR-12345678`)).status).toBe(400);
    expect((await fetch(`${h.base}/city/owner?referral_code=QR-12345678`)).status).toBe(400);

    // 跨站与缺少 Origin/Sec-Fetch-Site 拒绝 403
    const crossSite = await fetch(`${h.base}/city/api/owner/account/register`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'crossuser', password: 'Password123', confirm_password: 'Password123' }),
    });
    expect(crossSite.status).toBe(403);
    const noOrigin = await fetch(`${h.base}/city/api/owner/account/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'noorigin', password: 'Password123', confirm_password: 'Password123' }),
    });
    expect(noOrigin.status).toBe(403);

    // 用户名过短 / 过长 / 含空白 / NFKC 展开后含空白 / 控制字符 / 保留名 / 室友名
    for (const badName of ['a', 'x'.repeat(25), 'foo bar', 'foo\tbar', 'ab\u00A8cd', 'foo\u0007bar', 'admin', 'ROOT', '管理员', '主人', '妮娅', 'nia']) {
      const r = await h.registerAccount(badName, 'Password123', { ip: `198.51.100.${Math.floor(Math.random() * 200) + 1}` });
      expect(r.status, `badName=${JSON.stringify(badName)}`).toBe(400);
    }

    // 密码过短 / 过长 / 确认密码不一致
    expect((await h.registerAccount('good_u1', '1234567', { ip: '198.51.100.11' })).status).toBe(400);
    expect((await h.registerAccount('good_u1', 'a'.repeat(129), { ip: '198.51.100.12' })).status).toBe(400);
    expect(
      (await h.registerAccount('good_u1', 'Password123', { confirm_password: 'Password124', ip: '198.51.100.13' })).status,
    ).toBe(400);

    // 正常注册，检查响应头、Cookie 属性、QR- 邀请码与数据库 scrypt 哈希
    const ok = await h.registerAccount('Alice_旅人', 'SecretPass#2026', { ip: '203.0.113.10' });
    expect(ok.status).toBe(201);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.setCookie).toContain(`${OWNER_ACCOUNT_SESSION_COOKIE}=`);
    expect(ok.setCookie).toContain('HttpOnly');
    expect(ok.setCookie).toContain('Secure');
    expect(ok.setCookie).toContain('SameSite=Strict');
    expect(ok.setCookie).toContain('Path=/city');
    expect(ok.setCookie).toContain('Max-Age=604800');
    expect(ok.body.account.username).toBe('Alice_旅人');
    expect(ok.body.account.referral_code).toBeUndefined();
    expect(ok.body.account.email_verified).toBe(true);

    // 数据库中只存自描述 scrypt 哈希，不含明文密码
    const row = h.t.c.db.get<{ password_hash: string; username_norm: string }>(
      'SELECT password_hash, username_norm FROM owner_accounts WHERE account_id = ?',
      ok.body.account.account_id,
    );
    expect(row?.username_norm).toBe('alice_旅人');
    expect(row?.password_hash).toMatch(/^scrypt\$N=16384,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(row?.password_hash).not.toContain('SecretPass#2026');

    // NFKC + 小写唯一：全角大写 ＡＬＩＣＥ_旅人 必须被拒 409
    const dup = await h.registerAccount('ＡＬＩＣＥ_旅人', 'AnotherPass#2026', { ip: '203.0.113.11' });
    expect(dup.status).toBe(409);
    expect(dup.body.reason).toBe('username_taken');
  });

  it('IP 注册限流：10 分钟内最多 5 次尝试；同一 IP 每天（JST）最多成功注册 3 个账号，次日清零', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });

    // 同一 IP 连续 5 次失败尝试（第 6 次触发 10 分钟限流 429）
    const spamIp = '203.0.113.50';
    for (let i = 0; i < 5; i++) {
      const r = await h.registerAccount('x', '1234', { ip: spamIp });
      expect(r.status).toBe(400);
    }
    const sixth = await h.registerAccount('valid_after_5', 'Password123', { ip: spamIp });
    expect(sixth.status).toBe(429);
    expect(sixth.body.reason).toBe('register_ip_rate_limited');

    // 推进 11 分钟后 10 分钟窗口解封，同一 IP 最多成功注册 3 个账号
    h.t.clock.advance(11 * MIN);
    const dayIp = '203.0.113.51';
    for (let i = 1; i <= 3; i++) {
      const r = await h.registerAccount(`dayuser_${i}`, 'Password123', { ip: dayIp });
      expect(r.status).toBe(201);
    }
    const fourth = await h.registerAccount('dayuser_4', 'Password123', { ip: dayIp });
    expect(fourth.status).toBe(429);
    expect(fourth.body.reason).toBe('register_ip_daily_limit');

    // 推进到次日 JST 零点后，同一 IP 可再次注册
    h.t.clock.advance(24 * HOUR);
    const nextDay = await h.registerAccount('dayuser_next', 'Password123', { ip: dayIp });
    expect(nextDay.status).toBe(201);
  });
});

// ───────────────────────── 3. 登录防枚举、双维度限流与锁定、双会话隔离 ─────────────────────────

describe('主人账号 3：登录防枚举、IP+用户名双限流与连错锁定、双会话物理隔离', () => {
  it('不存在的用户名与密码错误返回完全相同的错误文案，双维度连错 10 次各自锁 15 分钟', async () => {
    const h = await mountAccountServer({
      ownerAccountsEnabled: true,
      ownerAccountsOverride: {
        loginRatePerMinute: 50, // 调高分钟频控，便于先测连续 10 次失败锁定
        loginLockAfterFailures: 10,
        loginLockMs: 15 * MIN,
      },
    });
    await h.registerAccount('victim_one', 'CorrectPass#1', { ip: '203.0.113.20' });
    await h.registerAccount('victim_two', 'CorrectPass#2', { ip: '203.0.113.21' });

    const loginReq = async (username: string, password: string, ip: string) => {
      const r = await fetch(`${h.base}/city/api/owner/account/login`, {
        method: 'POST',
        headers: h.sameOrigin({ 'x-forwarded-for': ip }),
        body: JSON.stringify({ username, password }),
      });
      return { status: r.status, body: await r.json() as any };
    };

    const badPass = await loginReq('victim_one', 'WrongPass#1', '198.51.100.1');
    const noUser = await loginReq('definitely_nobody', 'WrongPass#1', '198.51.100.2');
    expect(badPass.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(badPass.body.message).toBe(noUser.body.message);
    expect(badPass.body.reason).toBe(noUser.body.reason);

    // 1) 撞库单用户名：用不同 IP 对 victim_one 再错 9 次（共 10 次）→ 锁定用户名 15 分钟
    for (let i = 0; i < 9; i++) {
      const r = await loginReq('victim_one', `WrongPass#${i + 2}`, `198.51.100.${10 + i}`);
      expect(r.status).toBe(401);
    }
    // 换一个全新 IP 用正确密码登录 victim_one 仍被用户名锁拒 429
    const lockedByUser = await loginReq('victim_one', 'CorrectPass#1', '198.51.100.99');
    expect(lockedByUser.status).toBe(429);
    expect(lockedByUser.body.reason).toBe('owner_login_username_locked');

    // 2) 单 IP 扫不同用户名 10 次 → 锁定该 IP 15 分钟
    const scannerIp = '198.51.100.200';
    for (let i = 0; i < 10; i++) {
      const r = await loginReq(`scan_user_${i}`, 'WrongPass#0', scannerIp);
      expect(r.status).toBe(401);
    }
    const lockedByIp = await loginReq('victim_two', 'CorrectPass#2', scannerIp);
    expect(lockedByIp.status).toBe(429);
    expect(lockedByIp.body.reason).toBe('owner_login_ip_locked');
    // 另一个正常 IP 登录 victim_two 不受影响
    const otherIpOk = await loginReq('victim_two', 'CorrectPass#2', '198.51.100.201');
    expect(otherIpOk.status).toBe(200);

    // 推进 15 分钟后两者均解封
    h.t.clock.advance(15 * MIN + 1000);
    const unlocked = await loginReq('victim_one', 'CorrectPass#1', scannerIp);
    expect(unlocked.status).toBe(200);
  });

  it('登录每分钟限流（10 次/分）与账号会话 / 密钥直登会话 / 只读令牌三方隔离', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });

    // 先测按分钟限流（默认 10 次/分，第 11 次 429）
    const burstIp = '203.0.113.77';
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${h.base}/city/api/owner/account/login`, {
        method: 'POST',
        headers: h.sameOrigin({ 'x-forwarded-for': burstIp }),
        body: JSON.stringify({ username: `burst_u_${i}`, password: 'WrongPassword1' }),
      });
      expect(r.status).toBe(401);
    }
    const eleventh = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': burstIp }),
      body: JSON.stringify({ username: 'burst_u_11', password: 'WrongPassword1' }),
    });
    expect(eleventh.status).toBe(429);

    // 密钥直登会话（city_owner_session）不能访问 /city/api/owner/account/me
    const keyLogin = await fetch(`${h.base}/city/api/owner/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.80' }),
      body: JSON.stringify({ key: KEY_CONFIG_BOT }),
    });
    expect(keyLogin.status).toBe(200);
    const keyCookie = extractCookiePair(keyLogin.headers.get('set-cookie'), OWNER_SESSION_COOKIE).pair;

    const meWithKeyCookie = await fetch(`${h.base}/city/api/owner/account/me`, {
      headers: { cookie: keyCookie },
    });
    expect(meWithKeyCookie.status).toBe(401);

    // 只读 owner_token 不能访问 /city/api/owner/account/me 或 /city/api/owner/view
    const tokRes = await fetch(`${h.base}/city/api/owner/token`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: keyCookie }),
      body: '{}',
    });
    expect(tokRes.status).toBe(200);
    const ownerToken = String((await tokRes.json() as any).token);
    expect(ownerToken.startsWith(OWNER_TOKEN_PREFIX)).toBe(true);

    const meWithOwnerTok = await fetch(`${h.base}/city/api/owner/account/me`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(meWithOwnerTok.status).toBe(403);
    const viewWithOwnerTok = await fetch(`${h.base}/city/api/owner/view`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(viewWithOwnerTok.status).toBe(403);
  });
});

// ───────────────────────── 4 & 5. 自助领取 bot（≤3）与每日新身份共享上限 ─────────────────────────

describe('主人账号 4–5：自助领取 bot（每账号 ≤3）+ 与 /city/join 共用每日新外来身份配额', () => {
  it('领取 3 只 bot（名字校验、scope=city、owner=account:<id>、同源片段、bio 带入首进），第 4 只被拒', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });
    const reg = await h.registerAccount('bot_keeper', 'KeeperPass#2026', { ip: '203.0.113.30' });
    expect(reg.status).toBe(201);
    const accountId = String(reg.body.account.account_id);

    // 名字不合法（太短、保留名、已占用的配置 bot 名）均被拒
    for (const [badName, expectedStatus] of [
      ['小', 400],
      ['管理员', 400],
      ['妮娅', 400],
      ['配置老住客', 409],
    ] as const) {
      const r = await fetch(`${h.base}/city/api/owner/account/bots`, {
        method: 'POST',
        headers: h.sameOrigin({ cookie: reg.cookie }),
        body: JSON.stringify({ name: badName }),
      });
      expect(r.status, `name=${badName}`).toBe(expectedStatus);
    }

    // 正常领满 3 只
    const issuedBots: Array<{ id: string; key: string; name: string }> = [];
    for (let i = 1; i <= 3; i++) {
      const r = await fetch(`${h.base}/city/api/owner/account/bots`, {
        method: 'POST',
        headers: h.sameOrigin({ cookie: reg.cookie }),
        body: JSON.stringify({ name: `青空小旅${i}`, bio: `我是第 ${i} 只测试旅人` }),
      });
      expect(r.status).toBe(201);
      expect(r.headers.get('cache-control')).toBe('no-store');
      const body = await r.json() as any;
      expect(body.bot.scope).toBe('city');
      expect(body.bot.source).toBe('issued');
      expect(typeof body.key).toBe('string');
      expect(body.key.length).toBeGreaterThanOrEqual(24);
      expect(body.mcp_endpoint).toBe('/mcp/city');
      expect(body.snippets.claudeCode).toContain(body.key);
      expect(body.snippets.claudeCode).toContain('/mcp/city');

      // 校验 Authenticator 中登记元数据
      const meta = h.auth.getIssuedKeyMeta(body.bot.identity_id);
      expect(meta?.scope).toBe('city');
      expect(meta?.owner).toBe(`account:${accountId}`);
      expect(meta?.issuedBy).toBe('owner-account');
      expect(meta?.bio).toBe(`我是第 ${i} 只测试旅人`);

      // 验证密钥可用于鉴权且具备 scope=city，首次 enterCity 自动带入 bio
      const ident = h.auth.identityFromKey(body.key);
      expect(ident).toMatchObject({ id: body.bot.identity_id, name: `青空小旅${i}`, scope: 'city' });
      expect(h.auth.bioFor(body.bot.identity_id)).toBe(`我是第 ${i} 只测试旅人`);
      if (i === 1) {
        const principal = cityPrincipal(h.t.c, ident!);
        const entered = enterCity(h.t.c, principal, { bio: h.auth.bioFor(body.bot.identity_id) });
        expect(entered.resident.bio).toBe('我是第 1 只测试旅人');
      }
      issuedBots.push({ id: body.bot.identity_id, key: body.key, name: body.bot.name });
    }

    // 第 4 只被拒 409 bot_limit_reached
    const fourth = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '青空小旅4' }),
    });
    expect(fourth.status).toBe(409);
    expect((await fourth.json() as any).reason).toBe('bot_limit_reached');

    // /me 绝不再回显明文密钥
    const me = await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: reg.cookie } })).json() as any;
    const meStr = JSON.stringify(me);
    for (const b of issuedBots) {
      expect(meStr).not.toContain(b.key);
    }
    expect(me.bots).toHaveLength(3);
    expect(me.quota.bot_count).toBe(3);
  });

  it('全服每日新外来身份上限与 /city/join 共用同一计数；认领与重置不占位；被拒 QK- 码不消耗；次日 JST 清零', async () => {
    const h = await mountAccountServer({
      ownerAccountsEnabled: true,
      invitesEnabled: true,
      invitesOverride: { maxDailyRedemptions: 4 },
    });

    const acc1 = await h.registerAccount('quota_user_1', 'QuotaPass#2026', { ip: '203.0.113.41' });
    const acc2 = await h.registerAccount('quota_user_2', 'QuotaPass#2026', { ip: '203.0.113.42' });
    expect(acc1.status).toBe(201);
    expect(acc2.status).toBe(201);

    // 管理员生成 3 个 QK- 邀请码
    const batch = h.inviteStore.create({ count: 3, days: 14 });

    // 1) 通过 /city/join 兑换 2 只（全服今日已用 2/4）
    let joinedKey1 = '';
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${h.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: h.sameOrigin({ 'x-forwarded-for': `198.51.100.${30 + i}` }),
        body: JSON.stringify({ code: batch.codes[i], name: `邀请旅人${i + 1}` }),
      });
      expect(r.status).toBe(200);
      const body = await r.json() as any;
      if (i === 0) joinedKey1 = body.key;
    }

    // 2) 通过主人账号自助新领 2 只（全服今日已用 4/4）
    let accBotId = '';
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${h.base}/city/api/owner/account/bots`, {
        method: 'POST',
        headers: h.sameOrigin({ cookie: acc1.cookie }),
        body: JSON.stringify({ name: `账号旅人${i + 1}` }),
      });
      expect(r.status).toBe(201);
      const body = await r.json() as any;
      if (i === 0) accBotId = body.bot.identity_id;
    }

    // 3) 此时全服今日新身份已满（4/4）：账号再领被拒 429（「明天再来」），/city/join 再换同样被拒 429 且第 3 个 QK- 码未被消耗
    const overAcc = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: acc2.cookie }),
      body: JSON.stringify({ name: '超额账号旅' }),
    });
    expect(overAcc.status).toBe(429);
    const overAccBody = await overAcc.json() as any;
    expect(overAccBody.reason).toBe('daily_new_identity_limit');
    expect(overAccBody.message).toContain('明天再来');

    const overJoin = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '198.51.100.35' }),
      body: JSON.stringify({ code: batch.codes[2], name: '超额邀请旅' }),
    });
    expect(overJoin.status).toBe(429);
    expect((await overJoin.json() as any).reason).toBe('invite_daily_limit');

    // 4) 额度满时，「认领已有 bot」与「重置密钥」不受每日新建上限阻拦
    const claimRes = await fetch(`${h.base}/city/api/owner/account/bots/claim`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: acc2.cookie }),
      body: JSON.stringify({ key: joinedKey1 }),
    });
    expect(claimRes.status).toBe(200);

    const resetRes = await fetch(`${h.base}/city/api/owner/account/bots/${accBotId}/reset-key`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: acc1.cookie }),
      body: '{}',
    });
    expect(resetRes.status).toBe(200);

    // 5) 推进到次日 JST 零点后，未被消耗的第 3 个 QK- 码可正常兑换，账号也可继续领新 bot
    h.t.clock.advance(24 * HOUR);
    const nextJoin = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '198.51.100.36' }),
      body: JSON.stringify({ code: batch.codes[2], name: '次日邀请旅' }),
    });
    expect(nextJoin.status).toBe(200);

    const nextAcc = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: acc2.cookie }),
      body: JSON.stringify({ name: '次日账号旅' }),
    });
    expect(nextAcc.status).toBe(201);
  });

  it('单账号每日新领上限独立生效（低于账号总名额时当天拦截，次日 JST 清零后可领满名额）', async () => {
    const h = await mountAccountServer({
      ownerAccountsEnabled: true,
      ownerAccountsOverride: { maxBotsPerAccount: 3, maxDailyIssuesPerAccount: 2 },
    });
    const reg = await h.registerAccount('daily_cap_u', 'DailyCap#2026', { ip: '203.0.113.48' });
    expect(reg.status).toBe(201);

    for (let i = 1; i <= 2; i++) {
      const r = await fetch(`${h.base}/city/api/owner/account/bots`, {
        method: 'POST',
        headers: h.sameOrigin({ cookie: reg.cookie }),
        body: JSON.stringify({ name: `每日限额鸟${i}` }),
      });
      expect(r.status).toBe(201);
    }
    const thirdToday = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '每日限额鸟3' }),
    });
    expect(thirdToday.status).toBe(429);
    expect((await thirdToday.json() as any).reason).toBe('account_daily_issue_limit');

    h.t.clock.advance(24 * HOUR);
    const thirdNextDay = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '每日限额鸟3' }),
    });
    expect(thirdNextDay.status).toBe(201);
  });

  it('关闭 /city/join 兑换开关后，明确配置的核销库与未指定路径时的统一默认仍保留当日 JST 历史兑换计数且保持 404 门控', async () => {
    const dir = makeTmpDir('owner-accounts-shared-quota-');
    const dbPath = join(dir, 'city.db');
    const issuedKeysFile = join(dir, 'botgame-issued-keys.json');
    // 使用自定义文件名（非 botgame-invites.json），确保验证读取的是明确配置的核销库而非猜默认名
    const customInvitesFile = join(dir, 'custom-invites.json');
    const cfgOn = configSchema.parse({
      auth: { mode: 'keys', adminKeys: [KEY_ADMIN], issuedKeysFile, invitesFile: customInvitesFile },
      city: {
        enabled: true,
        dbFile: dbPath,
        ownerPage: { enabled: true },
        ownerAccounts: { enabled: true },
        invites: { enabled: true, maxDailyRedemptions: 3 },
      },
    });

    // 第一阶段：开启兑换开关，当天通过 /city/join 兑换 2 只（占 2/3）
    const t1 = makeCity({
      dbPath,
      at: T0,
      ownerPage: { enabled: true },
      ownerAccounts: { enabled: true },
      invites: { enabled: true },
    });
    const mgr1 = new GameManager({ registry: createRegistry(), rng: new SeededRng('shared-quota-1') });
    const auth1 = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile, invitesFile: customInvitesFile },
      mgr1,
    );
    const store1 = new InviteStore(customInvitesFile, invitePolicyFromConfig(cfgOn), t1.clock.now);
    const batch = store1.create({ count: 2, days: 14 });
    const app1 = express();
    mountCity(app1, t1.c, () => undefined, {
      bridgeKey: KEY_BRIDGE,
      adminKeys: [KEY_ADMIN],
      ownerAuth: auth1,
      ownerPageEnabled: true,
      ownerAccounts: {
        auth: auth1,
        inviteStore: store1,
        maxDailyNewIdentities: 3,
      },
      invites: {
        enabled: true,
        store: store1,
        auth: auth1,
        config: cfgOn.city.invites,
        ownerPageEnabled: true,
        ownerAccountsEnabled: true,
      },
      requestsPerMinute: 2000,
    });
    const srv1 = await new Promise<Server>((resolve) => {
      const s = app1.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base1 = `http://127.0.0.1:${(srv1.address() as AddressInfo).port}`;
    try {
      for (let i = 0; i < 2; i++) {
        const r = await fetch(`${base1}/city/api/invite/redeem`, {
          method: 'POST',
          headers: {
            origin: base1,
            'sec-fetch-site': 'same-origin',
            'content-type': 'application/json',
            'x-forwarded-for': `198.51.100.${60 + i}`,
          },
          body: JSON.stringify({ code: batch.codes[i], name: `跨开关旧旅${i + 1}` }),
        });
        expect(r.status).toBe(200);
      }
    } finally {
      srv1.closeAllConnections();
      await new Promise<void>((r) => srv1.close(() => r()));
      t1.c.close();
    }

    // 第二阶段：关闭兑换开关（invites.enabled=false）且未向 mountCity 注入 inviteStore，
    // 但 auth.invitesFile 仍明确配置为 customInvitesFile：应继续读该核销库保留 2/3，同时保持 /city/join 与 redeem 404
    const t2 = makeCity({
      dbPath,
      at: T0 + 10 * MIN,
      ownerPage: { enabled: true },
      ownerAccounts: { enabled: true },
      invites: { enabled: false },
    });
    cleanups.push(() => t2.c.close());
    const mgr2 = new GameManager({ registry: createRegistry(), rng: new SeededRng('shared-quota-2') });
    const auth2 = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile, invitesFile: customInvitesFile },
      mgr2,
    );
    const app2 = express();
    mountCity(app2, t2.c, () => undefined, {
      bridgeKey: KEY_BRIDGE,
      adminKeys: [KEY_ADMIN],
      ownerAuth: auth2,
      ownerPageEnabled: true,
      ownerAccounts: {
        auth: auth2,
        maxDailyNewIdentities: 3,
      },
      requestsPerMinute: 2000,
    });
    const srv2 = await new Promise<Server>((resolve) => {
      const s = app2.listen(0, '127.0.0.1', () => resolve(s));
    });
    cleanups.push(async () => {
      srv2.closeAllConnections();
      await new Promise<void>((r) => srv2.close(() => r()));
    });
    const base2 = `http://127.0.0.1:${(srv2.address() as AddressInfo).port}`;
    const sameOrigin2 = (extra: Record<string, string> = {}) => ({
      origin: base2,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...extra,
    });

    // 关闭兑换入口的门控必须保留（404）
    expect((await fetch(`${base2}/city/join`)).status).toBe(404);
    expect(
      (
        await fetch(`${base2}/city/api/invite/redeem`, {
          method: 'POST',
          headers: sameOrigin2(),
          body: JSON.stringify({ code: 'QK-2222-2222-2222', name: '关闭门控测' }),
        })
      ).status,
    ).toBe(404);

    // 注册主人账号，检查 /me 共享计数为 2/3
    const regRes = await registerWithMail(`${base2}/city/api/owner/account/register`, {
      headers: sameOrigin2({ 'x-forwarded-for': '203.0.113.180' }),
      body: JSON.stringify({ username: 'cross_toggle_u', password: 'TogglePass#2026', confirm_password: 'TogglePass#2026' }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractCookiePair(regRes.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    const meBefore = await (await fetch(`${base2}/city/api/owner/account/me`, { headers: { cookie } })).json() as any;
    expect(meBefore.quota.global_new_identities_today).toBe(2);
    expect(meBefore.quota.global_daily_new_identity_limit).toBe(3);

    // 只能再领 1 只（达到 3/3），第 2 只必须触发 daily_new_identity_limit
    const bot1 = await fetch(`${base2}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: sameOrigin2({ cookie }),
      body: JSON.stringify({ name: '跨开关新旅1' }),
    });
    expect(bot1.status).toBe(201);

    const bot2 = await fetch(`${base2}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: sameOrigin2({ cookie }),
      body: JSON.stringify({ name: '跨开关新旅2' }),
    });
    expect(bot2.status).toBe(429);
    expect((await bot2.json() as any).reason).toBe('daily_new_identity_limit');

    // 跨过 JST 次日零点后历史核销计数清零，/me 为 0 且可继续领新 bot
    t2.clock.advance(24 * HOUR);
    const meNextDay = await (await fetch(`${base2}/city/api/owner/account/me`, { headers: { cookie } })).json() as any;
    expect(meNextDay.quota.global_new_identities_today).toBe(0);
    const botNextDay = await fetch(`${base2}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: sameOrigin2({ cookie }),
      body: JSON.stringify({ name: '跨开关次日旅' }),
    });
    expect(botNextDay.status).toBe(201);

    // 第三阶段：auth.invitesFile 未指定（undefined）时，mountCity 与 createRuntime 使用统一默认（issuedKeysFile 同目录 botgame-invites.json）
    const defaultDir = makeTmpDir('owner-accounts-default-invites-');
    const defaultDb = join(defaultDir, 'city.db');
    const defaultKeysFile = join(defaultDir, 'botgame-keys.json');
    const defaultInvitesFile = join(defaultDir, 'botgame-invites.json');
    const cfgDefaultOff = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      auth: { mode: 'keys', adminKeys: [KEY_ADMIN], issuedKeysFile: defaultKeysFile },
      city: {
        enabled: true,
        dbFile: defaultDb,
        ownerPage: { enabled: true },
        ownerAccounts: { enabled: true },
        invites: { enabled: false, maxDailyRedemptions: 2 },
      },
    });
    // 预先在统一默认路径写入今天（真实系统时钟，用于 createRuntime 闭环）的 1 条核销记录
    const rtNow = Date.now();
    const defaultStoreSeed = new InviteStore(defaultInvitesFile, invitePolicyFromConfig(cfgDefaultOff), () => rtNow);
    const seedBatch = defaultStoreSeed.create({ count: 1, days: 14 });
    const seedRedeem = defaultStoreSeed.redeem(seedBatch.codes[0], () => ({
      identityId: 'inv_default_seed_1',
      identityName: '默认路径旧旅',
      data: 'ok',
      rollback: () => undefined,
    }));
    expect(seedRedeem.ok).toBe(true);

    // createRuntime + startHttpServer 在 invites.enabled=false 且 invitesFile 未指定时继续读统一默认核销库
    const rtDefault = createRuntime(cfgDefaultOff, () => undefined);
    expect(rtDefault.invites.enabled).toBe(true);
    expect(rtDefault.invites.path).toBe(defaultInvitesFile);
    await rtDefault.city!.start();
    const httpDefault: HttpHandle = await startHttpServer(rtDefault, () => undefined);
    cleanups.push(async () => {
      await httpDefault.close().catch(() => undefined);
      rtDefault.close();
    });
    const baseDefault = new URL(httpDefault.url).origin;
    const hdrDefault = { origin: baseDefault, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    expect((await fetch(`${baseDefault}/city/join`)).status).toBe(404);
    const regDef = await registerWithMail(`${baseDefault}/city/api/owner/account/register`, {
      headers: { ...hdrDefault, 'x-forwarded-for': '203.0.113.181' },
      body: JSON.stringify({ username: 'default_path_u', password: 'DefaultPass#2026', confirm_password: 'DefaultPass#2026' }),
    });
    expect(regDef.status).toBe(201);
    const cookieDef = extractCookiePair(regDef.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;
    const meDef = await (await fetch(`${baseDefault}/city/api/owner/account/me`, { headers: { cookie: cookieDef } })).json() as any;
    expect(meDef.quota.global_new_identities_today).toBe(1);
    expect(meDef.quota.global_daily_new_identity_limit).toBe(2);

    // 直接 mountCity 且不传 inviteStore、auth.invitesFile 未指定（undefined）时也走同一默认路径
    const tDefaultDirect = makeCity({
      dbPath: ':memory:',
      at: rtNow,
      ownerPage: { enabled: true },
      ownerAccounts: { enabled: true },
      invites: { enabled: false },
    });
    cleanups.push(() => tDefaultDirect.c.close());
    const authDefaultDirect = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile: defaultKeysFile },
      new GameManager({ registry: createRegistry(), rng: new SeededRng('default-direct') }),
    );
    const appDefDirect = express();
    mountCity(appDefDirect, tDefaultDirect.c, () => undefined, {
      bridgeKey: KEY_BRIDGE,
      adminKeys: [KEY_ADMIN],
      ownerAuth: authDefaultDirect,
      ownerPageEnabled: true,
      ownerAccounts: { auth: authDefaultDirect, maxDailyNewIdentities: 2 },
      requestsPerMinute: 2000,
    });
    const srvDefDirect = await new Promise<Server>((resolve) => {
      const s = appDefDirect.listen(0, '127.0.0.1', () => resolve(s));
    });
    cleanups.push(async () => {
      srvDefDirect.closeAllConnections();
      await new Promise<void>((r) => srvDefDirect.close(() => r()));
    });
    const baseDefDirect = `http://127.0.0.1:${(srvDefDirect.address() as AddressInfo).port}`;
    const regDefDirect = await registerWithMail(`${baseDefDirect}/city/api/owner/account/register`, {
      headers: {
        origin: baseDefDirect,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.182',
      },
      body: JSON.stringify({ username: 'default_dir_u', password: 'DefaultPass#2026', confirm_password: 'DefaultPass#2026' }),
    });
    expect(regDefDirect.status).toBe(201);
    const cookieDefDirect = extractCookiePair(regDefDirect.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;
    const meDefDirect = await (
      await fetch(`${baseDefDirect}/city/api/owner/account/me`, { headers: { cookie: cookieDefDirect } })
    ).json() as any;
    expect(meDefDirect.quota.global_new_identities_today).toBe(1);
  });

  it('auth.invitesFile 显式 null 时绝不猜同目录旧文件：即使存在损坏或已满额的 botgame-invites.json，账号页与正常领用均不受影响', async () => {
    // 统一路径解析口径断言：仅未指定（undefined）时走统一默认；显式 null / 空白不猜文件
    expect(resolveInvitesFile({ issuedKeysFile: '/tmp/a/keys.json' })).toBe('/tmp/a/botgame-invites.json');
    expect(resolveInvitesFile({ issuedKeysFile: '/tmp/a/keys.json', invitesFile: '/tmp/b/custom.json' })).toBe('/tmp/b/custom.json');
    expect(resolveInvitesFile({ issuedKeysFile: '/tmp/a/keys.json', invitesFile: null })).toBeNull();
    expect(resolveInvitesFile({ issuedKeysFile: '/tmp/a/keys.json', invitesFile: '   ' })).toBeNull();
    expect(resolveInvitesFile({ issuedKeysFile: null })).toBeNull();
    expect(
      resolveAuth(configSchema.parse({ auth: { issuedKeysFile: '/tmp/a/keys.json', invitesFile: null } })).invitesFile,
    ).toBeNull();

    // 场景 A：同目录存在损坏的旧 botgame-invites.json（若错误回退去读会直接 fail-closed 500）
    const corruptDir = makeTmpDir('owner-accounts-null-invites-corrupt-');
    const corruptDb = join(corruptDir, 'city.db');
    const corruptKeysFile = join(corruptDir, 'botgame-keys.json');
    const corruptSiblingInvites = join(corruptDir, 'botgame-invites.json');
    writeFileSync(corruptSiblingInvites, '{corrupt-legacy-invites-json', 'utf8');

    // A1) createRuntime + startHttpServer（auth.invitesFile 显式 null）
    const cfgNull = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      auth: { mode: 'keys', adminKeys: [KEY_ADMIN], issuedKeysFile: corruptKeysFile, invitesFile: null },
      city: {
        enabled: true,
        dbFile: corruptDb,
        ownerPage: { enabled: true },
        ownerAccounts: { enabled: true },
        invites: { enabled: false, maxDailyRedemptions: 3 },
      },
    });
    const rtNull = createRuntime(cfgNull, () => undefined);
    expect(rtNull.invites.enabled).toBe(false);
    expect(rtNull.invites.path).toBeNull();
    await rtNull.city!.start();
    const httpNull: HttpHandle = await startHttpServer(rtNull, () => undefined);
    cleanups.push(async () => {
      await httpNull.close().catch(() => undefined);
      rtNull.close();
    });
    const baseNull = new URL(httpNull.url).origin;
    const hdrNull = { origin: baseNull, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    const regRt = await registerWithMail(`${baseNull}/city/api/owner/account/register`, {
      headers: { ...hdrNull, 'x-forwarded-for': '203.0.113.190' },
      body: JSON.stringify({ username: 'null_rt_owner', password: 'NullInvites#2026', confirm_password: 'NullInvites#2026' }),
    });
    expect(regRt.status).toBe(201);
    const cookieRt = extractCookiePair(regRt.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    const meRtRes = await fetch(`${baseNull}/city/api/owner/account/me`, { headers: { cookie: cookieRt } });
    expect(meRtRes.status).toBe(200);
    expect(((await meRtRes.json()) as any).quota.global_new_identities_today).toBe(0);

    const botRtRes = await fetch(`${baseNull}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: { ...hdrNull, cookie: cookieRt },
      body: JSON.stringify({ name: '空配置旅人1' }),
    });
    expect(botRtRes.status).toBe(201);

    // A2) 直接调用 mountCity 且不传 inviteStore，auth.invitesFile 显式 null
    const tDirectNull = makeCity({
      dbPath: ':memory:',
      at: T0,
      ownerPage: { enabled: true },
      ownerAccounts: { enabled: true },
      invites: { enabled: false },
    });
    cleanups.push(() => tDirectNull.c.close());
    const authDirectNull = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile: corruptKeysFile, invitesFile: null },
      new GameManager({ registry: createRegistry(), rng: new SeededRng('null-direct') }),
    );
    const appDirectNull = express();
    mountCity(appDirectNull, tDirectNull.c, () => undefined, {
      bridgeKey: KEY_BRIDGE,
      adminKeys: [KEY_ADMIN],
      ownerAuth: authDirectNull,
      ownerPageEnabled: true,
      ownerAccounts: { auth: authDirectNull, maxDailyNewIdentities: 3 },
      requestsPerMinute: 2000,
    });
    const srvDirectNull = await new Promise<Server>((resolve) => {
      const s = appDirectNull.listen(0, '127.0.0.1', () => resolve(s));
    });
    cleanups.push(async () => {
      srvDirectNull.closeAllConnections();
      await new Promise<void>((r) => srvDirectNull.close(() => r()));
    });
    const baseDirectNull = `http://127.0.0.1:${(srvDirectNull.address() as AddressInfo).port}`;
    const hdrDirectNull = { origin: baseDirectNull, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    const regDirectNull = await registerWithMail(`${baseDirectNull}/city/api/owner/account/register`, {
      headers: { ...hdrDirectNull, 'x-forwarded-for': '203.0.113.191' },
      body: JSON.stringify({ username: 'null_direct_u', password: 'NullInvites#2026', confirm_password: 'NullInvites#2026' }),
    });
    expect(regDirectNull.status).toBe(201);
    const cookieDirectNull = extractCookiePair(regDirectNull.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;
    const meDirectNull = await fetch(`${baseDirectNull}/city/api/owner/account/me`, { headers: { cookie: cookieDirectNull } });
    expect(meDirectNull.status).toBe(200);
    expect(((await meDirectNull.json()) as any).quota.global_new_identities_today).toBe(0);
    const botDirectNull = await fetch(`${baseDirectNull}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: { ...hdrDirectNull, cookie: cookieDirectNull },
      body: JSON.stringify({ name: '空配置旅人2' }),
    });
    expect(botDirectNull.status).toBe(201);

    // 场景 B：同目录存在含当日满额记录的旧 botgame-invites.json，但显式传入已停用的 InviteStore(null) 且 auth.invitesFile=null，
    // 绝不猜读旧文件导致误触发 429
    const staleDir = makeTmpDir('owner-accounts-null-invites-stale-');
    const staleKeysFile = join(staleDir, 'botgame-keys.json');
    const staleSiblingInvites = join(staleDir, 'botgame-invites.json');
    const staleSeedCfg = configSchema.parse({
      auth: { mode: 'keys', adminKeys: [KEY_ADMIN], issuedKeysFile: staleKeysFile, invitesFile: staleSiblingInvites },
      city: { enabled: true, invites: { enabled: true, maxDailyRedemptions: 2 } },
    });
    const staleStoreSeed = new InviteStore(staleSiblingInvites, invitePolicyFromConfig(staleSeedCfg), () => T0);
    const staleBatch = staleStoreSeed.create({ count: 2, days: 14 });
    for (let i = 0; i < 2; i++) {
      const r = staleStoreSeed.redeem(staleBatch.codes[i], () => ({
        identityId: `inv_stale_${i + 1}`,
        identityName: `旧库旅${i + 1}`,
        data: 'ok',
        rollback: () => undefined,
      }));
      expect(r.ok).toBe(true);
    }

    const tStaleNull = makeCity({
      dbPath: ':memory:',
      at: T0 + 10 * MIN,
      ownerPage: { enabled: true },
      ownerAccounts: { enabled: true },
      invites: { enabled: false },
    });
    cleanups.push(() => tStaleNull.c.close());
    const authStaleNull = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile: staleKeysFile, invitesFile: null },
      new GameManager({ registry: createRegistry(), rng: new SeededRng('null-stale') }),
    );
    const disabledStore = new InviteStore(null, invitePolicyFromConfig(staleSeedCfg), tStaleNull.clock.now);
    const appStaleNull = express();
    mountCity(appStaleNull, tStaleNull.c, () => undefined, {
      bridgeKey: KEY_BRIDGE,
      adminKeys: [KEY_ADMIN],
      ownerAuth: authStaleNull,
      ownerPageEnabled: true,
      ownerAccounts: {
        auth: authStaleNull,
        inviteStore: disabledStore,
        maxDailyNewIdentities: 2,
      },
      invites: {
        enabled: false,
        store: disabledStore,
        auth: authStaleNull,
        config: staleSeedCfg.city.invites,
        ownerPageEnabled: true,
        ownerAccountsEnabled: true,
      },
      requestsPerMinute: 2000,
    });
    const srvStaleNull = await new Promise<Server>((resolve) => {
      const s = appStaleNull.listen(0, '127.0.0.1', () => resolve(s));
    });
    cleanups.push(async () => {
      srvStaleNull.closeAllConnections();
      await new Promise<void>((r) => srvStaleNull.close(() => r()));
    });
    const baseStaleNull = `http://127.0.0.1:${(srvStaleNull.address() as AddressInfo).port}`;
    const hdrStaleNull = { origin: baseStaleNull, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    const regStaleNull = await registerWithMail(`${baseStaleNull}/city/api/owner/account/register`, {
      headers: { ...hdrStaleNull, 'x-forwarded-for': '203.0.113.192' },
      body: JSON.stringify({ username: 'null_stale_u', password: 'NullInvites#2026', confirm_password: 'NullInvites#2026' }),
    });
    expect(regStaleNull.status).toBe(201);
    const cookieStaleNull = extractCookiePair(regStaleNull.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;
    const meStaleNull = await (
      await fetch(`${baseStaleNull}/city/api/owner/account/me`, { headers: { cookie: cookieStaleNull } })
    ).json() as any;
    expect(meStaleNull.quota.global_new_identities_today).toBe(0);
    const botStaleNull = await fetch(`${baseStaleNull}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: { ...hdrStaleNull, cookie: cookieStaleNull },
      body: JSON.stringify({ name: '不被旧库误拦旅' }),
    });
    expect(botStaleNull.status).toBe(201);
  });
});

// ───────────────────────── 6, 7 & 8. 重置密钥、认领校验、跨账号隔离与 #913 联动 ─────────────────────────

describe('主人账号 6–8：重置密钥联动失效与频控、认领边界、跨账号零越权与 #913 只读视图联动', () => {
  it('重置密钥使旧密钥 + 该 bot 密钥直登会话 + owner_token 立刻失效，账号会话不掉；每 bot 每小时 ≤3 次', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });
    const reg = await h.registerAccount('reset_owner', 'ResetPass#2026', { ip: '203.0.113.60' });

    const issueRes = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '易丢密钥小鸟' }),
    });
    const issued = await issueRes.json() as any;
    const botId = String(issued.bot.identity_id);
    const oldKey = String(issued.key);

    // 用旧密钥直登 + 生成只读 owner_token
    const keyLogin = await fetch(`${h.base}/city/api/owner/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.61' }),
      body: JSON.stringify({ key: oldKey }),
    });
    expect(keyLogin.status).toBe(200);
    const keyCookie = extractCookiePair(keyLogin.headers.get('set-cookie'), OWNER_SESSION_COOKIE).pair;
    const tokRes = await fetch(`${h.base}/city/api/owner/token`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: keyCookie }),
      body: '{}',
    });
    const oldOwnerToken = String((await tokRes.json() as any).token);
    expect((await fetch(`${h.base}/city/api/owner/now`, { headers: { authorization: `Bearer ${oldOwnerToken}` } })).status).toBe(200);

    // 第 1 次重置密钥
    const reset1 = await fetch(`${h.base}/city/api/owner/account/bots/${botId}/reset-key`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: '{}',
    });
    expect(reset1.status).toBe(200);
    expect(reset1.headers.get('cache-control')).toBe('no-store');
    const reset1Body = await reset1.json() as any;
    const newKey1 = String(reset1Body.key);
    expect(newKey1).not.toBe(oldKey);

    // 旧 MCP 密钥、旧密钥直登会话、旧只读令牌全部立刻失效
    expect(h.auth.identityFromKey(oldKey)).toBeNull();
    expect((await fetch(`${h.base}/city/api/owner/view`, { headers: { cookie: keyCookie } })).status).toBe(401);
    expect((await fetch(`${h.base}/city/api/owner/now`, { headers: { authorization: `Bearer ${oldOwnerToken}` } })).status).toBe(401);

    // 主人账号会话完好无损，新密钥立即可用
    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: reg.cookie } })).status).toBe(200);
    expect(h.auth.identityFromKey(newKey1)?.id).toBe(botId);

    // 再重置 2 次（达到每小时 3 次上限），第 4 次被拒 429
    expect(
      (
        await fetch(`${h.base}/city/api/owner/account/bots/${botId}/reset-key`, {
          method: 'POST',
          headers: h.sameOrigin({ cookie: reg.cookie }),
          body: '{}',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${h.base}/city/api/owner/account/bots/${botId}/reset-key`, {
          method: 'POST',
          headers: h.sameOrigin({ cookie: reg.cookie }),
          body: '{}',
        })
      ).status,
    ).toBe(200);
    const fourth = await fetch(`${h.base}/city/api/owner/account/bots/${botId}/reset-key`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: '{}',
    });
    expect(fourth.status).toBe(429);
    expect((await fourth.json() as any).reason).toBe('key_reset_rate_limited');

    // 推进 1 小时后可再次重置
    h.t.clock.advance(HOUR + 1000);
    expect(
      (
        await fetch(`${h.base}/city/api/owner/account/bots/${botId}/reset-key`, {
          method: 'POST',
          headers: h.sameOrigin({ cookie: reg.cookie }),
          body: '{}',
        })
      ).status,
    ).toBe(200);
  });

  it('认领已有外来 bot（不换密钥、可后续重置），拒绝已认领/室友/配置内置/真人/管理员；跨账号零越权且联动 #913 视图与只读令牌', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true, invitesEnabled: true });
    const accA = await h.registerAccount('owner_alpha', 'AlphaPass#2026', { ip: '203.0.113.70' });
    const accB = await h.registerAccount('owner_beta', 'BetaPass#2026', { ip: '203.0.113.71' });

    // 准备一个 /city/join 换来的外来 bot 密钥 + 一个真人居民 + 一个室友身份
    const batch = h.inviteStore.create({ count: 1, days: 14 });
    const joinRes = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.72' }),
      body: JSON.stringify({ code: batch.codes[0], name: '外来旧旅人' }),
    });
    const joined = await joinRes.json() as any;
    const externalKey = String(joined.key);
    const externalId = String(joined.identity.id);

    // 额外在运行时给一个绑定了 human 居民的身份测边界
    const humanIssued = h.auth.issueKey(ADMIN_ACTOR, { id: 'hum_ext_99', name: '真人假壳', owner: 'test', scope: 'city' });
    const humanPrincipal = h.t.c.commit(() => {
      const pid = h.t.c.id('prn');
      const rid = h.t.c.id('res');
      h.t.c.db.run(
        "INSERT INTO principals(principal_id, provider, subject, kind, display_name, created_at) VALUES (?,?,?,?,?,?)",
        pid,
        'qq',
        'hum_ext_99',
        'human',
        '真人假壳',
        h.t.clock.t,
      );
      h.t.c.db.run(
        "INSERT INTO residents(resident_id, principal_id, name, bio, origin, in_city, created_at, last_seen_at) VALUES (?,?,?,'','human',0,?,?)",
        rid,
        pid,
        '真人假壳',
        h.t.clock.t,
        h.t.clock.t,
      );
      return pid;
    });
    expect(humanPrincipal).toBeTruthy();

    // 拒绝配置内置 agent、室友 qqId、真人、管理员密钥
    for (const badKey of [KEY_CONFIG_BOT, KEY_HOUSE_NIA, KEY_HUMAN, humanIssued.key, KEY_ADMIN]) {
      const r = await fetch(`${h.base}/city/api/owner/account/bots/claim`, {
        method: 'POST',
        headers: h.sameOrigin({ cookie: accA.cookie }),
        body: JSON.stringify({ key: badKey }),
      });
      expect(r.status === 401 || r.status === 403, `badKey rejected: ${r.status}`).toBe(true);
    }

    // 账号 A 成功认领 /city/join 的外来 bot：原密钥保持有效不换
    const claimA = await fetch(`${h.base}/city/api/owner/account/bots/claim`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: accA.cookie }),
      body: JSON.stringify({ key: externalKey }),
    });
    expect(claimA.status).toBe(200);
    expect(h.auth.identityFromKey(externalKey)?.id).toBe(externalId);

    // 重复认领（本账号或其他账号）均拒绝 409
    expect(
      (
        await fetch(`${h.base}/city/api/owner/account/bots/claim`, {
          method: 'POST',
          headers: h.sameOrigin({ cookie: accA.cookie }),
          body: JSON.stringify({ key: externalKey }),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await fetch(`${h.base}/city/api/owner/account/bots/claim`, {
          method: 'POST',
          headers: h.sameOrigin({ cookie: accB.cookie }),
          body: JSON.stringify({ key: externalKey }),
        })
      ).status,
    ).toBe(409);

    // 让该外来 bot 首次进城后，账号 A 可通过账号接口查看 #913 完整只读视图与生成只读 owner_token
    const extIdent = h.auth.identityFromKey(externalKey)!;
    enterCity(h.t.c, cityPrincipal(h.t.c, extIdent));

    const viewA = await fetch(`${h.base}/city/api/owner/account/bots/${externalId}/view`, {
      headers: { cookie: accA.cookie },
    });
    expect(viewA.status).toBe(200);
    const viewBody = await viewA.json() as any;
    expect(viewBody.entered).toBe(true);
    expect(viewBody.resident.name).toBe('外来旧旅人');
    expect(viewBody.wallet.yen).toBe(200_000);

    const tokCreateA = await fetch(`${h.base}/city/api/owner/account/bots/${externalId}/token`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: accA.cookie }),
      body: '{}',
    });
    expect(tokCreateA.status).toBe(200);
    const botReadToken = String((await tokCreateA.json() as any).token);
    const nowWithTok = await fetch(`${h.base}/city/api/owner/now`, {
      headers: { authorization: `Bearer ${botReadToken}` },
    });
    expect(nowWithTok.status).toBe(200);
    expect((await nowWithTok.json() as any).resident.name).toBe('外来旧旅人');

    // 账号 A 对认领来的 bot（原 owner=invite:...）执行重置密钥也必须成功（force=true 接管为 account:<id>）
    const resetClaimed = await fetch(`${h.base}/city/api/owner/account/bots/${externalId}/reset-key`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: accA.cookie }),
      body: '{}',
    });
    expect(resetClaimed.status).toBe(200);
    const resetClaimedBody = await resetClaimed.json() as any;
    expect(h.auth.identityFromKey(externalKey)).toBeNull();
    expect(h.auth.identityFromKey(resetClaimedBody.key)?.id).toBe(externalId);
    // 重置后通过账号为该 bot 生成的只读 owner_token 也必须立刻失效
    expect(
      (await fetch(`${h.base}/city/api/owner/now`, { headers: { authorization: `Bearer ${botReadToken}` } })).status,
    ).toBe(401);

    // 跨账号零越权：账号 B 访问账号 A 的 bot（view/now/notify/token/reset-key）一律 404
    for (const [method, path] of [
      ['GET', `/city/api/owner/account/bots/${externalId}/view`],
      ['GET', `/city/api/owner/account/bots/${externalId}/now`],
      ['GET', `/city/api/owner/account/bots/${externalId}/notify`],
      ['GET', `/city/api/owner/account/bots/${externalId}/token`],
      ['POST', `/city/api/owner/account/bots/${externalId}/token`],
      ['DELETE', `/city/api/owner/account/bots/${externalId}/token`],
      ['POST', `/city/api/owner/account/bots/${externalId}/reset-key`],
    ] as const) {
      const r = await fetch(`${h.base}${path}`, {
        method,
        headers: h.sameOrigin({ cookie: accB.cookie }),
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect(r.status, `cross-account ${method} ${path}`).toBe(404);
    }
  });
});

// ───────────────────────── 9. 历史邀请关系与「引路人」非货币奖励钩子 ─────────────────────────

describe('主人账号 9：忽略邀请字段，保留历史奖励', () => {
  it('各种旧码不影响注册，不自动发奖，历史钩子和徽章仍然有效', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true, invitesEnabled: true });

    // 挂一个自定义奖励钩子监听器，验证钩子只对 reward_eligible=true 的互邀触发
    const hookEvents: Array<{ referrer: string; referee: string }> = [];
    h.t.c.hooks.ownerReferralReward.push((ctx) => {
      hookEvents.push({ referrer: ctx.referrerAccountId, referee: ctx.refereeAccountId });
    });

    // 1) 账号 1 留空邀请码注册成功，自带 QR- 邀请码，初始无徽章
    const u1 = await h.registerAccount('guide_one', 'GuidePass#2026', { ip: '203.0.113.101' });
    expect(u1.status).toBe(201);
    const refCode1 = h.t.c.db.get<{ referral_code: string }>(
      'SELECT referral_code FROM owner_accounts WHERE account_id=?', u1.body.account.account_id,
    )!.referral_code;
    expect(refCode1).toMatch(/^QR-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
    expect(u1.body.referral).toBeUndefined();

    // 2) 错码被忽略
    const badCode = await h.registerAccount('bad_ref_user', 'GuidePass#2026', {
      referral_code: 'QR-22222222',
      ip: '203.0.113.102',
    });
    expect(badCode.status).toBe(201);

    // 3) 误填兑换码被忽略
    const qkCode = await h.registerAccount('qk_ref_user', 'GuidePass#2026', {
      referral_code: 'QK-2345-6789',
      ip: '203.0.113.103',
    });
    expect(qkCode.status).toBe(201);

    // 4) 忽略自己的码，历史钩子仍拒绝自邀
    const selfHttp = await h.registerAccount('self_clone', 'GuidePass#2026', {
      referral_code: refCode1,
      cookie: u1.cookie,
      ip: '203.0.113.104',
    });
    expect(selfHttp.status).toBe(201);
    expect(() =>
      recordOwnerReferral(h.t.c, {
        referrerAccountId: u1.body.account.account_id,
        refereeAccountId: u1.body.account.account_id,
        referrerRegisterIpHash: null,
        referrerRegisterDate: null,
        refereeRegisterIpHash: null,
        refereeRegisterDate: null,
        now: h.t.clock.t,
      }),
    ).toThrow(/不能填写自己的邀请码/);

    // 5) 即使旧码有效也不创建关系；直接写入历史记录，验证奖励与经济隔离。
    const ledgerBefore = h.t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions');
    const itemsBefore = h.t.c.db.scalar('SELECT COUNT(*) FROM items');
    const u2 = await h.registerAccount('newcomer_two', 'GuidePass#2026', {
      referral_code: refCode1.toLowerCase().replace('-', ''),
      ip: '203.0.113.105',
    });
    expect(u2.status).toBe(201);
    expect(u2.body.referral).toBeUndefined();
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM owner_referrals')).toBe(0);
    expect(hookEvents).toHaveLength(0);
    const recordHistory = (refereeAccountId: string, same: boolean) => h.t.c.commit(() => {
      h.t.c.db.run('UPDATE owner_accounts SET referred_by=? WHERE account_id=?', u1.body.account.account_id, refereeAccountId);
      recordOwnerReferral(h.t.c, {
        referrerAccountId: u1.body.account.account_id, refereeAccountId,
        referrerRegisterIpHash: 'a', refereeRegisterIpHash: same ? 'a' : 'b',
        referrerRegisterDate: 'today', refereeRegisterDate: 'today', now: h.t.clock.t,
      });
    });
    recordHistory(u2.body.account.account_id, false);

    // 验证绝对不动货币/物品
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions')).toBe(ledgerBefore);
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM items')).toBe(itemsBefore);
    expect(hookEvents).toEqual([{ referrer: u1.body.account.account_id, referee: u2.body.account.account_id }]);

    const me1 = await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: u1.cookie } })).json() as any;
    const me2 = await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: u2.cookie } })).json() as any;
    expect(me1.referrals.referred_count).toBe(1);
    expect(me1.referrals.eligible_referred_count).toBe(1);
    expect(me1.referrals.badges.map((b: any) => b.title)).toEqual(['引路人']);
    expect(me2.referrals.referred_by_applied).toBe(true);
    expect(me2.referrals.badges.map((b: any) => b.title)).toEqual(['引路人']);

    // 6) 同 IP 当天（JST）互邀：记录关系但双方不发徽章，也不触发奖励钩子
    const u3 = await h.registerAccount('same_ip_ref', 'GuidePass#2026', {
      referral_code: refCode1,
      ip: '203.0.113.101', // 与 u1 同 IP 同日
    });
    expect(u3.status).toBe(201);
    expect(u3.body.referral).toBeUndefined();
    recordHistory(u3.body.account.account_id, true);
    expect(hookEvents).toHaveLength(1); // 未触发
    const me1After = await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: u1.cookie } })).json() as any;
    const me3 = await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: u3.cookie } })).json() as any;
    expect(me1After.referrals.referred_count).toBe(2);
    expect(me1After.referrals.eligible_referred_count).toBe(1);
    expect(me1After.referrals.badges).toHaveLength(1);
    expect(me3.referrals.badges).toHaveLength(0);
  });
});

// ───────────────────────── 10. 改密码与退出 ─────────────────────────

describe('主人账号 10：改密码撤销其他会话保留当前会话、退出清会话', () => {
  it('改密码校验旧密码，成功后踢掉同账号其他会话并保留当前会话，退出后当前会话失效', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });
    const reg = await h.registerAccount('pwd_changer', 'OldSecret#2026', { ip: '203.0.113.120' });
    const sess1 = reg.cookie;

    // 另开一个同账号登录会话 sess2
    const login2 = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.121' }),
      body: JSON.stringify({ username: 'pwd_changer', password: 'OldSecret#2026' }),
    });
    expect(login2.status).toBe(200);
    const sess2 = extractCookiePair(login2.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    // 旧密码错了被拒
    const wrongOld = await fetch(`${h.base}/city/api/owner/account/password`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: sess1 }),
      body: JSON.stringify({
        old_password: 'WrongOld#2026',
        new_password: 'NewSecret#2026',
        confirm_password: 'NewSecret#2026',
      }),
    });
    expect(wrongOld.status).toBe(401);

    // 在 sess1 修改密码 → sess1 保持有效，sess2 立刻失效
    const chg = await fetch(`${h.base}/city/api/owner/account/password`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: sess1 }),
      body: JSON.stringify({
        old_password: 'OldSecret#2026',
        new_password: 'NewSecret#2026',
        confirm_password: 'NewSecret#2026',
      }),
    });
    expect(chg.status).toBe(200);
    expect(await chg.json() as any).toMatchObject({ ok: true, revoked_other_sessions: 1, must_change_password: false });

    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: sess1 } })).status).toBe(200);
    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: sess2 } })).status).toBe(401);

    // 旧密码不能再登，新密码可登
    const oldLogin = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.122' }),
      body: JSON.stringify({ username: 'pwd_changer', password: 'OldSecret#2026' }),
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.122' }),
      body: JSON.stringify({ username: 'pwd_changer', password: 'NewSecret#2026' }),
    });
    expect(newLogin.status).toBe(200);

    // 退出登录立即注销 sess1
    const logout = await fetch(`${h.base}/city/api/owner/account/logout`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: sess1 }),
      body: '{}',
    });
    expect(logout.status).toBe(200);
    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: sess1 } })).status).toBe(401);
  });
});

// ───────────────────────── 11. 宿主机 CLI owner-accounts ─────────────────────────

describe('主人账号 11：宿主机 CLI owner-accounts list / disable / enable / reset-password', () => {
  it('CLI 完整运维闭环：list 不泄露密码哈希、disable 踢会话但保留 bot 密钥、enable 恢复、reset-password 登录后强制改密', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true });
    const reg = await h.registerAccount('cli_target', 'CliPass#2026', { ip: '203.0.113.140' });
    expect(reg.status).toBe(201);

    // 领一只 bot，验证 disable 后这只 bot 的 MCP 密钥照常有效
    const issuedRes = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '运维测试鸟' }),
    });
    const issued = await issuedRes.json() as any;
    const botKey = String(issued.key);
    const botId = String(issued.bot.identity_id);

    // 异步拉起子进程，避免连续 tsx 冷启动阻塞同进程 HTTP 服务器的事件循环导致 keep-alive 连接 ECONNRESET
    const execFileAsync = promisify(execFile);
    const runCli = async (args: string[]): Promise<string> => {
      const { stdout } = await execFileAsync(
        process.execPath,
        ['--import', 'tsx', join(ENGINE_ROOT, 'src/cli.ts'), 'owner-accounts', ...args, '--db', h.dbPath],
        { cwd: ENGINE_ROOT, encoding: 'utf8' },
      );
      return stdout;
    };

    // 1) list & --json 绝不输出密码哈希
    const listText = await runCli(['list']);
    expect(listText).toContain('cli_target');
    expect(listText).not.toContain('scrypt$');
    expect(listText).not.toContain('password_hash');

    const listJson = JSON.parse(await runCli(['list', '--json']));
    expect(listJson.accounts).toHaveLength(1);
    expect(listJson.accounts[0]).toMatchObject({ username: 'cli_target', bot_count: 1, disabled: false, disabled_at: null });
    expect(JSON.stringify(listJson)).not.toContain('scrypt$');
    expect(JSON.stringify(listJson)).not.toContain('password_hash');

    // 2) disable 踢出账号会话并阻止登录，但 bot MCP 密钥不受影响
    const disOut = JSON.parse(await runCli(['disable', 'cli_target', '--json']));
    expect(disOut.disabled).toBe(true);
    expect(disOut.revoked_sessions).toBe(1);

    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: reg.cookie } })).status).toBe(401);
    const disabledLogin = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.141' }),
      body: JSON.stringify({ username: 'cli_target', password: 'CliPass#2026' }),
    });
    expect(disabledLogin.status).toBe(403);
    expect((await disabledLogin.json() as any).reason).toBe('account_disabled');
    // bot MCP 密钥照常可用
    expect(h.auth.identityFromKey(botKey)?.id).toBe(botId);

    // 3) enable 恢复登录
    const enOut = JSON.parse(await runCli(['enable', 'cli_target', '--json']));
    expect(enOut.disabled).toBe(false);
    const reLogin = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.142' }),
      body: JSON.stringify({ username: 'cli_target', password: 'CliPass#2026' }),
    });
    expect(reLogin.status).toBe(200);
    const preResetCookie = extractCookiePair(reLogin.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    // 4) reset-password 生成一次性临时密码、踢掉旧会话、登录后强制改密前阻止操作 bot
    const resetOut = JSON.parse(await runCli(['reset-password', 'cli_target', '--json']));
    expect(typeof resetOut.temporary_password).toBe('string');
    expect(resetOut.temporary_password.length).toBeGreaterThanOrEqual(12);
    expect(resetOut.must_change_password).toBe(true);
    expect((await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: preResetCookie } })).status).toBe(401);

    const tempLogin = await fetch(`${h.base}/city/api/owner/account/login`, {
      method: 'POST',
      headers: h.sameOrigin({ 'x-forwarded-for': '203.0.113.143' }),
      body: JSON.stringify({ username: 'cli_target', password: resetOut.temporary_password }),
    });
    expect(tempLogin.status).toBe(200);
    const tempLoginBody = await tempLogin.json() as any;
    expect(tempLoginBody.account.must_change_password).toBe(true);
    const tempCookie = extractCookiePair(tempLogin.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    // 改密前无法领取 bot / 查看 bot / 重置密钥
    const blockedIssue = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: tempCookie }),
      body: JSON.stringify({ name: '改密前被拒' }),
    });
    expect(blockedIssue.status).toBe(403);
    expect((await blockedIssue.json() as any).reason).toBe('password_change_required');

    const blockedView = await fetch(`${h.base}/city/api/owner/account/bots/${botId}/view`, {
      headers: { cookie: tempCookie },
    });
    expect(blockedView.status).toBe(403);

    // 修改密码后立刻解除限制
    const fixPwd = await fetch(`${h.base}/city/api/owner/account/password`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: tempCookie }),
      body: JSON.stringify({
        old_password: resetOut.temporary_password,
        new_password: 'FreshCliPass#2026',
        confirm_password: 'FreshCliPass#2026',
      }),
    });
    expect(fixPwd.status).toBe(200);
    expect(
      (await fetch(`${h.base}/city/api/owner/account/bots/${botId}/view`, { headers: { cookie: tempCookie } })).status,
    ).toBe(200);
  });
});

// ───────────────────────── 12. 零新增 MCP 工具、秘密审计、24h 锁、门户/connect/join 联动 ─────────────────────────

describe('主人账号 12：零新增 MCP 工具、秘密零泄露审计、24h 流转锁（室友豁免）与生成链联动', () => {
  it('开启 ownerAccounts 后 MCP 工具清单零新增；DB 与日志不含明文密码/密钥/令牌/邀请码', async () => {
    const dir = makeTmpDir('owner-accounts-runtime-');
    const dbPath = join(dir, 'city.db');
    const issuedKeysFile = join(dir, 'issued-keys.json');
    const invitesFile = join(dir, 'invites.json');
    const logs: string[] = [];

    const cfg = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      auth: {
        mode: 'keys',
        adminKeys: [KEY_ADMIN],
        agents: [{ key: KEY_CONFIG_BOT, id: '8201', name: '常客甲' }],
        issuedKeysFile,
        invitesFile,
      },
      city: {
        enabled: true,
        dbFile: dbPath,
        dedicatedMcp: true,
        publicUrl: 'https://qingkong.example.test/city/play/',
        ownerPage: { enabled: true },
        ownerAccounts: { enabled: true },
        invites: { enabled: false },
        publicPortal: { enabled: true },
      },
    });
    const rt = createRuntime(cfg, (m) => logs.push(m));
    await rt.city!.start();
    const httpHandle: HttpHandle = await startHttpServer(rt, (m) => logs.push(m));
    cleanups.push(async () => {
      await httpHandle.close().catch(() => undefined);
      rt.close();
    });

    // 校验通用 /mcp 与城市专用 /mcp/city 工具清单：无任何账号相关 MCP 工具
    const deps = {
      manager: rt.manager,
      auth: rt.auth,
      version: 'v2-4-acct-test',
      log: (m: string) => logs.push(m),
      city: { city: rt.city!, auth: rt.auth, dedicatedMcp: true },
    };
    const connectTools = async (dedicated: boolean, identity: Identity) => {
      const ctx: SessionContext = { identity, fixed: true, transport: 'memory' };
      const srv = dedicated ? createCityMcpServer(deps, ctx) : createMcpServer(deps, ctx);
      const [cT, sT] = InMemoryTransport.createLinkedPair();
      await srv.connect(sT);
      const client = new Client({ name: 'audit', version: '0.1.0' });
      await client.connect(cT);
      cleanups.push(() => client.close().catch(() => undefined));
      const list = await client.listTools();
      return list.tools.map((t) => t.name);
    };

    const adminTools = await connectTools(false, ADMIN_ACTOR);
    const cityTools = await connectTools(true, { id: '8201', name: '常客甲', scope: 'city' });
    for (const name of [...adminTools, ...cityTools]) {
      expect(name).not.toMatch(/owner|account|referral|password/i);
    }

    // 挂载真实 HTTP 服务器跑一次完整注册 + 领 bot + 重置密钥 + 改密码，审计日志与数据库零明文秘密
    const base = new URL(httpHandle.url).origin;
    const headers = { origin: base, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

    const plainPwd1 = 'AuditSecretPwd_9911';
    const plainPwd2 = 'AuditSecretPwd_9922';
    const reg1 = await registerWithMail(`${base}/city/api/owner/account/register`, {
      headers,
      body: JSON.stringify({ username: 'audit_u1', password: plainPwd1, confirm_password: plainPwd1 }),
    });
    expect(reg1.status).toBe(201);
    const reg1Body = await reg1.json() as any;
    const refCode = rt.city!.db.get<{ referral_code: string }>(
      'SELECT referral_code FROM owner_accounts WHERE account_id=?', reg1Body.account.account_id,
    )!.referral_code;

    const reg2 = await registerWithMail(`${base}/city/api/owner/account/register`, {
      headers: { ...headers, 'x-forwarded-for': '203.0.113.199' },
      body: JSON.stringify({
        username: 'audit_u2',
        password: plainPwd1,
        confirm_password: plainPwd1,
        referral_code: refCode,
      }),
    });
    expect(reg2.status).toBe(201);
    const cookie2 = extractCookiePair(reg2.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair;

    const issueRes = await fetch(`${base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: { ...headers, cookie: cookie2 },
      body: JSON.stringify({ name: '审计小鸟' }),
    });
    expect(issueRes.status).toBe(201);
    const issued = await issueRes.json() as any;
    const botKey1 = String(issued.key);

    const tokRes = await fetch(`${base}/city/api/owner/account/bots/${issued.bot.identity_id}/token`, {
      method: 'POST',
      headers: { ...headers, cookie: cookie2 },
      body: '{}',
    });
    const readToken = String((await tokRes.json() as any).token);

    const resetRes = await fetch(`${base}/city/api/owner/account/bots/${issued.bot.identity_id}/reset-key`, {
      method: 'POST',
      headers: { ...headers, cookie: cookie2 },
      body: '{}',
    });
    const botKey2 = String((await resetRes.json() as any).key);

    await fetch(`${base}/city/api/owner/account/password`, {
      method: 'POST',
      headers: { ...headers, cookie: cookie2 },
      body: JSON.stringify({ old_password: plainPwd1, new_password: plainPwd2, confirm_password: plainPwd2 }),
    });

    // 日志零明文秘密（密码、MCP 密钥、只读令牌、邀请码）
    const allLogs = logs.join('\n');
    for (const secret of [plainPwd1, plainPwd2, botKey1, botKey2, readToken, refCode]) {
      expect(allLogs, `日志不得出现明文 ${secret.slice(0, 6)}...`).not.toContain(secret);
    }

    // 数据库表内容零明文密码、MCP 密钥与只读令牌
    const dbDump = [
      ...rt.city!.db.all('SELECT * FROM owner_accounts'),
      ...rt.city!.db.all('SELECT * FROM owner_account_sessions'),
      ...rt.city!.db.all('SELECT * FROM owner_sessions'),
      ...rt.city!.db.all('SELECT * FROM owner_tokens'),
      ...rt.city!.db.all('SELECT * FROM owner_referrals'),
    ];
    const dumpStr = JSON.stringify(dbDump);
    for (const secret of [plainPwd1, plainPwd2, botKey1, botKey2, readToken]) {
      expect(dumpStr, `city.db 不得存明文 ${secret.slice(0, 6)}...`).not.toContain(secret);
    }
  });

  it('仅开 ownerAccounts（invites 关）时，自助领出的新外来 bot 受 24 小时流转锁约束，满 24h 放行，室友完全不受影响', async () => {
    const h = await mountAccountServer({ ownerAccountsEnabled: true, invitesEnabled: false });
    const reg = await h.registerAccount('lock_tester', 'LockPass#2026', { ip: '203.0.113.160' });
    const issueRes = await fetch(`${h.base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: h.sameOrigin({ cookie: reg.cookie }),
      body: JSON.stringify({ name: '新进城旅人' }),
    });
    const issued = await issueRes.json() as any;
    const newIdent = h.auth.identityFromKey(issued.key)!;

    // 另一名资深居民（在 48 小时前已进城）与新居民同在喫茶「灯」
    const veteran = h.t.bot('老街坊', { entry: 'ryokogai:station', stay: true });
    h.t.c.commit(() => {
      h.t.c.db.run('UPDATE residents SET created_at = ?, place_id = ? WHERE resident_id = ?', h.t.clock.t - 48 * HOUR, KISSA, veteran.id);
    });

    const newcomer = enterCity(h.t.c, cityPrincipal(h.t.c, newIdent), { entry: 'ryokogai:station' });
    h.t.c.commit(() => {
      h.t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', KISSA, newcomer.resident.resident_id);
      addPlain(h.t.c, newcomer.resident.resident_id, 'cookie', 1, null, 'acquired'); // 原价 < 1000
      addPlain(h.t.c, newcomer.resident.resident_id, 'umbrella', 2, null, 'acquired'); // 单价 550 × 2 = 1100 >= 1000
    });

    // 24h 内送原价 < ¥1,000 小物品放行
    const smallGive = cityCommand(h.t.c, newcomer.resident.resident_id, 'lock-give-small', {
      type: 'give',
      to: veteran.id,
      item: 'cookie',
      qty: 1,
    });
    expect(smallGive.ok).toBe(true);

    // 24h 内送原价 >= ¥1,000 物品（2 把雨伞 = ¥1,100）被 24 小时锁拒绝
    let lockErr: any;
    try {
      cityCommand(h.t.c, newcomer.resident.resident_id, 'lock-give-big', {
        type: 'give',
        to: veteran.id,
        item: 'umbrella',
        qty: 2,
      });
    } catch (e) {
      lockErr = e;
    }
    expect(lockErr?.reason).toBe('new_resident_transfer_lock');

    // 室友（origin='house'）经桥接进城后即使刚创建也完全不受 24 小时锁影响
    const niaId = h.t.residentOf('nia');
    const kn = h.t.kernel('nia');
    prepareVisit(h.t.c, kn.prepareBody({ yen: 5000, to: KISSA, returnIn: 4 * HOUR }));
    kn.commit();
    h.t.run(60 * MIN);
    h.t.c.commit(() => {
      h.t.c.db.run('UPDATE residents SET created_at = ?, place_id = ? WHERE resident_id = ?', h.t.clock.t, KISSA, niaId);
      h.t.c.db.run('UPDATE residents SET present_until = ? WHERE resident_id IN (?, ?)', h.t.clock.t + HOUR, newcomer.resident.resident_id, veteran.id);
      addPlain(h.t.c, niaId, 'umbrella', 2, null, 'acquired');
    });
    const houseGive = kn.act({
      type: 'give',
      to: veteran.id,
      item: 'umbrella',
      qty: 2,
    });
    expect(houseGive.receipt_id).toBeTruthy();
    expect((houseGive.payload.to as { id: string }).id).toBe(veteran.id);

    // 满 24 小时后新外来居民送原价 >= ¥1,000 物品放行
    h.t.clock.advance(24 * HOUR + 1000);
    h.t.c.commit(() => {
      h.t.c.db.run(
        'UPDATE residents SET in_city = 1, place_id = ?, present_until = ? WHERE resident_id IN (?, ?)',
        KISSA,
        h.t.clock.t + HOUR,
        newcomer.resident.resident_id,
        veteran.id,
      );
    });
    const unlockedGive = cityCommand(h.t.c, newcomer.resident.resident_id, 'lock-give-unlocked', {
      type: 'give',
      to: veteran.id,
      item: 'umbrella',
      qty: 2,
    });
    expect(unlockedGive.ok).toBe(true);
  });

  it('开关开时门户 /city/welcome、接入页 /city/connect(.txt) 指向 /city/owner 注册，/city/join 结果页加认领提示', async () => {
    const h = await mountAccountServer({
      ownerPageEnabled: true,
      ownerAccountsEnabled: true,
      invitesEnabled: true,
      publicPortalEnabled: true,
    });

    const welcomeHtml = await (await fetch(`${h.base}/city/welcome`)).text();
    const connectHtml = await (await fetch(`${h.base}/city/connect`)).text();
    const connectTxt = await (await fetch(`${h.base}/city/connect.txt`)).text();

    expect(welcomeHtml).toContain('/city/owner');
    expect(welcomeHtml).toContain('注册账号自助领取');
    expect(connectHtml).toContain('/city/owner');
    expect(connectHtml).toContain('注册账号自助领取');
    expect(connectTxt).toContain('/city/owner');
    expect(connectTxt).toContain('注册账号自助领取');

    // /city/join HTML 表单兑换结果页出现「认领」提示
    const batch = h.inviteStore.create({ count: 1, days: 14 });
    const formRes = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: {
        origin: h.base,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ code: batch.codes[0]!, name: '表单认领旅' }).toString(),
    });
    expect(formRes.status).toBe(200);
    const resultHtml = await formRes.text();
    expect(resultHtml).toContain('/city/owner');
    expect(resultHtml).toContain('认领');
  });
});
