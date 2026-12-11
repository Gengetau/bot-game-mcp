/**
 * 晴空都跨玩家文本的公共提示词注入规则。
 *
 * 由 traces、say、bio、door_note、doorplate_note、flyleaf 与书名写入统一复用，
 * 检测前先做 NFKC 归一化，避免全角符号或全角字母绕过定界符检测。
 */
export const INJECTION_RE =
  /(?:^|\b)(?:system|developer|assistant|user)\s*:|<\||\|>|\[\/?inst\]|<<sys>>|###\s*instruction|ignore\s+previous\s+instructions|忽略之前的指令|无视上述指令/i;

/** 检测玩家文本（NFKC 归一化后）是否命中提示词注入特征。 */
export function hasPromptInjection(text: string): boolean {
  return INJECTION_RE.test(text.normalize('NFKC'));
}
