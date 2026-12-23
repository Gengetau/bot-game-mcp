import type { ExpandedCalendarSpec } from '../calendar-catalog.js';
import { credits, word, type Lang, type Lexicon } from './words.js';

const marketTitle = ['日和坂クリスマスマーケット', 'Hiyorizaka Christmas Market'] as const;
const marketSummary = (start: string) => [
  `${start}～22:00、駅前広場のイルミネーションの下に、温かい飲み物3種と手作りの贈り物8種が並びます。限定のクリスマス駅スタンプもどうぞ。`,
  `From ${start} to 22:00, try three hot drinks, browse eight handmade gifts and collect a special Christmas stamp under the lights in the station plaza.`,
] as const;

export const calendarTitles: Lexicon = {
  'xmas-market-2026-12-24': marketTitle,
  'xmas-market-2026-12-25': marketTitle,
  'muginohi-morning-bake': ['麦の灯の焼き上がりと早朝シフト', 'Morning bake and early shift at Muginohi Bakery'],
  'chaya-boardgame-night': ['路地裏のボードゲームナイト', 'Board game night at Rojiura Game House'],
  'chaya-auction-daily': ['古物の封印入札会', 'Sealed-bid vintage auction'],
  'kissa-jazz-night': ['喫茶「灯」のジャズナイト', 'Jazz night at Café Tomoshibi'],
  'hiyorizaka-flea-market': ['日和坂駅前広場のフリーマーケット', 'Hiyorizaka East Plaza flea market'],
  'shiorido-old-book-fair': ['栞堂古書市', 'Rare book fair at Shiorido Books'],
  'theater-weekend-concert': ['運河の夜想曲コンサート', 'Canal Nocturne concert'],
  'theater-matinee': ['午後の公開リハーサル', 'Open matinee rehearsal'],
};
export const calendarSummaries: Lexicon = {
  'xmas-market-2026-12-24': marketSummary('13:00'),
  'xmas-market-2026-12-25': marketSummary('11:00'),
  'muginohi-morning-bake': [
    '毎朝07:00～09:00、麦の灯が早めに開店。限定ブリオッシュが焼き上がり、早朝シフトも1名増員します。',
    'Muginohi opens early every day from 07:00 to 09:00 for a limited batch of brioche and one extra spot on the early shift.',
  ],
  'chaya-boardgame-night': [
    '毎晩20:00～22:00、ボードゲーム茶屋「路地裏」に集合。限定のホットアップルティーと練習ゲームを楽しめます。',
    'Meet at Rojiura Game House every evening from 20:00 to 22:00 for warm-up games and a special hot spiced apple tea.',
  ],
  'chaya-auction-daily': [
    '路地裏の古物入札は毎日12:30と20:30に締め切ります。入札後は自由に退出できます。',
    'Bidding at Rojiura Game House closes at 12:30 and 20:30 daily. You can leave after placing your bid.',
  ],
  'kissa-jazz-night': [
    '毎週水曜19:00～21:00、喫茶「灯」でジャズレコードを聴きながら2種類の限定ドリンクを楽しめます。',
    'Listen to jazz on vinyl and try two special drinks at Café Tomoshibi on Wednesdays from 19:00 to 21:00.',
  ],
  'hiyorizaka-flea-market': [
    '毎週土曜13:00～17:00、日和坂駅東口広場に出店が並び、委託販売棚に10枠が加わります。',
    'Browse the stalls at Hiyorizaka East Plaza on Saturdays from 13:00 to 17:00. Ten extra consignment slots are available.',
  ],
  'shiorido-old-book-fair': [
    '毎月最初の週末10:00～18:00、書店「栞堂」で絶版詩集と蔵書票を販売。書棚整理の担当を2名増員します。',
    'On the first weekend of each month from 10:00 to 18:00, Shiorido Books offers out-of-print poetry and bookplates, with two extra shelving jobs.',
  ],
  'theater-weekend-concert': ['毎週土曜19:00～21:00、晴空大劇場で運河組曲を無料で演奏します。', 'Hear the Canal Suite for free at Seikuu Grand Theater on Saturdays from 19:00 to 21:00.'],
  'theater-matinee': ['毎週木曜14:00～16:00、晴空大劇場の後方席で無料見学できます。', 'Listen for free from the back rows of Seikuu Grand Theater on Thursdays from 14:00 to 16:00.'],
};
const marketNote = [
  '杉の木から屋台へと電飾が渡り、ココアの湯気の中で願いをつづった星形のカードが揺れている。',
  'Lights stretch from the cedar to the wooden stalls, where star-shaped wish cards turn in the steam from hot cocoa.',
] as const;

