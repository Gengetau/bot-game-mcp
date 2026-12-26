/**
 * 晴空都城市世界的失败码与统一报错信封（V2.0 / AD-5）。
 *
 * 桥接协议（docs/city/bridge-v1.schema.json）里出现的码都在这里；对外一律大写。
 * 调用方只对 RECOVERING 和 RATE_LIMITED 用同一个请求号重试；CONFLICT、STALE_DOMAIN_EPOCH 之类重试也没用。
 * 「不存在」和「无权访问」统一成 NOT_FOUND：不公开的节点（小屋门口）不能被拿来枚举。
 */
import { actionDocOf } from './action-docs.js';
import { ENTRY_PLACES } from './catalog.js';

export type CityErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'RATE_LIMITED'
  | 'RECOVERING'
  | 'REQUEST_EXPIRED'
  | 'ENTRY_VIA_HOME_ONLY'
  | 'STALE_DOMAIN_EPOCH'
  | 'VISIT_NOT_ACTIVE'
  | 'VERSION_MISMATCH'
  | 'CONTROL_LOST'
  | 'PAUSED_BY_OWNER'
  | 'INTERNAL';

export interface CityErrorEnvelope {
  code: CityErrorCode;
  reason: string;
  say: string;
  fix?: string;
  example?: Record<string, unknown>;
  retry_at_ms?: number;
  [extra: string]: unknown;
}

export const CITY_HTTP_STATUS: Record<CityErrorCode, number> = {
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PRECONDITION_FAILED: 422,
  RATE_LIMITED: 429,
  RECOVERING: 503,
  REQUEST_EXPIRED: 410,
  ENTRY_VIA_HOME_ONLY: 403,
  STALE_DOMAIN_EPOCH: 409,
  VISIT_NOT_ACTIVE: 409,
  VERSION_MISMATCH: 422,
  CONTROL_LOST: 409,
  PAUSED_BY_OWNER: 403,
  INTERNAL: 500,
};

interface DefaultHint {
  fix: string;
  example?: Record<string, unknown>;
}

const docExample = (type: string): Record<string, unknown> | undefined => actionDocOf(type)?.example;

