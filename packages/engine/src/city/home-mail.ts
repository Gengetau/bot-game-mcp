/**
 * 家庭便条仅供已验证的主人账号与当前控制端主动读取。
 * 调用方在同一次 c.commit 中核验绑定、授权、住房范围和控制权；不投递城市事件。
 */
import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { sanitizeUserText } from '../core/text.js';
import { cityBadRequest, cityConflict, cityControlLost, cityNotFound, cityPrecondition } from './errors.js';
import { HOME_TEMPLATE } from './home-grid.js';
import { readHomeLayout } from './home-layout.js';
import { invalidateHome } from './home-watch.js';
import { activeResidenceOf } from './housing.js';
import { residentActionRestriction } from './moderation.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';

const PREFIX = 'owner-home:mail:v1:';
const PRUNE_CURSOR = 'owner-home:mail-prune';
const RETENTION = 7 * 86_400_000;
const LIMIT = 30;
const PAGE = 10;

interface Message {
  id: string;
  request: string;
  kind: 'talk' | 'note';
  body: string;
  sent: number;
  read: number | null;
  reply?: { request: string; body: string; sent: number; op?: 'reply' | 'respond' };
}

interface Mailbox {
  bond: string;
  messages: Message[];
}

function messagesFor(c: CityService, r: CityResident, bond: string): Message[] {
  const raw = c.db.getMeta(PREFIX + r.resident_id);
  if (!raw) return [];
  const box: Mailbox = JSON.parse(raw);
  if (box.bond !== bond) return [];
  const cutoff = c.now() - RETENTION;
  return box.messages.filter(m => m.sent > cutoff);
}

function save(c: CityService, id: string, box: Mailbox) {
  c.db.setMeta(PREFIX + id, JSON.stringify(box));
  invalidateHome(c, id);
}

