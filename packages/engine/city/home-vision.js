// @ts-check
/** @typedef {number[]} RGB */

// Median bridge-of-nose samples in the same order as the resident skin ramps.
const tones = [
  [255, 227, 197], [255, 238, 230], [255, 199, 175], [220, 155, 109], [148, 90, 66],
];

// Each pair covers the original and softer silhouettes of the same cut.
// With ears, a smaller framing hides the bun, so compare the exposed crown instead.
const cuts = [
  [[76, 77, 77, 75, 50], [63, 76, 73, 56, 60]],
  [[74, 77, 45, 59, 4], [60, 77, 43, 54, 8]],
  [[71, 96, 88, 99, 0], [55, 97, 96, 93, 7]],
  [[72, 77, 79, 59, 0], [59, 76, 74, 56, 7]],
  [[73, 78, 77, 75, 0], [58, 78, 84, 95, 7]],
  [[95, 82, 80, 89, 0], [92, 82, 81, 80, 0]],
];
const cutsWithEars = [
  [[75, 70, 69, 68, 1], [75, 67, 65, 52, 5]],
  [[75, 70, 40, 54, 6], [75, 70, 38, 52, 8]],
  [[75, 87, 80, 88, 16], [75, 86, 88, 84, 12]],
  [[75, 70, 71, 54, 16], [75, 68, 66, 52, 12]],
  [[75, 71, 69, 68, 16], [75, 67, 76, 86, 12]],
  [[82, 75, 72, 78, 0], [80, 74, 73, 70, 0]],
];

/** @param {number[]} a @param {number[]} b */
function distance(a, b) {
  return a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0);
}

/** @param {number[]} scores */
function closest(scores) {
  return scores.indexOf(Math.min(...scores));
}

/** @param {RGB} color */
function hex(color) {
  return '#' + color.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}

/** Pick an actual sample instead of mixing highlight and shadow hues.
 * @param {RGB[]} samples @param {number} fraction */
function shade(samples, fraction) {
  samples.sort(([r, g, b], [x, y, z]) => r + g + b - x - y - z);
  return samples[Math.floor(samples.length * fraction)];
}

/** Prefer chromatic midtones over lashes, catchlights and nearby skin.
 * @param {RGB[]} samples @param {RGB} face @param {boolean} [aligned] */
function iris(samples, face, aligned = false) {
  const ranked = samples.map(color => {
    const low = Math.min(...color);
    const high = Math.max(...color);
    // With the iris isolated, favour the lit lower half over the shadow of
    // the upper lashes. The broader legacy samples include the cheeks.
    const light = high + low;
    const visibility = aligned
      ? Math.min(1, high / 210, (375 - low) / 250) * Math.min(1, Math.sqrt(distance(color, face)) / 70)
      : (510 - low) * Math.min(1, light / 160, (510 - light) / 255) * Math.min(1, distance(color, face) / 32 ** 2);
    const score = (high - low + 12) * visibility;
    return { color, score };
  });
  const best = ranked.sort((a, b) => b.score - a.score).slice(0, aligned ? 5 : 4);
  return [0, 1, 2].map(i => best.reduce((sum, { color }) => sum + color[i], 0) / best.length);
}

/** @param {Uint8Array} mask */
function silhouette(mask) {
  // All coordinates and fill ratios are percentages of the square crop.
  /** @param {number} x @param {number} y @param {number} right @param {number} bottom */
  function fill(x, y, right, bottom) {
    let count = 0;
    for (let j = y; j < bottom; j++) {
      for (let i = x; i < right; i++) count += mask[j * 100 + i];
    }
    return (100 * count) / ((right - x) * (bottom - y));
  }
  /** @param {number} x @param {number} right */
  function peak(x, right) {
    for (let y = 0; y < 30; y++) if (fill(x, y, right, y + 1) > 12) return y;
    return 30;
  }

  // Measure the outer contour below the tips even if interior colours match the background.
  for (let y = 22; y < 100; y++) {
    const row = mask.subarray(y * 100, (y + 1) * 100);
    const start = row.indexOf(1);
    if (start !== -1) row.fill(1, start, row.lastIndexOf(1));
  }
  // Require two distinct points above the crown, not just one bun or ribbon.
  const tip = Math.max(peak(8, 30), peak(70, 92));
  const ears = tip < 18 && tip + 3 < peak(40, 60);
  const feature = [
    fill(0, 22, 100, 34),
    fill(0, 45, 100, 61),
    fill(0, 76, 100, 82),
    fill(0, 90, 100, 96),
    ears ? fill(38, 10, 62, 16) / 3 : Math.abs(fill(10, 12, 38, 23) - fill(62, 12, 90, 23)),
  ];
  const scores = (ears ? cutsWithEars : cuts).map(([a, b]) => Math.min(distance(a, feature), distance(b, feature)));
  return { cut: closest(scores), ears };
}

