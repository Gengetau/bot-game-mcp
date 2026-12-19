/**
 * 晴空都 V2.3（§4.3 / AD-2）：持久活动内容目录（纯数据与纯函数）。
 *
 * 与 catalog.ts / apparel-catalog.ts 一致：不读数据库、不取当前时间、不自带随机源，
 * 所有时段/天气/季节文案挑选由运行时传入 c.rng 与求值切面（按 activity.ends_at 计算）。
 *
 * 首批共 12 条活动，全部挂在现有地点与 42 间私有住处的 { kind: 'activities', ids } 能力上：
 *  - 不发钱（防刷）；
 *  - 偶尔产出无价小物品（河边的石头、押花、海玻璃、干叶书签），可送人或摆在家里的陈设位；
 *  - 同处同做且时间有重叠时，双方结果各多一句 together.text 并记一次「遇到过」。
 */
import type { Rng } from '../core/rng.js';

export type ActivityKind = 'do' | 'job' | 'craft';
export type ActivityStatus = 'running' | 'completed' | 'interrupted';
export type ActivityTimeOfDay = 'morning' | 'afternoon' | 'evening' | 'night';
export type ActivitySeason = 'spring' | 'summer' | 'autumn' | 'winter';

export interface ActivityCond {
  timeOfDay?: readonly ActivityTimeOfDay[];
  rain?: boolean;
  breezy?: boolean;
  season?: readonly ActivitySeason[];
  /** 桌游茶屋当前是否有进行中/凑桌中的牌桌 */
  hasActiveTable?: boolean;
}

export interface ActivityResultEntry {
  when?: ActivityCond;
  text: string;
}

export interface ActivityYieldDef {
  type: string;
  /** 0..1 的掉落概率，结算时经 c.rng 判定 */
  chance: number;
}

/** V2-PLAN §4.3 活动定义接口 */
export interface ActivityDef {
  id: string;
  name: string;
  /** 默认时长（分钟，5–30） */
  minutes: number;
  /** 可选时长区间 [min, max]（如站前广场等人 10–30 分） */
  minutesRange?: readonly [number, number];
  /** 开始时收取的费用（空币，如日和汤泡汤 520 空币） */
  costYen?: number;
  /** 开始时须随身持有的物品类型（如喫茶「灯」读书要带文库本） */
  needsItem?: string;
  /** 发起前的环境条件（如河岸活动要求不下雨） */
  when?: ActivityCond;
  /** 做完得到的写好文案，按时段/天气/季节/场况条件匹配并经 c.rng 挑选 */
  results: readonly ActivityResultEntry[];
  /** 偶尔得到的小东西 */
  yields?: readonly ActivityYieldDef[];
  /** 有别人同时在同一处做同一件事（时间有重叠）时，双方多得到的一句 */
  together?: { text: string };
}

export interface ActivityEvalContext {
  timeOfDay: ActivityTimeOfDay;
  season: ActivitySeason;
  rain: boolean;
  breezy: boolean;
  hasActiveTable: boolean;
  /** 在自己家做活动时的窗景描述（用于替换 {window} 占位） */
  windowView?: string;
}

/** 私有住处统一的居家活动 ID 列表（看窗外、休息） */
export const HOME_ACTIVITY_IDS: readonly string[] = ['home:window', 'home:rest'];

/** 活动偶尔产出的小物品类型（不发钱、可送人、可存箱、可摆上家里陈设位） */
export const ACTIVITY_YIELD_ITEM_TYPES = [
  'river_stone',
  'pressed_flower',
  'sea_glass',
  'bookmark_leaf',
] as const;

