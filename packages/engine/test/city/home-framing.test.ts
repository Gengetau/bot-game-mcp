import { describe, expect, it } from 'vitest';

const browserModule = '../../city/home-framing.js';
const { framePortrait }: {
  framePortrait(canvas: unknown): { cx: number; cy: number; side: number } | null;
} = await import(browserModule);

// Keep the fixtures independent of the resident renderer and the browser's graphics backend.
function image(width: number, height: number, paint: (x: number, y: number) => number | null) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const color = paint(i % width, Math.floor(i / width));
    if (color !== null) data.set([color >> 16, (color >> 8) & 255, color & 255, 255], i * 4);
  }
  return { width, height, getContext: () => ({ getImageData: () => ({ data }) }) };
}

function portrait(width: number, height: number, cx: number, eye: number, spacing: number, bg: number | null, skin: number) {
  return image(width, height, (x, y) => {
    const u = (x - cx) / spacing;
    const v = (y - eye) / spacing;
    const pupil = Math.hypot(Math.abs(u) - .5, v);
    if (pupil < .16) return v < -.05 ? 0x30233d : 0x3463be;
    if (Math.hypot(u, v + .25) < 1.06 && v > -.45) return skin;
    if (Math.hypot(u, v + .48) < 1.55) return 0x8367a1;
    if (Math.abs(u) < 1.4 && v > .9 && v < 7) return 0x433478;
    return bg;
  });
}

describe('单人原画自动取景', () => {
  it.each([
    [256, 256, 128, 158, 65, null, 0xffe1c5],
    [490, 310, 311, 126, 44, 0xd0cccc, 0xffeee6],
    [460, 920, 188, 105, 39, null, 0xeab17f],
    [270, 250, 145, 126, 66, 0xfff7da, 0xa96f51],
  ] as const)('将 %i×%i 的双眼对准裁剪取样区', (width, height, x, y, distance, bg, skin) => {
    const frame = framePortrait(portrait(width, height, x, y, distance, bg, skin));
    if (!frame) throw new Error('未找到双眼');
    const { cx, cy, side } = frame;
    expect(Math.abs((y - cy) / side + .5 - .63)).toBeLessThan(.04);
    expect(Math.abs((x - distance / 2 - cx) / side + .5 - .37)).toBeLessThan(.05);
    expect(Math.abs((x + distance / 2 - cx) / side + .5 - .63)).toBeLessThan(.05);
  });

  it('空白、单色、条纹、孤立的一只眼都退回手调', () => {
    expect(framePortrait(image(200, 170, () => null))).toBeNull();
    expect(framePortrait(image(200, 170, () => 0xffeedc))).toBeNull();
    expect(framePortrait(image(200, 170, (_, y) => y % 40 < 10 ? 0x394672 : 0xffeedc))).toBeNull();
    expect(framePortrait(image(200, 170, (x, y) => Math.hypot(x - 87, y - 110) < 10 ? 0x33446b : 0xffeedc))).toBeNull();
  });

  it('无画布上下文或尺寸超限时不读取像素', () => {
    expect(framePortrait({ width: 96, height: 96, getContext: () => null })).toBeNull();
    expect(framePortrait({ width: 20, height: 80 })).toBeNull();
    expect(framePortrait({ width: 1025, height: 1024 })).toBeNull();
  });
});
