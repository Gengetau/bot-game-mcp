/**
 * 城市里的动作（第一期）：travel / say / buy / consume / give / go_home，以及 feedback（反馈，见 feedback.ts）。
 *
 * 两个入口，同一套处理器：
 *  - 外部 bot：cityCommand()，经 MCP 的 world_act 进来。回执会过期（只管网络重试），每个主体每小时 / 每天有动作上限。
 *  - 小屋的室友：visitAct()，由内核的适配器经桥接接口代行。必须带访问号和当前的 domain_epoch，回执永久保存。
 * 处理过程同步，全部在一个事务里：状态、账本、物品、事件、回执、outbox 一起提交或一起回滚。
 */
import { advanceOnboarding, phoneOf, startFundAvailable } from './onboarding.js';
import {
  ackWhileAway,
  executeSetSocial,
  executeWriteLetter,
  pruneInboxAndLetters,
  recordAcquaintanceOnSay,
  type SetSocialInput,
  type WriteLetterInput,
} from './inbox.js';
import { performProposeCivic, performVoteCivic, pruneCivicSeenHistory } from './civic.js';
import { parseNpcInput, talkNpc } from './npcs.js';
import { actionDocOf } from './action-docs.js';
import { projectReceiptContent, receiptContentRefs, assertResidentAction } from './moderation.js';
import { performEscrow, performFinance } from './finance.js';
import { performClaimTreat, performLeaveTreat } from './treats.js';
import { performUgc } from './ugc.js';
import { writeChronicleNote } from './chronicle.js';
import { chooseMicro } from './micro-events.js';
import { joinRegionEvent } from './region-events.js';
import { sanitizeUserText } from '../core/text.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { REQUEST_ID_RE, sha256, stableStringify } from '../core/ids.js';
import { postActive } from './xmas-post-state.js';
import { privatePost } from './xmas-post.js';
import { performViaRegistry } from './action-registry.js';
import { formatKongbi } from './currency.js';
import {
  ACTIVITIES_ALLOWED_WHILE_BUSY,
  activityOrJobName,
  executeStopActivity,
  preflightStopActivity,
  runningActivity,
} from './activities.js';
import { executeWork, preflightWork } from './jobs.js';
import {
  executeCraft,
  executeDeliverOrder,
  preflightCraft,
  preflightDeliverOrder,
} from './craft.js';
import {
  executeAcceptMeet,
  executeCancelMeet,
  executeDeclineMeet,
  executeProposeMeet,
  parseAppointmentIdInput,
  parseProposeMeetInput,
} from './appointments.js';
import {
  executeConsign,
  executeConsignmentTake,
  hasConsignmentOrOpenShelfAtPlace,
  listConsignmentsAtPlace,
  openConsignmentByItemId,
  preflightConsign,
  resolveConsignmentAtPlace,
} from './consignment.js';
import {
  executeAcceptOffer,
  executeCancelOffer,
  executeDeclineOffer,
  executeOffer,
} from './trade.js';
import {
  BOOK_SHELF_BUYBACK_YEN,
  BOOK_SHELF_RESALE_YEN,
  bookCornerMode,
  findBridgeActivity,
  findGoodAtPlace,
  isCarryHome,
  itemName,
  itemType,
  place,
  placeHasCapability,
} from './catalog.js';
import { CityError, cityBadRequest, cityConflict, cityControlLost, cityPrecondition } from './errors.js';
import { feedbackSubmitterOf, recordFeedback } from './feedback.js';
import { pruneHousingDoorData } from './housing-door.js';
import { pruneHomeMail } from './home-mail.js';
import { pruneLawAutoSignals, recordAutoEnforceOutcome, submitAppealCase } from './enforcement.js';
import { recordLawCase } from './law-cases.js';
import {
  BRIDGE,
  SHOPS,
  addDisposed,
  addPlain,
  addPlainToLocker,
  addPurchasedInstances,
  addReturned,
  annotatePaperback,
  claimLockerDeposit,
  cornerBooksAt,
  createLockerDeposit,
  driftBookToCorner,
  expireLockerDeposit,
  heldItems,
  holdAccount,
  isAuctionPickupDepositId,
  ledger,
  lockerItems,
  purseOf,
  sanitizeItemMeta,
  storeToLocker,
  takeBookFromCorner,
  takeFromLocker,
  takeItems,
  transferItems,
  unholdAccount,
  wallet,
  walletOfAccount,
  type ItemRow,
  type LockerDepositRow,
} from './ledger.js';
import { ingredientIdOf, kernelEffectOf, kernelItemOf } from './mappings.js';
import { isOwnerBridgeResident } from './owner-dates.js';
import { recordExternalActionOutcome } from './owner-page.js';
import { runReconcile } from './reconcile.js';
import { card, resumeExpiredPresence, touchPresence, updateResidentProfile } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { stampAtStation } from './stamps.js';
import { noteBuffCompletion, noteHandDripPurchase, noteSoakComplete } from './buffs.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { doLeaveTrace, pruneTraces } from './traces.js';
import {
  assertCrossResidentTransfer,
  estimateHeldItemsOriginalValue,
} from './transfer-guard.js';
import { placeOpen, spendable, startTrip, tripView } from './trips.js';
import { VENUE_ACTIONS, performVenueGameAction } from './venue-games.js';
import { resolveTravelTarget } from './place-input.js';
import { MAX_SELF_VIEW_BYTES, cityItemsPage } from './views.js';
import {
  beginReturn,
  bodyEffect,
  clearChatWake,
  noteSpeech,
  openVisitOf,
  outboxActivityDone,
  outboxOrderCompleted,
  outboxOrderRefunded,
  outboxOrderResolved,
  outboxPurchase,
  visitById,
  wake,
  wakeForChat,
  withReceipt,
  type BridgeReceipt,
  type VisitPlan,
  type VisitRow,
} from './visits.js';
import { orderFundingOf, recordFundingBinding, visitFundingOf } from './wallet-migration.js';

export const CITY_ACTIONS = [
  'travel',
  'say',
  'buy',
  'consume',
  'give',
  'read_item',
  'inspect_item',
  'drift_book',
  'take_book',
  'store_locker',
  'take_locker',
  'stamp_station',
  'get_phone_number', 'collect_start_fund',
  'leave_trace',
  'update_profile',
  'feedback',
  'chronicle_note',
  'xmas_post',
  'micro_choose',
  'talk_npc',
  'bank_deposit', 'bank_withdraw', 'donate_civic',
  'bank_borrow', 'bank_repay',
  'escrow_post', 'escrow_claim', 'escrow_confirm', 'escrow_cancel',
  'leave_treat',
  'claim_treat',
  'file_report',
  'region_join',
  'appeal_case',
  'propose_civic',
  'vote_civic',
  'host_salon',
  'join_salon',
  'leave_salon',
  'bind_booklet',
  'write_letter',
  'set_social',
  'go_home',
  ...VENUE_ACTIONS,
] as const;

// ───────────────────────── 限速 ─────────────────────────

/** 滑动窗口：窗口里已经有 limit 次就拒绝，并告诉对方多久之后以及具体何时可以再来。 */
function rateCheck(
  c: CityService,
  subject: string,
  bucket: string,
  limit: number,
  windowMs: number,
  at: number,
  reason: string = bucket,
  message = '动作太密了，歇一会儿再来。',
): void {
  const rows = c.db.all<{ at: number }>('SELECT at FROM rate_log WHERE subject = ? AND bucket = ? AND at > ? ORDER BY at', subject, bucket, at - windowMs);
  if (rows.length >= limit) {
    const retryAfterMs = Math.max(1000, rows[rows.length - limit]!.at + windowMs - at);
    throw new CityError('RATE_LIMITED', message, reason, { retryAfterMs, retry_at_ms: at + retryAfterMs });
  }
}

function rateNote(c: CityService, subject: string, bucket: string, at: number): void {
  c.db.run('INSERT INTO rate_log(subject, bucket, at) VALUES (?,?,?)', subject, bucket, at);
}

/** 令牌桶：有令牌就用掉一个并返回 true。 */
function takeToken(c: CityService, subject: string, bucket: string, burst: number, perHour: number, at: number): boolean {
  const row = c.db.get<{ tokens: number; updated_at: number }>('SELECT tokens, updated_at FROM rate_buckets WHERE subject = ? AND bucket = ?', subject, bucket);
  const tokens = Math.min(burst, (row?.tokens ?? burst) + ((at - (row?.updated_at ?? at)) / 3600_000) * perHour);
  const ok = tokens >= 1;
  c.db.run('INSERT INTO rate_buckets(subject, bucket, tokens, updated_at) VALUES (?,?,?,?) ON CONFLICT(subject, bucket) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at', subject, bucket, ok ? tokens - 1 : tokens, at);
  return ok;
}

// ───────────────────────── 处理器 ─────────────────────────

type Action = Record<string, unknown> & { type?: unknown };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function qtyOf(v: unknown, max: number): number {
  if (v === undefined || v === null) return 1;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw cityBadRequest(`qty 要是 1 到 ${max} 的整数。`, 'bad_quantity');
  return v;
}

function mustBeAtPlace(r: CityResident): string {
  if (!r.place_id || r.trip_id) throw cityPrecondition('你还在路上，到了再说。', 'in_transit');
  return r.place_id;
}

/** 家用差事访问使用隔离系统账户 visit-house:<visit_id>，严禁在差事期间发生个人消费、个人收款或跨账户挪用。 */
function assertNotHouseErrandPersonalAction(c: CityService, visit: VisitRow | null, message: string): void {
  if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
    throw cityPrecondition(message, 'house_errand_spending_forbidden');
  }
}

function doTravel(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null): Record<string, unknown> {
  mustBeAtPlace(r);
  // 不公开的节点对谁都「不存在」：回家用 go_home；按店名解析时仅搜公开地点且不回显未知原始输入
  const resolved = resolveTravelTarget(c, r, str(a.to));
  if (resolved instanceof CityError) throw resolved;
  const dest = resolved.place;
  if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
    const plan = parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan);
    if (dest.id !== plan.destination) {
      throw cityPrecondition('家用买菜差事资金隔离中，不能改去与本次差事无关的地点。', 'house_errand_spending_forbidden');
    }
  }
  const trip = startTrip(c, r, dest.id, 'travel', at, visit);
  return {
    status: 'accepted',
    ...(resolved.matchedByName ? { resolved_to: dest.id } : {}),
    trip: tripView(trip, c, at),
  };
}

