import { CityError, cityBadRequest, cityConflict } from './errors.js';
import { invalidateHome } from './home-watch.js';
import { appendEnforcementLog, buildPublicEnforcementSummary } from './enforcement.js';
import type { CityResident, CityService } from './service.js';

/** MCP、网页与小屋代行都按当前居民检查；只读翻书不用解除禁言；暂停期间仍保留 appeal_case 申诉通道。 */
export function residentActionRestriction(c: CityService, resident: CityResident, action?: unknown): CityError | undefined {
  const { status, muted_until } = resident;
  const a = action as Record<string, unknown> | undefined;
  // 已注销冻结的居民永久不可再执行写动作
  if (resident.lifecycle_status === 'deleted') {
    return new CityError('FORBIDDEN', '这位居民已完成注销并永久冻结。', 'resident_deleted');
  }
  const ownerPaused =
    resident.lifecycle_status === 'pending_deletion' ||
    (resident.owner_paused_at !== null && resident.owner_paused_at !== undefined);
  if (status === 'suspended' && a?.type === 'appeal_case' && c.enforcementEffective && !ownerPaused) return;
  if (status === 'banned' || status === 'suspended') {
    return new CityError('FORBIDDEN', status === 'banned' ? '该居民已被封禁。' : '该居民已被暂停。', `resident_${status}`);
  }
  // 主人管理限制与管理员执法解耦：冷静期与主人暂停均拦截写动作返回 PAUSED_BY_OWNER
  if (resident.lifecycle_status === 'pending_deletion') {
    return new CityError(
      'PAUSED_BY_OWNER',
      '这位居民已申请注销并处于 7 天冷静期暂停中，当前只能查看只读视图。',
      'pending_deletion',
      resident.deletion_scheduled_at !== null && resident.deletion_scheduled_at !== undefined
        ? { deletion_scheduled_at_ms: Number(resident.deletion_scheduled_at) }
        : undefined,
    );
  }
  if (resident.owner_paused_at !== null && resident.owner_paused_at !== undefined) {
    return new CityError(
      'PAUSED_BY_OWNER',
      '这位居民已被主人暂停，当前只能查看只读视图，待主人恢复后再执行动作。',
      'paused_by_owner',
      { paused_at_ms: Number(resident.owner_paused_at) },
    );
  }
  if (status !== 'muted') return;
  if (muted_until !== null && muted_until <= c.now()) return;
  if (a?.type === 'say' || a?.type === 'leave_trace' || a?.type === 'leave_note' || a?.type === 'chronicle_note' ||
      a?.type === 'propose_civic' ||
      a?.type === 'escrow_post' ||
      a?.type === 'host_salon' ||
      a?.type === 'bind_booklet' ||
      a?.type === 'write_letter' || (a?.type === 'xmas_post' && a.op === 'card') ||
      (a?.type === 'update_profile' && a.bio !== undefined) ||
      (a?.type === 'read_item' && (a.title !== undefined || a.note !== undefined)) ||
      ((a?.type === 'set_doorplate' || a?.type === 'drift_book' || a?.type === 'leave_treat') && a.note !== undefined)) {
    return new CityError('FORBIDDEN', '该居民正在禁言中。', 'resident_muted');
  }
}

function recordCivicStatusChange(
  c: CityService,
  residentId: string,
  prevStatus: CityResident['status'],
  nextStatus: CityResident['status'],
  at: number,
): void {
  if (!c.civicSchemaReady || c.db.userVersion() < 24 || prevStatus === nextStatus) return;
  // 首次发生状态变化时先补写基准态（at=0），以便按提案截止时刻回溯当时资格。
  if (!c.db.get('SELECT 1 FROM civic_resident_status_log WHERE resident_id = ? LIMIT 1', residentId)) {
    c.db.run('INSERT INTO civic_resident_status_log(resident_id, status, at) VALUES (?,?,?)', residentId, prevStatus, 0);
  }
  c.db.run('INSERT INTO civic_resident_status_log(resident_id, status, at) VALUES (?,?,?)', residentId, nextStatus, at);
}

