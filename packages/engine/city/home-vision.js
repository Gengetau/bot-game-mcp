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
 * @param {RGB[]} samples @param {RGB} face */
function iris(samples, face) {
  const ranked = samples.map(color => {
    const low = Math.min(...color);
    const high = Math.max(...color);
    const contrast = Math.min(1, distance(color, face) / 32 ** 2);
    const light = high + low;
    const midtone = Math.min(1, light / 160, (510 - light) / 255);
    const score = (high - low + 12) * (510 - low) * midtone * contrast;
    return { color, score };
  });
  const best = ranked.sort((a, b) => b.score - a.score).slice(0, 4);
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

/**
 * Best-effort local suggestions for one centered, upright portrait with the eyes
 * about 60% down the crop. No face detection or image storage.
 * @param {HTMLCanvasElement} canvas
 */
export function suggestAppearance(canvas) {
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
  /** @type {RGB[]} */
  const hair = [];
  /** @type {RGB[]} */
  const skin = [];
  /** @type {RGB[]} */
  const eyes = [];
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 100; x++) {
      const color = pixel(x, y);
      if (!color) continue;
      if (!bg || distance(color, bg) > 18 ** 2) mask[100 * y + x] = 1;
      // Stay below the headband and sample the bridge and irises below the long fringe.
      if (y >= 28 && y < 42 && x >= 32 && x < 68) hair.push(color);
      if (y >= 61 && y < 70 && x >= 47 && x < 53) skin.push(color);
      const side = Math.min(x, 99 - x);
      if (y >= 59 && y < 69 && side >= 31 && side < 43) eyes.push(color);
    }
  }
  // Require at least a quarter of each sampling window to be visible.
  if (skin.length < 14 || hair.length < 126 || eyes.length < 60 || !mask.includes(1)) {
    throw new Error('请让正脸居中，并保留发顶和双眼');
  }
  const face = shade(skin, 0.5);
  const shape = silhouette(mask);
  const base = shade(hair, 0.45);
  const eye = iris(eyes, face);
  if (distance(face, base) < 16 ** 2 && distance(face, eye) < 16 ** 2) {
    throw new Error('头像颜色太接近，请换一张更清晰的正脸图');
  }
  const skinTone = closest(tones.map(tone => distance(tone, face)));
  return { hair: hex(base), eyes: hex(eye), skin: skinTone, ...shape };
}
