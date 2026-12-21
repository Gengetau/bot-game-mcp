import { describe, expect, it } from 'vitest';
import { DEFAULT_FURNITURE, homeActivityTarget, validateFurniture } from '../../src/city/home-grid.js';

describe('灯下公寓的家具布局', () => {
  it('模板可用，返回独立的布局，家具也可全部收纳', () => {
    const items = validateFurniture(DEFAULT_FURNITURE);
    expect(items).toEqual(DEFAULT_FURNITURE);
    expect(items[0]).not.toBe(DEFAULT_FURNITURE[0]);
    expect(validateFurniture([])).toEqual([]);
    expect(homeActivityTarget([], 'home:rest')).toEqual({ pose: 'rest', cell: [8, 5] });
    expect(homeActivityTarget(items, 'home:window')).toEqual({ pose: 'window', cell: [4, 0] });
    expect(homeActivityTarget(items, null)).toBeNull();
    expect(homeActivityTarget(items, 'other')).toBeNull();
  });

  it('拒绝非数组、越权增配、原型属性、非整数和多余字段', () => {
    for (const raw of [
      null, {}, ['lamp'], [...DEFAULT_FURNITURE, ['lamp', 1, 1, 0]], [['lamp', 0, 0, 0], ['lamp', 1, 1, 0]],
      [['chair', 1, 1, 0]], [['__proto__', 1, 1, 0]], [['toString', 1, 1, 0]], [['lamp', false, 1, 0]],
      [['lamp', 1, '2', 0]], [['lamp', 1, 0.5, 0]], [['lamp', NaN, 1, 0]], [['lamp', 0, 0, -1]],
      [['lamp', 0, 0, 4]], [['lamp', 0, 0, 0.5]], [['lamp', 0, 0, 0, {}]],
    ]) {
      expect(() => validateFurniture(raw)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
    }
  });

  it('旋转改变占地，整个家具都必须在房间内且不得重叠', () => {
    const vertical = ['sofa', 9, 1, 1];
    expect(validateFurniture([vertical])).toEqual([vertical]);
    expect(() => validateFurniture([['sofa', 9, 1, 0]])).toThrow(expect.objectContaining({ reason: 'furniture_bounds' }));
    expect(() => validateFurniture([vertical, ['lamp', 9, 2, 0]])).toThrow(
      expect.objectContaining({ reason: 'furniture_overlap', data: { cell: [9, 2] } }),
    );
  });

  it('门口、窗前、备用休息点和家具落脚点必须在屋内且没有遮挡', () => {
    for (const items of [
      [['lamp', 4, 7, 0]], [['shelf', 3, 0, 0]], [['table', 7, 5, 0]],
      [['closet', 0, 0, 0]], [['sofa', 2, 7, 0]], [['sofa', 2, 3, 0], ['lamp', 2, 4, 0]],
      [['closet', 1, 2, 1], ['lamp', 2, 1, 0]],
    ]) {
      expect(() => validateFurniture(items)).toThrow(
        expect.objectContaining({ code: 'PRECONDITION_FAILED', reason: 'furniture_blocked' }),
      );
    }
  });

  it('门口只剩斜向通道时不能走出，窗前也不能围死', () => {
    for (const items of [
      [['shelf', 2, 7, 0], ['lamp', 5, 7, 0], ['table', 4, 6, 0]],
      [['shelf', 2, 0, 0], ['lamp', 5, 0, 0], ['table', 4, 1, 0]],
    ]) {
      expect(() => validateFurniture(items)).toThrow(expect.objectContaining({ reason: 'furniture_unreachable' }));
    }
  });

  it.each([
    [0, [2, 4], [2, 3]],
    [1, [1, 3], [2, 3]],
    [2, [3, 2], [3, 3]],
    [3, [3, 4], [2, 4]],
  ])('沙发旋转 %i 次后座位和落脚点一起变化', (turns, cell, seat) => {
    const sofa = ['sofa', 2, 3, turns];
    expect(homeActivityTarget(validateFurniture([sofa]), 'home:rest')).toEqual({ pose: 'sit', cell, seat });
    expect(() => validateFurniture([sofa, ['lamp', ...cell, 0]])).toThrow(
      expect.objectContaining({ reason: 'furniture_blocked', data: { cell } }),
    );
  });

  it('休息时不准移动、旋转、收纳或增摆沙发，仍能整理其他家具', () => {
    const current = validateFurniture([['sofa', 1, 2, 0]]);
    for (const next of [[], [['sofa', 1, 1, 0]], [['sofa', 1, 2, 2]]]) {
      expect(() => validateFurniture(next, current)).toThrow(expect.objectContaining({ reason: 'furniture_occupied' }));
    }
    expect(() => validateFurniture(current, [])).toThrow(expect.objectContaining({ reason: 'furniture_occupied' }));
    const edited = [['lamp', 9, 7, 0], ...current];
    expect(validateFurniture(edited, current)).toEqual(edited);
    expect(validateFurniture([], [])).toEqual([]);
  });
});
