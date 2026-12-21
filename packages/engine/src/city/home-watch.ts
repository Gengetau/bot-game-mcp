import type { CityService } from './service.js';

// Home viewers do not count towards hasRealtimeWaiter. In-memory subscriptions are only kept for connections viewing the home or waiting for mail through world_wait.
type Watcher = () => void;
const homes = new WeakMap<CityService, Map<string, Set<Watcher>>>();

export function watchHome(c: CityService, residentId: string, callback: Watcher): () => void {
  let city = homes.get(c);
  if (!city) {
    city = new Map();
    homes.set(c, city);
  }
  let watchers = city.get(residentId);
  if (!watchers) {
    watchers = new Set();
    city.set(residentId, watchers);
  }
  // 同一回调重订时也要区分新旧连接。
  const notify = () => callback();
  watchers.add(notify);
  return () => {
    if (watchers.delete(notify) && watchers.size === 0) city.delete(residentId);
  };
}

/** 仅提示上层在提交后重新鉴权并比较可见投影，不向客户端传递原始事件。 */
export function invalidateHome(c: CityService, residentId: string): void {
  const watchers = homes.get(c)?.get(residentId);
  if (!watchers) return;
  for (const notify of watchers) {
    c.deferPostCommit(() => {
      if (watchers.has(notify)) notify();
    });
  }
}