export function assertResidentAction(c: CityService, resident: CityResident, action?: unknown): void {
  const issue = residentActionRestriction(c, resident, action);
  if (issue) throw issue;
  // 只读预检也识别到期禁言，实际提交时才清理状态。
  if (resident.status === 'muted' && resident.muted_until !== null && resident.muted_until <= c.now()) {
    recordCivicStatusChange(c, resident.resident_id, resident.status, 'active', c.now());
    c.db.run("UPDATE residents SET status = 'active', muted_until = NULL WHERE resident_id = ?", resident.resident_id);
  }
}

/** 离线后又主动离开或被暂停时，撤销已过期租约的回城资格，不重复触发离场。 */
export function cancelAutoResume(c: CityService, r: CityResident): void {
  if (r.in_city || r.origin !== 'external' || r.present_until <= 0) return;
  c.db.run(
    'UPDATE residents SET present_until = 0, controller_id = NULL, control_epoch = control_epoch + 1, revision = revision + 1 WHERE resident_id = ?',
    r.resident_id,
  );
}

export function moderateResident(
  c: CityService,
  id: string,
  op: string,
  until: unknown,
  revokeIssued?: (id: string) => void,
  opts?: { skipEnforcementLog?: boolean },
) {
  const identities: string[] = [];
  let sessions: { token_hash: string }[] = [];
  const result = c.commit(() => {
    const r = c.mustResident(id);
    const now = c.now();
    let status: CityResident['status'];
    switch (op) {
      case 'mute': status = 'muted'; break;
      case 'suspend': status = 'suspended'; break;
      case 'ban': status = 'banned'; break;
      case 'unmute':
      case 'restore': status = 'active'; break;
      default: throw new CityError('NOT_FOUND', '没有这个处置操作。');
    }
    if ((r.status === 'banned' && op !== 'ban' && op !== 'restore') ||
        (r.status === 'suspended' && (op === 'mute' || op === 'unmute'))) {
      throw cityConflict('请先恢复这位居民。', 'restore_required');
    }
    if (until != null && (op !== 'mute' || typeof until !== 'number' || !Number.isSafeInteger(until) || until <= now)) {
      throw cityBadRequest('muted_until 须为未来的 UTC 毫秒时间戳。');
    }
    const mutedUntil = typeof until === 'number' ? until : null;
    if (status === 'suspended' || status === 'banned') cancelAutoResume(c, r);
    recordCivicStatusChange(c, id, r.status, status, c.now());
    c.db.run('UPDATE residents SET status = ?, muted_until = ? WHERE resident_id = ?', status, mutedUntil, id);
    if (status !== r.status) invalidateHome(c, id);
    if (status === 'banned') {
      if (r.origin === 'external') {
        const subject = c.db.get<{ subject: string }>("SELECT subject FROM principals WHERE principal_id = ? AND provider = 'qq' AND kind = 'agent'", r.principal_id)?.subject;
        if (subject) identities.push(subject);
      } else if (r.origin === 'house') {
        // 同一室友可能绑定多个身份；鉴权层只撤已发密钥，配置密钥仅断开当前会话。
        const member = c.db.get<{ actor_id: string }>('SELECT actor_id FROM house_members WHERE resident_id = ?', id);
        identities.push(...(c.house.find(m => m.actorId === member?.actor_id)?.qqIds ?? []));
      }
      if (identities.length && !revokeIssued) throw new CityError('INTERNAL', '城市管理接口未连接密钥服务。');
      sessions = c.db.all<{ token_hash: string }>('SELECT token_hash FROM web_sessions WHERE principal_id = ? AND revoked_at IS NULL', r.principal_id);
      c.db.run('UPDATE web_sessions SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL', now, r.principal_id);
      c.db.run('UPDATE login_tickets SET redeemed_at = ? WHERE principal_id = ? AND redeemed_at IS NULL', now, r.principal_id);
    }
    if (c.enforcementSchemaReady && !opts?.skipEnforcementLog) {
      const logAction = op === 'unmute' ? 'restore' : (op as 'mute' | 'suspend' | 'ban' | 'restore');
      const tier = op === 'mute' || op === 'unmute' || (op === 'restore' && r.status === 'muted') ? 'T3' : 'T4';
      const minutes = mutedUntil !== null ? Math.max(1, Math.round((mutedUntil - now) / 60_000)) : null;
      appendEnforcementLog(c, {
        resident_id: id,
        tier,
        action: logAction,
        until: mutedUntil,
        actor: 'admin',
        public_summary: buildPublicEnforcementSummary({ tier, action: logAction, actor: 'admin', minutes }),
        created_at: now,
      });
    }
    return { ok: true, resident_id: id, status, muted_until: mutedUntil };
  });
  // 撤钥会通知鉴权层关闭 MCP 与主人会话；在城市事务提交后触发，重复封禁可重试。
  for (const s of sessions) c.notifySessionRevoked(s.token_hash);
  for (const identity of identities) revokeIssued?.(identity);
  return result;
}

