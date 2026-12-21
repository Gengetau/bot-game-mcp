import { cityBadRequest, cityPrecondition } from './errors.js';

export const HOME_TEMPLATE = 'tomoshibi.v1';
const WIDTH = 10;
const HEIGHT = 8;
type Cell = readonly [x: number, y: number];
const DOOR: Cell = [4, 7];
const WINDOW: Cell = [4, 0];
const REST: Cell = [8, 5];

type FurnitureId = 'sofa' | 'closet' | 'table' | 'shelf' | 'lamp';
export type FurniturePlacement = [id: FurnitureId, x: number, y: number, rotation: number];
const catalog: Record<FurnitureId, { width: number; height: number; approach?: Cell }> = {
  sofa: { width: 2, height: 1, approach: [0, 1] },
  closet: { width: 1, height: 2, approach: [-1, 0] },
  table: { width: 2, height: 1 },
  shelf: { width: 2, height: 1 },
  lamp: { width: 1, height: 1 },
};

export const DEFAULT_FURNITURE: readonly FurniturePlacement[] = [
  ['sofa', 1, 2, 0],
  ['closet', 8, 1, 0],
  ['table', 5, 3, 0],
  ['shelf', 1, 0, 0],
  ['lamp', 7, 6, 0],
];

// 左上角为原点。占地、坐点和家具外的落脚点随同一包围盒顺时针旋转。
function roomCell([id, x, y, turns]: FurniturePlacement, [u, v]: Cell): Cell {
  let { width, height } = catalog[id];
  for (let i = 0; i < turns; i++) {
    [u, v] = [height - 1 - v, u];
    [width, height] = [height, width];
  }
  return [x + u, y + v];
}

const inside = ([x, y]: Cell) => x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
const index = ([x, y]: Cell) => y * WIDTH + x;

function checkAccess(occupied: Set<number>, targets: Cell[]): void {
  for (const cell of targets) {
    if (!inside(cell) || occupied.has(index(cell))) {
      throw cityPrecondition('请留出门口、窗前、休息位和家具前的落脚点。', 'furniture_blocked', { cell });
    }
  }
  const seen = new Set([index(DOOR)]);
  const queue = [DOOR];
  for (const [x, y] of queue) {
    const neighbors: Cell[] = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
    for (const cell of neighbors) {
      if (!inside(cell) || occupied.has(index(cell)) || seen.has(index(cell))) continue;
      seen.add(index(cell));
      queue.push(cell);
    }
  }
  const blocked = targets.find((cell) => !seen.has(index(cell)));
  if (blocked) throw cityPrecondition('请留出一条从门口走到每个使用点的路。', 'furniture_unreachable', { cell: blocked });
}

/** 只接受模板中已有的家具，省略即收纳。休息时传入当前布局，保留原座位或原备用位。 */
export function validateFurniture(raw: unknown, locked?: readonly FurniturePlacement[]): FurniturePlacement[] {
  if (!Array.isArray(raw) || raw.length > Object.keys(catalog).length) {
    throw cityBadRequest('布局应为最多五件家具的数组。', 'furniture_shape');
  }
  const items: FurniturePlacement[] = [];
  const occupied = new Set<number>();
  const targets: Cell[] = [DOOR, WINDOW, REST];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 4) {
      throw cityBadRequest('每件家具须提供编号、横坐标、纵坐标和朝向。', 'furniture_shape');
    }
    const [id, x, y, turns] = entry;
    if (typeof id !== 'string' || !Object.hasOwn(catalog, id) || items.some(([key]) => key === id)) {
      throw cityBadRequest('只能使用房间配发的家具，每件限摆一次。', 'furniture_inventory');
    }
    if (![x, y, turns].every(Number.isSafeInteger) || turns < 0 || turns > 3) {
      throw cityBadRequest('坐标须为整数，朝向须为 0 至 3 的整数。', 'furniture_shape');
    }
    const item: FurniturePlacement = [id as FurnitureId, x, y, turns];
    const { width, height, approach } = catalog[item[0]];
    for (let u = 0; u < width; u++) {
      for (let v = 0; v < height; v++) {
        const cell = roomCell(item, [u, v]);
        if (!inside(cell)) throw cityPrecondition('家具超出了房间边界。', 'furniture_bounds', { cell });
        if (occupied.has(index(cell))) throw cityPrecondition('两件家具占用了同一格。', 'furniture_overlap', { cell });
        occupied.add(index(cell));
      }
    }
    if (approach) targets.push(roomCell(item, approach));
    items.push(item);
  }
  checkAccess(occupied, targets);
  if (locked) {
    const before = locked.find(([id]) => id === 'sofa');
    const after = items.find(([id]) => id === 'sofa');
    if (before?.[1] !== after?.[1] || before?.[2] !== after?.[2] || before?.[3] !== after?.[3]) {
      throw cityPrecondition('等住户休息结束再调整沙发吧。', 'furniture_occupied');
    }
  }
  return items;
}

/** 根据已校验布局投影活动。cell 是可步行的目标，seat 是坐下后使用的家具格。 */
export function homeActivityTarget(items: readonly FurniturePlacement[], activity: string | null | undefined) {
  if (activity === 'home:window') return { pose: 'window', cell: WINDOW } as const;
  if (activity !== 'home:rest') return null;
  const sofa = items.find(([id]) => id === 'sofa');
  if (!sofa) return { pose: 'rest', cell: REST } as const;
  return { pose: 'sit', cell: roomCell(sofa, catalog.sofa.approach!), seat: roomCell(sofa, [0, 0]) } as const;
}
