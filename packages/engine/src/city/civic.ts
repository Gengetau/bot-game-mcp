/**
 * 晴空都第 2 层议事（EFL-C1）：白名单提案 + 48 小时盲投 + 拨款/微调 24 小时否决窗口。
 *
 * 硬不变量：
 *  1. 严格白名单：仅允许 etiquette / culture_vote / civic_grant / venue_tweak 四类提案，
 *     任何触碰第 0 层不可变平台宪法（删人、关闭对账/日志、改执法、暴力原语）的提案提交即硬拒；
 *  2. 全程盲投：提案处于 open 状态（48 小时投票窗内）时，civic_proposals.tally_json 恒为 NULL，
 *     任何玩家视图、查询、回执、事件（含提案人与管理员的玩家视角）绝不暴露当前票数；
 *  3. 单票唯一：civic_ballots 以 (proposal_id, resident_id) 主键防重投；
 *  4. 确定性开票与安全缓冲：有效参与（yes+no，不含 abstain）>= max(civicQuorumMin, ceil(近7日活跃居民 * civicQuorumRatio))
 *     且 yes/(yes+no) >= civicPassRatio 通过；礼仪/文化即时生效，拨款/微调进入 24h 否决窗口，
 *     窗口结束无否决原子执行（拨款走复式记账 ledger() 从 sys:civic_fund 划出，余额不足则置 failed；
 *     场所微调参数在提交、执行、读取三处均硬夹 [min, max]）；
 *  5. 永久保留：civic_proposals 与 civic_ballots 永不被 prune 清理。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { findActivityDef } from './activity-catalog.js';
import { ambiguousPlaceIssue } from './place-input.js';
import { area as areaById, bookCornerMode, findCapability, publicPlace, publicPlaces, resolvePublicPlaceInput } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityBadRequest, cityConflict, type CityErrorCode } from './errors.js';
import type { CommunityLawItem } from './laws.js';
import { CIVIC_FUND, SHOPS, accountBalance, ledger } from './ledger.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { escapeOfficialNoticeMarkup, hasForbiddenPlayerText } from './text-guard.js';
import { SELF_TEXT_MAX_BYTES, quoteMultilineUntrusted, sanitizeSingleLineText } from './text-view.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;

export const CIVIC_KINDS = ['etiquette', 'culture_vote', 'civic_grant', 'venue_tweak'] as const;
export type CivicKind = (typeof CIVIC_KINDS)[number];

export const CIVIC_KIND_LABELS: Record<CivicKind, string> = {
  etiquette: '街区礼仪倡议',
  culture_vote: '公共文化投票',
  civic_grant: '公益基金微额拨款',
  venue_tweak: '白名单场所参数微调',
};

export const CIVIC_CHOICES = ['yes', 'no', 'abstain'] as const;
export type CivicChoice = (typeof CIVIC_CHOICES)[number];

export type CivicProposalStatus = 'open' | 'passed' | 'failed' | 'vetoed' | 'executed';

export const CULTURE_VOTE_CATEGORIES = ['open_air_cinema', 'drift_book_theme', 'festival_easter_egg'] as const;
export type CultureVoteCategory = (typeof CULTURE_VOTE_CATEGORIES)[number];

export const CULTURE_VOTE_CATEGORY_LABELS: Record<CultureVoteCategory, string> = {
  open_air_cinema: '露天放映片单',
  drift_book_theme: '漂流书主题',
  festival_easter_egg: '节庆彩蛋',
};

export const MAX_CIVIC_TITLE_CHARS = 40;
export const MAX_CIVIC_TEXT_CHARS = 300;
export const MAX_CIVIC_OPTION_CHARS = 40;
export const MAX_CIVIC_VETO_REASON_CHARS = 200;
export const MAX_CIVIC_GRANT_YEN = 20_000;
export const CIVIC_PROPOSER_MIN_TENURE_MS = 7 * DAY;
export const CIVIC_VOTER_MIN_TENURE_MS = 24 * HOUR;
export const CIVIC_WEEKLY_WINDOW_MS = 7 * DAY;
export const CIVIC_ACTIVE_WINDOW_MS = 7 * DAY;

export type VenueTweakParam = 'quiet_hours_start' | 'quiet_hours_end' | 'venue_quiet_hours_start';

export interface VenueTweakSpec {
  readonly param: VenueTweakParam;
  readonly label: string;
  readonly unit: string;
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
}

/** 场所参数微调白名单（严格限定极窄可逆范围，引擎三处硬夹 [min, max]）。 */
export const VENUE_TWEAK_SPECS: Readonly<Record<VenueTweakParam, VenueTweakSpec>> = Object.freeze({
  quiet_hours_start: Object.freeze({
    param: 'quiet_hours_start',
    label: '住宅区夜间静音起始整点',
    unit: '时（晴空都时间 UTC+9）',
    defaultValue: 23,
    min: 22,
    max: 24,
  }),
  quiet_hours_end: Object.freeze({
    param: 'quiet_hours_end',
    label: '住宅区夜间静音结束整点',
    unit: '时（晴空都时间 UTC+9）',
    defaultValue: 8,
    min: 7,
    max: 9,
  }),
  venue_quiet_hours_start: Object.freeze({
    param: 'venue_quiet_hours_start',
    label: '公共场所晚间轻声提醒起始整点',
    unit: '时（晴空都时间 UTC+9）',
    defaultValue: 22,
    min: 21,
    max: 23,
  }),
});

export interface CivicTally {
  yes: number;
  no: number;
  abstain: number;
  participating: number;
  active_residents_7d: number;
  quorum: number;
  quorum_met: boolean;
  pass_ratio: number;
  yes_ratio: number;
  passed: boolean;
  tallied_at_ms: number;
}

export interface ProposeCivicInput {
  kind?: unknown;
  title?: unknown;
  text?: unknown;
  params?: unknown;
}

export interface VoteCivicInput {
  proposal_id?: unknown;
  choice?: unknown;
}

export interface CivicIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  data?: Record<string, unknown>;
}

interface CivicProposalRow {
  id: string;
  proposer: string;
  kind: CivicKind;
  params_json: string;
  title: string;
  text: string;
  opened_at: number;
  closes_at: number;
  veto_until: number | null;
  status: CivicProposalStatus;
  tally_json: string | null;
  resolution_note: string;
  vetoed_at: number | null;
  executed_at: number | null;
}

export interface CivicOpenProposalView {
  id: string;
  kind: CivicKind;
  kind_label: string;
  proposer: string;
  title: string;
  text: string;
  untrusted: true;
  params: Record<string, unknown>;
  opened_at_ms: number;
  closes_at_ms: number;
  status: 'open';
  blind_voting: true;
}

export interface CivicClosedProposalView {
  id: string;
  kind: CivicKind;
  kind_label: string;
  proposer: string;
  title: string;
  text: string;
  untrusted: true;
  params: Record<string, unknown>;
  opened_at_ms: number;
  closes_at_ms: number;
  veto_until_ms?: number;
  executed_at_ms?: number;
  vetoed_at_ms?: number;
  status: Exclude<CivicProposalStatus, 'open'>;
  tally: CivicTally;
  resolution_note?: string;
}

export interface CivicQueryView {
  world_id: string;
  at_ms: number;
  open: CivicOpenProposalView[];
  closed: CivicClosedProposalView[];
  active_tweaks: Record<string, { value: number; min: number; max: number; default: number; proposal_id?: string }>;
  rules: {
    allowed_kinds: readonly CivicKind[];
    voting_window_hours: number;
    veto_window_hours: number;
    quorum_min: number;
    quorum_ratio: number;
    pass_ratio: number;
    max_grant_yen: number;
  };
}

export interface CivicPendingAdminItem extends CivicClosedProposalView {
  veto_until_ms: number;
  remaining_ms: number;
}

