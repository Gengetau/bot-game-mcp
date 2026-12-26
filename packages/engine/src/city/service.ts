/**
 * CityService：晴空都城市世界的内核（事务、事件流、定时作业、启动恢复）。
 *
 * 单写入进程 SQLite 事务纪律（无坐标、无导航租约）：
 *  - 所有写入都在 commit() 的同一个 SQLite 事务里：状态、账本、物品、事件、回执、outbox、定时作业一起提交或一起回滚。
 *    处理过程同步，不等模型、不等网络（天气抓取在事务外面做，抓到了再提交）。
 *  - 订阅者（world_wait、桥接的 wait）只在提交之后被唤醒。
 *  - 时间用 now()，随机用 rng；不用 Date.now() 和 Math.random()。
 *  - 机械步骤（走路、乘车、到点回家）是持久作业：没有人在线也照常到期处理，重启后按 due_at 补跑。
 */
import { projectModeratedEvent } from './moderation.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import type { CityOwnerAccountsConfig } from '../config.js';
import { DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES } from '../config.js';
import { CryptoRng, type Rng } from '../core/rng.js';
import { parseJson, type Row, type SqliteDb } from '../core/sqlite.js';
import { businessDate, formatIsoWithOffset, formatUtcOffset, localParts } from '../core/time.js';
import {
  CITY_WORLD_ID,
  CITY_WORLD_NAME,
  validateCatalog,
  type CatalogScopeOpts,
  type CatalogTimeContext,
  type PublicPlaceFilterOpts,
  type ResidentialDistrictId,
} from './catalog.js';
import { openCityDb } from './db.js';
import { CityError } from './errors.js';
import { MAPPINGS, MAPPINGS_V10, MAPPINGS_V11, mappingsForBridge, type Mappings } from './mappings.js';
import { resolveCityParams, type CityParams } from './params.js';
import type { WeatherFetcher } from './weather.js';

/** 主人邀约桥接主体的 provider 标识：该主体只在受控包间约会期间短时出现，公开视图与场所列表一律屏蔽。 */
export const OWNER_PROVIDER = 'owner-bridge';

const PRIVATE_ROOM_PLACE_RE = /:room-\d+$/;

/** 小屋的一位室友（身份映射，规格 2.1）。QQ 号之类的私密配置只在服务器的配置文件里，不进仓库。 */
export interface HouseMemberConfig {
  /** 内核里的 actor_id：nia / claire / alicia / grok / xingli / whale */
  actorId: string;
  /** 城里的显示名 */
  name: string;
  /** 公开的一句话简介 */
  bio?: string;
  /** 她在 QQ 侧的 bot 密钥对应的身份 id：这些身份在城市世界里只能看、不能进城（ENTRY_VIA_HOME_ONLY） */
  qqIds?: string[];
}

export interface CityHousingConfig {
  enabled?: boolean;
  openDistricts?: readonly ResidentialDistrictId[];
  autoExpandThreshold?: number;
  openHighTierDistricts?: readonly ResidentialDistrictId[];
  houseDoor?: { enabled?: boolean };
}

interface OwnerHomeOptions {
  view?: boolean | undefined;
  layout?: boolean | undefined;
  watch?: boolean | undefined;
  outfit?: boolean | undefined;
  appearance?: boolean | undefined;
  mail?: boolean | undefined;
}

export interface CityOptions {
  /** 数据库文件；':memory:' 只用于测试 */
  dbPath: string;
  params?: Record<string, unknown>;
  now?: () => number;
  rng?: Rng;
  log?: (msg: string) => void;
  /** 小屋的室友名单。不给就没有桥接身份 */
  house?: HouseMemberConfig[];
  /** 天气抓取函数；null = 不抓（一直用退路天气）。缺省是 open-meteo */
  fetchWeather?: WeatherFetcher | null;
  /** 人类网页端公网地址（如 https://example.com/city/play/），用于拼接登录票据链接 */
  publicUrl?: string | null;
  /** 是否开启本机试玩登录（仅隔离测试环境开启） */
  devLogin?: boolean;
  /** 外卖功能开关（V2.0c，来自配置 city.takeout.enabled；未设时回退 params.takeoutEnabled，默认关） */
  takeout?: { enabled?: boolean };
  /** 主人邀约功能开关（V2.0d / V2.0e / V2.0f，来自配置 city.ownerDates；未设时回退 params，默认关） */
  ownerDates?: { enabled?: boolean; menu?: { enabled?: boolean }; atTable?: { enabled?: boolean } };
  xmasDate?: boolean;
  /** 地点能力注册表开关（V2.1，来自配置 city.capabilityRegistry.enabled；未设时回退 params.capabilityRegistryEnabled，默认关） */
  capabilityRegistry?: { enabled?: boolean };
  venue?: { automaton?: boolean };
  buffs?: boolean;
  /** L1 个人微事件与纪念小物开关（来自配置 city.microEvents；未设时回退 params.microEventsEnabled，默认关） */
  microEvents?: boolean;
  clearClosedPlaces?: boolean;
  iceSculpture?: boolean;
  regionEvents?: { enabled?: boolean; maxConcurrent?: number };
  /** V2.3 持久活动开关（来自配置 city.activities.enabled；须同时开启 capabilityRegistry 才生效，默认关） */
  activities?: { enabled?: boolean };
  /** 住宅区与住处开关及分批开放配置（V2.2，来自配置 city.housing；须同时开启 capabilityRegistry 才生效，默认关） */
  housing?: CityHousingConfig;
  /** Wave 1 纯目录扩展地点开关（来自配置 city.wave1；默认全关） */
  wave1?: { skyportPier?: { enabled?: boolean }; hiyorizakaBatch2?: { enabled?: boolean } };
  /** V2.4 主人页、LC-O1 状态卡与 V2.4b 主人管理开关（来自配置 city.ownerPage；须同时达到对应 schema 版本才生效，默认关） */
  ownerPage?: {
    enabled?: boolean;
    statusCard?: boolean;
    manage?: boolean;
    home?: OwnerHomeOptions | undefined;
    scenesDir?: string | null | undefined;
    scenesBaseUrl?: string | null | undefined;
  };
  /** 主人账号开关与限流策略（来自配置 city.ownerAccounts；须同时开启 ownerPage 且达到 schema v15 才生效，默认关） */
  ownerAccounts?: Partial<CityOwnerAccountsConfig>;
  /** 编年史开关，默认关；日程在重新开启后从上次进度补跑。 */
  wardrobe?: { enabled?: boolean };
  onboarding?: { enabled?: boolean };
  chronicle?: { enabled?: boolean };
  npc?: { enabled?: boolean; dailyLimit?: number };
  /** 金融及室友准入独立开关，生产发布前室友开关必须保持关闭。 */
  finance?: { enabled?: boolean; houseEnabled?: boolean };
  /** 喫茶「灯」待用饮品开关（来自配置 city.treats；须同时达到 schema v27 才生效，默认关） */
  treats?: { enabled?: boolean };
  /** 律法 A3 官方签名市政公告开关（来自配置 city.notices.enabled；须同时达到 schema v17 才生效，默认关） */
  notices?: { enabled?: boolean };
  /** 外来者邀请码自助换密钥与流转日限额开关（来自配置 city.invites.enabled；未设时回退 params.invitesEnabled，默认关） */
  invites?: { enabled?: boolean };
  /** 跨居民流转防套利补强开关（LC-S4，来自配置 city.transferGuard；未设时回退 params.transferGuardSameAccountEnabled，默认关） */
  transferGuard?: { sameAccount?: boolean };
  /** 律法举报、四级执法与 L1 自动处置开关（来自配置 city.law；默认关） */
  law?: { enabled?: boolean; autoEnforce?: boolean };
  /** 第 2 层社区议事开关（来自配置 city.civic.enabled；须同时达到 schema v24 才生效，默认关） */
  civic?: { enabled?: boolean };
  /** 生态 C2 声明式 UGC（公开沙龙 + 风物手账小册）开关（来自配置 city.ugc.enabled；须同时达到 schema v30 才生效，默认关） */
  ugc?: { enabled?: boolean };
  /** V2.4b 收件箱、寄信、熟人与离线摘要开关（来自配置 city.inbox；须同时达到 schema v31 才生效，默认关） */
  inbox?: { enabled?: boolean; houseLetters?: boolean };
  /** V2.5 打工与 Wave 1 花房与爵士黑胶行开关（来自配置 city.jobs；默认关） */
  jobs?: { enabled?: boolean };
  /** V2.5 制作、委托板与家里小厨房开关（来自配置 city.craft；须达到 schema v33 才生效，默认关） */
  craft?: { enabled?: boolean };
  /** V2.5 外来居民寄售开关（来自配置 city.consignment；须达到 schema v33 才生效，默认关） */
  consignment?: { enabled?: boolean };
  /** V2.5 结构化当面交易开关（来自配置 city.trade；须达到 schema v33 才生效，默认关） */
  trade?: { enabled?: boolean };
  /** Wave 2（AD-6）片区骨架扩展与 Wave 3 分阶段开关（来自配置 city.expansion；未设时回退 params，均默认关） */
  expansion?: {
    catalogedWards?: boolean;
    wave3StageA?: boolean;
    wave3StageARoommates?: boolean;
    wave3StageB?: boolean;
    wave3StageBRoommates?: boolean;
  };
  /** Wave 2（AD-6）多式联运寻路开关（来自配置 city.transit；未设时回退 params.transitMultimodal，默认关） */
  transit?: { multimodal?: boolean };
  /** Unset exposes one-off events only, true also enables recurring events. */
  calendar?: { enabled?: boolean | undefined };
  /** V2.6 跨时间结构化邀约开关（来自配置 city.appointments；须达到 schema v34 才生效，默认关） */
  appointments?: { enabled?: boolean };
}

