// @ts-check
/** @typedef {import('./home-scene.js').Brush} Brush */

const INK = '#403347';
const MILK = '#fff6df';
const GOLD = '#ffd269';
const SHADE = '#47264a40';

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

/** @param {Brush} b @param {string} look @param {string} pose @param {{hand:string,crease:string}} skin */
export function drawCostume(b, look, pose, skin) {
  const { c, shape, oval, shade, local } = b;
  const [top, other = ''] = look.split('配');
  const sailor = look === 'default';
  const coat = /外套|大衣|披肩/.test(other);
  const jacket = coat || /夹克|开衫/.test(other);
  const knit = /针织|毛衣|高领/.test(top);
  const boots = /靴/.test(other);
  const pants = /长裤|牛仔裤/.test(look);
  const shorts = /短裤/.test(look);
  const lace = /蕾丝|荷叶边/.test(look);
  const gown = /及踝|中长|长裙/.test(look) && !/迷你/.test(look);
  const seated = pose === 'sit' || pose === 'rest';
  const reading = pose === 'read' || pose === 'reading';
  const tea = pose === 'tea';
  const holding = reading || tea;
  const upper = cloth(top);
  const lower = sailor ? ['#528caf', '#365b89', '#292b5b'] : cloth(/裤|半身裙/.test(other) ? other : top);
  const outer = jacket ? cloth(other) : upper;
  const shoes = /鞋|靴/.test(other) ? cloth(other) : ['#edaa72', '#9b5651', '#602f42'];
  const sleeves = shade(-52, coat ? -15 : -28, ...outer);
  const skirt = shade(-34, -17, ...lower);
  const trim = sailor || /白|米色|奶油|卡其|黄|金/.test(look) ? '#d95058' : MILK;

  // Mirror paired parts about the spine. Positive x is outwards on either side.
  /** @param {(side:number)=>void} draw */
  function pair(draw) {
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      draw(side);
      c.restore();
    }
  }

  pair((side) => {
    if (seated) {
      shape('M2-23 Q9-27 15-21 L15-11 Q10-6 3-11Z', pants ? skirt : MILK, INK, 1.8);
      shape('M4-16 L14-17', null, lower[1], 1.5);
      shape('M4-10 Q4-16 11-16 Q19-15 18-8 L15-4 5-5Z', shoes[1], INK, 1.7);
      shape('M5-10 Q10-16 17-11 Q18-4 13-3 L7-3 Q3-4 5-10Z', '#6b4248', INK, 1.6);
      shape('M7-10 Q11-13 15-10 M8-6 L13-6', null, '#e4a56d', 1.4);
    } else {
      shape('M3-26 H14 L12-5 H4Z', shade(-21, -7, '#ae7891', MILK, '#ffe4ce'), INK, 1.8);
      if (pants) {
        shape('M1-33 H14 Q19-27 15-17 L16-8 Q9-6 2-8 L0-24Z', shade(-29, -8, lower[2], lower[1], lower[2]), INK, 1.8);
        shape('M2-19 L12-16 L3-16 M15-24 L10-18 L15-20', SHADE);
        shape('M3-11 Q9-9 15-11 M6-25 Q16-24 14-31', null, lower[0], 1.3);
      } else if (boots) {
        shape('M3-7 L2-16 Q8-14 15-16 L14-7', shoes[1], INK, 1.8);
        shape('M3-13 Q9-11 15-13', null, shoes[0]);
        oval(12, -12, 1.2, 1.3, GOLD);
      } else {
        shape('M3-13 L13-14 M3-10 L13-11', null, sailor ? '#386a95' : lower[2], 1.4);
      }
      shape('M2-8 Q8-6 12-9 Q19-8 18-2 Q14 1 2-1Z', shade(-9, -2, shoes[0], shoes[2]), INK, 1.7);
      shape('M3-3 Q10-1 17-3', null, shoes[0], 1.3);
      oval(11, -6, 1.4, 1.3, GOLD);
    }

    if (!holding) {
      shape('M14-50 Q23-51 26-42 Q30-36 28-30 L20-27 13-40Z', sleeves, INK);
      shape('M17-45 L22-36 27-37 23-34 20-31Z', SHADE);
      if (side < 0) shape('M21-46 Q24-43 25-39', null, '#fff9db95', 2.5);
      shape('M21-30 Q18-25 21-22 Q26-19 28-24 L27-31Z', skin.hand, INK, 1.6);
      shape('M18-32 L28-35 30-29 20-26Z', sailor || lace ? MILK : outer[1], INK, 1.6);
      shape('M20-29 L28-32', null, sailor ? '#26829b' : outer[0], 1.2);
    }
  });

  if (pants && seated) {
    shape('M-14-33 Q-18-29-15-20 Q-8-23-2-19 L0-24 2-19 Q8-23 15-20 Q18-29 14-33Z', skirt, INK, 1.8);
    shape('M-13-26 Q-9-28-5-26 M5-26 Q9-28 13-26', null, lower[0], 1.6);
  } else if (!pants) {
    local(0, seated ? -8 : 0, 1, () => {
      c.scale(1, seated ? 0.78 : 1);
      if (shorts) {
        shape('M-14-32 Q-20-28-18-19 L-2-17 0-23 2-17 18-19 Q20-28 14-32Z', skirt, INK);
        shape('M-17-22 L-3-20 M3-20 L17-22', null, lower[0], 2);
        return;
      }
      if (gown && !seated) {
        c.translate(0, 10);
        c.scale(1, 1.28);
      }
      if (lace) shape('M-22-21 Q-23-13-15-16 Q-11-10-6-14 Q0-9 6-14 Q11-10 15-16 Q23-13 22-21Z', MILK, INK, 1.5);
      shape('M-13-37 Q-17-27-23-20 Q-17-14-9-16 Q0-13 9-16 Q17-14 23-20 Q17-27 13-37Z', skirt, INK);
      pair((side) => {
        shape('M7-33 6-16 11-17Z M13-31 16-18 20-20Z', SHADE);
        if (side < 0 || /百褶/.test(look)) shape('M11-29 14-20 11-20Z M2-27 4-19 1-19Z', lower[0]);
      });
      shape('M-21-22 Q0-14 21-22', null, sailor ? MILK : lower[0], 1.5);
      if (/碎花|波点/.test(look)) {
        for (const x of [-14, -7, 0, 7, 14]) oval(x, x % 2 ? -23 : -26, 1.8, 1.8, trim);
      }
    });
  }

  shape(
    'M-7-55 L-18-49 Q-20-40-15-32 Q0-28 15-32 Q20-40 18-49 L7-55Z',
    shade(-49, -30, upper[2], upper[1], upper[0]),
    INK,
  );
  shape('M-17-48 Q-17-38-7-33 L-15-33Z M16-48 Q9-35 4-32 L15-33Z', SHADE);
  if (knit) {
    for (const x of [-9, -3, 3, 9]) local(x, -42, 1, () => shape('M-1-3 1-1-1 1 1 3-1 5', null, upper[0], 1.5));
    shape('M-15-34 Q0-30 15-34', null, upper[2], 2.7);
  } else {
    shape('M-14-33 Q0-30 14-33', null, lower[2], 3);
    oval(0, -32, 2.5, 1.8, GOLD, INK, 1);
  }

  if (jacket) {
    pair(() => {
      const hem = coat ? -15 : -29;
      shape(`M6-52 L18-49 Q14-39 23 ${hem} q-5 3-14 1 Q12-32 6-52Z`, sleeves, INK, 1.6);
      if (coat) {
        shape('M12-35 16-16 12-16Z', SHADE);
        shape('M14-26 L18-27 M10-17 Q16-16 21-18', null, outer[0], 1.2);
      }
      shape('M8-52 18-45 12-41 16-39 9-34Z', outer[0], INK, 1.2);
      oval(13, -31, 1.5, 1.5, GOLD, INK, 0.8);
    });
    if (/毛皮/.test(other))
      shape(
        'M-21-44 Q-22-51-11-51 H11 Q22-51 21-44 Q20-40 15-42 Q10-38 5-42 Q0-39-5-42 Q-10-38-15-42 Q-20-40-21-44Z',
        MILK,
        INK,
        1.4,
      );
  } else if (sailor) {
    shape('M-20-49 L-13-54 H13 L20-49 L0-35Z', MILK, INK, 1.7);
    shape('M-17-49 0-38 17-49', null, '#2384a2', 2.3);
  } else if (knit) {
    shape('M-14-52 Q0-56 14-52 V-46 Q0-41-14-46Z', upper[1], INK, 1.7);
    shape('M-10-47 Q0-45 10-47', null, upper[0], 1.5);
  } else {
    shape('M-13-52 H13 L9-41 0-47-9-41Z', MILK, INK, 1.6);
    oval(0, -38, 1.6, 1.6, GOLD, INK, 1);
  }

  if (sailor || /蝴蝶结|领结/.test(look)) {
    pair(() => {
      shape('M0-43 6-42 9-33 5-34 2-32Z', '#c64656', INK, 1.2);
      shape(
        'M0-43 Q9-50 11-46 Q14-41 10-37 Q4-37 0-43Z',
        shade(-46, -37, trim === MILK ? '#fff' : '#ff9b75', trim, '#c64a66'),
        INK,
        1.5,
      );
      shape('M3-42 9-43 7-40Z', SHADE);
    });
    star(b, 0, -42, 1.18);
  }

  if (!holding) return;
  pair(() => {
    shape('M17-50 Q27-48 28-32 Q27-23 18-24 L9-28 16-38Z', sleeves, INK);
    shape('M24-38 Q22-32 16-31', null, outer[2], 2);
    shape('M14-36 20-34 18-25 9-28Z', MILK, INK, 1.4);
  });
  if (reading) {
    shape('M-21-43 Q-7-46 0-40 Q7-46 21-43 L20-26 H-20Z', MILK, INK, 1.4);
    shape(
      'M-22-41 Q-9-43 0-38 Q9-43 22-41 L21-21 Q9-23 0-18 Q-9-23-21-21Z',
      shade(-41, -17, '#d66a46', '#8a3547'),
      INK,
    );
    shape('M-19-38 Q-12-39-3-36 V-23 Q-10-26-18-24Z M3-36 Q12-39 19-38 L18-24 Q10-26 3-23Z', null, GOLD, 1);
    shape('M0-37 V-20', null, '#f5b265');
    shape('M9-42 V-32 L12-35 15-33 V-43Z', '#77dfd8', INK, 1);
    star(b, -10, -31, 0.83);
  } else {
    oval(12, -34, 6, 6, null, INK, 3.7);
    oval(12, -34, 6, 6, null, MILK, 1.5);
    shape('M-13-41 Q-14-24-6-23 H6 Q14-24 13-41Z', shade(-41, -23, MILK, '#fff9ee', '#dfa877'), INK, 1.8);
    oval(0, -41, 13, 4, '#a35334', INK, 1.6);
    oval(0, -41, 12, 3.5, null, MILK, 1.2);
    shape('M-6-44 Q-10-46-7-49 M1-44 Q-2-46 1-48', null, '#fff9eacc', 1.6);
    star(b, 0, -32, 1);
  }
  pair(() => {
    local(reading ? 21 : 13, -30, 1, () => {
      shape('M2-5 Q-4-8-5-4 Q-6-2-4 1 Q-4 6 1 6 Q7 5 5-1Z', skin.hand, INK, 1.6);
      shape('M-4-1 Q-2-2-1-3', null, skin.crease, 1.2);
    });
  });
}
