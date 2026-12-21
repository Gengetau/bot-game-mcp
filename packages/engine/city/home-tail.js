// @ts-check
/** @typedef {import('./home-scene.js').Brush} Brush */
/** @typedef {import('./home-resident.js').Garment} Garment */

const ink = '#443654';
const pearl = '#fff6fa';

/** @param {Brush} b @param {string} color */
function wing({ shape, shade, oval }, color) {
  // The scalloped membrane hangs between three curved fingers.
  const outline = 'M20-39 Q32-59 49-65 L48-61 Q60-55 61-32 Q56-39 50-32 Q44-42 38-32 Q32-39 25-30Z';
  shape(outline, color, ink, 1.25);
  shape(outline, shade(-65, -30, '#fffdfcf0', '#635a997d', '#453269a1'));
  shape('M47-60 Q56-54 59-38 Q55-42 51-36 Q52-49 47-60 M45-59 Q47-51 40-38 Q45-41 49-36Z', '#fff2ff66');
  shape('M24-40 Q34-58 49-65 L47-61 Q59-54 61-32 Q57-52 46-58 Q51-51 50-32 Q48-49 45-57 Q44-47 38-32 Q41-47 41-55 L24-35Z',
    shade(-64, -34, pearl, color, '#ece6ff'), ink, 0.78);
  shape('M45-61 Q55-57 58-47 M48-55 Q50-50 50-45', null, '#fffaffbb', 0.85);
  oval(45.5, -59.4, 2.2, 2, pearl, ink, 0.8);
  oval(45.7, -59, 1.55, 1.3, color);
}

/** @param {Brush} b @param {string} color */
function cat({ shape, shade }, color) {
  const curl = 'M8-29 C23-31 25-12 40-14 C55-15 55-29 49-34 C43-39 49-46 55-40 C67-28 61-8 43-6 C20-4 16-21 8-19Z';
  shape(curl, color, ink, 1.35);
  shape(curl, shade(-42, -6, '#ffebdd6b', '#faf4ff13', '#3d254652'));
  shape('M16-25 C33-13 34-4 51-11 Q58-16 59-23 C58-7 39-4 29-11Z M50-37 Q57-33 56-25 Q56-32 50-35', '#3323484d');
  shape('M49-39 Q51-42 54-38 L55-35 53-36 54-34 Q49-35 49-39 M58-28 Q60-23 56-19 Q58-23 58-28', '#fff4efa6');
  shape('M39-12 Q44-11 49-14 M53-17 L54-18', null, '#fff4f379', 0.95);
}

/** @param {Brush} b @param {string} color */
function fluffy({ shape, shade }, color) {
  const plume = 'M9-30 Q18-37 33-25 C43-17 45-27 40-35 L45-33 Q45-42 39-46 C53-47 59-39 59-29 L61-32 ' +
    'Q62-20 55-15 L59-16 Q54-7 43-7 L45-5 Q32-3 22-13 L22-10 Q15-13 9-21Z';
  shape(plume, color, ink, 1.3);
  shape(plume, shade(-46, -5, '#fff0e570', '#fbecff15', '#57285657'));
  shape('M20-20 Q31-8 46-12 L42-10 Q53-12 57-22 Q52-10 39-9 L41-8 Q30-8 20-20 M53-23 Q57-28 54-37 Q59-28 53-23', '#52254848');
  shape('M41-45 Q51-45 55-38 Q58-32 56-28 L53-32 Q54-28 51-24 Q50-29 46-32 Q47-39 41-45', '#fff2efad');
  shape('M45-44 Q52-43 55-37 L51-40 52-38 M49-34 Q51-33 51-31 M42-20 Q46-19 48-23 L47-20 50-21 Q48-18 42-20', '#fff9f0b3');
  shape('M54-19 Q50-14 45-15 M37-14 L34-15 M55-33 L54-35', null, '#fff3ee81', 0.82);
}

/** @param {Brush} b @param {string} color */
function dragon({ shape, shade, oval }, color) {
  // A broad coil rests behind the hem, with the tapered tip curling out on the left.
  shape('M42-32 L54-35 53-30 60-30 58-25 61-22 56-18 60-15 53-13 53-8 47-9 45-5 39-8Z', color, ink, 1);
  const coil = 'M11-35 C36-46 55-39 57-23 Q59-9 39-4 Q31-2 18-2 H-18 C-36-2-53-2-53-15 ' +
    'Q-53-29-34-19 Q-47-22-44-14 Q-41-6-18-6 H19 Q30-6 38-11 Q19-9 11-20Z';
  shape(coil, color, ink, 1.3);
  shape(coil, shade(-42, -2, '#fff3ffa8', '#6254922d', '#40355869'));
  shape('M44-36 Q56-28 52-16 Q49-9 29-4 Q38-6 45-18 Q47-26 44-36 M-48-19 Q-50-9-34-6 Q-45-10-44-16Z', '#fff8efaf');
  shape('M28-35 l4 4 4-4 4 4 4-4 M32-31 l4 4 4-4 4 4 M24-27 l4 4 4-4 4 4 4-4 4 4 M28-23 l4 4 4-4 4 4 4-4',
    null, '#68548760', 0.65);
  shape('M46-30 L52-27 M46-25 L53-22 M46-20 L52-16 M43-15 L48-11 M39-11 L42-8 M-47-14 L-44-13 M-45-10 L-42-10',
    null, '#55446f90', 0.72);
  shape('M48-35 Q51-29 55-30 Q53-24 57-23 Q53-18 56-16 Q50-15 50-10 Q46-11 42-7', null, '#55446f9e', 0.96);
  shape('M34-34 L32-32 M40-30 L38-28 M50-33 L52-31 M54-27 L55-25 M54-19 L53-18 M-50-16 Q-50-12-47-10',
    null, pearl, 0.87);
  oval(48, -25, 0.96, 1.55, '#fffaffb5');
}

/** Behind the hair and waist, in the resident's foot-anchored coordinates.
 * @param {Brush} b @param {Garment} garment @param {string} pose */
export function drawTail(b, { tail, tailColor, wings }, pose) {
  const { c, local } = b;
  const resting = pose === 'rest' || pose === 'sleep';
  if (wings) {
    for (const side of [-1, 1]) {
      local(0, -46, 1, () => {
        c.scale(side * (resting ? 0.91 : 1), resting ? 0.67 : pose === 'sit' ? 0.84 : 1);
        c.translate(0, 46);
        wing(b, tailColor);
      });
    }
  }
  if (tail === 'none') return;
  const lift = pose === 'window' ? -6 : pose === 'tea' ? -3 : pose === 'read' ? -2 : 0;
  local(0, lift, 1, () => {
    if (resting || pose === 'sit') c.scale(1, resting ? 0.72 : 0.87);
    if (tail === 'cat') cat(b, tailColor);
    else if (tail === 'fluffy') fluffy(b, tailColor);
    else dragon(b, tailColor);
  });
}
