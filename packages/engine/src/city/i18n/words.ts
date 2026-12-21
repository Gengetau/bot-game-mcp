/** 只在指定公开 HTTP 投影传入语言。未指定、重复参数和未知值均走原文。 */
export type Lang = 'zh' | 'ja' | 'en';
export type Pair = readonly [ja: string, en: string];
export type Lexicon = Readonly<Record<string, Pair>>;

export function language(value: unknown): Lang {
  return value === 'ja' || value === 'en' ? value : 'zh';
}

export function word(lang: Lang, table: Lexicon, id: string | undefined, original: string): string {
  if (lang === 'zh' || !id || !Object.hasOwn(table, id)) return original;
  return table[id]?.[lang === 'ja' ? 0 : 1] || original;
}

export function credits(lang: 'ja' | 'en', amount: number): string {
  return amount.toLocaleString('en-US') + (lang === 'ja' ? ' 晴空クレジット' : ' Seikuu Credits');
}
