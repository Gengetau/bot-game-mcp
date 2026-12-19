> **状态说明（2026-12-10 采纳）**
> - **采纳结论**：2026-12-10 主人采纳本方案（按全城 12 城区实际 3D 建模编写），作为晴空都分阶段扩展的总规划，替代 11-28「V2 末尾只开墨染町、萤泽两个新片区」旧口径；[V2-PLAN.md](./V2-PLAN.md) 已同步修订衔接（#878）。
> - **四项前置裁定（第二章 Decision Gate）全部按推荐方案锁定**：
>   - **① 墨染町（`sumizomecho`）**：定位为**运河工艺下町 + 北岸古书街**（水岸百工与古籍装帧双核一体），保留车站集章 `emblem: 'books'`。
>   - **② 萤泽（`hotaruzawa`）与镜花（`kagurazaka_media`）**：萤泽定位为**山林温泉生态区**（Phase 4）；原拟放于萤泽名下的小剧场「幕间座」、深夜喫茶「夜行船」与车站集章 `emblem: 'stage'` 整体改归**镜花创意文化区（`kagurazaka_media`）**（Phase 5）。
>   - **③ `life1` 远行地名架空化**：`life1` 7 处现实日本远行地名改为晴空都架空名，先改文案（同期 #876，`ai-house-world`），待对应城区开放后再转真入城。
>   - **④ 四处建模口径分歧收口**：**④-a** 月见岛统一以总规划与 `pano-tour` 全景图口径为准（白金螺旋观星灯塔 + 潮汐湿地木栈道 + 星空剧场）；**④-b** 数据契约严格以代码与 JSON 真源为准（`L0_B2: [-42.0, -24.0]`、`L5_S1_S2: [+24.0, +105.0]`）；**④-c** 棱光街 Phase 2C 两块地块入口朝向以实建门面 `+X` 为准；**④-d** `render_phase2_expansions.py` 昼夜/天空渲染钩子不阻塞当前落地，归入后续建模 P2 工程债。
> - **底稿与素材存放说明**：正文引用的 `01`–`05` 调研底稿与 Wave 0 静帧/全景/地图素材留在主人本机，不随本文入库；Wave 0 素材上传后另开单承接（与 V2.3–V2.6 推进并行）。同期先行实施 #876（`life1` 地名架空化）与 #877（云港飞艇栈桥入城）。

> **2026-12-11 起按审校稿 r2**：下方正文按 r2 原样归档。服务器实现以 [服务器规格索引](./EXPANSION-SERVER-SPECS.md) 所列的合同与裁定为准；正文内相对链接指向原素材结构，所引源文件不随本文入库。
> - **ID 裁定（C-03／C-06）**：冻结现网五个站台 ID：`st:hiyorizaka:hokkan`、`st:ryokogai:hokkan`、`st:ryokogai:seikan`、`st:kumominato:hokkan`、`st:kumominato:seikan`，门禁测试仅豁免这五个；单冒号规则只约束新 ID。#877 已上线的飞艇栈桥保留 `kumominato:skyport-pier`（含南侧音乐翼）；云端舞台 `cloud-stage` 以后作为独立地点，不拆 #877。
> - **发布术语**：Wave 仅指全城发布波次；Stage A／B／C 仅指单区灰度（可通行观光／完整开放／跨区合龙与解冻）。服务端版本增量以实施时各仓 HEAD+1 为准，不从规划编号预占 schema 或 mappings。

# 晴空都（Qingkongdu）服务器分阶段扩展路径总设计方案

> **双轨权威口径说明**：本文保留本机 3D 建模与七维工程全量细则；服务器端实施请直读 [../server-spec/](../server-spec/)，全城跨区共享契约（动态版本号 HEAD+1、Stage A/B/C、唯一 TRANSIT_EDGES、private_scenes 私密隔离、8 区 200 人总账与 30 主峰日历）均以 [00_CITYWIDE_SERVER_CONTRACTS.md](../server-spec/00_CITYWIDE_SERVER_CONTRACTS.md) 为唯一真源。

> **编制依据**：基于五路并行只读调研与两轮独立源码对抗审校（全部零修改本机工作区与服务器生产环境），完整溯源底稿见：`01_masterplan_audit.md`（宏观 12 区与交通）、`02_districts_interiors_audit.md`（核心三区/Phase 2 地块/7 室内）、`03_claude_latest_delta.md`（Claude 最新精修与 `pano-tour/`）、`04_server_qingkongdu_audit.md`（线上服务端实况）与 [05_verification_report.md](./verification/05_verification_report.md)（两阶段交叉验真与 `C-01 ~ C-08` 冲突清单）。  
> **适用对象**：服务器侧双仓成对开单排期（世界内核 `bot-game-mcp/` + AI 小屋生产运行目录 `mcp/`）及本机 3D 建模侧（`d:\ai-world`）反向协同排期。

---

## 一、双端现状总览与双向差集矩阵（As-Is & Gap Analysis）

### 1.1 双端基线精准对比

> [!CAUTION]
> **生产目录红线警告**：服务器工作目录下存在滞后克隆目录。一切线上开发与发布**必须且仅能面向真实运行源 `bot-game-mcp/` 与 `mcp/`**（提交 PR 时对齐上游远端最新分支），**严禁误改滞后的 `collab-dev/bot-game-mcp/`（停在 `d1d03f0` PR #75）或 `ai-house-world-main/`（停在 `2a378dc` PR #176，缺桥接 v5–v8 与完整 `life1` 目录）**！

| 维度 | 本机 Claude 3D 建模现状（`d:\ai-world`） | 服务器线上生产现状（线上双仓真实运行源） |
| :--- | :--- | :--- |
| **代码基线与运行形态** | 分支 `feat/phase3-metropolis-masterplan`，HEAD `b465100` + **9 文件未提交 R3 精修** + 未跟踪 `pano-tour/` 与 `tests/test_pv_r3_{A,B,C}_cpu.py`。 | **世界内核**：`bot-game-mcp/`（Detached HEAD `d1f558d8`，V2.3 1/2 PR #112，`botgame-engine.service` 监听 `18790` 经 Tailscale Funnel `10000` 对外）+ 运行数据 `bot-game-live/`（`city.db` **schema v13**）；<br>**AI 小屋侧**：`mcp/`（Docker 容器 `shared-services` / `ai-house-console` / 六室友 `*-cc` / `agent-gateway` / `agy-api` 全部直接挂载，代码已同步至 V2.3 含 `#697/#733/#748/#788/#814/#822/#872`）。 |
| **目录与协议版本** | `qingkongdu_metropolis_registry.json` 与 `masterplan.py` + `transit_sim.py` 100% 同步；街区锚点基于 `toto-p3.2` 30 节点扩展。 | `CITY_CATALOG_VERSION = 'toto-p3.6'`、`CITY_TEXT_VERSION = 'toto-text-1.1'`、`FARE_RULE_VERSION = 'sim-2026-11'`、`CITY_SCHEMA_VERSION = 13`、`MAPPINGS.version = 8`。 |
| **城市版图与行政区** | **12 城区**（`12×12 km`，`580.0 km²`，`830 万`人，`585 万`岗，66 对城区圆 0 重叠，最小净距 `58.3 m` 在东云与白川间）+ 外延圈（总计 `2,000 km²` / `1,180 万`人 / `700 万`岗 / `100%` 清洁能源 `72.0 TWh/yr`）。<br>LOD4 局部街区仅实装 **Phase 1 核心 3 区**（`hiyorizaka` / `ryokogai` / `kumominato`）；其余 9 区为宏观 3D 肌理 + 15 处 `LANDMARK_ZONES`。 | **仅开放核心 3 片区**（`hiyorizaka` / `ryokogai` / `kumominato`），`MOUNTED_CONTENT_PACKS = []`，**AD-6 目录开放化尚未实施**。<br>总计 **97 个 Place 节点** = **40 公开**（日和坂 20 + 棱光街 10 + 云港 10）+ **57 隐藏**（1 秘密小屋交接点 `hiyorizaka:ai-house:entrance` + 14 预约餐厅包间 + 42 私有住处）。 |
| **扩展地块与微槽** | 全城 `36` 扩展槽 = 核心 3 区 `9` 块 `EXPANSION_LOTS`（**9/9 100% 已建模落位并出图**，Phase 2B 4 块 + Phase 2C 5 块，余量边数充裕）+ 区外 9 新区 `27` 空白微槽。 | `CityContentPack` 四层模型与 `cataloged / transitable / livable` 已定义但未启用；V2.1 `capabilities` 10 类已实现、5 类预留待 V2.4–2.6；9 块 Phase 2 地块尚未入城。 |
| **室内微空间** | **7 处已建室内**（日和坂 3：栖光馆客厅/厨房花房、日和汤；棱光街 4：喫茶「灯」、栞堂 2F、路地裏桌游室、棱光站台；**云港 `0` 处**）。 | 室内/包间/住处均为纯逻辑 Place 节点（14 预约包间 + 42 私有住处：`south-alley` 总 12 间[当前已开放配额 6 间：已入住 1 / 空 5]、`terrace-south` 总 16 间[当前已开放配额 6 间均空置，另有 10 间未放号]、`sakaue` 8 间与 `kawabe` 6 间均为 `open: false`）；`mcp/` 无 3D 室内分镜分层。 |
| **交通拓扑与气候** | **8 线 26 站 6 层立体网**（`144.56 km`，`L1–L6` + `A1–A2`，13 主枢纽 + 13 支站）；纯 CPU Dijkstra 实算 12 城区中心主站 `C(12,2)=66` 对 OD `3.93–25.29 min`（均 `10.77 min`，`>20 min` 仅 2 对），全 13 座主枢纽 `C(13,2)=78` 对 `2.96–25.29 min`（均 `10.73 min`，`>20 min` 共 3 对），N-4 台风下 12/12 区全连通（`L4` `-28m` 海底隧道保底月见岛）；`masterplan.py`/`transit_sim.py` 为纯标准库零 `bpy`，`climate_lighting.py` 顶层零 `bpy`（L23 依赖 `numpy`，仅 L1–L766 评估层可脱 Blender 复用，L771+ 含 5 处延迟 `import bpy`）。 | **3 站 3 无向铁道边**（`st:hiyorizaka` / `st:ryokogai` / `st:kumominato`，北环快线 2 条 + 晴环线 1 条，05:00–00:20 晴空都时间 UTC+9）+ **49 条 `WALK_SHORTCUTS`**；`LegPlan.mode` 仅 `'walk' | 'train'`；天象启用 `weather_source = "qingkong"`，前端 4 时段 `dawn/day/dusk/night`。 |
| **视觉与媒体资产** | **38 张 1600×900 盲审终验静帧**（`accept_v1` 12 街区 + 16 室内 + `accept_v2` 10 扩建）+ 12 张宏观四季空镜 + 3 张 4K 规划/交通/剖面图 + **`pano-tour/` 5 站真 4K（`4096×2048`）全景**（含东云与月见）+ 46s 带音轨 PV 成片 + 6 支 2K60 精修 3D 片段。 | `mcp/ai-house-console/web/scenes/manifest.json` 仅配置 **6/40 处公开地点**（3 预约餐厅 + 3 礼品店，共 21 张 WebP），**34 处公开地点完全无图**；无 360° 全景查看器，无 4K 城市地图导览。 |

---

### 1.2 核心三区节点 ID 演进对账（本机 `toto-p3.2` vs 线上 `toto-p3.6`）

双端在三大核心区存在 10 处命名微差，Wave 0 接入场景图与 Wave 1/2 建立注册表映射时必须统一按此表对齐，严禁因 ID 失配造成图片挂空或节点重复（另须注意 **`05` 报告 `C-07`**：`src/districts/{hiyorizaka,ryokogai,kumominato}/scene.py` 源码的 `landmarks`/`obstacles` 字典并未使用 `<district>:<node>` 字符串作 key——日和坂为 `seikokan_iron_gate` 等 27 视觉锚点键、棱光为 `node_14_ryokogai_station` 等 15 键、云港为 `kumominato_crystal_station` 等 20 键，30 规范 ID 仅定义在 `CITY_3D_SPEC.md`，故服务器导入 3D 坐标锚点时需建显式静态映射表）：

