import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect, it, vi } from 'vitest';
import { runReferee } from '../src/index.js';
import { FakeOneBot, callText } from './onebot-fake.js';

const groupId = '12345';
const line = (text: string) => ({ to: 'group', group_id: groupId, text, message: [{ type: 'text', data: { text } }] });
const npc = { kind: 'npc', name: '店员', avatar_url: 'https://example.org/shop.png' };
const narrator = { kind: 'narrator', name: '旁白' };

it.each([undefined, 0, 1403, 1404])('routes two scripted games in order (webhook result %s)', async (code) => {
  const bot = new FakeOneBot();
  await bot.start();
  if (code) {
    bot.failureRetcode = code;
    bot.failWhen = c => c.action === 'fluxer_webhook_send' && c.params.content === '开场';
  }
  const opening = { ...line('开场'), speaker: npc };
  const second = { ...line('落幕'), speaker: narrator };
  const deliveries = [
    opening, line('开场'), { ...opening, to: 'private', user_id: '345' },
    { ...opening, message: [{ type: 'image', data: { file: 'map' } }] },
    { ...opening, mirror: true }, second,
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
    url: 'http://localhost/mcp', onebotUrl: bot.url, groupId, signal: ac.signal,
    npcWebhook: code === undefined ? undefined : true, sendGapMs: 0,
    log: msg => { if (msg === '[onebot] 已连接') connected = true; },
  });
  try {
    await bot.waitForCall(c => callText(c) === '结束');
    const routed = bot.calls.map(c => c.action === 'fluxer_webhook_send' ? c.params : [c.action, callText(c)]);
    const group = (s: string) => ['send_group_msg', s];
    const firstHook = { group_id: groupId, name: npc.name, avatar_url: npc.avatar_url, content: '开场' };
    const secondHook = { group_id: groupId, name: narrator.name, content: '落幕' };
    expect(routed).toEqual([
      ...(code === undefined ? [group('开场')] : [firstHook]),
      ...(code ? [group('【店员】开场')] : []),
      group('开场'), ['send_private_msg', '开场'], group('[image]'), group('开场'),
      code === undefined ? group('落幕') : code ? group('【旁白】落幕') : secondHook,
      code === undefined ? group('落幕') : secondHook, group('结束'),
    ]);
  } finally {
    ac.abort();
    await done;
    await bot.close();
    vi.restoreAllMocks();
  }
});
