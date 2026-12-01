import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it, vi } from 'vitest';
import { configSchema, createRuntime, startHttpServer } from 'bot-game-mcp';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText } from './onebot-fake.js';

const TMP_ROOT = resolve(__dirname, '../../../.tmp');

const groupId = '12345';
const line = (text: string, gid = groupId) => ({
  to: 'group',
  group_id: gid,
  text,
  message: [{ type: 'text', data: { text } }],
});
const npc = { kind: 'npc', name: '店员', avatar_url: 'https://example.org/shop.png' };
const narrator = { kind: 'narrator', name: '旁白' };

const SYNTH_SCRIPT = {
  id: 'synth_npc_e2e',
  title: '合成风雪夜',
  players: 2,
  summary: '端到端合成测试剧本',
  intro: '大雪封门。',
  intro_lines: [
    { name: '掌柜', text: '诸位请进。', avatar_url: 'https://example.org/host.png' },
    { name: '门童', text: '同文测试句' },
  ],
  roles: [
    { key: 'a', name: '甲', public: '来客甲', script: '甲的剧本', confession: '是我做的。' },
    { key: 'b', name: '乙', public: '来客乙', script: '乙的剧本' },
  ],
  acts: [
    {
      title: '第一幕',
      public: '壁炉的火摇曳起来。',
      public_lines: [{ name: '管家', text: '热茶到了。' }],
      private: { a: '甲的私密线索', b: '乙的私密线索' },
    },
  ],
  vote: { question: '谁拿走了钥匙？' },
  culprits: ['a'],
  truth: '甲拿走了钥匙。',
  endings: {
    solved: '钥匙回到原位。',
    solved_lines: [{ name: '掌柜', text: '辛苦各位了。', avatar_url: 'https://example.org/host.png' }],
    unsolved: '黑影消失在雪夜。',
    unsolved_lines: [{ name: '门童', text: '人不见了。' }],
  },
};

