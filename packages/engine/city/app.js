// @ts-check
/**
 * 晴空都（/city/play/）人类文字优先单页客户端。
 *
 * 遵循原则：
 *  - 零外部依赖，离线/内网环境直接可用；
 *  - 所有动态文本严格经 textContent / createElement 渲染，零 innerHTML 拼接；
 *  - 全部写操作经 POST /city/api/act 进入引擎同一条 cityCommand() 规则管线，携带 HttpOnly Cookie + X-City-CSRF；
 *  - 多窗口默认不暗抢控制权（control.mine === false 进入只读旁观态），由用户显式点击接管；
 *  - 聊天输入框遵循 IME 安全回车提交规范（检查 event.isComposing || event.keyCode === 229）。
 */

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function mustEl(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

/**
 * @param {string} id
 * @returns {SVGSVGElement}
 */
function mustSvg(id) {
  const el = document.getElementById(id);
  if (!el || String(el.tagName || '').toLowerCase() !== 'svg') throw new Error(`Missing SVG #${id}`);
  return /** @type {SVGSVGElement} */ (/** @type {unknown} */ (el));
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {string} [text]
 * @returns {SVGElement}
 */
function makeSvg(tag, attrs = {}, text) {
  const el =
    typeof document.createElementNS === 'function'
      ? document.createElementNS(SVG_NS, tag)
      : /** @type {SVGElement} */ (/** @type {unknown} */ (document.createElement(tag)));
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function randomHex(bytes = 8) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** @returns {string} */
function getOrCreateClientId() {
  const key = 'city_client_id';
  try {
    const saved = sessionStorage.getItem(key);
    if (saved && /^[\w.-]{8,60}$/.test(saved)) return saved;
    const fresh = `tab_${randomHex(8)}`;
    sessionStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return `tab_${randomHex(8)}`;
  }
}

/** @returns {string} */
function newRequestId() {
  return `web_${Date.now().toString(36)}_${randomHex(5)}`;
}

const CITY_OFFSET_MS = 9 * 3_600_000;
/** @type {Intl.DateTimeFormat | null} */
let browserLocalPartsFmt = null;

/**
 * @param {number} n
 * @returns {string}
 */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * @param {number} ms
 * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
 */
function cityTimeParts(ms) {
  const d = new Date(ms + CITY_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

/**
 * 使用浏览器本地时区（Intl 默认时区）解析时间戳，避免硬编码用户时区；Intl 异常时安全回退为晴空都时间（UTC+9）。
 * @param {number} ms
 * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
 */
function browserLocalParts(ms) {
  try {
    if (!browserLocalPartsFmt) {
      browserLocalPartsFmt = new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    const parts = browserLocalPartsFmt.formatToParts(new Date(ms));
    /** @type {Record<string, string>} */
    const map = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const rawHour = Number(map.hour ?? '0');
    return {
      year: Number(map.year ?? '1970'),
      month: Number(map.month ?? '1'),
      day: Number(map.day ?? '1'),
      hour: rawHour === 24 ? 0 : rawHour,
      minute: Number(map.minute ?? '0'),
    };
  } catch {
    return cityTimeParts(ms);
  }
}

/**
 * @param {{ year: number; month: number; day: number; hour: number; minute: number }} a
 * @param {{ year: number; month: number; day: number; hour: number; minute: number }} b
 * @returns {boolean}
 */
function isSameLocalDay(a, b) {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/**
 * @param {number} ms
 * @returns {boolean}
 */
function isBrowserUtcPlus9(ms) {
  const c = cityTimeParts(ms);
  const l = browserLocalParts(ms);
  return isSameLocalDay(c, l) && c.hour === l.hour && c.minute === l.minute;
}

/**
 * 格式化晴空都时间点，并在浏览器非 UTC+9 时附带本地换算时间。
 * @param {number | undefined | null} ms
 * @param {boolean} [withOffset]
 * @returns {string}
 */
function fmtCityClock(ms, withOffset = false) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return withOffset ? '--:-- 晴空都时间（UTC+9）' : '--:-- 晴空都时间';
  }
  const c = cityTimeParts(ms);
  const cClock = `${pad2(c.hour)}:${pad2(c.minute)}`;
  const l = browserLocalParts(ms);
  if (isSameLocalDay(c, l) && c.hour === l.hour && c.minute === l.minute) {
    return withOffset ? `${cClock} 晴空都时间（UTC+9）` : `${cClock} 晴空都时间`;
  }
  const lClock = `${pad2(l.hour)}:${pad2(l.minute)}`;
  const lText = isSameLocalDay(c, l) ? lClock : `${pad2(l.month)}-${pad2(l.day)} ${lClock}`;
  return withOffset
    ? `${cClock} 晴空都时间（UTC+9，你的时间 ${lText}）`
    : `${cClock} 晴空都时间（你的时间 ${lText}）`;
}

/**
 * 将晴空都时间 HH:MM 换算为浏览器本地 HH:MM（供无时间戳的固定日程说明使用）。
 * @param {number} hh
 * @param {number} mm
 * @param {number} [refMs]
 * @returns {string}
 */
function cityWallToLocalClock(hh, mm, refMs) {
  const baseMs = typeof refMs === 'number' && Number.isFinite(refMs) ? refMs : Date.now();
  const cBase = cityTimeParts(baseMs);
  const utcMs = Date.UTC(cBase.year, cBase.month - 1, cBase.day, hh, mm) - CITY_OFFSET_MS;
  const l = browserLocalParts(utcMs);
  return `${pad2(l.hour)}:${pad2(l.minute)}`;
}

/**
 * 格式化地点营业时间串（如 "08:00–21:00"、"10:00–21:00（周四公休）"、"全天"）。
 * @param {string | undefined | null} hoursStr
 * @param {number} [refMs]
 * @returns {string}
 */
function fmtCityHours(hoursStr, refMs) {
  const raw = String(hoursStr || '').trim();
  if (!raw || raw === '全天') return raw;
  const baseMs = typeof refMs === 'number' && Number.isFinite(refMs) ? refMs : Date.now();
  const tailMatch = /^(.*?)(（[^）]+）)$/.exec(raw);
  const main = tailMatch ? tailMatch[1] : raw;
  const note = tailMatch ? tailMatch[2].slice(1, -1) : '';
  const rangeRe = /(\d{2}):(\d{2})\s*[–-]\s*(\d{2}):(\d{2})/g;
  if (!rangeRe.test(main)) return raw;
  rangeRe.lastIndex = 0;
  if (isBrowserUtcPlus9(baseMs)) {
    return note ? `${main} 晴空都时间（${note}）` : `${main} 晴空都时间`;
  }
  /** @type {string[]} */
  const localRanges = [];
  let m;
  while ((m = rangeRe.exec(main)) !== null) {
    const s = cityWallToLocalClock(Number(m[1]), Number(m[2]), baseMs);
    const e = cityWallToLocalClock(Number(m[3]), Number(m[4]), baseMs);
    localRanges.push(`${s}–${e}`);
  }
  const localPart = `你的时间 ${localRanges.join('、')}`;
  return note ? `${main} 晴空都时间（${localPart}，${note}）` : `${main} 晴空都时间（${localPart}）`;
}

/**
 * 更新竞拍场次固定时刻说明，在非 UTC+9 浏览器中附带本地换算。
 * @param {number} [refMs]
 */
function syncAuctionScheduleNote(refMs) {
  const noteEl = document.getElementById('auction-schedule-note');
  if (!noteEl) return;
  const baseMs = typeof refMs === 'number' && Number.isFinite(refMs) ? refMs : Date.now();
  if (isBrowserUtcPlus9(baseMs)) {
    noteEl.textContent =
      '每天固定两场（晴空都时间午间 12:30 / 晚间 20:30 截标，04:00 切日），每人每场限密封出价一次，出价后可自由离店或下线，截标自动结算并发信箱通知。';
    return;
  }
  const noonLocal = cityWallToLocalClock(12, 30, baseMs);
  const eveLocal = cityWallToLocalClock(20, 30, baseMs);
  noteEl.textContent = `每天固定两场（晴空都时间午间 12:30 / 晚间 20:30 截标，你的时间 ${noonLocal} / ${eveLocal}；04:00 晴空都时间切日），每人每场限密封出价一次，出价后可自由离店或下线，截标自动结算并发信箱通知。`;
}

/**
 * @param {number} n
 * @returns {string}
 */
function fmtYen(n) {
  return `${Number(n || 0).toLocaleString('en-US')} 空币`;
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {{ className?: string; text?: string; attrs?: Record<string, string> }} [opts]
 * @returns {HTMLElementTagNameMap[K]}
 */
function make(tag, opts = {}) {
  const el = document.createElement(tag);
  if (opts.className) el.className = opts.className;
  if (opts.text !== undefined) el.textContent = opts.text;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) el.setAttribute(k, v);
  }
  return el;
}

const state = {
  clientId: getOrCreateClientId(),
  csrfToken: '',
  timezone: 'JST',
  heartbeatMs: 60_000,
  chatMaxChars: 300,
  loggedIn: false,
  /** @type {{ display_name: string; kind: string } | null} */
  principal: null,
  /** @type {{ id: string; name: string; in_city: boolean } | null} */
  sessionResident: null,
  /** @type {Record<string, any> | null} */
  config: null,
  /** @type {Record<string, any> | null} */
  view: null,
  /** @type {Record<string, any> | null} */
  publicView: null,
  /** @type {string | null} */
  selectedCatalogedWardId: null,
  /** @type {{ collected: number; total: number; stamps: Array<Record<string, any>> } | null} */
  stampBook: null,
  motionPaused: false,
  renderedSilhouetteArea: '',
  /** @type {number | null} */
  historyNext: null,
  itemOffset: 0,
  /** @type {number[]} */
  itemPageStack: [],
  lockerOffset: 0,
  /** @type {number[]} */
  lockerPageStack: [],
  /** @type {Map<string, Record<string, any>>} */
  inspectedItems: new Map(),
  /** @type {Record<string, any>[] | null} */
  recentAuctions: null,
  venueTodoSignature: '',
  auctionSignature: '',
  knownAuctionIds: '',
  /** @type {EventSource | null} */
  stream: null,
  /** @type {number | null} */
  heartbeatTimer: null,
  /** @type {number | null} */
  refreshTimer: null,
};

// ───────────────────────── DOM 引用 ─────────────────────────
const headerClock = mustEl('header-clock');
const headerUserBar = mustEl('header-user-bar');
const headerResidentBadge = mustEl('header-resident-badge');
const headerControlBadge = mustEl('header-control-badge');
const leaveCityBtn = /** @type {HTMLButtonElement} */ (mustEl('leave-city-btn'));
const logoutBtn = /** @type {HTMLButtonElement} */ (mustEl('logout-btn'));

const statusBanner = mustEl('status-banner');
const errorBanner = mustEl('error-banner');
const gateSection = mustEl('gate-section');
const loginCard = mustEl('login-card');
const enterCard = mustEl('enter-card');
const cityWorkspace = mustEl('city-workspace');
const controlBanner = mustEl('control-banner');
const claimControlBtn = /** @type {HTMLButtonElement} */ (mustEl('claim-control-btn'));
const transitBanner = mustEl('transit-banner');

const ticketForm = /** @type {HTMLFormElement} */ (mustEl('ticket-form'));
const ticketInput = /** @type {HTMLInputElement} */ (mustEl('ticket-input'));
const ticketError = mustEl('ticket-error');
const devForm = /** @type {HTMLFormElement} */ (mustEl('dev-form'));
const devNameInput = /** @type {HTMLInputElement} */ (mustEl('dev-name-input'));
const devNameError = mustEl('dev-name-error');

const enterForm = /** @type {HTMLFormElement} */ (mustEl('enter-form'));
const enterWelcomeText = mustEl('enter-welcome-text');
const enterNameField = mustEl('enter-name-field');
const enterNameInput = /** @type {HTMLInputElement} */ (mustEl('enter-name-input'));
const enterNameError = mustEl('enter-name-error');
const enterBioInput = /** @type {HTMLInputElement} */ (mustEl('enter-bio-input'));
const enterStationFieldset = /** @type {HTMLFieldSetElement} */ (mustEl('enter-station-fieldset'));
const entryStationRadios = mustEl('entry-station-radios');
const enterSubmitBtn = /** @type {HTMLButtonElement} */ (mustEl('enter-submit-btn'));

const chatForm = /** @type {HTMLFormElement} */ (mustEl('chat-form'));
const chatInput = /** @type {HTMLTextAreaElement} */ (mustEl('chat-input'));
const chatError = mustEl('chat-error');
const chatSubmitBtn = /** @type {HTMLButtonElement} */ (mustEl('chat-submit-btn'));

const profileForm = /** @type {HTMLFormElement} */ (mustEl('profile-form'));
const profileNameInput = /** @type {HTMLInputElement} */ (mustEl('profile-name-input'));
const profileBioInput = /** @type {HTMLInputElement} */ (mustEl('profile-bio-input'));
const profileError = mustEl('profile-error');
const profileSubmitBtn = /** @type {HTMLButtonElement} */ (mustEl('profile-submit-btn'));

const refreshHistoryBtn = /** @type {HTMLButtonElement} */ (mustEl('refresh-history-btn'));
const moreHistoryBtn = /** @type {HTMLButtonElement} */ (mustEl('more-history-btn'));
const lcdBoard = mustEl('lcd-board');
const lcdStampBtn = /** @type {HTMLButtonElement} */ (mustEl('lcd-stamp-btn'));
const sceneStampBtn = /** @type {HTMLButtonElement} */ (mustEl('scene-stamp-btn'));
const toggleMotionBtn = /** @type {HTMLButtonElement} */ (mustEl('toggle-motion-btn'));
const travelMapLegend = mustEl('travel-map-legend');
const travelWardDetail = mustEl('travel-ward-detail');
const overviewMapLegend = mustEl('overview-map-legend');
const overviewWardDetail = mustEl('overview-ward-detail');

// ───────────────────────── 动态城市目录、交通拓扑与印章派生（消费 /config 与 /public） ─────────────────────────

/**
 * @typedef {{
 *   id: string;
 *   placeId: string;
 *   area: string;
 *   code: string;
 *   name: string;
 *   openness: string;
 *   isSubStation: boolean;
 *   lineKey: string;
 *   lineSummary: string;
 *   stampTitle: string;
 *   stampEmblem: string;
 *   hasStamp: boolean;
 *   mapCenterKm: { x: number; y: number } | null;
 * }} StationMeta
 */

/**
 * @typedef {{
 *   id: string;
 *   fromStation: string;
 *   toStation: string;
 *   fromPlace: string;
 *   toPlace: string;
 *   line: string;
 *   lineId: string;
 *   mode: string;
 *   minutes: number;
 *   fareYen: number;
 *   open: boolean;
 *   openness: string;
 *   emergencyOnly: boolean;
 * }} EdgeMeta
 */

/**
 * @param {string | undefined | null} mode
 * @returns {boolean}
 */
function isTransitMode(mode) {
  return mode === 'train' || mode === 'ferry' || mode === 'airship';
}

/**
 * @param {string | undefined | null} mode
 * @param {string | undefined | null} lineName
 * @returns {string}
 */
function transitModeLabel(mode, lineName) {
  const line = String(lineName || '');
  if (mode === 'ferry') return line ? `水上巴士（${line}）` : '水上巴士';
  if (mode === 'airship') return line ? `飞艇（${line}）` : '飞艇';
  if (mode === 'train') return line ? `电车（${line}）` : '电车';
  return '步行';
}

/**
 * @param {string | undefined} lineName
 * @param {string | undefined} mode
 * @param {string | undefined} [lineId]
 * @returns {string}
 */
function lineKeyOf(lineName, mode, lineId) {
  if (mode === 'walk') return 'walk';
  const id = String(lineId || '');
  if (id.startsWith('L1')) return 'l1';
  if (id.startsWith('L2')) return 'l2';
  if (id.startsWith('L3')) return 'l3';
  if (id.startsWith('L4')) return 'l4';
  if (id.startsWith('L5')) return 'l5';
  if (id.startsWith('L6')) return 'l6';
  if (id.startsWith('A1')) return 'a1';
  if (id.startsWith('A2')) return 'a2';
  if (id.startsWith('S1')) return 's1';
  if (mode === 'ferry') return 'ferry';
  if (mode === 'airship') return 'airship';
  const s = String(lineName || '');
  if (s.includes('北环')) return 'l2';
  if (s.includes('湾岸')) return 'l3';
  if (s.includes('紫星')) return 'l4';
  if (s.includes('水上')) return 'l5';
  if (s.includes('萤瀑')) return 'l6';
  if (s.includes('环城飞艇')) return 'a1';
  if (s.includes('海湾快艇')) return 'a2';
  if (s.includes('晴环')) return 'l1';
  return 'default';
}

/**
 * @returns {Array<Record<string, any>>}
 */
function getCatalogAreas() {
  const pubAreas = Array.isArray(state.publicView?.areas) ? state.publicView.areas : [];
  const cfgAreas = Array.isArray(state.config?.areas) ? state.config.areas : [];
  /** @type {Map<string, Record<string, any>>} */
  const byId = new Map();
  for (const a of cfgAreas) {
    if (a && a.id) byId.set(String(a.id), { ...a });
  }
  for (const a of pubAreas) {
    if (!a || !a.id) continue;
    const id = String(a.id);
    const prev = byId.get(id) || {};
    byId.set(id, { ...prev, ...a });
  }
  return Array.from(byId.values());
}

/**
 * @returns {StationMeta[]}
 */
function getCatalogStations() {
  const pubStations = Array.isArray(state.publicView?.transit?.stations) ? state.publicView.transit.stations : [];
  const cfgStations = Array.isArray(state.config?.stations) ? state.config.stations : [];
  const areaById = new Map(getCatalogAreas().map((a) => [String(a.id), a]));
  const stampByStationId = new Map(
    (state.stampBook?.stamps || []).map((s) => [String(s.station_id), s]),
  );

  /** @type {Map<string, Record<string, any>>} */
  const merged = new Map();
  for (const s of cfgStations) {
    if (s && s.id) merged.set(String(s.id), { ...s });
  }
  for (const s of pubStations) {
    if (!s || !s.id) continue;
    const id = String(s.id);
    const prev = merged.get(id) || {};
    merged.set(id, { ...prev, ...s });
  }

  /** @type {StationMeta[]} */
  const out = [];
  for (const raw of merged.values()) {
    const areaId = String(raw.area || '');
    const areaMeta = areaById.get(areaId);
    const lines = Array.isArray(raw.lines) ? raw.lines.map((x) => String(x)) : [];
    const stampInfo = raw.stamp || stampByStationId.get(String(raw.id));
    const code = String(
      raw.code || areaMeta?.station_code || (areaId ? areaId.slice(0, 2).toUpperCase() : 'ST'),
    );
    const center = raw.map_center_km || areaMeta?.map_center_km || null;
    const mapCenterKm =
      center && typeof center.x === 'number' && typeof center.y === 'number'
        ? { x: Number(center.x), y: Number(center.y) }
        : null;
    const lineSummary = lines.length > 0 ? `晴空都交通 · ${lines.join(' · ')}` : '晴空都交通网';
    out.push({
      id: String(raw.id || ''),
      placeId: String(raw.place_id || ''),
      area: areaId,
      code,
      name: String(raw.name || raw.id || ''),
      openness: String(raw.openness || areaMeta?.openness || 'livable'),
      isSubStation: Boolean(raw.is_sub_station),
      lineKey: lineKeyOf(lines[0], 'train'),
      lineSummary,
      stampTitle: String(stampInfo?.title || `${String(raw.name || '车站')} · 纪念站章`),
      stampEmblem: String(stampInfo?.emblem || ''),
      hasStamp: Boolean(stampInfo),
      mapCenterKm,
    });
  }
  return out;
}

/**
 * @returns {StationMeta[]}
 */
function getMainStations() {
  return getCatalogStations().filter((s) => !s.isSubStation);
}

/**
 * @returns {StationMeta[]}
 */
function getOpenMainStations() {
  return getMainStations().filter((s) => s.openness !== 'cataloged');
}

/**
 * @returns {EdgeMeta[]}
 */
function getCatalogEdges() {
  const rawEdges = Array.isArray(state.publicView?.transit?.edges) ? state.publicView.transit.edges : [];
  return rawEdges.map((/** @type {any} */ e) => ({
    id: String(e.id || ''),
    fromStation: String(e.from_station || ''),
    toStation: String(e.to_station || ''),
    fromPlace: String(e.from_place || ''),
    toPlace: String(e.to_place || ''),
    line: String(e.line || ''),
    lineId: String(e.line_id || ''),
    mode: String(e.mode || 'train'),
    minutes: Number(e.minutes || 0),
    fareYen: Number(e.fare_yen || 0),
    open: Boolean(e.open),
    openness: String(e.openness || 'livable'),
    emergencyOnly: Boolean(e.emergency_only),
  }));
}

/**
 * @returns {Array<{ id: string; code: string; name: string; mode: string; color: string; is_loop?: boolean }>}
 */
function getCatalogLines() {
  if (Array.isArray(state.publicView?.transit?.lines) && state.publicView.transit.lines.length > 0) {
    return state.publicView.transit.lines;
  }
  if (Array.isArray(state.config?.lines) && state.config.lines.length > 0) {
    return state.config.lines;
  }
  return [];
}

/**
 * @param {string | undefined | null} areaOrPlace
 * @returns {StationMeta}
 */
function stationMetaFor(areaOrPlace) {
  const raw = String(areaOrPlace || '');
  const areaPrefix = raw.includes(':') ? raw.split(':')[0] : raw;
  const all = getMainStations();
  const hit = all.find((s) => s.placeId === raw || s.id === raw || s.area === areaPrefix);
  if (hit) return hit;
  const fallbackArea = getCatalogAreas().find((a) => String(a.id) === areaPrefix);
  return {
    id: areaPrefix ? `st:${areaPrefix}` : '',
    placeId: raw || (areaPrefix ? `${areaPrefix}:station` : ''),
    area: areaPrefix,
    code: String(fallbackArea?.station_code || (areaPrefix ? areaPrefix.slice(0, 2).toUpperCase() : '—')),
    name: fallbackArea ? `${String(fallbackArea.name)}站` : areaPrefix || '晴空都',
    openness: String(fallbackArea?.openness || 'livable'),
    isSubStation: false,
    lineKey: 'default',
    lineSummary: '晴空都交通网',
    stampTitle: '车站纪念印章台',
    stampEmblem: '',
    hasStamp: false,
    mapCenterKm: null,
  };
}

/**
 * @param {string | undefined} placeId
 * @returns {string}
 */
function friendlyPlaceLabel(placeId) {
  const id = String(placeId || '');
  if (!id) return '未知地点';
  const st = getCatalogStations().find((s) => s.placeId === id);
  if (st) return st.name;
  const areas = getCatalogAreas();
  for (const a of areas) {
    for (const p of Array.isArray(a.places) ? a.places : []) {
      if (p.id === id) return String(p.name || id);
    }
  }
  return id;
}

/**
 * 动态渲染首次入城入口站单选卡（完全由 /city/api/config.entry_stations 派生，不含 cataloged 片区）。
 */
function renderEntryStationRadios() {
  const entries = Array.isArray(state.config?.entry_stations) ? state.config.entry_stations : [];
  if (entries.length === 0) return;
  const prevChecked = /** @type {HTMLInputElement | null} */ (
    entryStationRadios.querySelector('input[name="entry"]:checked')
  );
  const prevVal = prevChecked ? prevChecked.value : '';
  entryStationRadios.replaceChildren();
  for (let i = 0; i < entries.length; i += 1) {
    const st = entries[i];
    const placeId = String(st.place_id || '');
    const areaSlug = String(st.area || placeId.split(':')[0] || `entry-${i}`);
    const inputId = `entry-${areaSlug}`;
    const label = make('label', { className: 'radio-card', attrs: { for: inputId } });
    const isChecked = prevVal ? prevVal === placeId : i === 0;
    const input = /** @type {HTMLInputElement} */ (
      make('input', {
        attrs: {
          type: 'radio',
          id: inputId,
          name: 'entry',
          value: placeId,
          ...(isChecked ? { checked: '' } : {}),
        },
      })
    );
    input.checked = isChecked;
    const body = make('span');
    body.appendChild(make('strong', { text: String(st.name || placeId) }));
    const subtitle = String(st.blurb || (st.area_name ? `${st.area_name}开放入口站` : '开放入口站'));
    body.appendChild(make('small', { text: subtitle }));
    label.appendChild(input);
    label.appendChild(body);
    entryStationRadios.appendChild(label);
  }
}

/**
 * 将片区物理公里坐标投影至 SVG 视图框（北向为 -y），自动适配 3 区与 12 区视图。
 * @param {StationMeta[]} stations
 * @param {number} width
 * @param {number} height
 * @returns {Map<string, { x: number; y: number; labelDy: number }>}
 */
function computeStationLayout(stations, width, height) {
  /** @type {Map<string, { x: number; y: number; labelDy: number }>} */
  const pos = new Map();
  if (stations.length === 0) return pos;
  const padX = stations.length > 6 ? 68 : 132;
  const padTop = stations.length > 6 ? 38 : 64;
  const padBottom = stations.length > 6 ? 48 : 64;

  /** @type {Array<{ st: StationMeta; kx: number; ky: number }>} */
  const pts = stations.map((st, idx) => {
    if (st.mapCenterKm) return { st, kx: st.mapCenterKm.x, ky: st.mapCenterKm.y };
    const angle = (idx / Math.max(1, stations.length)) * Math.PI * 2;
    return { st, kx: Math.cos(angle) * 2.5, ky: Math.sin(angle) * 2.5 };
  });

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.kx < minX) minX = p.kx;
    if (p.kx > maxX) maxX = p.kx;
    if (p.ky < minY) minY = p.ky;
    if (p.ky > maxY) maxY = p.ky;
  }
  const spanX = Math.max(0.5, maxX - minX);
  const spanY = Math.max(0.5, maxY - minY);
  const usableW = Math.max(120, width - padX * 2);
  const usableH = Math.max(100, height - padTop - padBottom);

  for (const p of pts) {
    const nx = maxX === minX ? 0.5 : (p.kx - minX) / spanX;
    const ny = maxY === minY ? 0.5 : (maxY - p.ky) / spanY;
    const x = Math.round(padX + nx * usableW);
    const y = Math.round(padTop + ny * usableH);
    const labelDy = y < padTop + 18 ? -18 : stations.length > 6 ? 26 : 32;
    pos.set(p.st.id, { x, y, labelDy });
  }
  return pos;
}

/**
 * 渲染动态线路图例条（纯 CSS class，零行内 style）。
 * @param {HTMLElement} containerEl
 */
function renderMapLegend(containerEl) {
  const lines = getCatalogLines();
  containerEl.replaceChildren();
  if (lines.length === 0) {
    containerEl.hidden = true;
    return;
  }
  containerEl.hidden = false;
  for (const l of lines) {
    const key = lineKeyOf(l.name, l.mode, l.id);
    const item = make('span', { className: 'map-legend-item' });
    item.appendChild(make('span', { className: `map-legend-swatch map-legend-swatch-${key}`, attrs: { 'aria-hidden': 'true' } }));
    const modeTag = l.mode === 'ferry' ? '水运' : l.mode === 'airship' ? '飞艇' : '铁道';
    const loopTag = l.is_loop ? ' · 环线运营' : '';
    item.appendChild(make('span', { text: `${l.code} ${l.name}（${modeTag}${loopTag}）` }));
    containerEl.appendChild(item);
  }
}

/**
 * 展示规划在建片区的只读说明卡（严格不提供「前往」或「路线试算」按钮）。
 * @param {string | null} areaId
 */
function renderCatalogedWardDetail(areaId) {
  state.selectedCatalogedWardId = areaId;
  const targets = [travelWardDetail, overviewWardDetail];
  if (!areaId) {
    for (const el of targets) {
      el.hidden = true;
      el.replaceChildren();
    }
    return;
  }
  const areaMeta = getCatalogAreas().find((a) => String(a.id) === areaId);
  if (!areaMeta || areaMeta.openness !== 'cataloged') {
    for (const el of targets) {
      el.hidden = true;
      el.replaceChildren();
    }
    return;
  }
  for (const el of targets) {
    el.replaceChildren();
    const head = make('div', { className: 'card-head' });
    head.appendChild(make('strong', { text: String(areaMeta.name || areaId) }));
    const right = make('div', { className: 'entity-actions' });
    right.appendChild(make('span', { className: 'badge', text: '规划在建 · 暂未开放' }));
    const closeBtn = make('button', {
      className: 'btn btn-ghost btn-compact',
      text: '收起',
      attrs: { type: 'button' },
    });
    closeBtn.addEventListener('click', () => renderCatalogedWardDetail(null));
    right.appendChild(closeBtn);
    head.appendChild(right);
    el.appendChild(head);
    el.appendChild(
      make('p', {
        className: 'muted small-note',
        text: String(areaMeta.blurb || '这片区还在建设中，暂时还去不了。'),
      }),
    );
    el.hidden = false;
  }
}

/**
 * 从晴空都时间 local_time（"YYYY-MM-DD HH:MM" 或 "HH:MM"）解析小时，决定昼夜天色分段。
 * @param {string | undefined} localTime
 * @returns {{ tod: 'dawn' | 'day' | 'dusk' | 'night'; label: string; hhmm: string }}
 */
function parseTimeOfDay(localTime) {
  const m = /(\d{2}):(\d{2})$/.exec(String(localTime || '').trim());
  const hh = m ? Number(m[1]) : 12;
  const hhmm = m ? `${m[1]}:${m[2]}` : '--:--';
  if (hh >= 5 && hh <= 6) return { tod: 'dawn', label: '朝霞', hhmm };
  if (hh >= 7 && hh <= 15) return { tod: 'day', label: '白昼', hhmm };
  if (hh >= 16 && hh <= 18) return { tod: 'dusk', label: '夕照', hhmm };
  return { tod: 'night', label: '夜色', hhmm };
}

/**
 * 严格按真实天气快照判别晴/阴/真雨：合成回退绝不伪造降雨。
 * @param {Record<string, any> | null | undefined} w
 * @returns {{ sky: 'clear' | 'cloudy' | 'rain'; summary: string }}
 */
function resolveWindowSky(w) {
  if (!w) return { sky: 'clear', summary: '天气同步中' };
  const src = w.source === 'open-meteo' ? 'Open-Meteo' : w.source === 'qingkong' ? '晴空都气象台' : '合成回退';
  const temp = typeof w.temp_c === 'number' ? ` ${w.temp_c}°C` : '';
  if (w.rain === true && w.source !== 'synthetic') {
    return { sky: 'rain', summary: `${w.text || '降雨'}${temp}（实时真雨 · ${src}）` };
  }
  if (typeof w.code === 'number' && w.code >= 2) {
    return { sky: 'cloudy', summary: `${w.text || '多云'}${temp}（${src}）` };
  }
  return { sky: 'clear', summary: `${w.text || '晴朗'}${temp}（${src}）` };
}

/** @param {boolean} isQingkong */
function syncFooterWeatherSource(isQingkong) {
  const el = document.getElementById('footer-weather-source');
  if (el) el.textContent = isQingkong ? '晴空都自研天象引擎' : 'Open-Meteo（CC BY 4.0）';
}

const bagPager = mustEl('bag-pager');
const bagPageStatus = mustEl('bag-page-status');
const bagPrevBtn = /** @type {HTMLButtonElement} */ (mustEl('bag-prev-btn'));
const bagNextBtn = /** @type {HTMLButtonElement} */ (mustEl('bag-next-btn'));

const lockerPager = mustEl('locker-pager');
const lockerPageStatus = mustEl('locker-page-status');
const lockerPrevBtn = /** @type {HTMLButtonElement} */ (mustEl('locker-prev-btn'));
const lockerNextBtn = /** @type {HTMLButtonElement} */ (mustEl('locker-next-btn'));

const sceneVenueCard = mustEl('scene-venue-card');
const sceneVenueBadge = mustEl('scene-venue-badge');
const venueLobbyBox = mustEl('venue-lobby-box');
const venueOpenForm = /** @type {HTMLFormElement} */ (mustEl('venue-open-form'));
const venueOpenSubmitBtn = /** @type {HTMLButtonElement} */ (mustEl('venue-open-submit-btn'));
const venueTablesList = mustEl('venue-tables-list');
const venueActiveBox = mustEl('venue-active-box');
const venueTableSummary = mustEl('venue-table-summary');
const venuePrivateBox = mustEl('venue-private-box');
const venueTodoBox = mustEl('venue-todo-box');
const venueStartBtn = /** @type {HTMLButtonElement} */ (mustEl('venue-start-btn'));
const venueLeaveBtn = /** @type {HTMLButtonElement} */ (mustEl('venue-leave-btn'));

const sceneAuctionCard = mustEl('scene-auction-card');
const auctionRefreshBtn = /** @type {HTMLButtonElement} */ (mustEl('auction-refresh-btn'));
const sceneAuctionsList = mustEl('scene-auctions-list');
const auctionHistoryBox = mustEl('auction-history-box');
const auctionHistoryList = mustEl('auction-history-list');

// ───────────────────────── 通知与错误 ─────────────────────────

/**
 * @param {string} msg
 */
function showNotice(msg) {
  if (!msg) {
    statusBanner.hidden = true;
    statusBanner.textContent = '';
    return;
  }
  statusBanner.textContent = msg;
  statusBanner.hidden = false;
}

/**
 * @param {string} msg
 */
function showError(msg) {
  if (!msg) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.textContent = msg;
  errorBanner.hidden = false;
}

/**
 * @param {HTMLElement} errEl
 * @param {HTMLInputElement | HTMLTextAreaElement} inputEl
 * @param {string} msg
 */
function setFieldError(errEl, inputEl, msg) {
  const errId = errEl.id;
  const updateDescribedBy = (/** @type {boolean} */ show) => {
    if (!errId || !inputEl.dataset?.error) return;
    const ids = (inputEl.getAttribute?.('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errId);
    if (show) ids.push(errId);
    if (ids.length) inputEl.setAttribute('aria-describedby', ids.join(' '));
    else inputEl.removeAttribute('aria-describedby');
  };
  if (!msg) {
    errEl.hidden = true;
    errEl.textContent = '';
    inputEl.setAttribute('aria-invalid', 'false');
    updateDescribedBy(false);
  } else {
    errEl.textContent = msg;
    errEl.hidden = false;
    inputEl.setAttribute('aria-invalid', 'true');
    updateDescribedBy(true);
  }
}

// ───────────────────────── HTTP 客户端 ─────────────────────────

class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {string | undefined} reason
   * @param {Record<string, any>} body
   */
  constructor(status, code, message, reason, body) {
    super(message);
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.body = body;
  }
}

/**
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 * @param {boolean} [retriedCsrf]
 * @returns {Promise<Record<string, any>>}
 */
async function apiCall(method, path, body, retriedCsrf = false) {
  /** @type {Record<string, string>} */
  const headers = {
    'X-City-Client': state.clientId,
  };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    if (state.csrfToken) headers['X-City-CSRF'] = state.csrfToken;
  }
  const res = await fetch(`/city/api${path}`, {
    method,
    credentials: 'same-origin',
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  /** @type {Record<string, any>} */
  let data = {};
  try {
    data = /** @type {Record<string, any>} */ (await res.json());
  } catch {
    /* non-JSON fallback */
  }
  if (!res.ok) {
    if (res.status === 403 && data.reason === 'csrf_invalid' && !retriedCsrf) {
      await syncSession();
      return apiCall(method, path, body, true);
    }
    if (res.status === 409 && data.error === 'CONTROL_LOST') {
      if (state.view && data.control) {
        state.view.control = data.control;
        renderWorkspace();
      }
    }
    throw new ApiError(res.status, String(data.error || 'ERROR'), String(data.message || '请求失败'), data.reason, data);
  }
  return data;
}

// ───────────────────────── 标签页无障碍控制 ─────────────────────────

const tabButtons = /** @type {HTMLButtonElement[]} */ (Array.from(document.querySelectorAll('.tablist [role="tab"]')));
const tabPanels = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('[role="tabpanel"]')));

/**
 * @param {string} tabId
 * @param {boolean} [moveFocus]
 */
function activateTab(tabId, moveFocus = false) {
  for (const btn of tabButtons) {
    const selected = btn.id === tabId;
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    btn.tabIndex = selected ? 0 : -1;
    if (selected && moveFocus) btn.focus();
  }
  for (const panel of tabPanels) {
    const owner = panel.getAttribute('aria-labelledby');
    if (owner === tabId) {
      panel.removeAttribute('hidden');
    } else {
      panel.setAttribute('hidden', 'until-found');
    }
  }
  if (tabId === 'tab-overview') void loadPublicOverview();
  if (tabId === 'tab-life' && !state.stampBook) void loadStampBook();
  if (tabId === 'tab-social' && state.historyNext === null) void loadHistory(true);
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => activateTab(btn.id, false));
  btn.addEventListener('keydown', (ev) => {
    const idx = tabButtons.indexOf(btn);
    if (idx < 0) return;
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabButtons.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = tabButtons.length - 1;
    if (nextIdx >= 0) {
      ev.preventDefault();
      const target = tabButtons[nextIdx];
      if (target) activateTab(target.id, true);
    }
  });
}

for (const panel of tabPanels) {
  panel.addEventListener('beforematch', () => {
    const owner = panel.getAttribute('aria-labelledby');
    if (owner) activateTab(owner, false);
  });
}

// ───────────────────────── 实时流与保活 ─────────────────────────

function stopRealtime() {
  if (state.stream) {
    state.stream.close();
    state.stream = null;
  }
  if (state.heartbeatTimer !== null) {
    window.clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
  if (state.refreshTimer !== null) {
    window.clearTimeout(state.refreshTimer);
    state.refreshTimer = null;
  }
}

function scheduleRefreshMe() {
  if (state.refreshTimer !== null) return;
  state.refreshTimer = window.setTimeout(() => {
    state.refreshTimer = null;
    void refreshMe();
  }, 150);
}

function startRealtime() {
  stopRealtime();
  if (!state.view || !state.view.me?.in_city) return;
  const cursor = encodeURIComponent(String(state.view.cursor || ''));
  const client = encodeURIComponent(state.clientId);
  const es = new EventSource(`/city/api/stream?client_id=${client}&cursor=${cursor}`);
  es.addEventListener('private', () => {
    scheduleRefreshMe();
  });
  es.addEventListener('public', () => {
    const overviewTab = document.getElementById('tab-overview');
    if (overviewTab?.getAttribute('aria-selected') === 'true') void loadPublicOverview();
  });
  es.addEventListener('resync', () => {
    scheduleRefreshMe();
  });
  es.addEventListener('revoked', () => {
    stopRealtime();
    state.loggedIn = false;
    state.csrfToken = '';
    state.view = null;
    state.sessionResident = null;
    renderApp();
    showNotice('登录会话已退出或失效，请重新使用票据登录。');
  });
  state.stream = es;

  state.heartbeatTimer = window.setInterval(async () => {
    if (!state.view?.me?.in_city) return;
    try {
      const hb = await apiCall('POST', '/heartbeat', { client_id: state.clientId });
      if (state.view && hb.control) {
        state.view.control = hb.control;
        renderHeaderAndControl();
      }
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'UNAUTHENTICATED' || e.reason === 'not_in_city')) {
        await syncSession();
        renderApp();
      }
    }
  }, state.heartbeatMs);
}

