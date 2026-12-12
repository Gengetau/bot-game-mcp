/**
 * 晴空都律法 A3：官方签名市政公告（official_notices）与吊销链。
 *
 * 契约要点：
 *  - 开关 city.notices.enabled（须同时满足 schema v17）默认关；关着时管理接口返回 409 disabled，
 *    视图与 world_query 行为逐字节不变；
 *  - 只有管理员 HTTP 接口（issued_by='admin'）与引擎内部函数（issued_by='engine'）能签发或吊销公告，
 *    authority 固定为 'municipal'，绝不接受玩家写入；
 *  - 吊销支持携带 supersedes 新公告（或发布时携带 supersedes_id 触发级联吊销），在同一个 c.commit() 事务内
 *    原子提交/回滚，并按序同步写入 public_events 与 house_inbox（供小屋内核持久消费）；
 *  - official_notices 永不被 prune 作业清理；world_query what="notices" 列出有效公告与近 7 天吊销记录。
 */
import type { Row } from '../core/sqlite.js';
import { place, type Place } from './catalog.js';
import { CityError, cityBadRequest, cityConflict } from './errors.js';
import {
  formatEnforcementSummariesText,
  recentEnforcementSummaries,
  type PublicEnforcementSummary,
} from './enforcement.js';
import type { CityService } from './service.js';
import { appendHouseInbox } from './takeout.js';
import { OFFICIAL_NOTICE_FRAME_BAR, OFFICIAL_NOTICE_PREFIX } from './text-guard.js';

export const OFFICIAL_NOTICE_AUTHORITY = 'municipal' as const;

export const OFFICIAL_NOTICE_KINDS = [
  'law',
  'disaster',
  'fund_report',
  'rumor_correction',
  'enforcement',
  'civic_result',
] as const;

export type OfficialNoticeKind = (typeof OFFICIAL_NOTICE_KINDS)[number];
export type OfficialNoticeIssuer = 'admin' | 'engine';

export const OFFICIAL_NOTICE_KIND_LABELS: Record<OfficialNoticeKind, string> = {
  law: '律法',
  disaster: '防灾',
  fund_report: '财报',
  rumor_correction: '辟谣',
  enforcement: '执法',
  civic_result: '议事',
};

export const MAX_NOTICE_TITLE_CHARS = 40;
export const MAX_NOTICE_BODY_CHARS = 600;
export const MAX_REVOKE_REASON_CHARS = 200;
export const REVOKED_NOTICE_WINDOW_DAYS = 7;
export const REVOKED_NOTICE_WINDOW_MS = REVOKED_NOTICE_WINDOW_DAYS * 24 * 3600_000;

const SINGLE_LINE_BREAK_RE = /[\r\n\u2028\u2029\t]+/g;
const SINGLE_LINE_CTRL_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u0000-\u001f\u007f]/g;
const MULTILINE_CTRL_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u0000-\u0009\u000b-\u001f\u007f]/g;

interface OfficialNoticeRow {
  notice_id: string;
  kind: OfficialNoticeKind;
  title: string;
  body: string;
  authority: 'municipal';
  issued_by: OfficialNoticeIssuer;
  issued_at: number;
  revoked_at: number | null;
  supersedes_id: string | null;
  revoke_reason: string | null;
}

export interface OfficialNoticeBrief {
  notice_id: string;
  kind: OfficialNoticeKind;
  kind_label: string;
  title: string;
  authority: 'municipal';
  issued_at_ms: number;
}

export interface OfficialNoticeRef {
  notice_id: string;
  kind: OfficialNoticeKind;
  kind_label: string;
  title: string;
  body: string;
  authority: 'municipal';
  issued_at_ms: number;
}

