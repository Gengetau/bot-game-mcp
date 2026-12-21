/**
 * 晴空都 V2.3（§4.3）：地点现场感描写与熟客（来过 5 次以后）文案变体目录。
 *
 * 纯数据与纯函数：不读数据库、不取时间、不消耗 c.rng；
 * 覆盖全部非隐藏公开地点，旧现场描写保留给街景关闭时使用，
 * 每条现场描写严格单行且 <= 60 字，按时段与天气确定性挑出最贴合的一句。
 */
import { STREET_PERIODS, STREET_SCENES, type StreetPeriod } from './street-scenes.js';
import type { ActivityTimeOfDay } from './activity-catalog.js';
import type { Place } from './catalog.js';
import type { WeatherSnapshot } from './weather.js';

/** 熟客文案切换门槛（仅基于事实来访次数，不打分、不设等级）。 */
export const REGULAR_VISIT_THRESHOLD = 5;

/** 地点现场描写单句上限（Unicode 字符数）。 */
export const MAX_PLACE_ATMOSPHERE_CHARS = 60;

export type WeatherAtmosphereKind = 'clear' | 'cloudy' | 'rain' | 'fog' | 'snow';

export interface PlaceAtmosphereCond {
  timeOfDay?: readonly ActivityTimeOfDay[];
  weather?: readonly WeatherAtmosphereKind[];
  rain?: boolean;
  breezy?: boolean;
}

export interface PlaceAtmosphereEntry {
  when?: PlaceAtmosphereCond;
  text: string;
}

export interface PlaceAtmosphereDef {
  placeId: string;
  /** 按时段与天气匹配的现场一句（至少含一条无条件兜底，每句 <= 60 字） */
  scenes: readonly PlaceAtmosphereEntry[];
  /** 来过五次以后的地点描述变体（仅替换本人视图里的 here.place.blurb） */
  regularBlurb: string;
}

export interface PlaceAtmosphereContext {
  timeOfDay: ActivityTimeOfDay;
  weather: WeatherAtmosphereKind;
  rain: boolean;
  breezy: boolean;
}

