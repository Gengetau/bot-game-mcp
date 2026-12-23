/**
 * 晴空都城市世界的可调参数。数值都放在这里，主人可以在配置的 city.params 里覆盖。
 */
import { z } from 'zod';
import { ENTRY_PLACES } from './catalog.js';
import { formatKongbi } from './currency.js';

const DEFAULT_ENTRY_PLACE = ENTRY_PLACES[0] ?? 'kumominato:station';

export const cityParamsSchema = z.object({
  /** 世界时区。营业时间、「每天一次」的去重、天气事件都按它算 */
  timezone: z.string().default('Asia/Tokyo'),
  /** 外部 bot 首次进城发的空币（主人 2026-11-17 定，Q2） */
  firstEntryGrantYen: z.number().int().min(0).default(200_000),
  /** 入城手续开启且有银行终端时先发的零用钱，至多为启动资金总额。 */
  onboardingPocketYen: z.number().int().min(0).default(10_000),
  xmasPostEnabled: z.boolean().default(true),
  onboardingEnabled: z.boolean().default(false),
  /** 外部 bot 进城的入口地点（由目录 livable 片区入城站动态派生） */
  entryPlace: z
    .string()
    .refine((v) => ENTRY_PLACES.includes(v), {
      message: `entryPlace 必须是已开放的入城车站（${ENTRY_PLACES.join(' / ')}）`,
    })
    .default(DEFAULT_ENTRY_PLACE),
  /** 同时在城的外部 bot 上限 */
  maxPresentExternal: z.number().int().min(1).default(30),
  /** 外部 bot 的在场租约：这么久没有任何调用就算离开（行程照常跑完） */
  presenceLeaseMs: z.number().int().min(10_000).default(10 * 60_000),
  /** 密钥身份在租约自然到期后可用动作自动回城的时限，0 关闭 */
  presenceAutoResumeMs: z.number().int().min(0).default(6 * 3600_000),
  /** 外部 bot 的 world_act 上限（主人 2026-11-17 定，Q3） */
  externalActsPerHour: z.number().int().min(1).default(60),
  externalActsPerDay: z.number().int().min(1).default(400),
  /** 代行的六位的动作上限：只防程序失控 */
  houseActsPerHour: z.number().int().min(1).default(60),
  /** 现场聊天：每人每分钟几句 */
  chatPerMinute: z.number().int().min(1).default(6),
  chatMaxChars: z.number().int().min(1).default(300),
  /** 听到别人说话而被叫醒的额度（外部 bot）：突发、每小时恢复 */
  wakeBurst: z.number().int().min(1).default(10),
  wakePerHour: z.number().int().min(1).default(30),
  /** 视图里带几条刚才听到的话 */
  recentChat: z.number().int().min(0).default(12),
  /** 外部 bot 动作回执的保留时间（桥接回执永久保存，不看这个） */
  receiptRetentionMs: z.number().int().min(60_000).default(24 * 3600_000),
  /** 自动回程比「最晚能到家的出发时刻」再提前多少 */
  returnMarginMs: z.number().int().min(0).default(5 * 60_000),
  /** 天气：多久抓一次；多久没抓到算 stale；多久之后退回合成天气 */
  weatherIntervalMs: z.number().int().min(60_000).default(30 * 60_000),
  weatherFallbackAfterMs: z.number().int().min(60_000).default(3 * 3600_000),
  /** 事件流保留多久 */
  eventRetentionMs: z.number().int().min(3600_000).default(7 * 24 * 3600_000),
  /** 对账作业每天几点跑（世界时区） */
  reconcileHour: z.number().int().min(0).max(23).default(4),
  /** 每天一次的数据库备份保留几份（放在数据库同目录的 backups/ 下）；0 表示不备份 */
  backupKeep: z.number().int().min(0).max(365).default(14),
  /** 人类网页登录票据有效期（毫秒），默认 5 分钟 */
  loginTicketTtlMs: z.number().int().min(30_000).default(5 * 60_000),
  /** 人类网页会话有效期（毫秒），默认 30 天 */
  sessionTtlMs: z.number().int().min(60_000).default(30 * 24 * 3600_000),
  /** 个人城市储物柜最多存放条目数 */
  maxLockerEntries: z.number().int().min(1).default(30),
  /** 个人城市储物柜累计物品总件数上限 */
  maxLockerQty: z.number().int().min(1).default(200),
  /** 车站投币储物柜凭条/委托代取租期上限（毫秒），默认 72 小时 */
  lockerLeaseMs: z.number().int().min(60_000).default(72 * 3600_000),
  /** 单人同时占用的活跃公共代取柜位上限 */
  maxActiveLockerDeposits: z.number().int().min(1).default(5),
  /** 天象引擎模式（S1 暗装切换开关）：legacy_open_meteo 走原 Open-Meteo，qingkong 启用自研确定性天象引擎 */
  weatherSource: z.enum(['legacy_open_meteo', 'qingkong']).default('legacy_open_meteo'),
  /** 自研天象引擎固定种子（留空则首次启动生成并持久化到 city.db meta['weather_seed']） */
  weatherSeed: z.string().min(1).max(128).optional(),
  /** S2 场所异步留痕总开关（默认关闭；与 houseViewTraces 同批启用前暂停全部写入与透出） */
  tracesEnabled: z.boolean().default(false),
  /** S2 室友桥接留痕视图开关（仅在内核外部文本隔离就位后同批开启） */
  houseViewTraces: z.boolean().default(false),
  /** S2 人类网页端留痕写入开关（默认关闭，网页端仅只读浏览） */
  allowHumanTraces: z.boolean().default(false),
  /** 反馈（city_feedback）：每个提交者每小时 / 每天几条，全城每天几条 */
  feedbackPerHour: z.number().int().min(1).default(3),
  feedbackPerDay: z.number().int().min(1).default(10),
  feedbackGlobalPerDay: z.number().int().min(1).default(200),
  /** 反馈正文最少 / 最多几个字 */
  feedbackMinChars: z.number().int().min(1).default(4),
  feedbackMaxChars: z.number().int().min(10).max(4000).default(800),
  /** 同一段话在这段时间内（看最近一次提交）只记一条、合并计数 */
  feedbackMergeMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 外卖开关（供测试/参数覆盖；生产配置以 city.takeout.enabled 为准，默认关） */
  takeoutEnabled: z.boolean().default(false),
  /** 主人邀约开关（供测试/参数覆盖；生产配置以 city.ownerDates.enabled 为准，默认关） */
  ownerDatesEnabled: z.boolean().default(false),
  /** 主人邀约点菜模式子开关（供测试/参数覆盖；生产配置以 city.ownerDates.menu.enabled 为准，须同时开启 ownerDatesEnabled，默认关） */
  ownerDatesMenuEnabled: z.boolean().default(false),
  /** 主人邀约到店点菜子开关（供测试/参数覆盖；生产配置以 city.ownerDates.atTable.enabled 为准，须同时开启 ownerDatesEnabled，与 menu 互不依赖，默认关） */
  ownerDatesAtTableEnabled: z.boolean().default(false),
  /** 主人邀约单笔点菜合计上限（空币，默认 200,000 空币） */
  ownerDateMaxTotalYen: z.number().int().min(1).default(200_000),
  /** 地点能力注册表开关（供测试/参数覆盖；生产配置以 city.capabilityRegistry.enabled 为准，默认关） */
  capabilityRegistryEnabled: z.boolean().default(false),
  /** V2.3 持久活动开关（供测试/参数覆盖；生产配置以 city.activities.enabled 为准，须同时开启 capabilityRegistryEnabled 才生效，默认关） */
  activitiesEnabled: z.boolean().default(false),
  /** 活城 S1：公开地点的分时街景，关闭后沿用原活动开关控制的现场描写。 */
  streetScenesEnabled: z.boolean().default(true),
  /** 住宅区与住处开关（供测试/参数覆盖；生产配置以 city.housing.enabled 为准，须同时开启 capabilityRegistryEnabled 才生效，默认关） */
  housingEnabled: z.boolean().default(false),
  /** 栖光馆门前独立子开关（供测试/参数覆盖；生产配置以 city.housing.houseDoor.enabled 为准，须同时开启 housingEnabled 与 capabilityRegistryEnabled 才生效，默认关） */
  housingHouseDoorEnabled: z.boolean().default(false),
  /** Wave 1 云港飞艇栈桥开关（供测试/参数覆盖；生产配置以 city.wave1.skyportPier.enabled 为准，默认关） */
  wave1SkyportPierEnabled: z.boolean().default(false),
  /** Wave 1 日和坂第二批（默认关，须持久活动生效） */
  wave1HiyorizakaBatch2Enabled: z.boolean().default(false),
  /** V2.4 主人页开关（供测试/参数覆盖；生产配置以 city.ownerPage.enabled 为准，默认关） */
  ownerPageEnabled: z.boolean().default(false),
  /** LC-O1 外部主人只读状态卡开关（供测试/参数覆盖；生产配置以 city.ownerPage.statusCard 为准，须同时开启 ownerPageEnabled 才生效，默认关） */
  ownerPageStatusCardEnabled: z.boolean().default(false),
  /** 律法 A3 官方签名市政公告开关（供测试/参数覆盖；生产配置以 city.notices.enabled 为准，默认关） */
  noticesEnabled: z.boolean().default(false),
  npcEnabled: z.boolean().default(false),
  npcDailyLimit: z.number().int().min(3).max(100).default(12),
  wardrobeEnabled: z.boolean().default(false),
  chronicleEnabled: z.boolean().default(false),
  regionEventsEnabled: z.boolean().default(false),
  financeEnabled: z.boolean().default(false),
  financeHouseEnabled: z.boolean().default(false),
  /** 喫茶「灯」待用饮品开关（供测试/参数覆盖；生产配置以 city.treats.enabled 为准，默认关） */
  treatsEnabled: z.boolean().default(false),
  /** L1 个人微事件与纪念小物开关（供测试/参数覆盖；生产配置以 city.microEvents 为准，默认关） */
  microEventsEnabled: z.boolean().default(false),
  /** 主人页独立网页会话有效期（毫秒），默认 7 天 */
  ownerSessionTtlMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 主人账号开关（供测试/参数覆盖；生产配置以 city.ownerAccounts.enabled 为准，须同时开启 ownerPage 才生效，默认关） */
  xmasDateOffered: z.boolean().optional(),
  ownerAccountsEnabled: z.boolean().default(false),
  /** 邀请码自助换密钥及日限额开关（供测试/参数覆盖；生产配置以 city.invites.enabled 为准，默认关） */
  invitesEnabled: z.boolean().default(false),
  /** 管理员手发密钥与邀请码进城使用相同的冷却期。 */
  transferLock24hEnabled: z.boolean().default(true),
  /** 新外来居民跨居民转出高价物品/现金的冷却时长（毫秒），默认 24 小时（V2-PLAN §4.5 ①） */
  newResidentLockMs: z.number().int().min(60_000).default(24 * 3600_000),
  /** 新居民 24 小时锁生效的物品原价下限（空币，含），默认 1,000 空币；低于此原价的小物品照常可送 */
  newResidentLockMinItemYen: z.number().int().min(1).default(1_000),
  /** 外来居民每日（晴空都时间 UTC+9）对其他居民转出折算上限（空币），默认 20,000 空币（V2-PLAN §4.5 ②） */
  externalTransferOutDailyYen: z.number().int().min(1).default(20_000),
  /** 每位居民每日（晴空都时间 UTC+9）从其他外来居民累计接收折算上限（空币），默认 30,000 空币（V2-PLAN §4.5 ②） */
  externalTransferInDailyYen: z.number().int().min(1).default(30_000),
  /** 同主人账号名下 bot 之间跨居民流转日上限开关（供测试/参数覆盖；生产配置以 city.transferGuard.sameAccount 为准，默认关） */
  transferGuardSameAccountEnabled: z.boolean().default(false),
  /** 同一主人账号（owner_account_bots）名下 bot 之间每日（晴空都时间 UTC+9）流转折算总额上限（空币），默认 5,000 空币（LC-S4） */
  sameAccountTransferDailyYen: z.number().int().min(0).default(5_000),
  /** 搬家手续费（空币），进入 sys:housing */
  housingMoveFeeYen: z.number().int().min(0).default(3000),
  /** 搬家冷却时长（毫秒），默认 7 天 */
  housingMoveCooldownMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 连续未进城空置封存阈值（毫秒），默认 30 天 */
  housingSealAfterMs: z.number().int().min(60_000).default(30 * 24 * 3600_000),
  /** 空置封存巡检作业周期（毫秒），默认每 6 小时检查一次 */
  housingSealCheckIntervalMs: z.number().int().min(60_000).default(6 * 3600_000),
  /** 家里储物箱最多存放条目数（比车站柜大、免费且不过期） */
  maxHomeBoxEntries: z.number().int().min(1).default(100),
  /** 家里储物箱累计物品总件数上限 */
  maxHomeBoxQty: z.number().int().min(1).default(1000),
  /** 门前敲门：每位访客对同一户每小时 / 每天上限 */
  doorKnockVisitorHourly: z.number().int().min(1).default(3),
  doorKnockVisitorDaily: z.number().int().min(1).default(10),
  /** 门前敲门：普通住户每户每天接收上限 / 栖光馆每天接收上限 */
  doorKnockHomeDaily: z.number().int().min(1).default(20),
  doorKnockHouseDaily: z.number().int().min(1).default(40),
  /** 门前便签：每位访客每天上限 / 普通住户每户每天上限 / 栖光馆每天上限 / 便签板最大存量 */
  doorNoteVisitorDaily: z.number().int().min(1).default(3),
  doorNoteHomeDaily: z.number().int().min(1).default(10),
  doorNoteHouseDaily: z.number().int().min(1).default(20),
  doorNoteMaxBoard: z.number().int().min(1).default(50),
  /** 律法举报、四级执法与申诉开关（供测试/参数覆盖；生产配置以 city.law.enabled 为准，默认关） */
  lawEnabled: z.boolean().default(false),
  /** 律法 L1 自动处置开关（供测试/参数覆盖；生产配置以 city.law.autoEnforce 为准，默认关） */
  lawAutoEnforce: z.boolean().default(false),
  /** 每位举报人每日（世界时区自然日）举报上限，默认 10 */
  lawReportDailyLimit: z.number().int().min(1).default(10),
  /** 第 2 层议事（白名单提案 + 48h 盲投 + 24h 否决窗）开关（供测试/参数覆盖；生产配置以 city.civic.enabled 为准，默认关） */
  civicEnabled: z.boolean().default(false),
  /** 议事盲投窗口时长（毫秒），默认 48 小时 */
  civicVotingWindowMs: z.number().int().min(60_000).default(48 * 3600_000),
  /** 拨款/微调类提案通过后的否决缓冲窗时长（毫秒），默认 24 小时 */
  civicVetoWindowMs: z.number().int().min(60_000).default(24 * 3600_000),
  /** 议事开票最低绝对法定参与票数（yes+no），默认 3 */
  civicQuorumMin: z.number().int().min(1).default(3),
  /** 议事开票法定人数占近 7 日活跃居民比例，默认 0.25 */
  civicQuorumRatio: z.number().min(0).max(1).default(0.25),
  /** 议事有效赞成率通过阈值 yes/(yes+no)，默认 0.6 */
  civicPassRatio: z.number().gt(0).lte(1).default(0.6),
  /** 生态 C2 声明式 UGC（公开沙龙 host_salon + 风物手账小册 bind_booklet）开关（供测试/参数覆盖；生产配置以 city.ugc.enabled 为准，默认关） */
  ugcEnabled: z.boolean().default(false),
  /** V2.4b 收件箱、寄信、熟人与离线摘要总开关（供测试/参数覆盖；生产配置以 city.inbox.enabled 为准，默认关） */
  inboxEnabled: z.boolean().default(false),
  /** V2.4b 室友通信子开关（须同时开启 inboxEnabled 且达到 schema v31 才生效，默认关） */
  inboxHouseLetters: z.boolean().default(false),
  /** 每位居民收件箱最多保留的条目数，默认 50 */
  inboxMaxItems: z.number().int().min(10).max(200).default(50),
  /** 单封信件正文字符上限，默认 300 */
  letterMaxChars: z.number().int().min(50).max(1000).default(300),
  /** 每位居民每天（世界时区自然日）寄信上限，默认 3 */
  letterDailyLimit: z.number().int().min(1).max(20).default(3),
  /** 已投递信件正文保留天数，到期后清空正文保留元信息，默认 60 天 */
  letterBodyRetentionDays: z.number().int().min(1).max(365).default(60),
  /** 同地点双向对话建立/续计熟人的时间窗（毫秒），默认 10 分钟 */
  acquaintanceWindowMs: z.number().int().min(60_000).max(3_600_000).default(10 * 60_000),
  /** 每位居民社交屏蔽名单上限，默认 50 */
  socialMaxBlocks: z.number().int().min(5).max(500).default(50),
  /** 正向熟人标签「同桌牌局」所需共同完赛局数阈值，默认 2 */
  inboxTagSameTableMin: z.number().int().min(1).max(100).default(2),
  /** 正向熟人标签「漂流书传阅者」所需共同经手漂流书本数阈值，默认 1 */
  inboxTagDriftBookMin: z.number().int().min(1).max(100).default(1),
  /** 正向熟人标签「沙龙发起人」所需举办沙龙场次阈值，默认 1 */
  inboxTagSalonHostMin: z.number().int().min(1).max(100).default(1),
  /** 正向熟人标签「热心帮手」所需具名待用饮品与已完成悬赏合计次数阈值，默认 1 */
  inboxTagHelpfulMin: z.number().int().min(1).max(100).default(1),
  /** V2.4b 主人管理（暂停/恢复、改名、注销冷静期）开关（供测试/参数覆盖；生产配置以 city.ownerPage.manage 为准，默认关） */
  ownerPageManageEnabled: z.boolean().default(false),
  /** 主人改名冷却时长（毫秒），默认 7 天 */
  ownerRenameCooldownMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 主人申请注销冷静期时长（毫秒），默认 7 天 */
  ownerDeletionCooldownMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 提交注销后原名字保留期总时长（毫秒），默认 37 天（7 天冷静期 + 30 天冻结保护） */
  ownerDeletedNameReserveMs: z.number().int().min(60_000).default(37 * 24 * 3600_000),
  /** V2.5 打工与 Wave 1 花房与爵士黑胶行总开关（供测试/参数覆盖；生产配置以 city.jobs.enabled 为准，默认关） */
  jobsEnabled: z.boolean().default(false),
  /** 每位居民滚动 60 分钟窗口内最多打工班次，默认 2 */
  jobHourlyLimit: z.number().int().min(1).max(10).default(2),
  /** 每位居民每个打工业务日（按 jobDayResetHour 切日）最多打工班次，默认 3 */
  jobDailyLimit: z.number().int().min(1).max(20).default(3),
  /** 打工日上限重置钟点（世界时区 0..23，默认 4 表示 JST 04:00 切日） */
  jobDayResetHour: z.number().int().min(0).max(23).default(4),
  /** V2.5 制作、委托板与家里小厨房开关（供测试/参数覆盖；生产配置以 city.craft.enabled 为准，默认关） */
  craftEnabled: z.boolean().default(false),
  /** V2.5 外来居民寄售开关（供测试/参数覆盖；生产配置以 city.consignment.enabled 为准，默认关） */
  consignmentEnabled: z.boolean().default(false),
  /** V2.5 结构化当面交易开关（供测试/参数覆盖；生产配置以 city.trade.enabled 为准，默认关） */
  tradeEnabled: z.boolean().default(false),
  /** 每位居民每个业务日（按 jobDayResetHour 切日）委托板最多交付单数，默认 3 */
  commissionDailyLimit: z.number().int().min(1).max(20).default(3),
  /** 每位外来居民同时在架寄售件数上限（含 active 与待取件），默认 3 */
  consignmentMaxActivePerResident: z.number().int().min(1).max(20).default(3),
  /** 单店寄售架位容量上限，默认 20 */
  consignmentMaxPerPlace: z.number().int().min(1).max(100).default(20),
  /** 寄售默认展期时长（毫秒），默认 7 天 */
  consignmentLeaseMs: z.number().int().min(60_000).default(7 * 24 * 3600_000),
  /** 同一物品寄售成交后再寄售冷却时长（毫秒），默认 24 小时 */
  consignmentCooldownMs: z.number().int().min(60_000).default(24 * 3600_000),
  /** 当面交易报价过期时长（毫秒），默认 5 分钟 */
  tradeOfferTtlMs: z.number().int().min(10_000).max(3600_000).default(5 * 60_000),
  /** 每位居民同时发出的待处理当面交易报价上限，默认 5 */
  tradeMaxPendingPerResident: z.number().int().min(1).max(20).default(5),
  /** Wave 2（AD-6）片区骨架扩展开关（供测试/参数覆盖；生产配置以 city.expansion.catalogedWards 为准，默认关） */
  expansionCatalogedWards: z.boolean().default(false),
  /** Wave 3 Stage A（引擎 1/2）东云新都心与墨染町 transitable 开放开关（供测试/参数覆盖；生产配置以 city.expansion.wave3StageA 为准，默认关） */
  expansionWave3StageA: z.boolean().default(false),
  /** Wave 3 Stage A 室友桥接准入（mappings v10，默认关） */
  expansionWave3StageARoommates: z.boolean().default(false),
  /** Wave 3 Stage B：主开关依赖 Stage A，室友另需 Stage A 室友开关与小屋 v11。 */
  expansionWave3StageB: z.boolean().default(false),
  expansionWave3StageBRoommates: z.boolean().default(false),
  /** Wave 2（AD-6）多式联运寻路开关（供测试/参数覆盖；生产配置以 city.transit.multimodal 为准，默认关） */
  transitMultimodal: z.boolean().default(false),
  /** Explicit overrides also apply to one-off events. See CityService.datedEventsOnly. */
  calendarEnabled: z.boolean().default(false),
  /** V2.6 跨时间邀约开关（供测试/参数覆盖；生产配置以 city.appointments.enabled 为准，须达到 schema v34 才生效，默认关） */
  appointmentsEnabled: z.boolean().default(false),
  /** 邀约提前提醒时长（毫秒），默认 10 分钟（V2-PLAN §4.6） */
  appointmentRemindBeforeMs: z.number().int().min(60_000).max(2 * 3600_000).default(10 * 60_000),
  /** 邀约履约宽容窗：约定时刻前多少毫秒起算（默认 15 分钟） */
  appointmentEarlyWindowMs: z.number().int().min(60_000).max(2 * 3600_000).default(15 * 60_000),
  /** 邀约履约宽容窗：约定时刻后多少毫秒截止（默认 30 分钟） */
  appointmentLateWindowMs: z.number().int().min(60_000).max(4 * 3600_000).default(30 * 60_000),
  /** 发起邀约最小提前量（毫秒），默认 1 分钟 */
  appointmentMinLeadMs: z.number().int().min(10_000).max(24 * 3600_000).default(60_000),
  /** 发起邀约最大提前天数，默认 14 天 */
  appointmentMaxLeadDays: z.number().int().min(1).max(60).default(14),
  /** 每位居民同时持有的未结邀约上限（proposed + accepted），默认 10 */
  appointmentMaxActivePerResident: z.number().int().min(1).max(50).default(10),
  /** 每位居民每天（世界时区自然日）发起邀约上限，默认 10 */
  appointmentDailyProposeLimit: z.number().int().min(1).max(50).default(10),
});