export interface OfficialNoticeView {
  notice_id: string;
  kind: OfficialNoticeKind;
  kind_label: string;
  title: string;
  body: string;
  authority: 'municipal';
  issued_by: OfficialNoticeIssuer;
  issued_at_ms: number;
  revoked: boolean;
  revoked_at_ms: number | null;
  supersedes_id: string | null;
  superseded_by_id: string | null;
  superseded_by: OfficialNoticeRef | null;
  revoke_reason: string | null;
  status: 'active' | 'revoked';
  status_label: '有效' | '已作废';
}

export interface OfficialNoticeEventPayload {
  notice_id: string;
  kind: OfficialNoticeKind;
  kind_label: string;
  title: string;
  body: string;
  authority: 'municipal';
  issued_by: OfficialNoticeIssuer;
  issued_at_ms: number;
  revoked: boolean;
  revoked_at_ms: number | null;
  supersedes_id: string | null;
  superseded_by_id: string | null;
  superseded_by: OfficialNoticeRef | null;
  revoke_reason: string | null;
}

export interface IssueNoticeInput {
  kind: unknown;
  title: unknown;
  body: unknown;
  authority?: unknown;
  supersedes_id?: unknown;
  revoke_reason?: unknown;
}

export interface RevokeNoticeInput {
  reason?: unknown;
  revoke_reason?: unknown;
  supersedes?: unknown;
}

export interface IssueNoticeResult {
  notice: OfficialNoticeView;
  revoked_ancestors: OfficialNoticeView[];
}

export interface RevokeNoticeResult {
  revoked: OfficialNoticeView;
  notice?: OfficialNoticeView;
  superseded_by?: OfficialNoticeView;
}

export interface QueryNoticesResult {
  world_id: string;
  at_ms: number;
  authority: 'municipal';
  active: OfficialNoticeView[];
  revoked_recent: OfficialNoticeView[];
  active_count: number;
  revoked_recent_count: number;
  revoked_window_days: number;
  enforcement_summaries?: PublicEnforcementSummary[];
  enforcement_summaries_count?: number;
  text: string;
}

/** 是否挂载市政公告栏：公开的车站与广场（排除住宅区街口、栖光馆门前与隐藏节点）。 */
export function isNoticeBoardPlace(p: Place | undefined): boolean {
  if (!p || p.hidden) return false;
  if (p.houseDoor || p.residentialDistrict) return false;
  return p.type === 'station' || p.type === 'plaza';
}

function assertNoticesEnabled(c: CityService): void {
  if (!c.noticesEffective) {
    throw cityConflict('市政公告功能当前未开启。', 'disabled');
  }
}

function hasHouseInboxTable(c: CityService): boolean {
  return c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'house_inbox'") === 1;
}

function parseNoticeKind(raw: unknown): OfficialNoticeKind {
  if (typeof raw !== 'string' || !(OFFICIAL_NOTICE_KINDS as readonly string[]).includes(raw)) {
    throw cityBadRequest(
      `kind 必须是以下之一：${OFFICIAL_NOTICE_KINDS.join(' / ')}。`,
      'bad_notice_kind',
    );
  }
  return raw as OfficialNoticeKind;
}

function parseNoticeTitle(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest(`公告标题必须是字符串（1~${MAX_NOTICE_TITLE_CHARS} 字）。`, 'bad_notice_title');
  }
  const cleaned = raw
    .replace(SINGLE_LINE_BREAK_RE, ' ')
    .replace(SINGLE_LINE_CTRL_RE, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < 1 || len > MAX_NOTICE_TITLE_CHARS) {
    throw cityBadRequest(`公告标题长度须在 1~${MAX_NOTICE_TITLE_CHARS} 字之间。`, 'bad_notice_title');
  }
  return cleaned;
}

function parseNoticeBody(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw cityBadRequest(`公告正文必须是字符串（1~${MAX_NOTICE_BODY_CHARS} 字）。`, 'bad_notice_body');
  }
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(MULTILINE_CTRL_RE, '')
    .trim();
  const len = [...cleaned].length;
  if (len < 1 || len > MAX_NOTICE_BODY_CHARS) {
    throw cityBadRequest(`公告正文长度须在 1~${MAX_NOTICE_BODY_CHARS} 字之间。`, 'bad_notice_body');
  }
  return cleaned;
}

