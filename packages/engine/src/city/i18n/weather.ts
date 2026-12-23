import type { CityEvent } from '../weather.js';
import { areaNames } from './places.js';
import { word, type Lang, type Lexicon } from './words.js';

type WeatherText = readonly [zh: string, ja: string, en: string];
const conditions = {
  clear: ['晴', '晴れ', 'Clear'],
  fair: ['大致晴朗', 'おおむね晴れ', 'Mostly clear'],
  partlyCloudy: ['多云间晴', '曇り時々晴れ', 'Partly cloudy'],
  overcast: ['阴', '曇り', 'Overcast'],
  fog: ['有雾', '霧', 'Fog'],
  drizzle: ['毛毛雨', '霧雨', 'Drizzle'],
  heavyRain: ['大雨', '大雨', 'Heavy rain'],
  rain: ['下雨', '雨', 'Rain'],
  snow: ['下雪', '雪', 'Snow'],
  showers: ['阵雨', 'にわか雨', 'Showers'],
  snowShowers: ['阵雪', 'にわか雪', 'Snow showers'],
  thunder: ['雷雨', '雷雨', 'Thunderstorms'],
  cloudy: ['多云', '雲が多い', 'Cloudy'],
  pleasant: ['晴朗舒适', '穏やかな晴れ', 'Clear and pleasant'],
  rainy: ['多阴雨', '曇りがちで雨', 'Mostly rainy'],
  scattered: ['局地短阵雨', '局地的なにわか雨', 'Scattered showers'],
  wintry: ['冬日有雪', '冬の雪', 'Wintry with snow'],
  cool: ['多云微凉', '曇りでやや肌寒い', 'Cloudy and cool'],
} satisfies Record<string, WeatherText>;

export function condition(lang: Lang, id: keyof typeof conditions): string {
  const labels = conditions[id];
  return labels[lang === 'ja' ? 1 : lang === 'en' ? 2 : 0] || labels[0];
}

export const eventTitles: Lexicon = {
  riverbank_evening: ['浮光川の河岸の夕暮れ', 'Evening on the Fukogawa Riverbank'],
  harbor_breeze: ['雲港の潮風', 'Sea breeze in Kumominato'],
  'region:cloud-sunset': ['雲港の夕焼け観察会', 'Sunset watch in Kumominato'],
  'region:shiorido-bag': ['雨の夜の栞堂古本福袋', 'Rainy night book bags at Shiorido Books'],
  'region:hiyori-tasting': ['日和坂の夕方の試食屋台', 'Evening tasting stall in Hiyorizaka'],
};
export const eventBodies: Lexicon = {
  riverbank_evening: [
    '今夕は晴れ。浮光川の堤防から遠くの橋と夕焼けが見えます。日が暮れる18:30まで、河岸を散歩したり、座って川を眺めたりする人がいます。',
    'The sky is clear this evening. You can see the distant bridge and sunset from the embankment. People stroll or sit by the river until nightfall at 18:30.',
  ],
  harbor_breeze: [
    '雲港の桟橋に爽やかな海風が吹いています。港の空は晴れ渡り、堤防沿いの散歩にぴったりです。',
    'A fresh sea breeze blows across the docks at Kumominato. Clear skies make this a fine day for a walk along the harbor wall.',
  ],
  'region:cloud-sunset': ['南テラスから海の方へ。スタッフが観察用の場所を確保しています。', 'Look out to sea from the south terrace. Staff have set aside a viewing area.'],
  'region:shiorido-bag': ['栞堂に暖かな明かりがともり、レジの横に本の入った袋が並びました。', 'A warm light glows at Shiorido Books. A few bags of books sit beside the counter.'],
  'region:hiyori-tasting': ['夕市の屋台に試食用の小皿が並びます。雨の日は駅に移ります。', 'Sample plates are out at the evening market stall. In wet weather, head to the station.'],
};

// 老快照中同一事件编号的特殊阵雨只有正文可区分。与写入端共用该变体，译文仍按事件编号选取。
export const ARCADE_SHOWER = '棱光街一带正落阵雨，沿街骑楼和书屋屋檐下可以避雨。';
export const RAIN_EXIT = '里面的访客会被引导到车站。';
export function eventText(lang: Lang, e: CityEvent, degraded: boolean) {
  if (lang === 'zh') return e;
  const ja = lang === 'ja';
  if (e.kind === 'rain_started') {
    const area = word(lang, areaNames, e.area, '');
    if (!area) return e;
    const title = ja ? `${area}で雨が降り始めました` : `Rain in ${area}`;
    const body = e.body === ARCADE_SHOWER
      ? ja ? '稜光街ににわか雨です。アーケードや書店の軒下で雨宿りできます。'
        : 'Showers in Ryokogai. Take shelter under the arcades or the bookshop awnings.'
      : ja ? `${area}で雨が降り始めました。屋外では雨に濡れます。浮光川の河岸など、雨天時に閉まる場所にはしばらく入れません。`
        : `It has started raining in ${area}. Expect to get wet outdoors. Sites that close in the rain, including the Fukogawa Riverbank, are temporarily off limits.`;
    const exit = e.body.endsWith(RAIN_EXIT)
      ? ja ? '中にいる方は駅までご案内します。' : ' Visitors inside will be guided to the station.'
      : '';
    return { ...e, title, body: body + exit };
  }
  const body = word(lang, eventBodies, e.kind, '');
  const suffix = degraded ? (ja ? ' 天候の変化により内容を一部短縮します。' : ' A shorter program will run due to the change in weather.') : '';
  return { ...e, title: word(lang, eventTitles, e.kind, e.title), body: body ? body + suffix : e.body };
}