export const PLACE_ATMOSPHERES: readonly PlaceAtmosphereDef[] = [
  // ───────────────────────── 日和坂（17 处基础公开地点） ─────────────────────────
  {
    placeId: 'hiyorizaka:station',
    scenes: [
      { when: { rain: true }, text: '检票口外排着收伞的脚步声，地砖上留着一串湿润的鞋印。' },
      { when: { weather: ['fog'] }, text: '站台顶棚外浮着薄雾，发车提示灯在湿凉空气里格外醒目。' },
      { when: { weather: ['snow'] }, text: '列车带进一阵清冷雪气，售货机前的热饮灯亮得暖融融的。' },
      { when: { timeOfDay: ['morning'] }, text: '早班北环快线刚靠站，检票闸机嗒嗒响个不停，晨光斜照进大厅。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的站厅松弛下来，偶尔有人在漂流书角前停步翻两页。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚归家的人流陆续出站，电子站牌映着橘色天光微微发亮。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的站厅空旷安静，只剩自动售货机低低的嗡鸣和报站回声。' },
      { text: '检票口外人流不紧不慢，售货机和漂流书角安静守在角落。' },
    ],
    regularBlurb: '常经过的检票口大厅：你已经不用抬头看指示牌，也清楚热饮售货机和漂流书角在哪一侧。',
  },
  {
    placeId: 'hiyorizaka:ekimae-plaza',
    scenes: [
      { when: { rain: true }, text: '雨水打在站前石砖上溅起细雾，伞面在广场边匆匆擦肩。' },
      { when: { weather: ['snow'] }, text: '细雪轻轻落在长椅扶手上，站前的路灯早早蒙上一层白晕。' },
      { when: { timeOfDay: ['evening'], breezy: true }, text: '傍晚的晚风吹过站前，等人的长椅边人影渐渐聚拢起来。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光刚洒满东口石砖，买完早点的人三三两两从广场边走过。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光落在广场长椅上，几只鸽子贴着地面慢悠悠踱步。' },
      { when: { timeOfDay: ['evening'] }, text: '夕阳把车站玻璃染成暖橙色，长椅边陆续坐满了等人的人。' },
      { when: { timeOfDay: ['night'] }, text: '广场上人声散去，几盏高杆路灯把石砖照得清静明亮。' },
      { text: '东口外的露天小广场，来往的人步履轻快，长椅边偶有歇脚的身影。' },
    ],
    regularBlurb: '熟悉的东口小广场，哪张长椅晒得到下午的太阳、哪边风小，你心里早就有数。',
  },
  {
    placeId: 'hiyorizaka:ekimae-conbini',
    scenes: [
      { when: { rain: true }, text: '门铃响起时带进一阵雨气，门口伞架上的透明雨伞少了一大半。' },
      { when: { timeOfDay: ['morning'] }, text: '晨间的货架刚补满饭团与热茶，自动门一开一合满是赶路人的身影。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后冷饮柜的白光清亮，收银台边散着淡淡的咖啡与关东煮香气。' },
      { when: { timeOfDay: ['evening'] }, text: '下班时分收银台排起短队，保温柜里的热食正冒着暖融融的蒸汽。' },
      { when: { timeOfDay: ['night'] }, text: '深夜店里白灯明亮安静，只有冷柜低响和偶尔响起的进门叮咚声。' },
      { text: '二十四小时亮着灯的站前便利店，冷饮柜与热食台都整整齐齐。' },
    ],
    regularBlurb: '熟悉的站前便利店，进门听见熟悉的提示音，不用绕货架就能直接摸到常买的饮料和简餐。',
  },
  {
    placeId: 'hiyorizaka:fukogawa-riverbank',
    scenes: [
      { when: { rain: true }, text: '雨点密密砸在河面上泛起涟漪，堤坡石阶湿滑发亮。' },
      { when: { weather: ['fog'] }, text: '晨雾贴着浮光川水面缓缓流动，远处的铁桥只剩柔和的轮廓。' },
      { when: { weather: ['snow'] }, text: '薄雪轻覆在堤岸草坡上，清冷的河水静静往南流去。' },
      { when: { timeOfDay: ['evening'], rain: false }, text: '晚霞在水面铺开碎金，河风微凉，远处铁桥偶有电车驶过。' },
      { when: { breezy: true }, text: '河风沿着堤岸长长吹过，草叶齐齐伏低，水面漾起细亮波纹。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨的河堤清新开阔，水面映着淡蓝天色，偶有晨跑的人经过。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光直直照在河面上，堤岸步道开阔明亮，风里带着青草气。' },
      { when: { timeOfDay: ['night'] }, text: '夜色里的河面映着远处桥灯，风声轻轻贴着水岸掠过。' },
      { text: '浮光川堤岸开阔舒展，河水映着天光缓缓向前流淌。' },
    ],
    regularBlurb: '走熟了的浮光川河堤，连哪一段石阶坐着最看得到铁桥、几点风会转凉都记得清清楚楚。',
  },
  {
    placeId: 'hiyorizaka:north-boathouse',
    scenes: [
      { when: { rain: true }, text: '雨点打湿了伸进浮光川的木栈桥，岸边和艇库都挂起了暂停开放的木牌。' },
      { when: { timeOfDay: ['morning'] }, text: '艇库的卷门升到顶，桨架旁传来晨练队员抬艇时短促的口令。' },
      { when: { timeOfDay: ['afternoon'] }, text: '河面反光晃过木桩，几支刚洗好的长桨斜靠在石砌驳岸旁。' },
      { when: { timeOfDay: ['evening'] }, text: '收艇的哨声从桥洞下传回来，余晖只照亮了桨叶的尖端。' },
      { text: '水波拍着驳岸下沿，系在栈桥边的赛艇轻轻碰着软垫。' },
    ],
    regularBlurb: '你知道哪块栈板踩上去会响，也记得驳岸尽头那片最适合打水漂的静水。',
  },
  {
    placeId: 'hiyorizaka:east-teahouse',
    scenes: [
      { when: { rain: true }, text: '雨水从宽檐垂成细帘，亭里的茶座依然干爽，壶嘴冒着热气。' },
      { when: { timeOfDay: ['morning'] }, text: '山坡上的薄雾渐渐散开，望远镜的铜镜筒映出一线晨光。' },
      { when: { timeOfDay: ['afternoon'] }, text: '竹帘把午后的阳光筛成细条，正落在摊开的茶亭芳名帖上。' },
      { when: { timeOfDay: ['evening'] }, text: '山影爬上东坡，亭下的人转着望远镜寻找第一盏桥灯。' },
      { text: '檐下茶香很淡，从栏边望去，层层屋顶一直铺到浮光川。' },
    ],
    regularBlurb: '靠栏那把竹椅还在老地方，你熟门熟路地落座，伸手就能摸到茶壶的藤把。',
  },
  {
    placeId: 'hiyorizaka:bookshop',
    scenes: [
      { when: { rain: true }, text: '玻璃门外雨丝细密，店里纸墨味和暖黄灯光让人忍不住多翻两页。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开门的书店清静整齐，门口新刊台上的腰封还带着油墨香。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的书架间偶有翻页轻响，文具架旁有人慢慢试着笔尖。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖灯照亮靠窗书台，归途顺路进店看书的人多了一些。' },
      { when: { timeOfDay: ['night'] }, text: '打烊前的书店安静下来，卷帘门外的街灯在玻璃上拉出细影。' },
      { text: '车站拐角的小书店安安静静，新刊台和文具架摆得紧凑整齐。' },
    ],
    regularBlurb: '来熟了的站前小书店，门口新刊每周换的位置你一眼就能看出哪些是刚上架的。',
  },
  {
    placeId: 'hiyorizaka:shotengai',
    scenes: [
      { when: { rain: true }, text: '雨棚下聚着收伞聊天的街坊，炸物铺的油香混着潮湿空气飘开。' },
      { when: { timeOfDay: ['morning'] }, text: '各家店面陆续拉开卷帘门，八百屋前刚码起带露水的新鲜蔬果。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的老街节奏悠闲，食堂门帘轻晃，邻里打招呼的声音此起彼落。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚的商店街最有烟火气，灯笼亮起，鲜鱼摊与炸物铺前热闹非凡。' },
      { when: { timeOfDay: ['night'] }, text: '店铺大多落下卷帘门，只有几盏老式路灯安静照着空荡坡街。' },
      { text: '从站前一路铺到坡脚的老商店街，各家小铺挨挨挤挤透着生活气。' },
    ],
    regularBlurb: '走得滚瓜烂熟的日和通老街，连哪家菜摊下午会摆出当季水果、哪家炸物几点出锅都门儿清。',
  },
  {
    placeId: 'hiyorizaka:bakery',
    scenes: [
      { when: { rain: true }, text: '窗玻璃蒙着一层淡淡水汽，刚烤好的黄油香气把雨天的凉意挡在门外。' },
      { when: { timeOfDay: ['morning'] }, text: '晨间第一炉面包刚出炉，木托盘上热气腾腾，整条坡巷都是麦香。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后靠窗两张小桌洒着柔光，甜面包的奶油香在木框店里散开。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚面包架空了一大半，剩下几只热乎菠萝包在暖灯下泛着金黄。' },
      { when: { timeOfDay: ['night'] }, text: '木框玻璃门后已经熄灯，空气里还残留着一丝淡淡的烘烤麦香。' },
      { text: '坡道半腰的木框小面包房里，烤炉的暖意与黄油香总是轻轻绕着人。' },
    ],
    regularBlurb: '熟门熟路的小麦坡面包房，听见木门铃铛一响，你下意识就先望向靠窗那两张小桌。',
  },
  {
    placeId: 'hiyorizaka:ramen-shop',
    scenes: [
      { when: { rain: true }, text: '掀起潮湿的藏青暖帘，扑面而来的热汤白气瞬间把雨意驱散。' },
      { when: { weather: ['snow'] }, text: '雪天里吧台后汤锅滚得正旺，推门进来浑身立刻暖了起来。' },
      { when: { timeOfDay: ['morning'] }, text: '还没到午市开锅，门帘后隐约传来熬汤与切葱的准备声。' },
      { when: { timeOfDay: ['afternoon'] }, text: '吧台前坐着埋头吃面的客人，捞面沥水的声响利落又熟悉。' },
      { when: { timeOfDay: ['evening'] }, text: '晚市灯笼暖暖亮着，窄门面里飘出浓郁的酱油汤底与叉烧香气。' },
      { when: { timeOfDay: ['night'] }, text: '夜色沉下来，暖帘透出一格暖黄灯光，宵夜热汤的香气仍在飘散。' },
      { text: '藏青暖帘后蒸汽袅袅，吧台里的热汤锅始终咕嘟咕嘟响着。' },
    ],
    regularBlurb: '吃熟了的「坂の湯气」，掀开藏青暖帘坐上吧台，连筷筒和辣椒油摆在哪边都不用找。',
  },
  {
    placeId: 'hiyorizaka:sento',
    scenes: [
      { when: { rain: true }, text: '屋外雨声淅沥，砖烟囱下热气腾腾，泡完一身湿冷都能散个干净。' },
      { when: { weather: ['snow'] }, text: '冷空气里砖烟囱冒出白汽，掀帘进去便是一室温暖清润的水汽。' },
      { when: { timeOfDay: ['morning'] }, text: '上午澡堂还没开池，砖砌烟囱静静立在晴空下，门前扫得干干净净。' },
      { when: { timeOfDay: ['afternoon'] }, text: '刚过三点开池不久，头汤清亮温热，番台旁的冰牛奶柜冷气十足。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚街坊陆续拎着小篮子过来，水声和木桶轻碰的回响透着松弛。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的暖帘透出温和灯光，泡完澡走出门，晚风吹在颈侧格外清爽。' },
      { text: '老式砖砌烟囱下的街坊澡堂，池水清亮，空气里散着淡淡皂香。' },
    ],
    regularBlurb: '常来泡汤的「日和汤」，番台前打个照面，泡完顺手从冷柜拿瓶冰牛奶已成习惯。',
  },
  {
    placeId: 'hiyorizaka:supermarket',
    scenes: [
      { when: { rain: true }, text: '入口摆着一排伞套架，明亮的灯光下生鲜货架显得格外暖和干净。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开店的蔬果区水汽清新，货架通道宽敞安静，推车轮声轻快。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的超市清静舒心，冷藏柜微微送着凉风，广播放着轻快小调。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚收银台前聚起下班采买的街坊，熟食与生鲜区最热闹。' },
      { when: { timeOfDay: ['night'] }, text: '晚间的货架安静整洁，只剩零星晚归的人提着小篮子慢慢挑菜。' },
      { text: '住宅区主路旁的生鲜超市明亮宽敞，蔬果与日用货架一排排码得齐整。' },
    ],
    regularBlurb: '逛熟了的街坊超市，从生鲜蔬果到调料粮油，每条通道哪一层放什么你闭着眼都找得到。',
  },
  {
    placeId: 'hiyorizaka:konbini',
    scenes: [
      { when: { rain: true }, text: '雨幕里的便利店像坡上一格白灯笼，门口伞架旁滴答落着水珠。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨的坡上便利店清爽明亮，刚送到的三明治与牛奶整齐排满冷柜。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后坡道安安静静，推门进去迎面一阵凉爽空调风和淡淡饭团香。' },
      { when: { timeOfDay: ['evening'] }, text: '夕阳斜照在坡上店窗，放学路过和归家顺手买饮料的人进进出出。' },
      { when: { timeOfDay: ['night'] }, text: '深夜整条坡道沉睡了，只有这间二十四小时便利店还稳稳亮着白灯。' },
      { text: '日和坂坡上的二十四小时便利店，货架规整，随时亮着安心的灯光。' },
    ],
    regularBlurb: '坡上走熟了的二十四小时便利店，不管白天还是深夜推门进来，店里的灯光和货架都让人踏实。',
  },
  {
    placeId: 'hiyorizaka:park',
    scenes: [
      { when: { rain: true }, text: '雨滴顺着樱木枝叶滑落，空荡的长椅与沙地被洗得色泽深沉。' },
      { when: { weather: ['fog'] }, text: '坡顶薄雾缭绕，樱木枝影隐约，脚下的屋顶若隐若现。' },
      { when: { breezy: true }, text: '坡顶风比山下清亮几分，樱木树冠沙沙作响，枝影在长椅上轻晃。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨阳光穿过樱木洒在长椅上，能清晰望见山下刚醒来的屋檐。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后树荫把石径切成斑驳光影，坐着晒会儿太阳格外惬意。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏时坡下屋顶一盏盏亮起灯火，晚霞正安静铺满西边天际。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的坂上公园静悄悄的，低矮路灯下能望见坡下稀疏的万家灯火。' },
      { text: '坡顶被樱木围起来的小公园清静开阔，长椅正对着坡下的街景。' },
    ],
    regularBlurb: '常来坐会儿的坂上公园，你早就挑定了视野最好、能望见坡下屋顶灯火的那张树荫长椅。',
  },
  {
    placeId: 'hiyorizaka:cafe',
    scenes: [
      { when: { rain: true }, text: '窗外雨珠沿着玻璃慢慢滑落，屋里手冲咖啡的焙香显得更加醇厚。' },
      { when: { timeOfDay: ['morning'] }, text: '刚磨好的咖啡豆香气满屋，晨光斜斜落在靠窗的原木桌面上。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后店里静谧慵懒，偶有瓷杯轻碰声和翻动书页的沙沙声。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚壁灯亮起，蛋糕柜里剩下最后几块现切蛋糕，巷口渐渐暗了下来。' },
      { when: { timeOfDay: ['night'] }, text: '小店已经拉上木门休息，窗帘后透出淡淡暗影，巷口一片宁静。' },
      { text: '通往浮光川巷口的木桌小咖啡店，手冲香气与轻缓音乐交织着。' },
    ],
    regularBlurb: '坐熟了的巷口小咖啡店，推门闻到熟悉的豆香，靠窗那张能看巷口光影的木桌像是老朋友。',
  },
  {
    placeId: 'hiyorizaka:shrine',
    scenes: [
      { when: { rain: true }, text: '雨水打湿了青石阶与朱红鸟居，老樟树叶间落下的水声清越安静。' },
      { when: { weather: ['fog'] }, text: '薄雾绕在朱红鸟居和老樟树干之间，绘马架在静谧中轻轻晃动。' },
      { when: { breezy: true }, text: '一阵清风穿过樟树冠，檐下风铃清脆响起，绘马木牌叮当轻碰。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光从樟树叶隙斜射下来，石阶清爽微凉，风铃声格外清脆。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后社殿前树荫浓密凉爽，绘马架上挂着密密麻麻的手写心愿。' },
      { when: { timeOfDay: ['evening'] }, text: '夕照把朱红鸟居染得深沉，闭门将近，林间鸟鸣渐渐收了声。' },
      { when: { timeOfDay: ['night'] }, text: '夜里神社静默无声，石灯笼微弱的暖光守着樟树影下的石阶。' },
      { text: '樟树影里的安静神社，朱红鸟居与绘马架在石阶尽头静静守候。' },
    ],
    regularBlurb: '爬熟了石阶的日和神社，走到樟树影下听见那串熟悉的风铃声，心便自然静下来。',
  },
  {
    placeId: 'hiyorizaka:library',
    scenes: [
      { when: { rain: true }, text: '窗外河岸树影在雨中摇曳，两层阅览室里安安静静只有翻书声。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨阅览室明亮整洁，阳光透过高窗落在木桌和刚归架的书脊上。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后靠窗位坐着安静读书的人，河岸绿意在玻璃外轻轻晃动。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚台灯一盏盏亮起，窗外天色渐深，书架间更显沉静。' },
      { when: { timeOfDay: ['night'] }, text: '闭馆后的图书馆灯火熄灭，大窗映着浮光川畔静谧的夜色。' },
      { text: '浮光川畔的两层社区图书馆，空气里浮着纸页清香，静得听得见翻书声。' },
    ],
    regularBlurb: '来熟了的区立图书馆，二楼靠河那排既安静又看得到树影的阅览座，你每次来都先看一眼。',
  },
  {
    placeId: 'hiyorizaka:kappo-mizune',
    scenes: [
      { when: { rain: true }, text: '竹篱后的石径被雨水润得发亮，暖黄提灯在细雨里晕开柔光。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色刚落，门前暖黄提灯准时亮起，竹篱深处隐约透出木廊灯光。' },
      { when: { timeOfDay: ['night'] }, text: '夜深竹影婆娑，木廊里安静雅致，河风偶尔轻轻拂过檐下提灯。' },
      { when: { timeOfDay: ['morning', 'afternoon'] }, text: '白天的竹篱庭院静悄悄的，青苔石径扫得一尘不染，静候晚市开席。' },
      { text: '浮光川畔竹篱环绕的割烹料亭，木廊深处沉静雅致。' },
    ],
    regularBlurb: '熟悉的浮光川畔竹篱门前，绕过青苔石径看见那盏暖黄提灯，便知里面一如既往静谧妥帖。',
  },
  {
    placeId: 'hiyorizaka:kawahana',
    scenes: [
      { when: { rain: true }, text: '雨气让门前水桶里的花枝更显鲜润，屋里弥漫着清甜的绿叶花香。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨刚理好的鲜切花整齐浸在水桶里，花瓣上还挂着晶莹水珠。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光照进花店玻璃窗，各色当季花束在木架上色彩明亮。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖灯打在花束缎带上，路过的人常会放慢脚步多看两眼。' },
      { when: { timeOfDay: ['night'] }, text: '打烊后的橱窗留着一盏小夜灯，隐约映出成排静放的花枝轮廓。' },
      { text: '浮光川畔的小花店里水汽清新，当季鲜花与绿叶把门口装点得生机勃勃。' },
    ],
    regularBlurb: '常来逛的花店「川花」，每次路过看门口水桶换了什么新花枝，就能知道晴空都又换了时节。',
  },
  {
    placeId: 'hiyorizaka:pottery-quarter',
    scenes: [
      { when: { rain: true }, text: '细雨打在红砖院檐上，陶艺工坊里透着微暖窑气，陶泥与木架的味道分外安心。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光斜落进陶艺工坊宽窗，长桌上素坯茶杯排得齐整，釉料罐刚揭开木盖。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后院巷安静，偶有转盘轻转和挑釉的细响，木架上的手作陶器泛着柔和光泽。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏暖灯映着红砖墙与陶架，刚出窑的器物余温未散，巷口飘来晚风。' },
      { when: { timeOfDay: ['night'] }, text: '工坊已拉上木门，窗后留着一盏昏黄小灯，静静照着未干的素坯与陈列架。' },
      { text: '红砖坡巷里的陶艺工坊静谧温润，素坯架、施釉台与手作寄售架错落有序。' },
    ],
    regularBlurb: '常来串门的日和陶艺工坊，推门闻见陶泥和釉料的清气，就能看出来今天陈列架上又添了哪几件手作器皿。',
  },

  // ───────────────────────── 棱光街（9 处基础公开地点） ─────────────────────────
  {
    placeId: 'ryokogai:station',
    scenes: [
      { when: { rain: true }, text: '头顶连廊挡住了雨水，检票口外聚着抖伞和看换乘牌的旅人。' },
      { when: { weather: ['cloudy'] }, text: '百货店连廊外云层低垂，站厅里的换乘灯牌与玻璃幕墙交相映亮。' },
      { when: { timeOfDay: ['morning'] }, text: '北环快线与晴环线交汇的早高峰，检票口人影川流不息，晨光从连廊缝洒下。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的东口站厅明亮热闹，拎着纸袋逛街的人不断从连廊下经过。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚商场外墙随晚霞泛出暖彩，检票口内外人声与报站声交织。' },
      { when: { timeOfDay: ['night'] }, text: '深夜百货连廊安静下来，检票口外只剩归家旅人和亮着灯的储物柜。' },
      { text: '东口检票口外头顶是高挑连廊，换乘人流与角落书角动静相宜。' },
    ],
    regularBlurb: '走熟了的棱光街站东口，北环快线和晴环线往哪边换乘、储物柜和漂流书角在哪一头，早已轻车熟路。',
  },
  {
    placeId: 'ryokogai:kissa-tomoshibi',
    scenes: [
      { when: { rain: true }, text: '细雨轻敲玻璃门，墙上老煤油灯影暖暖晃着，屋里咖啡香格外浓郁。' },
      { when: { weather: ['snow'] }, text: '屋外飘雪，推门进来是一室烘焙暖香与煤油灯温和的光晕。' },
      { when: { timeOfDay: ['morning'] }, text: '早晨的喫茶店清静柔和，手冲壶冒出细白热气，晨光落在木吧台上。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后斜阳穿过玻璃门，四张小桌间偶有瓷杯轻响和缓慢翻页声。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色漫进街角，墙上老煤油灯显得愈发温润，窗外行人步影匆匆。' },
      { when: { timeOfDay: ['night'] }, text: '夜里小店已收起招牌，玻璃门后只留一点暗暖灯光映着空吧台。' },
      { text: '一楼四张小桌安安静静，墙上老煤油灯陪着空气里淡淡的咖啡香。' },
    ],
    regularBlurb: '来熟了的喫茶「灯」，推门听见风铃轻响，吧台后手冲的节拍和那盏老煤油灯总像专门为你亮着。',
  },
  {
    placeId: 'ryokogai:shiorido',
    scenes: [
      { when: { rain: true }, text: '雨天躲进两层小书店最合适不过，楼梯转角的手写推荐卡在暖灯下很清楚。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开店不久，两层书架齐整清静，古书二手架里带着旧纸淡淡的香气。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后书店里安静得听得见木楼梯轻响，有人在二手架前慢慢挑书。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖光洒满楼梯转角，店员手写推荐卡旁多了几位下班翻书的熟客。' },
      { when: { timeOfDay: ['night'] }, text: '夜晚书店已拉上木门，橱窗里几本立着的文库本在街灯下静静歇着。' },
      { text: '两层木质小书店静谧温润，楼梯转角推荐卡与古书二手架总有新发现。' },
    ],
    regularBlurb: '逛熟了的书店「栞堂」，进门总忍不住先绕去楼梯转角看新换的手写推荐卡，再去古书二手架翻两眼。',
  },
  {
    placeId: 'ryokogai:ekimae-conbini',
    scenes: [
      { when: { rain: true }, text: '雨天进门的人抖落伞珠，收银台边热饮和透明雨伞走得飞快。' },
      { when: { timeOfDay: ['morning'] }, text: '早间街角便利店人来人往，冷柜与咖啡机前节奏轻快有序。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后玻璃窗外商场人流熙攘，店里空调凉爽、货架补得满满当当。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚街角霓虹渐亮，便利店里飘着热关东煮和刚煮好咖啡的香味。' },
      { when: { timeOfDay: ['night'] }, text: '深夜棱光街大多已闭店，这间街角便利店的灯光成了最亮的落脚点。' },
      { text: '棱光街东口二十四小时亮着灯的街角便利店，货架齐整随时迎客。' },
    ],
    regularBlurb: '棱光街东口买熟了的街角便利店，不管赶车还是夜归，顺脚进来补杯热饮总不会落空。',
  },
  {
    placeId: 'ryokogai:suzuran-closet',
    scenes: [
      { when: { rain: true }, text: '玻璃橱窗外雨丝斜斜划过，店里暖灯照在针织衫和木衣架上格外柔和。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开门的衣橱整洁有序，按色系排开的针织衫和外套在晨光里很清爽。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后街角橱窗透进明亮天光，细木衣架随着挑选轻轻碰撞。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚试衣镜旁的暖光亮起，百褶裙与通勤外套在灯下显出温柔质感。' },
      { when: { timeOfDay: ['night'] }, text: '夜里店铺已闭门，橱窗里的当季搭配仍在柔光下静静陈列。' },
      { text: '街角衣橱窗明几净，按色系排齐的当季衣裳在暖光下舒展整齐。' },
    ],
    regularBlurb: '逛熟了的「铃兰衣橱」，进门扫一眼色系衣架，就知道这一季橱窗又新换了哪些搭配。',
  },
  {
    placeId: 'ryokogai:boardgame-chaya',
    scenes: [
      { when: { rain: true }, text: '巷外雨声滴滴答答，木门帘后暖灯亮着，原木桌边正传出清脆摇骰声。' },
      { when: { weather: ['snow'] }, text: '雪夜掀开木门帘，茶香和屋里的暖灯立刻让人卸下寒气。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨的茶屋静悄悄的，旧物展柜在晨光里泛着微光，焙茶香才刚散开。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后原木桌间透着悠闲，旧物展柜旁偶有翻牌和低声商量出招的笑语。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚巷子里的暖灯格外诱人，几张原木桌渐渐聚起凑局和看竞拍的熟客。' },
      { when: { timeOfDay: ['night'] }, text: '深夜木门帘后依旧点着暖灯，骰盅与茶杯的轻响让小巷显得格外安稳。' },
      { text: '深巷木门帘后暖灯常明，原木牌桌与旧物展柜透着温润烟火气。' },
    ],
    regularBlurb: '泡熟了的桌游茶屋「路地裏」，掀开木门帘听见熟悉的骰声和茶香，坐下就像回到老牌局。',
  },
  {
    placeId: 'ryokogai:minami-park',
    scenes: [
      { when: { rain: true }, text: '细雨把草坪润得翠绿发亮，楼群间的长椅空出来，只有雨声轻落。' },
      { when: { weather: ['snow'] }, text: '薄雪轻轻盖在楼群间的草坪上，街市喧嚣也仿佛随之柔和了几分。' },
      { when: { breezy: true }, text: '穿楼而过的微风拂过草坪，树影在步道上轻轻摇晃。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨草坪还带着露意，周围商场尚未喧闹，空气清润宜人。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光洒满楼群间的草坪，长椅与草坡上零散坐着歇脚聊天的人。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚商场外墙的变色光晕映在草坪边，吹风散步的人悠闲自在。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的公园安静下来，四周楼宇灯光映着柔和草色。' },
      { text: '楼群中藏着的一片开阔草坪，给热闹的棱光街留出了一块透气角落。' },
    ],
    regularBlurb: '走熟了的南棱光公园，逛街逛累了总知道草坪哪一侧树荫最舒服、看得到外墙变色。',
  },
  {
    placeId: 'ryokogai:seiryo',
    scenes: [
      { when: { rain: true }, text: '二层窗外雨滴映着东口街灯，黄铜壁灯下的胡桃木餐桌格外温馨安静。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚二层亮起温暖的黄铜壁灯，窗外楼宇暮色正一点点沉下来。' },
      { when: { timeOfDay: ['night'] }, text: '夜色里小楼二层幽静雅致，轻柔乐声与低语消融在深胡桃木影里。' },
      { when: { timeOfDay: ['morning', 'afternoon'] }, text: '白天的二层意式小馆静谧未启，楼梯口铜牌擦得光亮，候着傍晚开席。' },
      { text: '棱光街东口小楼二层的预约制意式餐厅，黄铜壁灯与木纹相映沉静。' },
    ],
    regularBlurb: '熟悉的东口小楼二层，拾级而上看到那排黄铜壁灯，便记起里面安静体贴的夜色氛围。',
  },
  {
    placeId: 'ryokogai:shirozato',
    scenes: [
      { when: { rain: true }, text: '雨天的橱窗亮得像一只甜点盒，推门进去满是香草与烤奶油的甜香。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开店的冷藏柜摆得缤纷整齐，各色马卡龙与鲜果蛋糕透着晨间清甜。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后工坊里甜香萦绕，柜台后不时传来系缎带和轻放礼盒的细响。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚橱窗灯光透亮，挑好蛋糕拎走的人脸上都带着几分轻快。' },
      { when: { timeOfDay: ['night'] }, text: '闭店后的白砂糖房拉下帘子，干净的玻璃橱窗静静映着街灯。' },
      { text: '明亮洁净的洋果子工坊，马卡龙礼盒与裱花蛋糕在冷藏柜里排得精致。' },
    ],
    regularBlurb: '常来逛的「白砂糖房」，远远望见干净明亮的橱窗，就大概猜得到今日冷藏柜里有哪些限定口味。',
  },
  {
    placeId: 'ryokogai:east-flower-jazz',
    scenes: [
      { when: { rain: true }, text: '雨丝斜敲在东侧拱廊玻璃顶棚上，花房里暖湿清香，黑胶唱针声缓缓流淌。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光透进东向花房门廊，新换水的切花挂着细露，店里放着轻快钢琴爵士。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后拱廊光线柔和，木质唱片箱与绿植架错落排开，试听座旁安静惬意。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖灯照亮玻璃花架，低缓萨克斯声从唱片区漫出来，一路飘到东侧拱廊。' },
      { when: { timeOfDay: ['night'] }, text: '闭店后的花房留着一盏橱窗小灯，玻璃后还能看见整齐的唱片箱与绿叶影。' },
      { text: '东侧拱廊里的玻璃花房兼黑胶唱片行，草木清香与温润爵士乐静静交织。' },
    ],
    regularBlurb: '逛熟了东侧拱廊的花房与爵士黑胶行，推门就能分辨今天换了哪桶切花、唱机上转着哪张老唱片。',
  },
  {
    placeId: 'ryokogai:ryokobou-gallery',
    scenes: [
      { when: { rain: true }, text: '雨声落在连廊外，画廊副馆白墙暖灯下分外安静，展台边的委托板与留言簿清晰可见。' },
      { when: { timeOfDay: ['morning'] }, text: '晨间刚布好展厅，天光漫过白墙与长台，每日委托板贴出了新一批收购清单。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后副馆游人三两，有人细看寄售架上的明信片与独立小刊，有人在留言簿上落笔。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚射灯打在白墙与手作器物上，透过西向连廊玻璃能望见棱光街渐渐亮起的灯影。' },
      { when: { timeOfDay: ['night'] }, text: '闭馆后的副馆熄了主灯，临廊展窗里几册小刊与陶花器在夜灯下轮廓柔和。' },
      { text: '连廊旁明亮雅致的画廊副馆，白墙展台、每日委托板与创作者寄售架井然陈列。' },
    ],
    regularBlurb: '来熟了棱光坊画廊副馆，进门先扫一眼今日委托板的新单，再去寄售架和观展留言簿前慢慢转一圈。',
  },

  // ───────────────────────── 云港（9 处基础公开地点） ─────────────────────────
  {
    placeId: 'kumominato:station',
    scenes: [
      { when: { rain: true }, text: '南口外雨雾漫过站棚，检票口人流依旧川流不息，储物柜边灯火通明。' },
      { when: { weather: ['fog'] }, text: '港湾薄雾漫到车站高廊外，远处的泊港航灯在雾气里一明一暗。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨的云港站已经醒来，双线列车交替进出，南口大厅脚步轻快。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的大站大厅宽阔明亮，各路旅人在售货机、储物柜与漂流书角间穿梭。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色时分云港站最热闹，高楼航灯亮起，换乘广播一声接一声。' },
      { when: { timeOfDay: ['night'] }, text: '夜深后大站终于缓下节奏，南口灯火依然通明，晚班列车陆续靠站。' },
      { text: '云港站南口大厅宽阔繁忙，售货机、储物柜与漂流书角井然有序。' },
    ],
    regularBlurb: '走熟了的云港站南口，这么大的换乘大厅，你也早已记住哪个出口离露台最近、漂流书角藏在哪侧。',
  },
  {
    placeId: 'kumominato:south-conbini',
    scenes: [
      { when: { rain: true }, text: '南口雨势斜斜扫过玻璃，店里暖光干爽，透明雨伞架补了一轮又一轮。' },
      { when: { timeOfDay: ['morning'] }, text: '早班换乘的旅人进进出出，热咖啡与饭团台前一刻不停。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后店里冷气清凉，逛完云港南口顺手买瓶冰饮的人络绎不绝。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚玻璃外车流与航灯闪烁，店里关东煮与热汤的香气最是熨帖。' },
      { when: { timeOfDay: ['night'] }, text: '深夜云港风大，二十四小时亮着灯的便利店里总有晚归人歇上一会儿。' },
      { text: '云港南口二十四小时亮着灯的便利店，货架满满当当随时照应旅人。' },
    ],
    regularBlurb: '云港南口逛熟了的便利店，深夜赶车或吹完露台风，推门直奔热饮柜早已成了自然动作。',
  },
  {
    placeId: 'kumominato:southern-terrace',
    scenes: [
      { when: { rain: true }, text: '雨幕掠过铁轨上方的露台，下方列车车灯拖出一道道湿亮光带。' },
      { when: { weather: ['fog'] }, text: '白雾浮在跨线露台与高楼之间，楼顶飞艇的泊港航灯若隐若现。' },
      { when: { weather: ['snow'] }, text: '雪花随高空微风掠过栏杆，桥下电车一列列安静穿行而过。' },
      { when: { timeOfDay: ['evening'], breezy: true }, text: '晚风呼呼掠过跨线露台，晚霞、飞艇航灯与进站列车同框生辉。' },
      { when: { breezy: true }, text: '港湾高风顺着跨线步道吹过，衣角猎猎轻扬，铁轨车影尽收眼底。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光照在露台栏杆上，早班电车一列接一列驶进下方站台，天色高远。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后天空透亮，抬头可见楼顶泊着的飞艇轮廓，脚下轨道车流穿梭。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏灯柱依次亮起，晚霞映着铁轨群与高楼航灯，吹风最是舒畅。' },
      { when: { timeOfDay: ['night'] }, text: '夜色下的露台步道视野开阔，泊港航灯与列车灯带在风里静静流动。' },
      { text: '架在铁轨上方的开阔步道，风色清朗，能望见电车一列列进出云港站。' },
    ],
    regularBlurb: '来熟了的云港南口露台，栏杆哪一处最看得到列车并列进站、哪一阵风最凉爽，你都了然于胸。',
  },
  {
    placeId: 'kumominato:muginohi',
    scenes: [
      { when: { rain: true }, text: '门外小黑板躲在檐下避雨，店里刚出炉的面包暖香把湿冷隔在门外。' },
      { when: { timeOfDay: ['morning'] }, text: '门口小黑板刚写上头炉出炉时刻，店里满是酥脆外皮与麦芽热香。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光斜照在面包架上，菠萝包与奶油面包泛着诱人的浅焦色。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚店里亮起柔和暖灯，晚间八折的小牌摆出来，挑面包的人络绎不绝。' },
      { when: { timeOfDay: ['night'] }, text: '打烊后的玻璃门后灯光渐熄，门口小黑板擦得干干净净候着明早。' },
      { text: '门口立着出炉时刻小黑板的面包店，空气里总是绕着温润麦香。' },
    ],
    regularBlurb: '买熟了的「麦之灯」，不用看小黑板也记得清什么时候有热炉、傍晚几点会摆出晚间八折牌。',
  },
  {
    placeId: 'kumominato:kamitsuki',
    scenes: [
      { when: { rain: true }, text: '细雨隔在窗外，试写台上一排排彩色墨水瓶在暖灯下显得格外清透。' },
      { when: { timeOfDay: ['morning'] }, text: '刚开门的文具店整齐静谧，试写台上新换了一叠厚实空白试纸。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后店里静得听得见钢笔划过纸面的沙沙声，墨色在试纸上慢慢晕干。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖灯照亮玻璃墨水瓶，偶有旅人停下来挑一本顺手的笔记本。' },
      { when: { timeOfDay: ['night'] }, text: '夜色降临后店门已关，橱窗里的各色墨水瓶安静排成一道微光。' },
      { text: '文具店「纸月」安静雅致，试写台上几十种墨水与试纸任人慢挑细试。' },
    ],
    regularBlurb: '常来流连的文具店「纸月」，试写台上哪几瓶蓝黑墨水最顺滑、哪叠纸最不洇墨，你早就试出了偏爱。',
  },
  {
    placeId: 'kumominato:lumiere-atelier',
    scenes: [
      { when: { rain: true }, text: '雨珠滑过宽阔的落地玻璃橱窗，室内暖光把陈列的裙摆照得愈发明亮。' },
      { when: { timeOfDay: ['morning'] }, text: '临近午间开店，落地玻璃擦得一尘不染，都会连衣裙在自然光下利落挺括。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后自然光与试衣镜暖灯交映，礼服与成衣在展架间显得流光轻盈。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色衬得落地橱窗格外耀眼，丝绸与细纱在灯光下泛着柔和光泽。' },
      { when: { timeOfDay: ['night'] }, text: '闭店后的落地窗仍留着一束展陈灯，映出云港夜色里的优雅剪影。' },
      { text: '落地玻璃橱窗明亮舒展，试衣镜旁的暖光把各季成衣衬得恰到好处。' },
    ],
    regularBlurb: '逛熟了的「光廊成衣」，一踏进落地橱窗后的暖光里，就能一眼看出试衣镜旁新上了哪款礼服。',
  },
  {
    placeId: 'kumominato:velours-intime',
    scenes: [
      { when: { rain: true }, text: '深色丝绒帘幕把雨声隔在门外，店内低柔暖灯与淡香显得格外私密安稳。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后的丝绒帘幕后静谧轻缓，展台上整齐放着素雅的无字缎带礼盒。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚灯光压得温柔克制，深色丝绒与蕾丝细纹在柔光里静静陈列。' },
      { when: { timeOfDay: ['night'] }, text: '入夜的买手店愈发幽静，无字礼盒与丝带在柔和灯影里妥帖摆放。' },
      { when: { timeOfDay: ['morning'] }, text: '上午店门尚未开启，深色帘幕静静垂在玻璃后，一派低调宁静。' },
      { text: '深色丝绒帘幕后的静谧买手店，灯光温柔克制，无字礼盒排列齐整。' },
    ],
    regularBlurb: '来熟了的「丝绒私语」，掀帘入内便习惯了这份低调克制的柔光，挑好礼盒总能从容离开。',
  },
  {
    placeId: 'kumominato:kumokaidan',
    scenes: [
      { when: { rain: true }, text: '雨丝斜贴在高楼落地窗上，远处泊港航灯在雨雾中散开细碎光晕。' },
      { when: { weather: ['fog'] }, text: '高楼窗外云雾轻轻掠过，夜色中的泊港航灯宛如浮在云端。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏时分落地窗外晚霞渐褪，云港航灯依次亮起，高空餐室渐入佳境。' },
      { when: { timeOfDay: ['night'] }, text: '宽阔落地窗将整片云港夜色与飞艇航灯收入眼底，包间内静谧从容。' },
      { when: { timeOfDay: ['morning', 'afternoon'] }, text: '白日里高楼餐厅静候晚市，落地窗外晴空开阔，远景一览无余。' },
      { text: '云港高楼之上的预约制法式餐厅，宽阔落地窗将天光与港景收拢进来。' },
    ],
    regularBlurb: '熟悉的高楼法式餐厅「云阶」，站到宽阔落地窗前，便知道哪个角度最能望见港湾航灯渐次亮起。',
  },
  {
    placeId: 'kumominato:shiobako',
    scenes: [
      { when: { rain: true }, text: '屋外飘着细雨，店里香薰蜡烛的温润气息伴着玻璃展台微光让人静心。' },
      { when: { timeOfDay: ['morning'] }, text: '临近开门的杂货店清透洁净，浅色礼盒与细银饰品在玻璃台里整齐排开。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光擦过玻璃展台，细银手链与发饰折出淡淡光点，香薰清雅不腻。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚暖灯落在浅色礼盒与玻璃瓶上，挑一份贴心小物正好合适。' },
      { when: { timeOfDay: ['night'] }, text: '闭店后的玻璃展台留着一缕柔光，安静映着云港南口的夜色。' },
      { text: '云港南口安静的礼饰杂货店，香薰气息与玻璃展台透着细腻光感。' },
    ],
    regularBlurb: '逛熟了的「潮汐匣」，玻璃展台里香薰的尾调和细银饰品的陈列位置，你早就记在心里。',
  },
  {
    placeId: 'kumominato:skyport-pier',
    scenes: [
      { when: { rain: true }, text: '雨雾绕过系留塔与高处栈桥，候船廊檐下干爽亮堂，远处海面蒙着薄纱。' },
      { when: { weather: ['fog'] }, text: '海雾浮上飞艇栈桥与观景台，系留塔顶的橙色航灯在白气里一明一暗。' },
      { when: { weather: ['snow'] }, text: '细雪随高风掠过栈桥栏杆，候船廊暖灯下静谧清爽，远海银白一片。' },
      { when: { timeOfDay: ['evening'], breezy: true }, text: '晚风吹过观景台，飞艇航灯渐亮，南侧候船廊飘来街头乐手轻快的琴声。' },
      { when: { breezy: true }, text: '清朗海风穿过高处的飞艇栈桥与系留塔，栏杆上的留言牌轻轻晃动。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光照亮系留塔与候船廊，早班飞艇静静泊在云海边，远海清澈开阔。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后晴空下栈桥视野辽阔，能一路望到海平线与缓缓靠泊的银白飞艇。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色染红观景台外的海面，南侧候船廊响起街头乐手的吉他与弦乐声。' },
      { when: { timeOfDay: ['night'] }, text: '夜里系留塔航灯排成温柔光带，观景台海风凉爽，栈桥格外静谧。' },
      { text: '架在高处的飞艇栈桥开阔清朗，连着系留塔、候船廊与看海的观景台。' },
    ],
    regularBlurb: '常来吹风的云港飞艇栈桥，哪段栏杆最看清飞艇起降、傍晚街头乐手爱挑哪根廊柱，你早就熟门熟路。',
  },

  // ───────────────────────── 住宅区街口（4 处）与栖光馆门前（1 处） ─────────────────────────
  {
    placeId: 'ryokogai:south-alley',
    scenes: [
      { when: { rain: true }, text: '商业区背后的小巷在雨里格外安静，门牌一览的木檐滴答落着水珠。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨南巷静谧清爽，偶尔有住户拎着包下楼拐向书店或车站。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后巷口长椅沐在柔和光线里，邻里板上的手写便签随微风轻颤。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚公寓窗户一格格亮起暖灯，远处商圈喧嚣被巷口温柔隔开。' },
      { when: { timeOfDay: ['night'] }, text: '深夜的南巷安静安稳，只有门牌一览旁的低灯柔和亮着。' },
      { text: '商圈背后的安静公寓街口，门牌一览、邻里板与长椅秩序井然。' },
    ],
    regularBlurb: '走熟了的棱光街·南巷，进巷拐弯看见门牌一览和邻里板，便觉得一下子从闹市回到了清静地界。',
  },
  {
    placeId: 'kumominato:terrace-south',
    scenes: [
      { when: { rain: true }, text: '带着海气的雨丝斜扫过中庭，门牌一览与邻里板在檐下保持着干爽。' },
      { when: { weather: ['fog'] }, text: '海雾轻漫过中庭栏杆，面向港湾的长椅沉浸在一片柔白里。' },
      { when: { breezy: true }, text: '带着微咸海风的气流穿庭而过，长椅边绿植叶片沙沙作响。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨港湾方向天色明净，中庭迎着清凉海风，偶有早起住户出门。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后高层中庭视野舒展，坐在长椅上能吹到从云港拂来的柔和海风。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏海风渐凉，远处港湾航灯与中庭路灯一起亮起温暖微光。' },
      { when: { timeOfDay: ['night'] }, text: '夜色中的露台南中庭宽阔清静，高楼灯火在微风里静静闪烁。' },
      { text: '吹得到海风的高层住宅中庭，长椅朝向港湾，邻里板静立一旁。' },
    ],
    regularBlurb: '走熟了的云港·露台南中庭，每次经过都习惯先感受一下港湾吹来的风向，再扫一眼邻里板。',
  },
  {
    placeId: 'hiyorizaka:sakaue',
    scenes: [
      { when: { rain: true }, text: '雨珠顺着坡上树叶滚落，木牌门牌一览和树荫长椅在雨幕里沉静湿润。' },
      { when: { weather: ['fog'] }, text: '坡上清晨浮着轻雾，安静小路尽头的屋檐与木栅门若隐若现。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光斜穿过坂上树影，安静的小路传来远处电车隐约的驶过声。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后树荫遮住街口长椅，木牌门牌与邻里板在静谧坡道旁显得格外温和。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚晚霞落在坡上屋檐，街口小路飘来淡淡晚饭香气。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的坂上街口静得听得见风吹树叶，门牌旁的暖黄路灯安稳守夜。' },
      { text: '日和坂坡上的安静小路街口，木牌门牌一览与树荫长椅相伴静立。' },
    ],
    regularBlurb: '走熟了的日和坂·坂上街口，爬上坡看见树荫长椅和熟悉的木牌门牌，脚步便自然放慢下来。',
  },
  {
    placeId: 'hiyorizaka:kawabe',
    scenes: [
      { when: { rain: true }, text: '柳巷东口细雨绵绵，河风带着湿润水汽拂过街口的邻里板。' },
      { when: { weather: ['fog'] }, text: '薄雾从浮光川河堤飘进巷口，长椅与木牌都笼在清凉白气里。' },
      { when: { breezy: true }, text: '清润的河风从浮光川吹进小巷口，柳枝与邻里板边角轻轻晃动。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨巷口微凉清新，穿过街口便能望见映着晨光的浮光川河堤。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后靠河小巷静谧安闲，坐在长椅上刚好望得见河堤树影。' },
      { when: { timeOfDay: ['evening'] }, text: '傍晚河面霞光漫到巷口，风里混着河水清气与邻家暖意。' },
      { when: { timeOfDay: ['night'] }, text: '夜色下的河畔巷口安安静静，远处河堤路灯在暗蓝夜幕下排成一列。' },
      { text: '柳巷以东靠河的安静小巷口，出门便是浮光川，长椅正对着河堤。' },
    ],
    regularBlurb: '走熟了的日和坂·河畔巷口，刚拐进来就先望一眼河堤的天色，再顺路看看邻里板上的新纸条。',
  },
  {
    placeId: 'hiyorizaka:seikokan-door',
    scenes: [
      { when: { rain: true }, text: '细雨打在老洋房的木栅门上，檐下门牌与便签板干爽安静，庭院草木色深。' },
      { when: { weather: ['snow'] }, text: '轻雪落在栖光馆木栅门顶，门旁暖灯把小门牌照得温和清晰。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光漫过老洋房庭院树梢，木栅门前清爽安静，便签板在微风里轻轻一晃。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后阳光斑驳洒在木栅门上，坂上小路宁静，偶有枝叶沙沙轻响。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色时分门廊暖灯悄然亮起，木栅门内的老洋房透出让人安心的家常气息。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的栖光馆门前格外静谧，一盏门廊灯温和照着木栅门与便签板。' },
      { text: '坂上老洋房「栖光馆」的木栅门前清静雅致，门旁挂着门牌与便签板。' },
    ],
    regularBlurb: '走熟了的栖光馆木栅门前，不用细找门铃和便签板的位置，远远看见门廊灯光便觉熟稔亲切。',
  },
];

