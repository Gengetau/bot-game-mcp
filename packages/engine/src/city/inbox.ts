/**
 * 晴空都 V2.4b：收件箱（inbox_items）、寄信（letters）、熟人（acquaintances）、
 * 社交偏好与屏蔽（social_settings / social_blocks）以及离线摘要（while_away）。
 *
 * 设计红线：
 *  - 全部跨玩家文本（来信正文、寄信人名、聊天气泡摘录、便签正文）写入前强校验禁词并清洗，投影显式标 untrusted: true；
 *  - 熟人标签严格仅计算基于真实业务事实的 4 个正向标签（永不产出负向标签，绝不泄露匿名待用饮品赠予者）；
 *  - 室友通信受独立子开关 city.inbox.houseLetters 控制：来信写入 house_inbox（绝不写 bridge_outbox、绝不带 sender_id），
 *    室友寄信仅接受已收来信编号（ltr_…）或熟人句柄（acq_…），防止显示名改名仿冒；
 *  - 寄信失败零扣文具；整点投递 job（letter_deliver）进 MUST_COMPLETE_JOBS，投递遵守唤醒令牌桶；
 *  - buildWhileAway / queryAcquaintances / inboxSummaryFor / ownerInboxViewFor 严格只读不写库。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { findActivityDef } from './activity-catalog.js';
import { calendarActivityVisible, calendarPlaceFilter } from './calendar.js';
import { place, placeHasCapability, publicPlace } from './catalog.js';
import { yesterdayChronicle } from './chronicle.js';
import { formatSignedKongbi } from './currency.js';
import { CityError, cityConflict, type CityErrorCode } from './errors.js';
import { findJobDef } from './job-catalog.js';
import { findRecipeDef } from './recipe-catalog.js';
import { heldItems, takeItems, type ItemRow } from './ledger.js';
import { assertResidentAction } from './moderation.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { appendHouseInbox } from './takeout.js';
import { escapeOfficialNoticeMarkup, hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { nextDayStartMs, runningTrip } from './trips.js';
import { openVisitOf, type VisitRow } from './visits.js';

// ───────────────────────── 常量与类型 ─────────────────────────

export const INBOX_ITEM_KINDS = [
  'letter',
  'door_note',
  'door_knock',
  'activity_result',
  'system_notice',
  'consignment_sold',
  'appointment',
  'auction_won',
] as const;

export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

export const MAIL_POLICIES = ['all', 'talked', 'none'] as const;
export type MailPolicy = (typeof MAIL_POLICIES)[number];

export const STATIONERY_TYPES = ['postcard', 'letter_paper'] as const;
export type StationeryType = (typeof STATIONERY_TYPES)[number];

/** 严格仅限正向标签，按真实城内交互事实计算。 */
export const POSITIVE_ACQUAINTANCE_TAGS = {
  same_table: '同桌牌局',
  drift_book: '漂流书传阅者',
  salon_host: '沙龙发起人',
  helpful: '热心帮手',
} as const;

export type PositiveTagKey = keyof typeof POSITIVE_ACQUAINTANCE_TAGS;

export interface PositiveTagView {
  key: PositiveTagKey;
  label: string;
}

export interface InboxIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string | Record<string, unknown>;
  data?: Record<string, unknown>;
}

export interface InboxLatestSummary {
  id: string;
  kind: InboxItemKind;
  from?: string;
  summary: string;
  unread: boolean;
  at_ms: number;
  untrusted?: true;
  letter_id?: string;
}

export interface InboxSelfView {
  unread: number;
  latest: InboxLatestSummary[];
}

export interface WhileAwayActivitySummary {
  activity_id: string;
  def_id: string;
  name: string;
  place_id: string;
  place_name: string;
  finished_at_ms: number;
  summary?: string;
  earned_yen?: number;
}

export interface WhileAwayMissedChatExcerpt {
  from: string;
  place_id: string;
  place_name: string;
  text: string;
  at_ms: number;
  untrusted: true;
}

export interface WhileAwayMissedChat {
  count: number;
  excerpts?: WhileAwayMissedChatExcerpt[];
}

export interface WhileAwaySummary {
  since_ms: number;
  inbox_new: number;
  inbox_latest: InboxLatestSummary[];
  activities?: WhileAwayActivitySummary[];
  missed_chat?: WhileAwayMissedChat;
  city_update?: string;
}

export interface OwnerInboxItemView {
  id: string;
  kind: InboxItemKind;
  from_name: string | null;
  place_id: string | null;
  place_name: string | null;
  summary: string;
  body: string | null;
  body_expired: boolean;
  untrusted: boolean;
  ref_kind: string | null;
  ref_id: string | null;
  letter_id: string | null;
  read_at_ms: number | null;
  created_at_ms: number;
}

export interface OwnerInboxView {
  unread: number;
  total: number;
  items: OwnerInboxItemView[];
}

export interface WriteLetterInput {
  to?: string;
  reply_to?: string;
  body?: string;
  stationery?: StationeryType | string;
}

export interface WriteLetterResult {
  status: 'completed';
  letter_id: string;
  to: { name: string };
  stationery: StationeryType;
  deliver_at_ms: number;
  remaining_today: number;
}

export interface SetSocialInput {
  mail_policy?: MailPolicy | string;
  block?: string;
  unblock?: string;
}

export interface SetSocialResult {
  status: 'completed';
  mail_policy: MailPolicy;
  blocked_count: number;
  blocked_ids: string[];
  blocked?: { id: string; name: string };
  unblocked?: { id: string; name: string };
}

export interface QueryInboxOpts {
  item_id?: string;
  letter_id?: string;
  limit?: number;
  before?: string;
  unread_only?: boolean;
  mark_read?: boolean;
  ids?: string[];
}

export interface QueryAcquaintancesOpts {
  limit?: number;
  offset?: number;
}

export interface AddInboxItemInput {
  residentId: string;
  kind: InboxItemKind;
  fromResidentId?: string | null;
  fromName?: string | null;
  placeId?: string | null;
  summary: string;
  refKind?: string | null;
  refId?: string | null;
  bodyText?: string | null;
  untrusted?: boolean;
  createdAt?: number;
  /** 仅用于整点排空已入队信件：关闭开关排空期间只要 schema 就绪（inboxSchemaReady）即允许落盘，防止已扣文具信件静默丢失。 */
  allowDrain?: boolean;
}

export interface InboxListItemView {
  id: string;
  kind: InboxItemKind;
  from_resident_id?: string;
  from_name?: string;
  place_id?: string;
  place_name?: string;
  summary: string;
  unread: boolean;
  read_at_ms: number | null;
  at_ms: number;
  created_at_ms: number;
  untrusted?: true;
  ref_kind?: string;
  ref_id?: string;
  letter_id?: string;
}

export interface InboxItemDetailView extends InboxListItemView {
  body: string | null;
  body_expired: boolean;
  stationery?: StationeryType;
  reply_to?: string | null;
  sent_at_ms?: number;
  delivered_at_ms?: number | null;
  sender_handle?: string;
}

export interface QueryInboxListResult {
  items: InboxListItemView[];
  unread: number;
  total: number;
  next_before: string | null;
}

export interface QueryInboxDetailResult {
  item: InboxItemDetailView;
  unread: number;
}

export type QueryInboxResult = QueryInboxListResult | QueryInboxDetailResult;

export interface AcquaintanceView {
  id?: string;
  name: string;
  untrusted: true;
  handle: string;
  first_talked_at_ms: number;
  first_place_id: string;
  first_place_name: string;
  talk_count: number;
  last_met_at_ms: number;
  last_place_id: string;
  last_place_name: string;
  tags: PositiveTagView[];
}

export interface QueryAcquaintancesResult {
  acquaintances: AcquaintanceView[];
  total: number;
  mail_policy: MailPolicy;
  blocked_count: number;
}

interface InboxItemRow {
  item_id: string;
  resident_id: string;
  kind: InboxItemKind;
  from_resident_id: string | null;
  from_name: string | null;
  place_id: string | null;
  summary: string;
  ref_kind: string | null;
  ref_id: string | null;
  body_text: string | null;
  untrusted: number;
  hidden: number;
  read_at: number | null;
  created_at: number;
}

interface LetterRow {
  letter_id: string;
  sender_id: string;
  recipient_id: string;
  place_id: string;
  stationery_type: StationeryType;
  body: string;
  status: 'queued' | 'delivered' | 'hidden';
  reply_to: string | null;
  business_date: string;
  created_at: number;
  deliver_at: number;
  delivered_at: number | null;
  body_cleared_at: number | null;
  hidden_at: number | null;
}

interface SocialSettingsRow {
  resident_id: string;
  mail_policy: MailPolicy;
  absent_since: number | null;
  last_away_from: number | null;
  last_return_at: number | null;
  updated_at: number;
}

interface AcquaintanceRow {
  resident_a: string;
  resident_b: string;
  first_talked_at: number;
  first_place_id: string;
  talk_count: number;
  last_met_at: number;
  last_place_id: string;
  last_talked_at: number;
  tags_json: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const LEGACY_BLOCKED_PREFIX = 'housing:blocked:';
const MULTILINE_CTRL_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const ACQ_HANDLE_RE = /^acq_[0-9a-f]{16}$/;

const skeleton = (name: string): string => name.normalize('NFKC').toLowerCase();

function throwInboxIssue(issue: InboxIssue): never {
  const data: Record<string, unknown> = { ...(issue.data ?? {}) };
  if (issue.until_ms !== undefined && data.until_ms === undefined) data.until_ms = issue.until_ms;
  if (typeof issue.fix === 'string') data.fix = issue.fix;
  else if (issue.fix && typeof issue.fix === 'object' && data.example === undefined) data.example = issue.fix;
  throw new CityError(issue.code, issue.say, issue.reason, Object.keys(data).length > 0 ? data : undefined);
}

function publicPlaceNameOf(placeId: string | null | undefined): string | null {
  if (!placeId) return null;
  const pub = publicPlace(placeId, {
    includeHousing: true,
    includeHouseDoor: true,
    includeSkyportPier: true,
    includeHiyorizakaBatch2: true,
    includePotteryQuarter: true,
    includeRyokobouGallery: true,
    includeEastFlowerJazz: true,
    includeWave3StageA: true,
  });
  if (pub) return pub.name;
  const p = place(placeId);
  if (p && !p.hidden) return p.name;
  return p?.hidden ? '某处' : placeId;
}

/** 共享叫醒令牌桶：消耗 1 枚 wake 令牌，超限时返回 false（交由调用方递增 missed_wakes）。 */
export function takeWakeToken(
  c: CityService,
  subject: string,
  bucket: string,
  burst: number,
  perHour: number,
  at: number,
): boolean {
  const row = c.db.get<{ tokens: number; updated_at: number }>(
    'SELECT tokens, updated_at FROM rate_buckets WHERE subject = ? AND bucket = ?',
    subject,
    bucket,
  );
  const tokens = Math.min(burst, (row?.tokens ?? burst) + ((at - (row?.updated_at ?? at)) / HOUR_MS) * perHour);
  const ok = tokens >= 1;
  c.db.run(
    'INSERT INTO rate_buckets(subject, bucket, tokens, updated_at) VALUES (?,?,?,?) ON CONFLICT(subject, bucket) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at',
    subject,
    bucket,
    ok ? tokens - 1 : tokens,
    at,
  );
  return ok;
}

function isOwnerBridge(c: CityService, resident: CityResident): boolean {
  return Boolean(
    c.db.get('SELECT 1 AS x FROM principals WHERE principal_id = ? AND provider = ?', resident.principal_id, OWNER_PROVIDER),
  );
}

// ───────────────────────── 清洗与句柄工具 ─────────────────────────

/** 规范化信件正文：统一换行、剥离控制符/零宽/Bidi、过 sanitizeUserText 并折叠多余空行。 */
export function normalizeLetterBody(raw: string): string {
  const unified = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(MULTILINE_CTRL_BIDI_RE, '');
  return sanitizeUserText(unified)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 校验信件正文：非空、不超过字数上限、无提示词注入与仿冒市政公告格式。 */
export function validateLetterBody(
  c: CityService,
  raw: string,
): { ok: true; body: string } | { ok: false; reason: string; say: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'letter_empty', say: '信件正文不能为空。' };
  }
  const body = normalizeLetterBody(raw);
  if (!body) {
    return { ok: false, reason: 'letter_empty', say: '信件正文不能为空。' };
  }
  const len = [...body].length;
  if (len > c.params.letterMaxChars) {
    return {
      ok: false,
      reason: 'letter_too_long',
      say: `信件正文最多 ${c.params.letterMaxChars} 个字（当前 ${len} 字）。`,
    };
  }
  if (hasForbiddenPlayerText(raw) || hasForbiddenPlayerText(body)) {
    return {
      ok: false,
      reason: 'forbidden_text',
      say: '信件正文包含不允许的符号、指令定界符或伪造市政公告格式。',
    };
  }
  return { ok: true, body };
}

