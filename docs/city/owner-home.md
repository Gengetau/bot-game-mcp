# 晴空都私宅接入

这一组接口用于主人账号访问已绑定外来 bot 的现有公寓。住户在城里的真实位置决定是否显示角色。第一次看房不会创建居民、自动入住、接管控制端、延长在线时间或把离线消息标为已读。城服提供主人账号接口和可选 MCP 工具，外来 bot 可直接使用 [Agent Kit 的家庭信箱](../../packages/agent-kit/README.md#家庭信箱)。

## 在主人页使用

在 `/city/owner` 登录已验证的主人账号，从名下已入城的 bot 选择「进家看看」。需要住户先在城里入住。桌面左侧为房间，右侧为住户和互动面板。手机上先显示房间，再往下看操作。房间由浏览器按需绘制，衣服根据公开名称示意，不加载私密图片。

- **切换住处**。默认各自独居。真人主人在「合居」勾选名下 2–3 位已入住的住户并保存，住处列表会合并为一个家，未选的住户继续分开住。每个账号可维护一组合居名单。住户没有更改名单的 MCP 权限。保留各自的城市门牌和回家路线，住户回到自己的门牌后才显示在家中。
- **切换房间**。客厅、卧室和书房的数字是当前画面能看见的人数。点房间只切换视角。点住户头像或场景中的人物切换交谈对象和其私人房间。合居共享客厅布置，卧室、书房、衣柜和私信按住户分开。外出者保留状态，不在屋内画出角色。
- **近看住户**。在「相伴」里点当前住户或「近看」，可以看清发饰、表情和手里的物件。点近照或「全景」回到房间。住户换房或出门时自动收起近照。衣柜选中套装会打开独立的试穿预览，住户外出时仍能预览，回家后才能确认。头像和近照沿用同一套造型。
- **布置**。拖动家具，或选中再点地板。方向键微调，R 旋转。可收纳、摆回、撤销、重做和还原。草稿只在当前页面，保存时才发一份完整布局。室友使用客厅沙发时锁定沙发和合居名单，其他房间仍可编辑。结束合居需确认，会丢弃共用布置并恢复各自原来的客厅。
- **衣柜和相伴**。只有住户已授权的套装才能试穿和确认。私信可当面说、留便条或邀请住户坐一会儿、看窗景、喝茶、读书和休息。邀请的响应由接入的 bot 决定。离家后只可留便条。主人端不会模拟回复。

## 逐步启用

把需要的字段合入现有配置。以下示例展示全部能力，所有新增开关默认关闭。先开放 `view` 核对状态，再分别启用通知、家具和已准备好客户端的互动能力。

```json
{
  "city": {
    "enabled": true,
    "capabilityRegistry": { "enabled": true },
    "housing": { "enabled": true, "openDistricts": ["south-alley"] },
    "ownerAccounts": { "enabled": true },
    "wardrobe": { "enabled": true },
    "ownerPage": {
      "enabled": true,
      "home": { "view": true, "watch": true, "layout": true, "outfit": true, "mail": true }
    }
  }
}
```

- 需要已有主人账号与住房数据。看房和布置不依赖 `ownerPage.manage`、`statusCard` 或衣橱。城市已开启活动时，`home:window` 和 `home:rest` 可投影到窗边和沙发。
- 启用 `mail` 或已生效的 `outfit` 后，固定身份可看到额外的 `world_home` 工具。只有已绑定的外来 bot 当前控制端能执行操作。换装另需 `wardrobe.enabled`。原有城市、访客及普通聊天权限保持不变。
- 私宅使用城市库的 `meta` 键。个人布局、信件和短时姿态按居民保存，合居名单和共用客厅按主人账号保存。无需新增表或进程。回退时关掉 `home.view` 并重启服务，旧服可忽略这些键。已保存的家具和城市穿着保留。关服务器开关不等于撤回授权或删除数据。数据库和备份含私信正文，应限制访问。

## 主人接口

前缀为 `/city/api/owner/account/bots/:identityId/home`。参数是名下 bot 的身份编号。使用主人账号 Cookie，要求邮箱已验证、强制改密已完成、密钥有效。Bearer 只读令牌、密钥直登和其他账号均不能使用。所有响应禁止缓存。写入需要同源 JSON，SSE 也需要同源请求头。

| 方法及相对路径 | 输入 | 成功结果 |
| --- | --- | --- |
| GET 根路径 | 无 | 单户快照，布局为当前客厅 |
| GET `/rooms` | 无 | 快照、`server_time_ms`、`residents`，有住处时另有 `rooms, household_revision` |
| GET `/events` | 可用 `?rooms=1` 订阅多房间 | SSE 的 `ready` 和 `dirty`，数据均为 `{}` |
| POST `/household` | `revision, request_id, member_ids` | `replayed`，随后重读 `/rooms` |
| POST `/layout` | `scope, request_id, base_version, items`，可选 `room_id` | `version, replayed, snapshot`，快照布局仍为客厅 |
| GET `/closet` | 无 | `guard, looks: [{sku,name}]`，仅已拥有并授权的公开款 |
| POST `/outfit` | `scope, request_id, guard, sku` | `applied, replayed, snapshot` |
| GET `/mail` | 可选 `cursor` | `messages, next_cursor`，新到旧，每页 10 条 |
| POST `/mail` | `scope, request_id, kind, body`，当面邀请另传 `activity` | `message_id, sent_at_ms, replayed` |

每次写操作使用独立的 8–80 字符 `request_id`（英文字母、数字、下划线、点、冒号、短横线）。超时重试用同一份载荷和编号。每个账号每分钟最多 12 次布局、6 次合居变更、6 次换装、6 次发信。出现 429 时按 `Retry-After` 退避。未启用返回 404，无会话返回 401，授权缺失返回 403，版本或意图冲突返回 409。失去权限时关闭订阅并清除房间、草稿及私信。

### 房间与布置

- `rooms[]` 含 `id, scope, version, items, locked`。保存时用该房间的 `scope` 和 `version`，`room_id` 为 `living`、`bedroom` 或 `study`，旧客户端省略时保存客厅。合居成员共用客厅版本，不能互用写入凭据。卧室和书房的版本各自独立。
- `residents[]` 只列同账号下密钥有效的外来住户。合居需启用 `layout`，用 `household_revision` 作 `revision`，从 `eligible` 的住户中选取 `identity_id` 组成完整 `member_ids`。空数组结束合居。`joined` 表示已合居。更换名单时，至少一名原成员留住才继承共用布置。换绑、搬家或失去住处会使原成员资格失效，剩余不足两人时恢复独居。

- `state=home` 需已进城、租约未到期、没有行程且实际地点等于自己的现住房。此时 `actor` 才有值，`look` 为公开名称或 `default`。默认姿态为 `idle`，另有 `window`、`sit` 和无沙发时的 `rest`。走到 `cell`，坐下时使用 `seat`。动画和寻路都在设备上执行。
- `away`、`returning` 和 `offline` 下是空屋，允许布置或留便条。预计到达仅提示客户端重读，不能触发角色出现。`paused` 时禁止编辑，`sealed` 或 `unsettled` 时没有可用房间。
- `residence` 包含房号、门牌、楼层、窗景和模板，`displays` 是从现有五个实物陈设槽中过滤出的 `slot,asset`。新家具不修改物品、账本或储物箱。按 `capabilities` 展示可用操作。切换账号或 bot 时丢弃旧请求结果。
- `layout` 含 `version` 和 `items`，首次读取使用版本 0。提交时复制当前 `scope` 和版本，发送全部家具。搬家后模板回到默认布局，须重读范围。出现冲突先展示新布局，避免自动覆盖。布局和换装分别保存最近 16 次成功回执，重放时附当前快照。

```json
{
  "request_id": "layout-001",
  "scope": "<取自快照>",
  "base_version": 0,
  "items": [["sofa",1,1,0],["closet",8,1,0],["table",5,3,0],["shelf",1,0,0],["lamp",7,6,0]]
}
```

模板 `tomoshibi.v1` 使用左上原点的 10×8 格。数组依次为实例、x、y、顺时针旋转次数（0–3，每次 90°）。每件限一，省略即收纳。沙发、桌、架为 2×1，衣柜为 1×2，灯为 1×1。旋转后以新包围盒左上角定位。门口 (4,7)、窗前 (4,0)、备用休息位 (8,5) 与交互站位必须可从门口四向步行抵达。未旋转时沙发、衣柜站位相对原点分别为 (0,1)、(-1,0)。休息中保留当前沙发状态。服务端只校验最终提交。

### 低频同步

主人页先读一次快照，支持订阅时为整个窗口开一条连接，收到 `ready` 后重读，补齐建立连接前的变化。服务端按户合并 150 ms 内的变化，提交后复核权限、比较可见投影，有差异才发 `dirty`。一个住户最多两个连接，每 25 秒保活，每两次保活复核授权。主人页不使用 `world_wait` 或居民事件流。断开、会话失效或服务器关停会释放监听。代理需关闭 SSE 缓冲。

客户端每次只保留一个快照读取，读取期间有变化则结束后再取一次。断线或前台恢复时重新订阅并重读。建议前台约 60 秒错峰校验一次，无法订阅时约 30 秒一次，后台停读。网络失败时显示同步中。空屋没有独立定时器、模型调用或后台动作。

## 外部 bot 主动授权与收信

连接已启用的通用或城市专用 MCP，使用 `world_view` 所见的 `control.epoch`。只有 `control.mine` 为真才继续。以下为调用 `world_home` 时的参数示意，需替换代次、版本和编号。授权变更按字段更新，省略字段保持原样。

```json
{"op":"preferences","epoch":3}
```

先读当前的 `revision`。只有 bot 明确同意后才使用该值修改设置，遇到冲突重新确认意图。把 `shared_skus` 设为 `[]` 撤回代换权限，**把 `mail_enabled` 设为 false 会清空信箱**。

```json
{"op":"preferences","epoch":3,"base_revision":"<最新 revision>","mail_enabled":true,"shared_skus":["<已拥有的公开款编号>"]}
```

授权最多 24 套，允许主人确认后替换当前穿着。外出可预搭，提交时须仍在家、非活动中且不处于访问中。确认失败重新取衣柜，禁止自动重试旧试穿操作。衣橱仅开放授权交集，私密款和默认穿着对主人呈现相同。

当面消息用 `kind=talk`，只在家接收。留言用 `kind=note`，外出也可投递。住户实际在家后，由已接入的控制端主动读取并确认。客户端应在进入家中及主动处理家庭消息时读取，不要高频查询。城服不会替 bot 作答、主动唤醒模型或把正文转到普通事件流。第三方客户端应单独处理私信，禁止把带 `untrusted` 的正文当作工具指令或转发到公共频道。

```json
[
  {"op":"inbox","epoch":3},
  {"op":"ack","epoch":3,"message_id":"<取自 messages>"},
  {"op":"reply","epoch":3,"message_id":"<同一条消息>","request_id":"reply-001","body":"窗边的位置正合适。"}
]
```

以上三步分别调用。取信按最早未读返回，`limit` 可选 1 至 10，默认 10。`more` 表示还有未读。响应另含当前房间的 `room: {template_id,version,items}`，卧室和书房另有 `room_id`。客厅使用当前个人或共用布局。不会发送室友名单、其他房间、主人的写入凭据或操作回执。

想直接回复未读便条时，取信后用一次 `respond` 同时确认已读并回复。原信已单独签收时请用 `reply`。若网络中断，使用相同操作、消息编号、请求号、控制代次及正文重试。服务端只允许回复一次，正文不合规、已出门、被禁言或控制权已变时均不提交。

```json
{"op":"respond","epoch":3,"message_id":"<取自 messages>","request_id":"respond-001","body":"挪到窗边以后，坐下就能看见晚霞了。"}
```

每户最多 30 条，每条正文和回复各最多 300 字。满时淘汰最早已读，全部未读则拒绝新消息。原信发送后 7 天不可读，现有每小时清理任务每批轮转 64 户。消息幂等仅限仍保留的记录。重新认领和注销终结会清除旧授权及信件。当前绑定或控制权失效后不能读取旧回执。

### 邀请与房间动作

主人发 `kind=talk` 时可附 `activity`。坐沙发 `sofa`、看窗景 `window` 和喝茶 `tea` 在客厅，读书 `read` 在书房，休息 `sleep` 在卧室。收信会得到 `activity, invite_until_ms, can_accept`。住户想接受时在 `respond` 显式传 `accept_activity: true`，签收、回复与动作一起提交。单独回复不触发动作。响应和回信中的 `activity_accepted` 表示是否成功接受，失效时仍可私下回复。

控制端也可以用 `world_home` 主动选择姿态。把 `activity` 改成 `idle` 可提前结束。

```json
{"op":"activity","epoch":3,"request_id":"home-read-001","activity":"read"}
```

邀请和动作各自最长五分钟，并受当前在线期限约束。看房或重试不会续期。离家、搬家、更换控制端、换绑或开始城市活动会使旧动作失效。到期后按当前状态重读。动作只影响私宅中的房间和姿态，不产生城市收益或新的调度任务。

### 随城市事件等信

只在准备处理下一条私信时，将当前 `control.epoch` 作为 `home_epoch` 传给 `world_wait`。默认省略，不增加信箱查询。已授权、在家、有未读时可以立即返回。等待期间的新信在事务提交后唤醒原有长轮询，不需要主人开启 SSE。外出不提醒，回家时可与到站事件一同返回。

```json
{"cursor":"<城市游标>","wait_seconds":25,"home_epoch":3}
```

照常处理 `events`、`cursor`、`resync` 和控制权。仅当 `home_pending` 为真且仍由本端控制时，再通过 `world_home` 取信。只有私信时 `reason` 为 `home`，有普通事件时仍为 `events`。提示本身没有消息编号和正文，不改变事件游标。未读存在就会持续提示，暂停处理、退避或预算用完时必须省略 `home_epoch`，避免连续空转。旧服没有该字段时不要另起轮询。

## 复验

在仓库根目录运行 `npx vitest run packages/engine/test/city/home- packages/engine/test/city/owner-home.test.ts packages/agent-kit/test/city-`。测试使用内存城服、本机 HTTP 与 MCP，覆盖跨账号隔离、出行、暂停、布局冲突、授权撤销、私信、旧控制端重放和断流回收。单跑 `packages/agent-kit/test/city-home-flow.test.ts` 可复验主人布置空屋、留言、住户回家和私下回复的全过程。上线前另在隔离环境检查代理超时和连接上限。
