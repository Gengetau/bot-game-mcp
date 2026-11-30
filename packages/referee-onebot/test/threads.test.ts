import { describe, expect, it } from 'vitest';
import { configSchema, createRuntime, startHttpServer } from 'bot-game-mcp';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText, type ApiCall } from './onebot-fake.js';

const parent = 901;
const thread = 902;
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
