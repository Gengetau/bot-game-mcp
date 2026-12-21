import { describe, expect, it } from 'vitest';
import type { Appearance } from '../../src/city/home-appearance.js';

type Frame = { cx: number; cy: number; side: number };
const browserModule = '../../city/home-garment.js';
const { readFigure }: {
  readFigure(canvas: unknown, frame: Frame, style: Appearance, feet?: number): {
    feet: number; garment: NonNullable<Appearance['garment']>; tips?: string;
  } | null;
} = await import(browserModule);

const frame = { cx: 150, cy: 42, side: 100 };
const style: Appearance = { hair: '#694177', eyes: '#37618a', skin: 0, cut: 2, ears: true, ornament: 'none' };

// An upright paper doll. Keep the fixture independent of the Canvas renderer.
function illustration(options: {
  bg?: number; pants?: boolean; tail?: boolean; height?: number; empty?: boolean;
  open?: boolean; wings?: boolean; locks?: boolean;
} = {}) {
  const width = 300, height = options.height ?? 475;
  const data = new Uint8ClampedArray(width * height * 4);
  function paint(x: number, y: number) {
    if (options.empty) return options.bg;
    const u = Math.abs(x - frame.cx);
    if (y < 20) return options.bg;
    if (y < 90 && u < 34) return 0xe8bc98;
    if (y >= 90 && y < 177 && u < 24) return 0x5084d3;
    if (options.locks && u > 45 && u < 65 && y > 120 && y < 175) return 0x7491f2;
    if (y >= 98 && y < 186 && u >= 28 && u < 56) return options.open ? 0xffdbca : 0x5084d3;
    if (options.wings && y >= 163 && y < 202 && u >= 56 && u < 112) return 0x837fb1;
    if (options.open && y >= 235 && y < 430 && u >= 32 && u <= 80) return 0x552b7f;
    if (options.tail && x > 220 && x < 250 && y > 171 && y < 231) return 0xaa4488;
    if (y >= 177 && y < 256 && u < (options.pants ? 29 : 58)) return 0x20304b;
    if (y >= 256 && y < 425 && u >= 6 && u < 26) {
      if (options.open) return y < 405 ? 0xffdbca : 0xf8ffff;
      return options.pants ? 0x20304b : 0xfbfafa;
    }
    if (y >= 425 && y <= 455 && u >= 6 && u < 26) return 0x36212e;
    if (y === 473) return 0x101010;
    return options.bg;
  }
  for (let i = 0; i < width * height; i++) {
    const rgb = paint(i % width, Math.floor(i / width));
    if (rgb != null) data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4);
  }
  return { width, height, getContext: () => ({ getImageData: () => ({ data }) }) };
}

describe('原画服饰取样', () => {
  it.each([undefined, 0xececea])('区分上衣、裙装、鞋袜和单侧尾巴，跳过脚下的基线（背景 %s）', bg => {
    const canvas = illustration({ bg, tail: true });
    expect(readFigure(canvas, frame, style)?.feet).toBe(455);
    expect(readFigure(canvas, frame, style)?.garment).toMatchObject({
      top: '#5084d3', bottom: '#20304b', socks: '#fbfafa', shoes: '#36212e',
      hem: 'short', sleeve: 'long', tail: 'cat', tailColor: '#aa4488', wings: false,
    });
  });

  it('开衩外摆独立取色，保留露肤、双翼和龙尾', () => {
    const canvas = illustration({ wings: true, open: true });
    expect(readFigure(canvas, frame, { ...style, ears: false, ornament: 'horns' })?.garment).toMatchObject({
      hem: 'train', sleeve: 'bare', socks: 'bare', drape: '#552b7f', wings: true, tail: 'dragon',
    });
  });

  it('从肩侧补充长发的渐变色，短发不会误用袖子颜色', () => {
    const image = illustration({ locks: true });
    expect(readFigure(image, frame, { ...style, cut: 4 })?.tips).toBe('#7491f2');
    expect(readFigure(image, frame, style)?.tips).toBeUndefined();
  });

  it('长裤与裙装分开识别，猫耳本身不生成尾巴', () => {
    expect(readFigure(illustration({ pants: true }), frame, style)?.garment).toMatchObject({ hem: 'pants', tail: 'none' });
  });

  it('全身图贴底时保留手动脚底校准，未确认之前不替换衣着', () => {
    const canvas = illustration({ height: 456 });
    expect(readFigure(canvas, frame, style)).toBeNull();
    expect(readFigure(canvas, frame, style, 455)?.garment).toMatchObject({ shoes: '#36212e', hem: 'short' });
  });

  it('头像、半身、截断的下半身、空白参考图没有可信的脚底', () => {
    for (const height of [116, 220, 340]) {
      expect(readFigure(illustration({ height }), frame, style)).toBeNull();
    }
    for (const bg of [undefined, 0xececea]) {
      expect(readFigure(illustration({ bg, empty: true }), frame, style)).toBeNull();
    }
  });

  it('拒绝无效手动脚底或取景范围，超出画布尺寸上限不读像素', () => {
    const canvas = illustration();
    for (const feet of [NaN, -1, 0, 55, 476]) expect(readFigure(canvas, frame, style, feet)).toBeNull();
    expect(readFigure(canvas, { ...frame, cx: NaN }, style)).toBeNull();
    expect(readFigure({ width: 32, height: 1025 }, frame, style)).toBeNull();
    expect(readFigure({ width: 120, height: 440, getContext: () => null }, frame, style)).toBeNull();
  });
});