/** 邀请码奖励钩子上下文（可扩展非货币奖励，默认发「引路人」徽章，严禁动账本/货币）。 */
export interface OwnerReferralRewardContext {
  city: CityService;
  referralId: string;
  referrerAccountId: string;
  refereeAccountId: string;
  now: number;
}

export interface CityResident {
  status: 'active' | 'muted' | 'suspended' | 'banned';
  muted_until: number | null;
  violation_points?: number;
  resident_id: string;
  principal_id: string;
  name: string;
  bio: string;
  origin: 'external' | 'house' | 'human';
  place_id: string | null;
  trip_id: string | null;
  in_city: number;
  present_until: number;
  control_epoch: number;
  controller_id: string | null;
  revision: number;
  created_at: number;
  last_seen_at: number;
  owner_paused_at?: number | null;
  renamed_at?: number | null;
  lifecycle_status?: 'active' | 'pending_deletion' | 'deleted';
  deletion_requested_at?: number | null;
  deletion_scheduled_at?: number | null;
  deleted_at?: number | null;
  name_release_at?: number | null;
}

export interface CityJobRow {
  job_id: number;
  dedupe_key: string;
  due_at: number;
  kind: string;
  payload: string;
  attempts: number;
}
export type CityJobHandler = (payload: Record<string, any>, job: CityJobRow, now: number) => void;

/** 同一时刻先处理到站、活动结算，再处理回程与离场。数字小的先执行。 */
export const CITY_JOB_PRIORITY: Record<string, number> = {
  trip_leg: 1,
  activity_finish: 1,
  venue_auction_settle: 1,
  visit_return: 2,
  takeout_deliver: 2,
  owner_resv_expire: 2,
  owner_date_check: 2,
  owner_date_settle: 2,
  owner_gift_deliver: 2,
  deletion_finalize: 2,
  presence_expire: 3,
  offer_expire: 3,
  appointment_window_open: 3,
  appointment_remind: 3,
  appointment_expire: 3,
  appointment_settle: 3,
  locker_expire: 4,
  venue_table_tick: 4,
  venue_auction_daily: 4,
  calendar_tick: 4,
  letter_deliver: 5,
  consign_expire: 5,
  salon_start: 6,
  salon_finish: 6,
  home_seal_check: 8,
  reconcile_daily: 9,
  bank_term_mature: 7,
  bank_loan_due: 7,
  escrow_bounty_expire: 7,
  treat_expire: 7,
  micro_expire: 7,
  chronicle_daily: 7,
  chronicle_weekly: 7,
  dyn_tick: 7,
  dyn_phase: 7,
  civic_tally: 7,
  civic_execute: 7,
  prune: 9,
};

export interface CityStreamEvent {
  id: string;
  type: string;
  at: number;
  data: Record<string, unknown>;
}
export interface CityStreamRead {
  events: CityStreamEvent[];
  cursor: string;
  resync: boolean;
  more: boolean;
}

const ID_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const MAX_JOB_ATTEMPTS = 5;
/** 这几类作业搁置了就有人永远停在路上、活动悬空、回不了家、外卖悬空或主人邀约/礼物无法结算：失败到上限后不标 failed，改成退避着一直重试（对账会报 stuck_jobs） */
const MUST_COMPLETE_JOBS = new Set([
  'trip_leg',
  'activity_finish',
  'dyn_tick',
  'dyn_phase',
  'visit_return',
  'takeout_deliver',
  'owner_resv_expire',
  'owner_date_check',
  'owner_date_settle',
  'owner_gift_deliver',
  'bank_term_mature',
  'bank_loan_due',
  'escrow_bounty_expire',
  'treat_expire',
  'micro_expire',
  'chronicle_daily',
  'chronicle_weekly',
  'civic_tally',
  'civic_execute',
  'salon_start',
  'salon_finish',
  'letter_deliver',
  'deletion_finalize',
  'consign_expire',
  'offer_expire',
  'venue_auction_settle',
  'calendar_tick',
  'appointment_window_open',
  'appointment_remind',
  'appointment_expire',
  'appointment_settle',
]);
const JOB_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

export class CityService {
  readonly db: SqliteDb;
  readonly worldId = CITY_WORLD_ID;
  readonly worldName = CITY_WORLD_NAME;
  readonly params: CityParams;
  readonly now: () => number;
  readonly rng: Rng;
  readonly log: (msg: string) => void;
  readonly house: readonly HouseMemberConfig[];
  readonly fetchWeather: WeatherFetcher | null | undefined;
  readonly publicUrl: string | null;
  readonly devLogin: boolean;
  readonly takeoutEnabled: boolean;
  ownerDatesEnabled: boolean;
  ownerDatesMenuEnabled: boolean;
  readonly ownerDatesMenuSchemaReady: boolean;
  ownerDatesAtTableEnabled: boolean;
  readonly ownerDatesAtTableSchemaReady: boolean;
  readonly xmasDate: boolean;
  readonly capabilityRegistryEnabled: boolean;
  readonly venueAutomatonEnabled: boolean;
  readonly buffsEnabled: boolean;
  readonly regionEventsEffective: boolean;
  readonly regionEventsSchemaReady: boolean;
  readonly regionEventsMaxConcurrent: number;
  readonly activitiesEnabled: boolean;
  readonly activitiesSchemaReady: boolean;
  readonly housingEnabled: boolean;
  readonly housingHouseDoorEnabled: boolean;
  readonly housingSchemaReady: boolean;
  readonly housingOpenDistricts: readonly ResidentialDistrictId[];
  readonly housingAutoExpandThreshold: number;
  readonly housingOpenHighTierDistricts: readonly ResidentialDistrictId[];
  readonly wave1SkyportPierEnabled: boolean;
  readonly wave1HiyorizakaBatch2Enabled: boolean;
  readonly ownerPageEnabled: boolean;
  readonly ownerPageStatusCardEnabled: boolean;
  readonly ownerPageManageEnabled: boolean;
  readonly ownerHome: Readonly<OwnerHomeOptions>;
  readonly ownerPageScenesDir: string | null;
  readonly ownerPageScenesBaseUrl: string | null;
  readonly ownerPageSchemaReady: boolean;
  readonly ownerManageSchemaReady: boolean;
  readonly ownerAccountsEnabled: boolean;
  readonly ownerAccountsSchemaReady: boolean;
  readonly ownerAccountsConfig: CityOwnerAccountsConfig;
  readonly npcEffective: boolean;
  readonly npcDailyLimit: number;
  readonly wardrobeEffective: boolean;
  readonly onboardingEffective: boolean;
  readonly chronicleEffective: boolean;
  readonly financeSchemaReady: boolean;
  readonly financeEffective: boolean;
  readonly financeCreditSchemaReady: boolean;
  readonly financeCreditEffective: boolean;
  readonly financeHouseEnabled: boolean;
  readonly treatsSchemaReady: boolean;
  readonly treatsEffective: boolean;
  readonly microSchemaReady: boolean;
  readonly clearClosedPlaces: boolean;
  readonly iceSculptureEnabled: boolean;
  readonly microEffective: boolean;
  readonly noticesEnabled: boolean;
  readonly noticesSchemaReady: boolean;
  readonly moderationSchemaReady: boolean;
  readonly invitesEnabled: boolean;
  readonly transferGuardSameAccountEnabled: boolean;
  readonly lawEnabled: boolean;
  readonly lawAutoEnforceEnabled: boolean;
  readonly lawSchemaReady: boolean;
  readonly walletMigrationSchemaReady: boolean;
  readonly civicEnabled: boolean;
  readonly civicSchemaReady: boolean;
  readonly ugcEnabled: boolean;
  readonly ugcSchemaReady: boolean;
  readonly inboxEnabled: boolean;
  readonly inboxHouseLettersEnabled: boolean;
  readonly inboxSchemaReady: boolean;
  readonly jobsEnabled: boolean;
  readonly craftEnabled: boolean;
  readonly consignmentEnabled: boolean;
  readonly tradeEnabled: boolean;
  readonly economyV25SchemaReady: boolean;
  readonly expansionCatalogedWardsEnabled: boolean;
  readonly expansionWave3StageAEnabled: boolean;
  readonly expansionWave3StageARoommatesEnabled: boolean;
  readonly expansionWave3StageBEnabled: boolean;
  readonly expansionWave3StageBRoommatesEnabled: boolean;
  readonly transitMultimodalEnabled: boolean;
  readonly calendarEnabled: boolean;
  readonly datedEventsOnly: boolean;
  // Populated once by installCalendar, including the preceding business day for announcements.
  readonly calendarWindows: { from: number; until: number }[] = [];
  readonly appointmentsEnabled: boolean;
  readonly calendarSchemaReady: boolean;
  readonly appointmentsSchemaReady: boolean;
  readonly enforcementSchemaReady: boolean;
  /** 可选：由 installCalendar 注入的按时刻读取日历临时商品回调，避免 service ↔ calendar 循环依赖 */
  calendarTempGoodsProvider?: (at: number, viewer?: Pick<CityResident, 'origin'>) => ReadonlyMap<string, readonly import('./catalog.js').Good[]>;
  status: 'recovering' | 'running' | 'degraded' | 'closed' = 'recovering';

