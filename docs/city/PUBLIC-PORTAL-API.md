# 晴空都对外门户与公开媒体接口说明

本文档面向新门户前端与外部只读集成方，说明公开媒体索引、静态媒体分发、门户实时状态聚合与限流口径。所有接口均只读、无需登录，不输出任何私密或鉴权数据。

---

## 1. 公开媒体索引：`GET /city/api/media`

受配置开关 `city.publicMedia.enabled` 控制（默认关，关闭时返回 `404`）。

- **鉴权**：无需登录（只读）。
- **缓存**：启动时扫描一次文件尺寸与字节数并缓存在内存，请求期不读盘；响应带 `Cache-Control: public, max-age=300` 与 `ETag`（支持 `If-None-Match` 返回 `304`）。
- **限流**：计入主接口桶（默认每真实客户端 IP 每分钟 240 次）。

### 1.1 查询参数（筛选）

| 参数 | 说明 | 示例 |
|---|---|---|
| `kind` | 媒体类型，支持单个或逗号分隔多选：`place_still`、`pano`、`map`、`macro`、`video`（预留，当前返回空列表）。未知值返回 `400 BAD_REQUEST`（`reason: "invalid_media_kind"`） | `?kind=pano`、`?kind=pano,map` |
| `area` | 按片区/城区标识筛选（如 `hiyorizaka`、`ryokogai`、`kumominato`、`shinonome`、`tsukimi`） | `?area=kumominato` |
| `place` | 按公开地点编号筛选（仅地点静帧具备 `place_id`） | `?place=hiyorizaka:shrine` |
| `season` | 按季节筛选季节空镜：`spring`、`summer`、`autumn`、`winter` | `?season=spring` |

### 1.2 响应结构

```json
{
  "version": 1,
  "scanned_at_ms": 1765700000000,
  "total": 96,
  "counts": {
    "total": 96,
    "place_still": 76,
    "pano": 5,
    "map": 3,
    "macro": 12,
    "video": 0
  },
  "items": []
}
```

当携带筛选参数时，`items` 为筛选后的条目数组，`total` 与 `counts` 同步反映本次筛选结果的计数。

### 1.3 单条媒体字段说明（`items[]`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `string` | 稳定唯一编号，格式如 `still:<place_id>:<key>`、`pano:<id>`、`map:<id>`、`macro:<group>:<key>` |
| `kind` | `'place_still' \| 'pano' \| 'map' \| 'macro' \| 'video'` | 媒体类别；`video` 为预留枚举，当前不产出 |
| `title` | `string` | 展示标题 |
| `caption` | `string` | 说明文案 |
| `subtitle` | `string`（可选） | 补充副标题或地点简介 |
| `area` | `string`（可选） | 所属片区/城区标识（`place_still` 与 `pano` 具备） |
| `area_name` | `string`（可选） | 片区/城区中文名 |
| `place_id` | `string`（可选） | 公开地点编号（仅 `place_still`） |
| `place_name` | `string`（可选） | 公开地点中文名（仅 `place_still`） |
| `time` | `'day' \| 'night' \| 'any'` | 画面时段 |
| `season` | `'spring' \| 'summer' \| 'autumn' \| 'winter'`（可选） | 所属季节（仅 `macro`） |
| `preview` | `true`（可选） | 规划预览标记（仅尚未开通的东云、月见全景为 `true`） |
| `preview_note` | `string`（可选） | 规划预览提示文案（如 `规划预览，暂未开通`） |
| `url` | `string` | 主图相对 URL（`/city/scenes/...` 或 `/city/media/...`） |
| `thumb_url` | `string` | 缩略图相对 URL；存在独立缩略图时指向缩略图，无独立缩略图（如 4K 规划图）时回退为主图 `url`，保证可直接加载 |
| `width` | `number \| null` | 图片像素宽度（启动时解析 WebP 头获得） |
| `height` | `number \| null` | 图片像素高度（启动时解析 WebP 头获得） |
| `mime` | `string` | MIME 类型（静态图为 `image/webp`） |
| `bytes` | `number` | 主文件字节数 |
| `video` | `object`（预留，可选） | 预留视频结构，见 §1.5 |

