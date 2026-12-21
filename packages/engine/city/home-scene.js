// @ts-check
/**
 * Orthographic cutaway. Only the floor recedes in perspective. The grid used for
 * drawing and picking is always the server's 10 x 8, even on a high-DPI screen.
 * @typedef {[number,number]} Point
 * @typedef {[string,number,number,number]} Item
 * @typedef {{id:string,name:string,look:string,pose:string,cell?:readonly number[],seat?:readonly number[]}} Actor
 * @typedef {{room:string,items:ReadonlyArray<Readonly<Item>>,actors:readonly Actor[],editing:boolean,selected:string|null,valid:boolean,windowView:string}} Room
 * @typedef {{id:string,x:number,y:number,w:number,h:number,actor:boolean}} Pick
 * @typedef {string|CanvasGradient} Paint
 * @typedef {ReturnType<typeof brush>} Brush
 */
const WIDTH = 1000;
const HEIGHT = 700;
const TILE = 52;
const TOP = 265;
const INK = '#353448';
const MILK = '#fff8df';
const BRASS = '#f7bb51';
/** @type {WeakMap<HTMLCanvasElement, Pick[]>} */
const picks = new WeakMap();

/** @param {string} s */
function variation(s) {
  let n = 17;
  for (const letter of s) n = (n * 31 + letter.charCodeAt(0)) >>> 0;
  return n;
}

/** @param {number} x @param {number} y @returns {Point} */
function project(x, y) {
  return [500 + (x - 5) * (88 + 1.2 * y), TOP + y * TILE];
}

/** @param {HTMLCanvasElement} canvas @param {number} x @param {number} y @returns {Point} */
function pointer(canvas, x, y) {
  const rect = canvas.getBoundingClientRect();
  return [(x - rect.left) * WIDTH / rect.width, (y - rect.top) * HEIGHT / rect.height];
}

/** @param {HTMLCanvasElement} canvas @param {number} clientX @param {number} clientY @returns {Point|null} */
export function hitCell(canvas, clientX, clientY) {
  const [px, py] = pointer(canvas, clientX, clientY);
  const y = (py - TOP) / TILE;
  const x = (px - WIDTH / 2) / (88 + 1.2 * y) + 5;
  return x >= 0 && x < 10 && y >= 0 && y < 8 ? [Math.floor(x), Math.floor(y)] : null;
}

/** @param {HTMLCanvasElement} canvas @param {number} clientX @param {number} clientY @param {boolean} actor */
function pick(canvas, clientX, clientY, actor) {
  const [x, y] = pointer(canvas, clientX, clientY);
  const targets = picks.get(canvas) ?? [];
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    if (actor === t.actor && x >= t.x && y >= t.y && x < t.x + t.w && y < t.y + t.h) return t.id;
  }
  return null;
}

/** @param {HTMLCanvasElement} canvas @param {number} clientX @param {number} clientY */
export function hitItem(canvas, clientX, clientY) {
  return pick(canvas, clientX, clientY, false);
}

/** @param {HTMLCanvasElement} canvas @param {number} clientX @param {number} clientY */
export function hitActor(canvas, clientX, clientY) {
  return pick(canvas, clientX, clientY, true);
}

/** @param {CanvasRenderingContext2D} c */
function brush(c) {
  /** @param {Path2D} p @param {Paint|null} fill @param {string} [stroke] @param {number} [width] */
  function paint(p, fill, stroke, width = 2) {
    if (fill) { c.fillStyle = fill; c.fill(p); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p); }
  }
  /** @param {string} path @param {Paint|null} fill @param {string} [stroke] @param {number} [width] */
  function shape(path, fill, stroke, width) {
    paint(new Path2D(path), fill, stroke, width);
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {Paint|null} fill @param {number} [r] @param {string} [edge] @param {number} [width] */
  function rect(x, y, w, h, fill, r = 0, edge, width) {
    const p = new Path2D();
    p.roundRect(x, y, w, h, r);
    paint(p, fill, edge, width);
  }
  /** @param {number} x @param {number} y @param {number} rx @param {number} ry @param {Paint|null} fill @param {string} [edge] @param {number} [width] */
  function oval(x, y, rx, ry, fill, edge, width) {
    const p = new Path2D();
    p.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    paint(p, fill, edge, width);
  }
  /** @param {string} color @param {Point[]} pts @param {number} [width] */
  function line(color, pts, width = 2) {
    const p = new Path2D();
    p.moveTo(...pts[0]);
    for (const pt of pts.slice(1)) p.lineTo(...pt);
    paint(p, null, color, width);
  }
  /** @param {number} y @param {number} end @param {string[]} colors */
  function shade(y, end, ...colors) {
    const g = c.createLinearGradient(0, y, 0, end);
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
    return g;
  }
  /** @param {number} x @param {number} y @param {number} radius @param {string} color */
  function glow(x, y, radius, color) {
    const g = c.createRadialGradient(x, y, 1, x, y, radius);
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + '00');
    oval(x, y, radius, radius, g);
  }
  /** @param {number} x @param {number} y @param {number} scale @param {()=>void} draw */
  function local(x, y, scale, draw) {
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    draw();
    c.restore();
  }
  return { c, shape, rect, oval, line, shade, glow, local };
}

