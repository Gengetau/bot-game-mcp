/**
 * 晴空都 V2.4 主人页（/city/owner 与 /city/api/owner/*）：
 * 零 AI 暴露的主人只读面板、独立会话（owner_sessions）、只读令牌（owner_tokens）与增量通知流。
 *
 * 安全红线：
 *  1. 严格只读：绝不调用 cityCommand / enterCity / touchPresence / clearMissedWakes 或修改任何世界状态；
 *     只维护 owner_sessions / owner_tokens 自身的鉴权生命周期。
 *  2. 严格隔离：
 *     - 只服务外来 bot（origin = 'external'）；小屋室友（origin = 'house' 或 city.house[].qqIds）、
 *       真人（origin = 'human' / kind = 'human'）、主人桥接主体（provider = 'owner-bridge'）与纯管理员密钥一律拒绝；
 *     - city_owner_session 与真人网页 city_session 分表分 Cookie 完全隔离；
 *     - 只读 owner_token（前缀 bgot_）仅能调用 GET /city/api/owner/now 与 GET /city/api/owner/notify；
 *     - 跨居民零越权：每条查询严格限定当前绑定 identity_id / resident_id，通知游标经 HMAC 绑定 resident_id。
 *  3. 零明文落库与零回显：
 *     - MCP 密钥仅在内存内恒定时间比对，库内只存 keyed HMAC 指纹（key_fingerprint）；
 *     - 会话与只读令牌库内只存 SHA-256 哈希（token_hash），只读令牌仅在生成/轮换响应中显示一次；
 *     - MCP 密钥作废或轮换后，关联的所有主人会话与只读令牌即刻失效。
 */
import { wearingName } from './wardrobe.js';
import { contentIsHidden } from './moderation.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from '../core/ids.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localToUtc, nextDate } from '../core/time.js';
import type { VerifiedBotKey } from '../mcp/auth.js';
import { findActivityDef } from './activity-catalog.js';
import { calendarActivityVisible } from './calendar.js';
import { activityOrJobName, projectRunningActivityForSelf, type ActivityResultPayload } from './activities.js';
import { selfBuffs } from './buffs.js';
import {
  area as areaById,
  findBridgeActivity,
  homePlace,
  itemName,
  itemType,
  place,
  publicPlace,
  residentialDistrict,
  resolvePublicPlaceInput,
  station as stationById,
} from './catalog.js';
import { CityError, cityBadRequest } from './errors.js';
import { formatKongbi } from './currency.js';
import { activeResidenceOf, hasHousingTables, residenceViewFor } from './housing.js';
import { formatHomeBoxItemSummary, homeBoxItems } from './housing-door.js';
import { ownerInboxViewFor, resolveAcquaintanceHandle } from './inbox.js';
import {
  activeLockerDepositsBySender,
  activeLockerDepositsForRecipient,
  heldItems,
  lockerItems,
  purseOf,
  wallet,
} from './ledger.js';
import {
  INTIMATE_LEDGER_NEUTRAL_LABEL,
  INTIMATE_PLACE_GENERALIZED,
  isIntimateActionLogRow,
  isIntimateActionPayload,
  isIntimateItem,
  isIntimateLedgerRow,
  isIntimatePlaceId,
  isIntimateReceiptResponse,
} from './owner-privacy.js';
import { actionDisplay, inboxText, ledgerLabel, notifyText, ownerText, statusText, type OwnerLanguage, type ActionRow } from './owner-text.js';
import { resolvePublicPlaceStill } from './owner-scenes.js';
import { projectOwnerManagementState } from './owner-manage.js';
import { isHouseIdentity, type CityPrincipal } from './residents.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { stampBookView } from './stamps.js';
import { sanitizeSingleLineText } from './text-view.js';
import { runningTrip, spendable, tripView } from './trips.js';
import { chatHistory, formatHeldItemSummary, formatLockerItemSummary } from './views.js';
import { weatherBrief } from './weather.js';

export { isIntimateItem } from './owner-privacy.js';

export const OWNER_SESSION_COOKIE = 'city_owner_session';
export const OWNER_TOKEN_PREFIX = 'bgot_';

export const OWNER_LOGIN_RATE_LIMIT = 10;
export const OWNER_LOGIN_RATE_WINDOW_MS = 60_000;
export const OWNER_LOGIN_MAX_CONSECUTIVE_FAILURES = 10;
export const OWNER_LOGIN_LOCKOUT_MS = 15 * 60_000;

/**
 * 值得通知主人的动态种类（按 V2-PLAN §5.8）：
 *  - chat（有人说话）、item_received（收到东西）、activity_finished（活动做完）、
 *    insufficient_funds（钱不够）、paused（被暂停）、letter_received（来信，V2.4b）、
 *    appointment_received（收到邀约，V2.6）、appointment_reminder（邀约提醒，V2.6）
 */
export const OWNER_NOTIFY_KINDS = [
  'chat',
  'item_received',
  'activity_finished',
  'insufficient_funds',
  'paused',
  'letter_received',
  'appointment_received',
  'appointment_reminder',
] as const;

export type OwnerNotifyKind = (typeof OWNER_NOTIFY_KINDS)[number];

/** 主人页向认证层请求 bot 密钥校验的最小抽象接口（Authenticator 原生实现，测试可轻量注入）。 */
export interface OwnerKeyVerifier {
  verifyBotKey(key: string | undefined | null): VerifiedBotKey | null;
  verifyActiveBotKey(identityId: string, predicate: (activeKey: string) => boolean): VerifiedBotKey | null;
  deriveActiveBotKeyFingerprint?(
    identityId: string,
    derive: (activeKey: string) => string,
  ): { verified: VerifiedBotKey; fingerprint: string } | null;
  getIssuedKeyMeta?(identityId: string): {
    id: string;
    name: string;
    owner?: string;
    scope?: 'all' | 'city';
    bio?: string;
    issuedBy: string;
    issuedAt: number;
  } | null;
  allIdentityNames?(): string[];
  allIdentityEntries?(): { id: string; name: string }[];
  updateIssuedName?(identityId: string, newName: string): boolean;
}

export interface OwnerAuthContext {
  kind: 'session' | 'token';
  tokenHash: string;
  keyFingerprint: string;
  expiresAtMs?: number;
  identity: { id: string; name: string };
  principal: CityPrincipal | null;
  resident: CityResident | null;
}

export interface OwnerTokenMeta {
  has_token: boolean;
  created_at_ms: number | null;
}

export interface OwnerNotificationItem {
  id: string;
  kind: OwnerNotifyKind;
  at_ms: number;
  summary: string;
  data: Record<string, unknown>;
  untrusted?: true;
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// ───────────────────────── 登录限流与连错锁定（按 IP） ─────────────────────────

interface IpLoginState {
  attempts: number[];
  consecutiveFailures: number;
  lockedUntil: number;
}

/**
 * 主人页登录按 IP 限流与连续失败锁定器：
 *  - 每 IP 每分钟最多 10 次登录请求；
 *  - 连续失败 10 次锁定 15 分钟（锁定期间即使用正确密钥也返回 429）；
 *  - 一次登录成功立即清零该 IP 的连续失败计数；
 *  - 时钟注入 c.now()，保证生产使用系统时钟、测试可用 FakeClock 精确验证窗口与解锁。
 */
export class OwnerLoginGuard {
  private readonly states = new Map<string, IpLoginState>();

  constructor(private readonly now: () => number) {}

  private pruneMap(now: number): void {
    if (this.states.size <= 5000) return;
    for (const [ip, st] of this.states) {
      const recent = st.attempts.filter((t) => t > now - OWNER_LOGIN_RATE_WINDOW_MS);
      if (recent.length === 0 && st.lockedUntil <= now && st.consecutiveFailures === 0) {
        this.states.delete(ip);
      } else {
        st.attempts = recent;
      }
    }
  }

  private getOrCreate(ip: string, now: number): IpLoginState {
    let st = this.states.get(ip);
    if (!st) {
      this.pruneMap(now);
      st = { attempts: [], consecutiveFailures: 0, lockedUntil: 0 };
      this.states.set(ip, st);
    }
    return st;
  }

  /** 在比对密钥之前检查锁定与每分钟次数限制，并记入本次尝试。 */
  checkAndConsume(ip: string): void {
    const now = this.now();
    const st = this.getOrCreate(ip, now);
    if (st.lockedUntil > now) {
      const retryAfterMs = Math.max(1000, st.lockedUntil - now);
      throw new CityError('RATE_LIMITED', '连续登录失败次数过多，请稍后再试。', 'owner_login_locked', {
        retryAfterMs,
        retry_at_ms: st.lockedUntil,
      });
    }
    if (st.lockedUntil > 0 && st.lockedUntil <= now) {
      st.lockedUntil = 0;
      st.consecutiveFailures = 0;
    }
    st.attempts = st.attempts.filter((t) => t > now - OWNER_LOGIN_RATE_WINDOW_MS);
    if (st.attempts.length >= OWNER_LOGIN_RATE_LIMIT) {
      const retryAfterMs = Math.max(1000, st.attempts[0]! + OWNER_LOGIN_RATE_WINDOW_MS - now);
      throw new CityError('RATE_LIMITED', '登录尝试太频繁，请一分钟后再试。', 'owner_login_rate_limited', {
        retryAfterMs,
        retry_at_ms: now + retryAfterMs,
      });
    }
    st.attempts.push(now);
  }

  /** 记录一次登录失败；连续达到 10 次立即触发 15 分钟锁定。 */
  recordFailure(ip: string): { locked: boolean; lockedUntil: number } {
    const now = this.now();
    const st = this.getOrCreate(ip, now);
    st.consecutiveFailures += 1;
    if (st.consecutiveFailures >= OWNER_LOGIN_MAX_CONSECUTIVE_FAILURES) {
      st.lockedUntil = now + OWNER_LOGIN_LOCKOUT_MS;
      st.consecutiveFailures = 0;
      return { locked: true, lockedUntil: st.lockedUntil };
    }
    return { locked: false, lockedUntil: 0 };
  }

