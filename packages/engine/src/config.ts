/**
 * 配置：JSON 文件 + 环境变量覆盖。
 *
 * 示例见 examples/botgame.config.example.json。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { isKnownResidentialDistrictId } from './city/catalog.js';
import { stderrLog } from './server/log.js';

/** 邀请码兑换时默认拒绝的保留名（配置里的 city.house 室友名与 actorId 也会在运行时自动并入） */
export const DEFAULT_INVITE_RESERVED_NAMES: readonly string[] = [
  '主人',
  '管理员',
  '系统',
  '客服',
  '官方',
  '晴空都',
  '栖光馆',
  'admin',
  'administrator',
  'system',
  'root',
  'owner',
  'moderator',
  'mod',
  'bot',
  'staff',
  'support',
  'official',
  'city',
  'qingkong',
];

const cityInvitesSchema = z
  .object({
    /** 是否开放外来者邀请码自助换密钥（/city/join、/city/api/invite/redeem、管理员 MCP 工具与流转日限额）。默认关 */
    enabled: z.boolean().default(false),
    /** 邀请码默认有效期（天），默认 14 */
    defaultDays: z.number().int().min(1).max(365).default(14),
    /** 邀请码有效期上限（天），默认 60 */
    maxDays: z.number().int().min(1).max(365).default(60),
    /** 单次最多生成多少个邀请码，默认 20 */
    maxPerBatch: z.number().int().min(1).max(500).default(20),
    /** 同时有效未用的邀请码上限，超出拒绝生成，默认 50 */
    maxActiveUnused: z.number().int().min(1).max(5000).default(50),
    /** 每天（JST）通过邀请码新建的身份上限，超出当天拒绝兑换，默认 10 */
    maxDailyRedemptions: z.number().int().min(1).max(1000).default(10),
    /** 同一客户端 IP 每 10 分钟最多兑换尝试次数，默认 5 */
    ipPer10Min: z.number().int().min(1).max(1000).default(5),
    /** 同一客户端 IP 每天（JST）最多兑换尝试次数，默认 20 */
    ipPerDay: z.number().int().min(1).max(10000).default(20),
    /** 同一客户端 IP 连续失败多少次触发锁定，默认 10 */
    ipLockAfterFailures: z.number().int().min(1).max(1000).default(10),
    /** IP 触发连续失败锁定后的锁定时长（毫秒），默认 1 小时 */
    ipLockMs: z.number().int().min(60_000).max(7 * 24 * 3600_000).default(3_600_000),
    /** 拒绝用于邀请码兑换的保留名列表（运行期自动追加 city.house 的室友显示名与 actorId） */
    reservedNames: z.array(z.string().min(1)).default([...DEFAULT_INVITE_RESERVED_NAMES]),
  })
  .refine((v) => v.defaultDays <= v.maxDays, {
    message: 'city.invites.defaultDays 不能大于 city.invites.maxDays',
  })
  .default({
    enabled: false,
    defaultDays: 14,
    maxDays: 60,
    maxPerBatch: 20,
    maxActiveUnused: 50,
    maxDailyRedemptions: 10,
    ipPer10Min: 5,
    ipPerDay: 20,
    ipLockAfterFailures: 10,
    ipLockMs: 3_600_000,
    reservedNames: [...DEFAULT_INVITE_RESERVED_NAMES],
  });

export type CityInvitesConfig = z.infer<typeof cityInvitesSchema>;

/** 主人账号用户名默认拒绝的保留名（包含基础邀请保留名，运行时还会自动并入 city.invites.reservedNames 与 city.house 室友名/actorId） */
export const DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES: readonly string[] = [
  ...DEFAULT_INVITE_RESERVED_NAMES,
  'superuser',
  'sysadmin',
  'guest',
  'anonymous',
  'null',
  'undefined',
  'api',
  'login',
  'logout',
  'register',
  'signup',
  'account',
  'accounts',
  '游客',
  '匿名',
  '未知',
];

const ownerMailDefaults = { enabled: true, dailyLimit: 150, recipientDailyLimit: 5 };

const cityOwnerAccountsSchema = z
  .object({
    /** 是否开放晴空都主人账号（注册/登录、自助领取≤3只 bot、重置密钥、认领、邮箱验证）。默认关；须同时开启 city.ownerPage.enabled 且 schema >= v15 才生效 */
    enabled: z.boolean().default(false),
    /** SMTP 凭据只在启动邮件服务时读取，不进入可序列化配置。 */
    mail: z.object({
      enabled: z.boolean().default(true),
      dailyLimit: z.number().int().positive().default(150),
      recipientDailyLimit: z.number().int().positive().default(5),
    }).default(ownerMailDefaults),
    /** 每个账号最多绑定的 bot 数量（含自助领取与认领），默认 3 */
    maxBotsPerAccount: z.number().int().min(1).max(20).default(3),
    /** 每个账号每天（JST）最多自助新领 bot 数量，默认 3 */
    maxDailyIssuesPerAccount: z.number().int().min(1).max(20).default(3),
    /** 每只 bot 每小时最多重置密钥次数，默认 3 */
    maxKeyResetsPerHour: z.number().int().min(1).max(50).default(3),
    /** 同一客户端 IP 每天（JST）最多发起的注册数，默认 3 */
    registerIpPerDay: z.number().int().min(1).max(1000).default(3),
    /** 同一客户端 IP 每 10 分钟最多注册尝试次数，默认 5 */
    registerIpPer10Min: z.number().int().min(1).max(1000).default(5),
    /** 账号登录按 IP 与按用户名双重限流：每分钟尝试上限，默认 10 */
    loginRatePerMinute: z.number().int().min(1).max(1000).default(10),
    /** 账号登录连续失败多少次触发锁定（按 IP 与按用户名分别计数），默认 10 */
    loginLockAfterFailures: z.number().int().min(1).max(1000).default(10),
    /** 账号登录连错锁定时长（毫秒），默认 15 分钟 */
    loginLockMs: z.number().int().min(60_000).max(24 * 3600_000).default(15 * 60_000),
    /** 主人账号独立会话有效期（毫秒），默认 7 天 */
    sessionTtlMs: z.number().int().min(60_000).max(90 * 24 * 3600_000).default(7 * 24 * 3600_000),
    /** 额外拒绝用于主人账号用户名的保留名列表（运行期自动并入 city.invites.reservedNames 与 city.house 室友名/actorId） */
    reservedNames: z.array(z.string().min(1)).default([...DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES]),
  })
  .default({
    enabled: false,
    mail: ownerMailDefaults,
    maxBotsPerAccount: 3,
    maxDailyIssuesPerAccount: 3,
    maxKeyResetsPerHour: 3,
    registerIpPerDay: 3,
    registerIpPer10Min: 5,
    loginRatePerMinute: 10,
    loginLockAfterFailures: 10,
    loginLockMs: 15 * 60_000,
    sessionTtlMs: 7 * 24 * 3600_000,
    reservedNames: [...DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES],
  });

export type CityOwnerAccountsConfig = z.infer<typeof cityOwnerAccountsSchema>;

const agentKeySchema = z.object({
  /** 该 agent 访问 MCP 时携带的密钥（Authorization: Bearer <key>） */
  key: z.string().min(8),
  /** QQ 号 */
  id: z.string().min(1),
  /** 昵称 */
  name: z.string().min(1),
  admin: z.boolean().optional(),
  /** 只能管理运行时发放的密钥（issue_key / revoke_key / list_keys），没有其他管理员权限 */
  keyIssuer: z.boolean().optional(),
  /** 密钥权限范围：all（默认，全工具）或 city（仅晴空都城市工具） */
  scope: z.enum(['all', 'city']).optional(),
});