function assertAuthorityParam(raw: unknown): void {
  if (raw !== undefined && raw !== OFFICIAL_NOTICE_AUTHORITY) {
    throw cityBadRequest(`authority 固定为 "${OFFICIAL_NOTICE_AUTHORITY}"，不可篡改。`, 'bad_notice_authority');
  }
}

function parseOptionalSupersedesId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw cityBadRequest('supersedes_id 必须是字符串。', 'bad_supersedes_id');
  }
  const id = raw.trim();
  if (!id || id.length > 80) {
    throw cityBadRequest('supersedes_id 格式不合法。', 'bad_supersedes_id');
  }
  return id;
}

function parseOptionalRevokeReason(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw cityBadRequest(`revoke_reason 必须是字符串（最多 ${MAX_REVOKE_REASON_CHARS} 字）。`, 'bad_revoke_reason');
  }
  const cleaned = raw
    .replace(SINGLE_LINE_BREAK_RE, ' ')
    .replace(SINGLE_LINE_CTRL_RE, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (!cleaned) return null;
  if ([...cleaned].length > MAX_REVOKE_REASON_CHARS) {
    throw cityBadRequest(`吊销原因最多 ${MAX_REVOKE_REASON_CHARS} 字。`, 'bad_revoke_reason');
  }
  return cleaned;
}

function parseNoticeRow(row: Row): OfficialNoticeRow {
  return {
    notice_id: String(row.notice_id),
    kind: String(row.kind) as OfficialNoticeKind,
    title: String(row.title),
    body: String(row.body),
    authority: OFFICIAL_NOTICE_AUTHORITY,
    issued_by: String(row.issued_by) as OfficialNoticeIssuer,
    issued_at: Number(row.issued_at),
    revoked_at: row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
    supersedes_id: row.supersedes_id !== null && row.supersedes_id !== undefined ? String(row.supersedes_id) : null,
    revoke_reason: row.revoke_reason !== null && row.revoke_reason !== undefined ? String(row.revoke_reason) : null,
  };
}

function toNoticeRef(row: OfficialNoticeRow): OfficialNoticeRef {
  return {
    notice_id: row.notice_id,
    kind: row.kind,
    kind_label: OFFICIAL_NOTICE_KIND_LABELS[row.kind],
    title: row.title,
    body: row.body,
    authority: OFFICIAL_NOTICE_AUTHORITY,
    issued_at_ms: row.issued_at,
  };
}

function toNoticeView(row: OfficialNoticeRow, supersededBy: OfficialNoticeRow | null = null): OfficialNoticeView {
  const revoked = row.revoked_at !== null;
  return {
    notice_id: row.notice_id,
    kind: row.kind,
    kind_label: OFFICIAL_NOTICE_KIND_LABELS[row.kind],
    title: row.title,
    body: row.body,
    authority: OFFICIAL_NOTICE_AUTHORITY,
    issued_by: row.issued_by,
    issued_at_ms: row.issued_at,
    revoked,
    revoked_at_ms: row.revoked_at,
    supersedes_id: row.supersedes_id,
    superseded_by_id: supersededBy ? supersededBy.notice_id : null,
    superseded_by: supersededBy ? toNoticeRef(supersededBy) : null,
    revoke_reason: row.revoke_reason,
    status: revoked ? 'revoked' : 'active',
    status_label: revoked ? '已作废' : '有效',
  };
}

function getNoticeRow(c: CityService, noticeId: string): OfficialNoticeRow | null {
  const row = c.db.get<Row>('SELECT * FROM official_notices WHERE notice_id = ?', noticeId);
  return row ? parseNoticeRow(row) : null;
}