/** @param {Brush} b @param {number} x @param {number} y @param {number} size */
function plant(b, x, y, size) {
  const { c, local, rect, oval, shape, shade } = b;
  local(x, y, size, () => {
    oval(3, 0, 17, 4, '#71493944');
    for (let i = 0; i < 7; ++i) {
      c.save();
      c.translate(0, -12);
      c.rotate((i - 3) * 0.47);
      c.scale(0.8, 0.76 + (i * 7 % 5) * 0.11);
      shape('M0 0 Q-15-15 0-34 Q14-19 0 0', shade(-32, -5, i % 2 ? '#cee073' : '#94d584', '#218771', '#285a58'));
      shape('M0-3 Q-1-20 0-28', null, '#eff8978c', 1);
      c.restore();
    }
    shape('M-13-16 H13 L9 0 H-9Z', shade(-16, 1, '#cf7661', '#e99660', '#ae584b'));
    rect(-15, -20, 30, 6, '#f9b975', 2);
    rect(-11, -19, 12, 2, MILK, 1);
  });
}

/** @param {Brush} b @param {number} left @param {number} y @param {number} count @param {number} scale */
function books(b, left, y, count, scale) {
  const { rect, local } = b;
  const colors = ['#4e758c', '#e79a68', '#f4ce7b', '#88b698', '#5e7776', '#c96758', '#eedab6'];
  local(left, y, scale, () => {
    for (let i = 0; i < count; ++i) {
      const h = 19 + (i * 7 + y * y) % 10;
      rect(i * 7, -h, 6.6, h, colors[(i + count) % colors.length], 1);
      rect(i * 7 + 0.6, -h + 3, 5, i % 2 ? 3 : 1.5, '#fff3d9cc');
      rect(i * 7 + 0.6, -4, 5, 1, '#fff3d980');
    }
  });
}

/** @param {Brush} b @param {string} view */
function windowScene(b, view) {
  const { rect, line, shape, oval, shade, glow, local, c } = b;
  const sunset = /斜阳|晚霞|黄昏/.test(view);
  const water = /海|港|河|川|湾|飞艇|航/.test(view);
  const seed = variation(view);
  rect(290, 5, 420, 217, '#ad8766', 4);
  rect(298, 11, 404, 203, '#fffbec');
  rect(304, 16, 392, 192, sunset
    ? shade(16, 175, '#728cbd', '#f2b09b', '#ffdb99')
    : shade(16, 166, '#44b1ed', '#86dafa', '#f4f6d8'));
  glow(552, 58, 110, '#fff9cf88');
  for (const [x, y, scale] of [[310, 36, 1.27], [552, 79, 0.86], [393, 82, 0.45]]) {
    local(x, y, scale, () => {
      shape('M0 20 Q5 3 27 12 Q39-21 64 5 Q88 1 92 14 L123 20 H0', '#fffefdde');
      shape('M9 20 Q31 16 43 10 Q64 16 82 11 L110 20', '#f7f3e8cc');
      rect(87, 24, 47, 2, '#ffffffbb', 1);
    });
  }
  shape('M306 152 Q348 136 397 112 Q440 131 470 125 Q497 113 531 118 Q580 132 644 110 L695 150 V193 H306Z', '#7ac1d0');
  for (let i = 0; i < 18; ++i) {
    const x = 312 + i * 21;
    const h = 14 + ((i * i * 11 + seed) % 51);
    rect(x, 173 - h, 20, h, ['#a5d9e4', '#f9e6cb', '#fffbeb', '#cbe6dc'][i % 4]);
    rect(x + 13, 173 - h, 7, h, '#70a6c5');
    for (let j = 0; j < h / 8; ++j) rect(x + 2, 178 - h + j * 8, 9, 3, '#6b9bb9a1');
  }
  rect(306, 164, 388, 44, shade(164, 207, '#5aa9b9', '#c9efea'));
  if (water) {
    for (let i = 0; i < 51; ++i) rect(313 + i * 73 % 350, 165 + i * 13 % 40, 4 + i % 20, 2, '#fffbe8be');
    shape('M443 187 L455 165 L455 187 Z M458 173 L471 187 H458Z', MILK);
    shape('M440 189 H474 L467 194 H447Z', '#507491');
    local(499 + seed % 67, 53, 0.92, () => {
      shape('M23-6 L34-16 L34 15 L23 6', '#437999');
      rect(-14, 6, 26, 8, '#5b7190', 4);
      oval(0, 0, 29, 11, shade(-9, 10, '#fffff7', '#ffda8a', '#ee9b62'));
      shape('M-25 1 Q0 7 26 1', null, '#fff9d9');
    });
  } else {
    const cherry = /樱|花/.test(view);
    for (let i = 0; i < 14; ++i) {
      const x = 320 + i * 27;
      const y = 155 + (i * 11 + seed) % 34;
      rect(x, y + 6, 5, 208 - y - 6, '#647b69');
      oval(x, y, 19, 21, cherry ? '#eb989b' : '#3e987e');
      oval(x - 5, y - 10, 15, 15, cherry ? '#ffd2c0' : '#82c676');
      oval(x + 3, y - 18, 8, 8, cherry ? '#ffe7d9' : '#c1e28d');
    }
  }
  for (const x of [315, 426, 570, 678]) {
    rect(x - 2, 16, 12, 194, '#45789277');
    rect(x, 15, 7, 196, '#fffdf0');
  }
  rect(305, 69, 389, 8, '#fffdf0');
  shape('M425 15 L365 206 H400 L460 15Z M645 16 L581 208 H594 L658 16Z', '#ffffff38');
  rect(281, 216, 438, 12, '#b57855', 3);
  rect(277, 209, 446, 10, '#ffdfae', 3);
  for (const dir of [1, -1]) {
    c.save();
    c.translate(dir === 1 ? 298 : 702, 0);
    c.scale(dir, 1);
    shape('M-21 0 H70 C63 79 41 99 20 139 Q39 198 26 244 Q-5 237-29 246 Q-36 189-20 139Z', shade(0, 245, '#2c839c','#68bcb7','#419caa'), '#427487');
    shape('M-6 0 Q-13 83 0 140 L-13 241 L5 239 Q19 171 9 138 Q31 77 29 0', '#98d4c1');
    shape('M54 0 Q46 90 12 139 Q38 185 18 242', null, '#d3eed6', 5);
    line(BRASS, [[-23,138],[22,140],[20,147],[-25,144]], 5);
    c.restore();
  }
}

