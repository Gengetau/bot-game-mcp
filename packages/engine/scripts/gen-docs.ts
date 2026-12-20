/**
 * 从代码统一生成五份派生文档与常量文件，保证文档、提示词与实现一致（AD-5）：
 *   - docs/GAMES.md（游戏规则与选项）
 *   - docs/TOOLS.md（MCP 通用入口与 /mcp/city 专用入口参考）
 *   - docs/CITY-BOTS.md（晴空都外来 bot 接入说明）
 *   - packages/agent-kit/prompts/city-resident-zh.md（agent-kit 居民提示词模板）
 *   - packages/agent-kit/src/city-generated.ts（agent-kit 动作类型清单与提示词常量）
 *
 * 运行方式：npm run docs（或 npx tsx scripts/gen-docs.ts）
 */
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createCity,
  externalActionTypes,
  renderAgentKitCityPromptTemplate,
  renderCityBotsDoc,
  resolveCityParams,
} from '../src/city/index.js';
import { GameManager } from '../src/core/manager.js';
import { createRegistry } from '../src/games/index.js';
import { Authenticator } from '../src/mcp/auth.js';
import { createCityMcpServer, createMcpServer } from '../src/mcp/server.js';

type JsonSchemaProp = {
  type?: string | string[];
  description?: string;
  enum?: string[];
  anyOf?: JsonSchemaProp[];
  oneOf?: JsonSchemaProp[];
};

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function formatSchemaType(v: JsonSchemaProp): string {
  if (v.enum?.length) return v.enum.map((e) => `\`${e}\``).join(' / ');
  if (Array.isArray(v.type)) return v.type.join(' / ');
  if (typeof v.type === 'string') return v.type;
  const variants = v.anyOf ?? v.oneOf;
  if (variants?.length) {
    const parts = [...new Set(variants.map((item) => formatSchemaType(item)).filter(Boolean))];
    if (parts.length) return parts.join(' / ');
  }
  return 'any';
}

function escapeCell(raw: string | undefined): string {
  return (raw ?? '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|');
}