export const ACTIVITIES: readonly ActivityDef[] = [
  // ── 1. 浮光川河岸：看河（15 分，不下雨） ──
  {
    id: 'fukogawa:watch-river',
    name: '看河',
    minutes: 15,
    when: { rain: false },
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '清晨的浮光川水面飘着一层薄亮的光，水鸟贴着桥墩掠过去，远岸的电车声隔着风传来，显得很轻。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的风顺着堤坡吹过来，河面碎开一片片白光，你在栏杆边站了一会儿，看水流慢悠悠绕过桥脚。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '夕阳把远处的铁桥染成暖橘色，河面跟着慢慢暗下去，水面映出第一排点亮的岸边路灯。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜里的河堤很安静，对岸住家的窗灯倒映在深蓝色的水面上，随着水波轻轻晃成一条条细光。',
      },
      {
        when: { season: ['spring'] },
        text: '春风吹过堤岸草坡，河面浮着几片飘落的花瓣，沿着水流慢慢漂向铁桥那边。',
      },
      {
        when: { season: ['autumn'] },
        text: '秋天的河风清爽了不少，芦苇在堤边沙沙作响，河水比夏天显得更清透。',
      },
      {
        when: { season: ['winter'] },
        text: '冬日的河面泛着清冷的银光，呼出的白气很快散在风里，看着缓缓流过的水，心也静了下来。',
      },
      {
        text: '你在浮光川河岸停了一会儿，听着水声与远处桥上的电车声，把这一小段时间慢慢看完了。',
      },
    ],
    yields: [{ type: 'river_stone', chance: 0.25 }],
    together: { text: '不远处的堤边也有人正静静看着河面，风吹过来时，彼此远远点头致意了一下。' },
  },

  // ── 2. 浮光川河岸：沿河散步（20 分，不下雨） ──
  {
    id: 'fukogawa:stroll',
    name: '沿河散步',
    minutes: 20,
    when: { rain: false },
    results: [
      {
        when: { timeOfDay: ['morning'] },
        text: '沿着河堤慢慢走了一个来回，草叶上还带着朝露，迎面吹来的风让人清醒不少。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '踩着河岸碎石与步道往前散步，斜照的阳光把影子拉长在草坡上，不知不觉就走了二十分钟。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '伴着傍晚逐渐铺开的晚霞沿河散步，归巢的水鸟排成一列掠过铁桥，步伐也跟着慢了下来。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '路灯把河堤步道照成安静的一条带子，夜风吹散了白天的疲意，脚步声在水声旁边显得格外轻。',
      },
      {
        when: { season: ['spring'] },
        text: '堤岸边新绿和零星花瓣一路相伴，走过铁桥下时，风里带着淡淡的草木味。',
      },
      {
        when: { season: ['summer'] },
        text: '夏风从宽阔的河面吹上来，堤上比街巷里凉快许多，走完一圈整个人舒展了不少。',
      },
      {
        when: { season: ['autumn'] },
        text: '枯黄的草叶与秋风擦过裤脚，远处的天色高而干净，沿着河岸慢慢走完了一整段步道。',
      },
      {
        when: { season: ['winter'] },
        text: '缩着脖子沿着河堤快步走了一圈，微凉的风吹得双颊发热，脚步轻快了许多。',
      },
      {
        text: '你沿着浮光川的堤岸不紧不慢地走了一段路，听着风声和水流声，心情舒缓了下来。',
      },
    ],
    yields: [
      { type: 'river_stone', chance: 0.2 },
      { type: 'pressed_flower', chance: 0.2 },
    ],
    together: { text: '同一段河堤上有人和你步调相近地走过，擦肩时轻轻打了个照面。' },
  },

  // ── 3. 喫茶「灯」：读书（20 分，须带文库本） ──
  {
    id: 'kissa:read',
    name: '读书',
    minutes: 20,
    needsItem: 'paperback',
    results: [
      {
        when: { rain: true },
        text: '雨点敲在喫茶「灯」的玻璃窗上，吧台后飘来烘豆香气，你在暖黄灯光下安安静静读完了好几节。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '上午的店里还很清静，阳光落在木桌一角，翻动纸页的声音与瓷杯轻碰的声音格外契合。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后窝在墙边小桌读了一段文库本，墙上的老煤油灯影影绰绰，时间不知不觉滑过去二十分钟。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '窗外街色暗下来，室内的黄灯亮得更暖，你合上书页时，连指尖都沾上了店里淡淡的咖啡香。',
      },
      {
        when: { season: ['winter'] },
        text: '店里暖烘烘的，玻璃窗起了一层薄雾，就着暖光静静读完一章，心里踏实得很。',
      },
      {
        when: { season: ['autumn'] },
        text: '秋日午后的空气微凉干燥，纸页翻动起来脆生生的，你在「灯」的小桌前一口气读进去了不少。',
      },
      {
        text: '你在喫茶「灯」的角落摊开文库本，在咖啡香和轻轻的翻页声里安稳地读了一阵子。',
      },
    ],
    yields: [{ type: 'bookmark_leaf', chance: 0.15 }],
    together: { text: '邻桌也有人正低头读着书，各自翻页的节奏像是一种安静的默契。' },
  },

  // ── 4. 喫茶「灯」：看街（10 分） ──
  {
    id: 'kissa:watch-street',
    name: '看街',
    minutes: 10,
    results: [
      {
        when: { rain: true },
        text: '隔着挂满水珠的玻璃窗看外面，一把把透明雨伞在棱光街的巷口晃过，倒映着霓虹与招牌微光。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '靠窗坐着看早间的街道，开铺拉门声与赶电车的脚步声一阵阵掠过，店里却像慢了半拍。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的街景被外墙反光照得亮堂堂的，提着书袋和面包袋的路人慢慢走过窗前。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚的棱光街亮起成片柔光，你隔着玻璃看人来人往，像在看一段没有台词的短片。',
      },
      {
        text: '你坐在喫茶「灯」窗边发了十分钟呆，把门外经过的脚步与光影都看在了眼里。',
      },
    ],
    together: { text: '窗边另一张桌也有人望着街外发呆，视线交错时各自笑了一下。' },
  },

  // ── 5. 南棱光公园：长椅上坐一会儿（10 分，下雨时文字不同） ──
  {
    id: 'minami-park:bench',
    name: '长椅上坐一会儿',
    minutes: 10,
    results: [
      {
        when: { rain: true },
        text: '细雨把公园的草坪洗得发亮，你撑伞在屋檐边的湿润长椅旁歇了十分钟，听着雨滴落在树叶上的沙沙声。',
      },
      {
        when: { rain: false, timeOfDay: ['morning'] },
        text: '清晨的草坪还没坐满人，阳光斜穿过楼间缝隙落在木长椅上，微风吹来很舒坦。',
      },
      {
        when: { rain: false, timeOfDay: ['afternoon'] },
        text: '你在草坪边的长椅坐了十分钟，看云影在楼群外墙间缓慢移动，难得什么也不用想。',
      },
      {
        when: { rain: false, timeOfDay: ['evening'] },
        text: '傍晚的公园凉风阵阵，四周高楼一扇扇亮起灯来，草坪边渐渐多了散步歇脚的人。',
      },
      {
        when: { rain: false, timeOfDay: ['night'] },
        text: '入夜后的南棱光公园格外清净，路灯照着一小块草地，坐上一会儿整个人都放松下来。',
      },
      {
        when: { rain: false, season: ['spring'] },
        text: '暖融融的春风拂过草坪，树影在脚边轻轻晃动，长椅晒得微温。',
      },
      {
        when: { rain: false, season: ['autumn'] },
        text: '几片干爽的落叶滚过脚边，秋日晴空下坐在公园长椅上，风里透着清甜的空气。',
      },
      {
        text: '你在南棱光公园的长椅上静静坐了十分钟，喘了口气，再起身时觉得轻快了不少。',
      },
    ],
    yields: [{ type: 'pressed_flower', chance: 0.25 }],
    together: { text: '旁边另一条长椅上也有人正安静歇脚，彼此在微风里共度了这一小段空闲。' },
  },

  // ── 6. 云港南口露台步道：看船（15 分，有海风时文字不同） ──
  {
    id: 'terrace:watch-ships',
    name: '看船',
    minutes: 15,
    results: [
      {
        when: { breezy: true, rain: false },
        text: '海风阵阵拂过云港南口露台，衣角被吹得猎猎作响，远方空中泊位的飞艇与港湾船影在气流里稳稳移动。',
      },
      {
        when: { breezy: true, rain: true },
        text: '带着水汽的海风斜吹过露台栏杆，雨幕里的飞艇航灯一闪一闪，显得整座云港格外辽阔。',
      },
      {
        when: { rain: true },
        text: '细雨笼着云港上空，飞艇与下方的电车列群在雾气里缓慢穿梭，航标灯在灰白天空里亮得很清晰。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '晨光洒在云港露台，早班飞艇缓缓离港，脚下的轨道一列接一列驶进车站，城市正热闹起来。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的云层厚薄相间，你在露台栏杆旁看着飞艇缓缓靠泊，又看着下一艘驶向天际。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '晚霞把云港天际线染成绯金色，飞艇船身泛着柔和反光，航灯与街灯一齐点亮。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜色下的云港像一座悬浮的灯海，飞艇拖着细碎的航灯无声滑过楼顶，看得人一时移不开眼。',
      },
      {
        text: '你在云港南口露台扶着栏杆看了一阵往来飞艇与进站电车，视野跟着开阔起来。',
      },
    ],
    yields: [{ type: 'sea_glass', chance: 0.2 }],
    together: { text: '同一段露台栏杆旁也有人正抬头看船，一起望见一艘飞艇缓缓驶过头顶。' },
  },

  // ── 7. 书店「栞堂」：站着翻书（10 分，营业时间由地点控制） ──
  {
    id: 'shiorido:browse',
    name: '站着翻书',
    minutes: 10,
    results: [
      {
        when: { rain: true },
        text: '外头下着雨，栞堂里却干爽安静，你在楼梯转角的推荐架前随手翻了几本文库本，纸墨味让人安心。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '刚开店不久的栞堂书架排得齐齐整整，你顺着店员手写推荐卡一路翻过去，记下了两本有意思的书名。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后站在二楼窗边的旧书架前慢慢翻书，偶尔在夹缝里看到前人留下的淡淡折角。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '打烊前的栞堂暖灯柔和，你在书架间安静翻了十分钟书，手指掠过一排排微微发温的书脊。',
      },
      {
        when: { season: ['autumn'] },
        text: '秋日逛书店格外合适，你在古书架前停了十分钟，把几张手写推荐卡从头到尾读了一遍。',
      },
      {
        text: '你在书店「栞堂」的书架间站着翻了十分钟书，虽然没急着买下，心里却多了几分满足。',
      },
    ],
    yields: [{ type: 'bookmark_leaf', chance: 0.2 }],
    together: { text: '同一排书架另一头也有人在安静翻书，偶尔听见彼此轻轻放回书本的声音。' },
  },

  // ── 8. 日和坂站东口站前广场：等人（10–30 分，默认 15 分） ──
  {
    id: 'plaza:wait',
    name: '等人',
    minutes: 15,
    minutesRange: [10, 30],
    results: [
      {
        when: { rain: true },
        text: '你在站前广场檐下收着伞等了一阵，听着检票口不断涌出的脚步声与雨声混在一起。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '早间的站前广场人流一阵阵涌出站口，你站在显眼的路标旁耐心等完这段时间。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的广场阳光宽敞，长椅上三三两两坐着歇脚的街坊，你不紧不慢地等了一会儿。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚的日和坂站前最热闹，出站的人群拎着晚饭食材各自散入坡道，你在广场灯下静静守了一阵。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜里的站前广场安静了不少，只有列车进站的广播偶尔传来，你吹着晚风等完了这一段。',
      },
      {
        text: '你在日和坂站东口站前广场安稳地等了一阵，看着出站的人流来了又散。',
      },
    ],
    together: { text: '广场另一侧也有人在等人，隔着人流相视一笑，各自又看了一眼出站口。' },
  },

  // ── 9. 桌游茶屋「路地裏」：摆棋谱 / 看棋（15 分，按是否有牌桌切文案） ──
  {
    id: 'chaya:kifu',
    name: '摆棋谱 / 看棋',
    minutes: 15,
    results: [
      {
        when: { hasActiveTable: true },
        text: '茶屋里正开着一桌热闹的局，你端着茶在一旁静静看棋观战，听骰盅轻叩与落牌的清脆声响，不知不觉看了十五分钟。',
      },
      {
        when: { hasActiveTable: false, rain: true },
        text: '雨天巷子很安静，茶屋暂时还没凑起牌桌；你在原木桌上慢慢摆开一副棋谱，顺手等有没有路人推门进来凑桌。',
      },
      {
        when: { hasActiveTable: false, timeOfDay: ['evening', 'night'] },
        text: '暖灯把茶屋的木纹照得很温润，你在空桌边摆着棋谱推演了几步，随时欢迎推门而入的搭子。',
      },
      {
        when: { hasActiveTable: false },
        text: '茶屋这会儿刚好清静，你在原木桌上独自摆了一局棋谱消磨时间，也顺便留了个让人搭话凑桌的空位。',
      },
      {
        text: '你在桌游茶屋「路地裏」的暖灯下静静待了十五分钟，木门帘外偶尔传来巷子里的脚步声。',
      },
    ],
    together: { text: '同一间茶屋里有人和你一起对着棋盘聊了两句落子思路，气氛一下子熟络了不少。' },
  },

  // ── 10. 钱汤「日和汤」：泡汤（30 分，520 空币，营业时间与周四公休由地点控制） ──
  {
    id: 'hiyoriyu:soak',
    name: '泡汤',
    minutes: 30,
    costYen: 520,
    results: [
      {
        when: { rain: true },
        text: '外头正下着雨，日和汤里却热气腾腾；泡在清亮的热水里舒展完肩背，听着屋顶落雨声，浑身暖透了。',
      },
      {
        when: { season: ['winter'] },
        text: '寒冬里浸进日和汤温热的池水，一路走来的凉意瞬间化开；泡足半小时出来，连指尖都是暖的。',
      },
      {
        when: { season: ['summer'] },
        text: '温热的池水洗去了夏天的黏腻，冲完凉水走出浴池，吹到番台外的微风简直再惬意不过。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '刚开门不久的汤池人还不算多，高窗透进斜斜的天光落在白气里，悠闲地泡完了半小时。',
      },
      {
        when: { timeOfDay: ['evening', 'night'] },
        text: '夜色里的日和汤蒸腾着白雾，泡完半小时走到番台旁，整个人像卸下了一天的疲惫。',
      },
      {
        text: '你在钱汤「日和汤」舒舒服服泡了三十分钟热水，走出来时步子都轻快了不少。',
      },
    ],
    together: { text: '池边也遇上了同来泡汤的街坊，热气氤氲里互相寒暄了一句「今天的水温刚好」。' },
  },

  // ── 11. 自己家：看窗外（10 分，文字随窗景、天气、时段、季节变） ──
  {
    id: 'home:window',
    name: '看窗外',
    minutes: 10,
    results: [
      {
        when: { rain: true },
        text: '雨点斜斜打在玻璃上，你靠在窗边看了一会儿外头的{window}，雨雾把远近轮廓都晕柔了。',
      },
      {
        when: { timeOfDay: ['morning'], rain: false },
        text: '晨光透进屋里，你在窗边静静望了十分钟外头的{window}，新的一天正慢慢铺开。',
      },
      {
        when: { timeOfDay: ['afternoon'], rain: false },
        text: '午后室内很安静，你拉开窗帘看着窗外的{window}，光影在地板上缓缓挪动了一小格。',
      },
      {
        when: { timeOfDay: ['evening'], rain: false },
        text: '暮色漫过来时，窗外的{window}渐渐亮起零星灯火，你在自家窗前看完了整段黄昏。',
      },
      {
        when: { timeOfDay: ['night'], rain: false },
        text: '夜深后屋里只留一盏柔灯，窗外的{window}沉在安稳的夜色里，让人心里特别静。',
      },
      {
        when: { season: ['spring'] },
        text: '春风吹过窗沿，窗外的{window}透着清新的浅亮色，你在家看了十分钟风景。',
      },
      {
        when: { season: ['winter'] },
        text: '窗玻璃微凉，屋里却很暖和，你隔着玻璃静静看了一会儿冬日里的{window}。',
      },
      {
        text: '你在自己家窗前站了十分钟，看着窗外的{window}，心里平静下来。',
      },
    ],
  },

  // ── 12. 自己家：休息（30 分，文字随窗景、天气、时段、季节变） ──
  {
    id: 'home:rest',
    name: '休息',
    minutes: 30,
    results: [
      {
        when: { rain: true },
        text: '听着窗外细密的雨声，你安心窝在家里休息了半小时，醒神时雨幕后的{window}依旧安静。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '晨光透过窗帘洒进来，你在屋里舒舒服服小憩了三十分钟，望一眼窗外的{window}，精神恢复了不少。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后在自己家静静歇了半小时，窗外是熟悉的{window}，不紧不慢地养足了精神。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚回到屋里歇了半小时，睁眼时窗外的{window}已染上暮色，整个人松弛了下来。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜里在安静的屋里踏实休整了三十分钟，窗外{window}灯影稀疏，疲惫散去了大半。',
      },
      {
        when: { season: ['winter'] },
        text: '冬日在暖洋洋的屋里裹着毯子歇了半小时，窗外的{window}清冷而安静，格外惬意。',
      },
      {
        when: { season: ['summer'] },
        text: '避开外头的热气在家里小憩了三十分钟，醒来时望见窗外的{window}，心头一阵清凉。',
      },
      {
        text: '你在自己家里安安静静休息了三十分钟，窗外的{window}一直陪着，整个人焕然一新。',
      },
    ],
  },

  // ── Wave 1 云港飞艇栈桥：看飞艇起降（15 分） ──
  {
    id: 'skyport:watch-airships',
    name: '看飞艇起降',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '你站在候船廊的挑檐下避雨，看系留塔顶的橙色引航灯在雨雾里一明一暗，一艘飞艇贴着低云稳稳靠上泊位。',
      },
      {
        when: { breezy: true, rain: false },
        text: '高空海风呼呼穿过系留塔的钢架，飞艇调整着艇身迎风起航，缆索松开的轻响和风声叠在一起格外痛快。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '晨光把飞艇银白色的气囊照得透亮，头班艇从系留塔缓缓离泊，影子一路滑过云港高处的栈桥栏杆。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后晴空很高，飞艇在蓝白云层间慢悠悠转弯进港，地勤打出的旗语与微弱的引擎低鸣让人看出了神。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '晚霞把系留塔染成暖金色，飞艇点亮一圈泊港航灯缓缓降落，远近光影连成一片高空港口的风景。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜色里的系留塔亮起成排引导灯，飞艇悬在深蓝夜空下安静靠泊，灯带映在栈桥护栏上微微发亮。',
      },
      {
        when: { season: ['winter'] },
        text: '冬日高处的空气格外通透，飞艇离港后缩成天边一点银光，站在栈桥上看完整段起降，心里也跟着明朗起来。',
      },
      {
        text: '你在云港飞艇栈桥栏杆边停了一会儿，看系留塔前飞艇一来一往起降靠泊，把高空港口的节奏慢慢看完了。',
      },
    ],
    together: { text: '栏杆旁也有人正抬头看着飞艇缓缓靠泊，起降信号灯亮起时，彼此心照不宣地笑了一下。' },
  },

  // ── Wave 1 云港飞艇栈桥：候船廊听街头演奏（15 分） ──
  {
    id: 'skyport:listen-buskers',
    name: '候船廊听街头演奏',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '街头乐手躲进候船廊南侧避雨，木吉他声混着檐外沙沙的雨声在长廊里回荡，听得人舍不得挪步。',
      },
      {
        when: { timeOfDay: ['evening'], breezy: true },
        text: '傍晚的晚风掠过候船廊南侧，街头乐手拉起轻快的弦乐，琴声随风飘向看海的观景台，围听的旅人轻轻打起拍子。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '夕阳斜照进候船廊南侧，街头乐手支起谱架奏起温和的旋律，琴音和远处飞艇靠泊的铃声刚好合拍。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '清晨的候船廊还很清静，一位背着琴盒的乐手正在南侧廊柱边调音试弹，零碎的音阶清亮得像刚洗过的风。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后阳光斜落在候船廊的长椅上，南侧角落传出舒缓的指弹吉他声，等艇的旅人们跟着放慢了脚步。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '夜灯下的候船廊南侧仍留着一支安安静静的慢板吉他曲，音符顺着海风飘散，把一天的奔波都熨平了。',
      },
      {
        when: { season: ['autumn'] },
        text: '清爽的秋风穿过候船廊柱间，街头乐手换上了一首略带怀旧感的小调，在暮色和海风里显得格外动人。',
      },
      {
        text: '你在候船廊南侧挑了张长椅坐下，听着街头乐手的演奏与过客轻缓的脚步声，安稳地歇了一刻钟。',
      },
    ],
    together: { text: '候船廊的长椅边也有人靠着柱子静静听着同一支曲子，一曲终了时你们一起轻轻鼓了掌。' },
  },

  // ── Wave 1 云港飞艇栈桥：观景台看海（15 分） ──
  {
    id: 'skyport:watch-sea',
    name: '观景台看海',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '细雨从栈桥观景台外斜飘过港湾，海面与低云融成一片柔和的银灰色，远方的灯标在雨幕里安静闪烁。',
      },
      {
        when: { breezy: true, rain: false },
        text: '带着微咸气息的海风迎面吹上高处观景台，下方海面滚起细碎的白浪，云影在水面上飞快掠过。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '清晨的海面泛着浅金色碎光，从高处观景台望出去，整片港湾和水天相接的边线都清清楚楚。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后的海色蓝得发亮，栈桥观景台视野极开阔，能看清海面缓缓划过的航迹和漂在半空的云团。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '落日把远海铺成一条长长的橘红光带，海风里还隐约飘来候船廊那头的弦乐，站在栏杆边心里一片开阔。',
      },
      {
        when: { timeOfDay: ['night'] },
        text: '入夜后的海面沉进深蓝里，只有港湾航标与远处岸灯排成细细的光点，高处的海风凉爽而宁静。',
      },
      {
        when: { season: ['summer'] },
        text: '夏日海面亮得耀眼，高处观景台的风却比街面凉快得多，吹着海风发了一会儿呆，暑气全散了。',
      },
      {
        text: '你在栈桥尽头的观景台凭栏看了一会儿海，听着高空的风声，把整片港湾的辽阔都收进了眼底。',
      },
    ],
    yields: [{ type: 'sea_glass', chance: 0.2 }],
    together: { text: '观景台栏杆的另一端也有人凭风眺望着海面，海风拂过时，彼此远远点头打了个招呼。' },
  },

  // ── Wave 1 花房与爵士黑胶行：试听一张爵士黑胶（15 分） ──
  {
    id: 'flower-jazz:listen-vinyl',
    name: '试听爵士黑胶',
    minutes: 15,
    results: [
      {
        when: { rain: true },
        text: '雨点轻敲在玻璃花房顶棚上，耳机里的萨克斯与唱针底噪轻轻叠在一起，花叶的清香散了满屋。',
      },
      {
        when: { timeOfDay: ['morning'] },
        text: '上午的光斜斜穿过拱廊玻璃洒在唱片架上，你放下一张轻快的钢琴三重奏，听完一面时连呼吸都慢了下来。',
      },
      {
        when: { timeOfDay: ['afternoon'] },
        text: '午后店里不吵，你靠在花架旁的木凳上听完半张老爵士，细碎的暖光在尤加利叶间晃来晃去。',
      },
      {
        when: { timeOfDay: ['evening'] },
        text: '傍晚暖灯亮起，低沉的贝斯线与切花桶里的淡香混成一片，你安安静静听完了这一整面黑胶。',
      },
      {
        text: '你挑了一张爵士黑胶放上试听唱机，在花草气息与温润的唱针声里舒舒服服听满了十五分钟。',
      },
    ],
    yields: [{ type: 'pressed_flower', chance: 0.15 }],
    together: { text: '隔壁试听位也有人戴着耳机轻轻打拍子，翻面时彼此冲手里的唱片封套会心一笑。' },
  },

  // ── Wave 1 第二批：浮光川北岸赛艇库（随河岸雨天关闭）与东坡展望茶亭 ──
  {
    id: 'boathouse:watch-rowing',
    name: '看晨练划艇',
    minutes: 15,
    when: { rain: false },
    results: [
      { when: { timeOfDay: ['morning'] }, text: '一声短哨，八支桨同时没入晨雾下的河水，艇尾拖出两道笔直的银线。' },
      { when: { breezy: true }, text: '逆风的一段，艇上的口令隔几拍才飘到耳边，桨叶却始终起落得整齐。' },
      { text: '你倚着栈桥看赛艇绕过浮标。艇影钻到桥下好一会儿，余波才拍上脚边的石阶。' },
    ],
    together: { text: '旁边的人也在默数桨声，数到转弯那一下，你们同时停了下来。' },
  },
  {
    id: 'boathouse:skip-stones',
    name: '打水漂',
    minutes: 10,
    when: { rain: false },
    results: [
      { when: { timeOfDay: ['evening'] }, text: '你挑了片薄石子沿晚霞的倒影打出去，一连跳了几下，水花都染成了橘红色。' },
      { when: { breezy: true }, text: '等一阵风过去，你贴着刚平下来的水面甩出石片，最后一跳落在了涟漪上。' },
      { text: '你在背水的石阶上蹲低身子，手腕一抖，扁石子在浅湾里点出一串小圆圈。' },
    ],
    together: { text: '两串水漂在浅湾里交错，你们各自报了个数，又笑着替对方挑了块薄石片。' },
  },
  {
    id: 'teahouse:telescope',
    name: '望远镜眺望',
    minutes: 10,
    results: [
      { when: { rain: true }, text: '远处的桥隐进雨幕，你把镜头调近，正好看清坡道上两把花伞擦肩而过。' },
      { when: { timeOfDay: ['morning'] }, text: '早班车驶过铁桥，你跟着最后一节车厢转动镜筒，一直看到它消失在树梢后。' },
      { text: '你慢慢拧动调焦轮，铁桥的铆钉一颗颗清晰起来，横梁上还站着一只白鸟。' },
    ],
  },
  {
    id: 'teahouse:tea-rest',
    name: '茶座小憩',
    minutes: 20,
    results: [
      { when: { rain: true }, text: '你把茶盏拢在掌心，听着檐角的雨水一滴滴落进石钵，直到茶温刚好。' },
      { when: { timeOfDay: ['afternoon'] }, text: '你靠着竹椅闭了会儿眼，再睁眼时，茶盏的影子已经越过桌上的木节。' },
      { text: '你在靠栏的茶座歇了歇，慢慢喝完一盏清茶，坡下的屋顶一层层铺到河边。' },
    ],
    together: { text: '同桌的人把茶壶轻轻推到中间，两个人轮流添茶，一起看云影移过坡顶。' },
  },
  {
    id: 'observatory:skyline',
    name: '辨认天际线',
    minutes: 15,
    results: [
      { when: { rain: true }, text: '雨滴沿窗滑过，远处的高楼隐进云里，你从白雾下认出了蜿蜒的铁道。' },
      { text: '你比着窗边的全景图，从海湾一路数到河上的桥，终于找到了常坐的那班电车。' },
    ],
  },
  {
    id: 'mirror-plaza:clouds',
    name: '看水镜流云',
    minutes: 10,
    results: [
      { when: { timeOfDay: ['evening'] }, text: '暮色落进浅池，双塔亮起的灯把水里的云染成了金边。' },
      { text: '风把塔影揉成碎片，你在池边等了一会儿，水里又现出整片天空。' },
    ],
  },
  {
    id: 'theater:rehearsal',
    name: '旁听弦乐排练',
    minutes: 25,
    results: [
      { when: { rain: true }, text: '雨点在天窗上敲着轻拍，弦乐四重奏从慢板又合了一遍。' },
      { text: '大提琴先起了个头，几把小提琴依次接上。散场走到廊下，你还记得那段旋律。' },
    ],
  },
  {
    id: 'kohakutei:paper-boat',
    name: '在书角折纸舟',
    minutes: 15,
    results: [
      { when: { timeOfDay: ['night'] }, text: '你把纸舟放到窗沿，玻璃映出一艘小船，仿佛正驶向对岸的灯火。' },
      { text: '你照着书角的图样折好一只纸舟，和窗台上那一排小船并肩停靠。' },
    ],
  },
];

