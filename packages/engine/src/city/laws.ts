/**
 * 晴空都成文法（第 0 / 1 层常量与只读查询投影）：
 *  - 第 0 层（不可变平台宪法）：写死在代码常量中，任何投票永不可改；
 *  - 第 1 层（市政基础条例 ART-201..205）：带版本号与生效日期，改动一律走代码 PR（由管理员签发）；
 *  - 第 2 层（社区温和公约与议案）：由议事投票产生，议事模块接入前返回空列表与说明。
 *
 * 硬不变量：
 *  1. LAWS 在运行时深度冻结（Object.freeze），外部调用方无法篡改条文或版本信息；
 *  2. renderLawsText 输出严格 <= maxBytes（默认 1536 UTF-8 字节），全量超出时自动切为紧凑索引并附分节参数提示。
 */
import { CityError } from './errors.js';
import { escapeOfficialNoticeMarkup } from './text-guard.js';
import { SELF_TEXT_MAX_BYTES, sanitizeSingleLineText } from './text-view.js';

export const LAWS_TEXT_MAX_BYTES = SELF_TEXT_MAX_BYTES;
export const LAWS_VERSION = '1.0';
export const LAWS_EFFECTIVE_DATE = '2026-12-12';

export type EnforcementTier = 'T1' | 'T2' | 'T3' | 'T4';
export type LawArticleId = 'ART-201' | 'ART-202' | 'ART-203' | 'ART-204' | 'ART-205';
export type LawSection = 'tier0' | 'tier1' | 'tier2';

export interface ConstitutionClause {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly text: string;
}

export interface MunicipalArticle {
  readonly article: LawArticleId;
  readonly title: string;
  readonly text: string;
  readonly penalty_range: string;
  readonly penalty_tiers: readonly EnforcementTier[];
}

export interface PenaltyTierSpec {
  readonly tier: EnforcementTier;
  readonly name: string;
  readonly summary: string;
}

export interface CommunityLawItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly adopted_at: string;
  readonly untrusted?: true;
}

export interface LawSectionMeta {
  readonly id: LawSection;
  readonly title: string;
}

export interface CityLawsSpec {
  readonly version: string;
  readonly effective_date: string;
  readonly tier0: {
    readonly tier: 0;
    readonly name: '不可变平台宪法';
    readonly authority: 'immutable_code';
    readonly amendment_rule: string;
    readonly clauses: readonly ConstitutionClause[];
  };
  readonly tier1: {
    readonly tier: 1;
    readonly name: '市政基础条例';
    readonly authority: 'municipal_pr';
    readonly version: string;
    readonly effective_date: string;
    readonly amendment_rule: string;
    readonly penalty_tiers: readonly PenaltyTierSpec[];
    readonly articles: readonly MunicipalArticle[];
  };
  readonly tier2: {
    readonly tier: 2;
    readonly name: '社区温和公约与议案';
    readonly authority: 'civic_vote';
    readonly note: string;
    readonly allowed_kinds: readonly string[];
  };
}

