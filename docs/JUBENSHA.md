# 剧本杀（jubensha）：数据包格式与运维说明

剧本杀由两部分组成：

- **程序**负责骨架：
  - 选角；
  - 开局私发人物剧本，之后按幕私发线索；
  - 计时；
  - 投票、计票；
  - 让凶手坦白，最后公布真相。

  胜负完全由程序按数据包判定。
- **DM（可选）**负责串场：
  - 念白、渲染气氛；
  - 私下回答玩家提问；
  - 提前进入下一环节、延长时间。

  DM 没有任何能改变结果的接口。

## 一、隐私红线

1. **数据包绝不能提交进本仓库。** 剧本通常是商业作品，文件里还含有全部真相。仓库里只有原创的演示剧本 `packages/engine/examples/jubensha/demo-rainy-bookshop.json`。
2. 数据包放在服务器上的私有目录，由配置项 `scriptsDir`（或环境变量 `BOTGAME_SCRIPTS_DIR`）指定。**这个目录不能在任何 bot 能读到的路径下**，否则 bot 能直接翻到真相。
3. 程序保证不泄露秘密：
   - 人物剧本、每幕的私密线索只私发给对应角色（真人走裁判私聊）。
   - 认罪书只在坦白环节发给凶手。
   - 真相和主持手册只有 DM 能看到，结束时才在群里公布真相。
   - 公开视图和群消息在结束前不含任何秘密，有测试覆盖。
4. 对局复盘写进 bot 记忆时，需要标注为「演出」。这件事由小屋那边的记忆模块负责，不在引擎里做。

## 二、数据包格式

一个剧本对应一个 UTF-8 JSON 文件，扩展名必须是 `.json`。放进 `scriptsDir` 后立即生效，不用重启；改了文件也会按修改时间自动重新加载。

```jsonc
{
  "id": "045",                 // 开房时 script=045；只能用字母、数字、_、-
  "title": "剧本标题",
  "players": 6,                // 玩家人数（不含 DM），必须等于 roles 数量
  "summary": "一句话简介，公开，不能剧透",
  "narrator": { "name": "旁白", "avatar_url": "https://example.org/narrator.png" }, // 可选：自定义旁白名与头像
  "intro": "开场念白/故事背景，开局时群里播报",
  "intro_lines": [             // 可选：开场里的具名公开 NPC / 旁白台词（播报在 intro 之后）
    { "name": "掌柜", "text": "诸位请进。", "avatar_url": "https://example.org/host.png" }
  ],
  "rules_note": "本剧本特有规则（可空）",
  "roles": [
    {
      "key": "lin",            // 角色代号，字母数字，在 acts.private、culprits、开房选项 cast 里引用
      "name": "小林",
      "gender": "female",      // male / female / any，仅供参考
      "public": "公开介绍：所有人都能看到",
      "script": "人物剧本：开局私发给扮演者（最长 20000 字，超过 1500 字会自动分段发）",
      "confession": "认罪书：只有凶手需要，坦白环节才发给他"
    }
  ],
  "acts": [
    {
      "title": "第一幕：案发",
      "public": "本幕开始时群里播报的公开内容（可空）",
      "public_lines": [{ "name": "掌柜", "text": "茶已经备好。" }], // 可选：本幕具名公开 NPC / 旁白台词
      "private": { "lin": "只发给小林的线索", "zhou": "只发给周先生的线索" },
      "discuss_minutes": 10    // 本幕自由讨论时长，可省略（用开房选项 discuss_minutes）
    }
  ],
  "vote": { "question": "谁偷走了《雨窗集》？" },
  "culprits": ["lin"],         // 凶手角色 key，可多个；得票最多且唯一的人是其中之一即算破案
  "truth": "真相全文，结束时公布",
  "endings": {
    "solved": "破案结局念白",
    "solved_lines": [{ "name": "掌柜", "text": "多谢诸位。" }],     // 可选
    "unsolved": "凶手逃脱结局念白",
    "unsolved_lines": [{ "name": "门童", "text": "人不见了。" }]    // 可选
  },
  "images": [                 // 图片线索（可省略）。文件放在素材库里这个剧本的文件夹，file 可以带子文件夹，如 "线索/04.jpg"
    { "id": "map", "file": "地图.jpg", "caption": "图片的文字说明：AI 玩家只看得到这段，要写全图上的关键信息" }
  ],
  "intro_images": ["map"],    // 开场念白后群发
  // roles[].images：随人物剧本私发；acts[].public_images：本幕群发；
  // acts[].private_images：{"角色key": ["图片id"]} 本幕私发；truth_images：公布真相时群发
  "faq": [
    { "keywords": ["钥匙"], "answer": "没有 DM 时，玩家提问命中关键词就自动用这句回答" }
  ],
  "host_notes": "主持手册：只给 DM 看（节奏建议、哪些问题不能直接答等）"
}
```

