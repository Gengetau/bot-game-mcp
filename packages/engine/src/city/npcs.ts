import { createHash } from 'node:crypto';
import type { Row } from '../core/sqlite.js';
import { localParts } from '../core/time.js';
import { openAt, publicPlace, type Place } from './catalog.js';
import { yesterdayChronicle } from './chronicle.js';
import { cityBadRequest, cityPrecondition } from './errors.js';
import { MOUNTED_CONTENT_PACKS } from './packs/index.js';
import { HIYORIZAKA_NPC_PACK } from './packs/npcs-hiyorizaka.js';
import { KUMOMINATO_NPC_PACK } from './packs/npcs-kumominato.js';
import { RYOKOGAI_NPC_PACK } from './packs/npcs-ryokogai.js';
import { SHINONOME_NPC_PACK } from './packs/npcs-shinonome.js';
import { SUMIZOMECHO_NPC_PACK } from './packs/npcs-sumizomecho.js';
import type { NpcLinePool, NpcRole, NpcSpec } from './packs/types.js';
import { activeEventHooksAt, regionStationBoard } from './region-events.js';
import type { CityResident, CityService } from './service.js';
import { treatEventHookAt, type TreatEventHook } from './treats.js';
import { checkHouseFinanceEligibility } from './wallet-migration.js';
import { weatherOf } from './weather.js';

