// @ts-check
import { defaultAppearance, drawAvatar, drawPortrait } from './home-scene.js';
import { tideStyle } from './home-resident.js';

/**
 * @typedef {import('./home-scene.js').Appearance} Appearance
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
};
const sections = ['捏脸', '原画', '动作与套装'];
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
  let tab = 0,
    pose = 'idle',
    slot = 'idle',
    original = false;
  let destroyed = false,
    conflict = false,
    working = false;
  let nonce = '';
  const getStyle = () => style ?? defaults;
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
    const showPhoto = !source && !!images.portrait && (original || tab === 1);
    compare.hidden = tab === 1 || !images.portrait;
    compare.textContent = original ? '返回预览' : '对照原画';
    crop.hidden = !source;
    photo.hidden = !showPhoto;
    if (showPhoto) photo.src = images.portrait;
    figure.hidden = showPhoto || !!source;
    face.hidden = !!source;
    tag.hidden = !!source;
    stance.hidden = tab !== 0 || showPhoto;
    const action = tab === 2 ? (slot.startsWith('outfit:') ? 'idle' : slot) : pose;
    const costume = tab === 2 ? (slot.startsWith('outfit:') ? slot.slice(7) : 'default') : look;
    tag.textContent = showPhoto ? '立绘' : tab === 2 && images[slot] ? '专属素材' : '小人预览';
    figure.setAttribute('aria-label', name + ' · ' + poseNames[action] + ' · ' + tag.textContent);
    for (const b of stance.children) b.setAttribute('aria-pressed', String(b.textContent === poseNames[pose]));
    drawAvatar(face, id, look, { style });
    if (!figure.hidden) drawPortrait(figure, id, costume, action, { style });
    const avatar = images.avatar,
      sprite = tab === 2 ? images[slot] : '';
    if (avatar)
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
  function editor() {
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
          style = { ...tideStyle };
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
          style = null;
          beforeTide = undefined;
          original = false;
          changed();
          render();
        },
        'house-link',
      ),
    );
    controls.append(grid, colors, choices, extras);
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
    if (images[key]) {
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
          changed('头像已裁好，可以智能提取或直接保存。');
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
    if (images.avatar)
      controls.append(
        button(
          '智能提取',
          () =>
            void run(async () => {
              const [{ suggestAppearance }, image] = await Promise.all([
                import('./home-vision.js'),
                decode(images.avatar),
              ]);
              if (destroyed) return;
              const ctx = crop.getContext('2d');
              if (!ctx) throw new Error('当前设备不支持提取。');
              ctx.clearRect(0, 0, 256, 256);
              ctx.drawImage(image, 0, 0, 256, 256);
              const guess = suggestAppearance(crop);
              style = { ...getStyle(), ...guess };
              beforeTide = undefined;
              tab = 0;
              changed('已按头像估算发型、颜色和猫耳，请微调后保存。');
              render();
            }),
          'atelier-add',
        ),
      );
    controls.append(
      el('p', 'house-hint', '头像用于私信和住户卡片，立绘可在家中点开。智能提取在本机运行，正脸和纯色背景效果较好。'),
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
    for (const [i, b] of [...tabs.children].entries()) b.setAttribute('aria-pressed', String(i === tab));
    controls.replaceChildren();
    [editor, originals, sprites][tab]();
    preview();
    status();
  }
  for (const [i, label] of sections.entries()) {
    tabs.append(
      button(label, () => {
        if (i === tab) return;
        if (source && !window.confirm('放弃正在裁剪的头像？')) return;
        tab = i;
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
      frame++;
      source = null;
    },
  };
}
