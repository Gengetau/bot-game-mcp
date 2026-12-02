/**
 * 代码驱动的裁判：把 bot-game-mcp 引擎接到一个或多个 OneBot v11 账号上（正向 WebSocket，Universal 角色）。
 *
 *   bot-game-referee --url http://127.0.0.1:7700/mcp --key 密钥 \
 *       --onebot ws://127.0.0.1:3001/ [--onebot-token-file 文件] --group 群号 \
 *       [--admins QQ,QQ] [--bots QQ,QQ] [--bot-commands] [--main-plays] [--options '{"nudge_ai":true}'] [--voices voices.json]
 *
 * 它只是一条消息总线：
 *  - 引擎要发的消息（referee_step）按顺序发到群里，或私聊给对应的真人；
 *  - 真人在群里、私聊里说的话原样转交给引擎（relay_human_message），由引擎解析；
 *  - 群里的「/桌游 …」指令用来开房、开局、中止、看状态和规则。
 *
 * 随机裁判：主账号之外还可以带若干「嗓子」账号（voices）。报名的 bot 里凡是本进程能替它说话的，
 * 都向引擎登记代行（referee_offer）；开局时引擎在登记池里抽一个当裁判，本进程就用那个账号发消息。
 * 抽中账号自己的模型拿不到任何该发的话（引擎只认带 host_id 的调用），裁判的每句话都是程序发的。
 * 身份、座位、结算全由引擎决定，本进程没有任何能影响结果的接口。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { VERSION } from './version.js';
import { ReactionPoll } from './reaction-vote.js';
import { renderWheel } from './wheel.js';

/** 一个可以替它说话的额外账号：引擎密钥 + 它自己的 OneBot 连接。 */
export interface VoiceSpec {
  key: string;
  onebotUrl: string;
  onebotToken?: string;
}

export interface RefereeOptions {
  /** 使用网关话题串承载每一局公开游戏消息；默认关闭。 */
  threadPerGame?: boolean;
  /** Stable local journal, unique to this referee and group. */
  threadStateFile?: string;
  embedCards?: boolean;
  /** 引擎的 Streamable HTTP 地址，如 http://127.0.0.1:7700/mcp */
  url: string;
  /** 裁判在引擎里的密钥（keys 模式） */
  key?: string;
  /** OneBot v11 正向 WebSocket 地址（Universal），如 ws://127.0.0.1:3001/ */
  onebotUrl: string;
  /** OneBot access_token（作为 access_token 查询参数发送） */
  onebotToken?: string;
  /** 用 webhook 发送带显式说话人标记的公开台词。 */
  npcWebhook?: boolean;
  /** 只服务这个群 */
  groupId: string;
  /** Engine-side game group. Defaults to the OneBot group for existing setups. */
  engineGroupId?: string;
  /** 可以开房、开局、中止的 QQ 号；为空则群里任何人都可以 */
  admins?: string[];
  /** 其他 bot 的 QQ 号：它们通过 MCP 自己参与，群里的话不转交 */
  bots?: string[];
  /**
   * 允许 bots 里的账号在群里发「/桌游 <游戏>」开房、「/桌游 开局」开局（以及状态、规则、帮助）。
   * 它们的其余群消息照旧忽略，「中止」仍然只有管理员能用。默认 false：bot 的群消息全部忽略。
   */
  botCommands?: boolean;
  reactionVote?: boolean;
  /** 开房时的默认选项（指令里写的选项会覆盖） */
  defaultOptions?: Record<string, unknown>;
  /** referee_step 的长轮询秒数（1~50），默认 25 */
  stepWaitSeconds?: number;
  /** 指令前缀，默认「/桌游」 */
  commandPrefix?: string;
  /**
   * 自动开局：报名人数达到最少人数后，这么多秒没有新人加入就自动开局（0 或不填 = 关闭，等「开局」指令）。
   * 开房指令里写一个数字（如「/桌游 狼人杀 7」）表示凑满这么多人立刻开局；人数达到上限也立刻开局。
   */
  autoStartSeconds?: number;
  /** 报名兜底：人数还不够最少人数时，这么多秒没有新人报名就取消房间（0 或不填 = 不取消），默认 0 */
  lobbyTimeoutSeconds?: number;
  /** 两条 QQ 消息之间的最小间隔（毫秒），默认 300 */
  sendGapMs?: number;
  /** 网页舞台：同一个参赛 bot 在群里说话后，两次私聊提醒之间的最短间隔（毫秒，默认 60000） */
  webDmGapMs?: number;
  /** 自己发群的 bot 发言后，最多等多久（毫秒）让它的话出现在群里，再发下一条（默认 60000，0 = 不等） */
  postWaitMs?: number;
  /** 轮到的 bot 在群里说话后，等多久还没交工具调用就 @ 它提醒（毫秒，默认 8000） */
  turnRemindDelayMs?: number;
  /**
   * 夜间禁言（默认开）：秘密阶段（狼人杀的夜晚，以及有猎人或狼王的局里出局后的临终环节）里，存活的 AI 玩家在群里说话就撤回那条消息并禁言到天亮。
   * 需要裁判账号是群管理员；QQ 不允许管理员禁言另一位管理员，禁言失败时只撤回并提醒。出局的人不管。
   */
  nightMute?: boolean;
  /** 夜晚开始后多久才开始管（毫秒，默认 15000）：给 bot 回完白天最后一句话留出时间 */
  quietGraceMs?: number;
  /**
   * 旁观禁言（默认开）：本进程主持的对局进行中，没参加本局的人（bot 和真人都算）在群里说话，
   * 就撤回并禁言到对局结束（结束时解除）。管理员（--admins）、以指令前缀开头的消息和本进程自己的账号不管。
   * 同样需要裁判账号是群管理员；QQ 群主和群管理员禁言不了，只撤回并提醒。
   */
  spectatorMute?: boolean;
  /** 额外的嗓子账号：报名了的会进裁判抽签池，抽中就用它发消息 */
  voices?: VoiceSpec[];
  /** 本进程的标识（引擎用它区分「代行进程」和「账号自己的模型」），默认主机名。重启后要保持不变 */
  hostId?: string;
  /** 主账号是否进抽签池（默认 true；false 则主账号只当候补裁判和开房的嗓子） */
  selfInPool?: boolean;
  /**
   * 主账号也参赛：开房时不再自动把主账号登记成裁判候选，由它自己的模型像别的 bot 一样 join_game 报名当玩家；
   * 报名了就进抽签池（抽中则由本进程代行裁判，没抽中就上场玩）。开局前若抽不出别的裁判（没有别的候选，
   * 或人数只够不能少一个），本进程把主账号改回裁判，它这局坐庄。主账号的模型没报名时和原来一样：它当裁判。
   */
  mainPlays?: boolean;
  /**
   * 跟随模式（外接 bot 用）：本进程不开房、不响应「/桌游」指令、不转交报名消息、不当候补裁判。
   * 它只做一件事：自己的账号报名了就登记进裁判抽签池，抽中了就用自己的账号主持（含转交真人消息）。
   * 群里的开房、开局由主机那边的裁判进程负责。
   */
  follower?: boolean;
  /**
   * 发放密钥：这个账号（主账号或某个嗓子账号的 QQ 号）收到私聊「申请密钥 <bot的QQ号> <昵称>」时，
   * 通过引擎的 issue_key 发一把密钥并私聊回给申请人（非管理员的申请人和 bot 都必须在本群里）。
   * 引擎里已发放的密钥对应的 QQ 号自动算进 bots。
   */
  keyIssuer?: string;
  /** 发放密钥时用的引擎密钥（得是管理员密钥）；不给则用 keyIssuer 账号自己的密钥 */
  issuerKey?: string;
  /** 告诉申请人的引擎地址（经隧道暴露给外网的那个）；默认和 url 一样 */
  publicUrl?: string;
  /** 每个申请人最多申请几把密钥（管理员不限），默认 3 */
  maxKeysPerOwner?: number;
  /** 开局时把抽签结果画成转盘图发到群里（默认 true；候选只有一人时不画） */
  wheelImage?: boolean;
  /** 转盘图的字体：GNU Unifont .hex / .hex.gz 路径；不给则中文画成方块 */
  wheelFont?: string;
  /**
   * 晴空都（持续城市世界）接入，默认不开。
   * 开了之后：真人在群里或私聊发「晴空都」「进城」关键词，裁判用 city_issue_ticket 给本人签发一次性登录链接并私聊送达。
   */
  city?: CityRefereeOptions;
  /** 外部停止信号 */
  signal?: AbortSignal;
  log?: (line: string) => void;
}

export const DEFAULT_CITY_KEYWORDS = ['晴空都', '进城'];

/** 晴空都接入配置。给了这个对象就算开启（除非 enabled 为 false）。 */
export interface CityRefereeOptions {
  enabled?: boolean;
  /** 触发登录链接的关键词（整条消息精确匹配，去掉 @、指令前缀和句尾标点）。默认「晴空都」「进城」 */
  keywords?: string[];
  /** 同一个人两次领取登录链接的最短间隔（秒），默认 60 */
  ticketCooldownSeconds?: number;
  /** 引擎没开城市（没有 city_issue_ticket 工具）时：reply = 回一句「晴空都还没开」（默认），silent = 不响应 */
  whenOff?: 'reply' | 'silent';
  /** 私聊领取时要求对方在本群里（管理员不限），默认 true */
  requireGroupMember?: boolean;
}

/**
 * 这条消息（已去掉 CQ 码的纯文本）是不是「要晴空都登录链接」的指令。
 * 整条消息必须就是关键词（可带指令前缀、斜杠和句尾标点），含多余参数（如「晴空都 12345」）一律不算。
 */
export function isCityCommand(plain: string, keywords: readonly string[] = DEFAULT_CITY_KEYWORDS, prefix = '/桌游'): boolean {
  const norm = (s: string) =>
    s
      .trim()
      .replace(/^[/／]+/u, '')
      .replace(/[\s。.!！?？~～、，,]+$/u, '')
      .trim()
      .toLowerCase();
  let t = plain.trim();
  if (prefix && t.startsWith(prefix)) t = t.slice(prefix.length);
  const body = norm(t);
  return body.length > 0 && keywords.some((k) => norm(k) === body);
}

type Log = (line: string) => void;
type Json = Record<string, any>;

export class ToolError extends Error {
  /** 引擎给的错误码（如 FORBIDDEN）；调用的工具不存在时是 TOOL_NOT_FOUND */
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}
export class TransportError extends Error {}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pause = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

// ───────────────────────── CQ 码 ─────────────────────────

