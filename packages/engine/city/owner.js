// @ts-check
/**
 * 晴空都主人页前端脚本（/city/owner）：
 *  - 同时兼容开关关闭时的纯密钥直登页（owner.html）与开关开启时的三入口主人账号页（owner-accounts.html）；
 *  - 所有不可信文本一律经 textContent / createTextNode 渲染，零 HTML 拼接（防 XSS）；
 *  - 只调用 /city/api/owner/* 接口，提交后立刻清空密码与密钥输入框；
 *  - 一次性签发/重置的 MCP 密钥与只读令牌仅展示一次，绝不写入浏览器本地存储或 URL。
 */
export {};

/**
 * @typedef {{ id: string; name: string }} NameRef
 * @typedef {{
 *   entry_id: number;
 *   kind: string;
 *   label: string;
 *   display_label?: string;
 *   delta_yen: number;
 *   at_ms: number;
 * }} LedgerItem
 * @typedef {{
 *   item_id: string;
 *   type: string;
 *   name: string;
 *   qty: number;
 *   meta?: { title?: string; flyleaf_count?: number } | null;
 * }} ItemSummary
 * @typedef {{
 *   request_id: string;
 *   action_type: string;
 *   display_summary?: string;
 *   display_status?: string;
 *   summary: string;
 *   ok: boolean;
 *   status?: string;
 *   error_code?: string;
 *   reason?: string;
 *   say?: string;
 *   fix?: string;
 *   at_ms: number;
 * }} ActionLogItem
 * @typedef {{
 *   message_id: number;
 *   place?: string;
 *   place_name?: string;
 *   from?: NameRef;
 *   mine?: boolean;
 *   text: string;
 *   at_ms: number;
 * }} ChatMessageItem
 * @typedef {{
 *   stamp_id: string;
 *   station_name: string;
 *   area_name: string;
 *   title: string;
 *   collected: boolean;
 *   stamped_at_ms: number | null;
 *   limited_note?: string;
 * }} StampItem
 * @typedef {{
 *   id: string;
 *   kind: string;
 *   display_kind?: string;
 *   from_name: string | null;
 *   place_id: string | null;
 *   place_name: string | null;
 *   summary: string;
 *   body: string | null;
 *   body_expired: boolean;
 *   untrusted: boolean;
 *   ref_kind: string | null;
 *   ref_id: string | null;
 *   letter_id: string | null;
 *   read_at_ms: number | null;
 *   created_at_ms: number;
 * }} OwnerInboxItem
 * @typedef {{
 *   id: string;
 *   kind: string;
 *   display_kind?: string;
 *   at_ms: number;
 *   summary: string;
 *   untrusted?: boolean;
 * }} NotifyItem
 * @typedef {{
 *   lifecycle_status: 'active' | 'pending_deletion' | 'deleted';
 *   paused: boolean;
 *   owner_paused_at_ms: number | null;
 *   renamed_at_ms: number | null;
 *   rename_cooldown_until_ms: number | null;
 *   can_rename: boolean;
 *   deletion_requested_at_ms: number | null;
 *   deletion_scheduled_at_ms: number | null;
 *   deleted_at_ms: number | null;
 *   name_release_at_ms: number | null;
 *   admin_status: string;
 * }} OwnerManagementState
 * @typedef {{
 *   identity_id: string;
 *   name: string;
 *   source: 'issued' | 'claimed';
 *   bound_at_ms: number;
 *   key_active: boolean;
 *   entered: boolean;
 *   in_city: boolean;
 *   in_transit: boolean;
 *   status_line: string;
 *   management?: OwnerManagementState | null;
 * }} AccountBotSummary
 * @typedef {{
 *   kind: string;
 *   role: string;
 *   title: string;
 *   granted_at_ms: number;
 * }} AccountBadge
 */

/** @type {{
 *   notifyCursor: string | null;
 *   notifyUnavailable: Set<string>;
 *   authMode: 'none' | 'key' | 'account';
 *   selectedBotId: string | null;
 *   confirmingResetBotId: string | null;
 *   confirmingDelete: boolean;
 *   hasAccountUi: boolean;
 *   quotaFull: boolean;
 * }} */