/** Wave 3 Stage A（东云新都心 + 墨染町）5 处公开地点的现场感描写与熟客文案。 */
export const WAVE3_STAGE_A_PLACE_ATMOSPHERES: readonly PlaceAtmosphereDef[] = [
  {
    placeId: 'shinonome:station',
    scenes: [
      { when: { rain: true }, text: '玻璃穹顶外雨珠顺着钢梁滑落，深层地铁出站口依旧明亮干爽。' },
      { when: { weather: ['fog'] }, text: '海雾掠过高挑站厅外墙，扶梯出口泛着清冽柔和的白光。' },
      { when: { timeOfDay: ['morning'] }, text: '晨光穿过高挑玻璃幕墙照亮站厅，紫星地铁的报站声清晰利落。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后站厅开阔通透，偶尔有旅人在光翼双塔印章台前停步盖章。' },
      { when: { timeOfDay: ['evening'] }, text: '晚霞把站厅玻璃染成淡金，自动售货机与投币储物柜旁灯火通明。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的玻璃站厅静谧高阔，远处海湾航标灯在玻璃外微微闪烁。' },
      { text: '高挑通透的玻璃站厅干净整洁，印章台、储物柜与售货机沿墙排开。' },
    ],
    regularBlurb: '走熟了的东云新都心玻璃站厅，一出紫星地铁扶梯就能顺手找到印章台、储物柜与热饮售货机。',
  },
  {
    placeId: 'shinonome:twin-towers-observatory',
    scenes: [
      { when: { rain: true }, text: '细密雨丝斜掠过 310 米高空落地玻璃，云雾在楼宇间缓缓翻涌。' },
      { when: { weather: ['fog'] }, text: '浓雾漫到窗外，整座展望厅仿佛浮在柔软云海之上。' },
      { when: { timeOfDay: ['morning'] }, text: '上午刚开厅时玻璃纤尘不染，远方海湾与跨区铁道轮廓一览无余。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后高空日照清澈，不少访客靠着窗台翻看展望留言簿远眺全城。' },
      { when: { timeOfDay: ['evening'] }, text: '落日把海面与双塔连桥镀成琥珀色，整座晴空都渐次亮起灯火。' },
      { when: { timeOfDay: ['night'] }, text: '临近闭厅前的夜色澄明深邃，脚下车流与海湾灯线织成星河。' },
      { text: '三百一十米高空的免费市民展望厅开阔安静，环景玻璃映着流云与天际线。' },
    ],
    regularBlurb: '来熟了的双塔市民展望厅，哪一扇窗正对着日落海湾、留言簿放在哪截窗台边你都熟记于心。',
  },
  {
    placeId: 'shinonome:mirror-plaza',
    scenes: [
      { when: { rain: true }, text: '雨点在浅水镜面敲出层层圆纹，双塔倒影随涟漪轻轻晃动。' },
      { when: { breezy: true }, text: '清爽海风拂过草坪与浅水池面，卷起细碎银亮的水光。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨浅水如镜，把蓝白流云与高楼玻璃完整收进水池之中。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后广场宽敞明朗，阳光照在浅水石阶上泛着干净的白光。' },
      { when: { timeOfDay: ['evening'] }, text: '暮蓝天色倒映在镜面水池里，海风轻柔，双塔轮廓渐渐亮起。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的浅水映着四周灯火，草坪边安静得只听得见微微风声。' },
      { text: '双塔脚下的浅水镜面水池与海风草坪开阔舒展，倒映着流动天光。' },
    ],
    regularBlurb: '走熟了的天空镜面水池，傍晚哪一侧石阶最适合吹海风看倒影，你闭着眼都能挑准位置。',
  },
  {
    placeId: 'sumizomecho:station',
    scenes: [
      { when: { rain: true }, text: '细雨滴答敲在木构站檐上，检票口内飘着淡淡潮润的木香。' },
      { when: { weather: ['fog'] }, text: '运河晨雾轻漫到站前青砖阶边，站厅暖灯在薄雾里柔和发亮。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨晴环线电车轻缓进站，阳光落在青砖地与古籍印章台上。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后站厅悠闲安静，偶有旅人在墨染町印章台前细细印下一枚蓝墨站章。' },
      { when: { timeOfDay: ['evening'] }, text: '暮色漫上飞檐，暖黄站灯映着出站口的运河石桥方向。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的本町站厅静谧温润，木梁与投币储物柜在暖灯下显得格外安稳。' },
      { text: '木构飞檐与青砖相映的车站大厅安稳雅致，印章台与储物柜整齐候在检票口旁。' },
    ],
    regularBlurb: '熟悉的墨染町本町站厅，踏出检票口闻见木檐与水岸气息，印章台和储物柜的位置早已熟门熟路。',
  },
  {
    placeId: 'sumizomecho:canal-pier',
    scenes: [
      { when: { rain: true }, text: '细雨落进古运河漾开细圈，木栈码头湿润发亮，水巴按天气规程暂缓靠岸。' },
      { when: { weather: ['fog'] }, text: '轻雾贴着运河水面缓缓漂浮，石拱桥影与木牌在雾气里若隐若现。' },
      { when: { breezy: true }, text: '运河风沿着石岸轻拂，带起一丝湿润水汽，木牌系绳轻轻摇晃。' },
      { when: { timeOfDay: ['morning'] }, text: '清晨运河水色清澈，阳光斜照在石拱桥与亲水木栈上，偶见水鸟掠过。' },
      { when: { timeOfDay: ['afternoon'] }, text: '午后波光粼粼，浮光川水上巴士缓缓驶过石桥，岸边木牌挂着旅人手记。' },
      { when: { timeOfDay: ['evening'] }, text: '黄昏灯笼与水波相互映照，木栈码头微风习习，古运河一片温润暮色。' },
      { when: { timeOfDay: ['night'] }, text: '夜里的运河水声轻柔，桥洞暖灯倒映在水面上缓缓荡开。' },
      { text: '古运河石拱桥畔的亲水木栈码头清净开阔，石栏边挂着写满旅人手记的木牌。' },
    ],
    regularBlurb: '常来吹风的染织运河码头，哪块木阶看石拱桥倒影最好、水巴几点收班，你早就了然于胸。',
  },
];

