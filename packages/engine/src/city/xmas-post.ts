/** Christmas Eve's last post. Derive the next step from durable facts, never from client
 * progress. Replaying a completed beat reads its original branch even after a shift change. */
import { sha256 } from '../core/ids.js';
import { sanitizeUserText } from '../core/text.js';
import type { ActionContext, ActionDef } from './action-registry.js';
import { area, publicPlace } from './catalog.js';
import { CityError, cityBadRequest, cityNotFound, cityPrecondition } from './errors.js';
import { homeBond } from './home-bond.js';
import { currentBond } from './home-consent.js';
import { areaNames } from './i18n/places.js';
import { language, word, type Lang } from './i18n/words.js';
import { addPlain, mementoQuantity, MEMENTO_MAX_HELD } from './ledger.js';
import { NPCS, npcPresenceAt } from './npcs.js';
import type { HomeAccess } from './owner-home.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { placeOpen, planRouteAt } from './trips.js';
import { letters, read, type Line } from './xmas-post-letters.js';
import { addLight, cardKey, colors, lightIndex, POST, postActive, postKey, postTree, walkOf, type Walk } from './xmas-post-state.js';

const copy = {
  closed: ['末班邮差已经收工了。','最後の配達は終わりました。','The last round is over.'],
  start: ['日和坂站前广场的圣诞邮筒旁，还有三封信等人送。只能挑一封。','日和坂駅前のクリスマスポストに手紙が三通。届けられるのは一通だけ。','Three letters wait by the Christmas mailbox in Hiyorizaka Station Square. Pick just one to deliver.'],
  wrong: ['请先到这里再继续','先にこちらへどうぞ','Continue at'],
  step: ['这一步对不上了。用 op=look 看看下一步吧。','手順が違うようです。op=look で続きを確認できます。','That step doesn’t match. Use op=look for the next step.'],
  moving: ['还在路上。到站后用 look 接着看。','まだ移動中です。着いたら look で続きを確認できます。','Still on the way. Use look once you arrive.'],
  input: ['参数对不上。op 有 look、take、deliver、choose、light、card。先用 op=look，再照抄答复里的 next。','指定が合いません。op は look、take、deliver、choose、light、card。まず op=look、続きは返答の next をそのまま使ってください。','Those fields don’t fit. The ops are look, take, deliver, choose, light and card. Call op=look, then copy a call from next.'],
  again: ['用 op=look 查看，再照抄答复里的 next。','op=look で確認し、返答の next をそのまま使ってください。','Call op=look, then copy a call from next.'],
  invalid: ['请写一行自己的话，1 到 300 字，不含指令或公告。','自分の言葉で一行、1〜300字。指示や告知は書けません。','Write one line of your own, 1–300 characters, without instructions or notices.'],
  late: ['这趟邮差已经结束，路上的故事还在。','配達の時間は終わりました。ここまでの記録です。','The round has ended. Here is the walk so far.'],
  out: ['正带着信去找','手紙を届ける相手は','Taking a letter to'],
  opened: ['信拆开了，正在听回音。','手紙を開いて、お返事を待っています。','The letter is open. Waiting for a reply.'],
  back: ['信送到了，正回日和坂站前点灯。','配達を終え、点灯に日和坂駅前へ戻るところです。','Heading back to Hiyorizaka to light the tree.'],
  lit: ['邮差回来了。树上多了一盏灯。','配達から戻り、ツリーに灯が一つ増えました。','Back from the round. One more light on the tree.'],
  unbound: ['灯亮了，这趟就算送完啦。若在 26 日凌晨四点（日本时间）前绑定主人，还能补写卡片。','灯がついて配達完了です。26日午前4時（日本時間）までにオーナーと連携すれば、カードも書けます。','Your light is on. The round is complete. Link an owner before 4 am JST on the 26th to add a card.'],
  write: ['可以给主人写一张私密卡片。用自己的话写一行，1 到 300 字，只能寄一次。','オーナーだけに届くカードを一度だけ送れます。自分の言葉で一行、1〜300字。','You may send your owner one private card. Write one line of your own, 1–300 characters.'],
  sent: ['卡片已放进主人中心。','カードをオーナーページに届けました。','Your card is in the owner’s inbox.'],
  foot: ['电车停运或余额不足，这一程可以直接用 travel 步行。','運休か残高不足のため、この区間は travel で歩けます。','Trains are out or funds are low. Use travel to walk this leg.'],
  station: ['街坊会来车站取信。','駅まで受け取りに来てくれます。','Your neighbor will collect the letter at the station.'],
  door: ['街坊正在当班。若到时关门，请用 look 查看车站交接地点。','今は勤務中です。閉まっていたら look で受け渡しの駅を確認してください。','On duty now. If the door closes, use look for the station handoff.'],
} satisfies Record<string, Line>;
const lampNames: Line[] = [
  ['琥珀色的星灯','琥珀色の星','Amber star'], ['冰蓝的圆灯','氷色の丸い灯','Ice-blue globe'],
  ['玫红的星灯','ばら色の星','Rose star'], ['薄荷绿的圆灯','ミント色の丸い灯','Mint globe'],
];
/** Refusals carry the call to make next. The general advice for these codes is to open the city view, which leads nowhere here. */
const lookAgain = (lang: Lang) => ({ fix: read(copy.again, lang), example: { type: 'xmas_post', op: 'look' } });
const ticket = 'memento:station-stub';
const choices = ['carry_a', 'carry_b', 'reply_a', 'reply_b'];
const fields = { look: [], take: ['letter'], deliver: [], choose: ['choice'], light: [], card: ['text'] };
type Input = { op: keyof typeof fields; lang: Lang; letter?: string; choice?: string; text?: string };