  /** 登录成功：清零连续失败计数。 */
  recordSuccess(ip: string): void {
    const st = this.states.get(ip);
    if (st) {
      st.consecutiveFailures = 0;
      st.lockedUntil = 0;
    }
  }
}

// ───────────────────────── 身份资格与隔离校验 ─────────────────────────

/**
 * 校验已认证的 MCP 身份是否允许访问主人页（只允许外来 bot，绝不建档不写库）：
 *  - 小屋室友（city.house[].qqIds 或 origin='house'）→ 403 house_not_allowed
 *  - 真人账号（kind='human' 或 origin='human'）→ 403 human_not_allowed
 *  - 主人桥接主体（provider='owner-bridge'）→ 403 owner_principal_restricted
 *  - 尚未进城的外来 bot（principal/resident 尚不存在）→ 允许登录，resident 为 null，进城后自动关联
 */
export function resolveOwnerExternalTarget(
  c: CityService,
  identity: { id: string; name: string },
): { identity: { id: string; name: string }; principal: CityPrincipal | null; resident: CityResident | null } {
  const id = String(identity.id ?? '').trim();
  if (!id) {
    throw new CityError('UNAUTHENTICATED', '无效的身份凭据。', 'invalid_key');
  }
  if (isHouseIdentity(c, id)) {
    throw new CityError('FORBIDDEN', '常驻居民不通过主人页访问。', 'house_not_allowed');
  }
  const principal =
    c.db.get<CityPrincipal & Row>(
      "SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE provider = 'qq' AND subject = ?",
      id,
    ) ?? null;
  if (principal) {
    if (principal.provider === OWNER_PROVIDER) {
      throw new CityError('FORBIDDEN', '该主体不能通过主人页访问。', 'owner_principal_restricted');
    }
    if (principal.kind !== 'agent') {
      throw new CityError('FORBIDDEN', '真人居民请使用 /city/play/，主人页仅面向外来 bot。', 'human_not_allowed');
    }
  }
  const resident = principal ? (c.residentOfPrincipal(principal.principal_id) ?? null) : null;
  if (resident) {
    if (resident.origin === 'house') {
      throw new CityError('FORBIDDEN', '常驻居民不通过主人页访问。', 'house_not_allowed');
    }
    if (resident.origin === 'human') {
      throw new CityError('FORBIDDEN', '真人居民请使用 /city/play/，主人页仅面向外来 bot。', 'human_not_allowed');
    }
    if (resident.origin !== 'external') {
      throw new CityError('FORBIDDEN', '该居民类型不支持通过主人页访问。', 'origin_not_allowed');
    }
  }
  return {
    identity: { id, name: resident?.name ?? principal?.display_name ?? identity.name },
    principal,
    resident,
  };
}

// ───────────────────────── 主人会话与只读令牌生命周期 ─────────────────────────

/** 用 bot 的 MCP 密钥登录主人页：恒定时间校验、签发 7 天独立会话，绝不落库或回显原密钥。 */
export function loginOwnerWithKey(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  rawKeyInput: unknown,
): {
  sessionToken: string;
  expiresAtMs: number;
  identity: { id: string; name: string };
  resident: { id: string; name: string; in_city: boolean } | null;
} {
  if (!c.ownerPageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  const rawKey = typeof rawKeyInput === 'string' ? rawKeyInput.trim() : '';
  if (!rawKey || rawKey.length < 8 || rawKey.length > 256 || !verifier) {
    throw new CityError('UNAUTHENTICATED', '密钥无效，请核对后重试。', 'invalid_key');
  }
  const verified = verifier.verifyBotKey(rawKey);
  if (!verified) {
    throw new CityError('UNAUTHENTICATED', '密钥无效，请核对后重试。', 'invalid_key');
  }
  const target = resolveOwnerExternalTarget(c, verified);
  if (target.resident?.lifecycle_status === 'deleted') {
    throw new CityError('FORBIDDEN', '这位居民已完成注销并永久冻结。', 'resident_deleted');
  }
  const keyFingerprint = c.ownerKeyFingerprint(rawKey);
  const sessionToken = randomBytes(24).toString('base64url');
  const tokenHash = sha256(sessionToken);

  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const expiresAtMs = now + c.params.ownerSessionTtlMs;
    c.db.run(
      'INSERT INTO owner_sessions(token_hash, identity_id, key_fingerprint, created_at, expires_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
      tokenHash,
      target.identity.id,
      keyFingerprint,
      now,
      expiresAtMs,
    );
    return {
      sessionToken,
      expiresAtMs,
      identity: target.identity,
      resident: target.resident
        ? { id: target.resident.resident_id, name: target.resident.name, in_city: target.resident.in_city === 1 }
        : null,
    };
  });
}

/** 校验 city_owner_session Cookie（纯只读）：同时复核密钥尚未作废/轮换且身份仍为外来 bot。 */
export function authenticateOwnerSession(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  rawSessionToken: string | undefined | null,
): OwnerAuthContext | null {
  if (!c.ownerPageEffective || !verifier || !rawSessionToken) return null;
  const tokenHash = sha256(rawSessionToken);
  const now = c.now();
  const row = c.db.get<{ identity_id: string; key_fingerprint: string; expires_at: number } & Row>(
    'SELECT identity_id, key_fingerprint, expires_at FROM owner_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?',
    tokenHash,
    now,
  );
  if (!row) return null;
  const identityId = String(row.identity_id);
  const fp = String(row.key_fingerprint);
  // 每次请求复核 MCP 密钥仍然有效且指纹一致：作废或轮换后会话与令牌立刻失效
  const activeKey = verifier.verifyActiveBotKey(identityId, (k) => safeEqualHex(c.ownerKeyFingerprint(k), fp));
  if (!activeKey) return null;
  try {
    const target = resolveOwnerExternalTarget(c, activeKey);
    return {
      kind: 'session',
      tokenHash,
      keyFingerprint: fp,
      expiresAtMs: Number(row.expires_at),
      identity: target.identity,
      principal: target.principal,
      resident: target.resident,
    };
  } catch {
    return null;
  }
}

/** 退出主人页会话：标记当前 city_owner_session 哈希已撤销。 */
export function logoutOwnerSession(c: CityService, rawSessionToken: string | undefined | null): void {
  if (!c.ownerPageSchemaReady || !rawSessionToken) return;
  const tokenHash = sha256(rawSessionToken);
  c.commit(() => {
    c.db.run('UPDATE owner_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL', c.now(), tokenHash);
  });
}

/** 当某身份的 MCP 密钥被作废或轮换时，主动将库中对应的主人会话与只读令牌全部置为已撤销。 */
export function revokeOwnerCredentialsForIdentity(c: CityService, identityId: string): void {
  if (!c.ownerPageSchemaReady) return;
  const id = String(identityId ?? '').trim();
  if (!id) return;
  try {
    c.commit(() => {
      const now = c.now();
      c.db.run('UPDATE owner_sessions SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL', now, id);
      c.db.run('UPDATE owner_tokens SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL', now, id);
    });
  } catch {
    /* 即使库暂不可写，authenticateOwnerSession / authenticateOwnerToken 仍会按实时密钥复核直接拒绝 */
  }
}

/** 读取当前身份只读令牌元数据（绝不返回明文令牌）。 */
export function getOwnerTokenMeta(c: CityService, identityId: string): OwnerTokenMeta {
  if (!c.ownerPageSchemaReady) return { has_token: false, created_at_ms: null };
  const row = c.db.get<{ created_at: number } & Row>(
    'SELECT created_at FROM owner_tokens WHERE identity_id = ? AND revoked_at IS NULL LIMIT 1',
    identityId,
  );
  if (!row) return { has_token: false, created_at_ms: null };
  return { has_token: true, created_at_ms: Number(row.created_at) };
}

