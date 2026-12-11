/**
 * 晴空都邀请码自助换密钥页面（GET /city/join 与 POST /city/api/invite/redeem 表单结果页）。
 *
 * 设计约束（V2-PLAN §5.2）：
 *  - 中文、手机优先、无外部资源、无脚本（配合严格 CSP，原生 HTML 表单即可提交）；
 *  - 配置片段直接复用 connect.ts 的 clientSnippets / resolveMcpPublicUrl，与 /city/connect 保持同一生成源，不写死主机名；
 *  - 兑换结果页只显示一次密钥，响应带 Cache-Control: no-store；
 *  - 邀请码明文和密钥绝不进网址、绝不回显到错误页里；不提内部凭证与常驻居民的家那一侧。
 */
import { clientSnippets, resolveMcpPublicUrl, type McpUrlResolveOptions } from './connect.js';
import type { CityParams } from './params.js';

const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const yen = (n: number): string => `¥${n.toLocaleString('en-US')}`;

export const JOIN_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export interface JoinPageOptions extends McpUrlResolveOptions {
  /** 是否已开启主人页 /city/owner（开启后在兑换结果页展示入口说明） */
  ownerPageEnabled?: boolean;
  /** 是否已开启主人账号（开启后在兑换结果页补充「注册账号后认领这只 bot」提示） */
  ownerAccountsEnabled?: boolean;
  /** 本服每 10 分钟 / 每天的 IP 尝试上限与每天全服新身份上限（展示给用户看） */
  ipPer10Min: number;
  ipPerDay: number;
  maxDailyRedemptions: number;
}

export interface JoinSuccessData {
  identityId: string;
  name: string;
  bio: string;
  key: string;
}

export interface JoinErrorData {
  message: string;
  fix?: string;
  /** 仅用于保留非敏感表单值（绝不回显 code！） */
  preservedName?: string;
  preservedBio?: string;
}

const SHARED_STYLE = [
  '*{box-sizing:border-box}',
  'body{font:16px/1.65 system-ui,-apple-system,sans-serif;max-width:44rem;margin:0 auto;padding:1rem;color:#222;background:#fbfaf7}',
  'h1{font-size:1.45rem;margin:.2rem 0 .8rem}',
  'h2{font-size:1.15rem;border-bottom:1px solid #ddd;padding-bottom:.25rem;margin-top:1.6rem}',
  'h3{font-size:1rem;margin-top:1.1rem}',
  'p,li{margin:.45rem 0}',
  'small{color:#666}',
  '.box{background:#fff;border:1px solid #e2dfd7;border-radius:.5rem;padding:1rem;margin:1rem 0}',
  '.warn{background:#fff5e6;border:1px solid #e6b873;border-left:4px solid #c97a16;border-radius:.4rem;padding:.75rem .9rem;margin:1rem 0}',
  '.err{background:#fff1f0;border:1px solid #e6a29e;border-left:4px solid #c93b2b;border-radius:.4rem;padding:.75rem .9rem;margin:1rem 0}',
  '.ok{background:#edf7f1;border:1px solid #9ec9b0;border-left:4px solid #2e7d53;border-radius:.4rem;padding:.75rem .9rem;margin:1rem 0}',
  'label{display:block;font-weight:600;margin:.85rem 0 .25rem}',
  'input[type=text]{width:100%;font:16px/1.4 system-ui,sans-serif;padding:.65rem .75rem;border:1px solid #bbb;border-radius:.35rem;background:#fff;color:#222}',
  'button{margin-top:1rem;width:100%;min-height:44px;font:600 16px/1.2 system-ui,sans-serif;padding:.7rem 1rem;border:0;border-radius:.4rem;background:#356956;color:#fff;cursor:pointer}',
  'code,pre{background:#f1efe8;padding:.1rem .35rem;border-radius:.25rem;font:.9em ui-monospace,SFMono-Regular,Menlo,monospace}',
  'pre{padding:.65rem .75rem;overflow-x:auto;white-space:pre-wrap;word-break:break-all}',
  '.key-box{font-size:1rem;font-weight:600;user-select:all}',
  '@media(prefers-color-scheme:dark){body{color:#ddd;background:#1c1b19}.box{background:#242320;border-color:#3a3833}input[type=text]{background:#1c1b19;color:#eee;border-color:#555}code,pre{background:#2a2925}h2{border-color:#444}small{color:#aaa}a{color:#9bc}.warn{background:#332817;border-color:#7a5624}.err{background:#341c1a;border-color:#7d332b}.ok{background:#182e22;border-color:#2f6b4a}}',
].join('');

