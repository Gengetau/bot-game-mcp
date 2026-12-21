// @ts-check
import { hitCell, hitItem } from './home-scene.js';

/**
 * @typedef {[id:string, x:number, y:number, turns:number]} Placement
 * @typedef {[number, number]} Cell
 * @typedef {{
 *   canvas:HTMLCanvasElement, panel:HTMLElement, items:Placement[], locked:boolean,
 *   save:(items:Placement[])=>Promise<void>, cancel:()=>void,
 *   draw:(items:Placement[], selected:string|null, valid:boolean)=>void
 * }} EditorOptions
 */

const WIDTH = 10, HEIGHT = 8;
/** @type {Record<string, {name:string, w:number, h:number, access?:Cell, icon:string}>} */
const furniture = {
  sofa: { name: '沙发', w: 2, h: 1, access: [0, 1], icon: 'M5 10V8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v2M6 14v-2a2 2 0 0 0-4 0v4q0 2 2 2h16q2 0 2-2v-4a2 2 0 0 0-4 0v2H6ZM5 18v2m14-2v2' },
  closet: { name: '衣柜', w: 1, h: 2, access: [-1, 0], icon: 'M5 3h14v16H5zM12 3v16m-3-9v2m6-2v2m-9 7v2m12-2v2' },
  table: { name: '桌子', w: 2, h: 1, icon: 'M3 8h18v4H3zM6 12 5 20m13-8 1 8M8 8V4h4v4m0-3h2v2h-2' },
  shelf: { name: '书架', w: 2, h: 1, icon: 'M4 4h16v16H4zM4 12h16M8 7v5m3-5v5m4-5 1 5M9 16h6v4H9z' },
  lamp: { name: '落地灯', w: 1, h: 1, icon: 'M8 3h8l3 8H5zM12 11v10m-4 0h8m0-10v3' },
};

/** @param {Placement[]} items */
function signature(items) {
  return JSON.stringify(Object.keys(furniture).map(id => items.find(p => p[0] === id)));
}

/**
 * Preview the server's home-grid rules before a drop. The server checks them again on save.
 * @param {Placement[]} items
 * @param {Placement[]} [locked] Original placements when someone is resting.
 */
export function layoutIssue(items, locked) {
  if (!Array.isArray(items) || items.length > 5) return '家具清单有误，请重新打开房间。';
  const ids = new Set();
  const blocks = new Set();
  /** @type {[number, number, string][]} */
  const targets = [[4, 7, '门口'], [4, 0, '窗前'], [8, 5, '休息位']];
  for (const item of items) {
    if (!Array.isArray(item) || item.length !== 4) return '家具位置有误。';
    const [id, x, y, turns] = item;
    if (typeof id !== 'string' || !Object.hasOwn(furniture, id) || ids.has(id)) return '每件家具只能摆放一次。';
    if (![x, y, turns].every(Number.isSafeInteger) || turns < 0 || turns > 3) return '家具位置或方向有误。';
    ids.add(id);
    const spec = furniture[id];
    let { w, h } = spec;
    let [dx, dy] = spec.access ?? [0, 0];
    for (let r = 0; r < turns; r++) {
      [dx, dy] = [h - 1 - dy, dx];
      [w, h] = [h, w];
    }
    if (x < 0 || x + w > WIDTH || y < 0 || y + h > HEIGHT) return '家具超出房间边界，请往里挪。';
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        const key = row * WIDTH + col;
        if (blocks.has(key)) return '这里已经有家具了，请换个位置。';
        blocks.add(key);
      }
    }
    if (spec.access) targets.push([x + dx, y + dy, spec.name + '前的空位']);
  }

  // Flood fill from the door using four-way steps, never a diagonal through furniture.
  const queue = [7 * WIDTH + 4];
  const seen = new Set(queue);
  for (const pos of queue) {
    const x = pos % WIDTH, y = Math.floor(pos / WIDTH);
    for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      const next = v * WIDTH + u;
      if (u < 0 || u >= WIDTH || v < 0 || v >= HEIGHT || blocks.has(next) || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  for (const [x, y, label] of targets) {
    if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT || blocks.has(y * WIDTH + x)) return '请留出' + label + '。';
    if (!seen.has(y * WIDTH + x)) return '请留出从门口走到' + label + '的路。';
  }
  if (locked && JSON.stringify(locked.find(p => p[0] === 'sofa')) !== JSON.stringify(items.find(p => p[0] === 'sofa'))) {
    return '住户在休息，稍后再调整沙发吧。';
  }
  return '';
}

/**
 * Only legal drops enter the history. The transient pointer preview never becomes a save payload.
 * @param {Placement[]} items
 * @param {boolean} locked
 */