function getSupersedingRow(c: CityService, oldNoticeId: string): OfficialNoticeRow | null {
  const row = c.db.get<Row>('SELECT * FROM official_notices WHERE supersedes_id = ?', oldNoticeId);
  return row ? parseNoticeRow(row) : null;
}

/**
 * 在同一事务内把公告新增或吊销事件同步写入对外事件流：
 *  - public_events（供公开 SSE / readPublicEvents 客户端消费）；
 *  - house_inbox（供小屋内核通过 /city/bridge/v1/house-inbox 按序持久拉取，不写强绑 visit_id 的 bridge_outbox）。
 */
function emitNoticeEvent(
  c: CityService,
  row: OfficialNoticeRow,
  revoked: boolean,
  at: number,
  supersededBy: OfficialNoticeRow | null = null,
): void {
  const payload: OfficialNoticeEventPayload = {
    notice_id: row.notice_id,
    kind: row.kind,
    kind_label: OFFICIAL_NOTICE_KIND_LABELS[row.kind],
    title: row.title,
    body: row.body,
    authority: OFFICIAL_NOTICE_AUTHORITY,
    issued_by: row.issued_by,
    issued_at_ms: row.issued_at,
    revoked,
    revoked_at_ms: row.revoked_at,
    supersedes_id: row.supersedes_id,
    superseded_by_id: supersededBy ? supersededBy.notice_id : null,
    superseded_by: supersededBy ? toNoticeRef(supersededBy) : null,
    revoke_reason: row.revoke_reason,
  };
  const record = payload as unknown as Record<string, unknown>;
  c.emitPublic('official_notice', record, at);
  if (hasHouseInboxTable(c)) {
    appendHouseInbox(c, 'official_notice', record, at);
  }
}

/**
 * 签发官方签名市政公告核心函数（仅供管理员接口与引擎内部模块调用）。
 * 若提供 supersedes_id，会在同一事务内级联吊销目标公告及其尚未吊销的祖先，先发吊销事件再发新公告事件。
 */
export function issueOfficialNotice(
  c: CityService,
  input: IssueNoticeInput,
  issuedBy: OfficialNoticeIssuer,
  at: number = c.now(),
): IssueNoticeResult {
  assertNoticesEnabled(c);
  const kind = parseNoticeKind(input.kind);
  const title = parseNoticeTitle(input.title);
  const body = parseNoticeBody(input.body);
  assertAuthorityParam(input.authority);
  const supersedesId = parseOptionalSupersedesId(input.supersedes_id);
  const cascadeReason = parseOptionalRevokeReason(input.revoke_reason) ?? '已被新公告取代';
  const ts = Math.round(at);

  return c.commit(() => {
    c.assertRunning();
    assertNoticesEnabled(c);

    // 校验 supersedes_id 目标存在且尚未被其他公告取代，并收集链上仍有效的祖先
    const ancestorsToRevoke: OfficialNoticeRow[] = [];
    if (supersedesId !== null) {
      const target = getNoticeRow(c, supersedesId);
      if (!target) {
        throw new CityError('NOT_FOUND', '找不到要取代的旧公告。', 'no_such_notice');
      }
      const existingChild = getSupersedingRow(c, supersedesId);
      if (existingChild) {
        throw cityConflict('这条公告已经被另一条新公告取代，请基于最新公告继续修订。', 'already_superseded', {
          superseded_by_id: existingChild.notice_id,
        });
      }
      const visited = new Set<string>();
      let cur: OfficialNoticeRow | null = target;
      while (cur && !visited.has(cur.notice_id)) {
        visited.add(cur.notice_id);
        if (cur.revoked_at === null) {
          ancestorsToRevoke.push(cur);
        }
        cur = cur.supersedes_id ? getNoticeRow(c, cur.supersedes_id) : null;
      }
    }

    const noticeId = c.id('ntc');
    c.db.run(
      `INSERT INTO official_notices(
         notice_id, kind, title, body, authority, issued_by, issued_at, revoked_at, supersedes_id, revoke_reason
       ) VALUES (?,?,?,?,?,?,?,NULL,?,NULL)`,
      noticeId,
      kind,
      title,
      body,
      OFFICIAL_NOTICE_AUTHORITY,
      issuedBy,
      ts,
      supersedesId,
    );
    const createdRow = getNoticeRow(c, noticeId)!;

    const revokedViews: OfficialNoticeView[] = [];
    for (const anc of ancestorsToRevoke) {
      c.db.run(
        'UPDATE official_notices SET revoked_at = ?, revoke_reason = ? WHERE notice_id = ? AND revoked_at IS NULL',
        ts,
        cascadeReason,
        anc.notice_id,
      );
      const updatedAnc = getNoticeRow(c, anc.notice_id)!;
      const directSuccessor = anc.notice_id === supersedesId ? createdRow : getSupersedingRow(c, anc.notice_id);
      emitNoticeEvent(c, updatedAnc, true, ts, directSuccessor);
      revokedViews.push(toNoticeView(updatedAnc, directSuccessor));
    }

    emitNoticeEvent(c, createdRow, false, ts, null);
    return {
      notice: toNoticeView(createdRow, null),
      revoked_ancestors: revokedViews,
    };
  });
}

