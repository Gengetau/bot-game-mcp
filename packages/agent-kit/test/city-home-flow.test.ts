import { createHash } from 'node:crypto';
import { city, createRuntime, loadConfig, startHttpServer, type HttpHandle } from 'bot-game-mcp';
import { expect, it, vi } from 'vitest';
import { answerAtHome } from '../examples/home-reply.js';
import { CityClient, CityRunner, type CityHomeMailContext, type CityTripView } from '../src/index.js';

it('主人在空屋移动沙发并留言，住户到家才私下回答，在家交谈复用原长轮询', async () => {
  const cfg = loadConfig(undefined, { BOTGAME_HOST: '127.0.0.1', BOTGAME_PORT: '0' });
  cfg.stateFile = cfg.settingsFile = null;
  cfg.city.enabled = cfg.city.dedicatedMcp = true;
  cfg.city.dbFile = ':memory:';
  cfg.city.weather = false;
  cfg.city.ownerPage.enabled = cfg.city.ownerAccounts.enabled = true;
  cfg.city.ownerPage.home = { view: true, layout: true, mail: true };
  cfg.city.capabilityRegistry.enabled = cfg.city.housing.enabled = true;
  const key = 'bgk_test_home_0123456789abcdef';
  cfg.auth = {
    mode: 'keys', adminKeys: [], issuedKeysFile: null, invitesFile: null,
    agents: [{ key, id: '8101', name: '青羽', scope: 'city' }],
  };
  const rt = createRuntime(cfg, () => {});
  const c = rt.city!;
  const runner = new CityRunner({ decideOnStart: false, minIntervalMs: 0 });
  let http: HttpHandle | undefined;
  let bot: CityClient | undefined;
  try {
    await vi.waitFor(() => expect(c.status).toBe('running'));
    const now = c.now();
    // Only the verified owner session and bond are seeded. Both sides drive the same city server over real HTTP and MCP.
    c.commit(() => {
      c.db.run(
        `INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at)
         VALUES ('a','owner','owner','unused','test',?,?)`, now, now,
      );
      c.db.run("INSERT INTO owner_emails(account_id,email,verified_at) VALUES ('a','a@example.test',?)", now);
      c.db.run(
        "INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,'a',?,?)",
        createHash('sha256').update('session-a').digest('hex'), now, now + 86_400_000,
      );
      c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES ('a','8101','claimed',?)", now);
    });
    http = await startHttpServer(rt, () => {});
    const origin = new URL(http.url).origin;
    const owner = async (path = '', body?: object) => {
      const r = await fetch(origin + '/city/api/owner/account/bots/8101/home' + path, {
        headers: { cookie: city.OWNER_ACCOUNT_SESSION_COOKIE + '=session-a', origin, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      const result = await r.json();
      expect(r.status, JSON.stringify(result)).toBe(200);
      return result;
    };
    bot = await CityClient.connect({ url: origin + '/mcp/city', key, clientId: 'home-test' });
    const { control: { epoch }, resident_id } = await bot.enterWorld({ entry: 'ryokogai:station' });
    await bot.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
    const { revision, mail_enabled } = await bot.homePreferences(epoch);
    expect(mail_enabled).toBe(false);
    await bot.updateHomePreferences(epoch, { base_revision: revision, mail_enabled: true });
    const empty = await owner() as { scope: string };
    expect(empty).toMatchObject({ state: 'away', actor: null });
    const scope = empty.scope;
    const items = [['sofa', 2, 1, 0]];
    await owner('/layout', { scope, request_id: 'layout-001', base_version: 0, items });
    const body = '新沙发的位置怎么样？';
    await owner('/mail', { scope, request_id: 'note-001', kind: 'note', body });
    const { trip } = await bot.act({ type: 'go_home' });
    expect(await owner()).toMatchObject({ state: 'returning', actor: null });
    const seen: CityHomeMailContext[] = [];
    const decide = vi.fn(() => null);
    runner.add({
      city: bot, decide,
      onHomeMail(ctx) {
        seen.push(ctx);
        return answerAtHome(ctx);
      },
    });
    const waiting = () => vi.waitFor(() => expect(c.hasRealtimeWaiter(resident_id)).toBe(true), { timeout: 3000 });
    await waiting();
    expect(seen).toHaveLength(0);
    expect(await owner('/mail')).toMatchObject({ messages: [{ read_at_ms: null }] });
    // Only advance the city clock; the real trip job triggers the arrival.
    vi.spyOn(c, 'now').mockReturnValue((trip as CityTripView).ends_at_ms!);
    c.runDue();
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 3000 });
    await waiting();
    expect(seen[0]).toMatchObject({ message: { body, untrusted: true }, room: { version: 1, items } });
    expect(await owner('/mail')).toMatchObject({
      messages: [{ read_at_ms: expect.any(Number), reply: { body: expect.stringContaining('沙发挨着窗户') } }],
    });
    await owner('/mail', { scope, request_id: 'talk-001', kind: 'talk', body: '不用回，累了就先歇一会儿。' });
    await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 3000 });
    await waiting();
    expect(await owner('/mail')).toMatchObject({
      messages: [{ read_at_ms: expect.any(Number), reply: null }, { body }],
    });
    await owner('/mail', { scope, request_id: 'talk-read-001', kind: 'talk', activity: 'read', body: '陪我去书房读书吧。' });
    await vi.waitFor(() => expect(seen).toHaveLength(3), { timeout: 3000 });
    await waiting();
    expect(seen[2]?.message).toMatchObject({ activity: 'read', can_accept: true, invite_until_ms: expect.any(Number) });
    expect(await owner('/mail')).toMatchObject({
      messages: [{ activity: 'read', reply: { activity_accepted: true } }, { reply: null }, { body }],
    });
    expect(await owner()).toMatchObject({ actor: { pose: 'read', room_id: 'study', until_ms: expect.any(Number) } });
    const { rooms } = await owner('/rooms') as { rooms: { id: string; items: unknown[] }[] };
    const occupied = (id: string) => ({ room_id: id, items: rooms.find(room => room.id === id)!.items });
    expect((await bot.homeInbox(epoch)).room).toMatchObject(occupied('study'));
    expect(await bot.setHomeActivity(epoch, 'sleep')).toMatchObject({ activity: 'sleep', replayed: false });
    expect(await owner()).toMatchObject({ actor: { pose: 'sleep', room_id: 'bedroom' } });
    expect((await bot.homeInbox(epoch)).room).toMatchObject(occupied('bedroom'));
    expect(await bot.setHomeActivity(epoch, 'idle')).toMatchObject({ activity: 'idle', until_ms: null });
    expect(await owner()).toMatchObject({ actor: { pose: 'idle' } });
    expect(JSON.stringify([decide.mock.calls, await bot.view()])).not.toMatch(/新沙发|沙发挨着窗户|先歇一会儿|书房读书|书房的灯/);
  } finally {
    await runner.stop();
    await bot?.close();
    await http?.close();
    rt.close();
  }
}, 15_000);
