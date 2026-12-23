/** Loopback only. Random credentials stay in the fixture, with no key or mail service. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Express } from 'express';
import { CityClient } from '../packages/agent-kit/src/city.js';
import { configSchema } from '../packages/engine/src/config.js';
import { authenticateOwnerSession, createCity, createOrRotateOwnerToken, loginOwnerWithKey, OWNER_SESSION_COOKIE, OWNER_ACCOUNT_SESSION_COOKIE } from '../packages/engine/src/city/index.js';
import { dinnerTimes } from '../packages/engine/src/city/xmas-date-script.js';
import { sha256 } from '../packages/engine/src/core/ids.js';
import { startHttpServer } from '../packages/engine/src/server/http.js';
import { createRuntime } from '../packages/engine/src/server/runtime.js';

export function dinnerLab() {
  const dir = mkdtempSync(join(process.cwd(), '.xmas-date-'));
  const clock = { now: dinnerTimes.curtain };
  const agents = ['灯花', '海音', '初见'].map((name, i) => ({
    id: String(91001 + i), name, key: randomUUID(), scope: 'city' as const,
  }));
  const accounts = ['a', 'b', 'unverified'];
  const sessions = accounts.map(() => randomUUID());
  const cookie = (i = 0) => OWNER_ACCOUNT_SESSION_COOKIE + '=' + sessions[i];
  const logs: string[] = [];
  const log = (message: string) => { logs.push(message); };
  async function open(enabled = true) {
    const config = configSchema.parse({
      port: 0, stateFile: null, settingsFile: null, web: false, legacySse: false,
      auth: { mode: 'keys', agents, issuedKeysFile: null, invitesFile: null },
      city: { enabled: true, dedicatedMcp: true, weather: false, xmasDate: enabled,
        ownerPage: { enabled: true, home: { view: true, appearance: true } },
        ownerAccounts: { enabled: true }, capabilityRegistry: { enabled: true }, housing: { enabled: true } },
    });
    const c = createCity({
      dbPath: join(dir, 'dinner.db'), now: () => clock.now, log, fetchWeather: null,
      ownerPage: config.city.ownerPage, ownerAccounts: config.city.ownerAccounts,
      capabilityRegistry: config.city.capabilityRegistry, housing: config.city.housing, xmasDate: enabled,
    });
    c.startSync();
    if (!c.db.scalar('SELECT COUNT(*) FROM owner_accounts')) c.commit(() => {
      for (const [i, id] of accounts.entries()) {
        c.db.run(`INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at)
          VALUES (?,?,?,'unused',?,?,?)`, id, id, id, id, clock.now, clock.now);
        if (i < 2) c.db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', id, 'fixture-' + id, clock.now);
        c.db.run('INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)',
          sha256(sessions[i]!), id, clock.now, clock.now + 400 * 86400000);
        c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES (?,?,'claimed',?)",
          i === 2 ? id : 'a', agents[i]!.id, clock.now);
      }
    });
    // Use production HTTP auth, session handling, MCP and owner routes with the injected city clock.
    const rt = createRuntime({ ...config, city: { ...config.city, enabled: false } }, log);
    const http = await startHttpServer({ ...rt, config, city: c }, log);
    const origin = new URL(http.url).origin;
    const app = http.server.listeners('request')[0] as unknown as Express;
    const clients: CityClient[] = [];
    async function connect(i = 0, clientId = 'dinner-test') {
      const bot = await CityClient.connect({ url: origin + '/mcp/city', key: agents[i]!.key, clientId, maxRetries: 0 });
      clients.push(bot);
      await bot.enterWorld();
      return bot;
    }
    const bot = await connect();
    const path = (i = 0) => '/city/api/owner/account/bots/' + agents[i]!.id + '/xmas-date';
    const request = (input?: object, suffix = '', headers: Record<string, string> = {}, i = 0) =>
      fetch(origin + path(i) + suffix, {
        headers: { cookie: cookie(), origin, 'content-type': 'application/json', ...headers },
        ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}),
      });
    async function owner(input?: object, suffix = '') {
      const res = await request(input && { request_id: randomUUID(), ...input }, suffix);
      if (!res.ok) throw new Error('Owner HTTP ' + res.status + ' ' + await res.text());
      return await res.json() as any;
    }
    const act = (op: string, extra: object = {}) => bot.act({ type: 'xmas_date', op, ...extra }) as Promise<any>;
    async function close() {
      for (const client of clients) await client.close();
      await http.close();
      rt.close();
      c.close();
    }
    function keyLogin() {
      const { sessionToken } = loginOwnerWithKey(c, rt.auth, agents[0]!.key);
      const session = authenticateOwnerSession(c, rt.auth, sessionToken)!;
      const { token } = createOrRotateOwnerToken(c, session);
      return { cookie: OWNER_SESSION_COOKIE + '=' + sessionToken, authorization: 'Bearer ' + token };
    }
    return { c, origin, app, bot, act, connect, request, owner, path, close, keyLogin };
  }
  return { open, clock, logs, cookie, ids: agents.map(a => a.id), remove: () => rmSync(dir, { recursive: true, force: true }) };
}