/** 引擎内部发公告入口（预留给天气 L0-L3 预警、执法公示、议事结果等引擎模块调用；issued_by 固定为 'engine'）。 */
export function issueEngineNotice(
  c: CityService,
  input: IssueNoticeInput,
  at: number = c.now(),
): OfficialNoticeView {
  return issueOfficialNotice(c, input, 'engine', at).notice;
}

/** 管理员 HTTP 接口发布公告入口（issued_by 固定为 'admin'，忽略客户端伪传的 issued_by）。 */
export function adminIssueNotice(
  c: CityService,
  body: Record<string, unknown>,
  at: number = c.now(),
): IssueNoticeResult {
  return issueOfficialNotice(
    c,
    {
      kind: body.kind,
      title: body.title,
      body: body.body,
      authority: body.authority,
      supersedes_id: body.supersedes_id,
      revoke_reason: body.revoke_reason,
    },
    'admin',
    at,
  );
}

function parseRevokeReasonFields(body: RevokeNoticeInput): string | null {
  const r1 = parseOptionalRevokeReason(body.reason);
  const r2 = parseOptionalRevokeReason(body.revoke_reason);
  if (r1 !== null && r2 !== null && r1 !== r2) {
    throw cityBadRequest('reason 与 revoke_reason 同时提供时内容必须一致。', 'bad_revoke_reason');
  }
  return r2 ?? r1;
}

interface ParsedSupersedesPayload {
  kind: OfficialNoticeKind | null;
  title: string;
  body: string;
}

function parseSupersedesObject(raw: unknown): ParsedSupersedesPayload | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw cityBadRequest('supersedes 必须是包含 title 与 body 的对象。', 'bad_supersedes');
  }
  const rec = raw as Record<string, unknown>;
  assertAuthorityParam(rec.authority);
  const kind = rec.kind === undefined || rec.kind === null ? null : parseNoticeKind(rec.kind);
  const title = parseNoticeTitle(rec.title);
  const body = parseNoticeBody(rec.body);
  return { kind, title, body };
}

/**
 * 吊销指定市政公告，可选在同一事务内签发替代新公告（supersedes）。
 * 若任何校验或约束失败，整笔事务原子回滚，不会留下半吊销状态或孤立事件。
 */
