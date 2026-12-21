import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { apparelWindowForPlace } from '../../src/city/apparel-catalog.js';
import { resetHomeBinding } from '../../src/city/home-consent.js';
import { invalidateHome } from '../../src/city/home-watch.js';
import { mountCity } from '../../src/city/http.js';
import { ownerPostMail } from '../../src/city/owner-home.js';
import { leaveCity, moderateResident, OWNER_ACCOUNT_SESSION_COOKIE } from '../../src/city/index.js';
import { sha256 } from '../../src/core/ids.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { HOUR, KISSA, makeCity, T0 } from './helpers.js';

const HOME = 'ryokogai:home:tomoshibi-201';
const ITEMS = [['sofa', 1, 1, 0]];
const cookie = (account: string) => `${OWNER_ACCOUNT_SESSION_COOKIE}=session-${account}`;
const draft = (scope: string) => ({ request_id: 'layout-001', scope, base_version: 0, items: ITEMS });

async function fixture(mode: 'off' | 'view' | 'layout' | 'watch' | 'optin' = 'layout', app = express()) {
  const t = makeCity({
    ownerPage: mode === 'off' ? { enabled: true } : {
      enabled: true, home: {
        view: true, layout: mode !== 'view', watch: mode === 'watch',
        outfit: mode === 'optin', mail: mode === 'optin', appearance: mode === 'optin',
      },
    },
    ownerAccounts: { enabled: true },
    params: { wardrobeEnabled: true },
    capabilityRegistry: { enabled: true },
    housing: { enabled: true, openDistricts: ['south-alley'] },
    activities: { enabled: true },
  });
  const { c } = t;
  // 预置两个已登录账号，只给甲绑定外部 bot。路由仍需走真实会话、密钥和当前绑定检查。
  c.commit(() => {
    for (const account of ['a', 'b']) {
      c.db.run(
        `INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at)
         VALUES (?,?,?,'unused',?,?,?)`, account, account, account, account, T0, T0,
      );
      c.db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', account, `${account}@example.test`, T0);
      c.db.run(
        'INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)',
        sha256(`session-${account}`), account, T0, T0 + 24 * HOUR,
      );
    }
    c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES ('a','8101','claimed',?)", T0);
  });
  const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('owner-home') });
  const key = 'bgk_test_home_0123456789abcdef';
  const auth = new Authenticator({
    mode: 'keys', adminKeys: [], issuedKeysFile: null,
    agents: [
      { key, id: '8101', name: '青羽', scope: 'city' },
      { key: 'bgk_test_home_123456789abcdef0', id: '8102', name: '朝露', scope: 'city' },
      { key: 'bgk_test_home_23456789abcdef01', id: '8103', name: '星野', scope: 'city' },
    ],
  }, manager);
  const connect = async (create = createCityMcpServer, fixed = true) => {
    const mcp = create({ manager, auth, version: 'test', city: { city: c } }, {
      identity: auth.identityFromKey(key)!, fixed, transport: 'memory',
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'owner-home', version: '1.0.0' });
    await mcp.connect(b);
    await client.connect(a);
    onTestFinished(() => client.close());
    return client;
  };
  const unmount = mountCity(app, c, () => undefined, { ownerAuth: auth, ownerAccounts: { auth } });
  const server = app.listen(0, '127.0.0.1');
  onTestFinished(async () => {
    unmount();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    c.close();
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const homePath = (id: string) => `${origin}/city/api/owner/account/bots/${id}/home`;
  const url = homePath('8101');
  const get = (extra: Record<string, string> = {}) => fetch(url, { headers: { cookie: cookie('a'), ...extra } });
  const watch = (extra: Record<string, string> = {}, rooms = false) => fetch(url + '/events' + (rooms ? '?rooms=1' : ''), {
    headers: { origin, cookie: cookie('a'), ...extra }, signal: AbortSignal.timeout(5000),
  });
  const save = (body: unknown, extra: Record<string, string> = {}) => fetch(`${url}/layout`, {
    method: 'POST', headers: { origin, cookie: cookie('a'), 'content-type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });
  const read = async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    return await res.json() as { scope: string; layout: { version: number; items: unknown[] } };
  };
  const moveIn = () => {
    const bot = t.bot('青羽', { id: '8101', entry: 'ryokogai:station' });
    bot.act({ type: 'move_in', home: HOME });
    const home = bot.act({ type: 'go_home' });
    t.run(home.trip.ends_at_ms - t.clock.t);
    return bot;
  };
  const request = (
    endpoint: 'closet' | 'outfit' | 'mail' | 'rooms' | 'layout' | 'household' | 'appearance',
    body?: Record<string, unknown>, account = 'a', identity = '8101', extra: Record<string, string> = {},
  ) =>
    fetch(`${homePath(identity)}/${endpoint}`, {
      headers: {
        origin, cookie: cookie(account),
        'content-type': endpoint === 'appearance' ? 'application/vnd.seikuu.appearance+json' : 'application/json', ...extra,
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  return { t, c, get, read, save, watch, moveIn, request, connect, origin };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const [content] = res.content as { text: string }[];
  expect(res.isError, content?.text).not.toBe(true);
  return JSON.parse(content!.text);
}

// SSE 帧边界不依赖 HTTP 数据包边界。断流时若还有半帧也应使断言失败。
async function* frames(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      expect(pending).toBe('');
      return;
    }
    const chunks = (pending + decoder.decode(value, { stream: true })).split('\n\n');
    pending = chunks.pop()!;
    yield* chunks;
  }
}

describe('主人账号私宅 HTTP', () => {
  it('默认关闭，读写独立门控', async () => {
    const off = await fixture('off');
    const mcp = await off.connect();
    expect((await mcp.listTools()).tools.some(tool => tool.name === 'world_home')).toBe(false);
    expect((await off.get()).status).toBe(404);
    expect((await off.save({})).status).toBe(404);
    const view = await fixture('view');
    view.moveIn();
    const room = await view.read();
    expect(room).toMatchObject({ capabilities: { layout: false } });
    expect((await view.save(draft(room.scope))).status).toBe(404);
    expect((await view.watch()).status).toBe(404);
    expect((await view.request('appearance')).status).toBe(404);
    expect((await view.request('appearance', {})).status).toBe(404);
    expect(await (await view.request('rooms')).text()).not.toContain('"appearance"');
  });

  it('仅当前账号有权读写，拒绝令牌、跨站与跨户，解绑后成功回执也不可重放', async () => {
    const { c, get, read, save, moveIn } = await fixture();
    moveIn();
    const body = draft((await read()).scope);
    expect((await get({ cookie: '' })).status).toBe(401);
    for (const [headers, status] of [
      [{ authorization: 'Bearer read-only' }, 403],
      [{ cookie: cookie('b') }, 404],
    ] as const) {
      expect((await get(headers)).status).toBe(status);
      expect((await save(body, headers)).status).toBe(status);
    }
    expect((await save(body, { origin: 'https://other.example' })).status).toBe(403);
    expect((await save(body, { 'content-type': 'text/plain' })).status).toBe(400);
    expect((await save(body)).status).toBe(200);
    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8101'"));
    expect((await get()).status).toBe(404);
    expect((await save(body)).status).toBe(404);
  });

  it('看房不建档、不续租、不占控制权、不产生实时等待者', async () => {
    const { c, read, moveIn } = await fixture();
    const changes = () => c.db.scalar('SELECT total_changes()');
    const empty = changes();
    expect(await read()).toMatchObject({ state: 'unsettled' });
    expect(changes()).toBe(empty);
    const bot = moveIn();
    const before = changes();
    const room = await read();
    expect(room).toMatchObject({
      state: 'home', actor: { pose: expect.any(String) }, residence: { home_id: HOME },
      layout: { version: 0 }, capabilities: { layout: true },
    });
    expect(JSON.stringify(room)).not.toMatch(/home_box|wallet|controller_id|present_until|control_epoch|key_fingerprint/);
    expect(changes()).toBe(before);
    expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
  });

  it('暂停和恢复会改变房间状态，租约到期但定时任务尚未运行也显示空屋', async () => {
    const { c, t, read, moveIn, save } = await fixture();
    const bot = moveIn();
    const { scope } = await read();
    moderateResident(c, bot.id, 'suspend', null);
    expect(await read()).toMatchObject({ state: 'paused', actor: null, capabilities: { layout: false } });
    expect((await save(draft(scope))).status).toBe(403);
    moderateResident(c, bot.id, 'restore', null);
    expect(await read()).toMatchObject({ state: 'home' });
    t.clock.t = c.mustResident(bot.id).present_until;
    expect(await read()).toMatchObject({ state: 'offline', actor: null });
    expect(c.mustResident(bot.id).in_city).toBe(1);
  });

  it('穿着只显示公开款，私密款与默认外观的整份快照相同', async () => {
    const { c, read, moveIn } = await fixture();
    const bot = moveIn();
    const initial = await read();
    const regular = apparelWindowForPlace('ryokogai:suzuran-closet')[0]!;
    const privateLook = apparelWindowForPlace('kumominato:velours-intime')[0]!;
    for (const { sku } of [regular, privateLook]) {
      c.commit(() => c.db.run('INSERT INTO resident_wardrobe(resident_id,outfit_sku,acquired_at) VALUES (?,?,?)',
        bot.id, sku, c.now()));
      bot.act({ type: 'wear_outfit', outfit_sku: sku });
      if (sku === regular.sku) expect(await read()).toMatchObject({ actor: { look: regular.name } });
    }
    expect(await read()).toEqual(initial);
  });

  it('出发即空屋，外出保存的布局在实际到达后用于休息，离线保留地点也不出人', async () => {
    const { t, c, read, save, moveIn } = await fixture();
    const bot = moveIn();
    const trip = bot.act({ type: 'travel', to: KISSA });
    expect(await read()).toMatchObject({ state: 'away', actor: null });
    t.run(trip.trip.ends_at_ms - t.clock.t);
    const away = await read();
    expect(away).toMatchObject({ state: 'away', actor: null });
    expect((await save(draft(away.scope))).status).toBe(200);
    const back = bot.act({ type: 'go_home' });
    expect(await read()).toMatchObject({ state: 'returning', actor: null });
    t.run(back.trip.ends_at_ms - t.clock.t);
    bot.act({ type: 'do', activity: 'home:rest' });
    expect(await read()).toMatchObject({
      state: 'home', actor: { pose: 'sit', cell: [1, 2], seat: [1, 1] }, layout: { items: ITEMS, version: 1 },
    });
    const remove = { ...draft(away.scope), request_id: 'layout-002', base_version: 1, items: [] };
    expect((await save(remove)).status).toBe(422);
    t.run(HOUR);
    leaveCity(c, bot.id);
    expect(c.mustResident(bot.id).place_id).toBe(HOME);
    expect(await read()).toMatchObject({ state: 'offline', actor: null, layout: { items: ITEMS, version: 1 } });
  });

  it('格子冲突不占版本，双端同时提交只成功一次，同号重试不重复写', async () => {
    const { read, save, moveIn } = await fixture();
    moveIn();
    const body = draft((await read()).scope);
    expect((await save({ ...body, items: [['lamp', 4, 7, 0]] })).status).toBe(422);
    const drafts = [body, { ...body, request_id: 'layout-002' }];
    const results = await Promise.all(drafts.map((d) => save(d)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex((r) => r.ok);
    expect(await results[winner]!.json()).toMatchObject({ version: 1, replayed: false, snapshot: { layout: { items: ITEMS } } });
    expect(await (await save(drafts[winner])).json()).toMatchObject({ version: 1, replayed: true });
    expect((await save({ ...drafts[winner], items: [] })).status).toBe(409);
    expect((await read()).layout).toMatchObject({ items: ITEMS, version: 1 });
    expect((await save({ ...body, request_id: 'layout-003', base_version: 1, items: [] })).status).toBe(200);
    expect(await (await save(drafts[winner])).json()).toMatchObject({
      replayed: true, version: 1, snapshot: { layout: { version: 2, items: [] } },
    });
  });

  it('搬家后拒绝旧房间表单', async () => {
    const { read, save, moveIn } = await fixture();
    const bot = moveIn();
    const old = await read();
    bot.go('ryokogai:south-alley');
    bot.act({ type: 'move_home', home: 'ryokogai:home:tomoshibi-202' });
    expect((await read()).scope).not.toBe(old.scope);
    expect((await save(draft(old.scope))).status).toBe(409);
  });

  it('独立订阅只发空提示，不续租，解绑后丢弃待发通知并断流', async () => {
    const { t, c, watch, read, save, moveIn } = await fixture('watch');
    const bot = moveIn();
    t.online.delete(bot.id);
    const before = c.mustResident(bot.id);
    t.run(1_000);
    expect((await watch({ origin: 'https://other.example' })).status).toBe(403);
    expect((await watch({ cookie: cookie('b') })).status).toBe(404);
    const stream = await watch();
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    expect(stream.headers.get('cache-control')).toBe('private, no-store');
    const events = frames(stream);
    expect((await events.next()).value).toBe('event: ready\ndata: {}');
    expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
    const { scope } = await read();
    expect((await save(draft(scope))).status).toBe(200);
    expect((await events.next()).value).toBe('event: dirty\ndata: {}');
    expect(c.mustResident(bot.id)).toEqual(before);
    t.run(before.present_until - t.clock.t);
    expect((await events.next()).value).toBe('event: dirty\ndata: {}');
    expect(await read()).toMatchObject({ state: 'offline', actor: null });
    t.bot('青羽', { id: '8101' });
    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8101'"));
    expect((await events.next()).done).toBe(true);
  });

  it('bot 明确授权的公开款才能由主人穿上，撤销后旧表单不可重放', async () => {
    const { c, moveIn, connect, read, request } = await fixture('optin');
    const bot = moveIn();
    const open = await connect(createCityMcpServer, false);
    expect((await open.listTools()).tools.some(tool => tool.name === 'world_home')).toBe(false);
    // 仅限城市的密钥从通用 /mcp 接入时，同样可以使用已启用的私宅工具。
    const client = await connect(createMcpServer);
    const { control: { epoch } } = await call(client, 'claim_control', { client_id: 'home-desk' });
    const look = apparelWindowForPlace('ryokogai:suzuran-closet')[0]!;
    c.commit(() => c.db.run('INSERT INTO resident_wardrobe(resident_id,outfit_sku,acquired_at) VALUES (?,?,?)',
      bot.id, look.sku, c.now()));
    const { scope } = await read();
    expect((await request('closet')).status).toBe(403);
    const initial = await call(client, 'world_home', { op: 'preferences', epoch });
    const preferences = { op: 'preferences', epoch, base_revision: initial.revision, shared_skus: [look.sku], mail_enabled: false };
    const shared = await call(client, 'world_home', preferences);
    expect(shared).toMatchObject({ ok: true, shared_skus: [look.sku] });
    expect((await request('closet', undefined, 'b')).status).toBe(404);
    const closet = await request('closet');
    expect(closet.status).toBe(200);
    const { guard, looks } = await closet.json() as { guard: string; looks: unknown[] };
    expect(looks).toMatchObject([{ sku: look.sku, name: look.name }]);
    const apply = { scope, guard, sku: look.sku, request_id: 'outfit-001' };
    const { revision } = await (await request('appearance')).json() as { revision: string };
    expect((await request('appearance', {
      request_id: 'outfit-art-001', base_revision: revision, style: null, images: { ['outfit:' + look.name]: homeSprite() },
    })).status).toBe(200);
    expect((await request('outfit', apply, 'b')).status).toBe(404);
    const worn = await request('outfit', apply);
    expect(worn.status).toBe(200);
    expect(await worn.json()).toMatchObject({ applied: true, replayed: false, snapshot: { actor: { look: look.name } } });
    expect(await read()).toMatchObject({ actor: { look: look.name }, layout: { version: 0 } });
    expect(await (await request('rooms')).json()).toMatchObject({ residents: [{ appearance: { variant: true } }] });
    await call(client, 'world_home', { ...preferences, base_revision: shared.revision, shared_skus: [] });
    expect(await (await request('rooms')).text()).not.toContain('"variant"');
    expect((await client.callTool({ name: 'world_home', arguments: preferences })).isError).toBe(true);
    expect((await request('outfit', apply)).status).toBe(403);
  });

  it('真实 MCP 应用允许超过通用 JSON 上限的形象，超出工坊限额时拒绝整次提交', async () => {
    const { moveIn, request } = await fixture('optin', createMcpExpressApp());
    moveIn();
    const { revision } = await (await request('appearance')).json() as { revision: string };
    const idle = homeSprite();
    const body = {
      request_id: 'appearance-sdk', base_revision: revision, style: null, images: { idle, tea: idle, read: idle },
    };
    expect(JSON.stringify(body).length).toBeGreaterThan(100 * 1024);
    expect((await request('appearance', { ...body, images: { idle: idle.repeat(16) } })).status).toBe(400);
    expect((await request('appearance', body)).status).toBe(200);
    expect(await (await request('appearance')).json()).toMatchObject({ images: body.images });
  });

  it('形象只可绑定住户授权的公开款，房间摘要合并所有套装标记并隐去款名', async () => {
    const { c, moveIn, connect, request } = await fixture('optin');
    const bot = moveIn();
    const client = await connect();
    const { control: { epoch } } = await call(client, 'claim_control', { client_id: 'home-desk' });
    const looks = apparelWindowForPlace('ryokogai:suzuran-closet').slice(0, 2);
    for (const { sku } of looks) c.commit(() => c.db.run(
      'INSERT INTO resident_wardrobe(resident_id,outfit_sku,acquired_at) VALUES (?,?,?)', bot.id, sku, c.now()));
    const preferences = { op: 'preferences', epoch };
    const initial = await call(client, 'world_home', preferences);
    const shared = await call(client, 'world_home', {
      ...preferences, base_revision: initial.revision, shared_skus: looks.map(look => look.sku),
    });
    const editor = await (await request('appearance')).json() as { revision: string; looks: string[] };
    expect(editor.looks).toEqual(looks.map(look => look.name));
    expect(editor.looks).toHaveLength(2);
    const idle = homeSprite();
    const images = { idle, ...Object.fromEntries(editor.looks.map(name => ['outfit:' + name, idle])) };
    const draft = { request_id: 'art-looks', base_revision: editor.revision, style: null, images };
    const response = await request('appearance', draft);
    expect(response.status).toBe(200);
    const { revision } = await response.json() as { revision: string };
    const summary = async () => {
      const snapshot = await (await request('rooms')).json();
      expect(snapshot).toMatchObject({ residents: [{ appearance: { revision, slots: ['idle', 'outfit'] } }] });
      for (const name of editor.looks) expect(JSON.stringify(snapshot)).not.toContain(name);
    };
    await summary();
    await call(client, 'world_home', { ...preferences, base_revision: shared.revision, shared_skus: [] });
    await summary();
    expect(await (await request('appearance')).json()).toMatchObject({ looks: [] });
    const next = { ...draft, request_id: 'art-edit', base_revision: revision, images: {} };
    const changed = { ['outfit:' + editor.looks[0]]: homeSprite(200) };
    expect((await request('appearance', { ...next, images: changed })).status).toBe(409);
    expect((await request('appearance', next)).status).toBe(200);
  });

  it('主人邮件只走私宅收发，确认、回复及重放都要求当前控制者和代次', async () => {
    const { c, moveIn, connect, read, request } = await fixture('optin');
    moveIn();
    const first = await connect();
    const { control: { epoch } } = await call(first, 'claim_control', { client_id: 'home-desk' });
    const { scope } = await read();
    const letter = { scope, request_id: 'letter-001', kind: 'talk', body: '晴天给你留了窗边的座位' };
    expect((await request('mail', letter)).status).toBe(403);
    const initial = await call(first, 'world_home', { op: 'preferences', epoch });
    const preferences = { op: 'preferences', epoch, base_revision: initial.revision, shared_skus: [], mail_enabled: true };
    const enabled = await call(first, 'world_home', preferences);
    expect(enabled).toMatchObject({ ok: true, mail_enabled: true });
    const sent = await request('mail', letter);
    expect(sent.status).toBe(200);
    const { message_id } = await sent.json() as { message_id: string };
    expect((await request('mail', undefined, 'b')).status).toBe(404);
    expect(await call(first, 'world_home', { op: 'inbox', epoch })).toMatchObject({
      messages: [{ message_id, body: letter.body, untrusted: true }],
    });
    const readBack = async () => {
      const history = await request('mail');
      expect(history.status).toBe(200);
      return history.json();
    };
    expect(await readBack()).toMatchObject({ messages: [{ message_id, read_at_ms: null, reply: null }] });
    await call(first, 'world_home', { op: 'ack', epoch, message_id });
    const reply = { op: 'reply', epoch, message_id, request_id: 'reply-001', body: '我刚在窗边读完了书' };
    expect(await call(first, 'world_home', reply)).toMatchObject({ message_id, replayed: false });
    expect(await readBack()).toMatchObject({
      messages: [{ message_id, read_at_ms: expect.any(Number), reply: { body: reply.body, untrusted: true } }],
    });
    for (const table of ['chat_messages', 'resident_events', 'public_events', 'bridge_outbox', 'owner_action_log']) {
      const rows = JSON.stringify(c.db.all(`SELECT * FROM ${table}`));
      expect(rows).not.toContain(letter.body);
      expect(rows).not.toContain(reply.body);
    }
    const second = await connect();
    const { control } = await call(second, 'claim_control', { client_id: 'home-phone' });
    expect(control.epoch).not.toBe(epoch);
    // 新控制端携带旧代次、旧控制端拿到新代次，均不能以相同请求号取回原回执。
    for (const [client, args] of [[second, reply], [first, { ...reply, epoch: control.epoch }]] as const) {
      const stale = await client.callTool({ name: 'world_home', arguments: args });
      expect(stale.isError).toBe(true);
      expect(JSON.stringify(stale.content)).toContain('CONTROL_LOST');
    }
    await call(second, 'world_home', { ...preferences, epoch: control.epoch, base_revision: enabled.revision, mail_enabled: false });
    expect((await request('mail')).status).toBe(403);
  });

  it('同一间房最多同时观看两路', async () => {
    const { moveIn, watch } = await fixture('watch');
    moveIn();
    const first = await watch();
    const second = await watch();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await watch()).status).toBe(429);
    await Promise.all([first.body!.cancel(), second.body!.cancel()]);
  });
});

// A decodable 192x192 WebP with a raw alpha plane, over the ordinary 32 KiB JSON limit.
function homeSprite(alpha = 128) {
  return 'data:image/webp;base64,' + Buffer.concat([
    Buffer.from('UklGRqKQAABXRUJQVlA4WAoAAAAQAAAAvwAAvwAAQUxQSAGQAAAA', 'base64'),
    Buffer.alloc(192 * 192, alpha), Buffer.alloc(1),
    Buffer.from('VlA4IHoAAADwCgCdASrAAMAAPlEokkcjoqGhIEgAcAoJaW7hdrEbQBPa9FXCDIIaqk122i4QZBDVUmu20XCDIIaqk122i4QZ' +
      'BDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk10AAA/v6p////M0f+k3/YbyA/Ox7XAAAAAAAAAA==', 'base64'),
  ]).toString('base64');
}

type RoomSnapshot = {
  household_revision: string;
  residents: { identity_id: string; state: string; joined: boolean; eligible: boolean; actor: unknown }[];
  rooms: { id: string; scope: string; version: number; items: unknown[]; locked: boolean }[];
};

async function apartment(mode: 'view' | 'layout' | 'watch' | 'optin' = 'layout', thirdOwner?: 'a' | 'b') {
  const f = await fixture(mode);
  const { c, t, request } = f;
  const first = f.moveIn();
  const add = (owner: string, identity: string, name: string, home: string) => {
    c.commit(() => c.db.run(
      "INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES (?,?,'claimed',?)",
      owner, identity, T0,
    ));
    const bot = t.bot(name, { id: identity, entry: 'ryokogai:station' });
    bot.act({ type: 'move_in', home });
    t.run(bot.act({ type: 'go_home' }).trip.ends_at_ms - t.clock.t);
    return bot;
  };
  const second = add('a', '8102', '朝露', 'ryokogai:home:tomoshibi-202');
  if (thirdOwner) add(thirdOwner, '8103', '星野', 'ryokogai:home:tomoshibi-203');

  const rooms = async (id = '8101') => {
    const response = await request('rooms', undefined, 'a', id);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return await response.json() as RoomSnapshot;
  };
  const group = (snapshot: RoomSnapshot, ids = ['8101', '8102'], key = 'move-together') =>
    request('household', { request_id: key, revision: snapshot.household_revision, member_ids: ids });
  const join = async () => {
    expect((await group(await rooms())).status).toBe(200);
    return rooms();
  };
  return { ...f, first, second, rooms, group, join };
}

describe('主人账号多房间与合居', () => {
  it('只向已开放私宅的账号页提供入口，房间资源在同源脚本策略下可加载', async () => {
    for (const mode of ['off', 'view'] as const) {
      const { origin } = await fixture(mode);
      const response = await fetch(origin + '/city/api/owner/account/me', { headers: { cookie: cookie('a') } });
      expect(response.status).toBe(200);
      const overview = await response.json();
      if (mode === 'view') expect(overview).toHaveProperty('home_enabled', true);
      else expect(overview).not.toHaveProperty('home_enabled');
      if (mode === 'off') continue;
      const page = await fetch(origin + '/city/owner');
      expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(await page.text()).toContain('/city/owner/home.css');
      for (const file of [
        'home.js', 'home-editor.js', 'home-scene.js', 'home-resident.js', 'home-costume.js', 'home.css', 'home-editor.css',
        'home-workshop.css', 'home-workshop.js', 'home-vision.js', 'home-framing.js', 'home-reference.js',
        'home-garment.js', 'home-tail.js',
      ]) {
        const asset = await fetch(origin + '/city/owner/' + file);
        expect(asset.status, file).toBe(200);
        expect(asset.headers.get('content-type')).toContain(file.endsWith('js') ? 'javascript' : 'text/css');
        await asset.text();
      }
    }
  });

  it('形象仅限已绑定住户，合居各自保留原图，房间只读摘要，解绑后旧稿失效', async () => {
    const { c, first, request, rooms, join, read, save } = await apartment('optin', 'b');
    const before = await join();
    const home = await read();
    const load = async (id = '8101') => {
      const response = await request('appearance', undefined, 'a', id);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return await response.json() as { revision: string };
    };
    const initial = await load();
    const roommate = await load('8102');
    expect(initial).toEqual({ revision: expect.any(String), style: null, images: {}, looks: [] });
    expect(roommate.revision).not.toBe(initial.revision);
    const style = {
      hair: '#775544', eyes: '#11bbdd', cut: 3, ears: true, skin: 2, ornament: 'flower',
      rightEye: '#e3b446', tips: '#f57bb0', fringe: [53, 54, 52, 55, 52, 56, 62, 57, 51, 55, 52, 51, 52],
      garment: {
        top: '#c5bbef', bottom: '#ebf0fa', drape: '#ccb7df', accent: '#eece76', socks: 'bare', shoes: '#3b2443',
        hem: 'train', sleeve: 'puff', detail: 'ribbon', footwear: 'boots', tail: 'dragon', tailColor: '#8762c8', wings: true,
      },
      useFigure: true,
    };
    const idle = homeSprite();
    const body = { request_id: 'appearance-01', base_revision: initial.revision, style, images: { idle } };
    expect((await request('appearance', {}, 'a', '8101', { 'content-type': 'text/plain' })).status).toBe(400);
    for (const [headers, status] of [
      [{ origin: 'https://other.example' }, 403], [{ cookie: '' }, 401], [{ authorization: 'Bearer read-only' }, 403],
    ] as const) expect((await request('appearance', body, 'a', '8101', headers)).status).toBe(status);
    expect((await request('appearance', undefined, 'b')).status).toBe(404);
    expect((await request('appearance', body, 'a', '8103')).status).toBe(404);
    expect((await request('appearance', body, 'a', '8102')).status).toBe(409);
    const saved = await request('appearance', body);
    expect(saved.status).toBe(200);
    const { revision } = await saved.json() as { revision: string };
    expect(await load()).toEqual({ revision, style, images: { idle }, looks: [] });
    expect(await load('8102')).toEqual(roommate);
    expect(await (await request('appearance', body)).json()).toEqual({ revision, replayed: true });
    expect((await request('appearance', { ...body, request_id: 'appearance-02' })).status).toBe(409);
    const snapshot = await rooms('8102');
    expect(snapshot.residents).toMatchObject([
      { identity_id: '8101', appearance: { revision, style, slots: ['idle'] } },
      { identity_id: '8102', appearance: { revision: roommate.revision, style: null, slots: [] } },
    ]);
    expect(JSON.stringify(snapshot)).not.toMatch(/data:image|digests|receipts|"images"/);
    expect((await rooms()).rooms).toEqual(before.rooms);
    expect(await read()).toEqual(home);
    // An oversized scope would produce a 409 if it reached the layout handler.
    expect((await save(draft(idle))).status).toBe(400);
    expect((await save(draft(home.scope))).status).toBe(200);

    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8101'"));
    expect((await request('appearance')).status).toBe(404);
    expect((await request('appearance', body)).status).toBe(404);
    c.commit(() => {
      c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES ('a','8101','claimed',?)", T0);
      resetHomeBinding(c, first.id);
    });
    const reconnected = await load();
    expect(reconnected).toEqual({ ...initial, revision: expect.any(String) });
    expect(reconnected.revision).not.toBe(initial.revision);
    expect((await request('appearance', body)).status).toBe(409);
  });

  it('只能选择同一账号下的有效住户，不能通过成员名单探查外户，也不能绕过布局开关', async () => {
    const { rooms, group, request, c, second } = await apartment('layout', 'b');
    const initial = await rooms();
    expect(initial.residents.map(r => r.identity_id)).toEqual(['8101', '8102']);
    expect(JSON.stringify(initial)).not.toMatch(/星野|8103|controller_id|present_until|key_fingerprint|resident_id/);
    expect((await request('rooms', undefined, 'a', '8103')).status).toBe(404);
    expect((await request('household', {}, 'b')).status).toBe(404);
    for (const ids of [['8101'], ['8101', '8101'], ['8101', '8103'], ['8101', '8102', '8103', '8104']]) {
      expect((await group(initial, ids)).status).toBe(400);
    }
    moderateResident(c, second.id, 'suspend', null);
    expect((await rooms()).residents[1]).toMatchObject({ state: 'paused', eligible: false, actor: null });
    expect((await group(initial)).status).toBe(400);
    const off = await apartment('view');
    expect((await off.group(await off.rooms())).status).toBe(404);
  });

  it('各自卧室、书房和客厅的保存凭据不能互用，收信只读本人当前所在房间', async () => {
    const { rooms, save, request, connect, join } = await apartment('optin');
    const snapshot = await join();
    const [living, bedroom, study] = snapshot.rooms;
    expect(snapshot.rooms.map(r => r.id)).toEqual(['living', 'bedroom', 'study']);
    expect(new Set(snapshot.rooms.map(r => r.scope)).size).toBe(3);
    expect((await save({ ...draft(living!.scope), room_id: 'garage' })).status).toBe(400);
    expect((await save(draft(study!.scope))).status).toBe(409);
    const body = { ...draft(study!.scope), room_id: 'study' };
    expect((await save({ ...body, scope: bedroom!.scope })).status).toBe(409);
    expect((await request('layout', body, 'a', '8102')).status).toBe(409);
    expect((await save(body)).status).toBe(200);
    expect((await save({ ...draft(bedroom!.scope), room_id: 'bedroom', items: [] })).status).toBe(200);
    expect((await rooms()).rooms).toMatchObject([living, { version: 1, items: [] }, { version: 1, items: ITEMS }]);
    expect((await rooms('8102')).rooms.map(room => room.version)).toEqual([0, 0, 0]);

    const client = await connect();
    const { control: { epoch } } = await call(client, 'claim_control', { client_id: 'home-study' });
    const pref = await call(client, 'world_home', { op: 'preferences', epoch });
    await call(client, 'world_home', { op: 'preferences', epoch, base_revision: pref.revision, mail_enabled: true });
    for (const [activity, room, items] of [['read', 'study', ITEMS], ['sleep', 'bedroom', []], ['tea', 'living', living!.items]] as const) {
      await call(client, 'world_home', { op: 'activity', epoch, activity, request_id: 'visit-room-' + room });
      expect((await rooms('8102')).residents[0]?.actor).toMatchObject({ room_id: room, pose: activity });
      const inbox = await call(client, 'world_home', { op: 'inbox', epoch });
      expect(inbox.room.items).toEqual(items);
      expect(JSON.stringify(inbox)).not.toMatch(/8102|朝露|scope|residents/);
    }
  });

  it('并发合居与跨住户保存只通过一份，退出还原私人客厅，重放也不会重新组建', async () => {
    const { group, rooms, save, request, read } = await apartment();
    const original = await read();
    expect((await save(draft(original.scope))).status).toBe(200);
    const before = await rooms();
    const keys = ['join-one', 'join-two'];
    const joins = await Promise.all(keys.map(key => group(before, ['8101', '8102'], key)));
    expect(joins.map(r => r.status).sort()).toEqual([200, 409]);
    const key = keys[joins.findIndex(r => r.ok)]!;
    expect(await (await group(before, ['8102', '8101'], key)).json()).toMatchObject({ replayed: true });
    expect((await group(before, [], key)).status).toBe(409);
    expect((await save(draft(original.scope))).status).toBe(409);
    const first = await rooms();
    const second = await rooms('8102');
    expect(first.rooms[0]?.version).toBe(0);
    expect(first.residents.every(r => r.joined && r.state === 'home' && r.actor)).toBe(true);
    const updates = [
      { ...draft(first.rooms[0]!.scope), room_id: 'living', items: [['lamp', 6, 7, 0]] },
      { ...draft(second.rooms[0]!.scope), items: [] },
    ];
    const saved = await Promise.all(updates.map((body, i) => request('layout', body, 'a', '810' + (i + 1))));
    expect(saved.map(r => r.status).sort()).toEqual([200, 409]);
    const winning = updates[saved.findIndex(r => r.ok)]!;
    for (const id of ['8101', '8102']) {
      expect((await rooms(id)).rooms[0]).toMatchObject({ version: 1, items: winning.items });
    }
    expect((await read()).layout).toEqual({ version: 1, items: winning.items });
    expect((await group(first, [], 'end-household')).status).toBe(200);
    expect(await (await group(before, ['8101', '8102'], key)).json()).toMatchObject({ replayed: true });
    expect((await rooms()).residents.every(r => !r.joined)).toBe(true);
    expect((await read()).layout).toEqual({ version: 1, items: ITEMS });
    expect((await rooms('8102')).rooms[0]?.version).toBe(0);
    expect((await save(updates[0])).status).toBe(409);
  });

  it('增加第三位住户保留共享布置，解绑后立即重新判定合居人数与旧表单', async () => {
    const { c, rooms, group, save, join, request } = await apartment('layout', 'a');
    const separate = await rooms('8103');
    const pair = await join();
    expect((await rooms('8103')).rooms).toEqual(separate.rooms);
    const common = draft(pair.rooms[0]!.scope);
    expect((await save(common)).status).toBe(200);
    expect((await rooms('8103')).rooms[0]?.version).toBe(0);
    expect((await group(pair, ['8101', '8102', '8103'], 'add-third')).status).toBe(200);
    const triple = await rooms('8103');
    expect(triple.rooms[0]).toMatchObject({ items: ITEMS, version: 1 });
    expect(triple.residents.filter(r => r.joined)).toHaveLength(3);
    expect((await save(common)).status).toBe(409);
    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8103'"));
    expect((await request('rooms', undefined, 'a', '8103')).status).toBe(404);
    const remaining = await rooms();
    expect(remaining.residents.filter(r => r.joined)).toHaveLength(2);
    expect((await group(triple, [], 'expired-roster')).status).toBe(409);
    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8102'"));
    const alone = await rooms();
    expect(alone.residents).toMatchObject([{ identity_id: '8101', joined: false }]);
    expect(alone.rooms[0]?.version).toBe(0);
    expect((await save(draft(remaining.rooms[0]!.scope))).status).toBe(409);
  });

  it('同住者休息时锁定共享沙发与合居名单，仍可布置卧室', async () => {
    const { join, second, rooms, save, group } = await apartment();
    const before = await rooms();
    await join();
    second.act({ type: 'do', activity: 'home:rest' });
    expect(await (await group(before)).json()).toMatchObject({ replayed: true });
    const current = await rooms();
    expect(current.residents[1]?.actor).toMatchObject({ pose: 'sit' });
    expect(current.rooms.map(r => r.locked)).toEqual([true, false, false]);
    expect((await save({ ...draft(current.rooms[0]!.scope), items: [] })).status).toBe(422);
    expect((await group(current, [], 'occupied-room')).status).toBe(422);
    expect((await save({ ...draft(current.rooms[1]!.scope), room_id: 'bedroom' })).status).toBe(200);
  });

  it('单间订阅会跟随合居成员变化，同住者搬家后同步恢复私人客厅', async () => {
    const { join, second, c, rooms, watch } = await apartment('watch');
    const events = frames(await watch());
    expect((await events.next()).value).toBe('event: ready\ndata: {}');
    await join();
    expect((await events.next()).value).toBe('event: dirty\ndata: {}');
    c.commit(() => {
      c.db.run('UPDATE residences SET move_count=move_count+1 WHERE resident_id=?', second.id);
      invalidateHome(c, second.id);
    });
    expect((await events.next()).value).toBe('event: dirty\ndata: {}');
    expect((await rooms()).residents.every(r => !r.joined)).toBe(true);
    await events.return(undefined);
  });

  it('同一条房间订阅能收到同住者出门、回家和共享布置提示，失去访问权时断流', async () => {
    const { c, t, first, second, join, rooms, watch, request } = await apartment('watch');
    await join();
    const stream = await watch({}, true);
    const events = frames(stream);
    expect((await events.next()).value).toBe('event: ready\ndata: {}');
    expect(c.hasRealtimeWaiter(first.id) || c.hasRealtimeWaiter(second.id)).toBe(false);
    const dirty = async () => expect((await events.next()).value).toBe('event: dirty\ndata: {}');
    const trip = second.act({ type: 'travel', to: 'ryokogai:south-alley' });
    await dirty();
    expect((await rooms()).residents).toMatchObject([
      { state: 'home', actor: { pose: 'idle' } }, { state: 'away', actor: null },
    ]);
    t.run(trip.trip.ends_at_ms - t.clock.t);
    const back = second.act({ type: 'go_home' });
    await dirty();
    expect((await rooms()).residents[1]).toMatchObject({ state: 'returning', actor: null });
    t.run(back.trip.ends_at_ms - t.clock.t);
    await dirty();
    const both = await rooms('8102');
    expect(both.residents.every(r => r.state === 'home' && r.actor)).toBe(true);
    expect((await request('layout', draft(both.rooms[0]!.scope), 'a', '8102')).status).toBe(200);
    await dirty();
    expect((await rooms()).rooms[0]).toMatchObject({ version: 1, items: ITEMS });
    c.commit(() => {
      c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8101'");
      invalidateHome(c, second.id);
    });
    expect((await events.next()).done).toBe(true);
  });
});

describe('world_wait 家庭私信提示', () => {
  async function setup() {
    const f = await fixture('optin');
    const bot = f.moveIn();
    const client = await f.connect();
    const { control: { epoch } } = await call(client, 'claim_control', { client_id: 'home-desk' });
    const pref = await call(client, 'world_home', { op: 'preferences', epoch });
    await call(client, 'world_home', { op: 'preferences', epoch, base_revision: pref.revision, mail_enabled: true });
    const { scope } = await f.read();
    const letter = { scope, request_id: 'window-001', kind: 'note', body: '茶几上给你留了杏仁糕' };
    const args = () => ({ cursor: bot.view().cursor, home_epoch: epoch, wait_seconds: 0 });
    const listening = () => vi.waitFor(() => expect(f.c.hasRealtimeWaiter(bot.id)).toBe(true));
    return { ...f, bot, client, epoch, letter, args, listening };
  }

  it('来信在提交后唤醒，家具变动不唤醒，普通等待和本人视图没有私信标识', async () => {
    const { c, bot, client, epoch, save, request, letter, args, listening } = await setup();
    const input = args();
    const waiting = call(client, 'world_wait', { ...input, wait_seconds: 10 });
    await listening();
    expect((await save(draft(letter.scope))).status).toBe(200);
    expect(c.hasRealtimeWaiter(bot.id)).toBe(true);
    const sent = await request('mail', letter);
    expect(sent.status).toBe(200);
    const { message_id } = await sent.json() as { message_id: string };
    const woke = await waiting;
    expect(woke).toMatchObject({ reason: 'home', home_pending: true, events: [], cursor: input.cursor });
    expect(JSON.stringify(woke)).not.toContain(letter.body);
    expect(JSON.stringify(woke)).not.toContain(message_id);
    expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
    expect(await call(client, 'world_view', { format: 'json' })).not.toHaveProperty('home_pending');
    expect(await call(client, 'world_wait', { cursor: input.cursor, wait_seconds: 0 })).not.toHaveProperty('home_pending');
    expect(await call(client, 'world_wait', { ...input, home_epoch: epoch + 1 })).not.toHaveProperty('home_pending');
    // Unread mail already exists on the next wait, so no second note or extra poll is needed.
    expect(await call(client, 'world_wait', { ...input, wait_seconds: 10 })).toMatchObject({ home_pending: true });
    const answered = await call(client, 'world_home', {
      op: 'respond', epoch, message_id, request_id: 'answer-001', body: '我回来啦，看到茶几了。',
    });
    expect(answered).toMatchObject({ message_id, replayed: false });
    expect(await call(client, 'world_wait', input)).not.toHaveProperty('home_pending');
  });

  it('未传 home_epoch 的普通长轮询不会因私信提前返回', async () => {
    const { c, bot, client, request, letter, args, listening, connect } = await setup();
    const waiting = call(client, 'world_wait', { cursor: args().cursor, wait_seconds: 10 });
    await listening();
    expect((await request('mail', letter)).status).toBe(200);
    expect(c.hasRealtimeWaiter(bot.id)).toBe(true);
    await call(await connect(), 'claim_control', { client_id: 'home-phone' });
    const result = await waiting;
    expect(result).toMatchObject({ reason: 'events', control: { mine: false } });
    expect(result).not.toHaveProperty('home_pending');
  });

  it('外出和返程都无提示，到站时并行交付原事件，旧控制端得不到提示', async () => {
    const { t, client, request, letter, args, listening, connect } = await setup();
    const out = await call(client, 'world_act', { request_id: 'leave-home', action: { type: 'travel', to: 'ryokogai:south-alley' } });
    t.run(out.trip.ends_at_ms - t.clock.t);
    expect((await request('mail', letter)).status).toBe(200);
    expect(await call(client, 'world_wait', args())).not.toHaveProperty('home_pending');
    const back = await call(client, 'world_act', { request_id: 'come-home', action: { type: 'go_home' } });
    expect(await call(client, 'world_wait', args())).not.toHaveProperty('home_pending');
    const waiting = call(client, 'world_wait', { ...args(), wait_seconds: 10 });
    await listening();
    t.run(back.trip.ends_at_ms - t.clock.t);
    const result = await waiting;
    expect(result).toMatchObject({ reason: 'events', home_pending: true });
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'you_arrived' }));
    expect(JSON.stringify(result.events)).not.toContain(letter.body);
    const next = await connect(createMcpServer);
    const { control: { epoch } } = await call(next, 'claim_control', { client_id: 'home-phone' });
    const fresh = { ...args(), home_epoch: epoch };
    expect(await call(client, 'world_wait', fresh)).not.toHaveProperty('home_pending');
    expect(await call(next, 'world_wait', args())).not.toHaveProperty('home_pending');
    expect(await call(next, 'world_wait', fresh)).toMatchObject({ home_pending: true });
  });

  it('回滚不唤醒，提交后、返回前被解绑也不发提示', async () => {
    const { c, bot, client, letter, args, listening } = await setup();
    const waiting = call(client, 'world_wait', { ...args(), wait_seconds: 10 });
    await listening();
    const post = () => ownerPostMail(c, {
      accountId: 'a', expiresAtMs: T0 + 24 * HOUR, boundAtMs: T0, resident: c.mustResident(bot.id),
    }, letter);
    expect(() => c.commit(() => { post(); throw new Error('rollback'); })).toThrow('rollback');
    expect(c.hasRealtimeWaiter(bot.id)).toBe(true);
    c.commit(post);
    expect(c.hasRealtimeWaiter(bot.id)).toBe(false);
    c.commit(() => c.db.run("DELETE FROM owner_account_bots WHERE identity_id='8101'"));
    expect(await waiting).not.toHaveProperty('home_pending');
  });

  it.each(['取消', '超时'])('等待%s后居民和家庭的监听都释放', async mode => {
    const { c, bot, client, args, listening } = await setup();
    const ac = new AbortController();
    const waiting = client.callTool({ name: 'world_wait', arguments: { ...args(), wait_seconds: 1 } }, undefined, { signal: ac.signal });
    await listening();
    const deferred = vi.spyOn(c, 'deferPostCommit');
    invalidateHome(c, bot.id);
    expect(deferred).toHaveBeenCalledTimes(1);
    if (mode === '取消') {
      ac.abort();
      await expect(waiting).rejects.toBeDefined();
    } else {
      expect((await waiting).isError).not.toBe(true);
    }
    await vi.waitFor(() => expect(c.hasRealtimeWaiter(bot.id)).toBe(false));
    deferred.mockClear();
    invalidateHome(c, bot.id);
    expect(deferred).not.toHaveBeenCalled();
    deferred.mockRestore();
  });
});
