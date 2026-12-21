import type { Place } from '../catalog.js';
import { apparel } from './apparel.js';
import { goods } from './goods.js';
import { word, type Lang } from './words.js';

export function cityName(lang: Lang, original: string) {
  return lang === 'en' ? 'Seikuu City' : original;
}

export function goodName(lang: Lang, place: string, sku: string, original: string): string {
  if (lang === 'zh') return original;
  if (sku.startsWith('apparel:')) return word(lang, apparel, sku, original);
  // 咖啡、曲奇等共用 SKU 的店铺可能有各自的品名。
  return word(lang, goods, `${place}/${sku}`, word(lang, goods, sku, original));
}

export function hours(lang: Lang, p: Place, original: string): string {
  if (lang === 'zh') return original;
  const windows = p.hourWindows?.length ? p.hourWindows : p.hours ? [p.hours] : [];
  const sep = lang === 'ja' ? '、' : ', ';
  const base = windows.map(w => `${w.open}–${w.close}`).join(sep) || (lang === 'ja' ? '終日' : '24 hours');
  const weekdays = lang === 'ja'
    ? ['日曜', '月曜', '火曜', '水曜', '木曜', '金曜', '土曜']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const closed = p.closedWeekdays?.map(d => weekdays[d]).filter(Boolean).join(sep);
  if (!closed) return base;
  return lang === 'ja' ? `${base}（${closed}定休）` : `${base} (closed ${closed})`;
}