export function revokeOfficialNotice(
  c: CityService,
  rawNoticeId: unknown,
  input: RevokeNoticeInput,
  actor: OfficialNoticeIssuer,
  at: number = c.now(),
): RevokeNoticeResult {
  assertNoticesEnabled(c);
  const noticeId = typeof rawNoticeId === 'string' ? rawNoticeId.trim() : '';
  if (!noticeId || noticeId.length > 80) {
    throw cityBadRequest('notice_id 格式不合法。', 'bad_notice_id');
  }
  const reason = parseRevokeReasonFields(input);
  const supersedes = parseSupersedesObject(input.supersedes);
  const ts = Math.round(at);

  return c.commit(() => {
    c.assertRunning();
    assertNoticesEnabled(c);

    const existing = getNoticeRow(c, noticeId);
    if (!existing) {
      throw new CityError('NOT_FOUND', '找不到这条市政公告。', 'no_such_notice');
    }
    if (existing.revoked_at !== null) {
      throw cityConflict('这条市政公告已经被吊销，无需重复操作。', 'notice_already_revoked', {
        revoked_at_ms: existing.revoked_at,
      });
    }

    let createdRow: OfficialNoticeRow | null = null;
    if (supersedes) {
      const alreadyChild = getSupersedingRow(c, noticeId);
      if (alreadyChild) {
        throw cityConflict('这条公告已经被另一条新公告取代。', 'already_superseded', {
          superseded_by_id: alreadyChild.notice_id,
        });
      }
      const nextKind = supersedes.kind ?? existing.kind;
      const newId = c.id('ntc');
      c.db.run(
        `INSERT INTO official_notices(
           notice_id, kind, title, body, authority, issued_by, issued_at, revoked_at, supersedes_id, revoke_reason
         ) VALUES (?,?,?,?,?,?,?,NULL,?,NULL)`,
        newId,
        nextKind,
        supersedes.title,
        supersedes.body,
        OFFICIAL_NOTICE_AUTHORITY,
        actor,
        ts,
        noticeId,
      );
      createdRow = getNoticeRow(c, newId)!;
    }

    c.db.run(
      'UPDATE official_notices SET revoked_at = ?, revoke_reason = ? WHERE notice_id = ? AND revoked_at IS NULL',
      ts,
      reason,
      noticeId,
    );
    const revokedRow = getNoticeRow(c, noticeId)!;
    const successorRow = createdRow ?? getSupersedingRow(c, noticeId);

    // 先发吊销事件（携带替代新公告引用），再发新公告发布事件，方便内核按序作废旧记忆并登记新公告
    emitNoticeEvent(c, revokedRow, true, ts, successorRow);
    if (createdRow) {
      emitNoticeEvent(c, createdRow, false, ts, null);
    }

    const revokedView = toNoticeView(revokedRow, successorRow);
    const createdView = createdRow ? toNoticeView(createdRow, null) : undefined;
    return {
      revoked: revokedView,
      ...(createdView ? { notice: createdView, superseded_by: createdView } : {}),
    };
  });
}

/** 引擎内部吊销公告入口（actor 固定为 'engine'）。 */
export function revokeEngineNotice(
  c: CityService,
  noticeId: string,
  input: RevokeNoticeInput = {},
  at: number = c.now(),
): RevokeNoticeResult {
  return revokeOfficialNotice(c, noticeId, input, 'engine', at);
}

/** 管理员 HTTP 接口吊销公告入口（actor 固定为 'admin'）。 */
export function adminRevokeNotice(
  c: CityService,
  noticeId: string,
  body: Record<string, unknown>,
  at: number = c.now(),
): RevokeNoticeResult {
  return revokeOfficialNotice(
    c,
    noticeId,
    {
      reason: body.reason,
      revoke_reason: body.revoke_reason,
      supersedes: body.supersedes,
    },
    'admin',
    at,
  );
}

