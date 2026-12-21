import { activities } from './goods.js';
import { placeNames } from './places.js';
import { word, type Lang, type Lexicon } from './words.js';

export const news: Lexicon = {
  move_in: ['入居', 'Move-ins'],
  book: ['本の交換', 'Books passed on'],
  auction: ['競売成立', 'Lots sold'],
  takeout: ['出前の配達', 'Food deliveries'],
  owner_date: ['待ち合わせ成立', 'Meetups held'],
  donation: ['公益基金への寄付', 'Donations to the community fund'],
  civic: ['地域の議案発効', 'Community proposals put into effect'],
  salon: ['公開サロン開催', 'Public salons held'],
};

export function topLine(lang: Lang, kind: 'place' | 'activity', id: string, original: string, count: number) {
  const place = kind === 'place';
  const name = word(lang, place ? placeNames : activities, id, original);
  if (lang === 'ja') return `${place ? '最多訪問先' : '人気の活動'}は${name}（延べ${count}人）です`;
  if (lang === 'en') {
    const unit = place ? 'visit' : 'participant';
    return `${place ? 'Most visited' : 'Popular activity'} • ${name} (${count} ${unit}${count === 1 ? '' : 's'})`;
  }
  return `${place ? '最多人到访' : '热门活动'}：${name}（${count} 人次）`;
}

export function newsLine(lang: Lang, kind: string, original: string, count: number) {
  const label = word(lang, news, kind, original);
  if (lang === 'ja') return `${label} ${count}件`;
  if (lang === 'en') return `${label} • ${count}`;
  return `${label} ${count} 次`;
}

export function arrival(lang: Lang, name: string) {
  if (lang === 'ja') return name + 'さんが入城手続きを終えました';
  if (lang === 'en') return name + ' completed city registration';
  return name + ' 办完了入城手续';
}
