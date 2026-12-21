// @ts-check
import { drawCostume } from './home-costume.js';
import { drawTail } from './home-tail.js';

/**
 * The room, wardrobe and portraits share a single 128-unit figure, anchored at the feet.
 * @typedef {import('./home-scene.js').Brush} Brush
 * @typedef {typeof colors[number]} Palette
 * @typedef {{top:string, bottom:string, drape:string, accent:string, socks:string, shoes:string,
 *   hem:'short'|'long'|'train'|'shorts'|'pants', sleeve:'bare'|'short'|'puff'|'long',
 *   detail:'plain'|'apron'|'lace'|'stars'|'ribbon', footwear:'shoes'|'boots'|'sneakers',
 *   tail:'none'|'cat'|'fluffy'|'dragon', tailColor:string, wings:boolean}} Garment
 * @typedef {{hair:string, eyes:string, cut:number, ears:boolean, rightEye?:string, tips?:string, fringe?:number[],
 *   useFigure?:boolean, garment?:Garment,
 *   ornament:'auto'|'none'|'bow'|'flower'|'pins'|'stars'|'lace'|'horns'|'fins'|'headphones', skin:number}} Appearance
 */
const ink = '#403347';
const ivory = '#fff8dd';
const colors = [
  {
    edge: '#502e38',
    shade: '#743e3d',
    mid: '#a45f4b',
    light: '#de9670',
    shine: '#ffd195',
    iris: '#178e81',
    gem: '#afffc4',
  },
  {
    edge: '#262342',
    shade: '#363459',
    mid: '#505b86',
    light: '#829ccc',
    shine: '#c2edff',
    iris: '#2f80cf',
    gem: '#77fbff',
  },
  {
    edge: '#682d44',
    shade: '#a54359',
    mid: '#d66b73',
    light: '#ffa293',
    shine: '#ffe0b9',
    iris: '#238b80',
    gem: '#b5f6a2',
  },
  {
    edge: '#45305b',
    shade: '#654377',
    mid: '#9167ab',
    light: '#c69cda',
    shine: '#ffe0ef',
    iris: '#d06337',
    gem: '#ffe566',
  },
  {
    edge: '#663842',
    shade: '#af603b',
    mid: '#e69b4d',
    light: '#ffd986',
    shine: '#fff7cf',
    iris: '#247db6',
    gem: '#7ff7f8',
  },
  {
    edge: '#1d3b53',
    shade: '#23576a',
    mid: '#398f91',
    light: '#74cebc',
    shine: '#c1f8d3',
    iris: '#cc592d',
    gem: '#ffdf73',
  },
];

/** @type {Readonly<Appearance>} */
export const tideStyle = Object.freeze({
  hair: '#434f87',
  eyes: '#4f86ca',
  cut: 4,
  skin: 1,
  ears: false,
  ornament: 'lace',
});

const skinTones = [
  {
    face: ['#f5a086', '#ffdbba', '#ffeed4', '#ffe1c5'],
    ear: '#ffbd9e',
    inner: '#e98a7c',
    hand: '#ffe1c3',
    crease: '#d18e79',
    smile: '#913f50',
  },
  {
    face: ['#eeb7ae', '#ffe7df', '#fff7ef', '#ffe9da'],
    ear: '#ffd2be',
    inner: '#e89c98',
    hand: '#fff0e5',
    crease: '#d89d97',
    smile: '#913f50',
  },
  {
    face: ['#e88476', '#ffb59d', '#ffddc5', '#ffb99d'],
    ear: '#f2a083',
    inner: '#d96763',
    hand: '#ffcab2',
    crease: '#c27365',
    smile: '#883346',
  },
  {
    face: ['#a85d49', '#cf875e', '#eab17f', '#ca855e'],
    ear: '#c57e57',
    inner: '#a05243',
    hand: '#d59869',
    crease: '#965142',
    smile: '#672d3b',
  },
  {
    face: ['#582e39', '#804836', '#a96f51', '#804739'],
    ear: '#794536',
    inner: '#562837',
    hand: '#895543',
    crease: '#522935',
    smile: '#421d2f',
  },
];

/** @param {number} seed @returns {Appearance} */
export function residentDefaults(seed) {
  const { mid, iris } = colors[seed % colors.length];
  const cut = (seed + (seed >>> 8)) % fringes.length;
  return { hair: mid, eyes: iris, cut, ears: false, ornament: 'auto', skin: 0 };
}

/** @param {string} from @param {string} to @param {number} weight */
function mix(from, to, weight) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) => {
        const a = parseInt(from.slice(i, i + 2), 16);
        const b = parseInt(to.slice(i, i + 2), 16);
        return Math.round(a + (b - a) * weight)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}

