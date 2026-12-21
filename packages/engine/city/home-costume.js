// @ts-check
/** @typedef {import('./home-scene.js').Brush} Brush */

const INK = '#322c50';
const MILK = '#fff7ef';
const GOLD = '#f1ce8f';
const SHADE = '#32204748';

// The public label is the only input. Preserve the colours on either side of 配 separately.
/** @param {string} label */
function cloth(label) {
  if (/象牙|米色|奶油/.test(label)) return ['#fffde8', '#fbe5c2', '#d2a788'];
  if (/白/.test(label)) return ['#fffffc', '#fff9f0', '#bcbed7'];
  if (/银|灰/.test(label)) return ['#e3e2f0', '#aca8bd', '#706984'];
  if (/黑/.test(label)) return ['#646079', '#3b3952', '#27253c'];
  if (/藏青/.test(label)) return ['#727aa5', '#414575', '#272949'];
  if (/蓝/.test(label)) return ['#b0e5ff', '#659bd9', '#46518d'];
  if (/薄荷/.test(label)) return ['#d9fff4', '#8fdec6', '#3c9c9a'];
  if (/橄榄/.test(label)) return ['#ded592', '#989e5c', '#626240'];
  if (/绿/.test(label)) return ['#9aebbb', '#5fba91', '#277575'];
  if (/卡其/.test(label)) return ['#ffe4af', '#d7ae7a', '#9e6755'];
  if (/棕|咖|驼/.test(label)) return ['#e8ae79', '#b57557', '#724358'];
  if (/橙|黄|金/.test(label)) return ['#fff19c', '#ffb442', '#cd623e'];
  if (/粉|桃/.test(label)) return ['#ffd8d5', '#ffabad', '#c86783'];
  if (/酒红/.test(label)) return ['#d07788', '#ac425c', '#632a4b'];
  if (/红/.test(label)) return ['#ff9b89', '#ee5662', '#932f57'];
  if (/薰衣|紫/.test(label)) return ['#eddcff', '#b097da', '#74518e'];
  if (/牛仔/.test(label)) return ['#b0e5ff', '#659bd9', '#46518d'];
  return ['#81ede3', '#319eb5', '#1b5383'];
}

/** @param {Brush} b @param {number} x @param {number} y @param {number} size */
function star(b, x, y, size) {
  b.local(x, y, size, () => {
    b.shape('M0-4 1.35-1.5 4-1 2 1 2.5 4 0 2.5-2.5 4-2 1-4-1-1.35-1.5Z', GOLD, '#8d4847', 1);
    b.oval(-0.8, -0.5, 1, 1, MILK);
  });
}

/** @param {Brush} b @param {(side:number)=>void} draw */
function pair({ c }, draw) {
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    draw(side);
    c.restore();
  }
}

// The lower lace follows the curved hem, with narrower pleats at either side.
/** @param {Brush} b */
function petticoat({ shape, shade, local, c }) {
  shape(
    'M-24-25 Q-29-21-29-16 Q-29-13-25-13 Q-24-10-20-11 Q-19-8-15-9 Q-13-6-9-8 Q-7-5-3-7 Q0-5 3-7 Q7-5 9-8 Q13-6 15-9 Q19-8 20-11 Q24-10 25-13 Q29-13 29-16 Q29-21 24-25Z',
    shade(-22, -6, '#8b83a7', '#d1c7d7', '#fff5ec', '#e3dbe6'),
    INK,
    1.15,
  );
  for (let i = -5; i <= 5; i++) {
    local(5 * i, -7.5 - 0.28 * i * i, 1, () => {
      c.rotate(-0.085 * i);
      shape('M-2 0 Q-2.2-3-1-7 L-3-6Z', '#81769f8c');
      shape('M-1.4-.7 Q0 .6 1.9-.7 Q1-3 1.7-5 L-.4-6Z', '#fffaf0b3');
    });
  }
}

