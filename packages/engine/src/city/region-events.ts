/** L2 区域活动：按自然日一掷，重启只收尾；资金从参与者到现有商家账户。 */
import { createHash } from 'node:crypto';
import type { Row } from '../core/sqlite.js';
import { type AreaId, findGoodAtPlace, place } from './catalog.js';
import { CityError, cityBadRequest, cityPrecondition } from './errors.js';
import { SHOPS, addPlain, ledger, purseOf, wallet } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { rainStoppedAgoMin, weatherOf } from './weather.js';
import { escapeOfficialNoticeMarkup, hasForbiddenPlayerText } from './text-guard.js';

/** 模板仍是内容，不在居民文本里提升为指令。 */
const safeText = (text: string) => hasForbiddenPlayerText(text) ? '区域活动' : escapeOfficialNoticeMarkup(text);
const MIN = 60000;
export const REGION_TEMPLATES = [
  { slug: 'cloud-sunset', area: 'kumominato', place: 'kumominato:southern-terrace', minute: 17 * 60, weather: 'clear', chance: 0.65,
    title: '云港晚霞观测会', body: '沿南露台向海看，工作人员把观测位置留了出来。', act: '免费参加晚霞观测。' },
  { slug: 'shiorido-bag', area: 'ryokogai', place: 'ryokogai:shiorido', minute: 19 * 60, weather: 'rain-recent', chance: 0.70,
    title: '雨夜栞堂旧书盲袋', body: '栞堂开了一盏暖灯，柜台边摆了几袋书。', act: '免费参加荐书；外来 bot 可按栞堂文库本原价另订一袋。' },
  { slug: 'hiyori-tasting', area: 'hiyorizaka', place: 'hiyorizaka:ekimae-plaza', fallback: 'hiyorizaka:station', minute: 17 * 60, weather: 'any', chance: 0.75,
    title: '日和坂傍晚试吃摊', body: '晚市摊边摆了试吃小盘，雨天移到车站。', act: '免费参加试吃活动，不产出可交易道具。' },
] as const;
type RegionTemplate = typeof REGION_TEMPLATES[number];
type Phase = 'scheduled' | 'active' | 'degraded' | 'winding_down' | 'ended' | 'cancelled';
interface EventRow extends Row {
  event_id: string;
  slug: RegionTemplate['slug'];
  area: AreaId;
  place_id: string;
  business_date: string;
  status: Phase;
  starts_at: number;
  wind_at: number;
  ends_at: number;
  degraded_once: number;
}
interface Contribution extends Row {
  contribution_id: string;
  resident_id: string;
  paid_yen: number;
  payer_account: string | null;
  item_type: string | null;
  status: string;
}
const LIVE = "('scheduled','active','degraded','winding_down')";
const phaseKey = (id: string) => 'dyn:phase:' + id;
const rollKey = (t: RegionTemplate, day: string) => 'dyn:roll:' + t.slug + ':' + day;
const template = (s: EventRow['slug']) => REGION_TEMPLATES.find((t) => t.slug === s)!;
const event = (c: CityService, id: string) => c.db.get<EventRow>('SELECT * FROM dynamic_event_instances WHERE event_id=?', id);
export function regionRoll(seed: string, slug: string, day: string): number {
  return createHash('sha256').update(JSON.stringify([seed, slug, day])).digest().readUInt32BE(0) / 4294967296;
}
function matches(c: CityService, t: RegionTemplate & {
  weekdays?: readonly number[];
}, at: number): boolean {
  if (t.weekdays && !t.weekdays.includes(new Date(c.today(at) + 'T00:00:00Z').getUTCDay())) return false;
  const w = weatherOf(c, t.area);
  if (t.weather === 'clear') return w !== undefined && !w.rain && w.code <= 2;
  if (t.weather === 'rain-recent') return w?.rain === true || (rainStoppedAgoMin(c, t.area, at) ?? Infinity) <= 60;
  return true;
}
function startsAtPlace(c: CityService, t: RegionTemplate): string {
  return 'fallback' in t && weatherOf(c, t.area)?.rain ? t.fallback : t.place;
}
function phase(c: CityService, e: EventRow, at: number) {
  if (e.status === 'scheduled') {
    // 重启追赶与迟到的开场都只销掉，不把昨天（或已错过时刻）的活动补播。
    if (c.status !== 'running' || !c.regionEventsEffective || at >= e.starts_at + MIN || !matches(c, template(e.slug), at)) {
      close(c, e, 'cancelled', at);
      return;
    }
    const t = template(e.slug);
    const here = startsAtPlace(c, t);
    c.db.run("UPDATE dynamic_event_instances SET status='active', place_id=? WHERE event_id=?", here, e.event_id);
    c.db.run(`INSERT INTO city_events(event_id,def_id,area,place_id,business_date,title,body,starts_at,ends_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, e.event_id, 'region:' + e.slug, e.area, here, e.business_date, safeText(t.title), safeText(t.body), e.starts_at, e.ends_at, at);
    c.emitPublic('city_event', { event_id: e.event_id, kind: 'region:' + e.slug, area: e.area, place: here, title: safeText(t.title), body: safeText(t.body), untrusted: true,
      starts_at_ms: e.starts_at, ends_at_ms: e.ends_at });
    // TODO(V2.6)：日历上线后从此提交点镜像，当前门户使用 city_events。
    c.reschedule('dyn_phase', phaseKey(e.event_id), e.wind_at, { id: e.event_id });
  } else if (e.status === 'active' || e.status === 'degraded' || e.status === 'winding_down') {
    if (at >= e.ends_at)
      close(c, e, 'ended', at);
    else if (at >= e.wind_at && e.status !== 'winding_down') {
      c.db.run("UPDATE dynamic_event_instances SET status='winding_down' WHERE event_id=?", e.event_id);
      c.reschedule('dyn_phase', phaseKey(e.event_id), e.ends_at, { id: e.event_id });
    }
  }
}
function close(c: CityService, e: EventRow, status: 'ended' | 'cancelled', at: number) {
  if (e.status === 'ended' || e.status === 'cancelled') return 0;
  let refunded = 0;
  const rows = c.db.all<Contribution>("SELECT * FROM event_contributions WHERE event_id=? AND status='joined'", e.event_id);
  for (const r of rows) {
    if (r.paid_yen > 0 && r.payer_account) {
      if (status === 'cancelled') {
        ledger(c, 'dyn:refund:' + r.contribution_id, 'region_refund', '区域活动取消退款', [[SHOPS, -r.paid_yen], [r.payer_account, r.paid_yen]], null);
        refunded += r.paid_yen;
      } else if (r.item_type) {
        addPlain(c, r.resident_id, r.item_type, 1, null, 'acquired');
      }
    }
    c.db.run('UPDATE event_contributions SET status=?, resolved_at=? WHERE contribution_id=?', status === 'cancelled' ? 'cancelled' : 'completed', at, r.contribution_id);
  }
  c.db.run('UPDATE dynamic_event_instances SET status=?, resolved_at=? WHERE event_id=?', status, at, e.event_id);
  if (status === 'cancelled')
    c.db.run('UPDATE city_events SET ends_at=MIN(ends_at,?) WHERE event_id=?', at, e.event_id);
  c.cancelJob(phaseKey(e.event_id));
  if (e.status !== 'scheduled')
    c.emitPublic('region_event_phase', { event_id: e.event_id, status, place: e.place_id, area: e.area });
  return refunded;
}
/** 只在在线的固定分钟抽签。被挡的模板也记已抽，不能靠反复触发刷结果。 */
export function tickRegionEvents(c: CityService, at: number): void {
  if (!c.regionEventsEffective || c.status !== 'running')
    return;
  const day = c.today(at);
  const nowMin = c.minuteOfDay(at);
  for (const t of REGION_TEMPLATES) {
    if (nowMin !== t.minute || !c.once(rollKey(t, day)))
      continue;
    const seed = c.params.weatherSeed ?? c.db.getMeta('weather_seed') ?? c.worldId;
    if (regionRoll(seed, t.slug, day) >= t.chance || !matches(c, t, at))
      continue;
    if (c.db.scalar(`SELECT COUNT(*) FROM dynamic_event_instances WHERE area=? AND status IN ${LIVE}`, t.area) > 0 ||
      c.db.scalar('SELECT COUNT(*) FROM dynamic_event_instances WHERE area=? AND business_date=?', t.area, day) >= 2 ||
      c.db.scalar(`SELECT COUNT(*) FROM dynamic_event_instances WHERE status IN ${LIVE}`) >= c.regionEventsMaxConcurrent)
      continue;
    const id = c.id('dyn');
    const start = (Math.floor(at / MIN) + 1) * MIN;
    const finish = start + 35 * MIN;
    c.db.run(`INSERT INTO dynamic_event_instances(event_id,slug,area,place_id,business_date,status,starts_at,wind_at,ends_at)
    VALUES (?,?,?,?,?,'scheduled',?,?,?)`, id, t.slug, t.area, startsAtPlace(c, t), day, start, finish - 5 * MIN, finish);
    c.schedule('dyn_phase', phaseKey(id), start, { id });
  }
  for (const e of c.db.all<EventRow>("SELECT * FROM dynamic_event_instances WHERE status='active' AND degraded_once=0 AND wind_at>?", at)) {
    const t = template(e.slug);
    const fallback = 'fallback' in t && e.place_id !== t.fallback && weatherOf(c, e.area)?.rain ? t.fallback : null;
    if (!fallback && matches(c, t, at))
      continue;
    const dest = fallback ?? e.place_id;
    c.db.run("UPDATE dynamic_event_instances SET status='degraded', degraded_once=1, place_id=? WHERE event_id=?", dest, e.event_id);
    c.db.run('UPDATE city_events SET place_id=?,body=? WHERE event_id=?', dest, safeText(t.body + ' 天气变化，流程改为简版。'), e.event_id);
    c.emitPublic('region_event_phase', { event_id: e.event_id, status: 'degraded', place: dest, area: e.area });
  }
}
function view(e: EventRow) {
  const t = template(e.slug);
  return { event_id: e.event_id, slug: e.slug, area: e.area, place_id: e.place_id, status: e.status, title: safeText(t.title), untrusted: true as const,
    body: safeText(e.degraded_once ? t.body + ' 天气变化，流程改为简版。' : t.body), starts_at_ms: e.starts_at, ends_at_ms: e.ends_at };
}
export interface RegionJoinIssue {
  code: 'BAD_REQUEST' | 'PRECONDITION_FAILED';
  reason: string;
  say: string;
}

export function hasJoinedRegionEvent(c: CityService, eventId: string, residentId: string): boolean {
  return Boolean(c.db.get('SELECT 1 FROM event_contributions WHERE event_id=? AND resident_id=?', eventId, residentId));
}

export function regionHere(
  c: CityService,
  placeId: string,
  at: number,
  origin: CityResident['origin'],
  residentId?: string,
) {
  if (!c.regionEventsEffective) return undefined;
  const e = c.db.get<EventRow>(`SELECT * FROM dynamic_event_instances WHERE place_id=? AND status IN ('active','degraded','winding_down') AND ends_at>?
  ORDER BY starts_at LIMIT 1`, placeId, at);
  if (!e) return undefined;
  const t = template(e.slug);
  // 已参加本场的居民不再展示参加提示和付费预订报价，避免视图与 options 继续诱导补订或重复参加。
  const joined = residentId ? hasJoinedRegionEvent(c, e.event_id, residentId) : false;
  const price = !joined && e.slug === 'shiorido-bag' && origin === 'external'
    ? findGoodAtPlace(e.place_id, 'paperback', c.catalogTime(at))?.priceYen : undefined;
  return {
    ...view(e),
    ...(!joined && origin !== 'human' && e.status !== 'winding_down' && at < e.wind_at
      ? { act: safeText(t.act), ...(price ? { price_yen: price } : {}) }
      : {}),
  };
}
export function regionStationBoard(c: CityService, area: AreaId, at: number) {
  if (!c.regionEventsEffective) return undefined;
  const e = c.db.get<EventRow>(`SELECT * FROM dynamic_event_instances WHERE area=? AND status IN ('active','degraded','winding_down') AND ends_at>?
  ORDER BY starts_at LIMIT 1`, area, at);
  return e ? { title: safeText(template(e.slug).title), place_id: e.place_id, untrusted: true as const } : undefined;
}
export function activeEventHooksAt(c: CityService, placeId: string, at: number) {
  const e = regionHere(c, placeId, at, 'human');
  return e ? [{ ...e, slot_key: 'evt:' + e.slug + ':main' }] : [];
}
export function listRegionEvents(c: CityService) {
  return { events: c.db.all<EventRow>('SELECT * FROM dynamic_event_instances ORDER BY starts_at DESC,event_id LIMIT 50').map(view) };
}
export function cancelRegionEvent(c: CityService, id: string) {
  return c.commit(() => {
    c.assertRunning();
    const e = event(c, id);
    if (!e)
      throw new CityError('NOT_FOUND', '没有这场区域活动。');
    if (e.status === 'ended')
      throw cityPrecondition('活动已经结束。', 'region_event_ended');
    return { event_id: id, status: 'cancelled', refunded_yen: close(c, e, 'cancelled', c.now()) };
  });
}
/** 只读校验参加区域活动的前置条件，供能力注册表 preflight 与实际执行入口共用。 */
export function checkJoinRegionEvent(
  c: CityService,
  r: CityResident,
  id: unknown,
  wantsGoods: unknown,
  at = c.now(),
): RegionJoinIssue | null {
  if (typeof id !== 'string' || id.length > 64 || (wantsGoods !== undefined && typeof wantsGoods !== 'boolean')) {
    return { code: 'BAD_REQUEST', reason: 'bad_region_event', say: '请填写 event_id，goods 可选 true 或 false。' };
  }
  const e = event(c, id);
  if (!c.regionEventsEffective || !e || !r.in_city || r.trip_id !== null || r.origin === 'human' || r.place_id !== e.place_id ||
    (e.status !== 'active' && e.status !== 'degraded') || at >= e.wind_at) {
    return { code: 'PRECONDITION_FAILED', reason: 'region_event_unavailable', say: '活动没有开放，或你不在现场。' };
  }
  // 同一 request_id 重试已由外层回执幂等重放；换新请求号重复参加或硬选预订必须明确拒绝，不能返回旧参与号冒充成功。
  if (hasJoinedRegionEvent(c, id, r.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'region_already_joined', say: '你已参加本场区域活动，不能重复参加或追加预订。' };
  }
  // 免费活动适用所有 bot；购买是可选商家商品，访客桥接钱包在返家时清算，不能留跨访问预付款。
  const good = wantsGoods && e.slug === 'shiorido-bag' && r.origin === 'external'
    ? findGoodAtPlace(e.place_id, 'paperback', c.catalogTime(at)) : undefined;
  if (wantsGoods && (!good || !place(e.place_id))) {
    return { code: 'PRECONDITION_FAILED', reason: 'region_goods_unavailable', say: '这场活动没有为你开放付费商品。' };
  }
  if (good && good.priceYen > 0 && wallet(c, r.resident_id).available < good.priceYen) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_enough_yen', say: '余额不足。' };
  }
  return null;
}

export function joinRegionEvent(c: CityService, r: CityResident, id: unknown, wantsGoods: unknown) {
  const at = c.now();
  const issue = checkJoinRegionEvent(c, r, id, wantsGoods, at);
  if (issue) {
    throw issue.code === 'BAD_REQUEST'
      ? cityBadRequest(issue.say, issue.reason)
      : cityPrecondition(issue.say, issue.reason);
  }
  const eventId = id as string;
  const e = event(c, eventId)!;
  const good = wantsGoods && e.slug === 'shiorido-bag' && r.origin === 'external'
    ? findGoodAtPlace(e.place_id, 'paperback', c.catalogTime(at)) : undefined;
  const yen = good?.priceYen ?? 0;
  const item = good?.type ?? null;
  const payer = yen > 0 ? purseOf(r.resident_id) : null;
  const cid = c.id('dynpart');
  if (payer) {
    ledger(c, 'dyn:charge:' + cid, 'purchase', good!.name, [[payer, -yen], [SHOPS, yen]], null);
  }
  c.db.run(`INSERT INTO event_contributions(contribution_id,event_id,resident_id,paid_yen,payer_account,item_type,status,created_at)
  VALUES (?,?,?,?,?,?,'joined',?)`, cid, eventId, r.resident_id, yen, payer, item, at);
  c.emitTo([r.resident_id], 'region_event_joined', { event_id: eventId, contribution_id: cid, paid_yen: yen }, at);
  return { event_id: eventId, contribution_id: cid, paid_yen: yen };
}
export function installRegionEvents(c: CityService) {
  const scheduleNext = (at: number) => {
    const due = (Math.floor(at / MIN) + 1) * MIN;
    c.reschedule('dyn_tick', 'dyn:tick', due);
  };
  c.jobHandlers.set('dyn_tick', (_payload, job, _at) => {
    if (!c.regionEventsEffective)
      return;
    const now = c.now();
    // 出错后补跑或恢复追赶的 tick 不开场，下一分钟继续在线检查。
    if (c.status === 'running' && now - job.due_at < MIN)
      tickRegionEvents(c, now);
    scheduleNext(now);
  });
  c.jobHandlers.set('dyn_phase', (payload) => {
    if (!c.regionEventsSchemaReady || typeof payload.id !== 'string')
      return;
    const e = event(c, payload.id);
    if (e)
      phase(c, e, c.now());
  });
  c.hooks.recover.push((now) => {
    if (!c.regionEventsSchemaReady)
      return;
    // 已有的活动收尾，即使关旗也结算；尚未开场且错过时刻的活动取消。
    const rows = c.db.all<EventRow>(`SELECT * FROM dynamic_event_instances WHERE status IN ${LIVE}`);
    for (const e of rows) {
      if (e.status === 'scheduled' && (e.starts_at <= now || !c.regionEventsEffective))
        close(c, e, 'cancelled', now);
      else if (e.ends_at <= now)
        close(c, e, 'ended', now);
      else if (e.status !== 'scheduled' && e.wind_at <= now) {
        phase(c, e, now);
        c.reschedule('dyn_phase', phaseKey(e.event_id), e.ends_at, { id: e.event_id });
      }
      else
        c.schedule('dyn_phase', phaseKey(e.event_id), e.status === 'scheduled' ? e.starts_at : e.wind_at, { id: e.event_id });
    }
    if (c.regionEventsEffective) {
      const day = c.today(now);
      for (const t of REGION_TEMPLATES)
        if (c.minuteOfDay(now) >= t.minute)
          c.once(rollKey(t, day));
      scheduleNext(now);
    }
  });
}