/** 生成单行安全摘录（清洗换行/控制符、转义官方公告框线、按 Unicode 码点截断）。 */
export function excerptOf(text: string, maxChars = 48): string {
  const clean = escapeOfficialNoticeMarkup(sanitizeSingleLineText(text));
  const chars = [...clean];
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

/** 为 (viewerId, otherId) 派生确定性不透明熟人句柄（acq_ + 16 位十六进制 HMAC），绝不暴露 resident_id。 */
export function acquaintanceHandleFor(c: CityService, viewerId: string, otherId: string): string {
  return `acq_${c.hmacHex(`acq-handle:v1\0${viewerId}\0${otherId}`).slice(0, 16)}`;
}

/** 将不透明熟人句柄解析回该视角下已建立熟人关系的 resident_id；未命中返回 null。 */
export function resolveAcquaintanceHandle(c: CityService, viewerId: string, handle: string): string | null {
  if (!c.inboxSchemaReady || typeof handle !== 'string') return null;
  const trimmed = handle.trim();
  if (!ACQ_HANDLE_RE.test(trimmed)) return null;
  const rows = c.db.all<{ other_id: string }>(
    `SELECT CASE WHEN resident_a = ? THEN resident_b ELSE resident_a END AS other_id
     FROM acquaintances
     WHERE resident_a = ? OR resident_b = ?`,
    viewerId,
    viewerId,
    viewerId,
  );
  for (const row of rows) {
    const otherId = String(row.other_id);
    if (acquaintanceHandleFor(c, viewerId, otherId) === trimmed) {
      return otherId;
    }
  }
  return null;
}

// ───────────────────────── 社交偏好、屏蔽与离线跟踪 ─────────────────────────

/** 读取居民收信策略：小屋室友恒返回 'talked'，外来/真人居民默认为 'talked'。 */
export function getMailPolicy(c: CityService, residentId: string): MailPolicy {
  const r = c.resident(residentId);
  if (r?.origin === 'house') return 'talked';
  if (!c.inboxSchemaReady) return 'talked';
  const row = c.db.get<{ mail_policy: string }>(
    'SELECT mail_policy FROM social_settings WHERE resident_id = ?',
    residentId,
  );
  if (row && (MAIL_POLICIES as readonly string[]).includes(row.mail_policy)) {
    return row.mail_policy as MailPolicy;
  }
  return 'talked';
}

/** 判断 ownerId 是否在 social_blocks 中屏蔽了 otherId。 */
export function isSocialBlocked(c: CityService, ownerId: string, otherId: string): boolean {
  if (!c.inboxSchemaReady || !ownerId || !otherId) return false;
  return Boolean(
    c.db.get('SELECT 1 AS x FROM social_blocks WHERE blocker_id = ? AND blocked_id = ?', ownerId, otherId),
  );
}

/** 列出某位居民当前在 social_blocks 中的屏蔽对象 resident_id 列表。 */
export function listSocialBlockedIds(c: CityService, residentId: string): string[] {
  if (!c.inboxSchemaReady) return [];
  return c.db
    .all<{ blocked_id: string }>(
      'SELECT blocked_id FROM social_blocks WHERE blocker_id = ? ORDER BY created_at ASC, blocked_id ASC',
      residentId,
    )
    .map((r) => String(r.blocked_id));
}

/** 记录居民离城（设置 absent_since，保留既有 mail_policy 与上次归来时间）。 */
export function recordResidentDepart(c: CityService, residentId: string, at: number = c.now()): void {
  if (!c.inboxEffective) return;
  const ts = Math.round(at);
  c.db.run(
    `INSERT INTO social_settings(resident_id, mail_policy, absent_since, last_away_from, last_return_at, updated_at)
     VALUES (?, 'talked', ?, NULL, NULL, ?)
     ON CONFLICT(resident_id) DO UPDATE SET
       absent_since = excluded.absent_since,
       updated_at = excluded.updated_at`,
    residentId,
    ts,
    ts,
  );
}

/** 收口已回归居民的离线摘要窗口（清空 last_away_from，避免长会话 world_view 持续携带旧 while_away）。 */
export function ackWhileAway(c: CityService, residentId: string, at: number = c.now()): void {
  if (!c.inboxEffective) return;
  const r = c.resident(residentId);
  if (
    r &&
    (r.status === 'suspended' ||
      r.status === 'banned' ||
      r.lifecycle_status === 'pending_deletion' ||
      r.lifecycle_status === 'deleted' ||
      (r.owner_paused_at !== null && r.owner_paused_at !== undefined))
  ) {
    return;
  }
  const row = c.db.get<{ last_away_from: number | null }>(
    'SELECT last_away_from FROM social_settings WHERE resident_id = ?',
    residentId,
  );
  if (!row || row.last_away_from === null || row.last_away_from === undefined) return;
  const run = () => {
    c.db.run(
      'UPDATE social_settings SET last_away_from = NULL, updated_at = ? WHERE resident_id = ? AND last_away_from IS NOT NULL',
      Math.round(at),
      residentId,
    );
  };
  if (c.db.inTx) run();
  else c.commit(run);
}

/** 记录居民进城/回归：仅当存在此前离城或上一次在线时刻时写入 last_away_from / last_return_at 并清空 absent_since。 */
export function recordResidentEnter(
  c: CityService,
  residentId: string,
  prevLastSeenAt: number | null,
  at: number = c.now(),
): void {
  if (!c.inboxEffective) return;
  const existing = c.db.get<SocialSettingsRow & Row>(
    'SELECT resident_id, mail_policy, absent_since, last_away_from, last_return_at, updated_at FROM social_settings WHERE resident_id = ?',
    residentId,
  );
  const existingAbsent = existing?.absent_since !== null && existing?.absent_since !== undefined ? Number(existing.absent_since) : null;
  if (prevLastSeenAt === null && existingAbsent === null) return;
  const awayFrom = existingAbsent ?? prevLastSeenAt!;
  const ts = Math.round(at);
  c.db.run(
    `INSERT INTO social_settings(resident_id, mail_policy, absent_since, last_away_from, last_return_at, updated_at)
     VALUES (?, 'talked', NULL, ?, ?, ?)
     ON CONFLICT(resident_id) DO UPDATE SET
       absent_since = NULL,
       last_away_from = excluded.last_away_from,
       last_return_at = excluded.last_return_at,
       updated_at = excluded.updated_at`,
    residentId,
    Math.round(awayFrom),
    ts,
    ts,
  );
}

/** 解析外来/真人居民的目标参数：支持 acq_… 句柄、resident_id 或唯一显示名（排除主人桥接主体）。 */
export function resolveExternalTargetResident(
  c: CityService,
  viewerId: string,
  raw: string,
): { ok: true; resident: CityResident } | { ok: false; issue: InboxIssue } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'invalid_social_target', say: '目标居民标识不能为空。' },
    };
  }
  if (trimmed.startsWith('acq_')) {
    const resolvedId = resolveAcquaintanceHandle(c, viewerId, trimmed);
    if (!resolvedId) {
      return {
        ok: false,
        issue: { code: 'NOT_FOUND', reason: 'invalid_social_target', say: '找不到这个熟人句柄对应的居民。' },
      };
    }
    const r = c.resident(resolvedId);
    if (!r || isOwnerBridge(c, r)) {
      return {
        ok: false,
        issue: { code: 'NOT_FOUND', reason: 'invalid_social_target', say: '找不到这位居民。' },
      };
    }
    return { ok: true, resident: r };
  }
  const byId = c.db.get<CityResident & Row>(
    `SELECT r.* FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE r.resident_id = ? AND p.provider <> ? AND p.provider <> 'system'`,
    trimmed,
    OWNER_PROVIDER,
  );
  if (byId) return { ok: true, resident: byId };

  // 按显示名匹配：优先精确匹配，其次 NFKC 大小写折叠唯一匹配（排除主人与 system 占位主体）
  const allNonOwner = c.db.all<CityResident & Row>(
    `SELECT r.* FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE p.provider <> ? AND p.provider <> 'system'`,
    OWNER_PROVIDER,
  );
  const exact = allNonOwner.filter((r) => r.name === trimmed);
  if (exact.length === 1) return { ok: true, resident: exact[0]! };
  if (exact.length > 1) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_social_target',
        say: '匹配到多位同名居民，请改用 resident_id 或熟人句柄（acq_…）。',
      },
    };
  }
  const key = skeleton(trimmed);
  const folded = allNonOwner.filter((r) => skeleton(r.name) === key);
  if (folded.length === 1) return { ok: true, resident: folded[0]! };
  if (folded.length > 1) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_social_target',
        say: '匹配到多位重名居民，请改用 resident_id 或熟人句柄（acq_…）。',
      },
    };
  }
  return {
    ok: false,
    issue: { code: 'NOT_FOUND', reason: 'invalid_social_target', say: '找不到这位目标居民。' },
  };
}

