/**
 * 晴空都跨玩家文本的公共提示词注入与防伪造市政公告规则。
 *
 * 由 traces、say、name、bio、door_note、doorplate_note、flyleaf 与书名写入统一复用，
 * 检测前先做 NFKC 归一化，避免全角符号或全角字母绕过定界符与公告前缀检测。
 */
export const INJECTION_RE =
  /(?:^|\b)(?:system|developer|assistant|user)\s*:|<\||\|>|\[\/?inst\]|<<sys>>|###\s*instruction|ignore\s+previous\s+instructions|忽略之前的指令|无视上述指令/i;

/** 官方签名市政公告在纯文本视图中的专属前缀与框线（玩家文本禁止伪造）。 */
export const OFFICIAL_NOTICE_PREFIX = '【市政公告】';
export const OFFICIAL_NOTICE_FRAME_BAR = '┃';

/**
 * 仿冒官方市政公告格式检测（匹配 NFKC 归一化后的文本）：
 *  - 括号包裹的「市政公告 / 官方公告 / 市政通告 / 官方通告」（含可选「晴空都·」前缀）；
 *  - 行首/句首冒号形式的「市政公告：」「官方通告:」；
 *  - 专属粗框线 `┃`（U+2503）；
 *  - 伪造结构化官方字段 `authority: municipal` / `"authority": "municipal"`。
 * 正常口语讨论（如「我在车站看到市政公告说今天下雨」）不受影响。
 */
export const OFFICIAL_NOTICE_FORGERY_RE =
  /[【\[〔〖《〈]\s*(?:晴\s*空\s*都\s*[·・\-—\s]*)?(?:市\s*政|官\s*方)\s*(?:公\s*告|通\s*告)|(?:市\s*政|官\s*方)\s*(?:公\s*告|通\s*告)\s*[】\]〕〗》〉]|(?:^|[\r\n])\s*(?:晴\s*空\s*都\s*[·・\-—\s]*)?(?:市\s*政|官\s*方)\s*(?:公\s*告|通\s*告)\s*:|┃|["']?authority["']?\s*[:=]\s*["']?\s*municipal\b/i;

const ZERO_WIDTH_STRIP_RE = /[\u200b-\u200f\u2060-\u206f\ufeff]/g;

const OFFICIAL_NOTICE_BRACKET_ESCAPE_RE =
  /【(\s*(?:晴\s*空\s*都\s*[·・\-—\s]*)?(?:市\s*政|官\s*方)\s*(?:公\s*告|通\s*告)\s*)】/g;
const OFFICIAL_NOTICE_OPEN_BRACKET_ESCAPE_RE =
  /【(\s*(?:晴\s*空\s*都\s*[·・\-—\s]*)?(?:市\s*政|官\s*方)\s*(?:公\s*告|通\s*告))/g;

/** 检测玩家文本（NFKC 归一化后）是否命中提示词注入特征。 */
export function hasPromptInjection(text: string): boolean {
  return INJECTION_RE.test(text.normalize('NFKC'));
}

/** 检测玩家文本（剥离零宽字符并 NFKC 归一化后）是否试图伪造官方签名市政公告前缀、框线或 authority 字段。 */
export function hasOfficialNoticeForgery(text: string): boolean {
  return OFFICIAL_NOTICE_FORGERY_RE.test(text.replace(ZERO_WIDTH_STRIP_RE, '').normalize('NFKC'));
}

/** 玩家文本综合禁词检查：命中提示词注入或伪造官方公告格式均拒绝。 */
export function hasForbiddenPlayerText(text: string): boolean {
  const nfkc = text.replace(ZERO_WIDTH_STRIP_RE, '').normalize('NFKC');
  return INJECTION_RE.test(nfkc) || OFFICIAL_NOTICE_FORGERY_RE.test(nfkc);
}

/** 渲染层兜底：将不可信文本中残留的官方公告专属前缀和粗框线转义，避免与系统官方框混淆。 */
export function escapeOfficialNoticeMarkup(text: string): string {
  return text
    .replace(/┃/g, '｜')
    .replace(OFFICIAL_NOTICE_BRACKET_ESCAPE_RE, '〔$1〕')
    .replace(OFFICIAL_NOTICE_OPEN_BRACKET_ESCAPE_RE, '〔$1');
}