/** @param {HTMLCanvasElement} canvas @param {boolean} aligned */
function sample(canvas, aligned) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx || width !== height || width < 32 || width > 1024) throw new Error('请使用正方形头像');
  const { data } = ctx.getImageData(0, 0, width, height);

  /** @param {number} x @param {number} y */
  function pixel(x, y) {
    const i = 4 * (Math.floor((y + 0.5) * height / 100) * width + Math.floor((x + 0.5) * width / 100));
    return data[i + 3] < 96 ? null : [data[i], data[i + 1], data[i + 2]];
  }

  // Only subtract an opaque background if both upper corners agree.
  const left = pixel(2, 2);
  const right = pixel(97, 2);
  const bg = left && right && distance(left, right) < 32 ** 2 ? left : null;
  const mask = new Uint8Array(10000);
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) {
      const color = pixel(x, y);
      if (color && (!bg || distance(color, bg) > 18 ** 2)) mask[100 * y + x] = 1;
    }
  }

  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {boolean} [foreground] */
  function region(x, y, w, h, foreground = false) {
    const colors = [];
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) {
        const c = pixel(i, j);
        if (c && (!foreground || !bg || distance(c, bg) > 30 ** 2)) colors.push(c);
      }
    }
    return colors;
  }

  // Stay below the headband. With the two eye marks aligned, sample skin
  // further down the bridge, away from any long fringe.
  const hair = aligned ? region(32, 31, 36, 11) : region(32, 28, 36, 14);
  const skin = aligned ? region(47, 67, 6, 8) : region(47, 61, 6, 9);
  // Require at least a quarter of each sampling window to be visible.
  if (skin.length < 14 || hair.length < 126 || !mask.includes(1)) {
    throw new Error('请让正脸居中，并保留发顶和双眼');
  }
  const face = shade(skin, aligned ? 0.6 : 0.5);
  const base = shade(hair, 0.45);
  const skinTone = closest(tones.map(tone => distance(tone, face)));
  return { shape: silhouette(mask), pixel, region, base, face, skinTone };
}

/** Legacy palette and silhouette suggestions for a cropped avatar.
 * @param {HTMLCanvasElement} canvas */
export function suggestAppearance(canvas) {
  const { shape, region, base, face, skinTone } = sample(canvas, false);
  const eyes = [...region(31, 59, 12, 10), ...region(57, 59, 12, 10)];
  if (eyes.length < 60) throw new Error('请让正脸居中，并保留发顶和双眼');
  const eye = iris(eyes, face);
  if (distance(face, base) < 16 ** 2 && distance(face, eye) < 16 ** 2) {
    throw new Error('头像颜色太接近，请换一张更清晰的正脸图');
  }
  return { hair: hex(base), eyes: hex(eye), skin: skinTone, ...shape };
}

/** @typedef {ReturnType<typeof sample>} Samples */

// Trace where the bangs end and the forehead begins. A thin line, glint or
// eyebrow should not supply the edge. Require a patch of skin below each point.
/** @param {Samples} samples */
function traceFringe({ pixel, base, face }) {
  if (distance(base, face) < 26 ** 2) return;
  const points = [];
  let found = 0;
  for (let x = 26; x <= 74; x += 4) {
    let run = 0;
    const bottom = x >= 46 && x <= 54 ? 65 : 58;
    let edge = Math.min(bottom, 63);
    for (let y = 36; y <= bottom; y++) {
      let matches = 0;
      for (let dx = -1; dx <= 1; dx++) {
        const c = pixel(x + dx, y);
        if (c && distance(c, face) < Math.min(54 ** 2, distance(c, base))) matches++;
      }
      run = matches >= 2 ? run + 1 : 0;
      if (run === 3) {
        edge = y - 2;
        break;
      }
    }
    if (run === 3) found++;
    points.push(edge);
  }
  return found >= 3 ? points : undefined;
}

/** @param {Samples} portrait @param {number} x */
function readEye({ region, face }, x) {
  const samples = region(x - 4, 60, 9, 8).filter(c => distance(c, face) > 40 ** 2);
  if (samples.length < 5) throw new Error('请调整图片，让两只眼睛都对准标记。');
  // A tilted face can put more warm cheek than iris in the lower half.
  // Prefer a cluster of cool iris pixels over isolated blush and stray bangs.
  const cool = samples.filter(([r, g, b]) => Math.max(g, b) > r + 26 && Math.max(g, b) > 118);
  if (cool.length >= 9 && cool.length >= samples.length * 0.16) return iris(cool, face, true);
  return iris(samples, face, true);
}

/** @param {RGB} c */
function chroma(c) {
  return Math.max(...c) - Math.min(...c);
}

/** Compare colour direction independently of the light falling on one eye.
 * @param {RGB} a @param {RGB} b */