function doSay(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null, subject: string): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  // 单行剥离换行与零宽/Bidi 控制符，防止在纯文本视图里伪造段落；同时复用 INJECTION_RE 拦截提示词注入
  const text = sanitizeSingleLineText(sanitizeUserText(str(a.text)));
  if (!text) throw cityBadRequest('要说的话不能是空的。', 'text_empty');
  if ([...text].length > c.params.chatMaxChars) throw cityBadRequest(`一句话最多 ${c.params.chatMaxChars} 个字。`, 'text_too_long');
  if (hasForbiddenPlayerText(text)) throw cityBadRequest('发言内容包含不允许的符号、指令定界符或伪造市政公告格式。', 'forbidden_content');
  rateCheck(c, subject, 'chat', c.params.chatPerMinute, 60_000, at, 'chat', '说话太密了，歇一会儿再说。');
  rateNote(c, subject, 'chat', at);
  // 听众在说话的这一刻定下：同一个地点里在场的人。之后来的人听不到
  const audience = c.presentAt(placeId).filter((x) => x.resident_id !== r.resident_id);
  const { lastInsertRowid } = c.db.run('INSERT INTO chat_messages(place_id, sender_id, body, sent_at) VALUES (?,?,?,?)', placeId, r.resident_id, text, at);
  const messageId = Number(lastInsertRowid);
  for (const id of [r.resident_id, ...audience.map((x) => x.resident_id)]) c.db.run('INSERT INTO chat_audience(resident_id, message_id) VALUES (?,?)', id, messageId);
  recordAcquaintanceOnSay(c, r.resident_id, placeId, audience.map((x) => x.resident_id), at);
  const projection = { from: card(r), place: placeId, text, untrusted: true, message_id: messageId };
  for (const o of audience) {
    // 叫醒额度：说得密的时候不是每一句都叫醒对方；没叫醒时累计漏唤醒计数供本人视图提醒
    if (takeToken(c, o.resident_id, 'wake', c.params.wakeBurst, c.params.wakePerHour, at)) {
      c.emitTo([o.resident_id], 'chat', projection, at);
    } else {
      const key = `missed_wakes:${o.resident_id}`;
      const prev = Number(c.db.getMeta(key) ?? 0);
      const next = (Number.isFinite(prev) && prev > 0 ? Math.floor(prev) : 0) + 1;
      c.db.setMeta(key, String(next));
    }
    if (visit) noteSpeech(c, visit, o, 'she', placeId, at);
    if (o.origin === 'house') {
      const theirs = openVisitOf(c, o.resident_id);
      if (theirs && theirs.state === 'active') {
        noteSpeech(c, theirs, r, 'other', placeId, at);
        wakeForChat(c, visitById(c, theirs.visit_id)!, at, { from: { name: r.name }, place: placeId });
      } else if (theirs) {
        noteSpeech(c, theirs, r, 'other', placeId, at);
      }
    }
  }
  return { status: 'completed', message_id: messageId, heard_by: audience.length };
}

function doBuy(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null, receiptId?: string): Record<string, unknown> {
  assertNotHouseErrandPersonalAction(c, visit, '家用差事访问使用隔离家用资金，禁止手动个人购买或跨账户挪用。');
  const placeId = mustBeAtPlace(r);
  const p = place(placeId)!;
  const good = findGoodAtPlace(placeId, str(a.sku), c.catalogTime(at, r), false);
  if (!good) throw cityPrecondition('这里不卖这个。看视图里 here.goods。', 'no_such_good');
  if (!placeOpen(c, p, at).open) throw cityPrecondition(`${p.name}现在不营业。`, 'place_closed');
  const qty = qtyOf(a.qty, 9);
  const total = good.priceYen * qty;
  const fb = visit
    ? visitFundingOf(c, visit)
    : { funding_mode: 'city_personal' as const, payer: 'self' as const, funding_account: purseOf(r.resident_id) };
  const can = spendable(c, r, visit);
  if (can.yen < total) {
    // 钱是够的，只是动了回程车费就回不了家（规格 F12）
    if (walletOfAccount(c, fb.funding_account).available >= total) {
      throw cityPrecondition(`买了就回不了家：这要 ${formatKongbi(total)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`, 'return_fare_reserved', { price_yen: total, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen });
    }
    throw cityPrecondition(`钱不够：这要 ${formatKongbi(total)}，你能花的只有 ${formatKongbi(can.yen)}。`, 'insufficient_funds', { price_yen: total, spendable_yen: can.yen });
  }
  const orderId = c.id('ord');
  const insert = (status: 'pending' | 'completed') => {
    c.db.run('INSERT INTO orders(order_id, resident_id, visit_id, place_id, sku, type, quantity, yen, status, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', orderId, r.resident_id, visit?.visit_id ?? null, placeId, good.sku, good.type, qty, total, status, at, status === 'completed' ? at : null);
    recordFundingBinding(c, {
      entity_kind: 'order',
      entity_id: orderId,
      funding_mode: fb.funding_mode,
      payer: fb.payer,
      funding_account: fb.funding_account,
      created_at: at,
    });
  };
  if (c.failpoints.purchaseUnknown?.({ residentId: r.resident_id, sku: good.sku })) {
    // 店家那边的结果不知道：钱先锁住，不花也不退，订单留着等对账（规格 F9）
    holdAccount(c, fb.funding_account, total);
    insert('pending');
    c.emitTo([r.resident_id], 'order_pending', { order_id: orderId, what: good.name, yen: total }, at);
    return {
      status: 'pending',
      reason: 'outcome_unknown',
      order_id: orderId,
      ...(visit && receiptId ? { receipt_id: receiptId } : {}),
      ...(visit ? { item_key: `${orderId}:0` } : {}),
      held_yen: total,
      purse_yen: walletOfAccount(c, fb.funding_account).balance,
    };
  }
  insert('completed');
  ledger(c, `order:${orderId}`, 'purchase', good.assetId ? good.name : itemName(good.type), [[fb.funding_account, -total], [SHOPS, total]], visit?.visit_id ?? null);
  let itemId: string;
  if (good.assetId) {
    const ids = addPurchasedInstances(
      c,
      r.resident_id,
      good.type,
      qty,
      { domain: 'city_shop', sku: good.sku, asset_id: good.assetId, place_id: placeId },
      { title: good.name, created_at_ms: at },
      visit?.visit_id ?? null,
      'held',
    );
    itemId = ids[0]!;
  } else {
    itemId = addPlain(c, r.resident_id, good.type, qty, visit?.visit_id ?? null, 'acquired');
  }
  const rawKernel = kernelItemOf(good.type);
  const kernel =
    rawKernel?.kind === 'wardrobe_asset'
      ? good.assetId
        ? { kind: 'wardrobe_asset', item: good.assetId }
        : null
      : rawKernel;
  const ingredientId = ingredientIdOf(good.type);
  const itemKey = `${orderId}:0`;
  if (visit) {
    outboxPurchase(c, visit, at, {
      what: good.name,
      yen: -total,
      detail: {
        order_id: orderId,
        ...(receiptId ? { receipt_id: receiptId } : {}),
        item_key: itemKey,
        engine_item_id: itemId,
        place: placeId,
        sku: good.sku,
        type: good.type,
        qty,
        unit_price_yen: good.priceYen,
        ...(kernel ? { kernel } : {}),
        ...(ingredientId ? { ingredient_id: ingredientId } : {}),
      },
    });
  }
  noteHandDripPurchase(c, r.resident_id, placeId, good.sku, at);
  const receiptItem = {
    ...(receiptId ? { receipt_id: receiptId } : {}),
    order_id: orderId,
    item_key: itemKey,
    engine_item_id: itemId,
    sku: good.sku,
    type: good.type,
    qty,
    unit_price_yen: good.priceYen,
    total_yen: total,
    ...(kernel ? { kernel } : {}),
    ...(ingredientId ? { ingredient_id: ingredientId } : {}),
  };
  return {
    status: 'completed',
    order_id: orderId,
    ...(visit && receiptId ? { receipt_id: receiptId } : {}),
    ...(visit ? { item_key: itemKey } : {}),
    ...(visit && kernel ? { kernel } : {}),
    ...(visit && ingredientId ? { ingredient_id: ingredientId } : {}),
    item: {
      item_id: itemId,
      type: good.type,
      name: good.assetId ? good.name : itemName(good.type),
      qty,
      ...(good.assetId ? { instance: true } : {}),
      ...(visit && kernel ? { kernel } : {}),
      ...(visit && ingredientId ? { ingredient_id: ingredientId } : {}),
    },
    ...(visit ? { receipt_items: [receiptItem] } : {}),
    paid_yen: total,
    purse_yen: wallet(c, r.resident_id).balance,
  };
}

const ITEM_ID_LIKE_RE = /^(?:it|itm|curio)[_:]/i;

/**
 * 动作里指的是哪种物品：支持 item_id（物品行编号）与 item（物品类型），且两者互认（V2.0 5.6 / #404）：
 * 若模型把物品编号写进了 item，或把类型名（如 coffee）写进了 item_id，自动识别。
 */
function resolveItem(c: CityService, r: CityResident, a: Action): { what: { itemId?: string; type?: string }; type: string } {
  const rawItemId = str(a.item_id).trim();
  const rawItem = str(a.item).trim();
  const raw = rawItemId || rawItem;
  if (!raw) {
    throw cityBadRequest('要说清楚是哪件东西：item_id（视图 items 里的编号）或 item（物品类型，例如 "cookie"）。', 'no_such_item');
  }
  const exact = heldItems(c, r.resident_id).find((i) => i.item_id === raw);
  if (exact) return { what: { itemId: exact.item_id }, type: exact.type };
  if (itemType(raw)) return { what: { type: raw }, type: raw };
  if (rawItemId || ITEM_ID_LIKE_RE.test(raw) || Boolean(c.db.get('SELECT 1 AS x FROM items WHERE item_id = ?', raw))) {
    throw cityPrecondition('你身上没有这件东西。', 'not_enough_items');
  }
  throw cityBadRequest('要说清楚是哪件东西：item_id（视图 items 里的编号）或 item（物品类型，例如 "cookie"）。', 'no_such_item');
}

function doConsume(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null): Record<string, unknown> {
  const { what, type } = resolveItem(c, r, a);
  const kind = itemType(type)?.kind;
  if (kind !== 'food' && kind !== 'drink') throw cityPrecondition(`${itemName(type)}不是吃的喝的。`, 'not_edible');
  const qty = qtyOf(a.qty, 9);
  // 引擎不替她算身体：只记下「吃了什么」，由内核按自己的规则结算（规格 3.7）
  const engineKind = kind === 'drink' ? 'drank' : 'ate';
  const effectId = visit ? bodyEffect(c, visit, at, { engine_kind: engineKind, engine_type: type, qty, kernel_effect: kernelEffectOf(engineKind, type) }) : undefined;
  takeItems(c, r.resident_id, what, qty, visit?.visit_id ?? null, 'consumed', effectId ? { effectId } : {});
  return { status: 'completed', consumed: { type, name: itemName(type), qty }, ...(effectId ? { effect_id: effectId } : {}) };
}

function doGive(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const to = c.presentAt(placeId).find((x) => x.resident_id === str(a.to) && x.resident_id !== r.resident_id);
  // 对方不在这个地点：不说在哪儿、是不是离线
  if (!to) throw cityPrecondition('对方不在这里。', 'not_here');
  const { what, type } = resolveItem(c, r, a);
  const qty = qtyOf(a.qty, 9);
  const rows = heldItems(c, r.resident_id).filter((i) => (what.itemId ? i.item_id === what.itemId : i.type === what.type));
  const total = rows.reduce((n, i) => n + i.quantity, 0);
  if (rows.length === 0 || total < qty) throw cityPrecondition('你身上没有这么多。', 'not_enough_items');
  // 统一走跨居民价值流转检查（V2-PLAN §4.5 ①②：24 小时锁与 JST 日限额；开关关时自动放行，室友不受影响）
  const valueYen = estimateHeldItemsOriginalValue(c, r.resident_id, what, qty);
  assertCrossResidentTransfer(c, { from: r, to, valueYen, at });
  const theirs = to.origin === 'house' ? (openVisitOf(c, to.resident_id) ?? null) : null;
  const moved = transferItems(c, r.resident_id, to.resident_id, what, qty, visit?.visit_id ?? null, theirs?.visit_id ?? null);
  const gift = { type, name: itemName(type), qty, ...(moved.instanceItemId ? { item_id: moved.instanceItemId, instance: true } : {}) };
  c.emitTo([to.resident_id], 'gift_received', { from: card(r), item: gift, place: placeId }, at);
  if (theirs && theirs.state === 'active') wake(c, theirs, 'gift_received', at, { from: { name: r.name }, item: gift, place: placeId });
  return { status: 'completed', given: gift, to: card(to) };
}