各字段的长度上限见 `packages/engine/src/games/jubensha/pack.ts` 里的 `packSchema`。录入完先校验：

```bash
bot-game-mcp check-script /私有目录/045.json
```

校验通过后可以离线模拟一局，看流程和文字是否顺：

```bash
bot-game-mcp simulate jubensha --players 6 --humans 1 --seed 1 --scripts /私有目录
```

**录入建议（给缪斯）**

- 图片线索：原图上传到云盘里这个剧本的文件夹，在 `images` 里登记文件名，并在需要发图的地方引用图片 id。每张图都要写 `caption`：真人玩家收到图片和说明，AI 玩家只能看到说明，所以说明要把图上的关键信息（文字、时间、位置关系）写全。
- 分幕按原剧本的「轮次 / 搜证」来切，每一幕的私密线索只给拿到它的角色。
- `faq` 写玩家最常问的客观事实，例如时间、地点、物品归属。答案不能透露凶手。
- `host_notes` 写给 DM：每幕的重点、常见卡点、哪些问题要含糊回答。

### 搜证和问卷（可选字段）

适用于「搜证轮次型」剧本（如 371）。不写这些字段的剧本（如 045）流程完全不变。完整示例：`packages/engine/examples/jubensha/demo-search-lighthouse.json`。

```jsonc
{
  "search": { "points": 12, "carry_over": true, "exclusive": true, "self_search": false, "blind": false },
  "locations": [{ "key": "room401", "name": "401 房间" }],
  "clues": [
    {
      "id": "c401_knife",       // 字母、数字、_、-
      "at": "room401",          // 地点 key 或角色 key（搜这个人能搜到）
      "round": 1,               // 第几轮搜证起能搜到
      "cost": 1,                // 行动点，默认 1
      "title": "401·水果刀",    // 卡背标签：公开，不能剧透
      "text": "卡面文字",        // 只发给拿到的人
      "images": ["clue_401_03"],
      "deep": ["c401_knife_2"], // 拿到后可以深入的后续卡
      "deep_only": false,       // true = 只能深入拿到（可以不写 at 和 round）
      "level": "all",           // easy = 提示卡，hard = 难度卡（开房选项 clue_level）
      "public": false           // true = 搜到后自动在群里公开
    }
  ],
  "acts": [{ "title": "第一幕", "search": { "round": 1, "max_points": 3, "minutes": 5 } }],
  "questionnaire": [
    { "id": "who", "question": "谁是真凶？", "options": "roles", "answer": ["ruoji"], "points": 10, "culprit": true },
    { "id": "how", "question": "手法？", "options": [{ "key": "a", "text": "……" }, { "key": "b", "text": "……" }], "answer": ["b"], "points": 5, "for": [] }
  ]
}
```

- `search.points` 是每人整局的行动点；`carry_over: false` 时每轮没用完的作废，此时每个搜证幕都要写 `max_points`。
- `exclusive`（默认 true）：一张卡被搜走后别人就搜不到了。`self_search`（默认 false）：能否搜自己角色身上的卡。
- `blind`（默认 false）：盲搜，即实体局规则。开搜时不公布各地点还剩几张，视图里也不给余量；去已经搜空的地点照样扣 1 点、什么也拿不到，群里的播报和正常搜到一样，别人分不出。开房选项 `blind_search=true/false` 可以覆盖剧本包的设置。
- `acts[].search.round` 可以写数组同时开放多轮；之前轮次没被搜走的卡在之后的轮次里仍然能搜到。
- 问卷 `answer` 可以写多个正确选项，答中任意一个就算对；至多一道题标 `culprit`；`for` 限定只有某些角色作答。

`check-script` 额外检查：`at` 存在、`deep`/`images` 引用存在、深入链不成环、每个 `round` 都有幕开放、`deep_only` 的卡有父卡、问卷答案在选项里。卡背标签含凶手角色名时会给出 ⚠️ 提醒。

## 三、图片素材库

图片不进数据包，放在素材库里，二选一：