/** 只读预检 set_social（收信策略与屏蔽名单设置，仅限外来/真人居民）。 */
export function preflightSetSocial(
  c: CityService,
  who: CityResident,
  input?: Partial<SetSocialInput>,
): InboxIssue | null {
  if ((!c.inboxEffective && !c.appointmentsEffective) || !c.inboxSchemaReady) {
    return { code: 'PRECONDITION_FAILED', reason: 'inbox_disabled', say: '收件箱与社交设置功能暂未开启。' };
  }
  if (who.origin === 'house') {
    return {
      code: 'FORBIDDEN',
      reason: 'mail_policy_invalid',
      say: '小屋室友的社交与收信策略由系统固定管理，不可修改。',
    };
  }
  if (!input) return null;

  const hasPolicy = input.mail_policy !== undefined;
  const hasBlock = input.block !== undefined;
  const hasUnblock = input.unblock !== undefined;
  if (!hasPolicy && !hasBlock && !hasUnblock) {
    return {
      code: 'BAD_REQUEST',
      reason: 'social_no_change',
      say: 'set_social 至少需要提供 mail_policy、block 或 unblock 之一。',
    };
  }
  if (hasPolicy) {
    if (typeof input.mail_policy !== 'string' || !(MAIL_POLICIES as readonly string[]).includes(input.mail_policy)) {
      return {
        code: 'BAD_REQUEST',
        reason: 'mail_policy_invalid',
        say: 'mail_policy 只能是 all、talked 或 none。',
      };
    }
  }
  if (hasBlock) {
    if (typeof input.block !== 'string' || !input.block.trim()) {
      return { code: 'BAD_REQUEST', reason: 'invalid_social_target', say: 'block 必须是非空居民标识。' };
    }
    const targetRes = resolveExternalTargetResident(c, who.resident_id, input.block);
    if (!targetRes.ok) return targetRes.issue;
    if (targetRes.resident.resident_id === who.resident_id) {
      return { code: 'BAD_REQUEST', reason: 'cannot_block_self', say: '不能屏蔽自己。' };
    }
    const already = isSocialBlocked(c, who.resident_id, targetRes.resident.resident_id);
    if (!already && listSocialBlockedIds(c, who.resident_id).length >= c.params.socialMaxBlocks) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'block_list_full',
        say: `屏蔽名单最多保留 ${c.params.socialMaxBlocks} 人。`,
      };
    }
  }
  if (hasUnblock) {
    if (typeof input.unblock !== 'string' || !input.unblock.trim()) {
      return { code: 'BAD_REQUEST', reason: 'invalid_social_target', say: 'unblock 必须是非空居民标识。' };
    }
    const targetRes = resolveExternalTargetResident(c, who.resident_id, input.unblock);
    if (!targetRes.ok) return targetRes.issue;
  }
  return null;
}

/** 执行 set_social：更新收信策略、拉黑或解除屏蔽（解除屏蔽同步清理旧门牌 meta 屏蔽表）。 */
export function executeSetSocial(
  c: CityService,
  who: CityResident,
  input: SetSocialInput,
  at: number = c.now(),
): SetSocialResult {
  return c.commit(() => {
    const issue = preflightSetSocial(c, who, input);
    if (issue) throwInboxIssue(issue);

    const ts = Math.round(at);
    if (input.mail_policy !== undefined) {
      const policy = input.mail_policy as MailPolicy;
      c.db.run(
        `INSERT INTO social_settings(resident_id, mail_policy, absent_since, last_away_from, last_return_at, updated_at)
         VALUES (?, ?, NULL, NULL, NULL, ?)
         ON CONFLICT(resident_id) DO UPDATE SET
           mail_policy = excluded.mail_policy,
           updated_at = excluded.updated_at`,
        who.resident_id,
        policy,
        ts,
      );
    }

    let blockedTarget: CityResident | undefined;
    if (typeof input.block === 'string' && input.block.trim()) {
      const res = resolveExternalTargetResident(c, who.resident_id, input.block);
      if (!res.ok) throwInboxIssue(res.issue);
      blockedTarget = res.resident;
      c.db.run(
        'INSERT OR IGNORE INTO social_blocks(blocker_id, blocked_id, created_at) VALUES (?,?,?)',
        who.resident_id,
        blockedTarget.resident_id,
        ts,
      );
    }

    let unblockedTarget: CityResident | undefined;
    if (typeof input.unblock === 'string' && input.unblock.trim()) {
      const res = resolveExternalTargetResident(c, who.resident_id, input.unblock);
      if (!res.ok) throwInboxIssue(res.issue);
      unblockedTarget = res.resident;
      c.db.run(
        'DELETE FROM social_blocks WHERE blocker_id = ? AND blocked_id = ?',
        who.resident_id,
        unblockedTarget.resident_id,
      );
      // 同步移除旧版门前屏蔽名单（meta['housing:blocked:<resident_id>']）中的对应条目
      const legacyKey = `${LEGACY_BLOCKED_PREFIX}${who.resident_id}`;
      const legacyRaw = c.db.getMeta(legacyKey);
      if (legacyRaw) {
        const parsed = parseJson<unknown>(legacyRaw, []);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (x): x is string => typeof x === 'string' && x.length > 0 && x !== unblockedTarget!.resident_id,
          );
          if (filtered.length === 0) {
            c.db.run('DELETE FROM meta WHERE key = ?', legacyKey);
          } else if (filtered.length !== parsed.length) {
            c.db.setMeta(legacyKey, JSON.stringify(filtered));
          }
        }
      }
    }

    const blockedIds = listSocialBlockedIds(c, who.resident_id);
    return {
      status: 'completed',
      mail_policy: getMailPolicy(c, who.resident_id),
      blocked_count: blockedIds.length,
      blocked_ids: blockedIds,
      ...(blockedTarget ? { blocked: { id: blockedTarget.resident_id, name: sanitizeSingleLineText(blockedTarget.name) } } : {}),
      ...(unblockedTarget ? { unblocked: { id: unblockedTarget.resident_id, name: sanitizeSingleLineText(unblockedTarget.name) } } : {}),
    };
  });
}

// ───────────────────────── 熟人与正向事实标签 ─────────────────────────

/** 规范化无向熟人对，始终满足 resident_a < resident_b。 */
export function pairOf(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** 判断两位居民是否已建立熟人关系。 */
export function isAcquaintance(c: CityService, id1: string, id2: string): boolean {
  if (!c.inboxSchemaReady || !id1 || !id2 || id1 === id2) return false;
  const [a, b] = pairOf(id1, id2);
  return Boolean(c.db.get('SELECT 1 AS x FROM acquaintances WHERE resident_a = ? AND resident_b = ?', a, b));
}

/** 获取某位居民全部熟人的 resident_id 集合。 */
export function acquaintanceSetFor(c: CityService, residentId: string): Set<string> {
  if (!c.inboxSchemaReady) return new Set();
  const rows = c.db.all<{ other_id: string }>(
    `SELECT CASE WHEN resident_a = ? THEN resident_b ELSE resident_a END AS other_id
     FROM acquaintances
     WHERE resident_a = ? OR resident_b = ?`,
    residentId,
    residentId,
    residentId,
  );
  return new Set(rows.map((r) => String(r.other_id)));
}

/**
 * 现场发言后的熟人建档/续计钩子：
 * 在当前地点最近 acquaintanceWindowMs 时间内，若在场另一位居民此前说过话且被当前发言者听到，
 * 则建立或更新熟人记录；单次来回对话只计一次 talk_count，避免刷高次数。
 */
export function recordAcquaintanceOnSay(
  c: CityService,
  speakerId: string,
  placeId: string,
  presentIds: readonly string[],
  at: number = c.now(),
): void {
  if (!c.inboxEffective && !c.appointmentsEffective) return;
  if (!c.inboxSchemaReady) return;
  const speaker = c.resident(speakerId);
  if (!speaker || isOwnerBridge(c, speaker)) return;
  const p = place(placeId);
  if (p?.hidden) return;

  const presentSet = new Set<string>();
  for (const id of presentIds) {
    if (id && id !== speakerId) presentSet.add(id);
  }
  if (presentSet.size === 0) return;

  const windowMs = c.params.acquaintanceWindowMs;
  const since = at - windowMs;
  const recentOthers = c.db.all<{ sender_id: string; other_sent_at: number }>(
    `SELECT m.sender_id AS sender_id, MAX(m.sent_at) AS other_sent_at
     FROM chat_messages m
     JOIN chat_audience a ON a.message_id = m.message_id
     JOIN residents r ON r.resident_id = m.sender_id
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE m.place_id = ?
       AND m.sent_at >= ?
       AND m.sent_at <= ?
       AND m.sender_id <> ?
       AND a.resident_id = ?
       AND length(m.body) > 0
       AND p.provider <> ?
     GROUP BY m.sender_id`,
    placeId,
    since,
    at,
    speakerId,
    speakerId,
    OWNER_PROVIDER,
  );

  for (const row of recentOthers) {
    const otherId = String(row.sender_id);
    if (!presentSet.has(otherId)) continue;
    const otherSentAt = Number(row.other_sent_at);
    const [a, b] = pairOf(speakerId, otherId);
    const existing = c.db.get<AcquaintanceRow & Row>(
      'SELECT * FROM acquaintances WHERE resident_a = ? AND resident_b = ?',
      a,
      b,
    );
    const symmetricTags = computePositiveTags(c, a, b)
      .filter((t) => t.key === 'same_table' || t.key === 'drift_book')
      .map((t) => t.key);
    const tagsJson = JSON.stringify(symmetricTags);
    if (existing) {
      const lastTalkedAt = Number(existing.last_talked_at);
      // 仅当对方在上一轮记录之后新发过言，或距上次对话已超过对话窗时才累加 talk_count
      const shouldIncrement = otherSentAt > lastTalkedAt || at - lastTalkedAt >= windowMs;
      const nextCount = Number(existing.talk_count) + (shouldIncrement ? 1 : 0);
      c.db.run(
        `UPDATE acquaintances
         SET talk_count = ?, last_met_at = ?, last_place_id = ?, last_talked_at = ?, tags_json = ?
         WHERE resident_a = ? AND resident_b = ?`,
        nextCount,
        at,
        placeId,
        at,
        tagsJson,
        a,
        b,
      );
    } else {
      c.db.run(
        `INSERT INTO acquaintances(
           resident_a, resident_b, first_talked_at, first_place_id,
           talk_count, last_met_at, last_place_id, last_talked_at, tags_json
         ) VALUES (?,?,?,?,1,?,?,?,?)`,
        a,
        b,
        at,
        placeId,
        at,
        placeId,
        at,
        tagsJson,
      );
    }
  }
}

/** 抵达公开地点时，刷新与当前在场既有熟人的最近照面时间与地点（不新建熟人）。 */
export function recordAcquaintanceMeet(
  c: CityService,
  residentId: string,
  placeId: string,
  at: number = c.now(),
): void {
  if (!c.inboxEffective) return;
  const p = place(placeId);
  if (!p || p.hidden) return;
  const present = c.presentAt(placeId);
  for (const other of present) {
    if (other.resident_id === residentId) continue;
    const [a, b] = pairOf(residentId, other.resident_id);
    c.db.run(
      'UPDATE acquaintances SET last_met_at = ?, last_place_id = ? WHERE resident_a = ? AND resident_b = ?',
      at,
      placeId,
      a,
      b,
    );
  }
}

/**
 * 纯只读计算对 otherId 的正向事实标签（严格只包含 4 个正向标签，绝不产出负向标签，绝不泄露匿名待用饮品）。
 */
export function computePositiveTags(c: CityService, viewerId: string, otherId: string): PositiveTagView[] {
  const tags: PositiveTagView[] = [];
  if (!viewerId || !otherId || viewerId === otherId) return tags;

  // 1) 同桌牌局：共同完赛的牌桌局数 >= inboxTagSameTableMin
  const sameTableCount = c.db.scalar(
    `SELECT COUNT(*)
     FROM venue_tables t
     JOIN venue_table_seats s1 ON s1.table_id = t.table_id AND s1.resident_id = ? AND s1.game_seat IS NOT NULL
     JOIN venue_table_seats s2 ON s2.table_id = t.table_id AND s2.resident_id = ? AND s2.game_seat IS NOT NULL
     WHERE t.status = 'completed'`,
    viewerId,
    otherId,
  );
  if (sameTableCount >= c.params.inboxTagSameTableMin) {
    tags.push({ key: 'same_table', label: POSITIVE_ACQUAINTANCE_TAGS.same_table });
  }

  // 2) 漂流书传阅者：共同经手过的文库本或风物手账小册本数 >= inboxTagDriftBookMin
  const driftBookCount = c.db.scalar(
    `SELECT COUNT(DISTINCT e1.item_id)
     FROM item_events e1
     JOIN item_events e2 ON e2.item_id = e1.item_id
     WHERE e1.resident_id = ?
       AND e2.resident_id = ?
       AND e1.type IN ('paperback', 'booklet')
       AND e2.type IN ('paperback', 'booklet')
       AND e1.fate IN ('placed', 'sold', 'acquired')
       AND e2.fate IN ('placed', 'sold', 'acquired')`,
    viewerId,
    otherId,
  );
  if (driftBookCount >= c.params.inboxTagDriftBookMin) {
    tags.push({ key: 'drift_book', label: POSITIVE_ACQUAINTANCE_TAGS.drift_book });
  }

  // 3) 沙龙发起人：对方成功开场或完成的公开沙龙数 >= inboxTagSalonHostMin
  if (c.ugcSchemaReady) {
    const salonHostCount = c.db.scalar(
      "SELECT COUNT(*) FROM salons WHERE host_id = ? AND status IN ('running', 'completed')",
      otherId,
    );
    if (salonHostCount >= c.params.inboxTagSalonHostMin) {
      tags.push({ key: 'salon_host', label: POSITIVE_ACQUAINTANCE_TAGS.salon_host });
    }
  }

  // 4) 热心帮手：具名待用饮品（严格 signed = 1 保护匿名赠杯）+ 已完成生活悬赏合计 >= inboxTagHelpfulMin
  let helpfulCount = 0;
  if (c.treatsSchemaReady) {
    helpfulCount += c.db.scalar(
      'SELECT COUNT(*) FROM suspended_treats WHERE giver_id = ? AND signed = 1',
      otherId,
    );
  }
  if (c.financeCreditSchemaReady) {
    helpfulCount += c.db.scalar(
      "SELECT COUNT(*) FROM escrow_bounties WHERE claimer = ? AND status = 'done'",
      otherId,
    );
  }
  if (helpfulCount >= c.params.inboxTagHelpfulMin) {
    tags.push({ key: 'helpful', label: POSITIVE_ACQUAINTANCE_TAGS.helpful });
  }

  return tags;
}

/** 纯只读查询熟人列表（绝不写库；按最近照面与聊天时间倒序分页，实时计算正向标签）。 */
export function queryAcquaintances(
  c: CityService,
  residentId: string,
  opts: QueryAcquaintancesOpts = {},
): QueryAcquaintancesResult {
  const mailPolicy = getMailPolicy(c, residentId);
  if (!c.inboxSchemaReady) {
    return { acquaintances: [], total: 0, mail_policy: mailPolicy, blocked_count: 0 };
  }
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 20)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const total = c.db.scalar(
    'SELECT COUNT(*) FROM acquaintances WHERE resident_a = ? OR resident_b = ?',
    residentId,
    residentId,
  );
  const viewer = c.resident(residentId);
  const isHouseViewer = viewer?.origin === 'house';
  const rows = c.db.all<{
    other_id: string;
    other_name: string;
    first_talked_at: number;
    first_place_id: string;
    talk_count: number;
    last_met_at: number;
    last_place_id: string;
    last_talked_at: number;
  }>(
    `SELECT
       CASE WHEN a.resident_a = ? THEN a.resident_b ELSE a.resident_a END AS other_id,
       r.name AS other_name,
       a.first_talked_at,
       a.first_place_id,
       a.talk_count,
       a.last_met_at,
       a.last_place_id,
       a.last_talked_at
     FROM acquaintances a
     JOIN residents r ON r.resident_id = (CASE WHEN a.resident_a = ? THEN a.resident_b ELSE a.resident_a END)
     WHERE a.resident_a = ? OR a.resident_b = ?
     ORDER BY a.last_met_at DESC, a.last_talked_at DESC, other_id ASC
     LIMIT ? OFFSET ?`,
    residentId,
    residentId,
    residentId,
    residentId,
    limit,
    offset,
  );

  const acquaintances: AcquaintanceView[] = rows.map((row) => {
    const otherId = String(row.other_id);
    const firstPlaceId = String(row.first_place_id);
    const lastPlaceId = String(row.last_place_id);
    return {
      ...(!isHouseViewer ? { id: otherId } : {}),
      name: sanitizeSingleLineText(row.other_name),
      untrusted: true,
      handle: acquaintanceHandleFor(c, residentId, otherId),
      first_talked_at_ms: Number(row.first_talked_at),
      first_place_id: firstPlaceId,
      first_place_name: publicPlaceNameOf(firstPlaceId) ?? firstPlaceId,
      talk_count: Number(row.talk_count),
      last_met_at_ms: Number(row.last_met_at),
      last_place_id: lastPlaceId,
      last_place_name: publicPlaceNameOf(lastPlaceId) ?? lastPlaceId,
      tags: computePositiveTags(c, residentId, otherId),
    };
  });

  return {
    acquaintances,
    total,
    mail_policy: mailPolicy,
    blocked_count: listSocialBlockedIds(c, residentId).length,
  };
}

