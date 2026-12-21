/**
 * 晴空都律法 A2（#956）：四级执法、只增执法日志（enforcement_log）、
 * 违规分 30 天清零、L1 自动处置与升级、申诉撤销退款与近 7 天脱敏公示。
 *
 * 设计红线：
 *  - enforcement_log 严格只增（数据库触发器禁止 UPDATE/DELETE），永不被 prune 清理；
 *  - public_summary 仅由服务端枚举模板确定性拼装，绝不插入违规原文、玩家文本、居民名或管理员内部备注；
 *  - T2 罚金走复式记账 ledger() 入 sys:civic_fund，余额不罚到 2,000 空币以下（且不动用 held 资金），
 *    小屋室友（origin === 'house'）绝不罚钱；
 *  - L1 自动处置由开关 city.law.autoEnforce 门控，默认关闭；室友与外部居民同等适用但不罚钱；
 *  - 申诉（appeal_case）限被处分本人于处分后 7 天内提交，每个处分至多一次，理由 ≤200 字且过注入检查；
 *    accept 时在同一事务内自动撤销处分并从 sys:civic_fund 原路退回罚金（保证 civic_fund ≥ 0 且 SUM=0）。
 */
import { enforcementSummary } from './i18n/enforcement.js';
import type { Lang } from './i18n/words.js';
import type { Param, Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { publicPlace } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityBadRequest, cityConflict } from './errors.js';
import { refreshSealCheckSchedule } from './housing.js';
import { LAWS, type LawArticleId } from './laws.js';
import { CIVIC_FUND, accountBalance, ledger, purseOf, wallet } from './ledger.js';
import { contentIsHidden, moderateContent, moderateResident } from './moderation.js';
import { OFFICIAL_NOTICE_FRAME_BAR, OFFICIAL_NOTICE_PREFIX } from './text-guard.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { card } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { MAX_TRACES_PER_DAY, MAX_TRACES_PER_PLACE_PER_DAY } from './traces.js';
import type { TransferGuardReason } from './transfer-guard.js';

export const ENFORCEMENT_TIERS = ['T1', 'T2', 'T3', 'T4', 'L1'] as const;
export type EnforcementTierLog = (typeof ENFORCEMENT_TIERS)[number];

export const MANUAL_ENFORCEMENT_TIERS = ['T1', 'T2', 'T3', 'T4'] as const;
export type ManualEnforcementTier = (typeof MANUAL_ENFORCEMENT_TIERS)[number];

export const ENFORCEMENT_ACTIONS = ['remind', 'fine', 'mute', 'suspend', 'ban', 'hide', 'restore'] as const;
export type EnforcementAction = (typeof ENFORCEMENT_ACTIONS)[number];

export const ENFORCEMENT_ACTORS = ['admin', 'auto'] as const;
export type EnforcementActor = (typeof ENFORCEMENT_ACTORS)[number];

export const T2_MIN_FINE_YEN = 500;
export const T2_MAX_FINE_YEN = 2_000;
export const T2_BALANCE_FLOOR_YEN = 2_000;
export const T3_MUTE_MINUTES = [60, 1440, 4320] as const;

export const L1_INJECTION_WINDOW_MS = 10 * 60_000;
export const L1_INJECTION_THRESHOLD = 3;
export const L1_SPAM_WINDOW_MS = 5 * 60_000;
export const L1_SPAM_SLICE_MS = 60_000;
export const L1_SPAM_SLICE_COUNT = 5;
export const L1_TRACE_BURST_MAX_GAP_MS = 2 * 60_000;
export const L1_TRANSFER_GUARD_DAILY_THRESHOLD = 3;
export const L1_REPEAT_WINDOW_MS = 30 * 60_000;
export const L1_REPEAT_MUTE_MINUTES = 15;
export const L1_SIGNAL_RETENTION_MS = 48 * 3600_000;

export const APPEAL_WINDOW_MS = 7 * 86_400_000;
export const MAX_APPEAL_REASON_CHARS = 200;
export const MAX_APPEAL_DECISION_NOTE_CHARS = 300;
export const VIOLATION_DECAY_WINDOW_MS = 30 * 86_400_000;
export const PUBLIC_ENFORCEMENT_WINDOW_DAYS = 7;
export const PUBLIC_ENFORCEMENT_WINDOW_MS = PUBLIC_ENFORCEMENT_WINDOW_DAYS * 86_400_000;

const VALID_ARTICLES = new Set<string>(LAWS.tier1.articles.map((a) => a.article));
const ARTICLE_TITLE_MAP = new Map<string, string>(LAWS.tier1.articles.map((a) => [a.article, a.title]));

const TRANSFER_GUARD_REASONS = new Set<string>([
  'new_resident_transfer_lock',
  'transfer_to_human_forbidden',
  'same_account_transfer_daily_limit',
  'transfer_out_daily_limit',
  'transfer_in_daily_limit',
] satisfies TransferGuardReason[]);

const CONTENT_KIND_ALIASES: Readonly<Record<string, HideableContentKind>> = {
  chat_message: 'chat_message',
  chat: 'chat_message',
  place_trace: 'trace',
  trace: 'trace',
  door_note: 'door_note',
  note: 'door_note',
  doorplate: 'doorplate',
  residence_doorplate: 'doorplate',
  bio: 'bio',
  resident_bio: 'bio',
  profile_bio: 'bio',
  flyleaf: 'flyleaf',
  book_flyleaf: 'flyleaf',
  book_title: 'book_title',
  title: 'book_title',
  chronicle_note: 'chronicle_note',
  letter: 'letter',
  letters: 'letter',
  信件: 'letter',
  信: 'letter',
};

export type HideableContentKind =
  | 'chat_message'
  | 'trace'
  | 'door_note'
  | 'doorplate'
  | 'bio'
  | 'flyleaf'
  | 'book_title'
  | 'chronicle_note'
  | 'letter';

const CONTENT_KIND_LABELS: Readonly<Record<HideableContentKind, string>> = {
  chat_message: '公开聊天消息',
  trace: '公共留痕',
  door_note: '门前便签',
  doorplate: '门牌留言',
  bio: '个人简介',
  flyleaf: '书本扉页',
  book_title: '自定书名',
  chronicle_note: '日报编者按',
  letter: '信件',
};

export interface EnforcementLogRow extends Row {
  id: string;
  resident_id: string;
  tier: EnforcementTierLog;
  article: string;
  case_id: string | null;
  action: EnforcementAction;
  amount_yen: number | null;
  until: number | null;
  actor: EnforcementActor;
  public_summary: string;
  target_kind: string | null;
  target_id: string | null;
  ref_enforcement_id: string | null;
  created_at: number;
}

export interface LawAppealRow extends Row {
  appeal_id: string;
  enforcement_id: string;
  case_id: string | null;
  resident_id: string;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  decision_note: string;
  created_at: number;
  decided_at: number | null;
}

export interface AppendEnforcementLogInput {
  id?: string;
  resident_id: string;
  tier: EnforcementTierLog;
  article?: string | null;
  case_id?: string | null;
  action: EnforcementAction;
  amount_yen?: number | null;
  until?: number | null;
  actor: EnforcementActor;
  public_summary: string;
  target_kind?: string | null;
  target_id?: string | null;
  ref_enforcement_id?: string | null;
  created_at?: number;
}

export interface PublicEnforcementSummary {
  id: string;
  tier: EnforcementTierLog;
  article: string;
  action: EnforcementAction;
  actor: EnforcementActor;
  public_summary: string;
  created_at_ms: number;
}

export interface HideTargetInput {
  kind: HideableContentKind;
  id: string;
}

export interface EnforceResidentInput {
  tier?: unknown;
  article?: unknown;
  case_id?: unknown;
  minutes?: unknown;
  amount_yen?: unknown;
  note?: unknown;
  hide?: unknown;
  content_kind?: unknown;
  content_id?: unknown;
}

export interface EnforceResidentResult {
  ok: true;
  enforcement_id: string;
  resident_id: string;
  tier: ManualEnforcementTier;
  article: LawArticleId;
  action: EnforcementAction;
  case_id: string | null;
  amount_yen: number | null;
  until_ms: number | null;
  violation_points: number;
  status: CityResident['status'];
  muted_until: number | null;
  hidden_contents: HideTargetInput[];
  fine_exempt_reason?: 'house_resident' | 'balance_floor';
  public_summary: string;
  created_at_ms: number;
}

export interface AppealCaseInput {
  case_id?: unknown;
  enforcement_id?: unknown;
  reason?: unknown;
  reason_text?: unknown;
}

