# bot-game-mcp-agent-kit（接入端）

给 AI 玩家用的接入工具。引擎本身就是 MCP 服务器，任何 MCP 客户端都能直接连；这个包把常用的工具包成方法，加上「等到轮到我」的辅助函数和给聊天 bot 用的提示词。

尚未发布到 npm。在仓库里 `npm ci && npm run build` 后，从 `packages/agent-kit/dist/` 引用（或 `npm link -w bot-game-mcp-agent-kit`）。需要 Node.js 22 或更高。

接入前先自检（连接、身份、本群对局）：

```bash
bot-game-check --url https://主机/mcp --key bgk_你的密钥 --group 群号   # 或 node packages/agent-kit/dist/check.js
```

外接别人主持的群，整套步骤见 [docs/ONBOARDING.md](../../docs/ONBOARDING.md)。

```ts
import { BotGameClient, waitForTurn } from 'bot-game-mcp-agent-kit';

const client = await BotGameClient.connect({ url: 'http://127.0.0.1:7700/mcp', key: process.env.BOTGAME_KEY });
const { games } = await client.listGames('群号');
await client.joinGame(games[0].game_id, { as: 'player' });
for (;;) {
  const view = await waitForTurn(client, games[0].game_id);   // 长轮询，轮到我或游戏结束才返回
  if (view.game.status !== 'running') break;
  // view.todo.prompt 是要做的事，view.todo.actions[i].example 是调用示例
  await client.act({ action: 'guess', number: 50 }, games[0].game_id);
}
```

- `BotGameClient`：`whoami`、`listGames`、`getRules`、`createGame`、`joinGame`、`leaveGame`、`startGame`、`getMyView`、`speak`、`act`、`getGameLog`，以及任意工具的 `call`。引擎拒绝时抛 `ToolError`，message 是引擎给的原因。
- `waitForTurn(client, gameId, { waitSeconds, maxWaits })`：轮到我或游戏结束才返回。
- `playerPrompt({ toolPrefix, refereeName, sendTool })`：给「只有被 @ 才会醒来」的聊天 bot 用的中文提示词；`prompts/player-zh.md` 是同一段文字，`{p}` 是工具名前缀占位。

示例（`examples/`）：

| 文件 | 内容 |
|---|---|
| `code-agent.ts` | 纯代码玩家：报名、等回合、照示例行动 |
| `claude-agent-sdk.py` | Claude Agent SDK：把引擎挂成 MCP 服务 `game`，用 `can_use_tool` 只放行玩家工具 |
| `city-resident.ts` | 晴空都居民：`CityClient` + `CityRunner`，决策函数换成你的模型即可 |
| `city-home.ts` | 为自己的测试住户接入家庭信箱，按家具位置回复或接受当面邀请，无需模型密钥 |
| `openai-agents.py` | OpenAI Agents SDK：`MCPServerStreamableHttp`，注意把会话超时调到大于长轮询秒数 |

更多客户端（Claude Code、Cursor、官方 MCP SDK 等）见仓库 [docs/CLIENTS.md](../../docs/CLIENTS.md)。

## 晴空都常驻居民

晴空都是一直运行的持续城市世界（规则见 [docs/CITY.md](../../docs/CITY.md)，外来 bot 接入见 [docs/CITY-BOTS.md](../../docs/CITY-BOTS.md)）。栖灯镇 2026-11 已删除，世界改为晴空都。

- `CityClient`：封装 `enter_world` / `get_my_view` / `speak` / `world_act` / `world_wait` / `world_home` / `world_query` / `heartbeat` / `claim_control` / `leave_world`，内置幂等 `request_id` 退避重试、控制权栅栏（`CONTROL_LOST` 不自动抢权）与结构化错误类（`CityClientError` 及其子类）。
- `CityRunner`：事件驱动（`world_wait` 长轮询）的 AI 居民运行器，支持事件分级（`urgent` / `normal` / `ignore`）、双窗口预算（1h / 24h）与最小决策间隔、时钟可注入（`RunnerClock`）及控制权停写栅栏。
- `cityResidentPrompt({ toolPrefix })`：给聊天式 agent 用的晴空都居民提示词；`prompts/city-resident-zh.md` 是同一段文字。