/** @param {Brush} b @param {string} room @param {string} view */
function interior(b, room, view) {
  const { rect, line, shape, oval, glow, local, shade } = b;
  const bedroom = room === 'bedroom';
  const study = room === 'study';
  const wall = bedroom ? '#ffc8aa' : study ? '#90bfbb' : '#ffdfa5';
  rect(0, 0, WIDTH, TOP, shade(0, TOP, wall, '#fff4d5', wall));
  for (let i = 0; i <= WIDTH; i += 24) rect(i, 0, 3, TOP, '#fff9df33');
  rect(0, 0, WIDTH, 12, '#ba764c');
  rect(0, 12, WIDTH, 6, '#f9bc71');
  rect(0, 215, WIDTH, 50, '#cc8251');
  for (let x = 0; x < WIDTH; x += 29) rect(x + 3, 216, 25, 45, '#eaa661');
  rect(0, 211, WIDTH, 8, '#ffc489', 2);
  rect(0, 254, WIDTH, 11, '#af6c51');
  windowScene(b, view);
  // Half-glazed sliding door and timber posts frame the playable floor.
  rect(772, 57, 165, 208, '#945a46', 4);
  rect(780, 63, 148, 200, shade(66, 252, '#f8b56b', '#de9159'));
  rect(788, 73, 132, 119, '#ba754d', 2);
  for (let i = 0; i < 3; ++i) {
    for (let j = 0; j < 3; ++j) rect(794 + i * 42, 79 + 37 * j, 36, 32, shade(70, 194, '#89b4b9','#ffefce'));
  }
  rect(794, 200, 121, 54, '#e6a264', 3, '#b66a41');
  rect(799, 195, 10, 30, '#6a5146', 5);
  rect(801, 197, 5, 20, BRASS, 2);
  for (const x of [0, 966]) {
    rect(x, 0, 34, 265, '#8a5b47');
    rect(x + 5, 0, 24, 265, '#bd8155');
    rect(x + 9, 0, 5, 265, '#efa968');
  }
  local(144, 99, 1, () => {
    if (study) {
      rect(-106, -68, 225, 233, '#975940', 3);
      rect(-96, -60, 205, 223, '#614339', 2);
      for (let i = 0; i < 5; i++) {
        const y = i * 44 - 21;
        books(b, -90, y, i === 1 ? 7 : 12, 1.23);
        books(b, 22, y, i % 2 ? 9 : 5, 1.24);
        rect(-106, y, 226, 7, '#e9a967', 2);
      }
      plant(b, -4, 22, 1.05);
    } else {
      rect(-74, -53, 155, 99, '#8c5e46', 3);
      rect(-69, -48, 145, 89, '#fffcdf', 2);
      rect(-62, -41, 131, 75, '#78c1c9');
      oval(32, -15, 16, 16, '#fce18c');
      shape('M-62 22 L-13-26 L20 8 L41-2 L69 19 V34 H-62Z', '#3f7890');
      shape('M-36-3 L-13-26 L3-10 L-7-12 L-14-5 L-21-11Z', MILK);
      shape('M-62 0 Q-6 26 69 14 V34 H-62Z', '#649e80');
      shape('M-62 15 Q-5 14 69 31 V34 H-62Z', '#f2c16e');
      if (bedroom) {
        rect(-93, 55, 232, 99, '#a96652', 14);
        rect(-86, 60, 218, 85, '#ebb280', 12);
        for (const x of [-79, 26]) rect(x, 72, 98, 44, shade(72, 116, '#fffdf0','#edd7c9'), 19);
        rect(-97, 100, 240, 60, '#b16959', 9);
        rect(-99, 95, 244, 52, shade(95, 147, '#ffbea7','#e0807c'), 12);
        for (let i = 0; i < 8; ++i) rect(-88 + i * 30, 101, 9, 44, '#fdd7b4a3', 4);
        rect(-100, 97, 246, 16, '#fff1c9', 6);
      } else {
        rect(-89, 102, 194, 9, '#b27452', 3);
        rect(-91, 100, 198, 4, '#ffd895', 1);
        books(b, -76, 100, 8, 1.35);
        plant(b, 75, 100, 1.18);
      }
    }
  });
  plant(b, 727, 260, 1.95);
  for (const [x, length] of [[24, 142], [46, 86], [960, 97], [979, 141]]) {
    shape(`M${x} 0 q20 31 0 64 q-12 21 0 ${length - 64}`, null, '#536f43', 2);
    for (let i = 0; i < length / 14; ++i) {
      local(x + Math.sin(i * 0.69) * 8, i * 14, 1, () => {
        b.c.rotate(i % 2 ? 1.04 : -1.04);
        shape('M0 0 Q-12 6 1 23 Q16 7 0 0', shade(0, 23, '#398473', '#97bc59'));
        line('#d7e48d99', [[0,1],[0,15]], 1.4);
      });
    }
  }
  // The pendant sits in front of the window on a short brass drop.
  line('#634e48', [[378, 0], [378, 46]], 4);
  glow(378, 79, 80, '#fffbaa91');
  oval(378, 75, 13, 15, '#fffbe5');
  shape('M345 74 Q348 47 378 47 Q408 47 411 74Z', shade(47, 74, '#fdd275', '#e88840'), '#b6653a');
  rect(367, 39, 22, 11, '#855245', 4);
  oval(378, 75, 33, 4, '#fff2b5');
  // A wind bell hangs at the edge of the open pane.
  line('#eeefd5', [[620,0],[620,91]], 1.5);
  oval(620, 77, 16, 16, '#e9fffebc', '#699fa3');
  shape('M607 78 Q620 63 634 78 Q621 86 607 78Z', '#81c4cd');
  oval(613, 70, 3, 4, '#ffffff');
  oval(620, 93, 4, 4, '#bc7442');
  shape('M615 101 L624 99 L635 132 L625 136Z', '#ef8e63');
  // Pin up a garland and a few keepsakes above the door.
  shape('M725 1 Q834 62 972 6', null, '#8c5949', 1.8);
  for (let i = 0; i < 7; ++i) {
    const x = 748 + i * 32;
    const y = 34 - ((x - 844) / 22) ** 2;
    line('#965944', [[x,y-4],[x,y+4]], 1.5);
    oval(x, y + 7, 5, 6, '#fff8a9', '#e2934f', 1.5);
    glow(x, y + 7, 16, '#ffda6cb8');
  }
}