/** @param {string} color @param {boolean} paired */
function irisRamp(color, paired) {
  const iris = color.toLowerCase();
  // Keep the two hues distinct in the visible lower part of mismatched irises.
  let light = '#b5faff';
  if (paired) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(iris.slice(i, i + 2), 16));
    if (r > g && r >= b) light = g >= b ? '#ffe380' : '#ffcce0';
    else if (r > g) light = '#f3d7ff';
  }
  const gem = colors.find((p) => p.iris === iris)?.gem ?? mix(iris, light, 0.67);
  return { iris, gem };
}

/** Keep the original hand-painted ramps when editing only one feature.
 * @param {Appearance} style @returns {Palette} */
function palette(style) {
  const hair = style.hair.toLowerCase();
  const base = colors.find((p) => p.mid === hair) ?? {
    mid: hair,
    edge: mix(hair, '#170f2c', 0.72),
    shade: mix(hair, '#312340', 0.43),
    light: mix(hair, '#d8e9ff', 0.36),
    shine: mix(hair, '#f6f5ff', 0.78),
  };
  return { ...base, ...irisRamp(style.eyes, !!style.rightEye) };
}

/** @param {Brush} b @param {number} x @param {number} y @param {number} scale */
function star(b, x, y, scale) {
  b.local(x, y, scale, () => {
    b.shape(
      'M0-7 L2.4-2.5 7-2 3.7 1.6 4.3 6.3 0 4 -4.6 6.4 -3.8 1.6 -7-2 -2.4-2.5Z',
      b.shade(-6, 6, '#ffffc4', '#ffcf54', '#f3923b'),
      '#85404a',
      1.15,
    );
    b.shape('M0-4 L0.9-1 3 0 .8 .9 0 3 -.9 1 -3 0 -.9-1Z', '#fffee2');
  });
}

