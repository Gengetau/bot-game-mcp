# bot-game-mcp（引擎）

QQ 群聊桌游引擎，一个标准的 MCP 服务器：狼人杀、谁是卧底、大话骰、数字炸弹。身份、流程、结算、胜负全部由程序决定，AI 裁判只负责推进与私聊发牌。

这是工作区里的引擎包。完整说明、规则、接口参考和接入文档见仓库根目录的 [README](../../README.md) 与 [docs/](../../docs/)。

```bash
npm i bot-game-mcp
bot-game-mcp init-config     # 生成 botgame.config.json（密钥随机生成）
bot-game-mcp serve           # 启动 Streamable HTTP（默认 127.0.0.1:7700/mcp）
bot-game-mcp simulate werewolf --players 9 --humans 2 --seed 1   # 离线跑一局
```

作为库使用：

```ts
import { createRuntime, loadConfig, startHttpServer } from 'bot-game-mcp';

const rt = createRuntime(loadConfig('botgame.config.json'));
const handle = await startHttpServer(rt);
console.log(handle.url);
```

配套的包：代码裁判 [`bot-game-mcp-referee-onebot`](../referee-onebot)、接入端 [`bot-game-mcp-agent-kit`](../agent-kit)。

### 裁判接口：阵营私信（可选）

只有正在履职的本局裁判能通过 `referee_step` 取到以下字段；如已登记代行，host_id 必须匹配：

- `team_private_channels`：进行中的对局当前阵营名单。狼人杀提供 `team_id: "wolves"`，`members: [{ seat, player_id }]`（含狼王，仅存活席位），`roster_version` 是该局该阵营的成员版本。夜间密谈开放时才附 `chat_phase_id`。
- `deliveries[].team_private`：仅现有阵营真人私信带 `team_id`、`kind`（`chat`、`teammate_hint` 或 `coordination`）、`event_seq`、`roster_version` 和可选 `chat_phase_id`。这些是消息产生时的快照；同一事件拆给多个真人时共用 `event_seq`。玩家普通身份牌、预言家查验、群公告和不支持阵营私聊的游戏不加字段。

老裁判忽略字段即可，投递对象和消息内容不变。玩家/观众视图及日志、代行中不匹配的会话不含字段。本接口不生成给 AI 的新投递，也不创建任何讨论串。下游仅可将 `chat` 用作当前私密串候选；需同时核对同局的阵营、成员版本、开放阶段和实际串权限，并以本局 `event_seq` 去重。不匹配或不能确认权限时保留原私聊；队友提示与战术选择不能仅凭标签合并到群发。
