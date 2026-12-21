// @ts-check
import { drawCostume } from './home-costume.js';

/**
 * The room, wardrobe and portraits share a single 128-unit figure, anchored at the feet.
 * @typedef {import('./home-scene.js').Brush} Brush
 * @typedef {typeof colors[number]} Palette
 * @typedef {{hair:string, eyes:string, cut:number, ears:boolean,
 *   ornament:'auto'|'none'|'bow'|'flower'|'pins'|'stars', skin:number}} Appearance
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

const skinTones = [
  {
    face: ['#f5a086', '#ffdbba', '#ffeed4', '#ffe1c5'], ear: '#ffbd9e', inner: '#e98a7c',
    hand: '#ffe1c3', crease: '#d18e79', smile: '#913f50',
  },
  {
    face: ['#eeb7ae', '#ffe7df', '#fff7ef', '#ffe9da'], ear: '#ffd2be', inner: '#e89c98',
    hand: '#fff0e5', crease: '#d89d97', smile: '#913f50',
  },
  {
    face: ['#e88476', '#ffb59d', '#ffddc5', '#ffb99d'], ear: '#f2a083', inner: '#d96763',
    hand: '#ffcab2', crease: '#c27365', smile: '#883346',
  },
  {
    face: ['#a85d49', '#cf875e', '#eab17f', '#ca855e'], ear: '#c57e57', inner: '#a05243',
    hand: '#d59869', crease: '#965142', smile: '#672d3b',
  },
  {
    face: ['#582e39', '#804836', '#a96f51', '#804739'], ear: '#794536', inner: '#562837',
    hand: '#895543', crease: '#522935', smile: '#421d2f',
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
  return '#' + [1, 3, 5].map(i => {
    const a = parseInt(from.slice(i, i + 2), 16);
    const b = parseInt(to.slice(i, i + 2), 16);
    return Math.round(a + (b - a) * weight).toString(16).padStart(2, '0');
  }).join('');
}

/** Keep the original hand-painted ramps when editing only one feature.
 * @param {Appearance} style @returns {Palette} */
function palette(style) {
  const hair = style.hair.toLowerCase();
  const eyes = style.eyes.toLowerCase();
  const base = colors.find(p => p.mid === hair) ?? {
    mid: hair,
    edge: mix(hair, '#170f2c', 0.72),
    shade: mix(hair, '#312340', 0.43),
    light: mix(hair, '#fff3e3', 0.37),
    shine: mix(hair, '#fffbee', 0.79),
  };
  const gem = colors.find(p => p.iris === eyes)?.gem ?? mix(eyes, '#fffdd0', 0.61);
  return { ...base, iris: eyes, gem };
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

/** @param {Brush} b @param {Palette} p @param {number} cut */
function backHair(b, p, cut) {
  const { c, shape, shade, oval } = b;
  const under = shade(-88, -15, p.mid, p.shade, p.edge, p.mid);
  if (cut === 0) {
    // A high, loosely twisted bun with an ivory scrunchie.
    oval(-21, -108, 17, 16, shade(-124, -93, p.light, p.mid, p.shade), p.edge);
    shape('M-37-110 Q-33-124-16-123 Q-30-120-33-110 M-32-106 Q-28-122-11-120 Q-23-117-26-110', p.shine + 'ae');
    shape('M-33-98 Q-42-101-35-105 Q-37-112-30-110 Q-28-116-22-113 L-16-98Z', ivory, p.edge, 1.5);
  }
  if (cut === 4 || cut === 0) {
    shape(
      'M-32-88 C-42-67-27-43-43-28 Q-38-28-35-31 Q-36-20-24-17 L-27-23 Q-13-15 11-21 Q35-13 41-31 Q33-27 33-43 Q43-76 29-96Z',
      under,
      p.edge,
      2.1,
    );
    shape(
      'M-34-62 Q-30-34-38-28 Q-27-33-28-52 M29-56 Q24-27 37-27 Q30-33 34-52 M-34-32 Q-34-23-26-20 Q-29-24-28-30',
      p.light + '93',
    );
  } else if (cut !== 1) {
    shape('M-33-87 Q-33-55-39-48 Q-33-47-29-52 L-30-46 Q-12-38 10-43 Q31-42 36-51 Q32-54 33-83Z', under, p.edge);
  }
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    if (cut === 2) {
      // Loose curls, with a narrow counter-curve opening out of each bunch.
      shape(
        'M23-95 C48-99 48-77 43-65 C35-45 53-43 44-33 Q43-41 38-39 Q45-24 32-21 Q37-26 32-33 Q21-39 25-65Z',
        shade(-95, -22, p.light, p.mid, p.shade, p.mid, p.light),
        p.edge,
      );
      shape('M33-91 C52-86 32-67 42-51 Q37-67 44-78 Q46-94 33-91 M34-42 Q42-35 36-27 Q38-35 31-37', p.shine + 'bd');
      shape('M30-68 Q32-52 38-48 Q29-48 31-32 Q22-47 28-63', p.edge + 'b8');
    }
    if (cut === 5) {
      oval(32, -99, 13, 15, shade(-114, -84, p.light, p.mid, p.shade), p.edge, 2.2);
      shape('M31-111 Q46-110 41-94 Q41-106 31-111 M35-90 Q45-101 33-108 Q39-99 35-90', p.shine + 'af');
      shape('M24-96 Q31-88 40-87 L39-82 L25-84Z', '#e66653', p.edge, 1.6);
      shape('M30-87 C45-77 30-51 43-38 Q38-38 36-41 Q35-30 43-24 Q21-22 24-59Z', under, p.edge, 1.9);
      shape('M34-68 Q30-39 38-29 Q26-32 29-66', p.light + 'a0');
    }
    c.restore();
  }
}