/** @param {Brush} b @param {string} room */
function floor(b, room) {
  const { c, rect, shape, oval, shade, line, local } = b;
  rect(0, TOP, WIDTH, HEIGHT - TOP, shade(TOP, HEIGHT, '#e69f62','#ffcb86','#ebad75'));
  for (let row = 0; row < 12; ++row) {
    const y = TOP + row * 36.5;
    rect(0, y, WIDTH, 2, '#99524863');
    rect(0, y + 2, WIDTH, 1.6, '#fff4c68a');
    for (let i = -1; i < 6; ++i) {
      const x = i * 192 + row * 73 % 192;
      rect(x, y + 2, 191, 34, (i + row) % 2 ? '#ae694113' : '#faf7be26');
      rect(x, y, 2, 36, '#8646365a');
      line('#a04d362a', [[x + 21, y + 17], [x + 97, y + 14], [x + 156, y + 17]], 1.4);
      rect(x + 53, y + 26, 99, 1.7, '#ffe89d85', 1);
      if ((row * 3 + i) % 4 === 0) oval(x + 66, y + 15, 12, 3, null, '#9f482b2e', 1.5);
    }
  }
  rect(0, TOP, WIDTH, 83, shade(TOP, TOP + 83, '#79423d68', '#87574800'));
  // Window light travels across the planks and the woven rug.
  const rug = room === 'study' ? '#3c8093' : room === 'bedroom' ? '#c8746d' : '#499da1';
  local(510, 477, 1, () => {
    c.scale(1, 0.515);
    oval(3, 6, 261, 218, '#8b4a4366');
    oval(0, 0, 260, 217, rug, '#b47c60', 2);
    oval(0, 0, 248, 204, null, '#ffe9b1', 5);
    oval(0, 0, 219, 176, '#ffffff15', '#ffe8b9', 3);
    for (let i = 0; i < 44; i++) {
      const a = i * Math.PI / 22;
      local(234 * Math.cos(a), 190 * Math.sin(a), 1, () => {
        c.rotate(a);
        shape('M-7 0 L0-10 L7 0 L0 10Z', i % 4 ? '#ffe6a9' : '#ff995d');
      });
    }
    for (let i = 0; i < 8; i++) {
      c.rotate(Math.PI / 4);
      shape('M0 15 Q-45 76 0 137 Q45 76 0 15', '#c3eece27', '#fdf8c83f', 2);
    }
    oval(0, 0, 20, 20, '#f6e39380');
  });
  for (const x of [313, 471, 629]) {
    shape(`M${x} 265 h143 l283 382 h-143Z`, shade(265, 650, '#fffba55a', '#ffeec30a'));
  }
  const edge = c.createLinearGradient(0, 0, WIDTH, 0);
  edge.addColorStop(0, '#632f452b');
  edge.addColorStop(0.23, '#632f4500');
  edge.addColorStop(0.77, '#632f4500');
  edge.addColorStop(1, '#632f452b');
  rect(0, 0, WIDTH, HEIGHT, edge);
  shape('M0 265 L34 265 L1 692Z M1000 265 L966 265 L999 692Z', '#543e5255');
  rect(0, 681, WIDTH, 19, '#995b40');
  rect(0, 681, WIDTH, 6, '#fdd392');
  rect(385, 677, 132, 22, '#885341', 6);
  rect(389, 679, 124, 14, '#cc8a58', 4);
  for (let i = 0; i < 3; i++) rect(395, 680 + i * 4, 112, 1, '#ffd994');
}

/** @param {Brush} b @param {number} x @param {number} y @param {number} w @param {number} h @param {string} color @param {string} edge */
function cells(b, x, y, w, h, color, edge) {
  const a = project(x, y), d = project(x + w, y), e = project(x + w, y + h), f = project(x, y + h);
  b.shape(`M${a} L${d} L${e} L${f}Z`, color, edge);
}

/** @param {Readonly<Item>} item */
function bounds([id, x, y, turn]) {
  const single = id === 'lamp';
  const vertical = !single && ((id === 'closet') !== !!(turn % 2));
  const w = single || vertical ? 1 : 2;
  const h = vertical ? 2 : 1;
  const [cx, foot] = project(x + w / 2, y + h);
  return { id, x, y, turn, w, h, cx, foot, width: w * (88 + y * 1.2) - 6, depth: h * TILE - 5, vertical };
}