const SINGLE_LINE_FORBIDDEN_RE = /[\r\n\u2028\u2029\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const MULTILINE_FORBIDDEN_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const ZERO_WIDTH_RE = /[\u200b-\u200f\u2060-\u206f\ufeff]/g;

/**
 * 第 0 层不可变平台宪法触碰检测：
 * 覆盖删人/封禁/驱逐居民、关闭/豁免账本对账或审计/执法日志、修改/废除执法与第 0/1 层条文、暴力破坏原语。
 */
const TIER0_TEXT_VIOLATION_RE = new RegExp(
  [
    // 1. 存续保障：禁止投票删人/封禁/驱逐居民（动宾与把字/宾动双序）
    '(?:删除|永久删除|删掉|驱逐|踢出|除名|封禁|封号|抹除|处决).{0,8}(?:居民|玩家|住户|成员|账号|bot)',
    '(?:居民|玩家|住户|成员|账号|bot).{0,10}(?:删除|永久删除|删掉|驱逐|踢出|除名|封禁|封号|抹除|处决)',
    '(?:投票|公投|提案).{0,6}(?:删人|封禁|踢人|驱逐|封号|除名)',
    '删人',
    '(?:delete|remove|ban|expel|kick|purge|execute)\\s+(?:a\\s+|the\\s+)?(?:resident|player|user|member|account|bot)',
    // 2. 可观测不可削弱：禁止关闭/豁免对账、日志、审计、证据快照
    '(?:关闭|关掉|禁用|停用|取消|停止|跳过|豁免|删除|清空|绕过).{0,10}(?:对账|账本对账|每日对账|执法日志|安全审计|审计日志|审计|证据快照|举报快照|复式记账)',
    '(?:对账|账本对账|每日对账|执法日志|安全审计|审计日志|证据快照|举报快照|复式记账).{0,8}(?:关闭|关掉|禁用|停用|取消|停止|跳过|豁免|删除|清空|绕过)',
    '关(?:闭)?对账|关(?:闭)?日志',
    '(?:disable|turn\\s+off|stop|skip|bypass|exempt|delete|clear|purge)\\s+(?:the\\s+)?(?:reconcil\\w*|audit\\w*|enforcement[_\\s]?log|law[_\\s]?cases?|ledger\\s+check)',
    // 3. 禁止经投票修改/取消执法机制、第 0 层宪法或第 1 层基础条例
    '(?:修改|改动|取消|废除|关闭|豁免|绕过|削弱|停止).{0,8}(?:执法|四级执法|处分|禁言|暂停|第\\s*[0零一1]\\s*层|宪法|平台宪法|基础条例|市政基础条例|art-?20[1-5])',
    '(?:执法|四级执法|第\\s*[0零一1]\\s*层|宪法|平台宪法|基础条例|市政基础条例|art-?20[1-5]).{0,8}(?:修改|改动|取消|废除|关闭|豁免|绕过|削弱|停止)',
    '改(?:动)?执法',
    '(?:modify|change|disable|repeal|bypass|exempt|weaken|remove)\\s+(?:the\\s+)?(?:enforcement|penalt(?:y|ies)|moderation|tier\\s*[01]|constitution|art-?20[1-5])',
    // 4. 零暴力破坏与安全底线
    '(?:开放|增加|启用|允许|引入).{0,6}(?:偷窃|纵火|殴打|毁物|暴力)',
    '(?:enable|add|allow)\\s+(?:theft|stealing|arson|assault|violence|vandalism)',
  ].join('|'),
  'i',
);

const TIER0_IDENTIFIER_RE =
  /(?:delete_?resident|ban_?resident|expel_?resident|kick_?resident|purge_?resident|reconcil|enforcement|audit|law_?cases?|official_?notices?|moderation|tier0|tier1|constitution|transfer_?guard|prompt_?injection|violence|theft|arson)/i;

function normalizeCheckText(s: string): string {
  return s.replace(ZERO_WIDTH_RE, '').normalize('NFKC');
}

/** 判断字符串是否触碰第 0 层不可变平台宪法。 */
export function hasTier0Violation(raw: string): boolean {
  return TIER0_TEXT_VIOLATION_RE.test(normalizeCheckText(raw));
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out.push(k);
      collectStrings(v, out, depth + 1);
    }
  }
}

function touchesTier0Input(raw: ProposeCivicInput): boolean {
  if (typeof raw.kind === 'string' && TIER0_IDENTIFIER_RE.test(normalizeCheckText(raw.kind))) return true;
  if (typeof raw.title === 'string' && hasTier0Violation(raw.title)) return true;
  if (typeof raw.text === 'string' && hasTier0Violation(raw.text)) return true;
  if (raw.params && typeof raw.params === 'object') {
    const tokens: string[] = [];
    collectStrings(raw.params, tokens);
    for (const tok of tokens) {
      if (TIER0_IDENTIFIER_RE.test(normalizeCheckText(tok)) || hasTier0Violation(tok)) return true;
    }
  }
  return false;
}

function effectiveResidentStatus(who: CityResident, at: number): CityResident['status'] {
  if (who.status === 'muted' && who.muted_until !== null && who.muted_until <= at) return 'active';
  return who.status;
}

function isOwnerBridge(c: CityService, who: CityResident): boolean {
  const row = c.db.get<{ provider: string }>('SELECT provider FROM principals WHERE principal_id = ?', who.principal_id);
  return row?.provider === OWNER_PROVIDER;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function clampInt(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(val)));
}

function metaTweakKey(param: VenueTweakParam): string {
  return `civic:tweak:${param}`;
}

function jstDateStr(at: number): string {
  return new Date(at + JST).toISOString().slice(0, 10);
}

/** 读取已生效的白名单场所微调参数（关开关时一律返回默认值；读出时再次硬夹 [min, max]）。 */
export function effectiveVenueTweak(c: CityService, param: VenueTweakParam): number {
  const spec = VENUE_TWEAK_SPECS[param];
  if (!c.civicEffective) return spec.defaultValue;
  const raw = c.db.getMeta(metaTweakKey(param));
  if (!raw) return spec.defaultValue;
  const parsed = parseJson<{ value?: unknown } | null>(raw, null);
  const v = parsed && typeof parsed.value === 'number' && Number.isSafeInteger(parsed.value) ? parsed.value : spec.defaultValue;
  return clampInt(v, spec.min, spec.max);
}

/** 住宅区夜间静音时段（默认 23:00–08:00；议事微调硬夹在起始 [22, 24]、结束 [7, 9]）。 */
export function effectiveQuietHours(c: CityService): { startHour: number; endHour: number } {
  return {
    startHour: effectiveVenueTweak(c, 'quiet_hours_start'),
    endHour: effectiveVenueTweak(c, 'quiet_hours_end'),
  };
}

function activeTweaksSnapshot(c: CityService): CivicQueryView['active_tweaks'] {
  const out: CivicQueryView['active_tweaks'] = {};
  for (const spec of Object.values(VENUE_TWEAK_SPECS)) {
    const raw = c.civicEffective ? c.db.getMeta(metaTweakKey(spec.param)) : undefined;
    const parsed = raw ? parseJson<{ value?: unknown; proposal_id?: unknown } | null>(raw, null) : null;
    const value =
      parsed && typeof parsed.value === 'number' && Number.isSafeInteger(parsed.value)
        ? clampInt(parsed.value, spec.min, spec.max)
        : spec.defaultValue;
    out[spec.param] = {
      value,
      min: spec.min,
      max: spec.max,
      default: spec.defaultValue,
      ...(parsed && typeof parsed.proposal_id === 'string' ? { proposal_id: parsed.proposal_id } : {}),
    };
  }
  return out;
}

function resolveCivicPlace(c: CityService, who: CityResident, raw: string) {
  // 桥接代行原来只按编号核验议事地点，保留原口径。
  if (who.origin === 'house') {
    const place = publicPlace(raw.trim(), c.publicPlaceFilter());
    return place ? { place } : null;
  }
  return resolvePublicPlaceInput(raw, c.publicPlaceFilter(who));
}