export const ALL_PLACE_ATMOSPHERES: readonly PlaceAtmosphereDef[] = [
  ...PLACE_ATMOSPHERES,
  ...WAVE3_STAGE_A_PLACE_ATMOSPHERES,
  {
    placeId: 'shinonome:crystal-exchange',
    scenes: [
      { when: { timeOfDay: ['morning'] }, text: '推车沿着连桥鱼贯而来，接待台上摞起一叠新单据。' },
      { text: '样品袋的封口沙沙作响，软木板的角上还剩几枚图钉。' },
    ],
    regularBlurb: '你熟门熟路地穿过中庭，先去软木板前看看今天商户们缺什么。',
  },
  {
    placeId: 'shinonome:sky-conbini',
    scenes: [
      { when: { rain: true }, text: '门边的伞架上滴着水，脚垫旁立起了小心地滑的黄牌。' },
      { text: '自动门叮咚一响，冷柜的嗡嗡声里混进了站口的报站声。' },
    ],
    regularBlurb: '窗边靠墙的座位正对站口，从这里抬头就能看见下一班车的发车牌。',
  },
  {
    placeId: 'sumizomecho:grand-theater',
    scenes: [
      { when: { timeOfDay: ['evening'] }, text: '拱廊里的壁灯次第亮起，门厅地毯上落下一道道金光。' },
      { text: '隔着排练厅的厚门，能听见几把提琴在调弦。' },
    ],
    regularBlurb: '你知道后排靠过道的木椅听得最清楚，落座时还得轻轻托住椅面。',
  },
  {
    placeId: 'sumizomecho:dye-workshop',
    scenes: [
      { when: { rain: true }, text: '檐外的蓝布收进了廊下，空气里有一股湿棉线的气味。' },
      { text: '布帘一掀，河面的反光在架上的陶杯间闪了一下。' },
    ],
    regularBlurb: '你掀开熟悉的蓝帘，看看寄售架上添了哪些新作，再翻到手记上次读过的那页。',
  },
  {
    placeId: 'sumizomecho:bokkodo',
    scenes: [
      { when: { timeOfDay: ['afternoon'] }, text: '斜阳照亮柜台上的装订线，书页翻动时扬起几点浮尘。' },
      { text: '书架间只容一人侧身而过，抽出的旧书带着淡淡的纸香。' },
    ],
    regularBlurb: '楼梯下那排旧书又换了几本，你一眼认出夹在书脊间的新价签。',
  },
  {
    placeId: 'sumizomecho:kohakutei',
    scenes: [
      { when: { timeOfDay: ['night'] }, text: '运河对岸的灯影摇进彩窗，角落的客人还在低声谈书。' },
      { text: '吧台传来磨豆声，几只纸船静静泊在书角的窗台上。' },
    ],
    regularBlurb: '你拉开纸舟书角旁的旧藤椅，扶手上那块磨亮的地方恰好托住手肘。',
  },
];