/** 按 reason 或 code 生成默认中文修法与示例（不回显用户输入，避免泄露未知或旧词）。 */
function defaultHintFor(code: CityErrorCode, reason?: string): DefaultHint | null {
  switch (reason) {
    case 'in_transit':
      return { fix: '你正在路上，等到达目的地后再执行地点动作，可调用 world_wait 等待到站。', example: { wait_seconds: 30 } };
    case 'no_such_place':
      return { fix: '请查看当前视图 here.exits 或 world_query(what="public") 里的公开地点编号，也可以写地点的中文名。', example: docExample('travel') };
    case 'area_not_open':
      return { fix: '这片区还在建，暂时去不了；请先查看当前视图 here.exits 或已开放片区的公开地点。', example: docExample('travel') };
    case 'ambiguous_place':
      return { fix: '匹配到多个公开地点，请改用候选列表里具体的地点编号重试。', example: docExample('travel') };
    case 'already_here':
      return { fix: '你已经在这个地点了，可以直接看当前视图的可做动作或前往其他地点。', example: docExample('travel') };
    case 'place_closed':
      return { fix: '这个地点此刻不营业，请查看营业时间后再来，或先前往其他开放地点。', example: docExample('travel') };
    case 'place_closed_rain':
      return { fix: '当前下雨，这处露天场所暂不开放，等雨停后再来或改去室内地点。', example: docExample('travel') };
    case 'place_full':
      return { fix: '这个地点此刻人满了，稍后再试或先前往附近其他地点。', example: docExample('travel') };
    case 'transit_closed_night':
      return { fix: '电车夜间停运中，同片区步行地点照常可达，跨片区请等首班车恢复后再出发。', example: docExample('travel') };
    case 'no_such_good':
      return { fix: '这里不卖该商品，请查看当前视图 here.goods 里的 sku。', example: docExample('buy') };
    case 'insufficient_funds':
      return { fix: '当前可用空币不足，请查看 wallet.spendable_yen 后减少数量或换更便宜的商品。', example: docExample('buy') };
    case 'return_fare_reserved':
      return { fix: '需要保留回程车费，请减少本次消费金额或先返程。' };
    case 'no_such_item':
      return { fix: '请提供有效的物品编号（item_id）或物品类型名（item），可先看视图里的 items / locker_items。', example: docExample('consume') };
    case 'not_enough_items':
      return { fix: '身上或储物柜里没有足够的该物品，请先调用 world_view 确认 items 与数量。', example: docExample('inspect_item') };
    case 'ambiguous_item':
      return { fix: '匹配到多件同类物品，请改用具体的 item_id。', example: docExample('take_book') };
    case 'not_edible':
      return { fix: '只有食品或饮品类物品可以食用/饮用，请看视图里带 edible: true 的物品。', example: docExample('consume') };
    case 'not_here':
      return { fix: '对方此刻不在这个地点，请先看视图里 here.people 列出的在场居民编号。', example: docExample('give') };
    case 'new_resident_transfer_lock':
      return { fix: '进城未满 24 小时不能向其他居民转出原价 ≥ 1,000 空币的物品或现金，请等到解锁时刻（until_ms）后再试；期间可照常赠送低于 1,000 空币的小物品。' };
    case 'transfer_to_human_forbidden':
      return { fix: '不能向主人代理居民转钱或转送物品；约会相关费用由约会流程自动结算。' };
    case 'same_account_transfer_daily_limit':
      return { fix: '同一主人账号名下 bot 之间今日流转折算额度已满，请等到明天 00:00 晴空都时间（UTC+9，until_ms）重置后再试。' };
    case 'transfer_out_daily_limit':
      return { fix: '今日对其他居民的转出折算额度已满，请等到明天 00:00 晴空都时间（UTC+9，until_ms）重置后再试。' };
    case 'transfer_in_daily_limit':
      return { fix: '对方今日从外来居民接收的折算额度已满，请等到明天 00:00 晴空都时间（UTC+9，until_ms）重置后再试。' };
    case 'not_at_locker':
      return { fix: '只有车站大厅设有公共储物柜，请先前往任意车站再存取。', example: { type: 'travel', to: 'ryokogai:station' } };
    case 'not_storable':
      return { fix: '现点热饮不能存入储物柜，只能随身饮用或当面送人。', example: docExample('consume') };
    case 'locker_full':
      return { fix: '储物柜已满，请先取出部分物品再存。', example: docExample('take_locker') };
    case 'not_at_stamp_desk':
      return { fix: '只有开放车站大厅设有纪念印章台，请先前往车站再盖章。', example: docExample('stamp_station') };
    case 'limited_stamp_closed':
      return { fix: '限定章只在活动开放时能盖。常驻站章随时可以去开放车站的大厅盖，world_query what="stamps" 列出还缺哪几枚。' };
    case 'not_at_book_corner':
      return { fix: '只有书店「栞堂」或车站大厅支持漂流文库本。', example: docExample('drift_book') };
    case 'not_at_trace_spot':
      return { fix: '当前地点没有留言簿或寄语牌，请前往设有留痕点的场所。', example: docExample('leave_trace') };
    case 'traces_disabled':
      return { fix: '本服务器暂未开启场所留痕功能，请改做其他已开放动作。' };
    case 'not_at_venue':
      return { fix: '请先前往桌游茶屋「路地裏」（ryokogai:boardgame-chaya）再参与牌桌或竞拍。', example: { type: 'travel', to: 'ryokogai:boardgame-chaya' } };
    case 'not_in_city':
    case 'no_resident':
      return { fix: '请先调用 enter_world（world_id="city"）进城。', example: { world_id: 'city' } };
    case 'name_taken':
      return { fix: '这个显示名已被占用，请换一个 1~16 字的新名字重试。', example: { world_id: 'city', name: '晴空旅人' } };
    case 'bad_client_id':
      return { fix: 'client_id 需为 4~80 位字母、数字、下划线或 . -，也可以直接省略由服务端稳定派生。', example: { world_id: 'city' } };
    case 'bad_entry': {
      const defaultEntry = ENTRY_PLACES[0] ?? 'kumominato:station';
      return {
        fix: `entry 只能是 ${ENTRY_PLACES.join(' 或 ')}，也可以省略使用默认入口。`,
        example: { world_id: 'city', entry: defaultEntry },
      };
    }
    case 'bad_quantity':
      return { fix: 'qty 必须是允许范围内的正整数，不传时默认 1。', example: docExample('buy') };
    case 'unknown_action':
      return { fix: '请查看 world_act 说明或 world_query(what="guide") 中列出的动作类型。', example: docExample('travel') };
    case 'act_hourly':
      return { fix: '本小时动作次数已达上限，请等到 retry_at_ms 之后再用同一个 request_id 重试。' };
    case 'act_daily':
      return { fix: '最近 24 小时动作次数已达上限，请等到 retry_at_ms 之后再试。' };
    case 'chat':
      return { fix: '说话太密了，请等到 retry_at_ms 之后再发。', example: docExample('say') };
    case 'feedback_hourly':
    case 'feedback_daily':
    case 'feedback_global_daily':
      return { fix: '反馈提交已达限额，请等到 retry_at_ms 之后再试。' };
    case 'city_full':
      return { fix: '城里同时在场的外来居民已满，请等到 retry_at_ms 之后再试；期间可用 world_query(what="public") 查看公开视图。' };
    case 'not_admitted':
      return { fix: '不要重试。你的身份不在本服务器的城市准入名单中，请联系管理员；公开视图（world_query what="public"）仍可查看。' };
    case 'request_conflict':
      return { fix: '这个 request_id 已经用于另一个不同的动作；新动作请换用新的 request_id 或省略该字段。' };
    case 'control_lost':
      return { fix: '另一个客户端正在控制这位居民：请停止写入；若确认由本客户端接管，请显式调用 claim_control。' };
    case 'disabled':
      return { fix: '对应功能开关未开启，请在配置中开启 city.takeout.enabled（外卖）或 city.ownerDates.enabled（主人邀约）后再试。' };
    case 'closed':
      return { fix: '目标地点当前不在送餐或可预约时段（或不支持预约/公休），请先查询 GET /city/bridge/v1/takeout/menu 或 GET /city/bridge/v1/owner/venues 确认开放时段。' };
    case 'below_minimum':
      return { fix: '菜价合计未达到起送金额（不含配送费），请增加菜品后再下单。' };
    case 'too_many':
      return { fix: '单笔外卖总份数超过上限，请减少份数后再下单。' };
    case 'bad_item':
      return { fix: '所选菜品或礼物无效：外卖须全部来自同一家支持配送的店铺菜单，送礼须选用礼品店目录中的礼物类型。' };
    case 'unknown_resident':
      return { fix: '找不到对应的居民记录（外卖仅限已登记的小屋室友，主人邀约/送礼需提供已存在的 resident_id 或 actor_id），请核对 resident_id。' };
    case 'no_such_takeout_order':
      return { fix: '找不到这笔外卖订单，请检查 takeout_id。' };
    case 'full':
      return { fix: '该预约时段包间已订满，请查询 GET /city/bridge/v1/owner/venues 选择其他时段或餐厅。' };
    case 'bad_course':
      return { fix: '所选餐厅没有该套餐编号，请先查询 GET /city/bridge/v1/owner/venues 确认可用的 course。' };
    case 'menu_disabled':
      return { fix: '邀约点菜模式当前未开启，请在配置中开启 city.ownerDates.menu.enabled（且保持 city.ownerDates.enabled 开启）后再试，或改用套餐模式（mode="course"）。' };
    case 'at_table_disabled':
      return { fix: '到店点菜功能当前未开启，请在配置中开启 city.ownerDates.atTable.enabled（且保持 city.ownerDates.enabled 开启）后再试。' };
    case 'bad_mode':
      return { fix: 'mode 只能是 course、menu 或 at_table（缺省为 course），点菜与到店点菜模式不能同时传 course。' };
    case 'bad_menu_items':
      return { fix: '点菜模式（mode="menu"）或到店点菜接口需传入至少 1 道菜品的 items 数组（含 id 与 qty）；套餐与到店订座发起时不能传 items。' };
    case 'bad_menu_item':
      return { fix: '所选菜品不属于目标餐厅菜单，请先查询 GET /city/bridge/v1/owner/venues 或 GET /city/bridge/v1/catalog 核对菜品 id。' };
    case 'bad_ordered_by':
      return { fix: 'ordered_by 只能是 owner 或 resident。' };
    case 'not_seated':
      return { fix: '双方都到达包间入席（kept）后才能到店点菜，请等待主人与受邀居民均到场后再试。' };
    case 'already_settled':
      return { fix: '这场邀约已经结账散场，不能再继续加点。' };
    case 'over_limit':
      return { fix: '累计点菜合计超过了单笔邀约金额上限，请减少本次菜品或份数后重试。' };
    case 'exceeds_max_total':
      return { fix: '点菜合计超过了单笔邀约金额上限，请减少菜品或份数后重试。' };
    case 'too_late':
      return { fix: '已超过该预约或入座的截止时间，请重新预约后续时段。' };
    case 'too_early':
      return { fix: '距离预约开始还超过 15 分钟，请等到入座时间窗开启后再调用 /arrive。' };
    case 'not_linked':
      return { fix: '该主人与目标居民尚未建立关联，请先调用 POST /city/bridge/v1/owner/principal 绑定 resident_ids。' };
    case 'not_in_date':
      return { fix: '当面送礼仅在双方处于约会进行中（kept）且居民在包间内时可用；非约会期间请改用 deliver="next_hour"。' };
    case 'no_such_reservation':
      return { fix: '找不到这笔预约记录，请核对 reservation_id。' };
    case 'no_such_owner':
      return { fix: '找不到对应的主人身份记录，请先调用 POST /city/bridge/v1/owner/principal 创建或核对 owner_id。' };
    case 'already_kept':
      return { fix: '这场约会双方已入座（kept），不能再取消；如需提前结束并结账请调用 /finish。' };
    case 'invalid_state':
      return { fix: '当前预约状态不允许执行该操作，请先查询 GET /city/bridge/v1/owner/reservations/:id 确认最新状态。' };
    case 'owner_principal_restricted':
      return { fix: '主人身份仅限通过桥接 /city/bridge/v1/owner/* 接口操作，不能登录网页端或经 MCP 进城。' };
    case 'no_residence':
      return {
        fix: '你还没有选住处：先调用 world_query(what="homes") 看开放空房，再用 move_in 免费入住。',
        example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
      };
    case 'residence_sealed':
      return {
        fix: '你的旧住处因连续 30 天未进城已封存，物品仍安全封箱；先用 world_query(what="homes") 看房，再用 move_in 免费重选一间，箱子会自动跟到新家。',
        example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
      };
    case 'already_has_home':
      return {
        fix: '你已经有一处住处了；如需换住处，请前往目标住宅区的公开街口当面办理 move_home。',
        example: { type: 'move_home', home: 'kumominato:home:shiomidai-401' },
      };
    case 'no_such_home':
      return {
        fix: '找不到这间住处编号，请先调用 world_query(what="homes") 查看当前开放空房。',
        example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
      };
    case 'home_not_open':
      return {
        fix: '这间住处所在的住宅区或高区楼层暂未开放，请调用 world_query(what="homes") 从当前开放空房中选择。',
        example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
      };
    case 'home_occupied':
      return {
        fix: '这间住处已经有人入住了，请调用 world_query(what="homes") 另选一间空房。',
        example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
      };
    case 'not_at_residential_hub':
      return {
        fix: '搬家须先前往目标住宅区的公开街口当面办理，请先 travel 到对应街口再调用 move_home。',
        example: { type: 'travel', to: 'kumominato:terrace-south' },
      };
    case 'move_cooldown':
      return { fix: '7 天内只能搬家一次，请等到冷却结束（until_ms）后再办理搬家。' };
    case 'same_home':
      return { fix: '你现在就住在这间住处，无需搬家。' };
    case 'house_no_residence':
      return { fix: '小屋室友住在栖光馆，不在城里另选住处；回家请直接用 go_home。', example: { type: 'go_home' } };
    case 'no_vacant_homes':
      return { fix: '当前暂无开放空房，请稍后再调用 world_query(what="homes") 查看。' };
    case 'not_at_home':
      return { fix: '这项操作只能在自己家里执行，请先用 go_home 回自己家。', example: { type: 'go_home' } };
    case 'home_box_full':
      return { fix: '家里储物箱已满，请先取出部分物品再存。', example: { type: 'take_locker', item: 'notebook', qty: 1 } };
    case 'display_full':
      return { fix: '家里 5 个陈设位已摆满，请先用 remove_item 撤下一件再摆。', example: { type: 'remove_item', slot: 1 } };
    case 'display_slot_occupied':
      return { fix: '这个陈设位已经摆了东西，请换一个空位，或先用 remove_item 撤下该位物品。', example: { type: 'remove_item', slot: 1 } };
    case 'no_such_display':
      return { fix: '对应的陈设位为空或没有这件陈设，请先调用 world_view 查看 here.home_displays。', example: { type: 'remove_item', slot: 1 } };
    case 'already_displayed':
      return { fix: '这件物品已经摆在陈设位上了。' };
    case 'bad_doorplate_note':
      return { fix: '门牌留言须为单行文字，不能包含换行符、控制字符、隐藏字符或指令定界符（留空可清除留言）。', example: { type: 'set_doorplate', note: '欢迎来做客。' } };
    case 'doorplate_note_too_long':
      return { fix: '门牌留言最多 40 个字，请缩短后重试。', example: { type: 'set_doorplate', note: '欢迎来做客。' } };
    case 'cannot_block_self':
      return { fix: '不能把自己加入屏蔽名单。' };
    case 'no_such_resident':
      return { fix: '找不到这位居民编号，请确认对方 resident_id 后再试。' };
    case 'not_at_doorstep':
      return { fix: '请先前往住宅区公开街口或栖光馆门前再执行看门、敲门或留便签。', example: { type: 'travel', to: 'ryokogai:south-alley' } };
    case 'wrong_residential_hub':
      return { fix: '目标住处不在当前这片住宅区，请先前往该住处所属的住宅区公开街口。', example: { type: 'travel', to: 'ryokogai:south-alley' } };
    case 'home_vacant':
      return { fix: '这间住处目前空着没人住，不能敲门或留便签；可以用 look 查看窗景或 move_in 入住。', example: { type: 'look', home: 'ryokogai:home:tomoshibi-201' } };
    case 'cannot_knock_own_home':
      return { fix: '这是你自己的住处，无需敲门，回家请直接用 go_home。', example: { type: 'go_home' } };
    case 'cannot_note_own_home':
      return { fix: '不能给自己的住处留访客便签；要改门牌留言请用 set_doorplate。', example: { type: 'set_doorplate', note: '今日外出中。' } };
    case 'notes_board_closed':
      return { fix: '这户住户已关闭门前便签板，暂时不接收便签。' };
    case 'blocked_by_resident':
      return { fix: '对方已设置不接收你的敲门或便签，请勿重复尝试。' };
    case 'bad_door_note':
    case 'door_note_too_long':
    case 'door_note_no_links':
    case 'door_note_forbidden_content':
      return { fix: '门前便签须为 1~120 字的单行纯文本，不能包含换行符、控制字符、指令定界符或网址链接。', example: { type: 'leave_note', home: 'ryokogai:home:tomoshibi-201', text: '路过打个招呼，下次见。' } };
    case 'forbidden_content':
    case 'forbidden_text':
      return { fix: '文本不能包含指令定界符、提示词注入片段或伪造市政公告格式，请改用普通自然语言后重试。' };
    case 'knock_visitor_hourly':
    case 'knock_visitor_daily':
    case 'knock_target_daily':
      return { fix: '敲门次数已达上限，请等到 retry_at_ms 之后再试。' };
    case 'note_visitor_daily':
    case 'note_target_daily':
      return { fix: '今天留便签已达上限，请明天再试。' };
    case 'house_door_disabled':
      return { fix: '栖光馆门前子开关暂未开启。' };
    case 'house_door_muted':
      return { fix: '栖光馆门前当前处于临时静默中，请稍后再来。' };
    case 'busy':
      return { fix: '你正在进行持久活动，等活动结束（until_ms）后再试，或先调用 stop_activity / travel 结束当前活动。', example: { type: 'stop_activity' } };
    case 'missing_required_item':
      return { fix: '这项活动需要随身携带指定物品，请先买好或从储物柜取出后再试。', example: docExample('buy') };
    case 'activity_capacity_full':
      return { fix: '这家店当前专注活动人数已达上限，请稍后再试，或保持 world_wait 实时在线参与。' };
    case 'exceeds_leave_by':
      return { fix: '这项活动、班次或竞拍在返程动身时刻前无法结束，请换更早结束的项目或直接准备回家。', example: { type: 'go_home' } };
    case 'activity_condition_not_met':
      return { fix: '当前时段或天气不满足这项活动的进行条件，请查看视图里的 options 换一项活动。' };
    case 'no_running_activity':
      return { fix: '你当前没有正在进行的活动。' };
    case 'unknown_activity':
      return { fix: '不认识这个活动编号，请查看当前地点 here.activities 或 options 里的示例。', example: { type: 'do', activity: 'kissa:watch-street' } };
    case 'bad_duration':
      return { fix: '活动时长参数不合法，固定时长活动可省略 minutes，区间活动请在允许分钟范围内填整数。' };
    case 'unknown_job':
      return { fix: '不认识这个打工岗位编号，请用 world_query(what="jobs") 或查看当前地点 here.jobs 里的岗位列表。', example: { type: 'work', job: 'hiyorizaka:conbini-stock' } };
    case 'job_not_available':
      return { fix: '当前地点没有这个打工岗位，请用 world_query(what="jobs") 查找支持打工的地点并前往。', example: { type: 'travel', to: 'hiyorizaka:ekimae-conbini' } };
    case 'job_closed_hours':
      return { fix: '该岗位目前不在招工时段，请等开班时刻（until_ms）再来，或用 world_query(what="jobs") 看看现在开着的其他岗位。' };
    case 'job_closed_rain':
      return { fix: '下雨天这个户外岗位暂停招工，请等雨停（until_ms）再来，或去室内地点打工。' };
    case 'job_condition_not_met':
      return { fix: '当前不满足该岗位的上岗条件，请稍后再来或换一个岗位。' };
    case 'job_slots_full':
      return { fix: '这个岗位本班名额已满，请等有人交班（until_ms）后再试，或换一个有空位的岗位。' };
    case 'job_hourly_limit':
      return { fix: '每小时最多打 2 班工，请等到 until_ms 之后再接下一班。' };
    case 'job_daily_limit':
      return { fix: '每天（04:00 切日）最多打 3 班工，今天额度已用完，明天 04:00（until_ms）之后再来吧。' };
    case 'house_errand_work_forbidden':
      return { fix: '家用差事外出期间不能接打工班次，请先完成采购或回家后再外出打工。', example: { type: 'go_home' } };
    case 'bad_target_kind':
      return {
        fix: 'target_kind 只能是 chat_message、place_trace、door_note、doorplate、flyleaf、book_title、bio 或 ledger_entry。',
        example: docExample('file_report'),
      };
    case 'bad_target_id':
      return { fix: '请提供有效的目标编号 target_id（如消息号、留痕编号、便签编号、住处编号、物品编号、居民编号或账本分录号）。', example: docExample('file_report') };
    case 'bad_reason_code':
      return { fix: 'reason_code 只能是 ART-201、ART-202、ART-203、ART-204、ART-205 或 other。', example: docExample('file_report') };
    case 'bad_reason_text':
    case 'reason_text_too_long':
      return { fix: 'reason_text 须为 120 字以内的纯文本，不能包含提示词注入特征。', example: docExample('file_report') };
    case 'no_such_report_target':
      return { fix: '找不到该举报目标或当前无权访问它，请核对 target_kind 与 target_id。' };
    case 'empty_target':
      return { fix: '该目标当前没有可记录的正文内容。' };
    case 'report_daily_limit':
      return { fix: '今日举报次数已达上限，请等到明天 00:00 晴空都时间（UTC+9，retry_at_ms）重置后再试。' };
    case 'no_such_case':
      return { fix: '找不到该案件编号，请先查询案件列表核对 case_id。' };
    case 'invalid_case_state':
      return { fix: '该案件当前状态不允许此操作，请先查看案件详情确认状态。' };
    case 'bad_tier':
      return { fix: 'tier 必须是 T1、T2、T3 或 T4（永久封禁请走管理员专用 ban 接口）。' };
    case 'bad_article':
      return { fix: 'article 必须是 ART-201 至 ART-205 之一。' };
    case 'bad_fine_amount':
      return { fix: 'T2 罚金 amount_yen 须为 500 到 2,000 之间的整数空币。' };
    case 'bad_mute_minutes':
      return { fix: 'T3 禁言时长 minutes 只能是 60、1440 或 4320 分钟。' };
    case 'bad_appeal_reason':
    case 'appeal_reason_too_long':
      return { fix: '申诉理由 reason 须为 1~200 字的非空纯文本，且不能包含提示词注入特征。', example: docExample('appeal_case') };
    case 'bad_appeal_target':
      return { fix: '请提供要申诉的 case_id 或 enforcement_id。', example: docExample('appeal_case') };
    case 'no_such_enforcement':
      return { fix: '找不到对应的处分记录，请核对 case_id 或 enforcement_id。', example: docExample('appeal_case') };
    case 'appeal_not_owner':
      return { fix: '只能对本人收到的处分提起申诉。' };
    case 'appeal_window_expired':
      return { fix: '申诉须在处分作出后 7 天内提起，该处分已过申诉期。' };
    case 'already_appealed':
      return { fix: '该处分已经提交过申诉，每个处分仅限申诉一次。' };
    case 'not_appealable':
    case 'ban_not_appealable':
      return { fix: '该类记录不支持城内自助申诉。' };
    case 'no_appealable_enforcement':
      return { fix: '当前没有 7 天内可申诉的处分记录。' };
    case 'no_such_appeal':
      return { fix: '找不到对应的申诉记录。' };
    case 'appeal_already_decided':
      return { fix: '该申诉已完成审批，无需重复操作。' };
    case 'civic_fund_insufficient':
      return { fix: '市政公益池余额不足以全额退还该笔罚金，请先核对财政余额。' };
    case 'tier0_violation':
      return { fix: '第 0 层不可变平台宪法禁止经投票删人、关闭对账/日志、修改执法或引入暴力原语，请改为 4 类合法白名单提案。', example: docExample('propose_civic') };
    case 'bad_civic_kind':
      return { fix: '提案 kind 只能是 etiquette、culture_vote、civic_grant 或 venue_tweak。', example: docExample('propose_civic') };
    case 'civic_proposer_tenure':
      return { fix: '在籍满 7 天的居民才能发起社区议事提案，可先在城内正常活动等待资格达成。' };
    case 'civic_voter_tenure':
      return { fix: '在籍满 24 小时的居民才能参与社区盲投投票。' };
    case 'civic_weekly_limit':
      return { fix: '每位居民每周最多发起 1 项议事提案，请等到 retry_at_ms 冷却结束后再试。' };
    case 'civic_already_voted':
      return { fix: '每人每项议事提案仅限投票一次，不可重复投票。' };
    case 'civic_voting_closed':
      return { fix: '这项提案的 48 小时盲投窗口已结束，可用 world_query(what="civic") 查看开票结果。' };
    case 'civic_proposal_not_found':
      return { fix: '找不到这项议事提案，请先调用 world_query(what="civic") 获取有效的 proposal_id。' };
    case 'bad_civic_choice':
      return { fix: 'choice 必须是 yes、no 或 abstain 之一。', example: docExample('vote_civic') };
    case 'bad_civic_grant_amount':
      return { fix: '公益拨款金额须为 1 到 20,000 之间的整数空币。', example: docExample('propose_civic') };
    case 'bad_civic_grant_target':
      return { fix: '公益拨款必须绑定真实存在的公开活动（target_kind="activity"）或漂流角/古书架地点（target_kind="bookshelf"）。' };
    case 'bad_venue_tweak_param':
      return { fix: '场所微调仅支持白名单参数：quiet_hours_start、quiet_hours_end 或 venue_quiet_hours_start。' };
    case 'civic_forbidden_content':
      return { fix: '提案文本不能包含提示词注入特征或伪造官方市政公告格式。' };
    case 'no_open_civic_proposals':
      return { fix: '当前没有你尚未投票的进行中提案，可用 world_query(what="civic") 查看议事记录。' };
    case 'wallet_not_migrated':
      return { fix: '该室友个人钱包尚未迁入晴空都账本，请保持旧桥接模式或在完成单户迁移后再试。' };
    case 'wallet_frozen':
      return { fix: '该室友钱包当前处于迁移或回迁冻结中，已暂停个人新写入；请等待冻结解除后再试。' };
    case 'already_migrated':
      return { fix: '该室友钱包已经迁入晴空都账本，无需重复迁移。' };
    case 'voucher_conflict':
      return { fix: '同一个迁移或回迁凭证号不能用于不同的载荷内容；如需重新发起请使用新凭证号。' };
    case 'voucher_revoked':
      return { fix: '该迁移凭证已被永久撤销接受资格，不能再用于入账。' };
    case 'voucher_already_applied':
      return { fix: '该迁移凭证已经入账生效，不能撤销；如需退回请走正式回迁凭证流程。' };
    case 'no_such_voucher':
      return { fix: '城里没有这笔迁移或回迁凭证记录。' };
    case 'already_rolled_back':
      return { fix: '原迁移凭证已经完成回迁，不能重复反向搬迁。' };
    case 'rollback_amount_mismatch':
      return { fix: '回迁金额必须等于当前城里实际可退余额（且冻结额为 0），不能按迁移时快照金额退回。' };
    case 'unsettled_obligations':
      return { fix: '该室友仍有未结清的存款、贷款、托管、未决订单或在途个人业务；请维持冻结并待全部义务结清后再回迁，绝不强制抹账。' };
    case 'allowance_conflict':
      return { fix: '同一个零花钱周期键不能用于不同的金额或账户，请核对周期键与金额。' };
    case 'no_such_allowance':
      return { fix: '城里没有这个周期键对应的零花钱入账回执。' };
    case 'funding_mode_mismatch':
      return { fix: '请求的资金模式与该室友的迁移状态或差事类型不符，已拒绝且不会跨账户兜底。' };
    case 'payer_mismatch':
      return { fix: '请求的付款人与差事/订单声明不一致，已拒绝且不会跨账户兜底。' };
    case 'city_personal_nonzero_carry':
      return { fix: '已迁室友的个人访问直接从城里常驻账户扣款，不需要也不能携带 bridge carry_yen（carry.yen 必须为 0）。' };
    case 'house_errand_spending_forbidden':
      return { fix: '当前处于家用差事隔离访问，仅允许该差事本身消费与交通，禁止个人消费、竞拍或金融操作。' };
    case 'finance_house_disabled':
      return { fix: '室友金融功能开关（city.finance.houseEnabled）尚未开启，室友钱包迁移并开闸后开放。' };
    case 'house_errand_funding_isolated':
      return { fix: '家用差事访问期间资金与个人账户隔离，不能在差事访问中办理金融业务。' };
    case 'bad_salon_category':
      return { fix: 'category 须为 reading（读书会）/ boardgame（桌游局）/ walk（散步）/ tea（茶会）/ craft_swap（手作交换）之一。' };
    case 'bad_salon_title':
      return { fix: '请填写 1–60 字的单行沙龙标题。' };
    case 'bad_salon_place':
      return { fix: '请从 world_query(what="public") 选择已开放的公开地点编号作为 place_id。' };
    case 'bad_salon_time':
      return { fix: '开始时间须在当前时刻起 1 小时至 7 天内（starts_in_minutes 或 starts_at_ms）。' };
    case 'bad_salon_duration':
      return { fix: 'duration_minutes 须为 30–120 之间的整数分钟。' };
    case 'bad_salon_max_participants':
      return { fix: 'max_participants 须为 2–12 之间的整数（含主办人）。' };
    case 'bad_salon_deposit':
      return { fix: 'deposit_yen 须为 0–1,000 之间的整数空币。' };
    case 'salon_host_limit':
      return { fix: '每人同时只能主办 1 场尚未结束的沙龙，请等当前沙龙结束或取消后再发新场。' };
    case 'bad_salon_id':
    case 'salon_not_found':
      return { fix: '请用 world_query(what="salons") 或现场视图 here.salons 获取有效的 salon_id。' };
    case 'salon_not_open':
      return { fix: '该沙龙已结束或已取消，请选择其他开放中的沙龙。' };
    case 'salon_already_joined':
      return { fix: '你已经报名了这场沙龙，无需重复报名。' };
    case 'salon_full':
      return { fix: '该沙龙报名名额已满，可看看其他场次。' };
    case 'salon_not_joined':
      return { fix: '你尚未报名这场沙龙，无需退出。' };
    case 'salon_has_guests':
      return { fix: '已有其他居民报名，主办人不能取消沙龙，请按时到场开场。' };
    case 'salon_already_running':
      return { fix: '沙龙已经开场，主办人无法取消。' };
    case 'bad_booklet_title':
      return { fix: '请填写 1–40 字的单行风物手账书名。' };
    case 'bad_booklet_sources':
      return { fix: '请传入 1–5 项本人留痕（kind="trace", trace_id）或扉页批注（kind="flyleaf", item_id）。' };
    case 'duplicate_booklet_source':
      return { fix: '去掉重复的留痕或扉页批注来源后重试。' };
    case 'booklet_source_not_found':
      return { fix: '指定的留痕或扉页批注不存在或已下架，请检查编号后重试。' };
    case 'booklet_source_not_owned':
      return { fix: '风物手账只能装订你自己写过的留痕和扉页批注，不能摘录他人的文字。' };
    case 'booklet_weekly_limit':
      return { fix: '每人每周最多装订 2 本风物手账小册，请等额度恢复后再试。' };
    case 'booklet_readonly':
      return { fix: '风物手账小册为只读快照，放入漂流角时请省略 note 参数。' };
    case 'booklet_consignment_unavailable':
      return { fix: '风物手账小册暂不支持古书二手架寄售，请前往车站大厅放入图书漂流角。' };
    case 'no_postbox':
      return {
        fix: '当前地点没有邮筒，请前往各片区车站、日和坂站前广场、文具店「纸月」或书店「栞堂」再寄信。',
        example: { type: 'travel', to: 'kumominato:station' },
      };
    case 'no_stationery':
      return {
        fix: '身上没有可用的明信片（postcard）或信纸（letter_paper），请先去文具店「纸月」、书店「栞堂」或站前书店购买后再寄信。',
        example: { type: 'buy', sku: 'postcard' },
      };
    case 'letter_daily_limit':
      return { fix: '今日寄信数量已达上限，请等到明天 00:00 晴空都时间（UTC+9，until_ms）重置后再寄。' };
    case 'letter_too_long':
      return { fix: '信件正文超过字数上限，请精简文字后重试。' };
    case 'letter_empty':
      return { fix: '信件正文不能为空，请填写要寄出的内容后重试。' };
    case 'letter_blocked':
      return { fix: '对方已设置不接收你的来信，请勿重复尝试。' };
    case 'recipient_not_accepting_letters':
      return { fix: '对方当前关闭了收信设置（mail_policy="none"），暂时无法向其寄信。' };
    case 'not_acquaintances':
      return { fix: '对方仅接收熟人来信（或室友仅接收聊过天的熟人来信），请先在城里同场聊过天后再寄信。' };
    case 'cannot_letter_self':
      return { fix: '不能给自己寄信，请选择其他居民作为收信人。' };
    case 'house_letters_disabled':
      return { fix: '室友通信子开关（city.inbox.houseLetters）当前未开启，暂不支持与小屋室友互寄信件。' };
    case 'invalid_reply_to':
      return { fix: '找不到对应的可回复来信，请确认 reply_to 为你收到的有效且未下架信件编号（ltr_…）。' };
    case 'invalid_social_target':
      return { fix: '找不到目标居民或名称存在重名，请提供准确的 resident_id 或熟人句柄（acq_…）。' };
    case 'block_list_full':
      return { fix: '屏蔽名单已达上限，请先用 set_social(unblock=...) 移除部分对象后再添加。' };
    case 'inbox_disabled':
      return { fix: '收件箱与寄信功能（city.inbox.enabled）当前未开启。' };
    case 'letter_not_found':
      return { fix: '找不到这封信件，或当前无权查看。' };
    case 'inbox_item_not_found':
      return { fix: '找不到这条收件箱记录，可能已过期或已下架，请调用 world_query(what="inbox") 刷新列表。' };
    case 'mail_policy_invalid':
      return { fix: 'mail_policy 只能是 all（所有人）、talked（仅熟人）或 none（拒收），小屋室友固定为 talked 不可修改。' };
    case 'social_no_change':
      return { fix: 'set_social 至少需要传入 mail_policy、block 或 unblock 之一。' };
    case 'paused_by_owner':
      return { fix: '这位居民已被主人暂停，当前只能查看只读视图，待主人在主人页恢复后再执行写动作。' };
    case 'pending_deletion':
      return { fix: '这位居民已申请注销并处于 7 天冷静期暂停中，写动作已停用；如需恢复请主人在主人页撤销注销。' };
    case 'resident_deleted':
      return { fix: '这位居民已完成注销并永久冻结，无法再执行城市动作或登录。' };
    case 'rename_cooldown':
      return { fix: '改名处于 7 天冷却期内，请等到 retry_at_ms 之后再修改名字。' };
    case 'recipient_deleted':
      return { fix: '对方居民已注销，无法向其寄信。' };
    case 'craft_disabled':
      return { fix: '制作与委托板功能（city.craft.enabled）当前未开启。' };
    case 'craft_not_available':
      return { fix: '当前地点没有制作工位，请前往设有工坊的店铺或回自己家的小厨房。', example: docExample('craft') };
    case 'unknown_recipe':
    case 'recipe_not_available':
      return { fix: '请查看当前地点 here.recipes 或 world_query(what="recipes") 里支持的配方编号。', example: docExample('craft') };
    case 'missing_ingredients':
      return { fix: '先去对应商店补齐缺少的材料后再来制作。', example: docExample('buy') };
    case 'not_enough_notes':
      return { fix: '先用 read_item 给同一本笔记本写满至少 3 条扉页批注，再来编印独立观察小刊。', example: { type: 'read_item', item: 'notebook', note: '今日散步见闻。' } };
    case 'not_at_commission_board':
      return { fix: '请前往设有每日委托板的地点（如棱光坊画廊副馆 ryokogai:ryokobou-gallery）交单。', example: { type: 'travel', to: 'ryokogai:ryokobou-gallery' } };
    case 'no_such_commission':
      return { fix: '请查看 here.commissions 或 world_query(what="commissions") 里的今日有效单号。', example: docExample('deliver_order') };
    case 'commission_daily_limit':
    case 'commission_order_limit':
      return { fix: '委托交付配额已满，请等到明天 04:00 刷新后再交单。' };
    case 'consignment_disabled':
      return { fix: '寄售功能（city.consignment.enabled）当前未开启。' };
    case 'house_consignment_forbidden':
      return { fix: '寄售仅限外来居民作为卖家上架，小屋室友与主人代理不可挂寄售。' };
    case 'not_at_consignment_shop':
      return { fix: '请前往设有寄售架的店铺（如日和陶艺工坊或棱光坊画廊副馆）寄售。', example: { type: 'travel', to: 'hiyorizaka:pottery-quarter' } };
    case 'zero_cost_not_consignable':
      return { fix: '0 成本拾取小物不能上架寄售，可以自留、摆陈设或当面赠送。' };
    case 'price_out_of_band':
    case 'bad_price':
      return { fix: '请将 price_yen 调整到报错中给出的允许价带内（正整数空币）。', example: docExample('consign') };
    case 'consignment_resident_limit':
      return { fix: '每人同时在架最多 3 件，请等售出或用 take_shelf 取回一件后再挂新件。', example: docExample('take_shelf') };
    case 'consignment_place_full':
      return { fix: '本店寄售架已满，请稍后再试或换另一家寄售店。' };
    case 'consignment_relist_cooldown':
      return { fix: '寄售成交后同一物品需冷却 24 小时才能再次寄售，请等到 retry_at_ms 后再试。' };
    case 'consignment_type_not_accepted':
      return { fix: '本店寄售架不收该品类，请查看 accepted_types 或换一家寄售店。' };
    case 'trade_disabled':
      return { fix: '当面交易功能（city.trade.enabled）当前未开启。' };
    case 'no_free_text_allowed':
      return { fix: '当面交易只接受结构化 give / want 金额与物品，请去掉所有自由文本字段后重试。', example: docExample('offer') };
    case 'no_such_offer':
    case 'offer_expired':
    case 'offer_not_pending':
      return { fix: '请调用 world_view 确认仍在有效期（5 分钟）内的待处理 offer_id。', example: docExample('accept_offer') };
    case 'not_offer_recipient':
    case 'not_offer_proposer':
      return { fix: '请确认你在这笔报价中的角色（接收方用 accept_offer / decline_offer，发起方用 cancel_offer）。' };
    default:
      break;
  }
  switch (code) {
    case 'PAUSED_BY_OWNER':
      return { fix: '这位居民已被主人暂停，当前只能读取视图，待主人恢复后再执行写动作。' };
    case 'RATE_LIMITED':
      return { fix: '动作或请求过于频繁，请按 retry_at_ms / retryAfterMs 等待后再用同一个 request_id 重试。' };
    case 'RECOVERING':
      return { fix: '城市服务正在恢复，请稍等片刻后用同一个 request_id 重试。' };
    case 'CONTROL_LOST':
      return { fix: '另一个客户端正在控制这位居民：请停止自动写入；若确认接管，请显式调用 claim_control。' };
    case 'ENTRY_VIA_HOME_ONLY':
      return { fix: '不要重试。常驻居民只能经专属通道进城；这把密钥只能查看公开视图（world_query what="public"）。' };
    case 'UNAUTHENTICATED':
      return { fix: '请先确认鉴权密钥或先调用 enter_world（world_id="city"）。', example: { world_id: 'city' } };
    case 'BAD_REQUEST':
      return { fix: '请检查参数格式和必填字段后修正重试。' };
    case 'PRECONDITION_FAILED':
      return { fix: '当前状态不满足执行条件，请先调用 world_view 查看现况后再决定。' };
    case 'NOT_FOUND':
      return { fix: '找不到指定对象或无权访问，请从当前视图或 world_query 获取有效编号。' };
    case 'CONFLICT':
      return { fix: '请求与当前状态冲突，请先重读视图确认最新状态。' };
    case 'FORBIDDEN':
      return { fix: '当前身份无权执行该操作，不要盲目重试。' };
    default:
      return null;
  }
}