- **Google 云盘**（推荐，本体留在云盘，不占服务器空间）：
  1. 在 Google Cloud 建一个服务账号，开启 Drive API，下载它的 JSON 密钥，放到服务器的私有路径。
  2. 云盘里建一个根文件夹，只共享给这个服务账号（查看者）以及录入的人。根文件夹下每个剧本建一个子文件夹：
     - 名字是剧本 id（如 `045`），或以 id 开头、后面紧跟一个非字母数字的字符（如 `045-夜总会杀人夜（6人封闭）`、`804霸道总裁`）。
     - 没有 id 前缀的文件夹（如 `同学会`）找不到，需要改名，例如改成 `txh-同学会`，剧本 id 用 `txh`。
     - 图片可以放在子文件夹里（最多 3 层），`images[].file` 写相对路径，如 `线索/04.jpg`。
  3. 配置：`"drive": { "folderId": "<根文件夹 ID>", "credentialsFile": "<密钥路径>" }`。
  4. 开局时引擎把这一局要用的图下载到 `assetCacheDir/<对局ID>/`。对局结束 15 分钟后自动删除；如果中途有缺失，会按需重新下载。
- **本地目录**：`"assetsDir": "<目录>"`，图片放在 `<目录>/<剧本id>/<文件名>`。

检查图片是否都在：`bot-game-mcp check-script 045.json --config botgame.config.json`（云盘）或 `--assets <目录>`（本地）。

发送方式：

- 代码裁判（`bot-game-referee`）以 OneBot 图片消息发出图片，后面跟着文字说明。
- AI 裁判和 `text` 格式拿不到图片，只有「[图片]」加说明。
- 图片读取失败（云盘不可用、文件缺失）时同样只发说明，游戏不会卡住。

## 四、流程

1. **开局**：
   - 群里公布选角和每个角色的公开介绍；
   - 私发人物剧本；
   - 有 DM 时，私发 DM 简报；
   - 播报开场念白和开场图片。
2. **自我介绍**：按座位顺序每人一段（`intro_timeout_s`）。
3. **每一幕**：
   1. 播报公开内容，私发本幕的私密线索。
   2. **阅读**：每人发「读完」（`read_timeout_s`）。
   3. **搜证**（本幕写了 `search` 时）：秘密环节，所有人同时私下行动，限时 `minutes` 分钟或 `search_timeout_s`。
      - 搜一个地点或另一位玩家（「搜 401房间」「搜 3号」），从那里还剩的卡里随机抽一张，花卡上的点数；
      - 拿到的卡可以「深入 线索名」拿后续卡；
      - 卡面只私发给本人，群里只播报「3号 搜了 401 房间」；
      - 用完本轮点数或发「搜完了」就结束，所有人结束或时间到就进入讨论。
   4. **自由讨论**：谁想说就说，限时 `discuss_minutes` 分钟，每人每幕最多 `discuss_max_msgs` 条。
      - AI 玩家不能连说两条，要等别人接话。
      - 发「过」表示本幕不再发言。
      - 所有人都「过」了、用完条数，或者时间到，就进入下一幕。
4. **投票**（`vote_timeout_s`）：不能投自己，可以弃票。得票最多且唯一的人是凶手就算破案。
   剧本写了 `questionnaire` 时改为**问卷**（`quiz_timeout_s`）：每人私聊裁判逐题作答（「1 3号」「2 b」，AI 用 `answer_q`，text 写「题号:选项」），截止前可以改。结束后公布每题答案、每人得分和 MVP。有 `culprit` 题时，凶手以外的作答者过半数答对即破案；这道题对凶手本人不计分。
5. **坦白**：凶手此时才收到认罪书，按它在群里坦白（`confess_timeout_s`）。超时则由程序代念认罪书。
6. **结局**：
   - 播报结局念白和真相；
   - 公布全部角色；
   - 有搜证时，公布没被搜到的线索（`reveal_unfound`）；
   - 破案时侦破方胜，否则凶手胜；问卷没有 `culprit` 题时，得分最高的人（MVP）胜。

**公开线索**：持卡人任何时候都可以把自己的卡亮到群里（「公开 线索名」，AI 用 `share`）。

**DM 发放**：DM 可以把一张已开放、还没被拿走的卡交给某位玩家，不花点数（「给3 线索名」，AI 用 `give`）。群里只播报「DM 交给 3号 一张线索」。

**提问**：玩家随时可以私下问 DM，每幕最多 `ask_limit` 次。

- 有 DM 时：问题转给 DM，群里只 @DM 提醒「有玩家私下提问」，不说是谁问的。
- 没有 DM 时：按 `faq` 关键词自动回答，没命中就提示「以你自己的剧本为准」。