function differentHue(a, b) {
  /** @param {RGB} c */
  const hue = c => c.map(v => (v - Math.min(...c)) / chroma(c));
  return Math.min(chroma(a), chroma(b)) > 26 && distance(a, b) > 52 ** 2 && distance(hue(a), hue(b)) > 0.55;
}

/** @param {Samples} portrait @param {RGB[][]} sides @param {RGB[][]} corners
 * @returns {'none' | 'lace' | 'bow' | 'flower' | 'stars' | 'headphones' | 'horns' | 'fins'} */
function headwear({ region, base }, sides, corners) {
  // Counts refer to a 100x100 grid. Check both sides for dark cups with
  // bright rims, light peaks at the temples or blue flares at eye level.
  const headphones = [13, 61].every(x => {
    const rim = region(x, 8, 26, 24, true);
    const cup = region(x < 50 ? 0 : 78, 40, 22, 31, true);
    return rim.filter(c => Math.max(...c) < 112).length > 80
      && rim.filter(([r, g, b]) => b > 145 && b > r + 49 && b >= g).length > 8
      && cup.filter(c => Math.max(...c) < 112).length > 36;
  });
  if (headphones) return 'headphones';
  if (Math.min(...base) > 185 && corners.every(colors =>
    colors.length < 560 && colors.filter(([r, g, b]) => b > 195 && g > 157 && r > 175 && b >= r - 2).length > 40))
    return 'horns';
  /** @param {RGB} color */
  const luminous = ([r, g, b]) => b > 205 && b > r + 49 && g > r + 25;
  if ([0, 82].every(x => region(x, 50, 18, 19, true).filter(luminous).length >
    40 + region(x, 30, 18, 19, true).filter(luminous).length)) return 'fins';
  const band = region(23, 1, 54, 26, true);
  // Keep bright hair and bare light backgrounds out of the lace count.
  if (Math.min(...base) < 185 && band.filter(c => Math.min(...c) > 214).length > 110) return 'lace';
  const gold = sides.map(s => s.filter(([r, g, b]) => r > 210 && g > 130 && r - g < 83 && g - b > 45).length);
  const dark = sides.map(s => s.filter(c => Math.max(...c) < 95).length);
  if (Math.max(...gold) > 22 && Math.max(...gold) > Math.min(...gold) * 2)
    return Math.max(...dark) > 65 ? 'flower' : 'stars';
  if (Math.min(...base) > 105 && Math.abs(dark[0] - dark[1]) > 105) return 'bow';
  return 'none';
}

/** @param {Samples} portrait */
function details(portrait) {
  const { region, base, face, shape } = portrait;
  const sides = [region(0, 26, 25, 29, true), region(75, 26, 25, 29, true)];
  const corners = [region(0, 0, 25, 27, true), region(75, 0, 25, 27, true)];
  const ornament = headwear(portrait, sides, corners);
  // Headbands and loose strands can obscure the gap between the ears.
  const pinkEars = corners.every(c => c.filter(([r, g, b]) =>
    r > 203 && r - g > 24 && Math.abs(g - b) < 32).length > 36);
  const ears = !['horns', 'headphones', 'fins'].includes(ornament) && (shape.ears || pinkEars);

  // Compare both locks below the cheeks. An isolated shadow or a bright
  // accessory on one side isn't evidence of a gradient.
  const locks = [region(12, 77, 13, 18, true), region(75, 77, 13, 18, true)]
    .map(colors => colors.filter(c => distance(c, face) > 35 ** 2));
  const long = locks.every(colors => colors.length >= 75);
  const cut = long && (shape.cut !== 2 || sides.some(s => s.length < 350)) ? 4 : shape.cut;
  if (long) {
    const tips = locks.map(colors => shade(colors, 0.7));
    if (distance(tips[0], tips[1]) < 55 ** 2 && tips.every(c =>
      differentHue(base, c) || (distance(base, c) > 52 ** 2 && chroma(c) > chroma(base) + 22))) {
      return { cut, ears, ornament, tips: hex(tips[0].map((v, i) => (v + tips[1][i]) / 2)) };
    }
  }
  return { cut, ears, ornament };
}

/**
 * Generate a complete, editable character from an aligned illustration.
 * Coordinates are percentages, with the eye centres at (37,63) and (63,63).
 * @param {HTMLCanvasElement} canvas
 */
export function readPortrait(canvas) {
  const portrait = sample(canvas, true);
  const left = readEye(portrait, 37), right = readEye(portrait, 63);
  const two = differentHue(left, right);
  const fringe = traceFringe(portrait);
  return {
    hair: hex(portrait.base),
    skin: portrait.skinTone,
    eyes: hex(two ? left : left.map((c, i) => (c + right[i]) / 2)),
    ...details(portrait),
    ...(two && { rightEye: hex(right) }),
    ...(fringe && { fringe }),
  };
}