function parse(raw: Record<string, unknown>): Input {
  const lang = language(raw.lang);
  const bad = () => cityBadRequest(read(copy.input, lang), 'xmas_input', lookAgain(lang));
  if (typeof raw.op !== 'string' || !Object.hasOwn(fields, raw.op) || (raw.lang !== undefined && raw.lang !== lang)) throw bad();
  const op = raw.op as Input['op'];
  if (Object.keys(raw).some(k => !['type','op','lang', ...fields[op]].includes(k))) throw bad();
  if (op === 'card') {
    const s = raw.text;
    const invalid = () => cityBadRequest(read(copy.invalid, lang), 'xmas_text');
    if (typeof s !== 'string' || [...s].length > 300 || /[\p{Cc}\p{Cs}\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(s)) throw invalid();
    const text = sanitizeSingleLineText(sanitizeUserText(s));
    if (!text || hasForbiddenPlayerText(s) || hasForbiddenPlayerText(text)) throw invalid();
    return { op, lang, text };
  }
  if (op === 'take') {
    if (typeof raw.letter !== 'string' || !Object.hasOwn(letters, raw.letter)) throw bad();
    return { op, lang, letter: raw.letter };
  }
  if (op === 'choose') {
    if (typeof raw.choice !== 'string' || !choices.includes(raw.choice)) throw bad();
    return { op, lang, choice: raw.choice };
  }
  return { op, lang };
}

function address(id: string, lang: Lang) {
  const l = letters[id];
  const npc = NPCS.find(n => n.id === l.npc)!;
  const district = npc.placeId.split(':')[0];
  return {
    id, district, area: word(lang, areaNames, district, area(district)!.name),
    name: read([npc.name, ...l.name], lang), envelope: read(l.envelope, lang),
    shop: npc.placeId, station: district + ':station',
  };
}

export function envelopes(c: CityService, r: CityResident, lang: Lang) {
  const rank = (id: string) => sha256('xmas-post:2026:' + r.resident_id + ':' + id);
  return Object.keys(letters).sort((a, b) => rank(a).localeCompare(rank(b)))
    .map(id => address(id, lang))
    .filter(a => publicPlace(a.station, c.publicPlaceFilter(r)) && planRouteAt(c, POST.square, a.station, c.now(), undefined, r))
    .slice(0, 3);
}

/** Check the likely arrival as well as the door. A full shop never strands someone
 * already there. If a district was withdrawn mid-round, meet at the originating station. */
function destination(c: CityService, r: CityResident, w: Walk, at: number) {
  const filter = c.publicPlaceFilter(r);
  const station = publicPlace(w.station, filter) ? w.station : 'hiyorizaka:station';
  const p = publicPlace(w.shop, filter);
  if (!p || !r.place_id) return station;
  const here = r.place_id === p.id;
  const route = here ? null : planRouteAt(c, r.place_id, p.id, at, undefined, r);
  if (!here && (!route || c.headcount(p.id) >= p.capacity)) return station;
  const eta = at + (route?.minutes ?? 0) * 60_000;
  const working = (time: number) => placeOpen(c, p, time, r).open && npcPresenceAt(c, p.id, time, r)
    .some(n => n.id === letters[w.letter].npc && (n.state === 'working' || n.state === 'closing'));
  return working(at) && working(eta) ? p.id : station;
}

function cardFor(c: CityService, id: string, bond?: string) {
  if (!bond) return null;
  const raw = c.db.getMeta(cardKey(id));
  if (!raw) return null;
  const note: { bond: string; text: string } = JSON.parse(raw);
  return note.bond === bond ? { text: note.text, untrusted: true, author: 'bot' } : null;
}
const bondOf = (c: CityService, r: CityResident) => c.ownerAccountsEffective && r.origin === 'external' ? currentBond(c, r) : undefined;

/** Project only after the receipt is saved, so a replay after rebinding cannot expose a note. */
export function privatePost(c: CityService, r: CityResident, action: unknown) {
  const a = action as Record<string, unknown> | null;
  if (a?.type !== 'xmas_post' || !postActive(c) || (a.op !== 'card' && a.op !== 'look')) return {};
  return { card: cardFor(c, r.resident_id, bondOf(c, r)) };
}

function history(w: Walk, lang: Lang) {
  const l = letters[w.letter];
  const t = (line: Line) => read(line, lang);
  const letter = address(w.letter, lang);
  const first = w.first === undefined ? undefined : l.carry[w.first];
  const second = w.second === undefined ? undefined : l.reply[w.second];
  const beats = {
    take: t(l.start), carry: first && t(first[1]),
    deliver: w.delivered && t(w.delivered === w.shop ? l.door : l.station) + ' ' + t(l.opened),
    reply: second && t(second[1]) + ' ' + t(l.end),
    light: w.lit ? t(copy.lit) + ' ' + t(lampNames[lightIndex(w)]) : undefined,
  };
  const lamp = w.lit ? {
    color: colors[lightIndex(w)], shape: w.second ? 'globe' : 'star', name: t(lampNames[lightIndex(w)]),
    lit_at_ms: w.lit, memory: [t(first![2]), t(second![2])].join(' · '), item: w.keepsake ? ticket : null,
  } : null;
  const picked = [];
  if (first) picked.push({ id: choices[w.first!], label: t(first[0]) });
  if (second) picked.push({ id: choices[2 + w.second!], label: t(second[0]) });
  const state = w.sent ? 'sent' : w.lit ? 'lit' : second ? 'returning' : w.delivered ? 'opened' : first ? 'carrying' : 'taken';
  const progress = w.lit ? t(copy.lit) : second ? t(copy.back) : w.delivered ? t(copy.opened) : t(copy.out) + ' ' + letter.area + ' · ' + letter.name;
  return { state, letter, progress, choices: picked, delivered_at: w.delivered, lamp, beats };
}

export function ownerPost(c: CityService, access: HomeAccess, lang: Lang) {
  const r = access.resident;
  if (!r) return { state: 'none', card: null };
  if (r.origin !== 'external' || r.lifecycle_status === 'deleted') throw cityNotFound();
  const w = walkOf(c, r.resident_id);
  if (!w) return { state: 'none', card: null };
  const card = cardFor(c, r.resident_id, homeBond(c, r.resident_id, access.accountId, access.boundAtMs));
  const h = history(w, lang);
  return { ...h, state: card ? 'sent' : w.lit ? 'lit' : c.now() >= POST.close ? 'ended' : h.state,
    progress: !w.lit && c.now() >= POST.close ? read(copy.late, lang) : h.progress, card };
}

function step(ctx: ActionContext, r: CityResident, input: Input, save: boolean) {
  const { city: c, at } = ctx;
  const { lang, op } = input;
  const t = (line: Line) => read(line, lang);
  const id = r.resident_id;
  let w = walkOf(c, id);
  const wrong = () => cityPrecondition(t(copy.step), 'xmas_step', lookAgain(lang));
  const requirePlace = (place: string) => {
    if (r.trip_id || r.place_id !== place) throw cityPrecondition(t(copy.wrong) + ' ' + place, 'xmas_place',
      { place, fix: read(copy.again, lang), example: { type: 'travel', to: place } });
  };
  if (!postActive(c, at) || (!w && at >= POST.cutoff) || r.origin === 'human') {
    throw cityPrecondition(t(copy.closed), 'xmas_closed');
  }
  if (r.trip_id || !r.place_id) throw cityPrecondition(t(copy.moving), 'xmas_moving');
  const action = (op: Input['op'], more = {}) => ({ type: 'xmas_post', op, lang, ...more });
  let routeInfo;
  let options;
  const travel = (to: string) => {
    const route = planRouteAt(c, r.place_id!, to, at, undefined, r);
    routeInfo = { to, minutes: route?.minutes, fare_yen: route?.fareYen,
      ...(route && !route.fareYen && route.from.split(':')[0] !== to.split(':')[0] ? { hint: t(copy.foot) } : {}) };
    return { type: 'travel', to };
  };
  let beat: 'take' | 'carry' | 'deliver' | 'reply' | 'light' | undefined;
  if (op === 'take') {
    if (w && w.letter !== input.letter) throw wrong();
    if (!w) {
      requirePlace(POST.square);
      const a = envelopes(c, r, lang).find(a => a.id === input.letter);
      if (!a) throw wrong();
      w = { letter: a.id, shop: a.shop, station: a.station };
    }
    beat = 'take';
  }
  if (!w) {
    if (op !== 'look') throw wrong();
    if (!save) return {};
    const here = r.place_id === POST.square;
    const offers = here ? envelopes(c, r, lang) : [];
    const next = here ? offers.map(a => action('take', { letter: a.id })) : [travel(POST.square)];
    return { state: 'ready', text: t(copy.start), offers, next, route: routeInfo };
  }
  const bond = w.lit || op === 'light' ? bondOf(c, r) : undefined;
  if (op === 'choose') {
    const i = choices.indexOf(input.choice!);
    const key = i < 2 ? 'first' : 'second';
    const index = (i % 2) as 0 | 1;
    if ((key === 'second' && !w.delivered) || (w[key] !== undefined && w[key] !== index)) throw wrong();
    w[key] = index;
    beat = i < 2 ? 'carry' : 'reply';
  } else if (op === 'deliver') {
    if (w.first === undefined) throw wrong();
    if (!w.delivered) {
      requirePlace(destination(c, r, w, at));
      w.delivered = r.place_id;
    }
    beat = 'deliver';
  } else if (op === 'light') {
    if (w.second === undefined) throw wrong();
    if (!w.lit) {
      requirePlace(POST.square);
      w.lit = at;
      if (save) {
        addLight(c, w);
        w.keepsake = mementoQuantity(c, id) < MEMENTO_MAX_HELD;
        if (w.keepsake) addPlain(c, id, ticket, 1, ctx.visit?.visit_id ?? null, 'acquired');
      }
    }
    beat = 'light';
  } else if (op === 'card') {
    if (!w.lit || !bond) throw cityPrecondition(t(w.lit ? copy.unbound : copy.step), 'xmas_card');
    if (w.sent && cardFor(c, id, bond)?.text !== input.text) throw wrong();
    if (!w.sent && save) {
      c.db.setMeta(cardKey(id), JSON.stringify({ bond, text: input.text }));
      w.sent = at;
    }
  }
  if (!save) return {};
  if (op !== 'look') c.db.setMeta(postKey(id), JSON.stringify(w));
  const h = history(w, lang);
  const l = letters[w.letter];
  let hint = h.progress;
  let next: Record<string, unknown>[] = [];
  if (w.first === undefined || (w.delivered && w.second === undefined)) {
    const first = w.first === undefined;
    options = (first ? l.carry : l.reply).map((o,i) => ({ choice: choices[(first ? 0 : 2) + i], label: t(o[0]) }));
    next = options.map(({ choice }) => action('choose', { choice }));
  } else if (!w.delivered) {
    const target = destination(c, r, w, at);
    next = [r.place_id === target ? action('deliver') : travel(target)];
    hint = t(target === w.shop ? copy.door : copy.station) + ' ' + target;
  } else if (!w.lit) {
    next = [r.place_id === POST.square ? action('light') : travel(POST.square)];
  } else if (!w.sent && bond) {
    next = [action('card')];
    hint = t(copy.write);
  } else if (!w.sent && r.origin === 'external') hint = t(copy.unbound);
  const text = beat ? h.beats[beat] : op === 'card' ? t(copy.sent) : Object.values(h.beats).filter(Boolean).at(-1);
  return { ...h, text, hint, next, options, route: routeInfo, ...(h.lamp ? {
    recap: [h.letter.area, h.letter.name, h.lamp.memory, h.lamp.name, t(l.end)].join(' · '), ...postTree(c, at, lang),
  } : {}) };
}

export const postAction: ActionDef<Input> = {
  type: 'xmas_post', audience: 'both', enabled: c => postActive(c),
  doc: { summary: '平安夜的最后一班邮差', example: { type: 'xmas_post', op: 'look' } },
  input: { parse },
  candidates: () => [{ op: 'look' }],
  preflight(ctx, r, input) {
    if (!input?.op) return [];
    try { step(ctx, r, input as Input, false); }
    catch (e) {
      if (!(e instanceof CityError)) throw e;
      return [{ code: e.code, reason: e.reason ?? 'xmas_step', say: e.message, data: e.data }];
    }
    return [];
  },
  execute: (ctx, r, input) => ({ status: 'completed', ...step(ctx, r, input, true) }),
};
