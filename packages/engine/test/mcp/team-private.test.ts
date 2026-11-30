import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it } from 'vitest';
import type { ActionInput, Identity, Player } from '../../src/core/types.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { REF, bot, human, pendingSeats, setup, startGame } from '../helpers.js';

const hostId = 'test-referee';
const secretChat = 'fixture night conversation';

async function connected(manager: ReturnType<typeof setup>['manager'], actor: Identity) {
  const key = 'synthetic-test-key-for-' + actor.id;
  const auth = new Authenticator({ mode: 'keys', adminKeys: [], agents: [{ ...actor, key }] }, manager);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const identity = auth.identityFromKey(key);
  if (!identity) throw new Error('fixture identity missing');
  const server = createMcpServer({ manager, auth, version: 'test' }, { identity, fixed: true, transport: 'memory' });
  const client = new Client({ name: 'test-team-private', version: '1.0.0' });
  await server.connect(b);
  await client.connect(a);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text: string }[])[0]!.text;
  if (res.isError) throw new Error(text);
  return JSON.parse(text);
}

it('gives only the current referee a live wolf roster and distinct team-only delivery metadata', async () => {
  const { manager, clock } = setup('team-private');
  const observer = bot('observer');
  const agent = bot(7);
  const { summary } = manager.createGame(REF, {
    type: 'werewolf', groupId: '1', joinAs: 'referee',
    options: {
      roles: { werewolf: 2, wolf_king: 1, seer: 1, villager: 4 },
      night_min_s: 0, sheriff: false, claim_phase: false, self_explode: true, win_mode: 'all',
    },
  });
  const gid = summary.game_id;
  manager.joinGame(agent, gid);
  for (let i = 1; i <= 7; i++) manager.addHuman(REF, gid, human(i));
  manager.offerReferee(REF, gid, hostId);
  manager.startGame(REF, gid);
  const rec = manager.getRecord(gid);
  const role = (p: Player) => rec.state.roles[String(p.seat)];
  const wolves = rec.players.filter((p) => role(p) === 'werewolf' || role(p) === 'wolf_king');
  const seer = rec.players.find((p) => role(p) === 'seer')!;
  const sender = wolves.find((p) => p.kind === 'agent') ?? wolves[0]!;
  const mates = wolves.filter((p) => p !== sender && p.kind === 'human');
  expect(mates).toHaveLength(2);
  expect(seer.kind).toBe('human');
  const clients = [await connected(manager, REF), await connected(manager, agent), await connected(manager, observer)] as const;
  const [ref, player, spectator] = clients;
  const step = (fmt = 'onebot', since?: number) =>
    call(ref, 'referee_step', { game_id: gid, host_id: hostId, format: fmt, ...(since === undefined ? {} : { since_seq: since }) });
  const act = (p: Player, action: ActionInput) => p.kind === 'human'
    ? manager.relayHumanMessage(REF, gid, { userId: p.id, text: '', channel: 'private', action, hostId })
    : manager.act({ id: p.id, name: p.name }, gid, action);
  const members = (ps: Player[]) => ps.map((p) => ({ seat: p.seat, player_id: p.id })).sort((a,b) => a.seat - b.seat);
  try {
    const initial = await step();
    const roster = initial.team_private_channels?.[0];
    expect(roster).toMatchObject({ team_id: 'wolves', members: members(wolves), chat_phase_id: rec.phase?.id });
    expect(initial.team_private_channels).toHaveLength(1);
    expect(rec.phase?.key).toBe('night');
    expect(rec.phase?.openedAt).not.toBeNull();
    const notices = initial.deliveries.filter((d: any) => d.team_private?.kind === 'teammate_hint');
    expect(notices.map((d: any) => d.user_id).sort()).toEqual(wolves.filter((p) => p.kind === 'human').map((p) => p.id).sort());
    expect(initial.deliveries.filter((d: any) => d.to === 'group' && d.team_private)).toEqual([]);
    expect(initial.deliveries.find((d: any) => d.text.includes('你的身份是'))).not.toHaveProperty('team_private');

    const hintForSender = notices.find((d: any) => d.user_id === sender.id);
    expect(hintForSender).toBeDefined();
    for (let retry = 0; retry < 2; retry++) {
      const resent = manager.relayHumanMessage(REF, gid, { userId: sender.id, text: '我身份呢', channel: 'private', hostId });
      expect(resent).toMatchObject({ accepted: true });
      const replay = await step();
      const hints = replay.deliveries.filter((d: any) => d.text.includes('你的狼队友'));
      expect(hints.length).toBeGreaterThan(0);
      for (const d of hints) expect(d).toMatchObject({ to: 'private', user_id: sender.id, team_private: hintForSender.team_private });
      const roles = replay.deliveries.filter((d: any) => d.text.includes('你的身份是'));
      expect(roles.length).toBeGreaterThan(0);
      for (const d of roles) {
        expect(d).toMatchObject({ to: 'private', user_id: sender.id });
        expect(d).not.toHaveProperty('team_private');
      }
    }

    act(sender, { action: 'team_chat', text: secretChat });
    act(sender, { action: 'skip' });
    act(seer, { action: 'check', target: wolves[0]!.seat });
    const conversation = await step();
    const chat = conversation.deliveries.filter((d: any) => d.text.includes('（密谈）：' + secretChat));
    const senderReceipt = conversation.deliveries.find((d: any) => d.user_id === sender.id && d.text.includes(secretChat));
    expect(senderReceipt).toMatchObject({ category: 'feedback' });
    expect(senderReceipt).not.toHaveProperty('team_private');
    expect(chat.map((d: any) => d.user_id).sort()).toEqual(mates.map((p) => p.id).sort());
    for (const d of chat) {
      expect(d).toMatchObject({ to: 'private', team_private: {
        team_id: 'wolves', kind: 'chat', roster_version: roster.roster_version, chat_phase_id: roster.chat_phase_id,
      } });
    }
    expect(new Set(chat.map((d: any) => d.team_private.event_seq)).size).toBe(1);
    expect(conversation.deliveries.find((d: any) => d.text.includes('选择：空刀')).team_private.kind).toBe('coordination');
    const check = conversation.deliveries.find((d: any) => d.text.includes('查验结果'));
    expect(check).toMatchObject({ to: 'private', user_id: seer.id });
    expect(check).not.toHaveProperty('team_private');
    for (const fmt of ['text', 'cq']) {
      const replay = await step(fmt, initial.last_seq);
      expect(replay.deliveries.find((d: any) => d.seq === chat[0].seq)?.team_private).toEqual(chat[0].team_private);
    }
    for (const audience of [player, spectator]) {
      const view = await call(audience, 'get_my_view', { game_id: gid, full_log: true });
      expect(JSON.stringify(view)).not.toContain('team_private');
      const log = await call(audience, 'get_game_log', { game_id: gid });
      expect(JSON.stringify(log)).not.toContain('team_private');
      expect(JSON.stringify(view)).not.toContain(secretChat);
      expect(JSON.stringify(log)).not.toContain(secretChat);
      await expect(call(audience, 'referee_step', { game_id: gid, host_id: hostId })).rejects.toThrow(/不是.*裁判/);
    }
    const hosted = await call(ref, 'referee_step', { game_id: gid, host_id: 'different-referee' });
    expect(hosted).toMatchObject({ hosted: true, deliveries: [] });
    expect(hosted).not.toHaveProperty('team_private_channels');

    for (const seat of pendingSeats(rec)) act(rec.players.find((p) => p.seat === seat)!, { action: 'skip' });
    for (let tries = 0; tries < 10 && !(rec.phase?.key === 'speech' && rec.phase.openedAt !== null); tries++) {
      clock.advance(1000);
      await step();
    }
    expect(rec.phase?.key).toBe('speech');
    const eliminated = mates[0]!;
    const day = await step();
    expect(day.team_private_channels[0]).not.toHaveProperty('chat_phase_id');
    expect(act(eliminated, { action: 'explode' })).toMatchObject({ accepted: true });
    const after = await step();
    expect(eliminated.alive).toBe(false);
    expect(after.team_private_channels[0]).toMatchObject({
      team_id: 'wolves', members: members(wolves.filter((p) => p !== eliminated)), chat_phase_id: rec.phase?.id,
    });
    expect(after.team_private_channels[0].roster_version).not.toBe(roster.roster_version);
    expect(after.team_private_channels[0].chat_phase_id).not.toBe(roster.chat_phase_id);
    const historical = await step('onebot', initial.last_seq);
    expect(historical.deliveries.find((d: any) => d.seq === chat[0].seq)?.team_private).toEqual(chat[0].team_private);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
});

it('leaves ordinary games and the automatic-host admin fallback untagged', async () => {
  const { manager } = setup('non-team-private');
  const normal = startGame(manager, 'number_bomb', { referee: REF, players: [bot(1), bot(2)] });
  const auto = startGame(manager, 'werewolf', {
    players: [bot(1)], humans: Array.from({ length: 5 }, (_, i) => human(i + 1)),
    autoReferee: true, groupId: '2',
  });
  const judge = await manager.refereeStep(REF, normal.gameId);
  expect(judge).not.toHaveProperty('team_private_channels');
  expect(judge.deliveries.every((d) => !('team_private' in d))).toBe(true);
  expect(auto.rec.referee).toBeNull();
  const admin = await manager.refereeStep({ id: 'admin', name: 'Admin', admin: true }, auto.gameId);
  expect(admin).not.toHaveProperty('team_private_channels');
  expect(admin.deliveries.some((d) => d.text.includes('你的狼队友'))).toBe(true);
  expect(admin.deliveries.every((d) => !('team_private' in d))).toBe(true);
});