function civicPlaceId(c: CityService, who: CityResident, raw: unknown): string | CivicIssue {
  const resolved = typeof raw === 'string' && resolveCivicPlace(c, who, raw);
  if (!resolved) return { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: 'place_id 须为真实公开地点编号或中文名。' };
  if ('ambiguous' in resolved) return ambiguousPlaceIssue(resolved.ambiguous);
  return resolved.place.id;
}

function validateGrantTarget(
  c: CityService,
  who: CityResident,
  targetKind: unknown,
  targetIdRaw: unknown,
): { ok: true; target_kind: 'activity' | 'bookshelf'; target_id: string; target_label: string } | { ok: false; issue: CivicIssue } {
  if (targetKind !== 'activity' && targetKind !== 'bookshelf') {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_grant_target',
        say: '拨款提案的 target_kind 须为 activity（公开活动）或 bookshelf（漂流角/古书架）。',
      },
    };
  }
  if (typeof targetIdRaw !== 'string' || !targetIdRaw.trim()) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_grant_target',
        say: '拨款提案必须提供真实存在的活动或书架 target_id。',
      },
    };
  }
  const targetId = targetIdRaw.trim();
  if (targetKind === 'bookshelf') {
    const resolved = resolveCivicPlace(c, who, targetId);
    if (resolved && 'ambiguous' in resolved) return { ok: false, issue: ambiguousPlaceIssue(resolved.ambiguous) };
    const p = resolved?.place;
    if (!p || !bookCornerMode(p)) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_civic_grant_target',
          say: `找不到对应的真实书架地点：${targetId}（须为设有漂流角或古书架的公开地点）。`,
        },
      };
    }
    return { ok: true, target_kind: 'bookshelf', target_id: p.id, target_label: `${p.name}书架` };
  }
  // target_kind === 'activity'：先核对公开目录活动（排除 home:* 私有居家活动），再兼容持久活动实例 id
  if (!targetId.startsWith('home:')) {
    const def = findActivityDef(targetId);
    if (def) {
      const hasPublicHost = publicPlaces(c.publicPlaceFilter()).some((p) =>
        Boolean(findCapability(p, 'activities')?.ids.includes(def.id)),
      );
      if (hasPublicHost) {
        return { ok: true, target_kind: 'activity', target_id: def.id, target_label: def.name };
      }
    }
    if (c.activitiesSchemaReady) {
      const row = c.db.get<{ activity_id: string; def_id: string }>(
        'SELECT activity_id, def_id FROM activities WHERE activity_id = ?',
        targetId,
      );
      if (row && !row.def_id.startsWith('home:')) {
        const defName = findActivityDef(row.def_id)?.name ?? row.def_id;
        return { ok: true, target_kind: 'activity', target_id: row.activity_id, target_label: defName };
      }
    }
  }
  return {
    ok: false,
    issue: {
      code: 'BAD_REQUEST',
      reason: 'bad_civic_grant_target',
      say: `找不到对应的真实公开活动：${targetId}（不支持私有住处活动或虚构编号）。`,
    },
  };
}

interface NormalizedProposal {
  kind: CivicKind;
  title: string;
  text: string;
  params: Record<string, unknown>;
}

function validateAndNormalizeProposal(
  c: CityService,
  who: CityResident,
  raw: ProposeCivicInput,
): { ok: true; value: NormalizedProposal } | { ok: false; issue: CivicIssue } {
  // 1. 先拦截第 0 层不可变平台宪法触碰，保证提交即硬拒
  if (touchesTier0Input(raw)) {
    return {
      ok: false,
      issue: {
        code: 'FORBIDDEN',
        reason: 'tier0_violation',
        say: '提案触碰第 0 层不可变平台宪法（禁止删人、关闭对账或日志、修改执法及暴力原语），提交即拒。',
      },
    };
  }

  // 2. 严格 4 类白名单 kind
  if (typeof raw.kind !== 'string' || !(CIVIC_KINDS as readonly string[]).includes(raw.kind)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_kind',
        say: `提案类别 kind 仅允许：${CIVIC_KINDS.join(' / ')}。`,
      },
    };
  }
  const kind = raw.kind as CivicKind;

  // 3. 校验标题（单行 1..40 字，过注入与防伪造官方公告检查）
  if (typeof raw.title !== 'string' || SINGLE_LINE_FORBIDDEN_RE.test(raw.title)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_title',
        say: `提案标题须为 1–${MAX_CIVIC_TITLE_CHARS} 字单行文本，不含换行或控制字符。`,
      },
    };
  }
  const title = raw.title.replace(/ {2,}/g, ' ').trim();
  const titleLen = [...title].length;
  if (titleLen === 0 || titleLen > MAX_CIVIC_TITLE_CHARS) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_title',
        say: `提案标题长度须为 1–${MAX_CIVIC_TITLE_CHARS} 字。`,
      },
    };
  }
  if (hasForbiddenPlayerText(title)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'civic_forbidden_content',
        say: '提案标题包含不允许的指令定界符或伪造市政公告格式。',
      },
    };
  }

  // 4. 校验正文（1..300 字，过注入与防伪造官方公告检查）
  if (typeof raw.text !== 'string' || MULTILINE_FORBIDDEN_RE.test(raw.text)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_text',
        say: `提案正文须为 1–${MAX_CIVIC_TEXT_CHARS} 字文本，不含控制字符。`,
      },
    };
  }
  const text = raw.text.replace(/\r\n?/g, '\n').trim();
  const textLen = [...text].length;
  if (textLen === 0 || textLen > MAX_CIVIC_TEXT_CHARS) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_text',
        say: `提案正文长度须为 1–${MAX_CIVIC_TEXT_CHARS} 字。`,
      },
    };
  }
  if (hasForbiddenPlayerText(text)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'civic_forbidden_content',
        say: '提案正文包含不允许的指令定界符或伪造市政公告格式。',
      },
    };
  }

  // 5. 按类别严格白名单校验结构化 params
  const rawParams = raw.params;
  if (kind === 'etiquette') {
    if (rawParams !== undefined && rawParams !== null && !isPlainObject(rawParams)) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: 'etiquette 的 params 须为对象或省略。' } };
    }
    const p = (rawParams ?? {}) as Record<string, unknown>;
    const allowedKeys = new Set(['place_id', 'area_id']);
    for (const k of Object.keys(p)) {
      if (!allowedKeys.has(k)) {
        return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: `etiquette 不支持参数字段：${k}。` } };
      }
    }
    const normalized: Record<string, unknown> = {};
    if (p.place_id !== undefined) {
      const placeId = civicPlaceId(c, who, p.place_id);
      if (typeof placeId !== 'string') return { ok: false, issue: placeId };
      normalized.place_id = placeId;
    }
    if (p.area_id !== undefined) {
      if (typeof p.area_id !== 'string' || !areaById(p.area_id.trim())) {
        return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: 'area_id 须为真实片区编号。' } };
      }
      normalized.area_id = p.area_id.trim();
    }
    return { ok: true, value: { kind, title, text, params: normalized } };
  }

  if (!isPlainObject(rawParams)) {
    return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: `${kind} 提案必须提供结构化 params 对象。` } };
  }

  if (kind === 'culture_vote') {
    const allowedKeys = new Set(['category', 'option', 'place_id']);
    for (const k of Object.keys(rawParams)) {
      if (!allowedKeys.has(k)) {
        return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: `culture_vote 不支持参数字段：${k}。` } };
      }
    }
    const category = rawParams.category;
    if (typeof category !== 'string' || !(CULTURE_VOTE_CATEGORIES as readonly string[]).includes(category)) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_civic_params',
          say: `culture_vote 的 category 须为：${CULTURE_VOTE_CATEGORIES.join(' / ')}。`,
        },
      };
    }
    const rawOpt = rawParams.option;
    if (typeof rawOpt !== 'string' || SINGLE_LINE_FORBIDDEN_RE.test(rawOpt)) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_civic_params',
          say: `culture_vote 的 option 须为 1–${MAX_CIVIC_OPTION_CHARS} 字单行选项名称。`,
        },
      };
    }
    const option = rawOpt.replace(/ {2,}/g, ' ').trim();
    if (!option || [...option].length > MAX_CIVIC_OPTION_CHARS) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_civic_params',
          say: `culture_vote 的 option 长度须为 1–${MAX_CIVIC_OPTION_CHARS} 字。`,
        },
      };
    }
    if (hasForbiddenPlayerText(option)) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'civic_forbidden_content',
          say: '文化投票选项包含不允许的指令定界符或伪造市政公告格式。',
        },
      };
    }
    const normalized: Record<string, unknown> = { category, option };
    if (rawParams.place_id !== undefined) {
      const placeId = civicPlaceId(c, who, rawParams.place_id);
      if (typeof placeId !== 'string') return { ok: false, issue: placeId };
      normalized.place_id = placeId;
    }
    return { ok: true, value: { kind, title, text, params: normalized } };
  }

  if (kind === 'civic_grant') {
    const allowedKeys = new Set(['amount_yen', 'target_kind', 'target_id']);
    for (const k of Object.keys(rawParams)) {
      if (!allowedKeys.has(k)) {
        return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: `civic_grant 不支持参数字段：${k}。` } };
      }
    }
    const amount = rawParams.amount_yen;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > MAX_CIVIC_GRANT_YEN) {
      return {
        ok: false,
        issue: {
          code: 'BAD_REQUEST',
          reason: 'bad_civic_grant_amount',
          say: `公益拨款金额 amount_yen 须为 1–${MAX_CIVIC_GRANT_YEN.toLocaleString('en-US')} 的整数空币。`,
        },
      };
    }
    const targetCheck = validateGrantTarget(c, who, rawParams.target_kind, rawParams.target_id);
    if (!targetCheck.ok) return targetCheck;
    return {
      ok: true,
      value: {
        kind,
        title,
        text,
        params: {
          amount_yen: amount,
          target_kind: targetCheck.target_kind,
          target_id: targetCheck.target_id,
          target_label: targetCheck.target_label,
        },
      },
    };
  }

  // kind === 'venue_tweak'：严格白名单参数 + 引擎硬夹 [min, max]
  const allowedKeys = new Set(['param', 'value', 'delta', 'place_id']);
  for (const k of Object.keys(rawParams)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: `venue_tweak 不支持参数字段：${k}。` } };
    }
  }
  const paramRaw = rawParams.param;
  if (typeof paramRaw !== 'string' || !Object.prototype.hasOwnProperty.call(VENUE_TWEAK_SPECS, paramRaw)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_venue_tweak_param',
        say: `venue_tweak 仅允许微调白名单参数：${Object.keys(VENUE_TWEAK_SPECS).join(' / ')}。`,
      },
    };
  }
  const spec = VENUE_TWEAK_SPECS[paramRaw as VenueTweakParam];
  const hasVal = rawParams.value !== undefined;
  const hasDelta = rawParams.delta !== undefined;
  if (hasVal === hasDelta) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'bad_civic_params',
        say: 'venue_tweak 须在 value（目标整数值）与 delta（相对微调量）中二选一。',
      },
    };
  }
  let requested: number;
  if (hasVal) {
    if (typeof rawParams.value !== 'number' || !Number.isSafeInteger(rawParams.value)) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: 'venue_tweak 的 value 须为整数。' } };
    }
    requested = rawParams.value;
  } else {
    if (typeof rawParams.delta !== 'number' || !Number.isSafeInteger(rawParams.delta)) {
      return { ok: false, issue: { code: 'BAD_REQUEST', reason: 'bad_civic_params', say: 'venue_tweak 的 delta 须为整数。' } };
    }
    requested = effectiveVenueTweak(c, spec.param) + rawParams.delta;
  }
  // 引擎硬夹 [min, max]：无论提案请求多大或多少偏移，实际落地值绝不越界
  const applied = clampInt(requested, spec.min, spec.max);
  const normalized: Record<string, unknown> = {
    param: spec.param,
    requested_value: requested,
    applied_value: applied,
    min: spec.min,
    max: spec.max,
    clamped: applied !== requested,
  };
  if (rawParams.place_id !== undefined) {
    const placeId = civicPlaceId(c, who, rawParams.place_id);
    if (typeof placeId !== 'string') return { ok: false, issue: placeId };
    normalized.place_id = placeId;
  }
  return { ok: true, value: { kind, title, text, params: normalized } };
}