const ATMOSPHERE_BY_PLACE_ID = new Map<string, PlaceAtmosphereDef>(
  ALL_PLACE_ATMOSPHERES.map((def) => [def.placeId, def]),
);

export function findPlaceAtmosphere(placeId: string): PlaceAtmosphereDef | undefined {
  return ATMOSPHERE_BY_PLACE_ID.get(placeId);
}

export function regularBlurbForPlace(placeId: string): string | undefined {
  return ATMOSPHERE_BY_PLACE_ID.get(placeId)?.regularBlurb;
}

/** 将天气快照归类为现场描写所需的 5 种基础天气态（纯函数）。 */
export function weatherKindFromSnapshot(wx: Pick<WeatherSnapshot, 'code' | 'rain'> | undefined): WeatherAtmosphereKind {
  if (!wx) return 'clear';
  if (wx.rain) return 'rain';
  if (wx.code === 45 || wx.code === 48) return 'fog';
  if ((wx.code >= 71 && wx.code <= 77) || wx.code === 85 || wx.code === 86) return 'snow';
  if (wx.code === 2 || wx.code === 3) return 'cloudy';
  return 'clear';
}

function matchesAtmosphereCond(cond: PlaceAtmosphereCond | undefined, ctx: PlaceAtmosphereContext): boolean {
  if (!cond) return true;
  if (cond.timeOfDay && !cond.timeOfDay.includes(ctx.timeOfDay)) return false;
  if (cond.weather && !cond.weather.includes(ctx.weather)) return false;
  if (cond.rain !== undefined && cond.rain !== ctx.rain) return false;
  if (cond.breezy !== undefined && cond.breezy !== ctx.breezy) return false;
  return true;
}

