/**
 * docs/city/mappings.json 是给内核侧读的权威副本；这里保证它和引擎里的常量逐字一致。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GIFT_ITEM_TYPES, ITEM_TYPES } from '../../src/city/catalog.js';
import { MAPPINGS, engineTypeOf, ingredientIdOf, kernelEffectOf, kernelItemOf } from '../../src/city/mappings.js';

const file = new URL('../../../../docs/city/mappings.json', import.meta.url);

describe('docs/city/mappings.json', () => {
  const text = readFileSync(file, 'utf8');

  it('和 MAPPINGS 常量完全一致', () => {
    expect(JSON.parse(text)).toEqual(MAPPINGS);
  });

  it('是两空格缩进、带结尾换行的格式化 JSON', () => {
    expect(text).toBe(`${JSON.stringify(MAPPINGS, null, 2)}\n`);
  });

  it('每个 engine_type 都在 ITEM_TYPES 里', () => {
    const known = new Set(ITEM_TYPES.map((i) => i.type));
    const mappings = JSON.parse(text) as typeof MAPPINGS;
    for (const m of mappings.items) expect(known.has(m.engine_type), m.engine_type).toBe(true);
    for (const e of mappings.effects) if (e.engine_type !== undefined) expect(known.has(e.engine_type), e.engine_type).toBe(true);
  });

  it('每种引擎物品类型最多一行；双向的行里每种内核资源最多一行；edible 和目录一致', () => {
    const types = MAPPINGS.items.map((m) => m.engine_type);
    expect(new Set(types).size).toBe(types.length);
    const both = MAPPINGS.items.filter((m) => m.direction === undefined).map((m) => `${m.kernel.kind}/${m.kernel.item}`);
    expect(new Set(both).size).toBe(both.length);
    for (const m of MAPPINGS.items) expect(m.edible, m.engine_type).toBe(ITEM_TYPES.find((i) => i.type === m.engine_type)!.kind !== 'thing');
    const effects = MAPPINGS.effects.map((e) => `${e.engine_kind}/${e.engine_type ?? ''}`);
    expect(new Set(effects).size).toBe(effects.length);
  });

  it('engineTypeOf / kernelItemOf 往返不丢信息', () => {
    for (const m of MAPPINGS.items) {
      // 回家方向：每种引擎物品类型只对到一种内核资源
      expect(kernelItemOf(m.engine_type)).toEqual(m.kernel);
      // 出门方向：只有双向的行参与；「只回家」的行不让内核的大类变成城里的某个具体品种
      if (m.direction === undefined) expect(engineTypeOf(m.kernel)).toBe(m.engine_type);
    }
    expect(engineTypeOf({ kind: 'food', item: 'bread' })).toBeNull();
    expect(engineTypeOf({ kind: 'food', item: 'coffee' })).toBeNull();
    expect(engineTypeOf({ kind: 'food', item: 'bottled_tea' })).toBe('green_tea');
    expect(kernelItemOf('coffee_beans')).toEqual({ kind: 'food', item: 'coffee' });
    // 一杯现点的咖啡不是内核的那包咖啡
    expect(kernelItemOf('coffee')).toBeNull();
    expect(engineTypeOf({ kind: 'food', item: 'no-such' })).toBeNull();
    expect(kernelItemOf('no-such')).toBeNull();
  });

  it('v5 食材、v6 外卖菜品（kind=dish）、v7 主人礼物（kind=gift）与 v8 预约餐厅菜单映射及 ingredientIdOf', () => {
    expect(MAPPINGS.version).toBe(8);
    const rawIngredients = [
      'rice', 'egg', 'pork', 'chicken', 'beef', 'fish', 'potato', 'carrot',
      'onion', 'cabbage', 'tofu', 'miso', 'curry_roux', 'flour', 'pasta',
      'noodle', 'milk', 'cheese', 'butter', 'pumpkin', 'bitter_melon', 'natto',
      'green_pepper',
    ];
    const dailyIngredients = [
      'bread', 'fruit', 'pudding_cup', 'chocolate', 'chips', 'black_tea', 'cola', 'melon_soda',
    ];
    const takeoutDishes = [
      'takeout_ramen', 'takeout_ramen_set', 'takeout_gyoza',
      'bento_grilled_fish', 'bento_karaage', 'bento_hamburg',
    ];
    const edibleGifts = new Set(['gift_macaron_box', 'gift_whole_cake']);
    expect(rawIngredients).toHaveLength(23);
    expect(dailyIngredients).toHaveLength(8);
    expect(takeoutDishes).toHaveLength(6);
    expect(GIFT_ITEM_TYPES).toHaveLength(8);

    for (const id of [...rawIngredients, ...dailyIngredients]) {
      const row = MAPPINGS.items.find((m) => m.engine_type === id);
      expect(row, `缺少 v5 映射 ${id}`).toBeDefined();
      expect(row).toMatchObject({
        kernel: { kind: 'ingredient', item: id },
        engine_type: id,
        stack: true,
        direction: 'home',
      });
      expect(kernelItemOf(id)).toEqual({ kind: 'ingredient', item: id });
      expect(engineTypeOf({ kind: 'ingredient', item: id })).toBeNull();
      expect(ingredientIdOf(id)).toBe(id);
    }

    for (const id of takeoutDishes) {
      const row = MAPPINGS.items.find((m) => m.engine_type === id);
      expect(row, `缺少 v6 外卖映射 ${id}`).toBeDefined();
      expect(row).toMatchObject({
        kernel: { kind: 'dish', item: id },
        engine_type: id,
        stack: true,
        edible: true,
        direction: 'home',
      });
      expect(kernelItemOf(id)).toEqual({ kind: 'dish', item: id });
      expect(engineTypeOf({ kind: 'dish', item: id })).toBeNull();
      expect(ingredientIdOf(id)).toBeNull();
    }

    for (const id of GIFT_ITEM_TYPES) {
      const row = MAPPINGS.items.find((m) => m.engine_type === id);
      const edible = edibleGifts.has(id);
      expect(row, `缺少 v7 礼物映射 ${id}`).toBeDefined();
      expect(row).toMatchObject({
        kernel: { kind: 'gift', item: id },
        engine_type: id,
        stack: true,
        edible,
        direction: 'home',
      });
      expect(kernelItemOf(id)).toEqual({ kind: 'gift', item: id });
      expect(engineTypeOf({ kind: 'gift', item: id })).toBeNull();
      expect(ingredientIdOf(id)).toBeNull();
      expect(kernelEffectOf('ate', id)).toBe(edible ? 'snack' : null);
    }

    // 兼容既有 kind='food' 的基础食材映射
    expect(ingredientIdOf('cookie')).toBe('cookie');
    expect(ingredientIdOf('onigiri')).toBe('onigiri');
    expect(ingredientIdOf('coffee_beans')).toBe('coffee');
    expect(ingredientIdOf('melon_pan')).toBe('bread');
    expect(ingredientIdOf('cream_bun')).toBe('bread');

    // 非食材返回 null
    for (const nonIng of ['green_tea', 'cheesecake', 'umbrella', 'apparel_bundle', 'coffee', 'paperback', 'no-such']) {
      expect(ingredientIdOf(nonIng), nonIng).toBeNull();
    }
  });
});