/** @param {Brush} b @param {ReturnType<typeof bounds>} item */
function drawFurniture(b, item) {
  const { rect, line, oval, shape, shade, glow } = b;
  const { id, width: w, depth: d, vertical, turn } = item;
  const left = -w / 2;
  const rear = turn === 2;
  const timber = '#875137';
  const maple = shade(-88, -8, '#ffcd86', '#d8854b');
  const height = id === 'closet' ? 120 : id === 'shelf' ? 78 : id === 'lamp' ? 116 : id === 'sofa' ? 50 : 36;
  const top = -d - height;
  const face = top + d;
  if (id === 'lamp') {
    const cy = -d / 2;
    oval(5, cy + 3, 32, 15, '#65395041');
    oval(0, cy, 26, 13, '#81534c');
    oval(0, cy - 4, 26, 12, '#ffc06a', '#a36c42');
    rect(-4, cy - 90, 8, 90, '#7b5241', 2);
    rect(-2, cy - 90, 3, 88, '#ffd88b', 1);
    glow(0, cy - 74, 76, '#fff89bd9');
    oval(0, cy - 74, 10, 12, '#fffadc');
    shape('M-36-93 L-24-137 H24 L36-93Z', shade(-137, -93, '#f4b665', '#ffe58f', '#fff7bc'), '#bd7841');
    for (let i = -2; i <= 2; ++i) line('#d3844459', [[i * 9, -137], [i * 14, -93]]);
    oval(0, -137, 24, 6, '#e4a05c', '#b66d42');
    oval(0, -93, 36, 5, '#fff2a4', '#ce8454', 1.5);
    const cord = [19, -26, -19, 26][turn];
    line(timber, [[cord, -90], [cord, -70]]);
    oval(cord, -68, 3, 3, BRASS);
    return;
  }
  rect(left + 7, -d + 11, w, d - 4, '#65395031', 11);
  rect(left + 2, -d + 7, w - 2, d - 5, '#65395034', 9);
  for (const x of [left + 8, -left - 18]) {
    rect(x, -height, 10, height, timber, 3);
    if (id === 'table') rect(x, top, 10, height, timber, 3);
  }
  if (id === 'sofa') {
    const edge = '#265367';
    rect(left, top + 34, w, -top - 41, '#3a7584', 10, edge);
    if (!vertical && !rear) rect(left, top, w, 56, shade(top, top + 60, '#98dbcf', '#4b9ca7'), 14, edge);
    for (let i = 0; i < 2; ++i) {
      const xx = vertical ? left + 3 : left + 10 + i * (w / 2 - 10);
      const yy = vertical ? -d - 11 + i * d / 2 : -56;
      rect(xx, yy, vertical ? w - 6 : w / 2 - 10, vertical ? d / 2 - 2 : 35, shade(yy, yy + 32, '#88d9c7', '#6ec5bd'), 8, '#37768c');
    }
    if (!vertical) {
      if (rear) rect(left, -69, w, 56, '#5394a4', 13, edge);
      else {
        shape(`M${left + 12} -70 l32 -10 l9 36 l-33 7Z`, '#ffbc5b', '#bc7549');
        oval(left + 33, -58, 5, 5, MILK);
        rect(15, -51, 44, 38, shade(-51,-12, '#fff2c1','#ffbf6e'), 4);
        for (let i = 0; i < 4; ++i) rect(21 + i * 8, -51, 3, 38, '#ee866e91');
        for (let i = 0; i < 8; ++i) rect(17 + i * 5, -13, 2, 5, MILK);
      }
      for (const x of [left, -left - 18]) rect(x, -65, 18, 52, '#69b8bd', 8, edge);
    } else {
      rect(turn === 1 ? -left - 19 : left, top, 19, 126, '#58adb2', 9, edge);
      rect(left, -51, w, 36, '#62aabb', 10, edge);
      rect(-16, -d - 16, 30, 28, '#ffd16a', 7, '#e6874b');
    }
    return;
  }
  if (id === 'table') {
    rect(left, top + 10, w, d + 1, '#a45935', 8, timber);
    rect(left, top, w, d, shade(top, face, '#ffe29f', '#efac60'), 9, '#a36239');
    rect(left + 4, top + 4, w - 8, d - 8, null, 6, '#fff6be');
    for (let i = 1; i < 4; i++) rect(left + 9, top + i * d / 4, w - 18, 1, '#b7723944');
    const side = turn < 2 ? -1 : 1;
    const x = vertical ? 0 : side * 34;
    const y = top + d / 2 + (vertical ? 26 * side : 0);
    rect(x - 22, y - 11, 44, 27, '#558a89', 2, '#85573d');
    rect(x - 19, y - 14, 39, 26, '#fff8d2', 1);
    line('#bb8964', [[x, y - 12], [x, y + 13]]);
    for (let i = 0; i < 4; ++i) rect(x - 14, y - 8 + i * 4, 10, 1.7, '#c7bba7');
    const cupY = vertical ? y - 52 * side : y;
    oval(-x, cupY + 5, 19, 9, '#ffeec5', '#b6764d');
    oval(-x + 11, cupY - 5, 5, 6, null, '#fff2d0', 3);
    rect(-x - 10, cupY - 15, 20, 20, '#fff9de', 6);
    oval(-x, cupY - 13, 9, 4, '#8e623e', MILK);
    return;
  }
  rect(left, top + 8, w, -top - 14, '#b67242', 4, timber);
  rect(left + 3, face + 3, w - 6, -face - 12, maple, 3);
  if (id === 'shelf' && !rear && turn !== 3) {
    rect(left + 7, face + 8, w - 14, 55, '#664437', 2);
    books(b, left + 12, face + 34, vertical ? 7 : 13, 0.92);
    books(b, left + 12, face + 64, vertical ? 6 : 9, 0.97);
    rect(left + 4, face + 34, w - 8, 5, '#f3ad62', 2);
    if (!vertical) {
      rect(4, face + 45, 62, 18, '#91b7ab', 3);
      rect(27, face + 49, 15, 7, MILK);
      rect(15, face + 11, 32, 22, '#eac89c', 2);
      oval(31, face + 22, 6, 6, '#f7af61');
    }
  } else if (id === 'closet' && turn !== 1) {
    for (const x of [left + 6, 3]) {
      rect(x, face + 11, w / 2 - 9, 76, '#efb477', 3, '#a96742');
      rect(x + 3, face + 14, w / 2 - 15, 67, null, 2, '#ffcf88');
    }
    rect(left + 6, -26, w - 12, 16, '#ce804e', 3, timber);
    for (const x of [-8, 8]) oval(x, -67, 4, 5, BRASS, timber, 1.5);
    rect(-11, -20, 22, 4, '#ffe696', 2);
  } else {
    for (let x = left + 11; x < -left; x += 17) line('#b77048', [[x, face], [x, -14]]);
  }
  rect(left - 2, top, w + 4, d + 4, shade(top, face, '#ffc579', '#e39a55'), 5, timber);
  rect(left + 2, face - 4, w - 4, 5, '#ffda8a', 2);
  if (vertical) {
    for (const i of [1,2,3]) rect(left + 3, top + i * d / 4, w - 6, 2, '#b0734258');
  }
  if (id === 'shelf') {
    plant(b, left + 32, top + d * 0.69, 0.96);
    if (!vertical) {
      rect(4, face - 33, 55, 19, '#d6794f', 3);
      rect(1, face - 38, 61, 9, '#fff1b4', 3);
      rect(27, face - 38, 9, 24, BRASS);
    }
  } else {
    if (vertical) {
      const dx = rear ? 12 : -12;
      rect(dx - 22, top + 9, 44, 26, '#ca7c59', 5, timber);
      rect(dx - 23, top + 5, 46, 11, '#ffe1b1', 3);
      rect(dx - 6, top + 5, 12, 30, '#e99b76', 1);
    }
    rect(-31, face - 47, 62, 26, '#98b5a8', 5, '#5f7567');
    rect(-33, face - 49, 66, 7, '#d5ddd2', 3);
    rect(-9, face - 36, 18, 8, MILK, 2);
  }
}

