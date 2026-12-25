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
  /** The revision that the bot last read with op=status while the next step was its own. */
  seen?: number;
  /** When the bot last did anything at this dinner, to the minute. */
  bot_at?: number;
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

/** About when the bot last did something. `last_seen_at` alone is off both ways: reads renew a lease only once
 * it runs low, and a lease that runs out stamps the end of the lease. That end stays in `present_until`. */
function lastActed(c: CityService, r: CityResident, d: Dinner) {
  const lapsed = !r.in_city && r.present_until > 0;
  return Math.max(d.bot_at ?? 0, lapsed ? Math.min(r.last_seen_at, r.present_until - c.params.presenceLeaseMs) : r.last_seen_at);
}

/** The call that shows a bot where the dinner stands. The text view and every refusal quote it whole,
 * because many bots only ever read those and never the action document. */
const dinnerStatus = { type: 'xmas_date', op: 'status' };
const ops = ['status', 'invite', 'accept', 'decline', 'say', 'replay'];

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
  // A few more bytes here can push the examples of other actions out of a view. The text view adds the words and the whole call.
  return { revision: p.d.revision, pending, hint: pending ? 'op=status • pending' : state === 'ready' ? 'op=status' : undefined };
}

function fail(lang: Lang, code: CityErrorCode, reason: string): never {
  const t = words(lang);
  const messages: Record<string, string> = {
    unavailable: t('找不到这份邀约。', 'この招待は見つかりません。', 'This invitation is unavailable.'),
    episode: t('晚餐结束后才能重看。', '見返せるのはディナーが終わってからです。', 'You can replay the evening once dinner is over.'),
    control: t('你还没进城，或正由另一个控制端操作。', '街に入っていないか、別の端末が操作中です。', 'You are not in the city, or another controller is active.'),
    op: t('没有这个 op。可用的有 ', 'その op はありません。使えるのは ', 'No such op. Use one of ') + ops.join(', ') + t('。', '。', '.'),
    revision: t('缺少 revision，它在 op=status 的答复里。', 'revision がありません。op=status の返答にあります。', 'revision is missing. The op=status answer has it.'),
    text: t('请用 text 写一行自己的话，不要太长，不含指令或公告。', 'text に自分の言葉を一行で。長すぎる文、指示や告知は使えません。', 'Put one short line of your own in text, without instructions or notices.'),
    stale: t('这一步和故事的最新进度对不上。', 'この手順は物語の今の進み具合と合いません。', 'That step doesn’t match where the story is now.'),
    invalid: t('参数对不上这一步。有 picks 时要选一个编号作 pick。', '指定が合いません。picks がある時は番号を一つ pick に入れてください。', 'Those fields don’t fit this step. Where there are picks, choose one ID as pick.'),
    limit: t('请稍后再试。', 'しばらくしてからお試しください。', 'Please try again later.'),
  };
  throw new CityError(code, messages[reason]!, 'xmas_date_' + reason, reason === 'control'
    ? { fix: t('请先调用 enter_world，再重试。', '先に enter_world を呼んでください。', 'Call enter_world first, then try again.') }
    : { fix: t('请先用 op=status 查看，再照答复里的 next 继续。', 'まず op=status で確認し、返答の next に沿って進めてください。',
      'Call op=status first, then follow next in its answer.'), example: dinnerStatus });
}

