/**
 * 晴空都 V2.6（§4.7）：城市日历目录与确定性展开纯函数（无数据库依赖、无副作用）。
 *
 * 与 catalog.ts / activity-catalog.ts / job-catalog.ts 一致：
 *  - 定义周期（每天 / 每周 / 每月第 N 个周末 / 季节）、地点、时段与效果
 *    （临时商品、临时活动、限定站章、岗位名额增加、早班岗位、寄售位增加、临时开放时段）；
 *  - 首批 6 项全部落于当前已开放三片区的真实公开地点：
 *    1. 每天 07:00–09:00 面包店「麦之灯」面包出炉 + 早班岗位；
 *    2. 每晚 20:00–22:00 桌游茶屋「路地裏」桌游之夜；
 *    3. 每天两场旧物密封竞拍（午间 12:30 / 晚间 20:30，复用 venue-games.ts#dailyAuctionsFor）；
 *    4. 每周三 19:00–21:00 喫茶「灯」爵士夜（限定饮品 + 听黑胶活动）；
 *    5. 每周六 13:00–17:00 日和坂站东口站前广场跳蚤市（寄售位增加 + 逛摊活动）；
 *    6. 每月第一个周末 10:00–18:00 书店「栞堂」古书市（限定旧书/藏书票 + 理书岗位名额 +2）。
 */
import { localParts, localToUtc, nextDate } from '../core/time.js';
import { seasonFromMonth, type ActivityDef, type ActivitySeason } from './activity-catalog.js';
import { CHRISTMAS_GOODS, type Good, type Place, type StationStampSpec } from './catalog.js';
import { formatKongbi } from './currency.js';
import type { JobDef } from './job-catalog.js';
import { AUCTION_DAY_RESET_HOUR, dailyAuctionsFor, type DailyAuctionSpec } from './venue-games.js';

export type CalendarRecurrence =
  | { kind: 'dates'; dates: readonly string[] }
  | { kind: 'daily' }
  | { kind: 'weekly'; weekdays: readonly number[] }
  /** 每月第 N 个周末：以当月第 N 个周六（day 处于 [(nth-1)*7+1 .. nth*7]）及其紧随的周日为同一周末。 */
  | { kind: 'monthly_nth_weekend'; nth: number; days?: readonly ('sat' | 'sun')[] }
  | { kind: 'seasonal'; seasons: readonly ActivitySeason[]; weekdays?: readonly number[] };

export interface CalendarLimitedStampEffect {
  stampId: string;
  title: string;
  inkColor: string;
  motif: string;
  emblem: StationStampSpec['emblem'];
}

export interface CalendarJobSlotBonusEffect {
  /** 指定已有岗位 ID（不填则对该地点全部岗位生效） */
  jobId?: string;
  bonusSlots: number;
}

export interface CalendarConsignmentSlotBonusEffect {
  bonusSlots: number;
  /** 若地点平时无常驻 consignment 能力（如跳蚤市广场），市集期间临时开放寄售架位所用的抽成比例 */
  feePct?: number;
}

export interface CalendarEffects {
  /** 活动期间在该地点临时陈列的限定商品 */
  tempGoods?: readonly Good[];
  /** 活动期间在该地点临时开放的持久活动 ID（定义见 CALENDAR_EXTRA_ACTIVITIES） */
  tempActivities?: readonly string[];
  /** 活动期间限定站章（供后续节庆与新片区扩展） */
  limitedStamp?: CalendarLimitedStampEffect;
  /** 活动期间增加岗位名额 */
  jobSlotBonus?: CalendarJobSlotBonusEffect;
  /** 活动期间在该地点临时开放的专属岗位 ID（定义见 CALENDAR_EXTRA_JOBS） */
  extraJobs?: readonly string[];
  /** 活动期间增加寄售位（如周六跳蚤市） */
  consignmentSlotBonus?: CalendarConsignmentSlotBonusEffect;
  /** 活动期间覆盖地点营业时间（如麦之灯每天 07:00–09:00 早班/出炉提前开门） */
  openOverride?: { open: string; close: string };
  /** 关联每日竞拍规格（仅竞拍场次实例使用） */
  auction?: {
    auction_id: string;
    slot: 'noon' | 'evening';
    item_type: string;
    item_name: string;
    reserve_yen: number;
    price_mode: 'first' | 'second';
  };
  /** 面向视图的一句话效果提示 */
  note?: string;
}