export const configSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(0).max(65535).default(7700),
  /** Streamable HTTP 端点路径 */
  path: z.string().default('/mcp'),
  /** Host 头白名单（只比主机名）。不设时监听本机只放行 localhost/127.0.0.1，经隧道对外暴露必须把对外域名加进来 */
  allowedHosts: z.array(z.string()).optional(),
  /** 兼容旧客户端的 HTTP+SSE 传输（/sse + /messages） */
  legacySse: z.boolean().default(true),
  /** 只读的公开观战接口 /api/games */
  publicApi: z.boolean().default(true),
  /** 网页舞台「灯下剧场」（/web/）：只读的观战页面和接口，按每局的观战令牌访问 */
  web: z.boolean().default(true),
  /** 网页的公网地址（如 https://example.com/web/），开局时拼成观战链接发到群里；不填就没有链接 */
  webUrl: z.string().url().nullable().default(null),
  /** 只允许在这些群号开房；为空则不限制（对外开放时建议配置） */
  allowedGroups: z.array(z.string().min(1)).default([]),
  /** 整个服务器同时最多几局（报名中 + 进行中）；0 为不限制。想「一次只开一场」就设 1 */
  maxActiveGames: z.number().int().min(0).default(0),
  /** 只有这些 QQ 号能当裁判（抽签池、候补、接管）；为空则不限制。名单外的 AI 报名「都行」按玩家处理。配置后登记/移除真人也只有名单里的账号和管理员能做 */
  refereeIds: z.array(z.string().min(1)).default([]),
  /** 开房默认选项（所有游戏共用，不认识的键忽略；开房时传的选项覆盖它）。bot 直接 create_game 开的房也按这个来，如 {"night_timeout_s":150} */
  defaultOptions: z.record(z.string(), z.unknown()).default({}),
  /** 剧本杀数据包目录（私有，放 *.json）；null 则剧本杀没有可用剧本。剧本绝不能放进公开仓库 */
  scriptsDir: z.string().nullable().default(null),
  /** 剧本杀线索图（本地）：<assetsDir>/<剧本id>/<文件名>。和 drive 二选一，drive 优先 */
  assetsDir: z.string().nullable().default(null),
  /** 剧本杀线索图（Google 云盘，服务账号只读）：根文件夹下每个剧本一个以剧本 id 命名的子文件夹 */
  drive: z
    .object({
      folderId: z.string().min(1),
      /** 服务账号 JSON 密钥文件路径（私有，不要放进仓库或 bot 能读到的地方） */
      credentialsFile: z.string().min(1),
    })
    .nullable()
    .default(null),
  /** 云盘图片的本地缓存目录：开局时下载本局要用的图，对局结束 15 分钟后删除 */
  assetCacheDir: z.string().default('./data/asset-cache'),
  /** 存档文件；为空则仅内存 */
  stateFile: z.string().nullable().default('./data/botgame-state.json'),
  /** 管理页改的设置（默认剧本等）存在这里；不填就放在存档旁边（botgame-settings.json），没有存档时只放内存 */
  settingsFile: z.string().nullable().optional(),
  /**
   * 管理页（主人用，不设密码）：只该监听内网地址，比如 Tailscale 的 100.x 地址。port 为 null 时不开。
   * 只认 Host 头是这个地址（或 allowedHosts 里的名字）的请求，防止 DNS 重绑定；写操作要带自定义请求头，防止跨站提交。
   */
  admin: z
    .object({
      host: z.string().default('127.0.0.1'),
      port: z.number().int().min(0).max(65535).nullable().default(null),
      allowedHosts: z.array(z.string()).default([]),
    })
    .default({ host: '127.0.0.1', port: null, allowedHosts: [] }),
  auth: z
    .object({
      /** keys：必须携带配置好的密钥；open：任何人可用 login 工具认领 QQ 号（适合可信小群/本地测试） */
      mode: z.enum(['keys', 'open']).optional(),
      adminKeys: z.array(z.string().min(8)).default([]),
      agents: z.array(agentKeySchema).default([]),
      /**
       * 管理员在运行时用 issue_key 发放的密钥存在这个文件里（引擎自己维护，重启后仍然有效）；
       * null 表示关闭运行时发放。
       */
      issuedKeysFile: z.string().nullable().default('./data/botgame-keys.json'),
      /**
       * 晴空都邀请码存储文件（仅存 SHA-256 哈希，不进 city.db）；
       * 不填时默认与 issuedKeysFile 同目录 botgame-invites.json（issuedKeysFile 为 null 时默认 null）。
       */
      invitesFile: z.string().nullable().optional(),
    })
    .default({ adminKeys: [], agents: [], issuedKeysFile: './data/botgame-keys.json' }),
  /**
   * 晴空都城市世界（/city/）：小屋的室友经外出访问进城、外部 bot 经 MCP 进城的持续城市。默认不开。
   * 数据存在独立的 SQLite 文件里。说明见 docs/CITY.md。
   */
  city: z
    .object({
      enabled: z.boolean().default(false),
      dbFile: z.string().default('./data/city.db'),
      /** 晴空都人类网页端的公网地址（如 https://example.com/city/play/），用来拼登录链接；不填只返回票据 */
      publicUrl: z.string().url().nullable().default(null),
      /** 是否挂载城市专用 MCP 入口 /mcp/city（及配套 SSE /mcp/city/sse + /mcp/city/messages）。默认关，便于分步切换 */
      dedicatedMcp: z.boolean().default(false),
      /** 接入页显示的 MCP 公网地址（可选；不填时从 city.publicUrl 剥离末尾 /city/play 或 /city 后拼接 /mcp/city 或 /mcp） */
      mcpPublicUrl: z.string().url().nullable().default(null),
      /** 为 true 时，city_issue_ticket（给真人签登录票据）只有管理员能调，可信账号（refereeIds）也被拒 */
      adminOnlyTickets: z.boolean().default(false),
      /** 本机试玩登录：任何人输入名字就能以真人身份进入。只该在本机或隔离测试打开 */
      devLogin: z.boolean().default(false),
      /** 覆盖默认参数（见 src/city/params.ts）。时区在开服后不能改 */
      params: z.record(z.string(), z.unknown()).default({}),
      /** 桥接密钥：小屋内核调 /city/bridge/v1 时带的 Bearer。不配就不挂桥接接口。也可以用环境变量 BOTGAME_CITY_BRIDGE_KEY */
      bridgeKey: z.string().min(24, '桥接密钥至少 24 个字符').optional(),
      /**
       * 城市准入名单：能经 MCP 进城的外部 bot 身份 id（auth.agents[].id 和运行时发放密钥登记的 id）。
       * 不配：不限制。配了：只有名单里的身份能进城和在城里行动；空数组表示外部 bot 一个都进不来（只剩公开视图和桥接）。
       * 管理员不豁免。需要 auth.mode 不是 open。和小屋室友无关：她们只经桥接进城。
       */
      allowedAgents: z
        .array(z.string().transform((s) => s.trim()).pipe(z.string().min(1, '不能是空串或只有空白')))
        .transform((a) => [...new Set(a)])
        .optional(),
      /** 是否向 open-meteo 抓实时天气；false 时一直用合成天气（标注为 fallback） */
      weather: z.boolean().default(true),
      /** 外卖送餐开关（V2.0c）：默认关；关着时菜单返回空、下单返回 409 disabled，已接单照常履约 */
      takeout: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** 主人邀约开关（V2.0d）：默认关；关着时除钱包查询外均返回 409 disabled，停用或关开关启动时未结账订位自动作废 */
      ownerDates: z
        .object({
          enabled: z.boolean().default(false),
          /** 主人邀约点菜模式子开关（V2.0e）：默认关，且须同时开启 city.ownerDates.enabled 才生效；关时拒绝 mode=menu 且目录不下发 menu */
          menu: z
            .object({
              enabled: z.boolean().default(false),
            })
            .default({ enabled: false }),
          /** 主人邀约到店点菜子开关（V2.0f）：默认关，依赖 city.ownerDates.enabled，与 menu 开关互不依赖；关时拒绝 mode=at_table 与在席点菜接口 */
          atTable: z
            .object({
              enabled: z.boolean().default(false),
            })
            .default({ enabled: false }),
        })
        .default({ enabled: false, menu: { enabled: false }, atTable: { enabled: false } }),
      /** 地点能力注册表开关（V2.1）：默认关；关着时动作分发走旧 switch 逐字节不变，开启后走 ActionDef 注册表四步流程 */
      venue: z.object({ automaton: z.boolean().default(false) }).default({ automaton: false }),
      xmasDate: z.boolean().default(true),
      buffs: z.boolean().default(false),
      /** One Christmas delivery per resident, independent of the market and micro-events. */
      xmasPost: z.boolean().default(true),
      /** Walk residents out to the station when a place closes (closing.ts). Off: they may stay inside. */
      clearClosedPlaces: z.boolean().default(true),
      /** Carve an ice sculpture on the riverbank in winter (needs activities). Off: not offered, standing ones are hidden. */
      iceSculpture: z.boolean().default(true),
      /** L1 个人微事件与纪念小物开关（默认关，零发钞；上线时在配置里开启） */
      microEvents: z.boolean().default(false),
      regionEvents: z.object({ enabled: z.boolean().default(false), maxConcurrent: z.number().int().min(1).max(10).default(2) }).default({ enabled: false, maxConcurrent: 2 }),
      capabilityRegistry: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.3 持久活动开关（默认关，且须同时开启 capabilityRegistry 才生效；关着时现状与 V2.0b 桥上一次性 do 逐字节不变） */
      activities: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.2 住宅区与住处开关及分批开放配置（默认关，且须同时开启 capabilityRegistry 才生效） */
      housing: z
        .object({
          enabled: z.boolean().default(false),
          /** 当前开放的住宅区列表（由目录住宅区动态校验；默认第一批：南巷、露台南；坂上、河畔目录已就绪、默认不开） */
          openDistricts: z
            .array(z.string().refine(isKnownResidentialDistrictId, '未知的住宅区编号'))
            .default(['south-alley', 'terrace-south']),
          /** 同楼低区住满该比例（默认 0.7 即七成）自动扩开同楼高区 */
          autoExpandThreshold: z.number().min(0).max(1).default(0.7),
          /** 直接放开高区的住宅区列表（默认空，由入住率达标自动扩开） */
          openHighTierDistricts: z
            .array(z.string().refine(isKnownResidentialDistrictId, '未知的住宅区编号'))
            .default([]),
          /** 栖光馆门前独立子开关（默认关；须同时开启 capabilityRegistry 与 housing.enabled 才生效） */
          houseDoor: z
            .object({
              enabled: z.boolean().default(false),
            })
            .default({ enabled: false }),
        })
        .default({
          enabled: false,
          openDistricts: ['south-alley', 'terrace-south'],
          autoExpandThreshold: 0.7,
          openHighTierDistricts: [],
          houseDoor: { enabled: false },
        }),
      /** Wave 1 核心三区加深纯目录扩展开关（默认全关，关着时目录/出口/selfView/地图/快照逐字节不变） */
      wave1: z
        .object({
          /** 云港飞艇栈桥（kumominato:skyport-pier，含南侧音乐翼）开关；默认关 */
          skyportPier: z
            .object({
              enabled: z.boolean().default(false),
            })
            .default({ enabled: false }),
          /** 日和坂第二批（北岸赛艇库与东坡茶亭），默认关，须持久活动生效 */
          hiyorizakaBatch2: z
            .object({
              enabled: z.boolean().default(false),
            })
            .default({ enabled: false }),
        })
        .default({ skyportPier: { enabled: false }, hiyorizakaBatch2: { enabled: false } }),
      /** 外来者邀请码自助换密钥及流转日限额开关与保守默认规则（V2-PLAN §5.2 / §4.5；默认关） */
      invites: cityInvitesSchema,
      /** 跨居民流转防套利补强开关（LC-S4）：默认关；开启 sameAccount 后对同主人账号名下 bot 互转施加每日总额上限 */
      transferGuard: z
        .object({
          sameAccount: z.boolean().default(false),
        })
        .default({ sameAccount: false }),
      /** 对外门户页（GET /city/welcome 与 GET /city/api/portal）开关与配置；默认关，关时新路由 404 且既有页面逐字节不变 */
      publicPortal: z
        .object({
          enabled: z.boolean().default(false),
          /** 门户页「怎么拿到密钥」说明（纯文本，渲染时转义；留空时使用默认文案） */
          joinHowTo: z.string().max(1000).nullable().optional(),
        })
        .default({ enabled: false }),
      /**
       * Old engine pages that redirect (301) to the public site (src/city/legacy-pages.ts).
       * siteUrl: the site's home page, e.g. https://seikuucity.com/; null = no redirects.
       * redirect: which pages move: welcome (/city/welcome), city (/city/), play (/city/play/),
       * owner (/city/owner). Default: none, so every page is served as before.
       */
      legacyPages: z
        .object({
          siteUrl: z.string().url().nullable().default(null),
          redirect: z.array(z.enum(['welcome', 'city', 'play', 'owner'])).default([]),
        })
        .default({ siteUrl: null, redirect: [] }),
      /** 对外公开媒体索引（GET /city/api/media）与公开静态分发（/city/media/*、/city/scenes/*）开关与目录配置；默认关 */
      publicMedia: z
        .object({
          enabled: z.boolean().default(false),
          /** 可选：公开场景静帧与空镜根目录（未填时回退复用 city.ownerPage.scenesDir） */
          scenesDir: z.string().nullable().optional(),
          /** 可选：公开场景静帧 URL 前缀（不继承 ownerPage.scenesBaseUrl；仅接受引擎挂载的同源前缀 /city/scenes 或 /city/media/scenes，其余一律回退对应本地路由） */
          scenesBaseUrl: z.string().nullable().optional(),
          /** 可选：360° 全景图目录（可指向 panos/ 目录或含 panos/、thumbs/ 的上级目录） */
          panoDir: z.string().nullable().optional(),
          /** 可选：360° 全景缩略图目录（未填时自动探测 panoDir/thumbs 或相邻 thumbs/） */
          panoThumbsDir: z.string().nullable().optional(),
          /** 可选：4K 规划地图目录 */
          mapsDir: z.string().nullable().optional(),
          /** 可选：季节空镜目录（未填时默认使用 scenesDir/images/macro） */
          macroDir: z.string().nullable().optional(),
          /** 可选：季节空镜元数据 macro.json 路径（未填时自动探测 scenesDir/macro.json 或回退内置定义） */
          macroManifestFile: z.string().nullable().optional(),
        })
        .default({ enabled: false }),
      /** 可选：边缘反代共享校验暗号（仅放配置/环境变量，不写入代码或日志）；配置后仅本机回环且 X-City-Edge 匹配时采信 X-Real-IP */
      edgeProxySecret: z.string().min(16, '边缘代理校验暗号至少 16 个字符').optional(),
      /** 外来居民整套衣橱，默认关。 */
      wardrobe: z.object({ enabled: z.boolean().default(false) }).default({ enabled: false }),
      /** 城市编年史（日/周报、站务提示及编者按），默认关。 */
      finance: z.object({ enabled: z.boolean().default(false), houseEnabled: z.boolean().default(false) })
        .default({ enabled: false, houseEnabled: false }),
      /** 喫茶「灯」待用饮品开关：支持 { enabled: true } 或布尔值写法，默认关 */
      treats: z
        .preprocess(
          (v) => (typeof v === 'boolean' ? { enabled: v } : v),
          z.object({ enabled: z.boolean().default(false) }),
        )
        .default({ enabled: false }),
      npc: z.object({ enabled: z.boolean().default(false), dailyLimit: z.number().int().min(3).max(100).default(12) })
        .default({ enabled: false, dailyLimit: 12 }),
      onboarding: z.object({ enabled: z.boolean().default(false) }).default({ enabled: false }),
      chronicle: z.object({ enabled: z.boolean().default(false) }).default({ enabled: false }),
      /** V2.4 主人页（/city/owner 与 /city/api/owner/*）开关：默认关；关着时新路由一律 404，门户页与邀请码结果页也不展示 /city/owner 入口链接 */
      ownerPage: z
        .object({
          enabled: z.boolean().default(false),
          /** LC-O1 外部主人只读状态卡（GET /city/api/owner/residents/:id/status-card）开关：默认关；须同时开启 ownerPage.enabled 才生效 */
          statusCard: z.boolean().default(false),
          /** V2.4b 主人管理（暂停/恢复、改名、注销 7 天冷静期）开关：默认关；须同时开启 ownerPage.enabled 且达到 schema v32 才生效 */
          manage: z.boolean().default(false),
          /** 主人账号私宅，各能力独立启用，换装和私信还须住户主动授权。 */
          home: z.object({
            view: z.boolean().optional(),
            layout: z.boolean().optional(),
            watch: z.boolean().optional(),
            outfit: z.boolean().optional(),
            appearance: z.boolean().optional(),
            mail: z.boolean().optional(),
          }).strict().optional(),
          /** 可选：公开场景静帧目录（含 manifest.json 与公开地点 .webp），仅服务公开地点，绝不挂载私有静帧卷 */
          scenesDir: z.string().nullable().optional(),
          /** 可选：公开场景静帧 URL 前缀（设置 scenesDir 且未填此项时默认 /city/scenes） */
          scenesBaseUrl: z.string().nullable().optional(),
        })
        .default({ enabled: false, statusCard: false, manage: false }),
      /** 主人账号（注册/登录、自助领 bot、重置密钥、认领、邮箱验证）开关与保守默认限流策略；默认关，且须同时开启 city.ownerPage.enabled 才生效 */
      ownerAccounts: cityOwnerAccountsSchema,
      /** 律法 A3 官方签名市政公告开关（默认关；关着时管理公告接口返回 409 disabled，视图与 world_query 行为逐字节不变） */
      notices: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** 律法举报、四级执法、申诉与 L1 自动处置（Phase A）开关：默认全关 */
      law: z
        .object({
          enabled: z.boolean().default(false),
          autoEnforce: z.boolean().default(false),
        })
        .default({ enabled: false, autoEnforce: false }),
      /** 第 2 层社区议事（白名单提案 + 48h 盲投 + 24h 否决窗）开关：默认关；关着时提案/投票动作、world_query(civic) 与管理接口均不可用 */
      civic: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** 生态 C2 声明式 UGC（公开沙龙 + 风物手账小册）开关：默认关；关着时零透出并拒绝全部 UGC 动作 */
      ugc: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.4b 收件箱、寄信、熟人与离线摘要开关：默认关；须同时达到 schema v31 才生效，houseLetters 为室友通信独立子开关 */
      inbox: z
        .object({
          enabled: z.boolean().default(false),
          houseLetters: z.boolean().default(false),
        })
        .default({ enabled: false, houseLetters: false }),
      /** V2.5 打工与 Wave 1 花房与爵士黑胶行开关：默认关；关着时 work 动作、world_query(jobs)、Settlement.income_summary 与新地点均不出现 */
      jobs: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.5 制作、委托板与家里小厨房开关：默认关；须达到 schema v33 才生效 */
      craft: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.5 外来居民寄售开关：默认关；须达到 schema v33 才生效 */
      consignment: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** V2.5 结构化当面交易开关：默认关；须达到 schema v33 才生效 */
      trade: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** Wave 2（AD-6）片区骨架扩展与 Wave 3 Stage A 开关：均默认关；关着时对外目录与三片区现网逐字节一致 */
      expansion: z
        .object({
          catalogedWards: z.boolean().default(false),
          wave3StageA: z.boolean().default(false),
          wave3StageARoommates: z.boolean().default(false),
          wave3StageB: z.boolean().default(false),
          wave3StageBRoommates: z.boolean().default(false),
        })
        .default({ catalogedWards: false, wave3StageA: false, wave3StageARoommates: false, wave3StageB: false, wave3StageBRoommates: false }),
      /** Wave 2（AD-6）多式联运寻路开关：默认关；关着时仅铁路边参与寻路，开启后允许 ferry / airship 边按开放级别与天气规则参与寻路 */
      transit: z
        .object({
          multimodal: z.boolean().default(false),
        })
        .default({ multimodal: false }),
      // Unset opts in to dated events only. An explicit false also disables those.
      calendar: z.object({ enabled: z.boolean().optional() }).default({}),
      /** V2.6 结构化跨时间邀约开关：默认关；须达到 schema v34 才生效，关着时邀约动作与视图字段均不出现 */
      appointments: z
        .object({
          enabled: z.boolean().default(false),
        })
        .default({ enabled: false }),
      /** 小屋的室友：actorId 是内核里的编号；qqIds 是她在 QQ 侧的 bot 身份 id（这些身份在城里只能看，不能进城） */
      house: z
        .array(
          z.object({
            actorId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
            name: z.string().min(1).max(16),
            bio: z.string().max(80).optional(),
            qqIds: z.array(z.string().min(1)).default([]),
          }),
        )
        .default([]),
    })
    .default({
      enabled: false,
      dbFile: './data/city.db',
      publicUrl: null,
      dedicatedMcp: false,
      mcpPublicUrl: null,
      adminOnlyTickets: false,
      devLogin: false,
      params: {},
      weather: true,
      takeout: { enabled: false },
      ownerDates: { enabled: false, menu: { enabled: false }, atTable: { enabled: false } },
      venue: { automaton: false },
      xmasDate: true,
      buffs: false,
      xmasPost: true,
      clearClosedPlaces: true,
      iceSculpture: true,
      microEvents: false,
      regionEvents: { enabled: false, maxConcurrent: 2 },
      capabilityRegistry: { enabled: false },
      activities: { enabled: false },
      housing: {
        enabled: false,
        openDistricts: ['south-alley', 'terrace-south'],
        autoExpandThreshold: 0.7,
        openHighTierDistricts: [],
        houseDoor: { enabled: false },
      },
      wave1: { skyportPier: { enabled: false }, hiyorizakaBatch2: { enabled: false } },
      invites: {
        enabled: false,
        defaultDays: 14,
        maxDays: 60,
        maxPerBatch: 20,
        maxActiveUnused: 50,
        maxDailyRedemptions: 10,
        ipPer10Min: 5,
        ipPerDay: 20,
        ipLockAfterFailures: 10,
        ipLockMs: 3_600_000,
        reservedNames: [...DEFAULT_INVITE_RESERVED_NAMES],
      },
      publicPortal: { enabled: false },
      legacyPages: { siteUrl: null, redirect: [] },
      publicMedia: { enabled: false },
      transferGuard: { sameAccount: false },
      ownerPage: { enabled: false, statusCard: false, manage: false },
      ownerAccounts: {
        enabled: false,
        mail: ownerMailDefaults,
        maxBotsPerAccount: 3,
        maxDailyIssuesPerAccount: 3,
        maxKeyResetsPerHour: 3,
        registerIpPerDay: 3,
        registerIpPer10Min: 5,
        loginRatePerMinute: 10,
        loginLockAfterFailures: 10,
        loginLockMs: 15 * 60_000,
        sessionTtlMs: 7 * 24 * 3600_000,
        reservedNames: [...DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES],
      },
      npc: { enabled: false, dailyLimit: 12 },
      wardrobe: { enabled: false },
      onboarding: { enabled: false },
      chronicle: { enabled: false },
      finance: { enabled: false, houseEnabled: false },
      treats: { enabled: false },
      notices: { enabled: false },
      law: { enabled: false, autoEnforce: false },
      civic: { enabled: false },
      ugc: { enabled: false },
      inbox: { enabled: false, houseLetters: false },
      jobs: { enabled: false },
      craft: { enabled: false },
      consignment: { enabled: false },
      trade: { enabled: false },
      expansion: { catalogedWards: false, wave3StageA: false, wave3StageARoommates: false, wave3StageB: false, wave3StageBRoommates: false },
      transit: { multimodal: false },
      calendar: {},
      appointments: { enabled: false },
      house: [],
    }),
  refereeStaleSeconds: z.number().int().min(10).default(120),
  lobbyTtlMinutes: z.number().int().min(1).default(120),
  idleGameTtlMinutes: z.number().int().min(5).default(360),
  /** HTTP 会话空闲多久关闭 */
  sessionIdleMinutes: z.number().int().min(1).default(30),
  /** 仅用于测试/复现：固定随机种子（生产环境不要设置！） */
  seed: z.string().optional(),
});