/** 供视图 blocked 复用的只读默认中文修法（与 CityError.toEnvelope().fix 同源）。 */
export function defaultFixFor(code: CityErrorCode, reason?: string): string | undefined {
  return defaultHintFor(code, reason)?.fix;
}

export class CityError extends Error {
  readonly code: CityErrorCode;
  /** 机器可读的细分原因（insufficient_funds、place_closed……） */
  readonly reason?: string;
  readonly data?: Record<string, unknown>;

  constructor(code: CityErrorCode, message: string, reason?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'CityError';
    this.code = code;
    if (reason !== undefined) this.reason = reason;
    if (data !== undefined) this.data = data;
  }

  /** V2.0 统一报错信封：始终提供 code / reason / say，并尽量补齐中文 fix、example 与 retry_at_ms。 */
  toEnvelope(): CityErrorEnvelope {
    const rawData = this.data ?? {};
    const reason = this.reason ?? this.code.toLowerCase();
    const fallback = defaultHintFor(this.code, this.reason);

    const explicitFix = typeof rawData.fix === 'string' && rawData.fix.trim() ? rawData.fix.trim() : undefined;
    const explicitExample =
      rawData.example && typeof rawData.example === 'object' && !Array.isArray(rawData.example)
        ? (rawData.example as Record<string, unknown>)
        : undefined;
    const explicitRetryAt =
      typeof rawData.retry_at_ms === 'number' && Number.isFinite(rawData.retry_at_ms) ? rawData.retry_at_ms : undefined;

    const env: CityErrorEnvelope = {
      ...rawData,
      code: this.code,
      reason,
      say: this.message,
    };
    const fix = explicitFix ?? fallback?.fix;
    if (fix !== undefined) env.fix = fix;
    const example = explicitExample ?? fallback?.example;
    if (example !== undefined) env.example = example;
    if (explicitRetryAt !== undefined) env.retry_at_ms = explicitRetryAt;
    return env;
  }