function atmosphereSpecificity(cond: PlaceAtmosphereCond | undefined): number {
  if (!cond) return 0;
  let score = 0;
  if (cond.timeOfDay && cond.timeOfDay.length > 0) score += 1;
  if (cond.weather && cond.weather.length > 0) score += 1;
  if (cond.rain !== undefined) score += 1;
  if (cond.breezy !== undefined) score += 1;
  return score;
}

/**
 * 确定性地挑出当前地点在给定（时段、天气）下的现场一句（<= 60 字），绝不消耗随机数。
 * 优先级：匹配条件字段数越多越优先；同优先级取目录中靠前者（例如 rain/fog/snow 优先于泛时段句）。
 */
export function pickPlaceAtmosphere(placeId: string, ctx: PlaceAtmosphereContext): string | undefined {
  const def = ATMOSPHERE_BY_PLACE_ID.get(placeId);
  if (!def) return undefined;
  let bestScore = -1;
  let bestText: string | undefined;
  for (const entry of def.scenes) {
    if (!matchesAtmosphereCond(entry.when, ctx)) continue;
    const score = atmosphereSpecificity(entry.when);
    if (score > bestScore) {
      bestScore = score;
      bestText = entry.text;
    }
  }
  return bestText ?? def.scenes[def.scenes.length - 1]?.text;
}