/** @param {Brush} b @param {Palette} p @param {Appearance} style */
function backHair(b, p, { cut, tips }) {
  const { c, shape, shade, oval } = b;
  const shadow = tips
    ? shade(-96, cut === 4 ? -20 : -43, p.mid, p.shade, p.edge, mix(p.shade, tips, 0.36), mix(p.shade, tips, 0.8))
    : shade(-96, -18, p.mid, p.shade, p.edge, p.shade, p.mid);
  const tip = tips ?? (p.mid === tideStyle.hair ? mix(p.mid, '#86c9ef', 0.53) : p.light);
  const wave = tips ? mix(p.mid, tips, 0.45) : p.mid;
  if (cut === 0) {
    oval(-17, -111, 15.5, 13.5, shade(-125, -98, p.light, p.mid, p.shade), p.edge, 1.4);
    shape('M-29-106 C-34-113-26-124-12-122 Q-26-118-29-106 M-20-102 Q-23-117-5-117 Q-17-113-20-102', p.shade + '8f');
    shape('M-28-114 Q-25-121-17-122 M-18-116 Q-13-120-8-119', null, p.shine + '88', 0.7);
    shape('M-31-100 Q-36-103-32-106 Q-32-111-28-109 Q-27-114-22-111 L-12-101Z', ivory, p.edge, 1);
  }
  if (cut === 4) {
    // One continuous mass behind the shoulders. The outer waves turn back under it.
    shape(
      'M-31-89 Q-37-66-30-54 Q-28-37-38-26 Q-23-16-11-24 Q3-18 18-23 Q30-17 36-28 Q28-46 34-67 L26-93Z',
      shadow,
      p.edge,
      1.05,
    );
  } else if (cut !== 1) {
    const neck =
      cut === 3
        ? 'Q36-48 37-51 Q35-47 31-47 L34-45 Q25-40 13-46 Q-4-43-18-45 Q-31-41-36-49 Q-30-49-33-55'
        : 'Q33-48 37-45 Q30-45 28-49 Q10-40-22-46 Q-34-43-37-48 Q-33-48-34-53';
    shape('M-34-53 Q-42-101 0-103 Q35-99 34-60 ' + neck + 'Z', shadow, p.edge, 1.25);
  }
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    if (cut === 4) {
      // Different bends on the lit and shaded sides keep the long hair from mirroring exactly.
      if (side === 1) c.translate(0.8, 1.4);
      const locks = shade(-81, -18, p.shade, p.mid, p.shade, wave, tip);
      const waves =
        side === 1
          ? 'C40-68 34-59 39-53 C50-40 38-35 45-29 Q47-28 48-32 Q49-24 42-26 C45-20 39-18 36-19 Q30-14 23-20 Q34-17 28-30'
          : 'C36-65 33-61 39-53 C46-45 40-41 44-34 Q47-31 48-36 Q50-28 42-29 C49-19 35-18 34-20 Q28-15 22-20 Q32-19 27-29';
      shape('M26-92 L34-76 ' + waves + ' C21-40 33-40 27-56 Q22-66 26-92Z', locks, p.edge, 1.32);
      shape(
        'M33-65 C31-50 46-48 41-35 Q43-44 36-48 Q26-56 33-65 M30-48 C39-38 28-38 37-26 Q31-27 29-33 Q29-37 30-39 Q33-43 30-48',
        p.edge + '78',
      );
      shape(
        'M27-59 C24-46 38-45 32-35 Q36-42 40-34 Q43-28 39-25 Q42-29 39-30 Q38-22 31-21 C36-29 28-26 28-36 Q30-40 27-46 Q22-52 27-59Z',
        shade(-58, -21, p.shade, p.mid, wave, tip),
        p.edge + '9c',
        0.72,
      );
      shape(
        'M35-57 C34-47 45-44 42-35 Q43-42 39-44 M31-45 C38-38 29-35 35-29 Q33-33 36-36 Q37-41 31-45 M33-23 Q41-25 38-34 Q39-27 33-23',
        p.light + '97',
      );
      shape('M40-42 Q42-40 41-37 M32-36 L32-34 M36-25 Q37-26 37-27 M37-22 Q40-22 41-24', null, p.shine + '77', 0.7);
      shape(
        side === 1 ? 'M37-61 C37-51 48-48 45-39 M42-37 Q47-26 43-24' : 'M36-59 Q49-48 43-39 M39-54 C46-45 43-39 47-38',
        null,
        p.edge + 'd9',
        0.65,
      );
    }
    if (cut === 2) {
      shape(
        'M25-90 Q41-94 45-82 C52-68 39-57 44-50 Q48-49 48-54 C51-44 45-41 41-44 Q40-39 46-38 Q42-36 40-37 Q44-28 35-25 Q36-30 32-30 Q24-33 27-46 C19-52 32-63 29-70Z',
        shade(-90, -25, p.mid, p.shade, p.mid, p.shade, wave, tips ?? p.light),
        p.edge,
        1.3,
      );
      shape(
        'M33-87 Q54-82 38-59 Q46-83 33-87 M36-67 C35-55 47-54 36-40 Q39-51 35-51 Q30-61 36-67 M35-53 C39-42 29-37 37-31 Q25-34 35-53',
        p.shade + 'cf',
      );
      shape(
        'M35-88 Q47-85 45-72 Q42-82 35-82 M37-59 C35-53 45-44 45-48 Q42-47 37-59 M33-41 Q29-34 36-31 Q33-35 33-41',
        p.light + '90',
      );
      shape('M41-81 Q44-78 43-75 M39-80 L40-78 M39-55 L40-52 M31-39 Q30-36 31-35', null, p.shine + '85', 0.8);
    }
    if (cut === 5) {
      oval(31, -99, 13.2, 14, shade(-112, -86, p.light, p.mid, p.shade), p.edge, 1.4);
      shape('M27-111 Q45-110 42-95 Q41-105 27-111 M35-90 Q43-98 35-106 Q39-99 35-90', p.shine + '60');
      shape('M32-111 Q39-108 40-106 M37-108 L39-106', null, p.shine + '94', 0.9);
      shape('M25-96 Q31-88 41-88 L40-84 25-86Z', '#8497c1', p.edge, 0.9);
      shape('M31-86 C45-74 32-52 42-44 Q38-43 36-46 Q39-37 32-34 Q17-42 27-69Z', shadow, p.edge, 1.25);
      shape('M33-70 Q29-47 37-42 Q30-43 30-61 M34-68 Q38-47 39-47 Q35-54 37-71', p.light + '8c');
    }
    c.restore();
  }
}