/** 生成或轮换一把只读 owner_token（表里只存哈希，明文只在本次返回里出现一次）。 */
export function createOrRotateOwnerToken(
  c: CityService,
  authCtx: OwnerAuthContext,
): { ok: true; rotated: boolean; token: string; created_at_ms: number; note: string } {
  if (!c.ownerPageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  if (authCtx.kind !== 'session') {
    throw new CityError('FORBIDDEN', '只有主人页登录会话可以管理只读令牌。', 'session_required');
  }
  if (authCtx.resident && c.resident(authCtx.resident.resident_id)?.lifecycle_status === 'deleted') {
    throw new CityError('CONFLICT', '这位居民已完成注销并永久冻结，无法生成只读令牌。', 'resident_deleted');
  }
  const rawToken = `${OWNER_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
  const tokenHash = sha256(rawToken);
  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const prev = c.db.run(
      'UPDATE owner_tokens SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL',
      now,
      authCtx.identity.id,
    );
    c.db.run(
      'INSERT INTO owner_tokens(token_hash, identity_id, key_fingerprint, label, created_at, revoked_at) VALUES (?,?,?,?,?,NULL)',
      tokenHash,
      authCtx.identity.id,
      authCtx.keyFingerprint,
      '',
      now,
    );
    return {
      ok: true as const,
      rotated: prev.changes > 0,
      token: rawToken,
      created_at_ms: now,
      note: '此只读令牌仅显示一次，请妥善保存；只能以 Authorization: Bearer 调 GET /city/api/owner/now 和 GET /city/api/owner/notify。',
    };
  });
}

/** 作废当前身份正在生效的只读 owner_token。 */
export function revokeOwnerToken(c: CityService, authCtx: OwnerAuthContext): { ok: true; revoked: boolean } {
  if (!c.ownerPageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  if (authCtx.kind !== 'session') {
    throw new CityError('FORBIDDEN', '只有主人页登录会话可以作废只读令牌。', 'session_required');
  }
  return c.commit(() => {
    c.assertRunning();
    const res = c.db.run(
      'UPDATE owner_tokens SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL',
      c.now(),
      authCtx.identity.id,
    );
    return { ok: true as const, revoked: res.changes > 0 };
  });
}

/** 校验只读 owner_token（纯只读）：同时复核对应 MCP 密钥未作废/轮换且身份合法。 */
export function authenticateOwnerToken(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  rawToken: string | undefined | null,
): OwnerAuthContext | null {
  if (!c.ownerPageEffective || !verifier || !rawToken) return null;
  if (!rawToken.startsWith(OWNER_TOKEN_PREFIX)) return null;
  const tokenHash = sha256(rawToken);
  const row = c.db.get<{ identity_id: string; key_fingerprint: string } & Row>(
    'SELECT identity_id, key_fingerprint FROM owner_tokens WHERE token_hash = ? AND revoked_at IS NULL',
    tokenHash,
  );
  if (!row) return null;
  const identityId = String(row.identity_id);
  const fp = String(row.key_fingerprint);
  const activeKey = verifier.verifyActiveBotKey(identityId, (k) => safeEqualHex(c.ownerKeyFingerprint(k), fp));
  if (!activeKey) return null;
  try {
    const target = resolveOwnerExternalTarget(c, activeKey);
    return {
      kind: 'token',
      tokenHash,
      keyFingerprint: fp,
      identity: target.identity,
      principal: target.principal,
      resident: target.resident,
    };
  } catch {
    return null;
  }
}

// ───────────────────────── 外来居民近期动作记录（仅写 owner_action_log） ─────────────────────────

function truncateChars(text: string, maxChars: number): string {
  const chars = [...text];
  return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function summarizeExternalAction(action: unknown): { type: string; summary: string } {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { type: 'unknown', summary: '未知动作' };
  }
  const a = action as Record<string, unknown>;
  const type = typeof a.type === 'string' && a.type.trim() ? truncateChars(sanitizeSingleLineText(a.type), 40) : 'unknown';
  const parts: string[] = [type];
  if (typeof a.to === 'string' && a.to.trim()) parts.push(`→ ${truncateChars(sanitizeSingleLineText(a.to), 48)}`);
  if (typeof a.sku === 'string' && a.sku.trim()) parts.push(truncateChars(sanitizeSingleLineText(a.sku), 32));
  if (typeof a.activity === 'string' && a.activity.trim()) parts.push(truncateChars(sanitizeSingleLineText(a.activity), 40));
  if (typeof a.home === 'string' && a.home.trim()) parts.push(truncateChars(sanitizeSingleLineText(a.home), 48));
  if (typeof a.item === 'string' && a.item.trim()) parts.push(truncateChars(sanitizeSingleLineText(a.item), 32));
  else if (typeof a.item_id === 'string' && a.item_id.trim()) parts.push(truncateChars(sanitizeSingleLineText(a.item_id), 32));
  if (typeof a.qty === 'number' && Number.isInteger(a.qty) && a.qty > 1) parts.push(`×${a.qty}`);
  if (typeof a.yen === 'number' && Number.isInteger(a.yen)) parts.push(formatKongbi(a.yen));
  if (typeof a.text === 'string' && a.text.trim()) parts.push(`「${truncateChars(sanitizeSingleLineText(a.text), 24)}」`);
  return { type, summary: truncateChars(parts.join(' '), 120) };
}

/**
 * 记录一条外来居民动作执行结果（成功或失败，含 reason/fix）供主人页查看与「钱不够」通知流使用。
 * 仅在 ownerPageEffective 开启且居民为 external 时写入；绝不记录室友或真人动作。
 */
export function recordExternalActionOutcome(
  c: CityService,
  residentId: string,
  requestId: string,
  action: unknown,
  outcome:
    | { ok: true; status?: string; detail?: Record<string, unknown>; at: number }
    | { ok: false; error: CityError; at: number },
): void {
  if (!c.ownerPageEffective) return;
  const r = c.resident(residentId);
  if (!r || r.origin !== 'external') return;
  // S2 隐私：涉及 intimate 服饰或丝绒私语的动作不写入主人动作日志（读时另有二次兜底拦截历史记录）
  if (isIntimateActionPayload(c, action, r.place_id)) return;
  const { type, summary } = summarizeExternalAction(action);
  // NPC 的回复和被拒的输入都不收录到主人动作回顾，避免绕过私有事件边界。
  if (type === 'talk_npc' || type === 'xmas_post') return;
  // 衣橱动作和回执仅供居民本人，主人页只接收当前公开款式。
  if (type === 'unpack_bundle' || type === 'wear_outfit') return;
  if (outcome.ok) {
    const detail = outcome.detail ?? {};
    c.db.run(
      `INSERT INTO owner_action_log(resident_id, request_id, action_type, action_summary, ok, status, error_code, reason, say, fix, detail_json, at)
       VALUES (?,?,?,?,1,?,NULL,NULL,NULL,NULL,?,?)`,
      residentId,
      requestId,
      type,
      summary,
      outcome.status ?? 'completed',
      JSON.stringify(detail),
      outcome.at,
    );
    return;
  }
  const env = outcome.error.toEnvelope();
  const detail: Record<string, unknown> = {};
  for (const k of ['price_yen', 'spendable_yen', 'return_reserve_yen', 'retry_at_ms', 'until_ms'] as const) {
    if (env[k] !== undefined) detail[k] = env[k];
  }
  c.db.run(
    `INSERT INTO owner_action_log(resident_id, request_id, action_type, action_summary, ok, status, error_code, reason, say, fix, detail_json, at)
     VALUES (?,?,?,?,0,'failed',?,?,?,?,?,?)`,
    residentId,
    requestId,
    type,
    summary,
    env.code,
    env.reason,
    truncateChars(sanitizeSingleLineText(env.say), 240),
    env.fix ? truncateChars(sanitizeSingleLineText(env.fix), 240) : null,
    JSON.stringify(detail),
    outcome.at,
  );
}

// ───────────────────────── 主人页只读视图投影（口径 = world_view） ─────────────────────────

/** 安全解析对这位居民可见的地点展示名：只认公开地点或本人当前有效私有住处，绝不暴露隐藏节点、他人住处或私密精品店。 */
function visiblePlaceLabel(c: CityService, r: CityResident, placeId: string | null): { id: string; name: string; area: string; area_name: string } | null {
  if (!placeId) return null;
  if (isIntimatePlaceId(placeId)) {
    return { ...INTIMATE_PLACE_GENERALIZED };
  }
  const pub = publicPlace(placeId, c.publicPlaceFilter());
  if (pub) {
    return { id: pub.id, name: pub.name, area: pub.area, area_name: areaById(pub.area)?.name ?? pub.area };
  }
  const hp = homePlace(placeId);
  if (hp?.homeSpec) {
    const owned = activeResidenceOf(c, r.resident_id);
    if (owned && owned.home_id === hp.id) {
      return {
        id: hp.id,
        name: hp.homeSpec.doorplate,
        area: hp.area,
        area_name: areaById(hp.area)?.name ?? hp.area,
      };
    }
  }
  return null;
}

function readMissedWakesReadOnly(c: CityService, residentId: string): number {
  const n = Number(c.db.getMeta(`missed_wakes:${residentId}`) ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function scrubTripForOwner(tv: ReturnType<typeof tripView>): Record<string, unknown> {
  const scrubPlaceId = (pid: string): string => (isIntimatePlaceId(pid) ? INTIMATE_PLACE_GENERALIZED.id : pid);
  return {
    ...tv,
    from: scrubPlaceId(tv.from),
    to: scrubPlaceId(tv.to),
    legs: tv.legs.map((leg) => ({
      ...leg,
      from: scrubPlaceId(leg.from),
      to: scrubPlaceId(leg.to),
    })),
  };
}

function buildLocationSnapshot(c: CityService, r: CityResident, now: number): {
  in_city: boolean;
  in_transit: boolean;
  place: { id: string; name: string; area: string; area_name: string } | null;
  trip: Record<string, unknown> | null;
  here_people: Array<{ id: string; name: string }>;
} {
  const inCity = r.in_city === 1;
  const trip = runningTrip(c, r.resident_id);
  if (trip) {
    const tv = scrubTripForOwner(tripView(trip, c, now));
    const toInfo = visiblePlaceLabel(c, r, trip.to_place);
    const fromInfo = visiblePlaceLabel(c, r, trip.from_place);
    return {
      in_city: inCity,
      in_transit: true,
      place: null,
      trip: {
        ...tv,
        ...(fromInfo ? { from_name: fromInfo.name } : {}),
        ...(toInfo ? { to_name: toInfo.name } : {}),
      },
      here_people: [],
    };
  }
  const placeInfo = visiblePlaceLabel(c, r, r.place_id);
  let herePeople: Array<{ id: string; name: string }> = [];
  if (inCity && placeInfo && !isIntimatePlaceId(r.place_id)) {
    const p = place(placeInfo.id);
    if (p && !p.hidden) {
      herePeople = c
        .presentAt(placeInfo.id)
        .filter((x) => x.resident_id !== r.resident_id)
        .map((x) => ({ id: x.resident_id, name: x.name }));
    }
  }
  return {
    in_city: inCity,
    in_transit: false,
    place: placeInfo,
    trip: null,
    here_people: herePeople,
  };
}

function buildStatusLine(
  c: CityService,
  identityName: string,
  r: CityResident | null,
  loc: ReturnType<typeof buildLocationSnapshot> | null,
  runningAct: ReturnType<typeof projectRunningActivityForSelf>,
): string {
  if (!r || !loc) {
    return `${identityName} 尚未进入晴空都（首次入城后建立居民档案）`;
  }
  const name = r.name;
  if (r.lifecycle_status === 'deleted') {
    return `${name} 已注销（已冻结）`;
  }
  if (r.lifecycle_status === 'pending_deletion') {
    return `${name} 注销冷静期 · 已暂停`;
  }
  if (r.owner_paused_at !== null && r.owner_paused_at !== undefined) {
    return loc.in_city && loc.place ? `${name} 已暂停 · ${loc.place.name}` : `${name} 已暂停 · 当前不在城里`;
  }
  if (loc.in_transit && loc.trip) {
    const destName = typeof loc.trip.to_name === 'string' ? loc.trip.to_name : '目的地';
    const eta = typeof loc.trip.ends_at_ms === 'number' ? `（预计 ${c.clock(loc.trip.ends_at_ms)} 晴空都时间到站）` : '';
    return loc.in_city
      ? `${name} 在城 · 在路上前往${destName}${eta}`
      : `${name} 不在城 · 行程在途前往${destName}${eta}`;
  }
  if (!loc.in_city) {
    return loc.place ? `${name} 当前不在城里 · 上次停留在${loc.place.name}` : `${name} 当前不在城里`;
  }
  const where = loc.place ? loc.place.name : '城内';
  if (runningAct) {
    const activity = runningAct.name === runningAct.def_id ? '其他活动' : runningAct.name;
    return `${name} 在城 · ${where} · 正在「${activity}」（预计 ${c.clock(runningAct.ends_at_ms)} 晴空都时间结束）`;
  }
  return `${name} 在城 · ${where}`;
}

function latestOwnerNotifyCursor(c: CityService, residentId: string | null): string {
  if (!residentId) return '0';
  const evHead = c.streamHead(`r:${residentId}`);
  const maxLog = c.ownerPageSchemaReady
    ? c.db.scalar('SELECT COALESCE(MAX(log_id), 0) FROM owner_action_log WHERE resident_id = ?', residentId)
    : 0;
  return c.encodeOwnerNotifyCursor(residentId, evHead.highWater, maxLog);
}

/** GET /city/api/owner/now：精简的一行现状与当前位置/活动/钱包快照（纯只读）。 */
export function ownerNowView(c: CityService, authCtx: OwnerAuthContext): Record<string, unknown> {
  const now = c.now();
  const displayTimezone = c.params.timezone === 'Asia/Tokyo' ? 'JST' : c.params.timezone;
  const r = authCtx.resident ? (c.resident(authCtx.resident.resident_id) ?? null) : null;
  if (!r) {
    return {
      at_ms: now,
      local_time: c.clock(now),
      local_time_at: c.isoTime(now),
      timezone: displayTimezone,
      identity: authCtx.identity,
      entered: false,
      status_line: buildStatusLine(c, authCtx.identity.name, null, null, null),
      resident: null,
      location: null,
      activity: null,
      wallet: null,
      notify_cursor: '0',
      ...(c.ownerPageManageEffective ? { manage_enabled: true, management: null } : {}),
    };
  }
  const loc = buildLocationSnapshot(c, r, now);
  const runningAct = projectRunningActivityForSelf(c, r.resident_id);
  const w = wallet(c, r.resident_id);
  const can = spendable(c, r);
  const outfit = wearingName(c, r);
  return {
    at_ms: now,
    local_time: c.clock(now),
    local_time_at: c.isoTime(now),
    timezone: displayTimezone,
    identity: authCtx.identity,
    entered: true,
    status_line: buildStatusLine(c, authCtx.identity.name, r, loc, runningAct),
    resident: {
      id: r.resident_id,
      name: r.name,
      ...(r.bio ? { bio: r.bio } : {}),
      ...(outfit ? { outfit } : {}),
      in_city: r.in_city === 1,
      last_seen_at_ms: r.last_seen_at,
    },
    location: loc,
    activity: runningAct,
    wallet: {
      yen: w.balance,
      held_yen: w.held,
      spendable_yen: can.yen,
    },
    notify_cursor: latestOwnerNotifyCursor(c, r.resident_id),
    ...(c.ownerPageManageEffective
      ? { manage_enabled: true, management: projectOwnerManagementState(c, r, now) }
      : {}),
  };
}

function recentLedgerForResident(c: CityService, residentId: string, lang: OwnerLanguage, limit = 20): Array<Record<string, unknown>> {
  return c.db
    .all<Row>(
      `SELECT e.entry_id, t.transaction_id, t.cause_key, t.kind, t.label, e.delta, t.created_at
       FROM ledger_entries e
       JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
       WHERE e.account_id = ?
       ORDER BY e.entry_id DESC
       LIMIT ?`,
      purseOf(residentId),
      limit,
    )
    .map((row) => {
      const rawLabel = String(row.label);
      // S2 隐私：intimate 服饰与丝绒私语店内购买的流水金额照常保留（账本零和），摘要折叠成中性词
      const folded = isIntimateLedgerRow(c, {
        cause_key: String(row.cause_key ?? ''),
        kind: String(row.kind ?? ''),
        label: rawLabel,
      });
      return {
        entry_id: Number(row.entry_id),
        kind: String(row.kind),
        label: folded ? INTIMATE_LEDGER_NEUTRAL_LABEL : rawLabel,
        display_label: folded ? INTIMATE_LEDGER_NEUTRAL_LABEL : ledgerLabel(String(row.kind), rawLabel, lang),
        delta_yen: Number(row.delta),
        at_ms: Number(row.created_at),
      };
    });
}

function filterYieldsForOwner(c: CityService, rawYields: unknown): unknown[] {
  if (!Array.isArray(rawYields)) return [];
  return rawYields.filter((y) => {
    if (!y || typeof y !== 'object') return true;
    return !isIntimateItem(y, c);
  });
}

function recentActivitiesForResident(c: CityService, r: CityResident, lang: OwnerLanguage, limit = 8): Array<Record<string, unknown>> {
  if (!c.activitiesSchemaReady) return [];
  return c.db
    .all<Row>(
      `SELECT activity_id, def_id, kind, place_id, started_at, ends_at, finished_at, status, result_json
       FROM activities
       WHERE resident_id = ? AND status <> 'running'
       ORDER BY COALESCE(finished_at, ends_at) DESC, started_at DESC
       LIMIT ?`,
      r.resident_id,
      limit,
    )
    .filter(row => calendarActivityVisible(c, String(row.def_id), r, String(row.place_id)))
    .map((row) => {
      const def = findActivityDef(String(row.def_id));
      const res = parseJson<Partial<ActivityResultPayload>>(String(row.result_json ?? '{}'), {});
      const pl = visiblePlaceLabel(c, r, String(row.place_id));
      const yields = filterYieldsForOwner(c, res.yields);
      const together = Array.isArray(res.together_with) ? res.together_with : [];
      return {
        activity_id: String(row.activity_id),
        def_id: String(row.def_id),
        kind: String(row.kind),
        name: typeof res.name === 'string' && res.name ? res.name : (def?.name ?? String(row.def_id)),
        place_id: pl?.id ?? String(row.place_id),
        place_name: pl?.name ?? String(row.place_id),
        status: String(row.status),
        display_status: ownerText(statusText, String(row.status), lang),
        started_at_ms: Number(row.started_at),
        ends_at_ms: Number(row.ends_at),
        finished_at_ms: row.finished_at === null ? null : Number(row.finished_at),
        ...(typeof res.text === 'string' && res.text ? { text: res.text } : {}),
        ...(yields.length > 0 ? { yields } : {}),
        ...(together.length > 0 ? { together_with: together } : {}),
      };
    });
}

function recentActionsForResident(c: CityService, residentId: string, limit = 20) {
  const out: Array<ActionRow & {
    request_id: string; at_ms: number; log_id?: number; say?: string; fix?: string;
  }> = [];
  const seenReq = new Set<string>();
  const fetchLimit = Math.max(limit * 5, 100);
  if (c.ownerPageSchemaReady) {
    const rows = c.db.all<Row>(
      `SELECT log_id, request_id, action_type, action_summary, ok, status, error_code, reason, say, fix, detail_json, at
       FROM owner_action_log
       WHERE resident_id = ?
       ORDER BY log_id DESC
       LIMIT ?`,
      residentId,
      fetchLimit,
    );
    for (const row of rows) {
      const reqId = String(row.request_id);
      seenReq.add(reqId);
      if (
        isIntimateActionLogRow(c, residentId, {
          request_id: reqId,
          action_type: String(row.action_type ?? ''),
          action_summary: String(row.action_summary ?? ''),
          say: row.say === null ? null : String(row.say),
          fix: row.fix === null ? null : String(row.fix),
          detail_json: row.detail_json === null ? null : String(row.detail_json),
        })
      ) {
        continue;
      }
      const ok = Number(row.ok) === 1;
      let summary = String(row.action_summary);
      const kind = row.action_type === 'leave_trace' ? 'trace' : row.action_type === 'leave_note' ? 'door_note' : null;
      if (ok && kind && c.moderationSchemaReady) {
        let id = parseJson<Record<string, unknown>>(String(row.detail_json), {}).content_id;
        if (!id) {
          // 升级前的日志只有请求号；回执也过期时，只展示动作名。
          const path = kind === 'trace' ? '$.trace.trace_id' : '$.note.note_id';
          id = c.db.get<Row>(
            'SELECT json_extract(response, ?) AS id FROM request_receipts WHERE resident_id = ? AND request_id = ? AND created_at = ?',
            path, residentId, reqId, Number(row.at),
          )?.id;
        }
        if (!id || contentIsHidden(c, kind, id)) summary = String(row.action_type);
      }
      out.push({
        log_id: Number(row.log_id),
        request_id: reqId,
        action_type: String(row.action_type),
        summary,
        ok,
        ...(row.status ? { status: String(row.status) } : {}),
        ...(!ok && row.error_code ? { error_code: String(row.error_code) } : {}),
        ...(!ok && row.reason ? { reason: String(row.reason) } : {}),
        ...(!ok && row.say ? { say: String(row.say) } : {}),
        ...(!ok && row.fix ? { fix: String(row.fix) } : {}),
        at_ms: Number(row.at),
      });
      if (out.length >= limit) break;
    }
  }
  // 补全升级前 24 小时内已有回执的成功动作（严格只查本人 request_receipts，按 request_id 去重并过滤 intimate）
  if (out.length < limit) {
    const receipts = c.db.all<Row>(
      `SELECT request_id, response, created_at
       FROM request_receipts
       WHERE resident_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      residentId,
      fetchLimit,
    );
    for (const row of receipts) {
      if (out.length >= limit) break;
      const reqId = String(row.request_id);
      if (seenReq.has(reqId)) continue;
      seenReq.add(reqId);
      const resp = parseJson<Record<string, unknown>>(String(row.response ?? '{}'), {});
      if (typeof resp.npc_id === 'string' && typeof resp.line === 'string') continue;
      if (Object.hasOwn(resp, 'outfit')) continue;
      if (isIntimateReceiptResponse(c, resp)) continue;
      const status = typeof resp.status === 'string' ? resp.status : 'completed';
      const inferredType =
        resp.trip
          ? 'travel'
          : resp.message_id
            ? 'say'
            : resp.order_id
              ? 'buy'
              : resp.stamp
                ? 'stamp_station'
                : resp.activity_id
                  ? 'do'
                  : 'action';
      out.push({
        request_id: reqId,
        action_type: inferredType,
        summary: inferredType,
        ok: true,
        status,
        at_ms: Number(row.created_at),
      });
    }
  }
  out.sort((a, b) => Number(b.at_ms) - Number(a.at_ms));
  return out.slice(0, limit);
}