  /** V2.0e 主人邀约点菜模式生效态：须同时开启 city.ownerDates.enabled 与 city.ownerDates.menu.enabled，且库已迁移到 schema v11。 */
  get ownerDatesMenuEffective(): boolean {
    return this.ownerDatesEnabled && this.ownerDatesMenuEnabled && this.ownerDatesMenuSchemaReady;
  }

  /** V2.0f 主人邀约到店点菜生效态：须同时开启 city.ownerDates.enabled 与 city.ownerDates.atTable.enabled，且库已迁移到 schema v12；与 menu 子开关互不依赖。 */
  get ownerDatesAtTableEffective(): boolean {
    return this.ownerDatesEnabled && this.ownerDatesAtTableEnabled && this.ownerDatesAtTableSchemaReady;
  }

  /** V2.3 持久活动总生效态：须同时打开 city.activities.enabled 与 city.capabilityRegistry.enabled，且库已迁移到 schema v13 才生效。 */
  get activitiesEffective(): boolean {
    return this.activitiesEnabled && this.capabilityRegistryEnabled && this.activitiesSchemaReady;
  }

  /** V2.2 住宅区总生效态：须同时打开 city.housing.enabled 与 city.capabilityRegistry.enabled，且库已迁移到 schema v10 才生效。 */
  get housingEffective(): boolean {
    return this.housingEnabled && this.capabilityRegistryEnabled && this.housingSchemaReady;
  }

  /** V2.2 栖光馆门前生效态：须同时开启住宅区总开关与 city.housing.houseDoor.enabled 子开关。 */
  get houseDoorEffective(): boolean {
    return this.housingEffective && this.housingHouseDoorEnabled;
  }

  /** Wave 1 云港飞艇栈桥生效态（纯目录数据，不依赖额外 schema 迁移；默认关）。 */
  get wave1SkyportPierEffective(): boolean {
    return this.wave1SkyportPierEnabled;
  }

  /** 第二批仅在两处地点的持久活动均可用时开放。 */
  get wave1HiyorizakaBatch2Effective(): boolean {
    return this.wave1HiyorizakaBatch2Enabled && this.activitiesEffective;
  }

  /** V2.4 主人页生效态：须打开 city.ownerPage.enabled 且数据库达到 schema v14 才生效。 */
  get ownerPageEffective(): boolean {
    return this.ownerPageEnabled && this.ownerPageSchemaReady;
  }

  /** LC-O1 外部主人状态卡生效态：须同时开启 ownerPageEffective 与 city.ownerPage.statusCard 才生效。 */
  get ownerPageStatusCardEffective(): boolean {
    return this.ownerPageEffective && this.ownerPageStatusCardEnabled;
  }

  /** V2.4b 主人管理（暂停/恢复、改名、注销冷静期）生效态：须同时开启 ownerPageEffective、city.ownerPage.manage 且数据库达到 schema v32 才生效。 */
  get ownerPageManageEffective(): boolean {
    return this.ownerPageEffective && this.ownerPageManageEnabled && this.ownerManageSchemaReady;
  }

  /** 主人账号生效态：须同时开启 ownerPage、city.ownerAccounts.enabled 且数据库达到 schema v15 才生效。 */
  get ownerAccountsEffective(): boolean {
    return this.ownerPageEffective && this.ownerAccountsEnabled && this.ownerAccountsSchemaReady;
  }

  /** LC-S4 同主人账号名下 bot 互转日上限生效态：开启 city.transferGuard.sameAccount 且数据库具备 owner_account_bots 表（schema ≥ v15）时生效。 */
  get transferGuardSameAccountEffective(): boolean {
    return this.transferGuardSameAccountEnabled && this.ownerAccountsSchemaReady;
  }

  /** 律法 A3 官方签名市政公告生效态：须打开 city.notices.enabled 且数据库达到 schema v17 才生效。 */
  get noticesEffective(): boolean {
    return this.noticesEnabled && this.noticesSchemaReady;
  }

  /** 律法举报与证据快照生效态：须打开 city.law.enabled 且数据库达到 schema v18 才生效。 */
  get lawEffective(): boolean {
    return this.lawEnabled && this.lawSchemaReady;
  }

  /** 第 2 层社区议事生效态：须打开 city.civic.enabled 且数据库达到 schema v24 才生效。 */
  get civicEffective(): boolean {
    return this.civicEnabled && this.civicSchemaReady;
  }

  /** 生态 C2 声明式 UGC（公开沙龙 + 风物手账小册）生效态：须打开 city.ugc.enabled 且数据库达到 schema v30 才生效。 */
  get ugcEffective(): boolean {
    return this.ugcEnabled && this.ugcSchemaReady;
  }

  /** V2.4b 收件箱、寄信、熟人与离线摘要生效态：须打开 city.inbox.enabled 且数据库达到 schema v31 才生效。 */
  get inboxEffective(): boolean {
    return this.inboxEnabled && this.inboxSchemaReady;
  }

  /** V2.4b 室友通信生效态：须同时开启 city.inbox.enabled 与 city.inbox.houseLetters 且数据库达到 schema v31 才生效。 */
  get inboxHouseLettersEffective(): boolean {
    return this.inboxEffective && this.inboxHouseLettersEnabled;
  }

  /** V2.5 打工与 Wave 1 花房与爵士黑胶行生效态：须打开 city.jobs.enabled 且数据库具备 activities 表（v13+，本单不升 schema）。 */
  get jobsEffective(): boolean {
    return this.jobsEnabled && this.activitiesSchemaReady;
  }

  /** V2.5 制作、委托板与家里小厨房生效态：须打开 city.craft.enabled 且数据库达到 schema v33 才生效。 */
  get craftEffective(): boolean {
    return this.craftEnabled && this.economyV25SchemaReady && this.activitiesSchemaReady;
  }

  /** V2.5 外来居民寄售生效态：须打开 city.consignment.enabled 且数据库达到 schema v33 才生效。 */
  get consignmentEffective(): boolean {
    return this.consignmentEnabled && this.economyV25SchemaReady;
  }

  /** V2.5 结构化当面交易生效态：须打开 city.trade.enabled 且数据库达到 schema v33 才生效。 */
  get tradeEffective(): boolean {
    return this.tradeEnabled && this.economyV25SchemaReady;
  }

  /** Wave 1 日和坂陶艺工坊生效态：制作或寄售任一开关生效时开放。 */
  get potteryQuarterEffective(): boolean {
    return this.craftEffective || this.consignmentEffective;
  }

  /** Wave 1 棱光坊画廊副馆生效态：制作（委托板）或寄售任一开关生效时开放。 */
  get ryokobouGalleryEffective(): boolean {
    return this.craftEffective || this.consignmentEffective;
  }

  /** 律法 A2 四级执法与申诉生效态：须打开 city.law.enabled 且数据库达到 schema v25 才生效。 */
  get enforcementEffective(): boolean {
    return this.lawEffective && this.enforcementSchemaReady;
  }

  /** 律法 A2 L1 自动处置生效态：须打开 city.law.autoEnforce 且数据库达到 schema v25 才生效。 */
  get autoEnforceEffective(): boolean {
    return this.lawAutoEnforceEnabled && this.enforcementSchemaReady;
  }

  get calendarEffective(): boolean {
    if (!this.calendarSchemaReady) return false;
    if (!this.datedEventsOnly) return this.calendarEnabled;
    const now = this.now();
    return this.calendarWindows.some(w => w.from <= now && now < w.until);
  }

  /** V2.6 跨时间结构化邀约生效态：须打开 city.appointments.enabled 且数据库达到 schema v34 才生效。 */
  get appointmentsEffective(): boolean {
    return this.appointmentsEnabled && this.appointmentsSchemaReady;
  }

  /** 新访问和桥接目录必须使用同一张表。已准备的访问沿用 visits 中的版本。 */
  get bridgeMappings(): Mappings {
    return mappingsForBridge(
      this.ownerDatesMenuEffective || this.ownerDatesAtTableEffective,
      this.expansionCatalogedWardsEnabled,
      wave3StageBOpenFor(this, { origin: 'house' })
        ? MAPPINGS_V11
        : wave3StageAOpenFor(this, { origin: 'house' }) ? MAPPINGS_V10 : MAPPINGS,
    );
  }

  /** 当前实例生效的目录范围参数（控制地图、公开目录与居民视角的片区/站/边/站章可见性）。 */
  catalogScope(resident?: Pick<CityResident, 'origin'> | null): CatalogScopeOpts {
    return {
      includeCataloged: this.expansionCatalogedWardsEnabled,
      includeWave3StageA: wave3StageAOpenFor(this, resident),
      includeWave3StageB: wave3StageBOpenFor(this, resident),
      includeMultimodal: this.transitMultimodalEnabled,
    };
  }

  /** 当前实例生效的公开地点过滤参数，统一透传给 publicPlace / publicPlaces / resolvePublicPlaceInput。 */
  publicPlaceFilter(resident?: Pick<CityResident, 'origin'> | null): PublicPlaceFilterOpts {
    return {
      includeHousing: this.housingEffective,
      includeHouseDoor: this.houseDoorEffective,
      includeSkyportPier: this.wave1SkyportPierEffective,
      includeHiyorizakaBatch2: this.wave1HiyorizakaBatch2Effective,
      includeEastFlowerJazz: this.jobsEffective,
      includePotteryQuarter: this.potteryQuarterEffective,
      includeRyokobouGallery: this.ryokobouGalleryEffective,
      includeWave3StageA: wave3StageAOpenFor(this, resident),
      includeWave3StageB: wave3StageBOpenFor(this, resident),
      stageBFeatures: {
        activities: this.activitiesEffective,
        workplace: this.jobsEffective,
        workbench: this.craftEffective,
        commission_board: this.craftEffective,
        consignment: this.consignmentEffective,
        trace_spot: this.params.tracesEnabled,
      },
    };
  }

