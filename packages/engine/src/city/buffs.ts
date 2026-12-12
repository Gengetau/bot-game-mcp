/** 正向状态只在本人视图显示；不写账、不发物品。 */
import { parseJson } from '../core/sqlite.js';
import type { CityService } from './service.js';

export type BuffKind = 'refreshed' | 'inspired';
interface Buff { until_ms: number; hinted: boolean }
interface BuffState { oneCompletion?: boolean; refreshed?: Buff; inspired?: Buff }
const HOURS: Record<BuffKind, number> = { refreshed: 6, inspired: 12 };
const kinds = ['refreshed', 'inspired'] as const;
const key = (residentId: string) => `resident_buffs:${residentId}`;
const load = (c: CityService, residentId: string): BuffState => parseJson(c.db.getMeta(key(residentId)), {});

function save(c: CityService, residentId: string, state: BuffState): void {
  c.db.setMeta(key(residentId), JSON.stringify(state));
}

function applyBuff(state: BuffState, kind: BuffKind, at: number): void {
  const current = state[kind];
  const active = current !== undefined && current.until_ms > at;
  // 有效期内续期保留提示领取状态；过期后的新一轮才可再次领取。
  state[kind] = {
    until_ms: Math.max(current?.until_ms ?? 0, at + HOURS[kind] * 3_600_000),
    hinted: active && current.hinted,
  };
}

export function noteHandDripPurchase(c: CityService, residentId: string, place: string, sku: string, at: number): void {
  // 同一 SKU 在另一店指混合咖啡，只认明确出售手冲的店。
  if (place === 'hiyorizaka:cafe' && sku === 'coffee') markRefreshed(c, residentId, at);
}

export function noteSoakComplete(c: CityService, residentId: string, at: number): void {
  markRefreshed(c, residentId, at);
}

/** 个人微事件写入的正向小状态：复用 resident_buffs，同类只刷新不叠乘，最长 12 小时，不写账本。 */
export function noteMicroBuff(c: CityService, residentId: string, kind: BuffKind, at: number): void {
  const state = load(c, residentId);
  applyBuff(state, kind, at);
  save(c, residentId, state);
}

function markRefreshed(c: CityService, residentId: string, at: number): void {
  if (!c.buffsEnabled) return;
  const state = load(c, residentId);
  applyBuff(state, 'refreshed', at);
  save(c, residentId, state);
}

/** 由活动/赴约的成功状态转换调用，在同一事务内持久化，不无限叠加。 */
export function noteBuffCompletion(c: CityService, residentId: string, at: number): void {
  if (!c.buffsEnabled) return;
  const state = load(c, residentId);
  if (state.oneCompletion) {
    delete state.oneCompletion;
    applyBuff(state, 'inspired', at);
  } else {
    state.oneCompletion = true;
  }
  save(c, residentId, state);
}

export function resetBuffCompletion(c: CityService, residentId: string): void {
  if (!c.buffsEnabled) return;
  const state = load(c, residentId);
  if (!state.oneCompletion) return;
  delete state.oneCompletion;
  save(c, residentId, state);
}

export function selfBuffs(c: CityService, residentId: string, at: number): { kind: BuffKind; until_ms: number }[] {
  if (!c.buffsEnabled && !c.microEffective) return [];
  const state = load(c, residentId);
  return kinds.flatMap((kind) => {
    const until = state[kind]?.until_ms ?? 0;
    return until > at ? [{ kind, until_ms: until }] : [];
  });
}

/** 已成功盖新章或完成手作才可消耗；仅本人收到一次文案。 */
export function useBuffHint(c: CityService, residentId: string, at: number): string | undefined {
  if (!c.buffsEnabled && !c.microEffective) return undefined;
  const state = load(c, residentId);
  const pending = kinds.map((kind) => state[kind]).filter((buff): buff is Buff =>
    buff !== undefined && buff.until_ms > at && !buff.hinted,
  );
  if (!pending.length) return undefined;
  for (const buff of pending) buff.hinted = true;
  save(c, residentId, state);
  const hint = '今天状态正好，把这点小成就记住吧。';
  c.emitTo([residentId], 'city_buff_hint', { text: hint }, at);
  return hint;
}
