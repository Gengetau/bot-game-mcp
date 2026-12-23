/**
 * 喫茶「灯」待用饮品（LC-T1）：
 *  - 在 ryokogai:kissa-tomoshibi 预付一杯店内饮品（单杯 ≤ 980 空币），钱从本人随身钱包进托管户 sys:treats；
 *  - 另一位客人到店领走时，从 sys:treats 结给 sys:shops 并发放一杯饮品，默认匿名不暴露留杯人；
 *  - 无人领取满 7 天（按 c.now()）经 MUST_COMPLETE_JOBS 持久作业原路退回留杯人，重启只补退款且幂等；
 *  - 所有状态与账本写入在同一城市事务内完成，0 LLM、0 发钞，守住全账本零和与 sys:treats 对账不变量。
 */
import type { Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { businessDate, localToUtc, nextDate } from '../core/time.js';
import { findGoodAtPlace, goodsForPlace, itemName, itemType, place, type Good } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityPrecondition } from './errors.js';
import { addInboxItem } from './inbox.js';
import { SHOPS, TREATS, accountBalance, addPlain, ledger, purseOf, wallet } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { hasForbiddenPlayerText } from './text-guard.js';
import { checkCrossResidentTransfer, formatWaitDurationZh, type TransferGuardIssue } from './transfer-guard.js';
import { placeOpen, spendable } from './trips.js';
import { checkHouseFinanceEligibility } from './wallet-migration.js';

export const KISSA_TOMOSHIBI = 'ryokogai:kissa-tomoshibi';
export const MAX_TREAT_PRICE_YEN = 980;
export const TREAT_EXPIRE_MS = 7 * 86_400_000;
export const TREAT_NOTE_MAX_CHARS = 30;
export const TREAT_NEW_RESIDENT_WINDOW_MS = 24 * 3_600_000;
export const TREAT_DAILY_LIMIT_NEW = 1;
export const TREAT_DAILY_LIMIT_REGULAR = 3;

export type TreatAction = 'leave_treat' | 'claim_treat';

export interface LeaveTreatInput {
  sku?: unknown;
  note?: unknown;
  signed?: unknown;
}

export interface TreatIssue {
  code: 'BAD_REQUEST' | 'PRECONDITION_FAILED';
  reason: string;
  say: string;
  until_ms?: number;
  fix?: string;
  data?: Record<string, unknown>;
}

/** 给店长 NPC 台词池消费的待用饮品事件槽钩子（LC-N1 合并后直接对接）。 */
export interface TreatEventHook {
  slot: 'treat:available';
  place_id: string;
  available_count: number;
  npc_role_hints: readonly ['barista'];
}

interface SuspendedTreatRow {
  treat_id: string;
  giver_id: string;
  place_id: string;
  item_sku: string;
  price_yen: number;
  note: string | null;
  signed: number;
  created_at: number;
  expires_at: number;
  claimed_by: string | null;
  claimed_at: number | null;
  refunded_at: number | null;
}

function issue(
  reason: string,
  say: string,
  opts?: { code?: TreatIssue['code']; until_ms?: number; fix?: string; data?: Record<string, unknown> },
): TreatIssue {
  return {
    code: opts?.code ?? 'PRECONDITION_FAILED',
    reason,
    say,
    ...(opts?.until_ms !== undefined ? { until_ms: opts.until_ms } : {}),
    ...(opts?.fix !== undefined ? { fix: opts.fix } : {}),
    ...(opts?.data ? { data: opts.data } : {}),
  };
}

function treatIssueToError(i: TreatIssue): CityError {
  const data: Record<string, unknown> = { ...(i.data ?? {}) };
  if (i.until_ms !== undefined) data.until_ms = i.until_ms;
  if (i.fix !== undefined) data.fix = i.fix;
  return new CityError(i.code, i.say, i.reason, Object.keys(data).length > 0 ? data : undefined);
}

/** 喫茶「灯」当前可作为待用饮品预付的店内饮品清单（限定 kind === 'drink' 且单杯 ≤ 980 空币）。 */
export function treatDrinksAtKissa(c: CityService, at: number = c.now()): Good[] {
  const p = place(KISSA_TOMOSHIBI);
  if (!p) return [];
  return goodsForPlace(p, c.catalogTime(at)).filter(
    (g) => itemType(g.type)?.kind === 'drink' && g.priceYen > 0 && g.priceYen <= MAX_TREAT_PRICE_YEN,
  );
}