/** @param {Brush} b @param {Palette} p @param {string} pose @param {number} side */
function eye(b, p, pose, side) {
  const { c, oval, shape, shade } = b;
  const reading = pose === 'read';
  const relaxed = pose === 'sleep' || pose === 'rest';
  const lash = mix(p.edge, '#211936', 0.68);
  c.save();
  c.translate(side * 11.85, -67.35);
  c.scale(side * 0.93, 0.9);
  shape(reading ? 'M-5-10.5 Q0-12.1 5-10.6' : 'M-4.9-10.9 Q0-13.4 5.6-11', null, p.edge + 'a6', 0.72);
  if (relaxed || pose === 'tea') {
    const closed = relaxed ? 'M-6 0 C-2 3 3 3 7-0.6 Q5 4 1 3.6 Q-3 3.5-6 0Z' : 'M-6 1 C-3-5 5-5 7 1 Q2-3-6 1Z';
    shape(closed, lash, lash, 0.53);
    shape(relaxed ? 'M5 1.6 Q7 2 8 0 M4 2.6 L6 3.3' : 'M5-1 Q7 0 8-2', null, lash, 0.95);
    c.restore();
    return;
  }

  // The upper lash shades the iris. Highlights stay on the window side of both eyes.
  const lid = reading
    ? 'M-6.5-1.5 Q-1-5 6.4-2.4 Q8 6 0 6 Q-6.5 6-6.5-1.5Z'
    : 'M-6.9-2.8 C-6.3-5.8 3-6.4 6.7-4.35 Q7.9 5.8 0 6 Q-6.5 6-6.9-2.8Z';
  shape(lid, shade(-6, 4, '#a295b1', '#f9f3fa', '#fffdfb'));
  c.save();
  c.clip(new Path2D(lid));
  c.translate(pose === 'window' ? -1.65 * side : -0.36, reading ? 1.35 : pose === 'window' ? -1 : -0.35);
  c.scale(side, 1);
  const rim = mix(p.iris, '#201838', 0.59);
  oval(0, 0, 5.36, 6.4, shade(-5, 5.8, '#221b3f', rim, p.iris, p.gem), rim, 0.62);
  oval(0, -0.8, 2.58, 3.9, shade(-5, 3, '#1f1936', rim, mix(p.iris, '#211e49', 0.38)));
  shape(
    'M-4.9 0.6 Q-3.8 3.2-1.9 3.4 L-2 2.6 Q0 4 2.2 2.5 L2.1 3.2 Q4 2.7 4.8 0 Q4.6 5.7 0 5.7 Q-4.7 5.4-4.9 .6',
    p.gem + 'ad',
  );
  shape('M-3.9 2.6 L-3.3 3.5 M-2.1 4 L-1.6 4.6 M2.2 3.7 L2.7 3.2 M3.2 2.8 L3.7 1.9', null, '#fffde8b0', 0.42);
  oval(0, 4.6, 1.6, 0.5, '#fcfff7c3');
  oval(-3.12, -1.7, 1.14, 1.39, '#fffefb');
  oval(-1.47, -0.19, 0.36, 0.43, '#fffbeeff');
  oval(3.4, 1.5, 0.68, 0.76, '#fffefa');
  oval(1.6, -3, 1.05, 0.5, '#eedbff85');
  c.restore();
  shape(
    reading
      ? 'M-7-1 C-4-5.7 3-5 6-4 Q8-3.8 9-5 L8-3 Q8-2 6.8-1 L6 0 Q5-2.8 2-2.8 Q-4-3.3-7-1Z'
      : 'M-7.4-1.5 C-6.8-6.6 1-7.2 6-5.9 Q7.8-5.5 8.7-7 L8.15-5.15 Q9-5.25 9.6-6 Q9.2-3.8 7.35-3.5 L6.9-.8 Q6.2-4.9 1-4.7 Q-5.7-5-7.4-1.5Z',
    lash,
    lash,
    0.6,
  );
  shape('M4 5 Q6 4.3 6.3 2.4', null, rim, 0.61);
  c.restore();
}

/** @param {Brush} b @param {Palette} p @param {string} pose @param {Appearance} style
 * @param {typeof skinTones[number]} tone */
function face(b, p, pose, { cut, rightEye }, tone) {
  const { c, shape, oval, shade, glow } = b;
  const skin = shade(-83, -55, ...tone.face);
  for (const s of [-1, 1]) {
    oval(s * 26.4, -66, 3.7, 3.8, tone.ear, tone.crease, 0.9);
    oval(s * 27, -66, 1.8, 2.1, tone.inner);
  }
  shape(
    'M-28-81 C-30-63-24-55.5-2-54.9 Q0-54.6 2-54.9 C24-55.5 30-63 28-81 C25-113-25-113-28-81Z',
    skin,
    mix(tone.crease, ink, 0.42),
    0.86,
  );
  c.save();
  if (pose === 'window') c.translate(-1.65, -0.75);
  if (pose === 'read') c.translate(0, 0.7);
  for (const s of [-1, 1]) {
    glow(s * 17, -62.8, 7.2, '#ff7f922f');
    oval(s * 17, -62.5, 4.2, 1.55, '#f27d883c');
    for (const i of [-1.5, 0, 1.5]) shape(`M${s * 17 + i}-63.1 l-.65 1.2`, null, '#c950606f', 0.42);
    oval(s * 19, -63.6, 0.79, 0.45, '#fff7e5ba');
    eye(b, s === 1 && rightEye ? { ...p, ...irisRamp(rightEye, true) } : p, pose, s);
  }
  if (cut === 0)
    for (const s of [-1, 1]) {
      oval(13 * s, -60.8, 0.3, 0.3, '#b75850');
      oval(15 * s, -60.2, 0.36, 0.32, '#b75850');
    }
  if (pose === 'sleep' || pose === 'rest') oval(0, -59.8, 0.98, 0.68, tone.smile);
  else if (pose === 'tea' || pose === 'sit') {
    shape('M-2.1-61 Q0-60 2.1-61 Q1.8-57.9 0-58 Q-1.8-57.9-2.1-61Z', '#c86777', tone.smile, 0.64);
    oval(0, -58.8, 1.05, 0.45, '#ffb9b1');
  } else {
    const smile = cut === 2 || cut === 5 ? 'M-2-60 Q-1-58.7 0-60 Q1-58.7 2-60' : 'M-1.55-60 Q0-58.6 1.55-60';
    shape(pose === 'read' ? 'M-1.2-60.1 Q0-59.3 1.2-60.1' : smile, null, mix(tone.smile, ink, 0.31), 0.71);
  }
  c.restore();
}