/** @param {Brush} b @param {Palette} p @param {string} pose @param {number} side */
function eye(b, p, pose, side) {
  const { c, oval, shape, shade } = b;
  const reading = pose === 'read';
  const relaxed = pose === 'sleep' || pose === 'rest';
  c.save();
  c.translate(side * 13.35, -71);
  c.scale(side, 1);
  shape(reading ? 'M-7-12 Q0-16 7-12' : 'M-6-12 Q1-16.8 8-11.7', null, p.edge + 'b8', 1.15);
  if (relaxed || pose === 'tea') {
    shape(
      relaxed ? 'M-8 0 Q0 6 9-1 L11-3 Q10 2 7 3 Q0 8-8 0' : 'M-8 1 Q0-9 9 .4 L10-2 Q11 3 8 3 Q1-3-8 1',
      ink,
      ink,
      0.85,
    );
    shape(relaxed ? 'M7 2 l4 1 M4 3 l2 2' : 'M8 2 l3-1', null, ink, 1.35);
    c.restore();
    return;
  }
  const lid = reading
    ? 'M-8.5-3 Q-1-9 8.5-3 Q10 8 0 10 Q-9 9-8.5-3Z'
    : 'M-8.8-2 Q-6-11 2-9 Q11-8 9 2 Q8 10 0 10 Q-10 10-8.8-2Z';
  shape(lid, shade(-9, 7, '#baa4be', '#fff8fd', '#fffdf2'));
  c.save();
  c.clip(new Path2D(lid));
  c.translate(pose === 'window' ? -2.2 * side : -0.55, reading ? 1.8 : pose === 'window' ? -1.75 : 0);
  c.scale(side, 1);
  oval(0, 0, 6.95, 9.45, shade(-8, 9, ink, '#43304f', p.iris, p.gem), ink, 1.2);
  oval(0, -1.6, 4.15, 6.3, '#342641');
  shape('M-5 3 Q-1 8 5.5 2 Q3 10-2 8 Q-5 7-5 3', p.gem);
  oval(-3.25, pose === 'window' ? -2.45 : -3.36, 2.49, 2.56, '#fffef9');
  oval(3.6, -1.7, 1.05, 1.05, '#fffefa');
  shape('M2 2 L2.9 4.4 5 5.1 2.8 5.8 2 8 1.25 5.8 -.7 5 1.1 4.3Z', '#ffffff');
  c.restore();
  shape(
    reading
      ? 'M-9-1 C-6-7 2-8 7-5 Q9-4 11-6 Q11-3 8-2 Q2-8-9-1Z'
      : 'M-9-1 Q-8-10 0-10 Q6-10 8-7 L11-8.5 L10-6 L12-6 Q12-3 9-3 L9 0 C8-10-5-11-9-1Z',
    ink,
    ink,
    1,
  );
  shape('M4 9 Q7 8 8 5', null, '#80464c', 1);
  c.restore();
}

/** @param {Brush} b @param {Palette} p @param {string} pose @param {number} cut
 * @param {typeof skinTones[number]} tone */
