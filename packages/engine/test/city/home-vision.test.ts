import { describe, expect, it } from 'vitest';

// Keep this test independent of a DOM, native canvas libraries and the avatar renderer.
const browserModule = '../../city/home-vision.js';
type Suggestion = { hair: string; eyes: string; cut: number; ears: boolean; skin: number };
const { suggestAppearance, readPortrait }: {
  suggestAppearance(canvas: unknown): Suggestion;
  readPortrait(canvas: unknown): Suggestion & {
    ornament: string;
    rightEye?: string;
    tips?: string;
    fringe?: number[];
  };
} = await import(browserModule);

function crop(paint: (x: number, y: number) => number | null, size = 256) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const color = paint(((i % size) * 100) / size, (Math.floor(i / size) * 100) / size);
    if (color !== null) data.set([color >> 16, (color >> 8) & 255, color & 255, 255], i * 4);
  }
  return { width: size, height: size, getContext: () => ({ getImageData: () => ({ data }) }) };
}

function portrait(bg: number | null, skin: number, ears = 0, long = true) {
  return crop((x, y) => {
    const side = Math.min(x, 100 - x);
    const eye = Math.hypot(side - 37, y - 61);
    if (eye < 1 || (eye > 4 && eye < 6)) return 0xffffff;
    if (eye <= 4) return 0x3975cd;
    if (y >= 44 && (x - 50) ** 2 + (y - 54) ** 2 < 31 ** 2) return skin;
    if (ears && (ears === 2 || x < 50) && y < 40 && y > 3 + 2 * Math.abs(side - 18)) return 0x513669;
    if (long && side > 13 && side < 24 && y > 50) return 0x513669;
    if ((x - 50) ** 2 + (y - 48) ** 2 > 38 ** 2) return bg;
    if (y > 27 && y < 31) return 0xfae1ec;
    return 0x9751ac;
  });
}

describe('头像本地配色与轮廓建议', () => {
  it('透明或纯色背景下都能区分头发、瞳孔和反光', () => {
    for (const bg of [null, 0xffffff, 0x284372]) {
      expect(suggestAppearance(portrait(bg, 0xffe1c3))).toEqual({
        hair: '#9751ac', eyes: '#3975cd', cut: 4, ears: false, skin: 0,
      });
    }
  });

  it('区分两侧耳尖和单侧发饰，并识别短发轮廓', () => {
    expect(suggestAppearance(portrait(null, 0xfff0e5, 2))).toMatchObject({ ears: true, skin: 1 });
    expect(suggestAppearance(portrait(null, 0xffcab2, 1))).toMatchObject({ ears: false, skin: 2 });
    expect(suggestAppearance(portrait(0xffead3, 0xd59869, 0, false))).toMatchObject({ cut: 1, skin: 3 });
    expect(suggestAppearance(portrait(0x1f2552, 0x895543))).toMatchObject({ eyes: '#3975cd', skin: 4 });
  });

  it('提取窄脸长卷发，避开浅色发带和垂到眼前的刘海', () => {
    const image = crop((x, y) => {
      const side = Math.min(x, 100 - x);
      if (y < 14 || side < (y < 35 ? 21 : y < 70 ? 11 : y < 85 ? 8 : 3)) return null;
      if (y < 27) return 0xfff7ed;
      if (y < 59 || (Math.abs(x - 50) < 4 && y < 64)) return 0x434f87;
      if (Math.hypot(side - 38, y - 66) < 3) return 0x4f86ca;
      if (side > 24 && y < 78) return 0xffeee6;
      return 0x353969;
    });
    expect(suggestAppearance(image)).toEqual({ hair: '#434f87', eyes: '#4f86ca', cut: 4, ears: false, skin: 1 });
  });

  it('空图、单色块或缺少脸部时不生成随机参数', () => {
    expect(() => suggestAppearance(crop(() => null))).toThrow();
    expect(() => suggestAppearance(crop(() => 0x808080))).toThrow();
    expect(() => suggestAppearance(crop(x => (x > 10 && x < 90 ? 0xff00ff : null)))).toThrow();
    expect(() => suggestAppearance(crop((_, y) => (y < 50 ? 0x4455cc : null)))).toThrow();
  });
});

