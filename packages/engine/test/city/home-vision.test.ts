import { describe, expect, it } from 'vitest';

// Keep this test independent of a DOM, native canvas libraries and the avatar renderer.
const browserModule = '../../city/home-vision.js';
const { suggestAppearance }: {
  suggestAppearance(canvas: unknown): { hair: string; eyes: string; cut: number; ears: boolean; skin: number };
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