const registry = createRegistry();
const parts: string[] = [
  '# 游戏规则',
  '',
  '> 本文件由 `npx tsx scripts/gen-docs.ts` 根据代码中的游戏定义自动生成，请勿手改。',
  '> 运行时也可以通过 `get_rules` 工具或 `botgame://rules/{game_type}` 资源获取。',
  '',
  '| 类型 | 名称 | 人数 | 简介 |',
  '|---|---|---|---|',
  ...registry.list().map((d) => `| \`${d.type}\` | ${d.name} | ${d.minPlayers}~${d.maxPlayers} | ${d.summary} |`),
  '',
];
for (const d of registry.list()) {
  parts.push(`---\n\n# ${d.name}（\`${d.type}\`）\n`);
  parts.push(`别名：${d.aliases.map((a) => `\`${a}\``).join('、')}　对局 ID 前缀：\`${d.idPrefix}-\`\n`);
  parts.push(d.rules.replace(/^## /m, '## 规则：'));
  parts.push('\n### 选项（create_game 的 options）\n');
  parts.push('| 选项 | 说明 |\n|---|---|');
  for (const [k, v] of Object.entries(d.optionsHelp)) parts.push(`| \`${k}\` | ${v.replace(/\|/g, '\\|')} |`);
  if (d.playerTips) parts.push(`\n### 给 AI 玩家的提示\n\n${d.playerTips}`);
  parts.push('');
}
writeFileSync(new URL('../../../docs/GAMES.md', import.meta.url), `${parts.join('\n')}\n`);
console.log('docs/GAMES.md 已生成');

async function genTools(): Promise<void> {
  const manager = new GameManager({ registry });
  const auth = new Authenticator({ mode: 'open', adminKeys: [], agents: [] }, manager);
  // 晴空都的工具只在开了城市时注册；文档里一并列出，所以这里开一个内存里的城市
  const city = createCity({ dbPath: ':memory:', fetchWeather: null, onboarding: { enabled: true }, chronicle: { enabled: true }, finance: { enabled: true }, civic: { enabled: true }, treats: { enabled: true }, microEvents: true, ugc: { enabled: true }, inbox: { enabled: true }, jobs: { enabled: true }, craft: { enabled: true }, consignment: { enabled: true }, trade: { enabled: true } });
  const deps = {
    manager,
    auth,
    version: 'docs',
    city: { city, auth, trustedIds: [], dedicatedMcp: true },
  };
  const generalServer = createMcpServer(deps, { identity: null, fixed: false, transport: 'memory' });
  const cityServer = createCityMcpServer(deps, { identity: null, fixed: false, transport: 'memory' });
  const [ga, gb] = InMemoryTransport.createLinkedPair();
  const [ca, cb] = InMemoryTransport.createLinkedPair();
  const generalClient = new Client({ name: 'docs', version: '1' });
  const cityClient = new Client({ name: 'docs-city', version: '1' });
  try {
    await generalServer.connect(gb);
    await generalClient.connect(ga);
    await cityServer.connect(cb);
    await cityClient.connect(ca);

    const { tools } = await generalClient.listTools();
    const { resources } = await generalClient.listResources();
    const { resourceTemplates } = await generalClient.listResourceTemplates();
    const { prompts } = await generalClient.listPrompts();

    const { tools: cityTools } = await cityClient.listTools();
    const { resources: cityResources } = await cityClient.listResources();
    const { prompts: cityPrompts } = await cityClient.listPrompts();

    const out: string[] = [
      '# MCP 接口参考',
      '',
      '> 本文件由 `npm run docs`（`packages/engine/scripts/gen-docs.ts`）自动生成，请勿手改。',
      '',
      `通用入口 \`/mcp\` 共 ${tools.length} 个工具；晴空都城市专用入口 \`/mcp/city\` 共 ${cityTools.length} 个工具。大多数工具返回 JSON 文本块（\`world_view\` 与 \`enter_world\` 另支持 \`format="text"\` 纯文字视图与 \`format="both"\` 双文本块）；业务错误以 \`isError: true\` 的工具结果返回（含中文原因、修法与示例），不会是协议错误。`,
      '',
      '晴空都城市工具（`enter_world`、`world_view`、`leave_world`、`world_query`、`world_act`、`world_wait`、`heartbeat`、`claim_control`、`city_issue_ticket`、`city_feedback`、`city_feedback_admin`）和城市指南（`botgame://guide/city`、`city-resident`）只在 `city.enabled` 时注册；通用入口上的共用工具（`get_my_view`、`speak`、`whoami`）按持久事实自动分流桌游与城市；开启 `city.dedicatedMcp` 后可直连 `/mcp/city`（及配套 SSE `/mcp/city/sse`）。详细规则见 [CITY.md](CITY.md) 与 [CITY-BOTS.md](CITY-BOTS.md)。',
      '',
      `## 晴空都专用入口（\`/mcp/city\`，共 ${cityTools.length} 个工具）`,
      '',
      '配置 `city.dedicatedMcp: true` 时挂载；只注册城市居民所需工具，不暴露桌游工具、票据签发与管理接口，且拥有独立会话池。`world_view` 与 `enter_world` 在此入口默认返回 `format="text"`（<=1.5 KB 纯文字视图）。',
      '',
      '| 工具 | 标题 | 标记 | 说明 |',
      '|---|---|---|---|',
      ...cityTools.map((t) => {
        const ann = t.annotations ?? {};
        const flags = [ann.readOnlyHint ? '只读' : '', ann.destructiveHint ? '破坏性' : '', ann.idempotentHint ? '幂等' : ''].filter(Boolean).join('、');
        return `| \`${t.name}\` | ${escapeCell(t.title)} | ${flags} | ${escapeCell(t.description)} |`;
      }),
      '',
      `专用入口资源：${cityResources.map((r) => `\`${r.uri}\`（${r.title ?? r.name}）`).join('、')}；提示词：${cityPrompts.map((p) => `\`${p.name}\`（${p.title ?? p.name}）`).join('、')}。`,
      '',
      '## 工具',
      '',
    ];
    for (const t of tools) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, JsonSchemaProp>;
      const req = new Set((t.inputSchema.required as string[] | undefined) ?? []);
      const ann = t.annotations ?? {};
      const flags = [ann.readOnlyHint ? '只读' : '', ann.destructiveHint ? '破坏性' : '', ann.idempotentHint ? '幂等' : ''].filter(Boolean);
      out.push(`### \`${t.name}\` —— ${t.title ?? ''}${flags.length ? `（${flags.join('、')}）` : ''}`, '', t.description ?? '', '');
      const entries = Object.entries(props);
      if (entries.length) {
        out.push('| 参数 | 类型 | 必填 | 说明 |', '|---|---|---|---|');
        for (const [k, v] of entries) {
          out.push(`| \`${k}\` | ${formatSchemaType(v)} | ${req.has(k) ? '是' : ''} | ${escapeCell(v.description)} |`);
        }
      } else out.push('无参数。');
      out.push('');
    }
    out.push('## 资源', '');
    for (const r of resources) out.push(`- \`${r.uri}\` —— ${r.title ?? r.name}`);
    for (const r of resourceTemplates) out.push(`- \`${r.uriTemplate}\` —— ${r.title ?? r.name}`);
    out.push('', '## 提示词（prompts）', '');
    for (const p of prompts) out.push(`- \`${p.name}\` —— ${p.title ?? ''}：${p.description ?? ''}`);
    writeFileSync(new URL('../../../docs/TOOLS.md', import.meta.url), `${out.join('\n')}\n`);
    console.log('docs/TOOLS.md 已生成');
  } finally {
    await generalClient.close().catch(() => {});
    await cityClient.close().catch(() => {});
    city.close();
  }
}

function genCityDocs(): void {
  const defaultParams = resolveCityParams({});

  const botsDoc = ensureTrailingNewline(renderCityBotsDoc(defaultParams, { requestsPerMinute: 240 }));
  writeFileSync(new URL('../../../docs/CITY-BOTS.md', import.meta.url), botsDoc);
  console.log('docs/CITY-BOTS.md 已生成');

  const promptTemplate = ensureTrailingNewline(renderAgentKitCityPromptTemplate(defaultParams));
  writeFileSync(new URL('../../agent-kit/prompts/city-resident-zh.md', import.meta.url), promptTemplate);
  console.log('packages/agent-kit/prompts/city-resident-zh.md 已生成');

  // 动作类型清单与提示词模板一致，包含全部外部居民动作（含按服务器开关开启的 leave_trace）
  const actionTypes = externalActionTypes(defaultParams, { includeDisabled: true });
  const generatedTs = [
    '/**',
    ' * 本文件由 npm run docs（packages/engine/scripts/gen-docs.ts）自动生成，请勿手改。',
    ' */',
    `export const GENERATED_CITY_ACTION_TYPES = ${JSON.stringify(actionTypes, null, 2)} as const;`,
    '',
    `export const GENERATED_CITY_RESIDENT_PROMPT_TEMPLATE: string = ${JSON.stringify(promptTemplate)};`,
    '',
  ].join('\n');
  writeFileSync(new URL('../../agent-kit/src/city-generated.ts', import.meta.url), generatedTs);
  console.log('packages/agent-kit/src/city-generated.ts 已生成');
}

await genTools();
genCityDocs();