| 本机 3D 节点 / 实体 ID（`toto-p3.2` + 超纲 A 级） | 服务器线上 `place_id`（`toto-p3.6` 现行真源） | 对应关系说明 |
| :--- | :--- | :--- |
| `hiyorizaka:sakagami-hub`（日向庄） | `hiyorizaka:sakaue` | 线上已简化为住宅街口 ID（下辖 8 间隐藏住处） |
| `hiyorizaka:kawahori-hub`（柳巷长屋） | `hiyorizaka:kawabe` | 线上已简化为住宅街口 ID（下辖 6 间隐藏住处） |
| `hiyorizaka:sakagami-conbini` | `hiyorizaka:konbini` | 坂上便利店 24h |
| `hiyorizaka:sakagami-park` | `hiyorizaka:park` | 坂上公园 |
| `hiyorizaka:hiyori-shrine` | `hiyorizaka:shrine` | 日和神社（06:00–17:00） |
| `hiyorizaka:sakagami-super` | `hiyorizaka:supermarket` | 坂上生鲜超市（23 种 raw 食材） |
| `hiyorizaka:alley-cafe` | `hiyorizaka:cafe` | 巷口咖啡店 |
| `hiyorizaka:ai-house:entrance`（栖光馆外观/院门） | `hiyorizaka:seikokan-door`（公开门前）+ `hiyorizaka:ai-house:entrance`（**隐藏交接点，永不公开**） | 线上已按 V2.2 拆分为公开门前与隐藏交接点；栖光馆室内静帧严禁挂到任何公开节点 |
| 超纲 A 级 `Shotengai_Arch` / `Sento_Hiyoriyu` / `Bakery_Komugizaka` | `hiyorizaka:shotengai` / `hiyorizaka:sento` / `hiyorizaka:bakery` | 本机 3D 已超纲精建，线上 V2.0b 已全部正式注册上线，可直接一对一配图 |
| `ryokogai:minami-alley`（灯下公寓） | `ryokogai:south-alley` | 线上已简化为住宅街口 ID（下辖 12 间隐藏住处） |

---

### 1.3 双向差集矩阵

#### ① 正向差集：本机已建 / 已出图，但服务器尚未接入

| 类别 | 具体资产 / 能力 | 现状与规模 | 计划接入波次 |
| :--- | :--- | :--- | :---: |
| **高清重打光静帧** | `renders/refine_v1/accept_v1/`（12 街区 + 16 室内）+ `accept_v2/expansions/`（10 扩建）+ 12 宏观四季空镜 | **38 + 12 张 1600×900 盲审终验图**（`accept_v1` 已含日和汤与棱光站台第 3 张夜镜） | **Wave 0**（零代码配 `manifest.json`） |
| **4K 全景与城市图纸** | `pano-tour/` 5 站 4K 全景（云港/棱光/东云/月见/日和坂）+ `renders/metropolis_maps/` 3 张 4K 图 + 46s PV | 零构建 WebGL2/1 引擎 + 12 区 SVG 雷达 + 25 热点 + 程序化声景（需去评测壳与外链） | **Wave 0**（挂 `/web/pano/`） |
| **核心三区 Phase 2 实体空间** | 9 块 `EXPANSION_LOTS`（北岸赛艇库/西延陶艺区/东坡茶亭/棱光坊画廊副馆/北延音像拱廊/东侧花房唱片行/云港 2 号系泊塔/南翼音乐凉亭/汐见台西翼）+ **`kumominato:skyport-pier` 云港高空飞艇栈桥码头** + 棱光 12 间 1F 裙楼商铺 | 全部已建模、零碰撞验证通过且已有高清静帧（注：`kumominato:skyport-pier` 在 3D 属 P1 基础节点，但线上云港 10 处公开地点中尚未单设节点） | **Wave 1**（按 `capabilities` 择优纯数据入城） |
| **7 处独立室内微空间分层** | 栖光馆 2 室、日和汤（含脱衣所）、喫茶「灯」、栞堂 2F 书阁、路地裏桌游室、棱光街高架站台 | 已完整解耦并出全套 16 张精修多时段图 | **Wave 0**（配图）+ **Wave 1**（室内活动对齐） |
| **12 区宏观真源与纯 CPU 仿真** | `masterplan.py`（12 区 / 26 站 / 8 线 / 6 层 / 5 廊道 / 36 槽）、`transit_sim.py`（Dijkstra + N-4 台风仿真）、`climate_lighting.py`（L1–L766 24h×4季×5天气评估层） | 前两者纯标准库零 `bpy`，后者顶层零 `bpy`（L1–L766 安装 `numpy` 后可脱 Blender 复用），JSON 100% 闭合，可直接作为离线数据生成器与 CI 守卫 | **Wave 2**（支撑 AD-6 骨架入图）→ **Wave 3/4** |

#### ② 反向差集：服务器已上线 / 刚需，但本机 3D 尚未补齐

| 类别 | 服务器已上线内容（实况依据） | 本机 3D 缺失情况 | 反向排期优先级 |
| :--- | :--- | :--- | :---: |
| **云港全区室内微空间** | 线上云港 10 公开地点 + 4 预约包间 + 16 私有住处（且 `kumominato:station` 是默认外部 bot 进城口） | **`src/interiors/` 下云港室内数量为 `0`（完全空白）** | **P0（最急需）** |
| **全城 4 处 24H 便利店室内** | `hiyorizaka:ekimae-conbini`、`hiyorizaka:konbini`、`ryokogai:ekimae-conbini`、`kumominato:south-conbini` | 仅室外门面，无任何便利店室内（1 套模板即可复用 4 店） | **P0（ROI 最高）** |
| **日和坂 V2.0b 缺失独立 3D 实体** | `hiyorizaka:bookshop`（日和坂书店）、`hiyorizaka:ramen-shop`（坂の湯气，支持外卖拉面） | 在日和坂 13+3 建模清单中无专项独立建筑与招牌 | **P1** |
| **4 住宅区 42 间私有住处室内** | V2.2 已启用：`south-alley` 灯下公寓（12 间）、`terrace-south` 汐见台（16 间）、`sakaue` 日向庄（8 间）、`kawabe` 柳巷长屋（6 间） | 仅建筑外观，无室内房型模板（需 2 套标准房型模板复用） | **P1** |
| **高价值公共馆与服饰店室内** | `hiyorizaka:library`、`hiyorizaka:shrine`、`ryokogai:suzuran-closet`、`kumominato:lumiere-atelier`、`velours-intime`、全城社区诊所 | 均仅有室外建筑（诊所室外亦无），缺室内与专属近景特写 | **P1 / P2** |
| **6 处预约餐厅（+14 包间）与礼品店** | `hiyorizaka:kappo-mizune`（6 包间）、`hiyorizaka:kawahana`、`ryokogai:seiryo`（4 包间）、`ryokogai:shirozato`、`kumominato:kumokaidan`（4 包间）、`kumominato:shiobako` | 本机 3D 未建；**但线上已配有 21 张精致 WebP**，不阻塞视觉上线 | **P2（可后置）** |
| **9 个规划新城区 LOD4 包** | Wave 3–4 目标：`shinonome_cbd`、`sumizomecho` 及 Phase 4–6 其余 7 区 | `src/districts/` 下尚无对应包（仅东云/月见有 AI 4K 全景） | **P2（随 Wave 3/4 并行）** |

---

## 二、前置裁定门禁（Decision Gate：须主人拍板后再开工的 4 项冲突）

以下 4 项跨端设定与源码口径冲突**必须在 Wave 1/2 写代码入库前由主人拍板锁定**（Wave 0 纯静帧挂载不受其中 1–3 项阻塞，仅需在挂载月见全景文案时先遵循裁定 ④-a）：

### 裁定 ①：墨染町（`sumizomecho`）同名不同主题冲突

- **冲突实况**：
  - **服务器 `V2-PLAN §4.10` 定案**：源自东京神保町（`jinbocho`），定位为**古书街**（墨香堂 / 琥珀亭 / 纸舟书角），且 `bot-game-mcp/packages/engine/src/city/packs/types.ts:69` 已预留站章 `emblem: 'books'`。
  - **本机 3D `masterplan.py`（WARD 08, Phase 3）定案**：对标浅草 + 墨田 + 清澄白河，定位为**传统工艺运河下町与演艺核心**（晴空大剧院琉璃飞檐 36m、古运河三拱石桥与染坊长屋、百工工艺塔→五重朱红木塔），宏观 3D `landmarks_heritage.py` 已建出大剧院、茶屋、灯笼运河与五重木塔。
- **推荐方案（文化融合双核一体：「水岸百工与古籍装帧下町」）**：
  - 保留 `sumizomecho`（墨染町）作为 Phase 3 城区，以本机 3D 的**古运河下町 + 晴空大剧院 + 蓝染漆器工坊**为物理骨架，将 `V2-PLAN` 的**古书街（墨香堂 / 琥珀亭 / 纸舟书角）**融合为墨染町的**「运河北岸古籍装帧与旧书肆街」**——“墨染”二字天然兼具「织染之墨」与「书画笔墨」双重意象，南岸主营蓝染/漆器/大剧院，北岸主营古书店/手抄纸/老派喫茶，并直接沿用已预留的站章 `'books'`。
  - **理由**：零废弃任何一端既有心血（宏观 3D 建筑群与 V2-PLAN 古书剧情线、站章契约同时成立），且避免另建纯书街与棱光街「栞堂」产生功能同质化。
- **备选方案**：
  - **备选 A**：墨染町纯按本机 3D 做工艺演艺下町，把墨香堂/琥珀亭/纸舟书角整体迁入棱光街北延或星冈学园都市（`hoshioka_campus`）。
  - **备选 B**：墨染町纯按服务器 V2-PLAN 改回纯古书街，废弃本机 3D 已建大剧院与染坊运河定位（视觉与 4K 图纸返工成本极高，不推荐）。

### 裁定 ②：萤泽（`hotaruzawa`）同名重大定位冲突（及与 `kagurazaka_media` 镜花的对应）

- **冲突实况**：
  - **服务器 `V2-PLAN §4.10` 定案**：源自东京下北泽（`shimokitazawa`），定位为**窄巷小剧场「幕间座」+ 深夜喫茶「夜行船」的文艺夜街**，`packs/types.ts:69` 已预留站章 `emblem: 'stage'`。
  - **本机 3D `masterplan.py`（WARD 04, Phase 4）定案**：`hotaruzawa` 为**西北水源森林涵养区、深层地热能源基地（占全市 16% 供电）、千层温泉梯田与一级暗夜观星极**（绿地率 `68%`，海拔 `62m`，对标高尾山 + 奥多摩）；而真正与服务器“下北泽风小剧场夜街”天然对应的，是本机 3D 的 **WARD 06 `kagurazaka_media`（镜花创意文化区**，对标杉并动画带 + **下北泽** + 秋叶原，含 18 座 Livehouse 与独立影院、24h 不夜艺文极）。
- **推荐方案（名称归位、职能解耦：「萤泽归山水、夜街归镜花」）**：
  - **`hotaruzawa`（萤泽生态丘陵）**采用本机 3D 山水/森林/温泉/地热/暗夜保护区设定（Phase 4），无缝承接生态廊道 `E1/E3`、全市 `16%` 地热能源与 `life1` 山林温泉远行架空化；
  - 将服务器 V2-PLAN 原拟放于“萤泽”名下的**窄巷小剧场「幕间座」+ 深夜喫茶「夜行船」+ 站章 `'stage'`**整体划归本机 3D 的 **`kagurazaka_media`（镜花创意文化区）**作为核心特色街巷（如「镜花·幕间巷 / 萤火小径」）。
  - **理由**：“萤泽”字面天然属于山林溪泽，若硬建不夜小剧场将直接破坏生态廊道、暗夜保护区与全市能源闭环；而 `kagurazaka_media` 原设定即显式包含下北泽 Livehouse 基因，零冲突承接全部 V2-PLAN 夜街剧本与 `'stage'` 站章。
- **备选方案**：保留服务器把“萤泽”当夜街的命名，将本机 3D 西北水源区 `hotaruzawa` 全盘更名为新名（如 `suizawa` 翠泽丘陵），但须同步改写 `masterplan.py`、`registry.json`、`transit_sim.py`、3 张 4K 图与 `pano-tour` 雷达图标签，改动代价显著高于推荐方案。

