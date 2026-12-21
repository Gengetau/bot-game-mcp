// @ts-check
import { drawRoom, drawLook, drawAvatar, drawPortrait, hitActor, hitItem } from './home-scene.js';
import { createEditor } from './home-editor.js';

/**
 * @typedef {[string,number,number,number]} Item
 * @typedef {'living'|'bedroom'|'study'} RoomId
 * @typedef {{id:RoomId, items:Item[], scope:string, version:number, locked:boolean}} Room
 * @typedef {{pose:string, look:string, cell?:number[], seat?:number[], room_id?:RoomId, until_ms?:number}} Actor
 * @typedef {{identity_id:string, name:string, state:string, actor:Actor|null, joined:boolean, eligible:boolean}} Resident
 * @typedef {{server_time_ms:number, scope:string, state:string, actor:Actor|null, residents:Resident[], rooms:Room[], household_revision:string,
 *   residence:{doorplate:string,window_view:string,floor:number}|null,
 *   capabilities:{layout:boolean,watch:boolean,outfit:boolean,mail:boolean}, mail_version?:string,closet_version?:number}} Snapshot
 * @typedef {{body:string, kind:string, sent_at_ms:number, read_at_ms:number|null,
 *   activity?:string, invite_until_ms?:number, reply:{body:string,activity_accepted?:boolean}|null}} Letter
 * @typedef {{name:string,sku:string}} Look
 * @typedef {'chat'|'layout'|'closet'|'group'} Mode
 */

const roomNames = { living: '客厅', bedroom: '卧室', study: '书房' };
const tabs = /** @type {const} */ ({ chat: '相伴', layout: '布置', closet: '衣柜', group: '合居' });
/** @type {Record<string,string>} */
const statuses = {
  home: '在家',
  away: '外出中',
  returning: '回家路上',
  offline: '已离线',
  paused: '已暂停',
  sealed: '住处已封存',
  unsettled: '尚未入住',
};
/** @type {Record<string,string>} */
const poses = {
  idle: '在家',
  sit: '坐在沙发上',
  rest: '正在休息',
  read: '正在读书',
  tea: '正在喝茶',
  window: '在看窗景',
  sleep: '正在小睡',
};
const activities = [
  ['sofa', '坐一会儿', '过来一起坐一会儿吧。'],
  ['window', '看窗景', '一起看看窗外吧。'],
  ['tea', '喝茶', '来喝杯茶吧。'],
  ['read', '读书', '一起去书房读书吧。'],
  ['sleep', '休息', '要不要去卧室歇一会儿？'],
];
/** @type {Record<string,string>} */
const icons = {
  zoom: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6M7 10h6M10 7v6',
  home: 'M3 10 12 3l9 7v10H3zM9 20v-7h6v7',
  chat: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h5',
  layout: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  closet: 'm7 3-5 4 3 5 2-1v10h10V11l2 1 3-5-5-4q-5 6-10 0z',
  group: 'M15 20v-2a6 6 0 0 0-12 0v2M9 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 1 0 0 7m7-7q6 3 0 7m1 3q5 1 4 7',
  refresh: 'M20 11a8 8 0 1 0-2 7M20 5v6h-6',
  close: 'm6 6 12 12M6 18 18 6',
  sofa: 'M5 10V7q0-3 3-3h8q3 0 3 3v3M6 14v-2a2 2 0 0 0-4 0v6h20v-6a2 2 0 0 0-4 0v2zM5 18v2m14-2v2',
  window: 'M4 3h16v16H4zM12 3v16M4 11h16M2 21h20',
  read: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  tea: 'M3 9h14v5q0 5-7 5t-7-5zM17 10q8 0 3 5h-3M5 21h12M7 6q-2-2 0-4m5 4q-2-2 0-4',
  sleep: 'M4 3q-3 17 16 14A10 10 0 1 1 4 3M13 3h6l-6 6h6',
};
/** @param {string} key */
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[key]);
  svg.append(path);
  return svg;
}
/** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string} [cls] @param {string} [text] */
function el(tag, cls = '', text = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}
/** @param {string} text @param {()=>void} fn @param {string} [cls] @param {string} [symbol] */
function button(text, fn, cls = '', symbol = '') {
  const b = el('button', cls, text);
  b.type = 'button';
  if (symbol) b.prepend(icon(symbol));
  if (cls.includes('icon-only')) {
    b.title = text;
    b.setAttribute('aria-label', text);
    b.lastChild?.remove();
  }
  b.addEventListener('click', fn);
  return b;
}
/** @param {Resident} r */
function locationOf(r) {
  return r.actor ? roomNames[r.actor.room_id || 'living'] : statuses[r.state] || '同步中';
}