// The lower edge of the fringe runs from right to left. Leave the eye corners clear at room scale.
const fringes = [
  'Q21-77 22-92 Q11-79-6-77 Q-3-79-2-85 Q-12-75-21-76 L-19-80 Q-24-76-28-71',
  'L24-74 L20-84 Q15-78 7-76 L9-81 L-8-74 L-5-80 L-15-76 L-14-83 L-24-74 L-25-80 L-28-71',
  'Q22-75 16-84 Q15-80 19-77 Q10-78 3-89 Q5-77-10-74 Q-6-79-7-84 Q-13-74-22-76 L-20-79 L-28-71',
  'Q24-82 20-85 L22-76 Q12-76 10-85 Q8-77 0-74 L1-78 Q-8-73-17-76 L-14-80 L-19-77 L-22-83 Q-24-76-28-71',
  'Q20-75 15-87 Q15-79 19-76 Q14-78 10-83 Q9-77 6-73 L6-76 Q3-72 3-69 Q-4-73-8-84 L-8-78 Q-12-81-12-85 Q-17-78-20-77 L-19-82 Q-24-76-28-71',
  'L24-76 L18-77 L17-83 L14-76 L5-76 L4-80 L2-75 L-6-76 L-7-86 L-11-76 L-23-76 L-25-80 L-28-71',
];

/** Convert the measured edge into curved locks. The crop spans 26–74% across
 * the face, with the eyes at 37% and 63%. Compress the height above the lashes
 * and let only the central lock reach down between them.
 * @param {number[]} samples */
function tracedFringe(samples) {
  const y = samples.map((height, i) => {
    const length = (height - 36) / 27;
    const reach = i === 6 ? 16 : i === 0 || i === 12 ? 13 : 11;
    return -87 + length * reach;
  });
  const dx = 11.85 * 4 / 13;
  let path = `Q24-76 ${6 * dx} ${y[12]}`;
  for (let i = 11; i >= 1; i--) {
    const x = (i - 6) * dx;
    // Sweep locks toward the temples. Round out noisy samples between the partings.
    const gap = y[i] <= y[i - 1] && y[i] <= y[i + 1];
    if (gap && (y[i - 1] - y[i] > 1.5 || i % 3 === 1)) {
      const lean = x > 0 ? -2 : 2;
      path += `Q${x + 0.8} ${y[i]} ${x + 0.5} ${y[i] - 0.5} L${x + lean} ${y[i] - 5}`;
    }
    path += `Q${x} ${y[i]} ${x - dx / 2} ${(y[i] + y[i - 1]) / 2}`;
  }
  return path + `Q${-6 * dx} ${y[0]} -28-71`;
}

