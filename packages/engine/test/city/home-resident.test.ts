import { afterEach, describe, expect, it, vi } from 'vitest';

// The browser modules are type-checked separately with the DOM library.
const browserModule = '../../city/home-scene.js';
const { defaultAppearance, drawAvatar, drawLook, drawPortrait, drawRoom } = await import(browserModule);
const residentModule = '../../city/home-resident.js';
const { tideStyle } = await import(residentModule);

function surface() {
  const noop = () => {};
  const paths: string[] = [];
  vi.stubGlobal('Path2D', class {
    constructor(d?: string) {
      if (d) paths.push(d);
    }
    moveTo = noop;
    lineTo = noop;
    roundRect = noop;
    ellipse = noop;
  });
  const colors: string[] = [];
  const gradient = () => ({ addColorStop: (_offset: number, color: string) => colors.push(color) });
  const context = {
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop,
    setTransform: noop, clearRect: noop, clip: noop, fill: noop, stroke: noop, fillText: noop,
    measureText: () => ({ width: 40 }),
    createLinearGradient: gradient, createRadialGradient: gradient,
    set fillStyle(color: unknown) {
      if (typeof color === 'string') colors.push(color);
    },
    drawImage: vi.fn(),
  };
  return { getContext: () => context, colors, paths, images: context.drawImage };
}

afterEach(() => vi.unstubAllGlobals());

