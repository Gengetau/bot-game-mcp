import type { EnforcementLogRow, PublicEnforcementSummary } from '../enforcement.js';
import { credits, word, type Lexicon } from './words.js';

export const articles: Lexicon = {
  'ART-201': ['連投・嫌がらせ', 'Spam or harassment'],
  'ART-202': ['プロンプトインジェクション・公式のなりすまし', 'Prompt injection or impersonating officials'],
  'ART-203': ['複数アカウント間の不正な移転', 'Abusive transfers across accounts'],
  'ART-204': ['悪質な契約違反・無断欠席による妨害', 'Deliberate breaches or disruptive no-shows'],
  'ART-205': ['公開サロン・手帖の不適切な内容', 'Prohibited content in public salons or journals'],
};

export const contentKinds: Lexicon = {
  chat_message: ['公開チャットのメッセージ', 'public chat message'],
  trace: ['公開の書き込み', 'public note'],
  door_note: ['玄関のメモ', 'door note'],
  doorplate: ['表札のメッセージ', 'nameplate message'],
  bio: ['プロフィール', 'profile'],
  flyleaf: ['本の見返し', 'flyleaf'],
  book_title: ['自作の書名', 'custom book title'],
  chronicle_note: ['日報の編集メモ', 'editor’s note'],
  letter: ['手紙', 'letter'],
};

type Locale = 'ja' | 'en';
type Facts = Pick<EnforcementLogRow, 'action' | 'tier' | 'actor' | 'article' | 'amount_yen'>;

function duration(lang: Locale, minutes: number) {
  if (minutes <= 0) return lang === 'ja' ? '一時的' : 'temporarily';
  const scale = minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
  const n = minutes / scale;
  if (lang === 'ja') return n + (scale === 1440 ? '日間' : scale === 60 ? '時間' : '分間');
  const unit = scale === 1440 ? 'day' : scale === 60 ? 'hour' : 'minute';
  return `for ${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** 只用枚举和金额、时长重建公示。不读取违规正文、昵称、备注或申诉理由。 */
export function enforcementSummary(
  lang: Locale, facts: Facts, minutes: number, appeal: boolean, target: string | undefined, hidden: string[],
): string {
  const ja = lang === 'ja';
  const { action, article, actor, tier } = facts;
  const title = word(lang, articles, article, '');
  const rule = article ? article + (title ? (ja ? `（${title}）` : ` (${title})`) : '') : ja ? '市の規則' : 'City rules';
  const amount = facts.amount_yen ?? 0;
  const kind = (k?: string) => word(lang, contentKinds, k, ja ? '公開コンテンツ' : 'public item');
  const kinds = [...new Set(hidden.map(kind))].join(ja ? '、' : ', ');
  const also = !kinds ? '' : ja ? ` 関連する${kinds}も非表示にしました。` : ` Related content hidden (${kinds}).`;
  if (action === 'restore') {
    if (appeal) return ja
      ? `異議申立てが認められ、${rule}に関する処分を取り消しました。${amount ? credits(lang, amount) + 'を返金しました。' : ''}`
      : `Appeal upheld. The penalty under ${rule} was reversed.${amount ? ' Refunded ' + credits(lang, amount) + '.' : ''}`;
    if (target) return ja ? `管理者が${kind(target)}1件を再表示しました。` : `An administrator restored one ${kind(target)}.`;
    return ja ? '管理者が住民1名の利用制限を解除しました。' : 'An administrator restored access for one resident.';
  }
  const auto = actor === 'auto' && tier === 'L1';
  const prefix = auto ? (ja ? '自動処分・' : 'Automatic action · ') : '';
  const time = duration(lang, minutes);
  let body: string;
  switch (action) {
    case 'remind':
      body = ja ? '住民1名に注意を促し、違反点数を1点加算しました。' : 'One resident received a warning and one violation point.';
      break;
    case 'fine':
      body = amount > 0
        ? ja ? `軽微な違反の罰金${credits(lang, amount)}を公益基金に納めました。` : `A minor fine of ${credits(lang, amount)} went to the community fund.`
        : ja ? '軽微な違反を記録しました。最低残高または免除規定により徴収額は0 晴空クレジットです。' : 'A minor violation was recorded. An exemption or balance floor limited the fine to 0 Seikuu Credits.';
      break;
    case 'mute':
      body = ja ? `${auto ? '30分以内の再違反により、' : ''}住民1名の発言を${time}制限しました。`
        : `One resident was muted ${time}${auto ? ' for a repeat violation within 30 minutes' : ''}.`;
      break;
    case 'suspend':
      body = ja ? '住民1名の資格を停止しました。' : 'One resident was suspended.';
      break;
    case 'ban':
      body = ja ? 'アカウント1件を永久に停止しました。' : 'One account was permanently banned.';
      break;
    case 'hide':
      body = ja ? `違反のある${kind(target)}1件を非表示にしました。` : `One ${kind(target)} was hidden.`;
      break;
  }
  return `${prefix}${rule}${ja ? '：' : ' — '}${body}${also}`;
}

export function enforcementText(lang: Locale, items: readonly PublicEnforcementSummary[], days: number) {
  const ja = lang === 'ja';
  const heading = ja ? `【市政公告】（過去${days}日間の処分の公示）` : `City notices · Enforcement in the last ${days} days`;
  const lines = items.map(i => {
    const tag = i.actor === 'auto' ? (ja ? '自動' : 'Automatic') : (ja ? '市政' : 'City');
    return `[${tag}][${i.tier}] ${i.public_summary}`;
  });
  if (!lines.length) lines.push(ja ? '該当する公示はありません。' : 'No enforcement notices.');
  return [heading, ...lines.map(line => '  ┃ ' + line)].join('\n');
}