// ───────────────────────── 数据拉取与动作提交 ─────────────────────────

function resetInventoryPaging() {
  state.itemOffset = 0;
  state.itemPageStack = [];
  state.lockerOffset = 0;
  state.lockerPageStack = [];
  state.inspectedItems.clear();
}

/** @returns {string} */
function buildMePath() {
  const params = new URLSearchParams();
  params.set('client_id', state.clientId);
  if (state.itemOffset > 0) params.set('item_offset', String(state.itemOffset));
  if (state.lockerOffset > 0) params.set('locker_offset', String(state.lockerOffset));
  return `/me?${params.toString()}`;
}

/**
 * 当末页最后一件物品被取出/存入/消耗导致当前偏移页为空时，自动回退到有效上一页。
 * @param {Record<string, any>} v
 * @returns {boolean} 是否调整了页偏移需要重新拉取
 */
function reconcilePageOffsets(v) {
  let needsRefetch = false;
  const itemsPage = v.items_page;
  if (!itemsPage) {
    state.itemOffset = 0;
    state.itemPageStack = [];
  } else {
    if (typeof itemsPage.offset === 'number') state.itemOffset = itemsPage.offset;
    if (state.itemOffset > 0 && Array.isArray(v.items) && v.items.length === 0 && Number(itemsPage.total || 0) > 0) {
      state.itemOffset = state.itemPageStack.length > 0 ? (state.itemPageStack.pop() ?? 0) : 0;
      needsRefetch = true;
    }
  }
  const lockerPage = v.locker_page;
  if (!lockerPage) {
    state.lockerOffset = 0;
    state.lockerPageStack = [];
  } else {
    if (typeof lockerPage.offset === 'number') state.lockerOffset = lockerPage.offset;
    if (state.lockerOffset > 0 && Array.isArray(v.locker_items) && v.locker_items.length === 0 && Number(lockerPage.total || 0) > 0) {
      state.lockerOffset = state.lockerPageStack.length > 0 ? (state.lockerPageStack.pop() ?? 0) : 0;
      needsRefetch = true;
    }
  }
  return needsRefetch;
}