/** @param {string} look */
function clothes(look) {
  const alt = ['#2c92a4', '#ed9769', '#b274a1', '#9282d1', '#cc626e', '#439e83'];
  const color = look === 'default' ? '#287e99'
    : /象牙|米色|奶油|白/.test(look) ? '#fff0d2' : /蓝|青/.test(look) ? '#447fbb'
    : /粉|桃/.test(look) ? '#f4a6ab' : /红/.test(look) ? '#cb505f'
    : /黄|橙|金/.test(look) ? '#efad3e' : /绿/.test(look) ? '#65b48a'
    : /紫/.test(look) ? '#ae91d1' : /灰|黑/.test(look) ? '#434a63'
    : /棕|咖|驼/.test(look) ? '#b47b57' : alt[variation(look) % alt.length];
  return { color, pants: /裤/.test(look), bow: /蝴蝶结|领结|裙/.test(look), pattern: /花|格纹|波点/.test(look) };
}

/** Draw one original miniature resident, also used for the wardrobe preview.
 * @param {Brush} b @param {string} id @param {string} look @param {string} pose */
function resident(b, id, look, pose) {
  const { c, rect, shape, oval, shade, line } = b;
  const seed = variation(id);
  const sit = pose === 'sit' || pose === 'rest';
  const book = pose === 'read' || pose === 'reading';
  const skin = '#ffe1c0';
  const [hair, shine, eye] = [
    ['#584344', '#bf8962', '#69a88e'], ['#384264', '#619bc2', '#61b2d9'],
    ['#af5959', '#fcb187', '#74b993'], ['#776088', '#cfa2cc', '#f4ac58'],
    ['#ad713d', '#ffdf85', '#82cdd2'], ['#31737a', '#88cfb6', '#feb866'],
  ][seed % 6];
  const fabric = clothes(look);
  const silky = shade(-114, -35, shine, hair, hair, shine);
  const accent = fabric.color === '#fff0d2' ? '#e58455' : MILK;
  if (sit) c.translate(0, 6);
  const long = seed % 3 !== 0;
  if (long) shape('M-30-78 Q-36-44-42-31 Q0-16 41-33 Q34-46 32-79Z', silky, INK);
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    if (seed % 3 === 2) {
      oval(33, -74, 13, 19, silky, INK);
      rect(29, -89, 7, 16, accent, 3, INK);
    }
    if (sit) {
      oval(9, -17, 7, 14, '#fff1da', INK);
      oval(10, -13, 8, 7, '#986654', INK);
      oval(10, -13, 5, 4, '#603e3d');
    } else {
      rect(3, -24, 11, 22, fabric.pants ? '#475f81' : '#fff8dc', 4, INK);
      rect(2, -9, 16, 9, '#804f43', 4, INK);
      rect(6, -7, 7, 2, '#ffc079', 1);
    }
    shape('M14-52 Q29-49 29-28 L19-27 L10-40', fabric.color, INK);
    oval(24, -27, 5, 5, skin, INK, 1.6);
    c.restore();
  }
  shape(fabric.pants ? 'M-15-53 H15 L18-27 Q0-23-18-27Z' : 'M-15-53 H15 L22-21 Q0-15-22-21Z', fabric.color, INK);
  if (fabric.pattern) {
    for (let i = 0; i < 8; i++) oval(i % 4 * 8 - 12, -38 + Math.floor(i / 4) * 8, 1.75, 1.75, accent);
  }
  shape('M-14-53 H14 L0-39Z', accent, INK, 1.5);
  shape('M-20-25 Q0-20 20-25', null, '#62445e65', 3);
  if (fabric.bow) shape('M-9-47 L0-43 L9-47 V-36 L0-40 L-9-36 Z', '#e86d60', INK, 1.5);
  else oval(0, -36, 3, 3, BRASS, INK, 1);
  if (book) {
    shape('M-22-42 L0-36 L22-42 V-21 L0-16 L-22-21Z', '#a34e46', INK);
    line(BRASS, [[-19,-39],[0,-34],[18,-39]], 2);
    line('#eed589', [[0,-35],[0,-17]], 2);
    for (const x of [-22, 22]) oval(x, -29, 5, 6, skin, INK);
  } else if (pose === 'tea') {
    oval(11, -32, 5, 6, null, INK, 3);
    rect(-12, -44, 24, 20, '#fff2c7', 7, INK, 1.5);
    oval(0, -42, 11, 3.5, '#ab6041', INK, 1.2);
    oval(1, -34, 3.2, 3.2, '#e78a48');
    for (const x of [-13, 13]) oval(x, -30, 5, 6, skin, INK);
    shape('M-7-47 Q-13-51-7-56 M0-47 Q-4-52 1-54', null, '#fff4dbeb', 1.5);
  }
  c.save();
  if (pose === 'window') c.rotate(-0.09);
  if (pose === 'rest') c.rotate(0.08);
  oval(0, -82, 36, 34, silky, INK, 2.5);
  oval(0, -76, 31, 27, shade(-88, -46, '#ffc397', '#ffe7c8', '#ffdbbb'), INK);
  for (const x of [-14, 14]) {
    oval(x * 1.42, -64, 7, 3.7, '#fc938e9e');
    if (pose === 'rest' || pose === 'sleep') {
      shape(`M${x - 6}-70 q6 6 12 0`, null, INK, 2.75);
    } else {
      const y = book ? -69 : pose === 'window' ? -77 : -72;
      oval(x, y, 6.5, 9, INK);
      oval(x, y + 3, 5, 5.5, eye);
      oval(x, y + 1, 3.5, 5, INK);
      oval(x - 2, y - 4, 2.6, 2.6, '#fff');
      oval(x + 2, y + 5, 1.4, 1.4, '#fff');
      shape(`M${x - 7} ${y - 5} q6-7 14-1`, null, INK, 2.5);
    }
  }
  shape('M-4-60 Q0-55 4-60', null, '#813e43', 2);
  shape('M-33-57 Q-46-94-24-111 Q-6-125 15-115 Q45-105 33-58 Q28-68 23-91 Q22-83 25-81 Q11-82 6-95 Q6-82-8-81 Q-6-84-7-91 Q-17-79-27-80 Q-27-63-33-57Z', silky, INK, 2.3);
  shape('M-27-97 Q-11-113 16-106 L13-101 L5-103 L2-99 L-9-102 L-12-98 L-18-99Z', '#ffffff62');
  shape('M-6-116 Q-9-126 5-124 Q14-124 10-120', null, hair, 3);
  if (seed % 2) {
    shape('M19-97 L31-94 L39-102 L41-86 L33-89 L24-82Z', '#ffaf53', INK, 1.5);
    oval(31, -92, 3, 3, '#ffeb8d');
  } else {
    line('#ffe675', [[22,-97],[30,-90]], 3);
    line('#ffe675', [[25,-102],[33,-95]], 3);
  }
  c.restore();
}

