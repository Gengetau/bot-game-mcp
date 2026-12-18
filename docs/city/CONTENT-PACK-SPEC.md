# 晴空都城市世界（`city`）· 四层地理架构与标准街区内容包规范（R0 修订稿）

- **状态**：R0 生效稿（2026-11-19，对齐 `docs/city/rename-r0.json` 与《架空 AI 都市 v0.3》）
- **关联文档**：`IDENTITY-AND-FACTS.md`、`CLIENT-AND-WEB-CONTRACT.md`、`ITEM-AND-LOCKER-SPEC.md`、`rename-r0.json`
- **目标**：统一锁死架空都市「晴空都」四层地理实体命名、三级开放状态与标准内容包格式，确保所有功能绝不写死固定站点，支撑后续阶段零状态机改动挂载新架空生活街区（R0 已开放日和坂、棱光街、云港三片区，暂卸内容包待主人定名后按本规范迁移挂载）。

---

## 1. 四层地理实体分离与稳定 ID 规范

为彻底消除“大区 / 生活街区 / 枢纽车站 / 具体店铺”同名混用，晴空都目录严格划分为四层正交实体：

| 层级 | 实体类型 | ID 命名规范（正则） | 示例 | 职责与可见性 |
|---|---|---|---|---|
| **L1 城市大区（可选）** | `Ward` | `^ward:[a-z0-9-]+$`（架空大区标识，严禁暴露现实行政区划代码） | `ward:hokubu`<br>`ward:toshin`（R0 可为空数组 `WARDS = []`） | 可选的架空方位/大区分组；公开视图与前端不得暴露现实行政区名 |
| **L2 交通骨架** | `TransitLine` & `StationComplex` | 线路：`^line:[a-z0-9-]+:[a-z0-9-]+$`<br>车站：`^st:[a-z0-9-]+$`<br>交通边：`^te:[a-z0-9-]+$` | `line:toto-rail:hokkan`<br>`line:toto-rail:seikan`<br>`st:hiyorizaka`、`st:ryokogai`、`st:kumominato`<br>`te:hiyorizaka-ryokogai` | 承载晴空都铁道、地铁、巴士与航路拓扑；车站综合体通过 `placeId` 显式指向站内大厅 `Place`，**严禁通过字符串拼接 `${area}:station` 反推！** |
| **L3 生活街区** | `District` | `^dist:[a-z0-9-]+$`（对应 `AreaId`：`hiyorizaka` / `ryokogai` / `kumominato`） | `dist:hiyorizaka`、`dist:ryokogai`、`dist:kumominato` | 玩家感知的街区单元；绑定可选 `wardId`、主枢纽车站 `hubStationId`、天气代表点 `weatherPoint` 与**三级开放状态 `openness`** |
| **L4 具体场所** | `Place` | `^[a-z0-9-]+:[a-z0-9:-]+$` | `hiyorizaka:station`<br>`ryokogai:kissa-tomoshibi`<br>`kumominato:muginohi`<br>`hiyorizaka:ai-house:entrance`（隐藏） | 居民实际驻留、交谈、消费、工作、制作、探索与存取储物柜的最小位置粒度（无帧级坐标） |

### 1.1 R0 架空 ID 铁律与车站解耦规范

1. **架空地点与车站 ID 锁定**：当前开放 18 个公开 `Place.id`（含桌游茶屋 `ryokogai:boardgame-chaya`，与 `catalog.ts` 的 `publicPlaces().length === 18` 一致）、隐藏交接节点 `hiyorizaka:ai-house:entrance` 与 3 个 `StationComplex.id`（`st:hiyorizaka`、`st:ryokogai`、`st:kumominato`），以 `docs/city/rename-r0.json` 与 `docs/city/rename-r1.json` 为权威改名来源。
2. **消除 `${area}:station` 硬编码**：
   - `packages/engine/src/city/trips.ts` 中的 `PLACE_OF_STATION(p: Place)` 已统一改为通过 `station(p.station)?.placeId ?? null` 解析（不再拼接 `${p.area}:station`），完全由 `Place.station -> StationComplex.placeId` 引用关系确定车站大厅，以支持同一街区多车站或站名与街区前缀不同的扩展场景。

---

## 2. 三级开放状态（`openness`）行为规范

每个 `District` 与 `StationComplex` 显式标记以下三种开放级别之一，界面与路由严格按级别执行：