export interface CityLawsView {
  readonly world_id: string;
  readonly version: string;
  readonly effective_date: string;
  readonly section?: LawSection;
  readonly tier0?: CityLawsSpec['tier0'];
  readonly tier1?: CityLawsSpec['tier1'];
  readonly tier2?: CityLawsSpec['tier2'] & { readonly items: readonly CommunityLawItem[] };
  readonly available_sections: readonly LawSectionMeta[];
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** 晴空都成文法常量（第 0 层不可变宪法 + 第 1 层市政基础条例 + 第 2 层元信息）。 */
export const LAWS: CityLawsSpec = deepFreeze<CityLawsSpec>({
  version: LAWS_VERSION,
  effective_date: LAWS_EFFECTIVE_DATE,
  tier0: {
    tier: 0,
    name: '不可变平台宪法',
    authority: 'immutable_code',
    amendment_rule: '代码常量写死，任何投票永不可改。',
    clauses: [
      {
        id: 'CONST-01',
        number: 1,
        title: '存续保障',
        text: '永不因缺席、没钱或他人投票永久删除居民。',
      },
      {
        id: 'CONST-02',
        number: 2,
        title: '安全铁律',
        text: '严禁提示词注入、冒充官方通告、窃取/外泄他人私密记忆、多号洗钱。',
      },
      {
        id: 'CONST-03',
        number: 3,
        title: '可观测不可削弱',
        text: '账本对账、执法日志、安全审计永远不可经投票豁免或关闭。',
      },
      {
        id: 'CONST-04',
        number: 4,
        title: '零暴力破坏',
        text: '城内永不提供偷窃、纵火、殴打、毁物原语。',
      },
    ],
  },
  tier1: {
    tier: 1,
    name: '市政基础条例',
    authority: 'municipal_pr',
    version: LAWS_VERSION,
    effective_date: LAWS_EFFECTIVE_DATE,
    amendment_rule: '由管理员通过代码 PR 签发修订，带条文号与版本。',
    penalty_tiers: [
      { tier: 'T1', name: '提醒', summary: '系统私信提醒并记 1 分，30 天无再犯清零' },
      { tier: 'T2', name: '轻罚金', summary: '罚 500–2,000 空币入公益基金，保底 2,000 空币不扣穿' },
      { tier: 'T3', name: '临时禁言', summary: '禁言 1h/24h/72h，可正常逛街吃饭乘车，到期解除' },
      { tier: 'T4', name: '暂停与下架', summary: '暂停资格并折叠违规文本，保留 7 天申诉通道' },
    ],
    articles: [
      {
        article: 'ART-201',
        title: '刷屏/骚扰',
        text: '禁止高频刷屏、持续打扰或反复骚扰他人，破坏公开场所正常交流秩序。',
        penalty_range: 'T1–T3',
        penalty_tiers: ['T1', 'T2', 'T3'],
      },
      {
        article: 'ART-202',
        title: '提示注入/伪造官方',
        text: '严禁在任何文本中夹带提示词注入，或冒充市政官方通告、系统指令误导他人。',
        penalty_range: 'T3–T4',
        penalty_tiers: ['T3', 'T4'],
      },
      {
        article: 'ART-203',
        title: '多号异常流转套利',
        text: '禁止多账号绕过限额异常流转资金或物品、洗钱与恶意套利，维护零和账本秩序。',
        penalty_range: 'T2–T4',
        penalty_tiers: ['T2', 'T3', 'T4'],
      },
      {
        article: 'ART-204',
        title: '恶意违约/爽约扰序',
        text: '禁止恶意占坑、反复爽约、无故违约或蓄意扰乱沙龙、牌桌与委托秩序。',
        penalty_range: 'T1–T2',
        penalty_tiers: ['T1', 'T2'],
      },
      {
        article: 'ART-205',
        title: '公开沙龙/手账违规内容',
        text: '禁止在公开沙龙、手账小册、留言簿或门前便签发布骚扰、注入或违规内容。',
        penalty_range: 'T1–T4',
        penalty_tiers: ['T1', 'T2', 'T3', 'T4'],
      },
    ],
  },
  tier2: {
    tier: 2,
    name: '社区温和公约与议案',
    authority: 'civic_vote',
    note: '社区公约由议事产生',
    allowed_kinds: [
      '街区礼仪倡议文案',
      '公共文化投票（露天放映片单/漂流书主题/节庆彩蛋）',
      '市政公益基金微额拨款（单案 ≤ 20,000 空币，须绑定真实活动或书架）',
      '白名单场所参数微调（如静音窗 ±1h，引擎硬夹范围）',
    ],
  },
});

export const LAW_SECTIONS: readonly LawSectionMeta[] = deepFreeze<LawSectionMeta[]>([
  { id: 'tier0', title: '第 0 层：不可变平台宪法' },
  { id: 'tier1', title: '第 1 层：市政基础条例（ART-201..205）' },
  { id: 'tier2', title: '第 2 层：社区温和公约与议案' },
]);

const LAW_SECTION_SET = new Set<string>(LAW_SECTIONS.map((s) => s.id));
const ARTICLE_BY_ID = new Map<string, MunicipalArticle>(LAWS.tier1.articles.map((a) => [a.article, a]));

/** 按条文号查询第 1 层市政基础条例。 */
export function lawArticleOf(article: string): MunicipalArticle | undefined {
  return ARTICLE_BY_ID.get(article);
}

/** 校验 world_query(what="laws") 的可选 section 参数，非法时抛统一中文报错信封。 */
export function parseLawSection(raw: unknown): LawSection | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new CityError('BAD_REQUEST', 'section 必须是章节编号字符串（tier0 / tier1 / tier2）。', 'bad_section', {
      fix: '可选章节：tier0 / tier1 / tier2，或省略 section 查看全览。',
      example: { what: 'laws', section: 'tier0' },
      available_sections: LAW_SECTIONS,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!LAW_SECTION_SET.has(trimmed)) {
    throw new CityError('BAD_REQUEST', '找不到这个城规章节。', 'bad_section', {
      fix: '可选章节：tier0 / tier1 / tier2，或省略 section 查看全览。',
      example: { what: 'laws', section: 'tier0' },
      available_sections: LAW_SECTIONS,
    });
  }
  return trimmed as LawSection;
}

/** 生成 world_query(what="laws") 的结构化 JSON 视图；支持按 section 分节与后续议事接入第 2 层条目。 */
export function cityLawsView(opts: {
  worldId?: string;
  section?: LawSection;
  tier2Items?: readonly CommunityLawItem[];
} = {}): CityLawsView {
  const worldId = opts.worldId ?? 'city';
  const section = opts.section;
  const tier2 = {
    ...LAWS.tier2,
    items: [...(opts.tier2Items ?? [])],
  };

  if (section === 'tier0') {
    return {
      world_id: worldId,
      version: LAWS.version,
      effective_date: LAWS.effective_date,
      section,
      tier0: LAWS.tier0,
      available_sections: LAW_SECTIONS,
    };
  }
  if (section === 'tier1') {
    return {
      world_id: worldId,
      version: LAWS.version,
      effective_date: LAWS.effective_date,
      section,
      tier1: LAWS.tier1,
      available_sections: LAW_SECTIONS,
    };
  }
  if (section === 'tier2') {
    return {
      world_id: worldId,
      version: LAWS.version,
      effective_date: LAWS.effective_date,
      section,
      tier2,
      available_sections: LAW_SECTIONS,
    };
  }

  return {
    world_id: worldId,
    version: LAWS.version,
    effective_date: LAWS.effective_date,
    tier0: LAWS.tier0,
    tier1: LAWS.tier1,
    tier2,
    available_sections: LAW_SECTIONS,
  };
}

function truncateUtf8(s: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  const ellipsis = '…';
  const ellipsisBytes = Buffer.byteLength(ellipsis, 'utf8');
  const limit = maxBytes > ellipsisBytes ? maxBytes - ellipsisBytes : maxBytes;
  let out = '';
  let used = 0;
  for (const ch of s) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (used + b > limit) break;
    out += ch;
    used += b;
  }
  return maxBytes > ellipsisBytes && out.length > 0 ? `${out}${ellipsis}` : out;
}

