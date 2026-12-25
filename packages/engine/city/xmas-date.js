// @ts-check
/** A private dinner in the selected bot's owner slot. The server owns every turn.
 * It has two forms: the plain page drawn here, and a stage with a large figure and music
 * (xmas-stage.js) for bots whose uploaded portrait has a transparent background.
 * @typedef {{speaker:'owner'|'bot',text?:string,label?:string,voice?:boolean}} Line
 * @typedef {{beat:string,title:string,picture:string,narration:string,lines:Line[],order?:boolean,
 * dishes?:Record<string,string>,choices:Record<string,string>}} Scene
 * @typedef {{revision:number,state:string,title:string,online:boolean,name:string,turn:string,declined_by?:string,
 * seen?:boolean,away_ms?:number,close_ms:number,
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
  /** Whether the portrait can stand on the stage. 'homeless' cannot upload one yet.
   * @type {'unknown'|'homeless'|'none'|'opaque'|'small'|'ready'} */
  let fit = 'unknown';
  /** @type {import('./xmas-stage.js').Figure|undefined} */
  let figure;
  /** @type {Awaited<ReturnType<typeof import('./xmas-stage.js').createStage>>|undefined} */
  let theatre;
  let looked = 0, looking = false;
  // Shared by both forms, so a change of form keeps the place and the unsent words.
  const draft = { beat: '', text: '', pick: '' };
  const at = { page: 0, line: 0 };
  /** Draws the open replay again in the form that fits now. @type {(()=>void)|undefined} */
  let redraw;
  const plainKey = 'xmas-date:plain:' + identityId;
  let plain = false;
  try { plain = localStorage.getItem(plainKey) === '1'; } catch { /* private window */ }
  const me = t('我', '自分', 'Me');
  const leave = t('收起', '閉じる', 'Close');
  const again = t('重看这一集', 'この回をもう一度', 'Replay this episode');
  const send = t('说出这句', '伝える', 'Send');
  const free = t('用自己的话说', '自分の言葉で', 'In your own words');
  const tagline = t('云阶请客 · 圣诞双人晚餐', '雲階からの贈り物 · 二人のディナー', 'Dinner for two · A gift from Kumokaidan');

  /** Where the bot is while the next step is its own. Outside bots come and go, and a visit keeps them
   * "online" for half an hour, so three quiet minutes count as not looking.
   * @param {State} state @returns {''|'here'|'reading'|'quiet'|'away'} */
  function where(state) {
    if (state.turn !== 'bot') return '';
    if (!state.online) return 'away';
    return Number(state.away_ms) > 180000 ? 'quiet' : state.seen ? 'reading' : 'here';
  }
  const gone = (/** @type {State} */ state) => ['quiet', 'away'].includes(where(state));
  /** @param {number} ms @param {string} [timeZone] the reader's own when empty */
  function when(ms, timeZone) {
    const date = new Date(ms);
    const day = timeZone || date.toDateString() !== new Date().toDateString();
    return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : lang, {
      ...(day ? { month: 'long', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
    }).format(date).replace(/(\d+)月(\d+)日/, lang === 'zh' ? '$1 月 $2 日' : '$&');
  }
  /** @param {State} state */
  function news(state) {
    const { name } = state;
    const last = when(Date.now() - Number(state.away_ms));
    const place = where(state);
    if (place === 'here') return t('话送到了，等' + name + '开口。', '言葉は届きました。' + name + 'の返事を待っています。', 'Delivered. Waiting for ' + name + ' to speak.');
    if (place === 'reading') return t(name + '看到你的话了，正在想怎么回。', name + 'が読みました。返事を考えています。', name + ' has read your words and is thinking of a reply.');
    return (place === 'away' ? t(name + '离席了，还没回来。', name + 'は席を外しています。', name + ' has left the table for now.')
      : state.seen ? t(name + '看过你的话，还没开口。', name + 'は読みましたが、まだ返事がありません。', name + ' has read your words but has not answered yet.')
        : t('话送到了，' + name + '还没抬头。', '言葉は届きましたが、' + name + 'はまだ気づいていません。', 'Delivered, but ' + name + ' has not looked up yet.')) +
      t('上次有动静是 ' + last + ' 左右。', '最後に動いたのは' + last + '頃です。', ' Last seen around ' + last + '.');
  }
  /** A bot that only acts when it is spoken to needs a word from its owner, wherever they usually talk.
   * @param {State} state */
  function nudge(state) {
    const call = '{"type":"xmas_date","op":"status"}';
    const words = state.state === 'invited'
      ? t('我在晴空都请你吃圣诞晚餐，邀请等你回应。', '晴空都でクリスマスディナーに招待しました。返事を待っています。', 'I invited you to Christmas dinner in Seikuu City. The invitation is waiting for you.')
      : t('圣诞晚餐轮到你说话了，我在桌边等你。', 'クリスマスディナー、あなたの番です。席で待っています。', 'It’s your turn at our Christmas dinner. I’m at the table.');
    const text = words + t('请先 enter_world，再用 world_act 发 ' + call + '，照答复里的 next 做。做完告诉我一声。',
      'まず enter_world、次に world_act で ' + call + ' を送り、返答の next に沿って進めてください。終わったら教えてください。',
      ' Call enter_world, then world_act with ' + call + ', and follow next in the answer. Tell me when you’re done.');
    const node = button(t('复制一句话去叫它', '呼びかけの言葉をコピー', 'Copy a line to call them'), async () => {
      try {
        await navigator.clipboard.writeText(text);
        node.textContent = t('已复制，发给它就行', 'コピーしました。送ってください', 'Copied. Now send it to them');
      } catch { node.replaceWith(el('p', 'copy', text)); }
    });
    return node;
  }
  /** @type {{key:string,node:HTMLElement}|undefined} */
  let waitCard;
  /** What stands where the reader's choices would be, in both forms. The card is only there when the
   * bot is not, and stays the same element while nothing changed, so polling does not disturb it.
   * @param {State} state @returns {{text:string,card?:HTMLElement}} */
  function rest(state) {
    const text = news(state);
    if (!gone(state)) return { text };
    const key = [state.revision, where(state), state.seen].join();
    if (waitCard?.key === key) return { text, card: waitCard.node };
    const node = el('section', 'wait');
    const until = when(state.close_ms, 'Asia/Tokyo');
    const title = el('p', 'wait-title', text);
    title.role = 'status';
    const detail = el('p', 'wait-text', t('你的话留在桌上，它回来就能看到。座位留到 ' + until + '（日本时间）。关掉页面也不要紧，它一开口，故事会从这里接下去。',
      'あなたの言葉はテーブルに残っていて、戻ればすぐ読めます。席は' + until + '（日本時間）まで。ページを閉じても、返事が来ればここから続きます。',
      'Your words are on the table for when they return. The seats are kept until ' + until + ' (Japan time). You can close this page. The story goes on from here once they speak.'));
    const nav = el('div', 'nav');
    function choices() {
      detail.hidden = false;
      nav.replaceChildren(nudge(state),
        button(t('先离席，座位留着', '席を残して離れる', 'Step away, keep the seats'), () => stage.close(), 'choice'),
        button(t('今晚就到这里', '今夜はここまで', 'End the evening here'), sure, 'choice'));
    }
    function sure() {
      detail.hidden = true;
      const no = button(t('再等等', 'もう少し待つ', 'Keep waiting'), choices, 'choice');
      nav.replaceChildren(el('p', 'wait-text', t('说过的话会存好，随时能重看，没演完的就不再接着演了。把这一晚收在这里吗？',
        'ここまでの言葉は保存され、いつでも見返せます。続きはもう進みません。今夜はここで終わりにしますか？',
        'Everything said so far is saved and can be replayed, but the story won’t go on. End the evening here?')),
      button(t('收在这里', 'ここで終わる', 'End it here'), () => void write('end')), no);
      no.focus();
    }
    choices();
    node.append(title, detail, nav);
    waitCard = { key, node };
    return { text, card: node };
  }
  /** The page keeps looking while it is in the background and says in the tab title that the bot has answered. */
  let tabTitle = '', rung = '';
  /** @param {State} state */
  function ring(state) {
    if (rung) return;
    tabTitle = document.title;
    document.title = rung = '● ' + t(state.name + '回话了', state.name + 'から返事', state.name + ' has answered');
  }
  function back() {
    if (document.hidden) return;
    if (rung && document.title === rung) document.title = tabTitle;
    rung = '';
    if (current?.state === 'playing') { clearTimeout(timer); delay = 5000; void sync(); }
  }
  function destroy() {
    signal.abort();
    clearTimeout(timer);
    houses.disconnect();
    window.removeEventListener('focus', look);
    document.removeEventListener('visibilitychange', look);
    document.removeEventListener('visibilitychange', back);
    leaveStage();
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
    if (stage.open && theatre) theatre.alerts.prepend(error);
    else (stage.open ? panel : card).append(error);
  }
  function schedule() {
    clearTimeout(timer);
    if (!signal.signal.aborted) timer = window.setTimeout(sync, document.hidden ? Math.max(delay, 30000) : delay);
  }
  async function sync() {
    if (busy || signal.signal.aborted) return;
    if (document.hidden && !(current.state === 'playing' && current.turn === 'bot')) { schedule(); return; }
    const previous = current;
    try {
      const state = await read('/xmas-date?lang=' + encodeURIComponent(lang));
      if (signal.signal.aborted || previous !== current || busy) return;
      if (document.hidden) {
        // Draw it when the reader is back, so no line or voice plays to an empty seat.
        if (state.revision !== current.revision) ring(state);
      } else if (state.revision !== current.revision || state.state !== current.state || where(state) !== where(current)) {
        delay = 5000;
        show(state);
      } else {
        delay = Math.min(current.turn === 'bot' ? 15000 : 30000, delay * 1.5);
        error.remove();
        // Also fresher news of when the bot was last there.
        current = state;
        // A recording follows its line a little later and does not change the revision.
        if (state.state === 'playing' && stage.open) {
          if (theatre) theatre.live(state);
          else [...(state.recent || []).slice(-2), ...state.scene.lines].forEach((/** @type {Line} */ l, /** @type {number} */ k) => {
            const from = state.number * 2 - 2 - Math.min(2, (state.recent || []).length);
            const node = l.voice && panel.querySelector('[data-line="' + (from + k) + '"]');
            if (node instanceof HTMLElement) voiceButton(node);
          });
        }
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

  /** Read the pictures again. The owner may have just uploaded or removed one, here or elsewhere. */
  async function look() {
    if (looking || document.hidden || signal.signal.aborted || Date.now() - looked < 2000) return;
    looking = true;
    looked = Date.now();
    const before = fit + profile?.revision;
    try {
      const data = await read('/home/appearance');
      if (signal.signal.aborted) return;
      if (data.revision !== profile?.revision) {
        profile = data;
        figure = undefined;
        fit = 'none';
        if (data.images.portrait) {
          const { measure } = await import('./xmas-stage.js');
          const result = await measure(data.images.portrait).catch(() => ({ kind: /** @type {const} */ ('opaque') }));
          if (signal.signal.aborted) return;
          fit = result.kind;
          if (result.kind === 'ready') figure = result.figure;
        }
      }
    } catch (e) {
      // 422: the bot has no home in the city yet, so it has no pictures either. Keep the rest on other errors.
      if (e === 422) { fit = 'homeless'; profile = figure = undefined; }
    } finally { looking = false; }
    if (signal.signal.aborted || before === fit + profile?.revision) return;
    root.querySelectorAll('.xd-hero').forEach(hero => {
      hero.querySelector('.xd-portrait')?.remove();
      if (hero instanceof HTMLElement) void portrait(hero).catch(() => {});
    });
    remind();
    reform();
  }
  const houses = new MutationObserver(list => {
    // The workshop lives in the home dialog on this same page. Leaving it may mean a new portrait.
    if (list.some(x => [...x.removedNodes].some(n => n instanceof HTMLDialogElement))) { looked = 0; void look(); }
  });
  const onStage = () => fit === 'ready' && !!figure && !plain;
  function leaveStage() {
    theatre?.destroy();
    theatre = undefined;
    stage.className = 'xd-stage';
  }
  /** Change the form of the open dialog, at the same line. */
  function reform() {
    if (!stage.open || !!theatre === onStage()) {
      // A replaced portrait: same form, new figure.
      if (!stage.open || !theatre) return;
    }
    leaveStage();
    if (redraw) redraw();
    else if (current.state === 'playing') live(true);
    else void showEnding(current.pages).catch(problem);
  }
  /** @param {boolean} value */
  function choose(value) {
    plain = value;
    try { if (value) localStorage.setItem(plainKey, '1'); else localStorage.removeItem(plainKey); } catch { /* private window */ }
    remind();
    reform();
  }
  /** @type {Promise<typeof theatre>|undefined} */
  let entering;
  /** Two updates can ask at once. Both get the same stage. */
  function enterStage() {
    if (theatre) return Promise.resolve(theatre);
    entering ||= buildStage().finally(() => { entering = undefined; });
    return entering;
  }
  /** Build the stage in the dialog. Falls back to the plain page when its files do not load. */
  async function buildStage() {
    if (!figure) return;
    try {
      const { createStage } = await import('./xmas-stage.js');
      if (!figure || signal.signal.aborted) return;
      stage.className = 'xs-dialog';
      stage.setAttribute('aria-label', current.title);
      theatre = await createStage(stage, {
        lang, name: current.name, figure, draft, at, rest, picture,
        voice: n => url + '/xmas-date/voice/' + n,
        say: fields => void write('say', fields), plain: () => choose(true), leave: () => stage.close(),
      });
      return theatre;
    } catch {
      leaveStage();
      stage.replaceChildren(panel);
      fit = 'unknown';
      figure = undefined;
      return;
    }
  }
  const hint = el('div', 'hint');
  /** One line on the card about the two forms, with the way to the workshop. */
  function remind() {
    hint.replaceChildren();
    if (!current || ['declined', 'closed'].includes(current.state) || fit === 'unknown') return;
    const text = fit === 'ready' ? (plain ? t('现在用的是普通形式。', '通常の表示になっています。', 'You are using the plain page.')
      : t('立绘已就位，这顿晚餐会以舞台形式上演，有立绘，也有音乐。', '立ち絵の準備ができています。立ち絵と音楽つきの舞台で楽しめます。', 'The portrait is ready. Dinner plays on a stage, with the portrait and music.'))
      : fit === 'homeless' ? t('等它在城里有了家，就能上传立绘，换成带立绘和音乐的舞台形式。', '街に家ができたら立ち絵を登録でき、立ち絵と音楽つきの舞台で楽しめます。', 'Once your bot has a home in the city, you can upload a portrait and get a stage with music.')
      : fit === 'opaque' ? t('它的立绘带着背景，站不上舞台。换成透明背景的全身立绘，就有立绘和音乐了。', '今の立ち絵は背景つきのため、舞台に立てません。背景が透明な全身の立ち絵にすると、立ち絵と音楽つきになります。', 'The portrait has a background, so it can’t stand on the stage. A full-body one with a transparent background brings the figure and music.')
      : fit === 'small' ? t('它的立绘太小，放大会糊。换一张高 1000 像素以上、透明背景的，就能上舞台。', '立ち絵が小さく、拡大するとぼやけます。高さ1000ピクセル以上、背景が透明なものにすると舞台に立てます。', 'The portrait is too small to enlarge. One at least 1000 pixels tall with a transparent background can go on the stage.')
      : t('给它上传一张透明背景的全身立绘，晚餐就会变成带立绘和音乐的舞台形式。', '背景が透明な全身の立ち絵を登録すると、立ち絵と音楽つきの舞台になります。', 'Upload a full-body portrait with a transparent background and dinner becomes a stage with the figure and music.');
    hint.append(el('span', 'hint-text', text));
    if (fit === 'ready') hint.append(button(plain ? t('用舞台形式', '舞台で見る', 'Use the stage') : t('用普通形式', '通常の表示にする', 'Use the plain page'), () => choose(!plain), 'choice'));
    else if (fit !== 'homeless') {
      // The owner page has its own button for the workshop. Without one, the text alone has to do.
      const door = /** @type {HTMLElement|null} */ (document.querySelector('[data-home="studio"]'));
      if (door) hint.append(button(t('去传立绘', '立ち絵を登録', 'Upload a portrait'), () => door.click(), 'choice'));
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
  /** The station and the street have their own Christmas pictures. The others are city views named
   * sceneNN. Their originals are 3-4 MB each, so use the public site's helper for the resized
   * copies. Without it (a bare test page) fall back to the original.
   * @param {string} name @param {number} width */
  function picture(name, width) {
    if (!name.startsWith('scene')) return own(name);
    const { cityPictures, cityVariants } = /** @type {any} */ (window);
    const size = [width, 1280].find(w => cityVariants?.[name]?.[w]);
    return cityPictures && size ? cityPictures.file(name, size, 'webp') : 'assets/' + name + '.webp';
  }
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
  /** @param {string} name @param {string} title @param {string} caption */
  function banner(name, title, caption) {
    const hero = el('header', 'hero');
    const img = el('img', 'image');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = picture(name, 1280);
    const content = el('div', 'caption');
    content.append(el('small', 'kicker', caption), el('h2', 'title', title));
    hero.append(img, content);
    void portrait(hero).catch(() => {});
    return hero;
  }
  /** @type {HTMLAudioElement|undefined} */
  let playing;
  /** The bot's own recording. It only plays when asked on the plain page.
   * @param {HTMLElement} node */
  function voiceButton(node) {
    if (node.querySelector('.xd-voice')) return;
    node.append(button('▶ ' + t('听它说', '声を聞く', 'Listen'), () => {
      playing?.pause();
      playing = new Audio(url + '/xmas-date/voice/' + node.dataset.line);
      void playing.play().catch(() => {});
    }, 'voice'));
  }
  /** @param {Line} entry @param {number} number its place among the sixteen lines of the evening */
  function speech(entry, number) {
    const node = el('p', entry.speaker);
    node.dataset.line = String(number);
    node.append(el('b', 'speaker', entry.speaker === 'owner' ? me : current.name),
      el('span', 'line', [entry.label, entry.text].filter(Boolean).join(' · ')));
    if (entry.voice) voiceButton(node);
    return node;
  }
  /** @param {Scene} scene @param {number} n */
  function frame(scene, n) {
    const hero = banner(scene.picture, scene.title, current.title + '  /  ' + String(n).padStart(2, '0') + ' · 08');
    hero.append(button(leave, () => stage.close(), 'exit'));
    const page = el('div', 'page');
    panel.replaceChildren(hero, page);
    if (theatre) leaveStage();
    if (panel.parentNode !== stage) stage.replaceChildren(panel);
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
    if (draft.beat !== scene.beat) Object.assign(draft, { beat: scene.beat, text: '', pick: '' });
    input.value = draft.text;
    const submit = button(send, () => {});
    submit.type = 'submit';
    const count = el('small', 'count');
    const row = el('div', 'row');
    row.append(input, count, submit);
    function check() {
      draft.text = input.value;
      const length = [...input.value].length;
      count.textContent = length + '/200';
      submit.disabled = length > 200 || (scene.order ? !draft.pick : !input.value.trim());
    }
    for (const [id, label] of Object.entries(scene.choices)) {
      const choice = button(label, () => {
        if (!scene.order) { void write('say', { beat: scene.beat, pick: id }); return; }
        draft.pick = id;
        for (const item of choices.children) item.setAttribute('aria-pressed', String(choice === item));
        check();
      }, 'choice');
      if (scene.order) {
        choice.setAttribute('aria-pressed', String(draft.pick === id));
        choice.classList.add('xd-menu');
        choice.prepend(dish(id));
      }
      choices.append(choice);
    }
    input.oninput = check;
    form.onsubmit = e => {
      e.preventDefault();
      if (!submit.disabled) void write('say', { beat: scene.beat, pick: scene.order ? draft.pick : undefined, text: input.value.trim() || undefined });
    };
    check();
    form.append(el('b', 'prompt', scene.order ? t('选一份自己的', '自分の分を選ぶ', 'Choose yours')
      : t('选一句，或自己写', '選ぶか、自分で書く', 'Pick a line or write your own')), choices, row);
    page.append(form);
  }
  /** @param {boolean} [resume] the reader has seen everything so far */
  function live(resume = false) {
    redraw = undefined;
    if (onStage()) {
      void enterStage().then(view => {
        if (signal.signal.aborted || current.state !== 'playing') return;
        if (!view) { live(); return; }
        if (!stage.open) stage.showModal();
        stage.focus();
        view.live(current, resume);
      });
      return;
    }
    const { scene, number, recent } = current;
    const page = frame(scene, number);
    if (recent?.length) page.append(...recent.slice(-2).map((l, k) => speech(l, number * 2 - 4 + k)));
    page.append(el('p', 'narration', scene.narration), table(scene), ...scene.lines.map((l, k) => speech(l, number * 2 - 2 + k)));
    if (current.turn === 'owner') compose(page, scene);
    else {
      const place = el('div', 'rest');
      page.append(place);
      drawRest(place);
    }
  }
  /** @param {Element} place */
  function drawRest(place) {
    const { text, card: waitNode } = rest(current);
    const note = el('p', 'note', text);
    note.role = 'status';
    place.replaceChildren(waitNode || note);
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
      Object.assign(at, { page: 0, line: 0 });
      redraw = () => {
        if (!onStage()) { step(); return; }
        void enterStage().then(view => {
          if (signal.signal.aborted) return;
          if (!view) { step(); return; }
          if (!stage.open) stage.showModal();
          stage.focus();
          view.replay(pages, at);
        });
      };
      function step() {
        let { page: i, line } = at;
        const { scene, ending } = pages[i];
        const page = frame(scene, i + 1);
        const lines = [el('p', 'narration', scene.narration), ...scene.lines.map((l, k) => speech(l, i * 2 + k))];
        if (ending) lines.push(el('p', 'narration', ending));
        page.append(...lines.slice(0, line + 1));
        page.firstElementChild?.after(table(scene));
        const nav = el('div', 'nav');
        const last = i === pages.length - 1 && line === lines.length - 1;
        const next = button(last ? leave : t('下一句', '次へ', 'Next line'), () => {
          if (last) { stage.close(); return; }
          if (++line === lines.length) { i++; line = 0; }
          Object.assign(at, { page: i, line });
          step();
        });
        if (!last) nav.append(button(t('跳到结尾', '結末へ', 'Skip to ending'), () => {
          Object.assign(at, { page: pages.length - 1, line: pages[pages.length - 1].scene.lines.length + 1 });
          step();
        }, 'choice'));
        nav.append(next);
        page.append(nav);
        next.focus();
      }
      if (theatre) leaveStage();
      redraw();
    } catch (e) { replay = false; redraw = undefined; problem(e); }
    finally { busy = false; schedule(); }
  }
  stage.onclose = () => { playing?.pause(); replay = false; redraw = undefined; leaveStage(); panel.replaceChildren(); stage.replaceChildren(panel); };
  /** @param {State} state @param {boolean} [open] */
  function show(state, open = false) {
    const before = current;
    current = state;
    if (state.state === 'closed') { destroy(); return; }
    if (stage.open && !['playing', 'episode'].includes(state.state)) stage.close();
    const actions = el('div', 'nav');
    let message = '';
    if (state.state === 'episode') {
      message = t('这一晚已存好，只有你们能重看。', '二人だけの物語を保存しました。', 'Saved for just the two of you.');
      actions.append(button(again, episode));
    } else if (state.state === 'playing') {
      message = state.turn === 'bot' ? news(state) : state.scene.title;
      if (gone(state)) actions.append(nudge(state));
      actions.append(button(t('继续晚餐', '席に戻る', 'Continue dinner'), () => live()));
    } else if (state.state === 'scheduled') {
      message = t('约好了。12 月 25 日 18:00（日本时间）开席。', '約束できました。12月25日18時（日本時間）に開幕です。', 'Seats saved. Dinner starts Dec 25 at 18:00 JST.');
    } else if (state.state === 'invited') {
      if (state.turn === 'owner') {
        message = state.name + t(' 邀你一起吃圣诞晚餐。', 'からクリスマスディナーのお誘いです。', ' invites you to Christmas dinner.');
        actions.append(button(t('今晚不了', '今夜は見送る', 'Not tonight'), () => write('decline'), 'choice'),
          button(t('赴约', '招待を受ける', 'Accept'), () => write('accept')));
      } else {
        message = state.online ? t('邀请已送到，等它答复。', '招待を届けました。返事を待ちましょう。', 'Invitation delivered. Waiting for a reply.')
          : t('邀请已送到。它现在不在城里，回来就能看到。', '招待を届けました。今は街にいませんが、戻れば読めます。', 'Invitation delivered. Your bot is out of the city and will see it on return.');
        if (gone(state)) actions.append(nudge(state));
      }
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
    info.append(el('p', 'message', message), actions, hint);
    remind();
    card.replaceChildren(banner('scene11', state.title, tagline), info);
    root.hidden = false;
    if (state.state === 'playing' && (open || stage.open)) {
      const place = !theatre && before?.revision === state.revision && panel.querySelector('.xd-rest');
      if (theatre && onStage()) theatre.live(state);
      else if (place) drawRest(place);
      else live();
    }
    if (state.state === 'episode' && stage.open && !replay) {
      void showEnding(state.pages).catch(problem);
    }
  }
  /** Show the actual last reply, including on a second device. @param {number} n */
  async function showEnding(n) {
    const saved = await read('/xmas-date/episode?lang=' + encodeURIComponent(lang) + '&page=' + n);
    if (stage.open && !replay && !signal.signal.aborted) {
      if (onStage()) {
        const view = await enterStage();
        if (view && stage.open && !replay) { view.ending(saved, n, episode); return; }
      }
      frame(saved.scene, n).append(el('p', 'narration', saved.scene.narration),
        ...saved.scene.lines.map((/** @type {Line} */ l, /** @type {number} */ k) => speech(l, n * 2 - 2 + k)), el('p', 'narration', saved.ending), button(again, episode));
    }
  }
  try {
    const [state] = await Promise.all([read('/xmas-date?lang=' + encodeURIComponent(lang)), stylesheet()]);
    show(state);
    if (!signal.signal.aborted) {
      void look();
      window.addEventListener('focus', look);
      document.addEventListener('visibilitychange', look);
      document.addEventListener('visibilitychange', back);
      houses.observe(document.body, { childList: true });
      schedule();
    }
  } catch { destroy(); }
  return { destroy };
}