export interface AppealPreflightIssue {
  code: 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'PRECONDITION_FAILED';
  reason: string;
  say: string;
  data?: Record<string, unknown>;
}

export interface AppealCaseResult {
  status: 'completed';
  appeal_id: string;
  enforcement_id: string;
  case_id: string | null;
  case_status: 'appealed';
  appeal_status: 'pending';
  message: string;
}

// ───────────────────────── 脱敏公示构造（严禁混入任何原文） ─────────────────────────

function formatArticleLabel(article: string | null | undefined): string {
  const code = (article ?? '').trim().toUpperCase();
  if (!code) return '城规';
  const title = ARTICLE_TITLE_MAP.get(code);
  return title ? `${code}（${title}）` : code;
}

function formatDurationZh(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return '临时';
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

function contentKindLabel(kind: string | null | undefined): string {
  if (!kind) return '公开内容';
  const norm = CONTENT_KIND_ALIASES[kind.toLowerCase()];
  return norm ? CONTENT_KIND_LABELS[norm] : '公开内容';
}

/**
 * 确定性构造脱敏一句话公示：只允许引用服务端枚举与整数数值，绝不拼接违规原文、昵称或备注。
 */
export function buildPublicEnforcementSummary(params: {
  tier: EnforcementTierLog;
  article?: string | null;
  action: EnforcementAction;
  actor: EnforcementActor;
  amountYen?: number | null;
  minutes?: number | null;
  hiddenKinds?: readonly string[];
  targetKind?: string | null;
  isAppealRestore?: boolean;
  refundedYen?: number;
}): string {
  const art = formatArticleLabel(params.article);
  const hiddenLabel =
    params.hiddenKinds && params.hiddenKinds.length > 0
      ? [...new Set(params.hiddenKinds.map((k) => contentKindLabel(k)))].join('、')
      : '';

  if (params.action === 'restore') {
    if (params.isAppealRestore) {
      const refundPart = params.refundedYen && params.refundedYen > 0 ? `并退回罚金 ${formatKongbi(params.refundedYen)}` : '';
      return `申诉通过：已撤销针对 ${art} 的处分${refundPart}。`;
    }
    if (params.targetKind) {
      return `管理员已恢复 1 条此前折叠的${contentKindLabel(params.targetKind)}。`;
    }
    return '管理员已恢复一名居民的正常状态。';
  }

  if (params.actor === 'auto' && params.tier === 'L1') {
    if (params.action === 'mute') {
      const dur = formatDurationZh(params.minutes ?? L1_REPEAT_MUTE_MINUTES);
      return `系统自动处置（${art}）：30 分钟内再犯，已处以 ${dur}临时禁言${hiddenLabel ? `并折叠相关${hiddenLabel}` : ''}。`;
    }
    if (params.action === 'hide') {
      return `系统自动处置（${art}）：已折叠 1 条违规${contentKindLabel(params.targetKind)}。`;
    }
    return `系统自动处置（${art}）：已发出提醒并记 1 分违规计数${hiddenLabel ? `，并折叠相关${hiddenLabel}` : ''}。`;
  }

  switch (params.action) {
    case 'remind':
      return `因违反 ${art}，已对一名居民发出系统提醒并记 1 分违规计数。`;
    case 'fine':
      if ((params.amountYen ?? 0) > 0) {
        return `因违反 ${art}，已处以轻罚金 ${formatKongbi(params.amountYen ?? 0)}（汇入市政公益基金）。`;
      }
      return `因违反 ${art}，已记录轻度违规处分（触发保底或豁免，实扣 0 空币）。`;
    case 'mute':
      return `因违反 ${art}，已处以 ${formatDurationZh(params.minutes)}临时禁言。`;
    case 'suspend':
      return `因违反 ${art}，已暂停一名居民资格${hiddenLabel ? `并折叠相关${hiddenLabel}` : ''}。`;
    case 'ban':
      return `因违反 ${art}，已对一名违规账号执行永久封禁。`;
    case 'hide':
      return `因违反 ${art}，已折叠 1 条违规${contentKindLabel(params.targetKind)}。`;
  }
}

// ───────────────────────── 只增执法日志写入与查询 ─────────────────────────

/** 向 enforcement_log 追加一条不可变审计记录（schema 未到 v22 时静默跳过）。 */
export function appendEnforcementLog(c: CityService, entry: AppendEnforcementLogInput): string | null {
  if (!c.enforcementSchemaReady) return null;
  const id = entry.id ?? c.id('enf');
  const createdAt = entry.created_at ?? c.now();
  const article = (entry.article ?? '').trim().toUpperCase();
  c.db.run(
    `INSERT INTO enforcement_log(
       id, resident_id, tier, article, case_id, action, amount_yen, until,
       actor, public_summary, target_kind, target_id, ref_enforcement_id, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    entry.resident_id,
    entry.tier,
    article,
    entry.case_id ?? null,
    entry.action,
    entry.amount_yen ?? null,
    entry.until ?? null,
    entry.actor,
    entry.public_summary,
    entry.target_kind ?? null,
    entry.target_id ?? null,
    entry.ref_enforcement_id ?? null,
    createdAt,
  );
  return id;
}

function formatEnforcementRow(row: EnforcementLogRow): Record<string, unknown> {
  return {
    id: row.id,
    resident_id: row.resident_id,
    tier: row.tier,
    article: row.article,
    case_id: row.case_id,
    action: row.action,
    amount_yen: row.amount_yen,
    until_ms: row.until,
    actor: row.actor,
    public_summary: row.public_summary,
    target_kind: row.target_kind,
    target_id: row.target_id,
    ref_enforcement_id: row.ref_enforcement_id,
    created_at_ms: row.created_at,
  };
}

function formatAppealRow(row: LawAppealRow): Record<string, unknown> {
  return {
    appeal_id: row.appeal_id,
    enforcement_id: row.enforcement_id,
    case_id: row.case_id,
    resident_id: row.resident_id,
    reason: row.reason,
    status: row.status,
    decision_note: row.decision_note,
    created_at_ms: row.created_at,
    decided_at_ms: row.decided_at,
    untrusted: true as const,
  };
}

/** 管理员查询完整执法日志（不含任何违规原文，仅结构化审计与脱敏公示）。 */
export function listEnforcementLogs(
  c: CityService,
  opts: {
    residentId?: string;
    tier?: EnforcementTierLog;
    actor?: EnforcementActor;
    caseId?: string;
    limit?: number;
  } = {},
): { ok: true; total: number; items: Record<string, unknown>[] } {
  if (!c.enforcementSchemaReady) return { ok: true, total: 0, items: [] };
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  const where: string[] = [];
  const args: Param[] = [];
  if (opts.residentId) {
    where.push('resident_id = ?');
    args.push(opts.residentId);
  }
  if (opts.tier) {
    where.push('tier = ?');
    args.push(opts.tier);
  }
  if (opts.actor) {
    where.push('actor = ?');
    args.push(opts.actor);
  }
  if (opts.caseId) {
    where.push('case_id = ?');
    args.push(opts.caseId);
  }
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  const total = c.db.scalar(`SELECT COUNT(*) FROM enforcement_log${whereSql}`, ...args);
  const rows = c.db.all<EnforcementLogRow>(
    `SELECT * FROM enforcement_log${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ...args,
    limit,
  );
  return { ok: true, total, items: rows.map(formatEnforcementRow) };
}

/** 查询案件关联的执法与申诉记录（供 showLawCase 附带展示）。 */
export function caseEnforcementsAndAppeals(
  c: CityService,
  caseId: string,
): { enforcements: Record<string, unknown>[]; appeals: Record<string, unknown>[] } {
  if (!c.enforcementSchemaReady) return { enforcements: [], appeals: [] };
  const enforcements = c.db
    .all<EnforcementLogRow>('SELECT * FROM enforcement_log WHERE case_id = ? ORDER BY created_at ASC, rowid ASC', caseId)
    .map(formatEnforcementRow);
  const appeals = c.db
    .all<LawAppealRow>('SELECT * FROM law_appeals WHERE case_id = ? ORDER BY created_at ASC, rowid ASC', caseId)
    .map(formatAppealRow);
  return { enforcements, appeals };
}

/** 管理员查询申诉列表。 */
export function listLawAppeals(
  c: CityService,
  opts: { status?: 'pending' | 'accepted' | 'rejected' | 'all'; limit?: number } = {},
): { ok: true; total: number; items: Record<string, unknown>[] } {
  if (!c.enforcementSchemaReady) return { ok: true, total: 0, items: [] };
  const status = opts.status ?? 'all';
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));
  const whereSql = status === 'all' ? '' : ' WHERE status = ?';
  const args: Param[] = status === 'all' ? [] : [status];
  const total = c.db.scalar(`SELECT COUNT(*) FROM law_appeals${whereSql}`, ...args);
  const rows = c.db.all<LawAppealRow>(
    `SELECT * FROM law_appeals${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ...args,
    limit,
  );
  return { ok: true, total, items: rows.map(formatAppealRow) };
}

// ───────────────────────── 近 7 天脱敏执法公示 ─────────────────────────

/** 公开查询近 7 天脱敏执法摘要（不含 resident_id 与任何违规原文，过滤从属折叠子行以免重复刷屏）。 */
export function recentEnforcementSummaries(
  c: CityService,
  opts: { limit?: number; lang?: Lang } = {},
  now: number = c.now(),
): PublicEnforcementSummary[] {
  if (!c.enforcementSchemaReady) return [];
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 20)));
  const cutoff = Math.round(now) - PUBLIC_ENFORCEMENT_WINDOW_MS;
  const rows = c.db.all<EnforcementLogRow>(
    `SELECT * FROM enforcement_log
     WHERE created_at >= ?
       AND (ref_enforcement_id IS NULL OR action = 'restore')
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    cutoff,
    limit,
  );
  const lang = opts.lang ?? 'zh';
  const hidden = new Map<string, string[]>();
  if (lang !== 'zh' && rows.length) {
    // 从属折叠行不单独公示。一次取回种类，复原对应主行的提示。
    const kinds = c.db.all<{ parent: string; kind: string }>(
      `SELECT ref_enforcement_id AS parent, target_kind AS kind FROM enforcement_log
       WHERE action = 'hide' AND ref_enforcement_id IN (${rows.map(() => '?').join(',')}) ORDER BY rowid`,
      ...rows.map(r => r.id),
    );
    for (const { parent, kind } of kinds) {
      const normalized = CONTENT_KIND_ALIASES[kind];
      if (normalized) hidden.set(parent, [...(hidden.get(parent) ?? []), normalized]);
    }
  }
  return rows.map((row) => ({
    id: row.id,
    tier: row.tier,
    article: row.article,
    action: row.action,
    actor: row.actor,
    public_summary: lang === 'zh' ? row.public_summary : enforcementSummary(
      lang, row,
      row.tier === 'L1' ? L1_REPEAT_MUTE_MINUTES : row.until ? Math.max(1, Math.round((row.until - row.created_at) / 60_000)) : 0,
      Boolean(row.ref_enforcement_id),
      row.target_kind ? CONTENT_KIND_ALIASES[row.target_kind] : undefined,
      hidden.get(row.id) ?? [],
    ),
    created_at_ms: row.created_at,
  }));
}