describe('家中住户形象', () => {
  const style = { hair: '#ba97ca', eyes: '#456fc2', cut: 3, ears: true, ornament: 'flower', skin: 4 };
  const avatar = { complete: true, naturalWidth: 160, naturalHeight: 100 };
  const sprite = { complete: true, naturalWidth: 100, naturalHeight: 200 };

  it('保留原有住户的配色、发型和默认发饰，重置不沿用编辑值', () => {
    const saved = defaultAppearance('8101');
    expect(saved).toEqual({ hair: '#9167ab', eyes: '#d06337', cut: 3, ears: false, ornament: 'auto', skin: 0 });
    saved.hair = style.hair;
    expect(defaultAppearance('8101').hair).toBe('#9167ab');
    expect(defaultAppearance('8103')).toMatchObject({ hair: '#398f91', eyes: '#cc592d', cut: 5 });
    const before = surface(), reset = surface();
    drawLook(before, '8101', '');
    drawLook(reset, '8101', '', { style: defaultAppearance('8101') });
    expect(reset.colors).toEqual(before.colors);
  });

  it('换装和读书仍保留发色、瞳色、猫耳、发饰与手部肤色', () => {
    const look = surface(), reading = surface();
    drawLook(look, '8101', '白衬衣', { style });
    drawPortrait(reading, '8101', '蓝外套配黑靴', 'read', { style });
    for (const { colors } of [look, reading]) {
      expect(colors).toEqual(expect.arrayContaining([style.hair, style.eyes, '#af5462', '#ffb63e', '#895543']));
      expect(colors).not.toContain('#ffe1c3');
    }
    const plain = surface();
    drawAvatar(plain, '8101', '', { style: { ...style, ears: false, ornament: 'none' }, sprite });
    expect(plain.images).not.toHaveBeenCalled();
    expect(plain.colors).toContain(style.hair);
    expect(plain.colors).not.toContain('#af5462');
    expect(plain.colors).not.toContain('#ffb63e');
  });

  it('六种发型都能戴猫耳和蕾丝发带，不再叠加两侧的鳍状缎带', () => {
    for (let cut = 0; cut < 6; cut++) {
      const ears = surface(), plain = surface();
      drawAvatar(ears, '8101', '', { style: { ...tideStyle, cut, ears: true } });
      drawAvatar(plain, '8101', '', { style: { ...tideStyle, cut } });
      expect(ears.colors).toEqual(expect.arrayContaining(['#af5462', '#c4c6e1']));
      expect(ears.colors).not.toContain('#dbecfa');
      expect(plain.colors).toContain('#dbecfa');
    }
  });

  it.each([
    ['fins', '#95ceff'], ['horns', '#afa0cc85'], ['headphones', '#c6f7ff'],
  ])('头像和动作预览共用原画里的发饰 %s', (ornament, color) => {
    const face = surface(), pose = surface();
    const art = { style: { ...style, ears: false, ornament } };
    drawAvatar(face, '8101', '', art);
    drawPortrait(pose, '8101', '毛衣', 'read', art);
    for (const canvas of [face, pose]) {
      expect(canvas.colors).toContain(color);
      expect(canvas.colors).not.toContain('#af5462');
    }
  });

  it('根据原画改变刘海轮廓，保留画面左右两侧的瞳色和发梢渐变', () => {
    const fringe = [62, 60, 56, 51, 49, 54, 60, 56, 51, 47, 43, 46, 51];
    const rightEye = '#f59422', tips = '#ec729c';
    for (let cut = 0; cut < 6; cut++) {
      const render = (samples: number[]) => {
        const canvas = surface();
        drawPortrait(canvas, '8101', 'default', 'window', {
          style: { ...style, cut, rightEye, tips, fringe: samples },
        });
        return canvas;
      };
      const first = render(fringe), reversed = render([...fringe].reverse());
      expect(first.paths).not.toEqual(reversed.paths);
      expect(first.paths.join('')).not.toMatch(/NaN|undefined/);
      expect(first.colors.filter(c => c === style.eyes || c === rightEye)).toEqual([style.eyes, rightEye]);
      expect(first.colors).toContain(tips);
      expect(first.images).not.toHaveBeenCalled();
    }
  });

  it('原画衣装跟随动作，试穿仅替换衣物，头像没有尾翼残影', () => {
    const garment = {
      top: '#6693c4', bottom: '#273d69', drape: '#8877ee', accent: '#c88323', socks: '#d3dbff', shoes: '#412845',
      hem: 'train', sleeve: 'puff', detail: 'ribbon', footwear: 'boots', tail: 'dragon', tailColor: '#85acd3', wings: true,
    };
    const art = { style: { ...style, garment } };
    for (const pose of ['idle', 'sit', 'rest', 'tea', 'read', 'window', 'sleep']) {
      const home = surface();
      drawPortrait(home, '8101', 'default', pose, art);
      expect(home.colors).toEqual(expect.arrayContaining([garment.top, garment.shoes, garment.tailColor, style.hair]));
      expect(home.colors).not.toContain('#648fc8');
    }
    const closet = surface();
    drawLook(closet, '8101', '白衬衣配黑色长裤', art);
    expect(closet.colors).toContain(garment.tailColor);
    expect(closet.colors).not.toContain(garment.top);
    const face = surface();
    drawAvatar(face, '8101', 'default', art);
    expect(face.colors).not.toContain(garment.tailColor);
  });

  it('未单独选择发梢颜色时，海浪长发沿用所选发色的高光', () => {
    const custom = surface();
    drawAvatar(custom, '8101', '', { style: { ...style, cut: 4 } });
    expect(custom.colors).toContain('#c5b5dd');
    expect(custom.colors).not.toContain('#9eb2de');
  });

  it('鲸蓝的发带和发色跟随住户，只有默认家居服带鲸鱼围裙', () => {
    const home = surface(), wardrobe = surface(), avatar = surface();
    drawPortrait(home, '8101', 'default', 'idle', { style: tideStyle });
    drawLook(wardrobe, '8101', '绿色针织衫配白色长裤', { style: tideStyle });
    drawAvatar(avatar, '8101', '红外套', { style: { ...tideStyle, ornament: 'auto' } });
    for (const { colors } of [home, wardrobe, avatar]) {
      expect(colors).toEqual(expect.arrayContaining([tideStyle.hair, tideStyle.eyes, '#c4c6e1', '#6790be']));
    }
    expect(home.colors).toContain('#648fc8');
    expect(wardrobe.colors).not.toContain('#648fc8');
  });

  it('头像只用于头像位，全身图在换装、坐姿与合居房间等比落脚', () => {
    const canvas = surface();
    const art = { style, sprite, avatar };
    drawAvatar(canvas, '8101', '', art);
    drawLook(canvas, '8101', '', art);
    drawPortrait(canvas, '8101', '', 'sit', art);
    drawRoom(canvas, {
      room: 'living', items: [], actors: [
        { id: '8101', name: '甲', look: '', pose: 'idle', art },
        { id: '8102', name: '乙', look: '', pose: 'idle' },
      ],
    });
    expect(canvas.images).toHaveBeenNthCalledWith(1, avatar, 30, 0, 100, 100, 0, 0, 68, 68);
    expect(canvas.images).toHaveBeenCalledTimes(4);
    for (const call of [2, 3, 4]) expect(canvas.images).toHaveBeenNthCalledWith(call, sprite, -31.5, -126, 63, 126);
    expect(canvas.colors).not.toContain(style.hair);
    expect(canvas.colors).toContain(defaultAppearance('8102').hair);
  });

  it('横向睡姿露出被面，资源未加载或损坏时回退到对应住户', () => {
    const canvas = surface();
    const sleeping = { complete: true, naturalWidth: 200, naturalHeight: 100 };
    drawPortrait(canvas, '8101', '', 'sleep', { style: null, sprite: sleeping });
    expect(canvas.images).toHaveBeenCalledWith(sleeping, -47, -112, 94, 47);
    drawLook(canvas, '8101', '', { style, sprite: { ...sprite, complete: false } });
    drawAvatar(canvas, '8102', '', { style: null, avatar: { ...avatar, naturalWidth: 0 } });
    expect(canvas.images).toHaveBeenCalledTimes(1);
    expect(canvas.colors).toContain(style.hair);
    expect(canvas.colors).toContain(defaultAppearance('8102').hair);
  });
});
