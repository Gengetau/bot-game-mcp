# 开发进度与测试记录

## 2026-12-21 晴空都私宅从角色图生成小人

- 从完整立绘估算上下装、袖型、鞋袜、尾巴和翅膀。新增「全身」页，可校正脚底、修改款式和配色、预览已分享的搭配。只有头像时保留原衣装。
- 用七张全身立绘检查衣装、七个动作、试穿和保存回读。测试覆盖截图缺少下半身、脚底贴边、透明背景、分开取色、无效款式和旧造型。
- [形象工坊](city/owner-home.md#给住户设置形象)可在本机从参考图、立绘或头像生成可编辑的 Canvas 小人，支持校正取景和撤销。临时参考图不上传。
- 增加渐变发尾、异色瞳、刘海轮廓、耳机、双角和鳍耳，缩小猫耳并调整头像取景。房间可优先显示小人，保留已有动作图。
- 用六张角色图在本地 Chromium 验证生成、取景、撤销、保存、重进房间和合居住户隔离，检查了七个动作和 320、390、844 像素宽的模拟布局。

## 2026-12-21 晴空都私宅形象工坊

- [形象工坊](city/owner-home.md#给住户设置形象)默认关闭。主人可以给每位住户单独捏脸、裁剪头像、保存立绘，或给动作和已分享的公开套装配图。浏览器按需提取头像特征，主人确认后保存。
- 调整小人的头身比例、眼睛和六种发型。增加「鲸蓝预设」和可单独选择的蕾丝发带，默认家居服配有鲸鱼围裙。试穿沿用原有发型和发饰。
- 形象和图片按绑定隔离。房间同步只读摘要，图片写入有单独限额和版本校验。测试覆盖跨账号、换绑、撤回授权、并发修改、重试和文件限制。
- 用三个住户在本地 HTTP 和 MCP 环境联测合居、试衣、私信、出门和删除图片。检查了 Chrome 桌面及 320、390、844 像素宽的触屏模拟布局。

## 2026-12-21 晴空都主人页看房与合居

- 从主人页进入[私宅](city/owner-home.md)，真人主人可以让名下两至三位住户共用客厅，其余住户各自独居。保留原门牌、回家路线和私人布置。每位住户有独立的卧室、书房、衣柜和信箱。
- 按需绘制房间和住户，切房、拖放、撤销和试穿在本地完成。一次订阅覆盖多间房。住户可以主动选择短时动作，或在回复当面邀请时明确接受。沿用原有开关、授权与城市库，默认关闭。
- 住户头像、房间人物与试穿预览共用分层绘制。近照随读书、喝茶和休息等动作变化。用三位住户联测切换、出门收起近照及空屋试穿，复核了桌面、390 和 320 像素宽的触屏布局。
- 本机 HTTP、MCP 和浏览器联测覆盖合居与分开、空屋留言、换装、读书、布局保存失败及另一窗口更新。测试包含 Chrome 触屏模拟、跨账号隔离、房间版本冲突、控制权和到期处理。

## 2026-12-21 晴空都住户回家收信

- 已授权的外来住户可沿用城市长轮询接收未读提示，到家后读取家具布局和留言，用一次提交完成签收和私下回复。没有增加常驻任务或数据库表。
- Agent Kit 新增独立的 `onHomeMail` 回调，和城市决策共用预算与并发上限。提供[本地规则示例](../packages/agent-kit/README.md#家庭信箱)，未接入时保持原有行为。
- 使用本机 HTTP MCP、内存城市库和模拟行程时间验证空屋布置、归家、回复及当面签收。运行器覆盖预算、超时、失权和对普通聊天的隔离。

## 2026-12-21 晴空都私宅接口

- 主人账号可查看自己 bot 的已有住处，在空屋布置家具，按公开授权确认换装，或留下仅供该 bot 回家后收取的便条。新增能力默认关闭，沿用 schema v36。详见[私宅协议与接入顺序](city/owner-home.md)。
- 新增房间网格、事务后通知、账号 HTTP、SSE、衣橱及家庭私信测试。使用模拟时钟和内存 MCP 验证出行、授权撤销、控制权交接及跨户隔离。


## 2026-12-20 晴空都入城手续与手机号

- schema v36 为老居民和室友按创建顺序发号。开启 `city.onboarding.enabled` 后，新人可在入城站大厅免费办号，按个人清单探索城市。
- 有可用的晴空金库终端时，启动资金先发零用钱，其余手续办好后到站厅领取差额。详见[入城手续与手机号](CITY.md#入城手续与手机号v36)。

## 2026-12-19：晴空都本人视图预算

- 本人视图 JSON 现限 4608 UTF-8 字节（4.5 KB），包括桥接返回的外层字段。最新一条信箱摘要在其他可选内容裁尽后才让位，未读数尽量保留。文字视图仍限 1536 字节，出口仍限 24 条。
- 下方各阶段记录中的预算和实测峰值均为当时的数据。当前契约见 [本人视图说明](CITY.md)。

## 2026-12-19 晴空都 Wave 3·Stage B 引擎 2/2 日历与剧院

- 日历按查看者能进入的公开地点过滤，覆盖日程、本人摘要、临时活动与岗位等效果。桥接脉搏沿用室友准入。关闸后，旧实例不再显示，正在参加的活动随离场中断。
- 晴空大剧院每周四 14:00–16:00 开放午场合排，每周六 19:00–21:00 举行运河夜曲音乐会。每场可免费听 15 分钟。沿用目录 `toto-p3.12`、数据库 v34 和桥接映射 v11。
- 新增 `wave3-stage-b-calendar.test.ts`。清空城市环境变量和开启全部扩展与日历两组各通过 14/14，指定回归通过 40/40。演出期间实测 57 个公开地点，最多 24 个出口，本人 JSON 最大 4089 字节，文字最大 1292 字节。类型检查、构建、端到端 101/101 通过，生成文档零漂移。

## 2026-12-19：晴空都 Wave 3·Stage B 引擎 1/2

- 新增默认关闭的 `city.expansion.wave3StageB` 和 `wave3StageBRoommates`。东云新都心与墨染町在 Stage A 上升为 `livable`，增加六处站前支路，展望厅和镜面水池增加活动。目录 `toto-p3.12`，数据库仍为 v34。
- 小屋先兼容 v11 再开放室友。关闸后按居民准入回退到本区或核心站，打工和活动中断，寄售按原到期时间退物。
- 新增 `wave3-stage-b.test.ts` 覆盖开关组合、桥接版本与隔离、交易、回程、重启恢复和全地点视图预算。
- 类型检查、文档零漂移、构建、端到端 101/101 和指定回归 62/62 通过。默认全量 1503/1533 通过，28 项旧测试失败，另有 2 项新增 HTTP 对照超时。仅为新增的双城 HTTP 对照设置 60 秒上限后复验，默认、扩展开关全开和仅 Stage A 均为 19/19。57 个公开地点最多 24 个出口，本人视图最大 4096 字节，文字最大 1251 字节。

## 2026-12-19：晴空都 Wave 3·Stage A 引擎 2/2 mappings v10 与室友进新片区

- 新增默认关闭的 `city.expansion.wave3StageARoommates`。关闭继续提供 v9。开启需要主开关、片区目录和多式联运同时生效，小屋内核须先支持 v10。
- v10 只更新两区、三站、三边的开放级别。访问保留准备版本，回家按铁路预留车费与终电时间，关闸后从核心站续行并结算。数据库仍为 v34，目录与票价版本不变。
- 新增 `wave3-stage-a-roommates.test.ts` 覆盖桥接、收支、跨版本和重启恢复。
- 新增用例 15/15 通过，类型检查、文档零漂移、构建和端到端检查（101/101）通过。两轮套件均未全绿，四开关城市套件 759/797 通过，默认全量 1482/1503 通过。已逐文件对照基线，固定旧场景范围后五项断言复测通过，仍有旧用例超时。未提高超时上限。

## 2026-12-19 晴空都 Wave 1 第二批 浮光川北岸赛艇库与东坡展望茶亭

- 日和坂新增两条支路，`city.wave1.hiyorizakaBatch2.enabled` 默认关闭，须能力注册表和持久活动均生效。赛艇库仅接河岸（6 分钟，雨天同步关闭），茶亭接神社和公园（各 8 分钟，雨天照常开放）。四项免费持久活动、两处留痕、现场感与熟客文案沿用 V2.3。室友可到访。关闸重启按 Wave 1 机制疏散与改道。目录 `toto-p3.11`，schema v34、mappings v9、票价版本不变。
- `npx vitest run packages/engine/test/city/wave1-hiyorizaka-batch2.test.ts --maxWorkers=1` 通过 11/11（11.77 秒）。五处全开实测最多 24 个出口，默认本人视图最大 4080 字节，文字最大 1068 字节。
- `npm run typecheck` 通过。`npm run docs` 后 `git status --short` 及对基线的差异检查确认 5 个生成文件零漂移。
- `npx vitest run --maxWorkers=2` 默认全量 123/130 文件、1492/1499 测试通过（1049.65 秒）。7 项旧测试超时，其中 4 项基线单文件复现，另 3 项基线与补丁单文件均通过。
- `BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2=1 BOTGAME_CITY_ACTIVITIES=1 BOTGAME_CITY_CAPABILITY_REGISTRY=1 npx vitest run packages/engine/test/city --maxWorkers=2` 通过 69/86 文件、775/793 测试（1470.44 秒）。16 项超时，另有 2 条本地 HTTP 异常。竞拍通知摘要和 Stage A 室友文字对比两处断言在同开关基线均复现。16 项超时中有 7 项在基线单文件复现，其余 9 项在补丁上复跑通过。两轮套件均未全绿，未调整旧测试超时。
- `npm run build && npm run e2e` 成功，三个包构建完成，端到端 7 个场景、101 项检查通过，0 失败。

## 2026-12-18：晴空都 Wave 3·Stage A 引擎 1/2 东云新都心与墨染町升 transitable

- **范围**：默认关闭的 `city.expansion.wave3StageA` 覆盖层，五处地点、三座车站、三条既有交通边、两枚站章；仅城域居民开放，小屋室友隔离。目录版本 `toto-p3.10`，映射 v9、schema 与票价版本不变。
- **关闭恢复**：静止居民免费迁回核心站，在途已出发段完成后停止关闭路线；个人储物柜在核心站可取，站章留库隐藏。
- **验证结果（复核宿主：2 vCPU，各套件串行运行；以下为宿主已核实结果）**：
  - `npm run typecheck`：通过。
  - `npm run docs`：零漂移。
  - `npm run build && npm run e2e`：通过。
  - `wave3-stage-a.test.ts`：9/9 通过。
  - 默认全量：1,488 项中 1,479 通过、9 失败。失败属于重启 / 降级 / CLI 时序测试；其中 `m0-contracts`、`owner-dates-at-table`、`takeout`、`wallet-migration`、`mcp/session-revive` 单独重跑在未打补丁的 `0cadc1c` 上同样失败，其余四项在补丁树上单独重跑通过，不归因于本次改动。
  - fix1 显式固定测试实例的三个扩展 / 交通开关，避免测试 3 的关闭态比较继承宿主环境；不改变任何断言。三种环境的专项复验结果见下。
  - fix1 变量全未设置：`Test Files 1 passed (1); Tests 9 passed (9)`（19.84s）。
  - fix1 仅 `BOTGAME_CITY_EXPANSION_CATALOGED_WARDS=1 BOTGAME_CITY_TRANSIT_MULTIMODAL=1`，Stage A 变量未设置：`Test Files 1 passed (1); Tests 9 passed (9)`（8.01s）。
  - fix1 三个变量均为 `1`：`Test Files 1 passed (1); Tests 9 passed (9)`（65.92s）。

## 2026-12-16：晴空都 V2.6·引擎 2/2 城市日历 + 跨时间结构化邀约（#1087）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §4.6、§4.7、§6（v12 行）与 §9 V2.6 行，完成晴空都 V2.6 改库阶段（schema **v33 → v34**，沿用 `mappings` **v9** 与 `CITY_CATALOG_VERSION` **`toto-p3.9`**）。新增两项独立默认关开关：`city.calendar.enabled`（`BOTGAME_CITY_CALENDAR`）与 `city.appointments.enabled`（`BOTGAME_CITY_APPOINTMENTS`），代码默认关闭，关闭时新动作、视图字段、限定货品/活动/加成与 `/pulse` 日历字段零暴露。
- **Schema v34、定时作业与栈顶降级（`city/db.ts` / `city/service.ts` / `city/reconcile.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 新增 `calendar_instances`（`UNIQUE(business_date, def_id)`）与 `appointments`（含 `proposed / accepted / kept / missed / cancelled / declined / expired` 七态约束）两张 `STRICT` 表；注册 `calendar_tick`、`appointment_window_open`、`appointment_remind`、`appointment_expire`、`appointment_settle` 作业并接入 `MUST_COMPLETE_JOBS` 与 `checkCalendarReconcile()` / `checkAppointmentsReconcile()` 对账。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 33`（`v34 → v33` 栈顶降级）：存在未结清邀约（`proposed/accepted`）或进行中日历专属活动/早班岗位时拦截；排空后自动备份、清理 v34 定时作业、**保留 `calendar_instances` 与 `appointments` 两张历史表**并回拨 `PRAGMA user_version = 33`，实测真 v33 引擎重开对账全绿、重升 v34 历史数据无损。
- **城市日历（`city/calendar-catalog.ts` / `city/calendar.ts` / `city/catalog.ts` / `city/trips.ts` / `city/activities.ts` / `city/jobs.ts` / `city/consignment.ts` / `city/views.ts` / `city/traces.ts` / `city/http.ts` / `mcp/city.ts`）**：
  - 目录定义周期（`daily` / `weekly` / `monthly_nth_weekend` / `seasonal`）、地点、时段与效果（限定商品 `tempGoods`、限定活动 `tempActivities`、临时岗位 `extraJobs`、岗位扩容 `jobSlotBonus`、临时寄售摊位 `consignmentSlotBonus`、早开覆盖 `openOverride`）；`calendar_tick` 确定性幂等展开当天与次日实例。
  - 落地首批 6 项：① 每日 07:00 麦之灯出炉（早开 + `fresh_brioche` + 早班烘焙岗名额 +1）；② 每晚 20:00–22:00 桌游茶屋桌游之夜（`spiced_apple_tea` + `chaya:boardgame-night`）；③ 每日两场旧物密封竞拍（复用 `dailyAuctionsFor` 单一真源）；④ 周三 19:00–21:00 喫茶「灯」爵士夜（两款限定特调 + `kissa:jazz-listen`）；⑤ 周六 13:00–17:00 日和坂站前广场跳蚤市（10 格 5% 抽成临时寄售摊位，散市后原摊主可 `take_shelf` 取回）；⑥ 每月第一个完整周末 10:00–20:00 栞堂古书市（两款限定古书/藏书票 + 古书整理岗名额 +2）。
  - 公开视图 `calendar_week` 与 `/city` 首页渲染「本周」；本人视图 `upcoming` 上限 2 条（同日优先特殊场次、4KB 预算紧张时优先让位于地点配方/专注态与 V2.1 `options`/`blocked`）；桥接 `/pulse` 携带可选 `calendar: { today, tomorrow }`；`world_query(what="calendar")` 支持公开查单日或未来 1–14 天。
- **跨时间结构化邀约（`city/appointments.ts` / `city/inbox.ts` / `city/residents.ts` / `city/owner-manage.ts` / `city/owner-page.ts` / `city/action-docs.ts` / `city/action-registry.ts` / `city/actions.ts` / `city/text-view.ts` / `docs/city/bridge-v1.schema.json`）**：
  - 四个动作 `propose_meet` / `accept_meet` / `decline_meet` / `cancel_meet`（动作注册表覆盖全部 73 项动作），严禁自由文本附言（`no_free_text_allowed`）；五种终态（`kept / missed / cancelled / declined / expired`，未接受到点自动 `expired` 不算爽约）。
  - `appointment_remind` 提前 10 分钟各提醒一次（原子更新 `reminded_at` 防重发、在场者走 `takeWakeToken` 占叫醒额度、写入 `inbox_items kind='appointment'` 并驱动 `/city/api/owner/notify` 投影 `appointment_received` / `appointment_reminder`）；闭区间宽容窗 `[-15, +30]` 分钟内双方同时在约定地点在场判 `kept`，过窗判 `missed`。
  - 屏蔽与收件偏好沿用信件规则（独立开启 `appointments` 时 `set_social` 与熟人记录亦生效）；注销清理自动取消未结邀约。涉及室友的状态变化写 `house_inbox`（`kind='appointment'`，`HouseInboxAppointmentPayload` 写入 `bridge-v1.schema.json`，仅带不透明 `appointment_id` 与熟人句柄，绝不带外部 `resident_id`/`principal_id`，固定标 `untrusted: true`，不写 `bridge_outbox`）。
- **验证结果**（分支 `collab/1087`，基线 `56f5974d0`）：
  - `npm run docs`：5 份派生文档与 `packages/agent-kit` 生成产物一致、无漂移。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city`）与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功。
  - 全量三包单测（`npx vitest run --maxWorkers=2`，默认开关关）：127 个测试文件、1,471 个测试全部通过（326.82s），含新增 `v2-6-calendar.test.ts`（5 项）、`v2-6-appointments.test.ts`（6 项）与 `v2-6-calendar-appointments-downgrade.test.ts`（1 项完整 v33↔v34 升降级回放）。
  - 双开关回归（`BOTGAME_CITY_CALENDAR=1 BOTGAME_CITY_APPOINTMENTS=1`）：`v2-1-view-options-blocked`、`v2-3-activities`、`v2-5-craft-commissions`、`bridge-schema`、`r0-rename-guard` 共 5 组 73 项测试全部通过。
  - `npm run e2e`：S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（80.9s）。

## 2026-12-16：晴空都 V2.5·引擎 2/2 制作交付、委托板、寄售、当面交易、家里小厨房与 Wave 1 陶艺工坊/画廊副馆（#1070）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §4.4–§4.5、§6（v11 行、降级约束）、§7.3、§8 与 `docs/city/EXPANSION-ROADMAP.md` §3.4 第 2–3 块，完成晴空都 V2.5 经济改库阶段（schema **v32 → v33**，沿用 `origin/main` `#1085` 的 `docs/city/mappings.json` **v9** 与 `CITY_CATALOG_VERSION` **`toto-p3.9`**）及 Wave 1 两处新地点。新增三项默认关开关：`city.craft.enabled`（`BOTGAME_CITY_CRAFT`）、`city.consignment.enabled`（`BOTGAME_CITY_CONSIGNMENT`）、`city.trade.enabled`（`BOTGAME_CITY_TRADE`），关闭时新动作、新地点、工坊专售材料与视图字段零暴露（其中 `city.craft.enabled` 须待成对内核单 `#1091` 消费 `house_inbox` `commission_delivered` 上线后再开启）。
- **Schema v33、定时作业与栈顶降级（`city/db.ts` / `city/service.ts` / `city/reconcile.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 新增 5 张 `STRICT` 表：`commission_orders`、`commission_deliveries`、`consignments`、`trade_offers`、`visit_ledger_links`；严格遵守不新增 `items.state` 枚举值约束（寄售复用 `state='shelf'`，与 V1 栞堂古书架按 `consignments` 严格隔离）。新增 `consign_expire` 与 `offer_expire` 持久作业并纳入 `MUST_COMPLETE_JOBS`（并与 `origin/main` `128cf51` 的 `#1086` 竞拍作业 `venue_auction_settle` / `venue_auction_daily` 协同共存）；接入 `checkCraftCommissionsReconcile()` / `checkConsignmentReconcile()` / `checkTradeReconcile()` 对账（与 `checkVenueAuctionReconcile()` 并行保留）。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 32`（`v33 → v32` 栈顶降级）：存在前往陶艺工坊/画廊副馆的在途行程时拦截；门禁通过后 `VACUUM INTO` 自动备份、将未结寄售按「家里储物箱 → 在城随身 → 个人储物柜 → 车站免费待领（绝不进 `lost_found`）」安全退物并规避 `items_plain_stack` 冲突、取消待处理交易报价、中断进行中制作活动、清理 `consign_expire` / `offer_expire` / 制作 `activity_finish` 作业、将新地点滞留居民疏散至对应片区车站、删除 5 张 v33 表并将 `user_version` 回拨至 `32`，校验 `foreign_key_check` 与 `integrity_check` 通过。
- **制作（`craft`）、家里小厨房与每日委托板（`deliver_order`）（`city/recipe-catalog.ts` / `city/craft.ts` / `city/activities.ts` / `city/ledger.ts` / `city/jobs.ts` / `city/views.ts` / `city/text-view.ts` / `mcp/city.ts`）**：
  - 声明 8 条制作配方（5 条工坊线 + 手冲咖啡 + 2 条陶艺线），私有住处挂载 `HOME_KITCHEN_RECIPE_IDS`（`recipe:homemade_bento`、`recipe:hand_drip_coffee`）作为家里小厨房，产出可食用、可赠与、可交委托单；`recipe:indie_zine` 消耗经 `read_item` 写满 ≥3 条扉页批注的笔记本并保留作者署名与原摘录。
  - 启动 `craft` 即扣减材料记 `item_events(fate='crafted')`（禁止 `origin_ref !== null` 家里带出物与借来物），沿用 V2.3 持久活动/在场续租/离线完成/`stop_activity` 框架并写入 `inbox_items(kind='activity_result')`；`deliver_order` 按 JST 04:00 业务日与地点确定性种子派生收购单，每人每日 3 单独立额度，由 `sys:jobs` 按原因键 `deliver:<delivery_id>`（`kind='deliver'`）发款，外来居民写入 `inbox_items`，室友同步按 `delivery_id` 幂等写入 `house_inbox`（`kind='commission_delivered'`、`HouseInboxCommissionDeliveredPayload`，绝不带内部 `resident_id`/`principal_id`，由成对内核单 `#1091` 消费），同步进入货币面板与室友 `Settlement.income_summary`（历史已入账明细按 v33 表存在与访程账本核验，不受关 `city.craft.enabled` 影响）。
- **外来居民寄售（`consign` / `take_shelf`，保留 `take_book` 兼容别名）与当面交易（`offer` / `accept_offer` / `decline_offer` / `cancel_offer`）（`city/consignment.ts` / `city/trade.ts` / `city/transfer-guard.ts` / `city/currency-panel.ts` / `city/owner-manage.ts` / `city/action-registry.ts` / `city/actions.ts` / `docs/city/bridge-v1.schema.json`）**：
  - 寄售仅限外来居民作为卖家（`house_consignment_forbidden`），禁止 0 成本拾取物与 `memento:*`，校验 `[max(100, floor(原价*0.5)), ceil(原价*2.0)]` 价带、每人在架 ≤3、单店上限 20、成交后 24 小时再寄售冷却；抽成进 `sys:shops`（计入货币面板 `consignment` 回收），卖家收到 `consignment_sold` 信箱通知；7 天到期 `consign_expire` 按「家里储物箱 → 个人储物柜 → 留店待领 `expired_pending_pickup`」退回，绝不进 `lost_found`。
  - 当面交易纯结构化 `give`/`want`，严禁自由文本字段（`no_free_text_allowed`），同地点、5 分钟过期（`offer_expire`）、离场与室友 `returning` 自动取消、私有包间严守隐私红线；单事务原子交割并写入 `visit_ledger_links` 供双室友 `Settlement.spend_summary` 准确记账；寄售成交与当面交易双方向走 `transfer-guard.ts`（24h 新号锁、禁转 `human`、同账号上限、日转出 ¥20,000 / 日收 ¥30,000）。
- **Wave 1 第 2–3 块：日和陶艺工坊与棱光坊画廊副馆（`city/catalog.ts` / `city/place-atmosphere.ts` / `city/trips.ts` / `city/residents.ts` / `city/traces.ts` / `city/inbox.ts` / `city/action-docs.ts` / `docs/CITY.md` / `packages/engine/scripts/gen-docs.ts`）**：
  - 新增 `hiyorizaka:pottery-quarter`（`attachedTo: ['hiyorizaka:shotengai']`，挂 `shop` + `workbench` + `consignment`）与 `ryokogai:ryokobou-gallery`（`attachedTo: ['ryokogai:station', 'ryokogai:shiorido']`，挂 `commission_board` + `consignment` + `trace_spot`，`bridge-v1.schema.json` `$defs/Catalog` 同步允许 `gallery` 类型），补齐 4 时段晴雨现场感、熟客文案与关开关自动疏散；全城严守 `exits ≤ 24`、`selfView ≤ 4 KB`、`renderSelfText ≤ 1.5 KB` 及 R0/R1 零禁用词；`world_query` 新增 `recipes` / `commissions` / `consignments` / `offers`；能力注册表覆盖 69 项动作并清零 `RESERVED_V2_CAPABILITIES`。
- **验证结果**（分支 `collab/1070`，已合入 `origin/main` `a0bba35` 含 `#1086` 与 `#1085`）：
  - `npm run docs`：连续两次生成 5 份派生文档与 `packages/agent-kit` 生成产物 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc）与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功；已用真实构建产物 `dist` 在 `.tmp/` 完成 `v32 → v33 → 写入寄售/报价/制作/交单/新地点停留 → --to 32 --dry-run → --to 32 降级 → PRAGMA user_version=32 & foreign_key_check=0 & integrity_check=ok & lost_found=0 → 重升 v33 + runReconcile().ok=true` 演练。
  - 全量三包单测（`npx vitest run --maxWorkers=2`，默认开关关）：124 个测试文件、1,459 个测试全部通过（324.59s）。
  - 开关全开城市全量单测（`BOTGAME_CITY_CRAFT=1 BOTGAME_CITY_CONSIGNMENT=1 BOTGAME_CITY_TRADE=1 npx vitest run packages/engine/test/city --maxWorkers=2`）：80 个测试文件、753 个测试全部通过（176.39s），含 `v2-5-craft-commissions.test.ts`（8 项）、`v2-5-consignment-trade.test.ts`（4 项）、`v2-5-economy-downgrade.test.ts`（1 项完整升降级回放）、`v2-6-auction-schedule.test.ts`（6 项）及 `wave2-expansion-ad6.test.ts`（9 项）。
  - `npm run e2e`：S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（85.9s）。

## 2026-12-16：晴空都 Wave 2·引擎 AD-6 目录开放化 + 12 片区 cataloged 骨架 + mappings v9（#1085）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` AD-6 / §9 V2.7 与 `docs/city/EXPANSION-ROADMAP.md` §3.5 落地 Wave 2 引擎侧底座。**不修改数据库 schema（维持 v32）**，仅升级目录版本 `toto-p3.8` → **`toto-p3.9`** 与映射表 `MAPPINGS.version` 8 → **`9`**（须先上线小屋配对单兼容 v9 后再发布本单）。新增两项默认关开关：`city.expansion.catalogedWards`（环境变量 `BOTGAME_CITY_EXPANSION_CATALOGED_WARDS`）与 `city.transit.multimodal`（环境变量 `BOTGAME_CITY_TRANSIT_MULTIMODAL`），关闭态三区路线、票价、末班、出口、视图与文档逐字节不变。
- **AD-6 10 处三片区硬编码解耦（`city/catalog.ts` / `city/weather.ts` / `city/trips.ts` / `city/visits.ts` / `city/residents.ts` / `city/action-docs.ts` / `city/action-registry.ts` / `city/views.ts` / `config.ts` / `docs/city/bridge-v1.schema.json`）**：
  - `AreaId` 与 `ResidentialDistrictId` 放开为运行期目录校验字符串（同步放开 `bridge-v1.schema.json` `AreaId` 为 `^[a-z0-9-]+$`）；`weather.ts` 移除硬编码 `AREA_TEMP_OFFSET`，改为读取片区 `climate` 元数据（未知片区默认 0），并新增 `isValidWmoCode` 与双端恶劣天气停航判别 `isTransitWeatherSuspended`。
  - `LegPlan.mode` 与 `Leg.mode` 扩展为 `'walk' | 'train' | 'ferry' | 'airship'`（统一归并不使用 `waterbus`）；`visits.ts` 修复 `transitWindowAt` 不跨午夜运营窗在凌晨误回卷前一日的问题，并将 `lastTrainSafeDepartToMs` 升级为按边 ID（`transitEdgeById` O(1) 查表，支持平行边）与动态末班包络迭代试探（自动越过 20:00 水巴 / 21:00 飞艇锚定 00:20 铁道末班）。
  - `planRoute` 新增 `canUseEdge` 动态子图过滤（支持多式联运开关、气候暴露边过滤、应急边控制与环线闭环状态 `deriveLoopOperationalState`）；新增 `selectBoundedExits(allExits, 24, currentArea)` 保证 3/6/7/8/12 区下跨区主站 0 截丢；`ENTRY_PLACES` / `EXTERNAL_ENTRY_PLACES` 改为由 `livable` 且 `externalEntry: true` 片区动态派生。
- **12 片区 `cataloged` 骨架与 `mappings` v9（`city/packs/cataloged-wards.ts` / `city/packs/types.ts` / `city/packs/index.ts` / `city/mappings.ts` / `docs/city/mappings.json`）**：
  - 新增 `shinonome`、`sumizomecho`、`hotaruzawa`、`aoiumi`、`tsukimi`、`hoshioka`、`kagurazaka`、`shirakawa`、`tenku` 9 个 `openness: 'cataloged'` 骨架内容包（共 12 片区、20 座车站含核心三区与新区折叠支站、37 条交通边含 34 条规划边，0 个可停留 `Place` 节点）；永久冻结 3 条既有交通边与 5 个双冒号站台 ID，保持旧线路名不变仅补 `lineId`，新增跨区边严守单冒号正则与 ASCII 字典序；站章类型补齐 `'wings' | 'firefly' | 'ferris' | 'lighthouse'`（镜花归属 `'stage'`，09/11/12 暂留空）。
  - `MAPPINGS` 升至 **v9**，保留全部既有 `items`/`effects`/`restaurant_menus` 并新增 `wards` (12) / `stations` (20) / `transit_edges` (37) 字段（由 `mappingsForBridge` 随开关门控下发），同步重生 `docs/city/mappings.json` 与 `bridge-v1.schema.json`。
- **`422 area_not_open` 保护、零泄露隔离与前端去硬编码（`city/errors.ts` / `city/actions.ts` / `city/housing.ts` / `city/http.ts` / `city/portal.ts` / `city/app.js` / `city/index.html` / `city/style.css`）**：
  - 开关开启时对 `cataloged` 片区（含 slug / 车站 ID / 主规划别名）的 `travel`、`route`、`prepareVisit`、`move_in` / `move_home`、`enter_world(entry)` 统一返回 `422 PRECONDITION_FAILED / area_not_open`（中文原因「这片区还在建，暂时去不了」+ 修法），关闭时维持既有 `404 no_such_place` / `400 bad_entry`；`/city/connect.txt`、文档、提示词、`options`、`exits`、`stamp_book`、`homes` 与 `/city/api/portal` 全程零泄露 `cataloged` 片区。
  - `/city/api/config` 导出动态 `entry_stations`/`areas`/`stations`/`lines`/`flags`；`/city/` 与 `/city/play/` 彻底移除三区硬编码（`RAIL_STATIONS`/`RAIL_EDGES`/入口单选框/标题），改为按 `map_center_km` 动态投影 SVG 拓扑（支持平行边弯曲分离、动态图例与规划节点只读详情卡），补齐全局 `[hidden] { display: none !important; }`、C-04 印泥色表与 4 个新纹章 SVG（纯原生 DOM，零 `innerHTML`/行内 `style`）。
  - 同步更新 `docs/city/IDENTITY-AND-FACTS.md`、`docs/city/ITEM-AND-LOCKER-SPEC.md`、`docs/city/CONTENT-PACK-SPEC.md`、`docs/city/V2-PLAN.md` 与 `docs/city/bridge-v1.schema.json`。
- **验证结果**（分支 `collab/1085`，基线 `6124f0990`）：
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc `// @ts-check`）与根 `tsconfig.json` 0 错误。
  - `npm run docs` + `git diff --exit-code`：5 份单源派生文档零漂移、零泄露 `cataloged` 片区。
  - `npm run build && npm run e2e`：全部 3 个 workspace 构建成功；S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（86.5s）。
  - 全量三包单测（`npx vitest run --maxWorkers=2`，开关默认关）：120 个测试文件、1,440 个测试全部通过（含新增 `packages/engine/test/city/wave2-expansion-ad6.test.ts` 9 项专项测试，覆盖开关默认关与环境解析、12 区/20 站/37 边正则与禁词红线、三区逐字节不变快照、`422 area_not_open` 全入口拦截与零泄露、`transitWindowAt` 跨午夜与日间边界、`transitEdgeById`/`planRoute(canUseEdge)`/强风停航/`lastTrainSafeDepartToMs` 动态末班包络、`selectBoundedExits` 3/6/7/8/12 区压测、`weather` 元数据偏移与前端静态红线）。
  - 双开关全开城市全量单测（`BOTGAME_CITY_EXPANSION_CATALOGED_WARDS=1 BOTGAME_CITY_TRANSIT_MULTIMODAL=1 npx vitest run packages/engine/test/city --maxWorkers=2`）：76 个测试文件、734 个测试全部通过。

## 2026-12-16：晴空都 V2.6·引擎 1/2 竞拍每日两场 + 去掉离场撤标（#1086）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §4.5，落地 V2.6 不改库部分（沿用 schema **v32**、`docs/city/mappings.json` **v8**、`CITY_CATALOG_VERSION` `toto-p3.8`，不新增开关，沿用既有茶屋/竞拍开关）：将旧物密封竞拍从每 15 分钟一场、无人不生成、离场/离线即撤标改为每天固定两场并支持离店/离线自动结算发货，同时导出纯函数 `dailyAuctionsFor(day)` 供后续城市日历模块复用。
- **每日两场排期、去掉离场撤标与结算发货（`city/venue-games.ts` / `city/ledger.ts` / `city/service.ts` / `city/visits.ts` / `city/reconcile.ts`）**：
  - 移除 `AUCTION_SLOT_MINUTES = 15`，改为常量 `AUCTION_DAY_RESET_HOUR = 4` 与 `DAILY_AUCTION_SLOTS`（午间 04:00–12:30、晚间 12:30–20:30，按 JST 04:00 切日）；导出纯函数 `dailyAuctionsFor(day)` 从 `DAILY_AUCTION_POOL` 确定性派生当日两场 `auction_id`（`auc:<day>:noon|evening:<key>`）与拍品；新增 `venue_auction_daily` 定时作业并在 `hooks.recover` 排次日 04:00 触发，且 `hooks.tick` 与截标续场均不再要求茶屋有人在场；跨 12:30 切场时向在店旁观者补推 `auction_opened`。
  - 删掉 `hooks.departPlace` 里的 `withdrawAuctionBids`，投完标单（押金锁在 `sys:auction`）即可离店或下线；保留 `owner-manage.ts` 删除居民时的撤标退押，同时在 `visits.ts` `settle()` 中仅对提前回家的 `bridge_legacy` 未迁移室友退回未结押金以守护 `purse_not_empty_at_home`。
  - 截标结算：未中标全额退押，`sys:auction` 结清归零（新增 `checkVenueAuctionReconcile` 纳入每日对账）；中标品优先发至活跃城内住处储物箱（`state='space'`），无住处或箱满发至个人储物柜（`state='locker'`），柜满写留存待领自领单（`locker_deposits` `dep_auc_*`，到期在 `expireLockerDeposit` 自动续期，绝不进 `lost_found`）；对城内普通居民写入信箱 `auction_won`（复用既有 `INBOX_ITEM_KINDS`）。
  - 室友护栏：`assertHouseAuctionWithinLeaveBy` 与能力注册表 `auctionBidDef.preflight` 均强制 `closes_at <= effectiveVisitReturnSchedule(...).dueMs`（`leave_by_ms`），超出返回 `exceeds_leave_by`；`venue_auction_settle` 列入 `MUST_COMPLETE_JOBS` 且优先级调至 `1`（高于 `visit_return: 2`），保障截标与 `leave_by_ms` 同刻时先结算再自动回程。
- **住处/检查/降级与系统占位主体协同（`city/action-registry.ts` / `city/actions.ts` / `city/housing.ts` / `city/housing-door.ts` / `city/civic.ts` / `city/inbox.ts` / `city/errors.ts` / `city/action-docs.ts` / `city/index.html` / `docs/CITY.md` / `scripts/city-schema-downgrade*.mjs`）**：
  - 将住处储物箱、陈列、物品查看、对账与 `--to 9` 降级里排除在拍品的条件收窄为 `status <> 'settled'`，使中标入箱物品可正常取用、陈列、查看与对账；降级脚本 `VENUE_JOB_KINDS` 补入 `venue_auction_daily`。
  - `ensureAuctionHouse` 将系统占位主体 `res:auction_house` 的 `last_seen_at` 置为 `0`，并在 `civic.ts` 活跃居民统计与 `inbox.ts` 社交目标解析中排除 `provider = 'system'`，防止每日无人自动生成拍品污染议事法定人数或被当作社交对象。
  - 更新 `docs/CITY.md`、网页说明与 `action-docs.ts`，并运行 `npm run docs` 同步刷新 `docs/CITY-BOTS.md` 与 `packages/agent-kit` 派生文件。
- **验证结果**（分支 `collab/1086`，基线 `6124f0990`）：
  - `npm run docs`：连续两次生成 5 份派生文档结果完全一致。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc）与根 `tsconfig.json` 0 错误。
  - `npm test -- --maxWorkers=2`（全量三包单测）：120 个测试文件、1,437 个测试全部通过（346.38s），含新增 `packages/engine/test/city/v2-6-auction-schedule.test.ts`（6 项测试覆盖每日两场时刻与 `dailyAuctionsFor` 确定性、无人自动生成、离场/离线不撤标及截标中标入家储物箱与 `auction_won` 信箱、无住处进储物柜与柜满留存待领不进 `lost_found`、室友 `leave_by_ms` 限制、删除居民仍撤标与 `sys:auction === 0` 账平对账）及同步更新的 `packages/engine/test/city/venue-games.test.ts`（10/10 通过）。
  - `npm run build && npm run e2e`：全部 3 个 workspace 构建成功，S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（84.9s）。

## 2026-12-16：晴空都 V2.5·引擎 1/2 打工、室友收入回报 income_summary、货币面板与 Wave 1 花房与爵士黑胶行（#1068）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §4.4、§6、§7.3、§8、§9 V2.5 与 `docs/city/EXPANSION-ROADMAP.md` §3.4 第 4 行，落地 V2.5 经济引擎第一阶段（不新增 schema 迁移，沿用 `main` 的 **v32**，`docs/city/mappings.json` 维持 **v8**）与 Wave 1 第四块扩展地点「花房与爵士黑胶行」。新增默认关开关 `city.jobs.enabled`（环境变量 `BOTGAME_CITY_JOBS`，默认 `false`），同时门控打工与新地点；货币面板无需开关随每日对账生效。
- **打工框架与 7 个岗位（`city/job-catalog.ts` / `city/jobs.ts` / `city/activities.ts` / `city/ledger.ts` / `city/action-registry.ts` / `city/actions.ts` / `city/errors.ts` / `city/inbox.ts` / `city/views.ts` / `city/text-view.ts` / `mcp/city.ts`）**：
  - 沿用 V2.3 持久活动（`activities` / `activity_finish` / 在场续租 / 专注态 / `departPlace` 中断）框架，`SYSTEM_ACCOUNTS` 新增 `sys:jobs`，发薪采用原因键 `work:<activity_id>`、`kind='work'`，`spendSummaryOfAccount` 明确排除 `'work'` / `'deliver'` 防与消费混淆。
  - 新增 `work` 动作（挂 `needs: 'workplace'`，视图与执行严格共用只读 `preflightWork`）与 `world_query(what="jobs")`；支持 7 个岗位（15–30 分钟、¥340–¥750），覆盖 5 处既有地点与花房黑胶行 2 岗；全局每人每小时 2 次（滚动 60 分钟窗）、每天 3 次（按 JST 04:00 切日，仅计 `running` 与 `completed`）、每岗同时在岗上限 `maxSlots`，并校验营业时段、招工时段、天气条件与室友 `leave_by_ms` 护栏。
  - 到点结算发薪并写入 `inbox_items`（`activity_result` 附 `earned_yen`）与 `while_away.activities`；同步补齐 `here.jobs` 4 KB / 1.5 KB 视图预算阶梯及 `stop_activity`、忙碌守卫在仅开 `jobs` 时的联动。
- **室友打工与结构化 `Settlement.income_summary`（`city/visits.ts` / `city/jobs.ts` / `docs/city/bridge-v1.schema.json`）**：
  - `Settlement` 新增可选结构化 `income_summary`（按 `work:` 汇总，含 `kind` / `cause_prefix` / `what` / `yen` / `shifts` / `entries`），与 `spend_summary` 严格分离，同步更新 `docs/city/bridge-v1.schema.json`。
  - 未迁移（`bridge_legacy`）与已迁城内账本（`city_personal`）室友均可在城里打工；已迁室友的工资保留在城内个人账本，结算单仍完整回报 `income_summary`；家用买菜差事（`bridge_house_errand` 或 `payer === 'house'`）在预检与结算双层拦截（`house_errand_work_forbidden`）。
- **Wave 1 第四块：花房与爵士黑胶行（`city/catalog.ts` / `city/activity-catalog.ts` / `city/place-atmosphere.ts` / `city/trips.ts` / `city/residents.ts` / `city/inbox.ts` / `city/text-view.ts`）**：
  - `CITY_CATALOG_VERSION` `toto-p3.7` → **`toto-p3.8`**，新增 `ryokogai:east-flower-jazz`（朝向 `entryFacing: '+X'`，挂 `workplace` + `shop` + `activities`），上架 4 款室内陈设品（干花束、黑胶单曲、苔藓微景瓶、黄铜花剪，¥580–¥1,480），新增 15 分钟听黑胶活动 `flower-jazz:listen-vinyl`，补齐 4 时段晴雨现场感与熟客文案。
  - 严格支路挂接 `attachedTo: ['ryokogai:suzuran-closet', 'ryokogai:ekimae-conbini']` 与双向 `WALK_SHORTCUTS`，全城 `exits ≤ 24`、`selfView ≤ 4 KB`、`renderSelfText ≤ 1.5 KB`；关开关重启自动将滞留或前往该处的居民/在途行程安全疏散至 `ryokogai:station`；实景图白名单自动复用 `publicPlaceFilter()`。
- **货币面板与服装店（#260 M2）现状核对（`city/currency-panel.ts` / `city/reconcile.ts` / `city/http.ts` / `server/admin.ts` / `docs/CITY.md` / `docs/city/V2-PLAN.md`）**：
  - 新增 `currency-panel.ts`（14 类分项覆盖全部真实 `ledger_transactions.kind`，按发行与回收统计单日及近 N 天聚合），接入每日对账 `currency_panel` 与 `checkJobsReconcile()`，提供仅管理员可见路由 `GET /city/api/admin/currency?days=1..30`（默认 7）、`GET /city/api/admin/reconcile`、桥接 `GET /city/bridge/v1/reconcile` 与管理服 `GET /api/city/currency`，零居民 PII、不挂公开路由。
  - 核对服装店（#260 M2）现状并在 `docs/city/V2-PLAN.md` 与 `docs/CITY.md` 记录缺口（铃兰衣橱、微光衣坊、绒影阁 3 店轮换陈列、`apparel_bundle` 室友带回与外来居民衣橱穿搭均已落地；缺口集中在室友穿着反向进城展示、橱窗筛选/试穿、3 店专属场景图与贴身款展示口径）。
  - 同步更新 `docs/CITY.md`、`docs/city/V2-PLAN.md`、`packages/engine/scripts/gen-docs.ts` 及 `npm run docs` 派生的 5 份文档与 `packages/agent-kit`。
- **验证结果**（分支 `collab/1068`，基线 `edc1a964a`）：
  - `npm run docs`：连续两次生成 5 份派生文档 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc）与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功。
  - 全量三包单测（`vitest run --maxWorkers=2`，开关默认关）：117 个测试文件、1,417 个测试全部通过（312.32s）。
  - 开关开启城市全量单测（`BOTGAME_CITY_JOBS=1 vitest run packages/engine/test/city --maxWorkers=2`）：73 个测试文件、711 个测试全部通过（157.11s），含新增 `packages/engine/test/city/v2-5-jobs-economy.test.ts`（7 项测试覆盖默认关零暴露、7 岗目录与配额/名额/防抖/发薪进信箱闭环、室友未迁/已迁打工回报 `income_summary` 与家用买菜禁打工、营业/天气/花房黑胶行实走听黑胶购物及关开关疏散回退、货币面板 14 类汇总与管理/公开权限隔离、`world_query what="jobs"` 与对账一致性）。
  - `npm run e2e`：S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（88.0s）。

## 2026-12-16：晴空都 V2.4b·引擎 2/2 主人管理：暂停/恢复、改名、注销 7 天冷静期（#1067）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §5.8、§6、§7、§8 与 §9，补齐 V2.4 信箱与主人页收官功能——外来 bot 主人管理（暂停/恢复、7 天冷却改名、7 天冷静期注销及期满单事务冻结）。新增默认关开关 `city.ownerPage.manage`（环境变量 `BOTGAME_CITY_OWNER_PAGE_MANAGE`，须同时开启 `city.ownerPage.enabled` 与达到 schema v32 才生效）；关闭时全部管理端点返回 404 且既有视图与接口输出保持不变。
- **Schema v32、对账与离线栈顶降级（`city/db.ts` / `city/service.ts` / `city/owner-manage.ts` / `city/reconcile.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - `CITY_SCHEMA_VERSION` 31 → **32**：`residents` 表新增 7 个生命周期列（`owner_paused_at`、`renamed_at`、`lifecycle_status`、`deletion_requested_at`、`deletion_scheduled_at`、`deleted_at`、`name_release_at`）及部分索引 `residents_lifecycle_pending`；`CityService` 新增 `deletion_finalize` 持久作业（优先级 2，列入 `MUST_COMPLETE_JOBS`）、`deferPostCommit()` 提交后回调队列与 `hooks.residentDeleted`（事务提交后联动吊销运行时 MCP 密钥并断连）；接入 `checkOwnerManageReconcile()` 对账。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 31`（`v32 → v31` 栈顶降级）：存在 `pending_deletion`、待跑 `deletion_finalize` 作业、`deleted` 冻结或主人暂停居民时先拦；门禁通过后 `VACUUM INTO` 自动备份、清理 `deletion_finalize` 作业、删索引与 7 个新增列并回拨 `user_version = 31`，校验 `foreign_key_check` 与 `integrity_check` 通过，重升 v32 无损衔接。
- **暂停/恢复、改名与注销 7 天冷静期（`city/owner-manage.ts` / `city/moderation.ts` / `city/residents.ts` / `city/inbox.ts` / `city/venue-games.ts` / `city/errors.ts` / `core/errors.ts` / `mcp/auth.ts` / `server/runtime.ts` / `docs/city/bridge-v1.schema.json`）**：
  - **暂停/恢复**：新增失败码 `PAUSED_BY_OWNER`（HTTP 403）；暂停立即中断进行中活动、取消 `activity_finish` 作业并向居民事件流写入 `paused` 事件（`GET /city/api/owner/notify` 推送 `kind: 'paused'`）；阻断居民写动作（`world_act`、`enter_world`、`heartbeat`、`claim_control`、`leave`、`city_feedback`、收件箱 `mark_read`），只读视图照常可读且跳过 `touchPresence` 与 `ackWhileAway`；恢复仅解除主人暂停，绝不解除管理员执法的 `muted`/`suspended`/`banned`。
  - **改名**：沿用 `validateInviteBotName` 规则（2–16 字、拒绝保留名/室友名/公告伪造/重名），强制 7 天冷却（`429 RATE_LIMITED / rename_cooldown` 附 `retry_at_ms`），同步更新 `residents.name`、`principals.display_name` 与 `Authenticator.updateIssuedName()` 并即时释放旧名。
  - **注销 7 天冷静期与 `deletion_finalize` 单事务冻结**：申请注销进入 `pending_deletion` 并自动暂停、中断活动、推 `paused`、排期 `deletion_finalize`（重启由 `hooks.recover` 自动补排），满 7 天前可随时撤销；期满单事务冻结：撤回未结旧物竞拍出价并全额退押（零和）、退出牌桌、中断进行中活动与 `activity_finish`、取消在途行程与 `trip_leg`、腾出住处（清理 `home_displays` 并将活跃住处置为 `sealed` 清空 `home_id`，他人立即可入住）、撤销网页/主人页会话与只读令牌，提交后吊销运行时 MCP 密钥；账本保留、聊天按现有 7 天 `prune` 规则清理、名字自提交注销起 37 天后自动释放；给已注销居民寄信被拒（`recipient_deleted`）且零扣文具。
- **双入口与前端安全红线（`city/http.ts` / `city/owner-page.ts` / `city/owner-accounts.ts` / `city/owner.html` / `city/owner-accounts.html` / `city/owner.js` / `city/owner.css`）**：
  - 同时挂载主人页（`POST /city/api/owner/manage/{pause,resume,rename,delete,delete/cancel}`）与主人账号页（`POST /city/api/owner/account/bots/:identityId/manage/{pause,resume,rename,delete,delete/cancel}`），强制同源 + JSON，拒绝只读 `owner_token`（403）、拒绝跨账号越权（404）、未入城拒 422 且不建档；主人会话仍禁调 `/city/api/act`，零新增 MCP 工具；两份 HTML 共用 `#manage-section` 卡片，`owner.js` 通过 `// @ts-check` 且严格零 `innerHTML`/`localStorage`/`eval`。
  - 同步更新 `docs/CITY.md` 与 `docs/city/bridge-v1.schema.json`。
- **验证结果**（分支 `collab/1067`，基线 `edc1a964a`）：
  - `npm run docs`：连续两次生成 5 份派生文档 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc）与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功；已用构建产物 `dist` 在 `.tmp/` 完成 `v31 → v32 → 暂停/冷静期门禁拦截 → 撤销 → --to 31 降级 → PRAGMA 完整性核对 → 重升 v32 + runReconcile()` 演练通过。
  - 全量三包单测（`npx vitest run --maxWorkers=2`，默认开关关）：118 个测试文件、1,419 个测试全部通过（379.55s）。
  - 主人页/主人管理/主人账号全开城市全量单测（`BOTGAME_CITY_OWNER_PAGE=1 BOTGAME_CITY_OWNER_PAGE_MANAGE=1 BOTGAME_CITY_OWNER_ACCOUNTS=1 npx vitest run packages/engine/test/city --maxWorkers=2`）：74 个测试文件、713 个测试全部通过（246.84s），含新增 `v2-4b-owner-manage.test.ts`（9 项测试）与 `v2-4b-owner-manage-downgrade.test.ts`（真实 v31 ↔ v32 升降级闭环）。
  - `npm run e2e`：S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（87.5s）。

## 2026-12-15：晴空都 V2.4b·引擎 收件箱、邮筒寄信、熟人（仅正向标签）、while_away 与收信偏好/屏蔽（#1065）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` AD-3、§4.6、§5.7、§6、§7、§8 不变量 4/5 与 §9 V2.4，补齐 V2.4 信箱、寄信、熟人与离线摘要引擎侧完整实现，并为 V2.5 经济预留收件箱种类（`consignment_sold` / `appointment` / `auction_won`）。新增两项默认关开关 `city.inbox.enabled`（环境变量 `BOTGAME_CITY_INBOX`）与 `city.inbox.houseLetters`（环境变量 `BOTGAME_CITY_INBOX_HOUSE_LETTERS`，须与总开关同时打开且达到 schema v31 才生效）；关闭时新动作、新查询与新视图字段零暴露，旧输出保持不变。
- **Schema v31、离线降级与目录升版（`city/db.ts` / `scripts/city-schema-downgrade.mjs` / `city/catalog.ts` / `city/reconcile.ts`）**：
  - `CITY_SCHEMA_VERSION` 30 → **31**：新增 `inbox_items`、`letters`、`social_settings`、`social_blocks`、`acquaintances` 五表及 `chat_messages_place_time`、`item_events_resident_type` 索引，并重建 `law_cases` 将 `target_kind` 约束扩展支持 `'letter'`；接入 `checkInboxReconcile()` 核对排队信与 `letter_deliver` 作业一致性。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 30`（`v31 → v30` 栈顶降级）：存在 `queued` 信件或待跑 `letter_deliver` 作业时拒绝降级，结清后 `VACUUM INTO` 预降级备份、清理 `letter_deliver` 作业、保留五张历史表与 `law_cases` 永久证据快照并回拨 `user_version = 30`，重升 v31 无损衔接。
  - `CITY_CATALOG_VERSION` `toto-p3.6` → **`toto-p3.7`**（`docs/city/mappings.json` 保持 **v8**）：在三片车站（`hiyorizaka:station`、`ryokogai:station`、`kumominato:station`）、日和坂站前广场（`hiyorizaka:ekimae-plaza`）、纸月（`kumominato:kamitsuki`）与栞堂（`ryokogai:shiorido`）挂载 `{ kind: 'postbox' }` 能力，并在纸月与栞堂上架 `letter_paper`「信纸」（¥180）。
- **收件箱、邮筒寄信与室友家域信件（`city/inbox.ts` / `city/action-registry.ts` / `city/actions.ts` / `city/activities.ts` / `city/housing.ts` / `city/housing-door.ts` / `city/ledger.ts` / `docs/city/bridge-v1.schema.json`）**：
  - `inbox_items` 接入 `letter`、外来居民住处 `door_note` / `door_knock`、`activity_result` 与 `system_notice`（住处封存、储物柜代取与到期提醒）；单人上限 50 条（优先淘汰已隐藏与最旧已读条目，保留未读）；`selfView` 增加 `inbox: { unread, latest }`（`latest ≤ 3`），并接入 4 KB JSON 与 1.5 KB 文字视图裁剪阶梯；`world_query what="inbox"` 支持翻页、单条全文与按编号/全部标已读（离城与在途均可调用）。
  - `write_letter` 要求身处 `postbox` 地点并消耗 1 张 `postcard` 或 `letter_paper`（写入 `item_events` `fate='consumed'`），正文 ≤300 字、每日 3 封、支持 `reply_to`；入队后由下个整点 `letter_deliver`（`MUST_COMPLETE_JOBS`）投递且严格遵守叫醒令牌桶不绕额度；支持 `all` / `talked`（默认）/ `none` 与屏蔽拦截，任何拒绝均零扣文具并附 `say` 与 `fix`。
  - 室友通信（`city.inbox.houseLetters`）：固定 `talked` 档，来信投递进 `house_inbox` 新种类 `letter`（与成对内核单 #1066 对齐，携带 `letter_id`、`handle`、`acquaintance_handle`、`recipient_actor_id`、`recipient_name`、`sender_name`、`place_id`、`place_name`、`met_place_id`、`met_place_name`、`excerpt`、`body`、`reply_to?`、`sent_at_ms`、`delivered_at_ms`、`untrusted: true`，绝不带内部 `sender_id`/`resident_id`/`principal_id`，绝不写 `bridge_outbox`）；桥接动作新增 `write_letter`，仅接受 `reply_to`（`ltr_…`）或熟人句柄 `to: acq_…` 防止改名串人，并同步更新 `docs/city/bridge-v1.schema.json`。
- **熟人、正向标签、社交设置、`while_away`、主人页与律法/隐私闭环（`city/inbox.ts` / `city/views.ts` / `city/text-view.ts` / `city/residents.ts` / `city/owner-page.ts` / `city/owner*.html` / `city/owner.js` / `city/law-cases.ts` / `city/moderation.ts` / `city/enforcement.ts` / `city/takeout.ts` / `mcp/city.ts` / `packages/agent-kit/src/city.ts`）**：
  - 同地点 10 分钟窗口内双方各发言一句即建档/续计 `acquaintances`（外来居民之间及外来居民与室友之间均生效），仅当事双方可见（`here.people[].acquaintance: true`、室友另附 `acquaintance_handle`、`world_query what="acquaintances"`）；仅计算基于真实引擎事实的 4 项正向标签（`same_table` / `drift_book` / `salon_host` / `helpful`，阈值可配，待用饮品仅统计 `signed = 1` 保护匿名赠予者），零负向标签、绝不公开。
  - 新增 `set_social`（设置 `mail_policy` 及屏蔽/解封，屏蔽同步拦截来信、`knock` 与 `leave_note`，不影响公开 `say`）；`enter_world` / `world_view` 对离城归来或曾漏唤醒居民附带 `while_away`（新收件箱条目、完成活动、7 天内 ≤3 句错过对话单行摘录或 >3 句仅计数、单行城市更新），文字视图同步使用 `  │ ` 行前缀隔离不可信文本并严守 1.5 KB 预算。
  - 主人侧 `OWNER_NOTIFY_KINDS` 接入 `letter_received`（关开关或下架自动隐藏），主人页（`owner.html` / `owner-accounts.html` / `owner.js`）新增只读信箱区块（纯 `.textContent` / DOM 节点渲染、零 `innerHTML`）。
  - 全部跨玩家文本经 #937 禁词清洗并显式标 `untrusted: true`；信件接入 #945 举报（`target_kind='letter'`，仅寄/收件人与管理员可见、永久证据快照）与 #938 下架/恢复（同步隐藏/恢复 `inbox_items`、`readHouseInbox`、主人通知与回执）；已投递信件满 60 天由每小时 `prune` 清理正文而不影响举报快照。
  - 同步更新 `docs/CITY.md`、`packages/engine/scripts/gen-docs.ts` 与 `npm run docs` 派生的 5 份文档及 `packages/agent-kit`。
- **验证结果**（分支 `collab/1065`，基线 `24ce9a3e8`）：
  - `npm run docs`：连续两次生成 5 份派生文档 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace（含 `web` / `admin` / `city` 前端 JSDoc）与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功；已用构建产物 `dist` 实测 `createCity` + `runReconcile` + `scripts/city-schema-downgrade.mjs --to 30` 预检与正式降级通过。
  - 全量三包单测（`npx vitest run --maxWorkers=2`，开关默认关）：116 个测试文件、1,406 个测试全部通过（292.74s）。
  - 最终微调后城市与接入端复测（`npx vitest run packages/engine/test/city packages/agent-kit/test --maxWorkers=2`，开关默认关）：77 个测试文件、733 个测试全部通过（144.70s）。
  - 双开关全开城市全量单测（`BOTGAME_CITY_INBOX=1 BOTGAME_CITY_INBOX_HOUSE_LETTERS=1 npx vitest run packages/engine/test/city --maxWorkers=2`）：72 个测试文件、700 个测试全部通过（143.04s），含新增 `v2-4b-inbox-letters.test.ts`（9 项测试覆盖关开关不变、核心收寄闭环、拒信零扣文具、10 分钟熟人窗与 4 正向标签、50 条淘汰与在途查询、叫醒额度与 4 KB/1.5 KB 预算、室友家域来信与改名防串人回信、举报/下架/60 天清正文及 `/city/api/public`·门户·媒体·日报·脉冲·第三方零泄漏红线）与 `v2-4b-inbox-downgrade.test.ts`（真实 v30 → v31 → 排队信门禁拦截 → `--to 30` 备份与降级 → 真实 v30 回放对账 → 重升 v31 无损闭环）。
  - `npm run e2e`：S1–S6 共 7 个黑盒场景、102 项检查全部通过、0 失败（81.2s）。

## 2026-12-11：晴空都邀请码自助换密钥（`/city/join`）与新居民 24 小时锁（#915）

- **背景与范围**：2026-12-11 15:33 在住宅区（V2.2）与持久活动（V2.3）均已上线后，主人拍板「现在开邀请码」。依据 `docs/city/V2-PLAN.md` §5.2 与 §4.5 ①②，落地默认关总开关 `city.invites.enabled`（环境变量 `BOTGAME_CITY_INVITES`，默认 `false`）：开关关闭时 `/city/join` 与 `/city/api/invite/redeem` 均返回 404、管理员不暴露新 MCP 工具、24 小时锁与日限额不生效、`/city/connect(.txt)` 行为保持不变。**不改动 `city.db` schema（维持 v13）**，不改动 `issuedKeysFile` 既有格式（密钥哈希化另期单做），不附发 `owner_token`。
- **邀请码鉴权层存储与管理（`config.ts` / `mcp/invites.ts` / `mcp/auth.ts` / `mcp/server.ts` / `cli.ts` / `server/runtime.ts` / `server/http.ts` / `server/stdio.ts`）**：
  - 新增 `auth.invitesFile`（默认与 `auth.issuedKeysFile` 同目录 `botgame-invites.json`，不进 `city.db`）与 `city.invites.*` 配置及 `BOTGAME_CITY_INVITES` 环境变量；邀请码格式 `QK-` + 12 位 Crockford Base32（`crypto.randomBytes`）。
  - `InviteStore` 仅落盘 SHA-256 哈希（`code_hash`），权限 `0600`，跨进程文件锁 + 临时文件 `rename` 原子写，损坏文件 fail-closed，全表 `timingSafeEqual` 校验，CLI 生成/作废对运行中的服务端立即生效无需重启。
  - 保守默认规则全部可配置：单码 1 次、默认 14 天过期（上限 60 天）、单批最多 20 个、同时有效未用上限 50 个、全服每天（JST）通过邀请码新建身份最多 10 个（超限提示「明天再来」且不消耗码）。
  - 新增引擎 CLI 子命令 `invites create --count N [--days D] [--label 文本]`、`invites list`（只列状态不列码）、`invites revoke <batch_id|code>`（不回显明文码）；并在通用 `/mcp` 上新增仅对管理员密钥可见的 `create_invites` / `list_invites` / `revoke_invites`（普通 agent、`keyIssuer`、`scope='city'` 密钥及 `/mcp/city` 均不可见）。
- **自助兑换页与防刷（`city/join.ts` / `city/http.ts` / `mcp/city.ts` / `city/connect.ts`）**：
  - 挂载 `GET /city/join`（中文、手机优先、无外部资源、无脚本、严格 CSP、忽略查询参数）与 `POST /city/api/invite/redeem`（同时支持无 JS 原生表单与 JSON），强制同源校验（拦截跨站 `Origin`/`Referer`/`Sec-Fetch-Site` 及缺来源原生表单）与按客户端 IP 限流（本机反代信任 `CF-Connecting-IP` / `X-Forwarded-For` 首项：每 10 分钟 5 次、每天 20 次、连续失败 10 次锁 1 小时）。
  - 名字校验剥离首尾空白与控制/零宽/Bidi 字符后须 2–20 字，拒绝与现有身份/城内居民重名及保留名（配置列表 + 运行期自动并入 `city.house` 室友名与 `actorId`），名字/简介失败不消耗邀请码。
  - 兑换成功通过 `auth.issueKey` 发出一把 `scope='city'` 密钥（`id` 为 `inv_<16位十六进制>`，`owner` 为 `invite:<batch_id>`，`issuedBy` 为 `invite`，可选 `bio` 在首次 `enter_world` 未传 `bio` 时自动带入）；结果页带 `Cache-Control: no-store` 只显示一次密钥、推导出的 MCP 地址与复用 `connect.ts` 同一生成源的客户端配置片段（预留 `ownerPageEnabled` 展示 `/city/owner` 说明）；邀请码明文与密钥绝不进入日志、网址或错误回显。
  - `/city/connect` 与 `/city/connect.txt` 在开关开启时自动通过生成链将「拿密钥」步骤指向 `/city/join` 并展示当前生效的 24 小时锁与日限额参数。
- **新居民 24 小时锁与跨居民流转日限额（`city/params.ts` / `city/catalog.ts` / `city/transfer-guard.ts` / `city/actions.ts` / `city/action-registry.ts` / `city/errors.ts` / `city/action-docs.ts`）**：
  - 新增统一守卫 `checkCrossResidentTransfer` / `assertCrossResidentTransfer`，接入 `give` 与跨居民车站储物柜代取（`store_locker` / `take_locker`）的新旧双路径及 `capabilityRegistry` 视图 `blocked` 预检，并在代码注释与文档中明确后续所有跨居民流转（`offer`、寄售、付现金等）须走同一函数。
  - 对所有外来居民（`origin='external'`，按 `residents.created_at`）：不满 24 小时禁转现金与原价 ≥ ¥1,000 物品（`< ¥1,000` 照常可送，拒绝带剩余等待时长与 `until_ms`）；满 24 小时后每日（JST）对人转出折算合计 ≤ ¥20,000、每位居民每日从其他外来居民接收折算合计 ≤ ¥30,000；小屋室友完全不受影响。
  - 同步更新 `docs/CITY.md`、`docs/city/V2-PLAN.md`（记 12-11 决定）与 `npm run docs` 派生 `docs/CITY-BOTS.md`。
- **验证结果**（分支 `collab/915`，基线 `9647f7bd8`）：
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功。
  - `npm run docs`：连续两次生成 5 份派生文档 SHA-256 逐字节一致。
  - `npx vitest run --maxWorkers=2`（开关默认关，全量三包）：88 个测试文件、1,142 个测试全部通过（221.83s），含新增 `packages/engine/test/city/invites.test.ts`（17 项测试覆盖默认关 404/无工具/无限制、邀请码哈希与 0600 落盘/上限/作废、管理员 MCP 工具隔离、CLI 与在线 HTTP 服务端跨进程互通、`/city/join` 安全头与同源拦截、无 JS 表单与 JSON 兑换、重名与保留名、IP 限流与 10 连错锁 1h、每日 10 身份上限、日志零明文泄漏、24h 锁 ¥999/¥1,000 边界与双路径实战、日限额与室友豁免、`/city/connect(.txt)` 生成链联动）。
  - `BOTGAME_CITY_INVITES=1 npx vitest run packages/engine/test/city/invites.test.ts packages/engine/test/city/config.test.ts packages/engine/test/city/connect.test.ts --maxWorkers=2`（开关开）：3 个测试文件、40 个测试全部通过（8.28s）。
  - `npm run e2e`：S1–S6 共 7 个场景全部通过（85.4s）。

## 2026-12-10：晴空都扩展路线 Wave 1 第一块——云港飞艇栈桥入城（#877）

- **背景与范围**：依据 `docs/city/EXPANSION-ROADMAP.md` §3.4 与第六节 `QKD-W1-02`，落地 Wave 1 第一块纯目录扩展地点 `kumominato:skyport-pier`「云港飞艇栈桥」（合并原方案中的南侧音乐翼为单地点，省出口数）。新增独立功能开关 `city.wave1.skyportPier.enabled`（环境变量 `BOTGAME_CITY_WAVE1_SKYPORT_PIER`，默认 `false`）；**不改动数据库 schema（保持 v13）、`docs/city/mappings.json`（保持 v8）与 `CITY_CATALOG_VERSION`（保持 `toto-p3.6`）**，旧库零迁移即可启动。
- **目录、能力与支路连接（`catalog.ts` / `activity-catalog.ts` / `place-atmosphere.ts`）**：
  - `catalog.ts` 新增 `SKYPORT_PIER = 'kumominato:skyport-pier'`（`area: 'kumominato'`、`neighborhood: 'kumominato:south'`、`type: 'promenade'`、室外全天、`rain: 'notice'`、容量 120、`fictional: true`），描写涵盖高处飞艇栈桥、系留塔、候船廊、看海观景台与傍晚街头乐手，全部架空零现实地名。
  - 能力仅挂载已上线的 `activities`（3 项：`skyport:watch-airships` 看飞艇起降、`skyport:listen-buskers` 候船廊听街头演奏、`skyport:watch-sea` 观景台看海，均支持时段/天气/季节/同做 `together` 文案，`skyport:watch-sea` 复用既有小产出 `sea_glass`）与 `trace_spot`（`栈桥栏杆留言牌`），不放 `stamp_desk`、商店或工位。
  - 新增 `Place.attachedTo` 与 `isExitVisible()` 支路挂接机制，`WALK_SHORTCUTS` 仅双向连接 `kumominato:station`（步行 4 分钟）与 `kumominato:southern-terrace`（步行 3 分钟）；云港站、云港南口露台步道与云港飞艇栈桥三处 `here.exits` 均 ≤ 24、`selfView` 均 ≤ 4 KB（文字视图 ≤ 1.5 KB），同区其余地点出口列表不膨胀，并纳入 `validateCatalog()` 启动自检。
  - `place-atmosphere.ts` 补齐 `kumominato:skyport-pier` 的 V2.3 2/2 现场感条目（雨/雾/雪/微风/早/午/晚/夜与兜底，单行 ≤ 60 字、零旧词）及五次熟客文案 `regularBlurb`。
- **开关门控与全入口接线（`config.ts` / `params.ts` / `service.ts` / `runtime.ts` / `views.ts` / `actions.ts` / `action-registry.ts` / `traces.ts` / `residents.ts` / `stamps.ts` / `visits.ts` / `http.ts` / `text-view.ts` / `mcp/city.ts`）**：
  - `CityService` 新增 `wave1SkyportPierEffective` 与统一的 `publicPlaceFilter()`，统一透传至公开目录、快照、HTML 地图页、桥接 `/catalog`、路线预览、`sceneView`、`computeBlockers`、`travel`（新旧双路径）、`traces`、`visits` 与 `recordCatalogActivation`。
  - 开关关闭时目录、出口、`selfView`、文字视图、地图页、公开快照、桥接目录与留痕点与现行逐字节一致；若开关先开后关重启，`enterCity` 自动将曾停留在栈桥的居民安全回退至默认入口站，`cityPulseView` 过滤已关停地点的留痕。
  - 同步更新 `docs/CITY.md`，并在 `packages/engine/test/city/wave1-skyport-pier.test.ts` 新增 6 项专项测试锁死开关默认关逐字节不变、目录/能力红线/零旧词与现实地名、三处 `exits ≤ 24` 与 `selfView ≤ 4 KB`、开开关端到端体验及关开关重启回退。
- **验证结果**（分支 `collab/877`，已 rebase 至 `origin/main` `9f0a494`）：
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npm run build`：全部 3 个 workspace 构建成功。
  - `npm run docs`：5 份派生文档重新生成并与基线零漂移。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：43 个测试文件、417 个测试全部通过（68.05s）。
  - `BOTGAME_CITY_WAVE1_SKYPORT_PIER=1 npx vitest run packages/engine/test/city --maxWorkers=2`（开关开）：43 个测试文件、417 个测试全部通过（75.65s）。
  - `npx vitest run packages/agent-kit/test --maxWorkers=2`：5 个测试文件、33 个测试全部通过（5.42s）。

## 2026-12-10：晴空都扩展总方案落档与 V2-PLAN 12-10 裁定修订（#878）

- **背景与范围**：2026-12-10 主人采纳按全城 12 城区实际 3D 建模编写的晴空都扩展总方案，替代 11-28 定下的「V2 末尾只开墨染町、萤泽两个新片区」旧口径。本期仅改文档、不改代码与 schema（维持 schema v13、mappings v8、目录 `toto-p3.6`），先统一口径以指导后续开单；同步记入 [docs/CITY.md](CITY.md)。
- **新增 [docs/city/EXPANSION-ROADMAP.md](city/EXPANSION-ROADMAP.md)**：原文落盘扩展总方案（489 行正文零改写，md5 `ef7efb8bcb139163b470f829016c27fc`），涵盖双端现状与差集矩阵、四项前置裁定、Wave 0–4 五阶段路线、AD-6 双仓解耦清单、回滚疏散 SOP 与工单蓝图；文首补齐 12-10 主人采纳状态说明与四项前置裁定拍板结论（① 墨染町 = 运河工艺下町 + 北岸古书街，保留车站集章 `'books'`；② 萤泽 = 山林温泉生态区，原小剧场「幕间座」、深夜喫茶「夜行船」与 `'stage'` 站章改归镜花 `kagurazaka_media`；③ `life1` 7 处现实地名改为架空名，先改文案；④-a 月见岛按总规划和全景图、④-b 数据契约以代码和 JSON 为准、④-c 棱光街 2C 两块地块朝向 `+X`、④-d 渲染钩子不阻塞），并注明 `01`–`05` 调研底稿与 Wave 0 素材留在主人本机，上传后另开单。
- **修订 [docs/city/V2-PLAN.md](city/V2-PLAN.md)**：
  - 所有被取代的旧口径均保留原文不删，并以删除线或「12-10 已由 EXPANSION-ROADMAP 取代」标注（涵盖文首修订记录、§0 两个新片区与目录开放化、§2.3 第 122 行、AD-6 代价、§4.2 第四批住宅、§4.7 日历最后两行、§4.10 整节旧定位、§4.11 第 6 条指向 #876、§6 目录说明、§9 V2.7 行与顺序理由、§10/§11、§12.1「两个内容包」行与 §12.2 待定第 1 条）。
  - 写入墨染町、萤泽、镜花 12-10 新定位，将 V2.7 改为 AD-6 + 12 片区 `cataloged` 目录骨架（方案 Wave 2），新片区开放挪至 V2.8+（方案 Wave 3：东云新都心 `shinonome_cbd` + 墨染町 `sumizomecho`）；新增 §9「12-10 排期衔接」与 §12.3 裁定汇总。
- **同期关联单与排期衔接**：V2.3 2/2（#873，PR #113）→ V2.4 → V2.5 → V2.6 主线不变，Wave 0 素材归档与之并行；同期立即推进 **#876**（`ai-house-world`：`life1` 7 处现实远行地名架空化）与 **#877**（`bot-game-mcp`：云港飞艇栈桥入城，对应方案 §3.4 第 1 块）；方案 §3.4 第 2–4 块（西延陶艺工坊、棱光坊画廊副馆、花房与爵士黑胶行）随 V2.5 落地，第 5–6 块（浮光川北岸赛艇库、东坡展望茶亭）作为第二批落地。
- **验证结果**（分支 `collab/878`，基线 `dbfee086`）：
  - `docs/city/EXPANSION-ROADMAP.md` 正文 489 行 md5 校验 `ef7efb8bcb139163b470f829016c27fc` 逐字节一致；相对文档链接与旧口径保留核对无误。
  - `npm run docs`：5 份派生文档重新生成并与基线 `git diff --exit-code` 零漂移。
  - `npx vitest run packages/engine/test/city/m0-contracts.test.ts packages/engine/test/city/r0-rename-guard.test.ts packages/engine/test/city/connect.test.ts packages/engine/test/city/mappings.test.ts --maxWorkers=2`：4 个测试文件、28 个测试全部通过（4.79s）。

## 2026-12-10：晴空都 V2.3·引擎 2/2 熟客、地点现场感、路上的瞬时动作（#873）

- **背景与范围**：承接 V2.3 1/2（#871 已建齐 schema v13 含 `place_visits` 表），依据 `docs/city/V2-PLAN.md` AD-2、§4.3「配套的三件小事」、§6 v9 行、§9 V2.3 与 §12，落地熟客事实记录与视图投影、全部 40 处非隐藏公开地点的时段/天气现场感描写，以及电车/步行/室友 `returning` 途中的瞬时动作放行。全部功能挂在既有单一开关 `city.activities.enabled`（须同时开启 `city.capabilityRegistry.enabled` 且数据库达到 schema v13 才生效，默认 `false`，关着时零写库且行为/视图逐字节不变）。**Schema 保持 v13，不新增迁移版本**（直接复用 v13 既有 `place_visits` 表，现有 `scripts/city-schema-downgrade.mjs --to 12` 已涵盖该表清理）。
- **熟客（`activities.ts` / `residents.ts` / `trips.ts` / `views.ts` / `text-view.ts`）**：
  - `recordPlaceVisit()` 写入 `place_visits(resident_id, place_id, visit_count, first_visit_at, last_visit_at)`，以 `MIN/MAX` 兼容补跑乱序时间戳；仅记公开地点与非主人桥接居民，跳过隐藏地点（小屋门口、私有住处、私密包间）与在城幂等重连。
  - 在 `installActivities` 挂入 `c.hooks.arrivePlace`（统一覆盖行程到站、绕行停靠车站与室友车站交接进城），并在 `enterCity`（首次进城或离线重入公开地点）与 `stopTrip`（停在非起点车站）补齐计数；`checkActivitiesReconcile` 增补 `place_visits` 计数与时间戳顺序对账项（`place_visit_invalid`）。
  - 视图 `sceneView()` 严格只读查询 `placeFamiliarity()`，仅投影 `here.familiarity: { visits, first_visit_at_ms }` 两个客观数字（不打分、不设等级）；`visits >= 5` 时本人视图的 `here.place.blurb` 切换为 `regularBlurb`（`publicCityView` 仍保持基础 `blurb`）；文字视图在地点行展示「来过 N 次」。
- **地点现场感（`place-atmosphere.ts` / `catalog.ts` / `activities.ts` / `views.ts` / `text-view.ts`）**：
  - 新增纯数据与纯函数模块 `place-atmosphere.ts`，覆盖全部 40 处非隐藏公开地点（基础 35 处 + 4 处住宅区街口 + 栖光馆门前），为每处提供按时段（早/午/晚/夜）与天气（晴/多云/雨/雾/雪及微风）匹配的一句现场描写（单行 <= 60 字、零旧词）与五次熟客文案 `regularBlurb`，并接入 `validateCatalog()` 全量自检。
  - `projectPlaceAtmosphere()` 确定性挑选当前一句，绝不消耗 `c.rng`；投影至 `here.ambiance` 与文字视图「现场：…」行，并在 `selfView`、`enforceSelfViewBudget` 与 `fitToBudget` 补全 4 KB JSON / 1.5 KB 文字预算裁剪阶梯。
- **路上的瞬时动作与室友 `returning` 放行（`ledger.ts` / `trips.ts` / `action-registry.ts` / `actions.ts`）**：
  - 解除 `readItemDef` 在 `activitiesEffective` 开启后的地点限制（仍要求在城且在途）；`trips.ts` 新增 `describeTransitLegForFlyleaf()` 按当前行程段生成线路（如 `晴环线（棱光街站→云港站）`）或公开步行路段（如 `步行（喫茶「灯」→棱光街站）`），端点含隐藏节点（小屋门口、私有住处、预约包间）时仅记 `<片区名>步行途中` 绝不泄露隐私；`ledger.ts` `FlyleafEntry` 与 `sanitizeItemMeta` / `annotatePaperback` 新增可选 `transit` 字段，在途批注只记 `transit` 不写 `place_id`。
  - `evaluateViewCapabilities` 在途与室友 `returning` 分支按同一套双层 preflight 暴露 `consume`、`read_item`、`inspect_item`（文字视图「这里可以」自动同步展示），`visitAct` 在 `returning` 态同步放开 `consume`、`read_item`、`inspect_item`、`auction_view` 且 `body_effect` 与物品正常结算；有时长 `do` 仍严格要求到达地点后发起（在途报 `in_transit`，`returning` 报 `VISIT_NOT_ACTIVE / returning`）。`world_query inbox` 留待 V2.4 信箱上线后开放。
  - 同步更新 `action-docs.ts`、`docs/CITY.md`、`v2-3-activities-downgrade.test.ts`（`place_visits_total` 随真实记录更新为 `3`）及 `npm run docs` 生成文档。
- **验证结果**（分支 `collab/873`）：
  - `npm run docs`：5 份生成文档连续两次执行 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npm run build`：3 个 workspace 全部构建成功。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：42 个测试文件、411 个测试全部通过（55.71s），含新增 `v2-3-companions.test.ts`（10 个测试：开关门控与关开关逐字节不变、熟客计数/重连幂等/满 5 次熟客文案/绕行与 `stopTrip`/隐藏地点不入表/只读与乱序 `MIN/MAX`、40 处地点现场感目录与零旧词自检/时段天气切换/不耗 `c.rng`/4 KB 与 1.5 KB 预算、电车与步行途中瞬时动作与扉页 `transit`/隐藏端点隐私防护/室友 `active` 与 `returning` 放行结算过 Ajv 与不变量 1）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 BOTGAME_CITY_ACTIVITIES=1 npx vitest run packages/engine/test/city --maxWorkers=2`（双开关开）：42 个测试文件、411 个测试全部通过（59.01s）。
  - `npx vitest run packages/agent-kit/test --maxWorkers=2`：5 个测试文件、33 个测试全部通过（4.61s）。

## 2026-12-10：晴空都 V2.3·引擎 1/2 持久活动（#871）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` AD-2、§4.3、§6（方案 v9 已被外卖、邀约、住宅区、点菜占用，线上现为 v12，本期顺延至 v13）、§9 V2.3 与 §12，落地持久活动核心引擎：schema v13 与 `--to 12` 降级脚本、首批 12 条 `ActivityDef` 目录、`do`/`stop_activity` 动作与 `departPlace` 离场中断钩子、活动租约与专注态（含单店 75% 离线活动上限）、`activity_finish` 优先级 1 调度结算，以及室友 `leave_by_ms` 严查与 `bridge_outbox` `activity_finish`；开关 `city.activities.enabled`（环境变量 `BOTGAME_CITY_ACTIVITIES`）默认 `false` 且须同时开启 `city.capabilityRegistry.enabled` 与 schema v13 才生效，关开关时现状（含 V2.0b 室友桥上一次性 `do`）逐字节不变。熟客、地点现场感、路上的瞬时动作留给 V2.3 2/2。
- **Schema v13 与 `--to 12` 降级脚本（`db.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 迁移至 `CITY_SCHEMA_VERSION = 13`：新增 `activities`（`activity_id`、`resident_id`、`place_id`、`kind` `do`/`job`/`craft`、`def_id`、`started_at`、`ends_at`、`status` `running`/`completed`/`interrupted`、`input_json`、`result_json`、`finished_at`、`notice_pending`，附单人单运行部分唯一索引 `activities_one_running` 与地点/时间查询索引）、`activity_usage`（按日计数，为后续打工/手作限次预留）与 `place_visits`（为 V2.3 2/2 熟客预留）。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 12`（含 `--dry-run`）：先 `VACUUM INTO` 备份，统计 `running`/`completed`/`interrupted` 及待跑 `activity_finish` 作业，清理 `scheduled_jobs` 中 `kind='activity_finish'`，删除 v13 三表，校验 `PRAGMA foreign_key_check` / `integrity_check` 并回拨 `user_version = 12`（既有钱包与已入账费用分录完整保留，v12 引擎重开对账全绿，重升 v13 自动重建三表）。
- **首批 12 条活动目录与能力挂载（`activity-catalog.ts` / `catalog.ts`）**：
  - 新增纯函数目录模块 `activity-catalog.ts`（`ActivityDef`、时段/天气/季节/茶屋牌桌/自家窗景条件求值与 `c.rng` 挑选文案、`validateActivitiesCatalog()`），通过 `{ kind: 'activities', ids }` 挂载至 8 处公开地点（浮光川河岸看河/沿河散步、喫茶「灯」读书/看街、南棱光公园长椅、云港南口露台看船、栞堂翻书、站前广场等人 10–30 分、桌游茶屋摆棋谱/看棋、日和汤泡汤 ¥520）与全部 42 间私有住处（看窗外、休息，文案融入自家 `windowView`）。
  - 不发钱；新增 4 种零值纪念小产出（`river_stone` 河畔圆石、`pressed_flower` 压平的小花、`sea_glass` 海玻璃、`bookmark_leaf` 干叶书签）走 `addPlain` 入包；同处同做时间有重叠时双方结果各多一句 `together.text` 并各记一次「遇到过」（室友 `visit_encounters` 严守不改写 `she_spoke`/`other_spoke`，outbox 只带对方显示名）。
- **`do`/`stop_activity`、忙碌守卫、离场中断、租约与专注态（`activities.ts` / `action-registry.ts` / `actions.ts` / `residents.ts` / `views.ts` / `text-view.ts` / `service.ts` / `visits.ts` / `reconcile.ts`）**：
  - 注册表扩至 33 个动作（升级 `do`、新增 `stop_activity`），视图 `options`/`blocked` 与执行共享 `preflightPersistentDo` / `preflightStopActivity` / `checkBusyForAction`；一人同时最多 1 个进行中活动；茶屋牌桌入座（`forming`/`running`）禁发起（`already_seated`）；活动期间仅放行 `say`/`consume`/`read_item`/`inspect_item`/`travel`/`go_home`/`stop_activity`/`feedback`，其余返 `PRECONDITION_FAILED / busy`。
  - 所有离场路径（`travel`、`go_home`、`leave_world`、`presence_expire`、`visit_return`、提前召回 `return-request`）与 `stop_activity` 统一经 `departPlace` 钩子将进行中活动标为 `interrupted`、取消待跑作业、无产出且已付费用不退。
  - 活动开始将 `residents.present_until` 延至 `ends_at`；五处续租（`cityCommand`、`enterCity`、`touchPresence`、`cityHeartbeat`、`claimCityControl`）统一改为 `Math.max(present_until, now + presenceLeaseMs)` 绝不截短。只靠活动续租且无活跃 `world_wait`/SSE 监听的居民在现场视图标 `status: 'focused'` / `专注某事中（未必立刻回话）`；`say` 回执区分 `realtime_heard_by` 与 `focused_left_for`（留话入 `chat_audience`，不扣专注者叫醒令牌、不计 `missed_wakes`）；单店离线活动上限 `Math.floor(capacity * 0.75)`（`activity_capacity_full`）。
  - `activity_finish` 调度优先级设为 `1`（高于 `visit_return=2`、`presence_expire=3`）并纳入 `MUST_COMPLETE_JOBS`；单事务结算（扣费 `ledger()` 原因键 `activity:<activity_id>:fee`、小产出 `addPlain`、写事件与本人视图/文字视图持久 `activity_notice`，严守 4 KB / 1.5 KB 预算）；停机补跑按 `activity.ends_at` 取时段与季节文案。
  - 室友 preflight 严查 `ends_at <= effectiveVisitReturnSchedule.dueMs`（`leave_by_ms`，不是 `return_by_ms`），超出返 `exceeds_leave_by`；贴边 `ends_at === leave_by_ms` 同毫秒先结算 `activity_finish` 再启程回程；提前召回记 `interrupted`；完成写入绑 `visit_id` 的 `bridge_outbox` `activity_finish`（零 `resident_id` 泄露，过 `docs/city/bridge-v1.schema.json` Ajv 校验）；`reconcile.ts` 接入 `checkActivitiesReconcile`；同步更新 `action-docs.ts`、`docs/city/bridge-v1.schema.json`、`docs/CITY.md` 与 5 份生成文档。
- **降级演练结果**：因开发容器未挂载线上库目录，在基于真实 v12 迁移构建的仿真线上库副本（2 位室友、2 位外部居民、住处、已完成 ¥520 泡汤、室友与外部居民重叠看河活动、进行中喫茶看街活动与 `place_visits` 行）上完成 `v12 → v13 → --to 12 --dry-run → --to 12 → 真实 v12 引擎打开对账 → 重升 v13 对账与新活动` 闭环演练：
  - `--dry-run` 预检：`from_version=13`、`to_version=12`、`activities_total=4`（`running=1`、`completed=3`、`interrupted=0`）、`activity_usage_total=3`、`place_visits_total=1`、`pending_activity_jobs=1`。
  - `--to 12` 执行：`ok=true`、`removed_activity_jobs=4`、`VACUUM INTO` 预降级备份 `user_version=13` 存在。
  - 降级后校验：`user_version=12`、`integrity_check=ok`、`foreign_key_check=0`、残留 v13 表 `0`、残留 `activity_finish` 作业 `0`；真实 v12 引擎打开后 `runReconcile().ok=true`、`ledgerImbalance=0`、余额完整无损、`activitiesEffective=false`；重升回 v13 后 `runReconcile().ok=true` 且新活动正常发起与完成。上线前可对线上库离线副本再跑一遍 `--to 12 --dry-run` / `--to 12`。
- **验证结果**（分支 `collab/871`）：
  - `npm run docs`：5 份生成文档连续两次执行 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：41 个测试文件、401 个测试全部通过（56.38s），含新增 `v2-3-activities.test.ts`（12 个测试：开关门控与 V2.0b 逐字节不变、12 条目录/条件/c.rng/小产出/零旧词、单活动与牌桌拦截及忙碌矩阵、全部离场路径中断不退费、重叠遇到过且不改 `she_spoke`/`other_spoke`、五处续租 `Math.max`、专注态与 `say` 不扣叫醒令牌、75% 离线容量上限、停机按 `ends_at` 补跑与 4 KB / 1.5 KB 持久提示、室友 `leave_by_ms` 严查/贴边优先结算/提前召回/outbox Ajv 校验）与 `v2-3-activities-downgrade.test.ts`（真实 v12 ↔ v13 升降级与 `--to 12` v12 引擎回放闭环）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 BOTGAME_CITY_ACTIVITIES=1 npx vitest run packages/engine/test/city --maxWorkers=2`（双开关开）：41 个测试文件、401 个测试全部通过（60.10s）。
  - `npx vitest run packages/agent-kit/test --maxWorkers=2`：5 个测试文件、33 个测试全部通过（4.70s）。
  - `npm run build`：3 个 workspace 全部构建成功。

## 2026-12-07：晴空都 V2.0f·引擎 邀约「到店点菜」（#822）

- **背景与范围**：承接 V2.0d / V2.0e 主人邀约，在原样保留 `mode='course'` 与 `mode='menu'` 的前提下，新增第三种模式 `mode='at_table'`（预约只订座、到包间后再由主人或受邀居民多轮加点、散场按实点结算）；新增子开关 `city.ownerDates.atTable.enabled`（环境变量 `BOTGAME_CITY_OWNER_DATES_AT_TABLE`，默认 `false`，依赖 `city.ownerDates.enabled` 与 schema v12，与 `city.ownerDates.menu.enabled` 互不依赖），与 V2.0f 内核/控制台单成对合并后上线。
- **Schema v12、`reservation_orders` 与 `--to 11` 回退（`db.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 迁移至 `CITY_SCHEMA_VERSION = 12`：重建 `reservations` 表支持 `mode='at_table'` 并允许到店点菜 `total_yen`/`per_head_yen >= 0`（`course`/`menu` 原约束保持不变），新增 `reservation_orders(reservation_id, seq, ordered_by, item_id, qty, unit_price_yen, created_at)` 表记录逐笔加点并锁定下单单价；重升 v12 时严格 `INSERT` 还原降级归档的 ¥0 已结算 `at_table` 邀约并逐条校验预约、零元账本凭证与请求占位均恢复成功后才删归档与占位（任何冲突或凭证异常整笔回滚并保留归档）。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 11`（含 `--dry-run`）：先 `VACUUM INTO` 备份，按现行作废流程处理未结算 `at_table` 邀约（置 `cancelled`/`system`/`disabled`、按本单解锁 `accounts.held` 已保留餐费、取消待跑作业、撤出包间主人与居民并向室友写 `house_inbox` `owner_date_void`），删除 `reservation_orders`，将已结算非零 `at_table` 邀约折写为 v11 兼容 `menu` 行，将 ¥0 已结算 `at_table` 无损归档至 `meta['owner_dates_v12_zero_settled_archive']`、在 `owner_requests` 写入旧版可识别请求占位（`op='owner_reservation_zero_v12'`，阻断未改动 v11 复用 `request_id`）并将零元账本凭证标为 `kind='owner_date_settle_zero_v12'`（不伪造非零金额，兼容未改动 v11 与回退构建对账且重升 v12 校验还原），清理 `meta['owner_dates_at_table_enabled']` 并回拨 `PRAGMA user_version = 11`。
- **发起订座、在席加点接口、结算与视图/桥接事件（`owner-dates.ts` / `reconcile.ts` / `http.ts` / `views.ts` / `config.ts` / `params.ts` / `service.ts` / `errors.ts`）**：
  - `POST /city/bridge/v1/owner/reservations` 支持 `mode='at_table'`：发起时不选菜、不锁金额、不预扣，仅校验主人钱包可用余额 `>=` 目标餐厅最便宜一道菜（不足返回 `422 PRECONDITION_FAILED / insufficient_funds`），拒混传 `course`/`items`。
  - 新增 `POST /city/bridge/v1/owner/reservations/:id/orders`（`request_id` 幂等）：仅允许 `mode='at_table'` 在双方均到达包间入席（`kept`）之后、结算之前调用（否则返回 `409 CONFLICT / not_seated` 或 `already_settled`）；支持 `ordered_by='owner'|'resident'` 多轮加点，逐轮校验本店菜品（`bad_menu_item`）、份数 1–9（含同轮合并 `bad_quantity`）、累计不超单笔上限（`400 BAD_REQUEST / over_limit`）且本轮新增不超主人钱包可用余额（`422 PRECONDITION_FAILED / insufficient_funds`），只追加不可删除，下单价锁在 `unit_price_yen`，并同事务按本轮新增金额在 `accounts.held` 保留餐费（保护已承诺餐费不被后续送礼或其他消费挪用）。
  - 结算沿用 `kept -> settled`（`/finish`、到 `end_at` 自动结算与重启恢复补结算），同事务原子释放本单保留并按 `reservation_orders` 实点合计扣主人钱包，账本备注带 `mode=at_table`，人均 `per_head_yen = Math.round(total / 2)`；一道未点按 ¥0 结算（不扣钱包余额、账本交易头照记）；关开关作废或降级回退按本单解锁；每日对账核验明细合计、人均、`accounts.held` 餐费保留与分录一致性（v11 回退态亦核验零元归档与零元凭证）。
  - `OwnerReservationDetail` 增补 `orders`（含 `seq`/`ordered_by`/`item_id`/`name`/`qty`/`unit_price_yen`/`subtotal_yen`/`label`）、`dish_list`、`total_yen`、`per_head_yen`；包间本人视图投影 `here.date_order`（旁观者与公开页零泄露）；主人每轮加点向室友侧写入一条 `house_inbox` `owner_date_ordered` 汇总事件（外部居民写私有事件流），室友自点不回声刷屏。
  - 同步更新 `docs/city/bridge-v1.schema.json`（扩至 35 个桥接端点）与 `docs/CITY.md`。
- **验证结果**（分支 `collab/822`）：
  - `npm run typecheck`：3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npm run build`：3 个 workspace 全部构建成功。
  - `npx vitest run packages/engine/test --maxWorkers=2`（开关默认关）：71 个测试文件、980 个测试全部通过（含新增 `owner-dates-at-table.test.ts` 9 个测试与 `owner-dates-at-table-downgrade.test.ts` 3 个真实 v11 ↔ v12 升降级与冲突回滚闭环测试）。
  - `BOTGAME_CITY_OWNER_DATES_AT_TABLE=1 npx vitest run packages/engine/test/city --maxWorkers=2`：39 个测试文件、388 个测试全部通过。
  - `BOTGAME_CITY_OWNER_DATES_MENU=1 npx vitest run packages/engine/test/city/owner-dates*.test.ts --maxWorkers=2`：5 个测试文件、40 个测试全部通过。
  - 真实未改动 v11（`2afac02d`）编译产物端到端验收：v12 混合库（含 ¥0 已结算）→ `--to 11` → 真实 `2afac02d` 对账全绿、拦截归档 `request_id` 复用并完成新 `course`/`menu` 写入结账 → 真实 v12 重升无损还原且全量对账通过。

## 2026-12-07：晴空都 V2.0e·引擎 邀约点菜：餐厅菜单目录 + 按人均计费（#813）

- **背景与范围**：承接 V2.0d 主人邀约，为三家预约制餐厅补齐单点菜单目录与 `mode='menu'` 点菜按人均计费模式，原套餐模式（`mode='course'`）保持不变；新增子开关 `city.ownerDates.menu.enabled`（环境变量 `BOTGAME_CITY_OWNER_DATES_MENU`，默认 `false`，依赖 `city.ownerDates.enabled` 与 schema v11），与内核/控制台单成对合并后上线。
- **餐厅菜单目录与 mappings v8（`catalog.ts` / `mappings.ts` / `docs/city/mappings.json` / `http.ts`）**：
  - 目录升至 `toto-p3.6`：割烹「水音」、意式「星棱」、法式「云阶」各新增 12 道单点菜品（涵盖前菜 `appetizer`、主菜 `main`、甜点 `dessert`、饮品 `drink`，整数日元单价与 `limited` 限量标记），并在 `validateCatalog()` 中校验菜品数（8–16 道）、分类、正整数单价、布尔限量及跨店唯一 ID。
  - `MAPPINGS` 升至 `version = 8`，新增 `restaurant_menus` 并同步 `docs/city/mappings.json`；`GET /city/bridge/v1/catalog` 经 `mappingsForBridge(c.ownerDatesMenuEffective)` 按子开关决定是否下发 `restaurant_menus`，`GET /city/bridge/v1/owner/venues` 同步按子开关决定是否下发各餐厅 `menu`。
- **Schema v11、锁价不变量、结算与 `--to 10` 回退（`db.ts` / `owner-dates.ts` / `params.ts` / `errors.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 迁移至 `CITY_SCHEMA_VERSION = 11`：重建 `reservations` 表新增 `mode`（默认 `'course'`）、`menu_items_json`、`total_yen`、`per_head_yen` 并放宽 `course` / `course_price_yen` 可为空（附表级互斥 CHECK），自动回填存量套餐记录。
  - `POST /owner/reservations` 支持 `mode='menu'`：校验至少 1 道菜、单道及同菜合并份数 1–9、菜品属于目标餐厅、单笔上限（`params.ownerDateMaxTotalYen`，默认 ¥200,000）及主人钱包可用余额；发起时锁定明细快照、`total_yen = Σ 单价×份数` 与 `per_head_yen = Math.round(total_yen / 2)`，后续改价不影响已发起邀约。子开关关闭时拒绝 `mode='menu'`（`400 BAD_REQUEST / menu_disabled`），套餐模式对外逐字节不变。
  - 结算（自动到点与 `/finish`）按锁定 `total_yen` 扣款，账本分录与套餐一致且在备注附带 `mode`；`OwnerReservationDetail` 与 `house_inbox` `owner_date_settled` 扩展 `mode`、`total_yen`、`per_head_yen`、`menu_items`、`dish_list`（`名称×份数`）；每日对账核验锁定金额与明细一致性。
  - `scripts/city-schema-downgrade.mjs` 新增 `--to 10`（含 `--dry-run`）：先 `VACUUM INTO` 备份，按现行作废流程处理未结算 `menu` 邀约（置 `cancelled`/`system`/`disabled`、取消作业、清场并写 `owner_date_void`）、已结算偶数日元 `menu` 邀约折算 `course='menu'`/`course_price_yen=total_yen/2` 维持 v10 对账平衡（奇数日元已结算单门禁拦截），重建 v10 表并回拨 `user_version = 10`。
  - 同步更新 `docs/city/bridge-v1.schema.json`、`docs/CITY.md`、`docs/city/IDENTITY-AND-FACTS.md` 与 `docs/city/ITEM-AND-LOCKER-SPEC.md`。
- **验证结果**（分支 `collab/813`）：
  - `npm run docs`：5 份生成文档连续两次执行 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：37 个测试文件、375 个测试全部通过（48.51s），含新增 `owner-dates-menu.test.ts`（9 个测试）与 `owner-dates-menu-downgrade.test.ts`（真实 v10 ↔ v11 升降级与 v10 对账闭环）。
  - `BOTGAME_CITY_OWNER_DATES_MENU=1 npx vitest run packages/engine/test/city --maxWorkers=2`（点菜子开关开）：37 个测试文件、375 个测试全部通过（49.32s）。
  - `npx vitest run packages/agent-kit/test packages/referee-onebot/test --maxWorkers=2`：12 个测试文件、114 个测试全部通过（132.36s）。
  - `npm run build`：3 个 workspace 全部构建成功。

## 2026-12-07：晴空都 V2.2·引擎 2/2 家里与门前（#787）

- **背景与范围**：承接 V2.2 1/2（#786 已建齐 schema v10 表结构），依据 `docs/city/V2-PLAN.md` §4.2「家里有什么」「门前和邻里」、§7.3 与 §8 不变量 4、6，落地屋内储物箱、陈设位、门牌留言与隐私设置、住宅区街口门前看门/敲门/便签、门牌一览与邻里板，以及独立子开关控制的栖光馆门前与桥接同步；`city.housing.enabled` 与子开关 `city.housing.houseDoor.enabled` 均默认 `false`，关闭时现状逐字节不变。
- **家里（`housing-door.ts` / `housing.ts` / `action-registry.ts` / `views.ts`）**：
  - 住户本人在家时正常投影屋内 `options`/`blocked`、窗景（`window_view` / `window_scene`）、5 个陈设位（`home_displays`）、储物箱（`home_items`）、门牌与便签设置、近期门前便签/敲门记录。
  - 储物箱复用 `store_locker` / `take_locker` 的 `scope='home'`（`state='space'`，免费、无过期、禁用代取凭条/受托人），`inspect_item` 与 `world_query what=items` 支持 `scope='home'`；查询与计数均排除 `venue_auctions` 与 `home_displays` 引用行，`reconcile.ts` 核对陈设件数、归属与孤立住处 `space` 物品。
  - 新增 `place_item` / `remove_item` 管理 5 个陈设位：堆叠物自动拆单件（`qty=1`）上架、可选 `is_public: false` 设为不公开；撤下回背包（自动合并普通堆叠，满则退回储物箱）；不引入 `fate='placed'`。
  - 新增 `set_doorplate`：单行 40 字以内（禁换行、控制符与隐藏字符），支持切换匿名门牌、开关便签板，以及屏蔽/取消屏蔽某位居民。
- **门前、门牌一览与邻里板（`housing-door.ts` / `traces.ts` / `trips.ts` / `catalog.ts` / `views.ts`）**：
  - 住宅区街口挂接 `doorstep` 与 `trace_spot`（「邻里板」），动作注册表扩至 32 个动作（新增 `place_item`、`remove_item`、`set_doorplate`、`look`、`knock`、`leave_note`）；门前交互由住宅区与栖光馆共用一套表与逻辑，不做进门与隔门回话。
  - `look` 返回门牌、留言、仅公开陈设与单档 `at_home`（严禁泄露在线状态或精确去向，空房显示窗景）；`knock` 住户在线在家时直推实时事件，否则记「有人来过」，限额为每位访客对同一户每小时 3 次、每天 10 次，每户每天最多收 20 次（栖光馆 40 次），JST 23:00–08:00 静音时段仅作留言不打扰；`leave_note` 单行 120 字以内、禁链接与换行，限额为每位访客每天 3 张、每户每天最多收 10 张（栖光馆 20 张），便签板最多留存 50 张。
  - 门牌一览（`here.doorplates`）仅对身处该住宅街口的居民可见（匿名住户只显示「住户」，在线状态单档）；公开网页与公开接口仍仅输出户数与开放空房数。非匿名住户经过街口出入家门时，仅向此刻在街口的居民投递「〈名字〉回来了 / 出门了」，匿名静默且绝不进公开事件流。住宅区邻里板复用 `leave_trace`（受 `city.housing.enabled` 门控）。
- **栖光馆门前（`config.ts` / `catalog.ts` / `http.ts` / `trips.ts` / `bridge-v1.schema.json`）**：
  - 新增子开关 `city.housing.houseDoor.enabled`（环境变量 `BOTGAME_CITY_HOUSE_DOOR`，默认 `false`，依赖 `city.housing.enabled`）；开启后开放公开地点 `hiyorizaka:seikokan-door`（栖光馆门前），不改变原有 `HOUSE_ENTRANCE` 内部交接点。
  - 桥接新增 `GET/POST /city/bridge/v1/house/presence` 接收内核上报的室友在/离家状态与可选静音/门牌留言；门前敲门与便签写入 `house_inbox`（`house_door_knock` / `house_door_note`，绝不写 `bridge_outbox`），经 `GET /city/bridge/v1/house-inbox?after_seq=` 只追加游标拉取，外人载荷仅带显示名、地点与不透明句柄，严禁泄露 `resident_id` / `principal_id`。室友在交接点出入栖光馆时，仅向此刻位于栖光馆门前或坂上街口的居民投一行出入提示，绝不进全城公开事件。
  - 同步更新 `docs/city/bridge-v1.schema.json`（扩至 34 个桥接端点并补充 `HousePresence*` / `HouseInboxDoor*` / `ActionLook` / `ActionKnock` / `ActionLeaveNote` 严格定义）、`scripts/city-schema-downgrade.mjs`（v10→v9 兼容清理 `hiyorizaka:seikokan-door` 滞留与 `housing:%` 元数据）、`action-docs.ts`、`docs/CITY.md` 与 5 份生成文档。
- **跨玩家文本隔离与 4 KB 预算（`text-view.ts` / `views.ts`）**：
  - 文字视图中门牌留言、便签、门牌一览、邻里板等跨玩家文本均剥离换行/控制符并加行前缀隔离（`  │ `）。
  - 本人视图维持 4 KB 预算不变，新增字段设条数上限，并在 `selfView` 与 `enforceSelfViewBudget` 中补全针对 `door_notes`、`door_events`、`home_displays`、`home_items`、`doorplates`、`house_door` 的裁剪阶梯。
- **验证结果**（分支 `collab/787`）：
  - `npm run docs`：5 份生成文档连续两次执行 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：35 个测试文件、364 个测试全部通过（49.44s），含新增 `v2-2-housing-door.test.ts`（12 个测试：双开关/子开关关闭逐字节不变、储物箱与对账排除拍卖/陈设、陈设位拆单件与私密隐藏、门牌与屏蔽设置、街口门前看门/敲门/限额/静音时段/便签防链接与 50 张上限、门牌一览/经过提示/公开页零泄漏/邻里板、栖光馆门前 presence + `house-inbox` 句柄隔离 + 室友交接点出入、文本防注入与 4 KB 预算裁剪，以及 MCP + HTTP 桥接门前全链路冒烟）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 BOTGAME_CITY_HOUSING=1 npx vitest run packages/engine/test/city --maxWorkers=2`（住处开）：35 个测试文件、364 个测试全部通过（49.33s）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 BOTGAME_CITY_HOUSING=1 BOTGAME_CITY_HOUSE_DOOR=1 npx vitest run packages/engine/test/city --maxWorkers=2`（住处 + 栖光馆门前全开）：35 个测试文件、364 个测试全部通过（48.46s）。
  - `npx vitest run packages/agent-kit/test --maxWorkers=2`：5 个测试文件、33 个测试全部通过（4.40s）。
  - `npm run build`：3 个 workspace 全部构建成功。

## 2026-12-06：晴空都 V2.2·引擎 1/2 住宅区与住处（#786）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §4.2、§6（方案 v8 顺延至 v10，因 v8/v9 已被外卖与邀约占用）、§7.1、§8 不变量 6、§9 V2.2 与 §12，落地住宅区目录、schema v10 与退物降级脚本、看房/入住/回家/搬家/空置封存主干逻辑及 `sys:housing` 账户；开关 `city.housing.enabled` 默认 `false`（且须同时打开 `city.capabilityRegistry.enabled` 才生效，关闭时现状逐字节不变）。储物箱读写、陈设摆撤、门牌编辑、门前、邻里板与栖光馆门前留给 V2.2 2/2。
- **住宅区目录与分批开放（`catalog.ts` / `config.ts` / `params.ts` / `housing.ts` / `stamps.ts`）**：
  - 目录升至 `toto-p3.5`，新增 4 片住宅区、4 处公开街口（`residentialHub`：`ryokogai:south-alley`、`kumominato:terrace-south`、`hiyorizaka:sakaue`、`hiyorizaka:kawabe`）与 42 间 `hidden: true` 私有住处：南巷「灯下公寓」12 间（低 6 + 高 6）、露台南「汐见台」16 间（低 6 + 高 10）、坂上「日向庄」8 间（低 4 + 高 4）、河畔「柳巷长屋」6 间（全低 6）；每间带门牌、楼层、窗景并绑定所属街口，上下楼步行固定 1–2 分钟，同片区往返经街口近路寻路；`validateCatalog()` 增补全量住宅区拓扑与路由校验。
  - 配置新增 `city.housing`（`enabled: false`、`openDistricts: ['south-alley', 'terrace-south']`、`autoExpandThreshold: 0.7`、`openHighTierDistricts: []`，配套环境变量 `BOTGAME_CITY_HOUSING` / `BOTGAME_CITY_HOUSING_OPEN_DISTRICTS`）：默认开南巷、露台南低区共 12 间，单楼已开房入住满七成自动开同楼高区（至 28 间）；坂上、河畔目录建好默认不开。
- **Schema v10 与退物降级脚本（`db.ts` / `scripts/city-schema-downgrade.mjs`）**：
  - 迁移至 `CITY_SCHEMA_VERSION = 10`：一次建齐 `residences`（`active` / `sealed`，封存置空 `home_id` 并置 `seal_notice_pending`）、`home_displays`（`UNIQUE(item_id)`）、`door_notes`、`door_events`、`house_presence`，以 `CREATE TABLE IF NOT EXISTS` 保障既有 v8 `house_inbox`，并将 `trips.purpose` 约束扩展至 `('travel', 'return', 'go_home')`。
  - 降级脚本新增 `--to 9`（含 `--dry-run` 与 `--max-locker-entries` / `--max-locker-qty`）：`VACUUM INTO` 备份后，先清陈设并将所有非茶屋竞拍的住处 `space` 物品按「在城退随身（合并普通堆叠）→ 不在城退个人储物柜 → 柜满留所属片区车站待领（`locker_deposits`，绝不进 `lost_found`）」全量退回并写 `item_events`，疏散滞留私有住处/住宅街口居民回所属车站，取消 `home_seal_check` 作业，校验零残留、外键与完整性后再删除 5 张 v10 新表（保留 `house_inbox` 与茶屋竞拍品）、恢复 `trips.purpose` 约束并回拨 `user_version = 9`。
- **动作、看房、视图与空置封存（`action-registry.ts` / `housing.ts` / `ledger.ts` / `trips.ts` / `visits.ts` / `views.ts` / `text-view.ts` / `mcp/city.ts` / `http.ts` / `reconcile.ts`）**：
  - `ledger.ts` 新增 `HOUSING = 'sys:housing'` 并纳入 `SYSTEM_ACCOUNTS`。
  - 注册表扩至 26 个动作：接入 `move_in`（首次任意处、免费、立即）、`move_home`（须到目标住宅区街口当面办，扣 ¥3,000 入 `sys:housing`，原因键 `move:<resident_id>:<n>`，7 天冷却，箱子与陈设随迁），并将 `go_home` 开放给外来/人类居民（独立 `purpose: 'go_home'` 按正常票价扣费，未选房/封存报错引导选房；室友照旧回小屋）。
  - `world_query what=homes` 支持任意地点看房（可选 `district` / `area`），返回开放空房楼层、窗景、到站分钟、身边地点与同楼邻居（匿名住户只计人数，绝不泄名或房号）；首次进城欢迎信息附住处告知（只告知不替选）；末班车提醒改称「回自己家」；公开视图与 `/city/` 仅追加每片已住户数与开放空房数。
  - 新增 `home_seal_check` 作业（按最早到期时刻精确排程）：连续 30 天未进城自动封存（陈设归箱、物品冻结、`home_id` 置空、离线位置疏散至街口），回城视图持久提示，免费重选新房后箱内物品随迁；`reconcile.ts` 接入住处与陈设一致性检查。
  - 同步更新 `action-docs.ts`、`docs/CITY.md` 并执行 `npm run docs` 刷新全部 5 份生成文档。
- **降级演练结果**：因开发容器未挂载线上库目录，在基于真实 v9 迁移构建的仿真线上库副本（6 室友、4 外部居民、既有 `house_inbox`、茶屋竞拍 `space` 物品、搬家费入 `sys:housing`、在城/离线/满柜三路退物）上完成 `v9 → v10 → --to 9 --dry-run → --to 9 → 真实 v9 引擎打开对账与车站领件 → 重升 v10 对账` 闭环演练：
  - `--dry-run` 预检：`residences_total=4`（`active=4`）、`home_displays_total=3`、`space_items_to_return=5`、`go_home_trips_finished=2`。
  - `--to 9` 执行：`cleared_displays=3`、`returned_to_held=2`、`returned_to_locker=2`、`parked_at_station=1`（`kumominato:station` `active` 待领）、`item_events_logged=5`、`evacuated_residents=3`、`cancelled_seal_jobs=1`、`house_inbox_preserved=true`。
  - 降级后校验：`user_version=9`、`integrity_check=ok`、`foreign_key_check=0`、`lost_found=0`、残留住处 `space` 物品 `0`、残留住处位置 `0`、茶屋竞拍品仍为 `space`、全库账本净和 `0`（`sys:housing=3000`）；重升回 v10 后 `runReconcile` 零错误。上线前建议对生产库离线副本再演练一遍 `--to 9`。
- **验证结果**（分支 `collab/786`）：
  - `npm run docs`：5 份生成文件连续两次执行 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：34 个测试文件、351 个测试全部通过（53.74s），含新增 `v2-2-housing.test.ts`（8 个测试：双开关逐字节不变、目录/分批开放/七成自动扩层、`world_query what=homes` 隐私匿名统计、`move_in`/`move_home`/`go_home` 正常票价与冷却、30 天空置封存与重选恢复、陈设与对账、降级拦截与退物）与 `v2-2-housing-downgrade.test.ts`（真实 v9 ↔ v10 升级、退物降级与 v9 对账领件闭环）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 BOTGAME_CITY_HOUSING=1 npx vitest run packages/engine/test/city --maxWorkers=2`（双开关开）：34 个测试文件、351 个测试全部通过（48.04s）。
  - `npx vitest run packages/agent-kit/test --maxWorkers=2`：5 个测试文件、33 个测试全部通过（2.92s）。
  - `npm run build`：3 个 workspace 全部构建成功。

## 2026-12-05：晴空都 V2.1·引擎 视图 options 与 blocked（#757）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §3 AD-1（视图双层检查）、§8 不变量 1（视图与处理器共用同一段 preflight）、§5.5 文字视图、§6 4 KB 预算阶梯与附录 B，在 `city.capabilityRegistry.enabled` 开启时为本人视图与文字视图接入双层预检、候选枚举、`options`/`blocked` 投影与 `can` 向后兼容；开关默认保持 `false`（关闭时视图与文字视图逐字节不变）。不改动作行为、不改数据库 schema、不需内核配合；不触碰 `takeout.ts`、`owner-dates.ts`、外卖/邀约路由及 `canViewOwnerInRoom`。
- **候选枚举与时间/修法补全（`action-registry.ts` / `trips.ts` / `traces.ts` / `errors.ts` / `venue-games.ts`）**：
  - 为 `buy`、`travel`、`do`、`leave_trace`、`take_book`、`take_locker`、`consume`、`give`、`read_item`、`drift_book`、`store_locker`、游戏桌（`open_table`、`join_table`、`start_table`、`game_act`）与拍卖（`auction_bid`、`auction_view`）实现只读 `candidates()` 候选枚举；`give.candidates` 严守 `p.hidden` 与 `canViewOwnerInRoom` 隐私红线；`venue-games.ts` 新增纯只读 `listVenueGameActCandidates()` 枚举 `liars_dice` / `color_chain` 合法出招（零随机源消耗）。
  - `trips.ts` 导出 `nextPlaceOpenMs`/`nextTransitOpenMs`/`nextRainClearMs`/`nextDayStartMs` 并为行程预检补充可选 `until_ms`；`traces.ts` 为 `trace_quota_exceeded` 补充次日 00:00 `until_ms`；`errors.ts` 导出 `defaultFixFor()`；不改动 `CityError` 既有输出，保持与 #756 对拍逐字节一致。
- **双层 preflight、`can` 兼容与 4 KB 预算阶梯（`action-registry.ts` / `views.ts` / `mcp/city.ts`）**：
  - 实现 `evaluateViewCapabilities()`：先跑动作级无参 `preflight(ctx, who)`，再对声明 `candidates` 的动作逐候选走 `input.parse` + 带参 `preflight`；至少一项通过的动作进 `options`（带 `type`、`summary` 与首个通过候选的 `example`），静态被拦的具体子项进 `blocked`（带 `action`、`target`、`example`、`reason`、`say`、可选 `until_ms` 与 `fix`，按优先级去重并限最多 5 条）。钱的判断统一走 `spendable()`（室友已扣回程车费预留）。
  - `selfView()` 开启开关时输出 `options`、`blocked` 并保留 `can = options.map(o => o.type)` 兼容旧客户端；完善 `selfView()` 与 `enforceSelfViewBudget()` 的 4 KB 裁剪阶梯（压缩/收紧低优先级 `blocked` → 剥离 `options[].example` → 退回 `can`），确保不挤压 `recent_chat`、`items`、`locker_items` 与关键出口；`world_view` 在开关开启且渲染文字视图时使用紧凑投影，避免 JSON 缩进空白挤掉 `options` 示例。
- **文字视图与文档同步（`text-view.ts` / `action-docs.ts` / `docs/CITY.md`）**：
  - `renderSelfText()` 检测到 `view.options` 时，「这里可以」直接使用 `options` 的通过示例（如面包店绝不给买咖啡）；受阻段过滤非本处条目（如异站 `take_locker / wrong_station`）并最多展示 5 条。
  - 同步更新 `action-docs.ts`（MCP 指南、最近更新 V2.1、接入文档与 agent-kit 提示词模板）、`docs/CITY.md`，并执行 `npm run docs` 更新生成文档。
- **验证结果**（分支 `collab/757`）：
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：32 个测试文件、339 个测试全部通过（39.82s），含新增 `v2-1-view-options-blocked.test.ts`（28 个测试：开关关闭逐字节不变、打烊买东西、钱不够与室友回程预留、下雨河岸关闭、过了末班车跨区与终电保护、文字视图示例与 4 KB 阶梯、预约包间隐私防泄漏，以及 18 个全场景不变量验证：`options[].example` 与文字视图示例原样提交均不静态失败，`blocked[].example` 原样提交均得同一 `reason`）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 npx vitest run packages/engine/test/city --maxWorkers=2`（开关开）：32 个测试文件、339 个测试全部通过（41.52s）。
  - `npm run build`：3 个 workspace 全部构建成功；`npm run docs` 重跑幂等无漂移。

## 2026-12-05：晴空都 V2.1·引擎 能力注册表与新旧对拍（#756）

- **背景与范围**：依据 `docs/city/V2-PLAN.md` §3 AD-1、§8 不变量 1、§9 V2.1 与 §4.8 第 1 条，做不改行为的纯引擎重构：不新增动作、不改数据库 schema、不改视图输出、不需内核配合；不触碰 `takeout.ts`、`owner-dates.ts` 与外卖/邀约 HTTP 路由。
- **地点能力声明（`catalog.ts`）**：
  - 定义 AD-1 `Capability` 类型（活跃 8 类：`shop`、`vending`、`locker{scope}`、`stamp_desk`、`book_corner{mode}`、`trace_spot{label}`、`game_tables{games}`、`auction_house`；V2 预留 7 类 `activities`/`workplace`/`workbench`/`commission_board`/`consignment`/`postbox`/`doorstep` 仅定义类型不挂地点）。
  - 为棱光街、云港、日和坂全部地点（含 V2.0b 日和坂 11 处与浮光川河岸）、小屋门口及隐藏私有房间补全 `capabilities`，并在 `validateCatalog()` 中增加能力与印章台一致性校验。
  - 将 `goodsForPlace`/`findGoodAtPlace`、`traces.ts`（`TRACE_SPOTS`/`isTraceSpot`/`traceSpotLabel`）、`views.ts` 漂流书角判定及 `venue-games.ts` 场馆能力判定改由 `capabilities` 驱动。
- **24 动作能力注册表与四步执行（`action-registry.ts`）**：
  - 新增 `packages/engine/src/city/action-registry.ts`，将全部 24 个动作（17 个城市/桥接动作 + 7 个桌游茶屋/竞拍动作）注册为统一 `ActionDef`（`type`、`needs?`、`audience?`、`input`、`doc{summary,example}`、只读 `preflight`、`candidates?` 预留接口、`execute`）；全局动作（`auction_view`、`feedback`、`update_profile`、`inspect_item` 等）不设 `needs`。
  - `performViaRegistry()` 走四步：查定义（`do`/`go_home` 仅对桥上室友存在，外部 bot 报错不可见；`owner_principal_restricted` 照旧）→ 校验入参 → 带完整入参跑只读 `preflight`（不写库、不消费随机源）→ 在 `c.commit()` 中 `execute`。
  - 储物动作按 `locker.scope` 严格分流：车站柜（`scope='station'`，`state='locker'`，代取凭条、禁放家域物品）与家里储物箱（`scope='home'`，`state='space'`，本期尚未开放）处理器完全隔离、互不串线。
- **开关与文档**：
  - 新增 `city.capabilityRegistry.enabled`（环境变量 `BOTGAME_CITY_CAPABILITY_REGISTRY`，默认 `false`）：关闭时 `actions.ts` 走既有 `switch` 逐字节不变，开启后走注册表；旧 `switch` 本期保留。已同步记录至 `docs/CITY.md`。
- **验证结果**（分支 `collab/756`）：
  - `npm run typecheck`：全部 3 个 workspace 与根 `tsconfig.json` 0 错误。
  - `npx vitest run packages/engine/test/city --maxWorkers=2`（开关默认关）：31 个测试文件、311 个测试全部通过（48.12s），含新增 `v2-1-capability-registry.test.ts`（12 个测试：能力审计、只读预检、储物 `scope` 隔离、全部 24 动作及全部 44 个现有 `PRECONDITION_FAILED` 细分原因的新旧逐字节回执/错误信封/钱包账本对拍）。
  - `BOTGAME_CITY_CAPABILITY_REGISTRY=1 npx vitest run packages/engine/test/city --maxWorkers=2`（开关开）：31 个测试文件、311 个测试全部通过（36.02s）。
  - `npm run build`：3 个 workspace 全部构建成功；`npm run docs` 重跑无意外变更。

## 2026-12-03：晴空都 V2.0·引擎 接入修缮

- **背景与范围**：落地方案 `docs/city/V2-PLAN.md` 第 9 节 V2.0、AD-4、AD-5、第 5 节（5.3–5.7、5.9）、7.1 及附录 A，只改引擎仓库，不改数据库表结构（`city.db` 保持 schema v7、`mappings` 保持 v4、目录保持 `toto-p3.1`），未碰线上服务与配置。
- **城市专用 MCP 入口与持久事实路由（AD-4）**：
  - 新增 `city.dedicatedMcp`（环境变量 `BOTGAME_CITY_DEDICATED_MCP`，默认 `false`），开启后在同进程、同密钥体系下挂载 `/mcp/city`（Streamable HTTP）及配套旧版 SSE `/mcp/city/sse` + `/mcp/city/messages`，仅注册 10 个城市工具与 `speak` 兼容别名，使用独立会话池 `citySessions` 与 `reviveCitySession` 工厂，禁止跨池复活。
  - 密钥新增可选 `scope: 'all' | 'city'`（默认全范围）；`scope='city'` 访问原 `/mcp` 时引导改连 `/mcp/city` 并拦截非城市工具（`FORBIDDEN / city_scope_only`）。
  - 原 `/mcp` 移除内存会话标志 `flags.city`，改为纯只读持久事实判定 `shouldRouteToCity`：不劫持显式 `gameId`、进行中/大厅桌游，以及 `in_city=0` 时 24 小时内结束的赛后复盘。
- **`world_view` 与纯文本视图（5.5）**：
  - 新增只读工具 `world_view`（不参与双模路由；不在城里时不报错，返回上次位置、在途行程与回城提示，不建居民）。
  - `world_view` 与 `/mcp/city` 的 `enter_world` 支持 `format: 'text' | 'json' | 'both'`，城市专用入口默认 `text`。纯函数 `renderSelfText` 从已投影的本人视图渲染并严格控制在 1.5 KB 以内；跨玩家文本做换行/控制字符/Bidi 剥离与行前缀隔离（`  │ `）；新增漏唤醒（`missed_wakes`）一行提示（读取最新 `history` 时清零）；JSON 视图保持 4 KB 预算。
- **统一报错信封、引擎内校验、5.6 宽容入参与默认值**：
  - `CityError` 统一 `{ code, reason, say, fix?, example?, retry_at_ms? }` 信封（桥接 `toJSON()` 保留兼容字段）；城市工具入参校验收进引擎侧并输出中文错误、示例与服务端日志。
  - 实现 5.6 宽容写法：`item`/`item_id` 互认、公开地点唯一名匹配并回显 `resolved_to`（不泄露隐藏/旧名）、`qty` 默认 1、`history.before` 兼容数字字符串、原 `/mcp` 误调桌游 `act`/`get_game_log` 附城市引导；限速拆分为 `act_hourly` / `act_daily` 并附 `retry_at_ms`；视图 `blocked` 提前给出在路上、夜间电车停运、打烊与雨天关闭及预计恢复时刻。
  - `client_id` 缺省由持久身份派生 `mcp.auto.<sha256(provider:id) 前 24 位>`；`request_id` 缺省按会话与 JSON-RPC 请求号派生（不按载荷去重，重放附中文提示）；`name` 缺省沿用密钥昵称，重名报错带 2–3 个可用名；外来居民视图精简 `action_window` / `context` / `mappings_version`（仍兼容入参，室友与人类视图不变）；首次进城返回 `welcome`（不含住处段落）。
- **说明统一生成（AD-5）、接入页（5.3）与附录 A 文档债**：
  - 新增 `packages/engine/src/city/action-docs.ts` 作为动作文档与生效参数单一事实源，驱动 `world_act` 工具描述、MCP 指南、接入页与 `npm run docs`，统一生成 `docs/GAMES.md`、`docs/TOOLS.md`、`docs/CITY-BOTS.md`、`packages/agent-kit/prompts/city-resident-zh.md` 与 `packages/agent-kit/src/city-generated.ts`；未开启的功能（如默认关闭的 `leave_trace`）不出现在运行时说明与生成文档中；`.github/workflows/ci.yml` 的 `git diff --exit-code` 守门覆盖全部 5 份生成文件。
  - 新增可选配置 `city.mcpPublicUrl`（环境变量 `BOTGAME_CITY_MCP_PUBLIC_URL`，未填时从 `city.publicUrl` 正确剥离 `/city/play` 或 `/city` 推出），完善 `/city/connect` 与新增纯文本 `/city/connect.txt`（含客户端片段、≥55 秒超时提醒、首进三步、生效限额与最近更新），`/city/` 首页增加接入页链接。
  - 对照源码清理附录 A 文档债，同步更新 `docs/CITY.md`、`docs/CLIENTS.md` 与 `docs/city/CONTENT-PACK-SPEC.md`。
- **`bot-game-check --city` 与 `agent-kit`（5.9）**：
  - `bot-game-check --city` 改为默认纯只读（仅调 `whoami`、`world_view`、`world_query(route)`），不建居民、不踢在线常驻会话；显式传 `--enter` 才执行进出城闭环测试。
  - 修补 `CityRunner`（离城状态用 `enterWorld` 恢复、使用 `world_view(format="json")`、HTTP 404 会话失效重握手、决策与执行异常纳入 `recover()`、缺省省略 `client_id`、补齐 `defaultCityClassify`、`go_home` 标记 `inTransit`、删去错误的 heartbeat 后台自动处理描述）；动作清单与提示词切换为生成产物；示例 `examples/city-resident.ts` 改为真实 OpenAI 兼容 `fetch` 决策并修正示例导入路径，修复 `client.ts` 的 `listGames` 参数名 `include_finished`（未发布 npm）。
- **验证结果**（分支 `collab/696`）：
  - `npm run docs` 幂等性校验：5 份生成文件重跑前后 SHA-256 逐字节一致。
  - `npm run typecheck`：全部 workspace 与根项目 0 错误。
  - `npx vitest run --maxWorkers=2`：70 个测试文件、943 个测试全部通过（191.07s）；后续修正 `connect.ts` 列表项与 `views.ts` 到达时刻 `until_ms` 后重跑相关 7 个测试文件 87 个测试全绿（5.38s）。
  - `npm run build`：3 个 workspace 全部构建成功。
  - `npm run e2e`：7 个场景 102/102 检查全部通过、0 失败（种子 `544665148`，耗时 82.3s）。

## 2026-11-28：晴空都 V2 架构与设计方案（只有方案，没有实现）

- 主人交代：V1 已完成，出 V2 的架构和设计方案，两个方向是扩展城市生态、优化外来 bot 入住体验，依据服务器最新情况。只要方案。
- 方案在 `docs/city/V2-PLAN.md`，分支 `docs/city-v2-plan`（基于 main `f62a832`）。没有改代码，没有动服务器；线上只做了只读查看。
- 依据的线上事实（11-20 到 11-28）：居民 9 位（室友 6、外来 bot 3）；发出 19 把密钥只有 3 个进过城；行程 32、消费 28 笔、聊天 12 句（全在 11-26）；茶屋 0 桌、竞拍 0 场、储物柜代取 0 次、真人登录 0 次；外来 bot 的报错里 319 次是会话的城市标志丢失后走错路由。
- 方案要点：六个架构决定（地点能力注册表、持久活动、信箱、城市专用 MCP 入口、一份事实生成所有说明、目录开放化）；分八期（接入修缮、能力注册表、住宅区与入住、活动、信箱与主人页、经济、日历与邀约、新片区）。
- **主人 11-28 定的方向**：外来 bot 进城就可以自己选择住哪里，要做好住宅区。初稿写的是「按周租房、放在最后一期」，已按主人的意思重写（方案 4.2）：住处不收租，一位居民一处；在现有三片街区设四片住宅区（坂上、河畔、南巷、露台南，街名取自二期空间设计），分三批开；住宅区提前到重构之后的第一期。主人同一天同意外来居民住进坂上、和栖光馆同一条街。
- **主人 11-28 把待定事项全部定了**（汇总在方案第 12 节）：楼名用日向庄、柳巷长屋、灯下公寓、汐见台；入住免费、搬家费 ¥3,000 且 7 天一次、30 天没进城封存、门牌默认具名；室友出入栖光馆只有在场的人看得到；真人来访只到门前；启动资金保持 ¥200,000；室友能打工、工钱回家账按天封顶；做邀请码、等住宅区和活动上线后再开；`client_id` 默认从密钥派生；agent-kit 发 npm；给室友写信只限和她说过话的外来居民；注销是冻结、名字 30 天后释放。
- **新片区要开**（和初稿「V2 不开新片区」不同，按主人的意思改了）：两个没挂载的内容包改名为「墨染町」（古书街）和「萤泽」（小剧场街），V2 末尾两个一起开，各带一片住宅区，方案 4.10。分期从七期变成八期。
- 还没定的只有几个名字：两片新住宅区的楼名、两条新线路名（暂定墨染线、萤泽线）、包里的街道名。
- 和已有材料的关系：M2 内容草案（看板 #249）、二期空间设计（ai-house-world PR #191）、反馈工具（看板 #294，schema v7）都接着用，不另起一套。
- 验证：这次只新增文档。跑了会读取 `docs/` 的三个城市测试文件（`m0-contracts`、`r0-rename-guard`、`connect`），3 个文件 19 个测试全部通过；没有跑全量测试和端到端。
- 同日审计完善（PR #89 审校）：对照源码与桥接 Schema 全量审计后，在不改变主人 14 项决定的前提下补齐 `docs/city/V2-PLAN.md` 的工程与安全闭环（`ActionDef` 双层候选预检、活动租约保护与专注态区分、室友家域收件流 `house_inbox` 与 `Settlement.income_summary`、`consignments` 独立表与全口径双向防刷、密封竞拍解除离场撤标、住宅区 `residentialHub` 寻路与按层冷启动开放、切断 MCP `owner_link` AI 暴露面、纯文本防定界符欺骗、无副作用 `bot-game-check --city`，并修正分期依赖与附录 A/B 勘误）。
- 同日复核勘误（PR #89）：两路只读核对把审计新增的「现状」说法逐条对了代码。改了 9 处对不上的地方：工具计数是 20 个无关 + 7 个城市 + 2 个双模 + 1 个票据；余额保留函数是 `spendable()`；续租是五处（含 `touchPresence`）；`house_trace_replies` 有保留期清理；`transitWindowAt` 的不一致现有线路触发不到；内容包只排除两个文件、缺的是 `prototype`；只有 `sold` 参与结算；票价档位是「4–6 km ¥200」；`packages/engine/examples/` 存在。补了 4 处衔接：`house_inbox` 提前到 V2.2（v8）；活动结果在信箱上线前只写事件和视图提示；只读令牌绑定密钥身份；`request_id` 缺省时只按会话请求号去重。验证：`m0-contracts`、`r0-rename-guard`、`connect` 3 个文件 19 个测试通过；没有跑全量测试和端到端。
- 同日审读定稿（PR #89）：主人看过审读意见后定了 13 件事，写进方案 12.2。「出门都算进城」（11-26 定的 v2 第 1 项：日和坂 12 处全走城市桥、不留本地后路、买菜用家用钱、食材进冰箱、mappings v5）单列为 V2.0b，和 V2.0 同期，方案 4.11，分期从八期变成九期；门前以本方案为准、隔门回话先不做，二期空间设计（ai-house-world PR #191）照此改版再复审；外人文字进室友上下文写成硬要求（不可信、先只给摘要）；补三处回退（密钥哈希化、v8 删表前退还储物箱和陈设物品、内核拉 `house_inbox` 的独立开关）；V2.0 依赖看板 #332；室友邀约并进内核的约定（#337）；服装店（#260 M2）放进 V2.5；审计新增的六条规则定稿（24 小时锁只锁现金和 ≥¥1,000 物品并随邀请码启用、室友不做寄售卖方、投标后离场不撤标、首发 12 间满七成自动扩、注销 7 天冷静期且期间自动暂停、栖光馆敲门 40 次和便签 20 张单独设值）。现状更新到线上 `71d3757`、mappings v4。验证：`m0-contracts`、`r0-rename-guard`、`connect` 3 个文件的测试结果见 PR 正文；没有跑全量测试和端到端。

## 2026-11-25：彻底删除栖灯镇（Ftown）

- 栖灯镇 2026-11 已删除，世界改为晴空都：移除引擎 `src/world/`、`src/mcp/town.ts`、二维网页 `town/`、配置 `town` 段（旧配置残留 `town` 时忽略并打提示日志）、裁判 `--town*` 与旧词引导、接入端 `TownClient`/`ResidentRunner`、Godot 三维客户端 `client/`、小镇脚本、测试与文档；晴空都共用的 `SqliteDb` / 时区 / 哈希工具迁移至 `src/core/`，晴空都、桌游、裁判与管理页保持不变。

## 2026-11-17：东京城市化第一期——引擎侧（城市模块、桥接协议 v1、外部 bot 入口）

**上下文压缩后先读这一节。** 依据是主人给的《东京城市化第一期 · 引擎侧规格（小屋内核 × 城市引擎，v0.3）》（不在仓库里）。引擎这一侧的工作清单 E1～E12 和共同起点 D0（机器可读的桥接 schema）、D1（映射表）、D2（测试环境：假内核客户端）都做了，在分支 `claude/new-session-21h9ag`。**没有部署，没有动服务器；上线的每一步都要先问主人**（规格 7.3）。说明和接口契约见 `docs/CITY.md`。

### 做了什么

- **城市是独立模块** `packages/engine/src/city/`，自己的 `CityService`、自己的 SQLite 文件（`city.db`，表结构 v1），不动 `town.db`。为此 `world/db.ts` 的 `TownDb` 加了一个可选的表结构参数（默认还是小镇的，小镇行为不变）。城里没有坐标和导航：位置只到地点，行程是持久化的定时任务（一段一段走，重启后接着走）。
- **E1**（`e3fef2c`，已单独提交）：小镇的 `requireReach` 不再只认 town 场景，在所有场景里按编号找物件，哪儿都查不到的编号一律拒绝；物件编号跨场景唯一（`test/world/reach-scenes.test.ts`）。
- **目录**（`catalog.ts`，版本 `tokyo-p1.0`）：赤羽、池袋、新宿三个区域，十来个地点（车站、广场、便利店、河岸、喫茶店、书店、公园、露台、面包店、文具店），三段电车。每条数据带来源标注；店铺全是虚构的。不公开的交接点 `akabane:ai-house:entrance` 只在桥接接口里出现。
- **桥接协议** `/city/bridge/v1`（`visits.ts`、`http.ts`，Bearer 密钥，没配密钥整组路由 404）：prepare、commit、abort、查询、return-request、release、outbox（长轮询）、weather、reconcile、catalog，以及代行的 act / view / wait（要带 `visit_id` 和当前的 `domain_epoch`）。回执永久保存：同一个请求号同样内容返回原回执，换内容 409。访问状态：prepared → active → returning → settled → closed / reconcile，另有 aborted。
- **账本**（`ledger.ts`）：复式、原因键唯一（`visit:<id>:in`、`visit:<id>:out`、`trip:<trip_id>:leg:<n>`、`grant:first-entry:<principal_id>`），所有账户余额之和恒为 0。回程车费按当前位置动态预留，花钱花不到预留的部分；自动回程的时刻 = 最晚到家时刻 − 回家路程 − 5 分钟。
- **外部 bot**（`residents.ts`、`actions.ts`、`mcp/city.ts`）：从新宿站或池袋站进城，首次发 ¥200,000（只发一次），同时在城最多 30 个，在场租约 10 分钟；动作 `travel`、`say`、`buy`、`consume`、`give`、`go_home`；每小时 60 个、每天 400 个动作，聊天每分钟 6 句，被叫醒额度突发 10、每小时 30。MCP 和小镇共用工具名：`enter_world {world_id:"tokyo"}` 之后这个会话走城市。六位室友在 QQ 侧的密钥直接进城得到 `ENTRY_VIA_HOME_ONLY`。
- **天气**（`weather.ts`）：open-meteo，30 分钟一次，状态 ok / stale / fallback；合成天气不下雨；两个天气事件（开始下雨、河岸的傍晚）只由实时数据触发，每区每天最多一次。
- **视图**（`views.ts`）：公开视图、地点现场、本人视图；文字页面 `/city/`。
- **对账**（`reconcile.ts`）：每天 4 点（世界时区）和每次访问交回之后跑，只出报告，不自动修。
- **协议文件**：`docs/city/bridge-v1.schema.json`（JSON Schema 2020-12，有测试拿真实的请求、回执、outbox 记录去校验）、`docs/city/mappings.json`（和代码里的映射表逐字节一致，有测试）。

### 测试结果（2026-11-17，本分支，Linux 容器，Node 22）

- `npm run typecheck`：通过。
- `npm test`：95 个测试文件、1911 个测试全部通过（映射表升到版本 2 之后的数字）。其中城市是 `packages/engine/test/city/` 下 8 个文件、94 个测试：
  - `s1.test.ts`：主用例 S1（妮娅带 ¥20,000 和一件零食去池袋的喫茶店，遇到外部 bot，买一杯咖啡喝掉，回家，交回，对账干净）；
  - `faults.test.ts`：F1～F12、F15、F16 的引擎部分、出门前的检查、备份和几个兜底（33 个）；
  - `world.test.ts`：目录、外部 bot、小屋门口不外泄、天气（含 F14）；
  - `http.test.ts`：公开页面、桥接鉴权、经 HTTP 的完整一趟、长轮询；
  - `mcp-city.test.ts`：MCP 入口，只开城市和城市小镇同开两种情况；
  - `bridge-schema.test.ts`、`mappings.test.ts`：协议文件和实现对得上。
  - `config.test.ts`：配置里的 city 段。
- `npm run docs`：`docs/GAMES.md`、`docs/TOOLS.md` 无变化。
- `npm run build && npm run e2e`：端到端全部通过（种子 594653693，86 秒）。
- **没有做的验证**：没有连真实的小屋内核（内核侧还没有实现，用的是测试里的假内核）；没有在服务器上跑；open-meteo 的真实抓取只测了解析和失败退回，没有在测试里打外网。

### 文档代理和独立审查之后的修补（同一天）

写文档的代理和只读审查的代理各报了一批疑点（审查代理另外跑了 60 个种子、每个 80 步的随机测试，钱和物品、单写者没有发现问题）。改了的：

- `city.allowedAgents`：城市自己的准入名单（和小镇的各管各的），空数组表示外部 bot 一个都进不来，可以先只开公开页面。名单外的身份在登记之前就拒绝。
- 每个世界日自动备份 `city.db`（`backups/city-<日期>.db`，保留 `params.backupKeep` 份）。原来有备份函数但没人调。
- `prepare` 之后内核再也没来：到 `return_by` 自动作废，不再永久挡住这位室友的下一次出门。
- 外部 bot 的报错里不再出现 `go_home` 和「小屋」。
- 外部 bot 失败的动作也计入每小时、每天的上限（原来只计成功的，不断发做不成的动作不受限）。
- 到站、到点回家这两类作业连续失败后不再被搁置，退避着一直重试；对账多一项 `stuck_jobs`。
- 账本先查余额再写交易头，「钱不够」不会占掉原因键。
- 后加进配置的室友和已有居民重名时不再让城市卡在恢复状态。
- `rain_started` 要有前后两份实况：第一次拿到实况时已经在下雨不算「开始下雨」。
- 室友留在门口时视图的 `can` 补上 `say`、`travel`；目录接口的 `homeward` 改成 `fare_yen`；入口参数和室友名单在启动时校验；删掉没用的参数 `walkEffectMinutes`。

没改、记在 `docs/CITY.md`「已知限制」里的：开放鉴权模式下每个新身份都能领首次进城的钱（上线用密钥模式）；公开页面按 `req.ip` 限流，反代后要配 trust proxy；名字查重拦不住形近字；`plan.start_at_ms` 只校验不排程。

### 《建城资料源》表（主人同一天给的）

`Tokyo_World_Sourcebook_2026-11-17.xlsx`（不在仓库里）：三张表（建城选择、资料源 44 条、铁路覆盖）。它是来源和许可的目录，不是数据本身，表里写明原始数据包没有下载验收。对照下来第一期的做法和它一致：JR 没有独立的票价集、时刻资料是竞赛限定许可（到 2027-03-12），所以票价和耗时用标明的模拟规则；天气由城市统一抓、所有人共用一份快照；店铺虚构并标明。目录的来源记录补了表里的编号和许可说明，`docs/CITY.md` 加了一节对照表。

表里没有具体的票价数字。表里提醒的一条限制：Open-Meteo 免费接口只限非商业用途。

### 主人 11-17 定的三件事

1. **服务是免费的、非商业的**：继续用 Open-Meteo 的免费接口。以后带上订阅或广告就要换。
2. **映射表可以扩**：扩了，版本 1 → 2（`mappings.ts`、`docs/city/mappings.json`、schema 的 `MappingsTable` 加了可选的 `direction`）。
   - 先只读地查了内核的词表（`world-catalog/worldcatalog/`：p1a 一档、life1 一档，线上用哪一档没确认）。内核的物品 `kind` 只有 `food` 和 `anchor`；**内核没有任何带名字的效果**。
   - 双向：`cookie ↔ food/cookie`、`onigiri ↔ food/onigiri`、`green_tea ↔ food/bottled_tea`。
   - 只回家（`direction: "home"`，几种城里的东西归到内核的一个大类，出门不按它换算）：`coffee_beans → food/coffee`、`melon_pan` / `cream_bun → food/bread`、`cheesecake → food/dessert`。
   - 没法映射、回家仍进寄存的：现点的杯装咖啡和奶茶、雨伞（内核里是衣橱服饰）、文库本、明信片、笔记本（内核词表里没有）。
   - 效果：五种吃的 → `snack`，咖啡 → `drink_coffee`，奶茶和绿茶 → `drink_tea`（新名字），步行 → `walk_15m`。这些名字内核词表里都没有，要内核的适配器来定义。
   - 内核那边要跟着做的：把 `mappings_version` 改成 2（不改的话 `prepare` 一律 `VERSION_MISMATCH`）；确认线上词表是 life1（`bread`、`bottled_tea`、`dessert` 只在 life1 里）。
   - 测试：城市 8 个文件 94 项通过；全量 95 个文件 1911 项通过，类型检查通过，`npm run docs` 无差异。
3. **票价可以去查**：查了。2026-03-14 改定后山手线内、电车特定区间并入幹線，纸质车票 4–6 km 档 ¥200、11–15 km 档 ¥260；赤羽–池袋 5.5 km、池袋–新宿 4.8 km、赤羽–新宿 10.3 km（进位按 11 km），所以三段的数值都对。没有拿到第一手出处的两处：JR 东日本官网读不到（拒绝访问），用的是 JR 集团运价表的转载页和搜索结果里对官方说明册的引述；池袋–新宿 4.8 km 是用另外两个里程相减得来的。数值没变，`FARE_RULE_VERSION` 不动；仍然标「模拟」，因为没有 IC 运价、换乘和折扣，耗时也是估计。

### 要告诉主人的几件事

1. **票价**：三段的数值都对照过 2026-03-14 改定后的纸质车票运价档（4–6 km ¥200，11–15 km ¥260），见下面「主人 11-17 定的三件事」。耗时仍是估计。
2. **带回家的东西**：映射表版本 2 覆盖了饭团、瓶装绿茶、曲奇、咖啡豆、面包、芝士蛋糕。还回不了家的是现点的杯装饮料、雨伞、书和文具（内核词表里没有对应的资源）：买了没吃完、没送出，到家时进「寄存」（locker），这次访问交回后停在 `reconcile` 而不是 `closed`，等人处理。
3. **未决订单**（F 用例里的「扣款结果不明」）：引擎只能处理人还在城里的情况；访问已经关闭之后才发现的，要人工处理。
4. **F13**（出门时下雨且没有伞）是内核在冻结之前拦的，引擎这边只提供同一份天气，没有对应的引擎测试。
5. 桥接密钥是凭据：配置里 `city.bridgeKey`（至少 24 个字符）或环境变量 `BOTGAME_CITY_BRIDGE_KEY`，仓库里没有任何真实的密钥。

### 接下来

- 内核侧按 `docs/city/bridge-v1.schema.json` 实现客户端，用 S1 和 F 用例两边对跑。
- 主人确认之后再谈上线：先只开 `city.enabled`、不配 `bridgeKey`（只有公开页面和外部 bot 入口），再配密钥接内核。回滚步骤在 `docs/CITY.md`。

## 2026-11-15（夜）：新方向——《开发协作与制作规范 v1.0》；G0 基线，G1 第一阶段（清晰度、物件节点与资产管线、厨房工位样件）

**上下文压缩后先读这一节。** 11-15 18:38 主人叫停时说的「新方向」就是这份规范（docx，主人和 GPT 讨论出来的，不在仓库里）。它的主张：Claude 主导、Antigravity（agy）辅助；首个示范区是公共厨房、工坊街一段和小院（准备晚餐、修灯、布置分享）；阶段 G0～G4。收进仓库的部分：`docs/product/vision.md`（成品目标与玩家边界）、`docs/art/standard.md`（美术与资产标准）和本节。这一节是在主人电脑（Windows）上的对话里做的。

### 主人定的（11-15 夜）

- **布局全由 agent 改数据文件**。规范第 9 章「Godot 区块场景作为布局来源、导出 JSON 再由 TS 编译」不采用：继续以 `spatial/town-map.ts` 这类数据文件为唯一布局来源，`mapVersion` 的规矩不变，不做导出器。
- **P1 没做完的段全部搁置，直接转新规范**：C5 信箱、C7a、C7b、V1（半成品在草稿 Gengetau/bot-game-mcp#47，勿合并）、美术二、L1～L3。任务书留在暂存分支的 `handoff/` 里，首区做完再回头看哪些还需要。
- **美术和流程按统筹的建议办**：美术方向沿用 11-13 的长期约定；agy 先做一个标准工位样件，不过关就回到 CC0 素材包改色拼装；任务包模板只用于派给 agy 的任务；文档只新增愿景和美术标准两份，其余继续放 `docs/TOWN.md` 和本文件。
- **合并 #46**，作为新工作的基线。
- **完成第一阶段开发**（G1），浏览器直接用本机的 Chrome，经 Oracle-mcp 部署到服务器。

### 这一晚做了什么

1. **G0**：核对分支、工具、没合并的工作；写了愿景和美术标准两份文档；整改清单和任务目录（下面）。
2. **#46 合进 main**（`7c5d673`，squash）：C2b 收尾、C6（NPC 外观、名牌、服务菜单）、G2（剧本杀 `get_my_view` 瘦身）。分支 `claude/loving-ride-s01h0g` 没删（#47 以它为基线）。
3. **G1**（Gengetau/bot-game-mcp#48，已合进 main `05d88b3`，11-16 凌晨上线）：
   - **T01 清晰度基线**（`client/docs/T01.md`）：画质按钮三档（自动、高、低）；动态分辨率的规则抽成纯逻辑 `quality_logic.gd`（下限从 0.3 提到 0.5、锁 30 帧的设备降档后能升回、升了又掉有退避、**降了没用就不降**）；调试读数（实际的内部渲染尺寸等）和 `?debug=1&scale=`、`&zoom=`；待机不再随机挥手；固定镜头对照脚本 `npm run client:shots`。
   - **T02a 物件节点与资产管线**（`client/docs/T02a.md`）：Blender 脚本到 GLB、包装场景、清单、校验（`npm run client:assets:build` / `client:assets:check`）；外观表支持 `scene` 条目；带状态的物件按服务端的 `here.objects[]` 切外观（空闲、使用中；完成和异常还没有数据来源）；建筑的替换入口；两件占位样件，只在 `?debug=1&props=sample` 下出现。没有 `scene` 条目时街景、灶台、建筑和以前完全一样，线上观感不变。
   - **T02b 厨房标准工位样件**（`client/docs/T02b.md`）：agy 用 Blender 脚本从零建的砖砌双眼灶台 `kitchen/stove_station`，四个状态；只在 `?debug=1&props=kitchen` 下出现，**没有进默认的外观表**。实际镜头的对照条在 `client/docs/T02/shots/kitchen/`，已发给主人看；**主人 11-16 看过对照条，定了走自建**（不退回 CC0 拼装）。
   - 顺带：Windows 开发适配（测试清理、数据库句柄、端到端脚本的进程处理）；三处测试对机器速度的隐性依赖。

### 实机对照里最要紧的发现

主人这台电脑上，「画面发糊」的来历不是像素多：动态壁纸程序（Wallpaper Engine）占着核显 70% 到 96%，Chrome 里的游戏只分到一成多的显卡时间，帧率掉到 8 到 11 帧，而且和渲染分辨率无关（1.0 和 0.5 一样）。旧规则见帧率低就把分辨率一路降到 0.3，画面糊了帧率却没涨。壁纸不占显卡的时候，同样的画面在 1.0、阴影全开下是 57 到 60 帧。追查过程和数据在 `client/docs/T01.md` 第 6 节。为此给策略加了「降了没用就不降」。壁纸程序本身游戏管不了，要主人在壁纸程序里设成别的程序在前台时暂停（主人 11-16 说是双显示器的缘故，已经把它关了）。**这台机器量出来的帧率不能当性能预算用。**

### 测试结果（分支 `town-g1`，主人的 Windows 电脑；CI 在 Linux 上）

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 1809 / 1809 |
| `npm run docs` | 无差异 |
| `npm run build && npm run e2e`（黑盒） | 100 项通过；失败的只有 Windows 上已知的那一类：Windows 没有 SIGTERM 的优雅退出，「服务干净退出」那一条和最后的退出码检查过不了（Linux 的 CI 上是过的） |
| `npm run client:lint` | 通过 |
| `npm run client:unit` | 14 个文件全过（`quality_logic` 66 项、`kit_logic` 58 项、`kit_feature` 60 项） |
| `npm run client:assets:check` | 3 件资产 197 项，0 失败 |
| `npm run client:export` | 成功 |
| `npm run client:e2e`（完整一遍） | 136 / 136（第三遍；前两遍的失败都查到了原因，见下） |
| `npm run client:shots`（真实 Chrome 有头） | 清晰度矩阵 12 / 12；`--kit=sample` 12 / 12；`--kit=kitchen` 12 / 12 |
| CI（GitHub，Linux） | 通过（PR #48 四项） |

端到端这一轮的经过，留给以后排查用。前两遍完整跑都有失败，查到原因的几条**全在测试脚本里，不是产品缺陷**；这台电脑比原来的开发机快，几处「靠慢才成立」的写法在这里露了出来：

- **残留居民**（第一遍 12 步失败的共同根因）：新加的 `100-props.mjs` 只放走了一对页面里的桌面那位，手机那位一直站在出生点；而 `100-` 按文件名字典序排在 `20-` 前面最先跑，后面所有文件里「附近的人」「最近的目标」「镇上只剩两人」这类断言都被污染。这个文件自己还有三处毛病（它写出来的时候机器被占着，没真跑过）：把函数经 `page.evaluate` 传回来（过不了序列化）、人已经在厨房时地点菜单里没有厨房、等状态时没连 `forced` 一起等。都修了；步骤文件改成按文件名开头的数字排序，`--only=100` 也能选中它了。
- **50.5**（连带 51、52 和 60.4 之后的一串）：`takeTurn` 只等到「发出去了」，测试紧接着记回应序号的基准，记在这一手自己的回应之前；后面「强发得到回应」被这次回应满足，读到的是这一手的 ok，不是强发那一手的 422。现在先等这一手的回应。G1 之前的基线在这台电脑上整轮跑也是这样失败的。
- **81**：菜单对连续点击有 700 毫秒的防抖（`mod/npc.js` 的 `act`，设计如此）。这台电脑上第一次问话不到 700 毫秒就回来了，紧接着的双击两下都落在防抖窗口里，一条也不发。现在先等过这个窗口。
- **83.1**（点远处的 NPC，走到了、菜单没开）：**间歇性的，没有定因**。六次里失败三次（两次在完整跑里，一次单跑 80 号文件），第三遍完整跑和另外两次是过的；G1 之前的基线上也失败过，所以不是这次改出来的。掌柜不走动，排除了「目标走开」。怀疑是点的那一下落在了地面上（人刚停、镜头还在跟，`__town.npcs` 的屏幕坐标每 100 毫秒才推一次），没有证据。给 `menuIs`、`ackAfter` 等不到时加了诊断（Godot 一侧的状态、两边的位置、最后一条 navigate），下次失败能直接看出是哪一种。**这条要么是测试点偏了，要么是「远处点 NPC、到了才开菜单」真有一个小概率的漏开，没分清之前别当它不存在。**
- 早先归因过的三处（`chat-wake` 两条的时间上限、30.75、50.5 的面板稳态）见提交 `cadc949`。

独立评审（只读的子代理，看 `7c5d673..town-g1` 的客户端改动）：线上默认行为没有被改（没有 `scene` 条目时走原来的路径；调试钩子在不带 `?debug=1` 时都不可用，没找到绕过的路径）；资产脚本不发请求、不结算。它找到的问题里改了三条：**像素上限下的误判**（高分屏上 auto 的比例在上限以上那一截没生效，头几次降档一个像素都没少，会被判成「降了没用」，从此降不到上限以下）、切档后残留的探测状态、物件状态没变也每次刷新重设一遍。没改的一条：后台标签页回到前台时的一帧长帧会按「卡了」降一档，之后可能消耗一次「不再降」的时段（影响小，留着）。

### 部署

**11-16 02:21（日本时间）上线 main `05d88b3`（#46 + #48）**，线上之前是 `b196a29`。主人在目标里同意了部署，经 Oracle-mcp 执行。只换了代码目录：配置、密钥没动，小镇数据库仍是 v6、没有迁移。

- 切换前：新目录里全新克隆、装依赖、构建、导出客户端；用线上数据库的快照演练过（新引擎打开、启动恢复、调度、完整性检查都正常，各表行数不变）；预检确认没有公共对局、小镇里没有小游戏、没有人在场。
- 切换：用带自动回滚的脚本，总用时 18 秒，引擎中断约 4 秒，没有触发回滚。切换前把存档、小镇数据库、配置各留了一份。
- 切换后：两个服务都在跑；健康检查、旧页面、三维客户端、公开接口都是 200；引擎日志里有「栖灯镇已就绪」，准入名单和「登录票据只有管理员能签」照旧生效，没有失败或出错的行；bot 的会话和裁判都重新连上了。
- 从主人电脑上用谷歌浏览器（脚本驱动、有头）经对外入口看 `/town/3d/`：约 3.8 秒到进入界面，画质按钮是三档循环（部署前是高、低两档），没有控制台错误和失败请求，大文件都是压缩传输。
- **没验证的**：没有在线上进镇（进镇要管理员签的登录票据，没有为此在线上建身份），所以线上进镇后的画面、`?debug=1&props=kitchen` 的灶台样件没有看，这些只在本机引擎上用同一棵代码树看过；Chrome 扩展当时连不上，不是在主人自己那个 Chrome 窗口里看的；手机没看。
- 回滚：旧目录留着，两个版本之间没有数据库迁移，换回目录重启即可。步骤、备份位置、脚本都记在服务器的部署笔记里，不进这个仓库。

main 上这段部署记录是之后补的一笔只改文档的提交；线上跑的是 `05d88b3`。

### 整改清单（G0 按当时的代码核对；行号是 main `b196a29` 的）

两位同事只读调查（服务端、客户端各一位），关键条目统筹自己抽查过。`world.gd`、`art.gd`、`town_layout.gd`、`town_art.gd` 在开发分支上没有变；`main.gd`、`actor.gd` 在开发分支上有改动，行号会偏。

| 编号 | 现状 | 要做的 | 归到 |
|---|---|---|---|
| R1 | 动态分辨率最低降到 0.3（只剩 9% 的像素），平均帧率超过 52 才回升，跑 30 帧的手机降档后升不回来（`main.gd:1589-1601`）。「画质」按钮只切阴影（`web/hud.js:135-161`）。调试信息里没有实际的内部渲染尺寸（`main.gd:1793`） | 真实的清晰度档位和恢复策略；诊断里能读到内部渲染尺寸 | T01 |
| R2 | 地面每个场景烘成一张贴图，每米 32 像素（`world.gd:579`、`621-645`） | 先量清楚模糊出在哪一层，再定是否分层；扩图后分块 | T01、T08 |
| R3 | 居民站着不动时每隔十几秒随机挥手或做互动动作（`actor.gd:379-384`） | 去掉，待机只用不带社交含义的动作 | T01（顺带） |
| R4 | 外部模型只取网格：实例化后收集网格和变换就释放，动画、层级、空节点全丢（`art.gd:88-112`）；静态网格一律合进 MultiMesh（`world.gd:282-287`）。客户端没有「物件节点」这一层，也没有按服务端状态改外观的接口 | 外观表加「包装场景」条目；功能物件保留节点、按编号存引用、提供切状态的接口 | T02 |
| R5 | 建筑不走外观表，直接调程序生成（`world.gd:385-390`），门、配色、窗位写在常量里（`world.gd:18-23`）；外观表里的建筑条目没被读到 | 接通建筑的替换入口 | T02 |
| R6 | 服务端的交互物件没有朝向，只有使用位；客户端按种类写死道具、高度和点选盒（`world.gd:747-782`） | 定下朝向和三类锚点（使用位、放置位、特效位）由谁说了算、写在哪 | T02、T03 |
| R7 | 装饰坐标是客户端另存的一套，约 66 处手写摆放（`town_layout.gd`），地图换版后靠人回来核对 | 首区的装饰放客户端还是并进地图数据，灰盒时定 | T03 |
| R8 | `space.ts` 的布局只认出生场景和第一个分实例的场景（`48-60`）；规划路线、够不够得着、路程估计、NPC 都只看 `town`。**`requireReach` 对不在 `town` 里的物件不量距离直接放行（`space.ts:767-773`）**，再加任何公共场景之前必须先改，否则新场景里的物件隔空就能用 | 通用的场景索引和入口图 | T08；首区先放在 `town` 场景里绕开 |
| R9 | 区域编号必须全图唯一；`content.ts` 的 `PLACES`、`interact.ts` 的 `PUBLIC_OBJECTS`、`GAME_TABLES` 要和地图手工保持一致 | 首区加区域和物件时一起改，补一致性测试 | T03 |
| R10 | 5 种共同活动都是「等够时间就结算」，中间没有任何操作；只有发起人出材料；不登记谁占了哪个使用位；没有配方的概念（`content.ts:259-347`、`interact.ts`）。灶台今天只能煮汤 | 有阶段和行动窗口的协作活动，工位占用，每人出料，配方表 | T04 |
| R11 | 嵌入小游戏只在结算时发硬币，不扣也不发物品；进了局的居民不在现场、听不到附近聊天（`games.ts`） | 这是厨房选型的依据，见「开工前要定的」 | T04 |
| R12 | `placed_objects` 只有类型、标签、主人（`db.ts:271-281`），没有坐标、朝向、槽位、物品引用；没有公共空间的布置位，没有署名 | 布置位、署名、持久化；数据库升版和迁移 | T06 |
| R13 | 角色手上没有挂点（生成时删了，`build_residents.gd:47-58`、`89`）；动画库里的 `use_item`、`idle2` 没用上；没有「按服务端状态播动作」的路径，只有坐下 | 挂点、首区动作、状态到动作的映射 | T02、T05 |
| R14 | 所有场景先全建好再用 `visible` 切换（`world.gd:96-111`） | 按需构建和释放 | T08 |
| R15 | 文档和实际不符：`client/ASSETS.md` 让人装 bpy、`client/art_source/README.md` 说「这里放 Blender 脚本」，实际没有任何用 Blender 的脚本；骨骼命名一条是旧的 | 标准件走通之后一起改对 | T02 |
| R16 | 模拟和故障注入：`world-recovery.ts` 的随机动作表里没有共同活动；模拟器里做活动的分支按定义编号写死 | 新活动补不变量、意图、覆盖断言、恢复场景 | T04 |
| R17 | 没有任何真机数据 | 清晰度和性能的对照要主人的设备 | T01、T07 |

规范第 4 章说的「公共地图 64 × 48 米、10 个公共交互物件、外观表 36 种、网格上限 65,536 格、家具上限 8 件」都核对属实。规范没提到的一条：**公共厨房已经存在**（`town` 场景里的 `kitchen` 区域、两个灶台、菜篮商店），首区是在它的基础上改，不是新建。



G1 之后的状态：R1、R3 做完（T01）；R4、R5、R15 做完，R6 定了约定（朝向等服务端加字段，锚点三类写在资产里，位置和使用位仍由地图说了算），R13 的挂点没做（T05）（T02a）；R2 看过对照图，这一段不动（T08 再看）；R17 只有主人这台电脑的数据，手机没有。规范第 4 章说的「公共地图 64 × 48 米、10 个公共交互物件、外观表 36 种、网格上限 65,536 格、家具上限 8 件」都核对属实。规范没提到的一条：**公共厨房已经存在**（`town` 场景里的 `kitchen` 区域、两个灶台、菜篮商店），首区是在它的基础上改，不是新建。

### 任务目录

状态用：待澄清、可领取、进行中、待审查、待集成、待验证、完成、阻塞。缺实际验证的标「待验证」，不标完成。

| 阶段 | 任务 | 谁做 | 内容 | 状态 |
|---|---|---|---|---|
| G0 | T00 基线与规范 | Claude | 分支、工具、未合并的工作；愿景和美术标准；整改清单；本目录 | 完成 |
| G1 | T01 清晰度基线 | Claude | R1、R2、R3、R17 | 完成（桌面）；手机和别的显卡待验证，性能预算没冻结 |
| G1 | T02a 物件节点与管线 | Claude | R4、R5、R6、R13、R15 | 完成；`done` / `fault` 的数据来源、朝向字段留给 T03、T04 |
| G1 | T02b 厨房标准工位样件 | agy 建模，Claude 构建和验证 | 一件带四个状态的灶台 | 完成（主人 11-16 看图认可，走自建） |
| G2 | T03 首区灰盒与布局 | Claude | R7、R9：厨房、工坊街一段、小院的地图数据，换 `mapVersion` 和旧位置的迁移 | 待澄清 |
| G2 | T04 厨房规则与双入口 | Claude | R10、R11、R16：行动窗口式的协作做饭，1～4 人，3 种菜谱；MCP 视图、指南、提示词；模拟和故障注入 | 待澄清 |
| G2 | T05 首区资产套件 | agy | 建筑模块、厨房工位、食物与持握、修灯、小院、角色动作 | 待澄清（等 T02b 的结论） |
| G2 | T06 修灯与布置 | Claude | R12：修灯流程、公共布置位、署名、持久化 | 待澄清 |
| G2 | T07 集成与试玩 | Claude 集成，agy 验证 | 完整的晚餐流程；规范第 15 章的双入口与持久化验收 | 待澄清 |
| G3 | T08 第二街区与加载 | Claude | R2、R8、R14 | 待澄清 |
| G4 | T09 成品扩充与运营 | Claude | 规范第 17 章 | 待澄清 |

### G2 开工前要定的（带统筹的建议）

1. ~~样件过不过关~~（T05 的路子）：**已定，11-16 主人看过对照条说自建的没问题**。T05 按「agy 写 Blender 脚本、统筹构建和校验」的路子做，灶台样件 `kitchen/stove_station` 可以进默认外观表（在 T03、T05 里接）。
2. **首区放在哪个场景**（T03 开头）：建议放在现有的 `town` 场景里，把厨房那一侧改建并按需把地图加大（现在 12,288 格，上限 65,536 格）。这样不用先做通用的多场景（R8）。代价是要换 `mapVersion`，旧位置按已有的安全落点机制迁移。
3. **厨房做成世界里的活动还是嵌入小游戏**（T04 开头）：建议做成世界里的新活动模块。嵌入小游戏的超时托管和双入口现成，但进了局的人不在现场、听不到附近聊天、物品进出没有桥；「边做边聊、旁人看得见」正是厨房要的。
4. **真机**（T01、T07）：手机上的清晰度和性能要主人拿自己的手机跑固定镜头。
5. **Blender 源文件的体积**：先按「脚本优先、手工 `.blend` 单个几 MB 以内」走，超过了再问。

### 环境笔记（主人的 Windows 电脑）

- 跑客户端的命令要先设 `GODOT`、`BLENDER`（Godot 4.7.2、Blender 5.2.3 LTS 都是 Steam 装的）和 `NODE_PATH`（Playwright 装在仓库外）；具体路径在统筹的记忆里，不写进仓库。
- 子代理的隔离工作树是从本地 `main` 分出来的，不是当前分支：派活之前先把本地 `main` 对齐，或者让它开工先变基。
- 浏览器端到端：以前归到「时序抖动」的 50.5、81 已经找到原因修了（见上面的测试结果）；83.1 还会间歇失败，没有定因。跑它的时候仍然不要同时跑别的重活。完整一遍在这台电脑上约 45 分钟。
- agy 的无头模式不能自己跑命令（需要权限的命令被自动拒绝，这个账号没有 auto 模式）：派给它的任务要么只写文件，要么由统筹替它跑。
- 动态壁纸程序会把核显占满（见上），量帧率之前先看一眼显卡占用。

## 2026-11-13：P1 第一批的集成（键盘、聊天服务端、街景、音频）与长期约定

**11-15 18:38 主人叫停：要调整后续开发方向。新方向已经定了，见最上面「11-15（夜）」一节；下面说的工作流不要重开。** 停下时的状态：V1（观感收尾）工作流做到一半被停，实现、单测和 95 到 97 号步骤的初稿（`7ec91da`）连同各段任务书、工作流脚本，经主人同意推到了暂存分支 `claude/loving-ride-s01h0g-v1-wip`（草稿 Gengetau/bot-game-mcp#47，标明勿合并；说明在那条分支的 `handoff/README.md`）；整套检查没跑完、没有评审，不能直接并入；C5（信箱）和 P2 现状调查没有开；开发分支和草稿 Gengetau/bot-game-mcp#46 停在 C6 并入之后（CI 绿）。详见「11-15 傍晚」一节末尾。

上下文压缩后先读这一节。分支 `claude/loving-ride-s01h0g`。P1 第一批（键盘、聊天服务端、街景、音频、A1、A2、F1）已在 11-13 经 Gengetau/bot-game-mcp#42 合进 main（`7ecbac8`），11-14 14:47 已随 main `da7a623` 上线，15:27 起引擎和裁判改成了独立的系统服务（见下面「线上状态」）。之后的段落并进这条分支：P1 第二批（C1a、N1a、C1b、S0、C4、C2、N1b、开放测试的 O1、「出生点错开」S1）已在 11-15 04:51 经 Gengetau/bot-game-mcp#43 合进 main（`7e8a56e`）；P1 第三批（C3 走到游戏桌入座玩一局、公共对局的 G1 狼人杀「临终」环节）已在 11-15 07:49 经 Gengetau/bot-game-mcp#45 合进 main（`b196a29`），见「11-15 清晨」一节；**这两批已在 11-15 16:35 随 main `b196a29` 上线，同一次重启里启用了开放测试的准入名单、换了小屋 6 个 bot 的密钥**，见「11-15 傍晚」一节；再往后的段落走下一个 PR（草稿 Gengetau/bot-game-mcp#46）：C2b 已在 11-15 09:36 并入开发分支（`3636fc8`），它的浏览器反向验证、独立评审和评审补的测试在上午做完（`61fd4c6`），G2、C6 两条工作流在 11-15 上午开工，见「11-15 上午」一节，**G2 已在 11-15 下午并入开发分支（`65a6d8d`，之后补的公开段 `shared` 是 `991ab51`），C6 已在 11-15 17:03 并入开发分支（`8d05c5b`，收尾 `72d3cc5`），都还没有进 main**，见「11-15 傍晚」一节；C5、V1 的任务书已写好，C6 并入之后开工，C7a、C7b 的任务书有草稿；11-14 的完整浏览器端到端 91 项全过，截图检查的发现排进了「观感收尾」V1 和「美术二」；11-15 凌晨在另含 C3 的树上完整一遍 113 项全过；11-15 清晨在并入 C3、G1 之后的开发分支（`c13031c`）上完整一遍 114 项全过。11-13 晚容器重启过一次，见下面「容器重启中断」。 **11-14 16:10 前后子代理的用量限额用尽**，N1b、C2、C3 三段和 G1、G2 任务书的核对都在半路被打断，容器也重启了一次；18:10 额度重置后接着做，各段停在哪见下面「11-14 傍晚：用量限额中断后的状态」。同一天主人还交代了开放测试，方案主人已定，代码「O1」（准入名单 T1、附近聊天叫醒额度 T2、接入说明）已在 11-15 凌晨和 N1b 一起并入开发分支（22:25 前后限额又用尽过一次，经过见「11-14 深夜到 11-15 凌晨」一节），见「开放测试」；主人 11-15 下午批准上线（经另一个会话转达），16:35 已上线。以后每次上线、改配置、换密钥、重启，仍然先问主人。

### 线上状态（11-14，主人经另一个会话告知）

- 线上引擎从 11-13 06:30 起停了一天多。11-14 14:47 由另一个会话用 main `da7a623` 重启（含 #42 的 P1 第一批和 #44 的剧本杀报名修复），引擎、裁判、栖灯镇都起来了，网页 200，各接入端的会话接回，日志没有报错。所以 **P1 第一批现在已经在线上**。那次重启的备份和回滚记录在协作层看板 #179（不在本仓库）。
- 停机原因：引擎和裁判是作为服务器上编程工具服务的子进程跑的，那个服务一重启，它们就跟着被停掉；不改的话还会再发生。
- 主人交代：把引擎和裁判改成独立的系统服务（开机自启、崩溃自动拉起、和编程工具服务脱钩），顺便处理 `autostart.sh` 的锁句柄问题。先做只读侦察，拿出方案和回滚步骤；改服务器配置、重启引擎之前先问主人，并确认没有报名中或进行中的对局。进展记在这一条下面。
- 开发分支已并入 main 的 `da7a623`（`cd7d575`，自动合并，没有冲突）。
- **独立服务：11-14 15:27 已切换完成（主人批准：「同意，现在切」）。** 引擎和裁判现在是运行用户的两个 systemd 用户级服务，不再是编程工具服务的子进程，那个服务再重启也碰不到它们。
  - 侦察结论：两个进程原先确实在编程工具服务的 cgroup 里，那个服务按整个 cgroup 停进程，它上次启动的时刻就是引擎停掉的时刻，原因属实；从编程工具里拿不到 root，装不了系统级单元；运行用户已开 linger，机器上已有别的用户级服务开机后几秒自动起来，是现成的先例；引擎和裁判收到 TERM 都能正常收尾；裁判遇到引擎重启会自己重连。
  - 做法：启动命令、工作目录、日志文件都和以前一样；开机自启；异常退出自动拉起（引擎 5 秒后、裁判 10 秒后，不设次数上限）；正常的 TERM 不拉起（发版要停得住）；进程活着但卡死不在这一版范围内。裁判排在引擎之后，启动前等引擎健康检查和 OneBot 端口。两道防呆：已经有引擎进程或端口已被占、已经有裁判在跑时不启动，避免新旧办法混用时两个引擎写同一份存档、两个裁判各回一遍。
  - 对抗评审（systemd 语义、脚本失败路径两个角度，每条再由另一位反驳式核对）没有发现会损坏存档或对局的问题。并入的改动：启动请求一律不阻塞、脚本自己限时等结果；防呆检查紧挨着真正的启动（裁判等待前后各查一次，引擎除了端口再查进程）；「栖灯镇已就绪」限时等而不是只查一次；预检加上 OneBot 端口必须在听。另外自己发现并改掉一处：切换中途回滚时不去动还没碰过的引擎。
  - 过程：先用两个只跑 `sleep` 的测试单元演练（进程落在用户管理器下面、日志能追加、KILL 后 2 秒内自动拉起、TERM 后不拉起、启动前检查失败时启动命令立刻带着失败返回而单元继续重试、`stop` 能停住），再对着正在跑的进程验证两道防呆，预检确认公共对局和小镇小游戏都是 0，然后正式切换。**引擎中断约 2 秒，全程 14 秒，没有触发回滚。**
  - 切换后验证：两个服务在运行、已设为开机自启、没有重启过；两个进程都在用户管理器的 cgroup 里，编程工具服务下面没有剩下的进程；健康检查、小镇公开接口、小镇页面、三维客户端、对局网页都是 200；引擎日志有「栖灯镇已就绪」，重启后没有报错；裁判的各个身份都连上了 OneBot 和引擎；各接入端的会话在几秒内接回（切换前 22 个，切换后 20 个）。
  - 跟着改的（都在服务器上，不在本仓库）：`autostart.sh` 换成只调服务管理器的短包装，不再有锁，锁句柄问题随之消失；旧脚本改名留作回滚用，并修掉了句柄继承；两份切换脚本里的停、起换成通过服务管理器；部署说明补了一节（看状态、停、起、发版时怎么做、怎么退回旧办法、这次验证过和没验证的）。演练用的文件已删。
  - **以后发版的规矩**：停、起一律通过服务管理器。不要再用 `nohup` 直接起（进程会回到编程工具服务下面），也不要按 pid 去杀（那样停掉的服务不会被自动拉起）。已通知另一个会话。
  - **没有验证的**：开机自启（没有为此重启服务器，依据是「已启用 + linger + 同类服务的先例」）；对真的引擎杀一次看它被拉起（等于再断一次会话，演练里测的是同样的重启设置；主人想看可以挑个时间测）；在群里发一条裁判指令看有没有回应（要主人或另一个会话帮忙看一眼）。
  - 服务器上的路径、端口、地址这些细节不写进这个公开仓库，记在服务器的部署说明里。

### 引擎反馈单（11-14，协作层看板转来，主人已定）

三张公共对局的反馈单，排进计划，不打断手上的小镇各段。改动照常走 PR 合并；部署前先问主人，停起用新的服务管理办法。

- **FB261107-02 狼人杀狼王开枪**（段 G1）：现在狼王出局后先在群里公布身份，再在群里公开发开枪指令。改成狼王私下选目标（真人私聊裁判，AI 走 `act`），群里只公布结果。主人定了：**狼王选完之前身份也要藏着**。这意味着开枪阶段出现与否、标题、时长都不能随「死者是不是狼王」变化，要按女巫阶段的先例做成匿名的保密阶段。猎人和狼王现在共用一条路；猎人要不要跟着改问过主人，主人原话：「猎人也私下」。所以猎人一并进匿名的保密开枪阶段：板子里有猎人或狼王时，每次出局之后都走这个阶段，选完之前身份藏着，群里只公布结果。
- **FB261108-02 剧本杀 `get_my_view` 过长**（段 G2）：对局 JB-ATT6 里主持人的视图一次返回 7 万多字，AI 主持人读不下，答不了玩家的私下提问。改成默认只给摘要和目录，详情按需取；分段后每一段的可见范围和现在一样。
- **FB261109-01 诈牌酒馆的网页界面**：先不做。主人原话：「这种整合到栖灯镇观感会好很多」。记成以后把这个游戏整合进栖灯镇时再做（P2 / P3 排小游戏接入时一并考虑）。

G1、G2 只动引擎的游戏和 MCP 部分，和小镇各段不抢文件；11-14 下午开始起草任务书（各一位起草、一位对抗式核对），有空位就开工。**G1 已在 11-15 清晨并入开发分支（`7fba129`），随 #45 进了 main，11-15 16:35 上线**，做法和检查见「11-15 清晨」一节；**G2 已在 11-15 下午并入开发分支，还没有进 main、没有部署**，见「11-15 傍晚」一节。

### 开放测试（11-14，主人经另一个会话交代；方案主人已定；11-15 16:35 已上线）

主人想让栖灯镇开放测试，只允许有密钥的 bot 进入，原话：「她们6个，再加4个外来bot名额吧」，一共 10 个。交代是先做只读确认、出方案，不改服务器；改配置、签发或轮换密钥、重启都先问。11-14 做完了只读确认（读线上配置只列键名）和代码调查（三位同事分别读密钥、准入、负载三块，关键几条我自己又核对过），方案已交给主人。

- **现状**：线上是密钥模式，小镇开着。任何带有效密钥的 MCP 会话调一次 `enter_world` 就自动登记成居民，没有准入检查（`mcp/town.ts`）；唯一的硬限制是同时在场人数 `activeResidentLimit`，默认 30。到现在没有 bot 进过镇，镇上只有上线冒烟时的一位测试真人。有密钥的身份已经超过 10 个，群成员还能找裁判自助申请密钥，所以「限在 10 个」靠现有机制做不到。
- **密钥**：运行时发放的密钥可以单独签发、单独收回，立即生效（新传输每次请求都重新核对密钥）；写在配置里的密钥要改配置并重启。密钥没有「范围」，同一把既能玩公共对局也能进镇。收回密钥后居民留在镇上显示离线，没有注销居民的接口。
- **真人入口的口子**：真人登录票据除了管理员，配置里能当裁判的账号（也就是小屋的 bot）也能签（`mcp/town.ts` 的 `requireTrusted`）。「只有 bot 能进」要严，就得收紧到只有管理员能签。
- **负载**：引擎不调模型。10 位居民远小于压测过的 30 位加 3 局小游戏（命令 99 分位 7 到 16 毫秒，门槛 50）。要管的是各 bot 自己的模型用量：附近聊天会叫醒听得到的每一位 AI 居民，而且没有叫醒额度（只有公屏提及有），几个 bot 站在一起会互相叫醒；接入端常驻循环 `ResidentRunner` 的默认上限是每位每小时 30 次决策。没有量过的：每天一次的同步备份耗时；MCP 入口没有按密钥的限流。
- **方案里的代码改动**（都是小段；按推荐取法先起草，主人改主意再调）：
  - T1 准入名单：小镇配置里列出能进镇的 bot 身份，不在名单里的调小镇工具一律被拒（固定文案，不带别人的信息），不配就是不限制；同一段里加「真人登录票据只有管理员能签」的开关。改名单要重启一次，紧急情况用收回密钥。
  - T2 附近聊天的叫醒额度：照公屏那套给 AI 听众加额度（每位听者一个总额度，同一对之间一个小额度）；真人听、真人说都不受影响。写任务书时改了一处：额度用完的话不是「不再叫醒」，而是压下来攒着，等额度恢复后补叫一次（一条按听者去重的定时任务）。否则两个 AI 面对面聊到一半，一方的话没叫醒对方，双方都在等，对话就僵在那里。话始终留在现场的 `here.chat` 里。默认额度：总的突发 10、每小时 30；同一对突发 5、每小时 20，可经 `town.params` 调。
  - S1 出生点错开（任务书早已写好）：不然 10 个 bot 进镇会叠在同一点。
  - 给外来 bot 的接入说明（文档）。
- **主人的答复（11-14 傍晚，经另一个会话转达）**，原话：「都可以，真人是我的号，留着吧。也不是常驻吧，栖灯镇对她们来说也只是游戏，所以应该不用限制」。也就是：
  - 四项推荐都照做：加小镇准入名单；小屋 6 个旧密钥轮换，和准入名单放在同一次重启；开测期间真人登录票据只让管理员签；开测前给附近聊天加叫醒额度。
  - 测试用的真人居民是主人自己的号，保留。
  - 6 个 bot 不常驻，把栖灯镇当成一个游戏来玩；不给各 bot 单独设每小时、每天的调用上限（附近聊天的叫醒额度照做）。
  - 代码走 PR；上线、改配置、换密钥、重启，动手前再问主人一次。
  - 4 个外来名额主人随后也定了（同一晚，两条消息，后一条更正了前一条里的一个名字）：游戏群里四个已经在玩公共对局的 bot。只读核对过引擎日志（只取名字和身份号，没读密钥文件）：四位都对得上唯一的现有密钥身份，不需要新签密钥，没有重名，也没有被收回的记录。所以名单是小屋 6 个加这 4 个，共 10 个身份；具体的名字和身份号不写进仓库。
  - 当时还没定的两件事：什么时候开（11-15 下午主人说准备好就做，16:35 已上线）；匿名公开页面是否继续开着（11-15 主人说还在定，保持现状）。
- **进展**：T1、T2 和接入说明并成一段「O1」，11-14 18:50 开工（一位同事实现，三个角度评审：准入、叫醒额度、测试与文档）。S1 要等 N1b 并入之后再开，两段都改 `scripts/world-simulate.ts`。开测前还要准备一份上线清单（名单怎么配、6 个密钥怎么换、重启前后查什么、怎么回滚），写好后连同「可以动手吗」一起问主人。**11-15 凌晨 O1 和 N1b 一起并入开发分支（`5b5526c`），S1 在 04:33 并入（`a1d6d4b`）**，开放测试要的代码齐了，**11-15 04:51 随 #43 进了 main（`7e8a56e`）**。清单已有（不在仓库里），连同成本信息一起问主人。清单里加了一条：要部署的那个提交上先跑一遍完整的浏览器端到端。
- 上线要改配置并重启引擎一次，到时先问主人。服务器上的具体细节不写进这个仓库。**11-15 16:35 已上线**，经过见「11-15 傍晚」一节。

### 11-14 傍晚：用量限额中断后的状态

16:10 前后子代理的用量限额用尽（18:10 重置），正在跑的工作流全部在半路失败，随后容器重启了一次。工作树和临时目录都还在，没有丢改动。各段停在：

- **N1b**（工作树 `wf_ffaf1076-990-1`）：第二轮修复没做完。头提交 `a95143d`（上一位同事留下的三处改动，原样提交，没跑过检查），另有 `scripts/world-simulate.ts` 没提交。修复的同事停在排队等 `world:simulate`。
- **C2**（工作树 `wf_9966b0e7-88e-1`）：评审做完，17 条里核实 13 条成立、4 条不成立。修复已提交 `5369986`，工作树干净；反向验证跑了八组（临时改坏已还原，导出也重建成干净的），还差一组和把结果记进 `client/docs/C2.md`、全部检查重跑、复查修复。
- **C3**（工作树 `wf_dceab1d5-39a-1`）：接手的同事做到 `bf39af2`（50 到 52 号步骤补了不少），没有汇报，评审还没开始。
- **G1、G2**：两份任务书已起草，对抗式核对没跑成；G1 起草时还是「猎人不变」，要按「猎人也私下」改一遍。

18:10 重置之后的安排和进展（同一天晚上）：

- **G1、G2 任务书的对抗式核对跑完了**，两份的结论都是可以开工。G1 按「猎人也私下」整份重写：所有出局批（自爆除外）只要还有可开枪身份（猎人、狼王）没亮明，就进匿名的保密环节「第 N 天·临终」，出现与否只看公开量；`night_min_s` 大于 0 时固定等满 `hunter_timeout_s`；不开枪、超时也在环节结束时亮明。代价写清了：默认 7 人及以上的板子都有猎人，每批出局多 30 秒，一局多两到四分钟；被毒死的猎人或狼王永远不亮明，之后每批出局都有一次空转的临终环节（保密的必然代价）。G2 的预算改成只管视图里的静态部分（6 座位 4 幕的包投影下来主持人约 1.4 万字、玩家约 2.4 万字），公开幕文和公告在 `new_events` 里不截断，自己的长段私密内容改成指引行加按需取段；数字是投影，实现后要用真代码重量。两份任务书在统筹的临时目录里，开工时交给实现的同事。
- **N1b**：模拟的覆盖断言反复变红的根因是它们靠随机流碰运气（`table_start_dropped`、和闲逛者搭话、`npc_hold_extended`），每加一点行为随机流就变。交给修复的同事的做法：改成写死步骤、与种子无关的情节（专门的居民，走真实的命令管线，只在观察到引擎结果时计数），断言不放宽，种子 1 到 5 都要过。统筹先跑过一遍它的工作树：类型检查、`npm test`（78 个文件 1617 条）、`world:recovery` 都过，红的只有那几条覆盖断言。
- **C2**：统筹把开发分支并进了它的工作树（`ccbac5b`），自己跑收尾检查：第九组反向验证成立（改坏后 40 号步骤变红，还原并重新导出），网页层检查过了，其余在跑。跑完交一位同事收尾和复查。
- 开发分支基线：`world:simulate` 种子 1 通过，可复现摘要 `c912e20822e3ead1`。
- **C2 的收尾检查（晚上）**：统筹在并入开发分支后的工作树上跑了整套：网页层检查、Godot 单测、类型检查、`npm test` 都过；浏览器端到端（约 27 分钟）有三步红：20.95（离开后重新进镇，点不到「进入」按钮）、40.5（等不到「再试一次就走」的提示）、40.7（按住方向键走开，本应被拦住的人已经不在活动里）。当时机器上没有别的重负载，所以不当成偶发。
  - 40.7 是真问题：走开拦截 `activity_logic.gd` 的 `gate()` 用「两次被问的间隔超过 300 毫秒」认定「玩家又试了一次」。按住方向键时主循环只要卡一帧超过 300 毫秒，就被当成第二次而放行，人就这样走出了活动。改成由「新的一次按下」这个边沿认定（`c1b7f5f`，带单测，先见红）。
  - 40.5 是这一步依赖前几步剩下多少报名时间，机器慢的时候那一桌已经到期；改成这一步开头自己保证有一桌（`3ebe42f`）。
  - 20.95 的根因：离开小镇时如果 `/session` 的回应先于 `/ws-ticket` 回来，主脚本先进入「已离开」，随后票据到了照样去连，一条 WebSocket 在已离开的状态下连上并收到 `hello`；C2 在 `hello` 时无条件读 `/me`，这时登录已清，得到 401，页面被带回登录流程，「进入」按钮被藏起来。带请求日志的失败那次顺序正是 session 先、ticket 后；修复前同一命令 5 次里红 2 次。修法：C2 读 `/me` 之前先看是否在场（`4366359`，带单测）。它是竞态，端到端层面做不出稳定的反向验证，证据是单测红绿加请求顺序。主脚本在已离开状态下仍会连上 WebSocket 这个根子没动（本段不许改 `main.gd`），记进后面的 C2b。
  - **11-14 21:50 C2 并入开发分支（`ef39572`）。** 收尾的同事在并入开发分支后的代码上跑的结果：`client:lint`、`client:unit`（活动 47 项、活动逻辑 184 项、气泡 23 项、小镇逻辑 47 项，0 失败）、`typecheck`、`npm test`（79 个文件 1614 项）、`npm run docs`（无差异）、`client:export`、浏览器步骤 `--only=1,20,25,40,60`（61 步全过，全程检查 0 条问题）。复查的同事只读核对了修复，自己重跑了 lint 和单测，结论是放行。40.7 新增了按住方向键期间注入 450 / 900 毫秒卡顿的回归步骤，并做了第十组反向验证（退回按时间间隔认第二次，40.7 变红）。
  - 评审核实的 13 条改了 11 条。**没改、记进 C2b 的**（都要动 `main.gd`，等 C3 并入后单开一小段，免得几段同时改它）：进行中或等人阶段退出的人仍被画成坐着；已在活动里时在桌边按 E、点自己的桌子，第一下仍弹「再试一次就走」；已离开状态下仍会连上 WebSocket（`people.gd` 的 `on_resync` 也无条件读 `/me`，同类隐患）；快速连按后继续按住会一直被拦到松开重按（偏安全的一侧，不会误走开）；两条抓不到改坏的断言要补强（40.4 两人距离、40.6 倒计时）。
- **N1b 修复**：三条覆盖断言已改成确定性的剧本居民（`07b9aa1`），探针和概率调整撤掉了。另修了一处不变量的误报：`npc_in_reach` 读的是原始行，把走路中的 NPC 当成站在出发点（种子 4 报错），改用带解析的位置（`1c9552b`）。种子 1 到 5 和故障注入在重跑。
- **O1**：T1（进镇名单、票据开关、接入说明 `docs/TOWN-BOTS.md`）已提交在它的工作树里（`0acbac9`），T2（叫醒额度）在写。
- 排程上的教训：统筹自己那趟浏览器端到端占了重锁 27 分钟，期间两位同事的模拟都在排队。同事需要重锁的时候，统筹不跑长的浏览器步骤。

教训照旧：三段加评审同时跑，三小时左右就会用完一个五小时窗口。重置后一次少开几路，机械的检查（类型、测试、模拟、导出、浏览器步骤）由统筹自己跑，不让子代理把额度花在等命令上。


### 11-14 深夜到 11-15 凌晨：N1b 和 O1 合在一起并入开发分支

22:25 前后用量限额又用尽一次（23:10 重置），N1b 的复查、O1 的修复和复查都断在半路，随后容器重启；工作树和提交都在。重置后没有分别续跑两条工作流，改成把两段并到一条衔接分支上一起收尾：统筹自己写衔接、自己跑检查，子代理只用在两次只读评审上（先是两个角度加一位核实，修完再让一位评审看修复的那个提交）。**11-15 00:20 并入开发分支（`5b5526c`）。**

- **两段并在一起才露出来的问题**：N1b 让 NPC 开口时给所有听众发 `chat` 事件；私有事件会让 AI 挂着的 `world_wait` 返回，等于绕过 O1 刚加的叫醒额度（几个 AI 围着掌柜问话会互相叫醒）。O1 的补叫找「最新一句别人的话」，最新一句恰好是 NPC 的台词时，之前被压下的那句就被放弃了。改法：NPC 的台词只给真人听众发事件，AI 从视图和回执里看到；补叫只找居民说的话。文档、指南、提示词、CLAUDE.md 的 NPC 不变量同步。
- **第一次复查找到、已改的**：
  - 故障注入脚本的 NPC 场景还按旧规则断言（场景里全是 AI，却等着它们收到事件）。改成三位居民：AI 发命令、真人听众恰好一条事件、AI 听众只有受众行没有事件；每轮的通用核对按真人和 AI 分开数。
  - 指南、居民提示词、接入说明让 AI「先看 `here.chat`（最多 20 条）」，可 AI 的紧凑视图里只有 `here.recent_chat`（最新 8 条）。改成指对字段和条数，条数用代码里的常量（`AGENT_RECENT_CHAT`）和测试绑在一起。
  - 模拟脚本加不变量 `npc_chat_humans_only`：NPC 台词的 `chat` 事件一条也不许发给 AI。
  - O1 自己那轮评审核实的 8 条，在它的修复提交里都改了（复查逐条对过）。
- **种子 2 的 `nearby_wake_lost`**（两段合并后模拟才撞到）：不是引擎丢话。听者先报名凑桌（凑桌期间仍在场、仍听得到），一句话对它被压下，随后开局，补叫到期时它在局里，按规则作罢（散局时它有自己的事件，回来会读视图）。核对脚本判断「进过对局」用的是报名时刻，早于那句话，于是误报。
- **第二次复查（只看修复的提交）**：放行，两条低级别的意见都处理了。
  - 上面那处核对先是改成「这句话之后开过局就算离开」，复查指出这样太宽：引擎要是在开局之前就把补叫弄丢，只要听者后来开过一局就被放行。最后的写法是看补叫任务处理完的时刻（`scheduled_jobs.processed_at`）：那一刻听者正在一局开打了的小游戏里（`activities.started_at` 到 `activity_participants.returned_at` 之间）才算「在局里作罢」。两头各有一条测试：先报名后开局的不报；补叫在开局前就没了的，之后开过局也照样报。
  - 注释和文档里还有几处说「AI 从 `here.chat` 看到」，改成 `here.recent_chat`（`npc-talk.ts`、`params.ts`、`CLAUDE.md`、`docs/TOWN.md`）。
- **反向验证**（临时改坏、看到红、原样还原）：核对脚本退回按报名时刻 → 新测试红；退回「之后开过局就放行」→ 新测试红；关掉 `npc_chat_humans_only` → 对应测试红；AI 视图退回 20 条 → 视图测试红；指南或接入说明退回 `here.chat` → 提示词测试红；NPC 的话也发给 AI → 故障注入 31 条违例；NPC 的话谁也不发 → 故障注入 16 条违例。
- **最终提交（`efb92ea`）上的检查**：`typecheck`、`npm test`（84 个文件 1701 条）、`npm run docs`（无差异）、`npm run build && npm run e2e`、`world:recovery`（200 轮、不变量检查 19667 次，全部成立；NPC 的六个故障场景各 38 到 40 项）都过。`world:simulate` 一天 12 位居民，种子 1 到 5 都通过，可复现摘要依次是 `fa25e7cb97d8461c`、`0f727c3c5f3a9de0`、`724ab52ffc6f13fc`、`661626b6e96bd951`、`4165965ca87a645a`（核对脚本加固前后，种子 1 到 4 的摘要没有变：只动了核对，没动引擎行为）；每个种子里叫醒上限核对 285 到 332 次、「不丢」核对 5 到 15 次、NPC 台词不发给 AI 核对 59 次，违例都是 0。合并提交的文件树和这个提交完全一样。
- **顺带盘了一遍「别的会叫醒 AI、又没有额度的事件」**（给开放测试估成本用，这次不改）：身边的人上线离线、有人走进走出我所在的区域、共同活动的广播、凑桌的广播，这四类是整个区域广播；信件、邀请、报价、问爱好是点对点的，各有自己的限速。用接入包里常驻循环的 bot 有每小时决策上限兜着，在场类事件不触发思考；直接挂 `world_wait` 的 bot 每条事件都会醒一次。上线前把这一条连同上线清单一起告诉主人。
- **留着没做的**：核对脚本里「听者此刻不在场」「此刻正在局里」「离开又回来」三条仍是按检查那一刻的状态放行的（和「在局里作罢」改之前是同一类宽松），补叫若在这些状态出现之前就丢了，同样看不出来；周期检查（45 分钟一窗）能抓到大部分。数据库从 5 版升到 6 版（N1a 的 `npc_state`），上线后要回滚就得用上线前备份的数据库文件。
- **接下来**：S1（出生点错开）并入后随即开工，基线就是这次合并；C3 的工作树已并入开发分支，网页层检查和无头单测通过，浏览器步骤和评审由统筹接手。O1、N1b、S1 都进 main 之后，把上线清单交给主人，动服务器之前先问。

### 11-15 凌晨：S1 首次进入时错开出生点，模拟里当面互动之前先走近

开放测试之前要补的最后一段服务端改动。起因是「第一次进镇的玩家」观感清单第 10 条：几个人先后首次进入、又都还没走动时，全叠在出生锚点那一个坐标上，模型穿在一起、名牌压成一摞。**11-15 04:33 并入开发分支（`a1d6d4b`）。**

- **放人的规则**：只在新建角色行（第一次进入、旧库里没有角色行的居民补行）和地图换版本后的重新安置时生效；已经有位置的居民回来、从家里出来（`sendToDoor`）、私宅实例都不经过它。以落脚的锚点为中心，候选点按固定顺序排：中心，然后第 k 圈半径 k 米、均匀 6k 个点（共 5 圈、91 个），只留可走、与中心同一区域、从中心看得见的（广场的锚点留下 78 个）；取第一个「此刻 0.8 米内没有别的角色」的点，全占了退回中心。占位按现算位置（`posOf`）看同一场景实例里的所有角色行：在场的、离线的居民和 NPC 都算（离线的也算，是为了他回来时不和后来的人叠在一起）。不用随机数、不碰 `w.rng`；候选点是放人时的算法，不是地图数据，`mapVersion` 和 `GET /map` 都没动。候选点的生成在 `spatial/spawn.ts`（纯函数），「此刻有没有人」在 `space.ts` 的 `spreadSpot` 里查。
- **一个人时和以前完全一样**（落在中心，朝向沿用锚点）；第一圈半径 1 米，所以前七个人两两不超过 2 米，仍在当面互动的 3 米之内。
- **受影响的旧测试只有两条**（`mail.test.ts` 里把「走到门口的那一刻」对准邀请到期的两条）：原来让一个临时居民代量从广场到会馆门口的时间，错开之后每个人的起点不同，改成量本人。断言没有动。
- **模拟**（`scripts/world-simulate.ts`）：问爱好、邀请、报价、成交、当面还东西之前，够不着就先 `navigate {approach}` 走过去，到了再做；约 12% 故意不走近直接发，收到 `too_far` 就按回执里的 `navigateTo` 走近再试一次。加了覆盖断言（一天、8 人以上）：问爱好 ≥ 100、邀请 ≥ 70、报价 ≥ 150、成交 ≥ 70、当面还 ≥ 5、先走近之后成功 ≥ 120、`too_far` 后走近 ≥ 30、重试成功 ≥ 20；阈值约为五个种子实测值的一半（五个种子实测：问爱好 196 到 228、邀请 140 到 202、报价 327 到 360、成交 136 到 148、当面还 12 到 14、走近后成功 263 到 336、`too_far` 后走近 68 到 95、重试成功 42 到 60）。`world-lib.ts` 没改，N1b 和 O1 的不变量与覆盖断言原样都过。
- **评审**：两个角度。「规则与不变量」没有发现问题（只读代码）；「核实」那位把工作树复制出去做了 11 个变异，7 个被测试抓住、4 个存活，另外独立重跑了种子 1、3、5 的模拟和故障注入，据此提了三条测试强度的意见，都核实为真并已补（`3846fd2`，引擎只多了一个 `export`）：
  - 「不碰 `w.rng`」的用例是空的（比较的是第一个进入者的编号，后面的人消耗不消耗随机数它都相等）。改成补一个角色行前后比较随机数发生器的完整状态；在 `spreadSpot` 里加一次抽取，它就红。
  - 候选点过滤里「可走」和「看得见」两条互相遮挡，单独去掉哪条测试都不红；换图安置时「自己的旧行不算占位」没有用例碰到。补了一个手造的隔墙场景（去掉视线过滤就红）和一条直接对 `spreadSpot` 的用例（去掉「排除自己」就红）。单独的「可走」过滤是冗余的（视线检查开头就查两端可走），去掉它没有行为差别，留作防御。
  - 「事件里没有坐标」只查了一张表。改成三张事件表加一份回执一起扫。
- **复查**（只看修复的提交）放行，没有新问题。如实留着的三处：「排除自己」只在 `spreadSpot` 这一层测到，没有从换图重新安置的入口走一遍（真实地图上造不出「旧位置不可走、又紧贴某个候选点」的情形）；私宅实例直接返回的那个判断没有用例；「事件里没有坐标」是回归网，没有做反向验证（现在的实现本来就不往事件里写坐标）。
- **统筹自己的复核**：逐行读了两个实现提交和修复提交；`revalidatePositions` 是逐个写回的，后安置的人看得见先安置的人；迁移补行也是一个一个插入。模拟里 `too_far` 的重试确实取的是回执里的 `navigateTo`，成功的当面互动另有独立的距离不变量（`checkFaceToFace`）把关。
- **浏览器步骤**（服务端改动会不会碰坏依赖「大家都在出生点」的步骤）：S1 没有改客户端。在一棵临时工作树（开发分支加 S1 加 C3）里，用 C3 的导出先分四块跑：30 和 40 号文件 43 项、50 和 60 号文件 40 项、20 和 25 号文件 24 项都全过；基础步骤那一块只红了 15.1（见下一条）。随后**完整一遍（带截图）113 项全部通过**（03:22 到 04:16，54 分钟）。出生点错开没有碰坏任何浏览器步骤。这一遍的树比开发分支多了 C3（9 个文件，除了它自己的 50 号步骤文件和功能文件，只碰了门面 `ctx.gd`），所以它同时是 C3 的第一遍完整记录；**开发分支自己这棵树（不含 C3）上的完整一遍留到上线前做**，`client/demo/` 暂时还是 91 项那一遍的。
- **步骤 15.1 红了一次，改的是测试的等待**（`2be7a9b`）：这一步把一个页面的 CPU 压慢 8 倍再刷新，验证「页面卡着的时候音乐也取得回来」。红的那次是「取消总静音」点不下去：Playwright 点之前要等按钮连续两帧位置不变，而被压慢的页面进场景后的预热把主线程一口气卡了 30.1 秒，一帧都不出，正好撞上点击默认的 30 秒上限。
  - 单独重跑这一步通过（186 秒）；在没改的代码上另开三个吃满 CPU 的进程再跑也通过（228 秒），所以不是「机器上有别的负载」能解释的。旧记录里这一步单跑 108 到 228 秒，完整一遍里 297 到 335 秒：完整一遍同时开着另外三个页面，本来就贴着上限。
  - 改法：这一步的点击等待放宽到 120 秒，并把每次点击等了多久写进步骤说明。断言没动（验的是取曲的路径，不是点击的快慢）。改后的完整一遍里，夜晚那一遍的两次点击各等了 40.6 和 41.5 秒，按原来的上限就是红的；这一步 405 秒通过。
  - 顺带查了是不是客户端变慢了：和 11-14 上午那遍完整记录逐步对比，90 个共同步骤合计 2352 秒对 2568 秒（1.09 倍），变慢的只有同时开着三四个页面的几步（11、13、15、15.1），其余持平；在同一个引擎上单跑 15.1，C2 之前的导出和 C3 的导出点击等待几乎一样（7.8 / 2.8 / 17.5 秒对 6.4 / 3.6 / 18.3 秒）。结论是单个页面的主线程没有退化，多出来的是几个页面同时软件渲染的总负载（面板多了）。C3 的评审里加了一项「常驻开销」的静态检查。
- **并入后在开发分支上的检查**（`a1d6d4b`）：`typecheck`、`client:lint`、`npm test`（85 个文件 1722 条）、`npm run docs`（无差异）、`npm run build && npm run e2e`、`world:recovery`（200 轮、不变量检查 19667 次，全部成立）都过；`world:simulate` 一天 12 位居民种子 1 通过，可复现摘要 `b562461d518ebb44`，和 S1 分支上跑出来的一字不差（开发分支在 S1 的基线之后只多了 15.1 那处测试改动）。S1 分支上五个种子都通过，摘要依次是 `b562461d518ebb44`、`23b4b5462451cc54`、`4ac5aae38cab567d`、`60888955e3305b41`、`00200e3c29001be6`。
- **照开放测试的样子试了一下**：十位 AI 居民先后进入（测试辅助里的小镇，真实地图），落点各不相同，两两最近 1.00 米、最远 3.00 米。也就是说十个 bot 刚进来时互相都在当面互动的距离上或贴着边；够不着时回执里有 `navigateTo`，指南里写了先走近。
- **留意**：
  - 占位把离线的人也算进去，长期看「进来一次、没走动就离开」的人会一直占着候选点；候选点占满以后新来的人退回中心，等于回到改动之前的样子，不会出错。人多了以后可以只算最近来过的人。
  - 闲逛者在两张长椅之间走的时候会从出生锚点旁边约半米处经过，这一两秒里进来的新居民会落在第一圈而不是中心。属于按规则办事；写浏览器步骤时不要假设第一个进来的人一定在中心。
  - 走到同一个落脚点（例如都 `navigate` 到广场）的人仍然会站在同一个坐标上，这一段不管。
- **同一时段开的两条工作流**（本次五小时窗口 04:10 到 09:10 只开这两条，约两条的量；G2、C6、C5 等下一个窗口）：G1（狼人杀猎人和狼王私下开枪，04:19 开工，三个评审角度：保密、规则、测试）；C3 的评审（04:31 开始，三个角度：生命周期与常驻开销、体验、隐私与端到端；评审的是并入开发分支后的 C3 工作树）。新的任务书里写明：凡是吃 CPU 的命令都要排同一把锁（这次有同事在锁外跑类型检查，正好撞上浏览器步骤）。
- **合并**：PR #43 的 CI 在 `537fa2b` 上四个任务全绿，没有评审意见；合并前对整个 PR 的新增内容筛了一遍敏感信息（密钥样式、地址、号码、外来 bot 的名字、服务器路径和服务名），只有测试里的假密钥和说明文档里的本机地址。11-15 04:51 压成一个提交合进 main（`7e8a56e`），main 已并回开发分支（两边的树相同）。
- **接下来**：把上线清单交给主人，动服务器之前先问；C3 评审修完后并入，在并入后的树上跑完整一遍并更新 `client/demo/`。

### 11-15 清晨：C3 游戏桌的评审与并入，G1 狼人杀「临终」环节并入

两条工作流（C3 的评审、G1）在 06:10 前后先后跑完，统筹逐条复核后都并进了开发分支：G1 是 `7fba129`，C3 是 `a5f636e`，之后 C3 又补了一个提交 `c13031c`。两条工作流的用量：C3 的评审约 118 万词元，G1 约 136 万词元。这一个五小时窗口（04:10 到 09:10）的两条都用完了，G2、C6、C5 等 09:10 之后。

**C3（走到游戏桌入座，玩一局数字炸弹）**

- **评审**：三个角度（生命周期与常驻开销、体验、隐私与端到端），16 条里核实为真 13 条、驳回 3 条（截图没提交、重放的旧 `game_ended`、409 的声明范围）。13 条都动了手（三个提交 `c959767`、`11a2d83`、`a56d83f`）：
  - 生命周期：确认条开着时局被动结束，下一局没有「离开这局」按钮；迟到的旧 /me 把已结束的局复活、把真实的结果卡换成奖励为 0 的推断卡；退出请求网络失败后「我退出了」的记号留着，之后自然结束的结果卡被吞掉（现在失败就撤记号，请求在路上时撞上的结局先暂存、失败再补弹）；离开一桌再加入，这一桌散了不提示。
  - 体验：横屏矮屏开着右侧栏时面板盖住侧栏和顶栏（改成只用侧栏左边、单栏、收起历史）；画布或按钮持着焦点时轮到自己不自动聚焦；触屏设备接了实体键盘没法输入；补了抽屉打开、软键盘出现时面板位置的断言。
  - 端到端：新步骤 50.05（给面板喂假局面，不开局，查版式、聚焦、实体键盘）；50.4 桌的保留时间不够就整轮重来；51 的双击提交、断线追上、手机实体键盘三段没执行到就重打一局；反向验证清单改成如实的话，16 条里实测 10 条，其余标「推理」。
- **复查没有放行**，理由不是修错了，而是有三项只算缓解，另外点了几处新问题。统筹读代码之后的处理：
  - **补了三处**（`7141c1e`，都在 `game.gd`，无头单测加到 41 项；把 `game.gd` 换回补之前的版本，新加的三个用例里 9 项变红）：
    1. 推断出来的「结束」不再登记。修复为了挡旧 /me，把所有结束过的活动号都记了下来，连「/me 里没有 game 了，推断为结束」也记；但推断可能是错的（开局那一刻还在路上的旧 /me，慢网时晚于 2.5 秒的保护时间才到），记了之后下一份带着 game 的 /me 被永远忽略，人被锁在局外直到这一局结束（面板不回来，服务端认为他在局里所以也走不了）。现在只在确实知道结束时登记（收到 `game_ended`、退出成功）。/me 的读取是串行的，推断这条路本来就不需要登记。
    2. 推断卡被公开投影补全之后，真实的 `game_ended` 仍然覆盖它。修复按 `kind == "unknown"` 认推断卡，可公开投影读回来就把 `kind` 改掉了，之后到的真实事件被当成重复丢掉，卡上的奖励一直是 0。改成结果卡自己带 `inferred` 记号。
    3. 退出请求号只对同一局有效。网络失败留着的请求号以前不分局：那次请求若其实到了服务端，之后另一局里点「离开这局」会拿回上一局的回执，客户端以为退了，人其实还在局里。
  - **补丁再请人看一遍**：这三处是统筹自己改的，没有经过工作流的评审，所以另请一位同事只读地做对抗式评审（按代码推演输入序列，不跑测试，约 6 万词元）。他找到一条成立的竞态和一条低风险的观察，都补了（`c13031c`，单测加到 50 项；换回补之前的 `game.gd` 有 3 项变红）：
    1. 退出请求在路上时，一份没有 game 的 /me 抢在回执和 `game_ended` 前面到，会把「我退出了」的记号用掉；退出成功的回执到了没有补回去，之后到的 `game_ended` 就给主动退出的人弹了结果卡。现在退出成功时，只要这一局的 `game_ended` 还没到过就把记号补上。（要退出的回执比一次完整的 /me 往返还慢才会出现。）
    2. 结束过的局一律不再认：以前只在「不在局中」时才查，上一局结束、下一局已经开始时，还带着上一局的旧 /me 能把面板换回去。
  - **接受、记着的**：离桌请求网络失败时「我离开过这一桌」的记号不撤，之后这一桌超时散掉会少一句提示（取舍同退出）；退出请求「到了服务端但回执丢了」时，主动退出的人会看到一张结果卡（反过来的取法会吞掉真实的结局，更糟）；慢网时开局瞬间可能闪一下推断的结果卡，下一份 /me 自愈（要根治得让 `on_me` 知道这份 /me 是开局之前发出的）；大厅动作（离桌、开桌）留着的请求号同样不分桌，后果只是多点一次。
  - **留给 V1 的版式**：横屏 667x375 且开着侧栏时面板可能压住提示条的一部分；更矮的横屏面板内部有滚动条。
  - **测试上如实留着的**：50.5 里踩中炸弹让这一步白跑的概率约 3%（猜范围最小值只是降低，没有做提前结束的重开）；局中 WASD 不动靠的是 `main._tick_dir`，与 `blocks_input` 无关；50.4 的整轮重来和 51 的重打两条路径没有实测触发过。
- **浏览器步骤**：补完之后在 C3 的工作树里重新导出，1 和 50 号文件 14 项全过。并入开发分支之后在 `c13031c` 上重新导出，在空闲的机器上完整跑了一遍浏览器端到端：114 项全过（约 53 分钟），`client/demo/` 的记录和截图是这一遍的（截图 51 张，其中 40、50、51 号的 10 张是新增的）。新增的 10 张统筹逐张看过：没有黑屏、缺贴图、文字溢出这类硬伤；桌牌和名牌叠在一起、手机上人被情境按钮挡住、桌面窗口 1000 宽时键位提示条压住「停下」，都是 V1 已经记着的；新看到一条：在局中，左下角的键位提示条仍写着「WASD 移动」，记进 V1。

**G1（狼人杀：猎人、狼王在匿名的保密环节里私下开枪，反馈单 FB261107-02）**

- **规则**：除自爆以外的每一批出局，只要板子里还有没亮明的可开枪身份（猎人、狼王），就进保密环节「第 N 天·临终」。出现与否只看公开量（这批有没有人出局、板子里有几个可开枪身份、已经亮明几个），不看出局的是谁、怎么死的；环节的名字、公告、时长都固定（`hunter_timeout_s`，有夜晚时长保护时等满），催 AI 的 @ 名单取全部 AI 座位。可开枪的人私下收到提示（真人私聊裁判，AI 用 `act`），结果和身份在环节结束时一起公布（开枪带走、选择不开枪、超时未开枪）。被毒死的不能开枪也不亮明，所以之后每批出局仍有一次空转的环节；自爆的狼王当场亮明。开枪之后先判胜负，再给被带走的人走遗言、警徽和下一个临终环节。旧存档里排着的 `hunter` 步骤会落到新环节上。
- **框架里的三处小改**：开阶段时可以要求保密阶段的 @ 名单取全部 AI 座位（`nudgeAllAgents`）；动作的来源多了「来自座位网页」；**`get_my_view` 的 `wake_on=any` 改成只认调用者自己看得见的新事件**（以前别人的私有日志也会把它叫醒，等于告诉旁人「有人刚刚私下答了」）。最后这条对所有游戏生效，工具说明和 `docs/TOOLS.md` 已同步。
- **评审**：三个角度（保密、规则、测试）11 条全部核实为真并修了（`c1ca80e`）。保密 2 条：上面说的 any 唤醒；座位网页发言框里提交开枪会误报「群里的人都看得到」（狼人杀没有网页舞台，现在走不到，预防性）。测试 9 条：开枪带走最后一个神职的确定性用例、没有猎人和狼王的板子与改动前逐条相同的日志摘要、托管的座位也等满、含警徽和白痴的链式顺序、毒死之后的批次与自爆、两个都亮明后不再有环节、公开面等价加宽并加了真人猎人对真人村民的整体比较、时长与重启精确到毫秒、端到端里记下有没有走到。规则角度没有发现。复查放行。
- **反向验证（同事实测，变红后改回）**：出现规则改成只看死者身份，8 条红；毒死的不排，6 条红；最短时长改成 0，18 条红；删掉开枪后的胜负判断、把警徽排到临终之后、亮明改成空实现、保密条件改成「有人要行动才保密」，各有对应用例变红；any 唤醒和座位网页两条在没修的源码上红、修后绿。
- **统筹的复核**：实现提交和并入后的最终代码各读了一遍（出现规则、公告、待办、结算、链式、真人文字解析），修复提交的源码改动和公开面等价、any 唤醒两组测试逐行读过；核对了裁判包只改了说明文字，群里被接受的指令裁判不回话，禁言名单跟着引擎每一步给的名单走（临终环节也算保密阶段）。
- **留意**：
  - 端到端第二幕里真人私聊开枪这条路没有被走到（座位随机，跑过的三个种子里出局的猎人、狼王都是 AI），脚本只记一条说明、不做断言；这条路由单测覆盖（真人私聊、群里发、公开面等价、any 唤醒）。
  - 裁判对保密阶段里在群里说话的 AI 的提示语还是「天黑后…禁言到天亮」，放在白天的临终环节里不贴切，只是措辞。
  - 代价（任务书里向主人说明过）：默认 7 人及以上的板子都有猎人，每批出局多 30 秒。
  - any 唤醒现在每次检查要过滤一遍这一局的日志，量很小。
- **上线**：改动已随 Gengetau/bot-game-mcp#45 合进 main（`b196a29`，11-15 07:49），还没有部署。部署照旧，动手前先问主人。

**并入后在开发分支上的检查**：在 `a5f636e`（G1、C3 都并入之后）上：`npm run typecheck`；`npm test` 85 个文件 1750 项；`npm run docs` 无差异；构建和黑盒端到端全过（第二幕里出现了「临终」环节）；小镇一天模拟（种子 1）通过，可复现摘要 `b562461d518ebb44`，和并入 G1 之前相同；故障注入 200 轮、19667 次不变量检查；`client:lint`、`client:unit`；导出。`c13031c` 只动了客户端的 `game.gd`、它的无头单测和说明，引擎没有再动：重跑了 `client:lint`、`client:unit`（游戏功能那一份 50 项）和导出，然后是完整的浏览器端到端 114 项全过（约 53 分钟）。新增代码过了一遍敏感信息检查（密钥样式、服务器地址、QQ 号），没有发现。

**接下来**：Gengetau/bot-game-mcp#45（C3、G1）在 11-15 07:49 合进了 main（`b196a29`，CI 四项全绿），main 已并回开发分支（`58f2265`），G1 的结果已回报给转来反馈单的那个会话；之后的段落走下一个 PR。等用量窗口的这段时间，统筹自己在一个工作树里做 C2b（分支 `c2b`，还没并入，做完要另请人评审）。下一个用量窗口（09:10 之后）先开 G2（剧本杀视图瘦身）和 C6（客户端的 NPC），启动参数已备好；再往后是 C5（信箱）、C7、V1、美术二，然后是形象 L1 到 L3 和 P2、P3。开放测试上线的三个问题（什么时候上线、六个 bot 的密钥怎么交接、匿名公开页面是否继续开着）还在等主人；main 有了 C3、G1 和这一遍完整的浏览器端到端之后，统筹再问一次。部署、改配置、换密钥、重启之前都先问主人。

### 11-15 上午：C2b 并入开发分支，G2、C6 开工

**C2b（统筹自己做，分支 `c2b`，合并提交 `3636fc8`，09:36 推送）**：C2 评审留下、要动 `main.gd` 的五处，说明在 `client/docs/C2b.md`。

1. 谁被画成坐着：只有当前活动的参与者。以前是「这张桌子有活动，站在座位上的人都坐」，用「停下手上的事」退出的人会一直坐着。
2. 自己这一桌的 E 和点击不再过走开拦截：新钩子 `TFeature.pick_stays(kind, pick_id)`，`main` 先算出选中的是什么，再问功能模块拦不拦；点地面、别的桌子、别人照旧被拦。
3. 会话代号 `sess_gen`：进入、离开、重新登录各加一，`main.gd` 里每一处等网络回应的地方回来后都对代号；查「是不是在别处离开了」期间不再去要新的连接票。这是 20.95 偶发红的根因：`/session` 先回、票后回时，一条 WebSocket 会在「已离开」的页面上连上并收到 `hello`。
4. 快速连按第二下并按住：提示满 300 毫秒后放行，不用松手重按（`key_gesture`）。
5. 两条抓不到改坏的断言补强：40.4 先断言「B 出发时最近的座位就是 A 坐着的那个」再看选座；40.6 的倒计时用 MutationObserver 区分整块重画和每秒定时器，要求至少两次只由定时器引起的文字变化。

- 新的浏览器步骤：20.96（扣住 `/session` 和 `/ws-ticket` 两个回应，按「先 /session、后票」放行，稳定造出那个时序）；40.55（进行中在自己这一桌按 E、点桌子不被拦，随后点地照样被拦；用「停下手上的事」退出的人两边都不再画成坐着）。40.7 里断言旧行为（第一下 E 被拦）的一段删掉了。
- 检查：`client:lint`；`client:unit`（activity_feature 96 项、activity_logic 216 项，其余照旧）；在 c2b 的导出上浏览器端到端 `--only=1,20` 19 项、`--only=1,40,50,60` 53 项全过。并入后在开发分支上重跑了 `client:lint`、`client:unit`。
- **收尾（11-15 上午，都已做完）**：
  - 浏览器一侧的反向验证分三组实测（每组改坏几处、导出一次、跑对应号段，做完用 git 还原）。M1、M2 的七处改坏各自红在预期的断言上，没有牵连别的步骤；逐条结果在 `client/docs/C2b.md` 第 7 节。
  - 独立评审（只读，不给结论）：没有必须在并入 main 之前修的问题，提了五条。两条如实记为已知或改了文档的说法（非茶桌物件在「够得着」缓存作废的那一小段会多提示一次；连接被 4403 关掉而人还在时，重连比以前晚一次 `/session` 往返加一次退避）。三条补了测试（提交 `f6bfcc6`、`61fd4c6`）：`pick_stays` 的「两张茶桌」单测、40.55 退出之前的时间余量断言、新的浏览器步骤 20.97。
  - **20.97（换人之后迟到的 `/me`）值得记一笔**：它守的是 `_refresh_me` 回来之后对会话代号的那一处。第一版只看「页面里的自己」和名牌，跑起来是绿的；做反向验证时把那处核对去掉，**它照样绿**。查下来，`self_id` 被套错之后马上被下一份场景快照纠正，那两样留不住。主断言改成功能模块记的身份（`people` 模块调试数据里的 `me`，要等自己的下一份 `/me` 才变回来）之后，同样的改坏只红这一步。另外把扣住请求的时间从约 10 秒压到约 6 秒（页面自己的请求 15 秒超时，上限定在 13 秒，太慢时换一位重来）。教训照旧：新断言不做反向验证，就不知道它守没守住。
  - 检查（开发分支，`61fd4c6`，客户端代码与 `3636fc8` 相同）：`client:lint`；`client:unit`（activity_feature 102 项、activity_logic 216 项，其余照旧）；导出；浏览器端到端 `--only=1,20` 20 项、`--only=1,25,40,50,60` 77 项全过。
  - C2b 动了 `main.gd` 里重连、心跳、接管这些老路，所以原有的老步骤也单独重跑了：30 号文件（`--only=1,30`，11:35 到 11:46）32 项全过；第 6 到 14 步（走近物件做动作、手机触摸、AI 居民导航、进出自家、断线重连、第二个标签页接管、复制标签页、死连接检测、主动离开后不自动重进；`--only=1,6,7,8,9,10,11,12,13,14`，到 11:57）11 项全过。第 2 到 5 步没有在开发分支上单跑：C6 的工作树（基线就是并入 C2b 之后的 `3636fc8`）最后检查里跑过 `--only=1,2,3,4,5`，通过。第 15 步（声音，约 11 分钟）和 C2b 改的地方不相干，这一轮没跑，留给合进 main 之前的完整一遍。原本排的是整跑 1 到 15 步，中途改成只跑上面这几步：浏览器端到端共用一把锁，当时 G2 和 C6 两条工作流的检查都在后面排队。

**G2（剧本杀 `get_my_view` 瘦身，反馈单 FB261108-02）**：工作流 09:12 开工。

**C6（客户端的 NPC：外观、名牌、服务菜单）**：工作流 09:38 开工，基线是并入 C2b 之后的 `3636fc8`。它和 C2b 都动 `main.gd` 的点选和 E 键，所以等 C2b 先并入；启动时补了一条说明，要它照 C2b 的写法对会话代号、把 NPC 接进同一处点选判定。

这个五小时用量窗口（09:10 到 14:10）的两条工作流就是这两条；C5（信箱）等 14:10 之后。

### 11-15 下午：两条工作流被用量额度打断，14:28 接续

12:40 前后用量额度到顶（比预计早一个半小时：两条工作流加上统筹自己跑的几遍浏览器检查，一个窗口装不下），两条工作流都停在半路，工作树里的东西都在：

- **G2**：实现已提交（工作树分支上的 `5ac2c26`，18 个文件）。三个角度的评审提了 12 条，核实为真 9 条（中等 3 条：玩家视图里地点个数没有上限、取段「纯读」的测试抓不住多余的 touch、任务书要求的三处测试没写；其余是文档与实现不一致、没有上限的几个公开字段、一个永远为假的钩子参数）。「可见范围」这个角度没有发现问题，统筹自己也读了一遍，结论相同。修复做到一半（改动没提交）时被打断。
- **C6**：实现的 8 个提交都在工作树分支上（NPC 并进角色表、外观、服务菜单、名牌、单测、80 号步骤文件、说明、验收截图），最后一轮回归跑到一半。已经跑过的：导出、无头单测、lint、80 号段、第 1 到 5 步、20 号、30 号、60 号文件通过；**25.2 一次红一次绿，40.1 红**，原因都是 E 键选「最近的」时选中了 NPC（闲逛者路过书架；掌柜比茶桌近）。

14:10 额度重置，主人说「请再试一次」，14:28 接续（都带着写好的接手说明，不从头重做）：

- G2：新开一条只有「修复 → 独立复查」两步的小工作流，接手工作树里的半成品。除了 9 条评审意见，统筹加了三件事：公开段 `cast`（人物公开介绍被截断后能用同一个办法取回全文）、人物介绍按总量决定截不截（普通剧本不截，超大的才每人截短）、DM 视图里只提 lookup 的句子改成指向取段。
- C6：同一个分段工作流用「接手已有工作树」的方式重跑（接手 → 三个角度评审 → 修复 → 复查）。统筹为那两处红定了两件事，一并交给接手的同事：
  - **D1（产品规则）**：E 键选物件时，物件的远近取「到物件中心」和「到它每个使用站位」里最近的一个。站在书架的站位上按 E，选中的应该是书架，而不是两米外正在看书的闲逛者。抽成纯函数加单测，80 号文件加一步并做反向验证。
  - **D2（端到端的确定性）**：客户端加一个只在 `?debug=1` 下才认的开关，打开时不把快照里的 NPC 并进角色表（等于 C6 之前的样子）。端到端的公共页面工厂默认打开它，80 号文件（以及以后要 NPC 的步骤）自己关掉。旧步骤写的时候镇上没有 NPC，不该被路过的闲逛者搅乱；NPC 在场时的行为由 80 号文件和之后的整条试玩（C7b）来守。服务器不动。
  - 40.1 的站位：有了 D2 就不用挪，旧步骤文件保持不动。

这个窗口（14:10 到 19:10）先把这两条收完并入；C5（信箱）和 V1（观感收尾）等 C6 并入之后再开，视额度可能落到 19:10 之后。

### 11-15 傍晚：G2、C6 并入开发分支；main `b196a29` 上线，开放测试的配置启用

**G2（剧本杀 `get_my_view` 瘦身，反馈单 FB261108-02）并入开发分支**：合并提交 `65a6d8d`（15:45），之后补的公开段 `shared` 是 `991ab51`（16:22），都已推送。还没有进 main，没有部署。

- 做法：AI 座位（AI DM 和 AI 玩家）的默认视图改成带预算的摘要，加一个目录 `you.sections`（每段的名字、字数、页数），被截断的地方写明用哪个段取全文；全文用 `get_my_view` 的 `section`（可带 `page`）取。取段是纯读：不推进游戏、不动新事件游标、不等待、不 touch。DM 的 `lookup` 仍可用，是取段的别名。`new_events` 里重复的大段文字（自己的剧本、幕、线索卡，开局已经发过一次）换成一行指引，条数和 `seq` 不变。各字段的上限和段的清单在 `docs/JUBENSHA.md` 第六节，常量在 `games/jubensha/view-limits.ts`。
- 可见范围没有变：玩家取不到别人的剧本、没解锁的幕、DM 的手册和真相、别人没公开的线索；拒绝是同一句话，从拒绝文字、字数、页数、目录里看不出某一段存不存在。真人座位的网页视图、`get_game_log`、发件箱、公开视图本身都有拿改动之前的代码生成的基线钉着。
- 接手修复（14:28 的小工作流，「修复 → 独立复查」）：评审核实的 9 条都修了，每条有一条会因它而红的测试，反向验证共 14 项（改坏、看它红、还原）。接手时测试有 8 项红，三个原因：工作树里第二份基线是坏的（换成在改动之前的检出里重新生成的那份，复查时又重新生成了一遍，逐字节相同）；洪水档和 12 座位档的预算超了一点（调了几个常量：身上的线索卡最多列 6 张、公开地点 12 个、结束后的真相 600 字、公开问卷去掉选项后还超就只留题号和分值）；三处测试写法有误。
- 统筹加的三件事也做了：公开段 `cast`（人物公开介绍被截断后用同一个办法取回全文，内容和公开视图同源）；人物介绍按总量决定截不截（全体合计不超过 2400 字时原样给出，超过才每人截到 150 字）；DM 视图里问卷一栏的提示指向取段。
- 并入时统筹又补了一个公开段 `shared`（`991ab51`）：默认视图里已公开的线索只列最新 6 条，而且每条、累计都有字数上限，较早的和被截短的原先只能去 `get_game_log` 里翻。现在 DM 和玩家都能用 `section:"shared"` 取全部已公开线索的全文（按公开的先后，带线索号、标题、谁公开的、图片说明），内容只来自公开视图本来就有的东西，没公开过线索时没有这一段。3 条新测试。
- 检查（开发分支 `991ab51`）：`npm run typecheck`；`npm test` 86 个文件 1809 项全过；`npm run docs` 之后没有差异；`npm run build && npm run e2e` 通过。
- 已知没做的：`todo.prompt` 和 `hint` 这两个通用层字段不在预算里（答问卷阶段 `todo.prompt` 带一份问卷全文，是答题必需），文档里写明了。`npm run simulate -- jubensha` 要带 `--scripts`、`--options script=…` 和 `--players 4` 才跑得起来，没有改命令行。
- 回报：原先转单的那个会话已经不在线，发给了小屋那边的另一个会话。

**上线（11-15 16:35 JST）**：主人下午经另一个会话批准（原话「1，2一起」，没指定时间，准备好就做；动手前备份小镇数据库、确认没有进行中的对局、停起只用服务管理器），并交代了小屋那边密钥的交接办法：6 个 bot 的密钥文件是只读挂进各自容器的，接入端每次调用都重新读，所以要原地改写（同一个 inode，不能删了重建），bot 不用重启。

- 做了什么：线上从 `da7a623` 换到 main `b196a29`（#43 + #45）；同一次重启里，配置加上小镇准入名单（10 个身份：小屋 6 个加 4 个外来 bot，按已有的密钥身份放行，没有新签密钥）和「真人登录票据只有管理员能签」，小屋 6 个 bot 写在配置里的密钥换成新的，对应的 6 个密钥文件原地改写。管理员密钥、运行时发放给外来 bot 的密钥没有动。小镇数据库 v5 升到 v6（多一张 NPC 状态表）。
- 结果：引擎中断约 5 秒，全程 19 秒，没有触发回滚。
- 准备：两份脚本（一份只管密钥和配置，一份管整个切换）先在本机沙盒里演练，沙盒用假密钥、和线上一样的目录布局、真的两版引擎。演练过的路：有对局时拒绝切换；只做前置检查；切换到一半失败时自动回滚（配置和密钥文件逐字节还原、inode 不变、旧引擎认恢复后的密钥、升级过的数据库留在一边）；成功路径三遍；上线之后人工回滚的步骤一遍。
  - 密钥全程只在脚本进程里处理：只打印身份号、名字、文件名和状态码，没有任何密钥进过对话、日志或这个仓库。
  - 密钥文件用「打开已有文件、写等长内容、截断、落盘」的办法原地改写，写前写后都核对 inode、权限和内容；配置先写成临时文件，过一遍新引擎自己的配置校验，再整份换上去。
  - 切换脚本放在用户级服务管理器里跑，编程工具服务就算中途重启也打断不了它。
- 上线前在服务器上做的只读检查：脚本的校验值和本地演练用的一致；密钥核对（配置里的 6 个身份和 6 个密钥文件一一对应、都没有硬链接；裁判读的就是这 6 个文件；新引擎认换过之后的配置）；前置检查直接跑一遍、放进服务管理器里再跑一遍；拿线上数据库的只读快照，用新引擎的代码打开并跑启动恢复（v6、完整性检查通过、外键没有问题、居民数没变、两名 NPC 的行补上了、状态是运行中、日志没有报错；线上的库没有被写）。
- 这一轮自己发现并改掉的四处：切换脚本没有把根目录传给密钥脚本（沙盒里第一次跑就失败在这里）；拿裁判日志里的字样当回滚依据不可靠（「401」可能匹配到不相干的文字），改成只提醒，密钥是否生效由逐个登录来验；日志检查原先用「一匹配就退出」的写法，开着管道失败检查时可能把「有」误判成「没有」而白白回滚，改成读完再数；引擎在启动恢复失败时会先记失败、紧接着照样记「已就绪」，所以看到「已就绪」之后再查一遍失败的那句。
- 上线后验证：两个服务在运行、没有重启过；健康检查、小镇公开接口、小镇页面、三维客户端和它的 wasm 都是 200；引擎日志有「栖灯镇准入名单已启用：10 个身份可以经 MCP 进镇」「栖灯镇的真人登录票据只有管理员能签」「栖灯镇已就绪」，没有报错；6 个身份用新密钥各登录了一次，身份号对得上，旧密钥都被拒（401），管理员密钥照常；6 个密钥文件的 inode、权限、大小都没变；裁判主账号和 5 个嗓子账号都连上了引擎和 OneBot；外来 bot 的会话几秒内接回；小镇数据库是 v6，居民 1 位。
- **没有验证的**：小屋 6 个 bot 的接入端用新密钥调用成功（引擎不记被拒的请求，只能看有没有它们的新会话；切换后几秒内有不属于裁判和验证脚本的小屋身份新会话，像是已经读到新密钥；已请小屋那边的会话确认）；在群里发一条裁判指令看有没有回应；准入名单对 4 个外来 bot 的实际效果（等它们进镇）。
- 回滚：切换那一刻的备份（存档、小镇数据库、配置、旧密钥文件）留在服务器上，步骤写在服务器的部署说明里，沙盒里演练过。旧代码打不开 v6 的数据库，所以回滚要连小镇数据库一起换回切换那一刻的快照，之后镇上发生的事会丢。备份里有旧密钥（已失效），确认稳定之后要不要删由主人定。
- 匿名公开页面保持现状（主人还在定）。
- 还要主人做的：把 `docs/TOWN-BOTS.md` 发给 4 个外来 bot 的主人。
- 服务器上的路径、端口、身份号这些细节照旧不写进这个仓库，记在服务器的部署说明里。

**音乐**：主人经另一个会话说「音乐候选可以」。之前发给主人试听的候选（白天三首、夜晚三首）就此定下，不用再换。

**C6（NPC 外观、名牌、服务菜单）并入开发分支**：合并提交 `8d05c5b`（17:03），收尾 `72d3cc5`，都已推送。还没有进 main，没有部署。说明在 `client/docs/C6.md`。

- 做了什么：NPC 并进客户端的角色表（`kind` 是 `npc`，来自场景快照里单独的 `npcs` 字段），位置和居民一样只按服务器给的折线插值；两套外观（掌柜、闲逛者，同一个 CC0 底模由仓库里的脚本改色，围裙、木牌、软帽是程序生成的配件）；名牌是奶油色小木牌，由功能模块的 `tags()` 钩子追加，和居民名牌重叠时让位；点 NPC 或对着它按 E 出服务菜单（盖在画面上的浮层卡）：问话（`ask_npc`）、买茶叶（`buy`，断网重试沿用同一个请求号）、限流倒计时、太远时「走过去」；居民卡和 NPC 菜单同一时刻只留一张（`ctx.card_claim` / `card_release`、`on_card_yield()`）。新步骤文件 `80-npc.mjs`（17 项），纯逻辑有无头单测（`npc_logic`、`npc_feature`、`pick_logic`、`scene_logic` 四个文件）。
- 统筹定的两件（14:28 接手时加的）：D1，E 键选最近的东西时，物件的远近取「到中心」和「到每个使用站位」的最小值（否则站在书架的站位上、旁边有个 NPC 时，E 会选中 NPC）；D2，一个只在 `?debug=1` 下生效的「隐藏 NPC」开关，端到端的页面默认不画 NPC（旧步骤的站位和「附近没有别人」的断言不用逐个改），80 号文件显式打开（`h.pair({ npcs: true })`）。不带 `?debug=1` 的页面无视这个开关。
- 评审（生命周期与钩子、手机键盘与观感、隐私与端到端三个角度，每条由另一位核实）：8 条里核实为真 5 条，都修了：NPC 的头不再进「遮挡淡出」的名单（否则掌柜站在茶馆里，茶馆屋顶对所有人永远隐藏）；「走过去」不会卡在「正在走」；手机上聊天抽屉打开时菜单不再压住底栏；手机上的加、减、买改成真触摸点并先做命中测试；84.2 的负向断言加了屏障。修复的同事另外把 85 号步骤里「出现走开提示」的判断从比条数改成比文字（提示条最多留三条，满了以后条数不变）。独立复查通过。
- 修复后在工作树里跑过的回归：`client:lint`、`client:unit`、`client:export`，浏览器步骤 `1,80`（17 项）、`1,2,3,4,5`（6 项）、`1,6` 到 `14`（11 项）、`1,20,25`（26 项）、`1,30`（32 项）、`1,40`（14 项）、`1,50,60`（41 项），全过。15 号声音步骤和完整一遍没有跑。
- 并入时统筹自己核对和补的：通读了 `main.gd`、`npc.gd`、公共接口和端到端底座的改动；新增的两张贴图是 CC0 底模的改色，台账已记；合并后在主目录重跑 `client:lint`、`client:unit`（11 个文件）、`client:export`、`--only=1,80`（17 项）、`typecheck`、`docs`（无差异），都过。收尾提交 `72d3cc5` 里有三件：
  - `client/tools/unit.sh`：合并带来新的 `class_name` 时，Godot 的类名缓存还是旧的，用到新类的脚本编译不过，单测整片失败（主目录里第一遍就撞到）。现在每次先比脚本里声明的类名和缓存里登记的，对不上就重新导入一遍。做过反向验证（从缓存里删一条，脚本自己发现并重新导入）。
  - `scripts/client-e2e.mjs`：`--only` 的数字改成选中「n 不大于它的最后一个文件」（且在 n 到 n+10 之内）。90 到 98 号段里会有三个文件（C7a 90、C7b 93、V1 95），原先 `--only=93` 会连 90 号文件一起跑。
  - 步骤 86 手机上真触摸点「买」之前「硬币不够就跳过」改成了前提断言。
- 留下的（都记进了后面几段的任务书）：「走过去」被服务器拒绝时按钮要等到上限（8 秒加每米 1.5 秒）才放开；手机抽屉打开且视口很矮（360x640）时菜单的最小高度兜底可能压到底栏，没在浏览器里量过；NPC 站在没人的楼里时被屋顶挡住，名牌却浮在屋顶上（归「美术二」）；NPC 的头不掀屋顶这一条只有单测、浏览器里没有断言；真机（iOS Safari、安卓 Chrome、微信内置浏览器）没看过。
- 并入后补跑：15 号声音步骤在合并后的代码上通过（11-15 17:31，`--only=1,15` 3 项，全程没有控制台错误）。完整一遍在并入 C6 之后还没有跑。
- 原定的下一步：V1（观感收尾）、C5（信箱），C7a 排在 V1 之后，C7b 排在 C7a 和 C5 之后；合进 main 之前要整跑一遍浏览器端到端。

**11-15 18:38 主人叫停**（原话大意：先停一下，要改后续开发方向，同时把开发环境连到主人的电脑上）。停下时做了这些：

- V1 工作流（`wf_95d4fe40-1f0`，17:20 开工）在实现阶段被停掉，没有留下进程，锁是空的。它的工作树 `.claude/worktrees/wf_95d4fe40-1f0-1`（分支 `worktree-wf_95d4fe40-1f0-1`）里有三笔本地提交：`66013df`（镜头给面板让位、标签避让、键位提示条、按钮与小处的实现和单测）、`1c08f3b`（镜头冻结测试钩子、95 到 97 号步骤、手机点按区与矮横屏面板）、`7ec91da`（暂停时的快照：95 到 97 号步骤还在调）。相对开发分支 `d6cab2a` 是 26 个文件、加 2095 行减 49 行。整套检查没有跑完、三个角度的评审没有做，不能直接并入。18:47 前后经主人同意（「先推吧」）把这三笔连同交接材料推到了暂存分支 `claude/loving-ride-s01h0g-v1-wip`（`5740199`），开了草稿 Gengetau/bot-game-mcp#47（基线是开发分支，标明勿合并）。
- 要接着做 V1：用同一个工作流脚本的接手方式（参数里给 `worktree`、`state`、`resumeNotes`），接手的人先核对源码有没有停在反向验证「故意改坏」的状态（停的时候同事在跑 `--only=96` 出截图，不是在做反向验证）。
- C5（信箱）和 P2 现状调查都没有开。V1 和 C5 的任务书与参数、C7a 和 C7b 的任务书草稿、分段工作流脚本、P2 调查的脚本都在暂存分支的 `handoff/` 目录里（不在开发分支上）。
- 主人想把开发环境连到自己的电脑：从云端会话连不上（电脑上的文件夹没有提供给云端会话），主人打算在电脑上开新对话接着做。新对话先读 `CLAUDE.md` 和本文件开头。
- 定时的巡查提醒已取消。草稿 Gengetau/bot-game-mcp#46 停在 `8989860` 加这一笔记录，CI 是绿的，继续订阅着。
- 新方向定下来之前不自行开工。

### 长期约定（主人定的，后面一直适用）

- **合并**：PR 的 CI 绿了、自己的评审也过了，就自己合并，不用再问。**部署到服务器仍然每次先问。**
- **美术方向**：《牧场物语：重聚矿石镇》的生活感 + 《织梦岛》重制版的微缩场景感。约三头身；木结构、瓦顶、暖帘；米白、木棕、灰蓝屋顶、柔和绿，少量暖橙灯光；材质简洁柔和；固定斜俯视；白天要好看，傍晚点灯是特色。保持三维，不做 HD-2D。目标是「让人愿意在里面闲逛、坐下、聊天」。
- **素材许可**：只有 CC0 的素材能进这个（公开）仓库。不允许再分发的素材（YumeForge、Quaternius 的 QAL 包等）只放主人的私人云盘文件夹「栖灯镇素材」和 git 忽略的 `client/town/art_private/`。用到的每个包都记进 `client/ASSETS.md`（地址、版本、日期、许可、sha256）。
- **浏览器端到端**（`npm run client:e2e`）对机器负载敏感：同一时间只能有一个在跑，集成后在空闲机器上整跑。

### 集成顺序与结果

1. 键盘方向输入（本分支）→ 2. 聊天服务端（`6699f04`）→ 3. 街景美术（`657aca2`）→ 4. 音频（`4520e0c`）。冲突都是两边各加一块，两边都保留；`hello` 帧同时带 `dirConn` 和 `townChat`；`/config` 的时区同时给昼夜和音频。
- 合并聊天后：typecheck、`npm test`（74 个文件 1516 项）、`npm run docs`（无差异）、`npm run build && npm run e2e`、`world:simulate`（digest `3bd4623be2bd879f`）、`world:recovery` 全部通过。
- 合并音频后：typecheck、`npm test`（74 / 1516）通过；`npm run client:export` 成功，`index.pck` 1,784,336 字节（gzip 1,682,346，brotli 1,626,409），`index.wasm` brotli 6,902,599。
- 浏览器端到端：
  - 合并街景后整跑：15 项里只有步骤 5 失败。原因是测试的落点 (32, 29) 正好在广场落脚点 (32, 30.25) 上另一位居民的身后，点上去点到了人，变成「走到 ta 身边」。测试改成先挑不被挡的落点（`clearSpot`），已通过。**顺带的体验问题**：居民的点选盒是 1 × 1.9 × 1 米，比模型大，会挡住身后约 2.3 米的地面，后面收紧到模型轮廓。
  - 合并音频后：步骤 4.5（键盘走路）两次失败，表现为页面主循环卡住半秒以上（方向帧断档、镜头落后角色约 9 米）。合并音频前同一步通过。根因在查，见下一节更新。
- CI：Node 24 上 `test/world/privacy.test.ts` 偶发失败，`left 事件 泄露了「to」`。原因是裸查子串 `to` 被随机编号误伤，改成查字段名 `"to"`（`5fdfdd4`）。这是 P0 就有的测试问题，和本批功能无关。

### P1 剩余工作的分段计划（2026-11-13 定，做完一段改一段的状态）

依据：对三维客户端、聊天、信件与社交、小游戏、NPC、互动与空间六个方向的只读调查，加一轮挑漏。目标是设计文档 16 章 P1 和 17 章「第一条必须通过的试玩」能走通。

| 段 | 内容 | 依赖 | 状态 |
|---|---|---|---|
| A1 | 服务端：人与人互动（问爱好、邀请、报价、成交、当面还东西）改按距离，`personReach` 3 米；`here.chat` 改按受众表 | 无 | 已并入开发分支（11-13） |
| A2 | 服务端：地图 `town-p1.0`（游戏桌变成座位物件、NPC 站位锚点）；小游戏凑桌 / 加入要走到桌边，一桌一局 | 无 | 已并入开发分支（11-13） |
| F1 | 合并前评审的 13 条修复（昼夜钟点、客户端小毛病、Godot 许可入口、文档数字、手机顶栏） | 无 | 已并入开发分支（11-13） |
| C1a | 客户端：面板骨架（功能各自成文件、端到端按步骤拆文件）+ 附近聊天与输入框 + 手机输入；规格经三份方案评比加一轮挑漏定稿 | 卡顿修复（已完成） | 已并入开发分支（11-13，`3613024`） |
| C1b | 客户端：全镇公屏（游标续读、resync、去重）+ 头顶气泡 + 静音 | C1a | 已并入开发分支（11-14，`c63271c`） |
| C2 | 客户端：共同活动（发起等人、加入、开始、离开），茶馆同桌喝茶、书架读书 | C1a、S0 | 已并入开发分支（11-14 晚，`ef39572`）；要动 `main.gd` 的几处收尾另立 C2b |
| C2b | 客户端：C2 留下、要动 `main.gd` 的收尾（退出的人仍被画成坐着；桌边按 E、点自己的桌第一下被走开拦截误伤；已离开状态下仍连上 WebSocket；快速连按后按住一直被拦；两条断言补强） | C2、C3 | 已并入开发分支（11-15 09:36，`3636fc8`），说明在 `client/docs/C2b.md`；浏览器反向验证、独立评审、评审补的三处测试都已做完（`61fd4c6`） |
| C3 | 客户端：走到游戏桌入座，玩一局数字炸弹，结束后继续走 | A2、C1a、S0 | 已进 main（11-15，Gengetau/bot-game-mcp#45，`b196a29`）：评审 13 条已修，统筹另补三处；留给 V1 的两条版式见「11-15 清晨」一节 |
| C4 | 客户端：点人出居民卡、当面邀请、会馆门牌、受邀入户与无权入户的提示 | A1、C1a | 已并入开发分支（11-14，`b1c3b55`） |
| C5 | 客户端：信箱（收件、已发、回家读信、写信附邀请） | C1a | 任务书和工作流参数已备好（号段 70）；11-15 18:38 主人叫停，暂不开工 |
| N1a | 服务端：NPC 作为 `world_actors` 里 `kind='npc'` 的行；`space.ts` 按类型分流；`npc_step` 日程；场景快照（单独的 `npcs` 字段，不混进 `actors`）；不变量扩展 | A2 | 已并入开发分支（11-13，`7984a2f`） |
| N1b | 服务端：NPC 固定台词、茶馆掌柜卖茶、`here.npcs`、MCP 与提示词 | N1a、A1 | 已并入开发分支（11-15 凌晨，`5b5526c`，和 O1 一起经衔接分支并入） |
| C6 | 客户端：NPC 外观、名牌、服务菜单 | N1b、C2b | 已并入开发分支（11-15 17:03，`8d05c5b`；收尾 `72d3cc5`），说明在 `client/docs/C6.md`，经过见「11-15 傍晚」一节 |
| C7a | 客户端：手机「互动」按钮、连接异常的分类提示、「离开小镇」入口（原 C7 的前三件；号段 90 到 92） | V1（都要动顶栏和底栏，不能并行） | 任务书草稿已写（11-15 中午），未开始 |
| C7b | 把设计文档「第一条必须通过的试玩」做成一条连续的端到端并留验收记录（原 C7 的第四件；号段 93、94） | C7a、C5 | 任务书草稿已写（11-15 傍晚），未开始 |
| V1 | 客户端观感收尾（11-14 截图检查的发现）：手机抽屉开着时镜头让位，让自己的角色落在抽屉和按钮上方；键位提示条不压按钮；名牌与门口标签、地点大字的避让和贴边；聊天列表顶部、手机公屏版面、半透明按钮对比度、气泡折行等小处 | C2、C3 并入之后 | **暂停**（11-15 18:38 主人叫停，要调整后续方向）：17:20 开工的工作流 `wf_95d4fe40-1f0` 做到实现阶段被停；实现、单测、95 到 97 号步骤初稿在暂存分支 `claude/loving-ride-s01h0g-v1-wip`（草稿 Gengetau/bot-game-mcp#47，勿合并；V1 的最后一笔是 `7ec91da`），整套检查没跑完、没评审，不能直接并入；要接着做就照那条分支 `handoff/README.md` 的办法接手。C3 评审留下两条：横屏矮屏开着侧栏时游戏面板可能压住提示条；更矮的横屏面板内部有滚动条。11-15 看新截图时又记一条：在一局小游戏里，左下角的键位提示条仍写「WASD 移动」 |
| 美术二 | 居民表情和服装（现在像一队士兵）、广场加花坛等（要再换一次地图版本）、点选盒收紧到模型轮廓；11-14 截图检查补的三件：地图之外的远景（现在是一条很亮的黄绿色）、自家屋内的背景与取景、傍晚屋顶和广场的颜色 | C1a 之后 | 未开始 |
| L1、L2、L3 | 形象：自己捏形象（身体和各部位颜色），上传参考图由模型给出捏形象的建议。11-14 主人提出，评估和分段见下面「P1 之后的新需求」 | P1 收尾之后 | 已评估，未开始 |
| G1 | 引擎（公共对局，不是小镇）：狼人杀猎人和狼王都私下开枪，选完之前身份不公开（反馈单 FB261107-02，见上面「引擎反馈单」） | 无 | 已进 main（11-15，Gengetau/bot-game-mcp#45，`b196a29`），11-15 16:35 已上线 |
| G2 | 引擎（公共对局，不是小镇）：剧本杀 `get_my_view` 瘦身，摘要加目录，详情按需取（反馈单 FB261108-02） | 无 | 已并入开发分支（11-15 15:45，`65a6d8d`；公开段 `shared` 是 `991ab51`），还没有进 main、没有部署，见「11-15 傍晚」一节 |
| S1 | 服务端：多人同时进镇时出生点错开；世界模拟里当面互动之前先走近 | N1a | 已并入开发分支（11-15 04:33，`a1d6d4b`） |
| T1 | 服务端：小镇准入名单（配置里列出能进镇的 bot 身份，名单外一律被拒）和「真人登录票据只有管理员能签」的开关；开放测试用，见上面「开放测试」 | 无 | 已并入开发分支（11-15 凌晨，`5b5526c`，随 O1） |
| T2 | 服务端：附近聊天对 AI 听众的叫醒额度（照公屏提及那套；额度用完的话攒着，恢复后补叫一次），防止几个 bot 站在一起互相叫醒 | 无 | 已并入开发分支（11-15 凌晨，`5b5526c`，随 O1） |

**A1 并入时的记录（11-13）**：`world/reach.ts` 的 `personReach` / `requirePersonReach`；「有效在场、不在小游戏里、现算位置」和附近聊天共用 `hearing.ts` 的 `interactivePos`，只有这一个定义。同一实例但太远是 `too_far`，错误体**顶层**带 `navigateTo`（对方居民编号，原样给 `navigate {approach}`）；其余一律 `not_here`，响应一字不差。报价只在任一方进出私宅、离线、进小游戏时自动撤销，跨区域边界不撤。`here.chat` 只按受众表加 30 分钟窗，唯一例外是私宅里说的话只在同屋的现场视图出现（隐私测试要求）。三个角度评审共 3 条低级别问题（文档把 `navigateTo` 写成 `data.navigateTo`；模拟不变量没覆盖当面归还），都已修。检查：75 个文件 1535 个测试、黑盒端到端、一天模拟（摘要 `37b2aec959aa5b5d`）、故障注入全过。客户端后续接法：当面动作失败且 `reason == 'too_far'` 时调用 `_do_navigate({'approach': navigateTo}, 对方名字)`。

**A2 并入时的记录（11-13）**：地图 `town-p1.0`；游戏馆两张桌是可交互物件 `arcade:table1` / `arcade:table2`（`game_table`，占地 2x2，够得着 2 米），新增五个只作标记的站位锚点（茶馆柜台内外、广场两张长椅、书屋书架前）。`propose_game` / `join_game` 必须带 `objectId` 并站在桌边，一桌同时只有一局（部分唯一索引），开局时再核一遍成员都在桌边（不在的记 `dropped`）；数字炸弹和骰子只能在游戏馆开。数据库升到 v5（`table_id`）；`test/world/schema-rewind.ts` 每加一次迁移要多垫一层，下一个是 v6。第一轮评审有两位不到一分钟就交了空结果，作废重跑；重跑查出 8 条、确认 6 条，都已修（其中两条是模拟里新加的不变量 `table_exclusive`、`table_start_members` 实际没被走到，补了覆盖断言，只在种子 1 上验证过）。客户端 `world.gd` 已补 `game_table` 的画法（桌子、两张凳子、可点选），点桌子现在是「走过去」，入座界面在 C3。

**F1 并入时的记录（11-13）**：光照钟点和音频同源（`bridge.host.worldHour(时区, 服务器时间)`，每秒最多刷新一次，对时完成前不算）；`world.gd` 换图时释放烘焙网格；物件模型高度表 `INTERACTABLE_MODEL_H` 同时给模型和点选盒用；音频先套用保存的音量再放进入音、取音乐 30 秒超时；`client/tools/gen_licenses.gd` 在导出时生成 `licenses.txt`，外壳页有「开源许可」入口；手机顶栏样式；删掉了不再用的 Kenney Mini Characters 文件。端到端在步骤 1、7、15 加了断言。

**三段并到一起之后（11-13）**：A1 的三条当面互动测试是在广场上凑小游戏，和 A2 的「只能在游戏馆的桌边开」撞了，CI 在 `1378eef` 上红（`wrong_venue`）；改成先走到 `arcade:table1` 再开，断言不变。合并后的检查：类型检查、`npm test` 76 个文件 1554 个测试、文档生成无差异、黑盒端到端、一天模拟（摘要 `b7f47c330e78fab4`）、故障注入（15814 次不变量检查）、客户端导出都过。

**浏览器端到端步骤 15「走远后听不到喷泉」（11-13）**：三段并到一起后的完整一遍只红了这一处（`fountainDist` 停在 22.0，门槛是「大于 22」）。原因在测试自己：它固定点四下地面就当作走远了，但屏幕外的点 `clickWorld` 会往自己这边缩，角色从来没走到过预定的 (58, 28)（那里离喷泉 26.3 米）；之前五次通过的记录是 22.1、22.2、22.3、22.3、23.1 米，一直压在门槛上，这次差了几十厘米。和三段的改动无关。改法：用已有的 `walkTo`（按服务器位置确认到了再走下一段）走到花园东北角 (59, 25)，约 27 米，门槛提到 25 米；断言比原来严。教训：端到端里「点几下就算到了」不可靠，要走到某处一律用 `walkTo`，并且让断言离门槛留出余量。带日志的复现证实了这一点：旧逻辑四跳的实际落点是 (27.8, 25.4)、(36.5, 26.1)、(45.2, 27.0)、(54.2, 27.7)，每一跳都被缩回，终点离喷泉 22.5 米。

**并到一起之后的评审（11-13）**：三个角度（服务端接缝、客户端游戏桌、统筹自己改的两处测试）各带一位专门挑错的复核，确认 2 条、驳回 1 条，都是低级别。已修：居民提示词里把错误码写成了不存在的 `TOO_FAR`（实际是 `reason: too_far`，`navigateTo` 是桌子编号）；客户端 `_is_near` 只看 `here.objects`，而游戏桌的够得着在 `here.tables` 里，站在桌边再点桌子还会重发导航、按 E 也是走过去。驳回的一条留作以后可补：一天模拟里问爱好、邀请、报价不会先走近对方，当面互动的不变量只在成功时核对、没有覆盖断言（引擎单测 `person-reach.test.ts` 已直接覆盖 `too_far` 与 `navigateTo`）。游戏桌现在点了只有「走过去」，入座界面在 C3。

**合并前最后一遍（11-13，`85cac6a` 的导出）**：类型检查、接入端与小镇 MCP 的测试（9 个文件 127 项）、文档生成无差异、客户端重新导出、完整浏览器端到端 16 步加全程检查全过；步骤 15 走到离喷泉 26.6 米，增益 0。验收截图和 `client/demo/results.json` 是这一遍的。

**用量限额中断（11-13 早上）**：后台同事的五小时用量限额在约 06:40（东京时间）用尽，A1、A2、F1、C1a 四段同时被打断；工作树里的改动都在，08:00 重置后用工作流的「接手模式」续做（参数里给 `worktree`、`state`、`resumeNotes`，只重跑评审时给 `impl`）。教训：四段同时跑约三小时就耗尽限额，之后同时在跑的重活控制在两到三段；评审不到一分钟就交空结果的不可信，工作流已改成要求评审列出实际读过的文件（`covered`）。接手时先确认源码没有停在反向验证「故意改坏」的状态，导出目录一律重新导出。

**客户端后面五段的任务书与开工顺序（11-13 下午定）**：对着真实代码（骨架分支、服务端）给 C1b、C2、C3、C4、C5 各起草了一份任务书，再由一位同事把五份放在一起对冲突、另一位拿设计文档第 17 章逐步核对试玩能否走通。任务书在会话临时目录（`seg-<段>-args.draft.json`），容器回收就没了，下面是要留住的结论。
- 顺序：C1a 并入 → 一个小的「骨架与服务端补丁」段 S0 → 第一波 C1b、C4（不依赖 S0，可与 S0 同时做）→ 第二波 C2、C3、C5（要 S0）→ N1b、C6 → C7。同时在跑的不超过三段。
- S0 的内容（都是冻结文件或服务端的小改动，集中做一次，免得各段各自绕）：`dock.css` 页签条要放得下五六个页签（收紧内边距，放不下时可横向滑）；`client-e2e.mjs` 起引擎时能带 `town.params`（信件投递延迟、活动大厅超时等缩短）；`main.gd` 的 `_do_interact`（E 键）先问 `features.on_pick`，让 E 对人、游戏桌、已有活动的物件有效；服务端 `InteractionView` 加 `startedAt`、`/config` 的 `limits` 加 `personReach`、活动时长加一个只给测试用的缩放参数（现在喝茶 600 秒写死在 `content.ts`，端到端没法等）。
- 各段之间的约定：`on_pick` 按数据分工（`here.objects` 归 C2、`here.tables` 归 C3、点人归 C4），已经站在位置上就返回 true 吞掉；`blocks_input` 只有 C2（活动中走开前提示一次）和 C3（对局中）实现，互相在对方状态下让开；`actions` 钩子里各段只删改自己物件的条目；启动按钮的总角标是各模块上报的未读数之和（附近未读、公屏未读但静音后不计、未处理的新请柬、信箱未读；11-13 开工前改定：镇上人少时看得到「有人在说话」更能把人引进聊天，嫌吵可以静音）；`client/demo/results.json` 和 `PROGRESS.md` 只由统筹的人在并入后提交；端到端里用 API 代走只走短路（长路会超过 10 秒租约），`allowFailure` 只声明页面自己发出的失败；步骤号段 30–39、40–49、50–59、60–69、70–79 不重叠。
- 拍板的取舍：屏蔽某个人、`mentionsYou` 服务端字段、收回邀请的界面、删信、居民卡上的「写信」按钮都不在 P1；公屏静音写服务端的 `muteTownChat`（不计未读、仍可翻看和发言）；公屏消息上的「走过去」按钮放 C1b；信箱未读按服务端口径（回家拆信前一直挂着，文字说明清楚）；信里附的邀请在 C5 只显示，入户归 C4；对局中保留聊天入口、触屏用屏幕小键盘。
- 没人认领、已分派的事：多人同时进入叠在同一个出生点（服务端 `space.ts`，等 N1a 并入后做）；首次进入的一次性提示、手机「互动」按钮（走各段的 `on_pick`）、「离开小镇」入口、页签与动作按钮的数量取舍、带真实 AI 和第三个页面的整条试玩、外部视角（AI、匿名）读不到访客路线和屋内情况的端到端、给新接手者的进入说明、「信里附邀请 → 去做客」的跨段路径，都归 C7；点选 NPC 要的扩展点、NPC 台词的头顶气泡（C1b 的气泡要能接不在 `actors` 里的发言人）、买茶后的文字回执（价格、剩余硬币），归 N1b 与 C6；共同活动选座看不到 NPC 占座，N1a 并入后核对。
- 从新玩家角度最可能卡住的地方（各段和 C7 要照顾到）：不知道怎么开口说话（聊天面板默认关着，手机上没有键位提示）；不知道桌子能点（物件平时没有名牌和高亮）；点人点不中或点了没反馈；邀请发出去不知道对方看没看到；等人时不知道可以去公屏喊；对局结束后不知道已经可以走了；活动中走开被拦一次容易以为卡住；附近和全镇两个输入框分不清。

**C1a 并入时的记录（11-13 下午，合并提交 `3613024`）**：C1a 的分支（头 `213e983`）并进开发分支，冲突只有 `docs/TOWN.md`「还没做的」一节（取 C1a 的说法，去掉已过时的「当面互动仍按同一个区域判定」）和 `client/demo/` 下的截图。
- C1a 自己的评审：14 条，核实为真 8 条，全部修掉：限流倒计时多一秒；手机上点「说」抢走输入框焦点（会收起软键盘）；横屏小高度时软键盘盖住侧栏；面板开着时 Esc 只关面板不停步；表单提交路径与 CSP（`form-action 'none'`）；离开小镇后 ArrowUp 还能翻出上一位说过的话。没做出红灯、只留了回归保护的：列表整体重建时滚动位置还原（Chromium 本来就不跳）。真机才能验证的八条在 `client/docs/C1a.md` 第 5 节。
- 并入后的检查：类型检查、`client:lint`、单元测试（76 个文件 1554 项）、文档生成无差异；重新导出后完整的浏览器端到端 33 项全部通过（旧步骤 16 项含 4.5、附近聊天 20 到 20.95 共 16 项、全程检查），总耗时约 17 分钟（步骤 15 约 6 分钟，20 号文件约 5.5 分钟），C1a 在负载下红过的步骤 4.5 和 15 这一遍都通过。验收截图与 `results.json` 已换成这一遍的。
- 并入后的接缝评审（三个角度：两侧都改过的六个文件、运行时的功能接缝、测试与文档；每条由质疑者核实）：没有找到「两边各自对、合起来才错」的代码问题，合并没有丢改动（`export.sh` 的 `licenses.txt`、`shell.html` 的「开源许可」入口、`main.gd` 的 `_is_near` 与各钩子、`client-e2e.mjs` 里步骤 15 的修复都在）。核实为真的只有两条文档过期（`C1a.md` 里步骤 15 和项数的旧说法；三处「完整一遍约 12 分钟」实际约 17 分钟），已改。
- 顺带看到、留给后面的：选中已经够得着的游戏桌时按钮区会出现「走过去」（桌子没有单人动作，C3 的 `on_pick` 接管后消失）；手机上两个人挨着时名牌互相压住、动作按钮压住名牌（美术二 / C7 处理名牌避让）。

**第一波开工（11-13 下午）**：C1b、C4 各在独立工作树里做（任务书全文在会话临时目录的 `seg-C1b-spec.md`、`seg-C4-spec.md`，工作流只带一个指向文件的短说明，实现、评审、修复的同事各自去读）。给两段的补充：基线就是开发分支（已含 C1a 和 #42 的服务端）；`on_pick` 要写成点击和 E 键调进来都对；气泡里「发言人在哪、抬多高」集中在一处取，居民卡里「点到的是谁、资料从哪来」集中在一处，方便 C6 接 NPC；C4 要用 API 造一条「信里的邀请被读过」的状态来验证请柬栏和门牌会更新。
- S0 的范围改定（任务书 `seg-S0-spec.md`，等 N1a 并入后开工）：服务端四处（`InteractionView.startedAt`；`/config` 的 `limits.personReach`；共同活动时长的测试用缩放 `interactionTimeScale`，默认 1、只许缩短、只是开服配置；小游戏等人时限确认是参数），客户端骨架三处（页签条放得下五六个页签并可横向滚动；`client-e2e.mjs` 起引擎时带小镇参数并交给步骤文件；`_do_interact` 选出目标后先问 `features.on_pick`）。**出生点错开从 S0 里拆出去另开一段**：它要动 `space.ts`，会影响一批默认「大家都站在出生点」的测试和世界模拟，和「模拟里当面互动前先走近、加覆盖率断言」放在一起做。

**N1a 并入时的记录（11-13 下午，合并提交 `7984a2f`）**：NPC 是 `world_actors` 里 `kind='npc'`、`resident_id` 为空的行，另有 `npc_state`（姿态、当前站）；数据库升到 v6。`npc:teahouse_keeper`（茶馆掌柜，站在柜台后不动）和 `npc:plaza_stroller`（广场闲逛者，在两张长椅和书架旁之间走、坐、看书）。日程任务是 `npc_step`（每名会走动的 NPC 同一时刻恰好一条待办，要对上导航编号和版本才生效）；NPC 路线没有租约，截止时刻就是到达时刻；不进私宅、不发任何事件、不是聊天听众、不占在场名额。场景快照里是单独的 `npcs` 字段（只有公共场景有）。`navigate {approach: NPC 编号}` 能走到它身边。`actorOf` 现在只认居民行，NPC 走 `npcActorOf`。
- 随机：生产环境用 `w.rng`；带种子的模拟和测试里每个决定从「种子 + 世界 + NPC + 导航版本 + 用途」派生一个小随机流，不消耗共享的 `w.rng`（直接用 `w.rng` 时 NPC 每走一步都会让居民编号和小游戏种子位移，`games.test` 红过 5 条）。之后给 NPC 加随机行为都照这个做。
- 评审 12 条，核实为真 8 条，修了 7 条：居民走到 NPC 身边的 `you_arrived` 被不变量误报成 NPC 事件；路线中途换地图版本时姿态和当前站与位置不符；`npc_step` 的旧任务护栏、带着路线换版本、停机里已到站、不触发居民钩子、找不到路时的重试，这五处原来没有真正测到，都补了用例并做了反向验证。没修的一条：`hearing.ts` 里显式排除 NPC 行的那句 SQL 没法用行为测试钉住（表约束和下游 `actorOf` 都已经挡住），留作纵深防御。
- 并入时我收紧了一处：`npc_no_events` 对 `you_arrived` / `nav_stopped` 原来整类放行，改成只放行 `target` 这一个字段，事件里别处再带出 NPC 编号照样算违例；加了断言，两处反向验证都变红。
- 并入后的快速检查：类型检查、单元测试（77 个文件 1586 项）、文档生成无差异。黑盒端到端、一天模拟、故障注入、完整浏览器端到端的结果记在下面「N1a 并入后的重检查」。
- 留给后面的：`chat.ts` 的 `nearbyHistory` / `recentHeard` 对发言人调 `w.mustResident`，NPC 一旦说话会抛错（N1b 处理）；快照里 NPC 走路时 `pose` 固定为 `stand`，客户端要按 `nav` 的到达时刻自己切换（C6）；NPC 开始走、到站都会让同场景的人重收一份快照，多人在线时的开销没有压测过（场景增量同步时一起看）。

**S0、N1b、S1（11-13 下午）**：S0 在 N1a 并入后开工（任务书 `seg-S0-spec.md`）。N1b 的任务书 `seg-N1b-spec.md`（等有空位再开，同时最多三段在跑）：`here.npcs`（同场景的 NPC：名字、角色、区域、够不够得着、可问的话题、照看的店，不带坐标）；`ask_npc`（要走到 `personReach` 之内；回答是 `content.ts` 里的固定模板，模板里唯一的玩家文字是提问人的名字）；NPC 回答时以自己的身份说一句附近聊天，受众按 NPC 的位置在发送事务里定，NPC 永不当听众、不叫醒任何 AI、每名 NPC 有开口的最小间隔；茶馆柜台交给掌柜（`ShopDef.keeper`），买茶要走到掌柜身边，钱和货仍走原来 `buy` 的账本与发货路径，NPC 不持有任何财物；闲逛者被搭话时把这次停留延一小会儿（有上限）；MCP 指南、居民提示词、文档同步；模拟和故障注入加覆盖。S1 的任务书 `seg-S1-spec.md`：首次进入（和换图后重新安置）时按固定顺序取出生锚点周围第一个没人的候选点（不是地图数据，不换地图版本，不用随机数）；世界模拟里当面互动之前先走近，并断言这些互动真的成功过若干次。

**N1a 并入后的重检查（11-13 傍晚）**：黑盒端到端、一天模拟（摘要 `c912e20822e3ead1`，闲逛者路线版本走到 1261、三个站点都到过）、故障注入（17816 次不变量检查，`npc_step` 提交前后各注入 137 次）都过。完整浏览器端到端红了步骤 4.5 和 5，其余 31 项绿。根因不在 NPC（N1a 没有改 `client/` 一行，客户端现在根本不画 NPC），在测试的 `clickWorld`：它先读一次自己的位置，再来回十几次调用页面里的 `project()`；按着方向键时人每帧走出约 1 米、镜头跟着走，位置是旧的、镜头矩阵是新的，收缩永远落不进可点区域，机器越慢越容易撞上。步骤 5 是连带：4.5 在松开 D 之前抛错，人一直往东走。修法（`a4f6d10`）：在一次 evaluate 里对同一份 `window.__town` 快照做完换算；步骤 4.5 用页面实际发出的 `navigate` 目标核对路线终点（1 米内）；`step()` 失败时松开各页面的方向键。对照：旧写法每次来回加 250 毫秒延迟，稳定复现同样的失败；新写法、新写法在点击前加 500 毫秒延迟都通过。那一遍里各步骤的帧间隔比 C1a 并入时高 10% 到 25%，查过是机器负载（当时三段工作树都在排队跑浏览器），不是 NPC：服务端只在闲逛者出发、到站时各推一次快照，一两分钟才一轮。修复后补跑的完整一遍（世界钟点 22.90）只红了步骤 15 的「刷新后音乐重新淡入」，其余全绿，4.5 和 5 都过；步骤 15 见下一段。

**音乐取文件的缺陷（11-14 凌晨，合并提交 `bf57c7b`）**：步骤 15「刷新后音乐重新淡入」在世界钟点 18.53 和 22.90 各红过一次（夜里放的是 `music_night`）。单独开了一轮查，找到客户端一处真缺陷：Godot 网页版的 `HTTPRequest` 是在主循环里按帧推进的，`timeout` 又是按帧累计的总时长；刷新后场景预热那几秒主线程卡住，30 秒的总时长被卡顿吃掉，第一次取文件一个字节没到就超时，再空等 20 秒重试。修法（`audio.gd`）：去掉总时长超时，改成「连续 30 秒没有新字节才放弃」（按帧累计，每帧最多计 1 秒），每帧读 1 MB；`debug_info()` 多了 `musicFetch`（每首曲子的尝试次数、字节数、耗时、历史）和 `ticksMs`。端到端：等音乐的五处超时会把现场（钟点、静音状态、总线音量、两首曲子的状态、取文件记录）一起报出来；新增步骤 15.1，用 `?debug=1&hour=22` 和 `hour=12` 各做一遍「刷新 → 静音进入 → 取消静音 → 该时段的曲子加载、播放、增益到位，另一首不响」，夜里那遍用 CDP 把页面 CPU 降到八分之一，断言第一次取文件就成功。**没证实的部分**：评审按时间账算过，这条路径最坏约 71 秒，单凭它解释不了那两次真失败（测试等了更久）；所以「18 点到 6 点整跑一遍步骤 15 能过」要靠实跑确认，再红就看失败信息里的 `musicFetch.history`。

**C1b 并入时的记录（11-14 凌晨，合并提交 `c63271c`）**：「全镇」页签（公屏列表、发言、冷却与限流提示、未读角标、提及高亮、游标续读与 resync）和头顶气泡（布局抽成纯函数 `features/bubble_layout.gd`，重叠时错开）。新增 Godot 无头单元测试 `npm run client:unit`（`client/tests/`，公屏逻辑 47 项、气泡布局 23 项）；端到端步骤 30 到 34.9（`scripts/e2e/steps/30-chat-town.mjs`，辅助在 `scripts/e2e/lib/town.mjs`）。说明在 `client/docs/C1b.md`。评审 16 条，确认 14 条、驳回 2 条，能在本段范围里修的都修了（分支头 `6368cd5`）。遗留：

- 手机抽屉里把手（`#dockGrip`）整条盖在页签条上，点「全镇」点到的是把手，面板被收起；端到端的 `openTown` 在抽屉布局下用的是 `dispatchEvent('click')`，没有真点。这是骨架（`dock.css`）的问题，S0 的分支里已经把页签抬到把手之上；S0 并入后把 `openTown` 改成真实点按并加断言。
- 气泡的小尾巴固定在气泡正中（要动 `hud.js`，放到 C7）；`bubble_layout.gd` 假定 `DisplayServer.screen_get_scale()` 等于页面的 `devicePixelRatio`，高分屏上没验过（31.5 只在默认比例下跑）。
- 反向验证没做全：限流提示文字、地点白名单的端到端、公屏帧触发气泡；30.75 的 resync 只有单元测试守着。

**C1b 并入后的检查（11-14 凌晨，`0a65fca`）**：类型检查、`client:lint`、`npm test`（77 个文件 1586 项）、文档生成无差异、`client:unit`（23 + 47 项）都过，CI 绿。重新导出后完整的浏览器端到端 **58 项全部通过**（04:41 到 05:12，约 31 分钟：旧步骤 1 到 14 约 5 分钟、15 约 6 分钟、15.1 约 5 分钟、20 号文件约 5 分钟、30 号文件约 9 分钟）。这一遍的世界钟点是 4.80，按夜晚算（18 点到 6 点放 `music_night`），步骤 15「刷新后音乐重新淡入」通过；15.1 夜里那遍在八分之一 CPU 下用了 178 秒，也过。所以音乐取文件的修复在夜晚这条路径上有了一次整跑的证据；18 点到 24 点那一段还没单独跑过（代码上和 0 点到 6 点是同一条路径）。截图看过：全镇页签、手机抽屉、两人头顶的气泡都对；看到的两处小毛病都已在别的段里：页签的「木牌」样式没生效（S0 已修），两人贴着站时名牌互相压住（C7）。这一遍的截图在会话临时目录，没有覆盖 `client/demo/`，等 S0、C4 并入后的那一遍再更新验收截图和 `results.json`。

**S0 并入时的记录（11-14 清晨）**：S0 是把原先说的四个「统筹的小补丁」合成的一段，无冲突并入。
- 服务端：共同活动视图带 `startedAt`（和 `endsAt` 同一口径、同一批看得到的人）；`/config` 的 `limits` 带 `personReach`；只给测试用的开服参数 `interactionTimeScale`（0.01 到 1，只能缩短，没有运行时入口，默认值下逐字节不变；花费文字里的「十分钟」会变成「约 N 秒」）。听力距离仍只在 `/map` 的 `source` 里。
- 客户端骨架：页签条放得下五六个（每个约 46 像素宽；五个在四种视口都放得下，六个在 1440、1100、360 要横向滚、390 放得下；选中的自动滚进可见；关闭钮不盖页签）；页签的「木牌」样式以前被 `#dock button` 的重置盖掉、一直没生效，现在生效；手机抽屉里页签压在把手之上（C1b 评审的那条入口缺陷就此解决，`openTown` 已改成真实点击并断言面板仍开着）。E 键和点击都先问 `features.on_pick(kind, id)`；网页层 `emit('interact', 'button')` 是留给 C7「互动」按钮的入口。
- 端到端：起引擎时传 `town.params`（`interactionTimeScale` 0.075、`letterDeliveryDelayMs` 4000、`activityLobbyTtlMs` 25000），步骤里用 `h.townParams` 按参数算等待；新增 25 号步骤文件（四种视口五个、六个页签；E 键对物件和居民；假接管；测试口只在 `?debug=1` 下存在）。它先数真页签再用假页签补到 5、6 个，真页签超过 5 个时要改。
- 评审两轮：第一轮确认 5 条已修；第二轮 7 条确认 1 条（25.4 的假接管在断言失败时没撤掉，改成 try/finally 并加 25.5），其余驳回。驳回里有一条要记给后面的段：**E 键这条路在调 `on_pick` 之前会先等一小会儿，等待之后没有防重入**，接 `on_pick` 的功能（C4 居民卡、C3 入座、C2 共同活动）要自己防重入。没做反向验证的断言在 25 号文件末尾如实列着（尤其是「接管后不 return」没有单独触发过）。
- 并入后的检查（`fdf55f0`，CI 绿）：类型检查、`client:lint`、`npm test`（78 个文件 1592 项）、文档生成无差异、`client:unit`、黑盒端到端都过；重新导出后浏览器端到端跑了受影响的部分（步骤 1、4.5、6、20 号、25 号、30 号文件，共 50 项）全过，其中 30 号文件在手机抽屉里是用真实点击切到「全镇」的。截图看过：页签的木牌样式在真页签上生效了。完整一遍留到 C4 并入后一起跑。
- 给后面三段（C2、C3、C5）的任务书补丁是会话临时目录的 `seg-waveB-update.md`（放在任务书最前面）：四个小补丁都已并入、字段直接用直接断言、等待按 `h.townParams` 算、E 键和点击各测一次并防重入、不跑完整端到端、纯逻辑写成可单测的纯函数、勤提交、手机上的点按用真实点击。

**C4 并入时的记录（11-14 上午，合并提交 `b1c3b55`，接缝 `d12625f`）**：点人出居民卡（3 米内直接出，远了先走过去、到了自动出）、认识一下、问爱好、当面邀请；「人家」页签（请柬栏含信里附的邀请、会馆门牌、屋里一栏、去做客 / 回家 / 出门）；无权入户是灰牌加提示。端到端 60 号步骤文件，说明在 `client/docs/C4.md`。
- 接手时发现上一位同事把反向验证的「改坏」留在了工作树里（爱好名单倒序、换人后不清爱好缓存），接手的同事撤掉了。教训照旧：接手先看源码是不是停在故意改坏的状态。
- 评审 10 条全部确认并修复：「正在走向 ta」在改道、被拦、对方走远后卡住不关；「去做客」没走成就把请柬的新标清掉；两个人距离相近时「认识一下」来回换人（抽成纯函数 `pick_meet` 加单测）；迟到的 too_far 回应把人拽向旧目标；手机抽屉开着时卡片压在人身上；手机上点不到「人家」页签；页签开着时来新请柬角标不消；面板开着还显示「门牌」按钮；Esc 和 `hud.js` 不一致。
- 合并时的接缝（统筹处理）：`dock.css` 冲突取 S0 的写法（两边修的是同一处）。**S0 的 25 号步骤和居民卡撞了**：25.3 让 A 走到 B 身边按 E、断言「没接管、走旧逻辑」，但居民卡现在会接管 3 米内的人。改法：`hub.gd` 的 debug 假接管多一个取值 `'-'`（一律不接管、不问任何功能，只在 `?debug=1` 下），25 号文件凡是核对「没有功能接管时旧行为照常」的地方都在这个状态下做，25.5 改成直接读假接管状态 `_stub`；这样以后共同活动、游戏桌接管物件也不用再改它。60 号文件补了 60.16（站在对方身边按 E 立即出卡、不走路，卡开着再按还是这一张）。C4 的单测挪到 `client/tests/people_logic_test.gd`，随 `client:unit` 跑。
- 遗留（复查时指出、没修的边角）：走向 ta 的途中如果还有旧路线在走，第一眼看到的导航编号可能是旧的，换成新编号时会被当成改道而取消（站着点不受影响）；更早那条路线的 `nav_stopped` 晚到时可能清掉刚设好的待开卡；「被拦」「对方跑远」两种情形没有专门的端到端（只有「改道」有）；手机抽屉开着时卡片的位置只在 390x844、出生点附近这一个几何上断言过，没查会不会盖住顶部提示条；反向验证没做的几项在 `client/docs/C4.md` 第 10 节如实列着（3 米改 30 米、限流和婉拒的提示等）；24 小时到期、真实的 AI 居民卡、真实的只读 / 游戏中 / 离线只验了界面，留给 C7 的整条试玩。
- 并入后的检查：类型检查、`client:lint`、`client:unit`（多了居民卡的迟滞单测）过；`packages/` 没有任何改动。浏览器端到端（先跑 1、25 号、60 号，再跑完整一遍并更新验收截图）的结果补在下一段。

**C4 并入后的浏览器检查与两处修复（11-14 上午，`4eab722`）**：在 `d12625f` 上跑 `--only=1,25,60`（20 号文件连带跑了）：25 号 6 项、60 号 26 项全过，**20 号红了 3 项**（20.455、20.5、20.85）。空闲机器上重跑仍然红，是确定性的问题，不是偶发。

- 根因一（20.455，20.5 是它失败后没复位的连带）：点地之后几百毫秒内按 Esc，`main.gd` 的 `_do_esc` 只看快照里的 `has_nav`，这时页面还没从快照里看到自己在走，于是不发停步，角色照走到终点。C4 之前每帧快一点，测试里那一下 Esc 恰好落在快照到达之后，所以一直是绿的；C4 并入后每帧稍慢，稳定踩中。这是产品里真实存在的小竞态（手滑点错地方、马上按 Esc 正是这种情况）。修法：记 `nav_inflight`（自己发出的 navigate 还有几个没回答）和 `nav_acked_ms`（服务器最近一次答应开始走的时刻），Esc 和「停下」把「请求在路上」「刚答应的 1.5 秒内」也算在走；停步等在路上的 navigate 有了回答再发（两个请求各走各的连接，停步先到、导航后到的话会照走）。20.455 改成两种 Esc（走到一半按、刚点完马上按），按 `clickWorld` 返回的实际落点判断，失败也复位。
- 根因二（20.85）：`people.gd` 对任何 `you_arrived`（目标是居民）都开卡，包括接口代发的 `navigate approach`（旧步骤用它让两个人站到一起），于是 B 的页面留着一张卡盖住画布。产品上也不对：另一台设备握着控制权走到某人身边时，这边的只读页面也会弹卡。修法：只有「在这个页面里点过的那个远处的人」（`on_pick` 的远处分支记下 `_far_id`，卡片发起的走向也记）到达后才开卡；`nav_stopped`、改点别的、每次到达都把记号清掉。新增 60.17（接口代发的走近不弹卡，屏障是 `you_arrived` 计数）。
- 顺带修了 30.5 的测试缺陷：额度见底后的界面发言如果因为页面慢而成功了，重试时同一句会被服务器当成重复（`precondition_failed`）而不是限流；现在每次尝试换一句。
- 修复后的检查：类型检查、`client:lint`、`client:unit` 过。浏览器 `--only=1,20,25,30,60`：20 号 17 项、25 号 6 项全过（20.455 的第二种情形里，按键那一刻页面确实还没看到自己在走，停在离起点 2 米处）；30 号红了 30.5（上面的测试缺陷）和它的两个连带（30.75、30.9 数的是前面步骤发过的话，少了几条），60 号被容器重启打断。30、60 号修后重跑的结果，以及完整一遍、验收截图，补在后面。
- 反向验证：写这一段时 20.455 第二种情形的依据只是「旧代码在原写法下连红两次」，60.17 还没做；后来都补做了，见下一段末尾。

**30、60 号段修后重跑，和路上遇到的三件事（11-14 上午，`2309297`、`2ccc9bf`）**：

- 30 号文件修后重跑全过（`--only=1,30,60` 那一遍里 30 号全绿）。60 号第一次重跑红了 4 项，**都是测试自己的问题，产品没有问题**：
  - 60.2（60.3、60.35 是它的连带）：新加的 60.17 让 A 从正侧面走到 B 身边，之后 `moveBAway` 「沿 A 到 B 的方向拉开 9 米」正好把 B 放到 1440 像素宽的画面之外，`clickActor` 点不到。改法：`moveBAway` 多一个 `clickable` 选项，先用页面的投影筛掉画面外或被界面盖住的落点，B 停稳后再按页面上的真实位置核一遍，同方向另备一个近一点的落点。
  - 60.91：测试直接手写 `body` 的 `data-kb` 来装软键盘。刚点过的「地点」按钮握着焦点，被这个标记藏起来就失焦（单独写小脚本实测：Chromium 隐藏有焦点的按钮会发 `focusout`），`dock.js` 一见焦点变化就重算键盘高度、把手写的标记清回 0，卡又看得见了，之后那一下 Esc 关卡是对的。原写法只有按键抢在重算之前才测得到想测的东西，机器一忙就输。改用底座的测试钩子 `TownDock.test.setKeyboard`（重算时保持），并加屏障：按钮已失焦、再过几帧、标记仍在，然后才按键。
  - 改后 `--only=1,60` **29 项全过**（60.2 里 B 停在 7.0 米处，用的是近一点的那个落点）。
- **一个卡死的单测堵了全局的锁**：C3 的同事在新开的工作树里直接跑无头 Godot 的 `--script` 单测。新工作树没有 `client/town/.godot/` 导入缓存，全局类名认不出来，`load()` 报「Could not find base class "TFeature"」，后面的调用出错，走不到 `quit()`，进程一直空转（实测复现：40 秒超时被杀，退出码 124）。它握着 `/tmp/town-heavy.lock` 八分多钟，N1b 的模拟、C2 的导出、统筹的浏览器检查全排在后面。处理：统筹按进程号结束那个空转的进程，给那个工作树补了一次导入（5 秒，只生成被忽略的 `.godot/`）；`client/tools/unit.sh` 加了每个文件的限时（`UNIT_TIMEOUT`，默认 120 秒，超时算失败）和「没有导入缓存先导入」（在新工作树里验过：先导入再跑，三个文件全过，约 5 秒）。**教训：任何会握着这把锁的命令都要有自己的超时；回看时除了看同事的记录有没有在动，还要看锁的持有者握了多久（`/proc/locks` 加 `ps` 的运行时长）。**
- 端到端运行器加了 `--until=<编号>`：编号大于它的步骤都跳过。反向验证时故意改坏之后，后面的步骤会连带着红，各自的超时加起来很长，用它只跑到要看的那一步；和 `--only` 一样不写 `client/demo/`。25.4 加了反向验证口 `E2E_KEEP_PICK_STUB=1`（故意不撤假接管，25.5 应当红）。
- **反向验证做了（11-14 10:00 前后）**：把 `people.gd` 的 `tid == mine` 去掉、把 `main.gd` 的 `just_started` 固定成 false，导出这个改坏的包（源码在导出后立刻改回，工作区一直是干净的），再加 `E2E_KEEP_PICK_STUB=1` 跑 `--only=1,20,25,60 --until=60.17`：28 项里红了 3 项，正是要红的那三处，其余 25 项照常通过。
  - 20.455：「等待超时（8 秒）：第二次：紧跟着的 Esc 也发出了停步」（第一种情形照常通过；20.5 这次没有连带，说明 `finally` 里的复位管用）。
  - 25.5：「25.4 之后不应还有假接管状态：「-」」。
  - 60.17：「接口代发的走近不应弹出居民卡：{"cardId":"r_…"}」。
  - 和预想不一样的一处：20.85 在这个改坏的包上没有红。它当初的红依赖前面步骤失败后留下的站位，不是这条缺陷的可靠探测点；守这条的是 60.17。原因没有再细查。
  - 这一遍之后排了一次干净的重新导出；完整的一遍排在它后面，开跑前先核对那次导出确实完成、客户端脚本没有未提交的改动。
- **完整的一遍（11-14 10:24 到 11:05，约 40 分钟，`e7d5d67` 的源码、干净的重新导出）：91 项全部通过**（旧步骤 1 到 15 共 17 项约 17 分钟，20 号文件 22 项约 7 分钟，30 号文件 24 项约 9 分钟，60 号文件 27 项约 7 分钟，加全程检查）。`client/demo/` 的截图（41 张）和 `results.json` 换成了这一遍的。这是 S0、C4 并入之后的第一遍完整记录。截图由一位同事逐张过了一遍，统筹抽看了居民卡（傍晚）和手机上收到邀请的两张；发现的问题见下一条。
- **截图检查的结论（11-14，41 张逐张看过；有疑问的几条统筹对照网页源码和原图核对过）**：没有整屏黑白、缺贴图、角色陷地或悬空、`undefined` 之类的硬伤。确认要改的，按影响排：
  1. 手机上抽屉开着时，自己的角色被「认识一下」这类情境按钮和「停下 / 回家 / 地点 / 聊天」一行挡住，只露头顶（`25-drawer-*`、`20-mobile-chat-drawer`、`62-mobile-home`）。镜头没有给抽屉让位。
  2. 桌面窗口宽 900 到约 1220 像素时，左下角的键位提示条压住「停下」按钮（`25-side-1100-*`）。提示条贴左、约 425 像素宽，按钮行居中，窗口一窄就撞上。不挡点击（提示条不收指针），但两处的字叠在一起。
  3. 手机竖屏能看到地图之外：天色带下面是一条很亮的黄绿色远景，接缝笔直（`03`、`08`、`20-mobile-*`、`25-drawer-*`；`31-mobile-bubbles` 底部还露出灰紫的空白）。这个颜色不在定下的色板里。
  4. 自家屋内：背景是纯深灰蓝；桌面上房间偏上、右墙被面板盖住一条，手机上房间偏下、上方大片空白（`10`、`62-desktop-home`、`62-mobile-home`）。
  5. 自己站在门口时，名牌压住「出口」「家门」小标签；手机上地点大字、物件标签、名牌会叠成一团；地点大字贴到屏幕边会被裁，在浅色地砖上对比度也低。
  6. 小处：聊天列表第一条被固定的标题条压住半行；手机全镇公屏的聊天区只剩约四行，「不指定地点」选择框是浏览器默认样式；「门牌」和不可用的「停下」半透明，在浅色地面上看不清；气泡折行会剩一个字独占一行；只读时两条提示内容重复（`12`）；页签条滚动后没有「左边还有」的提示；傍晚的屋顶是偏饱和的靛蓝，广场中心偏冷灰（`30-desktop-town-side-evening`）。
  - 核对后不算问题的：公屏提示语没有缺「私」字（网页里是全的，图上只是在「私」后面折行）；桌面白天那张居民卡没有「心情」一行，是那时还没取到对方资料，取到就显示；`25-side-1100-6tabs` 里选中的页签滚出了可见范围，是那一步为了量最后一个页签、故意把页签条滚到头。截图里带随机后缀的昵称和 `<img onerror…>` 是测试语料。
  - 去向：1、2、5、6 归新排的「观感收尾」段（V1，见上面的分段表）；3、4 和傍晚的颜色归「美术二」。

**用量限额再次中断（11-14 中午）**：11:20 同事的五小时用量限额用尽（13:10 重置），N1b 第二轮的修复、C2 的实现、C3 的实现和两位做调查的同事同时被打断；14:00 容器又重启了一次，11:20 到 14:00 没有进展。14:05 起重新接上：
- N1b：第二轮评审已经出了结果（9 条里核实为真 5 条，实为三件事：`world:recovery` 的 NPC 故障场景把中文名拼进请求号、一进来就崩，六个场景从没跑到过；`world:simulate` 的 NPC 覆盖断言在种子 1、2 上不过，「被搭话延长停留」一次都没发生；一条旧测试的断言没跟着收紧）。只补跑「修复、复查」两步（单独的小工作流，问题清单从文件读，不重跑评审），修完在工作树里并入开发分支再跑全部检查。
- C2：功能和 40 号段都已提交、工作树干净（10:19 那一遍 40 到 40.95 全过），所以跳过实现，直接从三个角度的评审开始；反向验证和合并后的检查交给修复阶段。
- C3：接手模式续做。50 号段最近一遍是 6 项过、8 项红，根因没查完。
- 教训：三段并行加评审，一个五小时窗口大约三小时就用完。这次把做调查、起草任务书的同事放到 N1b 修完之后再开，先保主线。

**子代理额度与两次容器重启（11-14 上午）**：07:40 到 07:55 工作流里的同事全部报「周额度用尽」，N1b 的修复与复查、C2 的实现、C3 的实现都被打断；08:20 探测时又能用了。08:13 和 08:45 容器各重启一次，后一次打断了刚接回去的 N1b、C2 和正在跑的浏览器检查。处理：N1b 用 `impl` 参数直接从评审开始第二轮（带上第一轮确认的 9 条，让评审先核对修没修好），重启后用 `resumeFromRunId` 续上（同脚本同参数，已完成的同事不用重做）；C2 用接手模式；C3 重新开。两条教训：

- 接手前先看工作树是不是停在反向验证「故意改坏」的状态。C2 第一次被打断时留着五处（不清状态、不弹提示、不看够不够得着……），接手流程的第一步是「把没提交的改动原样提交」，不先处理就会把改坏的代码提交进去。这次是统筹先丢弃并存档，再交给接手的同事。
- 容器重启不只在空闲时发生。长时间的检查（完整浏览器端到端约 40 分钟）可能被拦腰打断，跑之前先确认没有别的事等着这把锁，被打断了就重跑；工作流里的同事要勤提交，这一条写进了每份任务书。

**容器重启中断（11-13 晚）**：约 19:20（容器时钟）容器重启了一次，C1b、C4、S0 三段工作流和排着队的完整浏览器端到端全部中断，直到 22:44 主人来问才被发现，白等了三个多小时。工作树里的东西都在。当时的状态：C1b 做到收尾但一次都没提交；C4 有两次提交加三处没提交的改动；S0 的实现者交的是半成品（服务端已提交，客户端骨架和 25 号步骤写了没跑），评审查出 5 条为真，修到一半。三段都用工作流的接手模式续做（`worktree` 参数；接手须知在会话临时目录的 `seg-<段>-takeover.md`）。两条新规矩：

- 各段不再自己跑完整的 `npm run client:e2e`（一遍 17 分钟，三段抢一把锁，上一轮四个小时大半耗在排队上）。段里只跑 `--only=1,<自己的步骤>` 加直接受影响的旧步骤；整遍由统筹在并入开发分支后跑一次。
- 只要有工作流在跑，就给自己定一个 45 分钟后的回看（`send_later`，容器重启也会送达），发现停了就接上；还在跑就再定下一次。段里的同事要勤提交。
- **不要对工作流里的同事用 SendMessage 或 TaskStop**（11-14 凌晨踩的坑）：给工作流里正在干活的同事发消息，会把它的记录挪到 `subagents/agent-<编号>.jsonl`，界面上像多出一个独立的同事；我当成重复的停掉了，又看 `workflows/<运行编号>/` 下那份记录不再更新、以为它死了，把整个工作流也停了——其实停掉的就是那位正在收尾的同事（它刚提交完，没有丢东西）。判断同事是否还活着，看工作树里的提交和锁的持有者，不要只看那一份记录的修改时间。真停了就用 `impl` 参数从评审阶段接着跑。

已定的取舍：小游戏必须走到桌边入座；P1 只接数字炸弹；当面邀请是主线，信件附邀请是第二条路；服务 NPC 是茶馆掌柜，氛围 NPC 是广场闲逛者，都不用模型；NPC 台词有人听才写、不产生关系；点人时已在 3 米内才出居民卡，否则先走过去；P1 不做虚拟摇杆；活动进行中点地走开前提示一次。

留到 P2：报价与背包、买卖、借还书、家具摆放的界面；愿望、关系、日报、回顾、顶栏时钟天气硬币；其余小游戏；更多 NPC 和可关闭的社交模型 NPC；真机与 30 人压测。

**偶发失败清查（`d1cc953`）**：单独开了一轮清查，找到 13 处会偶发失败的测试，全部按根因修掉，没有放宽断言。类型有三种：拿随机编号 / 签名去和短子串比（`to`、`AAA`、坐标数字）；固定睡一段时间再断言（改成等条件）；端口或票据在慢机器上抢不到。清查的同事给的修法里有两处会削弱检查（把「不含 `bgk_`」放宽成固定长度、先删掉疑似签名再查坐标），已改回严格写法。合并后 typecheck、`npm test`（74 个文件 1516 项）通过。**写新测试时的规矩**：不要断言「随机串里不含某个短串」；等状态用 `vi.waitFor` 或等消息，不用固定时长。

**工作流建工作树的坑**：用工作流的 `isolation: 'worktree'` 开的工作树是从 `origin/main` 起的，不是从开发分支。A1、A2 第一次就这样在旧基线上做了一半。之后的做法：实现的同事第一步先 `git merge --ff-only claude/loving-ride-s01h0g`（新工作树）或 `git merge claude/loving-ride-s01h0g`（接手已有工作树），评审的比较基线用并入时的开发分支提交。

**键盘步骤卡顿的根因（`768c107`、`5425430`）**：不是音频。兼容渲染器在某个东西第一次进画面时才编译着色器、上传缓冲，软件渲染下一次约 0.6 秒，超过方向输入的 0.5 秒租约，人就停一下；位置固定在 (43, 26)。修法是进入场景时用一个 48x48 的离屏视口把整个场景先画一遍（`world.gd` 的 `_warm_up`）。量卡顿要用墙钟（`Time.get_ticks_usec`），引擎传给 `_process` 的 dt 是截断过的。另外测试自己有两处几何问题（一路向东贴到 x=44 的障碍；单独跑 4.5 时起点离障碍太近），已改成固定起点，断言没动。之后整跑两遍都是 17 项全过；验收截图改成 JPEG（7 MB → 1.4 MB）。未查：步骤 11 到 13 里还有 500 到 700 毫秒的帧（多页面同时加载时），真机上要看一眼。

**合并前评审（街景、音频、托管、素材许可；键盘与聊天服务端此前已评）**：17 条，核实为真 13 条，推翻 4 条。
- 要紧的一条：`daynight.gd` 把服务器毫秒当秒算钟点，真实运行时一天只有约 86 秒（端到端和截图都带 `?hour=` 调试参数，所以没暴露）；同一处还用固定偏移的时区表，和音频的换算不同源。
- 其余：地图重载时漏一份地面烘焙视口且不再预热；起身动画被打断后一直播走路；书架点击盒比模型矮；进入时的确认音不遵守已保存的静音；取音乐没有超时；文档里的包体和端到端耗时数字过期；Godot（MIT）的许可入口还没有；已不用的 Kenney Mini Characters 文件还在仓库里而台账主表没有它。
- 素材许可清点：仓库里被跟踪的模型、贴图、音频都能对上台账，包内许可文本都是 CC0，分支历史里没有出现过 YumeForge / Quaternius 的文件，`art_private/` 确实被忽略，公开文件里没有云盘 id。没有联网复核各包的在线许可页。
- 未能核实：Godot 4.7 网页导出下 Sample / Stream 两种播放方式的功能差异（评审的同事连不上官方文档）；端到端步骤 15 在真浏览器里测了总线音量、暂停和不叠播，算是间接覆盖。
- 修复作为 F1 段在做，修完再合并 PR。

**观感清单（一位「第一次进镇的玩家」截了 23 张图，留给美术二；截图在会话临时目录）**
1. 手机顶栏把「当前地点」挤成一个字（F1 先用 CSS 解决）。
2. 手机竖屏露出大片地图外的平涂背景（白天是刺眼的黄绿，底部一块灰紫）；要换柔和的背景色、边缘渐隐、外围铺树篱远景，并限制镜头别走到只剩空白的位置。
3. 角色：固定斜俯视下主要看到后脑勺；夜里自己是一团黑；三个人站一起只有颜色不同，轮廓、姿势一样，脸读不出表情。要加轻微轮廓光、黑发别纯黑、站立小动作和互相转向、放大眼睛加腮红、用发型帽子围裙做轮廓差异。
4. 广场和住宅区太空：约七成画面是同一种格砖。要花坛、围成小圈的长椅、带伞的小桌、货箱招牌、石板变化；住宅区要篱笆、信箱、花盆。（要换地图版本。）
5. 夜晚偏暗偏蓝紫，路面和人看不清；茶馆和游戏馆的光球过大过曝，像白色圆盘；要抬一档环境光、把光球换成有灯罩的灯笼加柔和光晕。傍晚的色调是现在最好看的，别改坏。
6. 前景的树挡住门口和游戏桌（茶馆门口的樱花、游戏馆前的两棵云杉）。
7. 地点名字是没有底板的白字，压在墙上看不清、互相挨着；要做成门楣上的小木牌，人在该地点里时隐藏。
8. 三栋公共建筑外观几乎一样，靠文字区分；要各自的招牌、布帘、门口陈设和略有差别的屋顶色。
9. 自己家里：房间在屏幕上很小，背景灰或纯黑，家具只有书架；镜头要拉近，至少有床、桌、地毯、植物。
10. 多人同时进来时叠在出生点同一个位置（服务端要给多个落脚点或错开）。
已经做得好的（别破坏）：傍晚的紫粉天色与暖灯、灰蓝瓦顶米白墙深木框的建筑造型、三头身比例和小胶囊名牌、桌面的界面构图、室内剖面的切换。

**同机并行的约定**：重命令（vitest、构建、各种端到端、导出、模拟）一律 `flock /tmp/town-heavy.lock <命令>` 排队，浏览器端到端才不会被别的进程拖慢。调查和计划的原始结果在本次会话的临时目录里，不在仓库。

### P1 之后的新需求：自己捏形象，上传参考图生成形象（11-14 主人提出，已评估）

排在 P1 收尾之后，不打断正在做的各段。先做捏形象，参考图建立在它上面。

**现状（读代码确认的）**：

- 居民外观完全在客户端决定：`client/town/scripts/actor.gd` 的 `appearance_for` 用居民编号的哈希在 8 套里挑一套。服务器没有任何外观数据。
- 8 套是 4 个身体（KayKit 的 rogue、ranger、mage、knight，共用 Rig_Medium 骨架和动作库）各配两张 128×128 的调色板贴图（`outfit_0.png` 到 `outfit_7.png`），城镇着色器按 UV 采样调色板。
- 调色板是分格子的。`client/art_source/recolor_residents.py` 里有每个身体「部位对应哪一格」的对照：四个身体的肤色、发色都在同一格；衣服的部位各不相同（rogue 是上衣、领子、腰带、裤子、靴子；ranger 是围巾、衬衫、背心、裤子；mage 是外套、腰带、靴子、裤子；knight 是三层外套、腰带、靴子，没有单独的裤子）。现在的 8 套就是用这份对照离线重新配色出来的。

**结论：可行，不用加素材。** 按部位换色，只要把那个离线脚本的算法搬到客户端运行时，按外观参数现算一张调色板（一万六千个像素，只动几格，按参数缓存）。

**做法**（在主人建议的基础上，按代码调了几处）：

1. 选项定为：身体（4 个）、肤色、发色、主色（上衣或外套）、副色（下装；knight 没有裤子，对到内层外套和靴子）、点缀色（围巾、领子、腰带这一类，默认跟着主色自动配）。每一项从固定色板里挑，不做自由取色：风格不会跑出定下的色板，参数只是几个小整数，参考图那一步模型的输出也好约束。
2. 外观参数存服务器：居民数据里加一份带版本号的小结构（身体和各项的色板序号），没设过就是空。新动作 `set_appearance` 走 `WorldService.command()`，校验取值范围，有冷却；改完调 `touchScene`，同一场景里的人拿到新快照。场景快照里每个在场的人多一个外观字段（外观本来就是别人看得见的，不算秘密），事件和别的投影不加东西。数据库要升一版。
3. 没设过外观的居民保持现在的哈希挑选，一个像素都不变。现有 8 套做成「预设」，界面里可以一键套用或随机。这几段本身不改默认外观；默认外观要不要换是「美术二」的事。
4. 界面：第一次进镇时可以先捏（能跳过），之后从自己家里或菜单再改。预览直接用自己的角色，确认才提交，取消就还原。
5. AI 居民（MCP）也能用 `set_appearance`；动作表、小镇指南、居民提示词同步。
6. 换脸型和发型要新模型，CC0 的免费包里没有，这一轮不做。

**参考图生成形象**：不做图生三维模型（风格对不上、要重新绑骨架、包体变大、上传的图还要审核）。做成「看图给建议」：

- 浏览器先把图缩到 512 像素以内再上传。服务器调一次视觉模型，只接受结构化结果（身体序号和各项的色板序号），校验后填进捏形象的界面；玩家微调后照常用 `set_appearance` 提交。
- 这个接口不是世界的写入：不走命令管线、不进事务（命令处理不能等模型）。图片只在内存里过一遍，不落盘、不进日志、不进数据库。
- 模型的输出只有几个序号，别的玩家看不到模型写的任何文字，图里藏了指令也影响不到别人。
- 没配置模型时这个入口不出现（默认关）。每位居民每天几次、全镇每天上限由配置定。测试里模型用替身，CI 不连网。
- 上传前有一句明白的告知：图片会发给模型分析，看完不保存。

**主人已定的三件事（11-14）**：

- 模型：用服务器上 CPA 的 GPT 模型。
- 密钥：引擎不管密钥，直接调服务器上的 CPA。引擎这边只留「接口地址、模型名」两项配置，不存任何密钥；没配地址就等于关闭。
- 预算：暂定每位居民每天最多 10 次。全镇每天的总上限做成可配置的保险，默认不设。
- 开工时要先核对的技术细节（不用主人再定）：CPA 的接口地址和模型名、它是不是按 OpenAI 的聊天接口收图片、结构化输出怎么约束。核对要在服务器上发一次只读的试探请求，届时先问主人。

**分段**（都在 P1 收尾之后）：

| 段 | 内容 | 依赖 |
|---|---|---|
| L1 | 服务端：外观参数的存储、`set_appearance`、快照字段、数据库升版、MCP 与文档、测试，一天模拟里也用上 | P1 收尾 |
| L2 | 客户端：运行时调色板、`appearance_for` 改成先读参数（没有就哈希）、捏形象的界面与预览、浏览器端到端 | L1 |
| L3 | 参考图建议：上传接口、模型调用（调服务器上的 CPA；可替换，测试用替身）、每位居民每天 10 次的限额、客户端入口与告知 | L2（模型、密钥、预算主人已定，见上） |

### 等主人的事（不阻塞开发）

- **线上独立服务**已经切完（见上面「线上状态」）。还差两件小事：在群里发一条裁判指令，确认裁判有回应（11-15 16:35 上线时裁判又重启过一次，同样还没有在群里验证）；想不想对真的引擎做一次「杀掉后自动拉起」的实测（会再断一次各接入端的会话），由主人定。
- **开放测试上线之后**（11-15 16:35）：把 `docs/TOWN-BOTS.md` 发给 4 个外来 bot 的主人；小屋 6 个 bot 用新密钥调用是否正常，等小屋那边的会话确认；服务器上切换那一刻的备份里有旧密钥（已失效），确认稳定之后要不要删；匿名公开页面是否继续开着。
- ~~试听音乐候选（白天三首、夜晚三首，已发），想换就说。~~ 11-15 主人说「音乐候选可以」，已定。
- 是否购买 YumeForge 完整包放进云盘文件夹；不买就一直用 CC0 这一套。
- 真机上试一下键盘走路。

## 2026-11-13：三维客户端街景与居民美术（替换灰盒）

分支 `worktree-agent-a9311d6581216c972`（已合入 `claude/loving-ride-s01h0g`），没有推送、没有开 PR、没有碰服务器和 `town-map.ts`。

- **素材**：Kenney Fantasy Town Kit 2.0、KayKit Adventurers 2.0 FREE、KayKit Character Animations 1.1，全部 CC0；台账见 `client/ASSETS.md`（含 sha256、取得日期、改动）。只留用到的模型和动作；重绘调色板和生成脚本（`client/art_source/`）都进仓库。YumeForge 不是 CC0，不进 git。
- **可替换美术层**：`assets/art_table.json`（kind -> 模型 / 程序生成函数）+ git 忽略的 `client/town/art_private/` 覆盖目录，说明在 `client/README.md`。
- **街景**：`world.gd` + `town_art.gd` + `town_layout.gd`。房屋有地板、内墙、山墙、门和招牌，屋顶和上半墙遮挡时淡出（Bayer 抖动）；地面按服务器地形 id 画一次到贴图（烘焙），草石板木地板各不同；树、路灯、围栏、摊位、长椅等装饰只放在不可走地面，放置时用服务器 128x96 格校验，压到可走格的被拒绝（217 个放置，41 个被拒）。重复物件走 MultiMesh。
- **居民**：KayKit 骨架，8 套服装（`appearance_for` = id hash % 8）；动作 idle、walk、坐下 / 静坐 / 站起、wave、interact；朝向跟移动；名牌；自己脚下有青色环和上下浮动的箭头。坐下由 `main.gd _update_sitting` 按茶桌使用点和 `my_interaction` 判断。
- **镜头**：横屏俯角 40 距离 17；竖屏俯角 46 距离 14，fov 55；缩放 6.5 - 36，滚轮和双指缩放保留。
- **光照**：`daynight.gd` 按服务器世界时间 + /config 时区走关键帧；夜里路灯、窗、地面光池亮；无高光。`?debug=1&hour=N` 固定钟点。画质按钮（高 = 平行光阴影，低 = 脚底圆影）；手机和软件渲染默认低。帧率长期过低时自动降 3D 分辨率（0.3 - 1.0）。
- **体积与开销**：`index.pck` 1,158,228 字节（gzip 1,120,889，brotli 1,082,341），角色加场景的增量远低于 2.5 MB 目标。预览统计：静态顶点约 1.4 万、MultiMesh 顶点约 2.8 万，绘制调用约 38 - 80，每帧图元约 1.1 - 4.4 万。**真实帧率在无头 Chromium（软件 GL）里测不了**：e2e 里只有约 1 - 3 帧每秒，仅可横向比较，不代表手机。
- **测试**：`npm run typecheck`、`npm test`（70 个文件 1442 项）通过。`npm run client:export` 成功。`npm run client:e2e`：步骤 4、6 - 14 和全程检查通过；步骤 2、3、4.5、5 在本机负载高（负载均值 14 - 17，页面 1 - 3 帧每秒）时失败，原因都是时序：页面时钟偏差 -417 ~ -814 ms（容差 400）、「停下」按钮点不到、停下后位置漂 7 毫米、点地等不到开始走。步骤 5 先前还有一处真问题（新镜头更近，喷泉不在可点区域），已在 e2e 里改成先走到广场南侧再点，没有放宽断言。**没有拿到全绿的一次，需要在空闲机器上复跑确认。**
- **已知问题**：动态分辨率在桌面端 e2e 里没有把 3D 比例降下来（手机端会降到 0.6 - 0.85），原因没查清；集市摊位和凳子的颜色偏灰；茶馆夜里门口灯点偏亮；截图里的多居民画面是原生渲染的同一工程（假居民），不是网页构建里的真玩家；私宅场景没有看过截图。

## 2026-11-13：栖灯镇客户端 P1 音频（音乐、环境声、音效、音量设置）

上下文压缩后先读这一节。工作树分支 `worktree-agent-a6784175c17483d9a`，没有推送、没有开 PR、没有碰服务器。详细说明在 `client/README.md`「音频」，素材台账在 `client/ASSETS.md`「音频台账（P1）」。

- **做了什么**：两首循环音乐（白天 Quaint Town / 夜晚 Hush Hamlet）、四条环境声（白天鸟风、夜晚虫鸣、室内壁炉、喷泉定点）、10 个音效；三条总线（Music / Ambience / SFX）+ 总静音 + 「切到后台时静音」，设置面板在顶栏「音量」，记在 localStorage（`town3d.audio`，try/catch）。全部是 CC0，许可是在 OpenGameArt 页面 License(s) 栏和 Kenney 包内 License.txt 里读到的，证据文本在 `client/art_source/third_party/`。
- **接入**：昼夜取服务器世界时间（`clock.server_now()` + `/config` 的时区，`boot.js` 的 `TownHost.worldHour`），每 2 秒重算，音乐 6 秒、环境声 3 秒交叉淡化，两首都保持播放位置；进屋（区域 `indoor`）切室内环境声、室外降到 12%；喷泉按距离平方衰减（4 米满、22 米无）；后台 `AudioContext.suspend()`，回前台 `resume()`，不新建；事件提示音按事件编号去重、旧于 15 秒不补播（重连不连响）；音乐文件放在 pck 之外（`client/town/stream/`，导出拷到 `build/web/music/`），进入小镇后才用 `HTTPRequest` 取，不占首屏；任何音频文件缺失只是少一层声音。调试钩子 `?debug=1&hour=N` 强制钟点。
- **体积**：音乐 day 617,587 + night 789,427 B（不进 pck），环境声 524,935 B 和音效约 58 KB（进 pck）；合计约 1.99 MB（目标 ≤ 3 MB）。`index.pck` 113,072 -> 742,860 B（br 105,610 -> 652,991），首屏多下载约 0.55 MB（br），音乐 1.41 MB 在进入之后才取。
- **工具实测（Ogg）**：音乐 80 kbps 立体声 44.1 kHz，day 75.4 秒 -23.0 LUFS（真峰值 -5.9 dBTP），night 96.0 秒 -23.1 LUFS（-7.8 dBTP）；环境声 40 kbps 单声道：day 36.0 秒 -35.0 LUFS，fountain 24.0 秒 -30.6，indoor 29.3 秒 -36.3，night 11.5 秒 -38.2；音效单声道 q3，峰值 -8 到 -16 dBFS。音乐明显低于音效。循环接缝（回绕处 3 毫秒最大差分对其他窗口 99 分位）：day 音乐 -0.5 dB、night 音乐 -43 dB、环境声 -14.1 / -5.6 / +0.8（壁炉噼啪本身）/ -13.7 dB，都没有咔嗒声的迹象；接缝处 RMS 比两侧低 5.4（day）和 6.5 dB（night）。
- **需要主人用耳朵确认**：曲子风格和选择（试听目录有候选和最终文件）；两首循环听起来是否顺；整体混音（音乐、环境声、音效的相对大小）；每个音效合不合适；室内 / 室外切换的听感；night 曲循环点处的开头音符起音。
- **测试**：
  - `npm run client:export` 通过。
  - 端到端新增步骤 15（手势后 AudioContext running；昼夜按世界时间，且与设备时区无关；改钟点后两首交叉淡化、中途两首同时在放；三个音量和总静音真的作用到总线、刷新后保持；后台挂起 / 前台恢复不叠播；断线重连音乐位置继续前进、不重新起播；进屋切环境声；喷泉远近；整个 `music/` 404 时照常运行），并在桌面和手机尺寸各截一张音量面板。
  - `npm run typecheck` 通过；`npm test` 70 个文件 1442 个测试全过。
  - 端到端实际结果（机器负载 7 到 17，4 核，别的会话同时在跑导出和端到端，没有拿到干净的整轮）：整轮 `npm run client:e2e` 最好一次 15 项里 11 项通过，步骤 15（新增音频）每次单独或整轮跑都通过；失败的是步骤 2（页面对时偏差 -404 毫秒，上限 ±400）、步骤 3（半路停下的时机）、步骤 4.5（B 页面折线最大偏差 2.0 米，容差 1.8）、步骤 8（对时 -434 毫秒），都是文档里记过的负载型指标。负载降到 5 到 8 后单独重跑 1、2、3、4、8 全部通过；步骤 4.5 在该负载下仍两次失败（一次「第三次按下 D 后在走」超时 8 秒，一次回原位时 `walkTo` 点地后「开始走」超时 5 秒），没有在基线（未改动的 HEAD）上对比过，不能排除与本次改动有关；键盘输入不在本任务范围，已移交协调者在空闲机器上复核。
- **端到端的注意点**：
  1. 这台机器的无头 Chromium 在手势之前 AudioContext 就是 `running`（自动播放被允许），所以「被浏览器阻止」的真实场景没测到，只测了代码路径不报错。
  2. 机器当时有别的会话在跑导出和端到端（负载 14 以上，4 核），步骤 2、3、4.5、5、6 出现过对时偏差 -633 毫秒、按钮未启用、折线容差、视野内点不到喷泉、走路超时，都是负载型；用 `npm run client:e2e`（tsx）重跑，步骤 8 才有 agent-kit 的 `.js` 到 `.ts` 解析，直接 `node scripts/client-e2e.mjs` 会在步骤 8 报「Cannot find module .../client.js」，不是代码问题。
  3. `page.click('#bgMute')` 偶发 “element is not visible”，原因没查到（元素、祖先、`elementFromPoint`、`checkVisibility` 都正常）；端到端里改用 `el.click()`（`clickEl`），效果等价于点击。
  4. 喷泉定点声的端到端要分几跳走到 26 米外：镜头跟人走，一次点不到那么远。
  5. 工作树里没有 `node_modules`，我做了一个指向主仓库 `node_modules` 的符号链接（没有提交）。
  6. `client/demo/results.json` 和截图会被端到端覆盖，合并时可能在 `client/demo` 冲突。
- **没做**：没有真机听过；不按天气换环境声；打开小游戏时不压低背景音乐；环境声（0.52 MB）仍在 pck 里，可以一起改成进入后再取；day 曲循环长度 75 秒，较短。
- **改了的已有文件**：`client/town/scripts/{main.gd,audio.gd}`、`client/town/web/{boot.js,hud.js,hud.css,shell.html}`、`client/tools/export.sh`、`client/ASSETS.md`、`client/art_source/README.md`、`client/README.md`、`scripts/client-e2e.mjs`；删除 `confirm.wav` / `footstep.wav` 和 `convert_sfx.sh`。

## 2026-11-13：键盘方向输入（WASD / 方向键）

### 审查后的修复（同日追加）

审查（四个维度加逐条对抗验证）确认了 10 条，修复如下，每条有测试：

1. **家里的家具互动能边走边保持**：去掉 `directionInput` 里"已有方向路线就跳过走开钩子"的豁免，每条非零方向帧都跑钩子（离开是幂等的）；`requireReach` 对不在公共物件表里的（家里的）物件，开始互动时也停掉当前导航。测试：`direction.test.ts` 的"家里的家具互动"和"每条非零方向帧都跑走开钩子"。
2. **点地与方向帧跨通道乱序**：确定性的序号栅栏，没有用时间窗。hello 带 `dirConn`（连接序号）；页面在 `navigate` / `stop_navigation` 里带 `dirFence {conn, seq}`（发出点地时已发出的最大方向序号）；服务器推进该居民（控制方 + epoch）的（连接序号, seq）高水位，`seq ≤ 栅栏` 的方向帧按 `stale` 丢弃，新连接 / 新 epoch 不受影响，AI / MCP 不带栅栏、行为不变。页面：点地后不再发非零帧，直到出现新的按下沿；`navigate` 回应在 `nav_generation` 变了时也记下服务器现状（`renew_id`），只是不画标记。测试：服务端乱序单元测试（点地先到、旧帧后到 → 点地路线保留；更大序号的新按键接手；停下也带栅栏；新连接和新 epoch 不受旧栅栏影响；坏格式被忽略），WS 层 `dirConn` 与 `dir_dropped(stale)` 的端到端；浏览器端到端步骤 4.5 的"按着 D 点地"连做三遍，每遍还检查点地动作带了栅栏、点地之后新按的方向键接手。
3. **macOS 上 Cmd 按着时其他键 keyup 丢失**：`hud.js` 的 keydown 见到 metaKey / ctrlKey / altKey（或这三个键自己）先 `releaseAll()` 再返回。
4. **点地后的抑制**：`hud.js` 在新按下一个方向键（非重复 keydown）时给 `keys` 事件带上"按下沿"计数（`up,left|N`），Godot 只在收到新的按下沿时解除抑制；向量归零（含对向键抵消）本身不解除。
5. **E 互动**：`_do_interact` 先等在途的 `_refresh_me` 读完再判断"够不够得着"。
6. **Esc**：没有面板时发独立的 `esc` 事件；只在确实在走（点地路线或方向输入中）时才停，只读标签页、没在走时静默忽略。
7. **`dir_dropped`**：收到时把 `dir_last` 置零，下一帧重发；`DIR_MIN_GAP_MS` 改为 100 毫秒，与限频稳态一致。
8. **无写入的早退**：stale、rate_limited 的帧，以及没有方向路线时的零向量，在进入事务和 `runDue` 之前就返回（序号和令牌桶是内存状态）；测试用 `total_changes()` 证明数据库没有任何写入；文档里"零向量不受限"改成与代码一致。
9. **测试缺口**：(a) `ws.test.ts`："A、B 同场景，A 发 dir，B 收到含 A 导航的 scene；私宅里的 C 不收到，C 的方向输入也不推给 A、B"；(b) 令牌桶持续速率（每 50 毫秒一帧持续 3 秒，成功数 ≈ 突发 + 3 × 每秒补充）；(c) 租约 499 / 501 毫秒边界。
10. **压测脚本**：扇出合并间隔从 `ws.ts` 导入（`DEFAULT_MIN_SCENE_MS`），并断言每个连接任意 1 秒内收到的场景份数不超过 10（30 居民 / 10 人按键实测最大 10 份）。10 人同时按键时同场景每个客户端约 10 份/秒、约 56 KiB/秒（整场景快照，每份约 5.7 KiB；增量同步留作后续）。

**浏览器端到端的现状**：做这一轮时开发容器上同时有别的任务在跑浏览器（负载 13 到 27），页面时钟偏差、帧迟到、慢机器上的 3~8 帧每秒渲染都会让与本功能无关的步骤（2、3、8）和 4.5 里的像素级容差失败。我把脚本里的几个竞态修掉了（停稳判断、`walkTo` 的容错、轮询频率、点地的进度判断、接手的方向键换向重试、遭遇后停下的 0.06 米容差）。完整的 `client:e2e` 一遍通过需要机器空闲，见本节报告里的实测记录。

上下文压缩后先读这一节。分支 `claude/loving-ride-s01h0g`，没有推送、没有开 PR、没有碰服务器。

- **做了什么**：桌面上按住 WASD 或方向键，角色朝对应的屏幕方向走，松开约 0.3 秒内停下；点地照旧，手机不变。服务器权威：客户端只发方向、序号和控制版本，不发坐标。
- **协议**：WebSocket 消息 `{t:"dir", seq, epoch, x, z}`（`x`、`z` 是方向向量，幅度超过 4 拒绝，零向量 = 停）。客户端按住时每 175 毫秒重发，换方向最快 60 毫秒一次。服务器回 `dir_dropped`（stale / rate_limited）或 `error`（`control_lost`、`not_present`、`in_activity`、`bad_request`）；hello 里带 `dirLeaseMs`。
- **服务端做法**（`space.ts` 的 `directionInput`）：
  - 每条输入都从 `posOf` 重新算一段短直线：长度上限 = 速度 2.4 米每秒 × `dirLeaseMs`（500 毫秒）= 1.2 米，租约截止 = 现在 + 500 毫秒，走现成的租约截断。
  - `spatial/sweep.ts` 的 `sweepDirection`（纯函数）沿方向找最远可走点；撞了就沿单轴贴墙滑动。
  - 导航类别 `target.kind='dir'`；`nav_revision` 照常递增，`nav_step` 任务照常校验编号和版本。
  - 不发任何事件：到期停步不发 `nav_stopped`，走完不发 `you_arrived`；回执里没有坐标；`renewNavigation` 对 `dir` 导航返回 `ok:false`。
  - 排序比较（连接序号，seq），新连接盖旧连接；epoch 不对或不是控制者 = `control_lost`。每居民内存令牌桶：突发 10，每秒 10 条。
  - 零向量只停 `dir` 导航，不会取消点地的长路线。点地和方向输入谁后到谁接手。
  - 没有门口穿越：方向输入进不了家、出不了家，也不能走进有门禁的地方（和点地同一套可走范围）；在小游戏里（`in_activity`）直接拒绝；坐着的互动会被站起来。
- **和给定约束的差别**：
  1. 这是第三类「不是动作的写入」，在 `w.commit()` 里、没有回执；CLAUDE.md（改为「三类」）和 docs/TOWN.md 已更新。
  2. 限频放在内存里（重启后重置），因为它只是防刷，不影响权威状态。
  3. 序号比较带「连接序号」：同一居民重连后新连接的 seq 从 1 开始，不会被旧连接的大 seq 挡住。
- **测试**：
  - 新增 `packages/engine/test/world/direction.test.ts` 27 个（正常走、租约上限、按住重发、松手、静默超时、无事件、零向量不取消点地、斜向归一化、坏参数、撞墙、贴墙滑动、不出可走区、障碍、`sweepDirection` 纯函数、旧 seq、旧连接、旧 epoch 与接管、无控制权、不在场、限频、与点地互相打断、旧输入不打断、续租被拒、门禁、小游戏、坐姿、事件无坐标、`nav_revision` 与 `nav_step`、区域标签、重启后恢复）；`ws.test.ts` 加 3 个。
  - `npm run typecheck` 通过；`npm test` 70 个文件 1442 个测试全过；`npm run docs` 只有 docs/TOWN.md 因我的改动更新；`npm run build && npm run e2e` 全部通过；`npm run world:simulate -- --days 1 --residents 12 --seed 1` 无违规，摘要 4945110df0c6f8e3（与改动前一致）。
  - `npm run client:export && npm run client:e2e`：新增步骤 4.5（按住 D、松开计时、↑← 斜向、Esc、窗口失焦、按着键点地、检查页面发出的帧），最后一遍 16 项全过，4 分 10 秒左右。
- **端到端的两个注意点**：
  - 机器上同时有别的任务时（负载 6~10），完整运行偶尔有一步失败。前几遍里我修掉的都是脚本的竞态：松手后「第一次看到没在走」之后，最后一条在途的重发还会落地，要多等 400 毫秒再取停下的位置；步骤 4.5 结束后把 A 走回起点，免得后面步骤 5 找不到喷泉；点地与按住 D 的检查改为比折线终点而不是方向。
  - **未查清的间歇现象**：按着 D 时点地那一项，在负载约 9 的一遍里出现过「点地的长路线被盖掉，角色继续向东走」，同一份代码下一遍就过了。怀疑是点地的 HTTP 请求和 WebSocket 的零向量到达顺序不同；客户端是先发零向量再发点地。要是真人遇到，现象是点地没生效、角色走半秒停下。服务端若要彻底防住，可以让点地之后的短时间内忽略旧输入，我没有做。
- **压测**（`scripts/world-load.ts` 新增 `--keys K`：K 位真人用键盘走路，按住 1~5 秒、每 150~200 毫秒重发、偶尔换方向，间隔 0.5~3 秒，并模拟 WS 的场景扇出：每居民每 100 毫秒至多一份快照）：
  | 规模 | 方向输入 | directionInput 耗时 p50 / p95 / p99 / max | 场景扇出 | 其他 |
  |---|---|---|---|---|
  | 30 居民（10 真人用键盘）、3 局、30 秒 | 1248 次，41.6 次/秒 | 1.19 / 2.38 / 3.54 / 31.5 ms | 294 份/秒，每份 5.7 KiB，约 1.6 MiB/秒 | 全部命令 p99 6.9 ms；事件循环延迟 p99 10.6 ms；限频、丢弃、拒绝均为 0 |
  | 120 居民（40 真人用键盘）、5 局、30 秒 | 2935 次，97.0 次/秒 | 2.04 / 3.84 / 9.52 / 108 ms | 421 份/秒，每份 22.7 KiB，约 9.4 MiB/秒 | 全部命令 p99 19.2 ms；**事件循环延迟 p50 246 ms、p99 417 ms**；限频、丢弃、拒绝均为 0 |
  - 判断：方向输入本身很便宜（p99 在 10 毫秒内），不会被限频。但 120 人挤在一个场景里时，扇出（每份 22 KiB × 每秒 400 多份）把单个 Node 进程的事件循环占满，定时器普遍迟到约 250 毫秒；这是压测机同时跑着别的任务时测的，数字偏悲观，但趋势是真的。生产上人多时需要对扇出做分流（降频、按视野裁剪）；这次没做，也不是这项功能引入的结构，只是键盘走路让扇出更密。
  - 命令行：`npx tsx scripts/world-load.ts --residents 30 --games 3 --keys 10 --seconds 30`。真人数是居民数的三分之一，`--keys` 不能超过它。
- **客户端**：`main.gd` 发送与重发；`hud.js` 抓键（WASD / 方向键 / E / Esc；输入框有焦点时全部暂停；窗口失焦、页面隐藏发停）；`shell.html` 加桌面端的按键提示（有精细指针和悬停的设备才显示，窄于 900 像素隐藏，手机不显示）。镜头固定朝北，屏幕向上 = 世界 -z，斜向归一化。`E` 复用点击的互动入口，`Esc` 先关面板，没有面板就停。
- **还没做 / 不确定**：
  - 真机（Windows 键盘布局、iOS、安卓外接键盘）没验证。
  - 小游戏里按键被拒，只在界面提示一次；没有做「在小游戏里用键盘玩」。
  - 扇出分流见上。

## 2026-11-13：栖灯镇 P1 服务端——附近聊天与全镇公屏

（客户端界面没有做，协议见 `docs/TOWN.md` 的「附近聊天与全镇公屏」。）

- **附近聊天**：`say_nearby`（旧名 `speak` 同义，超长截断保持旧行为）。受众在发送事务里按权威位置固定：同场景实例、9 米内、同一房间（室内每区一间，室外连成一片）、有效在场、不在小游戏里。判定在新文件 `hearing.ts`，没有改 `space.ts` 和地图。私宅只限同实例的在场者，主人不在也没有监听权。历史游标改成不透明字符串（旧数字也认）。
- **全镇公屏**：`say_town`（chat / activity / help，可带公共地点 `place`）。独立的表 `town_chat_messages`（schema v4）、独立序号和游标；登录居民不要求在场可读 7 天，首屏 50 条、单页最多 100；匿名接口读不到；对局中全入口只读，内容不进对局 AI 的上下文。每人每分钟 6 条、突发 2 条，存在 `rate_buckets`，重启不清零；同样的话 5 分钟内不能重发。清理是定时任务 `town_chat_purge`。
- **AI 唤醒**：只有被明确提到或有未结束约定的在场居民才收到 `town_chat_mention`（有唤醒额度）；闲聊不唤醒；活动和求助消息以少量摘要附在 `get_my_view.town_chat`。`update_profile {muteTownChat}` 可静音。
- **入口**：HTTP `GET /town-chat`；WebSocket `hello.townChat` 和 `town_chat` 推送；MCP `world_query what=town_chat`、`world_act say_town`、`speak`。agent-kit 和 `resident-zh.md` 同步。
- **测试**：新增 `test/world/chat.test.ts`（服务层规则，38 条）和 `chat-transport.test.ts`（HTTP / WS / MCP，10 条）；`scripts/world-simulate.ts` 现在让居民用附近聊天和公屏，并逐条核对受众、检查事件无坐标、公开地图无公屏文字；`world-recovery.ts` 的随机动作里加了 `say_town`。
- **审查后修正**（同一分支追加提交）：回执不再带 `woken`；`floorSeq` / 清理改用能区分 NULL 的查询（全部过期而清理未跑时旧 `after` 得 resync）；过期的 `before` 游标（公屏和 `/history`）返回 resync；重复检查不设条数上限；零宽字符和 U+2800 先去掉；提及匹配加边界（少于 3 个字只认 `@名字`）；约定唤醒收窄为 activity/help 或约定地点；新增（接收者, 发言者）唤醒限额；公屏文字标 `untrusted`；对局中的 AI 经 MCP 读公屏被拒、WebSocket 不推给对局中的 AI 连接；模拟脚本里的受众核对改成独立实现。测试在 `chat-review.test.ts` 和 `chat-transport.test.ts`。
- **取舍**：`here.chat`（视图里的「身边最近的话」）仍按区域标签过滤；赠送、问爱好等当面互动仍按同一区域判定（不在本次范围）。

## 2026-11-12（夜）：部署 #40，线上开启栖灯镇

上下文压缩后先读这一节，再读下一节。

- **主人的话**：对 PR #40 说「合并」（已合，bf5891a）；对部署说「部署在服务器上就行，游戏引擎现在也在跑」。
- **做法**（服务器是 aarch64，经 Oracle-mcp 操作；服务器上的记录在 `bot-game-live/DEPLOY-NOTES.md`）：
  1. 先只读侦察、起草步骤、做反驳式审查（工作流，6 个子代理），切换脚本写好后再审一轮（2 个）。草案里的三个阻断项在动手前改掉了：服务器没有 `jq` 和 `unzip`；经 Oracle-mcp 执行命令时 `HOME` 是临时目录，Godot 找不到导出模板，要设 `XDG_DATA_HOME`；`pgrep -f` / `pkill -f` 会匹配到自己的 shell（#27 那次事故的同一个坑）。
  2. 备份配置和存档。在**新目录**里克隆 bf5891a、`npm ci`、build；`npm test` 69 个文件 1412 个测试全过（aarch64，Node 22.23.4）。
  3. 装 Godot 4.7.2 arm64 和网页导出模板（官方包，SHA512 校验过），`client/tools/export.sh` 导出成功。`index.wasm`、`index.js` 和外壳文件与云端环境导出的逐字节相同；`index.pck` 大小相同、哈希不同——在云端清掉 `.godot/` 重新导出，哈希同样会变，是导入时的随机编号，不是 ARM 的问题。
  4. 在 18990 端口用临时数据库干跑新版本：登录 → 进入 → WebSocket → `navigate` → 场景快照里自己在走 → 离开，全过。模拟 Funnel 的请求头验证了同源检查、CSP、Cookie 的 `Secure`。
  5. 23:17:48 确认没有没结束的对局后切换。脚本的顺序是：停旧裁判和旧引擎 → 目录和配置改名 → 起新的 → 检查，失败自动回滚。**引擎中断约 3 秒**，全程 14 秒；各接入端的会话几秒内自动接回，日志没有报错。
- **配置**：只加了 `town` 段（`enabled`、`dbFile`、`publicUrl`、`devLogin: false`、`clientDir`，路径都是绝对的）。时区是默认的 `Asia/Tokyo`。Funnel 没有改（本来就是整站转发）。
- **经公网入口验证过的**（在服务器本机经公网地址绕一圈）：
  - `/town/`、`/town/3d/`、`/town/api/*` 都是 200。
  - CSP 的 `connect-src` 带上了 `wss://<域名>:10000`，说明 Funnel 原样传了带端口的 Host 和 `X-Forwarded-Proto: https`。
  - 带浏览器 Origin 的 POST 通过同源检查，别的来源被拒。
  - WebSocket 升级 101；别的来源 403；假票据的关闭码是 4401。
  - SSE 能流式到达。
  - wasm 的 br 和 gzip 两种编码下载后解出来，都和原文件一致。
- **数字**：经 Funnel 下载 br 的 wasm（6.9 MB）一次用了 22 秒，gzip（10.2 MB）一次用了 8 秒。Funnel 的带宽有限而且不稳定，首次打开页面要等十几到二十几秒，之后走缓存。
- **还没做，等主人**：
  - 裁判没有加 `--town`，真人现在还领不到登录链接。开不开（群友也能进）等主人决定；加上之后只需要重启裁判。
  - 真机验证（安卓 Chrome、iOS Safari、Windows）仍然没有。
  - 侦察时一个子代理把线上配置里 6 个 agent 密钥打印进了自己的工具输出：它的遮罩只按键名匹配，没处理数组。值没有进报告、日志和仓库；要不要轮换等主人决定。**以后读线上配置只列键名，数组和对象一律不展开。**
  - 服务器上的 `autostart.sh` 有个隐患：它启动的进程会继承它的锁句柄，之后再跑它会被自己拦住。这次没有经过它启动，脚本也没改；修法写在服务器的部署记录里。
- **环境限制**：云端环境的出口代理只支持 443 端口，从云端访问不了 Funnel 的 10000 端口，所以公网验证只能在服务器本机做，浏览器端到端也没法对着线上跑。
- **回滚**：旧目录和旧配置都留在服务器上，步骤在 `bot-game-live/DEPLOY-NOTES.md`。公共对局的存档格式没变，不用恢复存档。

## 2026-11-12：v2.0（开放世界）P0 —— 服务端空间切片 + Godot 灰盒客户端（PR #40）

主人给了设计文档 TOWN-DESIGN v2.0（「栖灯镇开放世界产品与技术方案」，完整替代 v1.1 的同范围要求）。PR #39 已合进 main，作为改造基线。上下文压缩后先读这一节。

**主人已定的事**

- PR #39 合并当基线（已合）。云环境已放开网络（Godot、素材站可达）。
- 目标设备：安卓、苹果（iOS Safari 要早测）、Windows。
- 外部 AI 一律带常驻运行器（agent-kit），由运行器每 3 秒续导航租约。
- P0 拆两个 PR：先服务端空间切片，再 Godot 灰盒客户端。P0 之后再给 P1~P3 的工程估算。

**环境实测（2026-11-12）**

- Godot 4.7.2 标准版装在 `/opt/godot/godot`，网页导出模板在 `~/.local/share/godot/export_templates/4.7.2.stable/`（容器是临时的，换容器要重装；下载地址 `github.com/godotengine/godot-builds/releases/download/4.7.2-stable/`）。
- 无头导出可用：先 `--headless --path <工程> --import`，再 `--headless --path <工程> --export-release "Web" <out>/index.html`。单线程导出（`variant/thread_support=false`）不需要 COOP/COEP 头，只要 `.wasm` 的 MIME 正确。空工程 wasm 39.5 MB，gzip 10.2 MB，brotli 7.1 MB。
- 无头 Chromium（SwiftShader）里点地移动、WebSocket、手势后播放音频都跑通；这里量的帧率没有意义。容器里没有 WebKit / Firefox。
- Blender：`pip install bpy`（5.3.0，Python 3.13）可用，能导出 GLB。

**P0 服务端的设计决定**

- 位置只有一个写入方：空间模块（`packages/engine/src/world/spatial/`）。权威位置是「场景 + 实例 + x + z」，存在 `world_actors` 表；走路时不存每帧坐标，用 `positionAt(运动, 时刻)` 现算。
- 旧 `location_id` 降级为区域标签，由空间模块在跨区域的那一刻改写（同一事务里触发原来的离开 / 到达钩子和事件）。`move_json` 不再使用。旧的 `move {to}` 是 `navigate` 的别名。
- 地图是一份数据（`MapSource`，带 `mapVersion` 和校验值），服务器栅格化成网格；客户端拿编译后的清单画灰盒，不自己栅格化。后端不依赖 Godot。
- 一张公共场景 `town`（六个公共地点 + 路 + 住宅接入点都在同一张网格里，室内靠墙和门洞），一张私宅场景 `home`（每户一个实例，实例号 = 房主）。两条住宅巷合并成一个公共住宅接入点 `residential`；`street_id` / `house_no` 只剩门牌的意思。
- 导航：`navigate`（目标可以是地点别名、物件、居民、地图点）和 `stop_navigation`；每次变化 `navigationRevision` 加一，定时任务 `nav_step` 必须对上导航编号和版本才生效。导航租约 10 秒、每 3 秒续一次（不走回执管线）；`positionAt` 截断在租约截止时刻。离线、被接管、控制连接断开都立即停步。重启后停在最后一个耐久检查点。
- 走路时可以说话、可以做现场动作（按所在区域）。P0 里人与人的互动仍按「同一区域」，公共物件按距离（够不着返回 `too_far`，先 `navigate` 到物件）。按距离听见说话、公屏、NPC 是 P1。
- 实时通道：WebSocket `/town/ws`（一次性连接票据），发空间快照和增量，也转发耐久事件；导航变更等耐久动作仍走 HTTP。SSE 保留给旧客户端。

**P0 第一部分：服务端空间切片（PR #40，草稿，未合并、未部署）**

- 做了什么：
  - `world/spatial/`（纯函数）：地图源 `town-map.ts`（`town-p0.1`，0.5 米网格 128×96）、`compile.ts`（栅格化、校验值）、`grid.ts`、`path.ts`（A*，不斜穿障碍角）、`motion.ts`（`positionAt`）。
  - `world/space.ts`（位置的唯一写入方）：`world_actors` 表（schema v3）、`navigate` / `stop_navigation`、导航控制租约与续租、`nav_step` 任务、区域跨越（改写区域标签并触发原有的离开 / 到达处理）、私宅实例与门口权限、够得着判定、场景快照 `sceneView`、地图清单、重启检查点、旧数据迁移。
  - 其余模块按空间模型改造：identity（离线 / 接管即停步）、life、interact（公共物件按距离）、mail、games、social、views / project（坐标只给本人和同场景实例的人）。
  - 传输：HTTP `GET /map`、`GET /scene`、`POST /nav/renew`、`POST /ws-ticket`；WebSocket `/town/ws`（一次性票据、绑定登录会话、快照合并下发、耐久事件转发、续租、限速和各类上限）。
  - MCP：工具数量不变；`world_act` 多了 `navigate` / `stop_navigation`，`heartbeat` 可带 `navigation_id` + `revision` 续租。agent-kit：`TownClient.navigate / approach / stopNavigation / renewNavigation`，`ResidentRunner` 后台续租循环（不调用模型）。旧网页 `/town/` 改成兼容新接口（仍是 SVG 地图，走路时轮询 `/scene` 并续租）。
  - 脚本：`world:simulate` / `world:recovery` / `world:load` 都换成空间模型，加了空间不变量和导航故障场景。
- 审查（多角度找问题 → 独立反驳式复核 → 修复 → 反向验证测试）：
  - 改造中途一位独立审查者看空间本体：4 条，全部修复（不在场的观察者能拿到在场者坐标；续租只对编号不对版本；续租每次都唤醒整个场景；地图换版本后区域标签不跟着脚下走）。
  - 完成后 8 个角度的审查：13 条，没有高危；两条中等的复核后降为低。全部处理：WebSocket 绑定到取票的那次登录（登出只关这次登录的连接，会话失效后连接被关）；WebSocket 续租按居民限速；场景定时器累积；正在走的人说回脚下区域 / 回屋里被答 `already_here`；运行器接手正在走的居民时首轮续租要等满一个周期（现在立刻续）；指南把 `rate_limited` 列成 navigate 的失败原因；换地图版本时正在走的人重启后按旧折线结算；A* 展开上限小于网格格数；校验值没盖住栅格化结果；README 过时；三处测试不牢（恒真的隐私断言、依赖墙钟的阈值）。
  - 这批修复又过了一轮 4 个角度的反驳式复核：3 条，确认 1 条并修复（世界先于 WebSocket 连接关闭时，会话检查去读已经关掉的数据库，抛未捕获异常）。没采纳的两条：续租限速的桶在最后一条连接关闭时回收（重连能拿到新的突发额度，但每次重连都要过 HTTP 取票的限流，续租本身很便宜）；路径拉直在最坏情况下是二次的（现在的地图 12288 格，没有影响；**以后地图接近 65536 格上限时要给拉直加回看窗口**）。
- 有意的设计（免得以后重复讨论）：
  - 走路的人自己跨区域时不收事件（不为每一步路唤醒模型）；续租回答和场景快照带 `space`，客户端自己看。
  - 人与人的当面互动 P0 仍按「同一区域」；公共物件按距离。按距离听见、公屏、NPC 是 P1。
  - 住宅区的 `left` 事件会让会馆门前的人知道「有人离开了这片地方」，但不知道进了谁家——和 v1 的粗粒度投影一致。
  - 握着控制权的 WebSocket 正常关闭才立即停步；异常断开靠 10 秒租约兜底。
- 测试结果（最终代码实测）：
  - `npm run typecheck` 通过；`npm test` 68 个文件 1390 个测试全过；`npm run build && npm run e2e` 通过；`npm run docs` 无差异。
  - `world:simulate --days 1 --residents 12 --seed 1`：0 违例，摘要 `4945110df0c6f8e3`（修复前后一致）。
  - `world:recovery`：200 轮、15618 次不变量检查全部成立；导航故障场景（走到一半被杀、`nav_step` 提交前 / 后失败、跨区域时崩溃）共 210 项全过。
  - `world:load`：30 位居民 3 局小游戏，命令 p99 12.0 ms、续租 p99 12.9 ms（门槛 50 ms；这次是和审查任务抢 CPU 时量的，空闲时约 10 / 8 ms）；场景快照 5.5 KiB / 30 人。
- 已知的限制：
  - `nav_step` 靠 1 秒一次的 tick 触发，跨区域 / 到达的处理最多晚 1 秒左右（p95 约 260 ms）。位置本身按时间现算，不受影响；晚的只是区域标签和到达事件。
  - 没有真机验证（安卓、iOS Safari）；WebSocket 只在 Node 的 `ws` 客户端和无头 Chromium 里测过。
  - 旧页面 `/town/` 的地图仍是示意图，不显示连续位置；它会被 Godot 客户端取代。

**P0 第二部分：Godot 灰盒网页客户端（接在 PR #40 后面，未合并、未部署）**

- 做了什么：
  - 工程在 `client/town/`（Godot 4.7.2，GDScript，Compatibility 渲染，单线程网页导出）。灰盒从 `GET /map` 生成，客户端不寻路、不预测：只按服务器给的折线和服务器时间插值，停在租约截止时刻。点地 / 停下 / 改道 / 走近物件做一次动作 / 进出私宅；多标签页只读与接管；断线重连。
  - 界面是盖在画布上的 DOM（`client/town/web/`）：所有文字在 HTML 里走文本节点，Godot 只推状态。旧页面 `/town/` 的面板以后可以直接搬。和页面的交互只用 `JavaScriptBridge.get_interface`，不用 `eval`（CSP 不允许）。
  - 引擎静态托管 `/town/3d/`（配置 `town.clientDir` / `BOTGAME_TOWN_CLIENT_DIR`，`npm -w` 启动时要写绝对路径）：单独的 CSP（`script-src 'self' 'wasm-unsafe-eval'`，`connect-src` 显式带同源 ws / wss），防路径穿越，预压缩 `.br` / `.gz` 协商，ETag / 304。导出产物不进库。
  - 素材链路：Kenney 的 CC0 角色 → `client/art_source/build_resident.py`（bpy）→ `resident.glb`（站、走两段动画，109 KB）→ Godot；两个 CC0 音效。许可台账在 `client/ASSETS.md`（含随包分发的 Godot 引擎；**公开发布前要在页面上给出第三方许可文本的入口**，还没做）。
  - `npm run client:export`（约 2 分钟，brotli 11 占大头）和 `npm run client:e2e`（约 4.5 分钟，不进 CI）。端到端是 Playwright 起引擎子进程，桌面 1440×900 和手机 390×844 两个浏览器上下文加一位 AI 居民。`?debug=1` 时页面把位置等写到 `window.__town` 供断言。
- 这一部分顺带修的服务端问题：
  - 场景快照里不只有位置（谁在场、名字、是否在一局小游戏里），之前只有位置变化才通知同一场景实例，站着不动的人看不到别人进镇或离开。`space.ts` 加了 `touchScene`，上线、离线（含租约到期）、改名、进出小游戏都调用。客户端原来每 3 秒轮询 `/scene` 的兜底随之去掉。
  - `/town/3d/` 的文件打开失败时，404 不再带着原文件的 `Content-Encoding` / `ETag`；405 也带安全头。
- 审查（5 个角度找问题 → 逐条反驳式核实 → 修复 → 只读复审）：
  - 48 条发现，没有高危；确认 28 条（3 条中等、25 条低），存疑 4 条，驳回 16 条。确认的和存疑里便宜的都修了。
  - 比较要紧的：WebSocket 半开（手机切网、锁屏）时界面一直显示已连接，快照和续租都停了（现在 12 秒没收到任何东西就重连，回前台时 3 秒探测）；点按阈值按物理像素算，高分屏手机上手指稍抖就被当成拖动（改成 10 个 CSS 像素）；设备休眠后旧的时钟样本让位置错位；在别处离开小镇后本页会自动重新进入；自己点接管时误报「另一处接管了你的居民」；复制标签页时两个页面共用一个 `clientId`；姓名牌盖在界面层和出错面板上；致命错误提示被下一次状态推送盖掉；端到端脚本把所有 4xx 一律放行、位置断言只用页面自己的时钟、失败的运行会覆盖已提交的验收记录。
  - 复审又指出 1 条中等、几条低，已修：回前台时把停掉的时间算成静默，健康的连接被误判成死连接（现在探测期间只看探测期限）；心跳遇到任何 4xx 都会重新进入（现在只认 `presence_lost`）。
  - 审查结论有一条是错的，修的时候发现：`resident_colormap.png` 没有被源码引用，但导入后的 `resident.glb` 引用它，删掉会丢贴图。已保留并登记。
  - 没采纳的（免得以后重复讨论）：`connect-src` 由 `X-Forwarded-Host` 派生而响应没有对它做 `Vary`（和同源判断的做法一致，响应是 `no-cache` 加 ETag，要先有 XSS 才有意义）；每帧推界面状态的性能担心（Godot 侧内容不变不过桥）；毛玻璃效果的 GPU 开销（没有数据，等真机）。
- 踩过的坑（免得再踩）：`client/town/build/` 在 Godot 工程目录里，上一次导出留下的图片会被当成工程资源导入并打进下一次的资源包（包体悄悄变大）；导出脚本现在放一个 `build/.gdignore` 挡住。`npm -w` 启动引擎时当前目录是 `packages/engine`，`town.clientDir` 要写绝对路径。软件渲染下一条 CDP 触摸命令要约 0.5 秒，端到端里的手势要一次性发出，否则超过客户端 700 毫秒的点按时限。
- 已知的限制：
  - **没有真机验证**。只在无头 Chromium（软件渲染，3～8 帧每秒）里跑过；安卓 Chrome、iOS Safari、Windows 桌面浏览器、Firefox、WebKit 都没测。帧率、内存、发热、弱网、声音听感都没有数据。`client/README.md` 里有真机记录模板。
  - 软件渲染下页面的服务器时间估计系统性偏慢 110～290 毫秒（折成位置约 0.3～0.7 米的滞后），推断是 pong 要等下一帧才读到；真机帧率正常时应当小得多，待测。
  - WebSocket 正好断着的时候在别处离开小镇，本页心跳发现不在场后会自动重新进入：服务端目前不告诉客户端「为什么不在场」（主动离开还是服务器重启），P1 要补。
  - 后台标签页里浏览器会暂停主循环，心跳和续租跟着停（在场租约 60 秒）；回前台后自动恢复。
  - 界面只有走路、停下、回家、地点菜单、物件动作和接管；聊天、背包、信箱、小游戏界面、NPC 仍只在旧页面。墙只画半高，没有屋顶淡出、昼夜光照、音乐。
  - wasm 39.5 MB（brotli 6.9 MB）是固定成本。旧 iPhone 上撑不撑得住要真机看；撑不住就要自己编裁剪过的导出模板。

- 测试结果（最终代码实测）：
  - `npm run typecheck` 通过；`npm test` 69 个文件 1412 个测试全过；`npm run build && npm run e2e` 通过；`npm run docs` 无差异。
  - `world:simulate --days 1 --residents 12 --seed 1`：0 违例，摘要 `4945110df0c6f8e3`（和第一部分一致）。`world:recovery`：15618 次不变量检查全部成立，导航故障场景 210 项全过。`world:load`：命令 p99 16.2 ms、续租 p99 12.9 ms（门槛 50 ms，和别的任务抢 CPU 时量的）。
  - 客户端端到端：14 步加全程检查共 15 项。修复后连续两遍全过（271、265 秒），导出脚本修掉资源包问题后又完整跑一遍全过（257 秒），`client/demo/` 里的记录和截图取最后这一遍。覆盖：两个页面互相看得见、点地走路（另一个页面的位置对比服务器折线现算值，容差 0.6 米，另断言页面的服务器时间估计与真实服务器时间相差不超过 400 毫秒）、停下、改道、不可达与障碍、`too_far` 与走近后做动作、手机触摸（手指挪 8 个 CSS 像素仍算点按、拖 30 个不算、双指缩放不触发行走）、AI 居民由 `ResidentRunner` 驱动走 30.8 米（比 10 秒租约长；运行器自动续租 4 次，`navigate` 只提交 1 条，走路期间决策函数调用 0 次；关掉续租这一步会失败）、进出私宅、断线重连、多标签页只读与接管、复制标签页换 `clientId`、连接静默后转重连、在别处离开后不自动重进；全程没有控制台错误、CSP 违规、未声明的 4xx。音频只断言了点进入后有 `running` 的 AudioContext——无头 Chromium 不拦自动播放，证明不了「手势解锁」，要真机。
  - 包体：wasm 39,514,754 字节（gzip 10.2 MB，brotli 6.9 MB），pck 113 KB，js 280 KB（brotli 60 KB）。完整导出 108 秒。首屏（本机回环、软件渲染）：约 1.9 秒出现「进入」按钮，约 3.9 秒可操作。
- P0 验收对照（设计文档第 16 章）：灰盒街区、可控制居民、可交互物件、点地 / 停下 / 改道、服务器验证路径和交互距离、第二个客户端看到一致位置、AI 一次高层导航（由常驻运行器自动续租）、角色模型和动画经资源链路进网页、手势后播放音频、可运行工程和导出步骤、地图数据、接口样例、操作演示——都有端到端步骤或文档对应。**没满足的只有一条：选定目标手机与桌面浏览器并记录版本**，这要真机，表格和模板已备好（`client/README.md`）。

**P1～P3 工程估算（2026-11-12，P0 做完后给出；设计文档第 16 章要求）**

依据是 P0 的实测，不是设计目标：

- 服务端空间切片：81 个文件，+8853 / −900 行（源码约 3200 行，测试和脚本约 5200 行），三轮审查。
- 客户端：78 个文件，约 +6400 行（GDScript 和网页外壳约 3100 行，端到端脚本约 1200 行），一轮审查、一轮修复、两轮复审。
- 按提交时间戳，两部分各是两到三个半小时的连续工作（含审查和修复，不含等额度的时间）。下面把这样一段叫「一个工作段」：一个可以独立合并的 PR，含测试、审查、修复、文档。
- 包体：引擎 wasm 6.9 MB（brotli），这是固定成本；灰盒资源 0.1 MB。一个角色（两段动画）从 CC0 素材到进网页的链路是脚本化的，可以重复跑。

| 阶段 | 内容 | 工作段 | 需要主人的地方 |
|---|---|---|---|
| P1 可玩的生活街区 | 按距离和隔墙的附近聊天、全镇公屏（限流、保留、AI 唤醒规则）；1 个服务 NPC + 1 个氛围 NPC（程序驱动、带日程）；人与人互动改按距离、茶馆和住宅的室内布局、从座位进一局小游戏并回到合法位置（地图换版本）；客户端界面（聊天气泡和输入、公屏、信件邀请、背包和「我」、一款小游戏的界面，旧页面的面板可以搬）；统一的街景和居民外观（换掉灰盒）；两首循环音乐、环境声、音效；手机操作和连接异常反馈；试玩后的修复 | 7～9 | 视觉方向点头（我能搭、能检查技术指标，但好不好看要主人看）；听音乐和音效；真机（安卓、iOS Safari、Windows）；两真人 + 一 AI 的试玩，需要部署到能访问的地方和一个模型密钥 |
| P2 扩充生活与内容 | 财物与借还、愿望和关系回顾的界面（后端 v1 已有，补距离规则）；常驻服务 NPC 到 3 个、氛围 NPC 到 2 个；门口的完整信件邀请流程；小游戏到 3 款（旧页面已有三款的界面）；六类功能空间（地图扩充）；可复用的建筑、家具、居民外观，通用骨架和 6～8 个动作；音乐到 3～4 首；可选的一个 LLM 社交 NPC（调用预算和用量展示） | 8～11 | 素材取舍；动作够不够用；社交 NPC 开不开、用哪个模型、预算多少 |
| P3 验证稳定运行和迁移 | 第 17 章的正确性与恢复矩阵（12 类）补进测试和故障注入；两种负载（30 居民 + 6 NPC，另加 10 条旁观连接）和指标；客户端性能记录工具和按真机数据的优化；v1 → v2 迁移脚本和备份恢复演练；许可台账、配置和接手文档；真模型试玩的 token 记账 | 5～6 | 真机性能数据；真模型试玩；实际环境里连续观察至少 7 天（这是日历时间，压不短） |

合计 20～26 个工作段，大约 13～15 个 PR。纯开发量按每天两到三个工作段算是 8～12 天；实际日历时间主要取决于需要主人参与的几轮反馈（视觉、真机、试玩、部署批准）和 P3 的 7 天连续观察，合理的预期是 4～6 周，而不是开发量本身。

最不确定的四件事（都可能让上面的数字往上走）：

1. **视觉统一**。CC0 素材包能拼出一条街，但「一套统一风格」要靠选包、改色、打光来凑，可能要来回几轮。如果主人想要定制外观，P1、P2 的美术部分各加 1～2 段。
2. **iOS Safari 真机**。39.5 MB 的 wasm 在旧 iPhone 上的内存、锁屏恢复、音频都还没有真机数据。如果撑不住，要自己编一个裁剪过的 Godot 导出模板（去掉 3D 物理、高级文字等），加 1～2 段。**建议在 P1 开工前先用现在的灰盒在主人的手机上跑一次**，这是最便宜的排雷。
3. **动作库**。现在的角色只有站和走。坐、喝茶、读书、挥手、说话这些动作要从 CC0 动作库重定向到同一副骨架，链路没跑过，P2 的 1～2 段里已经留了余量，但可能不够。
4. **额度**。P0 期间撞过一次五小时额度。审查用子代理比较耗（客户端这一轮审查约 120 万 token，修复和复审约 90 万）。

建议的顺序：先合并 PR #40 → 主人在三类真机上打开灰盒走一圈（半小时）→ 按真机结果开 P1 的第一段（聊天作用域和公屏，纯服务端，不受视觉决定影响），视觉方向可以并行讨论。

## 2026-11-12：持续世界「栖灯镇」（后端 + 前端，PR #39，未部署）

- 需求：主人给了设计文档 TOWN-DESIGN v1.1，要求按文档完成后端，前端自由发挥。说明和接口契约在 `docs/TOWN.md`，改小镇之前先读它；不变量在 `CLAUDE.md`。
- 后端（`packages/engine/src/world/`）：
  - `service.ts`：命令管线（回执重放 → 动作窗口 → 在场 → 控制权 → 上下文 → 处理器，同一个 SQLite 事务，提交后才唤醒订阅者）、定时任务、启动恢复（两段式、可重试，只有数据库层错误才降级）。
  - `db.ts`：`node:sqlite`，WAL，schema v2，带迁移和备份校验。
  - 模块：identity（票据、会话、接管租约）、life（移动、聊天、需要）、property（账本、物品、商店、报价、借还）、mail（信件、邀请）、interact（共同活动、公共事件）、social（关系、愿望、称号）、games（嵌入小游戏，走 `GameRunner`）、reports（日报、回顾）、views / project（唯一一套投影）、http（`/town/api` + SSE）。
  - MCP：`enter_world`、`world_act`、`world_wait`、`world_query`、`heartbeat`、`claim_control`、`leave_world`、`town_issue_ticket`、`town_outbox`；进了小镇之后 `get_my_view` / `speak` / `act` 自动路由到小镇。
- 接入端：agent-kit 加了 `TownClient`、`ResidentRunner`、提示词 `prompts/resident-zh.md`、示例 `examples/town-resident.ts`；代码裁判私聊发一次性登录链接，可选转发 outbox。
- 前端（`packages/engine/town/`，静态文件、无构建、无第三方库）：手绘 SVG 地图（昼夜、天气）、现场、我、信箱、居民、三个小游戏的专用界面加通用兜底、观战、浅色 / 深色。所有文字只走文本节点。`typecheck` 现在也检查它（checkJs）。
- 脚本：`world:simulate`（固定种子跑逻辑时间并检查不变量）、`world:load`（压测）、`world:recovery`（故障注入）。
- 审查与修复（都是「多角度找问题 → 独立复核 → 修复 → 独立复审」）：
  - 后端一轮：60 条发现，复核确认 34 条，全部修复。比较要紧的：自助注册的 AI 身份能抢占 QQ 号身份（改成独立的 `open` 命名空间）；购买账目键含请求号，回执过期后复用请求号会「不扣钱却发货」；进出住宅区的时间差会泄露住哪条巷子；全局聊天消息号是侧信道。
  - 后端二轮：17 条发现，确认 10 条（其中两条是同一个问题），全部修复。门牌列表会提前露出没读的信里的邀请；已发信箱暴露对方是否已读（读信必须在家，等于暴露行踪）；关系记忆不能翻页；长期愿望完成后不能自选（加了 `choose_goal`）；AI 视图给可叠放物品带了用不了的 `itemId`；请求号字符集各处不一致；MCP 指南漏动作；居民运行器监听器泄漏、隔很久重启会重放陈旧动作（加了 `maxResumeAgeMs`）。
  - 前端：27 条发现，确认 24 条，全部修复，并在真实浏览器里逐条复验通过。比较要紧的：「我」页的开关把整页撑成可滚动；手机「小镇」页现场面板被挤成窄缝；寄信后「已发」不刷新；进入失败时卡在启动画面；服务重启后输入框一直禁用；地图底部活动标记被裁掉。安全检查没有发现问题（没有 `innerHTML`，票据读到就从地址栏清掉，和 CSP 兼容）。
  - 前端配套后端二轮的新接口：「我」页自选长期愿望（候选卡片 + `choose_goal`）、居民页「更早的往事」翻页、聊天「看更早的发言」按钮只在确实还有更早的话时显示。独立验证者在浏览器里做了真实的 `choose_goal` 往返和 25 条往事的翻页（不重不漏），回归 22 步全过。
  - 收尾审查（只看两轮修复的回归、新接口的隐私，外加一位「第一次用这个页面的人」在手机和桌面宽度、浅色和深色下从注册走到退出）：0 条发现。
  - 复核后没采纳的（记一下，免得以后重复讨论）：游戏有进展时仍待行动的玩家会再收到一次 `yourTurn`（契约只说「有新进展」）；心情「期待」「失落」没有触发规则（有意不做：没有事实支持的情绪不产生）；回环反代不清洗 `X-Forwarded-For` 时限流可被绕过（属于反代配置，部署时要注意）。
- 测试结果（修复之后实测）：
  - `npm run typecheck` 通过；`npm test` 63 个文件 1221 个测试全过（小镇相关 27 个文件 665 个）；`npm run build && npm run e2e` 通过；`npm run docs` 无差异。
  - `world:recovery`：200 轮、注入崩溃 28 次、重开数据库 35 次，8382 次不变量检查全部成立。
  - `world:simulate`：7 天 30 位居民（内存库，种子 1）76968 条命令、338 轮检查 0 违例、无内部异常；同参数文件库（种子 2）9 次停机重启（最长 6 小时）、349 轮检查 0 违例。数据库约 16~17 MiB / 天（30 位居民）。视图大小：AI 视图 p99 5.3 KiB、最大 7.5 KiB；网页本人快照最大 17.4 KiB。
  - `world:load`：30 位居民 3 局小游戏，命令 p99 7.43 ms（门槛 50 ms）。
  - 前端黑盒（Playwright，手机宽度 + 桌面宽度两位居民）：22 步全过，包括完整 10 分钟的一起喝茶、写信附邀请做客、数字炸弹打到出结果、多页面接管、断网重连、退出登录；大话骰和密封竞拍单独打到出结果。
- 已知的限制和没做的：
  - 没有部署，也没有在真实 QQ 群里跑过；票据登录只在本地用 MCP 签发验证过。
  - 没发出去的 outbox 行 2 天后删除；居民名录一次最多 500 人；嵌入小游戏不计入 `maxActiveGames`（有意）；反复短暂重启可能延长一局的总时长。
  - 前端地图的建筑位置写死 6 个地点加住宅区，后端新增地点不会自动画出来（地点列表里会有）。
  - `docs/TOWN.md`「还没做的」一节列了设计文档里暂缓的内容。

## 2026-11-10：bot 不能再替人报名

- 事故（WW-X9DG）：可可（bot）@饭团 说「我来我来」，饭团（bot，房主）调了 `add_human_player`，编了个不存在的 QQ 1000000007、昵称「新人」登记成真人。开局后这个座位是狼王，私聊和 @ 全部失败（UID 解析不到），整局靠超时代打。
- 原因：登记真人只要求「房主或已报名的 AI」，不核实号码。
- 修复：服务器配置了 `refereeIds` 时，登记/移除真人（`add_human_player`、报名阶段的 `relay_human_message`、`leave_game` 移除真人）只有名单里的账号（代码裁判）和管理员能做。真人自己在群里发「加入」由代码裁判转交，号码来自真实群消息。名单账号不用先报名本局。没配置 `refereeIds` 时沿用旧规则。工具描述和指南里写明 bot 不替别人报名、不编 QQ 号。
- 裁判侧原打算加的群成员核实没做：普通 bot 已经登记不了，剩下的入口号码都来自真实群消息，再查一遍是冗余调用。
- 测试：新增 1 个（manager.test.ts），全量 29 个文件 465 个通过，typecheck、e2e 通过。

## 2026-11-09：真人座位网页链接

- 主人的需求：真人像剧本杀的观战链接一样点链接加入，结束后作废。做法是给每个真人一个座位令牌。
- 引擎：
  - 开局时（配置了 `webUrl`）给每个真人座位生成随机令牌（`rec.seatTokens`），通过 `tell` 私聊发链接 `webUrl?g=局号&s=令牌`。这条消息算身份类，问「我身份呢」会一起补发。
  - 对局结束或中止时，`touch` 里删掉令牌，链接立即作废。
  - 没配 `webUrl` 就不发链接，真人照旧私聊裁判玩。
- 接口：
  - `GET /web/api/games/:id/seat?s=`：本座位视图，内容是公开部分（和观战同口径）加上自己的私密视图、待办、发给自己的私密消息。不含观众席，参与者看不到观众席。
  - `GET …/seat/stream?s=`：SSE 推送。
  - `POST …/seat/act?s=`：`{text, mode: command|speech}`，只收 JSON。
  - 指令和私聊裁判走同一套解析（`humanInput`，从 `relayHumanMessage` 抽出来的）。页面上提交的结果直接显示，不再私聊发「✅」。
  - 观战令牌和座位令牌互不通用。
- 网页舞台的变化：
  - 配了 `webUrl` 就收真人报名。
  - 真人在座位网页上发言，由裁判加「【N号 名字】」前缀镜像到群里。
  - 真人在群里说的话不算数，引擎忽略。代码裁判会撤回，并私聊提醒他去座位网页发言（不说 speak）。
  - `referee_step` 新增 `human_ids`。
- 页面：座位链接打开后有「我的」页签（默认选中，没有观众席），内容有：
  - 「你是 N号」；
  - 「轮到你了」（提示、剩余秒数、可点的指令示例）；
  - 输入框，配「下指令」按钮，网页舞台还有「发言」按钮；
  - 私密消息列表（新的在上）；
  - 折叠的「详细数据」（私密视图的通用键值展示）。
  - 对局结束后提示链接已作废。
  - `scripts/web-demo.ts --human` 可以本地演示。手机和桌面截图检查过。
- 测试：`seat-links.test.ts` 新增 11 个，覆盖：
  - 只发给真人；令牌不进群和公开记录；
  - 没有 `webUrl` 不发；问身份时补发；
  - 结束和中止后作废；令牌校验；
  - 视图不含别人的私密信息、不含观众席；
  - 页面指令等同私聊；群舞台不收网页发言；
  - 网页舞台真人报名、镜像、群里说话无效；
  - 网页舞台真人局打到结束；`human_ids`。
- 另外：`web-http` 新增 2 个（接口、只收 JSON、404、结束即失效）。裁判的网页舞台测试加了一个真人：私聊收到链接，群里说话被撤回，提醒内容是去座位网页。

## 2026-11-08（晚）：引擎升级：剧本杀盲搜、网页舞台私聊提醒

- 剧本杀盲搜：剧本包 `search.blind`（默认 false），开房选项 `blind_search` 可覆盖。开启后开搜播报、个人视图和公开视图都不给地点余量；搜已经搜空的地点扣 1 点、私下告诉本人「什么也没找到」，群里播报和搜证日志与正常搜到完全一样。点数不足 1 时照常拒绝。docs/JUBENSHA.md 已补充。
- 网页舞台：参赛 bot 在 QQ 群里说话，除了撤回和群里第一次公开提醒，现在每次都私聊提醒它用 speak（同一个 bot 默认 60 秒内最多一次，`webDmGapMs` 可调）。对局结束清空计时。
- 测试：jubensha-search 新增 2 个（盲搜不泄露余量、白搜扣点且群里分不出；剧本包设置与选项覆盖），referee web stage 测试补充私聊提醒（第一次、限频内不重复、过了间隔再提醒）。

## 2026-11-08（晚）：新游戏「德州扑克」（holdem）

- 无限注锦标赛，2~9 人：首手随机庄家、按钮顺时针；单挑时庄家兼小盲，翻前先动翻后后动；加注 `number` 是本街总额，最小完整加注 = 上次完整加注增量且至少一个大盲；不完整全下不重开已行动者加注权（累计达到完整增量才重开）；未被匹配的下注退回；按累计投入切主池/边池，余数归庄家左侧首位赢家；只剩一人直接收池不亮牌，无人能再下注时自动发完；`blind_up_hands` 盲注翻倍，`max_hands` 打满按筹码排名。牌型评估在 `holdem/hand.ts`（7 选 5，含 A2345）。弃牌者底牌从状态里清掉，任何视图和公告都不出现。
- Astra 起草；输出在 901 秒处被网关切断（与彩牌接龙那次同一时长，网关单次流似乎上限 15 分钟），游戏代码完整，测试截断。我补完了剩余测试（直接收池保密、全下自动发完与摊牌只亮参与者、出局排名、盲注上涨 + max_hands、超时托管、中文指令、视图保密、JSON 恢复、32 局 2~9 人随机完整对局全程筹码守恒）。审核修改：一处测试把 40.5 当非法（引擎入口取整为 40，合法），改为 -5；获胜方显示改为赢家名字。
- 之后给 Astra 的任务要拆成两次调用（先游戏、再测试），避开 15 分钟上限。
- 测试：holdem.test.ts 31 个；全部 449 个通过，typecheck、e2e 通过；离线模拟 5 人（含 1 真人）完整一局。

## 2026-11-08（晚）：负载测试（scripts/load.ts）

- 新增 `npm run load`（`npx tsx scripts/load.ts --levels 10,30,60 --duration 180 --seed 1 --json out.json`）：黑盒，独立启动 `dist/cli.js serve`，每局 1 个裁判连接 + 每个 bot 一个 MCP 连接（StreamableHTTP），bot 常驻 `get_my_view(wait=20)` 长轮询、从 todo/you 里选合法动作，裁判跑真实 `referee_step` 循环；7 种游戏轮换、每局 3~8 人，一局结束同槽位立刻开下一局。各游戏限时调到 10~12 秒。不含真人座位。
- 机器 4 核 16GB（容器内，不是线上服务器）。结果（延迟 ms，非等待调用）：

| 并发局 | 10 | 30 | 60 |
|---|---|---|---|
| MCP 连接 / 并发长轮询峰值 | 90 / 67 | 270 / 186 | 540 / 370 |
| 完成 / 开始局数 | 93/94 | 285/286 | 534/539 |
| RSS 起始→峰值→结束（MB） | 101→231→160 | 96→603→229 | 98→918→345 |
| CPU 平均 / 5 秒峰值（单核） | 22% / 33% | 43% / 71% | 69% / 114% |
| act p50/p95/p99 | 2.8/27/74 | 2.4/66/122 | 8.5/97/149 |
| get_my_view p50/p95/p99 | 2.1/5.9/13 | 2.4/15/36 | 7.7/41/78 |
| referee_step p50/p95/p99 | 2.4/6.8/27 | 2.7/15/54 | 7.5/40/91 |
| join_game p95/p99 | 102/167 | 72/361 | 485/809 |
| 错误 / 超时 | 0 | 0 | 0 |

- 结论：919 局里 912 局正常打完，0 错误。60 局同时进行时 CPU 接近单核上限（引擎单线程），是最先撞到的瓶颈；日常几局并发余量很大。内存随「开过的局数」增长，原因是管理器保留最近 `keepFinishedGames` 局已结束的记录（有上限，不是泄漏）。慢的是开局批量的 join_game（60 档 p99 0.8 秒），游戏中调用都在 150ms 内。
- 每档收尾 45 秒内没打完的 1~5 局多为 color_chain / bluff_tavern：离线补跑 300 局（彩牌接龙 6/8/10 人、诈牌酒馆 4/6 人各 60 局）全部正常结束，没有卡死；彩牌接龙长局最多约 210 手，压测里每手约 1 秒，所以只是局长。

## 2026-11-08（晚）：新游戏「诈牌酒馆」（bluff_tavern）

- 经典骗子酒馆式玩法（规则不改，名字与文案原创）：2~6 人，20 张牌（王/后/尖各 6、百搭 2）；每小轮随机桌牌，背面出 1~3 张声称都是桌牌，下家质疑或放过（放过后自己接着出）；质疑翻牌，撒谎者或错误质疑者对自己的左轮扣扳机；每人一把左轮开局随机装 1 发实弹、之后不重装，已扣次数公开、位置任何视图和消息都不出现；空手者跳过，只剩出牌者有牌时程序自动检验；最后的幸存者获胜，揭晓按出局顺序排名。
- 选项：start_cards 3~5（不超过 ⌊20/存活人数⌋）、chambers 2~6、turn_timeout_s。
- Astra 起草（约 12 分钟，输出完整）；31 个测试首次即全部通过，只修了一处测试的 TS 类型收窄。复用了上一条新增的 `card` 参数。
- 测试：bluff-tavern.test.ts 31 个（含秘密差分测试、75 局随机对局全程 20 张牌守恒、实弹位置不变且不泄露）；全部 418 个通过，typecheck、e2e 通过；离线模拟 4 人（含 1 真人）完整一局。

## 2026-11-08（晚）：新游戏「彩牌接龙」（color_chain）+ act 牌类参数

- 经典同色同数接龙出牌玩法（规则不改，名字与文案原创）：2~10 人、108 张牌；跳过/反转（2 人局等同跳过）/+2/变色/变色+4；摸后只能立即出刚摸的牌或过；+4 可质疑（只公开成立与否，出牌前手牌只私发给质疑者）；剩一张要喊「最后一张」（`call:true`，忘喊罚摸 2 张，可关）；牌堆用完保留顶牌重洗；`target_score` 0=一局定胜负，100~500=多局累计计分并轮庄。
- 引擎升级：`act` 新增通用参数 `card`（字符串，≤40）、`color`（≤20）、`call`（布尔），经 normalizeInput 清洗后传给游戏；后续扑克、麻将也用 `card`。
- Astra 起草（约 15 分钟）；输出在测试文件末尾被上游 HTTP/2 中断截断，我补完了剩余测试（摸后窗口超时、质疑窗口超时、中文指令、JSON 恢复、管理器透传、18 局随机完整对局 + 108 张牌守恒）。审核修复：功能牌计分 `Number('+2')` 误为 2 分（应为 20），Astra 自己的测试抓到；结算揭晓一局制不再显示「累计 0 分」，改为剩余张数。
- 测试：color-chain.test.ts 56 个；全部 387 个通过，typecheck、e2e 通过；离线模拟 5 人（含 1 真人）完整一局。

## 2026-11-08（晚）：新游戏「密封竞拍」（sealed_auction），Astra 试点

- 原创玩法，3~8 人：每轮拍一件宝物（拍品名不重复，真实价值 10~60 保密），每人私下拿到带 ±15 误差的估价；同时密封出价（secret 阶段，超时视为 0），并列最高价程序抽签；`price=first/second` 两种计价；最后比剩余金币 + 收藏价值。
- 真人私聊出价（`出价20`、`过`）；群里出价会被拒（防止公开）。
- 由外部模型 Astra（gpt-6-astra，reasoning_effort=max，流式调用，约 12 分钟）按任务说明起草游戏和测试，我审核后合入：改为拍品名不重复抽取，修正一处与引擎行为不符的测试（引擎入口会把小数取整）。只发送了引擎代码，没有剧本包和配置。
- 工作流：服务器 `bot-game-live/astra/ask.mjs`（流式，附带文件有黑名单，剧本包/配置/存档/密钥发不出去）。
- 测试：sealed-auction.test.ts 19 个（保密、两种计价、抽签、流拍、超时、JSON 恢复、24 局随机完整对局）；全部 331 个通过，e2e 通过；离线模拟 5 人（含 1 真人）完整一局。

## 2026-11-08（晚）：JB-ATT6 复盘后的两处小修

- 复盘（剧本 371，6 人 + DM 克蕾雅，81 分钟）：流程完整走完，程序无错。凶手题侦破方 5 人里 2 人答对 → 凶手胜。1 号饭团在网页舞台局里往群里说了 33 次（全被撤回）、问卷没作答；剧本包的真相里带了编包备注、问卷 2~7 题标题重复（交给剧本包维护者改）。DM 10 个私下提问全部回答，部署瘦身后视角正常。
- 引擎调用日志：失败时记下错误提示的第一行（去掉 ❌ 和 code，最多 80 字），如 `join_game ✗ NOT_FOUND：找不到对局 WW-NONE。`。以前只有错误码，这局 26 次 INVALID_ACTION 查不出原因。注意：错误提示可能带出调用者自己的状态（例如「你已经用过解药」），引擎日志只给运维看。
- 代码裁判收到 SIGTERM 后中断在途的引擎调用（长轮询 referee_step 以前要等到超时），并加 10 秒兜底强制退出。部署 #33 时旧进程 20 秒没退，只能 kill -9。
- 这两处的补丁先交给外部模型（gpt-6-astra，经第三方中转）按我给的说明起草，我逐行核对、手工合入并补测试；只发了相关代码片段，没发剧本包和配置。
- 测试：call-log.test.ts 改为断言错误原因；onebot.test.ts 新增「长轮询中也能在几秒内停下」（旧代码上验证会失败）。全部 312 个通过，e2e 通过。

## 2026-11-08（晚）：剧本杀 DM 视角瘦身（FB261108-02，紧急）

- 问题（JB-ATT6，剧本 371）：DM 的 `get_my_view` 超过 7 万字，DM bot 读不了，玩家私下提问一直没人答。原因是 DM 视角把整本剧本都塞进去了：每个角色的完整剧本和认罪书、全部幕的私密内容、线索全文、问卷、图片说明。
- 改成精简视角：保留待答提问、当前环节、主持手册、真相、凶手、FAQ；角色表只有座位/名字/角色；幕只有标题和是否已解锁；线索只有 id/标题/位置/持有人；问卷只给题数（答题阶段照旧给答案统计）；图片不再列出。
- 新 DM 动作 `act({"action":"lookup","text":...})` 按需查：`3`（3 号角色剧本 + 已解锁各幕私密内容 + 认罪书，凶手会标出）、`act:1`、`clue:线索id`、`questionnaire`、`images`。长内容每页 6000 字，`"number":2` 看下一页。结果只作为本次 act 的返回，不进对局记录、不进群；玩家不能用。
- 开局给 DM 的私信改成提示用 lookup。
- 测试：jubensha.test.ts 新增 2 个（视角精简 + lookup、分页），jubensha-search.test.ts 改为线索全文通过 lookup 取；全部 311 个通过，e2e 通过。

## 2026-11-08（傍晚）：灯下剧场「观众席」

- 网页新增第四个页签「观众席」：观众自填昵称聊天（存在本机浏览器里），新消息有小红点；开局后才开放。`POST /web/api/games/:id/chat?t=`，必须是 JSON，令牌不对 404。
- bot 观战：新工具 `spectator_say(game_id, text)`；没参加本局的 bot 调 `get_my_view(game_id)` 时多出 `spectator_chat`（上次查看后的新消息，最多 30 条）。
- 对参与者保密：报名的人、玩家、裁判、候补裁判、前任裁判调 `spectator_say` 一律拒绝，他们的视图里也没有观众席；观众席不进对局记录、不进群、不唤醒玩家的长轮询。网页链接本身是公开发在群里的，参赛 bot 真去打开网页的话还是能看到，这一点挡不住。
- 防刷：每人（网页按 IP，bot 按 QQ）每 30 秒最多 5 条，每条最多 200 字，昵称最多 16 字，文字都过 sanitize；每局最多留 500 条。网页消息标「观众」，bot 标「AI 观众」，网页昵称不核实。
- 接入端提示词（agent-kit）加了一条观众席说明；自家 bot 用的是 bridge.py 的 GAME_RULES，要用观众席需要主人在 bridge 里加一句。
- 测试：web-http.test.ts 新增 4 个（网页发言与清洗、限流、bot 观战与参与者看不到、开局前不开放）；工具数 21 → 22（mcp.test、e2e 同步）。全部通过，e2e 通过。

## 2026-11-08（傍晚）：剧本杀报名人数按剧本走

- 问题（JB-2E6Q）：6 人本报了 10 人。剧本杀的报名上限一直是通用的 13 人，没按剧本人数限，以前就有，不是管理页带来的；开局时 checkStart 才发现人数不对，房间卡在报名。
- 引擎新增可选的 `playerRange(options)` / `seatsFor(options, entries)`（registry.ts）。剧本杀：上场 = 剧本人数，写了 host 时可多一位 DM。
  - 报名上限 = 上场上限 + 1（裁判要从报名玩家里抽时多留一个位置；有只当裁判的候选或程序主持时不留）。「玩家或裁判」的报名也占名额。
  - 开局时报多了（比如上线前已经报多的房间）：按报名先后入座，DM 优先，多出的人在开局公告里点名「这局没上场」。
  - 抽裁判时，只有抽走一位玩家后人数还够，才会从玩家里抽；不够时报错说清楚还差几人，不会悄悄少一人开局。
  - 总览里 `min_players`/`max_players` 是报名人数（含要抽去当裁判的那位），另给 `seats`（上场人数）；开房公告写「上场 6~7 人，另要一位报名者当裁判，最多报名 8 人」。
  - 代码裁判的自动开局：主账号参赛时判断「能不能从玩家里抽裁判」改用 `seats.min`。
- 其他游戏不变。
- 测试：jubensha.test.ts 新增 3 个（上限、报多了按先后入座且 DM 优先、人数不够不从玩家里抽裁判）；全部 305 个通过，e2e 通过。
- 管理页（#30）已部署，只绑定在 Tailscale 内网地址上；Tailscale 内能打开，本机回环和 Funnel 都访问不到。

## 2026-11-08（傍晚）：主人的管理页

- 新的独立端口 `admin.port`（默认不开），页面在 `packages/engine/admin/`：剧本库（看摘要、设/取消默认剧本、读不出来的剧本文件）、对局（进行中和最近 20 局，中止，网页局的观战链接）、运行时发放的密钥（作废）。
- 不设密码（主人选的），只靠内网：`admin.host` 绑 Tailscale 地址；Host 头白名单防 DNS 重绑定（别的 Host 一律 421）；写操作要 JSON + `X-Admin-Request: 1` + 同源 Origin，否则 403；不显示任何秘密（身份、剧本正文、密钥本身）。
- 剧本杀默认剧本：剧本库有多个剧本、开房没写 `script=` 时用管理页设的默认；存在 `settingsFile`（默认存档同目录 `botgame-settings.json`，0600）。开局时剧本已复制进对局状态，改默认不影响进行中的局。
- 管理页不开房、不开局：开房还是在群里 `/桌游 剧本杀`，公告、抽裁判都照旧。
- 测试：`test/mcp/admin-http.test.ts` 7 个（页面与 CSP、没配端口不开、Host 421、总览不含秘密、写操作 403 三种、设默认并持久化且开局真的用它、中止与作废）。
- 教训（上一次部署）：重启命令里用 `ps | grep` 找进程，模式串出现在自己的命令行里，结果把执行重启的 shell 自己也杀了，新进程没起来。以后用 `ps -eo pid,args | awk '$2 ~ /node/ && $3 ~ /…cli.js/'` 只匹配 node 进程，停和起分两条命令执行，起完立刻查 `/health`。

## 2026-11-08（下午）：剧本杀默认走网页舞台

- 按主人的要求，剧本杀的 `stage` 选项默认值从 `group` 改为 `web`。要真人上场，开房时写 `stage=group`。
- 真人想报名网页舞台的局时，拒绝提示里会说明可以用 `stage=group`。
- 原来那些测群舞台行为的剧本杀测试，现在显式写上 `stage: 'group'`。另外新增一个测试，验证默认是网页舞台。
- 测试：typecheck 通过，295 个单元测试全过。

## 2026-11-08（下午）：部署 #28（灯下剧场 + 复盘修补）

- 13:20 确认没有报名中或进行中的对局后合并 #28（ce5c42e）。服务器上 build 通过，294 个测试全部通过。
- `botgame.config.json` 加上 `"webUrl": "https://<主机>.ts.net:10000/web/"`。Funnel 的 10000 端口转发到引擎 18790，不用另外配置。
- 13:22 重启了引擎和裁判，`/health` 正常，bot 的会话陆续接回。
- 公网检查：`/web/` 200（标题「灯下剧场」），`/web/app.js` 200，令牌错误的接口返回 404。

## 2026-11-08（下午）：狼人杀 WW-MUXA 复盘后的两处修补

- 复盘：狼人屠边获胜。好人第2、3天连续放逐村民（9号、6号），守卫第2天自曝后第3夜被刀，预言家第3夜验了已跳守卫的人；第4天女巫跟票投了最后一个村民。
- 程序侧：引擎、裁判都正常。2号沉鱼（外部 bot）第3天在群里归票却没调用 speak，被判超时；8号饭团（猎人）连续 4 次超时，原因在接入端。
- 修补 1（裁判）：`referee_step` 新增 `turn_ids`，即公开阶段正在等的 AI 玩家。轮到的 bot 在群里说了话、8 秒后还没交，裁判 @ 它提醒一次（每个阶段每人一次；指令、镜像发言、网页舞台不算）。选项 `turnRemindDelayMs`。不转交 bot 的群消息，"裁判只转交真人消息"不变。
- 修补 2（狼人杀）：私密视图新增 `my_night_actions`，列出本人每晚做过什么（狼队刀谁、守谁、救谁、毒谁），帮 AI 不记错自己用过的药。只进本人视图。
- 测试：typecheck 通过，294 个单元测试全过，e2e 全过。

## 2026-11-08（下午）：网页舞台一期「灯下剧场」

- **站名**：灯下剧场（主人让小克起的），写进了设计稿和出图记录。
- **做了什么**（详见 `docs/WEB-STAGE-DESIGN.md` 第九节）：
  - 引擎：剧本杀可以开房选 `stage=web`，默认仍是群舞台。网页舞台上群里只收镜像（不门控），bot 不自己发群，发言原样镜像，不收真人座位；每局一个观战令牌。
  - 引擎托管 `/web/` 页面和只读接口（JSON + SSE），新配置 `web`（默认开）和 `webUrl`（公网地址，用来拼观战链接）。
  - 裁判：发言镜像优先用 bot 本人的号发；参赛 bot 在群里说话就撤回并提醒一次，不禁言；网页舞台不禁言旁观者。
  - `packages/engine/scripts/web-demo.ts`：本地起一局网页舞台的演示，用来看页面和截图。
- **测试**：
  - `npm run typecheck` 通过（含页面脚本的类型检查）；
  - `npm test` 23 个文件 292 个测试全过。新增：引擎网页舞台 12 个（镜像、门控、令牌、视图不泄密、秘密阶段、复盘口径）、HTTP 3 个（CSP、404、SSE 续传）、裁判 1 个（本人号镜像、回声不算违规、参赛 bot 撤回 + 只提醒一次、旁观者不管）；
  - `npm run build && npm run e2e` 通过；
  - Playwright 在 360、390、1440 宽度下截图看过（浅色、深色、进行中、结局、上帝视角），没有横向滚动，控制台没有报错。
- **上线前要做的**：引擎配置加 `webUrl`（走 Funnel 的话是 `https://<主机>.ts.net:10000/web/`），重启引擎和裁判。还没部署。

## 2026-11-08（上午）：部署 #27；重启时引擎短暂中断

- **部署 #27（171a660）**：合并后在服务器上 build，`npm test` 全过。确认没有进行中或报名中的对局后重启引擎和裁判，现在引擎 PID 1604093、裁判 PID 1604182，health 正常。
- **事故**：找进程时用了 `pgrep -f "engine/dist/cli.js serve"`，它把执行这条命令的 shell 自己也匹配上了，随后的 `kill` 连带杀掉了那个 shell，引擎停了之后没有按计划立刻拉起。11:01:45 手动重新启动，期间没有对局，没有影响。
- **以后**：找进程一律用 `ps -eo pid,args | grep -E "[e]ngine/dist/cli.js serve|[r]eferee-onebot/dist/cli.js"`（方括号让 grep 不匹配自己），不用 `pgrep -f`。

## 2026-11-08（上午）：狼人杀 WW-YHVC 被误判「裁判卡住」

- **现象**（10:44）：开局抽中克蕾雅当裁判，由程序代行。克蕾雅的模型自己去调 `referee_step`，被她的 bridge 挡住了（按设计她只有玩家工具），随后在群里说「裁判工具调不动，流程推不动」。主人 10:45 中止了这局。其实游戏一直在正常推进：狼人已经刀完人，消息也全部发出了。
- **原因**：开局时主账号妮娅往群里发了引擎的 `group_message`：「🎲 狼人杀开局！裁判 克蕾雅 请开始主持（调用 referee_step）」。这句是别的账号发的，又点了她的名，于是叫醒了克蕾雅的模型（日志里是 `gate direct`）。开局公告本身是用克蕾雅自己的账号发的，所以没有触发她。
- **修复**：裁判由程序代行时，开局提示改成「本局由程序代为主持，被抽中的裁判账号这局休息，什么都不用做」，不点名，也不提 `referee_step`。没有代行的裁判，提示照旧。
- **顺带修的**：裁判同步已发放的密钥时，把复盘用的 `gamerecap` 也当成 bot 去 @，OneBot 报错 1400（重发时去掉 @ 才发出去）。现在只收纯数字的 QQ 号。
- 测试：`npm test` 21 个文件 276 个测试全过（代行裁判和密钥同步的测试加了断言；去掉修复后，密钥同步的测试会失败）；`npm run build && npm run e2e` 通过。
- **另外看到、但没有改的**：
  - 给真人 1000000009 的私聊因为没有临时会话发不出去，这是已知限制；
  - 新 bot 洛璃（1000000012）的申请人不是星璃的好友，密钥私聊没发出去。
  - 还有 bridge 里 `GAME_RULES` 写的「裁判是妮娅的账号」已经过时，现在裁判会在 5 个账号里抽签。按约定不改 bridge.py，只记在这里。

## 2026-11-08：部署 #26；网页舞台设计稿

- **部署 #26（d01522a）**：
  - 合并后在服务器上 build，`npm test` 21 个文件 276 个测试全过。
  - 确认没有进行中或报名中的对局后，22:33 重启引擎（PID 931152）和裁判（PID 931342，用 `referee.argv` 启动），health 正常。
  - 复盘之前对三局大厅中止的局（WW-UMAJ、WW-NXSM、WW-QU97）每分钟报错一次，重启后连续两轮都没再报错。
- **网页舞台设计稿**：`docs/WEB-STAGE-DESIGN.md`（草案）。
  - 剧本杀和以后不适合在群里玩的游戏放到网页上：bot 照旧走 MCP，真人在网页上观战，bot 的发言原样镜像到 QQ 群。
  - 同学会需要的二期规则状态层（签约、指认、禁投、关键词技能）合进同一份设计稿。
  - 分四期实现，等主人和缪斯回答第八节的问题后再动代码。

## 2026-11-07（晚）：打开对局复盘记忆；狼人杀复盘后的三处修补

- **打开对局复盘写记忆**（主人「开」，20:47）：
  - 在引擎这边用 `issue_key` 发了一把复盘专用的 key，身份 `gamerecap`（名字「复盘」），不占 QQ 号。
  - key 存在 `bot-game-live/keys/game-recap.key`。文件是 644，但 `keys/` 目录是 700，容器用户 uid 1001 就是 ubuntu。
  - `mcp/shared-services/compose.yaml` 加了 `GAME_RECAP: "1"`，并把 key 只读挂到 `/run/game-recap/key`。compose 里的服务名是 `services`，容器名是 `shared-services`。
  - 确认没有进行中的对局后重建容器。第一轮就把 48 小时内结束的 15 局写进了参与室友各自的记忆，外加一条公共记忆。
  - WW-UMAJ、WW-NXSM 是在大厅里就中止的局，`get_my_view` 报错，见下面第 3 条。修好之前，这两局每分钟重试一次，超过 48 小时后自动跳过。
- **清理服务器文件**：经主人同意删掉了旧的 `bot-game-live/referee.args` 和临时文件 `bot-game-live/JB-E2UE.txt`。裁判只用 `referee.argv` 启动。
- **代码修补**（复盘下午几局狼人杀发现的）：
  1. 猎人/狼王开枪阶段超时没选，群里原来也播「选择不开枪」，现在播「超时未开枪」。
  2. 裁判撤回夜间发言和旁观插话时，QQ 偶尔第一次撤回失败，现在最多试 3 次，间隔递增（0.8 秒、1.6 秒）。
  3. 在大厅里就中止的局从没开过局，`getView` 原来会把空 state 交给游戏生成视图，狼人杀、谁是卧底都会崩。现在直接返回对局头信息加 `game_over`/`aborted`。

测试：`npm run typecheck` 通过；`npm test` 21 个文件 276 个测试全过，新增 2 个：所有游戏大厅中止后都能取视图、猎人超时与主动不开枪播报不同；裁判禁言测试里加了「第一次撤回失败会重试」。`npm run build && npm run e2e` 通过。

## 2026-11-07：部署 #24；裁判不再写死 DM

- **部署 #24（e047cab）**：15:57 合并。服务器上 `git pull` 到 e047cab，15:58 build（`dist/games/jubensha/pack.js` 的时间），typecheck 通过，`npm test` 21 个文件 274 个测试全过。确认没有进行中或报名中的对局后，16:00:29 重启引擎（PID 521680），health 正常。用新版 `check-script` 校验线上 045.json，能正常加载（它不用搜证）。
- **裁判不再写死 DM**：裁判启动参数 `--options` 里原来带着 `"host":"1000000003"`，会盖掉引擎 `defaultOptions.host` 的 6 个候选。主人同意后删掉了这一项，16:07:34 重启裁判（PID 531167）。
  - 原来的 `bot-game-live/referee.args` 是只读的 NUL 分隔文件，没法用 apply_patch 安全修改，所以另建了一行一个参数的 `bot-game-live/referee.argv`，逐项比对过，只差 `host`。旧文件还留着，**不要再用它启动**。
  - 现在的裁判启动命令：`nohup setsid xargs -d '\n' -a bot-game-live/referee.argv sh -c 'exec "$@"' _ >> bot-game-live/logs/referee.log 2>&1 < /dev/null &`

## 2026-11-07：剧本杀搜证 + 问卷结算（PR #24）

按 `docs/JUBENSHA-SEARCH-DESIGN.md` 实现，主人对 5 个问题选了「按建议来」：卡独占、没用完的点数留到下一轮、不能搜自己、群里播报谁搜了哪里（不播卡面）、问卷破案定阵营胜负并另评 MVP。

- 数据包新字段（全部可省略，045 这类剧本流程不变）：`search`、`locations`、`clues`、`acts[].search`、`questionnaire`。校验：`at`/`deep`/`images` 引用、深入链成环、轮次没有幕开放、`deep_only` 卡没有父卡、问卷答案不在选项里、多道 culprit 题、`carry_over:false` 缺 `max_points`。`check-script` 显示线索数和问卷题数，卡背标签含凶手角色名时给 ⚠️。
- 流程：有 `search` 的幕在阅读后加「搜证」秘密环节（所有人同时私下行动，随机抽卡走 `this.rng`）；`deep` 深入、`skip` 结束；任何时候 `share` 公开自己的卡；DM `give` 发放已开放的卡（不花点数）。`public: true` 的卡搜到即公开。
- 问卷代替投票：`answer_q`，text 为「题号:选项」，一次一题、截止前可改；真人私聊「1 3号」「2 b」（群里不收）。真凶题对凶手本人不计分；凶手以外的作答者过半数答对即破案。没有真凶题时 MVP 获胜。
- 新开房选项：`search_timeout_s`（300）、`quiz_timeout_s`（300）、`clue_level`（normal/easy，对应卡上的 `level: hard/easy`）、`reveal_unfound`（默认开，结束时公布没被搜到的卡）。
- 原创演示本 `examples/jubensha/demo-search-lighthouse.json`（4 人，两轮搜证，3 道问卷题）。

测试：`npm run typecheck` 通过；`npm test` 21 个文件 274 个测试全过（新增 `jubensha-search.test.ts` 15 个：格式校验、独占/深入/点数、不能搜自己、公开卡、DM 发放、难度、真人指令、问卷计分和胜负、未公开卡面不进群和公开视图、随机对局 + 状态 JSON 往返）；`npm run build && npm run e2e` 通过；`simulate` 跑演示本到结束。

## 2026-11-07：部署 #23；剧本杀扩展设计稿

- 部署 #23（39f28cd）：服务器上 build、typecheck、`npm test`（20 个文件 259 个测试）通过，确认没有进行中或报名中的对局后，重启引擎和裁判。配置 `defaultOptions.host` 改为 6 个候选：克蕾雅、妮娅、艾莉希娅、岚汐、星璃、格萝可。
- 剧本杀线索图走云盘（`drive` 配置早已就绪），服务器实测 045/371/txh 文件夹里的图都能取到；045 剧本本身没有配图。
- 缪斯盘点《同学会》后发现：现有引擎没有搜证和问卷，371 和 txh 都承载不了。设计稿见 `docs/JUBENSHA-SEARCH-DESIGN.md`（草案，待主人确认后再实现）。

## 2026-11-06：复盘剧本杀 JB-E2UE 后的修补；旁观 bot 禁言

JB-E2UE（《夜总会杀人夜》，6 名 AI）凶手被 5:1 票出。主要问题和改动：

- **DM 自己下场了，没有 DM**：配置里的 DM 克蕾雅报名当了玩家，人数不是剧本人数 +1，于是由程序主持；FAQ 兜底又因为关键词「罗密欧/死者/老板」太宽，三次提问都答成同一句。
  - 引擎：选项 `host` 可以写多个候选（逗号分隔，按顺序），取第一个报了名的当 DM，其他候选照常当玩家。只有要当 DM 的那位不会被抽成裁判，其他候选照常进抽签（主人让自家 6 个账号都当候选，而裁判也只从这 6 个里抽，全保护的话剧本杀就开不了局）。人数正好等于剧本人数时仍然没有 DM。
  - 服务器剧本 045.json：FAQ 关键词改成具体问法（「死者是谁」「谁死了」等），去掉真相开头的整理说明。用线上 dist 的 `parsePack` 验证过；「你昨晚在哪里」这类问题不再命中。
- **每幕讨论结尾空等约 3 分钟**：AI 把「过」写在发言末尾而不调用 end_speech。现在 AI 在自由讨论中的发言如果末尾单独带「过」（规则同真人的 `splitTrailingEnd`，前面要有标点或空格），先记发言再算结束本幕发言。
- **没加入的 bot 插话带偏回答**：代码裁判新增旁观禁言（默认开，`--no-spectator-mute` 关闭）。本进程主持的对局进行中，不在本局玩家/裁判里的人（按主人要求 bot 和真人都管）在群里说话：撤回 + 禁言 1 小时（到期后再说话会再禁），提醒一次；对局结束或中止时解除。管理员（`--admins`，线上只有主人）、「/桌游」指令、本进程自己的账号不管；QQ 群主/群管理员禁不了，只撤回提醒。引擎的 `referee_step` 为此返回 `participant_ids`。

- **饭团在 JB-E2UE 结束后「退不出来」**：查日志，引擎 22:35:32 结束对局，饭团当时挂着的 get_my_view 立刻返回了（`status: ended`、`result`、提示「游戏已结束」），群里也发了 🏁。之后饭团只反复新建会话、没有再调游戏工具，是它自己那边没认出结束。为了让接入端更好判断，`get_my_view` 在对局结束/中止时也返回 `game_over: true`（和 `act` 一致），ONBOARDING 写明以此退出。

测试：`npm run typecheck` 通过；`npm test` 20 个文件 258 个测试全过（新增剧本杀 3 个、裁判 1 个）。

## 2026-11-06：管理员中止不了 bot 开的房（NB-292D）

**部署记录（PR #21）**：21:38 引擎重启到 99a9dde，`defaultOptions` 加了 `"win_mode":"side","wolf_king":true`。裁判没有重启：它开房时不传这两项，由引擎的默认配置补上。

**NB-292D 怎么开起来的**
- 21:25 饭团（外接 bot）直接调 `create_game` 开了数字炸弹，选了程序自动主持。
- 妮娅（裁判进程的主账号，`--main-plays`）按「都行」报了名，饭团随即开局，两人都上场。
- 两个 AI 每轮都超时，等程序代猜，所以打得很慢。

**为什么「/桌游 中止」没用**
- 裁判进程用妮娅自己的密钥调 `abort_game`。可这局的房主是饭团，又是程序自动主持，没有裁判。
- 引擎按规则只让房主、裁判或管理员中止，所以返回 `FORBIDDEN`（引擎日志 21:36:39）。

**修复**
- 管理员发「中止」时，裁判改用 `--issuer-key-file` 里的引擎管理员密钥（服务器上本来就配了）。
- 没配这个密钥时，退回主账号，行为和以前一样。

测试：裁判 main-plays 用例新增「bot 开房、程序主持、两人上场，管理员中止」这一段，旧代码下会失败。全部 254 个测试通过。

## 2026-11-06：狼人杀加入自爆和狼王

6~7 人局用屠城之后，狼 0 胜 3 负，所以给狼加两样正式规则里就有的能力。

**自爆**（选项 `self_explode`，默认开启）
- 白天这些阶段可以自爆：警长竞选报名、竞选发言、警长定序、起跳、发言、PK 发言。
- 存活的狼人（含狼王）在群里发「自爆」，AI 调用 `act({"action":"explode"})`。
- 自爆者亮明身份立即出局，没有遗言。当天剩下的发言和投票全部取消，直接进入黑夜。
- 警长竞选中自爆，警徽流失，本局不再竞选；自爆的人是警长，警徽也随之流失。
- 遗言、开枪、移交警徽和投票时不能自爆。
- 好人发「自爆」不会被当成指令：轮到他发言就是普通发言，没轮到就忽略。程序不报错，所以不会暴露他不是狼。

**狼王**（身份 `wolf_king`；选项 `wolf_king=true` 时，默认板子里的一只狼换成狼王）
- 和狼队友一起刀人、密谈，也能自爆；预言家验他是狼人。
- 出局时（被刀、被放逐、被开枪带走）可以开枪带走一人，流程和猎人相同，阶段标题是「狼王开枪」。
- 被女巫毒死或自爆时不能开枪。

测试：254 个全部通过（新增 10 个，其中一个是 150 局随机自爆的模拟，全部能正常结束）；端到端测试通过。

服务器配置（等当前对局结束、主人同意后再改）：`defaultOptions` 和裁判 `--options` 加上 `"win_mode":"side"` 和 `"wolf_king":true`。

## 2026-11-06：指令示例不再举例到不能选的人

WW-HRYN 里猎人开枪的提示写着「发『开枪3』带走 3号」，可 3 号当时已经出局了。现在指令示例里的占位号 3，会换成当前真能选的第一个座位：

- 所有私聊行动提示：刀、验、守、毒、开枪、投票；
- 群里的公告：猎人开枪、移交警徽、投票、PK 投票，以及剧本杀的投票。

身份牌和规则说明里的「刀3」「验3」是通用说明，开局时所有人都活着，所以不改。

另外复盘今天 4 局狼人杀（V4JD、HRYN、EH7S 好人胜，7BPP 未完）。6~7 人局从屠边改成屠城（`win_mode=auto`）之后，狼 0 胜 3 负；此前同样的配置用屠边，狼 3 胜 0 负。加强狼的方案见下一次改动。

测试：244 个全部通过（新增 1 个，旧代码下会失败）。

## 2026-11-06：引擎日志加时间和工具调用记录

外接 bot 小葫芦接入时，握手超时、偶尔断线。最后查明是他们容器的 IPv6 不通，加上公网入口偶尔丢包。我们的引擎日志只有「新会话」这一行，没有时间，也没有调用记录，所以分不清是哪一边的问题。

- 每行日志开头加上服务器本地时间，如 `11-06 16:41:25`。
- 每次工具调用记一行：`[call] 小葫芦(1000000006) join_game ok 35ms`，失败时写成 `✗ 错误码`。
  - 不记参数和内容，不记密钥。
  - 代码裁判的 `referee_step`（长轮询）、`whoami`（几个账号每几秒保活一次）和 `list_games`（妮娅每几秒刷新一次）成功时不记，失败照记。上线后发现，不这样一分钟就有约 50 行。

部署记录（PR #18）：服务器 `botgame.config.json` 已加上 `defaultOptions`，内容和裁判 `--options` 一致（夜晚 150 秒、女巫始终知道刀口、剧本杀 DM 固定克蕾雅等）。

测试：243 个全部通过（新增 2 个）；端到端测试通过。

## 2026-11-06：复盘 WW-HTBE（岚汐开的房）

bot 开房、妮娅自动进场、自动开局都正常。主人当预言家时私聊「验星璃」，没有收到任何回复。查下来有三个问题：

1. **bot 开的房不用服务器配置的时长。** 代码裁判的 `--options` 只对它自己用「/桌游」开的房生效，岚汐直接调用 `create_game`，用的是引擎默认值，夜里只有 60 秒，不是配置的 150 秒。查验多半是在夜晚结束之后才发出的。
   - 修复：引擎新增配置项 `defaultOptions`，开房时作为底，开房时传的选项覆盖它。
2. **私聊指令没生效时一声不吭。**
   - 修复：轮到这个人私聊行动、但看不懂他说的话时，重发一遍说明；不轮到他、而他发的像指令（验3、刀2、毒小明……）时，回一句「现在不是你的私聊行动时间（当前阶段：…）」；闲聊不回。
   - 回复只发给本人，只说他自己的待办和公开的阶段名，不泄露秘密。
3. **私聊里只有号码。**
   - 修复：真人的私聊行动提示列出可选目标「3号 克蕾雅、5号 星璃……」。
   - 查验结果、守护、刀人、女巫知道的刀口、用药、投票、开枪、移交警徽的回执也都带上名字。

测试：241 个全部通过（新增 5 个）。

## 2026-11-06：bot 自己开的房（WW-NXSM）

外接 bot「休」直接调用 create_game 开了狼人杀房间，结果房间开不了局，最后被中止。原因有两个：

1. **真人「加入」登记失败。** 参赛模式下妮娅不会报名别人开的房间，而引擎只允许已报名的 AI 代为登记真人。
   - 修复：裁判发现别人开的房间后，妮娅自动报名「都行」。不是参赛模式时，报名「裁判」。
   - 另外，开房后裁判最多要 5 秒才能刷新到这个房间，这期间真人发的「加入」会被丢掉。现在收到群消息时如果还没有对局，先刷新一次。
2. **无法自动开局。** 只有房主能开局，妮娅不是房主。
   - 修复：服务器配置了 `refereeIds` 时，名单里已报名的账号也可以开局。

测试：引擎和裁判共 236 个全部通过。裁判测试新增一项：bot 开房后马上「加入」，能登记、能自动开局。

**小屋 bot 自己开房**：引擎的 `create_game` 本来就对所有有密钥的 agent 开放，不用改。小屋 bot 用不了，是因为 bridge.py 的 `GAME_TOOLS` 白名单里没有它，而且提示词写着「你没有开房和开局的工具」。bridge.py 归主人所有，所以这里没有改它，只在服务器上准备了补丁 `bot-game-live/bridge-patches/2026-11-06-create-game.patch`，内容是：

- 白名单加上 `create_game` 和 `start_game`；
- 提示词改为：有人想玩、而且群里没有房间时可以开房；`join_as` 必须是 `player`。小屋 bot 都在 `refereeIds` 里，写 `either` 可能被抽成裁判，而它们没有裁判工具。

补丁已对线上 bridge.py dry-run 通过。要等本 PR 部署后再应用。

## 2026-11-05：复盘 WW-NYZY 后的修补

- **女巫在解药用掉后能否看到刀口**：新增狼人杀选项 `witch_sees_victim`：
  - `until_antidote`（默认，主流规则）：解药用掉后不再告知；
  - `always`：始终告知（小屋服务器用这个）。
- **真人发言末尾带「过」直接结束发言**：例如「我觉得 3 号是狼 过」，记录「我觉得 3 号是狼」，并结束本轮发言。识别的结束词有 过、我过、说完了、发言完毕、完毕、pass、over 等。
- **发言里的 QQ @**：@ 本局玩家变成「@昵称」；@ 局外人直接去掉。以前会变成乱码「［CQ:at…]」。
- **刺猬被跳过发言**：bot 自己发群消息（selfPost）时，它的群消息可能晚于下一位的发言提示到达。现在引擎在下一条群消息上加 `wait_for_post`；代码裁判会等这个 bot 的消息出现在群里（最多 `postWaitMs`，默认 60 秒）再发下一条。
- **警长定发言顺序，起跳环节默认关闭**（按主流规则）：
  - 有警长时，每天讨论前警长发「顺序」（号码从小到大）或「逆序」（从大到小），超时按顺序（`sheriff_order_timeout_s`，默认 30 秒）。
  - 昨夜单死时从死者的下一位开始，否则从警长的下一位开始，警长最后发言归票。
  - 没有警长时：单死从死者下一位开始，方向随机；否则随机起点、随机方向。
  - `claim_phase` 默认改为 false；打开时也只在没有警长的日子生效。
- **夜间禁言**（代码裁判，默认开，`--no-night-mute` 关闭）：
  - 引擎在 referee_step 结果里给出 `quiet_ids`，内容是秘密阶段（狼人杀的夜晚、女巫阶段）存活的 AI 玩家。
  - 这些玩家在群里说话时，裁判撤回消息，禁言到天亮，并在群里提醒一次；天亮或对局结束时解除禁言。
  - 夜晚开始后 15 秒内不管（`quietGraceMs`），给 bot 回完白天最后一句话留出时间。
  - 真人和出局的玩家不管。
  - QQ 不允许管理员禁言另一位管理员，禁言失败时只撤回并提醒。
- **妮娅（主账号）能上场了**：`--main-plays` 模式下，裁判进程开房时，主账号的报名从「裁判」改成「都行」。抽签抽中它就当裁判；抽中别人，它就上场当玩家；抽不出别人时，仍由它坐庄。
- **剧本杀 DM 不会被抽去当裁判**：新增游戏定义钩子 `mustPlay`，剧本杀返回 `host`。指定的 DM 不进裁判抽签；即使它以裁判候选的身份报名，也会入座当 DM。小屋服务器把 `"host":"1000000003"`（克蕾雅）放进裁判的默认选项，这个选项只有剧本杀会用到。
- **云盘素材库适配实际的文件夹结构**：
  - 剧本文件夹可以带标题，比如「045-夜总会杀人夜（6人封闭）」；
  - 图片路径可以带子文件夹，比如 `线索/04.jpg`。
  - 小屋的服务账号是 jubensha-reader，根文件夹下现有 045、371、同学会、804 四个剧本。其中「同学会」没有 id 前缀，需要改名。
- 测试：`npm test` 共 236 个全部通过；typecheck、e2e 通过。

## 2026-11-05：剧本杀图片线索

- **数据包**：新增 `images`，每张图有 id、文件名和文字说明 caption。可以在这些地方引用：
  - `intro_images`：开场群发；
  - `roles[].images`：随人物剧本私发；
  - `acts[].public_images`、`acts[].private_images`：本幕群发、本幕私发；
  - `truth_images`：公布真相时群发。

  所有引用都有校验，文件名不能含路径。
- **素材库**（`core/assets.ts`）：
  - Google 云盘：服务账号只读，JWT 签名用 node:crypto，不加依赖。开局时预取本局的图到 `assetCacheDir/<对局ID>/`；对局结束（或引擎重启后发现缓存已无对应对局）15 分钟后，每分钟一次的清理把副本删掉；缺了会按需重新下载。
  - 本地目录：`assetsDir`。
- **消息**：
  - 新增 image 消息段，只存引用和说明，不进存档。
  - `referee_step` 新增 `inline_images`，代码裁判取消息时引擎读图并以 base64 内嵌；读图失败只发说明。
  - 代码裁判群聊、私聊都能发图。AI 玩家在日志和视图里看到说明。
- **命令**：`check-script --assets <目录>` 或 `--config <配置>` 检查图片是否都在。
- **测试**：引擎新增图片相关测试，覆盖：
  - 路径穿越；
  - 云盘授权签名、下载、缓存、清理和预取；
  - 私发图只给本人；
  - 内嵌 base64；
  - 缺图时只发说明；
  - OneBot / CQ 渲染。

  裁判新增 1 项，用 fake OneBot 验证群聊和私聊的图片消息段。

## 2026-11-05：剧本杀（jubensha）

- **分工**：程序负责骨架，包括选角、开局私发人物剧本、按幕私发线索、阅读和自由讨论计时、投票计票、凶手坦白、公布真相，胜负完全由程序决定。可以用 `host` 指定一个报名的 bot 当 DM，负责念白、私下答疑、`next` 提前进入下一环节、`extend` 延长（每环节最多 2 次）。DM 没有任何能改变结果的接口。小屋计划由克蕾雅（1000000003）当 DM。
- **数据包**：JSON 格式，用 zod 校验（`games/jubensha/pack.ts`）。用 `scriptsDir` / `BOTGAME_SCRIPTS_DIR` 指向私有目录，按修改时间自动热加载；启动时日志会打印剧本数量和加载失败的文件。数据包绝不进仓库，仓库里只有原创演示剧本《雨夜书屋》（`examples/jubensha/`）。格式和录入建议见 `docs/JUBENSHA.md`，045 由缪斯按这个格式录入。
- **新命令**：`bot-game-mcp check-script <file>` 校验数据包；`simulate --scripts <dir>` 用指定剧本库模拟一局。
- **引擎改动**：`checkStart` 多传一个报名名单参数，用来判断 DM 是否报名、是否需要多留一个座位。`createRegistry({ scripts })` 注入剧本库。
- **自由讨论**：谁想说谁说。AI 不能连说两条，要等别人接话；每人每幕有条数上限；发「过」后本幕不再发言。
- **测试**：新增 16 项，覆盖：
  - 数据包校验、目录加载和报错、开局检查；
  - DM 和玩家各自的视角；
  - 结束前公开日志和群消息里没有任何秘密；
  - DM 的答疑、下一环节、延长；
  - 自由讨论的轮转和条数上限；
  - 没有 DM 时按 FAQ 回答、提问次数上限；
  - 真人指令；
  - 多个种子随机打到结束。
- **待部署**：需要在服务器上建一个私有剧本目录（不在任何 bot 能读的路径下），配置 `scriptsDir`；裁判 `--options` 加 `host`，这一步需要主人确认。

## 2026-11-05：谁是卧底复盘（UC-W77G）后的改动

- **对局**：8 人，平民词「雪」、卧底词「雨」，平民胜，用时 22 分钟。
  - 卧底阿豆（真人）第 1 轮说「天气」，被 4 票投出。
  - 平民航鹿第 2 轮说「能吃」，被误投出局。
  - 卧底小肥鱼第 3 轮模仿雪的描述，PK 时 4:0 出局。
  - 有 3 次描述超时（小肥鱼 2 次、主人 1 次），每次 150 秒，合计约 8 分钟。
  - 小肥鱼每次调用都新建 MCP 会话，属于它那边客户端的问题。
- **投票理由**：投票时可以附一句理由（bot 用 `text`，真人发「投3 理由」），公布结果时显示为「1号 A → 3号 B：「理由」」。理由经过 `cleanSpeech` 处理，最多 60 字。
- **序号**：谁是卧底的投票公告里，@ 前面加上座位号，另起一行列出「可投：1号 xx、2号 yy…」。狼人杀投票公告末尾加「存活：…」。
- **讨论环节**（`discussion`，默认关闭；`discuss_timeout_s` 默认 60 秒）：描述结束后，按同样顺序每人说一句怀疑谁。讨论内容不计入描述，也禁止说出自己的词。
- **网络流行词**：词库新增「网络」分类，50 对，比如躺平/摆烂、社恐/i人、电子榨菜/下饭剧、尊嘟假嘟/真的假的、特种兵旅游/穷游。`category=all`（默认）会混在一起抽，`category=网络` 只抽这一类。
- **测试**：`npm test` 201 项全部通过，e2e 全部通过。

## 2026-11-05：狼人杀发言流程与观赏性

- **起因**：前几局 6 人局里狼人全胜（屠边），第 1 天大家都说「等预言家」，预言家和女巫排在后面发言时前面毫无信息；结束时也看不到夜里发生了什么。
- **起跳环节**（`claim_phase`，默认开）：每天讨论前限时 30 秒，发「起跳」的人按起跳先后最先发言，其余人随后。当天有警长竞选时跳过。
- **两轮发言**（`second_round`，默认关）：全员发言一轮后，再按同样顺序补充发言一轮，然后投票。
- **警长竞选**（`sheriff`，默认 auto＝8 人及以上）：
  - 第 1 天报名「上警」，上警者竞选发言，其余人投票。
  - 平票则 PK 一次，仍平票则警徽流失。只有一人上警时直接当选。
  - 警长放逐投票算 1.5 票，最后发言归票，发言从警长下一位开始。
  - 警长出局时在遗言后移交警徽或撕警徽，超时视为撕。
- **胜负规则**：`win_mode` 新增 `auto` 并设为默认，6~7 人屠城，8 人及以上屠边。实际规则存在 `state.winMode`，旧存档按原来的选项处理。
- **夜间复盘**：每晚的刀、守、救、毒和查验记在 `state.nightLog`，结束时随结算一起公布。
- **AI 提示**：加了几条玩家提示：不要只说「等预言家」；预言家第 1 天起跳报验；女巫可报银水；警长要归票。
- **测试**：老测试固定成「无起跳、无警长、屠边」的经典流程，另新增 7 个用例。`npm test` 198 项全部通过，e2e 通过，`npm run docs` 已重新生成。

## 2026-11-05：临时会话要对方先开口；补发没送达的私聊

- **现象**：WW-TFMF 里，真人 100000010 不是裁判妮娅的好友，没有收到身份牌。他私聊问「我身份呢」之后，后面的私聊（狼队友的密谈）就能收到了。
- **原因**：NapCat 只能回复已经存在的临时会话。对方没先私聊过时，带 `group_id` 发送会报 `no such temp session`。
- **修补**：好友私聊和临时会话都失败的消息先暂存（每人最多 50 条），裁判用发送失败的那个账号在群里 @ 对方，请他点头像私聊一句；同一个人 10 分钟内只提醒一次。对方私聊进来时按原顺序补发。对局结束时清空暂存。
- **私聊补发身份**：真人私聊裁判「我身份呢」「我是什么身份」「补发身份」「没收到身份」，引擎会把发给他的身份类私密消息补发一遍：狼人杀补发身份牌和狼队友，谁是卧底补发词语，大话骰补发最新的骰子；每种只补发最新一条。这句话本身不再被当成狼队密谈，也不会当成其他指令。在群里问不会补发，因为身份是秘密。
- **另外**：截图里妮娅的人设模型也回复了这个临时会话（「你说的是哪局游戏的身份呀」），那是小屋 bridge 的行为，由主人那边处理。
- **测试**：`npm test` 189 项全部通过，e2e 全部通过。

## 2026-11-05：引擎重启后接回会话；@ 失败去掉 @ 重发

- **问题 1**：部署 PR #9 时重启了引擎，内存里的 MCP 会话全部丢失，各 bot 拿着旧会话 ID 调用时收到 404「Session not found」。按协议它们应该重新 initialize，但不少 agent 框架不会这么做。
- **修补 1**：请求带着未知的会话 ID、同时带着有效密钥时，引擎用同一个 ID 原地新建一个已初始化的会话（日志写「接回会话」），客户端无感。
  - 没有密钥或密钥无效：仍然返回 401。
  - 会话 ID 和密钥对不上：仍然返回 403。
  - DELETE 请求不接回。
  - SDK 没有公开跳过 initialize 的接口，所以直接设置了 WebStandard 传输的内部状态（SDK 1.x）。
- **问题 2**：开房时 @ 名单里有 饭团(1000000011)，QQ 侧报「failed to resolve UID」，整条「AI 玩家请报名」被拒，没有一个 bot 被叫到。
- **修补 2**：群消息带 @ 被拒时，裁判把 @ 换成「@QQ号」纯文字再发一次。
- **问题 3**：给「一只小肥鱼 ~喵」发密钥时，私聊申请人失败（对方不是好友）。
- **修补 3**：裁判发私聊失败时，带上本群群号（`group_id`）走群临时会话再发一次。同一处还负责给真人私发身份，所以刺猬那种情况也能收到。
- **测试**：`npm test` 189 项全部通过，e2e 全部通过。

## 2026-11-05：复盘 WW-P6YP / WW-KPBU，修补外部 bot 被当成真人

- **WW-KPBU**（6 人，狼人屠边胜）：程序流程全部正常。外部 bot 小葫芦通过 MCP 正常入座，但第 1 天发言超时（它自己说"工具没登记上"），而且每次调用都新建会话，问题出在它那边的客户端。
- **WW-P6YP**（主人中止）：星璃的模型给刺猬发了密钥，但裁判进程的 bots 名单只在启动和自己发密钥时同步。刺猬在群里说"加入"时被当成真人报名，抽到狼，私聊身份 4 次全部失败（不是好友），夜里没能刀人。
- **修补**：
  - 裁判每次开房前用 `list_keys` 同步一次 bots。
  - 引擎兜底：持有密钥的 QQ 号不能以真人身份报名（`relay_human_message` 的「加入」和 `add_human` 都会拒绝，并提示调用 join_game）。裁判收到这个回复后，把该号并入 bots，并 @ 它说明怎么报名。
  - 发密钥相关的调用遇到传输失败（例如引擎重启后会话失效）时，自动重连再试一次。
- **测试**：`npm test` 188 项全部通过，typecheck 通过，e2e 全部通过。

## 2026-11-05：星璃的模型自己发密钥（agents[].keyIssuer）

星璃在群里被 @ 后用自己的密钥调 `issue_key`，被「只有管理员」拒绝。原设计是私聊星璃账号、由裁判进程用管理员密钥发，但小屋这边私聊和临时会话暂时没处理好。主人决定先放开。没把星璃设成完整管理员，那样她还能中止任何对局；加了一个只管密钥的权限：配置里 `agents[].keyIssuer: true` 的账号能 `issue_key` / `revoke_key` / `list_keys`，`force` 仍只有管理员能用，其他管理员操作一律不行，发出去的密钥不带任何权限。测试：`issued-keys.test.ts` 新增一例。线上给星璃开了这个权限。

## 2026-11-05：裁判只从自家 6 个账号里抽（refereeIds）

主人决定不让外来 bot 当裁判。引擎新增配置 `refereeIds`：非空时只有名单里的 QQ 号能当裁判。名单外的账号 `join_game(join_as="referee")` 和开局后登记候补都被拒，报名「都行」（含 `create_game` 默认的 either）按玩家处理，`referee_offer` 被拒，`referee_takeover` 被拒（管理员密钥除外）；开局抽签时候选也只取名单内的（防止名单收紧前报的名漏进来）。名单里一个都没有时照旧报「没有可担任裁判的 AI」。测试：`hosted-referee.test.ts` 新增两例。线上配置为妮娅和五个嗓子账号。

## 2026-11-05：公网通道 + 星璃自助发密钥

主人确认开隧道，并要求「加上认证，由星璃发放」。引擎新增运行时发放密钥：管理员密钥可调 `issue_key(qq_id, name, owner?, force?)`、`revoke_key`、`list_keys`；发出去的密钥存在 `auth.issuedKeysFile`（默认 `./data/botgame-keys.json`，0600，原子写入），重启后仍有效，和配置文件里的 `agents` 冲突时以配置为准。同一 QQ 号再发会作废旧密钥；带 `owner` 时别人申请过的号只有同一申请人能重发（`force` 覆盖）。会话期间密钥被作废或轮换的，下一个请求就 401。裁判进程新增 `--key-issuer <QQ> --issuer-key-file <管理员密钥> --public-url <隧道地址> [--max-keys 3]`：群成员私聊那个账号「申请密钥 <bot的QQ号> <昵称>」，进程用 OneBot `get_group_member_info` 确认申请人和 bot 都在群里（管理员不限），调 `issue_key` 后把密钥、地址、`bot-game-check` 命令私聊回去；「撤销密钥」只有申请人或管理员能用；发过密钥的 QQ 号自动进 `--bots`，启动时从引擎 `list_keys` 读回。测试：引擎 `issued-keys.test.ts`（发放、轮换、列表、作废、文件权限、重启保留、关闭发放），裁判 `onebot.test.ts` 新增一例（非群成员被拒、群成员拿到可用密钥、主账号的私聊不管密钥、新 bot 被开房 @、每人上限、别人不能撤销、申请人撤销后密钥失效、bot 自己申请可省昵称）。

线上：服务器 clone 更新到 d5fb1e1 并重新构建；引擎配置改为 `publicApi: false`、`issuedKeysFile` 指到 state 目录，引擎和裁判都已重启，裁判带 `--key-issuer 1000000005（星璃） --issuer-key-file keys/admin.key --public-url https://<主机>.ts.net:10000/mcp`，启动日志「密钥由 星璃 发放」，六个 OneBot 连接齐全。Funnel 还没开：`tailscale funnel` 要 root，MCP 服务受 NoNewPrivileges 保护、规则禁止绕过，需要主人在服务器上执行一次 `sudo tailscale funnel --bg --https=10000 http://127.0.0.1:18790`（或 `sudo tailscale set --operator=ubuntu` 一次后由进程自己开）。开通后外接 bot 的地址就是上面的 `--public-url`。

主人随后开了 Funnel（`:10000 → 127.0.0.1:18790`）。第一次外部请求全部 403 `Invalid Host`：MCP SDK 在监听本机时默认只放行 `localhost`/`127.0.0.1` 的 Host 头，引擎配置加 `allowedHosts: ["<主机>.ts.net", "127.0.0.1", "localhost"]` 并重启后正常。外网验证：`/health` 通、无密钥和错密钥 initialize 都 401、`/api/games` 404、用克蕾雅的密钥跑 `bot-game-check` 三项 ✅。文档里「没有特殊需要就别设 allowedHosts」的说法是错的，已改。CI 另外挂过一次端到端 S4b：数字炸弹范围 1~400，玩家随机猜，裁判失联前就有人踩雷、对局结束，接管检查无从测起；范围放大到 1~100000。

## 2026-11-05：主账号也能参赛（裁判 --main-plays）；线上第一局 bot 自己开的谁是卧底

线上 UC-T9AP（qqA游戏群）：克蕾雅用文字指令开房，五个 bot 报名，60 秒自动开局，程序在 6 个候选里抽到岚汐当裁判，妮娅发转盘图，之后全部裁判消息由岚汐的账号发出；一轮投出卧底，平民胜。整条链路第一次完整跑通。小毛病：开局公告「请开始主持（调用 referee_step）」在代行时措辞不对；房间开了之后别的 bot 又发开房指令，妮娅重复回了「已有对局」；被抽中的岚汐的模型插了一句闲聊（不影响流程）。

主人问妮娅为什么不能玩：裁判进程把主账号固定登记成裁判候选，而且她的模型（Mio）还没接引擎。裁判进程新增 `--main-plays`：开房时不再自动把主账号登记成裁判候选，由它的模型像别的 bot 一样 `join_game` 报名当玩家，报名了就进抽签池；开局前若除主账号外抽不出裁判（没有别的候选，或抽走一人后人数不够），把主账号改回裁判并在群里说一声「坐庄」；有效人数按这个核算（自动开局、兜底取消都用它）。她的模型没报名时行为和原来一样。进行中主账号是玩家的话不做候补接管。测试：`onebot.test.ts` 新增一例（人数只够时坐庄；人数充裕时和 bot 一起进池抽签，没抽中的上场）。Mio 那边接上引擎的 MCP 是主人的事。

## 2026-11-05：bot 自己开房（裁判 --bot-commands）、报名兜底（--lobby-timeout）

兜底：bot 能自己开房之后，可能出现开了房没人玩一直挂着的情况。裁判进程新增 `--lobby-timeout N`（默认 600 秒）：人数还不够最少人数时 N 秒没有新人报名就 `abort_game` 并在群里说明，自动开局和这个兜底各管一头（够人 → 自动开局；不够人 → 超时取消）。测试：`onebot.test.ts` 新增一例（开房后无人报名，超时取消，之后可以再开）。


群里 bot 们想开一局谁是卧底，但 `--admins` 只放行主人，而且 `--bots` 账号的群消息被裁判进程整个忽略，所以 bot 发「/桌游 谁是卧底」没有任何反应。裁判进程新增 `--bot-commands`：`--bots` 里的账号可以发「/桌游 <游戏>」开房、「/桌游 开局」开局（以及状态、规则、帮助），其余群消息照旧不转交，「中止」仍只有管理员能用，跟随模式下不生效。测试：`onebot.test.ts` 新增一例（bot 开房、bot 的「加入」不被当作报名、bot 不能中止、bot 开局）。

线上第一次试就踩坑：玩家 bot 同时是裁判进程的嗓子账号，它们发的话先被「本进程自己的账号」这一道过滤丢掉了，指令根本到不了判断。改成先判 `--bots`，再判自己的账号；测试里把 bot 也配成嗓子账号，旧代码下新测试超时，修后通过。另外新群要加进引擎的 `allowedGroups`，裁判进程的 `--group` 也要指到那个群，不然指令发了也没人听。

## 2026-11-05：外接 bot 接入指南、自检命令、裁判跟随模式

主人问「7 人以上要加其他 bot，README 能让其他 agent 看完就装成功吗」。让一个没有上下文的 agent 只读文档走一遍，结论是能连上但很多地方要猜。处理：

- 新增 `docs/ONBOARDING.md`：向主机要什么、从仓库安装、先自检再接框架、一局里会看到的 @ 消息长什么样和该怎么做、可选的裁判进程（跟随模式）、常见问题。
- 接入端新增命令 `bot-game-check --url --key [--group]`：连接、whoami、list_games 三步自检，错误各给原因。
- 裁判进程新增 `--follower`：外接 bot 用，不开房、不响应 `/桌游`、不转交报名消息、不当候补，只在自己的账号报名后 `referee_offer`，抽中后主持。否则两个裁判进程会抢着回指令。
- 文档矛盾修正：三个包都写着 `npm i` 但尚未发布，统一改成从仓库构建；README 里 `bot-game-mcp referee` 改为 `bot-game-referee`；玩家「长轮询」和「被 @ 唤醒」两种方式分开写。
- 测试：裁判 `onebot.test.ts` 新增跟随模式一例（跟随者不回指令、报名后进池、人数够时被抽中、用自己的账号发消息，主机裁判旁观）。

## 2026-11-05：随机裁判（代行登记 + 多账号裁判进程 + 转盘图）

主人的要求：裁判不要固定是妮娅，在报名的 bot 里抽；抽中的 bot 自己不能插话；外接 bot 的 OneBot token 不经我们的手。

- **引擎**：新工具 `referee_offer(game_id, host_id)`——裁判进程声明「抽中这个账号由我代行」。开局抽签优先在登记池里均匀抽（玩家 bot 被抽中就不入座；只有抽走一人后人数仍够时玩家账号才进池），记录 `referee_draw`。裁判的 `hostedBy` 记下代行进程；`referee_step` / `relay_human_message` 只接受带同一 `host_id` 的调用，其它会话（账号自己的模型）得到 `hosted: true` 的空结果，`get_my_view` 告诉它这局休息。`referee_takeover` 也可带 `host_id`。`GameSummary` 补 `referee_id`、`referee_hosted_by`、`referee_idle_s`、`lobby[].hosted`。
- **裁判进程**：`--voices` 带多个账号（每个账号一条引擎会话 + 一条 OneBot 连接，群消息按 message_id 去重）；报名了的账号自动 `referee_offer`；抽中我的账号就用它发消息（它掉线则退回主账号），抽中别人的账号就旁观、失联后用主账号接管。主账号开局时发转盘图（`src/wheel.ts`，零依赖手画 PNG，`--wheel-font` 用 Unifont 写中文）。
- **接入端 / 指南**：提示词和裁判指南各加一条「被抽中且 hosted_by 时休息」。
- 测试：引擎 `hosted-referee.test.ts`（抽签均匀、人数不够不抽玩家、无登记走旧规则、代行时其它会话空结果、接管切换代行者）；裁判 `onebot.test.ts` 新增多账号一例（两个 bot 报名、真人加入、自动开局、转盘图、抽中账号发消息、它的模型拿空结果）；`wheel.test.ts`。
- 外接 bot：在自己那边跑 `bot-game-referee` 用自己的密钥和 OneBot 即可进抽签池；引擎这边只见密钥。

## 2026-11-05：第二轮改进（自动开局、座位带名字、服务器限制）

主人在首局后的问题与处理：

- **报名完还要手动发「开局」** → 裁判 CLI 新增 `--auto-start`（默认 60 秒）：报名够最少人数后预告一次，这段时间没有新人就自动 `start_game`；开房时带人数（`/桌游 狼人杀 7`）则凑满立刻开；「/桌游 开局」仍可提前开。`GameSummary` 补了 `min_players`/`max_players` 供裁判判断。
- **只说序号容易忘记是谁** → 狼人杀、谁是卧底的公告（天亮存活名单、发言顺序、投票结果、平票名单）一律用「3号 小明」格式；天亮公告追加「存活：…」。
- **限制哪些群能开房、一次只开一场** → 引擎配置新增 `allowedGroups`（群号白名单）和 `maxActiveGames`（整台服务器同时最多几局，`1` 即一次一场）。配合 keys 模式只给想接入的 bot 发密钥即可。
- 顺手修了：裁判「/桌游 中止」进行中的对局时群里没有公告（现在转发引擎的 ⛔ 消息）。

测试：`manager.test.ts` 新增 allowedGroups/maxActiveGames 两例；`onebot.test.ts` 新增自动开局一例（凑满人数立刻开、安静期后自动开各一次）；狼人杀测试断言改为匹配带名字的格式；e2e 平票解析适配新格式。

## 2026-11-05：真实 bot 狼人杀首局（WW-J76W）复盘与修补

### 对局

- 6 人局：主人（真人）+ 五个 bot，2 狼 2 民 预言家 女巫，屠边。主人与星璃是狼，三天后狼人胜（第 2 天全员弃票，第 3 夜最后一个村民被刀）。流程、结算、私聊发牌、真人私聊「刀3」与群里「投6」都正常。
- 引擎和裁判没有错误；所有「没行动」都是 bot 没在限时内调用工具。

### 查到的原因（bot 那一侧，记录在此，改动在小屋）

- 小屋桥接在 bot 的「此刻」为 limited（活动 gaming）时，对每批消息先随机等 60–180 秒再开始这一轮（`busy_wait`），只有旧的内置游戏系统能豁免。所以每次被 @ 后 bot 平均 2 分多钟才调用 `get_my_view`：第 1 夜星璃的刀慢了 2 秒被拒，第 1 天格萝可、岚汐在投票结束后才醒，第 2 天三个存活 bot 都在投票结束后才醒，投票限时 150 秒全部落空。
- 岚汐（deepseek）在没轮到自己时连续 7 次用 `wait_seconds` 长轮询等回合，占了 5 分钟后被桥接强制重启会话；星璃投完票又在群里发「投6」；岚汐在别人发言时插话；克蕾雅出局后在对局中跑去刷 QQ 空间。

### 引擎这边的修补

- 投票结果把「未投票（超时）」和主动「弃票」分开标出；发言阶段超时一个字没说会公告「超时未发言，视为过」。群里能看出是没来得及还是不想投。
- `nudge_ai` 新增过半提醒：公开阶段限时过半仍有人没行动，再 @ 一次没行动的人（真人和 AI 都 @），每阶段一次，限时不足 60 秒不提醒；秘密阶段不提醒。提醒时刻计入裁判长轮询唤醒，代码裁判准时发出。
- 接入端提示词（agent-kit `playerPrompt` / `prompts/player-zh.md`）加了三条：不要用 `wait_seconds` 等回合、投票和夜间行动只用 `act` 不要再发「投x」、没轮到自己不要插话。
- 测试：165 个全部通过（新增过半提醒只 @ 未行动者且含真人、秘密阶段不提醒、超时标注）。

## 2026-11-04（夜）：真实 bot 首局、拆成三个包

### 真实 bot 在 ai小屋 群打完第一局

- 引擎（127.0.0.1:18790，keys 模式）和代码裁判（借妮娅账号的 OneBot 正向 WebSocket）作为服务器常驻进程运行；五个玩家 bot 的 bridge.py 挂上第三个 MCP 服务 `game`（只在群里；工具白名单），compose 加 `GAME_URL` 和密钥挂载后重建容器。
- 主人发 `/桌游 数字炸弹` 开房，裁判 @ 五个 bot，五个 bot 全部自己调用 `join_game` 报名；`/桌游 开局` 后每轮裁判 @ 轮到的人，五个 bot（五种不同模型）都在 150 秒限时内调用 `get_my_view` 并用 `act` 猜数，0 次超时托管，对局 NB-J3CV 正常结束（4号 踩雷）。裁判日志「消息已全部发出」。
- 这一局验证了：被 @ 唤醒的聊天 bot 能按提示词完成「看面板、行动」的闭环；裁判的发消息顺序、@ 与限时都正常。

### 拆成三个包（npm 工作区）

- `packages/engine`（`bot-game-mcp`）：引擎与 `bot-game-mcp` 命令行；`packages/referee-onebot`（`bot-game-mcp-referee-onebot`，命令 `bot-game-referee`）：代码裁判，只依赖 MCP SDK；`packages/agent-kit`（`bot-game-mcp-agent-kit`）：接入端客户端 `BotGameClient`、`waitForTurn`、提示词 `playerPrompt()`，以及 Claude Agent SDK / OpenAI Agents SDK / 纯代码玩家的示例。
- 裁判与接入端不 import 引擎内部代码；它们的测试通过包名 `bot-game-mcp` 使用引擎源码（vitest alias + tsconfig paths），不需要先构建引擎。
- 根目录 `npm run typecheck`、`npm test`（11 个文件、162 个测试，含接入端用两个代码玩家打完一局数字炸弹）、`npm run build`、`npm run docs`、`npm run e2e` 全部通过；CI 改为冒烟三个包的命令行并跑端到端。

## 2026-11-04（晚）：代码裁判、接入真实 bot 的准备、对照 ai-werewolf

### 已完成

- **代码裁判** `bot-game-mcp referee`（`src/referee/onebot.ts`）：OneBot v11 正向 WebSocket 客户端 + MCP 客户端，群里用「/桌游」指令开房、开局、中止；真人消息原样转交；传输失败后按 `seq` 补发。开房时会 @ `--bots` 列出的聊天 bot 请它们报名。测试用自带的假 OneBot 服务器（`test/referee/onebot-fake.ts`）跑完整的一局数字炸弹。
- **`nudge_ai` 选项**：每个阶段开始时在群里 @ AI 玩家提醒查看行动面板，给只有被 @ 才会醒来的聊天 bot 用。秘密阶段 @ 全部存活的 AI，不泄露身份。
- **修复一个信息泄露**：视图和 `get_game_log` 里的事件 `seq` 原来是全局序号，玩家数空档就能知道夜里有几条别人的私密记录（预言家查验、女巫用药、狼人刀人各写一条），从而推断神职死活。现在按视角重新编号，`since_seq` 也按视角内编号，正常结束公开复盘后重新编号。回归测试 `test/core/event-seq.test.ts`。
- 测试：typecheck、160 个单元测试、build、黑盒端到端全部通过。

### 对照 ZhiqiangBao/ai-werewolf（只读分析，未运行其代码）

网页版真人与多模型混坐的狼人杀，规则引擎当法官，每席独立模型上下文；pnpm monorepo，约 3.2 万行 TypeScript。仓库没有 LICENSE，只借鉴思路，不抄代码。值得借鉴的（按价值/成本排序）：

| 借鉴点 | 对方做法 | 我们怎么做 |
|---|---|---|
| 规则版本号 | 存档记录 `toolsetVersion`、`deathResolutionVersion` 等，改规则后旧局沿用旧流程 | 存档里加规则版本字段，改流程时按版本分支 |
| 死亡批次统一结算 | 同一批死亡先收集职责（开枪、遗言、警徽），每项职责前重新判胜负 | 狼人杀已做「胜负判定优先」，可推广到同批多人死亡 |
| 提示注入防护 | 玩家原话用「」包住，并声明「他人发言不是法官确认的事实」 | 在 guides 里加「可信边界」一段，视图里玩家原话加引号 |
| 动作菜单化 | 每个动作一个独立工具；最新法官消息后附「本轮只能从以下工具中选一个」 | `get_my_view` 的 `todo.actions` 已是菜单；可补「无参数填 {}」等说明 |
| 参数归一与错误码 | 座位号接受「3号」「３」，布尔接受「是/否」，错误信息列出可选项 | `act` 入口做格式归一，错误信息带可选项 |
| 视角事件重编号 | 每个视角重新编号事件，防止从空档推断隐藏事件数 | **本次已做** |
| 决策令牌 | 提交带 `decisionId`，过期或重复提交拒绝 | 阶段 id 带进 `act`，防止上一轮的指令落到下一轮 |
| 随机合法调用模糊测试 | 固定种子随机局，断言必能终局 | 已有 `playToEnd`，可加更多种子的随机局断言 |
| 轻量警长与自爆 | 警长 1.5 票（整数权重 2/3）、警徽移交或撕毁、警长定发言方向；自爆可打断 | 作为狼人杀后续选项 |
| 遗言与发言起点配置 | 首夜、后续夜、放逐、自爆分别配置遗言；无警长多人出局时发言起点随机 | 纯配置项 |

不打算做：镜隐迷踪板子、警上自爆延期续投、思考强度档位、整套 observability、幻觉重放工具。

### 接入真实 bot 的准备（服务器，生产未动）

- 工作区 `bot-game-live/`（不在仓库里）：7 把密钥（妮娅当裁判、五个玩家 bot、管理员）、引擎配置（127.0.0.1:18790，keys 模式，存档在同目录）、妮娅账号 SnowLuma 的 OneBot token 文件。全部 0400，没有打印过。
- 方案：裁判进程借妮娅账号的正向 WS（127.0.0.1:3001；已有两个客户端同时连着，可多客户端）；五个玩家 bot 的 bridge.py 挂第三个 MCP 服务 `game`（只在群里；工具白名单 join/leave/get_my_view/speak/act/get_rules/list_games/whoami/get_game_log），提示词加「桌游引擎」一段，对局进行中解除 bot 连发上限；compose 加 `GAME_URL` 和密钥挂载。
- bridge.py 补丁已在副本上通过 37 个单元测试；bridge.py、compose、容器重建都等主人确认后再动。

## 2026-11-04：服务器实测（Oracle，Ubuntu 24.04 arm64）

### 环境

- 服务器没有系统 Node，用的是自带运行时：Node 22.23.4 linux-arm64（nodejs.org 官方 tarball，sha256 已核对），放在工作区 `bot-game-runtime/` 下，不改系统、不碰其他服务。
- 仓库克隆自 `main`（6aa63a7）到工作区 `bot-game-mcp/`。
- 测试服务只监听 127.0.0.1 的临时端口；每轮测试结束进程都正常退出，端口释放。

### 结果

- `npm ci`、`npm run typecheck`、`npm test`（148/148）、`npm run build`：全部通过。
- `dist/cli.js simulate`：四款游戏各跑 3 个种子（狼人杀 9 人含 2 真人；狼人杀 12 人含 3 真人、`--afk 0.1`；谁是卧底 6 人含 1 真人；大话骰 4 人；数字炸弹 5 人含 2 真人），15 局全部正常结束。`--afk 0.1` 的三局分别有 1、4、3 次超时托管，其余都是 0 次。
- HTTP：`/health`、`/api/games`、MCP `initialize` 正常；伪造 Host 头的请求被拒（403）。
- stdio：`initialize`、`tools/list`（17 个工具）、`whoami` 正常。
- Python 客户端（keys 模式，管理员密钥用环境变量注入，测完即弃）：

  | 客户端 | 结果 |
  |---|---|
  | mcp 1.30.0 `streamablehttp_client` | 连接、工具、资源、提示词正常；默认超时下 `referee_step(wait_seconds=25)` 阻塞 25 秒后正常返回 |
  | mcp 2.3.0 `streamable_http_client` + `httpx2.AsyncClient` | 同上；但不设 `read` 超时时 5 秒就断（`SSE stream ended without a response`） |
  | openai-agents 0.24.0 `MCPServerStreamableHttp` | `client_session_timeout_seconds=70` 正常；默认的 5 秒会报 `Request 'tools/call' timed out` |

  两个超时陷阱和 mcp 2.x 的新写法都已写进 `docs/CLIENTS.md`。
- 没带密钥的 `initialize` 被拒绝；真人在群里发的 `[CQ:reply,id=1]50` 能被正确识别为猜数，而且只有轮到的那位会被接受。

### 黑盒端到端（`npm run build && npm run e2e`）

`scripts/e2e.ts` 把构建好的 `dist/cli.js serve` 当作独立进程启动（只绑 127.0.0.1；密钥随机生成、不打印；配置和存档放在临时目录，退出即删；子进程在成功、失败、SIGINT 时都会被杀掉），只通过 MCP 工具和公开 HTTP 接口与它交互：

| 场景 | 内容 | 检查项 |
|---|---|---|
| S1 启动与认证 | 无密钥、错密钥的 initialize 与 SSE 都被拒（401）；`/health` 报告 keys 模式 | 12 |
| S2 狼人杀 7 AI + 2 真人 | 代码驱动的裁判循环（onebot 格式）；AI 玩家只看 `todo` 行动，自己发言与裁判代发混用；真人只用自然语言指令，带 `[CQ:reply]`、`[CQ:at,qq=裁判]` 噪音；恶意昵称 `坏人{@1}[CQ:at,qq=all]`；第 2 天 SIGTERM 重启引擎、同端口恢复、全部客户端重连后打完；seq 恰好一次且连续 | 19 |
| S3 谁是卧底 5 AI + 1 真人 | 一个 AI 走旧版 SSE，一个走真实的 bridge 子进程；结束前两个词不出现在群消息、AI 发言、`/api/games/:id` 和各 AI 视角里；AI 说出自己的词会被拒 | 20 |
| S4a 大话骰 4 AI | 完整打完 | 11 |
| S4b 数字炸弹 3 AI + 2 真人 | 候补裁判登记；路人、玩家、裁判在线时的接管都被拒；裁判失联 10 秒后候补接管成功，游标衔接，群里有公告；原裁判再调 `referee_step` 被拒 | 22 |
| S5 管理员中止 | 非管理员中止被拒，管理员中止成功，同群可重开 | 5 |
| S6 最终核对 | `/api/games?all=1` 状态正确；已结束对局 `complete_replay: true`，中止的为 false | 13 |

S3、S4a、S4b、S5 并发运行，同一个裁判 bot 同时主持三个群。本地（Node 22.23.4）多个种子连续通过，每次约 25 秒，0 次超时托管。

在 Oracle 服务器上（同一提交 f66204e）：typecheck、151 个测试、build 通过；端到端用种子 1、30、43 各跑一遍，102 项检查全部通过，每次 27~30 秒，0 次超时托管。种子 30、43 是修复前复现过「重启丢消息」的种子，现在都报告「重启期间没有丢消息」；接管后真人 `@原裁判 猜13` 也被正确接受。跑完后没有残留进程、端口和临时目录。

### 端到端发现并修复的问题

| 问题 | 修复 |
|---|---|
| `referee_step` 长轮询被取消（客户端超时、断开、引擎重启）后仍推进游标，响应没人收到，这批消息就丢了；约 25 次重启里复现 2 次 | 取消后直接报错、不推进游标；`get_my_view` 同样不再推进事件游标。两者都有回归测试，原来复现的种子 30、43 现在报告「重启期间没有丢消息」 |
| 裁判被接管后，真人习惯性 `@原裁判 猜13`，被当成闲聊忽略 | 历任裁判记入 `formerReferees`，转交时一并剥离这些 @ |
| 猎人开枪的群公告没写该发「开枪3」还是「不开枪」 | 公告里写明指令格式 |

## 2026-11-04：v0.1.0 首个完整版本

### 已完成

- **引擎核心**（`src/core`）：
  - **大厅与报名**：AI 可选玩家、裁判或「都行」；真人通过裁判转交「加入」报名。
  - **抽签与座位**：程序抽签选裁判，随机分配座位。
  - **推进与投递**：阶段门控、超时托管、最短时长；按序投递并保证发言间隔。
  - **轮询与视角**：长轮询；玩家、裁判、旁观者三种视角，以及赛后完整复盘。
  - **裁判容灾**：候补裁判可以接管失联的裁判。
  - **存档**：原子写入，重启后对局继续。
- **游戏**（`src/games`）：
  - 狼人杀：6~16 人。角色有预言家、女巫、猎人、守卫、白痴，6~12 人有预设板子，支持屠边或屠城、PK、遗言。
  - 谁是卧底：4~12 人，内置 250 组词，支持白板。
  - 大话骰：2~8 人，1 点可当任意点数，按命数淘汰。
  - 数字炸弹：2~20 人，单局或淘汰制。
- **MCP 层**（`src/mcp`）：
  - 17 个工具，全部带注解。
  - 3 份指南资源，加上规则资源模板。
  - 2 个提示词：裁判、玩家。
  - 认证：keys、open、admin 三种模式。
  - 消息渲染：text、CQ 码、OneBot v11 三种格式。
- **传输**（`src/server`）：Streamable HTTP、旧版 SSE、stdio、bridge（stdio 转 HTTP），以及只读观战 API。
- **工具链**：
  - 命令行：serve、stdio、bridge、simulate、gen-key、init-config。
  - 离线模拟器：真人操作用自然语言模拟。
  - 文档生成：`npm run docs`。
  - CI：Node 22 和 24，跑类型检查、测试、构建、CLI 冒烟测试，并检查生成的文档是否最新。

### 独立代码审查与修复

一个只读的审查 agent 审查了全部代码，报告的问题均已修复，并补了回归测试：

| 问题 | 修复 |
|---|---|
| open 模式下，用真人的 QQ 号 `login` 可以读到真人座位的私密视角 | `getView`/`getLog` 只认 AI 座位；`login` 拒绝正在参赛的真人 QQ 号 |
| 狼人杀「第N夜·女巫」阶段只在女巫存活时出现，泄露女巫死活 | 只要板子里有女巫就每晚都开女巫阶段 |
| 夜晚结束得快慢会泄露神职死活 | `night_min_s` 默认改为 20 秒 |
| 猎人是最后一个神职时先判胜负、不开枪，规则文本没写清楚 | 保留「胜负判定优先」，在规则和猎人说明里写明 |
| 狼人杀 PK 后议程里会残留重复的夜晚步骤 | 夜晚步骤只入队一次 |
| 「投资有风险，我觉得3号可疑」被识别成投 3 号 | 指令目标必须出现在开头；狼人杀支持「投给3号」 |
| 程序自动主持的对局可以被接管；任何非玩家都能接管 | 自动主持的对局拒绝接管；只有候补裁判或管理员能接管 |
| 中止后的对局对所有人公开私密日志 | 只有正常结束的对局公开完整复盘 |
| 空闲中止的对局不会在群里公告 | 进行中的对局中止时统一由裁判发出公告 |
| 任何人都能移除别人的候补裁判 | 只能移除自己，或由房主、管理员移除 |
| `since_seq` 大于游标时会跳过未发出的消息 | `since_seq` 只能用于重发 |
| 昵称或发言里的 `{@N}`、`[CQ:…]` 会变成真实的 @ 或 CQ 码 | 写入前清洗；text 格式输出时也让 `[CQ:` 失效 |
| 大话骰「叫到3个5」无法识别 | 前缀改为最长优先匹配 |

额外改进：

- 转交真人消息时，自动去掉开头的「回复」引用和 @裁判；
- 模拟器不再把等待夜晚最短时长误计为超时托管。

### 测试结果（最后一次完整运行）

- `npm run typecheck`：通过。
- `npm test`：7 个测试文件、148 个测试全部通过。
- `npm run build`：通过。
- 用 `dist/cli.js simulate`（种子 1）四款游戏都能完整打完：
  - 狼人杀 9 人（含 2 名真人）：好人阵营胜，0 次超时托管。
  - 谁是卧底 6 人（含 1 名真人）：卧底阵营胜，0 次超时托管。
  - 大话骰 4 人：0 次超时托管。
  - 数字炸弹 5 人（含 2 名真人）：0 次超时托管。
- 冒烟测试：`dist/cli.js serve`，`/health` 和 MCP `initialize` 都正常。

### 已知限制

见 README「已知限制」：

- 裁判能看到发给真人的私聊；
- QQ 私聊需要好友关系，或使用群临时会话；
- 一个群同时只能有一局；
- 狼人杀连续 6 个昼夜无人死亡判平局；
- 只支持单实例部署；
- 报名超时不在群里公告。

### 后续可做

- 提供 OneBot v11 的「代码驱动裁判」参考实现，以及对应的端到端测试。
- 发布到 npm，之后可以直接 `npx bot-game-mcp`。
- 新增游戏，例如成语接龙、你画我猜（文字版）。
- 支持多实例部署：用外部存储代替 JSON 文件，并做跨进程唤醒。
