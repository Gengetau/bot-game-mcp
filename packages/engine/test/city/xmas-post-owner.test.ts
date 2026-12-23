import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { expect, it } from 'vitest';
import { mountCity } from '../../src/city/http.js';
import { OWNER_ACCOUNT_SESSION_COOKIE } from '../../src/city/owner-accounts.js';
import { POST } from '../../src/city/xmas-post-state.js';
import { sha256 } from '../../src/core/ids.js';
import { GameManager } from '../../src/core/manager.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { SeededRng } from '../../src/core/rng.js';
import { postCity } from './xmas-post-fixture.js';

for (const enabled of [true, false]) {
  it(`checks the session and ownership for holiday assets and cards (enabled=${enabled})`, async () => {
    const t = postCity({
      at: POST.open, params: { xmasPostEnabled: enabled, npcEnabled: false },
      ownerPage: { enabled: true }, ownerAccounts: { enabled: true }, capabilityRegistry: { enabled: false },
    });
    const id = '91002';
    const name = '驿站';
    const { c } = t;
    const manager = new GameManager({ registry: createRegistry(), rng: new SeededRng('post') });
    const auth = new Authenticator({
      mode: 'keys', issuedKeysFile: null, adminKeys: [], agents: [{ id, name, key: randomUUID(), scope: 'city' }],
    }, manager);
    const app = express();
    const unmount = mountCity(app, c, () => {}, { ownerAuth: auth, ownerAccounts: { auth } });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected a loopback port');
      const origin = 'http://127.0.0.1:' + addr.port;
      const path = origin + '/city/api/owner/account/bots/' + id + '/xmas-post';
      const get = (cookie = '') => fetch(path, { headers: { cookie } });
      for (const ext of ['js', 'css']) {
        expect((await fetch(origin + '/city/owner/xmas-post.' + ext)).status).toBe(enabled ? 200 : 404);
      }
      if (!enabled) {
        expect((await get()).status).toBe(404);
        return;
      }
      const [a, b] = ['a', 'b'].map(account => {
        const session = randomUUID();
        c.db.run("INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at) VALUES (?,?,?,'unused',?,?,?)",
          account, account, account, account, POST.open, POST.open);
        c.db.run('INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,?,?,?)',
          sha256(session), account, POST.open, POST.close + 1000);
        return OWNER_ACCOUNT_SESSION_COOKIE + '=' + session;
      });
      c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES ('a',?,'claimed',?)", id, POST.open);
      expect((await get()).status).toBe(401);
      expect((await get(a)).status).toBe(403);
      for (const account of ['a','b']) c.db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', account, account, POST.open);
      const bot = t.bot(name, { id });
      const post = (op: string) => bot.act({ type: 'xmas_post', op });
      bot.go(POST.square);
      const take = bot.act(post('look').next[0]);
      expect(await (await get(a)).json()).toMatchObject({ state: 'taken', card: null });
      const travel = bot.act(take.next[0]).next[0];
      expect(travel.to).toBe(take.letter.station);
      bot.go(travel.to);
      bot.act(post('deliver').next[1]);
      bot.go(POST.square);
      post('light');
      const text = '一封不会寄错的信';
      bot.act({ type: 'xmas_post', op: 'card', text });
      t.clock.t = POST.close + 1;
      expect((await get(b)).status).toBe(404);
      const res = await get(a);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(await res.json()).toMatchObject({ state: 'sent', card: { text, untrusted: true } });
      c.db.run("UPDATE owner_account_bots SET account_id='b' WHERE identity_id=?", id);
      expect((await get(a)).status).toBe(404);
      const other = await (await get(b)).json();
      expect(other).toMatchObject({ state: 'lit', card: null });
      expect(JSON.stringify(other)).not.toContain(text);
    } finally {
      unmount();
      server.closeAllConnections();
      server.close();
      c.close();
    }
  });
}