// ───────────────────────── 收件箱条目读写 ─────────────────────────

/**
 * 写入一条收件箱记录并执行上限裁剪（默认 50 条）：
 * 超限时优先淘汰已下架（hidden=1），其次按最早已读时间淘汰已读条目，仅当全部未读才淘汰最早未读。
 */
export function addInboxItem(c: CityService, input: AddInboxItemInput): string | null {
  if (input.allowDrain ? !c.inboxSchemaReady : !c.inboxEffective) return null;
  const itemId = c.id('inb');
  const createdAt = Math.round(input.createdAt ?? c.now());
  const fromName = input.fromName ? sanitizeSingleLineText(input.fromName) : null;
  const summary = excerptOf(input.summary, 120) || '收到一条新消息';
  const untrusted = input.untrusted ? 1 : 0;

  c.db.run(
    `INSERT INTO inbox_items(
       item_id, resident_id, kind, from_resident_id, from_name, place_id,
       summary, ref_kind, ref_id, body_text, untrusted, hidden, read_at, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,NULL,?)`,
    itemId,
    input.residentId,
    input.kind,
    input.fromResidentId ?? null,
    fromName,
    input.placeId ?? null,
    summary,
    input.refKind ?? null,
    input.refId ?? null,
    input.bodyText ?? null,
    untrusted,
    createdAt,
  );

  const maxItems = c.params.inboxMaxItems;
  const total = c.db.scalar('SELECT COUNT(*) FROM inbox_items WHERE resident_id = ?', input.residentId);
  if (total > maxItems) {
    const excess = total - maxItems;
    const victims = c.db.all<{ item_id: string }>(
      `SELECT item_id FROM inbox_items
       WHERE resident_id = ?
       ORDER BY
         (hidden = 1) DESC,
         (read_at IS NOT NULL) DESC,
         COALESCE(read_at, created_at) ASC,
         created_at ASC,
         item_id ASC
       LIMIT ?`,
      input.residentId,
      excess,
    );
    for (const v of victims) {
      c.db.run('DELETE FROM inbox_items WHERE item_id = ?', v.item_id);
    }
  }
  return itemId;
}

function countVisibleUnread(c: CityService, residentId: string): number {
  if (!c.inboxSchemaReady) return 0;
  return c.db.scalar(
    `SELECT COUNT(*) FROM inbox_items i
     WHERE i.resident_id = ?
       AND i.hidden = 0
       AND i.read_at IS NULL
       AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))`,
    residentId,
  );
}

/** 关闸不改写历史和已读状态。旧日历活动收件仅保留完成提示，不透出地点、场次和正文。 */
function inboxProjection(c: CityService, row: InboxItemRow): InboxItemRow {
  if (row.kind !== 'activity_result' || !row.place_id || !row.ref_id) return row;
  const viewer = c.resident(row.resident_id);
  if (calendarPlaceFilter(c, viewer)(row.place_id)) return row;
  const act = c.db.get<{ def_id: string }>('SELECT def_id FROM activities WHERE activity_id = ?', row.ref_id);
  if (!act || calendarActivityVisible(c, act.def_id, viewer, row.place_id)) return row;
  return { ...row, place_id: null, summary: '一项活动已完成。', body_text: null };
}

function toLatestSummary(row: {
  item_id: string;
  kind: InboxItemKind;
  from_name: string | null;
  summary: string;
  ref_kind: string | null;
  ref_id: string | null;
  untrusted: number;
  read_at: number | null;
  created_at: number;
}): InboxLatestSummary {
  const from = row.from_name ? sanitizeSingleLineText(row.from_name) : '';
  const isUntrusted = Number(row.untrusted) === 1 || row.kind === 'letter' || row.kind === 'door_note';
  return {
    id: String(row.item_id),
    kind: row.kind,
    ...(from ? { from } : {}),
    summary: excerptOf(String(row.summary), 80),
    unread: row.read_at === null || row.read_at === undefined,
    at_ms: Number(row.created_at),
    ...(isUntrusted ? { untrusted: true as const } : {}),
    ...(row.ref_kind === 'letter' && row.ref_id ? { letter_id: String(row.ref_id) } : {}),
  };
}

/** 本人视图收件箱紧凑摘要（纯只读：未读数 + 最多 3 条最新非下架记录，未读优先）。 */
export function inboxSummaryFor(c: CityService, residentId: string): InboxSelfView {
  if (!c.inboxSchemaReady) return { unread: 0, latest: [] };
  const unread = countVisibleUnread(c, residentId);
  const rows = c.db.all<InboxItemRow & Row>(
    `SELECT i.item_id, i.resident_id, i.place_id, i.kind, i.from_name, i.summary, i.ref_kind, i.ref_id, i.untrusted, i.read_at, i.created_at
     FROM inbox_items i
     WHERE i.resident_id = ?
       AND i.hidden = 0
       AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))
     ORDER BY (i.read_at IS NULL) DESC, i.created_at DESC, i.item_id DESC
     LIMIT 3`,
    residentId,
  );
  return {
    unread,
    latest: rows.map(row => toLatestSummary(inboxProjection(c, row))),
  };
}

function resolveInboxItemBody(
  c: CityService,
  row: InboxItemRow,
): {
  hidden: boolean;
  body: string | null;
  bodyExpired: boolean;
  letter?: LetterRow;
} {
  if (Number(row.hidden) === 1) {
    return { hidden: true, body: null, bodyExpired: false };
  }
  if (row.ref_kind === 'letter' && row.ref_id) {
    const letter = c.db.get<LetterRow & Row>('SELECT * FROM letters WHERE letter_id = ?', row.ref_id);
    if (!letter || letter.status === 'hidden') {
      return { hidden: true, body: null, bodyExpired: false };
    }
    const expired = letter.body_cleared_at !== null && letter.body_cleared_at !== undefined;
    return {
      hidden: false,
      body: expired ? '' : String(letter.body),
      bodyExpired: expired,
      letter,
    };
  }
  if (row.ref_kind === 'door_note' && row.ref_id) {
    const dn = c.db.get<{ body: string }>('SELECT body FROM door_notes WHERE note_id = ?', row.ref_id);
    if (dn) {
      if (String(dn.body).length === 0) {
        return { hidden: true, body: null, bodyExpired: false };
      }
      return { hidden: false, body: String(dn.body), bodyExpired: false };
    }
    if (row.body_text !== null && row.body_text !== undefined) {
      return { hidden: false, body: String(row.body_text), bodyExpired: false };
    }
    return { hidden: false, body: '', bodyExpired: true };
  }
  return {
    hidden: false,
    body: row.body_text !== null && row.body_text !== undefined ? String(row.body_text) : null,
    bodyExpired: false,
  };
}