async function refreshMe() {
  try {
    let v = await apiCall('GET', buildMePath());
    if (reconcilePageOffsets(v)) {
      v = await apiCall('GET', buildMePath());
    }
    state.view = v;
    if (v.me) {
      state.sessionResident = { id: String(v.me.id), name: String(v.me.name), in_city: Boolean(v.me.in_city) };
    }
    if (!state.stampBook || (v.stamp_book && (state.stampBook.collected !== v.stamp_book.collected || state.stampBook.total !== v.stamp_book.total))) {
      void loadStampBook();
    }
    renderApp();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') {
      await syncSession();
      renderApp();
    }
  }
}

/**
 * @param {Record<string, unknown>} action
 * @param {string} [successNote]
 * @returns {Promise<Record<string, any> | null>}
 */
async function submitCityAction(action, successNote) {
  showError('');
  try {
    const out = await apiCall('POST', '/act', {
      client_id: state.clientId,
      request_id: newRequestId(),
      action,
      ...(state.itemOffset > 0 ? { item_offset: state.itemOffset } : {}),
      ...(state.lockerOffset > 0 ? { locker_offset: state.lockerOffset } : {}),
    });
    if (typeof action.item_id === 'string') {
      state.inspectedItems.delete(action.item_id);
    }
    if (out.view) {
      if (reconcilePageOffsets(out.view)) {
        await refreshMe();
      } else {
        state.view = out.view;
        renderApp();
      }
      if (action.type === 'stamp_station' || !state.stampBook) {
        await loadStampBook();
      }
    } else {
      await refreshMe();
    }
    if (successNote) showNotice(successNote);
    return out;
  } catch (e) {
    if (e instanceof ApiError) {
      showError(e.message);
      if (
        e.reason === 'auction_closed' ||
        e.reason === 'no_such_auction' ||
        e.reason === 'table_not_forming' ||
        e.reason === 'no_such_table'
      ) {
        void refreshMe();
      }
    } else {
      showError('网络请求失败，请稍后重试。');
    }
    return null;
  }
}

async function loadPublicOverview() {
  try {
    state.publicView = await apiCall('GET', '/public');
    const srcList = state.publicView?.sources;
    if (Array.isArray(srcList)) {
      syncFooterWeatherSource(srcList.some((s) => s && s.id === 'qingkong-weather'));
    }
    renderOverview();
    if (state.view?.me?.in_city) {
      renderCommuterDeck();
      renderTravelTopology();
    }
  } catch {
    /* ignore transient overview failure */
  }
}

async function loadStampBook() {
  if (!state.loggedIn || !state.sessionResident?.in_city) return;
  try {
    const res = await apiCall('GET', '/stamps');
    if (Array.isArray(res.stamps)) {
      state.stampBook = {
        collected: Number(res.collected || 0),
        total: Number(res.total || res.stamps.length),
        stamps: res.stamps,
      };
      renderStampBook();
      renderTravelTopology();
    }
  } catch {
    /* ignore transient stamp fetch failure */
  }
}

/**
 * @param {boolean} reset
 */
async function loadHistory(reset) {
  if (!state.loggedIn || !state.sessionResident) return;
  const beforeParam = !reset && state.historyNext ? `&before=${encodeURIComponent(String(state.historyNext))}` : '';
  try {
    const res = await apiCall('GET', `/history?limit=25${beforeParam}`);
    const list = mustEl('history-list');
    if (reset) list.replaceChildren();
    const msgs = Array.isArray(res.messages) ? res.messages : [];
    if (reset && msgs.length === 0) {
      list.appendChild(make('li', { className: 'muted small-note', text: '还没有听过的现场对话记录。' }));
    } else {
      for (const m of msgs) {
        const li = make('li', { className: 'chat-msg' });
        const head = make('div', { className: 'chat-msg-head' });
        head.appendChild(make('strong', { text: String(m.from?.name || '旅人') }));
        head.appendChild(make('span', { text: `${String(m.place || '')} · ${fmtCityClock(m.at_ms)}` }));
        li.appendChild(head);
        li.appendChild(make('div', { text: String(m.text || '') }));
        list.appendChild(li);
      }
    }
    state.historyNext = typeof res.next === 'number' ? res.next : null;
    moreHistoryBtn.hidden = state.historyNext === null;
  } catch (e) {
    if (e instanceof ApiError) showError(e.message);
  }
}

// ───────────────────────── 界面渲染（纯 DOM 构建） ─────────────────────────

function canControl() {
  return Boolean(state.view?.me?.in_city && state.view?.control?.mine);
}

/**
 * @param {string} gameType
 * @returns {string}
 */
function venueGameLabel(gameType) {
  if (gameType === 'liars_dice') return '大话骰';
  if (gameType === 'color_chain') return '彩牌接龙';
  return String(gameType || '桌游');
}

/**
 * @param {Record<string, any>} v
 * @param {boolean} writable
 */