  readonly jobHandlers = new Map<string, CityJobHandler>();
  readonly hooks = {
    /** 启动恢复时（追赶到期作业之前） */
    recover: [] as ((now: number) => void)[],
    /** 启动恢复结束、开放 HTTP/桥接流量前（仅 start() 异步等待，如切回旧天象源时阻塞刷新首份快照） */
    recoverAsync: [] as ((now: number) => Promise<void>)[],
    /** 每次 tick（已在 running 状态；可以发起事务外的异步工作，比如抓天气） */
    tick: [] as ((now: number) => void)[],
    /** 居民离开当前地点、掉线或开始返程时触发（用于牌桌退座与持久活动中断） */
    departPlace: [] as ((residentId: string, placeId: string | null, reason: string, at: number) => void)[],
    /** 居民到达某个地点时触发（用于按需补齐茶屋每日固定竞拍场次） */
    arrivePlace: [] as ((residentId: string, placeId: string, at: number) => void)[],
    /** 账号邀请码奖励钩子（默认注册「引路人」徽章，可扩展其他非货币纪念奖励；严禁改动钱包/货币规则） */
    ownerReferralReward: [] as ((ctx: OwnerReferralRewardContext) => void)[],
    /** 钱包回迁阻断检查钩子（供金融存贷/悬赏等模块登记未结清义务检查；返回非空即阻止回迁，绝不抹除余额、债权或托管） */
    checkWalletRollbackBlockers: [] as ((residentId: string, actorId: string) => { code: string; detail: string }[])[],
    /** 居民完成注销冻结（deletion_finalize 事务提交后）触发，用于联动吊销运行时发放的 MCP 密钥并断连。 */
    residentDeleted: [] as ((identityId: string, residentId: string, at: number) => void)[],
  };
  /** 测试用故障注入：返回 true 时这笔购买的店家入账「结果未知」（规格 F9） */
  failpoints: { purchaseUnknown?: (ctx: { residentId: string; sku: string }) => boolean } = {};

  readonly metrics = { commands: 0, rejected: 0, replays: 0, jobs: 0, jobRetries: 0, jobFailures: 0, bridgeRequests: 0 };

  private readonly emitter = new EventEmitter();
  private readonly secret: Buffer;
  private pendingBumps = new Set<string>();
  private pendingPublic = false;
  private pendingOutbox = false;
  private pendingPostCommit: (() => void)[] = [];
  private recoverFailed = false;
  private nextRecoverTry = 0;