/** @param {HTMLCanvasElement} canvas @param {number} w @param {number} h */
function start(canvas, w, h) {
  const ratio = Math.max(1, Math.min(2, ((canvas.clientWidth || w) / w) * (globalThis.devicePixelRatio || 1)));
  const width = Math.ceil(w * ratio), height = Math.ceil(h * ratio);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.setTransform(width / w, 0, 0, height / h, 0, 0);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.clearRect(0, 0, w, h);
  return brush(c);
}

/** @param {HTMLCanvasElement} canvas @param {string} id @param {string} look */
export function drawLook(canvas, id, look) {
  const b = start(canvas, 150, 150);
  if (!b) return;
  b.oval(75, 136, 37, 8, '#31516535');
  b.local(75, 136, 1, () => resident(b, id, look, 'idle'));
}

/** Prefer real activity targets. Reserve the rest of the standing room locally,
 * so co-residents never draw on the same seat or overlap a name tag.
 * @param {readonly Actor[]} actors @param {ReturnType<typeof bounds>[]} furniture @param {string} room */
function arrange(actors, furniture, room) {
  const open = Array.from({ length: 80 }, (_, i) => [i % 10, Math.floor(i / 10)])
    .filter(([x, y]) => !furniture.some(f => x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h));
  /** @type {{actor: Actor, x:number, foot:number, seated:boolean}[]} */
  const slots = [];
  const defaults = [[4, 5], [6, 5], [2, 5]];
  const ordered = [...actors].sort((a, b) => Number(!!b.seat) - Number(!!a.seat) || Number(!!b.cell) - Number(!!a.cell));
  for (const actor of ordered) {
    if (room === 'bedroom' && actor.pose === 'sleep' && !slots.length &&
        !furniture.some(f => f.x < 3 && f.y < 2)) {
      slots.push({ actor, x: 119, foot: 243, seated: true });
      continue;
    }
    const sofa = actor.seat && furniture.find(f => f.id === 'sofa');
    const seats = sofa ? [[sofa.x, sofa.y], [sofa.x + sofa.w - 1, sofa.y + sofa.h - 1]] : [];
    const target = actor.seat ?? actor.cell ?? defaults[slots.length % 3];
    const options = [...seats, ...open];
    let best = Infinity, chosen = null;
    for (const cell of options) {
      const seated = seats.includes(cell);
      const [x, foot] = project(cell[0] + 0.5, cell[1] + (seated ? 0.52 : 0.82));
      let score = Math.hypot(cell[0] - target[0], cell[1] - target[1]);
      if (seated) score -= 4;
      if (slots.some(s => Math.abs(s.x - x) < (s.seated && seated ? 80 : 132) && Math.abs(s.foot - foot) < 190)) score += 100;
      if (!actor.cell && !seated && furniture.some(f => f.foot > foot &&
          f.foot < foot + (f.id === 'closet' ? 194 : 115) && Math.abs(f.cx - x) < f.width / 2 + 36)) score += 8;
      if (score < best) {
        chosen = { actor, x, foot, seated };
        best = score;
      }
    }
    if (chosen) slots.push(chosen);
  }
  return slots;
}

