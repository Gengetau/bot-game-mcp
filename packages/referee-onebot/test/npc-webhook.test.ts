import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it.each([0, 1403, 1404])(
    'keeps webhook and 1403/1404 fallback inside the game thread when both --thread-per-game and --npc-webhook are enabled (webhook result %s)',
    async (code) => {
      mkdirSync(TMP_ROOT, { recursive: true });
      const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-thread-'));
      writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
      const stateFile = join(dir, 'round.json');
      const parent = 90601;
      const thread = 90602;
      const engineRoom = 'test:fluxer:90601';
      const refId = '811';
      const p1 = { id: '812', name: '玩家甲' };
      const p2 = { id: '813', name: '玩家乙' };
      const key = 'bgk_synthetic_dual_switch_key';
      const config = configSchema.parse({
        host: '127.0.0.1',
        port: 0,
        stateFile: null,
        scriptsDir: dir,
        seed: 'dual-switch-e2e',
        refereeIds: [refId],
        allowedGroups: [engineRoom],
        auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
      });
      const runtime = createRuntime(config, () => undefined);
      const http = await startHttpServer(runtime, () => undefined);
      const bot = new FakeOneBot();
      bot.replyFor = (call) => {
        if (call.action === 'fluxer_create_thread') return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
        if (code && call.action === 'fluxer_webhook_send') return { status: 'failed', retcode: code };
        return undefined;
      };
      await bot.start();
      const ac = new AbortController();
      const refTask = runReferee({
        url: http.url,
        key,
        onebotUrl: bot.url,
        groupId: String(parent),
        engineGroupId: engineRoom,
        threadPerGame: true,
        threadStateFile: stateFile,
        npcWebhook: true,
        autoStartSeconds: 0,
        wheelImage: false,
        nightMute: false,
        spectatorMute: false,
        sendGapMs: 0,
        stepWaitSeconds: 1,
        signal: ac.signal,
        log: () => undefined,
      });
      try {
        await bot.waitForConnection();
        const refActor = { id: refId, name: '裁判' };
        const { summary } = runtime.manager.createGame(refActor, {
          type: 'jubensha',
          groupId: engineRoom,
          joinAs: 'referee',
          options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
        });
        const gameId = summary.game_id;
        runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
        runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
        runtime.manager.startGame(refActor, gameId);
        const rec = runtime.manager.getRecord(gameId);
        const inst = (runtime.manager as any).inst(rec);
        inst.systemAnnounce('同文测试句');
        inst.systemAnnounce('【门童】同文测试句');

        const waitOpen = async (phaseKey: string, seat?: number) => {
          await vi.waitFor(
            () =>
              expect(
                rec.phase?.key === phaseKey &&
                  rec.phase.openedAt !== null &&
                  (seat === undefined || rec.phase.data.seat === seat),
              ).toBe(true),
            { timeout: 10_000 },
          );
        };
        for (const [idx, p] of [p1, p2].entries()) {
          await waitOpen('intro', idx + 1);
          runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '大家好', channel: 'group' });
          runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '过', channel: 'group' });
        }
        await waitOpen('read');
        for (const p of [p1, p2]) runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '读完', channel: 'group' });
        await waitOpen('discuss');
        for (const p of [p1, p2]) runtime.manager.relayHumanMessage(refActor, gameId, { userId: p.id, text: '过', channel: 'group' });
        await waitOpen('vote');
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '弃票', channel: 'group' });
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p2.id, text: '投1', channel: 'group' });
        await waitOpen('confess', 1);
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '我承认', channel: 'group' });
        runtime.manager.relayHumanMessage(refActor, gameId, { userId: p1.id, text: '过', channel: 'group' });

        await vi.waitFor(() => expect(rec.status).toBe('ended'), { timeout: 10_000 });
        const archived = await bot.waitForCall((c) => c.action === 'fluxer_archive_thread', 10_000);
        expect(archived.params).toEqual({ thread_group_id: thread, locked: true });

        const webhooks = bot.calls.filter((c) => c.action === 'fluxer_webhook_send');
        const parentWebhooks = webhooks.filter((c) => String(c.params.group_id) === String(parent));
        const parentGroups = bot.calls.filter((c) => c.action === 'send_group_msg' && String(c.params.group_id) === String(parent));
        const threadGroups = bot.calls.filter((c) => c.action === 'send_group_msg' && c.params.group_id === thread);

        // 父频道绝不收任何 webhook，且只有开局和结局两条公告
        expect(parentWebhooks).toEqual([]);
        expect(parentGroups.map(callText)).toHaveLength(2);
        expect(parentGroups.map(callText)[0]).toContain('🎲 开局：');
        expect(parentGroups.map(callText)[1]).toContain('🏁 游戏结束！');

        // 同文普通公告只进话题串
        expect(threadGroups.some((c) => callText(c) === '同文测试句')).toBe(true);
        expect(threadGroups.some((c) => callText(c) === '【门童】同文测试句')).toBe(true);

        if (code === 0) {
          expect(webhooks.map((c) => c.params)).toEqual([
            { group_id: String(thread), name: '旁白', content: '📖 大雪封门。' },
            { group_id: String(thread), name: '掌柜', avatar_url: 'https://example.org/host.png', content: '诸位请进。' },
            { group_id: String(thread), name: '门童', content: '同文测试句' },
            { group_id: String(thread), name: '旁白', content: '壁炉的火摇曳起来。' },
            { group_id: String(thread), name: '管家', content: '热茶到了。' },
            { group_id: String(thread), name: '旁白', content: '🎬 钥匙回到原位。' },
            { group_id: String(thread), name: '掌柜', avatar_url: 'https://example.org/host.png', content: '辛苦各位了。' },
          ]);
          for (const c of webhooks) {
            if (c.params.name !== '掌柜') expect('avatar_url' in c.params).toBe(false);
          }
        } else {
          // 1403/1404：尝试与降级文字全部只在串内，父频道不受污染
          expect(webhooks).toHaveLength(1);
          expect(webhooks[0]!.params).toEqual({ group_id: String(thread), name: '旁白', content: '📖 大雪封门。' });
          const threadTexts = threadGroups.map(callText);
          expect(threadTexts).toContain('【旁白】📖 大雪封门。');
          expect(threadTexts).toContain('【掌柜】诸位请进。');
          expect(threadTexts).toContain('【旁白】壁炉的火摇曳起来。');
          expect(threadTexts).toContain('【管家】热茶到了。');
          expect(threadTexts).toContain('【旁白】🎬 钥匙回到原位。');
          expect(threadTexts).toContain('【掌柜】辛苦各位了。');
        }
      } finally {
        ac.abort();
        await refTask;
        await Promise.all([bot.close(), http.close()]);
        runtime.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it('never bypasses to parent on unconfirmed thread route and retries only when proven unsent before send', async () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-route-guard-'));
    writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
    const stateFile = join(dir, 'round.json');
    const parent = 90701;
    const thread = 90702;
    const engineRoom = 'test:fluxer:90701';
    const refId = '821';
    const p1 = { id: '822', name: '玩家甲' };
    const p2 = { id: '823', name: '玩家乙' };
    const key = 'bgk_synthetic_route_guard_key';
    const config = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      scriptsDir: dir,
      seed: 'route-guard-e2e',
      refereeIds: [refId],
      allowedGroups: [engineRoom],
      auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
    });
    const runtime = createRuntime(config, () => undefined);
    const http = await startHttpServer(runtime, () => undefined);
    const bot = new FakeOneBot();
    await bot.start();
    const refActor = { id: refId, name: '裁判' };
    const { summary } = runtime.manager.createGame(refActor, {
      type: 'jubensha',
      groupId: engineRoom,
      joinAs: 'referee',
      options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
    });
    const gameId = summary.game_id;
    runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
    runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
    runtime.manager.startGame(refActor, gameId);

    const logs: string[] = [];
    const startRef = () => {
      const ac = new AbortController();
      const task = runReferee({
        url: http.url,
        key,
        onebotUrl: bot.url,
        groupId: String(parent),
        engineGroupId: engineRoom,
        threadPerGame: true,
        threadStateFile: stateFile,
        npcWebhook: true,
        autoStartSeconds: 0,
        wheelImage: false,
        nightMute: false,
        spectatorMute: false,
        sendGapMs: 0,
        stepWaitSeconds: 1,
        signal: ac.signal,
        log: (l) => logs.push(l),
      });
      return { ac, task };
    };

    try {
      // 1) 建串结果未知（1400）：路由未确认，不推进引擎，不向父频道绕送 webhook 或文字
      bot.replyFor = (call) => (call.action === 'fluxer_create_thread' ? { status: 'failed', retcode: 1400 } : undefined);
      let ref = startRef();
      await vi.waitFor(() => expect(logs.join('\n')).toContain('话题串创建未确认'), { timeout: 6000 });
      expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ game: gameId, route: 'pending', seq: 0 });
      expect(bot.calls.filter((c) => c.action === 'fluxer_webhook_send')).toEqual([]);
      expect(bot.calls.filter((c) => c.action === 'send_group_msg')).toEqual([]);
      ref.ac.abort();
      await ref.task;

      // 2) 人工确认话题串后重启，测试已证实未发（发送前断连 OneBotNotSent）允许重连后安全重试且只落地一次
      writeFileSync(stateFile, JSON.stringify({ game: gameId, route: 'thread', group: String(thread), seq: 0 }));
      let dropBeforeIntro = true;
      const landedBeforeSend: string[] = [];
      bot.replyFor = (call) => {
        if (call.action === 'send_group_msg' && call.params.group_id === thread && callText(call).includes('角色表') && dropBeforeIntro) {
          dropBeforeIntro = false;
          // 在开场旁白 webhook 发送前主动断连，确保开场旁白触发 OneBotNotSent（未发到网关）
          setTimeout(() => bot.disconnectClients(), 0);
        }
        if (call.action === 'fluxer_webhook_send') landedBeforeSend.push(`${call.params.name}:${call.params.content}`);
        return undefined;
      };
      const mark = bot.calls.length;
      ref = startRef();
      await bot.waitForCall(
        (c) => c.action === 'fluxer_webhook_send' && c.params.group_id === String(thread) && c.params.name === '掌柜',
        12_000,
        mark,
      );
      expect(landedBeforeSend.filter((x) => x === '旁白:📖 大雪封门。')).toHaveLength(1);
      expect(landedBeforeSend.filter((x) => x === '掌柜:诸位请进。')).toHaveLength(1);
      expect(bot.calls.slice(mark).filter((c) => c.action === 'send_group_msg' && String(c.params.group_id) === String(parent))).toHaveLength(1);
      ref.ac.abort();
      await ref.task;
    } finally {
      await Promise.all([bot.close(), http.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(['1503', 'disconnect', 'timeout'] as const)(
    'records unknown and never duplicates or falls back to text when webhook outcome is ambiguous (%s), including across restart',
    async (mode) => {
      mkdirSync(TMP_ROOT, { recursive: true });
      const dir = mkdtempSync(join(TMP_ROOT, `npc-webhook-ambiguous-${mode}-`));
      writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
      const stateFile = join(dir, 'round.json');
      const parent = 90901;
      const thread = 90902;
      const engineRoom = `test:fluxer:90901:${mode}`;
      const refId = '841';
      const p1 = { id: '842', name: '玩家甲' };
      const p2 = { id: '843', name: '玩家乙' };
      const key = 'bgk_synthetic_ambiguous_webhook_key';
      const config = configSchema.parse({
        host: '127.0.0.1',
        port: 0,
        stateFile: null,
        scriptsDir: dir,
        seed: `ambiguous-${mode}`,
        refereeIds: [refId],
        allowedGroups: [engineRoom],
        auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
      });
      const runtime = createRuntime(config, () => undefined);
      const http = await startHttpServer(runtime, () => undefined);
      const bot = new FakeOneBot();
      const landedWebhooks: { group_id: string; name: string; content: string }[] = [];
      let triggered = false;
      bot.replyFor = (call) => {
        if (call.action === 'fluxer_create_thread') return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
        if (call.action === 'fluxer_webhook_send') {
          // 模拟网关已将首条旁白实际落地到 Fluxer 频道，随后才出现 1503 / 断线 / 超时
          landedWebhooks.push({
            group_id: String(call.params.group_id),
            name: String(call.params.name),
            content: String(call.params.content),
          });
          if (!triggered && call.params.content === '📖 大雪封门。') {
            triggered = true;
            if (mode === '1503') return { status: 'failed', retcode: 1503 };
          }
        }
        return undefined;
      };
      if (mode === 'disconnect' || mode === 'timeout') {
        bot.beforeReply = async (call) => {
          if (call.action === 'fluxer_webhook_send' && call.params.content === '📖 大雪封门。' && landedWebhooks.length === 1) {
            if (mode === 'disconnect') {
              bot.disconnectClients();
              await new Promise(() => undefined); // 断连后不再回包
            } else {
              // 超过 OneBot.call 15s 超时时间
              await new Promise((r) => setTimeout(r, 16_000));
            }
          }
        };
      }
      await bot.start();
      const refActor = { id: refId, name: '裁判' };
      const { summary } = runtime.manager.createGame(refActor, {
        type: 'jubensha',
        groupId: engineRoom,
        joinAs: 'referee',
        options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
      });
      const gameId = summary.game_id;
      runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
      runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
      runtime.manager.startGame(refActor, gameId);

      const logs: string[] = [];
      const startRef = () => {
        const ac = new AbortController();
        const task = runReferee({
          url: http.url,
          key,
          onebotUrl: bot.url,
          groupId: String(parent),
          engineGroupId: engineRoom,
          threadPerGame: true,
          threadStateFile: stateFile,
          npcWebhook: true,
          autoStartSeconds: 0,
          wheelImage: false,
          nightMute: false,
          spectatorMute: false,
          sendGapMs: 0,
          stepWaitSeconds: 1,
          signal: ac.signal,
          log: (l) => logs.push(l),
        });
        return { ac, task };
      };

      try {
        const ref1 = startRef();
        await bot.waitForCall(
          (c) => c.action === 'fluxer_webhook_send' && c.params.group_id === String(thread) && c.params.name === '掌柜',
          25_000,
        );
        // 首发旁白已落地，只发了一次，绝不重复也不退回文字
        expect(landedWebhooks.filter((w) => w.content === '📖 大雪封门。')).toHaveLength(1);
        expect(landedWebhooks.filter((w) => w.name === '掌柜')).toHaveLength(1);
        expect(bot.calls.filter((c) => c.action === 'send_group_msg' && callText(c).includes('【旁白】'))).toEqual([]);
        expect(logs.join('\n')).toContain('发送结果未知');
        await vi.waitFor(
          () => {
            const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
            expect(Array.isArray(saved.webhookUnknownSeqs) && saved.webhookUnknownSeqs.length).toBe(1);
            expect(saved.webhookAttemptingSeq).toBeUndefined();
          },
          { timeout: 5000 },
        );
        ref1.ac.abort();
        await ref1.task;

        // 重启对照：加载同一状态文件后绝不重发已标未知的旁白
        const ref2 = startRef();
        await vi.waitFor(() => expect(logs.filter((l) => l.includes('由本进程代行'))).toHaveLength(2), { timeout: 8000 });
        await new Promise((r) => setTimeout(r, 400));
        expect(landedWebhooks.filter((w) => w.content === '📖 大雪封门。')).toHaveLength(1);
        expect(bot.calls.filter((c) => c.action === 'send_group_msg' && callText(c).includes('【旁白】'))).toEqual([]);
        expect(bot.calls.filter((c) => c.action === 'send_group_msg' && String(c.params.group_id) === String(parent))).toHaveLength(1);
        ref2.ac.abort();
        await ref2.task;
      } finally {
        await Promise.all([bot.close(), http.close()]);
        runtime.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    40_000,
  );

  it('does not resend an in-flight webhook after a hard restart when webhookAttemptingSeq was persisted', async () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-inflight-restart-'));
    writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
    const stateFile = join(dir, 'round.json');
    const parent = 90911;
    const thread = 90912;
    const engineRoom = 'test:fluxer:90911';
    const refId = '851';
    const p1 = { id: '852', name: '玩家甲' };
    const p2 = { id: '853', name: '玩家乙' };
    const key = 'bgk_synthetic_inflight_restart_key';
    const config = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      scriptsDir: dir,
      seed: 'inflight-restart',
      refereeIds: [refId],
      allowedGroups: [engineRoom],
      auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
    });
    const runtime = createRuntime(config, () => undefined);
    const http = await startHttpServer(runtime, () => undefined);
    const bot = new FakeOneBot();
    const landedWebhooks: { group_id: string; name: string; content: string }[] = [];
    bot.replyFor = (call) => {
      if (call.action === 'fluxer_create_thread') return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
      if (call.action === 'fluxer_webhook_send') {
        landedWebhooks.push({
          group_id: String(call.params.group_id),
          name: String(call.params.name),
          content: String(call.params.content),
        });
      }
      return undefined;
    };
    let releaseHold: (() => void) | undefined;
    let sawAttempting = false;
    bot.beforeReply = async (call) => {
      if (call.action === 'fluxer_webhook_send' && call.params.content === '📖 大雪封门。' && !sawAttempting) {
        // 核对在途前已持久化 webhookAttemptingSeq，并模拟进程在收包前被硬杀（回放该状态文件快照）
        const snap = JSON.parse(readFileSync(stateFile, 'utf8'));
        expect(typeof snap.webhookAttemptingSeq).toBe('number');
        sawAttempting = true;
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
      }
    };
    await bot.start();
    const refActor = { id: refId, name: '裁判' };
    const { summary } = runtime.manager.createGame(refActor, {
      type: 'jubensha',
      groupId: engineRoom,
      joinAs: 'referee',
      options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
    });
    const gameId = summary.game_id;
    runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
    runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
    runtime.manager.startGame(refActor, gameId);

    const logs: string[] = [];
    const startRef = () => {
      const ac = new AbortController();
      const task = runReferee({
        url: http.url,
        key,
        onebotUrl: bot.url,
        groupId: String(parent),
        engineGroupId: engineRoom,
        threadPerGame: true,
        threadStateFile: stateFile,
        npcWebhook: true,
        autoStartSeconds: 0,
        wheelImage: false,
        nightMute: false,
        spectatorMute: false,
        sendGapMs: 0,
        stepWaitSeconds: 1,
        signal: ac.signal,
        log: (l) => logs.push(l),
      });
      return { ac, task };
    };

    try {
      const ref1 = startRef();
      await vi.waitFor(() => expect(sawAttempting).toBe(true), { timeout: 8000 });
      // 截取进程硬停瞬间的持久化快照（seq 未推进、webhookAttemptingSeq 仍在途）
      const crashSnapshot = readFileSync(stateFile, 'utf8');
      ref1.ac.abort();
      releaseHold?.();
      await ref1.task;

      // 恢复硬停瞬间的状态文件并启动新进程：不得重发已落地的旁白，不发文字，后续掌柜正常走 webhook
      writeFileSync(stateFile, crashSnapshot);
      const ref2 = startRef();
      await bot.waitForCall(
        (c) => c.action === 'fluxer_webhook_send' && c.params.group_id === String(thread) && c.params.name === '掌柜',
        10_000,
      );
      expect(landedWebhooks.filter((w) => w.content === '📖 大雪封门。')).toHaveLength(1);
      expect(landedWebhooks.filter((w) => w.name === '掌柜')).toHaveLength(1);
      expect(bot.calls.filter((c) => c.action === 'send_group_msg' && callText(c).includes('【旁白】'))).toEqual([]);
      await vi.waitFor(
        () => {
          const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
          expect(finalState.webhookAttemptingSeq).toBeUndefined();
          expect(finalState.webhookUnknownSeqs).toContain(JSON.parse(crashSnapshot).webhookAttemptingSeq);
        },
        { timeout: 5000 },
      );
      ref2.ac.abort();
      await ref2.task;
    } finally {
      await Promise.all([bot.close(), http.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('does not duplicate a webhook on restart between ACK and cursor persistence (real snapshot seq=4, mark=5)', async () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-ack-restart-'));
    writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
    const stateFile = join(dir, 'round.json');
    const parent = 90921;
    const thread = 90922;
    const engineRoom = 'test:fluxer:90921';
    const refId = '861';
    const p1 = { id: '862', name: '玩家甲' };
    const p2 = { id: '863', name: '玩家乙' };
    const key = 'bgk_synthetic_ack_restart_key';
    const config = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      scriptsDir: dir,
      seed: 'ack-restart',
      refereeIds: [refId],
      allowedGroups: [engineRoom],
      auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
    });
    const runtime = createRuntime(config, () => undefined);
    const http = await startHttpServer(runtime, () => undefined);
    const bot = new FakeOneBot();
    const landedWebhooks: { group_id: string; name: string; content: string }[] = [];
    bot.replyFor = (call) => {
      if (call.action === 'fluxer_create_thread') return { status: 'ok', retcode: 0, data: { thread_group_id: thread } };
      if (call.action === 'fluxer_webhook_send') {
        landedWebhooks.push({
          group_id: String(call.params.group_id),
          name: String(call.params.name),
          content: String(call.params.content),
        });
        return { status: 'ok', retcode: 0, data: { message_id: `wh_ack_${landedWebhooks.length}` } };
      }
      return undefined;
    };
    await bot.start();
    const refActor = { id: refId, name: '裁判' };
    const { summary } = runtime.manager.createGame(refActor, {
      type: 'jubensha',
      groupId: engineRoom,
      joinAs: 'referee',
      options: { script: 'synth_npc_e2e', stage: 'group', random_seats: false, cast: { [p1.id]: 'a', [p2.id]: 'b' } },
    });
    const gameId = summary.game_id;
    runtime.manager.addHuman(refActor, gameId, { userId: p1.id, name: p1.name });
    runtime.manager.addHuman(refActor, gameId, { userId: p2.id, name: p2.name });
    runtime.manager.startGame(refActor, gameId);

    const logs: string[] = [];
    const startRef = (sendGapMs: number) => {
      const ac = new AbortController();
      const task = runReferee({
        url: http.url,
        key,
        onebotUrl: bot.url,
        groupId: String(parent),
        engineGroupId: engineRoom,
        threadPerGame: true,
        threadStateFile: stateFile,
        npcWebhook: true,
        autoStartSeconds: 0,
        wheelImage: false,
        nightMute: false,
        spectatorMute: false,
        sendGapMs,
        stepWaitSeconds: 1,
        signal: ac.signal,
        log: (l) => logs.push(l),
      });
      return { ac, task };
    };

    try {
      // sendGapMs 拉开 sendGroupAs 收到 ACK 与 deliverStep 推进游标落盘之间的真实窗口
      const ref1 = startRef(500);
      await bot.waitForCall(
        (c) => c.action === 'fluxer_webhook_send' && c.params.group_id === String(thread) && c.params.content === '📖 大雪封门。',
        10_000,
      );
      let ackSnapshot = '';
      await vi.waitFor(
        () => {
          const raw = readFileSync(stateFile, 'utf8');
          const snap = JSON.parse(raw);
          expect(snap.seq).toBe(4);
          expect(snap.webhookAttemptingSeq).toBe(5);
          expect(snap.webhookConfirmedSeq).toBe(5);
          ackSnapshot = raw;
        },
        { interval: 10, timeout: 5000 },
      );
      ref1.ac.abort();
      await ref1.task;

      // 恢复 ACK 后、游标落盘前的真实快照（seq=4、标记 5）并重启：不重发旁白、不退回文字、后续掌柜正常送达
      expect(landedWebhooks.filter((w) => w.content === '📖 大雪封门。')).toHaveLength(1);
      expect(landedWebhooks.filter((w) => w.name === '掌柜')).toHaveLength(0);
      writeFileSync(stateFile, ackSnapshot);
      const ref2 = startRef(0);
      await bot.waitForCall(
        (c) => c.action === 'fluxer_webhook_send' && c.params.group_id === String(thread) && c.params.name === '掌柜',
        10_000,
      );
      expect(landedWebhooks.filter((w) => w.content === '📖 大雪封门。')).toHaveLength(1);
      expect(landedWebhooks.filter((w) => w.name === '掌柜')).toHaveLength(1);
      expect(bot.calls.filter((c) => c.action === 'send_group_msg' && callText(c).includes('【旁白】'))).toEqual([]);
      expect(bot.calls.filter((c) => c.action === 'send_group_msg' && String(c.params.group_id) === String(parent))).toHaveLength(1);
      await vi.waitFor(
        () => {
          const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
          expect(finalState.seq).toBeGreaterThanOrEqual(6);
          expect(finalState.webhookAttemptingSeq).toBeUndefined();
          expect(finalState.webhookConfirmedSeq).toBeUndefined();
          expect(finalState.webhookUnknownSeqs).toBeUndefined();
        },
        { timeout: 5000 },
      );
      ref2.ac.abort();
      await ref2.task;
    } finally {
      await Promise.all([bot.close(), http.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('routes web stage mirrors to the thread (not webhook and not parent) when both switches are enabled', async () => {
    mkdirSync(TMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TMP_ROOT, 'npc-webhook-web-thread-'));
    writeFileSync(join(dir, 'synth.json'), JSON.stringify(SYNTH_SCRIPT));
    const stateFile = join(dir, 'round.json');
    const parent = 90801;
    const thread = 90802;
    const engineRoom = 'test:fluxer:90801';
    const refId = '831';
    const b1 = { id: '832', name: '甲AI' };
    const b2 = { id: '833', name: '乙AI' };
    const key = 'bgk_synthetic_web_mirror_key';
    const config = configSchema.parse({
      host: '127.0.0.1',
      port: 0,
      stateFile: null,
      scriptsDir: dir,
      seed: 'web-mirror-thread',
      refereeIds: [refId],
      allowedGroups: [engineRoom],
      auth: { mode: 'keys', agents: [{ key, id: refId, name: '裁判' }] },
    });
    const runtime = createRuntime(config, () => undefined);
    const http = await startHttpServer(runtime, () => undefined);
    const bot = new FakeOneBot();
    bot.replyFor = (call) =>
      call.action === 'fluxer_create_thread' ? { status: 'ok', retcode: 0, data: { thread_group_id: thread } } : undefined;
    await bot.start();
    const ac = new AbortController();
    const refTask = runReferee({
      url: http.url,
      key,
      onebotUrl: bot.url,
      groupId: String(parent),
      engineGroupId: engineRoom,
      threadPerGame: true,
      threadStateFile: stateFile,
      npcWebhook: true,
      autoStartSeconds: 0,
      wheelImage: false,
      nightMute: false,
      spectatorMute: false,
      sendGapMs: 0,
      stepWaitSeconds: 1,
      signal: ac.signal,
      log: () => undefined,
    });
    try {
      await bot.waitForConnection();
      const refActor = { id: refId, name: '裁判' };
      const { summary } = runtime.manager.createGame(refActor, {
        type: 'jubensha',
        groupId: engineRoom,
        joinAs: 'referee',
        options: { script: 'synth_npc_e2e', stage: 'web', random_seats: false, cast: { [b1.id]: 'a', [b2.id]: 'b' } },
      });
      const gameId = summary.game_id;
      runtime.manager.joinGame(b1, gameId, { as: 'player', selfPost: false });
      runtime.manager.joinGame(b2, gameId, { as: 'player', selfPost: false });
      runtime.manager.startGame(refActor, gameId);
      const rec = runtime.manager.getRecord(gameId);
      await vi.waitFor(() => expect(rec.phase?.key === 'intro' && rec.phase.openedAt !== null).toBe(true), { timeout: 8000 });
      runtime.manager.act(b1, gameId, { action: 'speech', text: '网页镜像台词' });
      await bot.waitForCall((c) => c.action === 'send_group_msg' && c.params.group_id === thread && callText(c).includes('网页镜像台词'), 8000);
      expect(bot.calls.filter((c) => c.action === 'fluxer_webhook_send')).toEqual([]);
      expect(bot.calls.filter((c) => c.action === 'send_group_msg' && String(c.params.group_id) === String(parent))).toHaveLength(1);
    } finally {
      ac.abort();
      await refTask;
      await Promise.all([bot.close(), http.close()]);
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);
});