/** 用官方市政公告专属框渲染近 7 天脱敏执法摘要（与 EFL-A3 notices.ts 共用前缀与粗框线）。 */
export function formatEnforcementSummariesText(items: readonly PublicEnforcementSummary[]): string {
  const lines: string[] = [`${OFFICIAL_NOTICE_PREFIX}（近 ${PUBLIC_ENFORCEMENT_WINDOW_DAYS} 天执法公示）`];
  if (items.length === 0) {
    lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR} 近 ${PUBLIC_ENFORCEMENT_WINDOW_DAYS} 天暂无执法公示记录。`);
  } else {
    for (const item of items) {
      const tag = item.actor === 'auto' ? '自动' : '市政';
      lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR} [${tag}][${item.tier}] ${item.public_summary}`);
    }
  }
  return lines.join('\n');
}

// ───────────────────────── 四级统一执法接口（T1-T4） ─────────────────────────

function parseManualTier(raw: unknown): ManualEnforcementTier {
  if (typeof raw !== 'string') {
    throw cityBadRequest('tier 必须是 T1、T2、T3 或 T4（永久封禁请直接调用管理员 ban 接口）。', 'bad_tier');
  }
  const upper = raw.trim().toUpperCase();
  if ((MANUAL_ENFORCEMENT_TIERS as readonly string[]).includes(upper)) {
    return upper as ManualEnforcementTier;
  }
  throw cityBadRequest('tier 必须是 T1、T2、T3 或 T4（永久封禁请直接调用管理员 ban 接口）。', 'bad_tier');
}

function parseArticle(raw: unknown): LawArticleId {
  if (typeof raw !== 'string') {
    throw cityBadRequest('article 必须是 ART-201 至 ART-205 之一。', 'bad_article');
  }
  const upper = raw.trim().toUpperCase();
  if (!VALID_ARTICLES.has(upper)) {
    throw cityBadRequest('article 必须是 ART-201 至 ART-205 之一。', 'bad_article');
  }
  return upper as LawArticleId;
}

function parseFineAmount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < T2_MIN_FINE_YEN || raw > T2_MAX_FINE_YEN) {
    throw cityBadRequest(`T2 罚金 amount_yen 须为 ${T2_MIN_FINE_YEN} 到 ${T2_MAX_FINE_YEN} 的整数空币。`, 'bad_fine_amount');
  }
  return raw;
}

function parseT3MuteMinutes(raw: unknown): (typeof T3_MUTE_MINUTES)[number] {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || !(T3_MUTE_MINUTES as readonly number[]).includes(raw)) {
    throw cityBadRequest('T3 禁言时长 minutes 只能是 60、1440 或 4320 分钟（1h / 24h / 72h）。', 'bad_mute_minutes');
  }
  return raw as (typeof T3_MUTE_MINUTES)[number];
}

function normalizeHideKind(raw: unknown): HideableContentKind {
  if (typeof raw !== 'string') {
    throw cityBadRequest('不支持的内容折叠类型。', 'bad_hide_target');
  }
  const mapped = CONTENT_KIND_ALIASES[raw.trim().toLowerCase()];
  if (!mapped) {
    throw cityBadRequest('不支持的内容折叠类型。', 'bad_hide_target');
  }
  return mapped;
}

function parseExplicitHideTargets(input: EnforceResidentInput): { explicit: boolean; targets: HideTargetInput[] } {
  const targets: HideTargetInput[] = [];
  if (input.hide === false || input.hide === null) {
    return { explicit: true, targets: [] };
  }
  if (input.hide !== undefined) {
    const arr = Array.isArray(input.hide) ? input.hide : [input.hide];
    for (const item of arr) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw cityBadRequest('hide 条目必须包含 kind 与 id。', 'bad_hide_target');
      }
      const rec = item as Record<string, unknown>;
      const kind = normalizeHideKind(rec.kind);
      const id = typeof rec.id === 'number' && Number.isSafeInteger(rec.id) ? String(rec.id) : typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id) throw cityBadRequest('hide.id 不能为空。', 'bad_hide_target');
      targets.push({ kind, id });
    }
    return { explicit: true, targets };
  }
  if (input.content_kind !== undefined || input.content_id !== undefined) {
    const kind = normalizeHideKind(input.content_kind);
    const id =
      typeof input.content_id === 'number' && Number.isSafeInteger(input.content_id)
        ? String(input.content_id)
        : typeof input.content_id === 'string'
          ? input.content_id.trim()
          : '';
    if (!id) throw cityBadRequest('content_id 不能为空。', 'bad_hide_target');
    targets.push({ kind, id });
    return { explicit: true, targets };
  }
  return { explicit: false, targets: [] };
}

function normalizeAdminNote(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw cityBadRequest('note 必须是字符串。', 'bad_note');
  return [...sanitizeSingleLineText(sanitizeUserText(raw))].slice(0, MAX_APPEAL_DECISION_NOTE_CHARS).join('');
}

function hideOneContent(c: CityService, target: HideTargetInput, actor: 'admin' | 'auto'): boolean {
  if (target.kind === 'chronicle_note') {
    if (!/^[1-9]\d{0,14}$/.test(target.id)) throw cityBadRequest('编者按编号无效。', 'bad_hide_target');
    const row = c.db.get<{ hidden_at: number | null }>('SELECT hidden_at FROM chronicle_notes WHERE id = ?', Number(target.id));
    if (!row) throw new CityError('NOT_FOUND', '找不到这条编者按。');
    if (row.hidden_at !== null) return false;
    c.db.run('UPDATE chronicle_notes SET hidden_at = ? WHERE id = ?', c.now(), Number(target.id));
    return true;
  }
  const alreadyHidden = contentIsHidden(c, target.kind, target.id);
  moderateContent(c, target.kind, target.id, 'hide', actor, { skipEnforcementLog: true });
  return !alreadyHidden;
}