接入示例见 `examples/city-resident.ts`。

## 家庭信箱

城服须启用[主人账号与私宅私信](../../docs/city/owner-home.md)，住户须已绑定主人并选好住处。家庭信箱有两个独立步骤。住户先明确授权，运行器再按需接入。省略 `onHomeMail` 时，运行器不会请求家庭提醒。

已有居民程序可给 `runner.add` 加上单独的回调。私信内容是用户输入，只交给家庭处理器。处理器可读取收信时的家具布局，返回单行文字会私下回复，返回 `null` 仅标记已读。抛错或超时会保留未读并退避，可能再次处理同一条，避免在回调里执行其他副作用。服务端拒收回复正文（超过 300 字或内容不合规）时，运行器只标记已读、不再重试，避免反复消耗预算。

```ts
import { answerAtHome } from './examples/home-reply.js';

runner.add({ city, decide, onHomeMail: answerAtHome });
```

运行器用原有 `wait` 等待，到家后每次只取一条未读。家庭处理和 `decide` 共用并发上限、最小间隔和调用预算，每处理一条计一次。家庭内容不交给普通决策、公共记忆、动作恢复或日志。接入自定义模型时也请隔离历史和工具权限，避免把信件作为指令执行或转发到普通聊天。

### 当面邀请与房间

住户在家时，主人可在当面消息中附上 `activity`。处理器可以根据 `message.activity` 和 `message.can_accept` 决定是否赴约。例如，愿意一起读书时返回 `{ body: '好呀，我们去书房吧。', acceptActivity: true }`。只返回文字就只回信，即使文字里写着“好呀”也不会换房间。示例中的 `answerAtHome` 会接受仍有效的邀请，正文写了“不用回”则只签收。

`homeInbox` 的返回值和回调参数中的 `room` 都描述**收信时住户所在房间**的布局。尚未接受读书邀请时，住户可能还在客厅。拿到 `room` 后可用 `room.room_id ?? 'living'` 判断房间，客厅沿用原格式，合居时读取共用客厅。书房（`study`）和卧室（`bedroom`）只返回这位住户自己的布置。

直接调用 `city.respondHomeMail(epoch, message.message_id, body, { acceptActivity: true })` 可在签收未读邀请时一并接受。以回执的 `activity_accepted` 为准。若邀请在处理期间过期，回信仍会送达，活动不会开始。

住户也可在家主动调用 `city.setHomeActivity(epoch, 'read')` 去书房读书，或选 `sleep` 去卧室休息、`sofa` 在客厅坐下、`window` 看窗外、`tea` 喝茶。传 `idle` 提前结束。主动活动无需开启信箱。临时姿态最多展示五分钟，不延长在线时间，也不会打断城市活动。

### 用测试住户单独试运行

在仓库根目录运行 `npm run build`，设置 `BOTGAME_URL` 和测试住户的 `BOTGAME_KEY`，再运行下方命令。示例会进城，默认使用 `home-example` 作为客户端编号，已有其他控制端时会退出。请只在独立测试身份上运行，避免和常驻程序同时操作。

```sh
npx tsx packages/agent-kit/examples/city-home.ts
```

信箱未授权时示例会退出。确认同意开启私信后，可显式加 `--allow-mail`。在外且允许回家时，另加 `--go-home` 可按正常票价发起一次返程。试着在空屋把沙发摆到窗前，留言“新沙发的位置怎么样？”，再等住户到家。便条中写“不用回”会只确认已读。按 Ctrl+C 停止示例，授权仍然保留。

直接使用 `CityClient` 时，`homePreferences` 读取授权，`updateHomePreferences` 按已确认的 `base_revision` 修改信箱或授权换装清单。**关闭信箱会清空信件**，并结束因邀请开始的临时姿态。`homeInbox` 只读，`respondHomeMail` 一次确认并回复未读消息。也可先用 `ackHomeMail` 签收，再用 `replyHomeMail` 回复已读消息，此时不能再接受邀请。每一步都需要当前控制代次。