/** @param {HTMLCanvasElement} canvas @param {Room} data */
export function drawRoom(canvas, { room, items, actors, editing, selected, valid, windowView }) {
  const b = start(canvas, WIDTH, HEIGHT);
  if (!b) return;
  const { c, rect, line, oval, local } = b;
  const furniture = items.map(bounds);
  /** @type {Pick[]} */
  const targets = [];
  picks.set(canvas, targets);
  interior(b, room, windowView ?? '');
  floor(b, room);
  const tint = valid ? '#067986' : '#bd3929';
  if (editing) {
    cells(b, 0, 0, 10, 8, '#fff6d636', MILK);
    for (let i = 1; i < 10; ++i) line('#fffdf4c9', [project(i, 0), project(i, 8)]);
    for (let i = 1; i < 8; ++i) line('#fffdf4c9', [project(0, i), project(10, i)]);
    for (const [x, y] of [[4,0], [4,7], [8,5]]) {
      cells(b, x, y, 1, 1, '#b8774a63', MILK);
      line(MILK, [project(x + 0.35, y + 0.6), project(x + 0.5, y + 0.38), project(x + 0.65, y + 0.6)], 4);
    }
    for (const f of furniture) {
      const active = selected === f.id;
      cells(b, f.x, f.y, f.w, f.h, active ? tint + '75' : '#55758754', active ? tint : '#6a6159');
    }
  }
  const slots = arrange(actors, furniture, room);
  const ordered = furniture.sort((a, b) => a.foot - b.foot);
  if (editing) ordered.sort((a, b) => Number(a.id === selected) - Number(b.id === selected));
  for (const item of ordered) {
    const { id, cx, foot, width, depth } = item;
    const height = id === 'lamp' ? 144 : depth + (id === 'closet' ? 120 : id === 'shelf' ? 83 : id === 'sofa' ? 50 : 36);
    targets.push({ id, x: cx - width / 2, y: foot - height, w: width, h: height, actor: false });
    local(cx, foot, 1, () => drawFurniture(b, item));
    if (editing && selected === id) {
      rect(cx - width / 2 - 4, foot - height - 5, width + 8, height + 9, null, 12, MILK, 7);
      rect(cx - width / 2 - 4, foot - height - 5, width + 8, height + 9, null, 12, tint, 3.5);
      local(cx, foot - height + 11, 1, () => {
        oval(0, 0, 16, 16, tint, MILK);
        c.rotate((item.turn + (id === 'closet' ? 1 : 0)) * Math.PI / 2);
        line(MILK, [[-6, -2], [0, 5], [6, -2]], 3);
      });
    }
  }
  const labelSize = Math.max(18, Math.min(31, 11500 / (canvas.clientWidth || WIDTH)));
  c.font = `bold ${labelSize}px system-ui, "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const { actor, x, foot, seated } of slots.sort((a, b) => a.foot - b.foot)) {
    if (editing) c.globalAlpha = 0.48;
    if (actor.pose === 'sleep') {
      local(x, foot, 1, () => {
        if (!seated) {
          rect(-56, -144, 112, 154, '#e98f79', 23, '#955055');
          rect(-49, -137, 98, 73, MILK, 20);
        }
        local(0, 0, 1, () => {
          c.translate(0, -81);
          c.rotate(-0.19);
          c.translate(0, 81);
          resident(b, actor.id, actor.look, actor.pose);
        });
        rect(-52, -50, 104, 53, b.shade(-50,3,'#ffccae','#e0807c'), 11);
        for (let i = 0; i < 4; ++i) rect(-39 + i * 25, -43, 8, 43, '#ffdcad88', 2);
        rect(-54, -50, 108, 17, '#fff8db', 8);
        b.shape('M38-106 h12 l-11 13 h13 M49-127 h16 l-15 15 h18', null, '#354457', 4);
      });
    } else {
      oval(x, foot, 34, 9, '#5d3c4947');
      local(x, foot, seated ? 0.89 : 1.13, () => resident(b, actor.id, actor.look, actor.pose));
    }
    c.globalAlpha = 1;
    const name = Array.from(actor.name);
    const maxChars = Math.floor(110 / labelSize);
    const text = name.length > maxChars ? name.slice(0, maxChars - 1).join('') + '…' : actor.name;
    const h = labelSize + 11;
    const w = Math.min(seated && slots.length > 1 ? 84 : 130, c.measureText(text).width + 26);
    const xx = Math.max(w / 2 + 4, Math.min(WIDTH - w / 2 - 4, x));
    const spriteHeight = seated && actor.pose !== 'sleep' ? 118 : 148;
    const yy = foot - spriteHeight - h;
    if (!editing) {
      rect(xx - w / 2, yy, w, h, '#17465dea', h / 2, '#fff7df', 1.8);
      c.fillStyle = '#fffdf1';
      c.fillText(text, xx, yy + h / 2 + 1, w - 17);
      targets.push({ id: actor.id, x: xx - w / 2, y: yy, w, h, actor: true });
    }
    targets.push({ id: actor.id, x: x - 42, y: foot - spriteHeight, w: 84, h: spriteHeight + 3, actor: true });
  }
}