/** @param {Brush} b */
function apron(b) {
  const { shape, oval, shade } = b;
  // A gathered apron with a hand-stitched whale on the pocket.
  shape(
    'M-10-40 Q-15-39-13-36 Q-17-35-15-32 Q-18-29-15-27 Q-16-23-12-23 Q-12-20-8-20 Q-7-17-3-18 Q0-15 3-18 Q7-17 8-20 Q12-20 12-23 Q16-23 15-27 Q18-29 15-32 Q17-35 13-36 Q15-39 10-40Z',
    shade(-41, -17, '#a9a1c5', '#fef7f2', '#dbd2e3'),
    '#4b4669',
    0.95,
  );
  pair(b, () => {
    shape('M10-37 l4-1 -2 2 M11-33 l5 .5 -5 1 M11-28 l4 2 -5-1 M8-24 l3 3 -4-2 M3-22 l1 4 -2-4', '#9187ae88');
  });
  shape(
    'M-10-40 C-15-31-14-21 0-20 C14-21 15-31 10-40Z',
    shade(-40, -19, '#e1d7df', '#fffbf6', '#fff7ee', '#e7dee7'),
    '#a396b0',
    0.64,
  );
  shape('M-9-38 Q-11-34-10-30 L-7-38 M-4-38 L-2-33 -2-38 M7-38 Q10-34 10-30 L10-38', '#ada2ba58');
  shape('M-8-26 Q0-19 8-26', null, '#c6b5c6', 0.54);
  shape(
    'M-6.1-28 C-7.1-32-1-33 1-30 Q4-26 5-30 Q3-30 3-33 Q5-33 6-31 Q7-33 9-33 Q9-30 6.4-29.8 C6-25-3-22-6.1-28Z',
    shade(-33, -25, '#91bddb', '#648fc8', '#5569a3'),
    '#50649f',
    0.5,
  );
  shape('M-5.7-27.8 Q-2-24.6 3-26.6 Q-2-23.2-5.7-27.8', '#e6f8fe');
  shape('M-1-28 Q-2-25 1-26.1 L2-27', '#9dd1ef');
  oval(-4.2, -29.2, 0.62, 0.62, '#374472');
  oval(-3.6, -33.5, 0.72, 0.78, '#84bedd');
  oval(-1.5, -35.1, 0.44, 0.51, '#689bca');
}

/** @param {Brush} b @param {string[]} lower @param {string} look @param {boolean} seated @param {string} trim */
function dress(b, lower, look, seated, trim) {
  const { c, shape, oval, shade, local } = b;
  const home = look === 'default';
  const lace = home || /蕾丝|荷叶边/.test(look);
  const long = /及踝|中长|长裙/.test(look) && !/迷你/.test(look);
  const length = seated ? 0.68 : long ? (lace ? 1.03 : 1.22) : lace ? 0.91 : 1;
  // Foreshorten at the waist and let the skirt spread over the knees.
  local(0, -39, 1, () => {
    c.scale(seated ? 1.04 : 0.96, length);
    c.translate(0, 39);
    if (lace) petticoat(b);
    const silk = shade(-40, -12, lower[2], lower[1], lower[1], lower[2]);
    shape(
      'M-12-41 C-15-34-23-32-27-20 Q-26-16-19-16 Q-13-12-8-13 Q0-10 8-13 Q14-12 19-16 Q26-16 27-20 C23-32 15-34 12-41Z',
      silk,
      INK,
      1.25,
    );
    pair(b, (side) => {
      shape('M3-37 C5-33 5-21 8-13 Q5-15 4-15Z M9-35 Q13-23 12-15 Q17-16 17-17Z M15-35 Q22-20 24-19 L18-19Z', SHADE);
      shape('M10-36 Q18-26 17-19 Q21-19 21-20Z M5-24 Q8-19 8-17 L11-18Z', '#f0eefc29');
      if (side < 0 || /百褶/.test(look)) {
        shape('M17-29 Q21-23 22-21 L23-21 Q20-27 17-29 M10-25 L10-19 L12-19Z', lower[0]);
      }
    });
    shape('M-25-20 Q0-11 25-20', null, home ? '#9489ac' : lower[0], 0.72);
    if (home) {
      for (const x of [-22, -17, -12, -7, -2, 2, 7, 12, 17, 22]) {
        const y = -17.6 - 0.008 * x * x;
        oval(x, y, 0.52, 0.71, '#e3c7ac');
        oval(x - 1.4, y, 0.35, 0.33, '#a89bb8');
      }
      apron(b);
    } else if (/碎花|波点/.test(look)) {
      for (const x of [-18, -12, -6, 0, 6, 12, 18]) oval(x, x % 4 ? -22 : -26, 1.35, 1.35, trim);
    }
  });
}

/** @param {Brush} b @param {string[]} shoes @param {boolean} seated @param {boolean} boots */
function slippers(b, shoes, seated, boots) {
  const { c, shape, shade, oval, local } = b;
  pair(b, () => {
    local(seated ? 9 : 7, seated ? -6 : 0, 1, () => {
      if (seated) c.rotate(-0.18);
      if (boots) {
        shape('M-4-6 L-4.8-19 Q0-17 5-19 L4-6', shoes[1], INK, 1.1);
        shape('M-4-16 Q0-14 4-16 M-4-9 Q0-8 4-9', null, shoes[0], 0.7);
        oval(2.5, -12, 0.83, 0.83, GOLD);
      }
      shape('M-4.1-6.1 Q0-4.2 4.1-6.1 Q6-3.7 4.6-1.1 Q.8 .5-4-.8 Q-5.6-3-4.1-6.1Z', shade(-6, 0, ...shoes), INK, 1.12);
      if (seated) {
        oval(0.1, -3.4, 4.3, 3.6, '#69536a', INK, 0.92);
        shape('M-2.5-4 Q0-5.7 2.5-4 M-2-2 H2', null, '#c39484', 0.65);
      } else {
        shape('M-3.7-7.1 Q0-6 3.7-7.1', null, shoes[2], 1.05);
        shape('M-4-1.6 Q0-.7 4.6-2', null, '#262340', 0.8);
        oval(2.9, -6.5, 0.66, 0.74, GOLD);
        oval(-1.8, -3.8, 1.45, 0.55, '#ffffff94');
      }
    });
  });
}

