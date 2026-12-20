/**
 * 晴空都 V2.1（AD-1）：动作能力注册表与四步执行管线。
 *
 * 将全部 24 个城市动作收口为统一的 ActionDef：
 *  - type / needs / audience / input（含别名与默认值）/ doc{summary,example} / preflight（纯只读）/ candidates? / execute
 *  - performViaRegistry() 严格走四步：查定义 → 校验入参 → 带完整入参跑只读 preflight → 在 c.commit() 内 execute
 *  - 储物按 locker.scope 分流：车站柜（scope='station'，state='locker'，代取凭条、禁放家域物品）与
 *    家里储物箱（scope='home'，state='space'，本期尚未开放）处理器完全隔离、不串线。
 *
 * 开关 city.capabilityRegistry.enabled 默认关闭：关着时走 actions.ts 旧 switch 逐字节不变，开启后走本模块。
 */
import { executeOnboarding, onboardingActions, onboardingIssue, startFundAvailable, type OnboardingAction } from './onboarding.js';
import {
  executeSetSocial,
  executeWriteLetter,
  preflightSetSocial,
  preflightWriteLetter,
  recordAcquaintanceOnSay,
  writeLetterCandidates,
  type SetSocialInput,
  type WriteLetterInput,
} from './inbox.js';
import {
  checkProposeCivic,
  checkVoteCivic,
  openCivicVoteCandidates,
  performProposeCivic,
  performVoteCivic,
  type ProposeCivicInput,
  type VoteCivicInput,
} from './civic.js';
import {
  checkBindBooklet,
  checkHostSalon,
  checkJoinSalon,
  checkLeaveSalon,
  executeBindBooklet,
  executeHostSalon,
  executeJoinSalon,
  executeLeaveSalon,
  type BindBookletInput,
  type HostSalonInput,
  type JoinLeaveSalonInput,
} from './ugc.js';
import { formatKongbi } from './currency.js';
import { npcIssue, npcPresenceAt, parseNpcInput, talkNpc, type NpcInput } from './npcs.js';
import { unpackBundle, unpackCandidates, unpackIssue, wardrobeAvailable, wearCandidates, wearIssue, wearOutfit } from './wardrobe.js';
import { residentActionRestriction } from './moderation.js';
import {
  checkEscrow,
  checkFinance,
  performEscrow,
  performFinance,
  type EscrowAction,
  type EscrowInput,
  type FinanceAction,
  type FinanceInput,
} from './finance.js';
import {
  KISSA_TOMOSHIBI,
  checkClaimTreat,
  checkLeaveTreat,
  performClaimTreat,
  performLeaveTreat,
  treatDrinksAtKissa,
  type LeaveTreatInput,
  type TreatIssue,
} from './treats.js';
import { checkChronicleNote, writeChronicleNote } from './chronicle.js';
import { checkJoinRegionEvent, hasJoinedRegionEvent, joinRegionEvent, regionHere } from './region-events.js';
import { sha256 } from '../core/ids.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { actionDocOf } from './action-docs.js';
import {
  ACTIVITIES_ALLOWED_WHILE_BUSY,
  activitiesAtPlace,
  activityOrJobName,
  executePersistentDo,
  executeStopActivity,
  isFocusedActivityResident,
  preflightPersistentDo,
  preflightStopActivity,
  resolveActivityDef,
  runningActivity,
} from './activities.js';
import {
  appointmentActionCandidates,
  appointmentsSelfView,
  executeAcceptMeet,
  executeCancelMeet,
  executeDeclineMeet,
  executeProposeMeet,
  parseAppointmentIdInput,
  parseProposeMeetInput,
  preflightAcceptMeet,
  preflightCancelMeet,
  preflightDeclineMeet,
  preflightProposeMeet,
  proposeMeetCandidates,
  type AppointmentIdInput,
  type AppointmentIssue,
  type ProposeMeetInput,
} from './appointments.js';
import { effectiveJobsAtPlace, executeWork, preflightWork, resolveJobDef } from './jobs.js';
import {
  executeCraft,
  executeDeliverOrder,
  preflightCraft,
  preflightDeliverOrder,
  projectPlaceCommissions,
} from './craft.js';
import { findRecipeDef, recipesAtPlace } from './recipe-catalog.js';
import {
  consignmentPriceBand,
  effectiveConsignmentAtPlace,
  executeConsign,
  executeConsignmentTake,
  hasConsignmentOrOpenShelfAtPlace,
  listConsignmentsAtPlace,
  openConsignmentByItemId,
  preflightConsign,
  preflightConsignmentTake,
  resolveConsignmentAtPlace,
} from './consignment.js';
import {
  executeAcceptOffer,
  executeCancelOffer,
  executeDeclineOffer,
  executeOffer,
  pendingTradeOffersFor,
  preflightAcceptOffer,
  preflightCancelOffer,
  preflightDeclineOffer,
  preflightOffer,
} from './trade.js';
import {
  BOOK_SHELF_BUYBACK_YEN,
  BOOK_SHELF_RESALE_YEN,
  HOUSE_ENTRANCE,
  PLACES,
  area,
  bookCornerMode,
  bridgeActivitiesAtPlace,
  findBridgeActivity,
  findCapability,
  findCatalogedAreaTarget,
  findGoodAtPlace,
  goodsForPlace,
  homePlace,
  itemName,
  itemType,
  isExitVisible,
  isMementoType,
  isStorable,
  place,
  placeHasAnyCapability,
  placeHasCapability,
  planRoute,
  publicPlace,
  publicPlaces,
  residentialDistrictByHub,
  selectBoundedExits,
  stationStampAtPlace,
  type CapabilityKind,
  type Place,
} from './catalog.js';
import { CityError, areaNotOpenError, cityBadRequest, defaultFixFor, type CityErrorCode } from './errors.js';
import { feedbackSubmitterOf, preflightFeedback, recordFeedback } from './feedback.js';
import {
  preflightAppealCase,
  submitAppealCase,
  type AppealCaseInput,
} from './enforcement.js';
import { preflightLawReport, recordLawCase, type LawReportInput } from './law-cases.js';
import {
  activeResidenceOf,
  executeExternalGoHome,
  executeMoveHome,
  executeMoveIn,
  openVacantHomes,
  preflightExternalGoHome,
  preflightMoveHome,
  preflightMoveIn,
} from './housing.js';
import {
  executeDoorKnock,
  executeDoorLook,
  executeDoorNote,
  executeHomeBoxStore,
  executeHomeBoxTake,
  executePlaceItem,
  executeRemoveItem,
  executeSetDoorplate,
  homeBoxItems,
  homeDisplaysOf,
  preflightDoorKnock,
  preflightDoorLook,
  preflightDoorNote,
  preflightHomeBoxStore,
  preflightHomeBoxTake,
  preflightPlaceItem,
  preflightRemoveItem,
  preflightSetDoorplate,
  projectHubDoorplates,
  type PlaceItemInput,
  type RemoveItemInput,
  type SetDoorplateInput,
} from './housing-door.js';
import {
  MEMENTO_MAX_HELD,
  SHOPS,
  activeAuctionPickupsAt,
  activeLockerDepositsForRecipient,
  addPlain,
  addPurchasedInstances,
  annotatePaperback,
  claimLockerDeposit,
  cleanBookTitleInput,
  cleanFlyleafInput,
  cornerBooksAt,
  createLockerDeposit,
  driftBookToCorner,
  heldItems,
  holdAccount,
  isAuctionPickupDepositId,
  ledger,
  lockerItems,
  mementoQuantity,
  purseOf,
  sanitizeItemMeta,
  storeToLocker,
  takeBookFromCorner,
  takeFromLocker,
  takeItems,
  transferItems,
  wallet,
  walletOfAccount,
  type ItemRow,
  type LockerDepositRow,
} from './ledger.js';
import { ingredientIdOf, kernelEffectOf, kernelItemOf } from './mappings.js';
import { checkMicroChoice, chooseMicro, hasPendingMicro, pendingMicroOf } from './micro-events.js';
import { canViewOwnerInRoom } from './owner-dates.js';
import { card, preflightUpdateProfile, updateResidentProfile } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { stampAtStation } from './stamps.js';
import { noteBuffCompletion, noteHandDripPurchase, noteSoakComplete } from './buffs.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { sanitizeSingleLineText } from './text-view.js';
import { canLeaveTraceForViewer, doLeaveTrace, preflightLeaveTrace } from './traces.js';
import {
  assertCrossResidentTransfer,
  checkCrossResidentTransfer,
  estimateHeldItemsOriginalValue,
  estimateLockerDepositOriginalValue,
} from './transfer-guard.js';
import {
  describeTransitLegForFlyleaf,
  nextPlaceOpenMs,
  nextRainClearMs,
  placeOpen,
  planRouteAt,
  planRouteFor,
  preflightStartTrip,
  runningTrip,
  visibleRunningTrip,
  spendable,
  startTrip,
  tripView,
  type TripRow,
} from './trips.js';
import {
  VENUE_ACTIONS,
  checkVenueTableStart,
  defaultVenuePlaceId,
  executeAuctionBidAt,
  executeAuctionViewAt,
  executeGameActAt,
  executeJoinTableAt,
  executeLeaveTable,
  executeOpenTableAt,
  executeStartTableAt,
  getActiveVenueBid,
  getActiveVenueSeat,
  getVenueAuction,
  getVenueTable,
  listActiveVenueSeats,
  listFormingVenueTablesAt,
  listOpenVenueAuctionsAt,
  listVenueGameActCandidates,
  previewDailyAuctionAt,
  previewDailyAuctionsAt,
  venueGameDef,
  type VenueAuctionRow,
} from './venue-games.js';
import { MAX_SELF_VIEW_BYTES, cityItemsPage, resolvePublicPlaceInput } from './views.js';
import {
  beginReturn,
  bodyEffect,
  effectiveVisitReturnSchedule,
  noteSpeech,
  openVisitOf,
  outboxActivityDone,
  outboxPurchase,
  visitById,
  wake,
  wakeForChat,
  type VisitPlan,
  type VisitRow,
} from './visits.js';
import { recordFundingBinding, visitFundingOf } from './wallet-migration.js';

// ───────────────────────── 核心接口（AD-1） ─────────────────────────

/** 只读预检阻断项：默认映射为 PRECONDITION_FAILED；少数动作级门禁可指定对应错误码以与旧实现逐字节一致。 */
export interface Blocker {
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string | Record<string, unknown>;
  /** 透传给 CityError.data 的结构化附加字段 */
  data?: Record<string, unknown>;
  /** 可选错误码覆盖（未设默认 PRECONDITION_FAILED） */
  code?: CityErrorCode;
}

export interface ActionContext {
  readonly city: CityService;
  readonly at: number;
  readonly visit: VisitRow | null;
  readonly subject: string;
  readonly receiptId?: string;
}

export type ReadCtx = ActionContext;
export type CommitCtx = ActionContext;

export interface ActionInputSchema<I> {
  /** 解析并规范化原始动作入参（含别名与默认值）；非法入参抛 BAD_REQUEST */
  parse(raw: Record<string, unknown>, ctx: ReadCtx, who: CityResident): I;
}

export interface ActionDef<I = Record<string, unknown>> {
  readonly type: string;
  /** 地点所需能力；全局动作（如 auction_view、feedback、update_profile、inspect_item 等）不设 */
  readonly needs?: CapabilityKind | readonly CapabilityKind[];
  /** 动作受众：'house' 表示仅桥上室友可见（do），外部 bot 查定义视为不存在 */
  readonly audience?: 'both' | 'external' | 'house';
  /** 可选功能开关门禁：返回 false 时视作未注册（unknown_action） */
  readonly enabled?: (c: CityService) => boolean;
  /** 入参校验器（含现有别名与默认值） */
  readonly input: ActionInputSchema<I>;
  /** 动作文档（与 action-docs.ts 共用 summary 与 example） */
  readonly doc: { summary: string; example: Record<string, unknown> };
  /** 只读预检：无参查动作级门槛，带参查具体目标（绝不写库、不消耗随机源） */
  preflight(c: ReadCtx, who: CityResident, input?: Partial<I>): Blocker[];
  /** 枚举当前地点可直接拼成 { type, ...cand } 提交给 perform() 的候选入参 */
  candidates?(c: ReadCtx, who: CityResident, place: Place): Record<string, unknown>[];
  /** 在 c.commit() 单事务内执行动作 */
  execute(c: CommitCtx, who: CityResident, input: I): Record<string, unknown>;
}

// ───────────────────────── 共用工具 ─────────────────────────

const ITEM_ID_LIKE_RE = /^(?:it|itm|curio)[_:]/i;

const REGISTERED_CITY_ACTION_LIST = [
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
  'micro_choose',
  'talk_npc',
  'unpack_bundle',
  'wear_outfit',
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
  'move_in',
  'move_home',
  'place_item',
  'remove_item',
  'set_doorplate',
  'look',
  'knock',
  'leave_note',
  ...VENUE_ACTIONS,
] as const;

const GAME_LABELS: Record<string, string> = {
  liars_dice: 'liars_dice（大话骰）',
  color_chain: 'color_chain（彩牌接龙）',
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmedStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function docFor(type: string, fallback: { summary: string; example: Record<string, unknown> }): { summary: string; example: Record<string, unknown> } {
  const d = actionDocOf(type);
  return d ? { summary: d.summary, example: d.example } : fallback;
}

function blocker(
  reason: string,
  say: string,
  opts?: { code?: CityErrorCode; data?: Record<string, unknown>; until_ms?: number; fix?: string | Record<string, unknown> },
): Blocker {
  return {
    reason,
    say,
    ...(opts?.code ? { code: opts.code } : {}),
    ...(opts?.data ? { data: opts.data } : {}),
    ...(opts?.until_ms !== undefined ? { until_ms: opts.until_ms } : {}),
    ...(opts?.fix !== undefined ? { fix: opts.fix } : {}),
  };
}

/** 将 preflight 返回的 Blocker 转为 CityError（默认 PRECONDITION_FAILED）。 */
export function blockerToCityError(b: Blocker): CityError {
  const code: CityErrorCode = b.code ?? 'PRECONDITION_FAILED';
  const data = b.data ? { ...b.data } : undefined;
  return new CityError(code, b.say, b.reason || undefined, data);
}

function unknownActionError(c: CityService, house: boolean): CityError {
  const allowed: string[] = REGISTERED_CITY_ACTION_LIST.filter((x) => {
    if (x === 'get_phone_number') return !house && c.onboardingEffective;
    if (x === 'collect_start_fund') return !house && startFundAvailable(c);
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
    if ((x === 'unpack_bundle' || x === 'wear_outfit') && (house || !c.wardrobeEffective)) return false;
    if (x === 'chronicle_note' && !c.chronicleEffective) return false;
    if (x === 'micro_choose' && !c.microEffective) return false;
    if (
      house &&
      (x === 'update_profile' ||
        x === 'set_social' ||
        x === 'move_in' ||
        x === 'move_home' ||
        x === 'place_item' ||
        x === 'remove_item' ||
        x === 'set_doorplate')
    ) {
      return false;
    }
    if (x === 'write_letter' && !c.inboxEffective) return false;
    if (x === 'set_social' && !c.inboxEffective && !c.appointmentsEffective) return false;
    if (house && x === 'write_letter' && !c.inboxHouseLettersEffective) return false;
    if (!house && x === 'go_home' && !c.housingEffective) return false;
    if (
      (x === 'move_in' ||
        x === 'move_home' ||
        x === 'place_item' ||
        x === 'remove_item' ||
        x === 'set_doorplate' ||
        x === 'look' ||
        x === 'knock' ||
        x === 'leave_note') &&
      !c.housingEffective
    ) {
      return false;
    }
    if (x === 'leave_trace' && !c.params.tracesEnabled && !c.housingEffective) return false;
    if (x === 'file_report' && !c.lawEffective) return false;
    if (x === 'region_join' && !c.regionEventsEffective) return false;
    if (x === 'appeal_case' && !c.enforcementEffective) return false;
    if ((x === 'propose_civic' || x === 'vote_civic') && !c.civicEffective) return false;
    if ((x === 'host_salon' || x === 'join_salon' || x === 'leave_salon' || x === 'bind_booklet') && !c.ugcEffective) return false;
    return true;
  });
  if (house || c.activitiesEffective) allowed.push('do');
  if (c.jobsEffective) allowed.push('work');
  if (c.craftEffective) allowed.push('craft', 'deliver_order');
  if (c.activitiesEffective || c.jobsEffective || c.craftEffective) allowed.push('stop_activity');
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
}

/** 持久活动/打工/制作进行中守卫（AD-2）：仅放行说话、吃喝、看书、看物品与离场/结束活动/反馈，其余一律返回 busy。 */
function checkBusyForAction(c: ReadCtx, who: CityResident, actionType: string): Blocker | null {
  if (!c.city.activitiesEffective && !c.city.jobsEffective && !c.city.craftEffective) return null;
  if (ACTIVITIES_ALLOWED_WHILE_BUSY.has(actionType)) return null;
  const act = runningActivity(c.city, who.resident_id);
  if (!act) return null;
  const actName = activityOrJobName(act.def_id);
  return blocker(
    'busy',
    `你正在「${actName}」（预计 ${c.city.clock(act.ends_at)} 结束），现在只能说话、吃喝、看书、看物品，或出发离开/结束活动。`,
    {
      until_ms: act.ends_at,
      data: { activity_id: act.activity_id, def_id: act.def_id, ends_at_ms: act.ends_at },
    },
  );
}

function checkQty(v: unknown, max: number): { ok: true; qty: number } | { ok: false; blocker: Blocker } {
  if (v === undefined || v === null) return { ok: true, qty: 1 };
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) {
    return {
      ok: false,
      blocker: blocker('bad_quantity', `qty 要是 1 到 ${max} 的整数。`, { code: 'BAD_REQUEST' }),
    };
  }
  return { ok: true, qty: v };
}

function parseQtyStrict(v: unknown, max: number): number {
  const res = checkQty(v, max);
  if (!res.ok) throw blockerToCityError(res.blocker);
  return res.qty;
}

function checkInTransit(c: ReadCtx, who: CityResident): Blocker | null {
  if (!who.place_id || who.trip_id) {
    const trip = runningTrip(c.city, who.resident_id);
    return blocker('in_transit', '你还在路上，到了再说。', {
      ...(trip ? { until_ms: trip.ends_at } : {}),
    });
  }
  return null;
}

/** 家用差事访问处于隔离资金账户（bridge_house_errand），禁止在差事中发生个人消费、个人收款或跨账户挪用。 */
function houseErrandSpendingBlocker(c: ReadCtx, message: string): Blocker | null {
  if (c.visit && visitFundingOf(c.city, c.visit).funding_mode === 'bridge_house_errand') {
    return blocker('house_errand_spending_forbidden', message);
  }
  return null;
}

/** 宽容解析身上物品（item_id 与 item 互认，严格对齐 actions.ts resolveItem）。 */
function resolveHeldItemReadonly(
  c: CityService,
  who: CityResident,
  rawItemId: string,
  rawItem: string,
): { ok: true; what: { itemId?: string; type?: string }; type: string } | { ok: false; blocker: Blocker } {
  const raw = rawItemId || rawItem;
  if (!raw) {
    return {
      ok: false,
      blocker: blocker('no_such_item', '要说清楚是哪件东西：item_id（视图 items 里的编号）或 item（物品类型，例如 "cookie"）。', {
        code: 'BAD_REQUEST',
      }),
    };
  }
  const exact = heldItems(c, who.resident_id).find((i) => i.item_id === raw);
  if (exact) return { ok: true, what: { itemId: exact.item_id }, type: exact.type };
  if (itemType(raw)) return { ok: true, what: { type: raw }, type: raw };
  if (rawItemId || ITEM_ID_LIKE_RE.test(raw) || Boolean(c.db.get('SELECT 1 AS x FROM items WHERE item_id = ?', raw))) {
    return { ok: false, blocker: blocker('not_enough_items', '你身上没有这件东西。') };
  }
  return {
    ok: false,
    blocker: blocker('no_such_item', '要说清楚是哪件东西：item_id（视图 items 里的编号）或 item（物品类型，例如 "cookie"）。', {
      code: 'BAD_REQUEST',
    }),
  };
}

/** 宽容解析物品选择器（item_id 与 item 互认，严格对齐 actions.ts resolveSelector）。 */
function resolveSelectorReadonly(
  c: CityService,
  who: CityResident,
  rawItemId: string,
  rawItem: string,
  scope: 'held' | 'locker',
): { ok: true; what: { itemId?: string; type?: string } } | { ok: false; blocker: Blocker } {
  const raw = rawItemId || rawItem;
  if (!raw) {
    return {
      ok: false,
      blocker: blocker('no_such_item', '要说清楚是哪件东西：item_id 或 item（物品类型）。', { code: 'BAD_REQUEST' }),
    };
  }
  const pool = scope === 'locker' ? lockerItems(c, who.resident_id) : heldItems(c, who.resident_id);
  if (pool.some((i) => i.item_id === raw)) return { ok: true, what: { itemId: raw } };
  if (itemType(raw)) return { ok: true, what: { type: raw } };
  if (rawItemId || ITEM_ID_LIKE_RE.test(raw) || Boolean(c.db.get('SELECT 1 AS x FROM items WHERE item_id = ?', raw))) {
    return { ok: true, what: { itemId: raw } };
  }
  return { ok: true, what: { type: raw } };
}

function readOnlyRateCheck(
  c: CityService,
  subject: string,
  bucket: string,
  limit: number,
  windowMs: number,
  at: number,
  reason: string,
  message: string,
): Blocker | null {
  const rows = c.db.all<{ at: number }>(
    'SELECT at FROM rate_log WHERE subject = ? AND bucket = ? AND at > ? ORDER BY at',
    subject,
    bucket,
    at - windowMs,
  );
  if (rows.length >= limit) {
    const retryAfterMs = Math.max(1000, rows[rows.length - limit]!.at + windowMs - at);
    return blocker(reason, message, {
      code: 'RATE_LIMITED',
      until_ms: at + retryAfterMs,
      data: { retryAfterMs, retry_at_ms: at + retryAfterMs },
    });
  }
  return null;
}

function noteRate(c: CityService, subject: string, bucket: string, at: number): void {
  c.db.run('INSERT INTO rate_log(subject, bucket, at) VALUES (?,?,?)', subject, bucket, at);
}

function takeWakeToken(c: CityService, subject: string, bucket: string, burst: number, perHour: number, at: number): boolean {
  const row = c.db.get<{ tokens: number; updated_at: number }>(
    'SELECT tokens, updated_at FROM rate_buckets WHERE subject = ? AND bucket = ?',
    subject,
    bucket,
  );
  const tokens = Math.min(burst, (row?.tokens ?? burst) + ((at - (row?.updated_at ?? at)) / 3600_000) * perHour);
  const ok = tokens >= 1;
  c.db.run(
    'INSERT INTO rate_buckets(subject, bucket, tokens, updated_at) VALUES (?,?,?,?) ON CONFLICT(subject, bucket) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at',
    subject,
    bucket,
    ok ? tokens - 1 : tokens,
    at,
  );
  return ok;
}

function feedbackChannelOf(r: CityResident): 'web' | 'world_act' {
  return r.controller_id?.startsWith('web:') ? 'web' : 'world_act';
}

function inspectSingleItemReadonly(c: CityService, r: CityResident, rawItemId: string): { ok: true; data: Record<string, unknown> } | { ok: false; blocker: Blocker } {
  const itemId = rawItemId.trim();
  if (!itemId) {
    return { ok: false, blocker: blocker('no_such_item', 'inspect_item 需要传 item_id。', { code: 'BAD_REQUEST' }) };
  }
  const row = c.db.get<ItemRow & Row>('SELECT * FROM items WHERE item_id = ? AND quantity > 0', itemId);
  if (!row) {
    return { ok: false, blocker: blocker('no_such_item', '找不到这件物品，或你无权查看详情。', { code: 'NOT_FOUND' }) };
  }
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
    return { ok: false, blocker: blocker('no_such_item', '找不到这件物品，或你无权查看详情。', { code: 'NOT_FOUND' }) };
  }
  const rawMeta = row.instance === 1 ? parseJson<Record<string, unknown> | null>(row.meta_json, null) : null;
  const meta = rawMeta ? sanitizeItemMeta(rawMeta) : null;
  return {
    ok: true,
    data: {
      item: {
        item_id: row.item_id,
        type: row.type,
        name: itemName(row.type),
        qty: row.quantity,
        instance: row.instance === 1,
        state: row.state,
        ...(row.state === 'shelf' ? { price_yen: Number(row.shelf_price_yen ?? BOOK_SHELF_RESALE_YEN) } : {}),
        ...(row.shelf_place_id ? { place_id: row.shelf_place_id } : {}),
        ...(meta ? { meta } : {}),
      },
    },
  };
}

function checkVenueCapability(c: ReadCtx, who: CityResident, kind: 'game_tables' | 'auction_house'): { ok: true; placeId: string; placeObj: Place } | { ok: false; blocker: Blocker } {
  if (who.in_city !== 1) return { ok: false, blocker: blocker('not_in_city', '你现在不在城里。') };
  if (who.trip_id || !who.place_id) {
    const trip = runningTrip(c.city, who.resident_id);
    return { ok: false, blocker: blocker('in_transit', '你还在路上，到了再说。', { ...(trip ? { until_ms: trip.ends_at } : {}) }) };
  }
  const p = place(who.place_id);
  if (!p || !placeHasCapability(p, kind)) {
    return {
      ok: false,
      blocker: blocker('not_at_venue', '必须先来到同一间桌游茶屋内才能参与。', {
        data: { required_place: defaultVenuePlaceId(kind), current_place: who.place_id },
      }),
    };
  }
  return { ok: true, placeId: who.place_id, placeObj: p };
}

// ───────────────────────── 储物按 scope 分离处理器（需求 4） ─────────────────────────

export interface StoreLockerInput {
  item_id: string;
  item: string;
  rawQty: unknown;
  rawRecipientId: unknown;
  rawVoucher: unknown;
}

export interface TakeLockerInput {
  voucher: string;
  deposit_id: string;
  item_id: string;
  item: string;
  rawQty: unknown;
}