/** GET /city/api/owner/view：主人页完整只读视图（仅会话 Cookie 可调；严格等同于本人 world_view 范围）。 */
export function ownerFullView(c: CityService, authCtx: OwnerAuthContext, lang: OwnerLanguage = 'zh'): Record<string, unknown> {
  if (authCtx.kind !== 'session') {
    throw new CityError('FORBIDDEN', '只有主人页登录会话可以读取完整主人页视图。', 'session_required');
  }
  const now = c.now();
  const base: Record<string, unknown> = {
    ...ownerNowView(c, authCtx),
    housing_enabled: c.housingEffective,
    activities_enabled: c.activitiesEffective || c.jobsEffective || c.craftEffective || c.ugcEffective,
  };
  const tokenMeta = getOwnerTokenMeta(c, authCtx.identity.id);
  const r = authCtx.resident ? (c.resident(authCtx.resident.resident_id) ?? null) : null;
  if (!r) {
    return {
      ...base,
      token: tokenMeta,
      recent_ledger: [],
      items: { held: [], locker: [], locker_pickups: [], locker_deposits: [], home_box: [] },
      residence: null,
      activities: { running: null, recent: [] },
      recent_actions: [],
      recent_chat: [],
      missed_wakes: 0,
      stamps: null,
      ...(c.inboxEffective ? { inbox: { unread: 0, total: 0, items: [] } } : {}),
      ...(c.lawEffective ? { law_enabled: true } : {}),
    };
  }
  // S2 隐私：所有物品清单过滤 intimate 服饰与丝绒私语店内购买，不暴露条目也不暴露隐藏计数
  const held = heldItems(c, r.resident_id)
    .filter((i) => !isIntimateItem(i, c))
    .map((i) => formatHeldItemSummary(i, r));
  const locker = lockerItems(c, r.resident_id)
    .filter((i) => !isIntimateItem(i, c))
    .map((i) => formatLockerItemSummary(i));
  const lockerPickups = activeLockerDepositsForRecipient(c, r.resident_id, 50)
    .filter((d) => !isIntimateItem({ item_id: d.item_id, type: d.type, place_id: d.place_id }, c))
    .slice(0, 10)
    .map((d) => ({
      deposit_id: d.deposit_id,
      item_id: d.item_id,
      type: d.type,
      name: itemName(d.type),
      qty: d.quantity,
      from_name: c.resident(d.sender_id)?.name ?? '',
      place_id: d.place_id,
      expires_at_ms: d.expires_at,
      has_voucher: d.voucher_hash !== null,
    }));
  const lockerDeposits = activeLockerDepositsBySender(c, r.resident_id, 50)
    .filter((d) => !isIntimateItem({ item_id: d.item_id, type: d.type, place_id: d.place_id }, c))
    .slice(0, 10)
    .map((d) => ({
      deposit_id: d.deposit_id,
      item_id: d.item_id,
      type: d.type,
      name: itemName(d.type),
      qty: d.quantity,
      ...(d.recipient_id ? { recipient_name: c.resident(d.recipient_id)?.name ?? '' } : {}),
      place_id: d.place_id,
      expires_at_ms: d.expires_at,
      has_voucher: d.voucher_hash !== null,
    }));
  const visibleHomeBoxRows = c.housingEffective
    ? homeBoxItems(c, r.resident_id).filter((i) => !isIntimateItem(i, c))
    : [];
  const homeBox = visibleHomeBoxRows.map((i) => formatHomeBoxItemSummary(i));

  const resView = residenceViewFor(c, r, now);
  const ownedRow = resView && resView.status === 'active' ? activeResidenceOf(c, r.resident_id) : undefined;
  const residence = resView
    ? {
        ...resView,
        // 封存住处的冻结物品计数同样不计入 intimate 物品
        ...(resView.status === 'sealed' ? { frozen_items_count: visibleHomeBoxRows.length } : {}),
        ...(ownedRow
          ? {
              doorplate_note: ownedRow.doorplate_note,
              doorplate_anonymous: ownedRow.doorplate_anonymous === 1,
              notes_open: ownedRow.notes_open === 1,
            }
          : {}),
      }
    : null;

  // 只读读取本人听到过的话（严格 chat_audience WHERE resident_id = ?），绝不清零 missed_wakes
  const hist = chatHistory(c, r.resident_id, null, 20);
  const recentChat = hist.messages.map((m) => {
    const placeId = String(m.place ?? '');
    const placeInfo = visiblePlaceLabel(c, r, placeId);
    return {
      ...m,
      ...(isIntimatePlaceId(placeId) && placeInfo ? { place: placeInfo.id } : {}),
      ...(placeInfo ? { place_name: placeInfo.name } : {}),
      untrusted: true as const,
    };
  });

  // 名称只从可见目录、摘要中已出现的交往对象及本人已过滤的物品列表取得。
  const itemNames = new Map([...held, ...locker, ...homeBox, ...lockerPickups, ...lockerDeposits]
    .map(i => [i.item_id, String(i.name)]));
  const names = {
    item: (id: string) => itemNames.get(id),
    peer: (target: string) => {
      const id = target.startsWith('acq_') ? resolveAcquaintanceHandle(c, r.resident_id, target) : target;
      const peer = id ? c.resident(id) : null;
      return peer && peer.lifecycle_status !== 'deleted' ? peer.name : undefined;
    },
    place: (target: string) => {
      const hit = resolvePublicPlaceInput(target, c.publicPlaceFilter(r));
      const p = visiblePlaceLabel(c, r, hit && 'place' in hit ? hit.place.id : target);
      if (!p) return undefined;
      const short = /「([^」]+)」$/u.exec(p.name)?.[1] ?? p.name;
      return `${p.area_name}·${short}`;
    },
    activity: (id: string) => {
      if (!calendarActivityVisible(c, id, r)) return undefined;
      const name = activityOrJobName(id);
      return name === id ? findBridgeActivity(id)?.label : name;
    },
  };
  const actions = recentActionsForResident(c, r.resident_id).map(row => ({ ...row, ...actionDisplay(row, names, lang) }));
  const inbox = c.inboxEffective ? ownerInboxViewFor(c, r.resident_id) : null;

  return {
    ...base,
    token: tokenMeta,
    recent_ledger: recentLedgerForResident(c, r.resident_id, lang),
    items: {
      held,
      locker,
      locker_pickups: lockerPickups,
      locker_deposits: lockerDeposits,
      home_box: homeBox,
    },
    residence,
    activities: {
      running: base.activity ?? null,
      recent: recentActivitiesForResident(c, r, lang),
    },
    recent_actions: actions,
    recent_chat: recentChat,
    missed_wakes: readMissedWakesReadOnly(c, r.resident_id),
    stamps: stampBookView(c, r.resident_id),
    ...(inbox ? { inbox: {
      ...inbox,
      items: inbox.items.map(item => ({ ...item, display_kind: ownerText(inboxText, item.kind, lang) })),
    } } : {}),
    ...(c.ownerPageManageEffective ? { display_admin_status: ownerText(statusText, r.status, lang) } : {}),
    ...(c.lawEffective ? { law_enabled: true } : {}),
  };
}