/** @param {Brush} b */
function pinafore(b) {
  const { shape, shade, oval } = b;
  const linen = shade(-56, -39, '#aba6bf', '#fff7ee', '#e5dfec');
  pair(b, () => {
    shape(
      'M7-40 Q8-48 11-57 L15-57 Q18-55 15-53 Q17-50 14-49 Q16-46 13-45 Q14-42 11-42 L11-39Z',
      linen,
      '#625979',
      0.79,
    );
    shape('M11-54 Q9-47 8-41 M13-53 L15-52 M12-49 L14-48 M11-45 L13-44', null, '#afa2bb', 0.58);
    shape('M0-55 Q3-50 8-49 L10-56Z', linen, '#9088a4', 0.74);
    shape(
      'M0-53 Q8-57 7-50 Q5-49 2-51 L4-46 L2-46Z',
      shade(-55, -47, '#a0a8d3', '#575a8b', '#2e315b'),
      '#25213f',
      0.76,
    );
    shape('M2-52 Q4-53 6-52', null, '#c8bddd', 0.55);
  });
  oval(0, -52, 1.9, 2.2, shade(-54, -50, '#c3e7e3', '#6295b8', '#335188'), '#eacaa9', 0.72);
  oval(-0.55, -52.8, 0.52, 0.52, '#fff9e6');
  for (const y of [-47, -44]) oval(0, y, 0.74, 0.69, '#f7e4cc');
  shape('M-13-41.7 Q0-40 13-41.7 L12-38.3 Q0-37-12-38.3Z', linen, '#605774', 0.82);
  shape('M-11-40.5 Q0-39.2 11-40.5', null, '#fffded', 0.65);
}

/** @param {Brush} b @param {string} look @param {string[]} upper @param {string[]} lower
 * @param {CanvasGradient} sleeves @param {string} trim */
function bodice(b, look, upper, lower, sleeves, trim) {
  const { shape, oval, shade, local } = b;
  const [top, other = ''] = look.split('配');
  const knit = /针织|毛衣|高领/.test(top);
  const coat = /外套|大衣|披肩/.test(other);
  const jacket = coat || /夹克|开衫/.test(other);
  shape(
    'M-7-60 L-15-55 Q-17-47-12-39 Q0-36 12-39 Q17-47 15-55 L7-60Z',
    shade(-57, -38, upper[2], upper[1], upper[1]),
    INK,
    1.15,
  );
  shape('M-14-53 Q-13-44-5-39 L-12-39Z M14-54 Q10-44 4-39 L12-39Z', SHADE);
  if (look === 'default') {
    pinafore(b);
    return;
  }
  if (knit) {
    for (const x of [-9, -4.5, 0, 4.5, 9]) local(x, -46, 0.84, () => shape('M-1-3 1-1-1 1 1 3-1 5', null, upper[0], 1));
    shape('M-13-40 Q0-37 13-40', null, upper[2], 2);
  } else {
    shape('M-12-40 Q0-37 12-40', null, lower[2], 2.4);
    oval(0, -39, 2, 1.4, GOLD, INK, 0.72);
  }
  if (jacket) {
    pair(b, () => {
      const hem = coat ? -17 : -35;
      shape(`M5-58 L16-55 Q11-43 22 ${hem} q-5 3-13 1 Q11-37 5-58Z`, sleeves, INK, 1.12);
      if (coat) {
        shape('M11-38 16-18 12-18Z', SHADE);
        shape('M14-28 L18-29 M10-19 Q15-18 20-20', null, upper[0], 0.9);
      }
      shape('M7-58 16-52 10-48 14-45 8-40Z', upper[0], INK, 0.74);
      oval(11, -39, 1.2, 1.2, GOLD, INK, 0.6);
    });
    if (/毛皮/.test(other))
      shape(
        'M-18-51 Q-19-58-9-58 H9 Q19-58 18-51 Q16-47 13-49 Q9-45 5-49 Q0-46-5-49 Q-9-45-13-49 Q-16-47-18-51Z',
        MILK,
        INK,
        0.92,
      );
  } else if (knit) {
    shape('M-13-56 Q0-61 13-56 V-51 Q0-46-13-51Z', upper[1], INK, 1.13);
    shape('M-10-54 Q0-50 10-54', null, upper[0], 0.85);
  } else {
    shape('M-12-58 H12 L8-47 0-53-8-47Z', MILK, INK, 1.14);
    oval(0, -44, 1.4, 1.4, GOLD, INK, 0.74);
  }
  if (/蝴蝶结|领结/.test(look)) {
    pair(b, () => {
      shape('M0-50 5-49 7-41 4-42 2-40Z', '#b75f6b', INK, 0.84);
      shape('M0-50 Q7-56 9-53 Q11-48 8-45 Q3-45 0-50Z', shade(-53, -45, '#ffe4de', trim, '#c07586'), INK, 1);
      shape('M2-49 7-50 6-47Z', SHADE);
    });
    star(b, 0, -49, 0.87);
  }
}

