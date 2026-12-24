/**
 * 晴空都 V2.0（看板 #696）MCP / HTTP 接入修缮专项测试：
 *  - 城市专用入口 /mcp/city（Streamable HTTP + 配套 SSE）、独立会话池与重启复活隔离；
 *  - scope='city' 密钥在通用 /mcp 与专用 /mcp/city 的访问控制、issueKey / loadIssued 持久化；
 *  - AD-4 持久事实双模路由 shouldRouteToCity（不依赖内存标志，不劫持大厅/进行中对局/24h 赛后复盘）；
 *  - world_view 与 enter_world 的 format（text / json / both）、不在城只读不报错、首次进城 welcome；
 *  - 统一中文报错信封、入参校验挪进引擎（不抛 SDK 英文 -32602 且进日志）、附录 A schema 修复；
 *  - client_id 按持久身份稳定派生、request_id 省略时按 (sessionId, requestId) 派生且不按载荷去重；
 *  - world_query what=guide、history 数字字符串 before + 清零漏唤醒、route 地点名、原 /mcp 误调桌游 act/get_game_log 提示。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { SELF_VIEW_MAX_BYTES } from '../../src/city/views.js';
import { configSchema } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { CITY_DEDICATED_TOOLS, shouldRouteToCity } from '../../src/mcp/city.js';
import { CITY_SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS, createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { startHttpServer, type HttpHandle } from '../../src/server/http.js';
import { createRuntime, type Runtime } from '../../src/server/runtime.js';
import { fetchForRestart, restartTransportOptions } from '../restart-http.js';
import { KISSA, MIN, makeCity, type CityTest } from './helpers.js';

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await Promise.resolve(fn()).catch(() => undefined);
  }
});

function makeTempDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const KEY_B = 'bgk_v2_agent_b_0123456789';
const KEY_C = 'bgk_v2_agent_c_0123456789';
const KEY_CITY = 'bgk_v2_city_only_0123456789';
const KEY_NIA = 'bgk_v2_house_nia_0123456789';
const KEY_ADMIN = 'bgk_v2_admin_key_0123456789';

const B: Identity = { id: '7001', name: '小B' };
const C: Identity = { id: '7002', name: '小C' };
const CITY_BOT: Identity = { id: '7003', name: '城旅', scope: 'city' };
const NIA_QQ: Identity = { id: '3001', name: '妮娅' };

function makeInMemoryEnv(opts: {
  allowedAgents?: string[];
  dedicatedMcp?: boolean;
  cityParams?: Record<string, unknown>;
  housing?: { enabled?: boolean; houseDoor?: { enabled?: boolean } };
  nowRef?: { current: number };
} = {}) {
  const t: CityTest = makeCity({ params: opts.cityParams, ...(opts.housing ? { housing: opts.housing } : {}) });
  cleanups.push(() => t.c.close());
  const nowRef = opts.nowRef ?? { current: Date.UTC(2026, 10, 28, 10, 0, 0) };
  const manager = new GameManager({
    registry: createRegistry(),
    rng: new SeededRng('v2-mcp-city'),
    now: () => nowRef.current,
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: [KEY_ADMIN],
      agents: [
        { key: KEY_B, id: B.id, name: B.name },
        { key: KEY_C, id: C.id, name: C.name },
        { key: KEY_CITY, id: CITY_BOT.id, name: CITY_BOT.name, scope: 'city' },
        { key: KEY_NIA, id: NIA_QQ.id, name: NIA_QQ.name },
      ],
      issuedKeysFile: null,
    },
    manager,
  );
  const logs: string[] = [];
  const deps = {
    manager,
    auth,
    version: 'v2-test',
    log: (m: string) => logs.push(m),
    city: {
      city: t.c,
      auth,
      ...(opts.allowedAgents ? { allowedAgents: opts.allowedAgents } : {}),
      ...(opts.dedicatedMcp ? { dedicatedMcp: true } : {}),
    },
  };

  const connect = async (who: Identity, mode: 'general' | 'city' = 'general', fixed = true) => {
    const ctx: SessionContext = { identity: who, fixed, transport: 'memory' };
    const server = mode === 'city' ? createCityMcpServer(deps, ctx) : createMcpServer(deps, ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `test-${mode}`, version: '1.0.0' });
    await server.connect(b);
    await client.connect(a);
    cleanups.push(async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    });
    return { client, ctx };
  };

  return { t, manager, auth, deps, logs, nowRef, connect };
}

async function callRaw(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await callRaw(client, name, args);
  if (res.isError) throw new Error(`工具 ${name} 失败：${res.content[0]?.text}`);
  return JSON.parse(res.content[0]!.text);
}

function parseEnvelopeError(res: ToolResult): {
  say: string;
  envelope: Record<string, unknown>;
  fix?: string;
  code?: string;
  raw: string;
} {
  expect(res.isError).toBe(true);
  const raw = res.content[0]!.text;
  const lines = raw.split('\n');
  const say = (lines[0] ?? '').replace(/^❌\s*/, '').trim();
  const jsonLine = lines.find((l) => l.trim().startsWith('{') && l.trim().endsWith('}'));
  const envelope = jsonLine ? (JSON.parse(jsonLine) as Record<string, unknown>) : {};
  const fixLine = lines.find((l) => l.trim().startsWith('💡'));
  const codeLine = lines.find((l) => /^\(code: ([A-Z_]+)\)$/.test(l.trim()));
  return {
    say,
    envelope,
    ...(fixLine ? { fix: fixLine.replace(/^💡\s*/, '').trim() } : {}),
    ...(codeLine ? { code: codeLine.match(/\(code: ([A-Z_]+)\)/)?.[1] } : {}),
    raw,
  };
}