| 开放状态 | 界面展示标签 | 晴空都总览 / 目录可见 | 电车换乘经过 | `travel` 驻留与街区生活 | 典型代表 |
|---|---|---|---|---|---|
| `cataloged` | **规划在建 · 暂未开放** | 仅在 `city.expansion.catalogedWards` 打开时于公开地图/目录灰显（片区名、站名、规划线路、简介；不进 `connect.txt`、文档、提示词、`exits`、`options`、站章帐、住房列表） | 不可作为换乘段 | **拒绝**（`422 PRECONDITION_FAILED / area_not_open`：「这片区还在建，暂时去不了」+ 中文修法；关开关时按未知地点返回 `404 no_such_place`） | Wave 2 已登记的 9 个规划片区骨架（东云新都心、墨染町、萤泽、碧海、月见岬、星冈、镜花、白川、天穹，均 `places: []`） |
| `transitable` | **可经过** | 在对应开关（如 `city.expansion.wave3StageA`）对城域居民生效时可见（含天气、在场人数与站内/地标基础信息）；对小屋室友（`origin === 'house'`）在桥接配套上线前按开关关闭态隔离 | **允许**作为多段行程的途经站或换乘站，可停靠站内大厅与少量轻地标 | 开放车站基础能力（`stamp_desk` / `locker` / 既有 `vending`）与经核准的轻地标（`trace_spot` / 露天广场），不开放住宅、新商铺、岗位、配方、约会与进城入口（`move_in`/`move_home` 报 `422 area_not_open`） | Wave 3 Stage A：**东云新都心（`shinonome`）**与**墨染町（`sumizomecho`）**（共 5 处地点、2 枚站章、L4/L1/L5 三条晋升边，默认开关关） |
| `livable` | **可生活** | 可见（含天气、营业、在场人数、街区事件） | **允许** | **完整开放**（商店、餐饮、工坊、公园、委托、活动与共建） | 当前开放三片区：**日和坂、棱光街、云港**（共 18 处基线公开地点，另含按开关开放的扩展地点） |

> **运行期有效开放态（Effective Openness，Wave 3 Stage A 起）**：`cataloged-wards.ts` 中的静态基线数据与 `MAPPINGS` v9 保持不变；`city/packs/wave3-stage-a.ts` 以只读覆盖层声明受开关提升的片区、车站、交通边与 5 处轻地标，所有目录查询、寻路、视图、网页、文档与撤离逻辑一律经 `catalog.ts` 的 `effectiveAreaOpenness` / `effectiveStationOpenness` / `effectiveEdgeOpenness` 等有效开放态辅助函数读取当前作用域（`CatalogScopeOpts`）下的真实开放级别，从而确保关闭开关时与既有基线逐字节一致，且可按居民域（`wave3StageAOpenFor`）对城域居民与室友分别判定。

---

## 3. 可解释交通模型与上下文瘦身规范

### 3.1 行程分段与换乘计费模型（现行实现与后续规划）

- **分段模型（`Leg`）**：
  - `mode`：Wave 2 起已扩展为 `'walk' | 'train' | 'ferry' | 'airship'`（统一归并为三种跨区公共交通制式，不使用 `waterbus`），配套 `transport_kind: 'rail' | 'subway' | 'monorail' | 'bus' | 'ferry' | 'airport_link'`、`edge_id`（仅非铁道或平行边对按需透出，保持三区既定结构不变）、`transitEdgeById` O(1) 平行边查表与 `planRoute` 的 `canUseEdge` 动态子图裁剪。
  - 每段行程固定记录 `depart_at_ms`、`arrive_at_ms`、`minutes`、`fare_yen`、`line`、`rule_version`、`source: 'simulated'`（`TransitEdge` 已携带 `operator`、`lineId`、`transportKind`、`distanceKm`、`serviceWindow`、`weatherExposed`、`openness` 字段）。
  - **ID 冻结例外**：现网 5 个双冒号站台 ID（`st:hiyorizaka:hokkan`、`st:ryokogai:hokkan`、`st:ryokogai:seikan`、`st:kumominato:hokkan`、`st:kumominato:seikan`）与 3 条既有边 ID（`te:hiyorizaka-ryokogai`、`te:hiyorizaka-kumominato`、`te:ryokogai-kumominato`）永久冻结并列入 `validateCatalog` 豁免名单；全部新增站台、车站、片区与交通边严格遵循单冒号正则 `^(pack|ward|dist|st|te):[a-z0-9-]+$`，新增跨区边按端点片区 ASCII 字典序命名。
- **计费规则（现行实现 vs 后续规划）**：
  - **现行实现（`catalog.ts` `planRoute`）**：每条 `TransitEdge` 写死本段模拟票价 `fareYen`，跨段行程总车费直接按经过的各条边票价相加（`legs.reduce((n, l) => n + l.fareYen, 0)`），不设 IC 差价与换乘通算折扣。
  - **后续规划（并非当前实现）**：`TransitEdge` 预留 `operator: string`（如 `'toto-rail'`、`'toto-metro'`）与 `distanceKm?: number`（营业里程，精确到 0.1 km），未来如需引入同运营商按累计里程通算、跨运营商换乘切分计费段，可在不改扣费键的前提下切换计费实现。
  - **扣费幂等键**：保持 `trip:<trip_id>:leg:<n>` 永久唯一，任何进程重启补跑绝不二次扣费。

### 3.2 `selfView.here.exits` 上下文瘦身铁律

为防止后续多街区数百站点载入后撑爆 AI 上下文 Token：
1. `selfView.here.exits` **只包含两类去处**（总数硬上限 `<= 24`）：
   - 当前所在街区（`p.area` / `p.districtId`）内步行可达的全部公开地点；
   - 其他 `openness === 'livable'` 街区的代表车站直达摘要（如日和坂站、棱光街站、云港站）。