const ACTIVITY_BY_ID = new Map<string, ActivityDef>(ACTIVITIES.map((a) => [a.id, a]));

/** 生态 C2 公开沙龙对应的 V2.3 持久活动模板（不挂在普通地点 activities 能力上，由沙龙开场作业统一拉起）。 */
export const SALON_ACTIVITY_DEFS: readonly ActivityDef[] = [
  {
    id: 'salon:reading',
    name: '沙龙读书会',
    minutes: 60,
    minutesRange: [30, 120],
    results: [
      { text: '大家轮流翻开带来的段落，交换了彼此记下的批注，这一场读书会在轻松的翻页声里告一段落。' },
    ],
    together: { text: '几位同场来客把各自的摘抄凑在一块儿聊到散场，意犹未尽。' },
  },
  {
    id: 'salon:boardgame',
    name: '沙龙桌游局',
    minutes: 60,
    minutesRange: [30, 120],
    results: [
      { text: '几轮有来有往的对局收官，桌上的牌与骰子慢慢收齐，这一场桌游局画上了句点。' },
    ],
    together: { text: '同桌的几位互相复盘了最后几手，笑声散在傍晚的空气里。' },
  },
  {
    id: 'salon:walk',
    name: '沙龙散步',
    minutes: 60,
    minutesRange: [30, 120],
    results: [
      { text: '沿着街巷与风景慢慢走完约定的一段路，吹着晴空都的风聊了一路，散步沙龙圆满结束。' },
    ],
    together: { text: '一路并肩同行的人在散场前互相记下了刚才路过的小店与风景。' },
  },
  {
    id: 'salon:tea',
    name: '沙龙茶会',
    minutes: 60,
    minutesRange: [30, 120],
    results: [
      { text: '热茶与点心慢慢见底，杯盏之间聊完了这一段闲话时光，茶会顺利散场。' },
    ],
    together: { text: '同席的几位端着余温未散的茶杯，各自记下了今天聊起的趣闻。' },
  },
  {
    id: 'salon:craft-swap',
    name: '沙龙手作交换',
    minutes: 60,
    minutesRange: [30, 120],
    results: [
      { text: '摊开各自带来的小物件与手账细细赏看交换，手作交换沙龙在满足的氛围里结束。' },
    ],
    together: { text: '大家彼此夸赞着手里的得意小作品，约定下次带着新收获再聚。' },
  },
];