/** 车站柜（scope='station'）：state='locker'，支持代取凭条/委托、禁放家域物品与现点饮品。 */
function preflightStationStoreLocker(c: ReadCtx, who: CityResident, input?: Partial<StoreLockerInput>): Blocker[] {
  if (!input) return [];
  const sel = resolveSelectorReadonly(c.city, who, input.item_id ?? '', input.item ?? '', 'held');
  if (!sel.ok) return [sel.blocker];
  const what = sel.what;
  const qtyRes = checkQty(input.rawQty, 99);
  if (!qtyRes.ok) return [qtyRes.blocker];
  const qty = qtyRes.qty;
  const recipientId =
    input.rawRecipientId === undefined || input.rawRecipientId === null
      ? undefined
      : typeof input.rawRecipientId === 'string'
        ? input.rawRecipientId.trim()
        : null;
  if (recipientId === null) {
    return [blocker('bad_recipient', 'recipient_id 必须是居民 ID 字符串。', { code: 'BAD_REQUEST' })];
  }
  if (input.rawVoucher !== undefined && typeof input.rawVoucher !== 'boolean') {
    return [blocker('bad_voucher', 'voucher 必须是布尔值。', { code: 'BAD_REQUEST' })];
  }
  const issueVoucher = input.rawVoucher === true;
  const held = heldItems(c.city, who.resident_id);

  // 分支 A：公共代取寄存（带 recipient_id 或 voucher: true）
  if ((recipientId && recipientId.length > 0) || issueVoucher) {
    if (recipientId) {
      if (!c.city.resident(recipientId)) {
        return [blocker('no_such_resident', '找不到这位受托居民。', { code: 'NOT_FOUND' })];
      }
    }
    const activeCount = c.city.db.scalar(
      "SELECT COUNT(*) FROM locker_deposits WHERE sender_id = ? AND status = 'active' AND deposit_id NOT LIKE 'dep_auc_%'",
      who.resident_id,
    );
    if (activeCount >= c.city.params.maxActiveLockerDeposits) {
      return [
        blocker('locker_deposit_limit', `你最多只能同时占用 ${c.city.params.maxActiveLockerDeposits} 个公共代取储物柜位。`),
      ];
    }
    let candidates: ItemRow[];
    let targetType: string;
    if (what.itemId) {
      const exact = held.find((i) => i.item_id === what.itemId);
      if (!exact) return [blocker('not_enough_items', '你身上没有这件东西。')];
      targetType = exact.type;
      if (!isStorable(targetType)) return [blocker('not_storable', `${itemName(targetType)}是现点饮品，不能存进储物柜。`)];
      if (exact.origin_ref !== null) return [blocker('carried_from_home', '从家里带出来的随身物品不能存入公共代取储物柜。')];
      if (exact.borrowed_from !== null) return [blocker('item_borrowed', '借来的东西不能转存给别人领取。')];
      candidates = [exact];
    } else {
      const t = what.type ?? '';
      if (!t || !itemType(t)) {
        return [blocker('no_such_item', '要说清楚是哪件东西：item_id 或 item。', { code: 'BAD_REQUEST' })];
      }
      targetType = t;
      if (!isStorable(targetType)) return [blocker('not_storable', `${itemName(targetType)}是现点饮品，不能存进储物柜。`)];
      const matching = held.filter((i) => i.type === targetType);
      const storableRows = matching.filter((i) => i.origin_ref === null && i.borrowed_from === null);
      if (storableRows.reduce((n, i) => n + i.quantity, 0) < qty) {
        if (matching.some((i) => i.origin_ref !== null)) {
          return [blocker('carried_from_home', '从家里带出来的随身物品不能存入公共代取储物柜。')];
        }
        if (matching.some((i) => i.borrowed_from !== null)) {
          return [blocker('item_borrowed', '借来的东西不能转存给别人领取。')];
        }
        return [blocker('not_enough_items', '你身上没有这么多可寄存的物品。')];
      }
      candidates = storableRows;
    }
    const avail = candidates.reduce((n, i) => n + i.quantity, 0);
    if (avail < qty) return [blocker('not_enough_items', '你身上没有这么多可寄存的物品。')];
    const plainTotal = candidates.filter((i) => i.instance === 0).reduce((n, i) => n + i.quantity, 0);
    if (what.itemId && candidates[0]!.instance === 1) {
      if (qty !== 1) return [blocker('bad_quantity', '具名实例物品一次只能寄存 1 件。', { code: 'BAD_REQUEST' })];
    } else if (plainTotal < qty) {
      if (qty !== 1) return [blocker('bad_quantity', '具名实例物品一次只能寄存 1 件。', { code: 'BAD_REQUEST' })];
      if (!candidates.find((i) => i.instance === 1)) {
        return [blocker('not_enough_items', '你身上没有这么多可寄存的物品。')];
      }
    }
    if ((recipientId && recipientId !== who.resident_id) || issueVoucher) {
      const targetResident = recipientId ? (c.city.resident(recipientId) ?? null) : null;
      const valueYen = estimateHeldItemsOriginalValue(c.city, who.resident_id, what, qty);
      const issue = checkCrossResidentTransfer(c.city, { from: who, to: targetResident, valueYen, at: c.at });
      if (issue) {
        return [
          blocker(issue.reason, issue.say, {
            code: issue.code,
            ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
            data: { ...issue.data, fix: issue.fix },
          }),
        ];
      }
    }
    return [];
  }

  // 分支 B：个人车站储物柜
  let candidates: ItemRow[];
  let targetType: string;
  if (what.itemId) {
    const exact = held.find((i) => i.item_id === what.itemId);
    if (!exact) return [blocker('not_enough_items', '你身上没有这件东西。')];
    targetType = exact.type;
    if (!isStorable(targetType)) return [blocker('not_storable', `${itemName(targetType)}是现点饮品，不能存进储物柜。`)];
    if (exact.origin_ref !== null) return [blocker('carried_from_home', '从家里带出来的随身物品不能存进公共车站储物柜。')];
    candidates = [exact];
  } else {
    const t = what.type ?? '';
    if (!t || !itemType(t)) {
      return [blocker('no_such_item', '要说清楚是哪件东西：item_id 或 item（物品类型）。', { code: 'BAD_REQUEST' })];
    }
    targetType = t;
    if (!isStorable(targetType)) return [blocker('not_storable', `${itemName(targetType)}是现点饮品，不能存进储物柜。`)];
    const matching = held.filter((i) => i.type === targetType);
    const storableRows = matching.filter((i) => i.origin_ref === null);
    const storableTotal = storableRows.reduce((n, i) => n + i.quantity, 0);
    const allTotal = matching.reduce((n, i) => n + i.quantity, 0);
    if (storableTotal < qty && allTotal >= qty) {
      return [blocker('carried_from_home', '从家里带出来的随身物品不能存进公共车站储物柜。')];
    }
    candidates = storableRows;
  }
  const avail = candidates.reduce((n, i) => n + i.quantity, 0);
  if (avail < qty) return [blocker('not_enough_items', '你身上没有这么多可寄存的物品。')];
  const currentLocker = lockerItems(c.city, who.resident_id);
  const currentQty = currentLocker.reduce((n, i) => n + i.quantity, 0);
  if (currentQty + qty > c.city.params.maxLockerQty) {
    return [blocker('locker_full', `储物柜最多存放 ${c.city.params.maxLockerQty} 件物品。`)];
  }
  let checkLeft = qty;
  let addedEntries = 0;
  let touchesPlain = false;
  for (const row of candidates) {
    if (checkLeft <= 0) break;
    const n = Math.min(checkLeft, row.quantity);
    if (row.instance === 1) addedEntries += 1;
    else touchesPlain = true;
    checkLeft -= n;
  }
  if (touchesPlain && !currentLocker.some((i) => i.type === targetType && i.instance === 0 && i.origin_ref === null)) {
    addedEntries += 1;
  }
  if (currentLocker.length + addedEntries > c.city.params.maxLockerEntries) {
    return [blocker('locker_full', `储物柜最多保留 ${c.city.params.maxLockerEntries} 格物品。`)];
  }
  return [];
}

