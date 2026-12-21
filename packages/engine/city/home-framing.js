// @ts-check
// Local framing for one upright illustrated character. Two dark eye patches
// above warmer cheeks are useful landmarks even on a small full-body drawing.

/** @param {HTMLCanvasElement} canvas */
export function framePortrait(canvas) {
  const { width, height } = canvas;
  const shortest = Math.min(width, height);
  if (shortest < 32 || Math.max(width, height) > 1024) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const { data } = ctx.getImageData(0, 0, width, height);

  // Only remove an opaque background if both top corners agree. Integral
  // images let us sample rectangles at many scales without resizing the art.
  const last = (width - 1) * 4;
  const solid = data[3] > 96 && data[last + 3] > 96 && [0, 1, 2].every(j => Math.abs(data[j] - data[last + j]) < 20);
  const stride = width + 1;
  const light = new Uint32Array(stride * (height + 1));
  const cool = new Uint32Array(light.length);
  const warm = new Uint32Array(light.length);
  const foreground = new Uint32Array(light.length);
  for (let y = 0; y < height; y++) {
    let sum = 0, blue = 0, skin = 0, visible = 0;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const i = (y + 1) * stride + x + 1;
      if (data[p + 3] >= 96) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const bg = solid && Math.max(Math.abs(r - data[0]), Math.abs(g - data[1]), Math.abs(b - data[2])) < 6;
        // Emphasize red for contrast between skin and lashes. Cool irises can be quite bright.
        sum += (2 * r + g + b) >> 2;
        if (!bg) visible++;
        if (b > r + 15) blue++;
        if (!bg && r >= 80 && r > g + 4 && r > b && g + 22 > b && g > r * .45) skin++;
      } else sum += 255;
      light[i] = sum + light[i - stride];
      cool[i] = blue + cool[i - stride];
      warm[i] = skin + warm[i - stride];
      foreground[i] = visible + foreground[i - stride];
    }
  }

  /** @param {Uint32Array} table @param {number} x @param {number} y @param {number} w @param {number} h */
  function mean(table, x, y, w, h) {
    const i = x + y * stride;
    const j = i + h * stride;
    return (table[j + w] - table[j] - table[i + w] + table[i]) / (w * h);
  }

  let best = null;
  let score = 25;
  // d is eye spacing. (x,y) starts a small box over the left upper lash.
  for (let d = Math.max(8, Math.round(shortest / 33)); d <= shortest * .45; d = Math.ceil(d * 1.1)) {
    const step = Math.max(1, Math.round(d * .07));
    const w = Math.round(d * .31), h = Math.round(d * .15);
    const down = Math.round(d * .32), mid = Math.round(d * .5);
    const bottom = Math.min(d * 6, height * .78, height - down - h);
    for (let y = Math.round(d * 1.45); y <= bottom; y += step) {
      if (y < height * .075) continue;
      for (let x = 0; x <= width - d - w; x += step) {
        const bridge = mean(warm, x + mid, y + h, w, h);
        if (bridge < .5 || mean(foreground, x, y - d, d + w, d) < .9) continue;
        const cheeks = Math.min(mean(warm, x, y + down, w, h), mean(warm, x + d, y + down, w, h));
        if (cheeks < .38) continue;

        const nose = mean(light, x + mid, y + h, w, h);
        const chin = mean(light, x + mid, y + down, w, h);
        const left = mean(light, x, y + down, w, h), right = mean(light, x + d, y + down, w, h);
        if (Math.abs(nose - chin) > 35 || Math.max(Math.abs(left - nose), Math.abs(right - nose)) > 40) continue;
        const a = Math.min(nose, left) - mean(light, x, y, w, h);
        const b = Math.min(nose, right) - mean(light, x + d, y, w, h);
        if (Math.min(a, b) < 12) continue;

        // The weaker eye limits the score. A continuous stripe (e.g. a
        // headband) lacks the lighter bridge between two isolated lashes.
        const contrast = .65 * Math.min(a, b) + .175 * (a + b);
        const center = mean(light, x + mid, y, w, h) - (left + right) / 2 + contrast;
        if (center < 10) continue;
        const top = (mean(light, x, y - h, w, h) + mean(light, x + d, y - h, w, h) - left - right) / 2 + contrast;
        const lower = mean(light, x + mid, Math.min(height - h, y + 2 * down), w, h);
        const iris = Math.min(mean(cool, x, y, w, 2 * h), mean(cool, x + d, y, w, 2 * h));
        const variation = .7 * Math.abs(nose - chin) + .16 * Math.abs(nose - lower) + .24 * Math.abs(left - right);
        const rank = .45 * contrast + .35 * top + .2 * center - variation + 38 * Math.min(1, iris * 4);

        // Favor plausible headroom and larger, centered faces over small
        // pairs of details in ribbons, jewelry and clothing.
        const cx = x + (d + w) / 2, eye = y + h;
        const position = 1 - .32 * eye / height - .55 * Math.abs(cx / width - .5);
        const headroom = Math.max(.5, 1 - .16 * Math.abs(eye / d - 2.55));
        const value = rank * Math.min(1, .65 + 4 * d / height) * (.5 + .2 * bridge + .3 * cheeks) * position * headroom;
        if (value <= score) continue;
        score = value;
        // Eyes at (37%, 63%) and (63%, 63%). Let the caller pad the crop.
        const side = d / .26;
        best = { cx, cy: eye - side * .13, side };
      }
    }
  }
  return best;
}
