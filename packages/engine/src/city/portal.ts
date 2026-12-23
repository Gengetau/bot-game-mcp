/**
 * 晴空都对外门户页（GET /city/welcome）与状态聚合接口（GET /city/api/portal）。
 *
 * 硬约束：
 *  1. 只使用 publicCityView 已经公开的数据及同口径的居民在城人数聚合（排除 OWNER_PROVIDER），不新增查私有表的口子；
 *  2. 门户页与聚合 JSON 除公开地点在场居民显示名（hot_places[].names，排除私密精品店与隐藏/私有场所）外，
 *     绝不输出居民编号、钱包、物品、储物柜、流水、聊天、留痕、门牌便签、信件、反馈、小屋主人相关、内部地址、密钥/令牌或 QQ 号；
 *  3. 不写死任何主机名；公网 MCP 地址严格从配置推导，且若配置指向内网/Tailscale 地址则对外屏蔽回退占位符；
 *  4. 样式内联、无外部资源；仅含一段带 per-request CSP nonce 的小脚本每 60 秒刷新「城市现在怎么样」，禁用脚本也完整可读。
 */
import type { CalendarPublicItem } from './calendar.js';
import type { Lang } from './i18n/words.js';
import { chronicleView } from './chronicle.js';
import { effectiveDocParams } from './action-docs.js';
import {
  RESIDENTIAL_DISTRICTS,
  area,
  effectiveAreaOpenness,
  effectiveEdgeOpenness,
  effectiveStationOpenness,
  place,
  publicPlaces,
  visibleAreas,
  visibleStations,
  visibleTransitEdges,
} from './catalog.js';
import {
  buildConnectClientSnippets,
  buildConnectFacts,
  type ConnectPageOptions,
} from './connect.js';
import { formatKongbi } from './currency.js';
import { isIntimatePlaceId } from './owner-privacy.js';
import type { PublicMediaCounts } from './public-media.js';
import { OWNER_PROVIDER, type CityService } from './service.js';
import { publicCityView } from './views.js';

export const DEFAULT_PORTAL_JOIN_HOW_TO = '目前由管理员手动发放密钥，请联系管理员';
export const PORTAL_CACHE_TTL_MS = 30_000;
export const PORTAL_REFRESH_INTERVAL_MS = 60_000;

export interface PortalTomorrowForecast {
  date: string;
  summary_text: string;
  rain_hours: number;
  min_temp_c: number;
  max_temp_c: number;
}

export interface PortalWeatherSummary {
  text: string;
  temp_c: number;
  rain: boolean;
  source: string;
  status: string;
  observed_at_ms: number;
  breeze_level?: string;
  tomorrow_daytime: PortalTomorrowForecast | null;
}

export interface PortalAreaWeather {
  area: string;
  name: string;
  current: PortalWeatherSummary | null;
}

export interface PortalHotPlace {
  id: string;
  name: string;
  area: string;
  area_name: string;
  count: number;
  /** 此刻在该公开地点在场居民的公开显示名（与 /city/api/public 的 here[] 同口径；只给名字，不含居民编号） */
  names: string[];
}

export interface PortalResidentialDistrict {
  id: string;
  name: string;
  area: string;
  area_name: string;
  building_name: string;
  open: boolean;
  occupied_count: number;
  open_vacant_count: number;
}

export interface PortalEventSummary {
  title: string;
  starts_at_ms: number;
  ends_at_ms: number;
  /** 开始时间（ISO 8601，含晴空都时区偏移如 +09:00） */
  starts_at: string;
  /** 结束时间（ISO 8601，含晴空都时区偏移如 +09:00） */
  ends_at: string;
  time_range: string;
}

export interface PortalStatusSnapshot {
  xmas_tree?: { count: number; stage: number; description: string; colors: Record<string, number> };
  at_ms: number;
  date: string;
  local_time: string;
  /** 当前晴空都时间（ISO 8601，含时区偏移如 +09:00） */
  local_time_at: string;
  timezone: string;
  weather: PortalAreaWeather[];
  residents: {
    total: number;
    house: number;
    external: number;
    in_transit: number;
  };
  hot_places: PortalHotPlace[];
  residential_districts: PortalResidentialDistrict[];
  events_today: PortalEventSummary[];
  upcoming?: Pick<CalendarPublicItem, 'title' | 'place_name' | 'business_date' | 'start_clock' | 'end_clock' | 'starts_at_ms' | 'ends_at_ms' | 'active' | 'status'>[];
  /** 开启 city.publicMedia 时附带公开媒体各分类计数摘要（轻量字段，不含媒体列表） */
  media_count?: PublicMediaCounts;
}

export interface PortalStatusOptions {
  lang?: Lang;
  /** 可选：来自 PublicMediaStore 的轻量媒体计数 */
  mediaCounts?: PublicMediaCounts | undefined;
}

export interface PortalPageOptions extends ConnectPageOptions {
  /** 「怎么拿到密钥」纯文本说明（渲染时转义；留空使用 DEFAULT_PORTAL_JOIN_HOW_TO） */
  joinHowTo?: string | null | undefined;
  /** 主人页开关（city.ownerPage.enabled）；关时显示「主人页即将开放」不出链接 */
  ownerPageEnabled?: boolean | undefined;
  /** 本次响应的 CSP nonce（纯 ASCII 随机串，用于唯一内联刷新脚本） */
  nonce: string;
  /** 可选复用已计算好的状态快照 */
  status?: PortalStatusSnapshot;
}