function resolveTreatGoodType(c: CityService, sku: string, at: number): { type: string; name: string } {
  const good = findGoodAtPlace(KISSA_TOMOSHIBI, sku, c.catalogTime(at), false);
  if (good) return { type: good.type, name: good.name };
  const t = itemType(sku);
  return { type: t ? t.type : sku, name: itemName(sku) };
}

function dayBounds(tz: string, at: number): { dayStartMs: number; dayEndMs: number } {
  const today = businessDate(tz, at);
  return {
    dayStartMs: localToUtc(tz, today, 0, 0),
    dayEndMs: localToUtc(tz, nextDate(today, 1), 0, 0),
  };
}

/** 查询居民绑定的主人账号 id（仅依赖 schema v15 表存在，不因关闭注册入口而跳过互领防刷校验）。 */
function ownerAccountIdOf(c: CityService, residentId: string): string | null {
  if (!c.ownerAccountsSchemaReady) return null;
  const row = c.db.get<{ account_id: string } & Row>(
    `SELECT b.account_id
     FROM residents r
     JOIN principals p ON p.principal_id = r.principal_id
     JOIN owner_account_bots b ON b.identity_id = p.subject
     WHERE r.resident_id = ? AND p.provider = 'qq'`,
    residentId,
  );
  return row ? String(row.account_id) : null;
}

function parseNote(raw: unknown): { ok: true; note: string | null } | { ok: false; issue: TreatIssue } {
  if (raw === undefined || raw === null) return { ok: true, note: null };
  if (typeof raw !== 'string') {
    return { ok: false, issue: issue('bad_treat_note', '留言须为文字（最多 30 字）。', { code: 'BAD_REQUEST' }) };
  }
  const cleaned = sanitizeUserText(raw).replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return { ok: true, note: null };
  if ([...cleaned].length > TREAT_NOTE_MAX_CHARS) {
    return {
      ok: false,
      issue: issue('treat_note_too_long', `待用饮品留言最多 ${TREAT_NOTE_MAX_CHARS} 字。`, { code: 'BAD_REQUEST' }),
    };
  }
  if (hasForbiddenPlayerText(cleaned)) {
    return {
      ok: false,
      issue: issue('forbidden_text', '留言包含不允许的格式或内容。', { code: 'BAD_REQUEST' }),
    };
  }
  return { ok: true, note: cleaned };
}

function parseSigned(raw: unknown): { ok: true; signed: boolean } | { ok: false; issue: TreatIssue } {
  if (raw === undefined) return { ok: true, signed: false };
  if (typeof raw !== 'boolean') {
    return {
      ok: false,
      issue: issue('bad_treat_signed', 'signed 须为布尔值（默认 false 匿名）。', { code: 'BAD_REQUEST' }),
    };
  }
  return { ok: true, signed: raw };
}

function checkBaseGate(c: CityService, who: CityResident, at: number, visitId?: string | null): TreatIssue | null {
  if (!c.treatsEffective) {
    return issue('unknown_action', '待用饮品暂未开放。', { code: 'BAD_REQUEST' });
  }
  // 室友随身钱迁移前与 #949 / #978 共用单户金融资格门控，避免桥接/未迁/冻结/家用差事访问与待用饮品托管退款冲突。
  if (who.origin === 'house') {
    const elig = checkHouseFinanceEligibility(c, who, visitId);
    if (!elig.eligible) {
      return elig.reason === 'finance_house_disabled'
        ? issue('house_finance_disabled', '室友钱包迁移后开放。')
        : issue(elig.reason, elig.message);
    }
  }
  if (who.trip_id || who.place_id !== KISSA_TOMOSHIBI) {
    return issue('treat_place_required', '请先到喫茶「灯」再办理待用饮品。', {
      fix: `先移动到 ${KISSA_TOMOSHIBI}。`,
    });
  }
  const p = place(KISSA_TOMOSHIBI)!;
  if (!placeOpen(c, p, at).open) {
    return issue('place_closed', `${p.name}现在不营业。`);
  }
  return null;
}