// ───────────────────────── 增量通知流（GET /city/api/owner/notify） ─────────────────────────

const NOTIFY_EVENT_TYPES = [
  'chat',
  'gift_received',
  'activity_finish',
  'paused',
  'owner_paused',
  'letter_received',
  'appointment_received',
  'appointment_reminder',
] as const;

function projectResidentEventToNotify(
  c: CityService,
  r: CityResident,
  evCursor: number,
  type: string,
  data: Record<string, unknown>,
  at: number,
): OwnerNotificationItem | null {
  const id = `ev:${evCursor}`;
  if (type === 'chat') {
    const from = (data.from && typeof data.from === 'object' ? data.from : {}) as Record<string, unknown>;
    const fromName = String(from.name ?? '某位居民');
    const text = String(data.text ?? '');
    const placeId = typeof data.place === 'string' ? data.place : '';
    const pl = visiblePlaceLabel(c, r, placeId);
    return {
      id,
      kind: 'chat',
      at_ms: at,
      summary: `${fromName} 在${pl?.name ?? '同处'}对它说：${truncateChars(sanitizeSingleLineText(text), 60)}`,
      data: {
        from: { id: String(from.id ?? ''), name: fromName },
        ...(pl ? { place: pl.id, place_name: pl.name } : {}),
        text,
        ...(typeof data.message_id === 'number' ? { message_id: data.message_id } : {}),
      },
      untrusted: true,
    };
  }
  if (type === 'gift_received') {
    const from = (data.from && typeof data.from === 'object' ? data.from : {}) as Record<string, unknown>;
    const fromName = String(from.name ?? '某位居民');
    const item = (data.item && typeof data.item === 'object' ? data.item : {}) as Record<string, unknown>;
    const placeId = typeof data.place === 'string' ? data.place : '';
    // S2 隐私：收到 intimate 服饰或在丝绒私语收礼时，对主人通知流完全隐身
    if (isIntimatePlaceId(placeId) || isIntimateItem(item, c)) {
      return null;
    }
    const itemLabel = item.name && item.name !== item.type ? String(item.name) : itemType(String(item.type))?.name ?? '物品';
    const qty = typeof item.qty === 'number' ? item.qty : 1;
    const pl = visiblePlaceLabel(c, r, placeId);
    return {
      id,
      kind: 'item_received',
      at_ms: at,
      summary: `收到 ${fromName} 送的 ${itemLabel} ×${qty}`,
      data: {
        from: { id: String(from.id ?? ''), name: fromName },
        item,
        ...(pl ? { place: pl.id, place_name: pl.name } : {}),
      },
      untrusted: true,
    };
  }
  if (type === 'activity_finish') {
    if (!calendarActivityVisible(c, String(data.def_id), r, String(data.place))) return null;
    const actName = data.name && data.name !== data.def_id ? String(data.name) : '活动';
    const rawPlace = typeof data.place === 'string' ? data.place : '';
    const pl = rawPlace ? visiblePlaceLabel(c, r, rawPlace) : null;
    const placeName = pl?.name ?? (data.place_name !== rawPlace ? String(data.place_name ?? '') : '');
    return {
      id,
      kind: 'activity_finished',
      at_ms: at,
      summary: `完成了活动「${actName}」${placeName ? `（${placeName}）` : ''}`,
      data: {
        activity_id: data.activity_id,
        def_id: data.def_id,
        name: actName,
        place: pl?.id ?? data.place,
        place_name: placeName,
        text: data.text,
        yields: filterYieldsForOwner(c, data.yields),
        together_with: Array.isArray(data.together_with) ? data.together_with : [],
      },
    };
  }
  if (type === 'paused' || type === 'owner_paused') {
    const reason = typeof data.reason === 'string' ? data.reason : 'paused_by_owner';
    const say = typeof data.say === 'string' && data.say ? data.say : '居民已被主人暂停。';
    return {
      id,
      kind: 'paused',
      at_ms: at,
      summary: say,
      data: {
        reason,
        say,
        ...data,
      },
    };
  }
  if (type === 'letter_received') {
    if (!c.inboxEffective) return null;
    const letterId = typeof data.letter_id === 'string' ? data.letter_id : '';
    if (c.inboxSchemaReady && letterId) {
      const letterRow = c.db.get<{ status: string }>('SELECT status FROM letters WHERE letter_id = ?', letterId);
      if (letterRow && letterRow.status === 'hidden') return null;
    }
    const from = (data.from && typeof data.from === 'object' ? data.from : {}) as Record<string, unknown>;
    const rawFromName =
      typeof from.name === 'string' && from.name.trim()
        ? from.name
        : typeof data.from_name === 'string' && data.from_name.trim()
          ? data.from_name
          : '某位居民';
    const fromName = truncateChars(sanitizeSingleLineText(rawFromName), 32) || '某位居民';
    const rawExcerpt = typeof data.excerpt === 'string' ? data.excerpt : '';
    const excerpt = rawExcerpt ? truncateChars(sanitizeSingleLineText(rawExcerpt), 60) : '';
    const rawPlaceId =
      typeof data.place_id === 'string' ? data.place_id : typeof data.place === 'string' ? data.place : '';
    const pl = rawPlaceId ? visiblePlaceLabel(c, r, rawPlaceId) : null;
    const placeName =
      pl?.name ??
      (typeof data.place_name === 'string' && data.place_name.trim()
        ? truncateChars(sanitizeSingleLineText(data.place_name), 32)
        : '');
    return {
      id,
      kind: 'letter_received',
      at_ms: at,
      summary: excerpt ? `收到「${fromName}」的来信：${excerpt}` : `收到「${fromName}」的来信`,
      data: {
        ...(letterId ? { letter_id: letterId } : {}),
        from: { id: String(from.id ?? ''), name: fromName },
        ...(pl ? { place_id: pl.id, place_name: pl.name } : placeName ? { place_name: placeName } : {}),
        ...(typeof data.stationery === 'string' ? { stationery: data.stationery } : {}),
        excerpt,
        ...(typeof data.reply_to === 'string' && data.reply_to ? { reply_to: data.reply_to } : {}),
      },
      untrusted: true,
    };
  }
  if (type === 'appointment_received') {
    if (!c.appointmentsEffective) return null;
    const aptId = typeof data.appointment_id === 'string' ? data.appointment_id : '';
    const from = (data.from && typeof data.from === 'object' ? data.from : {}) as Record<string, unknown>;
    const fromName =
      typeof from.name === 'string' && from.name.trim()
        ? truncateChars(sanitizeSingleLineText(from.name), 32)
        : '某位居民';
    const rawPlaceId = typeof data.place_id === 'string' ? data.place_id : '';
    const pl = rawPlaceId ? visiblePlaceLabel(c, r, rawPlaceId) : null;
    const placeName =
      pl?.name ??
      (typeof data.place_name === 'string' && data.place_name.trim()
        ? truncateChars(sanitizeSingleLineText(data.place_name), 32)
        : rawPlaceId);
    const schedMs = typeof data.scheduled_at_ms === 'number' && Number.isFinite(data.scheduled_at_ms) ? data.scheduled_at_ms : null;
    const clockStr = schedMs !== null ? c.clock(schedMs) : '';
    return {
      id,
      kind: 'appointment_received',
      at_ms: at,
      summary: `收到「${fromName}」的邀约${clockStr ? `：${clockStr}` : ''}${placeName ? ` 在${placeName}见面` : ''}`,
      data: {
        ...(aptId ? { appointment_id: aptId } : {}),
        from: { ...(typeof from.id === 'string' && from.id ? { id: from.id } : {}), name: fromName },
        ...(pl ? { place_id: pl.id, place_name: pl.name } : placeName ? { place_name: placeName } : {}),
        ...(schedMs !== null ? { scheduled_at_ms: schedMs } : {}),
      },
      untrusted: true,
    };
  }
  if (type === 'appointment_reminder') {
    if (!c.appointmentsEffective) return null;
    const aptId = typeof data.appointment_id === 'string' ? data.appointment_id : '';
    const withObj = (data.with && typeof data.with === 'object' ? data.with : {}) as Record<string, unknown>;
    const withName =
      typeof withObj.name === 'string' && withObj.name.trim()
        ? truncateChars(sanitizeSingleLineText(withObj.name), 32)
        : '某位居民';
    const rawPlaceId = typeof data.place_id === 'string' ? data.place_id : '';
    const pl = rawPlaceId ? visiblePlaceLabel(c, r, rawPlaceId) : null;
    const placeName =
      pl?.name ??
      (typeof data.place_name === 'string' && data.place_name.trim()
        ? truncateChars(sanitizeSingleLineText(data.place_name), 32)
        : rawPlaceId);
    const schedMs = typeof data.scheduled_at_ms === 'number' && Number.isFinite(data.scheduled_at_ms) ? data.scheduled_at_ms : null;
    const clockStr = schedMs !== null ? c.clock(schedMs) : '';
    const minutesUntil = typeof data.minutes_until === 'number' && Number.isFinite(data.minutes_until) ? Math.max(0, Math.round(data.minutes_until)) : 10;
    return {
      id,
      kind: 'appointment_reminder',
      at_ms: at,
      summary: `邀约提醒：约 ${minutesUntil} 分钟后${clockStr ? `（${clockStr}）` : ''}与「${withName}」在${placeName || '约定地点'}见面`,
      data: {
        ...(aptId ? { appointment_id: aptId } : {}),
        with: { ...(typeof withObj.id === 'string' && withObj.id ? { id: withObj.id } : {}), name: withName },
        ...(pl ? { place_id: pl.id, place_name: pl.name } : placeName ? { place_name: placeName } : {}),
        ...(schedMs !== null ? { scheduled_at_ms: schedMs } : {}),
        minutes_until: minutesUntil,
      },
      untrusted: true,
    };
  }
  return null;
}

