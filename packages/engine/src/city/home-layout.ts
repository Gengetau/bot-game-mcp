import { DEFAULT_FURNITURE, HOME_TEMPLATE, type FurniturePlacement } from './home-grid.js';
import type { ResidenceRow } from './housing.js';
import type { CityService } from './service.js';

export interface LayoutRecord {
  lease: string;
  version: number;
  items: FurniturePlacement[];
  receipts: { id: string; digest: string; version: number }[];
}

// Kept apart from the real items in decor slots. One bounded layout per home; older servers can ignore this meta key.
export const layoutKey = (id: string) => 'owner-home:layout:v1:' + id;

/** The owner's home view and the resident's inbox read the same layout. Moving resets the furniture; the version still only goes up. */
export function readHomeLayout(c: CityService, home: ResidenceRow) {
  const lease = JSON.stringify([home.resident_id, home.home_id, home.move_count, home.moved_in_at, HOME_TEMPLATE]);
  const stored = c.db.getMeta(layoutKey(home.resident_id));
  const saved: LayoutRecord | undefined = stored ? JSON.parse(stored) : undefined;
  const items = saved?.lease === lease ? saved.items : DEFAULT_FURNITURE;
  return { lease, saved, items, version: saved?.version ?? 0 };
}
