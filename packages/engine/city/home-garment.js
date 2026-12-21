// @ts-check
/** @typedef {import('./home-resident.js').Appearance} Appearance */
/** @typedef {import('./home-resident.js').Garment} Garment */
/** @typedef {{cx:number,cy:number,side:number}} Frame */
/** @typedef {number[]} RGB */

/** @param {RGB} color */
function hex(color) {
  return '#' + color.map(v => v.toString(16).padStart(2, '0')).join('');
}

/** @param {RGB} c */
const light = c => c[0] + c[1] + c[2];
/** @param {RGB[]} samples @param {number} [fraction] */
function shade(samples, fraction = .5) {
  return samples.sort((a, b) => light(a) - light(b))[Math.floor(samples.length * fraction)];
}

/** @param {HTMLCanvasElement} canvas @param {Frame} frame */
function reference(canvas, { cx, cy, side }) {
  const { width, height } = canvas;
  const eye = cy + side * .13;
  if (Math.min(width, height) < 32 || Math.max(width, height) > 1024 ||
      !Number.isFinite(eye + side + cx) || side < 16 || eye < 0 || eye >= height || cx < 0 || cx >= width) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const { data } = ctx.getImageData(0, 0, width, height);
  /** @param {number} x @param {number} y */
  function pixel(x, y) {
    if (x < 0 || x >= width || y < 0 || y >= height) return null;
    const i = (Math.floor(y) * width + Math.floor(x)) * 4;
    return data[i + 3] < 96 ? null : [data[i], data[i + 1], data[i + 2]];
  }

  // A background colour is useful only if the upper corners agree.
  const a = pixel(2, 2), b = pixel(width - 3, 2);
  const bg = a && b && a.every((v, i) => Math.abs(v - b[i]) < 24) ? a : null;
  /** @param {number} x @param {number} y */
  function foreground(x, y) {
    const c = pixel(x + cx, y);
    return c && bg && c.every((v, i) => Math.abs(v - bg[i]) < 13) ? null : c;
  }

  // Follow the centre of the figure, ignoring unrelated views, floor
  // lines, captions and stray pixels below a significant gap.
  function locate() {
    let end = eye, rows = 0;
    for (let y = Math.round(eye); y < height; y++) {
      let occupied = 0;
      for (let x = -10; x <= 10; x++) if (foreground(side * x * .05, y)) occupied++;
      rows = occupied >= 4 ? rows + 1 : 0;
      if (rows >= 2) end = y;
      if (y - end > side * .18) break;
    }
    // Cropped bodies reach the edge. The manual shoe guide can override
    // this and the conservative head-to-body ratio for short characters.
    if (end - eye < side * 2.6 || end >= height - 1) return null;
    return end;
  }
  return { foreground, eye, locate };
}

/** @param {HTMLCanvasElement} canvas @param {Frame} frame @param {Appearance} style
 * @param {number} [feet] @returns {{feet:number,garment:Garment,tips?:string}|null} */