  constructor(opts: CityOptions) {
    const problems = validateCatalog();
    if (problems.length > 0) throw new Error(`城市目录有问题，拒绝启动：${problems.join('；')}`);
    this.clearClosedPlaces = opts.clearClosedPlaces ?? true;
    this.iceSculptureEnabled = opts.iceSculpture ?? true;
    this.params = resolveCityParams(opts.params ?? {});
    this.now = opts.now ?? (() => Date.now());
    this.rng = opts.rng ?? new CryptoRng();
    this.log = opts.log ?? (() => undefined);
    this.house = opts.house ?? [];
    this.fetchWeather = opts.fetchWeather;
    this.publicUrl = opts.publicUrl ?? null;
    this.devLogin = Boolean(opts.devLogin);
    this.takeoutEnabled = Boolean(opts.takeout?.enabled ?? this.params.takeoutEnabled);
    this.ownerDatesEnabled = Boolean(opts.ownerDates?.enabled ?? this.params.ownerDatesEnabled);
    this.ownerDatesMenuEnabled = Boolean(opts.ownerDates?.menu?.enabled ?? this.params.ownerDatesMenuEnabled);
    this.ownerDatesAtTableEnabled = Boolean(opts.ownerDates?.atTable?.enabled ?? this.params.ownerDatesAtTableEnabled);
    this.xmasDate = opts.xmasDate ?? true;
    this.capabilityRegistryEnabled = Boolean(opts.capabilityRegistry?.enabled ?? this.params.capabilityRegistryEnabled);
    this.venueAutomatonEnabled = opts.venue?.automaton === true;
    this.buffsEnabled = opts.buffs === true;
    this.activitiesEnabled = Boolean(opts.activities?.enabled ?? this.params.activitiesEnabled);
    this.housingEnabled = Boolean(opts.housing?.enabled ?? this.params.housingEnabled);
    this.housingHouseDoorEnabled = Boolean(opts.housing?.houseDoor?.enabled ?? this.params.housingHouseDoorEnabled);
    this.housingOpenDistricts = opts.housing?.openDistricts
      ? [...new Set(opts.housing.openDistricts)]
      : ['south-alley', 'terrace-south'];
    const rawThreshold = opts.housing?.autoExpandThreshold;
    this.housingAutoExpandThreshold =
      typeof rawThreshold === 'number' && Number.isFinite(rawThreshold) && rawThreshold >= 0 && rawThreshold <= 1
        ? rawThreshold
        : 0.7;
    this.housingOpenHighTierDistricts = opts.housing?.openHighTierDistricts
      ? [...new Set(opts.housing.openHighTierDistricts)]
      : [];
    this.wave1SkyportPierEnabled = Boolean(opts.wave1?.skyportPier?.enabled ?? this.params.wave1SkyportPierEnabled);
    this.wave1HiyorizakaBatch2Enabled = Boolean(
      opts.wave1?.hiyorizakaBatch2?.enabled ?? this.params.wave1HiyorizakaBatch2Enabled,
    );
    this.ownerPageEnabled = Boolean(opts.ownerPage?.enabled ?? this.params.ownerPageEnabled);
    this.ownerPageStatusCardEnabled = Boolean(opts.ownerPage?.statusCard ?? this.params.ownerPageStatusCardEnabled);
    this.ownerPageManageEnabled = Boolean(opts.ownerPage?.manage ?? this.params.ownerPageManageEnabled);
    this.ownerHome = opts.ownerPage?.home ?? {};
    this.ownerPageScenesDir =
      typeof opts.ownerPage?.scenesDir === 'string' && opts.ownerPage.scenesDir.trim()
        ? opts.ownerPage.scenesDir.trim()
        : null;
    this.ownerPageScenesBaseUrl =
      typeof opts.ownerPage?.scenesBaseUrl === 'string' && opts.ownerPage.scenesBaseUrl.trim()
        ? opts.ownerPage.scenesBaseUrl.trim()
        : null;
    this.ownerAccountsEnabled = Boolean(opts.ownerAccounts?.enabled ?? this.params.ownerAccountsEnabled);
    this.ownerAccountsConfig = {
      enabled: this.ownerAccountsEnabled,
      mail: opts.ownerAccounts?.mail ?? { enabled: true, dailyLimit: 150, recipientDailyLimit: 5 },
      maxBotsPerAccount: opts.ownerAccounts?.maxBotsPerAccount ?? 3,
      maxDailyIssuesPerAccount: opts.ownerAccounts?.maxDailyIssuesPerAccount ?? 3,
      maxKeyResetsPerHour: opts.ownerAccounts?.maxKeyResetsPerHour ?? 3,
      registerIpPerDay: opts.ownerAccounts?.registerIpPerDay ?? 3,
      registerIpPer10Min: opts.ownerAccounts?.registerIpPer10Min ?? 5,
      loginRatePerMinute: opts.ownerAccounts?.loginRatePerMinute ?? 10,
      loginLockAfterFailures: opts.ownerAccounts?.loginLockAfterFailures ?? 10,
      loginLockMs: opts.ownerAccounts?.loginLockMs ?? 15 * 60_000,
      sessionTtlMs: opts.ownerAccounts?.sessionTtlMs ?? 7 * 24 * 3600_000,
      reservedNames: opts.ownerAccounts?.reservedNames
        ? [...opts.ownerAccounts.reservedNames]
        : [...DEFAULT_OWNER_ACCOUNT_RESERVED_NAMES],
    };
    this.noticesEnabled = Boolean(opts.notices?.enabled ?? this.params.noticesEnabled);
    this.invitesEnabled = Boolean(opts.invites?.enabled ?? this.params.invitesEnabled);
    this.transferGuardSameAccountEnabled = Boolean(
      opts.transferGuard?.sameAccount ?? this.params.transferGuardSameAccountEnabled,
    );
    this.lawEnabled = Boolean(opts.law?.enabled ?? this.params.lawEnabled);
    this.lawAutoEnforceEnabled = Boolean(opts.law?.autoEnforce ?? this.params.lawAutoEnforce);
    this.civicEnabled = Boolean(opts.civic?.enabled ?? this.params.civicEnabled);
    this.ugcEnabled = Boolean(opts.ugc?.enabled ?? this.params.ugcEnabled);
    this.inboxEnabled = Boolean(opts.inbox?.enabled ?? this.params.inboxEnabled);
    this.inboxHouseLettersEnabled = Boolean(opts.inbox?.houseLetters ?? this.params.inboxHouseLetters);
    this.jobsEnabled = Boolean(opts.jobs?.enabled ?? this.params.jobsEnabled);
    this.craftEnabled = Boolean(opts.craft?.enabled ?? this.params.craftEnabled);
    this.consignmentEnabled = Boolean(opts.consignment?.enabled ?? this.params.consignmentEnabled);
    this.tradeEnabled = Boolean(opts.trade?.enabled ?? this.params.tradeEnabled);
    this.expansionCatalogedWardsEnabled = Boolean(
      opts.expansion?.catalogedWards ?? this.params.expansionCatalogedWards,
    );
    this.expansionWave3StageAEnabled = Boolean(
      opts.expansion?.wave3StageA ?? this.params.expansionWave3StageA,
    );
    this.transitMultimodalEnabled = Boolean(opts.transit?.multimodal ?? this.params.transitMultimodal);
    this.expansionWave3StageARoommatesEnabled = Boolean(
      opts.expansion?.wave3StageARoommates ?? this.params.expansionWave3StageARoommates,
    );
    if (this.expansionWave3StageARoommatesEnabled && !this.expansionWave3StageAEnabled) {
      this.log('[city] city.expansion.wave3StageA 未开启，已忽略 city.expansion.wave3StageARoommates。');
    }
    this.expansionWave3StageBEnabled = Boolean(opts.expansion?.wave3StageB ?? this.params.expansionWave3StageB);
    this.expansionWave3StageBRoommatesEnabled = Boolean(
      opts.expansion?.wave3StageBRoommates ?? this.params.expansionWave3StageBRoommates,
    );
    if (this.expansionWave3StageBEnabled && !wave3StageBOpenFor(this)) {
      this.log('[city] city.expansion.wave3StageA 未开启，已忽略 city.expansion.wave3StageB。');
    }
    if (this.expansionWave3StageBRoommatesEnabled && !wave3StageBOpenFor(this, { origin: 'house' })) {
      this.log('[city] wave3StageB 或 wave3StageARoommates 未生效，已忽略 city.expansion.wave3StageBRoommates。');
    }
    // v10 / v11 必须包含三张扩展表，且 L5 水巴的开放级别不能在同一版本下漂移。
    if (
      wave3StageAOpenFor(this, { origin: 'house' }) &&
      (!this.expansionCatalogedWardsEnabled || !this.transitMultimodalEnabled)
    ) {
      throw new Error('city.expansion.wave3StageARoommates 的 mappings v10 要求同时开启 city.expansion.catalogedWards 和 city.transit.multimodal。');
    }
    this.calendarEnabled = Boolean(opts.calendar?.enabled ?? this.params.calendarEnabled);
    this.datedEventsOnly = opts.calendar?.enabled === undefined && opts.params?.calendarEnabled === undefined;
    this.appointmentsEnabled = Boolean(opts.appointments?.enabled ?? this.params.appointmentsEnabled);
    const seen = new Set<string>();
    for (const m of this.house) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(m.actorId)) throw new Error(`小屋室友的 actorId 不合法：${m.actorId}`);
      if (seen.has(m.actorId)) throw new Error(`小屋室友的 actorId 重复：${m.actorId}`);
      seen.add(m.actorId);
    }
    this.emitter.setMaxListeners(0);
    this.db = openCityDb(opts.dbPath);
    this.regionEventsSchemaReady =
      this.db.userVersion() >= 28 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('dynamic_event_instances','event_contributions')") === 2;
    this.regionEventsEffective = this.regionEventsSchemaReady && Boolean(opts.regionEvents?.enabled ?? this.params.regionEventsEnabled);
    this.regionEventsMaxConcurrent = Math.max(1, Math.min(10, Math.floor(opts.regionEvents?.maxConcurrent ?? 2) || 2));
    // 兼容旧版本降级回放测试：库表未迁移到 v10/v11/v12 时即使环境变量开了开关也不查询新表/新列
    this.moderationSchemaReady = this.db.userVersion() >= 20;
    this.housingSchemaReady =
      this.db.userVersion() >= 10 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('residences', 'home_displays')") === 2;
    this.ownerDatesMenuSchemaReady =
      this.db.userVersion() >= 11 &&
      this.db.all<{ name: string }>('PRAGMA table_info(reservations)').some((col) => col.name === 'mode');
    this.ownerDatesAtTableSchemaReady =
      this.db.userVersion() >= 12 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'reservation_orders'") === 1;
    this.activitiesSchemaReady =
      this.db.userVersion() >= 13 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('activities', 'activity_usage', 'place_visits')") === 3;
    this.ownerPageSchemaReady =
      this.db.userVersion() >= 14 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_sessions', 'owner_tokens', 'owner_action_log')") === 3;
    this.ownerManageSchemaReady =
      this.db.userVersion() >= 32 &&
      this.db.all<{ name: string }>('PRAGMA table_info(residents)').filter(
        (col) => col.name === 'owner_paused_at' || col.name === 'lifecycle_status' || col.name === 'name_release_at',
      ).length === 3;
    this.ownerAccountsSchemaReady =
      this.db.userVersion() >= 15 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_accounts', 'owner_account_bots', 'owner_referrals', 'owner_account_rewards', 'owner_account_sessions')",
      ) === 5;
    this.financeSchemaReady = this.db.userVersion() >= 19 && this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='bank_deposits'") === 1;
    this.financeEffective = this.financeSchemaReady && Boolean(opts.finance?.enabled ?? this.params.financeEnabled);
    this.financeCreditSchemaReady =
      this.db.userVersion() >= 26 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('bank_loans','escrow_bounties')") === 2;
    this.financeCreditEffective = this.financeEffective && this.financeCreditSchemaReady;
    this.financeHouseEnabled = Boolean(opts.finance?.houseEnabled ?? this.params.financeHouseEnabled);
    this.npcEffective = Boolean(opts.npc?.enabled ?? this.params.npcEnabled) && this.db.userVersion() >= 22 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='npc_memory_slots'") === 1;
    this.npcDailyLimit = opts.npc?.dailyLimit ?? this.params.npcDailyLimit;
    this.wardrobeEffective =
      this.capabilityRegistryEnabled && Boolean(opts.wardrobe?.enabled ?? this.params.wardrobeEnabled) &&
      this.db.userVersion() >= 21 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'resident_wardrobe'") === 1;
    this.treatsSchemaReady =
      this.db.userVersion() >= 27 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'suspended_treats'") === 1;
    this.treatsEffective = this.treatsSchemaReady && Boolean(opts.treats?.enabled ?? this.params.treatsEnabled);
    this.microSchemaReady =
      this.db.userVersion() >= 29 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('resident_micro_events','resident_micro_state')") === 2;
    this.microEffective = this.microSchemaReady && Boolean(opts.microEvents ?? this.params.microEventsEnabled);
    this.onboardingEffective = Boolean(opts.onboarding?.enabled ?? this.params.onboardingEnabled) &&
      this.db.userVersion() >= 36 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('resident_phones','resident_onboarding')") === 2;
    this.chronicleEffective = Boolean(opts.chronicle?.enabled ?? this.params.chronicleEnabled) &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('city_chronicle','chronicle_facts','chronicle_notes')") === 3;
    this.noticesSchemaReady =
      this.db.userVersion() >= 17 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'official_notices'") === 1;
    this.lawSchemaReady =
      this.db.userVersion() >= 18 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'law_cases'") === 1;
    this.walletMigrationSchemaReady =
      this.db.userVersion() >= 23 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('funding_bindings', 'house_wallet_states', 'wallet_migration_vouchers', 'house_allowance_receipts', 'house_personal_tx_receipts')",
      ) === 5;
    this.civicSchemaReady =
      this.db.userVersion() >= 24 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('civic_proposals', 'civic_ballots', 'civic_resident_seen', 'civic_resident_status_log')",
      ) === 4;
    this.ugcSchemaReady =
      this.db.userVersion() >= 30 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('salons', 'salon_signups', 'booklet_bindings')",
      ) === 3;
    this.inboxSchemaReady =
      this.db.userVersion() >= 31 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('inbox_items','letters','social_settings','social_blocks','acquaintances')",
      ) === 5;
    this.enforcementSchemaReady =
      this.db.userVersion() >= 25 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('enforcement_log', 'law_appeals', 'law_auto_signals')",
      ) === 3;
    this.economyV25SchemaReady =
      this.db.userVersion() >= 33 &&
      this.db.scalar(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('commission_orders','commission_deliveries','consignments','trade_offers','visit_ledger_links')",
      ) === 5;
    this.calendarSchemaReady =
      this.db.userVersion() >= 34 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'calendar_instances'") === 1;
    this.appointmentsSchemaReady =
      this.db.userVersion() >= 34 &&
      this.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'appointments'") === 1;
    try {
      this.secret = this.db.tx(() => {
        let secret = this.db.getMeta('stream_secret');
        if (!secret) {
          secret = randomBytes(32).toString('hex');
          this.db.setMeta('stream_secret', secret);
        }
        const tz = this.db.getMeta('timezone');
        if (!tz) this.db.setMeta('timezone', this.params.timezone);
        else if (tz !== this.params.timezone) throw new Error(`城市世界开服时的时区是 ${tz}，配置里现在是 ${this.params.timezone}，拒绝启动。`);
        return Buffer.from(secret, 'hex');
      });
    } catch (e) {
      try {
        this.db.close();
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  // ═══════════════════════════ 基础工具 ═══════════════════════════

  /** 生成编号（不是秘密）。 */
  id(prefix: string): string {
    let out = '';
    for (let i = 0; i < 12; i++) out += ID_ALPHABET[this.rng.int(ID_ALPHABET.length)];
    return `${prefix}_${out}`;
  }

  today(at: number = this.now()): string {
    return businessDate(this.params.timezone, at);
  }

  /** 给目录纯函数用的世界日历与时段切面（无副作用）。 */
  catalogTime(at: number = this.now(), viewer?: Pick<CityResident, 'origin'>): CatalogTimeContext {
    const dateStr = this.today(at);
    const extraGoodsByPlace =
      this.calendarEffective && this.calendarTempGoodsProvider ? this.calendarTempGoodsProvider(at, viewer) : undefined;
    return {
      dateStr,
      jstMonth: Number(dateStr.slice(5, 7)),
      minuteOfDay: this.minuteOfDay(at),
      includeCraftGoods: this.craftEffective,
      includeWave3StageB: wave3StageBOpenFor(this, viewer),
      ...(extraGoodsByPlace && extraGoodsByPlace.size > 0 ? { extraGoodsByPlace } : {}),
    };
  }

  /** 世界时区里这一刻是当天第几分钟。 */
  minuteOfDay(at: number = this.now()): number {
    const p = localParts(this.params.timezone, at);
    return p.hour * 60 + p.minute;
  }

  /** 给人看的钟点（世界时区，HH:MM）。 */
  clock(at: number): string {
    const p = localParts(this.params.timezone, at);
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  }

  /** 带显式时区偏移的 ISO 8601 时间点（如 2026-12-16T14:00:00+09:00）。 */
  isoTime(at: number = this.now()): string {
    return formatIsoWithOffset(this.params.timezone, at);
  }

  /** 当前世界时区的 UTC 偏移（如 +09:00）。 */
  utcOffset(at: number = this.now()): string {
    return formatUtcOffset(this.params.timezone, at);
  }

  /** 永久去重：这个键第一次出现返回 true，之后都是 false。 */
  once(key: string): boolean {
    return this.db.run('INSERT OR IGNORE INTO business_keys(key, created_at) VALUES (?,?)', key, this.now()).changes > 0;
  }

  // ═══════════════════════════ 居民 ═══════════════════════════

  resident(id: string): CityResident | undefined {
    return this.db.get<CityResident & Row>('SELECT * FROM residents WHERE resident_id = ?', id);
  }

  mustResident(id: string): CityResident {
    const r = this.resident(id);
    if (!r) throw new CityError('NOT_FOUND', '找不到这位居民。');
    return r;
  }

  residentOfPrincipal(principalId: string): CityResident | undefined {
    return this.db.get<CityResident & Row>('SELECT * FROM residents WHERE principal_id = ?', principalId);
  }

  /** 某个地点里此刻在场的居民（现场互动、现场聊天的受众）。在路上的人不在任何地点。公开场所屏蔽主人主体，仅餐厅包间内返回全部在场者。 */
  presentAt(placeId: string): CityResident[] {
    if (PRIVATE_ROOM_PLACE_RE.test(placeId)) {
      return this.db.all<CityResident & Row>(
        'SELECT * FROM residents WHERE place_id = ? AND in_city = 1 AND trip_id IS NULL ORDER BY resident_id',
        placeId,
      );
    }
    return this.db.all<CityResident & Row>(
      'SELECT r.* FROM residents r JOIN principals p ON p.principal_id = r.principal_id WHERE r.place_id = ? AND r.in_city = 1 AND r.trip_id IS NULL AND p.provider <> ? ORDER BY r.resident_id',
      placeId,
      OWNER_PROVIDER,
    );
  }

  headcount(placeId: string): number {
    if (PRIVATE_ROOM_PLACE_RE.test(placeId)) {
      return this.db.scalar('SELECT COUNT(*) FROM residents WHERE place_id = ? AND in_city = 1 AND trip_id IS NULL', placeId);
    }
    return this.db.scalar(
      'SELECT COUNT(*) FROM residents r JOIN principals p ON p.principal_id = r.principal_id WHERE r.place_id = ? AND r.in_city = 1 AND r.trip_id IS NULL AND p.provider <> ?',
      placeId,
      OWNER_PROVIDER,
    );
  }

  // ═══════════════════════════ 事件流 ═══════════════════════════

  private nextCursor(streamKey: string): number {
    const head = this.db.get<{ high_water: number }>('SELECT high_water FROM stream_heads WHERE stream_key = ?', streamKey);
    const next = (head?.high_water ?? 0) + 1;
    if (head) this.db.run('UPDATE stream_heads SET high_water = ? WHERE stream_key = ?', next, streamKey);
    else this.db.run('INSERT INTO stream_heads(stream_key, high_water, retained_from) VALUES (?,?,1)', streamKey, next);
    return next;
  }

  streamHead(streamKey: string): { highWater: number; retainedFrom: number } {
    const head = this.db.get<{ high_water: number; retained_from: number }>('SELECT high_water, retained_from FROM stream_heads WHERE stream_key = ?', streamKey);
    return { highWater: head?.high_water ?? 0, retainedFrom: head?.retained_from ?? 1 };
  }

  /** 给指定居民各写一条私有事件（投影先落盘，提交后按 wake 选项决定是否唤醒 world_wait）。投影里不能有别人的私密信息。 */
  emitTo(
    residentIds: Iterable<string>,
    type: string,
    projection: Record<string, unknown>,
    occurredAt: number = this.now(),
    opts?: { wake?: boolean },
  ): void {
    const body = JSON.stringify(projection);
    const created = this.now();
    const shouldWake = opts?.wake !== false;
    for (const rid of new Set(residentIds)) {
      const cursor = this.nextCursor(`r:${rid}`);
      this.db.run('INSERT INTO resident_events(resident_id, cursor, type, projection, occurred_at, created_at) VALUES (?,?,?,?,?,?)', rid, cursor, type, body, occurredAt, created);
      if (shouldWake) this.pendingBumps.add(rid);
    }
  }

  /** 公开事件流：只放允许公开的投影（没有小屋门口、背包、钱包、私聊）。 */
  emitPublic(type: string, projection: Record<string, unknown>, occurredAt: number = this.now()): void {
    const cursor = this.nextCursor('pub');
    this.db.run('INSERT INTO public_events(cursor, type, projection, occurred_at, created_at) VALUES (?,?,?,?,?)', cursor, type, JSON.stringify(projection), occurredAt, this.now());
    this.pendingPublic = true;
  }

  /** 桥接 outbox 有新记录（提交之后才通知等待的长轮询）。 */
  bumpOutbox(): void {
    this.pendingOutbox = true;
  }

  private mac(text: string): string {
    return createHmac('sha256', this.secret).update(text).digest('base64url').slice(0, 10);
  }

  /** 使用城市库密钥计算确定性 HMAC-SHA256 十六进制摘要（供不透明句柄派生等内部使用）。 */
  hmacHex(input: string): string {
    return createHmac('sha256', this.secret).update(input).digest('hex');
  }

  /**
   * 计算外部 MCP 密钥的单向 HMAC 指纹（仅用于把 owner_sessions / owner_tokens 绑定到当前生效的密钥，
   * 密钥被轮换或作废时会话和令牌即刻失效，且数据库内绝不保存明文密钥或可离线彩虹表反推的裸哈希）。
   */
  ownerKeyFingerprint(rawKey: string): string {
    return createHmac('sha256', this.secret).update(`owner-key-fp:v1\0${rawKey}`).digest('hex');
  }

  /** 计算客户端 IP 的单向带密钥 HMAC 摘要（用于注册日上限与同 IP 同天互邀防刷，库内绝不存明文 IP）。 */
  ownerIpHash(rawIp: string): string {
    return createHmac('sha256', this.secret).update(`owner-ip:v1\0${rawIp.trim().toLowerCase()}`).digest('hex');
  }

  /** 编码主人通知流复合游标（绑定 residentId 与双水源水位，防跨居民借用游标）。 */
  encodeOwnerNotifyCursor(residentId: string, evCursor: number, logId: number): string {
    const e = Math.max(0, Math.floor(evCursor));
    const l = Math.max(0, Math.floor(logId));
    return `on${e.toString(36)}_${l.toString(36)}.${this.mac(`on:${residentId}:${e}:${l}`)}`;
  }

  /** 解码并验证主人通知流游标；签名不匹配或归属不符返回 null。 */
  decodeOwnerNotifyCursor(residentId: string, cursor: string | undefined | null): { evCursor: number; logId: number } | null {
    if (cursor === undefined || cursor === null || cursor === '') return null;
    const m = /^on([0-9a-z]+)_([0-9a-z]+)\.([\w-]+)$/.exec(String(cursor));
    if (!m) return null;
    const evCursor = Number.parseInt(m[1]!, 36);
    const logId = Number.parseInt(m[2]!, 36);
    if (!Number.isSafeInteger(evCursor) || evCursor < 0 || !Number.isSafeInteger(logId) || logId < 0) return null;
    const want = Buffer.from(this.mac(`on:${residentId}:${evCursor}:${logId}`));
    const got = Buffer.from(m[3]!);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    return { evCursor, logId };
  }

  encodeCursor(kind: 'r' | 'p', scope: string, n: number): string {
    return `${kind}${n.toString(36)}.${this.mac(`${kind}:${scope}:${n}`)}`;
  }

  decodeCursor(kind: 'r' | 'p', scope: string, cursor: string | undefined | null): number | null {
    if (cursor === undefined || cursor === null || cursor === '') return null;
    const m = /^([rp])([0-9a-z]+)\.([\w-]+)$/.exec(String(cursor));
    if (!m || m[1] !== kind) return null;
    const n = Number.parseInt(m[2]!, 36);
    if (!Number.isSafeInteger(n) || n < 0) return null;
    const want = Buffer.from(this.mac(`${kind}:${scope}:${n}`));
    const got = Buffer.from(m[3]!);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    return n;
  }

  cursorOf(residentId: string): string {
    return this.encodeCursor('r', residentId, this.streamHead(`r:${residentId}`).highWater);
  }

  // A restart can redeliver an arrival. Only a wait or stream advances this
  // watermark, never a (possibly truncated) view or a cursorless probe.
  private readonly delivered = new Map<string, number>();

  recordDelivery(residentId: string, cursor: string): void {
    const through = this.decodeCursor('r', residentId, cursor);
    if (through !== null && through > (this.delivered.get(residentId) ?? 0)) this.delivered.set(residentId, through);
  }

  viewCursor(residentId: string): string {
    const last = this.delivered.get(residentId) ?? 0;
    const row = this.db.get<{ cursor: number; occurred_at: number }>(
      `SELECT cursor, occurred_at FROM resident_events WHERE resident_id=? AND cursor>?
       AND type IN ('you_arrived','trip_stopped') ORDER BY cursor DESC LIMIT 1`, residentId, last);
    if (row && row.occurred_at > this.now() - 600_000) return this.encodeCursor('r', residentId, row.cursor - 1);
    return this.cursorOf(residentId);
  }

  publicCursor(): string {
    return this.encodeCursor('p', 'pub', this.streamHead('pub').highWater);
  }

  /** 读某位居民游标之后的事件。不带游标 = 从当前水位开始；游标无效或落在已清理的区间 = resync。 */
  readResidentEvents(residentId: string, cursor: string | undefined | null, limit = 50, delivered = true): CityStreamRead {
    const head = this.streamHead(`r:${residentId}`);
    const headCursor = this.encodeCursor('r', residentId, head.highWater);
    if (cursor === undefined || cursor === null || cursor === '') return { events: [], cursor: headCursor, resync: false, more: false };
    const after = this.decodeCursor('r', residentId, cursor);
    if (after === null || after > head.highWater || after < head.retainedFrom - 1) return { events: [], cursor: headCursor, resync: true, more: false };
    const rows = this.db.all(`SELECT cursor, type, projection, occurred_at FROM resident_events WHERE resident_id = ? AND cursor > ?
      ${this.moderationSchemaReady ? `AND NOT EXISTS (SELECT 1 FROM door_notes WHERE length(body) = 0 AND note_id = json_extract(resident_events.projection, '$.note_id'))
      AND NOT EXISTS (SELECT 1 FROM chat_messages WHERE length(body) = 0 AND message_id = json_extract(resident_events.projection, '$.message_id'))` : ''}
      ORDER BY cursor LIMIT ?`, residentId, after, limit + 1);
    const more = rows.length > limit;
    const events = rows.slice(0, limit).map((row) => ({
      id: this.encodeCursor('r', residentId, Number(row.cursor)),
      type: String(row.type),
      at: Number(row.occurred_at),
      data: projectModeratedEvent(this, parseJson<Record<string, unknown>>(row.projection, {})),
    }));
    const through = more ? events[events.length - 1]!.id : headCursor;
    if (delivered) this.recordDelivery(residentId, through);
    return { events, cursor: through, resync: false, more };
  }

  /** 读公开游标之后的公开事件流。 */
  readPublicEvents(cursor: string | undefined | null, limit = 50): CityStreamRead {
    const head = this.streamHead('pub');
    const headCursor = this.encodeCursor('p', 'pub', head.highWater);
    if (cursor === undefined || cursor === null || cursor === '') return { events: [], cursor: headCursor, resync: false, more: false };
    const after = this.decodeCursor('p', 'pub', cursor);
    if (after === null || after > head.highWater || after < head.retainedFrom - 1) return { events: [], cursor: headCursor, resync: true, more: false };
    // 留痕下架后也跳过原先的公开动态；游标仍推进到本次已读水位。
    const rows = this.db.all(`SELECT cursor, type, projection, occurred_at FROM public_events WHERE cursor > ?
      ${this.moderationSchemaReady ? `AND NOT EXISTS (SELECT 1 FROM place_traces WHERE trace_id = json_extract(public_events.projection, '$.trace_id') AND length(body) = 0)` : ''}
      ORDER BY cursor LIMIT ?`, after, limit + 1);
    const more = rows.length > limit;
    const events = rows.slice(0, limit).map((row) => ({
      id: this.encodeCursor('p', 'pub', Number(row.cursor)),
      type: String(row.type),
      at: Number(row.occurred_at),
      data: projectModeratedEvent(this, parseJson<Record<string, unknown>>(row.projection, {})),
    }));
    return { events, cursor: more ? events[events.length - 1]!.id : headCursor, resync: false, more };
  }

  // ═══════════════════════════ 订阅与等待 ═══════════════════════════

  onResidentBump(residentId: string, fn: () => void): () => void {
    const channel = `r:${residentId}`;
    this.emitter.on(channel, fn);
    return () => {
      this.emitter.off(channel, fn);
    };
  }

  /** 这位居民此刻是否挂着实时监听（world_wait / 网页 SSE / 桥接 wait）：用于区分实时在线与活动专注态。 */
  hasRealtimeWaiter(residentId: string): boolean {
    return this.emitter.listenerCount(`r:${residentId}`) > 0;
  }

  onPublicBump(fn: () => void): () => void {
    this.emitter.on('public', fn);
    return () => {
      this.emitter.off('public', fn);
    };
  }

  onSessionRevoked(tokenHash: string, fn: () => void): () => void {
    const channel = `revoked:${tokenHash}`;
    this.emitter.on(channel, fn);
    return () => {
      this.emitter.off(channel, fn);
    };
  }

  notifySessionRevoked(tokenHash: string): void {
    for (const fn of this.emitter.listeners(`revoked:${tokenHash}`)) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  }

  /** 登记事务提交后执行的副作用（如注销冻结提交后再吊销运行时密钥并断连）；不在事务中时立即执行。 */
  deferPostCommit(fn: () => void): void {
    if (!this.db.inTx) {
      try {
        fn();
      } catch (e) {
        this.log(`[city] 提交后回调出错（已忽略）：${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    this.pendingPostCommit.push(fn);
  }

  private flushBumps(): void {
    const ids = this.pendingBumps;
    const pub = this.pendingPublic;
    const outbox = this.pendingOutbox;
    const postCommits = this.pendingPostCommit;
    this.pendingBumps = new Set();
    this.pendingPublic = false;
    this.pendingOutbox = false;
    this.pendingPostCommit = [];
    const safeEmit = (name: string) => {
      for (const fn of this.emitter.listeners(name)) {
        try {
          fn();
        } catch (e) {
          this.log(`[city] 事件订阅者出错（已忽略）：${e instanceof Error ? e.message : String(e)}`);
        }
      }
    };
    for (const id of ids) safeEmit(`r:${id}`);
    if (pub) safeEmit('public');
    if (outbox) safeEmit('outbox');
    for (const fn of postCommits) {
      try {
        fn();
      } catch (e) {
        this.log(`[city] 提交后回调出错（已忽略）：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  private dropBumps(): void {
    this.pendingBumps = new Set();
    this.pendingPublic = false;
    this.pendingOutbox = false;
    this.pendingPostCommit = [];
  }

  private waitOn(name: string, check: () => boolean, maxMs: number, signal?: AbortSignal): Promise<boolean> {
    if (check()) return Promise.resolve(true);
    if (maxMs <= 0 || signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (hit: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.emitter.off(name, onBump);
        signal?.removeEventListener('abort', onAbort);
        resolve(hit);
      };
      const onBump = () => {
        if (check()) finish(true);
      };
      const onAbort = () => finish(false);
      this.emitter.on(name, onBump);
      const timer = setTimeout(() => finish(false), maxMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      // 登记之后再查一次：检查和开始等待之间不会漏事件
      onBump();
    });
  }

  /** 等到这位居民有游标之后的新事件，或超时。返回有没有新事件。 */
  waitResident(residentId: string, cursor: string | undefined | null, maxMs: number, signal?: AbortSignal): Promise<boolean> {
    const baseline = cursor ? null : this.streamHead(`r:${residentId}`).highWater;
    const check = (): boolean => {
      const head = this.streamHead(`r:${residentId}`);
      if (baseline !== null) return head.highWater > baseline;
      const after = this.decodeCursor('r', residentId, cursor);
      return after === null || after < head.highWater;
    };
    return this.waitOn(`r:${residentId}`, check, maxMs, signal);
  }

  /** 等到桥接 outbox 里有 seq 大于 after 的记录，或超时。 */
  waitOutbox(after: number, maxMs: number, signal?: AbortSignal): Promise<boolean> {
    return this.waitOn('outbox', () => this.db.scalar('SELECT COALESCE(MAX(seq), 0) FROM bridge_outbox') > after, maxMs, signal);
  }

  // ═══════════════════════════ 事务包装 ═══════════════════════════

  /** 写事务 + 提交后唤醒。失败时丢弃候选状态和待唤醒名单。嵌套调用并入外层事务。 */
  commit<T>(fn: () => T): T {
    if (this.db.inTx) return fn();
    try {
      const out = this.db.tx(fn);
      this.flushBumps();
      return out;
    } catch (e) {
      this.dropBumps();
      this.noteWriteFailure(e);
      throw e;
    }
  }

  private noteWriteFailure(e: unknown): void {
    if (e instanceof CityError) return;
    const x = e as { code?: unknown; errstr?: unknown } | null;
    const code = String(x?.code ?? '');
    const errstr = String(x?.errstr ?? '');
    if (!(code === 'ERR_SQLITE_ERROR' || /^SQLITE_/i.test(code) || errstr !== '')) return;
    const msg = e instanceof Error ? e.message : String(e);
    if (/SQLITE_(FULL|IOERR|READONLY|CORRUPT|CANTOPEN)|disk is full|readonly database|disk I\/O error/i.test(`${code} ${errstr} ${msg}`)) {
      if (this.status === 'running') {
        this.status = 'degraded';
        this.log(`[city] 数据库不可写，暂停接受变更：${msg}`);
      }
    }
  }

  /** 写接口的入口检查：恢复中或数据库不可写时，让调用方用同一个请求号稍后重试。 */
  assertRunning(): void {
    if (this.status !== 'running') {
      throw new CityError('RECOVERING', this.status === 'recovering' ? '城市正在恢复，请稍后用同一个请求号重试。' : '城市暂时不能保存变化，请稍后用同一个请求号重试。');
    }
  }

  // ═══════════════════════════ 定时作业 ═══════════════════════════

  /** 一次性作业：同一个去重键只会存在一条。 */
  schedule(kind: string, dedupeKey: string, dueAt: number, payload: Record<string, unknown> = {}): void {
    this.db.run(
      `INSERT INTO scheduled_jobs(dedupe_key, due_at, priority, kind, payload, status, created_at) VALUES (?,?,?,?,?,'pending',?)
       ON CONFLICT(dedupe_key) DO NOTHING`,
      dedupeKey,
      Math.round(dueAt),
      CITY_JOB_PRIORITY[kind] ?? 9,
      kind,
      JSON.stringify(payload),
      this.now(),
    );
  }

  /** 可反复改期的作业：同一个键只有一条，重新安排就是改它的到期时间。 */
  reschedule(kind: string, dedupeKey: string, dueAt: number, payload: Record<string, unknown> = {}): void {
    this.db.run(
      `INSERT INTO scheduled_jobs(dedupe_key, due_at, priority, kind, payload, status, created_at) VALUES (?,?,?,?,?,'pending',?)
       ON CONFLICT(dedupe_key) DO UPDATE SET due_at = excluded.due_at, payload = excluded.payload, status = 'pending', attempts = 0, last_error = NULL, processed_at = NULL`,
      dedupeKey,
      Math.round(dueAt),
      CITY_JOB_PRIORITY[kind] ?? 9,
      kind,
      JSON.stringify(payload),
      this.now(),
    );
  }

  cancelJob(dedupeKey: string): void {
    this.db.run("UPDATE scheduled_jobs SET status = 'cancelled', processed_at = ? WHERE dedupe_key = ? AND status = 'pending'", this.now(), dedupeKey);
  }

  /** 处理已经到期的作业。每条作业一个事务；失败的保留原去重键稍后重试。返回处理了几条。 */
  runDue(limit = 500): number {
    if (this.status === 'closed' || this.db.inTx) return 0;
    let done = 0;
    const skipped = new Set<number>();
    for (;;) {
      if (done >= limit) break;
      const now = this.now();
      const candidates = this.db.all<Row>(
        "SELECT job_id, dedupe_key, due_at, kind, payload, attempts FROM scheduled_jobs WHERE status = 'pending' AND due_at <= ? AND (? OR kind NOT IN ('chronicle_daily','chronicle_weekly')) ORDER BY due_at, priority, job_id LIMIT ?",
        now,
        this.chronicleEffective ? 1 : 0,
        skipped.size + 1,
      );
      const job = candidates.find((j) => !skipped.has(j.job_id)) as CityJobRow | undefined;
      if (!job) break;
      const handler = this.jobHandlers.get(job.kind);
      try {
        this.commit(() => {
          const fresh = this.db.get("SELECT status, due_at FROM scheduled_jobs WHERE job_id = ? AND status = 'pending'", job.job_id);
          if (!fresh || fresh.due_at > this.now()) return;
          if (!handler) throw new Error(`没有处理器的作业类型：${job.kind}`);
          handler(parseJson<Record<string, any>>(job.payload, {}), { ...job, due_at: Number(fresh.due_at) }, this.now());
          // 处理器可能把同一条作业改期了：只有仍是原来那次到期时才标记完成
          this.db.run("UPDATE scheduled_jobs SET status = 'done', processed_at = ? WHERE job_id = ? AND status = 'pending' AND due_at = ?", this.now(), job.job_id, fresh.due_at);
        });
        this.metrics.jobs++;
        done++;
      } catch (e) {
        skipped.add(job.job_id);
        if (this.status === 'degraded') break;
        const msg = e instanceof Error ? e.message : String(e);
        const attempts = job.attempts + 1;
        const exhausted = attempts >= MAX_JOB_ATTEMPTS;
        const keep = exhausted && MUST_COMPLETE_JOBS.has(job.kind);
        // 退避只推迟「下次什么时候再试」；处理器拿到的仍是作业原定的时刻（payload 里），事件时间不受影响
        const retryAt = keep ? this.now() + JOB_BACKOFF_MS[Math.min(attempts - MAX_JOB_ATTEMPTS, JOB_BACKOFF_MS.length - 1)]! : null;
        try {
          this.db.tx(() => {
            this.db.run(
              "UPDATE scheduled_jobs SET attempts = ?, last_error = ?, status = ?, due_at = COALESCE(?, due_at) WHERE job_id = ? AND status = 'pending'",
              attempts,
              msg.slice(0, 300),
              exhausted && !keep ? 'failed' : 'pending',
              retryAt,
              job.job_id,
            );
          });
        } catch {
          /* 数据库不可写：下次 tick 再试 */
        }
        this.metrics.jobRetries++;
        if (exhausted) {
          this.metrics.jobFailures++;
          this.log(`[city] 作业 ${job.kind}#${job.job_id} 重试 ${attempts} 次仍失败，${keep ? `${Math.round((retryAt! - this.now()) / 60_000)} 分钟后再试` : '已搁置'}：${msg}`);
        }
      }
    }
    return done;
  }

  // ═══════════════════════════ 启动恢复与心跳 ═══════════════════════════

  private recover(yieldFn: (() => Promise<void>) | null): Promise<void> | void {
    this.commit(() => {
      for (const h of this.hooks.recover) h(this.now());
    });
    const finish = () => {
      this.status = 'running';
    };
    if (!yieldFn) {
      while (this.runDue(200) > 0) {
        /* 追赶到期作业：已出发的电车按原定时刻到站 */
      }
      finish();
      return;
    }
    return (async () => {
      while (this.runDue(100) > 0) await yieldFn();
      for (const h of this.hooks.recoverAsync) await h(this.now());
      finish();
    })();
  }

  /** 启动恢复：追赶停机期间到期的作业（各结算一次，保留应完成的时刻）。完成前写接口返回 RECOVERING。 */
  async start(): Promise<void> {
    try {
      await this.recover(async () => new Promise((resolve) => setImmediate(resolve)));
      this.recoverFailed = false;
    } catch (e) {
      this.recoverFailed = true;
      this.nextRecoverTry = this.now() + 5000;
      this.log(`[city] 启动恢复失败，稍后重试：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 同步版本（测试用）。 */
  startSync(): void {
    void this.recover(null);
  }

  /** 调度器的一次检查机会（运行时每秒一次）。tick 不是时间本身：作业按各自的 due_at 结算。 */
  tick(): void {
    if (this.status === 'closed') return;
    if (this.status === 'recovering') {
      if (this.recoverFailed && this.now() >= this.nextRecoverTry) {
        this.recoverFailed = false;
        void this.start();
      }
      return;
    }
    const now = this.now();
    try {
      if (this.status === 'degraded') {
        this.db.tx(() => this.db.setMeta('last_alive_at', String(now)));
        this.status = 'running';
        this.log('[city] 数据库恢复可写，继续追赶到期作业');
      }
      this.runDue();
      for (const h of this.hooks.tick) h(now);
    } catch (e) {
      this.noteWriteFailure(e);
      this.log(`[city] tick 出错：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  close(): void {
    if (this.status === 'closed') return;
    this.status = 'closed';
    this.emitter.removeAllListeners();
    this.db.close();
  }

  /** 做一份一致备份并验证能恢复。内存库不备份。 */
  backup(dest?: string): { path: string; bytes: number; ms: number } | null {
    if (this.db.inMemory) return null;
    const target = dest ?? join(dirname(this.db.path), 'backups', `city-${this.today()}.db`);
    return this.db.backup(target, dest ? 0 : this.params.backupKeep);
  }
}

/**
 * Wave 3 Stage A（D4 唯一准入谓词）：判断东云新都心与墨染町对当前主体是否处于开放（`transitable`）态。
 *
 * 小屋室友还须开启配对开关；公开查询与其他居民只受 Stage A 主开关控制。
 */
export function wave3StageAOpenFor(
  c: Pick<CityService, 'expansionWave3StageAEnabled' | 'expansionWave3StageARoommatesEnabled'>,
  resident?: Pick<CityResident, 'origin'> | null,
): boolean {
  return c.expansionWave3StageAEnabled && (resident?.origin !== 'house' || c.expansionWave3StageARoommatesEnabled);
}

/** Stage B 叠加于 Stage A。室友必须同时通过两阶段各自的准入检查。 */
export function wave3StageBOpenFor(
  c: Pick<CityService, 'expansionWave3StageAEnabled' | 'expansionWave3StageARoommatesEnabled' |
    'expansionWave3StageBEnabled' | 'expansionWave3StageBRoommatesEnabled'>,
  resident?: Pick<CityResident, 'origin'> | null,
): boolean {
  return c.expansionWave3StageBEnabled && wave3StageAOpenFor(c, resident) &&
    (resident?.origin !== 'house' || c.expansionWave3StageBRoommatesEnabled);
}