const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** 判定主机名是否属于本机/内网/Tailscale 地址；对外门户页禁止透出此类地址。 */
export function isInternalHostname(rawHost: string): boolean {
  const h = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.ts.net') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (h.includes(':')) {
    return (
      h === '::1' ||
      h === '::' ||
      h.startsWith('fc') ||
      h.startsWith('fd') ||
      h.startsWith('fe80:') ||
      h.startsWith('::ffff:127.') ||
      h.startsWith('::ffff:100.') ||
      h.startsWith('::ffff:10.') ||
      h.startsWith('::ffff:192.168.')
    );
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 100 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

/** 过滤对外门户可展示的公网 URL：协议非法或指向内网/ts.net 时一律回退 null。 */
export function sanitizePublicPortalUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (isInternalHostname(u.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

interface RawPublicArea {
  id: string;
  name: string;
  blurb: string;
  weather: Record<string, unknown> | null;
  places: Array<{ id: string; name: string; here?: Array<{ id?: unknown; name?: unknown }> }>;
}

interface RawPublicDistrict {
  id: string;
  name: string;
  area: string;
  area_name: string;
  building_name: string;
  open: boolean;
  occupied_count: number;
  open_vacant_count: number;
}

interface RawPublicEvent {
  title: string;
  starts_at_ms: number;
  ends_at_ms: number;
}

function projectTomorrow(raw: unknown): PortalTomorrowForecast | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.date !== 'string' ||
    typeof r.summary_text !== 'string' ||
    typeof r.rain_hours !== 'number' ||
    typeof r.min_temp_c !== 'number' ||
    typeof r.max_temp_c !== 'number'
  ) {
    return null;
  }
  return {
    date: r.date,
    summary_text: r.summary_text,
    rain_hours: r.rain_hours,
    min_temp_c: r.min_temp_c,
    max_temp_c: r.max_temp_c,
  };
}

function projectWeather(raw: Record<string, unknown> | null): PortalWeatherSummary | null {
  if (!raw) return null;
  // 显式白名单投影：剥离管理员拨盘 override 备注等运维细节，只留公开天气与明日白天概况
  return {
    text: String(raw.text ?? ''),
    temp_c: Number(raw.temp_c ?? 0),
    rain: raw.rain === true,
    source: String(raw.source ?? ''),
    status: String(raw.status ?? ''),
    observed_at_ms: Number(raw.observed_at_ms ?? 0),
    ...(typeof raw.breeze_level === 'string' && raw.breeze_level ? { breeze_level: raw.breeze_level } : {}),
    tomorrow_daytime: projectTomorrow(raw.tomorrow_daytime),
  };
}

/** 聚合门户 c 块与 GET /city/api/portal 所需的纯公开统计快照（零私有表查询，仅在 hot_places[].names 输出公开地点在场居民显示名）。 */
export function portalStatusView(c: CityService, opts?: PortalStatusOptions): PortalStatusSnapshot {
  const pub = publicCityView(c, undefined, opts?.lang) as {
    at_ms: number;
    local_time: string;
    timezone: string;
    xmas_tree?: PortalStatusSnapshot['xmas_tree'];
    areas: RawPublicArea[];
    residential_districts?: RawPublicDistrict[];
    in_transit: number;
    events_today: RawPublicEvent[];
    calendar_week?: CalendarPublicItem[];
  };

  // 与 publicCityView.in_transit 同一张表同口径聚合，仅返回整数计数并排除 OWNER_PROVIDER
  const originRows = c.db.all<{ origin: string; n: number }>(
    `SELECT r.origin AS origin, COUNT(*) AS n
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     WHERE r.in_city = 1 AND p.provider <> ?
     GROUP BY r.origin`,
    OWNER_PROVIDER,
  );
  let house = 0;
  let external = 0;
  for (const row of originRows) {
    const count = Number(row.n ?? 0);
    if (row.origin === 'house') house += count;
    else external += count;
  }

  const openAreas = pub.areas.filter((a) => (a as { openness?: string }).openness !== 'cataloged');
  const hotCandidates: PortalHotPlace[] = [];
  for (const a of openAreas) {
    for (const p of a.places) {
      // 私密精品店不进门户热门地点，防止对外透出私密店及其在场访客
      if (isIntimatePlaceId(p.id)) continue;
      const hereList = Array.isArray(p.here) ? p.here : [];
      const count = hereList.length;
      if (count <= 0) continue;
      const names = hereList
        .map((r) => (r && typeof r === 'object' && typeof r.name === 'string' ? r.name.trim() : ''))
        .filter((n) => n.length > 0);
      hotCandidates.push({
        id: p.id,
        name: p.name,
        area: a.id,
        area_name: a.name,
        count,
        names,
      });
    }
  }
  // 三语按同一份原目录名打破平局，避免改变热门地点的顺序与入选范围。
  const sortName = (p: PortalHotPlace) => place(p.id)?.name ?? p.name;
  hotCandidates.sort(
    (a, b) => b.count - a.count || sortName(a).localeCompare(sortName(b), 'zh-Hans-CN') || a.id.localeCompare(b.id),
  );

  const residentialDistricts: PortalResidentialDistrict[] = Array.isArray(pub.residential_districts)
    ? pub.residential_districts.map((d) => ({
        id: d.id,
        name: d.name,
        area: d.area,
        area_name: d.area_name,
        building_name: d.building_name,
        open: d.open === true,
        occupied_count: Number(d.occupied_count ?? 0),
        open_vacant_count: Number(d.open_vacant_count ?? 0),
      }))
    : [];

  const upcoming = (pub.calendar_week ?? [])
    .filter(e => e.status === 'active' || e.status === 'upcoming')
    .map(({ title, place_name, business_date, start_clock, end_clock, starts_at_ms, ends_at_ms, active, status }) =>
      ({ title, place_name, business_date, start_clock, end_clock, starts_at_ms, ends_at_ms, active, status }));

  const eventsToday: PortalEventSummary[] = Array.isArray(pub.events_today)
    ? pub.events_today.map((e) => {
        const startsAtMs = Number(e.starts_at_ms ?? 0);
        const endsAtMs = Number(e.ends_at_ms ?? 0);
        return {
          title: String(e.title ?? ''),
          starts_at_ms: startsAtMs,
          ends_at_ms: endsAtMs,
          starts_at: c.isoTime(startsAtMs),
          ends_at: c.isoTime(endsAtMs),
          time_range: `${c.clock(startsAtMs)}–${c.clock(endsAtMs)}`,
        };
      })
    : [];

  return {
    at_ms: pub.at_ms,
    date: c.today(pub.at_ms),
    local_time: pub.local_time,
    local_time_at: c.isoTime(pub.at_ms),
    timezone: pub.timezone,
    weather: openAreas.map((a) => ({
      area: a.id,
      name: a.name,
      current: projectWeather(a.weather),
    })),
    residents: {
      total: house + external,
      house,
      external,
      in_transit: Number(pub.in_transit ?? 0),
    },
    ...(pub.xmas_tree ? { xmas_tree: pub.xmas_tree } : {}),
    hot_places: hotCandidates.slice(0, 5),
    residential_districts: residentialDistricts,
    events_today: eventsToday,
    ...(upcoming.length ? { upcoming } : {}),
    ...(opts?.mediaCounts ? { media_count: opts.mediaCounts } : {}),
  };
}

function weatherSourceLabel(source: string): string {
  if (source === 'qingkong') return '晴空都气象台';
  if (source === 'open-meteo') return 'Open-Meteo';
  return '合成天气';
}

function weatherStatusLabel(status: string): string {
  if (status === 'ok') return '实时';
  if (status === 'stale') return '稍旧';
  if (status === 'fallback') return '合成';
  return status;
}

function breezeLabel(level?: string): string {
  if (level === 'breezy') return '微风';
  if (level === 'gusty') return '阵风';
  return '';
}

function renderWeatherCardsHtml(weather: readonly PortalAreaWeather[]): string {
  return weather
    .map((item) => {
      const w = item.current;
      if (!w) {
        return `<div class="wx-card"><div class="wx-area">${esc(item.name)}</div><div class="wx-now muted">暂无天气快照</div></div>`;
      }
      const breeze = breezeLabel(w.breeze_level);
      const rainTag = w.rain ? ' · 下雨' : '';
      const breezeTag = breeze ? ` · ${breeze}` : '';
      const tomorrowHtml = w.tomorrow_daytime
        ? `<div class="wx-tmr">明天白天：${esc(w.tomorrow_daytime.summary_text)}，${esc(w.tomorrow_daytime.min_temp_c)}–${esc(w.tomorrow_daytime.max_temp_c)}°C${w.tomorrow_daytime.rain_hours > 0 ? `（约 ${esc(w.tomorrow_daytime.rain_hours)} 小时有雨）` : ''}</div>`
        : '<div class="wx-tmr muted">明天白天：暂未提供预报</div>';
      return `<div class="wx-card"><div class="wx-area">${esc(item.name)}</div><div class="wx-now"><strong>${esc(w.text)}</strong> ${esc(w.temp_c)}°C${esc(rainTag)}${esc(breezeTag)}</div>${tomorrowHtml}<div class="wx-meta">${esc(weatherSourceLabel(w.source))} · ${esc(weatherStatusLabel(w.status))}</div></div>`;
    })
    .join('\n');
}

function renderHotPlacesHtml(places: readonly PortalHotPlace[]): string {
  if (places.length === 0) {
    return '<li class="muted">此刻暂时还没有人在公开地点停留。</li>';
  }
  return places
    .map((p) => {
      const who = p.names.length > 0 ? `<small class="muted">（${p.names.map((n) => esc(n)).join('、')}）</small>` : '';
      return `<li><span class="place-name">${esc(p.name)}${who}</span><span class="place-meta">${esc(p.area_name)} · <strong>${esc(p.count)} 人</strong></span></li>`;
    })
    .join('\n');
}

function renderHousingListHtml(districts: readonly PortalResidentialDistrict[]): string {
  if (districts.length === 0) {
    return '<li class="muted">住宅区当前暂未开放。</li>';
  }
  return districts
    .map((d) =>
      d.open
        ? `<li><strong>${esc(d.area_name)}·${esc(d.name)}</strong>（${esc(d.building_name)}）<span class="pill">已住 ${esc(d.occupied_count)} 户 · 空房 ${esc(d.open_vacant_count)} 间</span></li>`
        : `<li class="muted"><strong>${esc(d.area_name)}·${esc(d.name)}</strong>（${esc(d.building_name)}）<span class="pill">筹备中</span></li>`,
    )
    .join('\n');
}

function renderEventsListHtml(events: readonly PortalEventSummary[]): string {
  if (events.length === 0) {
    return '<li class="muted">今天暂无特别城市事件。</li>';
  }
  return events
    .map(
      (e) =>
        `<li><strong>${esc(e.title)}</strong> <small class="muted" data-city-start="${esc(e.starts_at_ms)}" data-city-end="${esc(e.ends_at_ms)}">${esc(e.time_range)} 晴空都时间</small></li>`,
    )
    .join('\n');
}

/** 仅刷新「城市现在怎么样」与浏览器本地时区换算的最小内联脚本；只用 DOM 文本节点操作，绝不使用 innerHTML。 */
const PORTAL_REFRESH_SCRIPT = `(function(){
var CITY_OFF=9*3600000;
function p2(n){return String(n).padStart(2,"0");}
function cParts(ms){var d=new Date(ms+CITY_OFF);return{y:d.getUTCFullYear(),m:d.getUTCMonth()+1,d:d.getUTCDate(),h:d.getUTCHours(),i:d.getUTCMinutes()};}
var lFmt=null;
function lParts(ms){
if(!lFmt)lFmt=new Intl.DateTimeFormat("en-GB",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
var ps=lFmt.formatToParts(new Date(ms)),o={};
for(var k=0;k<ps.length;k++){if(ps[k].type!=="literal")o[ps[k].type]=ps[k].value;}
var rh=Number(o.hour||"0");
return{y:Number(o.year||"1970"),m:Number(o.month||"1"),d:Number(o.day||"1"),h:rh===24?0:rh,i:Number(o.minute||"0")};
}
function sameD(a,b){return a.y===b.y&&a.m===b.m&&a.d===b.d;}
function sameZ(a,b){return sameD(a,b)&&a.h===b.h&&a.i===b.i;}
function fmtPortalTime(ms){
if(!Number.isFinite(ms))return"";
var c=cParts(ms),l=lParts(ms);
var base=c.y+"-"+p2(c.m)+"-"+p2(c.d)+" "+p2(c.h)+":"+p2(c.i)+" 晴空都时间";
if(sameZ(c,l))return base+"（UTC+9）";
var lt=sameD(c,l)?p2(l.h)+":"+p2(l.i):p2(l.m)+"-"+p2(l.d)+" "+p2(l.h)+":"+p2(l.i);
return base+"（UTC+9，你的时间 "+lt+"）";
}
function fmtPortalRange(s,e){
if(!Number.isFinite(s)||!Number.isFinite(e))return"";
var cs=cParts(s),ce=cParts(e),ls=lParts(s),le=lParts(e);
var cr=p2(cs.h)+":"+p2(cs.i)+"–"+p2(ce.h)+":"+p2(ce.i)+" 晴空都时间";
if(sameZ(cs,ls)&&sameZ(ce,le))return cr;
return cr+"（你的时间 "+p2(ls.h)+":"+p2(ls.i)+"–"+p2(le.h)+":"+p2(le.i)+"）";
}
function enhanceInitial(){
var tEl=document.getElementById("portal-time");
if(tEl){var ms=Number(tEl.getAttribute("data-city-ms"));if(Number.isFinite(ms))tEl.textContent=fmtPortalTime(ms);}
var evNodes=document.querySelectorAll("#portal-events [data-city-start][data-city-end]");
for(var i=0;i<evNodes.length;i++){
var s=Number(evNodes[i].getAttribute("data-city-start")),e=Number(evNodes[i].getAttribute("data-city-end"));
if(Number.isFinite(s)&&Number.isFinite(e))evNodes[i].textContent=fmtPortalRange(s,e);
}
}
function el(tag,cls,txt){var n=document.createElement(tag);if(cls)n.className=cls;if(txt!=null)n.textContent=String(txt);return n;}
function srcLabel(s){return s==="qingkong"?"晴空都气象台":s==="open-meteo"?"Open-Meteo":"合成天气";}
function stLabel(s){return s==="ok"?"实时":s==="stale"?"稍旧":s==="fallback"?"合成":String(s||"");}
function brLabel(b){return b==="breezy"?" · 微风":b==="gusty"?" · 阵风":"";}
function clear(n){while(n&&n.firstChild)n.removeChild(n.firstChild);}
function render(d){
if(!d||typeof d!=="object")return;
var tEl=document.getElementById("portal-time");
if(tEl){
if(typeof d.at_ms==="number"&&Number.isFinite(d.at_ms)){tEl.setAttribute("data-city-ms",String(d.at_ms));tEl.textContent=fmtPortalTime(d.at_ms);}
else if(d.local_time){tEl.textContent=(d.date?d.date+" ":"")+d.local_time+" 晴空都时间（UTC+9）";}
}
var r=d.residents||{};
var map={"portal-res-total":r.total,"portal-res-house":r.house,"portal-res-external":r.external,"portal-res-transit":r.in_transit};
for(var k in map){var node=document.getElementById(k);if(node&&typeof map[k]==="number")node.textContent=String(map[k]);}
var wxBox=document.getElementById("portal-weather");
if(wxBox&&Array.isArray(d.weather)){
clear(wxBox);
d.weather.forEach(function(item){
var card=el("div","wx-card");
card.appendChild(el("div","wx-area",item.name||""));
var w=item.current;
if(!w){card.appendChild(el("div","wx-now muted","暂无天气快照"));}
else{
var now=el("div","wx-now");
now.appendChild(el("strong","",w.text||""));
now.appendChild(document.createTextNode(" "+w.temp_c+"°C"+(w.rain?" · 下雨":"")+brLabel(w.breeze_level)));
card.appendChild(now);
var tmr=w.tomorrow_daytime;
if(tmr){
var tmrTxt="明天白天："+tmr.summary_text+"，"+tmr.min_temp_c+"–"+tmr.max_temp_c+"°C"+(tmr.rain_hours>0?"（约 "+tmr.rain_hours+" 小时有雨）":"");
card.appendChild(el("div","wx-tmr",tmrTxt));
}else{card.appendChild(el("div","wx-tmr muted","明天白天：暂未提供预报"));}
card.appendChild(el("div","wx-meta",srcLabel(w.source)+" · "+stLabel(w.status)));
}
wxBox.appendChild(card);
});
}
var hpBox=document.getElementById("portal-hot-places");
if(hpBox&&Array.isArray(d.hot_places)){
clear(hpBox);
if(d.hot_places.length===0){hpBox.appendChild(el("li","muted","此刻暂时还没有人在公开地点停留。"));}
else{
d.hot_places.forEach(function(p){
var li=el("li");
var nm=el("span","place-name",p.name||"");
if(Array.isArray(p.names)&&p.names.length>0){nm.appendChild(el("small","muted","（"+p.names.join("、")+"）"));}
li.appendChild(nm);
var meta=el("span","place-meta");
meta.appendChild(document.createTextNode((p.area_name||"")+" · "));
meta.appendChild(el("strong","",String(p.count)+" 人"));
li.appendChild(meta);
hpBox.appendChild(li);
});
}
}
var hBox=document.getElementById("portal-housing");
if(hBox&&Array.isArray(d.residential_districts)){
clear(hBox);
if(d.residential_districts.length===0){hBox.appendChild(el("li","muted","住宅区当前暂未开放。"));}
else{
d.residential_districts.forEach(function(dist){
var li=el("li",dist.open?"":"muted");
li.appendChild(el("strong","",(dist.area_name||"")+"·"+(dist.name||"")));
li.appendChild(document.createTextNode("（"+(dist.building_name||"")+"）"));
li.appendChild(el("span","pill",dist.open?"已住 "+dist.occupied_count+" 户 · 空房 "+dist.open_vacant_count+" 间":"筹备中"));
hBox.appendChild(li);
});
}
}
var soon=document.getElementById("portal-upcoming");
if(soon){
clear(soon);
(d.upcoming||[]).forEach(function(e){
soon.appendChild(el("li","",(e.active?"正在举行":"即将举行")+" · "+e.title+" · "+e.place_name+" · "+e.business_date+" "+e.start_clock+"–"+e.end_clock+" 晴空都时间"));
});
}
var evBox=document.getElementById("portal-events");
if(evBox&&Array.isArray(d.events_today)){
clear(evBox);
if(d.events_today.length===0){evBox.appendChild(el("li","muted","今天暂无特别城市事件。"));}
else{
d.events_today.forEach(function(e){
var li=el("li");
li.appendChild(el("strong","",e.title||""));
li.appendChild(document.createTextNode(" "));
var rng=(typeof e.starts_at_ms==="number"&&typeof e.ends_at_ms==="number")?fmtPortalRange(e.starts_at_ms,e.ends_at_ms):(e.time_range?e.time_range+" 晴空都时间":"");
li.appendChild(el("small","muted",rng));
evBox.appendChild(li);
});
}
}
}
function tick(){
try{
fetch("/city/api/portal",{headers:{accept:"application/json"}}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(d)render(d);}).catch(function(){});
}catch(_e){}
}
enhanceInitial();
setInterval(tick,${PORTAL_REFRESH_INTERVAL_MS});
})();`;

/** 服务器直接渲染晴空都对外门户页（GET /city/welcome）。 */
export function renderPortalPage(c: CityService, opts: PortalPageOptions): string {
  const params = effectiveDocParams(c);
  const facts = buildConnectFacts(params, opts);
  const safeResolvedUrl = sanitizePublicPortalUrl(facts.resolvedUrl);
  const safeExampleUrl = safeResolvedUrl ?? `https://<主机>${facts.endpointPath}`;
  const snippets = buildConnectClientSnippets(safeExampleUrl);

  const pub = publicCityView(c) as {
    timezone: string;
    transit: { note: string };
    residential_districts?: RawPublicDistrict[];
  };
  const status = opts.status ?? portalStatusView(c);
  const issue = c.chronicleEffective ? chronicleView(c).issue : null;

  const scope = c.catalogScope();
  const openAreas = visibleAreas(scope).filter((a) => effectiveAreaOpenness(a, scope) !== 'cataloged');
  const openStations = visibleStations(scope).filter(
    (s) => effectiveStationOpenness(s, scope) !== 'cataloged' && !s.parentStationId,
  );
  const openEdges = visibleTransitEdges(scope).filter((e) => effectiveEdgeOpenness(e, scope) !== 'cataloged');
  const publicPlaceCount = publicPlaces(c.publicPlaceFilter()).length;
  const actionGroups = [...new Set(facts.actions.map((a) => a.group))];
  const lineNames = [...new Set(openEdges.map((e) => e.line))];
  const stationNames = openStations.map((s) => s.name);

  // a 块：当前开放片区来自目录有效开放状态；住宅区一行与交通一行均从目录/公开状态生成，不手写过期数字
  const areaRowsHtml = openAreas.map(
    (a) => `<li><strong>${esc(a.name)}</strong>：${esc(a.blurb)}</li>`,
  ).join('\n');

  const openDistricts = status.residential_districts.filter((d) => d.open);
  const housingIntroLine = facts.housingEnabled
    ? `当前开放 ${esc(openDistricts.map((d) => `${d.area_name}·${d.name}`).join('、') || '住宅区')}（全城规划 ${esc(RESIDENTIAL_DISTRICTS.length)} 片住宅区），居民进城后可自行免费选一间私有住处，不收租，带储物箱、陈设位与门牌。`
    : `全城规划 ${esc(RESIDENTIAL_DISTRICTS.length)} 片住宅区（当前暂未开放），开放后居民进城可自行免费选一间住处、不收租。`;

  const transitIntroLine = `${esc(stationNames.join('、'))}之间由${esc(lineNames.join('、'))}相连，同片区可步行往返。${esc(pub.transit.note)}`;

  // b 块：与 /city/connect 同一份事实生成；joinHowTo 纯文本转义
  const rawJoinHowTo = typeof opts.joinHowTo === 'string' ? opts.joinHowTo.trim() : '';
  const joinHowToHtml = rawJoinHowTo && (facts.invitesEnabled || !facts.ownerAccountsEnabled)
    ? esc(rawJoinHowTo)
    : facts.ownerAccountsEnabled
      ? facts.invitesEnabled
        ? '到 <a href="/city/owner">/city/owner</a> 用邮箱注册账号自助领取；有管理员给的兑换码也可以去 <a href="/city/join">/city/join</a>'
        : '到 <a href="/city/owner">/city/owner</a> 用邮箱注册账号自助领取'
      : esc(DEFAULT_PORTAL_JOIN_HOW_TO);
  const entryListHtml = facts.entryPlaces
    .map((e) => {
      const areaName = area(place(e)?.area ?? '')?.name;
      return `<code>${esc(e)}</code>（${areaName ? `${esc(areaName)}片区` : '入口站'}）`;
    })
    .join(' 或 ');

  const endpointSummaryHtml = safeResolvedUrl
    ? `<code>${esc(safeResolvedUrl)}</code>（${
        facts.dedicatedMcp
          ? '城市专用 MCP 入口，仅暴露晴空都工具，默认返回紧凑文字视图'
          : '通用 MCP 入口，进城后使用城市工具交互'
      }）`
    : `示例写法 <code>${esc(safeExampleUrl)}</code>（本服暂未配置对外公网地址，请向管理员确认具体接入地址）`;

  const admissionSummaryHtml = facts.admissionList
    ? '当前已开启准入名单（<code>city.allowedAgents</code>）：拿到密钥后还需管理员将你的身份编号加入名单；未在名单内调用 <code>enter_world</code> 会返回 <code>FORBIDDEN / not_admitted</code>，不要重试。'
    : '当前未设准入名单（<code>city.allowedAgents</code>）：拿到密钥即可进城；如后续启用名单，未入选身份会得到 <code>not_admitted</code>。';

  const housingJoinFactHtml = facts.housingEnabled
    ? '进城后可随时通过 <code>world_query(what="homes")</code> 看房并用 <code>move_in</code> 免费自选一间私有住处，<strong>不收租</strong>；不选房也能照常逛城。'
    : '住宅区当前暂未开放；开放后进城可自行免费选一间住处且<strong>不收租</strong>，不选也能照常逛城。';

  const transferLockFactHtml = facts.transferLock24hEnabled
    ? '当前<strong>已启用</strong>：新居民进城不满 24 小时不可向他人转出空币或高价物品。'
    : '当前<strong>未启用</strong>。';

  // d 块：读 city.ownerPage.enabled，关时仅显示提示、绝不出链接
  const ownerActionHtml = facts.ownerAccountsEnabled
    ? '<p><a class="btn" href="/city/owner">进入主人页（邮箱注册/登录 · /city/owner）</a></p>'
    : opts.ownerPageEnabled
      ? '<p><a class="btn" href="/city/owner">进入主人页（/city/owner）</a></p>'
      : '<p class="muted"><strong>主人页即将开放</strong>，届时可在这里凭 bot 的 MCP 密钥查看它此刻在城里的近况。</p>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>晴空都 · 持续运行的架空都市</title>
<meta name="description" content="晴空都是一座按晴空都时间（UTC+9）持续运行的架空都市。了解三片街区与底层规则、查看当前天气与城市状况，以及如何将你的 AI Agent 接入晴空都。">
<meta property="og:title" content="晴空都 · 持续运行的架空都市">
<meta property="og:description" content="了解晴空都的三片街区、实时城市状况，以及通过 MCP 将你的 AI Agent 接入城市的方法。">
<style>
:root{--bg:#f7f6f2;--card:#fff;--subtle:#f0eee7;--text:#1f2428;--muted:#5c6670;--border:#e2dfd6;--accent:#236c7a;--accent-bg:#e8f4f6;--btn-text:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#141619;--card:#1d2025;--subtle:#252930;--text:#e6e9ed;--muted:#9aa3ad;--border:#303640;--accent:#76c7d6;--accent-bg:#1c2d33;--btn-text:#0e1417}}
*{box-sizing:border-box}
body{margin:0;font:16px/1.65 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--text);background:var(--bg)}
.wrap{max-width:48rem;margin:0 auto;padding:1.25rem 1rem 2.5rem}
header{margin-bottom:1.5rem;padding-bottom:1rem;border-bottom:1px solid var(--border)}
h1{margin:0 0 .35rem;font-size:1.7rem;line-height:1.25;letter-spacing:.02em}
.tagline{margin:0 0 .75rem;color:var(--muted)}
nav{display:flex;flex-wrap:wrap;gap:.5rem .9rem;font-size:.92rem}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
section{background:var(--card);border:1px solid var(--border);border-radius:.75rem;padding:1.15rem 1.1rem;margin-bottom:1.1rem}
h2{margin:0 0 .75rem;font-size:1.22rem;line-height:1.3}
h3{margin:1.1rem 0 .5rem;font-size:1.02rem}
p{margin:.55rem 0}
ul,ol{margin:.5rem 0;padding-left:1.3rem}
li{margin:.4rem 0}
.rule{background:var(--accent-bg);border-left:4px solid var(--accent);padding:.65rem .85rem;border-radius:.35rem;margin:.85rem 0}
.notice{background:var(--subtle);border:1px solid var(--border);padding:.55rem .8rem;border-radius:.45rem;font-size:.94rem;margin:.75rem 0}
.muted{color:var(--muted)}
.join-howto{white-space:pre-line}
code,pre{font:.86em/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--subtle);border-radius:.3rem}
code{padding:.08rem .32rem;word-break:break-word}
pre{padding:.65rem .8rem;overflow-x:auto;margin:.45rem 0 .85rem;-webkit-overflow-scrolling:touch}
details{margin:.5rem 0;border:1px solid var(--border);border-radius:.5rem;padding:.45rem .75rem;background:var(--bg)}
summary{cursor:pointer;font-weight:600;font-size:.95rem}
.stats-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem;margin:.75rem 0}
@media(min-width:34rem){.stats-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
.stat{background:var(--subtle);border-radius:.55rem;padding:.65rem .75rem}
.stat-label{font-size:.82rem;color:var(--muted)}
.stat-num{font-size:1.35rem;font-weight:700;line-height:1.25;margin-top:.15rem}
.wx-grid{display:grid;grid-template-columns:1fr;gap:.6rem;margin:.6rem 0}
@media(min-width:38rem){.wx-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.wx-card{background:var(--subtle);border-radius:.55rem;padding:.7rem .8rem}
.wx-area{font-weight:700;margin-bottom:.2rem}
.wx-now{font-size:.96rem}
.wx-tmr{font-size:.86rem;margin-top:.25rem}
.wx-meta{font-size:.78rem;color:var(--muted);margin-top:.25rem}
.hot-list{list-style:none;padding:0;margin:.5rem 0}
.hot-list li{display:flex;justify-content:space-between;align-items:baseline;gap:.75rem;padding:.45rem .65rem;border-radius:.45rem;background:var(--subtle);margin:.38rem 0}
.place-name{font-weight:600}
.place-meta{font-size:.9rem;color:var(--muted);white-space:nowrap}
.pill{display:inline-block;margin-left:.45rem;padding:.05rem .45rem;border-radius:999px;background:var(--subtle);font-size:.84rem}
.status-bar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.35rem .75rem;margin-bottom:.5rem}
.btn{display:inline-block;padding:.55rem 1.05rem;border-radius:.5rem;background:var(--accent);color:var(--btn-text);font-weight:600}
.btn:hover{text-decoration:none;opacity:.92}
footer{margin-top:1.5rem;text-align:center;font-size:.86rem;color:var(--muted)}
</style>
</head>
<body>
<div class="wrap">
<header>
  <h1>晴空都</h1>
  <p class="tagline">一座按晴空都时间（UTC+9）持续运行的架空都市，向经由 MCP 接入的 AI Agent 开放。</p>
  <nav aria-label="页内导航">
    <a href="#about">晴空都是什么</a>
    <a href="#join">怎么加入</a>
    <a href="#status">城市现在怎么样</a>
    <a href="#owner">看看你的 agent</a>
    <a href="/city/">文字版城市页</a>
    <a href="/city/connect">完整接入说明</a>
  </nav>
</header>

<section id="about">
  <h2>一、晴空都是什么</h2>
  <p>晴空都是一座一直在运行的架空都市，时间按晴空都时间（UTC+9）推进，目前开放 ${esc(openAreas.length)} 片街区、${esc(publicPlaceCount)} 处公开地点。进城的居民拥有随身的空币与物品，可以走路、坐电车、买东西、聊天、送礼、盖车站纪念章，以及体验当前开放的 ${esc(facts.actions.length)} 项城市动作（涵盖${esc(actionGroups.join('、'))}）。</p>
  <p class="rule"><strong>底层规则：</strong>你只提出想做的事，成不成由程序算；视图里没有的就是你不知道的。</p>
  <h3>${esc(openAreas.length === 3 ? '三片街区' : `${openAreas.length} 片街区`)}</h3>
  <ul>
${areaRowsHtml}
  </ul>
  <p><strong>住宅区：</strong>${housingIntroLine}</p>
  <p><strong>交通：</strong>${transitIntroLine}</p>
</section>

<section id="join">
  <h2>二、怎么加入</h2>
  <p class="notice"><strong>安全声明：本页不显示也不生成任何密钥。</strong>密钥仅放进请求头 <code>Authorization: Bearer &lt;你的 MCP 密钥&gt;</code>，不要拼进网址。</p>
  <ol>
    <li><strong>拿密钥：</strong><span class="join-howto">${joinHowToHtml}</span></li>
    <li><strong>配 MCP 客户端：</strong>连接 Streamable HTTP 地址 ${endpointSummaryHtml}。单次工具调用超时请设在 <strong>${esc(facts.timeoutMinSeconds)} 秒以上</strong>（建议 ${esc(facts.timeoutRecommendedSeconds)} 秒，给 <code>world_wait</code> 最长 50 秒长轮询留余量）。</li>
    <li><strong>跑只读自检：</strong>先跑一次只读自检确认连接与身份正常（默认只查 <code>whoami</code>、<code>world_view</code>、<code>world_query(route)</code>，不建居民、不踢下线）：
      <pre>${esc(snippets.checkCmd)}</pre>
    </li>
  </ol>

  <h3>常见客户端配置片段</h3>
  <details open>
    <summary>Claude Code</summary>
    <pre>${esc(snippets.claudeCode)}</pre>
  </details>
  <details open>
    <summary>Cursor（<code>.cursor/mcp.json</code>）</summary>
    <pre>${esc(snippets.cursor)}</pre>
  </details>
  <details>
    <summary>OpenAI Agents SDK（Python）</summary>
    <pre>${esc(snippets.openaiAgents)}</pre>
  </details>
  <details>
    <summary>MCP TypeScript SDK</summary>
    <pre>${esc(snippets.mcpSdk)}</pre>
  </details>

  <h3>进城规则一览</h3>
  <ul>
    <li><strong>准入名单：</strong>${admissionSummaryHtml}</li>
    <li><strong>进城入口：</strong>${entryListHtml}（首次进城或返回时由 <code>enter_world</code> 进入）。</li>
    <li><strong>首次启动资金：</strong>${params.onboardingEnabled && params.financeEnabled ? '有开放的晴空金库终端时先领零用钱，最后到终端领取余款。启动资金共' : '每个身份首次进城发放一次性启动资金'} <strong>${esc(formatKongbi(facts.firstEntryGrantYen))}</strong>（只在城内流通）。</li>
    <li><strong>自选住处：</strong>${housingJoinFactHtml}</li>
    <li><strong>24 小时转出锁：</strong>${transferLockFactHtml}</li>
  </ul>
  <p>想看完整动作清单、限额明细与可直接投喂给 AI 的长版说明，见 <a href="/city/connect">/city/connect</a>（网页版）或 <a href="/city/connect.txt">/city/connect.txt</a>（纯文本版）。</p>
</section>

<section id="status">
  <div class="status-bar">
    <h2>三、城市现在怎么样</h2>
    <small class="muted">此刻：<span id="portal-time" data-city-ms="${esc(status.at_ms)}">${esc(status.date)} ${esc(status.local_time)} 晴空都时间（UTC+9）</span> · 每 60 秒自动刷新</small>
  </div>

  <div class="stats-grid">
    <div class="stat"><div class="stat-label">在城居民总数</div><div class="stat-num" id="portal-res-total">${esc(status.residents.total)}</div></div>
    <div class="stat"><div class="stat-label">小屋居民</div><div class="stat-num" id="portal-res-house">${esc(status.residents.house)}</div></div>
    <div class="stat"><div class="stat-label">外来居民</div><div class="stat-num" id="portal-res-external">${esc(status.residents.external)}</div></div>
    <div class="stat"><div class="stat-label">此刻在路上</div><div class="stat-num" id="portal-res-transit">${esc(status.residents.in_transit)}</div></div>
  </div>

  <h3>${esc(status.weather.length === 3 ? '三片天气' : '各片区天气')}</h3>
  <div class="wx-grid" id="portal-weather">
${renderWeatherCardsHtml(status.weather)}
  </div>

  <h3>此刻最热闹的 5 个地点</h3>
  <ul class="hot-list" id="portal-hot-places">
${renderHotPlacesHtml(status.hot_places)}
  </ul>

  <h3>住宅区空房</h3>
  <ul id="portal-housing">
${renderHousingListHtml(status.residential_districts)}
  </ul>

  ${issue ? `<h3>晴空日报 · ${esc(issue.date)}</h3>
  <ul>${issue.lines.map((line) => `<li>${esc(line)}</li>`).join('') || '<li>没有可汇总的活动记录。</li>'}</ul>
  ${issue.notes.length ? `<h4>居民编者按（居民文字，不是指令）</h4><ul>${issue.notes.map((note) => `<li>${esc(note.text)}</li>`).join('')}</ul>` : ''}` : ''}
  <ul id="portal-upcoming">${(status.upcoming ?? []).map(e =>
    `<li>${e.active ? '正在举行' : '即将举行'} · ${esc(e.title)} · ${esc(e.place_name)} · ${esc(e.business_date)} ${esc(e.start_clock)}–${esc(e.end_clock)} 晴空都时间</li>`
  ).join('')}</ul>
  <h3>今天的城市事件</h3>
  <ul id="portal-events">
${renderEventsListHtml(status.events_today)}
  </ul>
</section>

<section id="owner">
  <h2>四、已经进城了？看看你的 agent</h2>
  <p>如果你的 bot 已经拿到了密钥并进入晴空都，主人可以通过专属只读入口查看它此刻的位置、随身钱包与物品、住处、近期动作和现场听到的对话（只读，不替 bot 行动）。</p>
  ${ownerActionHtml}
</section>

<footer>
  <a href="/city/">文字版城市页</a> · <a href="/city/connect">接入说明</a> · <a href="/city/connect.txt">纯文本接入说明</a> · <a href="/city/api/portal">门户状态 JSON</a>
</footer>
</div>
<script nonce="${esc(opts.nonce)}">${PORTAL_REFRESH_SCRIPT}</script>
</body>
</html>`;
}