2. 前往其他街区内部具体店铺，既可直接提交 `travel { to: "<目标 PlaceId>" }`（服务端 `planRoute` 全图寻路支持任意公开可达 `PlaceId`，不受 `exits` 摘要截断影响），也可先调 `world_query({ what: "route", from, to })` 或 `GET /city/api/route` 预览分段耗时与车费。
3. 验收门禁：全部生活街区挂载后，单次 `get_my_view` JSON 响应体积保持在 **4 KB 量级以内**。

---

## 4. 标准街区内容包（Content Pack）数据格式与溯源规范

### 4.1 内容包模块结构

现行内容包直接作为只读 TypeScript 模块维护在 `packages/engine/src/city/packs/`（原规划的独立编译管线目录 `scripts/city-data/` **尚不存在**；新增一个普通生活街区只需挂载一份符合下述接口的标准包，**零修改 `ledger.ts`、`visits.ts`、`residents.ts` 核心状态机**）：

```ts
export interface CityContentPack {
  /** 内容包唯一标识，如 'pack:shiori-machi' */
  packId: string;
  /** 内容包语义版本，任何地点/票价/商品价格变动必须递增 */
  version: string;
  /** 遵循的内容包规范版本 */
  specVersion: 1;
  /** 可选架空大区元数据（严禁暴露现实行政编码） */
  ward?: {
    id: string;          // 如 'ward:seibu'
    name: string;        // 架空大区名
    source: string;
  };
  district: {
    id: string;          // 如 'dist:ryokogai'
    areaId: AreaId;
    name: string;        // 架空街区名
    wardId?: string;
    openness: 'cataloged' | 'transitable' | 'livable';
    hubStationId: string;
    blurb: string;
  };
  /** 仅供内部天气抓取与研发溯源，绝不进公开 API / 网页 / 居民视图 */
  prototype: {
    weatherPoint: { lat: number; lon: number };
    sourceNote?: string;
  };
  stations: StationComplex[];
  transitEdges: (TransitEdge & {
    operator: string;
    transportKind: 'rail' | 'subway' | 'monorail' | 'bus' | 'ferry' | 'airport_link';
    distanceKm?: number;
  })[];
  neighborhoods: Neighborhood[];
  places: Place[];
  itemTypes?: ItemType[];
  /** M2 扩展：兼职委托、制作配方、街区探索点；M3 扩展：街区共建项目模板 */
  jobs?: Record<string, unknown>[];
  recipes?: Record<string, unknown>[];
  explorations?: Record<string, unknown>[];
  communityProjects?: Record<string, unknown>[];
  sources: SourceReference[];
}
```

### 4.2 数据溯源、合规许可与虚构隔离铁律

1. **真实地理骨架溯源必填**：
   - 铁道拓扑与天气坐标原型以长期合规开放数据（如国土数值信息 N02 CC BY 4.0、Open-Meteo CC BY 4.0）为内部底座，对外一律呈现架空「晴空都」名称；每条 `SourceReference` 必须记录 `id`、`kind`、`title`、`license`、`retrieved`（`YYYY-MM-DD`）。
   - **严禁将竞赛限定或短期受限许可（如 ODPT 部分限时时刻表）作为长期运行依赖**。
2. **虚构商业与模拟数值显式标注**：
   - 城内所有具体店铺、商品价格、营业时间、兼职委托与制作配方一律为虚构设定，必须显式标记 `fictional: true`、`source: 'fictional'`；
   - 所有耗时与车费一律标记 `source: 'simulated'` 与 `FARE_RULE_VERSION`；
   - 日和坂 AI 小屋保持为虚构旧洋房，交接节点 `hiyorizaka:ai-house:entrance` 标记 `hidden: true`，不对应真实门牌地址。
3. **目录不可变与历史账单可解释（Schema v3 起新增 `catalog_versions`，现行库版本 v7）**：
   - 内容包改动任何票价、耗时或商品价格时，必须升级 `CITY_CATALOG_VERSION`（及 `FARE_RULE_VERSION`）；
   - 引擎启动时将当前生效的目录版本摘要写入 `catalog_versions(catalog_version, fare_rule_version, summary_json, activated_at)`，使历史 `visits`、`trips` 与 `orders` 引用的旧版本号始终可查、可一键回退上一版目录包。

### 4.3 启动自检守门（`validateCatalog`）

任何内容包合入总目录时，启动前纯函数 `validateCatalog()` 强制校验：
- 所有可选 `ward`、`district`、`station`、`place`、`transitEdge`、`itemType`、`sku` 全局无重复且外键引用闭合；
- 每个 `StationComplex.placeId` 对应的 `Place` 存在且 `type === 'station'`、`walkMinutes === 0`；
- 所有 `openness === 'livable'` 的公开地点均可通过 `planRoute(place.id, HOUSE_ENTRANCE)` 连通回小屋门口（保证室友在全城任何开放生活街区均能计算出确定性回程预留车费与返家路线！）；
- `HOUSE_ENTRANCE` 必须保持 `hidden === true`。