export function createDraft(items, locked) {
  const original = structuredClone(items);
  const history = [original];
  let step = 0;
  const check = (/** @type {Placement[]} */ next) => layoutIssue(next, locked ? original : undefined);
  return {
    get items() { return history[step]; },
    get dirty() { return signature(history[step]) !== signature(original); },
    get canUndo() { return step > 0; },
    get canRedo() { return step + 1 < history.length; },
    check,
    /** @param {Placement[]} next */
    apply(next) {
      const issue = check(next);
      if (issue) return issue;
      if (signature(next) !== signature(history[step])) {
        history.splice(step + 1, history.length, next);
        if (history.length > 64) history.shift();
        step = history.length - 1;
      }
      return '';
    },
    undo() { if (this.canUndo) step--; },
    redo() { if (this.canRedo) step++; },
    reset() { this.apply(original); },
  };
}

/** @param {EditorOptions} options */
export function createEditor({ canvas, panel, items, locked, draw, save, cancel }) {
  const draft = createDraft(items, locked);
  const events = new AbortController();
  const { signal } = events;
  const prevTab = canvas.getAttribute('tabindex');
  const root = document.createElement('section');
  root.className = 'home-editor';
  root.setAttribute('aria-label', '布置家具');
  panel.replaceChildren(root);
  canvas.classList.add('home-editor-canvas');
  canvas.tabIndex = 0;

  let selected = items.find(([id]) => !locked || id !== 'sofa')?.[0] ?? (locked ? 'table' : 'sofa');
  let busy = false;
  /** @type {Map<string, Placement>} */
  const stored = new Map();
  /** @type {{pointer:number, x:number, y:number, dx:number, dy:number, moving:boolean, touched:boolean, last?:string}|null} */
  let drag = null;
  const current = () => draft.items.find(item => item[0] === selected);
  const without = () => draft.items.filter(item => item[0] !== selected);
  const rotation = () => current()?.[3] ?? stored.get(selected)?.[3] ?? 0;
  /** @param {number} x @param {number} y @param {number} [turns] @returns {Placement[]} */
  const candidate = (x, y, turns = rotation()) => [...without(), [selected, x, y, turns]];

  /** @param {string} name */
  function row(name) {
    const element = document.createElement('div');
    element.className = name;
    root.append(element);
    return element;
  }
  /** @param {HTMLElement} container @param {string} text @param {()=>void} action */
  function button(container, text, action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.addEventListener('click', () => { if (!busy && !drag) action(); }, { signal });
    container.append(btn);
    return btn;
  }

  const tray = row('furniture');
  const choices = Object.entries(furniture).map(([id, spec]) => {
    const btn = button(tray, spec.name, () => { selected = id; render(); });
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', spec.icon);
    icon.append(path);
    btn.prepend(icon);
    return { id, btn };
  });
  const details = row('position');
  const operations = row('placement');
  const turn = button(operations, '旋转 90°', rotate);
  const stash = button(operations, '收纳', storeOrRestore);
  const history = row('history');
  const undo = button(history, '撤销', () => { draft.undo(); render(); });
  const redo = button(history, '重做', () => { draft.redo(); render(); });
  const reset = button(history, '还原', () => { draft.reset(); render(); });
  reset.title = '还原到本次编辑前的布局';
  const note = row('hint');
  note.setAttribute('role', 'status');
  const actions = row('finish');
  const close = button(actions, '取消', cancel);
  const submit = button(actions, '保存布局', submitDraft);

  function render(issue = '') {
    if (signal.aborted) return;
    const item = current();
    for (const { id, btn } of choices) {
      const away = !draft.items.some(([key]) => key === id);
      btn.setAttribute('aria-pressed', String(id === selected));
      btn.classList.toggle('stored', away);
      btn.disabled = busy || (locked && id === 'sofa');
      btn.title = furniture[id].name + (locked && id === 'sofa' ? ' · 住户休息中' : away ? ' · 已收纳' : ' · 已摆放');
      btn.setAttribute('aria-label', btn.title);
    }
    const position = item ? '第 ' + (item[2] + 1) + ' 行 · 第 ' + (item[1] + 1) + ' 列' : '已收纳';
    details.textContent = furniture[selected].name + '　' + position + ' · ' + rotation() * 90 + '°';
    turn.disabled = busy || !item;
    stash.disabled = close.disabled = busy;
    stash.textContent = item ? '收纳' : '摆回房间';
    undo.disabled = busy || !draft.canUndo;
    redo.disabled = busy || !draft.canRedo;
    reset.disabled = submit.disabled = busy || !draft.dirty;
    submit.textContent = busy ? '保存中…' : '保存布局';
    note.classList.toggle('issue', Boolean(issue));
    note.textContent = issue || (item ? '拖动家具，或选中后点地板。方向键微调，R 旋转。' : '点地板放下家具，或选“摆回房间”自动找空位。');
    draw(draft.items, selected, true);
  }

  async function submitDraft() {
    const issue = draft.check(draft.items);
    if (issue || !draft.dirty) return render(issue);
    busy = true;
    render();
    try {
      await save(structuredClone(draft.items));
    } catch (err) {
      busy = false;
      render(err instanceof Error ? err.message : '保存失败，请重试。');
    }
  }

  function rotate() {
    const item = current();
    if (item) render(draft.apply(candidate(item[1], item[2], (item[3] + 1) % 4)));
  }

  function storeOrRestore() {
    const item = current();
    if (item) {
      stored.set(selected, item);
      return render(draft.apply(without()));
    }
    const anchor = stored.get(selected);
    if (anchor && !draft.check(candidate(anchor[1], anchor[2]))) {
      return render(draft.apply(candidate(anchor[1], anchor[2])));
    }
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const next = candidate(x, y);
        if (!draft.check(next)) return render(draft.apply(next));
      }
    }
    render('没有合适的空位，请先移动其他家具。');
  }

  /** @param {KeyboardEvent} event */
  function key(event) {
    if (busy || drag || event.altKey || event.isComposing) return;
    const k = event.key.toLowerCase();
    const item = current();
    if (event.ctrlKey || event.metaKey) {
      if (k === 'z') event.shiftKey ? draft.redo() : draft.undo();
      else if (k === 'y') draft.redo();
      else return;
      render();
    } else if (item && k === 'r') {
      rotate();
    } else if (item && k === 'delete') {
      storeOrRestore();
    } else if (item && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      const x = item[1] + Number(k === 'arrowright') - Number(k === 'arrowleft');
      const y = item[2] + Number(k === 'arrowdown') - Number(k === 'arrowup');
      render(draft.apply(candidate(x, y)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  canvas.addEventListener('pointerdown', e => {
    if (busy || drag || !e.isPrimary || e.button !== 0) return;
    const id = hitItem(canvas, e.clientX, e.clientY);
    if (id === 'sofa' && locked) return render('住户在休息，稍后再调整沙发吧。');
    if (id) selected = id;
    const cell = hitCell(canvas, e.clientX, e.clientY);
    if (!id && !cell) return;
    const item = current();
    const dx = id && item && cell ? cell[0] - item[1] : 0;
    const dy = id && item && cell ? cell[1] - item[2] : 0;
    drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, dx, dy, touched: Boolean(id), moving: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
    render();
  }, { signal });

  /** @param {PointerEvent} e @param {boolean} end */
  function move(e, end) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const grab = drag;
    if (end) drag = null;
    if (!grab.moving && Math.hypot(grab.x - e.clientX, grab.y - e.clientY) >= 5) grab.moving = true;
    if (!grab.moving && grab.touched) return;
    const cell = hitCell(canvas, e.clientX, e.clientY);
    const key = cell?.join(',') ?? '-';
    if (!end && key === grab.last) return;
    grab.last = key;
    if (!cell) return render('请把家具放在房间内。');
    const next = candidate(cell[0] - grab.dx, cell[1] - grab.dy);
    if (end) return render(draft.apply(next));
    const issue = draft.check(next);
    draw(next, selected, !issue);
    note.classList.toggle('issue', Boolean(issue));
    note.textContent = issue || '松开即可放在这里。';
  }

  /** @param {PointerEvent} e */
  function abortDrag(e) {
    if (drag?.pointer !== e.pointerId) return;
    drag = null;
    render();
  }

  canvas.addEventListener('pointermove', e => move(e, false), { signal });
  canvas.addEventListener('pointerup', e => move(e, true), { signal });
  canvas.addEventListener('pointercancel', abortDrag, { signal });
  canvas.addEventListener('lostpointercapture', abortDrag, { signal });
  canvas.addEventListener('keydown', key, { signal });
  root.addEventListener('keydown', key, { signal });
  render();

  return {
    dirty: () => draft.dirty,
    refresh: () => { if (!drag) draw(draft.items, selected, true); },
    destroy() {
      events.abort();
      if (drag && canvas.hasPointerCapture(drag.pointer)) canvas.releasePointerCapture(drag.pointer);
      canvas.classList.remove('home-editor-canvas');
      if (prevTab === null) canvas.removeAttribute('tabindex');
      else canvas.setAttribute('tabindex', prevTab);
      root.remove();
    },
  };
}
