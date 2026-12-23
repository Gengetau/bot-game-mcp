/**
 * HTTP 服务：
 *  - POST/GET/DELETE {path}             Streamable HTTP（MCP 2025-03-26 起的标准远程传输）
 *  - POST/GET/DELETE {path}/city        晴空都城市专用 MCP 入口（需开启 city.enabled 与 city.dedicatedMcp）
 *  - GET /sse + POST /messages          旧版 HTTP+SSE 传输（兼容老客户端）
 *  - GET {path}/city/sse + POST {path}/city/messages  城市专用旧版 HTTP+SSE 传输（随 dedicatedMcp 与 legacySse 开启）
 *  - GET /health               健康检查
 *  - GET /api/games[/:id]      只读公开观战接口（只含公开信息）
 *  - GET /web/...               网页舞台「灯下剧场」（见 web.ts；按每局的观战令牌访问，只读）
 *
 * 认证：Authorization: Bearer <key>（或 X-API-Key 头 / ?key= 查询参数）。
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import type { Request, Response } from 'express';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { extractKey, type SessionContext } from '../mcp/auth.js';
import { cityPolicy } from '../mcp/city.js';
import { createCityMcpServer, createMcpServer } from '../mcp/server.js';
import type { Runtime } from './runtime.js';
import { stderrLog } from './log.js';
import { mountWeb } from './web.js';
import { mountCity } from '../city/http.js';

type SessionEntry = 'mcp' | 'city';

interface Session {
  transport: StreamableHTTPServerTransport | SSEServerTransport;
  server: McpServer;
  ctx: SessionContext;
  key: string | undefined;
  /** 仅用于旧版 /sse?key= 向后兼容：若建连时未通过请求头鉴权，POST /messages 允许不重复带 ?key=，但仍复核密钥未作废 */
  queryAuth?: boolean;
  lastSeen: number;
}

export interface HttpHandle {
  server: HttpServer;
  url: string;
  sessions: () => number;
  close(): Promise<void>;
}

const SESSION_NONCE_RE = /^[0-9a-f]{24}$/;
const SESSION_MAC_RE = /^[A-Za-z0-9_-]{32}$/;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * 解析服务端会话签名密钥：
 *  - 开启城市模块时持久化保存在 city.db 的 meta 表（mcp_session_secret），零 schema 变更、重启一致且客户端不可知；
 *  - 未开启城市模块时按服务端配置密钥材料派生（同配置重启后仍可验证），无配置密钥时退回单进程随机密钥。
 */
function resolveSessionSigningSecret(rt: Runtime): Buffer {
  if (rt.city) {
    let hex = rt.city.db.getMeta('mcp_session_secret');
    if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
      hex = randomBytes(32).toString('hex');
      rt.city.db.tx(() => rt.city!.db.setMeta('mcp_session_secret', hex!));
    }
    return Buffer.from(hex, 'hex');
  }
  const h = createHash('sha256').update('bot-game-mcp:mcp-session-secret:v1');
  for (const k of [...rt.config.auth.adminKeys].sort()) h.update('\0admin:').update(k);
  if (rt.config.city.bridgeKey) h.update('\0bridge:').update(rt.config.city.bridgeKey);
  for (const a of [...rt.config.auth.agents].sort((x, y) => x.id.localeCompare(y.id))) {
    h.update('\0agent:').update(a.id).update(':').update(a.key);
  }
  if (rt.config.auth.adminKeys.length === 0 && !rt.config.city.bridgeKey && rt.config.auth.agents.length === 0) {
    h.update('\0ephemeral:').update(randomBytes(32));
  }
  return h.digest();
}

function computeSessionMac(
  secret: Buffer,
  entry: SessionEntry,
  identityId: string,
  scope: 'all' | 'city',
  key: string,
  nonce: string,
): string {
  const keyHash = createHash('sha256').update(key).digest('hex');
  return createHmac('sha256', secret)
    .update(`v1\0${entry}\0${identityId}\0${scope}\0${keyHash}\0${nonce}`)
    .digest('base64url')
    .slice(0, 32);
}