/** 纯只读预检：留一杯待用饮品。raw 缺省时只做地点/营业/余额动作级检查。 */
export function checkLeaveTreat(
  c: CityService,
  who: CityResident,
  at: number,
  raw?: LeaveTreatInput,
  visitId?: string | null,
): TreatIssue | null {
  const base = checkBaseGate(c, who, at, visitId);
  if (base) return base;

  const drinks = treatDrinksAtKissa(c, at);
  if (drinks.length === 0) {
    return issue('no_such_good', '喫茶「灯」暂时没有可预付的待用饮品。');
  }
  if (!raw) {
    const cheapest = Math.min(...drinks.map((d) => d.priceYen));
    const money = spendable(c, who);
    if (money.yen < cheapest) {
      return money.returnReserveYen > 0 && wallet(c, who.resident_id).available >= cheapest
        ? issue('return_fare_reserved', `留一杯至少要 ${formatKongbi(cheapest)}，需要留出 ${formatKongbi(money.returnReserveYen)} 的回程车费。`)
        : issue('insufficient_funds', `钱不够：留一杯至少要 ${formatKongbi(cheapest)}，你能花的只有 ${formatKongbi(money.yen)}。`);
    }
    return null;
  }

  const sku = typeof raw.sku === 'string' ? raw.sku.trim() : '';
  if (!sku) {
    return issue('bad_treat_sku', '请填写要预付的饮品 sku（如 coffee 或 milk_tea）。', { code: 'BAD_REQUEST' });
  }
  const good = findGoodAtPlace(KISSA_TOMOSHIBI, sku, c.catalogTime(at), false);
  if (!good) {
    return issue('no_such_good', `喫茶「灯」不卖这个。可留的饮品有：${drinks.map((d) => `${d.name}（${d.sku}）`).join('、')}。`);
  }
  if (itemType(good.type)?.kind !== 'drink') {
    return issue('treat_drink_only', `待用饮品只能选店里的饮品（如 ${drinks.map((d) => `${d.name} ${d.sku}`).join('、')}）。`);
  }
  if (good.priceYen > MAX_TREAT_PRICE_YEN) {
    return issue('treat_price_exceeded', `待用饮品单杯不能超过 ${formatKongbi(MAX_TREAT_PRICE_YEN)}。`);
  }

  const signedRes = parseSigned(raw.signed);
  if (!signedRes.ok) return signedRes.issue;
  const noteRes = parseNote(raw.note);
  if (!noteRes.ok) return noteRes.issue;

  const money = spendable(c, who);
  if (money.yen < good.priceYen) {
    if (money.returnReserveYen > 0 && wallet(c, who.resident_id).available >= good.priceYen) {
      return issue(
        'return_fare_reserved',
        `留这杯就回不了家：需要 ${formatKongbi(good.priceYen)}，你得留 ${formatKongbi(money.returnReserveYen)} 的回程车费。`,
        { data: { price_yen: good.priceYen, return_reserve_yen: money.returnReserveYen, spendable_yen: money.yen } },
      );
    }
    return issue('insufficient_funds', `钱不够：这杯需要 ${formatKongbi(good.priceYen)}，你能花的只有 ${formatKongbi(money.yen)}。`, {
      data: { price_yen: good.priceYen, spendable_yen: money.yen },
    });
  }
  return null;
}

interface ClaimSelection {
  treat: SuspendedTreatRow | null;
  blocker: TreatIssue | null;
}