function mustBeAtLocker(r: CityResident): string {
  const placeId = mustBeAtPlace(r);
  const p = place(placeId);
  if (!p || p.type !== 'station') {
    throw cityPrecondition('这里没有公共储物柜，请先去车站大厅。', 'not_at_locker');
  }
  return placeId;
}

/** 宽容解析物品选择器（item_id 与 item 互认，按 held / locker 匹配已有物品行或物品类型名）。 */
function resolveSelector(c: CityService, r: CityResident, a: Action, scope: 'held' | 'locker'): { itemId?: string; type?: string } {
  const rawItemId = str(a.item_id).trim();
  const rawItem = str(a.item).trim();
  const raw = rawItemId || rawItem;
  if (!raw) throw cityBadRequest('要说清楚是哪件东西：item_id 或 item（物品类型）。', 'no_such_item');
  const pool = scope === 'locker' ? lockerItems(c, r.resident_id) : heldItems(c, r.resident_id);
  if (pool.some((i) => i.item_id === raw)) return { itemId: raw };
  if (itemType(raw)) return { type: raw };
  if (rawItemId || ITEM_ID_LIKE_RE.test(raw) || Boolean(c.db.get('SELECT 1 AS x FROM items WHERE item_id = ?', raw))) {
    return { itemId: raw };
  }
  return { type: raw };
}

function doStoreLocker(c: CityService, r: CityResident, a: Action, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtLocker(r);
  const what = resolveSelector(c, r, a, 'held');
  const qty = qtyOf(a.qty, 99);
  const recipientId = a.recipient_id === undefined || a.recipient_id === null ? undefined : typeof a.recipient_id === 'string' ? a.recipient_id.trim() : null;
  if (recipientId === null) throw cityBadRequest('recipient_id 必须是居民 ID 字符串。', 'bad_recipient');
  if (a.voucher !== undefined && typeof a.voucher !== 'boolean') throw cityBadRequest('voucher 必须是布尔值。', 'bad_voucher');
  const issueVoucher = a.voucher === true;
  if ((recipientId && recipientId.length > 0) || issueVoucher) {
    const at = c.now();
    // 跨居民防刷检查（含 24h 锁、禁转 human、同账号限额与日限额）由 createLockerDeposit 统一执行
    const created = createLockerDeposit(
      c,
      r.resident_id,
      what,
      qty,
      placeId,
      { ...(recipientId ? { recipientId } : {}), issueVoucher, visitId: visit?.visit_id ?? null },
      at,
    );
    return {
      status: 'completed',
      deposit: {
        deposit_id: created.deposit.deposit_id,
        item_id: created.deposit.item_id,
        type: created.deposit.type,
        name: itemName(created.deposit.type),
        qty: created.deposit.quantity,
        place_id: created.deposit.place_id,
        expires_at_ms: created.deposit.expires_at,
        ...(created.deposit.recipient_id ? { recipient_id: created.deposit.recipient_id } : {}),
        ...(created.voucherCode ? { voucher_code: created.voucherCode } : {}),
      },
    };
  }
  const stored = storeToLocker(c, r.resident_id, what, qty, visit?.visit_id ?? null);
  return { status: 'completed', stored: { ...stored, name: itemName(stored.type) } };
}

function doTakeLocker(c: CityService, r: CityResident, a: Action, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const p = place(placeId);
  const voucher = typeof a.voucher === 'string' ? a.voucher.trim() : '';
  const depositId = typeof a.deposit_id === 'string' ? a.deposit_id.trim() : '';
  const isStation = p?.type === 'station';
  // 竞拍柜满留店待领：仅允许在原竞拍茶屋凭 dep_auc_ 前缀 deposit_id 领取，不开放个人柜或车站凭条
  const isAuctionPickupAtVenue = Boolean(
    p && placeHasCapability(p, 'auction_house') && depositId && !voucher && isAuctionPickupDepositId(depositId),
  );
  if (!isStation && !isAuctionPickupAtVenue) {
    throw cityPrecondition('这里没有公共储物柜，请先去车站大厅。', 'not_at_locker');
  }
  if (voucher || depositId) {
    const at = c.now();
    // 跨居民防刷检查（含匿名凭条领取）由 claimLockerDeposit 统一执行
    const claimed = claimLockerDeposit(
      c,
      r.resident_id,
      placeId,
      { ...(depositId ? { depositId } : {}), ...(voucher ? { voucher } : {}) },
      visit?.visit_id ?? null,
      at,
    );
    return {
      status: 'completed',
      retrieved: {
        item_id: claimed.item_id,
        type: claimed.type,
        name: itemName(claimed.type),
        qty: claimed.qty,
        deposit_id: claimed.deposit.deposit_id,
        from_resident_id: claimed.deposit.sender_id,
      },
    };
  }
  const what = resolveSelector(c, r, a, 'locker');
  // 若传 item_id 但柜中没有，先做友好检查
  if (what.itemId && !lockerItems(c, r.resident_id).some((i) => i.item_id === what.itemId)) {
    throw cityPrecondition('你的储物柜里没有这件东西。', 'not_enough_items');
  }
  const qty = qtyOf(a.qty, 99);
  const retrieved = takeFromLocker(c, r.resident_id, what, qty, visit?.visit_id ?? null);
  return { status: 'completed', retrieved: { ...retrieved, name: itemName(retrieved.type) } };
}

function doReadItem(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const what = resolveSelector(c, r, a, 'held');
  if (a.title !== undefined && typeof a.title !== 'string') throw cityBadRequest('title 必须是字符串。', 'bad_title');
  const annotated = annotatePaperback(
    c,
    r.resident_id,
    what,
    {
      ...(typeof a.title === 'string' ? { title: a.title } : {}),
      ...(a.note !== undefined ? { note: a.note as string } : {}),
      placeId,
      residentName: r.name,
      visitId: visit?.visit_id ?? null,
    },
    at,
  );
  return { status: 'completed', item: { ...annotated, name: itemName(annotated.type), instance: true } };
}

export function inspectSingleItem(c: CityService, r: CityResident, rawItemId: string): Record<string, unknown> {
  const itemId = rawItemId.trim();
  if (!itemId) throw cityBadRequest('inspect_item 需要传 item_id。', 'no_such_item');
  const row = c.db.get<ItemRow & Row>('SELECT * FROM items WHERE item_id = ? AND quantity > 0', itemId);
  if (!row) throw new CityError('NOT_FOUND', '找不到这件物品，或你无权查看详情。', 'no_such_item');

  const isOwnHomeSpace =
    c.housingEffective &&
    row.owner_id === r.resident_id &&
    row.state === 'space' &&
    !c.db.get("SELECT 1 AS x FROM venue_auctions WHERE item_id = ? AND status <> 'settled'", row.item_id);
  const isMine = (row.owner_id === r.resident_id && (row.state === 'held' || row.state === 'locker')) || isOwnHomeSpace;
  const openConsign =
    c.economyV25SchemaReady && row.state === 'shelf' && r.place_id
      ? openConsignmentByItemId(c, row.item_id, r.place_id)
      : undefined;
  const atHereCorner =
    Boolean(r.place_id && !r.trip_id) &&
    (row.state === 'shelf' || row.state === 'drift') &&
    row.shelf_place_id === r.place_id &&
    (!openConsign || openConsign.status === 'active' || openConsign.seller_id === r.resident_id);
  const forMyPickup =
    Boolean(r.place_id && !r.trip_id && row.state === 'locker') &&
    Boolean(
      c.db.get<LockerDepositRow & Row>(
        "SELECT deposit_id FROM locker_deposits WHERE item_id = ? AND status = 'active' AND place_id = ? AND recipient_id = ?",
        itemId,
        r.place_id,
        r.resident_id,
      ),
    );

  if (!isMine && !atHereCorner && !forMyPickup) {
    throw new CityError('NOT_FOUND', '找不到这件物品，或你无权查看详情。', 'no_such_item');
  }
  const rawMeta = row.instance === 1 ? parseJson<Record<string, unknown> | null>(row.meta_json, null) : null;
  const meta = rawMeta ? sanitizeItemMeta(rawMeta) : null;
  const description = itemType(row.type)?.description;
  return {
    item: {
      item_id: row.item_id,
      type: row.type,
      name: itemName(row.type),
      ...(description ? { description } : {}),
      qty: row.quantity,
      instance: row.instance === 1,
      state: row.state,
      ...(row.state === 'shelf' ? { price_yen: Number(row.shelf_price_yen ?? BOOK_SHELF_RESALE_YEN) } : {}),
      ...(row.shelf_place_id ? { place_id: row.shelf_place_id } : {}),
      ...(meta ? { meta } : {}),
    },
  };
}

