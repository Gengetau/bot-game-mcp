/**
 * 晴空都 V2.5（§4.4 / M2 §3.1）：打工岗位目录（纯数据与纯函数）。
 *
 * 与 catalog.ts / activity-catalog.ts 一致：不读数据库、不取当前时间、不自带随机源。
 * 数值与岗位配置对齐 docs/city/V2-PLAN.md §4.4，并包含 Wave 1 第 4 块花房与爵士黑胶行两个岗位：
 *  - 岗位通过地点的 { kind: 'workplace', jobs: [...] } 能力声明；
 *  - 时长 15–30 分钟、单班报酬 340–750 空币（折合时薪约 1,350–1,500 空币），受每班名额、营业时间、天气与全局小时/日上限约束；
 *  - 完成后由系统账户 sys:jobs 按原因键 work:<activity_id> 结算发薪。
 */
import type { Rng } from '../core/rng.js';
import {
  matchesActivityCond,
  type ActivityCond,
  type ActivityEvalContext,
  type ActivityResultEntry,
} from './activity-catalog.js';
import type { Place } from './catalog.js';

export interface JobHoursWindow {
  open: string;
  close: string;
}

export interface JobDef {
  id: string;
  name: string;
  /** 所属地点 ID（须在对应地点的 { kind: 'workplace', jobs } 中声明） */
  placeId: string;
  /** 单班时长（分钟） */
  minutes: number;
  /** 单班报酬（正整数空币，按原值从 sys:jobs 发放） */
  wageYen: number;
  /** 岗位招工时段（世界时区 HH:MM，左闭右开）；null 表示随地点全天开放 */
  hours: JobHoursWindow | null;
  /** 可选天气/环境前置条件（例如河岸户外岗雨天不招工） */
  when?: ActivityCond;
  /** 该岗每班同时可上岗人数上限 */
  maxSlots: number;
  /** 简短岗位说明（给视图和 world_query what="jobs" 看） */
  blurb: string;
  /** 完成后的写好文案，按时段/天气/季节条件匹配并经 c.rng 挑选 */
  results: readonly ActivityResultEntry[];
  /** 有别人同时在同岗上工且时间重叠时，双方多得到的一句 */
  together?: { text: string };
}