export function readFigure(canvas, frame, style, feet) {
  const source = reference(canvas, frame);
  if (!source) return null;
  const end = feet ?? source.locate();
  if (end == null || !Number.isFinite(end) || end > canvas.height || end <= source.eye + frame.side * .6) return null;
  const unit = (end - source.eye) / 100;
  const { eye, foreground } = source;
  // The coordinate system runs from 0 at the eyes to 100 at the soles.
  // Sample both sides at half-percent intervals to allow for asymmetric outfits.
  /** @param {number} left @param {number} right @param {number} top @param {number} bottom @param {number} [side] */
  function region(left, right, top, bottom, side = 0) {
    const colors = [];
    const sides = side ? [side] : [-1, 1];
    for (let y = top; y < bottom; y += .5) {
      for (let x = left + .25; x < right; x += .5) {
        for (const s of sides) {
          const c = foreground(s * x * unit, eye + y * unit);
          if (c) colors.push(c);
        }
      }
    }
    return colors;
  }

  /** @param {number} left @param {number} right @param {number} top @param {number} bottom @param {number} [s] */
  function fill(left, right, top, bottom, s = 0) {
    return region(left, right, top, bottom, s).length / ((right - left) * (bottom - top) * (s ? 4 : 8));
  }
  const bodice = region(0, 5, 15, 21);
  const waist = region(0, 5, 22, 26);
  const lap = region(0, 6, 34, 41);
  const toes = region(1, 6, 96, 100);
  if (bodice.length < 35 || waist.length < 30 || lap.length < 60 || toes.length < 12) return null;

  // Estimate exposed skin on both arms and on each leg separately. A slit
  // can show just one leg while the other is hidden by a long skirt.
  /** @param {RGB[]} pixels */
  function exposed(pixels) {
    return pixels.filter(([r, g, b]) =>
      r > (style.skin >= 3 ? 110 : 220) && r - g >= 16 && r - g < 80 && g - b > -6 && g - b < 24
    ).length / Math.max(1, pixels.length);
  }
  const legs = region(1, 7, 59, 83);
  const calves = region(1, 7, 77, 85);
  const train = fill(9, 16, 60, 76) > .38;
  const split = [-1, 1].some(s => exposed(region(1, 6, 60, 82, s)) > .72);
  const divided = fill(0, 1, 53, 61) < .48 && fill(11, 14, 43, 49) < .8;
  const bare = exposed(legs) > .54;
  const hem = train ? (split ? 'train' : 'long')
    : divided ? (bare ? 'shorts' : 'pants') : 'short';

  const arm = region(7, 12, 15, 22);
  const elbow = region(9, 14, 25, 33);
  const cuff = region(8, 14, 27, 38);
  const sleeve = exposed(arm) > .25 && exposed(region(8, 12, 22, 31)) > .42 ? 'bare'
    : exposed(elbow) > .52 ? 'short' : exposed(cuff) > .19 ? 'puff' : 'long';
  const top = shade(bodice);
  const lower = region(0, 6, 42, 46);
  const edge = region(0, 7, 46, 51);
  const apron = hem === 'short' && edge.length > 0 && light(shade(lap)) - light(shade(edge)) > 195;
  const bottom = apron ? shade(edge) : hem === 'shorts' && lower.length ? shade(lower) : shade(lap);
  // Long outer panels show their contrasting edges at knee height.
  // A split skirt often exposes the outer fabric only below that point.
  const panel = hem === 'long' ? region(13, 20, 51, 68)
    : hem === 'train' ? region(13, 20, 74, 90) : region(8, 13, 36, 44);
  const drape = panel.length > 80 ? shade(panel, hem === 'long' ? .2 : .32) : bottom;
  const trims = [...bodice, ...waist, ...lap];
  const gold = trims.filter(([r, g, b]) => r > 182 && r > g + 14 && g > b + 38);
  const accent = gold.length > 10 ? shade(gold) : shade(trims, light(top) > 470 ? .09 : .92);
  const stars = style.ornament === 'stars' || (!train && gold.length > 10);
  const detail = apron ? 'apron' : stars ? 'stars' : hem === 'train' ? 'ribbon'
    : sleeve === 'puff' || hem === 'long' ? 'lace' : 'plain';

  // Wing tips extend to both sides and taper together below the elbows.
  // A tail needs an independent extension away from the torso on one side.
  const wings = [-1, 1].every(s => fill(21, 25, 29, 39, s) > .5 && fill(20, 24, 37, 44, s) < .45);
  const left = region(18, 25, 30, 46, -1), right = region(18, 25, 30, 46, 1);
  const tuft = left.length > right.length ? left : right;
  const tail = wings && style.ornament === 'horns' ? 'dragon'
    : style.ears && Math.abs(left.length - right.length) > 80 ? (train ? 'fluffy' : 'cat') : 'none';
  const tailColor = tail === 'dragon' ? drape : tail !== 'none' ? shade(tuft) : null;
  const ankles = region(1, 6, 89, 94);
  const shoes = shade(toes, .43);
  const boots = ankles.length > 0 && exposed(calves) > .42 && exposed(ankles) < .15;
  const footwear = boots && hem === 'shorts' ? 'sneakers' : boots && light(shoes) > 590 ? 'boots' : 'shoes';
  const tips = style.cut === 4 && !style.tips
    ? hairTips(style.hair, top, region(12, 16, 18, 29, -1), region(12, 16, 18, 29, 1))
    : undefined;
  /** @type {Garment} */
  const garment = {
    top: hex(top), bottom: hex(bottom), drape: hex(drape), accent: hex(accent),
    socks: bare || split || !calves.length ? 'bare' : hex(shade(calves)), shoes: hex(shoes),
    hem, sleeve, detail, footwear, wings, tail, tailColor: tailColor ? hex(tailColor) : style.hair,
  };
  return { feet: end, tips, garment };
}

// Long gradient hair often changes colour below the face crop. Require
// matching locks on both sides, distinct from the blouse and warmer skin.
/** @param {string} hair @param {RGB} top @param {RGB[]} left @param {RGB[]} right */
function hairTips(hair, top, left, right) {
  const base = [1, 3, 5].map(i => parseInt(hair.slice(i, i + 2), 16));
  /** @param {RGB} a @param {RGB} b */
  const difference = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const locks = [left, right].map(samples => samples.filter(c =>
    Math.max(...c) - Math.min(...c) > 46 && difference(c, top) > 48 && difference(c, base) > 70 &&
    (Math.max(c[1], c[2]) > c[0] + 15 || c[2] > c[1] + 24)));
  if (locks.some(colors => colors.length < 36)) return;
  const [a, b] = locks.map(colors => shade(colors));
  if (difference(a, b) < 44) return hex(a.map((v, i) => Math.round((v + b[i]) / 2)));
}