function doInspectItem(c: CityService, r: CityResident, a: Action): Record<string, unknown> {
  if (a.item_id === undefined && a.item === undefined && (a.offset !== undefined || a.limit !== undefined || a.scope !== undefined)) {
    const scope = a.scope === undefined ? 'held' : a.scope;
    if (scope !== 'held' && scope !== 'locker') throw cityBadRequest('scope 只能是 held 或 locker。', 'bad_scope');
    const offset = a.offset === undefined ? 0 : Number(a.offset);
    if (!Number.isInteger(offset) || offset < 0) throw cityBadRequest('offset 要是非负整数。', 'bad_offset');
    const limit = a.limit === undefined ? 10 : Number(a.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw cityBadRequest('limit 要是 1 到 20 的整数。', 'bad_limit');
    return {
      status: 'completed',
      ...cityItemsPage(c, r, scope, offset, limit, MAX_SELF_VIEW_BYTES - 128),
    };
  }
  const raw = str(a.item_id).trim() || str(a.item).trim();
  if (!raw) throw cityBadRequest('inspect_item 需要传 item_id 或 item。', 'no_such_item');
  if (itemType(raw)) {
    const held = heldItems(c, r.resident_id).filter((i) => i.type === raw);
    const locker = lockerItems(c, r.resident_id).filter((i) => i.type === raw);
    const p = r.place_id && !r.trip_id ? place(r.place_id) : undefined;
    const cornerMode = bookCornerMode(p);
    const corner = cornerMode && p ? cornerBooksAt(c, cornerMode, p.id, 5).filter((i) => i.type === raw) : [];
    const consignAtHere =
      c.consignmentEffective && p && hasConsignmentOrOpenShelfAtPlace(c, p, c.now())
        ? listConsignmentsAtPlace(c, p.id, r.resident_id, 20).filter((g) => g.type === raw)
        : [];
    const pick =
      held.find((i) => i.instance === 1) ??
      held[0] ??
      locker.find((i) => i.instance === 1) ??
      locker[0] ??
      corner[0] ??
      (consignAtHere[0] ? { item_id: consignAtHere[0].item_id } : undefined);
    if (!pick) throw new CityError('NOT_FOUND', '找不到这件物品，或你无权查看详情。', 'no_such_item');
    return { status: 'completed', ...inspectSingleItem(c, r, pick.item_id) };
  }
  return { status: 'completed', ...inspectSingleItem(c, r, raw) };
}

function doDriftBook(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const p = place(placeId)!;
  const what = resolveSelector(c, r, a, 'held');
  if (placeId === 'ryokogai:shiorido') {
    assertNotHouseErrandPersonalAction(c, visit, '家用差事访问中禁止进行古书寄售收款。');
    if (!placeOpen(c, p, at).open) throw cityPrecondition(`${p.name}现在不营业。`, 'place_closed');
    const res = driftBookToCorner(
      c,
      r.resident_id,
      what,
      'shelf',
      placeId,
      r.name,
      visit?.visit_id ?? null,
      at,
      typeof a.note === 'string' ? a.note : a.note === undefined ? undefined : (a.note as string),
      BOOK_SHELF_RESALE_YEN,
    );
    ledger(
      c,
      `shelf_sell:${res.item_id}:${c.id('tx')}`,
      'shelf_sell',
      '古书寄售',
      [
        [SHOPS, -BOOK_SHELF_BUYBACK_YEN],
        [purseOf(r.resident_id), BOOK_SHELF_BUYBACK_YEN],
      ],
      visit?.visit_id ?? null,
    );
    if (visit) outboxPurchase(c, visit, at, { what: '古书寄售', yen: BOOK_SHELF_BUYBACK_YEN, detail: { place: placeId, item_id: res.item_id } });
    return {
      status: 'completed',
      mode: 'shelf',
      item: { ...res, name: itemName(res.type), instance: true, resale_yen: BOOK_SHELF_RESALE_YEN },
      received_yen: BOOK_SHELF_BUYBACK_YEN,
      purse_yen: wallet(c, r.resident_id).balance,
    };
  }
  if (bookCornerMode(p) === 'drift') {
    const res = driftBookToCorner(
      c,
      r.resident_id,
      what,
      'drift',
      placeId,
      r.name,
      visit?.visit_id ?? null,
      at,
      typeof a.note === 'string' ? a.note : a.note === undefined ? undefined : (a.note as string),
    );
    return { status: 'completed', mode: 'drift', item: { ...res, name: itemName(res.type), instance: true } };
  }
  throw cityPrecondition('只有书店「栞堂」的古书二手架或车站大厅的图书漂流角可以放入文库本。', 'not_at_book_corner');
}

function doTakeBook(
  c: CityService,
  r: CityResident,
  a: Action,
  at: number,
  visit: VisitRow | null,
  actionName: 'take_book' | 'take_shelf' = 'take_book',
): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const p = place(placeId)!;
  const raw = str(a.consignment_id).trim() || str(a.item_id).trim() || str(a.item).trim();
  if (!raw) throw cityBadRequest(`${actionName} 需要传 item_id。`, 'no_such_item');

  // V2.5 寄售分流：在声明 consignment 的地点或跳蚤市临时寄售点，若命中未结寄售或当前地没有 book_corner，则交由寄售系统处理
  if (c.consignmentEffective && hasConsignmentOrOpenShelfAtPlace(c, p, at)) {
    const hasBookCorner = placeHasCapability(p, 'book_corner');
    if (!hasBookCorner) {
      return executeConsignmentTake(c, r, visit, at, raw);
    }
    const directConsign = openConsignmentByItemId(c, raw, placeId);
    if (directConsign || raw.startsWith('csg_')) {
      return executeConsignmentTake(c, r, visit, at, raw);
    }
    const resolvedConsign = resolveConsignmentAtPlace(c, placeId, r.resident_id, raw);
    if (resolvedConsign.ok || resolvedConsign.issue.reason === 'ambiguous_item') {
      return executeConsignmentTake(c, r, visit, at, raw);
    }
  }

  const resolveBookId = (mode: 'shelf' | 'drift'): string => {
    if (!itemType(raw)) return raw;
    const matches = cornerBooksAt(c, mode, placeId, 5).filter((b) => b.type === raw);
    if (matches.length === 1) return matches[0]!.item_id;
    if (matches.length > 1) {
      throw cityBadRequest(`架上有 ${matches.length} 本${itemName(raw)}，请指定具体的 item_id。`, 'ambiguous_item', {
        candidates: matches.map((b) => b.item_id),
        example: { type: actionName, item_id: matches[0]!.item_id },
      });
    }
    return raw;
  };
  if (placeId === 'ryokogai:shiorido') {
    assertNotHouseErrandPersonalAction(c, visit, '家用差事访问中禁止购买二手架图书。');
    if (!placeOpen(c, p, at).open) throw cityPrecondition(`${p.name}现在不营业。`, 'place_closed');
    const itemId = resolveBookId('shelf');
    // 与 V2.5 寄售严格隔离：栞堂古书架只匹配非 open consignment 的 shelf 物品
    const row = c.economyV25SchemaReady
      ? c.db.get<ItemRow & Row>(
          "SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND shelf_place_id = ? AND quantity = 1 AND NOT EXISTS (SELECT 1 FROM consignments g WHERE g.item_id = items.item_id AND g.status IN ('active','expired_pending_pickup'))",
          itemId,
          placeId,
        )
      : c.db.get<ItemRow & Row>(
          "SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND shelf_place_id = ? AND quantity = 1",
          itemId,
          placeId,
        );
    if (!row) throw new CityError('NOT_FOUND', '二手架上已经没有这本书了。', 'no_such_item');
    const price = Number(row.shelf_price_yen ?? BOOK_SHELF_RESALE_YEN);
    const can = spendable(c, r);
    if (can.yen < price) {
      if (wallet(c, r.resident_id).available >= price) {
        throw cityPrecondition(`买了就回不了家：这要 ${formatKongbi(price)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`, 'return_fare_reserved', {
          price_yen: price,
          return_reserve_yen: can.returnReserveYen,
          spendable_yen: can.yen,
        });
      }
      throw cityPrecondition(`钱不够：这要 ${formatKongbi(price)}，你能花的只有 ${formatKongbi(can.yen)}。`, 'insufficient_funds', { price_yen: price, spendable_yen: can.yen });
    }
    const taken = takeBookFromCorner(c, r.resident_id, itemId, 'shelf', placeId, visit?.visit_id ?? null, at);
    const txKey = `shelf_buy:${itemId}:${c.id('tx')}`;
    ledger(c, txKey, 'purchase', '古书二手架', [[purseOf(r.resident_id), -price], [SHOPS, price]], visit?.visit_id ?? null);
    if (visit) outboxPurchase(c, visit, at, { what: '古书二手架', yen: -price, detail: { place: placeId, item_id: itemId } });
    return {
      status: 'completed',
      mode: 'shelf',
      item: { item_id: taken.row.item_id, type: taken.row.type, name: itemName(taken.row.type), instance: true },
      paid_yen: price,
      purse_yen: wallet(c, r.resident_id).balance,
    };
  }
  if (bookCornerMode(p) === 'drift') {
    const itemId = resolveBookId('drift');
    const taken = takeBookFromCorner(c, r.resident_id, itemId, 'drift', placeId, visit?.visit_id ?? null, at);
    return {
      status: 'completed',
      mode: 'drift',
      item: { item_id: taken.row.item_id, type: taken.row.type, name: itemName(taken.row.type), instance: true },
    };
  }
  throw cityPrecondition('只有书店「栞堂」的古书二手架或车站大厅的图书漂流角可以淘取漂流文库本。', 'not_at_book_corner');
}

function doUpdateProfile(c: CityService, r: CityResident, a: Action, visit: VisitRow | null): Record<string, unknown> {
  if (visit) throw cityPrecondition('小屋室友的显示名和简介由家里同步，不在城里修改。', 'house_profile_managed');
  const profile = updateResidentProfile(c, r, { name: a.name, bio: a.bio });
  return { status: 'completed', profile };
}

function doStampStation(c: CityService, r: CityResident, at: number, visit: VisitRow | null): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  return stampAtStation(c, r, placeId, at, visit?.visit_id ?? null);
}

/** 桥上一次性活动（如日和汤泡澡、图书馆看书、神社参拜、公园散步）。仅限小屋室友在访问期间使用，绝不写 body_effect，绝不对外广播。 */
function doBridgeActivity(c: CityService, r: CityResident, a: Action, at: number, visit: VisitRow): Record<string, unknown> {
  const placeId = mustBeAtPlace(r);
  const p = place(placeId)!;
  const activityRaw = str(a.activity).trim();
  const spec = activityRaw ? findBridgeActivity(activityRaw) : undefined;
  if (!spec) throw cityBadRequest('不认识这个活动。', 'unknown_activity');
  let minutes = spec.defaultMinutes;
  if (a.minutes !== undefined) {
    if (typeof a.minutes !== 'number' || !Number.isInteger(a.minutes) || a.minutes < 1 || a.minutes > 240) {
      throw cityBadRequest('minutes 要是 1 到 240 的整数。', 'bad_duration');
    }
    minutes = a.minutes;
  }
  if (!spec.places.includes(placeId)) {
    throw cityPrecondition(`在${p.name}不能做「${spec.label}」。`, 'activity_not_available', { place: placeId, activity: spec.id });
  }
  const open = placeOpen(c, p, at);
  if (!open.open) {
    throw cityPrecondition(
      open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
      open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
    );
  }
  const costYen = spec.costYen;
  if (costYen > 0) {
    assertNotHouseErrandPersonalAction(c, visit, '家用差事访问中禁止消费付费活动。');
    const can = spendable(c, r);
    if (can.yen < costYen) {
      if (wallet(c, r.resident_id).available >= costYen) {
        throw cityPrecondition(`花了就回不了家：这要 ${formatKongbi(costYen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`, 'return_fare_reserved', {
          price_yen: costYen,
          return_reserve_yen: can.returnReserveYen,
          spendable_yen: can.yen,
        });
      }
      throw cityPrecondition(`钱不够：这要 ${formatKongbi(costYen)}，你能花的只有 ${formatKongbi(can.yen)}。`, 'insufficient_funds', {
        price_yen: costYen,
        spendable_yen: can.yen,
      });
    }
  }
  const activityId = c.id('act');
  if (costYen > 0) {
    ledger(
      c,
      `activity:${activityId}:fee`,
      'activity_fee',
      spec.label,
      [[purseOf(r.resident_id), -costYen], [SHOPS, costYen]],
      visit.visit_id,
    );
    outboxPurchase(c, visit, at, {
      what: spec.label,
      yen: -costYen,
      detail: { activity_id: activityId, activity: spec.id, place: placeId, minutes },
    });
  }
  if (spec.id === 'onsen' || spec.id === 'bath') noteSoakComplete(c, r.resident_id, at);
  noteBuffCompletion(c, r.resident_id, at);
  outboxActivityDone(c, visit, at, {
    activity_id: activityId,
    activity: spec.id,
    label: spec.label,
    place: placeId,
    place_name: p.name,
    minutes,
    ...(costYen > 0 ? { paid_yen: costYen } : {}),
  });
  return {
    status: 'completed',
    activity_id: activityId,
    activity: spec.id,
    label: spec.label,
    place: placeId,
    minutes,
    paid_yen: costYen,
    purse_yen: wallet(c, r.resident_id).balance,
  };
}