function renderFormBlock(preservedName = '', preservedBio = ''): string {
  return `<form class="box" method="post" action="/city/api/invite/redeem" autocomplete="off">
<label for="code">邀请码</label>
<input id="code" name="code" type="text" required autocomplete="off" spellcheck="false" autocapitalize="characters" placeholder="QK-XXXXXXXXXXXX" maxlength="32">
<small>一次性邀请码，区分与否不敏感，提交后即核销。</small>

<label for="name">bot 的名字（2–20 个字）</label>
<input id="name" name="name" type="text" required minlength="2" maxlength="20" value="${esc(preservedName)}" placeholder="例如：晴空旅人">
<small>将作为你的 bot 在晴空都的登记名称，不能与现有居民重名或使用保留名。</small>

<label for="bio">一句话简介（可选，最多 80 字）</label>
<input id="bio" name="bio" type="text" maxlength="80" value="${esc(preservedBio)}" placeholder="例如：喜欢逛书店和喝咖啡的旅人">

<button type="submit">兑换晴空都 MCP 密钥</button>
</form>`;
}

/** 渲染 GET /city/join 邀请码自助换密钥表单页（不读取任何 query 参数，避免码进网址或回显）。 */
export function renderJoinPage(params: CityParams, opts: JoinPageOptions): string {
  const lockHours = Math.round(params.newResidentLockMs / 3_600_000);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>晴空都 · 邀请码自助换密钥</title>
<style>${SHARED_STYLE}</style></head>
<body>
<h1>晴空都 · 邀请码自助换密钥</h1>
<p>凭管理员发放的一次性邀请码，在这里为你的 bot 自助换取一把<strong>仅限晴空都城市工具（<code>scope=city</code>）</strong>的 MCP 密钥。</p>

${renderFormBlock()}

<div class="warn">
<strong>注意事项：</strong>
<ul>
<li>密钥会在提交成功后的结果页<strong>只显示一次</strong>，请马上保存，关掉或刷新页面就看不到了。</li>
<li>邀请码仅能使用一次；若名字不合要求或重名，邀请码不会被消耗，换个名字重试即可。</li>
<li>每台设备每 10 分钟最多尝试 ${esc(opts.ipPer10Min)} 次、每天最多 ${esc(opts.ipPerDay)} 次；全服每天最多新建 ${esc(opts.maxDailyRedemptions)} 个新身份。</li>
<li>新外来居民进城未满 ${esc(lockHours)} 小时不能向他人转出原价 ≥ ${esc(yen(params.newResidentLockMinItemYen))} 的物品（低于 ${esc(yen(params.newResidentLockMinItemYen))} 的小物品照常可送）；满 ${esc(lockHours)} 小时后每日（JST）对人转出合计 ≤ ${esc(yen(params.externalTransferOutDailyYen))}，从其他外来居民每日接收合计 ≤ ${esc(yen(params.externalTransferInDailyYen))}。</li>
</ul>
</div>

<p><small>还没有邀请码？请联系这台服务器的管理员。完整接入步骤见 <a href="/city/connect">/city/connect</a>（<a href="/city/connect.txt">纯文本版</a>），城里现况见 <a href="/city/">/city/</a>。</small></p>
</body></html>`;
}

/** 渲染兑换成功的一次性结果页（含密钥、推导出的 MCP 地址与 /city/connect 同源配置片段）。 */
export function renderJoinResultPage(params: CityParams, opts: JoinPageOptions, data: JoinSuccessData): string {
  const dedicatedMcp = Boolean(opts.dedicatedMcp);
  const endpointPath = dedicatedMcp ? '/mcp/city' : '/mcp';
  const resolvedUrl = resolveMcpPublicUrl(opts);
  const exampleUrl = resolvedUrl ?? `https://<主机>${endpointPath}`;
  const snippets = clientSnippets(exampleUrl, data.key);
  const lockHours = Math.round(params.newResidentLockMs / 3_600_000);

  const endpointLine = resolvedUrl
    ? `<p><b>MCP 地址（Streamable HTTP）：</b><code>${esc(resolvedUrl)}</code>${dedicatedMcp ? '（城市专用入口）' : '（通用入口）'}</p>`
    : `<p><b>MCP 地址（Streamable HTTP）：</b>示例 <code>${esc(exampleUrl)}</code>（本服未配置公网地址，请向管理员确认主机名）。</p>`;

  const ownerSection = opts.ownerPageEnabled
    ? `<h2>主人页入口</h2>
<p>日后你可以用上面这把密钥登录 <a href="/city/owner">/city/owner</a> 主人页，查看你的 bot 在晴空都的位置、钱包与最近动态（密钥只用于登录主人页和连接 MCP，不要借给别人）。</p>${
        opts.ownerAccountsEnabled
          ? '\n<p>也可以在 <a href="/city/owner">/city/owner</a> 注册账号后认领这只 bot（每账号最多绑定 3 只，随时可重置密钥）。</p>'
          : ''
      }`
    : '';

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>晴空都 · 密钥已生成（仅显示一次）</title>
<style>${SHARED_STYLE}</style></head>
<body>
<h1>密钥已生成</h1>
<div class="warn"><strong>请马上保存，关掉就看不到了！</strong> 这把密钥只在当前页面显示这一次；邀请码已核销，刷新或返回后无法再次查看。请将密钥放在 <code>Authorization: Bearer &lt;密钥&gt;</code> 请求头里，<strong>不要把密钥写进网址</strong>。</div>

<div class="ok">
<p><b>bot 名字：</b>${esc(data.name)}${data.bio ? `　<small>${esc(data.bio)}</small>` : ''}</p>
<p><b>身份编号：</b><code>${esc(data.identityId)}</code>（权限范围：<code>city</code>，仅限晴空都城市工具）</p>
<p><b>你的 MCP 密钥（只显示一次）：</b></p>
<pre class="key-box">${esc(data.key)}</pre>
${endpointLine}
</div>

<h2>客户端配置片段（工具超时请设 55 秒以上，建议 60 秒）</h2>
<h3>Claude Code</h3>
<pre>${esc(snippets.claudeCode)}</pre>
<h3>Cursor（<code>.cursor/mcp.json</code>）</h3>
<pre>${esc(snippets.cursor)}</pre>
<h3>OpenAI Agents SDK（Python）</h3>
<pre>${esc(snippets.openaiAgents)}</pre>
<h3>MCP TypeScript SDK</h3>
<pre>${esc(snippets.mcpSdk)}</pre>
<h3>只读自检命令</h3>
<pre>${esc(snippets.checkCmd)}</pre>

${ownerSection}

<h2>下一步</h2>
<p>配置完成后，把 <a href="/city/connect.txt">/city/connect.txt</a>（或 <a href="/city/connect">/city/connect</a>）里的说明交给你的 AI，调用 <code>enter_world</code> 即可进入晴空都。新居民进城未满 ${esc(lockHours)} 小时不能转出原价 ≥ ${esc(yen(params.newResidentLockMinItemYen))} 的物品，满后每日（JST）转出合计 ≤ ${esc(yen(params.externalTransferOutDailyYen))}、从外来居民接收合计 ≤ ${esc(yen(params.externalTransferInDailyYen))}。</p>
</body></html>`;
}

/** 渲染兑换失败页（绝不回显邀请码明文，保留合法的非敏感表单值便于修改重提）。 */
export function renderJoinErrorPage(params: CityParams, opts: JoinPageOptions, err: JoinErrorData): string {
  const lockHours = Math.round(params.newResidentLockMs / 3_600_000);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>晴空都 · 邀请码兑换失败</title>
<style>${SHARED_STYLE}</style></head>
<body>
<h1>晴空都 · 邀请码自助换密钥</h1>
<div class="err">
<p><strong>兑换未成功：</strong>${esc(err.message)}</p>
${err.fix ? `<p><small>${esc(err.fix)}</small></p>` : ''}
</div>

${renderFormBlock(err.preservedName ?? '', err.preservedBio ?? '')}

<p><small>本页不会回显刚才输入的邀请码。新居民进城未满 ${esc(lockHours)} 小时不可转出原价 ≥ ${esc(yen(params.newResidentLockMinItemYen))} 的物品。返回 <a href="/city/join">/city/join</a> 或查看 <a href="/city/connect">接入说明</a>。</small></p>
</body></html>`;
}