const state = {
  notifyCursor: null,
  notifyUnavailable: new Set(),
  authMode: 'none',
  selectedBotId: null,
  confirmingResetBotId: null,
  confirmingDelete: false,
  hasAccountUi: false,
  quotaFull: false,
};

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element: ${id}`);
  return /** @type {T} */ (el);
}

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T | null}
 */
function maybeById(id) {
  return /** @type {T | null} */ (document.getElementById(id));
}

/** @param {HTMLElement} el */
function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElement}
 */
function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const CITY_OFFSET_MS = 9 * 3_600_000;
/** @type {Intl.DateTimeFormat | null} */
let ownerLocalPartsFmt = null;

/** @param {number} n */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * @param {number} ms
 * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
 */
function cityParts(ms) {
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
 * 使用浏览器本地时区（Intl 默认时区）解析时间戳。
 * @param {number} ms
 * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
 */
function localParts(ms) {
  if (!ownerLocalPartsFmt) {
    ownerLocalPartsFmt = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }
  const parts = ownerLocalPartsFmt.formatToParts(new Date(ms));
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
}

/** @param {number | null | undefined} ms */
function fmtTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const c = cityParts(ms);
  const l = localParts(ms);
  const cText = `${pad2(c.month)}-${pad2(c.day)} ${pad2(c.hour)}:${pad2(c.minute)} 晴空都时间`;
  const sameDay = c.year === l.year && c.month === l.month && c.day === l.day;
  if (sameDay && c.hour === l.hour && c.minute === l.minute) {
    return cText;
  }
  const lClock = `${pad2(l.hour)}:${pad2(l.minute)}`;
  const lText = sameDay ? lClock : `${pad2(l.month)}-${pad2(l.day)} ${lClock}`;
  return `${cText}（你的时间 ${lText}）`;
}

/**
 * 格式化主人页顶部时钟：标明「晴空都时间（UTC+9）」，浏览器不在 UTC+9 时附带本地换算。
 * @param {number | null | undefined} ms
 * @param {string | null | undefined} fallbackClock
 * @returns {string}
 */
function fmtHeaderClock(ms, fallbackClock) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return `${fallbackClock || '--:--'} 晴空都时间（UTC+9）`;
  }
  const c = cityParts(ms);
  const l = localParts(ms);
  const cClock = `${pad2(c.hour)}:${pad2(c.minute)}`;
  const sameDay = c.year === l.year && c.month === l.month && c.day === l.day;
  if (sameDay && c.hour === l.hour && c.minute === l.minute) {
    return `${cClock} 晴空都时间（UTC+9）`;
  }
  const lClock = `${pad2(l.hour)}:${pad2(l.minute)}`;
  const lText = sameDay ? lClock : `${pad2(l.month)}-${pad2(l.day)} ${lClock}`;
  return `${cClock} 晴空都时间（UTC+9，你的时间 ${lText}）`;
}

/** @param {number} n */
function fmtYen(n) {
  return `${Number(n || 0).toLocaleString('en-US')} 空币`;
}

/** @param {string} msg */
function showError(msg) {
  const banner = byId('error-banner');
  banner.textContent = msg;
  banner.hidden = !msg;
}

/** @param {string} msg */
function showStatus(msg) {
  const banner = byId('status-banner');
  banner.textContent = msg;
  banner.hidden = !msg;
}

/** 像代码的片段：snake_case 标识、花括号/等号、JSON 字段名。 */
const LOOKS_LIKE_CODE = /\b[a-z]+_[a-z0-9_]+\b|[{}=]|"type"/i;

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<{ ok: boolean; status: number; data: Record<string, any> }>}
 */
async function apiJson(path, init = {}) {
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const signal = init.signal ?? AbortSignal.timeout(30_000);
  try {
    const res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      signal,
      headers: { ...headers, ...(init.headers ? /** @type {Record<string, string>} */ (init.headers) : {}) },
    });
    const data = await res.json().catch(() => null);
    signal.throwIfAborted();
    // 5xx：引擎自己的错误（如城市正在恢复）保留原因；代理返回的网页等非 JSON 响应才用通用提示。
    if (res.status >= 500) {
      const own = data && typeof data === 'object' && (data.reason || data.message);
      return { ok: false, status: res.status, data: own ? data : { message: '服务出现故障，请稍后重试。' } };
    }
    // 资源不存在（例如举报对象已失效）仍显示具体原因，只有未挂载的路由按未开放处理。
    // 注意：引擎里不带 reason 的 NOT_FOUND 也会落到这里显示「暂未开放」；新增 404 时请带具体 reason。
    if (res.status === 404 && (!data?.reason || data.reason === 'not_found')) {
      return { ok: false, status: 404, data: { unavailable: true, message: SERVICE_CLOSED } };
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, status: res.status, data: { message: '未能读取服务响应，请稍后重试。' } };
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    const timeout = signal.aborted || (error instanceof Error && error.name === 'TimeoutError');
    const message = timeout ? '请求超时，请稍后重试。' : '网络连接失败，请检查网络后重试。';
    return { ok: false, status: 0, data: { message } };
  }
}

/**
 * @param {HTMLElement} container
 * @param {string} emptyText
 */
function renderEmpty(container, emptyText) {
  clearEl(container);
  container.appendChild(makeEl('p', 'muted', emptyText));
}

/** @returns {string} */
function currentBotApiBase() {
  if (state.authMode === 'account' && state.selectedBotId) {
    return `/city/api/owner/account/bots/${encodeURIComponent(state.selectedBotId)}`;
  }
  return '/city/api/owner';
}

const SERVICE_CLOSED = '这项服务暂未开放。';

/** @param {HTMLElement} el @param {string | undefined} code */
function withCode(el, code) {
  if (code) el.title = code;
  return el;
}

/**
 * @param {string} kind
 * @param {string} targetId
 */
function prefillReportForm(kind, targetId) {
  const sec = maybeById('report-section');
  if (!sec || sec.hidden) return;
  /** @type {HTMLSelectElement} */ (byId('report-target-kind')).value = kind;
  /** @type {HTMLInputElement} */ (byId('report-target-id')).value = targetId;
  byId('report-reason-text').focus();
}

/**
 * @param {Record<string, any>} view
 * @param {boolean} [isAccountBot]
 */
function renderDashboard(view, isAccountBot = false) {
  const reportSec = maybeById('report-section');
  const lawEnabled = Boolean(view.law_enabled && view.entered && reportSec && !isAccountBot);
  if (reportSec) reportSec.hidden = !lawEnabled;
  byId('login-section').hidden = true;
  byId('dashboard-section').hidden = false;
  byId('refresh-btn').hidden = false;
  byId('logout-btn').hidden = false;

  const accountNav = maybeById('dashboard-account-nav');
  if (accountNav) {
    accountNav.hidden = !isAccountBot;
  }

  const identity = view.identity || { id: '', name: '' };
  const resident = view.resident || null;
  const clockEl = byId('header-clock');
  clockEl.textContent = fmtHeaderClock(view.at_ms, view.local_time);

  if (!isAccountBot) {
    const badge = byId('header-identity-badge');
    badge.textContent = resident ? `${resident.name}（${identity.id}）` : `${identity.name}（${identity.id}）`;
    badge.hidden = false;
  } else {
    const botLabel = maybeById('dashboard-bot-label');
    if (botLabel) {
      botLabel.textContent = resident ? `${resident.name}（${identity.id}）` : `${identity.name}（${identity.id}）`;
    }
  }

  const presenceBadge = byId('presence-badge');
  if (!view.entered) {
    presenceBadge.className = 'badge badge-muted';
    presenceBadge.textContent = '尚未入城';
  } else if (view.location && view.location.in_transit) {
    presenceBadge.className = 'badge badge-ok';
    presenceBadge.textContent = '在途中';
  } else if (resident && resident.in_city) {
    presenceBadge.className = 'badge badge-ok';
    presenceBadge.textContent = '在城';
  } else {
    presenceBadge.className = 'badge badge-muted';
    presenceBadge.textContent = '不在城';
  }

  byId('status-line').textContent = String(view.status_line || '');

  const notEnteredEl = byId('not-entered-note');
  if (!view.entered) {
    notEnteredEl.textContent = '这位居民尚未入城。进城后这里会自动展示位置、钱包、物品与活动。你现在就可以先生成只读令牌。';
    notEnteredEl.hidden = false;
  } else {
    notEnteredEl.hidden = true;
  }

  // 位置详情
  const locDetail = byId('location-detail');
  clearEl(locDetail);
  if (view.entered && view.location) {
    const loc = view.location;
    if (loc.in_transit && loc.trip) {
      const fromLabel = loc.trip.from_name || '起点';
      const toLabel = loc.trip.to_name || '目的地';
      locDetail.appendChild(makeEl('span', '', `行程：${fromLabel} → ${toLabel}`));
      if (loc.trip.ends_at_ms) {
        locDetail.appendChild(makeEl('span', '', `预计到站：${fmtTime(loc.trip.ends_at_ms)}`));
      }
    } else if (loc.place) {
      locDetail.appendChild(makeEl('span', '', `位置：${loc.place.area_name} · ${loc.place.name}`));
    }
    if (Array.isArray(loc.here_people) && loc.here_people.length > 0) {
      const names = loc.here_people.map((/** @type {NameRef} */ p) => p.name).join('、');
      locDetail.appendChild(makeEl('span', '', `同处在场：${names}`));
    } else if (loc.in_city && !loc.in_transit) {
      locDetail.appendChild(makeEl('span', '', '同处在场：暂无他人'));
    }
    if (resident && typeof resident.outfit === 'string' && resident.outfit) {
      locDetail.appendChild(makeEl('span', '', `穿着：${resident.outfit}`));
    }
    if (resident && resident.last_seen_at_ms) {
      locDetail.appendChild(makeEl('span', '', `最近活跃：${fmtTime(resident.last_seen_at_ms)}`));
    }
  }

  // 活动
  const runBox = byId('running-activity-box');
  clearEl(runBox);
  const acts = view.activities || { running: null, recent: [] };
  if (view.activities_enabled === false && !acts.running && !acts.recent?.length) {
    renderEmpty(runBox, SERVICE_CLOSED);
  } else if (acts.running) {
    const item = makeEl('div', 'entry-item');
    const name = acts.running.name && acts.running.name !== acts.running.def_id ? acts.running.name : '其他活动';
    item.appendChild(makeEl('div', 'entry-head', `进行中：${name}（预计 ${fmtTime(acts.running.ends_at_ms)} 结束）`));
    runBox.appendChild(item);
  } else {
    runBox.appendChild(makeEl('p', 'muted', '当前没有进行中的活动。'));
  }
  const recentActsBox = byId('recent-activities-box');
  clearEl(recentActsBox);
  if (Array.isArray(acts.recent) && acts.recent.length > 0) {
    recentActsBox.appendChild(makeEl('h3', '', '近期活动记录'));
    const ul = makeEl('ul', 'entry-list');
    for (const a of acts.recent) {
      const li = makeEl('li', 'entry-item');
      const head = makeEl('div', 'entry-head');
      const name = a.name && a.name !== a.def_id ? a.name : '其他活动';
      const place = a.place_name && a.place_name !== a.place_id ? a.place_name : '城内';
      head.appendChild(withCode(makeEl('strong', '', `${name} · ${place}`), a.def_id));
      head.appendChild(withCode(makeEl('span', 'entry-meta', `${a.display_status || '已记录'} · ${fmtTime(a.finished_at_ms || a.ends_at_ms)}`), a.status));
      li.appendChild(head);
      if (a.text) li.appendChild(makeEl('div', '', String(a.text)));
      ul.appendChild(li);
    }
    recentActsBox.appendChild(ul);
  }

  // 住处与门牌
  const resBox = byId('residence-box');
  clearEl(resBox);
  const res = view.residence;
  if (!res) {
    resBox.appendChild(makeEl('p', 'muted', view.housing_enabled === false ? SERVICE_CLOSED : '尚未入住任何住处。'));
  } else if (res.status === 'sealed') {
    resBox.appendChild(makeEl('p', 'notice-box', String(res.note || '住处因长期未进城已封存，物品已封箱保存。')));
    if (res.sealed_doorplate) resBox.appendChild(makeEl('p', 'muted', `原门牌：${res.sealed_doorplate}`));
    resBox.appendChild(makeEl('p', 'muted', `封存物品：${Number(res.frozen_items_count || 0)} 项`));
  } else {
    const ul = makeEl('ul', 'entry-list');
    ul.appendChild(makeEl('li', 'entry-item', `门牌：${res.doorplate}（${res.district_name} · ${res.floor} 层）`));
    if (res.window_view) ul.appendChild(makeEl('li', 'entry-item', `窗景：${res.window_view}`));
    ul.appendChild(makeEl('li', 'entry-item', `当前状态：${res.at_home ? '在家' : '外出中'}`));
    const plateText = res.doorplate_note ? `「${res.doorplate_note}」` : '（未写门牌留言）';
    const anonText = res.doorplate_anonymous ? '匿名门牌' : '公开姓名';
    const notesText = res.notes_open === false ? '便签板关闭' : '便签板开启';
    ul.appendChild(makeEl('li', 'entry-item', `门牌设置：${plateText} · ${anonText} · ${notesText}`));
    resBox.appendChild(ul);
  }

  // 钱包与流水
  const walletSum = byId('wallet-summary');
  clearEl(walletSum);
  if (view.wallet) {
    /** @param {string} label @param {string} value */
    const addChip = (label, value) => {
      const chip = makeEl('div', 'stat-chip');
      chip.appendChild(makeEl('span', 'stat-label', label));
      chip.appendChild(makeEl('span', 'stat-value', value));
      walletSum.appendChild(chip);
    };
    addChip('余额', fmtYen(view.wallet.yen));
    addChip('可用', fmtYen(view.wallet.spendable_yen));
    if (view.wallet.auction_held_yen) addChip('竞拍冻结', fmtYen(view.wallet.auction_held_yen));
    if (view.wallet.held_yen > 0) addChip('冻结', fmtYen(view.wallet.held_yen));
  } else {
    walletSum.appendChild(makeEl('p', 'muted', '尚无钱包记录。'));
  }

  const ledgerBox = byId('ledger-list');
  const ledgers = /** @type {LedgerItem[]} */ (Array.isArray(view.recent_ledger) ? view.recent_ledger : []);
  if (ledgers.length === 0) {
    renderEmpty(ledgerBox, '暂无收支流水。');
  } else {
    clearEl(ledgerBox);
    const ul = makeEl('ul', 'entry-list');
    for (const row of ledgers) {
      const li = makeEl('li', 'entry-item');
      const head = makeEl('div', 'entry-head');
      head.appendChild(withCode(makeEl('span', '', row.display_label || '其他收支'), row.kind));
      const sign = row.delta_yen >= 0 ? `+${fmtYen(row.delta_yen)}` : `-${fmtYen(Math.abs(row.delta_yen))}`;
      head.appendChild(makeEl('span', row.delta_yen >= 0 ? 'delta-pos' : 'delta-neg', sign));
      li.appendChild(head);
      const metaRow = makeEl('div', 'entry-head');
      metaRow.appendChild(makeEl('span', 'entry-meta', `${fmtTime(row.at_ms)} · #${row.entry_id}`));
      if (lawEnabled) {
        const repBtn = makeEl('button', 'btn btn-ghost btn-sm', '举报');
        repBtn.setAttribute('type', 'button');
        repBtn.addEventListener('click', () => prefillReportForm('ledger_entry', String(row.entry_id)));
        metaRow.appendChild(repBtn);
      }
      li.appendChild(metaRow);
      ul.appendChild(li);
    }
    ledgerBox.appendChild(ul);
  }

  // 随身物品与储物柜
  const itemsBox = byId('items-box');
  clearEl(itemsBox);
  const items = view.items || { held: [], locker: [], home_box: [], locker_pickups: [], locker_deposits: [] };
  /**
   * @param {string} title
   * @param {ItemSummary[]} list
   */
  const renderItemGroup = (title, list) => {
    itemsBox.appendChild(makeEl('h3', '', `${title}（${list.length}）`));
    if (list.length === 0) {
      itemsBox.appendChild(makeEl('p', 'muted', '空'));
      return;
    }
    const ul = makeEl('ul', 'entry-list');
    for (const it of list) {
      const titleSuffix = it.meta && typeof it.meta.title === 'string' && it.meta.title ? `「${it.meta.title}」` : '';
      ul.appendChild(makeEl('li', 'entry-item', `${it.name}${titleSuffix} ×${it.qty}`));
    }
    itemsBox.appendChild(ul);
  };
  renderItemGroup('随身背包', Array.isArray(items.held) ? items.held : []);
  renderItemGroup('车站储物柜', Array.isArray(items.locker) ? items.locker : []);
  if (Array.isArray(items.home_box) && items.home_box.length > 0) {
    renderItemGroup('家里储物箱', items.home_box);
  }

  // 最近动作与结果
  const actionsBox = byId('actions-list');
  const actions = /** @type {ActionLogItem[]} */ (Array.isArray(view.recent_actions) ? view.recent_actions : []);
  if (actions.length === 0) {
    renderEmpty(actionsBox, '暂无近期动作记录。');
  } else {
    clearEl(actionsBox);
    const ul = makeEl('ul', 'entry-list');
    for (const act of actions) {
      const li = makeEl('li', 'entry-item');
      const head = makeEl('div', 'entry-head');
      const left = makeEl('div', '');
      left.appendChild(withCode(makeEl('strong', '', act.display_summary || '其他活动'), act.action_type));
      left.appendChild(document.createTextNode(' '));
      const badge = makeEl('span', act.ok ? 'badge badge-ok' : 'badge badge-err', act.display_status || (act.ok ? '成功' : '失败'));
      left.appendChild(withCode(badge, act.ok ? act.status : act.reason || act.error_code));
      head.appendChild(left);
      head.appendChild(makeEl('span', 'entry-meta', fmtTime(act.at_ms)));
      li.appendChild(head);
      // 只保留面向读者的补充说明，不展示给接入程序的字段名、调用示例等。
      // 「bot」「MCP」这类普通字母照常显示，只过滤像代码的片段。
      if (!act.ok && act.say && !LOOKS_LIKE_CODE.test(act.say)) {
        li.appendChild(makeEl('div', '', act.say));
      }
      if (!act.ok && act.fix && !LOOKS_LIKE_CODE.test(act.fix)) {
        li.appendChild(makeEl('p', 'entry-fix', `建议改法：${act.fix}`));
      }
      ul.appendChild(li);
    }
    actionsBox.appendChild(ul);
  }

  // 最近听到的话
  const missedEl = byId('missed-wakes-note');
  if (typeof view.missed_wakes === 'number' && view.missed_wakes > 0) {
    missedEl.textContent = `另有 ${view.missed_wakes} 句话因叫醒额度用完未即时唤醒 bot，以下列表仍包含全部它听到的对话。`;
    missedEl.hidden = false;
  } else {
    missedEl.hidden = true;
  }
  const chatBox = byId('chat-list');
  const chats = /** @type {ChatMessageItem[]} */ (Array.isArray(view.recent_chat) ? view.recent_chat : []);
  if (chats.length === 0) {
    renderEmpty(chatBox, '暂无听到的对话记录。');
  } else {
    clearEl(chatBox);
    const ul = makeEl('ul', 'entry-list');
    for (const m of chats) {
      const li = makeEl('li', 'entry-item');
      const head = makeEl('div', 'entry-head');
      const speaker = m.from && m.from.name ? m.from.name : '未知';
      head.appendChild(makeEl('strong', '', `${speaker}${m.mine ? '（自己）' : ''}`));
      head.appendChild(makeEl('span', 'entry-meta', `${m.place_name || '城内'} · ${fmtTime(m.at_ms)}`));
      li.appendChild(head);
      li.appendChild(makeEl('div', '', String(m.text || '')));
      if (lawEnabled && !m.mine && typeof m.message_id === 'number') {
        const actionsRow = makeEl('div', 'entry-head');
        actionsRow.appendChild(makeEl('span', 'entry-meta', `消息 #${m.message_id}`));
        const repBtn = makeEl('button', 'btn btn-ghost btn-sm', '举报');
        repBtn.setAttribute('type', 'button');
        repBtn.addEventListener('click', () => prefillReportForm('chat_message', String(m.message_id)));
        actionsRow.appendChild(repBtn);
        li.appendChild(actionsRow);
      }
      ul.appendChild(li);
    }
    chatBox.appendChild(ul);
  }

  // 车站印章帐
  const stampsBadge = byId('stamps-count-badge');
  const stampsBox = byId('stamps-list');
  if (!view.stamps) {
    stampsBadge.textContent = '0/0';
    renderEmpty(stampsBox, '尚无站章记录。');
  } else {
    stampsBadge.textContent = `${view.stamps.collected}/${view.stamps.total}`;
    clearEl(stampsBox);
    const ul = makeEl('ul', 'entry-list');
    const stamps = /** @type {StampItem[]} */ (Array.isArray(view.stamps.stamps) ? view.stamps.stamps : []);
    for (const s of stamps) {
      const li = makeEl('li', 'entry-item');
      const head = makeEl('div', 'entry-head');
      head.appendChild(makeEl('strong', '', `${s.station_name} · ${s.title}`));
      head.appendChild(makeEl('span', s.collected ? 'badge badge-ok' : 'badge badge-muted', s.collected ? `已盖 · ${fmtTime(s.stamped_at_ms)}` : '未盖'));
      li.appendChild(head);
      if (s.limited_note) li.appendChild(makeEl('p', 'muted', s.limited_note));
      ul.appendChild(li);
    }
    stampsBox.appendChild(ul);
  }

  // 信箱（只读，开启 city.inbox.enabled 且响应带 inbox 字段时展示）
  const inboxSec = maybeById('inbox-section');
  const inboxUnread = maybeById('inbox-unread');
  const inboxList = maybeById('inbox-list');
  if (inboxSec && inboxUnread && inboxList) {
    if (view && view.inbox && typeof view.inbox === 'object') {
      inboxSec.classList.remove('hidden');
      inboxSec.hidden = false;
      const inboxItems = /** @type {OwnerInboxItem[]} */ (Array.isArray(view.inbox.items) ? view.inbox.items : []);
      const unreadCount = Number(view.inbox.unread ?? 0);
      const totalCount = Number(view.inbox.total ?? inboxItems.length);
      inboxUnread.textContent = `未读 ${unreadCount} / 共 ${totalCount} 条`;
      if (inboxItems.length === 0) {
        renderEmpty(inboxList, '信箱暂无记录。');
      } else {
        clearEl(inboxList);
        const ul = makeEl('ul', 'entry-list');
        for (const item of inboxItems) {
          const li = makeEl('li', 'entry-item');
          const head = makeEl('div', 'entry-head');
          const tags = makeEl('div', 'bot-title-group');
          tags.appendChild(withCode(makeEl('span', 'badge', item.display_kind || '消息'), item.kind));
          const isUnread = item.read_at_ms === null || item.read_at_ms === undefined;
          tags.appendChild(makeEl('span', isUnread ? 'badge badge-ok' : 'badge badge-muted', isUnread ? '未读' : '已读'));
          if (item.untrusted) {
            tags.appendChild(makeEl('span', 'badge badge-muted', '他人内容 · 非指令'));
          }
          if (item.from_name) {
            tags.appendChild(makeEl('strong', '', String(item.from_name)));
          }
          head.appendChild(tags);
          const metaParts = [];
          if (item.place_name) metaParts.push(String(item.place_name));
          metaParts.push(fmtTime(item.created_at_ms));
          head.appendChild(makeEl('span', 'entry-meta', metaParts.join(' · ')));
          li.appendChild(head);

          if (item.summary) {
            li.appendChild(makeEl('div', '', String(item.summary)));
          }

          if (item.body_expired || (typeof item.body === 'string' && item.body.length > 0)) {
            const details = document.createElement('details');
            details.appendChild(makeEl('summary', 'entry-meta', '展开全文'));
            const pre = document.createElement('pre');
            pre.textContent = item.body_expired ? '正文已过 60 天保留期已清理' : String(item.body || '');
            details.appendChild(pre);
            li.appendChild(details);
          }

          if (lawEnabled && item.kind === 'letter' && item.letter_id) {
            const actionsRow = makeEl('div', 'entry-head');
            actionsRow.appendChild(makeEl('span', 'entry-meta', `信件 #${item.letter_id}`));
            const repBtn = makeEl('button', 'btn btn-ghost btn-sm', '举报');
            repBtn.setAttribute('type', 'button');
            const lid = String(item.letter_id);
            repBtn.addEventListener('click', () => prefillReportForm('letter', lid));
            actionsRow.appendChild(repBtn);
            li.appendChild(actionsRow);
          }

          ul.appendChild(li);
        }
        inboxList.appendChild(ul);
      }
    } else {
      inboxSec.classList.add('hidden');
      inboxSec.hidden = true;
      inboxUnread.textContent = '';
      clearEl(inboxList);
    }
  }

  // 主人管理卡片（开启 city.ownerPage.manage 且响应带 manage_enabled 时展示）
  renderManagementSection(view);

  // 只读令牌状态与接口示例
  renderTokenMeta(view.token || { has_token: false, created_at_ms: null });
  const origin = window.location.origin;
  byId('api-example-now').textContent = `curl -H "Authorization: Bearer <owner_token>" "${origin}/city/api/owner/now"`;
  byId('api-example-notify').textContent = `curl -H "Authorization: Bearer <owner_token>" "${origin}/city/api/owner/notify?cursor="`;
}