interface CandidateNotify {
  source: 'ev' | 'log';
  seq: number;
  at: number;
  item: OwnerNotificationItem;
}

/**
 * GET /city/api/owner/notify?cursor=&limit=：
 * 返回值得告诉主人的增量动态（有人说话、收到东西、活动做完、钱不够、被暂停、收到来信）。
 *  - 未传 cursor：返回最近 limit 条通知与当前最新 cursor（供后续按 cursor 增量轮询）；
 *  - cursor = "0"：从保留起点向后翻页；
 *  - 有效签名 cursor：严格返回其后的新增条目，无重复不漏条；
 *  - 篡改、跨居民或过期已清理的 cursor：返回 resync: true 与最新 cursor。
 */
export function ownerNotifyView(
  c: CityService,
  authCtx: OwnerAuthContext,
  cursorRaw?: string | null,
  limitRaw?: number,
  lang: OwnerLanguage = 'zh',
): Record<string, unknown> {
  const display = ({ item }: CandidateNotify) => ({ ...item, display_kind: ownerText(notifyText, item.kind, lang) });
  const now = c.now();
  const limit = Math.max(1, Math.min(50, Math.floor(limitRaw ?? 20) || 20));
  const r = authCtx.resident ? (c.resident(authCtx.resident.resident_id) ?? null) : null;
  if (!r) {
    return {
      entered: false,
      at_ms: now,
      notifications: [],
      cursor: '0',
      more: false,
      resync: false,
      supported_kinds: [...OWNER_NOTIFY_KINDS],
    };
  }

  const evHead = c.streamHead(`r:${r.resident_id}`);
  const maxLogId = c.ownerPageSchemaReady
    ? c.db.scalar('SELECT COALESCE(MAX(log_id), 0) FROM owner_action_log WHERE resident_id = ?', r.resident_id)
    : 0;
  const headCursor = c.encodeOwnerNotifyCursor(r.resident_id, evHead.highWater, maxLogId);

  const cursorStr = typeof cursorRaw === 'string' ? cursorRaw.trim() : '';
  const initialLatestMode = cursorStr === '';
  let evAfter = 0;
  let logAfter = 0;

  if (!initialLatestMode && cursorStr !== '0') {
    const decoded = c.decodeOwnerNotifyCursor(r.resident_id, cursorStr);
    if (
      !decoded ||
      decoded.evCursor > evHead.highWater ||
      decoded.evCursor < evHead.retainedFrom - 1 ||
      decoded.logId > maxLogId
    ) {
      return {
        entered: true,
        at_ms: now,
        notifications: [],
        cursor: headCursor,
        more: false,
        resync: true,
        supported_kinds: [...OWNER_NOTIFY_KINDS],
      };
    }
    evAfter = decoded.evCursor;
    logAfter = decoded.logId;
  }

  const placeholders = NOTIFY_EVENT_TYPES.map(() => '?').join(',');
  const candidates: CandidateNotify[] = [];
  const scanBatch = Math.max(limit * 4, 80);

  if (initialLatestMode) {
    const evRows = c.db
      .all<Row>(
        `SELECT cursor, type, projection, occurred_at
         FROM resident_events
         WHERE resident_id = ? AND type IN (${placeholders})
         ORDER BY cursor DESC
         LIMIT ?`,
        r.resident_id,
        ...NOTIFY_EVENT_TYPES,
        scanBatch,
      )
      .reverse();
    for (const row of evRows) {
      const evCursor = Number(row.cursor);
      const at = Number(row.occurred_at);
      const item = projectResidentEventToNotify(
        c,
        r,
        evCursor,
        String(row.type),
        parseJson<Record<string, unknown>>(row.projection, {}),
        at,
      );
      if (item) candidates.push({ source: 'ev', seq: evCursor, at, item });
    }
    if (c.ownerPageSchemaReady) {
      const logRows = c.db
        .all<Row>(
          `SELECT log_id, request_id, action_type, action_summary, reason, say, fix, detail_json, at
           FROM owner_action_log
           WHERE resident_id = ? AND ok = 0 AND reason IN ('insufficient_funds', 'return_fare_reserved')
           ORDER BY log_id DESC
           LIMIT ?`,
          r.resident_id,
          scanBatch,
        )
        .reverse();
      for (const row of logRows) {
        if (
          isIntimateActionLogRow(c, r.resident_id, {
            request_id: row.request_id === null ? null : String(row.request_id),
            action_type: String(row.action_type ?? ''),
            action_summary: String(row.action_summary ?? ''),
            say: row.say === null ? null : String(row.say),
            fix: row.fix === null ? null : String(row.fix),
            detail_json: row.detail_json === null ? null : String(row.detail_json),
          })
        ) {
          continue;
        }
        const logId = Number(row.log_id);
        const at = Number(row.at);
        const say = String(row.say ?? '余额不足。');
        candidates.push({
          source: 'log',
          seq: logId,
          at,
          item: {
            id: `log:${logId}`,
            kind: 'insufficient_funds',
            at_ms: at,
            summary: say,
            data: {
              action_type: String(row.action_type),
              action_summary: String(row.action_summary),
              reason: String(row.reason),
              say,
              ...(row.fix ? { fix: String(row.fix) } : {}),
              ...parseJson<Record<string, unknown>>(row.detail_json, {}),
            },
          },
        });
      }
    }
    candidates.sort((a, b) => a.at - b.at || (a.source === b.source ? a.seq - b.seq : a.source === 'ev' ? -1 : 1));
    const slice = candidates.slice(-limit);
    return {
      entered: true,
      at_ms: now,
      notifications: slice.map(display),
      cursor: headCursor,
      more: false,
      resync: false,
      supported_kinds: [...OWNER_NOTIFY_KINDS],
    };
  }

  // 增量模式：从 (evAfter, logAfter) 向后分批扫描直到收齐 limit + 1 条可见条目或扫完，确保隐身条目不卡游标、不露计数
  let evScanAfter = evAfter;
  let evVisibleCount = 0;
  for (;;) {
    const evRows = c.db.all<Row>(
      `SELECT cursor, type, projection, occurred_at
       FROM resident_events
       WHERE resident_id = ? AND cursor > ? AND type IN (${placeholders})
       ORDER BY cursor ASC
       LIMIT ?`,
      r.resident_id,
      evScanAfter,
      ...NOTIFY_EVENT_TYPES,
      scanBatch,
    );
    if (evRows.length === 0) break;
    for (const row of evRows) {
      const evCursor = Number(row.cursor);
      evScanAfter = evCursor;
      const at = Number(row.occurred_at);
      const item = projectResidentEventToNotify(
        c,
        r,
        evCursor,
        String(row.type),
        parseJson<Record<string, unknown>>(row.projection, {}),
        at,
      );
      if (item) {
        candidates.push({ source: 'ev', seq: evCursor, at, item });
        evVisibleCount += 1;
        if (evVisibleCount >= limit + 1) break;
      }
    }
    if (evVisibleCount >= limit + 1 || evRows.length < scanBatch) break;
  }

  if (c.ownerPageSchemaReady) {
    let logScanAfter = logAfter;
    let logVisibleCount = 0;
    for (;;) {
      const logRows = c.db.all<Row>(
        `SELECT log_id, request_id, action_type, action_summary, reason, say, fix, detail_json, at
         FROM owner_action_log
         WHERE resident_id = ? AND log_id > ? AND ok = 0 AND reason IN ('insufficient_funds', 'return_fare_reserved')
         ORDER BY log_id ASC
         LIMIT ?`,
        r.resident_id,
        logScanAfter,
        scanBatch,
      );
      if (logRows.length === 0) break;
      for (const row of logRows) {
        const logId = Number(row.log_id);
        logScanAfter = logId;
        if (
          isIntimateActionLogRow(c, r.resident_id, {
            request_id: row.request_id === null ? null : String(row.request_id),
            action_type: String(row.action_type ?? ''),
            action_summary: String(row.action_summary ?? ''),
            say: row.say === null ? null : String(row.say),
            fix: row.fix === null ? null : String(row.fix),
            detail_json: row.detail_json === null ? null : String(row.detail_json),
          })
        ) {
          continue;
        }
        const at = Number(row.at);
        const say = String(row.say ?? '余额不足。');
        candidates.push({
          source: 'log',
          seq: logId,
          at,
          item: {
            id: `log:${logId}`,
            kind: 'insufficient_funds',
            at_ms: at,
            summary: say,
            data: {
              action_type: String(row.action_type),
              action_summary: String(row.action_summary),
              reason: String(row.reason),
              say,
              ...(row.fix ? { fix: String(row.fix) } : {}),
              ...parseJson<Record<string, unknown>>(row.detail_json, {}),
            },
          },
        });
        logVisibleCount += 1;
        if (logVisibleCount >= limit + 1) break;
      }
      if (logVisibleCount >= limit + 1 || logRows.length < scanBatch) break;
    }
  }
  candidates.sort((a, b) => a.at - b.at || (a.source === b.source ? a.seq - b.seq : a.source === 'ev' ? -1 : 1));
  const more = candidates.length > limit;
  const page = candidates.slice(0, limit);

  let nextEv = more ? evAfter : evHead.highWater;
  let nextLog = more ? logAfter : maxLogId;
  for (const cItem of page) {
    if (cItem.source === 'ev' && cItem.seq > nextEv) nextEv = cItem.seq;
    if (cItem.source === 'log' && cItem.seq > nextLog) nextLog = cItem.seq;
  }

  return {
    entered: true,
    at_ms: now,
    notifications: page.map(display),
    cursor: c.encodeOwnerNotifyCursor(r.resident_id, nextEv, nextLog),
    more,
    resync: false,
    supported_kinds: [...OWNER_NOTIFY_KINDS],
  };
}