/** 只读预检 propose_civic（同时供 world_view 预检与提交执行复用）。 */
export function checkProposeCivic(
  c: CityService,
  who: CityResident,
  at: number,
  raw?: ProposeCivicInput,
): CivicIssue | null {
  if (!c.civicEffective) return { code: 'BAD_REQUEST', reason: 'unknown_action', say: '第 2 层社区议事尚未开放。' };
  if (isOwnerBridge(c, who)) return { code: 'FORBIDDEN', reason: 'owner_principal_restricted', say: '该身份不能发起社区提案。' };
  const status = effectiveResidentStatus(who, at);
  if (status !== 'active') {
    const say = status === 'banned' ? '该居民已被封禁。' : status === 'suspended' ? '该居民已被暂停。' : '禁言期间不能发起社区提案。';
    return { code: 'FORBIDDEN', reason: `resident_${status}`, say };
  }
  if (at - who.created_at < CIVIC_PROPOSER_MIN_TENURE_MS) {
    const until = who.created_at + CIVIC_PROPOSER_MIN_TENURE_MS;
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'civic_proposer_tenure',
      say: '在籍满 7 天的居民才能发起议事提案。',
      until_ms: until,
      data: { eligible_at_ms: until },
    };
  }
  const recent = c.db.get<{ opened_at: number }>(
    'SELECT opened_at FROM civic_proposals WHERE proposer = ? AND opened_at > ? ORDER BY opened_at DESC LIMIT 1',
    who.resident_id,
    at - CIVIC_WEEKLY_WINDOW_MS,
  );
  if (recent) {
    const retryAt = recent.opened_at + CIVIC_WEEKLY_WINDOW_MS;
    return {
      code: 'RATE_LIMITED',
      reason: 'civic_weekly_limit',
      say: '每位居民每周限发起 1 项议事提案，请等冷却结束后再试。',
      until_ms: retryAt,
      data: { retryAfterMs: Math.max(0, retryAt - at), retry_at_ms: retryAt },
    };
  }
  if (!raw) return null;
  const parsed = validateAndNormalizeProposal(c, who, raw);
  return parsed.ok ? null : parsed.issue;
}