export const JOBS_CATALOG: readonly JobDef[] = [
  // ── 1. 日和坂站前便利店：货架补货与伞架整理（20 分钟，450 空币，24h，每班 2 人） ──
  {
    id: 'hiyorizaka:conbini-stock',
    name: '便利店补货与伞架整理',
    placeId: 'hiyorizaka:ekimae-conbini',
    minutes: 20,
    wageYen: 450,
    hours: null,
    maxSlots: 2,
    blurb: '替站前便利店整理冷柜饮料排面、补齐饭团便当并归置门口伞架。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '赶在早高峰前把冷柜里的绿茶和饭团补得整整齐齐，门口的透明伞架也一一摆正，店长顺手递来一张排班结算单。',
      },
      {
        when: { rain: true },
        text: '雨天进店的客人多，你把滴水的伞架擦干、补齐了门口一排透明雨伞，顺带把热饮柜最前排拉满。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '深夜的便利店亮着干净的白灯，你按日期把新到的三明治和关东煮杯依次补上，货架看着清爽利落。',
      },
      {
        text: '你把冷柜饮料和饭团排面补齐，又把收银台旁的小零嘴理顺，二十分钟一晃就到了交班时间。',
      },
    ],
    together: { text: '同班有人搭把手递货箱，两个人一前一后把冷柜和伞架收拾得格外顺手。' },
  },

  // ── 2. 浮光川河岸：步道巡检与花坛照料（15 分钟，340 空币，07:00-18:00，晴/多云，每班 3 人） ──
  {
    id: 'hiyorizaka:riverbank-care',
    name: '河岸步道巡检与花坛照料',
    placeId: 'hiyorizaka:fukogawa-riverbank',
    minutes: 15,
    wageYen: 340,
    hours: { open: '07:00', close: '18:00' },
    when: { rain: false },
    maxSlots: 3,
    blurb: '沿浮光川堤坡巡查步道标牌与长椅，替沿线花坛松土浇水（雨天停工）。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '趁晨风还凉爽，你沿着堤岸给花坛浇透水、把歪掉的步道指示牌扶正，河面上正好掠过几只水鸟。',
      },
      {
        when: { season: ['spring'] },
        text: '你把落在长椅和排水口边的花瓣扫净，又替新栽的花苗松了土，整段河堤看着亮堂了不少。',
      },
      {
        when: { season: ['autumn'] },
        text: '秋风卷着不少落叶，你顺着步道一路清扫并记下两处松动的护栏螺栓，顺利交完巡检表。',
      },
      {
        text: '你沿着浮光川步道走完一轮巡检，替花坛浇水并整理好长椅周边的杂物，领到了今天的津贴。',
      },
    ],
    together: { text: '同班的伙伴分头负责上下游花坛，收工前在桥边核对完巡检表，轻松不少。' },
  },

  // ── 3. 书店「栞堂」：新刊文库本上架与荐书卡整理（25 分钟，580 空币，10:00-20:30，每班 2 人） ──
  {
    id: 'ryokogai:shiorido-shelve',
    name: '新刊上架与荐书卡整理',
    placeId: 'ryokogai:shiorido',
    minutes: 25,
    wageYen: 580,
    hours: { open: '10:00', close: '20:30' },
    maxSlots: 2,
    blurb: '拆箱核对新到文库本、按书目上架，并替窗边展台整理手写荐书卡。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '刚开门的书店弥漫着纸页清香，你拆开新刊纸箱，按作者姓氏把文库本排进木架，顺手换上新的手写荐书卡。',
      },
      {
        when: { rain: true },
        text: '雨声打在玻璃橱窗上，你在屋里不急不忙地核对书目、理平折角的腰封，把新刊展台码得方方正正。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚暖黄灯亮起来时，你刚好把最后一摞文库本归位，连带着把翻乱的诗集区也顺手整理了一遍。',
      },
      {
        text: '你按清单把新到的文库本逐册上架，又把几张卷边的荐书卡重新夹稳，店员笑着结清了工钱。',
      },
    ],
    together: { text: '有人在一旁报书号、你顺手插架，两个人配合着很快把新刊展台理得井井有条。' },
  },

  // ── 4. 喫茶「灯」：虹吸壶擦拭与吧台备杯协助（20 分钟，480 空币，11:00-19:00，每班 2 人） ──
  {
    id: 'ryokogai:kissa-prep',
    name: '吧台备杯与虹吸壶擦拭',
    placeId: 'ryokogai:kissa-tomoshibi',
    minutes: 20,
    wageYen: 480,
    hours: { open: '11:00', close: '19:00' },
    maxSlots: 2,
    blurb: '协助喫茶「灯」擦亮玻璃虹吸壶、温好瓷杯碟并整理吧台豆罐与方糖盅。',
    results: [
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的咖啡香绕着吧台飘，你把洗净的瓷杯碟擦得透亮并排上温杯架，又帮店长补满了方糖盅。',
      },
      {
        when: { rain: true },
        text: '下雨天的喫茶店特别安静，你仔细擦亮几支玻璃虹吸壶，水汽在灯光下映出暖洋洋的光泽。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '趁晚间客人来之前，你把吧台的滤布、奶缸和杯碟全备齐，整排木吧台泛着干净的微光。',
      },
      {
        text: '你跟着店长的节奏把虹吸壶擦净、温好咖啡杯并收整台面，收工时空气里还留着焙煎豆的香气。',
      },
    ],
    together: { text: '吧台里多了一双手递杯擦碟，你们俩默契地避开彼此的动线，备班比平时快了半拍。' },
  },

  // ── 5. 云港站：站厅换乘问询与路线指引协助（30 分钟，750 空币，08:00-21:00，每班 3 人） ──
  {
    id: 'kumominato:station-guide',
    name: '站厅换乘指引协助',
    placeId: 'kumominato:station',
    minutes: 30,
    wageYen: 750,
    hours: { open: '08:00', close: '21:00' },
    maxSlots: 3,
    blurb: '在云港站大厅协助旅客辨认换乘月台、出站口方向与储物柜位置。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '早班人流最密的那半小时，你站在换乘指示牌下连着指明了十来次北环快线和露台出口，嗓子虽干却很有成就感。',
      },
      {
        when: { rain: true },
        text: '雨天在站厅避雨和找出口的旅客格外多，你把各条有顶棚通道和储物柜方向一一指清楚，换来不少道谢。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚的站厅广播此起彼伏，你帮着疏导了几波换乘乘客、补满路线折页架，稳稳干满了三十分钟。',
      },
      {
        text: '你在云港站大厅守完半小时问询岗，替来往旅客指路并整理好引导折页，顺利领到本班酬劳。',
      },
    ],
    together: { text: '站厅两侧都有同伴一起照应人流，忙起来互相打个照面，半小时过得一点不累。' },
  },

  // ── 6. Wave 1 花房与爵士黑胶行：花房打理与鲜花换水（20 分钟，480 空币，10:00-20:30，每班 2 人） ──
  {
    id: 'flower-jazz:florist-care',
    name: '花房打理与鲜花换水',
    placeId: 'ryokogai:east-flower-jazz',
    minutes: 20,
    wageYen: 480,
    hours: { open: '10:00', close: '20:30' },
    maxSlots: 2,
    blurb: '替东侧拱廊花房修剪花茎、更换水桶清水并整理临窗的小盆栽陈列。',
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '玻璃花房里还挂着早露的水汽，你把满天星与尤加利逐束换上清水、斜剪花茎，木架上一下子透出清冽草木香。',
      },
      {
        when: { rain: true },
        text: '雨滴顺着花房天窗滑下来，你在黑胶低吟的萨克斯声里替几桶切花换完水，屋里湿润又安宁。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚暖灯照在花瓣上，你把窗台边的小盆栽擦去浮尘并按高低排好，花房里处处透着柔和光泽。',
      },
      {
        text: '你替花房的鲜花换完清水、修好枯叶并理顺包花纸卷，伴着轻缓爵士乐把这一班轻松做完了。',
      },
    ],
    together: { text: '同班有人一起提水桶、剪花枝，花房里伴着低低的爵士鼓点说说笑笑，很快就收了尾。' },
  },

  // ── 7. Wave 1 花房与爵士黑胶行：黑胶唱片整架与试听区维护（25 分钟，600 空币，10:00-20:30，每班 2 人） ──
  {
    id: 'flower-jazz:vinyl-shelf',
    name: '黑胶整架与试听区维护',
    placeId: 'ryokogai:east-flower-jazz',
    minutes: 25,
    wageYen: 600,
    hours: { open: '10:00', close: '20:30' },
    maxSlots: 2,
    blurb: '按流派与厂牌归位黑胶封套、轻拭试听唱针与耳机，整理推荐唱片架。',
    results: [
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后阳光斜斜落在木质唱片箱上，你把翻乱的冷爵士与波萨诺瓦黑胶逐张归位，又替试听耳机换上了干净耳罩。',
      },
      {
        when: { rain: true },
        text: '雨声和黑胶底噪奇妙地合拍，你细心地用抗静电刷清过几张试听盘，再按厂牌把整排封套码得整整齐齐。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '店里换上温暖的夜色曲单时，你刚好理完最后一箱七寸单曲，顺手把推荐牌擦亮摆回唱机旁。',
      },
      {
        text: '你把黑胶唱片按风格重新排架、检查完试听唱机与防尘罩，二十五分钟收工领到了报酬。',
      },
    ],
    together: { text: '同班伙伴一起挑封套、核对流派标签，两人顺耳听完一整面黑胶，活也干完了。' },
  },
  {
    id: 'shinonome:exchange-desk',
    name: '交易所样品登记',
    placeId: 'shinonome:crystal-exchange',
    minutes: 20,
    wageYen: 480,
    hours: { open: '09:00', close: '18:40' },
    maxSlots: 2,
    blurb: '在连桥接待台核对样品袋上的编号，填好清单，按交接次序排上架。',
    results: [
      { when: { timeOfDay: ['morning'] }, text: '第一批样品送到时，你已经分好了空格，照着签收单逐袋点清。' },
      { text: '你对完最后两张标签，合上登记簿，把整齐的一架样品交给了接班人。' },
    ],
  },
];