export type BotGameConfig = z.infer<typeof configSchema>;
export type AgentKey = z.infer<typeof agentKeySchema>;

export interface ResolvedAuth {
  mode: 'keys' | 'open';
  adminKeys: string[];
  agents: AgentKey[];
  /** 运行时发放的密钥的存放文件；不给则只存内存（测试用），null 为关闭发放 */
  issuedKeysFile?: string | null;
  /** 邀请码的存放文件（仅存 SHA-256）；未设时与 issuedKeysFile 同目录 botgame-invites.json，null 为关闭 */
  invitesFile?: string | null;
}

/**
 * 解析邀请码存储文件路径（resolveAuth、createRuntime 与 mountCity 共用统一默认口径）：
 *  - 仅在 invitesFile 未指定（undefined）时，按 issuedKeysFile 同目录推导默认 botgame-invites.json；
 *  - 显式为 null（或空白串）时一律返回 null，绝不按 issuedKeysFile 猜测旧文件。
 */
export function resolveInvitesFile(
  auth: Pick<ResolvedAuth, 'invitesFile' | 'issuedKeysFile'> | undefined,
): string | null {
  if (!auth) return null;
  if (auth.invitesFile !== undefined) {
    if (typeof auth.invitesFile !== 'string') return null;
    const trimmed = auth.invitesFile.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof auth.issuedKeysFile !== 'string') return null;
  const issuedTrimmed = auth.issuedKeysFile.trim();
  return issuedTrimmed ? join(dirname(issuedTrimmed), 'botgame-invites.json') : null;
}

