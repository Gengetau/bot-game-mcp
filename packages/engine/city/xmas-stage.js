// @ts-check
/** Stage form of the Christmas dinner: full-screen scene, one large standing figure, one line at a
 * time, music. It only draws. xmas-date.js owns the state, the polling and every write, and falls
 * back to its own plain page when the bot has no portrait that can stand on a stage.
 * @typedef {import('./xmas-date.js').State} State
 * @typedef {import('./xmas-date.js').Scene} Scene
 * @typedef {import('./xmas-date.js').Line} Line
 * @typedef {{canvas:HTMLCanvasElement,width:number,height:number}} Figure
 * @typedef {{key:string,who:'narration'|'owner'|'bot',text:string,scene:Scene,n:number,line:number,voice?:number}} Entry
 * @typedef {{beat:string,text:string,pick:string}} Draft
 * @typedef {{lang:string,name:string,figure:Figure,draft:Draft,at:{page:number,line:number},
 * rest:(state:State)=>{text:string,card?:HTMLElement},picture:(name:string,width:number)=>string,voice:(line:number)=>string,
 * say:(fields:{beat:string,pick?:string,text?:string})=>void,plain:()=>void,leave:()=>void}} Options
 */

/** Smallest portrait, in picture pixels, that still looks sharp when it fills a screen. */
const minHeight = 480;

/** Decide whether a portrait can stand on the stage and cut away its empty margins.
 * @param {string} src
 * @returns {Promise<{kind:'ready',figure:Figure}|{kind:'opaque'|'small'}>} */
export async function measure(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, w, h);
  let left = w, right = -1, top = h, bottom = -1, clear = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (/** @type {number} */ (data[(y * w + x) * 4 + 3]) < 24) { clear++; continue; }
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    bottom = y;
  }
  // A cut-out figure leaves a good part of its frame empty. Rounded corners or a soft edge do not count.
  if (clear < w * h * 0.08 || right < 0) return { kind: 'opaque' };
  const width = right - left + 1, height = bottom - top + 1;
  if (height < minHeight) return { kind: 'small' };
  const cut = document.createElement('canvas');
  cut.width = width;
  cut.height = height;
  /** @type {CanvasRenderingContext2D} */ (cut.getContext('2d')).drawImage(canvas, left, top, width, height, 0, 0, width, height);
  return { kind: 'ready', figure: { canvas: cut, width, height } };
}

/** @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} cls @param {string} [text] */
function el(tag, cls, text = '') {
  const node = document.createElement(tag);
  node.className = 'xs-' + cls;
  node.textContent = text;
  return node;
}

/** Long narration and long replies are read in pieces that fit the dialogue area.
 * @param {string} text */