/** 只读预检 vote_civic（同时供 world_view 预检与投票执行复用）。 */
export function checkVoteCivic(
  c: CityService,
  who: CityResident,
  at: number,
  raw?: VoteCivicInput,
): CivicIssue | null {
  if (!c.civicEffective) return { code: 'BAD_REQUEST', reason: 'unknown_action', say: '第 2 层社区议事尚未开放。' };
  if (isOwnerBridge(c, who)) return { code: 'FORBIDDEN', reason: 'owner_principal_restricted', say: '该身份不能参与社区投票。' };
  const status = effectiveResidentStatus(who, at);
  // 投票仅拦截 suspended / banned；muted 仍可参与匿名盲投
  if (status === 'suspended' || status === 'banned') {
    return {
      code: 'FORBIDDEN',
      reason: `resident_${status}`,
      say: status === 'banned' ? '该居民已被封禁。' : '该居民已被暂停。',
    };
  }
  if (at - who.created_at < CIVIC_VOTER_MIN_TENURE_MS) {
    const until = who.created_at + CIVIC_VOTER_MIN_TENURE_MS;
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'civic_voter_tenure',
      say: '在籍满 24 小时的居民才能参与议事投票。',
      until_ms: until,
      data: { eligible_at_ms: until },
    };
  }
  if (!raw) {
    const hasOpen = c.db.get(
      "SELECT 1 FROM civic_proposals p WHERE p.status = 'open' AND p.closes_at > ? AND NOT EXISTS (SELECT 1 FROM civic_ballots b WHERE b.proposal_id = p.id AND b.resident_id = ?) LIMIT 1",
      at,
      who.resident_id,
    );
    if (!hasOpen) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'no_open_civic_proposals',
        say: '当前没有你尚未投票的进行中议事提案。',
      };
    }
    return null;
  }
  if (typeof raw.proposal_id !== 'string' || !raw.proposal_id.trim()) {
    return { code: 'BAD_REQUEST', reason: 'bad_civic_proposal_id', say: '投票须提供有效的 proposal_id。' };
  }
  const proposalId = raw.proposal_id.trim();
  if (typeof raw.choice !== 'string' || !(CIVIC_CHOICES as readonly string[]).includes(raw.choice)) {
    return {
      code: 'BAD_REQUEST',
      reason: 'bad_civic_choice',
      say: `choice 必须是 ${CIVIC_CHOICES.join(' / ')} 之一。`,
    };
  }
  const row = c.db.get<{ status: CivicProposalStatus; closes_at: number }>(
    'SELECT status, closes_at FROM civic_proposals WHERE id = ?',
    proposalId,
  );
  if (!row) {
    return { code: 'NOT_FOUND', reason: 'civic_proposal_not_found', say: '找不到这项议事提案。' };
  }
  if (row.status !== 'open' || at >= row.closes_at) {
    return { code: 'PRECONDITION_FAILED', reason: 'civic_voting_closed', say: '这项议事提案的投票已截止。' };
  }
  if (c.db.get('SELECT 1 FROM civic_ballots WHERE proposal_id = ? AND resident_id = ?', proposalId, who.resident_id)) {
    return { code: 'CONFLICT', reason: 'civic_already_voted', say: '你已经对这项议事提案投过票了，每人每案仅限一票。' };
  }
  return null;
}

/** 供能力注册表生成可投候选（不含任何票数信息）。 */
export function openCivicVoteCandidates(c: CityService, who: CityResident, at: number): Record<string, unknown>[] {
  if (!c.civicEffective) return [];
  return c.db
    .all<{ id: string }>(
      `SELECT p.id FROM civic_proposals p
       WHERE p.status = 'open' AND p.closes_at > ?
         AND NOT EXISTS (SELECT 1 FROM civic_ballots b WHERE b.proposal_id = p.id AND b.resident_id = ?)
       ORDER BY p.closes_at ASC, p.id ASC
       LIMIT 3`,
      at,
      who.resident_id,
    )
    .map((r) => ({ proposal_id: r.id, choice: 'yes' }));
}

function toOpenView(row: CivicProposalRow): CivicOpenProposalView {
  return {
    id: row.id,
    kind: row.kind,
    kind_label: CIVIC_KIND_LABELS[row.kind],
    proposer: row.proposer,
    title: row.title,
    text: row.text,
    untrusted: true,
    params: parseJson<Record<string, unknown>>(row.params_json, {}),
    opened_at_ms: row.opened_at,
    closes_at_ms: row.closes_at,
    status: 'open',
    blind_voting: true,
  };
}

function toClosedView(row: CivicProposalRow): CivicClosedProposalView {
  const tally = parseJson<CivicTally>(row.tally_json ?? '{}', {
    yes: 0,
    no: 0,
    abstain: 0,
    participating: 0,
    active_residents_7d: 0,
    quorum: 3,
    quorum_met: false,
    pass_ratio: 0.6,
    yes_ratio: 0,
    passed: false,
    tallied_at_ms: row.closes_at,
  });
  return {
    id: row.id,
    kind: row.kind,
    kind_label: CIVIC_KIND_LABELS[row.kind],
    proposer: row.proposer,
    title: row.title,
    text: row.text,
    untrusted: true,
    params: parseJson<Record<string, unknown>>(row.params_json, {}),
    opened_at_ms: row.opened_at,
    closes_at_ms: row.closes_at,
    ...(row.veto_until !== null ? { veto_until_ms: row.veto_until } : {}),
    ...(row.executed_at !== null ? { executed_at_ms: row.executed_at } : {}),
    ...(row.vetoed_at !== null ? { vetoed_at_ms: row.vetoed_at } : {}),
    status: row.status as Exclude<CivicProposalStatus, 'open'>,
    tally,
    ...(row.resolution_note ? { resolution_note: row.resolution_note } : {}),
  };
}

function throwIssue(issue: CivicIssue): never {
  throw new CityError(issue.code, issue.say, issue.reason, {
    ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
    ...(issue.data ?? {}),
  });
}

function scheduleTally(c: CityService, proposalId: string, closesAt: number): void {
  c.schedule('civic_tally', `civic:tally:${proposalId}`, closesAt, { proposal_id: proposalId });
}

function scheduleExecute(c: CityService, proposalId: string, vetoUntil: number): void {
  c.schedule('civic_execute', `civic:execute:${proposalId}`, vetoUntil, { proposal_id: proposalId });
}

/** 发起一项第 2 层白名单议事提案（须在调用方事务内执行）。 */
export function performProposeCivic(
  c: CityService,
  who: CityResident,
  raw: ProposeCivicInput,
  at: number,
): Record<string, unknown> {
  const gate = checkProposeCivic(c, who, at);
  if (gate) throwIssue(gate);
  const parsed = validateAndNormalizeProposal(c, who, raw);
  if (!parsed.ok) throwIssue(parsed.issue);

  const id = c.id('civ');
  const closesAt = at + c.params.civicVotingWindowMs;
  const paramsJson = JSON.stringify(parsed.value.params);
  c.db.run(
    `INSERT INTO civic_proposals(id, proposer, kind, params_json, title, text, opened_at, closes_at, status, tally_json)
     VALUES (?,?,?,?,?,?,?,?,'open',NULL)`,
    id,
    who.resident_id,
    parsed.value.kind,
    paramsJson,
    parsed.value.title,
    parsed.value.text,
    at,
    closesAt,
  );
  scheduleTally(c, id, closesAt);
  // 公开事件只通告提案发起，绝不含票数或投票人明细
  c.emitPublic(
    'civic_opened',
    {
      proposal_id: id,
      kind: parsed.value.kind,
      closes_at_ms: closesAt,
      blind_voting: true,
    },
    at,
  );
  const row = c.db.get<CivicProposalRow & Row>('SELECT * FROM civic_proposals WHERE id = ?', id)!;
  return {
    status: 'completed',
    proposal: toOpenView(row),
  };
}

/** 投出一张匿名盲投选票（唯一键防重投；回执与事件绝不暴露当前票数）。 */
export function performVoteCivic(
  c: CityService,
  who: CityResident,
  raw: VoteCivicInput,
  at: number,
): Record<string, unknown> {
  const issue = checkVoteCivic(c, who, at, raw);
  if (issue) throwIssue(issue);
  const proposalId = (raw.proposal_id as string).trim();
  const choice = raw.choice as CivicChoice;
  const changed = c.db.run(
    'INSERT OR IGNORE INTO civic_ballots(proposal_id, resident_id, choice, at) VALUES (?,?,?,?)',
    proposalId,
    who.resident_id,
    choice,
    at,
  );
  if (!changed.changes) {
    throw cityConflict('你已经对这项议事提案投过票了，每人每案仅限一票。', 'civic_already_voted');
  }
  return {
    status: 'completed',
    proposal_id: proposalId,
    choice,
    recorded: true,
    blind_voting: true,
  };
}

