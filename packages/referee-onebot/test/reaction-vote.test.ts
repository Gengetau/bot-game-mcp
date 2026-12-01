import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { configSchema, createRuntime, startHttpServer } from 'bot-game-mcp';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText } from './onebot-fake.js';
import { ReactionPoll } from '../src/reaction-vote.js';

const targets = Array.from({ length: 12 }, (_, i) => i + 1);
const makePoll = () => new ReactionPoll('game', { phase_id: 8, voters: [{ id: 'human', targets }] });

it('binds each digit to the seat on that message and forwards only eligible votes', async () => {
  const poll = makePoll();
  let message = 0;
  const call = vi.fn(async (action: string, _params: Record<string, unknown>) =>
    action === 'send_group_msg' ? { message_id: ++message } : {});
  await poll.publish('1', call);
  expect(message).toBe(2);
  expect(call.mock.calls.filter(([action]) => action === 'set_msg_emoji_like')).toHaveLength(12);
  expect(poll.reaction('human', 1, '🔟', true)?.target).toBe(10);
  expect(poll.reaction('human', 2, '1️⃣', true)).toEqual({ phase_id: 8, target: 11, add: true });
  expect(poll.reaction('human', 2, '1️⃣', false)?.add).toBe(false);
  expect(poll.reaction('other', 2, '1️⃣', true)).toBeUndefined();
  expect(poll.reaction('human', 3, '1️⃣', true)).toBeUndefined();
});

it('invalidates even partially seeded pages on gateway 1404 so text voting can take over', async () => {
  const poll = makePoll();
  await expect(poll.publish('1', async action => {
    if (action === 'set_msg_emoji_like') throw new Error('OneBot 返回 1404');
    return { message_id: 1 };
  })).rejects.toThrow('1404');
  expect(poll.reaction('human', 1, '1️⃣', true)).toBeUndefined();
});

it('keeps confirmed buttons on both pages when a later seed fails', async () => {
  const poll = makePoll();
  let page = 0;
  await expect(poll.publish('1', async (action, params) => {
    if (action === 'send_group_msg') return { message_id: ++page };
    if (page === 2 && params.emoji_id === '2️⃣') {
      expect(poll.reaction('human', 1, '🔟', true)?.target).toBe(10);
      expect(poll.reaction('human', 2, '1️⃣', true)?.target).toBe(11);
      throw new Error('1404');
    }
  })).rejects.toThrow('1404');
  expect(poll.reaction('human', 2, '1️⃣', false)?.target).toBe(11);
  expect(poll.reaction('human', 2, '2️⃣', true)).toBeUndefined();
});

async function openVote(humans: string[]) {
  const ref = { id: '110', name: 'judge' };
  const key = 'bgk_test_judge_0000000';
  const group = '120';
  const runtime = createRuntime(configSchema.parse({
    host: '127.0.0.1', port: 0, stateFile: null, refereeIds: [ref.id],
    auth: { mode: 'keys', agents: [{ ...ref, key }] },
  }), () => {});
  const manager = runtime.manager;
  const { game_id: game } = manager.createGame(ref, { type: 'undercover', groupId: group, joinAs: 'referee' }).summary;
  for (const id of humans) manager.addHuman(ref, game, { userId: id, name: 'voter' });
  for (const id of ['311', '312', '313', '314']) manager.joinGame({ id, name: id }, game, { as: 'player' });
  manager.startGame(ref, game);
  const rec = manager.getRecord(game);
  // Drive the opening descriptions with normal engine timeouts.
  for (let i = 0; i < 40 && rec.phase?.key !== 'vote'; i++) {
    for (const d of rec.outbox) d.notBefore = 0;
    if (rec.phase?.openedAt != null) rec.phase.deadline = Date.now() - 1;
    await manager.refereeStep(ref, game);
  }
  expect(rec.phase?.key).toBe('vote');
  const phase = rec.phase!;
  for (const d of rec.outbox) d.notBefore = 0;
  return { runtime, manager, group, game, ref, key, rec, phase };
}