function restoreOneContent(c: CityService, target: HideTargetInput, actor: 'admin' | 'auto'): boolean {
  if (target.kind === 'chronicle_note') {
    if (!/^[1-9]\d{0,14}$/.test(target.id)) return false;
    const changes = c.db.run('UPDATE chronicle_notes SET hidden_at = NULL WHERE id = ? AND hidden_at IS NOT NULL', Number(target.id)).changes;
    return changes > 0;
  }
  if (!contentIsHidden(c, target.kind, target.id)) return false;
  try {
    moderateContent(c, target.kind, target.id, 'restore', actor, { skipEnforcementLog: true });
    return true;
  } catch {
    // 若内容已被作者改写为新文本或已被清理，跳过覆盖恢复，保证申诉撤销不中断
    return false;
  }
}

/** 立即使外部/人类居民的在场租约失效（T4 暂停专用；保留 #938 原 suspend 语义不受影响）。 */
function invalidateActiveLeaseOnSuspend(c: CityService, r: CityResident, at: number): void {
  if (r.origin === 'house' || r.in_city !== 1) return;
  c.db.run(
    'UPDATE residents SET in_city = 0, present_until = 0, controller_id = NULL, control_epoch = control_epoch + 1, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
    at,
    r.resident_id,
  );
  c.cancelJob(`pres:${r.resident_id}`);
  for (const fn of c.hooks.departPlace) fn(r.resident_id, r.place_id, 'enforcement_suspend', at);
  if (r.place_id && publicPlace(r.place_id, c.publicPlaceFilter())) {
    c.emitTo(
      c.presentAt(r.place_id).filter((x) => x.resident_id !== r.resident_id).map((x) => x.resident_id),
      'left',
      { who: card(r), place: r.place_id },
      at,
    );
  }
  refreshSealCheckSchedule(c, at);
}

/**
 * 统一四级执法接口实现（POST /city/api/admin/residents/:id/enforce）。
 * 同一事务内完成状态变更/罚金入账/内容折叠/案件流转/只增日志与系统私信提醒。
 */
export function enforceResident(
  c: CityService,
  residentId: string,
  input: EnforceResidentInput,
  revokeIssued?: (id: string) => void,
): EnforceResidentResult {
  if (!c.enforcementEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  const tier = parseManualTier(input.tier);
  const article = parseArticle(input.article);
  const note = normalizeAdminNote(input.note);
  const rawCaseId = typeof input.case_id === 'string' && input.case_id.trim() ? input.case_id.trim() : null;
  const requestedFine = tier === 'T2' ? parseFineAmount(input.amount_yen) : null;
  const muteMinutes = tier === 'T3' ? parseT3MuteMinutes(input.minutes) : null;
  const hideSpec = tier === 'T4' ? parseExplicitHideTargets(input) : { explicit: false, targets: [] };

  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = c.mustResident(residentId);

    // 校验关联案件（若提供）
    let caseRow: { case_id: string; target_kind: string; target_id: string; target_resident_id: string | null; status: string } | undefined;
    if (rawCaseId !== null) {
      caseRow = c.db.get<{ case_id: string; target_kind: string; target_id: string; target_resident_id: string | null; status: string }>(
        'SELECT case_id, target_kind, target_id, target_resident_id, status FROM law_cases WHERE case_id = ?',
        rawCaseId,
      );
      if (!caseRow) {
        throw new CityError('NOT_FOUND', `没有编号 ${rawCaseId} 的案件。`, 'no_such_case');
      }
      if (caseRow.target_resident_id && caseRow.target_resident_id !== r.resident_id) {
        throw cityConflict('该案件的被举报人与目标居民不一致。', 'case_resident_mismatch');
      }
      if (caseRow.status === 'dismissed' || caseRow.status === 'closed') {
        throw cityConflict(`案件当前状态为 ${caseRow.status}，无法继续执行处分。`, 'invalid_case_state', { status: caseRow.status });
      }
    }

    const enforcementId = c.id('enf');
    let action: EnforcementAction;
    let actualAmountYen: number | null = null;
    let untilMs: number | null = null;
    let fineExemptReason: 'house_resident' | 'balance_floor' | undefined;
    const hiddenContents: HideTargetInput[] = [];

    if (tier === 'T1') {
      action = 'remind';
      c.db.run(
        'UPDATE residents SET violation_points = violation_points + 1, revision = revision + 1 WHERE resident_id = ?',
        r.resident_id,
      );
    } else if (tier === 'T2') {
      action = 'fine';
      if (r.origin === 'house') {
        // 室友随身钱包经由桥接净额回结且按规则免除货币罚金，记 0 空币处分不触动账本
        actualAmountYen = 0;
        fineExemptReason = 'house_resident';
      } else {
        const w = wallet(c, r.resident_id);
        const aboveFloor = Math.max(0, w.balance - T2_BALANCE_FLOOR_YEN);
        const deductible = Math.min(w.available, aboveFloor);
        actualAmountYen = Math.min(requestedFine!, deductible);
        if (actualAmountYen < requestedFine!) fineExemptReason = 'balance_floor';
        if (actualAmountYen > 0) {
          ledger(
            c,
            `enforcement:fine:${enforcementId}`,
            'civic_fine',
            `律法罚金（${article}）`,
            [
              [purseOf(r.resident_id), -actualAmountYen],
              [CIVIC_FUND, actualAmountYen],
            ],
          );
        }
      }
    } else if (tier === 'T3') {
      action = 'mute';
      untilMs = now + muteMinutes! * 60_000;
      moderateResident(c, r.resident_id, 'mute', untilMs, revokeIssued, { skipEnforcementLog: true });
    } else {
      // T4：调用 #938 suspend + 即时失效在场租约 + 折叠指定内容（或案件目标）
      action = 'suspend';
      moderateResident(c, r.resident_id, 'suspend', null, revokeIssued, { skipEnforcementLog: true });
      invalidateActiveLeaseOnSuspend(c, r, now);

      if (hideSpec.explicit) {
        for (const target of hideSpec.targets) {
          hideOneContent(c, target, 'admin');
          hiddenContents.push(target);
        }
      } else if (caseRow && caseRow.target_kind !== 'ledger_entry') {
        const mappedKind = CONTENT_KIND_ALIASES[caseRow.target_kind];
        if (mappedKind) {
          try {
            if (hideOneContent(c, { kind: mappedKind, id: caseRow.target_id }, 'admin')) {
              hiddenContents.push({ kind: mappedKind, id: caseRow.target_id });
            }
          } catch {
            // 原文可能已被清理或已空，忽略自动兜底折叠失败
          }
        }
      }
    }

    const publicSummary = buildPublicEnforcementSummary({
      tier,
      article,
      action,
      actor: 'admin',
      amountYen: actualAmountYen,
      minutes: muteMinutes,
      hiddenKinds: hiddenContents.map((h) => h.kind),
    });

    appendEnforcementLog(c, {
      id: enforcementId,
      resident_id: r.resident_id,
      tier,
      article,
      case_id: rawCaseId,
      action,
      amount_yen: actualAmountYen,
      until: untilMs,
      actor: 'admin',
      public_summary: publicSummary,
      created_at: now,
    });

    // T4 若同时折叠了公开内容，为每条被折叠内容写从属 hide 审计行，便于申诉通过时精确还原
    for (const h of hiddenContents) {
      appendEnforcementLog(c, {
        resident_id: r.resident_id,
        tier: 'T4',
        article,
        case_id: rawCaseId,
        action: 'hide',
        actor: 'admin',
        public_summary: buildPublicEnforcementSummary({
          tier: 'T4',
          article,
          action: 'hide',
          actor: 'admin',
          targetKind: h.kind,
        }),
        target_kind: h.kind,
        target_id: h.id,
        ref_enforcement_id: enforcementId,
        created_at: now,
      });
    }

    if (caseRow) {
      c.db.run(
        "UPDATE law_cases SET status = 'actioned', resolution_note = CASE WHEN ? = '' THEN resolution_note ELSE ? END, updated_at = ? WHERE case_id = ?",
        note,
        note,
        now,
        caseRow.case_id,
      );
    }

    const updated = c.mustResident(r.resident_id);
    const points = Number(updated.violation_points ?? 0);

    // 通过居民私有事件流发送系统通知（不含违规原文与内部备注）
    c.emitTo(
      [r.resident_id],
      'enforcement_notice',
      {
        enforcement_id: enforcementId,
        tier,
        article,
        action,
        case_id: rawCaseId,
        amount_yen: actualAmountYen,
        until_ms: untilMs,
        violation_points: points,
        public_summary: publicSummary,
        message: `【晴空都律法通知】${publicSummary}${tier === 'T4' ? ' 如有异议，可在 7 天内使用 appeal_case 提交申诉。' : ''}`,
        at_ms: now,
      },
      now,
    );

    return {
      ok: true as const,
      enforcement_id: enforcementId,
      resident_id: r.resident_id,
      tier,
      article,
      action,
      case_id: rawCaseId,
      amount_yen: actualAmountYen,
      until_ms: untilMs,
      violation_points: points,
      status: updated.status,
      muted_until: updated.muted_until,
      hidden_contents: hiddenContents,
      ...(fineExemptReason ? { fine_exempt_reason: fineExemptReason } : {}),
      public_summary: publicSummary,
      created_at_ms: now,
    };
  });
}

