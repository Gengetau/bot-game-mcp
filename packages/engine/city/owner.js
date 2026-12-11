// @ts-check
/**
 * 晴空都主人页前端脚本（/city/owner）：
 *  - 所有不可信文本一律经 textContent / createTextNode 渲染，零 HTML 拼接（防 XSS）；
 *  - 只调用 /city/api/owner/* 接口，提交后立刻清空密钥输入框；
 *  - 只读令牌仅在生成/轮换时展示一次，不写入 localStorage / sessionStorage / URL。
 */
export {};

/**
 * @typedef {{ id: string; name: string }} NameRef
 * @typedef {{
 *   entry_id: number;
 *   kind: string;
 *   label: string;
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
 * }} StampItem
 * @typedef {{
 *   id: string;
 *   kind: string;
 *   at_ms: number;
 *   summary: string;
 *   untrusted?: boolean;
 * }} NotifyItem
 */

/** @type {{ notifyCursor: string | null }} */
const state = {
  notifyCursor: null,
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

/** @param {number | null | undefined} ms */
function fmtTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  // 统一展示 JST（UTC+9）方便与晴空都时间对照
  const jst = new Date(d.getTime() + 9 * 3600_000);
  return `${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}`;
}

/** @param {number} n */
function fmtYen(n) {
  return `¥${Number(n || 0).toLocaleString('en-US')}`;
}

/**
 * @param {string} msg
 */
function showError(msg) {
  const banner = byId('error-banner');
  banner.textContent = msg;
  banner.hidden = !msg;
}

/**
 * @param {string} msg
 */
function showStatus(msg) {
  const banner = byId('status-banner');
  banner.textContent = msg;
  banner.hidden = !msg;
}

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<{ ok: boolean; status: number; data: Record<string, any> }>}
 */
async function apiJson(path, init = {}) {
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { ...headers, ...(init.headers ? /** @type {Record<string, string>} */ (init.headers) : {}) },
  });
  let data = /** @type {Record<string, any>} */ ({});
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * @param {HTMLElement} container
 * @param {string} emptyText
 */
function renderEmpty(container, emptyText) {
  clearEl(container);
  container.appendChild(makeEl('p', 'muted', emptyText));
}

/**
 * @param {string} kind
 * @param {string} targetId
 */
function prefillReportForm(kind, targetId) {
  const sec = byId('report-section');
  sec.hidden = false;
  /** @type {HTMLSelectElement} */ (byId('report-target-kind')).value = kind;
  /** @type {HTMLInputElement} */ (byId('report-target-id')).value = targetId;
  byId('report-reason-text').focus();
}

/**
 * @param {Record<string, any>} view
 */