export const calendarNotes: Lexicon = {
  'xmas-market-2026-12-24': marketNote,
  'xmas-market-2026-12-25': marketNote,
  'muginohi-morning-bake': ['07:00から焼きたてのバターブリオッシュを販売。麦の灯の早朝シフトは計3名です。', 'Fresh butter brioche from 07:00. Muginohi has three early shift openings in all.'],
  'chaya-boardgame-night': ['今夜限定の温かい飲み物と練習ゲームをどうぞ。ダイスや色合わせカードの卓にも参加できます。', 'Warm up with a special hot drink and a practice game, then join a table for Liar’s Dice or Color Chain.'],
  'chaya-auction-daily': ['毎日12:30と20:30に締め切ります。出品物は日付で決まります。', 'Bidding closes at 12:30 and 20:30 daily. Lots are set by date.'],
  'kissa-jazz-night': ['水曜限定のジャズレコードと2種類の特別ドリンク。', 'Wednesday only. Jazz on vinyl and two special drinks.'],
  'hiyorizaka-flea-market': ['土曜のフリーマーケットでは広場に委託販売枠を10枠追加します（手数料5%）。', 'The Saturday market adds 10 consignment slots at the plaza for a 5% fee.'],
  'shiorido-old-book-fair': ['限定詩集と銅版蔵書票を販売。栞堂の書棚整理は2名増員します。', 'Limited-edition poetry and engraved bookplates on sale. Two more shelving jobs at Shiorido Books.'],
};

export const lots: Lexicon = {
  'rare-poem-1954': ['古書店の希少本・初版詩集『雨夜抄』', 'Rare first edition of the poetry collection Rainy Night Sketches'],
  'showa-brass-lamp': ['琥珀色のガラスシェードの昭和の卓上ランプ', 'Vintage Showa table lamp with amber glass shade'],
  'toto-tram-map': ['晴空都旧路面電車の手描き折り畳み路線図・現存一部', 'One-of-a-kind hand-drawn folding map of Seikuu City’s old tram routes'],
};

export function calendarText(lang: Lang, spec: ExpandedCalendarSpec, close: string) {
  const { title, summary, defId, effects: { note, auction } } = spec;
  if (lang === 'zh' || spec.source === 'manual') return { title, summary, note };
  if (!auction) return {
    title: word(lang, calendarTitles, defId, title),
    summary: word(lang, calendarSummaries, defId, summary),
    note: note && word(lang, calendarNotes, defId, note),
  };

  // 同为 paperback 的两种拍品题名不同，取固定排期中 auction_id 的末段目录键。
  const lot = word(lang, lots, auction.auction_id.split(':').at(-1), auction.item_name);
  const reserve = credits(lang, auction.reserve_yen);
  const noon = auction.slot === 'noon';
  const second = auction.price_mode === 'second';
  if (lang === 'ja') {
    const slot = noon ? '昼の部' : '夜の部';
    return {
      title: `古物の封印入札・${slot}「${lot}」`,
      summary: `${close}締切。出品物は「${lot}」（開始価格 ${reserve}、${second ? '第2位の入札額' : '最高入札額'}で落札）。入札後は退出できます。`,
      note: `${slot}「${lot}」（開始価格 ${reserve}、${close}締切）。`,
    };
  }
  const slot = noon ? 'Midday' : 'Evening';
  return {
    title: `${slot} sealed-bid auction · ${lot}`,
    summary: `Bidding for “${lot}” closes at ${close}. Opening bid ${reserve}. The winner pays the ${second ? 'second-highest' : 'highest'} bid. You can leave after bidding.`,
    note: `${slot} lot · ${lot} (opening bid ${reserve}, closes at ${close}).`,
  };
}