const JOB_BY_ID = new Map(JOBS_CATALOG.map((j) => [j.id, j]));

export function findJobDef(id: string): JobDef | undefined {
  return JOB_BY_ID.get(id);
}

/** 查询地点通过 { kind: 'workplace', jobs } 声明的打工岗位定义列表。 */
export function jobsAtPlace(p: Place | undefined): JobDef[] {
  if (!p) return [];
  const cap = p.capabilities.find((c): c is Extract<Place['capabilities'][number], { kind: 'workplace' }> => c.kind === 'workplace');
  if (!cap) return [];
  const out: JobDef[] = [];
  for (const id of cap.jobs) {
    const def = JOB_BY_ID.get(id);
    if (def) out.push(def);
  }
  return out;
}

/** 按 ends_at 的求值切面挑选打工完成文案（规则与 pickActivityResultText 保持一致）。 */
export function pickJobResultText(def: JobDef, ctx: ActivityEvalContext, rng: Rng): string {
  const matched = def.results.filter((r) => r.when !== undefined && matchesActivityCond(r.when, ctx));
  if (matched.length > 0) return matched[rng.int(matched.length)]!.text;
  const fallbacks = def.results.filter((r) => r.when === undefined);
  if (fallbacks.length > 0) return fallbacks[rng.int(fallbacks.length)]!.text;
  return def.results[0]?.text ?? `完成了「${def.name}」。`;
}