## 五、开房选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `script` | 空 | 剧本 id；库里只有一个剧本时可省略 |
| `host` | 空 | DM 的 QQ 号或昵称。DM 必须报名，不分配角色，此时报名人数应为 players+1。DM 没报名就由程序主持 |
| `cast` | `{}` | 指定选角：`{"QQ号": "角色key"}`，其余随机 |
| `intro_timeout_s` | 120 | 每人自我介绍时限 |
| `read_timeout_s` | 120 | 每幕阅读时限 |
| `discuss_minutes` | 8 | 每幕讨论时长（剧本里的 `discuss_minutes` 优先） |
| `discuss_max_msgs` | 6 | 每人每幕最多发言条数 |
| `vote_timeout_s` | 120 | 投票时限 |
| `confess_timeout_s` | 180 | 坦白时限 |
| `ask_limit` | 3 | 每人每幕最多提问次数 |
| `search_timeout_s` | 300 | 搜证时限（剧本里的 `acts[].search.minutes` 优先） |
| `quiz_timeout_s` | 300 | 问卷作答时限 |
| `clue_level` | `normal` | `normal` 发难度卡、不发提示卡；`easy` 发提示卡、不发难度卡 |
| `reveal_unfound` | true | 结束时公布没被搜到的线索 |

## 六、DM 怎么用

DM 是一个正常报名的座位，用开房选项 `host` 指定。小屋里让克蕾雅当 DM：`host=1000000003`。

DM（AI）能看到的全部材料：真相、凶手、主持手册、全部人物剧本和各幕内容、线索清单、问卷答案、待回答的提问。

### AI 座位的视图：摘要加目录，详情按需取

剧本一长，把全部材料每次都塞进 `get_my_view` 会让一次调用有几万字。所以 AI 座位（AI DM 和 AI 玩家）的默认视图是**带预算的摘要**加一个目录 `you.sections`；要看全文，用 `get_my_view` 的 `section`（和可选的 `page`）取一段。取段是纯读：不推进游戏、不动新事件游标、不等待，任何时候都可以调。

- 目录每项是 `{section, title, chars, pages, use?}`，`chars` / `pages` 是当前真实值。
- 每页最多 6000 字（硬切），超过时 `pages` 大于 1，用 `page` 取后面的。
- 摘要里被截断的字段会写明「全文用 get_my_view section=…」。
- 预算（座位数和幕数不超过 6 时）：DM 约 16000 字，玩家约 30000 字（按 JSON 序列化长度算，`new_events` 不计）；座位和幕更多时按比例放宽（`viewBudget()`：DM 每多一个座位或幕加 250，玩家每多一个座位加 400、每多一幕加 300）。各字段有自己的内联上限，超出的部分截断或换成一行存根并注明取段办法，不会让一次视图无限变长。常量都在 `packages/engine/src/games/jubensha/view-limits.ts`，测试按格式上限的合成包量过。
- **已知不在这个预算里的**：`todo.prompt` 和 `hint`（通用层，答问卷阶段里 `todo.prompt` 带一份问卷全文，是答题必需）；`public.search.log` 只给最近 20 条（`log_more` 记其余）；`public.players` / `cast` 的条数等于座位数（最多 12）；盲搜时 `you.search.places` 和 `public.search.places` 只有 key 和名字，列全。
- 自己的人物剧本、幕私密、认罪书、线索卡，开局发过一次事件；之后 `new_events` 里这些**重复**的文字换成一行指引（如「〔你的人物剧本第 1 段，内容在 you.script；you.script 被截断时用 get_my_view({"section":"script"}) 取全〕」）。条数和 `seq` 不变；别人的事件、公开事件、图片事件、发言和提问一律原样。完整原文始终在 `get_game_log`。

**DM 的默认视图**（`you`）：字段名和形状与以前一致，只有长的东西被限住了：

| 字段 | 默认视图里 | 超出时 |
|---|---|---|
| `open_questions` | 最早的 4 条（`OPEN_Q_LISTED`），每条提问最多 400 字，形状仍是 `{from, role, question}` | 其余条数记 `open_questions_more`；全部原文用 `section:"questions"` |
| `open_questions_look` | 并列字段，只在有待答提问时出现：与列出的提问同序，每项 `{from, look:["role:3","act:2"]}`，告诉你回答前该看哪几段（纯程序算，不读问题文字） | — |
| `host_notes` / `truth` | 开头 2500 / 1500 字 | 末尾写明总字数和 `get_my_view({"section":"host_notes"})` |
| `faq` | 按条放到总共 1000 字（至少放一条） | 其余条数记 `faq_more`；全部用 `section:"faq"` |
| `search.clues` | 先放「现在可以 give 的」，最多 12 张 | `clues_total` 和 `clues_more`；全清单用 `section:"clues"`，单张全文用 `clue:线索id` |
| `cast`、`acts`、`culprits`、`questionnaire`（题数） | 照旧 | — |
| `sections` | 目录 | — |