### 1.4 各类条目示例

#### 地点静帧（`place_still`）

```json
{
  "id": "still:hiyorizaka:shrine:exterior",
  "kind": "place_still",
  "title": "日和神社·鸟居与绘马架",
  "caption": "日和神社·鸟居与绘马架",
  "subtitle": "坡顶的朱红鸟居与石阶，可以远眺浮光川河谷。",
  "area": "hiyorizaka",
  "area_name": "日和坂",
  "place_id": "hiyorizaka:shrine",
  "place_name": "日和神社",
  "time": "day",
  "url": "/city/scenes/images/hiyorizaka/shrine/exterior.webp",
  "thumb_url": "/city/scenes/images/hiyorizaka/shrine/exterior_thumb.webp",
  "width": 1600,
  "height": 900,
  "mime": "image/webp",
  "bytes": 248120
}
```

#### 360° 全景（`pano`，含规划预览示例）

```json
{
  "id": "pano:shinonome",
  "kind": "pano",
  "title": "东云新都心 · 光翼双塔观景环廊",
  "caption": "晴空都金融与政务天际线巅峰：320m 玻璃双塔、268m 环形摩天楼与天空镜面水池在暮蓝夜色中交相辉映。（规划预览，暂未开通）",
  "subtitle": "晴空都金融与政务天际线巅峰：320m 玻璃双塔、268m 环形摩天楼与天空镜面水池在暮蓝夜色中交相辉映。（规划预览，暂未开通）",
  "area": "shinonome",
  "area_name": "东云新都心",
  "time": "night",
  "preview": true,
  "preview_note": "规划预览，暂未开通",
  "url": "/city/media/pano/shinonome_pano.webp",
  "thumb_url": "/city/media/pano/thumbs/shinonome_thumb.webp",
  "width": 4096,
  "height": 2048,
  "mime": "image/webp",
  "bytes": 1111046
}
```

#### 4K 规划地图（`map`）

```json
{
  "id": "map:masterplan",
  "kind": "map",
  "title": "晴空都十二城区总体规划与功能分区图",
  "caption": "12 km × 12 km 都市核空间格局、12 城区锚点与 5 条蓝绿生态廊道全景总图。",
  "subtitle": "12 km × 12 km 都市核空间格局、12 城区锚点与 5 条蓝绿生态廊道全景总图。",
  "time": "any",
  "url": "/city/media/maps/01_qingkongdu_masterplan_zoning_4k.webp",
  "thumb_url": "/city/media/maps/01_qingkongdu_masterplan_zoning_4k.webp",
  "width": 3840,
  "height": 2160,
  "mime": "image/webp",
  "bytes": 492430
}
```

#### 季节空镜（`macro`）

```json
{
  "id": "macro:m1:a",
  "kind": "macro",
  "title": "晴空都·春景空镜 A",
  "caption": "晴空都·春景空镜 A",
  "time": "any",
  "season": "spring",
  "url": "/city/media/macro/m1/a.webp",
  "thumb_url": "/city/media/macro/m1/a_thumb.webp",
  "width": 1600,
  "height": 900,
  "mime": "image/webp",
  "bytes": 252224
}
```

### 1.5 预留视频结构（`kind: "video"`）

当前后端不产出 `video` 条目，`GET /city/api/media?kind=video` 合法返回空数组（`total: 0, items: []`）。后续引入视频素材时，每条 `kind: "video"` 沿用通用字段并附带 `video` 对象：

```json
{
  "id": "video:intro",
  "kind": "video",
  "title": "晴空都宣传短片",
  "caption": "示例结构（当前未产出）",
  "time": "any",
  "url": "/city/media/video/intro.mp4",
  "thumb_url": "/city/media/video/intro_poster.webp",
  "width": 1920,
  "height": 1080,
  "mime": "video/mp4",
  "bytes": 0,
  "video": {
    "poster_url": "/city/media/video/intro_poster.webp",
    "duration_s": 30,
    "sources": [
      { "url": "/city/media/video/intro.webm", "mime": "video/webm" },
      { "url": "/city/media/video/intro.mp4", "mime": "video/mp4" }
    ]
  }
}
```