/** 与活动的四时段独立。跨午夜仍用当下的城内日期。 */
export function streetPeriod(hour: number): StreetPeriod {
  if (hour < 5 || hour >= 22) return 'late';
  if (hour < 7) return 'dawn';
  if (hour < 9) return 'rush';
  if (hour < 11) return 'morning';
  if (hour < 14) return 'lunch';
  if (hour < 16) return 'afternoon';
  if (hour < 19) return 'dusk';
  return 'night';
}

const OTHER_SKIES = {
  cloudy: '一层灰云压低了天色。',
  fog: '雾里远处的楼只剩个轮廓。',
  snow: '细雪在半空打着旋儿。',
};
const BREEZE = '风把远处的说笑声送了过来。';

/** 只用城市共有的切面选句；分钟、居民、访问次数和全城随机数均不参与。 */
export function pickStreetScene(placeId: string, ctx: {
  date: string;
  hour: number;
  weather: WeatherAtmosphereKind;
  breezy: boolean;
  eventToday: boolean;
}): string | undefined {
  const pool = STREET_SCENES[placeId];
  if (!pool) return undefined;
  const period = streetPeriod(ctx.hour);
  const sky = ctx.weather === 'clear' && ctx.breezy ? 'breeze' : ctx.weather;
  let seed = 0;
  for (const ch of `${placeId}/${period}/${sky}/${ctx.date}`) {
    seed = (Math.imul(31, seed) + ch.charCodeAt(0)) >>> 0;
  }
  const line = pool[period][seed % pool[period].length];
  const dark = period === 'night' || period === 'late';
  const detail =
    sky === 'rain' ? pool.rain[seed % pool.rain.length] :
    sky === 'clear' ? pool.clear[dark ? 1 : 0] :
    sky === 'breeze' ? BREEZE : OTHER_SKIES[sky];
  return line + detail + (ctx.eventToday ? pool.event : '');
}

