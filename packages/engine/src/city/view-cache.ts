import type { CityService } from './service.js';

// Nested projections share one read-only snapshot. Never carry database reads across
// calls (even within one tick or on an exception), or cache the resident projection.
const scopes = new WeakMap<CityService, { now: number; values: Map<string, unknown> }>();

export function withViewCache<T>(c: CityService, read: () => T): T {
  if (scopes.has(c)) return read();
  scopes.set(c, { now: c.now(), values: new Map() });
  try { return read(); }
  finally { scopes.delete(c); }
}

export function viewNow(c: CityService) {
  return scopes.get(c)?.now ?? c.now();
}

export function viewValue<T>(c: CityService, key: string, read: () => T): T {
  const values = scopes.get(c)?.values;
  if (!values) return read();
  if (values.has(key)) return values.get(key) as T;
  const value = read();
  values.set(key, value);
  return value;
}