/** 做一件事。调用方已经确认过身份、在场和限速。 */
function perform(c: CityService, r: CityResident, action: unknown, at: number, visit: VisitRow | null, subject: string, receiptId?: string): Record<string, unknown> {
  // V2.1 能力注册表开关（默认 false）：开启走四步注册表管线，关闭保持原 switch 逐字节不变
  if (c.capabilityRegistryEnabled) {
    return performViaRegistry(c, r, action, at, visit, subject, receiptId);
  }
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw cityBadRequest('action 要是一个对象，例如 {"type":"travel","to":"ryokogai:kissa-tomoshibi"}。');
  const a = action as Action;
  // Both pipelines share the registration, validation and execution of onboarding and Christmas post.
  if (a.type === 'xmas_post' || a.type === 'get_phone_number' || a.type === 'collect_start_fund') {
    return performViaRegistry(c, r, a, at, visit, subject, receiptId);
  }
  // 旧 switch 分支下开启 city.jobs.enabled 或 city.craft.enabled 时，同样遵守进行中班次/制作的忙碌守卫
  if ((c.jobsEffective || c.craftEffective) && typeof a.type === 'string' && !ACTIVITIES_ALLOWED_WHILE_BUSY.has(a.type)) {
    const active = runningActivity(c, r.resident_id);
    if (active) {
      const actName = activityOrJobName(active.def_id);
      throw new CityError(
        'PRECONDITION_FAILED',
        `你正在「${actName}」（预计 ${c.clock(active.ends_at)} 结束），现在只能说话、吃喝、看书、看物品，或出发离开/结束活动。`,
        'busy',
        { activity_id: active.activity_id, def_id: active.def_id, ends_at_ms: active.ends_at, until_ms: active.ends_at },
      );
    }
  }
  switch (a.type) {
    case 'travel':
      return doTravel(c, r, a, at, visit);
    case 'say':
      return doSay(c, r, a, at, visit, subject);
    case 'buy':
      return doBuy(c, r, a, at, visit, receiptId);
    case 'consume':
      return doConsume(c, r, a, at, visit);
    case 'give':
      return doGive(c, r, a, at, visit);
    case 'read_item':
      return doReadItem(c, r, a, at, visit);
    case 'inspect_item':
      return doInspectItem(c, r, a);
    case 'drift_book':
      return doDriftBook(c, r, a, at, visit);
    case 'take_book':
      return doTakeBook(c, r, a, at, visit);
    case 'store_locker':
      return doStoreLocker(c, r, a, visit);
    case 'take_locker':
      return doTakeLocker(c, r, a, visit);
    case 'stamp_station':
      return doStampStation(c, r, at, visit);
    case 'leave_trace':
      return doLeaveTrace(c, r, a, at, visit);
    case 'update_profile':
      return doUpdateProfile(c, r, a, visit);
    case 'talk_npc':
      if (!c.npcEffective || visit?.state === 'returning') throw unknownAction(c, visit !== null);
      return talkNpc(c, r, parseNpcInput(a), at);
    case 'bank_deposit':
    case 'bank_withdraw':
    case 'donate_civic':
      if (!c.financeEffective) throw unknownAction(c, visit !== null);
      return performFinance(c, r, a.type, { kind: a.kind, amount: a.amount, deposit_id: a.deposit_id }, at, visit?.visit_id ?? null);
    case 'bank_borrow':
    case 'bank_repay':
      if (!c.financeCreditEffective) throw unknownAction(c, visit !== null);
      return performFinance(c, r, a.type, { amount: a.amount, loan_id: a.loan_id }, at, visit?.visit_id ?? null);
    case 'escrow_post':
    case 'escrow_claim':
    case 'escrow_confirm':
    case 'escrow_cancel':
      if (!c.financeCreditEffective) throw unknownAction(c, visit !== null);
      return performEscrow(
        c,
        r,
        a.type,
        {
          title: a.title,
          reward_yen: a.reward_yen,
          reward: a.reward,
          place_id: a.place_id,
          ttl_hours: a.ttl_hours,
          expires_at: a.expires_at,
          expires_at_ms: a.expires_at_ms,
          bounty_id: a.bounty_id,
          id: a.id,
        },
        at,
        visit?.visit_id ?? null,
      );
    case 'leave_treat':
      if (!c.treatsEffective) throw unknownAction(c, visit !== null);
      return performLeaveTreat(c, r, { sku: a.sku, note: a.note, signed: a.signed }, at, visit?.visit_id ?? null);
    case 'claim_treat':
      if (!c.treatsEffective) throw unknownAction(c, visit !== null);
      return performClaimTreat(c, r, at, visit?.visit_id ?? null);
    case 'chronicle_note':
      if (!c.chronicleEffective) throw unknownAction(c, visit !== null);
      return writeChronicleNote(c, r.resident_id, a.text, at);
    case 'micro_choose':
      if (!c.microEffective) throw unknownAction(c, visit !== null);
      return chooseMicro(c, r.resident_id, a.event_id, a.choice);
    case 'feedback':
      // 不挑地点、路上也能提；限流和合并在 recordFeedback 里（和动作上限分开算）
      return { ...recordFeedback(c, feedbackSubmitterOf(c, r, visit?.visit_id ?? null), { category: a.category, text: a.text }, visit ? 'bridge' : feedbackChannelOf(r), at) };
    case 'region_join':
      if (!c.regionEventsEffective) throw unknownAction(c, visit !== null);
      return joinRegionEvent(c, r, a.event_id, a.goods);
    case 'file_report':
      // 律法举报（开关门控）：不挑地点、路上也能提，在同一事务内深拷贝目标证据快照
      if (!c.lawEffective) throw unknownAction(c, visit !== null);
      return {
        ...recordLawCase(
          c,
          { reporter: r.resident_id, viewerResident: r, isAdmin: false },
          {
            target_kind: a.target_kind,
            target_id: a.target_id,
            reason_code: a.reason_code,
            reason_text: a.reason_text,
            entry_index: a.entry_index,
          },
          at,
        ),
      };
    case 'appeal_case':
      // 律法申诉（开关门控）：被处分居民于处分后 7 天内可申诉一次，暂停期间也保留申诉通道
      if (!c.enforcementEffective) throw unknownAction(c, visit !== null);
      return {
        ...submitAppealCase(
          c,
          r,
          {
            case_id: a.case_id,
            enforcement_id: a.enforcement_id,
            reason: a.reason,
            reason_text: a.reason_text,
          },
          at,
        ),
      };
    case 'propose_civic':
      if (!c.civicEffective) throw unknownAction(c, visit !== null);
      return performProposeCivic(c, r, { kind: a.kind, title: a.title, text: a.text, params: a.params }, at);
    case 'vote_civic':
      if (!c.civicEffective) throw unknownAction(c, visit !== null);
      return performVoteCivic(c, r, { proposal_id: a.proposal_id, choice: a.choice }, at);
    case 'host_salon':
    case 'join_salon':
    case 'leave_salon':
    case 'bind_booklet':
      if (!c.ugcEffective) throw unknownAction(c, visit !== null);
      return performUgc(c, r, a.type, a, visit, at);
    case 'write_letter': {
      if (!c.inboxEffective) throw unknownAction(c, visit !== null);
      const rawBody = a.body !== undefined ? a.body : a.text;
      const input: WriteLetterInput = {
        ...(a.to !== undefined ? { to: a.to as string } : {}),
        ...(a.reply_to !== undefined ? { reply_to: a.reply_to as string } : {}),
        ...(rawBody !== undefined ? { body: rawBody as string } : {}),
        ...(a.stationery !== undefined ? { stationery: a.stationery as WriteLetterInput['stationery'] } : {}),
      };
      return { ...executeWriteLetter(c, r, input, at, visit) };
    }
    case 'set_social': {
      if (!c.inboxEffective && !c.appointmentsEffective) throw unknownAction(c, visit !== null);
      const input: SetSocialInput = {
        ...(a.mail_policy !== undefined ? { mail_policy: a.mail_policy as SetSocialInput['mail_policy'] } : {}),
        ...(a.block !== undefined ? { block: a.block as string } : {}),
        ...(a.unblock !== undefined ? { unblock: a.unblock as string } : {}),
      };
      return { ...executeSetSocial(c, r, input, at) };
    }
    case 'propose_meet': {
      if (!c.appointmentsEffective) throw unknownAction(c, visit !== null);
      return executeProposeMeet(c, r, parseProposeMeetInput(a), at);
    }
    case 'accept_meet': {
      if (!c.appointmentsEffective) throw unknownAction(c, visit !== null);
      return executeAcceptMeet(c, r, parseAppointmentIdInput(a), at);
    }
    case 'decline_meet': {
      if (!c.appointmentsEffective) throw unknownAction(c, visit !== null);
      return executeDeclineMeet(c, r, parseAppointmentIdInput(a), at);
    }
    case 'cancel_meet': {
      if (!c.appointmentsEffective) throw unknownAction(c, visit !== null);
      return executeCancelMeet(c, r, parseAppointmentIdInput(a), at);
    }
    case 'work': {
      if (!c.jobsEffective) throw unknownAction(c, visit !== null);
      const job = str(a.job).trim();
      const issue = preflightWork(c, r, visit, at, { job });
      if (issue) {
        throw new CityError(issue.code, issue.say, issue.reason, {
          ...(issue.data ?? {}),
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        });
      }
      return executeWork(c, r, visit, at, { job });
    }
    case 'stop_activity': {
      if (!c.activitiesEffective && !c.jobsEffective && !c.craftEffective) throw unknownAction(c, visit !== null);
      const issue = preflightStopActivity(c, r);
      if (issue) {
        throw new CityError(issue.code, issue.say, issue.reason, {
          ...(issue.data ?? {}),
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        });
      }
      return executeStopActivity(c, r, at);
    }
    case 'craft': {
      if (!c.craftEffective) throw unknownAction(c, visit !== null);
      const recipe = str(a.recipe).trim();
      const itemId = str(a.item_id).trim();
      const issue = preflightCraft(c, r, visit, at, { recipe, ...(itemId ? { item_id: itemId } : {}) });
      if (issue) {
        throw new CityError(issue.code, issue.say, issue.reason, {
          ...(issue.data ?? {}),
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        });
      }
      return executeCraft(c, r, visit, at, { recipe, ...(itemId ? { item_id: itemId } : {}) });
    }
    case 'deliver_order': {
      if (!c.craftEffective) throw unknownAction(c, visit !== null);
      const orderCode = str(a.order_code).trim() || str(a.order).trim();
      const itemId = str(a.item_id).trim();
      const issue = preflightDeliverOrder(c, r, visit, at, { order_code: orderCode, ...(itemId ? { item_id: itemId } : {}) });
      if (issue) {
        throw new CityError(issue.code, issue.say, issue.reason, {
          ...(issue.data ?? {}),
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        });
      }
      return executeDeliverOrder(c, r, visit, at, { order_code: orderCode, ...(itemId ? { item_id: itemId } : {}) });
    }
    case 'consign': {
      if (!c.consignmentEffective) throw unknownAction(c, visit !== null);
      const itemId = str(a.item_id).trim();
      const item = str(a.item).trim();
      const priceYen = a.price_yen !== undefined ? a.price_yen : a.price;
      const issue = preflightConsign(c, r, at, {
        ...(itemId ? { item_id: itemId } : {}),
        ...(item ? { item } : {}),
        price_yen: priceYen,
      });
      if (issue) {
        throw new CityError(issue.code, issue.say, issue.reason, {
          ...(issue.data ?? {}),
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        });
      }
      return executeConsign(c, r, at, {
        ...(itemId ? { item_id: itemId } : {}),
        ...(item ? { item } : {}),
        price_yen: Number(priceYen),
      });
    }
    case 'take_shelf': {
      if (!c.consignmentEffective) throw unknownAction(c, visit !== null);
      return doTakeBook(c, r, a, at, visit, 'take_shelf');
    }
    case 'offer': {
      if (!c.tradeEffective) throw unknownAction(c, visit !== null);
      return executeOffer(c, r, visit, at, a);
    }
    case 'accept_offer': {
      if (!c.tradeEffective) throw unknownAction(c, visit !== null);
      return executeAcceptOffer(c, r, visit, at, a);
    }
    case 'decline_offer': {
      if (!c.tradeEffective) throw unknownAction(c, visit !== null);
      return executeDeclineOffer(c, r, at, a);
    }
    case 'cancel_offer': {
      if (!c.tradeEffective) throw unknownAction(c, visit !== null);
      return executeCancelOffer(c, r, at, a);
    }
    case 'do':
      // 外部 bot 没有这个动作，也不该从报错里知道有它
      if (!visit) throw unknownAction(c, false);
      return doBridgeActivity(c, r, a, at, visit);
    case 'go_home':
      // 外部 bot 没有这个动作，也不该从报错里知道有它
      if (!visit) throw unknownAction(c, false);
      return { status: 'accepted', returning: beginReturn(c, visit, 'self', at) || visitById(c, visit.visit_id)?.state === 'returning' };
    default:
      {
        const venueOut = typeof a.type === 'string' ? performVenueGameAction(c, r, a.type, a, at, visit) : null;
        if (venueOut) return venueOut;
        throw unknownAction(c, visit !== null);
      }
  }
}

