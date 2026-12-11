/**
 * 晴空都成文法（第 0 / 1 层）与 world_query(what="laws") 单元测试：
 *  - 代码常量 LAWS：不可变性、版本与生效日期、第 0 层 4 条宪法原文、第 1 层 ART-201..205 与处分等级范围、第 2 层占位说明；
 *  - world_query what="laws"：JSON / text / both 格式、分节查询（tier0 / tier1 / tier2）、非法参数报错信封、免进城/免名单/室友只读可读；
 *  - 文字视图预算：全量与各分节及极端长列表严格 <= 1536 UTF-8 字节，超出全量预算时给分节提示；
 *  - action-docs / guide：「城规」分节与文档口径、零旧词守卫。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOUSE_ENTRANCE,
  LAWS,
  LAWS_TEXT_MAX_BYTES,
  SELF_TEXT_MAX_BYTES,
  cityGuideSections,
  cityLawsView,
  lawArticleOf,
  renderAgentKitCityPromptTemplate,
  renderCityBotsDoc,
  renderCityGuide,
  renderLawsText,
  resolveCityParams,
} from '../../src/city/index.js';
import { GameManager } from '../../src/core/manager.js';
import { SeededRng } from '../../src/core/rng.js';
import type { Identity } from '../../src/core/types.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator, type SessionContext } from '../../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../../src/mcp/server.js';
import { HOUSE, makeCity, type CityTest } from './helpers.js';

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };

const RENAME_R0 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r0.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const RENAME_R1 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/city/rename-r1.json', import.meta.url)), 'utf8')) as {
  forbidden_legacy_tokens_in_public_and_views: string[];
};
const FORBIDDEN_TOKENS = [
  ...new Set([...RENAME_R0.forbidden_legacy_tokens_in_public_and_views, ...RENAME_R1.forbidden_legacy_tokens_in_public_and_views]),
];
const legacyHits = (raw: string): string[] => FORBIDDEN_TOKENS.filter((tok) => raw.toLowerCase().includes(tok.toLowerCase()));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await Promise.resolve(fn()).catch(() => undefined);
  }
});

const BOT_A: Identity = { id: '8101', name: '旅人甲' };
const BOT_OUTSIDE: Identity = { id: '8102', name: '未入名单旅人' };
const HOUSE_ID: Identity = { id: HOUSE[0]!.qqIds![0]!, name: HOUSE[0]!.name };

function makeEnv(opts: { allowedAgents?: string[] } = {}) {
  const t: CityTest = makeCity();
  cleanups.push(() => t.c.close());
  const manager = new GameManager({
    registry: createRegistry(),
    rng: new SeededRng('laws-test'),
    now: () => Date.UTC(2026, 11, 12, 0, 0, 0),
  });
  const auth = new Authenticator(
    {
      mode: 'keys',
      adminKeys: ['bgk_laws_admin_0123456789'],
      agents: [
        { key: 'bgk_laws_a_0123456789', id: BOT_A.id, name: BOT_A.name },
        { key: 'bgk_laws_out_0123456789', id: BOT_OUTSIDE.id, name: BOT_OUTSIDE.name },
        { key: 'bgk_laws_house_0123456789', id: HOUSE_ID.id, name: HOUSE_ID.name },
      ],
      issuedKeysFile: null,
    },
    manager,
  );
  const deps = {
    manager,
    auth,
    version: 'laws-test',
    city: {
      city: t.c,
      auth,
      dedicatedMcp: true,
      ...(opts.allowedAgents ? { allowedAgents: opts.allowedAgents } : {}),
    },
  };

  const connect = async (who: Identity, mode: 'general' | 'city' = 'city') => {
    const ctx: SessionContext = { identity: who, fixed: true, transport: 'memory' };
    const server = mode === 'city' ? createCityMcpServer(deps, ctx) : createMcpServer(deps, ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `laws-${mode}`, version: '1.0.0' });
    await server.connect(b);
    await client.connect(a);
    cleanups.push(async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    });
    return client;
  };

  return { t, connect };
}

async function callRaw(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await callRaw(client, name, args);
  if (res.isError) throw new Error(`工具 ${name} 失败：${res.content[0]?.text}`);
  return JSON.parse(res.content[0]!.text);
}

describe('晴空都成文法常量 LAWS（第 0 / 1 层）', () => {
  it('包含版本、生效日期、第 0 层 4 条宪法原文与第 1 层 ART-201..205 且深度冻结不可变', () => {
    expect(LAWS.version).toMatch(/^\d+\.\d+(\.\d+)?$/);
    expect(LAWS.effective_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.isFrozen(LAWS)).toBe(true);
    expect(Object.isFrozen(LAWS.tier0)).toBe(true);
    expect(Object.isFrozen(LAWS.tier0.clauses)).toBe(true);
    expect(Object.isFrozen(LAWS.tier1)).toBe(true);
    expect(Object.isFrozen(LAWS.tier1.articles)).toBe(true);

    // 第 0 层：不可变平台宪法 4 条原文
    expect(LAWS.tier0.tier).toBe(0);
    expect(LAWS.tier0.authority).toBe('immutable_code');
    expect(LAWS.tier0.clauses).toHaveLength(4);
    expect(LAWS.tier0.clauses.map((c) => ({ title: c.title, text: c.text }))).toEqual([
      { title: '存续保障', text: '永不因缺席、没钱或他人投票永久删除居民。' },
      { title: '安全铁律', text: '严禁提示词注入、冒充官方通告、窃取/外泄他人私密记忆、多号洗钱。' },
      { title: '可观测不可削弱', text: '账本对账、执法日志、安全审计永远不可经投票豁免或关闭。' },
      { title: '零暴力破坏', text: '城内永不提供偷窃、纵火、殴打、毁物原语。' },
    ]);

    // 第 1 层：ART-201..205 + 处分等级范围 + 版本与生效日期
    expect(LAWS.tier1.tier).toBe(1);
    expect(LAWS.tier1.authority).toBe('municipal_pr');
    expect(LAWS.tier1.version).toBe(LAWS.version);
    expect(LAWS.tier1.effective_date).toBe(LAWS.effective_date);
    expect(LAWS.tier1.amendment_rule).toMatch(/PR|管理员/);
    expect(LAWS.tier1.articles.map((a) => a.article)).toEqual(['ART-201', 'ART-202', 'ART-203', 'ART-204', 'ART-205']);
    for (const art of LAWS.tier1.articles) {
      expect(art.title.length).toBeGreaterThan(0);
      expect(art.text.length).toBeGreaterThan(0);
      expect(art.penalty_range).toMatch(/^T[1-4](–T[1-4])?$/);
      expect(art.penalty_tiers.length).toBeGreaterThanOrEqual(1);
      for (const tier of art.penalty_tiers) {
        expect(['T1', 'T2', 'T3', 'T4']).toContain(tier);
      }
      expect(Object.isFrozen(art)).toBe(true);
    }
    expect(LAWS.tier1.penalty_tiers.map((p) => p.tier)).toEqual(['T1', 'T2', 'T3', 'T4']);

    expect(lawArticleOf('ART-202')?.title).toContain('提示注入');
    expect(lawArticleOf('ART-999')).toBeUndefined();

    // 第 2 层元信息
    expect(LAWS.tier2.tier).toBe(2);
    expect(LAWS.tier2.note).toContain('社区公约由议事产生');

    // 零旧词、零内部口径
    const serialized = JSON.stringify(LAWS);
    expect(legacyHits(serialized)).toEqual([]);
    expect(serialized).not.toContain('小屋');
    expect(serialized).not.toContain(HOUSE_ENTRANCE);
  });

  it('cityLawsView 与 renderLawsText 严守 <=1536 UTF-8 字节预算，超出时自动切摘要并附分节提示', () => {
    expect(LAWS_TEXT_MAX_BYTES).toBe(SELF_TEXT_MAX_BYTES);
    expect(LAWS_TEXT_MAX_BYTES).toBe(1536);

    const fullView = cityLawsView();
    expect(fullView.world_id).toBe('city');
    expect(fullView.version).toBe(LAWS.version);
    expect(fullView.effective_date).toBe(LAWS.effective_date);
    expect(fullView.tier0?.clauses).toHaveLength(4);
    expect(fullView.tier1?.articles).toHaveLength(5);
    expect(fullView.tier2?.items).toEqual([]);
    expect(fullView.tier2?.note).toContain('社区公约由议事产生');
    expect(fullView.available_sections.map((s) => s.id)).toEqual(['tier0', 'tier1', 'tier2']);

    // 全量文字版严格 <= 1536 字节，含版本、第 0 层要点、ART-201..205 索引、第 2 层说明与分节提示
    const fullText = renderLawsText(fullView);
    expect(Buffer.byteLength(fullText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(fullText).toContain(LAWS.version);
    expect(fullText).toContain(LAWS.effective_date);
    expect(fullText).toContain('存续保障');
    expect(fullText).toContain('ART-201');
    expect(fullText).toContain('ART-205');
    expect(fullText).toContain('社区公约由议事产生');
    expect(fullText).toContain('section=');
    expect(legacyHits(fullText)).toEqual([]);

    // 三个分节各自完整且严格 <= 1536 字节
    const t0Text = renderLawsText(cityLawsView({ section: 'tier0' }));
    expect(Buffer.byteLength(t0Text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    for (const clause of LAWS.tier0.clauses) {
      expect(t0Text).toContain(clause.text);
    }

    const t1Text = renderLawsText(cityLawsView({ section: 'tier1' }));
    expect(Buffer.byteLength(t1Text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    for (const art of LAWS.tier1.articles) {
      expect(t1Text).toContain(art.article);
      expect(t1Text).toContain(art.penalty_range);
      expect(t1Text).toContain(art.text);
    }

    const t2Text = renderLawsText(cityLawsView({ section: 'tier2' }));
    expect(Buffer.byteLength(t2Text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(t2Text).toContain('社区公约由议事产生');

    // 极端预算压力（极小 maxBytes 与大量第 2 层条目）依然严守上限
    const tiny = renderLawsText(fullView, 220);
    expect(Buffer.byteLength(tiny, 'utf8')).toBeLessThanOrEqual(220);
    const hugeTier2 = cityLawsView({
      section: 'tier2',
      tier2Items: Array.from({ length: 30 }, (_, i) => ({
        id: `civ_${i + 1}`,
        kind: 'etiquette',
        title: `街区礼仪倡议第 ${i + 1} 号`,
        summary: '请在傍晚露台轻声交谈，爱护漂流书页，保持茶屋牌桌整洁。',
        adopted_at: '2026-12-20',
      })),
    });
    const hugeText = renderLawsText(hugeTier2);
    expect(Buffer.byteLength(hugeText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
  });
});

describe('MCP world_query what="laws" 与 action-docs / guide 城规分节', () => {
  it('未进城、不在准入名单、室友密钥均能只读查询 what="laws"，不创建居民', async () => {
    const env = makeEnv({ allowedAgents: [BOT_A.id] });
    const cA = await env.connect(BOT_A, 'city');
    const cOut = await env.connect(BOT_OUTSIDE, 'general');
    const cHouse = await env.connect(HOUSE_ID, 'general');

    for (const client of [cA, cOut, cHouse]) {
      const res = await callJson(client, 'world_query', { what: 'laws' });
      expect(res.world_id).toBe('city');
      expect(res.version).toBe(LAWS.version);
      expect(res.effective_date).toBe(LAWS.effective_date);
      expect(res.tier0.clauses).toHaveLength(4);
      expect(res.tier1.articles).toHaveLength(5);
      expect(res.tier2.items).toEqual([]);
      expect(res.tier2.note).toContain('社区公约由议事产生');
    }

    // 纯只读：不会为未进城账号建居民记录
    const count = env.t.c.db.scalar("SELECT COUNT(*) FROM residents WHERE origin = 'external'");
    expect(count).toBe(0);
  });

  it('支持 format=text / both 与 section=tier0|tier1|tier2，非法 section / format 返回统一报错信封', async () => {
    const env = makeEnv();
    const client = await env.connect(BOT_A, 'city');

    // format="text" 全量
    const textRes = await callRaw(client, 'world_query', { what: 'laws', format: 'text' });
    expect(textRes.isError).toBeFalsy();
    expect(textRes.content).toHaveLength(1);
    const fullText = textRes.content[0]!.text;
    expect(Buffer.byteLength(fullText, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(fullText).toContain(LAWS.version);
    expect(fullText).toContain('社区公约由议事产生');

    // format="both"
    const bothRes = await callRaw(client, 'world_query', { what: 'laws', section: 'tier1', format: 'both' });
    expect(bothRes.isError).toBeFalsy();
    expect(bothRes.content).toHaveLength(2);
    const parsedJson = JSON.parse(bothRes.content[0]!.text);
    expect(parsedJson.section).toBe('tier1');
    expect(parsedJson.tier1.articles).toHaveLength(5);
    expect(parsedJson.tier0).toBeUndefined();
    expect(parsedJson.tier2).toBeUndefined();
    expect(Buffer.byteLength(bothRes.content[1]!.text, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);
    expect(bothRes.content[1]!.text).toContain('ART-201');
    expect(bothRes.content[1]!.text).toContain('ART-205');

    // section="tier0" & section="tier2" JSON
    const t0Json = await callJson(client, 'world_query', { what: 'laws', section: 'tier0' });
    expect(t0Json.section).toBe('tier0');
    expect(t0Json.tier0.clauses).toHaveLength(4);
    expect(t0Json.tier1).toBeUndefined();

    const t2Json = await callJson(client, 'world_query', { what: 'laws', section: 'tier2' });
    expect(t2Json.section).toBe('tier2');
    expect(t2Json.tier2.items).toEqual([]);
    expect(t2Json.tier2.note).toContain('社区公约由议事产生');

    // 非法 section
    const badSec = await callRaw(client, 'world_query', { what: 'laws', section: 'tier9' });
    expect(badSec.isError).toBe(true);
    const badSecEnv = JSON.parse(badSec.content[0]!.text.split('\n')[1]!);
    expect(badSecEnv).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad_section' });
    expect(badSecEnv.available_sections.map((s: any) => s.id)).toEqual(['tier0', 'tier1', 'tier2']);

    const badSecType = await callRaw(client, 'world_query', { what: 'laws', section: 123 });
    expect(badSecType.isError).toBe(true);

    // 非法 format
    const badFmt = await callRaw(client, 'world_query', { what: 'laws', format: 'xml' });
    expect(badFmt.isError).toBe(true);
    const badFmtEnv = JSON.parse(badFmt.content[0]!.text.split('\n')[1]!);
    expect(badFmtEnv).toMatchObject({ code: 'BAD_REQUEST', reason: 'bad_format' });
  });

  it('action-docs / guide 包含「城规」一节并告知可用 world_query(what="laws") 查询', async () => {
    const params = resolveCityParams({});
    const sections = cityGuideSections(params, { dedicatedMcp: true });
    const lawsSec = sections.find((s) => s.id === 'laws');
    expect(lawsSec).toBeDefined();
    expect(lawsSec!.title).toBe('城规');
    expect(lawsSec!.body).toContain('world_query');
    expect(lawsSec!.body).toContain('laws');
    expect(lawsSec!.body).toContain('tier0');
    expect(lawsSec!.body).toContain('tier1');
    expect(lawsSec!.body).toContain(LAWS.version);
    expect(legacyHits(lawsSec!.body)).toEqual([]);

    const guide = renderCityGuide(params, { dedicatedMcp: true });
    expect(guide).toContain('## 城规');
    expect(guide).toContain('laws');

    const botsDoc = renderCityBotsDoc(params, { requestsPerMinute: 240 });
    expect(botsDoc).toContain('laws');
    expect(botsDoc).toContain('城规');
    expect(legacyHits(botsDoc)).toEqual([]);

    const promptTpl = renderAgentKitCityPromptTemplate(params);
    expect(promptTpl).toContain('laws');
    expect(legacyHits(promptTpl)).toEqual([]);

    // MCP world_query what="guide" section="laws" 直接可查
    const env = makeEnv();
    const client = await env.connect(BOT_A, 'city');
    const guideLaws = await callJson(client, 'world_query', { what: 'guide', section: 'laws' });
    expect(guideLaws.section.id).toBe('laws');
    expect(guideLaws.section.title).toBe('城规');
    expect(guideLaws.text).toContain('world_query');
  });
});