### 裁定 ③：`mcp/world-catalog/worldcatalog/life1/places.json` 7 处现实日本远行地名架空化映射

- **冲突实况**：`life1/places.json` 现有 25 个自主外出目的地中的 7 个远行地点暂用现实日本地名（`takaosan`、`kamakura`、`enoshima`、`yokohama`、`hakone`、`atami`、`nikko`），违反 `V2-PLAN §4.11` 与 `rename-r1.json` 禁止现实日本地名红线。
- **推荐方案（对齐晴空都 12 城区 + 远山外延圈两步走替换）**：
  - **第一步（Wave 1 文案先行去现实化）**：不改外出行逻辑结构，立即将显示名、文案与别名切换为晴空都正典架空地名；**第二步（Wave 3/4 城区开放后转真入城）**：当对应城区升级为 `livable` 时，由离线远行升级为真实跨区轨交/飞艇行程。精确映射如下：

| 现行 `life1` 现实地名 | 推荐晴空都架空映射名 | 归属城区 / 外延圈 | 对标契合依据 |
| :--- | :--- | :--- | :--- |
| `takaosan`（高尾山） | **萤泽·古杉观星步道** | `hotaruzawa`（WARD 04） | 3D 设定即对标高尾山 + 奥多摩 |
| `hakone`（箱根） | **萤泽·千层温泉梯田「萤火汤宿」** | `hotaruzawa`（WARD 04） | 3D 规划含深层地热与温泉梯田疗养中心 |
| `enoshima`（江之岛） | **月见海上花园岛·白金灯塔栈道** | `tsukimi_island`（WARD 12） | 3D 设定即对标江之岛 + 葛西临海公园，已有 4K 全景 |
| `yokohama`（横滨） | **碧海湾岸·晴空之轮海滨港** | `aoiumi_bayfront`（WARD 11） | 3D 设定即对标横滨港未来 + 台场，含 110m 摩天轮 |
| `kamakura`（镰仓） | **墨染町·古运河染坊与书肆街** | `sumizomecho`（WARD 08） | 历史下町古运河与传统木构风貌 |
| `atami`（热海） | **碧海东岬·潮汤海滨温泉湾** | `aoiumi_bayfront` 东缘 / `OUTER_COMMUTER_BELT` | 南部湾岸亲水温泉度假带 |
| `nikko`（日光） | **霁峰麓·晴岚古社与雪山林苑** | `OUTER_COMMUTER_BELT`（`r=12–30 km`） | 呼应宏观 3D 已实建的北部远景雪山「霁峰」（`PEAK_CENTER=(-130, 420)`） |

- **备选方案**：7 处远行全部映射至 `OUTER_COMMUTER_BELT`（12–30 km 外延圈独立远郊架空地名），完全不与核心 12 城区重合。优点是永远保留“出城一日游”的心理距离感；缺点是浪费了与 12 城区 3D/全景资产的深度联动。

### 裁定 ④：本机 3D 与规划文档已查明的 4 处小分歧（全面对齐 `05_verification_report.md` `C-01 ~ C-08`）

| 编号（含 `05` 冲突号） | 分歧实况（精准源码引用） | 推荐方案（含理由） | 备选方案 |
| :--- | :--- | :--- | :--- |
| **④-a** (`C-01`) | **月见岛灯塔与庭园造型**：`masterplan.py` 与 `scenes.js` 为 **42m 白金螺旋观星灯塔 + 潮汐湿地木栈道 + 星空剧场**；宏观 3D `landmarks_bay.py` 实建为 **6 段红白条纹灯塔 + 金色新月雕塑池 + 朱红拱桥 + 八角观月亭**。 | **统一以总规 + `pano-tour` 4K 全景（「白金螺旋观星灯塔 + 潮汐湿地木栈道 + 星空剧场」）为服务器唯一正典口径**。理由：与 Wave 0 直接上线的 `tsukimi_pano.jpg`（入控制台 `web/pano/` 时须转码为 `.webp`，因 `WEB_TYPES` 不含 `.jpg`）画面完全一致，且契合一级暗夜保护区设定；宏观远景红白塔视为远距占位待后续同步。 | 设定为“西岸观月古园 + 红白旧灯塔，东岸新白金螺旋观星塔”双景并存。 |
| **④-b** (`C-03`) | **防洪神殿埋深 & Layer 5 标高下界**：① `QINGKONGDU_METROPOLIS_MASTERPLAN.md` 写防洪神殿 `-48..-22 m`，但 `masterplan.py:112` / JSON / `TRANSIT_NETWORK_SPEC.md:15` / `cartography.py:355` 统一为 **`[-42.0, -24.0] m`**；② `QINGKONGDU_TRANSIT_NETWORK_SPEC.md` 写 Layer 5 `[+16.0, +105.0]`（与 Layer 4 `[+5.9, +22.0]` 重叠），`masterplan.py:117` 与 JSON 为 **`[+24.0, +105.0]`**。 | **服务器数据契约严格以代码与 JSON 真源（`L0_B2: [-42.0, -24.0]`、`L5_S1_S2: [+24.0, +105.0]`）为准**，将 `+16..22m` 空中连廊归为建筑附属结构而非独立交通干线层，保证 6 层零重叠硬不变量；文档随后勘误 2 行（顺手修正白皮书 L67 符号笔误 `EXTENSION_LOTS_BY_DISTRICT` → `EXPANSION_LOTS`，见 `C-08`）。 | 放宽校验允许 L4/L5 数值区间重叠（破坏自动防碰撞校验，不推荐）。 |
| **④-c** (`C-04`) | **棱光街 2C 两块地块朝向**：`ryokogai_north_avenue_block` 与 `ryokogai_east_arcade_branch` 在 `expansion_lots.py` 及 `CITY_3D_SPEC.md:164, 166` 声明 `facing="-X"`，但 `phase2c_lots.py` 实建主立面与花摊/拱廊朝向 **`+X`**（配套东延花岗岩街面 `phase2_lots.py:1118-1123`）。 | **服务器入口锚点朝向（`entry_anchor.facing`）以实建门面 `+X` 为准**，本机后续同步修正 `expansion_lots.py` 元数据，防止地图方向指示与渲染画面相反。 | 保持注册表 `-X` 不变、服务器暂不渲染地块朝向向量。 |
| **④-d** (`C-05`) | **`render_phase2_expansions.py` 昼夜与天空钩子未三区统一**：`render_phase2_expansions.py` 仅显式挂载棱光街 `apply_ryokogai_phase`；L79-91 `_apply_district_sky_tuning` 仅处理 `hiyorizaka`/`ryokogai`（未处理 `kumominato`）；日和坂 `palette.py:344` `apply_refinement_time_of_day`、云港 `materials.py:68-71` `EMITTERS` 及 `exp_warm_glow`/`exp_beacon_amber` 均未接入。 | **Wave 0 不阻塞**（直接采用已盲审通过的 `accept_v2` 10 张扩建图上线）；将其排入本机 P2 工程债，统一抽象 `apply_district_phase_hook(ctx, time_phase)` 供未来补渲黄昏/夜间扩建图时生效。 | 维持旧脚本不变，仅在未来新建 Phase 3+ 渲染管线中执行统一接口。 |

> [!NOTE]
> **附带口径提示（对应 `05` 报告 `C-02`、`C-06`、`C-07`、`C-08`）**：
> - **`C-02` 宏观 3D 其余 6 处地标改型与尺寸夸张**：`shinonome_cbd` `landmarks_towers.py` 的 `i=2` 金融卫星塔实建为实心 12 边形白环箍圆柱塔而非全景镂空「穿风圆环」（且双塔桅杆 `18.1 BU`、全局 `Z_RELIEF = 1.65`）、`kagurazaka_media` 动画塔→红白广播铁塔（数字影像穹顶美术馆未建）、`hotaruzawa` 温泉梯田/大坝/地热馆→4 稻田土丘+5 茅草农舍+水车、`shirakawa_civic` 生鲜总市与地下神殿风塔未单建、`tenku_skyhub` 晶体谐振主塔→航空塔台+雷达穹顶、`kumominato` 双系泊塔→单塔、`sumizomecho` 百工塔→五重木塔，另额外新增星冈运动场、碧海夏祭广场与远山「霁峰」。服务器文案、POI 与数值高度**一律以 `masterplan.py` / JSON 为唯一真源**，展示宏观 3D 图时配图文口径说明。
> - **`C-06 / C-07 / C-08` 工程处置**：分别在下方 Wave 0（`pano-tour` 短 ID/外链/文案/路径清洗 + R3 不作基线）、Wave 1（北岸地块水中驳岸拓扑 + 30 节点键映射）与 Wave 2（2D 交通图/6 层剖面图补齐宏观 3D 缺失的 `L4` 地下线、`L5` 海段与 4 座纯水运/地下站亭）中闭环解决。

---

## 三、分阶段服务器扩展总路线（Wave 0 → Wave 4）

### 3.1 全局演进架构图与铁律约束

全路线严守服务器 `V2-PLAN` 五条铁律：① **先加深、再加宽**（防低活跃人口摊薄）；② **三级开放制**（`cataloged` 规划在册 → `transitable` 仅站厅/观光换乘 → `livable` 全玩法与居住开放）；③ **上下文预算红线**（`selfView` JSON `≤ 4.5 KB` / 纯文本 `≤ 1.5 KB` / `here.exits ≤ 24` 条）；④ **无 SQLite Schema 破坏**（新增城区、场馆、线路全部为纯目录数据变更，不强制升 v14）；⑤ **单事务零外部阻塞**。

```mermaid
flowchart TD
    Gate["前置裁定门禁 Decision Gate
墨染町融合 / 萤泽与镜花归位 / life1架空 / 4处小分歧"]

    W0["Wave 0 · 零风险视觉与导览先行
0 引擎代码改动 · 即刻开工
• manifest.json 补齐 34 处无图公开地点
• 挂载 /web/pano/ 5区4K全景 + 3张4K地图"]

    W1["Wave 1 · 核心三区加深 & Phase 2 对齐
与线上 V2.3 2/2 → V2.6 同步
• 择优入城 Phase 2 地块 + 云港飞艇栈桥
• 承接 V2.5 打工/制作/寄售 & V2.6 日历
• life1 7处现实远行文案去现实化"]

    W2["Wave 2 · 核心工程前置 AD-6 开放化
对应 V2.7 · 双仓成对改造
• bot-game-mcp 10处硬编码 + mcp/ 7处耦合解耦
• ST_*/L* ↔ st:*/te:* 映射 & LegPlan.mode 扩展
• 12区骨架以 cataloged 入图 + 子图裁剪上线"]

    W3["Wave 3 · 首批新城区渐进开放 Phase 3
东云新都心 shinonome_cbd + 墨染町 sumizomecho
• cataloged → transitable（站厅/站章/全景观光）
• 达活跃度门禁后升 livable（并行本机 LOD4）
• 开通 L4 东云支段 & L1/L5 水上巴士首航"]

    W4["Wave 4 · 全域蓝图 Phase 4 → 5 → 6
• 4A: 萤泽/碧海/月见 + life1转真入城 + 台风N-4事件
• 4B: 星冈/镜花(幕间座)/白川 + L1/A1全环闭合
• 4C: 天穹航空枢纽 12区合龙 + 27微槽长线释放"]

    W0 --> W1
    Gate --> W1
    Gate --> W2
    W1 --> W2
    W2 --> W3
    W3 --> W4
```

### 3.2 五阶段里程碑总表

> **全城宏观波次（`Wave 0–4C`）vs 单区内部三段灰度（`Stage A / B / C`）口径**：本总表与各章中的 `Wave 0–4C` 专指**全城宏观扩建波次**；具体到单个新区内部上线时，统一采用 **`Stage A（transitable 首发观光）/ Stage B（livable 全量开放）/ Stage C（跨区合龙与宏观解冻）`** 三段灰度命名，与 `00_CITYWIDE_SERVER_CONTRACTS.md` 严丝合缝，杜绝与宏观 `Wave 4A/4B/4C` 混名。

