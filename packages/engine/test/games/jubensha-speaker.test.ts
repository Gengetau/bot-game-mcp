import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ActionInput, GameRecord, Seat } from '../../src/core/types.js';
import { memoryLibrary, parsePack } from '../../src/games/jubensha/index.js';
import type { JubenshaState } from '../../src/games/jubensha/index.js';
import { renderDelivery } from '../../src/mcp/render.js';
import { REF, bot, human, identityOf, pendingSeats, setup, startGame } from '../helpers.js';

const DEMO = JSON.parse(readFileSync(join(__dirname, '../../examples/jubensha/demo-rainy-bookshop.json'), 'utf8'));

function makeSynthPack(over: Record<string, unknown> = {}) {
  return {
    id: 'synth-speaker',
    title: '合成剧本',
    players: 2,
    summary: '合成测试剧本',
    intro: '雨夜悄然而至。',
    intro_lines: [
      { name: '秦掌柜', text: '欢迎各位来到老宅。', avatar_url: 'https://example.org/qin.png' },
      { name: '门童', text: '外头的灯笼灭了。' },
    ],
    rules_note: '外头的灯笼灭了。',
    images: [{ id: 'map', file: 'map.png', caption: '老宅平面图' }],
    intro_images: ['map'],
    roles: [
      { key: 'a', name: '甲', public: '来客甲', script: '甲的私密剧本', confession: '甲的认罪书' },
      { key: 'b', name: '乙', public: '来客乙', script: '乙的私密剧本' },
    ],
    acts: [
      {
        title: '第一幕',
        public: '钟声响了三下。',
        public_lines: [
          { name: '管家', text: '晚茶已经备好。' },
          { kind: 'narrator', name: '说书人', text: '厅里忽然一静。' },
        ],
        public_images: ['map'],
        private: { a: '只有甲知道的线索', b: '只有乙知道的线索' },
      },
    ],
    vote: { question: '谁是真凶？' },
    culprits: ['a'],
    truth: '真相是甲拿走了印章。',
    endings: {
      solved: '印章物归原主。',
      solved_lines: [{ name: '秦掌柜', text: '多谢诸位查明真相。', avatar_url: 'https://example.org/qin.png' }],
      unsolved: '黑影消散在雨里。',
      unsolved_lines: [{ name: '门童', text: '人已经不见了。' }],
    },
    ...over,
  };
}

function runScriptGame(pack: unknown, opts: { stage?: 'group' | 'web'; solved?: boolean } = {}) {
  const { manager, clock } = setup(1, undefined, { scripts: memoryLibrary([pack]) });
  const isWeb = opts.stage === 'web';
  const { gameId, rec } = startGame(manager, 'jubensha', {
    players: isWeb ? [bot(1), bot(2)] : [bot(1)],
    humans: isWeb ? [] : [human(1)],
    referee: REF,
    options: { random_seats: false, stage: opts.stage ?? 'group', cast: isWeb ? { '101': 'a', '102': 'b' } : { '101': 'a', '201': 'b' } },
  });
  const r = rec as GameRecord<JubenshaState>;
  const act = (seat: Seat, input: ActionInput) => {
    const p = r.players.find((x) => x.seat === seat)!;
    if (p.kind === 'human') {
      return manager.relayHumanMessage(REF, gameId, { userId: p.id, text: '', channel: 'group', action: input });
    }
    return manager.act(identityOf(r, seat), gameId, input);
  };
  const rendered: any[] = [];
  const drain = async () => {
    for (let j = 0; j < 5; j++) {
      const step = await manager.refereeStep(REF, gameId, { waitMs: 0 });
      for (const d of step.deliveries) rendered.push(renderDelivery(d, 'onebot'));
      if (r.status !== 'running' || r.phase?.openedAt !== null) return step;
      clock.advance(5000);
      manager.tick();
    }
    return manager.refereeStep(REF, gameId, { waitMs: 0 });
  };
  const playAll = async () => {
    await drain();
    for (let i = 0; i < 80 && r.status === 'running'; i++) {
      const seats = pendingSeats(r);
      if (seats.length === 0) {
        clock.advance(5000);
        manager.tick();
        await drain();
        continue;
      }
      const k = r.phase!.key;
      for (const s of seats) {
        if (r.phase?.key !== k || !r.phase.pending[String(s)] || r.phase.pending[String(s)]!.done) continue;
        if (k === 'read') act(s, { action: 'ready' });
        else if (k === 'discuss') act(s, { action: 'end_speech' });
        else if (k === 'vote') act(s, opts.solved && s === 2 ? { action: 'vote', target: 1 } : { action: 'skip' });
        else if (k === 'intro' || k === 'confess') {
          act(s, { action: 'speech', text: '发言内容。' });
          const req = r.phase?.key === k ? r.phase.pending[String(s)] : undefined;
          if (req && !req.done) act(s, { action: 'end_speech' });
        }
      }
      await drain();
    }
    await drain();
  };
  return { manager, rec: r, gameId, rendered, drain, playAll };
}