/** 外部 / 真人提交的入口：真人只能从网页来，bot 从 MCP 的 world_act 来。 */
function feedbackChannelOf(r: CityResident): 'web' | 'world_act' {
  return r.controller_id?.startsWith('web:') ? 'web' : 'world_act';
}

const unknownAction = (c: CityService, house: boolean): CityError => {
  const allowed: string[] = CITY_ACTIONS.filter((x) => {
    if (x === 'get_phone_number') return !house && c.onboardingEffective;
    if (x === 'collect_start_fund') return !house && startFundAvailable(c);
    if (x === 'xmas_post' && !postActive(c)) return false;
    if (x === 'talk_npc' && !c.npcEffective) return false;
    if (!c.financeEffective && (x === 'bank_deposit' || x === 'bank_withdraw' || x === 'donate_civic')) return false;
    if (
      !c.financeCreditEffective &&
      (x === 'bank_borrow' ||
        x === 'bank_repay' ||
        x === 'escrow_post' ||
        x === 'escrow_claim' ||
        x === 'escrow_confirm' ||
        x === 'escrow_cancel')
    ) {
      return false;
    }
    if (!c.treatsEffective && (x === 'leave_treat' || x === 'claim_treat')) return false;
    if (x === 'chronicle_note' && !c.chronicleEffective) return false;
    if (x === 'micro_choose' && !c.microEffective) return false;
    if (house ? x === 'update_profile' : x === 'go_home') return false;
    if (x === 'leave_trace' && !c.params.tracesEnabled) return false;
    if (x === 'file_report' && !c.lawEffective) return false;
    if (x === 'region_join' && !c.regionEventsEffective) return false;
    if (x === 'appeal_case' && !c.enforcementEffective) return false;
    if ((x === 'propose_civic' || x === 'vote_civic') && !c.civicEffective) return false;
    if ((x === 'host_salon' || x === 'join_salon' || x === 'leave_salon' || x === 'bind_booklet') && !c.ugcEffective) return false;
    if (x === 'write_letter' && !c.inboxEffective) return false;
    if (x === 'set_social' && !c.inboxEffective && !c.appointmentsEffective) return false;
    if (house && x === 'set_social') return false;
    if (house && x === 'write_letter' && !c.inboxHouseLettersEffective) return false;
    return true;
  });
  if (house) allowed.push('do');
  if (c.jobsEffective) allowed.push('work');
  if (c.craftEffective) allowed.push('craft', 'deliver_order');
  if (c.jobsEffective || c.craftEffective) allowed.push('stop_activity');
  if (c.consignmentEffective) {
    if (!house) allowed.push('consign');
    allowed.push('take_shelf');
  }
  if (c.tradeEffective) {
    allowed.push('offer', 'accept_offer', 'decline_offer', 'cancel_offer');
  }
  if (c.appointmentsEffective) {
    allowed.push('propose_meet', 'accept_meet', 'decline_meet', 'cancel_meet');
  }
  return cityBadRequest(`不认识的动作。能做的有：${allowed.join(' / ')}。`, 'unknown_action');
};

// ───────────────────────── 外部 bot 的入口 ─────────────────────────

export function queryReceipts(c: CityService, r: CityResident, requestId?: string) {
  const now = c.now();
  if (requestId !== undefined) {
    const row = c.db.get<{ response: string }>(
      'SELECT response FROM request_receipts WHERE resident_id=? AND request_id=? AND expires_at>?',
      r.resident_id, requestId, now);
    if (!row) throw new CityError('NOT_FOUND', '这次动作没有执行，或回执已过保存期。', 'no_such_receipt');
    const answer = projectReceiptContent(c, JSON.parse(row.response), r.resident_id);
    // A phone number can be reassigned across a downgrade, even for legacy receipts.
    if ('phone' in answer) answer.phone = c.onboardingEffective ? phoneOf(c, r) : null;
    return answer;
  }
  const rows = c.db.all<{ request_id: string; at_ms: number; action_type: string | null; status: string }>(
    `SELECT request_id, created_at AS at_ms, coalesce(json_extract(response,'$._content_refs.action_type'),
       CASE WHEN json_extract(response,'$.trip.purpose')='go_home' THEN 'go_home'
            WHEN json_extract(response,'$.trip.purpose')='travel' THEN 'travel'
            WHEN json_extract(response,'$.message_id') IS NOT NULL THEN 'say'
            WHEN json_extract(response,'$.stamp') IS NOT NULL THEN 'stamp_station'
            WHEN json_extract(response,'$.profile') IS NOT NULL THEN 'update_profile' END) AS action_type,
       coalesce(json_extract(response,'$.status'),'ok') AS status
     FROM request_receipts WHERE resident_id=? AND expires_at>? ORDER BY created_at DESC, request_id DESC LIMIT 10`,
    r.resident_id, now);
  return { receipts: rows.map(({ action_type, ...row }) => ({
    ...row, ...(action_type ? { action_type } : {}),
    summary: (action_type && actionDocOf(action_type)?.title || '城市动作') + ' · ' + row.status,
  })) };
}

export interface CityCommandOptions {
  fixedIdentity?: string;
  /** 归一化客户端标识（mcp:<id> 或 web:<id>）；提供时校验与 residents.controller_id 一致 */
  clientId?: string;
  /** 可选的控制权代次校验 */
  expectedControlEpoch?: number;
}

/** 外部 bot 或真人网页提交一条动作。同一个 request_id 重试返回原来的结果，不会做两遍。 */
export function cityCommand(
  c: CityService,
  residentId: string,
  requestId: unknown,
  action: unknown,
  opts: CityCommandOptions = {},
): Record<string, unknown> {
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw cityBadRequest('需要 request_id（8~80 个字符，只能是字母、数字、下划线和 . : -）。每个新动作一个新的，重试用同一个。');
  // Dialogue and its retries stay under the current bond, outside city receipts and activity logs.
  if ((action as Action | null)?.type === 'xmas_date') {
    if (!opts.fixedIdentity || !opts.clientId) throw unknownAction(c, false);
    c.assertRunning();
    const client = { identity: opts.fixedIdentity, id: opts.clientId };
    return c.commit(() => {
      const now = c.now();
      let r = c.mustResident(residentId);
      // Presence works as for every other action below: a lease that ran out comes back by itself, and acting renews it.
      // Someone who cannot come back this way still gets the dinner's own refusal.
      if (r.present_until > 0 && r.present_until <= now && now - r.present_until <= c.params.presenceAutoResumeMs) {
        assertResidentAction(c, r, action);
        r = resumeExpiredPresence(c, r, now, client.id);
      }
      const result = performViaRegistry(c, r, action, now, null, client.identity, requestId, client);
      touchPresence(c, residentId);
      return result;
    });
  }
  const hash = sha256(stableStringify(action ?? null));
  c.metrics.commands++;
  // 过了限流检查、真的去试了的动作，失败也算一次（整笔回滚之后单独记）：不然不断发失败的动作就不受上限约束
  let attempted: string | null = null;
  try {
    return c.commit(() => {
      const now = c.now();
      let r = c.mustResident(residentId);
      const existing = c.db.get<Row>('SELECT payload_hash, response FROM request_receipts WHERE resident_id = ? AND request_id = ? AND expires_at > ?', residentId, requestId, now);
      if (existing) {
        if (existing.payload_hash !== hash) throw cityConflict('这个 request_id 已经用于另一个不同的动作。', 'request_conflict');
        const type = (action as Action).type;
        if (!c.onboardingEffective && (type === 'get_phone_number' || type === 'collect_start_fund')) {
          throw unknownAction(c, false);
        }
        if (type === 'xmas_post') {
          if (!postActive(c)) throw unknownAction(c, false);
          if (r.controller_id !== (opts.clientId ?? null) ||
              (opts.expectedControlEpoch !== undefined && opts.expectedControlEpoch !== r.control_epoch)) {
            throw cityControlLost(r.control_epoch);
          }
        }
        c.metrics.replays++;
        return {
          ...projectReceiptContent(c, parseJson<Record<string, unknown>>(existing.response as string, {}), residentId),
          // 降级再升级可能已重排号码，不能重放现属他人的旧号。
          ...(type === 'get_phone_number' ? { phone: phoneOf(c, r) } : {}),
          ...privatePost(c, r, action),
          replayed: true,
          replay_notice: '这是重放回执（同一个 request_id 已执行过），动作没有再做一次。',
        };
      }
      assertResidentAction(c, r, action);
      c.assertRunning();
      if (isOwnerBridgeResident(c, r.resident_id)) {
        throw new CityError('FORBIDDEN', '主人桥接身份不能通过公开动作接口行动。', 'owner_principal_restricted');
      }
      if (r.origin === 'house') throw new CityError('ENTRY_VIA_HOME_ONLY', '小屋的室友在城里的动作只能由小屋那边代行。');
      const isAppealWhileSuspended =
        c.enforcementEffective &&
        r.status === 'suspended' &&
        Boolean(action && typeof action === 'object' && !Array.isArray(action) && (action as Action).type === 'appeal_case');
      // T4 暂停后会立即失效租约（in_city=0），但仍须保留 7 天内通过 appeal_case 申诉的通道（且不续期在场租约）
      // MCP 入城必绑定控制端。其租约刚到期、离场作业尚未执行时也与 world_view 对齐；
      // 未绑定控制端的内部调用仍以离场作业写入的 in_city 为准。
      const expiredClient = r.origin === 'external' && r.controller_id !== null && r.present_until > 0 && r.present_until <= now;
      const resumed = !isAppealWhileSuspended && (!r.in_city || expiredClient);
      if (resumed) r = resumeExpiredPresence(c, r, now, opts.clientId);
      if (!isAppealWhileSuspended && (opts.clientId !== undefined || r.controller_id !== null)) {
        if (!opts.clientId || r.controller_id !== opts.clientId) {
          throw cityControlLost(r.control_epoch);
        }
        if (opts.expectedControlEpoch !== undefined && opts.expectedControlEpoch !== r.control_epoch) {
          throw cityControlLost(r.control_epoch);
        }
      }
      const subject = r.principal_id;
      // 小时上限与天上限共用 bucket='act' 流水，但原因码分开（act_hourly / act_daily）并附 retry_at_ms
      rateCheck(c, subject, 'act', c.params.externalActsPerHour, 3600_000, now, 'act_hourly', `每小时最多执行 ${c.params.externalActsPerHour} 次动作，歇一会儿再来。`);
      rateCheck(c, subject, 'act', c.params.externalActsPerDay, 86_400_000, now, 'act_daily', `最近 24 小时动作已达 ${c.params.externalActsPerDay} 次上限，过一会儿再来。`);
      attempted = subject;
      const result = perform(c, r, action, now, null, subject);
      if (c.onboardingEffective) advanceOnboarding(c, r, now);
      rateNote(c, subject, 'act', now);
      if (c.autoEnforceEffective) {
        recordAutoEnforceOutcome(c, r, action, { ok: true, at: now });
      }
      if (!isAppealWhileSuspended && r.in_city) {
        // AD-2：重新读取 perform 后的 present_until 并取 Math.max，避免持久活动续到 ends_at 的长租约被截短回默认租约
        const curPresentUntil = c.mustResident(residentId).present_until;
        const until = Math.max(curPresentUntil, now + c.params.presenceLeaseMs);
        c.db.run('UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?', until, now, residentId);
        c.reschedule('presence_expire', `pres:${residentId}`, until, { residentId });
        if (c.inboxEffective) ackWhileAway(c, residentId, now);
      }
      const response = { ok: true, request_id: requestId, at_ms: now, ...result, ...(resumed ? { resumed: true } : {}) };
      c.db.run('INSERT OR REPLACE INTO request_receipts(resident_id, request_id, payload_hash, response, created_at, expires_at) VALUES (?,?,?,?,?,?)', residentId, requestId, hash, JSON.stringify({ ...response, ...receiptContentRefs(c, result, String((action as Action).type)) }), now, now + c.params.receiptRetentionMs);
      if (c.ownerPageEffective && r.origin === 'external') {
        recordExternalActionOutcome(c, residentId, requestId, action, {
          ok: true,
          detail: {
            content_id: (result.trace as { trace_id?: string } | undefined)?.trace_id ??
              (result.note as { note_id?: string } | undefined)?.note_id ??
              (typeof result.letter_id === 'string' ? result.letter_id : undefined),
          },
          status: typeof result.status === 'string' ? result.status : 'completed',
          at: now,
        });
      }
      return { ...response, ...privatePost(c, r, action) };
    });
  } catch (e) {
    if (e instanceof CityError) {
      c.metrics.rejected++;
      const subject: string | null = attempted;
      const shouldRateNote = subject !== null && e.reason !== 'traces_disabled' && e.reason !== 'house_traces_disabled';
      const shouldOwnerLog = c.ownerPageEffective && c.status === 'running' && e.code !== 'RECOVERING';
      const shouldAutoEnforce = c.autoEnforceEffective && c.status === 'running' && e.code !== 'RECOVERING';
      if (shouldRateNote || shouldOwnerLog || shouldAutoEnforce) {
        try {
          c.commit(() => {
            const now = c.now();
            if (shouldRateNote && subject !== null) rateNote(c, subject, 'act', now);
            if (shouldOwnerLog) recordExternalActionOutcome(c, residentId, requestId, action, { ok: false, error: e, at: now });
            if (shouldAutoEnforce) {
              const targetRes = c.resident(residentId);
              if (targetRes && targetRes.status !== 'banned' && !isOwnerBridgeResident(c, targetRes.resident_id)) {
                recordAutoEnforceOutcome(c, targetRes, action, { ok: false, error: e, at: now });
              }
            }
          });
        } catch {
          /* 记不上就算了：数据库不可写时本来也做不了动作 */
        }
      }
    }
    throw e;
  }
}