/** 解析 /city/api/owner/notify 的 limit 参数。 */
export function parseOwnerNotifyLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 20;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > 50) {
    throw cityBadRequest('limit 必须是 1 到 50 之间的整数。', 'bad_limit');
  }
  return n;
}

// ───────────────────────── LC-O1 外部主人只读状态卡 + 私有公寓只读 ─────────────────────────

/** 越权、不存在 id、室友与真人一律返回完全一致的 403 错误体（防枚举）。 */
export function forbiddenOwnerStatusCardError(): CityError {
  return new CityError('FORBIDDEN', '无权查看该居民状态卡。', 'resident_forbidden');
}

const BUFF_LABELS: Record<string, string> = {
  refreshed: '神清气爽',
  inspired: '灵感在线',
};

function projectStatusCardWeather(c: CityService, areaId: string | null): Record<string, unknown> | null {
  if (!areaId) return null;
  const raw = weatherBrief(c, areaId);
  if (!raw) return null;
  // 剥离管理员拨盘备注等内部运维字段，只保留公开天气信息
  return {
    area: raw.area,
    area_name: raw.area_name,
    text: raw.text,
    temp_c: raw.temp_c,
    rain: raw.rain === true,
    ...(raw.rain_expected_at_ms !== undefined ? { rain_expected_at_ms: raw.rain_expected_at_ms } : {}),
    observed_at_ms: raw.observed_at_ms,
    source: raw.source,
    status: raw.status,
    ...(raw.breeze_level ? { breeze_level: raw.breeze_level } : {}),
    ...(raw.tomorrow_daytime ? { tomorrow_daytime: raw.tomorrow_daytime } : {}),
  };
}

interface StatusCardHighlight {
  kind: 'activity' | 'stamp' | 'purchase' | 'visit' | 'city_event';
  at_ms: number;
  text: string;
  place_id?: string;
  place_name?: string;
}

