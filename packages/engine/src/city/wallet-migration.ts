/**
 * 室友个人钱包迁移到晴空都账本（引擎侧核心模块）：
 *
 *  - 资金模式与绑定（funding_bindings）：访问、订单、外卖、邀约与礼物在创建时固化
 *    (funding_mode, payer, funding_account)，创建后不可变更；
 *  - 迁移状态机与凭证（house_wallet_states / wallet_migration_vouchers）：
 *    支持单户冻结/解冻、凭证幂等迁入（bridge:house-wallet-migration -> acct:<resident_id>，含 0 空币）、
 *    未入账凭证永久撤销、按实际可退余额回迁（有未结清义务时拒绝回迁且绝不抹账）；
 *  - 零花钱入账（house_allowance_receipts）：sys:house_allowance -> acct:<resident_id>，
 *    允许发行账户记负，幂等键沿用内核原周期键 allowance:<YYYY-MM>:<actor_id>，同键同额重放、不同额冲突；
 *  - 住家个人消费/冲账（house_personal_tx_receipts）：已迁户在家发生的个人消费通过幂等接口在城里记账；
 *  - 金融资格判断：houseEnabled && migrated(resident_id) && 非冻结 && 非家用差事隔离态；
 *  - 对账检查与纯只读影子快照/全量回放校验（可在生产库副本上零写入执行）。
 */
import { sha256, stableStringify } from '../core/ids.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { sanitizeUserText } from '../core/text.js';
import { formatKongbi } from './currency.js';
import { CityError, cityBadRequest, cityConflict, cityPrecondition } from './errors.js';
import {
  BRIDGE,
  BRIDGE_WALLET_MIGRATION,
  HOUSE_ALLOWANCE,
  SHOPS,
  SYSTEM_ACCOUNTS,
  accountBalance,
  accountLedgerCursor,
  ensurePurse,
  ensureSystemAccounts,
  isVisitHouseAccount,
  ledger,
  purseOf,
  wallet,
  walletOfAccount,
} from './ledger.js';
import { evaluateReconcile } from './reconcile.js';
import type { CityResident, CityService } from './service.js';
import { sanitizeSingleLineText } from './text-view.js';

export type FundingMode = 'city_personal' | 'bridge_legacy' | 'bridge_house_errand';
export type FundingPayer = 'self' | 'house' | 'owner';
export type FundingEntityKind = 'visit' | 'order' | 'takeout_order' | 'reservation' | 'owner_gift';
export type HouseWalletMigrationStatus = 'unmigrated' | 'frozen' | 'migrated' | 'rollback_frozen' | 'rolled_back';

export interface FundingBinding {
  entity_kind: FundingEntityKind;
  entity_id: string;
  funding_mode: FundingMode;
  payer: FundingPayer;
  funding_account: string;
  created_at: number;
}

export interface ResolvedFunding {
  funding_mode: FundingMode;
  payer: FundingPayer;
  funding_account: string;
}

export interface WalletProjection {
  balance_yen: number;
  held_yen: number;
  available_yen: number;
  ledger_cursor: number;
  updated_at_ms: number;
}

export interface HouseWalletStateRow {
  actor_id: string;
  resident_id: string;
  status: HouseWalletMigrationStatus;
  migrated_epoch: string | null;
  migrated_voucher_id: string | null;
  migrated_at: number | null;
  frozen_at: number | null;
  freeze_reason: string | null;
  rolled_back_voucher_id: string | null;
  rolled_back_at: number | null;
  updated_at: number;
}

export interface WalletBlocker {
  code: string;
  detail: string;
  [extra: string]: unknown;
}

export interface WalletMigrationReceipt {
  voucher_id: string;
  request_id?: string;
  direction: 'credit' | 'rollback';
  status: 'applied' | 'revoked';
  epoch: string;
  actor_id: string;
  resident_id: string;
  funding_account: string;
  counterparty_account: string;
  amount_yen: number;
  orig_voucher_id?: string;
  payload_hash: string;
  ledger_tx_id: number | null;
  wallet: WalletProjection;
  migrated: boolean;
  applied_at_ms?: number;
  revoked_at_ms?: number;
  reason?: string;
  replayed?: true;
}

export interface HouseAllowanceReceipt {
  cycle_key: string;
  request_id?: string;
  actor_id: string;
  resident_id: string;
  funding_account: string;
  source_account: string;
  amount_yen: number;
  label: string;
  payload_hash: string;
  ledger_tx_id: number;
  wallet: WalletProjection;
  credited_at_ms: number;
  replayed?: true;
}

export interface HousePersonalTxReceipt {
  action_id: string;
  request_id?: string;
  kind: 'charge' | 'refund';
  actor_id: string;
  resident_id: string;
  funding_account: string;
  counterparty_account: string;
  amount_yen: number;
  orig_action_id?: string;
  label: string;
  payload_hash: string;
  ledger_tx_id: number;
  wallet: WalletProjection;
  settled_at_ms: number;
  replayed?: true;
}

export interface WalletMigrationReconcileSummary {
  applied_credits: number;
  applied_rollbacks: number;
  revoked_vouchers: number;
  credited_yen: number;
  rolled_back_yen: number;
  net_migrated_yen: number;
  bridge_balance_yen: number;
}

export interface HouseAllowanceReconcileSummary {
  total_receipts: number;
  total_credited_yen: number;
  account_balance_yen: number;
}

export interface WalletReplayFinding {
  code: string;
  detail: Record<string, unknown>;
}

export interface WalletReplayResult {
  ok: boolean;
  transactions_checked: number;
  entries_checked: number;
  accounts_checked: number;
  findings: WalletReplayFinding[];
}

export interface HouseWalletDescription {
  actor_id: string;
  resident_id: string;
  funding_account: string;
  migration_status: HouseWalletMigrationStatus;
  migrated: boolean;
  frozen: boolean;
  finance_eligible: boolean;
  finance_block_reason?: string;
  migrated_epoch: string | null;
  migrated_voucher_id: string | null;
  migrated_at_ms: number | null;
  frozen_at_ms: number | null;
  freeze_reason: string | null;
  rolled_back_voucher_id: string | null;
  rolled_back_at_ms: number | null;
  wallet: WalletProjection;
  readiness: {
    can_migrate: boolean;
    can_rollback: boolean;
    migration_blockers: WalletBlocker[];
    rollback_blockers: WalletBlocker[];
  };
  isolated_visit_accounts: {
    account_id: string;
    visit_id: string;
    visit_state: string | null;
    balance_yen: number;
    held_yen: number;
  }[];
}

const REQUEST_ID_RE = /^[\w.:-]{8,160}$/;
const MIGRATION_VOUCHER_RE = /^wallet-migration:([A-Za-z0-9_.-]{1,64}):([a-z][a-z0-9_-]{0,31})$/;
const ROLLBACK_VOUCHER_RE = /^wallet-migration-rollback:([A-Za-z0-9_.-]{1,64}):([a-z][a-z0-9_-]{0,31})$/;
const ALLOWANCE_CYCLE_KEY_RE = /^allowance:(\d{4})-(0[1-9]|1[0-2]):([a-z][a-z0-9_-]{0,31})$/;
const ACTION_ID_RE = /^[\w.:-]{4,160}$/;

const MAX_MIGRATION_YEN = 100_000_000;
const MAX_ALLOWANCE_YEN = 10_000_000;
const MAX_PERSONAL_TX_YEN = 10_000_000;

const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

function requestPayloadHash(body: Record<string, unknown>): string {
  const { request_id: _r, payload_hash: _h, ...rest } = body;
  return sha256(stableStringify(rest));
}

function verifyOptionalRequestEnvelope(body: Record<string, unknown>): { requestId: string | null } {
  let requestId: string | null = null;
  if (body.request_id !== undefined && body.request_id !== null) {
    if (typeof body.request_id !== 'string' || !REQUEST_ID_RE.test(body.request_id)) {
      throw cityBadRequest('request_id 格式不合法（需要 8~160 位字母、数字或 -_.:）。', 'bad_request_id');
    }
    requestId = body.request_id;
  }
  if (body.payload_hash !== undefined && body.payload_hash !== null) {
    const expected = requestPayloadHash(body);
    if (body.payload_hash !== expected) {
      throw new CityError('BAD_REQUEST', 'payload_hash 和请求内容对不上。', 'payload_hash_mismatch', { expected });
    }
  }
  return { requestId };
}

function assertWalletMigrationReady(c: CityService): void {
  if (!c.walletMigrationSchemaReady) {
    throw cityConflict('当前数据库尚未升级到支持室友钱包迁移的 schema 版本。', 'schema_not_ready');
  }
}

/** 是否存在 v23 资金表（兼容降级至 v22 但保留资金表的只读检查）。 */
export function hasWalletMigrationTables(c: CityService): boolean {
  return (
    c.db.scalar(
      "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('funding_bindings', 'house_wallet_states', 'wallet_migration_vouchers', 'house_allowance_receipts', 'house_personal_tx_receipts')",
    ) === 5
  );
}

function tableExists(c: CityService, name: string): boolean {
  return c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = ?", name) === 1;
}

function resolveHouseMemberByActor(c: CityService, rawActorId: unknown): { actor_id: string; resident_id: string } {
  const actorId = typeof rawActorId === 'string' ? rawActorId.trim() : '';
  if (!actorId) throw cityBadRequest('需要有效的 actor_id。', 'bad_actor_id');
  const row = c.db.get<{ actor_id: string; resident_id: string }>(
    'SELECT actor_id, resident_id FROM house_members WHERE actor_id = ?',
    actorId,
  );
  if (!row) throw new CityError('NOT_FOUND', '没有这位室友的身份映射。', 'unknown_actor');
  return row;
}

function findHouseMemberByActorOrResident(c: CityService, id: string): { actor_id: string; resident_id: string } | undefined {
  return (
    c.db.get<{ actor_id: string; resident_id: string }>('SELECT actor_id, resident_id FROM house_members WHERE actor_id = ?', id) ??
    c.db.get<{ actor_id: string; resident_id: string }>('SELECT actor_id, resident_id FROM house_members WHERE resident_id = ?', id)
  );
}

// ───────────────────────── 资金模式持久化绑定 ─────────────────────────

/** 在实体创建时写入不可变资金模式绑定。重复写入同一主键时校验内容一致（不一致抛错），绝不覆盖旧绑定。 */
export function recordFundingBinding(
  c: CityService,
  binding: Omit<FundingBinding, 'created_at'> & { created_at?: number },
): void {
  if (!hasWalletMigrationTables(c)) return;
  const existing = getFundingBinding(c, binding.entity_kind, binding.entity_id);
  if (existing) {
    if (
      existing.funding_mode !== binding.funding_mode ||
      existing.payer !== binding.payer ||
      existing.funding_account !== binding.funding_account
    ) {
      throw cityConflict('资金模式绑定一旦创建不可更改。', 'funding_mode_mismatch');
    }
    return;
  }
  c.db.run(
    'INSERT INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at) VALUES (?,?,?,?,?,?)',
    binding.entity_kind,
    binding.entity_id,
    binding.funding_mode,
    binding.payer,
    binding.funding_account,
    binding.created_at ?? c.now(),
  );
}

export function getFundingBinding(
  c: CityService,
  entityKind: FundingEntityKind,
  entityId: string,
): FundingBinding | undefined {
  if (!hasWalletMigrationTables(c)) return undefined;
  return c.db.get<FundingBinding & Row>(
    'SELECT entity_kind, entity_id, funding_mode, payer, funding_account, created_at FROM funding_bindings WHERE entity_kind = ? AND entity_id = ?',
    entityKind,
    entityId,
  );
}