// ───────────────────────── L1 自动处置（开关 city.law.autoEnforce） ─────────────────────────

type AutoSignalKind = 'injection' | 'chat_attempt' | 'trace_attempt' | 'transfer_guard';

function extractActionTextFields(action: unknown): string[] {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return [];
  const rec = action as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ['text', 'bio', 'name', 'note', 'title', 'reason_text', 'reason', 'body']) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) out.push(v);
  }
  return out;
}

function classifyAutoSignal(
  action: unknown,
  outcome: { ok: true } | { ok: false; error: CityError },
): AutoSignalKind | null {
  const actType = action && typeof action === 'object' && !Array.isArray(action) ? (action as Record<string, unknown>).type : undefined;

  if (outcome.ok) {
    if (actType === 'say') return 'chat_attempt';
    if (actType === 'leave_trace') return 'trace_attempt';
    return null;
  }

  const err = outcome.error;
  const reason = err.reason ?? '';

  // 1) 提示注入 / 伪造市政公告命中（仅在提交文本确实命中 hasForbiddenPlayerText 时计数，排除过短/网址等普通校验失败）
  if (
    err.code === 'BAD_REQUEST' &&
    (reason === 'forbidden_content' ||
      reason === 'forbidden_text' ||
      reason === 'trace_forbidden_content' ||
      reason === 'door_note_forbidden_content' ||
      reason === 'bad_doorplate_note' ||
      reason === 'bad_chronicle_note')
  ) {
    if (extractActionTextFields(action).some((s) => hasForbiddenPlayerText(s))) {
      return 'injection';
    }
    return null;
  }

  // 2) transfer-guard 跨居民流转防刷拦截
  if (err.code === 'PRECONDITION_FAILED' && TRANSFER_GUARD_REASONS.has(reason)) {
    return 'transfer_guard';
  }

  // 3) 说话/留痕触及限速（含小时/日动作总限速，避免 60/hr 提前截断 5 分钟持续刷屏检测）
  if (err.code === 'RATE_LIMITED') {
    if (actType === 'say' && (reason === 'chat' || reason === 'act_hourly' || reason === 'act_daily')) {
      return 'chat_attempt';
    }
    if (
      actType === 'leave_trace' &&
      (reason === 'trace_quota_exceeded' || reason === 'act_hourly' || reason === 'act_daily')
    ) {
      return 'trace_attempt';
    }
  }

  return null;
}

/** 找出该居民最近一条尚未被折叠的公开文本（用于 L1 自动折叠；无则返回 null）。 */
function findLatestResidentPublicText(
  c: CityService,
  residentId: string,
  preferKind: HideableContentKind | null,
  now: number,
): HideTargetInput | null {
  const recentCutoff = now - 24 * 3600_000;
  const candidates: Array<{ kind: HideableContentKind; id: string; at: number; preferred: boolean }> = [];

  const chat = c.db.get<{ message_id: number; sent_at: number }>(
    'SELECT message_id, sent_at FROM chat_messages WHERE sender_id = ? AND length(body) > 0 AND sent_at >= ? ORDER BY sent_at DESC, message_id DESC LIMIT 1',
    residentId,
    recentCutoff,
  );
  if (chat) {
    candidates.push({ kind: 'chat_message', id: String(chat.message_id), at: Number(chat.sent_at), preferred: preferKind === 'chat_message' });
  }

  const trace = c.db.get<{ trace_id: string; created_at_ms: number }>(
    'SELECT trace_id, created_at_ms FROM place_traces WHERE author_id = ? AND length(body) > 0 AND created_at_ms >= ? ORDER BY created_at_ms DESC, rowid DESC LIMIT 1',
    residentId,
    recentCutoff,
  );
  if (trace) {
    candidates.push({ kind: 'trace', id: trace.trace_id, at: Number(trace.created_at_ms), preferred: preferKind === 'trace' });
  }

  if (c.housingSchemaReady) {
    const doorNote = c.db.get<{ note_id: string; created_at: number }>(
      'SELECT note_id, created_at FROM door_notes WHERE author_id = ? AND length(body) > 0 AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      residentId,
      recentCutoff,
    );
    if (doorNote) {
      candidates.push({ kind: 'door_note', id: doorNote.note_id, at: Number(doorNote.created_at), preferred: preferKind === 'door_note' });
    }
  }

  if (c.chronicleEffective) {
    const cNote = c.db.get<{ id: number; created_at: number }>(
      'SELECT id, created_at FROM chronicle_notes WHERE resident_id = ? AND hidden_at IS NULL AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 1',
      residentId,
      recentCutoff,
    );
    if (cNote) {
      candidates.push({ kind: 'chronicle_note', id: String(cNote.id), at: Number(cNote.created_at), preferred: preferKind === 'chronicle_note' });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.at - a.at);
    return { kind: candidates[0]!.kind, id: candidates[0]!.id };
  }

  // 兜底检查门牌与简介（仅在非空且尚未隐藏时）
  if (c.housingSchemaReady) {
    const dp = c.db.get<{ resident_id: string }>(
      "SELECT resident_id FROM residences WHERE resident_id = ? AND status = 'active' AND length(doorplate_note) > 0",
      residentId,
    );
    if (dp) return { kind: 'doorplate', id: dp.resident_id };
  }
  const bioRow = c.db.get<{ resident_id: string }>('SELECT resident_id FROM residents WHERE resident_id = ? AND length(bio) > 0', residentId);
  if (bioRow) return { kind: 'bio', id: bioRow.resident_id };

  return null;
}

function checkChatSpamTriggered(c: CityService, residentId: string, now: number): boolean {
  const limitPerMin = c.params.chatPerMinute;
  const twoX = limitPerMin * 2;
  // 连续 5 个 1 分钟切片均严格超过现有限速 2 倍（> 2 * chatPerMinute），防止瞬时突发误判
  for (let k = 0; k < L1_SPAM_SLICE_COUNT; k++) {
    const upper = now - k * L1_SPAM_SLICE_MS;
    const lower = upper - L1_SPAM_SLICE_MS;
    const cnt = c.db.scalar(
      "SELECT COUNT(*) FROM law_auto_signals WHERE resident_id = ? AND kind = 'chat_attempt' AND at > ? AND at <= ?",
      residentId,
      lower,
      upper,
    );
    if (cnt <= twoX) return false;
  }
  return true;
}

function checkTraceSpamTriggered(c: CityService, residentId: string, today: string, placeId: string | null): boolean {
  const rows = c.db.all<{ at: number; place_id: string | null }>(
    "SELECT at, place_id FROM law_auto_signals WHERE resident_id = ? AND kind = 'trace_attempt' AND business_date = ? ORDER BY at ASC, seq ASC",
    residentId,
    today,
  );
  if (rows.length === 0) return false;
  const overDaily2x = rows.length > MAX_TRACES_PER_DAY * 2;
  const overPlace2x =
    placeId !== null && rows.filter((r) => r.place_id === placeId).length > MAX_TRACES_PER_PLACE_PER_DAY * 2;
  if (!overDaily2x && !overPlace2x) return false;

  // 检验连续高频重试已持续至少 5 分钟（相邻间隔 <= 2 分钟视为同一波持续刷屏）
  const latest = rows[rows.length - 1]!.at;
  let burstStart = latest;
  for (let i = rows.length - 2; i >= 0; i--) {
    if (burstStart - rows[i]!.at > L1_TRACE_BURST_MAX_GAP_MS) break;
    burstStart = rows[i]!.at;
  }
  return latest - burstStart >= L1_SPAM_WINDOW_MS;
}