function face(b, p, pose, cut, tone) {
  const { c, shape, oval, shade, glow } = b;
  const skin = shade(-91, -48, ...tone.face);
  for (const s of [-1, 1]) {
    oval(s * 29, -67, 5.6, 6.7, tone.ear, '#813f48', 1.45);
    oval(s * 30, -67, 2.2, 3.1, tone.inner);
  }
  shape('M-30-84 Q-34-52-4-49 Q0-48.3 4-49 Q33-52 30-84 C26-113-26-113-30-84Z', skin, '#763947', 1.85);
  c.save();
  if (pose === 'window') c.translate(-2, -1.3);
  if (pose === 'read') c.translate(0, 1.2);
  for (const s of [-1, 1]) {
    glow(s * 20, -63, 10, '#ff807997');
    oval(s * 20, -63, 5, 2.1, '#ff88865c');
    for (const i of [-2, 0, 2]) shape(`M${s * 20 + i}-64 l-1 2`, null, '#dc656899', 0.85);
    oval(s * 22, -65.4, 1.35, 0.82, '#fff2d5');
    eye(b, p, pose, s);
  }
  if (cut === 0 || cut === 4) {
    for (const s of [-1, 1]) {
      oval(14 * s, -62, 0.48, 0.5, '#b75850');
      oval(16 * s, -61, 0.5, 0.5, '#b75850');
      oval(17 * s, -63, 0.42, 0.42, '#b75850');
    }
  }
  oval(-0.6, -64.5, 1, 0.7, '#eb9479');
  if (pose === 'sleep' || pose === 'rest') oval(0, -58.6, 1.85, 1.3, '#b45759');
  else if (pose === 'tea' || pose === 'sit' || (pose === 'idle' && cut === 5)) {
    shape('M-4-59 Q-2-58 4-59 Q3-54 0-54 Q-3-54-4-59', '#e56766', '#854052', 1.15);
    oval(0, -55.8, 1.8, 0.85, '#ffb19b');
  } else {
    const smile = cut === 0 || cut === 2 ? 'M-4-59 Q-2-56 0-59 Q2-56 4-59' : 'M-3.4-59 Q0-56.2 3.4-59';
    shape(pose === 'read' || cut === 1 ? 'M-2.5-59 Q0-57.5 3-59.5' : smile, null, tone.smile, 1.6);
  }
  c.restore();
}

// Lower edge of the bangs, from the right temple to the left.
// Silhouette, part and the shape of the negative space above the brows distinguish the cuts at room scale.
const fringes = [
  'Q25-83 23-96 Q12-81-8-80 Q-4-83-4-88 Q-12-80-23-82 L-22-85 Q-28-83-29-79',
  'L25-75 L19-90 Q16-84 9-82 L10-88 Q6-81-7-76 L-5-83 L-15-79 L-14-87 L-26-77 L-26-84 L-29-79',
  'Q20-82 15-91 Q18-84 21-82 Q11-82 4-96 Q5-82-10-80 Q-6-83-7-89 Q-14-79-22-82 L-21-86 L-29-79',
  'Q25-87 21-93 L23-83 Q13-82 10-93 Q9-83 0-80 L0-84 Q-9-78-17-82 L-14-86 L-18-84 L-22-88 Q-23-82-29-79',
  'Q19-80 10-95 Q12-86 17-82 Q6-83 2-93 Q-4-81-20-81 Q-15-84-15-89 Q-24-80-29-79',
  'L25-82 L19-82 L18-91 L15-82 L5-81 L3-86 L1-79 L-7-81 L-8-96 L-12-81 L-24-82 L-25-86 L-29-79',
];