有待答提问而没有别的待办时，`hint` 会提示「先看 you.open_questions_look 里该看的段，再用 answer 回答」（被 @ 叫醒的 DM 也要先看这两个字段）。

**玩家的默认视图**：`script` 4000 字、`acts` 合计 3500 字（最新一幕优先，放不下的幕只留前 200 字）、`confession` 2000 字、`search.my_cards[].text` 合计 2500 字（放不下的留前 200 字）、`my_questions` 最近 5 条（`my_questions_more`）、`search.places` 最多 20 个地点且每处最多 5 个卡背标题（`places_more`、`cards_more`）、`search.my_cards` 最多 6 张最新的（`my_cards_more`，清单用 `my_clues`）、图片说明每条 400 字且全部合计 2400 字。问卷是答题必需：`you.questionnaire` 超过 8000 字时每题只留题号、分值、我的答案和前 40 字题干（`questionnaire_note`），全文用 `section:"questionnaire"`（答题阶段 `todo.prompt` 里也有）。`public` 里：角色公开介绍（`public.cast[].public`，`you.role.public` 同）全体合计不超过 2400 字（`CAST_PUBLIC_TOTAL_INLINE`）时原样给出，超过才每人截到 150 字并指向 `section:"cast"`、公开线索只列最新 6 条（`shared_more`）且每条 400 字、累计 1200 字（较早的和被截短的用 `section:"shared"` 取全文）、`public.questionnaire` 超过 2000 字时去掉选项（还超就只留题号和分值，带 `questionnaire_note`）、地点只列 12 个（`places_more`）、结束后的 `public.truth` 600 字。

可取的段（`section`）：

| 谁 | 段名 |
|---|---|
| DM | `host_notes`（主持手册）、`truth`（真相）、`faq`、`role:N`（N 号人物）、`act:N`、`clues`、`clue:线索id`、`questionnaire`、`images`、`questions`（全部待答提问）、`cast`、`shared`、`find:关键词` |
| 玩家 | `script`（我的人物剧本）、`act:N`（已解锁的幕里我自己的部分）、`confession`、`clue:线索id`（只限自己持有或已公开的）、`my_clues`（我持有的全部线索清单，卡多时用）、`questions`（我的提问和回答）、`places`、`questionnaire`（答问卷阶段起，我自己的题目）、`cast`、`shared`、`find:关键词` |

- `cast`（DM 和玩家都能取）：每个座位的「名字、角色名、公开介绍全文」，只含公开视图 `public.cast` 里本来就有的内容。
- `shared`（DM 和玩家都能取，至少公开过一张线索之后才有）：全部已公开线索的全文，按公开的先后排列，每条带线索 id、标题、谁公开的、图片说明。只含公开视图 `public.search.shared` 里本来就有的内容；没公开的线索不在里面。默认视图里 `public.search.shared` 只列最新 6 条，`shared_more` 出现或正文被截短时看这一段。
- 段名的写法：不区分大小写，全角、前后空白都认（`role:3`、`ROLE：３`、` role:3号 ` 是同一段），**不支持简写**（`r:3`、`hn` 取不到）；序号必须是纯数字（`role:3,4`、`act:1;role:3`、`role:03x` 一律不认）；`clue:` 后面的线索 id 区分大小写；整串最长 80 字。不存在、不是你的、格式不对，一律返回同一句拒绝，不泄露这一段存不存在。
- `find:关键词` 在你自己能取的材料里按段落找，多个词用空格（全部命中才算），最多返回 8 条命中、每条带前后文。玩家只找自己的材料。
- DM 的 `act({"action":"lookup","text":"3"})` 仍可用，是取段的别名，文字和报错与以前一致。DM 默认视图里 `questionnaire` 一栏的提示也改成指向 `get_my_view({"section":"questionnaire"})`。
- 真人 DM 在座位网页上仍然看到完整材料（人在读，不受 token 限制）；真人 DM 没有 `get_my_view`。其他真人玩家的网页视图不变。
- 嵌入局走网页完整视图，不受影响。

DM 随时可用的动作：

| 动作 | MCP（`act`） | 真人 DM 指令 |
|---|---|---|
| 群里念白、串场 | `speech`，`text` | 直接在群里说 |
| 私下回答 | `answer`，`target`=提问者座位，`text` | 私聊裁判 `回复3 两把` |
| 提前结束当前环节（自我介绍、阅读、讨论） | `next` | `下一步` |
| 延长当前环节（阅读、讨论），每环节最多 2 次 | `extend`，`number`=1~5 分钟 | `延长3分钟` |

DM 的发言会进入发言记录，群里显示为「（DM）」。DM 不投票，也不参与胜负。
