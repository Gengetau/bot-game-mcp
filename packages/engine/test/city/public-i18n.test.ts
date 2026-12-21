import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { SeededRng } from '../../src/core/rng.js';
import { createCity, cityPrincipal, enterCity } from '../../src/city/index.js';
import { mountCity } from '../../src/city/http.js';
import { appendEnforcementLog, buildPublicEnforcementSummary } from '../../src/city/enforcement.js';
import { REGION_TEMPLATES } from '../../src/city/region-events.js';
import { weatherText } from '../../src/city/weather.js';
import * as catalog from '../../src/city/catalog.js';
import { APPAREL_CATALOG } from '../../src/city/apparel-catalog.js';
import { ACTIVITIES } from '../../src/city/activity-catalog.js';
import { CALENDAR_CATALOG } from '../../src/city/calendar-catalog.js';
import { dailyAuctionsFor } from '../../src/city/venue-games.js';
import { LAWS } from '../../src/city/laws.js';
import { type Lexicon, word } from '../../src/city/i18n/words.js';
import * as places from '../../src/city/i18n/places.js';
import * as transit from '../../src/city/i18n/transit.js';
import { goodName } from '../../src/city/i18n/catalog.js';
import { activities } from '../../src/city/i18n/goods.js';
import { apparel } from '../../src/city/i18n/apparel.js';
import { articles } from '../../src/city/i18n/enforcement.js';
import { calendarTitles, calendarSummaries, calendarNotes, lots } from '../../src/city/i18n/calendar.js';
import { ARCADE_SHOWER, condition, eventText, eventTitles, eventBodies } from '../../src/city/i18n/weather.js';
import { topLine } from '../../src/city/i18n/chronicle.js';

const endpoints = [
  'public', 'portal', 'chronicle', 'route?from=hiyorizaka:bakery&to=kumominato:kamitsuki',
  'config', 'enforcements?limit=20', 'ready',
];
const name = '云港下雨了';
const note = '这条编者按不翻译。';