function executeL1AutoEnforce(
  c: CityService,
  r: CityResident,
  signalKind: AutoSignalKind,
  article: LawArticleId,
  now: number,
): void {
  // 检查 30 分钟内是否已有过 L1 自动处置：有则升级为 15 分钟 mute，无则 hide + T1 提醒
  const recentL1 = c.db.get<{ id: string; created_at: number }>(
    `SELECT id, created_at FROM enforcement_log
     WHERE resident_id = ? AND tier = 'L1' AND actor = 'auto' AND action IN ('remind', 'mute') AND created_at > ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    r.resident_id,
    now - L1_REPEAT_WINDOW_MS,
  );
  const escalateToMute = Boolean(recentL1);

  const preferKind: HideableContentKind | null =
    signalKind === 'chat_attempt' ? 'chat_message' : signalKind === 'trace_attempt' ? 'trace' : null;
  const hiddenTarget = findLatestResidentPublicText(c, r.resident_id, preferKind, now);
  const hiddenContents: HideTargetInput[] = [];
  if (hiddenTarget) {
    try {
      if (hideOneContent(c, hiddenTarget, 'auto')) {
        hiddenContents.push(hiddenTarget);
      }
    } catch {
      /* 忽略并发已隐藏/已清理 */
    }
  }

  const mainId = c.id('enf');
  let action: EnforcementAction;
  let untilMs: number | null = null;

  if (escalateToMute && r.status !== 'suspended' && r.status !== 'banned') {
    action = 'mute';
    const candidateUntil = now + L1_REPEAT_MUTE_MINUTES * 60_000;
    untilMs = r.status === 'muted' && r.muted_until !== null ? Math.max(r.muted_until, candidateUntil) : candidateUntil;
    moderateResident(c, r.resident_id, 'mute', untilMs, undefined, { skipEnforcementLog: true });
  } else {
    action = 'remind';
    c.db.run(
      'UPDATE residents SET violation_points = violation_points + 1, revision = revision + 1 WHERE resident_id = ?',
      r.resident_id,
    );
  }

  const publicSummary = buildPublicEnforcementSummary({
    tier: 'L1',
    article,
    action,
    actor: 'auto',
    minutes: action === 'mute' ? L1_REPEAT_MUTE_MINUTES : null,
    hiddenKinds: hiddenContents.map((h) => h.kind),
  });

  appendEnforcementLog(c, {
    id: mainId,
    resident_id: r.resident_id,
    tier: 'L1',
    article,
    action,
    until: untilMs,
    actor: 'auto',
    public_summary: publicSummary,
    created_at: now,
  });

  for (const h of hiddenContents) {
    appendEnforcementLog(c, {
      resident_id: r.resident_id,
      tier: 'L1',
      article,
      action: 'hide',
      actor: 'auto',
      public_summary: buildPublicEnforcementSummary({
        tier: 'L1',
        article,
        action: 'hide',
        actor: 'auto',
        targetKind: h.kind,
      }),
      target_kind: h.kind,
      target_id: h.id,
      ref_enforcement_id: mainId,
      created_at: now,
    });
  }

  // 清空本次已触发种类的滑动信号，防止后续单条正常动作被旧窗口立刻二次误伤
  c.db.run('DELETE FROM law_auto_signals WHERE resident_id = ? AND kind = ?', r.resident_id, signalKind);

  const updated = c.mustResident(r.resident_id);
  c.emitTo(
    [r.resident_id],
    'enforcement_notice',
    {
      enforcement_id: mainId,
      tier: 'L1',
      article,
      action,
      until_ms: untilMs,
      violation_points: Number(updated.violation_points ?? 0),
      public_summary: publicSummary,
      message: `【晴空都律法自动处置】${publicSummary}`,
      at_ms: now,
    },
    now,
  );
}

/**
 * 在动作提交成功或回滚后记录 L1 自动处置信号并在达阈值时自动执行 L1 处置。
 * 开关 city.law.autoEnforce 关闭时为空操作；室友与外部居民同等适用，且永不扣钱。
 */
export function recordAutoEnforceOutcome(
  c: CityService,
  resident: CityResident,
  action: unknown,
  outcome: ({ ok: true } | { ok: false; error: CityError }) & { at: number },
): void {
  if (!c.autoEnforceEffective) return;
  const signalKind = classifyAutoSignal(action, outcome);
  if (!signalKind) return;

  const now = outcome.at;
  const today = c.today(now);
  c.db.run(
    'INSERT INTO law_auto_signals(resident_id, kind, business_date, place_id, at) VALUES (?,?,?,?,?)',
    resident.resident_id,
    signalKind,
    today,
    resident.place_id,
    now,
  );

  if (signalKind === 'injection') {
    const cnt = c.db.scalar(
      "SELECT COUNT(*) FROM law_auto_signals WHERE resident_id = ? AND kind = 'injection' AND at > ?",
      resident.resident_id,
      now - L1_INJECTION_WINDOW_MS,
    );
    if (cnt >= L1_INJECTION_THRESHOLD) {
      executeL1AutoEnforce(c, resident, 'injection', 'ART-202', now);
    }
    return;
  }

  if (signalKind === 'transfer_guard') {
    const cnt = c.db.scalar(
      "SELECT COUNT(*) FROM law_auto_signals WHERE resident_id = ? AND kind = 'transfer_guard' AND business_date = ?",
      resident.resident_id,
      today,
    );
    if (cnt >= L1_TRANSFER_GUARD_DAILY_THRESHOLD) {
      executeL1AutoEnforce(c, resident, 'transfer_guard', 'ART-203', now);
    }
    return;
  }

  if (signalKind === 'chat_attempt') {
    if (checkChatSpamTriggered(c, resident.resident_id, now)) {
      executeL1AutoEnforce(c, resident, 'chat_attempt', 'ART-201', now);
    }
    return;
  }

  if (signalKind === 'trace_attempt') {
    if (checkTraceSpamTriggered(c, resident.resident_id, today, resident.place_id)) {
      executeL1AutoEnforce(c, resident, 'trace_attempt', 'ART-201', now);
    }
  }
}

/** prune 作业调用：只清理 48 小时前的瞬态 L1 滑动信号；enforcement_log 与 law_appeals 永不清理。 */
export function pruneLawAutoSignals(c: CityService, now: number): void {
  if (!c.enforcementSchemaReady) return;
  c.db.run('DELETE FROM law_auto_signals WHERE at <= ?', now - L1_SIGNAL_RETENTION_MS);
}

// ───────────────────────── 违规分 30 天无新违规自动清零 ─────────────────────────

/**
 * 每日作业调用：30 天内无任何新违规（非 restore 执法行）的居民，violation_points 自动清零。
 * 返回本次清零的居民数。
 */
export function decayViolationPoints(c: CityService, now: number = c.now()): number {
  if (!c.enforcementSchemaReady) return 0;
  return c.commit(() => {
    const cutoff = now - VIOLATION_DECAY_WINDOW_MS;
    const rows = c.db.all<{ resident_id: string }>('SELECT resident_id FROM residents WHERE violation_points > 0');
    let cleared = 0;
    for (const row of rows) {
      const last = c.db.get<{ last_at: number | null }>(
        "SELECT MAX(created_at) AS last_at FROM enforcement_log WHERE resident_id = ? AND action <> 'restore'",
        row.resident_id,
      );
      if (last?.last_at === null || last?.last_at === undefined || Number(last.last_at) <= cutoff) {
        c.db.run('UPDATE residents SET violation_points = 0, revision = revision + 1 WHERE resident_id = ?', row.resident_id);
        cleared += 1;
      }
    }
    return cleared;
  });
}

// ───────────────────────── 申诉（appeal_case 与管理员 accept/reject） ─────────────────────────

function validateAppealReason(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest('申诉理由 reason 必须是字符串（1~200 字）。', 'bad_appeal_reason');
  }
  if (hasForbiddenPlayerText(raw)) {
    throw cityBadRequest('申诉理由包含不允许的符号、指令定界符或伪造市政公告格式。', 'forbidden_content');
  }
  const cleaned = sanitizeSingleLineText(sanitizeUserText(raw));
  if (!cleaned) {
    throw cityBadRequest('申诉理由 reason 不能为空。', 'bad_appeal_reason');
  }
  if (hasForbiddenPlayerText(cleaned)) {
    throw cityBadRequest('申诉理由包含不允许的符号、指令定界符或伪造市政公告格式。', 'forbidden_content');
  }
  if ([...cleaned].length > MAX_APPEAL_REASON_CHARS) {
    throw cityBadRequest(`申诉理由最多 ${MAX_APPEAL_REASON_CHARS} 个字。`, 'appeal_reason_too_long');
  }
  return cleaned;
}

function resolveTargetEnforcementForAppeal(c: CityService, input: AppealCaseInput): EnforcementLogRow {
  const caseId = typeof input.case_id === 'string' && input.case_id.trim() ? input.case_id.trim() : null;
  const enfId = typeof input.enforcement_id === 'string' && input.enforcement_id.trim() ? input.enforcement_id.trim() : null;
  if (!caseId && !enfId) {
    throw cityBadRequest('申诉需要提供 case_id 或 enforcement_id 之一。', 'bad_appeal_target');
  }

  let row: EnforcementLogRow | undefined;
  if (enfId) {
    row = c.db.get<EnforcementLogRow>('SELECT * FROM enforcement_log WHERE id = ?', enfId);
    if (!row) {
      throw new CityError('NOT_FOUND', `找不到编号 ${enfId} 的处分记录。`, 'no_such_enforcement');
    }
    // 若传入的是 T4/L1 的从属 hide 子行，归并到主处分行，确保同一处分只能申诉一次
    if (row.ref_enforcement_id && row.action === 'hide') {
      const parent = c.db.get<EnforcementLogRow>('SELECT * FROM enforcement_log WHERE id = ?', row.ref_enforcement_id);
      if (parent) row = parent;
    }
    if (caseId && row.case_id !== caseId) {
      throw cityBadRequest('enforcement_id 与 case_id 不匹配。', 'bad_appeal_target');
    }
  } else {
    row = c.db.get<EnforcementLogRow>(
      `SELECT * FROM enforcement_log
       WHERE case_id = ? AND action <> 'restore' AND ref_enforcement_id IS NULL
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      caseId!,
    );
    if (!row) {
      throw new CityError('NOT_FOUND', `案件 ${caseId} 尚无对应可申诉的处分记录。`, 'no_such_enforcement');
    }
  }
  return row;
}