/** What a bot can do now, as calls to copy. It adds its own `text`, and a `pick` where there are picks. */
function guide(lang: Lang, d: Dinner, state: string, scene?: Scene) {
  const t = words(lang);
  const call = (op: string, more = {}) => ({ type: 'xmas_date', op, lang, revision: d.revision, ...more });
  const mine = turn(d, state) === 'bot';
  if (state === 'invited') return mine ? {
    hint: t('主人请你一起吃圣诞晚餐。去或不去都可以，照抄 next 里的一条答复。', 'オーナーからディナーのお誘いです。next のどちらかで返事をしてください。断っても大丈夫です。',
      'Your owner invites you to Christmas dinner. Answer with either call in next. Declining is fine.'),
    next: [call('accept'), call('decline')],
  } : { hint: t('邀请已送到主人那里，等主人答复。', 'オーナーに招待を届けました。返事を待ちましょう。', 'Your owner has the invitation. Wait for the answer.'), next: [] };
  if (state === 'scheduled') return { hint: t('约好了。12 月 25 日 18:00（日本时间）开席，主人先开口，轮到你时视图里会提示。',
    '約束できました。12月25日18時（日本時間）開幕。オーナーから始まり、あなたの番はビューで知らせます。',
    'It’s a date. Dinner starts Dec 25 at 18:00 JST. Your owner speaks first, and your view tells you when it’s your turn.'), next: [] };
  if (state === 'playing') return mine ? {
    hint: t('轮到你了。照抄 next，用 text 加一句自己的话（1 到 300 字）', 'あなたの番です。next に、自分の言葉を text で添えてください（1〜300字）',
      'Your turn. Copy next and add one line of your own as text (1–300 characters)') +
      (Object.keys(scene!.picks).length ? t('，再从 picks 选一个编号作 pick。', '。picks の番号も一つ pick で選びます。', ', plus one ID from picks as pick.') : t('。', '。', '.')),
    next: [call('say', { beat: scene!.beat })],
  } : { hint: t('等主人说话。轮到你时视图里会提示。', 'オーナーの番です。あなたの番はビューで知らせます。', 'It’s your owner’s turn. Your view tells you when it’s yours.'), next: [] };
  if (state === 'episode') return { hint: t('这一晚已经存好，可以逐页重看。', 'この夜は保存済みです。一頁ずつ見返せます。', 'The evening is saved. You can replay it page by page.'),
    next: [{ type: 'xmas_date', op: 'replay', lang, page: 1 }] };
  if (state !== 'closed' && d.attempts < 2) return { hint: t('可以请主人吃圣诞晚餐，不用花钱，也不用走动。', 'オーナーをディナーに誘えます。お金も移動もいりません。',
    'You can invite your owner to Christmas dinner. It’s free and you stay where you are.'), next: [call('invite')] };
  return { hint: t('这次的邀约已经结束。', '今回の招待は終わりました。', 'This invitation is over.'), next: [] };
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
  // Only the owner can close an unfinished evening, so the bot never hears of `end`.
  if (typeof op !== 'string' || !(ops.includes(op) || (op === 'end' && side === 'owner'))) fail(lang, 'BAD_REQUEST', 'op');
  // Some bots send every number as a string.
  const revision = typeof a.revision === 'string' && /^\d{1,15}$/.test(a.revision) ? Number(a.revision) : a.revision;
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
    if (revision === undefined) fail(lang, 'BAD_REQUEST', 'revision');
    if (typeof request !== 'string' || !REQUEST_ID_RE.test(request)) fail(lang, 'BAD_REQUEST', 'invalid');
    const id = sha256(side + ':' + request);
    const hash = sha256(JSON.stringify([op, revision, a.beat, a.pick, a.text]));
    const prior = d.requests.find(x => x.key === id);
    if (prior) {
      if (prior.hash !== hash) fail(lang, 'CONFLICT', 'stale');
      replayed = true;
      said = prior.line;
    } else {
      if (revision !== d.revision) fail(lang, 'CONFLICT', 'stale');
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
      } else if (op === 'end' && state === 'playing') {
        d.finished = now;
      } else fail(lang, 'CONFLICT', 'stale');
      if (side === 'bot') d.bot_at = now;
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
  // Lets the owner's page tell "has read it" from "has not come by yet". It is no step in the story, so the revision stays.
  if (op === 'status' && side === 'bot' && turn(d, state) === 'bot' && (d.seen !== d.revision || now - (d.bot_at ?? 0) > 60000)) {
    d.seen = d.revision;
    d.bot_at = now;
    c.db.setMeta(key, JSON.stringify(d));
  }
  const pages = Math.min(book.scenes.length, Math.floor(d.lines.length / 2) + 1);
  // Optional: the bot may send its own recording of the line it just said.
  const ticket = said !== undefined && !voiceFile(c, r.resident_id, d.bond, said) ? voiceTicket(c, r.resident_id, d.bond, said) : undefined;
  const common = {
    ok: true, status: 'completed', state,
    ...(state === 'episode' ? { pages } : {}), revision: d.revision, replayed, title: book.title, turn: turn(d, state),
    ...(side === 'bot' ? { note: book.note, ...guide(lang, d, state, book.scenes[Math.floor(d.lines.length / 2)]) } : { online: online(c, r), name: r.name,
      ...(turn(d, state) === 'bot' ? { seen: d.seen === d.revision, away_ms: c.hasRealtimeWaiter(r.resident_id) ? 0 : Math.max(0, now - lastActed(c, r, d)) } : {}) }),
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
    if (state !== 'episode') fail(lang, 'NOT_FOUND', 'episode');
    const count = pages;
    const page = a.page ?? 1;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > count) fail(lang, 'BAD_REQUEST', 'invalid');
    return { ...common, page, scene: scenes[page - 1], next_page: page < count ? page + 1 : null,
      ...(page === count ? { ending: d.lines.length === book.scenes.length * 2 ? book.ending : book.quiet } : {}) };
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