// A sampled outfit uses the same shoulders, waist, hands and foot anchors as
// the wardrobe. Shade each piece from its own swatch, including dark garments.
/** @typedef {import('./home-resident.js').Garment} Garment */
/** @typedef {{hand:string,crease:string}} Skin */

/** @param {string} color @param {number} light */
function tint(color, light) {
  const target = light < 0 ? INK : MILK;
  return '#' + [1, 3, 5].map(i => {
    const a = parseInt(color.slice(i, i + 2), 16);
    const z = parseInt(target.slice(i, i + 2), 16);
    return Math.round(a + (z - a) * Math.abs(light)).toString(16).padStart(2, '0');
  }).join('');
}

/** @param {Brush} b @param {string} color @param {number} from @param {number} to */
function satin(b, color, from, to) {
  return b.shade(from, to, tint(color, -0.44), color, tint(color, 0.25), color, tint(color, -0.28));
}

/** @param {Brush} b @param {string} color @param {number} y @param {number} size */
function bow(b, color, y, size) {
  b.local(0, y, size, () => {
    const silk = satin(b, color, -4, 4);
    pair(b, () => {
      b.shape('M0 0 Q4 1 7 9 L4 8 2 10Z M1 0 Q12-10 10-1 Q11 7 1 1Z', silk, INK, 0.92);
      b.shape('M1 0 7-1 8 1Z', SHADE);
    });
    b.oval(0, 0, 2.2, 2.5, GOLD, INK, 0.9);
    b.oval(-0.5, -0.7, 0.9, 0.8, MILK);
  });
}

/** @param {Brush} b @param {Garment} g @param {Skin} skin @param {boolean} seated */
function legwear(b, g, skin, seated) {
  const { c, shape, shade, oval, local } = b;
  const hosiery = g.socks === 'bare' ? skin.hand : g.socks;
  const boots = g.footwear === 'boots', sneakers = g.footwear === 'sneakers';
  const leg = satin(b, hosiery, -29, -5), shoe = satin(b, g.shoes, -8, 0);
  const seam = tint(g.shoes, -0.62);
  pair(b, () => {
    shape(seated ? 'M3-28 Q9-31 15-24 L13-9 H5Z' : 'M2-31 H12 L11-5 H3Z', leg, INK, 1.08);
    if (g.socks !== 'bare') shape('M3-16 Q7-14 11-16 M3-14 Q7-12 11-14', null, '#fff9eebb', 0.76);
    if (g.hem === 'pants') {
      shape(seated ? 'M0-41 H13 Q18-34 14-13 Q8-10 4-13 L0-27Z' :
        'M0-41 H13 Q16-31 13-23 L12-8 Q8-6 2-8 L0-25Z', satin(b, g.bottom, -39, -11), INK, 1.08);
      shape('M5-18 12-20 12-17Z M4-14 12-11 4-12Z', SHADE);
      shape(seated ? 'M4-16 14-17' : 'M2-10 Q7-8 12-10', null, g.drape, 1.18);
    }
    local(seated ? 9 : 7, seated ? -6 : 0, 1, () => {
      if (seated) c.rotate(-0.18);
      if (sneakers && g.socks === 'bare' && g.hem !== 'pants') {
        shape('M-4-8 Q-6-11-4-12 L-5-14 Q0-12 5-14 Q6-13 4-11 L4-8Z', MILK, INK, 0.94);
        shape('M-4-12 Q0-10 2-12', null, '#b9abc1', 0.7);
      }
      if (boots || sneakers) {
        const h = boots ? 16 : 10;
        shape(`M-4-4 L-5 ${-h} q5 2 10 0 L4-4Z`, shade(-h, -5, MILK, g.shoes, seam), INK, 1.06);
        shape(`M-4 ${2-h} q4 2 8 0`, null, boots ? g.accent : MILK, 1.15);
        if (boots) {
          shape('M0-14 V-6 M-3-9 Q0-6 3-9', null, g.accent, 0.89);
          star(b, 0, -11, 0.48);
        } else {
          shape('M-3-6 Q0-11 3-6Z', seam);
          shape('M-2-8 2-6 M2-8-2-6', null, MILK, 0.82);
        }
      } else {
        shape('M-4-8 Q0-6 4-8', null, INK, 1.8);
        shape('M-4-8 Q0-6 4-8', null, g.shoes, 1.05);
        oval(3.6, -7.7, 0.88, 0.88, GOLD, seam, 0.52);
      }
      shape('M-4.3-6 Q0-4 4-6 Q7-3 5-1 Q0 .5-4-.5 Q-6-3-4.3-6Z', shoe, INK, 1.08);
      if (seated) {
        oval(0.2, -3.1, 4.2, 3, seam, INK, 0.88);
        shape('M-2-4 Q0-5 2-4 M-2-2 H2', null, '#fff4df7d', 0.8);
      } else {
        shape('M-4-2 Q0-.9 5-2', null, sneakers ? MILK : seam, 1.2);
        oval(-1.8, -4, 1.45, 0.62, '#ffffffad');
      }
    });
  });
}

