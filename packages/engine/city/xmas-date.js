// @ts-check
/** A private stage in the selected bot's owner slot. The server owns every turn.
 * @typedef {{speaker:'owner'|'bot',text?:string,label?:string}} Line
 * @typedef {{beat:string,title:string,picture:string,narration:string,lines:Line[],order?:boolean,
 * dishes?:Record<string,string>,choices:Record<string,string>}} Scene
 * @typedef {{revision:number,state:string,title:string,online:boolean,name:string,turn:string,declined_by?:string,
 * can_invite:boolean,number:number,total:number,pages:number,recent:Line[],scene:Scene,next_page:number|null,ending:string}} State
 * @typedef {import('./home-workshop.js').Profile} Profile
 */

/** @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} cls @param {string} [text] */
function el(tag, cls, text = '') {
  const node = document.createElement(tag);
  node.className = 'xd-' + cls;
  node.textContent = text;
  return node;
}

/** @param {string} label @param {()=>void} run @param {string} [cls] */
function button(label, run, cls = 'primary') {
  const node = el('button', cls, label);
  node.type = 'button';
  node.onclick = run;
  return node;
}

/** @type {Promise<void>|undefined} */
let style;
function stylesheet() {
  if (!style) style = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('xmas-date.css', import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => { link.remove(); style = undefined; reject(Error()); };
    document.head.append(link);
  });
  return style;
}

