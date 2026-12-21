// @ts-check
import { framePortrait } from './home-framing.js';
import { readFigure } from './home-garment.js';
import { readPortrait } from './home-vision.js';

/** @typedef {import('./home-scene.js').Appearance} Appearance */

/** A temporary, local reference. Only the derived style may enter the workshop draft.
 * @param {ImageBitmap|HTMLImageElement} image
 * @param {(style:Appearance)=>void} apply
 * @param {()=>void} cancel
 * @param {(garment:import('./home-resident.js').Garment)=>void} dress
 */
export function createReference(image, apply, cancel, dress) {
  const full = document.createElement('canvas');
  full.className = 'atelier-photo';
  full.setAttribute('aria-label', '本地参考原图');
  const w = image.width, h = image.height;
  const scale = Math.min(1, 1024 / Math.max(w, h));
  full.width = Math.max(1, Math.round(w * scale));
  full.height = Math.max(1, Math.round(h * scale));
  const source = full.getContext('2d', { willReadFrequently: true });
  const crop = document.createElement('canvas');
  crop.width = crop.height = 256;
  crop.tabIndex = 0;
  crop.setAttribute('aria-label', '参考图，拖动或用方向键将眼睛对准圆圈');
  const ctx = crop.getContext('2d', { willReadFrequently: true });
  if (!source || !ctx) throw new Error('当前设备无法分析图片。');
  source.imageSmoothingQuality = 'high';
  source.drawImage(image, 0, 0, full.width, full.height);

  const box = document.createElement('section');
  box.className = 'atelier-reference';
  const target = document.createElement('div');
  target.className = 'atelier-target';
  target.append(crop);
  const label = document.createElement('label');
  label.textContent = '缩放';
  const zoom = document.createElement('input');
  zoom.type = 'range';
  zoom.min = '0.55';
  zoom.max = '10';
  zoom.step = '0.01';
  label.append(zoom);
  const hint = document.createElement('p');
  hint.setAttribute('role', 'status');
  const read = document.createElement('button');
  read.type = 'button';
  read.className = 'atelier-add';
  read.textContent = '按取景重绘';
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.className = 'house-link';
  undo.textContent = '取消生成';
  undo.onclick = cancel;
  const figure = document.createElement('canvas');
  figure.width = 208;
  figure.height = 256;
  figure.setAttribute('aria-label', '全身参考图，移动脚底滑块校正位置');
  const body = document.createElement('div');
  body.className = 'atelier-body-target';
  body.append(figure);
  const footLabel = document.createElement('label');
  footLabel.textContent = '脚底';
  const sole = document.createElement('input');
  sole.type = 'range';
  footLabel.append(sole);
  const result = document.createElement('p');
  result.setAttribute('role', 'status');
  const redraw = document.createElement('button');
  redraw.type = 'button';
  redraw.className = 'atelier-add';
  redraw.textContent = '按脚底重绘';
  box.append(target, label, hint, read, body, footLabel, result, redraw, undo);
  let ready = false;
  function showBody(enabled = false) {
    const show = ready && enabled;
    target.hidden = label.hidden = hint.hidden = read.hidden = show;
    body.hidden = result.hidden = !show;
    footLabel.hidden = redraw.hidden = !show || sole.disabled;
  }
  showBody();

  const size = Math.min(full.width, full.height);
  const found = framePortrait(full);
  let cx = found?.cx ?? full.width / 2;
  let cy = found?.cy ?? size / 2;
  zoom.value = String(size / (found?.side ?? size));

  // Allow transparent margins around tightly cropped hair and ears. The
  // alignment guides are CSS overlays and never become part of the samples.
  function draw() {
    const side = size / Number(zoom.value);
    cx = Math.max(0, Math.min(full.width, cx));
    cy = Math.max(0, Math.min(full.height, cy));
    ctx?.clearRect(0, 0, 256, 256);
    ctx?.drawImage(full, cx - side / 2, cy - side / 2, side, side, 0, 0, 256, 256);
    box.classList.add('aligning');
    hint.textContent = '对齐双眼后重绘才会生效';
    read.disabled = false;
  }
  zoom.oninput = draw;
  let x = 0, y = 0;
  crop.onpointerdown = (e) => {
    crop.setPointerCapture(e.pointerId);
    x = e.clientX;
    y = e.clientY;
  };
  crop.onpointermove = (e) => {
    if (!crop.hasPointerCapture(e.pointerId)) return;
    const unit = size / Number(zoom.value) / crop.clientWidth;
    cx -= (e.clientX - x) * unit;
    cy -= (e.clientY - y) * unit;
    x = e.clientX;
    y = e.clientY;
    draw();
  };
  crop.onkeydown = (e) => {
    const i = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].indexOf(e.key);
    if (i < 0) return;
    e.preventDefault();
    const step = size / Number(zoom.value) / (e.shiftKey ? 25 : 100);
    cx += [0, 1, 0, -1][i] * step;
    cy += [-1, 0, 1, 0][i] * step;
    draw();
  };

  // The shoe line and the eye guides are overlays, never sampled into the outfit.
  /** @param {Appearance} style */
  function outfit(style) {
    const frame = { cx, cy, side: size / Number(zoom.value) };
    const top = Math.max(0, cy - frame.side * 0.6);
    const height = Math.max(1, full.height - top);
    const face = cy + frame.side * 0.13;
    const fitted = readFigure(full, frame, style);
    const brush = figure.getContext('2d');
    const scale = figure.height / height;
    const width = Math.min(frame.side * 3.1, figure.width / scale);
    brush?.clearRect(0, 0, figure.width, figure.height);
    brush?.drawImage(full, cx - width / 2, top, width, height,
      (figure.width - width * scale) / 2, 0, width * scale, figure.height);
    ready = true;
    body.classList.remove('adjusting');
    sole.min = String(Math.ceil(face + frame.side * 0.61));
    sole.max = String(full.height);
    sole.disabled = Number(sole.min) >= full.height;
    sole.value = String(fitted?.feet ?? Math.round(top + height * 0.96));
    redraw.disabled = true;
    sole.oninput = () => {
      body.classList.add('adjusting');
      body.style.setProperty('--sole', (Number(sole.value) - top) / height * 100 + '%');
      result.textContent = '将虚线对准鞋底';
      redraw.disabled = false;
    };
    redraw.onclick = () => {
      const garment = readFigure(full, frame, style, Number(sole.value))?.garment;
      if (!garment) {
        result.textContent = '未能取色，请调整脚底位置';
        return;
      }
      body.classList.remove('adjusting');
      redraw.disabled = true;
      result.textContent = '已重绘衣装，保留捏脸修改';
      dress(garment);
    };
    result.textContent = fitted ? '可调整脚底位置' : sole.disabled ? '请换一张全身图' : '未找到脚底，请手动调整';
    return fitted;
  }

  function generate() {
    let style;
    try {
      style = readPortrait(crop);
    } catch {
      box.classList.add('aligning');
      hint.textContent = '未识别到正脸，请对齐双眼后重试';
      return;
    }
    box.classList.remove('aligning');
    undo.textContent = '撤销生成';
    read.disabled = true;
    const fitted = outfit(style);
    hint.textContent = fitted ? '可拖动参考图调整取景' : '只生成了头部，保留原衣着';
    apply(fitted ? { ...style, garment: fitted.garment, ...(fitted.tips && { tips: fitted.tips }) } : style);
  }
  read.onclick = generate;
  draw();
  return {
    box,
    full,
    showBody,
    start() {
      if (found) generate();
      else hint.textContent = '请拖动图片，将双眼对准圆圈';
    },
  };
}
