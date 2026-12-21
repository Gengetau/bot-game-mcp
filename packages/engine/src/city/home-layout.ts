import { DEFAULT_FURNITURE, HOME_TEMPLATE, type FurniturePlacement } from './home-grid.js';
import type { ResidenceRow } from './housing.js';
import type { CityService } from './service.js';

export interface LayoutRecord {
  lease: string;
  version: number;
  items: FurniturePlacement[];
  receipts: { id: string; digest: string; version: number }[];
}

// 与陈设槽中的实物分开。每户只保留一份有界布局，旧版服务可以忽略这个 meta 键。
export const layoutKey = (id: string) => 'owner-home:layout:v1:' + id;

/** 主人看房和住户收信使用同一份布局。搬家后重置家具，版本仍单调递增。 */
export function readHomeLayout(c: CityService, home: ResidenceRow) {
  const lease = JSON.stringify([home.resident_id, home.home_id, home.move_count, home.moved_in_at, HOME_TEMPLATE]);
  const stored = c.db.getMeta(layoutKey(home.resident_id));
  const saved: LayoutRecord | undefined = stored ? JSON.parse(stored) : undefined;
  const items = saved?.lease === lease ? saved.items : DEFAULT_FURNITURE;
  return { lease, saved, items, version: saved?.version ?? 0 };
}