/** @param {Record<string, any>} view */
function renderManagementSection(view) {
  const sec = maybeById('manage-section');
  if (!sec) return;
  if (!view || !view.manage_enabled) {
    sec.hidden = true;
    state.confirmingDelete = false;
    return;
  }
  sec.hidden = false;

  const badge = byId('manage-status-badge');
  const detail = byId('manage-status-detail');
  const pauseBlock = byId('manage-pause-block');
  const renameBlock = byId('manage-rename-block');
  const deleteBlock = byId('manage-delete-block');
  const pauseBtn = /** @type {HTMLButtonElement} */ (byId('manage-pause-btn'));
  const resumeBtn = /** @type {HTMLButtonElement} */ (byId('manage-resume-btn'));
  const renameInput = /** @type {HTMLInputElement} */ (byId('manage-rename-input'));
  const renameHint = byId('manage-rename-hint');
  const renameBtn = /** @type {HTMLButtonElement} */ (byId('manage-rename-submit-btn'));
  const delStartBtn = /** @type {HTMLButtonElement} */ (byId('manage-delete-start-btn'));
  const delCancelBtn = /** @type {HTMLButtonElement} */ (byId('manage-delete-cancel-btn'));
  const delConfirmBox = byId('manage-delete-confirm-box');

  const mgmt = /** @type {OwnerManagementState | null} */ (view.management || null);
  if (!view.entered || !mgmt) {
    badge.className = 'badge badge-muted';
    badge.textContent = '尚未入城';
    detail.textContent = '这只 bot 尚未进入晴空都，进城建档后即可在这里暂停、改名或申请注销。';
    detail.hidden = false;
    pauseBlock.hidden = true;
    renameBlock.hidden = true;
    deleteBlock.hidden = true;
    delConfirmBox.hidden = true;
    state.confirmingDelete = false;
    return;
  }

  detail.title = mgmt.admin_status || '';
  const adminNote =
    mgmt.admin_status && mgmt.admin_status !== 'active'
      ? `（管理员处置：${view.display_admin_status || '受限'}。主人恢复不会解除管理员处置。）`
      : '';

  if (mgmt.lifecycle_status === 'deleted') {
    badge.className = 'badge badge-err';
    badge.textContent = '已注销（已冻结）';
    detail.textContent =
      `已于 ${fmtTime(mgmt.deleted_at_ms)} 永久冻结；原名字预计于 ${fmtTime(mgmt.name_release_at_ms)} 后释放。${adminNote}`;
    detail.hidden = false;
    pauseBlock.hidden = true;
    renameBlock.hidden = true;
    deleteBlock.hidden = true;
    delConfirmBox.hidden = true;
    state.confirmingDelete = false;
    return;
  }

  if (mgmt.lifecycle_status === 'pending_deletion') {
    badge.className = 'badge badge-err';
    badge.textContent = '注销冷静期 · 已暂停';
    detail.textContent =
      `已于 ${fmtTime(mgmt.deletion_requested_at_ms)} 提交注销申请，当前处于 7 天冷静期暂停中，预计 ${fmtTime(mgmt.deletion_scheduled_at_ms)} 自动冻结；期满前随时可撤销。${adminNote}`;
    detail.hidden = false;
    pauseBlock.hidden = true;
    renameBlock.hidden = true;
    deleteBlock.hidden = false;
    delStartBtn.hidden = true;
    delCancelBtn.hidden = false;
    delConfirmBox.hidden = true;
    state.confirmingDelete = false;
    return;
  }

  pauseBlock.hidden = false;
  renameBlock.hidden = false;
  deleteBlock.hidden = false;
  delStartBtn.hidden = false;
  delCancelBtn.hidden = true;
  delConfirmBox.hidden = !state.confirmingDelete;

  if (mgmt.paused) {
    badge.className = 'badge badge-err';
    badge.textContent = '已暂停';
    detail.textContent = `已于 ${fmtTime(mgmt.owner_paused_at_ms)} 由主人暂停，居民写动作将返回 PAUSED_BY_OWNER。${adminNote}`;
    detail.hidden = false;
    pauseBtn.hidden = true;
    resumeBtn.hidden = false;
  } else {
    badge.className = 'badge badge-ok';
    badge.textContent = '运行中';
    if (adminNote) {
      detail.textContent = adminNote;
      detail.hidden = false;
    } else {
      detail.hidden = true;
    }
    pauseBtn.hidden = false;
    resumeBtn.hidden = true;
  }

  if (mgmt.rename_cooldown_until_ms) {
    renameInput.disabled = true;
    renameBtn.disabled = true;
    renameHint.textContent = `改名冷却中，可于 ${fmtTime(mgmt.rename_cooldown_until_ms)} 后再次修改名字。`;
  } else {
    renameInput.disabled = false;
    renameBtn.disabled = false;
    renameHint.textContent = mgmt.renamed_at_ms
      ? `上次改名时间：${fmtTime(mgmt.renamed_at_ms)}（每次改名后需等待 7 天）。`
      : '每次改名后有 7 天冷却期；不能使用保留名或与现有居民重名。';
  }
}