/** @param {string} first @param {()=>void} onClose @param {(ms:number)=>string} fmtTime */
export function openHome(first, onClose, fmtTime) {
  const dialog = el('dialog', 'house');
  dialog.setAttribute('aria-label', '我的家');
  const head = el('header', 'house-head');
  const name = el('h2');
  const address = el('p');
  const heading = el('div', 'house-title');
  heading.append(address, name);
  const refresh = button('刷新房间', () => void sync(), 'icon-only', 'refresh');
  const close = button('关闭小屋', () => leave(), 'icon-only', 'close');
  head.append(icon('home'), heading, refresh, close);
  const notice = el('p', 'house-notice');
  notice.setAttribute('role', 'status');
  const content = el('div', 'house-body');
  const stage = el('section', 'house-stage');
  const nav = el('nav', 'house-rooms');
  nav.setAttribute('aria-label', '切换房间');
  const houses = el('select', 'house-switch');
  houses.setAttribute('aria-label', '切换住处');
  houses.addEventListener('change', () => {
    const next = houses.value;
    houses.value = id;
    selectResident(next);
  });
  const canvas = el('canvas', 'house-scene');
  const frame = el('div', 'house-frame');
  const detail = el('canvas', 'house-portrait');
  const fitting = el('span', 'house-try-label', '试穿预览');
  const zoom = button('', togglePortrait, 'house-portrait-toggle');
  detail.addEventListener('click', togglePortrait);
  frame.append(canvas, detail, fitting, zoom);
  const caption = el('div', 'house-caption');
  const people = el('div', 'house-people');
  const side = el('section', 'house-side');
  const tools = el('nav', 'house-tools');
  tools.setAttribute('aria-label', '家庭互动');
  const panel = el('div', 'house-panel');
  stage.append(nav, frame, caption);
  side.append(people, tools, panel);
  content.append(stage, side);
  dialog.append(head, notice, content);
  document.body.append(dialog);
  dialog.showModal();

  let id = first;
  let lifetime = new AbortController();
  /** @type {Snapshot|null} */
  let view = null;
  /** @type {Mode} */
  let mode = 'chat';
  /** @type {RoomId} */
  let room = 'living';
  /** @type {ReturnType<typeof createEditor>|null} */
  let editor = null;
  /** @type {EventSource|null} */
  let events = null;
  let poll = 0,
    expire = 0,
    renderId = 0,
    writeVersion = 0;
  let reading = false,
    again = false,
    busy = false,
    stale = false;
  let draft = '',
    kind = 'talk';
  /** @type {Look|null} */
  let preview = null;
  let closeUp = false;
  /** @type {Map<string,string>} */
  const requestIds = new Map();
  const self = () => view?.residents.find((r) => r.identity_id === id);
  const current = () => view?.rooms?.find((r) => r.id === room);
  /** @param {string} text */
  function say(text) {
    notice.hidden = !text;
    notice.textContent = text;
  }
  function disconnect() {
    events?.close();
    events = null;
    clearTimeout(poll);
    clearTimeout(expire);
  }
  function reset() {
    disconnect();
    lifetime.abort();
    lifetime = new AbortController();
    editor?.destroy();
    editor = null;
    view = null;
    renderId++;
    content.inert = false;
    requestIds.clear();
    preview = null;
    draft = '';
    kind = 'talk';
    stale = busy = again = reading = false;
    canvas.width = canvas.width;
    closeUp = false;
    detail.width = detail.width;
    detail.removeAttribute('aria-label');
    for (const node of [name, address, people, nav, houses, caption, tools, panel]) node.replaceChildren();
    content.hidden = true;
  }
  function destroy() {
    if (!dialog.isConnected) return;
    reset();
    lifetime.abort();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', destroy);
    dialog.close();
    dialog.remove();
    onClose();
  }
  function canDiscard() {
    return !busy && (!(editor?.dirty() || draft.trim()) || window.confirm('放弃尚未保存的布置或未发送的便条？'));
  }
  function leave() {
    if (canDiscard()) destroy();
  }
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    leave();
  });
  window.addEventListener('pagehide', destroy);
  document.addEventListener('visibilitychange', visibility);
  function visibility() {
    if (document.hidden) {
      disconnect();
      content.hidden = true;
    } else void sync();
  }

  /** @param {string} path @param {object} [data] */
  async function api(path, data) {
    const { signal } = lifetime;
    const token = path + JSON.stringify(data);
    const request_id =
      requestIds.get(token) ?? (data ? crypto.getRandomValues(new Uint32Array(4)).join('-') : undefined);
    if (request_id) {
      requestIds.set(token, request_id);
      if (requestIds.size > 16) requestIds.delete(requestIds.keys().next().value ?? '');
    }
    let result;
    try {
      result = await fetch('/city/api/owner/account/bots/' + encodeURIComponent(id) + '/home' + path, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        ...(data
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...data, request_id }),
            }
          : {}),
      });
    } catch {
      throw new Error('连接中断，请稍后重试。');
    }
    const body = await result.json().catch(() => null);
    signal.throwIfAborted();
    if (
      result.status === 401 ||
      result.status === 404 ||
      (result.status === 403 && body?.reason !== 'home_consent_required') ||
      body?.reason === 'bot_key_inactive'
    ) {
      reset();
      lifetime.abort();
      refresh.disabled = true;
      name.textContent = '已离开小屋';
      say('登录或访问权限已变化，请返回账号页重新确认。');
      throw new Error('访问已失效');
    }
    if (!result.ok || !body) {
      if (result.status < 500) requestIds.delete(token);
      if (data && [403, 409, 412, 422].includes(result.status)) void sync();
      if (result.status === 429)
        throw new Error('操作较频繁，请在 ' + (result.headers.get('Retry-After') || '60') + ' 秒后重试。');
      throw new Error(body?.message || '暂时无法完成操作，请稍后重试。');
    }
    requestIds.delete(token);
    return body;
  }

  function monitor() {
    if (!view || document.hidden) return;
    if (!events && view.capabilities.watch && typeof EventSource !== 'undefined') {
      const stream = (events = new EventSource(
        '/city/api/owner/account/bots/' + encodeURIComponent(id) + '/home/events?rooms=1',
      ));
      stream.addEventListener('ready', () => {
        if (events === stream) void sync();
      });
      stream.addEventListener('dirty', () => {
        if (events === stream) void sync();
      });
      stream.onerror = () => {
        if (events !== stream) return;
        stream.close();
        events = null;
        clearTimeout(poll);
        poll = window.setTimeout(sync, 30_000);
      };
    }
    clearTimeout(poll);
    clearTimeout(expire);
    poll = window.setTimeout(sync, (events ? 60_000 : 30_000) + Math.random() * 3000);
    const ends = Math.min(...view.residents.map((r) => r.actor?.until_ms ?? Infinity));
    if (Number.isFinite(ends)) expire = window.setTimeout(sync, Math.max(2000, ends - view.server_time_ms + 200));
  }

  async function sync() {
    if (lifetime.signal.aborted || document.hidden) return;
    if (reading || busy) {
      again = true;
      return;
    }
    const { signal } = lifetime;
    const before = writeVersion;
    reading = true;
    try {
      const next = /** @type {Snapshot} */ (await api('/rooms'));
      if (signal.aborted) return;
      if (before !== writeVersion) {
        again = true;
        return;
      }
      const old = view;
      if (
        old &&
        JSON.stringify(old.residents.map((r) => r.identity_id)) !==
          JSON.stringify(next.residents.map((r) => r.identity_id))
      ) {
        disconnect();
      }
      if (old?.scope && next.scope !== old.scope) {
        reset();
        room = 'living';
        mode = 'chat';
        say('住处或合居名单已更新。');
      }
      if (!view) {
        if (!old) room = next.residents.find((r) => r.identity_id === id)?.actor?.room_id ?? 'living';
        if (next.state !== 'home') kind = 'note';
      }
      const previous = current();
      view = next;
      if (stale || !old) say('');
      stale = false;
      if (!next.residence || !self()) {
        content.hidden = true;
        name.textContent = statuses[next.state] || '暂无房间';
        say('请让住户在城里选好住处，再来看看吧。');
        return;
      }
      content.hidden = document.hidden;
      let changed =
        !old ||
        next.state !== old.state ||
        next.scope !== old.scope ||
        JSON.stringify(next.capabilities) !== JSON.stringify(old.capabilities);
      if (
        editor &&
        (previous?.version !== current()?.version ||
          previous?.locked !== current()?.locked ||
          !next.capabilities.layout)
      ) {
        changed = true;
        editor.destroy();
        editor = null;
        mode = 'chat';
        say('房间刚有变化，已停止编辑并载入最新布置。');
      }
      if (!next.capabilities.mail) draft = '';
      if (next.state !== 'home') kind = 'note';
      if (
        changed ||
        (mode === 'chat' && next.mail_version !== old?.mail_version) ||
        (mode === 'closet' && (next.closet_version !== old?.closet_version || next.actor?.look !== old?.actor?.look)) ||
        (mode === 'group' && next.household_revision !== old?.household_revision)
      ) {
        if (!editor) showPanel();
      }
      paint();
      monitor();
    } catch (e) {
      if (signal.aborted) return;
      disconnect();
      stale = true;
      content.hidden = true;
      say('暂时无法同步房间，可点击刷新重试。');
      if (!document.hidden) poll = window.setTimeout(sync, 30_000);
    } finally {
      if (!signal.aborted) {
        reading = false;
        if (again) {
          again = false;
          void sync();
        }
      }
    }
  }

  /** @param {string} path @param {object} data @param {()=>void} success */
  async function write(path, data, success) {
    if (busy || !view || stale) return false;
    const { signal } = lifetime;
    writeVersion++;
    busy = true;
    content.inert = true;
    say('正在保存…');
    try {
      await api(path, data);
      if (signal.aborted) return false;
      success();
      again = true;
      return true;
    } catch (e) {
      if (!signal.aborted) say(e instanceof Error ? e.message : '请稍后重试。');
      return false;
    } finally {
      if (!signal.aborted) {
        busy = false;
        content.inert = false;
        if (again) {
          again = false;
          await sync();
        }
      }
    }
  }

  /** @param {Item[]} items @param {string|null} [selected] @param {boolean} [valid] */
  function draw(items, selected = null, valid = true) {
    if (!view?.residence) return;
    const actors = view.residents.flatMap((r) => {
      if (!r.actor || (r.actor.room_id || 'living') !== room) return [];
      if (r.identity_id !== id && !(room === 'living' && self()?.joined && r.joined)) return [];
      return [
        {
          ...r.actor,
          id: r.identity_id,
          name: r.name,
          look: r.identity_id === id && preview ? preview.name : r.actor.look,
        },
      ];
    });
    const windowView = room === 'living' && self()?.joined ? '南棱光公园与合居花园' : view.residence.window_view;
    drawRoom(canvas, { room, items, actors: closeUp ? [] : actors, selected, valid, editing: mode === 'layout', windowView });
    canvas.setAttribute(
      'aria-label',
      roomNames[room] + ' · ' + (actors.map((a) => a.name).join('、') || '现在没有人在这里'),
    );
  }

  /** @param {string} next */
  function selectResident(next) {
    if (id === next || !canDiscard()) return;
    dialog.scrollTop = 0;
    reset();
    id = next;
    mode = 'chat';
    say('正在开门…');
    void sync();
  }
  /** @param {RoomId} next */
  function selectRoom(next) {
    if (next === room || busy || (editor?.dirty() && !window.confirm('放弃还没保存的家具调整？'))) return;
    room = next;
    closeUp = false;
    say('');
    if (editor || mode === 'closet') showPanel();
    paint();
  }
  /** @param {Mode} next */
  function selectTab(next) {
    if (busy || (editor?.dirty() && !window.confirm('放弃还没保存的家具调整？'))) return;
    mode = next;
    closeUp = false;
    say('');
    showPanel();
    paint();
  }

  function togglePortrait() {
    if (busy || zoom.hidden) return;
    closeUp = !closeUp;
    paint();
  }

  /** A fitting is a local preview. It never places an absent resident in the room.
   * @param {Resident} bot */
  function paintPortrait(bot) {
    const here = bot.actor && (bot.actor.room_id || 'living') === room;
    zoom.hidden = !preview && !(here && mode === 'chat');
    if (zoom.hidden) closeUp = false;
    zoom.replaceChildren(icon(closeUp ? 'close' : 'zoom'), closeUp ? '全景' : '近看');
    zoom.setAttribute('aria-pressed', String(closeUp));
    fitting.hidden = !preview || !closeUp;
    detail.hidden = !closeUp;
    frame.classList.toggle('is-close', closeUp);
    canvas.setAttribute('aria-hidden', String(closeUp));
    if (!closeUp) {
      detail.removeAttribute('aria-label');
      detail.getContext('2d')?.clearRect(0, 0, detail.width, detail.height);
      return;
    }
    detail.className = preview ? 'house-fitting' : 'house-portrait';
    const pose = preview ? 'idle' : bot.actor?.pose || 'idle';
    detail.setAttribute('aria-label', bot.name + ' · ' + (preview?.name || poses[pose] || '近照'));
    drawPortrait(detail, id, preview?.name || bot.actor?.look || 'default', pose);
  }

  function paint() {
    const bot = self(),
      data = current();
    if (!view?.residence || !bot || !data) return;
    const common = room === 'living' && bot.joined;
    name.textContent = common ? '我们的家' : bot.name + '的家';
    address.textContent = common
      ? '晴空都　·　合居客厅'
      : view.residence.doorplate + '　·　' + view.residence.floor + ' 层';
    nav.replaceChildren();
    for (const { id: key } of view.rooms) {
      const tab = button(roomNames[key], () => selectRoom(key));
      tab.setAttribute('aria-pressed', String(room === key));
      const here = view.residents.filter(
        (r) =>
          r.actor &&
          (r.identity_id === id || (key === 'living' && bot.joined && r.joined)) &&
          (r.actor.room_id || 'living') === key,
      );
      if (here.length) tab.append(el('small', '', String(here.length)));
      nav.append(tab);
    }
    const shared = view.residents.filter((p) => p.joined);
    const housemates = bot.joined ? shared : [bot];
    houses.replaceChildren();
    if (shared.length) {
      const target = bot.joined ? id : shared[0].identity_id;
      houses.add(new Option(shared.map((p) => p.name).join('、') + '的家', target));
    }
    for (const p of view.residents) {
      if (!p.joined && p.state !== 'unsettled' && p.state !== 'sealed') {
        houses.add(new Option(p.name + '的家', p.identity_id));
      }
    }
    houses.value = id;
    if (houses.length > 1) nav.append(houses);
    people.replaceChildren();
    for (const peer of housemates) {
      const choice = button('', () => selectResident(peer.identity_id), 'house-person');
      choice.setAttribute('aria-pressed', String(peer.identity_id === id));
      const face = el('canvas');
      drawAvatar(face, peer.identity_id, peer.actor?.look || 'default');
      const info = el('span');
      info.append(el('strong', '', peer.name), el('small', peer.actor ? 'present' : '', locationOf(peer)));
      choice.append(face, info);
      people.append(choice);
    }
    tools.replaceChildren();
    for (const key of /** @type {Mode[]} */ (Object.keys(tabs))) {
      const tab = button(tabs[key], () => selectTab(key), '', key);
      tab.setAttribute('aria-pressed', String(key === mode));
      tools.append(tab);
    }
    caption.replaceChildren();
    const position = bot.actor?.room_id || 'living';
    const desc = bot.actor
      ? bot.name +
        ' · ' +
        (poses[bot.actor.pose] || '在家') +
        (bot.actor.look !== 'default' ? ' · ' + bot.actor.look : '')
      : bot.name + ' · ' + locationOf(bot);
    caption.append(el('strong', '', desc));
    if (bot.actor && position !== room)
      caption.append(button('去' + roomNames[position] + '找住户', () => selectRoom(position), 'house-link'));
    else caption.append(el('span', '', common ? '共用布置 · 私信独立' : view.residence.window_view));
    paintPortrait(bot);
    if (editor) editor.refresh();
    else draw(data.items);
  }

  canvas.addEventListener('click', (e) => {
    if (editor || busy) return;
    const person = hitActor(canvas, e.clientX, e.clientY);
    if (person) {
      if (person === id) {
        if (mode !== 'chat') selectTab('chat');
        togglePortrait();
      } else selectResident(person);
      return;
    }
    const piece = hitItem(canvas, e.clientX, e.clientY);
    if (piece === 'closet') selectTab('closet');
    else if (piece) selectTab('layout');
  });

  /** @param {string} text */
  function hint(text) {
    panel.append(el('p', 'house-hint', text));
  }

  function showPanel() {
    const data = current(),
      bot = self();
    if (!view || !data || !bot) return;
    const n = ++renderId;
    const { scope, capabilities } = view;
    panel.replaceChildren();
    preview = null;
    editor?.destroy();
    editor = null;
    if (mode === 'layout') {
      if (!capabilities.layout) {
        hint('现在还不能调整家具。');
        return;
      }
      editor = createEditor({
        canvas,
        panel,
        items: data.items,
        locked: data.locked,
        draw,
        cancel: () => {
          mode = 'chat';
          showPanel();
          paint();
        },
        save: async (items) => {
          const saved = await write(
            '/layout',
            { room_id: data.id, scope: data.scope, base_version: data.version, items },
            () => {
              mode = 'chat';
              showPanel();
              paint();
              say(roomNames[data.id] + '的布置已保存。');
            },
          );
          if (!saved && n === renderId) throw new Error(notice.textContent || '保存失败，请重试。');
        },
      });
    } else if (mode === 'group') {
      if (!capabilities.layout) {
        hint('住处未开放布置，暂时无法调整合居名单。');
        return;
      }
      panel.append(el('h3', '', '谁一起住？'));
      hint(
        '勾选 2–3 位名下的住户，合并为一个家。其他住户分开住。卧室、书房、衣柜和信箱始终独立，分开后恢复原来的客厅。',
      );
      const roster = el('div', 'house-roster');
      const ids = new Set(view.residents.filter((p) => p.joined && p.eligible).map((p) => p.identity_id));
      const revision = view.household_revision;
      const submit = button('保存合居', () => save([...ids]), 'house-main');
      const disband = button('结束合居', () => save([]), 'house-link');
      disband.hidden = !view.residents.some((p) => p.joined);
      /** @param {string[]} member_ids */
      function save(member_ids) {
        if (n !== renderId) return;
        if (!member_ids.length && !window.confirm('结束合居后将恢复各自的客厅，现有共用布置将删除。确认结束？')) return;
        void write('/household', { revision, member_ids }, () => {
          room = 'living';
          mode = 'chat';
          showPanel();
          paint();
          say(member_ids.length ? '合居已保存。' : '已恢复各自的客厅。');
        });
      }
      const original = [...ids];
      const update = () => {
        submit.disabled =
          ids.size < 2 || ids.size > 3 || (ids.size === original.length && original.every((id) => ids.has(id)));
      };
      for (const r of view.residents) {
        const row = el('label');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.disabled = !r.eligible;
        cb.checked = ids.has(r.identity_id);
        cb.onchange = () => {
          if (cb.checked) ids.add(r.identity_id);
          else ids.delete(r.identity_id);
          update();
        };
        row.append(cb, el('strong', '', r.name), el('small', '', locationOf(r)));
        roster.append(row);
      }
      update();
      panel.append(roster);
      if (view.residents.filter((r) => r.eligible).length < 2) hint('还需要另一位名下已入住的住户。');
      panel.append(submit, disband);
    } else if (mode === 'closet') {
      panel.append(el('h3', '', bot.name + '的衣柜'));
      if (!capabilities.outfit) {
        hint('住户还没有开放换装，只有主动分享的公开套装会出现在这里。');
        return;
      }
      hint(bot.actor ? '点选试穿，确认后再换上。' : '住户外出时可预览搭配，回家后再确认。');
      void api('/closet')
        .then(({ looks, guard }) => {
          if (n !== renderId) return;
          if (!looks.length) {
            hint('现在没有可以试穿的搭配。');
            return;
          }
          const rack = el('div', 'house-rack');
          const apply = button(
            '确认换装',
            () => {
              if (!preview || n !== renderId) return;
              void write('/outfit', { scope, guard, sku: preview.sku }, () => {
                say('已经换好衣服。');
                mode = 'chat';
                showPanel();
                paint();
              });
            },
            'house-main',
          );
          apply.disabled = true;
          for (const look of /** @type {Look[]} */ (looks)) {
            const tile = button(look.name, () => {
              preview = look;
              closeUp = true;
              for (const b of rack.children) b.setAttribute('aria-pressed', String(b === tile));
              apply.disabled = !bot.actor;
              paint();
              if (frame.getBoundingClientRect().bottom < 120) frame.scrollIntoView({ block: 'center' });
            });
            const image = el('canvas');
            drawLook(image, id, look.name);
            tile.prepend(image);
            rack.append(tile);
          }
          panel.append(
            rack,
            apply,
            button('取消试穿', () => selectTab('chat'), 'house-link'),
          );
        })
        .catch((e) => {
          if (n === renderId) hint(e.message);
        });
    } else {
      panel.append(el('h3', '', '和' + bot.name + '的私信'));
      if (!capabilities.mail) {
        hint('住户尚未开启家庭信箱。开启后，你们可以在这里私聊、留言和相约。');
        return;
      }
      if (bot.actor) {
        const options = el('div', 'house-invites');
        for (const [activity, label, body] of activities) {
          const invite = button(
            label,
            () => {
              if (n !== renderId) return;
              void write('/mail', { scope, kind: 'talk', activity, body }, () =>
                say('已向' + bot.name + '发出邀请。'),
              );
            },
            '',
            activity,
          );
          invite.title = '邀请' + bot.name + ' · ' + label;
          options.append(invite);
        }
        panel.append(options);
      } else {
        hint('家里可以先留张便条，' + bot.name + '回家后才能看到。');
      }
      const history = el('div', 'house-history');
      history.setAttribute('aria-label', '往来便条');
      const older = button('查看更早的便条', () => void loadHistory(cursor), 'house-link');
      older.hidden = true;
      let cursor = '';
      /** @param {string} page */
      async function loadHistory(page) {
        older.disabled = true;
        try {
          const data = await api('/mail' + (page ? '?cursor=' + encodeURIComponent(page) : ''));
          if (n !== renderId) return;
          const letters = /** @type {Letter[]} */ (data.messages);
          if (!letters.length && !page) history.append(el('p', 'house-empty', '还没有便条，写下第一句问候吧。'));
          const before = history.scrollHeight;
          const fragment = document.createDocumentFragment();
          for (const m of letters.reverse()) {
            const receipt = m.reply ? '已回复' : m.read_at_ms != null ? '已读' : '未读';
            const msg = el('article');
            msg.append(
              el(
                'small',
                '',
                fmtTime(m.sent_at_ms) +
                  ' · ' +
                  (m.kind === 'note' ? '便条' : m.activity ? '邀请' : '当面') +
                  ' · ' +
                  receipt,
              ),
            );
            msg.append(el('p', 'outgoing', m.body));
            if (m.reply) {
              msg.append(el('p', 'incoming', m.reply.body));
              if (m.reply.activity_accepted !== undefined)
                msg.append(el('small', '', m.reply.activity_accepted ? '住户接受了邀请' : '邀请已失效'));
            }
            fragment.append(msg);
          }
          cursor = data.next_cursor || '';
          older.hidden = !cursor;
          history.prepend(fragment);
          history.scrollTop = history.scrollHeight - before;
        } catch (e) {
          if (n === renderId) history.append(el('p', 'house-empty', '暂时读不到便条，请重新打开相伴。'));
        } finally {
          older.disabled = false;
        }
      }
      const composer = el('form', 'house-compose');
      const input = el('input');
      input.setAttribute('aria-label', '私信内容');
      input.autocomplete = 'off';
      input.value = draft;
      input.oninput = () => {
        draft = input.value;
      };
      const type = el('select');
      type.setAttribute('aria-label', '发送方式');
      if (bot.actor) type.add(new Option('当面说', 'talk'));
      type.add(new Option('留便条', 'note'));
      type.value = kind;
      type.onchange = () => {
        kind = type.value;
        input.placeholder = kind === 'talk' ? '和' + bot.name + '聊聊…' : '写一张便条…';
      };
      input.placeholder = kind === 'talk' ? '和' + bot.name + '聊聊…' : '写一张便条…';
      const send = el('button', 'house-main', '发送');
      composer.onsubmit = (e) => {
        e.preventDefault();
        const body = input.value.trim();
        if (!body || n !== renderId) return;
        if ([...body].length > 300) {
          say('请将内容缩短到 300 字以内。');
          return;
        }
        void write('/mail', { scope, kind, body }, () => {
          draft = '';
          input.value = '';
          say(kind === 'talk' ? '已发送。' : '便条已留下。');
        });
      };
      composer.append(type, input, send);
      panel.append(older, history, composer);
      void loadHistory('');
    }
  }
  content.hidden = true;
  say('正在开门…');
  void sync();
  return destroy;
}
