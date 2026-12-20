/**
 * 晴空都邀请码自助换密钥（GET /city/join + POST /city/api/invite/redeem）、
 * 管理员 CLI / MCP 工具、与新居民 24 小时锁 / 日限额（V2-PLAN §5.2 / §4.5 ①②）专项测试（#915）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { configSchema, loadConfig, resolveAuth } from '../../src/config.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import {
  CROCKFORD_BASE32,
  InviteStore,
  generateInviteCode,
  hashInviteCode,
  invitePolicyFromConfig,
  normalizeInviteCode,
} from '../../src/mcp/invites.js';
import { createCityMcpServer, createMcpServer, type ServerDeps } from '../../src/mcp/server.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  HOUSE_ENTRANCE,
  checkCrossResidentTransfer,
  cityPrincipal,
  createCity,
  enterCity,
  resolveCityParams,
  type CityService,
} from '../../src/city/index.js';
import { addPlain } from '../../src/city/ledger.js';
import { createRuntime } from '../../src/server/runtime.js';
import { startHttpServer, type HttpHandle } from '../../src/server/http.js';
import { FakeClock } from '../helpers.js';
import { HOUR, KISSA, MIN, T0, makeCity, rejects } from './helpers.js';

const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const ENGINE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TMP_ROOT = join(REPO_ROOT, '.tmp', 'invites-test');

const RENAME_R0 = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/city/rename-r0.json'), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const RENAME_R1 = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/city/rename-r1.json'), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const FORBIDDEN_TOKENS = [
  ...new Set([...RENAME_R0.forbidden_legacy_tokens_in_public_and_views, ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views]),
];

const tempDirs: string[] = [];
const servers: Server[] = [];
const httpHandles: HttpHandle[] = [];
const runtimes: { close(): void }[] = [];
const cities: CityService[] = [];
const clients: Client[] = [];

function makeTmpDir(tag: string): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = join(TMP_ROOT, `${tag}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (clients.length) {
    await clients.pop()!.close().catch(() => undefined);
  }
  while (httpHandles.length) {
    await httpHandles.pop()!.close().catch(() => undefined);
  }
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (runtimes.length) {
    runtimes.pop()!.close();
  }
  while (cities.length) {
    cities.pop()!.close();
  }
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function connectMemoryMcp(
  deps: ServerDeps,
  ctx: SessionContext,
  dedicated = false,
): Promise<Client> {
  const srv = dedicated ? createCityMcpServer(deps, ctx) : createMcpServer(deps, ctx);
  const [cT, sT] = InMemoryTransport.createLinkedPair();
  await srv.connect(sT);
  const client = new Client({ name: 'test-client', version: '0.1.0' });
  await client.connect(cT);
  clients.push(client);
  return client;
}

async function callJsonTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string; json?: any }> {
  const res = await client.callTool({ name, arguments: args });
  const first = (res.content as any[])[0];
  const text = first?.type === 'text' ? String(first.text) : '';
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: Boolean(res.isError), text, json };
}

async function startCityHttpHarness(opts: {
  invitesEnabled: boolean;
  invitesOverride?: Record<string, unknown>;
  publicPortal?: { enabled?: boolean; joinHowTo?: string | null };
  cityParams?: Record<string, unknown>;
  ownerPageEnabled?: boolean;
  dedicatedMcp?: boolean;
  publicUrl?: string;
  mcpPublicUrl?: string;
  existingAgents?: { key: string; id: string; name: string; admin?: boolean; keyIssuer?: boolean; scope?: 'all' | 'city' }[];
  clock?: FakeClock;
}) {
  const dir = makeTmpDir('http');
  const issuedKeysFile = join(dir, 'botgame-issued-keys.json');
  const invitesFile = join(dir, 'botgame-invites.json');
  const clock = opts.clock ?? new FakeClock();
  if (!opts.clock) clock.t = T0;
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);

  const cfg = configSchema.parse({
    auth: {
      mode: 'keys',
      adminKeys: ['admin-test-key-0001'],
      issuedKeysFile,
      invitesFile,
      agents: opts.existingAgents ?? [
        { key: 'agent-normal-key-01', id: '10001', name: '普通甲' },
        { key: 'agent-issuer-key-02', id: '10002', name: '发钥乙', keyIssuer: true },
        { key: 'agent-city-key-03', id: '10003', name: '城市丙', scope: 'city' },
      ],
    },
    city: {
      enabled: true,
      publicUrl: opts.publicUrl ?? 'https://qingkong.example.test/city/play/',
      mcpPublicUrl: opts.mcpPublicUrl ?? null,
      dedicatedMcp: opts.dedicatedMcp ?? true,
      invites: {
        enabled: opts.invitesEnabled,
        ...(opts.invitesOverride ?? {}),
      },
      params: opts.cityParams ?? {},
    },
  });

  const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('inv-test') });
  const auth = new Authenticator(resolveAuth(cfg), manager, log);
  const c = createCity({
    dbPath: ':memory:',
    now: clock.now,
    rng: new SeededRng('inv-city'),
    publicUrl: cfg.city.publicUrl,
    house: [
      { actorId: 'nia', name: '妮娅', bio: '喜欢甜食', qqIds: ['3001'] },
      { actorId: 'claire', name: '克蕾雅', qqIds: ['3002'] },
    ],
    fetchWeather: null,
    invites: { enabled: cfg.city.invites.enabled },
    params: cfg.city.params,
    log,
  });
  c.startSync();
  cities.push(c);

  const store = new InviteStore(resolveAuth(cfg).invitesFile, invitePolicyFromConfig(cfg), clock.now, log);
  const app = express();
  const mountOpts: CityHttpOptions = {
    bridgeKey: 'bridge-test-secret-0123456789abcdef',
    adminKeys: cfg.auth.adminKeys,
    revokeIssued: id => auth.revokeResidentKey(id),
    dedicatedMcp: cfg.city.dedicatedMcp,
    mcpPublicUrl: cfg.city.mcpPublicUrl,
    publicPortal: opts.publicPortal,
    ownerPageEnabled: opts.ownerPageEnabled === true,
    invites: {
      enabled: cfg.city.invites.enabled,
      store,
      auth,
      config: cfg.city.invites,
    },
  };
  mountCity(app, c, log, mountOpts);

  const server = await new Promise<Server>((resolveSrv) => {
    const s = app.listen(0, '127.0.0.1', () => resolveSrv(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const deps: ServerDeps = {
    manager,
    auth,
    version: '0.2.0-test',
    log,
    city: {
      city: c,
      auth,
      dedicatedMcp: cfg.city.dedicatedMcp,
      mcpPublicUrl: cfg.city.mcpPublicUrl,
    },
    invites: {
      store,
      enabled: cfg.city.invites.enabled,
    },
  };

  return { base, c, clock, auth, store, cfg, deps, logs, dir, issuedKeysFile, invitesFile };
}

describe('晴空都邀请码配置与开关（#915）', () => {
  it('city.invites 默认关，支持环境变量 BOTGAME_CITY_INVITES 与 auth.invitesFile 默认推导', () => {
    const cfg = configSchema.parse({});
    expect(cfg.city.invites).toMatchObject({
      enabled: false,
      defaultDays: 14,
      maxDays: 60,
      maxPerBatch: 20,
      maxActiveUnused: 50,
      maxDailyRedemptions: 10,
      ipPer10Min: 5,
      ipPerDay: 20,
      ipLockAfterFailures: 10,
      ipLockMs: 3_600_000,
    });
    expect(cfg.city.invites.reservedNames).toContain('主人');
    expect(cfg.city.invites.reservedNames).toContain('管理员');
    expect(cfg.city.invites.reservedNames).toContain('admin');
    expect(cfg.city.invites.reservedNames).toContain('system');
    expect(cfg.city.invites.reservedNames).toContain('晴空都');

    const resolvedDefault = resolveAuth(cfg);
    expect(resolvedDefault.invitesFile).toMatch(/botgame-invites\.json$/);
    const resolvedDisabled = resolveAuth(configSchema.parse({ auth: { issuedKeysFile: null } }));
    expect(resolvedDisabled.invitesFile).toBeNull();

    const enabledCfg = loadConfig(undefined, { BOTGAME_CITY_INVITES: '1' });
    expect(enabledCfg.city.invites.enabled).toBe(true);
    const disabledCfg = loadConfig(undefined, { BOTGAME_CITY_INVITES: '0' });
    expect(disabledCfg.city.invites.enabled).toBe(false);

    expect(() =>
      configSchema.parse({ city: { invites: { defaultDays: 30, maxDays: 14 } } }),
    ).toThrow(/defaultDays/);

    const params = resolveCityParams({});
    expect(params.invitesEnabled).toBe(false);
    expect(params.newResidentLockMs).toBe(24 * HOUR);
    expect(params.newResidentLockMinItemYen).toBe(1_000);
    expect(params.externalTransferOutDailyYen).toBe(20_000);
    expect(params.externalTransferInDailyYen).toBe(30_000);
  });

  it('邀请码关闭时隐藏自助入口，接入页仍说明新居民锁；显式关闭转出锁才可立即转出', async () => {
    const h = await startCityHttpHarness({ invitesEnabled: false });

    expect((await fetch(`${h.base}/city/join`)).status).toBe(404);
    expect((await fetch(`${h.base}/city/join/`)).status).toBe(404);
    const redeemRes = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'QK-23456789ABCD', name: '旅人测试' }),
    });
    expect(redeemRes.status).toBe(404);

    // /city/connect 与 /city/connect.txt 不含 /city/join ，仍说明新居民流转保护
    const connectHtml = await (await fetch(`${h.base}/city/connect`)).text();
    const connectTxt = await (await fetch(`${h.base}/city/connect.txt`)).text();
    expect(connectHtml).not.toContain('/city/join');
    expect(connectTxt).not.toContain('/city/join');
    expect(connectHtml).toContain('新居民流转保护');
    expect(connectTxt).toContain('新居民流转保护');

    // 即便是管理员密钥，开关关闭时也不暴露 3 个邀请码工具
    const adminClient = await connectMemoryMcp(h.deps, {
      identity: { id: 'admin1', name: '管理员1', admin: true },
      fixed: true,
      transport: 'memory',
    });
    const tools = (await adminClient.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain('create_invites');
    expect(tools).not.toContain('list_invites');
    expect(tools).not.toContain('revoke_invites');

    // 新外来居民进城立刻给 ≥ ¥1,000 与 > ¥20,000 物品照常成功
    const t = makeCity({ invites: { enabled: false }, params: { transferLock24hEnabled: false } });
    const a = t.bot('新旅人甲');
    const b = t.bot('新旅人乙');
    addPlain(t.c, a.id, 'coffee_beans', 30, null, 'acquired'); // 30 × ¥900 = ¥27,000 > ¥20,000
    const res = a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }); // ¥8,100 ≥ ¥1,000
    expect(res.status).toBe('completed');
    expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');
    expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');
  });
});

describe('邀请码格式、哈希存储、上限与作废（InviteStore）', () => {
  it('格式为 QK- + 12 位 Crockford Base32，磁盘只存 SHA-256（权限 0600），损坏文件 fail-closed', () => {
    const dir = makeTmpDir('store');
    const file = join(dir, 'botgame-invites.json');
    const clock = new FakeClock();
    clock.t = T0;
    const logs: string[] = [];
    const store = new InviteStore(file, invitePolicyFromConfig(configSchema.parse({})), clock.now, (m) => logs.push(m));

    const created = store.create({ count: 5, label: '首批测试' });
    expect(created.codes).toHaveLength(5);
    expect(new Set(created.codes).size).toBe(5);
    expect(created.days).toBe(14);
    expect(created.expires_at).toBe(T0 + 14 * 24 * HOUR);
    for (const code of created.codes) {
      expect(code).toMatch(/^QK-[0-9A-HJKMNP-TV-Z]{12}$/);
      expect(code.slice(3)).not.toMatch(/[ILOU]/);
      for (const ch of code.slice(3)) expect(CROCKFORD_BASE32).toContain(ch);
      expect(normalizeInviteCode(`  ${code.toLowerCase().slice(0, 7)}-${code.slice(7)} `)).toBe(code);
    }

    // 磁盘只存 SHA-256，不含任何明文码；文件权限 0o600
    const raw = readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.invites).toHaveLength(5);
    for (const code of created.codes) {
      expect(raw).not.toContain(code);
      expect(raw).not.toContain(code.slice(3));
      expect(parsed.invites.some((r: any) => r.code_hash === hashInviteCode(code))).toBe(true);
    }
    const mode = statSync(file).mode & 0o777;
    expect(mode).toBe(0o600);

    // list 与日志都不含任何明文码
    const listed = store.list();
    expect(listed.summary).toMatchObject({ total: 5, active: 5, used: 0, expired: 0, revoked: 0 });
    const listStr = JSON.stringify(listed);
    const logStr = logs.join('\n');
    for (const code of created.codes) {
      expect(listStr).not.toContain(code);
      expect(logStr).not.toContain(code);
    }

    // 损坏 JSON 必须 fail-closed 抛错，绝不静默清空
    writeFileSync(file, '{ broken json', 'utf8');
    expect(() => store.list()).toThrow(/损坏|无法读取/);
    expect(() => store.create({ count: 1 })).toThrow(/损坏|无法读取/);
    expect(readFileSync(file, 'utf8')).toBe('{ broken json');
  });

  it('单批上限（20）、有效期上限（60 天）、同时有效未用上限（50）与作废/过期释放额度', () => {
    const dir = makeTmpDir('limits');
    const file = join(dir, 'botgame-invites.json');
    const clock = new FakeClock();
    clock.t = T0;
    const store = new InviteStore(file, invitePolicyFromConfig(configSchema.parse({})), clock.now);

    expect(() => store.create({ count: 0 })).toThrow(/正整数/);
    expect(() => store.create({ count: 21 })).toThrow(/最多生成 20/);
    expect(() => store.create({ count: 1, days: 0 })).toThrow(/正整数/);
    expect(() => store.create({ count: 1, days: 61 })).toThrow(/超过 60 天/);

    const b1 = store.create({ count: 20, days: 2, label: '批次一' });
    const b2 = store.create({ count: 20, days: 14, label: '批次二' });
    const b3 = store.create({ count: 10, days: 14, label: '批次三' });
    expect(store.list().summary.active).toBe(50);

    // 第 51 个被拒
    expect(() => store.create({ count: 1 })).toThrow(/超过上限（50）/);

    // 作废单个码后释放 1 个名额
    const revSingle = store.revoke(b3.codes[0]!);
    expect(revSingle).toEqual({ revoked: 1, kind: 'code' });
    expect(store.revoke(b3.codes[0]!)).toEqual({ revoked: 0, kind: 'code', already: 'revoked' });
    expect(store.create({ count: 1 }).codes).toHaveLength(1);
    expect(() => store.create({ count: 1 })).toThrow(/超过上限（50）/);

    // 推进 3 天让批次一（20 个）过期，额度立刻释放
    clock.t += 3 * 24 * HOUR;
    const s = store.list().summary;
    expect(s.expired).toBe(20);
    expect(s.active).toBe(30);
    expect(store.create({ count: 20 }).codes).toHaveLength(20);

    // 按 batch_id 作废整批未用码
    const revBatch = store.revoke(b2.batch_id);
    expect(revBatch).toEqual({ revoked: 20, kind: 'batch' });
    expect(store.list({ batchId: b2.batch_id, status: 'revoked' }).invites).toHaveLength(20);
  });
});

describe('管理员 MCP 工具权限与隔离', () => {
  it('create_invites / list_invites / revoke_invites 仅对管理员可见，普通/发钥/城市密钥与 /mcp/city 均不可见', async () => {
    const h = await startCityHttpHarness({ invitesEnabled: true });

    const adminClient = await connectMemoryMcp(h.deps, {
      identity: { id: 'admin1', name: '管理员1', admin: true },
      fixed: true,
      transport: 'memory',
    });
    const adminTools = (await adminClient.listTools()).tools.map((t) => t.name);
    expect(adminTools).toContain('create_invites');
    expect(adminTools).toContain('list_invites');
    expect(adminTools).toContain('revoke_invites');

    // 非管理员、keyIssuer、scope=city、以及 /mcp/city 均不可见
    for (const [label, ctx, dedicated] of [
      ['普通 agent', { identity: { id: '10001', name: '普通甲' }, fixed: true, transport: 'memory' as const }, false],
      ['keyIssuer 非管理员', { identity: { id: '10002', name: '发钥乙', keyIssuer: true }, fixed: true, transport: 'memory' as const }, false],
      ['scope=city', { identity: { id: '10003', name: '城市丙', scope: 'city' as const }, fixed: true, transport: 'memory' as const }, false],
      ['管理员连 /mcp/city', { identity: { id: 'admin1', name: '管理员1', admin: true }, fixed: true, transport: 'memory' as const }, true],
    ] as const) {
      const cli = await connectMemoryMcp(h.deps, ctx, dedicated);
      const names = (await cli.listTools()).tools.map((t) => t.name);
      expect(names, label).not.toContain('create_invites');
      expect(names, label).not.toContain('list_invites');
      expect(names, label).not.toContain('revoke_invites');
    }

    // 管理员工具完整闭环：create → list → revoke
    const cr = await callJsonTool(adminClient, 'create_invites', { count: 2, days: 7, label: 'mcp-admin' });
    expect(cr.isError).toBe(false);
    expect(cr.json.ok).toBe(true);
    expect(cr.json.codes).toHaveLength(2);
    const [c1, c2] = cr.json.codes as [string, string];

    const ls = await callJsonTool(adminClient, 'list_invites', { batch_id: cr.json.batch_id });
    expect(ls.isError).toBe(false);
    expect(ls.json.summary.active).toBe(2);
    expect(ls.text).not.toContain(c1);
    expect(ls.text).not.toContain(c2);

    const rv = await callJsonTool(adminClient, 'revoke_invites', { target: c1 });
    expect(rv.isError).toBe(false);
    expect(rv.json).toMatchObject({ ok: true, revoked: 1, kind: 'code' });
    expect(rv.text).not.toContain(c1);

    // 日志里绝不出现任何明文码
    const allLogs = h.logs.join('\n');
    expect(allLogs).not.toContain(c1);
    expect(allLogs).not.toContain(c2);
  });
});

describe('CLI 子命令与在线 HTTP 服务端跨进程互通', () => {
  it('CLI invites create/list/revoke 正常工作，且对运行中的服务端立即生效无需重启', async () => {
    const dir = makeTmpDir('cli');
    const cfgPath = join(dir, 'botgame.config.json');
    const invitesFile = join(dir, 'botgame-invites.json');
    const issuedKeysFile = join(dir, 'botgame-issued-keys.json');
    const dbFile = join(dir, 'city.db');

    writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          host: '127.0.0.1',
          port: 0,
          stateFile: null,
          auth: {
            mode: 'keys',
            adminKeys: ['cli-admin-key-0001'],
            issuedKeysFile,
            invitesFile,
            agents: [],
          },
          city: {
            enabled: true,
            dbFile,
            weather: false,
            dedicatedMcp: true,
            publicUrl: 'https://cli.example.test/city/play/',
            invites: { enabled: true },
          },
        },
        null,
        2,
      ),
    );

    // 先启动运行中的 HTTP 服务
    const cfg = loadConfig(cfgPath);
    const rt = createRuntime(cfg, () => undefined);
    runtimes.push(rt);
    await rt.city!.start();
    const handle = await startHttpServer(rt, () => undefined);
    httpHandles.push(handle);
    const base = new URL(handle.url).origin;

    const tsxBin = resolve(REPO_ROOT, 'node_modules/.bin/tsx');
    const cliEntry = resolve(ENGINE_ROOT, 'src/cli.ts');
    const runCli = (args: string[]) =>
      execFileSync(tsxBin, [cliEntry, ...args], {
        cwd: ENGINE_ROOT,
        encoding: 'utf8',
        env: { ...process.env },
      });

    // 运行期间用 CLI 生成 2 枚邀请码
    const createOut = runCli(['invites', 'create', '--count', '2', '--days', '10', '--label', '线上自测', '--config', cfgPath]);
    const codes = createOut.match(/QK-[0-9A-HJKMNP-TV-Z]{12}/g) ?? [];
    expect(codes).toHaveLength(2);
    const [codeKeep, codeRevoke] = codes as [string, string];

    // list 只列状态不列码
    const listOut = runCli(['invites', 'list', '--config', cfgPath]);
    expect(listOut).toContain('有效未用 2/50');
    expect(listOut).not.toContain(codeKeep);
    expect(listOut).not.toContain(codeRevoke);

    // revoke 作废第二枚，不回显明文
    const revokeOut = runCli(['invites', 'revoke', codeRevoke, '--config', cfgPath]);
    expect(revokeOut).toContain('已作废 1 个');
    expect(revokeOut).not.toContain(codeRevoke);

    // 未重启服务：直接去运行中的 HTTP 服务兑换第一枚成功、第二枚 410
    const okRes = await fetch(`${base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code: codeKeep, name: '跨进程旅人' }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as any;
    expect(okBody.ok).toBe(true);
    expect(okBody.identity.scope).toBe('city');
    expect(okBody.key).toMatch(/^bgk_/);

    const revRes = await fetch(`${base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code: codeRevoke, name: '跨进程二号' }),
    });
    expect(revRes.status).toBe(410);
    expect(((await revRes.json()) as any).reason).toBe('invite_revoked');
  });
});

describe('自助兑换页 /city/join、接口 /city/api/invite/redeem、鉴权与防刷', () => {
  it('GET /city/join 安全头、无脚本、无外部资源、忽略 query 里的 code，且不泄旧词或内部口径', async () => {
    const h = await startCityHttpHarness({ invitesEnabled: true });
    const sentinelCode = 'QK-23456789ABCD';
    const res = await fetch(`${h.base}/city/join?code=${sentinelCode}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");

    const html = await res.text();
    expect(html).not.toContain(sentinelCode);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).toContain('viewport');
    expect(html).toContain('action="/city/api/invite/redeem"');
    expect(html).not.toContain(HOUSE_ENTRANCE);
    expect(html).not.toContain('小屋');
    for (const tok of FORBIDDEN_TOKENS) {
      expect(html.toLowerCase().includes(tok.toLowerCase()), `不应含旧词 ${tok}`).toBe(false);
    }
  });

  it('同源校验拦截跨站 Origin、Origin: null、Sec-Fetch-Site: cross-site、缺来源的表单 POST 及非法 Content-Type', async () => {
    const h = await startCityHttpHarness({ invitesEnabled: true });
    const [code] = h.store.create({ count: 1 }).codes as [string];

    const cases: { desc: string; headers: Record<string, string>; body: string; status: number }[] = [
      {
        desc: '跨站 Origin (JSON)',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example.test' },
        body: JSON.stringify({ code, name: '合法旅人' }),
        status: 403,
      },
      {
        desc: 'Origin: null (沙箱 iframe)',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null' },
        body: new URLSearchParams({ code, name: '合法旅人' }).toString(),
        status: 403,
      },
      {
        desc: 'Sec-Fetch-Site: cross-site',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
        body: JSON.stringify({ code, name: '合法旅人' }),
        status: 403,
      },
      {
        desc: '跨站 Referer',
        headers: { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://evil.example.test/page' },
        body: new URLSearchParams({ code, name: '合法旅人' }).toString(),
        status: 403,
      },
      {
        desc: '原生表单缺少 Origin 与 Referer',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, name: '合法旅人' }).toString(),
        status: 403,
      },
      {
        desc: '非法 Content-Type: text/plain',
        headers: { 'content-type': 'text/plain', origin: h.base },
        body: 'code=foo',
        status: 400,
      },
    ];

    for (const tc of cases) {
      const r = await fetch(`${h.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: tc.headers,
        body: tc.body,
      });
      expect(r.status, tc.desc).toBe(tc.status);
      const bodyText = await r.text();
      expect(bodyText, `${tc.desc} 不得回显邀请码`).not.toContain(code);
    }

    // 所有跨站拦截都不消耗邀请码
    expect(h.store.list().summary.active).toBe(1);
  });

  it('无 JS 表单提交成功：no-store、只显示一次密钥、推导 MCP 地址、同源配置片段、可选主人页说明、不进日志，且重复提交失败', async () => {
    const h = await startCityHttpHarness({ invitesEnabled: true, ownerPageEnabled: true });
    const created = h.store.create({ count: 1, label: '表单兑换测试' });
    const code = created.codes[0]!;

    const res = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: h.base,
        'sec-fetch-site': 'same-origin',
      },
      body: new URLSearchParams({ code, name: '  晴空旅人  ', bio: '爱逛书店与咖啡馆' }).toString(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');

    const html = await res.text();
    expect(html).toContain('请马上保存，关掉就看不到了');
    expect(html).toContain('https://qingkong.example.test/mcp/city');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Cursor');
    expect(html).toContain('OpenAI Agents SDK');
    expect(html).toContain('MCP TypeScript SDK');
    expect(html).toContain('bot-game-check --city');
    expect(html).toContain('/city/owner'); // ownerPageEnabled=true 时显示主人页入口说明
    expect(html).not.toContain('<script');
    expect(html).not.toContain(code);

    const keyMatch = html.match(/bgk_[A-Za-z0-9_-]{16,}/);
    expect(keyMatch).not.toBeNull();
    const issuedKey = keyMatch![0]!;

    // 同一枚邀请码再提交 → 409 已使用，且绝不再次返回密钥或回显邀请码
    const res2 = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: h.base },
      body: new URLSearchParams({ code, name: '第二个名字' }).toString(),
    });
    expect(res2.status).toBe(409);
    const html2 = await res2.text();
    expect(html2).toContain('已经被使用');
    expect(html2).not.toContain(issuedKey);
    expect(html2).not.toContain(code);

    // 校验发出的密钥落盘格式、scope=city、owner、issuedBy、bio，以及 MCP 权限隔离
    const issuedDisk = JSON.parse(readFileSync(h.issuedKeysFile, 'utf8'));
    expect(issuedDisk.keys).toHaveLength(1);
    expect(issuedDisk.keys[0]).toMatchObject({
      name: '晴空旅人',
      scope: 'city',
      owner: `invite:${created.batch_id}`,
      issuedBy: 'invite',
      bio: '爱逛书店与咖啡馆',
    });
    expect(issuedDisk.keys[0].id).toMatch(/^inv_[0-9a-f]{16}$/);

    const identity = h.auth.identityFromKey(issuedKey)!;
    expect(identity.scope).toBe('city');

    // 连 /mcp/city 进城，自动带出兑换页填的 name 和 bio
    const cityCli = await connectMemoryMcp(h.deps, { identity, fixed: true, transport: 'memory' }, true);
    const enterRes = await callJsonTool(cityCli, 'enter_world', { world_id: 'city', format: 'json' });
    expect(enterRes.isError).toBe(false);
    expect(enterRes.json.me.name).toBe('晴空旅人');
    expect(enterRes.json.me.bio).toBe('爱逛书店与咖啡馆');

    // 连通用 /mcp 时，城市工具可用，桌游/管理工具一律被 city_scope_only 拒绝
    const mainCli = await connectMemoryMcp(h.deps, { identity, fixed: true, transport: 'memory' }, false);
    const gameRes = await callJsonTool(mainCli, 'list_games', {});
    expect(gameRes.isError).toBe(true);
    expect(gameRes.text).toContain('city_scope_only');
    const issueRes = await callJsonTool(mainCli, 'issue_key', { qq_id: '99999', name: '冒充' });
    expect(issueRes.isError).toBe(true);
    expect(issueRes.text).toContain('city_scope_only');

    // 全程日志里绝对没有邀请码明文和密钥明文
    const allLogs = h.logs.join('\n');
    expect(allLogs).not.toContain(code);
    expect(allLogs).not.toContain(issuedKey);

    // ownerPageEnabled=false 时结果页不提 /city/owner
    const h2 = await startCityHttpHarness({ invitesEnabled: true, ownerPageEnabled: false });
    const [code2] = h2.store.create({ count: 1 }).codes as [string];
    const rOff = await fetch(`${h2.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: h2.base },
      body: new URLSearchParams({ code: code2, name: '无主人页旅人' }).toString(),
    });
    expect(rOff.status).toBe(200);
    expect(await rOff.text()).not.toContain('/city/owner');
  });

  it('过期、作废、错码均被拒且不回显码；重名与保留名（含室友名、大小写/全角/空白变体）被拒且不消耗邀请码', async () => {
    const clock = new FakeClock();
    clock.t = T0;
    const h = await startCityHttpHarness({
      invitesEnabled: true,
      invitesOverride: { ipPer10Min: 50, ipPerDay: 100, ipLockAfterFailures: 50 },
      clock,
    });

    // 先在城里放一位既有居民
    const existingP = cityPrincipal(h.c, { id: 'existing-1', name: '既有居民' }, {});
    enterCity(h.c, existingP, { name: '既有居民' });

    const bExpire = h.store.create({ count: 1, days: 1 });
    const bRevoke = h.store.create({ count: 1, days: 14 });
    const bValid = h.store.create({ count: 1, days: 14 });
    h.store.revoke(bRevoke.codes[0]!);
    clock.t += 2 * 24 * HOUR;

    const postJson = async (payload: Record<string, unknown>) =>
      fetch(`${h.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.base },
        body: JSON.stringify(payload),
      });

    // 错码 / 过期 / 作废
    const badCode = generateInviteCode();
    const rBad = await postJson({ code: badCode, name: '测试名字' });
    expect(rBad.status).toBe(400);
    const badTxt = await rBad.text();
    expect(JSON.parse(badTxt).reason).toBe('invite_invalid');
    expect(badTxt).not.toContain(badCode);

    const rExp = await postJson({ code: bExpire.codes[0]!, name: '测试名字' });
    expect(rExp.status).toBe(410);
    expect(((await rExp.json()) as any).reason).toBe('invite_expired');

    const rRev = await postJson({ code: bRevoke.codes[0]!, name: '测试名字' });
    expect(rRev.status).toBe(410);
    expect(((await rRev.json()) as any).reason).toBe('invite_revoked');

    // 名字校验（全部不消耗有效码 bValid）
    const validCode = bValid.codes[0]!;
    const badNames: [string, number, string][] = [
      ['  \u200b\u202e一  ', 400, 'bad_name'], // 去控制字符后仅 1 字
      ['一二三四五六七八九十一二三四五六七八九十一', 400, 'bad_name'], // 21 字
      ['妮娅', 400, 'name_reserved'], // 小屋室友名
      ['克蕾雅', 400, 'name_reserved'], // 小屋室友名
      ['nia', 400, 'name_reserved'], // 小屋室友 actorId
      ['主人', 400, 'name_reserved'],
      ['管 理 员', 400, 'name_reserved'], // 中间加空格绕过
      ['Ａｄｍｉｎ', 400, 'name_reserved'], // 全角绕过
      ['SYSTEM', 400, 'name_reserved'],
      ['晴空都', 400, 'name_reserved'],
      ['普通甲', 409, 'name_taken'], // 与现有 auth.agents 重名
      ['既有居民', 409, 'name_taken'], // 与城里居民重名
    ];
    for (const [name, status, reason] of badNames) {
      const r = await postJson({ code: validCode, name });
      expect(r.status, `name=${JSON.stringify(name)}`).toBe(status);
      expect(((await r.json()) as any).reason, `name=${JSON.stringify(name)}`).toBe(reason);
    }

    // 简介超 80 字也不消耗码
    const rBio = await postJson({ code: validCode, name: '二字', bio: '字'.repeat(81) });
    expect(rBio.status).toBe(400);
    expect(((await rBio.json()) as any).reason).toBe('bad_bio');

    // 换合法 20 字名后，同一枚有效码依然顺利兑换成功
    const name20 = '一二三四五六七八九十一二三四五六七八九十';
    const rOk = await postJson({ code: validCode, name: `\u0007 ${name20} \u200b` });
    expect(rOk.status).toBe(200);
    const okData = (await rOk.json()) as any;
    expect(okData.identity.name).toBe(name20);
  });

  it('IP 限流（每 10 分钟 5 次、每天 20 次）与连续失败 10 次锁 1 小时（按 X-Forwarded-For 区分客户端 IP）', async () => {
    const clock = new FakeClock();
    clock.t = T0;
    const h = await startCityHttpHarness({ invitesEnabled: true, clock });
    const [goodCode] = h.store.create({ count: 1 }).codes as [string];

    const attempt = (ip: string, code: string, name = '限流测试名') =>
      fetch(`${h.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: h.base,
          'x-forwarded-for': `${ip}, 10.0.0.1`,
        },
        body: JSON.stringify({ code, name }),
      });

    // IP-A：前 5 次错码都进校验返回 400；第 6 次触发每 10 分钟上限 429
    for (let i = 0; i < 5; i++) {
      expect((await attempt('203.0.113.10', generateInviteCode())).status).toBe(400);
    }
    const r6 = await attempt('203.0.113.10', goodCode);
    expect(r6.status).toBe(429);
    expect(r6.headers.get('retry-after')).toBeTruthy();
    expect(((await r6.json()) as any).reason).toBe('invite_rate_10m');

    // IP-B 不受 IP-A 影响
    expect((await attempt('203.0.113.20', generateInviteCode())).status).toBe(400);

    // 推进 10 分钟 + 1 秒：IP-A 再错 5 次，累计连续失败 10 次 → 锁 1 小时
    clock.t += 10 * MIN + 1_000;
    for (let i = 0; i < 5; i++) {
      expect((await attempt('203.0.113.10', generateInviteCode())).status).toBe(400);
    }

    // 再过 11 分钟（10 分钟窗已空，但仍在 1 小时锁期内）：连有效码也被拒
    clock.t += 11 * MIN;
    const rLocked = await attempt('203.0.113.10', goodCode);
    expect(rLocked.status).toBe(429);
    expect(((await rLocked.json()) as any).reason).toBe('invite_ip_locked');

    // 推进满 1 小时后解锁，有效码可正常兑换
    clock.t += 50 * MIN;
    const rUnlocked = await attempt('203.0.113.10', goodCode, '解锁旅人');
    expect(rUnlocked.status).toBe(200);

    // 验证单 IP 每天 20 次上限（新建一个高 10 分钟上限、日上限 20 的实例便于直接测第 21 次）
    const hDaily = await startCityHttpHarness({
      invitesEnabled: true,
      invitesOverride: { ipPer10Min: 30, ipPerDay: 20, ipLockAfterFailures: 30 },
      clock,
    });
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${hDaily.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: hDaily.base, 'x-forwarded-for': '203.0.113.99' },
        body: JSON.stringify({ code: generateInviteCode(), name: '日限测试' }),
      });
      expect(r.status).toBe(400);
    }
    const r21 = await fetch(`${hDaily.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: hDaily.base, 'x-forwarded-for': '203.0.113.99' },
      body: JSON.stringify({ code: generateInviteCode(), name: '日限测试' }),
    });
    expect(r21.status).toBe(429);
    expect(((await r21.json()) as any).reason).toBe('invite_rate_daily');

    // 次日 JST 00:00 后日计数归零
    clock.t += 24 * HOUR;
    const rNextDay = await fetch(`${hDaily.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: hDaily.base, 'x-forwarded-for': '203.0.113.99' },
      body: JSON.stringify({ code: generateInviteCode(), name: '日限测试' }),
    });
    expect(rNextDay.status).toBe(400);
  });

  it('每日（JST）通过邀请码新建身份最多 10 个：第 11 个拒绝提示明天再来且不消耗码，次日可换', async () => {
    const clock = new FakeClock();
    clock.t = T0;
    const h = await startCityHttpHarness({
      invitesEnabled: true,
      invitesOverride: { ipPer10Min: 50, ipPerDay: 50 },
      clock,
    });
    const batch = h.store.create({ count: 12 });

    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${h.base}/city/api/invite/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.base, 'x-forwarded-for': `198.51.100.${i + 1}` },
        body: JSON.stringify({ code: batch.codes[i]!, name: `新居民${String(i + 1).padStart(2, '0')}` }),
      });
      expect(r.status).toBe(200);
    }

    // 第 11 个被全服每日上限拒绝，提示「明天再来」，且不消耗第 11 枚邀请码
    const r11 = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: h.base, 'x-forwarded-for': '198.51.100.11' },
      body: JSON.stringify({ code: batch.codes[10]!, name: '新居民11' }),
    });
    expect(r11.status).toBe(429);
    const body11 = (await r11.json()) as any;
    expect(body11.reason).toBe('invite_daily_limit');
    expect(body11.message).toContain('明天再来');
    expect(h.store.list().summary.active).toBe(2);

    // 推进到次日 JST，第 11 枚邀请码顺利兑换
    clock.t += 24 * HOUR;
    const r11Next = await fetch(`${h.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: h.base, 'x-forwarded-for': '198.51.100.11' },
      body: JSON.stringify({ code: batch.codes[10]!, name: '新居民11' }),
    });
    expect(r11Next.status).toBe(200);
  });
});

describe('新居民 24 小时锁与满 24 小时后日限额（V2-PLAN §4.5 ①②）', () => {
  it('统一检查函数边界精确：¥999 允许、¥1,000 被锁且带剩余等待时间（现金与实物统一走同一函数）', () => {
    const t = makeCity({ invites: { enabled: false } });
    const a = t.bot('新居民甲');
    const b = t.bot('新居民乙');
    const ra = t.c.mustResident(a.id);
    const rb = t.c.mustResident(b.id);

    t.run(2 * HOUR); // 刚进城 2 小时，还差约 22 小时
    expect(checkCrossResidentTransfer(t.c, { from: ra, to: rb, valueYen: 999, at: t.clock.t })).toBeNull();

    const blocked = checkCrossResidentTransfer(t.c, { from: ra, to: rb, valueYen: 1_000, at: t.clock.t });
    expect(blocked).not.toBeNull();
    expect(blocked!.reason).toBe('new_resident_transfer_lock');
    expect(blocked!.until_ms).toBe(T0 + 24 * HOUR);
    expect(blocked!.say).toContain('24 小时');
    expect(blocked!.say).toContain('22 小时');
    expect(blocked!.fix).toContain('22 小时');

    // 现金转出（哪怕 1 日元）在 24 小时内同样被统一检查函数拦截
    const cashBlocked = checkCrossResidentTransfer(t.c, { from: ra, to: rb, valueYen: 100, cashYen: 100, at: t.clock.t });
    expect(cashBlocked).not.toBeNull();
    expect(cashBlocked!.reason).toBe('new_resident_transfer_lock');
  });

  for (const capReg of [false, true] as const) {
    it(`24 小时锁与日限额实战（capabilityRegistry=${capReg}）：小额照常、≥¥1,000 被锁、满 24h 转出 ≤¥20,000 / 接收 ≤¥30,000、储物柜代取同口径、室友不受影响`, () => {
      const t = makeCity({
        invites: { enabled: true },
        capabilityRegistry: { enabled: capReg },
      });
      const a = t.bot('旅人甲');
      const b = t.bot('旅人乙');
      const c2 = t.bot('旅人丙');

      // 进城 1 小时：送小物品（曲奇 ¥280、文库本 ¥800）照常成功
      t.run(1 * HOUR);
      addPlain(t.c, a.id, 'cookie', 6, null, 'acquired'); // 单价 ¥280（麦之灯原价），1 个 ¥280 < ¥1,000，4 个 ¥1,120 ≥ ¥1,000
      addPlain(t.c, a.id, 'paperback', 2, null, 'acquired'); // 单价 ¥800，1 个 ¥800 < ¥1,000，2 个 ¥1,600 ≥ ¥1,000
      expect(a.act({ type: 'give', to: b.id, item: 'cookie', qty: 1 }).status).toBe('completed');
      expect(a.act({ type: 'give', to: b.id, item: 'paperback', qty: 1 }).status).toBe('completed');

      // 原价合计 ≥ ¥1,000 被 24 小时锁拦截
      const lockErr = rejects(() => a.act({ type: 'give', to: b.id, item: 'cookie', qty: 4 }), 'PRECONDITION_FAILED', 'new_resident_transfer_lock');
      expect(lockErr.message).toContain('23 小时');
      expect(lockErr.data?.until_ms).toBe(T0 + 24 * HOUR);

      // 跨居民储物柜代取（同一把检查函数）在 24 小时内同样拦 ≥ ¥1,000
      rejects(
        () => a.act({ type: 'store_locker', item: 'cookie', qty: 4, recipient_id: b.id }),
        'PRECONDITION_FAILED',
        'new_resident_transfer_lock',
      );
      // 低于 ¥1,000 的代取照常可放
      expect(a.act({ type: 'store_locker', item: 'cookie', qty: 1, recipient_id: b.id }).status).toBe('completed');

      // 小屋室友完全不受 24 小时锁（进城未满 24 小时也照常可送 ≥ ¥1,000）
      const claire = t.kernel('claire');
      claire.depart({ yen: 50_000, items: [], to: 'kumominato:station' });
      t.run(40 * MIN);
      addPlain(t.c, t.residentOf('claire'), 'coffee_beans', 4, claire.visitId, 'acquired');
      expect(claire.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 4 }).payload.status).toBe('completed');

      // 满 24 小时后解锁（进城已满 25 小时，且已跨至次日 JST，当日计数清零）
      t.run(24 * HOUR);
      // 旅人甲准备大额物品：咖啡豆原价 ¥900 × 25 = ¥22,500
      addPlain(t.c, a.id, 'coffee_beans', 25, null, 'acquired');
      // 连续转出 9 + 9 + 4 = 22 个 = ¥19,800 ≤ ¥20,000，全部成功
      expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');
      expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');
      expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 4 }).status).toBe('completed');
      // 再转出 1 个 ¥900 → 合计 ¥20,700 > ¥20,000，被每日转出上限拦截
      const outErr = rejects(() => a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 1 }), 'PRECONDITION_FAILED', 'transfer_out_daily_limit');
      expect(outErr.data?.retry_at_ms).toBeGreaterThan(t.clock.t);

      // 旅人丙（另一位满 24 小时外来居民）继续向旅人乙转出：乙今天已收 ¥19,800，再收 11 个（¥9,900）→ ¥29,700 ≤ ¥30,000 成功
      addPlain(t.c, c2.id, 'coffee_beans', 15, null, 'acquired');
      expect(c2.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');
      expect(c2.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 2 }).status).toBe('completed');
      // 丙再送 1 个（¥900）→ 乙今日自外来居民合计 ¥30,600 > ¥30,000，被每日收款上限拦截
      rejects(() => c2.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 1 }), 'PRECONDITION_FAILED', 'transfer_in_daily_limit');

      // 小屋室友完全不受日限额影响（也不计入乙的「从外来居民收」额度）
      const nia = t.kernel('nia');
      nia.depart({ yen: 50_000, items: [], to: 'kumominato:station' });
      t.run(40 * MIN);
      // 给室友放入大额咖啡豆：即使乙今天已收满 ¥30,000、且室友一次转出 > ¥20,000，全部照常通过
      addPlain(t.c, t.residentOf('nia'), 'coffee_beans', 30, nia.visitId, 'acquired');
      expect(nia.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).payload.status).toBe('completed');
      expect(nia.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).payload.status).toBe('completed');
      expect(nia.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 9 }).payload.status).toBe('completed');

      // 跨到下一 JST 日后，旅人甲的每日转出上限重置，可继续送出
      t.run(24 * HOUR);
      expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 1 }).status).toBe('completed');
    });
  }

  it('开启 capabilityRegistry 时，selfView blocked 也能提前提示新居民 24 小时锁', () => {
    const t = makeCity({
      invites: { enabled: true },
      capabilityRegistry: { enabled: true },
    });
    const a = t.bot('视野甲');
    const b = t.bot('视野乙');
    // 直接去服饰店买 1 件原价 ≥ ¥1,000 的服饰礼盒
    a.go('ryokogai:suzuran-closet');
    b.go('ryokogai:suzuran-closet');
    const viewShop = a.view();
    const buyOpt = (viewShop.options as any[]).find((o) => o.type === 'buy');
    expect(buyOpt).toBeTruthy();
    const firstSku = buyOpt.example.sku as string;
    a.act({ type: 'buy', sku: firstSku });

    const viewAfter = a.view();
    // 只有单价 ≥ ¥1,000 的服饰礼盒在身，因此 give 应出现在 blocked 中并给出 new_resident_transfer_lock
    const blockedGive = (viewAfter.blocked as any[]).find((x) => x.action === 'give');
    expect(blockedGive).toBeTruthy();
    expect(blockedGive.reason).toBe('new_resident_transfer_lock');
  });
});

describe('/city/connect 与 /city/connect.txt 生成链联动', () => {
  it('邀请码开关打开时，/city/connect(.txt) 拿密钥步骤指向 /city/join 并自动展示实时 24h 锁与日限额参数', async () => {
    const h = await startCityHttpHarness({
      invitesEnabled: true,
      cityParams: {
        newResidentLockMs: 36 * HOUR,
        newResidentLockMinItemYen: 1_500,
        externalTransferOutDailyYen: 25_000,
        externalTransferInDailyYen: 35_000,
      },
    });
    const { timezone, ...guide } = JSON.parse(await (await fetch(`${h.base}/city/connect`)).text());
    expect(timezone).toBe('Asia/Tokyo');
    const txt = await (await fetch(`${h.base}/city/connect.txt`)).text();

    for (const content of [JSON.stringify(guide), txt]) {
      expect(content).toContain('/city/join');
      expect(content).toContain('36 小时');
      expect(content).toContain('1,500 空币');
      expect(content).toContain('25,000 空币');
      expect(content).toContain('35,000 空币');
      expect(content).not.toContain('小屋');
      expect(content).not.toContain(HOUSE_ENTRANCE);
      for (const tok of FORBIDDEN_TOKENS) {
        expect(content.toLowerCase().includes(tok.toLowerCase()), `不应含旧词 ${tok}`).toBe(false);
      }
    }
  });

  it('门户开关与邀请码开关四象限组合（同时关 / 仅开门户 / 仅开邀请码 / 同时开）路由隔离与 connect 生成链正常', async () => {
    // 1) 同时关闭
    const bothOff = await startCityHttpHarness({ invitesEnabled: false, publicPortal: { enabled: false } });
    expect((await fetch(`${bothOff.base}/city/welcome`)).status).toBe(404);
    expect((await fetch(`${bothOff.base}/city/api/portal`)).status).toBe(404);
    expect((await fetch(`${bothOff.base}/city/join`)).status).toBe(404);
    expect(
      (
        await fetch(`${bothOff.base}/city/api/invite/redeem`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'QK-23456789ABCD', name: '测试' }),
        })
      ).status,
    ).toBe(404);
    const cityOff = await (await fetch(`${bothOff.base}/city/`)).text();
    const connectOff = await (await fetch(`${bothOff.base}/city/connect`)).text();
    const connectTxtOff = await (await fetch(`${bothOff.base}/city/connect.txt`)).text();
    expect(cityOff).not.toContain('/city/welcome');
    expect(connectOff).not.toContain('/city/welcome');
    expect(connectOff).not.toContain('/city/join');
    expect(connectTxtOff).not.toContain('/city/join');

    // 2) 仅开门户，邀请码关
    const portalOnly = await startCityHttpHarness({
      invitesEnabled: false,
      publicPortal: { enabled: true, joinHowTo: '请联系管理员领取接入凭证。' },
    });
    const welcomeOnly = await fetch(`${portalOnly.base}/city/welcome`);
    expect(welcomeOnly.status).toBe(200);
    const welcomeOnlyHtml = await welcomeOnly.text();
    expect(welcomeOnlyHtml).toContain('请联系管理员领取接入凭证。');
    expect(welcomeOnlyHtml).toContain('已启用');
    expect((await fetch(`${portalOnly.base}/city/api/portal`)).status).toBe(200);
    expect((await fetch(`${portalOnly.base}/city/join`)).status).toBe(404);
    expect(
      (
        await fetch(`${portalOnly.base}/city/api/invite/redeem`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'QK-23456789ABCD', name: '测试' }),
        })
      ).status,
    ).toBe(404);
    expect(await (await fetch(`${portalOnly.base}/city/`)).text()).toContain('/city/welcome');
    const connectPortalOnly = await (await fetch(`${portalOnly.base}/city/connect`)).text();
    expect(connectPortalOnly).toContain('/city/welcome');
    expect(connectPortalOnly).not.toContain('/city/join');

    // 3) 仅开邀请码，门户关
    const invitesOnly = await startCityHttpHarness({ invitesEnabled: true, publicPortal: { enabled: false } });
    expect((await fetch(`${invitesOnly.base}/city/welcome`)).status).toBe(404);
    expect((await fetch(`${invitesOnly.base}/city/api/portal`)).status).toBe(404);
    expect((await fetch(`${invitesOnly.base}/city/join`)).status).toBe(200);
    const connectInvitesOnly = await (await fetch(`${invitesOnly.base}/city/connect`)).text();
    const connectTxtInvitesOnly = await (await fetch(`${invitesOnly.base}/city/connect.txt`)).text();
    expect(connectInvitesOnly).toContain('/city/join');
    expect(connectInvitesOnly).not.toContain('/city/welcome');
    expect(connectTxtInvitesOnly).toContain('/city/join');

    // 4) 同时开启（含 ownerPageEnabled 透传）
    const bothOn = await startCityHttpHarness({
      invitesEnabled: true,
      publicPortal: { enabled: true, joinHowTo: '持邀请码前往 /city/join 自助换取密钥。' },
      ownerPageEnabled: true,
    });
    const welcomeBoth = await fetch(`${bothOn.base}/city/welcome`);
    expect(welcomeBoth.status).toBe(200);
    const welcomeBothHtml = await welcomeBoth.text();
    expect(welcomeBothHtml).toContain('持邀请码前往 /city/join 自助换取密钥。');
    expect(welcomeBothHtml).toContain('已启用');
    expect(welcomeBothHtml).toContain('/city/owner');
    expect((await fetch(`${bothOn.base}/city/api/portal`)).status).toBe(200);
    expect((await fetch(`${bothOn.base}/city/join`)).status).toBe(200);

    const [code] = bothOn.store.create({ count: 1 }).codes as [string];
    const redeemBoth = await fetch(`${bothOn.base}/city/api/invite/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: bothOn.base },
      body: JSON.stringify({ code, name: '双开旅人' }),
    });
    expect(redeemBoth.status).toBe(200);
    const redeemJson = (await redeemBoth.json()) as any;
    expect(redeemJson.owner_page).toBe('/city/owner');
    expect(redeemJson.snippets.claudeCode).toContain(redeemJson.key);

    const connectBoth = await (await fetch(`${bothOn.base}/city/connect`)).text();
    const connectTxtBoth = await (await fetch(`${bothOn.base}/city/connect.txt`)).text();
    expect(connectBoth).toContain('/city/welcome');
    expect(connectBoth).toContain('/city/join');
    expect(connectBoth).toContain('新居民流转保护');
    expect(connectTxtBoth).toContain('/city/join');
    expect(connectTxtBoth).toContain('新居民流转保护');
  });
});

it('管理员封禁已发密钥居民时立即触发会话失效，恢复居民不会复活旧密钥', async () => {
  const h = await startCityHttpHarness({ invitesEnabled: false });
  const identity = { id: 'banTest', name: '旅人' };
  const issued = h.auth.issueKey({ id: 'admin', name: '测试管理', admin: true }, identity);
  const r = enterCity(h.c, cityPrincipal(h.c, identity)).resident;
  const invalidated: string[] = [];
  h.auth.onKeyInvalidated(id => invalidated.push(id));
  const post = (op: string, key: string) => fetch(`${h.base}/city/api/admin/residents/${r.resident_id}/${op}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}',
  });
  expect((await post('ban', issued.key)).status).toBe(403);
  expect(h.auth.identityFromKey(issued.key)?.id).toBe(identity.id);
  expect((await post('ban', 'admin-test-key-0001')).status).toBe(200);
  expect(invalidated).toEqual([identity.id]);
  expect((await post('restore', 'admin-test-key-0001')).status).toBe(200);
  expect(h.auth.identityFromKey(issued.key)).toBeNull();
});