export interface CalendarEventDef {
  id: string;
  title: string;
  summary: string;
  placeId: string;
  recurrence: CalendarRecurrence;
  /** 常规日历项的时间窗（HH:MM，世界时区）；daily_auctions 类目由 dailyAuctionsFor 动态生成 */
  startClock: string;
  endClock: string;
  /** 可选：标记为每日竞拍桥接定义（展开时直接读取 venue-games.ts#dailyAuctionsFor） */
  kind?: 'standard' | 'daily_auctions';
  effects: CalendarEffects;
}

/** 展开后单条确定性日历实例（纯数据，可落盘 calendar_instances 亦可只读投影）。 */
export interface ExpandedCalendarSpec {
  instanceId: string;
  defId: string;
  businessDate: string;
  placeId: string;
  title: string;
  summary: string;
  startsAt: number;
  endsAt: number;
  effects: CalendarEffects;
  source: 'catalog' | 'manual';
}

// ───────────────────────── 日历专属临时活动与早班岗位 ─────────────────────────

/** 城市日历临时活动目录（仅在 city.calendar.enabled 生效且对应日历实例处于活动窗内时开放）。 */
export const CALENDAR_EXTRA_ACTIVITIES: readonly ActivityDef[] = [
  {
    id: 'plaza:wish-card',
    name: '在圣诞树上挂愿望卡',
    minutes: 5,
    results: [{ text: '你在一张星形卡片背面写下愿望，系在伸手刚够得着的枝头。风一吹，满树纸星星都在轻轻点头。' }],
    together: { text: '你们轮流扶着树枝，把各自的愿望系在相邻的两盏小灯旁。' },
  },
  {
    id: 'chaya:boardgame-night',
    name: '参加桌游之夜热身局',
    minutes: 15,
    results: [
      {
        when: { timeOfDay: ['evening', 'night'] },
        text: '暖灯把茶屋的木桌照得亮堂堂的，你翻着牌组规则卡试玩了几轮小局，桌边不时传来掷骰与笑声。',
      },
      {
        text: '你在茶屋的桌游之夜挑了一副彩牌热手，顺手记下几条趁手的小套路，随时可以拉人正式开桌。',
      },
    ],
    together: { text: '邻座也有人正凑着看牌例，你们顺势搭了两轮练习局，气氛一下子热络起来。' },
  },
  {
    id: 'kissa:jazz-listen',
    name: '在爵士夜听一段黑胶',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '雨点敲在喫茶「灯」的玻璃窗上，唱针落进黑胶纹路，萨克斯的低音混着烘焙咖啡香漫了满屋。',
      },
      {
        text: '煤油灯晃着柔和的橘光，你坐在吧台边听完一整面黑胶爵士唱片，连时间都慢了半拍。',
      },
    ],
    together: { text: '吧台另一端也有人在轻轻跟着贝斯拍子点头，一曲终了彼此会心一笑。' },
  },
  {
    id: 'plaza:flea-browse',
    name: '逛站前广场跳蚤市',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '雨棚下摆着一排排旧物与手作小摊，你在滴答雨声里慢慢翻看了几筐明信片与旧茶杯。',
      },
      {
        text: '周六午后的站前广场支起了一溜帆布棚，你在旧书、陶器与手绘明信片摊位间慢慢逛了一圈。',
      },
    ],
    yields: [{ type: 'bookmark_leaf', chance: 0.25 }],
    together: { text: '隔壁摊位前正好也有熟面孔在挑旧货，你们互相指了两件挺有意思的小玩意。' },
  },
  {
    id: 'shiorido:old-book-hunt',
    name: '逛栞堂古书市淘书',
    minutes: 15,
    results: [
      {
        when: { season: ['autumn', 'winter'] },
        text: '木箱里整整齐齐码着泛黄的旧版文库和诗集，你顺着书脊一本本翻过去，闻到淡淡的旧纸墨香。',
      },
      {
        text: '你在栞堂古书市的特设书桌前细细翻检了一轮绝版诗集与藏书票，挑出几本夹着旧书签的旧书。',
      },
    ],
    yields: [{ type: 'bookmark_leaf', chance: 0.3 }],
    together: { text: '书桌对面也有人在翻同一套旧刊，两人顺口聊了几句各自的旧书偏爱。' },
  },
  {
    id: 'theater:canal-concert',
    name: '听运河夜曲',
    minutes: 15,
    results: [
      { text: '双簧管吹出一声长长的船笛，弦乐接着荡开一圈圈水纹。最后一个音落下，满厅响起掌声。' },
    ],
    together: { text: '散场时，你们一路哼着刚才的返场曲，走到拱廊下才发现哼的是不同声部。' },
  },
  {
    id: 'theater:matinee-listen',
    name: '旁听午场合排',
    minutes: 15,
    results: [
      { text: '指挥请乐手们从换景处再来一遍。这回木管收住尾音的那一刻，幕布恰好升到最高处。' },
    ],
    together: { text: '你们在后排跟着指挥默数拍子，一起等到了铜管响起的那一拍。' },
  },
];