/** @param {Brush} b @param {Palette} p @param {Appearance} style */
function crown(b, p, { cut, tips, fringe }) {
  const { c, shape, shade, glow } = b;
  const outline =
    cut === 1
      ? 'M-28-71 L-34-71 L-33-82 L-38-80 Q-37-92-28-96 L-34-96 Q-23-110-12-109 L-16-112 Q1-116 10-110 Q23-113 28-101 Q36-95 33-85 L38-82 L33-81 L36-70 L28-71'
      : 'M-28-71 L-33-69 C-37-87-26-108-9-111 Q-3-114 5-112 C26-112 36-88 33-70 L28-71';
  const path = outline + (fringe ? tracedFringe(fringe) : fringes[cut]) + 'Z';
  c.save();
  c.translate(0, 1.7);
  shape(path, '#9d546c3d');
  c.restore();
  const base = shade(-112, -71, p.shade, p.mid, p.mid, mix(p.mid, p.shade, 0.37));
  shape(path, base, p.edge, 1.12);
  c.save();
  c.clip(new Path2D(path));
  glow(-10, -96, 22, p.light + '39');
  shape(
    'M-35-74 Q-33-98-19-101 Q-28-89-23-75 M-23-74 Q-13-85-16-98 Q-11-89-16-74 M-10-72 Q-9-94-4-99 Q-7-90 3-70 M6-70 Q11-84 7-98 Q16-84 10-75 M16-104 Q16-88 29-80 L31-69 Q18-76 16-104',
    p.shade + '80',
  );
  shape(
    'M-5-110 Q-22-102-24-89 Q-26-101-5-110 M2-109 Q-15-101-9-82 Q-7-103 2-109 M3-108 Q11-104 15-91 Q15-102 3-108 M9-109 Q23-102 26-86 Q26-103 9-109',
    p.light + '5c',
  );
  shape(
    'M-25-87 Q-21-102-10-106 M-17-80 Q-11-88-12-96 M-6-88 Q-8-102 0-107 M9-79 Q14-91 8-101 M19-96 Q20-86 26-82',
    null,
    p.edge + '66',
    0.52,
  );
  // Small broken glints follow the curvature of the part.
  shape(
    'M-23-93 L-19-96 -20-92 -23-90Z M-17-95 Q-16-99-14-98 L-15-93 -18-92Z M-6-95 L-5-98 -4-96 -5-94Z M-3-96 Q0-98 1-94 Q-1-93-2-94Z M11-94 L13-92 13-90 11-91Z M16-94 L20-91 19-89 16-91Z',
    p.shine + '63',
  );
  shape('M-19-94 L-18-95 M-12-97 L-11-96 M-2-95 L-2-96 M14-92 L14-91 M22-91 L23-89', null, p.shine + '99', 0.78);
  c.restore();

  // A narrow forelock passes in front of the cheek and joins the lower curls.
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    const short = cut === 1 || cut === 3;
    const lock =
      cut === 1
        ? 'M27-90 Q36-87 32-74 L35-67 L31-68 L29-61 Q23-69 24-82'
        : short
          ? 'M27-91 Q36-78 30-64 Q28-57 34-55 Q28-50 24-54 Q22-56 23-62 L20-59 Q24-71 23-82'
          : 'M27-93 Q37-79 30-67 C27-60 29-57 26-54 Q19-47 25-42 Q16-44 19-53 Q20-56 22-59 Q17-56 15-56 Q25-64 22-79';
    const end = cut === 1 ? -61 : short ? -53 : -43;
    const color = tips
      ? shade(-87, end, p.mid, p.mid, p.shade, mix(p.mid, tips, 0.35), tips)
      : shade(-90, -43, p.mid, p.mid, p.shade, p.mid, p.light);
    shape(lock, color, p.edge, 1.05);
    shape(
      short ? 'M28-81 Q32-73 27-67 Q29-74 26-78' : 'M28-82 Q33-71 24-61 Q29-71 26-78 M23-58 Q18-48 22-45 Q22-52 24-54',
      p.light + '84',
    );
    shape('M29-88 Q34-77 30-70 M27-74 L26-70', null, p.shine + '56', 0.73);
    if (!short) shape('M22-69 C21-59 14-57 17-51 M24-58 Q16-53 19-48', null, p.edge + 'c8', 0.56);
    c.restore();
  }
}

/** @param {Brush} b @param {Palette} p */
function flyaway({ shape }, p) {
  shape('M-1-111 C1-130-13-129-19-119 Q-22-114-18-112 C-20-123-2-128-2.5-111Z', p.mid, p.edge, 1.02);
  shape('M-17-120 Q-13-124-8-124', null, p.light, 0.62);
}

/** @param {Brush} b @param {Palette} p */
function laceBand({ c, shape, oval, local, shade }, p) {
  const edge = mix(p.edge, '#534965', 0.35);
  shape('M-32-78 C-33-130 33-130 32-78 C29-124-29-124-32-78Z', '#a3afd1', edge, 1.45);
  // Fan the pleats around the crown, with a violet fold shadow on the inside.
  for (let i = -7; i <= 7; i++) {
    const a = i * 0.197;
    local(30.7 * Math.sin(a), -79.3 - 34 * Math.cos(a), 1 - 0.004 * i * i, () => {
      c.rotate(a);
      shape(
        'M-3.9 .2 L-4.1-2.9 Q-4.2-4.5-2.4-4.7 Q-.7-7 1.8-5.2 Q4.8-5.6 4.2-2.5 L3.5 .5 Q0 2-3.9 .2Z',
        shade(-6, 1, '#fffef5', '#fbf7ff', '#c4c6e1'),
        edge,
        0.79,
      );
      shape('M-3.1-3.4 L-1.9 .5 L-1 .6 M2.4-4 L1.1 .5 L2 .6', '#a6a9c875');
      oval(-0.7, -3.9, 1.5, 0.7, '#fff');
    });
  }
  shape('M-30-82 C-29-123 29-123 30-82', null, edge, 1.38);
  shape('M-30-82 C-29-124 29-124 30-82', null, '#b7c5e4', 0.6);
  local(30, -84, 0.84, () => {
    c.rotate(-0.33);
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      shape('M0 0 L3 9 L5 6 L8 7 L3-2Z', '#447aaa', edge, 0.89);
      shape('M0 0 C4-8 9-6 7-2 Q8 4 1 2Z', shade(-5, 3, '#b9edf7', '#548ec6', '#2a487a'), edge, 1);
      shape('M1 1 L5-2 L3 1Z', '#3033679e');
      c.restore();
    }
    oval(0, 0, 2.25, 2.5, '#fff4da', edge, 0.92);
    oval(-0.2, 0, 1.15, 1.55, '#5aafce');
    oval(-0.7, -0.5, 0.58, 0.58, '#fff');
  });
}

