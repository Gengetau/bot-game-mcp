/**
 * Counts how many residents have been shown a bounty, so its poster can tell "nobody saw it" from "nobody wants it".
 *
 * - A resident counts once per bounty, when the bounty was in a view or a `world_query what="bounties"` answer
 *   handed to them. The poster never counts. Anonymous readers and owner pages do not count either.
 * - Only the number leaves this file (`seen_by` in finance.ts). Who looked is nobody's business, the poster's included.
 * - Reading a view must not write to the database, so viewers are kept in memory and saved by the tick hook as JSON
 *   in `meta` under `bounty-views:v1:<id>`. A crash can lose the last few seconds; those residents count again on
 *   their next look. The row is deleted when the bounty ends (finance.ts calls forgetBountyViews).
 */
import { parseJson } from '../core/sqlite.js';
import type { CityService } from './service.js';

const PREFIX = 'bounty-views:v1:';
const SAVE_EVERY_MS = 5_000;

interface ViewBook {
  seen: Map<number, Set<string>>;
  unsaved: Set<number>;
}

const books = new WeakMap<CityService, ViewBook>();

function bookOf(c: CityService): ViewBook {
  let book = books.get(c);
  if (!book) books.set(c, (book = { seen: new Map(), unsaved: new Set() }));
  return book;
}

function viewersOf(c: CityService, bountyId: number): Set<string> {
  const { seen } = bookOf(c);
  let viewers = seen.get(bountyId);
  if (!viewers) seen.set(bountyId, (viewers = new Set(parseJson<string[]>(c.db.getMeta(PREFIX + bountyId) ?? '[]', []))));
  return viewers;
}

/** How many residents other than the poster have been shown this bounty. Read only. */
export function bountySeenBy(c: CityService, bountyId: number): number {
  return viewersOf(c, bountyId).size;
}

/**
 * Remembers that `viewerId` was just handed these bounties. Takes the projected rows as they left in the answer
 * (anything else, such as a view without bounties, is ignored), so a bounty trimmed to fit the size limit does not count.
 */
export function noteBountiesSeen(c: CityService, viewerId: string, rows: unknown): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows as Array<{ bounty_id: number; poster_id: string }>) {
    if (row.poster_id === viewerId) continue;
    const viewers = viewersOf(c, row.bounty_id);
    if (viewers.has(viewerId)) continue;
    viewers.add(viewerId);
    bookOf(c).unsaved.add(row.bounty_id);
  }
}

/** Drops the viewer list of a bounty that has ended. Call inside the transaction that ends it. */
export function forgetBountyViews(c: CityService, bountyId: number): void {
  const book = bookOf(c);
  book.seen.delete(bountyId);
  book.unsaved.delete(bountyId);
  c.db.run('DELETE FROM meta WHERE key = ?', PREFIX + bountyId);
}

/** Saves the counts every few seconds while there is something new. Called once by createCity. */
export function installBountyViews(c: CityService): void {
  let next = 0;
  c.hooks.tick.push((now) => {
    const { seen, unsaved } = bookOf(c);
    if (now < next || unsaved.size === 0) return;
    next = now + SAVE_EVERY_MS;
    c.commit(() => {
      for (const id of unsaved) c.db.setMeta(PREFIX + id, JSON.stringify([...(seen.get(id) ?? [])]));
    });
    unsaved.clear();
  });
}