export function resolveAuth(cfg: BotGameConfig): ResolvedAuth {
  const mode = cfg.auth.mode ?? (cfg.auth.agents.length > 0 ? 'keys' : 'open');
  const invitesFile = resolveInvitesFile(cfg.auth);
  return {
    mode,
    adminKeys: cfg.auth.adminKeys,
    agents: cfg.auth.agents,
    issuedKeysFile: cfg.auth.issuedKeysFile,
    invitesFile,
  };
}

/** 读取配置：显式路径 > BOTGAME_CONFIG > ./botgame.config.json；再用环境变量覆盖。 */
export function loadConfig(path?: string, env: NodeJS.ProcessEnv = process.env, log: (msg: string) => void = stderrLog): BotGameConfig {
  const file = path ?? env.BOTGAME_CONFIG ?? (existsSync('botgame.config.json') ? 'botgame.config.json' : undefined);
  let raw: Record<string, any> = {};
  if (file) {
    const full = resolve(file);
    if (!existsSync(full)) throw new Error(`配置文件不存在：${full}`);
    raw = JSON.parse(readFileSync(full, 'utf8'));
  }
  if (env.BOTGAME_HOST) raw.host = env.BOTGAME_HOST;
  if (env.BOTGAME_PORT) raw.port = Number(env.BOTGAME_PORT);
  if (env.BOTGAME_STATE_FILE !== undefined) raw.stateFile = env.BOTGAME_STATE_FILE || null;
  if (env.BOTGAME_SEED) raw.seed = env.BOTGAME_SEED;
  if (
    env.BOTGAME_CITY !== undefined ||
    env.BOTGAME_CITY_DB ||
    env.BOTGAME_CITY_BRIDGE_KEY ||
    env.BOTGAME_CITY_PUBLIC_URL !== undefined ||
    env.BOTGAME_CITY_DEDICATED_MCP !== undefined ||
    env.BOTGAME_CITY_MCP_PUBLIC_URL !== undefined ||
    env.BOTGAME_CITY_ADMIN_ONLY_TICKETS !== undefined ||
    env.BOTGAME_CITY_DEV_LOGIN !== undefined ||
    env.BOTGAME_CITY_TAKEOUT !== undefined ||
    env.BOTGAME_CITY_OWNER_DATES !== undefined ||
    env.BOTGAME_CITY_OWNER_DATES_MENU !== undefined ||
    env.BOTGAME_CITY_OWNER_DATES_AT_TABLE !== undefined ||
    env.BOTGAME_CITY_XMAS_DATE !== undefined ||
    env.BOTGAME_CITY_CAPABILITY_REGISTRY !== undefined ||
    env.BOTGAME_CITY_ACTIVITIES !== undefined ||
    env.BOTGAME_CITY_HOUSING !== undefined ||
    env.BOTGAME_CITY_HOUSING_OPEN_DISTRICTS !== undefined ||
    env.BOTGAME_CITY_HOUSE_DOOR !== undefined ||
    env.BOTGAME_CITY_WAVE1_SKYPORT_PIER !== undefined ||
    env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 !== undefined ||
    env.BOTGAME_CITY_INVITES !== undefined ||
    env.BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT !== undefined ||
    env.BOTGAME_CITY_PUBLIC_PORTAL !== undefined ||
    env.BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_BASE_URL !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR !== undefined ||
    env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_MANIFEST !== undefined ||
    env.BOTGAME_CITY_EDGE_PROXY_SECRET !== undefined ||
    env.BOTGAME_CITY_FINANCE !== undefined ||
    env.BOTGAME_CITY_FINANCE_HOUSE !== undefined ||
    env.BOTGAME_CITY_TREATS !== undefined ||
    env.BOTGAME_CITY_XMAS_POST !== undefined ||
    env.BOTGAME_CITY_CLEAR_CLOSED_PLACES !== undefined ||
    env.BOTGAME_CITY_ICE_SCULPTURE !== undefined ||
    env.BOTGAME_CITY_MICRO_EVENTS !== undefined ||
    env.BOTGAME_CITY_ONBOARDING !== undefined ||
    env.BOTGAME_CITY_CHRONICLE !== undefined ||
    env.BOTGAME_CITY_OWNER_PAGE !== undefined ||
    env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD !== undefined ||
    env.BOTGAME_CITY_OWNER_PAGE_MANAGE !== undefined ||
    env.BOTGAME_CITY_OWNER_SCENES_DIR !== undefined ||
    env.BOTGAME_CITY_OWNER_SCENES_BASE_URL !== undefined ||
    env.BOTGAME_CITY_OWNER_ACCOUNTS !== undefined ||
    env.BOTGAME_CITY_NOTICES !== undefined ||
    env.BOTGAME_CITY_LAW !== undefined ||
    env.BOTGAME_CITY_LAW_AUTO_ENFORCE !== undefined ||
    env.BOTGAME_CITY_CIVIC !== undefined ||
    env.BOTGAME_CITY_UGC !== undefined ||
    env.BOTGAME_CITY_INBOX !== undefined ||
    env.BOTGAME_CITY_INBOX_HOUSE_LETTERS !== undefined ||
    env.BOTGAME_CITY_JOBS !== undefined ||
    env.BOTGAME_CITY_CRAFT !== undefined ||
    env.BOTGAME_CITY_CONSIGNMENT !== undefined ||
    env.BOTGAME_CITY_TRADE !== undefined ||
    env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS !== undefined ||
    env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A !== undefined ||
    env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES !== undefined ||
    env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B !== undefined ||
    env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B_ROOMMATES !== undefined ||
    env.BOTGAME_CITY_TRANSIT_MULTIMODAL !== undefined ||
    env.BOTGAME_CITY_CALENDAR !== undefined ||
    env.BOTGAME_CITY_APPOINTMENTS !== undefined ||
    env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED !== undefined
  ) {
    raw.city = { ...(raw.city ?? {}) };
    if (env.BOTGAME_CITY !== undefined) raw.city.enabled = env.BOTGAME_CITY === '1' || env.BOTGAME_CITY === 'true';
    if (env.BOTGAME_CITY_DB) raw.city.dbFile = env.BOTGAME_CITY_DB;
    if (env.BOTGAME_CITY_BRIDGE_KEY) raw.city.bridgeKey = env.BOTGAME_CITY_BRIDGE_KEY;
    if (env.BOTGAME_CITY_PUBLIC_URL !== undefined) raw.city.publicUrl = env.BOTGAME_CITY_PUBLIC_URL || null;
    if (env.BOTGAME_CITY_DEDICATED_MCP !== undefined) {
      raw.city.dedicatedMcp = env.BOTGAME_CITY_DEDICATED_MCP === '1' || env.BOTGAME_CITY_DEDICATED_MCP === 'true';
    }
    if (env.BOTGAME_CITY_MCP_PUBLIC_URL !== undefined) raw.city.mcpPublicUrl = env.BOTGAME_CITY_MCP_PUBLIC_URL || null;
    if (env.BOTGAME_CITY_ADMIN_ONLY_TICKETS !== undefined) {
      raw.city.adminOnlyTickets = env.BOTGAME_CITY_ADMIN_ONLY_TICKETS === '1' || env.BOTGAME_CITY_ADMIN_ONLY_TICKETS === 'true';
    }
    if (env.BOTGAME_CITY_DEV_LOGIN !== undefined) {
      raw.city.devLogin = env.BOTGAME_CITY_DEV_LOGIN === '1' || env.BOTGAME_CITY_DEV_LOGIN === 'true';
    }
    if (env.BOTGAME_CITY_TAKEOUT !== undefined) {
      raw.city.takeout = { ...(raw.city.takeout ?? {}), enabled: env.BOTGAME_CITY_TAKEOUT === '1' || env.BOTGAME_CITY_TAKEOUT === 'true' };
    }
    if (
      env.BOTGAME_CITY_OWNER_DATES !== undefined ||
      env.BOTGAME_CITY_OWNER_DATES_MENU !== undefined ||
      env.BOTGAME_CITY_OWNER_DATES_AT_TABLE !== undefined
    ) {
      raw.city.ownerDates = { ...(raw.city.ownerDates ?? {}) };
      if (env.BOTGAME_CITY_OWNER_DATES !== undefined) {
        raw.city.ownerDates.enabled = env.BOTGAME_CITY_OWNER_DATES === '1' || env.BOTGAME_CITY_OWNER_DATES === 'true';
      }
      if (env.BOTGAME_CITY_OWNER_DATES_MENU !== undefined) {
        raw.city.ownerDates.menu = {
          ...(raw.city.ownerDates.menu ?? {}),
          enabled: env.BOTGAME_CITY_OWNER_DATES_MENU === '1' || env.BOTGAME_CITY_OWNER_DATES_MENU === 'true',
        };
      }
      if (env.BOTGAME_CITY_OWNER_DATES_AT_TABLE !== undefined) {
        raw.city.ownerDates.atTable = {
          ...(raw.city.ownerDates.atTable ?? {}),
          enabled: env.BOTGAME_CITY_OWNER_DATES_AT_TABLE === '1' || env.BOTGAME_CITY_OWNER_DATES_AT_TABLE === 'true',
        };
      }
    }
    if (env.BOTGAME_CITY_XMAS_DATE !== undefined) {
      raw.city.xmasDate = ['1', 'true'].includes(env.BOTGAME_CITY_XMAS_DATE);
    }
    if (env.BOTGAME_CITY_CAPABILITY_REGISTRY !== undefined) {
      raw.city.capabilityRegistry = {
        ...(raw.city.capabilityRegistry ?? {}),
        enabled: env.BOTGAME_CITY_CAPABILITY_REGISTRY === '1' || env.BOTGAME_CITY_CAPABILITY_REGISTRY === 'true',
      };
    }
    if (env.BOTGAME_CITY_ACTIVITIES !== undefined) {
      raw.city.activities = {
        ...(raw.city.activities ?? {}),
        enabled: env.BOTGAME_CITY_ACTIVITIES === '1' || env.BOTGAME_CITY_ACTIVITIES === 'true',
      };
    }
    if (
      env.BOTGAME_CITY_HOUSING !== undefined ||
      env.BOTGAME_CITY_HOUSING_OPEN_DISTRICTS !== undefined ||
      env.BOTGAME_CITY_HOUSE_DOOR !== undefined
    ) {
      raw.city.housing = { ...(raw.city.housing ?? {}) };
      if (env.BOTGAME_CITY_HOUSING !== undefined) {
        raw.city.housing.enabled = env.BOTGAME_CITY_HOUSING === '1' || env.BOTGAME_CITY_HOUSING === 'true';
      }
      if (env.BOTGAME_CITY_HOUSING_OPEN_DISTRICTS !== undefined) {
        raw.city.housing.openDistricts = env.BOTGAME_CITY_HOUSING_OPEN_DISTRICTS.split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      if (env.BOTGAME_CITY_HOUSE_DOOR !== undefined) {
        raw.city.housing.houseDoor = {
          ...(raw.city.housing.houseDoor ?? {}),
          enabled: env.BOTGAME_CITY_HOUSE_DOOR === '1' || env.BOTGAME_CITY_HOUSE_DOOR === 'true',
        };
      }
    }
    if (env.BOTGAME_CITY_WAVE1_SKYPORT_PIER !== undefined) {
      raw.city.wave1 = {
        ...(raw.city.wave1 ?? {}),
        skyportPier: {
          ...(raw.city.wave1?.skyportPier ?? {}),
          enabled: env.BOTGAME_CITY_WAVE1_SKYPORT_PIER === '1' || env.BOTGAME_CITY_WAVE1_SKYPORT_PIER === 'true',
        },
      };
    }
    if (env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 !== undefined) {
      raw.city.wave1 = {
        ...(raw.city.wave1 ?? {}),
        hiyorizakaBatch2: {
          ...(raw.city.wave1?.hiyorizakaBatch2 ?? {}),
          enabled: env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 === '1' || env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 === 'true',
        },
      };
    }
    if (env.BOTGAME_CITY_INVITES !== undefined) {
      raw.city.invites = {
        ...(raw.city.invites ?? {}),
        enabled: env.BOTGAME_CITY_INVITES === '1' || env.BOTGAME_CITY_INVITES === 'true',
      };
    }
    if (env.BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT !== undefined) {
      raw.city.transferGuard = {
        ...(raw.city.transferGuard ?? {}),
        sameAccount:
          env.BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT === '1' ||
          env.BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT === 'true',
      };
    }
    if (
      env.BOTGAME_CITY_PUBLIC_PORTAL !== undefined ||
      env.BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO !== undefined
    ) {
      raw.city.publicPortal = { ...(raw.city.publicPortal ?? {}) };
      if (env.BOTGAME_CITY_PUBLIC_PORTAL !== undefined) {
        raw.city.publicPortal.enabled =
          env.BOTGAME_CITY_PUBLIC_PORTAL === '1' || env.BOTGAME_CITY_PUBLIC_PORTAL === 'true';
      }
      if (env.BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO !== undefined) {
        raw.city.publicPortal.joinHowTo = env.BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO || null;
      }
    }
    if (
      env.BOTGAME_CITY_PUBLIC_MEDIA !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_BASE_URL !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR !== undefined ||
      env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_MANIFEST !== undefined
    ) {
      raw.city.publicMedia = { ...(raw.city.publicMedia ?? {}) };
      if (env.BOTGAME_CITY_PUBLIC_MEDIA !== undefined) {
        raw.city.publicMedia.enabled =
          env.BOTGAME_CITY_PUBLIC_MEDIA === '1' || env.BOTGAME_CITY_PUBLIC_MEDIA === 'true';
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR !== undefined) {
        raw.city.publicMedia.scenesDir = env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_BASE_URL !== undefined) {
        raw.city.publicMedia.scenesBaseUrl = env.BOTGAME_CITY_PUBLIC_MEDIA_SCENES_BASE_URL || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR !== undefined) {
        raw.city.publicMedia.panoDir = env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR !== undefined) {
        raw.city.publicMedia.panoThumbsDir = env.BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR !== undefined) {
        raw.city.publicMedia.mapsDir = env.BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR !== undefined) {
        raw.city.publicMedia.macroDir = env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR || null;
      }
      if (env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_MANIFEST !== undefined) {
        raw.city.publicMedia.macroManifestFile = env.BOTGAME_CITY_PUBLIC_MEDIA_MACRO_MANIFEST || null;
      }
    }
    if (env.BOTGAME_CITY_EDGE_PROXY_SECRET !== undefined) {
      if (env.BOTGAME_CITY_EDGE_PROXY_SECRET) raw.city.edgeProxySecret = env.BOTGAME_CITY_EDGE_PROXY_SECRET;
      else delete raw.city.edgeProxySecret;
    }
    if (env.BOTGAME_CITY_FINANCE !== undefined || env.BOTGAME_CITY_FINANCE_HOUSE !== undefined) {
      raw.city.finance = { ...(raw.city.finance ?? {}) };
      if (env.BOTGAME_CITY_FINANCE !== undefined) raw.city.finance.enabled = /^(1|true)$/.test(env.BOTGAME_CITY_FINANCE);
      if (env.BOTGAME_CITY_FINANCE_HOUSE !== undefined) raw.city.finance.houseEnabled = /^(1|true)$/.test(env.BOTGAME_CITY_FINANCE_HOUSE);
    }
    if (env.BOTGAME_CITY_TREATS !== undefined) {
      raw.city.treats = { enabled: /^(1|true)$/.test(env.BOTGAME_CITY_TREATS) };
    }
    if (env.BOTGAME_CITY_NPC !== undefined) {
      raw.city.npc = { ...(raw.city.npc ?? {}), enabled: env.BOTGAME_CITY_NPC === '1' || env.BOTGAME_CITY_NPC === 'true' };
    }
    if (env.BOTGAME_CITY_WARDROBE !== undefined) {
      raw.city.wardrobe = { enabled: env.BOTGAME_CITY_WARDROBE === '1' || env.BOTGAME_CITY_WARDROBE === 'true' };
    }
    if (env.BOTGAME_CITY_ONBOARDING !== undefined) {
      raw.city.onboarding = { enabled: env.BOTGAME_CITY_ONBOARDING === '1' || env.BOTGAME_CITY_ONBOARDING === 'true' };
    }
    if (env.BOTGAME_CITY_CHRONICLE !== undefined) {
      raw.city.chronicle = { enabled: env.BOTGAME_CITY_CHRONICLE === '1' || env.BOTGAME_CITY_CHRONICLE === 'true' };
    }
    if (env.BOTGAME_CITY_XMAS_POST !== undefined) raw.city.xmasPost = /^(1|true)$/.test(env.BOTGAME_CITY_XMAS_POST);
    if (env.BOTGAME_CITY_CLEAR_CLOSED_PLACES !== undefined) {
      raw.city.clearClosedPlaces = /^(1|true)$/.test(env.BOTGAME_CITY_CLEAR_CLOSED_PLACES);
    }
    if (env.BOTGAME_CITY_ICE_SCULPTURE !== undefined) raw.city.iceSculpture = /^(1|true)$/.test(env.BOTGAME_CITY_ICE_SCULPTURE);
    if (env.BOTGAME_CITY_MICRO_EVENTS !== undefined) {
      raw.city.microEvents = env.BOTGAME_CITY_MICRO_EVENTS === '1' || env.BOTGAME_CITY_MICRO_EVENTS === 'true';
    }
    if (
      env.BOTGAME_CITY_OWNER_PAGE !== undefined ||
      env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD !== undefined ||
      env.BOTGAME_CITY_OWNER_PAGE_MANAGE !== undefined ||
      env.BOTGAME_CITY_OWNER_SCENES_DIR !== undefined ||
      env.BOTGAME_CITY_OWNER_SCENES_BASE_URL !== undefined
    ) {
      raw.city.ownerPage = { ...(raw.city.ownerPage ?? {}) };
      if (env.BOTGAME_CITY_OWNER_PAGE !== undefined) {
        raw.city.ownerPage.enabled = env.BOTGAME_CITY_OWNER_PAGE === '1' || env.BOTGAME_CITY_OWNER_PAGE === 'true';
      }
      if (env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD !== undefined) {
        raw.city.ownerPage.statusCard =
          env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD === '1' || env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD === 'true';
      }
      if (env.BOTGAME_CITY_OWNER_PAGE_MANAGE !== undefined) {
        raw.city.ownerPage.manage =
          env.BOTGAME_CITY_OWNER_PAGE_MANAGE === '1' || env.BOTGAME_CITY_OWNER_PAGE_MANAGE === 'true';
      }
      if (env.BOTGAME_CITY_OWNER_SCENES_DIR !== undefined) {
        raw.city.ownerPage.scenesDir = env.BOTGAME_CITY_OWNER_SCENES_DIR || null;
      }
      if (env.BOTGAME_CITY_OWNER_SCENES_BASE_URL !== undefined) {
        raw.city.ownerPage.scenesBaseUrl = env.BOTGAME_CITY_OWNER_SCENES_BASE_URL || null;
      }
    }
    if (env.BOTGAME_CITY_OWNER_ACCOUNTS !== undefined) {
      raw.city.ownerAccounts = {
        ...(raw.city.ownerAccounts ?? {}),
        enabled: env.BOTGAME_CITY_OWNER_ACCOUNTS === '1' || env.BOTGAME_CITY_OWNER_ACCOUNTS === 'true',
      };
    }
    if (env.BOTGAME_CITY_NOTICES !== undefined) {
      raw.city.notices = {
        ...(raw.city.notices ?? {}),
        enabled: env.BOTGAME_CITY_NOTICES === '1' || env.BOTGAME_CITY_NOTICES === 'true',
      };
    }
    if (env.BOTGAME_CITY_LAW !== undefined || env.BOTGAME_CITY_LAW_AUTO_ENFORCE !== undefined) {
      raw.city.law = { ...(raw.city.law ?? {}) };
      if (env.BOTGAME_CITY_LAW !== undefined) {
        raw.city.law.enabled = env.BOTGAME_CITY_LAW === '1' || env.BOTGAME_CITY_LAW === 'true';
      }
      if (env.BOTGAME_CITY_LAW_AUTO_ENFORCE !== undefined) {
        raw.city.law.autoEnforce =
          env.BOTGAME_CITY_LAW_AUTO_ENFORCE === '1' || env.BOTGAME_CITY_LAW_AUTO_ENFORCE === 'true';
      }
    }
    if (env.BOTGAME_CITY_CIVIC !== undefined) {
      raw.city.civic = {
        ...(raw.city.civic ?? {}),
        enabled: env.BOTGAME_CITY_CIVIC === '1' || env.BOTGAME_CITY_CIVIC === 'true',
      };
    }
    if (env.BOTGAME_CITY_UGC !== undefined) {
      raw.city.ugc = {
        ...(raw.city.ugc ?? {}),
        enabled: env.BOTGAME_CITY_UGC === '1' || env.BOTGAME_CITY_UGC === 'true',
      };
    }
    if (env.BOTGAME_CITY_INBOX !== undefined || env.BOTGAME_CITY_INBOX_HOUSE_LETTERS !== undefined) {
      raw.city.inbox = { ...(raw.city.inbox ?? {}) };
      if (env.BOTGAME_CITY_INBOX !== undefined) {
        raw.city.inbox.enabled = env.BOTGAME_CITY_INBOX === '1' || env.BOTGAME_CITY_INBOX === 'true';
      }
      if (env.BOTGAME_CITY_INBOX_HOUSE_LETTERS !== undefined) {
        raw.city.inbox.houseLetters =
          env.BOTGAME_CITY_INBOX_HOUSE_LETTERS === '1' || env.BOTGAME_CITY_INBOX_HOUSE_LETTERS === 'true';
      }
    }
    if (env.BOTGAME_CITY_JOBS !== undefined) {
      raw.city.jobs = {
        ...(raw.city.jobs ?? {}),
        enabled: env.BOTGAME_CITY_JOBS === '1' || env.BOTGAME_CITY_JOBS === 'true',
      };
    }
    if (env.BOTGAME_CITY_CRAFT !== undefined) {
      raw.city.craft = {
        ...(raw.city.craft ?? {}),
        enabled: env.BOTGAME_CITY_CRAFT === '1' || env.BOTGAME_CITY_CRAFT === 'true',
      };
    }
    if (env.BOTGAME_CITY_CONSIGNMENT !== undefined) {
      raw.city.consignment = {
        ...(raw.city.consignment ?? {}),
        enabled: env.BOTGAME_CITY_CONSIGNMENT === '1' || env.BOTGAME_CITY_CONSIGNMENT === 'true',
      };
    }
    if (env.BOTGAME_CITY_TRADE !== undefined) {
      raw.city.trade = {
        ...(raw.city.trade ?? {}),
        enabled: env.BOTGAME_CITY_TRADE === '1' || env.BOTGAME_CITY_TRADE === 'true',
      };
    }
    if (env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS !== undefined) {
      raw.city.expansion = {
        ...(raw.city.expansion ?? {}),
        catalogedWards:
          env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS === '1' ||
          env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS === 'true',
      };
    }
    if (env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A !== undefined) {
      raw.city.expansion = {
        ...(raw.city.expansion ?? {}),
        wave3StageA:
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A === '1' ||
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A === 'true',
      };
    }
    if (env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES !== undefined) {
      raw.city.expansion = {
        ...(raw.city.expansion ?? {}),
        wave3StageARoommates:
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES === '1' ||
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES === 'true',
      };
    }
    if (env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B !== undefined) {
      raw.city.expansion = {
        ...(raw.city.expansion ?? {}),
        wave3StageB:
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B === '1' ||
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B === 'true',
      };
    }
    if (env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B_ROOMMATES !== undefined) {
      raw.city.expansion = {
        ...(raw.city.expansion ?? {}),
        wave3StageBRoommates:
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B_ROOMMATES === '1' ||
          env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_B_ROOMMATES === 'true',
      };
    }
    if (env.BOTGAME_CITY_TRANSIT_MULTIMODAL !== undefined) {
      raw.city.transit = {
        ...(raw.city.transit ?? {}),
        multimodal:
          env.BOTGAME_CITY_TRANSIT_MULTIMODAL === '1' ||
          env.BOTGAME_CITY_TRANSIT_MULTIMODAL === 'true',
      };
    }
    if (env.BOTGAME_CITY_CALENDAR !== undefined) {
      raw.city.calendar = {
        ...(raw.city.calendar ?? {}),
        enabled: env.BOTGAME_CITY_CALENDAR === '1' || env.BOTGAME_CITY_CALENDAR === 'true',
      };
    }
    if (env.BOTGAME_CITY_APPOINTMENTS !== undefined) {
      raw.city.appointments = {
        ...(raw.city.appointments ?? {}),
        enabled: env.BOTGAME_CITY_APPOINTMENTS === '1' || env.BOTGAME_CITY_APPOINTMENTS === 'true',
      };
    }
    if (env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED !== undefined) {
      raw.city.finance = {
        ...(raw.city.finance ?? {}),
        houseEnabled:
          env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED === '1' || env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED === 'true',
      };
    }
  }
  if (env.BOTGAME_SCRIPTS_DIR !== undefined) raw.scriptsDir = env.BOTGAME_SCRIPTS_DIR || null;
  if (env.BOTGAME_ASSETS_DIR !== undefined) raw.assetsDir = env.BOTGAME_ASSETS_DIR || null;
  if (env.BOTGAME_DRIVE_FOLDER_ID && env.BOTGAME_DRIVE_CREDENTIALS) {
    raw.drive = { folderId: env.BOTGAME_DRIVE_FOLDER_ID, credentialsFile: env.BOTGAME_DRIVE_CREDENTIALS };
  }
  if (env.BOTGAME_AUTH_MODE || env.BOTGAME_ADMIN_KEY) {
    raw.auth = { ...(raw.auth ?? {}) };
    if (env.BOTGAME_AUTH_MODE) raw.auth.mode = env.BOTGAME_AUTH_MODE;
    if (env.BOTGAME_ADMIN_KEY) raw.auth.adminKeys = [...(raw.auth.adminKeys ?? []), env.BOTGAME_ADMIN_KEY];
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`配置无效：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；')}`);
  }
  const keys = new Set<string>();
  for (const k of [...parsed.data.auth.agents.map((a) => a.key), ...parsed.data.auth.adminKeys]) {
    if (keys.has(k)) throw new Error('配置无效：存在重复的密钥。');
    keys.add(k);
  }
  const mode = parsed.data.auth.mode ?? (parsed.data.auth.agents.length > 0 ? 'keys' : 'open');
  if (parsed.data.city.allowedAgents !== undefined && mode === 'open') {
    throw new Error('配置无效：city.allowedAgents 需要密钥模式。开放模式（auth.mode 为 open，或没有配置任何 auth.agents）下身份是调用方自己报的，名单形同虚设。请把 auth.mode 改成 keys 并配置 auth.agents，或者删掉 city.allowedAgents。');
  }
  const qq = new Set<string>();
  for (const m of parsed.data.city.house) {
    for (const id of m.qqIds) {
      if (qq.has(id)) throw new Error(`配置无效：city.house 里 QQ 身份 ${id} 出现了不止一次。`);
      qq.add(id);
    }
  }
  if (new Set(parsed.data.city.house.map((m) => m.actorId)).size !== parsed.data.city.house.length) throw new Error('配置无效：city.house 里有重复的 actorId。');
  if (parsed.data.city.invites.defaultDays > parsed.data.city.invites.maxDays) {
    throw new Error('配置无效：city.invites.defaultDays 不能大于 city.invites.maxDays。');
  }
  if (raw && typeof raw === 'object' && Object.prototype.hasOwnProperty.call(raw, 'town') && raw.town !== undefined) {
    log('配置里的 town 已不再使用，可以删掉');
  }
  return parsed.data;
}