/** 为已通过密钥认证的会话签发绑定入口（mcp/city）、身份、权限范围与密钥的可验证会话标识。 */
function issueSignedSessionId(
  secret: Buffer,
  entry: SessionEntry,
  identityId: string,
  scope: 'all' | 'city',
  key: string,
): string {
  const nonce = randomBytes(12).toString('hex');
  const mac = computeSessionMac(secret, entry, identityId, scope, key, nonce);
  return `${nonce}.${entry}.${mac}`;
}

/** 校验待恢复会话标识的签名、入口归属与身份绑定；归属不明或签名不匹配返回 false。 */
function verifySignedSessionId(
  secret: Buffer,
  sid: string,
  expectedEntry: SessionEntry,
  identityId: string,
  scope: 'all' | 'city',
  key: string,
): boolean {
  const parts = sid.split('.');
  if (parts.length !== 3) return false;
  const [nonce, sidEntry, mac] = parts as [string, string, string];
  if (sidEntry !== expectedEntry || !SESSION_NONCE_RE.test(nonce) || !SESSION_MAC_RE.test(mac)) return false;
  const expectedMac = computeSessionMac(secret, expectedEntry, identityId, scope, key, nonce);
  return safeEqual(mac, expectedMac);
}

function jsonRpcError(res: Response, status: number, message: string, code = -32000): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

