import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { configSchema, createRuntime, startHttpServer } from 'bot-game-mcp';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText, type ApiCall } from './onebot-fake.js';

const parent = 901;
const thread = 902;
const engineGroup = 'test:fluxer:901';
const ref = '81';
const human = 82;
const other = 83;
const key = 'bgk_synthetic_referee_key_0001';

describe('thread-per-game with the engine and a synthetic gateway', () => {
  it.each([0, 1403, 1404, -1])('runs a complete game (thread capability %s)', async (capability) => {
    const config = configSchema.parse({
      host: '127.0.0.1', port: 0, stateFile: null, seed: 'thread-fixture',
      refereeIds: [ref],
      auth: { mode: 'keys', agents: [{ key, id: ref, name: 'Test referee' }] },
    });
    const http = await startHttpServer(createRuntime(config, () => undefined), () => undefined);
    const gateway = new FakeOneBot();
    gateway.replyFor = ({ action }) => action !== 'fluxer_create_thread' ? undefined
      : capability > 0 ? { status: 'failed', retcode: capability }
      : { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
    await gateway.start();
    const ac = new AbortController();
    const logs: string[] = [];
    const stop = runReferee({
      url: http.url, key, onebotUrl: gateway.url, groupId: String(parent),
      engineGroupId: capability === 0 ? engineGroup : undefined,
      signal: ac.signal, admins: [String(human)], stepWaitSeconds: 1,
      sendGapMs: 0, autoStartSeconds: 0, wheelImage: false,
      nightMute: false, spectatorMute: false, threadPerGame: capability >= 0,
      log: (value) => logs.push(value),
    });
    let seq = 0;
    const say = (uid: number, group: number, text: string) => gateway.emit({
      post_type: 'message', message_type: 'group', group_id: group, user_id: uid,
      message_id: ++seq, sender: { nickname: `Player ${uid}` },
      message: [{ type: 'text', data: { text } }],
    });
    const group = (id: number, contains: string) =>
      (c: ApiCall) => c.action === 'send_group_msg' && c.params.group_id === id && callText(c).includes(contains);
    const active = capability === 0 ? thread : parent;
    try {
      await gateway.waitForConnection();
      say(human, parent, '/桌游 数字炸弹 min=1 max=5 mode=single');
      await gateway.waitForCall(group(parent, '报名'));
      let mark = gateway.calls.length;
      say(human, parent, '加入');
      await gateway.waitForCall(group(parent, '加入了'), 8_000, mark);
      mark = gateway.calls.length;
      say(other, parent, '加入');
      await gateway.waitForCall(group(parent, '加入了'), 8_000, mark);
      mark = gateway.calls.length;
      say(human, parent, '/桌游 开局');
      await gateway.waitForCall(group(active, '数字炸弹开始'), 10_000, mark);

      let seen = mark;
      let turns = 0;
      while (turns < 8) {
        const call = await gateway.waitForCall((c) => c.action === 'send_group_msg'
          && c.params.group_id === active && /范围 (\d+)~(\d+)|游戏结束/.test(callText(c)), 10_000, seen);
        seen = gateway.calls.indexOf(call) + 1;
        const text = callText(call);
        if (text.includes('游戏结束')) break;
        const uid = Number(text.match(/@(\d+)/)?.[1]);
        expect([human, other]).toContain(uid);
        const guess = text.match(/范围 (\d+)~(\d+)/)?.[1]!;
        if (capability === 0) say(uid, parent, guess);
        say(uid, active, guess);
        turns += 1;
      }
      expect(turns).toBeGreaterThan(0);
      if (capability === 0) {
        const created = gateway.calls.filter((c) => c.action === 'fluxer_create_thread');
        expect(created).toHaveLength(1);
        expect(created[0]?.params).toMatchObject({ group_id: parent, private: false });
        const archived = await gateway.waitForCall((c) => c.action === 'fluxer_archive_thread');
        expect(archived.params).toEqual({ thread_group_id: thread, locked: true });
        const parentPosts = gateway.calls.slice(mark).filter(group(parent, '')).map(callText);
        expect(parentPosts).toHaveLength(2);
        expect(parentPosts[0]).toContain(created[0]?.params.name);
        expect(parentPosts[1]).toContain(created[0]?.params.name);
        expect(parentPosts[1]).toContain('获胜方');
      } else {
        expect(gateway.calls.filter((c) => c.action === 'fluxer_create_thread')).toHaveLength(capability < 0 ? 0 : 1);
        expect(gateway.calls.some((c) => c.action === 'fluxer_archive_thread')).toBe(false);
        if (capability > 0) expect(logs.join('\n')).toContain(`话题串不可用（${capability}）`);
      }
    } finally {
      ac.abort();
      await stop;
      await gateway.close();
      await http.close();
    }
  }, 40_000);
});

async function fixture() {
  const cfg = configSchema.parse({
    host: '127.0.0.1', port: 0, stateFile: null, seed: 'thread-recovery-fixture',
    refereeIds: [ref], auth: { mode: 'keys', agents: [{ key, id: ref, name: 'Test referee' }] },
  });
  const runtime = createRuntime(cfg, () => undefined);
  const http = await startHttpServer(runtime, () => undefined);
  const gateway = new FakeOneBot();
  await gateway.start();
  const directory = mkdtempSync(join(tmpdir(), 'thread-journal-'));
  const state = join(directory, 'round.json');
  const actor = { id: ref, name: 'Test referee' };
  const { summary } = runtime.manager.createGame(actor, {
    type: 'number_bomb', groupId: engineGroup, joinAs: 'referee',
    options: { min: 1, max: 5, mode: 'single' },
  });
  for (const uid of [human, other]) runtime.manager.addHuman(actor, summary.game_id, { userId: String(uid), name: 'Player ' + uid });
  runtime.manager.startGame(actor, summary.game_id);
  let ac: AbortController | undefined;
  let running: Promise<void> | undefined;
  const logs: string[] = [];
  const load = () => JSON.parse(readFileSync(state, 'utf8'));
  let seq = 0;
  return {
    gateway, runtime, logs, load,
    state, game: summary.game_id,
    async start() {
      ac = new AbortController();
      running = runReferee({
        url: http.url, key, onebotUrl: gateway.url, groupId: String(parent),
        signal: ac.signal, engineGroupId: engineGroup, stepWaitSeconds: 1, sendGapMs: 0, autoStartSeconds: 0,
        wheelImage: false, nightMute: false, spectatorMute: false, threadPerGame: true,
        threadStateFile: state, log: (line) => logs.push(line),
      });
      await gateway.waitForConnection();
    },
    async stop() {
      ac?.abort();
      await running;
      await vi.waitFor(() => expect(gateway.connections).toBe(0));
    },
    async close() {
      try { await this.stop(); }
      finally {
        await gateway.close();
        await http.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
    say(uid: number, group: number, text: string) {
      gateway.emit({
        post_type: 'message', message_type: 'group', group_id: group, user_id: uid,
        message_id: ++seq, sender: { nickname: 'Player ' + uid },
        message: [{ type: 'text', data: { text } }],
      });
    },
  };
}
const groupPost = (group: number, phrase: string) =>
  (c: ApiCall) => c.action === 'send_group_msg' && c.params.group_id === group && callText(c).includes(phrase);
const create = (c: ApiCall) => c.action === 'fluxer_create_thread';
const archive = (c: ApiCall) => c.action === 'fluxer_archive_thread';

it.each([0, 1403])('keeps moderation inside an actual thread, preserving parent fallback (%i)', async (capability) => {
  const config = configSchema.parse({
    host: '127.0.0.1', port: 0, stateFile: null, seed: 'thread-moderation',
    refereeIds: [ref], auth: { mode: 'keys', agents: [{ key, id: ref, name: 'Test referee' }] },
  });
  const runtime = createRuntime(config, () => undefined);
  const http = await startHttpServer(runtime, () => undefined);
  const gateway = new FakeOneBot();
  const directory = mkdtempSync(join(tmpdir(), 'thread-moderation-'));
  const ac = new AbortController();
  let running: Promise<void> | undefined;
  try {
    const actor = { id: ref, name: 'Test referee' };
    const { summary } = runtime.manager.createGame(actor, {
      type: 'werewolf', groupId: engineGroup, joinAs: 'referee', options: { night_timeout_s: 60 },
    });
    for (const uid of [human, other, 85, 86]) {
      runtime.manager.addHuman(actor, summary.game_id, { userId: String(uid), name: 'Human ' + uid });
    }
    const nightPlayer = 87;
    for (const uid of [nightPlayer, 88]) {
      runtime.manager.joinGame({ id: String(uid), name: 'Agent ' + uid }, summary.game_id, { as: 'player' });
    }
    runtime.manager.startGame(actor, summary.game_id);
    const spectator = 84;
    const active = capability === 0 ? thread : parent;
    gateway.replyFor = (call) => !create(call) ? undefined : capability
      ? { status: 'failed', retcode: capability }
      : { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
    await gateway.start();
    const logs: string[] = [];
    running = runReferee({
      url: http.url, key, onebotUrl: gateway.url, groupId: String(parent), engineGroupId: engineGroup,
      signal: ac.signal, stepWaitSeconds: 1, sendGapMs: 0, wheelImage: false,
      quietGraceMs: 0, threadPerGame: true, threadStateFile: join(directory, 'round.json'),
      log: (line) => logs.push(line),
    });
    await gateway.waitForCall(groupPost(active, '天黑'), 10_000);
    await new Promise((resolve) => setTimeout(resolve, 200)); // allow the first delivery batch to drain
    const talk = (uid: number, mid: number, group: number) => gateway.emit({
      post_type: 'message', message_type: 'group', group_id: group, user_id: uid, message_id: mid,
      sender: { nickname: 'Fixture ' + uid }, message: [{ type: 'text', data: { text: '在这里说话' } }],
    });
    if (!capability) talk(spectator, 801, parent); // never moderate the parent during a threaded round
    talk(nightPlayer, 802, active);
    talk(spectator, 803, active);
    for (const mid of [802, 803]) {
      await gateway.waitForCall((c) => c.action === 'delete_msg' && c.params.message_id === mid);
    }
    await gateway.waitForCall(groupPost(active, '天黑后'));
    await gateway.waitForCall(groupPost(active, '没有参加本局'));
    runtime.manager.abortGame(actor, summary.game_id);
    await vi.waitFor(() => expect(logs.some((l) => l.includes('消息已全部发出'))).toBe(true), { timeout: 10_000 });
    const bans = gateway.calls.filter((c) => c.action === 'set_group_ban');
    if (!capability) {
      expect(bans).toEqual([]);
      expect(gateway.calls.some((c) => c.action === 'delete_msg' && c.params.message_id === 801)).toBe(false);
      expect(gateway.calls.filter(groupPost(parent, '没有参加本局'))).toEqual([]);
    } else {
      for (const uid of [nightPlayer, spectator]) {
        expect(bans.filter((c) => c.params.user_id === uid).map((c) => c.params)).toEqual([
          { group_id: parent, user_id: uid, duration: 3600 }, { group_id: parent, user_id: uid, duration: 0 },
        ]);
      }
    }
  } finally {
    ac.abort();
    await running;
    await gateway.close();
    await http.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

it.each(['1400', 'disconnect'])('does not advance the engine on unknown create (%s) or retry it after restart', async (kind) => {
  const f = await fixture();
  const step = vi.spyOn(f.runtime.manager, 'refereeStep');
  try {
    f.gateway.replyFor = (call) => {
      if (!create(call)) return undefined;
      if (kind === 'disconnect') f.gateway.disconnectClients();
      return { status: 'failed', retcode: 1400 };
    };
    await f.start();
    await vi.waitFor(() => expect(f.logs.join('\n')).toContain('话题串创建未确认'), { timeout: 5000 });
    expect(f.load()).toMatchObject({ game: f.game, route: 'pending', seq: 0 });
    expect(step).not.toHaveBeenCalled();
    expect(f.gateway.calls.filter(groupPost(parent, ''))).toEqual([]);
    await f.stop();
    await f.start();
    // Wait until the replacement process owns this same engine game.
    await vi.waitFor(() => expect(f.logs.filter((s) => s.includes('由本进程代行'))).toHaveLength(2));
    expect(f.gateway.calls.filter(create)).toHaveLength(1);
    expect(step).not.toHaveBeenCalled();
    expect(f.gateway.calls.filter(groupPost(parent, ''))).toEqual([]);
    await f.stop();
    // Simulate an operator verifying the original child with the gateway.
    writeFileSync(f.state, JSON.stringify({ ...f.load(), route: 'thread', group: String(thread) }));
    await f.start();
    await f.gateway.waitForCall(groupPost(thread, '数字炸弹开始'));
    expect(f.gateway.calls.filter(create)).toHaveLength(1);
    expect(step).toHaveBeenCalled();
  } finally { await f.close(); }
}, 25_000);

it('reuses a journaled thread after restart, scopes status to it, and archives only after actual final delivery', async () => {
  const f = await fixture();
  let allowFinal = false;
  let finalRejected = false;
  try {
    f.gateway.replyFor = (call) => {
      if (create(call)) return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
      if (groupPost(thread, '🏁 游戏结束！')(call) && !allowFinal) {
        finalRejected = true;
        return { status: 'failed', retcode: 1400 };
      }
      return undefined;
    };
    await f.start();
    const turn = await f.gateway.waitForCall(groupPost(thread, '范围 '));
    const uid = Number(callText(turn).match(/@(\d+)/)?.[1]);
    expect([human, other]).toContain(uid);
    await vi.waitFor(() => expect(f.load().seq).toBeGreaterThanOrEqual(2));
    await f.stop();
    const resumeMark = f.gateway.calls.length;
    await f.start();
    await vi.waitFor(() => expect(f.logs.filter((s) => s.includes('由本进程代行'))).toHaveLength(2));
    f.say(human, thread, '/桌游 状态');
    await f.gateway.waitForCall(groupPost(thread, '进行中'), 5000, resumeMark);
    expect(f.gateway.calls.slice(resumeMark).filter(groupPost(thread, '范围 '))).toHaveLength(0);
    expect(f.gateway.calls.filter(create)).toHaveLength(1);
    expect(f.gateway.calls.filter(groupPost(parent, '开局：'))).toHaveLength(1);
    // Choose a guaranteed terminal guess using this synthetic fixture's state.
    const fixtureState = f.runtime.manager.getRecord(f.game).state as { bomb: number };
    f.say(uid, thread, String(fixtureState.bomb));
    await vi.waitFor(() => expect(finalRejected).toBe(true), { timeout: 8000 });
    const afterFailedResult = f.gateway.calls.length;
    f.say(human, thread, '/桌游 状态');
    await f.gateway.waitForCall(groupPost(thread, '对局 ' + f.game), 5000, afterFailedResult);
    expect(f.gateway.calls.filter(archive)).toHaveLength(0);
    expect(f.gateway.calls.filter(groupPost(parent, ''))).toHaveLength(1);
    allowFinal = true;
    const final = await f.gateway.waitForCall(groupPost(thread, '🏁 游戏结束！'), 8000, afterFailedResult);
    const archived = await f.gateway.waitForCall(archive);
    expect(f.gateway.calls.indexOf(final)).toBeLessThan(f.gateway.calls.indexOf(archived));
    expect(f.gateway.calls.filter(groupPost(parent, '🏁 游戏结束！'))).toHaveLength(1);
    expect(f.gateway.calls.filter(groupPost(parent, ''))).toHaveLength(2);
  } catch (error) {
    console.error(f.logs, f.gateway.calls.map((c) => [c.action, c.params.group_id, callText(c)]));
    throw error;
  } finally { await f.close(); }
}, 30_000);

it('retries explicitly rejected parent notices and waits to archive until the result notice succeeds', async () => {
  const f = await fixture();
  const open = groupPost(parent, '🎲 开局：');
  const result = groupPost(parent, '🏁 游戏结束！');
  let allowOpen = false;
  let allowResult = false;
  try {
    f.gateway.replyFor = (call) => {
      if (create(call)) return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
      if ((open(call) && !allowOpen) || (result(call) && !allowResult)) return { status: 'failed', retcode: 1403 };
      return undefined;
    };
    await f.start();
    const refusedOpen = await f.gateway.waitForCall(open);
    await vi.waitFor(() => expect(f.logs.join('\n')).toContain('OneBot 返回 1403'));
    expect(f.load().announced).toBeUndefined();
    expect(f.gateway.calls.filter(groupPost(thread, '数字炸弹开始'))).toHaveLength(0);
    allowOpen = true;
    await f.gateway.waitForCall(open, 6000, f.gateway.calls.indexOf(refusedOpen) + 1);
    const turn = await f.gateway.waitForCall(groupPost(thread, '范围 '));
    expect(f.load().announced).toBe('sent');
    const uid = Number(callText(turn).match(/@(\d+)/)?.[1]);
    f.say(uid, thread, String(f.runtime.manager.getRecord(f.game).state.bomb));
    const refusedResult = await f.gateway.waitForCall(result);
    await vi.waitFor(() => expect(f.logs.filter((s) => s.includes('OneBot 返回 1403'))).toHaveLength(2));
    expect(f.load()).toMatchObject({ drained: true, announced: 'sent' });
    expect(f.load().resultAnnounced).toBeUndefined();
    expect(f.gateway.calls.filter(archive)).toHaveLength(0);
    await f.stop();
    allowResult = true;
    await f.start();
    const acknowledged = await f.gateway.waitForCall(result, 6000, f.gateway.calls.indexOf(refusedResult) + 1);
    const archived = await f.gateway.waitForCall(archive);
    expect(f.gateway.calls.indexOf(acknowledged)).toBeLessThan(f.gateway.calls.indexOf(archived));
    expect(f.gateway.calls.filter(open)).toHaveLength(2);
    expect(f.gateway.calls.filter(result)).toHaveLength(2);
  } finally { await f.close(); }
}, 25_000);

it.each([1503, 1400])('does not repeat ambiguous parent sends (%i) across restart', async (code) => {
  const f = await fixture();
  const open = groupPost(parent, '🎲 开局：');
  const result = groupPost(parent, '🏁 游戏结束！');
  try {
    f.gateway.replyFor = (call) => {
      if (create(call)) return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
      // Legacy generic errors and lost connections remain unknown, too.
      if (code === 1400 && open(call)) f.gateway.disconnectClients();
      if (open(call) || result(call)) return { status: 'failed', retcode: code };
      return undefined;
    };
    await f.start();
    const turn = await f.gateway.waitForCall(groupPost(thread, '范围 '));
    await vi.waitFor(() => expect(f.load().seq).toBeGreaterThanOrEqual(2));
    expect(f.load().announced).toBe('unknown');
    await f.stop();
    await f.start();
    await vi.waitFor(() => expect(f.logs.filter((s) => s.includes('由本进程代行'))).toHaveLength(2));
    const uid = Number(callText(turn).match(/@(\d+)/)?.[1]);
    f.say(uid, thread, String(f.runtime.manager.getRecord(f.game).state.bomb));
    await f.gateway.waitForCall(archive);
    expect(f.logs.filter((line) => line.includes('父频道公告发送结果未知'))).toHaveLength(2);
    expect(f.gateway.calls.filter(open)).toHaveLength(1);
    expect(f.gateway.calls.filter(result)).toHaveLength(1);
  } finally { await f.close(); }
}, 25_000);

it('drops a missing old journal entry and discovers the current game in the logical group', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.state, JSON.stringify({
      game: 'EXPIRED-GAME', route: 'pending', seq: 0,
    }));
    f.gateway.replyFor = (call) => create(call) ? { status: 'ok', retcode: 0, data: { thread_group_id: thread } } : undefined;
    const list = vi.spyOn(f.runtime.manager, 'listGames');
    await f.start();
    await f.gateway.waitForCall(groupPost(thread, '数字炸弹开始'));
    expect(list).toHaveBeenCalledWith({ groupId: engineGroup, includeFinished: true });
    expect(f.load()).toMatchObject({ game: f.game, group: String(thread), route: 'thread' });
    expect(f.logs.join('\n')).toContain('引擎已清理旧局');
    expect(f.gateway.calls.filter(create)).toHaveLength(1);
    const mark = f.gateway.calls.length;
    f.say(human, thread, '/桌游 状态');
    await f.gateway.waitForCall(groupPost(thread, '对局 ' + f.game), 5000, mark);
    expect(f.gateway.calls.filter(groupPost(parent, '没有对局'))).toHaveLength(0);
    expect(f.gateway.calls.filter(archive)).toHaveLength(0);
  } finally { await f.close(); }
}, 20_000);