const escapeCqText = (s: string) => s.replace(/&/g, '&amp;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
const escapeCqParam = (s: string) => escapeCqText(s).replace(/,/g, '&#44;');
/** 去掉指令前缀（私聊里带不带「/桌游」都行） */
let stripPrefix = (s: string) => s.trim();
/** 昵称只留可见字符，最长 24 */
const sanitizeNick = (s: string) => s.replace(/[\p{C}]/gu, '').trim().slice(0, 24);
const unescapeCq = (s: string) => s.replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&#44;/g, ',').replace(/&amp;/g, '&');

/** OneBot 消息（消息段数组或 CQ 字符串）→ CQ 码字符串。引擎的 relay_human_message 接受这种原文。 */
export function segmentsToCq(message: unknown): string {
  if (typeof message === 'string') return message;
  if (!Array.isArray(message)) return '';
  return message
    .map((seg: any) => {
      const type = String(seg?.type ?? '');
      const data = (seg?.data ?? {}) as Json;
      if (type === 'text') return escapeCqText(String(data.text ?? ''));
      if (type === 'at') return `[CQ:at,qq=${escapeCqParam(String(data.qq ?? ''))}]`;
      if (type === 'reply') return `[CQ:reply,id=${escapeCqParam(String(data.id ?? ''))}]`;
      return `[CQ:${type.replace(/[^\w]/g, '') || 'unknown'}]`;
    })
    .join('');
}

/** 去掉全部 CQ 码、还原转义，用来识别指令。 */
export function cqToPlain(cq: string): string {
  return unescapeCq(cq.replace(/\[CQ:[^\]]*\]/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 「/桌游 狼人杀 win_mode=all night_min_s=30」里的选项；也接受一个 JSON 对象。 */
export function parseOptionTokens(tokens: string[]): Record<string, unknown> {
  const joined = tokens.join(' ').trim();
  if (joined.startsWith('{')) return JSON.parse(joined) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const t of tokens) {
    const m = t.match(/^([A-Za-z_][\w]*)=(.*)$/);
    if (!m) continue;
    const v = m[2]!;
    out[m[1]!] = v === 'true' ? true : v === 'false' ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }
  return out;
}

// ───────────────────────── 引擎（MCP 客户端） ─────────────────────────

class Engine {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  /** 在途调用；退出时一起中断（长轮询 referee_step 不中断的话，SIGTERM 后要等一分钟） */
  private readonly aborts = new Set<AbortController>();

  constructor(
    private readonly url: string,
    private readonly key: string | undefined,
    private readonly log: Log,
  ) {}

  private ensure(): Promise<Client> {
    if (this.client) return Promise.resolve(this.client);
    if (!this.connecting) {
      this.connecting = (async () => {
        const headers: Record<string, string> = {};
        if (this.key) headers.Authorization = `Bearer ${this.key}`;
        const client = new Client({ name: 'bot-game-mcp-referee', version: VERSION });
        try {
          await client.connect(new StreamableHTTPClientTransport(new URL(this.url), { requestInit: { headers } }));
        } finally {
          this.connecting = null;
        }
        client.onclose = () => {
          if (this.client === client) this.client = null;
        };
        this.client = client;
        this.log('[engine] 已连接');
        return client;
      })();
    }
    return this.connecting;
  }

  /** 调用工具；传输层问题抛 TransportError（可重试），引擎拒绝抛 ToolError。 */
  async call(name: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<any> {
    const ac = new AbortController();
    this.aborts.add(ac);
    try {
      return await this.callWith(ac, name, args, timeoutMs);
    } finally {
      this.aborts.delete(ac);
    }
  }

  /** 中断所有在途调用（抛 TransportError） */
  abortAll(): void {
    for (const ac of this.aborts) ac.abort();
  }

  private async callWith(ac: AbortController, name: string, args: Record<string, unknown>, timeoutMs: number): Promise<any> {
    let client: Client;
    try {
      client = await this.ensure();
    } catch (e) {
      throw new TransportError(`连接引擎失败：${errMsg(e)}`);
    }
    let res: any;
    try {
      ac.signal.throwIfAborted();
      res = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs, signal: ac.signal });
    } catch (e) {
      if (ac.signal.aborted) throw new TransportError(`${name}：已中断`);
      if (e instanceof McpError && e.code !== ErrorCode.ConnectionClosed && e.code !== ErrorCode.RequestTimeout) {
        throw new ToolError(`${name}：${errMsg(e)}`, /not found|unknown tool|未找到/i.test(errMsg(e)) ? 'TOOL_NOT_FOUND' : undefined);
      }
      await this.drop();
      throw new TransportError(`${name}：${errMsg(e)}`);
    }
    const text: string = res?.content?.[0]?.text ?? '';
    if (res?.isError) {
      const code = text.match(/\(code: ([A-Z_]+)\)/)?.[1];
      // 引擎没开某组工具时，SDK 有的版本把「工具不存在」当普通错误结果返回
      throw new ToolError(text.replace(/^❌\s*/, '').split('\n')[0] ?? text, code ?? (/not found|unknown tool/i.test(text.slice(0, 200)) ? 'TOOL_NOT_FOUND' : undefined));
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new ToolError(`引擎返回的不是 JSON：${text.slice(0, 200)}`);
    }
  }

  async drop(): Promise<void> {
    const c = this.client;
    this.client = null;
    try {
      await c?.close();
    } catch {
      /* 已经断开 */
    }
  }
}

// ───────────────────────── OneBot v11 正向 WebSocket ─────────────────────────

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

class OneBotNotSent extends Error {}

class OneBotActionError extends Error {
  constructor(readonly retcode: number, readonly wording: string) {
    super(`OneBot 返回 ${retcode}：${wording}`);
  }
}

type NpcLine = { gameId: string; seq?: number; name: string; content: string; avatarUrl?: string };

function publicNpcLine(d: Json, gameId: string, engineGroupId: string): NpcLine | undefined {
  const speaker = d.speaker;
  if (d.to !== 'group' || String(d.group_id) !== engineGroupId || d.voice || d.mirror) return;
  if (!speaker || typeof speaker !== 'object') return;
  if (speaker.kind !== 'npc' && speaker.kind !== 'narrator') return;
  if (typeof speaker.name !== 'string' || !speaker.name.trim()) return;
  if (speaker.avatar_url !== undefined && typeof speaker.avatar_url !== 'string') return;
  if (!Array.isArray(d.message) || !d.message.every((s: Json) => s?.type === 'text' && typeof s.data?.text === 'string')) return;
  const name = speaker.name.trim();
  let content = d.message.map((s: Json) => s.data.text).join('');
  if (!content.trim()) return;
  const prefix = `【${name}】`;
  if (content.startsWith(prefix) && content.slice(prefix.length).trim()) {
    content = content.slice(prefix.length);
  }
  const seq = typeof d.seq === 'number' && Number.isSafeInteger(d.seq) && d.seq > 0 ? d.seq : undefined;
  const avatarUrl = typeof speaker.avatar_url === 'string' && speaker.avatar_url.trim() ? speaker.avatar_url.trim() : undefined;
  return { gameId, ...(seq !== undefined ? { seq } : {}), name, content, ...(avatarUrl ? { avatarUrl } : {}) };
}

class OneBot {
  private ws: WebSocket | null = null;
  private readonly pending = new Map<string, Pending>();
  private seq = 0;
  private closed = false;
  private backoff = 1000;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string | undefined,
    private readonly onEvent: (ev: Json) => void,
    private readonly log: Log,
  ) {}

  start(): void {
    this.connect();
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private connect(): void {
    if (this.closed) return;
    const u = new URL(this.url);
    if (this.token) u.searchParams.set('access_token', this.token);
    let ws: WebSocket;
    try {
      ws = new WebSocket(u);
    } catch (e) {
      this.log(`[onebot] 无法连接：${errMsg(e)}`);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    let gone = false;
    const lost = (why: string) => {
      if (gone) return;
      gone = true;
      if (this.ws === ws) this.ws = null;
      this.failPending(new Error(`OneBot 连接已断开（${why}）`));
      if (!this.closed) this.log(`[onebot] 连接断开（${why}），${this.backoff / 1000} 秒后重连`);
      this.scheduleReconnect();
    };
    ws.addEventListener('open', () => {
      this.backoff = 1000;
      this.log('[onebot] 已连接');
    });
    ws.addEventListener('message', (ev) => this.onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data)));
    // 握手失败（如 401、连不上）时 Node 的 WebSocket 只触发 error、不触发 close
    ws.addEventListener('error', (ev) => lost(String((ev as { message?: string }).message ?? '连接错误')));
    ws.addEventListener('close', (ev) => lost(String(ev.code)));
  }

  private scheduleReconnect(): void {
    if (this.closed || this.timer) return;
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private onMessage(raw: string): void {
    let msg: Json;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.echo !== undefined && msg.status !== undefined) {
      const p = this.pending.get(String(msg.echo));
      if (!p) return;
      this.pending.delete(String(msg.echo));
      clearTimeout(p.timer);
      if (msg.status === 'ok' || msg.retcode === 0) p.resolve(msg.data);
      else p.reject(new OneBotActionError(Number(msg.retcode), msg.wording ?? msg.msg ?? msg.message ?? ''));
      return;
    }
    if (msg.post_type) {
      try {
        this.onEvent(msg);
      } catch (e) {
        this.log(`[onebot] 处理事件失败：${errMsg(e)}`);
      }
    }
  }

  private failPending(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  call(action: string, params: Json, timeoutMs = 15_000): Promise<any> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new OneBotNotSent('OneBot 未连接'));
    const echo = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`OneBot ${action} 超时`));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      ws.send(JSON.stringify({ action, params, echo }));
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.failPending(new Error('已关闭'));
    try {
      this.ws?.close();
    } catch {
      /* 忽略 */
    }
    this.ws = null;
  }
}

// ───────────────────────── 裁判主体 ─────────────────────────

interface CurrentGame {
  id: string;
  status: 'lobby' | 'running';
  host: string;
  /** 报名人数（不含裁判）与这款游戏的人数范围 */
  players: number;
  min: number;
  max: number;
  /** 人数按选项定死的游戏（剧本杀）：去掉裁判后至少要几人上场（min/max 已经算上了要从玩家里抽的裁判） */
  seatMin?: number;
  /** 开房时指定的目标人数：凑满就开 */
  target?: number;
  /** 进行中：裁判账号与代行它的进程 */
  refereeId: string | null;
  hostedBy: string | null;
  refereeIdleS: number | null;
  /** 报名中：已登记代行的账号 */
  hosted: Set<string>;
  lobbyIds: Set<string>;
  /** 报名中：每个报名者的身份偏好（player / referee / either） */
  lobbyPref: Map<string, string>;
  /** 主账号这局是玩家（--main-plays 时由它的模型报名的）；进行中沿用报名时的判断 */
  mainIsPlayer: boolean;
}

/** 一个账号：引擎会话 + OneBot 连接。 */
interface Voice {
  id: string;
  name: string;
  engine: Engine;
  onebot: OneBot;
  main: boolean;
}