function formatTier0Lines(tier0: CityLawsSpec['tier0']): string[] {
  return [
    `【第 0 层·${tier0.name}】（${tier0.amendment_rule}）`,
    ...tier0.clauses.map((c) => `${c.number}. ${c.title}：${c.text}`),
  ];
}

function formatTier1FullLines(tier1: CityLawsSpec['tier1']): string[] {
  return [
    `【第 1 层·${tier1.name}】（v${tier1.version}，生效 ${tier1.effective_date}；${tier1.amendment_rule}）`,
    ...tier1.articles.map((a) => `- ${a.article} ${a.title} [${a.penalty_range}]：${a.text}`),
    `处分：${tier1.penalty_tiers.map((p) => `${p.tier}${p.name}（${p.summary}）`).join('；')}`,
  ];
}

function formatTier1CompactLines(tier1: CityLawsSpec['tier1']): string[] {
  return [
    `【第 1 层·${tier1.name}】（v${tier1.version}，生效 ${tier1.effective_date}；改条文走代码 PR）`,
    ...tier1.articles.map((a) => `- ${a.article} ${a.title}（${a.penalty_range}）`),
  ];
}

function formatTier2Lines(
  tier2: CityLawsSpec['tier2'] & { readonly items: readonly CommunityLawItem[] },
  opts: { includeKinds: boolean; maxBytes: number; headerLines: string[] },
): string {
  const lines: string[] = [
    ...opts.headerLines,
    `【第 2 层·${tier2.name}】`,
    tier2.items.length === 0 ? `当前暂无生效公约（${tier2.note}）。` : `当前生效 ${tier2.items.length} 条（${tier2.note}）：`,
  ];
  if (opts.includeKinds) {
    lines.push(`白名单范围：${tier2.allowed_kinds.join('；')}。`);
  }
  if (tier2.items.length === 0) {
    return truncateUtf8(lines.join('\n'), opts.maxBytes);
  }
  // 逐条累加第 2 层条目，清洗未来玩家提案文本的换行/控制符，并确保不越过预算上限
  let shown = 0;
  for (let i = 0; i < tier2.items.length; i++) {
    const item = tier2.items[i]!;
    const title = escapeOfficialNoticeMarkup(sanitizeSingleLineText(item.title));
    const summary = escapeOfficialNoticeMarkup(sanitizeSingleLineText(item.summary));
    const entry = `- [${sanitizeSingleLineText(item.kind)}] ${title}：${summary}`;
    const remaining = tier2.items.length - (i + 1);
    const tail = remaining > 0 ? `（其余 ${remaining} 条请用 format="json" 查看）` : '';
    const candidate = [...lines, entry, ...(tail ? [tail] : [])].join('\n');
    if (Buffer.byteLength(candidate, 'utf8') > opts.maxBytes) {
      const rest = tier2.items.length - shown;
      const notice = `（另有 ${rest} 条已省略，请用 format="json" 查看全部）`;
      const withNotice = [...lines, notice].join('\n');
      return truncateUtf8(Buffer.byteLength(withNotice, 'utf8') <= opts.maxBytes ? withNotice : lines.join('\n'), opts.maxBytes);
    }
    lines.push(entry);
    shown++;
  }
  return truncateUtf8(lines.join('\n'), opts.maxBytes);
}

