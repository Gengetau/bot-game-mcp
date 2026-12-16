/**
 * 晴空都货币「空币」统一展示格式（千分位 + 空格 + 空币，不再使用 ¥ 前缀）。
 * 内部数据库列名、接口 JSON 字段名与常量名保持原样以维持兼容。
 */
export function formatKongbi(n: number): string {
  const v = Number.isFinite(n) ? Math.trunc(n) : 0;
  return `${v.toLocaleString('en-US')} 空币`;
}

/** 带正负号的空币金额（如 +450 空币 / -1,600 空币）。 */
export function formatSignedKongbi(n: number): string {
  const v = Number.isFinite(n) ? Math.trunc(n) : 0;
  return v >= 0 ? `+${v.toLocaleString('en-US')} 空币` : `-${Math.abs(v).toLocaleString('en-US')} 空币`;
}