/** @param {Brush} b @param {Garment} g */
function gown(b, g) {
  const { shape, oval, local } = b;
  const lace = g.detail === 'lace' || g.detail === 'apron';
  const long = g.hem === 'long', train = g.hem === 'train';
  const outer = satin(b, g.drape, -40, -3);
  const edge = tint(g.drape, -0.62);
  // Fit the front over the knees. Leave the sides long on an open train.
  local(0, -39, 1, () => {
    b.c.scale(long ? 1.06 : 0.91, long ? 1.05 : train ? 0.61 : 0.72);
    b.c.translate(0, 39);
    if (lace || g.detail === 'ribbon') petticoat(b);
    shape('M-13-41 C-14-34-25-30-27-17 Q-24-13-17-14 Q-11-10-6-12 Q0-9 6-12 Q11-10 17-14 Q24-13 27-17 C25-30 14-34 13-41Z',
      satin(b, g.bottom, -40, -11), INK, 1.15);
    pair(b, () => {
      shape('M3-37 Q3-22 7-12 L3-13Z M9-36 Q10-24 16-14 L12-15Z M15-32 Q18-22 23-16 L19-16Z', SHADE);
      shape('M6-30 Q7-21 10-16 L8-16Z M14-27 Q16-21 18-19 L16-19Z', '#fffbeb69');
    });
    if (!train && !long) {
      shape('M-23-26 Q-19-22-7-21 Q0-20 7-21 Q19-22 23-26 L26-19 Q0-10-26-19Z', g.drape);
    }
    shape('M-26-19 Q-16-14-10-16 Q0-11 10-16 Q16-14 26-19', null, g.accent, 0.95);
    if (lace || g.detail === 'ribbon') {
      for (const x of [-21, -17, -13, -9, -5, 0, 5, 9, 13, 17, 21]) {
        oval(x, -13.1 - 0.008 * x * x, 0.69, 0.78, g.detail === 'apron' ? MILK : GOLD);
      }
    }
    if (g.detail === 'apron') {
      shape('M-10-40 Q-16-35-14-31 Q-19-28-16-25 Q-20-21-14-20 Q-11-16-6-18 Q0-14 6-18 Q11-16 14-20 Q20-21 16-25 Q19-28 14-31 Q16-35 10-40Z',
        b.shade(-40, -16, '#c5bfce', MILK, '#e9e4ee'), '#655976', 0.98);
      shape('M-9-39 Q-12-34-13-24 Q0-16 13-24 Q12-34 9-39 M-5-37-6-30 M5-37 6-30', null, '#b4a8bc', 0.8);
    }
  });
  if (!train && !long) return;
  pair(b, () => {
    shape('M10-40 Q22-34 24-24 Q27-12 34-7 Q24-2 14-5 Q17-13 11-23 Q6-31 10-40Z', outer, INK, 1.19);
    shape('M18-30 Q18-17 28-8 L23-8Z M12-28 Q18-21 19-10 L16-19Z', SHADE);
    shape('M11-39 C7-24 19-21 15-6 Q24-4 32-7', null, g.accent, 1.25);
    shape('M14-36 Q21-30 23-22 M19-20 Q20-13 26-8', null, '#fffbef7f', 0.9);
    if (lace) {
      shape('M11-29 Q8-26 12-25 Q8-21 14-20 Q10-16 15-15 Q11-10 16-10 Q11-7 15-5 Q18-18 11-29Z',
        MILK, edge, 0.68);
      shape('M19-9 Q21-13 24-9 Q22-7 20-10', null, g.accent, 0.91);
      oval(21, -13, 0.73, 0.73, GOLD);
    } else if (g.detail !== 'plain') {
      star(b, 20, -12, 0.7);
      star(b, 16, -24, 0.47);
      oval(18, -19, 0.85, 0.85, MILK);
    }
  });
}

