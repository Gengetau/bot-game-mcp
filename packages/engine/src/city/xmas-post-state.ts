/** One winter only. The private note never goes into a trip, a public event or an action receipt. */
import type { CityResident, CityService } from './service.js';
import type { RoutePlan } from './catalog.js';
import type { Lang } from './i18n/words.js';
import { read, type Line } from './xmas-post-letters.js';

export const POST = {
  preview: Date.parse('2026-12-23T00:00:00+09:00'),
  open: Date.parse('2026-12-24T18:00:00+09:00'),
  cutoff: Date.parse('2026-12-25T23:00:00+09:00'),
  close: Date.parse('2026-12-26T04:00:00+09:00'),
  square: 'hiyorizaka:ekimae-plaza',
};
export const postTime = (at: number) => at >= POST.open && at < POST.close;
export const postActive = (c: CityService, at = c.now()) => c.params.xmasPostEnabled && postTime(at);
const prefix = 'xmas-post:2026:';
export const postKey = (id: string) => prefix + 'walk:' + id;
export const cardKey = (id: string) => prefix + 'card:' + id;
const treeKey = prefix + 'tree';
export const colors = ['amber', 'ice', 'rose', 'mint'] as const;
export interface Walk {
  letter: string;
  shop: string;
  station: string;
  first?: 0 | 1;
  delivered?: string;
  second?: 0 | 1;
  lit?: number;
  keepsake?: boolean;
  sent?: number;
}
export function walkOf(c: CityService, id: string): Walk | undefined {
  const stored = c.db.getMeta(postKey(id));
  return stored ? JSON.parse(stored) : undefined;
}
export function clearPost(c: CityService, id: string) {
  c.db.run('DELETE FROM meta WHERE key IN (?,?)', postKey(id), cardKey(id));
}

export function offerPost(c: CityService, r: CityResident, at: number) {
  if (!postActive(c, at) || r.origin === 'human' || r.trip_id || !r.place_id) return false;
  const w = walkOf(c, r.resident_id);
  return w ? !w.sent && (!w.lit || r.origin === 'external') : at < POST.cutoff;
}

/** Only the three actual journeys get a walking fallback. Preserve the usual trip, arrival,
 * capacity and presence jobs. Never adjust a price on a transit leg or a house visit. */
export function postalWalk(c: CityService, r: Pick<CityResident, 'origin'> | null | undefined,
  route: RoutePlan, at: number, trainsRunning: boolean): RoutePlan {
  if (!postActive(c, at) || !route.fareYen || r?.origin !== 'external' ||
      !('resident_id' in r) || typeof r.resident_id !== 'string') return route;
  const w = walkOf(c, r.resident_id);
  const to = route.to;
  const eligible = !w ? at < POST.cutoff && to === POST.square
    : w.second !== undefined ? !w.lit && to === POST.square
    : w.first !== undefined && !w.delivered && (to === w.shop || to === w.station);
  if (!eligible) return route;
  const available = c.db.scalar('SELECT balance-held FROM accounts WHERE account_id=?', 'acct:' + r.resident_id);
  if (trainsRunning && available >= route.fareYen) return route;
  const minutes = route.minutes * 2;
  return { ...route, minutes, fareYen: 0, legs: [{ mode: 'walk', from: route.from, to, minutes, fareYen: 0 }] };
}

const lights: Line[] = [
  ['树枝上挂着空灯座。','枝にはまだ空のソケット。','Empty sockets hang from the branches.'],
  ['低枝上亮起一点光。','低い枝にぽつりと灯がともる。','A low branch starts to glow.'],
  ['几盏灯照清了松针。','灯りに針葉の先まで見える。','Little lights pick out the pine needles.'],
  ['树腰绕起一圈光。','幹をぐるりと光が囲む。','Light wraps around the trunk.'],
  ['树梢也映进站窗里。','てっぺんまで駅の窓に映る。','The station windows catch the treetop.'],
  ['广场的影子都有了两道边。','広場の影に二重の縁ができた。','Even the shadows have double edges.'],
];
function counts(c: CityService): number[] {
  return JSON.parse(c.db.getMeta(treeKey) ?? '[0,0,0,0]');
}
export function lightIndex(w: Walk) { return w.first! * 2 + w.second!; }
export function addLight(c: CityService, w: Walk) {
  const bins = counts(c);
  bins[lightIndex(w)]++;
  c.db.setMeta(treeKey, JSON.stringify(bins));
}
export function postTree(c: CityService, at: number, lang: Lang = 'zh') {
  if (!postActive(c, at)) return {};
  const bins = counts(c);
  const count = bins.reduce((n, v) => n + v, 0);
  const stage = [1, 3, 6, 10, 16].filter(n => count >= n).length;
  const palette = Object.fromEntries(colors.flatMap((color, i) => bins[i] ? [[color, bins[i]]] : []));
  return { xmas_tree: { count, stage, description: read(lights[stage], lang), colors: palette } };
}
export function squarePost(c: CityService, id: string, at: number) {
  if (id !== POST.square || !c.params.xmasPostEnabled) return {};
  if (at >= POST.preview && at < POST.open) return { xmas_notice: '平安夜的最后一班邮差，傍晚六点出发。' };
  return postTree(c, at);
}
