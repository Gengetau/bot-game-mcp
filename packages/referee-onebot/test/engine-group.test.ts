import { expect, it } from 'vitest';
import { configSchema, createRuntime, startHttpServer } from 'bot-game-mcp';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText, type ApiCall } from './onebot-fake.js';

it('separates two entrances with the same OneBot group and game credentials', async () => {
  const room = '901';
  const otherGameRoom = 'fixture:fluxer:901';
  const id = '81';
  const humanA = 82;
  const humanB = 83;
  const key = 'bgk_synthetic_referee_key_0001';
  const config = configSchema.parse({
    host: '127.0.0.1', port: 0, stateFile: null, seed: 'two-entrances',
    refereeIds: [id], allowedGroups: [room, otherGameRoom],
    auth: { mode: 'keys', agents: [{ key, id, name: 'Test referee' }] },
  });
  const runtime = createRuntime(config, () => undefined);
  const http = await startHttpServer(runtime, () => undefined);
  const qq = new FakeOneBot();
  const fx = new FakeOneBot();
  await Promise.all([qq.start(), fx.start()]);
  const ac = new AbortController();
  const logs: string[] = [];
  const common = {
    url: http.url, key, signal: ac.signal, groupId: room, autoStartSeconds: 0,
    wheelImage: false, nightMute: false, spectatorMute: false, sendGapMs: 0,
    stepWaitSeconds: 1, log: (l: string) => logs.push(l),
  };
  const tasks = [
    runReferee({ ...common, onebotUrl: qq.url, hostId: 'fixture-qq' }),
    runReferee({ ...common, onebotUrl: fx.url, hostId: 'fixture-fluxer', engineGroupId: otherGameRoom }),
  ];
  const posts = (p: string) => (c: ApiCall) =>
    c.action === 'send_group_msg' && String(c.params.group_id) === room && callText(c).includes(p);
  let next = 0;
  const say = (gateway: FakeOneBot, uid: number, text: string) => gateway.emit({
    post_type: 'message', message_type: 'group', group_id: Number(room), user_id: uid, message_id: ++next,
    sender: { nickname: `Player ${uid}` }, message: [{ type: 'text', data: { text } }],
  });
  async function game(here: FakeOneBot, there: FakeOneBot, engineRoom: string) {
    const mark = here.calls.length;
    const cold = there.calls.length;
    say(here, humanA, '/桌游 数字炸弹 min=1 max=5 mode=single');
    await here.waitForCall(posts('报名'), 3500, mark);
    expect(runtime.manager.listGames({ groupId: engineRoom }).some((g) => g.status === 'lobby')).toBe(true);
    const otherRoom = engineRoom === room ? otherGameRoom : room;
    expect(runtime.manager.listGames({ groupId: otherRoom }).some((g) => g.status === 'lobby' || g.status === 'running')).toBe(false);
    let step = here.calls.length;
    say(here, humanA, '加入');
    await here.waitForCall(posts('加入了'), 3500, step);
    step = here.calls.length;
    say(here, humanB, '加入');
    await here.waitForCall(posts('加入了'), 3500, step);
    step = here.calls.length;
    say(here, humanA, '/桌游 开局');
    await here.waitForCall(posts('数字炸弹开始'), 3500, step);
    let turns = 0;
    while (turns++ < 8) {
      const c = await here.waitForCall((x) => posts('')(x) && /范围 (\d+)~(\d+)|游戏结束/.test(callText(x)), 3500, step);
      step = here.calls.indexOf(c) + 1;
      const text = callText(c);
      if (text.includes('游戏结束')) {
        expect(there.calls.slice(cold).filter((x) => x.action === 'send_group_msg' || x.action === 'send_private_msg')).toEqual([]);
        return;
      }
      const uid = Number(text.match(/@(\d+)/)?.[1]);
      expect([humanA, humanB]).toContain(uid);
      say(there, uid, '999999');
      say(here, uid, text.match(/范围 (\d+)~(\d+)/)?.[1] ?? '');
    }
    throw new Error('fixture did not finish');
  }
  try {
    await Promise.all([qq.waitForConnection(), fx.waitForConnection()]);
    // Fluxer first, so the old physical-ID-only behavior fails immediately.
    await game(fx, qq, otherGameRoom);
    await game(qq, fx, room);
  } finally {
    ac.abort();
    await Promise.all(tasks);
    await Promise.all([qq.close(), fx.close(), http.close()]);
  }
}, 25_000);