/** 读取一次访问创建时固化的资金模式、付款人与资金账户；兼容老库无绑定行时按历史默认口径回退。 */
export function visitFundingOf(
  c: CityService,
  visit: { visit_id: string; resident_id: string; plan_json?: string },
): ResolvedFunding {
  const b = getFundingBinding(c, 'visit', visit.visit_id);
  if (b) {
    return {
      funding_mode: b.funding_mode,
      payer: b.payer,
      funding_account: b.funding_account,
    };
  }
  const plan = visit.plan_json ? parseJson<{ errand?: { payer?: string } }>(visit.plan_json, {}) : {};
  const payer: FundingPayer = plan.errand?.payer === 'house' ? 'house' : 'self';
  return {
    funding_mode: 'bridge_legacy',
    payer,
    funding_account: purseOf(visit.resident_id),
  };
}

/** 读取一笔订单创建时固化的资金绑定；若无绑定行则按 visit / takeout / 个人默认口径回退。 */
export function orderFundingOf(
  c: CityService,
  order: { order_id: string; resident_id: string; visit_id: string | null; sku?: string },
  visit?: { visit_id: string; resident_id: string; plan_json?: string } | null,
): ResolvedFunding {
  const b = getFundingBinding(c, 'order', order.order_id);
  if (b) {
    return {
      funding_mode: b.funding_mode,
      payer: b.payer,
      funding_account: b.funding_account,
    };
  }
  if (order.visit_id) {
    if (visit) return visitFundingOf(c, visit);
    const vRow = c.db.get<{ visit_id: string; resident_id: string; plan_json: string }>(
      'SELECT visit_id, resident_id, plan_json FROM visits WHERE visit_id = ?',
      order.visit_id,
    );
    if (vRow) return visitFundingOf(c, vRow);
    return { funding_mode: 'bridge_legacy', payer: 'self', funding_account: purseOf(order.resident_id) };
  }
  if (order.sku === 'takeout') {
    const tRow = c.db.get<{ takeout_id: string; resident_id: string; payer: 'house' | 'self' }>(
      'SELECT takeout_id, resident_id, payer FROM takeout_orders WHERE order_id = ?',
      order.order_id,
    );
    if (tRow) return takeoutFundingOf(c, tRow);
    return { funding_mode: 'bridge_legacy', payer: 'self', funding_account: BRIDGE };
  }
  return { funding_mode: 'city_personal', payer: 'self', funding_account: purseOf(order.resident_id) };
}

/** 读取一笔外卖单创建时固化的资金绑定。 */
export function takeoutFundingOf(
  c: CityService,
  row: { takeout_id: string; resident_id: string; payer: 'house' | 'self' },
): ResolvedFunding {
  const b = getFundingBinding(c, 'takeout_order', row.takeout_id);
  if (b) {
    return {
      funding_mode: b.funding_mode,
      payer: b.payer,
      funding_account: b.funding_account,
    };
  }
  return {
    funding_mode: 'bridge_legacy',
    payer: row.payer,
    funding_account: BRIDGE,
  };
}

/** 读取一笔主人邀约订位创建时固化的资金绑定。 */
export function reservationFundingOf(
  c: CityService,
  row: { reservation_id: string; owner_id: string },
): ResolvedFunding {
  const b = getFundingBinding(c, 'reservation', row.reservation_id);
  if (b) {
    return {
      funding_mode: b.funding_mode,
      payer: b.payer,
      funding_account: b.funding_account,
    };
  }
  return {
    funding_mode: 'city_personal',
    payer: 'owner',
    funding_account: purseOf(row.owner_id),
  };
}

/** 读取一笔主人礼物订单创建时固化的资金绑定。 */
export function ownerGiftFundingOf(
  c: CityService,
  row: { gift_id: string; owner_id: string },
): ResolvedFunding {
  const b = getFundingBinding(c, 'owner_gift', row.gift_id);
  if (b) {
    return {
      funding_mode: b.funding_mode,
      payer: b.payer,
      funding_account: b.funding_account,
    };
  }
  return {
    funding_mode: 'city_personal',
    payer: 'owner',
    funding_account: purseOf(row.owner_id),
  };
}

// ───────────────────────── 迁移状态与金融资格判断 ─────────────────────────

/** 构造居民钱包只读投影（供内核缓存余额、held、账本游标与更新时间）。 */
export function walletProjectionOf(c: CityService, residentId: string, at: number = c.now()): WalletProjection {
  const acctId = purseOf(residentId);
  const w = walletOfAccount(c, acctId);
  return {
    balance_yen: w.balance,
    held_yen: w.held,
    available_yen: w.available,
    ledger_cursor: accountLedgerCursor(c, acctId),
    updated_at_ms: at,
  };
}

export function houseWalletStateOf(c: CityService, actorOrResidentId: string): HouseWalletStateRow | null {
  const member = findHouseMemberByActorOrResident(c, actorOrResidentId);
  if (!member) return null;
  if (!hasWalletMigrationTables(c)) {
    return {
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      status: 'unmigrated',
      migrated_epoch: null,
      migrated_voucher_id: null,
      migrated_at: null,
      frozen_at: null,
      freeze_reason: null,
      rolled_back_voucher_id: null,
      rolled_back_at: null,
      updated_at: 0,
    };
  }
  const row = c.db.get<HouseWalletStateRow & Row>(
    'SELECT * FROM house_wallet_states WHERE actor_id = ?',
    member.actor_id,
  );
  if (row) return row;
  return {
    actor_id: member.actor_id,
    resident_id: member.resident_id,
    status: 'unmigrated',
    migrated_epoch: null,
    migrated_voucher_id: null,
    migrated_at: null,
    frozen_at: null,
    freeze_reason: null,
    rolled_back_voucher_id: null,
    rolled_back_at: null,
    updated_at: 0,
  };
}

/** 该室友个人钱包是否已迁移并处于激活态（status === 'migrated'；冻结/回迁后为 false）。 */
export function isHouseWalletMigrated(c: CityService, actorOrResidentId: string): boolean {
  const st = houseWalletStateOf(c, actorOrResidentId);
  return st?.status === 'migrated';
}

/** 该室友钱包是否处于迁移前或回迁前冻结态（暂停个人新写入，在途访问/订单照常完结）。 */
export function isHouseWalletFrozen(c: CityService, actorOrResidentId: string): boolean {
  const st = houseWalletStateOf(c, actorOrResidentId);
  return st?.status === 'frozen' || st?.status === 'rollback_frozen';
}

/**
 * 金融资格统一入口（供金融子系统——如定期存款、周转贷与悬赏托管——在写入口调用）：
 *  - 外来居民与真人玩家直接放行；
 *  - 小屋室友（origin === 'house'）必须同时满足：
 *    1) city.finance.houseEnabled 为 true；
 *    2) 当前不在 bridge_house_errand 家用差事隔离访问中；
 *    3) 未处于迁移/回迁冻结态；
 *    4) 该户已完成钱包迁移（status === 'migrated'）。
 */
export function checkHouseFinanceEligibility(
  c: CityService,
  residentOrId: string | Pick<CityResident, 'resident_id' | 'origin'>,
  visitId?: string | null,
):
  | { eligible: true }
  | {
      eligible: false;
      reason: 'finance_house_disabled' | 'wallet_not_migrated' | 'wallet_frozen' | 'house_errand_funding_isolated';
      message: string;
    } {
  const r = typeof residentOrId === 'string' ? c.resident(residentOrId) : residentOrId;
  if (!r || r.origin !== 'house') return { eligible: true };
  const residentId = r.resident_id;
  if (!c.financeHouseEnabled) {
    return {
      eligible: false,
      reason: 'finance_house_disabled',
      message: '室友金融功能暂未开放（室友钱包迁移后开放）。',
    };
  }
  if (visitId) {
    const explicitVisit = c.db.get<{ visit_id: string; resident_id: string; plan_json: string }>(
      'SELECT visit_id, resident_id, plan_json FROM visits WHERE visit_id = ?',
      visitId,
    );
    if (explicitVisit && visitFundingOf(c, explicitVisit).funding_mode === 'bridge_house_errand') {
      return {
        eligible: false,
        reason: 'house_errand_funding_isolated',
        message: '当前处于家用差事隔离访问，禁止在差事访问中办理个人金融业务。',
      };
    }
  }
  const openVisit = c.db.get<{ visit_id: string; resident_id: string; plan_json: string }>(
    "SELECT visit_id, resident_id, plan_json FROM visits WHERE resident_id = ? AND state IN ('active','returning')",
    residentId,
  );
  if (openVisit && visitFundingOf(c, openVisit).funding_mode === 'bridge_house_errand') {
    return {
      eligible: false,
      reason: 'house_errand_funding_isolated',
      message: '当前处于家用差事隔离访问，禁止在差事访问中办理个人金融业务。',
    };
  }
  const st = houseWalletStateOf(c, residentId);
  if (st?.status === 'frozen' || st?.status === 'rollback_frozen') {
    return {
      eligible: false,
      reason: 'wallet_frozen',
      message: '你的钱包正在迁移或回迁冻结中，暂不能办理新金融业务。',
    };
  }
  if (st?.status !== 'migrated') {
    return {
      eligible: false,
      reason: 'wallet_not_migrated',
      message: '室友钱包尚未迁入晴空都账本，迁移完成后开放金融功能。',
    };
  }
  return { eligible: true };
}

export function isHouseFinanceEligible(
  c: CityService,
  residentOrId: string | Pick<CityResident, 'resident_id' | 'origin'>,
  visitId?: string | null,
): boolean {
  return checkHouseFinanceEligibility(c, residentOrId, visitId).eligible;
}

export function assertHouseFinanceEligible(
  c: CityService,
  residentOrId: string | Pick<CityResident, 'resident_id' | 'origin'>,
  visitId?: string | null,
): void {
  const res = checkHouseFinanceEligibility(c, residentOrId, visitId);
  if (!res.eligible) {
    throw cityPrecondition(res.message, res.reason);
  }
}

// ───────────────────────── 阻断检查（迁入 / 回迁） ─────────────────────────

