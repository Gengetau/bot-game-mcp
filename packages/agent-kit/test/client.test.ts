import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configSchema, createRuntime, startHttpServer, type HttpHandle, type Runtime } from 'bot-game-mcp';
import { BotGameClient, ToolError, parseToolErrorText, playerPrompt, waitForTurn, type PlayerView } from '../src/index.js';

const KEY_A = 'bgk_test_key_A_0000000000';
const KEY_B = 'bgk_test_key_B_0000000000';

let rt: Runtime;
let http: HttpHandle;

beforeAll(async () => {
  const config = configSchema.parse({
    host: '127.0.0.1',
    port: 0,
    stateFile: null,
    seed: 'agent-kit',
    auth: {
      mode: 'keys',
      adminKeys: [],
      agents: [
        { key: KEY_A, id: '1001', name: '甲' },
        { key: KEY_B, id: '1002', name: '乙' },
      ],
    },
  });
  rt = createRuntime(config, () => undefined);
  http = await startHttpServer(rt, () => undefined);
});

afterAll(async () => {
  await http.close();
  rt.close();
});

const guessFrom = (view: PlayerView): number => {
  const m = /"number":\s*(\d+)/.exec(view.todo?.actions[0]?.example ?? '');
  if (!m) throw new Error(`todo 里没有猜数示例：${JSON.stringify(view.todo)}`);
  return Number(m[1]);
};

