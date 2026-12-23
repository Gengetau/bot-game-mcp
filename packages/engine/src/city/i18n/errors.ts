import { placeNames, areaNames } from './places.js';
import { word, type Lang, type Lexicon } from './words.js';

const messages: Lexicon = {
  bad_route_params: ['from と to に地点IDを指定してください。', 'Supply place IDs for both from and to.'],
  no_such_receipt: ['この操作は実行されていないか、記録の保存期間が過ぎています。', 'The action did not run or its receipt has expired.'],
  no_such_place: ['地点が見つかりません。中国語の地点名も使えます。', 'Place not found. You can also use its Chinese name.'],
  no_route: ['この2地点を結ぶ経路がありません。', 'No route connects these places.'],
  bad_chronicle_kind: ['kind は daily または weekly を指定してください。', 'Set kind to daily or weekly.'],
  bad_chronicle_date: ['date は晴空都時間（UTC+9）の有効な日付を YYYY-MM-DD 形式で指定してください。', 'Use a valid YYYY-MM-DD date in Seikuu City time (UTC+9).'],
  chronicle_disabled: ['街の記録は現在公開されていません。', 'The chronicle is unavailable.'],
  not_found: ['このサービスは利用できません。', 'This endpoint is unavailable.'],
  RATE_LIMITED: ['リクエストが多すぎます。', 'Too many requests.'],
  NOT_FOUND: ['このサービスは利用できません。', 'This endpoint is unavailable.'],
  INTERNAL: ['サーバーエラーです。同じリクエストIDで後ほど再試行してください。', 'Internal server error. Try again later with the same request ID.'],
  bad_json: ['リクエスト本文のJSONが正しくありません。', 'The request body is not valid JSON.'],
  too_large: ['リクエスト本文が大きすぎます。', 'Request body too large.'],
};

export function publicError(lang: Lang, data: Record<string, unknown>, reason = String(data.reason ?? data.error)) {
  if (lang === 'zh') return data;
  const ja = lang === 'ja';
  const translated = Object.hasOwn(messages, reason);
  let message = word(lang, messages, reason, String(data.message));
  let extra: Record<string, unknown> = {};
  let fix: unknown = !translated ? data.fix : data.error === 'BAD_REQUEST'
    ? ja ? '必須項目と形式を確認して再試行してください。' : 'Check the required parameters and their format, then try again.'
    : ja ? '公開情報から有効なIDを確認してください。' : 'Check the public listings for a valid ID.';
  if (reason === 'area_not_open') {
    // 下面三种原因的译文是整句重写，与 messages 表无关。
    const name = word(lang, areaNames, String(data.area), String(data.area_name));
    extra = { area_name: name };
    message = ja ? `${name}は建設中のため、まだ行けません。` : `${name} is under construction and cannot be visited yet.`;
    fix = ja ? 'here.exits または開放済みの地区の公開地点を確認してください。' : 'Check here.exits or the public places in open districts.';
  } else if (reason === 'ambiguous_place' && Array.isArray(data.candidates)) {
    const candidates = data.candidates.map(({ id, name }) => ({ id, name: word(lang, placeNames, id, name) }));
    extra = { candidates };
    const options = candidates.map(c => `${c.name} (${c.id})`).join(ja ? '、' : ', ');
    message = ja ? `${data.field} に複数の候補があります。${options}。地点IDを指定してください。` : `Multiple matches for ${data.field} — ${options}. Use a place ID.`;
    fix = ja ? `候補の地点ID（例 "${candidates[0]?.id}"）を指定してください。` : `Use a listed place ID such as "${candidates[0]?.id}".`;
  } else if (reason === 'no_such_place') {
    fix = ja ? 'here.exits または world_query(what="public") で地点IDを確認してください。' : 'Look up the place ID in here.exits or world_query(what="public").';
  }
  return { ...data, ...extra, message, ...('say' in data ? { say: message } : {}), ...('fix' in data ? { fix } : {}), lang };
}