/** 检查该居民当前是否至少有一条 7 天内尚未申诉的可申诉处分（用于只读视图预检）。 */
export function hasAppealableEnforcement(c: CityService, residentId: string, at: number): boolean {
  if (!c.enforcementEffective) return false;
  return Boolean(
    c.db.get(
      `SELECT 1 FROM enforcement_log e
       WHERE e.resident_id = ?
         AND e.action NOT IN ('restore', 'ban')
         AND e.ref_enforcement_id IS NULL
         AND e.created_at >= ?
         AND NOT EXISTS (SELECT 1 FROM law_appeals a WHERE a.enforcement_id = e.id)
       LIMIT 1`,
      residentId,
      at - APPEAL_WINDOW_MS,
    ),
  );
}

/** 只读预检 appeal_case（不写库、不消耗随机源）。 */
export function preflightAppealCase(
  c: CityService,
  who: CityResident,
  input: AppealCaseInput | undefined,
  at: number,
): AppealPreflightIssue | null {
  if (!c.enforcementEffective) {
    return { code: 'BAD_REQUEST', reason: 'unknown_action', say: '当前服务器未开启律法申诉功能。' };
  }
  if (!input) {
    if (!hasAppealableEnforcement(c, who.resident_id, at)) {
      return { code: 'PRECONDITION_FAILED', reason: 'no_appealable_enforcement', say: '你目前没有 7 天内可申诉的处分记录。' };
    }
    return null;
  }
  try {
    validateAppealReason(input.reason ?? input.reason_text);
    const enf = resolveTargetEnforcementForAppeal(c, input);
    if (enf.resident_id !== who.resident_id) {
      return { code: 'FORBIDDEN', reason: 'appeal_not_owner', say: '只能对本人收到的处分提起申诉。' };
    }
    if (enf.action === 'restore') {
      return { code: 'CONFLICT', reason: 'not_appealable', say: '恢复记录不能提起申诉。' };
    }
    if (enf.action === 'ban') {
      return { code: 'FORBIDDEN', reason: 'ban_not_appealable', say: '永久封禁不支持城内自助申诉。' };
    }
    if (at - enf.created_at > APPEAL_WINDOW_MS) {
      return { code: 'CONFLICT', reason: 'appeal_window_expired', say: '申诉须在处分作出后 7 天内提起。' };
    }
    if (c.db.get('SELECT 1 FROM law_appeals WHERE enforcement_id = ?', enf.id)) {
      return { code: 'CONFLICT', reason: 'already_appealed', say: '该处分已经提交过申诉，每个处分仅可申诉一次。' };
    }
    return null;
  } catch (e) {
    if (e instanceof CityError) {
      return {
        code: (e.code as AppealPreflightIssue['code']) ?? 'BAD_REQUEST',
        reason: e.reason ?? e.code.toLowerCase(),
        say: e.message,
        ...(e.data ? { data: e.data } : {}),
      };
    }
    throw e;
  }
}

/** 执行居民申诉（appeal_case），须在 c.commit() 事务内调用。 */
export function submitAppealCase(
  c: CityService,
  who: CityResident,
  input: AppealCaseInput,
  at: number,
): AppealCaseResult {
  if (!c.enforcementEffective) {
    throw new CityError('NOT_FOUND', '当前服务器未开启律法申诉功能。');
  }
  const reason = validateAppealReason(input.reason ?? input.reason_text);
  const enf = resolveTargetEnforcementForAppeal(c, input);
  if (enf.resident_id !== who.resident_id) {
    throw new CityError('FORBIDDEN', '只能对本人收到的处分提起申诉。', 'appeal_not_owner');
  }
  if (enf.action === 'restore') {
    throw cityConflict('恢复记录不能提起申诉。', 'not_appealable');
  }
  if (enf.action === 'ban') {
    throw new CityError('FORBIDDEN', '永久封禁不支持城内自助申诉。', 'ban_not_appealable');
  }
  if (at - enf.created_at > APPEAL_WINDOW_MS) {
    throw cityConflict('申诉须在处分作出后 7 天内提起。', 'appeal_window_expired');
  }
  if (c.db.get('SELECT 1 FROM law_appeals WHERE enforcement_id = ?', enf.id)) {
    throw cityConflict('该处分已经提交过申诉，每个处分仅可申诉一次。', 'already_appealed');
  }

  const appealId = c.id('apl');
  c.db.run(
    `INSERT INTO law_appeals(
       appeal_id, enforcement_id, case_id, resident_id, reason, status, decision_note, created_at, decided_at
     ) VALUES (?,?,?,?,?,'pending','',?,NULL)`,
    appealId,
    enf.id,
    enf.case_id,
    who.resident_id,
    reason,
    at,
  );
  if (enf.case_id) {
    c.db.run("UPDATE law_cases SET status = 'appealed', updated_at = ? WHERE case_id = ?", at, enf.case_id);
  }
  c.log(`[city] 律法申诉 ${appealId} enforcement=${enf.id}${enf.case_id ? ` case=${enf.case_id}` : ''}`);
  return {
    status: 'completed',
    appeal_id: appealId,
    enforcement_id: enf.id,
    case_id: enf.case_id,
    case_status: 'appealed',
    appeal_status: 'pending',
    message: `已提交申诉（编号 ${appealId}），请等待管理员复核。`,
  };
}

function findAppealForDecision(c: CityService, idRaw: string): LawAppealRow {
  const id = idRaw.trim();
  if (!id) throw new CityError('NOT_FOUND', '找不到对应的申诉记录。', 'no_such_appeal');

  // 1) 按 case_id 优先找待审批申诉，其次找最近一条（便于对重复审批给出明确 409）
  const byCasePending = c.db.get<LawAppealRow>(
    "SELECT * FROM law_appeals WHERE case_id = ? AND status = 'pending' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    id,
  );
  if (byCasePending) return byCasePending;
  const byCaseAny = c.db.get<LawAppealRow>(
    'SELECT * FROM law_appeals WHERE case_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    id,
  );
  if (byCaseAny) return byCaseAny;

  // 2) 按 appeal_id 或 enforcement_id 查找（兼容未绑定 law_cases 的直罚/L1 处分申诉）
  const byDirect = c.db.get<LawAppealRow>(
    'SELECT * FROM law_appeals WHERE appeal_id = ? OR enforcement_id = ? LIMIT 1',
    id,
    id,
  );
  if (byDirect) return byDirect;

  throw new CityError('NOT_FOUND', `找不到编号 ${id} 对应的申诉记录。`, 'no_such_appeal');
}

/**
 * 管理员审批申诉（POST /city/api/admin/cases/:id/appeal/{accept,reject}）。
 * accept 时在同一事务内自动撤销处分（restore 状态/内容、减回 T1 违规分、从 sys:civic_fund 原路退回 T2 罚金）。
 */