/** @param {{ has_token: boolean; created_at_ms: number | null }} meta */
function renderTokenMeta(meta) {
  const statusEl = byId('token-status-text');
  const issueBtn = byId('token-issue-btn');
  const revokeBtn = byId('token-revoke-btn');
  if (meta.has_token) {
    statusEl.textContent = `当前已有一把生效中的只读令牌（创建于 ${fmtTime(meta.created_at_ms)}）。`;
    issueBtn.textContent = '轮换只读令牌（作废旧令牌）';
    revokeBtn.hidden = false;
  } else {
    statusEl.textContent = '当前尚未生成只读令牌。';
    issueBtn.textContent = '生成只读令牌';
    revokeBtn.hidden = true;
  }
}

/** @param {NotifyItem[]} items */
function renderNotifications(items) {
  const box = byId('notify-list');
  if (items.length === 0) {
    renderEmpty(box, '暂无值得提醒的新动态。');
    return;
  }
  clearEl(box);
  const ul = makeEl('ul', 'entry-list');
  for (const n of items) {
    const li = makeEl('li', 'entry-item');
    const head = makeEl('div', 'entry-head');
    head.appendChild(withCode(makeEl('span', 'badge', n.display_kind || '其他动态'), n.kind));
    head.appendChild(makeEl('span', 'entry-meta', fmtTime(n.at_ms)));
    li.appendChild(head);
    li.appendChild(makeEl('div', '', n.summary));
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

/** 隐藏并清空一次性 MCP 密钥展示卡片中的全部明文。 */
function hideIssuedKeyCard() {
  const card = maybeById('issued-key-once-card');
  if (!card) return;
  card.hidden = true;
  for (const id of [
    'issued-key-value',
    'issued-key-meta',
    'issued-key-endpoint',
    'snippet-claude',
    'snippet-cursor',
    'snippet-openai',
    'snippet-sdk',
    'snippet-check',
  ]) {
    const el = maybeById(id);
    if (el) el.textContent = '';
  }
}

/**
 * 展示一次性签发或重置后的 bot 密钥与客户端配置片段。
 * @param {Record<string, any>} data
 * @param {string} title
 */
function showIssuedKeyCard(data, title) {
  const card = maybeById('issued-key-once-card');
  if (!card) return;
  byId('issued-key-heading').textContent = title;
  byId('issued-key-warn').textContent = String(data.note || '请马上保存，关掉就看不到了！');
  byId('issued-key-value').textContent = String(data.key || '');
  const bot = data.bot || {};
  byId('issued-key-meta').textContent = `bot：${bot.name || ''}（身份编号 ${bot.identity_id || ''} · 权限范围 ${bot.scope || 'city'}）`;
  const endpointText = data.mcp_url
    ? `MCP 地址（Streamable HTTP）：${data.mcp_url}`
    : `MCP 入口路径：${data.mcp_endpoint || '/mcp'}（请向管理员确认公网主机地址）`;
  byId('issued-key-endpoint').textContent = endpointText;
  const snippets = data.snippets || {};
  byId('snippet-claude').textContent = String(snippets.claudeCode || '');
  byId('snippet-cursor').textContent = String(snippets.cursor || '');
  byId('snippet-openai').textContent = String(snippets.openaiAgents || '');
  byId('snippet-sdk').textContent = String(snippets.mcpSdk || '');
  byId('snippet-check').textContent = String(snippets.checkCmd || '');
  card.hidden = false;
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** @type {(() => void) | undefined} */
let closeHome;
let homeGeneration = 0;
function showLoginView() {
  homeGeneration++;
  closeHome?.();
  state.authMode = 'none';
  state.selectedBotId = null;
  state.confirmingResetBotId = null;
  state.confirmingDelete = false;
  state.notifyCursor = null;
  state.quotaFull = false;
  state.notifyUnavailable.clear();
  byId('login-section').hidden = false;
  byId('dashboard-section').hidden = true;
  const acctSec = maybeById('account-section');
  if (acctSec) {
    acctSec.hidden = true;
    byId('email-hint').textContent = '';
    byId('bind-back').click();
    /** @type {HTMLFormElement} */ (byId('bind-start')).reset();
  }
  byId('header-identity-badge').hidden = true;
  byId('refresh-btn').hidden = true;
  byId('logout-btn').hidden = true;
  byId('token-once-box').hidden = true;
  byId('token-once-value').textContent = '';
  const reportSec = maybeById('report-section');
  if (reportSec) reportSec.hidden = true;
  const manageSec = maybeById('manage-section');
  if (manageSec) manageSec.hidden = true;
  const inboxSec = maybeById('inbox-section');
  if (inboxSec) {
    inboxSec.classList.add('hidden');
    inboxSec.hidden = true;
  }
  const inboxList = maybeById('inbox-list');
  if (inboxList) clearEl(inboxList);
  hideIssuedKeyCard();
}

async function loadNotify(useCursor = false) {
  const box = byId('notify-list');
  const refresh = byId('notify-refresh-btn');
  const base = currentBotApiBase();
  refresh.hidden = state.notifyUnavailable.has(base);
  if (refresh.hidden) {
    renderEmpty(box, SERVICE_CLOSED);
    return;
  }
  const qs = useCursor && state.notifyCursor ? `?cursor=${encodeURIComponent(state.notifyCursor)}` : '';
  const res = await apiJson(`${base}/notify${qs}`);
  if (base !== currentBotApiBase()) return;
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return;
    }
    if (res.data.unavailable) {
      state.notifyUnavailable.add(base);
      refresh.hidden = true;
    }
    renderEmpty(box, String(res.data.message || '读取动态失败。'));
    return;
  }
  if (typeof res.data.cursor === 'string') state.notifyCursor = res.data.cursor;
  const items = /** @type {NotifyItem[]} */ (Array.isArray(res.data.notifications) ? res.data.notifications : []);
  if (!useCursor || items.length > 0) {
    renderNotifications(items);
  } else {
    showStatus('暂无更多新动态。');
  }
}

async function loadDashboard() {
  showError('');
  const isAccountBot = state.authMode === 'account' && Boolean(state.selectedBotId);
  const res = await apiJson(`${currentBotApiBase()}/view`);
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return false;
    }
    showError(String(res.data.message || '读取主人页失败。'));
    return false;
  }
  byId('token-once-box').hidden = true;
  byId('token-once-value').textContent = '';
  renderDashboard(res.data, isAccountBot);
  clearEl(byId('notify-list'));
  await loadNotify(false);
  return true;
}

