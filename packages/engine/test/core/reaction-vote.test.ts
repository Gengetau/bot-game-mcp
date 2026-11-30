import { expect, it } from 'vitest';
import { bot, human, REF, setup, startGame } from '../helpers.js';

it('keeps editable human reactions until the normal vote deadline', async () => {
  const { manager, clock } = setup();
  const { gameId, rec } = startGame(manager, 'undercover', {
    referee: REF, players: [bot(1), bot(2), bot(3)], humans: [human(1), human(2)],
  });
  for (let i = 0; i < 80 && !(rec.phase?.key === 'vote' && rec.phase.openedAt !== null); i++) {
    await manager.refereeStep(REF, gameId);
    if (rec.phase?.key !== 'vote') clock.advance(120_000);
  }
  const step = await manager.refereeStep(REF, gameId, { reactionVote: true });
  expect(step.reaction_vote?.voters).toHaveLength(2);
  expect((await manager.refereeStep(REF, gameId)).reaction_vote).toBeUndefined();
  const [voter, other] = step.reaction_vote!.voters;
  const [first, second] = voter!.targets;
  const phase = rec.phase!;
  const react = (userId: string, target: number, add = true, phaseId = phase.id) =>
    manager.relayHumanMessage(REF, gameId, { userId, text: '', channel: 'group', reaction: { phase_id: phaseId, target, add } }).accepted;
  expect(react('stranger', first!)).toBe(false);
  expect(react(bot(1).id, first!)).toBe(false);
  expect(react(voter!.id, first!, true, phase.id - 1)).toBe(false);
  expect(react(voter!.id, first!)).toBe(true);
  expect(react(voter!.id, second!)).toBe(true);
  react(voter!.id, first!, false);
  expect(react(other!.id, other!.targets[0]!)).toBe(true);
  expect(react(other!.id, other!.targets[0]!, false)).toBe(true);
  expect(phase.data.votes).toEqual({});
  clock.advance(phase.deadline! - clock.now());
  expect(react(voter!.id, first!)).toBe(false);
  await manager.refereeStep(REF, gameId);
  const seat = (id: string) => rec.players.find(p => p.id === id)!.seat;
  expect(phase.data.votes[seat(voter!.id)]).toBe(second);
  expect(phase.data.votes[seat(other!.id)]).toBe(0);
  expect(rec.phase?.id).not.toBe(phase.id);
});