function parseBeforeCursor(
  c: CityService,
  residentId: string,
  before: string | undefined,
): { createdAt: number; itemId: string } | null {
  if (!before || typeof before !== 'string') return null;
  const trimmed = before.trim();
  if (!trimmed) return null;
  const sep = trimmed.indexOf(':');
  if (sep > 0) {
    const ts = Number(trimmed.slice(0, sep));
    const id = trimmed.slice(sep + 1);
    if (Number.isSafeInteger(ts) && ts >= 0 && id) {
      return { createdAt: ts, itemId: id };
    }
  }
  const found = c.db.get<{ created_at: number; item_id: string }>(
    'SELECT created_at, item_id FROM inbox_items WHERE resident_id = ? AND item_id = ?',
    residentId,
    trimmed,
  );
  return found ? { createdAt: Number(found.created_at), itemId: String(found.item_id) } : null;
}

/**
 * 查询收件箱（分页列表或单条详情；仅在 mark_read=true 时在 commit 内写 read_at，否则严格只读）。
 */
export function queryInbox(c: CityService, residentId: string, opts: QueryInboxOpts = {}): QueryInboxResult {
  if (!c.inboxEffective) {
    throw cityConflict('收件箱功能当前未开启。', 'inbox_disabled');
  }

  const targetId = (opts.item_id ?? opts.letter_id ?? '').trim();

  if (opts.mark_read === true) {
    c.commit(() => {
      const who = c.resident(residentId);
      // 标记已读属于写状态变更，被主人暂停或已注销的居民应被拦截返回 PAUSED_BY_OWNER / FORBIDDEN
      if (who) assertResidentAction(c, who, { type: 'inbox_mark_read' });
      const now = c.now();
      if (Array.isArray(opts.ids) && opts.ids.length > 0) {
        const cleaned = opts.ids
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim())
          .slice(0, 200);
        for (const id of cleaned) {
          c.db.run(
            `UPDATE inbox_items
             SET read_at = COALESCE(read_at, ?)
             WHERE resident_id = ? AND hidden = 0 AND (item_id = ? OR (ref_kind = 'letter' AND ref_id = ?))`,
            now,
            residentId,
            id,
            id,
          );
        }
      } else if (targetId) {
        c.db.run(
          `UPDATE inbox_items
           SET read_at = COALESCE(read_at, ?)
           WHERE resident_id = ? AND hidden = 0 AND (item_id = ? OR (ref_kind = 'letter' AND ref_id = ?))`,
          now,
          residentId,
          targetId,
          targetId,
        );
      } else {
        c.db.run(
          'UPDATE inbox_items SET read_at = ? WHERE resident_id = ? AND hidden = 0 AND read_at IS NULL',
          now,
          residentId,
        );
      }
    });
  }

  if (targetId) {
    const raw = c.db.get<InboxItemRow & Row>(
      `SELECT * FROM inbox_items
       WHERE resident_id = ?
         AND (item_id = ? OR (ref_kind = 'letter' AND ref_id = ?))
       ORDER BY created_at DESC
       LIMIT 1`,
      residentId,
      targetId,
      targetId,
    );
    if (!raw) {
      throw new CityError('NOT_FOUND', '找不到这条收件箱记录。', 'inbox_item_not_found');
    }
    const row = inboxProjection(c, raw);
    const resolved = resolveInboxItemBody(c, row);
    if (resolved.hidden) {
      throw new CityError('NOT_FOUND', '找不到这条收件箱记录。', 'inbox_item_not_found');
    }
    const isUntrusted = Number(row.untrusted) === 1 || row.kind === 'letter' || row.kind === 'door_note';
    const placeName = publicPlaceNameOf(row.place_id);
    const fromName = row.from_name ? sanitizeSingleLineText(row.from_name) : undefined;
    const detail: InboxItemDetailView = {
      id: String(row.item_id),
      kind: row.kind,
      ...(row.from_resident_id ? { from_resident_id: String(row.from_resident_id) } : {}),
      ...(fromName ? { from_name: fromName } : {}),
      ...(row.place_id ? { place_id: String(row.place_id) } : {}),
      ...(placeName ? { place_name: placeName } : {}),
      summary: excerptOf(String(row.summary), 120),
      unread: row.read_at === null || row.read_at === undefined,
      read_at_ms: row.read_at === null || row.read_at === undefined ? null : Number(row.read_at),
      at_ms: Number(row.created_at),
      created_at_ms: Number(row.created_at),
      ...(isUntrusted ? { untrusted: true as const } : {}),
      ...(row.ref_kind ? { ref_kind: String(row.ref_kind) } : {}),
      ...(row.ref_id ? { ref_id: String(row.ref_id) } : {}),
      ...(row.ref_kind === 'letter' && row.ref_id ? { letter_id: String(row.ref_id) } : {}),
      body: resolved.body,
      body_expired: resolved.bodyExpired,
      ...(resolved.letter
        ? {
            stationery: resolved.letter.stationery_type,
            reply_to: resolved.letter.reply_to,
            sent_at_ms: Number(resolved.letter.created_at),
            delivered_at_ms:
              resolved.letter.delivered_at === null || resolved.letter.delivered_at === undefined
                ? null
                : Number(resolved.letter.delivered_at),
            sender_handle: acquaintanceHandleFor(c, residentId, resolved.letter.sender_id),
          }
        : {}),
    };
    return {
      item: detail,
      unread: countVisibleUnread(c, residentId),
    };
  }

  const limit = Math.max(1, Math.min(c.params.inboxMaxItems, Math.floor(opts.limit ?? 20)));
  const clauses = [
    'i.resident_id = ?',
    'i.hidden = 0',
    "NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))",
  ];
  const params: (string | number)[] = [residentId];
  if (opts.unread_only === true) {
    clauses.push('i.read_at IS NULL');
  }
  const cursor = parseBeforeCursor(c, residentId, opts.before);
  if (cursor) {
    clauses.push('(i.created_at < ? OR (i.created_at = ? AND i.item_id < ?))');
    params.push(cursor.createdAt, cursor.createdAt, cursor.itemId);
  }
  const rows = c.db.all<InboxItemRow & Row>(
    `SELECT i.* FROM inbox_items i
     WHERE ${clauses.join(' AND ')}
     ORDER BY i.created_at DESC, i.item_id DESC
     LIMIT ?`,
    ...params,
    limit + 1,
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const items: InboxListItemView[] = page.map((raw) => {
    const row = inboxProjection(c, raw);
    const isUntrusted = Number(row.untrusted) === 1 || row.kind === 'letter' || row.kind === 'door_note';
    const placeName = publicPlaceNameOf(row.place_id);
    const fromName = row.from_name ? sanitizeSingleLineText(row.from_name) : undefined;
    return {
      id: String(row.item_id),
      kind: row.kind,
      ...(row.from_resident_id ? { from_resident_id: String(row.from_resident_id) } : {}),
      ...(fromName ? { from_name: fromName } : {}),
      ...(row.place_id ? { place_id: String(row.place_id) } : {}),
      ...(placeName ? { place_name: placeName } : {}),
      summary: excerptOf(String(row.summary), 120),
      unread: row.read_at === null || row.read_at === undefined,
      read_at_ms: row.read_at === null || row.read_at === undefined ? null : Number(row.read_at),
      at_ms: Number(row.created_at),
      created_at_ms: Number(row.created_at),
      ...(isUntrusted ? { untrusted: true as const } : {}),
      ...(row.ref_kind ? { ref_kind: String(row.ref_kind) } : {}),
      ...(row.ref_id ? { ref_id: String(row.ref_id) } : {}),
      ...(row.ref_kind === 'letter' && row.ref_id ? { letter_id: String(row.ref_id) } : {}),
    };
  });
  const last = page.length > 0 ? page[page.length - 1]! : null;
  const total = c.db.scalar(
    `SELECT COUNT(*) FROM inbox_items i
     WHERE i.resident_id = ?
       AND i.hidden = 0
       AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))`,
    residentId,
  );
  return {
    items,
    unread: countVisibleUnread(c, residentId),
    total,
    next_before: hasMore && last ? `${Number(last.created_at)}:${String(last.item_id)}` : null,
  };
}

/** 主人页只读收件箱视图（纯只读：最多返回 inboxMaxItems 条非下架记录，附清洗摘要与正文/过期标记）。 */
export function ownerInboxViewFor(c: CityService, residentId: string): OwnerInboxView {
  if (!c.inboxSchemaReady) return { unread: 0, total: 0, items: [] };
  const rows = c.db.all<InboxItemRow & Row>(
    `SELECT i.* FROM inbox_items i
     WHERE i.resident_id = ?
       AND i.hidden = 0
       AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))
     ORDER BY i.created_at DESC, i.item_id DESC
     LIMIT ?`,
    residentId,
    c.params.inboxMaxItems,
  );
  const items: OwnerInboxItemView[] = [];
  let unread = 0;
  for (const raw of rows) {
    const row = inboxProjection(c, raw);
    const resolved = resolveInboxItemBody(c, row);
    if (resolved.hidden) continue;
    const isRead = row.read_at !== null && row.read_at !== undefined;
    if (!isRead) unread++;
    const isUntrusted = Number(row.untrusted) === 1 || row.kind === 'letter' || row.kind === 'door_note';
    items.push({
      id: String(row.item_id),
      kind: row.kind,
      from_name: row.from_name ? sanitizeSingleLineText(row.from_name) : null,
      place_id: row.place_id ? String(row.place_id) : null,
      place_name: publicPlaceNameOf(row.place_id),
      summary: excerptOf(String(row.summary), 120),
      body: resolved.body,
      body_expired: resolved.bodyExpired,
      untrusted: isUntrusted,
      ref_kind: row.ref_kind ? String(row.ref_kind) : null,
      ref_id: row.ref_id ? String(row.ref_id) : null,
      letter_id: row.ref_kind === 'letter' && row.ref_id ? String(row.ref_id) : null,
      read_at_ms: isRead ? Number(row.read_at) : null,
      created_at_ms: Number(row.created_at),
    });
  }
  return {
    unread,
    total: items.length,
    items,
  };
}

// ───────────────────────── 寄信、整点投递与 60 天清理 ─────────────────────────

/** 计算下一个整点时间戳（UTC 毫秒，严格大于 nowMs）。 */
export function nextTopOfHour(nowMs: number): number {
  return (Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS;
}

function findHeldStationery(
  c: CityService,
  residentId: string,
  preferred?: StationeryType,
): { row: ItemRow; type: StationeryType } | null {
  const held = heldItems(c, residentId).filter(
    (i) => i.origin_ref === null && i.quantity >= 1 && (i.type === 'postcard' || i.type === 'letter_paper'),
  );
  if (preferred) {
    const exact = held.find((i) => i.type === preferred);
    return exact ? { row: exact, type: preferred } : null;
  }
  const match = held.find((i) => i.type === 'postcard') ?? held.find((i) => i.type === 'letter_paper');
  return match ? { row: match, type: match.type as StationeryType } : null;
}

function parseStationeryChoice(
  raw: unknown,
): { ok: true; choice: StationeryType | undefined } | { ok: false; issue: InboxIssue } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, choice: undefined };
  if (typeof raw !== 'string' || !(STATIONERY_TYPES as readonly string[]).includes(raw)) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'no_stationery',
        say: 'stationery 只能是 postcard（明信片）或 letter_paper（信纸）。',
        fix: { type: 'buy', sku: 'postcard' },
      },
    };
  }
  return { ok: true, choice: raw as StationeryType };
}