/** 管理员查询公告列表（GET /city/api/admin/notices）。 */
export function adminListNotices(
  c: CityService,
  opts: { status?: 'active' | 'revoked' | 'all'; kind?: unknown; limit?: number } = {},
): { ok: true; notices: OfficialNoticeView[]; total: number } {
  assertNoticesEnabled(c);
  const status = opts.status === 'active' || opts.status === 'revoked' ? opts.status : 'all';
  const kind = opts.kind !== undefined && opts.kind !== '' ? parseNoticeKind(opts.kind) : null;
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));

  const where: string[] = [];
  const params: string[] = [];
  if (status === 'active') where.push('revoked_at IS NULL');
  else if (status === 'revoked') where.push('revoked_at IS NOT NULL');
  if (kind) {
    where.push('kind = ?');
    params.push(kind);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const total = c.db.scalar(`SELECT COUNT(*) FROM official_notices ${whereSql}`, ...params);
  const rows = c.db
    .all<Row>(`SELECT * FROM official_notices ${whereSql} ORDER BY issued_at DESC, notice_id DESC LIMIT ?`, ...params, limit)
    .map(parseNoticeRow);
  const notices = rows.map((row) => toNoticeView(row, getSupersedingRow(c, row.notice_id)));
  return { ok: true, notices, total };
}

/** 车站/广场场景视图投影：返回最近 1-2 条有效公告标题与有效总数（关开关或非车站/广场返回空）。 */
export function activeNoticesForPlace(
  c: CityService,
  placeId: string,
  limit = 2,
): { notices: OfficialNoticeBrief[]; total: number } {
  if (!c.noticesEffective || limit <= 0) return { notices: [], total: 0 };
  if (!isNoticeBoardPlace(place(placeId))) return { notices: [], total: 0 };
  const total = c.db.scalar('SELECT COUNT(*) FROM official_notices WHERE revoked_at IS NULL');
  if (total === 0) return { notices: [], total: 0 };
  const rows = c.db
    .all<Row>(
      'SELECT notice_id, kind, title, issued_at FROM official_notices WHERE revoked_at IS NULL ORDER BY issued_at DESC, notice_id DESC LIMIT ?',
      Math.max(1, Math.min(2, Math.floor(limit))),
    )
    .map((row): OfficialNoticeBrief => {
      const kind = String(row.kind) as OfficialNoticeKind;
      return {
        notice_id: String(row.notice_id),
        kind,
        kind_label: OFFICIAL_NOTICE_KIND_LABELS[kind],
        title: String(row.title),
        authority: OFFICIAL_NOTICE_AUTHORITY,
        issued_at_ms: Number(row.issued_at),
      };
    });
  return { notices: rows, total };
}