function renderVenueCard(v, writable) {
  const canList = Array.isArray(v.can) ? v.can : [];
  const vt = v.venue_table && typeof v.venue_table === 'object' ? v.venue_table : null;
  const tables = Array.isArray(v.here?.tables) ? v.here.tables : [];
  const showVenue = Boolean(vt) || canList.includes('open_table') || tables.length > 0;
  sceneVenueCard.hidden = !showVenue;
  if (!showVenue) {
    state.venueTodoSignature = '';
    return;
  }

  if (!vt) {
    state.venueTodoSignature = '';
    venueLobbyBox.hidden = false;
    venueActiveBox.hidden = true;
    sceneVenueBadge.textContent = tables.length > 0 ? `${tables.length} 桌可选` : '可开桌';
    sceneVenueBadge.className = 'badge';
    venueOpenSubmitBtn.disabled = !writable || !canList.includes('open_table');

    venueTablesList.replaceChildren();
    if (tables.length === 0) {
      venueTablesList.appendChild(make('li', { className: 'muted small-note', text: '茶屋里还没有凑桌中的牌桌，可以自己先开一桌。' }));
    } else {
      for (const tbl of tables) {
        const li = make('li', { className: 'entity-item' });
        const meta = make('div', { className: 'entity-meta' });
        const statusTxt = tbl.status === 'forming' ? '等待入座' : '对局进行中';
        meta.appendChild(make('strong', { text: `${venueGameLabel(String(tbl.game))} · ${statusTxt}` }));
        meta.appendChild(make('span', { className: 'muted small-note', text: `桌号 ${tbl.id} · 当前 ${Number(tbl.players || 0)} 人` }));
        li.appendChild(meta);
        const joinBtn = make('button', {
          className: 'btn btn-secondary',
          text: tbl.status === 'forming' ? '入座同玩' : '已开局',
          attrs: { type: 'button' },
        });
        joinBtn.disabled = !writable || tbl.status !== 'forming' || !canList.includes('join_table');
        joinBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'join_table', table_id: tbl.id }, '已入座茶屋牌桌。');
        });
        li.appendChild(joinBtn);
        venueTablesList.appendChild(li);
      }
    }
    return;
  }

  venueLobbyBox.hidden = true;
  venueActiveBox.hidden = false;
  const gameLabel = venueGameLabel(String(vt.game));
  if (vt.status === 'forming') {
    sceneVenueBadge.textContent = `凑桌中（${Number(vt.players || 0)} 人）`;
    sceneVenueBadge.className = 'badge badge-warn';
  } else if (vt.todo) {
    sceneVenueBadge.textContent = '轮到你行动';
    sceneVenueBadge.className = 'badge badge-ok';
  } else {
    sceneVenueBadge.textContent = '等待其他玩家';
    sceneVenueBadge.className = 'badge';
  }

  venueTableSummary.replaceChildren();
  if (vt.status === 'forming') {
    venueTableSummary.appendChild(
      make('p', {
        text: `已入座【${gameLabel}】（桌号 ${vt.id}），当前同桌 ${Number(vt.players || 0)} 人。至少需要 2 位同在茶屋的玩家才可开局。`,
      }),
    );
  } else {
    const pub = vt.public && typeof vt.public === 'object' ? vt.public : {};
    venueTableSummary.appendChild(
      make('p', {
        text: `正在进行【${gameLabel}】第 ${vt.round ?? 1} 轮 · 你的座位：${vt.seat} 号（桌号 ${vt.id}）`,
      }),
    );
    if (vt.game === 'liars_dice') {
      const bidInfo = pub.current_bid
        ? `当前叫牌：${pub.current_bid.seat}号 叫 ${pub.current_bid.quantity} 个 ${pub.current_bid.face} 点`
        : `尚未叫牌（开叫至少 ${pub.min_open_quantity ?? 1} 个）`;
      venueTableSummary.appendChild(
        make('p', {
          className: 'small-note muted',
          text: `场上总骰 ${pub.total_dice ?? 0} 颗 · ${bidInfo} · 点数顺序 2<3<4<5<6<1`,
        }),
      );
      if (Array.isArray(pub.players) && pub.players.length > 0) {
        const seatsTxt = pub.players
          .map((/** @type {any} */ p) => `${p.seat}号 ${p.name}（${p.lives}命/${p.dice_count}骰）`)
          .join(' · ');
        venueTableSummary.appendChild(make('p', { className: 'small-note', text: `座位：${seatsTxt}` }));
      }
    } else if (vt.game === 'color_chain') {
      venueTableSummary.appendChild(
        make('p', {
          className: 'small-note muted',
          text: `顶牌：${pub.top_card ?? '—'} · 当前颜色：${pub.current_color ?? '—'} · 方向：${pub.direction ?? '—'} · 牌堆余 ${pub.draw_pile_count ?? 0} 张`,
        }),
      );
      if (Array.isArray(pub.players) && pub.players.length > 0) {
        const seatsTxt = pub.players
          .map((/** @type {any} */ p) => `${p.seat}号 ${p.name}（${p.hand_count}张）`)
          .join(' · ');
        venueTableSummary.appendChild(make('p', { className: 'small-note', text: `座位：${seatsTxt}` }));
      }
    }
  }

  // 私密手牌 / 私密骰子投影（仅自己可见）
  venuePrivateBox.replaceChildren();
  if (vt.you && typeof vt.you === 'object') {
    venuePrivateBox.hidden = false;
    if (vt.game === 'liars_dice') {
      const diceArr = Array.isArray(vt.you.dice) ? vt.you.dice : [];
      venuePrivateBox.appendChild(
        make('p', {
          text: `你的私密骰子：${diceArr.length ? diceArr.join(' · ') : '（等待摇骰）'}（剩余 ${vt.you.lives ?? 0} 条命，${vt.you.wild_ones ? '1 为百搭' : '1 不百搭'}）`,
        }),
      );
    } else if (vt.game === 'color_chain') {
      const handArr = Array.isArray(vt.you.hand) ? vt.you.hand : [];
      const playableArr = Array.isArray(vt.you.playable) ? vt.you.playable : [];
      venuePrivateBox.appendChild(make('p', { text: `你的私密手牌（${handArr.length} 张）：${handArr.join('、') || '无'}` }));
      if (playableArr.length > 0) {
        venuePrivateBox.appendChild(make('p', { className: 'small-note muted', text: `当前可出合法牌：${playableArr.join('、')}` }));
      }
    }
  } else {
    venuePrivateBox.hidden = true;
  }

  venueStartBtn.hidden = vt.status !== 'forming';
  venueStartBtn.disabled = !writable || Number(vt.players || 0) < 2;
  venueStartBtn.dataset.tableId = String(vt.id);
  venueLeaveBtn.disabled = !writable;

  // 待办行动表单
  const todo = vt.status === 'running' && vt.todo && typeof vt.todo === 'object' ? vt.todo : null;
  if (!todo) {
    state.venueTodoSignature = '';
    venueTodoBox.hidden = true;
    venueTodoBox.replaceChildren();
    return;
  }

  venueTodoBox.hidden = false;
  const actions = Array.isArray(todo.actions) ? todo.actions : [];
  const sig = `${vt.id}|${vt.round}|${vt.phase}|${actions.join(',')}|${writable}|${JSON.stringify(vt.public?.min_next_bid ?? null)}|${JSON.stringify(vt.you?.playable ?? null)}`;
  if (sig === state.venueTodoSignature && venueTodoBox.contains(document.activeElement)) {
    return;
  }
  state.venueTodoSignature = sig;
  venueTodoBox.replaceChildren();

  const secText = typeof todo.seconds_left === 'number' ? `（限时约 ${todo.seconds_left} 秒）` : '';
  venueTodoBox.appendChild(make('p', { className: 'lead-text', text: `${String(todo.prompt || '请行动')}${secText}` }));

  if (vt.game === 'liars_dice') {
    if (actions.includes('bid')) {
      const bidForm = make('form', { className: 'stack-form', attrs: { id: 'venue-dice-bid-form', novalidate: '' } });
      const row = make('div', { className: 'inline-controls' });
      const minBid = vt.public?.min_next_bid;
      const defaultQty = Number(minBid?.quantity ?? vt.public?.min_open_quantity ?? 1);
      const defaultFace = Number(minBid?.face ?? 2);

      const qField = make('div', { className: 'field' });
      qField.appendChild(make('label', { text: '叫牌个数（整数）', attrs: { for: 'dice-qty-input' } }));
      const qInput = /** @type {HTMLInputElement} */ (
        make('input', {
          attrs: {
            id: 'dice-qty-input',
            name: 'quantity',
            type: 'text',
            inputmode: 'numeric',
            enterkeyhint: 'send',
            autocomplete: 'off',
            autocorrect: 'off',
            autocapitalize: 'none',
            spellcheck: 'false',
            required: '',
            'aria-invalid': 'false',
            'data-error': 'dice-bid-error',
          },
        })
      );
      qInput.value = String(defaultQty);
      qField.appendChild(qInput);
      row.appendChild(qField);

      const fField = make('div', { className: 'field' });
      fField.appendChild(make('label', { text: '点数（2<3<4<5<6<1）', attrs: { for: 'dice-face-select' } }));
      const fSelect = /** @type {HTMLSelectElement} */ (make('select', { attrs: { id: 'dice-face-select', name: 'face' } }));
      for (const faceVal of [2, 3, 4, 5, 6, 1]) {
        const opt = make('option', {
          text: faceVal === 1 ? '1 点（最大/百搭）' : `${faceVal} 点`,
          attrs: { value: String(faceVal) },
        });
        if (faceVal === defaultFace) opt.selected = true;
        fSelect.appendChild(opt);
      }
      fField.appendChild(fSelect);
      row.appendChild(fField);
      bidForm.appendChild(row);

      const errEl = make('p', { className: 'field-error', attrs: { id: 'dice-bid-error' } });
      errEl.hidden = true;
      bidForm.appendChild(errEl);

      const actRow = make('div', { className: 'form-actions' });
      const bidBtn = make('button', { className: 'btn btn-primary', text: '提交叫牌', attrs: { type: 'submit', id: 'venue-dice-bid-btn' } });
      bidBtn.disabled = !writable;
      actRow.appendChild(bidBtn);

      if (actions.includes('challenge')) {
        const chalBtn = make('button', {
          className: 'btn btn-secondary',
          text: '开牌质疑',
          attrs: { type: 'button', id: 'venue-dice-challenge-btn' },
        });
        chalBtn.disabled = !writable;
        chalBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'challenge' } }, '已发起开牌质疑。');
        });
        actRow.appendChild(chalBtn);
      }
      bidForm.appendChild(actRow);

      qInput.addEventListener('input', () => setFieldError(errEl, qInput, ''));
      bidForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const qty = Number.parseInt(qInput.value.trim(), 10);
        const face = Number.parseInt(fSelect.value, 10);
        if (!Number.isInteger(qty) || qty < 1) {
          setFieldError(errEl, qInput, '请输入大于 0 的整数个数。');
          qInput.focus();
          return;
        }
        void submitCityAction(
          { type: 'game_act', table_id: vt.id, input: { action: 'bid', quantity: qty, face } },
          `已叫牌 ${qty} 个 ${face} 点。`,
        );
      });
      venueTodoBox.appendChild(bidForm);
    } else if (actions.includes('challenge')) {
      const chalBtn = make('button', {
        className: 'btn btn-primary',
        text: '开牌质疑',
        attrs: { type: 'button', id: 'venue-dice-challenge-btn' },
      });
      chalBtn.disabled = !writable;
      chalBtn.addEventListener('click', () => {
        void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'challenge' } }, '已发起开牌质疑。');
      });
      venueTodoBox.appendChild(chalBtn);
    }
    return;
  }

  if (vt.game === 'color_chain') {
    const colors = Array.isArray(vt.you?.colors) && vt.you.colors.length ? vt.you.colors : ['红', '黄', '蓝', '绿'];
    if (actions.includes('color')) {
      const colorForm = make('form', { className: 'stack-form', attrs: { id: 'venue-cc-color-form', novalidate: '' } });
      const field = make('div', { className: 'field' });
      field.appendChild(make('label', { text: '指定当前颜色', attrs: { for: 'cc-color-select' } }));
      const sel = /** @type {HTMLSelectElement} */ (make('select', { attrs: { id: 'cc-color-select', name: 'color' } }));
      for (const c of colors) sel.appendChild(make('option', { text: String(c), attrs: { value: String(c) } }));
      field.appendChild(sel);
      colorForm.appendChild(field);
      const btn = make('button', { className: 'btn btn-primary', text: '选定颜色', attrs: { type: 'submit' } });
      btn.disabled = !writable;
      colorForm.appendChild(btn);
      colorForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'color', color: sel.value } }, `已选定颜色 ${sel.value}。`);
      });
      venueTodoBox.appendChild(colorForm);
      return;
    }

    if (actions.includes('accept') || actions.includes('challenge')) {
      const row = make('div', { className: 'form-actions' });
      if (actions.includes('accept')) {
        const acceptBtn = make('button', { className: 'btn btn-primary', text: '不质疑（摸 4 张）', attrs: { type: 'button' } });
        acceptBtn.disabled = !writable;
        acceptBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'accept' } }, '已选择不质疑。');
        });
        row.appendChild(acceptBtn);
      }
      if (actions.includes('challenge')) {
        const chalBtn = make('button', { className: 'btn btn-secondary', text: '质疑变色+4', attrs: { type: 'button' } });
        chalBtn.disabled = !writable;
        chalBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'challenge' } }, '已发起质疑。');
        });
        row.appendChild(chalBtn);
      }
      venueTodoBox.appendChild(row);
      return;
    }

    const playable = Array.isArray(vt.you?.playable) ? vt.you.playable : [];
    if (actions.includes('play') && playable.length > 0) {
      const playForm = make('form', { className: 'stack-form', attrs: { id: 'venue-cc-play-form', novalidate: '' } });
      const row = make('div', { className: 'inline-controls' });

      const cardField = make('div', { className: 'field' });
      cardField.appendChild(make('label', { text: '选择要出的牌', attrs: { for: 'cc-card-select' } }));
      const cardSel = /** @type {HTMLSelectElement} */ (make('select', { attrs: { id: 'cc-card-select', name: 'card' } }));
      for (const cardName of playable) cardSel.appendChild(make('option', { text: String(cardName), attrs: { value: String(cardName) } }));
      cardField.appendChild(cardSel);
      row.appendChild(cardField);

      const colorField = make('div', { className: 'field' });
      colorField.appendChild(make('label', { text: '变色目标（仅变色牌）', attrs: { for: 'cc-wild-color-select' } }));
      const wildSel = /** @type {HTMLSelectElement} */ (make('select', { attrs: { id: 'cc-wild-color-select', name: 'color' } }));
      for (const c of colors) wildSel.appendChild(make('option', { text: String(c), attrs: { value: String(c) } }));
      colorField.appendChild(wildSel);
      const syncWild = () => {
        colorField.hidden = !String(cardSel.value).startsWith('变色');
      };
      syncWild();
      cardSel.addEventListener('change', syncWild);
      row.appendChild(colorField);
      playForm.appendChild(row);

      const callLabel = make('label', { className: 'checkbox-row', attrs: { for: 'cc-call-checkbox' } });
      const callBox = /** @type {HTMLInputElement} */ (make('input', { attrs: { id: 'cc-call-checkbox', name: 'call', type: 'checkbox' } }));
      callBox.checked = Array.isArray(vt.you?.hand) && vt.you.hand.length === 2;
      callLabel.appendChild(callBox);
      callLabel.appendChild(make('span', { text: '出牌后只剩 1 张时喊「最后一张」' }));
      playForm.appendChild(callLabel);

      const actRow = make('div', { className: 'form-actions' });
      const playBtn = make('button', { className: 'btn btn-primary', text: '出牌', attrs: { type: 'submit' } });
      playBtn.disabled = !writable;
      actRow.appendChild(playBtn);
      if (actions.includes('draw')) {
        const drawBtn = make('button', { className: 'btn btn-secondary', text: '摸一张', attrs: { type: 'button' } });
        drawBtn.disabled = !writable;
        drawBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'draw' } }, '已摸一张牌。');
        });
        actRow.appendChild(drawBtn);
      }
      if (actions.includes('pass')) {
        const passBtn = make('button', { className: 'btn btn-secondary', text: '过回合', attrs: { type: 'button' } });
        passBtn.disabled = !writable;
        passBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'pass' } }, '已过回合。');
        });
        actRow.appendChild(passBtn);
      }
      playForm.appendChild(actRow);

      playForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const chosen = cardSel.value;
        /** @type {Record<string, unknown>} */
        const input = { action: 'play', card: chosen, call: callBox.checked };
        if (chosen.startsWith('变色')) input.color = wildSel.value;
        void submitCityAction({ type: 'game_act', table_id: vt.id, input }, `已打出 ${chosen}。`);
      });
      venueTodoBox.appendChild(playForm);
    } else {
      const row = make('div', { className: 'form-actions' });
      if (actions.includes('draw')) {
        const drawBtn = make('button', { className: 'btn btn-primary', text: '摸一张', attrs: { type: 'button' } });
        drawBtn.disabled = !writable;
        drawBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'draw' } }, '已摸一张牌。');
        });
        row.appendChild(drawBtn);
      }
      if (actions.includes('pass')) {
        const passBtn = make('button', { className: 'btn btn-secondary', text: '过回合', attrs: { type: 'button' } });
        passBtn.disabled = !writable;
        passBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'game_act', table_id: vt.id, input: { action: 'pass' } }, '已过回合。');
        });
        row.appendChild(passBtn);
      }
      venueTodoBox.appendChild(row);
    }
  }
}

/**
 * @param {Record<string, any>} v
 * @param {boolean} writable
 */