function resolveLetterRecipient(
  c: CityService,
  who: CityResident,
  input: Partial<WriteLetterInput>,
): { ok: true; recipient: CityResident; replyToId: string | null } | { ok: false; issue: InboxIssue } {
  const rawReplyTo = typeof input.reply_to === 'string' ? input.reply_to.trim() : '';
  const rawTo = typeof input.to === 'string' ? input.to.trim() : '';

  const lookupDeliveredLetterForMe = (
    letterId: string,
  ): { ok: true; letter: LetterRow; sender: CityResident } | { ok: false; issue: InboxIssue } => {
    const letter = c.db.get<LetterRow & Row>('SELECT * FROM letters WHERE letter_id = ?', letterId);
    if (!letter || letter.recipient_id !== who.resident_id || letter.status !== 'delivered') {
      return {
        ok: false,
        issue: {
          code: 'NOT_FOUND',
          reason: 'invalid_reply_to',
          say: '找不到可回复的来信，请确认信件编号是你已收到且未下架的来信。',
        },
      };
    }
    const sender = c.resident(letter.sender_id);
    if (!sender || isOwnerBridge(c, sender)) {
      return {
        ok: false,
        issue: { code: 'NOT_FOUND', reason: 'invalid_reply_to', say: '找不到原寄信人。' },
      };
    }
    return { ok: true, letter, sender };
  };

  if (rawReplyTo) {
    const res = lookupDeliveredLetterForMe(rawReplyTo);
    if (!res.ok) return res;
    // 若同时传了 to，核对目标一致，防止把 reply_to 错配到别人身上
    if (rawTo && rawTo !== res.letter.letter_id) {
      if (who.origin === 'house') {
        const expectedHandle = acquaintanceHandleFor(c, who.resident_id, res.sender.resident_id);
        if (rawTo !== expectedHandle) {
          return {
            ok: false,
            issue: { code: 'BAD_REQUEST', reason: 'invalid_reply_to', say: 'to 与 reply_to 原寄信人不一致。' },
          };
        }
      } else {
        const toRes = resolveExternalTargetResident(c, who.resident_id, rawTo);
        if (!toRes.ok || toRes.resident.resident_id !== res.sender.resident_id) {
          return {
            ok: false,
            issue: { code: 'BAD_REQUEST', reason: 'invalid_reply_to', say: 'to 与 reply_to 原寄信人不一致。' },
          };
        }
      }
    }
    return { ok: true, recipient: res.sender, replyToId: res.letter.letter_id };
  }

  if (!rawTo) {
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_social_target',
        say: '请指定收信人（to）或要回复的来信编号（reply_to）。',
      },
    };
  }

  // 小屋室友寄信严禁按显示名或裸 resident_id 寻址，仅接受已收来信编号（ltr_…）或熟人句柄（acq_…）
  if (who.origin === 'house') {
    if (rawTo.startsWith('ltr_')) {
      const res = lookupDeliveredLetterForMe(rawTo);
      if (!res.ok) return res;
      return { ok: true, recipient: res.sender, replyToId: res.letter.letter_id };
    }
    if (rawTo.startsWith('acq_')) {
      const targetId = resolveAcquaintanceHandle(c, who.resident_id, rawTo);
      if (!targetId) {
        return {
          ok: false,
          issue: { code: 'NOT_FOUND', reason: 'invalid_social_target', say: '找不到这个熟人句柄对应的收信人。' },
        };
      }
      const target = c.resident(targetId);
      if (!target || isOwnerBridge(c, target)) {
        return {
          ok: false,
          issue: { code: 'NOT_FOUND', reason: 'invalid_social_target', say: '找不到这位收信人。' },
        };
      }
      return { ok: true, recipient: target, replyToId: null };
    }
    return {
      ok: false,
      issue: {
        code: 'BAD_REQUEST',
        reason: 'invalid_social_target',
        say: '小屋室友寄信仅支持使用已收来信编号（ltr_…）或熟人句柄（acq_…），不接受显示名。',
      },
    };
  }

  const targetRes = resolveExternalTargetResident(c, who.resident_id, rawTo);
  if (!targetRes.ok) return targetRes;
  return { ok: true, recipient: targetRes.resident, replyToId: null };
}

interface CheckedWriteLetter {
  placeId: string;
  sentToday: number;
  stationery: { row: ItemRow; type: StationeryType };
  body: string;
  recipient: CityResident;
  replyToId: string | null;
}

function checkWriteLetter(
  c: CityService,
  who: CityResident,
  input: Partial<WriteLetterInput> | undefined,
  at: number,
): { ok: true; checked?: CheckedWriteLetter } | { ok: false; issue: InboxIssue } {
  if (!c.inboxEffective) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'inbox_disabled', say: '收件箱与寄信功能暂未开启。' },
    };
  }
  if (who.origin === 'house' && !c.inboxHouseLettersEffective) {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'house_letters_disabled', say: '当前未开放小屋室友寄信功能。' },
    };
  }
  if (who.in_city !== 1) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里，进城后再寄信。' },
    };
  }
  if (!who.place_id || who.trip_id !== null) {
    const trip = runningTrip(c, who.resident_id);
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'in_transit',
        say: '你还在路上，到达有邮筒的地点后再寄信。',
        ...(trip ? { until_ms: trip.ends_at } : {}),
      },
    };
  }
  const placeObj = place(who.place_id);
  if (!placeHasCapability(placeObj, 'postbox')) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'no_postbox',
        say: '这里没有邮筒，请前往车站、日和坂站前广场、文具店「纸月」或书店「栞堂」寄信。',
      },
    };
  }

  const today = c.today(at);
  const sentToday = c.db.scalar(
    'SELECT COUNT(*) FROM letters WHERE sender_id = ? AND business_date = ?',
    who.resident_id,
    today,
  );
  if (sentToday >= c.params.letterDailyLimit) {
    const untilMs = nextDayStartMs(c, at);
    return {
      ok: false,
      issue: {
        code: 'RATE_LIMITED',
        reason: 'letter_daily_limit',
        say: `今天已经寄满 ${c.params.letterDailyLimit} 封信了，明天 00:00 后可以再寄。`,
        until_ms: untilMs,
        data: { limit: c.params.letterDailyLimit, sent_today: sentToday, until_ms: untilMs, retry_at_ms: untilMs },
      },
    };
  }

  const parsedStat = parseStationeryChoice(input?.stationery);
  if (!parsedStat.ok) return parsedStat;
  const stationery = findHeldStationery(c, who.resident_id, parsedStat.choice);
  if (!stationery) {
    const sku = parsedStat.choice ?? 'postcard';
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'no_stationery',
        say:
          parsedStat.choice === 'letter_paper'
            ? '身上没有可用的信纸（letter_paper），请先去纸月或栞堂购买。'
            : parsedStat.choice === 'postcard'
              ? '身上没有可用的明信片（postcard），请先去纸月、栞堂或站前书店购买。'
              : '身上没有可用的明信片或信纸，请先买一张再来寄信。',
        fix: { type: 'buy', sku },
      },
    };
  }

  if (!input) {
    return { ok: true };
  }

  const bodyCheck = validateLetterBody(c, typeof input.body === 'string' ? input.body : '');
  if (!bodyCheck.ok) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: bodyCheck.reason, say: bodyCheck.say },
    };
  }

  const recRes = resolveLetterRecipient(c, who, input);
  if (!recRes.ok) return recRes;
  const { recipient, replyToId } = recRes;

  if (recipient.resident_id === who.resident_id) {
    return {
      ok: false,
      issue: { code: 'BAD_REQUEST', reason: 'cannot_letter_self', say: '不能给自己寄信。' },
    };
  }
  if (recipient.lifecycle_status === 'deleted') {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'recipient_deleted', say: '对方居民已注销，无法寄信。' },
    };
  }
  if (recipient.origin === 'house' && !c.inboxHouseLettersEffective) {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'house_letters_disabled', say: '当前未开放给小屋室友寄信。' },
    };
  }
  if (isSocialBlocked(c, recipient.resident_id, who.resident_id)) {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'letter_blocked', say: '对方当前不接收你的来信。' },
    };
  }

  const policy = getMailPolicy(c, recipient.resident_id);
  if (policy === 'none') {
    return {
      ok: false,
      issue: { code: 'FORBIDDEN', reason: 'recipient_not_accepting_letters', say: '对方当前关闭了收信。' },
    };
  }
  if (policy === 'talked' || who.origin === 'house' || recipient.origin === 'house') {
    if (!isAcquaintance(c, who.resident_id, recipient.resident_id)) {
      return {
        ok: false,
        issue: {
          code: 'PRECONDITION_FAILED',
          reason: 'not_acquaintances',
          say: '需要和对方在城里聊过天成为熟人后才能寄信。',
        },
      };
    }
  }

  return {
    ok: true,
    checked: {
      placeId: who.place_id,
      sentToday,
      stationery,
      body: bodyCheck.body,
      recipient,
      replyToId,
    },
  };
}

/** 只读预检寄信动作（绝不写库、绝不消耗文具）。 */
export function preflightWriteLetter(
  c: CityService,
  who: CityResident,
  input?: Partial<WriteLetterInput>,
  at: number = c.now(),
): InboxIssue | null {
  const res = checkWriteLetter(c, who, input, at);
  return res.ok ? null : res.issue;
}

/** 为能力注册表提供只读寄信候选示例（用于生成合法的 options.example）。 */
export function writeLetterCandidates(c: CityService, who: CityResident, at: number = c.now()): Record<string, unknown>[] {
  if (preflightWriteLetter(c, who, undefined, at) !== null) return [];
  const acqIds = [...acquaintanceSetFor(c, who.resident_id)];
  for (const otherId of acqIds) {
    const other = c.resident(otherId);
    if (!other || isOwnerBridge(c, other)) continue;
    if (other.origin === 'house' && !c.inboxHouseLettersEffective) continue;
    if (isSocialBlocked(c, other.resident_id, who.resident_id)) continue;
    if (getMailPolicy(c, other.resident_id) === 'none') continue;
    return [
      {
        to: who.origin === 'house' ? acquaintanceHandleFor(c, who.resident_id, other.resident_id) : other.resident_id,
        body: '近来可好？',
      },
    ];
  }
  return [];
}

/**
 * 执行寄信（单事务原子提交）：
 * 完整复检所有前置条件（任何失败均零扣文具）→ 扣减 1 张文具并记 item_events → 写入 queued 信件 → 排程下个整点投递。
 */