/** @param {Brush} b @param {Palette} p */
function sideRibbons({ c, shape, shade, oval }, p) {
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    shape(
      'M27-80 Q35-80 40-74 Q43-71 46-71 Q43-68 38-69 L39-67 Q34-64 28-67Z',
      shade(-79, -66, p.mid, p.shade, p.light),
      p.edge,
      1.28,
    );
    shape('M30-74 Q36-74 42-70 L37-70 L38-68 Q34-68 31-69Z', '#dbecfa', p.edge, 0.72);
    oval(35, -67.2, 1.26, 1.64, '#fff5dd', p.edge, 0.72);
    c.restore();
  }
}

/** @param {Brush} b @param {Palette} p */
function catEars({ c, shape, shade }, p) {
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    shape(
      'M13-109 Q19-117 29-122 Q32-124 32.5-121 Q35-108 30-94 L17-100Z',
      shade(-123, -97, p.light, p.mid, p.shade),
      p.edge,
      1.4,
    );
    shape('M18-109 Q23-115 30-118 Q32-110 30-101Z', shade(-118, -102, '#af5462', '#f4a8aa', '#ffe7d6'), p.edge, 1);
    shape('M20-109 L22-113 25-109 26-114 28-108 31-110 29-102Z', ivory, '#ce7a70', 0.64);
    shape('M17-113 Q23-119 30-121 L27-118 28-120Z M32-114 Q34-108 32-104Z', p.shine);
    c.restore();
  }
}

/** @param {Brush} b @param {string} choice */
function headpiece(b, choice) {
  const { c, shape, oval, shade, local } = b;
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    if (choice === 'headphones') {
      const rim = '#222338', ice = '#c6f7ff';
      shape('M12-108 Q19-114 30-117 Q32-117 32-114 L30-98Z', shade(-117, -98, '#626379', rim), rim, 1.3);
      shape('M17-108 L29-114 L28-103Z', rim, '#79ceff', 1.7);
      const arc = 'M0-110 C21-111 33-97 33-72';
      shape(arc, null, rim, 7);
      shape(arc, null, '#464559', 5);
      shape('M7-111 C23-110 34-96 34-75', null, '#9a9cb4', 1);
      local(34, -73, 1, () => {
        oval(-2.8, 0, 6, 12.8, '#393749', rim, 1.4);
        oval(1, 0, 8.4, 12.2, shade(-12, 12, '#767a90', '#222033', '#484458'), rim, 1.3);
        oval(2.1, 0, 6.35, 9.74, '#282a40', '#73c7ff', 1.32);
        shape('M-3-5 Q1-14 7-6 M2 10 Q5 10 7 6', null, ice, 0.95);
        shape('M-.9 3 Q-.9 1 1.8-.3 Q4.9 1 4.9 3 Q5 5 2 4 Q-1 5-.9 3Z', ice, '#79c4ff', 0.61);
        for (const [x, y] of [[-1,-1], [0.8,-3.6], [3.25,-3.6], [5,-1]]) oval(x, y, 1, 1.3, ice);
      });
    } else if (choice === 'fins') {
      local(29, -73, 0.92, () => {
        shape('M-2-9 C4-9 6-2 20-1 L17 1 L19 1 Q14 4 10 3 L12 5 Q4 7 2 4 L3 6 Q-2 3-2-9Z',
          shade(-9, 6, '#203a7ed9', '#347cdde3', '#77d8ffde', '#dcfcffea'), '#273868', 1.16);
        shape('M0-6 Q6-2 16 0 M0-4 Q6 2 12 2 M0-2 Q4 4 9 4', null, '#b5eeffd9', 0.85);
        shape('M2-6 Q7-2 19-1 L16 0 Q8-1 2-6Z', '#95ceff');
        oval(3, 1, 0.86, 0.86, '#fff');
      });
    } else {
      shape('M17-103 Q16-109 23-114 Q29-118 24-127 Q32-125 32-118 Q34-115 33-113 Q39-109 37-104 ' +
        'Q39-98 30-94 Q21-94 17-103Z', shade(-127, -94, '#edebff', '#fff', '#e4ddf7', '#aaa0cb'), '#625480', 1.29);
      shape('M26-125 Q32-117 27-111 Q20-104 27-98 Q16-104 24-112 Q31-117 26-125Z', '#afa0cc85');
      shape('M27-121 Q29-119 32-119 M26-117 Q29-114 33-114 M22-113 Q28-110 29-105 Q33-109 37-109 ' +
        'M18-107 Q25-105 27-100 Q34-105 37-104 M20-101 Q25-101 28-97 Q31-100 36-100', null, '#9182ad', 0.96);
      shape('M28-122 L29-121 M28-115 L29-114 M28-110 L30-108 M28-104 L29-103 M29-99 L31-100', null, '#fff', 1.37);
    }
    c.restore();
  }
}