/** 按 FIFO 从未领取且未过期的待用饮品中挑出当前居民可领的一杯，跳过本人/同账号/受流转护栏限制的杯。 */
function selectClaimableTreat(c: CityService, who: CityResident, at: number, visitId?: string | null): ClaimSelection {
  const base = checkBaseGate(c, who, at, visitId);
  if (base) return { treat: null, blocker: base };

  const { dayStartMs, dayEndMs } = dayBounds(c.params.timezone, at);
  const isNewbie = at - who.created_at < TREAT_NEW_RESIDENT_WINDOW_MS;
  const dailyLimit = isNewbie ? TREAT_DAILY_LIMIT_NEW : TREAT_DAILY_LIMIT_REGULAR;
  const claimedToday = c.db.scalar(
    'SELECT COUNT(*) FROM suspended_treats WHERE claimed_by = ? AND claimed_at >= ? AND claimed_at < ?',
    who.resident_id,
    dayStartMs,
    dayEndMs,
  );
  if (claimedToday >= dailyLimit) {
    const waitText = formatWaitDurationZh(dayEndMs - at);
    return {
      treat: null,
      blocker: issue(
        'treat_claim_daily_limit',
        isNewbie
          ? `进城未满 24 小时，待用饮品每日限领 ${TREAT_DAILY_LIMIT_NEW} 杯（今日已领 ${claimedToday} 杯）。`
          : `今日待用饮品已达领取上限（每日限 ${TREAT_DAILY_LIMIT_REGULAR} 杯，今日已领 ${claimedToday} 杯）。`,
        {
          until_ms: dayEndMs,
          fix: `明天 00:00 晴空都时间（UTC+9，还需等待 ${waitText}）重置领取额度。`,
          data: { claimed_today: claimedToday, daily_limit: dailyLimit, is_new_resident: isNewbie },
        },
      ),
    };
  }

  // 过滤 expires_at > at，避免满 7 天已到期但定时作业尚未跑到的待用饮品被领走
  const candidates = c.db.all<SuspendedTreatRow & Row>(
    `SELECT * FROM suspended_treats
     WHERE place_id = ? AND claimed_at IS NULL AND refunded_at IS NULL AND expires_at > ?
     ORDER BY created_at ASC, treat_id ASC`,
    KISSA_TOMOSHIBI,
    at,
  );
  if (candidates.length === 0) {
    return { treat: null, blocker: issue('no_treat_available', '吧台暂时没有待用饮品。') };
  }

  const claimerOwnerAcct = ownerAccountIdOf(c, who.resident_id);
  const giverAcctCache = new Map<string, string | null>();
  let sawSelf = false;
  let sawSameAccount = false;
  let firstTransferIssue: TransferGuardIssue | null = null;

  for (const row of candidates) {
    if (row.giver_id === who.resident_id) {
      sawSelf = true;
      continue;
    }
    if (claimerOwnerAcct !== null) {
      let giverAcct = giverAcctCache.get(row.giver_id);
      if (giverAcct === undefined) {
        giverAcct = ownerAccountIdOf(c, row.giver_id);
        giverAcctCache.set(row.giver_id, giverAcct);
      }
      if (giverAcct !== null && giverAcct === claimerOwnerAcct) {
        sawSameAccount = true;
        continue;
      }
    }
    const giver = c.resident(row.giver_id);
    if (!giver) continue;
    const tg = checkCrossResidentTransfer(c, {
      from: giver,
      to: who,
      valueYen: Number(row.price_yen),
      at,
    });
    if (tg) {
      if (!firstTransferIssue) firstTransferIssue = tg;
      continue;
    }
    return { treat: row, blocker: null };
  }

  if (firstTransferIssue) {
    return {
      treat: null,
      blocker: issue(firstTransferIssue.reason, firstTransferIssue.say, {
        code: firstTransferIssue.code,
        until_ms: firstTransferIssue.until_ms,
        fix: firstTransferIssue.fix,
        data: firstTransferIssue.data,
      }),
    };
  }
  if (sawSameAccount) {
    return {
      treat: null,
      blocker: issue('treat_same_owner_account', '同一主人账号名下的居民不能互领待用饮品。'),
    };
  }
  if (sawSelf) {
    return {
      treat: null,
      blocker: issue('treat_self_claim', '不能领取自己留下的待用饮品。'),
    };
  }
  return { treat: null, blocker: issue('no_treat_available', '吧台暂时没有可领取的待用饮品。') };
}

/** 纯只读预检：领一杯待用饮品。 */
export function checkClaimTreat(c: CityService, who: CityResident, at: number, visitId?: string | null): TreatIssue | null {
  return selectClaimableTreat(c, who, at, visitId).blocker;
}

function scheduleTreatExpire(c: CityService, treatId: string, expiresAt: number): void {
  c.schedule('treat_expire', `treat:expire:${treatId}`, expiresAt, { treat_id: treatId });
}