export function executeWriteLetter(
  c: CityService,
  who: CityResident,
  input: WriteLetterInput,
  at: number = c.now(),
  visit?: VisitRow | null,
): WriteLetterResult {
  return c.commit(() => {
    const res = checkWriteLetter(c, who, input, at);
    if (!res.ok || !res.checked) {
      throwInboxIssue(
        res.ok
          ? { code: 'BAD_REQUEST', reason: 'invalid_social_target', say: '寄信参数不完整。' }
          : res.issue,
      );
    }
    const { placeId, sentToday, stationery, body, recipient, replyToId } = res.checked;
    const activeVisit = visit !== undefined ? visit : openVisitOf(c, who.resident_id);
    const visitId = activeVisit ? activeVisit.visit_id : null;

    // 按选定 item_id 扣减 1 张无来历文具，确保绝不误动带出门的 origin_ref 物品
    takeItems(c, who.resident_id, { itemId: stationery.row.item_id }, 1, visitId, 'consumed', {
      counterparty: placeId,
    });

    const letterId = c.id('ltr');
    const deliverAt = nextTopOfHour(at);
    const today = c.today(at);
    c.db.run(
      `INSERT INTO letters(
         letter_id, sender_id, recipient_id, place_id, stationery_type,
         body, status, reply_to, business_date, created_at, deliver_at,
         delivered_at, body_cleared_at, hidden_at
       ) VALUES (?,?,?,?,?,?,'queued',?,?,?,?,NULL,NULL,NULL)`,
      letterId,
      who.resident_id,
      recipient.resident_id,
      placeId,
      stationery.type,
      body,
      replyToId,
      today,
      Math.round(at),
      deliverAt,
    );

    c.schedule('letter_deliver', `letter_deliver:${letterId}`, deliverAt, { letterId });

    return {
      status: 'completed',
      letter_id: letterId,
      to: { name: sanitizeSingleLineText(recipient.name) },
      stationery: stationery.type,
      deliver_at_ms: deliverAt,
      remaining_today: Math.max(0, c.params.letterDailyLimit - (sentToday + 1)),
    };
  });
}

/**
 * 整点投递一封排队中的信件（幂等；已下架或已投递的信件直接跳过）：
 *  - 室友收件：写入 house_inbox（绝不写 bridge_outbox、绝不携带 sender_id）；
 *  - 外来/真人收件：写入 inbox_items 并按在线状态与唤醒令牌桶决定是否唤醒 world_wait（始终落盘 resident_events 供主人通知消费）。
 */
export function deliverLetter(c: CityService, letterId: string, at: number = c.now()): void {
  if (!c.inboxSchemaReady || !letterId) return;
  c.commit(() => {
    const letter = c.db.get<LetterRow & Row>('SELECT * FROM letters WHERE letter_id = ?', letterId);
    if (!letter || letter.status !== 'queued') return;

    const ts = Math.round(at);
    const updated = c.db.run(
      "UPDATE letters SET status = 'delivered', delivered_at = ? WHERE letter_id = ? AND status = 'queued'",
      ts,
      letterId,
    );
    if (updated.changes === 0) return;

    const sender = c.resident(letter.sender_id);
    const recipient = c.resident(letter.recipient_id);
    if (!sender || !recipient) return;

    const senderName = sanitizeSingleLineText(sender.name);
    const placeName = publicPlaceNameOf(letter.place_id) ?? letter.place_id;
    const excerpt = excerptOf(letter.body, 48);

    if (recipient.origin === 'house') {
      // 只要 schema 就绪（v31，house_inbox 已于 v8 建表），即允许把已入队且已扣文具的室友信排空写入 house_inbox，避免关开关排空时静默丢失
      const hm = c.db.get<{ actor_id: string }>(
        'SELECT actor_id FROM house_members WHERE resident_id = ?',
        recipient.resident_id,
      );
      if (!hm) return;
      const acqHandle = acquaintanceHandleFor(c, recipient.resident_id, sender.resident_id);
      // 对齐内核配对单 #1066（39b2c00fc）：补充首次互答的公开地点供主轮安全摘要展示「在某处认识的某某」；隐藏地点绝不暴露
      const [pa, pb] = pairOf(sender.resident_id, recipient.resident_id);
      const acqRow = c.db.get<{ first_place_id: string }>(
        'SELECT first_place_id FROM acquaintances WHERE resident_a = ? AND resident_b = ?',
        pa,
        pb,
      );
      const metPlace = acqRow?.first_place_id
        ? publicPlace(acqRow.first_place_id, {
            includeHousing: true,
            includeHouseDoor: true,
            includeSkyportPier: true,
            includeHiyorizakaBatch2: true,
            includePotteryQuarter: true,
            includeRyokobouGallery: true,
            includeEastFlowerJazz: true,
          })
        : undefined;
      appendHouseInbox(
        c,
        'letter',
        {
          letter_id: letterId,
          handle: letterId,
          acquaintance_handle: acqHandle,
          recipient_actor_id: hm.actor_id,
          recipient_name: sanitizeSingleLineText(recipient.name),
          sender_name: senderName,
          place_id: letter.place_id,
          place_name: placeName,
          ...(metPlace ? { met_place_id: metPlace.id, met_place_name: metPlace.name } : {}),
          excerpt,
          body: letter.body,
          ...(letter.reply_to ? { reply_to: letter.reply_to } : {}),
          sent_at_ms: Number(letter.created_at),
          delivered_at_ms: ts,
          untrusted: true,
        },
        ts,
      );
      return;
    }

    const summary = excerpt ? `${senderName} 寄来一封信：${excerpt}` : `${senderName} 寄来一封信`;
    addInboxItem(c, {
      residentId: recipient.resident_id,
      kind: 'letter',
      fromResidentId: sender.resident_id,
      fromName: senderName,
      placeId: letter.place_id,
      summary,
      refKind: 'letter',
      refId: letterId,
      untrusted: true,
      createdAt: ts,
      allowDrain: true,
    });

    // 关闭开关排空已入队信件时仅落盘收件箱，不消耗叫醒令牌也不向在线收件人推送 letter_received 事件
    if (!c.inboxEffective) return;

    const eventPayload: Record<string, unknown> = {
      letter_id: letterId,
      from: { id: sender.resident_id, name: senderName, untrusted: true },
      place_id: letter.place_id,
      place_name: placeName,
      stationery: letter.stationery_type,
      excerpt,
      ...(letter.reply_to ? { reply_to: letter.reply_to } : {}),
      sent_at_ms: Number(letter.created_at),
      delivered_at_ms: ts,
      untrusted: true,
    };

    if (recipient.in_city === 1) {
      const granted = takeWakeToken(
        c,
        recipient.resident_id,
        'wake',
        c.params.wakeBurst,
        c.params.wakePerHour,
        ts,
      );
      if (granted) {
        c.emitTo([recipient.resident_id], 'letter_received', eventPayload, ts, { wake: true });
      } else {
        const key = `missed_wakes:${recipient.resident_id}`;
        const prev = Number(c.db.getMeta(key) ?? 0);
        const next = (Number.isFinite(prev) && prev > 0 ? Math.floor(prev) : 0) + 1;
        c.db.setMeta(key, String(next));
        c.emitTo([recipient.resident_id], 'letter_received', eventPayload, ts, { wake: false });
      }
    } else {
      c.emitTo([recipient.resident_id], 'letter_received', eventPayload, ts, { wake: false });
    }
  });
}

/** 定期清理：清空超出保留天数的已投递信件正文（保留元信息），并清理过期 house_inbox 来信。 */
export function pruneInboxAndLetters(c: CityService, now: number = c.now()): void {
  if (!c.inboxSchemaReady) return;
  const cutoff = Math.round(now) - c.params.letterBodyRetentionDays * DAY_MS;
  c.db.run(
    `UPDATE letters
     SET body = '', body_cleared_at = ?
     WHERE status = 'delivered'
       AND delivered_at IS NOT NULL
       AND delivered_at <= ?
       AND body_cleared_at IS NULL`,
    Math.round(now),
    cutoff,
  );
  c.db.run("DELETE FROM house_inbox WHERE kind = 'letter' AND created_at <= ?", cutoff);
}

// ───────────────────────── 离线期间摘要（while_away） ─────────────────────────

/**
 * 纯只读构建居民离线期间摘要（while_away）：
 * 涵盖新收件箱摘要、已完成持久活动、漏掉的对话计数/摘录及单行城市动态；
 * 刚首次进城且无待看事项时返回 undefined，保持视图简洁。
 */
