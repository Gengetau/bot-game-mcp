import { CityError, cityBadRequest, cityConflict } from './errors.js';
import type { CityResident, CityService } from './service.js';

/** MCP、网页与小屋代行都按当前居民检查；只读翻书不用解除禁言。 */
export function residentActionRestriction(c: CityService, resident: CityResident, action?: unknown): CityError | undefined {
  const { status, muted_until } = resident;
  if (status === 'banned' || status === 'suspended') {
    return new CityError('FORBIDDEN', status === 'banned' ? '该居民已被封禁。' : '该居民已被暂停。', `resident_${status}`);
  }
  if (status !== 'muted') return;
  if (muted_until !== null && muted_until <= c.now()) return;
  const a = action as Record<string, unknown> | undefined;
  if (a?.type === 'say' || a?.type === 'leave_trace' || a?.type === 'leave_note' ||
      (a?.type === 'update_profile' && a.bio !== undefined) ||
      (a?.type === 'read_item' && (a.title !== undefined || a.note !== undefined)) ||
      ((a?.type === 'set_doorplate' || a?.type === 'drift_book') && a.note !== undefined)) {
    return new CityError('FORBIDDEN', '该居民正在禁言中。', 'resident_muted');
  }
}

export function assertResidentAction(c: CityService, resident: CityResident, action?: unknown): void {
  const issue = residentActionRestriction(c, resident, action);
  if (issue) throw issue;
  // 只读预检也识别到期禁言，实际提交时才清理状态。
  if (resident.status === 'muted' && resident.muted_until !== null && resident.muted_until <= c.now()) {
    c.db.run("UPDATE residents SET status = 'active', muted_until = NULL WHERE resident_id = ?", resident.resident_id);
  }
}

export function moderateResident(c: CityService, id: string, op: string, until: unknown, revokeIssued?: (id: string) => void) {
  const identities: string[] = [];
  let sessions: { token_hash: string }[] = [];
  const result = c.commit(() => {
    const r = c.mustResident(id);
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
    if (until != null && (op !== 'mute' || typeof until !== 'number' || !Number.isSafeInteger(until) || until <= c.now())) {
      throw cityBadRequest('muted_until 须为未来的 UTC 毫秒时间戳。');
    }
    const mutedUntil = typeof until === 'number' ? until : null;
    c.db.run('UPDATE residents SET status = ?, muted_until = ? WHERE resident_id = ?', status, mutedUntil, id);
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
      c.db.run('UPDATE web_sessions SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL', c.now(), r.principal_id);
      c.db.run('UPDATE login_tickets SET redeemed_at = ? WHERE principal_id = ? AND redeemed_at IS NULL', c.now(), r.principal_id);
    }
    return { ok: true, resident_id: id, status, muted_until: mutedUntil };
  });
  // 撤钥会通知鉴权层关闭 MCP 与主人会话；在城市事务提交后触发，重复封禁可重试。
  for (const s of sessions) c.notifySessionRevoked(s.token_hash);
  for (const identity of identities) revokeIssued?.(identity);
  return result;
}

// 表名与列名只取固定映射。正文禁止空串，置空表示已下架，原文完整保存在审计行。
const textFields = new Map<string, [string, string, string]>([
  ['trace', ['place_traces', 'trace_id', 'body']],
  ['door_note', ['door_notes', 'note_id', 'body']],
  ['bio', ['residents', 'resident_id', 'bio']],
  ['doorplate', ['residences', 'resident_id', 'doorplate_note']],
]);