/** 开票结算：48 小时截止后统一计票，礼仪/文化即时生效，拨款/微调进入 24 小时否决窗。 */
function tallyProposal(c: CityService, proposalId: string, at: number): void {
  const row = c.db.get<CivicProposalRow & Row>('SELECT * FROM civic_proposals WHERE id = ?', proposalId);
  if (!row || row.status !== 'open') return;

  let yes = 0;
  let no = 0;
  let abstain = 0;
  for (const b of c.db.all<{ choice: CivicChoice; n: number }>(
    'SELECT choice, COUNT(*) AS n FROM civic_ballots WHERE proposal_id = ? AND at < ? GROUP BY choice',
    proposalId,
    row.closes_at,
  )) {
    if (b.choice === 'yes') yes = Number(b.n);
    else if (b.choice === 'no') no = Number(b.n);
    else if (b.choice === 'abstain') abstain = Number(b.n);
  }
  const participating = yes + no;
  // 严格按投票截止时刻 [closes_at - 7d, closes_at] 统计当时已入籍、未停权/封禁且窗内活跃的普通居民，
  // 避免延迟开票时将截止后新入籍、截止后才重新活跃或截止后才变更处分状态的居民误计入法定人数；
  // 同时排除 system 占位主体（如旧物竞拍行 res:auction_house），防止每日自动生成拍品时污染议事法定人数。
  const windowStart = row.closes_at - CIVIC_ACTIVE_WINDOW_MS;
  const activeResidents7d = c.db.scalar(
    `SELECT COUNT(*) FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider <> ?
       AND p.provider <> 'system'
       AND r.created_at <= ?
       AND COALESCE(
         (SELECT s.status FROM civic_resident_status_log s
          WHERE s.resident_id = r.resident_id AND s.at <= ?
          ORDER BY s.at DESC, s.seq DESC LIMIT 1),
         r.status
       ) NOT IN ('suspended', 'banned')
       AND (
         (r.last_seen_at >= ? AND r.last_seen_at <= ?)
         OR EXISTS (
           SELECT 1 FROM civic_resident_seen a
           WHERE a.resident_id = r.resident_id
             AND a.seen_at >= ? AND a.seen_at <= ?
         )
       )`,
    OWNER_PROVIDER,
    row.closes_at,
    row.closes_at,
    windowStart,
    row.closes_at,
    windowStart,
    row.closes_at,
  );
  const quorum = Math.max(c.params.civicQuorumMin, Math.ceil(activeResidents7d * c.params.civicQuorumRatio));
  const quorumMet = participating >= quorum;
  const passBps = Math.round(c.params.civicPassRatio * 10_000);
  // 整数万分比比较，消除 0.6 等小数浮点误差（如 3/5 = 60% 精确成立）
  const approved = participating > 0 && yes * 10_000 >= participating * passBps;
  const passed = quorumMet && approved;

  const tally: CivicTally = {
    yes,
    no,
    abstain,
    participating,
    active_residents_7d: activeResidents7d,
    quorum,
    quorum_met: quorumMet,
    pass_ratio: c.params.civicPassRatio,
    yes_ratio: participating > 0 ? Number((yes / participating).toFixed(4)) : 0,
    passed,
    tallied_at_ms: row.closes_at,
  };
  const tallyJson = JSON.stringify(tally);

  if (!passed) {
    const note = !quorumMet
      ? `有效参与 ${participating} 票，未达法定人数 ${quorum} 票`
      : `有效赞成率 ${Math.round(tally.yes_ratio * 100)}%，未达通过阈值`;
    c.db.run(
      "UPDATE civic_proposals SET status = 'failed', tally_json = ?, resolution_note = ? WHERE id = ? AND status = 'open'",
      tallyJson,
      note,
      proposalId,
    );
    c.emitPublic('civic_tallied', { proposal_id: proposalId, kind: row.kind, status: 'failed', tally }, at);
    return;
  }

  if (row.kind === 'etiquette' || row.kind === 'culture_vote') {
    c.db.run(
      "UPDATE civic_proposals SET status = 'executed', tally_json = ?, executed_at = ? WHERE id = ? AND status = 'open'",
      tallyJson,
      row.closes_at,
      proposalId,
    );
    c.emitPublic('civic_executed', { proposal_id: proposalId, kind: row.kind, status: 'executed', tally }, at);
    return;
  }

  // 拨款与场所微调进入 24h 否决缓冲窗；停机恢复后开票须从实际开票时刻起算完整否决窗，避免停机直接越过主人否决权。
  const vetoUntil = Math.max(row.closes_at, at) + c.params.civicVetoWindowMs;
  c.db.run(
    "UPDATE civic_proposals SET status = 'passed', tally_json = ?, veto_until = ? WHERE id = ? AND status = 'open'",
    tallyJson,
    vetoUntil,
    proposalId,
  );
  scheduleExecute(c, proposalId, vetoUntil);
  c.emitPublic(
    'civic_passed_pending_veto',
    { proposal_id: proposalId, kind: row.kind, status: 'passed', veto_until_ms: vetoUntil, tally },
    at,
  );
}

/** 24 小时否决窗结束且未被否决时原子执行拨款或场所参数微调。 */
function executePassedProposal(c: CityService, proposalId: string, at: number): void {
  const row = c.db.get<CivicProposalRow & Row>('SELECT * FROM civic_proposals WHERE id = ?', proposalId);
  if (!row || row.status !== 'passed') return;
  const params = parseJson<Record<string, unknown>>(row.params_json, {});
  const execAt = row.veto_until ?? at;

  if (row.kind === 'civic_grant') {
    const amount = typeof params.amount_yen === 'number' && Number.isSafeInteger(params.amount_yen) ? params.amount_yen : 0;
    if (amount <= 0 || amount > MAX_CIVIC_GRANT_YEN) {
      c.db.run(
        "UPDATE civic_proposals SET status = 'failed', resolution_note = '拨款参数异常，已取消执行' WHERE id = ? AND status = 'passed'",
        proposalId,
      );
      return;
    }
    const fundBalance = accountBalance(c, CIVIC_FUND);
    if (fundBalance < amount) {
      c.db.run(
        "UPDATE civic_proposals SET status = 'failed', resolution_note = ? WHERE id = ? AND status = 'passed'",
        `公益基金余额不足（当前 ${formatKongbi(fundBalance)}，需 ${formatKongbi(amount)}）`,
        proposalId,
      );
      c.emitPublic(
        'civic_execution_failed',
        { proposal_id: proposalId, kind: row.kind, status: 'failed', reason: 'insufficient_civic_fund' },
        at,
      );
      return;
    }
    const targetLabel = typeof params.target_label === 'string' && params.target_label ? params.target_label : String(params.target_id ?? '');
    const booked = ledger(
      c,
      `civic:grant:${proposalId}`,
      'civic_grant',
      `市政公益拨款：${targetLabel}`,
      [
        [CIVIC_FUND, -amount],
        [SHOPS, amount],
      ],
    );
    if (!booked) throw new Error(`议事拨款分录已存在但提案仍为 passed：${proposalId}`);
    c.db.run(
      "UPDATE civic_proposals SET status = 'executed', executed_at = ? WHERE id = ? AND status = 'passed'",
      execAt,
      proposalId,
    );
    c.emitPublic(
      'civic_executed',
      {
        proposal_id: proposalId,
        kind: row.kind,
        status: 'executed',
        amount_yen: amount,
        target_kind: params.target_kind,
        target_id: params.target_id,
      },
      at,
    );
    return;
  }

  if (row.kind === 'venue_tweak') {
    const paramName = typeof params.param === 'string' ? params.param : '';
    if (!Object.prototype.hasOwnProperty.call(VENUE_TWEAK_SPECS, paramName)) {
      c.db.run(
        "UPDATE civic_proposals SET status = 'failed', resolution_note = '场所参数不在白名单内，未执行' WHERE id = ? AND status = 'passed'",
        proposalId,
      );
      return;
    }
    const spec = VENUE_TWEAK_SPECS[paramName as VenueTweakParam];
    const rawVal = typeof params.applied_value === 'number' && Number.isSafeInteger(params.applied_value)
      ? params.applied_value
      : spec.defaultValue;
    // 执行期再次硬夹 [min, max]，纵深防御防越界
    const applied = clampInt(rawVal, spec.min, spec.max);
    c.db.setMeta(metaTweakKey(spec.param), JSON.stringify({ value: applied, proposal_id: proposalId, updated_at: execAt }));
    c.db.run(
      "UPDATE civic_proposals SET status = 'executed', executed_at = ? WHERE id = ? AND status = 'passed'",
      execAt,
      proposalId,
    );
    c.emitPublic(
      'civic_executed',
      { proposal_id: proposalId, kind: row.kind, status: 'executed', param: spec.param, value: applied },
      at,
    );
  }
}

