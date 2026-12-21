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

/** @param {Brush} b @param {string} look @param {string} pose @param {{hand:string,crease:string}} skin */
export function drawCostume(b, look, pose, skin) {
  const { c, shape, oval, shade, local } = b;
  const [top, other = ''] = look.split('配');
  const home = look === 'default';
  const boots = /靴/.test(other);
  const pants = /长裤|牛仔裤/.test(look);
  const shorts = /短裤/.test(look);
  const lace = home || /蕾丝|荷叶边/.test(look);
  const seated = pose === 'sit' || pose === 'rest';
  const reading = pose === 'read' || pose === 'reading';
  const tea = pose === 'tea';
  const holding = reading || tea;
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
  if (!holding) return;
  local(0, -34, reading ? 0.9 : 0.84, () => {
    c.translate(0, 31);
    drawHeldItem(b, reading, skin);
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