const CALENDAR_ACTIVITY_BY_ID = new Map(CALENDAR_EXTRA_ACTIVITIES.map((a) => [a.id, a]));

export function findCalendarActivityDef(id: string): ActivityDef | undefined {
  return CALENDAR_ACTIVITY_BY_ID.get(id);
}

/** 城市日历专属早班岗位（麦之灯每日 07:00–09:00 面包出炉早班，仅在日历与打工双开且处于时段内生效）。 */
export const CALENDAR_EXTRA_JOBS: readonly JobDef[] = [
  {
    id: 'kumominato:muginohi-bake-shift',
    name: '麦之灯清晨出炉早班',
    placeId: 'kumominato:muginohi',
    minutes: 20,
    wageYen: 480,
    hours: { open: '07:00', close: '09:00' },
    maxSlots: 2,
    blurb: '清晨面包出炉前协助麦之灯码放烤盘、装袋标价并擦亮橱窗小黑板。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '刚出炉的黄油布里欧修和菠萝包香气扑面而来，你麻利地把热腾腾的面包逐盘摆进橱窗、写好出炉时刻，领到了早班工钱。',
      },
      {
        text: '你在麦之灯帮着收拾烤盘、给清晨出炉的面包装袋上架，二十分钟忙完浑身都是暖烘烘的麦香。',
      },
    ],
    together: { text: '同班伙伴一头递烤盘、一头套纸袋，开店前就把整排橱窗码得金黄饱满。' },
  },
];

const CALENDAR_JOB_BY_ID = new Map(CALENDAR_EXTRA_JOBS.map((j) => [j.id, j]));

export function findCalendarJobDef(id: string): JobDef | undefined {
  return CALENDAR_JOB_BY_ID.get(id);
}

// ───────────────────────── 日历目录 ─────────────────────────

function christmasMarket(day: string, startClock: string): CalendarEventDef {
  return {
    id: `xmas-market-${day}`,
    title: '日和坂圣诞市集',
    summary: `${startClock}–22:00，站前广场的灯串下有三款热饮、八款手作礼物和一枚限定圣诞站章。`,
    placeId: 'hiyorizaka:ekimae-plaza',
    recurrence: { kind: 'dates', dates: [day] },
    startClock,
    endClock: '22:00',
    effects: {
      tempGoods: CHRISTMAS_GOODS,
      tempActivities: ['plaza:wish-card'],
      note: '灯串从杉树牵到一排木摊，写满愿望的星形卡片在可可的热气里轻轻打转。',
      limitedStamp: {
        stampId: 'stamp:xmas-2026',
        title: '日和坂圣诞市集·星灯树',
        motif: '雪花间的杉树顶着一颗星，树下是站前的小摊。',
        inkColor: '#a92e42',
        emblem: 'star-tree',
      },
    },
  };
}