/** 检查单户在执行迁移入账前是否已排空旧零钱账户上的全部访问、未决订单、冻结与自费外卖。 */
export function findMigrationBlockers(c: CityService, actorId: string, residentId: string): WalletBlocker[] {
  const blockers: WalletBlocker[] = [];
  const acctId = purseOf(residentId);

  const openVisits = c.db.all<{ visit_id: string; state: string }>(
    "SELECT visit_id, state FROM visits WHERE actor_id = ? AND state IN ('prepared','active','returning','settling','settled')",
    actorId,
  );
  for (const v of openVisits) {
    blockers.push({ code: 'open_visit', detail: `存在未结束访问 ${v.visit_id}（${v.state}）`, visit_id: v.visit_id, state: v.state });
  }

  const reconcileVisits = c.db.all<{ visit_id: string; resident_id: string; plan_json: string }>(
    "SELECT visit_id, resident_id, plan_json FROM visits WHERE actor_id = ? AND state = 'reconcile'",
    actorId,
  );
  for (const v of reconcileVisits) {
    if (visitFundingOf(c, v).funding_account === acctId) {
      blockers.push({ code: 'reconcile_visit', detail: `旧零钱账户上存在待对账访问 ${v.visit_id}`, visit_id: v.visit_id });
    }
  }

  const pendingOrders = hasWalletMigrationTables(c)
    ? c.db.all<{ order_id: string; yen: number }>(
        `SELECT o.order_id, o.yen
         FROM orders o
         LEFT JOIN funding_bindings fb ON fb.entity_kind = 'order' AND fb.entity_id = o.order_id
         WHERE o.status = 'pending' AND COALESCE(fb.funding_account, 'acct:' || o.resident_id) = ?`,
        acctId,
      )
    : c.db.all<{ order_id: string; yen: number }>(
        "SELECT order_id, yen FROM orders WHERE status = 'pending' AND resident_id = ?",
        residentId,
      );
  for (const o of pendingOrders) {
    blockers.push({ code: 'pending_order', detail: `旧零钱账户上存在未决订单 ${o.order_id}（${formatKongbi(o.yen)}）`, order_id: o.order_id, yen: Number(o.yen) });
  }

  const w = walletOfAccount(c, acctId);
  if (w.balance !== 0) {
    blockers.push({ code: 'nonzero_legacy_balance', detail: `旧零钱账户仍有余额 ${formatKongbi(w.balance)}，须先排空`, balance_yen: w.balance });
  }
  if (w.held !== 0) {
    blockers.push({ code: 'nonzero_legacy_held', detail: `旧零钱账户仍有冻结额 ${formatKongbi(w.held)}，须先结清`, held_yen: w.held });
  }

  if (tableExists(c, 'takeout_orders')) {
    const pendingSelfTakeouts = c.db.all<{ takeout_id: string; total_yen: number }>(
      "SELECT takeout_id, total_yen FROM takeout_orders WHERE actor_id = ? AND payer = 'self' AND status = 'pending'",
      actorId,
    );
    for (const tko of pendingSelfTakeouts) {
      blockers.push({
        code: 'pending_self_takeout',
        detail: `存在未完成自费外卖 ${tko.takeout_id}（${formatKongbi(tko.total_yen)}）`,
        takeout_id: tko.takeout_id,
        yen: Number(tko.total_yen),
      });
    }
  }

  if (tableExists(c, 'venue_auction_bids')) {
    const activeBids = c.db.all<{ auction_id: string; held_yen: number }>(
      "SELECT auction_id, held_yen FROM venue_auction_bids WHERE resident_id = ? AND status = 'active'",
      residentId,
    );
    for (const b of activeBids) {
      blockers.push({
        code: 'active_auction_bid',
        detail: `存在未结算竞拍出价 ${b.auction_id}（${formatKongbi(b.held_yen)}）`,
        auction_id: b.auction_id,
        held_yen: Number(b.held_yen),
      });
    }
  }

  return blockers;
}

/**
 * 检查单户在执行回迁前是否存在任何未结清的访问、订单、冻结、自费外卖、竞拍或金融存贷/悬赏义务。
 * 只要存在任一未结清项即阻止回迁，绝不抹除余额、债权或托管（方案第 5 条）。
 */
export function findRollbackBlockers(c: CityService, actorId: string, residentId: string): WalletBlocker[] {
  const blockers: WalletBlocker[] = [];
  const acctId = purseOf(residentId);

  const openVisits = c.db.all<{ visit_id: string; state: string }>(
    "SELECT visit_id, state FROM visits WHERE actor_id = ? AND state IN ('prepared','active','returning','settling','settled')",
    actorId,
  );
  for (const v of openVisits) {
    blockers.push({ code: 'open_visit', detail: `存在未结束访问 ${v.visit_id}（${v.state}）`, visit_id: v.visit_id, state: v.state });
  }

  const reconcilePersonalVisits = c.db.all<{ visit_id: string; resident_id: string; plan_json: string }>(
    "SELECT visit_id, resident_id, plan_json FROM visits WHERE actor_id = ? AND state = 'reconcile'",
    actorId,
  );
  for (const v of reconcilePersonalVisits) {
    if (visitFundingOf(c, v).funding_account === acctId) {
      blockers.push({ code: 'reconcile_visit', detail: `个人账户上存在待对账访问 ${v.visit_id}`, visit_id: v.visit_id });
    }
  }

  const w = walletOfAccount(c, acctId);
  if (w.held !== 0) {
    blockers.push({ code: 'nonzero_held', detail: `个人账户存在冻结额 ${formatKongbi(w.held)}`, held_yen: w.held });
  }

  const pendingOrders = hasWalletMigrationTables(c)
    ? c.db.all<{ order_id: string; yen: number }>(
        `SELECT o.order_id, o.yen
         FROM orders o
         LEFT JOIN funding_bindings fb ON fb.entity_kind = 'order' AND fb.entity_id = o.order_id
         WHERE o.status = 'pending' AND COALESCE(fb.funding_account, 'acct:' || o.resident_id) = ?`,
        acctId,
      )
    : c.db.all<{ order_id: string; yen: number }>(
        "SELECT order_id, yen FROM orders WHERE status = 'pending' AND resident_id = ?",
        residentId,
      );
  for (const o of pendingOrders) {
    blockers.push({ code: 'pending_order', detail: `个人账户存在未决订单 ${o.order_id}（${formatKongbi(o.yen)}）`, order_id: o.order_id, yen: Number(o.yen) });
  }

  if (tableExists(c, 'takeout_orders')) {
    const pendingPersonalTakeouts = c.db.all<{ takeout_id: string; resident_id: string; payer: 'house' | 'self'; total_yen: number }>(
      "SELECT takeout_id, resident_id, payer, total_yen FROM takeout_orders WHERE actor_id = ? AND status = 'pending'",
      actorId,
    );
    for (const tko of pendingPersonalTakeouts) {
      if (takeoutFundingOf(c, tko).funding_mode === 'city_personal') {
        blockers.push({
          code: 'pending_personal_takeout',
          detail: `存在未完成个人外卖 ${tko.takeout_id}（${formatKongbi(tko.total_yen)}）`,
          takeout_id: tko.takeout_id,
          yen: Number(tko.total_yen),
        });
      }
    }
  }

  if (tableExists(c, 'venue_auction_bids')) {
    const activeBids = c.db.all<{ auction_id: string; held_yen: number }>(
      "SELECT auction_id, held_yen FROM venue_auction_bids WHERE resident_id = ? AND status = 'active'",
      residentId,
    );
    for (const b of activeBids) {
      blockers.push({
        code: 'active_auction_bid',
        detail: `存在未结算竞拍出价 ${b.auction_id}（${formatKongbi(b.held_yen)}）`,
        auction_id: b.auction_id,
        held_yen: Number(b.held_yen),
      });
    }
  }

  // 前向兼容检测存款 / 周转贷与悬赏托管表中的未结清义务，绝不强制提前结清或抹除
  if (tableExists(c, 'bank_deposits')) {
    const openDeposits = c.db.scalar(
      "SELECT COUNT(*) FROM bank_deposits WHERE resident_id = ? AND status NOT IN ('closed','withdrawn','matured')",
      residentId,
    );
    if (openDeposits > 0) {
      blockers.push({ code: 'unsettled_deposits', detail: `存在 ${openDeposits} 笔未结清金库存款`, count: openDeposits });
    }
  }
  if (tableExists(c, 'bank_loans')) {
    const openLoans = c.db.scalar(
      "SELECT COUNT(*) FROM bank_loans WHERE resident_id = ? AND status IN ('open','overdue')",
      residentId,
    );
    if (openLoans > 0) {
      blockers.push({ code: 'unsettled_loans', detail: `存在 ${openLoans} 笔未还清周转贷`, count: openLoans });
    }
  }
  if (tableExists(c, 'escrow_bounties')) {
    const openEscrows = c.db.scalar(
      "SELECT COUNT(*) FROM escrow_bounties WHERE (poster = ? OR claimer = ?) AND status IN ('open','claimed','delivered')",
      residentId,
      residentId,
    );
    if (openEscrows > 0) {
      blockers.push({ code: 'unsettled_escrows', detail: `存在 ${openEscrows} 笔未结清悬赏托管`, count: openEscrows });
    }
  }

  for (const fn of c.hooks.checkWalletRollbackBlockers) {
    for (const extra of fn(residentId, actorId)) {
      blockers.push(extra);
    }
  }

  return blockers;
}

// ───────────────────────── 单户冻结 / 解冻 ─────────────────────────

/** 暂停单户室友的个人新写入（未迁 -> frozen；已迁 -> rollback_frozen）。在途访问、外卖、邀约照常完结。 */
export function freezeHouseWallet(
  c: CityService,
  rawActorId: unknown,
  body: Record<string, unknown> = {},
): HouseWalletDescription {
  const reason =
    typeof body.reason === 'string' && body.reason.trim()
      ? [...sanitizeSingleLineText(sanitizeUserText(body.reason.trim()))].slice(0, 120).join('')
      : 'manual_freeze';
  return c.commit(() => {
    c.assertRunning();
    assertWalletMigrationReady(c);
    const member = resolveHouseMemberByActor(c, rawActorId);
    const now = c.now();
    const cur = houseWalletStateOf(c, member.actor_id)!;
    const nextStatus: HouseWalletMigrationStatus =
      cur.status === 'migrated' || cur.status === 'rollback_frozen' ? 'rollback_frozen' : 'frozen';
    c.db.run(
      `INSERT INTO house_wallet_states(
         actor_id, resident_id, status, migrated_epoch, migrated_voucher_id, migrated_at,
         frozen_at, freeze_reason, rolled_back_voucher_id, rolled_back_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(actor_id) DO UPDATE SET
         status = excluded.status,
         frozen_at = COALESCE(house_wallet_states.frozen_at, excluded.frozen_at),
         freeze_reason = excluded.freeze_reason,
         updated_at = excluded.updated_at`,
      member.actor_id,
      member.resident_id,
      nextStatus,
      cur.migrated_epoch,
      cur.migrated_voucher_id,
      cur.migrated_at,
      now,
      reason,
      cur.rolled_back_voucher_id,
      cur.rolled_back_at,
      now,
    );
    return describeHouseWallet(c, member.actor_id);
  });
}

/** 解除单户冻结（frozen -> unmigrated 或 rolled_back；rollback_frozen -> migrated）。 */
export function unfreezeHouseWallet(c: CityService, rawActorId: unknown): HouseWalletDescription {
  return c.commit(() => {
    c.assertRunning();
    assertWalletMigrationReady(c);
    const member = resolveHouseMemberByActor(c, rawActorId);
    const now = c.now();
    const cur = houseWalletStateOf(c, member.actor_id)!;
    if (cur.status !== 'frozen' && cur.status !== 'rollback_frozen') {
      return describeHouseWallet(c, member.actor_id);
    }
    const nextStatus: HouseWalletMigrationStatus =
      cur.status === 'rollback_frozen' ? 'migrated' : cur.rolled_back_voucher_id ? 'rolled_back' : 'unmigrated';
    c.db.run(
      'UPDATE house_wallet_states SET status = ?, frozen_at = NULL, freeze_reason = NULL, updated_at = ? WHERE actor_id = ?',
      nextStatus,
      now,
      member.actor_id,
    );
    return describeHouseWallet(c, member.actor_id);
  });
}

// ───────────────────────── 迁移入账 / 凭证撤销 / 回迁 ─────────────────────────

/**
 * 一次性单户迁移入账：
 *  - 凭证格式 wallet-migration:<epoch>:<actor_id>；
 *  - 同凭证同载荷返回原回执（replayed: true）；同凭证不同载荷 409 voucher_conflict；已撤销凭证 409 voucher_revoked；
 *  - 金额为 0 空币同样写入零额账本交易头与永久凭证回执；
 *  - 借贷平衡：bridge:house-wallet-migration 记 -amount_yen，acct:<resident_id> 记 +amount_yen。
 */