/** @param {Brush} b @param {Palette} p @param {number} cut */
function crown(b, p, cut) {
  const { c, oval, shape, shade } = b;
  const silk = shade(-121, -79, p.mid, p.light, p.mid, p.mid, p.shade);
  const short = cut === 1 || cut === 3;
  const outline =
    cut === 1
      ? 'M-29-79 L-37-77 L-34-90 L-41-87 Q-40-96-30-101 L-36-102 Q-23-115-12-113 L-16-118 Q1-122 10-115 Q22-118 29-107 Q38-102 36-91 L42-87 L34-86 L37-75 L29-79'
      : 'M-29-79 L-36-78 C-40-100-24-119-5-118 Q4-120 9-117 C32-115 41-93 35-74 L29-79';
  c.save();
  // Keep the fringe clear of the lashes while holding the crown at y=-119.
  c.translate(0, -11.9);
  c.scale(1, 0.9);
  const path = outline + fringes[cut] + ' Z';
  c.save();
  c.translate(0, 3.2);
  shape(path, '#d96b6347');
  c.restore();
  shape(path, silk, p.edge, 1.9);

  c.save();
  c.clip(new Path2D(path));
  shape(
    'M-38-78 Q-38-98-24-107 Q-31-92-27-78 M-26-77 Q-18-94-20-99 Q-15-88-19-77 M-3-79 Q9-89 6-105 Q13-89 3-79 M12-105 Q20-86 30-87 L35-77 L20-79 Q12-88 12-105',
    p.shade + '8c',
  );
  shape('M8-117 Q-19-119-31-96 Q-20-103-10-101 Q-5-111 8-117 M-13-83 Q-1-97-2-108 Q4-88-13-83', p.shine + '4d');
  shape(
    'M-32-100 Q-25-111-11-111 Q-21-108-22-103 L-18-104 L-22-99 L-26-99 L-28-96Z M-17-106 L-12-108 L-16-101 L-20-100Z M-9-106 Q-2-109 8-107 L4-103 L-3-102 L-5-100 L-11-101Z M12-106 L19-103 L21-99 L16-100Z',
    p.shine + 'd2',
  );
  shape(
    'M-26-89 Q-23-105-5-114 M-10-85 Q-3-92 0-102 M28-90 Q24-106 11-113 M11-107 Q11-99 15-93',
    null,
    p.edge + '82',
    0.85,
  );
  c.restore();

  c.restore();
  for (const s of [-1, 1]) {
    c.save();
    c.scale(s, 1);
    const strand =
      cut === 1
        ? 'M27-93 Q38-91 34-76 L38-68 L33-69 L32-60 Q25-71 27-93'
        : short
          ? 'M26-92 Q40-84 34-64 Q32-54 39-53 Q31-47 28-50 Q24-55 25-61 Q23-58 21-57 Q27-72 24-87'
          : 'M28-94 Q39-85 32-66 C26-50 41-49 29-38 Q31-46 26-49 Q20-54 25-66 Q28-74 24-86';
    shape(strand, shade(-92, -42, p.mid, p.shade, p.light, p.mid), p.edge, 1.55);
    shape(short ? 'M29-84 Q32-75 29-66 Q29-75 27-79' : 'M29-82 Q31-75 27-63 Q24-53 31-47 Q22-52 26-65', p.shine + 'aa');
    shape('M32-91 Q38-83 34-70', null, p.light, 1.15);
    c.restore();
  }
  if (cut === 0 || cut === 5) return;
  shape(
    cut === 1
      ? 'M-6-114 Q-12-123-24-117 Q-12-125-4-121 L-4-125 L2-117'
      : 'M-7-116 C-13-125 4-129 10-120 C6-123-6-122-3-117',
    p.light,
    p.edge,
    1.25,
  );
  if (cut !== 1) oval(-4, -122, 2.5, 0.9, p.shine);
}

/** @param {Brush} b @param {Palette} p */
function catEars({ c, shape, shade }, p) {
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    shape(
      'M9-112 Q17-124 31-131 Q35-133 36-129 Q42-111 36-94 L16-100Z',
      shade(-132, -95, p.light, p.mid, p.shade), p.edge, 2.1,
    );
    shape(
      'M16-111 Q23-120 32-125 Q36-113 33-101Z',
      shade(-125, -102, '#af5462', '#ff9d97', '#ffe2c4'), p.edge, 1.35,
    );
    shape('M19-111 L21-117 26-111 27-118 30-110 34-113 32-102Z', ivory, '#ce7a70', 0.9);
    shape('M16-118 Q24-127 33-130 L29-126 30-128Z M36-119 Q39-109 35-104Z', p.shine);
    c.restore();
  }
}

const autoOrnaments = ['flower', 'pins', 'bow', 'bow', 'bow', 'stars'];

/** @param {Brush} b @param {Appearance} style */
function ornament(b, { cut, ornament: accessory }) {
  const { c, oval, local, shape, shade } = b;
  const choice = accessory === 'auto' ? autoOrnaments[cut] : accessory;
  if (choice === 'flower') {
    local(-28, -92, 1, () => {
      for (let i = 0; i < 5; i++) {
        c.rotate(Math.PI * 0.4);
        oval(0, -5, 3.8, 5.5, ivory, '#964641', 1.1);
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
      local(s * 30, ruby ? -86 : -92, ruby ? 0.8 : 1, () => {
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
  const { c, local, oval } = b;
  const { cut } = style;
  const p = palette(style);
  const tone = skinTones[style.skin];
  if (pose === 'sit' || pose === 'rest') c.translate(0, 6);
  backHair(b, p, cut);
  drawCostume(b, look, pose, tone);
  local(0, -57, 1, () => {
    if (pose === 'window') c.rotate(-0.105);
    if (pose === 'rest' || pose === 'tea') c.rotate(0.085);
    c.translate(0, 57);
    if (style.ears) catEars(b, p);
    oval(0, -82, 35.5, 33, p.shade, p.edge);
    face(b, p, pose, cut, tone);
    crown(b, p, cut);
    ornament(b, style);
  });
}