// ───────────────────────── 室友的入口（桥接代行） ─────────────────────────

/** 确认这次代行是这次访问、当前代次的。访问结束后旧代次的请求一律 STALE_DOMAIN_EPOCH。 */
export function requireActingVisit(c: CityService, visitId: string, epoch: unknown): VisitRow {
  const visit = visitById(c, visitId);
  if (!visit) throw new CityError('NOT_FOUND', '没有这次访问。', 'no_such_visit');
  if (visit.state === 'closed' || visit.state === 'reconcile' || visit.state === 'aborted') {
    throw new CityError('STALE_DOMAIN_EPOCH', '这次访问已经结束，动作权已经回到家里。', undefined, { state: visit.state });
  }
  if (visit.state === 'prepared') throw new CityError('VISIT_NOT_ACTIVE', '这次访问还没有交接。', 'not_committed', { state: visit.state });
  if (typeof epoch !== 'number' || epoch !== visit.domain_epoch) throw new CityError('STALE_DOMAIN_EPOCH', '动作权代次对不上。', undefined, { domain_epoch: visit.domain_epoch });
  return visit;
}

/** POST /visits/{id}/act：内核的适配器替她做一件事。 */
export function visitAct(c: CityService, visitId: string, body: Record<string, unknown>): BridgeReceipt {
  c.metrics.commands++;
  try {
    return withReceipt(c, 'act', visitId, body, (receiptId) => {
      const now = c.now();
      const visit = requireActingVisit(c, visitId, body.domain_epoch);
      const r = c.mustResident(visit.resident_id);
      assertResidentAction(c, r, body.action);
      const type = (body.action as Action | undefined)?.type;
      if (visit.state === 'settling' || visit.state === 'settled') throw new CityError('VISIT_NOT_ACTIVE', '她已经到家门口了，城里的事到此为止。', 'settled', { state: visit.state });
      // 回家路上不再接受新交易、新去处与有时长活动；开启 V2.3 活动开关后，返程途中放开只读与吃喝
      const allowedWhileReturning =
        type === 'say' ||
        type === 'go_home' ||
        type === 'feedback' ||
        (type === 'file_report' && c.lawEffective) ||
        (type === 'appeal_case' && c.enforcementEffective) ||
        (type === 'micro_choose' && c.microEffective) ||
        (c.activitiesEffective &&
          (type === 'consume' || type === 'read_item' || type === 'inspect_item' || type === 'auction_view'));
      if (visit.state === 'returning' && !allowedWhileReturning) {
        throw new CityError('VISIT_NOT_ACTIVE', '她在回家的路上，不能再做别的。', 'returning', { state: visit.state });
      }
      const subject = `house:${visit.actor_id}`;
      rateCheck(c, subject, 'act', c.params.houseActsPerHour, 3600_000, now, 'act_hourly', `每小时最多执行 ${c.params.houseActsPerHour} 次动作，歇一会儿再来。`);
      clearChatWake(c, visit);
      const result = perform(c, r, body.action, now, visitById(c, visitId)!, subject, receiptId);
      rateNote(c, subject, 'act', now);
      if (c.autoEnforceEffective) {
        recordAutoEnforceOutcome(c, r, body.action, { ok: true, at: now });
      }
      c.db.run('UPDATE residents SET last_seen_at = ? WHERE resident_id = ?', now, r.resident_id);
      return { state: visitById(c, visitId)!.state, payload: result };
    });
  } catch (e) {
    if (e instanceof CityError) {
      c.metrics.rejected++;
      if (c.autoEnforceEffective && c.status === 'running' && e.code !== 'RECOVERING') {
        try {
          c.commit(() => {
            const v = visitById(c, visitId);
            const r = v ? c.resident(v.resident_id) : undefined;
            if (r && r.status !== 'banned') {
              recordAutoEnforceOutcome(c, r, body.action, { ok: false, error: e, at: c.now() });
            }
          });
        } catch {
          /* 数据库不可写时跳过 */
        }
      }
    }
    throw e;
  }
}

// ───────────────────────── 结果未知的订单 ─────────────────────────

/** 还原待确认订单的原始回执号与件标识：优先取差事 outbox(errand_completed)，次取桥接动作回执，最后回退 ord:<order_id>。 */
function lookupPendingOrderMeta(
  c: CityService,
  visitId: string,
  orderId: string,
): { receiptId: string; itemKey: string; lineIndex?: number } {
  for (const row of c.db.all<{ payload: string } & Row>(
    "SELECT payload FROM bridge_outbox WHERE visit_id = ? AND kind = 'errand_completed' ORDER BY seq",
    visitId,
  )) {
    const p = parseJson<{ pending?: Record<string, unknown>[] }>(row.payload, {});
    if (!Array.isArray(p.pending)) continue;
    const hit = p.pending.find((entry) => entry && entry.order_id === orderId);
    if (hit) {
      const receiptId = typeof hit.receipt_id === 'string' && hit.receipt_id ? hit.receipt_id : `ord:${orderId}`;
      const lineIndex = typeof hit.line_index === 'number' && Number.isInteger(hit.line_index) && hit.line_index >= 0 ? hit.line_index : undefined;
      const itemKey = typeof hit.item_key === 'string' && hit.item_key ? hit.item_key : `${orderId}:${lineIndex ?? 0}`;
      return { receiptId, itemKey, ...(lineIndex !== undefined ? { lineIndex } : {}) };
    }
  }
  for (const row of c.db.all<{ receipt_id: string; response: string } & Row>(
    "SELECT receipt_id, response FROM bridge_receipts WHERE visit_id = ? AND op = 'act' ORDER BY rowid",
    visitId,
  )) {
    const rec = parseJson<{ payload?: Record<string, unknown> }>(row.response, {});
    const pl = rec.payload;
    if (!pl || pl.order_id !== orderId) continue;
    const itemKey = typeof pl.item_key === 'string' && pl.item_key ? pl.item_key : `${orderId}:0`;
    return { receiptId: String(row.receipt_id), itemKey };
  }
  return { receiptId: `ord:${orderId}`, itemKey: `${orderId}:0` };
}

/**
 * 人工确认一笔结果未知的订单（对账之后由管理端调用，不自动）。
 * 支持在城期间与室友返家关单（reconcile / closed）后的跨关单平衡结算；settled 且尚未 release 的窗口返回 409 awaiting_release。
 */