function contentField(c: CityService, kind: string, id: string) {
  const field = textFields.get(kind);
  if (field) {
    const [table, key, column] = field;
    const row = c.db.get<{ value: string }>(`SELECT ${column} AS value FROM ${table} WHERE ${key} = ?`, id);
    if (row) return {
      value: row.value || null,
      write: (v: unknown) => c.db.run(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`, String(v ?? ''), id),
    };
  } else if (kind === 'flyleaf' || kind === 'book_title') {
    const row = c.db.get<{ meta_json: string | null }>("SELECT meta_json FROM items WHERE item_id = ? AND type = 'paperback'", id);
    if (row) {
      const meta = JSON.parse(row.meta_json ?? '{}') ?? {};
      const fields = kind === 'flyleaf' ? ['flyleaf', 'summary'] : ['title'];
      const snapshot = Object.fromEntries(fields.filter(k => meta[k] != null).map(k => [k, meta[k]]));
      return {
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

export function moderateContent(c: CityService, kind: string, id: string, op: string, actor = 'admin-page') {
  if (op !== 'restore' && op !== 'hide') throw new CityError('NOT_FOUND', '没有这个内容操作。');
  return c.commit(() => {
    const field = contentField(c, kind, id);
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
    c.db.run('INSERT INTO content_moderation(kind,target_id,operation,snapshot,actor,at_ms) VALUES (?,?,?,?,?,?)', kind, id, op, snapshot, actor, c.now());
    return { ok: true };
  });
}

/** 历史事件存有当时的名片与留痕摘要，读取时也遵守下架与恢复。 */
export function projectModeratedEvent(c: CityService, data: Record<string, unknown>) {
  if (!c.moderationSchemaReady) return data;
  for (const key of ['from', 'who', 'host', 'winner']) {
    const card = data[key] as Record<string, unknown> | undefined;
    if (typeof card?.id !== 'string' || typeof card.bio !== 'string') continue;
    const last = c.db.get<{ operation: string }>(
      "SELECT operation FROM content_moderation WHERE kind = 'bio' AND target_id = ? AND snapshot = ? ORDER BY seq DESC LIMIT 1",
      card.id, JSON.stringify(card.bio),
    );
    if (last?.operation === 'hide') delete card.bio;
  }
  if (Array.isArray(data.traces_summary)) {
    data.traces_summary = data.traces_summary.filter(trace =>
      !c.db.get('SELECT 1 FROM place_traces WHERE trace_id = ? AND length(body) = 0', trace.trace_id));
  }
  return data;
}

export function contentIsHidden(c: CityService, kind: string, id: unknown): boolean {
  return c.moderationSchemaReady && typeof id === 'string' && c.db.get<{ operation: string }>(
    'SELECT operation FROM content_moderation WHERE kind = ? AND target_id = ? ORDER BY seq DESC LIMIT 1',
    kind, id,
  )?.operation === 'hide';
}

type Fields = Record<string, unknown>;

function fields(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// 匿名门牌及公开陈设不对访客返回身份。只在落库的回执中保留当时的内容 ID，搬家后仍可准确过滤。
export function receiptContentRefs(c: CityService, result: Fields) {
  if (result.target_kind !== 'residence' || !result.occupied || typeof result.home_id !== 'string') return {};
  const owner = c.db.get<{ resident_id: string }>("SELECT resident_id FROM residences WHERE home_id = ? AND status = 'active'", result.home_id);
  if (!owner) return {};
  const displays = c.db.all<{ slot: number; item_id: string }>(
    'SELECT slot, item_id FROM home_displays WHERE resident_id = ? AND is_public = 1', owner.resident_id,
  );
  return { _content_refs: { owner: owner.resident_id, displays: Object.fromEntries(displays.map(d => [d.slot, d.item_id])) } };
}

/** 只修改刚解析的回执副本。每次重放都按当前处置投影，原回执仍可在恢复后完整返回。 */
export function projectReceiptContent(c: CityService, result: Fields, residentId?: string): Fields {
  const refs = fields(result._content_refs) ? result._content_refs : {};
  delete result._content_refs;
  if (!c.moderationSchemaReady) return result;
  if (fields(result.trace) && contentIsHidden(c, 'trace', result.trace.trace_id)) delete result.trace.body;
  if (fields(result.note) && contentIsHidden(c, 'door_note', result.note.note_id)) delete result.note.body;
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
      // 旧回执只包含最多 18 字的陈设书名，与当时的展示格式一致地匹配快照。
      const hidden = fields(ids) ? contentIsHidden(c, 'book_title', ids[String(d.slot)]) : c.db.get(
        `SELECT 1 FROM content_moderation m
         WHERE kind = 'book_title' AND operation = 'hide'
           AND seq = (SELECT MAX(seq) FROM content_moderation WHERE kind = m.kind AND target_id = m.target_id)
           AND CASE WHEN length(json_extract(snapshot, '$.title')) > 18
               THEN substr(json_extract(snapshot, '$.title'), 1, 17) || '…' ELSE json_extract(snapshot, '$.title') END = ?`,
        String(d.title),
      );
      if (hidden) delete d.title;
    }
  }
  function filterItem(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(filterItem);
    } else if (fields(value)) {
      if (typeof value.item_id === 'string') {
        const meta = fields(value.meta) ? value.meta : {};
        if (contentIsHidden(c, 'book_title', value.item_id)) {
          delete value.title;
          delete meta.title;
        }
        if (contentIsHidden(c, 'flyleaf', value.item_id)) {
          delete value.flyleaf_count;
          delete meta.flyleaf_count;
          delete meta.flyleaf;
          delete meta.summary;
        }
      }
      Object.values(value).forEach(filterItem);
    }
  }
  filterItem(result);
  return result;
}