/**
 * 渲染主人账号总览面板（我的 bot 列表、名额、历史徽章、强制改密状态）。
 * @param {Record<string, any>} data
 */
function renderAccountOverview(data) {
  homeGeneration++;
  closeHome?.();
  const acctSec = maybeById('account-section');
  if (!acctSec) return;
  byId('login-section').hidden = true;
  acctSec.hidden = false;
  byId('refresh-btn').hidden = false;
  byId('logout-btn').hidden = false;

  const account = data.account || {};
  const quota = data.quota || {};
  const referrals = data.referrals || {};
  const bots = /** @type {AccountBotSummary[]} */ (Array.isArray(data.bots) ? data.bots : []);

  const badge = byId('header-identity-badge');
  badge.textContent = `账号：${account.username || ''}`;
  badge.hidden = false;

  const mustChange = Boolean(account.must_change_password);
  const needsEmail = !account.email_verified;
  byId('email-card').hidden = !needsEmail && mustChange;
  byId('email-heading').textContent = needsEmail ? '请先验证邮箱' : '更换邮箱';
  byId('email-hint').textContent = needsEmail
    ? '老账号需要先绑定邮箱，之后可用邮箱登录和找回密码。'
    : '当前邮箱：' + account.email + '。更换成功后会通知原邮箱。';
  byId('force-password-card').hidden = needsEmail || !mustChange;
  byId('account-main-body').hidden = needsEmail || mustChange;
  if (needsEmail || mustChange) {
    hideIssuedKeyCard();
    byId('dashboard-section').hidden = true;
    state.selectedBotId = null;
    return;
  }

  const botCount = Number(quota.bot_count ?? bots.length);
  const maxBots = Number(quota.max_bots ?? 3);
  byId('account-bot-quota-badge').textContent = `${botCount} / ${maxBots}`;
  byId('account-quota-hint').textContent =
    `今日已新领 ${Number(quota.issued_today ?? 0)} / ${Number(quota.max_daily_issues ?? 3)} 只 · 今日全服新建身份 ${Number(quota.global_new_identities_today ?? 0)} / ${Number(quota.global_daily_new_identity_limit ?? 10)} 个`;

  const issueBtn = /** @type {HTMLButtonElement} */ (byId('issue-bot-submit-btn'));
  const claimBtn = /** @type {HTMLButtonElement} */ (byId('claim-bot-submit-btn'));
  const quotaFull = botCount >= maxBots;
  state.quotaFull = quotaFull;
  issueBtn.disabled = quotaFull;
  claimBtn.disabled = quotaFull;

  // 我的 bot 列表
  const listBox = byId('account-bots-list');
  if (bots.length === 0) {
    renderEmpty(listBox, '名下还没有 bot。你可以在下方领一只新 bot，或认领已有的外来 bot。');
  } else {
    clearEl(listBox);
    const ul = makeEl('ul', 'entry-list');
    for (const bot of bots) {
      const li = makeEl('li', 'entry-item bot-row');
      const head = makeEl('div', 'entry-head');
      const titleGroup = makeEl('div', 'bot-title-group');
      titleGroup.appendChild(makeEl('strong', '', bot.name || bot.identity_id));
      titleGroup.appendChild(makeEl('span', 'badge badge-muted', bot.source === 'claimed' ? '已认领' : '自助领取'));
      const presenceCls = !bot.entered ? 'badge badge-muted' : bot.in_city || bot.in_transit ? 'badge badge-ok' : 'badge badge-muted';
      const presenceText = !bot.entered ? '尚未入城' : bot.in_transit ? '在途中' : bot.in_city ? '在城' : '不在城';
      titleGroup.appendChild(makeEl('span', presenceCls, presenceText));
      if (bot.management) {
        if (bot.management.lifecycle_status === 'deleted') {
          titleGroup.appendChild(makeEl('span', 'badge badge-err', '已注销'));
        } else if (bot.management.lifecycle_status === 'pending_deletion') {
          titleGroup.appendChild(makeEl('span', 'badge badge-err', '注销冷静期'));
        } else if (bot.management.paused) {
          titleGroup.appendChild(makeEl('span', 'badge badge-err', '已暂停'));
        }
      }
      if (!bot.key_active) {
        titleGroup.appendChild(makeEl('span', 'badge badge-err', '密钥已失效'));
      }
      head.appendChild(titleGroup);
      head.appendChild(makeEl('span', 'entry-meta', `${bot.identity_id} · 绑定于 ${fmtTime(bot.bound_at_ms)}`));
      li.appendChild(head);

      li.appendChild(makeEl('div', 'bot-status-line', bot.status_line || ''));

      const actions = makeEl('div', 'form-actions');
      if (data.home_enabled && bot.entered && bot.key_active && bot.management?.lifecycle_status !== 'deleted') {
        const enter = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-primary btn-sm', '进家看看'));
        enter.type = 'button';
        enter.addEventListener('click', async () => {
          const generation = ++homeGeneration;
          enter.disabled = true;
          try {
            const { openHome } = await import('./home.js');
            if (generation !== homeGeneration) return;
            closeHome?.();
            closeHome = openHome(bot.identity_id, () => {
              closeHome = undefined;
              enter.focus();
            }, fmtTime);
          } catch {
            showError('暂时打不开家，请刷新后重试。');
          } finally {
            enter.disabled = false;
          }
        });
        actions.appendChild(enter);
      }
      const viewBtn = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-primary btn-sm', '查看只读视图'));
      viewBtn.type = 'button';
      viewBtn.addEventListener('click', async () => {
        state.selectedBotId = bot.identity_id;
        state.notifyCursor = null;
        state.confirmingDelete = false;
        showStatus(`正在加载 ${bot.name} 的只读视图…`);
        await loadDashboard();
        showStatus('');
        byId('dashboard-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      actions.appendChild(viewBtn);

      if (data.manage_enabled && bot.entered) {
        const manageBtn = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-secondary btn-sm', '管理'));
        manageBtn.type = 'button';
        manageBtn.addEventListener('click', async () => {
          state.selectedBotId = bot.identity_id;
          state.notifyCursor = null;
          state.confirmingDelete = false;
          showStatus(`正在打开 ${bot.name} 的管理面板…`);
          await loadDashboard();
          showStatus('');
          const manageEl = maybeById('manage-section');
          if (manageEl && !manageEl.hidden) {
            manageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else {
            byId('dashboard-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        actions.appendChild(manageBtn);
      }

      const resetBtn = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-danger btn-sm', '重置密钥'));
      resetBtn.type = 'button';
      if (bot.management && bot.management.lifecycle_status === 'deleted') {
        resetBtn.disabled = true;
      }
      resetBtn.addEventListener('click', () => {
        state.confirmingResetBotId = state.confirmingResetBotId === bot.identity_id ? null : bot.identity_id;
        renderAccountOverview(data);
      });
      actions.appendChild(resetBtn);
      li.appendChild(actions);

      // 二次确认条（重置密钥）
      if (state.confirmingResetBotId === bot.identity_id) {
        const confirmBox = makeEl('div', 'notice-box reset-confirm-box');
        confirmBox.appendChild(
          makeEl(
            'p',
            'token-once-warn',
            `确认重置「${bot.name}」（${bot.identity_id}）的 MCP 密钥？旧密钥以及该 bot 的密钥直登会话和只读令牌会立即失效，你的账号会话不受影响。`,
          ),
        );
        const confirmActions = makeEl('div', 'form-actions');
        const okBtn = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-danger btn-sm', '确认立即重置'));
        okBtn.type = 'button';
        okBtn.addEventListener('click', async () => {
          okBtn.disabled = true;
          showError('');
          showStatus('');
          try {
            const res = await apiJson(`/city/api/owner/account/bots/${encodeURIComponent(bot.identity_id)}/reset-key`, {
              method: 'POST',
              body: '{}',
            });
            if (!res.ok) {
              if (res.status === 401) {
                showLoginView();
                return;
              }
              showError(String(res.data.message || '重置密钥失败。'));
              return;
            }
            state.confirmingResetBotId = null;
            showIssuedKeyCard(res.data, `「${bot.name}」的新密钥已生成（仅显示一次）`);
            showStatus('密钥已重置，请立即复制保存新密钥。');
            await loadAccountOverview();
            if (state.selectedBotId === bot.identity_id) {
              await loadDashboard();
            }
          } finally {
            okBtn.disabled = false;
          }
        });
        const cancelBtn = /** @type {HTMLButtonElement} */ (makeEl('button', 'btn btn-secondary btn-sm', '取消'));
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => {
          state.confirmingResetBotId = null;
          renderAccountOverview(data);
        });
        confirmActions.appendChild(okBtn);
        confirmActions.appendChild(cancelBtn);
        confirmBox.appendChild(confirmActions);
        li.appendChild(confirmBox);
      }

      ul.appendChild(li);
    }
    listBox.appendChild(ul);
  }

  const badgesBox = byId('referral-badges-box');
  clearEl(badgesBox);
  const badges = /** @type {AccountBadge[]} */ (Array.isArray(referrals.badges) ? referrals.badges : []);
  if (badges.length === 0) {
    badgesBox.appendChild(makeEl('span', 'field-hint', '暂未获得徽章。'));
  } else {
    for (const b of badges) {
      badgesBox.appendChild(makeEl('span', 'badge badge-ok', `徽章：${b.title}`));
    }
  }
}

async function loadAccountOverview() {
  showError('');
  const res = await apiJson('/city/api/owner/account/me');
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return false;
    }
    if (res.data.unavailable) {
      showLoginView();
      showStatus(SERVICE_CLOSED);
      return false;
    }
    showError(String(res.data.message || '读取主人账号信息失败。'));
    return false;
  }
  renderAccountOverview(res.data);
  return true;
}

/**
 * 切换三入口标签页（账号登录 / 注册新账号 / 密钥直登）。
 * @param {'account-login' | 'account-register' | 'key-login'} active
 */
function activateEntryTab(active) {
  const defs = /** @type {const} */ ([
    { id: 'account-login', tab: 'tab-account-login', panel: 'panel-account-login' },
    { id: 'account-register', tab: 'tab-account-register', panel: 'panel-account-register' },
    { id: 'key-login', tab: 'tab-key-login', panel: 'panel-key-login' },
  ]);
  for (const d of defs) {
    const tabEl = maybeById(d.tab);
    const panelEl = maybeById(d.panel);
    const on = d.id === active;
    if (tabEl) {
      tabEl.classList.toggle('is-active', on);
      tabEl.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    if (panelEl) {
      panelEl.hidden = !on;
    }
  }
  showError('');
  showStatus('');
}

function bindAccountUiHandlers() {
  const tabLogin = maybeById('tab-account-login');
  const tabRegister = maybeById('tab-account-register');
  const tabKey = maybeById('tab-key-login');
  tabLogin?.addEventListener('click', () => activateEntryTab('account-login'));
  tabRegister?.addEventListener('click', () => activateEntryTab('account-register'));
  tabKey?.addEventListener('click', () => activateEntryTab('key-login'));

  // 账号登录
  const acctLoginForm = /** @type {HTMLFormElement | null} */ (maybeById('account-login-form'));
  acctLoginForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    showStatus('');
    const userInput = /** @type {HTMLInputElement} */ (byId('acct-login-username'));
    const passInput = /** @type {HTMLInputElement} */ (byId('acct-login-password'));
    const submitBtn = /** @type {HTMLButtonElement} */ (byId('acct-login-submit-btn'));
    const username = userInput.value.trim();
    const password = passInput.value;
    passInput.value = '';
    if (!username || !password) {
      showError('请输入邮箱或用户名和密码。');
      return;
    }
    submitBtn.disabled = true;
    try {
      const res = await apiJson('/city/api/owner/account/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        showError(String(res.data.message || '登录失败。'));
        return;
      }
      state.authMode = 'account';
      state.selectedBotId = null;
      byId('dashboard-section').hidden = true;
      await loadAccountOverview();
      showStatus('');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // 注册、找回密码、补绑和换绑共用两步表单；密码和验证码只提交一次。
  byId('forgot').addEventListener('click', () => {
    byId('account-login-form').hidden = true;
    byId('forgot-panel').hidden = false;
    byId('reset-email').focus();
  });
  byId('back-login').addEventListener('click', () => {
    byId('forgot-panel').hidden = true;
    byId('account-login-form').hidden = false;
    byId('reset-back').click();
  });

  /** @param {string} id */
  const input = (id) => /** @type {HTMLInputElement} */ (byId(id));

  /** @param {string} key @param {string} path */
  function bindVerification(key, path) {
    const start = /** @type {HTMLFormElement} */ (byId(key === 'reg' ? 'account-register-form' : key + '-start'));
    const verify = /** @type {HTMLFormElement} */ (byId(key + '-verify'));
    const target = byId(key + '-target');
    const code = input(key + '-code');
    const back = () => {
      verify.reset();
      verify.hidden = true;
      target.textContent = '';
      start.hidden = false;
      showError('');
      showStatus('');
    };
    byId(key + '-back').addEventListener('click', back);

    /** @param {string} suffix @param {Record<string, string>} payload */
    async function submit(suffix, payload) {
      showError('');
      showStatus('');
      const buttons = [...start.querySelectorAll('button'), ...verify.querySelectorAll('button')];
      buttons.forEach((button) => { button.disabled = true; });
      try {
        const result = await apiJson('/city/api/owner/account/' + path + suffix, {
          method: 'POST', body: JSON.stringify(payload),
        });
        if (!result.ok) {
          if (result.status === 401) showLoginView();
          showError(String(result.data.message || '操作失败，请稍后再试。'));
          return false;
        }
        showStatus(String(result.data.message || ''));
        return true;
      } catch {
        showError('连接失败，请检查网络后重试。');
        return false;
      } finally {
        buttons.forEach((button) => { button.disabled = false; });
      }
    }

    start.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = input(key + '-email').value.trim();
      /** @type {Record<string, string>} */
      const data = { email };
      if (key === 'reg') {
        data.username = input('acct-reg-username').value;
        data.password = input('acct-reg-password').value;
        data.confirm_password = input('acct-reg-confirm').value;
        input('acct-reg-password').value = input('acct-reg-confirm').value = '';
      }
      if (!(await submit('', data))) return;
      target.textContent = email;
      start.hidden = true;
      verify.hidden = false;
      code.focus();
    });
    byId(key + '-resend').addEventListener('click', async () => {
      code.value = '';
      await submit(key === 'reg' ? '/resend' : '', { email: target.textContent || '' });
      code.focus();
    });
    verify.addEventListener('submit', async (event) => {
      event.preventDefault();
      /** @type {Record<string, string>} */
      const data = { email: target.textContent || '', code: code.value };
      if (key === 'reset') {
        if (input('reset-password').value !== input('reset-confirm').value) {
          showError('两次输入的新密码不一致。');
          return;
        }
        data.new_password = input('reset-password').value;
      }
      verify.reset();
      if (!(await submit('/verify', data))) return;
      back();
      start.reset();
      if (key === 'reset') {
        byId('back-login').click();
        input('acct-login-username').value = data.email;
        showStatus('密码已重置，请重新登录。');
        return;
      }
      state.authMode = 'account';
      if (key === 'reg') {
        state.selectedBotId = null;
        byId('dashboard-section').hidden = true;
      }
      if (await loadAccountOverview()) showStatus(key === 'reg' ? '注册成功，欢迎来到晴空都主人页。' : '邮箱已验证。');
    });
  }

  bindVerification('reg', 'register');
  bindVerification('reset', 'reset');
  bindVerification('bind', 'email');

  // 领一只新 bot
  const issueBotForm = /** @type {HTMLFormElement | null} */ (maybeById('issue-bot-form'));
  issueBotForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    showStatus('');
    const nameInput = /** @type {HTMLInputElement} */ (byId('issue-bot-name'));
    const bioInput = /** @type {HTMLInputElement} */ (byId('issue-bot-bio'));
    const submitBtn = /** @type {HTMLButtonElement} */ (byId('issue-bot-submit-btn'));
    const name = nameInput.value.trim();
    const bio = bioInput.value.trim();
    if (!name) {
      showError('请填写 bot 的名字（2–20 个字）。');
      return;
    }
    submitBtn.disabled = true;
    try {
      const res = await apiJson('/city/api/owner/account/bots', {
        method: 'POST',
        body: JSON.stringify({ name, ...(bio ? { bio } : {}) }),
      });
      if (!res.ok) {
        if (res.status === 401) {
          showLoginView();
          return;
        }
        showError(String(res.data.message || '领取新 bot 失败。'));
        return;
      }
      nameInput.value = '';
      bioInput.value = '';
      showIssuedKeyCard(res.data, '新 bot 密钥已生成（仅显示一次）');
      showStatus('已领取新 bot，请马上复制保存密钥！');
      await loadAccountOverview();
    } finally {
      // 领满 3 只后保持按钮禁用，不被 finally 误恢复
      submitBtn.disabled = state.quotaFull;
    }
  });

  // 认领已有 bot
  const claimBotForm = /** @type {HTMLFormElement | null} */ (maybeById('claim-bot-form'));
  claimBotForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    showStatus('');
    const keyInput = /** @type {HTMLInputElement} */ (byId('claim-bot-key'));
    const submitBtn = /** @type {HTMLButtonElement} */ (byId('claim-bot-submit-btn'));
    const key = keyInput.value.trim();
    keyInput.value = '';
    if (!key) {
      showError('请粘贴要认领的外来 bot MCP 密钥。');
      return;
    }
    submitBtn.disabled = true;
    try {
      const res = await apiJson('/city/api/owner/account/bots/claim', {
        method: 'POST',
        body: JSON.stringify({ key }),
      });
      if (!res.ok) {
        if (res.status === 401 && res.data.reason === 'owner_session_expired') {
          showLoginView();
          return;
        }
        showError(String(res.data.message || '认领失败。'));
        return;
      }
      await loadAccountOverview();
      showStatus(`已成功认领「${res.data.bot?.name || ''}」。`);
    } finally {
      // 认领满 3 只后保持按钮禁用，不被 finally 误恢复
      submitBtn.disabled = state.quotaFull;
    }
  });

  // 改密码（常规与强制改密共用同一后端接口）
  /**
   * @param {string} formId
   * @param {string} oldId
   * @param {string} newId
   * @param {string} confirmId
   * @param {string} btnId
   */
  const wirePasswordForm = (formId, oldId, newId, confirmId, btnId) => {
    const form = /** @type {HTMLFormElement | null} */ (maybeById(formId));
    form?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      showError('');
      showStatus('');
      const oldInput = /** @type {HTMLInputElement} */ (byId(oldId));
      const newInput = /** @type {HTMLInputElement} */ (byId(newId));
      const confirmInput = /** @type {HTMLInputElement} */ (byId(confirmId));
      const submitBtn = /** @type {HTMLButtonElement} */ (byId(btnId));
      const oldPassword = oldInput.value;
      const newPassword = newInput.value;
      const confirmPassword = confirmInput.value;
      oldInput.value = '';
      newInput.value = '';
      confirmInput.value = '';
      if (!oldPassword || !newPassword || !confirmPassword) {
        showError('请填写当前密码、新密码和确认密码。');
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await apiJson('/city/api/owner/account/password', {
          method: 'POST',
          body: JSON.stringify({
            old_password: oldPassword,
            new_password: newPassword,
            confirm_password: confirmPassword,
          }),
        });
        if (!res.ok) {
          if (res.status === 401 && res.data.reason === 'owner_session_expired') {
            showLoginView();
            return;
          }
          showError(String(res.data.message || '修改密码失败。'));
          return;
        }
        await loadAccountOverview();
        showStatus('密码已更新，本账号在其他设备上的登录会话已全部失效。');
      } finally {
        submitBtn.disabled = false;
      }
    });
  };
  wirePasswordForm('change-password-form', 'cp-old-password', 'cp-new-password', 'cp-confirm-password', 'cp-submit-btn');
  wirePasswordForm(
    'force-password-form',
    'force-old-password',
    'force-new-password',
    'force-confirm-password',
    'force-password-submit-btn',
  );

  // 复制 / 关闭一次性密钥卡片
  maybeById('issued-key-copy-btn')?.addEventListener('click', async () => {
    const val = byId('issued-key-value').textContent || '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      showStatus('已复制 MCP 密钥。');
    } catch {
      showError('浏览器不允许自动复制，请手动选中复制。');
    }
  });
  maybeById('issued-key-dismiss-btn')?.addEventListener('click', () => {
    hideIssuedKeyCard();
  });

  // 返回我的 bot 列表
  maybeById('back-to-account-btn')?.addEventListener('click', () => {
    state.selectedBotId = null;
    state.notifyCursor = null;
    byId('dashboard-section').hidden = true;
    byId('token-once-box').hidden = true;
    byId('token-once-value').textContent = '';
    byId('account-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

async function init() {
  state.hasAccountUi = Boolean(maybeById('account-section'));
  if (state.hasAccountUi) {
    bindAccountUiHandlers();
  }
  bindManageUiHandlers();

  const loginForm = /** @type {HTMLFormElement} */ (byId('login-form'));
  const keyInput = /** @type {HTMLInputElement} */ (byId('key-input'));
  const loginBtn = /** @type {HTMLButtonElement} */ (byId('login-submit-btn'));

  loginForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    showStatus('');
    const key = keyInput.value.trim();
    // 提交时立即清空输入框，不在 DOM 中留存明文密钥
    keyInput.value = '';
    if (!key) {
      showError('请先粘贴 bot 的 MCP 密钥。');
      return;
    }
    loginBtn.disabled = true;
    try {
      const res = await apiJson('/city/api/owner/login', {
        method: 'POST',
        body: JSON.stringify({ key }),
      });
      if (!res.ok) {
        showError(String(res.data.message || '登录失败，请检查密钥。'));
        return;
      }
      state.authMode = 'key';
      state.selectedBotId = null;
      const acctSec = maybeById('account-section');
      if (acctSec) {
    acctSec.hidden = true;
    byId('email-hint').textContent = '';
    byId('bind-back').click();
    /** @type {HTMLFormElement} */ (byId('bind-start')).reset();
  }
      showStatus('已登录，正在加载你的 bot 状态…');
      await loadDashboard();
      showStatus('');
    } finally {
      loginBtn.disabled = false;
    }
  });

  byId('refresh-btn').addEventListener('click', async () => {
    showStatus('正在刷新…');
    let ok = false;
    if (state.authMode === 'account') {
      ok = await loadAccountOverview();
      if (ok && state.selectedBotId) ok = await loadDashboard();
    } else {
      ok = await loadDashboard();
    }
    if (ok) showStatus('已刷新。');
    else showStatus('');
  });

  byId('notify-refresh-btn').addEventListener('click', async () => {
    showError('');
    await loadNotify(false);
  });

  byId('logout-btn').addEventListener('click', async () => {
    showError('');
    const res = await apiJson('/city/api/owner/logout', { method: 'POST', body: '{}' });
    if (!res.ok && res.status !== 401) {
      showError(String(res.data.message || '退出登录失败。'));
      return;
    }
    showLoginView();
    showStatus('已退出登录。');
  });

  byId('token-issue-btn').addEventListener('click', async () => {
    showError('');
    showStatus('');
    const res = await apiJson(`${currentBotApiBase()}/token`, { method: 'POST', body: '{}' });
    if (!res.ok) {
      if (res.status === 401) {
        showLoginView();
        return;
      }
      showError(String(res.data.message || '生成令牌失败。'));
      return;
    }
    byId('token-once-value').textContent = String(res.data.token || '');
    byId('token-once-box').hidden = false;
    renderTokenMeta({ has_token: true, created_at_ms: Number(res.data.created_at_ms || Date.now()) });
    showStatus(res.data.rotated ? '已轮换只读令牌，旧令牌已立即失效。' : '已生成只读令牌，请立即复制保存。');
  });

  byId('token-copy-btn').addEventListener('click', async () => {
    const val = byId('token-once-value').textContent || '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      showStatus('已复制只读令牌。');
    } catch {
      showError('浏览器不允许自动复制，请手动选中复制。');
    }
  });

  byId('token-revoke-btn').addEventListener('click', async () => {
    showError('');
    showStatus('');
    const res = await apiJson(`${currentBotApiBase()}/token`, { method: 'DELETE' });
    if (!res.ok) {
      if (res.status === 401) {
        showLoginView();
        return;
      }
      showError(String(res.data.message || '作废令牌失败。'));
      return;
    }
    byId('token-once-box').hidden = true;
    byId('token-once-value').textContent = '';
    renderTokenMeta({ has_token: false, created_at_ms: null });
    showStatus('只读令牌已作废。');
  });

  const reportForm = /** @type {HTMLFormElement | null} */ (maybeById('report-form'));
  const reportBtn = /** @type {HTMLButtonElement | null} */ (maybeById('report-submit-btn'));
  if (reportForm && reportBtn) {
    reportForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      showError('');
      showStatus('');
      if (maybeById('report-section')?.hidden) return;
      const targetKind = /** @type {HTMLSelectElement} */ (byId('report-target-kind')).value;
      const targetId = /** @type {HTMLInputElement} */ (byId('report-target-id')).value.trim();
      const reasonCode = /** @type {HTMLSelectElement} */ (byId('report-reason-code')).value;
      const reasonText = /** @type {HTMLInputElement} */ (byId('report-reason-text')).value.trim();
      if (!targetId) {
        showError('请填写要举报的目标编号。');
        return;
      }
      reportBtn.disabled = true;
      try {
        const res = await apiJson('/city/api/owner/cases', {
          method: 'POST',
          body: JSON.stringify({
            target_kind: targetKind,
            target_id: targetId,
            reason_code: reasonCode,
            ...(reasonText ? { reason_text: reasonText } : {}),
          }),
        });
        if (!res.ok) {
          if (res.status === 401) {
            showLoginView();
            return;
          }
          if (res.data.unavailable) {
            byId('report-section').hidden = true;
            showStatus(SERVICE_CLOSED);
            return;
          }
          showError(String(res.data.message || '提交举报失败。'));
          return;
        }
        /** @type {HTMLInputElement} */ (byId('report-reason-text')).value = '';
        showStatus(String(res.data.message || `已提交举报，案件编号 ${res.data.case_id || ''}`));
      } finally {
        reportBtn.disabled = false;
      }
    });
  }

  const sess = await apiJson('/city/api/owner/session');
  if (sess.ok && sess.data.logged_in) {
    if (sess.data.auth_mode === 'account' && sess.data.accounts_enabled && state.hasAccountUi) {
      state.authMode = 'account';
      await loadAccountOverview();
    } else {
      state.authMode = 'key';
      await loadDashboard();
    }
  } else {
    showLoginView();
    if (!sess.ok && sess.status !== 401) showError(String(sess.data.message || '读取登录状态失败。'));
  }
}

