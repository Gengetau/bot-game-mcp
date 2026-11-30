import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { bot, identityOf } from '../helpers.js';
import { X1, driveSamples, rig, synth } from './jubensha-views-helpers.js';

it('get_game_log 分页按本席视图整理，默认页逐字节兼容，末条 seq 可继续补读', async () => {
  const g = rig(synth({ ...X1, actPriv: 5000 }));
  const seat = 1;
  const me = identityOf(g.rec, seat);
  const auth = new Authenticator({ mode: 'open', adminKeys: [], agents: [] }, g.manager);
  const server = createMcpServer({ manager: g.manager, auth, version: 'test' }, { identity: me, fixed: true, transport: 'memory' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'log-test', version: '1' });
  await server.connect(b);
  await client.connect(a);
  const speech = '我记得这段对话。'.repeat(20);
  const checkPages = async (baselineDigest: string) => {
    const expected = g.view(seat, { fullLog: true }).new_events;
    const spectator = bot('observer');
    expect(g.manager.getLog(spectator, g.gameId, { view: 'agent' })).toEqual(g.manager.getLog(spectator, g.gameId));
    let since = 0;
    let rawChars = 0;
    let agentChars = 0;
    const digest = createHash('sha256');
    const limit = 7;
    do {
      const raw = g.manager.getLog(me, g.gameId, { sinceSeq: since, limit });
      digest.update(JSON.stringify(raw));
      const reply = await client.callTool({ name: 'get_game_log', arguments: { game_id: g.gameId, since_seq: since, limit, view: 'agent' } });
      expect(reply.isError).toBeFalsy();
      const page = JSON.parse((reply.content as { text: string }[])[0]!.text);
      expect(page).toEqual({ ...raw, events: expected.slice(since, since + limit) });
      rawChars += raw.events.reduce((n, e) => n + [...e.text].length, 0);
      agentChars += page.events.reduce((n: number, e: { text: string }) => n + [...e.text].length, 0);
      expect(page.events.at(-1)?.seq).toBe(raw.events.at(-1)?.seq);
      if (!page.has_more) break;
      expect(page.events.at(-1).seq).toBeGreaterThan(since);
      since = page.events.at(-1).seq;
    } while (since < expected.length);
    // 固定种子的原文分页 JSON，摘要取自引入 view 参数前的引擎。
    expect(digest.digest('hex')).toBe(baselineDigest);
    return { rawChars, agentChars };
  };
  try {
    await checkPages('789c72cf7339b3a4e380cd8442b0b3c115134e787b5f8187d233d2b2f1868cbd');
    driveSamples(g, { onTag: tag => {
      if (tag === 'discuss#0') g.act(seat, { action: 'speech', text: speech });
    } });
    expect(g.rec.status).toBe('ended');
    const replay = g.view(seat, { fullLog: true }).new_events;
    expect(replay.some((e: any) => e.kind === 'speech' && e.text.includes(speech))).toBe(true);
    const counts = await checkPages('5ba8b5529d86e5243ace4e9a19c06d7e31be6398e4c4f544077a8c4c9cd9e0f9');
    expect(counts.agentChars).toBeLessThan(counts.rawChars);
  } finally {
    await client.close();
    await server.close();
  }
});