/** 目录自检：确认全部非隐藏公开地点都覆盖了合法的现场描写与熟客文案。 */
export function validatePlaceAtmospheres(places: readonly Place[]): string[] {
  const problems: string[] = [];
  const placeMap = new Map(places.map((p) => [p.id, p]));
  const seen = new Set<string>();

  for (const def of ALL_PLACE_ATMOSPHERES) {
    if (seen.has(def.placeId)) {
      problems.push(`地点现场感目录重复：${def.placeId}`);
      continue;
    }
    seen.add(def.placeId);
    const p = placeMap.get(def.placeId);
    if (!p) {
      problems.push(`地点现场感引用了不存在的地点：${def.placeId}`);
      continue;
    }
    if (p.hidden) {
      problems.push(`隐藏地点不应进入公开现场感目录：${def.placeId}`);
    }
    if (def.scenes.length === 0) {
      problems.push(`地点 ${def.placeId} 缺少现场描写条目`);
    }
    let hasFallback = false;
    for (const s of def.scenes) {
      const trimmed = s.text.trim();
      if (!trimmed) {
        problems.push(`地点 ${def.placeId} 存在空现场描写`);
      } else if (/[\r\n]/.test(trimmed)) {
        problems.push(`地点 ${def.placeId} 的现场描写不得包含换行`);
      } else if ([...trimmed].length > MAX_PLACE_ATMOSPHERE_CHARS) {
        problems.push(`地点 ${def.placeId} 的现场描写超过 ${MAX_PLACE_ATMOSPHERE_CHARS} 字：${trimmed}`);
      }
      if (!s.when || atmosphereSpecificity(s.when) === 0) hasFallback = true;
    }
    if (!hasFallback) {
      problems.push(`地点 ${def.placeId} 缺少无条件兜底现场描写`);
    }
    const rb = def.regularBlurb.trim();
    if (!rb) {
      problems.push(`地点 ${def.placeId} 缺少熟客文案（regularBlurb）`);
    } else if (/[\r\n]/.test(rb)) {
      problems.push(`地点 ${def.placeId} 的熟客文案不得包含换行`);
    } else if (rb === p.blurb) {
      problems.push(`地点 ${def.placeId} 的熟客文案与基础 blurb 相同`);
    }
  }

  // 检查最长组合，活动日也不能靠截断过关。
  for (const [id, pool] of Object.entries(STREET_SCENES)) {
    const p = placeMap.get(id);
    if (!p || p.hidden) problems.push(`街景引用了非公开地点：${id}`);
    const lines = STREET_PERIODS.flatMap((period) => pool[period]);
    const skies = [...pool.rain, ...pool.clear, ...Object.values(OTHER_SKIES), BREEZE];
    if ([...lines, ...skies, pool.event].some((s) => !s.trim() || /[\r\n]/.test(s))) {
      problems.push(`地点 ${id} 存在空白或多行街景`);
    }
    const longest = (items: string[]) => Math.max(...items.map((s) => [...s].length));
    if (longest(lines) + longest(skies) + [...pool.event].length > MAX_PLACE_ATMOSPHERE_CHARS) {
      problems.push(`地点 ${id} 的街景组合超过 ${MAX_PLACE_ATMOSPHERE_CHARS} 字`);
    }
  }

  for (const p of places) {
    if (p.hidden) continue;
    if (!STREET_SCENES[p.id]) problems.push(`公开地点 ${p.id} 尚未配置街景`);
    if (!seen.has(p.id)) {
      problems.push(`公开地点 ${p.id} 尚未配置现场感描写与熟客文案`);
    }
  }
  return problems;
}