describe('referee --npc-webhook', () => {
  it.each([undefined, 0, 1403, 1404])('routes two scripted games in order (webhook result %s)', async (code) => {
    const bot = new FakeOneBot();
    await bot.start();
    if (code) {
      bot.failureCode = code;
      bot.failWhen = (c) => c.action === 'fluxer_webhook_send' && c.params.content === '开场';
    }
    const opening = { ...line('开场'), speaker: npc };
    const second = { ...line('落幕'), speaker: narrator };
    const deliveries = [
      opening,
      line('开场'),
      { ...opening, to: 'private', user_id: '345' },
      { ...opening, message: [{ type: 'image', data: { file: 'map' } }] },
      { ...opening, mirror: true },
      second,
    ];
    let connected = false;
    let games = 0;
    vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, 'callTool').mockImplementation(async ({ name }) => {
      let result: unknown;
      if (name === 'whoami') result = { identity: { id: 'ref' } };
      else if (name === 'list_games') {
        await vi.waitFor(() => expect(connected).toBe(true));
        result = { games: games < 2 ? [{ game_id: String(games), referee_id: 'ref', status: 'running' }] : [] };
      } else if (name === 'referee_step') {
        result = { deliveries: games++ === 0 ? deliveries : [second, line('结束')], finished: true };
      } else throw new Error(String(name));
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
    const ac = new AbortController();
    const done = runReferee({
      url: 'http://localhost/mcp',
      onebotUrl: bot.url,
      groupId,
      signal: ac.signal,
      npcWebhook: code === undefined ? undefined : true,
      sendGapMs: 0,
      log: (msg) => {
        if (msg === '[onebot] 已连接') connected = true;
      },
    });
    try {
      await bot.waitForCall((c) => callText(c) === '结束');
      const routed = bot.calls.map((c) => (c.action === 'fluxer_webhook_send' ? c.params : [c.action, callText(c)]));
      const group = (s: string) => ['send_group_msg', s];
      const firstHook = { group_id: groupId, name: npc.name, avatar_url: npc.avatar_url, content: '开场' };
      const secondHook = { group_id: groupId, name: narrator.name, content: '落幕' };
      expect(routed).toEqual([
        ...(code === undefined ? [group('开场')] : [firstHook]),
        ...(code ? [group('【店员】开场')] : []),
        group('开场'),
        ['send_private_msg', '开场'],
        group('[image]'),
        group('开场'),
        code === undefined ? group('落幕') : code ? group('【旁白】落幕') : secondHook,
        code === undefined ? group('落幕') : secondHook,
        group('结束'),
      ]);
      for (const c of bot.calls.filter((x) => x.action === 'fluxer_webhook_send' && x.params.name === narrator.name)) {
        expect('avatar_url' in c.params).toBe(false);
      }
    } finally {
      ac.abort();
      await done;
      await bot.close();
      vi.restoreAllMocks();
    }
  });

  it('respects engineGroupId isolation and rejects malformed speaker payloads', async () => {
    const bot = new FakeOneBot();
    await bot.start();
    const engineGroup = 'fluxer:room-99';
    const deliveries = [
      { ...line('【掌柜】欢迎', engineGroup), speaker: { kind: 'npc', name: '掌柜' } },
      { ...line('异群消息', 'other-group'), speaker: { kind: 'npc', name: '掌柜' } },
      { ...line('坏种类', engineGroup), speaker: { kind: 'player', name: '掌柜' } },
      { ...line('缺名字', engineGroup), speaker: { kind: 'npc', name: '   ' } },
      { ...line('坏头像类型', engineGroup), speaker: { kind: 'npc', name: '掌柜', avatar_url: 123 } },
      line('收尾', engineGroup),
    ];
    let connected = false;
    let sent = false;
    vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, 'callTool').mockImplementation(async ({ name }) => {
      let result: unknown;
      if (name === 'whoami') result = { identity: { id: 'ref' } };
      else if (name === 'list_games') {
        await vi.waitFor(() => expect(connected).toBe(true));
        result = { games: sent ? [] : [{ game_id: 'g-iso', referee_id: 'ref', status: 'running' }] };
      } else if (name === 'referee_step') {
        sent = true;
        result = { deliveries, finished: true };
      } else throw new Error(String(name));
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
    const ac = new AbortController();
    const done = runReferee({
      url: 'http://localhost/mcp',
      onebotUrl: bot.url,
      groupId,
      engineGroupId: engineGroup,
      signal: ac.signal,
      npcWebhook: true,
      sendGapMs: 0,
      log: (msg) => {
        if (msg === '[onebot] 已连接') connected = true;
      },
    });
    try {
      await bot.waitForCall((c) => callText(c) === '收尾');
      expect(bot.calls.map((c) => (c.action === 'fluxer_webhook_send' ? c.params : [c.action, callText(c)]))).toEqual([
        { group_id: groupId, name: '掌柜', content: '欢迎' },
        ['send_group_msg', '异群消息'],
        ['send_group_msg', '坏种类'],
        ['send_group_msg', '缺名字'],
        ['send_group_msg', '坏头像类型'],
        ['send_group_msg', '收尾'],
      ]);
    } finally {
      ac.abort();
      await done;
      await bot.close();
      vi.restoreAllMocks();
    }
  });

  it('does not disable webhook for the rest of the game on transient non-1403/1404 errors', async () => {
    const bot = new FakeOneBot();
    await bot.start();
    bot.failureCode = 1400;
    bot.failWhen = (c) => c.action === 'fluxer_webhook_send' && c.params.content === '第一句';
    const deliveries = [
      { ...line('第一句'), speaker: npc },
      { ...line('第二句'), speaker: narrator },
      line('收尾'),
    ];
    let connected = false;
    let sent = false;
    vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, 'callTool').mockImplementation(async ({ name }) => {
      let result: unknown;
      if (name === 'whoami') result = { identity: { id: 'ref' } };
      else if (name === 'list_games') {
        await vi.waitFor(() => expect(connected).toBe(true));
        result = { games: sent ? [] : [{ game_id: 'g-1400', referee_id: 'ref', status: 'running' }] };
      } else if (name === 'referee_step') {
        sent = true;
        result = { deliveries, finished: true };
      } else throw new Error(String(name));
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
    const ac = new AbortController();
    const done = runReferee({
      url: 'http://localhost/mcp',
      onebotUrl: bot.url,
      groupId,
      signal: ac.signal,
      npcWebhook: true,
      sendGapMs: 0,
      log: (msg) => {
        if (msg === '[onebot] 已连接') connected = true;
      },
    });
    try {
      await bot.waitForCall((c) => callText(c) === '收尾');
      expect(bot.calls.map((c) => (c.action === 'fluxer_webhook_send' ? c.params : [c.action, callText(c)]))).toEqual([
        { group_id: groupId, name: npc.name, avatar_url: npc.avatar_url, content: '第一句' },
        { group_id: groupId, name: narrator.name, content: '第二句' },
        ['send_group_msg', '收尾'],
      ]);
    } finally {
      ac.abort();
      await done;
      await bot.close();
      vi.restoreAllMocks();
    }
  });

  it.each([undefined, 0, 1403, 1404])('drives a real jubensha game from engine through fake OneBot (webhook mode %s)', async (code) => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-script-'));
    writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
    const room = '90537';
    const refId = '801';
    const p1 = { id: '802', name: '玩家甲' };
    const p2 = { id: '803', name: '玩家乙' };
    const key = 'bgk_synthetic_npc_webhook_referee_key';
    const config = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      scriptsDir: dir,
      seed: 'npc-webhook-e2e',
      refereeIds: [refId],
      allowedGroups: [room],
      auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
    });
    const runtime = createRuntime(config, () => undefined);
    const http = await startHttpServer(runtime, () => undefined);
    const bot = new FakeOneBot();
    await bot.start();
    if (code) {
      bot.failureCode = code;
      bot.failWhen = (c) => c.action === 'fluxer_webhook_send';
    }
    const ac = new AbortController();
    const refTask = runReferee({
      url: http.url,
      key,
      onebotUrl: bot.url,
      groupId: room,
      npcWebhook: code === undefined ? undefined : true,
      autoStartSeconds: 0,
      wheelImage: false,
      nightMute: false,
      spectatorMute: false,
      sendGapMs: 0,
      stepWaitSeconds: 1,
      signal: ac.signal,
      log: () => undefined,
    });

    const playOneGame = async () => {
      const startMark = bot.calls.length;
      const refActor = { id: refId, name: '裁判' };
      const { summary } = runtime.manager.createGame(refActor, {
        type: 'jubensha',
        groupId: room,
        joinAs: 'referee',
        options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
      });
      const gameId = summary.game_id;
      runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
      runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
      runtime.manager.startGame(refActor, gameId);
      // 注入与具名 NPC 台词同文的普通系统公告（原文和带前缀版本）
      const rec = runtime.manager.getRecord(gameId);
      const inst = (runtime.manager as any).inst(rec);
      inst.systemAnnounce('同文测试句');
      inst.systemAnnounce('【门童】同文测试句');

      // 推进对局至结束
      const waitOpen = async (phaseKey: string, seat?: number) => {
        await vi.waitFor(
          () =>
            expect(
              rec.phase?.key === phaseKey &&
                rec.phase.openedAt !== null &&
                (seat === undefined || rec.phase.data.seat === seat),
            ).toBe(true),
          { timeout: 8000 },
        );
      };
      // 两位玩家自我介绍
      for (const [idx, p] of [p1, p2].entries()) {
        await waitOpen('intro', idx + 1);
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '大家好', channel: 'group' });
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '过', channel: 'group' });
      }
      // 第一幕阅读
      await waitOpen('read');
      for (const p of [p1, p2]) runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '读完', channel: 'group' });
      // 第一幕讨论
      await waitOpen('discuss');
      for (const p of [p1, p2]) runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '过', channel: 'group' });
      // 投票指认 1 号（甲，凶手）破案
      await waitOpen('vote');
      runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '弃票', channel: 'group' });
      runtime.manager.relayHumanMessage(refActor, gameId, { userId: p2.id, text: '投1', channel: 'group' });
      // 凶手坦白
      await waitOpen('confess', 1);
      runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '我承认', channel: 'group' });
      runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '过', channel: 'group' });

      await vi.waitFor(() => expect(rec.status).toBe('ended'), { timeout: 8000 });
      await bot.waitForCall((c) => c.action === 'send_group_msg' && callText(c).includes('游戏结束'), 8000, startMark);
    };

    try {
      await bot.waitForConnection();
      await playOneGame();

      const webhooks = bot.calls.filter((c) => c.action === 'fluxer_webhook_send');
      const groups = bot.calls.filter((c) => c.action === 'send_group_msg');
      const privs = bot.calls.filter((c) => c.action === 'send_private_msg');

      // 私聊永远只走 send_private_msg，且含玩家私密剧本
      expect(privs.some((c) => callText(c).includes('甲的剧本'))).toBe(true);
      expect(privs.some((c) => callText(c).includes('乙的私密线索'))).toBe(true);
      expect(webhooks.some((c) => String(c.params.content).includes('私密线索'))).toBe(false);

      // 与 NPC 同文的普通公告一律走 send_group_msg
      expect(groups.some((c) => callText(c) === '同文测试句')).toBe(true);
      expect(groups.some((c) => callText(c) === '【门童】同文测试句')).toBe(true);

      if (code === undefined) {
        // 未开 --npc-webhook：不调 webhook，行为不变
        expect(webhooks).toHaveLength(0);
        expect(groups.some((c) => callText(c) === '📖 大雪封门。')).toBe(true);
        expect(groups.some((c) => callText(c) === '【掌柜】诸位请进。')).toBe(true);
        expect(groups.some((c) => callText(c) === '【管家】热茶到了。')).toBe(true);
        expect(groups.some((c) => callText(c) === '🎬 钥匙回到原位。')).toBe(true);
      } else if (code === 0) {
        expect(webhooks.map((c) => c.params)).toEqual([
          { group_id: room, name: '旁白', content: '📖 大雪封门。' },
          { group_id: room, name: '掌柜', avatar_url: 'https://example.org/host.png', content: '诸位请进。' },
          { group_id: room, name: '门童', content: '同文测试句' },
          { group_id: room, name: '旁白', content: '壁炉的火摇曳起来。' },
          { group_id: room, name: '管家', content: '热茶到了。' },
          { group_id: room, name: '旁白', content: '🎬 钥匙回到原位。' },
          { group_id: room, name: '掌柜', avatar_url: 'https://example.org/host.png', content: '辛苦各位了。' },
        ]);
        // 无头像条目严格省略 avatar_url 字段
        for (const c of webhooks) {
          if (c.params.name !== '掌柜') expect('avatar_url' in c.params).toBe(false);
        }
        // 同文普通公告（不带 speaker）仍走 send_group_msg，且门童那条 NPC 台词走了 webhook
        expect(groups.filter((c) => callText(c) === '【门童】同文测试句')).toHaveLength(1);
      } else {
        // 1403 / 1404：本局只尝试一次 webhook，当条与后续全部退回「【名字】台词」群消息，无双重前缀
        expect(webhooks).toHaveLength(1);
        expect(webhooks[0]!.params).toEqual({ group_id: room, name: '旁白', content: '📖 大雪封门。' });
        const groupTexts = groups.map(callText);
        expect(groupTexts).toContain('【旁白】📖 大雪封门。');
        expect(groupTexts).toContain('【掌柜】诸位请进。');
        expect(groupTexts).toContain('【旁白】壁炉的火摇曳起来。');
        expect(groupTexts).toContain('【管家】热茶到了。');
        expect(groupTexts).toContain('【旁白】🎬 钥匙回到原位。');
        expect(groupTexts).toContain('【掌柜】辛苦各位了。');
        expect(groupTexts.some((t) => t.includes('【掌柜】【掌柜】'))).toBe(false);
        expect(groupTexts.some((t) => t.includes('【管家】【管家】'))).toBe(false);

        // 下一局恢复尝试 webhook
        bot.failWhen = null;
        const mark = bot.calls.length;
        await playOneGame();
        const nextHooks = bot.calls.slice(mark).filter((c) => c.action === 'fluxer_webhook_send');
        expect(nextHooks.length).toBe(7);
      }
    } finally {
      ac.abort();
      await refTask;
      await Promise.all([bot.close(), http.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
