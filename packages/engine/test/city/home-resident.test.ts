import { afterEach, describe, expect, it, vi } from 'vitest';

// The browser modules are type-checked separately with the DOM library.
const browserModule = '../../city/home-scene.js';
const { defaultAppearance, drawAvatar, drawLook, drawPortrait, drawRoom } = await import(browserModule);
const residentModule = '../../city/home-resident.js';
const { tideStyle } = await import(residentModule);

function surface() {
  const noop = () => {};
  vi.stubGlobal('Path2D', class {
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
  return { getContext: () => context, colors, images: context.drawImage };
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

  it('鲸蓝的发带和发色跟随住户，只有默认家居服带鲸鱼围裙', () => {
    const home = surface(), wardrobe = surface(), avatar = surface();
    drawPortrait(home, '8101', 'default', 'idle', { style: tideStyle });
    drawLook(wardrobe, '8101', '绿色针织衫配白色长裤', { style: tideStyle });
    drawAvatar(avatar, '8101', '红外套', { style: { ...tideStyle, ornament: 'auto' } });
    for (const { colors } of [home, wardrobe, avatar]) {
      expect(colors).toEqual(expect.arrayContaining([tideStyle.hair, tideStyle.eyes, '#c4c6e1']));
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