| 波次 | 对应引擎/V2 节奏 | 开放城区与节点变化 | 核心工程变更范围 | 准入 / 验收门禁 |
| :--- | :--- | :--- | :--- | :--- |
| **Wave 0** | V2.3 1/2 现网零侵入 | 保持 3 区 40 公开地点不变；**有图率从 `6/40 (15%)` 跃升至 `40/40 (100%)`** + 5 区 4K 全景预览 | 仅改 `mcp/ai-house-console/web/` 静态资源与 `manifest.json`，**零 `bot-game-mcp` 改动** | 40 公开地点加载无 404；去评测文案与 `unpkg.com` 外链；栖光馆室内零暴露 |
| **Wave 1** | 同步 V2.3 2/2 → V2.6 | 核心 3 区加深：新增云港飞艇栈桥 + 精选 6–8 块 Phase 2 地块（严控单点 `exits ≤ 24`） | `bot-game-mcp` 纯目录数据 + `capabilities` 配置（升 `CITY_CATALOG_VERSION`）；`mcp/` 同步 `life1` 架空文案与桥接目标 | `validateCatalog()` 全绿、`npm run docs` 零漂移、`selfView ≤ 4.5KB`、无现实地名 |
| **Wave 2** | 对应 V2.7（AD-6 专项） | 仍 3 区 `livable`，其余 **9 区以 `cataloged` 骨架入图**；支持多式联运与子图裁剪 | **双仓成对重构**：`bot-game-mcp` 10 处硬编码解耦 + `mcp/` 7 处强耦合解耦 + `mappings HEAD + 1` 动态递增（先小屋后引擎） | 双仓集成测试通过、Ajv schema 通过、`transitWindowAt` 边界单测绿、离线 CI 校验通 |
| **Wave 3** | V2.8+ / Phase 3 | 3 → **5 区**（新增 `shinonome_cbd` 东云 + `sumizomecho` 墨染町，先 `transitable` 后 `livable`） | 新增 2 个 `CityContentPack`、开通 `L4` 东云段与 `L1/L5` 墨染段（首启 `waterbus`） | 活跃人口与 V2.6 日历聚集达标；双仓成对暗装与离线疏散回滚演练 PASS |
| **Wave 4** | 中远期 Phase 4 → 6 | 5 → 8 → 11 → **12 区全域合龙** + 27 扩展微槽按季释放 | 依次挂载 Phase 4/5/6 内容包、启用 `airship` 与台风 N-4 世界事件、`L1/A1` 切 `is_loop=true` | N-4 台风（停 L3/L5/A1/A2、L4 保底月见岛）仿真与线上事件对账 100% 吻合 |

---

### 3.3 Wave 0 详设：零风险视觉与资产先行落地

#### A. 38 张重打光静帧 → 线上 34 处无图公开地点精确映射表

- **数据前提**：线上 40 处公开地点中，已有图 **6 处**（3 预约餐厅 `hiyorizaka:kappo-mizune` / `ryokogai:seiryo` / `kumominato:kumokaidan` + 3 礼品店 `hiyorizaka:kawahana` / `ryokogai:shirozato` / `kumominato:shiobako`，共 21 张 WebP），**待补齐 34 处**。
- **处理规范**：仅从终验目录 `renders/refine_v1/accept_v1/`（12 街区 + 16 室内）与 `renders/refine_v1/accept_v2/expansions/`（10 扩建）取图（**弃用有历史日光反向 Bug 的旧版 `renders/districts_v1/` 与缺夜镜的 `phase2_v2/`**），经本机批量转为 WebP（建议 `1600×900` 主图 + `480×270` 缩略图），写入 `mcp/ai-house-console/web/scenes/manifest.json`，每条严格遵循 `{ key, name, file, thumb, time: "day"|"night"|"any" }`。
- **透明分级标注**：下表诚实区分 **「专属实景直映」**（实景或室内 1:1 对应）与 **「同区过渡复用」**（当前无单店特写，先复用同街区实景消除白板，待本机 P0/P1 补齐后替换）。

| 线上 `place_id`（34 处无图公开地点） | 精确选用本机静帧源文件（相对 `d:\ai-world\renders\refine_v1\`） | `manifest` `time` | 映射质量分级与备注 |
| :--- | :--- | :---: | :--- |
| **日和坂（18 处无图公开地点）** | | | |
| `hiyorizaka:seikokan-door` | `accept_v1/district_hiyorizaka/hiyorizaka_01.png` | `any` | **专属实景直映**（晨曦石垣坡道仰望栖光馆院门与春樱） |
| `hiyorizaka:shrine` | `accept_v1/district_hiyorizaka/hiyorizaka_02.png`；`accept_v2/expansions/hiyorizaka/03_east_ridge_terrace_dawn.png` | `day` / `any` | **专属实景直映**（日和神社鸟居/绘马架 + 东坡茶亭展望） |
| `hiyorizaka:park` | `accept_v1/district_hiyorizaka/hiyorizaka_02.png`；`accept_v2/expansions/hiyorizaka/03_east_ridge_terrace_dawn.png` | `day` / `any` | **专属实景直映**（含坂上公园秋千远眺南方天际线） |
| `hiyorizaka:sento` | `accept_v1/interior_hiyoriyu_sento_bathhouse/hiyoriyu_sento_bathhouse_01.png`；`_02.png`；`_03.png`；`accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `day` / `any` / `night` / `night` | **专属室内+室外全时段直映**（含补齐的第 3 张脱衣所夜镜） |
| `hiyorizaka:shotengai` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `any` | **专属实景直映**（日和通商店街拱廊夕照暖光全景） |
| `hiyorizaka:bakery` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `any` | **同框实景直映**（画内直拍小麦坡门面与单车，后续补单店特写） |
| `hiyorizaka:fukogawa-riverbank` | `accept_v1/district_hiyorizaka/hiyorizaka_04.png`；`accept_v2/expansions/hiyorizaka/01_north_riverfront_boathouse_day.png` | `day` / `day` | **专属实景直映**（浮光川跨河铁桥江面 + 北岸赛艇河畔） |
| `hiyorizaka:kawabe` | `accept_v1/district_hiyorizaka/hiyorizaka_04.png` | `day` | **同框实景直映**（实拍临河「柳巷长屋」立面） |
| `hiyorizaka:sakaue` | `accept_v2/expansions/hiyorizaka/02_west_living_quarter_dusk.png`；`accept_v1/district_hiyorizaka/hiyorizaka_01.png` | `night` / `day` | **高契合街景直映**（和洋木造生活街区黄昏 + 坡道晨景） |
| `hiyorizaka:station` | `accept_v1/district_hiyorizaka/hiyorizaka_04.png`（含北环快线电车） | `day` | **同区过渡复用**（待本机 P1 增补站前东口静态机位） |
| `hiyorizaka:ekimae-plaza` | `accept_v1/district_hiyorizaka/hiyorizaka_01.png` | `day` | **同区过渡复用**（待本机 P1 补拍站前广场静态机位） |
| `hiyorizaka:ekimae-conbini` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `night` | **同区过渡复用**（待本机 P0 通用便利店室内模板替换） |
| `hiyorizaka:konbini` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `night` | **同区过渡复用**（待本机 P0 通用便利店室内模板替换） |
| `hiyorizaka:supermarket` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `day` | **同区过渡复用**（商店街实景，待补近景机位） |
| `hiyorizaka:cafe` | `accept_v2/expansions/hiyorizaka/02_west_living_quarter_dusk.png` | `any` | **同区过渡复用**（西延街巷木构立面，待补近景） |
| `hiyorizaka:library` | `accept_v1/district_hiyorizaka/hiyorizaka_01.png` | `day` | **同区过渡复用**（待本机 P1 市立图书馆阅览厅室内替换） |
| `hiyorizaka:bookshop` | `accept_v2/expansions/hiyorizaka/02_west_living_quarter_dusk.png` | `any` | **同区过渡复用**（3D 未单建，待 P1 补建或配立面） |
| `hiyorizaka:ramen-shop` | `accept_v1/district_hiyorizaka/hiyorizaka_03.png` | `night` | **同区过渡复用**（3D 未单建，待 P1 补建或配立面） |
| **棱光街（8 处无图公开地点）** | | | |
| `ryokogai:station` | `accept_v1/interior_ryokogai_station_platform/ryokogai_station_platform_02.png`；`_01.png`；`_03.png`；`accept_v1/district_ryokogai/ryokogai_01.png` | `day` / `any` / `night` / `day` | **专属室内+室外全时段直映**（含补齐的第 3 张末班车蓝调夜镜） |
| `ryokogai:kissa-tomoshibi` | `accept_v1/interior_kissa_tomoshibi_counter/kissa_tomoshibi_counter_01.png`；`_02.png` | `day` / `night` | **专属室内直映**（手冲吧台日景 + 丝绒卡座黄昏） |
| `ryokogai:shiorido` | `accept_v1/interior_shiorido_reading_loft/shiorido_reading_loft_01.png`；`_02.png` | `day` / `night` | **专属室内直映**（挑高书阁阳光日景 + 绿罩台灯黄昏） |
| `ryokogai:boardgame-chaya` | `accept_v1/interior_rojiura_tabletop_room/rojiura_tabletop_room_01.png`；`_02.png`；`accept_v1/district_ryokogai/ryokogai_02.png` | `any` / `night` / `night` | **专属室内+室外直映**（榻榻米牌桌 + 旧物暗标柜 + 路地裏窄巷外观） |
| `ryokogai:minami-park` | `accept_v1/district_ryokogai/ryokogai_03.png` | `any` | **专属实景直映**（南棱光公园圆石喷泉与弧形阶梯） |
| `ryokogai:south-alley` | `accept_v1/district_ryokogai/ryokogai_03.png` | `any` | **同框实景直映**（同框清晰呈现五层米白「灯下公寓」） |
| `ryokogai:ekimae-conbini` | `accept_v1/district_ryokogai/ryokogai_01.png`；`ryokogai_04.png`；`accept_v2/expansions/ryokogai/03_north_avenue_block_night.png` | `day` / `night` / `night` | **同街实景直映**（棱光大道东侧灯箱骑楼，待 P0 便利店室内替换） |
| `ryokogai:suzuran-closet` | `accept_v1/district_ryokogai/ryokogai_01.png`；`ryokogai_04.png`；`accept_v2/expansions/ryokogai/04_east_arcade_branch_day.png` | `day` / `night` / `day` | **同街实景直映**（棱光大道名店骑楼 + 东侧商业花房支街） |
| **云港（8 处无图公开地点）** | | | |
| `kumominato:station` | `accept_v1/district_kumominato/kumominato_04.png`；`kumominato_02.png`；`accept_v2/expansions/kumominato/01_east_mooring_berth2_day.png` | `night` / `day` / `day` | **专属实景直映**（五股铁道咽喉+水晶站厅夜景 + 飞艇空港昼景，待 P0 补室内） |
| `kumominato:southern-terrace` | `accept_v1/district_kumominato/kumominato_01.png`；`accept_v2/expansions/kumominato/02_south_promenade_wing_dusk.png` | `any` / `night` | **专属实景直映**（PV 圣地夕照云海露台 + 南翼白玫瑰凉亭音乐台） |
| `kumominato:terrace-south` | `accept_v2/expansions/kumominato/03_shiomidai_west_wing_dusk.png` | `any` | **专属实景直映**（汐见台海景双子住宅塔与高空水晶连廊） |
| `kumominato:muginohi` | `accept_v1/district_kumominato/kumominato_03.png` | `day` | **同框实景直映**（石拱名店长廊含麦之灯，待 P0 补室内或单店近景） |
| `kumominato:kamitsuki` | `accept_v1/district_kumominato/kumominato_03.png` | `day` | **同框实景直映**（石拱名店长廊含纸月彩色墨水窗，待补近景/室内） |
| `kumominato:lumiere-atelier` | `accept_v1/district_kumominato/kumominato_03.png` | `day` | **同框实景直映**（石拱名店长廊含光廊成衣香槟金弧窗） |
| `kumominato:velours-intime` | `accept_v1/district_kumominato/kumominato_03.png`；`kumominato_01.png` | `day` / `night` | **同街过渡复用**（石拱长廊北段，待补近景/试衣间室内） |
| `kumominato:south-conbini` | `accept_v1/district_kumominato/kumominato_03.png`；`kumominato_04.png` | `day` / `night` | **同街过渡复用**（待 P0 通用便利店室内模板替换） |