---

## 2. 公开静态媒体分发

所有公开静态媒体均由引擎在 `/city/` 前缀下直接提供，仅支持 `GET` 与 `HEAD`，严格按启动白名单放行：

| 路径前缀 | 内容 | 说明 |
|---|---|---|
| `GET /city/scenes/<rel>.webp` | 地点静帧及缩略图 | 沿用 `manifest.json` 公开地点白名单，自动排除隐藏节点与受限场所 |
| `GET /city/media/scenes/<rel>.webp` | 独立公开目录地点静帧及缩略图 | 当 `publicMedia.scenesDir` 与已启用的主人页 `scenesDir` 指向不同目录时自动使用该专用路径，与 `/city/scenes/` 互不冲突 |
| `GET /city/media/pano/<file>.webp` | 5 区 360° 全景图（4096×2048 等距柱状 WebP） | 仅放行 5 个白名单文件 |
| `GET /city/media/pano/thumbs/<file>.webp` | 5 区全景缩略图（480×270 WebP） | 仅放行 5 个白名单缩略图 |
| `GET /city/media/maps/<file>.webp` | 3 张 4K 规划地图（3840×2160 WebP） | 仅放行 3 个白名单文件 |
| `GET /city/media/macro/<group>/<file>.webp` | 季节空镜及缩略图（1600×900 WebP） | 仅放行已登记的季节空镜文件 |

### 缓存、条件请求与 Range

- **响应头**：
  - `Content-Type: image/webp`
  - `Cache-Control: public, max-age=86400`
  - `ETag`、`Last-Modified`
  - `Accept-Ranges: bytes`
  - `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`
- **条件请求**：支持 `If-None-Match` 与 `If-Modified-Since`，命中时返回 `304 Not Modified`。
- **分段读取**：支持单段 `Range: bytes=<start>-<end>` / `bytes=<start>-` / `bytes=-<suffix>` 及 `If-Range`，合法范围返回 `206 Partial Content` 与 `Content-Range`，越界范围返回 `416 Range Not Satisfiable`。
- **安全边界**：未在白名单登记的文件、非 `.webp` 文件（如 `manifest.json`、`macro.json`）、路径穿越（`..` / `%2e%2e`）、目录外符号链接以及非 `GET`/`HEAD` 请求一律返回 `404`。

---

## 3. 门户实时状态与公开视图

### 3.1 `GET /city/api/portal`

受 `city.publicPortal.enabled` 控制（30 秒服务端缓存，`Cache-Control: public, max-age=30`）。本次新增/扩展字段：

- `hot_places[].names`（`string[]`）：此刻停留在该公开地点的在场居民公开显示名列表，与 `/city/api/public` 的 `places[].here[]` 同口径（仅公开地点、排除在途与非公开场景），只返回名字，不含 `resident_id` 或其他字段。
- `media_count`（可选，仅开启 `city.publicMedia.enabled` 时返回）：公开媒体各分类的轻量计数摘要（`{ total, place_still, pano, map, macro, video }`），不内嵌完整媒体列表。

```json
{
  "hot_places": [
    {
      "id": "ryokogai:kissa-tomoshibi",
      "name": "喫茶「灯」",
      "area": "ryokogai",
      "area_name": "棱光街",
      "count": 2,
      "names": ["小旅", "晴川"]
    }
  ],
  "media_count": {
    "total": 96,
    "place_still": 76,
    "pano": 5,
    "map": 3,
    "macro": 12,
    "video": 0
  }
}
```

### 3.2 `GET /city/api/public`

保持原有结构不变：`areas[].places[].here[]` 继续返回每个公开地点此刻在场的居民列表（`{ id, name, untrusted: true }`），供需要全量地点分布的前端使用。

---

## 4. 限流与真实客户端 IP 口径

### 4.1 统一真实客户端 IP 提取

城市全部按 IP 的限流与连续失败锁定（主接口 `guard`、静态媒体 `mediaGuard`、`/city/api/auth/*`、`/city/api/stream`、`/city/api/invite/redeem`、主人登录与注册接口）统一调用同一客户端 IP 提取规则：

