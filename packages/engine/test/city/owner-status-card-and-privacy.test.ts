/**
 * 晴空都 LC-O1（#986）：
 *  1. 贴身衣物（tier === 'intimate' 与 kumominato:velours-intime 店内购买）在主人页全链路隐身（不挂 statusCard 开关）；
 *  2. 公共判断函数 isIntimateItem()，异常/信息不全时 fail-closed 按隐身处理；
 *  3. 外部主人只读状态卡 GET /city/api/owner/residents/:id/status-card（受 city.ownerPage.statusCard 控制）；
 *  4. 私有公寓只读（门牌、陈设、储物箱，同样过滤 intimate；无住所不报错；不加写操作）；
 *  5. 越权、不存在 id、室友（origin='house'）、真人（origin='human'）一律返回完全相同的 403 响应体；
 *  6. Cache-Control: private, no-store；公开静帧只读已有公开 manifest，不涉私有静帧卷，不读 world-kernel。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { APPAREL_CATALOG } from '../../src/city/apparel-catalog.js';
import { registerWithMail } from './owner-mail-helper.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  OWNER_ACCOUNT_SESSION_COOKIE,
  OWNER_SESSION_COOKIE,
  citySessionAuth,
  enterCity,
  exchangeCityTicket,
  isIntimateItem,
  issueCityTicket,
  openVacantHomes,
  selfView,
} from '../../src/city/index.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { HOUR, MIN, T0, makeCity, type CityTest, type CityTestOpts } from './helpers.js';

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));

const KEY_A = 'bgk_test_lco1_bot_a_0123456789abcd';
const KEY_B = 'bgk_test_lco1_bot_b_0123456789abcd';
const KEY_HOUSE_NIA = 'bgk_test_lco1_house_nia_0123456789';
const KEY_ADMIN = 'bgk_test_lco1_admin_0123456789abcd';
const KEY_BRIDGE = 'bridge_test_lco1_secret_0123456789';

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

function extractCookiePair(setCookie: string | null, name: string): string {
  expect(setCookie, `缺少 Set-Cookie(${name})`).toBeTruthy();
  const m = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(String(setCookie));
  expect(m, `Set-Cookie 中找不到 ${name}`).toBeTruthy();
  return `${name}=${m![1]!}`;
}

async function mountTestServer(opts: {
  cityOpts?: CityTestOpts;
  httpOpts?: Partial<CityHttpOptions>;
  issuedKeysFile?: string | null;
} = {}) {
  const t: CityTest = makeCity({
    at: T0,
    ownerPage: { enabled: true, statusCard: true },
    ownerAccounts: { enabled: true },
    capabilityRegistry: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley', 'terrace-south'] },
    activities: { enabled: true },
    buffs: true,
    ...opts.cityOpts,
  });
  cleanups.push(() => t.c.close());

  const manager = new GameManager({
    registry: createRegistry(),
    rng: new SeededRng('lco1-test'),
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: [KEY_ADMIN],
      agents: [
        { key: KEY_A, id: '8101', name: '青羽' },
        { key: KEY_B, id: '8102', name: '白露' },
        { key: KEY_HOUSE_NIA, id: '3001', name: '妮娅' },
      ],
      ...(opts.issuedKeysFile !== undefined ? { issuedKeysFile: opts.issuedKeysFile } : {}),
    },
    manager,
  );

  const app = express();
  mountCity(app, t.c, () => undefined, {
    bridgeKey: KEY_BRIDGE,
    adminKeys: [KEY_ADMIN],
    ownerAuth: auth,
    ownerAccounts: { auth },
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

  async function loginByKey(key: string): Promise<{ cookie: string; token: string }> {
    const res = await fetch(`${base}/city/api/owner/login`, {
      method: 'POST',
      headers: sameOriginHeaders(),
      body: JSON.stringify({ key }),
    });
    expect(res.status).toBe(200);
    const cookie = extractCookiePair(res.headers.get('set-cookie'), OWNER_SESSION_COOKIE);
    const tokRes = await fetch(`${base}/city/api/owner/token`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie }),
      body: '{}',
    });
    expect(tokRes.status).toBe(200);
    const tokJson = (await tokRes.json()) as { token: string };
    return { cookie, token: tokJson.token };
  }

  async function registerAccount(username: string, password: string): Promise<{ cookie: string }> {
    const res = await registerWithMail(`${base}/city/api/owner/account/register`, {
      headers: sameOriginHeaders(),
      body: JSON.stringify({ username, password, confirm_password: password }),
    });
    expect(res.status).toBe(201);
    const cookie = extractCookiePair(res.headers.get('set-cookie'), OWNER_ACCOUNT_SESSION_COOKIE);
    return { cookie };
  }

  return { t, auth, base, sameOriginHeaders, loginByKey, registerAccount };
}

describe('LC-O1 1：公共 isIntimateItem() 判断与 fail-closed', () => {
  it('正确区分 intimate / velours-intime 与 sfw / 普通物品，异常与信息不全一律 fail-closed 返回 true', () => {
    const intimateEntry = APPAREL_CATALOG.find((e) => e.tier === 'intimate')!;
    const sfwEntry = APPAREL_CATALOG.find((e) => e.tier === 'sfw')!;
    expect(intimateEntry).toBeTruthy();
    expect(sfwEntry).toBeTruthy();

    expect(isIntimateItem(intimateEntry.sku)).toBe(true);
    expect(isIntimateItem(intimateEntry.assetId)).toBe(true);
    expect(isIntimateItem('kumominato:velours-intime')).toBe(true);
    expect(isIntimateItem(sfwEntry.sku)).toBe(false);
    expect(isIntimateItem(sfwEntry.assetId)).toBe(false);
    expect(isIntimateItem('coffee')).toBe(false);

    expect(
      isIntimateItem({
        type: 'apparel_bundle',
        origin_json: JSON.stringify({
          domain: 'city_shop',
          sku: intimateEntry.sku,
          asset_id: intimateEntry.assetId,
          place_id: 'kumominato:velours-intime',
        }),
      }),
    ).toBe(true);
    expect(
      isIntimateItem({
        type: 'apparel_bundle',
        origin_json: JSON.stringify({
          domain: 'city_shop',
          sku: sfwEntry.sku,
          asset_id: sfwEntry.assetId,
          place_id: 'ryokogai:suzuran-closet',
        }),
      }),
    ).toBe(false);
    // 即使 sku 写成 sfw，只要来自 velours-intime 仍按隐身处理
    expect(
      isIntimateItem({
        type: 'apparel_bundle',
        origin_json: JSON.stringify({
          domain: 'city_shop',
          sku: sfwEntry.sku,
          asset_id: sfwEntry.assetId,
          place_id: 'kumominato:velours-intime',
        }),
      }),
    ).toBe(true);

    // fail-closed：缺失、损坏 JSON、未知服饰、异常 getter 一律返回 true
    expect(isIntimateItem(null as any)).toBe(true);
    expect(isIntimateItem(undefined as any)).toBe(true);
    expect(isIntimateItem('')).toBe(true);
    expect(isIntimateItem('apparel_bundle')).toBe(true);
    expect(isIntimateItem('apparel:pa_unknown_9999')).toBe(true);
    expect(isIntimateItem({ type: 'apparel_bundle', origin_json: null })).toBe(true);
    expect(isIntimateItem({ type: 'apparel_bundle', origin_json: '{broken' })).toBe(true);
    expect(
      isIntimateItem({
        type: 'apparel_bundle',
        origin_json: JSON.stringify({ domain: 'city_shop', sku: 'apparel:pa_nonexistent_1', asset_id: 'pa_nonexistent_1' }),
      }),
    ).toBe(true);
    const throwingObj = Object.defineProperty({}, 'type', {
      get() {
        throw new Error('boom');
      },
    });
    expect(isIntimateItem(throwingObj as any)).toBe(true);
  });
});

describe('LC-O1 2：贴身衣物与丝绒私语在主人页全链路隐身（含计数），不影响 bot 自己视图', () => {
  it('items.held/locker/locker_pickups/locker_deposits/home_box、recent_ledger、recent_actions、location 与 notify 全链路零泄露', async () => {
    // 故意关闭 statusCard 开关：确认隐身过滤不挂 statusCard 开关，直接生效
    const { t, base, loginByKey } = await mountTestServer({
      cityOpts: {
        ownerPage: { enabled: true, statusCard: false },
      },
    });
    // 推进到 12:00 JST，确保三家服饰店全开门
    t.run(2 * HOUR);

    const botA = t.bot('青羽', { id: '8101', entry: 'kumominato:station', stay: true });
    const botB = t.bot('白露', { id: '8102', entry: 'kumominato:station', stay: true });
    // 推进 24 小时越过新居民跨人转出锁，确保后续给对方寄存与送礼都能完整走完
    t.run(24 * HOUR);

    // 先入住一间公寓，测 home_box 与陈设位
    const homeA = openVacantHomes(t.c, 'terrace-south')[0]!.id;
    botA.act({ type: 'move_in', home: homeA });

    // botA 前往私密精品店「丝绒私语」买 4 件贴身衣物，准备分放到 held / locker / locker_deposits / home_box
    botA.act({ type: 'travel', to: 'kumominato:velours-intime' });
    t.run(10 * MIN);

    // 站在丝绒私语时检查 /owner/now：地点泛化且不暴露丝绒私语 / velours-intime
    const authA = await loginByKey(KEY_A);
    const authB = await loginByKey(KEY_B);
    const nowAtVelours = (await (await fetch(`${base}/city/api/owner/now`, {
      headers: { authorization: `Bearer ${authA.token}` },
    })).json()) as any;
    const nowText = JSON.stringify(nowAtVelours);
    expect(nowText).not.toContain('velours-intime');
    expect(nowText).not.toContain('丝绒私语');
    expect(nowAtVelours.location.place.area).toBe('kumominato');
    expect(nowAtVelours.location.here_people).toEqual([]);

    const veloursGoods = (botA.view().here as any).goods as Array<{ sku: string; name: string }>;
    expect(veloursGoods.length).toBeGreaterThanOrEqual(2);
    const intSku1 = veloursGoods[0]!.sku;
    const intSku2 = veloursGoods[1]!.sku;
    const intName1 = veloursGoods[0]!.name;

    const boughtInt1 = botA.act({ type: 'buy', sku: intSku1 });
    const boughtInt2 = botA.act({ type: 'buy', sku: intSku1 });
    const boughtInt3 = botA.act({ type: 'buy', sku: intSku2 });
    const boughtInt4 = botA.act({ type: 'buy', sku: intSku2 });
    const intHeldId = (boughtInt1.item as any).item_id as string;
    const intLockerId = (boughtInt2.item as any).item_id as string;
    const intDepositId = (boughtInt3.item as any).item_id as string;
    const intHomeBoxId = (boughtInt4.item as any).item_id as string;

    // botA 再去光廊买 1 件 SFW 服饰 + 去麦之灯买 1 件普通商品，作为正常对照组
    botA.act({ type: 'travel', to: 'kumominato:lumiere-atelier' });
    t.run(20 * MIN);
    const sfwGoods = (botA.view().here as any).goods as Array<{ sku: string; name: string }>;
    const boughtSfw = botA.act({ type: 'buy', sku: sfwGoods[0]!.sku });
    const sfwItemId = (boughtSfw.item as any).item_id as string;

    botA.act({ type: 'travel', to: 'kumominato:muginohi' });
    t.run(20 * MIN);
    const muginohiGoods = (botA.view().here as any).goods as Array<{ sku: string; name: string }>;
    botA.act({ type: 'buy', sku: muginohiGoods[0]!.sku });

    // 去车站：把 intLockerId 存进个人储物柜，把 intDepositId 寄存给 botB（形成 A 的 locker_deposits 与 B 的 locker_pickups）
    botA.act({ type: 'travel', to: 'kumominato:station' });
    t.run(20 * MIN);
    botA.act({ type: 'store_locker', item_id: intLockerId });
    botA.act({ type: 'store_locker', item_id: intDepositId, recipient_id: botB.id });

    // botB 在车站也送给 botA 一件普通商品 + 去丝绒私语买一件贴身衣物送给 botA（触发 gift_received 通知）
    botB.act({ type: 'travel', to: 'kumominato:velours-intime' });
    t.run(20 * MIN);
    const bVeloursSku = ((botB.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    const bIntBought = botB.act({ type: 'buy', sku: bVeloursSku });
    const bIntItemId = (bIntBought.item as any).item_id as string;
    botB.act({ type: 'travel', to: 'kumominato:muginohi' });
    t.run(20 * MIN);
    const bNormalSku = ((botB.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    botB.act({ type: 'buy', sku: bNormalSku });
    botB.act({ type: 'travel', to: 'kumominato:station' });
    t.run(20 * MIN);
    botB.act({ type: 'give', to: botA.id, item_id: bIntItemId });
    botB.act({ type: 'give', to: botA.id, item: bNormalSku });

    // botA 回家：把 intHomeBoxId 存入 home_box，同时把 sfwItemId 存入 home_box 作对照
    botA.act({ type: 'go_home' });
    t.run(20 * MIN);
    botA.act({ type: 'store_locker', scope: 'home', item_id: intHomeBoxId });
    botA.act({ type: 'store_locker', scope: 'home', item_id: sfwItemId });

    // 1) bot 自己视图不受影响：仍能看到身上/储物柜/家里箱的 intimate 物品
    const botSelf = selfView(t.c, t.c.mustResident(botA.id)) as any;
    const botHeldIds = (botSelf.items as Array<{ item_id: string }>).map((x) => x.item_id);
    expect(botHeldIds).toContain(intHeldId);
    expect(botHeldIds).toContain(bIntItemId);

    // 2) 主人页 /city/api/owner/view：所有字段对 intimate 与 velours-intime 完全隐身
    const viewA = (await (await fetch(`${base}/city/api/owner/view`, {
      headers: { cookie: authA.cookie },
    })).json()) as any;
    const viewAStr = JSON.stringify(viewA);

    expect(viewAStr).not.toContain('velours-intime');
    expect(viewAStr).not.toContain('丝绒私语');
    expect(viewAStr).not.toContain(intSku1);
    expect(viewAStr).not.toContain(intSku2);
    expect(viewAStr).not.toContain(intName1);
    expect(viewAStr).not.toContain(intHeldId);
    expect(viewAStr).not.toContain(intLockerId);
    expect(viewAStr).not.toContain(intDepositId);
    expect(viewAStr).not.toContain(intHomeBoxId);
    expect(viewAStr).not.toContain(bIntItemId);

    // 对照物正常存在：SFW 服饰在 home_box 中可见，普通商品在 held 中可见
    expect((viewA.items.home_box as Array<{ item_id: string }>).map((x) => x.item_id)).toEqual([sfwItemId]);
    expect(viewA.items.locker).toEqual([]);
    expect(viewA.items.locker_deposits).toEqual([]);
    expect((viewA.items.held as Array<{ type: string }>).some((x) => x.type === 'apparel_bundle')).toBe(false);

    // 流水 label 折叠成中性词「在云港逛街」，金额仍在
    const foldedEntries = (viewA.recent_ledger as Array<{ label: string; delta_yen: number }>).filter(
      (e) => e.label === '在云港逛街',
    );
    expect(foldedEntries.length).toBe(4);
    expect(foldedEntries.every((e) => e.delta_yen < 0)).toBe(true);
    // SFW 服饰流水保持原名
    expect((viewA.recent_ledger as Array<{ label: string }>).some((e) => e.label === sfwGoods[0]!.name)).toBe(true);

    // botB 主人页的 locker_pickups 不出现 A 寄存的 intimate 物品
    const viewB = (await (await fetch(`${base}/city/api/owner/view`, {
      headers: { cookie: authB.cookie },
    })).json()) as any;
    expect(viewB.items.locker_pickups).toEqual([]);
    expect(JSON.stringify(viewB)).not.toContain('velours-intime');
    expect(JSON.stringify(viewB)).not.toContain('丝绒私语');
    expect(JSON.stringify(viewB)).not.toContain(intDepositId);

    // 3) 主人通知流 /city/api/owner/notify：intimate gift 完全不出现，普通 gift 正常出现
    const notifyA = (await (await fetch(`${base}/city/api/owner/notify?cursor=0`, {
      headers: { authorization: `Bearer ${authA.token}` },
    })).json()) as any;
    const giftNotifs = (notifyA.notifications as Array<{ kind: string; summary: string; data: any }>).filter(
      (n) => n.kind === 'item_received',
    );
    expect(giftNotifs).toHaveLength(1);
    expect(JSON.stringify(notifyA)).not.toContain(bIntItemId);
    expect(JSON.stringify(notifyA)).not.toContain('apparel_bundle');
    expect(JSON.stringify(notifyA)).not.toContain('丝绒私语');
    expect(JSON.stringify(notifyA)).not.toContain('velours-intime');
  });
});

describe('LC-O1 3：状态卡 GET /city/api/owner/residents/:id/status-card 与私有公寓只读', () => {
  it('开关 city.ownerPage.statusCard 默认关，关闭时返回 404', async () => {
    const { t, base, loginByKey } = await mountTestServer({
      cityOpts: {
        ownerPage: { enabled: true, statusCard: false },
      },
    });
    const botA = t.bot('青羽', { id: '8101', entry: 'kumominato:station', stay: true });
    const authA = await loginByKey(KEY_A);
    const res = await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { authorization: `Bearer ${authA.token}` },
    });
    expect(res.status).toBe(404);
  });

  it('account_session 与 token 都可读本人 bot；越权、不存在 id、室友与真人返回完全相同的 403 响应体且带 private, no-store', async () => {
    const { t, base, sameOriginHeaders, loginByKey, registerAccount } = await mountTestServer();
    const botA = t.bot('青羽', { id: '8101', entry: 'kumominato:station', stay: true });
    const botB = t.bot('白露', { id: '8102', entry: 'kumominato:station', stay: true });
    // 推进 24 小时越过新居民跨人转出锁，确保后续给对方寄存与送礼都能完整走完
    t.run(24 * HOUR);
    const niaResId = t.residentOf('nia');

    // 创建一个真人居民（origin='human'）
    const ticket = issueCityTicket(t.c, { userId: 'web_human_1', name: '真人测试' });
    const humanSession = exchangeCityTicket(t.c, ticket.ticket);
    const humanAuth = citySessionAuth(t.c, humanSession.sessionToken)!;
    const humanRes = enterCity(t.c, humanAuth.principal, { name: '真人测试' }).resident;
    expect(humanRes.origin).toBe('human');

    // 密钥直登 + 只读 token
    const authA = await loginByKey(KEY_A);

    // 注册主人账号并认领一台自助签发的 bot（或认领 botA）
    // 注意：auth 中 agents 是 config 来源不可认领，用 issueBot 自助领一只新 bot 来测 account_session！
    const acct = await registerAccount('owner_lco1', 'StrongPass123!');
    const issueRes = await fetch(`${base}/city/api/owner/account/bots`, {
      method: 'POST',
      headers: sameOriginHeaders({ cookie: acct.cookie }),
      body: JSON.stringify({ name: '云雀号' }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as { bot: { identity_id: string }; key: string };
    const botC = t.bot('云雀号', { id: issued.bot.identity_id, entry: 'ryokogai:station', stay: true });

    // 未认证 → 401 + Cache-Control: private, no-store
    const unauth = await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('private, no-store');

    // token 读自己 → 200 + Cache-Control: private, no-store
    const okTok = await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { authorization: `Bearer ${authA.token}` },
    });
    expect(okTok.status).toBe(200);
    expect(okTok.headers.get('cache-control')).toBe('private, no-store');

    // account_session 读自己名下 botC → 200 + Cache-Control: private, no-store
    const okAcct = await fetch(`${base}/city/api/owner/residents/${botC.id}/status-card`, {
      headers: { cookie: acct.cookie },
    });
    expect(okAcct.status).toBe(200);
    expect(okAcct.headers.get('cache-control')).toBe('private, no-store');

    // 同一 403 校验（token 视角：他人 botB / 不存在 id / 室友 nia / 真人 humanRes）
    const tokenForbiddenTargets = [botB.id, 'res_does_not_exist_999', niaResId, humanRes.resident_id];
    const tokenBodies: string[] = [];
    for (const targetId of tokenForbiddenTargets) {
      const r = await fetch(`${base}/city/api/owner/residents/${targetId}/status-card`, {
        headers: { authorization: `Bearer ${authA.token}` },
      });
      expect(r.status).toBe(403);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      tokenBodies.push(await r.text());
    }
    expect(new Set(tokenBodies).size).toBe(1);

    // 同一 403 校验（account_session 视角：他人 botA / 不存在 id / 室友 nia / 真人 humanRes）
    const acctForbiddenTargets = [botA.id, 'res_does_not_exist_888', niaResId, humanRes.resident_id];
    const acctBodies: string[] = [];
    for (const targetId of acctForbiddenTargets) {
      const r = await fetch(`${base}/city/api/owner/residents/${targetId}/status-card`, {
        headers: { cookie: acct.cookie },
      });
      expect(r.status).toBe(403);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      acctBodies.push(await r.text());
    }
    expect(new Set(acctBodies).size).toBe(1);
    expect(acctBodies[0]).toBe(tokenBodies[0]);
  });

  it('状态卡字段齐全（地点+公开静帧、天气、活动、软增益、钱包、今日公开动态 1-3 条、私有公寓只读且过滤 intimate）与无住所不报错', async () => {
    const scenesDir = makeTmpDir('lco1-scenes-');
    writeFileSync(join(scenesDir, 'hiyorizaka_cafe_day.webp'), Buffer.from('RIFF....WEBPfake'));
    writeFileSync(join(scenesDir, 'hiyorizaka_cafe_night.webp'), Buffer.from('RIFF....WEBPnight'));
    writeFileSync(join(scenesDir, 'seikokan_secret.webp'), Buffer.from('RIFF....WEBPsecret'));
    writeFileSync(
      join(scenesDir, 'manifest.json'),
      JSON.stringify({
        places: {
          'hiyorizaka:ekimae-plaza': [
            { key: 'plaza_day', name: '日和坂站前广场·午后', file: 'hiyorizaka_cafe_day.webp', time: 'day' },
            { key: 'plaza_night', name: '日和坂站前广场·夜色', file: 'hiyorizaka_cafe_night.webp', time: 'night' },
          ],
          'hiyorizaka:ai-house:entrance': [
            { key: 'secret', name: '不应暴露', file: 'seikokan_secret.webp', time: 'any' },
          ],
          'kumominato:velours-intime': [
            { key: 'velours', name: '不应暴露', file: 'hiyorizaka_cafe_day.webp', time: 'any' },
          ],
        },
      }),
    );

    const { t, base, loginByKey } = await mountTestServer({
      cityOpts: {
        ownerPage: { enabled: true, statusCard: true, scenesDir },
      },
    });
    t.run(2 * HOUR); // 12:00 JST

    // 无住所 botB：先验证无住所时 residence 为 null 且不报错
    const botB = t.bot('白露', { id: '8102', entry: 'kumominato:station', stay: true });
    const authB = await loginByKey(KEY_B);
    const cardNoHome = (await (await fetch(`${base}/city/api/owner/residents/${botB.id}/status-card`, {
      headers: { authorization: `Bearer ${authB.token}` },
    })).json()) as any;
    expect(cardNoHome.resident.id).toBe(botB.id);
    expect(cardNoHome.residence).toBeNull();
    expect(cardNoHome.wallet.yen).toBeTypeOf('number');
    expect(cardNoHome.weather).not.toBeNull();
    expect(Array.isArray(cardNoHome.buffs)).toBe(true);
    expect(Array.isArray(cardNoHome.today_highlights)).toBe(true);

    // 有住所 botA：买 1 件 intimate + 1 件 SFW + 1 件普通物品，摆陈设位并存 home_box，再去巷口咖啡店买手冲触发 refreshed buff + 开始活动
    const botA = t.bot('青羽', { id: '8101', entry: 'kumominato:station', stay: true });
    const homeA2 = openVacantHomes(t.c, 'terrace-south')[0]!.id;
    botA.act({ type: 'move_in', home: homeA2 });
    botA.act({ type: 'set_doorplate', note: '欢迎路过打招呼' });

    // 去丝绒私语买 2 件 intimate（1 件摆陈设，1 件存家里箱）
    botA.act({ type: 'travel', to: 'kumominato:velours-intime' });
    t.run(20 * MIN);
    const intSku = ((botA.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    const intForDisplay = (botA.act({ type: 'buy', sku: intSku }).item as any).item_id as string;
    const intForBox = (botA.act({ type: 'buy', sku: intSku }).item as any).item_id as string;

    // 去光廊买 1 件 SFW + 买 1 件普通物品作为公开陈设与箱内对照
    botA.act({ type: 'travel', to: 'kumominato:lumiere-atelier' });
    t.run(20 * MIN);
    const sfwSku = ((botA.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    const sfwForBox = (botA.act({ type: 'buy', sku: sfwSku }).item as any).item_id as string;
    botA.act({ type: 'travel', to: 'kumominato:muginohi' });
    t.run(20 * MIN);
    const normalSku = ((botA.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    botA.act({ type: 'buy', sku: normalSku });

    // 回家：把普通物品和 intimate 物品都摆上陈设位，把 SFW 和 intimate 存进家里箱
    botA.act({ type: 'go_home' });
    t.run(20 * MIN);
    botA.act({ type: 'place_item', item: normalSku, slot: 1, is_public: true });
    botA.act({ type: 'place_item', item_id: intForDisplay, slot: 2, is_public: false });
    botA.act({ type: 'store_locker', scope: 'home', item_id: intForBox });
    botA.act({ type: 'store_locker', scope: 'home', item_id: sfwForBox });

    // 去日和坂站盖章（产生今日公开动态）→ 去巷口咖啡店买手冲咖啡（产生 refreshed 软增益）→ 去站前广场开始一项活动
    botA.act({ type: 'travel', to: 'hiyorizaka:station' });
    t.run(40 * MIN);
    botA.act({ type: 'stamp_station' });
    botA.act({ type: 'travel', to: 'hiyorizaka:cafe' });
    t.run(20 * MIN);
    botA.act({ type: 'buy', sku: 'coffee' });
    botA.act({ type: 'travel', to: 'hiyorizaka:ekimae-plaza' });
    t.run(20 * MIN);
    const actsHere = ((botA.view().here as any).activities ?? []) as Array<{ id: string }>;
    expect(actsHere.length).toBeGreaterThan(0);
    botA.act({ type: 'do', activity: actsHere[0]!.id });

    // 记录调用前的 last_seen_at / present_until，验证状态卡严格只读
    const beforeRow = t.c.mustResident(botA.id);
    const authA = await loginByKey(KEY_A);
    const cardRes = await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { authorization: `Bearer ${authA.token}` },
    });
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get('cache-control')).toBe('private, no-store');
    const card = (await cardRes.json()) as any;
    const afterRow = t.c.mustResident(botA.id);
    expect(afterRow.last_seen_at).toBe(beforeRow.last_seen_at);
    expect(afterRow.present_until).toBe(beforeRow.present_until);

    // 校验所有核心字段
    expect(card.location.place.id).toBe('hiyorizaka:ekimae-plaza');
    expect(card.location.place_name).toBe('日和坂站东口站前广场');
    expect(card.location.still_url).toBe('/city/scenes/hiyorizaka_cafe_day.webp');
    expect(card.location.scene_still.url).toBe('/city/scenes/hiyorizaka_cafe_day.webp');
    // 公开静帧路由可读取且为 image/webp；隐藏节点静帧不可读（404）
    const stillResp = await fetch(`${base}${card.location.still_url}`);
    expect(stillResp.status).toBe(200);
    expect(stillResp.headers.get('content-type')).toContain('image/webp');
    expect((await fetch(`${base}/city/scenes/seikokan_secret.webp`)).status).toBe(404);
    expect((await fetch(`${base}/city/scenes/manifest.json`)).status).toBe(404);

    expect(card.weather.area).toBe('hiyorizaka');
    expect(card.weather.text).toBeTypeOf('string');
    expect(card.activity).not.toBeNull();
    expect(card.activity.def_id).toBe(actsHere[0]!.id);
    expect(card.buffs.some((b: any) => b.kind === 'refreshed')).toBe(true);
    expect(card.wallet.yen).toBeGreaterThan(0);
    expect(card.today_highlights.length).toBeGreaterThanOrEqual(1);
    expect(card.today_highlights.length).toBeLessThanOrEqual(3);

    // 私有公寓只读：门牌、陈设、储物箱都在，且 intimate 彻底消失
    expect(card.residence).not.toBeNull();
    expect(card.residence.home_id).toBe(homeA2);
    expect(card.residence.doorplate.note).toBe('欢迎路过打招呼');
    expect(card.residence.displays).toHaveLength(1);
    expect(card.residence.displays[0].slot).toBe(1);
    expect(card.residence.home_box).toHaveLength(1);
    expect(card.residence.home_box[0].item_id).toBe(sfwForBox);

    const cardStr = JSON.stringify(card);
    expect(cardStr).not.toContain(intForDisplay);
    expect(cardStr).not.toContain(intForBox);
    expect(cardStr).not.toContain(intSku);
    expect(cardStr).not.toContain('velours-intime');
    expect(cardStr).not.toContain('丝绒私语');

    // 不允许任何写操作
    expect(
      (await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
        method: 'POST',
        headers: { authorization: `Bearer ${authA.token}`, 'content-type': 'application/json' },
        body: '{}',
      })).status,
    ).toBe(404);

    // 推进到夜间（20:00 JST），验证公开静帧切换为夜镜；并且密钥直登 Cookie 同样可读状态卡
    t.run(6 * HOUR);
    const nightCard = (await (await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { cookie: authA.cookie },
    })).json()) as any;
    expect(nightCard.location.still_url).toBe('/city/scenes/hiyorizaka_cafe_night.webp');
  });

  it('历史 owner_action_log / 余额不足失败购买 / 前往丝绒私语在途 / 封存住处计数均零泄露', async () => {
    const { t, base, loginByKey } = await mountTestServer({
      cityOpts: {
        ownerPage: { enabled: true, statusCard: true },
      },
    });
    t.run(2 * HOUR); // 12:00 JST

    const botA = t.bot('青羽', { id: '8101', entry: 'kumominato:station', stay: true });
    const homeA = openVacantHomes(t.c, 'terrace-south')[0]!.id;
    botA.act({ type: 'move_in', home: homeA });

    // 开始前往丝绒私语（尚未到站，处于在途状态）：验证 /now 与 /status-card 的 trip 全部泛化
    botA.act({ type: 'travel', to: 'kumominato:velours-intime' });
    const authA = await loginByKey(KEY_A);
    const transitCard = (await (await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { authorization: `Bearer ${authA.token}` },
    })).json()) as any;
    expect(transitCard.location.in_transit).toBe(true);
    expect(transitCard.location.still_url).toBeNull();
    expect(JSON.stringify(transitCard)).not.toContain('velours-intime');
    expect(JSON.stringify(transitCard)).not.toContain('丝绒私语');

    // 到店后买 1 件贴身衣物，再人为写入一条历史 owner_action_log（模拟旧版本留下的余额不足 intimate 购买记录）
    t.run(20 * MIN);
    const veloursSku = ((botA.view().here as any).goods as Array<{ sku: string }>)[0]!.sku;
    const bought = botA.act({ type: 'buy', sku: veloursSku });
    const intItemId = (bought.item as any).item_id as string;
    t.c.db.run(
      `INSERT INTO owner_action_log(resident_id, request_id, action_type, action_summary, ok, status, error_code, reason, say, fix, detail_json, at)
       VALUES (?,?,?,?,0,'failed','PRECONDITION_FAILED','insufficient_funds','钱不够',NULL,'{}',?)`,
      botA.id,
      'req_legacy_intimate_fail',
      'buy',
      `buy ${veloursSku}`,
      t.c.now(),
    );

    // 回家把 intimate 物品放进家里箱，再模拟住处被封存（status='sealed'）
    botA.act({ type: 'go_home' });
    t.run(20 * MIN);
    botA.act({ type: 'store_locker', scope: 'home', item_id: intItemId });
    t.c.db.run(
      "UPDATE residences SET status = 'sealed', home_id = NULL, sealed_home_id = ?, sealed_at = ? WHERE resident_id = ?",
      homeA,
      t.c.now(),
      botA.id,
    );

    const view = (await (await fetch(`${base}/city/api/owner/view`, {
      headers: { cookie: authA.cookie },
    })).json()) as any;
    const notify = (await (await fetch(`${base}/city/api/owner/notify?cursor=0`, {
      headers: { authorization: `Bearer ${authA.token}` },
    })).json()) as any;

    // 历史 intimate 失败动作记录在 recent_actions 与 notify 中均不可见
    expect(JSON.stringify(view)).not.toContain(veloursSku);
    expect(JSON.stringify(view)).not.toContain(intItemId);
    expect(JSON.stringify(view)).not.toContain('velours-intime');
    expect(JSON.stringify(view)).not.toContain('丝绒私语');
    expect(JSON.stringify(notify)).not.toContain(veloursSku);
    // 封存住处冻结件数不计入 intimate 物品（应为 0）
    expect(view.residence.status).toBe('sealed');
    expect(view.residence.frozen_items_count).toBe(0);

    // 封存住处在状态卡中不作为活跃住所返回（activeResidenceOf 为空 → residence: null）
    const cardAfterSeal = (await (await fetch(`${base}/city/api/owner/residents/${botA.id}/status-card`, {
      headers: { authorization: `Bearer ${authA.token}` },
    })).json()) as any;
    expect(cardAfterSeal.residence).toBeNull();
  });
});