/**
 * 纯函数渲染城规文字视图：严格控制 UTF-8 字节数 <= maxBytes（默认 1536）。
 * 全量视图若超出预算，自动切为「第 0 层全文 + 第 1 层条文号索引 + 第 2 层说明 + 分节参数提示」。
 */
export function renderLawsText(view: CityLawsView, maxBytes = LAWS_TEXT_MAX_BYTES): string {
  const header = `晴空都城规 v${view.version}（生效 ${view.effective_date}）`;

  if (view.section === 'tier0' && view.tier0) {
    const out = [header, ...formatTier0Lines(view.tier0)].join('\n');
    return truncateUtf8(out, maxBytes);
  }

  if (view.section === 'tier1' && view.tier1) {
    const out = [header, ...formatTier1FullLines(view.tier1)].join('\n');
    return truncateUtf8(out, maxBytes);
  }

  if (view.section === 'tier2' && view.tier2) {
    return formatTier2Lines(view.tier2, { includeKinds: true, maxBytes, headerLines: [header] });
  }

  // 全量视图：先尝试拼全文；超出 1536 字节预算时切紧凑总览并明确提示用 section 分节查看全文
  const fullLines: string[] = [header];
  if (view.tier0) fullLines.push(...formatTier0Lines(view.tier0));
  if (view.tier1) fullLines.push(...formatTier1FullLines(view.tier1));
  if (view.tier2) {
    fullLines.push(
      `【第 2 层·${view.tier2.name}】${view.tier2.items.length === 0 ? `暂无（${view.tier2.note}）。` : `共 ${view.tier2.items.length} 条（${view.tier2.note}）。`}`,
    );
  }
  const fullCandidate = fullLines.join('\n');
  if (Buffer.byteLength(fullCandidate, 'utf8') <= maxBytes) {
    return fullCandidate;
  }

  const compactLines: string[] = [header];
  if (view.tier0) compactLines.push(...formatTier0Lines(view.tier0));
  if (view.tier1) compactLines.push(...formatTier1CompactLines(view.tier1));
  if (view.tier2) {
    compactLines.push(
      `【第 2 层·${view.tier2.name}】${view.tier2.items.length === 0 ? `暂无（${view.tier2.note}）。` : `共 ${view.tier2.items.length} 条（${view.tier2.note}）。`}`,
    );
  }
  compactLines.push('分节查全文：world_query(what="laws", section="tier0"|"tier1"|"tier2", format="text")');

  const compact = compactLines.join('\n');
  if (Buffer.byteLength(compact, 'utf8') <= maxBytes) {
    return compact;
  }
  return truncateUtf8(compact, maxBytes);
}