1. **直连公网对端**：直接取 TCP 对端 IP，绝不采信任何代理转发头。
2. **经验证的边缘代理模式（已配置 `city.edgeProxySecret` — 公网 Funnel / 隧道部署必需）**：公网通过边缘反代经 Tailscale Funnel 或可被外网直连的隧道暴露时，**必须启用本模式**。仅当 TCP 对端为本机回环（`127.0.0.0/8` / `::1`）且请求头 `X-City-Edge` 与配置暗号常数时间匹配时，才采信 `X-Real-IP`（缺有效 `X-Real-IP` 时退回 `X-Forwarded-For` 最右非私网 IP）；缺少暗号、暗号错误或重复头时一律不信转发头，退回本机对端地址（防止客户端绕过边缘反代直连隧道伪造请求头）。
3. **旧转发头兼容模式（未配置 `city.edgeProxySecret` — 仅限已有可信代理边界的部署）**：仅当 TCP 对端属于本机/内网反代时取 `X-Forwarded-For` 最右非私网 IP（抗左侧伪造），不盲信 `X-Real-IP`。该兼容模式**不校验代理来源身份**，仅适用于客户端无法绕过边缘直连的封闭可信代理边界或本地测试，不适用于对外暴露的公网 Funnel 部署。

### 4.2 独立限流分桶

| 分桶 | 适用路由 | 默认上限（按真实客户端 IP） | 说明 |
|---|---|---|---|
| 主接口桶（`guard`） | `/city/`、`/city/welcome`、`/city/connect`、`/city/api/*`（含 `/city/api/portal`、`/city/api/media`） | 240 次/分钟 | 超限返回 `429 RATE_LIMITED` + `Retry-After` |
| 静态媒体桶（`mediaGuard`） | `GET`/`HEAD` `/city/scenes/*`、`/city/media/*` | 1200 次/分钟 | 与主接口桶完全隔离，连续加载整页图片墙或全景切片绝不会导致 `/city/api/portal` 或业务接口 429 |
| 认证桶（`allowAuth`） | `POST /city/api/auth/exchange`、`/city/api/auth/dev` | 20 次/分钟 | 按真实 IP 独立计数 |

---

## 5. 相关配置项

所有路径均通过配置文件或环境变量注入，不写死目录：

| 配置项 | 默认值 | 环境变量 | 说明 |
|---|---|---|---|
| `city.publicMedia.enabled` | `false` | `BOTGAME_CITY_PUBLIC_MEDIA` | 开放 `GET /city/api/media` 与 `/city/media/*` 静态分发 |
| `city.publicMedia.scenesDir` | 未配（回退 `city.ownerPage.scenesDir`） | `BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR` | 地点静帧与空镜根目录（含 `manifest.json`） |
| `city.publicMedia.scenesBaseUrl` | 默认 `/city/scenes`（独立目录时 `/city/media/scenes`） | `BOTGAME_CITY_PUBLIC_MEDIA_SCENES_BASE_URL` | 地点静帧公开 URL 前缀（不继承主人页 URL，仅接受引擎挂载的同源前缀 `/city/scenes` 或 `/city/media/scenes`，其余配置回退对应本地路由） |
| `city.publicMedia.panoDir` | 未配 | `BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR` | 全景目录（可指向 `panos/` 或含 `panos/`、`thumbs/` 的上级目录） |
| `city.publicMedia.panoThumbsDir` | 未配（自动探测） | `BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR` | 全景缩略图目录 |
| `city.publicMedia.mapsDir` | 未配 | `BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR` | 4K 规划地图目录 |
| `city.publicMedia.macroDir` | 未配（默认 `<scenesDir>/images/macro`） | `BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR` | 季节空镜目录 |
| `city.publicMedia.macroManifestFile` | 未配（自动探测 `macro.json` 或回退内置定义） | `BOTGAME_CITY_PUBLIC_MEDIA_MACRO_MANIFEST` | 季节空镜元数据文件路径 |
| `city.edgeProxySecret` | 未配 | `BOTGAME_CITY_EDGE_PROXY_SECRET` | 边缘反代共享校验暗号（至少 16 字符，仅放配置，不进日志） |