/** @param {Brush} b @param {Garment} g @param {Skin} skin @param {boolean} held @param {boolean} seated */
function drawSleeves(b, g, skin, held, seated) {
  const { c, local, shape, oval } = b;
  const bare = g.sleeve === 'bare', long = g.sleeve === 'long', puff = g.sleeve === 'puff';
  const color = g.detail === 'apron' ? g.bottom : g.top;
  const cuffs = g.detail === 'lace' || g.detail === 'apron';
  pair(b, () => {
    if (held) {
      shape('M13-55 Q22-54 24-40 Q24-32 17-31 L10-35 14-45Z',
        long ? satin(b, color, -55, -31) : skin.hand, INK, 1.13);
      if (long) shape('M12-43 18-41 16-32 8-35Z', cuffs ? MILK : g.accent, INK, 0.87);
    }
    local(14, -55, 1, () => {
      if (seated) c.rotate(0.21);
      if (!held) {
        shape('M0 1 Q6 0 8 9 L11 18 Q16 22 12 24 Q8 27 6 22 Q0 13 0 1Z', skin.hand, INK, 1.1);
        shape('M9 23 Q9 22 11 21', null, skin.crease, 0.58);
      }
      if (bare) return;
      if (long && !held) {
        shape('M-2 0 Q6-2 8 8 Q13 11 11 17 L4 20 Q0 17 1 10Z', satin(b, color, 0, 18), INK, 1.08);
        shape('M2 10 Q7 13 10 10 L7 14 5 16Z', SHADE);
        shape('M3 17 L11 14 13 18 5 21Z', cuffs ? MILK : g.accent, INK, 0.88);
        if (cuffs) shape('M4 20 13 16 Q16 19 12 19 Q11 22 9 21 Q7 24 4 20Z', MILK, '#6e6086', 0.7);
      } else if (puff) {
        shape('M-2 1 C7-4 14 8 9 13 L2 16 Q-3 15-2 1Z', satin(b, color, 0, 15), INK, 1.11);
        shape('M2 13 10 10 12 14 3 17Z', g.accent, INK, 0.8);
        shape('M0 4 3 12 M4 3 Q8 8 7 10', null, '#fff7f390', 0.81);
        oval(6, 14, 1.55, 1.42, MILK, INK, 0.6);
      } else if (!long) {
        shape('M-2 0 Q6-2 10 8 L0 12Z', satin(b, g.top, 0, 12), INK, 1.1);
        shape('M0 10 9 7', null, g.accent, 0.83);
      }
    });
  });
}

/** @param {Brush} b @param {Garment} g @param {Skin} skin @param {boolean} held @param {boolean} seated */
function tailored(b, g, skin, held, seated) {
  const { shape, local, oval } = b;
  const casual = g.hem === 'shorts' || g.hem === 'pants';
  if (g.hem === 'train') {
    shape(seated ? 'M-13-40 Q-27-30-29-14 Q0-7 29-14 Q27-30 13-40Z' :
      'M-13-40 Q-27-30-29-6 Q0-1 29-6 Q27-30 13-40Z', tint(g.drape, -0.46), INK, 1);
  }
  legwear(b, g, skin, seated);
  // Lift and widen the fabric at the lap without shifting the waistband.
  local(0, -39, 1, () => {
    if (seated) b.c.scale(1.05, 0.74);
    b.c.translate(0, 39);
    if (g.hem === 'shorts') {
      shape('M-13-41 Q-18-33-16-23 Q-9-21-2-22 L0-26 2-22 Q9-21 16-23 Q18-33 13-41Z',
        satin(b, g.bottom, -38, -21), INK, 1.16);
      shape('M-16-25 Q-8-23-2-24 M2-24 Q8-23 16-25 M0-35 V-28', null, tint(g.bottom, 0.6), 0.84);
      shape('M-14-35 Q-14-30-8-30 M14-35 Q14-30 8-30', null, g.drape, 1.02);
    } else if (!casual) gown(b, g);
  });
  const blouse = satin(b, g.top, -57, casual ? -27 : -38);
  if (casual) {
    shape('M-8-60-15-55 Q-12-41-17-31 Q-10-26 0-31 Q8-34 17-29 Q13-42 15-55 L8-60Z', blouse, INK, 1.15);
    shape('M-15-32 0-37-9-32 M9-35 13-42 13-36Z', SHADE);
    shape('M-9-55 Q0-46 9-55', null, g.accent, 1.1);
    if (g.detail === 'stars') {
      local(-2, -42, 1.6, () => {
        shape('M0-5 1.4-1.6 5-1.5 2 1 3 4 0 2-3 4-2 1-5-1.5-1.4-1.6Z', g.accent, INK, 0.7);
      });
      star(b, 7, -47, 0.74);
      star(b, 9, -40, 0.45);
    } else if (g.detail === 'ribbon') bow(b, g.accent, -49, 0.75);
    else if (g.detail === 'lace') {
      shape('M-10-54 Q-9-44 0-50 Q9-44 10-54 Q0-48-10-54Z', MILK, INK, 0.71);
      for (const y of [-47, -43, -39]) oval(0, y, 0.84, 0.84, g.drape, INK, 0.5);
    } else if (g.detail === 'apron') {
      shape('M-8-55 H-5 L-4-45 H4 L5-55 H8 Q7-38 12-29 Q0-25-12-29 Q-7-38-8-55Z', MILK, INK, 0.85);
      shape('M-6-37 H6 Q6-29 0-30 Q-6-29-6-37Z', null, g.accent, 0.8);
    }
  } else {
    shape('M-7-60 L-15-55 Q-17-47-12-39 Q0-36 12-39 Q17-47 15-55 L7-60Z', blouse, INK, 1.15);
    if (g.sleeve === 'bare') {
      shape('M-9-56 H9 Q6-51 0-48 Q-6-51-9-56Z', skin.hand, INK, 0.82);
      shape('M-9-56 Q0-42 9-56', null, g.accent, 1.15);
      if (g.detail === 'ribbon' || g.detail === 'plain') {
        oval(0, -48, 1.7, 2.16, g.drape, GOLD, 0.78);
        oval(-0.54, -48.81, 0.57, 0.56, MILK);
      }
    }
    if (g.detail === 'apron' || g.detail === 'lace') {
      pair(b, () => {
        shape('M7-42 10-56 Q18-57 15-53 Q18-50 14-49 Q16-45 12-45 L11-42Z', MILK, INK, 0.76);
        shape('M10-44 12-53 M11-47 14-46 M12-51 15-50', null, '#ada0b5', 0.68);
      });
      shape('M-12-44 Q0-42 12-44 L13-38 Q0-36-13-38Z', satin(b, g.drape, -44, -37), INK, 0.85);
      if (g.detail === 'lace') {
        shape('M-4-43 4-39 M4-43-4-39', null, GOLD, 0.75);
        shape('M-6-52-4-45 M6-52 4-45', null, g.drape, 0.98);
      }
      for (const x of [-8, -5, 5, 8]) oval(x, -40, 0.7, 0.85, GOLD);
      bow(b, g.accent, -51.5, 0.65);
    } else {
      shape('M-14-52 Q-12-43-5-39 L-12-39Z M14-52 Q10-44 4-39 L12-39Z', SHADE);
      shape('M-12-41 Q0-37 12-41 L12-38 Q0-34-12-38Z', g.accent, INK, 0.74);
      if (g.detail === 'ribbon') bow(b, g.accent, -39, 0.99);
      else if (g.detail === 'stars') {
        star(b, 0, -47, 0.87);
        star(b, 7, -39, 0.68);
      } else oval(0, -39, 2.3, 1.9, GOLD, INK, 0.81);
    }
  }
  drawSleeves(b, g, skin, held, seated);
}