function bindManageUiHandlers() {
  const manageSec = maybeById('manage-section');
  if (!manageSec) return;

  /**
   * @param {string} suffix
   * @param {Record<string, unknown>} payload
   * @param {string} okMsg
   * @param {HTMLButtonElement} [btn]
   */
  async function runManagePost(suffix, payload, okMsg, btn) {
    if (manageSec?.hidden) return false;
    showError('');
    showStatus('');
    if (btn) btn.disabled = true;
    try {
      const res = await apiJson(`${currentBotApiBase()}/manage/${suffix}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        if (res.status === 401) {
          showLoginView();
          return false;
        }
        if (res.data.unavailable) {
          byId('manage-section').hidden = true;
          showStatus(SERVICE_CLOSED);
          return false;
        }
        showError(String(res.data.message || '管理操作失败。'));
        return false;
      }
      state.confirmingDelete = false;
      if (state.authMode === 'account') {
        await loadAccountOverview();
      }
      await loadDashboard();
      showStatus(okMsg);
      return true;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  const pauseBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-pause-btn'));
  pauseBtn?.addEventListener('click', () => {
    void runManagePost('pause', {}, '已暂停这只 bot 在晴空都的行动。', pauseBtn);
  });

  const resumeBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-resume-btn'));
  resumeBtn?.addEventListener('click', () => {
    void runManagePost('resume', {}, '已恢复这只 bot 在晴空都的行动。', resumeBtn);
  });

  const renameForm = /** @type {HTMLFormElement | null} */ (maybeById('manage-rename-form'));
  const renameBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-rename-submit-btn'));
  renameForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const input = /** @type {HTMLInputElement} */ (byId('manage-rename-input'));
    const name = input.value.trim();
    if (!name) {
      showError('请输入新的居民名字（2–16 个字）。');
      return;
    }
    const ok = await runManagePost('rename', { name }, `已改名为「${name}」。`, renameBtn || undefined);
    if (ok) input.value = '';
  });

  const delStartBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-delete-start-btn'));
  const delConfirmBox = maybeById('manage-delete-confirm-box');
  delStartBtn?.addEventListener('click', () => {
    state.confirmingDelete = !state.confirmingDelete;
    if (delConfirmBox) delConfirmBox.hidden = !state.confirmingDelete;
  });

  const delConfirmCancelBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-delete-confirm-cancel-btn'));
  delConfirmCancelBtn?.addEventListener('click', () => {
    state.confirmingDelete = false;
    if (delConfirmBox) delConfirmBox.hidden = true;
  });

  const delConfirmBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-delete-confirm-btn'));
  delConfirmBtn?.addEventListener('click', () => {
    void runManagePost('delete', {}, '已提交注销申请，进入 7 天冷静期暂停（期间可随时撤销）。', delConfirmBtn);
  });

  const delCancelBtn = /** @type {HTMLButtonElement | null} */ (maybeById('manage-delete-cancel-btn'));
  delCancelBtn?.addEventListener('click', () => {
    void runManagePost('delete/cancel', {}, '已撤销注销申请，居民已恢复正常状态。', delCancelBtn);
  });
}

void init();