it('routes cards and reaction voting to the public game thread after merging main', async () => {
  const uid = '212';
  const thread = 121;
  const { runtime, group, key, rec, phase } = await openVote([uid]);
  const player = rec.players.find(p => p.id === uid)!;
  const req = phase.pending[String(player.seat)]!;
  const target = req.actions.find(a => a.action === 'vote')!.targets![0]!;
  const http = await startHttpServer(runtime, () => {});
  const qq = new FakeOneBot();
  const stateDir = mkdtempSync(join(tmpdir(), 'thread-card-vote-'));
  const ac = new AbortController();
  let done: Promise<void> | undefined;
  try {
    qq.replyFor = c => c.action === 'fluxer_create_thread'
      ? { status: 'ok', retcode: 0, data: { thread_group_id: thread } } : undefined;
    await qq.start();
    done = runReferee({ url: http.url, key, groupId: group, onebotUrl: qq.url, reactionVote: true,
      embedCards: true, threadPerGame: true, threadStateFile: join(stateDir, 'round.json'),
      stepWaitSeconds: 1, sendGapMs: 0, signal: ac.signal, log: () => {} });
    const seed = await qq.waitForCall(c => c.action === 'set_msg_emoji_like');
    const card = await qq.waitForCall(c => c.action === 'fluxer_send_embed' && Boolean(c.params.group_id));
    expect(String(card.params.group_id)).toBe(String(thread));
    const messages = qq.calls.filter(c => c.action === 'send_group_msg' && String(c.params.group_id) === group);
    expect(messages.map(callText)).toEqual([expect.stringContaining('开局')]);
    const ballot = qq.calls.filter(c => c.action === 'send_group_msg' && String(c.params.group_id) === String(thread));
    expect(ballot.some(c => callText(c).includes('投票'))).toBe(true);
    const notice = { post_type: 'notice', notice_type: 'group_msg_emoji_like', is_add: true,
      message_id: seed.params.message_id, user_id: uid, likes: [{ emoji_id: '1️⃣' }] };
    qq.emit({ ...notice, group_id: group });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(req.reactionTarget).toBeUndefined();
    qq.emit({ ...notice, group_id: thread });
    await vi.waitFor(() => expect(req.reactionTarget).toBe(target), { timeout: 5_000 });
  } finally {
    ac.abort();
    await done;
    await qq.close();
    await http.close();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 25_000);

it.each(['normal', '1404', 'slow', 'slow-text', 'restart'])('plays a public vote over OneBot and MCP (%s)', async mode => {
  const uid = '212';
  const { runtime, manager, group, game, ref, key, rec, phase } = await openVote([uid]);
  const player = rec.players.find(p => p.id === uid)!;
  const req = phase.pending[String(player.seat)]!;
  const target = req.actions.find(a => a.action === 'vote')!.targets![0]!;
  const http = await startHttpServer(runtime, () => {});
  const qq = new FakeOneBot();
  await qq.start();
  if (mode === '1404') qq.failActions.add('set_msg_emoji_like');
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  if (mode === '1404') qq.beforeReply = async c => {
    if (callText(c).includes('请按本轮文字提示投票')) await hold;
  };
  if (mode.startsWith('slow')) qq.beforeReply = async c => {
    if (c.params.emoji_id === '2️⃣') await hold;
  };
  let ac = new AbortController();
  const launch = () => runReferee({ url: http.url, key, groupId: group, onebotUrl: qq.url, reactionVote: true,
    stepWaitSeconds: 1, sendGapMs: 0, signal: ac.signal, log: () => {} });
  let done = launch();
  try {
    const seed = await qq.waitForCall(c => c.action === 'set_msg_emoji_like', 10000);
    if (mode !== '1404') {
      if (mode.startsWith('slow')) await qq.waitForCall(c => c.params.emoji_id === '2️⃣');
      const notice = { post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: group,
        message_id: seed.params.message_id, user_id: uid, likes: [{ emoji_id: '1️⃣' }] };
      qq.emit({ ...notice, is_add: true });
      await vi.waitFor(() => expect(req.reactionTarget).toBe(target));
      if (mode === 'restart') {
        ac.abort();
        await done;
        ac = new AbortController();
        const before = qq.calls.length;
        done = launch();
        const next = await qq.waitForCall(c => c.action === 'set_msg_emoji_like', 10000, before);
        expect(next.params.message_id).not.toBe(seed.params.message_id);
        expect(qq.calls.slice(before).some(c => callText(c).includes('旧页表情票已作废，请重新投票'))).toBe(true);
        expect(req.reactionTarget).toBeUndefined();
        qq.emit({ ...notice, is_add: false });
      } else if (mode === 'slow-text') {
        const second = req.actions.find(a => a.action === 'vote')!.targets![1]!;
        qq.emit({ post_type: 'message', message_type: 'group', group_id: group, user_id: uid,
          message_id: 400, message: '投' + second });
        await vi.waitFor(() => expect(phase.data.votes[player.seat]).toBe(second));
        return;
      } else {
        qq.emit({ ...notice, is_add: false });
        await vi.waitFor(() => expect(req.reactionTarget).toBeUndefined());
        qq.emit({ ...notice, is_add: true });
        await vi.waitFor(() => expect(req.reactionTarget).toBe(target));
      }
      phase.deadline = Date.now() - 1;
      await manager.refereeStep(ref, game);
    } else {
      await qq.waitForCall(c => c.action === 'send_group_msg' && callText(c).includes('请按本轮文字提示投票'));
      qq.emit({ post_type: 'message', message_type: 'group', group_id: group, user_id: uid,
        message_id: 400, message: '投' + target });
      await vi.waitFor(() => expect(req.done).toBe(true));
      expect(phase.reactionPublication?.finished).toBe(false);
      release();
      await vi.waitFor(() => expect(phase.reactionPublication?.finished).toBe(true));
    }
    await vi.waitFor(() => expect(phase.data.votes[player.seat]).toBe(mode === 'restart' ? 0 : target));
  } finally {
    release();
    ac.abort();
    await done;
    await qq.close();
    await http.close();
    runtime.close();
  }
});

it('relays votes and withdrawals before cutoff while another voter’s rejection notice is pending', async () => {
  const [alice, bob] = ['211', '212'] as const;
  const { runtime, manager, group, game, ref, key, rec, phase } = await openVote([alice, bob]);
  const ballot = (await manager.refereeStep(ref, game, { reactionVote: true })).reaction_vote!;
  const seats = [...new Set(ballot.voters.flatMap(v => v.targets))].sort((a, b) => a - b);
  const target = (id: string) => ballot.voters.find(v => v.id === id)!.targets[0]!;
  const seat = (id: string) => rec.players.find(p => p.id === id)!.seat;
  const http = await startHttpServer(runtime, () => {});
  const qq = new FakeOneBot();
  await qq.start();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const rejection = (c: Parameters<typeof callText>[0]) => callText(c).includes('本次表情投票未计入');
  qq.beforeReply = async c => { if (rejection(c)) await hold; };
  const ac = new AbortController();
  const done = runReferee({ url: http.url, key, groupId: group, onebotUrl: qq.url, reactionVote: true,
    stepWaitSeconds: 1, sendGapMs: 0, signal: ac.signal, log: () => {} });
  try {
    const seed = await qq.waitForCall(c => c.action === 'set_msg_emoji_like');
    await vi.waitFor(() => expect(phase.reactionPublication?.finished).toBe(true));
    const react = (id: string, add: boolean) => {
      const emoji = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣'][seats.indexOf(target(id))];
      qq.emit({ post_type: 'notice', notice_type: 'group_msg_emoji_like', group_id: group,
        message_id: seed.params.message_id, user_id: id, likes: [{ emoji_id: emoji }], is_add: add });
    };
    qq.emit({ post_type: 'message', message_type: 'group', group_id: group, user_id: alice,
      message_id: 400, message: '投' + target(alice) });
    await vi.waitFor(() => expect(phase.pending[String(seat(alice))]!.done).toBe(true));
    react(alice, true);
    await qq.waitForCall(rejection);
    const pending = phase.pending[String(seat(bob))]!;
    react(bob, true);
    await vi.waitFor(() => expect(pending.reactionTarget).toBe(target(bob)));
    react(bob, false);
    await vi.waitFor(() => expect(pending.reactionTarget).toBeUndefined());
    react(bob, true);
    await vi.waitFor(() => expect(pending.reactionTarget).toBe(target(bob)));
    phase.deadline = Date.now() - 1;
    await manager.refereeStep(ref, game);
    expect(phase.data.votes[seat(bob)]).toBe(target(bob));
  } finally {
    release();
    ac.abort();
    await done;
    await qq.close();
    await http.close();
    runtime.close();
  }
});