/** @param {Brush} b @param {string} look @param {string} pose @param {Skin} skin @param {Garment} [garment] */
export function drawCostume(b, look, pose, skin, garment) {
  const seated = pose === 'sit' || pose === 'rest';
  const reading = pose === 'read' || pose === 'reading';
  const holding = reading || pose === 'tea';
  if (garment && look === 'default') tailored(b, garment, skin, holding, seated);
  else wardrobe(b, look, skin, holding, seated);
  if (!holding) return;
  b.local(0, -34, reading ? 0.9 : 0.84, () => {
    b.c.translate(0, 31);
    drawHeldItem(b, reading, skin);
  });
}

/** @param {Brush} b @param {string} look @param {Skin} skin @param {boolean} holding @param {boolean} seated */
function wardrobe(b, look, skin, holding, seated) {
  const { c, shape, oval, shade, local } = b;
  const [top, other = ''] = look.split('配');
  const home = look === 'default';
  const boots = /靴/.test(other);
  const pants = /长裤|牛仔裤/.test(look);
  const shorts = /短裤/.test(look);
  const lace = home || /蕾丝|荷叶边/.test(look);
  const upper = home ? ['#585989', '#373960', '#232441'] : cloth(top);
  const lower = /裤|半身裙/.test(other) ? cloth(other) : upper;
  const outer = /夹克|开衫|外套|大衣|披肩/.test(other) ? cloth(other) : upper;
  const shoes = /鞋|靴/.test(other) ? cloth(other) : ['#6a6793', '#3c3963', '#26233f'];
  const sleeves = shade(-55, -33, outer[2], outer[1], outer[1], outer[2]);
  const skirt = shade(-40, -15, ...lower);
  const trim = /白|米色|奶油|卡其|黄|金/.test(look) ? '#c3737e' : MILK;
  pair(b, () => {
    if (seated) {
      shape('M3-27 Q10-30 15-24 L13-12 Q9-10 5-12Z', pants ? skirt : MILK, INK, 1.13);
      shape('M5-16 L13-17', null, lower[1], 0.9);
    } else {
      shape('M2-30 H12 L10.7-4 H3.3Z', shade(-15, -5, '#a497ae', MILK, '#f7e5de'), INK, 1.12);
      if (pants) {
        shape('M0-40 H12 Q16-30 12-19 L12-8 Q7-6 2-8 L0-24Z', shade(-37, -8, lower[2], lower[1], lower[2]), INK, 1.1);
        shape('M2-19 L11-16 L3-16 M13-25 L8-18 L12-20', SHADE);
        shape('M2-11 Q7-9 12-11 M6-30 Q13-29 12-36', null, lower[0], 0.91);
      }
    }
  });
  slippers(b, shoes, seated, boots);
  if (pants && seated) {
    shape('M-12-40 Q-17-35-15-25 Q-8-27-2-24 L0-29 2-24 Q8-27 15-25 Q17-35 12-40Z', skirt, INK, 1.14);
    shape('M-13-31 Q-9-33-5-31 M5-31 Q9-33 13-31', null, lower[0], 1.1);
  } else if (shorts) {
    shape('M-12-39 Q-18-34-16-24 L-2-22 0-28 2-22 16-24 Q18-34 12-39Z', skirt, INK, 1.15);
    shape('M-16-27 L-3-25 M3-25 L16-27', null, lower[0], 1.25);
  } else if (!pants) dress(b, lower, look, seated, trim);
  bodice(b, look, upper, lower, sleeves, trim);

  pair(b, (side) => {
    if (holding) {
      shape('M13-56 Q23-54 25-39 Q24-30 17-31 L8-35 14-45Z', sleeves, INK, 1.12);
      shape('M21-45 Q20-39 15-38', null, outer[2], 1);
      shape('M12-43 18-41 16-32 8-35Z', MILK, INK, 1);
      return;
    }
    local(14, -55, 1, () => {
      if (seated) c.rotate(0.21);
      const sleeve = shade(0, 18, outer[2], outer[1], outer[1], outer[2]);
      shape('M-2 0 Q6-2 8 8 Q13 11 11 17 L4 20 Q0 17 1 10Z', sleeve, INK, 1.18);
      shape('M2 10 Q7 13 10 10 L7 14 5 16Z M1 12 L7 17 4 19Z', SHADE);
      if (side < 0) shape('M4 2 Q6 3 6 6 M7 10 L9 12', null, '#fff9ff57', 0.95);
      shape('M6 20 Q5 25 9 25 Q12 25 12 22 Q15 20 11 18Z', skin.hand, INK, 1.05);
      shape('M9 23 Q9 22 11 21', null, skin.crease, 0.5);
      shape('M3 17 L11 14 13 18 5 21Z', lace ? MILK : outer[1], INK, 0.85);
      if (lace) {
        shape('M4 20 L13 16 Q16 19 13 19 Q13 21 10 20 Q10 23 8 21 Q6 24 4 20Z', MILK, '#655d82', 0.69);
      }
      shape('M4 18 L11 15.6', null, lace ? '#9c95b6' : outer[0], 0.63);
    });
  });
}

