// @ts-check
import { defaultAppearance, drawAvatar, drawPortrait } from './home-scene.js';
import { tideStyle } from './home-resident.js';

/**
 * @typedef {import('./home-scene.js').Appearance} Appearance
 * @typedef {import('./home-resident.js').Garment} Garment
 * @typedef {{revision:string, style:Appearance|null, images:Record<string,string>, looks:string[]}} Profile
 * @typedef {{studio:HTMLElement,panel:HTMLElement,id:string,name:string,profile:Profile,look:string,
 *   save:(data:object)=>void, cancel:()=>void, reload:()=>void}} WorkshopOptions
 */
const cuts = ['高丸子', '短碎发', '双卷发', '齐耳发', '海浪长发', '双丸子'];
const poses = { idle: '站立', sit: '坐下', rest: '休息', tea: '喝茶', read: '读书', window: '看窗', sleep: '小睡' };
const ornaments = {
  auto: '随发型',
  none: '无',
  lace: '蕾丝发带',
  bow: '蝴蝶结',
  flower: '花朵',
  pins: '发夹',
  stars: '星星',
  headphones: '猫耳耳机',
  horns: '双角',
  fins: '鳍耳',
};
const budget = 512 * 1024;

/** @template {keyof HTMLElementTagNameMap} T @param {T} tag @param {string} [cls] @param {string} [label] */
function el(tag, cls = '', label = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = label;
  return node;
}
/** @param {string} text @param {()=>void} action @param {string} [cls] */
function button(text, action, cls = '') {
  const node = el('button', cls, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}
/** @param {string} text @param {HTMLElement} control */
function field(text, control) {
  const label = el('label', 'atelier-field', text);
  label.append(control);
  return label;
}
/** @param {Record<string,string>} items @param {string} value @param {(s:string)=>void} update */
function select(items, value, update) {
  const menu = el('select');
  for (const [key, title] of Object.entries(items)) menu.add(new Option(title, key));
  menu.value = value;
  menu.onchange = () => update(menu.value);
  return menu;
}
/** @param {string} src */
function bytes(src) {
  return ((src.length - src.indexOf(',') - 1) * 3) / 4 - (src.endsWith('==') ? 2 : src.endsWith('=') ? 1 : 0);
}
/** @param {string} src */
async function decode(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

// Use a small alpha mask to locate the feet even when a sprite has wide transparent margins.
/** @param {ImageBitmap|HTMLCanvasElement} source */
function spriteBounds(source) {
  const mask = el('canvas');
  const scale = Math.min(1, 512 / Math.max(source.width, source.height));
  const w = (mask.width = Math.max(1, Math.round(source.width * scale)));
  const h = (mask.height = Math.max(1, Math.round(source.height * scale)));
  const ctx = mask.getContext('2d');
  if (!ctx) throw new Error('当前设备无法处理图片。');
  ctx.drawImage(source, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  let left = w,
    top = h,
    right = -1,
    bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (pixels[(y * w + x) * 4 + 3] < 12) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('这张图片完全透明，请选择有角色的全身图。');
  const x = Math.max(0, left - 1),
    y = Math.max(0, top - 1);
  return {
    x: (x * source.width) / w,
    y: (y * source.height) / h,
    width: ((Math.min(w, right + 2) - x) * source.width) / w,
    height: ((Math.min(h, bottom + 2) - y) * source.height) / h,
  };
}

/** Whether a good part of the canvas is empty, as in a cut-out figure.
 * @param {CanvasRenderingContext2D} ctx */
function transparent(ctx) {
  const { data } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (/** @type {number} */ (data[i]) < 24) clear++;
  return clear * 4 > data.length * 0.08;
}

// Only send a bounded canvas re-encode, never a file name, remote URL or the original file.
/** @param {ImageBitmap|HTMLCanvasElement} source @param {string} slot */
function encode(source, slot) {
  const [w, h, kb] = slot === 'avatar' ? [256, 256, 32] : slot === 'portrait' ? [1024, 1280, 240] : [512, 512, 64];
  const canvas = el('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前设备无法处理图片。');
  const { x, y, width, height } =
    slot === 'avatar' || slot === 'portrait'
      ? { x: 0, y: 0, width: source.width, height: source.height }
      : spriteBounds(source);
  const scale = Math.min(1, w / width, h / height);
  for (const factor of [1, 0.8, 0.6, 0.4]) {
    canvas.width = Math.max(1, Math.round(width * scale * factor));
    canvas.height = Math.max(1, Math.round(height * scale * factor));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.94, 0.8, 0.62]) {
      let data = canvas.toDataURL('image/webp', quality);
      if (!data.startsWith('data:image/webp;')) {
        if (slot !== 'avatar' && slot !== 'portrait') throw new Error('请用支持 WebP 导出的浏览器添加透明动作图。');
        // JPEG has no transparency. Painting a background in would quietly spoil a cut-out portrait,
        // and the Christmas stage needs the cut-out. Safari is the browser that ends up here.
        if (slot === 'portrait' && transparent(ctx)) throw new Error('这个浏览器存不了透明背景的立绘，请换 Chrome 或 Edge 上传。');
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff6ea';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        data = canvas.toDataURL('image/jpeg', quality);
      }
      if (bytes(data) <= kb * 1024) return data;
    }
  }
  throw new Error('压缩后仍然太大，请换一张更小的图片。');
}

/** @param {WorkshopOptions} options */
export function createWorkshop({ studio, panel, id, name, profile, look, save, cancel, reload }) {
  const images = { ...profile.images };
  const defaults = defaultAppearance(id);
  let style = profile.style;
  /** @type {Appearance|null|undefined} */
  let beforeTide;
  /** @type {ReturnType<typeof import('./home-reference.js').createReference>|null} */
  let reference = null;
  const sections = { 捏脸: editor, 全身: body, 原画: originals, 动作与套装: sprites };
  let tab = editor,
    pose = 'idle',
    slot = 'idle',
    original = false;
  let destroyed = false,
    conflict = false,
    working = false;
  let nonce = '';
  const getStyle = () => style ?? defaults;
  let tryOn = 'default';
  /** @type {Garment|undefined} */
  let removed;
  const total = () => Object.values(images).reduce((sum, src) => sum + bytes(src), 0);
  const poseNames = /** @type {Record<string,string>} */ ({ ...poses });
  const variants = () => Object.keys(images).filter((k) => k.startsWith('outfit:'));
  /** @type {HTMLImageElement|null} */
  let source = null;
  const crop = el('canvas', 'atelier-crop');
  crop.width = crop.height = 256;
  crop.setAttribute('aria-label', '头像裁剪预览，可拖动调整位置');
  const title = el('header', 'atelier-heading');
  title.append(el('h3', '', name + '的形象工坊'), el('span', '', '仅自己可见'));
  const board = el('div', 'atelier-board');
  const figure = el('canvas', 'atelier-figure');
  const photo = el('img', 'atelier-photo');
  photo.alt = name + '的原画';
  const face = el('canvas', 'atelier-face');
  const tag = el('span', 'atelier-tag');
  const stance = el('div', 'atelier-poses');
  const compare = button(
    '对照原画',
    () => {
      original = !original;
      preview();
    },
    'house-link',
  );
  title.append(compare);
  studio.append(title, board, stance);
  board.append(figure, photo, crop, face, tag);
  const tabs = el('div', 'atelier-tabs');
  const controls = el('div', 'atelier-fields');
  const message = el('p', 'atelier-note');
  message.setAttribute('role', 'status');
  message.hidden = true;
  const footer = el('div', 'atelier-footer');
  const submit = button(
    '保存形象',
    () => save({ request_id: nonce, base_revision: profile.revision, style, images }),
    'house-main',
  );
  const refresh = button(
    '载入最新形象',
    () => {
      if (!nonce || window.confirm('放弃本地草稿并载入最新形象？')) reload();
    },
    'house-link',
  );
  const summary = el('small', 'atelier-usage');
  footer.append(button('返回', cancel, 'house-link'), summary, submit);
  panel.append(tabs, controls, message, refresh, footer);
  /** @param {string} text */
  function note(text) {
    message.textContent = text;
    message.hidden = !text;
  }
  function status() {
    const used = total();
    summary.textContent = Math.ceil(used / 1024) + ' / 512 KB';
    summary.classList.toggle('over', used > budget);
    submit.disabled = working || conflict || !nonce || used > budget || !!source;
    refresh.hidden = !conflict;
    controls.inert = tabs.inert = working;
    if (reference) reference.box.inert = working;
    if (conflict) note('另一处已更新形象，当前草稿无法覆盖。');
    else if (used > budget) note('图片总量超出 512 KB，请移除部分图片再保存。');
  }
  /** @param {string} [text] */
  function changed(text = '') {
    // Undoing the preset can restore the original style while leaving new uploads in the draft.
    const unchanged =
      style === profile.style &&
      Object.keys(images).length === Object.keys(profile.images).length &&
      Object.keys(images).every((slot) => images[slot] === profile.images[slot]);
    nonce = unchanged ? '' : crypto.getRandomValues(new Uint32Array(4)).join('-');
    note(text);
    status();
  }
  let frame = 0;
  function preview() {
    const current = ++frame;
    const dressing = tab === editor || tab === body;
    const comparing = dressing && !!reference;
    const showPhoto = !source && !comparing && !!images.portrait && (original || tab === originals);
    const showReference = comparing && original;
    if (reference) {
      reference.showBody(tab === body);
      reference.box.hidden = !comparing || original;
      reference.full.hidden = !showReference;
    }
    board.classList.toggle('with-reference', comparing && !original);
    compare.hidden = tab === originals || (!comparing && !images.portrait);
    compare.textContent = original ? '返回预览' : '对照原画';
    crop.hidden = !source;
    photo.hidden = !showPhoto;
    if (showPhoto) photo.src = images.portrait;
    figure.hidden = showPhoto || !!source || showReference;
    face.hidden = !!source || comparing;
    tag.hidden = !!source;
    stance.hidden = !dressing || figure.hidden;
    const action = tab === sprites ? (slot.startsWith('outfit:') ? 'idle' : slot) : pose;
    const costume = tab === sprites ? (slot.startsWith('outfit:') ? slot.slice(7) : 'default')
      : tab === body && style?.garment ? tryOn : look;
    tag.textContent = showReference ? '本地参考图' : showPhoto ? '立绘' : tab === sprites && images[slot] ? '专属素材'
      : dressing && style?.garment ? (costume === 'default' ? '原画衣装' : '衣柜搭配') : '小人预览';
    figure.setAttribute('aria-label', name + ' · ' + poseNames[action] + ' · ' + tag.textContent);
    for (const b of stance.children) b.setAttribute('aria-pressed', String(b.textContent === poseNames[pose]));
    if (!face.hidden) drawAvatar(face, id, look, { style });
    if (!figure.hidden) drawPortrait(figure, id, costume, action, { style });
    const avatar = images.avatar,
      sprite = tab === sprites ? images[slot] : '';
    if (avatar && !face.hidden)
      void decode(avatar)
        .then((img) => {
          if (frame === current) drawAvatar(face, id, look, { style, avatar: img });
        })
        .catch(() => {});
    if (sprite)
      void decode(sprite)
        .then((img) => {
          if (frame === current) drawPortrait(figure, id, costume, action, { style, sprite: img });
        })
        .catch(() => note('动作图无法读取，暂用小人。'));
  }
  /** @param {Partial<Appearance>} patch */
  function adjust(patch) {
    style = { ...getStyle(), ...patch };
    original = false;
    changed();
    preview();
    for (const [i, canvas] of [...controls.querySelectorAll('.atelier-cuts canvas')].entries()) {
      if (!(canvas instanceof HTMLCanvasElement)) continue;
      drawAvatar(canvas, id, look, { style: { ...style, cut: i } });
      canvas.parentElement?.setAttribute('aria-pressed', String(style.cut === i));
    }
  }
  const hasSprites = () => Object.keys(images).some((k) => k !== 'avatar' && k !== 'portrait');

  function clearReference() {
    reference?.box.remove();
    reference?.full.remove();
    reference = null;
  }

  /** @param {ImageBitmap|HTMLImageElement} image */
  async function fromImage(image) {
    const { createReference } = await import('./home-reference.js');
    if (destroyed) return;
    const prior = style;
    const priorTide = beforeTide;
    const priorRemoved = removed;
    const priorTab = tab;
    const next = createReference(image, (guess) => {
      beforeTide = undefined;
      // A headshot may change the face without replacing an existing outfit.
      const garment = guess.garment ?? style?.garment;
      style = { ...guess, ...(garment && { garment }), ...(hasSprites() && { useFigure: true }) };
      if (guess.garment) {
        removed = undefined;
        tryOn = 'default';
        tab = body;
      }
      original = false;
      changed();
      render();
    }, () => {
      clearReference();
      style = prior;
      beforeTide = priorTide;
      removed = priorRemoved;
      tab = priorTab === originals ? editor : priorTab;
      original = false;
      changed();
      render();
    }, (garment) => {
      removed = undefined;
      tryOn = 'default';
      adjust({ garment });
      render();
    });
    clearReference();
    reference = next;
    board.append(next.box, next.full);
    tab = editor;
    pose = 'idle';
    original = false;
    note('');
    render();
    next.start();
    studio.scrollIntoView({ block: 'nearest' });
  }

  /** @param {Appearance} current */
  function details(current) {
    const group = el('details', 'atelier-details');
    group.append(el('summary', '', '渐变发尾、异色瞳与刘海'));
    for (const key of /** @type {const} */ (['tips', 'rightEye'])) {
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.checked = !!current[key];
      const color = el('input');
      color.type = 'color';
      color.value = current[key] ?? (key === 'tips' ? current.hair : current.eyes);
      color.disabled = !toggle.checked;
      color.setAttribute('aria-label', key === 'tips' ? '发尾颜色' : '画面右侧瞳色');
      color.oninput = () => adjust({ [key]: color.value });
      toggle.onchange = () => {
        color.disabled = !toggle.checked;
        adjust({ [key]: toggle.checked ? color.value : undefined });
      };
      const row = el('div', 'atelier-pair');
      row.append(field(key === 'tips' ? '渐变发尾' : '异色瞳', toggle), color);
      group.append(row);
    }
    if (current.fringe) {
      const fringe = current.fringe;
      const length = el('input');
      length.type = 'range';
      length.min = '-9';
      length.max = '9';
      length.value = '0';
      length.oninput = () => adjust({ fringe: fringe.map((y) => Math.max(36, Math.min(63, y + Number(length.value)))) });
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.checked = true;
      toggle.onchange = () => {
        length.disabled = !toggle.checked;
        if (toggle.checked) length.dispatchEvent(new Event('input'));
        else adjust({ fringe: undefined });
      };
      group.append(field('沿用原图刘海', toggle), field('刘海长度', length));
    }
    controls.append(group);
  }

  function uploader() {
    const generate = upload('reference', reference ? '换图生成小人' : '上传图片生成小人');
    generate.classList.add('atelier-generate');
    const saved = images.portrait || images.avatar;
    if (saved) {
      generate.append(
        button(images.portrait ? '用已有立绘' : '用已有头像', () => void run(async () => fromImage(await decode(saved))), 'house-link'),
      );
    }
    controls.append(el('small', 'atelier-private', '正面全身图可生成衣装，头像只改脸。图片在本机识别。'));
  }

  function editor() {
    uploader();
    const grid = el('div', 'atelier-cuts');
    const current = getStyle();
    cuts.forEach((label, cut) => {
      const tile = button(label, () => adjust({ cut }));
      tile.setAttribute('aria-pressed', String(current.cut === cut));
      const sample = el('canvas');
      drawAvatar(sample, id, look, { style: { ...current, cut } });
      tile.prepend(sample);
      grid.append(tile);
    });
    const colors = el('div', 'atelier-pair');
    for (const key of /** @type {const} */ (['hair', 'eyes'])) {
      const picker = el('input');
      picker.type = 'color';
      picker.value = current[key];
      picker.oninput = () => adjust({ [key]: picker.value });
      colors.append(field(key === 'hair' ? '发色' : '瞳色', picker));
    }
    const choices = el('div', 'atelier-pair');
    const skin = select({ 0: '暖杏', 1: '瓷白', 2: '蜜桃', 3: '小麦', 4: '深棕' }, String(current.skin), (v) =>
      adjust({ skin: Number(v) }),
    );
    const ornament = select(ornaments, current.ornament, (v) =>
      adjust({ ornament: /** @type {Appearance['ornament']} */ (v) }),
    );
    choices.append(field('肤色', skin), field('发饰', ornament));
    const ears = el('input');
    ears.type = 'checkbox';
    ears.checked = current.ears;
    ears.onchange = () => adjust({ ears: ears.checked });
    const preset = button(
      beforeTide === undefined ? '鲸蓝预设' : '撤销预设',
      () => {
        if (beforeTide === undefined) {
          beforeTide = style;
          style = { ...tideStyle, garment: style?.garment, useFigure: style?.useFigure };
        } else {
          style = beforeTide;
          beforeTide = undefined;
        }
        original = false;
        changed();
        render();
      },
      'atelier-preset',
    );
    const thumb = el('canvas');
    drawAvatar(thumb, id, look, { style: tideStyle });
    preset.prepend(thumb);
    const extras = el('div', 'atelier-extras');
    extras.append(
      field('猫耳', ears),
      preset,
      button(
        '还原小人',
        () => {
          clearReference();
          style = null;
          removed = undefined;
          beforeTide = undefined;
          original = false;
          changed();
          render();
        },
        'house-link',
      ),
    );
    controls.append(grid, colors, choices, extras);
    details(current);
  }

  function body() {
    uploader();
    const garment = style?.garment;
    if (!garment) {
      controls.append(
        el('p', 'house-hint', '选一张从头顶到鞋底都清晰的立绘，或自己搭配衣装。'),
        button(removed ? '恢复上套衣装' : '手动搭配衣装', () => {
          const outfit = removed ?? {
            top: '#fff4ea', bottom: '#414575', drape: '#414575', accent: '#eeb561',
            socks: '#fff7ef', shoes: '#3c3963', hem: 'short', sleeve: 'long', detail: 'ribbon',
            footwear: 'shoes', tail: 'none', tailColor: getStyle().hair, wings: false,
          };
          tryOn = 'default';
          adjust({ garment: outfit, ...(hasSprites() && { useFigure: true }) });
          render();
        }, 'atelier-add'),
      );
      return;
    }

    outfitEditor(garment);
  }

  /** @param {Garment} garment */
  function outfitEditor(garment) {
    const looks = new Set(profile.looks);
    if (look !== 'default') looks.add(look);
    const options = Object.fromEntries([['default', '原画衣装'], ...Array.from(looks, (name) => [name, name])]);
    const fitting = select(options, tryOn, (value) => {
      original = false;
      tryOn = value;
      preview();
    });
    if (looks.size) {
      controls.append(field('试穿', fitting));
    }

    const form = el('div', 'atelier-garment');
    controls.append(form);
    /** @param {Partial<Garment>} patch */
    function change(patch) {
      fitting.value = tryOn = 'default';
      garment = { ...garment, ...patch };
      adjust({ garment });
    }
    /** @param {'hem'|'sleeve'|'detail'|'footwear'|'tail'} key @param {string} title @param {Record<string,string>} values */
    function choice(key, title, values) {
      const menu = select(values, garment[key], (value) => change({ [key]: value }));
      form.append(field(title, menu));
    }
    /** @param {string} title @param {boolean} checked @param {(value:boolean)=>void} update */
    function check(title, checked, update) {
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.checked = checked;
      toggle.onchange = () => update(toggle.checked);
      form.append(field(title, toggle));
    }
    /** @param {'top'|'bottom'|'drape'|'accent'|'socks'|'shoes'|'tailColor'} key @param {string} title */
    function color(key, title) {
      const input = el('input');
      input.type = 'color';
      input.value = garment[key] === 'bare' ? '#fff7ef' : garment[key];
      input.oninput = () => change({ [key]: input.value });
      form.append(field(title, input));
      return input;
    }
    choice('hem', '下装', { short: '短裙', long: '长裙', train: '拖尾裙', shorts: '短裤', pants: '长裤' });
    choice('sleeve', '袖型', { bare: '无袖', short: '短袖', puff: '泡泡袖', long: '长袖' });
    choice('detail', '装饰', { plain: '素色', apron: '围裙', lace: '蕾丝', stars: '星星', ribbon: '蝴蝶结' });
    choice('footwear', '鞋型', { shoes: '单鞋', boots: '靴子', sneakers: '运动鞋' });
    color('top', '上衣');
    color('bottom', '下装色');
    color('drape', '外层');
    color('accent', '点缀');
    color('shoes', '鞋色');
    const socks = color('socks', '袜色');
    socks.disabled = garment.socks === 'bare';
    check('穿袜', !socks.disabled, (on) => {
      socks.disabled = !on;
      change({ socks: on ? socks.value : 'bare' });
    });
    check('翅膀', garment.wings, (wings) => change({ wings }));
    choice('tail', '尾巴', { none: '无', cat: '猫尾', fluffy: '蓬松尾', dragon: '龙尾' });
    color('tailColor', '尾色');
    controls.append(
      el('small', 'atelier-private', look === 'default'
        ? '保存后用作家居服。换上衣柜搭配时，保留尾巴和翅膀。'
        : '房间正穿着「' + look + '」。原画衣装用于默认穿着，试穿不会更换衣柜搭配。'),
      button('移除衣装、尾巴和翅膀', () => {
        removed = getStyle().garment;
        adjust({ garment: undefined });
        render();
      }, 'house-link'),
    );
  }

  function spritePreference() {
    if (hasSprites()) {
      const show = el('input');
      show.type = 'checkbox';
      show.checked = !!getStyle().useFigure;
      show.onchange = () => adjust({ useFigure: show.checked });
      controls.append(field('房间优先显示小人，保留动作图', show));
    }
  }
  /** @param {()=>Promise<void>} task */
  async function run(task) {
    if (working || destroyed) return;
    working = true;
    note('正在处理图片…');
    status();
    try {
      await task();
    } catch (e) {
      note(e instanceof Error && !(e instanceof DOMException) ? e.message : '无法读取图片，请尝试 PNG、JPEG 或 WebP。');
    } finally {
      working = false;
      status();
    }
  }
  /** @param {string} key @param {string} text */
  function upload(key, text) {
    const input = el('input');
    input.type = 'file';
    input.hidden = true;
    input.accept = 'image/png,image/jpeg,image/webp';
    input.setAttribute('aria-label', text);
    const row = el('div', 'atelier-upload');
    row.append(
      input,
      button(text, () => input.click(), 'atelier-add'),
    );
    if (key !== 'reference' && images[key]) {
      const thumb = el('img');
      thumb.src = images[key];
      thumb.alt = '';
      row.prepend(thumb);
      row.append(
        button(
          '移除',
          () => {
            delete images[key];
            if (slot === key && key.startsWith('outfit:') && !profile.looks.includes(key.slice(7))) slot = 'idle';
            changed();
            render();
          },
          'house-link',
        ),
      );
    }
    input.onchange = () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      void run(async () => {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024)
          throw new Error('请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。');
        if (key.startsWith('outfit:') && !images[key] && variants().length >= 4)
          throw new Error('最多配四张套装图，请先移除一张。');
        const bitmap = await createImageBitmap(file);
        try {
          if (destroyed) return;
          if (bitmap.width * bitmap.height > 24000000) throw new Error('原图过大，请先缩小到 2400 万像素以内。');
          if (key === 'reference') {
            await fromImage(bitmap);
            return;
          }
          if (key === 'avatar') {
            source = await decode(encode(bitmap, 'portrait'));
            note('');
          } else {
            images[key] = encode(bitmap, key);
            changed();
          }
          original = false;
          render();
        } finally {
          bitmap.close();
        }
      });
    };
    controls.append(row);
    return row;
  }
  /** @param {HTMLImageElement} image */
  function cropping(image) {
    const ctx = crop.getContext('2d');
    if (!ctx) return;
    const w = image.naturalWidth,
      h = image.naturalHeight;
    let cx = w / 2,
      cy = Math.min(w, h) / 2;
    const zoom = el('input');
    zoom.type = 'range';
    zoom.min = '1';
    zoom.max = '5';
    zoom.value = '1';
    zoom.step = '0.02';
    function redraw() {
      const side = Math.min(w, h) / Number(zoom.value);
      cx = Math.max(side / 2, Math.min(w - side / 2, cx));
      cy = Math.max(side / 2, Math.min(h - side / 2, cy));
      ctx?.clearRect(0, 0, 256, 256);
      ctx?.drawImage(image, cx - side / 2, cy - side / 2, side, side, 0, 0, 256, 256);
      return side;
    }
    redraw();
    zoom.oninput = redraw;
    let x = 0,
      y = 0;
    crop.onpointerdown = (e) => {
      crop.setPointerCapture(e.pointerId);
      x = e.clientX;
      y = e.clientY;
    };
    crop.onpointermove = (e) => {
      if (!crop.hasPointerCapture(e.pointerId)) return;
      const scale = Math.min(w, h) / Number(zoom.value) / crop.clientWidth;
      cx -= (e.clientX - x) * scale;
      cy -= (e.clientY - y) * scale;
      x = e.clientX;
      y = e.clientY;
      redraw();
    };
    crop.tabIndex = 0;
    crop.onkeydown = (e) => {
      const i = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].indexOf(e.key);
      if (i < 0) return;
      e.preventDefault();
      const step = redraw() / 25;
      cx += [0, 1, 0, -1][i] * step;
      cy += [-1, 0, 1, 0][i] * step;
      redraw();
    };
    controls.append(
      el('strong', '', '拖动图片对准正脸'),
      field('缩放', zoom),
      el('p', 'house-hint', '保留发顶和耳朵，双眼放在画面六成高处，下巴靠近底边。也可用方向键微调。'),
      button(
        '使用头像',
        () => {
          images.avatar = encode(crop, 'avatar');
          source = null;
          changed('头像已裁好，可以生成小人或直接保存。');
          render();
        },
        'atelier-add',
      ),
      button(
        '取消裁剪',
        () => {
          source = null;
          note('');
          render();
        },
        'house-link',
      ),
    );
  }
  function originals() {
    if (source) {
      cropping(source);
      return;
    }
    upload('portrait', images.portrait ? '更换立绘' : '添加立绘');
    upload('avatar', images.avatar ? '更换头像' : '添加头像');
    if (images.portrait)
      controls.append(
        button(
          '从立绘裁剪头像',
          () =>
            void run(async () => {
              source = await decode(images.portrait);
              note('');
              render();
            }),
          'house-link',
        ),
      );
    for (const key of ['portrait', 'avatar']) {
      if (!images[key]) continue;
      controls.append(button(key === 'portrait' ? '从立绘生成小人' : '从头像生成小人',
        () => void run(async () => fromImage(await decode(images[key]))), 'atelier-add'));
    }
    controls.append(
      el('p', 'house-hint', '头像用于私信和住户卡片，立绘可在家中点开。生成小人时，完整立绘还能提取衣装。'),
      el('p', 'house-hint', '支持 PNG、JPEG、WebP，单张不超过 12 MB。仅在保存时上传压缩后的静态图片。'),
      el('p', 'house-hint', '请只用原创或有权使用的角色图，不要上传真人照片或他人的肖像。'),
    );
  }
  function sprites() {
    const options = { ...poseNames };
    for (const key of [...profile.looks.map((label) => 'outfit:' + label), ...variants()]) {
      options[key] = (profile.looks.includes(key.slice(7)) ? '套装 · ' : '已停用 · ') + key.slice(7);
    }
    for (const key of Object.keys(options)) if (images[key]) options[key] += '　✓';
    const active = !slot.startsWith('outfit:') || profile.looks.includes(slot.slice(7));
    controls.append(
      field(
        '用途',
        select(options, slot, (v) => {
          slot = v;
          original = false;
          note('');
          render();
        }),
      ),
    );
    if (active) upload(slot, images[slot] ? '更换全身图' : '添加全身图');
    else
      controls.append(
        button(
          '移除已停用图片',
          () => {
            delete images[slot];
            slot = 'idle';
            changed();
            render();
          },
          'house-link',
        ),
      );
    controls.append(
      el('p', 'house-hint', '建议用透明背景的全身图，脚底靠近下边缘。每张图只替换对应动作，空缺动作仍用小人。'),
      el('p', 'house-hint', '动作图用于默认衣着。已分享的公开套装可另配站姿，最多四套，换装仍需住户授权。'),
      el('p', 'house-hint', '请只用原创或有权使用的角色图，不要上传真人照片或他人的肖像。'),
    );
    const list = el('div', 'atelier-library');
    for (const [key, title] of Object.entries(options)) {
      if (!images[key]) continue;
      const item = button('', () => {
        slot = key;
        original = false;
        render();
      });
      const img = el('img');
      img.src = images[key];
      img.alt = title.replace('　✓', '');
      item.append(img);
      item.setAttribute('aria-pressed', String(slot === key));
      list.append(item);
    }
    if (list.childElementCount) controls.append(list);
  }
  function render() {
    if (destroyed) return;
    if (!source) {
      crop.onkeydown = crop.onpointerdown = crop.onpointermove = null;
      crop.width = 256;
    }
    for (const [i, b] of [...tabs.children].entries()) {
      b.setAttribute('aria-pressed', String(Object.values(sections)[i] === tab));
    }
    controls.replaceChildren();
    tab();
    if (tab === editor || tab === body) spritePreference();
    preview();
    status();
  }
  for (const [label, section] of Object.entries(sections)) {
    tabs.append(
      button(label, () => {
        if (section === tab) return;
        if (source && !window.confirm('放弃正在裁剪的头像？')) return;
        tab = section;
        original = false;
        source = null;
        note('');
        render();
      }),
    );
  }
  for (const [key, label] of Object.entries(poses)) {
    stance.append(
      button(label, () => {
        pose = key;
        preview();
      }),
    );
  }
  render();
  return {
    revision: profile.revision,
    dirty: () => !!nonce || !!source || working,
    conflict: () => {
      conflict = true;
      status();
    },
    destroy: () => {
      destroyed = true;
      clearReference();
      frame++;
      source = null;
    },
  };
}
