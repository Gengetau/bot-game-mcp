import { describe, expect, it } from 'vitest';
import { DEFAULT_FURNITURE, validateFurniture, type FurniturePlacement } from '../../src/city/home-grid.js';
import { SeededRng } from '../../src/core/rng.js';

type Layout = readonly FurniturePlacement[];

// The browser modules are type-checked separately with the DOM library.
const browserModule = '../../city/home-editor.js';
const { layoutIssue, createDraft }: {
  layoutIssue(items: unknown, locked?: Layout): string;
  createDraft(items: Layout, locked: boolean): {
    items: Layout;
    dirty: boolean;
    canUndo: boolean;
    canRedo: boolean;
    apply(next: Layout): string;
    undo(): void;
    redo(): void;
    reset(): void;
  };
} = await import(browserModule);

function compare(items: unknown, locked?: Layout) {
  let accepted = true;
  try {
    validateFurniture(items, locked);
  } catch {
    accepted = false;
  }
  const issue = layoutIssue(items, locked);
  if (accepted !== (issue === '')) {
    throw new Error(JSON.stringify({ items, locked, accepted, issue }));
  }
}

describe('主人页家具编辑器', () => {
  it('逐件逐格核对四个方向，覆盖边界、占地、旋转后的落脚点及固定位置', () => {
    for (const [id] of DEFAULT_FURNITURE) {
      const others = DEFAULT_FURNITURE.filter(([key]) => key !== id);
      for (let turn = 0; turn < 4; turn++) {
        for (let x = -1; x <= 10; x++) {
          for (let y = -1; y <= 8; y++) {
            compare([[id, x, y, turn]]);
            compare([...others, [id, x, y, turn]]);
          }
        }
      }
    }
  });

  it('和城服一起检查收纳、拥挤布局、斜角封路和无效输入', () => {
    const rng = new SeededRng('home-editor');
    for (let n = 0; n < 1000; n++) {
      const items = DEFAULT_FURNITURE.filter(() => rng.int(4)).map(([id]) => [id, rng.int(10), rng.int(8), rng.int(4)]);
      compare(items, n % 3 === 0 ? DEFAULT_FURNITURE : undefined);
    }
    const trapped = [['shelf', 2, 7, 0], ['lamp', 5, 7, 0], ['table', 4, 6, 0]];
    expect(layoutIssue(trapped)).toContain('从门口');
    for (const items of [
      trapped, [], null, {}, [null], [['lamp', 2, 1, 4]], [['sofa', 0, 0, 0, 5]], [['__proto__', 0, 0, 0]],
      [['lamp', 0, 0, 0], ['lamp', 8, 0, 0]], [['lamp', 0.5, 0, 0]], [['lamp', 0, '0', 0]],
    ]) compare(items);
  });

  it('无效移动不进入历史，重做、开新分支与还原都保留正确的待保存状态', () => {
    const draft = createDraft(DEFAULT_FURNITURE, false);
    expect(draft.dirty).toBe(false);
    expect(draft.apply([['lamp', 4, 0, 0]])).toContain('窗前');
    expect(draft.items).toEqual(DEFAULT_FURNITURE);
    expect(draft.canUndo).toBe(false);
    draft.apply([]);
    expect(draft.dirty).toBe(true);
    draft.undo();
    expect(draft.dirty).toBe(false);
    expect(draft.canRedo).toBe(true);
    draft.apply([['lamp', 4, 7, 0]]);
    draft.redo();
    expect(draft.items).toEqual([]);
    draft.undo();
    draft.apply([['lamp', 3, 6, 0]]);
    expect(draft.canRedo).toBe(false);
    draft.reset();
    expect(draft.dirty).toBe(false);
    draft.undo();
    expect(draft.items).toEqual([['lamp', 3, 6, 0]]);
    draft.apply([...DEFAULT_FURNITURE].reverse());
    expect(draft.dirty).toBe(false);
  });

  it('休息时不动原沙发或备用休息位，仍可编辑其他家具', () => {
    const sofa: FurniturePlacement = ['sofa', 2, 3, 0];
    const draft = createDraft([sofa], true);
    for (const items of [[], [['sofa', 2, 3, 1]], [['sofa', 3, 3, 0]]] as Layout[]) {
      expect(draft.apply(items)).toContain('休息');
      expect(draft.dirty).toBe(false);
    }
    expect(draft.apply([sofa, ['lamp', 5, 6, 0]])).toBe('');
    expect(draft.dirty).toBe(true);
    expect(createDraft([], true).apply([sofa])).toContain('休息');
  });
});