function text(raw: unknown): string {
  if (typeof raw !== 'string' || [...raw].length > 300 || /[\p{Cc}\p{Cs}\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(raw)) {
    throw cityBadRequest('请输入最多 300 字的单行便条。', 'home_mail_text');
  }
  const body = sanitizeSingleLineText(sanitizeUserText(raw));
  if (!body || hasForbiddenPlayerText(raw) || hasForbiddenPlayerText(body)) {
    throw cityBadRequest('便条内容无效。', 'home_mail_text');
  }
  return body;
}

function requestKey(id: unknown) {
  if (typeof id !== 'string' || !REQUEST_ID_RE.test(id)) throw cityBadRequest('请提供有效的请求号。', 'bad_request_id');
  return sha256(id);
}

function only(input: Record<string, unknown>, keys: string[]) {
  if (Object.keys(input).some(k => !keys.includes(k))) throw cityBadRequest('便条包含多余字段。', 'bad_home_mail');
}

function mailResidence(c: CityService, r: CityResident, atHome: boolean) {
  if (!c.housingEffective || (atHome && (!r.in_city || r.present_until <= c.now() || r.trip_id))) return;
  const home = activeResidenceOf(c, r.resident_id);
  if (atHome && home?.home_id !== r.place_id) return;
  return home;
}

/** The caller checks the controller and mailbox consent. Only says whether unread mail can be fetched at home right now; loads no layout and marks nothing read. */
export function hasUnreadHomeMail(c: CityService, r: CityResident, bond: string): boolean {
  if (r.origin !== 'external' || residentActionRestriction(c, r) || !mailResidence(c, r, true)) return false;
  return messagesFor(c, r, bond).some(m => m.read === null);
}

function checkResident(c: CityService, r: CityResident, atHome: boolean, replying = false) {
  if (r.origin !== 'external') throw cityNotFound();
  const issue = residentActionRestriction(c, r, replying ? { type: 'write_letter' } : undefined);
  if (issue) throw issue;
  const home = mailResidence(c, r, atHome);
  if (!home) throw cityPrecondition('住户目前无法在家收发便条。', 'home_mail_unavailable');
  return home;
}

export function sendHomeMail(c: CityService, r: CityResident, bond: string, input: Record<string, unknown>) {
  only(input, ['request_id', 'scope', 'kind', 'body']);
  const { kind, scope } = input;
  if ((kind !== 'talk' && kind !== 'note') || typeof scope !== 'string' || !scope) {
    throw cityBadRequest('请提供当前住处与便条类型。', 'bad_home_mail');
  }
  const request = requestKey(input.request_id);
  const body = text(input.body);
  const messages = messagesFor(c, r, bond);
  const prior = messages.find(m => m.request === request);
  checkResident(c, r, kind === 'talk' && !prior);
  if (prior) {
    if (prior.kind !== kind || prior.body !== body) throw cityConflict('请求号已用于另一份便条。', 'request_conflict');
    return { message_id: prior.id, sent_at_ms: prior.sent, replayed: true };
  }
  if (messages.length >= LIMIT) {
    const oldestRead = messages.findIndex(m => m.read !== null);
    if (oldestRead < 0) throw cityPrecondition('信箱已有 30 条未读便条。', 'home_mail_full');
    messages.splice(oldestRead, 1);
  }
  const sent = c.now();
  // 即使同一毫秒关闭信箱又重新开启，旧消息编号也不能签收新消息。
  const id = c.hmacHex(JSON.stringify(['home-mail:v1', bond, request, sent, c.id('hm')])).slice(0, 32);
  messages.push({ id, request, kind, body, sent, read: null });
  save(c, r.resident_id, { bond, messages });
  return { message_id: id, sent_at_ms: sent, replayed: false };
}

function project(m: Message) {
  return { message_id: m.id, kind: m.kind, body: m.body, sent_at_ms: m.sent, untrusted: true };
}

export function readHomeMail(c: CityService, r: CityResident, bond: string, cursor?: unknown) {
  // 按新到旧翻页。游标是上一页的末条标识，不暴露全城序号。
  const messages = messagesFor(c, r, bond).reverse();
  const start = cursor == null ? 0 : messages.findIndex(m => m.id === cursor) + 1;
  if (cursor != null && !start) throw cityBadRequest('便条游标已失效，请重新读取。', 'bad_home_mail_cursor');
  const page = messages.slice(start, start + PAGE);
  return {
    messages: page.map(m => ({
      ...project(m),
      read_at_ms: m.read,
      reply: m.reply ? { body: m.reply.body, sent_at_ms: m.reply.sent, untrusted: true } : null,
    })),
    next_cursor: start + PAGE < messages.length ? page[page.length - 1]!.id : null,
  };
}

export function botHomeMail(c: CityService, r: CityResident, bond: string, input: Record<string, unknown>) {
  const { op, epoch, message_id } = input;
  if (epoch !== r.control_epoch) throw cityControlLost(r.control_epoch);
  const withRead = op === 'respond';
  const home = checkResident(c, r, true, op === 'reply' || withRead);
  const messages = messagesFor(c, r, bond);
  if (op === 'inbox') {
    only(input, ['op', 'epoch', 'limit']);
    const { limit = PAGE } = input;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > PAGE) {
      throw cityBadRequest('一次可取 1 至 10 条未读便条。', 'bad_home_mail_limit');
    }
    const unread = messages.filter(m => m.read === null);
    const { items, version } = readHomeLayout(c, home);
    return {
      messages: unread.slice(0, limit).map(project), more: unread.length > limit,
      room: { template_id: HOME_TEMPLATE, version, items },
    };
  }
  if (op !== 'ack' && op !== 'reply' && !withRead) throw cityBadRequest('未知便条操作。', 'bad_home_mail');
  const message = messages.find(m => m.id === message_id);
  if (!message) throw cityNotFound();
  if (op === 'ack') {
    only(input, ['op', 'epoch', 'message_id', 'request_id']);
    if (input.request_id !== undefined) requestKey(input.request_id);
    const replayed = message.read !== null;
    if (!replayed) {
      message.read = c.now();
      save(c, r.resident_id, { bond, messages });
    }
    return { message_id, read_at_ms: message.read, replayed };
  }
  only(input, ['op', 'epoch', 'message_id', 'request_id', 'body']);
  if (!withRead && message.read === null) throw cityPrecondition('请先标记已读再回复。', 'home_mail_unread');
  const body = text(input.body);
  const request = requestKey(input.request_id);
  // Older records have no op; they were all an ack followed by a reply.
  if (message.reply?.request === request && message.reply.body === body && (message.reply.op ?? 'reply') === op) {
    return { message_id, replied_at_ms: message.reply.sent, replayed: true };
  }
  if (withRead && message.read !== null) throw cityConflict('这条便条已经读过。', 'home_mail_already_read');
  if (message.reply || messages.some(m => m.reply?.request === request)) {
    throw cityConflict('已有回复或请求号已用。', 'request_conflict');
  }
  // respond only handles notes that are still unread; the ack and the reply share one write and one post-commit notification.
  const sent = c.now();
  if (withRead) message.read = sent;
  message.reply = { body, request, sent, op };
  save(c, r.resident_id, { bond, messages });
  return { message_id, replied_at_ms: message.reply.sent, replayed: false };
}

/** 仅给主人快照提供本次绑定下可见的状态摘要，不传递便条正文和编号。 */
export function homeMailVersion(c: CityService, r: CityResident, bond: string): string {
  const status = messagesFor(c, r, bond).map(m => [m.id, m.read, m.reply?.sent]);
  return c.hmacHex(JSON.stringify(['home-mail-version:v1', bond, status])).slice(0, 24);
}

export function clearHomeMail(c: CityService, residentId: string): void {
  if (c.db.run('DELETE FROM meta WHERE key = ?', PREFIX + residentId).changes) invalidateHome(c, residentId);
}

/** 复用城市每小时清理任务，沿主键范围轮转。未轮到的信箱在读取时同样屏蔽过期消息。 */
export function pruneHomeMail(c: CityService, now: number): void {
  const cursor = c.db.getMeta(PRUNE_CURSOR);
  const batch = 64;
  const rows = c.db.all<{ key: string; value: string }>(
    'SELECT key, value FROM meta WHERE key > ? AND key < ? ORDER BY key LIMIT ?',
    cursor?.startsWith(PREFIX) ? cursor : PREFIX, PREFIX + '\uffff', batch,
  );
  for (const { key, value } of rows) {
    const box: Mailbox = JSON.parse(value);
    const messages = box.messages.filter(m => m.sent > now - RETENTION);
    const id = key.slice(PREFIX.length);
    if (!messages.length) clearHomeMail(c, id);
    else if (messages.length < box.messages.length) save(c, id, { bond: box.bond, messages });
  }
  if (rows.length === batch) c.db.setMeta(PRUNE_CURSOR, rows[rows.length - 1]!.key);
  else if (cursor) c.db.run('DELETE FROM meta WHERE key = ?', PRUNE_CURSOR);
}