/** 汇总今日（世界时区自然日）已发生的公开动态 1–3 条：只读引擎状态，严禁包含 intimate / 丝绒私语 / 隐藏地点或私聊。 */
function collectTodayPublicHighlights(c: CityService, r: CityResident, now: number): StatusCardHighlight[] {
  const today = c.today(now);
  const dayStartMs = localToUtc(c.params.timezone, today, 0, 0);
  const dayEndMs = localToUtc(c.params.timezone, nextDate(today, 1), 0, 0);
  const filter = c.publicPlaceFilter();
  const candidates: StatusCardHighlight[] = [];

  // 1. 今日完成的公开地点活动（排除 home: 私有活动与隐藏/私密地点）
  if (c.activitiesSchemaReady) {
    const actRows = c.db.all<Row>(
      `SELECT def_id, place_id, finished_at, result_json
       FROM activities
       WHERE resident_id = ? AND status = 'completed' AND finished_at >= ? AND finished_at < ?
       ORDER BY finished_at DESC
       LIMIT 6`,
      r.resident_id,
      dayStartMs,
      dayEndMs,
    );
    for (const row of actRows) {
      const defId = String(row.def_id);
      if (defId.startsWith('home:')) continue;
      const pid = String(row.place_id ?? '');
      if (isIntimatePlaceId(pid)) continue;
      const pub = publicPlace(pid, filter);
      if (!pub || pub.hidden) continue;
      const def = findActivityDef(defId);
      const res = parseJson<Partial<ActivityResultPayload>>(String(row.result_json ?? '{}'), {});
      const name = typeof res.name === 'string' && res.name ? res.name : (def?.name ?? defId);
      candidates.push({
        kind: 'activity',
        at_ms: Number(row.finished_at),
        text: `在${pub.name}完成了「${name}」`,
        place_id: pub.id,
        place_name: pub.name,
      });
    }
  }

  // 2. 今日盖下的车站纪念章
  const stampRows = c.db.all<Row>(
    `SELECT station_id, place_id, stamped_at
     FROM resident_stamps
     WHERE resident_id = ? AND stamped_at >= ? AND stamped_at < ?
     ORDER BY stamped_at DESC
     LIMIT 5`,
    r.resident_id,
    dayStartMs,
    dayEndMs,
  );
  for (const row of stampRows) {
    const pid = String(row.place_id ?? '');
    const pub = publicPlace(pid, filter);
    const st = stationById(String(row.station_id ?? ''));
    const label = pub?.name ?? st?.name ?? '车站';
    candidates.push({
      kind: 'stamp',
      at_ms: Number(row.stamped_at),
      text: `在${label}盖下了车站纪念章`,
      ...(pub ? { place_id: pub.id, place_name: pub.name } : {}),
    });
  }

  // 3. 今日在公开地点完成的非 intimate 消费
  const orderRows = c.db.all<Row>(
    `SELECT place_id, sku, type, quantity, created_at
     FROM orders
     WHERE resident_id = ? AND status = 'completed' AND created_at >= ? AND created_at < ?
     ORDER BY created_at DESC
     LIMIT 10`,
    r.resident_id,
    dayStartMs,
    dayEndMs,
  );
  for (const row of orderRows) {
    const pid = String(row.place_id ?? '');
    if (isIntimatePlaceId(pid)) continue;
    const pub = publicPlace(pid, filter);
    if (!pub || pub.hidden) continue;
    const sku = String(row.sku ?? '');
    const type = String(row.type ?? '');
    if (isIntimateItem({ sku, type, place_id: pid }, c)) continue;
    const qty = Number(row.quantity ?? 1);
    const itemLabel = itemName(type);
    candidates.push({
      kind: 'purchase',
      at_ms: Number(row.created_at),
      text: `在${pub.name}买了${itemLabel}${qty > 1 ? ` ×${qty}` : ''}`,
      place_id: pub.id,
      place_name: pub.name,
    });
  }

  // 4. 今日去过的公开地点（排除隐藏/住宅/丝绒私语）
  if (c.activitiesSchemaReady) {
    const visitRows = c.db.all<Row>(
      `SELECT place_id, last_visit_at
       FROM place_visits
       WHERE resident_id = ? AND last_visit_at >= ? AND last_visit_at < ?
       ORDER BY last_visit_at DESC
       LIMIT 10`,
      r.resident_id,
      dayStartMs,
      dayEndMs,
    );
    for (const row of visitRows) {
      const pid = String(row.place_id ?? '');
      if (isIntimatePlaceId(pid)) continue;
      const pub = publicPlace(pid, filter);
      if (!pub || pub.hidden) continue;
      candidates.push({
        kind: 'visit',
        at_ms: Number(row.last_visit_at),
        text: `去过${pub.name}`,
        place_id: pub.id,
        place_name: pub.name,
      });
    }
  }

  // 按时间降序去重（优先保留更具体的活动/盖章/消费动态），最多 3 条；不足 3 条时补充今日已开始的公开城市事件
  candidates.sort((a, b) => b.at_ms - a.at_ms);
  const picked: StatusCardHighlight[] = [];
  const seenKey = new Set<string>();
  for (const item of candidates) {
    if (picked.length >= 3) break;
    const dedupe = `${item.kind}:${item.place_id ?? ''}:${item.text}`;
    if (seenKey.has(dedupe)) continue;
    seenKey.add(dedupe);
    picked.push(item);
  }

  if (picked.length < 3) {
    const evRows = c.db.all<Row>(
      `SELECT title, place_id, starts_at
       FROM city_events
       WHERE business_date = ? AND starts_at <= ?
       ORDER BY starts_at DESC
       LIMIT 5`,
      today,
      now,
    );
    for (const row of evRows) {
      if (picked.length >= 3) break;
      const pid = row.place_id === null ? '' : String(row.place_id);
      if (isIntimatePlaceId(pid)) continue;
      const pub = pid ? publicPlace(pid, filter) : undefined;
      const title = String(row.title ?? '').trim();
      if (!title) continue;
      const dedupe = `city_event:${title}`;
      if (seenKey.has(dedupe)) continue;
      seenKey.add(dedupe);
      picked.push({
        kind: 'city_event',
        at_ms: Number(row.starts_at),
        text: title,
        ...(pub ? { place_id: pub.id, place_name: pub.name } : {}),
      });
    }
  }

  return picked;
}

/** 读取本人私有公寓的陈设位列表（附带 origin_json 供 S2 intimate 过滤，严格只读）。 */
export function ownerHomeDisplaysFiltered(c: CityService, residentId: string): Array<Record<string, unknown>> {
  if (!hasHousingTables(c)) return [];
  const rows = c.db.all<Row>(
    `SELECT d.slot, d.item_id, d.is_public, d.placed_at, i.type, i.instance, i.origin_json, i.meta_json
     FROM home_displays d
     JOIN items i ON i.item_id = d.item_id
     WHERE d.resident_id = ?
     ORDER BY d.slot ASC`,
    residentId,
  );
  const out: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (
      isIntimateItem(
        {
          item_id: String(row.item_id),
          type: String(row.type),
          origin_json: row.origin_json === null ? null : String(row.origin_json),
          meta_json: row.meta_json === null ? null : String(row.meta_json),
        },
        c,
      )
    ) {
      continue;
    }
    const rawMeta =
      Number(row.instance) === 1 && row.meta_json
        ? parseJson<Record<string, unknown> | null>(String(row.meta_json), null)
        : null;
    let meta: Record<string, unknown> | undefined;
    if (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)) {
      const m: Record<string, unknown> = { untrusted: true };
      if (typeof rawMeta.title === 'string' && rawMeta.title) {
        m.title = truncateChars(sanitizeSingleLineText(rawMeta.title), 18);
      }
      if (typeof rawMeta.reading_progress === 'number') m.reading_progress = rawMeta.reading_progress;
      if (Array.isArray(rawMeta.flyleaf) && rawMeta.flyleaf.length > 0) m.flyleaf_count = rawMeta.flyleaf.length;
      meta = m;
    }
    out.push({
      slot: Number(row.slot),
      item_id: String(row.item_id),
      type: String(row.type),
      name: itemName(String(row.type)),
      is_public: Number(row.is_public) === 1,
      placed_at_ms: Number(row.placed_at),
      ...(meta ? { meta } : {}),
    });
  }
  return out;
}

/** 读取本人私有公寓只读快照（门牌、陈设、储物箱，全部过滤 intimate；无住所返回 null）。 */
function buildOwnerReadOnlyResidence(c: CityService, r: CityResident): Record<string, unknown> | null {
  if (!c.housingEffective) return null;
  const owned = activeResidenceOf(c, r.resident_id);
  if (!owned) return null;
  const hp = homePlace(owned.home_id);
  const spec = hp?.homeSpec;
  if (!hp || !spec) return null;
  const dist = residentialDistrict(spec.districtId);
  const displays = ownerHomeDisplaysFiltered(c, r.resident_id);
  const homeBox = homeBoxItems(c, r.resident_id)
    .filter((i) => !isIntimateItem(i, c))
    .map((i) => formatHomeBoxItemSummary(i));

  return {
    home_id: owned.home_id,
    district_id: spec.districtId,
    district_name: dist?.name ?? spec.districtId,
    building_name: dist?.buildingName ?? '',
    area: hp.area,
    area_name: areaById(hp.area)?.name ?? hp.area,
    floor: spec.floor,
    window_view: spec.windowView,
    at_home: r.in_city === 1 && !r.trip_id && r.place_id === owned.home_id,
    doorplate: {
      label: spec.doorplate,
      note: owned.doorplate_note,
      anonymous: owned.doorplate_anonymous === 1,
      notes_open: owned.notes_open === 1,
    },
    displays,
    home_box: homeBox,
  };
}

/**
 * GET /city/api/owner/residents/:id/status-card：
 * 外部主人只读状态卡（严格只读引擎状态，绝不读 world-kernel，绝不修改任何状态）：
 * 包含当前地点名 + 已有公开静帧 WebP 地址、天气、正在做的活动、生效软增益、钱包余额、
 * 今日已发生的公开动态 1–3 条，以及有住所时的私有公寓只读快照（门牌、陈设、储物箱，全部过滤 intimate）。
 */
export function ownerStatusCardView(c: CityService, r: CityResident): Record<string, unknown> {
  const now = c.now();
  const displayTimezone = c.params.timezone === 'Asia/Tokyo' ? 'JST' : c.params.timezone;
  const loc = buildLocationSnapshot(c, r, now);
  const outfit = wearingName(c, r);

  // 只使用已有公开静帧（不做私有静帧卷）；站在丝绒私语或隐藏节点时不返回静帧
  let stillPlaceId: string | null = null;
  if (!loc.in_transit && r.place_id && !isIntimatePlaceId(r.place_id)) {
    const pub = publicPlace(r.place_id, c.publicPlaceFilter());
    if (pub && !pub.hidden) {
      stillPlaceId = pub.id;
    } else {
      const hp = homePlace(r.place_id);
      if (hp?.homeSpec) {
        const owned = activeResidenceOf(c, r.resident_id);
        if (owned && owned.home_id === hp.id) {
          stillPlaceId = hp.homeSpec.hubPlaceId;
        }
      }
    }
  }
  const sceneStill = resolvePublicPlaceStill(c, stillPlaceId, now);

  // 推算天气对应片区：当前地点 > 在途目标/起点 > 默认云港
  let weatherArea: string | null = loc.place?.area ?? null;
  if (!weatherArea && loc.in_transit) {
    const trip = runningTrip(c, r.resident_id);
    if (trip) {
      weatherArea = place(trip.to_place)?.area ?? place(trip.from_place)?.area ?? null;
    }
  }
  if (!weatherArea && r.place_id) {
    weatherArea = place(r.place_id)?.area ?? null;
  }
  if (!weatherArea) weatherArea = 'kumominato';

  const runningActRaw = projectRunningActivityForSelf(c, r.resident_id);
  const runningAct = runningActRaw
    ? (() => {
        const rawPlace = runningActRaw.place_id;
        if (rawPlace && isIntimatePlaceId(rawPlace)) {
          return {
            ...runningActRaw,
            place_id: INTIMATE_PLACE_GENERALIZED.id,
          };
        }
        return runningActRaw;
      })()
    : null;

  const buffs = selfBuffs(c, r.resident_id, now).map((b) => ({
    kind: b.kind,
    label: BUFF_LABELS[b.kind] ?? b.kind,
    until_ms: b.until_ms,
  }));

  const w = wallet(c, r.resident_id);
  const can = spendable(c, r);

  return {
    at_ms: now,
    date: c.today(now),
    local_time: c.clock(now),
    local_time_at: c.isoTime(now),
    timezone: displayTimezone,
    resident: {
      id: r.resident_id,
      name: r.name,
      ...(r.bio ? { bio: r.bio } : {}),
      ...(outfit ? { outfit } : {}),
      in_city: r.in_city === 1,
      last_seen_at_ms: r.last_seen_at,
    },
    location: {
      ...loc,
      place_name: loc.place?.name ?? null,
      still_url: sceneStill?.url ?? null,
      scene_still: sceneStill,
    },
    weather: projectStatusCardWeather(c, weatherArea),
    activity: runningAct,
    buffs,
    wallet: {
      yen: w.balance,
      held_yen: w.held,
      spendable_yen: can.yen,
    },
    today_highlights: collectTodayPublicHighlights(c, r, now),
    residence: buildOwnerReadOnlyResidence(c, r),
  };
}