async function waitCityReady(rt: Runtime): Promise<void> {
  for (let i = 0; i < 100 && rt.city && rt.city.status !== 'running'; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(rt.city?.status).toBe('running');
}

describe('晴空都 V2.0：城市专用入口 /mcp/city（工具集、指令、动态说明）', () => {
  it('/mcp/city 只注册 11 个城市工具、1 个资源和 1 个提示词，绝不暴露桌游/票据/管理工具', async () => {
    // 明确关住处开关：V2.2 住宅区开启后邻里板会复用 leave_trace
    const env = makeInMemoryEnv({
      dedicatedMcp: true,
      cityParams: { tracesEnabled: false },
      housing: { enabled: false },
    });
    const { client } = await env.connect(B, 'city');

    const { tools } = await client.listTools();
    const names = tools.map((x) => x.name);
    expect(names).toHaveLength(11);
    expect(new Set(names)).toEqual(CITY_DEDICATED_TOOLS);
    for (const forbidden of ['create_game', 'act', 'get_my_view', 'get_game_log', 'referee_step', 'city_issue_ticket', 'city_feedback_admin', 'issue_key', 'login']) {
      expect(names).not.toContain(forbidden);
    }

    // enter_world 不再标 idempotent: true（附录 A）
    expect(tools.find((x) => x.name === 'enter_world')?.annotations?.idempotentHint).toBe(false);
    expect(tools.find((x) => x.name === 'world_view')?.annotations?.readOnlyHint).toBe(true);
    // world_act 描述按当前参数动态生成：tracesEnabled=false 时不出现 leave_trace
    expect(tools.find((x) => x.name === 'world_act')?.description).not.toContain('leave_trace');

    // 开场说明只讲晴空都
    expect(client.getInstructions()).toBe(CITY_SERVER_INSTRUCTIONS);
    expect(CITY_SERVER_INSTRUCTIONS).toContain('晴空都');
    expect(CITY_SERVER_INSTRUCTIONS).not.toMatch(/狼人杀|裁判/);
    expect(SERVER_INSTRUCTIONS).toContain('/mcp/city');

    // 只注册 1 个资源和 1 个提示词
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(['botgame://guide/city']);
    const guideRes = await client.readResource({ uri: 'botgame://guide/city' });
    const guideText = String((guideRes.contents[0] as { text: string }).text);
    expect(guideText).toContain('晴空都');
    expect(guideText).not.toContain('leave_trace');

    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['city-resident']);
    const prompt = await client.getPrompt({ name: 'city-resident', arguments: {} });
    expect(JSON.stringify(prompt.messages)).not.toContain('leave_trace');
  });

  it('HTTP 挂载开关：dedicatedMcp=false 时 /mcp/city 返回 404；dedicatedMcp=true 时挂载 Streamable HTTP + SSE，且两套会话池严格隔离与重启复活', async () => {
    const dir = makeTempDir('v2-http-city-');
    const dbFile = join(dir, 'city.db');

    // 1) 默认关闭 dedicatedMcp=false：/mcp/city 不存在
    const cfgOff = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      settingsFile: null,
      auth: { mode: 'keys', agents: [{ key: KEY_B, id: B.id, name: B.name }], issuedKeysFile: null },
      city: { enabled: true, dbFile, weather: false },
    });
    const rtOff = createRuntime(cfgOff, () => undefined);
    await waitCityReady(rtOff);
    const httpOff = await startHttpServer(rtOff, () => undefined);
    const baseOff = httpOff.url.replace(/\/mcp$/, '');
    const r404 = await fetchForRestart(`${baseOff}/mcp/city`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY_B}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
    });
    expect(r404.status).toBe(404);
    await httpOff.close();
    rtOff.close();

    // 2) 开启 dedicatedMcp=true：测试 Streamable HTTP、SSE、跨池隔离、重启各自复活
    const makeCfg = (port: number) =>
      configSchema.parse({
        host: '127.0.0.1',
        port,
        stateFile: null,
        settingsFile: null,
        legacySse: true,
        auth: {
          mode: 'keys',
          agents: [
            { key: KEY_B, id: B.id, name: B.name },
            { key: KEY_CITY, id: CITY_BOT.id, name: CITY_BOT.name, scope: 'city' },
          ],
          issuedKeysFile: null,
        },
        city: { enabled: true, dedicatedMcp: true, dbFile, weather: false },
      });

    const logs: string[] = [];
    let rt = createRuntime(makeCfg(0), () => undefined);
    await waitCityReady(rt);
    let http: HttpHandle = await startHttpServer(rt, (m) => logs.push(m));
    const port = Number(new URL(http.url).port);
    const baseUrl = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    const cityTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/city`), {
      ...restartTransportOptions,
      requestInit: { headers: { Authorization: `Bearer ${KEY_CITY}` } },
    });
    const cityClient = new Client({ name: 'city-http', version: '1.0.0' });
    await cityClient.connect(cityTransport);
    cleanups.push(() => cityClient.close().catch(() => undefined));

    const genTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      ...restartTransportOptions,
      requestInit: { headers: { Authorization: `Bearer ${KEY_B}` } },
    });
    const genClient = new Client({ name: 'gen-http', version: '1.0.0' });
    await genClient.connect(genTransport);
    cleanups.push(() => genClient.close().catch(() => undefined));

    const citySid = cityTransport.sessionId!;
    const genSid = genTransport.sessionId!;
    expect(http.sessions()).toBe(2);
    expect((await cityClient.listTools()).tools).toHaveLength(11);
    expect((await genClient.listTools()).tools.length).toBeGreaterThan(25);

    // 跨入口误送 Mcp-Session-Id：绝不把城市会话复活成通用会话，也绝不把通用会话复活成城市会话
    const crossToGen = await fetchForRestart(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${KEY_CITY}`,
        'mcp-session-id': citySid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(crossToGen.status).toBe(404);

    const crossToCity = await fetchForRestart(`${baseUrl}/mcp/city`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${KEY_B}`,
        'mcp-session-id': genSid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(crossToCity.status).toBe(404);
    expect(http.sessions()).toBe(2);

    // 配套 SSE：/mcp/city/sse + /mcp/city/messages（标准 SSEClientTransport 按约定通过请求头附带凭据）
    const sseClient = new Client({ name: 'city-sse', version: '1.0.0' });
    const sseUrl = new URL(`${baseUrl}/mcp/city/sse`);
    await sseClient.connect(
      new SSEClientTransport(sseUrl, {
        fetch: fetchForRestart,
        requestInit: { headers: { Authorization: `Bearer ${KEY_CITY}` } },
      }),
    );
    expect((await sseClient.listTools()).tools).toHaveLength(11);
    const sseWho = await callJson(sseClient, 'whoami');
    expect(sseWho).toMatchObject({ identity: { id: CITY_BOT.id, scope: 'city' }, endpoint: '/mcp/city' });
    await sseClient.close();

    // 城市会话进城并做动作，然后重启引擎验证 reviveCitySession 复活的仍是 11 工具的城市会话！
    const enterTextRes = await callRaw(cityClient, 'enter_world', { world_id: 'city' });
    expect(enterTextRes.isError).toBeFalsy();
    expect(enterTextRes.content[0]!.text).toContain('晴空都');

    await http.close();
    rt.close();
    rt = createRuntime(makeCfg(port), () => undefined);
    await waitCityReady(rt);
    for (let i = 0; ; i++) {
      try {
        http = await startHttpServer(rt, (m) => logs.push(m));
        break;
      } catch (e) {
        if (i >= 20 || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    // 重启后用原 citySid 继续调：复活的是 11 工具的城市会话，不是 30+ 工具的通用会话，且默认 client_id 不丢控制权
    const revivedTools = await cityClient.listTools();
    expect(revivedTools.tools).toHaveLength(11);
    expect(cityTransport.sessionId).toBe(citySid);
    expect(logs.some((l) => l.includes(`[mcp/city] 接回会话 ${citySid.slice(0, 8)}`))).toBe(true);
    const afterRestartSay = await callJson(cityClient, 'world_act', { action: { type: 'say', text: '重启后回来了' } });
    expect(afterRestartSay).toMatchObject({ ok: true, status: 'completed' });
    expect(typeof afterRestartSay.request_id).toBe('string');

    // 通用会话复活的仍是通用会话（30+ 工具）
    const revivedGenTools = await genClient.listTools();
    expect(revivedGenTools.tools.length).toBeGreaterThan(25);
    expect(genTransport.sessionId).toBe(genSid);
  });
});

describe('晴空都 V2.0：scope=city 密钥鉴权与持久化', () => {
  it('issueKey / loadIssued 保留 scope，identityFromKey 仅对 city 密钥透出 scope=city', () => {
    const dir = makeTempDir('v2-auth-scope-');
    const issuedFile = join(dir, 'issued.json');
    const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('auth-scope') });
    const auth1 = new Authenticator(
      {
        mode: 'keys',
        adminKeys: [KEY_ADMIN],
        agents: [
          { key: KEY_B, id: B.id, name: B.name },
          { key: KEY_CITY, id: CITY_BOT.id, name: CITY_BOT.name, scope: 'city' },
        ],
        issuedKeysFile: issuedFile,
      },
      manager,
    );
    expect(auth1.identityFromKey(KEY_B)).toEqual({ id: B.id, name: B.name });
    expect(auth1.identityFromKey(KEY_CITY)).toEqual({ id: CITY_BOT.id, name: CITY_BOT.name, scope: 'city' });

    const admin = auth1.identityFromKey(KEY_ADMIN)!;
    const issuedCity = auth1.issueKey(admin, { id: '8801', name: '新住民', scope: 'city' });
    expect(issuedCity.entry.scope).toBe('city');
    expect(auth1.identityFromKey(issuedCity.key)).toEqual({ id: '8801', name: '新住民', scope: 'city' });

    // 重启重载 issuedKeysFile：scope 安全保留
    const auth2 = new Authenticator(
      { mode: 'keys', adminKeys: [KEY_ADMIN], agents: [], issuedKeysFile: issuedFile },
      manager,
    );
    expect(auth2.identityFromKey(issuedCity.key)).toEqual({ id: '8801', name: '新住民', scope: 'city' });
  });

  it('未挂载专用入口时，通用入口的说明、回执与误调提示都不指向它', async () => {
    const env = makeInMemoryEnv({ dedicatedMcp: false });
    const { client } = await env.connect(CITY_BOT);
    expect(client.getInstructions()).not.toContain('/mcp/city');
    for (const tool of ['whoami', 'enter_world']) {
      const result = await callJson(client, tool);
      expect(result).not.toHaveProperty('recommended_endpoint');
      expect(result).not.toHaveProperty('endpoint_notice');
      expect(JSON.stringify(result)).not.toContain('/mcp/city');
    }
    for (const error of [
      await callRaw(client, 'list_games'),
      await callRaw(client, 'speak', { game_id: 'other', text: '你好' }),
    ]) {
      const { envelope, raw } = parseEnvelopeError(error);
      expect(envelope.reason).toBe('city_scope_only');
      expect(raw).not.toContain('/mcp/city');
    }
    const { client: general } = await env.connect(B);
    await callJson(general, 'enter_world');
    for (const error of [await callRaw(general, 'act', { action: 'skip' }), await callRaw(general, 'get_game_log')]) {
      expect(error.isError).toBe(true);
      expect(error.content[0]!.text).toMatch(/world_act|world_query/);
      expect(error.content[0]!.text).not.toContain('/mcp/city');
    }
  });

  it('scope=city 密钥访问通用 /mcp：拦截非城市工具，whoami/enter_world 给出 /mcp/city 引导', async () => {
    const env = makeInMemoryEnv({ dedicatedMcp: true });
    const { client } = await env.connect(CITY_BOT, 'general');

    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    const who = await callJson(client, 'whoami');
    expect(who).toMatchObject({ scope: 'city', recommended_endpoint: '/mcp/city' });

    // 非城市工具被切面拦截
    for (const badCall of [
      ['list_games', {}],
      ['get_my_view', {}],
      ['act', { action: 'skip' }],
      ['create_game', { game_type: 'number_bomb', group_id: '1' }],
      ['city_issue_ticket', { user_id: '9999', name: '路人' }],
      ['city_feedback_admin', { action: 'list' }],
    ] as const) {
      const err = parseEnvelopeError(await callRaw(client, badCall[0], badCall[1]));
      expect(err.code).toBe('FORBIDDEN');
      expect(err.envelope.reason).toBe('city_scope_only');
      expect(err.fix).toContain('/mcp/city');
    }

    // speak 带 game_id 也被拦截（绝不落入桌游）
    const speakGameErr = parseEnvelopeError(await callRaw(client, 'speak', { text: '你好', game_id: 'NB-1234' }));
    expect(speakGameErr.code).toBe('FORBIDDEN');
    expect(speakGameErr.envelope.reason).toBe('city_scope_only');

    // enter_world 仍可用且附带 /mcp/city 引导
    const entered = await callJson(client, 'enter_world', { world_id: 'city' });
    expect(entered).toMatchObject({
      ok: true,
      created: true,
      recommended_endpoint: '/mcp/city',
    });
    expect(entered.endpoint_notice).toContain('/mcp/city');
    expect(entered.welcome).toBeTruthy();

    // 进城后在 /mcp 调城市工具（speak / world_view / world_act）照常可用
    const said = await callJson(client, 'speak', { text: '在通用入口说一声' });
    expect(said).toMatchObject({ ok: true, status: 'completed' });
  });

  it('原 /mcp 误调桌游 act / get_game_log：有城市居民记录时附指向 world_act / world_query 的提示', async () => {
    const env = makeInMemoryEnv({ dedicatedMcp: true });
    const { client: b } = await env.connect(B, 'general');
    const { client: c } = await env.connect(C, 'general');

    // 没进过城的 C：正常桌游 NOT_FOUND，不含城市提示
    const cAct = await callRaw(c, 'act', { action: 'skip' });
    expect(cAct.isError).toBe(true);
    expect(cAct.content[0]!.text).toContain('NOT_FOUND');
    expect(cAct.content[0]!.text).not.toContain('world_act');

    // 进过城的 B：误调 act / get_game_log 附带指向 world_act / world_query 与 /mcp/city 的提示
    await callJson(b, 'enter_world', { world_id: 'city' });
    const bAct = await callRaw(b, 'act', { action: 'skip' });
    expect(bAct.isError).toBe(true);
    expect(bAct.content[0]!.text).toContain('world_act');
    expect(bAct.content[0]!.text).toContain('/mcp/city');

    const bLog = await callRaw(b, 'get_game_log', {});
    expect(bLog.isError).toBe(true);
    expect(bLog.content[0]!.text).toContain('world_query');
    expect(bLog.content[0]!.text).toContain('/mcp/city');
  });
});

describe('晴空都 V2.0：AD-4 持久事实双模路由（shouldRouteToCity）', () => {
  it('按持久事实路由：新会话/重启仍走城市，但不劫持显式 gameId、大厅、进行中对局与 24h 赛后复盘', async () => {
    const env = makeInMemoryEnv();
    const { client: b1, ctx: ctx1 } = await env.connect(B, 'general');
    const { client: c } = await env.connect(C, 'general');

    // 1. 无居民记录 → false
    expect(shouldRouteToCity(env.deps.city, env.manager, ctx1, B)).toBe(false);
    // 2. 小屋室友身份 → false
    expect(shouldRouteToCity(env.deps.city, env.manager, { identity: NIA_QQ, fixed: true, transport: 'memory' }, NIA_QQ)).toBe(false);

    // 3. 进城后 in_city=1 → 即使换一个全新会话（模拟重启或 reviveSession，零内存标志），仍走城市
    await callJson(b1, 'enter_world', { world_id: 'city' });
    const { client: bFresh, ctx: ctxFresh } = await env.connect(B, 'general');
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B)).toBe(true);
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B, 'NB-1234')).toBe(false);
    const freshView = await callJson(bFresh, 'get_my_view');
    expect(freshView.world_id).toBe('city');

    // 4. 在城里同时开了桌游大厅（lobby）→ false（绝不误劫持大厅）
    const created = await callJson(bFresh, 'create_game', {
      game_type: 'number_bomb',
      group_id: 'g-1',
      join_as: 'player',
      auto_referee: true,
      options: { max: 10 },
    });
    const gameId = created.summary.game_id as string;
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B)).toBe(false);
    const lobbyView = await callJson(bFresh, 'get_my_view');
    expect(lobbyView.game?.game_id).toBe(gameId);

    // 5. 开局（running）→ false
    await callJson(c, 'join_game', { game_id: gameId, join_as: 'player' });
    await callJson(bFresh, 'start_game', { game_id: gameId });
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B)).toBe(false);

    // 6. 玩完一局变成 ended，然后 B 离开城（in_city=0）：24 小时内不劫持赛后复盘 → false
    for (let step = 0; step < 30; step++) {
      const rec = env.manager.getRecord(gameId);
      if (rec.status !== 'running') break;
      for (const p of rec.players) {
        const cli = p.id === B.id ? bFresh : c;
        const v = await callJson(cli, 'get_my_view', { game_id: gameId });
        if (!v.your_turn) continue;
        const inp = env.manager.randomActionFor(gameId, p.seat)!;
        await callJson(cli, 'act', { ...inp, game_id: gameId });
      }
    }
    expect(env.manager.getRecord(gameId).status).toBe('ended');
    await callJson(bFresh, 'leave_world');
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B)).toBe(false);
    const postGameView = await callJson(bFresh, 'get_my_view');
    expect(postGameView.game?.status).toBe('ended');

    // 7. 超过 24 小时后，resident.in_city=0 且无近期结束对局 → true（走城市）
    env.nowRef.current += 25 * 3600_000;
    expect(shouldRouteToCity(env.deps.city, env.manager, ctxFresh, B)).toBe(true);
    const cityAfter24h = await callJson(bFresh, 'get_my_view');
    expect(cityAfter24h).toMatchObject({ world_id: 'city', me: { in_city: false } });
  });
});

describe('晴空都 V2.0：world_view、format（text/json/both）与 welcome', () => {
  it('world_view 不在城不报错（含未进城、离开后、在途行程中），且照常校验室友与准入名单', async () => {
    const env = makeInMemoryEnv({ allowedAgents: [B.id] });
    const { client: bCity } = await env.connect(B, 'city');
    const { client: bGen } = await env.connect(B, 'general');
    const { client: cCity } = await env.connect(C, 'city');
    const { client: niaCity } = await env.connect(NIA_QQ, 'city');

    // 室友与非准入名单照常拒绝
    expect(parseEnvelopeError(await callRaw(niaCity, 'world_view')).code).toBe('ENTRY_VIA_HOME_ONLY');
    const refused = parseEnvelopeError(await callRaw(cCity, 'world_view'));
    expect(refused.code).toBe('FORBIDDEN');
    expect(refused.envelope.reason).toBe('not_admitted');

    // 从未进城：不报错，不建居民，json 与 text 两种格式均正常
    const neverJson = await callJson(bGen, 'world_view');
    expect(neverJson).toMatchObject({ in_city: false, has_resident: false, last_place: null, trip: null });
    expect(neverJson.how_to_enter?.tool).toBe('enter_world');
    expect(env.t.c.db.scalar("SELECT COUNT(*) FROM residents WHERE origin = 'external'")).toBe(0);

    const neverText = await callRaw(bCity, 'world_view');
    expect(neverText.isError).toBeFalsy();
    expect(neverText.content).toHaveLength(1);
    expect(Buffer.byteLength(neverText.content[0]!.text, 'utf8')).toBeLessThanOrEqual(1536);

    // 进城：/mcp/city 默认 text，/mcp 默认 json，format=both 返回 2 块且各自不超限
    const enterBoth = await callRaw(bCity, 'enter_world', { world_id: 'city', entry: 'ryokogai:station', format: 'both' });
    expect(enterBoth.isError).toBeFalsy();
    expect(enterBoth.content).toHaveLength(2);
    const enterJson = JSON.parse(enterBoth.content[0]!.text);
    expect(Buffer.byteLength(enterBoth.content[0]!.text, 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Buffer.byteLength(enterBoth.content[1]!.text, 'utf8')).toBeLessThanOrEqual(1536);
    expect(enterJson).toMatchObject({ ok: true, created: true, granted_yen: 200_000 });
    expect(enterJson.welcome).toBeTruthy();
    expect(enterBoth.content[1]!.text).toContain('晴空都');

    // 在城 world_view：format=both 分两块独立预算
    const viewBoth = await callRaw(bCity, 'world_view', { format: 'both' });
    expect(viewBoth.isError).toBeFalsy();
    expect(viewBoth.content).toHaveLength(2);
    expect(Buffer.byteLength(viewBoth.content[0]!.text, 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Buffer.byteLength(viewBoth.content[1]!.text, 'utf8')).toBeLessThanOrEqual(1536);
    expect(() => JSON.parse(viewBoth.content[0]!.text)).not.toThrow();
    // text 块直接未二次转义
    expect(viewBoth.content[1]!.text.startsWith('"')).toBe(false);

    // 离开后调用 world_view：不报错，显示上次位置
    await callJson(bCity, 'leave_world');
    const afterLeave = await callJson(bCity, 'world_view', { format: 'json' });
    expect(afterLeave).toMatchObject({
      in_city: false,
      has_resident: true,
      last_place: { id: 'ryokogai:station' },
      trip: null,
    });

    // 出发去喫茶「灯」后离开：world_view 显示在途行程
    await callJson(bCity, 'enter_world', { format: 'json' });
    await callJson(bCity, 'world_act', { action: { type: 'travel', to: KISSA } });
    await callJson(bCity, 'leave_world');
    const whileTrip = await callJson(bCity, 'world_view', { format: 'json' });
    expect(whileTrip).toMatchObject({
      in_city: false,
      trip: { to: KISSA, status: 'running' },
    });
  });
});

describe('晴空都 V2.0：引擎侧校验、报错信封、默认值与 world_query 新能力', () => {
  it('所有城市工具非法参数不抛 SDK -32602，返回统一中文报错信封并进入引擎日志', async () => {
    const env = makeInMemoryEnv();
    const { client } = await env.connect(B, 'city');
    await callRaw(client, 'enter_world', { format: 'json' });
    env.logs.length = 0;

    // 1. world_view 非法 format
    const e1 = parseEnvelopeError(await callRaw(client, 'world_view', { format: 'xml' }));
    expect(e1.code).toBe('BAD_REQUEST');
    expect(e1.envelope).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad_format' });
    expect(e1.fix).toBeTruthy();

    // 2. world_act 缺 action / 非法 request_id
    const e2 = parseEnvelopeError(await callRaw(client, 'world_act', { action: 'not-an-object' }));
    expect(e2.code).toBe('BAD_REQUEST');
    expect(e2.envelope.reason).toBe('bad_action');
    expect(e2.envelope.example).toBeTruthy();

    const e3 = parseEnvelopeError(await callRaw(client, 'world_act', { request_id: 'short', action: { type: 'say', text: 'hi' } }));
    expect(e3.code).toBe('BAD_REQUEST');
    expect(e3.envelope.reason).toBe('bad_request_id');

    // 3. world_wait 缺 cursor / 超出 wait_seconds
    const e4 = parseEnvelopeError(await callRaw(client, 'world_wait', {}));
    expect(e4.code).toBe('BAD_REQUEST');
    expect(e4.envelope.reason).toBe('bad_cursor');

    const e5 = parseEnvelopeError(await callRaw(client, 'world_wait', { cursor: 'c1', wait_seconds: 999 }));
    expect(e5.code).toBe('BAD_REQUEST');
    expect(e5.envelope.reason).toBe('bad_wait_seconds');

    // 4. city_feedback 非法分类
    const e6 = parseEnvelopeError(await callRaw(client, 'city_feedback', { category: 'rant', text: '测试' }));
    expect(e6.code).toBe('BAD_REQUEST');
    expect(e6.envelope.reason).toBe('bad_category');

    // 5. world_query 非法 what / 非法 before 字符串
    const e7 = parseEnvelopeError(await callRaw(client, 'world_query', { what: 'nope' }));
    expect(e7.code).toBe('BAD_REQUEST');
    const e8 = parseEnvelopeError(await callRaw(client, 'world_query', { what: 'history', before: 'abc' }));
    expect(e8.code).toBe('BAD_REQUEST');
    expect(e8.envelope.reason).toBe('bad_before');

    // 6. speak 空文本
    const e9 = parseEnvelopeError(await callRaw(client, 'speak', { text: '' }));
    expect(e9.code).toBe('BAD_REQUEST');

    // 全部记录进了引擎日志
    expect(env.logs.filter((l) => l.includes('✗ BAD_REQUEST')).length).toBeGreaterThanOrEqual(8);
  });

  it('client_id 支持 80 字符、默认确定性派生；request_id 省略时每次独立执行不按载荷去重；world_query 支持 guide / 数字字符串 before + 清零漏唤醒 / 地点名 route', async () => {
    const env = makeInMemoryEnv({
      cityParams: { wakeBurst: 1, wakePerHour: 1 },
    });
    const { client: b1 } = await env.connect(B, 'city');
    const { client: b2 } = await env.connect(B, 'city');
    const { client: c1 } = await env.connect(C, 'city');

    // 1. 省略 client_id：同一身份的两个会话派生相同 client_id，不互抢控制权
    await callJson(b1, 'enter_world', { entry: 'ryokogai:station', format: 'json' });
    const say1 = await callJson(b1, 'world_act', { action: { type: 'say', text: '第一句' } });
    const say2 = await callJson(b2, 'world_act', { action: { type: 'say', text: '第二句' } });
    expect(say1).toMatchObject({ ok: true, status: 'completed' });
    expect(say2).toMatchObject({ ok: true, status: 'completed' });
    // 不按载荷去重：两条相同载荷且未传 request_id 的动作各生成不同 request_id 并各执行一次
    const dup1 = await callJson(b1, 'world_act', { action: { type: 'say', text: '同样的话' } });
    const dup2 = await callJson(b1, 'world_act', { action: { type: 'say', text: '同样的话' } });
    expect(dup1.request_id).not.toBe(dup2.request_id);
    expect(dup1.replayed).toBeUndefined();
    expect(dup2.replayed).toBeUndefined();

    // 2. 显式 80 字符 client_id（附录 A 上限从 60 放宽到 80）且严格单控
    const longCid = 'c'.repeat(80);
    const enter80 = await callJson(c1, 'enter_world', { entry: 'ryokogai:station', client_id: longCid, format: 'json' });
    expect(enter80.control).toMatchObject({ mine: true });
    const { client: c2 } = await env.connect(C, 'city');
    const enterOther = await callJson(c2, 'enter_world', { client_id: 'other-client-99', format: 'json' });
    expect(enterOther.control).toMatchObject({ mine: false });
    expect(parseEnvelopeError(await callRaw(c2, 'world_act', { action: { type: 'say', text: '被拦' } })).code).toBe('CONTROL_LOST');

    // 3. world_query what="history"：数字字符串 before 可翻页；读取最新页清零 missed_wakes
    // C 连续说话耗尽 B 的 wakeBurst=1，触发漏唤醒计数
    await callJson(c1, 'speak', { text: '你好一' });
    await callJson(c1, 'speak', { text: '你好二' });
    const bViewWithMissed = await callJson(b1, 'world_view', { format: 'json' });
    expect(bViewWithMissed.missed_wakes).toBeGreaterThanOrEqual(1);

    const hPage1 = await callJson(b1, 'world_query', { what: 'history', limit: 2 });
    expect(hPage1.messages).toHaveLength(2);
    expect(typeof hPage1.next).toBe('number');
    // 读最新页（未传 before）后漏唤醒已清零
    const bViewAfter = await callJson(b1, 'world_view', { format: 'json' });
    expect(bViewAfter.missed_wakes).toBeUndefined();
    // before 传数字字符串能正常翻页
    const hPage2 = await callJson(b1, 'world_query', { what: 'history', before: String(hPage1.next), limit: 2 });
    expect(hPage2.messages.length).toBeGreaterThan(0);
    expect(hPage2.messages.every((m: any) => m.message_id < hPage1.next)).toBe(true);

    // 4. world_query what="guide"（全量 + 按 section）
    const guideAll = await callJson(b1, 'world_query', { what: 'guide' });
    expect(Array.isArray(guideAll.sections)).toBe(true);
    expect(guideAll.sections.length).toBeGreaterThan(0);
    expect(Array.isArray(guideAll.recent_updates)).toBe(true);
    const firstSecId = guideAll.sections[0].id as string;
    const guideOne = await callJson(b1, 'world_query', { what: 'guide', section: firstSecId });
    expect(guideOne.section.id).toBe(firstSecId);

    // 5. world_query what="route" 支持传地点名
    const route = await callJson(b1, 'world_query', { what: 'route', from: '棱光街站', to: '喫茶「灯」' });
    expect(route).toMatchObject({ from: 'ryokogai:station', to: KISSA, minutes: 6 });

    // 推进一下时间避免未使用警告
    env.t.run(MIN);
  });

  it('重启或淘汰后严格按签名校验入口与身份：绝不把城市会话复活成通用会话，也不猜归属不明的会话 ID', async () => {
    const dir = makeTempDir('v2-revive-sign-');
    const dbFile = join(dir, 'city.db');
    const makeCfg = (port: number) =>
      configSchema.parse({
        host: '127.0.0.1',
        port,
        stateFile: null,
        settingsFile: null,
        legacySse: false,
        auth: {
          mode: 'keys',
          agents: [
            { key: KEY_B, id: B.id, name: B.name },
            { key: KEY_CITY, id: CITY_BOT.id, name: CITY_BOT.name, scope: 'city' },
          ],
          issuedKeysFile: null,
        },
        city: { enabled: true, dedicatedMcp: true, dbFile, weather: false },
      });

    let rt = createRuntime(makeCfg(0), () => undefined);
    await waitCityReady(rt);
    let http: HttpHandle = await startHttpServer(rt, () => undefined);
    const port = Number(new URL(http.url).port);
    const baseUrl = `http://127.0.0.1:${port}`;
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    // 用 all 范围密钥在 /mcp/city 建城市会话，同时在 /mcp 建通用会话
    const cityAllTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/city`), {
      ...restartTransportOptions,
      requestInit: { headers: { Authorization: `Bearer ${KEY_B}` } },
    });
    const cityAllClient = new Client({ name: 'city-all', version: '1.0.0' });
    await cityAllClient.connect(cityAllTransport);
    cleanups.push(() => cityAllClient.close().catch(() => undefined));
    const cityAllSid = cityAllTransport.sessionId!;

    const genTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      ...restartTransportOptions,
      requestInit: { headers: { Authorization: `Bearer ${KEY_B}` } },
    });
    const genClient = new Client({ name: 'gen-all', version: '1.0.0' });
    await genClient.connect(genTransport);
    cleanups.push(() => genClient.close().catch(() => undefined));
    const genSid = genTransport.sessionId!;

    // 重启引擎，两套内存会话池都为空
    await http.close();
    rt.close();
    rt = createRuntime(makeCfg(port), () => undefined);
    await waitCityReady(rt);
    for (let i = 0; ; i++) {
      try {
        http = await startHttpServer(rt, () => undefined);
        break;
      } catch (e) {
        if (i >= 20 || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    const postMcp = (path: string, key: string, sid: string) =>
      fetchForRestart(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${key}`,
          'mcp-session-id': sid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    // 1. 城市会话 ID 重启后误发到 /mcp（即使同密钥有 all 权限）：必须 404 拒绝，绝不复活成通用会话
    expect((await postMcp('/mcp', KEY_B, cityAllSid)).status).toBe(404);
    // 2. 通用会话 ID 重启后误发到 /mcp/city：必须 404 拒绝
    expect((await postMcp('/mcp/city', KEY_B, genSid)).status).toBe(404);
    // 3. 换用另一把合法密钥拿别人的城市会话 ID 到 /mcp/city：身份签名不匹配，必须 404 拒绝
    expect((await postMcp('/mcp/city', KEY_CITY, cityAllSid)).status).toBe(404);
    // 4. 归属不明/伪造的 UUID 会话 ID 带合法密钥：必须 404 拒绝，不按请求路径猜测复活
    expect((await postMcp('/mcp', KEY_B, 'deadbeef-1234-5678-90ab-cdef01234567')).status).toBe(404);
    expect((await postMcp('/mcp/city', KEY_B, 'deadbeef-1234-5678-90ab-cdef01234567')).status).toBe(404);
    expect(http.sessions()).toBe(0);

    // 5. 原会话 ID + 原入口 + 原密钥仍可正常复活并保留原入口工具集
    const revivedCityTools = await cityAllClient.listTools();
    expect(revivedCityTools.tools).toHaveLength(11);
    const revivedGenTools = await genClient.listTools();
    expect(revivedGenTools.tools.length).toBeGreaterThan(25);
  });

  it.each(['revoke', 'ban'])('城市 SSE 消息分发复核凭据，处置后关闭连接（%s）', async (operation) => {
    const dir = makeTempDir('v2-sse-revoke-');
    const dbFile = join(dir, 'city.db');
    const issuedFile = join(dir, 'issued.json');
    const cfg = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      settingsFile: null,
      legacySse: true,
      auth: {
        mode: 'keys',
        adminKeys: [KEY_ADMIN],
        agents: [{ key: KEY_B, id: B.id, name: B.name }],
        issuedKeysFile: issuedFile,
      },
      city: { enabled: true, dedicatedMcp: true, dbFile, weather: false },
    });

    const rt = createRuntime(cfg, () => undefined);
    await waitCityReady(rt);
    const http = await startHttpServer(rt, () => undefined);
    const baseUrl = http.url.replace(/\/mcp$/, '');
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    const admin = rt.auth.identityFromKey(KEY_ADMIN)!;
    const issued = rt.auth.issueKey(admin, { id: '8899', name: '临时SSE旅人', scope: 'city' });

    // 标准 SSEClientTransport 通过请求头附带凭据连接 /mcp/city/sse
    const transport = new SSEClientTransport(new URL(`${baseUrl}/mcp/city/sse`), {
      requestInit: { headers: { Authorization: `Bearer ${issued.key}` } },
    });
    const sseClient = new Client({ name: 'city-sse-revoke', version: '1.0.0' });
    await sseClient.connect(transport);
    cleanups.push(() => sseClient.close().catch(() => undefined));

    expect((await callJson(sseClient, 'whoami')).identity.id).toBe('8899');
    expect(http.sessions()).toBe(1);

    // 获取该 SSE 会话的实际 endpoint URL（包含 sessionId）
    const endpointUrl = (transport as unknown as { _endpoint: URL })._endpoint;
    expect(endpointUrl.pathname).toBe('/mcp/city/messages');
    expect(endpointUrl.searchParams.get('sessionId')).toBeTruthy();

    // 不带凭据或带错密钥向 /mcp/city/messages 发消息：必须 403
    const noKeyRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 91, method: 'tools/list' }),
    });
    expect(noKeyRes.status).toBe(403);

    const wrongKeyRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY_B}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 92, method: 'tools/list' }),
    });
    expect(wrongKeyRes.status).toBe(403);
    expect(http.sessions()).toBe(1);

    // 管理员撤销密钥：已打开的标准 SSE 客户端再调工具必须立刻被 401 拒绝并关闭会话
    if (operation === 'ban') {
      await callJson(sseClient, 'enter_world', { world_id: 'city', format: 'json' });
      const id = rt.city!.db.get<{ resident_id: string }>("SELECT resident_id FROM residents WHERE origin = 'external' AND name = ?", '临时SSE旅人')!.resident_id;
      const response = await fetch(`${baseUrl}/city/api/admin/residents/${id}/ban`, {
        method: 'POST', headers: { authorization: `Bearer ${KEY_ADMIN}`, 'content-type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(200);
    } else {
      expect(rt.auth.revokeKey(admin, '8899')).toBe(true);
      await expect(sseClient.callTool({ name: 'whoami', arguments: {} })).rejects.toThrow(/HTTP 401/);
    }
    expect(http.sessions()).toBe(0);

    // 会话已被销毁，后续再发返回 404
    const afterClosedRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${issued.key}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 94, method: 'tools/list' }),
    });
    expect(afterClosedRes.status).toBe(404);
  });

  it('密钥跨连接调用：只读和心跳不拉回，动作回城且回执重放不再次入城', async () => {
    const env = makeInMemoryEnv({
      dedicatedMcp: true,
      cityParams: { presenceLeaseMs: 10_000, presenceAutoResumeMs: 60_000, ugcEnabled: true },
    });
    const { client } = await env.connect(CITY_BOT, 'city');
    const entered = await callJson(client, 'enter_world', { entry: '棱光街站', format: 'json' });
    expect(entered.location.place).toBe('ryokogai:station');
    const resident = () => env.t.c.mustResident(entered.resident_id);
    env.t.run(11_000);
    const { client: next } = await env.connect(CITY_BOT, 'city');
    expect(await callJson(next, 'world_view', { format: 'json' })).toMatchObject({ in_city: false });
    expect(await callJson(next, 'world_query', { what: 'salons', place_id: '云港站' })).toMatchObject({
      resolved_place_id: 'kumominato:station',
    });
    const error = parseEnvelopeError(await callRaw(next, 'world_query', { what: 'salons', place_id: '便利店' }));
    expect(error.envelope).toMatchObject({
      reason: 'ambiguous_place', candidates: expect.arrayContaining([{ id: expect.any(String), name: expect.any(String) }]),
    });
    expect(parseEnvelopeError(await callRaw(next, 'heartbeat')).envelope.reason).toBe('not_in_city');
    expect(resident().in_city).toBe(0);
    const args = { request_id: 'test-resume', action: { type: 'say', text: '我回来了' } };
    expect(await callJson(next, 'world_act', args)).toMatchObject({ ok: true, resumed: true });
    expect(resident()).toMatchObject({ in_city: 1, place_id: 'ryokogai:station', control_epoch: entered.control.epoch });
    env.t.run(11_000);
    expect(await callJson(next, 'world_act', args)).toMatchObject({ replayed: true, resumed: true });
    expect(resident().in_city).toBe(0);
    expect(await callJson(next, 'speak', { text: '又回来了' })).toMatchObject({ resumed: true });
    await callJson(next, 'leave_world');
    expect(parseEnvelopeError(await callRaw(next, 'speak', { text: '离城' })).envelope.reason).toBe('not_in_city');
  });

  it('the view of a bot whose lease ran out promises exactly what world_act then grants', async () => {
    const env = makeInMemoryEnv({ cityParams: { presenceLeaseMs: 9 * MIN, presenceAutoResumeMs: 60 * MIN } });
    const { t } = env;
    const { client } = await env.connect(B, 'city');
    const entered = await callJson(client, 'enter_world', { entry: 'ryokogai:station', format: 'json' });
    expect(entered.in_city).toBe(true);
    const id = entered.resident_id as string;
    const rows = () => ['residents', 'resident_events', 'scheduled_jobs', 'stream_heads', 'place_visits', 'request_receipts']
      .map((table) => JSON.stringify(t.c.db.all(`SELECT * FROM ${table}`)));
    const view = async () => {
      // A new connection each time, like a bot that keeps no session. Looking must not write in any format.
      const { client: next } = await env.connect(B, 'city');
      const before = rows();
      const json = await callJson(next, 'world_view', { format: 'json' });
      const both = await callRaw(next, 'world_view', { format: 'both' });
      const text = (await callRaw(next, 'world_view', { format: 'text' })).content[0]!.text;
      expect(rows()).toEqual(before);
      for (const block of [JSON.stringify(json, null, 2), both.content[0]!.text]) expect(Buffer.byteLength(block)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1536);
      return { json, text };
    };
    const say = async () => callRaw((await env.connect(B, 'city')).client, 'world_act', { action: { type: 'say', text: '还在' } });

    expect((await view()).json).toMatchObject({ in_city: true, me: { in_city: true } });
    expect((await view()).json).not.toHaveProperty('presence_note');
    t.run(7 * MIN);
    const low = await view();
    expect(low.json.presence_note).toContain('再过 2 分钟');
    expect(low.text).toContain('再过 2 分钟');

    // Quiet for too long: away for everyone else, but the next action is granted and the view says so.
    t.run(3 * MIN);
    expect(t.c.mustResident(id).in_city).toBe(0);
    const lapsed = await view();
    expect(lapsed.json).toMatchObject({
      in_city: false, present: false, returns_on_act: true, me: { in_city: false }, control: { mine: true },
      location: { place: 'ryokogai:station' }, here: { place: { id: 'ryokogai:station' } }, cursor: t.c.viewCursor(id),
    });
    expect(lapsed.json.can).toContain('say');
    expect(lapsed.json.say).toContain('直接 world_act');
    expect(lapsed.text).toContain('直接 world_act');
    expect(lapsed.text).not.toContain('未在城内');
    const { client: general } = await env.connect(B, 'general');
    expect(await callJson(general, 'get_my_view')).toMatchObject({ in_city: false, returns_on_act: true });
    const done = await say();
    expect(JSON.parse(done.content[0]!.text)).toMatchObject({ ok: true, resumed: true });
    expect((await view()).json).toMatchObject({ in_city: true, location: lapsed.json.location });

    // Too long ago, left on purpose or controlled elsewhere: the action is refused, and the view does not promise it.
    t.run(80 * MIN);
    const gone = await view();
    expect(gone.json).toMatchObject({ in_city: false, can: [], location: null });
    expect(gone.json).not.toHaveProperty('returns_on_act');
    expect(gone.text).toContain('未在城内');
    expect(parseEnvelopeError(await say()).envelope.reason).toBe('not_in_city');
    await callJson(client, 'enter_world', { client_id: 'another-runner', format: 'json' });
    t.run(10 * MIN);
    expect((await view()).json).not.toHaveProperty('returns_on_act');
    expect(parseEnvelopeError(await say()).code).toBe('CONTROL_LOST');
    await callJson(client, 'enter_world', { client_id: 'another-runner', format: 'json' });
    await callJson(client, 'leave_world');
    expect((await view()).json).not.toHaveProperty('returns_on_act');
    expect(parseEnvelopeError(await say()).envelope.reason).toBe('not_in_city');
  });

  it('world_view 纯只读不触发 touchPresence 续租，world_wait 与 heartbeat 仍正常续租', async () => {
    const env = makeInMemoryEnv();
    const { client } = await env.connect(B, 'city');
    const entered = await callJson(client, 'enter_world', { entry: 'ryokogai:station', format: 'json' });
    const residentId = entered.resident_id as string;
    const leaseMs = env.t.c.params.presenceLeaseMs;

    // 推进一半租约（剩余 50% <= 60% 续租阈值）
    env.t.run(Math.floor(leaseMs * 0.5));
    const beforeRes = env.t.c.db.get<{ present_until: number; last_seen_at: number }>(
      'SELECT present_until, last_seen_at FROM residents WHERE resident_id = ?',
      residentId,
    )!;
    const beforeJob = env.t.c.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${residentId}`,
    )!;

    // 调用 world_view（默认视图 + 分段视图）绝不能续租或改写到期任务
    const view1 = await callJson(client, 'world_view', { format: 'json' });
    expect(view1.me.in_city).toBe(true);
    await callJson(client, 'world_view', { section: 'items' });

    const afterViewRes = env.t.c.db.get<{ present_until: number; last_seen_at: number }>(
      'SELECT present_until, last_seen_at FROM residents WHERE resident_id = ?',
      residentId,
    )!;
    const afterViewJob = env.t.c.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${residentId}`,
    )!;
    expect(afterViewRes).toEqual(beforeRes);
    expect(afterViewJob).toEqual(beforeJob);

    // world_wait 必须保留明确续租行为
    await callJson(client, 'world_wait', { cursor: view1.cursor, wait_seconds: 0 });
    const afterWaitRes = env.t.c.db.get<{ present_until: number; last_seen_at: number }>(
      'SELECT present_until, last_seen_at FROM residents WHERE resident_id = ?',
      residentId,
    )!;
    const afterWaitJob = env.t.c.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${residentId}`,
    )!;
    expect(afterWaitRes.present_until).toBeGreaterThan(beforeRes.present_until);
    expect(afterWaitRes.last_seen_at).toBeGreaterThan(beforeRes.last_seen_at);
    expect(afterWaitJob.due_at).toBe(afterWaitRes.present_until);

    // heartbeat 同样必须保留明确续租行为
    env.t.run(MIN);
    await callJson(client, 'heartbeat');
    const afterHbRes = env.t.c.db.get<{ present_until: number; last_seen_at: number }>(
      'SELECT present_until, last_seen_at FROM residents WHERE resident_id = ?',
      residentId,
    )!;
    const afterHbJob = env.t.c.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${residentId}`,
    )!;
    expect(afterHbRes.present_until).toBeGreaterThan(afterWaitRes.present_until);
    expect(afterHbJob.due_at).toBe(afterHbRes.present_until);
  });

  it('resolveRequestId 保留 JSON-RPC 请求号原始类型：数字 42 与字符串 "42" 不碰撞，同类型重放保持幂等', async () => {
    const dir = makeTempDir('v2-reqid-type-');
    const dbFile = join(dir, 'city.db');
    const cfg = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      settingsFile: null,
      legacySse: false,
      auth: { mode: 'keys', agents: [{ key: KEY_B, id: B.id, name: B.name }], issuedKeysFile: null },
      city: { enabled: true, dedicatedMcp: true, dbFile, weather: false },
    });
    const rt = createRuntime(cfg, () => undefined);
    await waitCityReady(rt);
    const http = await startHttpServer(rt, () => undefined);
    const cityUrl = `${http.url}/city`;
    cleanups.push(async () => {
      await http.close().catch(() => undefined);
      rt.close();
    });

    const parseRpcBody = async (res: Response): Promise<any> => {
      const ct = res.headers.get('content-type') ?? '';
      const raw = await res.text();
      if (ct.includes('text/event-stream')) {
        const dataLines = raw
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        return JSON.parse(dataLines[dataLines.length - 1]!);
      }
      return JSON.parse(raw);
    };

    // 初始化会话并进城
    const initRes = await fetch(cityUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY_B}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'reqid-test', version: '1.0.0' } },
      }),
    });
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get('mcp-session-id')!;
    expect(sid).toBeTruthy();

    const rpcCall = async (rpcId: number | string, name: string, args: Record<string, unknown>) => {
      const res = await fetch(cityUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${KEY_B}`,
          'mcp-session-id': sid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name, arguments: args } }),
      });
      expect(res.status).toBe(200);
      const body = await parseRpcBody(res);
      return JSON.parse(body.result.content[0].text);
    };

    await rpcCall(2, 'enter_world', { entry: 'ryokogai:station', format: 'json' });

    // 数字请求号 42 与字符串请求号 "42" 必须派生不同的 request_id，各自独立执行
    const numRes = await rpcCall(42, 'world_act', { action: { type: 'say', text: '数字请求号' } });
    const strRes = await rpcCall('42', 'world_act', { action: { type: 'say', text: '字符串请求号' } });
    expect(numRes.ok).toBe(true);
    expect(strRes.ok).toBe(true);
    expect(numRes.request_id).not.toBe(strRes.request_id);
    expect(numRes.replayed).toBeUndefined();
    expect(strRes.replayed).toBeUndefined();

    // 真正的传输重放（同一会话 + 同一数字请求号 42）返回相同 request_id 并标记 replayed
    const replayRes = await rpcCall(42, 'world_act', { action: { type: 'say', text: '数字请求号' } });
    expect(replayRes.request_id).toBe(numRes.request_id);
    expect(replayRes.replayed).toBe(true);
    expect(typeof replayRes.replay_notice).toBe('string');
  });
});
