import type { Response } from 'express';
import { CityError } from './errors.js';
import { household } from './home-group.js';
import { watchHome } from './home-watch.js';
import { homeRooms, homeSnapshot, type HomeAccess } from './owner-home.js';
import type { CityService } from './service.js';

/** 只推送失效信号。独立于居民在线判定、事件游标与活动额度。 */
export function homeStreams(c: CityService, openStreams: Set<() => void>) {
  const counts = new Map<string, number>();
  return (res: Response, authorize: () => HomeAccess, peers?: () => Map<string, HomeAccess>) => {
    const access = authorize();
    const id = access.resident?.resident_id;
    if (!id) throw new CityError('NOT_FOUND', '尚未入城。');
    const count = counts.get(id) ?? 0;
    if (count >= 2) throw new CityError('RATE_LIMITED', '这间房已有两个窗口在观看。', 'too_many_streams');
    const roster = peers?.();
    let last = JSON.stringify(roster ? homeRooms(c, access, roster) : homeSnapshot(c, access));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      for (const stop of subscriptions.values()) stop();
      openStreams.delete(close);
      const remaining = (counts.get(id) ?? 1) - 1;
      if (remaining > 0) counts.set(id, remaining);
      else counts.delete(id);
      if (!res.writableEnded) res.end();
    };
    const send = (data: string) => {
      if (closed || res.destroyed || !res.write(data)) close();
    };
    const currentAccess = () => {
      const fresh = authorize();
      if (fresh.resident?.resident_id !== id || fresh.accountId !== access.accountId || fresh.boundAtMs !== access.boundAtMs) {
        close();
        return;
      }
      return fresh;
    };
    const changed = () => {
      if (closed || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        try {
          const fresh = currentAccess();
          if (!fresh) return;
          // 私密衣物、陈设等没有改变授权视图时，连变化信号也不发送。
          const current = peers?.();
          subscribe(current);
          const next = JSON.stringify(current ? homeRooms(c, fresh, current) : homeSnapshot(c, fresh));
          if (next !== last) {
            last = next;
            send('event: dirty\ndata: {}\n\n');
          }
        } catch {
          close();
        }
      }, 150);
    };
    // One connection for the whole house, even when several residents are present.
    const subscriptions = new Map<string, () => void>();
    const subscribe = (current?: Map<string, HomeAccess>) => {
      const ids = new Set([id]);
      for (const peer of current?.values() ?? []) if (peer.resident) ids.add(peer.resident.resident_id);
      // A housemate moving out can also change the legacy single-room projection.
      const { members } = household(c, access.accountId);
      if (members.some(m => m.id === id)) for (const m of members) ids.add(m.id);
      for (const [rid, stop] of subscriptions) {
        if (!ids.has(rid)) { stop(); subscriptions.delete(rid); }
      }
      for (const rid of ids) if (!subscriptions.has(rid)) subscriptions.set(rid, watchHome(c, rid, changed));
    };
    subscribe(roster);
    let ticks = 0;
    const ping = setInterval(() => {
      try {
        if (c.now() >= access.expiresAtMs) return close();
        // 空闲连接也要回收被撤销的会话，不持续读取房间内容。
        if (++ticks % 2 === 0 && !currentAccess()) return;
        send(': ping\n\n');
      } catch {
        close();
      }
    }, 25_000);
    counts.set(id, count + 1);
    openStreams.add(close);
    res.once('close', close);
    res.once('error', close);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('X-Accel-Buffering', 'no');
    send('event: ready\ndata: {}\n\n');
  };
}