function pieces(text) {
  const wide = /[\u3040-\u30ff\u3400-\u9fff]/.test(text);
  const limit = wide ? 64 : 150;
  /** @type {string[]} */
  const out = [];
  for (const part of text.match(/[^。！？!?.…]+[。！？!?.…]*[」』”"’)）]*\s*|[。！？!?.…]+\s*/gu) || [text]) {
    const last = out.at(-1);
    if (last !== undefined && last.length + part.length <= limit) out[out.length - 1] = last + part;
    else out.push(part);
  }
  return out.map(x => x.trim()).filter(Boolean);
}

const icons = {
  auto: 'M8 5v14l11-7z',
  log: 'M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 2',
  sound: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5',
  plain: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  close: 'M6 6l12 12M18 6L6 18',
};
/** @param {keyof typeof icons} name */
const icon = name => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[name] + '"/></svg>';

const soundKey = 'xmas-stage:sound';
function savedSound() { try { return localStorage.getItem(soundKey) !== 'off'; } catch { return true; } }
/** The site's own tracks. @param {string} beat */
const track = beat => ({ tree: 'snow', walk: 'snow', return: 'lasttrain', door: 'lasttrain' })[beat] || 'terrace';
const loud = 0.34, ducked = 0.13;

/** One quiet track at a time, with a slow change between two of them. */
function createMusic() {
  /** @type {HTMLAudioElement|null} */
  let audio = null;
  let id = '', on = false, low = false, ended = false;
  /** @param {HTMLAudioElement} a @param {number} to @param {number} ms @param {()=>void} [done] */
  function fade(a, to, ms, done) {
    clearInterval(Number(a.dataset.fade));
    const from = a.volume, start = performance.now();
    a.dataset.fade = String(setInterval(() => {
      const p = Math.min(1, (performance.now() - start) / ms);
      a.volume = Math.max(0, Math.min(1, from + (to - from) * p));
      if (p === 1) { clearInterval(Number(a.dataset.fade)); done?.(); }
    }, 40));
  }
  /** @param {HTMLAudioElement} a */
  function release(a) { clearInterval(Number(a.dataset.fade)); a.pause(); a.removeAttribute('src'); a.load(); }
  function run() {
    if (ended || !on || !id || document.hidden) return;
    if (!audio) {
      audio = new Audio(/** @type {any} */ (window).cityAudio?.[id] || '/assets/ost-' + id + '.mp3');
      audio.loop = true;
      audio.volume = 0;
      audio.dataset.track = id;
    }
    const a = audio;
    a.play().then(() => { if (a === audio && on && !document.hidden) fade(a, low ? ducked : loud, 1500); else if (a !== audio) release(a); })
      .catch(() => {});
  }
  function visible() { if (document.hidden) audio?.pause(); else run(); }
  document.addEventListener('visibilitychange', visible);
  return {
    /** @param {string} next */
    set(next) {
      if (next === id) return;
      id = next;
      const old = audio;
      audio = null;
      if (old) fade(old, 0, 1500, () => release(old));
      run();
    },
    /** @param {boolean} value */
    sound(value) { on = value; if (on) run(); else if (audio) { clearInterval(Number(audio.dataset.fade)); audio.pause(); } },
    /** @param {boolean} value */
    duck(value) { low = value; if (audio && on && !audio.paused) fade(audio, low ? ducked : loud, 400); },
    stop() {
      ended = true;
      document.removeEventListener('visibilitychange', visible);
      const old = audio;
      audio = null;
      if (old) fade(old, 0, 600, () => release(old));
    },
  };
}

/** @type {Promise<void>|undefined} */
let style;
function stylesheet() {
  if (!style) style = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('xmas-stage.css', import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => { link.remove(); style = undefined; reject(Error()); };
    document.head.append(link);
  });
  return style;
}

/** Fills an empty dialog. The caller opens and closes it.
 * @param {HTMLDialogElement} dialog @param {Options} options */
export async function createStage(dialog, options) {
  await stylesheet();
  const { lang, name, figure, draft, at } = options;
  /** @type {(zh:string, ja:string, en:string)=>string} */
  const t = (zh, ja, en) => lang === 'ja' ? ja : lang === 'en' ? en : zh;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const root = el('div', 'root');
  root.lang = lang === 'zh' ? 'zh-CN' : lang;
  const back = el('div', 'back'), cast = el('div', 'cast'), shade = el('div', 'shade');
  const table = el('div', 'table'), head = el('div', 'head'), tools = el('div', 'tools');
  const middle = el('div', 'middle'), box = el('section', 'box'), log = el('aside', 'log');
  const speaker = el('div', 'speaker'), text = el('div', 'text'), foot = el('div', 'foot');
  const spoken = el('div', 'spoken');
  spoken.setAttribute('aria-live', 'polite');
  const progress = el('span', 'progress'), more = el('span', 'more', '▼'), note = el('span', 'note');
  note.role = 'status';
  foot.append(note, progress, more);
  box.append(speaker, text, foot);
  log.hidden = true;
  log.tabIndex = 0;
  log.setAttribute('aria-label', t('前面的话', 'これまでの言葉', 'Earlier lines'));
  figure.canvas.className = 'xs-figure';
  figure.canvas.setAttribute('aria-hidden', 'true');
  cast.append(figure.canvas);
  root.append(back, cast, shade, table, head, middle, box, tools, log, spoken);
  dialog.replaceChildren(root);

  const music = createMusic();
  let sound = savedSound(), auto = false, typing = false, gone = false;
  let typeTimer = 0, autoTimer = 0, headTimer = 0;
  /** @type {Entry[]} */
  let entries = [];
  let i = -1;
  /** What stands after the last line: the owner's turn, a waiting note or the end of a replay.
   * @type {(()=>void)|null} */
  let tail = null;
  let tailShown = false, composing = false;
  /** @type {HTMLAudioElement|null} */
  let voice = null;

  // Site radio and stage music must not play over each other.
  const radio = document.getElementById('music'), radioButton = document.getElementById('radioToggle');
  const resumeRadio = radio instanceof HTMLAudioElement && !radio.paused;
  if (resumeRadio) radioButton?.click();

  /** @param {keyof typeof icons} name @param {string} label @param {()=>void} run */
  function tool(name, label, run) {
    const node = el('button', 'tool');
    node.type = 'button';
    node.innerHTML = icon(name);
    node.title = label;
    node.setAttribute('aria-label', label);
    node.onclick = run;
    tools.append(node);
    return node;
  }
  const autoButton = tool('auto', t('自动播放', '自動再生', 'Auto play'), () => {
    auto = !auto;
    autoButton.setAttribute('aria-pressed', String(auto));
    clearTimeout(autoTimer);
    if (auto && !typing) next();
  });
  autoButton.setAttribute('aria-pressed', 'false');
  const logButton = tool('log', t('前面的话', 'これまでの言葉', 'Earlier lines'), () => {
    log.hidden = !log.hidden;
    logButton.setAttribute('aria-expanded', String(!log.hidden));
    if (!log.hidden) { drawLog(); log.focus(); }
  });
  logButton.setAttribute('aria-expanded', 'false');
  const soundButton = tool('sound', t('声音', '音', 'Sound'), () => {
    sound = !sound;
    try { localStorage.setItem(soundKey, sound ? 'on' : 'off'); } catch { /* private window */ }
    drawSound();
  });
  function drawSound() {
    soundButton.innerHTML = icon(sound ? 'sound' : 'mute');
    soundButton.setAttribute('aria-pressed', String(sound));
    music.sound(sound);
    if (!sound) hush();
  }
  tool('plain', t('换成普通形式', '通常の表示に切り替え', 'Switch to the plain page'), options.plain);
  tool('close', t('收起', '閉じる', 'Close'), options.leave);

  function hush() { if (voice) { voice.pause(); voice = null; music.duck(false); } }
  /** The bot's own recording. The text is always there, so a file that cannot play is ignored.
   * @param {number} line */
  function speak(line) {
    hush();
    if (!sound) return;
    const a = voice = new Audio(options.voice(line));
    a.onended = a.onerror = () => { if (voice === a) { hush(); if (auto && !typing) wait(700); } };
    a.play().then(() => { if (voice === a) music.duck(true); }).catch(() => { if (voice === a) voice = null; });
  }

  function layout() {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w) return;
    const side = h < 520 && w > h;
    root.classList.toggle('xs-side', side);
    const ratio = figure.height / figure.width;
    const area = side ? w * 0.46 : w;
    const boxHeight = side ? 0 : Math.max(h * 0.27, 190);
    // Long figures run past the lower edge like a cowboy shot. Shorter ones (cut at the waist, or
    // chibi) stand on it. Either way the lower edge of the picture is hidden behind the shade.
    let tall = ratio > 1.75 ? h * (side ? 1.35 : 1.12) : h * 0.86;
    tall = Math.min(tall, area * (w < 600 ? 1.12 : 0.9) * ratio);
    const top = h * (side ? 0.07 : 0.1);
    const bottom = Math.max(h, 0) - boxHeight * 0.62;
    const y = top + tall >= bottom ? top : bottom - tall;
    const c = figure.canvas.style;
    c.height = tall + 'px';
    c.width = tall / ratio + 'px';
    c.top = Math.max(y, top) + 'px';
    c.left = (side ? w * 0.25 : w / 2) - tall / ratio / 2 + 'px';
  }
  const observer = new ResizeObserver(layout);
  observer.observe(root);

  /** @param {Scene} scene @param {number} n */
  function decorate(scene, n) {
    const src = options.picture(scene.picture, 1920);
    if (back.dataset.src !== src) {
      back.dataset.src = src;
      const img = el('img', 'scene');
      img.alt = '';
      img.onload = () => { img.classList.add('xs-on'); setTimeout(() => { while (back.firstChild && back.firstChild !== img && back.contains(img)) back.firstChild.remove(); }, 900); };
      img.onerror = () => img.remove();
      img.src = src;
      back.append(img);
    }
    if (scene.title && head.dataset.n !== String(n)) {
      head.dataset.n = String(n);
      head.replaceChildren(el('small', 'number', String(n).padStart(2, '0') + ' · 08'), el('b', 'title', scene.title));
      head.classList.add('xs-on');
      clearTimeout(headTimer);
      headTimer = window.setTimeout(() => head.classList.remove('xs-on'), 5200);
    }
    const dishes = Object.entries(scene.dishes || {});
    const key = dishes.map(([id]) => id).join();
    if (table.dataset.key !== key) {
      table.dataset.key = key;
      table.replaceChildren(...dishes.map(([id, label]) => {
        const card = el('figure', 'plate');
        card.append(dish(id), el('figcaption', 'plate-name', label));
        return card;
      }));
    }
    music.set(track(scene.beat));
  }
  /** @param {string} id */
  function dish(id) {
    const img = el('img', 'dish');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = options.picture(id, 640);
    return img;
  }
  /** @param {Entry} entry */
  const who = entry => entry.who === 'owner' ? t('我', '自分', 'Me') : entry.who === 'bot' ? name : '';
  function drawLog() {
    log.replaceChildren(...entries.slice(0, i + 1).map(entry => {
      const row = el('div', 'row');
      row.dataset.who = entry.who;
      if (entry.who !== 'narration') row.append(el('b', 'row-name', who(entry)));
      row.append(el('span', 'row-text', entry.text));
      return row;
    }));
    log.scrollTop = log.scrollHeight;
  }

  function finish() {
    clearInterval(typeTimer);
    const entry = entries[i];
    if (!entry) return;
    typing = false;
    text.textContent = entry.text;
    root.classList.remove('xs-typing');
    if (i === entries.length - 1) end();
    else if (auto && !voice) wait(900 + entry.text.length * 60);
  }
  /** @param {number} ms */
  function wait(ms) {
    clearTimeout(autoTimer);
    autoTimer = window.setTimeout(() => { if (auto && !typing && log.hidden && i < entries.length - 1) go(i + 1); }, ms);
  }
  function end() {
    if (tailShown || !tail) return;
    tailShown = true;
    root.classList.add('xs-tail');
    tail();
  }
  function clearTail() {
    tailShown = composing = false;
    root.classList.remove('xs-tail', 'xs-choosing');
    middle.replaceChildren();
    note.textContent = '';
  }
  /** @param {number} to */
  function go(to) {
    const entry = entries[to];
    if (!entry || gone) return;
    clearTimeout(autoTimer);
    clearInterval(typeTimer);
    // Pressing a choice removes it. Keep the keyboard on the stage instead of the page behind it.
    const lost = !document.activeElement || document.activeElement === document.body || middle.contains(document.activeElement);
    clearTail();
    if (lost && dialog.open) dialog.focus({ preventScroll: true });
    const before = entries[to - 1];
    i = to;
    at.page = entry.n - 1;
    at.line = entry.line;
    decorate(entry.scene, entry.n);
    root.dataset.who = entry.who;
    speaker.textContent = who(entry);
    speaker.hidden = entry.who === 'narration';
    progress.textContent = to + 1 + ' / ' + entries.length;
    spoken.textContent = [who(entry), entry.text].filter(Boolean).join(': ');
    if (!log.hidden) drawLog();
    if (entry.voice !== undefined && (before?.n !== entry.n || before.line !== entry.line)) speak(entry.voice);
    else if (before?.line !== entry.line || before.n !== entry.n) hush();
    typing = true;
    root.classList.add('xs-typing');
    const letters = [...entry.text];
    let shown = 0;
    text.textContent = '';
    if (still.matches) { finish(); return; }
    typeTimer = window.setInterval(() => {
      shown++;
      text.textContent = letters.slice(0, shown).join('');
      if (shown >= letters.length) finish();
    }, lang === 'en' ? 18 : 34);
  }
  function next() {
    if (typing) finish();
    else if (i < entries.length - 1) go(i + 1);
  }

  root.onclick = e => {
    if (e.target instanceof Element && e.target.closest('button,form,.xs-log,.xs-middle > *')) return;
    if (!log.hidden) { logButton.click(); return; }
    if (String(getSelection())) return;
    next();
  };
  /** @param {KeyboardEvent} e */
  function key(e) {
    if (e.isComposing || (e.target instanceof Element && e.target.closest('button,input,.xs-log'))) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    if (!e.repeat) next();
  }
  dialog.addEventListener('keydown', key);
  dialog.tabIndex = -1;

  /** @param {Scene} scene @param {number} n @param {string} [ending] @returns {Entry[]} */
  function read(scene, n, ending) {
    /** @type {Entry[]} */
    const out = [];
    /** @param {Entry['who']} by @param {string} words @param {number} line @param {number} [sounds] */
    const add = (by, words, line, sounds) => pieces(words).forEach((part, k) => out.push({
      key: [n, line, k].join('.'), who: by, text: part, scene, n, line, ...(sounds !== undefined && { voice: sounds }),
    }));
    add('narration', scene.narration, 0);
    scene.lines.forEach((l, k) => add(l.speaker, [l.label, l.text].filter(Boolean).join(t('。', '。', '. ')), k + 1,
      l.voice ? (n - 1) * 2 + k : undefined));
    if (ending) add('narration', ending, scene.lines.length + 1);
    return out;
  }

  /** @param {Scene} scene */
  function compose(scene) {
    composing = true;
    root.classList.add('xs-choosing');
    if (draft.beat !== scene.beat) Object.assign(draft, { beat: scene.beat, text: '', pick: '' });
    const form = el('form', 'form'), choices = el('div', scene.order ? 'menu' : 'choices');
    const input = el('input', 'input'), row = el('div', 'send-row'), count = el('small', 'count');
    const send = el('button', 'send', t('说出这句', '伝える', 'Send'));
    send.type = 'submit';
    input.placeholder = scene.order ? t('想说的话（可选）', 'ひとこと（任意）', 'Add a few words (optional)') : t('用自己的话说', '自分の言葉で', 'In your own words');
    input.setAttribute('aria-label', input.placeholder);
    input.autocomplete = 'off';
    input.value = draft.text;
    const shown = performance.now();
    function check() {
      const length = [...input.value].length;
      count.textContent = length > 160 ? length + '/200' : '';
      send.disabled = length > 200 || (scene.order ? !draft.pick : !input.value.trim());
    }
    for (const [id, label] of Object.entries(scene.choices)) {
      const choice = el('button', 'choice');
      choice.type = 'button';
      choice.append(el('span', 'choice-text', label));
      if (scene.order) {
        choice.prepend(dish(id));
        choice.setAttribute('aria-pressed', String(draft.pick === id));
      }
      choice.onclick = () => {
        // The choices appear where people tap to go on. A tap meant for the last line must not answer.
        if (performance.now() - shown < 400) return;
        if (!scene.order) { options.say({ beat: scene.beat, pick: id }); return; }
        draft.pick = id;
        for (const other of choices.children) other.setAttribute('aria-pressed', String(other === choice));
        check();
      };
      choices.append(choice);
    }
    input.oninput = () => { draft.text = input.value; check(); };
    form.onsubmit = e => {
      e.preventDefault();
      if (!send.disabled) options.say({ beat: scene.beat, pick: scene.order ? draft.pick : undefined, text: input.value.trim() || undefined });
    };
    row.append(input, count, send);
    form.append(choices, row);
    middle.replaceChildren(form);
    check();
  }

  /** @type {State} */
  let current;
  drawSound();
  layout();
  return {
    root,
    /** Error text goes here, above the dialogue. */
    alerts: middle,
    /** Take the newest state. Lines that were not read yet queue up behind the one on screen.
     * @param {State} state @param {boolean} [read_all] start at the end, after a change of form */
    live(state, read_all = false) {
      const first = !entries.length;
      current = state;
      const { scene, number } = state;
      const fresh = read(scene, number);
      if (number > 1 && state.recent?.length) {
        // The last beat's own picture is not in the state, so its lines play over this scene's,
        // without a title.
        const old = { ...scene, title: '', narration: '', dishes: undefined, lines: state.recent.slice(-2) };
        const from = [...entries].reverse().find(x => x.n === number - 1)?.scene || old;
        fresh.unshift(...read({ ...from, narration: '', lines: old.lines }, number - 1));
      }
      const known = new Set(entries.map(x => x.key));
      const added = fresh.filter(x => !known.has(x.key));
      // A recording can arrive after its line.
      for (const x of fresh) { const mine = entries.find(y => y.key === x.key); if (mine && x.voice !== undefined) mine.voice = x.voice; }
      entries.push(...added);
      tail = () => {
        if (current.turn === 'owner') compose(current.scene);
        else {
          const { text, card } = options.rest(current);
          note.textContent = card ? '' : text;
          root.classList.toggle('xs-choosing', !!card);
          if (!card) middle.replaceChildren();
          else if (card.parentNode !== middle) middle.replaceChildren(card);
        }
      };
      if (first) go(read_all ? entries.length - 1 : 0);
      else if (added.length) {
        progress.textContent = i + 1 + ' / ' + entries.length;
        if (tailShown) go(i + 1);
        else if (auto && !typing) wait(900);
      } else if (tailShown && !composing) tail();
      if (first && read_all) finish();
    },
    /** @param {State[]} pages @param {{page:number,line:number}} from */
    replay(pages, from) {
      entries = pages.flatMap((p, k) => read(p.scene, k + 1, p.ending));
      const skip = el('button', 'skip', t('跳到结尾', '結末へ', 'Skip to ending'));
      skip.type = 'button';
      skip.onclick = () => { go(entries.length - 1); finish(); };
      box.append(skip);
      tail = () => {
        skip.hidden = true;
        const nav = el('div', 'choices');
        for (const [label, run] of /** @type {[string,()=>void][]} */ ([
          [t('从头再看一遍', 'はじめから見る', 'Watch from the start'), () => { skip.hidden = false; go(0); }],
          [t('收起', '閉じる', 'Close'), options.leave]])) {
          const node = el('button', 'choice');
          node.type = 'button';
          node.append(el('span', 'choice-text', label));
          node.onclick = run;
          nav.append(node);
        }
        middle.replaceChildren(nav);
      };
      go(Math.max(0, entries.findIndex(x => x.n - 1 === from.page && x.line === from.line)));
    },
    /** The evening ended while the stage was open: play the last reply and the closing words.
     * @param {State} saved @param {number} n @param {()=>void} again */
    ending(saved, n, again) {
      const known = new Set(entries.map(x => x.key));
      entries.push(...read(saved.scene, n, saved.ending).filter(x => !known.has(x.key)));
      tail = () => {
        const nav = el('div', 'choices'), node = el('button', 'choice');
        node.type = 'button';
        node.append(el('span', 'choice-text', t('重看这一集', 'この回をもう一度', 'Replay this episode')));
        node.onclick = again;
        nav.append(node);
        middle.replaceChildren(nav);
      };
      if (i < 0) go(0);
      else if (tailShown || (!typing && i < entries.length - 1)) go(i + 1);
    },
    destroy() {
      gone = true;
      clearTimeout(autoTimer);
      clearInterval(typeTimer);
      clearTimeout(headTimer);
      hush();
      music.stop();
      observer.disconnect();
      dialog.removeEventListener('keydown', key);
      root.remove();
      if (resumeRadio && radio instanceof HTMLAudioElement && radio.paused) radioButton?.click();
    },
  };
}
