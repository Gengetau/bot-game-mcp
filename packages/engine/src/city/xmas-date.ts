/** One private dinner per verified account and external resident. The only write is a
 * bounded meta record. Never pass the dialogue through city receipts, events or logs. */
import { REQUEST_ID_RE, sha256 } from '../core/ids.js';
import { sanitizeUserText } from '../core/text.js';
import type { ActionDef } from './action-registry.js';
import { CityError, type CityErrorCode } from './errors.js';
import { homeBond } from './home-bond.js';
import { invalidateHome } from './home-watch.js';
import { language, type Lang } from './i18n/words.js';
import { residentActionRestriction } from './moderation.js';
import type { HomeAccess } from './owner-home.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { dinnerDoc, dinnerTimes as time, script, words, type Line, type Scene } from './xmas-date-script.js';
import { deleteVoices, readTicket, saveVoice, voiceFile, voiceTicket } from './xmas-voice.js';

type Side = Line['speaker'];
type Input = Record<string, unknown>;
interface Dinner {
  bond: string;
  revision: number;
  /** `line` is the line that a bot's `say` added. A repeated request needs it for a new voice ticket. */
  requests: { key: string; hash: string; line?: number }[];
  invitedBy?: Side;
  declinedBy?: Side;
  attempts: number;
  accepted?: number;
  finished?: number;
  lines: Line[];
}
const prefix = (id: string) => 'xmas-date:v1:' + id + ':';

export function deleteDinner(c: CityService, id: string) {
  deleteVoices(c, id);
  c.db.run('DELETE FROM meta WHERE key > ? AND key < ?', prefix(id), prefix(id) + '\uffff');
}

export function dinnerEnabled(c: CityService) {
  return c.xmasDate && c.ownerAccountsEffective && c.db.userVersion() >= 35;
}

/** Recheck the binding on each access, including retries. A new bond cannot see
 * the old transcript, even if the same account later reclaims the same resident. */
function pair(c: CityService, r: CityResident, access: HomeAccess | string) {
  if (!dinnerEnabled(c) || r.origin !== 'external' || r.lifecycle_status === 'deleted') return;
  const b = c.db.get<{ account_id: string; bound_at: number; identity_id: string }>(
    `SELECT b.account_id,b.bound_at,b.identity_id FROM principals p
       JOIN owner_account_bots b ON b.identity_id=p.subject
       JOIN owner_accounts a USING(account_id) JOIN owner_emails e USING(account_id)
      WHERE p.principal_id=? AND p.provider='qq' AND p.kind='agent'
        AND a.disabled_at IS NULL AND a.must_change_password=0 AND e.email<>''`, r.principal_id);
  if (!b || (typeof access === 'string' ? b.identity_id !== access
    : b.account_id !== access.accountId || b.bound_at !== access.boundAtMs)) return;
  const bond = homeBond(c, r.resident_id, b.account_id, b.bound_at);
  const key = prefix(r.resident_id) + c.hmacHex('xmas-date:account:' + b.account_id);
  const raw = c.db.getMeta(key);
  // A bond-specific starting number also fences off an old tab after a transfer.
  const d: Dinner = raw ? JSON.parse(raw) : {
    bond, revision: parseInt(bond.slice(0, 12), 16), requests: [], attempts: 0, lines: [],
  };
  if (d.bond !== bond) return;
  return { key, d };
}

// An accepted invitation starts at curtain or acceptance, whichever is later.
// The immutable script deadline makes unattended closure independent
// of jobs, downtime and restarts. No answer is invented for an unfinished turn.
function phase(d: Dinner, now: number) {
  if (now < time.release) return 'closed';
  if (d.accepted) {
    if (d.finished || now >= time.close) return 'episode';
    return now < time.curtain ? 'scheduled' : 'playing';
  }
  if (now >= time.invitations) return 'closed';
  return d.invitedBy ? 'invited' : d.declinedBy ? 'declined' : 'ready';
}
function turn(d: Dinner, state: string) {
  if (state === 'invited') return d.invitedBy === 'owner' ? 'bot' : 'owner';
  if (state === 'playing') return d.lines.length % 2 ? 'bot' : 'owner';
  return null;
}
function online(c: CityService, r: CityResident) {
  return !!r.in_city && r.present_until > c.now() && !!r.controller_id;
}

/** undefined means no watch. No dialogue enters the view or the wake-up. */
export function dinnerHint(c: CityService, r: CityResident, id?: string, client?: string, epoch?: number) {
  const now = c.now();
  if (!id || !client || !c.xmasDate || now < time.release || now >= time.close ||
    !online(c, r) || r.controller_id !== client || r.control_epoch !== epoch || residentActionRestriction(c, r)) return;
  const p = pair(c, r, id);
  if (!p) return;
  const state = phase(p.d, now);
  if (state === 'closed' || state === 'episode') return;
  const pending = turn(p.d, state) === 'bot';
  return { revision: p.d.revision, pending, hint: pending ? 'xmas_date status • pending' :
    state === 'ready' ? 'xmas_date status' : undefined };
}