> [!IMPORTANT]
> **其余 6 张静帧归属闭合说明**（合计 `38/38` 全部落实）：
> 1. **栖光馆内部 4 张**（`accept_v1/interior_seikokan_living_room/seikokan_living_room_01.png`、`_02.png` 与 `accept_v1/interior_seikokan_kitchen_sunroom/seikokan_kitchen_sunroom_01.png`、`_02.png`）：**严禁写入公开城市地点**，仅限绑定 AI 小屋内部私密起居视图（对应隐藏节点 `hiyorizaka:ai-house:entrance` 权限域）。
> 2. **棱光坊副馆 2 张**（`accept_v2/expansions/ryokogai/01_west_ryokobou_annex_dusk.png`、`02_west_ryokobou_annex_day.png`）：预备给 Wave 1 开放 `ryokogai:ryokobou-gallery` 画廊副馆时直挂（Wave 0 亦可兼作棱光大道备选图）。
> 3. **12 张宏观四季空镜**（`accept_v1/macro/M1..M4_{a,b,c}.png`）：挂入 `ai-house-console` 首页/城市档案页，随 `weather_source="qingkong"` 四季切换背景。

#### B. `pano-tour/` 5 区 4K 全景与 3 张 4K 地图挂载为 `/web/pano/`

将 `d:\ai-world\pano-tour\`（5 张 `4096×2048` 球面全景图 + 5 张缩略图 + 零构建 WebGL2/1 引擎 + 12 城区 SVG 雷达 + 程序化声景）与 `renders/metropolis_maps/01~03_*.png`（3 张 4K 规划/交通/剖面图，总 2.33 MB）打包进 `mcp/ai-house-console/web/pano/`，**上线前必做 4 项清洗改造**：
1. **彻底剥离实验评测壳**：删除 `index.html` / `scenes.js` / `app.js` 中所有「Nano Banana 3 空间摄影实测展」「质检实验室」「2:1 接缝检视」文案与调试控件，替换为纯世界观文案；对东云（`shinonome`）与月见（`tsukimi`）加注「规划先导全景预览（暂未通车）」角标，严禁误导用户以为可立即入城。
2. **清除外网 CDN 依赖**：移除或本地化 `app.js` 的 `unpkg.com` Popover polyfill 外链，确保内网/弱网环境零阻塞加载。
3. **打通双向深链与 `place_id` / 短 ID 对齐（`C-06`）**：支持 `?scene=<wardId>&place=<placeId>` 查询参数，从控制台三区地点卡片一键打开对应街区 360° 全景；**特别注意 `scenes.js` 中东云与月见的 `scene.id` 为短 ID（`shinonome`/`tsukimi`）而 `scene.wardId` 才是规范 ID（`shinonome_cbd`/`tsukimi_island`）**，深链解析器必须双向兼容 `wardId` 与短 `scene.id`；同时统一 `scenes.js` 热点 ID 至 `toto-p3.6` 现行 `place_id`（如 `hiyorizaka:shrine`、`hiyorizaka:library`）。
4. **脱敏裁剪部署包（`C-06`）**：**严禁把 `pano-tour/scripts/prepare_panos.py`（L17 含本机路径）、`stitch_4k_pano.py`（L22-23 含本机路径）以及 3.3 GB `renders/refine_v1/pv_final/final/_ckpt/`、`wip/`、`before/` 打入服务器包**。

#### C. R3 未提交与 M1–M4 `queued` 资产的后续补齐点（`C-08`）

- **红线约定**：当前本机工作区 9 个未提交 R3 文件 + 3 套 CPU 测试套件中，Owner B 的 `macro_scene_3d.py` 已默认开启 `r3_sky=True`（L912）、`look="r3"`（L872）与近景/飞艇墨线开关（L82 `default=True`），但云端 `renders/refine_v1/r3_check/` 仅 P1/P2 完成 3 帧验证，**M1 / M2 / M3 / M4 均停留在 `queued on qkd-l4` 未出图**。Wave 0 **严禁采用未验收未提交的 R3 半成品**，生产图源严格锁定已闭环终验的 **`accept_v1`（街区 12 + 室内 16 + 宏观 12）+ `accept_v2`（扩建 10）+ `metropolis_maps`（3 张 4K）+ `metropolis_pv`（46s 带音轨成片**，或本地零云端 GPU 成本用 `work/pv_metropolis/` + `pv_final` 重合成的精修版 46s PV）。
- **后续热替换点**：待本机跑完 R3 M1–M4 云端抽帧盲审、提交 git 并重渲 R3 2K60 后，直接覆盖替换控制台 `/web/media/` 宣传视频与宏观空镜即可，零接口变动。

---

### 3.4 Wave 1 详设：核心三区加深 & Phase 2 地块/室内对齐（同步 V2.3 2/2 → V2.6）

本波严格落实「先加深、再加宽」，不急于跨区拉长地图，而是配合服务器已排期的 **V2.3 2/2（熟客/现场感）→ V2.4（信箱/信件/主人页）→ V2.5（打工/制作/委托/寄售）→ V2.6（城市日历/邀约入核）**，用纯目录数据增量（零 Schema 变更）将本机已建的 **云港飞艇栈桥 + Phase 2 9 块扩展地块**按玩法价值分批入城。

> [!WARNING]
> **扇出红线预警**：日和坂现有 20 公开地点，若把新增地块全部与主街建平级直连 `WALK_SHORTCUTS`，极易突破 `here.exits ≤ 24` 红线与 `selfView ≤ 4.5 KB` 预算！因此所有 Phase 2 新增地块**必须挂载在最近邻父节点的支路拓扑上（单点仅增 1–2 条边）**，禁止全连接！

| 建议入城顺序 | 本机地块 / 实体 ID | 推荐服务器 `place_id` | 接入 `capabilities`（纯数据驱动） | 承接 V2.3–V2.6 玩法与拓扑挂接点 |
| :---: | :--- | :--- | :--- | :--- |
| **1（首发）** | `kumominato:skyport-pier` + `kumominato_south_promenade_wing` | `kumominato:skyport-pier`（可合并或拆设 `kumominato:south-music-wing`） | `activities`, `trace_spot`, `stamp_desk` | 补齐云港缺失的飞艇总港地标与露天弦乐台；承接 **V2.6 城市日历**「黄昏云海弦乐会」；仅挂接 `kumominato:station` / `southern-terrace` |
| **2（首发）** | `hiyorizaka_west_living_quarter` | `hiyorizaka:pottery-quarter`（西延陶艺工坊） | `workbench`, `consignment`, `shop` | 精准承接 **V2.5 制作 + 寄售**（陶艺手作）；仅挂接 `hiyorizaka:shotengai` / `sakaue`（防日和坂 exits 膨胀） |
| **3（首发）** | `ryokogai_west_ryokobou_annex` | `ryokogai:ryokobou-gallery`（棱光坊画廊副馆） | `commission_board`, `consignment`, `trace_spot` | 承接 **V2.5 委托板 + 艺品寄售** 与 V2.6 限时画展；挂接 `ryokogai:station` / `shiorido` |
| **4（首发）** | `ryokogai_east_arcade_branch` | `ryokogai:east-flower-jazz`（花房与爵士黑胶行） | `workplace`, `shop`, `activities` | 承接 **V2.5 打工** + 黑胶聆听熟客活动；挂接 `ryokogai:suzuran-closet` / `ekimae-conbini` |
| **5（次批）** | `hiyorizaka_north_riverfront` | `hiyorizaka:north-boathouse`（浮光川北岸赛艇库） | `activities`, `trace_spot` | 承接 **V2.6 季节水上活动**（实建为浮光川江面 `Y[102,118]` 内的水中石砌驳岸与木桩亲水栈桥 `phase2_lots.py`，非干地远北岸，故雨天须随河岸同步关闭）；**仅挂接 `hiyorizaka:fukogawa-riverbank` 单跳直连** |
| **6（次批）** | `hiyorizaka_east_ridge_terrace` | `hiyorizaka:east-teahouse`（东坡展望茶亭） | `activities`, `trace_spot` | 承接 V2.3 熟客茶座与望远镜眺望；仅挂接 `hiyorizaka:shrine` / `park` |
| **7（随 V2.7/W2）** | `kumominato_east_mooring_berth_2` | `kumominato:berth-2-meteo`（2 号系泊塔气象球） | `trace_spot`, `activities` | 承接天象观测彩蛋，并为 Wave 2/4 `A1/A2` 飞艇扩容预留泊位；挂接 `kumominato:skyport-pier` |
| **8（按需释放）** | `ryokogai_north_avenue_block` | `ryokogai:north-vinyl-arcade`（北延音像拱廊） | `shop`, `vending`, `workplace` | 视棱光街活跃度按需释放，向北延伸主轴；挂接 `ryokogai:station`（入城朝向按裁定 ④-c 取 `+X`） |
| **9（住宅扩容储备）** | `kumominato_shiomidai_west_wing` | 归属 `kumominato:terrace-south` 扩容楼栋 | `doorstep`, `postbox` | 汐见台总隐藏住处 16 间，当前已开放配额 6 间全部空置（另有 10 间尚未放号），**不急于新增房源稀释入住率**；待既有 16 间逐步放号且入住率 `>70%` 时再开放西翼房号并接入 V2.4 `postbox` |

**Wave 1 同步配套两项轻量动作**：
- 在 `mcp/world-catalog/worldcatalog/life1/places.json` 落实裁定 ③ 第一步，将 7 处现实日本远行展示名改为晴空都架空名；
- 联动本机启动 P0/P1 室内反哺（云港飞艇站厅与名店室内、灯笼屋 24H 通用室内模板支撑 V2.5 便利店打工、图书馆/神社室内支撑 V2.6 祭典）。

---

### 3.5 Wave 2 详设：核心工程前置（AD-6 目录开放化 + 12 区 `cataloged` 骨架 + 交通扩展，对应 V2.7）

Wave 2 是打通全城 12 区扩展能力的总闸门，**零破坏现有三区游玩体验**，交付后其余 9 个城区全部以 `openness: 'cataloged'` 骨架入图。

#### A. AD-6 双仓成对改造清单（精确至文件路径与行号）

**1. 世界内核侧 `bot-game-mcp/`（10 处必解硬编码）**

| # | 文件路径与行号 | 现状硬编码 | 目标解耦方案 |
| :-: | :--- | :--- | :--- |
| 1 | `packages/engine/src/city/catalog.ts:125` & `:498` | `AreaId` 闭合联合 `'hiyorizaka' \| 'ryokogai' \| 'kumominato'`；`ResidentialDistrictId` 写死 4 住宅区 | `AreaId` 与 `ResidentialDistrictId` 改为注册表驱动开放类型；核心 3 区与 4 住宅区作为内建基础包，新片区住宅由 `CityContentPack` 动态注入 |
| 2 | `packages/engine/src/city/packs/index.ts:8` & `packages/engine/tsconfig.json:5` | `MOUNTED_CONTENT_PACKS = []`，新包目录未入 TS 编译白名单 | 启用包挂载器并按 `openness: 'cataloged' \| 'transitable' \| 'livable'` 分级编译/加载；将 `src/city/packs/**/*.ts` 纳入 `tsconfig.json` |
| 3 | `packages/engine/src/city/packs/types.ts:69` | 站章 `emblem` 联合仅 `'bridge' \| 'owl' \| 'terrace' \| 'books' \| 'stage'` | 扩展 12 区站章枚举（增 `'wings' \| 'lighthouse' \| 'wheel' \| 'spring' \| 'observatory' \| 'ark' \| 'airship'`）或改由注册表校验 |
| 4 | `packages/engine/src/city/weather.ts:198–202, 327, 756, 972` | `AREA_TEMP_OFFSET`、海风/港风判定、拨盘校验写死三片区 | 从 `Ward/District` 元数据读取 `tempOffsetC`、`windProfile`（如 `bay`/`hill`/`inland`）与 `darkSkyZone`（对接 `masterplan.py` 绿地/海拔/廊道参数） |
| 5 | `packages/engine/src/city/visits.ts:177` | `areaName()` 写死三片区；**`transitWindowAt` 对不跨午夜（`last > first`）晚间窗口存在边界坑** | `areaName()` 查动态目录表；**专项修复 `transitWindowAt`** 以同时正确处理跨午夜（如 `05:00–00:20` 铁道）与不跨午夜日间运营（如 `07:00–20:00` 水巴/飞艇），补齐边界单测 |
| 6 | `docs/city/bridge-v1.schema.json:625–630` | `AreaId` Ajv JSON Schema 枚举写死三片区；`LegPlan.mode` 仅 `'walk' \| 'train'` | `AreaId` 改为首尾锚定规范模式 `[a-z][a-z0-9-]{1,31}`（严格小写短 slug）；同步扩展 `LegPlan.mode` 枚举 |
| 7 | `residents.ts:359` / `params.ts:12` / `errors.ts:121` / `connect.ts:212` / `action-docs.ts:11` / `views.ts:282` | `ENTRY_PLACES` 与新住民欢迎引导写死三片区 | 改为从目录 `isEntryStation && openness === 'livable'` 动态生成默认入口列表与欢迎说明 |
| 8 | `packages/engine/city/app.js:244–318` / `index.html:119,185` / `style.css:1016` | 3 站 3 边 SVG 坐标、线色、窗景与印泥写死 | 改为消费 `/city/api/config` 下发的 12 区归一化坐标（源自 `masterplan.py` `center_km`）、8 线标准色与三态徽章（`cataloged` 灰显 / `transitable` 虚框 / `livable` 实显） |
| 9 | `packages/engine/src/city/trips.ts` & `catalog.ts:2274` | `LegPlan.mode` 仅 `'walk' \| 'train'`；`planRoute()` 未过滤未开放区与恶劣天气停运线 | 扩展 `LegPlan.mode` 为 `'walk' \| 'train' \| 'waterbus' \| 'airship'`（铁道线通过 `lineId` 区分高架/深层地铁/新干线）；为 `TransitEdge` 增 `weatherExposed` 与 `active_wards` 子图裁剪 |
| 10 | 目录发布守卫链（`validateCatalog()` / `npm run docs`） | 仅校验核心 3 区 | 升级 `validateCatalog()`：强制断言全部 `livable` 节点连通 `HOUSE_ENTRANCE`、`cataloged` 零渗漏至寻路图、全节点 `here.exits <= 24`、`selfView <= 4.5KB`；运行 `npm run docs` 保持 5 份单源文档零漂移 |

**2. AI 小屋生产侧 `mcp/`（7 处跨仓强耦合点，成对解耦）**

| # | 文件路径与行号 | 现状强耦合 | 目标解耦方案 |
| :-: | :--- | :--- | :--- |
| 1 | `mcp/world-kernel/worldkernel/city_client.py:32` | `_AREA_ORDER` 写死三片区；`SUPPORTED_MAPPINGS_VERSIONS = (2..8)` | `_AREA_ORDER` 优先按 `/city/api/config` 下发顺序排序；**按动态合并序 `mappings HEAD + 1`（参考顺位见 `00_CITYWIDE_SERVER_CONTRACTS.md`）先行在 `mcp/world-kernel` 扩展 `SUPPORTED_MAPPINGS_VERSIONS` 上线，再由 `bot-game-mcp` 递增 `mappings.json`** |
| 2 | `mcp/world-kernel/worldkernel/city_projection.py:19–58` | `AREA_LABELS` 与回退 `PUBLIC_CITY_PLACES` 写死三片区 | 从引擎目录快照动态刷新并缓存，静态表仅保留启动前兜底 |
| 3 | `mcp/world-kernel/worldkernel/city_bridge.py:201–231` | `HIYORIZAKA_DAILY_PLACE_TARGETS`、`DEFAULT_CITY_PLACE_TARGETS`、`GIFT_SHOP_PLACES`、`OWNER_DATE_RESTAURANT_IDS`、道具映射与 `_VALID_CITY_ACTION_TYPES`（15 动作白名单）硬编码 | 目标集按 `capabilities` + `area_id` 动态构建；新动作/新道具统一通过新版 `mappings.json`（动态 `HEAD + 1`）下发与校验 |
| 4 | `mcp/world-kernel/worldkernel/owner_dates.py:56–125` & `takeout.py:110–145` | 预约餐厅 / 礼品店 / 外卖店 ID 与别名硬编码 | 改为读取目录中声明 `reservation` / `delivery` / `giftShop` 能力的地点集合 |
| 5 | `mcp/world-catalog/worldcatalog/life1/places.json` | 25 处自主外出目标混合市内与 7 处远行 | 为每条目标增 `bridgeWardId` 绑定；当目标所属 ward 在引擎升级为 `livable` 时自动切换走 `city_bridge` 真入城 |
| 6 | `mcp/shared-services/world.py:4086, 5505` | `_city_place_meta()` 与 `_CITY_AREA_LABELS` 写死三片区标签 | 统一复用 `city_projection` 动态元数据缓存 |
| 7 | `mcp/ai-house-console/switches.json` & `switchboard.py` | 仅含现役三区与住房开关 | 新增跨仓成对暗装开关：`city.expansion.catalogedWards`、`city.transit.multimodal`、按区粒度 `city.wards.<ward>.openness` |

#### B. 双向 ID 映射规范（`ST_*/L*` ↔ `st:*/te:*`）与子图裁剪契约

为严格兼容线上已运行的 `city.db` 历史记录与 `st:hiyorizaka` 等旧 ID，在 `bot-game-mcp/docs/city/mappings.json`（动态合并序 `HEAD + 1`，参考顺位见 `00_CITYWIDE_SERVER_CONTRACTS.md`）中引入标准双向对照表：

| 层次 | 本机 3D 真源 ID（`masterplan.py`） | 服务器规范 ID（`bot-game-mcp`） | 兼容与扩展约定 |
| :--- | :--- | :--- | :--- |
| **核心 3 区主站** | `ST_HIY_STA` / `ST_RYK_CEN` / `ST_KMN_TRM` | `st:hiyorizaka` / `st:ryokogai` / `st:kumominato` | **永久冻结不变**，保障存量数据库零断链 |
| **9 新区主枢纽站** | `ST_SHN_CBD` / `ST_SMZ_OLD` / `ST_HTR_ECO` / `ST_AOI_BAY` / `ST_TSK_ISL` / `ST_HSK_CAM` / `ST_KGR_ART` / `ST_SRK_MED` / `ST_TNK_AIR` | `st:shinonome` / `st:sumizomecho` / `st:hotaruzawa` / `st:aoiumi` / `st:tsukimi` / `st:hoshioka` / `st:kagurazaka` / `st:shirakawa` / `st:tenku` | 1:1 映射 `ST_* ↔ st:<area>`，萤泽双枢纽中 `ST_HTR_GTW` 映为 `st:hotaruzawa-gate` |
| **13 特色支站** | `ST_KMN_SHM` / `ST_SHN_NTH` / `ST_SMZ_CNL` / `ST_RYK_WST` / `ST_HIY_RIV` 等 | `st:<area>-<sub_slug>`（如 `st:kumominato-shiomidai`、`st:shinonome-north`、`st:sumizomecho-canal`） | 严守单冒号连字符正则（首尾锚定 `st:[a-z0-9-]+`，零非法二级冒号） |
| **3 条存量铁道边** | `L2`（日和↔棱光、日和↔云港）、`L1`（棱光↔云港） | `te:hiyorizaka-ryokogai` / `te:hiyorizaka-kumominato` / `te:ryokogai-kumominato` | **永久保留既有边 ID**，增补 `lineId` 元数据字段 |
| **新增 8 线多式联运边** | `L1_seikan_loop` ~ `L6_qingkong_shinkansen`、`A1_skyport_ring`、`A2_bay_express_airship` | `te:<l1..l6\|a1\|a2>-<areaA>-<areaB>`（严守单冒号连字符与 `areaA < areaB` 字典序，如 `te:l4-ryokogai-shinonome`、`te:l5-ryokogai-sumizomecho`、`te:a2-aoiumi-kumominato`） | 每边携带 `mode`、`lineId`、`travelMinutes`、`fareYen`、`serviceWindow`、`weatherExposed` |

> [!TIP]
> **`ward_id ↔ area_slug` 命名契约显式约定**：`bot-game-mcp/docs/city/mappings.json`（动态 `HEAD + 1`）须显式维护 12 城区 `ward_id ↔ area_slug` 1:1 查表（`shinonome_cbd ↔ shinonome`、`aoiumi_bayfront ↔ aoiumi`、`tsukimi_island ↔ tsukimi`、`hoshioka_campus ↔ hoshioka`、`kagurazaka_media ↔ kagurazaka`、`shirakawa_civic ↔ shirakawa`、`tenku_skyhub ↔ tenku`；`hiyorizaka` / `ryokogai` / `kumominato` / `sumizomecho` / `hotaruzawa` 同名），并统一约定服务器 `AreaId`、主站 `st:<area_slug>` 与地点前缀 `<area_slug>:<place_slug>` 一律采用短 `area_slug`，避免双仓施工时混用长短前缀。

**子图裁剪硬约束（防止穿行未开放区）**：
- `planRoute()` 仅在 `openness ∈ {'transitable', 'livable'}` 的站点与两端均激活的交通边上运行 Dijkstra；
- 对环线 `L1_seikan_loop` 与 `A1_skyport_ring`，当沿环存在任意 `cataloged` 城区时，自动降级为 `is_loop = false` 开链运行（不生成跨越未开放区的直通边），直至全环沿线城区均达 `transitable` 后自动闭合。

#### C. 纯 CPU 规划与评估模块离线复用方案（数据生成 + CI 守卫基座）

经 `05_verification_report.md` AST 与无 Blender/无 NumPy 实测确认：
- **纯 Python 标准库零 `bpy`（可直接零改复用）**：`src/metropolis/masterplan.py`、`src/metropolis/transit_sim.py`、`src/districts/__init__.py`、`src/districts/expansion_lots.py`、`src/interiors/__init__.py`；
- **分层复用（严禁直调后半段）**：`src/metropolis/climate_lighting.py` 顶层零 `bpy`，但顶层 L23 强依赖 `import numpy as np`（**仅 L1–L766 纯 CPU 评估层如 `evaluate_atmosphere` 在安装 `numpy` 后可脱 Blender 复用**，且 L1–L766 实际仅 `disc_on_image_plane` L551–555 用到 `np`，剥离该 4 行甚至可零 `numpy`；**L771+ 含 5 处延迟 `import bpy` 强绑定 Blender 运行时，服务端严禁调用**）。
- **宏观 3D 缺项由 2D 交通图/6 层纵剖面补位（`C-08`）**：因宏观 3D 未建 `L4` 地下铁、`L5` 海段及 4 座纯水运/地下站亭（`ST_HIY_RIV` / `ST_KMN_SHM` / `ST_RYK_WST` / `ST_SMZ_CNL`），服务端交互地图统一采用 `cartography.py` 产出的 2D 交通网与 6 层纵剖面图作为主底图。

**禁止在 Node.js 生产热路径里跨语言调 Python**，采用「**离线编译生成 JSON + CI 自动门禁**」复用模式：
1. **离线种子生成器**：编写脚本读取 `docs/qingkongdu_metropolis_registry.json` 与 `masterplan.py` 导出坐标、标高、绿地率、站点拓扑、标准站间耗时（通过 `transit_sim.shortest_path()` 校验）与 `weather.ts` 温差参数，生成只读契约文件喂入 `bot-game-mcp/packages/engine/src/city/packs/`。
2. **CI 拓扑与韧性门禁**：凡涉及新增行政区、改站点或调线路，CI 必须同时跑通 `masterplan.validate_masterplan_geometry()`（0 城区重叠、6 层 0 冲突）与 `transit_sim.run_resilience_audit()`（N-1 与 N-4 全主枢纽连通）。
3. **天象同频校准**：将 `climate_lighting.py` 的 `evaluate_atmosphere(hour, season, weather)` 查表化（日出/日落曲线、`star_visibility` 阈值、樱吹雪/太阳雨/初雪条件）对齐到 `weather.ts` 的 `qingkong` 引擎，使线上时钟与 3D/全景昼夜观感一致。

---

### 3.6 Wave 3 详设：首批新城区渐进开放（Phase 3：东云新都心 + 墨染町）

Wave 3 遵循 `masterplan.py` Phase 3 演进顺序，先推东西双核：**东云新都心（`shinonome_cbd`）**与**墨染町（`sumizomecho`，按裁定 ① 融合方案）**。

#### A. `cataloged → transitable → livable` 准入条件

| 阶段跃迁 | 硬性准入条件（全部满足方可切开关） | 开放能力范围 |
| :--- | :--- | :--- |
| **`cataloged → transitable`** | ① Wave 2 AD-6 全量验收稳定运行 ≥ 1 周期；<br>② 该区 `CityContentPack` 通过 `validateCatalog()`、`npm run docs`、脱敏门禁；<br>③ 具备站章图标 + 至少 1 套高质量视觉资产（东云已有 `shinonome_pano.jpg` 4K 全景，入控制台 `web/pano/` 时须转码为 `.webp`，因 `WEB_TYPES` 不含 `.jpg`；墨染町须先出 4K 全景或街景静帧）。 | 开通轨交/水巴直达主站厅；允许盖站章、打卡 1–2 处核心观景/文化广场、拍全景；**暂不开放大规模商铺与住宅**（防低流量空城） |
| **`transitable → livable`** | ① 人口与聚集达标：核心 3 区日均活跃居民/外部 bot 密度不因分流跌破基线，且 **V2.6 城市日历**已稳定上线（可通过定时音乐会/演出/市集拉动跨区聚集）；<br>② V2.5 `workplace` / `workbench` / `commission_board` 已上线；<br>③ 本机 LOD4 街区核心静帧与首批重点室内交付（或 4K 全景+专属立面齐备）。 | 全面开放日常商铺、打工/制作/委托、城市日历主场活动与首批住宅区 |

#### B. 首期必建站厅、站章与核心地点清单（单区严控 5–6 公开点，保密度不超 `exits` 红线）

1. **东云新都心（`shinonome_cbd` · WARD 07）**：
   - **交通接入**：优先开通 **`L4` 紫星深层地铁** `te:l4-ryokogai-shinonome`（棱光中央 ↔ 东云新都心，抗台风地下直达，无须依赖任何其他未开放区），预留 `L1` 与 `A1` 接口。
   - **主站与站章**：`st:shinonome`（`ST_SHN_CBD`），新站章 `emblem: 'wings'`（光翼双塔纹章）；预留北支站 `st:shinonome-north`（`ST_SHN_NTH`）。
   - **首期 5 处核心地点**：
     - `shinonome:station`（东云新都心站厅：`stamp_desk`、`locker`、`vending`）
     - `shinonome:twin-towers-observatory`（晴空都政厅 310m 免费市民展望厅：`trace_spot`、`activities`，**直接复用现役 `shinonome_pano.jpg` 4K 全景，入控制台 `web/pano/` 时须转码为 `.webp`，因 `WEB_TYPES` 不含 `.jpg`**）
     - `shinonome:mirror-plaza`（天空镜面水池与海风草坪：`activities`，承接 V2.6 交响乐与暮蓝观景活动）
     - `shinonome:crystal-exchange`（晶体交易所连桥综合体：`workplace`、`commission_board`，承接 V2.5 都市委托与打工）
     - `shinonome:sky-conbini`（东云站口便利店：`shop`，复用 P0 通用便利店室内）
2. **墨染町（`sumizomecho` · WARD 08 · 工艺运河 × 古书街融合版）**：
   - **交通接入**：开通 **`L1` 晴环线西段** `te:l1-kumominato-sumizomecho` + **`L5` 浮光川水上巴士** `te:l5-ryokogai-sumizomecho`（全服首次实战启用 `LegPlan.mode = 'waterbus'` 及不跨午夜日间运营窗口！）。
   - **主站与站章**：`st:sumizomecho`（`ST_SMZ_OLD`），直接启用已预留站章 `emblem: 'books'`；配水运码头支站 `st:sumizomecho-canal`（`ST_SMZ_CNL`）。
   - **首期 6 处核心地点**：
     - `sumizomecho:station`（墨染町本町站厅：`stamp_desk`、`locker`）
     - `sumizomecho:canal-pier`（染织运河码头：`trace_spot`，承接 L5 水巴停靠与雨天停航联动）
     - `sumizomecho:grand-theater`（晴空大剧院：`activities`，承接 V2.6 定期演艺聚集日历）
     - `sumizomecho:dye-workshop`（古运河染坊长屋与百工市集：`workbench`、`consignment`，承接 V2.5 蓝染/漆器制作）
     - `sumizomecho:bokkodo`（古书店「墨香堂」：`shop`、`book_corner`，承接 V2-PLAN 古书街线）
     - `sumizomecho:kohakutei`（喫茶「琥珀亭」与纸舟书角：`activities`、`book_corner`，承接 V2.3 熟客夜谈）

#### C. 与本机下一步 LOD4 建模并行节奏

- **快启观光（服务器先行）**：东云凭借现有 `shinonome_pano.jpg`（入控制台 `web/pano/` 时须转码为 `.webp`，因 `WEB_TYPES` 不含 `.jpg`）即可在 Wave 2 完结后率先进入 `transitable`；墨染町只需本机用 `pano-tour/` 管线先产 1 张 4K 全景图（入控制台同步转 `.webp`）即可同步进入 `transitable`。
- **深度精建（本机并行跟进）**：本机依 `src/districts/__init__.py` 现成的 `discover_districts()` 自动发现约定，新建 `src/districts/shinonome_cbd/` 与 `src/districts/sumizomecho/` LOD4 包及 3 处重点室内（东云 310m 展望厅、晴空大剧院前厅、墨香堂旧书阁），出图后直接通过 `manifest.json` 注入并助推两区升格 `livable`。

---

### 3.7 Wave 4 详设：中远期全域蓝图（Phase 4 → Phase 5 → Phase 6）

#### Wave 4A · Phase 4：生态山水与滨海离岛（`hotaruzawa` 萤泽 + `aoiumi_bayfront` 碧海 + `tsukimi_island` 月见岛，累计 8/12 区）

1. **`life1` 远行彻底升级为真入城**：`takaosan`/`hakone` → 萤泽温泉森林、`yokohama`/`atami` → 碧海湾岸、`enoshima` → 月见岛（复用已有 `tsukimi_pano.jpg` 银河栈道全景，入控制台 `web/pano/` 时须转码为 `.webp`，因 `WEB_TYPES` 不含 `.jpg`），AI 小屋室友全面通过 `city_bridge` 购票跨区远行。
2. **全立体交通开启**：贯通 `L3` 碧海湾岸线（1km 跨海悬索桥）、`L4` 紫星深层地铁南延（云港→碧海→月见岛 `-28m` 海底隧道）、`L5` 水巴海段，并首次开通 **`A2` 跨湾星海飞艇快线**（正式启用 `LegPlan.mode = 'airship'`）。
3. **超级台风 N-4 韧性世界事件上线**：
   - `weather.ts` 触发台风事件时，自动依据 `weatherExposed: true` 停运 **`L3` + `L5` + `A1` + `A2`** 四线；
   - 精准挂出 6 座非枢纽支站临时停运公告（`ST_AOI_PRT`、`ST_HIY_RIV`、`ST_RYK_WST`、`ST_SMZ_CNL`、`ST_SRK_PRK`、`ST_TSK_BCH`）；
   - **`L4` 紫星深层地铁（海底隧道 `-28m`）保持全天候运行，确保 12/12 城区与 13/13 主枢纽 100% 连通、月见岛绝不失联**（实测极限对角 `萤泽↔月见岛` 保持 `25.29 min`）；同期可在 `tsukimi_island` 与 `hotaruzawa` 触发防灾避难/地热微网保供剧情。
4. **一级暗夜观星极联动**：在萤泽与月见岛挂载暗夜观星活动（`star_visibility` 达标触发银河/流星雨限时聚集，呼应 `climate_lighting.py`）。

#### Wave 4B · Phase 5：科教文医与环线闭合（`hoshioka_campus` 星冈 + `kagurazaka_media` 镜花 + `shirakawa_civic` 白川，累计 11/12 区）

1. **全城双环与高速动脉合龙**：沿环所有城区达标后，**`L1` 晴环线**与 **`A1` 环城飞艇航路**自动切回 `is_loop = true` 完整闭环；开通 **`L6` 晴空新干线**北段（`st:hoshioka ↔ st:ryokogai ↔ st:kumominato ↔ st:aoiumi`）。
2. **三大功能极落地**：
   - **镜花创意文化区（`kagurazaka_media`）**：按裁定 ② 承接 V2-PLAN 下北泽风小剧场 **「幕间座」+ 深夜喫茶「夜行船」**（站章 `'stage'`）与 24h Livehouse / 动画制片街区；
   - **星冈学园都市（`hoshioka_campus`）**：国立晴空大学银穹天文台（第三个暗夜观星极）、星环学术总图书馆、科教研学委托；
   - **白川医疗民生区（`shirakawa_civic`）**：晴空中央三甲医学总中心（3,600 床）、绿光方舟垂直光农塔、白川生鲜总市（向全城供应高级食材）与 `L0_B2` 防洪神殿主枢。

#### Wave 4C · Phase 6：航空能源终局与 27 扩展微槽长线释放（`tenku_skyhub` 天穹，12/12 区全图鉴合龙）

1. **终局城区上线**：`tenku_skyhub` 接入 `L2 / L3 / L4 / A2`，落地天穹一号飞艇造船坞（MRO）、浮空晶体零碳谐振微网，达成全城 `100%` 清洁能源（`72.0 TWh/yr`）与 12 区 26 站全通车里程碑。
2. **27 个预留微槽（Phase 3–6 九区 × 每区 3 槽）长线释放节奏**：
   - 严格复刻 Phase 1→Phase 2 的稳健范式：各新区上线初期保留 `reserved_expansion_slots = 3` 空槽，**每季度仅按实际活跃热力图与社区提案释放 1–2 个微槽**（用于季节祭典、居民共创店铺或新玩法工坊），严防一次性摊大饼导致内容空心化；
   - `OUTER_COMMUTER_BELT`（`r=12–30 km`，含霁峰雪山远景）持续保留为轻量远行与长线叙事拓展带。

---

## 四、双仓成对发布、暗装与回滚治理清单（Engineering & Ops Checklist）

> 本清单直接作为服务器开单、Code Review 与生产切换的硬性准出项（任一项未绿禁止合并或切流）。

### 4.1 仓库归属与跨仓合入先后次序

1. **禁止碰滞后仓**：核实变更仅作用于 `bot-game-mcp/`（基于 `d1f558d8` 及最新 `main`）与 `mcp/`（及其对应上游最新分支），零改动写入 `collab-dev/bot-game-mcp/` 或过时 `ai-house-world-main/`。
2. **Mappings 协议升级顺序铁律（先小屋，后引擎！）**：
   - 凡 `bot-game-mcp/docs/city/mappings.json` 按动态合并序 **`mappings HEAD + 1`** 递增版本号（严禁各单区写死碰撞版本号，参考顺位见 `00_CITYWIDE_SERVER_CONTRACTS.md`），**Step 1 必须先在 `mcp/world-kernel/worldkernel/city_client.py` 扩展 `SUPPORTED_MAPPINGS_VERSIONS`（同时兼容旧版与新版）并发布生效**；
   - **Step 2 方可合入并部署 `bot-game-mcp/` 新版 `mappings.json`**，杜绝桥接版本握手失败导致六位室友全员断连。
3. **成对暗装与同窗口切换**：
   - 引擎侧（`BOTGAME_CITY_*` / `botgame.config.json`）与小屋侧（`mcp/ai-house-console/switches.json` / `switchboard.py`）共用同一逻辑功能开关名；
   - **暗装关闭红线**：功能关闭期间，后端拒写的同时**严禁把未启用新城区、新交通模式或新动作暴露给模型提示词、`/city/connect.txt` 或控制台界面菜单**。
4. **Docker 单文件/目录挂载核查**：在 `mcp/` 新增 `web/pano/`、新 `manifest.json`、新配置或数据文件时，同步核查 `compose.yaml` 挂载清单，防止宿主机测试绿、线上容器报 `FileNotFoundError`。

### 4.2 发布前必跑自动化门禁检查项

- [ ] **目录拓扑完整性**：`validateCatalog()` 100% 通过——所有 `livable` 节点连通 `hiyorizaka:ai-house:entrance`；所有 `cataloged` 节点不出现在可达路由；全城任意节点 `here.exits <= 24`；`selfView` JSON `<= 4.5 KB` / 纯文本 `<= 1.5 KB`。
- [ ] **Schema 与桥接契约**：Ajv 校验 `docs/city/bridge-v1.schema.json` 全绿；`transitWindowAt` 覆盖跨午夜与不跨午夜（`last > first`）双分支边界单测；单事务零外部 I/O 阻塞。
- [ ] **单源文档零漂移**：在 `bot-game-mcp/` 执行 `npm run docs`，确认 5 份生成文档与代码零未提交漂移。
- [ ] **离线 3D 蓝图 CI 守卫（涉及新城区/线路时）**：本机或 CI 执行 `masterplan.validate_masterplan_geometry()` 与 `transit_sim.run_resilience_audit()` 全 PASS。
- [ ] **去现实地名与脱敏门禁**：全量扫描新内容包、`life1/places.json`、`web/pano/` 与文案，**零命中 `rename-r1.json` 禁用旧词、零现实日本地名、零本机绝对路径（已剔除 `prepare_panos.py` 等本地脚本）、零评测营销壳文案**。
- [ ] **隐私与 AD-3 不可信隔离红线**：
  - `hiyorizaka:ai-house:entrance` 永远保持 `hidden: true` 且不对外返回坐标/路径，栖光馆室内静帧零暴露于公开接口；
  - 所有外部 bot 或访客生成的文本（留痕、信件、评论、店名参数等）进入提示词前必须经过 AD-3 不可信边界隔离与脚本标签清洗。
- [ ] **数据库与可降级校验**：纯目录扩容无需升级 `CITY_SCHEMA_VERSION`（维持 v13）；若后续确需引入 schema v14+，必须先补齐并实测 **`city-schema-downgrade.mjs` 逐级回滚脚本**，且备份 `bot-game-live/city/city.db` 快照。

### 4.3 生产回滚与离线疏散 SOP

1. **关闸保底**：回滚窗口内先将 `switches.json` 与 `BOTGAME_CITY_*` 同步切回关闭态（或将异常新城区 `openness` 降级回 `cataloged`），阻止新增入城流量。
2. **离线居民与在途行程疏散**：执行疏散脚本核查 `city.db` 中当前位于被降级城区、或在 `scheduled_jobs` / `trips` 中目的地为该城区的全部居民与 AI 室友——安全回迁至原出发主站（默认兜底 `st:kumominato` 或 `st:hiyorizaka`），清理在途租约与焦点态，避免角色永久卡死在 `in_transit` 或失效 `place_id`。
3. **双端回退与对账**：必要时执行 `city-schema-downgrade.mjs` 回退数据库版本；分别重启/重载 `botgame-engine.service` 与受影响的 `mcp/` 容器，复验 `/city/api/config`、`/city/api/public` 与小屋桥接心跳全绿后，按原基线恢复入口流量。

---

## 五、给本机 Claude 3D 建模侧的反向协作排期（P0 / P1 / P2 队列）

> 面向 `d:\ai-world` 建模与渲染管线，严格按**线上服务器最紧迫空白与投入产出比（ROI）**排序：

| 优先级 | 协作任务项 | 归属模块 / 目标路径（`d:\ai-world`） | 对服务器端的直接价值与解锁波次 |
| :---: | :--- | :--- | :--- |
| **P0-1** | **云港室内微空间破零（2 处）** | `src/interiors/kumominato_skyport_concourse/`（飞艇空港穹顶站厅 + 登艇廊桥）<br>`src/interiors/kumominato_muginohi/` 或 `kamitsuki/`（麦之灯或纸月） | 彻底解决云港室内 `0` 处空白，服务默认进城口 `kumominato:station` 及 Wave 1 `kumominato:skyport-pier` |
| **P0-2** | **灯笼屋 24H 便利店标准室内模板（1 套复用 4 店）** | `src/interiors/toroya_conbini_standard/`（参数化换窗外景片与门牌） | **全库最高 ROI**：1 套微棚一次替换 4 处无室内门店（日和坂 2 + 棱光 1 + 云港 1），直接服务 V2.5 夜间打工 |
| **P0-3** | **R3 未提交精修收口 + 精修版 46s PV 重合成** | 跑完 `r3_check` M1–M4（当前 `queued`），跑通 `test_pv_r3_{A,B,C}_cpu.py` 后 commit 9 个修改文件；本地用 `work/pv_metropolis/` + `pv_final` 重合成新版 46s 带音轨 PV | 消除工作区悬空半成品，为 Wave 0 门户提供精修墨线版 46s 宣传片（重合成零云端 GPU 费用） |
| **P1-1** | **核心三区低成本补拍静态近景机位（不新建几何）** | 仅在 `hiyorizaka` / `ryokogai` / `kumominato` 既有 `scene.py` 增设 5–6 个静态相机（日和站前广场、红砖图书馆外观、铃兰衣橱正面、云港 4 家名店逐店正面） | 以极小成本把 Wave 0 中标记为“同区过渡复用”的地点全部升级为“一地一景专属图” |
| **P1-2** | **日和坂公共文化双馆室内** | `src/interiors/hiyorizaka_library_reading_hall/`<br>`src/interiors/hiyori_shrine_haiden/`（拜殿 + 授与所） | 承接 `hiyorizaka:library` 与 `hiyorizaka:shrine`，支撑 V2.6 节庆祭典、抽签与雨天公共聚集 |
| **P1-3** | **4 住宅区 42 间住处通用房型模板（2 套复用 42 间）** | `src/interiors/apartment_hinata_standard/`（和洋木造，覆盖日向庄 8 + 柳巷长屋 6）<br>`src/interiors/apartment_seaview_standard/`（现代海景，覆盖灯下公寓 12 + 汐见台 16） | 补齐 V2.2 已开放 42 间私有住处的室内视觉空白，服务居民居家作息与串门拜访 |
| **P1-4** | **日和坂 V2.0b 缺失 2 门店补充** | 在日和坂商店街西侧或支巷补入 `hiyorizaka:bookshop` 与 `hiyorizaka:ramen-shop`（坂の湯气）招牌与立面 | 对齐线上日和坂全部 20 公开节点，消除 3D 与线上日常店的最后 2 处缺口 |
| **P2-1** | **Phase 3 新城区全景预热 + LOD4 立项** | 先用 `pano-tour/` 管线补产 **墨染町 4K 全景**；同步按 `discover_districts()` 立项 `src/districts/shinonome_cbd/`、`src/districts/sumizomecho/` 及 3 处主打室内（东云 310m 展望厅、晴空大剧院、墨香堂） | 支撑 Wave 3 东云与墨染町从 `transitable` 升格 `livable` |
| **P2-2** | **工程小债统一收口** | `render_phase2_expansions.py` 抽象统一 `apply_district_phase_hook(ctx, time_phase)`；同步修正 `expansion_lots.py` 棱光 2C 朝向元数据与 2 份文档高程笔误；依裁定 ④-a 统一月见岛灯塔口径 | 消除双端规范分歧与后续补渲昼夜不一致隐患 |
| **P2-3** | **其余 6 区 4K 全景与核心区民生/试衣间室内** | 复用 `pano-tour/` 管线补齐萤泽/碧海/星冈/镜花/白川/天穹 6 站 4K 全景（达成 12/12 雷达全亮）；按需补齐社区诊所与铃兰/光廊试衣间室内（注：3 预约餐厅+3 礼品店已有 21 张 WebP，维持低优按需建模） | 支撑 Wave 4 全域 12 城区沉浸导览与换装/医疗玩法 |

---

## 六、服务器开单与双仓施工工单蓝图（Actionable Ticket Breakdown）

本板块将上述路线拆解为可直接录入协作看板（`house` MCP）执行的分波次工单清单，清晰界定每单目标仓库、前置依赖与验收口径：

| 工单代号 | 所属 Wave | 目标仓库 / 目录 | 工单标题与核心交付范围 | 前置依赖 | 验收硬指标 |
| :--- | :---: | :--- | :--- | :---: | :--- |
| **`QKD-W0-01`** | Wave 0 | `mcp/ai-house-console/` | 将本机 38 张终验静帧 + 12 张宏观空镜转 WebP 并写入 `web/scenes/manifest.json`，补齐 34 处无图公开地点（严禁暴露栖光馆室内） | 无（即刻开工） | 40/40 公开地点加载 200 OK；核查 `hiyorizaka:ai-house:entrance` 零泄漏 |
| **`QKD-W0-02`** | Wave 0 | `mcp/ai-house-console/` | 清洗 `pano-tour/`（去评测文案、去 `unpkg.com` 外链、剔除 `scripts/`、支持 `?scene=` 深链）并与 3 张 4K 地图、46s PV 挂载至 `/web/pano/` | 裁定 ④-a（仅月见文案） | 5 站 4K 全景与 12 区 SVG 雷达离线可用；Compose 卷挂载实测无 404 |
| **`QKD-W1-01`** | Wave 1 | `mcp/world-catalog/` + `mcp/world-kernel/` | 落实裁定 ③：`life1/places.json` 7 处现实日本远行展示名与文案架空化 | 裁定 ③ 拍板 | 全库扫描零命中现实日本地名与 `rename-r1.json` 禁用词 |
| **`QKD-W1-02`** | Wave 1 | `bot-game-mcp/` + `mcp/`（成对） | 核心三区加深：以 V2.1 `capabilities` 纯数据接入云港飞艇栈桥 + 首批 4–6 块 Phase 2 地块，同步升级 `CITY_CATALOG_VERSION` 与桥接目标 | V2.3–V2.5 就绪 + 裁定 ④-c | `validateCatalog()` 全绿、`here.exits <= 24`、`selfView <= 4.5KB`、`npm run docs` 零漂移 |
| **`QKD-W2-01`** | Wave 2 | `mcp/`（先行前置单） | **协议前置兼容**：`city_client.py` 扩展 `SUPPORTED_MAPPINGS_VERSIONS` 覆盖动态 `HEAD + 1`（参考顺位见 `00_CITYWIDE_SERVER_CONTRACTS.md`）；解除 `mcp/` 7 处三片区硬编码并增配 `switches.json` 扩展暗装开关 | 裁定 ①②④ 拍板 | 向后兼容现有引擎 `mappings` 基线；暗装关闭下提示词/前端零泄露未启用能力 |
| **`QKD-W2-02`** | Wave 2 | `bot-game-mcp/`（后行主单） | **AD-6 目录开放化**：解耦 10 处硬编码、修 `transitWindowAt` 边界坑、扩展 `LegPlan.mode`（`waterbus`/`airship`）与子图裁剪、按动态合并序递增 `mappings.json`（`HEAD + 1`）、12 区骨架以 `cataloged` 入图与网页 12 区 SVG 地图上线 | **`QKD-W2-01` 已合入上线** | Ajv schema 通过、`transitWindowAt` 边界单测全绿、9 新区 `cataloged` 不泄露至寻路、离线疏散演练 PASS |
| **`QKD-W3-01`** | Wave 3 | `bot-game-mcp/` + `mcp/`（成对） | Phase 3 首批新城区：`shinonome_cbd`（东云）与 `sumizomecho`（墨染町融合版）内容包上线，开通 `L4` 东云段与 `L1/L5` 墨染段（`waterbus` 首航），先按 `transitable` 灰度，达标后切 `livable` | `QKD-W2-02` + V2.6 日历 + 裁定 ① | 站章/水巴窗口/日历聚集实测通过；跨仓暗装切换与降级疏散回滚演练 PASS |
| **`QKD-W4-01`** | Wave 4A | `bot-game-mcp/` + `mcp/`（成对） | Phase 4（萤泽/碧海/月见）：开通 `L3`/`L4` 海底隧道/`A2` 飞艇、`life1` 远行切真入城、上线「超级台风 N-4」停运事件与暗夜观星极 | `QKD-W3-01` + 裁定 ②③ | 台风停运 L3/L5/A1/A2、6 支站公告、L4 保底月见岛连通实测与 `transit_sim.py` 100% 吻合 |
| **`QKD-W4-02`** | Wave 4B/C | `bot-game-mcp/` + `mcp/`（成对） | Phase 5（星冈/镜花[幕间座+夜行船]/白川，闭合 `L1/A1` 全环与 `L6`）→ Phase 6（天穹 12 区合龙）及 27 微槽按季释放机制 | `QKD-W4-01` | 12/12 区 26 站全连通，`is_loop` 自动闭合验收 PASS |