function renderAuctionCard(v, writable) {
  const canList = Array.isArray(v.can) ? v.can : [];
  const auctions = Array.isArray(v.here?.auctions) ? v.here.auctions : [];
  const showAuction = canList.includes('auction_bid') || auctions.length > 0;
  sceneAuctionCard.hidden = !showAuction;
  if (!showAuction) {
    state.auctionSignature = '';
    state.knownAuctionIds = '';
    state.recentAuctions = null;
    return;
  }
  auctionRefreshBtn.disabled = !writable || !canList.includes('auction_view');

  const idsKey = auctions.map((/** @type {any} */ x) => String(x.id)).join(',');
  const rolledOver = Boolean(state.knownAuctionIds && idsKey && state.knownAuctionIds !== idsKey);
  state.knownAuctionIds = idsKey;
  if (rolledOver) {
    state.recentAuctions = null;
    showNotice('旧物密封竞拍会已切换至新场次，可对新拍品密封出价。');
  }

  for (const auc of auctions) {
    const countNode = sceneAuctionsList.querySelector(`[data-auc-count="${CSS.escape(String(auc.id))}"]`);
    if (countNode) countNode.textContent = `当前密封出价：${Number(auc.bid_count || 0)} 份`;
  }

  const sig = JSON.stringify({
    w: writable,
    a: auctions.map((/** @type {any} */ x) => [x.id, x.my_bid_yen ?? null, x.reserve_yen, x.closes_at_ms]),
  });
  const focusWasInside = sceneAuctionsList.contains(document.activeElement);
  if (sig !== state.auctionSignature || !focusWasInside) {
    state.auctionSignature = sig;
    sceneAuctionsList.replaceChildren();
    if (auctions.length === 0) {
      sceneAuctionsList.appendChild(make('li', { className: 'muted small-note', text: '当前场次准备中，请稍候或点击「查看场次记录」。' }));
    } else {
      for (const auc of auctions) {
        const li = make('li', { className: 'entity-item' });
        const meta = make('div', { className: 'entity-meta' });
        meta.appendChild(make('strong', { text: String(auc.item_name || auc.id) }));
        meta.appendChild(
          make('span', {
            className: 'muted small-note',
            text: `起拍价 ${fmtYen(auc.reserve_yen)} · 截标 ${fmtCityClock(auc.closes_at_ms)}`,
          }),
        );
        meta.appendChild(
          make('span', {
            className: 'muted small-note',
            text: `当前密封出价：${Number(auc.bid_count || 0)} 份`,
            attrs: { 'data-auc-count': String(auc.id) },
          }),
        );
        li.appendChild(meta);

        if (typeof auc.my_bid_yen === 'number') {
          li.appendChild(
            make('span', {
              className: 'badge badge-ok',
              text: `已密封出价 ${fmtYen(auc.my_bid_yen)}`,
            }),
          );
        } else {
          const bidForm = make('form', { className: 'stack-form', attrs: { novalidate: '', 'data-auction-form': String(auc.id) } });
          const inputId = `auction-bid-input-${String(auc.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          const errId = `auction-bid-error-${String(auc.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          const field = make('div', { className: 'field' });
          field.appendChild(
            make('label', {
              text: `密封出价（至少 ${fmtYen(auc.reserve_yen)} 整数）`,
              attrs: { for: inputId },
            }),
          );
          const bidInput = /** @type {HTMLInputElement} */ (
            make('input', {
              attrs: {
                id: inputId,
                name: 'yen',
                type: 'text',
                inputmode: 'numeric',
                enterkeyhint: 'send',
                autocomplete: 'off',
                autocorrect: 'off',
                autocapitalize: 'none',
                spellcheck: 'false',
                required: '',
                placeholder: String(auc.reserve_yen),
                'aria-invalid': 'false',
                'data-error': errId,
              },
            })
          );
          const errEl = make('p', { className: 'field-error', attrs: { id: errId } });
          errEl.hidden = true;
          field.appendChild(bidInput);
          field.appendChild(errEl);
          bidForm.appendChild(field);

          const bidBtn = make('button', {
            className: 'btn btn-primary',
            text: '提交密封出价',
            attrs: { type: 'submit' },
          });
          bidBtn.disabled = !writable || !canList.includes('auction_bid');
          bidForm.appendChild(bidBtn);

          bidInput.addEventListener('input', () => setFieldError(errEl, bidInput, ''));
          bidForm.addEventListener('submit', (ev) => {
            ev.preventDefault();
            const raw = bidInput.value.trim();
            if (!/^\d+$/.test(raw)) {
              setFieldError(errEl, bidInput, `请输入不少于 ${Number(auc.reserve_yen || 0).toLocaleString('en-US')} 的正整数空币。`);
              bidInput.focus();
              return;
            }
            const yen = Number.parseInt(raw, 10);
            if (!Number.isSafeInteger(yen) || yen < Number(auc.reserve_yen || 1) || yen <= 0) {
              setFieldError(errEl, bidInput, `出价不得低于起拍价 ${fmtYen(auc.reserve_yen)}。`);
              bidInput.focus();
              return;
            }
            void submitCityAction(
              { type: 'auction_bid', auction_id: auc.id, yen },
              `已提交密封出价 ${fmtYen(yen)}，资金已冻结托管至开标。`,
            );
          });
          li.appendChild(bidForm);
        }
        sceneAuctionsList.appendChild(li);
      }
      if (rolledOver && focusWasInside) {
        const nextInput = /** @type {HTMLElement | null} */ (sceneAuctionsList.querySelector('input, button'));
        if (nextInput) nextInput.focus();
      }
    }
  }

  if (Array.isArray(state.recentAuctions) && state.recentAuctions.length > 0) {
    auctionHistoryBox.hidden = false;
    auctionHistoryList.replaceChildren();
    for (const h of state.recentAuctions) {
      const li = make('li', { className: 'entity-item' });
      const statusMap = { open: '竞拍中', settled: '已成交', unsold: '流拍', cancelled: '已取消' };
      const stLabel = statusMap[/** @type {keyof typeof statusMap} */ (h.status)] || String(h.status);
      const mineTxt = h.my_bid ? ` · 我的出价 ${fmtYen(h.my_bid.yen)}（${h.my_bid.status}）` : '';
      const winTxt = h.status === 'settled' ? ` · 成交价 ${fmtYen(h.winning_price ?? 0)}` : '';
      li.appendChild(
        make('span', {
          className: 'small-note',
          text: `${h.item_name} · ${stLabel}${winTxt} · 共 ${Number(h.bid_count || 0)} 份出价${mineTxt}`,
        }),
      );
      auctionHistoryList.appendChild(li);
    }
  } else {
    auctionHistoryBox.hidden = true;
  }
}

function renderHeaderAndControl() {
  const v = state.view;
  if (typeof v?.at_ms === 'number' && Number.isFinite(v.at_ms)) {
    headerClock.textContent = fmtCityClock(v.at_ms, true);
  } else if (typeof state.publicView?.at_ms === 'number' && Number.isFinite(state.publicView.at_ms)) {
    headerClock.textContent = fmtCityClock(state.publicView.at_ms, true);
  } else if (v?.local_time) {
    headerClock.textContent = `${v.local_time} 晴空都时间（UTC+9）`;
  } else if (state.publicView?.local_time) {
    headerClock.textContent = `${state.publicView.local_time} 晴空都时间（UTC+9）`;
  } else {
    headerClock.textContent = '晴空都持续世界 · 晴空都时间（UTC+9）';
  }
  syncAuctionScheduleNote(v?.at_ms ?? state.publicView?.at_ms);

  headerUserBar.hidden = !state.loggedIn;
  if (!state.loggedIn) return;

  if (v?.me) {
    headerResidentBadge.textContent = `${v.me.name} · ${fmtYen(v.wallet?.spendable_yen ?? 0)}`;
    const mine = Boolean(v.control?.mine);
    headerControlBadge.textContent = mine ? `控制权 #${v.control?.epoch ?? 0}` : '只读旁观';
    headerControlBadge.className = `badge ${mine ? 'badge-ok' : 'badge-warn'}`;
    leaveCityBtn.hidden = !v.me.in_city;
    controlBanner.hidden = !v.me.in_city || mine;
  } else if (state.principal) {
    headerResidentBadge.textContent = state.principal.display_name;
    headerControlBadge.textContent = '待进城';
    headerControlBadge.className = 'badge';
    leaveCityBtn.hidden = true;
    controlBanner.hidden = true;
  }
}

/**
 * 绘制街区专属微缩建筑剪影（纯 SVG DOM，零外部资源与零内联 style）。
 * @param {string} areaKey
 */
function renderWindowSilhouette(areaKey) {
  if (state.renderedSilhouetteArea === areaKey) return;
  state.renderedSilhouetteArea = areaKey;
  const g = document.getElementById('window-silhouette');
  if (!g) return;
  g.replaceChildren();
  // 地面基底
  g.appendChild(makeSvg('rect', { x: 0, y: 96, width: 280, height: 32 }));

  if (areaKey === 'hiyorizaka') {
    // 日和坂：浮光川铁桥桁架与商店街屋檐
    g.appendChild(makeSvg('path', { d: 'M8 96 L36 62 L68 96 L100 62 L132 96 L164 62 L196 96 Z' }));
    g.appendChild(makeSvg('rect', { x: 204, y: 60, width: 58, height: 36 }));
    g.appendChild(makeSvg('rect', { x: 216, y: 74, width: 14, height: 12, class: 'win-lamp' }));
  } else if (areaKey === 'ryokogai') {
    // 棱光街：南棱光公园树影与中层楼宇、喫茶灯窗
    g.appendChild(makeSvg('rect', { x: 22, y: 44, width: 44, height: 52 }));
    g.appendChild(makeSvg('circle', { cx: 96, cy: 76, r: 16 }));
    g.appendChild(makeSvg('circle', { cx: 122, cy: 74, r: 18 }));
    g.appendChild(makeSvg('rect', { x: 152, y: 50, width: 50, height: 46 }));
    g.appendChild(makeSvg('rect', { x: 210, y: 60, width: 48, height: 36 }));
    g.appendChild(makeSvg('rect', { x: 166, y: 72, width: 16, height: 14, class: 'win-lamp' }));
  } else if (areaKey === 'transit') {
    // 行车途中：架线柱与远景屋脊掠影
    g.appendChild(makeSvg('rect', { x: 52, y: 34, width: 4, height: 62 }));
    g.appendChild(makeSvg('rect', { x: 46, y: 42, width: 22, height: 3 }));
    g.appendChild(makeSvg('rect', { x: 196, y: 34, width: 4, height: 62 }));
    g.appendChild(makeSvg('rect', { x: 190, y: 42, width: 22, height: 3 }));
    g.appendChild(makeSvg('rect', { x: 92, y: 68, width: 42, height: 28 }));
    g.appendChild(makeSvg('rect', { x: 140, y: 58, width: 38, height: 38 }));
    g.appendChild(makeSvg('rect', { x: 150, y: 72, width: 10, height: 10, class: 'win-lamp' }));
  } else if (areaKey === 'kumominato') {
    // 云港：西口钟塔天际线与南口跨线露台
    g.appendChild(makeSvg('rect', { x: 20, y: 36, width: 34, height: 60 }));
    g.appendChild(makeSvg('rect', { x: 60, y: 28, width: 38, height: 68 }));
    g.appendChild(makeSvg('rect', { x: 106, y: 46, width: 34, height: 50 }));
    g.appendChild(makeSvg('rect', { x: 146, y: 76, width: 118, height: 6 }));
    g.appendChild(makeSvg('rect', { x: 214, y: 44, width: 44, height: 52 }));
    g.appendChild(makeSvg('rect', { x: 70, y: 44, width: 10, height: 10, class: 'win-lamp' }));
    g.appendChild(makeSvg('rect', { x: 226, y: 60, width: 12, height: 12, class: 'win-lamp' }));
  } else {
    // 通用新片区剪影：高低错落的街区檐口与柔和窗灯
    g.appendChild(makeSvg('rect', { x: 22, y: 54, width: 42, height: 42 }));
    g.appendChild(makeSvg('rect', { x: 72, y: 40, width: 48, height: 56 }));
    g.appendChild(makeSvg('rect', { x: 128, y: 58, width: 52, height: 38 }));
    g.appendChild(makeSvg('rect', { x: 188, y: 46, width: 64, height: 50 }));
    g.appendChild(makeSvg('rect', { x: 86, y: 56, width: 12, height: 12, class: 'win-lamp' }));
    g.appendChild(makeSvg('rect', { x: 208, y: 62, width: 14, height: 12, class: 'win-lamp' }));
  }
}

/**
 * 渲染车门上方克制液晶到站牌 + 实时天气×昼夜微缩窗景。
 */
function renderCommuterDeck() {
  const v = state.view;
  if (!v) return;
  const writable = canControl();
  const canList = Array.isArray(v.can) ? v.can : [];
  const inTransit = Boolean(v.location?.in_transit && v.location?.trip);
  const { tod, label: todLabel, hhmm } = parseTimeOfDay(v.local_time);

  const codeEl = mustEl('lcd-station-code');
  const kickerEl = mustEl('lcd-state-kicker');
  const titleEl = mustEl('lcd-main-title');
  const clockEl = mustEl('lcd-clock');
  const etaEl = mustEl('lcd-eta');
  const lineLabelEl = mustEl('lcd-line-label');
  const stampPill = mustEl('lcd-stamp-pill');
  const stopsTrack = mustEl('lcd-stops-track');
  const winFrame = mustEl('window-frame');
  const winCaption = mustEl('window-cutout-caption');

  clockEl.textContent = typeof v.at_ms === 'number' && Number.isFinite(v.at_ms) ? fmtCityClock(v.at_ms) : `${hhmm} 晴空都时间`;

  if (inTransit) {
    const trip = v.location.trip;
    const legs = Array.isArray(trip.legs) ? trip.legs : [];
    const curLeg = legs.find((/** @type {any} */ l) => Number(l.n) === Number(trip.leg_index)) || legs[0] || {};
    const destMeta = stationMetaFor(curLeg.to || trip.to);
    lcdBoard.setAttribute('data-line', lineKeyOf(curLeg.line, curLeg.mode, curLeg.line_id));
    codeEl.textContent = destMeta.code;
    kickerEl.textContent = `次駅・運行中 · 第 ${Number(curLeg.n ?? 0) + 1}/${Math.max(1, legs.length)} 段`;
    titleEl.textContent = `前往 ${friendlyPlaceLabel(curLeg.to || trip.to)}`;
    etaEl.textContent = `预计 ${fmtCityClock(trip.ends_at_ms)} 到 · ${fmtYen(trip.fare_yen)}`;
    lineLabelEl.textContent = `${isTransitMode(curLeg.mode) ? transitModeLabel(curLeg.mode, curLeg.line) : '站间步行连络'} · 全程终点：${friendlyPlaceLabel(trip.to)}`;
    stampPill.hidden = true;
    lcdStampBtn.hidden = true;

    stopsTrack.replaceChildren();
    for (const leg of legs) {
      const active = Number(leg.n) === Number(trip.leg_index);
      const seg = `${friendlyPlaceLabel(leg.from)} → ${friendlyPlaceLabel(leg.to)}`;
      stopsTrack.appendChild(
        make('li', {
          className: active ? 'lcd-stop-item lcd-stop-active' : 'lcd-stop-item',
          text: active ? `▶ ${seg}（${leg.minutes}分）` : seg,
        }),
      );
    }
    stopsTrack.hidden = legs.length === 0;

    const pubArea = Array.isArray(state.publicView?.areas)
      ? state.publicView.areas.find((/** @type {any} */ a) => a.id === destMeta.area)
      : null;
    const { sky, summary } = resolveWindowSky(pubArea?.weather);
    winFrame.setAttribute('data-tod', tod);
    winFrame.setAttribute('data-sky', sky);
    winFrame.setAttribute('data-area', 'transit');
    renderWindowSilhouette('transit');
    winCaption.textContent = `车窗掠影（往 ${destMeta.name}） · ${todLabel} · ${summary}`;
    return;
  }

  stopsTrack.hidden = true;
  stopsTrack.replaceChildren();
  const p = v.here?.place || {};
  const stMeta = stationMetaFor(p.area || p.id);
  lcdBoard.setAttribute('data-line', stMeta.lineKey);
  codeEl.textContent = stMeta.code;
  kickerEl.textContent = p.type === 'station' ? `ただいま停車中 · ${stMeta.name}大厅` : `${stMeta.name}圈 · 街区漫步`;
  titleEl.textContent = String(p.name || p.id || '未知地点');
  const sb = v.stamp_book;
  etaEl.textContent = sb ? `站章 ${sb.collected}/${sb.total}` : '';
  lineLabelEl.textContent = `${stMeta.lineSummary} · ${p.open ? `开放中（${fmtCityHours(p.hours || '全天', v.at_ms)}）` : `休息中（${fmtCityHours(p.hours || '', v.at_ms)}）`}`;

  const canStamp = canList.includes('stamp_station') && !(sb?.limited_title && sb.here_stamped);
  if (canStamp) {
    const stamped = Boolean(sb?.here_stamped);
    stampPill.hidden = false;
    stampPill.textContent = stamped ? '本站已盖章 ✓' : '站章台开放';
    lcdStampBtn.hidden = false;
    lcdStampBtn.textContent = sb?.limited_title ? '盖限定站章' : stamped ? '重盖留念' : '盖本站纪念章';
    lcdStampBtn.disabled = !writable;
  } else {
    stampPill.hidden = true;
    lcdStampBtn.hidden = true;
  }

  const { sky, summary } = resolveWindowSky(v.here?.weather);
  const areaKey = String(p.area || stMeta.area);
  winFrame.setAttribute('data-tod', tod);
  winFrame.setAttribute('data-sky', sky);
  winFrame.setAttribute('data-area', areaKey);
  renderWindowSilhouette(areaKey);
  winCaption.textContent = `${stMeta.name.replace(/站$/, '')}窗景 · ${todLabel} · ${summary}`;
}

/**
 * 绘制二维城市交通拓扑 SVG（动态消费 /config 与 /public，支持 3 区与 12 区骨架灰显、平行边曲线分离与仅高亮本人所在站/区间）。
 * @param {SVGSVGElement} svgEl
 * @param {boolean} [allowRoutePreview]
 */
function renderRailTopologyInto(svgEl, allowRoutePreview = false) {
  svgEl.replaceChildren();
  const v = state.view;
  const inTransit = Boolean(v?.location?.in_transit && v?.location?.trip);
  const trip = inTransit ? v?.location?.trip : null;
  const legs = Array.isArray(trip?.legs) ? trip.legs : [];
  const curLeg = trip ? legs.find((/** @type {any} */ l) => Number(l.n) === Number(trip.leg_index)) : null;
  const currentArea = !inTransit && v?.here?.place?.area ? String(v.here.place.area) : null;
  const currentPlace = !inTransit && v?.here?.place?.id ? String(v.here.place.id) : '';
  const activeTargetPlace = curLeg ? String(curLeg.to || '') : null;

  const mainStations = getMainStations();
  const pos = computeStationLayout(mainStations, 680, 300);
  const edges = getCatalogEdges().filter((e) => !e.emergencyOnly && pos.has(e.fromStation) && pos.has(e.toStation));

  const stampedStationIds = new Set(
    (state.stampBook?.stamps || [])
      .filter((s) => Boolean(s.collected) && !s.limited)
      .map((s) => String(s.station_id)),
  );
  if (v?.stamp_book?.here_stamped && !v.stamp_book.limited_title && currentArea) {
    stampedStationIds.add(stationMetaFor(currentArea).id);
  }

  // 按无向端点对分组，给同站对的平行多式联运边分配法向偏移量以免重叠
  /** @type {Map<string, EdgeMeta[]>} */
  const pairGroups = new Map();
  for (const e of edges) {
    const key = e.fromStation < e.toStation ? `${e.fromStation}|${e.toStation}` : `${e.toStation}|${e.fromStation}`;
    const list = pairGroups.get(key) || [];
    list.push(e);
    pairGroups.set(key, list);
  }

  const showEdgeTextLabels = edges.length <= 6;
  const activeTransit = Boolean(inTransit && curLeg && isTransitMode(curLeg.mode));

  for (const [pairKey, group] of pairGroups.entries()) {
    const [ka, kb] = pairKey.split('|');
    const pa = pos.get(ka || '');
    const pb = pos.get(kb || '');
    if (!pa || !pb) continue;
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / dist;
    const ny = dx / dist;

    for (let idx = 0; idx < group.length; idx += 1) {
      const edge = group[idx];
      if (!edge) continue;
      const isCataloged = edge.openness === 'cataloged';
      const isActiveEdge =
        activeTransit &&
        ((curLeg.edge_id && String(curLeg.edge_id) === edge.id) ||
          (!curLeg.edge_id &&
            ((edge.fromPlace === curLeg.from && edge.toPlace === curLeg.to) ||
              (edge.fromPlace === curLeg.to && edge.toPlace === curLeg.from))));

      let offset = (idx - (group.length - 1) / 2) * 18;
      // 3 区视图里将长距直达线微微向上拱起，避免压在中间站上
      if (group.length === 1 && mainStations.length <= 3 && dist > 320) {
        offset = -46;
      }
      const mx = Math.round((pa.x + pb.x) / 2 + nx * offset);
      const my = Math.round((pa.y + pb.y) / 2 + ny * offset);
      const d =
        offset === 0
          ? `M ${pa.x} ${pa.y} L ${pb.x} ${pb.y}`
          : `M ${pa.x} ${pa.y} Q ${mx} ${my} ${pb.x} ${pb.y}`;

      const lineCls = `rail-${lineKeyOf(edge.line, edge.mode, edge.lineId)}`;
      let edgeClass = isCataloged ? `${lineCls} rail-edge-cataloged` : lineCls;
      if (activeTransit && !isCataloged) {
        edgeClass = isActiveEdge ? `${edgeClass} rail-edge-active` : `${edgeClass} rail-edge-dim`;
      }

      const pathEl = makeSvg('path', { d, class: edgeClass, 'data-edge-id': edge.id });
      const titleText = `${edge.line} · ${edge.minutes}分 · ${fmtYen(edge.fareYen)}${isCataloged ? '（规划在建 · 暂未开放）' : ''}`;
      pathEl.appendChild(makeSvg('title', {}, titleText));
      svgEl.appendChild(pathEl);

      if (showEdgeTextLabels) {
        const lx = Math.round(0.25 * pa.x + 0.5 * mx + 0.25 * pb.x);
        const ly = Math.round(0.25 * pa.y + 0.5 * my + 0.25 * pb.y - 6);
        svgEl.appendChild(
          makeSvg(
            'text',
            { x: lx, y: ly, 'text-anchor': 'middle', class: 'rail-label' },
            `${edge.line} · ${edge.minutes}分 · ${fmtYen(edge.fareYen)}`,
          ),
        );
      }
    }
  }

  const nodeRadius = mainStations.length > 6 ? 11.5 : 14;
  for (const st of mainStations) {
    const p = pos.get(st.id);
    if (!p) continue;
    const isCataloged = st.openness === 'cataloged';
    const isHere = !isCataloged && (st.area === currentArea || st.placeId === activeTargetPlace);
    const gAttrs = /** @type {Record<string, string | number>} */ ({
      transform: `translate(${p.x},${p.y})`,
      class: 'station-group-interactive',
      'data-area': st.area,
      'data-openness': st.openness,
      role: 'button',
      tabindex: '0',
      'aria-label': isCataloged ? `${st.name}（规划在建 · 暂未开放）` : st.name,
    });
    const g = makeSvg('g', gAttrs);
    if (isHere) {
      g.appendChild(makeSvg('circle', { r: nodeRadius + 6, class: 'rail-breathe-ring' }));
    }
    const circleClass = isCataloged
      ? 'station-node station-node-cataloged'
      : isHere
        ? 'station-node station-node-active'
        : 'station-node';
    g.appendChild(makeSvg('circle', { r: nodeRadius, class: circleClass }));
    g.appendChild(makeSvg('text', { y: 4, 'text-anchor': 'middle', class: 'rail-label' }, st.code));
    if (!isCataloged && stampedStationIds.has(st.id)) {
      g.appendChild(makeSvg('circle', { cx: nodeRadius - 2, cy: -(nodeRadius - 3), r: 4.5, class: 'station-stamp-dot' }));
    }
    g.appendChild(
      makeSvg(
        'text',
        { y: p.labelDy, 'text-anchor': 'middle', class: isCataloged ? 'station-title-cataloged' : 'station-title' },
        isCataloged ? `${st.name}（在建）` : st.name,
      ),
    );
    const handleActivate = () => {
      if (isCataloged) {
        renderCatalogedWardDetail(st.area);
        return;
      }
      renderCatalogedWardDetail(null);
      if (allowRoutePreview && currentPlace && st.placeId && st.placeId !== currentPlace) {
        void showRoutePreview(currentPlace, st.placeId);
      }
    };
    g.addEventListener('click', handleActivate);
    g.addEventListener('keydown', (/** @type {any} */ ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        handleActivate();
      }
    });
    svgEl.appendChild(g);
  }
}

function renderTravelTopology() {
  renderRailTopologyInto(mustSvg('rail-topology-svg'), true);
  renderMapLegend(travelMapLegend);
  const overviewSvg = document.getElementById('overview-rail-svg');
  if (overviewSvg && String(overviewSvg.tagName || '').toLowerCase() === 'svg') {
    renderRailTopologyInto(/** @type {SVGSVGElement} */ (/** @type {unknown} */ (overviewSvg)), false);
  }
  renderMapLegend(overviewMapLegend);
  const openStations = getOpenMainStations();
  const statusEl = mustEl('travel-topology-status');
  const v = state.view;
  if (v?.location?.in_transit && v?.location?.trip) {
    statusEl.textContent = `运行区间高亮：前往 ${friendlyPlaceLabel(v.location.trip.to)}（仅显示本人状态）`;
  } else if (v?.here?.place) {
    const st = stationMetaFor(v.here.place.area);
    statusEl.textContent = `当前呼吸高亮：${st.name} · 已集站章 ${v.stamp_book?.collected ?? 0}/${v.stamp_book?.total ?? openStations.length}`;
  }

  const quickBar = mustEl('station-quick-bar');
  quickBar.replaceChildren();
  const currentPlace = v?.here?.place?.id ? String(v.here.place.id) : '';
  if (!currentPlace) return;
  for (const st of openStations) {
    if (st.placeId === currentPlace) continue;
    const btn = make('button', {
      className: 'btn btn-ghost btn-compact',
      text: `试算 → ${st.name}`,
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => void showRoutePreview(currentPlace, st.placeId));
    quickBar.appendChild(btn);
  }
}

/**
 * 绘制站章几何纹章 SVG（纯确定性矢量，色彩走 CSS class，严格兼容 CSP style-src 'self'）。
 * @param {string} emblem
 * @param {string} areaId
 * @param {boolean} collected
 * @returns {SVGSVGElement}
 */
function buildStampEmblemSvg(emblem, areaId, collected) {
  if (emblem === 'star-tree') areaId = 'christmas';
  const inkClass = collected ? `stamp-seal-svg stamp-ink-${areaId}` : 'stamp-seal-svg stamp-ink-empty';
  const svg = /** @type {SVGSVGElement} */ (
    makeSvg('svg', { viewBox: '0 0 48 48', class: inkClass, 'aria-hidden': 'true' })
  );
  svg.appendChild(
    makeSvg('circle', {
      cx: 24,
      cy: 24,
      r: 21,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': collected ? 2.5 : 1.5,
      ...(collected ? {} : { 'stroke-dasharray': '3 3' }),
    }),
  );
  if (!collected) {
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 24, r: 4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }));
    return svg;
  }
  svg.appendChild(makeSvg('circle', { cx: 24, cy: 24, r: 17.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1 }));
  if (emblem === 'star-tree') {
    svg.appendChild(makeSvg('path', {
      d: 'M24 9l1.4 3 3.3.4-2.4 2.3.6 3.3-2.9-1.6-2.9 1.6.6-3.3-2.4-2.3 3.3-.4Z',
      fill: 'currentColor',
    }));
    svg.appendChild(makeSvg('path', {
      d: 'M24 18l-5 6h3l-6 7h16l-6-7h3Z M24 31v5 M12 26l4-5 3 4 M13 26v5h3 M30 35h-12',
      fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linejoin': 'round',
    }));
    for (const [cx, cy] of [[16, 17], [32, 17], [34, 23], [36, 28]]) {
      svg.appendChild(makeSvg('circle', { cx, cy, r: 1.2, fill: 'currentColor' }));
    }
  } else if (emblem === 'books' || emblem === 'book-nib') {
    // 墨染町：摊开的书页与钢笔尖
    svg.appendChild(makeSvg('path', { d: 'M13 30 L24 27 L35 30 L35 18 L24 15 L13 18 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('line', { x1: 24, y1: 15, x2: 24, y2: 33, stroke: 'currentColor', 'stroke-width': 2 }));
  } else if (emblem === 'stage' || emblem === 'theatre-mask') {
    // 神乐坂：小剧场拱门与星芒
    svg.appendChild(makeSvg('path', { d: 'M15 32 L15 20 A9 9 0 0 1 33 20 L33 32 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 23, r: 3, fill: 'currentColor' }));
  } else if (emblem === 'bridge' || emblem === 'torii-gate') {
    // 日和坂：浮光川铁桥桁架
    svg.appendChild(makeSvg('path', { d: 'M12 30 L18 18 L24 30 L30 18 L36 30', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('line', { x1: 11, y1: 31, x2: 37, y2: 31, stroke: 'currentColor', 'stroke-width': 2 }));
  } else if (emblem === 'owl' || emblem === 'owl-lamp') {
    // 棱光街：猫头鹰双眸
    svg.appendChild(makeSvg('circle', { cx: 19, cy: 23, r: 4, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('circle', { cx: 29, cy: 23, r: 4, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('polygon', { points: '24,26 21,31 27,31', fill: 'currentColor' }));
  } else if (emblem === 'wings') {
    // 东云新都心：光翼双塔与连桥折翼
    svg.appendChild(makeSvg('path', { d: 'M12 29 L24 14 L36 29', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('path', { d: 'M16 32 L24 22 L32 32', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }));
    svg.appendChild(makeSvg('line', { x1: 24, y1: 14, x2: 24, y2: 34, stroke: 'currentColor', 'stroke-width': 1.8 }));
  } else if (emblem === 'firefly') {
    // 萤泽：溪涧微光萤火
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 26, r: 4.5, fill: 'currentColor' }));
    svg.appendChild(makeSvg('path', { d: 'M24 22 C18 14 13 18 17 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }));
    svg.appendChild(makeSvg('path', { d: 'M24 22 C30 14 35 18 31 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }));
    svg.appendChild(makeSvg('circle', { cx: 16, cy: 32, r: 1.5, fill: 'currentColor' }));
    svg.appendChild(makeSvg('circle', { cx: 32, cy: 31, r: 1.5, fill: 'currentColor' }));
  } else if (emblem === 'ferris') {
    // 碧海：港湾摩天轮
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 22, r: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 22, r: 2, fill: 'currentColor' }));
    svg.appendChild(makeSvg('line', { x1: 24, y1: 13, x2: 24, y2: 31, stroke: 'currentColor', 'stroke-width': 1.4 }));
    svg.appendChild(makeSvg('line', { x1: 15, y1: 22, x2: 33, y2: 22, stroke: 'currentColor', 'stroke-width': 1.4 }));
    svg.appendChild(makeSvg('path', { d: 'M17 35 L24 23 L31 35', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
  } else if (emblem === 'lighthouse') {
    // 月见岬：岬角灯塔与海平线
    svg.appendChild(makeSvg('path', { d: 'M20 33 L22 17 L26 17 L28 33 Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('circle', { cx: 24, cy: 14, r: 2.2, fill: 'currentColor' }));
    svg.appendChild(makeSvg('line', { x1: 13, y1: 14, x2: 19, y2: 14, stroke: 'currentColor', 'stroke-width': 1.6 }));
    svg.appendChild(makeSvg('line', { x1: 29, y1: 14, x2: 35, y2: 14, stroke: 'currentColor', 'stroke-width': 1.6 }));
    svg.appendChild(makeSvg('line', { x1: 12, y1: 34, x2: 36, y2: 34, stroke: 'currentColor', 'stroke-width': 1.8 }));
  } else {
    // 云港：双塔与跨线桥
    svg.appendChild(makeSvg('rect', { x: 15, y: 15, width: 7, height: 17, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
    svg.appendChild(makeSvg('rect', { x: 26, y: 13, width: 7, height: 19, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
  }
  return svg;
}

function renderStampBook() {
  const badge = mustEl('stamp-book-badge');
  const list = mustEl('stamp-book-list');
  const openStations = getOpenMainStations();
  const summary = state.stampBook || state.view?.stamp_book;
  const totalCount = summary?.total ?? openStations.filter((st) => st.hasStamp).length;
  badge.textContent = `${summary?.collected ?? 0} / ${totalCount || '—'} 枚`;
  badge.className = summary && summary.collected > 0 ? 'badge badge-ok' : 'badge';

  list.replaceChildren();
  const entries = Array.isArray(state.stampBook?.stamps)
    ? state.stampBook.stamps
    : openStations
        .filter((st) => st.hasStamp)
        .map((st) => ({
          station_id: st.id,
          station_name: st.name,
          area: st.area,
          title: st.stampTitle,
          motif: `${st.name}纪念站章`,
          limited: false,
          limited_note: '',
          emblem: st.stampEmblem,
          collected: false,
          stamped_at_ms: null,
        }));

  for (const s of entries) {
    const collected = Boolean(s.collected);
    const li = make('li', { className: collected ? 'stamp-slot stamp-slot-collected' : 'stamp-slot' });
    li.appendChild(buildStampEmblemSvg(String(s.emblem || ''), String(s.area || ''), collected));
    const meta = make('div', { className: 'entity-meta' });
    meta.appendChild(make('strong', { text: String(s.title || s.station_name) }));
    meta.appendChild(
      make('span', {
        className: 'muted small-note',
        text: collected
          ? `已盖章 · ${fmtCityClock(s.stamped_at_ms)} · ${s.limited_note || s.motif || ''}`
          : s.limited ? s.limited_note || '活动期间在站前广场盖章' : `${s.station_name}大厅可盖章`,
      }),
    );
    li.appendChild(meta);
    list.appendChild(li);
  }
}

function renderGate() {
  loginCard.hidden = state.loggedIn;
  enterCard.hidden = !state.loggedIn;
  if (!state.loggedIn) return;

  if (state.sessionResident) {
    enterWelcomeText.textContent = `欢迎回来，${state.sessionResident.name}。你的随身钱包、背包与车站储物柜都保持上次离开时的状态。`;
    enterNameField.hidden = true;
    enterNameInput.required = false;
    enterStationFieldset.hidden = true;
    enterSubmitBtn.textContent = '回到晴空都';
  } else {
    enterWelcomeText.textContent = `你好，${state.principal?.display_name ?? '旅人'}。请起一个城内显示名并选择首次进城车站。`;
    enterNameField.hidden = false;
    enterNameInput.required = true;
    if (!enterNameInput.value && state.principal?.display_name) {
      enterNameInput.value = state.principal.display_name.slice(0, 16);
    }
    enterStationFieldset.hidden = false;
    enterSubmitBtn.textContent = '领取启动空币并进入晴空都';
  }
}

function renderScenePanel() {
  const v = state.view;
  if (!v) return;
  const writable = canControl();
  const inTransit = Boolean(v.location?.in_transit && v.location?.trip);
  const here = v.here;

  const titleEl = mustEl('scene-place-title');
  const openBadge = mustEl('scene-open-badge');
  const blurbEl = mustEl('scene-blurb');
  const weatherEl = mustEl('scene-weather');
  const stampBar = mustEl('scene-stamp-bar');
  const stampTitle = mustEl('scene-stamp-title');
  const stampDesc = mustEl('scene-stamp-desc');
  const eventsBox = mustEl('scene-events');
  const peopleList = mustEl('scene-people-list');
  const shopCard = mustEl('scene-shop-card');
  const goodsList = mustEl('scene-goods-list');
  const chatList = mustEl('chat-list');

  if (inTransit) {
    const trip = v.location.trip;
    transitBanner.hidden = false;
    transitBanner.textContent = `正在前往 ${friendlyPlaceLabel(trip.to)}（预计 ${fmtCityClock(trip.ends_at_ms)} 到达，共 ${trip.minutes} 分钟，车费 ${fmtYen(trip.fare_yen)}）`;
    titleEl.textContent = '在途中';
    openBadge.textContent = '移动中';
    openBadge.className = 'badge badge-warn';
    blurbEl.textContent = '你正在步行或乘坐城市交通工具途中。到站后将自动刷新现场视图。';
    weatherEl.textContent = '移动期间暂不能与地点商品或储物柜交互。';
    stampBar.hidden = true;
    eventsBox.hidden = true;
    peopleList.replaceChildren(make('li', { className: 'muted small-note', text: '到站后可见身边同行者。' }));
    shopCard.hidden = true;
    sceneVenueCard.hidden = true;
    sceneAuctionCard.hidden = true;
    state.venueTodoSignature = '';
    state.auctionSignature = '';
    state.knownAuctionIds = '';
    state.recentAuctions = null;
    chatList.replaceChildren(make('li', { className: 'muted small-note', text: '移动途中无法现场交谈。' }));
    chatInput.disabled = true;
    chatSubmitBtn.disabled = true;
    return;
  }

  transitBanner.hidden = true;
  if (!here) return;

  const p = here.place || {};
  titleEl.textContent = String(p.name || p.id || '未知地点');
  openBadge.textContent = p.open ? `开放中 · ${fmtCityHours(p.hours || '全天', v.at_ms)}` : `暂停开放（${fmtCityHours(p.hours || '', v.at_ms)}）`;
  openBadge.className = `badge ${p.open ? 'badge-ok' : 'badge-warn'}`;
  blurbEl.textContent = `${p.blurb || ''}${p.rain_notice ? `（${p.rain_notice}）` : ''}`;

  const w = here.weather;
  if (w) {
    const srcLabel = w.source === 'open-meteo' ? 'Open-Meteo' : w.source === 'qingkong' ? '晴空都气象台' : '合成天气';
    weatherEl.textContent = `天气：${w.text} · ${w.temp_c}°C${w.rain ? '（正在下雨）' : ''} · 来源：${srcLabel}`;
  } else {
    weatherEl.textContent = '天气快照加载中…';
  }

  const canList = Array.isArray(v.can) ? v.can : [];
  if (canList.includes('stamp_station') || v.stamp_book?.limited_title) {
    const stMeta = stationMetaFor(p.area || p.id);
    const hereStamped = Boolean(v.stamp_book?.here_stamped);
    const totalStamps = v.stamp_book?.total ?? getOpenMainStations().length;
    stampBar.hidden = false;
    const limited = v.stamp_book?.limited_title;
    stampTitle.textContent = limited || stMeta.stampTitle;
    stampDesc.textContent = limited ? (hereStamped ? '已收录进个人印章帐。' : '市集开放期间可免费加盖一次。') : hereStamped
      ? `已收录进个人车站印章帐（进度 ${v.stamp_book?.collected ?? 1}/${totalStamps}，重复加盖幂等且不占背包）`
      : `站在${stMeta.name}大厅可免费加盖本站纪念章（进度 ${v.stamp_book?.collected ?? 0}/${totalStamps}）`;
    sceneStampBtn.textContent = limited ? (hereStamped ? '已盖章' : '盖限定站章') : hereStamped ? '再次加盖留念' : '盖下本站纪念章';
    sceneStampBtn.disabled = !writable || !canList.includes('stamp_station') || Boolean(limited && hereStamped);
  } else {
    stampBar.hidden = true;
  }

  const evs = Array.isArray(here.events) ? here.events : [];
  eventsBox.replaceChildren();
  if (evs.length > 0) {
    eventsBox.hidden = false;
    for (const ev of evs) {
      eventsBox.appendChild(make('p', { className: 'small-note', text: `今日街区动态：${ev.title} — ${ev.body}` }));
    }
  } else {
    eventsBox.hidden = true;
  }

  // 同行者列表与赠送操作
  peopleList.replaceChildren();
  const people = Array.isArray(here.people) ? here.people : [];
  const bagItems = Array.isArray(v.items) ? v.items : [];
  if (people.length === 0) {
    peopleList.appendChild(make('li', { className: 'muted small-note', text: '此刻这里只有你一个人。' }));
  } else {
    for (const person of people) {
      const li = make('li', { className: 'entity-item' });
      const meta = make('div', { className: 'entity-meta' });
      meta.appendChild(make('strong', { text: String(person.name || person.id) }));
      if (person.bio) meta.appendChild(make('span', { className: 'muted small-note', text: String(person.bio) }));
      li.appendChild(meta);

      if (writable && bagItems.length > 0) {
        const actRow = make('div', { className: 'entity-actions' });
        const sel = make('select', { attrs: { 'aria-label': `选择送给 ${person.name} 的物品` } });
        for (const it of bagItems) {
          const titleTag = it.meta?.title ? `《${it.meta.title}》` : '';
          const opt = make('option', {
            text: `${it.name}${titleTag}（×${it.qty}${it.instance ? '·具名' : ''}）`,
            attrs: { value: String(it.item_id) },
          });
          sel.appendChild(opt);
        }
        const giveBtn = make('button', { className: 'btn btn-secondary', text: '赠送 1 件', attrs: { type: 'button' } });
        giveBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'give', to: person.id, item_id: sel.value, qty: 1 }, `已将物品送给 ${person.name}。`);
        });
        actRow.appendChild(sel);
        actRow.appendChild(giveBtn);
        if (v.items_page && (v.items_page.offset > 0 || v.items_page.has_more)) {
          if (v.items_page.offset > 0) {
            const prevBag = make('button', {
              className: 'btn btn-ghost btn-compact',
              text: '上一页',
              attrs: { type: 'button', 'aria-label': `赠送物品列表上一页（给 ${person.name}）` },
            });
            prevBag.addEventListener('click', () => stepBagPage(-1));
            actRow.appendChild(prevBag);
          }
          if (v.items_page.has_more) {
            const nextBag = make('button', {
              className: 'btn btn-ghost btn-compact',
              text: '下一页',
              attrs: { type: 'button', 'aria-label': `赠送物品列表下一页（给 ${person.name}）` },
            });
            nextBag.addEventListener('click', () => stepBagPage(1));
            actRow.appendChild(nextBag);
          }
        }
        li.appendChild(actRow);
      }
      peopleList.appendChild(li);
    }
  }

  // 店铺商品
  const goods = Array.isArray(here.goods) ? here.goods : [];
  goodsList.replaceChildren();
  if (goods.length === 0) {
    shopCard.hidden = true;
  } else {
    shopCard.hidden = false;
    for (const g of goods) {
      const li = make('li', { className: 'entity-item' });
      const meta = make('div', { className: 'entity-meta' });
      meta.appendChild(make('strong', { text: `${g.name} · ${fmtYen(g.price_yen)}` }));
      meta.appendChild(make('span', { className: 'muted small-note', text: `编号 ${g.sku}` }));
      li.appendChild(meta);
      const buyBtn = make('button', { className: 'btn btn-primary', text: '购买 1 份', attrs: { type: 'button' } });
      buyBtn.disabled = !writable || !p.open || (v.wallet?.spendable_yen ?? 0) < Number(g.price_yen || 0);
      buyBtn.addEventListener('click', () => {
        void submitCityAction({ type: 'buy', sku: g.sku, qty: 1 }, `已购买 ${g.name}。`);
      });
      li.appendChild(buyBtn);
      goodsList.appendChild(li);
    }
  }

  renderVenueCard(v, writable);
  renderAuctionCard(v, writable);

  // 现场对话
  chatList.replaceChildren();
  const chats = Array.isArray(here.recent_chat) ? here.recent_chat : [];
  if (chats.length === 0) {
    chatList.appendChild(make('li', { className: 'muted small-note', text: '附近暂时安静，还没有人说话。' }));
  } else {
    for (const m of chats) {
      const li = make('li', { className: 'chat-msg' });
      const head = make('div', { className: 'chat-msg-head' });
      head.appendChild(make('strong', { text: `${m.from?.name || '旅人'}${m.mine ? '（我）' : ''}` }));
      head.appendChild(make('span', { text: fmtCityClock(m.at_ms) }));
      li.appendChild(head);
      li.appendChild(make('div', { text: String(m.text || '') }));
      chatList.appendChild(li);
    }
    chatList.scrollTop = chatList.scrollHeight;
  }
  chatInput.disabled = !writable;
  chatSubmitBtn.disabled = !writable;
}

function renderTravelPanel() {
  const v = state.view;
  if (!v) return;
  const writable = canControl();
  renderTravelTopology();
  const activeTripCard = mustEl('active-trip-card');
  const activeTripDetail = mustEl('active-trip-detail');
  const exitsList = mustEl('exits-list');

  activeTripDetail.replaceChildren();
  if (v.location?.in_transit && v.location?.trip) {
    const trip = v.location.trip;
    activeTripCard.hidden = false;
    activeTripDetail.appendChild(
      make('p', {
        text: `从 ${trip.from} 前往 ${trip.to} · 总计 ${trip.minutes} 分钟 · 模拟车费 ${fmtYen(trip.fare_yen)} · 预计 ${fmtCityClock(trip.ends_at_ms)} 到达`,
      }),
    );
    const legUl = make('ul', { className: 'entity-list' });
    for (const leg of Array.isArray(trip.legs) ? trip.legs : []) {
      const current = Number(leg.n) === Number(trip.leg_index);
      const modeLabel = isTransitMode(leg.mode) ? transitModeLabel(leg.mode, leg.line) : '步行';
      legUl.appendChild(
        make('li', {
          className: 'entity-item',
          text: `${current ? '▶ 当前段：' : ''}第 ${Number(leg.n) + 1} 段 · ${modeLabel}：${leg.from} → ${leg.to}（${leg.minutes} 分钟，${fmtYen(leg.fare_yen)}）`,
        }),
      );
    }
    activeTripDetail.appendChild(legUl);
  } else {
    activeTripCard.hidden = true;
  }

  exitsList.replaceChildren();
  const exits = Array.isArray(v.here?.exits) ? v.here.exits : [];
  const currentPlace = v.here?.place?.id;
  if (exits.length === 0) {
    exitsList.appendChild(make('li', { className: 'muted small-note', text: '在途期间请等待到达当前目的地后再选择下一站。' }));
    return;
  }

  for (const ex of exits) {
    const li = make('li', { className: 'entity-item' });
    const meta = make('div', { className: 'entity-meta' });
    const statusTxt = ex.open ? '营业/开放' : ex.closed_reason === 'rain' ? '雨天暂闭' : '休息中';
    meta.appendChild(make('strong', { text: `${ex.name}（${ex.area}）` }));
    meta.appendChild(make('span', { className: 'muted small-note', text: `约 ${ex.minutes} 分钟 · 车费 ${fmtYen(ex.fare_yen)} · ${statusTxt}` }));
    li.appendChild(meta);

    const actions = make('div', { className: 'entity-actions' });
    if (currentPlace) {
      const previewBtn = make('button', { className: 'btn btn-ghost', text: '路线分段', attrs: { type: 'button' } });
      previewBtn.addEventListener('click', () => void showRoutePreview(String(currentPlace), String(ex.id)));
      actions.appendChild(previewBtn);
    }
    const goBtn = make('button', { className: 'btn btn-primary', text: '出发前往', attrs: { type: 'button' } });
    goBtn.disabled = !writable || !ex.open || (v.wallet?.spendable_yen ?? 0) < Number(ex.fare_yen || 0);
    goBtn.addEventListener('click', async () => {
      const ok = await submitCityAction({ type: 'travel', to: ex.id }, `已动身前往 ${ex.name}。`);
      if (ok) activateTab('tab-scene', false);
    });
    actions.appendChild(goBtn);
    li.appendChild(actions);
    exitsList.appendChild(li);
  }
}

/**
 * @param {string} fromId
 * @param {string} toId
 */
async function showRoutePreview(fromId, toId) {
  const card = mustEl('route-preview-card');
  const body = mustEl('route-preview-body');
  try {
    const r = await apiCall('GET', `/route?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`);
    body.replaceChildren();
    body.appendChild(
      make('p', {
        text: `总耗时约 ${r.minutes} 分钟 · 模拟票价 ${fmtYen(r.fare_yen)} · 到达时目的地${r.dest_open ? '正常开放' : '暂不开放'}`,
      }),
    );
    const ul = make('ul', { className: 'entity-list' });
    for (const l of Array.isArray(r.legs) ? r.legs : []) {
      const mode = isTransitMode(l.mode) ? `乘坐 ${transitModeLabel(l.mode, l.line)}` : '步行';
      ul.appendChild(
        make('li', {
          className: 'entity-item',
          text: `${mode}：${l.from_name || l.from} → ${l.to_name || l.to}（${l.minutes} 分钟，${fmtYen(l.fare_yen)}）`,
        }),
      );
    }
    body.appendChild(ul);
    card.hidden = false;
  } catch (e) {
    if (e instanceof ApiError) showError(e.message);
  }
}

/**
 * @param {Record<string, any> | undefined | null} meta
 * @returns {string}
 */
function formatItemSubtitle(meta) {
  if (!meta || typeof meta !== 'object') return '';
  /** @type {string[]} */
  const parts = [];
  if (typeof meta.title === 'string' && meta.title) parts.push(`《${meta.title}》`);
  if (typeof meta.summary === 'string' && meta.summary) parts.push(meta.summary);
  if (typeof meta.flyleaf_count === 'number' && meta.flyleaf_count > 0) {
    parts.push(`扉页批注 ${meta.flyleaf_count} 条`);
  }
  return parts.join(' · ');
}

/**
 * @param {HTMLElement} pagerEl
 * @param {HTMLElement} statusEl
 * @param {HTMLButtonElement} prevBtn
 * @param {HTMLButtonElement} nextBtn
 * @param {Record<string, any> | undefined} pageMeta
 * @param {number} shownLen
 */
function renderPager(pagerEl, statusEl, prevBtn, nextBtn, pageMeta, shownLen) {
  const total = typeof pageMeta?.total === 'number' ? pageMeta.total : shownLen;
  const offset = typeof pageMeta?.offset === 'number' ? pageMeta.offset : 0;
  const hasMore = Boolean(pageMeta?.has_more && typeof pageMeta?.next_offset === 'number');
  if (!pageMeta || (offset === 0 && !hasMore)) {
    pagerEl.hidden = true;
    statusEl.textContent = '';
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    return;
  }
  const start = shownLen > 0 ? offset + 1 : offset;
  const end = offset + shownLen;
  statusEl.textContent = shownLen > 0 ? `第 ${start}–${end} 件 / 共 ${total} 件` : `共 ${total} 件`;
  const prevWasFocused = document.activeElement === prevBtn;
  const nextWasFocused = document.activeElement === nextBtn;
  prevBtn.disabled = offset <= 0;
  nextBtn.disabled = !hasMore;
  pagerEl.hidden = false;
  if (prevWasFocused && prevBtn.disabled && !nextBtn.disabled) nextBtn.focus();
  else if (nextWasFocused && nextBtn.disabled && !prevBtn.disabled) prevBtn.focus();
}

/**
 * @param {-1 | 1} dir
 */
function stepBagPage(dir) {
  if (dir < 0) {
    if (state.itemOffset <= 0) return;
    state.itemOffset = state.itemPageStack.length > 0 ? (state.itemPageStack.pop() ?? 0) : 0;
    void refreshMe();
    return;
  }
  const next = state.view?.items_page?.next_offset;
  if (typeof next !== 'number') return;
  state.itemPageStack.push(state.itemOffset);
  state.itemOffset = next;
  void refreshMe();
}

/**
 * @param {-1 | 1} dir
 */
function stepLockerPage(dir) {
  if (dir < 0) {
    if (state.lockerOffset <= 0) return;
    state.lockerOffset = state.lockerPageStack.length > 0 ? (state.lockerPageStack.pop() ?? 0) : 0;
    void refreshMe();
    return;
  }
  const next = state.view?.locker_page?.next_offset;
  if (typeof next !== 'number') return;
  state.lockerPageStack.push(state.lockerOffset);
  state.lockerOffset = next;
  void refreshMe();
}

/**
 * @param {string} itemId
 */
async function toggleInspectItem(itemId) {
  if (state.inspectedItems.has(itemId)) {
    state.inspectedItems.delete(itemId);
    renderLifePanel();
    return;
  }
  try {
    const out = await apiCall('GET', `/items/${encodeURIComponent(itemId)}`);
    if (out.item && typeof out.item === 'object') {
      state.inspectedItems.set(itemId, out.item);
      renderLifePanel();
    }
  } catch (e) {
    if (e instanceof ApiError) showError(e.message);
  }
}

/**
 * @param {HTMLElement} li
 * @param {HTMLElement} actionsEl
 * @param {Record<string, any>} entry
 */
function mountInstanceDetailControls(li, actionsEl, entry) {
  if (!entry.instance) return;
  const itemId = String(entry.item_id || '');
  if (!itemId) return;
  const expanded = state.inspectedItems.has(itemId);
  const labelTarget = entry.meta?.title ? `${entry.name}《${entry.meta.title}》` : String(entry.name || itemId);
  const btnText = expanded ? '收起详情' : '查看详情';
  const btn = make('button', {
    className: 'btn btn-ghost btn-compact',
    text: btnText,
    attrs: {
      type: 'button',
      'aria-expanded': expanded ? 'true' : 'false',
      'aria-label': `${btnText}：${labelTarget}`,
    },
  });
  btn.addEventListener('click', () => {
    void toggleInspectItem(itemId);
  });
  actionsEl.appendChild(btn);

  const detail = state.inspectedItems.get(itemId);
  if (!detail) return;
  const box = make('div', { className: 'item-detail-box' });
  const dMeta = detail.meta && typeof detail.meta === 'object' ? detail.meta : null;
  if (dMeta?.title) {
    box.appendChild(make('strong', { text: `书名/铭牌：${String(dMeta.title)}` }));
  }
  const flyleaf = Array.isArray(dMeta?.flyleaf) ? dMeta.flyleaf : [];
  if (flyleaf.length > 0) {
    const ul = make('ul', { className: 'item-detail-list' });
    for (const noteEntry of flyleaf) {
      const who = String(noteEntry.by_name || '旅人');
      const note = String(noteEntry.note || '');
      ul.appendChild(make('li', { text: `${who}：${note}` }));
    }
    box.appendChild(ul);
  } else if (!dMeta?.title) {
    box.appendChild(make('span', { className: 'muted small-note', text: `物品编号 ${itemId}` }));
  }
  li.appendChild(box);
}

function renderLifePanel() {
  const v = state.view;
  if (!v) return;
  const writable = canControl();
  const canList = Array.isArray(v.can) ? v.can : [];
  const atLocker = canList.includes('store_locker');

  // 钱包
  const walletStats = mustEl('wallet-stats');
  walletStats.replaceChildren();
  const addStat = (/** @type {string} */ label, /** @type {string} */ val) => {
    const box = make('div', { className: 'stat-box' });
    box.appendChild(make('dt', { text: label }));
    box.appendChild(make('dd', { text: val }));
    walletStats.appendChild(box);
  };
  addStat('可支配空币', fmtYen(v.wallet?.spendable_yen ?? 0));
  addStat('账面总余额', fmtYen(v.wallet?.yen ?? 0));
  addStat('冻结总额', fmtYen(v.wallet?.held_yen ?? 0));
  if (v.wallet?.auction_held_yen) addStat('其中竞拍冻结', fmtYen(v.wallet.auction_held_yen));

  const pendingBox = mustEl('pending-orders-box');
  pendingBox.replaceChildren();
  const pendings = Array.isArray(v.pending_orders) ? v.pending_orders : [];
  if (pendings.length > 0) {
    pendingBox.hidden = false;
    pendingBox.appendChild(make('p', { className: 'muted small-note', text: `有 ${pendings.length} 笔结果待确认的订单正在等待对账处理。` }));
  } else {
    pendingBox.hidden = true;
  }

  // 随身背包
  mustEl('bag-station-hint').textContent = atLocker ? '当前位于车站大厅，可将可存物品放入储物柜' : '前往任意车站大厅可存入储物柜';
  const bagList = mustEl('bag-list');
  bagList.replaceChildren();
  const items = Array.isArray(v.items) ? v.items : [];
  if (items.length === 0) {
    bagList.appendChild(make('li', { className: 'muted small-note', text: '随身背包空空如也。去街区店铺逛逛吧。' }));
  } else {
    for (const it of items) {
      const li = make('li', { className: 'entity-item' });
      const meta = make('div', { className: 'entity-meta' });
      const tags = [];
      if (it.instance) tags.push('具名实例');
      if (it.carry_home === false) tags.push('现点饮品·不可寄存');
      meta.appendChild(make('strong', { text: `${it.name} × ${it.qty}${tags.length ? `（${tags.join('，')}）` : ''}` }));
      const subtitle = formatItemSubtitle(it.meta);
      if (subtitle) {
        meta.appendChild(make('span', { className: 'muted small-note', text: subtitle }));
      }
      li.appendChild(meta);

      const actions = make('div', { className: 'entity-actions' });
      if (it.edible) {
        const eatBtn = make('button', { className: 'btn btn-secondary', text: '享用 1 份', attrs: { type: 'button' } });
        eatBtn.disabled = !writable || !canList.includes('consume');
        eatBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'consume', item_id: it.item_id, qty: 1 }, `已享用 ${it.name}。`);
        });
        actions.appendChild(eatBtn);
      }
      if (it.storable) {
        const storeBtn = make('button', { className: 'btn btn-ghost', text: '存入储物柜', attrs: { type: 'button' } });
        storeBtn.disabled = !writable || !atLocker;
        storeBtn.addEventListener('click', () => {
          void submitCityAction({ type: 'store_locker', item_id: it.item_id, qty: 1 }, `已将 ${it.name} 存入车站储物柜。`);
        });
        actions.appendChild(storeBtn);
      }
      li.appendChild(actions);
      mountInstanceDetailControls(li, actions, it);
      bagList.appendChild(li);
    }
  }
  renderPager(bagPager, bagPageStatus, bagPrevBtn, bagNextBtn, v.items_page, items.length);

  // 储物柜
  const lockerBadge = mustEl('locker-status-badge');
  lockerBadge.textContent = atLocker ? '站在车站·可存取' : '仅浏览（去车站可取）';
  lockerBadge.className = `badge ${atLocker ? 'badge-ok' : ''}`;
  const lockerList = mustEl('locker-list');
  lockerList.replaceChildren();
  const lockers = Array.isArray(v.locker_items) ? v.locker_items : [];
  if (lockers.length === 0) {
    lockerList.appendChild(make('li', { className: 'muted small-note', text: '你的城市储物柜里还没有寄存任何物品。' }));
  } else {
    for (const lk of lockers) {
      const li = make('li', { className: 'entity-item' });
      const meta = make('div', { className: 'entity-meta' });
      meta.appendChild(make('strong', { text: `${lk.name} × ${lk.qty}${lk.instance ? '（具名实例）' : ''}` }));
      const lkSubtitle = formatItemSubtitle(lk.meta);
      if (lkSubtitle) {
        meta.appendChild(make('span', { className: 'muted small-note', text: lkSubtitle }));
      }
      li.appendChild(meta);

      const lkActions = make('div', { className: 'entity-actions' });
      const takeBtn = make('button', { className: 'btn btn-secondary', text: '取出 1 件', attrs: { type: 'button' } });
      takeBtn.disabled = !writable || !atLocker;
      takeBtn.addEventListener('click', () => {
        void submitCityAction({ type: 'take_locker', item_id: lk.item_id, qty: 1 }, `已从储物柜取出 ${lk.name}。`);
      });
      lkActions.appendChild(takeBtn);
      li.appendChild(lkActions);
      mountInstanceDetailControls(li, lkActions, lk);
      lockerList.appendChild(li);
    }
  }
  renderPager(lockerPager, lockerPageStatus, lockerPrevBtn, lockerNextBtn, v.locker_page, lockers.length);

  // 个人名片表单（不打断正在输入的焦点）
  if (document.activeElement !== profileNameInput) profileNameInput.value = String(v.me?.name || '');
  if (document.activeElement !== profileBioInput) profileBioInput.value = String(v.me?.bio || '');
  profileNameInput.disabled = !writable;
  profileBioInput.disabled = !writable;
  profileSubmitBtn.disabled = !writable;

  renderStampBook();
}

function renderOverview() {
  const pub = state.publicView;
  if (!pub) return;
  const overviewSvg = document.getElementById('overview-rail-svg');
  if (overviewSvg && String(overviewSvg.tagName || '').toLowerCase() === 'svg') {
    renderRailTopologyInto(/** @type {SVGSVGElement} */ (/** @type {unknown} */ (overviewSvg)), false);
  }
  renderMapLegend(overviewMapLegend);
  const areaList = Array.isArray(pub.areas) ? pub.areas : [];
  const openCount = areaList.filter((/** @type {any} */ a) => a.openness !== 'cataloged').length;
  const catalogedCount = areaList.length - openCount;
  const areaSummary =
    catalogedCount > 0 ? `开放片区 ${openCount} 片 · 规划在建 ${catalogedCount} 片` : `开放街区 ${openCount} 片`;
  mustEl('overview-summary').textContent = `目录版本 ${pub.city_catalog_version} · ${areaSummary} · 票价规则 ${pub.transit?.rule_version ?? ''}（模拟运价）`;

  const writable = canControl();
  const currentPlace = state.view?.here?.place?.id ? String(state.view.here.place.id) : '';

  const areasBox = mustEl('overview-areas');
  areasBox.replaceChildren();
  for (const a of areaList) {
    const isCataloged = a.openness === 'cataloged';
    const card = make('article', { className: isCataloged ? 'card area-card-cataloged' : 'card' });
    const head = make('div', { className: 'card-head' });
    head.appendChild(make('h3', { text: a.ward ? `${a.name}（${a.ward}）` : String(a.name || a.id) }));
    if (isCataloged) {
      head.appendChild(make('span', { className: 'badge', text: '规划在建 · 暂未开放' }));
    }
    card.appendChild(head);
    card.appendChild(make('p', { className: 'muted small-note', text: String(a.blurb || '') }));
    if (isCataloged) {
      areasBox.appendChild(card);
      continue;
    }
    if (a.weather) {
      card.appendChild(
        make('p', {
          className: 'weather-pill',
          text: `${a.weather.text} · ${a.weather.temp_c}°C${a.weather.rain ? ' · 下雨' : ''}`,
        }),
      );
    }
    const ul = make('ul', { className: 'entity-list' });
    for (const p of Array.isArray(a.places) ? a.places : []) {
      // 严格信息对等：仅展示公开场所属性、营业时段与虚构标识，绝不渲染非本人所在地的其他居民姓名
      const li = make('li', { className: 'entity-item' });
      const meta = make('div', { className: 'entity-meta' });
      const kindTag = p.fictional ? '虚构店铺' : '公共空间';
      meta.appendChild(make('strong', { text: `${p.name}（${p.open ? '开放' : '关闭'} · ${fmtCityHours(p.hours || '全天', state.publicView?.at_ms)}）` }));
      meta.appendChild(
        make('span', {
          className: 'muted small-note',
          text: `${kindTag}${p.blurb ? ` · ${p.blurb}` : ''}`,
        }),
      );
      li.appendChild(meta);
      if (currentPlace && p.id && p.id !== currentPlace) {
        const actions = make('div', { className: 'entity-actions' });
        const routeBtn = make('button', { className: 'btn btn-ghost btn-compact', text: '路线试算', attrs: { type: 'button' } });
        routeBtn.addEventListener('click', () => {
          activateTab('tab-travel', false);
          void showRoutePreview(currentPlace, String(p.id));
        });
        actions.appendChild(routeBtn);
        if (p.open) {
          const goBtn = make('button', { className: 'btn btn-secondary btn-compact', text: '前往', attrs: { type: 'button' } });
          goBtn.disabled = !writable;
          goBtn.addEventListener('click', async () => {
            const ok = await submitCityAction({ type: 'travel', to: p.id }, `已动身前往 ${p.name}。`);
            if (ok) activateTab('tab-scene', false);
          });
          actions.appendChild(goBtn);
        }
        li.appendChild(actions);
      }
      ul.appendChild(li);
    }
    card.appendChild(ul);
    areasBox.appendChild(card);
  }

  const srcList = mustEl('overview-sources');
  srcList.replaceChildren();
  for (const s of Array.isArray(pub.sources) ? pub.sources : []) {
    const li = make('li', { className: 'entity-item' });
    const meta = make('div', { className: 'entity-meta' });
    meta.appendChild(make('strong', { text: String(s.title || s.id) }));
    meta.appendChild(make('span', { className: 'muted small-note', text: `${s.note || ''}${s.license ? `（许可：${s.license}）` : ''}` }));
    li.appendChild(meta);
    srcList.appendChild(li);
  }
}

function renderWorkspace() {
  renderHeaderAndControl();
  renderCommuterDeck();
  renderScenePanel();
  renderTravelPanel();
  renderLifePanel();
}

function renderApp() {
  const inCity = Boolean(state.loggedIn && state.view?.me?.in_city);
  gateSection.hidden = inCity;
  cityWorkspace.hidden = !inCity;
  renderHeaderAndControl();
  if (inCity) {
    renderWorkspace();
  } else {
    renderGate();
  }
}

// ───────────────────────── 会话同步与事件绑定 ─────────────────────────

async function syncSession() {
  const sess = await apiCall('GET', '/session');
  state.loggedIn = Boolean(sess.logged_in);
  if (!state.loggedIn) {
    state.csrfToken = '';
    state.principal = null;
    state.sessionResident = null;
    state.view = null;
    resetInventoryPaging();
    state.stampBook = null;
    stopRealtime();
    return;
  }
  state.csrfToken = String(sess.csrf_token || '');
  state.principal = sess.principal || null;
  state.sessionResident = sess.resident || null;
  if (state.sessionResident?.in_city) {
    await refreshMe();
    void loadStampBook();
    startRealtime();
  } else {
    state.view = null;
    state.stampBook = null;
    stopRealtime();
  }
}

/**
 * @param {string} rawTicket
 */
async function redeemTicket(rawTicket) {
  setFieldError(ticketError, ticketInput, '');
  showError('');
  try {
    const out = await apiCall('POST', '/auth/exchange', { ticket: rawTicket });
    state.loggedIn = true;
    state.csrfToken = String(out.csrf_token || '');
    state.principal = out.principal || null;
    state.sessionResident = out.resident || null;
    ticketInput.value = '';
    if (state.sessionResident?.in_city) {
      await refreshMe();
      startRealtime();
      showNotice(`欢迎回到晴空都，${state.sessionResident.name}。`);
    } else {
      renderApp();
      showNotice('票据验证成功，请确认入城信息。');
    }
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : '票据兑换失败，请检查网络连接。';
    setFieldError(ticketError, ticketInput, msg);
  }
}

// 表单与按钮监听
ticketInput.addEventListener('input', () => setFieldError(ticketError, ticketInput, ''));
ticketForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const val = ticketInput.value.trim();
  if (!val) {
    setFieldError(ticketError, ticketInput, '请输入一次性登录票据。');
    ticketInput.focus();
    return;
  }
  void redeemTicket(val);
});

devNameInput.addEventListener('input', () => setFieldError(devNameError, devNameInput, ''));
devForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = devNameInput.value.trim();
  if (!name) {
    setFieldError(devNameError, devNameInput, '请输入 1～16 字的测试角色名。');
    devNameInput.focus();
    return;
  }
  try {
    const out = await apiCall('POST', '/auth/dev', { name });
    state.loggedIn = true;
    state.csrfToken = String(out.csrf_token || '');
    state.principal = out.principal || null;
    state.sessionResident = out.resident || null;
    renderApp();
  } catch (e) {
    setFieldError(devNameError, devNameInput, e instanceof ApiError ? e.message : '本机登录失败');
  }
});

enterNameInput.addEventListener('input', () => setFieldError(enterNameError, enterNameInput, ''));
enterForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  setFieldError(enterNameError, enterNameInput, '');
  showError('');
  /** @type {Record<string, unknown>} */
  const payload = {
    client_id: state.clientId,
    claim: false,
  };
  if (!state.sessionResident) {
    const name = enterNameInput.value.trim();
    if (!name) {
      setFieldError(enterNameError, enterNameInput, '第一次进入晴空都请填写 1～16 字的显示名。');
      enterNameInput.focus();
      return;
    }
    payload.name = name;
    const checkedStation = /** @type {HTMLInputElement | null} */ (enterForm.querySelector('input[name="entry"]:checked'));
    if (checkedStation) payload.entry = checkedStation.value;
  }
  const bio = enterBioInput.value.trim();
  if (bio) payload.bio = bio;
  try {
    const out = await apiCall('POST', '/enter', payload);
    resetInventoryPaging();
    state.view = out.view;
    state.sessionResident = {
      id: String(out.resident_id),
      name: String(out.view?.me?.name || ''),
      in_city: true,
    };
    renderApp();
    void loadStampBook();
    startRealtime();
    if (out.granted_yen) {
      showNotice(`欢迎来到晴空都！已发放一次性启动资金 ${fmtYen(out.granted_yen)}。`);
    } else {
      showNotice('已进入晴空都。');
    }
  } catch (e) {
    if (e instanceof ApiError && (e.reason === 'name_required' || e.reason === 'name_taken')) {
      setFieldError(enterNameError, enterNameInput, e.message);
      enterNameInput.focus();
    } else {
      showError(e instanceof ApiError ? e.message : '进入晴空都失败');
    }
  }
});

// IME 安全的聊天回车提交（规避中文输入法选词回车误发送，含 Safari WebKit keyCode 229 回退）
chatInput.addEventListener('input', () => setFieldError(chatError, chatInput, ''));
chatInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  chatForm.requestSubmit();
});

chatForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = chatInput.value.trim();
  if (!text) {
    setFieldError(chatError, chatInput, '要说的话不能为空。');
    return;
  }
  if (Array.from(text).length > state.chatMaxChars) {
    setFieldError(chatError, chatInput, `单条发言最多 ${state.chatMaxChars} 个字。`);
    return;
  }
  chatSubmitBtn.disabled = true;
  const ok = await submitCityAction({ type: 'say', text });
  chatSubmitBtn.disabled = !canControl();
  if (ok) {
    chatInput.value = '';
    setFieldError(chatError, chatInput, '');
  }
});

profileNameInput.addEventListener('input', () => setFieldError(profileError, profileNameInput, ''));
profileForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = profileNameInput.value.trim();
  const bio = profileBioInput.value.trim();
  if (!name) {
    setFieldError(profileError, profileNameInput, '显示名不能为空（1～16 字）。');
    profileNameInput.focus();
    return;
  }
  const ok = await submitCityAction({ type: 'update_profile', name, bio }, '个人名片已更新。');
  if (ok) setFieldError(profileError, profileNameInput, '');
});

claimControlBtn.addEventListener('click', async () => {
  showError('');
  try {
    const out = await apiCall('POST', '/claim', {
      client_id: state.clientId,
      ...(state.itemOffset > 0 ? { item_offset: state.itemOffset } : {}),
      ...(state.lockerOffset > 0 ? { locker_offset: state.lockerOffset } : {}),
    });
    if (out.view) state.view = out.view;
    renderApp();
    showNotice('已接管本窗口的居民控制权。');
  } catch (e) {
    showError(e instanceof ApiError ? e.message : '接管控制权失败');
  }
});

leaveCityBtn.addEventListener('click', async () => {
  showError('');
  try {
    await apiCall('POST', '/leave', { client_id: state.clientId });
    stopRealtime();
    await syncSession();
    renderApp();
    showNotice('已暂离晴空都休息。随身空币、物品与储物柜均已保留。');
  } catch (e) {
    showError(e instanceof ApiError ? e.message : '暂离失败');
  }
});

logoutBtn.addEventListener('click', async () => {
  showError('');
  try {
    await apiCall('POST', '/auth/logout', {});
  } catch {
    /* ignore if already expired */
  }
  stopRealtime();
  state.loggedIn = false;
  state.csrfToken = '';
  state.principal = null;
  state.sessionResident = null;
  state.view = null;
  resetInventoryPaging();
  state.stampBook = null;
  renderApp();
  showNotice('已安全退出登录。');
});

async function handleStampStation() {
  await submitCityAction({ type: 'stamp_station' }, '已在车站印章帐盖下本站纪念章。');
}

lcdStampBtn.addEventListener('click', () => void handleStampStation());
sceneStampBtn.addEventListener('click', () => void handleStampStation());

// WCAG 2.2.2 动效暂停控制（文案切换为「恢复动效 / 暂停动效」，不设按压态布尔属性以避免读屏双重播报冲突）
toggleMotionBtn.addEventListener('click', () => {
  state.motionPaused = !state.motionPaused;
  const docRoot = document.documentElement;
  if (state.motionPaused) {
    if (docRoot) docRoot.setAttribute('data-motion', 'paused');
    toggleMotionBtn.textContent = '恢复动效';
  } else {
    if (docRoot) docRoot.removeAttribute('data-motion');
    toggleMotionBtn.textContent = '暂停动效';
  }
});

refreshHistoryBtn.addEventListener('click', () => void loadHistory(true));
moreHistoryBtn.addEventListener('click', () => void loadHistory(false));
bagPrevBtn.addEventListener('click', () => stepBagPage(-1));
bagNextBtn.addEventListener('click', () => stepBagPage(1));
lockerPrevBtn.addEventListener('click', () => stepLockerPage(-1));
lockerNextBtn.addEventListener('click', () => stepLockerPage(1));

venueOpenForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const checked = /** @type {HTMLInputElement | null} */ (venueOpenForm.querySelector('input[name="venue_game"]:checked'));
  const game = checked ? checked.value : 'liars_dice';
  await submitCityAction({ type: 'open_table', game }, `已开出【${venueGameLabel(game)}】牌桌。`);
});

venueStartBtn.addEventListener('click', () => {
  const tableId = venueStartBtn.dataset.tableId || '';
  void submitCityAction({ type: 'start_table', ...(tableId ? { table_id: tableId } : {}) }, '牌局已开始。');
});

venueLeaveBtn.addEventListener('click', () => {
  void submitCityAction({ type: 'leave_table' }, '已离开当前牌桌。');
});

auctionRefreshBtn.addEventListener('click', async () => {
  const out = await submitCityAction({ type: 'auction_view' });
  if (out && Array.isArray(out.auctions)) {
    state.recentAuctions = out.auctions;
    if (state.view) renderAuctionCard(state.view, canControl());
  }
});

// ───────────────────────── 启动入口 ─────────────────────────

function extractTicketFromHash() {
  const raw = window.location.hash || '';
  if (!raw) return '';
  const params = new URLSearchParams(raw.startsWith('#') ? raw.slice(1) : raw);
  const t = (params.get('ticket') || '').trim();
  if (t) {
    // 立即抹除地址栏里的 #ticket=，防止浏览器历史记录或截屏泄露
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return t;
}

async function boot() {
  const hashTicket = extractTicketFromHash();
  try {
    const cfg = await apiCall('GET', '/config');
    state.config = cfg;
    state.timezone = String(cfg.world?.timezone || 'JST');
    state.heartbeatMs = Number(cfg.heartbeat_ms || 60_000);
    state.chatMaxChars = Number(cfg.limits?.chat_max_chars || 300);
    chatInput.maxLength = state.chatMaxChars;
    devForm.hidden = !cfg.dev_login;
    syncFooterWeatherSource(cfg.weather_source === 'qingkong');
    renderEntryStationRadios();
  } catch {
    /* config probe failed; keep safe defaults */
  }

  void loadPublicOverview();

  if (hashTicket) {
    await redeemTicket(hashTicket);
    return;
  }

  try {
    await syncSession();
  } catch {
    state.loggedIn = false;
  }
  renderApp();
}

void boot();