export const NPC_TOPICS = ['greet', 'weather', 'book', 'drink', 'table', 'event', 'station', 'chronicle'] as const;
export type NpcTopic = (typeof NPC_TOPICS)[number];
export type NpcState = 'prep' | 'working' | 'break' | 'closing' | 'walking_home' | 'sheltering' | 'off';
export interface NpcEventHook {
  key: `evt:${string}:${string}`;
  npc_role_hints: readonly NpcRole[];
}
interface NpcWeather {
  rain: boolean;
  minuteOfDay?: number;
}
export interface NpcPresence {
  id: string;
  name: string;
  role_key: NpcRole;
  state: Exclude<NpcState, 'off'>;
  line: string;
  note?: string;
}
interface PresenceContext {
  spec: NpcSpec;
  tempC?: number;
  state: NpcPresence['state'];
  rain: boolean;
  minute: number;
  eventHook?: NpcEventHook;
  treatHook?: TreatEventHook;
  /** 当前视角是否有资格直接领取待用饮品；为 false 时仅告知店里还有待用的杯，不承诺能领。 */
  treatClaimable?: boolean;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const COOLDOWN = 30 * MINUTE;
const TURN_GAP = 10 * MINUTE;
export const NPCS: readonly NpcSpec[] = [
  ...RYOKOGAI_NPC_PACK.npcs,
  ...KUMOMINATO_NPC_PACK.npcs,
  ...HIYORIZAKA_NPC_PACK.npcs,
  ...SHINONOME_NPC_PACK.npcs,
  ...SUMIZOMECHO_NPC_PACK.npcs,
  ...MOUNTED_CONTENT_PACKS.flatMap((pack) => pack.npcs ?? []),
];
const npcById: ReadonlyMap<string, NpcSpec> = new Map(NPCS.map((npc) => [npc.id, npc]));
// 话题和偏好沿用记忆槽的白名单。没有专门话题的角色也会在第二次招呼时聊自己的行当。
type Specialty = Exclude<NpcTopic, 'greet' | 'weather' | 'event'>;
const specialties: Record<NpcRole, readonly Specialty[]> = {
  bookseller: ['book'], barista: ['drink'], chaya_host: ['table'], station_staff: ['station', 'chronicle'],
  baker: [], florist: [], sento_keeper: [], librarian: ['book'], shrine_keeper: [], shopkeeper: [],
  conbini_clerk: [], pier_staff: [], gallery_staff: [], exchange_clerk: [], dyer: [], usher: [],
};
const otherTopic: Record<Specialty, string> = {
  book: '挑书我可说不准，书店里那位一天到晚跟书打交道，比我有眼光。',
  drink: '饮品的口味我不大在行，还是吧台那边的人分得清。',
  table: '牌桌上的规矩我记不全，茶屋掌柜比我熟得多。',
  station: '车次我怕记岔了，站里当班的那位有时刻表。',
  chronicle: '昨天的编年史贴出来没有，站务员比我清楚。',
};
const favoriteItem: Partial<Record<Specialty, 'paperback' | 'coffee'>> = { book: 'paperback', drink: 'coffee' };

export function npcTopicFor(role: NpcRole, topic: NpcTopic) {
  if (topic === 'greet' || topic === 'weather' || topic === 'event') return { kind: 'common' } as const;
  if (!specialties[role].includes(topic)) return { kind: 'other', line: otherTopic[topic] } as const;
  return { kind: 'specialty', favorite: favoriteItem[topic] ?? null } as const;
}

const rel = (minute: number, open: number): number => (minute - open + 1440) % 1440;
const clockMinute = (at: number): number => Math.floor(((at + 9 * 60 * MINUTE) % DAY + DAY) % DAY / MINUTE);

function eventFor(spec: NpcSpec, hooks: readonly NpcEventHook[]): NpcEventHook | undefined {
  return hooks.filter((hook) => hook.npc_role_hints.includes(spec.role_key)).sort((a, b) => a.key.localeCompare(b.key))[0];
}

/** 纯状态推导：错过的时段不补跑、不写库；事件只调整当班的休息窗口，不延长班次。 */
export function deriveNpcState(
  spec: NpcSpec,
  at: number,
  weather: NpcWeather,
  eventHooks: readonly NpcEventHook[],
  crowdCount: number,
): NpcState {
  const open = spec.shift[0];
  const since = rel(weather.minuteOfDay ?? clockMinute(at), open);
  const duration = rel(spec.shift[1], open);
  if (since >= 1440 - 20) return 'prep';
  if (since >= duration + 20) return 'off';
  if (since >= duration) return weather.rain ? 'sheltering' : 'walking_home';
  if (since >= duration - 15) return 'closing';
  const rest = rel(spec.breakAt, open);
  if (since >= rest && since < rest + 15 && crowdCount < 4 && !eventFor(spec, eventHooks)) return 'break';
  return 'working';
}

// 站务看本区动态板，店员只响应发生在自己店里的活动。活动正文不进入台词。
function eventHooksAt(c: CityService, p: Place, at: number): readonly NpcEventHook[] {
  if (!c.regionEventsEffective) return [];
  if (p.type === 'station' && regionStationBoard(c, p.area, at)) {
    return [{ key: `evt:${p.area}:board`, npc_role_hints: ['station_staff'] }];
  }
  return activeEventHooksAt(c, p.id, at).map(({ slug }) => ({
    key: `evt:${slug}:main`,
    npc_role_hints: slug === 'shiorido-bag' ? ['bookseller'] : [],
  }));
}

type NpcViewer = Pick<CityResident, 'origin'> & Partial<Pick<CityResident, 'resident_id'>>;

function liveContext(
  c: CityService,
  spec: NpcSpec,
  at: number,
  viewer?: NpcViewer,
): PresenceContext | undefined {
  const scope = c.publicPlaceFilter(viewer);
  const p = publicPlace(spec.placeId, scope);
  if (!p) return undefined;
  // 公休当天整班取消，归途也不出现。栞堂和喫茶保留原有的店前备班、檐下避雨。
  if (p.closedWeekdays?.includes(localParts(c.params.timezone, at).weekday)) return;
  const weather = weatherOf(c, p.area);
  const rain = weather?.rain === true;
  const minute = c.minuteOfDay(at);
  const hooks = eventHooksAt(c, p, at);
  // 店铺目录有固定营业时间时直接跟它走；茶屋和站务使用内容包指定班次。
  const localMinute = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const scheduled: NpcSpec = p.hours ? { ...spec, shift: [localMinute(p.hours.open), localMinute(p.hours.close)] } : spec;
  const state = deriveNpcState(scheduled, at, { rain, minuteOfDay: minute }, hooks, c.presentAt(spec.placeId).length);
  if (state === 'off' || (state === 'walking_home' && spec.routePlaceId && !publicPlace(spec.routePlaceId, scope))) return;
  if (state !== 'walking_home' && spec.role_key !== 'bookseller' && spec.role_key !== 'barista' && !openAt(p, minute)) return;
  const hook = eventFor(spec, hooks);
  // 待用饮品台词钩子：仅在店长在岗（working）、有未过期可领杯、city.treats 有效且角色匹配时生效；
  // 室友视角（origin === 'house'）复用 checkHouseFinanceEligibility 核验资格：
  // 开关未开时回退普通台词；开关已开但未迁移/冻结/差事隔离时只告知「店里还有待用的杯」，不承诺能领。
  let allowTreatHook = state === 'working' && spec.role_key === 'barista';
  let treatClaimable = true;
  if (allowTreatHook && viewer?.origin === 'house') {
    if (!viewer.resident_id) {
      allowTreatHook = c.financeHouseEnabled;
      treatClaimable = false;
    } else {
      const elig = checkHouseFinanceEligibility(c, { resident_id: viewer.resident_id, origin: viewer.origin });
      if (!elig.eligible) {
        if (elig.reason === 'finance_house_disabled') {
          allowTreatHook = false;
        } else {
          treatClaimable = false;
        }
      }
    }
  }
  const rawTreatHook = allowTreatHook ? treatEventHookAt(c, spec.placeId, at) : null;
  const treatHook = rawTreatHook?.npc_role_hints.some(role => role === spec.role_key) ? rawTreatHook : undefined;
  return {
    spec, state, tempC: weather?.temp_c, rain, minute,
    ...(hook ? { eventHook: hook } : {}),
    ...(treatHook ? { treatHook, treatClaimable } : {}),
  };
}

function presentPlace(ctx: PresenceContext): string {
  return ctx.state === 'walking_home' ? ctx.spec.routePlaceId ?? ctx.spec.placeId : ctx.spec.placeId;
}

function linePool(ctx: PresenceContext, topic: NpcTopic, tier: number, round: number): NpcLinePool {
  if (round === 3) return 'farewell';
  switch (ctx.state) {
    case 'prep': return 'morning';
    case 'break': return 'break';
    case 'closing': return 'closing';
    case 'walking_home': return 'route';
    case 'sheltering': return 'weather';
  }
  if (ctx.eventHook && (topic === 'event' || topic === 'greet')) return 'event';
  if (ctx.rain && (topic === 'weather' || topic === 'greet')) return 'weather';
  if (topic !== 'greet' || (round === 2 && !specialties[ctx.spec.role_key].length)) return 'specialty';
  if (tier >= 1) return 'familiar';
  // 十点以后才开门的店没有「上午」，开门后头一个小时用开门台词。
  const opening = ctx.spec.shift[0] > 10 * 60 ? ctx.spec.shift[0] + 60 : 11 * 60;
  return ctx.minute < opening ? 'morning' : 'welcome';
}

function pickLine(ctx: PresenceContext, topic: NpcTopic, tier: number, key: string, round = 1): string {
  const noticeOnly = ctx.treatClaimable === false;
  const treatLines = noticeOnly
    ? (ctx.spec.lines.treatNotice ?? ['店里还有待用的杯，先慢慢坐吧。'])
    : ctx.spec.lines.treat;
  if (
    round !== 3 &&
    ctx.state === 'working' &&
    ctx.treatHook &&
    treatLines &&
    treatLines.length > 0 &&
    (topic === 'greet' || topic === 'drink' || (topic === 'event' && !ctx.eventHook))
  ) {
    // 仅从待用饮品固定台词表取模选择，绝不拼接留杯人姓名或玩家留言原文。
    const poolTag = noticeOnly ? 'treat_notice' : 'treat';
    const seed = createHash('sha256')
      .update(JSON.stringify([key, ctx.spec.id, ctx.state, poolTag, ctx.rain, ctx.treatHook.slot, tier]))
      .digest();
    return treatLines[seed.readUInt32BE(0) % treatLines.length]!;
  }
  if (round !== 3) {
    if (topic === 'event' && !ctx.eventHook) return '这会儿我还没听到活动的消息。';
    if (topic === 'weather' && !ctx.rain) {
      if (ctx.tempC === undefined) return '我这儿还没收到天气消息。';
      return ctx.tempC <= 10 ? '眼下没下雨，外头倒有些凉。' : '这会儿外面没下雨。';
    }
  }
  const pool = linePool(ctx, topic, tier, round);
  const lines = ctx.spec.lines[pool];
  // 只从固定台词表选择。日期、身份和槽位只参与取模，不进入文字。
  const seed = createHash('sha256').update(JSON.stringify([key, ctx.spec.id, ctx.state, pool, ctx.rain, ctx.eventHook?.key ?? '', tier])).digest();
  return lines[seed.readUInt32BE(0) % lines.length]!;
}

const lifeDateAt = (c: CityService, at: number): string => c.today(at - 5 * 60 * MINUTE);
const dayKey = (date: string): number => Number(date.replaceAll('-', ''));

export function npcPresenceAt(
  c: CityService,
  placeId: string,
  at = c.now(),
  viewer?: NpcViewer,
): NpcPresence[] {
  if (!c.npcEffective) return [];
  return NPCS.flatMap((spec) => {
    if (spec.placeId !== placeId && spec.routePlaceId !== placeId) return [];
    const ctx = liveContext(c, spec, at, viewer);
    if (!ctx || presentPlace(ctx) !== placeId) return [];
    const note = ctx.state === 'walking_home' && spec.routeVia === 'ryokogai:east'
      ? '正从东口回家。'
      : ctx.state === 'sheltering' ? '在屋檐下避雨。' : undefined;
    return [{
      id: spec.id, name: spec.name, role_key: spec.role_key, state: ctx.state,
      line: pickLine(ctx, 'greet', 0, lifeDateAt(c, at)), ...(note ? { note } : {}),
    }];
  });
}

export interface NpcInput { npcId: string; topic: NpcTopic }
export function parseNpcInput(raw: Record<string, unknown>): NpcInput {
  if (Object.keys(raw).some((key) => !['type','npc_id','topic'].includes(key))) {
    throw cityBadRequest('只能提供 NPC 编号和预设话题，不收自由文本。', 'npc_bad_input');
  }
  if (typeof raw.npc_id !== 'string' || !/^npc:[a-z0-9-]{1,64}$/.test(raw.npc_id)) {
    throw cityBadRequest('请提供场所视图里的 npc_id。', 'npc_bad_input');
  }
  const topic = raw.topic === undefined ? 'greet' : raw.topic;
  if (typeof topic !== 'string' || !NPC_TOPICS.includes(topic as NpcTopic)) {
    throw cityBadRequest('请从预设话题里选择，不收自由文本。', 'npc_bad_topic');
  }
  return { npcId: raw.npc_id, topic: topic as NpcTopic };
}

interface MemorySlot extends Row {
  npc_id: string;
  visit_count: number;
  familiarity_tier: number;
  tier_upgraded_at: number;
  fav_item_id: string | null;
  last_topic_tag: NpcTopic;
  last_seen_at: number;
  round_count: number;
  cooldown_until: number;
  day_key: number;
  daily_rounds: number;
}

function readSlot(c: CityService, r: string, npc: string): MemorySlot | undefined {
  return c.db.get<MemorySlot>('SELECT * FROM npc_memory_slots WHERE resident_id = ? AND npc_id = ?', r, npc);
}

type NpcIssue = { reason: string; say: string; until_ms?: number };
export function npcIssue(c: CityService, r: CityResident, input: NpcInput, at: number): NpcIssue | undefined {
  const spec = npcById.get(input.npcId);
  const ctx = spec ? liveContext(c, spec, at, r) : undefined;
  if (!c.npcEffective || !ctx || !r.in_city || !r.place_id || r.trip_id || presentPlace(ctx) !== r.place_id) {
    return { reason: 'npc_not_here', say: '这位店员没有在这里值班。' };
  }
  const slot = readSlot(c, r.resident_id, input.npcId);
  if (slot && slot.cooldown_until > at) {
    return { reason: 'npc_cooldown', say: '店员在休息，过一会儿再找她吧。', until_ms: slot.cooldown_until };
  }
  const total = c.db.scalar('SELECT COALESCE(SUM(daily_rounds),0) FROM npc_memory_slots WHERE resident_id = ? AND day_key = ?', r.resident_id, dayKey(lifeDateAt(c, at)));
  if (total >= c.npcDailyLimit) return { reason: 'npc_daily_limit', say: '今天已经和店员聊过不少，明天再来。' };
}

export function talkNpc(c: CityService, r: CityResident, input: NpcInput, at = c.now()): Record<string, unknown> {
  return c.commit(() => talkNpcInTransaction(c, r, input, at));
}

function talkNpcInTransaction(c: CityService, r: CityResident, input: NpcInput, at: number): Record<string, unknown> {
  const issue = npcIssue(c, r, input, at);
  if (issue) throw cityPrecondition(issue.say, issue.reason, issue.until_ms ? { until_ms: issue.until_ms } : undefined);
  const ctx = liveContext(c, npcById.get(input.npcId)!, at, r)!;
  const before = readSlot(c, r.resident_id, input.npcId);
  const date = lifeDateAt(c, at);
  const key = dayKey(date);
  const newConversation = !before || before.round_count >= 3 || at - before.last_seen_at >= TURN_GAP;
  const count = (before?.visit_count ?? 0) + (newConversation ? 1 : 0);
  const round = newConversation ? 1 : before!.round_count + 1;
  const final = round === 3;
  const previousTier = before?.familiarity_tier ?? 0;
  const threshold = [2, 5, 10][previousTier];
  const upgraded = threshold !== undefined && count >= threshold && (!before?.tier_upgraded_at || at - before.tier_upgraded_at >= DAY);
  const tier = previousTier + (upgraded ? 1 : 0);
  const topic = npcTopicFor(ctx.spec.role_key, input.topic);
  const favorite = before?.last_topic_tag === input.topic && topic.kind === 'specialty' ? topic.favorite : null;
  const favored = favorite ?? before?.fav_item_id ?? null;
  const todayRounds = (before?.day_key === key ? before.daily_rounds : 0) + 1;
  const cooldown = final ? at + COOLDOWN : 0;
  let line: string;
  if (!final && topic.kind === 'other') {
    line = topic.line;
  } else if (!final && ctx.state === 'working' && input.topic === 'chronicle') {
    line = yesterdayChronicle(c, at) ? '昨日编年史已贴在站务动态板上。' : '站务动态板暂未贴出昨日编年史。';
  } else {
    line = pickLine(ctx, input.topic, tier, `${date}:${count}:${round}`, round);
  }
  c.db.run(
    `INSERT INTO npc_memory_slots(npc_id,resident_id,visit_count,familiarity_tier,tier_upgraded_at,fav_item_id,last_topic_tag,last_seen_at,round_count,cooldown_until,day_key,daily_rounds)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(npc_id,resident_id) DO UPDATE SET visit_count=excluded.visit_count,familiarity_tier=excluded.familiarity_tier,
      tier_upgraded_at=excluded.tier_upgraded_at,fav_item_id=excluded.fav_item_id,last_topic_tag=excluded.last_topic_tag,
      last_seen_at=excluded.last_seen_at,round_count=excluded.round_count,cooldown_until=excluded.cooldown_until,
      day_key=excluded.day_key,daily_rounds=excluded.daily_rounds`,
    input.npcId,r.resident_id,count,tier,upgraded ? at : before?.tier_upgraded_at ?? 0,favored,input.topic,at,round,cooldown,key,todayRounds,
  );
  const projection = { npc_id: ctx.spec.id, name: ctx.spec.name, role_key: ctx.spec.role_key, state: ctx.state, line, closing: final };
  c.emitTo([r.resident_id], 'npc_dialogue', { ...projection, life_date: date }, at);
  return { status: 'completed', ...projection };
}

export function npcMomentsFor(c: CityService, residentId: string, lifeDate: string): string[] {
  if (!c.npcEffective || !/^\d{4}-\d{2}-\d{2}$/.test(lifeDate)) return [];
  // 私有事件已保留当时的固定台词；随后更新记忆槽也不会改掉昨天的素材。
  return c.db.all<{ line: string }>(
    `SELECT json_extract(projection, '$.line') AS line
       FROM resident_events
       WHERE resident_id = ? AND type = 'npc_dialogue' AND json_extract(projection, '$.life_date') = ?
       ORDER BY occurred_at DESC, cursor DESC LIMIT 4`,
    residentId, lifeDate,
  ).map((row) => row.line);
}