function renderDashboard(view) {
  const lawEnabled = Boolean(view.law_enabled && view.entered);
  byId('report-section').hidden = !lawEnabled;
  byId('login-section').hidden = true;
  byId('dashboard-section').hidden = false;
  byId('refresh-btn').hidden = false;
  byId('logout-btn').hidden = false;

  const identity = view.identity || { id: '', name: '' };
  const resident = view.resident || null;
  const clockEl = byId('header-clock');
  clockEl.textContent = `晴空都时间 ${view.local_time || '--:--'}（${view.timezone || 'JST'}）`;

  const badge = byId('header-identity-badge');
  badge.textContent = resident ? `${resident.name}（${identity.id}）` : `${identity.name}（${identity.id}）`;
  badge.hidden = false;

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
    notEnteredEl.textContent = '这位 bot 还没有首次调用 enter_world 进城；进城后这里会自动展示位置、钱包、物品与活动。你现在就可以先生成只读令牌。';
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
      const fromLabel = loc.trip.from_name || loc.trip.from || '起点';
      const toLabel = loc.trip.to_name || loc.trip.to || '目的地';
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
    if (resident && resident.last_seen_at_ms) {
      locDetail.appendChild(makeEl('span', '', `最近活跃：${fmtTime(resident.last_seen_at_ms)}`));
    }
  }

  // 活动
  const runBox = byId('running-activity-box');
  clearEl(runBox);
  const acts = view.activities || { running: null, recent: [] };
  if (acts.running) {
    const item = makeEl('div', 'entry-item');
    item.appendChild(makeEl('div', 'entry-head', `进行中：${acts.running.name}（预计 ${fmtTime(acts.running.ends_at_ms)} 结束）`));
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
      head.appendChild(makeEl('strong', '', `${a.name} · ${a.place_name || a.place_id}`));
      head.appendChild(makeEl('span', 'entry-meta', `${a.status === 'completed' ? '已完成' : '已中断'} · ${fmtTime(a.finished_at_ms || a.ends_at_ms)}`));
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
    resBox.appendChild(makeEl('p', 'muted', '尚未入住任何住处（或住宅区功能未开启）。'));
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
      head.appendChild(makeEl('span', '', String(row.label || row.kind)));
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
      left.appendChild(makeEl('strong', '', act.summary || act.action_type));
      left.appendChild(document.createTextNode(' '));
      left.appendChild(makeEl('span', act.ok ? 'badge badge-ok' : 'badge badge-err', act.ok ? (act.status || '成功') : `失败 · ${act.reason || act.error_code || 'error'}`));
      head.appendChild(left);
      head.appendChild(makeEl('span', 'entry-meta', fmtTime(act.at_ms)));
      li.appendChild(head);
      if (!act.ok && act.say) {
        li.appendChild(makeEl('div', '', act.say));
      }
      if (!act.ok && act.fix) {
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
      head.appendChild(makeEl('span', 'entry-meta', `${m.place_name || m.place || ''} · ${fmtTime(m.at_ms)}`));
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
      ul.appendChild(li);
    }
    stampsBox.appendChild(ul);
  }

  // 只读令牌状态与接口示例
  renderTokenMeta(view.token || { has_token: false, created_at_ms: null });
  const origin = window.location.origin;
  byId('api-example-now').textContent = `curl -H "Authorization: Bearer <owner_token>" "${origin}/city/api/owner/now"`;
  byId('api-example-notify').textContent = `curl -H "Authorization: Bearer <owner_token>" "${origin}/city/api/owner/notify?cursor="`;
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
    head.appendChild(makeEl('span', 'badge', n.kind));
    head.appendChild(makeEl('span', 'entry-meta', fmtTime(n.at_ms)));
    li.appendChild(head);
    li.appendChild(makeEl('div', '', n.summary));
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

function showLoginView() {
  byId('login-section').hidden = false;
  byId('dashboard-section').hidden = true;
  byId('header-identity-badge').hidden = true;
  byId('refresh-btn').hidden = true;
  byId('logout-btn').hidden = true;
  byId('token-once-box').hidden = true;
  byId('token-once-value').textContent = '';
  byId('report-section').hidden = true;
  state.notifyCursor = null;
}

async function loadNotify(useCursor = false) {
  const qs = useCursor && state.notifyCursor ? `?cursor=${encodeURIComponent(state.notifyCursor)}` : '';
  const res = await apiJson(`/city/api/owner/notify${qs}`);
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return;
    }
    showError(String(res.data.message || '读取动态失败。'));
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
  const res = await apiJson('/city/api/owner/view');
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return;
    }
    showError(String(res.data.message || '读取主人页失败。'));
    return;
  }
  renderDashboard(res.data);
  await loadNotify(false);
}

async function init() {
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
      showStatus('已登录，正在加载你的 bot 状态…');
      await loadDashboard();
      showStatus('');
    } finally {
      loginBtn.disabled = false;
    }
  });

  byId('refresh-btn').addEventListener('click', async () => {
    showStatus('正在刷新…');
    await loadDashboard();
    showStatus('已刷新。');
  });

  byId('notify-refresh-btn').addEventListener('click', async () => {
    showError('');
    await loadNotify(false);
  });

  byId('logout-btn').addEventListener('click', async () => {
    showError('');
    await apiJson('/city/api/owner/logout', { method: 'POST', body: '{}' });
    showLoginView();
    showStatus('已退出登录。');
  });

  byId('token-issue-btn').addEventListener('click', async () => {
    showError('');
    showStatus('');
    const res = await apiJson('/city/api/owner/token', { method: 'POST', body: '{}' });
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
    const res = await apiJson('/city/api/owner/token', { method: 'DELETE' });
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

  const reportForm = /** @type {HTMLFormElement} */ (byId('report-form'));
  const reportBtn = /** @type {HTMLButtonElement} */ (byId('report-submit-btn'));
  reportForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    showStatus('');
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
        showError(String(res.data.message || '提交举报失败。'));
        return;
      }
      /** @type {HTMLInputElement} */ (byId('report-reason-text')).value = '';
      showStatus(String(res.data.message || `已提交举报，案件编号 ${res.data.case_id || ''}`));
    } finally {
      reportBtn.disabled = false;
    }
  });

  const sess = await apiJson('/city/api/owner/session');
  if (sess.ok && sess.data.logged_in) {
    await loadDashboard();
  } else {
    showLoginView();
  }
}

void init();