async function serve(legacy = false) {
  let now = Date.parse('2026-12-02T20:00:00+09:00');
  const on = { enabled: true };
  const c = createCity({
    dbPath: ':memory:', now: () => now, rng: new SeededRng('public-i18n'), fetchWeather: legacy ? null : undefined,
    params: { weatherSource: legacy ? 'legacy_open_meteo' : 'qingkong', weatherSeed: 'public-i18n' },
    capabilityRegistry: on, housing: { ...on, houseDoor: on }, jobs: on, craft: on, activities: on,
    expansion: { catalogedWards: true, wave3StageA: true, wave3StageB: true },
    wave1: { skyportPier: on, hiyorizakaBatch2: on }, transit: { multimodal: true },
    calendar: on, chronicle: on, law: { ...on, autoEnforce: true },
  });
  c.startSync();
  const bot = enterCity(c, cityPrincipal(c, { id: 'visitor', name }), { name, entry: 'kumominato:station' }).resident;
  const entries = [
    { kind: 'place', key: 'hiyorizaka:supermarket', count: 2 },
    { kind: 'activity', key: 'kissa:read', count: 1 },
    ...['move_in', 'book', 'auction', 'takeout', 'owner_date', 'donation', 'civic', 'salon'].map(kind => ({ kind, key: '', count: 3 })),
  ];
  c.commit(() => {
    for (const kind of ['daily', 'weekly']) {
      const facts = kind === 'daily' ? [...entries, { kind: 'onboarding', key: name, count: 1 }] : entries;
      c.db.run('INSERT OR REPLACE INTO city_chronicle(date,kind,entries_json,created_at) VALUES(?,?,?,?)',
        '2026-12-01', kind, JSON.stringify(facts), now);
    }
    c.db.run(`INSERT INTO chronicle_notes(issue_id,resident_id,posted_date,text,created_at)
      SELECT id,?,?,?,? FROM city_chronicle WHERE date='2026-12-01' AND kind='daily'`, bot.resident_id, c.today(), note, now);
    for (const e of [
      { slug: 'rain_started', area: 'kumominato', title: name, body: '云港一带开始下雨。' },
      { slug: 'riverbank_evening', area: 'hiyorizaka', title: '浮光川河岸的傍晚', body: '河岸' },
      { slug: 'harbor_breeze', area: 'kumominato', title: '云港的海风', body: '海风' },
      ...REGION_TEMPLATES.map(t => ({ ...t, slug: 'region:' + t.slug })),
    ]) c.db.run(`INSERT OR REPLACE INTO city_events(event_id,def_id,area,business_date,title,body,starts_at,ends_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, e.slug, e.slug, e.area, c.today(), e.title, e.body, now, now + 60_000, now);
    const fine = { tier: 'T2', action: 'fine', article: 'ART-201', actor: 'admin' } as const;
    appendEnforcementLog(c, { ...fine, resident_id: bot.resident_id, amount_yen: 1000,
      public_summary: buildPublicEnforcementSummary({ ...fine, amountYen: 1000 }) });
  });
  const app = express();
  const close = mountCity(app, c, () => undefined, { publicPortal: on });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/city/api/`;
  return {
    c, resident: bot.resident_id, advance: (ms: number) => { now += ms; },
    read: async (path: string, lang?: string) => {
      const url = new URL(path, base);
      if (lang) url.searchParams.set('lang', lang);
      const res = await fetch(url);
      return { status: res.status, raw: await res.text() };
    },
    close: () => { server.close(); server.closeAllConnections(); close(); c.close(); },
  };
}

// 在未修改的引擎、相同内存库和假时钟下采集，覆盖响应的字段顺序、标点与可选字段。
const baseline = [
  '4f5d7b26b7030d8e113b49b744a2bcbffbfc20a32444be9ab09431b5a1d6605e', // public
  '5ccaf8d4e10311a492d3a7b35655bd6ccf27868a687e5bd22eaeb77ceddc86a1', // portal
  '04cffdb1aec49d6716ffa78a8a97db71fca60d1ff870b9c8ebfcc0d0c615dded', // chronicle
  'f222b7ebba061757fe969ec418096f3f33ef86148df305a8b7c8173f80b9c317', // route
  '2dec5ffa7f24a907ed2f154775e8b1ebede699d0bd94994271f0d55b2bcc460e', // config
  '63763b92cb7f7a230c65b55e640b09ce785b6eb60975f8b41b69f6bc86a831f9', // enforcements
  '409443a6ee5aa296dccd6c0d193e214568daa0053b66155fba8adca995b7823d', // ready
];

const simplified = /[云阴雾阵气预报线车换间门场书东馆发时闭业动专图银卖饮个览广购园现执罚规临违约处复价绿币丝风轮桥满开离话齐读楼纸载额补经议级条员货库运蓝还这栈艺]/u;
function clean(lang: 'ja' | 'en', text: string) {
  expect(text).not.toMatch(lang === 'en' ? /\p{Script=Han}/u : simplified);
}

// 同步比对所有路径。只允许改原本含汉字的文字和英文多时段的分隔符。
function compare(original: unknown, localized: unknown, lang: 'ja' | 'en', path = '') {
  if (original && typeof original === 'object') {
    const a = original as Record<string, unknown>;
    const b = localized as Record<string, unknown>;
    expect(Object.keys(b), path).toEqual(Object.keys(a));
    for (const key of Object.keys(a)) compare(a[key], b[key], lang, path + '/' + key);
  } else if (typeof original === 'string') {
    expect(typeof localized, path).toBe('string');
    const value = localized as string;
    if (/\/(here\/\d+\/name|names\/\d+|notes\/\d+\/text)$/.test(path)) {
      expect(value, path).toBe(original);
    } else if (path.includes('/issue/lines/') && original.startsWith(name)) {
      expect(value.startsWith(name)).toBe(true);
      clean(lang, value.slice(name.length));
    } else {
      if (!/[\p{Script=Han}、]/u.test(original)) expect(value, path).toBe(original);
      clean(lang, value);
    }
  } else expect(localized, path).toBe(original);
}

describe('官网公开只读接口三语', () => {
  it('对拍原响应，验证语言隔离、字段与居民原文', async () => {
    const s = await serve();
    try {
      for (const [i, path] of endpoints.entries()) {
        const before = await s.read(path);
        expect(before.status, path).toBe(200);
        expect(createHash('sha256').update(before.raw).digest('hex'), path).toBe(baseline[i]);
        const original = JSON.parse(before.raw);
        for (const lang of ['en', 'ja'] as const) {
          const res = await s.read(path, lang);
          expect(res.status).toBe(200);
          const { lang: actual, ...payload } = JSON.parse(res.raw);
          expect(actual).toBe(lang);
          compare(original, payload, lang);
          if (path === 'public') {
            expect(payload.areas).toHaveLength(12);
            expect(payload.events_today.length).toBeGreaterThanOrEqual(6);
            expect(payload.calendar_week.some((e: { def_id: string }) => e.def_id === 'chaya-auction-evening')).toBe(true);
          }
          if (path === 'portal') expect(payload.hot_places[0].names).toContain(name);
          if (path === 'chronicle') expect(payload.issue.notes[0].text).toBe(note);
          if (path === 'enforcements?limit=20') expect(payload.text).toContain('1,000');
        }
        for (const lang of ['zh', 'invalid', '']) expect(await s.read(path, lang)).toEqual(before);
      }
      const cached = await s.read('portal', 'ja');
      s.advance(29_999);
      expect(await s.read('portal', 'ja')).toEqual(cached);
      s.advance(1);
      expect(await s.read('portal', 'ja')).not.toEqual(cached);
    } finally { s.close(); }
  });

  it('换乘错误和周报也按语言返回', async () => {
    const s = await serve();
    try {
      for (const path of [
        'route', 'route?from=unknown&to=ryokogai:station', 'route?from=站&to=ryokogai:station',
        'route?from=tenku&to=ryokogai:station', 'chronicle?kind=x', 'chronicle?date=2026-02-29',
        'chronicle?kind=weekly',
      ]) {
        const before = await s.read(path);
        expect(before.status === 200).toBe(path.endsWith('weekly'));
        for (const lang of ['en', 'ja'] as const) {
          const res = await s.read(path, lang);
          expect(res.status).toBe(before.status);
          const { lang: actual, ...payload } = JSON.parse(res.raw);
          expect(actual).toBe(lang);
          compare(JSON.parse(before.raw), payload, lang);
        }
      }
    } finally { s.close(); }
  });

  it('旧天气源也翻译许可说明，保留链接和数据来源标识', async () => {
    const s = await serve(true);
    try {
      const original = JSON.parse((await s.read('public')).raw);
      expect(original.sources.some((v: { license?: string }) => v.license)).toBe(true);
      for (const lang of ['ja', 'en'] as const) {
        const { lang: actual, ...payload } = JSON.parse((await s.read('public', lang)).raw);
        expect(actual).toBe(lang);
        compare(original, payload, lang);
      }
    } finally { s.close(); }
  });

  it('执法公示按主从记录还原，不回显任何目标编号或原文', async () => {
    const s = await serve();
    try {
      const auto = { tier: 'L1', article: 'ART-202', actor: 'auto', resident_id: s.resident } as const;
      s.c.commit(() => {
        const parent = appendEnforcementLog(s.c, {
          ...auto, action: 'mute', until: s.c.now() + 15 * 60_000, public_summary: '不解析这段中文',
        });
        appendEnforcementLog(s.c, {
          ...auto, action: 'hide', ref_enforcement_id: parent, target_kind: 'chat_message',
          target_id: 'private-target', public_summary: '从属行不公示',
        });
        appendEnforcementLog(s.c, {
          ...auto, action: 'restore', actor: 'admin', ref_enforcement_id: parent, public_summary: '申诉通过',
        });
      });
      for (const lang of ['ja', 'en'] as const) {
        const res = await s.read('enforcements?limit=2', lang);
        const data = JSON.parse(res.raw);
        expect(data.count).toBe(2);
        expect(res.raw).not.toContain('private-target');
        expect(res.raw).not.toContain(s.resident);
        clean(lang, data.text);
        expect(data.text).toContain(lang === 'en' ? 'Appeal upheld' : '異議申立て');
        expect(data.text).toContain(lang === 'en' ? 'public chat message' : '公開チャット');
        expect(data.text).toContain(lang === 'en' ? '15 minutes' : '15分間');
      }
    } finally { s.close(); }
  });

  it('特殊阵雨、区域活动简版及未知事件保留各自语义', () => {
    const rain = { event_id: 'test', kind: 'rain_started', area: 'ryokogai', title: '雨', body: ARCADE_SHOWER,
      place: null, starts_at_ms: 0, ends_at_ms: 1 };
    const region = { ...rain, kind: 'region:cloud-sunset', area: 'kumominato' };
    for (const lang of ['ja', 'en'] as const) {
      expect(eventText(lang, rain, false).body).toContain(lang === 'en' ? 'arcades' : 'アーケード');
      const full = eventText(lang, region, false);
      const short = eventText(lang, region, true);
      expect(short.body).toContain(full.body);
      expect(short.body).not.toBe(full.body);
      clean(lang, short.body);
      const other = { ...rain, kind: 'unknown' };
      expect(eventText(lang, other, false)).toEqual(other);
    }
  });

  it('公开目录逐项有词，包括季节货架、轮换服饰、限时商品、天气与三种拍品', () => {
    for (const lang of ['ja', 'en'] as const) {
      const check = (id: string, ...tables: Lexicon[]) => {
        for (const table of tables) {
          const value = word(lang, table, id, '');
          if (!value) throw new Error(lang + ' 缺词 ' + id);
          clean(lang, value);
        }
      };
      const good = (id: string, sku: string) => {
        const value = goodName(lang, id, sku, '');
        if (!value) throw new Error(lang + ' 缺商品 ' + id + '/' + sku);
        clean(lang, value);
      };
      for (const a of catalog.ALL_AREAS) check(a.id, places.areaNames, places.areaBlurbs);
      for (const p of catalog.ALL_PLACES.filter(p => !p.hidden)) {
        check(p.id, places.placeNames, places.placeBlurbs);
        for (const g of p.goods) good(p.id, g.sku);
      }
      for (const d of catalog.RESIDENTIAL_DISTRICTS) check(d.id, places.districtNames, places.buildingNames, places.districtBlurbs);
      for (const g of APPAREL_CATALOG) check(g.sku, apparel);
      for (let month = 1; month <= 12; month++) for (const g of catalog.vendingGoodsForMonth(month)) good('', g.sku);
      for (const a of ACTIVITIES) check(a.id, activities);
      for (const s of catalog.ALL_STATIONS) {
        check(s.id, transit.stationNames);
        for (const stop of s.stops) check(stop.lineId!, transit.lineNames);
      }
      for (const l of catalog.TRANSIT_LINES) check(l.id, transit.lineNames);
      for (const e of catalog.ALL_TRANSIT_EDGES) check(e.lineId!, transit.lineNames);
      for (const s of catalog.ALL_STATION_STAMPS) check(s.stampId, transit.stampTitles);
      for (const s of catalog.ALL_SOURCES) {
        check(s.id, transit.sourceTitles, transit.sourceNotes);
        if (s.license) check(s.id, transit.sourceLicenses);
      }
      check('qingkong-weather', transit.sourceTitles, transit.sourceNotes);
      for (const def of CALENDAR_CATALOG) {
        check(def.id, calendarTitles, calendarSummaries);
        if (def.effects.note) check(def.id, calendarNotes);
        for (const g of def.effects.tempGoods ?? []) good(def.placeId, g.sku);
      }
      for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
        for (const a of dailyAuctionsFor(day)) check(a.auction_id.split(':').at(-1)!, lots);
      }
      for (const e of REGION_TEMPLATES) check('region:' + e.slug, eventTitles, eventBodies);
      for (const a of LAWS.tier1.articles) check(a.article, articles);
      for (const forecast of ['pleasant', 'rainy', 'scattered', 'wintry', 'cool'] as const) clean(lang, condition(lang, forecast));
      for (let code = 0; code <= 99; code++) clean(lang, weatherText(code, lang));
      expect(topLine(lang, 'activity', 'future', '新活动', 1)).toContain('新活动');
      expect(word(lang, places.placeNames, 'constructor', '原文')).toBe('原文');
    }
  });
});