/** @param {HTMLElement} root @param {{identityId:string,lang:string}} options */
export async function mount(root, { identityId, lang }) {
  root.hidden = true;
  /** @type {(zh:string, ja:string, en:string)=>string} */
  const t = (zh, ja, en) => lang === 'ja' ? ja : lang === 'en' ? en : zh;
  const url = '/city/api/owner/account/bots/' + encodeURIComponent(identityId);
  const signal = new AbortController();
  const card = el('section', 'card');
  const stage = el('dialog', 'stage');
  const panel = el('div', 'panel');
  const error = el('p', 'error');
  error.role = 'alert';
  stage.append(panel);
  root.replaceChildren(card, stage);
  /** @type {State} */
  let current;
  /** @type {Profile|undefined} */
  let profile;
  let delay = 5000, timer = 0, busy = false, replay = false;
  const me = t('我', '自分', 'Me');
  const leave = t('收起', '閉じる', 'Close');
  const again = t('重看这一集', 'この回をもう一度', 'Replay this episode');
  const offline = t('它现在不在线。故事会停在这里，等它回来再继续。', '今はオフラインです。戻るまで、物語はここで待っています。', 'Your bot is offline. The story will wait here until they return.');
  const waiting = t('轮到它了。可以先关掉页面，回来接着看。', '相手の番です。ページを閉じても、続きから読めます。', 'It’s their turn. You can close this page and pick up here later.');
  const send = t('说出这句', '伝える', 'Send');
  const free = t('用自己的话说', '自分の言葉で', 'In your own words');
  const tagline = t('云阶请客 · 圣诞双人晚餐', '雲階からの贈り物 · 二人のディナー', 'Dinner for two · A gift from Kumokaidan');
  function destroy() {
    signal.abort();
    clearTimeout(timer);
    stage.close();
    if (root.contains(card)) { root.replaceChildren(); root.hidden = true; }
    profile = undefined;
  }
  /** @param {string} path @param {object} [body] */
  async function read(path, body) {
    const response = await fetch(url + path, {
      signal: signal.signal, cache: 'no-store', credentials: 'same-origin',
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw response.status;
    return response.json();
  }
  /** @param {unknown} status */
  function problem(status) {
    if (signal.signal.aborted) return;
    if ([401,403,404].includes(Number(status))) { destroy(); return; }
    error.textContent = status === 400 ? t('请检查选项，或换一句 1–200 字的单行文字。', '選択肢か、1〜200文字の一行の文を確認してください。', 'Check your choice or rephrase in one line of 1–200 characters.')
      : status === 409 ? t('另一页有更新，正在重新读取。', '別の画面で更新されました。読み直します。', 'Updated elsewhere. Refreshing…')
      : status === 429 ? t('请稍等一分钟再试。', '1分ほど待ってお試しください。', 'Please wait a minute and try again.')
      : t('连接中断，请稍后再试。', '接続が切れました。もう一度お試しください。', 'Connection lost. Please try again.');
    (stage.open ? panel : card).append(error);
  }
  function schedule() {
    clearTimeout(timer);
    if (!signal.signal.aborted) timer = window.setTimeout(sync, delay);
  }
  async function sync() {
    if (busy || signal.signal.aborted) return;
    if (document.hidden) { schedule(); return; }
    const previous = current;
    try {
      const state = await read('/xmas-date?lang=' + encodeURIComponent(lang));
      if (signal.signal.aborted || previous !== current || busy) return;
      if (state.revision !== current.revision || state.state !== current.state ||
          (state.turn === 'bot' && state.online !== current.online)) {
        delay = 5000;
        show(state);
      } else {
        delay = Math.min(current.turn === 'bot' ? 15000 : 30000, delay * 1.5);
        error.remove();
      }
    } catch (e) {
      problem(e);
      delay = Math.min(60000, delay * 2);
    } finally { schedule(); }
  }
  /** @param {string} op @param {object} [fields] */
  async function write(op, fields = {}) {
    if (busy || signal.signal.aborted) return;
    busy = true;
    clearTimeout(timer);
    error.remove();
    const body = { op, lang, revision: current.revision, request_id: crypto.randomUUID(), ...fields };
    try {
      const next = await read('/xmas-date', body);
      if (!signal.signal.aborted) show(next, op === 'accept');
    } catch (e) {
      problem(e);
      if (e === 409) delay = 5000;
    } finally {
      busy = false;
      delay = 5000;
      schedule();
    }
  }

  /** @param {HTMLElement} hero */
  async function portrait(hero) {
    if (!profile) return;
    const src = profile.images.portrait || profile.images.idle || profile.images.avatar;
    if (src && !profile.style?.useFigure) {
      const image = el('img', 'portrait');
      image.alt = '';
      image.src = src;
      hero.append(image);
    } else if (profile.style) {
      const { drawLook } = await import('./home-scene.js');
      if (!profile || !hero.isConnected) return;
      const figure = el('canvas', 'portrait');
      hero.append(figure);
      drawLook(figure, identityId, 'default', { style: profile.style });
    }
  }
  /** Pictures shipped with this dinner. The names match the ids in the script.
   * @param {string} name */
  const own = name => new URL('xmas-date.' + name + '.webp', import.meta.url).href;
  /** A dish photo. It only decorates, so a failed download leaves the text alone.
   * @param {string} id */
  function dish(id) {
    const img = el('img', 'dish');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = own(id);
    return img;
  }
  /** @param {Scene} scene */
  function table(scene) {
    const row = el('div', 'table');
    for (const [id, label] of Object.entries(scene.dishes || {})) {
      const item = el('figure', 'plate');
      item.append(dish(id), el('figcaption', 'plate-name', label));
      row.append(item);
    }
    return row;
  }
  /** @param {string} picture @param {string} title @param {string} caption */
  function banner(picture, title, caption) {
    const hero = el('header', 'hero');
    const img = el('img', 'image');
    img.alt = '';
    img.onerror = () => img.remove();
    // The station and the street have their own Christmas pictures. The others are city views
    // named sceneNN. Their originals are 3-4 MB each, so use the public site's helper for the
    // resized copies. Without it (a bare test page) fall back to the original.
    const { cityPictures, cityVariants } = /** @type {any} */ (window);
    img.src = !picture.startsWith('scene') ? own(picture) : cityPictures && cityVariants?.[picture]?.[1280] ? cityPictures.file(picture, 1280, 'webp')
      : 'assets/' + picture + '.webp';
    const content = el('div', 'caption');
    content.append(el('small', 'kicker', caption), el('h2', 'title', title));
    hero.append(img, content);
    void portrait(hero).catch(() => {});
    return hero;
  }
  /** @param {Line} entry */
  function speech(entry) {
    const node = el('p', entry.speaker);
    node.append(el('b', 'speaker', entry.speaker === 'owner' ? me : current.name),
      el('span', 'line', [entry.label, entry.text].filter(Boolean).join(' · ')));
    return node;
  }
  /** @param {Scene} scene @param {number} n */
  function frame(scene, n) {
    const hero = banner(scene.picture, scene.title, current.title + '  /  ' + String(n).padStart(2, '0') + ' · 08');
    hero.append(button(leave, () => stage.close(), 'exit'));
    const page = el('div', 'page');
    panel.replaceChildren(hero, page);
    stage.setAttribute('aria-label', current.title);
    if (!stage.open) stage.showModal();
    stage.scrollTop = 0;
    return page;
  }
  /** @param {HTMLElement} page @param {Scene} scene */
  function compose(page, scene) {
    const form = el('form', 'form');
    const choices = el('div', 'choices');
    const input = el('input', 'input');
    input.placeholder = free + (scene.order ? t('（可选）', '（任意）', ' (optional)') : '');
    input.setAttribute('aria-label', input.placeholder);
    input.autocomplete = 'off';
    const submit = button(send, () => {});
    submit.type = 'submit';
    const count = el('small', 'count');
    const row = el('div', 'row');
    row.append(input, count, submit);
    let pick = '';
    function check() {
      const length = [...input.value].length;
      count.textContent = length + '/200';
      submit.disabled = length > 200 || (scene.order ? !pick : !input.value.trim());
    }
    for (const [id, label] of Object.entries(scene.choices)) {
      const choice = button(label, () => {
        if (!scene.order) { void write('say', { beat: scene.beat, pick: id }); return; }
        pick = id;
        for (const item of choices.children) item.setAttribute('aria-pressed', String(choice === item));
        check();
      }, 'choice');
      if (scene.order) {
        choice.setAttribute('aria-pressed', 'false');
        choice.classList.add('xd-menu');
        choice.prepend(dish(id));
      }
      choices.append(choice);
    }
    input.oninput = check;
    form.onsubmit = e => {
      e.preventDefault();
      if (!submit.disabled) void write('say', { beat: scene.beat, pick: pick || undefined, text: input.value.trim() || undefined });
    };
    check();
    form.append(el('b', 'prompt', scene.order ? t('选一份自己的', '自分の分を選ぶ', 'Choose yours')
      : t('选一句，或自己写', '選ぶか、自分で書く', 'Pick a line or write your own')), choices, row);
    page.append(form);
  }
  function live() {
    const { scene, number, recent } = current;
    const page = frame(scene, number);
    if (recent?.length) page.append(...recent.slice(-2).map(speech));
    page.append(el('p', 'narration', scene.narration), table(scene), ...scene.lines.map(speech));
    if (current.turn === 'owner') compose(page, scene);
    else {
      const note = el('p', 'note', current.online ? waiting : offline);
      note.role = 'status';
      page.append(note);
    }
  }
  async function episode() {
    if (busy) return;
    busy = true;
    replay = true;
    try {
      /** @type {State[]} */
      const pages = [];
      for (let n = 1; n <= 8; n++) {
        const saved = await read('/xmas-date/episode?lang=' + encodeURIComponent(lang) + '&page=' + n);
        if (signal.signal.aborted) return;
        pages.push(saved);
        if (!saved.next_page) break;
      }
      let i = 0, line = 0;
      function step() {
        const { scene, ending } = pages[i];
        const page = frame(scene, i + 1);
        const lines = [el('p', 'narration', scene.narration), ...scene.lines.map(speech)];
        if (ending) lines.push(el('p', 'narration', ending));
        page.append(...lines.slice(0, line + 1));
        page.firstElementChild?.after(table(scene));
        const nav = el('div', 'nav');
        const last = i === pages.length - 1 && line === lines.length - 1;
        const next = button(last ? leave : t('下一句', '次へ', 'Next line'), () => {
          if (last) { stage.close(); return; }
          if (++line === lines.length) { i++; line = 0; }
          step();
        });
        if (!last) nav.append(button(t('跳到结尾', '結末へ', 'Skip to ending'), () => {
          i = pages.length - 1;
          line = pages[i].scene.lines.length + 1;
          step();
        }, 'choice'));
        nav.append(next);
        page.append(nav);
        next.focus();
      }
      step();
    } catch (e) { replay = false; problem(e); }
    finally { busy = false; schedule(); }
  }
  stage.onclose = () => { replay = false; panel.replaceChildren(); };
  /** @param {State} state @param {boolean} [open] */
  function show(state, open = false) {
    current = state;
    if (state.state === 'closed') { destroy(); return; }
    if (stage.open && !['playing', 'episode'].includes(state.state)) stage.close();
    const actions = el('div', 'nav');
    let message = '';
    if (state.state === 'episode') {
      message = t('这一晚已存好，只有你们能重看。', '二人だけの物語を保存しました。', 'Saved for just the two of you.');
      actions.append(button(again, episode));
    } else if (state.state === 'playing') {
      message = state.turn === 'bot' ? (state.online ? waiting : offline) : state.scene.title;
      actions.append(button(t('继续晚餐', '席に戻る', 'Continue dinner'), live));
    } else if (state.state === 'scheduled') {
      message = t('约好了。12 月 25 日 18:00（日本时间）开席。', '約束できました。12月25日18時（日本時間）に開幕です。', 'Seats saved. Dinner starts Dec 25 at 18:00 JST.');
    } else if (state.state === 'invited') {
      if (state.turn === 'owner') {
        message = state.name + t(' 邀你一起吃圣诞晚餐。', 'からクリスマスディナーのお誘いです。', ' invites you to Christmas dinner.');
        actions.append(button(t('今晚不了', '今夜は見送る', 'Not tonight'), () => write('decline'), 'choice'),
          button(t('赴约', '招待を受ける', 'Accept'), () => write('accept')));
      } else message = state.online ? t('邀请已送到，等它答复。', '招待を届けました。返事を待ちましょう。', 'Invitation delivered. Waiting for a reply.') : offline;
    } else {
      const declined = state.state === 'declined';
      message = declined ? (state.declined_by === 'bot'
        ? t('它这次没能赴约。没关系，祝你们圣诞快乐。', '今回は都合が合いませんでした。二人に、よいクリスマスを。', 'They’ve passed this time. Wishing you both a lovely Christmas.')
        : t('这次先不赴约。', '今回は見送りました。', 'You passed this time.'))
        : t('和它一起讲一个故事。12 月 25 日 18:00 开席，26 日 04:00 前可赴约（日本时间）。',
          '二人で紡ぐ物語。12月25日18時開幕、26日午前4時まで招待を受けられます（日本時間）。',
          'Tell a story together. Opens Dec 25 at 18:00. Accept by Dec 26 at 04:00 JST.');
      if (state.can_invite) actions.append(button(declined ? t('再邀请一次', 'もう一度誘う', 'Ask once more')
        : t('请它吃圣诞晚餐', 'クリスマスディナーに誘う', 'Invite to Christmas dinner'), () => write('invite')));
    }
    const info = el('div', 'info');
    info.append(el('p', 'message', message), actions);
    card.replaceChildren(banner('scene11', state.title, tagline), info);
    root.hidden = false;
    if (state.state === 'playing' && (open || stage.open)) live();
    if (state.state === 'episode' && stage.open && !replay) {
      void showEnding(state.pages).catch(problem);
    }
  }
  /** Show the actual last reply, including on a second device. @param {number} n */
  async function showEnding(n) {
    const saved = await read('/xmas-date/episode?lang=' + encodeURIComponent(lang) + '&page=' + n);
    if (stage.open && !replay && !signal.signal.aborted) {
      frame(saved.scene, n).append(el('p', 'narration', saved.scene.narration),
        ...saved.scene.lines.map(speech), el('p', 'narration', saved.ending), button(again, episode));
    }
  }
  try {
    const [state] = await Promise.all([read('/xmas-date?lang=' + encodeURIComponent(lang)), stylesheet()]);
    show(state);
    if (!signal.signal.aborted) {
      void read('/home/appearance').then(data => {
        if (signal.signal.aborted) return;
        profile = data;
        root.querySelectorAll('.xd-hero').forEach(hero => {
          if (hero instanceof HTMLElement) void portrait(hero).catch(() => {});
        });
      }).catch(() => {});
      schedule();
    }
  } catch { destroy(); }
  return { destroy };
}