describe('从对齐的原画生成可编辑小人', () => {
  function illustration(rightEye = 0xffae32, tip = 0xf5a3c9, sweep = 0) {
    return crop((x, y) => {
      const side = Math.min(x, 100 - x);
      if (side < 12 || y < 9) return null;
      if (y < 23 && side > 22) return 0xfff8fd;
      if (side < 25 && y > 74) return tip;
      const eye = Math.hypot(side - 37, y - 63);
      if (eye <= 1) return 0xffffff;
      if (eye <= 4) return x < 50 ? 0x8a41ee : rightEye;
      if (side > 24 && y >= 48 + Math.max(0, 12 - Math.abs(x - 50 - sweep))) return 0xffeee6;
      return 0x6b5aba;
    });
  }

  it('保留屏幕左右的瞳色、发尾渐变和刘海的偏分位置', () => {
    const a = readPortrait(illustration());
    expect(a).toMatchObject({
      hair: '#6b5aba', eyes: '#8a41ee', rightEye: '#ffae32', skin: 1, ornament: 'lace', tips: '#f5a3c9',
    });
    expect(a.fringe).toHaveLength(13);
    expect(a.fringe?.every(y => Number.isInteger(y) && y >= 36 && y <= 63)).toBe(true);
    expect(a.fringe![6]).toBeGreaterThan(a.fringe![1] + 6);
    const b = readPortrait(illustration(0xffae32, 0xf5a3c9, 8));
    expect(b.fringe![8]).toBeGreaterThan(b.fringe![6]);
    expect(b.fringe).not.toEqual(a.fringe);
  });

  it('偏斜的脸颊进入取色范围时，清晰的蓝眼睛不会变成异色瞳', () => {
    const image = crop((x, y) => {
      if (y < 50) return 0xfacea2;
      if (x >= 33 && x <= 41 && y >= 60 && y <= 65) return 0x97bafa;
      if (x >= 59 && x <= 64 && y >= 60 && y <= 63) return 0xaac7ed;
      if (x >= 59 && x <= 67 && y >= 60 && y <= 67) return 0xea9871;
      return 0xffeee6;
    });
    const style = readPortrait(image);
    expect(style.rightEye).toBeUndefined();
    expect(style.eyes).toBe('#a1c1f4');
  });

  it('忽略左右眼的明暗差和单色发尾，避免看不清的脸被套成预设', () => {
    const result = readPortrait(illustration(0x592a99, 0x6b5aba));
    expect(result).not.toHaveProperty('rightEye');
    expect(result).not.toHaveProperty('tips');
    expect(() => readPortrait(crop(() => null))).toThrow();
    expect(() => readPortrait(crop(() => 0xab44cf))).toThrow();
    expect(() => readPortrait(crop((_, y) => y < 48 ? 0x345179 : 0xffeee6))).toThrow();
  });

  it('两侧都要有特征才选择耳机、双角或鳍耳，避免再叠一对猫耳', () => {
    function sketch(item: string, paired = true) {
      return crop((x, y) => {
        const side = Math.min(x, 100 - x);
        if (paired || x < 50) {
          if (item === 'horns' && y < 28 && Math.abs(side - 16) < 0.4 * y) return 0xece6ff;
          if (item === 'fins' && side < 22 && Math.abs(y - 60) < 1 + side * 0.3) return 0x49c4ff;
          if (item === 'headphones') {
            if (Math.hypot(side - 13, y - 60) < 10) return 0x292337;
            if (side > 13 && side < 35 && y > 10 && y < 24) return y < 14 ? 0x36b1ec : 0x352f4b;
          }
        }
        if (side < 22 || y < 19) return 0xffffff;
        if (Math.hypot(side - 37, y - 63) < 4) return y < 62 ? 0x66352a : 0xfec765;
        if (y < 50 || side < 25) return item === 'horns' ? 0xf5eef5 : 0x8957c1;
        return 0xffeee6;
      });
    }
    for (const item of ['horns', 'fins', 'headphones']) {
      expect(readPortrait(sketch(item))).toMatchObject({ ornament: item, ears: false, eyes: '#fec765' });
      expect(readPortrait(sketch(item, false)).ornament).not.toBe(item);
    }
  });
});