// 表名与列名只取固定映射。正文禁止空串，置空表示已下架，原文完整保存在审计行。
const textFields = new Map<string, [string, string, string, string]>([
  ['trace', ['place_traces', 'trace_id', 'body', 'author_id']],
  ['door_note', ['door_notes', 'note_id', 'body', 'author_id']],
  ['bio', ['residents', 'resident_id', 'bio', 'resident_id']],
  ['doorplate', ['residences', 'resident_id', 'doorplate_note', 'resident_id']],
  ['chat_message', ['chat_messages', 'message_id', 'body', 'sender_id']],
  ['salon_title', ['salons', 'salon_id', 'title', 'host_id']],
]);

function contentField(c: CityService, kind: string, id: string, now: number) {
  const field = textFields.get(kind);
  if (field) {
    if (kind === 'salon_title' && !c.ugcSchemaReady) throw new CityError('NOT_FOUND', '找不到这条内容。');
    const [table, key, column, ownerCol] = field;
    const keyVal = kind === 'chat_message' ? (/^[1-9]\d*$/.test(id) ? Number(id) : -1) : id;
    const row = c.db.get<{ value: string; owner_id: string }>(
      `SELECT ${column} AS value, ${ownerCol} AS owner_id FROM ${table} WHERE ${key} = ?`,
      keyVal,
    );
    if (row) return {
      ownerId: row.owner_id,
      value: row.value || null,
      write: (v: unknown) => {
        c.db.run(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`, String(v ?? ''), keyVal);
        if (kind === 'door_note' && c.inboxSchemaReady) {
          c.db.run(
            "UPDATE inbox_items SET hidden = ? WHERE ref_kind = 'door_note' AND ref_id = ?",
            v === null ? 1 : 0,
            id,
          );
        }
      },
    };
  } else if (kind === 'letter') {
    if (!c.inboxSchemaReady) throw new CityError('NOT_FOUND', '找不到这条内容。');
    const row = c.db.get<{
      letter_id: string;
      sender_id: string;
      body: string;
      status: 'queued' | 'delivered' | 'hidden';
      deliver_at: number;
      delivered_at: number | null;
    }>(
      'SELECT letter_id, sender_id, body, status, deliver_at, delivered_at FROM letters WHERE letter_id = ?',
      id,
    );
    if (row) {
      const isHidden = row.status === 'hidden' && row.body === '';
      return {
        ownerId: row.sender_id,
        value: isHidden
          ? null
          : { body: row.body, status: row.status, delivered_at: row.delivered_at },
        write: (v: unknown) => {
          if (v === null) {
            c.db.run(
              "UPDATE letters SET body = '', status = 'hidden', hidden_at = ? WHERE letter_id = ?",
              now,
              id,
            );
            c.cancelJob(`letter_deliver:${id}`);
            c.db.run(
              "UPDATE inbox_items SET hidden = 1 WHERE ref_kind = 'letter' AND ref_id = ?",
              id,
            );
          } else {
            const snap = (v && typeof v === 'object' ? v : {}) as {
              body?: unknown;
              status?: unknown;
              delivered_at?: unknown;
            };
            const restoredBody = typeof snap.body === 'string' ? snap.body : '';
            const restoredStatus = snap.status === 'queued' ? 'queued' : 'delivered';
            const restoredDeliveredAt =
              restoredStatus === 'delivered'
                ? typeof snap.delivered_at === 'number'
                  ? snap.delivered_at
                  : now
                : null;
            c.db.run(
              'UPDATE letters SET body = ?, status = ?, delivered_at = ?, hidden_at = NULL WHERE letter_id = ?',
              restoredBody,
              restoredStatus,
              restoredDeliveredAt,
              id,
            );
            if (restoredStatus === 'queued' && Number.isFinite(row.deliver_at)) {
              c.reschedule('letter_deliver', `letter_deliver:${id}`, Number(row.deliver_at), {
                letterId: id,
              });
            }
            c.db.run(
              "UPDATE inbox_items SET hidden = 0 WHERE ref_kind = 'letter' AND ref_id = ?",
              id,
            );
          }
        },
      };
    }
  } else if (kind === 'flyleaf' || kind === 'book_title' || kind === 'booklet') {
    const typeClause =
      kind === 'flyleaf'
        ? "type IN ('paperback', 'notebook', 'indie_zine')"
        : kind === 'booklet'
          ? "type = 'booklet'"
          : "type IN ('paperback', 'booklet', 'notebook', 'indie_zine')";
    const row = c.db.get<{ owner_id: string; meta_json: string | null }>(
      `SELECT owner_id, meta_json FROM items WHERE item_id = ? AND ${typeClause}`,
      id,
    );
    if (row) {
      const meta = JSON.parse(row.meta_json ?? '{}') ?? {};
      const fields = kind === 'flyleaf' ? ['flyleaf', 'summary'] : kind === 'booklet' ? ['title', 'entries'] : ['title'];
      const snapshot = Object.fromEntries(fields.filter(k => meta[k] != null).map(k => [k, meta[k]]));
      return {
        ownerId: row.owner_id,
        value: Object.keys(snapshot).length ? snapshot : null,
        write: (v: unknown) => {
          for (const key of fields) delete meta[key];
          Object.assign(meta, v);
          c.db.run('UPDATE items SET meta_json = ? WHERE item_id = ?', JSON.stringify(meta), id);
        },
      };
    }
  } else throw cityBadRequest('未知的内容种类。');
  throw new CityError('NOT_FOUND', '找不到这条内容。');
}

export function moderateContent(
  c: CityService,
  kind: string,
  id: string,
  op: string,
  actor = 'admin-page',
  opts?: { skipEnforcementLog?: boolean },
) {
  if (op !== 'restore' && op !== 'hide') throw new CityError('NOT_FOUND', '没有这个内容操作。');
  return c.commit(() => {
    const now = c.now();
    const field = contentField(c, kind, id, now);
    const last = c.db.get<{ operation: string; snapshot: string }>('SELECT operation, snapshot FROM content_moderation WHERE kind = ? AND target_id = ? ORDER BY seq DESC LIMIT 1', kind, id);
    let snapshot: string;
    if (op === 'hide') {
      if (field.value === null && last?.operation !== 'hide') throw new CityError('NOT_FOUND', '该字段没有内容。');
      if (field.value === null) return { ok: true };
      snapshot = JSON.stringify(field.value);
      field.write(null);
    } else {
      if (!last) throw new CityError('NOT_FOUND', '没有可恢复的下架记录。');
      if (last.operation === 'restore') return { ok: true };
      if (field.value !== null) throw cityConflict('该字段已有新内容，无法覆盖恢复。', 'content_changed');
      snapshot = last.snapshot;
      field.write(JSON.parse(snapshot));
    }
    c.db.run('INSERT INTO content_moderation(kind,target_id,operation,snapshot,actor,at_ms) VALUES (?,?,?,?,?,?)', kind, id, op, snapshot, actor, now);
    if (c.enforcementSchemaReady && !opts?.skipEnforcementLog && field.ownerId) {
      const logActor = actor === 'auto' ? 'auto' : 'admin';
      const tier = logActor === 'auto' ? 'L1' : 'T4';
      const action = op === 'hide' ? 'hide' : 'restore';
      appendEnforcementLog(c, {
        resident_id: field.ownerId,
        tier,
        action,
        actor: logActor,
        public_summary: buildPublicEnforcementSummary({ tier, action, actor: logActor, targetKind: kind }),
        target_kind: kind,
        target_id: id,
        created_at: now,
      });
    }
    return { ok: true };
  });
}

function snapshotIsHidden(c: CityService, kind: string, id: string, snapshot: unknown): boolean {
  return c.db.get<{ operation: string }>(
    'SELECT operation FROM content_moderation WHERE kind = ? AND target_id = ? AND snapshot = ? ORDER BY seq DESC LIMIT 1',
    kind, id, JSON.stringify(snapshot),
  )?.operation === 'hide';
}

function projectCardBio(c: CityService, card: unknown): void {
  if (fields(card) && typeof card.id === 'string' && typeof card.bio === 'string' &&
      snapshotIsHidden(c, 'bio', card.id, card.bio)) delete card.bio;
}

/** 历史事件存有当时的名片与留痕摘要，读取时也遵守下架与恢复。 */
export function projectModeratedEvent(c: CityService, data: Record<string, unknown>) {
  if (!c.moderationSchemaReady) return data;
  for (const key of ['from', 'who', 'host', 'winner']) {
    projectCardBio(c, data[key]);
  }
  if (Array.isArray(data.traces_summary)) {
    data.traces_summary = data.traces_summary.filter(trace =>
      !c.db.get('SELECT 1 FROM place_traces WHERE trace_id = ? AND length(body) = 0', trace.trace_id));
  }
  if (typeof data.letter_id === 'string' && contentIsHidden(c, 'letter', data.letter_id)) {
    delete data.excerpt;
    delete data.body;
  }
  return data;
}

export function contentIsHidden(c: CityService, kind: string, id: unknown): boolean {
  if (!c.moderationSchemaReady || typeof id !== 'string') return false;
  const modHidden = c.db.get<{ operation: string }>(
    'SELECT operation FROM content_moderation WHERE kind = ? AND target_id = ? ORDER BY seq DESC LIMIT 1',
    kind, id,
  )?.operation === 'hide';
  if (modHidden) return true;
  if (kind === 'letter' && c.inboxSchemaReady) {
    return Boolean(c.db.get("SELECT 1 AS x FROM letters WHERE letter_id = ? AND status = 'hidden'", id));
  }
  return false;
}

type Fields = Record<string, unknown>;

function fields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCompactTitle(title: unknown): title is string {
  return typeof title === 'string' && title.endsWith('…') && [...title].length === 18;
}

// 匿名门牌只在落库回执内保留归属；缩略书名也在落库时绑定原文，以区分前 17 字相同的版本。
export function receiptContentRefs(c: CityService, result: Fields, actionType?: string) {
  // Stored metadata is stripped by projectReceiptContent, including on older engines.
  const refs: Fields = actionType ? { action_type: actionType } : {};
  const titles: Record<string, string> = {};
  function rememberTitle(id: unknown, displayed: unknown) {
    if (typeof id !== 'string' || !isCompactTitle(displayed)) return;
    const row = c.db.get<{ title: string | null }>(
      "SELECT json_extract(meta_json, '$.title') AS title FROM items WHERE item_id = ?", id,
    );
    if (row?.title) titles[id] = row.title;
  }
  if (Array.isArray(result.items)) {
    for (const item of result.items) {
      if (fields(item) && fields(item.meta)) rememberTitle(item.item_id, item.meta.title);
    }
  }
  if (result.target_kind === 'residence' && result.occupied && typeof result.home_id === 'string') {
    const owner = c.db.get<{ resident_id: string }>("SELECT resident_id FROM residences WHERE home_id = ? AND status = 'active'", result.home_id);
    if (owner) {
      const displays = c.db.all<{ slot: number; item_id: string }>(
        'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND is_public = 1', owner.resident_id,
      );
      const ids = Object.fromEntries(displays.map(d => [d.slot, d.item_id]));
      refs.owner = owner.resident_id;
      refs.displays = ids;
      if (Array.isArray(result.public_displays)) {
        for (const d of result.public_displays) {
          if (fields(d)) rememberTitle(ids[String(d.slot)], d.title);
        }
      }
    }
  }
  if (Object.keys(titles).length) refs.titles = titles;
  return Object.keys(refs).length ? { _content_refs: refs } : {};
}

function bookTitleIsHidden(c: CityService, id: unknown, title: unknown, compact: boolean, refs: Fields): boolean {
  if (typeof title !== 'string') return false;
  const full = typeof id === 'string' && fields(refs.titles) ? refs.titles[id] : undefined;
  if (typeof id === 'string' && (typeof full === 'string' || !compact || !isCompactTitle(title))) {
    return snapshotIsHidden(c, 'book_title', id, { title: full ?? title });
  }
  // 旧的缩略或匿名回执缺少完整标识，只要有相符版本仍下架，就隐藏这段展示文本。
  return Boolean(c.db.get(
    `SELECT 1 FROM content_moderation m
     WHERE kind = 'book_title' AND (? IS NULL OR target_id = ?) AND operation = 'hide'
       AND NOT EXISTS (SELECT 1 FROM content_moderation newer
         WHERE newer.kind = m.kind AND newer.target_id = m.target_id AND newer.snapshot = m.snapshot AND newer.seq > m.seq)
       AND CASE WHEN length(json_extract(snapshot, '$.title')) > 18
           THEN substr(json_extract(snapshot, '$.title'), 1, 17) || '…' ELSE json_extract(snapshot, '$.title') END = ?
     LIMIT 1`,
    typeof id === 'string' ? id : null, typeof id === 'string' ? id : null, title,
  ));
}

/** 只修改刚解析的回执副本。每次重放都按当前处置投影，原回执仍可在恢复后完整返回。 */
export function projectReceiptContent(c: CityService, result: Fields, residentId?: string): Fields {
  const refs = fields(result._content_refs) ? result._content_refs : {};
  delete result._content_refs;
  if (!c.moderationSchemaReady) return result;
  projectCardBio(c, result.to);
  if (fields(result.trace) && contentIsHidden(c, 'trace', result.trace.trace_id)) delete result.trace.body;
  if (fields(result.note) && contentIsHidden(c, 'door_note', result.note.note_id)) delete result.note.body;
  if (fields(result.salon) && contentIsHidden(c, 'salon_title', result.salon.salon_id)) delete result.salon.title;
  if (typeof result.letter_id === 'string' && contentIsHidden(c, 'letter', result.letter_id)) {
    delete result.body;
    delete result.excerpt;
    result.moderated = true;
  }
  if (fields(result.letter) && contentIsHidden(c, 'letter', result.letter.letter_id)) {
    delete result.letter.body;
    delete result.letter.excerpt;
    result.letter.moderated = true;
  }
  if (fields(result.profile) && contentIsHidden(c, 'bio', result.profile.id)) delete result.profile.bio;
  if (fields(result.doorplate) && contentIsHidden(c, 'doorplate', residentId)) delete result.doorplate.note;
  if (result.target_kind === 'residence' && result.doorplate_note) {
    // 旧版匿名回执缺少住户 ID，只能比对历史下架原文。
    const hidden = refs.owner ? contentIsHidden(c, 'doorplate', refs.owner) : c.db.get(
      "SELECT 1 FROM content_moderation m WHERE kind = 'doorplate' AND snapshot = ? AND operation = 'hide' AND seq = (SELECT MAX(seq) FROM content_moderation WHERE kind = m.kind AND target_id = m.target_id)",
      JSON.stringify(result.doorplate_note),
    );
    if (hidden) result.doorplate_note = '';
  }
  if (Array.isArray(result.public_displays)) {
    for (const d of result.public_displays) {
      if (!fields(d) || !d.title) continue;
      const ids = refs.displays;
      const id = fields(ids) ? ids[String(d.slot)] : undefined;
      if (bookTitleIsHidden(c, id, d.title, true, refs)) delete d.title;
    }
  }
  function filterItem(value: unknown, compact = false): void {
    if (Array.isArray(value)) {
      value.forEach(entry => filterItem(entry, compact));
    } else if (fields(value)) {
      if (typeof value.item_id === 'string') {
        const meta = fields(value.meta) ? value.meta : {};
        if (bookTitleIsHidden(c, value.item_id, value.title, false, refs)) delete value.title;
        if (bookTitleIsHidden(c, value.item_id, meta.title, compact, refs)) delete meta.title;
        if (contentIsHidden(c, 'flyleaf', value.item_id)) {
          delete value.flyleaf_count;
          delete meta.flyleaf_count;
          delete meta.flyleaf;
          delete meta.summary;
        }
        if (contentIsHidden(c, 'booklet', value.item_id)) {
          delete value.title;
          delete value.entry_count;
          delete meta.title;
          delete meta.entry_count;
          delete meta.entries;
        }
      }
      for (const [key, entry] of Object.entries(value)) filterItem(entry, key === 'items');
    }
  }
  filterItem(result);
  return result;
}