export function creditWalletMigration(c: CityService, body: Record<string, unknown>): WalletMigrationReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const voucherId = typeof body.voucher_id === 'string' ? body.voucher_id.trim() : '';
  const m = MIGRATION_VOUCHER_RE.exec(voucherId);
  if (!m) {
    throw cityBadRequest('voucher_id 必须匹配 wallet-migration:<epoch>:<actor_id>。', 'bad_voucher_id');
  }
  const voucherEpoch = m[1]!;
  const voucherActor = m[2]!;
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  if (actorId !== voucherActor) {
    throw cityBadRequest('actor_id 必须与 voucher_id 中的室友标识一致。', 'bad_actor_id');
  }
  if (body.epoch !== undefined && String(body.epoch) !== voucherEpoch) {
    throw cityBadRequest('epoch 与 voucher_id 中的批次标识不一致。', 'bad_epoch');
  }
  const amountYen = body.amount_yen;
  if (!isSafeInt(amountYen) || amountYen < 0 || amountYen > MAX_MIGRATION_YEN) {
    throw cityBadRequest(`amount_yen 必须是 0 到 ${MAX_MIGRATION_YEN} 之间的整数空币。`, 'bad_amount');
  }

  const contentHash = sha256(
    stableStringify({
      direction: 'credit',
      voucher_id: voucherId,
      epoch: voucherEpoch,
      actor_id: actorId,
      amount_yen: amountYen,
    }),
  );

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM wallet_migration_vouchers WHERE voucher_id = ?', voucherId);
    if (existing) {
      if (existing.status === 'revoked') {
        throw cityConflict('该迁移凭证已被永久撤销，不能再用于入账。', 'voucher_revoked', { voucher_id: voucherId });
      }
      if (existing.direction !== 'credit' || existing.payload_hash !== contentHash) {
        throw cityConflict('同一个迁移凭证不能用于不同的金额或室友。', 'voucher_conflict', { voucher_id: voucherId });
      }
      c.metrics.replays++;
      return {
        ...parseJson<WalletMigrationReceipt>(existing.response_json as string, {} as WalletMigrationReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ voucher_id: string }>('SELECT voucher_id FROM wallet_migration_vouchers WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的迁移凭证。', 'request_conflict', { voucher_id: byReq.voucher_id });
      }
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const cur = houseWalletStateOf(c, member.actor_id)!;
    if (cur.status === 'migrated' || cur.status === 'rollback_frozen') {
      throw cityConflict('该室友钱包已经迁入晴空都账本。', 'already_migrated', {
        migrated_voucher_id: cur.migrated_voucher_id,
      });
    }

    const blockers = findMigrationBlockers(c, member.actor_id, member.resident_id);
    if (blockers.length > 0) {
      throw cityConflict('迁移前置检查未通过：旧零钱账户尚有未清访问、订单、外卖或余额。', 'migration_blocked', { blockers });
    }

    const now = c.now();
    ensureSystemAccounts(c);
    ensurePurse(c, member.resident_id);
    const acctId = purseOf(member.resident_id);
    ledger(
      c,
      voucherId,
      'wallet_migration_in',
      '钱包迁入',
      [
        [BRIDGE_WALLET_MIGRATION, -amountYen],
        [acctId, amountYen],
      ],
      null,
    );
    const txRow = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', voucherId);
    const ledgerTxId = txRow ? Number(txRow.transaction_id) : null;

    c.db.run(
      `INSERT INTO house_wallet_states(
         actor_id, resident_id, status, migrated_epoch, migrated_voucher_id, migrated_at,
         frozen_at, freeze_reason, rolled_back_voucher_id, rolled_back_at, updated_at
       ) VALUES (?,?,'migrated',?,?,?,NULL,NULL,NULL,NULL,?)
       ON CONFLICT(actor_id) DO UPDATE SET
         status = 'migrated',
         migrated_epoch = excluded.migrated_epoch,
         migrated_voucher_id = excluded.migrated_voucher_id,
         migrated_at = excluded.migrated_at,
         frozen_at = NULL,
         freeze_reason = NULL,
         updated_at = excluded.updated_at`,
      member.actor_id,
      member.resident_id,
      voucherEpoch,
      voucherId,
      now,
      now,
    );

    const receipt: WalletMigrationReceipt = {
      voucher_id: voucherId,
      ...(requestId ? { request_id: requestId } : {}),
      direction: 'credit',
      status: 'applied',
      epoch: voucherEpoch,
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: acctId,
      counterparty_account: BRIDGE_WALLET_MIGRATION,
      amount_yen: amountYen,
      payload_hash: contentHash,
      ledger_tx_id: ledgerTxId,
      wallet: walletProjectionOf(c, member.resident_id, now),
      migrated: true,
      applied_at_ms: now,
    };

    c.db.run(
      `INSERT INTO wallet_migration_vouchers(
         voucher_id, request_id, direction, status, epoch, actor_id, resident_id,
         amount_yen, orig_voucher_id, payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?,?)`,
      voucherId,
      requestId,
      'credit',
      'applied',
      voucherEpoch,
      member.actor_id,
      member.resident_id,
      amountYen,
      contentHash,
      ledgerTxId,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/**
 * 永久撤销一笔尚未入账的迁移凭证（方案第 4 条失败恢复：内核在确认城里未入账并永久撤销凭证后才允许冲账）。
 * 若该凭证已入账返回 409 voucher_already_applied；若已撤销则幂等重放。
 */
export function revokeWalletMigrationVoucher(c: CityService, body: Record<string, unknown>): WalletMigrationReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const voucherId = typeof body.voucher_id === 'string' ? body.voucher_id.trim() : '';
  const m = MIGRATION_VOUCHER_RE.exec(voucherId);
  if (!m) {
    throw cityBadRequest('voucher_id 必须匹配 wallet-migration:<epoch>:<actor_id>。', 'bad_voucher_id');
  }
  const voucherEpoch = m[1]!;
  const voucherActor = m[2]!;
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  if (actorId !== voucherActor) {
    throw cityBadRequest('actor_id 必须与 voucher_id 中的室友标识一致。', 'bad_actor_id');
  }
  const reason =
    typeof body.reason === 'string' && body.reason.trim()
      ? [...sanitizeSingleLineText(sanitizeUserText(body.reason.trim()))].slice(0, 120).join('')
      : 'revoked_before_credit';
  const contentHash = sha256(
    stableStringify({
      direction: 'credit',
      status: 'revoked',
      voucher_id: voucherId,
      epoch: voucherEpoch,
      actor_id: actorId,
    }),
  );

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM wallet_migration_vouchers WHERE voucher_id = ?', voucherId);
    if (existing) {
      if (existing.status === 'applied') {
        throw cityConflict('该迁移凭证已经入账生效，不能撤销。', 'voucher_already_applied', { voucher_id: voucherId });
      }
      if (existing.actor_id !== actorId) {
        throw cityConflict('该凭证归属其他室友。', 'voucher_conflict', { voucher_id: voucherId });
      }
      c.metrics.replays++;
      return {
        ...parseJson<WalletMigrationReceipt>(existing.response_json as string, {} as WalletMigrationReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ voucher_id: string }>('SELECT voucher_id FROM wallet_migration_vouchers WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的迁移凭证。', 'request_conflict', { voucher_id: byReq.voucher_id });
      }
    }
    if (c.db.get('SELECT 1 AS x FROM ledger_transactions WHERE cause_key = ?', voucherId)) {
      throw cityConflict('该凭证已在账本存在入账记录，不能撤销。', 'voucher_already_applied', { voucher_id: voucherId });
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const now = c.now();
    const receipt: WalletMigrationReceipt = {
      voucher_id: voucherId,
      ...(requestId ? { request_id: requestId } : {}),
      direction: 'credit',
      status: 'revoked',
      epoch: voucherEpoch,
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: purseOf(member.resident_id),
      counterparty_account: BRIDGE_WALLET_MIGRATION,
      amount_yen: 0,
      payload_hash: contentHash,
      ledger_tx_id: null,
      wallet: walletProjectionOf(c, member.resident_id, now),
      migrated: isHouseWalletMigrated(c, member.actor_id),
      revoked_at_ms: now,
      reason,
    };
    c.db.run(
      `INSERT INTO wallet_migration_vouchers(
         voucher_id, request_id, direction, status, epoch, actor_id, resident_id,
         amount_yen, orig_voucher_id, payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,NULL,?,NULL,?,?)`,
      voucherId,
      requestId,
      'credit',
      'revoked',
      voucherEpoch,
      member.actor_id,
      member.resident_id,
      0,
      contentHash,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/**
 * 钱包回迁（见 docs/city/HOUSE-WALLET-MIGRATION.md 第 4、5 条）：
 *  - 凭证格式 wallet-migration-rollback:<epoch>:<actor_id>，必须引用原迁移凭证 orig_voucher_id；
 *  - 任何未结清访问、订单、冻结、自费外卖、竞拍、存款、贷款、托管义务均阻止回迁且绝不抹账；
 *  - 按城里当前实际可退余额反向搬迁（不按迁移初值快照退），0 空币同样写回执与交易头；
 *  - 同凭证同载荷幂等重放，不同载荷 409 voucher_conflict，同一原凭证禁止二次回迁。
 */
export function rollbackWalletMigration(c: CityService, body: Record<string, unknown>): WalletMigrationReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const voucherId = typeof body.voucher_id === 'string' ? body.voucher_id.trim() : '';
  const m = ROLLBACK_VOUCHER_RE.exec(voucherId);
  if (!m) {
    throw cityBadRequest('voucher_id 必须匹配 wallet-migration-rollback:<epoch>:<actor_id>。', 'bad_voucher_id');
  }
  const voucherEpoch = m[1]!;
  const voucherActor = m[2]!;
  const origVoucherId = typeof body.orig_voucher_id === 'string' ? body.orig_voucher_id.trim() : '';
  const om = MIGRATION_VOUCHER_RE.exec(origVoucherId);
  if (!om) {
    throw cityBadRequest('orig_voucher_id 必须匹配原迁移凭证 wallet-migration:<epoch>:<actor_id>。', 'bad_orig_voucher_id');
  }
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  if (actorId !== voucherActor || actorId !== om[2]) {
    throw cityBadRequest('actor_id 必须与回迁凭证及原迁移凭证中的室友标识一致。', 'bad_actor_id');
  }
  const amountYen = body.amount_yen;
  if (!isSafeInt(amountYen) || amountYen < 0 || amountYen > MAX_MIGRATION_YEN) {
    throw cityBadRequest(`amount_yen 必须是 0 到 ${MAX_MIGRATION_YEN} 之间的整数空币。`, 'bad_amount');
  }

  const contentHash = sha256(
    stableStringify({
      direction: 'rollback',
      voucher_id: voucherId,
      epoch: voucherEpoch,
      orig_voucher_id: origVoucherId,
      actor_id: actorId,
      amount_yen: amountYen,
    }),
  );

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM wallet_migration_vouchers WHERE voucher_id = ?', voucherId);
    if (existing) {
      if (existing.direction !== 'rollback' || existing.status !== 'applied' || existing.payload_hash !== contentHash) {
        throw cityConflict('同一个回迁凭证不能用于不同的载荷内容。', 'voucher_conflict', { voucher_id: voucherId });
      }
      c.metrics.replays++;
      return {
        ...parseJson<WalletMigrationReceipt>(existing.response_json as string, {} as WalletMigrationReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ voucher_id: string }>('SELECT voucher_id FROM wallet_migration_vouchers WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的迁移凭证。', 'request_conflict', { voucher_id: byReq.voucher_id });
      }
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const orig = c.db.get<Row>(
      "SELECT * FROM wallet_migration_vouchers WHERE voucher_id = ? AND direction = 'credit' AND status = 'applied' AND actor_id = ?",
      origVoucherId,
      member.actor_id,
    );
    if (!orig) {
      throw new CityError('NOT_FOUND', '找不到对应的已入账原迁移凭证。', 'no_such_voucher', { orig_voucher_id: origVoucherId });
    }
    const priorRollback = c.db.get<{ voucher_id: string }>(
      "SELECT voucher_id FROM wallet_migration_vouchers WHERE orig_voucher_id = ? AND direction = 'rollback' AND status = 'applied'",
      origVoucherId,
    );
    if (priorRollback) {
      throw cityConflict('原迁移凭证已经完成回迁，不能重复反向搬迁。', 'already_rolled_back', {
        rollback_voucher_id: priorRollback.voucher_id,
      });
    }

    const cur = houseWalletStateOf(c, member.actor_id)!;
    if ((cur.status !== 'migrated' && cur.status !== 'rollback_frozen') || cur.migrated_voucher_id !== origVoucherId) {
      throw cityConflict('该室友当前不处于对应原迁移凭证的已迁状态，无法回迁。', 'wallet_not_migrated', {
        status: cur.status,
        migrated_voucher_id: cur.migrated_voucher_id,
      });
    }

    const blockers = findRollbackBlockers(c, member.actor_id, member.resident_id);
    if (blockers.length > 0) {
      throw cityConflict('存在未结清的访问、订单、冻结或金融/托管义务，拒绝回迁且不抹除任何余额或债权。', 'unsettled_obligations', {
        blockers,
      });
    }

    const acctId = purseOf(member.resident_id);
    const w = walletOfAccount(c, acctId);
    if (w.held !== 0) {
      throw cityConflict('个人账户存在未解冻金额，拒绝回迁。', 'unsettled_obligations', { held_yen: w.held });
    }
    if (w.balance !== amountYen) {
      throw cityConflict('回迁金额与当前城里实际可退余额不符，须按实际余额而非迁移快照退回。', 'rollback_amount_mismatch', {
        expected_refundable_yen: w.balance,
        held_yen: w.held,
        requested_yen: amountYen,
      });
    }

    const now = c.now();
    ensureSystemAccounts(c);
    ensurePurse(c, member.resident_id);
    ledger(
      c,
      voucherId,
      'wallet_migration_rollback',
      '钱包回迁',
      [
        [acctId, -amountYen],
        [BRIDGE_WALLET_MIGRATION, amountYen],
      ],
      null,
    );
    const txRow = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', voucherId);
    const ledgerTxId = txRow ? Number(txRow.transaction_id) : null;

    c.db.run(
      `UPDATE house_wallet_states
       SET status = 'rolled_back',
           frozen_at = NULL,
           freeze_reason = NULL,
           rolled_back_voucher_id = ?,
           rolled_back_at = ?,
           updated_at = ?
       WHERE actor_id = ?`,
      voucherId,
      now,
      now,
      member.actor_id,
    );

    const receipt: WalletMigrationReceipt = {
      voucher_id: voucherId,
      ...(requestId ? { request_id: requestId } : {}),
      direction: 'rollback',
      status: 'applied',
      epoch: voucherEpoch,
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: acctId,
      counterparty_account: BRIDGE_WALLET_MIGRATION,
      amount_yen: amountYen,
      orig_voucher_id: origVoucherId,
      payload_hash: contentHash,
      ledger_tx_id: ledgerTxId,
      wallet: walletProjectionOf(c, member.resident_id, now),
      migrated: false,
      applied_at_ms: now,
    };

    c.db.run(
      `INSERT INTO wallet_migration_vouchers(
         voucher_id, request_id, direction, status, epoch, actor_id, resident_id,
         amount_yen, orig_voucher_id, payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      voucherId,
      requestId,
      'rollback',
      'applied',
      voucherEpoch,
      member.actor_id,
      member.resident_id,
      amountYen,
      origVoucherId,
      contentHash,
      ledgerTxId,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/** 按凭证号只读查询迁移/回迁/撤销凭证状态；查不到返回 404 no_such_voucher（超时恢复用）。 */
export function getMigrationVoucher(c: CityService, rawVoucherId: string): WalletMigrationReceipt {
  assertWalletMigrationReady(c);
  const voucherId = rawVoucherId.trim();
  if (!voucherId || (!MIGRATION_VOUCHER_RE.test(voucherId) && !ROLLBACK_VOUCHER_RE.test(voucherId))) {
    throw cityBadRequest('voucher_id 格式不合法。', 'bad_voucher_id');
  }
  const row = c.db.get<Row>('SELECT response_json FROM wallet_migration_vouchers WHERE voucher_id = ?', voucherId);
  if (!row) {
    throw new CityError('NOT_FOUND', '城里没有这笔迁移凭证记录。', 'no_such_voucher');
  }
  return parseJson<WalletMigrationReceipt>(row.response_json as string, {} as WalletMigrationReceipt);
}

// ───────────────────────── 零花钱入账（sys:house_allowance） ─────────────────────────

/**
 * 已迁室友月度零花钱入账：sys:house_allowance -> acct:<resident_id>。
 * 幂等键沿用内核原周期键 allowance:<YYYY-MM>:<actor_id>；同键同额重放，同键不同额 409 allowance_conflict。
 */
export function creditHouseAllowance(c: CityService, body: Record<string, unknown>): HouseAllowanceReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const cycleKey = typeof body.cycle_key === 'string' ? body.cycle_key.trim() : '';
  const m = ALLOWANCE_CYCLE_KEY_RE.exec(cycleKey);
  if (!m) {
    throw cityBadRequest('cycle_key 必须匹配 allowance:<YYYY-MM>:<actor_id>。', 'bad_cycle_key');
  }
  const cycleActor = m[3]!;
  if (cycleActor === 'house') {
    throw cityBadRequest('家用账户（house）零花钱留在内核发放，不走城市零花钱入账接口。', 'bad_actor_id');
  }
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  if (actorId !== cycleActor) {
    throw cityBadRequest('actor_id 必须与 cycle_key 中的室友标识一致。', 'bad_actor_id');
  }
  const amountYen = body.amount_yen;
  if (!isSafeInt(amountYen) || amountYen < 1 || amountYen > MAX_ALLOWANCE_YEN) {
    throw cityBadRequest(`amount_yen 必须是 1 到 ${MAX_ALLOWANCE_YEN} 之间的整数空币。`, 'bad_amount');
  }
  const label =
    typeof body.label === 'string' && body.label.trim()
      ? [...sanitizeSingleLineText(sanitizeUserText(body.label.trim()))].slice(0, 40).join('')
      : '月度零花钱';

  const contentHash = sha256(
    stableStringify({
      cycle_key: cycleKey,
      actor_id: actorId,
      amount_yen: amountYen,
    }),
  );

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM house_allowance_receipts WHERE cycle_key = ?', cycleKey);
    if (existing) {
      if (existing.payload_hash !== contentHash) {
        throw cityConflict('同一个零花钱周期键不能用于不同的金额或室友。', 'allowance_conflict', { cycle_key: cycleKey });
      }
      c.metrics.replays++;
      return {
        ...parseJson<HouseAllowanceReceipt>(existing.response_json as string, {} as HouseAllowanceReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ cycle_key: string }>('SELECT cycle_key FROM house_allowance_receipts WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的零花钱入账。', 'request_conflict', { cycle_key: byReq.cycle_key });
      }
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const st = houseWalletStateOf(c, member.actor_id)!;
    if (st.status === 'frozen' || st.status === 'rollback_frozen') {
      throw cityConflict('该室友钱包正在迁移或回迁冻结中，暂不接受零花钱入账。', 'wallet_frozen');
    }
    if (st.status !== 'migrated') {
      throw cityConflict('该室友钱包尚未迁入晴空都账本，零花钱仍应由内核本地发放。', 'wallet_not_migrated');
    }

    const now = c.now();
    ensureSystemAccounts(c);
    ensurePurse(c, member.resident_id);
    const acctId = purseOf(member.resident_id);
    ledger(
      c,
      cycleKey,
      'house_allowance',
      label,
      [
        [HOUSE_ALLOWANCE, -amountYen],
        [acctId, amountYen],
      ],
      null,
    );
    const txRow = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', cycleKey)!;
    const ledgerTxId = Number(txRow.transaction_id);

    const receipt: HouseAllowanceReceipt = {
      cycle_key: cycleKey,
      ...(requestId ? { request_id: requestId } : {}),
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: acctId,
      source_account: HOUSE_ALLOWANCE,
      amount_yen: amountYen,
      label,
      payload_hash: contentHash,
      ledger_tx_id: ledgerTxId,
      wallet: walletProjectionOf(c, member.resident_id, now),
      credited_at_ms: now,
    };

    c.db.run(
      `INSERT INTO house_allowance_receipts(
         cycle_key, request_id, actor_id, resident_id, amount_yen, payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?)`,
      cycleKey,
      requestId,
      member.actor_id,
      member.resident_id,
      amountYen,
      contentHash,
      ledgerTxId,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/** 按周期键只读查询零花钱入账回执（超时恢复用）。 */
export function getHouseAllowance(c: CityService, rawCycleKey: string): HouseAllowanceReceipt {
  assertWalletMigrationReady(c);
  const cycleKey = rawCycleKey.trim();
  if (!ALLOWANCE_CYCLE_KEY_RE.test(cycleKey)) {
    throw cityBadRequest('cycle_key 格式不合法。', 'bad_cycle_key');
  }
  const row = c.db.get<Row>('SELECT response_json FROM house_allowance_receipts WHERE cycle_key = ?', cycleKey);
  if (!row) {
    throw new CityError('NOT_FOUND', '城里没有这个周期键对应的零花钱入账记录。', 'no_such_allowance');
  }
  return parseJson<HouseAllowanceReceipt>(row.response_json as string, {} as HouseAllowanceReceipt);
}

// ───────────────────────── 住家个人消费与退款（幂等结算接口） ─────────────────────────

/** 已迁室友在住家场景的个人消费结算（acct:<resident_id> -> sys:shops，按 action_id 幂等）。 */
export function chargeHousePersonal(c: CityService, body: Record<string, unknown>): HousePersonalTxReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const actionId = typeof body.action_id === 'string' ? body.action_id.trim() : '';
  if (!ACTION_ID_RE.test(actionId)) {
    throw cityBadRequest('action_id 格式不合法（需要 4~160 位字母、数字或 -_.:）。', 'bad_action_id');
  }
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  const amountYen = body.amount_yen;
  if (!isSafeInt(amountYen) || amountYen < 1 || amountYen > MAX_PERSONAL_TX_YEN) {
    throw cityBadRequest(`amount_yen 必须是 1 到 ${MAX_PERSONAL_TX_YEN} 之间的整数空币。`, 'bad_amount');
  }
  const label =
    typeof body.label === 'string' && body.label.trim()
      ? [...sanitizeSingleLineText(sanitizeUserText(body.label.trim()))].slice(0, 40).join('')
      : '住家个人消费';
  const contentHash = sha256(stableStringify({ kind: 'charge', action_id: actionId, actor_id: actorId, amount_yen: amountYen }));

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM house_personal_tx_receipts WHERE action_id = ?', actionId);
    if (existing) {
      if (existing.kind !== 'charge' || existing.payload_hash !== contentHash) {
        throw cityConflict('同一个 action_id 不能用于不同的消费载荷。', 'request_conflict', { action_id: actionId });
      }
      c.metrics.replays++;
      return {
        ...parseJson<HousePersonalTxReceipt>(existing.response_json as string, {} as HousePersonalTxReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ action_id: string }>('SELECT action_id FROM house_personal_tx_receipts WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的住家消费。', 'request_conflict', { action_id: byReq.action_id });
      }
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const st = houseWalletStateOf(c, member.actor_id)!;
    if (st.status === 'frozen' || st.status === 'rollback_frozen') {
      throw cityConflict('该室友钱包处于冻结中，暂停个人新消费。', 'wallet_frozen');
    }
    if (st.status !== 'migrated') {
      throw cityConflict('该室友钱包尚未迁入晴空都账本。', 'wallet_not_migrated');
    }

    const now = c.now();
    ensureSystemAccounts(c);
    ensurePurse(c, member.resident_id);
    const acctId = purseOf(member.resident_id);
    const causeKey = `house_personal:charge:${actionId}`;
    ledger(
      c,
      causeKey,
      'house_personal_charge',
      label,
      [
        [acctId, -amountYen],
        [SHOPS, amountYen],
      ],
      null,
    );
    const txRow = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', causeKey)!;
    const ledgerTxId = Number(txRow.transaction_id);
    const receipt: HousePersonalTxReceipt = {
      action_id: actionId,
      ...(requestId ? { request_id: requestId } : {}),
      kind: 'charge',
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: acctId,
      counterparty_account: SHOPS,
      amount_yen: amountYen,
      label,
      payload_hash: contentHash,
      ledger_tx_id: ledgerTxId,
      wallet: walletProjectionOf(c, member.resident_id, now),
      settled_at_ms: now,
    };
    c.db.run(
      `INSERT INTO house_personal_tx_receipts(
         action_id, request_id, kind, actor_id, resident_id, amount_yen, orig_action_id, label,
         payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,'charge',?,?,?,NULL,?,?,?,?,?)`,
      actionId,
      requestId,
      member.actor_id,
      member.resident_id,
      amountYen,
      label,
      contentHash,
      ledgerTxId,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

/** 住家个人消费的幂等退款（sys:shops -> acct:<resident_id>，须引用原 charge action_id，累计退款不得超原扣款）。 */
export function refundHousePersonal(c: CityService, body: Record<string, unknown>): HousePersonalTxReceipt {
  const { requestId } = verifyOptionalRequestEnvelope(body);
  const actionId = typeof body.action_id === 'string' ? body.action_id.trim() : '';
  const origActionId = typeof body.orig_action_id === 'string' ? body.orig_action_id.trim() : '';
  if (!ACTION_ID_RE.test(actionId) || !ACTION_ID_RE.test(origActionId)) {
    throw cityBadRequest('action_id 和 orig_action_id 必须是有效的标识。', 'bad_action_id');
  }
  const actorId = typeof body.actor_id === 'string' ? body.actor_id.trim() : '';
  const amountYen = body.amount_yen;
  if (!isSafeInt(amountYen) || amountYen < 1 || amountYen > MAX_PERSONAL_TX_YEN) {
    throw cityBadRequest(`amount_yen 必须是 1 到 ${MAX_PERSONAL_TX_YEN} 之间的整数空币。`, 'bad_amount');
  }
  const label =
    typeof body.label === 'string' && body.label.trim()
      ? [...sanitizeSingleLineText(sanitizeUserText(body.label.trim()))].slice(0, 40).join('')
      : '住家个人消费退款';
  const contentHash = sha256(
    stableStringify({ kind: 'refund', action_id: actionId, orig_action_id: origActionId, actor_id: actorId, amount_yen: amountYen }),
  );

  return c.commit(() => {
    assertWalletMigrationReady(c);
    const existing = c.db.get<Row>('SELECT * FROM house_personal_tx_receipts WHERE action_id = ?', actionId);
    if (existing) {
      if (existing.kind !== 'refund' || existing.payload_hash !== contentHash) {
        throw cityConflict('同一个 action_id 不能用于不同的退款载荷。', 'request_conflict', { action_id: actionId });
      }
      c.metrics.replays++;
      return {
        ...parseJson<HousePersonalTxReceipt>(existing.response_json as string, {} as HousePersonalTxReceipt),
        replayed: true as const,
      };
    }
    if (requestId) {
      const byReq = c.db.get<{ action_id: string }>('SELECT action_id FROM house_personal_tx_receipts WHERE request_id = ?', requestId);
      if (byReq) {
        throw cityConflict('这个 request_id 已用于另一笔不同的住家消费。', 'request_conflict', { action_id: byReq.action_id });
      }
    }

    c.assertRunning();
    const member = resolveHouseMemberByActor(c, actorId);
    const orig = c.db.get<Row>(
      "SELECT * FROM house_personal_tx_receipts WHERE action_id = ? AND kind = 'charge' AND actor_id = ?",
      origActionId,
      member.actor_id,
    );
    if (!orig) {
      throw new CityError('NOT_FOUND', '找不到对应的原住家个人消费记录。', 'no_such_transaction');
    }
    const alreadyRefunded = c.db.scalar(
      "SELECT COALESCE(SUM(amount_yen), 0) FROM house_personal_tx_receipts WHERE orig_action_id = ? AND kind = 'refund'",
      origActionId,
    );
    if (alreadyRefunded + amountYen > Number(orig.amount_yen)) {
      throw cityConflict('累计退款金额超过原消费金额。', 'refund_exceeds_charge', {
        original_yen: Number(orig.amount_yen),
        already_refunded_yen: alreadyRefunded,
        requested_yen: amountYen,
      });
    }

    const now = c.now();
    ensureSystemAccounts(c);
    ensurePurse(c, member.resident_id);
    const acctId = purseOf(member.resident_id);
    const causeKey = `house_personal:refund:${actionId}`;
    ledger(
      c,
      causeKey,
      'house_personal_refund',
      label,
      [
        [SHOPS, -amountYen],
        [acctId, amountYen],
      ],
      null,
    );
    const txRow = c.db.get<{ transaction_id: number }>('SELECT transaction_id FROM ledger_transactions WHERE cause_key = ?', causeKey)!;
    const ledgerTxId = Number(txRow.transaction_id);
    const receipt: HousePersonalTxReceipt = {
      action_id: actionId,
      ...(requestId ? { request_id: requestId } : {}),
      kind: 'refund',
      actor_id: member.actor_id,
      resident_id: member.resident_id,
      funding_account: acctId,
      counterparty_account: SHOPS,
      amount_yen: amountYen,
      orig_action_id: origActionId,
      label,
      payload_hash: contentHash,
      ledger_tx_id: ledgerTxId,
      wallet: walletProjectionOf(c, member.resident_id, now),
      settled_at_ms: now,
    };
    c.db.run(
      `INSERT INTO house_personal_tx_receipts(
         action_id, request_id, kind, actor_id, resident_id, amount_yen, orig_action_id, label,
         payload_hash, ledger_tx_id, response_json, created_at
       ) VALUES (?,?,'refund',?,?,?,?,?,?,?,?,?)`,
      actionId,
      requestId,
      member.actor_id,
      member.resident_id,
      amountYen,
      origActionId,
      label,
      contentHash,
      ledgerTxId,
      JSON.stringify(receipt),
      now,
    );
    return receipt;
  });
}

export function getHousePersonalTx(c: CityService, rawActionId: string): HousePersonalTxReceipt {
  assertWalletMigrationReady(c);
  const actionId = rawActionId.trim();
  if (!ACTION_ID_RE.test(actionId)) throw cityBadRequest('action_id 格式不合法。', 'bad_action_id');
  const row = c.db.get<Row>('SELECT response_json FROM house_personal_tx_receipts WHERE action_id = ?', actionId);
  if (!row) throw new CityError('NOT_FOUND', '找不到这笔住家个人消费记录。', 'no_such_transaction');
  return parseJson<HousePersonalTxReceipt>(row.response_json as string, {} as HousePersonalTxReceipt);
}

// ───────────────────────── 单户状态、账本流水与只读影子快照/回放 ─────────────────────────

/** 只读查询单户室友钱包状态、投影、迁移/回迁就绪度以及关联隔离账户。 */
export function describeHouseWallet(c: CityService, rawActorId: string): HouseWalletDescription {
  const member = resolveHouseMemberByActor(c, rawActorId);
  const st = houseWalletStateOf(c, member.actor_id)!;
  const fin = checkHouseFinanceEligibility(c, member.resident_id);
  const migrationBlockers = findMigrationBlockers(c, member.actor_id, member.resident_id);
  const rollbackBlockers = findRollbackBlockers(c, member.actor_id, member.resident_id);

  const isolatedAccounts = c.db
    .all<{ account_id: string; balance: number; held: number; visit_id: string; state: string | null }>(
      `SELECT a.account_id, a.balance, a.held, v.visit_id, v.state
       FROM visits v
       JOIN accounts a ON a.account_id = 'visit-house:' || v.visit_id
       WHERE v.actor_id = ?
       ORDER BY v.prepared_at DESC`,
      member.actor_id,
    )
    .map((r) => ({
      account_id: r.account_id,
      visit_id: r.visit_id,
      visit_state: r.state ?? null,
      balance_yen: Number(r.balance),
      held_yen: Number(r.held),
    }));

  return {
    actor_id: member.actor_id,
    resident_id: member.resident_id,
    funding_account: purseOf(member.resident_id),
    migration_status: st.status,
    migrated: st.status === 'migrated',
    frozen: st.status === 'frozen' || st.status === 'rollback_frozen',
    finance_eligible: fin.eligible,
    ...(!fin.eligible ? { finance_block_reason: fin.reason } : {}),
    migrated_epoch: st.migrated_epoch,
    migrated_voucher_id: st.migrated_voucher_id,
    migrated_at_ms: st.migrated_at,
    frozen_at_ms: st.frozen_at,
    freeze_reason: st.freeze_reason,
    rolled_back_voucher_id: st.rolled_back_voucher_id,
    rolled_back_at_ms: st.rolled_back_at,
    wallet: walletProjectionOf(c, member.resident_id),
    readiness: {
      can_migrate: st.status !== 'migrated' && st.status !== 'rollback_frozen' && migrationBlockers.length === 0,
      can_rollback: (st.status === 'migrated' || st.status === 'rollback_frozen') && rollbackBlockers.length === 0,
      migration_blockers: migrationBlockers,
      rollback_blockers: rollbackBlockers,
    },
    isolated_visit_accounts: isolatedAccounts,
  };
}

/** 只读按 entry_id 升序拉取某位室友个人账户的账本分录，供内核逐笔对账与投影同步。 */
export function readHouseWalletLedger(
  c: CityService,
  rawActorId: string,
  afterEntryId = 0,
  limit = 50,
): {
  actor_id: string;
  resident_id: string;
  funding_account: string;
  wallet: WalletProjection;
  entries: {
    entry_id: number;
    transaction_id: number;
    cause_key: string;
    kind: string;
    label: string;
    delta: number;
    visit_id: string | null;
    created_at_ms: number;
  }[];
  next_after_entry_id: number;
  more: boolean;
} {
  if (!isSafeInt(afterEntryId) || afterEntryId < 0) throw cityBadRequest('after_entry_id 必须是非负整数。', 'bad_after_entry_id');
  if (!isSafeInt(limit) || limit < 1 || limit > 200) throw cityBadRequest('limit 必须是 1 到 200 之间的整数。', 'bad_limit');
  const member = resolveHouseMemberByActor(c, rawActorId);
  const acctId = purseOf(member.resident_id);
  const rows = c.db.all<Row>(
    `SELECT e.entry_id, e.transaction_id, t.cause_key, t.kind, t.label, e.delta, t.visit_id, t.created_at
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
     WHERE e.account_id = ? AND e.entry_id > ?
     ORDER BY e.entry_id ASC
     LIMIT ?`,
    acctId,
    afterEntryId,
    limit + 1,
  );
  const more = rows.length > limit;
  const entries = rows.slice(0, limit).map((r) => ({
    entry_id: Number(r.entry_id),
    transaction_id: Number(r.transaction_id),
    cause_key: String(r.cause_key),
    kind: String(r.kind),
    label: String(r.label),
    delta: Number(r.delta),
    visit_id: r.visit_id ? String(r.visit_id) : null,
    created_at_ms: Number(r.created_at),
  }));
  const nextAfter = entries.length > 0 ? entries[entries.length - 1]!.entry_id : afterEntryId;
  return {
    actor_id: member.actor_id,
    resident_id: member.resident_id,
    funding_account: acctId,
    wallet: walletProjectionOf(c, member.resident_id),
    entries,
    next_after_entry_id: nextAfter,
    more,
  };
}

// ───────────────────────── 对账：迁移来源 & 零花钱账户 ─────────────────────────

export function walletMigrationReconcileSummary(c: CityService): WalletMigrationReconcileSummary {
  const bridgeBal = accountBalance(c, BRIDGE_WALLET_MIGRATION);
  if (!hasWalletMigrationTables(c)) {
    return {
      applied_credits: 0,
      applied_rollbacks: 0,
      revoked_vouchers: 0,
      credited_yen: 0,
      rolled_back_yen: 0,
      net_migrated_yen: 0,
      bridge_balance_yen: bridgeBal,
    };
  }
  const rows = c.db.all<{ direction: string; status: string; amount_yen: number }>(
    'SELECT direction, status, amount_yen FROM wallet_migration_vouchers',
  );
  let appliedCredits = 0;
  let appliedRollbacks = 0;
  let revokedVouchers = 0;
  let creditedYen = 0;
  let rolledBackYen = 0;
  for (const r of rows) {
    if (r.status === 'revoked') {
      revokedVouchers++;
      continue;
    }
    if (r.direction === 'credit') {
      appliedCredits++;
      creditedYen += Number(r.amount_yen);
    } else if (r.direction === 'rollback') {
      appliedRollbacks++;
      rolledBackYen += Number(r.amount_yen);
    }
  }
  return {
    applied_credits: appliedCredits,
    applied_rollbacks: appliedRollbacks,
    revoked_vouchers: revokedVouchers,
    credited_yen: creditedYen,
    rolled_back_yen: rolledBackYen,
    net_migrated_yen: creditedYen - rolledBackYen,
    bridge_balance_yen: bridgeBal,
  };
}

export function houseAllowanceReconcileSummary(c: CityService): HouseAllowanceReconcileSummary {
  const acctBal = accountBalance(c, HOUSE_ALLOWANCE);
  if (!hasWalletMigrationTables(c)) {
    return { total_receipts: 0, total_credited_yen: 0, account_balance_yen: acctBal };
  }
  const totalReceipts = c.db.scalar('SELECT COUNT(*) FROM house_allowance_receipts');
  const totalCredited = c.db.scalar('SELECT COALESCE(SUM(amount_yen), 0) FROM house_allowance_receipts');
  return {
    total_receipts: totalReceipts,
    total_credited_yen: totalCredited,
    account_balance_yen: acctBal,
  };
}

/** 核对迁移凭证表与专用桥接账户 bridge:house-wallet-migration（含单笔借贷平衡、扣除已验证回迁、无孤儿/误用分录）。 */
export function checkWalletMigrationReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): WalletMigrationReconcileSummary {
  const summary = walletMigrationReconcileSummary(c);
  const migAcct = c.db.get<{ balance: number; held: number }>(
    'SELECT balance, held FROM accounts WHERE account_id = ?',
    BRIDGE_WALLET_MIGRATION,
  );
  if (migAcct && Number(migAcct.held) !== 0) {
    err('wallet_migration_held_nonzero', { account_id: BRIDGE_WALLET_MIGRATION, held: Number(migAcct.held) });
  }
  const misuse = c.db.all<{ cause_key: string; kind: string }>(
    `SELECT t.cause_key, t.kind
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
     WHERE e.account_id = ? AND t.kind NOT IN ('wallet_migration_in', 'wallet_migration_rollback')`,
    BRIDGE_WALLET_MIGRATION,
  );
  for (const m of misuse) {
    err('wallet_migration_account_misuse', { cause_key: m.cause_key, kind: m.kind });
  }

  if (!hasWalletMigrationTables(c)) {
    for (const tx of c.db.all<{ cause_key: string; kind: string }>(
      "SELECT cause_key, kind FROM ledger_transactions WHERE kind IN ('wallet_migration_in', 'wallet_migration_rollback')",
    )) {
      err('wallet_migration_orphan_ledger', { cause_key: tx.cause_key, kind: tx.kind });
    }
    if (summary.bridge_balance_yen !== 0) {
      err('wallet_migration_balance_mismatch', { expected: 0, found: summary.bridge_balance_yen });
    }
    return summary;
  }

  const vouchers = c.db.all<Row>('SELECT * FROM wallet_migration_vouchers ORDER BY created_at, voucher_id');
  const expectedCauses = new Set<string>();
  let creditedYen = 0;
  let rolledBackYen = 0;

  for (const v of vouchers) {
    const voucherId = String(v.voucher_id);
    const amount = Number(v.amount_yen);
    const acctId = purseOf(String(v.resident_id));
    if (v.status === 'revoked') {
      if (c.db.get('SELECT 1 AS x FROM ledger_transactions WHERE cause_key = ?', voucherId)) {
        err('wallet_migration_revoked_has_ledger', { voucher_id: voucherId });
      }
      continue;
    }
    expectedCauses.add(voucherId);
    const expectedKind = v.direction === 'credit' ? 'wallet_migration_in' : 'wallet_migration_rollback';
    const tx = c.db.get<{ transaction_id: number; kind: string }>(
      'SELECT transaction_id, kind FROM ledger_transactions WHERE cause_key = ?',
      voucherId,
    );
    if (!tx || tx.kind !== expectedKind) {
      err('wallet_migration_ledger_missing', { voucher_id: voucherId, expected_kind: expectedKind, found: tx ?? null });
      continue;
    }
    const entries = c.db.all<{ account_id: string; delta: number }>(
      'SELECT account_id, delta FROM ledger_entries WHERE transaction_id = ?',
      tx.transaction_id,
    );
    const sum = entries.reduce((acc, e) => acc + Number(e.delta), 0);
    const bridgeLeg = entries.filter((e) => e.account_id === BRIDGE_WALLET_MIGRATION).reduce((a, e) => a + Number(e.delta), 0);
    const resLeg = entries.filter((e) => e.account_id === acctId).reduce((a, e) => a + Number(e.delta), 0);
    const otherLegs = entries.filter((e) => e.account_id !== BRIDGE_WALLET_MIGRATION && e.account_id !== acctId);
    if (v.direction === 'credit') {
      creditedYen += amount;
      if (sum !== 0 || otherLegs.length > 0 || bridgeLeg !== -amount || resLeg !== amount) {
        err('wallet_migration_entry_mismatch', {
          voucher_id: voucherId,
          direction: 'credit',
          expected_bridge: -amount,
          found_bridge: bridgeLeg,
          expected_resident: amount,
          found_resident: resLeg,
          other_legs: otherLegs.length,
        });
      }
    } else {
      rolledBackYen += amount;
      if (sum !== 0 || otherLegs.length > 0 || bridgeLeg !== amount || resLeg !== -amount) {
        err('wallet_migration_entry_mismatch', {
          voucher_id: voucherId,
          direction: 'rollback',
          expected_bridge: amount,
          found_bridge: bridgeLeg,
          expected_resident: -amount,
          found_resident: resLeg,
          other_legs: otherLegs.length,
        });
      }
      if (!v.orig_voucher_id) {
        err('wallet_migration_rollback_missing_orig', { voucher_id: voucherId });
      }
    }
  }

  for (const tx of c.db.all<{ cause_key: string; kind: string }>(
    "SELECT cause_key, kind FROM ledger_transactions WHERE kind IN ('wallet_migration_in', 'wallet_migration_rollback')",
  )) {
    if (!expectedCauses.has(tx.cause_key)) {
      err('wallet_migration_orphan_ledger', { cause_key: tx.cause_key, kind: tx.kind });
    }
  }

  const expectedBridgeBalance = -(creditedYen - rolledBackYen);
  if (summary.bridge_balance_yen !== expectedBridgeBalance) {
    err('wallet_migration_balance_mismatch', {
      expected: expectedBridgeBalance,
      found: summary.bridge_balance_yen,
      credited_yen: creditedYen,
      rolled_back_yen: rolledBackYen,
    });
  }
  return summary;
}

/** 核对零花钱回执表与发行账户 sys:house_allowance（余额等于累计发放之负、无孤儿/误用分录、无冻结）。 */
export function checkHouseAllowanceReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): HouseAllowanceReconcileSummary {
  const summary = houseAllowanceReconcileSummary(c);
  const alwAcct = c.db.get<{ balance: number; held: number }>(
    'SELECT balance, held FROM accounts WHERE account_id = ?',
    HOUSE_ALLOWANCE,
  );
  if (alwAcct && Number(alwAcct.held) !== 0) {
    err('house_allowance_held_nonzero', { account_id: HOUSE_ALLOWANCE, held: Number(alwAcct.held) });
  }
  const misuse = c.db.all<{ cause_key: string; kind: string }>(
    `SELECT t.cause_key, t.kind
     FROM ledger_entries e
     JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
     WHERE e.account_id = ? AND t.kind <> 'house_allowance'`,
    HOUSE_ALLOWANCE,
  );
  for (const m of misuse) {
    err('house_allowance_account_misuse', { cause_key: m.cause_key, kind: m.kind });
  }

  if (!hasWalletMigrationTables(c)) {
    for (const tx of c.db.all<{ cause_key: string }>(
      "SELECT cause_key FROM ledger_transactions WHERE kind = 'house_allowance'",
    )) {
      err('house_allowance_orphan_ledger', { cause_key: tx.cause_key });
    }
    if (summary.account_balance_yen !== 0) {
      err('house_allowance_balance_mismatch', { expected: 0, found: summary.account_balance_yen });
    }
    return summary;
  }

  const receipts = c.db.all<Row>('SELECT * FROM house_allowance_receipts ORDER BY created_at, cycle_key');
  const expectedCauses = new Set<string>();
  let totalCredited = 0;

  for (const r of receipts) {
    const cycleKey = String(r.cycle_key);
    const amount = Number(r.amount_yen);
    const acctId = purseOf(String(r.resident_id));
    expectedCauses.add(cycleKey);
    totalCredited += amount;
    const tx = c.db.get<{ transaction_id: number; kind: string }>(
      'SELECT transaction_id, kind FROM ledger_transactions WHERE cause_key = ?',
      cycleKey,
    );
    if (!tx || tx.kind !== 'house_allowance') {
      err('house_allowance_ledger_missing', { cycle_key: cycleKey, found: tx ?? null });
      continue;
    }
    const entries = c.db.all<{ account_id: string; delta: number }>(
      'SELECT account_id, delta FROM ledger_entries WHERE transaction_id = ?',
      tx.transaction_id,
    );
    const sum = entries.reduce((a, e) => a + Number(e.delta), 0);
    const alwLeg = entries.filter((e) => e.account_id === HOUSE_ALLOWANCE).reduce((a, e) => a + Number(e.delta), 0);
    const resLeg = entries.filter((e) => e.account_id === acctId).reduce((a, e) => a + Number(e.delta), 0);
    const otherLegs = entries.filter((e) => e.account_id !== HOUSE_ALLOWANCE && e.account_id !== acctId);
    if (sum !== 0 || otherLegs.length > 0 || alwLeg !== -amount || resLeg !== amount) {
      err('house_allowance_entry_mismatch', {
        cycle_key: cycleKey,
        expected_source: -amount,
        found_source: alwLeg,
        expected_resident: amount,
        found_resident: resLeg,
        other_legs: otherLegs.length,
      });
    }
  }

  for (const tx of c.db.all<{ cause_key: string }>(
    "SELECT cause_key FROM ledger_transactions WHERE kind = 'house_allowance'",
  )) {
    if (!expectedCauses.has(tx.cause_key)) {
      err('house_allowance_orphan_ledger', { cause_key: tx.cause_key });
    }
  }

  const expectedBalance = -totalCredited;
  if (summary.account_balance_yen !== expectedBalance || summary.account_balance_yen > 0) {
    err('house_allowance_balance_mismatch', {
      expected: expectedBalance,
      found: summary.account_balance_yen,
    });
  }
  return summary;
}

/**
 * 纯只读全量账本回放校验：
 * 从 entry_id = 1 重放至末尾，核对每笔交易借贷平衡、每个居民账户与家用隔离账户每一步均非负、
 * 且最终重放余额与 accounts.balance 逐户一致。不写库，可直接在生产库副本上运行。
 */
export function replayWalletLedgerCheck(c: CityService): WalletReplayResult {
  const findings: WalletReplayFinding[] = [];
  const accountKinds = new Map<string, string>();
  const actualBalances = new Map<string, number>();
  const runningBalances = new Map<string, number>();

  for (const row of c.db.all<{ account_id: string; kind: string; balance: number }>(
    'SELECT account_id, kind, balance FROM accounts',
  )) {
    accountKinds.set(row.account_id, row.kind);
    actualBalances.set(row.account_id, Number(row.balance));
    runningBalances.set(row.account_id, 0);
  }

  const txs = c.db.all<{ transaction_id: number; cause_key: string; kind: string }>(
    'SELECT transaction_id, cause_key, kind FROM ledger_transactions ORDER BY transaction_id ASC',
  );
  const entries = c.db.all<{ entry_id: number; transaction_id: number; account_id: string; delta: number }>(
    'SELECT entry_id, transaction_id, account_id, delta FROM ledger_entries ORDER BY transaction_id ASC, entry_id ASC',
  );

  const byTx = new Map<number, { entry_id: number; account_id: string; delta: number }[]>();
  for (const e of entries) {
    const list = byTx.get(Number(e.transaction_id)) ?? [];
    list.push({ entry_id: Number(e.entry_id), account_id: e.account_id, delta: Number(e.delta) });
    byTx.set(Number(e.transaction_id), list);
  }

  for (const tx of txs) {
    const txEntries = byTx.get(Number(tx.transaction_id)) ?? [];
    let txSum = 0;
    const txNet = new Map<string, number>();
    for (const e of txEntries) {
      txSum += e.delta;
      txNet.set(e.account_id, (txNet.get(e.account_id) ?? 0) + e.delta);
    }
    if (txSum !== 0) {
      findings.push({
        code: 'replay_tx_imbalance',
        detail: { transaction_id: Number(tx.transaction_id), cause_key: tx.cause_key, sum: txSum },
      });
    }
    for (const [acctId, delta] of txNet) {
      const next = (runningBalances.get(acctId) ?? 0) + delta;
      runningBalances.set(acctId, next);
      const kind = accountKinds.get(acctId);
      if ((kind === 'resident' || isVisitHouseAccount(acctId)) && next < 0) {
        findings.push({
          code: 'replay_negative_balance',
          detail: { transaction_id: Number(tx.transaction_id), cause_key: tx.cause_key, account_id: acctId, balance: next },
        });
      }
    }
  }

  for (const [acctId, actual] of actualBalances) {
    const replayed = runningBalances.get(acctId) ?? 0;
    if (replayed !== actual) {
      findings.push({
        code: 'replay_balance_mismatch',
        detail: { account_id: acctId, replayed, actual },
      });
    }
  }

  return {
    ok: findings.length === 0,
    transactions_checked: txs.length,
    entries_checked: entries.length,
    accounts_checked: actualBalances.size,
    findings,
  };
}

/**
 * 纯只读影子核对快照（方案「对账、切换与回滚」第 1 条）：
 * 列出账户余额/冻结、非终态访问、迟到退款、未决外卖/邀约、事件游标、逐户迁移就绪度，
 * 并跑一次不落库的 evaluateReconcile（可选全量回放 replayWalletLedgerCheck）。绝不写入任何表。
 */
export function inspectWalletShadowSnapshot(
  c: CityService,
  opts: { actorId?: string; includeReplay?: boolean } = {},
) {
  const filterActor = opts.actorId?.trim() || null;
  const members = filterActor
    ? [resolveHouseMemberByActor(c, filterActor)]
    : c.db.all<{ actor_id: string; resident_id: string }>('SELECT actor_id, resident_id FROM house_members ORDER BY actor_id');

  const memberSnapshots = members.map((m) => {
    const desc = describeHouseWallet(c, m.actor_id);
    const nonTerminalVisits = c.db
      .all<Row>(
        `SELECT visit_id, resident_id, state, carry_yen, purse_final_yen, plan_json, prepared_at, settled_at
         FROM visits
         WHERE actor_id = ? AND state IN ('prepared','active','returning','settling','settled','reconcile')
         ORDER BY prepared_at ASC`,
        m.actor_id,
      )
      .map((v) => {
        const fb = visitFundingOf(c, { visit_id: String(v.visit_id), resident_id: String(v.resident_id), plan_json: String(v.plan_json) });
        return {
          visit_id: String(v.visit_id),
          state: String(v.state),
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
          carry_yen: Number(v.carry_yen),
          purse_final_yen: v.purse_final_yen === null ? null : Number(v.purse_final_yen),
        };
      });
    const lateRefunds = c.db
      .all<Row>(
        `SELECT t.transaction_id, t.cause_key, t.visit_id, e.account_id, e.delta, t.created_at
         FROM ledger_transactions t
         JOIN ledger_entries e ON e.transaction_id = t.transaction_id
         JOIN visits v ON v.visit_id = t.visit_id
         WHERE v.actor_id = ? AND t.kind = 'order_refund' AND e.account_id = ?
         ORDER BY t.transaction_id ASC`,
        m.actor_id,
        BRIDGE,
      )
      .map((r) => ({
        transaction_id: Number(r.transaction_id),
        cause_key: String(r.cause_key),
        visit_id: String(r.visit_id),
        bridge_delta_yen: Number(r.delta),
        created_at_ms: Number(r.created_at),
      }));
    const pendingOrders = c.db
      .all<Row>(
        "SELECT order_id, resident_id, visit_id, sku, yen, created_at FROM orders WHERE resident_id = ? AND status = 'pending' ORDER BY created_at ASC",
        m.resident_id,
      )
      .map((o) => {
        const fb = orderFundingOf(c, {
          order_id: String(o.order_id),
          resident_id: String(o.resident_id),
          visit_id: o.visit_id ? String(o.visit_id) : null,
          sku: String(o.sku),
        });
        return {
          order_id: String(o.order_id),
          visit_id: o.visit_id ? String(o.visit_id) : null,
          yen: Number(o.yen),
          funding_mode: fb.funding_mode,
          payer: fb.payer,
          funding_account: fb.funding_account,
        };
      });
    const pendingTakeouts = tableExists(c, 'takeout_orders')
      ? c.db
          .all<Row>(
            "SELECT takeout_id, resident_id, payer, total_yen, status, eta_ms FROM takeout_orders WHERE actor_id = ? AND status = 'pending' ORDER BY created_at ASC",
            m.actor_id,
          )
          .map((tko) => {
            const fb = takeoutFundingOf(c, {
              takeout_id: String(tko.takeout_id),
              resident_id: String(tko.resident_id),
              payer: tko.payer as 'house' | 'self',
            });
            return {
              takeout_id: String(tko.takeout_id),
              payer: tko.payer,
              funding_mode: fb.funding_mode,
              funding_account: fb.funding_account,
              total_yen: Number(tko.total_yen),
              eta_ms: Number(tko.eta_ms),
            };
          })
      : [];
    const openReservations = tableExists(c, 'reservations')
      ? c.db
          .all<Row>(
            "SELECT reservation_id, owner_id, status, mode, start_at FROM reservations WHERE resident_id = ? AND status IN ('held','confirmed','kept') ORDER BY start_at ASC",
            m.resident_id,
          )
          .map((rv) => ({
            reservation_id: String(rv.reservation_id),
            owner_id: String(rv.owner_id),
            status: String(rv.status),
            mode: String(rv.mode),
            start_at_ms: Number(rv.start_at),
          }))
      : [];
    const pendingGifts = tableExists(c, 'owner_gift_orders')
      ? c.db
          .all<Row>(
            "SELECT gift_id, owner_id, price_yen, deliver, deliver_at FROM owner_gift_orders WHERE resident_id = ? AND status = 'pending' ORDER BY deliver_at ASC",
            m.resident_id,
          )
          .map((g) => ({
            gift_id: String(g.gift_id),
            owner_id: String(g.owner_id),
            price_yen: Number(g.price_yen),
            deliver: String(g.deliver),
            deliver_at_ms: Number(g.deliver_at),
          }))
      : [];

    return {
      ...desc,
      balance_yen: desc.wallet.balance_yen,
      held_yen: desc.wallet.held_yen,
      non_terminal_visits: nonTerminalVisits,
      late_refunds: lateRefunds,
      pending_orders: pendingOrders,
      pending_takeouts: pendingTakeouts,
      open_reservations: openReservations,
      pending_owner_gifts: pendingGifts,
    };
  });

  const systemAccounts = SYSTEM_ACCOUNTS.map((id) => {
    const w = walletOfAccount(c, id);
    return { account_id: id, balance_yen: w.balance, held_yen: w.held };
  });

  const cursors = {
    bridge_outbox_seq: c.db.scalar('SELECT COALESCE(MAX(seq), 0) FROM bridge_outbox'),
    house_inbox_seq: tableExists(c, 'house_inbox') ? c.db.scalar('SELECT COALESCE(MAX(seq), 0) FROM house_inbox') : 0,
    ledger_tx_id: c.db.scalar('SELECT COALESCE(MAX(transaction_id), 0) FROM ledger_transactions'),
    ledger_entry_id: c.db.scalar('SELECT COALESCE(MAX(entry_id), 0) FROM ledger_entries'),
  };

  const reconcile = evaluateReconcile(c);
  const replay = opts.includeReplay ? replayWalletLedgerCheck(c) : undefined;

  return {
    at_ms: c.now(),
    schema_version: c.db.userVersion(),
    finance_house_enabled: c.financeHouseEnabled,
    system_accounts: systemAccounts,
    cursors,
    members: memberSnapshots,
    reconcile,
    ...(replay ? { replay } : {}),
  };
}