/** @param {Brush} b @param {boolean} reading @param {{hand:string,crease:string}} skin */
function drawHeldItem(b, reading, skin) {
  const { shape, oval, shade, local } = b;
  if (reading) {
    shape('M-21-43 Q-7-46 0-40 Q7-46 21-43 L20-26 H-20Z', MILK, INK, 1.1);
    shape(
      'M-22-41 Q-9-43 0-38 Q9-43 22-41 L21-21 Q9-23 0-18 Q-9-23-21-21Z',
      shade(-41, -17, '#af6661', '#884257'),
      INK,
      1.25,
    );
    shape('M-19-38 Q-12-39-3-36 V-23 Q-10-26-18-24Z M3-36 Q12-39 19-38 L18-24 Q10-26 3-23Z', null, GOLD, 1);
    shape('M0-37 V-20', null, '#f5b265');
    shape('M9-42 V-32 L12-35 15-33 V-43Z', '#75babf', INK, 1);
    star(b, -10, -31, 0.83);
  } else {
    oval(12, -34, 6, 6, null, INK, 3.7);
    oval(12, -34, 6, 6, null, MILK, 1.5);
    shape('M-13-41 Q-14-24-6-23 H6 Q14-24 13-41Z', shade(-41, -23, MILK, '#fff9ee', '#caccdf'), INK, 1.25);
    oval(0, -41, 13, 4, '#a35334', INK, 1.2);
    oval(0, -41, 12, 3.5, null, MILK, 1.2);
    shape('M-6-44 Q-10-46-7-49 M1-44 Q-2-46 1-48', null, '#fff9eacc', 1.6);
    star(b, 0, -32, 1);
  }
  pair(b, () => {
    local(reading ? 21 : 13, -30, 1, () => {
      shape('M2-5 Q-4-8-5-4 Q-6-2-4 1 Q-4 6 1 6 Q7 5 5-1Z', skin.hand, INK, 1.2);
      shape('M-4-1 Q-2-2-1-3', null, skin.crease, 1.2);
    });
  });
}