const SALON_ACTIVITY_BY_ID = new Map<string, ActivityDef>(SALON_ACTIVITY_DEFS.map((a) => [a.id, a]));

export function findActivityDef(id: string): ActivityDef | undefined {
  return ACTIVITY_BY_ID.get(id) ?? SALON_ACTIVITY_BY_ID.get(id);
}

/** 判定单个 ActivityCond 是否满足给定切面。 */
export function matchesActivityCond(cond: ActivityCond | undefined, ctx: ActivityEvalContext): boolean {
  if (!cond) return true;
  if (cond.timeOfDay && cond.timeOfDay.length > 0 && !cond.timeOfDay.includes(ctx.timeOfDay)) return false;
  if (cond.season && cond.season.length > 0 && !cond.season.includes(ctx.season)) return false;
  if (cond.rain !== undefined && cond.rain !== ctx.rain) return false;
  if (cond.breezy !== undefined && cond.breezy !== ctx.breezy) return false;
  if (cond.hasActiveTable !== undefined && cond.hasActiveTable !== ctx.hasActiveTable) return false;
  return true;
}

function condSpecificity(cond: ActivityCond | undefined): number {
  if (!cond) return 0;
  let score = 0;
  if (cond.timeOfDay && cond.timeOfDay.length > 0) score += 1;
  if (cond.season && cond.season.length > 0) score += 1;
  if (cond.rain !== undefined) score += 1;
  if (cond.breezy !== undefined) score += 1;
  if (cond.hasActiveTable !== undefined) score += 1;
  return score;
}