/** 在当前城市事务内执行：留一杯待用饮品。 */
export function performLeaveTreat(
  c: CityService,
  who: CityResident,
  raw: LeaveTreatInput,
  at: number,
  visitId: string | null,
): Record<string, unknown> {
  const err = checkLeaveTreat(c, who, at, raw, visitId);
  if (err) throw treatIssueToError(err);

  const sku = String(raw.sku).trim();
  const good = findGoodAtPlace(KISSA_TOMOSHIBI, sku, c.catalogTime(at), false)!;
  const signedRes = parseSigned(raw.signed);
  const noteRes = parseNote(raw.note);
  const signed = signedRes.ok ? signedRes.signed : false;
  const note = noteRes.ok ? noteRes.note : null;

  const treatId = c.id('trt');
  const expiresAt = at + TREAT_EXPIRE_MS;
  const booked = ledger(
    c,
    `treat:leave:${treatId}`,
    'treat_leave',
    `留一杯待用饮品：${good.name}`,
    [
      [purseOf(who.resident_id), -good.priceYen],
      [TREATS, good.priceYen],
    ],
    visitId,
  );
  if (!booked) throw new Error(`待用饮品留杯分录编号重复：${treatId}`);

  c.db.run(
    `INSERT INTO suspended_treats(treat_id, giver_id, place_id, item_sku, price_yen, note, signed, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    treatId,
    who.resident_id,
    KISSA_TOMOSHIBI,
    good.sku,
    good.priceYen,
    note,
    signed ? 1 : 0,
    at,
    expiresAt,
  );
  scheduleTreatExpire(c, treatId, expiresAt);

  return {
    status: 'completed',
    treat_id: treatId,
    place_id: KISSA_TOMOSHIBI,
    sku: good.sku,
    name: good.name,
    price_yen: good.priceYen,
    signed,
    ...(note ? { note, untrusted: true as const } : {}),
    expires_at_ms: expiresAt,
    available_treats: countAvailableTreats(c, KISSA_TOMOSHIBI, at),
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

type TreatStatus = 'waiting' | 'taken' | 'refunded';

function treatMessage(shop: string, name: string, price: number, status: TreatStatus, expired = false) {
  const cup = `你在${shop}留下的${name}`;
  if (status === 'taken') return `${cup}，已被一位客人领走。`;
  if (status === 'refunded') return `${cup}满 7 天无人领取，已原路退回 ${formatKongbi(price)}。`;
  return expired ? `${cup}已到期，正在办理退款。` : `${cup}还在等客人领取。`;
}

// Signing a treat identifies the giver to the guest only. Keep the guest and
// all player-supplied text out of both the notification and the history.
function notifyGiver(c: CityService, row: SuspendedTreatRow, name: string, status: 'taken' | 'refunded', at: number) {
  const house = c.mustResident(row.giver_id).origin === 'house';
  if (house && status === 'taken') return;
  const say = treatMessage(place(row.place_id)?.name ?? row.place_id, name, row.price_yen, status);
  const data = { treat_id: row.treat_id, place_id: row.place_id, sku: row.item_sku, name, say };
  if (status === 'taken') c.emitTo([row.giver_id], 'treat_taken', { ...data, claimed_at_ms: at }, at);
  else c.emitTo([row.giver_id], 'treat_refunded', { ...data, price_yen: row.price_yen }, at);
  if (!house) addInboxItem(c, {
    residentId: row.giver_id, kind: 'system_notice', refKind: 'treat', refId: row.treat_id,
    placeId: row.place_id, summary: say, bodyText: say, createdAt: at,
  });
}

export function queryTreats(c: CityService, giver: CityResident) {
  const now = c.now();
  const rows = c.db.all<Omit<SuspendedTreatRow, 'claimed_by' | 'note' | 'signed' | 'giver_id'> & Row>(
    `SELECT treat_id, place_id, item_sku, price_yen, created_at, expires_at, claimed_at, refunded_at
     FROM suspended_treats WHERE giver_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10`, giver.resident_id);
  return { treats: rows.map(row => {
    const shop = place(row.place_id)?.name ?? row.place_id;
    const { name } = resolveTreatGoodType(c, row.item_sku, row.created_at);
    const status: TreatStatus = row.claimed_at !== null ? 'taken' : row.refunded_at !== null ? 'refunded' : 'waiting';
    return {
      treat_id: row.treat_id, place_id: row.place_id, place: shop, sku: row.item_sku, name,
      price_yen: row.price_yen, status, left_at_ms: row.created_at, expires_at_ms: row.expires_at,
      ...(row.claimed_at !== null ? { taken_at_ms: row.claimed_at } : {}),
      ...(row.refunded_at !== null ? { refunded_at_ms: row.refunded_at } : {}),
      say: treatMessage(shop, name, row.price_yen, status, row.expires_at <= now),
    };
  }) };
}

/** 在当前城市事务内执行：领一杯待用饮品。 */
export function performClaimTreat(
  c: CityService,
  who: CityResident,
  at: number,
  visitId: string | null,
): Record<string, unknown> {
  const sel = selectClaimableTreat(c, who, at, visitId);
  if (sel.blocker || !sel.treat) throw treatIssueToError(sel.blocker!);
  const treat = sel.treat;
  const priceYen = Number(treat.price_yen);

  if (accountBalance(c, TREATS) < priceYen) {
    throw cityPrecondition('待用饮品账目待核对，暂不能领取。', 'treats_reconcile_required');
  }
  const resolved = resolveTreatGoodType(c, String(treat.item_sku), at);
  const booked = ledger(
    c,
    `treat:claim:${treat.treat_id}`,
    'treat_claim',
    `待用饮品核销：${resolved.name}`,
    [
      [TREATS, -priceYen],
      [SHOPS, priceYen],
    ],
    visitId,
  );
  if (!booked) throw new Error(`待用饮品领取分录重复：${treat.treat_id}`);

  const updated = c.db.run(
    'UPDATE suspended_treats SET claimed_by = ?, claimed_at = ? WHERE treat_id = ? AND claimed_at IS NULL AND refunded_at IS NULL',
    who.resident_id,
    at,
    treat.treat_id,
  );
  if (updated.changes !== 1) throw new Error(`待用饮品状态更新异常：${treat.treat_id}`);

  // 清除待跑的 7 天到期退款作业（即使残留也会在 handler 里幂等跳过）
  c.db.run("DELETE FROM scheduled_jobs WHERE dedupe_key = ? AND status = 'pending'", `treat:expire:${treat.treat_id}`);

  // 以 received + counterparty 记入 item_events，供 transfer-guard 计入当日外来接收额度；item_events 不对外暴露留杯人
  const itemId = addPlain(c, who.resident_id, resolved.type, 1, visitId, 'received', String(treat.giver_id));
  notifyGiver(c, treat, resolved.name, 'taken', at);

  const signed = Number(treat.signed) === 1;
  const giverName = signed ? (c.resident(String(treat.giver_id))?.name ?? null) : null;
  const say = signed && giverName
    ? `吧台为你递上一杯待用${resolved.name}（留杯人附上了署名）。`
    : `吧台为你递上一杯前一位客人留下的${resolved.name}。`;
  const noteObj = treat.note ? { text: String(treat.note), untrusted: true as const } : undefined;
  const fromObj = signed && giverName ? { name: giverName, untrusted: true as const } : undefined;

  c.emitTo(
    [who.resident_id],
    'treat_claimed',
    {
      treat_id: treat.treat_id,
      place_id: treat.place_id,
      sku: treat.item_sku,
      name: resolved.name,
      say,
      ...(fromObj ? { from: fromObj } : {}),
      ...(noteObj ? { note: noteObj } : {}),
    },
    at,
  );

  return {
    status: 'completed',
    treat_id: treat.treat_id,
    place_id: treat.place_id,
    sku: treat.item_sku,
    name: resolved.name,
    price_yen: priceYen,
    say,
    ...(fromObj ? { from: fromObj } : {}),
    ...(noteObj ? { note: noteObj } : {}),
    item: {
      item_id: itemId,
      type: resolved.type,
      name: itemName(resolved.type),
      qty: 1,
    },
    available_treats: countAvailableTreats(c, KISSA_TOMOSHIBI, at),
  };
}

/** 满 7 天未领取自动原路退款（幂等；同一事务内记账并更新状态）。 */
function refundExpiredTreat(c: CityService, treatId: string, now: number): boolean {
  const row = c.db.get<SuspendedTreatRow & Row>('SELECT * FROM suspended_treats WHERE treat_id = ?', treatId);
  if (!row || row.claimed_at !== null || row.refunded_at !== null) return false;
  if (Number(row.expires_at) > now) {
    scheduleTreatExpire(c, row.treat_id, Number(row.expires_at));
    return false;
  }
  const priceYen = Number(row.price_yen);
  if (accountBalance(c, TREATS) < priceYen) {
    throw new Error(`sys:treats 余额不足，无法退款：${row.treat_id}`);
  }
  const resolved = resolveTreatGoodType(c, String(row.item_sku), now);
  const refundedAt = Math.max(now, Number(row.expires_at));
  const booked = ledger(
    c,
    `treat:refund:${row.treat_id}`,
    'treat_refund',
    `待用饮品满 7 天退款：${resolved.name}`,
    [
      [TREATS, -priceYen],
      [purseOf(String(row.giver_id)), priceYen],
    ],
    null,
  );
  if (!booked) throw new Error(`待用饮品已有退款分录但行未结清：${row.treat_id}`);
  c.db.run(
    'UPDATE suspended_treats SET refunded_at = ? WHERE treat_id = ? AND claimed_at IS NULL AND refunded_at IS NULL',
    refundedAt,
    row.treat_id,
  );
  notifyGiver(c, row, resolved.name, 'refunded', refundedAt);
  return true;
}

/** 安装待用饮品的到期退款作业、重启恢复钩子与钱包回迁阻断检查（只要库已到 v27 均安装，关开关后已留的杯仍照常到期退款）。 */
export function installTreats(c: CityService): void {
  if (!c.treatsSchemaReady) return;
  c.jobHandlers.set('treat_expire', (payload, _job, now) => {
    if (typeof payload.treat_id === 'string' && payload.treat_id) {
      refundExpiredTreat(c, payload.treat_id, now);
    }
  });
  c.hooks.recover.push(() => {
    for (const r of c.db.all<{ treat_id: string; expires_at: number } & Row>(
      'SELECT treat_id, expires_at FROM suspended_treats WHERE claimed_at IS NULL AND refunded_at IS NULL ORDER BY expires_at, treat_id',
    )) {
      scheduleTreatExpire(c, String(r.treat_id), Number(r.expires_at));
    }
  });
  // 已迁室友仍有未领/未退待用饮品时阻止钱包回迁，避免 7 天到期退款写入已回迁户个人账户。
  c.hooks.checkWalletRollbackBlockers.push((residentId) => {
    const pending = c.db.scalar(
      'SELECT COUNT(*) FROM suspended_treats WHERE giver_id = ? AND claimed_at IS NULL AND refunded_at IS NULL',
      residentId,
    );
    return pending > 0 ? [{ code: 'unsettled_treats', detail: `存在 ${pending} 杯未结清待用饮品` }] : [];
  });
}

/** 查询当前店里尚未领取且未过期的待用饮品杯数。 */
export function countAvailableTreats(c: CityService, placeId: string = KISSA_TOMOSHIBI, at: number = c.now()): number {
  if (!c.treatsSchemaReady) return 0;
  return c.db.scalar(
    'SELECT COUNT(*) FROM suspended_treats WHERE place_id = ? AND claimed_at IS NULL AND refunded_at IS NULL AND expires_at > ?',
    placeId,
    at,
  );
}

/** 店长 NPC 台词钩子（事件槽 treat:available）；LC-N1 合并后可按 role_key 匹配 barista 直接消费。 */
export function treatEventHookAt(
  c: CityService,
  placeId: string,
  at: number = c.now(),
): TreatEventHook | null {
  if (!c.treatsEffective || placeId !== KISSA_TOMOSHIBI) return null;
  const available = countAvailableTreats(c, placeId, at);
  if (available <= 0) return null;
  return {
    slot: 'treat:available',
    place_id: placeId,
    available_count: available,
    npc_role_hints: ['barista'],
  };
}

/** 对账不变量核对：sys:treats 余额恒等于未领取待用饮品金额合计，且每杯未决待用饮品均挂有到期退款作业。 */
export function checkTreatsReconcile(
  c: CityService,
  err: (kind: string, data: Record<string, unknown>) => void,
): void {
  if (!c.treatsSchemaReady) return;
  // 托管型系统账户在 ledger.ts 中收款为正、核销/退款为负（与 sys:bank_vault / sys:auction 一致）
  const unclaimed = c.db.scalar(
    'SELECT COALESCE(SUM(price_yen), 0) FROM suspended_treats WHERE claimed_at IS NULL AND refunded_at IS NULL',
  );
  const balance = accountBalance(c, TREATS);
  if (balance !== unclaimed || balance < 0) {
    err('treats_balance_mismatch', { expected: unclaimed, found: balance });
  }
  const net = c.db.scalar('SELECT COALESCE(SUM(delta), 0) FROM ledger_entries WHERE account_id = ?', TREATS);
  if (balance !== net) {
    err('treats_ledger_mismatch', { expected: net, found: balance });
  }
  const missingExpireJobs = c.db.scalar(
    `SELECT COUNT(*) FROM suspended_treats t
     WHERE t.claimed_at IS NULL AND t.refunded_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM scheduled_jobs j
         WHERE j.kind = 'treat_expire'
           AND j.dedupe_key = 'treat:expire:' || t.treat_id
           AND j.status = 'pending'
       )`,
  );
  if (missingExpireJobs > 0) {
    err('treats_missing_expire_job', { count: missingExpireJobs });
  }
}