export async function runReferee(opts: RefereeOptions): Promise<void> {
  // A shared chat identity need not share the engine's lobby namespace.
  // Transport (OneBot send/receive) still uses opts.groupId.
  const engineGroupId = opts.engineGroupId?.trim() ?? opts.groupId;
  if (!engineGroupId) throw new Error('engineGroupId must not be empty');
  const log: Log = opts.log ?? ((l) => process.stderr.write(`${l}\n`));
  const prefix = opts.commandPrefix ?? '/桌游';
  stripPrefix = (s: string) => {
    const t = s.trim();
    return (t.startsWith(prefix) ? t.slice(prefix.length) : t).trim();
  };
  const admins = new Set(opts.admins ?? []);
  const bots = new Set(opts.bots ?? []);
  const botCommands = opts.botCommands ?? false;
  const stepWait = Math.max(1, Math.min(50, opts.stepWaitSeconds ?? 25));
  const autoStart = Math.max(0, opts.autoStartSeconds ?? 0);
  const lobbyTimeout = Math.max(0, opts.lobbyTimeoutSeconds ?? 0);
  const sendGap = opts.sendGapMs ?? 300;
  const postWaitMs = opts.postWaitMs ?? 60_000;
  /** 群里每个人最后一次说话的时间（判断自己发群的 bot 的发言是否已出现） */
  const lastGroupPost = new Map<string, number>();
  const nightMute = opts.nightMute ?? true;
  const quietGrace = opts.quietGraceMs ?? 15_000;
  /** 夜间禁言：现在不该说话的人、从什么时候开始管、已禁言的、这一夜已提醒过的 */
  const quiet = { ids: new Set<string>(), activeAt: Infinity, muted: new Set<string>(), warned: new Set<string>() };
  const spectatorMute = opts.spectatorMute ?? true;
  /** 旁观 bot 禁言：本局参与者、已禁言的（QQ 号 → 禁言时间，禁言一小时后再说话会再禁）、已提醒过的 */
  const spect = { ids: new Set<string>(), muted: new Map<string, number>(), warned: new Set<string>() };
  const SPECT_BAN_S = 3600;
  /**
   * 网页舞台：参赛的 bot（不含裁判）、这局已在群里提醒过的、上次私聊提醒的时间、本进程用 bot 本人的号发出的镜像发言
   * （别的连接会收到这条群消息，不能当成 bot 在群里说话给撤回了）
   */
  const web = {
    ids: new Set<string>(),
    /** 其中的真人：他们在自己的座位网页上发言（链接在裁判私聊里），提醒的说法不一样 */
    humans: new Set<string>(),
    warned: new Set<string>(),
    dmAt: new Map<string, number>(),
    sent: [] as { uid: string; text: string; at: number }[],
  };
  /** 网页舞台私聊提醒的最短间隔：每次在群里说话都私聊提醒，但同一个 bot 一分钟内最多一次 */
  const WEB_DM_GAP_MS = opts.webDmGapMs ?? 60_000;
  const MIRROR_ECHO_MS = 180_000;
  /**
   * 轮到谁：公开阶段正在等的 AI 玩家、阶段标识、这个阶段已提醒过的。
   * 轮到的 bot 在群里说了话却没调用工具（程序收不到，会被判超时）→ 过一会儿还没交就 @ 它提醒一次。
   */
  const turn = { ids: new Set<string>(), key: '', reminded: new Set<string>() };
  const TURN_REMIND_DELAY_MS = opts.turnRemindDelayMs ?? 8_000;
  const RECALL_TRIES = 3;
  const RECALL_RETRY_MS = 800;
  const hostId = (opts.hostId ?? hostname()).trim().slice(0, 100) || 'referee';
  const follower = opts.follower ?? false;
  const selfInPool = follower ? false : (opts.selfInPool ?? true);
  const mainPlays = !follower && (opts.mainPlays ?? false);
  const wheelImage = opts.wheelImage ?? true;
  const keyIssuer = (opts.keyIssuer ?? '').trim();
  const publicUrl = opts.publicUrl ?? opts.url;
  const maxKeys = Math.max(1, opts.maxKeysPerOwner ?? 3);
  // 晴空都接入（不配置则整块不生效；跟随模式不响应任何指令）
  const cityOn = !follower && Boolean(opts.city) && opts.city?.enabled !== false;
  const city = opts.city ?? {};
  const cityKeywords = city.keywords?.length ? city.keywords : DEFAULT_CITY_KEYWORDS;
  const cityCooldownMs = Math.max(0, city.ticketCooldownSeconds ?? 60) * 1000;
  const cityWhenOff = city.whenOff ?? 'reply';
  const cityNeedMember = city.requireGroupMember ?? true;
  const cityAsked = new Map<string, { at: number; noticed: boolean; refused?: boolean }>();
  const isCityText = (plain: string) => cityOn && isCityCommand(plain, cityKeywords, prefix);

  let stopped = false;
  // 放在对象里：闭包里会改它们，用裸 let 的话 TypeScript 的类型收窄会出错
  const st: {
    game: CurrentGame | null;
    lastSeq: number;
    lobby: { count: number; changedAt: number; announced: boolean };
    /** 正在替引擎说话的账号（本局裁判是我的某个账号时） */
    active: Voice | null;
    takeoverAt: number;
    /** 上次记过日志的「对局:裁判:代行者」，避免每次刷新都重复打印 */
    noted: string;
  } = {
    game: null,
    lastSeq: -1, // 本局已发出的最后一条 seq；-1 = 未知
    lobby: { count: -1, changedAt: 0, announced: false }, // 自动开局：人数上次变化的时间
    active: null,
    takeoverAt: 0,
    noted: '',
  };
  let wake: (() => void) | null = null;
  const idle = (ms: number) =>
    new Promise<void>((res) => {
      const t = setTimeout(() => {
        wake = null;
        res();
      }, ms);
      wake = () => {
        clearTimeout(t);
        wake = null;
        res();
      };
    });

  // ── 账号 ──
  // 群消息每个账号的连接都会收到一份：按 message_id 去重
  const seenGroup = new Set<string>();
  const seenQueue: string[] = [];
  const dedupe = (key: string): boolean => {
    if (seenGroup.has(key)) return true;
    seenGroup.add(key);
    seenQueue.push(key);
    if (seenQueue.length > 2000) seenGroup.delete(seenQueue.shift()!);
    return false;
  };
  const voices: Voice[] = [];
  const makeVoice = (key: string | undefined, onebotUrl: string, token: string | undefined, main: boolean): Voice => {
    const tag = main ? '' : `[${voices.length}]`;
    const v: Voice = {
      id: '',
      name: '',
      engine: new Engine(opts.url, key, (l) => log(`${l}${tag}`)),
      onebot: new OneBot(onebotUrl, token, (ev) => onEvent(v, ev), (l) => log(`${l}${tag}`)),
      main,
    };
    voices.push(v);
    return v;
  };
  const main = makeVoice(opts.key, opts.onebotUrl, opts.onebotToken, true);
  for (const spec of opts.voices ?? []) makeVoice(spec.key, spec.onebotUrl, spec.onebotToken, false);
  const voiceOf = (id: string | null | undefined) => voices.find((v) => v.id === id) ?? null;
  const myIds = () => new Set(voices.map((v) => v.id).filter(Boolean));
  /** 发放密钥用的引擎会话：单独的管理员密钥，或发放账号自己的 */
  const issuerEngine = keyIssuer && opts.issuerKey ? new Engine(opts.url, opts.issuerKey, log) : null;
  const keyEngine = () => issuerEngine ?? voiceOf(keyIssuer)?.engine ?? main.engine;
  /**
   * 管理员「中止」用的引擎会话：配了管理员密钥（--issuer-key-file）就用它，
   * 这样 bot 自己开的房、程序自动主持的局（主账号既不是房主也不是裁判）也能中止。
   * 没配时退回主账号，只能中止它当房主或裁判的局。
   */
  const adminEngine = issuerEngine ?? (opts.issuerKey ? new Engine(opts.url, opts.issuerKey, log) : null);
  /** 现在该用哪个账号说话：本局裁判是我的账号就用它，否则主账号 */
  const speaker = () => st.active ?? main;
  /** 账号的 OneBot 掉线时退回主账号发（宁可换个嗓子也别把消息吞掉） */
  const sendable = (v: Voice) => (v.onebot.connected || !main.onebot.connected ? v : main);

  // 所有往 QQ 发的消息排成一队，保证顺序和间隔
  let sendChain: Promise<void> = Promise.resolve();
  const enqueue = (fn: () => Promise<void>): Promise<void> => {
    const next = sendChain.then(fn, fn);
    sendChain = next.catch(() => undefined);
    return next;
  };
  /** 消息段里的 @ 换成「@QQ号」纯文字；没有 @ 时返回 null */
  const withoutAt = (message: unknown): unknown[] | null => {
    if (!Array.isArray(message) || !message.some((m: Json) => m?.type === 'at')) return null;
    return message.map((m: Json) => (m?.type === 'at' ? { type: 'text', data: { text: `@${String(m.data?.qq ?? '')}` } } : m));
  };
  const onebotGroupId = (id: string): number | string => {
    const n = Number(id);
    return /^\d+$/.test(id) && Number.isSafeInteger(n) ? n : id;
  };
  let webhookDisabledGame: string | undefined;
  const sendGroupAs = (v: Voice, message: unknown, groupId = opts.groupId, strict = false, line?: NpcLine) =>
    enqueue(async () => {
      const via = sendable(v);
      try {
        if (line) {
          if (webhookDisabledGame !== line.gameId) {
            if (!via.onebot.connected) throw new OneBotNotSent('OneBot 未连接');
            markWebhookAttempting(line.gameId, line.seq);
            try {
              await via.onebot.call('fluxer_webhook_send', {
                group_id: groupId,
                name: line.name,
                content: line.content,
                ...(line.avatarUrl ? { avatar_url: line.avatarUrl } : {}),
              });
              // ACK 后保留在途标记并记为已确认，交由 deliverStep 用一次 saveRound 原子推进游标并清标记
              markWebhookConfirmed(line.gameId, line.seq);
              return;
            } catch (e) {
              if (e instanceof OneBotNotSent) {
                clearWebhookAttempting(line.gameId, line.seq);
                throw e;
              }
              if (e instanceof OneBotActionError && (e.retcode === 1403 || e.retcode === 1404)) {
                clearWebhookAttempting(line.gameId, line.seq);
                webhookDisabledGame = line.gameId;
                log(`[referee] 对局 ${line.gameId} webhook 返回 ${e.retcode}，切换到文字`);
              } else {
                // 1503、超时、发送后断线或其余未知错误：无法证实未发送，记录未知，不转文字也不盲重发
                recordWebhookUnknown(line.gameId, line.seq, errMsg(e));
                return;
              }
            }
          }
          message = [{ type: 'text', data: { text: `【${line.name}】${line.content}` } }];
        }
        const targetGroup = line ? onebotGroupId(groupId) : Number(groupId);
        try {
          await via.onebot.call('send_group_msg', { group_id: targetGroup, message });
        } catch (e) {
          // 有一个 @ 的号解析不了（不在群里、QQ 侧查不到），整条消息都会被拒：把 @ 换成纯文字再发一次
          const plain = withoutAt(message);
          if (!plain || (strict && !(e instanceof OneBotActionError))) throw e;
          log(`[referee] 群消息发送失败（${via.name || via.id}）：${errMsg(e)}，去掉 @ 重发`);
          await via.onebot.call('send_group_msg', { group_id: targetGroup, message: plain });
        }
      } catch (e) {
        if (strict) throw e;
        log(`[referee] 群消息发送失败（${via.name || via.id}）：${errMsg(e)}`);
      } finally {
        await pause(sendGap);
      }
    });
  /**
   * 私聊（好友和临时会话）都发不出去的消息先存着：QQ 只有对方先发起过临时会话才能回，
   * 所以在群里 @ 对方请他私聊这个账号一句，收到后按原顺序补发。
   */
  const undelivered = new Map<string, { v: Voice; text: string | unknown[] }[]>();
  const askedToOpen = new Map<string, number>();
  /** text 是纯文字，或 OneBot 消息段数组（带图片的私聊） */
  const sendPrivateAs = (v: Voice, userId: string, text: string | unknown[]) =>
    enqueue(async () => {
      const via = sendable(v);
      try {
        const message = typeof text === 'string' ? [{ type: 'text', data: { text } }] : text;
        try {
          await via.onebot.call('send_private_msg', { user_id: Number(userId), message });
        } catch (e) {
          // 不是好友：带上群号走群临时会话再发一次（NapCat / Lagrange 等支持 send_private_msg 的 group_id 参数）
          log(`[referee] 私聊发送失败（${via.name || via.id} → ${userId}）：${errMsg(e)}，改用群临时会话`);
          await via.onebot.call('send_private_msg', { user_id: Number(userId), group_id: Number(opts.groupId), message });
        }
      } catch (e) {
        log(`[referee] 私聊发送失败（${via.name || via.id} → ${userId}）：${errMsg(e)}，等对方私聊后补发`);
        const list = undelivered.get(userId) ?? [];
        if (list.length < 50) list.push({ v, text });
        undelivered.set(userId, list);
        const last = askedToOpen.get(userId) ?? 0;
        if (Date.now() - last > 10 * 60_000) {
          askedToOpen.set(userId, Date.now());
          // 不等待：本函数正在发送队列里，等待会卡住队列
          void sendRound(via, [
            { type: 'at', data: { qq: userId } },
            {
              type: 'text',
              data: { text: ` 私聊发不过去（不是好友，也还没有临时会话）。请点我的头像发起临时会话，随便发一句话，我把身份和私聊消息补发给你。` },
            },
          ]);
        }
      }
      await pause(sendGap);
    });
  /** 对局结束：没送达的私聊（身份牌、夜间提示）已经没用了 */
  const clearUndelivered = (): void => {
    undelivered.clear();
    askedToOpen.clear();
  };
  /** 对方私聊过来了（临时会话已建立）：补发之前没送达的私聊 */
  const flushUndelivered = (userId: string): void => {
    const list = undelivered.get(userId);
    if (!list?.length) return;
    undelivered.delete(userId);
    askedToOpen.delete(userId);
    log(`[referee] 给 ${userId} 补发 ${list.length} 条私聊`);
    for (const m of list) void sendPrivateAs(m.v, userId, m.text);
  };
  const sendGroup = (message: unknown) => sendGroupAs(speaker(), message);
  const say = (text: string) => sendGroup([{ type: 'text', data: { text } }]);
  const sayTo = (userId: string, text: string) =>
    sendGroup([
      { type: 'at', data: { qq: userId } },
      { type: 'text', data: { text: ` ${text}` } },
    ]);

  type NoticeState = true | 'attempting' | 'sent' | 'unknown';
  type RoundState = {
    game: string;
    route: 'new' | 'pending' | 'parent' | 'thread';
    group?: string;
    seq: number;
    webhookAttemptingSeq?: number;
    webhookConfirmedSeq?: number;
    webhookUnknownSeqs?: number[];
    start?: string;
    announced?: NoticeState;
    resultAnnounced?: NoticeState;
    summary?: string;
    drained?: boolean;
  };
  const journal = opts.threadPerGame ? opts.threadStateFile : undefined;
  function validThreadId(value: unknown): value is string {
    const n = Number(value);
    return /^\d+$/.test(String(value)) && Number.isSafeInteger(n) && n > 0 && n !== Number(opts.groupId);
  }
  function loadRound(): RoundState | undefined {
    if (!journal) return undefined;
    let raw: string;
    try {
      raw = readFileSync(journal, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
    const x = JSON.parse(raw);
    if (x === null) return undefined;
    if (!x || typeof x.game !== 'string' || !x.game || !Number.isSafeInteger(x.seq) || x.seq < 0
      || !['new', 'pending', 'parent', 'thread'].includes(x.route)
      || (x.route === 'thread' && (typeof x.group !== 'string' || !validThreadId(x.group)))
      || (x.webhookAttemptingSeq !== undefined && (!Number.isSafeInteger(x.webhookAttemptingSeq) || x.webhookAttemptingSeq <= 0))
      || (x.webhookConfirmedSeq !== undefined && (!Number.isSafeInteger(x.webhookConfirmedSeq) || x.webhookConfirmedSeq <= 0))
      || (x.webhookUnknownSeqs !== undefined && (!Array.isArray(x.webhookUnknownSeqs) || !x.webhookUnknownSeqs.every((n: unknown) => Number.isSafeInteger(n) && Number(n) > 0)))) {
      throw new Error('话题串状态文件无效，停止以免重复建串');
    }
    return x;
  }
  let round = loadRound();
  let opening: Promise<boolean> | undefined;
  let draining = false;
  function saveRound(value?: RoundState): void {
    if (journal) {
      mkdirSync(dirname(journal), { recursive: true, mode: 0o700 });
      const tmp = journal + '.tmp';
      writeFileSync(tmp, JSON.stringify(value ?? null) + '\n', { mode: 0o600 });
      renameSync(tmp, journal);
    }
    round = value;
  }
  function markWebhookAttempting(game: string, seq: number | undefined): void {
    if (opts.threadPerGame && round?.game === game && seq !== undefined) {
      saveRound({ ...round, webhookAttemptingSeq: seq, webhookConfirmedSeq: undefined });
    }
  }
  function markWebhookConfirmed(game: string, seq: number | undefined): void {
    if (opts.threadPerGame && round?.game === game && seq !== undefined) {
      saveRound({ ...round, webhookAttemptingSeq: seq, webhookConfirmedSeq: seq });
    }
  }
  function clearWebhookAttempting(game: string, seq: number | undefined): void {
    if (opts.threadPerGame && round?.game === game && seq !== undefined
      && (round.webhookAttemptingSeq === seq || round.webhookConfirmedSeq === seq)) {
      saveRound({
        ...round,
        ...(round.webhookAttemptingSeq === seq ? { webhookAttemptingSeq: undefined } : {}),
        ...(round.webhookConfirmedSeq === seq ? { webhookConfirmedSeq: undefined } : {}),
      });
    }
  }
  function recordWebhookUnknown(game: string, seq: number | undefined, why: string, advanceSeq = false): void {
    if (opts.threadPerGame && round?.game === game && seq !== undefined) {
      const unknown = round.webhookUnknownSeqs?.includes(seq)
        ? round.webhookUnknownSeqs
        : [...(round.webhookUnknownSeqs ?? []), seq];
      saveRound({
        ...round,
        ...(advanceSeq ? { seq: Math.max(round.seq, seq) } : {}),
        ...(round.webhookAttemptingSeq === seq ? { webhookAttemptingSeq: undefined } : {}),
        ...(round.webhookConfirmedSeq === seq ? { webhookConfirmedSeq: undefined } : {}),
        webhookUnknownSeqs: unknown,
      });
    }
    log(`[referee] 对局 ${game} webhook${seq !== undefined ? `（seq=${seq}）` : ''}发送结果未知（${why}），不转文字也不重复发送`);
  }
  const routeFor = (game: string | undefined): string | undefined => {
    if (round && round.game === game) {
      if (round.route === 'thread') return round.group;
      if (round.route === 'parent') return opts.groupId;
      return undefined;
    }
    if (!opts.threadPerGame || !game || st.game?.status === 'lobby') return opts.groupId;
    return undefined;
  };
  const gameGroup = () => routeFor(st.game?.id);
  const textMessage = (text: string) => [{ type: 'text', data: { text } }];
  const sendRound = (v: Voice, message: unknown, group = gameGroup(), strict = false, line?: NpcLine) => {
    if (group !== undefined) return sendGroupAs(v, message, group, strict, line);
    if (strict) return Promise.reject(new Error('未确认本局投递目标'));
    return Promise.resolve();
  };
  const parentText = (v: Voice, text: string) => sendGroupAs(v, textMessage(text));
  const threadName = (game: string) => '桌游 · ' + game;

  async function parentNotice(v: Voice, current: RoundState, key: 'announced' | 'resultAnnounced', text: string): Promise<RoundState> {
    if (current[key] === 'sent' || current[key] === 'unknown') return current;
    if (current[key] === 'attempting' || current[key] === true) {
      // After restart there is no proof that an in-flight (or legacy)
      // request did not reach the gateway. Do not send a duplicate.
      const unknown = { ...current, [key]: 'unknown' as const };
      saveRound(unknown);
      log('[referee] 父频道公告上次发送结果未知，不重复发送：' + current.game);
      return unknown;
    }
    if (!sendable(v).onebot.connected) throw new Error('网关未连接，父频道公告待发');
    saveRound({ ...current, [key]: 'attempting' });
    let next: RoundState;
    try {
      await sendGroupAs(v, textMessage(text), opts.groupId, true);
      next = { ...current, [key]: 'sent' };
    } catch (e) {
      // The paired Fluxer gateway contract reserves 1403/1404 for
      // confirmed rejection. It reports ambiguous upstream sends as 1503.
      if (e instanceof OneBotNotSent || (e instanceof OneBotActionError && (e.retcode === 1403 || e.retcode === 1404))) {
        // Revert to pending only when this request did not send.
        saveRound(current);
        throw e;
      }
      next = { ...current, [key]: 'unknown' };
      log('[referee] 父频道公告发送结果未知，不重复发送：' + current.game);
    }
    saveRound(next);
    return next;
  }

  async function openRound(v: Voice, game: string, start?: string): Promise<boolean> {
    if (!opts.threadPerGame) return true;
    if (opening) return opening;
    if (round && round.game !== game) return false;
    if (!round) saveRound({ game, route: 'new', seq: 0, start });
    if (round?.route === 'pending') return false;
    opening = (async () => {
      let current = round!;
      if (current.route === 'new') {
        const via = sendable(v);
        if (!via.onebot.connected) return false; // no request sent; safe to try after reconnect
        saveRound({ ...current, route: 'pending' });
        try {
          const response = await via.onebot.call('fluxer_create_thread', {
            group_id: Number(opts.groupId), name: threadName(game), private: false,
          });
          const id = String(response?.thread_group_id);
          if (!validThreadId(id)) throw new Error('网关未返回有效的独立话题串');
          current = { ...current, route: 'thread', group: String(Number(id)) };
        } catch (e) {
          if (!(e instanceof OneBotActionError && (e.retcode === 1403 || e.retcode === 1404))) {
            // The remote create may have succeeded. Never create again or fall
            // back to the parent until the operator verifies a safe target.
            log('[referee] 话题串创建未确认：暂停转发和推进；请核对网关是否已建串');
            return false;
          }
          current = { ...current, route: 'parent' };
          log('[referee] 话题串不可用（' + e.retcode + '），公开游戏留在父频道');
        }
        saveRound(current);
      }
      if (current.route === 'thread') {
        current = await parentNotice(v, current, 'announced', '🎲 开局：请到「' + threadName(game) + '」继续。');
      }
      if (current.start) {
        await sendGroupAs(v, textMessage(current.start), current.route === 'thread' ? current.group : opts.groupId, true);
        saveRound({ ...current, start: undefined });
      }
      return true;
    })();
    try {
      return await opening;
    } finally {
      opening = undefined;
    }
  }

  async function closeRound(v: Voice, game: string): Promise<void> {
    let current = round;
    if (!current || current.game !== game || !current.drained) return;
    if (current.route === 'thread') {
      current = await parentNotice(v, current, 'resultAnnounced',
        (current.summary ?? '🏁 对局已结束') + '（「' + threadName(game) + '」）');
      try {
        await sendable(v).onebot.call('fluxer_archive_thread', { thread_group_id: Number(current.group), locked: true });
      } catch (e) {
        log('[referee] 归档话题串失败：' + errMsg(e));
      }
    }
    saveRound();
  }

  const help = () =>
    `🎲 桌游指令（由程序主持，裁判不参与、不决定任何结果）：\n` +
    `${prefix} 狼人杀 | 谁是卧底 | 大话骰 | 数字炸弹 | 密封竞拍 | 彩牌接龙 | 诈牌酒馆 | 德州扑克 [人数] [选项，如 win_mode=all]  开房\n` +
    `${prefix} 开局 · ${prefix} 中止 · ${prefix} 状态 · ${prefix} 规则 狼人杀\n` +
    `报名：发「加入」；游戏中按提示在群里发指令（如「投3号」），夜间行动私聊本局裁判；猎人、狼王出局后的开枪选择也私聊（会有提示）。` +
    (voices.length > 1 || selfInPool ? `\n裁判由程序在报名的 bot（含我）里抽签决定，抽中谁就用谁的账号主持。` : '') +
    (botCommands && bots.size > 0 ? `\nbot 也可以发「${prefix} <游戏>」开房、「${prefix} 开局」开局。` : '') +
    (mainPlays ? `\n${main.name} 也会报名当玩家；抽不出别的裁判时它坐庄。` : '') +
    (autoStart > 0 ? `\n报名够人后 ${autoStart} 秒没有新人加入就自动开局；开房时写人数（如「${prefix} 狼人杀 7」）则凑满立刻开局。` : '') +
    (lobbyTimeout > 0 ? `\n人数不够时 ${fmtDuration(lobbyTimeout)} 没有新人报名，房间自动取消。` : '') +
    (keyIssuer ? `\n想接入自己的 bot：私聊 ${voiceOf(keyIssuer)?.name ?? keyIssuer} 发「申请密钥 <bot的QQ号> <bot的昵称>」。` : '') +
    (cityOn ? `\n想进晴空都：发「${cityKeywords[0]}」，登录链接会私聊给你（5 分钟内有效，只能用一次，别转给别人）。` : '');

  function fmtDuration(sec: number): string {
    if (sec % 60 === 0) return `${sec / 60} 分钟`;
    return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`;
  }

  async function refreshGame(): Promise<void> {
    let retained = round?.game;
    const r = await main.engine.call('list_games', { group_id: engineGroupId, ...(retained ? { include_finished: true } : {}) });
    if (opts.threadPerGame && retained !== round?.game) return; // state changed while awaiting the list
    if (opts.threadPerGame && !Array.isArray(r.games)) throw new Error('引擎未返回有效对局列表');
    const games: Json[] = r.games ?? [];
    let g = retained ? games.find((x) => x.game_id === retained) : undefined;
    if (retained && !g) {
      // Only a successful include_finished query may evict a stale journal.
      // Do not compete with an in-flight create, send, or archive.
      if (opening || draining) return;
      log('[referee] 引擎已清理旧局，移除话题串恢复记录：' + retained);
      saveRound();
      retained = undefined;
      clearUndelivered();
      st.game = null;
      st.active = null;
      st.lastSeq = -1;
    }
    g ??= games.find((x) => x.status === 'lobby' || x.status === 'running');
    if (!g) {
      // Without include_finished, a running game can have ended since the
      // last refresh; let the in-flight loop drain it instead of clearing.
      if (opts.threadPerGame && st.game?.status === 'running' && st.active) return;
      if (st.game) log(`[referee] 对局 ${st.game.id} 已结束`);
      if (st.game) clearUndelivered();
      st.game = null;
      st.active = null;
      st.lastSeq = -1;
      return;
    }
    const fresh = st.game?.id !== g.game_id;
    if (fresh) {
      st.lastSeq = -1;
      st.lobby = { count: -1, changedAt: 0, announced: false };
      st.takeoverAt = 0;
    }
    const lobby: Json[] = g.lobby ?? [];
    st.game = {
      id: String(g.game_id),
      status: retained && g.status !== 'lobby' ? 'running' : g.status,
      host: String(g.host ?? ''),
      players: Number(g.players ?? 0),
      min: Number(g.min_players ?? 0),
      max: Number(g.max_players ?? 0),
      ...(g.seats ? { seatMin: Number(g.seats.min) } : {}),
      target: fresh ? undefined : st.game?.target,
      refereeId: g.referee_id ? String(g.referee_id) : null,
      hostedBy: g.referee_hosted_by ? String(g.referee_hosted_by) : null,
      refereeIdleS: typeof g.referee_idle_s === 'number' ? g.referee_idle_s : null,
      hosted: new Set(lobby.filter((e) => e.hosted).map((e) => String(e.id))),
      lobbyIds: new Set(lobby.map((e) => String(e.id))),
      lobbyPref: new Map(lobby.map((e) => [String(e.id), String(e.join_as ?? 'player')])),
      mainIsPlayer:
        g.status === 'lobby'
          ? mainPlays && lobby.some((e) => String(e.id) === main.id && e.join_as !== 'referee')
          : (!fresh && st.game?.mainIsPlayer) || false,
    };
    if (g.status === 'lobby') {
      // 别人开的房（比如 bot 自己调 create_game）：主账号也要报名，否则没法替真人登记「加入」。
      // 主账号参赛模式下报「都行」（抽中当裁判，没抽中就上场；抽不出别的裁判时 ensureReferee 改回裁判）
      if (!follower && !st.game.lobbyIds.has(main.id)) {
        const as = mainPlays ? 'either' : 'referee';
        const j = await main.engine.call('join_game', { game_id: g.game_id, join_as: as });
        log(`[referee] 已以${mainPlays ? '玩家或裁判' : '裁判'}身份加入 ${g.game_id}`);
        st.game.lobbyIds.add(main.id);
        st.game.lobbyPref.set(main.id, as);
        if (mainPlays) {
          st.game.mainIsPlayer = true;
          st.game.players += 1;
        }
        if (j.group_message) await say(j.group_message);
      }
      await offerVoices();
    } else {
      // 本局裁判是我的账号，且没有别的进程在代行（没登记过代行时 hostedBy 为空，也是我来）
      const mine = voiceOf(st.game.refereeId);
      const next = mine && (!st.game.hostedBy || st.game.hostedBy === hostId) ? mine : null;
      const key = `${st.game.id}:${st.game.refereeId}:${st.game.hostedBy ?? ''}`;
      if (next !== st.active || key !== st.noted) {
        st.active = next;
        st.noted = key;
        if (next) log(`[referee] 本局裁判 ${next.name}(${next.id}) 由本进程代行`);
        else if (mine) log(`[referee] 本局裁判 ${mine.name} 由别的进程（${st.game.hostedBy ?? '它自己'}）代行，本进程只旁观`);
        else log(`[referee] 本局裁判 ${g.referee ?? '?'} 不是本进程的账号，本进程只旁观（可候补接管）`);
      }
    }
    wake?.();
  }

  /** 向引擎登记：报名了的、本进程能替它说话的账号，抽中就由本进程代行。 */
  async function offerVoices(): Promise<void> {
    const g = st.game;
    if (!g || g.status !== 'lobby') return;
    for (const v of voices) {
      if (!v.id || g.hosted.has(v.id)) continue;
      // 主账号：默认直接进池（它是开房的嗓子）；跟随模式和参赛模式下它和别的账号一样，报名了才进池
      if (v.main && !follower && !mainPlays ? !selfInPool : !g.lobbyIds.has(v.id)) continue;
      try {
        await v.engine.call('referee_offer', { game_id: g.id, host_id: hostId });
        g.hosted.add(v.id);
        log(`[referee] 已登记 ${v.name}(${v.id}) 进裁判抽签池`);
      } catch (e) {
        if (e instanceof ToolError) log(`[referee] 登记 ${v.name} 代行失败：${e.message}`);
        else throw e;
      }
    }
  }

  /** 开局时把抽签结果画成转盘图发群里（只是展示，结果以引擎为准）。 */
  async function postWheel(draw: Json | null | undefined, gameId: string): Promise<void> {
    if (!wheelImage || !draw || !Array.isArray(draw.candidates) || draw.candidates.length < 2) return;
    const names: string[] = draw.candidates.map((c: Json) => String(c.name ?? c.id));
    const picked = draw.candidates.findIndex((c: Json) => String(c.id) === String(draw.picked));
    if (picked < 0) return;
    try {
      const png = renderWheel({ options: names, picked, title: '抽裁判', footer: `程序抽签 · 对局 ${gameId}`, fontPath: opts.wheelFont });
      await sendRound(main, [{ type: 'image', data: { file: `base64://${png.toString('base64')}` } }]);
    } catch (e) {
      log(`[referee] 转盘图没画出来：${errMsg(e)}`);
    }
  }

  /** 开局（指令或自动）。 */
  async function startNow(why: string): Promise<void> {
    if (!st.game || st.game.status !== 'lobby') return;
    await ensureReferee();
    await offerVoices();
    log(`[referee] 开局 ${st.game.id}（${why}）`);
    const game = st.game.id;
    const r = await main.engine.call('start_game', { game_id: game });
    if (opts.threadPerGame) {
      // Refresh is still required if the gateway cannot create a thread.
      try {
        if (await openRound(main, game, r.group_message ? String(r.group_message) : undefined)) {
          await postWheel(r.referee_draw, game);
        }
      } finally {
        await refreshGame();
      }
    } else {
      await postWheel(r.referee_draw, game);
      if (r.group_message) await parentText(main, String(r.group_message));
      await refreshGame();
    }
  }

  /**
   * 开局前的人数核算。主账号参赛模式下，若除主账号外抽不出裁判（没有别的候选，或抽走一个玩家后人数不够），
   * 主账号就得坐庄：它报名了玩家的话，有效人数要减一。
   */
  function plan(g: CurrentGame): { effective: number; mainSitsOut: boolean } {
    if (!mainPlays) return { effective: g.players, mainSitsOut: false };
    const otherCandidate = [...g.lobbyIds].some((id) => {
      if (id === main.id) return false;
      const pref = g.lobbyPref.get(id);
      if (pref === 'referee' || pref === 'either') return true;
      return g.hosted.has(id) && g.players - 1 >= (g.seatMin ?? g.min);
    });
    const mainSitsOut = !otherCandidate;
    return { effective: g.players - (mainSitsOut && g.mainIsPlayer ? 1 : 0), mainSitsOut };
  }

  /** 主账号参赛模式：开局前抽不出别的裁判时，把主账号改成裁判候选（它这局坐庄）。 */
  async function ensureReferee(): Promise<void> {
    const g = st.game;
    if (!mainPlays || !g || g.status !== 'lobby') return;
    const { mainSitsOut } = plan(g);
    if (!mainSitsOut) return;
    const wasPlayer = g.mainIsPlayer;
    await main.engine.call('join_game', { game_id: g.id, join_as: 'referee' });
    g.lobbyIds.add(main.id);
    g.lobbyPref.set(main.id, 'referee');
    g.mainIsPlayer = false;
    if (wasPlayer) {
      g.players -= 1;
      log(`[referee] 抽不出别的裁判，${main.name} 退出玩家席改当裁判`);
      await say(`人数只够开局、抽不出别的裁判：${main.name} 这局不玩了，坐庄当裁判。`);
    } else {
      log(`[referee] 已以裁判身份加入 ${g.id}`);
    }
  }

  /** 自动开局：报名够人且一段时间没有新人就开；凑满目标人数或上限立刻开。人数不够且长时间没人报名则取消房间。 */
  async function maybeAutoStart(): Promise<void> {
    const g = st.game;
    if (!g || g.status !== 'lobby') return;
    const now = Date.now();
    if (g.players !== st.lobby.count) st.lobby = { count: g.players, changedAt: now, announced: false };
    const { effective } = plan(g);
    if (effective < g.min) {
      if (lobbyTimeout > 0 && now - st.lobby.changedAt >= lobbyTimeout * 1000) {
        log(`[referee] 房间 ${g.id} 报名 ${fmtDuration(lobbyTimeout)} 没凑够人，取消`);
        await main.engine.call('abort_game', { game_id: g.id, reason: `报名 ${fmtDuration(lobbyTimeout)} 没凑够人` });
        await say(`⌛ 房间 ${g.id} 报名 ${fmtDuration(lobbyTimeout)} 只有 ${effective} 人（最少 ${g.min} 人），已取消。想玩再发「${prefix} <游戏>」开房。`);
        await refreshGame();
      }
      return;
    }
    if (autoStart <= 0) return;
    if ((g.target && effective >= g.target) || (g.max > 0 && effective >= g.max)) return startNow(`已凑满 ${effective} 人`);
    if (!st.lobby.announced) {
      st.lobby.announced = true;
      await say(`已有 ${effective} 人报名（最少 ${g.min} 人）。${autoStart} 秒内没有新人加入就自动开局；发「${prefix} 开局」可以立即开始。`);
      return;
    }
    if (now - st.lobby.changedAt >= autoStart * 1000) await startNow(`${effective} 人报名，${autoStart} 秒无人加入`);
  }

  /** 本局裁判是别的进程/别的 AI 时：它失联了就用主账号接管（引擎会核对失联时限和候补资格）。 */
  async function maybeTakeover(): Promise<void> {
    const g = st.game;
    if (!g || g.status !== 'running' || st.active || !main.id || g.refereeId === main.id || g.mainIsPlayer) return;
    if (g.refereeIdleS === null || g.refereeIdleS < 60) return;
    if (Date.now() - st.takeoverAt < 15_000) return;
    st.takeoverAt = Date.now();
    try {
      const r = await main.engine.call('referee_takeover', { game_id: g.id, host_id: hostId });
      log(`[referee] 已接管对局 ${g.id}：${r.message ?? ''}`);
      st.lastSeq = -1;
      await refreshGame();
    } catch (e) {
      if (e instanceof ToolError) log(`[referee] 暂不能接管：${e.message}`);
      else throw e;
    }
  }

  async function handleCommand(uid: string, nick: string, rest: string, fromBot = false, fromGroup = opts.groupId): Promise<void> {
    const reply = (message: unknown) => {
      if (!opts.threadPerGame) return sendGroup(message);
      if (!st.game) return fromGroup === opts.groupId ? sendGroup(message) : Promise.resolve();
      const group = gameGroup();
      if (fromGroup !== opts.groupId && fromGroup !== group) return Promise.resolve();
      return sendRound(speaker(), message, group);
    };
    const say = (text: string) => reply(textMessage(text));
    const sayTo = (user: string, text: string) => reply([
      { type: 'at', data: { qq: user } }, { type: 'text', data: { text: ' ' + text } },
    ]);
    const [head, ...tail] = rest.split(/\s+/).filter(Boolean);
    // bot 账号（--bot-commands）可以开房、开局，但不能中止别人的对局
    const canAdmin = fromBot || admins.size === 0 || admins.has(uid);
    try {
      switch (head) {
        case undefined:
        case '帮助':
        case 'help':
        case '?':
          await say(help());
          return;
        case '状态':
        case 'status': {
          await refreshGame();
          if (!st.game) {
            await say('本群现在没有对局。');
            return;
          }
          const id = st.game.id;
          const r = await main.engine.call('list_games', { group_id: engineGroupId, ...(round?.game === id ? { include_finished: true } : {}) });
          if (!st.game || st.game.id !== id) return;
          const g = (r.games ?? []).find((x: Json) => x.game_id === id) ?? {};
          await say(
            `对局 ${st.game.id}：${g.name ?? ''}，${st.game.status === 'lobby' ? '报名中' : g.status === 'ended' || g.status === 'aborted' ? '收尾中' : '进行中'}，${g.players ?? 0} 人` +
              (g.phase ? `，当前：${g.phase}` : '') +
              (g.referee ? `，裁判：${g.referee}` : '') +
              (st.game.status === 'lobby' ? `。发「加入」报名，发「${prefix} 开局」开始。` : '。'),
          );
          return;
        }
        case '规则':
        case 'rules': {
          const r = await main.engine.call('get_rules', tail[0] ? { game_type: tail[0] } : {});
          const text: string = r.rules ?? r.overview ?? JSON.stringify(r);
          await say(text.length > 900 ? `${text.slice(0, 900)}…` : text);
          return;
        }
        case '开局':
        case 'start': {
          if (!canAdmin) return void (await sayTo(uid, '只有管理员能开局。'));
          await refreshGame();
          if (!st.game) return void (await say(`本群没有报名中的对局。先发「${prefix} 狼人杀」这样的指令开房。`));
          if (st.game.status !== 'lobby') return void (await say('对局已经开始了。'));
          await startNow(`${nick} 发了开局指令`);
          return;
        }
        case '中止':
        case 'abort':
        case '结束': {
          if (!canAdmin || fromBot) return void (await sayTo(uid, '只有管理员能中止对局。'));
          await refreshGame();
          if (!st.game) return void (await say('本群没有进行中的对局。'));
          const wasLobby = st.game.status === 'lobby';
          const r = await (adminEngine ?? main.engine).call('abort_game', { game_id: st.game.id, reason: `${nick} 中止` });
          if (wasLobby) await say('已取消报名中的对局。');
          // In thread mode the engine outbox already includes the abort
          // announcement; let the same terminal drain deliver and archive it.
          else if (!opts.threadPerGame && r.group_message) await say(String(r.group_message));
          await refreshGame();
          return;
        }
        default: {
          if (!canAdmin) return void (await sayTo(uid, '只有管理员能开房。'));
          await refreshGame();
          if (st.game) return void (await say(`本群已有对局 ${st.game.id}（${st.game.status === 'lobby' ? '报名中' : '进行中'}）。发「${prefix} 中止」可以结束它。`));
          // 「/桌游 狼人杀 7 win_mode=all」：单独的数字是目标人数，其余是选项
          const target = tail.find((t) => /^\d+$/.test(t));
          let options: Record<string, unknown>;
          try {
            options = { ...(opts.defaultOptions ?? {}), ...parseOptionTokens(tail.filter((t) => !/^\d+$/.test(t))) };
          } catch {
            return void (await say('选项格式不对：用 key=value，或者一个 JSON 对象。'));
          }
          // 主账号参赛模式：开房就以「都行」报名：抽中当裁判，没抽中就上场当玩家（抽不出别人时 ensureReferee 改回裁判）
          const r = await main.engine.call('create_game', { game_type: head, group_id: engineGroupId, join_as: mainPlays ? 'either' : 'referee', options });
          const id = String(r.summary?.game_id ?? r.game_id ?? '');
          const sum = r.summary ?? {};
          st.game = {
            id,
            status: 'lobby',
            host: main.id,
            players: Number(sum.players ?? 0),
            min: Number(sum.min_players ?? 0),
            max: Number(sum.max_players ?? 0),
            ...(sum.seats ? { seatMin: Number(sum.seats.min) } : {}),
            target: target ? Number(target) : undefined,
            refereeId: null,
            hostedBy: null,
            refereeIdleS: null,
            hosted: new Set(),
            lobbyIds: new Set([main.id]),
            lobbyPref: new Map([[main.id, mainPlays ? 'either' : 'referee']]),
            mainIsPlayer: mainPlays,
          };
          st.lastSeq = -1;
          st.lobby = { count: -1, changedAt: 0, announced: false };
          st.active = null;
          log(`[referee] 已开房 ${id}（${head}${target ? `，目标 ${target} 人` : ''}）`);
          await offerVoices();
          const howStart = target
            ? `凑满 ${target} 人自动开局`
            : autoStart > 0
              ? `报名够人后 ${autoStart} 秒没有新人就自动开局`
              : `人齐后发「${prefix} 开局」`;
          await say(`${r.group_message ?? `已开房 ${id}`}\n发「加入」报名；${howStart}。`);
          // 星璃的模型可能刚在别处发过密钥：开房时再同步一次，免得新 bot 的「加入」被当成真人报名
          if (keyIssuer) {
            try {
              await syncIssuedBots();
            } catch (e) {
              log(`[keys] 同步已发放密钥失败：${errMsg(e)}`);
            }
          }
          // 只有被 @ 才会醒来的聊天 bot：点名请它们报名
          if (bots.size > 0) {
            await sendGroup([
              ...[...bots].flatMap((qq) => [
                { type: 'at', data: { qq } },
                { type: 'text', data: { text: ' ' } },
              ]),
              { type: 'text', data: { text: `AI 玩家请调用 join_game(game_id="${id}", join_as="player") 报名。` } },
            ]);
          }
          return;
        }
      }
    } catch (e) {
      if (e instanceof ToolError) await say(`⚠️ ${e.message}`);
      else throw e;
    }
  }

  // ───────── 密钥发放（私聊发放账号） ─────────

  const KEY_CMD_RE = /^(申请密钥|撤销密钥|密钥列表|密钥帮助|密钥)(\s|$)/u;
  const keyHelp = () =>
    `🔑 密钥指令（私聊我）：\n` +
    `申请密钥 <bot的QQ号> <bot的昵称>  给你的 bot 发一把接入密钥（bot 要先进群 ${opts.groupId}）\n` +
    `撤销密钥 <bot的QQ号>  作废你申请的密钥\n` +
    `接入指南：https://github.com/Gengetau/bot-game-mcp/blob/main/docs/ONBOARDING.md`;

  /** 某个 QQ 号是不是本群成员（OneBot 查不到就当不是） */
  async function inGroup(v: Voice, id: string): Promise<boolean> {
    try {
      const r = await v.onebot.call('get_group_member_info', { group_id: Number(opts.groupId), user_id: Number(id), no_cache: true });
      return Boolean(r);
    } catch {
      return false;
    }
  }

  /** 密钥相关的调用：引擎重启后旧会话会失效，传输层失败时重连再试一次 */
  async function keyCall(name: string, args: Record<string, unknown> = {}): Promise<Json> {
    try {
      return await keyEngine().call(name, args);
    } catch (e) {
      if (!(e instanceof TransportError)) throw e;
      log(`[keys] ${errMsg(e)}，重连后重试`);
      return keyEngine().call(name, args);
    }
  }

  /** 引擎里已发放的密钥对应的 QQ 号并进 bots（开房时会 @ 它们，它们的群消息也不转交） */
  async function syncIssuedBots(): Promise<void> {
    const r = await keyCall('list_keys');
    // 只收 QQ 号：引擎里也有不对应 QQ 账号的密钥（如对局复盘用的 gamerecap），@ 它们 OneBot 会拒发
    const ids = (r.keys ?? []).map((k: Json) => String(k.id)).filter((id: string) => /^\d+$/.test(id) && !myIds().has(id));
    for (const id of ids) bots.add(id);
    log(`[keys] 已发放密钥的 bot：${ids.length ? ids.join('、') : '无'}`);
  }

  async function handleKeyCommand(v: Voice, uid: string, nick: string, body: string): Promise<void> {
    const reply = (t: string) => sendPrivateAs(v, uid, t);
    const [head, ...tail] = body.split(/\s+/).filter(Boolean);
    const isAdmin = admins.has(uid);
    const idOk = (id: string | undefined): id is string => Boolean(id && /^[\w.:-]{1,32}$/u.test(id));
    try {
      switch (head) {
        case '申请密钥': {
          const botId = tail[0];
          const name = sanitizeNick(tail.slice(1).join(' ')) || (botId === uid ? nick : '');
          if (!idOk(botId)) return void (await reply(`格式：申请密钥 <bot的QQ号> <bot的昵称>`));
          if (!name) return void (await reply(`还差 bot 的群昵称：申请密钥 ${botId} <昵称>`));
          if (myIds().has(botId)) return void (await reply('这是裁判自己的账号，不需要申请。'));
          if (!isAdmin) {
            if (!(await inGroup(v, uid))) return void (await reply(`你不在群 ${opts.groupId} 里，不能申请。`));
            if (botId !== uid && !(await inGroup(v, botId))) return void (await reply(`QQ ${botId} 不在群 ${opts.groupId} 里：先把 bot 拉进群再申请。`));
            const mine = ((await keyCall('list_keys')).keys ?? []).filter((k: Json) => String(k.owner ?? '') === uid && String(k.id) !== botId);
            if (mine.length >= maxKeys) return void (await reply(`你已经申请了 ${mine.length} 把密钥，最多 ${maxKeys} 把。先「撤销密钥 <QQ号>」再申请。`));
          }
          const r = await keyCall('issue_key', { qq_id: botId, name, owner: uid, ...(isAdmin ? { force: true } : {}) });
          bots.add(botId);
          await reply(
            `✅ 已给 ${name}(${botId}) 发放密钥${r.rotated ? '（旧密钥已作废）' : ''}：\n${r.key}\n\n` +
              `引擎地址：${publicUrl}\n请求头：Authorization: Bearer ${r.key}\n` +
              `自检：bot-game-check --url ${publicUrl} --key ${r.key} --group ${engineGroupId}\n` +
              `接入指南：https://github.com/Gengetau/bot-game-mcp/blob/main/docs/ONBOARDING.md\n` +
              `密钥只发这一次，别转给别人；再发一次「申请密钥」会作废旧的，「撤销密钥 ${botId}」可以作废。`,
          );
          log(`[keys] 给 ${name}(${botId}) 发了密钥，申请人 ${nick}(${uid})${r.rotated ? '，旧密钥作废' : ''}`);
          return;
        }
        case '撤销密钥': {
          const botId = tail[0];
          if (!idOk(botId)) return void (await reply('格式：撤销密钥 <bot的QQ号>'));
          const keys: Json[] = (await keyCall('list_keys')).keys ?? [];
          const entry = keys.find((k) => String(k.id) === botId);
          if (!entry) return void (await reply(`QQ ${botId} 没有发放过密钥。`));
          if (!isAdmin && String(entry.owner ?? '') !== uid) return void (await reply(`QQ ${botId} 的密钥不是你申请的。`));
          await keyCall('revoke_key', { qq_id: botId });
          bots.delete(botId);
          await reply(`已作废 ${entry.name}(${botId}) 的密钥。`);
          log(`[keys] ${nick}(${uid}) 作废了 ${entry.name}(${botId}) 的密钥`);
          return;
        }
        case '密钥列表': {
          if (!isAdmin) return void (await reply('只有管理员能看密钥列表。'));
          const keys: Json[] = (await keyCall('list_keys')).keys ?? [];
          await reply(keys.length ? keys.map((k) => `${k.name}(${k.id}) 申请人 ${k.owner ?? '?'}`).join('\n') : '还没有发放过密钥。');
          return;
        }
        default:
          await reply(keyHelp());
      }
    } catch (e) {
      if (e instanceof ToolError) await reply(`❌ ${e.message.replace(/^(issue_key|revoke_key|list_keys)：/, '')}`);
      else {
        log(`[keys] 处理「${head}」失败：${errMsg(e)}`);
        await reply('引擎暂时联系不上，稍后再试。');
      }
    }
  }

  /** 转交真人消息：报名阶段用主账号，进行中用本局裁判账号（带 host_id）。 */
  async function relay(uid: string, nick: string, cq: string, channel: 'group' | 'private'): Promise<Json | null> {
    // 别人刚开的房，本进程可能还没刷新到：先刷新一次，免得开房后马上发的「加入」被丢掉
    if (!st.game && channel === 'group' && !follower) await refreshGame();
    const g = st.game;
    if (!g) return null;
    if (g.status === 'lobby') {
      if (channel === 'private' || follower) return null;
      return main.engine.call('relay_human_message', { game_id: g.id, qq_id: uid, nickname: nick, text: cq, channel });
    }
    if (!st.active) return null; // 本局裁判不是我的账号：它的进程会转交
    return st.active.engine.call('relay_human_message', { game_id: g.id, qq_id: uid, nickname: nick, text: cq, channel, host_id: hostId });
  }

  async function handleGroup(uid: string, nick: string, cq: string, fromGroup: string): Promise<void> {
    const plain = cqToPlain(cq);
    if (plain.startsWith(prefix)) return follower ? undefined : handleCommand(uid, nick, plain.slice(prefix.length).trim(), false, fromGroup);
    if (opts.threadPerGame && fromGroup !== gameGroup()) return;
    const r = await relay(uid, nick, cq, 'group');
    if (!r || !st.game) return;
    if (st.game.status === 'lobby') {
      if (r.accepted && r.message) await say(r.message);
      else if (r.recognized && /join_game/.test(String(r.message ?? ''))) {
        bots.add(uid); // 引擎说它持有密钥：以后它的群消息不再当真人转交
        await sayTo(uid, String(r.message));
      }
      return;
    }
    if (r.recognized && !r.accepted && r.message) {
      await sendRound(speaker(), [
        { type: 'at', data: { qq: uid } },
        { type: 'text', data: { text: ` ${r.message}` } },
      ]);
    }
  }

  async function handlePrivate(uid: string, nick: string, cq: string): Promise<void> {
    if (!st.game || st.game.status !== 'running' || (opts.threadPerGame && !gameGroup())) return;
    const r = await relay(uid, nick, cq, 'private');
    if (r?.recognized) log(`[referee] 私聊指令 ${uid}：${r.accepted ? '已接受' : '未生效'}`);
  }

  // ───────── 晴空都：登录链接 ─────────

  /**
   * 严格版私聊：好友发不出去就带群号走临时会话，仍然失败返回 false。
   * 登录链接是凭证，不能像身份牌那样存起来以后补发（等发出去时票据早过期了），所以不进 undelivered。
   */
  async function sendPrivateStrict(v: Voice, userId: string, text: string): Promise<boolean> {
    let ok = false;
    await enqueue(async () => {
      const via = sendable(v);
      const message = [{ type: 'text', data: { text } }];
      try {
        try {
          await via.onebot.call('send_private_msg', { user_id: Number(userId), message });
        } catch {
          await via.onebot.call('send_private_msg', { user_id: Number(userId), group_id: Number(opts.groupId), message });
        }
        ok = true;
      } catch (e) {
        // 只记失败原因，不记消息内容（里面有登录链接）
        log(`[city] 私聊 ${userId} 发送失败：${errMsg(e)}`);
      }
      await pause(sendGap);
    });
    return ok;
  }

  /**
   * 真人要晴空都登录链接。号码和昵称只来自消息事件本身（uid / nick），绝不解析消息文本中的号码；
   * 链接只私聊发给本人，群内只回提示，日志脱敏不印票据与完整链接。
   */
  async function handleCity(v: Voice, uid: string, nick: string, channel: 'group' | 'private'): Promise<void> {
    const reply = (t: string): Promise<void> => (channel === 'group' ? sayTo(uid, t) : sendPrivateAs(v, uid, t));
    const now = Date.now();
    const last = cityAsked.get(uid);
    if (last && now - last.at < cityCooldownMs) {
      if (!last.noticed) {
        last.noticed = true;
        const secs = Math.max(1, Math.ceil((cityCooldownMs - (now - last.at)) / 1000));
        await reply(last.refused ? `刚才没能给你签发晴空都登录链接，${secs} 秒后再来问。` : `刚给你发过晴空都登录链接了，${secs} 秒后再来要。`);
      }
      return;
    }
    if (cityAsked.size > 2000) for (const [k, x] of cityAsked) if (now - x.at >= cityCooldownMs) cityAsked.delete(k);
    cityAsked.set(uid, { at: now, noticed: false });
    try {
      if (channel === 'private' && cityNeedMember && !admins.has(uid) && !(await inGroup(v, uid))) {
        return void (await reply(`你不在群 ${opts.groupId} 里，不能领取晴空都的登录链接。`));
      }
      const name = sanitizeNick(nick) || uid;
      const r = await main.engine.call('city_issue_ticket', { user_id: uid, name });
      const link = String(r.url ?? r.ticket ?? '');
      if (!link) throw new ToolError('引擎没有返回登录链接');
      const body = r.url
        ? `🌤️ 晴空都登录链接（5 分钟内有效，只能用一次，别转发给别人）：\n${link}`
        : `🌤️ 晴空都登录票据（5 分钟内有效，只能用一次，别转发给别人；服务器没配置公网地址，到晴空都页面粘贴这串票据登录）：\n${link}`;
      const sent = await sendPrivateStrict(channel === 'private' ? v : main, uid, body);
      if (sent) {
        log(`[city] 已给 ${nick}(${uid}) 私聊登录链接`);
        if (channel === 'group') await sayTo(uid, '晴空都登录链接已私聊发给你（5 分钟内有效，只能用一次）。');
      } else {
        cityAsked.set(uid, { at: now - Math.max(0, cityCooldownMs - 10_000), noticed: false });
        if (channel === 'group') {
          await sayTo(
            uid,
            '私聊没发过去：请先加我为好友，或点我头像发起一次临时会话、随便发一句话，再发一次「' + cityKeywords[0] + '」。链接不会发在群里。',
          );
        }
      }
    } catch (e) {
      if (e instanceof ToolError && e.code === 'TOOL_NOT_FOUND') {
        cityAsked.delete(uid);
        log('[city] 引擎没有开晴空都（没有 city_issue_ticket 工具）');
        if (cityWhenOff === 'reply') await reply('晴空都还没开。');
      } else if (e instanceof ToolError) {
        log(`[city] 签发登录链接被引擎拒绝（${e.code ?? '?'}）：${e.message}`);
        const asked = cityAsked.get(uid);
        if (asked) asked.refused = true;
        await reply(`⚠️ ${e.message.replace(/^city_issue_ticket：/, '')}`);
      } else {
        cityAsked.delete(uid);
        log(`[city] 签发登录链接失败：${errMsg(e)}`);
        await reply('引擎暂时联系不上，稍后再试。');
      }
    }
  }

  let poll: ReactionPoll | undefined;
  // 收到的消息按先后顺序处理，避免乱序转交
  let inbound: Promise<void> = Promise.resolve();
  async function updatePoll(active: Voice, game: string, r: Json, group: string): Promise<void> {
    if (!r.reaction_vote || r.finished) poll = undefined;
    else if (opts.reactionVote && (poll?.game !== game || poll.ballot.phase_id !== r.reaction_vote.phase_id)) {
      const ballot = r.reaction_vote;
      const args = { game_id: game, phase_id: ballot.phase_id, host_id: hostId };
      const startedAt = performance.now();
      const setup = await active.engine.call('referee_reaction_publication',
        { ...args, generation: ballot.generation, operation: 'begin' });
      if (setup.accepted) {
        poll = new ReactionPoll(game, ballot, setup.generation, setup.replaced);
        try {
          await poll.publish(group, (action, params) => {
            const remaining = setup.setup_ms - (performance.now() - startedAt);
            if (remaining <= 0) throw new Error('按钮发布时间已到');
            return active.onebot.call(action, params, Math.min(remaining, 15_000));
          });
        } catch (e) {
          log(`[referee] 表情按钮不可用：${errMsg(e)}`);
          const recovery = setup.replaced ? '旧页表情票已作废，请重新投票。' : '';
          await sendGroupAs(active, recovery + '按钮发布不全，本页已收表情票有效，可用原按钮撤票；请按本轮文字提示投票，文字票优先。', group);
        }
        await active.engine.call('referee_reaction_publication',
          { ...args, generation: setup.generation, operation: 'finish' });
      }
    }
  }

  async function deliverStep(active: Voice, game: string, r: Json, group?: string): Promise<void> {
    if (nightMute) await updateQuiet(active, r.finished ? [] : r.quiet_ids);
    // 网页舞台：游戏不在群里进行，旁观者随便聊；改管参赛 bot 别在群里说话
    updateWeb(r);
    updateTurn(r);
    if (spectatorMute) await updateSpectators(active, r.finished || r.stage === 'web' ? [] : r.participant_ids);
    for (const d of r.deliveries ?? []) {
      const prior = opts.threadPerGame ? round!.seq : st.lastSeq;
      if (typeof d.seq === 'number' && d.seq <= prior) continue;
      const summary = opts.threadPerGame && round?.game === game
        ? (d.to === 'group' && d.category === 'announce' && typeof d.text === 'string'
          && (d.text.startsWith('🏁 游戏结束！') || d.text.startsWith('⛔ 对局 '))
          ? d.text.split('\n', 1)[0] : round.summary)
        : undefined;
      if (opts.threadPerGame && round?.game === game && typeof d.seq === 'number') {
        if (round.webhookConfirmedSeq === d.seq) {
          st.lastSeq = d.seq;
          saveRound({
            ...round,
            seq: d.seq,
            summary,
            ...(round.webhookAttemptingSeq === d.seq ? { webhookAttemptingSeq: undefined } : {}),
            webhookConfirmedSeq: undefined,
          });
          continue;
        }
        if (round.webhookUnknownSeqs?.includes(d.seq)) {
          st.lastSeq = d.seq;
          saveRound({
            ...round,
            seq: d.seq,
            summary,
            ...(round.webhookAttemptingSeq === d.seq ? { webhookAttemptingSeq: undefined } : {}),
            ...(round.webhookConfirmedSeq === d.seq ? { webhookConfirmedSeq: undefined } : {}),
          });
          continue;
        }
        if (round.webhookAttemptingSeq === d.seq) {
          st.lastSeq = d.seq;
          recordWebhookUnknown(game, d.seq, '重启前在途', true);
          continue;
        }
      }
      if (!opts.threadPerGame && typeof d.seq === 'number') st.lastSeq = d.seq;
      await deliver(active, d, game, group);
      if (opts.threadPerGame && typeof d.seq === 'number') {
        st.lastSeq = d.seq;
        if (round?.game === game) {
          saveRound({
            ...round,
            seq: d.seq,
            summary,
            ...(round.webhookAttemptingSeq === d.seq ? { webhookAttemptingSeq: undefined } : {}),
            ...(round.webhookConfirmedSeq === d.seq ? { webhookConfirmedSeq: undefined } : {}),
          });
        }
      }
    }
  }

  function onEvent(v: Voice, ev: Json): void {
    if (ev.post_type === 'notice' && ev.notice_type === 'group_msg_emoji_like' && poll &&
        st.active === v && st.game?.id === poll.game && String(ev.group_id) === gameGroup()) {
      const uid = String(ev.user_id);
      if (bots.has(uid) || myIds().has(uid) || !Array.isArray(ev.likes)) return;
      const current = poll;
      const group = String(ev.group_id);

      for (const like of ev.likes) {
        const reaction = current.reaction(uid, ev.message_id, like?.emoji_id, ev.is_add);
        if (!reaction) continue;
        const job = async () => {
          if (poll !== current || st.active !== v || gameGroup() !== group) return;
          const result = await v.engine.call('relay_human_message', { game_id: current.game, qq_id: uid, channel: 'group', text: '',
            host_id: hostId, reaction: { ...reaction, generation: current.generation } });
          if (!result.accepted) {
            void sendGroupAs(v, '本次表情投票未计入：' + result.message, group)
              .catch(e => log(`[referee] 拒票提示发送失败：${errMsg(e)}`));
          }
        };
        inbound = inbound.then(job, job).catch(e => log(`[referee] 表情投票失败：${errMsg(e)}`));
      }
      return;
    }
    if (ev.post_type !== 'message') return;
    const uid = String(ev.user_id ?? '');
    if (!uid) return;
    const fromGroup = ev.message_type === 'group' ? String(ev.group_id) : undefined;
    const parent = fromGroup === opts.groupId;
    const gameplay = fromGroup !== undefined && fromGroup === gameGroup();
    const nick = String(ev.sender?.card || ev.sender?.nickname || uid).trim() || uid;
    if (gameplay) {
      lastGroupPost.set(uid, Date.now());
      if (st.active && turn.ids.has(uid) && !web.ids.has(uid)) maybeRemindTurn(st.active, uid, nick, ev.message ?? ev.raw_message ?? '');
    }
    if (gameplay && st.active && web.ids.has(uid) && !admins.has(uid)) {
      // 网页舞台：参赛 bot 在群里说话（可能把私密信息说给别的参赛 bot 听）→ 撤回 + 提醒。指令和镜像发言不算
      const plain = cqToPlain(segmentsToCq(ev.message ?? ev.raw_message ?? ''));
      if (!plain.startsWith(prefix) && !isMirrorEcho(uid, plain) && !isCityText(plain)) {
        if (dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${Date.now()}`}`)) return;
        const via = st.active;
        const job = () => punishWebTalk(via, uid, nick, ev.message_id);
        inbound = inbound.then(job, job).catch((e) => log(`[referee] 网页舞台撤回失败：${errMsg(e)}`));
        return;
      }
    }
    if (
      nightMute &&
      ev.message_type === 'group' &&
      gameplay &&
      st.active &&
      quiet.ids.has(uid) &&
      Date.now() >= quiet.activeAt
    ) {
      if (dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${Date.now()}`}`)) return;
      const via = st.active;
      const target = { game: st.game?.id, group: fromGroup! };
      const job = () => punishQuiet(via, uid, nick, ev.message_id, target);
      inbound = inbound.then(job, job).catch((e) => log(`[referee] 夜间禁言失败：${errMsg(e)}`));
      return;
    }
    const cq = segmentsToCq(ev.message ?? ev.raw_message ?? '');
    if (
      spectatorMute &&
      ev.message_type === 'group' &&
      gameplay &&
      st.active &&
      spect.ids.size > 0 &&
      !admins.has(uid) &&
      !spect.ids.has(uid) &&
      !myIds().has(uid) &&
      !cqToPlain(cq).startsWith(prefix) &&
      !isCityText(cqToPlain(cq))
    ) {
      if (dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${Date.now()}`}`)) return;
      const via = st.active;
      const target = { game: st.game?.id, group: fromGroup! };
      const job = () => punishSpectator(via, uid, nick, ev.message_id, target);
      inbound = inbound.then(job, job).catch((e) => log(`[referee] 旁观禁言失败：${errMsg(e)}`));
      return;
    }
    if (ev.message_type === 'private' && undelivered.has(uid)) flushUndelivered(uid);
    let job: () => Promise<void>;
    const plainText = cqToPlain(cq);
    const keyBody = keyIssuer && ev.message_type === 'private' && v.id === keyIssuer && !myIds().has(uid) ? stripPrefix(cqToPlain(cq)) : null;
    const humanEligible =
      /^\d{1,20}$/.test(uid) &&
      !bots.has(uid) &&
      !myIds().has(uid) &&
      ((ev.message_type === 'group' && String(ev.group_id) === opts.groupId) || ev.message_type === 'private');
    const cityAsk = cityOn && humanEligible && isCityText(plainText);
    if (keyBody !== null && KEY_CMD_RE.test(keyBody)) {
      job = () => handleKeyCommand(v, uid, nick, keyBody);
    } else if (cityAsk) {
      if (ev.message_type === 'group' && dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${cq}`}`)) return;
      const channel = ev.message_type === 'group' ? 'group' : 'private';
      job = () => handleCity(v, uid, nick, channel);
    } else if (bots.has(uid)) {
      // bot 账号的话从不转交；开了 --bot-commands 才认它们的「/桌游」指令（跟随模式不响应任何指令）。
      // 先于「自己的账号」判断：玩家 bot 往往同时是本进程的嗓子账号，它们自己说的话也要能当指令
      if (!botCommands || follower || ev.message_type !== 'group' || String(ev.group_id) !== opts.groupId) return;
      const plain = cqToPlain(cq);
      if (!plain.startsWith(prefix)) return;
      if (dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${cq}`}`)) return;
      job = () => handleCommand(uid, nick, plain.slice(prefix.length).trim(), true);
    } else if (myIds().has(uid)) {
      return; // 本进程自己账号发的话
    } else if (ev.message_type === 'group') {
      if (!gameplay && !(parent && plainText.startsWith(prefix))) return;
      if (dedupe(`${ev.group_id}:${ev.message_id ?? `${uid}:${cq}`}`)) return;
      const game = st.game?.id;
      job = async () => {
        if (!parent && (st.game?.id !== game || gameGroup() !== fromGroup)) return;
        await handleGroup(uid, nick, cq, fromGroup!);
      };
    } else if (ev.message_type === 'private') {
      // 夜间行动是私聊「本局裁判」：只认发给正在主持的那个账号的私聊
      if (st.active && v !== st.active) return;
      job = () => handlePrivate(uid, nick, cq);
    } else return;
    inbound = inbound.then(job, job).catch((e) => log(`[referee] 处理消息失败：${errMsg(e)}`));
  }

  /** 撤回一条群消息；QQ 偶尔第一次撤回失败（消息刚到还没落库），隔一会儿再试，最多 3 次。 */
  async function recall(v: Voice, messageId: unknown, what: string): Promise<boolean> {
    if (messageId === undefined || messageId === null) return false;
    for (let i = 0; i < RECALL_TRIES; i++) {
      if (i > 0) await new Promise((res) => setTimeout(res, RECALL_RETRY_MS * i));
      try {
        await v.onebot.call('delete_msg', { message_id: messageId });
        return true;
      } catch (e) {
        log(`[referee] 撤回${what}失败（第 ${i + 1} 次）：${errMsg(e)}`);
      }
    }
    return false;
  }

  type ModerationTarget = { game: string | undefined; group: string };
  const moderationCurrent = (target: ModerationTarget) =>
    st.game?.id === target.game && gameGroup() === target.group;

  // Fluxer maps set_group_ban to a community-wide timeout, even given a
  // thread ID. Track only sanctions actually imposed on the parent route.
  /** 夜里说话的存活 AI 玩家：撤回 + 禁言到天亮（禁不了就提醒一次）。 */
  async function punishQuiet(v: Voice, uid: string, nick: string, messageId: unknown, target: ModerationTarget): Promise<void> {
    if (!moderationCurrent(target)) return;
    if (!quiet.ids.has(uid)) return;
    const recalled = await recall(v, messageId, `${uid} 的夜间消息`);
    if (!moderationCurrent(target)) return;
    const mayBan = target.group === opts.groupId;
    if (mayBan && quiet.muted.has(uid)) return;
    let banned = false;
    if (mayBan) {
      try {
        await v.onebot.call('set_group_ban', { group_id: Number(target.group), user_id: Number(uid), duration: 3600 });
        quiet.muted.add(uid);
        banned = true;
      } catch (e) {
        log(`[referee] 禁言 ${uid} 失败：${errMsg(e)}`);
      }
    }
    log(`[referee] ${nick}(${uid}) 夜间在群里说话：${recalled ? '已撤回' : '未撤回'}，${banned ? '已禁言' : '未禁言'}`);
    if (!banned && quiet.warned.has(uid)) return;
    quiet.warned.add(uid);
    const name = sanitizeNick(nick);
    await sendRound(v, [
      {
        type: 'text',
        data: {
          text: banned
            ? `🔇 ${name} 天黑后在群里说话，${recalled ? '消息已撤回，' : ''}禁言到天亮。`
            : `⚠️ ${name} 天黑后请不要在群里说话${recalled ? '（消息已撤回）' : ''}。`,
        },
      },
    ], target.group);
  }

  /** 轮到的 bot 在群里说话：等一会儿（它可能是先调用工具、再自己发群），还没交就 @ 它提醒一次 */
  function maybeRemindTurn(v: Voice, uid: string, nick: string, message: unknown): void {
    const plain = cqToPlain(segmentsToCq(message));
    if (plain.startsWith(prefix) || isMirrorEcho(uid, plain)) return;
    const key = turn.key;
    if (turn.reminded.has(uid)) return;
    setTimeout(() => {
      if (stopped || st.active !== v || turn.key !== key || !turn.ids.has(uid) || turn.reminded.has(uid)) return;
      turn.reminded.add(uid);
      log(`[referee] ${nick}(${uid}) 轮到它时在群里说话，但没调用工具：已提醒`);
      sendRound(v, [
        { type: 'at', data: { qq: uid } },
        { type: 'text', data: { text: ' ⏰ 轮到你了，但程序没收到：在群里直接说的话不算数。发言请调用 speak 工具（投票、行动用 act），否则到时会按超时处理。' } },
      ]).catch((e) => log(`[referee] 提醒失败：${errMsg(e)}`));
    }, TURN_REMIND_DELAY_MS).unref?.();
  }

  /** 按引擎给的 turn_ids 更新「轮到谁」；换了阶段就清空提醒记录 */
  function updateTurn(r: Json): void {
    const ph = r.phase as Json | null | undefined;
    const key = ph ? `${ph.key}|${ph.round}|${ph.title}` : '';
    if (key !== turn.key) {
      turn.key = key;
      turn.reminded.clear();
    }
    turn.ids = new Set(r.finished || !Array.isArray(r.turn_ids) ? [] : r.turn_ids.map(String));
  }

  /** 这条群消息是不是本进程刚用 bot 本人的号发出的镜像发言 */
  function isMirrorEcho(uid: string, plain: string): boolean {
    const now = Date.now();
    web.sent = web.sent.filter((x) => now - x.at < MIRROR_ECHO_MS);
    const norm = (t: string) => t.replace(/\s+/g, '');
    const got = norm(plain);
    return web.sent.some((x) => {
      if (x.uid !== uid) return false;
      const want = norm(x.text);
      // QQ 偶尔改动长消息的空白、截断表情：前 30 个字对上就算
      return got === want || (want.length >= 30 && got.startsWith(want.slice(0, 30)));
    });
  }

  /**
   * 网页舞台上参赛者（bot 和真人）在群里说话：撤回；每次都私聊提醒（同一个人一分钟最多一次），
   * 群里只在第一次公开提醒（不禁言：镜像发言要用它的号发）
   */
  async function punishWebTalk(v: Voice, uid: string, nick: string, messageId: unknown): Promise<void> {
    if (!web.ids.has(uid)) return;
    const recalled = await recall(v, messageId, `参赛 bot ${uid} 的群消息`);
    log(`[referee] 网页舞台：参赛的 ${nick}(${uid}) 在群里说话，${recalled ? '已撤回' : '未撤回'}`);
    const now = Date.now();
    if (now - (web.dmAt.get(uid) ?? -Infinity) >= WEB_DM_GAP_MS) {
      web.dmAt.set(uid, now);
      const how = web.humans.has(uid) ? '发言请在你的座位网页上发（链接在我之前的私聊里，私聊我「身份」可以补发）' : '发言请用 speak 工具';
      void sendPrivateAs(
        v,
        uid,
        `⚠️ 本局在网页「灯下剧场」上进行：${how}，不要在 QQ 群里说话${recalled ? '（刚才那条已撤回）' : ''}。` +
          '群里说的话别的玩家能看到，可能泄露你的私密信息。',
      );
    }
    if (web.warned.has(uid)) return;
    web.warned.add(uid);
    const where = web.humans.has(uid) ? '发言请在你的座位网页上发' : '发言请用 speak';
    await sendRound(v, [
      { type: 'text', data: { text: `⚠️ ${sanitizeNick(nick)}：对局在网页上进行，${where}，不要在群里说话${recalled ? '（消息已撤回）' : ''}。` } },
    ]);
  }

  /** 按引擎给的 stage / participant_ids 更新网页舞台的参赛名单（不含裁判）。 */
  function updateWeb(r: Json): void {
    const ids = r.stage === 'web' && !r.finished && Array.isArray(r.participant_ids) ? r.participant_ids.map(String) : [];
    const ref = st.game?.refereeId;
    web.ids = new Set(ids.filter((id: string) => id !== ref));
    web.humans = new Set(Array.isArray(r.human_ids) ? r.human_ids.map(String).filter((id: string) => web.ids.has(id)) : []);
    if (web.ids.size === 0) {
      web.warned.clear();
      web.dmAt.clear();
    }
  }

  /** 没参加本局的人在群里插话：撤回 + 禁言到对局结束（禁不了就提醒一次）。 */
  async function punishSpectator(v: Voice, uid: string, nick: string, messageId: unknown, target: ModerationTarget): Promise<void> {
    if (!moderationCurrent(target)) return;
    if (spect.ids.size === 0 || spect.ids.has(uid)) return;
    const recalled = await recall(v, messageId, `旁观者 ${uid} 的消息`);
    if (!moderationCurrent(target)) return;
    const mayBan = target.group === opts.groupId;
    const since = spect.muted.get(uid);
    if (mayBan && since !== undefined && Date.now() - since < (SPECT_BAN_S - 60) * 1000) return;
    let banned = false;
    if (mayBan) {
      try {
        await v.onebot.call('set_group_ban', { group_id: Number(target.group), user_id: Number(uid), duration: SPECT_BAN_S });
        spect.muted.set(uid, Date.now());
        banned = true;
      } catch (e) {
        log(`[referee] 禁言旁观者 ${uid} 失败：${errMsg(e)}`);
      }
    }
    log(`[referee] 没参加本局的 ${nick}(${uid}) 在群里说话：${recalled ? '已撤回' : '未撤回'}，${banned ? '已禁言' : '未禁言'}`);
    if (quiet.warned.has(uid) || spect.warned.has(uid)) return;
    spect.warned.add(uid);
    const name = sanitizeNick(nick);
    await sendRound(v, [
      {
        type: 'text',
        data: {
          text: banned
            ? `🔇 ${name} 没有参加本局，对局中请不要插话${recalled ? '（消息已撤回）' : ''}，禁言到本局结束。`
            : `⚠️ ${name} 没有参加本局，对局中请不要插话${recalled ? '（消息已撤回）' : ''}。`,
        },
      },
    ], target.group);
  }

  /** 按引擎给的 participant_ids 更新本局参与者；对局结束（空名单）时解除所有旁观禁言。 */
  async function updateSpectators(v: Voice | null, ids: unknown): Promise<void> {
    const next = new Set(Array.isArray(ids) ? ids.map(String) : []);
    spect.ids = next;
    if (next.size === 0) spect.warned.clear();
    for (const uid of [...spect.muted.keys()]) {
      if (next.size > 0 && !next.has(uid)) continue; // 还在进行、仍是旁观者：保持禁言
      spect.muted.delete(uid);
      if (!v) continue;
      try {
        await v.onebot.call('set_group_ban', { group_id: Number(opts.groupId), user_id: Number(uid), duration: 0 });
      } catch (e) {
        log(`[referee] 解除 ${uid} 的禁言失败：${errMsg(e)}`);
      }
    }
  }

  /** 按引擎给的 quiet_ids 更新夜间禁言名单；不在名单里的解除禁言。 */
  async function updateQuiet(v: Voice | null, ids: unknown): Promise<void> {
    const next = new Set(Array.isArray(ids) ? ids.map(String) : []);
    if (next.size > 0 && quiet.ids.size === 0) quiet.activeAt = Infinity; // 发完这批消息后再开始计时
    if (next.size === 0) quiet.warned.clear();
    quiet.ids = next;
    for (const uid of [...quiet.muted]) {
      if (next.has(uid)) continue;
      quiet.muted.delete(uid);
      if (!v) continue;
      try {
        await v.onebot.call('set_group_ban', { group_id: Number(opts.groupId), user_id: Number(uid), duration: 0 });
      } catch (e) {
        log(`[referee] 解除 ${uid} 的禁言失败：${errMsg(e)}`);
      }
    }
  }

  // 同一局的卡片能力和局面消息归属同一个生命周期。
  let cards: { gameId: string; enabled: boolean; phase?: string; board?: { sender: Voice; id: string | number } } = { gameId: '', enabled: false };
  async function sendCard(action: string, sender: Voice, params: Json): Promise<Json | null> {
    let result: Json | null = null;
    await enqueue(async () => {
      try {
        result = (await sender.onebot.call(action, params)) ?? {};
      } catch (e) {
        if (e instanceof OneBotActionError &&
            (e.retcode === 1404 || (e.retcode === 1200 && e.wording === `Unsupported OneBot action: ${action}`))) {
          cards.enabled = false;
        }
        log(`[referee] ${action} 失败：${errMsg(e)}`);
      }
      await pause(sendGap);
    });
    return result;
  }

  async function updateBoard(v: Voice, step: Json, group: string): Promise<void> {
    const phase = step.phase;
    // 旧版引擎未提供 phase_id，可按显示字段识别阶段。
    const ended = step.status === 'ended' || step.status === 'aborted';
    const phaseId = step.phase_id ?? [phase?.round, phase?.key, phase?.title];
    const key = ended ? step.status : JSON.stringify([step.status, phaseId]);
    if (!cards.enabled || cards.phase === key || !step.board) return;
    const players: Json[] = step.board.players;
    const unit = step.board.score_unit ? ` ${step.board.score_unit}` : '';
    const fields = [
      { name: '阶段', value: ended ? '已结束' : String(phase?.title ?? step.status), inline: false },
      { name: '存活', value: players.filter(p => p.alive).map(p => `${p.seat}号 ${p.name}`).join('、') || '无', inline: false },
      { name: '分数', value: players.filter(p => typeof p.score === 'number')
          .map(p => `${p.name} ${p.score}${unit}`).join('、') || '暂无公开分数', inline: false },
    ];
    const embeds = [{ title: '局面卡', fields }];
    if (cards.board) {
      if (await sendCard('edit_msg', cards.board.sender, { message_id: cards.board.id, embeds })) cards.phase = key;
    } else {
      const sender = sendable(v);
      const response = await sendCard('fluxer_send_embed', sender, { group_id: group, embeds });
      if (response) {
        if (typeof response.message_id === 'string' || typeof response.message_id === 'number') {
          cards.board = { sender, id: response.message_id };
          cards.phase = key;
        } else {
          cards.enabled = false;
          log('[referee] 局面卡缺少 message_id，本局恢复文字');
        }
      }
    }
  }

  async function deliver(v: Voice, d: Json, gameId: string, group?: string): Promise<void> {
    // 网页舞台的镜像发言：能用 bot 本人的号说话，就用本人的号发原文（群里看起来就是她在说）
    if (d.to === 'group' && d.voice?.qq) {
      const own = voiceOf(String(d.voice.qq));
      if (own && own.onebot.connected) {
        const text = Array.isArray(d.voice.message) ? d.voice.message.map((x: Json) => (x?.type === 'text' ? String(x.data?.text ?? '') : '')).join('') : String(d.voice.message ?? '');
        web.sent.push({ uid: own.id, text, at: Date.now() });
        await sendRound(own, d.voice.message, group, opts.threadPerGame);
        return;
      }
    }
    // 自己发群的 bot 刚发言：等它的话真的出现在群里再发下一条（最多等到它发言后 60 秒）
    const wf = d.wait_for_post as { qq?: string; since?: number } | undefined;
    if (wf?.qq && typeof wf.since === 'number') {
      const until = wf.since + postWaitMs;
      while (!stopped && Date.now() < until && (lastGroupPost.get(String(wf.qq)) ?? 0) < wf.since - 1000) await pause(500);
    }
    if (d.to === 'group') await sendRound(v, d.message, group, opts.threadPerGame, opts.npcWebhook ? publicNpcLine(d, gameId, engineGroupId) : undefined);
    else if (d.to === 'private') {
      if (cards.enabled && d.category === 'role') {
        const embeds = [{ title: '身份牌', description: String(d.text ?? '') }];
        if (await sendCard('fluxer_send_embed', sendable(v), { user_id: d.user_id, embeds })) return;
      }
      // 带图片的私聊（剧本杀线索图）发消息段；私聊里不能 @，去掉 at 段
      const segs: Json[] = Array.isArray(d.message) ? d.message : [];
      if (segs.some((x) => x?.type === 'image')) await sendPrivateAs(v, String(d.user_id), segs.filter((x) => x?.type !== 'at'));
      else await sendPrivateAs(v, String(d.user_id), String(d.text ?? ''));
    }
  }

  const stop = () => {
    stopped = true;
    wake?.();
    for (const v of voices) {
      v.engine.abortAll();
      v.onebot.close();
    }
    adminEngine?.abortAll();
  };
  opts.signal?.addEventListener('abort', stop, { once: true });

  try {
    for (const v of voices) {
      const who = await v.engine.call('whoami');
      v.id = String(who.identity?.id ?? '');
      v.name = String(who.identity?.name ?? '');
      if (!v.id) throw new Error(`引擎没有返回${v.main ? '' : '嗓子账号的'}身份：请用 keys 模式并提供密钥。`);
      v.onebot.start();
    }
    if (keyIssuer) {
      if (!voiceOf(keyIssuer)) throw new Error(`发放密钥的账号 ${keyIssuer} 不是本进程的账号（主账号或 --voices 里的）。`);
      try {
        await syncIssuedBots();
      } catch (e) {
        throw new Error(`发放密钥的引擎会话没有管理员权限（${errMsg(e)}）：请用 --issuer-key-file 提供管理员密钥。`);
      }
    }
    log(
      `[referee] 身份 ${main.name}(${main.id})，群 ${opts.groupId}，引擎 ${opts.url}，host_id ${hostId}${follower ? '，跟随模式' : ''}${botCommands && bots.size > 0 ? '，bot 可开房' : ''}${mainPlays ? '，主账号参赛' : ''}${keyIssuer ? `，密钥由 ${voiceOf(keyIssuer)!.name}(${keyIssuer}) 发放` : ''}` +
        (voices.length > 1 ? `，嗓子账号：${voices.filter((v) => !v.main).map((v) => `${v.name}(${v.id})`).join('、')}` : ''),
    );

    let recovering = false;
    while (!stopped) {
      try {
        const cur = st.game;
        if (!cur) {
          await refreshGame();
          if (!st.game && !stopped) await idle(5000);
          continue;
        }
        if (cur.status === 'lobby') {
          await idle(3000);
          if (!stopped) await refreshGame();
          if (!stopped && !follower) await maybeAutoStart();
          continue;
        }
        const active = st.active;
        if (!active) {
          // 旁观：别的进程在主持。它失联了就接管
          await idle(10_000);
          if (!stopped) await refreshGame();
          if (!stopped && !follower) await maybeTakeover();
          continue;
        }
        if (cards.gameId !== cur.id) cards = { gameId: cur.id, enabled: Boolean(opts.embedCards) };
        const args: Json = { game_id: cur.id, wait_seconds: recovering ? 0 : stepWait, format: 'onebot', inline_images: true, host_id: hostId };
        // Resolve the route BEFORE the first step: referee_step advances
        // the engine cursor and can open the next phase.
        if (opts.threadPerGame) {
          if (!(await openRound(active, cur.id))) {
            await idle(1000);
            if (!stopped) await refreshGame();
            continue;
          }
          if (st.game?.id !== cur.id || st.active !== active) continue;
          if (round?.drained) {
            draining = true;
            try {
              await closeRound(active, cur.id);
            } finally {
              draining = false;
            }
            clearUndelivered();
            st.game = null;
            st.active = null;
            st.lastSeq = -1;
            continue;
          }
          args.since_seq = round!.seq;
        }
        if (opts.reactionVote) args.reaction_vote = true;
        if (cards.enabled) args.include_board = true;
        let r = await active.engine.call('referee_step', args, (stepWait + 40) * 1000);
        if (r.hosted) {
          // 引擎认为代行者不是我（比如 host_id 变了）：退回旁观
          log(`[referee] 引擎不接受本进程代行（${r.next_call_hint ?? ''}）`);
          await updateSpectators(active, []);
          st.active = null;
          await idle(5000);
          continue;
        }
        if (recovering && opts.threadPerGame) recovering = false;
        if (recovering) {
          recovering = false;
          // 传输失败后的第一次调用：响应若在途中丢过，引擎游标会越过没发出的消息，用 since_seq 补发
          const ds: Json[] = r.deliveries ?? [];
          const first = ds[0]?.seq as number | undefined;
          const lost = st.lastSeq >= 0 && ((first !== undefined && first > st.lastSeq + 1) || (ds.length === 0 && typeof r.last_seq === 'number' && r.last_seq > st.lastSeq));
          if (lost) {
            log(`[referee] 补发 seq>${st.lastSeq} 的消息`);
            r = await active.engine.call('referee_step', { ...args, wait_seconds: 0, since_seq: st.lastSeq }, 30_000);
          }
        }
        if (opts.threadPerGame && (st.game?.id !== cur.id || st.active !== active)) continue;
        draining = opts.threadPerGame === true;
        try {
          const target = opts.threadPerGame ? routeFor(cur.id) : undefined;
          if (opts.threadPerGame && target === undefined) throw new Error('未确认本局投递目标');
          const group = target ?? opts.groupId;
          const results = await Promise.allSettled([
            deliverStep(active, cur.id, r, target), updatePoll(active, cur.id, r, group),
          ]);
          for (const result of results) if (result.status === 'rejected') throw result.reason;
          if (cards.enabled) {
            try {
              await updateBoard(active, r, group);
            } catch (e) {
              log('[referee] 局面卡更新失败：' + errMsg(e));
            }
          }
          if (quiet.ids.size > 0 && quiet.activeAt === Infinity) quiet.activeAt = Date.now() + quietGrace;
          if (r.finished) {
            if (opts.threadPerGame && round?.game === cur.id) {
              saveRound({ ...round, drained: true });
              await closeRound(active, cur.id);
            }
            log(`[referee] 对局 ${cur.id} 结束，消息已全部发出`);
            clearUndelivered();
            st.game = null;
            st.active = null;
            st.lastSeq = -1;
          }
        } finally {
          draining = false;
        }
      } catch (e) {
        if (stopped) break;
        if (e instanceof TransportError) {
          log(`[referee] 引擎连接问题：${e.message}，1 秒后重试`);
          recovering = true;
          await idle(1000);
        } else if (e instanceof ToolError) {
          log(`[referee] 引擎拒绝：${e.message}`);
          try {
            await refreshGame();
          } catch {
            /* 下一轮再试 */
          }
          await idle(2000);
        } else {
          log(`[referee] 未预期的错误：${errMsg(e)}`);
          await idle(2000);
        }
      }
    }
  } finally {
    opts.signal?.removeEventListener('abort', stop);
    stopped = true;
    for (const v of voices) v.onebot.close();
    await sendChain;
    await Promise.all([...voices.map((v) => v.engine.drop()), adminEngine?.drop()]);
  }
}