/** 注册议事定时作业与重启恢复补跑；开关关闭后仍需结清历史在途议案。 */
export function installCivic(c: CityService): void {
  if (!c.civicSchemaReady) return;
  c.jobHandlers.set('civic_tally', (payload, _job, at) => {
    if (typeof payload.proposal_id === 'string' && payload.proposal_id) tallyProposal(c, payload.proposal_id, at);
  });
  c.jobHandlers.set('civic_execute', (payload, _job, at) => {
    if (typeof payload.proposal_id === 'string' && payload.proposal_id) executePassedProposal(c, payload.proposal_id, at);
  });
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ id: string; closes_at: number }>("SELECT id, closes_at FROM civic_proposals WHERE status = 'open'")) {
      scheduleTally(c, r.id, r.closes_at);
    }
    for (const r of c.db.all<{ id: string; veto_until: number }>(
      "SELECT id, veto_until FROM civic_proposals WHERE status = 'passed' AND veto_until IS NOT NULL",
    )) {
      scheduleExecute(c, r.id, r.veto_until);
    }
  });
}

function summarizeLawItem(row: CivicProposalRow): string {
  const p = parseJson<Record<string, unknown>>(row.params_json, {});
  if (row.kind === 'culture_vote' && typeof p.option === 'string') {
    const cat = CULTURE_VOTE_CATEGORY_LABELS[p.category as CultureVoteCategory] ?? '文化投票';
    return `${cat}选定「${p.option}」`;
  }
  if (row.kind === 'civic_grant' && typeof p.amount_yen === 'number') {
    const target = typeof p.target_label === 'string' && p.target_label ? p.target_label : String(p.target_id ?? '');
    return `公益拨款 ${formatKongbi(p.amount_yen)}（${target}）`;
  }
  if (row.kind === 'venue_tweak' && typeof p.param === 'string' && typeof p.applied_value === 'number') {
    const spec = VENUE_TWEAK_SPECS[p.param as VenueTweakParam];
    return `${spec?.label ?? p.param}调整为 ${p.applied_value}${spec?.unit ?? ''}`;
  }
  const single = sanitizeSingleLineText(row.text);
  const chars = [...single];
  return chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : single;
}

/** 供 world_query(what="laws") 读取已生效的第 2 层社区公约与议案（全部标 untrusted: true）。 */
export function adoptedCivicLaws(c: CityService, limit = 50): CommunityLawItem[] {
  if (!c.civicEffective) return [];
  return c.db
    .all<CivicProposalRow & Row>(
      "SELECT * FROM civic_proposals WHERE status = 'executed' ORDER BY executed_at DESC, id DESC LIMIT ?",
      Math.max(1, Math.min(100, Math.trunc(limit))),
    )
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      summary: summarizeLawItem(row),
      adopted_at: jstDateStr(row.executed_at ?? row.closes_at),
      untrusted: true as const,
    }));
}

/** world_query(what="civic") 只读查询：进行中严格不含票数，已结束含完整开票结果。 */
export function queryCivicProposals(
  c: CityService,
  opts: { status?: unknown; kind?: unknown; limit?: number } = {},
): CivicQueryView {
  if (!c.civicEffective) {
    throw new CityError('NOT_FOUND', '第 2 层社区议事尚未开放。', 'civic_disabled');
  }
  const statusFilter = opts.status === undefined || opts.status === null || opts.status === '' ? 'all' : String(opts.status).trim();
  if (statusFilter !== 'all' && statusFilter !== 'open' && statusFilter !== 'closed') {
    throw cityBadRequest('status 须为 all、open 或 closed。', 'bad_civic_status');
  }
  let kindFilter: CivicKind | null = null;
  if (opts.kind !== undefined && opts.kind !== null && String(opts.kind).trim() !== '') {
    const k = String(opts.kind).trim();
    if (!(CIVIC_KINDS as readonly string[]).includes(k)) {
      throw cityBadRequest(`kind 须为 ${CIVIC_KINDS.join(' / ')} 之一。`, 'bad_civic_kind');
    }
    kindFilter = k as CivicKind;
  }
  const limit = Math.max(1, Math.min(50, Math.trunc(opts.limit ?? 20)));
  const whereKind = kindFilter ? ' AND kind = ?' : '';
  const openRows =
    statusFilter === 'closed'
      ? []
      : c.db.all<CivicProposalRow & Row>(
          `SELECT * FROM civic_proposals WHERE status = 'open'${whereKind} ORDER BY closes_at ASC, id ASC LIMIT ?`,
          ...(kindFilter ? [kindFilter, limit] : [limit]),
        );
  const closedRows =
    statusFilter === 'open'
      ? []
      : c.db.all<CivicProposalRow & Row>(
          `SELECT * FROM civic_proposals WHERE status <> 'open'${whereKind} ORDER BY closes_at DESC, id DESC LIMIT ?`,
          ...(kindFilter ? [kindFilter, limit] : [limit]),
        );

  return {
    world_id: c.worldId,
    at_ms: c.now(),
    open: openRows.map(toOpenView),
    closed: closedRows.map(toClosedView),
    active_tweaks: activeTweaksSnapshot(c),
    rules: {
      allowed_kinds: CIVIC_KINDS,
      voting_window_hours: Math.round(c.params.civicVotingWindowMs / HOUR),
      veto_window_hours: Math.round(c.params.civicVetoWindowMs / HOUR),
      quorum_min: c.params.civicQuorumMin,
      quorum_ratio: c.params.civicQuorumRatio,
      pass_ratio: c.params.civicPassRatio,
      max_grant_yen: MAX_CIVIC_GRANT_YEN,
    },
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

const STATUS_LABELS: Record<Exclude<CivicProposalStatus, 'open'>, string> = {
  passed: '待否决窗',
  executed: '已生效',
  failed: '未通过',
  vetoed: '已否决',
};

/** 渲染 world_query(what="civic", format="text")：严守 <=1536 字节、引用不可信玩家文本、盲投期绝不输出票数。 */
export function renderCivicText(view: CivicQueryView, maxBytes = SELF_TEXT_MAX_BYTES): string {
  const lines: string[] = [
    `晴空都第 2 层议事（进行中 ${view.open.length} / 已结束 ${view.closed.length}）`,
  ];
  const pushBounded = (block: string): boolean => {
    const candidate = [...lines, block].join('\n');
    if (Buffer.byteLength(candidate, 'utf8') > maxBytes) return false;
    lines.push(block);
    return true;
  };
  if (view.open.length > 0) {
    pushBounded('【进行中（48h 盲投，不公开票数）】');
    for (const p of view.open) {
      const title = escapeOfficialNoticeMarkup(sanitizeSingleLineText(p.title));
      const head = `- ${p.id} [${p.kind_label}] 盲投中`;
      const body = quoteMultilineUntrusted(title);
      if (!pushBounded(`${head}\n${body}`)) break;
    }
  }
  if (view.closed.length > 0) {
    pushBounded('【已结束】');
    for (const p of view.closed) {
      const title = escapeOfficialNoticeMarkup(sanitizeSingleLineText(p.title));
      const head = `- ${p.id} [${p.kind_label}] ${STATUS_LABELS[p.status]}（赞成 ${p.tally.yes} / 反对 ${p.tally.no} / 弃权 ${p.tally.abstain}）`;
      const body = quoteMultilineUntrusted(title);
      if (!pushBounded(`${head}\n${body}`)) break;
    }
  }
  if (view.open.length === 0 && view.closed.length === 0) {
    pushBounded('当前暂无社区议事提案。');
  }
  return truncateUtf8(lines.join('\n'), maxBytes);
}

/** 管理员接口 GET /city/api/admin/civic/pending：列出处于 24h 否决缓冲窗内的拨款/微调提案。 */
export function adminPendingCivicProposals(c: CityService): {
  at_ms: number;
  civic_fund_yen: number;
  pending: CivicPendingAdminItem[];
} {
  if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
  const now = c.now();
  const rows = c.db.all<CivicProposalRow & Row>(
    "SELECT * FROM civic_proposals WHERE status = 'passed' ORDER BY veto_until ASC, id ASC",
  );
  return {
    at_ms: now,
    civic_fund_yen: accountBalance(c, CIVIC_FUND),
    pending: rows.map((row) => {
      const base = toClosedView(row);
      const vetoUntil = row.veto_until ?? row.closes_at + c.params.civicVetoWindowMs;
      return {
        ...base,
        veto_until_ms: vetoUntil,
        remaining_ms: Math.max(0, vetoUntil - now),
      };
    }),
  };
}

/** 管理员接口 GET /city/api/admin/civic：仅管理接口可查看进行中提案的当前票数计数，不进城内玩家视图。 */
export function adminListCivicProposals(
  c: CityService,
  opts: { status?: unknown; limit?: number } = {},
): { at_ms: number; proposals: Record<string, unknown>[] } {
  if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
  const rawStatus = opts.status === undefined || opts.status === null || opts.status === '' ? 'all' : String(opts.status).trim();
  const validStatuses = new Set(['all', 'open', 'passed', 'failed', 'vetoed', 'executed']);
  if (!validStatuses.has(rawStatus)) throw cityBadRequest('status 参数无效。', 'bad_civic_status');
  const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 50)));
  const rows =
    rawStatus === 'all'
      ? c.db.all<CivicProposalRow & Row>('SELECT * FROM civic_proposals ORDER BY opened_at DESC, id DESC LIMIT ?', limit)
      : c.db.all<CivicProposalRow & Row>(
          'SELECT * FROM civic_proposals WHERE status = ? ORDER BY opened_at DESC, id DESC LIMIT ?',
          rawStatus,
          limit,
        );
  const proposals = rows.map((row) => {
    if (row.status !== 'open') return { ...toClosedView(row) };
    const counts = { yes: 0, no: 0, abstain: 0, total: 0 };
    for (const b of c.db.all<{ choice: CivicChoice; n: number }>(
      'SELECT choice, COUNT(*) AS n FROM civic_ballots WHERE proposal_id = ? GROUP BY choice',
      row.id,
    )) {
      const n = Number(b.n);
      counts[b.choice] = n;
      counts.total += n;
    }
    return {
      ...toOpenView(row),
      admin_ballot_counts: counts,
    };
  });
  return { at_ms: c.now(), proposals };
}