const autoOrnaments = ['flower', 'pins', 'bow', 'bow', 'lace', 'stars'];

/** @param {Brush} b @param {string} choice @param {number} cut */
function ornament(b, choice, cut) {
  const { c, oval, local, shape, shade } = b;
  if (choice === 'fins' || choice === 'horns' || choice === 'headphones') headpiece(b, choice);
  else if (choice === 'flower') {
    local(-28, -91, 0.8, () => {
      for (let i = 0; i < 5; i++) {
        c.rotate(Math.PI * 0.4);
        oval(0, -5, 3.8, 5.5, shade(-10, 0, '#fffef7', ivory, '#edaabc'), '#965663', 0.87);
        shape('M-.5-6 Q0-5 .7-3', null, '#cf8396', 0.6);
      }
      oval(0, 0, 3.6, 3.6, '#ffb63e', '#a04a44', 1.2);
    });
  } else if (choice === 'pins') {
    shape('M21-91 L30-85 M24-96 L33-90', null, ink, 3.3);
    shape('M21-91 L30-85 M24-96 L33-90', null, '#f5c25c', 1.9);
    star(b, 32, -90, 0.57);
  } else if (choice === 'stars') {
    for (const s of [-1, 1]) {
      shape(`M${s * 37}-87 v13`, null, '#e69945', 1.65);
      oval(s * 37, -74, 3.5, 3.6, '#fff1a0', '#923e43', 1.3);
      oval(s * 36.2, -75, 1.3, 1.3, 'white');
      star(b, s * 35, -86, 0.72);
    }
  } else if (choice === 'bow') {
    const ruby = cut === 2,
      gold = !ruby && cut !== 4;
    for (const s of ruby ? [-1, 1] : [gold ? 1 : -1]) {
      local(s * 30, ruby ? -86 : -92, ruby ? 0.71 : 0.82, () => {
        c.rotate(-s * 0.34);
        const ribbon = ruby ? '#982e50' : gold ? '#d45b37' : '#2470a3';
        const light = ruby ? '#ff85a6' : gold ? '#ffcd47' : '#6ce2ec';
        const satin = shade(-8, 8, '#fffeca', light, ribbon);
        shape('M-2 0 Q1 9-8 13 L-9 9 L-13 9 L-6-2 M2 1 L10 12 L10 8 L14 8 L6-3', satin, ink, 1.25);
        shape('M0-3 Q-16-16-12-3 Q-14 8-10 7 L0 3 Q14 11 12 2 Q17-14 0-3Z', satin, ink, 1.65);
        shape('M-10-2 Q-5-3 0 1 Q6-3 10-2 L1 3Z', ribbon);
        star(b, 0, 0, 0.78);
      });
    }
  }
}

/** @param {Brush} b @param {Appearance} style @param {string} look @param {string} pose */
export function drawResident(b, style, look, pose) {
  const { c, local, shape, shade } = b;
  const { cut } = style;
  const p = palette(style);
  const tone = skinTones[style.skin];
  if (pose === 'sit' || pose === 'rest') c.translate(0, 6);
  if (style.garment) drawTail(b, style.garment, pose);
  backHair(b, p, style);
  drawCostume(b, look, pose, tone, style.garment);
  local(0, -57, 1, () => {
    if (pose === 'window') c.rotate(-0.105);
    if (pose === 'rest' || pose === 'tea') c.rotate(0.085);
    c.translate(0, 57);
    if (style.ears) catEars(b, p);
    const accessory = style.ornament === 'auto' ? autoOrnaments[cut] : style.ornament;
    if (accessory === 'lace' && !style.ears) sideRibbons(b, p);
    shape(
      'M-31-66 C-44-128 42-130 32-66 Q30-58 23-56 Q19-60 18-65 H-18 Q-21-60-24-56 Q-29-59-31-66Z',
      shade(-104, -56, p.mid, p.shade, p.edge),
      p.edge,
      1.18,
    );
    face(b, p, pose, style, tone);
    crown(b, p, style);
    if (accessory === 'lace') laceBand(b, p);
    else ornament(b, accessory, cut);
    if (cut !== 0 && cut !== 5) local(0, cut === 1 ? 2 : 0, 1, () => flyaway(b, p));
  });
}