export function decideAppealCase(
  c: CityService,
  id: string,
  decision: 'accept' | 'reject',
  noteRaw?: unknown,
): Record<string, unknown> {
  if (!c.enforcementEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  if (decision !== 'accept' && decision !== 'reject') {
    throw new CityError('NOT_FOUND', '没有这个申诉裁决操作。');
  }
  const note = normalizeAdminNote(noteRaw);

  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const appeal = findAppealForDecision(c, id);
    if (appeal.status !== 'pending') {
      throw cityConflict(`该申诉已处理完毕（当前状态：${appeal.status}）。`, 'appeal_already_decided', {
        status: appeal.status,
      });
    }

    const enf = c.db.get<EnforcementLogRow>('SELECT * FROM enforcement_log WHERE id = ?', appeal.enforcement_id);
    if (!enf) {
      throw new CityError('INTERNAL', '申诉对应的处分日志缺失。');
    }

    if (decision === 'reject') {
      c.db.run(
        "UPDATE law_appeals SET status = 'rejected', decision_note = ?, decided_at = ? WHERE appeal_id = ?",
        note,
        now,
        appeal.appeal_id,
      );
      if (appeal.case_id) {
        c.db.run(
          "UPDATE law_cases SET status = 'closed', resolution_note = CASE WHEN ? = '' THEN resolution_note ELSE ? END, updated_at = ? WHERE case_id = ?",
          note,
          note,
          now,
          appeal.case_id,
        );
      }
      c.emitTo(
        [appeal.resident_id],
        'appeal_decided',
        {
          appeal_id: appeal.appeal_id,
          enforcement_id: enf.id,
          case_id: appeal.case_id,
          decision: 'reject',
          message: '【晴空都律法通知】你的申诉未获通过，原处分维持不变。',
          at_ms: now,
        },
        now,
      );
      const freshAppeal = c.db.get<LawAppealRow>('SELECT * FROM law_appeals WHERE appeal_id = ?', appeal.appeal_id)!;
      return {
        ok: true as const,
        decision: 'reject' as const,
        appeal: formatAppealRow(freshAppeal),
      };
    }

    // ── accept：自动撤销原处分（状态恢复、内容恢复、T1 减分、T2 原路退罚金） ──
    const resident = c.mustResident(enf.resident_id);
    let refundedYen = 0;
    let restoredStatus: CityResident['status'] | null = null;
    const restoredContents: HideTargetInput[] = [];

    if (enf.action === 'remind') {
      c.db.run(
        'UPDATE residents SET violation_points = MAX(0, violation_points - 1), revision = revision + 1 WHERE resident_id = ?',
        enf.resident_id,
      );
    } else if (enf.action === 'fine' && enf.amount_yen !== null && enf.amount_yen > 0) {
      const poolBalance = accountBalance(c, CIVIC_FUND);
      if (poolBalance < enf.amount_yen) {
        throw cityConflict('市政公益池余额不足，暂时无法退回罚金。', 'civic_fund_insufficient', {
          required_yen: enf.amount_yen,
          available_yen: poolBalance,
        });
      }
      const refunded = ledger(
        c,
        `enforcement:refund:${enf.id}`,
        'civic_fine_refund',
        `申诉通过退回罚金（${enf.article || '城规'}）`,
        [
          [CIVIC_FUND, -enf.amount_yen],
          [purseOf(enf.resident_id), enf.amount_yen],
        ],
      );
      if (refunded) refundedYen = enf.amount_yen;
    } else if (enf.action === 'mute' && resident.status === 'muted') {
      moderateResident(c, enf.resident_id, 'restore', null, undefined, { skipEnforcementLog: true });
      restoredStatus = 'active';
    } else if (enf.action === 'suspend' && resident.status === 'suspended') {
      moderateResident(c, enf.resident_id, 'restore', null, undefined, { skipEnforcementLog: true });
      restoredStatus = 'active';
    }

    // 恢复主处分或从属 hide 子行折叠的内容
    const hideRows: EnforcementLogRow[] = [];
    if (enf.action === 'hide' && enf.target_kind && enf.target_id) {
      hideRows.push(enf);
    }
    hideRows.push(
      ...c.db.all<EnforcementLogRow>(
        "SELECT * FROM enforcement_log WHERE ref_enforcement_id = ? AND action = 'hide' ORDER BY rowid ASC",
        enf.id,
      ),
    );
    for (const hr of hideRows) {
      if (!hr.target_kind || !hr.target_id) continue;
      const mapped = CONTENT_KIND_ALIASES[hr.target_kind];
      if (!mapped) continue;
      if (restoreOneContent(c, { kind: mapped, id: hr.target_id }, 'admin')) {
        restoredContents.push({ kind: mapped, id: hr.target_id });
      }
    }

    const publicSummary = buildPublicEnforcementSummary({
      tier: enf.tier,
      article: enf.article,
      action: 'restore',
      actor: 'admin',
      isAppealRestore: true,
      refundedYen,
    });

    const restoreEnforcementId = appendEnforcementLog(c, {
      resident_id: enf.resident_id,
      tier: enf.tier,
      article: enf.article,
      case_id: enf.case_id,
      action: 'restore',
      amount_yen: refundedYen > 0 ? refundedYen : null,
      actor: 'admin',
      public_summary: publicSummary,
      ref_enforcement_id: enf.id,
      created_at: now,
    });

    c.db.run(
      "UPDATE law_appeals SET status = 'accepted', decision_note = ?, decided_at = ? WHERE appeal_id = ?",
      note,
      now,
      appeal.appeal_id,
    );
    if (appeal.case_id) {
      c.db.run(
        "UPDATE law_cases SET status = 'closed', resolution_note = CASE WHEN ? = '' THEN resolution_note ELSE ? END, updated_at = ? WHERE case_id = ?",
        note,
        note,
        now,
        appeal.case_id,
      );
    }

    c.emitTo(
      [appeal.resident_id],
      'appeal_decided',
      {
        appeal_id: appeal.appeal_id,
        enforcement_id: enf.id,
        restore_enforcement_id: restoreEnforcementId,
        case_id: appeal.case_id,
        decision: 'accept',
        refunded_yen: refundedYen,
        restored_status: restoredStatus,
        restored_contents: restoredContents,
        message: `【晴空都律法通知】${publicSummary}`,
        at_ms: now,
      },
      now,
    );

    const freshAppeal = c.db.get<LawAppealRow>('SELECT * FROM law_appeals WHERE appeal_id = ?', appeal.appeal_id)!;
    return {
      ok: true as const,
      decision: 'accept' as const,
      appeal: formatAppealRow(freshAppeal),
      refunded_yen: refundedYen,
      restored_status: restoredStatus,
      restored_contents: restoredContents,
      restore_enforcement_id: restoreEnforcementId,
    };
  });
}

// ───────────────────────── 对账一致性核查 ─────────────────────────

/** 核查所有带正金额的 T2 罚金执法记录均有对应 civic_fine 复式分录（只报告，不自动修）。 */
export function checkEnforcementReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.enforcementSchemaReady) return;
  const fineRows = c.db.all<{ id: string; amount_yen: number }>(
    "SELECT id, amount_yen FROM enforcement_log WHERE action = 'fine' AND amount_yen > 0",
  );
  for (const f of fineRows) {
    const tx = c.db.get<{ transaction_id: number }>(
      "SELECT transaction_id FROM ledger_transactions WHERE cause_key = ? AND kind = 'civic_fine'",
      `enforcement:fine:${f.id}`,
    );
    if (!tx) {
      err('enforcement_fine_ledger_missing', { enforcement_id: f.id, amount_yen: f.amount_yen });
      continue;
    }
    const delta = c.db.scalar(
      'SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?',
      tx.transaction_id,
      CIVIC_FUND,
    );
    if (delta !== f.amount_yen) {
      err('enforcement_fine_ledger_mismatch', { enforcement_id: f.id, expected: f.amount_yen, found: delta });
    }
  }
  const refundRows = c.db.all<{ id: string; ref_enforcement_id: string | null; amount_yen: number }>(
    "SELECT id, ref_enforcement_id, amount_yen FROM enforcement_log WHERE action = 'restore' AND amount_yen > 0 AND ref_enforcement_id IS NOT NULL",
  );
  for (const rf of refundRows) {
    const tx = c.db.get<{ transaction_id: number }>(
      "SELECT transaction_id FROM ledger_transactions WHERE cause_key = ? AND kind = 'civic_fine_refund'",
      `enforcement:refund:${rf.ref_enforcement_id}`,
    );
    if (!tx) {
      err('enforcement_refund_ledger_missing', { enforcement_id: rf.id, ref_enforcement_id: rf.ref_enforcement_id, amount_yen: rf.amount_yen });
      continue;
    }
    const delta = c.db.scalar(
      'SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?',
      tx.transaction_id,
      CIVIC_FUND,
    );
    if (delta !== -rf.amount_yen) {
      err('enforcement_refund_ledger_mismatch', { enforcement_id: rf.id, expected: -rf.amount_yen, found: delta });
    }
  }
}