describe('agent-kit 客户端', () => {
  it('两个代码玩家用客户端打完一局数字炸弹', async () => {
    const a = await BotGameClient.connect({ url: http.url, key: KEY_A });
    const b = await BotGameClient.connect({ url: http.url, key: KEY_B });
    try {
      expect((await a.whoami()).identity.name).toBe('甲');
      const created = await a.createGame({
        game_type: 'number_bomb',
        group_id: 'g1',
        join_as: 'player',
        auto_referee: true,
        options: { min: 0, max: 12, mode: 'single' },
      });
      const id: string = created.summary.game_id;
      await b.joinGame(id, { as: 'player' });
      await a.startGame(id);

      // 开局后恰好一个人有回合；另一个人此时 act 会被引擎拒绝
      const va = await a.getMyView({ gameId: id });
      const vb = await b.getMyView({ gameId: id });
      expect(Boolean(va.your_turn) !== Boolean(vb.your_turn)).toBe(true);
      const [mover, waiter] = va.your_turn ? [a, b] : [b, a];
      await expect(waiter.act({ action: 'guess', number: 5 }, id)).rejects.toBeInstanceOf(ToolError);
      const turn = await waitForTurn(mover, id, { waitSeconds: 1 });
      expect(turn.your_turn).toBe(true);
      expect(turn.todo?.kind).toBeDefined();

      let status = 'running';
      for (let i = 0; i < 40 && status === 'running'; i++) {
        for (const c of [a, b]) {
          const v = await c.getMyView({ gameId: id });
          status = v.game.status;
          if (status !== 'running') break;
          if (v.your_turn) await c.act({ action: 'guess', number: guessFrom(v) }, id);
        }
      }
      expect(status).toBe('ended');
      const log = await a.getGameLog({ gameId: id });
      expect(log.complete_replay).toBe(true);
      expect(log.result).toBeDefined();
      expect(log.events.map((e: { seq: number }) => e.seq)).toEqual(log.events.map((_: unknown, i: number) => i + 1));

      // 对局结束后：includeFinished=false 不含已结束对局，includeFinished=true 传 include_finished:true 可查到
      const activeList = await a.listGames('g1', false);
      expect(activeList.games.some((g: { game_id: string }) => g.game_id === id)).toBe(false);
      const allList = await a.listGames('g1', true);
      expect(allList.games.some((g: { game_id: string }) => g.game_id === id)).toBe(true);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('listGames 传 include_finished: true 而非旧笔误 all: true', async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const c: any = Object.create(BotGameClient.prototype);
    c.call = async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { games: [] };
    };
    await (c as BotGameClient).listGames('g1', true);
    await (c as BotGameClient).listGames('g1', false);
    await (c as BotGameClient).listGames(undefined, true);
    expect(calls).toEqual([
      { name: 'list_games', args: { group_id: 'g1', include_finished: true } },
      { name: 'list_games', args: { group_id: 'g1' } },
      { name: 'list_games', args: { include_finished: true } },
    ]);
  });

  it('callRaw 返回原始文本不做 JSON.parse，出错照旧抛 ToolError', async () => {
    const c: any = Object.create(BotGameClient.prototype);
    c.timeoutMs = 5000;
    c.client = {
      callTool: async ({ name }: { name: string }) => {
        if (name === 'world_view') {
          return { content: [{ type: 'text', text: '【晴空都】周六 14:32\n你在：喫茶「灯」' }] };
        }
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: '❌ 数量不对\n{"code":"BAD_REQUEST","reason":"bad_quantity","say":"数量不对","fix":"请传正整数","example":{"type":"buy","sku":"coffee","qty":1}}\n💡 请传正整数\n(code: BAD_REQUEST)',
            },
          ],
        };
      },
    };
    const raw = await (c as BotGameClient).callRaw('world_view', { format: 'text' });
    expect(raw).toBe('【晴空都】周六 14:32\n你在：喫茶「灯」');

    await expect((c as BotGameClient).callRaw('world_act', {})).rejects.toMatchObject({
      name: 'ToolError',
      code: 'BAD_REQUEST',
      message: '数量不对',
    });
  });

  it('parseToolErrorText 兼容 V2.0 统一报错信封与旧格式', () => {
    const v2 = parseToolErrorText(
      [
        '❌ 动作太密了，歇一会儿再来。',
        JSON.stringify({
          code: 'RATE_LIMITED',
          reason: 'act_hourly',
          say: '动作太密了，歇一会儿再来。',
          fix: '等到可重试时刻后携带同一个 request_id 重试。',
          example: { type: 'say', text: '你好' },
          retry_at_ms: 1794930060000,
        }),
        '💡 等到可重试时刻后携带同一个 request_id 重试。',
        '(code: RATE_LIMITED)',
      ].join('\n'),
    );
    expect(v2.code).toBe('RATE_LIMITED');
    expect(v2.reason).toBe('act_hourly');
    expect(v2.say).toBe('动作太密了，歇一会儿再来。');
    expect(v2.fix).toBe('等到可重试时刻后携带同一个 request_id 重试。');
    expect(v2.hint).toBe('等到可重试时刻后携带同一个 request_id 重试。');
    expect(v2.example).toEqual({ type: 'say', text: '你好' });
    expect(v2.retryAtMs).toBe(1794930060000);

    // 纯 JSON 信封格式同样兼容
    const pureJson = parseToolErrorText(
      JSON.stringify({
        code: 'BAD_REQUEST',
        reason: 'missing_sku',
        say: '缺少商品编号',
        fix: '请从 here.goods 挑选 sku',
        example: { type: 'buy', sku: 'coffee', qty: 1 },
      }),
    );
    expect(pureJson.code).toBe('BAD_REQUEST');
    expect(pureJson.message).toBe('缺少商品编号');
    expect(pureJson.reason).toBe('missing_sku');
    expect(pureJson.fix).toBe('请从 here.goods 挑选 sku');
    expect(pureJson.example).toEqual({ type: 'buy', sku: 'coffee', qty: 1 });

    // 旧格式向后兼容
    const legacy = parseToolErrorText('❌ 余额不足\n{"reason":"insufficient_funds"}\n💡 看看钱包\n(code: PRECONDITION_FAILED)');
    expect(legacy.message).toBe('余额不足');
    expect(legacy.code).toBe('PRECONDITION_FAILED');
    expect(legacy.reason).toBe('insufficient_funds');
    expect(legacy.hint).toBe('看看钱包');
    expect(legacy.data).toEqual({ reason: 'insufficient_funds' });
  });

  it('getMyViewSection 只发 game_id、section、page（page 没给就不带）', async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const c: any = Object.create(BotGameClient.prototype);
    c.call = async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { ok: true };
    };
    await (c as BotGameClient).getMyViewSection('JB-1', 'role:3', 2);
    await (c as BotGameClient).getMyViewSection('JB-1', 'find:钥匙');
    expect(calls).toEqual([
      { name: 'get_my_view', args: { game_id: 'JB-1', section: 'role:3', page: 2 } },
      { name: 'get_my_view', args: { game_id: 'JB-1', section: 'find:钥匙' } },
    ]);
  });

  it('prompts/player-zh.md 和代码里的提示词一致', () => {
    const md = readFileSync(new URL('../prompts/player-zh.md', import.meta.url), 'utf8');
    expect(md.trim()).toBe(playerPrompt({ toolPrefix: '{p}' }).trim());
  });
});