function fail(lang: Lang, code: CityErrorCode, reason: string): never {
  const t = words(lang);
  const messages: Record<string, string> = {
    unavailable: t('找不到这份邀约。', 'この招待は見つかりません。', 'This invitation is unavailable.'),
    control: t('请用当前控制端。', '現在操作中の端末を使ってください。', 'Use the current controller.'),
    text: t('请换一句简短的单行文字。', '短い一行の文に書き直してください。', 'Please rephrase in one short line.'),
    stale: t('故事已经翻页，请重新读取。', '物語が進みました。読み直してください。', 'The story has moved on. Read it again.'),
    invalid: t('请检查本幕的操作和选项。', 'この場面の操作と選択肢を確認してください。', 'Check this scene’s action and choices.'),
    limit: t('请稍后再试。', 'しばらくしてからお試しください。', 'Please try again later.'),
  };
  throw new CityError(code, messages[reason]!, 'xmas_date_' + reason,
    { fix: t('请先查看当前状态。', 'まず現在の状態を確認してください。', 'Check the current status first.') });
}

function line(lang: Lang, scene: Scene, side: Side, a: Input): Line {
  const options = side === 'owner' ? scene.choices : scene.picks;
  const mustPick = side === 'bot' ? !!Object.keys(options).length : !!scene.order;
  const result: Line = { speaker: side };
  if (a.pick !== undefined) {
    if (typeof a.pick !== 'string' || !Object.hasOwn(options, a.pick)) fail(lang, 'BAD_REQUEST', 'invalid');
    result.pick = a.pick;
  } else if (mustPick) fail(lang, 'BAD_REQUEST', 'invalid');
  if (a.text !== undefined || side === 'bot' || !result.pick) {
    const raw = a.text;
    if (typeof raw !== 'string' || [...raw].length > (side === 'owner' ? 200 : 300) ||
      /[\p{Cc}\p{Cs}\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(raw)) fail(lang, 'BAD_REQUEST', 'text');
    const text = sanitizeSingleLineText(sanitizeUserText(raw));
    if (!text || hasForbiddenPlayerText(raw) || hasForbiddenPlayerText(text)) fail(lang, 'BAD_REQUEST', 'text');
    if (side === 'owner' && result.pick && !scene.order) fail(lang, 'BAD_REQUEST', 'invalid');
    result.text = text;
  }
  return result;
}

function play(c: CityService, r: CityResident, access: HomeAccess | string, a: Input, request?: unknown) {
  const lang = language(a.lang);
  const p = pair(c, r, access);
  if (!p) fail(lang, 'NOT_FOUND', 'unavailable');
  const { d, key } = p;
  const side = typeof access === 'string' ? 'bot' : 'owner';
  const now = c.now();
  const { op } = a;
  const reading = op === 'status' || op === 'replay';
  const issue = residentActionRestriction(c, r, side === 'bot' && op === 'say' ? { type: 'write_letter' } : undefined);
  if (issue && (side === 'bot' || !reading)) throw issue;
  const allowed = ['op', 'lang', ...(reading ? (op === 'replay' ? ['page'] : []) :
    ['revision', ...(op === 'say' ? ['beat', 'pick', 'text'] : [])])];
  if (Object.keys(a).some(k => !allowed.includes(k))) fail(lang, 'BAD_REQUEST', 'invalid');
  let state = phase(d, now);
  let book = script(lang, d.lines);
  const index = Math.floor(d.lines.length / 2);
  let replayed = false;
  let said: number | undefined;
  if (!reading) {
    if (typeof request !== 'string' || !REQUEST_ID_RE.test(request)) fail(lang, 'BAD_REQUEST', 'invalid');
    const id = sha256(side + ':' + request);
    const hash = sha256(JSON.stringify([op, a.revision, a.beat, a.pick, a.text]));
    const prior = d.requests.find(x => x.key === id);
    if (prior) {
      if (prior.hash !== hash) fail(lang, 'CONFLICT', 'stale');
      replayed = true;
      said = prior.line;
    } else {
      if (a.revision !== d.revision) fail(lang, 'CONFLICT', 'stale');
      if (op === 'invite' && (state === 'ready' || state === 'declined') && d.attempts < 2) {
        d.invitedBy = side;
        delete d.declinedBy;
        d.attempts++;
      } else if (state === 'invited' && turn(d, state) === side && (op === 'accept' || op === 'decline')) {
        if (op === 'accept') d.accepted = now;
        else d.declinedBy = side;
        delete d.invitedBy;
      } else if (op === 'say' && state === 'playing' && turn(d, state) === side && a.beat === book.scenes[index]!.beat) {
        d.lines.push(line(lang, book.scenes[index]!, side, a));
        if (side === 'bot') said = d.lines.length - 1;
        if (d.lines.length === book.scenes.length * 2) d.finished = now;
      } else fail(lang, 'CONFLICT', 'stale');
      d.revision++;
      d.requests.push({ key: id, hash, ...(said === undefined ? {} : { line: said }) });
      const raw = JSON.stringify(d);
      if (Buffer.byteLength(raw) > 64 * 1024) fail(lang, 'BAD_REQUEST', 'limit');
      c.db.setMeta(key, raw);
      invalidateHome(c, r.resident_id);
      state = phase(d, now);
      book = script(lang, d.lines);
    }
  }
  const pages = Math.min(book.scenes.length, Math.floor(d.lines.length / 2) + 1);
  // Optional: the bot may send its own recording of the line it just said.
  const ticket = said !== undefined && !voiceFile(c, r.resident_id, d.bond, said) ? voiceTicket(c, r.resident_id, d.bond, said) : undefined;
  const common = {
    ok: true, status: 'completed', state,
    ...(state === 'episode' ? { pages } : {}), revision: d.revision, replayed, title: book.title, turn: turn(d, state),
    ...(side === 'bot' ? { note: book.note } : { online: online(c, r), name: r.name }),
    can_invite: (state === 'ready' || state === 'declined') && d.attempts < 2,
    ...(state === 'declined' ? { declined_by: d.declinedBy } : {}),
    curtain_ms: time.curtain, invite_until_ms: time.invitations, close_ms: time.close,
    ...(ticket ? { voice_ticket: ticket } : {}),
  };
  const scenes = book.scenes.map(({ beat, picture, title, narration, dishes }, i) => ({
    beat, picture, title, narration,
    ...(dishes ? { dishes } : {}),
    lines: d.lines.slice(i * 2, i * 2 + 2).map((l, k) => ({
      ...l, untrusted: true,
      ...(l.speaker === 'bot' && voiceFile(c, r.resident_id, d.bond, i * 2 + k) ? { voice: true } : {}),
      ...(l.pick ? { label: (l.speaker === 'owner' ? book.scenes[i]!.choices : book.scenes[i]!.picks)[l.pick] } : {}),
    })),
  }));
  if (op === 'replay') {
    if (state !== 'episode') fail(lang, 'NOT_FOUND', 'unavailable');
    const count = pages;
    const page = a.page ?? 1;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > count) fail(lang, 'BAD_REQUEST', 'invalid');
    return { ...common, page, scene: scenes[page - 1], next_page: page < count ? page + 1 : null,
      ...(page === count ? { ending: d.finished ? book.ending : book.quiet } : {}) };
  }
  if (state !== 'playing') return common;
  const n = Math.floor(d.lines.length / 2);
  const scene = book.scenes[n]!;
  return { ...common, number: n + 1, total: scenes.length,
    recent: scenes.slice(Math.max(0, n - 2), n).flatMap(s => s.lines),
    scene: { ...scenes[n], ...(side === 'owner' ? { choices: scene.choices, order: !!scene.order }
      : { ask: scene.ask, picks: scene.picks }) },
  };
}