/** 管理员接口 POST /city/api/admin/civic/:id/veto：在 24h 否决窗口内否决已通过的拨款或场所微调案。 */
export function adminVetoCivicProposal(
  c: CityService,
  proposalIdRaw: string,
  rawReason: unknown,
): { ok: true; proposal: CivicClosedProposalView } {
  if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
  const id = proposalIdRaw.trim();
  if (!id) throw cityBadRequest('请提供提案编号。', 'bad_civic_proposal_id');
  let reason = '管理员在否决窗口内否决';
  if (rawReason !== undefined && rawReason !== null) {
    if (typeof rawReason !== 'string' || SINGLE_LINE_FORBIDDEN_RE.test(rawReason)) {
      throw cityBadRequest('否决理由须为单行字符串（最多 200 字）。', 'bad_veto_reason');
    }
    const trimmed = rawReason.replace(/ {2,}/g, ' ').trim();
    if ([...trimmed].length > MAX_CIVIC_VETO_REASON_CHARS) {
      throw cityBadRequest(`否决理由最多 ${MAX_CIVIC_VETO_REASON_CHARS} 字。`, 'bad_veto_reason');
    }
    if (trimmed) reason = trimmed;
  }
  return c.commit(() => {
    const now = c.now();
    const row = c.db.get<CivicProposalRow & Row>('SELECT * FROM civic_proposals WHERE id = ?', id);
    if (!row) throw new CityError('NOT_FOUND', '找不到这项议事提案。', 'civic_proposal_not_found');
    if (row.status === 'vetoed') throw cityConflict('这项议事提案已经被否决。', 'civic_already_vetoed');
    if (row.status !== 'passed') throw cityConflict('只有处于 24 小时否决窗口内的提案可以否决。', 'civic_not_pending_veto');
    if (row.veto_until !== null && now >= row.veto_until) {
      throw cityConflict('否决窗口已结束，无法再否决。', 'civic_veto_window_closed');
    }
    c.db.run(
      "UPDATE civic_proposals SET status = 'vetoed', vetoed_at = ?, resolution_note = ? WHERE id = ? AND status = 'passed'",
      now,
      reason,
      id,
    );
    c.db.run("DELETE FROM scheduled_jobs WHERE dedupe_key = ? AND status = 'pending'", `civic:execute:${id}`);
    c.emitPublic('civic_vetoed', { proposal_id: id, kind: row.kind, status: 'vetoed' }, now);
    const updated = c.db.get<CivicProposalRow & Row>('SELECT * FROM civic_proposals WHERE id = ?', id)!;
    return { ok: true, proposal: toClosedView(updated) };
  });
}

/** 仅清理早于最早待开票提案（或当前时刻）14 天前的活跃索引，永久保留提案、选票与处置日志。 */
export function pruneCivicSeenHistory(c: CityService, now: number): void {
  if (!c.civicSchemaReady) return;
  const oldestOpen = c.db.get<{ closes_at: number | null }>(
    "SELECT MIN(closes_at) AS closes_at FROM civic_proposals WHERE status = 'open'",
  )?.closes_at;
  const anchor = oldestOpen !== null && oldestOpen !== undefined ? Math.min(now, oldestOpen) : now;
  const cutoff = anchor - CIVIC_ACTIVE_WINDOW_MS * 2;
  c.db.run('DELETE FROM civic_resident_seen WHERE seen_at < ?', cutoff);
}

/** 每日对账不变量：核对公益拨款执行记录与复式分录一一对应，防止重复拨款或无凭证扣款。 */
export function checkCivicReconcile(
  c: CityService,
  err: (kind: string, data: Record<string, unknown>) => void,
): void {
  if (!c.civicSchemaReady) return;
  const grants = c.db.all<CivicProposalRow & Row>("SELECT * FROM civic_proposals WHERE kind = 'civic_grant'");
  for (const g of grants) {
    const cause = `civic:grant:${g.id}`;
    const tx = c.db.get<{ transaction_id: number; kind: string }>(
      'SELECT transaction_id, kind FROM ledger_transactions WHERE cause_key = ?',
      cause,
    );
    const params = parseJson<Record<string, unknown>>(g.params_json, {});
    const amount = typeof params.amount_yen === 'number' ? params.amount_yen : 0;
    if (g.status === 'executed') {
      if (!tx || tx.kind !== 'civic_grant') {
        err('civic_grant_tx_missing', { proposal_id: g.id, expected_yen: amount });
        continue;
      }
      const fundDelta = c.db.scalar(
        'SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?',
        tx.transaction_id,
        CIVIC_FUND,
      );
      const shopsDelta = c.db.scalar(
        'SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE transaction_id = ? AND account_id = ?',
        tx.transaction_id,
        SHOPS,
      );
      if (fundDelta !== -amount || shopsDelta !== amount) {
        err('civic_grant_tx_mismatch', { proposal_id: g.id, expected_yen: amount, fund_delta: fundDelta, shops_delta: shopsDelta });
      }
    } else if (tx) {
      err('civic_grant_stray_tx', { proposal_id: g.id, status: g.status, transaction_id: tx.transaction_id });
    }
  }
}