/** 将有效公告与近 7 天吊销记录渲染为带专属官方框的纯文本（供 world_query what="notices" 复用）。 */
export function formatNoticesText(active: OfficialNoticeView[], revokedRecent: OfficialNoticeView[]): string {
  const lines: string[] = [OFFICIAL_NOTICE_PREFIX];
  if (active.length === 0) {
    lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR} 当前暂无有效市政公告。`);
  } else {
    for (const n of active) {
      const supNote = n.supersedes_id ? `（取代 ${n.supersedes_id}）` : '';
      lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR} [有效][${n.kind_label}] ${n.title}（${n.notice_id}）${supNote}`);
      for (const bodyLine of n.body.split('\n')) {
        lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR}   ${bodyLine}`);
      }
    }
  }
  if (revokedRecent.length > 0) {
    lines.push(`${OFFICIAL_NOTICE_PREFIX}（近 ${REVOKED_NOTICE_WINDOW_DAYS} 天已作废）`);
    for (const r of revokedRecent) {
      const reasonText = r.revoke_reason ? ` 原因：${r.revoke_reason}` : '';
      const supText = r.superseded_by
        ? ` → 已由 ${r.superseded_by.notice_id}「${r.superseded_by.title}」取代`
        : '';
      lines.push(`  ${OFFICIAL_NOTICE_FRAME_BAR} [已作废][${r.kind_label}] ${r.title}（${r.notice_id}）${reasonText}${supText}`);
    }
  }
  return lines.join('\n');
}

/** world_query what="notices"：公开只读列出有效市政公告与近 7 天吊销记录（已作废，附 supersedes 替代信息）。 */
export function queryOfficialNotices(
  c: CityService,
  opts: { kind?: unknown; limit?: number } = {},
  now: number = c.now(),
): QueryNoticesResult {
  assertNoticesEnabled(c);
  const kind = opts.kind !== undefined && opts.kind !== null && opts.kind !== '' ? parseNoticeKind(opts.kind) : null;
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 20)));
  const cutoff = Math.round(now) - REVOKED_NOTICE_WINDOW_MS;

  const activeWhere = kind ? 'WHERE revoked_at IS NULL AND kind = ?' : 'WHERE revoked_at IS NULL';
  const activeParams = kind ? [kind] : [];
  const activeCount = c.db.scalar(`SELECT COUNT(*) FROM official_notices ${activeWhere}`, ...activeParams);
  const activeRows = c.db
    .all<Row>(
      `SELECT * FROM official_notices ${activeWhere} ORDER BY issued_at DESC, notice_id DESC LIMIT ?`,
      ...activeParams,
      limit,
    )
    .map(parseNoticeRow);

  const revokedWhere = kind
    ? 'WHERE revoked_at IS NOT NULL AND revoked_at >= ? AND kind = ?'
    : 'WHERE revoked_at IS NOT NULL AND revoked_at >= ?';
  const revokedParams = kind ? [cutoff, kind] : [cutoff];
  const revokedCount = c.db.scalar(`SELECT COUNT(*) FROM official_notices ${revokedWhere}`, ...revokedParams);
  const revokedRows = c.db
    .all<Row>(
      `SELECT * FROM official_notices ${revokedWhere} ORDER BY revoked_at DESC, notice_id DESC LIMIT ?`,
      ...revokedParams,
      limit,
    )
    .map(parseNoticeRow);

  const active = activeRows.map((row) => toNoticeView(row, null));
  const revokedRecent = revokedRows.map((row) => toNoticeView(row, getSupersedingRow(c, row.notice_id)));

  const includeEnforcement =
    c.enforcementSchemaReady &&
    (c.lawEffective || c.autoEnforceEffective) &&
    (kind === null || kind === 'enforcement');
  const enforcementSummaries = includeEnforcement ? recentEnforcementSummaries(c, { limit }, now) : undefined;
  const baseText = formatNoticesText(active, revokedRecent);
  const fullText =
    enforcementSummaries && enforcementSummaries.length > 0
      ? `${baseText}\n${formatEnforcementSummariesText(enforcementSummaries)}`
      : baseText;

  return {
    world_id: c.worldId,
    at_ms: Math.round(now),
    authority: OFFICIAL_NOTICE_AUTHORITY,
    active,
    revoked_recent: revokedRecent,
    active_count: activeCount,
    revoked_recent_count: revokedCount,
    revoked_window_days: REVOKED_NOTICE_WINDOW_DAYS,
    ...(enforcementSummaries !== undefined
      ? {
          enforcement_summaries: enforcementSummaries,
          enforcement_summaries_count: enforcementSummaries.length,
        }
      : {}),
    text: fullText,
  };
}

/** 仅开启律法开关、未开启市政公告开关时，world_query what="notices" 仍可用官方公告框返回近 7 天脱敏执法摘要。 */
export function queryEnforcementNoticesOnly(
  c: CityService,
  opts: { limit?: number } = {},
  now: number = c.now(),
): QueryNoticesResult {
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 20)));
  const enforcementSummaries = recentEnforcementSummaries(c, { limit }, now);
  return {
    world_id: c.worldId,
    at_ms: Math.round(now),
    authority: OFFICIAL_NOTICE_AUTHORITY,
    active: [],
    revoked_recent: [],
    active_count: 0,
    revoked_recent_count: 0,
    revoked_window_days: REVOKED_NOTICE_WINDOW_DAYS,
    enforcement_summaries: enforcementSummaries,
    enforcement_summaries_count: enforcementSummaries.length,
    text: formatEnforcementSummariesText(enforcementSummaries),
  };
}