function validClock(hhmm: string): boolean {
  if (!/^\d\d:\d\d$/.test(hhmm)) return false;
  const h = Number(hhmm.slice(0, 2));
  const m = Number(hhmm.slice(3, 5));
  return h >= 0 && h < 24 && m >= 0 && m < 60;
}

/** 启动目录自检：校验所有打工岗位与地点 workplace 能力声明双向一致、数值合法。 */
export function validateJobsCatalog(places: readonly Place[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const placeById = new Map(places.map((p) => [p.id, p]));
  const referenced = new Set<string>();

  for (const job of JOBS_CATALOG) {
    if (seen.has(job.id)) problems.push(`打工岗位编号重复：${job.id}`);
    seen.add(job.id);
    if (!job.name.trim()) problems.push(`打工岗位 ${job.id} 缺少名称`);
    if (!job.blurb.trim()) problems.push(`打工岗位 ${job.id} 缺少说明`);
    if (!Number.isInteger(job.minutes) || job.minutes < 10 || job.minutes > 60) {
      problems.push(`打工岗位 ${job.id} 时长须为 10–60 分钟整数`);
    }
    if (!Number.isInteger(job.wageYen) || job.wageYen <= 0) {
      problems.push(`打工岗位 ${job.id} 报酬须为正整数空币`);
    }
    if (!Number.isInteger(job.maxSlots) || job.maxSlots < 1 || job.maxSlots > 20) {
      problems.push(`打工岗位 ${job.id} 每班名额须为 1–20 整数`);
    }
    if (job.hours !== null) {
      if (!validClock(job.hours.open) || !validClock(job.hours.close) || job.hours.open === job.hours.close) {
        problems.push(`打工岗位 ${job.id} 招工时段格式不对`);
      }
    }
    if (job.results.length === 0 || !job.results.some((r) => r.when === undefined)) {
      problems.push(`打工岗位 ${job.id} 必须至少含一条无条件兜底完成文案`);
    }
    const p = placeById.get(job.placeId);
    if (!p || p.hidden) {
      problems.push(`打工岗位 ${job.id} 所属地点 ${job.placeId} 不存在或不公开`);
    } else {
      const cap = p.capabilities.find((c): c is Extract<Place['capabilities'][number], { kind: 'workplace' }> => c.kind === 'workplace');
      if (!cap || !cap.jobs.includes(job.id)) {
        problems.push(`打工岗位 ${job.id} 未在地点 ${job.placeId} 的 workplace 能力中声明`);
      }
    }
  }

  for (const p of places) {
    const cap = p.capabilities.find((c): c is Extract<Place['capabilities'][number], { kind: 'workplace' }> => c.kind === 'workplace');
    if (!cap) continue;
    if (cap.jobs.length === 0) {
      problems.push(`地点 ${p.id} 声明了 workplace 能力但岗位列表为空`);
      continue;
    }
    const localSeen = new Set<string>();
    for (const jid of cap.jobs) {
      if (localSeen.has(jid)) problems.push(`地点 ${p.id} 的 workplace 重复挂接岗位 ${jid}`);
      localSeen.add(jid);
      const def = JOB_BY_ID.get(jid);
      if (!def) {
        problems.push(`地点 ${p.id} 的 workplace 挂接了不存在的岗位 ${jid}`);
      } else if (def.placeId !== p.id) {
        problems.push(`地点 ${p.id} 挂接的岗位 ${jid} 实际属于 ${def.placeId}`);
      } else {
        referenced.add(jid);
      }
    }
  }

  for (const job of JOBS_CATALOG) {
    if (!referenced.has(job.id)) {
      problems.push(`打工岗位 ${job.id} 未挂接到任何地点的 workplace 能力`);
    }
  }

  return problems;
}