function executeStationStoreLocker(c: CommitCtx, who: CityResident, placeId: string, input: StoreLockerInput): Record<string, unknown> {
  const sel = resolveSelectorReadonly(c.city, who, input.item_id, input.item, 'held');
  if (!sel.ok) throw blockerToCityError(sel.blocker);
  const qty = parseQtyStrict(input.rawQty, 99);
  const recipientId =
    input.rawRecipientId === undefined || input.rawRecipientId === null
      ? undefined
      : typeof input.rawRecipientId === 'string'
        ? input.rawRecipientId.trim()
        : null;
  if (recipientId === null) throw cityBadRequest('recipient_id 必须是居民 ID 字符串。', 'bad_recipient');
  if (input.rawVoucher !== undefined && typeof input.rawVoucher !== 'boolean') {
    throw cityBadRequest('voucher 必须是布尔值。', 'bad_voucher');
  }
  const issueVoucher = input.rawVoucher === true;
  if ((recipientId && recipientId.length > 0) || issueVoucher) {
    // 跨居民防刷检查由 createLockerDeposit 统一执行，确保与 preflightStationStoreLocker 同源一致
    const created = createLockerDeposit(
      c.city,
      who.resident_id,
      sel.what,
      qty,
      placeId,
      { ...(recipientId ? { recipientId } : {}), issueVoucher, visitId: c.visit?.visit_id ?? null },
      c.city.now(),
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
  const stored = storeToLocker(c.city, who.resident_id, sel.what, qty, c.visit?.visit_id ?? null);
  return { status: 'completed', stored: { ...stored, name: itemName(stored.type) } };
}

/** 家里储物箱（scope='home'，state='space'）：独立分支，免费不过期，不支持代取凭条/委托。 */
function preflightHomeStoreLocker(c: ReadCtx, who: CityResident, placeId: string, input?: Partial<StoreLockerInput>): Blocker[] {
  const issue = preflightHomeBoxStore(c.city, who, placeId, input);
  if (!issue) return [];
  return [
    blocker(issue.reason, issue.say, {
      code: issue.code,
      ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
      ...(issue.data ? { data: issue.data } : {}),
    }),
  ];
}

function executeHomeStoreLocker(c: CommitCtx, who: CityResident, placeId: string, input: StoreLockerInput): Record<string, unknown> {
  return executeHomeBoxStore(c.city, who, placeId, input, c.at);
}

function preflightStationTakeLocker(c: ReadCtx, who: CityResident, placeId: string, input?: Partial<TakeLockerInput>): Blocker[] {
  if (!input) return [];
  const voucher = input.voucher ?? '';
  const depositId = input.deposit_id ?? '';
  if (voucher || depositId) {
    let deposit: LockerDepositRow | undefined;
    if (voucher) {
      deposit = c.city.db.get<LockerDepositRow & Row>('SELECT * FROM locker_deposits WHERE voucher_hash = ?', sha256(voucher));
      if (!deposit) return [blocker('invalid_voucher', '取件凭条无效或已失效。', { code: 'NOT_FOUND' })];
    } else {
      deposit = c.city.db.get<LockerDepositRow & Row>('SELECT * FROM locker_deposits WHERE deposit_id = ?', depositId);
      if (!deposit) return [blocker('no_such_deposit', '找不到这格代取储物柜。', { code: 'NOT_FOUND' })];
      if (deposit.voucher_hash !== null) {
        return [blocker('voucher_required', '这格储物柜需要出示一次性取件凭条（voucher）才能领取。')];
      }
    }
    if (deposit.status !== 'active') {
      return [
        blocker(
          deposit.status === 'claimed' ? 'already_claimed' : 'voucher_expired',
          '这笔储物柜寄存已领取或已超时释放。',
        ),
      ];
    }
    if (deposit.expires_at <= c.at) {
      return [blocker('voucher_expired', '这笔储物柜寄存已超过租期上限。')];
    }
    if (deposit.recipient_id !== null && deposit.recipient_id !== who.resident_id && deposit.sender_id !== who.resident_id) {
      return [
        blocker(
          'not_recipient',
          isAuctionPickupDepositId(deposit.deposit_id) ? '这件竞拍待领物品仅限中标者本人领取。' : '你不是这格储物柜指定的受托领取人。',
          { code: 'FORBIDDEN' },
        ),
      ];
    }
    if (deposit.place_id !== placeId) {
      if (isAuctionPickupDepositId(deposit.deposit_id)) {
        const holdPlaceName = place(deposit.place_id)?.name ?? deposit.place_id;
        return [
          blocker('wrong_station', `这件竞拍待领物品暂存在${holdPlaceName}（${deposit.place_id}），请前往原店领取。`, {
            data: { place_id: deposit.place_id },
          }),
        ];
      }
      return [
        blocker('wrong_station', `这件物品寄存在其他车站的储物柜（${deposit.place_id}）。`, {
          data: { place_id: deposit.place_id },
        }),
      ];
    }
    const item = c.city.db.get<ItemRow & Row>('SELECT * FROM items WHERE item_id = ?', deposit.item_id);
    if (!item || item.state !== 'locker' || item.quantity < deposit.quantity) {
      return [blocker('not_enough_items', '储物柜里的物品状态异常。')];
    }
    if (deposit.sender_id !== who.resident_id) {
      if (isMementoType(item.type) && mementoQuantity(c.city, who.resident_id) + deposit.quantity > MEMENTO_MAX_HELD) {
        return [blocker('memento_limit', `纪念小物持有上限为 ${MEMENTO_MAX_HELD} 件，已满。`)];
      }
      const sender = c.city.resident(deposit.sender_id);
      if (sender) {
        const valueYen = estimateLockerDepositOriginalValue(c.city, deposit);
        const issue = checkCrossResidentTransfer(c.city, {
          from: sender,
          to: who,
          valueYen,
          excludeDepositId: deposit.deposit_id,
          at: c.at,
        });
        if (issue) {
          return [
            blocker(issue.reason, issue.say, {
              code: issue.code,
              ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
              data: { ...issue.data, fix: issue.fix },
            }),
          ];
        }
      }
    }
    return [];
  }

  const sel = resolveSelectorReadonly(c.city, who, input.item_id ?? '', input.item ?? '', 'locker');
  if (!sel.ok) return [sel.blocker];
  const what = sel.what;
  const locker = lockerItems(c.city, who.resident_id);
  if (what.itemId && !locker.some((i) => i.item_id === what.itemId)) {
    return [blocker('not_enough_items', '你的储物柜里没有这件东西。')];
  }
  const qtyRes = checkQty(input.rawQty, 99);
  if (!qtyRes.ok) return [qtyRes.blocker];
  const qty = qtyRes.qty;
  let candidates: ItemRow[];
  if (what.itemId) {
    const exact = locker.find((i) => i.item_id === what.itemId);
    if (!exact) return [blocker('not_enough_items', '你的储物柜里没有这件东西。')];
    candidates = [exact];
  } else {
    const t = what.type ?? '';
    if (!t || !itemType(t)) {
      return [blocker('no_such_item', '要说清楚是哪件东西：item_id 或 item（物品类型）。', { code: 'BAD_REQUEST' })];
    }
    candidates = locker.filter((i) => i.type === t);
  }
  const avail = candidates.reduce((n, i) => n + i.quantity, 0);
  if (avail < qty) return [blocker('not_enough_items', '储物柜里没有这么多。')];
  return [];
}

function executeStationTakeLocker(c: CommitCtx, who: CityResident, placeId: string, input: TakeLockerInput): Record<string, unknown> {
  if (input.voucher || input.deposit_id) {
    // 跨居民防刷检查（含匿名凭条领取）由 claimLockerDeposit 统一执行，确保与 preflightStationTakeLocker 同源一致
    const claimed = claimLockerDeposit(
      c.city,
      who.resident_id,
      placeId,
      { ...(input.deposit_id ? { depositId: input.deposit_id } : {}), ...(input.voucher ? { voucher: input.voucher } : {}) },
      c.visit?.visit_id ?? null,
      c.city.now(),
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
  const sel = resolveSelectorReadonly(c.city, who, input.item_id, input.item, 'locker');
  if (!sel.ok) throw blockerToCityError(sel.blocker);
  const qty = parseQtyStrict(input.rawQty, 99);
  const retrieved = takeFromLocker(c.city, who.resident_id, sel.what, qty, c.visit?.visit_id ?? null);
  return { status: 'completed', retrieved: { ...retrieved, name: itemName(retrieved.type) } };
}

function preflightHomeTakeLocker(c: ReadCtx, who: CityResident, placeId: string, input?: Partial<TakeLockerInput>): Blocker[] {
  const issue = preflightHomeBoxTake(c.city, who, placeId, input);
  if (!issue) return [];
  return [
    blocker(issue.reason, issue.say, {
      code: issue.code,
      ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
      ...(issue.data ? { data: issue.data } : {}),
    }),
  ];
}

function executeHomeTakeLocker(c: CommitCtx, who: CityResident, placeId: string, input: TakeLockerInput): Record<string, unknown> {
  return executeHomeBoxTake(c.city, who, placeId, input, c.at);
}

/** 按储物能力 scope 分流 preflight，保证车站柜（state='locker'）与家里储物箱（state='space'）互不串线。 */
export function preflightLockerByScope(
  scope: 'station' | 'home',
  op: 'store' | 'take',
  c: ReadCtx,
  who: CityResident,
  placeId: string,
  input?: Partial<StoreLockerInput> | Partial<TakeLockerInput>,
): Blocker[] {
  if (scope === 'home') {
    return op === 'store'
      ? preflightHomeStoreLocker(c, who, placeId, input as Partial<StoreLockerInput> | undefined)
      : preflightHomeTakeLocker(c, who, placeId, input as Partial<TakeLockerInput> | undefined);
  }
  return op === 'store'
    ? preflightStationStoreLocker(c, who, input as Partial<StoreLockerInput> | undefined)
    : preflightStationTakeLocker(c, who, placeId, input as Partial<TakeLockerInput> | undefined);
}

/** 按储物能力 scope 分流 execute，保证车站柜与家里储物箱处理器彻底隔离。 */
export function executeLockerByScope(
  scope: 'station' | 'home',
  op: 'store' | 'take',
  c: CommitCtx,
  who: CityResident,
  placeId: string,
  input: StoreLockerInput | TakeLockerInput,
): Record<string, unknown> {
  if (scope === 'home') {
    return op === 'store'
      ? executeHomeStoreLocker(c, who, placeId, input as StoreLockerInput)
      : executeHomeTakeLocker(c, who, placeId, input as TakeLockerInput);
  }
  return op === 'store'
    ? executeStationStoreLocker(c, who, placeId, input as StoreLockerInput)
    : executeStationTakeLocker(c, who, placeId, input as TakeLockerInput);
}

// ───────────────────────── 24 个动作定义 ─────────────────────────

// 1. travel
interface TravelInput {
  to: string;
}
const travelDef: ActionDef<TravelInput> = {
  type: 'travel',
  audience: 'both',
  doc: docFor('travel', { summary: '移动到公开地点。', example: { type: 'travel', to: 'ryokogai:kissa-tomoshibi' } }),
  input: {
    parse(raw) {
      return { to: str(raw.to) };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    if (input?.to === undefined) return [];
    const resolved = resolvePublicPlaceInput(input.to, c.city.publicPlaceFilter(who));
    if (!resolved) {
      if (c.city.expansionCatalogedWardsEnabled) {
        const catArea = findCatalogedAreaTarget(input.to, c.city.catalogScope(who));
        if (catArea) {
          return [
            blocker('area_not_open', `${catArea.name}这片区还在建，暂时去不了。`, {
              code: 'PRECONDITION_FAILED',
              data: {
                area: catArea.id,
                area_name: catArea.name,
                openness: 'cataloged',
                fix: '这片区还在建，暂时去不了；请先查看当前视图 here.exits 或已开放片区的公开地点。',
              },
            }),
          ];
        }
      }
      return [blocker('no_such_place', '没有这个地方。看视图里 here.exits 列出的地点编号。', { code: 'NOT_FOUND' })];
    }
    if ('ambiguous' in resolved) {
      const candidates = resolved.ambiguous.map((p) => ({ id: p.id, name: p.name }));
      return [
        blocker(
          'ambiguous_place',
          `目的地名称匹配到多个地点：${candidates.map((x) => `${x.name}（${x.id}）`).join('、')}。请改用具体地点编号。`,
          {
            code: 'BAD_REQUEST',
            data: {
              candidates,
              fix: `请改用候选列表里的具体地点编号，例如 "${candidates[0]!.id}"。`,
              example: { type: 'travel', to: candidates[0]!.id },
            },
          },
        ),
      ];
    }
    if (c.visit && visitFundingOf(c.city, c.visit).funding_mode === 'bridge_house_errand') {
      const plan = parseJson<VisitPlan>(c.visit.plan_json, {} as VisitPlan);
      if (resolved.place.id !== plan.destination) {
        return [blocker('house_errand_spending_forbidden', '家用买菜差事资金隔离中，不能改去与本次差事无关的地点。')];
      }
    }
    const issue = preflightStartTrip(c.city, who, resolved.place.id, c.at, c.visit);
    if (issue) {
      return [
        blocker(issue.reason ?? '', issue.say, {
          code: issue.code,
          ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
          ...(issue.data ? { data: issue.data } : {}),
        }),
      ];
    }
    return [];
  },
  candidates(c, who, p) {
    // 与 sceneView 出口口径一致：同片区公开地点 + 其他开放街区代表车站，支路地点只与 attachedTo 双向互现（共用 selectBoundedExits 保跨区主站）
    const scope = c.city.catalogScope(who);
    const sorted = publicPlaces(c.city.publicPlaceFilter(who))
      .filter((x) => isExitVisible(p, x, scope))
      .map((x) => {
        const route = planRouteAt(c.city, p.id, x.id, c.at, undefined, who);
        return route ? { id: x.id, area: x.area, type: x.type, sameArea: x.area === p.area, minutes: route.minutes } : null;
      })
      .filter((x): x is { id: string; area: string; type: Place['type']; sameArea: boolean; minutes: number } => Boolean(x))
      .sort((a, b) => Number(!a.sameArea) - Number(!b.sameArea) || a.minutes - b.minutes);
    return selectBoundedExits(sorted, 24, p.area).map((x) => ({ to: x.id }));
  },
  execute(c, who, input) {
    const resolved = resolvePublicPlaceInput(input.to, c.city.publicPlaceFilter(who));
    if (!resolved || 'ambiguous' in resolved) {
      if (!resolved && c.city.expansionCatalogedWardsEnabled) {
        const catArea = findCatalogedAreaTarget(input.to, c.city.catalogScope(who));
        if (catArea) throw areaNotOpenError(catArea);
      }
      throw new CityError('NOT_FOUND', '没有这个地方。看视图里 here.exits 列出的地点编号。', 'no_such_place');
    }
    const dest = resolved.place;
    const trip = startTrip(c.city, who, dest.id, 'travel', c.at, c.visit);
    return {
      status: 'accepted',
      ...(resolved.matchedByName ? { resolved_to: dest.id } : {}),
      trip: tripView(trip, c.city, c.at),
    };
  },
};

// 2. say
interface SayInput {
  text: string;
}
const sayDef: ActionDef<SayInput> = {
  type: 'say',
  audience: 'both',
  doc: docFor('say', { summary: '在当前地点说话。', example: { type: 'say', text: '下午好，这里的咖啡真香。' } }),
  input: {
    parse(raw) {
      return { text: sanitizeSingleLineText(sanitizeUserText(str(raw.text))) };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    if (input !== undefined) {
      const text = input.text ?? '';
      if (!text) return [blocker('text_empty', '要说的话不能是空的。', { code: 'BAD_REQUEST' })];
      if ([...text].length > c.city.params.chatMaxChars) {
        return [blocker('text_too_long', `一句话最多 ${c.city.params.chatMaxChars} 个字。`, { code: 'BAD_REQUEST' })];
      }
      if (hasForbiddenPlayerText(text)) {
        return [blocker('forbidden_content', '发言内容包含不允许的符号、指令定界符或伪造市政公告格式。', { code: 'BAD_REQUEST' })];
      }
    }
    const rate = readOnlyRateCheck(c.city, c.subject, 'chat', c.city.params.chatPerMinute, 60_000, c.at, 'chat', '说话太密了，歇一会儿再说。');
    if (rate) return [rate];
    return [];
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const text = input.text;
    noteRate(c.city, c.subject, 'chat', c.at);
    const audience = c.city.presentAt(placeId).filter((x) => x.resident_id !== who.resident_id);
    const { lastInsertRowid } = c.city.db.run(
      'INSERT INTO chat_messages(place_id, sender_id, body, sent_at) VALUES (?,?,?,?)',
      placeId,
      who.resident_id,
      text,
      c.at,
    );
    const messageId = Number(lastInsertRowid);
    for (const id of [who.resident_id, ...audience.map((x) => x.resident_id)]) {
      c.city.db.run('INSERT INTO chat_audience(resident_id, message_id) VALUES (?,?)', id, messageId);
    }
    recordAcquaintanceOnSay(
      c.city,
      who.resident_id,
      placeId,
      audience.map((x) => x.resident_id),
      c.at,
    );
    const projection = { from: card(who), place: placeId, text, untrusted: true, message_id: messageId };
    let realtimeCount = 0;
    let focusedCount = 0;
    const focusedRecipients: string[] = [];
    for (const o of audience) {
      const focused = c.city.activitiesEffective && isFocusedActivityResident(c.city, o);
      if (focused) {
        // AD-2：只靠活动续租、未挂 world_wait 的专注态居民，消息已入 chat_audience 留话，不白扣其叫醒令牌也不计漏唤醒
        focusedCount += 1;
        focusedRecipients.push(o.name);
      } else {
        realtimeCount += 1;
        if (takeWakeToken(c.city, o.resident_id, 'wake', c.city.params.wakeBurst, c.city.params.wakePerHour, c.at)) {
          c.city.emitTo([o.resident_id], 'chat', projection, c.at);
        } else {
          const key = `missed_wakes:${o.resident_id}`;
          const prev = Number(c.city.db.getMeta(key) ?? 0);
          const next = (Number.isFinite(prev) && prev > 0 ? Math.floor(prev) : 0) + 1;
          c.city.db.setMeta(key, String(next));
        }
      }
      if (c.visit) noteSpeech(c.city, c.visit, o, 'she', placeId, c.at);
      if (o.origin === 'house') {
        const theirs = openVisitOf(c.city, o.resident_id);
        if (theirs && theirs.state === 'active') {
          noteSpeech(c.city, theirs, who, 'other', placeId, c.at);
          wakeForChat(c.city, visitById(c.city, theirs.visit_id)!, c.at, { from: { name: who.name }, place: placeId });
        } else if (theirs) {
          noteSpeech(c.city, theirs, who, 'other', placeId, c.at);
        }
      }
    }
    if (!c.city.activitiesEffective) {
      return { status: 'completed', message_id: messageId, heard_by: audience.length };
    }
    return {
      status: 'completed',
      message_id: messageId,
      heard_by: audience.length,
      realtime_heard_by: realtimeCount,
      focused_left_for: focusedCount,
      ...(focusedRecipients.length > 0 ? { focused_recipients: focusedRecipients } : {}),
    };
  },
};

// 3. buy
interface BuyInput {
  sku: string;
  rawQty: unknown;
}
const buyDef: ActionDef<BuyInput> = {
  type: 'buy',
  needs: ['shop', 'vending'],
  audience: 'both',
  doc: docFor('buy', { summary: '按当前地点 here.goods 里的 sku 购买商品。', example: { type: 'buy', sku: 'coffee', qty: 1 } }),
  input: {
    parse(raw) {
      return { sku: str(raw.sku), rawQty: raw.qty };
    },
  },
  preflight(c, who, input) {
    const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问使用隔离家用资金，禁止手动个人购买或跨账户挪用。');
    if (errandBlock) return [errandBlock];
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId, c.city.publicPlaceFilter(who));
    if (!p || !placeHasAnyCapability(p, ['shop', 'vending'])) {
      return [blocker('no_such_good', '这里不卖这个。看视图里 here.goods。')];
    }
    if (input === undefined) {
      if (!placeOpen(c.city, p, c.at).open) {
        const until = nextPlaceOpenMs(c.city, p, c.at);
        return [blocker('place_closed', `${p.name}现在不营业。`, { ...(until !== undefined ? { until_ms: until } : {}) })];
      }
      return [];
    }
    const good = findGoodAtPlace(placeId, input.sku ?? '', c.city.catalogTime(c.at, who), false);
    if (!good) return [blocker('no_such_good', '这里不卖这个。看视图里 here.goods。')];
    if (!placeOpen(c.city, p, c.at).open) {
      const until = nextPlaceOpenMs(c.city, p, c.at);
      return [blocker('place_closed', `${p.name}现在不营业。`, { ...(until !== undefined ? { until_ms: until } : {}) })];
    }
    const qtyRes = checkQty(input.rawQty, 9);
    if (!qtyRes.ok) return [qtyRes.blocker];
    const total = good.priceYen * qtyRes.qty;
    const can = spendable(c.city, who);
    if (can.yen < total) {
      if (wallet(c.city, who.resident_id).available >= total) {
        return [
          blocker(
            'return_fare_reserved',
            `买了就回不了家：这要 ${formatKongbi(total)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
            { data: { price_yen: total, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen } },
          ),
        ];
      }
      return [
        blocker('insufficient_funds', `钱不够：这要 ${formatKongbi(total)}，你能花的只有 ${formatKongbi(can.yen)}。`, {
          data: { price_yen: total, spendable_yen: can.yen },
        }),
      ];
    }
    return [];
  },
  candidates(c, who, p) {
    if (!placeHasAnyCapability(p, ['shop', 'vending'])) return [];
    return goodsForPlace(p, c.city.catalogTime(c.at, who)).map((g) => ({ sku: g.sku }));
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const good = findGoodAtPlace(placeId, input.sku, c.city.catalogTime(c.at, who), false)!;
    const qty = parseQtyStrict(input.rawQty, 9);
    const total = good.priceYen * qty;
    const fb = c.visit
      ? visitFundingOf(c.city, c.visit)
      : { funding_mode: 'city_personal' as const, payer: 'self' as const, funding_account: purseOf(who.resident_id) };
    const orderId = c.city.id('ord');
    const insert = (status: 'pending' | 'completed') => {
      c.city.db.run(
        'INSERT INTO orders(order_id, resident_id, visit_id, place_id, sku, type, quantity, yen, status, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        orderId,
        who.resident_id,
        c.visit?.visit_id ?? null,
        placeId,
        good.sku,
        good.type,
        qty,
        total,
        status,
        c.at,
        status === 'completed' ? c.at : null,
      );
      recordFundingBinding(c.city, {
        entity_kind: 'order',
        entity_id: orderId,
        funding_mode: fb.funding_mode,
        payer: fb.payer,
        funding_account: fb.funding_account,
        created_at: c.at,
      });
    };
    if (c.city.failpoints.purchaseUnknown?.({ residentId: who.resident_id, sku: good.sku })) {
      holdAccount(c.city, fb.funding_account, total);
      insert('pending');
      c.city.emitTo([who.resident_id], 'order_pending', { order_id: orderId, what: good.name, yen: total }, c.at);
      return {
        status: 'pending',
        reason: 'outcome_unknown',
        order_id: orderId,
        ...(c.visit && c.receiptId ? { receipt_id: c.receiptId } : {}),
        ...(c.visit ? { item_key: `${orderId}:0` } : {}),
        held_yen: total,
        purse_yen: walletOfAccount(c.city, fb.funding_account).balance,
      };
    }
    insert('completed');
    ledger(
      c.city,
      `order:${orderId}`,
      'purchase',
      good.assetId ? good.name : itemName(good.type),
      [[fb.funding_account, -total], [SHOPS, total]],
      c.visit?.visit_id ?? null,
    );
    let itemId: string;
    if (good.assetId) {
      const ids = addPurchasedInstances(
        c.city,
        who.resident_id,
        good.type,
        qty,
        { domain: 'city_shop', sku: good.sku, asset_id: good.assetId, place_id: placeId },
        { title: good.name, created_at_ms: c.at },
        c.visit?.visit_id ?? null,
        'held',
      );
      itemId = ids[0]!;
    } else {
      itemId = addPlain(c.city, who.resident_id, good.type, qty, c.visit?.visit_id ?? null, 'acquired');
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
    if (c.visit) {
      outboxPurchase(c.city, c.visit, c.at, {
        what: good.name,
        yen: -total,
        detail: {
          order_id: orderId,
          ...(c.receiptId ? { receipt_id: c.receiptId } : {}),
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
    noteHandDripPurchase(c.city, who.resident_id, placeId, good.sku, c.at);
    const receiptItem = {
      ...(c.receiptId ? { receipt_id: c.receiptId } : {}),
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
      ...(c.visit && c.receiptId ? { receipt_id: c.receiptId } : {}),
      ...(c.visit ? { item_key: itemKey } : {}),
      ...(c.visit && kernel ? { kernel } : {}),
      ...(c.visit && ingredientId ? { ingredient_id: ingredientId } : {}),
      item: {
        item_id: itemId,
        type: good.type,
        name: good.assetId ? good.name : itemName(good.type),
        qty,
        ...(good.assetId ? { instance: true } : {}),
        ...(c.visit && kernel ? { kernel } : {}),
        ...(c.visit && ingredientId ? { ingredient_id: ingredientId } : {}),
      },
      ...(c.visit ? { receipt_items: [receiptItem] } : {}),
      paid_yen: total,
      purse_yen: wallet(c.city, who.resident_id).balance,
    };
  },
};

function itemRefCand(row: ItemRow, all: readonly ItemRow[]): Record<string, unknown> {
  if (
    row.instance === 0 &&
    row.origin_ref === null &&
    row.borrowed_from === null &&
    all.filter((x) => x.type === row.type).length === 1
  ) {
    return { item: row.type };
  }
  return { item_id: row.item_id };
}

// 4. consume
interface ConsumeInput {
  item_id: string;
  item: string;
  rawQty: unknown;
}
const consumeDef: ActionDef<ConsumeInput> = {
  type: 'consume',
  audience: 'both',
  doc: docFor('consume', { summary: '消耗身上可食用的食品或饮品。', example: { type: 'consume', item: 'coffee', qty: 1 } }),
  input: {
    parse(raw) {
      return {
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawQty: raw.qty,
      };
    },
  },
  preflight(c, who, input) {
    if (!input) return [];
    const resolved = resolveHeldItemReadonly(c.city, who, input.item_id ?? '', input.item ?? '');
    if (!resolved.ok) return [resolved.blocker];
    const kind = itemType(resolved.type)?.kind;
    if (kind !== 'food' && kind !== 'drink') {
      return [blocker('not_edible', `${itemName(resolved.type)}不是吃的喝的。`)];
    }
    const qtyRes = checkQty(input.rawQty, 9);
    if (!qtyRes.ok) return [qtyRes.blocker];
    const rows = heldItems(c.city, who.resident_id).filter((i) =>
      resolved.what.itemId ? i.item_id === resolved.what.itemId : i.type === resolved.what.type,
    );
    const total = rows.reduce((n, i) => n + i.quantity, 0);
    if (rows.length === 0 || total < qtyRes.qty) {
      return [blocker('not_enough_items', '你身上没有这么多。')];
    }
    return [];
  },
  candidates(c, who) {
    // 仅枚举可食用的食品与饮品，避免把书/雨伞等不可食用物品当成受阻项刷屏
    const all = heldItems(c.city, who.resident_id);
    return all
      .filter((i) => {
        const kind = itemType(i.type)?.kind;
        return kind === 'food' || kind === 'drink';
      })
      .map((i) => itemRefCand(i, all));
  },
  execute(c, who, input) {
    const resolved = resolveHeldItemReadonly(c.city, who, input.item_id, input.item);
    if (!resolved.ok) throw blockerToCityError(resolved.blocker);
    const { what, type } = resolved;
    const kind = itemType(type)?.kind;
    const qty = parseQtyStrict(input.rawQty, 9);
    const engineKind = kind === 'drink' ? 'drank' : 'ate';
    const effectId = c.visit
      ? bodyEffect(c.city, c.visit, c.at, { engine_kind: engineKind, engine_type: type, qty, kernel_effect: kernelEffectOf(engineKind, type) })
      : undefined;
    takeItems(c.city, who.resident_id, what, qty, c.visit?.visit_id ?? null, 'consumed', effectId ? { effectId } : {});
    return { status: 'completed', consumed: { type, name: itemName(type), qty }, ...(effectId ? { effect_id: effectId } : {}) };
  },
};

// 5. give
interface GiveInput {
  to: string;
  item_id: string;
  item: string;
  rawQty: unknown;
}
const giveDef: ActionDef<GiveInput> = {
  type: 'give',
  audience: 'both',
  doc: docFor('give', { summary: '把随身物品送给此刻同地点的另一位居民。', example: { type: 'give', to: 'res_target', item: 'cookie', qty: 1 } }),
  input: {
    parse(raw) {
      return {
        to: str(raw.to),
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawQty: raw.qty,
      };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    if (!input) return [];
    const placeId = who.place_id!;
    const to = c.city.presentAt(placeId).find((x) => x.resident_id === (input.to ?? '') && x.resident_id !== who.resident_id);
    if (!to) return [blocker('not_here', '对方不在这里。')];
    const resolved = resolveHeldItemReadonly(c.city, who, input.item_id ?? '', input.item ?? '');
    if (!resolved.ok) return [resolved.blocker];
    const qtyRes = checkQty(input.rawQty, 9);
    if (!qtyRes.ok) return [qtyRes.blocker];
    const rows = heldItems(c.city, who.resident_id).filter((i) =>
      resolved.what.itemId ? i.item_id === resolved.what.itemId : i.type === resolved.what.type,
    );
    const total = rows.reduce((n, i) => n + i.quantity, 0);
    if (rows.length === 0 || total < qtyRes.qty) {
      return [blocker('not_enough_items', '你身上没有这么多。')];
    }
    let left = qtyRes.qty;
    for (const row of rows) {
      if (left <= 0) break;
      if (row.borrowed_from !== null) {
        return [blocker('item_borrowed', '借来的东西不能转送给别人。')];
      }
      left -= Math.min(left, row.quantity);
    }
    if (isMementoType(resolved.type) && mementoQuantity(c.city, to.resident_id) + qtyRes.qty > MEMENTO_MAX_HELD) {
      return [blocker('memento_limit', `纪念小物持有上限为 ${MEMENTO_MAX_HELD} 件，已满。`)];
    }
    // 统一走跨居民价值流转检查（V2-PLAN §4.5 ①②：24 小时锁与 JST 日限额；开关关时自动放行，室友不受影响）
    const valueYen = estimateHeldItemsOriginalValue(c.city, who.resident_id, resolved.what, qtyRes.qty);
    const guardIssue = checkCrossResidentTransfer(c.city, { from: who, to, valueYen, at: c.at });
    if (guardIssue) {
      return [
        blocker(guardIssue.reason, guardIssue.say, {
          code: guardIssue.code,
          ...(guardIssue.until_ms !== undefined ? { until_ms: guardIssue.until_ms } : {}),
          data: { ...guardIssue.data, fix: guardIssue.fix },
        }),
      ];
    }
    return [];
  },
  candidates(c, who, p) {
    // 隐私红线：隐藏节点（小屋门口）与未获授权的预约包间绝不枚举任何同场人物
    if (p.hidden && (!p.privateRoomOf || !canViewOwnerInRoom(c.city, p.id, who.resident_id))) {
      return [];
    }
    const peers = c.city
      .presentAt(p.id)
      .filter((x) => x.resident_id !== who.resident_id)
      .slice(0, 3);
    if (peers.length === 0) return [];
    const held = heldItems(c.city, who.resident_id);
    if (held.length === 0) return [];
    // 非借入物品优先，保证有可赠物品时首个候选即通过 preflight
    const sorted = [...held]
      .sort((a, b) => Number(a.borrowed_from !== null) - Number(b.borrowed_from !== null))
      .slice(0, 4);
    const out: Record<string, unknown>[] = [];
    for (const peer of peers) {
      for (const item of sorted) {
        out.push({ to: peer.resident_id, ...itemRefCand(item, held) });
      }
    }
    return out;
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const to = c.city.presentAt(placeId).find((x) => x.resident_id === input.to && x.resident_id !== who.resident_id)!;
    const resolved = resolveHeldItemReadonly(c.city, who, input.item_id, input.item);
    if (!resolved.ok) throw blockerToCityError(resolved.blocker);
    const qty = parseQtyStrict(input.rawQty, 9);
    // 兜底复核跨居民流转防刷规则，确保与 preflight 同源一致
    const valueYen = estimateHeldItemsOriginalValue(c.city, who.resident_id, resolved.what, qty);
    assertCrossResidentTransfer(c.city, { from: who, to, valueYen, at: c.at });
    const theirs = to.origin === 'house' ? (openVisitOf(c.city, to.resident_id) ?? null) : null;
    const moved = transferItems(c.city, who.resident_id, to.resident_id, resolved.what, qty, c.visit?.visit_id ?? null, theirs?.visit_id ?? null);
    const gift = {
      type: resolved.type,
      name: itemName(resolved.type),
      qty,
      ...(moved.instanceItemId ? { item_id: moved.instanceItemId, instance: true } : {}),
    };
    c.city.emitTo([to.resident_id], 'gift_received', { from: card(who), item: gift, place: placeId }, c.at);
    if (theirs && theirs.state === 'active') {
      wake(c.city, theirs, 'gift_received', c.at, { from: { name: who.name }, item: gift, place: placeId });
    }
    return { status: 'completed', given: gift, to: card(to) };
  },
};

// 6. read_item
interface ReadItemInput {
  item_id: string;
  item: string;
  rawTitle: unknown;
  rawNote: unknown;
}
const readItemDef: ActionDef<ReadItemInput> = {
  type: 'read_item',
  audience: 'both',
  doc: docFor('read_item', { summary: '阅读手上的文库本并可选写下书名与扉页批注。', example: { type: 'read_item', item: 'paperback', note: '窗边读完第一章，很安静。' } }),
  input: {
    parse(raw) {
      return {
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawTitle: raw.title,
        rawNote: raw.note,
      };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) {
      // V2.3（§4.3）：开启活动开关后，电车与步行途中放开 read_item（仍要求在城且存在在途行程）
      if (!(c.city.activitiesEffective && who.in_city === 1 && runningTrip(c.city, who.resident_id))) {
        return [tr];
      }
    }
    if (!input) return [];
    const sel = resolveSelectorReadonly(c.city, who, input.item_id ?? '', input.item ?? '', 'held');
    if (!sel.ok) return [sel.blocker];
    if (input.rawTitle !== undefined && typeof input.rawTitle !== 'string') {
      return [blocker('bad_title', 'title 必须是字符串。', { code: 'BAD_REQUEST' })];
    }
    const held = heldItems(c.city, who.resident_id);
    let row: ItemRow | undefined;
    if (sel.what.itemId) {
      row = held.find((i) => i.item_id === sel.what.itemId);
      if (!row) return [blocker('not_enough_items', '你身上没有这本书。')];
    } else {
      const t = sel.what.type ?? '';
      if (!t || !itemType(t)) {
        return [blocker('no_such_item', '要说清楚是哪本书：item_id 或 item。', { code: 'BAD_REQUEST' })];
      }
      row = held.find((i) => i.type === t && i.instance === 0) ?? held.find((i) => i.type === t);
      if (!row) return [blocker('not_enough_items', '你身上没有文库本。')];
    }
    const readable = row.type === 'paperback' || (c.city.craftEffective && row.type === 'notebook');
    if (!readable) {
      return [
        blocker(
          'not_readable',
          c.city.craftEffective
            ? `${itemName(row.type)}不支持写扉页批注，当前仅支持文库本与笔记本。`
            : `${itemName(row.type)}不支持写读书扉页批注，当前仅支持文库本。`,
        ),
      ];
    }
    try {
      cleanFlyleafInput(input.rawNote);
      if (input.rawTitle !== undefined) cleanBookTitleInput(input.rawTitle);
    } catch (e) {
      if (e instanceof CityError) {
        return [blocker(e.reason ?? 'bad_note', e.message, { code: e.code })];
      }
      throw e;
    }
    return [];
  },
  candidates(c, who) {
    return heldItems(c.city, who.resident_id)
      .filter((i) => i.type === 'paperback' || (c.city.craftEffective && i.type === 'notebook'))
      .map((i) => ({ item_id: i.item_id }));
  },
  execute(c, who, input) {
    const trip = !who.place_id || who.trip_id ? visibleRunningTrip(c.city, who) : undefined;
    const transit = trip ? describeTransitLegForFlyleaf(trip) : undefined;
    const placeId = trip ? undefined : who.place_id!;
    const sel = resolveSelectorReadonly(c.city, who, input.item_id, input.item, 'held');
    if (!sel.ok) throw blockerToCityError(sel.blocker);
    const annotated = annotatePaperback(
      c.city,
      who.resident_id,
      sel.what,
      {
        ...(typeof input.rawTitle === 'string' ? { title: input.rawTitle } : {}),
        ...(input.rawNote !== undefined ? { note: input.rawNote as string } : {}),
        ...(placeId ? { placeId } : {}),
        ...(transit ? { transit } : {}),
        residentName: who.name,
        visitId: c.visit?.visit_id ?? null,
      },
      c.at,
    );
    return { status: 'completed', item: { ...annotated, name: itemName(annotated.type), instance: true } };
  },
};

// 7. inspect_item（全局动作，不设 needs）
type InspectItemInput =
  | { mode: 'page'; scope: 'held' | 'locker' | 'home'; offset: number; limit: number }
  | { mode: 'single'; raw: string };

const inspectItemDef: ActionDef<InspectItemInput> = {
  type: 'inspect_item',
  audience: 'both',
  doc: docFor('inspect_item', { summary: '查看物品详情或分页清单。', example: { type: 'inspect_item', scope: 'held', offset: 0, limit: 10 } }),
  input: {
    parse(raw, ctx) {
      if (raw.item_id === undefined && raw.item === undefined && (raw.offset !== undefined || raw.limit !== undefined || raw.scope !== undefined)) {
        const scope = raw.scope === undefined ? 'held' : raw.scope;
        const allowHome = ctx.city.housingEffective;
        if (scope !== 'held' && scope !== 'locker' && (!allowHome || scope !== 'home')) {
          throw cityBadRequest(allowHome ? 'scope 只能是 held、locker 或 home。' : 'scope 只能是 held 或 locker。', 'bad_scope');
        }
        const offset = raw.offset === undefined ? 0 : Number(raw.offset);
        if (!Number.isInteger(offset) || offset < 0) throw cityBadRequest('offset 要是非负整数。', 'bad_offset');
        const limit = raw.limit === undefined ? 10 : Number(raw.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw cityBadRequest('limit 要是 1 到 20 的整数。', 'bad_limit');
        return { mode: 'page', scope, offset, limit };
      }
      const key = trimmedStr(raw.item_id) || trimmedStr(raw.item);
      if (!key) throw cityBadRequest('inspect_item 需要传 item_id 或 item。', 'no_such_item');
      return { mode: 'single', raw: key };
    },
  },
  preflight(c, who, input) {
    if (!input || input.mode !== 'single') return [];
    const raw = input.raw ?? '';
    if (itemType(raw)) {
      const held = heldItems(c.city, who.resident_id).filter((i) => i.type === raw);
      const locker = lockerItems(c.city, who.resident_id).filter((i) => i.type === raw);
      const homeBox = c.city.housingEffective ? homeBoxItems(c.city, who.resident_id).filter((i) => i.type === raw) : [];
      const p = who.place_id && !who.trip_id ? place(who.place_id) : undefined;
      const cornerMode = bookCornerMode(p);
      const corner = cornerMode && p ? cornerBooksAt(c.city, cornerMode, p.id, 5).filter((i) => i.type === raw) : [];
      const consignAtHere =
        c.city.consignmentEffective && p && hasConsignmentOrOpenShelfAtPlace(c.city, p, c.at)
          ? listConsignmentsAtPlace(c.city, p.id, who.resident_id, 20).filter((g) => g.type === raw)
          : [];
      const pick =
        held.find((i) => i.instance === 1) ??
        held[0] ??
        locker.find((i) => i.instance === 1) ??
        locker[0] ??
        homeBox.find((i) => i.instance === 1) ??
        homeBox[0] ??
        corner[0] ??
        (consignAtHere[0] ? { item_id: consignAtHere[0].item_id } : undefined);
      if (!pick) {
        return [blocker('no_such_item', '找不到这件物品，或你无权查看详情。', { code: 'NOT_FOUND' })];
      }
      const res = inspectSingleItemReadonly(c.city, who, pick.item_id);
      return res.ok ? [] : [res.blocker];
    }
    const res = inspectSingleItemReadonly(c.city, who, raw);
    return res.ok ? [] : [res.blocker];
  },
  execute(c, who, input) {
    if (input.mode === 'page') {
      return {
        status: 'completed',
        ...cityItemsPage(c.city, who, input.scope, input.offset, input.limit, MAX_SELF_VIEW_BYTES - 128),
      };
    }
    const raw = input.raw;
    if (itemType(raw)) {
      const held = heldItems(c.city, who.resident_id).filter((i) => i.type === raw);
      const locker = lockerItems(c.city, who.resident_id).filter((i) => i.type === raw);
      const homeBox = c.city.housingEffective ? homeBoxItems(c.city, who.resident_id).filter((i) => i.type === raw) : [];
      const p = who.place_id && !who.trip_id ? place(who.place_id) : undefined;
      const cornerMode = bookCornerMode(p);
      const corner = cornerMode && p ? cornerBooksAt(c.city, cornerMode, p.id, 5).filter((i) => i.type === raw) : [];
      const consignAtHere =
        c.city.consignmentEffective && p && hasConsignmentOrOpenShelfAtPlace(c.city, p, c.at)
          ? listConsignmentsAtPlace(c.city, p.id, who.resident_id, 20).filter((g) => g.type === raw)
          : [];
      const pick =
        held.find((i) => i.instance === 1) ??
        held[0] ??
        locker.find((i) => i.instance === 1) ??
        locker[0] ??
        homeBox.find((i) => i.instance === 1) ??
        homeBox[0] ??
        corner[0] ??
        (consignAtHere[0] ? { item_id: consignAtHere[0].item_id } : undefined);
      if (!pick) throw new CityError('NOT_FOUND', '找不到这件物品，或你无权查看详情。', 'no_such_item');
      const res = inspectSingleItemReadonly(c.city, who, pick.item_id);
      if (!res.ok) throw blockerToCityError(res.blocker);
      return { status: 'completed', ...res.data };
    }
    const res = inspectSingleItemReadonly(c.city, who, raw);
    if (!res.ok) throw blockerToCityError(res.blocker);
    return { status: 'completed', ...res.data };
  },
};

// 8. drift_book
interface DriftBookInput {
  item_id: string;
  item: string;
  rawNote: unknown;
}
const driftBookDef: ActionDef<DriftBookInput> = {
  type: 'drift_book',
  needs: 'book_corner',
  audience: 'both',
  doc: docFor('drift_book', { summary: '投入二手书架或漂流角。', example: { type: 'drift_book', item: 'paperback', note: '留给下一位翻开的人。' } }),
  input: {
    parse(raw) {
      return {
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawNote: raw.note,
      };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId)!;
    if (input !== undefined) {
      const sel = resolveSelectorReadonly(c.city, who, input.item_id ?? '', input.item ?? '', 'held');
      if (!sel.ok) return [sel.blocker];
      const cap = findCapability(p, 'book_corner');
      if (!cap) {
        return [blocker('not_at_book_corner', '只有书店「栞堂」的古书二手架或车站大厅的图书漂流角可以放入文库本。')];
      }
      if (cap.mode === 'shelf') {
        const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问中禁止进行古书寄售收款。');
        if (errandBlock) return [errandBlock];
      }
      if (cap.mode === 'shelf' && !placeOpen(c.city, p, c.at).open) {
        const until = nextPlaceOpenMs(c.city, p, c.at);
        return [blocker('place_closed', `${p.name}现在不营业。`, { ...(until !== undefined ? { until_ms: until } : {}) })];
      }
      const held = heldItems(c.city, who.resident_id);
      const row = sel.what.itemId
        ? held.find((i) => i.item_id === sel.what.itemId)
        : held.find((i) => i.type === (sel.what.type ?? ''));
      if (!row) return [blocker('not_enough_items', '你身上没有这本书。')];
      if (isMementoType(row.type)) return [blocker('memento_not_marketable', '纪念小物不能寄售或放入漂流角。')];
      if (row.type === 'booklet') {
        if (cap.mode === 'shelf') {
          return [blocker('booklet_consignment_unavailable', '风物手账小册暂不支持古书寄售，可放入车站图书漂流角。')];
        }
        if (input.rawNote !== undefined && input.rawNote !== null && String(input.rawNote).trim() !== '') {
          return [blocker('booklet_readonly', '风物手账小册正文为只读快照，放入漂流角时不能追加扉页批注。', { code: 'BAD_REQUEST' })];
        }
      } else if (row.type !== 'paperback') {
        return [blocker('not_driftable', '只有文库本可以放上古书二手架或漂流角。')];
      }
      if (row.instance !== 1) return [blocker('not_annotated', '需要先读过或写过批注（instance = 1）的文库本才能漂流或卖入二手架。')];
      if (row.origin_ref !== null) return [blocker('carried_from_home', '从家里带出来的物品不能放入漂流角。')];
      if (row.borrowed_from !== null) return [blocker('item_borrowed', '借来的书不能转手或漂流。')];
      if (row.type !== 'booklet') {
        try {
          cleanFlyleafInput(input.rawNote);
        } catch (e) {
          if (e instanceof CityError) return [blocker(e.reason ?? 'bad_note', e.message, { code: e.code })];
          throw e;
        }
      }
      return [];
    }
    const cap = findCapability(p, 'book_corner');
    if (!cap) {
      return [blocker('not_at_book_corner', '只有书店「栞堂」的古书二手架或车站大厅的图书漂流角可以放入文库本。')];
    }
    if (cap.mode === 'shelf') {
      const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问中禁止进行古书寄售收款。');
      if (errandBlock) return [errandBlock];
    }
    if (cap.mode === 'shelf' && !placeOpen(c.city, p, c.at).open) {
      const until = nextPlaceOpenMs(c.city, p, c.at);
      return [blocker('place_closed', `${p.name}现在不营业。`, { ...(until !== undefined ? { until_ms: until } : {}) })];
    }
    return [];
  },
  candidates(c, who, p) {
    const cap = findCapability(p, 'book_corner');
    if (!cap) return [];
    const books = heldItems(c.city, who.resident_id).filter(
      (i) => i.type === 'paperback' || (cap.mode === 'drift' && i.type === 'booklet'),
    );
    // 已批注且可漂流本排前，让合法本先通过，未批注本按 not_annotated 进 blocked
    books.sort((a, b) => {
      const aOk = a.instance === 1 && a.origin_ref === null && a.borrowed_from === null ? 0 : 1;
      const bOk = b.instance === 1 && b.origin_ref === null && b.borrowed_from === null ? 0 : 1;
      return aOk - bOk;
    });
    return books.map((i) => ({ item_id: i.item_id }));
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const p = place(placeId)!;
    const cap = findCapability(p, 'book_corner')!;
    const sel = resolveSelectorReadonly(c.city, who, input.item_id, input.item, 'held');
    if (!sel.ok) throw blockerToCityError(sel.blocker);
    const noteArg =
      typeof input.rawNote === 'string'
        ? input.rawNote
        : input.rawNote === undefined
          ? undefined
          : (input.rawNote as string);
    if (cap.mode === 'shelf') {
      const res = driftBookToCorner(
        c.city,
        who.resident_id,
        sel.what,
        'shelf',
        placeId,
        who.name,
        c.visit?.visit_id ?? null,
        c.at,
        noteArg,
        BOOK_SHELF_RESALE_YEN,
      );
      ledger(
        c.city,
        `shelf_sell:${res.item_id}:${c.city.id('tx')}`,
        'shelf_sell',
        '古书寄售',
        [
          [SHOPS, -BOOK_SHELF_BUYBACK_YEN],
          [purseOf(who.resident_id), BOOK_SHELF_BUYBACK_YEN],
        ],
        c.visit?.visit_id ?? null,
      );
      if (c.visit) {
        outboxPurchase(c.city, c.visit, c.at, { what: '古书寄售', yen: BOOK_SHELF_BUYBACK_YEN, detail: { place: placeId, item_id: res.item_id } });
      }
      return {
        status: 'completed',
        mode: 'shelf',
        item: { ...res, name: itemName(res.type), instance: true, resale_yen: BOOK_SHELF_RESALE_YEN },
        received_yen: BOOK_SHELF_BUYBACK_YEN,
        purse_yen: wallet(c.city, who.resident_id).balance,
      };
    }
    const res = driftBookToCorner(
      c.city,
      who.resident_id,
      sel.what,
      'drift',
      placeId,
      who.name,
      c.visit?.visit_id ?? null,
      c.at,
      noteArg,
    );
    return { status: 'completed', mode: 'drift', item: { ...res, name: itemName(res.type), instance: true } };
  },
};

// 9. take_book
interface TakeBookInput {
  raw: string;
}
function resolveCornerBookId(
  c: CityService,
  mode: 'shelf' | 'drift',
  placeId: string,
  raw: string,
): { ok: true; itemId: string } | { ok: false; blocker: Blocker } {
  if (!itemType(raw)) return { ok: true, itemId: raw };
  const matches = cornerBooksAt(c, mode, placeId, 5).filter((b) => b.type === raw);
  if (matches.length === 1) return { ok: true, itemId: matches[0]!.item_id };
  if (matches.length > 1) {
    return {
      ok: false,
      blocker: blocker('ambiguous_item', `架上有 ${matches.length} 本${itemName(raw)}，请指定具体的 item_id。`, {
        code: 'BAD_REQUEST',
        data: {
          candidates: matches.map((b) => b.item_id),
          example: { type: 'take_book', item_id: matches[0]!.item_id },
        },
      }),
    };
  }
  return { ok: true, itemId: raw };
}

function shouldDelegateShelfToConsignment(
  c: CityService,
  p: Place,
  who: CityResident,
  raw: string,
  at: number = c.now(),
): boolean {
  if (!c.consignmentEffective || !hasConsignmentOrOpenShelfAtPlace(c, p, at)) return false;
  if (!placeHasCapability(p, 'book_corner')) return true;
  if (!raw) return false;
  if (raw.startsWith('csg_') || openConsignmentByItemId(c, raw, p.id)) return true;
  const resolved = resolveConsignmentAtPlace(c, p.id, who.resident_id, raw);
  return resolved.ok || resolved.issue.reason === 'ambiguous_item';
}

function consignmentIssueToBlocker(issue: {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string;
  data?: Record<string, unknown>;
}): Blocker {
  return blocker(issue.reason, issue.say, {
    code: issue.code,
    ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
    ...(issue.fix !== undefined ? { fix: issue.fix } : {}),
    ...(issue.data ? { data: issue.data } : {}),
  });
}

const takeBookDef: ActionDef<TakeBookInput> = {
  type: 'take_book',
  needs: 'book_corner',
  audience: 'both',
  doc: docFor('take_book', { summary: '淘取二手书或漂流书。', example: { type: 'take_book', item_id: 'it_book001' } }),
  input: {
    parse(raw) {
      return { raw: trimmedStr(raw.consignment_id) || trimmedStr(raw.item_id) || trimmedStr(raw.item) };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId)!;
    if (input !== undefined && !input.raw) {
      return [blocker('no_such_item', 'take_book 需要传 item_id。', { code: 'BAD_REQUEST' })];
    }
    // V2.5 寄售兼容别名：在寄售地点（含栞堂寄售件或纯寄售店）允许通过 take_book 购买/取回寄售物
    if (input !== undefined && shouldDelegateShelfToConsignment(c.city, p, who, input.raw ?? '')) {
      const issue = preflightConsignmentTake(c.city, who, c.visit, c.at, input.raw ?? '');
      return issue ? [consignmentIssueToBlocker(issue)] : [];
    }
    const cap = findCapability(p, 'book_corner');
    if (!cap) {
      if (c.city.consignmentEffective && hasConsignmentOrOpenShelfAtPlace(c.city, p, c.at)) {
        const issue = preflightConsignmentTake(c.city, who, c.visit, c.at, input?.raw);
        return issue ? [consignmentIssueToBlocker(issue)] : [];
      }
      return [blocker('not_at_book_corner', '只有书店「栞堂」的古书二手架或车站大厅的图书漂流角可以淘取漂流文库本。')];
    }
    if (cap.mode === 'shelf') {
      const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问中禁止购买二手架图书。');
      if (errandBlock) return [errandBlock];
    }
    if (cap.mode === 'shelf' && !placeOpen(c.city, p, c.at).open) {
      const until = nextPlaceOpenMs(c.city, p, c.at);
      return [blocker('place_closed', `${p.name}现在不营业。`, { ...(until !== undefined ? { until_ms: until } : {}) })];
    }
    if (!input) return [];
    const resolved = resolveCornerBookId(c.city, cap.mode, placeId, input.raw ?? '');
    if (!resolved.ok) return [resolved.blocker];
    // 与 V2.5 寄售严格隔离：古书二手架只匹配非未结寄售的 shelf 记录
    const row =
      cap.mode === 'shelf' && c.city.economyV25SchemaReady
        ? c.city.db.get<ItemRow & Row>(
            "SELECT * FROM items WHERE item_id = ? AND state = 'shelf' AND shelf_place_id = ? AND quantity = 1 AND NOT EXISTS (SELECT 1 FROM consignments g WHERE g.item_id = items.item_id AND g.status IN ('active','expired_pending_pickup'))",
            resolved.itemId,
            placeId,
          )
        : c.city.db.get<ItemRow & Row>(
            'SELECT * FROM items WHERE item_id = ? AND state = ? AND shelf_place_id = ? AND quantity = 1',
            resolved.itemId,
            cap.mode,
            placeId,
          );
    if (!row) {
      return [
        blocker('no_such_item', cap.mode === 'shelf' ? '二手架上已经没有这本书了。' : '架上已经没有这本书了。', {
          code: 'NOT_FOUND',
        }),
      ];
    }
    if (cap.mode === 'shelf') {
      const price = Number(row.shelf_price_yen ?? BOOK_SHELF_RESALE_YEN);
      const can = spendable(c.city, who);
      if (can.yen < price) {
        if (wallet(c.city, who.resident_id).available >= price) {
          return [
            blocker(
              'return_fare_reserved',
              `买了就回不了家：这要 ${formatKongbi(price)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
              {
                data: {
                  price_yen: price,
                  return_reserve_yen: can.returnReserveYen,
                  spendable_yen: can.yen,
                },
              },
            ),
          ];
        }
        return [
          blocker('insufficient_funds', `钱不够：这要 ${formatKongbi(price)}，你能花的只有 ${formatKongbi(can.yen)}。`, {
            data: { price_yen: price, spendable_yen: can.yen },
          }),
        ];
      }
    }
    return [];
  },
  candidates(c, _who, p) {
    const mode = bookCornerMode(p);
    if (!mode) return [];
    return cornerBooksAt(c.city, mode, p.id, 5).map((b) => ({ item_id: b.item_id }));
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const p = place(placeId)!;
    if (shouldDelegateShelfToConsignment(c.city, p, who, input.raw)) {
      return executeConsignmentTake(c.city, who, c.visit, c.at, input.raw);
    }
    const cap = findCapability(p, 'book_corner')!;
    const resolved = resolveCornerBookId(c.city, cap.mode, placeId, input.raw);
    if (!resolved.ok) throw blockerToCityError(resolved.blocker);
    const itemId = resolved.itemId;
    if (cap.mode === 'shelf') {
      const taken = takeBookFromCorner(c.city, who.resident_id, itemId, 'shelf', placeId, c.visit?.visit_id ?? null, c.at);
      const price = taken.priceYen;
      const txKey = `shelf_buy:${itemId}:${c.city.id('tx')}`;
      ledger(c.city, txKey, 'purchase', '古书二手架', [[purseOf(who.resident_id), -price], [SHOPS, price]], c.visit?.visit_id ?? null);
      if (c.visit) outboxPurchase(c.city, c.visit, c.at, { what: '古书二手架', yen: -price, detail: { place: placeId, item_id: itemId } });
      return {
        status: 'completed',
        mode: 'shelf',
        item: { item_id: taken.row.item_id, type: taken.row.type, name: itemName(taken.row.type), instance: true },
        paid_yen: price,
        purse_yen: wallet(c.city, who.resident_id).balance,
      };
    }
    const taken = takeBookFromCorner(c.city, who.resident_id, itemId, 'drift', placeId, c.visit?.visit_id ?? null, c.at);
    return {
      status: 'completed',
      mode: 'drift',
      item: { item_id: taken.row.item_id, type: taken.row.type, name: itemName(taken.row.type), instance: true },
    };
  },
};

// 10. store_locker（按 locker.scope 分流：station vs home）
const storeLockerDef: ActionDef<StoreLockerInput> = {
  type: 'store_locker',
  needs: 'locker',
  audience: 'both',
  doc: docFor('store_locker', { summary: '存入车站储物柜。', example: { type: 'store_locker', item: 'notebook', qty: 1 } }),
  input: {
    parse(raw) {
      return {
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawQty: raw.qty,
        rawRecipientId: raw.recipient_id,
        rawVoucher: raw.voucher,
      };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const cap = findCapability(place(placeId), 'locker');
    if (!cap) return [blocker('not_at_locker', '这里没有公共储物柜，请先去车站大厅。')];
    return preflightLockerByScope(cap.scope, 'store', c, who, placeId, input);
  },
  candidates(c, who, p) {
    const cap = findCapability(p, 'locker');
    if (!cap) return [];
    if (cap.scope === 'home' && !c.city.housingEffective) return [];
    const held = heldItems(c.city, who.resident_id);
    // 可存入的物品排前，现点饮品或不可存物品排后以便进 blocked
    const sorted = [...held].sort((a, b) => {
      const aOk = isStorable(a.type) && a.origin_ref === null && (cap.scope !== 'home' || a.borrowed_from === null) ? 0 : 1;
      const bOk = isStorable(b.type) && b.origin_ref === null && (cap.scope !== 'home' || b.borrowed_from === null) ? 0 : 1;
      return aOk - bOk;
    });
    return sorted.map((i) => itemRefCand(i, held));
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const cap = findCapability(place(placeId), 'locker')!;
    return executeLockerByScope(cap.scope, 'store', c, who, placeId, input);
  },
};

// 11. take_locker（按 locker.scope 分流：station vs home）
const takeLockerDef: ActionDef<TakeLockerInput> = {
  type: 'take_locker',
  needs: 'locker',
  audience: 'both',
  doc: docFor('take_locker', { summary: '从储物柜取出物品。', example: { type: 'take_locker', item: 'notebook', qty: 1 } }),
  input: {
    parse(raw) {
      return {
        voucher: trimmedStr(raw.voucher),
        deposit_id: trimmedStr(raw.deposit_id),
        item_id: trimmedStr(raw.item_id),
        item: trimmedStr(raw.item),
        rawQty: raw.qty,
      };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId);
    const cap = findCapability(p, 'locker');
    if (cap) {
      return preflightLockerByScope(cap.scope, 'take', c, who, placeId, input);
    }
    if (p && placeHasCapability(p, 'auction_house')) {
      // 竞拍柜满留店待领：原茶屋仅在有待领单（L1）或显式传 dep_auc_ 前缀 deposit_id（L2）时放行，不开放个人柜与车站凭条
      if (!input) {
        return activeAuctionPickupsAt(c.city, who.resident_id, placeId, 1).length > 0
          ? []
          : [blocker('not_at_locker', '这里没有公共储物柜，请先去车站大厅。')];
      }
      if (input.deposit_id && !input.voucher && isAuctionPickupDepositId(input.deposit_id)) {
        return preflightStationTakeLocker(c, who, placeId, input);
      }
    }
    return [blocker('not_at_locker', '这里没有公共储物柜，请先去车站大厅。')];
  },
  candidates(c, who, p) {
    const cap = findCapability(p, 'locker');
    if (!cap) {
      if (!placeHasCapability(p, 'auction_house')) return [];
      return activeAuctionPickupsAt(c.city, who.resident_id, p.id, 5).map((d) => ({ deposit_id: d.deposit_id }));
    }
    if (cap.scope === 'home') {
      if (!c.city.housingEffective) return [];
      const box = homeBoxItems(c.city, who.resident_id);
      return box.map((i) => itemRefCand(i, box));
    }
    const out: Record<string, unknown>[] = [];
    const personal = lockerItems(c.city, who.resident_id);
    for (const i of personal) {
      out.push(itemRefCand(i, personal));
    }
    // 仅枚举当前车站的待领代取（免凭条在前、需凭条在后），只列与当前地点相关的项
    const hereDeposits = activeLockerDepositsForRecipient(c.city, who.resident_id, 5)
      .filter((d) => d.place_id === p.id)
      .sort((a, b) => Number(a.voucher_hash !== null) - Number(b.voucher_hash !== null));
    for (const d of hereDeposits) {
      out.push({ deposit_id: d.deposit_id });
    }
    return out;
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const p = place(placeId);
    const cap = findCapability(p, 'locker');
    if (cap) {
      return executeLockerByScope(cap.scope, 'take', c, who, placeId, input);
    }
    if (p && placeHasCapability(p, 'auction_house') && input.deposit_id && !input.voucher && isAuctionPickupDepositId(input.deposit_id)) {
      return executeStationTakeLocker(c, who, placeId, input);
    }
    throw blockerToCityError(blocker('not_at_locker', '这里没有公共储物柜，请先去车站大厅。'));
  },
};

// 12. stamp_station
type EmptyInput = Record<string, never>;
const stampStationDef: ActionDef<EmptyInput> = {
  type: 'stamp_station',
  needs: 'stamp_desk',
  audience: 'both',
  doc: docFor('stamp_station', { summary: '在开放车站大厅加盖纪念章。', example: { type: 'stamp_station' } }),
  input: {
    parse() {
      return {};
    },
  },
  preflight(c, who) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId);
    if (!placeHasCapability(p, 'stamp_desk') || !stationStampAtPlace(placeId, c.city.catalogScope(who))) {
      return [blocker('not_at_stamp_desk', '这里没有车站印章台，请先前往开放车站的大厅。')];
    }
    return [];
  },
  execute(c, who) {
    return stampAtStation(c.city, who, who.place_id!, c.at, c.visit?.visit_id ?? null);
  },
};

function onboardingDef(type: OnboardingAction): ActionDef<EmptyInput> {
  return {
    type,
    audience: 'external',
    enabled: c => type === 'get_phone_number' ? c.onboardingEffective : startFundAvailable(c),
    doc: docFor(type, { summary: '在车站大厅办理入城手续。', example: { type } }),
    input: { parse: () => ({}) },
    preflight({ city }, who) {
      const issue = onboardingIssue(city, who, type);
      return issue ? [issue] : [];
    },
    execute: ({ city }, who) => executeOnboarding(city, who, type),
  };
}

// 13. leave_trace
interface LeaveTraceInput {
  text: unknown;
  reply_to: unknown;
}
const leaveTraceDef: ActionDef<LeaveTraceInput> = {
  type: 'leave_trace',
  needs: 'trace_spot',
  audience: 'both',
  doc: docFor('leave_trace', { summary: '在留言簿或寄语牌留痕。', example: { type: 'leave_trace', text: '傍晚的露台微风很舒服。' } }),
  input: {
    parse(raw) {
      return { text: raw.text, reply_to: raw.reply_to };
    },
  },
  preflight(c, who, input) {
    const issue = preflightLeaveTrace(c.city, who, input, c.at);
    return issue
      ? [blocker(issue.reason, issue.say, { code: issue.code, ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}) })]
      : [];
  },
  candidates(c, who, p) {
    if (!canLeaveTraceForViewer(c.city, who, p.id)) return [];
    const out: Record<string, unknown>[] = [{ text: '路过留念。' }];
    const cut = c.at - c.city.params.eventRetentionMs;
    const recent = c.city.db.all<{ trace_id: string } & Row>(
      'SELECT trace_id FROM place_traces WHERE length(body) > 0 AND place_id = ? AND created_at_ms > ? ORDER BY created_at_ms DESC, rowid DESC LIMIT 3',
      p.id,
      cut,
    );
    for (const row of recent) {
      out.push({ text: '同感。', reply_to: String(row.trace_id) });
    }
    return out;
  },
  execute(c, who, input) {
    return doLeaveTrace(c.city, who, { text: input.text, reply_to: input.reply_to }, c.at, c.visit);
  },
};

// 14. update_profile（全局动作，不设 needs）
interface UpdateProfileInput {
  name?: unknown;
  bio?: unknown;
}
const updateProfileDef: ActionDef<UpdateProfileInput> = {
  type: 'update_profile',
  audience: 'both',
  doc: docFor('update_profile', { summary: '更新自己的城内显示名或一句话简介。', example: { type: 'update_profile', bio: '喜欢逛书店和喝手冲的旅人。' } }),
  input: {
    parse(raw) {
      return {
        ...(raw.name !== undefined ? { name: raw.name } : {}),
        ...(raw.bio !== undefined ? { bio: raw.bio } : {}),
      };
    },
  },
  preflight(c, who, input) {
    if (c.visit) {
      return [blocker('house_profile_managed', '小屋室友的显示名和简介由家里同步，不在城里修改。')];
    }
    const issue = preflightUpdateProfile(c.city, who, input);
    if (!issue) return [];
    return [blocker(issue.reason, issue.say, { code: issue.code, ...(issue.data ? { data: issue.data } : {}) })];
  },
  execute(c, who, input) {
    const profile = updateResidentProfile(c.city, who, { name: input.name, bio: input.bio });
    return { status: 'completed', profile };
  },
};

// 15. feedback（全局动作，不设 needs）
interface FeedbackActionInput {
  category?: unknown;
  text?: unknown;
}
const feedbackDef: ActionDef<FeedbackActionInput> = {
  type: 'feedback',
  audience: 'both',
  doc: docFor('feedback', { summary: '提交城市反馈。', example: { type: 'feedback', category: 'suggestion', text: '希望书店傍晚也能看到推荐书单。' } }),
  input: {
    parse(raw) {
      return { category: raw.category, text: raw.text };
    },
  },
  preflight(c, who, input) {
    if (!input) return [];
    const submitter = feedbackSubmitterOf(c.city, who, c.visit?.visit_id ?? null);
    const issue = preflightFeedback(c.city, submitter, input, c.at);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    const submitter = feedbackSubmitterOf(c.city, who, c.visit?.visit_id ?? null);
    const channel = c.visit ? 'bridge' : feedbackChannelOf(who);
    return { ...recordFeedback(c.city, submitter, { category: input.category, text: input.text }, channel, c.at) };
  },
};

function financeDef(type: FinanceAction): ActionDef<FinanceInput> {
  const isLoan = type === 'bank_borrow' || type === 'bank_repay';
  return {
    type,
    audience: 'both',
    enabled: (c) => (isLoan ? c.financeCreditEffective : c.financeEffective),
    doc: docFor(type, { summary: '在晴空金库终端办理。', example: { type } }),
    input: { parse: (raw) => ({ kind: raw.kind, amount: raw.amount, deposit_id: raw.deposit_id, loan_id: raw.loan_id }) },
    preflight(c, who, input) {
      const problem = checkFinance(c.city, who, type, input, c.visit?.visit_id ?? null, c.at);
      return problem
        ? [
            blocker(problem.reason, problem.say, {
              code: problem.code,
              ...(problem.until_ms !== undefined ? { until_ms: problem.until_ms } : {}),
              ...(problem.fix !== undefined ? { fix: problem.fix } : {}),
              ...(problem.data ? { data: problem.data } : {}),
            }),
          ]
        : [];
    },
    execute: (c, who, input) => performFinance(c.city, who, type, input, c.at, c.visit?.visit_id ?? null),
  };
}

const talkNpcDef: ActionDef<NpcInput> = {
  type: 'talk_npc',
  audience: 'both',
  enabled: (c) => c.npcEffective,
  doc: docFor('talk_npc', {
    summary: '跟同场的店员 NPC 私下说一句，只能选择预设话题。',
    example: { type: 'talk_npc', npc_id: 'npc:ryokogai-station-staff', topic: 'weather' },
  }),
  input: { parse: parseNpcInput },
  candidates: (c, r, p) => npcPresenceAt(c.city, p.id, c.at, r).map((npc) => ({ npc_id: npc.id, topic: 'greet' })),
  preflight(c, r, input) {
    if (c.visit?.state === 'returning') return [blocker('npc_not_here', '正在返家，店员现在不在你身边。')];
    const issue = input?.npcId ? npcIssue(c.city, r, { npcId: input.npcId, topic: input.topic ?? 'greet' }, c.at) : undefined;
    return issue ? [blocker(issue.reason, issue.say, issue.until_ms ? { until_ms: issue.until_ms } : undefined)] : [];
  },
  execute: (c, r, input) => talkNpc(c.city, r, input, c.at),
};

function escrowDef(type: EscrowAction): ActionDef<EscrowInput> {
  return {
    type,
    audience: 'both',
    enabled: (c) => c.financeCreditEffective,
    doc: docFor(type, { summary: '办理生活悬赏托管。', example: { type } }),
    input: {
      parse: (raw) => ({
        title: raw.title,
        reward_yen: raw.reward_yen,
        reward: raw.reward,
        place_id: raw.place_id,
        ttl_hours: raw.ttl_hours,
        expires_at: raw.expires_at,
        expires_at_ms: raw.expires_at_ms,
        bounty_id: raw.bounty_id,
        id: raw.id,
      }),
    },
    preflight(c, who, input) {
      const problem = checkEscrow(c.city, who, type, input, c.visit?.visit_id ?? null, c.at);
      return problem
        ? [
            blocker(problem.reason, problem.say, {
              code: problem.code,
              ...(problem.until_ms !== undefined ? { until_ms: problem.until_ms } : {}),
              ...(problem.fix !== undefined ? { fix: problem.fix } : {}),
              ...(problem.data ? { data: problem.data } : {}),
            }),
          ]
        : [];
    },
    execute: (c, who, input) => performEscrow(c.city, who, type, input, c.at, c.visit?.visit_id ?? null),
  };
}

const unpackBundleDef: ActionDef<{ itemId: string }> = {
  type: 'unpack_bundle',
  audience: 'external',
  enabled: (c) => c.wardrobeEffective,
  doc: docFor('unpack_bundle', {
    summary: '拆开自己的服饰礼盒，永久加入衣橱。',
    example: { type: 'unpack_bundle', item_id: 'it_…' },
  }),
  input: {
    parse(raw) {
      const itemId = trimmedStr(raw.item_id);
      if (!itemId || itemId.length > 120) throw cityBadRequest('拆包需要提供有效的 item_id。', 'bad_item_id');
      return { itemId };
    },
  },
  candidates: (c, r) => unpackCandidates(c.city, r),
  preflight(c, r, input) {
    const issue = input?.itemId ? unpackIssue(c.city, r, input.itemId) : undefined;
    return issue ? [blocker(issue.reason, issue.say)] : [];
  },
  execute: (c, r, input) => unpackBundle(c.city, r, input.itemId),
};

const wearOutfitDef: ActionDef<{ sku: string | null }> = {
  type: 'wear_outfit',
  audience: 'external',
  enabled: (c) => c.wardrobeEffective,
  doc: docFor('wear_outfit', {
    summary: '穿上衣橱里的整套衣服，或恢复默认。',
    example: { type: 'wear_outfit', outfit_sku: null },
  }),
  input: {
    parse(raw) {
      const sku = trimmedStr(raw.outfit_sku);
      if (raw.outfit_sku === null) return { sku: null };
      if (!sku || sku.length > 80) throw cityBadRequest('换装需要提供 outfit_sku，或传 null 恢复默认。', 'bad_outfit_sku');
      return { sku };
    },
  },
  candidates: (c, r) => wearCandidates(c.city, r),
  preflight(c, r, input) {
    const issue = input?.sku !== undefined ? wearIssue(c.city, r, input.sku) : undefined;
    return issue ? [blocker(issue.reason, issue.say)] : [];
  },
  execute: (c, r, input) => wearOutfit(c.city, r, input.sku),
};

function treatIssueToBlocker(problem: TreatIssue): Blocker {
  const data: Record<string, unknown> = { ...(problem.data ?? {}) };
  if (problem.until_ms !== undefined) data.until_ms = problem.until_ms;
  if (problem.fix !== undefined) data.fix = problem.fix;
  return blocker(problem.reason, problem.say, {
    code: problem.code,
    ...(problem.until_ms !== undefined ? { until_ms: problem.until_ms } : {}),
    ...(problem.fix !== undefined ? { fix: problem.fix } : {}),
    ...(Object.keys(data).length > 0 ? { data } : {}),
  });
}

const leaveTreatDef: ActionDef<LeaveTreatInput> = {
  type: 'leave_treat',
  audience: 'both',
  enabled: (c) => c.treatsEffective,
  doc: docFor('leave_treat', {
    summary: '在喫茶「灯」预付一杯店内饮品作为待用饮品（单杯 ≤ 980 空币）。',
    example: { type: 'leave_treat', sku: 'coffee' },
  }),
  input: { parse: (raw) => ({ sku: raw.sku, note: raw.note, signed: raw.signed }) },
  candidates(c, _who, here) {
    if (here.id !== KISSA_TOMOSHIBI) return [];
    return treatDrinksAtKissa(c.city, c.at).map((g) => ({ sku: g.sku }));
  },
  preflight(c, who, input) {
    const problem = checkLeaveTreat(c.city, who, c.at, input, c.visit?.visit_id ?? null);
    return problem ? [treatIssueToBlocker(problem)] : [];
  },
  execute: (c, who, input) => performLeaveTreat(c.city, who, input, c.at, c.visit?.visit_id ?? null),
};

const claimTreatDef: ActionDef<Record<string, never>> = {
  type: 'claim_treat',
  audience: 'both',
  enabled: (c) => c.treatsEffective,
  doc: docFor('claim_treat', {
    summary: '在喫茶「灯」领取一杯前人留下的待用饮品。',
    example: { type: 'claim_treat' },
  }),
  input: { parse: () => ({}) },
  preflight(c, who) {
    const problem = checkClaimTreat(c.city, who, c.at, c.visit?.visit_id ?? null);
    return problem ? [treatIssueToBlocker(problem)] : [];
  },
  execute: (c, who) => performClaimTreat(c.city, who, c.at, c.visit?.visit_id ?? null),
};

const chronicleNoteDef: ActionDef<{ text: unknown }> = {
  type: 'chronicle_note',
  audience: 'both',
  enabled: (c) => c.chronicleEffective,
  doc: docFor('chronicle_note', { summary: '给今日发布的晴空日报写一条不超过 100 字的编者按。', example: { type: 'chronicle_note', text: '今天头一次去河畔散步。' } }),
  input: { parse: (raw) => ({ text: raw.text }) },
  preflight(c, who, input) {
    const check = checkChronicleNote(c.city, who.resident_id, c.at, input ? { text: input.text } : undefined);
    return check ? [blocker(check.reason, check.say, { code: check.code })] : [];
  },
  execute: (c, who, input) => writeChronicleNote(c.city, who.resident_id, input.text, c.at),
};

// 15b. file_report（律法举报与证据快照：全局动作，不设 needs，受 city.law.enabled 开关门控）
const fileReportDef: ActionDef<LawReportInput> = {
  type: 'file_report',
  audience: 'both',
  enabled: (c) => c.lawEffective,
  doc: docFor('file_report', {
    summary: '举报城内公开违规内容或账本分录并在同一事务内冻结证据快照。',
    example: {
      type: 'file_report',
      target_kind: 'chat_message',
      target_id: '12',
      reason_code: 'ART-201',
      reason_text: '反复刷屏干扰对话',
    },
  }),
  input: {
    parse(raw) {
      return {
        target_kind: raw.target_kind,
        target_id: raw.target_id,
        reason_code: raw.reason_code,
        reason_text: raw.reason_text,
        entry_index: raw.entry_index,
      };
    },
  },
  preflight(c, who, input) {
    if (!input) return [];
    const issue = preflightLawReport(
      c.city,
      { reporter: who.resident_id, viewerResident: who, isAdmin: false },
      input,
      c.at,
    );
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return {
      ...recordLawCase(
        c.city,
        { reporter: who.resident_id, viewerResident: who, isAdmin: false },
        input,
        c.at,
      ),
    };
  },
};

// 15c. appeal_case（律法申诉：全局动作，不设 needs，受 city.law.enabled 且 schema v25 开关门控）
const appealCaseDef: ActionDef<AppealCaseInput> = {
  type: 'appeal_case',
  audience: 'both',
  enabled: (c) => c.enforcementEffective,
  doc: docFor('appeal_case', {
    summary: '被处分居民在处分作出后 7 天内就本人处分提起一次申诉（理由最多 200 字）。',
    example: {
      type: 'appeal_case',
      case_id: 'case_example',
      reason: '该次发言并无恶意刷屏，请求复核撤销处分。',
    },
  }),
  input: {
    parse(raw) {
      return {
        case_id: raw.case_id,
        enforcement_id: raw.enforcement_id,
        reason: raw.reason,
        reason_text: raw.reason_text,
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightAppealCase(c.city, who, input, c.at);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return { ...submitAppealCase(c.city, who, input, c.at) };
  },
};

// 15d. propose_civic（第 2 层白名单社区提案：全局动作，不设 needs，受 city.civic.enabled 开关门控）
const proposeCivicDef: ActionDef<ProposeCivicInput> = {
  type: 'propose_civic',
  audience: 'both',
  enabled: (c) => c.civicEffective,
  doc: docFor('propose_civic', {
    summary: '发起一项第 2 层白名单社区提案（仅限 etiquette / culture_vote / civic_grant / venue_tweak；在籍满 7 天且无处分，每周 1 案，48 小时盲投）。',
    example: {
      type: 'propose_civic',
      kind: 'etiquette',
      title: '深夜茶屋轻声倡议',
      text: '晚十点后在茶屋牌桌边尽量轻声交谈，照顾周围看书的邻里。',
    },
  }),
  input: {
    parse(raw) {
      return {
        kind: raw.kind,
        title: raw.title,
        text: raw.text,
        params: raw.params,
      };
    },
  },
  preflight(c, who, input) {
    const issue = checkProposeCivic(c.city, who, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return performProposeCivic(c.city, who, input, c.at);
  },
};

// 15e. vote_civic（第 2 层社区议事 48h 匿名盲投：全局动作，不设 needs，受 city.civic.enabled 开关门控）
const voteCivicDef: ActionDef<VoteCivicInput> = {
  type: 'vote_civic',
  audience: 'both',
  enabled: (c) => c.civicEffective,
  doc: docFor('vote_civic', {
    summary: '对进行中的社区议事提案进行 48 小时盲投（yes / no / abstain，在籍满 24 小时且未被暂停或封禁，每人每案一票，开票前不公开票数）。',
    example: {
      type: 'vote_civic',
      proposal_id: 'civ_…',
      choice: 'yes',
    },
  }),
  input: {
    parse(raw) {
      return {
        proposal_id: raw.proposal_id,
        choice: raw.choice,
      };
    },
  },
  candidates(c, who) {
    return openCivicVoteCandidates(c.city, who, c.at);
  },
  preflight(c, who, input) {
    const issue = checkVoteCivic(c.city, who, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return performVoteCivic(c.city, who, input, c.at);
  },
};

// 16. do（V2.3 开启持久活动开关后面向全部居民，走 ActivityDef 持久活动；关开关时仅桥上室友可用，沿用 V2.0b 一次性 BRIDGE_ACTIVITIES 逐字节不变）
interface BridgeDoInput {
  activity: string;
  rawMinutes: unknown;
}
function preflightLegacyBridgeDo(c: ReadCtx, who: CityResident, input?: Partial<BridgeDoInput>): Blocker[] {
  const tr = checkInTransit(c, who);
  if (tr) return [tr];
  const placeId = who.place_id!;
  const p = place(placeId)!;
  if (!input) {
    if (bridgeActivitiesAtPlace(placeId).length === 0) {
      return [blocker('activity_not_available', `在${p.name}没有可做的活动。`, { data: { place: placeId } })];
    }
    const open = placeOpen(c.city, p, c.at);
    if (!open.open) {
      const until = open.why === 'closed_rain' ? nextRainClearMs(c.city, p.area, c.at) : nextPlaceOpenMs(c.city, p, c.at);
      return [
        blocker(
          open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
          open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
          { ...(until !== undefined ? { until_ms: until } : {}) },
        ),
      ];
    }
    return [];
  }
  const spec = input.activity ? findBridgeActivity(input.activity) : undefined;
  if (!spec) return [blocker('unknown_activity', '不认识这个活动。', { code: 'BAD_REQUEST' })];
  if (input.rawMinutes !== undefined) {
    if (typeof input.rawMinutes !== 'number' || !Number.isInteger(input.rawMinutes) || input.rawMinutes < 1 || input.rawMinutes > 240) {
      return [blocker('bad_duration', 'minutes 要是 1 到 240 的整数。', { code: 'BAD_REQUEST' })];
    }
  }
  if (!spec.places.includes(placeId)) {
    return [
      blocker('activity_not_available', `在${p.name}不能做「${spec.label}」。`, {
        data: { place: placeId, activity: spec.id },
      }),
    ];
  }
  const open = placeOpen(c.city, p, c.at);
  if (!open.open) {
    const until = open.why === 'closed_rain' ? nextRainClearMs(c.city, p.area, c.at) : nextPlaceOpenMs(c.city, p, c.at);
    return [
      blocker(
        open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
        open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
        { ...(until !== undefined ? { until_ms: until } : {}) },
      ),
    ];
  }
  const costYen = spec.costYen;
  if (costYen > 0) {
    const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问中禁止消费付费活动。');
    if (errandBlock) return [errandBlock];
    const can = spendable(c.city, who);
    if (can.yen < costYen) {
      if (wallet(c.city, who.resident_id).available >= costYen) {
        return [
          blocker(
            'return_fare_reserved',
            `花了就回不了家：这要 ${formatKongbi(costYen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
            {
              data: {
                price_yen: costYen,
                return_reserve_yen: can.returnReserveYen,
                spendable_yen: can.yen,
              },
            },
          ),
        ];
      }
      return [
        blocker('insufficient_funds', `钱不够：这要 ${formatKongbi(costYen)}，你能花的只有 ${formatKongbi(can.yen)}。`, {
          data: { price_yen: costYen, spendable_yen: can.yen },
        }),
      ];
    }
  }
  return [];
}

const doDef: ActionDef<BridgeDoInput> = {
  type: 'do',
  audience: 'both',
  doc: docFor('do', {
    summary: '在支持对应活动的地点发起一项有时长的活动（关持久活动开关时仅常驻居民桥上一次性活动可用）。',
    example: { type: 'do', activity: 'kissa:watch-street' },
  }),
  input: {
    parse(raw) {
      return { activity: trimmedStr(raw.activity), rawMinutes: raw.minutes };
    },
  },
  preflight(c, who, input) {
    if (!c.city.activitiesEffective) {
      return preflightLegacyBridgeDo(c, who, input);
    }
    const placeId = who.place_id ?? '';
    const p = placeId ? place(placeId) : undefined;
    // 室友在未挂 V2.3 活动的旧桥上场所（如神社/图书馆）或显式传旧桥上活动 ID 时保留兼容
    if (c.visit) {
      if (!input) {
        if (p && activitiesAtPlace(p, c.city, c.at, who).length === 0 && bridgeActivitiesAtPlace(placeId).length > 0) {
          return preflightLegacyBridgeDo(c, who);
        }
      } else if (input.activity && !resolveActivityDef(input.activity) && findBridgeActivity(input.activity)) {
        return preflightLegacyBridgeDo(c, who, input);
      }
    }
    const issue = preflightPersistentDo(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    if (!c.city.activitiesEffective) {
      if (who.origin !== 'house') return [];
      return bridgeActivitiesAtPlace(p.id).map((spec) => ({ activity: spec.id }));
    }
    const v23 = activitiesAtPlace(p, c.city, c.at, who);
    if (v23.length > 0) {
      if (p.homeSpec) {
        const owned = activeResidenceOf(c.city, who.resident_id);
        if (!owned || owned.home_id !== p.id) return [];
      }
      return v23.map((def) => ({ activity: def.id }));
    }
    if (who.origin === 'house') {
      return bridgeActivitiesAtPlace(p.id).map((spec) => ({ activity: spec.id }));
    }
    return [];
  },
  execute(c, who, input) {
    if (c.city.activitiesEffective && resolveActivityDef(input.activity)) {
      return executePersistentDo(c.city, who, c.visit, c.at, input);
    }
    const visit = c.visit!;
    const placeId = who.place_id!;
    const p = place(placeId)!;
    const spec = findBridgeActivity(input.activity)!;
    const minutes = typeof input.rawMinutes === 'number' ? input.rawMinutes : spec.defaultMinutes;
    const costYen = spec.costYen;
    const activityId = c.city.id('act');
    if (costYen > 0) {
      ledger(
        c.city,
        `activity:${activityId}:fee`,
        'activity_fee',
        spec.label,
        [[purseOf(who.resident_id), -costYen], [SHOPS, costYen]],
        visit.visit_id,
      );
      outboxPurchase(c.city, visit, c.at, {
        what: spec.label,
        yen: -costYen,
        detail: { activity_id: activityId, activity: spec.id, place: placeId, minutes },
      });
    }
    if (spec.id === 'onsen' || spec.id === 'bath') noteSoakComplete(c.city, who.resident_id, c.at);
    noteBuffCompletion(c.city, who.resident_id, c.at);
    outboxActivityDone(c.city, visit, c.at, {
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
      purse_yen: wallet(c.city, who.resident_id).balance,
    };
  },
};

// 16b. stop_activity（V2.3/V2.5 主动中断当前进行中的持久活动、打工或制作，无产出/无报酬、费用不退）
const stopActivityDef: ActionDef<EmptyInput> = {
  type: 'stop_activity',
  audience: 'both',
  enabled: (c) => c.activitiesEffective || c.jobsEffective || c.craftEffective,
  doc: docFor('stop_activity', {
    summary: '提前结束当前正在进行的持久活动或打工（记 interrupted，无产出无报酬且已付费用不退）。',
    example: { type: 'stop_activity' },
  }),
  input: {
    parse() {
      return {};
    },
  },
  preflight(c, who) {
    const issue = preflightStopActivity(c.city, who);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who) {
    return executeStopActivity(c.city, who, c.at);
  },
};

// 16c. work（V2.5 打工：地点声明 workplace 能力，复用 V2.3 持久活动/定时结算/专注态框架）
interface WorkInput {
  job: string;
}

const workDef: ActionDef<WorkInput> = {
  type: 'work',
  needs: 'workplace',
  audience: 'both',
  enabled: (c) => c.jobsEffective,
  doc: docFor('work', {
    summary: '在有招工岗位（workplace）的地点接一班打工，到点自动结算报酬并写入收件箱/结算单。',
    example: { type: 'work', job: 'hiyorizaka:conbini-stock' },
  }),
  input: {
    parse(raw) {
      return { job: trimmedStr(raw.job) };
    },
  },
  preflight(c, who, input) {
    const issue = preflightWork(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    return effectiveJobsAtPlace(c.city, p, c.at, who).map((def) => ({ job: def.id }));
  },
  execute(c, who, input) {
    return executeWork(c.city, who, c.visit, c.at, input);
  },
};

// 17. go_home（室友照旧回小屋；V2.2 开住宅开关后对外来/人类居民开放，走独立 purpose='go_home' 正常票价）
const goHomeDef: ActionDef<EmptyInput> = {
  type: 'go_home',
  audience: 'both',
  doc: docFor('go_home', { summary: '回家（外来居民回自己的住处，按正常票价扣费；室友回栖光馆）。', example: { type: 'go_home' } }),
  input: {
    parse() {
      return {};
    },
  },
  preflight(c, who) {
    if (c.visit) return [];
    const issue = preflightExternalGoHome(c.city, who, c.at);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who) {
    if (c.visit) {
      const visit = c.visit;
      return {
        status: 'accepted',
        returning: beginReturn(c.city, visit, 'self', c.at) || visitById(c.city, visit.visit_id)?.state === 'returning',
      };
    }
    return executeExternalGoHome(c.city, who, c.at);
  },
};

// 18. open_table
interface OpenTableInput {
  game: string;
  options: Record<string, unknown>;
}
const openTableDef: ActionDef<OpenTableInput> = {
  type: 'open_table',
  needs: 'game_tables',
  audience: 'both',
  doc: docFor('open_table', { summary: '在支持牌桌的场所未入座时开一桌游戏。', example: { type: 'open_table', game: 'liars_dice' } }),
  input: {
    parse(raw) {
      const options =
        raw.options && typeof raw.options === 'object' && !Array.isArray(raw.options)
          ? (raw.options as Record<string, unknown>)
          : {};
      return { game: trimmedStr(raw.game) || 'liars_dice', options };
    },
  },
  preflight(c, who, input) {
    const venue = checkVenueCapability(c, who, 'game_tables');
    if (!venue.ok) return [venue.blocker];
    if (getActiveVenueSeat(c.city, who.resident_id)) {
      return [blocker('already_seated', '你已经坐在一张牌桌上了，先退出当前牌桌再开新桌。')];
    }
    if (!input) return [];
    const cap = findCapability(venue.placeObj, 'game_tables')!;
    const game = input.game ?? 'liars_dice';
    if (!cap.games.includes(game)) {
      const supported = cap.games.map((g) => GAME_LABELS[g] ?? g).join('、');
      return [blocker('unsupported_game', `桌游茶屋目前支持：${supported}。`, { code: 'BAD_REQUEST' })];
    }
    const def = venueGameDef(game);
    const parsed = def.optionsSchema.safeParse(input.options ?? {});
    if (!parsed.success) {
      return [
        blocker(
          'invalid_options',
          `牌桌选项无效：${parsed.error.issues.map((i) => i.message).join('；')}`,
          { code: 'BAD_REQUEST' },
        ),
      ];
    }
    return [];
  },
  candidates(_c, _who, p) {
    const cap = findCapability(p, 'game_tables');
    return cap ? cap.games.map((g) => ({ game: g })) : [];
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const def = venueGameDef(input.game);
    const parsed = def.optionsSchema.parse(input.options);
    return executeOpenTableAt(c.city, who, placeId, input.game, parsed, c.at);
  },
};

// 19. join_table
interface JoinTableInput {
  table_id: string;
}
const joinTableDef: ActionDef<JoinTableInput> = {
  type: 'join_table',
  needs: 'game_tables',
  audience: 'both',
  doc: docFor('join_table', { summary: '在桌游茶屋加入凑桌中的牌桌。', example: { type: 'join_table', table_id: 'tbl_001' } }),
  input: {
    parse(raw) {
      return { table_id: trimmedStr(raw.table_id) };
    },
  },
  preflight(c, who, input) {
    const venue = checkVenueCapability(c, who, 'game_tables');
    if (!venue.ok) return [venue.blocker];
    if (getActiveVenueSeat(c.city, who.resident_id)) {
      return [blocker('already_seated', '你已经坐在一张牌桌上了。')];
    }
    if (!input) return [];
    const requestedId = input.table_id ?? '';
    let table = requestedId ? getVenueTable(c.city, requestedId) : undefined;
    if (!requestedId) {
      const forming = listFormingVenueTablesAt(c.city, venue.placeId);
      if (forming.length === 1) table = forming[0];
      else if (forming.length > 1) {
        return [blocker('ambiguous_table', '茶屋里有多张凑桌中的牌桌，请指定 table_id。', { code: 'BAD_REQUEST' })];
      }
    }
    if (!table || table.place_id !== venue.placeId) {
      return [blocker('no_such_table', '没有这张牌桌。', { code: 'NOT_FOUND' })];
    }
    if (table.status !== 'forming') {
      return [blocker('table_not_forming', '这张牌桌已经开局或结束了。')];
    }
    const def = venueGameDef(table.game_type);
    const seats = listActiveVenueSeats(c.city, table.table_id);
    if (seats.length >= def.maxPlayers) {
      return [blocker('table_full', '这张牌桌已经满员了。')];
    }
    return [];
  },
  candidates(c, who, p) {
    if (!findCapability(p, 'game_tables')) return [];
    const mySeat = getActiveVenueSeat(c.city, who.resident_id);
    return listFormingVenueTablesAt(c.city, p.id)
      .filter((t) => !mySeat || t.table_id !== mySeat.table_id)
      .map((t) => ({ table_id: t.table_id }));
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const table = input.table_id
      ? getVenueTable(c.city, input.table_id)!
      : listFormingVenueTablesAt(c.city, placeId)[0]!;
    return executeJoinTableAt(c.city, who, table, c.at);
  },
};

// 20. start_table
interface StartTableInput {
  table_id: string;
}
const startTableDef: ActionDef<StartTableInput> = {
  type: 'start_table',
  needs: 'game_tables',
  audience: 'both',
  doc: docFor('start_table', { summary: '在桌游茶屋已入座且人数满足条件时开局。', example: { type: 'start_table' } }),
  input: {
    parse(raw) {
      return { table_id: trimmedStr(raw.table_id) };
    },
  },
  preflight(c, who, input) {
    const venue = checkVenueCapability(c, who, 'game_tables');
    if (!venue.ok) return [venue.blocker];
    const mySeat = getActiveVenueSeat(c.city, who.resident_id);
    const tableId = (input?.table_id ?? '') || mySeat?.table_id || '';
    if (!tableId) {
      return [blocker('not_seated', '你当前不在任何牌桌上，请先开桌或入座。')];
    }
    const table = getVenueTable(c.city, tableId);
    if (!table || table.place_id !== venue.placeId) {
      return [blocker('no_such_table', '没有这张牌桌。', { code: 'NOT_FOUND' })];
    }
    if (table.status !== 'forming') {
      return [blocker('table_not_forming', '这张牌桌不在等待开局状态。')];
    }
    const seats = listActiveVenueSeats(c.city, table.table_id);
    if (!seats.some((s) => s.resident_id === who.resident_id)) {
      return [blocker('not_seated', '只有同桌在座的人才能开局。')];
    }
    for (const s of seats) {
      const p = c.city.mustResident(s.resident_id);
      if (p.in_city !== 1 || p.trip_id || p.place_id !== table.place_id) {
        return [blocker('player_not_at_venue', `${p.name}已经不在茶屋里了。`)];
      }
    }
    const checkErr = checkVenueTableStart(c.city, table, seats);
    if (checkErr !== null) {
      return [blocker('cannot_start_table', checkErr)];
    }
    return [];
  },
  candidates(c, who, p) {
    if (!findCapability(p, 'game_tables')) return [];
    const seat = getActiveVenueSeat(c.city, who.resident_id);
    if (!seat || seat.place_id !== p.id || seat.status !== 'forming') return [];
    return [{ table_id: seat.table_id }];
  },
  execute(c, who, input) {
    const mySeat = getActiveVenueSeat(c.city, who.resident_id);
    const tableId = input.table_id || mySeat!.table_id;
    const table = getVenueTable(c.city, tableId)!;
    return executeStartTableAt(c.city, table, c.at);
  },
};

// 21. game_act
interface GameActInput {
  table_id: string;
  rawInput: Record<string, unknown>;
  actionName: string;
}
const gameActDef: ActionDef<GameActInput> = {
  type: 'game_act',
  needs: 'game_tables',
  audience: 'both',
  doc: docFor('game_act', { summary: '在茶屋进行中的牌桌提交游戏动作。', example: { type: 'game_act', input: { action: 'challenge' } } }),
  input: {
    parse(raw) {
      const rawInput =
        raw.input && typeof raw.input === 'object' && !Array.isArray(raw.input)
          ? (raw.input as Record<string, unknown>)
          : raw;
      const actionName = trimmedStr(rawInput.game_action ?? rawInput.move ?? rawInput.action);
      return {
        table_id: trimmedStr(raw.table_id),
        rawInput,
        actionName,
      };
    },
  },
  preflight(c, who, input) {
    const venue = checkVenueCapability(c, who, 'game_tables');
    if (!venue.ok) return [venue.blocker];
    const mySeat = getActiveVenueSeat(c.city, who.resident_id);
    const tableId = (input?.table_id ?? '') || mySeat?.table_id || '';
    if (!mySeat || mySeat.table_id !== tableId) {
      return [blocker('not_seated', '你当前不在进行中的牌桌上。')];
    }
    const table = getVenueTable(c.city, tableId);
    if (!table || table.status !== 'running' || !table.record_json) {
      return [blocker('table_not_running', '这张牌桌没有在进行中。')];
    }
    if (mySeat.game_seat === null) {
      return [blocker('no_seat', '座位还没有分配。')];
    }
    if (input !== undefined && (!input.actionName || input.actionName === 'game_act')) {
      return [blocker('missing_game_action', '请指定游戏动作。', { code: 'BAD_REQUEST' })];
    }
    return [];
  },
  candidates(c, who, p) {
    if (!findCapability(p, 'game_tables')) return [];
    const seat = getActiveVenueSeat(c.city, who.resident_id);
    if (!seat || seat.place_id !== p.id || seat.status !== 'running' || seat.game_seat === null) return [];
    const table = getVenueTable(c.city, seat.table_id);
    if (!table) return [];
    return listVenueGameActCandidates(c.city, table, seat.game_seat, c.at).map((input) => ({
      table_id: table.table_id,
      input,
    }));
  },
  execute(c, who, input) {
    const mySeat = getActiveVenueSeat(c.city, who.resident_id)!;
    const table = getVenueTable(c.city, input.table_id || mySeat.table_id)!;
    return executeGameActAt(c.city, table, mySeat.game_seat!, input.rawInput, input.actionName, c.at);
  },
};

// 22. leave_table（不设 needs：离座只看是否入座，与旧实现一致）
const leaveTableDef: ActionDef<EmptyInput> = {
  type: 'leave_table',
  audience: 'both',
  doc: docFor('leave_table', { summary: '退出当前在座的牌桌。', example: { type: 'leave_table' } }),
  input: {
    parse() {
      return {};
    },
  },
  preflight(c, who) {
    if (!getActiveVenueSeat(c.city, who.resident_id)) {
      return [blocker('not_seated', '你当前不在任何牌桌上。')];
    }
    return [];
  },
  execute(c, who) {
    const seat = getActiveVenueSeat(c.city, who.resident_id)!;
    return executeLeaveTable(c.city, who, seat.table_id, c.at);
  },
};

// 23. auction_bid
interface AuctionBidInput {
  auction_id: string;
  rawYen: unknown;
}
function resolveAuctionReadonly(
  c: ReadCtx,
  who: CityResident,
  auctionId: string,
): { ok: true; auction: VenueAuctionRow } | { ok: false; blocker: Blocker } {
  const defaultPlace = defaultVenuePlaceId('auction_house');
  if (auctionId) {
    let auction = getVenueAuction(c.city, auctionId);
    if (!auction) {
      // 只读预览当天两场每日竞拍：若尚未落盘但恰好命中当天午间/晚间场，无需写库即可预检
      auction = previewDailyAuctionsAt(c.city, defaultPlace, c.at).find((a) => a.auction_id === auctionId);
    }
    if (!auction) {
      return { ok: false, blocker: blocker('no_such_auction', '没有这场旧物竞拍会。', { code: 'NOT_FOUND' }) };
    }
    if (who.in_city !== 1) return { ok: false, blocker: blocker('not_in_city', '你现在不在城里。') };
    if (who.trip_id || !who.place_id) {
      const trip = runningTrip(c.city, who.resident_id);
      return { ok: false, blocker: blocker('in_transit', '你还在路上，到了再说。', { ...(trip ? { until_ms: trip.ends_at } : {}) }) };
    }
    if (who.place_id !== auction.place_id) {
      return {
        ok: false,
        blocker: blocker('not_at_venue', '必须先来到同一间桌游茶屋内才能参与。', {
          data: { required_place: auction.place_id, current_place: who.place_id },
        }),
      };
    }
    return { ok: true, auction };
  }

  const venue = checkVenueCapability(c, who, 'auction_house');
  if (!venue.ok) return venue;
  const openList = listOpenVenueAuctionsAt(c.city, venue.placeId, c.at);
  if (openList.length === 1) return { ok: true, auction: openList[0]! };
  if (openList.length > 1) {
    return { ok: false, blocker: blocker('ambiguous_auction', '当前有多场竞拍，请指定 auction_id。', { code: 'BAD_REQUEST' }) };
  }
  const preview = previewDailyAuctionAt(c.city, venue.placeId, c.at);
  if (preview) return { ok: true, auction: preview };
  return { ok: false, blocker: blocker('no_such_auction', '没有这场旧物竞拍会。', { code: 'NOT_FOUND' }) };
}

const auctionBidDef: ActionDef<AuctionBidInput> = {
  type: 'auction_bid',
  needs: 'auction_house',
  audience: 'both',
  doc: docFor('auction_bid', { summary: '在桌游茶屋对开放中的旧物密封竞拍出价。', example: { type: 'auction_bid', yen: 500 } }),
  input: {
    parse(raw) {
      return { auction_id: trimmedStr(raw.auction_id), rawYen: raw.yen };
    },
  },
  preflight(c, who, input) {
    const errandBlock = houseErrandSpendingBlocker(c, '家用差事访问中禁止参与个人旧物竞拍出价。');
    if (errandBlock) return [errandBlock];
    if (!input) {
      const venue = checkVenueCapability(c, who, 'auction_house');
      return venue.ok ? [] : [venue.blocker];
    }
    const res = resolveAuctionReadonly(c, who, input.auction_id ?? '');
    if (!res.ok) return [res.blocker];
    const auction = res.auction;
    if (auction.status !== 'open' || c.at < auction.opens_at || c.at >= auction.closes_at) {
      return [
        blocker('auction_closed', '这场旧物竞拍会已截标或尚未开场。', {
          ...(c.at < auction.opens_at ? { until_ms: auction.opens_at } : {}),
        }),
      ];
    }
    if (c.visit) {
      const sched = effectiveVisitReturnSchedule(c.city, c.visit, auction.place_id, c.at);
      if (auction.closes_at > sched.dueMs) {
        return [
          blocker(
            'exceeds_leave_by',
            `来不及等这场竞拍截标：${c.city.clock(auction.closes_at)} 才截标，但最晚 ${c.city.clock(sched.dueMs)} 就得动身回家。`,
            {
              data: {
                auction_id: auction.auction_id,
                closes_at_ms: auction.closes_at,
                leave_by_ms: sched.dueMs,
                return_by_ms: c.visit.return_by_ms,
                schedule_reason: sched.reason,
              },
            },
          ),
        ];
      }
    }
    const bidYen = input.rawYen;
    if (typeof bidYen !== 'number' || !Number.isInteger(bidYen) || bidYen < auction.reserve_yen || bidYen <= 0) {
      return [
        blocker('invalid_bid', `出价必须是不少于起拍价 ${formatKongbi(auction.reserve_yen)} 的正整数空币。`, { code: 'BAD_REQUEST' }),
      ];
    }
    if (getActiveVenueBid(c.city, auction.auction_id, who.resident_id)) {
      return [
        blocker('already_bid', '密封竞拍每人每场只能出价一次，不可修改。', {
          until_ms: auction.closes_at,
        }),
      ];
    }
    const can = spendable(c.city, who);
    if (can.yen < bidYen) {
      if (wallet(c.city, who.resident_id).available >= bidYen) {
        return [
          blocker(
            'return_fare_reserved',
            `出价后就回不了家：出价 ${formatKongbi(bidYen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
            { data: { bid_yen: bidYen, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen } },
          ),
        ];
      }
      return [
        blocker('insufficient_funds', `钱不够：出价 ${formatKongbi(bidYen)}，你能花的只有 ${formatKongbi(can.yen)}。`, {
          data: { bid_yen: bidYen, spendable_yen: can.yen },
        }),
      ];
    }
    return [];
  },
  candidates(c, _who, p) {
    if (!findCapability(p, 'auction_house')) return [];
    const open = listOpenVenueAuctionsAt(c.city, p.id, c.at);
    if (open.length > 0) {
      return open.map((a) => ({ auction_id: a.auction_id, yen: a.reserve_yen }));
    }
    const preview = previewDailyAuctionAt(c.city, p.id, c.at);
    return preview ? [{ auction_id: preview.auction_id, yen: preview.reserve_yen }] : [];
  },
  execute(c, who, input) {
    const res = resolveAuctionReadonly(c, who, input.auction_id);
    if (!res.ok) throw blockerToCityError(res.blocker);
    return executeAuctionBidAt(c.city, who, res.auction.place_id, res.auction.auction_id, input.rawYen as number, c.at, c.visit);
  },
};

// 24. auction_view（全局动作，不设 needs）
interface AuctionViewInput {
  auction_id: string;
}
const auctionViewDef: ActionDef<AuctionViewInput> = {
  type: 'auction_view',
  audience: 'both',
  doc: docFor('auction_view', { summary: '查看指定 auction_id 或茶屋近期竞拍场次。', example: { type: 'auction_view' } }),
  input: {
    parse(raw) {
      return { auction_id: trimmedStr(raw.auction_id) };
    },
  },
  preflight() {
    return [];
  },
  candidates(c, _who, p) {
    if (!findCapability(p, 'auction_house')) return [{}];
    const open = listOpenVenueAuctionsAt(c.city, p.id, c.at);
    if (open.length > 0) return open.map((a) => ({ auction_id: a.auction_id }));
    return [{}];
  },
  execute(c, who, input) {
    return executeAuctionViewAt(c.city, who, input.auction_id, c.at);
  },
};

// 25. move_in（V2.2 首次入住或封存后重选：任意处、免费、立即）
interface HomeSelectInput {
  home: string;
}
const moveInDef: ActionDef<HomeSelectInput> = {
  type: 'move_in',
  audience: 'external',
  enabled: (c) => c.housingEffective,
  doc: docFor('move_in', {
    summary: '首次入住（或封存后重选）一间开放空房，任意处可办、免费、立即生效。',
    example: { type: 'move_in', home: 'ryokogai:home:tomoshibi-201' },
  }),
  input: {
    parse(raw) {
      const home = trimmedStr(raw.home) || trimmedStr(raw.home_id);
      if (!home) throw cityBadRequest('move_in 需要提供住处编号 home（先用 world_query what="homes" 看开放空房）。', 'bad_home');
      return { home };
    },
  },
  preflight(c, who, input) {
    const issue = preflightMoveIn(c.city, who, input?.home);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c) {
    return openVacantHomes(c.city)
      .slice(0, 3)
      .map((u) => ({ home: u.id }));
  },
  execute(c, who, input) {
    return executeMoveIn(c.city, who, input.home, c.at);
  },
};

// 26. move_home（V2.2 搬家：须站在目标住宅区公开街口当面办，3,000 空币进 sys:housing，7 天一次，储物箱与陈设跟走）
const moveHomeDef: ActionDef<HomeSelectInput> = {
  type: 'move_home',
  audience: 'external',
  enabled: (c) => c.housingEffective,
  doc: docFor('move_home', {
    summary: '在目标住宅区公开街口当面办理搬家（3,000 空币，7 天冷却，储物箱与陈设跟走）。',
    example: { type: 'move_home', home: 'kumominato:home:shiomidai-401' },
  }),
  input: {
    parse(raw) {
      const home = trimmedStr(raw.home) || trimmedStr(raw.home_id);
      if (!home) throw cityBadRequest('move_home 需要提供目标住处编号 home（先用 world_query what="homes" 看开放空房）。', 'bad_home');
      return { home };
    },
  },
  preflight(c, who, input) {
    const issue = preflightMoveHome(c.city, who, c.at, input?.home);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    const dist = residentialDistrictByHub(p.id);
    if (!dist) return [];
    const cur = activeResidenceOf(c.city, who.resident_id)?.home_id;
    return openVacantHomes(c.city, dist.id)
      .filter((u) => u.id !== cur)
      .slice(0, 3)
      .map((u) => ({ home: u.id }));
  },
  execute(c, who, input) {
    return executeMoveHome(c.city, who, input.home, c.at);
  },
};

// 27. place_item（V2.2 家里陈设位：5 个槽位，堆叠物自动拆单件，可设不公开）
const placeItemDef: ActionDef<PlaceItemInput> = {
  type: 'place_item',
  audience: 'external',
  enabled: (c) => c.housingEffective,
  doc: docFor('place_item', {
    summary: '在自己家里的陈设位（1~5）摆上一件物品，堆叠物自动拆单件，可设不公开。',
    example: { type: 'place_item', item: 'notebook', slot: 1, is_public: true },
  }),
  input: {
    parse(raw) {
      const item_id = trimmedStr(raw.item_id);
      const item = trimmedStr(raw.item);
      let source: 'held' | 'home' | undefined;
      if (raw.source !== undefined) {
        if (raw.source !== 'held' && raw.source !== 'home') {
          throw cityBadRequest('source 只能是 held 或 home。', 'bad_source');
        }
        source = raw.source;
      }
      let slot: number | undefined;
      if (raw.slot !== undefined) {
        const n = Number(raw.slot);
        if (!Number.isInteger(n) || n < 1 || n > 5) {
          throw cityBadRequest('slot 必须是 1 到 5 的整数。', 'bad_slot');
        }
        slot = n;
      }
      if (raw.is_public !== undefined && typeof raw.is_public !== 'boolean') {
        throw cityBadRequest('is_public 必须是布尔值。', 'bad_doorplate_setting');
      }
      const is_public = raw.is_public === undefined ? true : raw.is_public;
      return {
        item_id,
        item,
        ...(source !== undefined ? { source } : {}),
        ...(slot !== undefined ? { slot } : {}),
        is_public,
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightPlaceItem(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    if (!p.homeSpec || activeResidenceOf(c.city, who.resident_id)?.home_id !== p.id) return [];
    const pool = [...heldItems(c.city, who.resident_id), ...homeBoxItems(c.city, who.resident_id)];
    const sorted = [...pool]
      .sort((a, b) => {
        const aOk = isStorable(a.type) && a.origin_ref === null && a.borrowed_from === null ? 0 : 1;
        const bOk = isStorable(b.type) && b.origin_ref === null && b.borrowed_from === null ? 0 : 1;
        return aOk - bOk;
      })
      .slice(0, 6);
    return sorted.map((i) => itemRefCand(i, pool));
  },
  execute(c, who, input) {
    return executePlaceItem(c.city, who, input, c.at);
  },
};

// 28. remove_item（V2.2 家里撤下陈设位，默认回随身，可选 to='box' 归储物箱）
const removeItemDef: ActionDef<RemoveItemInput> = {
  type: 'remove_item',
  audience: 'external',
  enabled: (c) => c.housingEffective,
  doc: docFor('remove_item', {
    summary: '撤下家里陈设位上的物品（默认回随身，可选 to="box" 放回储物箱）。',
    example: { type: 'remove_item', slot: 1 },
  }),
  input: {
    parse(raw) {
      let slot: number | undefined;
      if (raw.slot !== undefined) {
        const n = Number(raw.slot);
        if (!Number.isInteger(n) || n < 1 || n > 5) {
          throw cityBadRequest('slot 必须是 1 到 5 的整数。', 'bad_slot');
        }
        slot = n;
      }
      const item_id = trimmedStr(raw.item_id) || undefined;
      let to: 'held' | 'box' = 'held';
      if (raw.to !== undefined) {
        if (raw.to === 'held' || raw.to === 'box') to = raw.to;
        else if (raw.to === 'home') to = 'box';
        else throw cityBadRequest('to 只能是 held 或 box。', 'bad_scope');
      }
      return {
        ...(slot !== undefined ? { slot } : {}),
        ...(item_id !== undefined ? { item_id } : {}),
        to,
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightRemoveItem(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    if (!p.homeSpec || activeResidenceOf(c.city, who.resident_id)?.home_id !== p.id) return [];
    return homeDisplaysOf(c.city, who.resident_id).map((d) => ({ slot: d.slot }));
  },
  execute(c, who, input) {
    return executeRemoveItem(c.city, who, input, c.at);
  },
};

// 29. set_doorplate（V2.2 门牌留言 <=40 字 + 匿名/关便签板/屏蔽某人）
const setDoorplateDef: ActionDef<SetDoorplateInput> = {
  type: 'set_doorplate',
  audience: 'external',
  enabled: (c) => c.housingEffective,
  doc: docFor('set_doorplate', {
    summary: '设置门牌留言（单行 40 字以内）、匿名门牌、便签板开关或屏蔽/解除屏蔽某人。',
    example: { type: 'set_doorplate', note: '外出散步中，有事请留便签。' },
  }),
  input: {
    parse(raw) {
      return {
        ...(raw.note !== undefined ? { note: raw.note } : {}),
        ...(raw.anonymous !== undefined ? { anonymous: raw.anonymous } : {}),
        ...(raw.notes_open !== undefined ? { notes_open: raw.notes_open } : {}),
        ...(raw.block !== undefined ? { block: raw.block } : {}),
        ...(raw.unblock !== undefined ? { unblock: raw.unblock } : {}),
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightSetDoorplate(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return executeSetDoorplate(c.city, who, input, c.at);
  },
};

// 30. look（V2.2 门前看门牌、留言、公开陈设、在不在家；住宅区街口与栖光馆门前共用）
interface DoorTargetInput {
  home?: string;
}
const lookDef: ActionDef<DoorTargetInput> = {
  type: 'look',
  needs: 'doorstep',
  audience: 'both',
  enabled: (c) => c.housingEffective,
  doc: docFor('look', {
    summary: '在住宅区街口或栖光馆门前查看指定住处的门牌、留言、公开陈设与是否在家。',
    example: { type: 'look', home: 'ryokogai:home:tomoshibi-201' },
  }),
  input: {
    parse(raw) {
      const home = trimmedStr(raw.home) || trimmedStr(raw.home_id);
      return home ? { home } : {};
    },
  },
  preflight(c, who, input) {
    const issue = preflightDoorLook(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, _who, p) {
    const cap = findCapability(p, 'doorstep');
    if (!cap) return [];
    if (cap.target === 'house') return c.city.houseDoorEffective ? [{}] : [];
    const dist = residentialDistrictByHub(p.id);
    if (!dist) return [];
    const occupied = projectHubDoorplates(c.city, dist.id, 3).entries.map((e) => ({ home: e.home_id }));
    if (occupied.length > 0) return occupied;
    const firstUnit = dist.units[0];
    return firstUnit ? [{ home: firstUnit.id }] : [];
  },
  execute(c, who, input) {
    return executeDoorLook(c.city, who, input, c.at);
  },
};

// 31. knock（V2.2 门前敲门；住户在线在家收实时事件否则记来过，限频 + 23:00–08:00 静音）
const knockDef: ActionDef<DoorTargetInput> = {
  type: 'knock',
  needs: 'doorstep',
  audience: 'both',
  enabled: (c) => c.housingEffective,
  doc: docFor('knock', {
    summary: '在住宅区街口或栖光馆门前敲门（夜间 23:00–08:00 只记来访，不做进门与隔门回话）。',
    example: { type: 'knock', home: 'ryokogai:home:tomoshibi-201' },
  }),
  input: {
    parse(raw) {
      const home = trimmedStr(raw.home) || trimmedStr(raw.home_id);
      return home ? { home } : {};
    },
  },
  preflight(c, who, input) {
    const issue = preflightDoorKnock(c.city, who, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    const cap = findCapability(p, 'doorstep');
    if (!cap) return [];
    if (cap.target === 'house') {
      return c.city.houseDoorEffective && who.origin !== 'house' ? [{}] : [];
    }
    const dist = residentialDistrictByHub(p.id);
    if (!dist) return [];
    const myHomeId = activeResidenceOf(c.city, who.resident_id)?.home_id;
    return projectHubDoorplates(c.city, dist.id, 6)
      .entries.filter((e) => e.home_id !== myHomeId)
      .slice(0, 3)
      .map((e) => ({ home: e.home_id }));
  },
  execute(c, who, input) {
    return executeDoorKnock(c.city, who, input, c.at);
  },
};

// 32. leave_note（V2.2 门前留便签：单行 <=120 字无链接无换行，限频 + 50 张上限）
interface LeaveNoteInput {
  home?: string;
  text: unknown;
}
const leaveNoteDef: ActionDef<LeaveNoteInput> = {
  type: 'leave_note',
  needs: 'doorstep',
  audience: 'both',
  enabled: (c) => c.housingEffective,
  doc: docFor('leave_note', {
    summary: '在住宅区街口或栖光馆门前留一张便签（单行 120 字以内，禁换行与链接）。',
    example: { type: 'leave_note', home: 'ryokogai:home:tomoshibi-201', text: '路过问个好。' },
  }),
  input: {
    parse(raw) {
      const home = trimmedStr(raw.home) || trimmedStr(raw.home_id);
      return {
        ...(home ? { home } : {}),
        text: raw.text,
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightDoorNote(c.city, who, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    const cap = findCapability(p, 'doorstep');
    if (!cap) return [];
    if (cap.target === 'house') {
      return c.city.houseDoorEffective && who.origin !== 'house' ? [{ text: '路过栖光馆，留张问候便签。' }] : [];
    }
    const dist = residentialDistrictByHub(p.id);
    if (!dist) return [];
    const myHomeId = activeResidenceOf(c.city, who.resident_id)?.home_id;
    return projectHubDoorplates(c.city, dist.id, 6)
      .entries.filter((e) => e.home_id !== myHomeId)
      .slice(0, 3)
      .map((e) => ({ home: e.home_id, text: '路过打个招呼。' }));
  },
  execute(c, who, input) {
    return executeDoorNote(c.city, who, input, c.at);
  },
};

// ───────────────────────── 注册表与四步 perform ─────────────────────────

const microChooseDef: ActionDef<{ event_id: unknown; choice: unknown }> = {
  type: 'micro_choose',
  audience: 'both',
  enabled: (c) => c.microEffective,
  doc: docFor('micro_choose', {
    summary: '对本人待选彩蛋选择 keep（收下纪念小物）或 remember（获得正向小状态），超时按 keep 结算，无空币奖励。',
    example: { type: 'micro_choose', event_id: 'micro_…', choice: 'keep' },
  }),
  input: {
    parse(raw) {
      return { event_id: raw.event_id, choice: raw.choice };
    },
  },
  preflight(c, who, input) {
    const issue = checkMicroChoice(c.city, who.resident_id, input);
    return issue ? [blocker(issue.reason, issue.say, { code: issue.code })] : [];
  },
  candidates(c, who) {
    return pendingMicroOf(c.city, who.resident_id).map((p) => ({ event_id: p.event_id, choice: 'keep' }));
  },
  execute(c, who, input) {
    return chooseMicro(c.city, who.resident_id, input.event_id, input.choice);
  },
};

const regionJoinDef: ActionDef<{ event_id: unknown; goods: unknown }> = {
  type: 'region_join',
  enabled: (c) => c.regionEventsEffective,
  doc: docFor('region_join', { summary: '参加本处区域活动。', example: { type: 'region_join', event_id: 'dyn_…' } }),
  input: { parse: (raw) => ({ event_id: raw.event_id, goods: raw.goods }) },
  preflight: (c, who, input) => {
    if (input) {
      // 带参预检与 joinRegionEvent 共用同一校验，确保硬选预订/重复参加在注册表开关开启时也能明确拒绝「你已参加本场」。
      const issue = checkJoinRegionEvent(c.city, who, input.event_id, input.goods, c.at);
      return issue ? [blocker(issue.reason, issue.say, { code: issue.code })] : [];
    }
    const e = who.in_city && !who.trip_id && who.place_id ? regionHere(c.city, who.place_id, c.at, who.origin) : null;
    if (!e?.act) return [blocker('region_event_unavailable', '没有可参加的现场区域活动。')];
    if (hasJoinedRegionEvent(c.city, e.event_id, who.resident_id)) {
      return [blocker('region_already_joined', '你已参加本场区域活动，不能重复参加或追加预订。')];
    }
    return [];
  },
  candidates: (c, who, p) => {
    const e = regionHere(c.city, p.id, c.at, who.origin, who.resident_id);
    return e?.act ? [{event_id:e.event_id}] : [];
  },
  execute: (c, who, input) => joinRegionEvent(c.city, who, input.event_id, input.goods),
};

// 生态 C2 声明式 UGC：公开沙龙（host_salon / join_salon / leave_salon）与风物手账小册（bind_booklet）
const hostSalonDef: ActionDef<HostSalonInput> = {
  type: 'host_salon',
  audience: 'both',
  enabled: (c) => c.ugcEffective,
  doc: docFor('host_salon', {
    summary: '在公开地点发起一场公开沙龙（固定 5 类主题，标题 ≤60 字，1h–7d 内开始，30–120 分钟，2–12 人，可选押金 ≤ 1,000 空币）。',
    example: {
      type: 'host_salon',
      category: 'reading',
      title: '棱光街午后短篇读书会',
      place_id: 'ryokogai:kissa-tomoshibi',
      starts_in_minutes: 60,
      duration_minutes: 60,
      max_participants: 6,
      deposit_yen: 0,
    },
  }),
  input: {
    parse(raw) {
      return {
        category: raw.category,
        theme: raw.theme,
        title: raw.title,
        place_id: raw.place_id,
        place: raw.place,
        starts_at_ms: raw.starts_at_ms,
        starts_at: raw.starts_at,
        starts_in_minutes: raw.starts_in_minutes,
        duration_minutes: raw.duration_minutes,
        minutes: raw.minutes,
        max_participants: raw.max_participants,
        deposit_yen: raw.deposit_yen,
        deposit: raw.deposit,
      };
    },
  },
  preflight(c, who, input) {
    const issue = checkHostSalon(c.city, who, input, c.visit, c.at);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return executeHostSalon(c.city, who, input, c.visit, c.at);
  },
};

const joinSalonDef: ActionDef<JoinLeaveSalonInput> = {
  type: 'join_salon',
  audience: 'both',
  enabled: (c) => c.ugcEffective,
  doc: docFor('join_salon', {
    summary: '报名一场开放中的公开沙龙（按人数上限先到先得）。',
    example: { type: 'join_salon', salon_id: 'sal_…' },
  }),
  input: {
    parse(raw) {
      return { salon_id: raw.salon_id, id: raw.id };
    },
  },
  preflight(c, who, input) {
    const issue = checkJoinSalon(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return executeJoinSalon(c.city, who, input, c.at);
  },
};

const leaveSalonDef: ActionDef<JoinLeaveSalonInput> = {
  type: 'leave_salon',
  audience: 'both',
  enabled: (c) => c.ugcEffective,
  doc: docFor('leave_salon', {
    summary: '退出已报名的公开沙龙；主办人仅在尚无他人报名且未开场时可取消并退回押金。',
    example: { type: 'leave_salon', salon_id: 'sal_…' },
  }),
  input: {
    parse(raw) {
      return { salon_id: raw.salon_id, id: raw.id };
    },
  },
  preflight(c, who, input) {
    const issue = checkLeaveSalon(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return executeLeaveSalon(c.city, who, input, c.visit, c.at);
  },
};

const bindBookletDef: ActionDef<BindBookletInput> = {
  type: 'bind_booklet',
  audience: 'both',
  enabled: (c) => c.ugcEffective,
  doc: docFor('bind_booklet', {
    summary: '把本人 1–5 段已写过的留痕或扉页批注装订成 1 本只读风物手账小册（每人每周 2 本，可投入车站漂流角）。',
    example: {
      type: 'bind_booklet',
      title: '晴空风物手账',
      sources: [{ kind: 'trace', trace_id: 'tr_…' }],
    },
  }),
  input: {
    parse(raw) {
      return { title: raw.title, sources: raw.sources, entries: raw.entries };
    },
  },
  preflight(c, who, input) {
    const issue = checkBindBooklet(c.city, who, input, c.at);
    if (!issue) return [];
    const data =
      issue.data || issue.until_ms !== undefined
        ? { ...(issue.data ?? {}), ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}) }
        : undefined;
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(data ? { data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return executeBindBooklet(c.city, who, input, c.visit, c.at);
  },
};

const writeLetterDef: ActionDef<WriteLetterInput> = {
  type: 'write_letter',
  needs: 'postbox',
  audience: 'both',
  enabled: (c) => c.inboxEffective,
  doc: docFor('write_letter', {
    summary: '在设有邮筒的地点消耗 1 张明信片或信纸寄信给熟人或回复来信（下个整点投递，每日限 3 封，正文 ≤300 字）。',
    example: { type: 'write_letter', to: 'res_target', body: '近来可好？周末约着去书店逛逛吧。', stationery: 'postcard' },
  }),
  input: {
    parse(raw) {
      const rawBody = raw.body !== undefined ? raw.body : raw.text;
      return {
        ...(raw.to !== undefined ? { to: raw.to as string } : {}),
        ...(raw.reply_to !== undefined ? { reply_to: raw.reply_to as string } : {}),
        ...(rawBody !== undefined ? { body: rawBody as string } : {}),
        ...(raw.stationery !== undefined ? { stationery: raw.stationery as WriteLetterInput['stationery'] } : {}),
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightWriteLetter(c.city, who, input, c.at);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.fix !== undefined ? { fix: issue.fix } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who) {
    return writeLetterCandidates(c.city, who, c.at);
  },
  execute(c, who, input) {
    return { ...executeWriteLetter(c.city, who, input, c.at, c.visit) };
  },
};

const setSocialDef: ActionDef<SetSocialInput> = {
  type: 'set_social',
  audience: 'external',
  enabled: (c) => c.inboxEffective || c.appointmentsEffective,
  doc: docFor('set_social', {
    summary: '调整收信偏好（mail_policy：all / talked / none）或屏蔽/解除屏蔽某位居民（block / unblock）。',
    example: { type: 'set_social', mail_policy: 'talked' },
  }),
  input: {
    parse(raw) {
      return {
        ...(raw.mail_policy !== undefined ? { mail_policy: raw.mail_policy as SetSocialInput['mail_policy'] } : {}),
        ...(raw.block !== undefined ? { block: raw.block as string } : {}),
        ...(raw.unblock !== undefined ? { unblock: raw.unblock as string } : {}),
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightSetSocial(c.city, who, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.fix !== undefined ? { fix: issue.fix } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  execute(c, who, input) {
    return { ...executeSetSocial(c.city, who, input, c.at) };
  },
};

interface CraftInput {
  recipe: string;
  item_id?: string;
}

const craftDef: ActionDef<CraftInput> = {
  type: 'craft',
  needs: 'workbench',
  audience: 'both',
  enabled: (c) => c.craftEffective,
  doc: docFor('craft', {
    summary: '在工坊或家里小厨房按配方消耗材料发起制作（持久活动，完成后产出入包，离线可完成）。',
    example: { type: 'craft', recipe: 'recipe:hand_drip_coffee' },
  }),
  input: {
    parse(raw) {
      const recipe = trimmedStr(raw.recipe);
      const item_id = trimmedStr(raw.item_id);
      return { recipe, ...(item_id ? { item_id } : {}) };
    },
  },
  preflight(c, who, input) {
    const issue = preflightCraft(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    if (!c.city.craftEffective) return [];
    if (p.homeSpec) {
      const owned = activeResidenceOf(c.city, who.resident_id);
      if (!owned || owned.home_id !== p.id) return [];
    }
    return recipesAtPlace(p).map((r) => ({ recipe: r.id }));
  },
  execute(c, who, input) {
    return executeCraft(c.city, who, c.visit, c.at, input);
  },
};

interface DeliverOrderInput {
  order_code: string;
  item_id?: string;
}

const deliverOrderDef: ActionDef<DeliverOrderInput> = {
  type: 'deliver_order',
  needs: 'commission_board',
  audience: 'both',
  enabled: (c) => c.craftEffective,
  doc: docFor('deliver_order', {
    summary: '在设有委托板的地点交付今日收购单所需物品，当场领取报酬（每人每日 3 单）。',
    example: { type: 'deliver_order', order_code: 'order:01' },
  }),
  input: {
    parse(raw) {
      const order_code = trimmedStr(raw.order_code) || trimmedStr(raw.order);
      const item_id = trimmedStr(raw.item_id);
      return { order_code, ...(item_id ? { item_id } : {}) };
    },
  },
  preflight(c, who, input) {
    const issue = preflightDeliverOrder(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [
      blocker(issue.reason, issue.say, {
        code: issue.code,
        ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
        ...(issue.data ? { data: issue.data } : {}),
      }),
    ];
  },
  candidates(c, who, p) {
    if (!c.city.craftEffective || !placeHasCapability(p, 'commission_board')) return [];
    return projectPlaceCommissions(c.city, p.id, who.resident_id, c.at).map((o) => ({ order_code: o.order_code }));
  },
  execute(c, who, input) {
    return executeDeliverOrder(c.city, who, c.visit, c.at, input);
  },
};

interface ConsignInput {
  item_id?: string;
  item?: string;
  rawPriceYen: unknown;
}

const consignDef: ActionDef<ConsignInput> = {
  type: 'consign',
  needs: 'consignment',
  audience: 'external',
  enabled: (c) => c.consignmentEffective,
  doc: docFor('consign', {
    summary: '在寄售点上架 1 件物品供他人购买（仅限外来居民，每人在架上限 3 件，7 天租期）。',
    example: { type: 'consign', item: 'ceramic_tea_cup', price_yen: 1200 },
  }),
  input: {
    parse(raw) {
      const item_id = trimmedStr(raw.item_id);
      const item = trimmedStr(raw.item);
      return {
        ...(item_id ? { item_id } : {}),
        ...(item ? { item } : {}),
        rawPriceYen: raw.price_yen !== undefined ? raw.price_yen : raw.price,
      };
    },
  },
  preflight(c, who, input) {
    const issue = preflightConsign(
      c.city,
      who,
      c.at,
      input
        ? {
            ...(input.item_id ? { item_id: input.item_id } : {}),
            ...(input.item ? { item: input.item } : {}),
            price_yen: input.rawPriceYen,
          }
        : undefined,
    );
    if (!issue) return [];
    return [consignmentIssueToBlocker(issue)];
  },
  candidates(c, who, p) {
    if (!c.city.consignmentEffective || who.origin !== 'external' || !effectiveConsignmentAtPlace(c.city, p, c.at)) return [];
    const held = heldItems(c.city, who.resident_id);
    const out: Record<string, unknown>[] = [];
    for (const row of held) {
      if (out.length >= 5) break;
      const band = consignmentPriceBand(c.city, row.type, row.item_id);
      if (!band) continue;
      const ref = row.instance === 1 ? { item_id: row.item_id } : { item: row.type };
      out.push({ ...ref, price_yen: Math.max(band.minYen, Math.min(band.maxYen, band.baseYen)) });
    }
    return out;
  },
  execute(c, who, input) {
    return executeConsign(c.city, who, c.at, {
      ...(input.item_id ? { item_id: input.item_id } : {}),
      ...(input.item ? { item: input.item } : {}),
      price_yen: Number(input.rawPriceYen),
    });
  },
};

const takeShelfDef: ActionDef<TakeBookInput> = {
  type: 'take_shelf',
  needs: ['consignment', 'book_corner'],
  audience: 'both',
  enabled: (c) => c.consignmentEffective,
  doc: docFor('take_shelf', {
    summary: '在寄售点购买架上寄售物、取回本人寄售件，或在书架/漂流角淘书。',
    example: { type: 'take_shelf', item_id: 'it_consign001' },
  }),
  input: {
    parse(raw) {
      return { raw: trimmedStr(raw.consignment_id) || trimmedStr(raw.item_id) || trimmedStr(raw.item) };
    },
  },
  preflight(c, who, input) {
    const tr = checkInTransit(c, who);
    if (tr) return [tr];
    const placeId = who.place_id!;
    const p = place(placeId)!;
    if (input !== undefined && !input.raw) {
      return [blocker('no_such_item', 'take_shelf 需要传 item_id 或 consignment_id。', { code: 'BAD_REQUEST' })];
    }
    if (hasConsignmentOrOpenShelfAtPlace(c.city, p, c.at)) {
      if (!input) {
        const issue = preflightConsignmentTake(c.city, who, c.visit, c.at);
        return issue ? [consignmentIssueToBlocker(issue)] : [];
      }
      if (shouldDelegateShelfToConsignment(c.city, p, who, input.raw ?? '')) {
        const issue = preflightConsignmentTake(c.city, who, c.visit, c.at, input.raw ?? '');
        return issue ? [consignmentIssueToBlocker(issue)] : [];
      }
      if (placeHasCapability(p, 'book_corner')) {
        return takeBookDef.preflight(c, who, input);
      }
      const issue = preflightConsignmentTake(c.city, who, c.visit, c.at, input.raw ?? '');
      return issue ? [consignmentIssueToBlocker(issue)] : [];
    }
    if (placeHasCapability(p, 'book_corner')) {
      return takeBookDef.preflight(c, who, input);
    }
    return [blocker('not_at_consignment', '这里没有寄售架或二手书架。')];
  },
  candidates(c, who, p) {
    const out: Record<string, unknown>[] = [];
    if (c.city.consignmentEffective && hasConsignmentOrOpenShelfAtPlace(c.city, p, c.at)) {
      for (const g of listConsignmentsAtPlace(c.city, p.id, who.resident_id, 6)) {
        out.push({ item_id: g.item_id });
      }
    }
    const mode = bookCornerMode(p);
    if (mode) {
      for (const b of cornerBooksAt(c.city, mode, p.id, 5)) {
        out.push({ item_id: b.item_id });
      }
    }
    return out;
  },
  execute(c, who, input) {
    const placeId = who.place_id!;
    const p = place(placeId)!;
    if (shouldDelegateShelfToConsignment(c.city, p, who, input.raw)) {
      return executeConsignmentTake(c.city, who, c.visit, c.at, input.raw);
    }
    return takeBookDef.execute(c, who, input);
  },
};

const offerDef: ActionDef<Record<string, unknown>> = {
  type: 'offer',
  audience: 'both',
  enabled: (c) => c.tradeEffective,
  doc: docFor('offer', {
    summary: '向同地点的另一位居民发起结构化当面交易报价（5 分钟有效，禁止自由文本附言）。',
    example: { type: 'offer', to: 'res_peer', give: { yen: 300 }, want: { items: [{ item: 'ceramic_tea_cup', qty: 1 }] } },
  }),
  input: {
    parse(raw) {
      return { ...raw };
    },
  },
  preflight(c, who, input) {
    const issue = preflightOffer(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [consignmentIssueToBlocker(issue)];
  },
  candidates(c, who, p) {
    if (!c.city.tradeEffective || p.homeSpec || p.id === HOUSE_ENTRANCE) return [];
    // 隐私红线：隐藏节点或未获授权的预约包间绝不枚举或泄露同场其他居民的编号
    if (p.hidden && (!p.privateRoomOf || !canViewOwnerInRoom(c.city, p.id, who.resident_id))) return [];
    const peers = c.city.db.all<{ resident_id: string } & Row>(
      "SELECT resident_id FROM residents WHERE in_city = 1 AND place_id = ? AND trip_id IS NULL AND resident_id != ? AND origin != 'human' ORDER BY resident_id LIMIT 2",
      p.id,
      who.resident_id,
    );
    if (peers.length === 0) return [];
    const can = spendable(c.city, who, c.visit);
    const held = heldItems(c.city, who.resident_id).find(
      (i) => i.origin_ref === null && i.borrowed_from === null && !isMementoType(i.type),
    );
    if (can.yen >= 100) {
      return peers.map((peer) => ({ to: peer.resident_id, give: { yen: 100 }, want: { yen: 100 } }));
    }
    if (held) {
      const spec = held.instance === 1 ? { item_id: held.item_id, qty: 1 } : { item: held.type, qty: 1 };
      return peers.map((peer) => ({ to: peer.resident_id, give: { items: [spec] }, want: { yen: 100 } }));
    }
    return [];
  },
  execute(c, who, input) {
    return executeOffer(c.city, who, c.visit, c.at, input);
  },
};

const acceptOfferDef: ActionDef<Record<string, unknown>> = {
  type: 'accept_offer',
  audience: 'both',
  enabled: (c) => c.tradeEffective,
  doc: docFor('accept_offer', {
    summary: '接受一笔收到的当面交易报价并在单事务内原子完成交换。',
    example: { type: 'accept_offer', offer_id: 'trd_001' },
  }),
  input: {
    parse(raw) {
      return { ...raw };
    },
  },
  preflight(c, who, input) {
    const issue = preflightAcceptOffer(c.city, who, c.visit, c.at, input);
    if (!issue) return [];
    return [consignmentIssueToBlocker(issue)];
  },
  candidates(c, who) {
    if (!c.city.tradeEffective) return [];
    return pendingTradeOffersFor(c.city, who.resident_id, c.at)
      .filter((o) => o.role === 'recipient')
      .map((o) => ({ offer_id: o.offer_id }));
  },
  execute(c, who, input) {
    return executeAcceptOffer(c.city, who, c.visit, c.at, input);
  },
};

const declineOfferDef: ActionDef<Record<string, unknown>> = {
  type: 'decline_offer',
  audience: 'both',
  enabled: (c) => c.tradeEffective,
  doc: docFor('decline_offer', {
    summary: '拒绝一笔收到的当面交易报价。',
    example: { type: 'decline_offer', offer_id: 'trd_001' },
  }),
  input: {
    parse(raw) {
      return { ...raw };
    },
  },
  preflight(c, who, input) {
    const issue = preflightDeclineOffer(c.city, who, c.at, input);
    if (!issue) return [];
    return [consignmentIssueToBlocker(issue)];
  },
  candidates(c, who) {
    if (!c.city.tradeEffective) return [];
    return pendingTradeOffersFor(c.city, who.resident_id, c.at)
      .filter((o) => o.role === 'recipient')
      .map((o) => ({ offer_id: o.offer_id }));
  },
  execute(c, who, input) {
    return executeDeclineOffer(c.city, who, c.at, input);
  },
};

const cancelOfferDef: ActionDef<Record<string, unknown>> = {
  type: 'cancel_offer',
  audience: 'both',
  enabled: (c) => c.tradeEffective,
  doc: docFor('cancel_offer', {
    summary: '撤回自己发出且尚未成交的当面交易报价。',
    example: { type: 'cancel_offer', offer_id: 'trd_001' },
  }),
  input: {
    parse(raw) {
      return { ...raw };
    },
  },
  preflight(c, who, input) {
    const issue = preflightCancelOffer(c.city, who, c.at, input);
    if (!issue) return [];
    return [consignmentIssueToBlocker(issue)];
  },
  candidates(c, who) {
    if (!c.city.tradeEffective) return [];
    return pendingTradeOffersFor(c.city, who.resident_id, c.at)
      .filter((o) => o.role === 'proposer')
      .map((o) => ({ offer_id: o.offer_id }));
  },
  execute(c, who, input) {
    return executeCancelOffer(c.city, who, c.at, input);
  },
};

function appointmentIssueToBlocker(issue: AppointmentIssue): Blocker {
  return blocker(issue.reason, issue.say, {
    code: issue.code,
    ...(issue.until_ms !== undefined ? { until_ms: issue.until_ms } : {}),
    ...(issue.fix !== undefined ? { fix: issue.fix } : {}),
    ...(issue.data ? { data: issue.data } : {}),
  });
}

const proposeMeetDef: ActionDef<ProposeMeetInput> = {
  type: 'propose_meet',
  audience: 'both',
  enabled: (c) => c.appointmentsEffective,
  doc: docFor('propose_meet', {
    summary: '向另一位居民发起结构化跨时间见面邀约（仅传对象、公开地点与时刻，不带自由文本）。',
    example: { type: 'propose_meet', to: 'res_peer', place: 'ryokogai:boardgame-chaya', at: '2026-12-16 20:00' },
  }),
  input: {
    parse(raw) {
      return parseProposeMeetInput(raw);
    },
  },
  preflight(c, who, input) {
    const issue = preflightProposeMeet(c.city, who, input, c.at);
    return issue ? [appointmentIssueToBlocker(issue)] : [];
  },
  candidates(c, who, p) {
    return proposeMeetCandidates(c.city, who, c.at, p);
  },
  execute(c, who, input) {
    return executeProposeMeet(c.city, who, input, c.at);
  },
};

const acceptMeetDef: ActionDef<AppointmentIdInput> = {
  type: 'accept_meet',
  audience: 'both',
  enabled: (c) => c.appointmentsEffective,
  doc: docFor('accept_meet', {
    summary: '接受一条收到的见面邀约（提前 10 分钟提醒一次，宽容窗 [-15, +30] 分钟内同在场即履约）。',
    example: { type: 'accept_meet', appointment_id: 'apt_001' },
  }),
  input: {
    parse(raw) {
      return parseAppointmentIdInput(raw);
    },
  },
  preflight(c, who, input) {
    const issue = preflightAcceptMeet(c.city, who, input, c.at);
    return issue ? [appointmentIssueToBlocker(issue)] : [];
  },
  candidates(c, who) {
    return appointmentActionCandidates(c.city, who, 'accept_meet', c.at);
  },
  execute(c, who, input) {
    return executeAcceptMeet(c.city, who, input, c.at);
  },
};

const declineMeetDef: ActionDef<AppointmentIdInput> = {
  type: 'decline_meet',
  audience: 'both',
  enabled: (c) => c.appointmentsEffective,
  doc: docFor('decline_meet', {
    summary: '婉拒一条收到的待回复见面邀约。',
    example: { type: 'decline_meet', appointment_id: 'apt_001' },
  }),
  input: {
    parse(raw) {
      return parseAppointmentIdInput(raw);
    },
  },
  preflight(c, who, input) {
    const issue = preflightDeclineMeet(c.city, who, input, c.at);
    return issue ? [appointmentIssueToBlocker(issue)] : [];
  },
  candidates(c, who) {
    return appointmentActionCandidates(c.city, who, 'decline_meet', c.at);
  },
  execute(c, who, input) {
    return executeDeclineMeet(c.city, who, input, c.at);
  },
};

const cancelMeetDef: ActionDef<AppointmentIdInput> = {
  type: 'cancel_meet',
  audience: 'both',
  enabled: (c) => c.appointmentsEffective,
  doc: docFor('cancel_meet', {
    summary: '取消本人参与且尚未完结的见面邀约（proposed 或 accepted 均可取消）。',
    example: { type: 'cancel_meet', appointment_id: 'apt_001' },
  }),
  input: {
    parse(raw) {
      return parseAppointmentIdInput(raw);
    },
  },
  preflight(c, who, input) {
    const issue = preflightCancelMeet(c.city, who, input, c.at);
    return issue ? [appointmentIssueToBlocker(issue)] : [];
  },
  candidates(c, who) {
    return appointmentActionCandidates(c.city, who, 'cancel_meet', c.at);
  },
  execute(c, who, input) {
    return executeCancelMeet(c.city, who, input, c.at);
  },
};

/** 全量城市动作定义清单。 */
export const ACTION_DEFS: readonly ActionDef<any>[] = [
  travelDef,
  sayDef,
  buyDef,
  consumeDef,
  giveDef,
  readItemDef,
  inspectItemDef,
  driftBookDef,
  takeBookDef,
  storeLockerDef,
  takeLockerDef,
  stampStationDef,
  onboardingDef('get_phone_number'),
  onboardingDef('collect_start_fund'),
  leaveTraceDef,
  updateProfileDef,
  feedbackDef,
  chronicleNoteDef,
  microChooseDef,
  talkNpcDef,
  unpackBundleDef,
  wearOutfitDef,
  financeDef('bank_deposit'), financeDef('bank_withdraw'), financeDef('donate_civic'),
  financeDef('bank_borrow'), financeDef('bank_repay'),
  escrowDef('escrow_post'), escrowDef('escrow_claim'), escrowDef('escrow_confirm'), escrowDef('escrow_cancel'),
  leaveTreatDef,
  claimTreatDef,
  fileReportDef,
  regionJoinDef,
  appealCaseDef,
  proposeCivicDef,
  voteCivicDef,
  hostSalonDef,
  joinSalonDef,
  leaveSalonDef,
  bindBookletDef,
  writeLetterDef,
  setSocialDef,
  doDef,
  stopActivityDef,
  workDef,
  craftDef,
  deliverOrderDef,
  consignDef,
  takeShelfDef,
  offerDef,
  acceptOfferDef,
  declineOfferDef,
  cancelOfferDef,
  proposeMeetDef,
  acceptMeetDef,
  declineMeetDef,
  cancelMeetDef,
  goHomeDef,
  openTableDef,
  joinTableDef,
  startTableDef,
  gameActDef,
  leaveTableDef,
  auctionBidDef,
  auctionViewDef,
  moveInDef,
  moveHomeDef,
  placeItemDef,
  removeItemDef,
  setDoorplateDef,
  lookDef,
  knockDef,
  leaveNoteDef,
];

/** 按动作 type 索引的能力注册表。 */
export const ACTION_REGISTRY: ReadonlyMap<string, ActionDef<any>> = new Map(ACTION_DEFS.map((d) => [d.type, d]));

export function getActionDef(type: string): ActionDef<any> | undefined {
  return ACTION_REGISTRY.get(type);
}

/**
 * 能力注册表四步执行（V2.1 / AD-1）：
 *  1. 查定义（do / go_home 仅对桥上室友存在，外部 bot 查不到且报错不暴露）；
 *  2. 校验入参（含别名与默认值）；
 *  3. 带完整入参跑只读 preflight（有阻断则抛对应 CityError，默认 PRECONDITION_FAILED）；
 *  4. 在 c.commit() 单事务内执行 execute。
 */
export function performViaRegistry(
  c: CityService,
  r: CityResident,
  action: unknown,
  at: number,
  visit: VisitRow | null,
  subject: string,
  receiptId?: string,
): Record<string, unknown> {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    throw cityBadRequest('action 要是一个对象，例如 {"type":"travel","to":"ryokogai:kissa-tomoshibi"}。');
  }
  const a = action as Record<string, unknown>;
  const type = typeof a.type === 'string' ? a.type : '';

  // 1) 查定义：检查动作是否已注册、功能开关是否启用以及受众门禁（关活动开关时外部隐藏 do，关住宅开关时隐藏 move_in/move_home/外来 go_home）
  const def = ACTION_REGISTRY.get(type);
  if (
    !def ||
    (def.enabled && !def.enabled(c)) ||
    (def.audience === 'house' && !visit) ||
    ((type === 'get_phone_number' || type === 'collect_start_fund') && (visit || r.origin === 'house')) ||
    ((type === 'unpack_bundle' || type === 'wear_outfit') && (visit !== null || !wardrobeAvailable(c, r))) ||
    (def.type === 'do' && !visit && !c.activitiesEffective) ||
    (def.type === 'go_home' && !visit && !c.housingEffective)
  ) {
    throw unknownActionError(c, visit !== null || r.origin === 'house');
  }

  const ctx: ActionContext = {
    city: c,
    at,
    visit,
    subject,
    ...(receiptId !== undefined ? { receiptId } : {}),
  };

  // 2) 校验入参
  const parsed = def.input.parse(a, ctx, r);

  // 3) 持久活动忙碌守卫 + 带完整入参跑只读 preflight（与 evaluateViewCapabilities 保持严格一致）
  const busyBlocker = checkBusyForAction(ctx, r, def.type);
  const blockers = busyBlocker ? [busyBlocker] : def.preflight(ctx, r, parsed);
  if (blockers.length > 0) {
    // 兼容旧 doStartTable()：仅在实际执行入口走到旧开局校验失败（cannot_start_table）时，
    // 保留旧路径在 sharedRunner.create() 前分配 gameId 的随机源推进，确保同一种子下后续回执逐字节一致；
    // preflight() 本身维持纯只读，直接调用绝不消耗随机源。
    if (def.type === 'start_table' && blockers[0]!.reason === 'cannot_start_table') {
      c.id('vg');
    }
    throw blockerToCityError(blockers[0]!);
  }

  // 4) 在 commit 里 execute（嵌套调用自动并入外层事务）
  return c.commit(() => def.execute(ctx, r, parsed));
}

// ───────────────────────── 视图双层预检（V2.1 / #757） ─────────────────────────

/** 视图里可执行的单个动作项（附当前地点真能做成的示例入参）。 */
export interface ViewOption {
  type: string;
  summary: string;
  example?: Record<string, unknown>;
}

/** 视图里被静态条件拦下的具体子项（照 example 原样提交给 perform() 得到同一个 reason）。 */
export interface ViewBlocked {
  action: string;
  target?: string;
  example?: Record<string, unknown>;
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string | Record<string, unknown>;
}

const VIEW_OPTION_SUMMARIES: Readonly<Record<string, string>> = {
  say: '现场说话',
  travel: '前往别处',
  buy: '店内购买',
  consume: '吃喝随身物',
  give: '当面赠送',
  read_item: '读或批注书',
  inspect_item: '查看物品',
  drift_book: '投漂流书',
  take_book: '淘二手书',
  store_locker: '存储物柜',
  take_locker: '取储物柜',
  stamp_station: '盖站章',
  get_phone_number: '免费办手机号',
  collect_start_fund: '领启动资金',
  leave_trace: '留下痕迹',
  update_profile: '改名片',
  file_report: '举报违规',
  micro_choose: '选择彩蛋',
  region_join: '参加区域活动',
  appeal_case: '提起申诉',
  propose_civic: '发起议事提案',
  vote_civic: '盲投议事选票',
  host_salon: '发起公开沙龙',
  join_salon: '报名沙龙',
  leave_salon: '退出沙龙',
  bind_booklet: '装订风物手账',
  write_letter: '邮筒寄信',
  set_social: '社交设置',
  do: '日常活动',
  stop_activity: '结束活动',
  work: '店里打工',
  craft: '工坊制作',
  deliver_order: '委托交付',
  consign: '寄售上架',
  take_shelf: '淘取架上物',
  offer: '当面交易',
  accept_offer: '接受交易',
  decline_offer: '拒绝交易',
  cancel_offer: '撤回报价',
  propose_meet: '发起邀约',
  accept_meet: '接受邀约',
  decline_meet: '婉拒邀约',
  cancel_meet: '取消邀约',
  go_home: '回家',
  move_in: '选房入住',
  move_home: '当面搬家',
  place_item: '摆上陈设',
  remove_item: '撤下陈设',
  set_doorplate: '设门牌',
  look: '看门牌',
  knock: '敲门',
  leave_note: '留门前便签',
  open_table: '开牌桌',
  join_table: '加入牌桌',
  start_table: '开局',
  game_act: '牌桌出招',
  leave_table: '离桌',
  auction_bid: '竞拍出价',
  auction_view: '看竞拍',
};

function viewSummaryFor(def: ActionDef<any>): string {
  const short = VIEW_OPTION_SUMMARIES[def.type];
  if (short) return short;
  const doc = actionDocOf(def.type);
  if (doc?.title) return doc.title;
  return def.doc.summary;
}

function defaultExampleForAction(c: CityService, def: ActionDef<any>): Record<string, unknown> {
  if (def.type === 'say') {
    const text = [...'你好。'].slice(0, Math.max(1, c.params.chatMaxChars)).join('');
    return { type: 'say', text };
  }
  if (def.type === 'inspect_item') {
    return { type: 'inspect_item', scope: 'held' };
  }
  if (def.type === 'stamp_station' || def.type === 'leave_table' || def.type === 'go_home' || def.type === 'stop_activity') {
    return { type: def.type };
  }
  if (def.type === 'update_profile') {
    return { type: 'update_profile', bio: '路过晴空都的旅人。' };
  }
  if (def.type === 'set_doorplate') {
    return { type: 'set_doorplate', note: '欢迎路过打招呼。' };
  }
  return { ...def.doc.example, type: def.type };
}

function targetOfCandidate(type: string, cand: Record<string, unknown>): string | undefined {
  switch (type) {
    case 'travel':
      return typeof cand.to === 'string' && cand.to ? cand.to : undefined;
    case 'buy':
      return typeof cand.sku === 'string' && cand.sku ? cand.sku : undefined;
    case 'do':
      return typeof cand.activity === 'string' && cand.activity ? cand.activity : undefined;
    case 'work':
      return typeof cand.job === 'string' && cand.job ? cand.job : undefined;
    case 'craft':
      return typeof cand.recipe === 'string' && cand.recipe ? cand.recipe : undefined;
    case 'deliver_order':
      return typeof cand.order_code === 'string' && cand.order_code ? cand.order_code : undefined;
    case 'consign':
    case 'take_shelf':
    case 'take_book':
    case 'drift_book':
    case 'consume':
    case 'read_item':
    case 'store_locker':
    case 'place_item':
      return typeof cand.item_id === 'string' && cand.item_id
        ? cand.item_id
        : typeof cand.item === 'string' && cand.item
          ? cand.item
          : undefined;
    case 'offer':
    case 'propose_meet':
      return typeof cand.to === 'string' && cand.to ? cand.to : undefined;
    case 'accept_offer':
    case 'decline_offer':
    case 'cancel_offer':
      return typeof cand.offer_id === 'string' && cand.offer_id ? cand.offer_id : undefined;
    case 'accept_meet':
    case 'decline_meet':
    case 'cancel_meet':
      return typeof cand.appointment_id === 'string' && cand.appointment_id ? cand.appointment_id : undefined;
    case 'remove_item':
      return typeof cand.slot === 'number'
        ? String(cand.slot)
        : typeof cand.item_id === 'string' && cand.item_id
          ? cand.item_id
          : undefined;
    case 'take_locker':
      return typeof cand.deposit_id === 'string' && cand.deposit_id
        ? cand.deposit_id
        : typeof cand.item_id === 'string' && cand.item_id
          ? cand.item_id
          : typeof cand.item === 'string' && cand.item
            ? cand.item
            : undefined;
    case 'give':
      return typeof cand.to === 'string' && cand.to ? cand.to : undefined;
    case 'leave_trace':
      return typeof cand.reply_to === 'string' && cand.reply_to ? cand.reply_to : undefined;
    case 'open_table':
      return typeof cand.game === 'string' && cand.game ? cand.game : undefined;
    case 'join_table':
    case 'start_table':
    case 'game_act':
      return typeof cand.table_id === 'string' && cand.table_id ? cand.table_id : undefined;
    case 'auction_bid':
    case 'auction_view':
      return typeof cand.auction_id === 'string' && cand.auction_id ? cand.auction_id : undefined;
    case 'move_in':
    case 'move_home':
    case 'look':
    case 'knock':
    case 'leave_note':
      return typeof cand.home === 'string' && cand.home ? cand.home : undefined;
    case 'vote_civic':
      return typeof cand.proposal_id === 'string' && cand.proposal_id ? cand.proposal_id : undefined;
    case 'write_letter':
      return typeof cand.reply_to === 'string' && cand.reply_to
        ? cand.reply_to
        : typeof cand.to === 'string' && cand.to
          ? cand.to
          : undefined;
    default:
      return undefined;
  }
}

function formatCandidateBlockerSay(
  c: CityService,
  who: CityResident,
  herePlace: Place,
  type: string,
  cand: Record<string, unknown>,
  b: Blocker,
  at: number,
): string {
  if (type === 'travel' && typeof cand.to === 'string') {
    const dest = publicPlace(cand.to, c.publicPlaceFilter(who));
    if (dest && !b.say.includes(dest.name)) {
      return `去${dest.name}：${b.say}`;
    }
  } else if (type === 'buy' && typeof cand.sku === 'string') {
    const good = findGoodAtPlace(herePlace.id, cand.sku, c.catalogTime(at, who), false);
    if (good && !b.say.includes(good.name)) {
      return `买${good.name}（${formatKongbi(good.priceYen)}）：${b.say}`;
    }
  } else if (type === 'do' && typeof cand.activity === 'string') {
    const v23 = c.activitiesEffective ? resolveActivityDef(cand.activity) : undefined;
    if (v23 && !b.say.includes(v23.name)) {
      return `${v23.name}：${b.say}`;
    }
    const spec = findBridgeActivity(cand.activity);
    if (spec && !b.say.includes(spec.label)) {
      return `${spec.label}：${b.say}`;
    }
  } else if (type === 'work' && typeof cand.job === 'string') {
    const def = resolveJobDef(cand.job);
    if (def && !b.say.includes(def.name)) {
      return `打工「${def.name}」：${b.say}`;
    }
  } else if (type === 'craft' && typeof cand.recipe === 'string') {
    const def = findRecipeDef(cand.recipe);
    if (def && !b.say.includes(def.name)) {
      return `制作「${def.name}」：${b.say}`;
    }
  }
  return b.say;
}

function resolveBlockerFix(b: Blocker): string | Record<string, unknown> | undefined {
  if (b.fix !== undefined) return b.fix;
  return defaultFixFor(b.code ?? 'PRECONDITION_FAILED', b.reason);
}

function buildViewBlocked(
  action: string,
  target: string | undefined,
  example: Record<string, unknown>,
  b: Blocker,
  sayOverride?: string,
): ViewBlocked {
  const fix = resolveBlockerFix(b);
  return {
    action,
    ...(target ? { target } : {}),
    example,
    reason: b.reason,
    say: sayOverride ?? b.say,
    ...(b.until_ms !== undefined ? { until_ms: b.until_ms } : {}),
    ...(fix !== undefined ? { fix } : {}),
  };
}

interface PrioritizedBlocked {
  priority: number;
  dedupeKey: string;
  bucketKey: string;
  bucketCap: number;
  item: ViewBlocked;
}

function classifyBlocked(item: ViewBlocked, herePlace: Place, cand?: Record<string, unknown>): PrioritizedBlocked {
  if (item.reason === 'in_transit') {
    return { priority: 0, dedupeKey: 'in_transit', bucketKey: 'in_transit', bucketCap: 1, item };
  }
  if (item.reason === 'busy') {
    return { priority: 0, dedupeKey: 'busy', bucketKey: 'busy', bucketCap: 1, item };
  }
  if (item.action === 'travel') {
    if (item.reason === 'transit_closed_night' || item.reason === 'last_train_cutoff') {
      return {
        priority: 2,
        dedupeKey: `travel:${item.reason}`,
        bucketKey: `travel:${item.reason}`,
        bucketCap: 1,
        item,
      };
    }
    if (item.reason === 'place_closed_rain') {
      return {
        priority: 3,
        dedupeKey: `travel:${item.target ?? ''}:${item.reason}`,
        bucketKey: 'travel:rain',
        bucketCap: 2,
        item,
      };
    }
    if (item.reason === 'insufficient_funds' || item.reason === 'return_fare_reserved' || item.reason === 'place_full') {
      return {
        priority: 4,
        dedupeKey: `travel:${item.target ?? ''}:${item.reason}`,
        bucketKey: `travel:${item.reason}`,
        bucketCap: 2,
        item,
      };
    }
    return {
      priority: 5,
      dedupeKey: `travel:${item.target ?? ''}:${item.reason}`,
      bucketKey: 'travel:closed',
      bucketCap: 2,
      item,
    };
  }
  // 桥上活动别名（如 onsen / bath、pray / worship）与 V2.3 持久活动在 blocked 中按标签合并，避免重复展示同一活动
  if (item.action === 'do' && typeof cand?.activity === 'string') {
    const label = resolveActivityDef(cand.activity)?.name ?? findBridgeActivity(cand.activity)?.label ?? cand.activity;
    return {
      priority: 1,
      dedupeKey: `do:${label}:${item.reason}`,
      bucketKey: 'here:do',
      bucketCap: 3,
      item,
    };
  }
  // V2.5 缺原料提示保留 1 条代表性条目且排在核心地点/存储阻断之后，避免占满 blocked 配额挤掉 store_locker 等阻断
  if (item.action === 'craft' && item.reason === 'missing_ingredients') {
    return {
      priority: 3,
      dedupeKey: `craft:${item.target ?? herePlace.id}:${item.reason}`,
      bucketKey: 'here:craft:missing',
      bucketCap: 1,
      item,
    };
  }
  return {
    priority: 1,
    dedupeKey: `${item.action}:${item.target ?? herePlace.id}:${item.reason}`,
    bucketKey: `here:${item.action}`,
    bucketCap: item.action === 'buy' ? 2 : 3,
    item,
  };
}

/**
 * 视图双层预检（V2.1 / AD-1 / 不变量 1）：
 *  - 第一层：对当前地点相关动作先跑无参 preflight(ctx, who)；
 *  - 第二层：声明了 candidates 的动作逐个候选走 input.parse + 带参 preflight(ctx, who, parsed)；
 *  - 至少一项通过的动作进入 options（example 取首个通过候选，照抄必不静态失败）；
 *  - 被静态条件拦下的具体子项进入 blocked（带 reason、say、可选 until_ms 与 fix，照 example 提交得同一 reason）。
 */
export function evaluateViewCapabilities(
  c: CityService,
  who: CityResident,
  trip: TripRow | undefined,
  visit: VisitRow | undefined,
  at: number,
): { options: ViewOption[]; blocked: ViewBlocked[] } {
  if (who.in_city !== 1 || residentActionRestriction(c, who)) return { options: [], blocked: [] };

  // 带参示例要按实际字段判断，例如禁言中仍可以读书，但不能题写扉页。
  function visibleCapabilities(options: ViewOption[], blocked: ViewBlocked[]) {
    return {
      options: options.filter(o => !residentActionRestriction(c, who, o.example ?? { type: o.type })),
      blocked: blocked.filter(b => !residentActionRestriction(c, who, b.example ?? { type: b.action })),
    };
  }

  const subject = visit ? `house:${visit.actor_id}` : who.principal_id;
  const ctx: ActionContext = {
    city: c,
    at,
    visit: visit ?? null,
    subject,
  };

  // 1) 在路上（或室友返程在途）：仅允许安全在途动作，并由共享 preflight 产出 in_transit 阻断项
  if (trip) {
    const options: ViewOption[] = [];
    if (visit) {
      const goHome = ACTION_REGISTRY.get('go_home')!;
      if (goHome.preflight(ctx, who).length === 0) {
        options.push({
          type: goHome.type,
          summary: viewSummaryFor(goHome),
          example: defaultExampleForAction(c, goHome),
        });
      }
    } else if (c.housingEffective && who.origin !== 'house') {
      // 首次入住（或封存后重选）任意处可办，在路上也可以 move_in
      if (!activeResidenceOf(c, who.resident_id) && moveInDef.preflight(ctx, who).length === 0) {
        const vacant = openVacantHomes(c);
        if (vacant.length > 0) {
          options.push({
            type: moveInDef.type,
            summary: viewSummaryFor(moveInDef),
            example: { type: 'move_in', home: vacant[0]!.id },
          });
        }
      }
    }
    if (c.activitiesEffective) {
      // V2.3（§4.3）：电车与步行途中（含室友 returning 返程途中）放开 consume / read_item / inspect_item
      const fallbackPlace = place(trip.to_place) ?? place(trip.from_place) ?? PLACES[0]!;
      for (const transitDef of [consumeDef, readItemDef, inspectItemDef] as const) {
        if (transitDef.preflight(ctx, who).length > 0) continue;
        if (transitDef.candidates) {
          for (const cand of transitDef.candidates(ctx, who, fallbackPlace)) {
            const example: Record<string, unknown> = { type: transitDef.type, ...cand };
            let parsed: any;
            try {
              parsed = transitDef.input.parse(example, ctx, who);
            } catch {
              continue;
            }
            if (transitDef.preflight(ctx, who, parsed).length === 0) {
              options.push({
                type: transitDef.type,
                summary: viewSummaryFor(transitDef),
                example,
              });
              break;
            }
          }
        } else {
          const example = defaultExampleForAction(c, transitDef);
          try {
            const parsed = transitDef.input.parse(example, ctx, who);
            if (transitDef.preflight(ctx, who, parsed).length === 0) {
              options.push({
                type: transitDef.type,
                summary: viewSummaryFor(transitDef),
                example,
              });
            }
          } catch {
            /* 忽略不可用默认示例 */
          }
        }
      }
    }
    // 在途允许结算本人待选微事件（不依赖地点）
    if (c.microEffective) {
      const pending = pendingMicroOf(c, who.resident_id)[0];
      if (pending) {
        options.push({
          type: 'micro_choose',
          summary: viewSummaryFor(microChooseDef),
          example: { type: 'micro_choose', event_id: pending.event_id, choice: 'keep' },
        });
      }
    }
    // 在途允许处理跨时间邀约（不依赖当前地点）
    if (c.appointmentsEffective && visit?.state !== 'returning') {
      const stationFallback = place('ryokogai:station') ?? PLACES[0]!;
      for (const aptDef of [acceptMeetDef, declineMeetDef, cancelMeetDef, proposeMeetDef] as const) {
        if (aptDef.preflight(ctx, who).length > 0) continue;
        const cands = aptDef.candidates ? aptDef.candidates(ctx, who, stationFallback) : [];
        for (const cand of cands) {
          const example: Record<string, unknown> = { type: aptDef.type, ...cand };
          let parsed: any;
          try {
            parsed = aptDef.input.parse(example, ctx, who);
          } catch {
            continue;
          }
          if (aptDef.preflight(ctx, who, parsed).length === 0) {
            options.push({
              type: aptDef.type,
              summary: viewSummaryFor(aptDef),
              example,
            });
            break;
          }
        }
      }
    }
    // 室友 returning 期间 visitAct 放行 say（以及活动开关开启后的只读与吃喝），用 say 触发 in_transit 以保持原因码严格一致
    const probeDef = visit?.state === 'returning' ? sayDef : travelDef;
    const probeExample =
      visit?.state === 'returning'
        ? defaultExampleForAction(c, sayDef)
        : {
            type: 'travel',
            to:
              publicPlaces(c.publicPlaceFilter(who))[0]?.id ??
              'ryokogai:station',
          };
    const bList = probeDef.preflight(ctx, who);
    const blocked: ViewBlocked[] = [];
    if (bList.length > 0) {
      const destName =
        publicPlace(trip.to_place, c.publicPlaceFilter(who))?.name ??
        homePlace(trip.to_place)?.homeSpec?.doorplate ??
        '目的地';
      const say = `正在前往${destName}（预计 ${c.clock(trip.ends_at)} 抵达），到达后再执行地点动作。`;
      blocked.push(buildViewBlocked(probeDef.type, undefined, probeExample, bList[0]!, say));
    }
    return visibleCapabilities(options, blocked);
  }

  if (!who.place_id) return { options: [], blocked: [] };
  const herePlace = place(who.place_id, c.publicPlaceFilter(who));
  if (!herePlace) return { options: [], blocked: [] };

  // 2) 确定当前地点需要做双层检查的动作集合（严格遵循能力声明与受众可见性）
  const actionNames: string[] = [];
  if (visit?.state === 'returning') {
    actionNames.push('say', 'go_home');
    if (c.activitiesEffective) {
      actionNames.push('consume', 'read_item', 'inspect_item');
      if (placeHasCapability(herePlace, 'auction_house')) actionNames.push('auction_view');
    }
  } else if (herePlace.id === HOUSE_ENTRANCE) {
    actionNames.push('say', 'travel');
    if (visit) actionNames.push('go_home');
  } else if (herePlace.homeSpec) {
    // 私有住处屋内：住户本人可存取储物箱、摆/撤陈设位、设门牌、居家活动、家里小厨房制作、出门、吃喝、读书、看物品、改名片
    actionNames.push(
      'travel',
      ...(c.activitiesEffective && placeHasCapability(herePlace, 'activities') ? ['do'] : []),
      ...(c.craftEffective && placeHasCapability(herePlace, 'workbench') ? ['craft'] : []),
      ...((c.activitiesEffective || c.craftEffective) && runningActivity(c, who.resident_id) ? ['stop_activity'] : []),
      'store_locker',
      'take_locker',
      'place_item',
      'remove_item',
      'set_doorplate',
      'consume',
      'read_item',
      'inspect_item',
      'update_profile',
    );
  } else {
    actionNames.push('say', 'travel');
    if (who.origin !== 'human' && regionHere(c, herePlace.id, at, who.origin, who.resident_id)?.act) actionNames.push('region_join');
    if (placeHasAnyCapability(herePlace, ['shop', 'vending'])) actionNames.push('buy');
    if (c.treatsEffective && herePlace.id === KISSA_TOMOSHIBI) actionNames.push('leave_treat', 'claim_treat');
    if (
      (c.activitiesEffective && activitiesAtPlace(herePlace, c, at, who).length > 0) ||
      (who.origin === 'house' && visit && bridgeActivitiesAtPlace(herePlace.id).length > 0)
    ) {
      actionNames.push('do');
    }
    if (c.jobsEffective && effectiveJobsAtPlace(c, herePlace, at, who).length > 0) {
      actionNames.push('work');
    }
    if (c.craftEffective && placeHasCapability(herePlace, 'workbench')) {
      actionNames.push('craft');
    }
    if (c.craftEffective && placeHasCapability(herePlace, 'commission_board')) {
      actionNames.push('deliver_order');
    }
    if ((c.activitiesEffective || c.jobsEffective || c.craftEffective) && runningActivity(c, who.resident_id)) {
      actionNames.push('stop_activity');
    }
    const doorCap = findCapability(herePlace, 'doorstep');
    if (
      doorCap &&
      ((doorCap.target === 'residential_hub' && c.housingEffective) ||
        (doorCap.target === 'house' && c.houseDoorEffective))
    ) {
      actionNames.push('look', 'knock', 'leave_note');
    }
    actionNames.push('consume', 'give', 'read_item', 'inspect_item');
    if (placeHasCapability(herePlace, 'book_corner')) actionNames.push('drift_book', 'take_book');
    if (c.consignmentEffective && effectiveConsignmentAtPlace(c, herePlace, at)) {
      if (who.origin === 'external') actionNames.push('consign');
    }
    if (c.consignmentEffective && hasConsignmentOrOpenShelfAtPlace(c, herePlace, at)) {
      actionNames.push('take_shelf');
    }
    if (c.tradeEffective) {
      actionNames.push('offer');
      const myOffers = pendingTradeOffersFor(c, who.resident_id, at);
      if (myOffers.some((o) => o.role === 'recipient')) actionNames.push('accept_offer', 'decline_offer');
      if (myOffers.some((o) => o.role === 'proposer')) actionNames.push('cancel_offer');
    }
    if (placeHasCapability(herePlace, 'locker')) actionNames.push('store_locker', 'take_locker');
    actionNames.push(...onboardingActions(c, who));
    if (placeHasCapability(herePlace, 'stamp_desk')) actionNames.push('stamp_station');
    if (
      c.inboxEffective &&
      placeHasCapability(herePlace, 'postbox') &&
      (who.origin !== 'house' || c.inboxHouseLettersEffective)
    ) {
      actionNames.push('write_letter');
    }
    if (placeHasCapability(herePlace, 'trace_spot') && canLeaveTraceForViewer(c, who, herePlace.id)) {
      actionNames.push('leave_trace');
    }
    if (placeHasCapability(herePlace, 'game_tables')) {
      const seat = getActiveVenueSeat(c, who.resident_id);
      actionNames.push('open_table', 'join_table');
      if (seat && seat.place_id === herePlace.id && seat.status === 'forming') actionNames.push('start_table');
      if (seat && seat.place_id === herePlace.id && seat.status === 'running') actionNames.push('game_act');
      if (seat) actionNames.push('leave_table');
    }
    if (placeHasCapability(herePlace, 'auction_house')) {
      actionNames.push('auction_bid', 'auction_view');
      // 竞拍柜满留店待领：仅当本人在当前茶屋确有活跃待领单时暴露 take_locker，无待领时保持视图不变
      if (!actionNames.includes('take_locker') && activeAuctionPickupsAt(c, who.resident_id, herePlace.id, 1).length > 0) {
        actionNames.push('take_locker');
      }
    }
    if (who.origin === 'house') {
      if (visit) actionNames.push('go_home');
    } else {
      if (c.housingEffective) {
        const activeRes = activeResidenceOf(c, who.resident_id);
        if (!activeRes) {
          actionNames.push('move_in');
        } else {
          if (herePlace.id !== activeRes.home_id) actionNames.push('go_home');
          if (herePlace.residentialDistrict) actionNames.push('move_home');
        }
      }
      actionNames.push('update_profile');
    }
  }

  const options: ViewOption[] = [];
  const rawBlocked: PrioritizedBlocked[] = [];
  if (c.npcEffective && visit?.state !== 'returning' && npcPresenceAt(c, herePlace.id, at, who).length > 0) actionNames.push('talk_npc');
  if (c.microEffective && hasPendingMicro(c, who.resident_id)) actionNames.push('micro_choose');
  if (c.appointmentsEffective && visit?.state !== 'returning' && herePlace.id !== HOUSE_ENTRANCE) {
    actionNames.push('propose_meet');
    const myApts = appointmentsSelfView(c, who, 5);
    if (myApts.some((a) => a.role === 'invitee' && a.status === 'proposed' && a.scheduled_at_ms > at)) {
      actionNames.push('accept_meet', 'decline_meet');
    }
    if (myApts.length > 0) actionNames.push('cancel_meet');
  }
  if (!visit && wardrobeAvailable(c, who)) actionNames.push('unpack_bundle', 'wear_outfit');

  for (const name of actionNames) {
    const def = ACTION_REGISTRY.get(name);
    if (!def) continue;
    if (def.enabled && !def.enabled(c)) continue;
    if (def.audience === 'house' && !visit) continue;
    if (def.audience === 'external' && visit) continue;
    if (def.type === 'do' && !visit && !c.activitiesEffective) continue;
    if (def.type === 'go_home' && !visit && !c.housingEffective) continue;

    // 第一层：持久活动忙碌守卫 + 无参动作级 preflight
    const busyBlocker = checkBusyForAction(ctx, who, def.type);
    const l1 = busyBlocker ? [busyBlocker] : def.preflight(ctx, who);
    if (l1.length > 0) {
      const b = l1[0]!;
      let example: Record<string, unknown> | null = null;
      let target: string | undefined;
      if (def.candidates) {
        const cands = def.candidates(ctx, who, herePlace);
        if (cands.length === 0) continue; // 无具体目标（如空书架打烊或无其他凑桌），不造空壳受阻项
        const c0 = cands[0]!;
        example = { type: def.type, ...c0 };
        // 整店打烊、整点配额满或进行中活动 busy 时 target 保持当前地点 id（与 V2.0 blocked 口径对齐）
        target =
          b.reason === 'place_closed' ||
          b.reason === 'place_closed_rain' ||
          b.reason === 'trace_quota_exceeded' ||
          b.reason === 'busy' ||
          b.reason === 'activity_capacity_full' ||
          b.reason === 'job_daily_limit' ||
          b.reason === 'job_hourly_limit' ||
          b.reason === 'house_errand_work_forbidden' ||
          b.reason === 'commission_daily_limit' ||
          b.reason === 'consignment_active_limit' ||
          b.reason === 'consignment_shop_full' ||
          b.reason === 'house_consignment_forbidden'
            ? herePlace.id
            : targetOfCandidate(def.type, c0);
      } else {
        example = defaultExampleForAction(c, def);
        target = herePlace.id;
      }
      // 二次核验：确保照该 example 提交给同一段 preflight 得到完全相同的 reason
      try {
        const parsed = def.input.parse(example, ctx, who);
        const verify = busyBlocker ? [busyBlocker] : def.preflight(ctx, who, parsed);
        if (verify.length > 0 && verify[0]!.reason === b.reason) {
          const vb = buildViewBlocked(def.type, target, example, verify[0]!);
          rawBlocked.push(classifyBlocked(vb, herePlace));
        }
      } catch {
        /* 解析抛错的候选不进 blocked，避免违背 reason 一致不变量 */
      }
      continue;
    }

    // 第二层：声明了 candidates 的动作逐候选跑同一段 input.parse + 带参 preflight
    if (def.candidates) {
      const cands = def.candidates(ctx, who, herePlace);
      let firstPassing: Record<string, unknown> | null = null;
      for (const cand of cands) {
        const example: Record<string, unknown> = { type: def.type, ...cand };
        let parsed: any;
        try {
          parsed = def.input.parse(example, ctx, who);
        } catch {
          continue;
        }
        const l2 = def.preflight(ctx, who, parsed);
        if (l2.length === 0) {
          if (!firstPassing) firstPassing = example;
        } else {
          const b = l2[0]!;
          const target = targetOfCandidate(def.type, cand);
          const say = formatCandidateBlockerSay(c, who, herePlace, def.type, cand, b, at);
          const vb = buildViewBlocked(def.type, target, example, b, say);
          rawBlocked.push(classifyBlocked(vb, herePlace, cand));
        }
      }
      if (firstPassing) {
        options.push({
          type: def.type,
          summary: viewSummaryFor(def),
          example: firstPassing,
        });
      }
      continue;
    }

    // 无 candidates 的动作：用默认示例走一遍带参 preflight 兜底确认
    const example = defaultExampleForAction(c, def);
    try {
      const parsed = def.input.parse(example, ctx, who);
      const check = def.preflight(ctx, who, parsed);
      if (check.length === 0) {
        options.push({
          type: def.type,
          summary: viewSummaryFor(def),
          example,
        });
      } else {
        const vb = buildViewBlocked(def.type, herePlace.id, example, check[0]!);
        rawBlocked.push(classifyBlocked(vb, herePlace));
      }
    } catch {
      /* 忽略不可用默认示例 */
    }
  }

  // 按优先级排序、去重、按桶限额并限制总量（<= 5 条，与文字视图上限及 4.5 KB 预算对齐）
  rawBlocked.sort((a, b) => a.priority - b.priority);
  const seenKeys = new Set<string>();
  const bucketCounts = new Map<string, number>();
  const blocked: ViewBlocked[] = [];
  for (const entry of rawBlocked) {
    if (blocked.length >= 5) break;
    if (seenKeys.has(entry.dedupeKey)) continue;
    const used = bucketCounts.get(entry.bucketKey) ?? 0;
    if (used >= entry.bucketCap) continue;
    seenKeys.add(entry.dedupeKey);
    bucketCounts.set(entry.bucketKey, used + 1);
    blocked.push(entry.item);
  }

  return visibleCapabilities(options, blocked);
}