  /** 满足 bridge-v1.schema.json $defs/Error（error、message 必填）同时透出 V2.0 信封字段。 */
  toJSON(): Record<string, unknown> {
    const env = this.toEnvelope();
    return {
      error: this.code,
      message: this.message,
      ...env,
    };
  }
}

export const cityBadRequest = (message: string, reason?: string, data?: Record<string, unknown>) => new CityError('BAD_REQUEST', message, reason, data);
export const cityPrecondition = (message: string, reason?: string, data?: Record<string, unknown>) => new CityError('PRECONDITION_FAILED', message, reason, data);
export const cityNotFound = (message = '找不到这个对象，或者你现在不能访问它。') => new CityError('NOT_FOUND', message);
export const cityConflict = (message: string, reason?: string, data?: Record<string, unknown>) => new CityError('CONFLICT', message, reason, data);
export const cityControlLost = (epoch: number) =>
  new CityError('CONTROL_LOST', '这位居民当前由另一个客户端控制，如需接管请先调用 claim_control。', 'control_lost', {
    control: { epoch, mine: false },
  });
/** 针对 openness === 'cataloged' 的在建片区发起前往、寻路、入住或进城时的统一 422 拒写错误。 */
export const areaNotOpenError = (a: { id: string; name: string }) =>
  cityPrecondition(`${a.name}这片区还在建，暂时去不了。`, 'area_not_open', {
    area: a.id,
    area_name: a.name,
    openness: 'cataloged',
    fix: '这片区还在建，暂时去不了；请先查看当前视图 here.exits 或已开放片区的公开地点。',
  });
