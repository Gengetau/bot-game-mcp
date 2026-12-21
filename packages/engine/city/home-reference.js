// @ts-check
import { framePortrait } from './home-framing.js';
import { readPortrait } from './home-vision.js';

/** @typedef {import('./home-scene.js').Appearance} Appearance */

/** A temporary, local reference. Only the derived style may enter the workshop draft.
 * @param {ImageBitmap|HTMLImageElement} image
 * @param {(style:Appearance)=>void} apply
 * @param {()=>void} cancel
 */
export function createReference(image, apply, cancel) {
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
  box.append(target, label, hint, read, undo);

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
    hint.textContent = '可拖动参考图调整取景';
    apply(style);
  }
  read.onclick = generate;
  draw();
  return {
    box,
    full,
    start() {
      if (found) generate();
      else hint.textContent = '请拖动图片，将双眼对准圆圈';
    },
  };
}