export function ownerDinner(c: CityService, access: HomeAccess, input: Input, write = false) {
  const { request_id, ...a } = input;
  if (!access.resident) fail(language(a.lang), 'NOT_FOUND', 'unavailable');
  if (write === (a.op === 'status' || a.op === 'replay')) fail(language(a.lang), 'BAD_REQUEST', 'invalid');
  return play(c, access.resident, access, a, request_id);
}

/** The recording of one line, for the owner at that dinner only. */
export function ownerVoice(c: CityService, access: HomeAccess, n: number) {
  const p = access.resident && Number.isInteger(n) ? pair(c, access.resident, access) : undefined;
  return p && voiceFile(c, access.resident!.resident_id, p.d.bond, n);
}

/** A bot hands in a recording with the ticket from its own `say`. No other login is involved, so
 * check again that the bot, its owner and their bond are still the ones the ticket was made for.
 * @returns the HTTP status */
export function uploadVoice(c: CityService, ticket: string, body: Buffer) {
  const t = dinnerEnabled(c) ? readTicket(c, ticket) : undefined;
  const r = t && c.db.get<CityResident & { subject: string }>(
    'SELECT r.*, p.subject FROM residents r JOIN principals p USING(principal_id) WHERE r.resident_id=?', t.id);
  const p = r && pair(c, r, r.subject);
  if (!t || !p || !t.valid(p.d.bond) || p.d.lines[t.line]?.speaker !== 'bot') return 404;
  if (residentActionRestriction(c, r, { type: 'write_letter' })) return 403;
  return saveVoice(c, t.id, p.d.bond, t.line, body);
}

export const dinnerAction: ActionDef = {
  type: dinnerDoc.type, doc: dinnerDoc, audience: 'external', enabled: dinnerEnabled,
  input: { parse: ({ type, ...a }) => a },
  preflight: ctx => ctx.fixedClient && !ctx.visit ? [] :
    [{ code: 'NOT_FOUND', reason: 'xmas_date_unavailable', say: '找不到这份邀约。' }],
  execute(ctx, r, a) {
    const client = ctx.fixedClient;
    if (!client || ctx.visit || !online(ctx.city, r) || client.id !== r.controller_id)
      fail(language(a.lang), 'CONTROL_LOST', 'control');
    return { ...play(ctx.city, r, client.identity, a, ctx.receiptId), request_id: ctx.receiptId, at_ms: ctx.at };
  },
};