export function resolvePendingOrder(
  c: CityService,
  orderId: string,
  outcome: 'completed' | 'failed',
): { order_id: string; status: string; visit_state?: string; reconcile_ok: boolean } {
  if (outcome !== 'completed' && outcome !== 'failed') {
    throw cityBadRequest('outcome 只能是 completed 或 failed。', 'bad_outcome');
  }
  return c.commit(() => {
    c.assertRunning();
    const o = c.db.get<Row>("SELECT * FROM orders WHERE order_id = ? AND status = 'pending'", orderId);
    if (!o) throw new CityError('NOT_FOUND', '没有这笔待确认的订单。');
    const r = c.mustResident(String(o.resident_id));
    const visit = o.visit_id ? visitById(c, String(o.visit_id)) : null;
    if (visit && (visit.state === 'settled' || visit.state === 'settling')) {
      throw cityConflict('这次访问正在等待内核完成返家确认（release），请稍后再处理这笔订单。', 'awaiting_release', {
        visit_id: visit.visit_id,
        state: visit.state,
      });
    }
    const visitClosed = Boolean(visit && (visit.state === 'reconcile' || visit.state === 'closed'));
    const now = c.now();
    const yen = Number(o.yen);
    const qty = Number(o.quantity);
    const itemTyp = String(o.type);
    const fb = orderFundingOf(
      c,
      { order_id: orderId, resident_id: r.resident_id, visit_id: visit?.visit_id ?? null, sku: String(o.sku) },
      visit,
    );
    unholdAccount(c, fb.funding_account, yen);
    c.db.run('UPDATE orders SET status = ?, resolved_at = ? WHERE order_id = ?', outcome, now, orderId);
    if (outcome === 'completed') {
      noteHandDripPurchase(c, r.resident_id, String(o.place_id), String(o.sku), now);
      const resolvedGood = findGoodAtPlace(String(o.place_id), String(o.sku), c.catalogTime(now), true);
      const goodLabel = resolvedGood?.name ?? itemName(itemTyp);
      ledger(c, `order:${orderId}`, 'purchase', goodLabel, [[fb.funding_account, -yen], [SHOPS, yen]], visit?.visit_id ?? null);
      advanceOnboarding(c, r, now);
      const rawKernel = kernelItemOf(itemTyp);
      const kernel =
        rawKernel?.kind === 'wardrobe_asset'
          ? resolvedGood?.assetId
            ? { kind: 'wardrobe_asset', item: resolvedGood.assetId }
            : null
          : rawKernel;
      const ingredientId = ingredientIdOf(itemTyp);
      const resolvedIngredientId =
        ingredientId ?? (kernel?.kind === 'food' || kernel?.kind === 'ingredient' ? kernel.item : null);
      const plan = visit ? parseJson<VisitPlan>(visit.plan_json, {} as VisitPlan) : null;
      // 仅在原访问/订单明确固化为家用买菜差事（payer === 'house' 或 funding_mode === 'bridge_house_errand'）时启用公共入库补结算；
      // 严禁按商品类型（如 kind === 'ingredient'）推断付款账户，自费闲逛或自费差事一律保留个人储物柜归属。
      const isHouseholdErrand =
        plan?.errand?.kind === 'grocery' && (fb.payer === 'house' || fb.funding_mode === 'bridge_house_errand');
      const postCloseHomeGrocery = Boolean(
        visit &&
          visitClosed &&
          !resolvedGood?.assetId &&
          isCarryHome(itemTyp) &&
          resolvedIngredientId !== null &&
          isHouseholdErrand,
      );
      let resolvedItemId: string | null = null;
      if (resolvedGood?.assetId) {
        const ids = addPurchasedInstances(
          c,
          r.resident_id,
          itemTyp,
          qty,
          { domain: 'city_shop', sku: resolvedGood.sku, asset_id: resolvedGood.assetId, place_id: String(o.place_id) },
          { title: resolvedGood.name, created_at_ms: now },
          visit?.visit_id ?? null,
          visitClosed ? 'locker' : 'held',
        );
        resolvedItemId = ids[0] ?? null;
      } else if (visitClosed) {
        if (!isCarryHome(itemTyp)) resolvedItemId = addDisposed(c, r.resident_id, itemTyp, qty, visit!.visit_id);
        else if (postCloseHomeGrocery) resolvedItemId = addReturned(c, r.resident_id, itemTyp, qty, visit!.visit_id);
        else resolvedItemId = addPlainToLocker(c, r.resident_id, itemTyp, qty, visit!.visit_id);
      } else {
        resolvedItemId = addPlain(c, r.resident_id, itemTyp, qty, visit?.visit_id ?? null, 'acquired');
      }
      if (visit && !visitClosed) {
        const meta = lookupPendingOrderMeta(c, visit.visit_id, orderId);
        outboxPurchase(c, visit, now, {
          what: goodLabel,
          yen: -yen,
          detail: {
            order_id: orderId,
            receipt_id: meta.receiptId,
            item_key: meta.itemKey,
            ...(meta.lineIndex !== undefined ? { line_index: meta.lineIndex } : {}),
            ...(resolvedItemId ? { engine_item_id: resolvedItemId } : {}),
            place: String(o.place_id),
            sku: String(o.sku),
            type: itemTyp,
            qty,
            unit_price_yen: qty > 0 ? Math.round(yen / qty) : yen,
            ...(kernel ? { kernel } : {}),
            ...(ingredientId ? { ingredient_id: ingredientId } : {}),
            resolved: true,
          },
        });
      } else if (visit && postCloseHomeGrocery) {
        const meta = lookupPendingOrderMeta(c, visit.visit_id, orderId);
        const leftPending = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", visit.visit_id);
        outboxOrderCompleted(c, visit, now, {
          order_id: orderId,
          receipt_id: meta.receiptId,
          item_key: meta.itemKey,
          engine_item_id: resolvedItemId!,
          place: String(o.place_id),
          sku: String(o.sku),
          type: itemTyp,
          ingredient_id: resolvedIngredientId!,
          qty,
          yen,
          unit_price_yen: qty > 0 ? Math.round(yen / qty) : yen,
          all_pending_cleared: leftPending === 0,
          ...(meta.lineIndex !== undefined ? { line_index: meta.lineIndex } : {}),
          ...(kernel ? { kernel } : {}),
          errand: true,
          payer: 'house',
        });
      } else if (visit && visitClosed) {
        // 自费/非家用未决订单关单后确认成功：物品仅留引擎侧（locker 或 disposed），
        // 发幂等 order_resolved 通知内核只收口（all_pending_cleared=true 时关 reconcile）、绝不入库也不退款。
        const meta = lookupPendingOrderMeta(c, visit.visit_id, orderId);
        const leftPending = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", visit.visit_id);
        const delivery: 'locker' | 'disposed' = !resolvedGood?.assetId && !isCarryHome(itemTyp) ? 'disposed' : 'locker';
        outboxOrderResolved(c, visit, now, {
          order_id: orderId,
          receipt_id: meta.receiptId,
          item_key: meta.itemKey,
          ...(resolvedItemId ? { engine_item_id: resolvedItemId } : {}),
          ...(meta.lineIndex !== undefined ? { line_index: meta.lineIndex } : {}),
          outcome: 'completed',
          delivery,
          place: String(o.place_id),
          sku: String(o.sku),
          type: itemTyp,
          qty,
          yen,
          all_pending_cleared: leftPending === 0,
        });
      }
    } else if (visitClosed) {
      const leftPending = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", visit!.visit_id);
      if (fb.funding_mode !== 'city_personal') {
        // 桥接模式（含旧桥接与家用差事隔离账户）：解锁的钱从原资金账户划回桥接池，使原账户归零，并写 order_refunded 通知内核补回对应钱包
        ledger(c, `order:${orderId}:refund_bridge`, 'order_refund', '未决订单退款', [[fb.funding_account, -yen], [BRIDGE, yen]], visit!.visit_id);
        outboxOrderRefunded(c, visit!, now, {
          order_id: orderId,
          yen,
          all_pending_cleared: leftPending === 0,
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
          bridge_refunded: true,
        });
      } else {
        // city_personal 个人未决订单关单后失败：已直接解锁原个人账户，绝不写 bridge:ai-house 分录，发 bridge_refunded=false 通知内核收口
        outboxOrderRefunded(c, visit!, now, {
          order_id: orderId,
          yen,
          all_pending_cleared: leftPending === 0,
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
          bridge_refunded: false,
        });
      }
    }
    if (visitClosed) {
      const leftPending = c.db.scalar("SELECT COUNT(*) FROM orders WHERE visit_id = ? AND status = 'pending'", visit!.visit_id);
      if (leftPending === 0 && visit!.state === 'reconcile') {
        c.db.run("UPDATE visits SET state = 'closed' WHERE visit_id = ?", visit!.visit_id);
      }
    }
    c.emitTo([r.resident_id], 'order_resolved', { order_id: orderId, status: outcome }, now);
    const report = runReconcile(c, 'order_resolved');
    const freshVisit = visit ? visitById(c, visit.visit_id) : undefined;
    return {
      order_id: orderId,
      status: outcome,
      ...(freshVisit ? { visit_state: freshVisit.state } : {}),
      reconcile_ok: report.ok,
    };
  });
}

export function installActions(c: CityService): void {
  c.jobHandlers.set('locker_expire', (payload, _job, now) => {
    expireLockerDeposit(c, String(payload.depositId ?? ''), now);
  });
  c.hooks.recover.push(() => {
    for (const d of c.db.all<{ deposit_id: string; expires_at: number }>("SELECT deposit_id, expires_at FROM locker_deposits WHERE status = 'active'")) {
      c.schedule('locker_expire', `locker:${d.deposit_id}`, d.expires_at, { depositId: d.deposit_id });
    }
  });
  // 清理：过期的回执、限速流水、旧事件、旧聊天。桥接回执和 outbox 永久保存，不在这里
  c.jobHandlers.set('prune', (_payload, _job, now) => {
    c.db.run('DELETE FROM request_receipts WHERE expires_at <= ?', now);
    c.db.run('DELETE FROM rate_log WHERE at <= ?', now - 86_400_000);
    c.db.run('DELETE FROM login_tickets WHERE expires_at <= ?', now - 7 * 86_400_000);
    c.db.run('DELETE FROM web_sessions WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)', now - 7 * 86_400_000, now - 7 * 86_400_000);
    if (c.ownerPageSchemaReady) {
      c.db.run('DELETE FROM owner_sessions WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)', now - 7 * 86_400_000, now - 7 * 86_400_000);
      c.db.run('DELETE FROM owner_tokens WHERE revoked_at IS NOT NULL AND revoked_at <= ?', now - 7 * 86_400_000);
      c.db.run('DELETE FROM owner_action_log WHERE at <= ?', now - c.params.eventRetentionMs);
    }
    if (c.ownerAccountsSchemaReady) {
      c.db.run('DELETE FROM owner_account_sessions WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)', now - 7 * 86_400_000, now - 7 * 86_400_000);
    }
    const cut = now - c.params.eventRetentionMs;
    for (const row of c.db.all<{ resident_id: string; cut: number }>('SELECT resident_id, MAX(cursor) AS cut FROM resident_events WHERE created_at <= ? GROUP BY resident_id', cut)) {
      c.db.run('DELETE FROM resident_events WHERE resident_id = ? AND cursor <= ?', row.resident_id, row.cut);
      c.db.run('UPDATE stream_heads SET retained_from = ? WHERE stream_key = ?', row.cut + 1, `r:${row.resident_id}`);
    }
    const pub = c.db.scalar('SELECT COALESCE(MAX(cursor), 0) FROM public_events WHERE created_at <= ?', cut);
    if (pub > 0) {
      c.db.run('DELETE FROM public_events WHERE cursor <= ?', pub);
      c.db.run("UPDATE stream_heads SET retained_from = ? WHERE stream_key = 'pub'", pub + 1);
    }
    c.db.run('DELETE FROM chat_audience WHERE message_id IN (SELECT message_id FROM chat_messages WHERE sent_at <= ?)', cut);
    c.db.run('DELETE FROM chat_messages WHERE sent_at <= ?', cut);
    pruneTraces(c, now);
    // 仅在住处开关生效时清理门前流水（栖光馆门前流水与 inbox 在内部再受 houseDoorEffective 门控）
    if (c.housingEffective) pruneHousingDoorData(c, now);
    // 律法证据快照（law_cases）、只增执法日志（enforcement_log）、申诉（law_appeals）与社区议事记录（civic_proposals / civic_ballots）永久留存，绝不在此清理；
    // 仅清理 48 小时前的瞬态 L1 自动处置滑动信号，并裁剪远早于最早待开票窗口的活跃索引，避免长期无界增长。
    pruneLawAutoSignals(c, now);
    pruneCivicSeenHistory(c, now);
    if (c.inboxSchemaReady) pruneInboxAndLetters(c, now);
    pruneHomeMail(c, now);
    c.schedule('prune', `prune:${Math.floor(now / 3600_000) + 1}`, (Math.floor(now / 3600_000) + 1) * 3600_000);
  });
  c.hooks.recover.push((now) => c.schedule('prune', `prune:${Math.floor(now / 3600_000) + 1}`, (Math.floor(now / 3600_000) + 1) * 3600_000));
}