/**
 * 按时段/天气/季节/场况从 ActivityDef.results 中挑选最贴合的结果文字（同分走 c.rng）。
 * 纯函数，不读库，不调 Date.now()/Math.random()。
 */
export function pickActivityResultText(def: ActivityDef, ctx: ActivityEvalContext, rng: Rng): string {
  const matched = def.results.filter((r) => matchesActivityCond(r.when, ctx));
  const pool = matched.length > 0 ? matched : def.results;
  let bestScore = -1;
  let best: ActivityResultEntry[] = [];
  for (const entry of pool) {
    const score = condSpecificity(entry.when);
    if (score > bestScore) {
      bestScore = score;
      best = [entry];
    } else if (score === bestScore) {
      best.push(entry);
    }
  }
  const chosen = best[rng.int(best.length)]!;
  const view = ctx.windowView?.trim() || '街景';
  return chosen.text.replaceAll('{window}', view);
}

/** 依据小时数（0..23）归类时段。 */
export function timeOfDayFromHour(hour: number): ActivityTimeOfDay {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  return 'night';
}

/** 依据月份（1..12）归类季节。 */
export function seasonFromMonth(month: number): ActivitySeason {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

/**
 * 目录自检（由 catalog.ts validateCatalog() 调用）：
 *  - 校验活动编号唯一、时长合法、必须有兜底文案、needsItem 与 yields 均存在于 ITEM_TYPES；
 *  - 校验所有地点声明的 { kind: 'activities', ids } 引用的活动编号均已定义且非空。
 */
export function validateActivitiesCatalog(
  places: readonly { id: string; capabilities: readonly { kind: string; ids?: readonly string[] }[] }[],
  hasItemType: (type: string) => boolean,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const a of ACTIVITIES) {
    if (!a.id || !/^[a-z0-9-]+:[a-z0-9-]+$/.test(a.id)) {
      problems.push(`活动编号格式不对：${a.id}`);
    }
    if (seen.has(a.id)) problems.push(`活动编号重复：${a.id}`);
    seen.add(a.id);
    if (!a.name.trim()) problems.push(`活动 ${a.id} 缺少名称`);
    if (!Number.isInteger(a.minutes) || a.minutes < 5 || a.minutes > 60) {
      problems.push(`活动 ${a.id} 默认时长不合法：${a.minutes}`);
    }
    if (a.minutesRange) {
      const [min, max] = a.minutesRange;
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 5 || max < min || max > 60) {
        problems.push(`活动 ${a.id} 时长区间不合法`);
      } else if (a.minutes < min || a.minutes > max) {
        problems.push(`活动 ${a.id} 默认时长不在 minutesRange 内`);
      }
    }
    if (a.costYen !== undefined && (!Number.isInteger(a.costYen) || a.costYen < 0)) {
      problems.push(`活动 ${a.id} 费用不是非负整数`);
    }
    if (a.needsItem && !hasItemType(a.needsItem)) {
      problems.push(`活动 ${a.id} 依赖的物品类型不存在：${a.needsItem}`);
    }
    if (!a.results || a.results.length === 0) {
      problems.push(`活动 ${a.id} 缺少结果文案`);
    } else if (!a.results.some((r) => !r.when)) {
      problems.push(`活动 ${a.id} 缺少无条件兜底结果文案`);
    }
    if (a.yields) {
      for (const y of a.yields) {
        if (!hasItemType(y.type)) problems.push(`活动 ${a.id} 的产出物品类型不存在：${y.type}`);
        if (typeof y.chance !== 'number' || !Number.isFinite(y.chance) || y.chance <= 0 || y.chance > 1) {
          problems.push(`活动 ${a.id} 的产出概率不合法：${y.type}=${y.chance}`);
        }
      }
    }
  }
  for (const p of places) {
    for (const cap of p.capabilities) {
      if (cap.kind !== 'activities') continue;
      if (!Array.isArray(cap.ids) || cap.ids.length === 0) {
        problems.push(`地点 ${p.id} 的 activities 能力缺少活动编号`);
        continue;
      }
      const localSeen = new Set<string>();
      for (const id of cap.ids) {
        if (!ACTIVITY_BY_ID.has(id)) problems.push(`地点 ${p.id} 引用了未定义的活动：${id}`);
        if (localSeen.has(id)) problems.push(`地点 ${p.id} 重复挂载活动：${id}`);
        localSeen.add(id);
      }
    }
  }
  return problems;
}