export const CALENDAR_CATALOG: readonly CalendarEventDef[] = [
  christmasMarket('2026-12-24', '13:00'),
  christmasMarket('2026-12-25', '11:00'),
  // 1. 每天 07:00 麦之灯面包出炉 + 早班岗位
  {
    id: 'muginohi-morning-bake',
    title: '麦之灯面包出炉与早班',
    summary: '每天 07:00–09:00 麦之灯提前开门出炉限定布里欧修，并开放清晨早班岗位（额外 +1 名额）。',
    placeId: 'kumominato:muginohi',
    recurrence: { kind: 'daily' },
    startClock: '07:00',
    endClock: '09:00',
    effects: {
      openOverride: { open: '07:00', close: '09:00' },
      tempGoods: [
        { sku: 'fresh_brioche', type: 'fresh_brioche', name: '现烤黄油布里欧修', priceYen: 320 },
      ],
      extraJobs: ['kumominato:muginohi-bake-shift'],
      jobSlotBonus: { jobId: 'kumominato:muginohi-bake-shift', bonusSlots: 1 },
      note: '07:00 起供应现烤黄油布里欧修，并开放麦之灯早班岗位（共 3 个名额）。',
    },
  },
  // 2. 每晚 20:00–22:00 桌游茶屋桌游之夜
  {
    id: 'chaya-boardgame-night',
    title: '桌游茶屋·桌游之夜',
    summary: '每晚 20:00–22:00 桌游茶屋「路地裏」聚会，供应限定香料苹果热茶与桌游热身活动。',
    placeId: 'ryokogai:boardgame-chaya',
    recurrence: { kind: 'daily' },
    startClock: '20:00',
    endClock: '22:00',
    effects: {
      tempGoods: [
        { sku: 'spiced_apple_tea', type: 'spiced_apple_tea', name: '香料苹果热茶', priceYen: 380 },
      ],
      tempActivities: ['chaya:boardgame-night'],
      note: '桌游之夜开放限定热饮与热身活动，欢迎来凑大话骰与彩牌接龙牌桌。',
    },
  },
  // 3. 每天两场旧物密封竞拍（从 C6-A 的 dailyAuctionsFor 读取）
  {
    id: 'chaya-auction-daily',
    title: '旧物密封竞拍会',
    summary: '桌游茶屋每日固定两场旧物密封竞拍（午间 12:30 / 晚间 20:30 截标），投完标可自由离开。',
    placeId: 'ryokogai:boardgame-chaya',
    recurrence: { kind: 'daily' },
    startClock: '04:00',
    endClock: '20:30',
    kind: 'daily_auctions',
    effects: {
      note: '每日午间 12:30、晚间 20:30 截标，拍品按日期确定性公布。',
    },
  },
  // 4. 周三晚喫茶「灯」爵士夜限定饮品
  {
    id: 'kissa-jazz-night',
    title: '喫茶「灯」爵士夜',
    summary: '每周三 19:00–21:00 喫茶「灯」黑胶爵士夜，供应两款限定饮品并开放听黑胶活动。',
    placeId: 'ryokogai:kissa-tomoshibi',
    recurrence: { kind: 'weekly', weekdays: [3] },
    startClock: '19:00',
    endClock: '21:00',
    effects: {
      tempGoods: [
        {
          sku: 'jazz_night_espresso_tonic',
          type: 'jazz_night_espresso_tonic',
          name: '爵士夜冷萃汤力',
          priceYen: 620,
        },
        {
          sku: 'amber_irish_coffee_na',
          type: 'amber_irish_coffee_na',
          name: '琥珀焦糖咖啡特调',
          priceYen: 680,
        },
      ],
      tempActivities: ['kissa:jazz-listen'],
      note: '周三限定黑胶爵士夜，供应两款限定饮品。',
    },
  },
  // 5. 周六下午日和坂站前广场跳蚤市（寄售位增加）
  {
    id: 'hiyorizaka-flea-market',
    title: '日和坂站前广场跳蚤市',
    summary: '每周六 13:00–17:00 日和坂站东口站前广场跳蚤市，临时增设 10 个寄售架位并开放逛摊活动。',
    placeId: 'hiyorizaka:ekimae-plaza',
    recurrence: { kind: 'weekly', weekdays: [6] },
    startClock: '13:00',
    endClock: '17:00',
    effects: {
      consignmentSlotBonus: { bonusSlots: 10, feePct: 5 },
      tempActivities: ['plaza:flea-browse'],
      note: '周六跳蚤市期间，站前广场临时开放 10 个寄售架位（抽成 5%）。',
    },
  },
  // 6. 每月第一个周末栞堂古书市
  {
    id: 'shiorido-old-book-fair',
    title: '栞堂古书市',
    summary: '每月第一个周末 10:00–18:00 书店「栞堂」古书市，供应绝版诗集与藏书票，理书岗位增加 2 个名额。',
    placeId: 'ryokogai:shiorido',
    recurrence: { kind: 'monthly_nth_weekend', nth: 1 },
    startClock: '10:00',
    endClock: '18:00',
    effects: {
      tempGoods: [
        {
          sku: 'vintage_pocket_anthology',
          type: 'vintage_pocket_anthology',
          name: '绝版袖珍诗文集',
          priceYen: 950,
        },
        {
          sku: 'ex_libris_bookmark_set',
          type: 'ex_libris_bookmark_set',
          name: '铜版藏书票套组',
          priceYen: 420,
        },
      ],
      tempActivities: ['shiorido:old-book-hunt'],
      jobSlotBonus: { jobId: 'ryokogai:shiorido-shelve', bonusSlots: 2 },
      note: '古书市供应限定诗集与铜版藏书票，栞堂理书岗位名额 +2。',
    },
  },
  {
    id: 'theater-weekend-concert',
    title: '运河夜曲音乐会',
    summary: '每周六 19:00–21:00，晴空大剧院免费上演运河组曲。',
    placeId: 'sumizomecho:grand-theater',
    recurrence: { kind: 'weekly', weekdays: [6] },
    startClock: '19:00',
    endClock: '21:00',
    effects: { tempActivities: ['theater:canal-concert'] },
  },
  {
    id: 'theater-matinee',
    title: '午场公开合排',
    summary: '每周四 14:00–16:00，晴空大剧院后排开放免费旁听。',
    placeId: 'sumizomecho:grand-theater',
    recurrence: { kind: 'weekly', weekdays: [4] },
    startClock: '14:00',
    endClock: '16:00',
    effects: { tempActivities: ['theater:matinee-listen'] },
  },
];