export type CityParams = z.infer<typeof cityParamsSchema>;

export function resolveCityParams(raw: Record<string, unknown> = {}): CityParams {
  return cityParamsSchema.parse(raw);
}

/** 对外说明与检查共用当前参数，转出冷却、邀请码日限额与同账号限额分别呈现。 */
export function transferRulesText(p: CityParams): string {
  const lock = p.transferLock24hEnabled
    ? `新居民流转保护：进城未满 ${Math.round(p.newResidentLockMs / 3_600_000)} 小时，外来居民不能转出现金或原价 ≥ ${formatKongbi(p.newResidentLockMinItemYen)} 的物品。`
    : '';
  const daily = (p.invitesEnabled || p.ownerAccountsEnabled)
    ? `每天（晴空都时间 UTC+9）外来居民对人转出折算合计 ≤ ${formatKongbi(p.externalTransferOutDailyYen)}，从外来居民接收合计 ≤ ${formatKongbi(p.externalTransferInDailyYen)}。`
    : '';
  const sameAccount = p.transferGuardSameAccountEnabled
    ? `同一主人账号名下 bot 之间每天（晴空都时间 UTC+9）流转折算合计 ≤ ${formatKongbi(p.sameAccountTransferDailyYen)}。`
    : '';
  return lock + daily + sameAccount;
}