describe('jubensha: speaker contract', () => {
  it('still parses legacy packs without speaker fields and rejects malformed speaker lines', () => {
    const legacy = parsePack(DEMO);
    expect(legacy.intro_lines).toEqual([]);
    expect(legacy.acts[0]!.public_lines).toEqual([]);
    expect(legacy.endings.solved_lines).toEqual([]);
    expect(legacy.endings.unsolved_lines).toEqual([]);

    const synth = parsePack(makeSynthPack());
    expect(synth.intro_lines).toHaveLength(2);
    expect(synth.intro_lines[0]!.kind).toBe('npc');

    expect(() => parsePack(makeSynthPack({ intro_lines: [{ name: '   ', text: '台词' }] }))).toThrow();
    expect(() => parsePack(makeSynthPack({ intro_lines: [{ name: '甲', text: '   ' }] }))).toThrow();
    expect(() => parsePack(makeSynthPack({ intro_lines: [{ kind: 'player', name: '甲', text: '台词' }] }))).toThrow();
    expect(() => parsePack(makeSynthPack({ intro_lines: [{ name: '甲', text: '台词', avatar_url: '' }] }))).toThrow(/avatar_url/);
    expect(() => parsePack(makeSynthPack({ intro_lines: [{ name: '甲', text: '台词', avatar_url: 'ftp://bad/a.png' }] }))).toThrow(/avatar_url/);
    expect(() => parsePack(makeSynthPack({ narrator: { name: '旁白', avatar_url: 'not-a-url' } }))).toThrow(/avatar_url/);
  });

  it('tags narrator and named NPC public lines across intro, act, and ending while leaving ordinary announcements and private messages untagged', async () => {
    const g = runScriptGame(makeSynthPack(), { stage: 'group', solved: true });
    await g.playAll();
    expect(g.rec.status).toBe('ended');

    const groupWithSpeaker = g.rendered.filter((d) => d.to === 'group' && d.speaker);
    expect(groupWithSpeaker.map((d) => ({ speaker: d.speaker, text: d.text }))).toEqual([
      { speaker: { kind: 'narrator', name: '旁白' }, text: '📖 雨夜悄然而至。' },
      { speaker: { kind: 'npc', name: '秦掌柜', avatar_url: 'https://example.org/qin.png' }, text: '【秦掌柜】欢迎各位来到老宅。' },
      { speaker: { kind: 'npc', name: '门童' }, text: '【门童】外头的灯笼灭了。' },
      { speaker: { kind: 'narrator', name: '旁白' }, text: '钟声响了三下。' },
      { speaker: { kind: 'npc', name: '管家' }, text: '【管家】晚茶已经备好。' },
      { speaker: { kind: 'narrator', name: '说书人' }, text: '厅里忽然一静。' },
      { speaker: { kind: 'narrator', name: '旁白' }, text: '🎬 印章物归原主。' },
      { speaker: { kind: 'npc', name: '秦掌柜', avatar_url: 'https://example.org/qin.png' }, text: '【秦掌柜】多谢诸位查明真相。' },
    ]);

    // 无头像条目不出现 avatar_url 字段
    for (const d of groupWithSpeaker) {
      if (d.speaker.name !== '秦掌柜') expect('avatar_url' in d.speaker).toBe(false);
    }

    // 规则说明、幕标题、图片、真相均不带 speaker
    const untaggedGroup = g.rendered.filter((d) => d.to === 'group' && !d.speaker);
    expect(untaggedGroup.some((d) => d.text.includes('外头的灯笼灭了。'))).toBe(true);
    expect(untaggedGroup.some((d) => d.text.includes('🎬 第一幕'))).toBe(true);
    expect(untaggedGroup.some((d) => d.text.includes('老宅平面图'))).toBe(true);
    expect(untaggedGroup.some((d) => d.text.includes('真相是甲拿走了印章。'))).toBe(true);

    // 私聊全部不带 speaker，且不包含在群投递里
    const privs = g.rendered.filter((d) => d.to === 'private');
    expect(privs.length).toBeGreaterThan(0);
    expect(privs.every((d) => d.speaker === undefined)).toBe(true);
    expect(privs.some((d) => d.text.includes('只有乙知道的线索'))).toBe(true);
    expect(g.rendered.filter((d) => d.to === 'group').some((d) => d.text.includes('只有甲知道的线索') || d.text.includes('只有乙知道的线索'))).toBe(false);
  });

  it('supports unsolved ending lines and custom narrator metadata', async () => {
    const pack = makeSynthPack({
      narrator: { name: '画外音', avatar_url: 'https://example.org/narrator.png' },
    });
    const g = runScriptGame(pack, { stage: 'group', solved: false });
    await g.playAll();
    const ended = g.rendered.filter((d) => d.to === 'group' && d.speaker);
    expect(ended.find((d) => d.text.includes('雨夜悄然而至'))?.speaker).toEqual({
      kind: 'narrator',
      name: '画外音',
      avatar_url: 'https://example.org/narrator.png',
    });
    expect(ended.find((d) => d.text.includes('黑影消散在雨里'))?.speaker).toEqual({
      kind: 'narrator',
      name: '画外音',
      avatar_url: 'https://example.org/narrator.png',
    });
    expect(ended.find((d) => d.text.includes('人已经不见了'))?.speaker).toEqual({
      kind: 'npc',
      name: '门童',
    });
  });

  it('preserves web stage mirror and private visibility unchanged', async () => {
    const g = runScriptGame(makeSynthPack(), { stage: 'web', solved: true });
    await g.playAll();
    const groupDeliveries = g.rendered.filter((d) => d.to === 'group');
    // 网页舞台：所有群投递均不带 speaker，且长旁白 / 具名 NPC 台词不镜像进群
    expect(groupDeliveries.every((d) => d.speaker === undefined)).toBe(true);
    expect(groupDeliveries.some((d) => d.text.includes('欢迎各位来到老宅'))).toBe(false);
    expect(groupDeliveries.some((d) => d.text.includes('晚茶已经备好'))).toBe(false);
    expect(groupDeliveries.some((d) => d.text.includes('雨夜悄然而至'))).toBe(false);
    // 日志里仍完整保留给网页舞台与 AI 玩家，且 NPC 台词带名字归属
    const publicLogs = g.rec.log.filter((e) => e.audience.type === 'public').map((e) => e.text);
    expect(publicLogs).toContain('【秦掌柜】欢迎各位来到老宅。');
    expect(publicLogs).toContain('【管家】晚茶已经备好。');
    expect(publicLogs).toContain('📖 雨夜悄然而至。');
  });

  it('continues cleanly when resuming a legacy record whose pack lacks new speaker arrays', async () => {
    const g = runScriptGame(makeSynthPack({ intro_lines: [], acts: [{ title: '第一幕', public: '旧幕公开', private: {} }], endings: { solved: '旧结局', unsolved: '旧逃脱' } }), {
      stage: 'group',
      solved: true,
    });
    // 模拟旧存档：删除新字段
    const pack = g.rec.state.pack as any;
    delete pack.narrator;
    delete pack.intro_lines;
    delete pack.acts[0].public_lines;
    delete pack.endings.solved_lines;
    delete pack.endings.unsolved_lines;
    await g.playAll();
    expect(g.rec.status).toBe('ended');
    const speakers = g.rendered.filter((d) => d.to === 'group' && d.speaker).map((d) => d.speaker);
    expect(speakers).toEqual([
      { kind: 'narrator', name: '旁白' },
      { kind: 'narrator', name: '旁白' },
      { kind: 'narrator', name: '旁白' },
    ]);
  });
});
