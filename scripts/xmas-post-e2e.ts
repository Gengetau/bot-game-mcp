/** Offline rehearsal. Use the production MCP/HTTP handlers with a fake city clock.
 * Both credentials and sessions are disposable and generated in memory on each run. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BotGameClient } from '../packages/agent-kit/src/client.js';
import { CityClient, type CityAction } from '../packages/agent-kit/src/city.js';
import { configSchema } from '../packages/engine/src/config.js';
import { sha256 } from '../packages/engine/src/core/ids.js';
import { createRuntime } from '../packages/engine/src/server/runtime.js';
import { startHttpServer } from '../packages/engine/src/server/http.js';
import { OWNER_ACCOUNT_SESSION_COOKIE } from '../packages/engine/src/city/owner-accounts.js';
import { POST } from '../packages/engine/src/city/xmas-post-state.js';
import { HOUR } from '../packages/engine/test/city/helpers.js';
import { postCity } from '../packages/engine/test/city/xmas-post-fixture.js';

const { values } = parseArgs({ options: {
  at: { type: 'string' }, serve: { type: 'boolean' }, empty: { type: 'boolean' }, lang: { type: 'string', default: 'zh' },
} });
const at = values.at ? Date.parse(values.at) : POST.open;
assert(Number.isFinite(at));
const dir = mkdtempSync(join(process.cwd(), '.post-'));
const identityId = '91001';
const key = randomUUID();
const config = configSchema.parse({
  host: '127.0.0.1', port: 0, stateFile: null, web: false, legacySse: false,
  auth: { mode: 'keys', issuedKeysFile: null, agents: [{ key, id: identityId, name: '邮差小满', scope: 'city' }] },
  city: { enabled: false, dedicatedMcp: true, publicPortal: { enabled: true }, weather: false, ownerPage: { enabled: true }, ownerAccounts: { enabled: true } },
});
// Supply the clocked city instead of letting the real-time runtime open its default database.
const rt = createRuntime(config, () => {});
const t = postCity({
  dbPath: join(dir, 'city.db'), at, house: [], fetchWeather: null,
  params: { xmasPostEnabled: true, npcEnabled: true, firstEntryGrantYen: values.empty ? 0 : 200000, presenceLeaseMs: 4 * HOUR },
  capabilityRegistry: { enabled: true }, wave1: { skyportPier: { enabled: true } },
  expansion: { catalogedWards: true, wave3StageA: true, wave3StageB: true },
  transit: { multimodal: true }, jobs: { enabled: true }, craft: { enabled: true }, calendar: { enabled: true },
  ownerPage: { enabled: true }, ownerAccounts: { enabled: true },
});
rt.city = t.c;
const cookies = [randomUUID(), randomUUID()].map((secret, i) => {
  const account = 'reader' + i;
  t.c.db.run("INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at) VALUES (?,?,?,'unused',?,?,?)",
    account, account, account, account, at, at);
  t.c.db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', account, account, at);
  t.c.db.run('INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)', sha256(secret), account, at, at + 48 * HOUR);
  if (!i) t.c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES (?,?,'claimed',?)", account, identityId, at);
  return OWNER_ACCOUNT_SESSION_COOKIE + '=' + secret;
});
const http = await startHttpServer(rt, () => {});
const origin = new URL(http.url).origin;
const path = '/city/api/owner/account/bots/' + identityId + '/xmas-post';
let client: BotGameClient | undefined;
async function play() {
  client = await BotGameClient.connect({ url: http.url + '/city', key });
  const bot = new CityClient(client, { maxRetries: 0 });
  const entered = await bot.enter();
  console.log('enter_world', entered.location);
  if (at < POST.open || at >= POST.cutoff) {
    assert(!entered.can?.includes('xmas_post'));
    console.log('No new letters at this time.');
    return;
  }
  const look = { type: 'xmas_post', op: 'look', lang: values.lang };
  const act = async (action: CityAction) => {
    const result = await bot.act(action);
    console.log(t.c.isoTime(t.clock.t), action.op ?? action.type, result.text ?? action.to, result.hint ?? '', result.options ?? '');
    return result.next as CityAction[];
  };
  const go = async (action: CityAction) => {
    assert.equal(action.type, 'travel');
    const trip = (await bot.act(action)).trip as { ends_at_ms: number; fare_yen: number };
    console.log('travel', action.to, trip.fare_yen);
    t.run(trip.ends_at_ms - t.clock.t);
    const view = await bot.view();
    assert(view.location && !view.location.in_transit);
    assert.equal(view.location.place, action.to);
    assert(Buffer.byteLength(JSON.stringify(view)) <= 4608);
  };
  await go((await act(look))[0]);
  if (t.clock.t >= POST.cutoff) {
    assert(!(await bot.view()).can.includes('xmas_post'));
    console.log('Pickup closed during the walk to the square.');
    return;
  }
  const offers = await act(look);
  assert.equal(offers.length, 3);
  const first = await act(offers[0]);
  await go((await act(first[0]))[0]);
  const second = await act((await act(look))[0]);
  await go((await act(second[1]))[0]);
  const [card] = await act((await act(look))[0]);
  assert.equal(card.op, 'card');
  const text = '回程时，我一直在想该怎么把那盏灯带给你。后来在车窗里看见两盏，一盏留在树上，另一盏跟我回了家。平安夜好。';
  await act({ ...card, text });
  const read = (cookie: string) => fetch(origin + path + '?lang=' + values.lang, { headers: { cookie } });
  assert.equal((await read('')).status, 401);
  assert.equal((await read(cookies[1])).status, 404);
  const response = await read(cookies[0]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const data = await response.json() as { state: string; card: { text: string }; choices: unknown[]; lamp: { name: string } };
  assert.equal(data.card.text, text);
  assert.equal(data.choices.length, 2);
  const status = await (await fetch(origin + '/city/api/portal?lang=' + values.lang)).json() as { xmas_tree: { count: number } };
  assert.equal(status.xmas_tree.count, 1);
  assert(!JSON.stringify(status).includes(text));
  console.log('owner', data.state, data.lamp.name, 'portal', status.xmas_tree, 'PASS');
}

// A local-only mount point for reviewers. No credentials appear in the page, URLs or logs.
async function serve() {
  const preview = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url?.startsWith('/city/')) {
      const reply = await fetch(origin + req.url, { headers: { cookie: req.headers.cookie ?? '' }, redirect: 'manual' });
      res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') || 'text/plain' });
      res.end(Buffer.from(await reply.arrayBuffer()));
      return;
    }
    res.setHeader('Set-Cookie', cookies[0] + '; HttpOnly; Path=/city/; SameSite=Strict');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <style>*{box-sizing:border-box}body{font:16px/1.6 sans-serif;background:#d9eefa;margin:5vw auto;width:min(90vw,920px)}nav{margin:1em 0}</style>
      <nav><a href="?lang=zh">中文</a> · <a href="?lang=ja">日本語</a> · <a href="?lang=en">English</a></nav>
      <main hidden></main><script type="module">
      import {mount} from '/city/owner/xmas-post.js';
      await mount(document.querySelector('main'), { identityId: '${identityId}', lang: new URL(location.href).searchParams.get('lang') || 'zh' });
      </script>`);
  });
  preview.listen(0, '127.0.0.1');
  await once(preview, 'listening');
  const a = preview.address();
  assert(a && typeof a === 'object');
  console.log('Preview http://127.0.0.1:' + a.port);
  await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
  preview.closeAllConnections();
  preview.close();
}
try {
  await play();
  if (values.serve) await serve();
} finally {
  await client?.close();
  await http.close();
  t.c.close();
  rt.close();
  rmSync(dir, { recursive: true, force: true });
}
