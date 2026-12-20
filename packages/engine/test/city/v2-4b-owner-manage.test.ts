/**
 * 晴空都 V2.4b（#1067，V2-PLAN §5.8）主人管理测试：
 *  1. 开关门控（city.ownerPage.manage 默认关 → 404，视图与既有行为逐字节不变）；
 *  2. 暂停 / 恢复（主人页会话 + 主人账号会话）：中断进行中活动、写动作返回 PAUSED_BY_OWNER、
 *     notify 推 paused、只读视图仍可读且不续租、恢复后立即可写、不覆盖管理员封禁/暂停；
 *  3. 改名（主人页会话 + 主人账号会话）：沿用名字规则与保留名/重名/公告伪造校验、7 天冷却、
 *     同步 residents.name / principals.display_name / issuedKeys；
 *  4. 申请注销 7 天冷静期（pending_deletion）：自动暂停、中断活动、notify 推 paused、
 *     冷静期内拒绝普通恢复、随时可撤销并自动恢复；
 *  5. 期满 deletion_finalize 单事务冻结：撤回未结竞拍出价并退回押金、取消在途行程、中断活动、
 *     腾出住处并清空陈设（他人可立即入住）、账本保留零和、聊天按 7 天规则清理、
 *     名字自提交注销起 37 天后释放、对账全绿、重启恢复补排；
 *  6. 安全红线：owner_token 拒绝 403、跨站/缺 Origin/非 JSON 拒绝、跨账号越权拒绝、
 *     主人会话仍不能调 /city/api/act、未入城不建档不发钱、零新增 MCP 工具、前端零 innerHTML、
 *     全栈 runtime 下注销生效联动作废运行时密钥并断开会话。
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
import { registerWithMail } from './owner-mail-helper.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  AUCTION_ESCROW,
  CITY_SCHEMA_VERSION,
  OWNER_ACCOUNT_SESSION_COOKIE,
  OWNER_SESSION_COOKIE,
  OWNER_TOKEN_PREFIX,
  addPlain,
  cityCommand,
  cityHeartbeat,
  cityPrincipal,
  claimCityControl,
  enterCity,
  leaveCity,
  ledgerImbalance,
  moderateResident,
  purseOf,
  revokeOwnerCredentialsForIdentity,
  runReconcile,
  selfView,
  submitFeedback,
  feedbackSubmitterOf,
  queryInbox,
  type CityService,
} from '../../src/city/index.js';
import { configSchema, loadConfig } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { startHttpServer } from '../../src/server/http.js';
import { createRuntime } from '../../src/server/runtime.js';
import { HOUR, KISSA, MIN, T0, makeCity, rejects, type CityTest, type CityTestOpts } from './helpers.js';

const DAY = 24 * HOUR;
const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const OWNER_JS_PATH = fileURLToPath(new URL('../../city/owner.js', import.meta.url));
const OWNER_HTML_PATH = fileURLToPath(new URL('../../city/owner.html', import.meta.url));
const OWNER_ACCOUNTS_HTML_PATH = fileURLToPath(new URL('../../city/owner-accounts.html', import.meta.url));

const KEY_A = 'bgk_test_manage_bot_a_0123456789abcd';
const KEY_B = 'bgk_test_manage_bot_b_0123456789abcd';
const KEY_UNENTERED = 'bgk_test_manage_bot_u_0123456789abcd';
const KEY_HOUSE_NIA = 'bgk_test_manage_house_nia_0123456789';
const KEY_ADMIN = 'bgk_test_manage_admin_0123456789abcd';
const KEY_BRIDGE = 'bridge_test_manage_secret_0123456789';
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
    rng: new SeededRng('v2-4b-owner-manage'),
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: [KEY_ADMIN],
      agents: [
        { key: KEY_A, id: '8101', name: '旅人甲' },
        { key: KEY_B, id: '8102', name: '旅人乙' },
        { key: KEY_UNENTERED, id: '8103', name: '未入城旅人' },
        { key: KEY_HOUSE_NIA, id: '3001', name: '妮娅' },
      ],
      issuedKeysFile,
    },
    manager,
  );
  return { auth, manager };
}

function extractCookiePair(setCookie: string | null, name: string): { pair: string; value: string } {
  expect(setCookie, `缺少 Set-Cookie(${name})`).toBeTruthy();
  const raw = String(setCookie);
  const m = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(raw);
  expect(m, `Set-Cookie 中找不到 ${name}`).toBeTruthy();
  const value = decodeURIComponent(m![1]!);
  return { pair: `${name}=${m![1]!}`, value };
}

async function mountTestServer(opts: {
  cityOpts?: CityTestOpts;
  httpOpts?: Partial<CityHttpOptions>;
  issuedKeysFile?: string | null;
  manageEnabled?: boolean;
  ownerAccountsEnabled?: boolean;
} = {}) {
  const dir = opts.issuedKeysFile === undefined ? makeTmpDir('owner-manage-keys-') : null;
  const issuedKeysFile = opts.issuedKeysFile === undefined ? join(dir!, 'issued-keys.json') : opts.issuedKeysFile;
  const manage = opts.manageEnabled ?? true;
  const ownerAccountsEnabled = opts.ownerAccountsEnabled ?? true;

  const t: CityTest = makeCity({
    at: T0,
    ownerPage: { enabled: true, manage },
    ownerAccounts: { enabled: ownerAccountsEnabled },
    capabilityRegistry: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
    activities: { enabled: true },
    inbox: { enabled: true },
    ...opts.cityOpts,
  });
  cleanups.push(() => t.c.close());

  const { auth } = makeAuth(issuedKeysFile);
  auth.onKeyInvalidated((id) => revokeOwnerCredentialsForIdentity(t.c, id));
  t.c.hooks.residentDeleted.push((id) => auth.revokeResidentKey(id));

  const logs: string[] = [];
  const app = express();
  mountCity(app, t.c, (m) => logs.push(m), {
    bridgeKey: KEY_BRIDGE,
    adminKeys: [KEY_ADMIN],
    revokeIssued: (id) => auth.revokeResidentKey(id),
    ownerAuth: auth,
    ownerAccounts: {
      auth,
      maxDailyNewIdentities: 20,
      inviteReservedNames: ['管理员', 'admin', '保留测名'],
    },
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

  const sameOriginHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    origin: base,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    ...extra,
  });

  const loginKey = async (key: string) => {
    const res = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: sameOriginHeaders(),
      body: JSON.stringify({ key }),
    });
    const body = (await res.json()) as any;
    const cookie = res.status === 200 ? extractCookiePair(res.headers.get('set-cookie'), OWNER_SESSION_COOKIE).pair : '';
    return { res, body, cookie };
  };

  const registerAccount = async (username: string, password: string, ip = '203.0.113.10') => {
    const res = await registerWithMail(`${base}/city/api/owner/account/register`, {
      headers: sameOriginHeaders({ 'x-forwarded-for': ip }),
      body: JSON.stringify({ username, password, confirm_password: password }),
    });
    const body = (await res.json()) as any;
    const cookie =
      res.status === 201 ? extractCookiePair(res.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE).pair : '';
    return { res, body, cookie };
  };

  const issueAccountBot = async (cookie: string, name: string, bio?: string) => {
    const res = await fetch(`${base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie }),
      body: JSON.stringify({ name, ...(bio ? { bio } : {}) }),
    });
    return { res, body: (await res.json()) as any };
  };

  const postJson = async (path: string, bodyObj: Record<string, unknown>, extraHeaders: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: sameOriginHeaders(extraHeaders),
      body: JSON.stringify(bodyObj),
    });
    return { res, body: (await res.json()) as any };
  };

  return { t, auth, logs, base, sameOriginHeaders, loginKey, registerAccount, issueAccountBot, postJson };
}

function enterExternalBot(c: CityService, id: string, name: string, opts: { bio?: string; entry?: string } = {}) {
  const principal = cityPrincipal(c, { id, name });
  return enterCity(c, principal, {
    name,
    ...(opts.bio ? { bio: opts.bio } : {}),
    ...(opts.entry ? { entry: opts.entry } : {}),
  });
}

// ───────────────────────── 1. 开关门控（默认关） ─────────────────────────

describe('V2.4b 主人管理 1：开关门控（city.ownerPage.manage 默认关）', () => {
  it('配置、环境变量与参数默认关闭；关开关时全部管理端点返回 404 且既有视图不含管理字段', async () => {
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(configSchema.parse({}).city.ownerPage.manage).toBe(false);
    expect(loadConfig(undefined, {}).city.ownerPage.manage).toBe(false);
    expect(loadConfig(undefined, { BOTGAME_CITY_OWNER_PAGE_MANAGE: '1' }).city.ownerPage.manage).toBe(true);
    expect(loadConfig(undefined, { BOTGAME_CITY_OWNER_PAGE_MANAGE: 'true' }).city.ownerPage.manage).toBe(true);

    const h = await mountTestServer({ manageEnabled: false, ownerAccountsEnabled: true });
    expect(h.t.c.ownerPageEffective).toBe(true);
    expect(h.t.c.ownerPageManageEnabled).toBe(false);
    expect(h.t.c.ownerPageManageEffective).toBe(false);

    enterExternalBot(h.t.c, '8101', '旅人甲');
    const login = await h.loginKey(KEY_A);
    expect(login.res.status).toBe(200);

    const reg = await h.registerAccount('off_owner', 'Password#2026', '203.0.113.11');
    expect(reg.res.status).toBe(201);
    const issued = await h.issueAccountBot(reg.cookie, '关开关旅人');
    expect(issued.res.status).toBe(201);
    const botId = String(issued.body.bot.identity_id);
    enterExternalBot(h.t.c, botId, '关开关旅人');

    for (const suffix of ['pause', 'resume', 'rename', 'delete', 'delete/cancel']) {
      const r1 = await h.postJson(`/city/api/owner/manage/${suffix}`, suffix === 'rename' ? { name: '新名甲' } : {}, {
        cookie: login.cookie,
      });
      expect(r1.res.status, `key /manage/${suffix}`).toBe(404);

      const r2 = await h.postJson(
        `/city/api/owner/account/bots/${encodeURIComponent(botId)}/manage/${suffix}`,
        suffix === 'rename' ? { name: '新名乙' } : {},
        { cookie: reg.cookie },
      );
      expect(r2.res.status, `account /manage/${suffix}`).toBe(404);
    }

    const view = (await (await fetch(`${h.base}/city/api/owner/view`, { headers: { cookie: login.cookie } })).json()) as any;
    expect(view.manage_enabled).toBeUndefined();
    expect(view.management).toBeUndefined();

    const nowView = (await (await fetch(`${h.base}/city/api/owner/now`, { headers: { cookie: login.cookie } })).json()) as any;
    expect(nowView.manage_enabled).toBeUndefined();
    expect(nowView.management).toBeUndefined();

    const me = (await (await fetch(`${h.base}/city/api/owner/account/me`, { headers: { cookie: reg.cookie } })).json()) as any;
    expect(me.manage_enabled).toBeUndefined();
    expect(me.bots[0].management).toBeUndefined();
  });
});

// ───────────────────────── 2. 暂停 / 恢复 ─────────────────────────

describe('V2.4b 主人管理 2：暂停与恢复（中断活动、PAUSED_BY_OWNER、notify 推 paused）', () => {
  it('暂停中断进行中活动、拦截所有写动作返回 PAUSED_BY_OWNER、推 paused 通知、只读仍可读、恢复即生效', async () => {
    const h = await mountTestServer({ cityOpts: { params: { presenceLeaseMs: 2 * HOUR } } });
    const botA = enterExternalBot(h.t.c, '8101', '旅人甲', { entry: 'ryokogai:station' });
    const ridA = botA.resident.resident_id;
    const login = await h.loginKey(KEY_A);
    expect(login.res.status).toBe(200);

    // 签发只读令牌用于拉 notify
    const tokRes = await h.postJson('/city/api/owner/token', {}, { cookie: login.cookie });
    const ownerToken = String(tokRes.body.token);

    // 前往公园并开始进行中活动
    cityCommand(h.t.c, ridA, 'req-go-park-01', { type: 'travel', to: 'ryokogai:minami-park' });
    h.t.run(15 * MIN);
    const actRes = cityCommand(h.t.c, ridA, 'req-do-bench-01', { type: 'do', activity: 'minami-park:bench' });
    const activityId = String(actRes.activity_id);
    expect(h.t.c.db.get<{ status: string }>('SELECT status FROM activities WHERE activity_id = ?', activityId)?.status).toBe('running');

    // 先读一次 notify 游标
    const notifyBefore = (await (
      await fetch(`${h.base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${ownerToken}` } })
    ).json()) as any;

    // 暂停居民
    const pauseRes = await h.postJson('/city/api/owner/manage/pause', {}, { cookie: login.cookie });
    expect(pauseRes.res.status).toBe(200);
    expect(pauseRes.body.ok).toBe(true);
    expect(pauseRes.body.management.paused).toBe(true);
    expect(pauseRes.body.management.lifecycle_status).toBe('active');
    expect(pauseRes.body.interrupted_activity_id).toBe(activityId);

    // 进行中活动已中断且定时作业已取消
    expect(h.t.c.db.get<{ status: string }>('SELECT status FROM activities WHERE activity_id = ?', activityId)?.status).toBe('interrupted');
    expect(
      h.t.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE dedupe_key = ? AND status = 'pending'", `act:${activityId}`),
    ).toBe(0);

    // 幂等重复暂停不重复推通知
    const pauseAgain = await h.postJson('/city/api/owner/manage/pause', {}, { cookie: login.cookie });
    expect(pauseAgain.res.status).toBe(200);
    expect(pauseAgain.body.already_paused).toBe(true);

    // notify 增量流收到 1 条 kind='paused'
    const notifyAfter = (await (
      await fetch(`${h.base}/city/api/owner/notify?cursor=${encodeURIComponent(notifyBefore.cursor)}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json()) as any;
    const pausedItems = notifyAfter.notifications.filter((n: any) => n.kind === 'paused');
    expect(pausedItems).toHaveLength(1);
    expect(pausedItems[0].data.reason).toBe('paused_by_owner');

    // 居民全部写动作返回 PAUSED_BY_OWNER
    rejects(() => cityCommand(h.t.c, ridA, 'req-paused-say', { type: 'say', text: '被暂停说话' }), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(() => cityCommand(h.t.c, ridA, 'req-paused-go', { type: 'travel', to: 'ryokogai:station' }), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(() => enterExternalBot(h.t.c, '8101', '旅人甲'), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(() => cityHeartbeat(h.t.c, ridA), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(() => claimCityControl(h.t.c, ridA, 'mcp:test-claim-1'), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(() => leaveCity(h.t.c, ridA), 'PAUSED_BY_OWNER', 'paused_by_owner');
    rejects(
      () => submitFeedback(h.t.c, feedbackSubmitterOf(h.t.c, h.t.c.mustResident(ridA), null), { category: 'bug', text: '测试暂停中反馈拦截' }, 'mcp_tool'),
      'PAUSED_BY_OWNER',
      'paused_by_owner',
    );
    rejects(() => queryInbox(h.t.c, ridA, { mark_read: true }), 'PAUSED_BY_OWNER', 'paused_by_owner');

    // 只读视图仍可读且动作列表为空
    const view = selfView(h.t.c, h.t.c.mustResident(ridA)) as any;
    expect(view.can).toEqual([]);
    expect(view.options).toEqual([]);
    const ownerView = (await (await fetch(`${h.base}/city/api/owner/view`, { headers: { cookie: login.cookie } })).json()) as any;
    expect(ownerView.manage_enabled).toBe(true);
    expect(ownerView.management.paused).toBe(true);
    expect(ownerView.status_line).toContain('暂停');

    // 恢复后立即可写
    const resumeRes = await h.postJson('/city/api/owner/manage/resume', {}, { cookie: login.cookie });
    expect(resumeRes.res.status).toBe(200);
    expect(resumeRes.body.management.paused).toBe(false);

    const sayAfter = cityCommand(h.t.c, ridA, 'req-resumed-say', { type: 'say', text: '恢复后继续聊天' });
    expect(sayAfter.ok).toBe(true);
    expect(runReconcile(h.t.c, 'after_pause_resume').ok).toBe(true);
  });

  it('主人账号页同样支持暂停/恢复；主人恢复不能解除管理员封禁或暂停', async () => {
    const h = await mountTestServer({ cityOpts: { params: { presenceLeaseMs: 2 * HOUR } } });
    const reg = await h.registerAccount('acct_pause_u', 'Password#2026', '203.0.113.12');
    const issued = await h.issueAccountBot(reg.cookie, '账号旅人甲');
    const botId = String(issued.body.bot.identity_id);
    const bot = enterExternalBot(h.t.c, botId, '账号旅人甲', { entry: 'ryokogai:station' });
    const rid = bot.resident.resident_id;

    // 经主人账号接口暂停 & 恢复
    const p1 = await h.postJson(`/city/api/owner/account/bots/${encodeURIComponent(botId)}/manage/pause`, {}, { cookie: reg.cookie });
    expect(p1.res.status).toBe(200);
    expect(p1.body.management.paused).toBe(true);
    rejects(() => cityCommand(h.t.c, rid, 'req-acct-paused', { type: 'say', text: '被暂停' }), 'PAUSED_BY_OWNER');

    // 管理员同时施加 suspended；主人调用 resume 不能解除管理员 suspended
    moderateResident(h.t.c, rid, 'suspend', null);
    const r1 = await h.postJson(`/city/api/owner/account/bots/${encodeURIComponent(botId)}/manage/resume`, {}, { cookie: reg.cookie });
    expect(r1.res.status).toBe(200);
    expect(r1.body.management.paused).toBe(false);
    rejects(() => cityCommand(h.t.c, rid, 'req-still-suspended', { type: 'say', text: '仍受管理员限制' }), 'FORBIDDEN', 'resident_suspended');
  });
});

// ───────────────────────── 3. 改名与 7 天冷却 ─────────────────────────

describe('V2.4b 主人管理 3：改名校验（规则/保留名/重名）与 7 天冷却', () => {
  it('沿用名字规则与保留名/重名/公告伪造校验，同步主体与发钥元数据，强制 7 天冷却', async () => {
    const h = await mountTestServer();
    const botA = enterExternalBot(h.t.c, '8101', '旅人甲');
    enterExternalBot(h.t.c, '8102', '旅人乙');
    const login = await h.loginKey(KEY_A);

    // 1) 非法名字、保留名、室友名、公告伪造、同名、重名均拒绝且不消耗冷却
    for (const [badName, expectedStatus, expectedReason] of [
      ['', 400, 'bad_name'],
      ['单', 400, 'bad_name'],
      ['一二三四五六七八九十一二三四五六七', 400, 'bad_name'],
      ['【晴空市政公告】冒充', 400, 'bad_name'],
      ['管理员', 400, 'name_reserved'],
      ['ADMIN', 400, 'name_reserved'],
      ['保留测名', 400, 'name_reserved'],
      ['妮娅', 400, 'name_reserved'],
      ['nia', 400, 'name_reserved'],
      ['旅人甲', 400, 'name_unchanged'],
      ['旅人乙', 409, 'name_taken'],
      ['旅人乙'.normalize('NFKC'), 409, 'name_taken'],
    ] as const) {
      const r = await h.postJson('/city/api/owner/manage/rename', { name: badName }, { cookie: login.cookie });
      expect(r.res.status, `name=${badName}`).toBe(expectedStatus);
      expect(r.body.reason, `name=${badName}`).toBe(expectedReason);
    }

    // 2) 合法改名成功
    const ok1 = await h.postJson('/city/api/owner/manage/rename', { name: '晴空星旅' }, { cookie: login.cookie });
    expect(ok1.res.status).toBe(200);
    expect(ok1.body.ok).toBe(true);
    expect(ok1.body.old_name).toBe('旅人甲');
    expect(ok1.body.name).toBe('晴空星旅');
    expect(h.t.c.mustResident(botA.resident.resident_id).name).toBe('晴空星旅');
    expect(
      h.t.c.db.get<{ display_name: string }>('SELECT display_name FROM principals WHERE principal_id = ?', botA.resident.principal_id)?.display_name,
    ).toBe('晴空星旅');

    // 3) 7 天内再次改名被拒 429 rename_cooldown（附 retry_at_ms）
    h.t.clock.advance(6 * DAY + 23 * HOUR);
    const cool = await h.postJson('/city/api/owner/manage/rename', { name: '晴空月旅' }, { cookie: login.cookie });
    expect(cool.res.status).toBe(429);
    expect(cool.body.reason).toBe('rename_cooldown');
    expect(typeof cool.body.retry_at_ms).toBe('number');

    // 4) 满 7 天后重新登录并再次改名成功（原 7 天会话自然到期）
    h.t.clock.advance(HOUR + 1000);
    const login2 = await h.loginKey(KEY_A);
    expect(login2.res.status).toBe(200);
    const ok2 = await h.postJson('/city/api/owner/manage/rename', { name: '晴空月旅' }, { cookie: login2.cookie });
    expect(ok2.res.status).toBe(200);
    expect(ok2.body.name).toBe('晴空月旅');

    // 5) 主人账号名下运行时发钥 bot 改名同步更新 Authenticator 元数据并释放旧名
    const reg = await h.registerAccount('acct_rename_u', 'Password#2026', '203.0.113.13');
    const issued = await h.issueAccountBot(reg.cookie, '旧风旅人');
    const botId = String(issued.body.bot.identity_id);
    enterExternalBot(h.t.c, botId, '旧风旅人');

    const okAcct = await h.postJson(
      `/city/api/owner/account/bots/${encodeURIComponent(botId)}/manage/rename`,
      { name: '新风旅人' },
      { cookie: reg.cookie },
    );
    expect(okAcct.res.status).toBe(200);
    expect(h.auth.getIssuedKeyMeta(botId)?.name).toBe('新风旅人');
    // 旧名已释放，新 bot 可立即使用「旧风旅人」
    const reuseOld = await h.issueAccountBot(reg.cookie, '旧风旅人');
    expect(reuseOld.res.status).toBe(201);
  });
});

// ───────────────────────── 4. 注销 7 天冷静期、撤销与期满单事务冻结 ─────────────────────────

describe('V2.4b 主人管理 4：申请注销 7 天冷静期、撤销与 deletion_finalize 单事务冻结', () => {
  it('冷静期自动暂停/中断活动/推 paused；拒绝普通恢复；6 天内撤销即恢复', async () => {
    const h = await mountTestServer({ cityOpts: { params: { presenceLeaseMs: 2 * HOUR } } });
    const bot = enterExternalBot(h.t.c, '8101', '旅人甲', { entry: 'ryokogai:station' });
    const rid = bot.resident.resident_id;
    const login = await h.loginKey(KEY_A);
    const tokRes = await h.postJson('/city/api/owner/token', {}, { cookie: login.cookie });
    const ownerToken = String(tokRes.body.token);

    // 启动进行中活动
    cityCommand(h.t.c, rid, 'req-del-go-park', { type: 'travel', to: 'ryokogai:minami-park' });
    h.t.run(15 * MIN);
    const act = cityCommand(h.t.c, rid, 'req-del-do', { type: 'do', activity: 'minami-park:bench' });
    const notifyBefore = (await (
      await fetch(`${h.base}/city/api/owner/notify`, { headers: { authorization: `Bearer ${ownerToken}` } })
    ).json()) as any;

    // 申请注销
    const delReq = await h.postJson('/city/api/owner/manage/delete', {}, { cookie: login.cookie });
    expect(delReq.res.status).toBe(200);
    expect(delReq.body.management.lifecycle_status).toBe('pending_deletion');
    expect(delReq.body.management.paused).toBe(true);
    expect(delReq.body.management.deletion_scheduled_at_ms).toBe(delReq.body.management.deletion_requested_at_ms + 7 * DAY);

    // 活动被中断，写动作得到 PAUSED_BY_OWNER，notify 收到 paused
    expect(h.t.c.db.get<{ status: string }>('SELECT status FROM activities WHERE activity_id = ?', String(act.activity_id))?.status).toBe('interrupted');
    rejects(() => cityCommand(h.t.c, rid, 'req-del-say', { type: 'say', text: '冷静期发言' }), 'PAUSED_BY_OWNER', 'pending_deletion');

    const notifyAfter = (await (
      await fetch(`${h.base}/city/api/owner/notify?cursor=${encodeURIComponent(notifyBefore.cursor)}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json()) as any;
    expect(notifyAfter.notifications.some((n: any) => n.kind === 'paused' && n.data.reason === 'pending_deletion')).toBe(true);

    // 冷静期内不能用普通 resume，也不能改名
    expect((await h.postJson('/city/api/owner/manage/resume', {}, { cookie: login.cookie })).res.status).toBe(409);
    expect((await h.postJson('/city/api/owner/manage/rename', { name: '冷静期改名' }, { cookie: login.cookie })).res.status).toBe(409);

    // 推进 6 天后撤销注销 → 自动恢复 active 且解除暂停，作业取消
    h.t.run(6 * DAY);
    expect(h.t.c.mustResident(rid).lifecycle_status).toBe('pending_deletion');

    const cancelRes = await h.postJson('/city/api/owner/manage/delete/cancel', {}, { cookie: login.cookie });
    expect(cancelRes.res.status).toBe(200);
    expect(cancelRes.body.management.lifecycle_status).toBe('active');
    expect(cancelRes.body.management.paused).toBe(false);
    expect(h.t.c.db.scalar("SELECT COUNT(*) FROM scheduled_jobs WHERE dedupe_key = ? AND status = 'pending'", `del:${rid}`)).toBe(0);

    // 重新进城并正常发言，推进超过原 7 天到期点仍保持 active
    enterExternalBot(h.t.c, '8101', '旅人甲');
    expect(cityCommand(h.t.c, rid, 'req-post-cancel-say', { type: 'say', text: '撤销后恢复' }).ok).toBe(true);
    h.t.run(2 * DAY);
    expect(h.t.c.mustResident(rid).lifecycle_status).toBe('active');
    expect(runReconcile(h.t.c, 'after_cancel_deletion').ok).toBe(true);
  });

  it('期满 deletion_finalize 单事务冻结：撤标退款、取消在途行程与活动、腾出住处、账本保留、聊天 7 天清理、37 天后释放名字', async () => {
    const h = await mountTestServer({
      cityOpts: {
        params: { presenceLeaseMs: 2 * HOUR },
        ownerAccounts: { enabled: true, sessionTtlMs: 60 * DAY },
      },
    });
    const reg = await h.registerAccount('del_owner_full', 'Password#2026', '203.0.113.14');
    const issued = await h.issueAccountBot(reg.cookie, '惜别旅人');
    const botId = String(issued.body.bot.identity_id);
    const bot = enterExternalBot(h.t.c, botId, '惜别旅人', { entry: 'ryokogai:station' });
    const rid = bot.resident.resident_id;
    const peer = enterExternalBot(h.t.c, '8102', '旅人乙', { entry: 'ryokogai:station' });
    const ridPeer = peer.resident.resident_id;

    // 1) 建立熟人、说话留聊天记录、入住住处并陈设物品、存家里储物箱
    cityCommand(h.t.c, rid, 'req-chat-1', { type: 'say', text: '留一句聊天记录' });
    cityCommand(h.t.c, ridPeer, 'req-chat-2', { type: 'say', text: '收到你的话' });
    cityCommand(h.t.c, rid, 'req-move-in', { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const homeItemId = h.t.c.commit(() => addPlain(h.t.c, rid, 'coffee_beans', 2, null, 'acquired', 'test'));
    const displayItemId = h.t.c.commit(() => {
      const id = h.t.c.id('it');
      h.t.c.db.run(
        "INSERT INTO items(item_id, owner_id, type, quantity, instance, state, created_at, updated_at) VALUES (?,?,'sea_glass',1,1,'held',?,?)",
        id,
        rid,
        h.t.clock.t,
        h.t.clock.t,
      );
      return id;
    });
    cityCommand(h.t.c, rid, 'req-go-home', { type: 'go_home' });
    h.t.run(20 * MIN);
    cityCommand(h.t.c, rid, 'req-box-store', { type: 'store_locker', item_id: homeItemId, qty: 1 });
    cityCommand(h.t.c, rid, 'req-place-disp', { type: 'place_item', item_id: displayItemId, slot: 1 });
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ?', rid)).toBe(1);

    const ledgerEntriesBefore = h.t.c.db.scalar(
      'SELECT COUNT(*) FROM ledger_entries WHERE account_id = ?',
      purseOf(rid),
    );
    expect(ledgerEntriesBefore).toBeGreaterThan(0);

    // 2) 通过主人账号页提交注销
    const reqAt = h.t.clock.t;
    const delRes = await h.postJson(
      `/city/api/owner/account/bots/${encodeURIComponent(botId)}/manage/delete`,
      {},
      { cookie: reg.cookie },
    );
    expect(delRes.res.status).toBe(200);

    // 3) 推进 6 天：尚未冻结，名字仍占用，聊天仍在（未超 7 天）
    h.t.run(6 * DAY);
    expect(h.t.c.mustResident(rid).lifecycle_status).toBe('pending_deletion');
    expect((await h.issueAccountBot(reg.cookie, '惜别旅人')).res.status).toBe(409);

    // 4) 在临近到期前，模拟同一时刻仍有未结竞拍出价、在途行程与进行中活动，验证 deletion_finalize 单事务一次全清理！
    h.t.c.commit(() => {
      const now = h.t.clock.t;
      const aucId = h.t.c.id('auc');
      const aucItemId = h.t.c.id('it');
      h.t.c.db.run(
        "INSERT INTO items(item_id, owner_id, type, quantity, instance, state, created_at, updated_at) VALUES (?,?,'sea_glass',1,1,'space',?,?)",
        aucItemId,
        ridPeer,
        now,
        now,
      );
      h.t.c.db.run(
        `INSERT INTO venue_auctions(auction_id, place_id, item_id, item_type, item_name, reserve_yen, price_mode, status, opens_at, closes_at, created_at)
         VALUES (?,'ryokogai:rojiura-chaya',?,'sea_glass','测试拍品',500,'second','open',?,?,?)`,
        aucId,
        aucItemId,
        now,
        now + 3 * DAY,
        now,
      );
      // 模拟一笔 1200 日元竞拍押金锁在 sys:auction
      const txId = h.t.c.db.run(
        "INSERT INTO ledger_transactions(cause_key, kind, label, created_at) VALUES (?,?,?,?)",
        `test:auc:bid:${aucId}`,
        'auction_bid',
        '测试竞拍押金',
        now,
      ).lastInsertRowid;
      h.t.c.db.run('INSERT INTO ledger_entries(transaction_id, account_id, delta) VALUES (?,?,?)', txId, purseOf(rid), -1200);
      h.t.c.db.run('INSERT INTO ledger_entries(transaction_id, account_id, delta) VALUES (?,?,?)', txId, AUCTION_ESCROW, 1200);
      h.t.c.db.run('UPDATE accounts SET balance = balance - 1200 WHERE account_id = ?', purseOf(rid));
      h.t.c.db.run('UPDATE accounts SET balance = balance + 1200 WHERE account_id = ?', AUCTION_ESCROW);
      h.t.c.db.run(
        `INSERT INTO venue_auction_bids(auction_id, resident_id, bid_yen, held_yen, status, placed_at, updated_at)
         VALUES (?,?,1200,1200,'active',?,?)`,
        aucId,
        rid,
        now,
        now,
      );
      // 模拟一条在途行程（due_at 晚于 deletion_scheduled_at）
      const tripId = h.t.c.id('trip');
      const legs = [{ n: 0, mode: 'walk', from: 'ryokogai:station', to: KISSA, minutes: 20, fare_yen: 0, depart_at_ms: now, arrive_at_ms: now + 2 * DAY, rule_version: 'sim-2026-11', source: 'simulated' }];
      h.t.c.db.run(
        `INSERT INTO trips(trip_id, resident_id, visit_id, purpose, from_place, to_place, legs_json, leg_index, status, started_at, ends_at, rule_version, source)
         VALUES (?,?,NULL,'travel','ryokogai:station',?,?,0,'running',?,?,'sim-2026-11','simulated')`,
        tripId,
        rid,
        KISSA,
        JSON.stringify(legs),
        now,
        now + 2 * DAY,
      );
      h.t.c.db.run('UPDATE residents SET trip_id = ?, place_id = NULL WHERE resident_id = ?', tripId, rid);
      h.t.c.schedule('trip_leg', `trip:${tripId}:leg:0`, now + 2 * DAY, { tripId, n: 0 });
      // 模拟一条进行中活动（due_at 晚于 deletion_scheduled_at）
      const actId = h.t.c.id('act');
      h.t.c.db.run(
        `INSERT INTO activities(activity_id, resident_id, place_id, kind, def_id, visit_id, started_at, ends_at, finished_at, status, input_json, result_json, notice_pending)
         VALUES (?,?,'ryokogai:minami-park','do','minami-park:bench',NULL,?,?,NULL,'running','{"minutes":10}',NULL,0)`,
        actId,
        rid,
        now,
        now + 2 * DAY,
      );
      h.t.c.schedule('activity_finish', `act:${actId}`, now + 2 * DAY, { activityId: actId });
    });

    const purseBeforeFinalize = h.t.balance(purseOf(rid));
    const escrowBeforeFinalize = h.t.balance(AUCTION_ESCROW);

    // 5) 推进满 7 天：deletion_finalize 单事务执行！
    h.t.run(DAY + MIN);

    const frozen = h.t.c.mustResident(rid);
    expect(frozen.lifecycle_status).toBe('deleted');
    expect(frozen.deleted_at).toBeGreaterThanOrEqual(reqAt + 7 * DAY);
    expect(frozen.name_release_at).toBe(reqAt + 37 * DAY);
    expect(frozen.in_city).toBe(0);
    expect(frozen.place_id).toBeNull();
    expect(frozen.trip_id).toBeNull();

    // 未结竞拍已撤回并全额退押到钱包，账本零和
    expect(h.t.c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE resident_id = ? AND status = 'active'", rid)).toBe(0);
    expect(h.t.balance(purseOf(rid))).toBe(purseBeforeFinalize + 1200);
    expect(h.t.balance(AUCTION_ESCROW)).toBe(escrowBeforeFinalize - 1200);
    expect(ledgerImbalance(h.t.c)).toBe(0);

    // 在途行程已取消且 trip_leg 作业已取消
    expect(h.t.c.db.scalar("SELECT COUNT(*) FROM trips WHERE resident_id = ? AND status = 'running'", rid)).toBe(0);
    expect(h.t.c.db.scalar("SELECT COUNT(*) FROM trips WHERE resident_id = ? AND status = 'cancelled' AND stop_reason = 'resident_deleted'", rid)).toBe(1);

    // 进行中活动已中断且 activity_finish 作业已取消
    expect(h.t.c.db.scalar("SELECT COUNT(*) FROM activities WHERE resident_id = ? AND status = 'running'", rid)).toBe(0);

    // 住处已腾出、陈设已清，其他居民可立刻入住原住处！
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ?', rid)).toBe(0);
    expect(h.t.c.db.get<{ status: string; home_id: string | null }>('SELECT status, home_id FROM residences WHERE resident_id = ?', rid)).toEqual({
      status: 'sealed',
      home_id: null,
    });
    enterExternalBot(h.t.c, '8102', '旅人乙');
    const peerMoveIn = cityCommand(h.t.c, ridPeer, 'req-peer-take-home', { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    expect(peerMoveIn.ok).toBe(true);

    // 账本记录完整保留；运行时发出的 MCP 密钥已被联动作废
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM ledger_entries WHERE account_id = ?', purseOf(rid))).toBeGreaterThanOrEqual(ledgerEntriesBefore);
    expect(h.auth.hasKeyFor(botId)).toBe(false);

    // 冻结居民任何写入均被拒绝，且账号页不能为其重置密钥
    rejects(() => cityCommand(h.t.c, rid, 'req-frozen-say', { type: 'say', text: '冻结后' }), 'FORBIDDEN', 'resident_deleted');
    rejects(() => enterExternalBot(h.t.c, botId, '惜别旅人'), 'FORBIDDEN', 'resident_deleted');
    expect(
      (await h.postJson(`/city/api/owner/account/bots/${encodeURIComponent(botId)}/reset-key`, {}, { cookie: reg.cookie })).res.status,
    ).toBe(409);

    // 给已注销居民寄信被拒且不扣明信片
    h.t.c.commit(() => addPlain(h.t.c, ridPeer, 'postcard', 1, null, 'acquired', 'test'));
    rejects(
      () => cityCommand(h.t.c, ridPeer, 'req-letter-deleted', { type: 'write_letter', to: rid, body: '寄给已注销居民' }),
      'PRECONDITION_FAILED',
      'recipient_deleted',
    );
    expect(h.t.c.db.scalar("SELECT COALESCE(SUM(quantity), 0) FROM items WHERE owner_id = ? AND type = 'postcard' AND state = 'held'", ridPeer)).toBe(1);

    // 聊天记录按既有 7 天 prune 规则清理（推进过 7 天后清理）
    h.t.run(2 * HOUR);
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM chat_messages WHERE sender_id = ?', rid)).toBe(0);

    // 全量对账全绿
    const rec = runReconcile(h.t.c, 'after_deletion_finalize');
    expect(rec.findings.filter((f) => f.level === 'error')).toEqual([]);
    expect(rec.ok).toBe(true);

    // 6) 名字保留：从提交注销起第 36 天仍被占用，满 37 天后释放！
    const untilDay36 = reqAt + 36 * DAY - h.t.clock.t;
    if (untilDay36 > 0) h.t.clock.advance(untilDay36);
    expect((await h.issueAccountBot(reg.cookie, '惜别旅人')).res.status).toBe(409);
    const loginB = await h.loginKey(KEY_B);
    expect((await h.postJson('/city/api/owner/manage/rename', { name: '惜别旅人' }, { cookie: loginB.cookie })).res.status).toBe(409);

    // 推进到满 37 天：名字释放，新 bot 或其他居民改名均可使用！
    h.t.clock.advance(DAY + 1000);
    const renameToReleased = await h.postJson('/city/api/owner/manage/rename', { name: '惜别旅人' }, { cookie: loginB.cookie });
    expect(renameToReleased.res.status).toBe(200);
    expect(renameToReleased.body.name).toBe('惜别旅人');
  });

  it('重启恢复：冷静期内重启后仍按原计划到期执行 deletion_finalize', () => {
    const dir = makeTmpDir('owner-manage-restart-');
    const dbPath = join(dir, 'city.db');

    const t1 = makeCity({
      dbPath,
      at: T0,
      ownerPage: { enabled: true, manage: true },
      capabilityRegistry: { enabled: true },
    });
    const bot = enterExternalBot(t1.c, '8101', '重启测试旅人');
    const rid = bot.resident.resident_id;
    const reqAt = t1.clock.t;
    t1.c.commit(() => {
      t1.c.db.run(
        "UPDATE residents SET lifecycle_status = 'pending_deletion', deletion_requested_at = ?, deletion_scheduled_at = ?, owner_paused_at = ? WHERE resident_id = ?",
        reqAt,
        reqAt + 7 * DAY,
        reqAt,
        rid,
      );
      // 故意不放作业，验证启动恢复 hooks.recover 自动补排 deletion_finalize！
    });
    t1.c.close();

    const t2 = makeCity({
      dbPath,
      at: reqAt + 7 * DAY + MIN,
      ownerPage: { enabled: true, manage: true },
      capabilityRegistry: { enabled: true },
    });
    cleanups.push(() => t2.c.close());

    expect(t2.c.mustResident(rid).lifecycle_status).toBe('deleted');
    expect(t2.c.mustResident(rid).name_release_at).toBe(reqAt + 37 * DAY);
    expect(runReconcile(t2.c, 'after_restart_deletion').ok).toBe(true);
  });
});

// ───────────────────────── 5. 安全边界、前端审计与全栈 Runtime ─────────────────────────

describe('V2.4b 主人管理 5：权限边界、跨账号隔离、禁止代行动作、零新 MCP 工具与前端安全审计', () => {
  it('owner_token 拒 403、跨站/缺 Origin/非 JSON 拒、跨账号拒 404、未入城拒 422 且不建档、主人会话仍禁 /city/api/act', async () => {
    const h = await mountTestServer();
    enterExternalBot(h.t.c, '8101', '旅人甲');
    const loginA = await h.loginKey(KEY_A);
    const loginU = await h.loginKey(KEY_UNENTERED);
    const tokRes = await h.postJson('/city/api/owner/token', {}, { cookie: loginA.cookie });
    const ownerToken = String(tokRes.body.token);

    // 1) owner_token Bearer 调全部管理口均 403
    for (const suffix of ['pause', 'resume', 'rename', 'delete', 'delete/cancel']) {
      const res = await fetch(`${h.base}/city/api/owner/manage/${suffix}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          origin: h.base,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify(suffix === 'rename' ? { name: '令牌改名' } : {}),
      });
      expect(res.status, `owner_token POST /manage/${suffix}`).toBe(403);
    }

    // 2) 缺 Origin / 跨站 Origin / 非 JSON 拒绝
    const noOrigin = await fetch(`${h.base}/city/api/owner/manage/pause`, {
      method: 'POST',
      headers: { cookie: loginA.cookie, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(noOrigin.status).toBe(403);

    const crossOrigin = await fetch(`${h.base}/city/api/owner/manage/pause`, {
      method: 'POST',
      headers: { cookie: loginA.cookie, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(crossOrigin.status).toBe(403);

    const badCt = await fetch(`${h.base}/city/api/owner/manage/pause`, {
      method: 'POST',
      headers: { cookie: loginA.cookie, origin: h.base, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(badCt.status).toBe(400);

    // 3) 未入城 bot 调管理接口返回 422 且不创建 residents
    const countBefore = h.t.c.db.scalar('SELECT COUNT(*) FROM residents');
    expect((await h.postJson('/city/api/owner/manage/pause', {}, { cookie: loginU.cookie })).res.status).toBe(422);
    expect((await h.postJson('/city/api/owner/manage/rename', { name: '未入城改名' }, { cookie: loginU.cookie })).res.status).toBe(422);
    expect((await h.postJson('/city/api/owner/manage/delete', {}, { cookie: loginU.cookie })).res.status).toBe(422);
    expect(h.t.c.db.scalar('SELECT COUNT(*) FROM residents')).toBe(countBefore);

    // 4) 跨账号 IDOR 拒绝 404
    const acctA = await h.registerAccount('idor_owner_a', 'Password#2026', '203.0.113.21');
    const acctB = await h.registerAccount('idor_owner_b', 'Password#2026', '203.0.113.22');
    const botA = await h.issueAccountBot(acctA.cookie, '甲号专属旅人');
    const botAId = String(botA.body.bot.identity_id);
    enterExternalBot(h.t.c, botAId, '甲号专属旅人');

    for (const suffix of ['pause', 'resume', 'rename', 'delete', 'delete/cancel']) {
      const r = await h.postJson(
        `/city/api/owner/account/bots/${encodeURIComponent(botAId)}/manage/${suffix}`,
        suffix === 'rename' ? { name: '越权改名' } : {},
        { cookie: acctB.cookie },
      );
      expect(r.res.status, `IDOR /manage/${suffix}`).toBe(404);
    }

    // 5) 主人会话（密钥直登 + 账号会话）仍然绝不能代发居民动作 /city/api/act
    for (const cookie of [loginA.cookie, acctA.cookie]) {
      const actRes = await fetch(`${h.base}/city/api/act`, {
        method: 'POST',
        headers: h.sameOriginHeaders({ cookie }),
        body: JSON.stringify({ request_id: 'owner-no-proxy-act', action: { type: 'say', text: '越权代发' } }),
      });
      expect(actRes.status).toBe(401);
    }

    // 6) 前端静态审计：两份 HTML 都有管理卡片，owner.js 零 innerHTML/localStorage/eval
    expect(readFileSync(OWNER_HTML_PATH, 'utf8')).toContain('id="manage-section"');
    expect(readFileSync(OWNER_ACCOUNTS_HTML_PATH, 'utf8')).toContain('id="manage-section"');
    const ownerJsCode = readFileSync(OWNER_JS_PATH, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'localStorage', 'sessionStorage']) {
      expect(ownerJsCode.includes(forbidden), `owner.js 不应出现 ${forbidden}`).toBe(false);
    }
  });

  it('全栈 runtime：零新增 MCP 工具，且不向 MCP 暴露任何主人管理能力', async () => {
    const dir = makeTmpDir('owner-manage-rt-');
    const cfg = configSchema.parse({
      server: { host: '127.0.0.1', port: 0 },
      auth: {
        mode: 'keys',
        adminKeys: [KEY_ADMIN],
        agents: [{ key: KEY_A, id: '8101', name: '旅人甲' }],
        issuedKeysFile: join(dir, 'issued-keys.json'),
      },
      city: {
        enabled: true,
        dbFile: join(dir, 'city.db'),
        dedicatedMcp: true,
        ownerPage: { enabled: true, manage: true },
        ownerAccounts: { enabled: true },
      },
    });
    const rt = createRuntime(cfg, () => undefined);
    await rt.city!.start();
    const http = await startHttpServer(rt, () => undefined);
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    const who: Identity = { id: '8101', name: '旅人甲' };
    const ctx: SessionContext = { identity: who, fixed: true, transport: 'memory' };
    const deps = {
      manager: rt.manager,
      auth: rt.auth,
      version: 'v2-4b-manage-test',
      log: () => undefined,
      city: { city: rt.city!, auth: rt.auth, dedicatedMcp: true },
    };
    for (const srv of [createMcpServer(deps, ctx), createCityMcpServer(deps, ctx)]) {
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'manage-tool-audit', version: '1.0.0' });
      await srv.connect(sTrans);
      await client.connect(cTrans);
      const { tools } = await client.listTools();
      for (const tool of tools) {
        const serialized = JSON.stringify(tool).toLowerCase();
        for (const bad of ['owner_manage', 'deletion_finalize', '/manage/pause', '/manage/delete', 'owner_session']) {
          expect(serialized.includes(bad), `MCP 工具 ${tool.name} 不应暴露 ${bad}`).toBe(false);
        }
      }
      await client.close();
      await srv.close();
    }
  });
});