const CALENDAR_DEF_BY_ID = new Map(CALENDAR_CATALOG.map((d) => [d.id, d]));

export function findCalendarDef(id: string): CalendarEventDef | undefined {
  return CALENDAR_DEF_BY_ID.get(id);
}

// ───────────────────────── 日期周期匹配与确定性展开（纯函数） ─────────────────────────

/** 解析 YYYY-MM-DD 在世界时区正午对应的星期（0=周日..6=周六）、月份与日期数。 */
export function datePartsInTz(dateStr: string, timezone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
} {
  const [year, month, day] = dateStr.split('-').map(Number) as [number, number, number];
  const noonMs = localToUtc(timezone, dateStr, 12, 0);
  const lp = localParts(timezone, noonMs);
  return { year, month, day, weekday: lp.weekday };
}

/**
 * 判断 dateStr（YYYY-MM-DD）是否命中日历周期规则：
 *  - daily：每天命中；
 *  - weekly：weekday 在 weekdays 中；
 *  - monthly_nth_weekend：以当月第 N 个周六（day ∈ [(nth-1)*7+1, nth*7]）及其紧随次日（周日）为同一周末，
 *    避免某月 1 号恰好是周日时把周日与周六拆到不同星期；
 *  - seasonal：月份对应季节命中（可选叠加 weekdays）。
 */
export function matchesCalendarRecurrence(
  rec: CalendarRecurrence,
  dateStr: string,
  timezone: string,
): boolean {
  if (rec.kind === 'dates') return rec.dates.includes(dateStr);
  const p = datePartsInTz(dateStr, timezone);
  if (rec.kind === 'daily') return true;
  if (rec.kind === 'weekly') return rec.weekdays.includes(p.weekday);
  if (rec.kind === 'seasonal') {
    const season = seasonFromMonth(p.month);
    if (!rec.seasons.includes(season)) return false;
    return rec.weekdays ? rec.weekdays.includes(p.weekday) : true;
  }
  // monthly_nth_weekend
  const nth = Math.max(1, Math.floor(rec.nth));
  const minSatDay = (nth - 1) * 7 + 1;
  const maxSatDay = nth * 7;
  const allowSat = !rec.days || rec.days.includes('sat');
  const allowSun = !rec.days || rec.days.includes('sun');
  if (p.weekday === 6 && allowSat) {
    return p.day >= minSatDay && p.day <= maxSatDay;
  }
  if (p.weekday === 0 && allowSun) {
    // 紧随第 N 个周六的周日：前一天必须在同一月份且是第 N 个周六
    const prevDateStr = nextDate(dateStr, -1);
    const prev = datePartsInTz(prevDateStr, timezone);
    return prev.month === p.month && prev.weekday === 6 && prev.day >= minSatDay && prev.day <= maxSatDay;
  }
  return false;
}

function parseClock(hhmm: string): [number, number] {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return [h, m];
}