export async function startHttpServer(rt: Runtime, log: (msg: string) => void = stderrLog): Promise<HttpHandle> {
  const { config, manager, auth } = rt;
  const app = createMcpExpressApp({ host: config.host, allowedHosts: config.allowedHosts });
  // 通用会话池与城市专用会话池物理隔离，且通过签名会话标识绑定入口与身份，重启/淘汰后绝不串池复活
  const sessions = new Map<string, Session>();
  const citySessions = new Map<string, Session>();
  const sessionSecret = resolveSessionSigningSecret(rt);
  const mcpBase = config.path.replace(/\/+$/, '') || '/mcp';
  // 停机关闭期间拒绝在残留 keep-alive 连接上复活或新建会话，避免阻止 server.close()
  let closing = false;

  /** 解析请求身份；keys 模式下无效/缺失密钥直接 401。返回 false 表示已响应。 */
  function authenticate(req: Request, res: Response): { ok: true; ctx: SessionContext; key?: string } | { ok: false } {
    const key = extractKey(req.headers, req.query as Record<string, unknown>);
    const identity = auth.identityFromKey(key);
    if (identity === null) {
      jsonRpcError(res, 401, 'Unauthorized: 无效的密钥');
      return { ok: false };
    }
    if (identity === undefined && auth.mode === 'keys') {
      jsonRpcError(res, 401, 'Unauthorized: 需要 Authorization: Bearer <key> 请求头');
      return { ok: false };
    }
    return { ok: true, key, ctx: { identity: identity ?? null, fixed: Boolean(identity), transport: 'http' } };
  }

  /**
   * 复核已打开会话的请求凭据、密钥有效性与绑定身份一致性（Streamable HTTP 与 SSE 消息分发共用）：
   *  - 凭据缺失或与会话密钥不匹配 → 403 Forbidden
   *  - 密钥已作废/轮换或绑定身份/权限范围变化 → 立即从会话池移除并关闭会话与底层连接，返回 401 Unauthorized
   */
  function verifyActiveSession(
    pool: Map<string, Session>,
    sid: string,
    s: Session,
    req: Request,
    res: Response,
    allowLegacyQuerylessPost = false,
  ): boolean {
    if (s.key !== undefined) {
      const key = extractKey(req.headers, req.query as Record<string, unknown>);
      if (key !== undefined) {
        if (!safeEqual(key, s.key)) {
          jsonRpcError(res, 403, 'Forbidden: 会话与密钥不匹配');
          return false;
        }
      } else if (!allowLegacyQuerylessPost) {
        jsonRpcError(res, 403, 'Forbidden: 会话与密钥不匹配');
        return false;
      }
      const current = auth.identityFromKey(s.key);
      if (
        !current ||
        (s.ctx.identity && (current.id !== s.ctx.identity.id || current.scope !== s.ctx.identity.scope))
      ) {
        pool.delete(sid);
        void s.transport.close().catch(() => undefined);
        void s.server.close().catch(() => undefined);
        jsonRpcError(res, 401, 'Unauthorized: 密钥已失效');
        return false;
      }
    }
    return true;
  }

  const deps = {
    manager,
    auth,
    version: rt.version,
    log,
    ...(rt.city
      ? {
          city: { city: rt.city, auth, trustedIds: config.refereeIds, ...cityPolicy(config.city) },
          invites: { store: rt.invites, enabled: config.city.invites.enabled },
        }
      : {}),
  };

  /**
   * 接回重启或淘汰前的会话：必须先通过服务端签名校验确认该会话 ID 属于当前入口与当前身份/密钥，
   * 归属不明一律拒绝并要求在原入口重新初始化，绝不按当前请求路径猜测。
   * SDK 没有公开「跳过 initialize」的接口，只能直接设置内部状态（SDK 1.x 的 WebStandard 传输）。
   */
  async function reviveInPool(
    entry: SessionEntry,
    pool: Map<string, Session>,
    otherPool: Map<string, Session>,
    factory: (ctx: SessionContext) => McpServer,
    tag: string,
    sid: string,
    ctx: SessionContext,
    key: string | undefined,
  ): Promise<Session | undefined> {
    if (!key || !ctx.identity || pool.size >= 10_000 || otherPool.has(sid)) return undefined;
    if (!verifySignedSessionId(sessionSecret, sid, entry, ctx.identity.id, ctx.identity.scope ?? 'all', key)) return undefined;
    const server = factory(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => sid });
    const inner = (transport as unknown as { _webStandardTransport?: { sessionId?: string; _initialized?: boolean } })._webStandardTransport;
    if (!inner || !('_initialized' in inner)) return undefined;
    inner.sessionId = sid;
    inner._initialized = true;
    transport.onclose = () => {
      if (pool.get(sid)?.transport === transport) pool.delete(sid);
    };
    await server.connect(transport);
    const s: Session = { transport, server, ctx, key, lastSeen: Date.now() };
    pool.set(sid, s);
    log(`[${tag}] 接回会话 ${sid.slice(0, 8)} ${ctx.identity ? `${ctx.identity.name}(${ctx.identity.id})` : ''}`);
    return s;
  }

  const reviveSession = (sid: string, ctx: SessionContext, key: string | undefined) =>
    reviveInPool('mcp', sessions, citySessions, (c) => createMcpServer(deps, c), 'mcp', sid, ctx, key);

  const reviveCitySession = (sid: string, ctx: SessionContext, key: string | undefined) =>
    reviveInPool('city', citySessions, sessions, (c) => createCityMcpServer(deps, c), 'mcp/city', sid, ctx, key);

  function makeStreamableHandler(opts: {
    entry: SessionEntry;
    pool: Map<string, Session>;
    otherPool: Map<string, Session>;
    createServer: (ctx: SessionContext) => McpServer;
    revive: (sid: string, ctx: SessionContext, key: string | undefined) => Promise<Session | undefined>;
    tag: string;
  }) {
    const { entry, pool, otherPool, createServer, revive, tag } = opts;
    return async (req: Request, res: Response) => {
      if (closing) {
        jsonRpcError(res, 503, 'Service Unavailable: 服务器正在关闭');
        return;
      }
      try {
        const sid = req.header('mcp-session-id');
        if (sid) {
          let s = pool.get(sid);
          if (!s && req.method !== 'DELETE') {
            if (otherPool.has(sid)) {
              jsonRpcError(res, 404, 'Session not found（该会话属于另一个 MCP 入口，请发往原入口）', -32001);
              return;
            }
            // 引擎重启或会话被淘汰后：先鉴权，再按签名校验入口与身份归属，校验通过才原地接回
            const a = authenticate(req, res);
            if (!a.ok) return;
            if (a.ctx.identity && a.key) s = await revive(sid, a.ctx, a.key);
          }
          if (!s || !(s.transport instanceof StreamableHTTPServerTransport)) {
            jsonRpcError(res, 404, 'Session not found（会话归属不明或已过期，请在原入口重新初始化）', -32001);
            return;
          }
          if (!verifyActiveSession(pool, sid, s, req, res)) return;
          s.lastSeen = Date.now();
          await s.transport.handleRequest(req, res, req.body);
          return;
        }
        if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
          jsonRpcError(res, 400, 'Bad Request: 缺少有效的 Mcp-Session-Id（请先发送 initialize）');
          return;
        }
        const a = authenticate(req, res);
        if (!a.ok) return;
        const server = createServer(a.ctx);
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () =>
            a.ctx.identity && a.key
              ? issueSignedSessionId(sessionSecret, entry, a.ctx.identity.id, a.ctx.identity.scope ?? 'all', a.key)
              : randomUUID(),
          onsessioninitialized: (id) => {
            pool.set(id, { transport, server, ctx: a.ctx, key: a.key, lastSeen: Date.now() });
            log(`[${tag}] 新会话 ${id.slice(0, 8)} ${a.ctx.identity ? `${a.ctx.identity.name}(${a.ctx.identity.id})` : '(未登录)'}`);
          },
        });
        transport.onclose = () => {
          if (transport.sessionId && pool.get(transport.sessionId)?.transport === transport) pool.delete(transport.sessionId);
        };
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (e) {
        log(`[${tag}] 请求处理出错：${e instanceof Error ? e.stack : String(e)}`);
        if (!res.headersSent) jsonRpcError(res, 500, 'Internal server error', -32603);
      }
    };
  }

  // ───────── Streamable HTTP（通用入口） ─────────
  const handleMcp = makeStreamableHandler({
    entry: 'mcp',
    pool: sessions,
    otherPool: citySessions,
    createServer: (ctx) => createMcpServer(deps, ctx),
    revive: reviveSession,
    tag: 'mcp',
  });
  app.post(config.path, handleMcp);
  app.get(config.path, handleMcp);
  app.delete(config.path, handleMcp);

  // ───────── Streamable HTTP + SSE（城市专用入口，默认关闭） ─────────
  if (rt.city && config.city.dedicatedMcp) {
    const cityPath = `${mcpBase}/city`;
    const handleCityMcp = makeStreamableHandler({
      entry: 'city',
      pool: citySessions,
      otherPool: sessions,
      createServer: (ctx) => createCityMcpServer(deps, ctx),
      revive: reviveCitySession,
      tag: 'mcp/city',
    });
    app.post(cityPath, handleCityMcp);
    app.get(cityPath, handleCityMcp);
    app.delete(cityPath, handleCityMcp);

    if (config.legacySse) {
      const citySsePath = `${mcpBase}/city/sse`;
      const cityMessagesPath = `${mcpBase}/city/messages`;
      app.get(citySsePath, async (req, res) => {
        if (closing) {
          res.status(503).send('Server closing');
          return;
        }
        const a = authenticate(req, res);
        if (!a.ok) return;
        const transport = new SSEServerTransport(cityMessagesPath, res);
        const ctx: SessionContext = { ...a.ctx, transport: 'sse' };
        const server = createCityMcpServer(deps, ctx);
        citySessions.set(transport.sessionId, { transport, server, ctx, key: a.key, lastSeen: Date.now() });
        res.on('close', () => {
          if (citySessions.get(transport.sessionId)?.transport === transport) citySessions.delete(transport.sessionId);
          void server.close().catch(() => undefined);
        });
        try {
          await server.connect(transport);
          log(`[sse/city] 新会话 ${transport.sessionId.slice(0, 8)} ${ctx.identity ? `${ctx.identity.name}(${ctx.identity.id})` : '(未登录)'}`);
        } catch (e) {
          if (citySessions.get(transport.sessionId)?.transport === transport) citySessions.delete(transport.sessionId);
          log(`[sse/city] 连接失败：${e instanceof Error ? e.message : String(e)}`);
        }
      });
      app.post(cityMessagesPath, async (req, res) => {
        if (closing) {
          jsonRpcError(res, 503, 'Service Unavailable: 服务器正在关闭');
          return;
        }
        const sid = String(req.query.sessionId ?? '');
        const s = citySessions.get(sid);
        if (!s || !(s.transport instanceof SSEServerTransport)) {
          jsonRpcError(res, 404, 'Session not found', -32001);
          return;
        }
        // 与 /mcp/city Streamable HTTP 共用同一会话凭据与密钥作废复核，撤销即关闭会话
        if (!verifyActiveSession(citySessions, sid, s, req, res)) return;
        s.lastSeen = Date.now();
        await s.transport.handlePostMessage(req, res, req.body);
      });
    }
  }

  // ───────── 旧版 HTTP+SSE ─────────
  if (config.legacySse) {
    app.get('/sse', async (req, res) => {
      if (closing) {
        res.status(503).send('Server closing');
        return;
      }
      const a = authenticate(req, res);
      if (!a.ok) return;
      const queryAuth = Boolean(a.key && !extractKey(req.headers));
      const transport = new SSEServerTransport('/messages', res);
      const ctx: SessionContext = { ...a.ctx, transport: 'sse' };
      const server = createMcpServer(deps, ctx);
      sessions.set(transport.sessionId, { transport, server, ctx, key: a.key, ...(queryAuth ? { queryAuth: true } : {}), lastSeen: Date.now() });
      res.on('close', () => {
        if (sessions.get(transport.sessionId)?.transport === transport) sessions.delete(transport.sessionId);
        void server.close().catch(() => undefined);
      });
      try {
        await server.connect(transport);
        log(`[sse] 新会话 ${transport.sessionId.slice(0, 8)} ${ctx.identity ? `${ctx.identity.name}(${ctx.identity.id})` : '(未登录)'}`);
      } catch (e) {
        if (sessions.get(transport.sessionId)?.transport === transport) sessions.delete(transport.sessionId);
        log(`[sse] 连接失败：${e instanceof Error ? e.message : String(e)}`);
      }
    });
    app.post('/messages', async (req, res) => {
      if (closing) {
        jsonRpcError(res, 503, 'Service Unavailable: 服务器正在关闭');
        return;
      }
      const sid = String(req.query.sessionId ?? '');
      const s = sessions.get(sid);
      if (!s || !(s.transport instanceof SSEServerTransport)) {
        jsonRpcError(res, 404, 'Session not found', -32001);
        return;
      }
      if (!verifyActiveSession(sessions, sid, s, req, res, Boolean(s.queryAuth))) return;
      s.lastSeen = Date.now();
      await s.transport.handlePostMessage(req, res, req.body);
    });
  }

  // ───────── 其他 ─────────
  app.get('/health', (_req, res) => {
    res.json({ ok: true, name: 'bot-game-mcp', version: rt.version, sessions: sessions.size + citySessions.size, auth_mode: auth.mode });
  });

  if (config.publicApi) {
    app.get('/api/games', (req, res) => {
      res.json({ games: manager.listGames({ groupId: req.query.group_id as string | undefined, includeFinished: req.query.all === '1' }) });
    });
    app.get('/api/games/:id', (req, res) => {
      try {
        const rec = manager.getRecord(req.params.id);
        // 只有正常结束的对局公开完整复盘；中止的对局仍只给公开记录
        const finished = rec.status === 'ended';
        res.json({
          summary: manager.summary(rec),
          players: rec.players.map((p) => ({ seat: p.seat, name: p.name, kind: p.kind, alive: p.alive })),
          result: rec.result,
          events: rec.log
            .filter((e) => finished || e.audience.type === 'public')
            .map((e) => ({ seq: e.seq, round: e.round, kind: e.kind, text: e.text })),
        });
      } catch {
        res.status(404).json({ error: 'not found' });
      }
    });
  }

  const closeWeb = config.web ? mountWeb(app, manager, log) : () => undefined;
  const closeCity = rt.city
    ? mountCity(app, rt.city, log, {
        bridgeKey: config.city.bridgeKey,
        adminKeys: config.auth.adminKeys,
        revokeIssued: (id) => auth.revokeResidentKey(id),
        ownerAuth: auth,
        ownerAccounts: {
          auth: rt.auth,
          inviteStore: rt.invites,
          maxDailyNewIdentities: config.city.invites.maxDailyRedemptions,
          inviteReservedNames: config.city.invites.reservedNames,
        },
        admissionList: config.city.allowedAgents !== undefined,
        mcpPublicUrl: config.city.mcpPublicUrl,
        dedicatedMcp: config.city.dedicatedMcp,
        publicPortal: config.city.publicPortal,
        legacyPages: config.city.legacyPages,
        publicMedia: config.city.publicMedia,
        edgeProxySecret: config.city.edgeProxySecret,
        ownerPageEnabled: config.city.ownerPage.enabled,
        invites: {
          enabled: config.city.invites.enabled,
          store: rt.invites,
          auth: rt.auth,
          config: config.city.invites,
          ownerPageEnabled: config.city.ownerPage.enabled,
          ownerAccountsEnabled: rt.city.ownerAccountsEffective,
        },
      })
    : () => undefined;

  // 空闲会话清理（通用会话池与城市专用会话池同步清理）
  const idleMs = config.sessionIdleMinutes * 60_000;
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const pool of [sessions, citySessions]) {
      for (const [id, s] of pool) {
        if (now - s.lastSeen > idleMs) {
          pool.delete(id);
          void s.transport.close().catch(() => undefined);
        }
      }
    }
  }, 60_000);
  sweeper.unref();

  const server = await new Promise<HttpServer>((resolve, reject) => {
    const srv = app.listen(config.port, config.host, () => resolve(srv));
    // The front proxy reuses idle connections for 120 s. Let it close first,
    // even when a busy event loop delays the next request.
    srv.keepAliveTimeout = 185_000;
    srv.headersTimeout = 190_000;
    srv.on('error', reject);
  });
  // 封禁须主动关闭空闲的 SSE 和长轮询，不等客户端再次发包。
  const unsubscribeBan = auth.onKeyInvalidated((identityId, disconnectSessions) => {
    if (!disconnectSessions) return;
    for (const pool of [sessions, citySessions]) {
      for (const [sid, session] of pool) {
        if (session.key && session.ctx.identity?.id === identityId) {
          pool.delete(sid);
          void session.server.close().catch(() => undefined);
        }
      }
    }
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  const hostForUrl = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const url = `http://${hostForUrl}:${port}${config.path}`;
  return {
    server,
    url,
    sessions: () => sessions.size + citySessions.size,
    async close() {
      closing = true;
      unsubscribeBan();
      clearInterval(sweeper);
      closeWeb();
      closeCity();
      for (const pool of [sessions, citySessions]) {
        for (const s of pool.values()) await s.transport.close().catch(() => undefined);
        pool.clear();
      }
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