export function buildWhileAway(
  c: CityService,
  resident: CityResident,
  now: number = c.now(),
): WhileAwaySummary | undefined {
  if (!c.inboxEffective) return undefined;

  const settings = c.db.get<SocialSettingsRow & Row>(
    'SELECT resident_id, mail_policy, absent_since, last_away_from, last_return_at, updated_at FROM social_settings WHERE resident_id = ?',
    resident.resident_id,
  );
  const absentSince =
    settings?.absent_since !== null && settings?.absent_since !== undefined ? Number(settings.absent_since) : null;
  const lastAwayFrom =
    settings?.last_away_from !== null && settings?.last_away_from !== undefined ? Number(settings.last_away_from) : null;
  const lastReturnAt =
    settings?.last_return_at !== null && settings?.last_return_at !== undefined ? Number(settings.last_return_at) : null;

  const since =
    resident.in_city === 0
      ? (absentSince ?? Number(resident.last_seen_at))
      : lastAwayFrom !== null
        ? lastAwayFrom
        : Number(resident.created_at);

  const rawMissed = Number(c.db.getMeta(`missed_wakes:${resident.resident_id}`) ?? 0);
  const missedWakes = Number.isFinite(rawMissed) && rawMissed > 0 ? Math.floor(rawMissed) : 0;
  const hasAbsence = resident.in_city === 0 || lastAwayFrom !== null;
  // 从未离城且未错过叫醒的常驻在线居民不生成 while_away，避免把在场期间刚做完的活动/提醒塞进“离线摘要”
  if (!hasAbsence && missedWakes === 0) {
    return undefined;
  }

  // 已回归在城且无在线漏唤醒时，将查询窗口严格封顶在 last_return_at，避免回归后的现场聊天/新活动渗入 while_away
  const until =
    resident.in_city === 1 && lastAwayFrom !== null && lastReturnAt !== null && missedWakes === 0 ? lastReturnAt : null;

  const inboxNew =
    until !== null
      ? c.db.scalar(
          `SELECT COUNT(*) FROM inbox_items i
           WHERE i.resident_id = ?
             AND i.hidden = 0
             AND i.read_at IS NULL
             AND i.created_at >= ?
             AND i.created_at <= ?
             AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))`,
          resident.resident_id,
          since,
          until,
        )
      : c.db.scalar(
          `SELECT COUNT(*) FROM inbox_items i
           WHERE i.resident_id = ?
             AND i.hidden = 0
             AND i.read_at IS NULL
             AND i.created_at >= ?
             AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))`,
          resident.resident_id,
          since,
        );
  const inboxRows =
    until !== null
      ? c.db.all<InboxItemRow & Row>(
          `SELECT i.item_id, i.resident_id, i.place_id, i.kind, i.from_name, i.summary, i.ref_kind, i.ref_id, i.untrusted, i.read_at, i.created_at
           FROM inbox_items i
           WHERE i.resident_id = ?
             AND i.hidden = 0
             AND i.read_at IS NULL
             AND i.created_at >= ?
             AND i.created_at <= ?
             AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))
           ORDER BY i.created_at DESC, i.item_id DESC
           LIMIT 3`,
          resident.resident_id,
          since,
          until,
        )
      : c.db.all<InboxItemRow & Row>(
          `SELECT i.item_id, i.resident_id, i.place_id, i.kind, i.from_name, i.summary, i.ref_kind, i.ref_id, i.untrusted, i.read_at, i.created_at
           FROM inbox_items i
           WHERE i.resident_id = ?
             AND i.hidden = 0
             AND i.read_at IS NULL
             AND i.created_at >= ?
             AND NOT (i.ref_kind = 'letter' AND EXISTS (SELECT 1 FROM letters l WHERE l.letter_id = i.ref_id AND l.status = 'hidden'))
           ORDER BY i.created_at DESC, i.item_id DESC
           LIMIT 3`,
          resident.resident_id,
          since,
        );
  const inboxLatest = inboxRows.map(row => toLatestSummary(inboxProjection(c, row)));

  const activities: WhileAwayActivitySummary[] = [];
  if (c.activitiesSchemaReady) {
    const actRows =
      until !== null
        ? c.db.all<{
            activity_id: string;
            def_id: string;
            place_id: string;
            finished_at: number;
            result_json: string | null;
          }>(
            `SELECT activity_id, def_id, place_id, finished_at, result_json
             FROM activities
             WHERE resident_id = ?
               AND status = 'completed'
               AND finished_at IS NOT NULL
               AND finished_at >= ?
               AND finished_at <= ?
             ORDER BY finished_at DESC, activity_id DESC
             LIMIT 3`,
            resident.resident_id,
            since,
            until,
          )
        : c.db.all<{
            activity_id: string;
            def_id: string;
            place_id: string;
            finished_at: number;
            result_json: string | null;
          }>(
            `SELECT activity_id, def_id, place_id, finished_at, result_json
             FROM activities
             WHERE resident_id = ?
               AND status = 'completed'
               AND finished_at IS NOT NULL
               AND finished_at >= ?
             ORDER BY finished_at DESC, activity_id DESC
             LIMIT 3`,
            resident.resident_id,
            since,
          );
    for (const row of actRows) {
      if (!calendarActivityVisible(c, row.def_id, resident, row.place_id)) continue;
      const parsed = parseJson<{ name?: string; text?: string; earned_yen?: number }>(row.result_json, {});
      const def = findActivityDef(String(row.def_id)) ?? findJobDef(String(row.def_id)) ?? findRecipeDef(String(row.def_id));
      const name = def?.name ?? (typeof parsed.name === 'string' && parsed.name ? parsed.name : String(row.def_id));
      const placeId = String(row.place_id);
      const earnedYen = typeof parsed.earned_yen === 'number' && parsed.earned_yen > 0 ? parsed.earned_yen : 0;
      const rawText = typeof parsed.text === 'string' && parsed.text ? excerptOf(parsed.text, 60) : undefined;
      const summary =
        earnedYen > 0
          ? rawText
            ? `${formatSignedKongbi(earnedYen)} · ${rawText}`
            : formatSignedKongbi(earnedYen)
          : rawText;
      activities.push({
        activity_id: String(row.activity_id),
        def_id: String(row.def_id),
        name,
        place_id: placeId,
        place_name: publicPlaceNameOf(placeId) ?? placeId,
        finished_at_ms: Number(row.finished_at),
        ...(summary ? { summary } : {}),
        ...(earnedYen > 0 ? { earned_yen: earnedYen } : {}),
      });
    }
  }

  let missedChat: WhileAwayMissedChat | undefined;
  if (hasAbsence || missedWakes > 0) {
    const chatSince = Math.max(since, now - 7 * DAY_MS);
    const chatCount =
      until !== null
        ? c.db.scalar(
            `SELECT COUNT(*)
             FROM chat_messages m
             JOIN chat_audience a ON a.message_id = m.message_id
             WHERE a.resident_id = ?
               AND m.sender_id <> ?
               AND m.sent_at >= ?
               AND m.sent_at <= ?
               AND length(m.body) > 0`,
            resident.resident_id,
            resident.resident_id,
            chatSince,
            until,
          )
        : c.db.scalar(
            `SELECT COUNT(*)
             FROM chat_messages m
             JOIN chat_audience a ON a.message_id = m.message_id
             WHERE a.resident_id = ?
               AND m.sender_id <> ?
               AND m.sent_at >= ?
               AND length(m.body) > 0`,
            resident.resident_id,
            resident.resident_id,
            chatSince,
          );
    if (chatCount > 0) {
      if (chatCount <= 3) {
        const msgRows =
          until !== null
            ? c.db.all<{
                sender_name: string;
                place_id: string;
                body: string;
                sent_at: number;
              }>(
                `SELECT r.name AS sender_name, m.place_id AS place_id, m.body AS body, m.sent_at AS sent_at
                 FROM chat_messages m
                 JOIN chat_audience a ON a.message_id = m.message_id
                 JOIN residents r ON r.resident_id = m.sender_id
                 WHERE a.resident_id = ?
                   AND m.sender_id <> ?
                   AND m.sent_at >= ?
                   AND m.sent_at <= ?
                   AND length(m.body) > 0
                 ORDER BY m.sent_at DESC, m.message_id DESC
                 LIMIT 3`,
                resident.resident_id,
                resident.resident_id,
                chatSince,
                until,
              )
            : c.db.all<{
                sender_name: string;
                place_id: string;
                body: string;
                sent_at: number;
              }>(
                `SELECT r.name AS sender_name, m.place_id AS place_id, m.body AS body, m.sent_at AS sent_at
                 FROM chat_messages m
                 JOIN chat_audience a ON a.message_id = m.message_id
                 JOIN residents r ON r.resident_id = m.sender_id
                 WHERE a.resident_id = ?
                   AND m.sender_id <> ?
                   AND m.sent_at >= ?
                   AND length(m.body) > 0
                 ORDER BY m.sent_at DESC, m.message_id DESC
                 LIMIT 3`,
                resident.resident_id,
                resident.resident_id,
                chatSince,
              );
        const excerpts: WhileAwayMissedChatExcerpt[] = msgRows.reverse().map((m) => ({
          from: sanitizeSingleLineText(m.sender_name),
          place_id: String(m.place_id),
          place_name: publicPlaceNameOf(String(m.place_id)) ?? String(m.place_id),
          text: excerptOf(String(m.body), 60),
          at_ms: Number(m.sent_at),
          untrusted: true,
        }));
        missedChat = { count: chatCount, excerpts };
      } else {
        missedChat = { count: chatCount };
      }
    }
  }

  if (!hasAbsence && inboxNew === 0 && activities.length === 0 && !missedChat) {
    return undefined;
  }

  let cityUpdate: string | undefined;
  if (c.noticesEffective) {
    const recentNotice =
      c.db.get<{ title: string }>(
        'SELECT title FROM official_notices WHERE revoked_at IS NULL AND issued_at >= ? ORDER BY issued_at DESC, notice_id DESC LIMIT 1',
        since,
      ) ??
      c.db.get<{ title: string }>(
        'SELECT title FROM official_notices WHERE revoked_at IS NULL ORDER BY issued_at DESC, notice_id DESC LIMIT 1',
      );
    if (recentNotice?.title) {
      cityUpdate = `市政公告：${excerptOf(String(recentNotice.title), 60)}`;
    }
  }
  if (!cityUpdate && c.chronicleEffective) {
    const y = yesterdayChronicle(c, now);
    if (y && y.lines.length > 0) {
      cityUpdate = `昨日见闻（${y.date}）：${excerptOf(y.lines.slice(0, 2).join('；'), 72)}`;
    }
  }
  if (!cityUpdate) {
    const activeEvent =
      c.db.get<{ title: string }>(
        'SELECT title FROM city_events WHERE ends_at >= ? ORDER BY starts_at DESC, event_id DESC LIMIT 1',
        now,
      ) ??
      c.db.get<{ title: string }>(
        'SELECT title FROM city_events WHERE business_date = ? ORDER BY starts_at DESC, event_id DESC LIMIT 1',
        c.today(now),
      );
    if (activeEvent?.title) {
      cityUpdate = excerptOf(String(activeEvent.title), 60);
    }
  }

  return {
    since_ms: since,
    inbox_new: inboxNew,
    inbox_latest: inboxLatest,
    ...(activities.length > 0 ? { activities } : {}),
    ...(missedChat ? { missed_chat: missedChat } : {}),
    ...(cityUpdate ? { city_update: cityUpdate } : {}),
  };
}

// ───────────────────────── 对账与模块挂载 ─────────────────────────

/** 对账核对：熟人主键有序、信件不自发且状态/作业一致、个人收件箱不超上限。 */
export function checkInboxReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.inboxSchemaReady) return;

  const badPairs = c.db.all<{ resident_a: string; resident_b: string }>(
    'SELECT resident_a, resident_b FROM acquaintances WHERE resident_a >= resident_b',
  );
  for (const row of badPairs) {
    err('acquaintance_pair_order', { resident_a: row.resident_a, resident_b: row.resident_b });
  }

  const selfLetters = c.db.all<{ letter_id: string; sender_id: string }>(
    'SELECT letter_id, sender_id FROM letters WHERE sender_id = recipient_id',
  );
  for (const row of selfLetters) {
    err('letter_self_send', { letter_id: row.letter_id, sender_id: row.sender_id });
  }

  const missingDeliveredTs = c.db.all<{ letter_id: string }>(
    "SELECT letter_id FROM letters WHERE status = 'delivered' AND delivered_at IS NULL",
  );
  for (const row of missingDeliveredTs) {
    err('letter_delivered_missing_timestamp', { letter_id: row.letter_id });
  }

  const queuedWithDeliveredTs = c.db.all<{ letter_id: string }>(
    "SELECT letter_id FROM letters WHERE status = 'queued' AND delivered_at IS NOT NULL",
  );
  for (const row of queuedWithDeliveredTs) {
    err('letter_queued_has_delivered_at', { letter_id: row.letter_id });
  }

  if (c.inboxEffective) {
    const missingJobs = c.db.all<{ letter_id: string }>(
      `SELECT l.letter_id FROM letters l
       WHERE l.status = 'queued'
         AND NOT EXISTS (
           SELECT 1 FROM scheduled_jobs j
           WHERE j.dedupe_key = 'letter_deliver:' || l.letter_id
             AND j.status = 'pending'
         )`,
    );
    for (const row of missingJobs) {
      err('letter_missing_deliver_job', { letter_id: row.letter_id });
    }
  }

  const overflowInbox = c.db.all<{ resident_id: string; cnt: number }>(
    'SELECT resident_id, COUNT(*) AS cnt FROM inbox_items GROUP BY resident_id HAVING COUNT(*) > ?',
    c.params.inboxMaxItems,
  );
  for (const row of overflowInbox) {
    err('inbox_max_items_exceeded', {
      resident_id: row.resident_id,
      count: Number(row.cnt),
      max: c.params.inboxMaxItems,
    });
  }
}

/** 注册 V2.4b 整点送信作业、重启补排与到场熟人照面钩子（无论开关是否开启，保证已入队信件可靠送达）。 */
export function installInbox(c: CityService): void {
  if (!c.inboxSchemaReady) return;

  c.jobHandlers.set('letter_deliver', (payload, _job, now) => {
    const letterId = typeof payload.letterId === 'string' ? payload.letterId : '';
    if (!letterId) return;
    deliverLetter(c, letterId, now);
  });

  c.hooks.arrivePlace.push((residentId, placeId, at) => {
    recordAcquaintanceMeet(c, residentId, placeId, at);
  });

  // 重启恢复时为所有仍处于 queued 且缺少待跑作业的信件补排 letter_deliver
  c.hooks.recover.push(() => {
    for (const row of c.db.all<{ letter_id: string; deliver_at: number }>(
      `SELECT l.letter_id, l.deliver_at FROM letters l
       WHERE l.status = 'queued'
         AND NOT EXISTS (
           SELECT 1 FROM scheduled_jobs j
           WHERE j.dedupe_key = 'letter_deliver:' || l.letter_id
             AND j.status = 'pending'
         )`,
    )) {
      c.schedule('letter_deliver', `letter_deliver:${row.letter_id}`, Number(row.deliver_at), {
        letterId: row.letter_id,
      });
    }
  });
}