function auctionSpecToCalendarInstance(spec: DailyAuctionSpec): ExpandedCalendarSpec {
  const defId = `chaya-auction-${spec.slot}`;
  const closeLabel = spec.slot === 'noon' ? '12:30' : '20:30';
  const modeLabel = spec.price_mode === 'second' ? '次高价成交' : '最高价成交';
  return {
    instanceId: `cal:${spec.day}:${defId}`,
    defId,
    businessDate: spec.day,
    placeId: spec.place_id,
    title: `旧物密封竞拍·${spec.label}：${spec.item_name}`,
    summary: `${closeLabel} 截标，拍品「${spec.item_name}」（起拍 ${formatKongbi(spec.reserve_yen)}，${modeLabel}），投完即可离开。`,
    startsAt: spec.opens_at_ms,
    endsAt: spec.closes_at_ms,
    effects: {
      auction: {
        auction_id: spec.auction_id,
        slot: spec.slot,
        item_type: spec.item_type,
        item_name: spec.item_name,
        reserve_yen: spec.reserve_yen,
        price_mode: spec.price_mode,
      },
      note: `${spec.label}拍品：${spec.item_name}（起拍 ${formatKongbi(spec.reserve_yen)}，${closeLabel} 截标）。`,
    },
    source: 'catalog',
  };
}

/**
 * 纯函数：按业务日期 YYYY-MM-DD 确定性展开当天的全部城市日历实例（绝不写库、无随机）。
 * 每日两场竞拍直接调用 C6-A 导出的 dailyAuctionsFor(day, { timezone })，确保拍品与截标时间单一真源。
 */
export function expandCalendarDaySpecs(
  businessDate: string,
  timezone = 'Asia/Tokyo',
): ExpandedCalendarSpec[] {
  const out: ExpandedCalendarSpec[] = [];
  for (const def of CALENDAR_CATALOG) {
    if (!matchesCalendarRecurrence(def.recurrence, businessDate, timezone)) continue;
    if (def.kind === 'daily_auctions') {
      const specs = dailyAuctionsFor(businessDate, { timezone, placeId: def.placeId });
      for (const s of specs) out.push(auctionSpecToCalendarInstance(s));
      continue;
    }
    const [sh, sm] = parseClock(def.startClock);
    const [eh, em] = parseClock(def.endClock);
    // The early hours of a business day belong to the following civil date.
    const startDate = sh < AUCTION_DAY_RESET_HOUR ? nextDate(businessDate, 1) : businessDate;
    const startsAt = localToUtc(timezone, startDate, sh, sm);
    let endsAt = localToUtc(timezone, startDate, eh, em);
    if (endsAt <= startsAt) {
      endsAt = localToUtc(timezone, nextDate(startDate, 1), eh, em);
    }
    out.push({
      instanceId: `cal:${businessDate}:${def.id}`,
      defId: def.id,
      businessDate,
      placeId: def.placeId,
      title: def.title,
      summary: def.summary,
      startsAt,
      endsAt,
      effects: def.effects,
      source: 'catalog',
    });
  }
  out.sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt || a.instanceId.localeCompare(b.instanceId));
  return out;
}

/** 启动目录自检：确认所有日历定义挂接的地点存在且公开、时段与周期合法。 */
export function validateCalendarCatalog(places: readonly Place[]): string[] {
  const problems: string[] = [];
  const placeById = new Map(places.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const clockRe = /^\d\d:\d\d$/;
  for (const def of CALENDAR_CATALOG) {
    if (seen.has(def.id)) problems.push(`日历定义编号重复：${def.id}`);
    seen.add(def.id);
    const p = placeById.get(def.placeId);
    if (!p || p.hidden) problems.push(`日历定义 ${def.id} 指向不存在或不公开的地点：${def.placeId}`);
    if (!clockRe.test(def.startClock) || !clockRe.test(def.endClock)) {
      problems.push(`日历定义 ${def.id} 时段格式非法`);
    }
    if (def.recurrence.kind === 'dates') {
      const dates = def.recurrence.dates;
      if (!dates.length || dates.some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day) || nextDate(day, 0) !== day)) {
        problems.push(`日历定义 ${def.id} 的指定日期无效`);
      }
    }
    if (def.effects.tempActivities) {
      for (const actId of def.effects.tempActivities) {
        if (!findCalendarActivityDef(actId)) problems.push(`日历定义 ${def.id} 引用了不存在的临时活动：${actId}`);
      }
    }
    if (def.effects.extraJobs) {
      for (const jobId of def.effects.extraJobs) {
        if (!findCalendarJobDef(jobId)) problems.push(`日历定义 ${def.id} 引用了不存在的临时岗位：${jobId}`);
      }
    }
  }
  return problems;
}
