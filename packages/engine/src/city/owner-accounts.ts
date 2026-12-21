/**
 * 晴空都主人账号（并入 /city/owner，受 city.ownerAccounts.enabled 与 city.ownerPage.enabled 双开关 + schema v15 门控）：
 *  - 邮箱验证通过后才创建账号；老账号先补绑邮箱；
 *  - 每个账号最多绑定 3 只外来 bot（含自助领取与认领已有外来 bot），随时可重置密钥（旧密钥及该 bot 的密钥直登会话、只读令牌立失效，账号会话不掉）；
 *  - 每天（JST）全服新建外来身份上限与 /city/join 兑换码共用同一计数（city.invites.maxDailyRedemptions，默认 10）；
 *  - 保留历史邀请关系与徽章，新注册不再触发奖励；
 *  - 密码采用每账号随机盐的自描述 scrypt 哈希，会话与 IP 只存哈希/HMAC 摘要；零新增 MCP 工具，密钥/密码/邀请码明文不落库、不进日志、不进网址。
 */
import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { DEFAULT_INVITE_RESERVED_NAMES } from '../config.js';
import { sha256 } from '../core/ids.js';
import { loadSqlite, type Row, type SqliteDb } from '../core/sqlite.js';
import { businessDate, localToUtc, nextDate } from '../core/time.js';
import type { Identity } from '../core/types.js';
import type { Authenticator } from '../mcp/auth.js';
import { CROCKFORD_BASE32, validateInviteBio, validateInviteBotName } from '../mcp/invites.js';
import { CityError, cityBadRequest } from './errors.js';
import { normalizeEmail, reserveMail, type Mail } from './mail.js';
import { occupiedResidentAndIdentityNames } from './owner-manage.js';
import { resetHomeBinding } from './home-consent.js';
import {
  ownerNowView,
  resolveOwnerExternalTarget,
  revokeOwnerCredentialsForIdentity,
  type OwnerAuthContext,
  type OwnerKeyVerifier,
} from './owner-page.js';
import { isHouseIdentity } from './residents.js';
import type { CityService, OwnerReferralRewardContext } from './service.js';

export const OWNER_ACCOUNT_SESSION_COOKIE = 'city_owner_account_session';
export const REFERRAL_CODE_PREFIX = 'QR-';
export const REFERRAL_CODE_BODY_LEN = 8;
export const DEFAULT_REFERRAL_BADGE_KIND = 'guide_badge';
export const DEFAULT_REFERRAL_BADGE_TITLE = '引路人';

const USERNAME_WHITESPACE_RE = /\s/u;
const USERNAME_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const USERNAME_FORMAT_RE = /\p{Cf}/u;
const HOUR_MS = 3_600_000;
const TEN_MIN_MS = 10 * 60_000;
const MINUTE_MS = 60_000;

/** 签发/重置主人账号名下 bot 密钥时使用的内部签发者标识（记录在 issuedKeysFile 的 issuedBy 字段）。 */
export const OWNER_ACCOUNT_ACTOR: Identity = {
  id: 'owner-account',
  name: 'owner-account',
  admin: true,
};

// ───────────────────────── 自描述 scrypt 密码哈希 ─────────────────────────

const DEFAULT_SCRYPT_N = 16_384;
const DEFAULT_SCRYPT_R = 8;
const DEFAULT_SCRYPT_P = 1;
const DEFAULT_SCRYPT_KEYLEN = 32;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  opts: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, opts, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/** 生成自描述的 scrypt 密码哈希：scrypt$N=16384,r=8,p=1$<salt_b64url>$<derived_b64url>。 */
export async function hashOwnerPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptAsync(password, salt, DEFAULT_SCRYPT_KEYLEN, {
    N: DEFAULT_SCRYPT_N,
    r: DEFAULT_SCRYPT_R,
    p: DEFAULT_SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$N=${DEFAULT_SCRYPT_N},r=${DEFAULT_SCRYPT_R},p=${DEFAULT_SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

interface ParsedScryptHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  derived: Buffer;
}

const DUMMY_SALT = Buffer.from('7a4b9c1d2e3f405162738495a6b7c8d9', 'hex');
const DUMMY_DERIVED = Buffer.alloc(DEFAULT_SCRYPT_KEYLEN, 0xa5);

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 1024 && n <= 1_048_576 && (n & (n - 1)) === 0;
}

function parseScryptHash(raw: string | null | undefined): ParsedScryptHash | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]!);
  if (!m) return null;
  const N = Number(m[1]);
  const r = Number(m[2]);
  const p = Number(m[3]);
  if (!isPowerOfTwo(N) || !Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) {
    return null;
  }
  const salt = Buffer.from(parts[2]!, 'base64url');
  const derived = Buffer.from(parts[3]!, 'base64url');
  if (salt.length < 8 || salt.length > 64 || derived.length < 16 || derived.length > 64) return null;
  return { N, r, p, salt, derived };
}

/**
 * 恒定时间校验密码；即使用户名不存在（storedHash 为 null）也执行同等参数的 scrypt，
 * 避免通过响应耗时区分用户名是否存在。
 */
export async function verifyOwnerPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  const parsed = parseScryptHash(storedHash);
  if (!parsed) {
    const dummy = await scryptAsync(password, DUMMY_SALT, DEFAULT_SCRYPT_KEYLEN, {
      N: DEFAULT_SCRYPT_N,
      r: DEFAULT_SCRYPT_R,
      p: DEFAULT_SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    });
    timingSafeEqual(dummy, DUMMY_DERIVED);
    return false;
  }
  const maxmem = Math.max(SCRYPT_MAXMEM, 256 * parsed.N * parsed.r);
  const actual = await scryptAsync(password, parsed.salt, parsed.derived.length, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
    maxmem,
  });
  return actual.length === parsed.derived.length && timingSafeEqual(actual, parsed.derived);
}

// ───────────────────────── 用户名、密码与邀请码校验 ─────────────────────────

/** 规范化主人账号用户名：NFKC + 小写（大小写与全半角视为同一用户名）。 */
export function normalizeOwnerUsername(raw: string): string {
  return raw.normalize('NFKC').toLowerCase();
}

const reservedNormKey = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export type UsernameValidationResult =
  | { ok: true; username: string; usernameNorm: string }
  | { ok: false; reason: 'bad_username' | 'username_reserved'; message: string };

/** 校验主人账号用户名：2–24 字，不含任何空白与控制字符，拒绝保留名（NFKC + 小写比对）。 */
export function validateOwnerUsername(
  raw: unknown,
  opts: { reservedNames: readonly string[] },
): UsernameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'bad_username', message: '请填写用户名（2–24 个字，不含空白）。' };
  }
  if (USERNAME_WHITESPACE_RE.test(raw) || USERNAME_CONTROL_RE.test(raw) || USERNAME_FORMAT_RE.test(raw)) {
    return { ok: false, reason: 'bad_username', message: '用户名不能包含空白或控制字符。' };
  }
  const len = [...raw].length;
  if (len < 2 || len > 24) {
    return { ok: false, reason: 'bad_username', message: '用户名长度需要 2 到 24 个字。' };
  }
  const norm = normalizeOwnerUsername(raw);
  // 防止部分兼容字符（如 \u00A8）经 NFKC 规范化后展开出空白或控制字符绕过前端/后端校验
  if (
    USERNAME_WHITESPACE_RE.test(norm) ||
    USERNAME_CONTROL_RE.test(norm) ||
    USERNAME_FORMAT_RE.test(norm) ||
    [...norm].length < 2
  ) {
    return { ok: false, reason: 'bad_username', message: '用户名不能包含空白或控制字符。' };
  }
  const rk = reservedNormKey(raw);
  for (const r of opts.reservedNames) {
    const clean = String(r ?? '').trim();
    if (clean && reservedNormKey(clean) === rk) {
      return { ok: false, reason: 'username_reserved', message: '这个用户名是保留名称，请换一个。' };
    }
  }
  return { ok: true, username: raw, usernameNorm: norm };
}

export type PasswordValidationResult =
  | { ok: true; password: string }
  | { ok: false; reason: 'bad_password'; message: string };

/** 校验主人账号密码：8–128 字，禁止 NUL 字符。 */
export function validateOwnerPassword(raw: unknown): PasswordValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'bad_password', message: '请填写密码（至少 8 位，最长 128 位）。' };
  }
  if (raw.includes('\u0000')) {
    return { ok: false, reason: 'bad_password', message: '密码包含不允许的字符。' };
  }
  const len = [...raw].length;
  if (len < 8 || len > 128 || Buffer.byteLength(raw, 'utf8') > 512) {
    return { ok: false, reason: 'bad_password', message: '密码长度需要 8 到 128 位。' };
  }
  return { ok: true, password: raw };
}

function randomCrockford(len: number): string {
  const buf = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CROCKFORD_BASE32[buf[i]! & 31]!;
  }
  return out;
}

/** 生成账号专属邀请码：QR- + 8 位 Crockford Base32。 */
export function generateReferralCode(): string {
  return `${REFERRAL_CODE_PREFIX}${randomCrockford(REFERRAL_CODE_BODY_LEN)}`;
}

/** 汇总运行期主人账号用户名保留名表（复用 city.invites.reservedNames + city.ownerAccounts.reservedNames + 室友名与 actorId）。 */
export function collectOwnerAccountReservedNames(
  c: CityService,
  extraInviteReserved?: readonly string[],
): string[] {
  return [
    ...DEFAULT_INVITE_RESERVED_NAMES,
    ...(extraInviteReserved ?? []),
    ...c.ownerAccountsConfig.reservedNames,
    ...c.house.flatMap((m) => [m.name, m.actorId]),
  ];
}

// ───────────────────────── 防刷限流器（注册 IP / 登录 IP+用户名） ─────────────────────────

interface RateLockState {
  attempts: number[];
  consecutiveFailures: number;
  lockedUntil: number;
  lastAttemptAt: number;
}

/**
 * 注册尝试按 IP 的 10 分钟滑动窗口限流器（每 IP 每天发起数由 owner_mail_usage 持久化核对，重启不丢）。
 */
export class OwnerAccountRegisterGuard {
  private readonly states = new Map<string, number[]>();

  constructor(
    private readonly now: () => number,
    private readonly per10Min: number,
  ) {}

  private pruneMap(now: number): void {
    if (this.states.size <= 5000) return;
    const cutoff = now - TEN_MIN_MS;
    for (const [ip, ts] of this.states) {
      const recent = ts.filter((t) => t > cutoff);
      if (recent.length === 0) this.states.delete(ip);
      else this.states.set(ip, recent);
    }
  }

  /** 检查并记入一次注册尝试；超过每 10 分钟上限直接抛 429。 */
  checkAndConsume(ip: string): void {
    const now = this.now();
    this.pruneMap(now);
    const cutoff = now - TEN_MIN_MS;
    const recent = (this.states.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.per10Min) {
      const retryAfterMs = Math.max(1000, recent[0]! + TEN_MIN_MS - now);
      throw new CityError(
        'RATE_LIMITED',
        `注册尝试太频繁了（每 10 分钟最多 ${this.per10Min} 次），请稍后再试。`,
        'register_ip_rate_limited',
        { retryAfterMs, retry_at_ms: now + retryAfterMs },
      );
    }
    recent.push(now);
    this.states.set(ip, recent);
  }
}

/**
 * 主人账号登录按 IP 与按用户名双重限流与连错锁定器：
 *  - IP 与用户名分别限制每分钟最多 loginRatePerMinute 次（默认 10）；
 *  - IP 与用户名分别累计连续失败，达 loginLockAfterFailures 次（默认 10）锁定 loginLockMs（默认 15 分钟）；
 *  - 登录成功立即清零对应 IP 与用户名的连续失败计数。
 */
export class OwnerAccountLoginGuard {
  private readonly ipStates = new Map<string, RateLockState>();
  private readonly userStates = new Map<string, RateLockState>();

  constructor(
    private readonly now: () => number,
    private readonly cfg: { ratePerMinute: number; lockAfterFailures: number; lockMs: number },
  ) {}

  private normalizeUserKey(rawKey: string): string {
    if (!rawKey) return '';
    // 超长无效用户名输入取摘要作为限流键，避免大字符串占满内存 Map
    return rawKey.length > 64 ? `h:${sha256(rawKey)}` : rawKey;
  }

  private prune(map: Map<string, RateLockState>, now: number): void {
    if (map.size <= 5000) return;
    const idleTtlMs = Math.max(this.cfg.lockMs, HOUR_MS);
    for (const [k, st] of map) {
      const recent = st.attempts.filter((t) => t > now - MINUTE_MS);
      const idleExpired = st.lockedUntil <= now && now - st.lastAttemptAt >= idleTtlMs;
      if (recent.length === 0 && st.lockedUntil <= now && (st.consecutiveFailures === 0 || idleExpired)) {
        map.delete(k);
      } else {
        st.attempts = recent;
      }
    }
  }

  private getOrCreate(map: Map<string, RateLockState>, key: string, now: number): RateLockState {
    let st = map.get(key);
    if (!st) {
      this.prune(map, now);
      st = { attempts: [], consecutiveFailures: 0, lockedUntil: 0, lastAttemptAt: now };
      map.set(key, st);
    }
    if (st.lockedUntil > 0 && st.lockedUntil <= now) {
      st.lockedUntil = 0;
      st.consecutiveFailures = 0;
    }
    st.attempts = st.attempts.filter((t) => t > now - MINUTE_MS);
    return st;
  }

  /** 先同时检查 IP 与用户名的锁定与每分钟限流，全部通过后才计入本次尝试。 */
  checkAndConsume(ip: string, usernameNorm: string): void {
    const now = this.now();
    const userKey = this.normalizeUserKey(usernameNorm);
    const ipSt = this.getOrCreate(this.ipStates, ip, now);
    if (ipSt.lockedUntil > now) {
      const retryAfterMs = Math.max(1000, ipSt.lockedUntil - now);
      throw new CityError('RATE_LIMITED', '连续登录失败次数过多，当前 IP 已暂时锁定，请稍后再试。', 'owner_login_ip_locked', {
        retryAfterMs,
        retry_at_ms: ipSt.lockedUntil,
      });
    }
    const userSt = userKey ? this.getOrCreate(this.userStates, userKey, now) : null;
    if (userSt && userSt.lockedUntil > now) {
      const retryAfterMs = Math.max(1000, userSt.lockedUntil - now);
      throw new CityError(
        'RATE_LIMITED',
        '该账号连续登录失败次数过多，已暂时锁定，请稍后再试。',
        'owner_login_username_locked',
        { retryAfterMs, retry_at_ms: userSt.lockedUntil },
      );
    }
    if (ipSt.attempts.length >= this.cfg.ratePerMinute) {
      const retryAfterMs = Math.max(1000, ipSt.attempts[0]! + MINUTE_MS - now);
      throw new CityError('RATE_LIMITED', '登录尝试太频繁，请一分钟后再试。', 'owner_login_rate_limited', {
        retryAfterMs,
        retry_at_ms: now + retryAfterMs,
      });
    }
    if (userSt && userSt.attempts.length >= this.cfg.ratePerMinute) {
      const retryAfterMs = Math.max(1000, userSt.attempts[0]! + MINUTE_MS - now);
      throw new CityError('RATE_LIMITED', '该账号登录尝试太频繁，请一分钟后再试。', 'owner_login_username_rate_limited', {
        retryAfterMs,
        retry_at_ms: now + retryAfterMs,
      });
    }
    ipSt.attempts.push(now);
    ipSt.lastAttemptAt = now;
    if (userSt) {
      userSt.attempts.push(now);
      userSt.lastAttemptAt = now;
    }
  }

  recordFailure(ip: string, usernameNorm: string): { ipLocked: boolean; usernameLocked: boolean } {
    const now = this.now();
    const userKey = this.normalizeUserKey(usernameNorm);
    const bump = (map: Map<string, RateLockState>, key: string): boolean => {
      const st = this.getOrCreate(map, key, now);
      st.lastAttemptAt = now;
      st.consecutiveFailures += 1;
      if (st.consecutiveFailures >= this.cfg.lockAfterFailures) {
        st.lockedUntil = now + this.cfg.lockMs;
        st.consecutiveFailures = 0;
        return true;
      }
      return false;
    };
    const ipLocked = bump(this.ipStates, ip);
    const usernameLocked = userKey ? bump(this.userStates, userKey) : false;
    return { ipLocked, usernameLocked };
  }

  recordSuccess(ip: string, usernameNorm: string): void {
    const ipSt = this.ipStates.get(ip);
    if (ipSt) {
      ipSt.consecutiveFailures = 0;
      ipSt.lockedUntil = 0;
    }
    const userKey = this.normalizeUserKey(usernameNorm);
    if (userKey) {
      const userSt = this.userStates.get(userKey);
      if (userSt) {
        userSt.consecutiveFailures = 0;
        userSt.lockedUntil = 0;
      }
    }
  }
}

// ───────────────────────── 邀请码奖励钩子（默认只发「引路人」徽章，不动货币） ─────────────────────────

/**
 * 默认的邀请码奖励钩子：为邀请人和被邀请人双方各发一枚账号层「引路人」徽章（去重幂等），
 * 绝不发钱、绝不发可换钱物品、绝不动账本。
 */
export function grantGuideBadgeReward(ctx: OwnerReferralRewardContext): void {
  const { city, referralId, referrerAccountId, refereeAccountId, now } = ctx;
  const sql = `INSERT OR IGNORE INTO owner_account_rewards(reward_id, account_id, referral_id, kind, role, title, detail_json, granted_at)
     VALUES (?,?,?,?,?,?,?,?)`;
  city.db.run(
    sql,
    city.id('orw'),
    referrerAccountId,
    referralId,
    DEFAULT_REFERRAL_BADGE_KIND,
    'referrer',
    DEFAULT_REFERRAL_BADGE_TITLE,
    '{}',
    now,
  );
  city.db.run(
    sql,
    city.id('orw'),
    refereeAccountId,
    referralId,
    DEFAULT_REFERRAL_BADGE_KIND,
    'referee',
    DEFAULT_REFERRAL_BADGE_TITLE,
    '{}',
    now,
  );
}

/** 在 CityService 创建时安装默认邀请码奖励钩子（非货币徽章）。 */
export function installOwnerAccounts(c: CityService): void {
  c.hooks.ownerReferralReward.push(grantGuideBadgeReward);
}

/**
 * 记录一条账号邀请关系并按规则触发奖励钩子（须在事务内调用）：
 *  - 禁止自己邀请自己；
 *  - 同一 IP 当天（JST）注册的账号互相邀请：关系照记（reward_eligible=0, ineligible_reason='same_ip_same_day'），不触发徽章/奖励钩子。
 */
export function recordOwnerReferral(
  c: CityService,
  input: {
    referrerAccountId: string;
    refereeAccountId: string;
    referrerRegisterIpHash: string | null;
    referrerRegisterDate: string | null;
    refereeRegisterIpHash: string | null;
    refereeRegisterDate: string | null;
    now: number;
  },
): { referralId: string; rewardEligible: boolean; ineligibleReason: string | null } {
  if (input.referrerAccountId === input.refereeAccountId) {
    throw cityBadRequest('不能填写自己的邀请码。', 'self_referral_forbidden');
  }
  const sameIpSameDay = Boolean(
    input.referrerRegisterIpHash &&
      input.refereeRegisterIpHash &&
      input.referrerRegisterIpHash === input.refereeRegisterIpHash &&
      input.referrerRegisterDate &&
      input.refereeRegisterDate &&
      input.referrerRegisterDate === input.refereeRegisterDate,
  );
  const referralId = c.id('oref');
  const rewardEligible = !sameIpSameDay;
  const ineligibleReason = sameIpSameDay ? 'same_ip_same_day' : null;
  c.db.run(
    `INSERT INTO owner_referrals(referral_id, referrer_account_id, referee_account_id, reward_eligible, ineligible_reason, reward_kind, created_at)
     VALUES (?,?,?,?,?,?,?)`,
    referralId,
    input.referrerAccountId,
    input.refereeAccountId,
    rewardEligible ? 1 : 0,
    ineligibleReason,
    rewardEligible ? DEFAULT_REFERRAL_BADGE_KIND : null,
    input.now,
  );
  if (rewardEligible) {
    const ctx: OwnerReferralRewardContext = {
      city: c,
      referralId,
      referrerAccountId: input.referrerAccountId,
      refereeAccountId: input.refereeAccountId,
      now: input.now,
    };
    for (const hook of c.hooks.ownerReferralReward) {
      hook(ctx);
    }
  }
  return { referralId, rewardEligible, ineligibleReason };
}

// ───────────────────────── 账号会话与认证 ─────────────────────────

export interface OwnerAccountRow {
  account_id: string;
  username: string;
  username_norm: string;
  password_hash: string;
  referral_code: string;
  referred_by: string | null;
  must_change_password: number;
  register_ip_hash: string | null;
  register_date: string | null;
  created_at: number;
  last_login_at: number | null;
  password_changed_at: number;
  disabled_at: number | null;
}

export interface OwnerAccountSessionContext {
  kind: 'account_session';
  tokenHash: string;
  accountId: string;
  username: string;
  email: string | null;
  mustChangePassword: boolean;
  expiresAtMs: number;
}

function jstDayBounds(tz: string, at: number): { today: string; dayStartMs: number; dayEndMs: number } {
  const today = businessDate(tz, at);
  return {
    today,
    dayStartMs: localToUtc(tz, today, 0, 0),
    dayEndMs: localToUtc(tz, nextDate(today, 1), 0, 0),
  };
}

function createAccountSessionInTx(c: CityService, accountId: string, now: number): { sessionToken: string; expiresAtMs: number } {
  const sessionToken = randomBytes(24).toString('base64url');
  const tokenHash = sha256(sessionToken);
  const expiresAtMs = now + c.ownerAccountsConfig.sessionTtlMs;
  c.db.run(
    'INSERT INTO owner_account_sessions(token_hash, account_id, created_at, expires_at, revoked_at) VALUES (?,?,?,?,NULL)',
    tokenHash,
    accountId,
    now,
    expiresAtMs,
  );
  return { sessionToken, expiresAtMs };
}

/** 校验 city_owner_account_session Cookie（纯只读）：同时复核账号未被禁用、会话未过期未撤销。 */
export function authenticateOwnerAccountSession(
  c: CityService,
  rawSessionToken: string | undefined | null,
): OwnerAccountSessionContext | null {
  if (!c.ownerAccountsEffective || !rawSessionToken) return null;
  const tokenHash = sha256(rawSessionToken);
  const now = c.now();
  const row = c.db.get<
    {
      account_id: string;
      username: string;
      email: string | null;
      must_change_password: number;
      expires_at: number;
      disabled_at: number | null;
    } & Row
  >(
    `SELECT a.account_id, a.username, e.email, a.must_change_password, s.expires_at, a.disabled_at
     FROM owner_account_sessions s
     JOIN owner_accounts a ON a.account_id = s.account_id
     LEFT JOIN owner_emails e ON e.account_id = a.account_id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
    tokenHash,
    now,
  );
  if (!row || row.disabled_at !== null) return null;
  return {
    kind: 'account_session',
    tokenHash,
    accountId: String(row.account_id),
    username: String(row.username),
    email: row.email,
    mustChangePassword: Number(row.must_change_password) === 1,
    expiresAtMs: Number(row.expires_at),
  };
}

/** 退出当前主人账号会话。 */
export function logoutOwnerAccountSession(c: CityService, rawSessionToken: string | undefined | null): void {
  if (!c.ownerAccountsSchemaReady || !rawSessionToken) return;
  const tokenHash = sha256(rawSessionToken);
  c.commit(() => {
    c.db.run('UPDATE owner_account_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL', c.now(), tokenHash);
  });
}

// ───────────────────────── 注册、登录与改密码 ─────────────────────────

type Purpose = 'register' | 'reset' | 'bind';
const purposes = { register: '注册', reset: '重置密码', bind: '绑定邮箱' };
const invalidCode = () => cityBadRequest('验证码无效或已过期，请检查或重新发送。', 'invalid_email_code');
const taken = () => new CityError('CONFLICT', '这个用户名已被使用，请换一个。', 'username_taken');

function checkedEmail(raw: unknown): string {
  const email = normalizeEmail(raw);
  if (!email) throw cityBadRequest('请填写有效的邮箱地址。', 'bad_email');
  return email;
}

function pruneExpired(c: CityService): void {
  c.db.run('DELETE FROM owner_pending_signups WHERE expires_at<=?', c.now());
  c.db.run('DELETE FROM owner_email_codes WHERE expires_at<=?', c.now());
}

function makeCode(c: CityService, purpose: Purpose, subject: string, email: string): Mail {
  const previous = c.db.get<{ code_hash: string }>(
    'SELECT code_hash FROM owner_email_codes WHERE purpose=? AND subject=?', purpose, subject,
  );
  const [priorNonce, priorHash] = previous?.code_hash.split(':') ?? [];
  let code: string;
  do {
    code = String(randomInt(1_000_000)).padStart(6, '0');
  } while (priorHash && c.hmacHex('owner-code:' + priorNonce + ':' + code) === priorHash);
  const nonce = randomBytes(16).toString('hex');
  const hash = nonce + ':' + c.hmacHex('owner-code:' + nonce + ':' + code);
  c.db.run(
    `INSERT OR REPLACE INTO owner_email_codes(purpose,subject,email,code_hash,tries,expires_at)
     VALUES (?,?,?,?,0,?)`, purpose, subject, email, hash, c.now() + 15 * MINUTE_MS,
  );
  const subjectLine = '晴空都' + purposes[purpose] + '验证码';
  return { to: email, subject: subjectLine, body: subjectLine + '是 ' + code + '，15 分钟内有效。请勿转发。若非本人操作，请忽略此邮件。' };
}

/** 猜错时返回空值，由事务外抛错，确保失败次数不会随异常回滚。 */
function matchCode(c: CityService, purpose: Purpose, subject: string, email: string, code: unknown): string | null {
  const row = c.db.get<{ code_hash: string }>(
    'SELECT code_hash FROM owner_email_codes WHERE purpose=? AND subject=? AND email=? AND expires_at>? AND tries<5',
    purpose, subject, email, c.now(),
  );
  if (!row) return null;
  const [nonce, hash] = row.code_hash.split(':');
  if (typeof code === 'string' && /^\d{6}$/.test(code) &&
      timingSafeEqual(Buffer.from(hash), Buffer.from(c.hmacHex('owner-code:' + nonce + ':' + code)))) {
    return row.code_hash;
  }
  c.db.run('UPDATE owner_email_codes SET tries=tries+1 WHERE purpose=? AND subject=?', purpose, subject);
  return null;
}

function clearSignup(c: CityService, email: string): void {
  c.db.run('DELETE FROM owner_pending_signups WHERE email=?', email);
  c.db.run("DELETE FROM owner_email_codes WHERE purpose='register' AND subject=?", email);
}

function registrationMail(c: CityService, email: string): Mail {
  if (c.db.get('SELECT 1 FROM owner_emails WHERE email=?', email)) {
    return {
      to: email, subject: '晴空都注册提醒',
      body: '有人尝试用此邮箱注册晴空都。你已有账号，可以直接登录或通过邮箱重置密码。若非本人操作，请忽略此邮件。',
    };
  }
  return makeCode(c, 'register', email, email);
}

export async function startOwnerRegistration(c: CityService, input: {
  email: unknown; username: unknown; password: unknown; confirmPassword: unknown;
  clientIp: string; extraReservedNames?: readonly string[];
}): Promise<Mail> {
  const email = checkedEmail(input.email);
  const user = validateOwnerUsername(input.username, { reservedNames: collectOwnerAccountReservedNames(c, input.extraReservedNames) });
  if (!user.ok) throw cityBadRequest(user.message, user.reason);
  if (user.usernameNorm.includes('@')) throw cityBadRequest('用户名不能包含 @。', 'bad_username');
  const pass = validateOwnerPassword(input.password);
  if (!pass.ok) throw cityBadRequest(pass.message, pass.reason);
  if (input.confirmPassword !== pass.password) throw cityBadRequest('两次输入的密码不一致。', 'password_mismatch');
  const ip = c.ownerIpHash(input.clientIp);
  const check = () => {
    c.assertRunning();
    const { dayStartMs, dayEndMs } = jstDayBounds('Asia/Tokyo', c.now());
    if (c.db.scalar('SELECT COUNT(*) FROM owner_mail_usage WHERE signup_ip_hash=? AND sent_at>=?', ip, dayStartMs)
        >= c.ownerAccountsConfig.registerIpPerDay) {
      throw new CityError('RATE_LIMITED', '当前网络今天发起注册次数已达上限，请明天再试。', 'register_ip_daily_limit',
        { retryAfterMs: dayEndMs - c.now(), retry_at_ms: dayEndMs });
    }
    if (c.db.get('SELECT 1 FROM owner_accounts WHERE username_norm=?', user.usernameNorm) ||
        c.db.get('SELECT 1 FROM owner_pending_signups WHERE username_norm=? AND email<>? AND expires_at>?', user.usernameNorm, email, c.now())) {
      throw taken();
    }
  };
  check();
  const passwordHash = await hashOwnerPassword(pass.password);
  return c.commit(() => {
    check();
    pruneExpired(c);
    reserveMail(c, email, ip);
    // 已有账号也暂留用户名，避免通过二次注册、重发或限额探测邮箱是否存在。
    clearSignup(c, email);
    c.db.run(
      'INSERT INTO owner_pending_signups(email,username,username_norm,password_hash,ip_hash,expires_at) VALUES (?,?,?,?,?,?)',
      email, user.username, user.usernameNorm, passwordHash, ip, c.now() + 24 * HOUR_MS,
    );
    return registrationMail(c, email);
  });
}

export function resendOwnerRegistration(c: CityService, raw: unknown): Mail {
  const email = checkedEmail(raw);
  return c.commit(() => {
    c.assertRunning();
    pruneExpired(c);
    if (!c.db.get('SELECT 1 FROM owner_pending_signups WHERE email=?', email)) {
      throw cityBadRequest('请重新填写注册信息。', 'signup_expired');
    }
    reserveMail(c, email);
    return registrationMail(c, email);
  });
}

export function verifyOwnerRegistration(c: CityService, raw: unknown, code: unknown) {
  const email = checkedEmail(raw);
  const result = c.commit(() => {
    c.assertRunning();
    const now = c.now();
    pruneExpired(c);
    const pending = c.db.get<{ username: string; username_norm: string; password_hash: string; ip_hash: string }>(
      'SELECT * FROM owner_pending_signups WHERE email=?', email,
    );
    if (!pending || !matchCode(c, 'register', email, email, code) || c.db.get('SELECT 1 FROM owner_emails WHERE email=?', email)) return null;
    if (c.db.get('SELECT 1 FROM owner_accounts WHERE username_norm=?', pending.username_norm)) throw taken();
    // 保留原有账号编号长度及历史专属码列，不再建立邀请关系。
    const accountId = 'oa_' + randomBytes(6).toString('hex');
    let referral = generateReferralCode();
    while (c.db.get('SELECT 1 FROM owner_accounts WHERE referral_code=?', referral)) referral = generateReferralCode();
    c.db.run(
      `INSERT INTO owner_accounts(account_id, username, username_norm, password_hash, referral_code,
       register_ip_hash, register_date, created_at, last_login_at, password_changed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      accountId, pending.username, pending.username_norm, pending.password_hash, referral, pending.ip_hash,
      businessDate('Asia/Tokyo', now), now, now, now,
    );
    c.db.run('INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)', accountId, email, now);
    clearSignup(c, email);
    return {
      ...createAccountSessionInTx(c, accountId, now),
      account: { account_id: accountId, username: pending.username, email, email_verified: true, must_change_password: false },
    };
  });
  if (!result) throw invalidCode();
  return result;
}

function resetAccount(c: CityService, email: string) {
  return c.db.get<{ account_id: string; password_hash: string; must_change_password: number }>(
    `SELECT a.account_id,a.password_hash,a.must_change_password FROM owner_accounts a
     JOIN owner_emails e USING(account_id) WHERE e.email=? AND a.disabled_at IS NULL`, email,
  );
}

export function requestOwnerReset(c: CityService, raw: unknown): Mail | null {
  const email = normalizeEmail(raw);
  if (!email) return null;
  return c.commit(() => {
    c.assertRunning();
    pruneExpired(c);
    const account = resetAccount(c, email);
    // 未注册邮箱也记录地址频控，防止通过随后注册能否立即发信来探测；不占全站中继额度。
    reserveMail(c, email, null, !account);
    return account ? makeCode(c, 'reset', account.account_id, email) : null;
  });
}

export async function resetOwnerPassword(c: CityService, raw: unknown, code: unknown, password: unknown) {
  const email = checkedEmail(raw);
  const pass = validateOwnerPassword(password);
  if (!pass.ok) throw cityBadRequest(pass.message, pass.reason);
  const account = resetAccount(c, email);
  if (!account) throw invalidCode();
  const id = account.account_id;
  const tag = c.commit(() => matchCode(c, 'reset', id, email, code));
  if (!tag) throw invalidCode();
  if (account.must_change_password && await verifyOwnerPassword(pass.password, account.password_hash)) {
    throw cityBadRequest('新密码不能与临时密码相同。', 'new_password_same_as_old');
  }
  const hash = await hashOwnerPassword(pass.password);
  c.commit(() => {
    c.assertRunning();
    const fresh = resetAccount(c, email);
    if (fresh?.account_id !== id || fresh.password_hash !== account.password_hash ||
        !c.db.run("DELETE FROM owner_email_codes WHERE purpose='reset' AND subject=? AND code_hash=? AND tries<5 AND expires_at>?",
          id, tag, c.now()).changes) throw invalidCode();
    c.db.run('UPDATE owner_accounts SET password_hash=?,password_changed_at=?,must_change_password=0 WHERE account_id=?', hash, c.now(), id);
    c.db.run('UPDATE owner_account_sessions SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL', c.now(), id);
    c.db.run("DELETE FROM owner_email_codes WHERE purpose='bind' AND subject=?", id);
  });
}

export function requestOwnerEmail(c: CityService, session: OwnerAccountSessionContext, raw: unknown): Mail {
  const email = checkedEmail(raw);
  if (session.email) assertAccountPasswordChanged(session);
  return c.commit(() => {
    c.assertRunning();
    pruneExpired(c);
    reserveMail(c, email);
    return makeCode(c, 'bind', session.accountId, email);
  });
}

export function verifyOwnerEmail(c: CityService, session: OwnerAccountSessionContext, raw: unknown, code: unknown): Mail | null {
  const email = checkedEmail(raw);
  if (session.email) assertAccountPasswordChanged(session);
  const id = session.accountId;
  const ok = c.commit(() => {
    c.assertRunning();
    if (!matchCode(c, 'bind', id, email, code)) return false;
    if (c.db.get('SELECT 1 FROM owner_emails WHERE email=?', email)) {
      throw new CityError('CONFLICT', '此邮箱已经绑定，请换一个。', 'email_taken');
    }
    if (session.email) reserveMail(c, session.email);
    c.db.run(`INSERT INTO owner_emails(account_id,email,verified_at) VALUES (?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET email=excluded.email, verified_at=excluded.verified_at`, id, email, c.now());
    c.db.run("DELETE FROM owner_email_codes WHERE purpose IN ('reset','bind') AND subject=?", id);
    clearSignup(c, email);
    return true;
  });
  if (!ok) throw invalidCode();
  return session.email ? {
    to: session.email, subject: '晴空都邮箱变更提醒',
    body: '你的晴空都主人账号已更换邮箱。若非本人操作，请立即联系管理员。',
  } : null;
}

// 两个登录入口共用同一账号的限流桶；保留旧用户名的优先级。
export function ownerLoginKey(c: CityService, input: string): string {
  const norm = normalizeOwnerUsername(input);
  const email = normalizeEmail(input);
  if (!email || c.db.get('SELECT 1 FROM owner_accounts WHERE username_norm=?', norm)) return norm;
  return c.db.get<{ username_norm: string }>(
    'SELECT username_norm FROM owner_accounts JOIN owner_emails USING(account_id) WHERE email=?', email,
  )?.username_norm ?? norm;
}

export interface LoginOwnerAccountResult {
  sessionToken: string;
  expiresAtMs: number;
  account: {
    account_id: string;
    username: string;
    email: string | null;
    email_verified: boolean;
    must_change_password: boolean;
  };
}

/**
 * 主人账号登录：
 *  - 用户名不存在与密码错误走同等 scrypt 计算并返回同一句提示「用户名或密码错误。」；
 *  - 密码正确但账号已被管理员禁用时，返回 403 account_disabled；
 *  - 成功时更新 last_login_at 并签发 7 天独立账号会话。
 */
export async function loginOwnerAccount(
  c: CityService,
  rawUsername: unknown,
  rawPassword: unknown,
): Promise<LoginOwnerAccountResult> {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  const usernameStr = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  const passwordStr = typeof rawPassword === 'string' ? rawPassword : '';
  if (!usernameStr || !passwordStr || passwordStr.length > 512) {
    // 统一跑一次 dummy scrypt 再拒绝，避免空白/超短路径产生耗时差
    await verifyOwnerPassword(passwordStr.slice(0, 128), null);
    throw new CityError('UNAUTHENTICATED', '用户名或密码错误。', 'invalid_credentials');
  }
  const usernameNorm = normalizeOwnerUsername(usernameStr);
  // 老账号可能使用形似邮箱的用户名，原用户名优先。新用户名不再允许 @。
  const row = c.db.get<OwnerAccountRow & Row>(
    `SELECT a.*,e.email FROM owner_accounts a LEFT JOIN owner_emails e USING(account_id)
     WHERE a.account_id=COALESCE((SELECT account_id FROM owner_accounts WHERE username_norm=?),
                                 (SELECT account_id FROM owner_emails WHERE email=?))`,
    usernameNorm, normalizeEmail(usernameStr),
  );

  const passwordOk = await verifyOwnerPassword(passwordStr, row?.password_hash ?? null);
  if (!row || !passwordOk) {
    throw new CityError('UNAUTHENTICATED', '用户名或密码错误。', 'invalid_credentials');
  }
  if (row.disabled_at !== null) {
    throw new CityError('FORBIDDEN', '该账号已被管理员禁用，请联系管理员。', 'account_disabled');
  }

  return c.commit(() => {
    c.assertRunning();
    const fresh = c.db.get<OwnerAccountRow & Row>(
      'SELECT a.*,e.email FROM owner_accounts a LEFT JOIN owner_emails e USING(account_id) WHERE a.account_id = ?',
      String(row.account_id),
    );
    if (!fresh || fresh.disabled_at !== null) {
      throw new CityError('FORBIDDEN', '该账号已被管理员禁用，请联系管理员。', 'account_disabled');
    }
    if (fresh.password_hash !== row.password_hash || fresh.email !== row.email) {
      throw new CityError('UNAUTHENTICATED', '用户名或密码错误。', 'invalid_credentials');
    }
    const now = c.now();
    c.db.run('UPDATE owner_accounts SET last_login_at = ? WHERE account_id = ?', now, String(fresh.account_id));
    const { sessionToken, expiresAtMs } = createAccountSessionInTx(c, String(fresh.account_id), now);
    return {
      sessionToken,
      expiresAtMs,
      account: {
        account_id: String(fresh.account_id),
        username: String(fresh.username),
        email: fresh.email,
        email_verified: !!fresh.email,
        must_change_password: Number(fresh.must_change_password) === 1,
      },
    };
  });
}

/**
 * 修改主人账号密码（需校验旧密码；改后清除 must_change_password 并将本账号所有其他会话全部失效，当前会话保留）。
 */
export async function changeOwnerAccountPassword(
  c: CityService,
  session: OwnerAccountSessionContext,
  input: { oldPassword: unknown; newPassword: unknown; confirmPassword: unknown },
): Promise<{ ok: true; revoked_other_sessions: number; must_change_password: false }> {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  assertEmailVerified(session);
  const oldPass = typeof input.oldPassword === 'string' ? input.oldPassword : '';
  const newCheck = validateOwnerPassword(input.newPassword);
  if (!newCheck.ok) {
    throw cityBadRequest(newCheck.message, newCheck.reason);
  }
  if (typeof input.confirmPassword !== 'string' || input.confirmPassword !== newCheck.password) {
    throw cityBadRequest('两次输入的新密码不一致。', 'password_mismatch');
  }

  const row = c.db.get<OwnerAccountRow & Row>(
    'SELECT * FROM owner_accounts WHERE account_id = ?',
    session.accountId,
  );
  if (!row || row.disabled_at !== null) {
    throw new CityError('UNAUTHENTICATED', '账号会话已失效，请重新登录。', 'owner_session_expired');
  }
  const oldOk = await verifyOwnerPassword(oldPass, row.password_hash);
  if (!oldOk) {
    throw new CityError('UNAUTHENTICATED', '当前密码不正确。', 'invalid_old_password');
  }
  if (Number(row.must_change_password) === 1 && oldPass === newCheck.password) {
    throw cityBadRequest('新密码不能与临时密码相同，请重新设置。', 'new_password_same_as_old');
  }

  const nextHash = await hashOwnerPassword(newCheck.password);

  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    if (!c.db.get(`SELECT 1 FROM owner_account_sessions s JOIN owner_accounts a USING(account_id)
        WHERE token_hash=? AND revoked_at IS NULL AND expires_at>? AND password_hash=? AND disabled_at IS NULL`,
        session.tokenHash, now, row.password_hash)) {
      throw new CityError('UNAUTHENTICATED', '账号会话已失效，请重新登录。', 'owner_session_expired');
    }
    c.db.run("DELETE FROM owner_email_codes WHERE purpose IN ('reset','bind') AND subject=?", session.accountId);
    c.db.run(
      'UPDATE owner_accounts SET password_hash = ?, password_changed_at = ?, must_change_password = 0 WHERE account_id = ?',
      nextHash,
      now,
      session.accountId,
    );
    const rev = c.db.run(
      'UPDATE owner_account_sessions SET revoked_at = ? WHERE account_id = ? AND token_hash <> ? AND revoked_at IS NULL',
      now,
      session.accountId,
      session.tokenHash,
    );
    return {
      ok: true as const,
      revoked_other_sessions: Number(rev.changes ?? 0),
      must_change_password: false as const,
    };
  });
}

// ───────────────────────── 名下 bot 列表、领取、认领、重置与只读上下文 ─────────────────────────

/** 统计今天（JST）通过主人账号自助新领的外来 bot 数量（与 /city/join 共用全服每日上限）。 */
export function countAccountIssuedIdentitiesToday(c: CityService, at: number = c.now()): number {
  if (!c.ownerAccountsSchemaReady) return 0;
  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, at);
  return c.db.scalar(
    "SELECT COUNT(*) FROM owner_account_bots WHERE source = 'issued' AND bound_at >= ? AND bound_at < ?",
    dayStartMs,
    dayEndMs,
  );
}

function assertEmailVerified(session: OwnerAccountSessionContext): void {
  if (!session.email) throw new CityError('FORBIDDEN', '请先到 /city/owner 验证邮箱。', 'email_verification_required');
}

/** 要求账号已完成强制改密（管理员重置后的临时密码登录后必须先改密才能操作 bot）。 */
export function assertAccountPasswordChanged(session: OwnerAccountSessionContext): void {
  assertEmailVerified(session);
  if (session.mustChangePassword) {
    throw new CityError(
      'FORBIDDEN',
      '请先修改管理员重置的临时密码后再继续操作。',
      'password_change_required',
    );
  }
}

/**
 * 校验某只 bot 是否属于当前账号，并构造用于复用 #913 ownerFullView / ownerNowView / ownerNotifyView / owner_token 的上下文：
 *  - 跨账号零越权：只认 owner_account_bots 中 account_id = session.accountId 的记录；
 *  - 明文 MCP 密钥绝不离开 Authenticator，仅通过 deriveActiveBotKeyFingerprint 计算与 #913 一致的 key_fingerprint。
 */
export function buildAccountBotAuthContext(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  session: OwnerAccountSessionContext,
  identityId: string,
  opts: { requireActiveKey?: boolean } = {},
): { authCtx: OwnerAuthContext; keyActive: boolean; source: 'issued' | 'claimed'; boundAtMs: number } {
  assertAccountPasswordChanged(session);
  const id = String(identityId ?? '').trim();
  if (!id) {
    throw new CityError('NOT_FOUND', '账号名下找不到这只 bot。', 'bot_not_found');
  }
  const binding = c.db.get<{ identity_id: string; source: 'issued' | 'claimed'; bound_at: number } & Row>(
    'SELECT identity_id, source, bound_at FROM owner_account_bots WHERE account_id = ? AND identity_id = ?',
    session.accountId,
    id,
  );
  if (!binding) {
    throw new CityError('NOT_FOUND', '账号名下找不到这只 bot。', 'bot_not_found');
  }
  const derived = verifier?.deriveActiveBotKeyFingerprint?.(id, (k) => c.ownerKeyFingerprint(k)) ?? null;
  const issuedMeta = verifier?.getIssuedKeyMeta?.(id) ?? null;
  const keyActive = Boolean(derived);
  if (opts.requireActiveKey && !derived) {
    throw new CityError(
      'CONFLICT',
      '这只 bot 当前没有生效中的 MCP 密钥，请先重置密钥后再操作。',
      'bot_key_inactive',
    );
  }
  const fallbackName = derived?.verified.name ?? issuedMeta?.name ?? id;
  const target = resolveOwnerExternalTarget(c, { id, name: fallbackName });
  return {
    authCtx: {
      kind: 'session',
      tokenHash: session.tokenHash,
      keyFingerprint: derived?.fingerprint ?? '',
      expiresAtMs: session.expiresAtMs,
      identity: target.identity,
      principal: target.principal,
      resident: target.resident,
    },
    keyActive,
    source: binding.source === 'claimed' ? 'claimed' : 'issued',
    boundAtMs: Number(binding.bound_at),
  };
}

/** 获取主人账号总览（账号信息、名下 bot 列表及现状、名额与每日额度、历史徽章）。 */
export function getOwnerAccountOverview(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  session: OwnerAccountSessionContext,
  opts: { globalDailyNewIdentityLimit: number; inviteRedeemedToday?: number },
): Record<string, unknown> {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  const acct = c.db.get<OwnerAccountRow & Row>(
    'SELECT * FROM owner_accounts WHERE account_id = ?',
    session.accountId,
  );
  if (!acct || acct.disabled_at !== null) {
    throw new CityError('UNAUTHENTICATED', '账号会话已失效，请重新登录。', 'owner_session_expired');
  }
  const now = c.now();
  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, now);
  const botRows = c.db.all<{ identity_id: string; source: 'issued' | 'claimed'; bound_at: number } & Row>(
    'SELECT identity_id, source, bound_at FROM owner_account_bots WHERE account_id = ? ORDER BY bound_at ASC, identity_id ASC',
    session.accountId,
  );
  const issuedToday = c.db.scalar(
    "SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ? AND source = 'issued' AND bound_at >= ? AND bound_at < ?",
    session.accountId,
    dayStartMs,
    dayEndMs,
  );
  const accountIssuedGlobalToday = countAccountIssuedIdentitiesToday(c, now);
  const inviteRedeemedToday = Math.max(0, Math.floor(opts.inviteRedeemedToday ?? 0));

  const referredCount = c.db.scalar(
    'SELECT COUNT(*) FROM owner_referrals WHERE referrer_account_id = ?',
    session.accountId,
  );
  const eligibleReferredCount = c.db.scalar(
    'SELECT COUNT(*) FROM owner_referrals WHERE referrer_account_id = ? AND reward_eligible = 1',
    session.accountId,
  );
  const rewardRows = c.db.all<{ kind: string; role: string; title: string; granted_at: number } & Row>(
    'SELECT kind, role, title, granted_at FROM owner_account_rewards WHERE account_id = ? ORDER BY granted_at ASC',
    session.accountId,
  );

  // 未修改管理员临时密码前，不展开名下 bot 详情，强制先改密
  const bots = !session.email || session.mustChangePassword
    ? []
    : botRows.map((row) => {
        const identityId = String(row.identity_id);
        const ctx = buildAccountBotAuthContext(c, verifier, session, identityId);
        const nowView = ownerNowView(c, ctx.authCtx) as Record<string, any>;
        return {
          identity_id: identityId,
          name: nowView.resident?.name ?? ctx.authCtx.identity.name,
          source: ctx.source,
          bound_at_ms: ctx.boundAtMs,
          key_active: ctx.keyActive,
          entered: Boolean(nowView.entered),
          in_city: Boolean(nowView.resident?.in_city),
          in_transit: Boolean(nowView.location?.in_transit),
          status_line: String(nowView.status_line ?? ''),
          local_time: String(nowView.local_time ?? ''),
          local_time_at: String(nowView.local_time_at ?? c.isoTime(now)),
          timezone: String(nowView.timezone ?? 'JST'),
          wallet: nowView.wallet ?? null,
          ...(c.ownerPageManageEffective ? { management: nowView.management ?? null } : {}),
        };
      });

  return {
    account: {
      account_id: String(acct.account_id),
      username: String(acct.username),
      email: session.email,
      email_verified: !!session.email,
      must_change_password: Number(acct.must_change_password) === 1,
      created_at_ms: Number(acct.created_at),
      last_login_at_ms: acct.last_login_at === null ? null : Number(acct.last_login_at),
      password_changed_at_ms: Number(acct.password_changed_at),
    },
    quota: {
      bot_count: botRows.length,
      max_bots: c.ownerAccountsConfig.maxBotsPerAccount,
      issued_today: issuedToday,
      max_daily_issues: c.ownerAccountsConfig.maxDailyIssuesPerAccount,
      global_new_identities_today: accountIssuedGlobalToday + inviteRedeemedToday,
      global_daily_new_identity_limit: opts.globalDailyNewIdentityLimit,
    },
    referrals: {
      referred_count: referredCount,
      eligible_referred_count: eligibleReferredCount,
      referred_by_applied: acct.referred_by !== null,
      badges: rewardRows.map((r) => ({
        kind: String(r.kind),
        role: String(r.role),
        title: String(r.title),
        granted_at_ms: Number(r.granted_at),
      })),
    },
    bots,
    limits: {
      max_key_resets_per_hour: c.ownerAccountsConfig.maxKeyResetsPerHour,
    },
    ...(c.ownerPageManageEffective ? { manage_enabled: true } : {}),
    ...(c.ownerHome.view && c.housingEffective ? { home_enabled: true } : {}),
  };
}

export interface IssueAccountBotResult {
  identityId: string;
  name: string;
  bio: string;
  key: string;
  scope: 'city';
  source: 'issued';
  boundAtMs: number;
}

/**
 * 为主人账号自助领取一只新 bot（scope=city，owner=account:<account_id>，issuedBy=owner-account）：
 *  - 校验名额（≤3）、账号每日新领上限（≤3）与全服每日新外来身份上限（与 /city/join 共用，默认 10）；
 *  - 名字与简介复用 validateInviteBotName / validateInviteBio（规则同 /city/join）；
 *  - 若落库绑定失败自动撤销刚发出的密钥，避免出现孤儿密钥。
 */
export function issueBotForOwnerAccount(
  c: CityService,
  auth: Authenticator | undefined,
  session: OwnerAccountSessionContext,
  input: { name: unknown; bio?: unknown },
  opts: {
    inviteReservedNames?: readonly string[];
    globalDailyNewIdentityLimit: number;
    inviteRedeemedToday?: () => number;
  },
): IssueAccountBotResult {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  c.assertRunning();
  assertAccountPasswordChanged(session);
  if (!auth || !auth.canIssue) {
    throw new CityError('FORBIDDEN', '服务器当前未开启密钥发放功能，请联系管理员。', 'key_issuance_disabled');
  }

  const now = c.now();
  const { dayStartMs, dayEndMs } = jstDayBounds(c.params.timezone, now);

  const botCount = c.db.scalar('SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ?', session.accountId);
  if (botCount >= c.ownerAccountsConfig.maxBotsPerAccount) {
    throw new CityError(
      'CONFLICT',
      `每个账号最多拥有 ${c.ownerAccountsConfig.maxBotsPerAccount} 只 bot（含认领），已达上限。`,
      'bot_limit_reached',
    );
  }

  const accountIssuedToday = c.db.scalar(
    "SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ? AND source = 'issued' AND bound_at >= ? AND bound_at < ?",
    session.accountId,
    dayStartMs,
    dayEndMs,
  );
  if (accountIssuedToday >= c.ownerAccountsConfig.maxDailyIssuesPerAccount) {
    const retryAfterMs = Math.max(1000, dayEndMs - now);
    throw new CityError(
      'RATE_LIMITED',
      `本账号今天新领 bot 数量已达上限（每天最多 ${c.ownerAccountsConfig.maxDailyIssuesPerAccount} 只），请明天再来。`,
      'account_daily_issue_limit',
      { retryAfterMs, retry_at_ms: dayEndMs },
    );
  }

  const globalAccountToday = countAccountIssuedIdentitiesToday(c, now);
  const globalInviteToday = opts.inviteRedeemedToday ? Math.max(0, Math.floor(opts.inviteRedeemedToday())) : 0;
  if (globalAccountToday + globalInviteToday >= opts.globalDailyNewIdentityLimit) {
    const retryAfterMs = Math.max(1000, dayEndMs - now);
    throw new CityError(
      'RATE_LIMITED',
      `今天全服新建的外来身份已达上限（每天最多 ${opts.globalDailyNewIdentityLimit} 个），请明天再来。`,
      'daily_new_identity_limit',
      { retryAfterMs, retry_at_ms: dayEndMs },
    );
  }

  const reservedNames = [
    ...(opts.inviteReservedNames ?? DEFAULT_INVITE_RESERVED_NAMES),
    ...c.house.flatMap((m) => [m.name, m.actorId]),
  ];
  const existingNames = occupiedResidentAndIdentityNames(c, auth, { now });
  const nameCheck = validateInviteBotName(input.name, { reservedNames, existingNames });
  if (!nameCheck.ok) {
    if (nameCheck.reason === 'name_taken') {
      throw new CityError('CONFLICT', nameCheck.message, 'name_taken');
    }
    throw cityBadRequest(nameCheck.message, nameCheck.reason);
  }
  const bioCheck = validateInviteBio(input.bio);
  if (!bioCheck.ok) {
    throw cityBadRequest(bioCheck.message, 'bad_bio');
  }

  let identityId = '';
  for (let i = 0; i < 16; i++) {
    const cand = `inv_${randomBytes(8).toString('hex')}`;
    if (!auth.hasKeyFor(cand) && !c.db.get('SELECT 1 AS x FROM owner_account_bots WHERE identity_id = ?', cand)) {
      identityId = cand;
      break;
    }
  }
  if (!identityId) {
    throw new CityError('INTERNAL', '暂时无法生成新的身份编号，请稍后重试。', 'id_generation_failed');
  }

  const issued = auth.issueKey(OWNER_ACCOUNT_ACTOR, {
    id: identityId,
    name: nameCheck.name,
    owner: `account:${session.accountId}`,
    scope: 'city',
    ...(bioCheck.bio ? { bio: bioCheck.bio } : {}),
  });

  try {
    const boundAtMs = c.commit(() => {
      c.assertRunning();
      const txNow = c.now();
      const cnt = c.db.scalar('SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ?', session.accountId);
      if (cnt >= c.ownerAccountsConfig.maxBotsPerAccount) {
        throw new CityError(
          'CONFLICT',
          `每个账号最多拥有 ${c.ownerAccountsConfig.maxBotsPerAccount} 只 bot（含认领），已达上限。`,
          'bot_limit_reached',
        );
      }
      c.db.run(
        "INSERT INTO owner_account_bots(account_id, identity_id, source, bound_at) VALUES (?,?,'issued',?)",
        session.accountId,
        identityId,
        txNow,
      );
      return txNow;
    });
    return {
      identityId,
      name: nameCheck.name,
      bio: bioCheck.bio,
      key: issued.key,
      scope: 'city',
      source: 'issued',
      boundAtMs,
    };
  } catch (e) {
    try {
      auth.revokeKey(OWNER_ACCOUNT_ACTOR, identityId);
    } catch {
      /* ignore rollback failure */
    }
    throw e;
  }
}

/**
 * 认领一把已有外来 bot 的密钥（如 /city/join 换来的）：
 *  - 占本账号 3 只名额，不计入每日新建身份上限，不更换密钥；
 *  - 已属别的账号、室友、真人、主人桥接、配置文件里的身份、纯管理员密钥一律拒绝。
 */
export function claimBotForOwnerAccount(
  c: CityService,
  verifier: OwnerKeyVerifier | undefined,
  session: OwnerAccountSessionContext,
  rawKeyInput: unknown,
): { identityId: string; name: string; source: 'claimed'; boundAtMs: number } {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  assertAccountPasswordChanged(session);
  const rawKey = typeof rawKeyInput === 'string' ? rawKeyInput.trim() : '';
  if (!rawKey || rawKey.length < 8 || rawKey.length > 256 || !verifier) {
    throw new CityError('UNAUTHENTICATED', '密钥无效，请核对后重试。', 'invalid_key');
  }
  const verified = verifier.verifyBotKey(rawKey);
  if (!verified) {
    throw new CityError('UNAUTHENTICATED', '密钥无效，请核对后重试。', 'invalid_key');
  }
  if (verified.source === 'config') {
    throw new CityError('FORBIDDEN', '服务器配置文件里登记的身份不能通过账号认领。', 'config_bot_not_claimable');
  }
  const target = resolveOwnerExternalTarget(c, verified);
  if (target.resident?.lifecycle_status === 'deleted') {
    throw new CityError('CONFLICT', '这位居民已完成注销并永久冻结，无法认领。', 'resident_deleted');
  }

  return c.commit(() => {
    c.assertRunning();
    const existing = c.db.get<{ account_id: string } & Row>(
      'SELECT account_id FROM owner_account_bots WHERE identity_id = ?',
      target.identity.id,
    );
    if (existing) {
      if (String(existing.account_id) === session.accountId) {
        throw new CityError('CONFLICT', '这只 bot 已经在你的账号名下了。', 'bot_already_claimed_by_self');
      }
      throw new CityError('CONFLICT', '这只 bot 已经被其他主人账号认领了。', 'bot_already_claimed');
    }
    const count = c.db.scalar('SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ?', session.accountId);
    if (count >= c.ownerAccountsConfig.maxBotsPerAccount) {
      throw new CityError(
        'CONFLICT',
        `每个账号最多拥有 ${c.ownerAccountsConfig.maxBotsPerAccount} 只 bot（含认领），已达上限。`,
        'bot_limit_reached',
      );
    }
    const now = c.now();
    c.db.run(
      "INSERT INTO owner_account_bots(account_id, identity_id, source, bound_at) VALUES (?,?,'claimed',?)",
      session.accountId,
      target.identity.id,
      now,
    );
    if (target.resident) resetHomeBinding(c, target.resident.resident_id);
    return {
      identityId: target.identity.id,
      name: target.identity.name,
      source: 'claimed' as const,
      boundAtMs: now,
    };
  });
}

export interface ResetAccountBotKeyResult {
  identityId: string;
  name: string;
  key: string;
  scope: 'all' | 'city';
  resetAtMs: number;
}

/**
 * 重置本账号名下某只 bot 的 MCP 密钥：
 *  - 只能重置本账号名下的 bot，不能动别的账号或配置里的身份；
 *  - 每只 bot 每小时最多 3 次（持久化在 rate_log，重启不丢）；
 *  - 同 identity 重新 issueKey，旧密钥立即失效，该 bot 的密钥直登会话（owner_sessions）与只读令牌（owner_tokens）同步失效，
 *    而当前账号会话（owner_account_sessions）不受影响。
 */
export function resetBotKeyForOwnerAccount(
  c: CityService,
  auth: Authenticator | undefined,
  session: OwnerAccountSessionContext,
  rawIdentityId: string,
): ResetAccountBotKeyResult {
  if (!c.ownerAccountsEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  c.assertRunning();
  assertAccountPasswordChanged(session);
  if (!auth || !auth.canIssue) {
    throw new CityError('FORBIDDEN', '服务器当前未开启密钥发放功能，请联系管理员。', 'key_issuance_disabled');
  }
  const identityId = String(rawIdentityId ?? '').trim();
  const binding = c.db.get<{ identity_id: string; source: string } & Row>(
    'SELECT identity_id, source FROM owner_account_bots WHERE account_id = ? AND identity_id = ?',
    session.accountId,
    identityId,
  );
  if (!binding) {
    throw new CityError('NOT_FOUND', '账号名下找不到这只 bot。', 'bot_not_found');
  }
  if (isHouseIdentity(c, identityId) || auth.auth.agents.some((a) => a.id === identityId)) {
    throw new CityError('FORBIDDEN', '该身份不支持通过主人账号重置密钥。', 'bot_reset_forbidden');
  }

  const oldMeta = auth.getIssuedKeyMeta(identityId);
  const target = resolveOwnerExternalTarget(c, { id: identityId, name: oldMeta?.name ?? identityId });
  if (target.resident?.lifecycle_status === 'deleted') {
    throw new CityError('CONFLICT', '这位居民已完成注销并永久冻结，无法重置密钥。', 'resident_deleted');
  }

  const now = c.now();
  const rateSubject = `owner_key_reset:${identityId}`;
  const cutoff = now - HOUR_MS;
  const recentResets = c.db.all<{ at: number } & Row>(
    "SELECT at FROM rate_log WHERE subject = ? AND bucket = 'hour' AND at > ? ORDER BY at ASC",
    rateSubject,
    cutoff,
  );
  if (recentResets.length >= c.ownerAccountsConfig.maxKeyResetsPerHour) {
    const oldest = Number(recentResets[0]!.at);
    const retryAfterMs = Math.max(1000, oldest + HOUR_MS - now);
    throw new CityError(
      'RATE_LIMITED',
      `这只 bot 每小时最多重置 ${c.ownerAccountsConfig.maxKeyResetsPerHour} 次密钥，请稍后再试。`,
      'key_reset_rate_limited',
      { retryAfterMs, retry_at_ms: now + retryAfterMs },
    );
  }

  const targetName = target.resident?.name ?? oldMeta?.name ?? target.identity.name;
  const effectiveScope: 'all' | 'city' = oldMeta?.scope ?? 'city';

  const rotated = auth.issueKey(OWNER_ACCOUNT_ACTOR, {
    id: identityId,
    name: targetName,
    owner: `account:${session.accountId}`,
    scope: effectiveScope,
    ...(oldMeta?.bio ? { bio: oldMeta.bio } : {}),
    force: true,
  });
  // 主动兜底撤销该 bot 的密钥直登会话与只读令牌（即便测试中未挂 onKeyInvalidated 监听也立生效；绝不碰 owner_account_sessions）
  revokeOwnerCredentialsForIdentity(c, identityId);

  const resetAtMs = c.commit(() => {
    c.assertRunning();
    const txNow = c.now();
    c.db.run("INSERT INTO rate_log(subject, bucket, at) VALUES (?,'hour',?)", rateSubject, txNow);
    return txNow;
  });

  return {
    identityId,
    name: targetName,
    key: rotated.key,
    scope: effectiveScope,
    resetAtMs,
  };
}

// ───────────────────────── 宿主机 CLI 管理接口（不暴露给 MCP） ─────────────────────────

export interface CliOwnerAccountListItem {
  account_id: string;
  username: string;
  referral_code: string;
  referred_by: string | null;
  bot_count: number;
  bot_ids: string[];
  referred_count: number;
  must_change_password: boolean;
  disabled: boolean;
  disabled_at: number | null;
  created_at: number;
  last_login_at: number | null;
  password_changed_at: number;
}

/**
 * CLI 打开 city.db 前的只读版本预检：
 * 防止宿主机误对尚未升级的 v14 及更早数据库执行 owner-accounts 命令时被 openCityDb 静默自动迁至 v15。
 */
export function assertOwnerAccountsDbFileReady(dbPath: string): void {
  const { DatabaseSync } = loadSqlite();
  const ro = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const version = Number((ro.prepare('PRAGMA user_version').get() as Row | undefined)?.user_version ?? 0);
    const tableCount = Number(
      (
        ro
          .prepare(
            "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_accounts', 'owner_account_bots', 'owner_referrals', 'owner_account_rewards', 'owner_account_sessions')",
          )
          .get() as Row | undefined
      )?.n ?? 0,
    );
    if (version < 15 || tableCount !== 5) {
      throw new Error(`city.db 尚未迁移到 schema v15（当前 v${version}），不存在主人账号表；请先用新版引擎完成迁移。`);
    }
  } finally {
    ro.close();
  }
}

function assertOwnerAccountsTableReady(db: SqliteDb): void {
  const ready =
    db.userVersion() >= 15 &&
    db.scalar(
      "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_accounts', 'owner_account_bots', 'owner_referrals', 'owner_account_rewards', 'owner_account_sessions')",
    ) === 5;
  if (!ready) {
    throw new Error(`city.db 尚未迁移到 schema v15（当前 v${db.userVersion()}），不存在主人账号表。`);
  }
}

/** CLI：列出所有主人账号（绝不返回密码哈希或 IP 摘要）。 */
export function cliListOwnerAccounts(db: SqliteDb): CliOwnerAccountListItem[] {
  assertOwnerAccountsTableReady(db);
  const rows = db.all<Row>(
    `SELECT account_id, username, referral_code, referred_by, must_change_password,
            created_at, last_login_at, password_changed_at, disabled_at
     FROM owner_accounts
     ORDER BY created_at ASC, account_id ASC`,
  );
  return rows.map((row) => {
    const accountId = String(row.account_id);
    const botIds = db
      .all<{ identity_id: string } & Row>(
        'SELECT identity_id FROM owner_account_bots WHERE account_id = ? ORDER BY bound_at ASC, identity_id ASC',
        accountId,
      )
      .map((b) => String(b.identity_id));
    const referredCount = db.scalar(
      'SELECT COUNT(*) FROM owner_referrals WHERE referrer_account_id = ?',
      accountId,
    );
    return {
      account_id: accountId,
      username: String(row.username),
      referral_code: String(row.referral_code),
      referred_by: row.referred_by === null ? null : String(row.referred_by),
      bot_count: botIds.length,
      bot_ids: botIds,
      referred_count: referredCount,
      must_change_password: Number(row.must_change_password) === 1,
      disabled: row.disabled_at !== null,
      disabled_at: row.disabled_at === null ? null : Number(row.disabled_at),
      created_at: Number(row.created_at),
      last_login_at: row.last_login_at === null ? null : Number(row.last_login_at),
      password_changed_at: Number(row.password_changed_at),
    };
  });
}

/** CLI：禁用或重新启用指定用户名的主人账号。禁用时立刻撤销其所有账号会话，不动名下 bot 的密钥。 */
export function cliSetOwnerAccountDisabled(
  db: SqliteDb,
  username: string,
  disabled: boolean,
  now: number = Date.now(),
): {
  ok: true;
  account_id: string;
  username: string;
  disabled: boolean;
  changed: boolean;
  revoked_sessions: number;
} {
  assertOwnerAccountsTableReady(db);
  const clean = String(username ?? '').trim();
  if (!clean) throw new Error('请指定用户名。');
  const norm = normalizeOwnerUsername(clean);
  return db.tx(() => {
    const row = db.get<{ account_id: string; username: string; disabled_at: number | null } & Row>(
      'SELECT account_id, username, disabled_at FROM owner_accounts WHERE username_norm = ?',
      norm,
    );
    if (!row) {
      throw new Error(`找不到主人账号：${clean}`);
    }
    const accountId = String(row.account_id);
    if (disabled) {
      const alreadyDisabled = row.disabled_at !== null;
      if (!alreadyDisabled) {
        db.run('UPDATE owner_accounts SET disabled_at = ? WHERE account_id = ?', now, accountId);
      }
      const rev = db.run(
        'UPDATE owner_account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
        now,
        accountId,
      );
      return {
        ok: true as const,
        account_id: accountId,
        username: String(row.username),
        disabled: true,
        changed: !alreadyDisabled,
        revoked_sessions: Number(rev.changes ?? 0),
      };
    }
    const wasDisabled = row.disabled_at !== null;
    if (wasDisabled) {
      db.run('UPDATE owner_accounts SET disabled_at = NULL WHERE account_id = ?', accountId);
    }
    return {
      ok: true as const,
      account_id: accountId,
      username: String(row.username),
      disabled: false,
      changed: wasDisabled,
      revoked_sessions: 0,
    };
  });
}

const TEMP_PASSWORD_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';

function generateTemporaryPassword(): string {
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += TEMP_PASSWORD_ALPHABET[bytes[i]! % TEMP_PASSWORD_ALPHABET.length]!;
  }
  return out;
}

/**
 * CLI：重置指定主人账号的密码为一次性的临时密码，标记 must_change_password = 1（登录后必须修改），
 * 并撤销该账号全部既有会话；临时密码明文仅本次返回一次，库内只存 scrypt 哈希。
 */
export async function cliResetOwnerAccountPassword(
  db: SqliteDb,
  username: string,
  now: number = Date.now(),
): Promise<{
  ok: true;
  account_id: string;
  username: string;
  temporary_password: string;
  must_change_password: true;
  revoked_sessions: number;
}> {
  assertOwnerAccountsTableReady(db);
  const clean = String(username ?? '').trim();
  if (!clean) throw new Error('请指定用户名。');
  const norm = normalizeOwnerUsername(clean);
  const existing = db.get<{ account_id: string; username: string } & Row>(
    'SELECT account_id, username FROM owner_accounts WHERE username_norm = ?',
    norm,
  );
  if (!existing) {
    throw new Error(`找不到主人账号：${clean}`);
  }
  const tempPassword = generateTemporaryPassword();
  const nextHash = await hashOwnerPassword(tempPassword);
  return db.tx(() => {
    const row = db.get<{ account_id: string; username: string } & Row>(
      'SELECT account_id, username FROM owner_accounts WHERE account_id = ?',
      String(existing.account_id),
    );
    if (!row) throw new Error(`找不到主人账号：${clean}`);
    const accountId = String(row.account_id);
    if (db.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='owner_email_codes'")) {
      db.run("DELETE FROM owner_email_codes WHERE purpose IN ('reset','bind') AND subject=?", accountId);
    }
    db.run(
      'UPDATE owner_accounts SET password_hash = ?, password_changed_at = ?, must_change_password = 1 WHERE account_id = ?',
      nextHash,
      now,
      accountId,
    );
    const rev = db.run(
      'UPDATE owner_account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
      now,
      accountId,
    );
    return {
      ok: true as const,
      account_id: accountId,
      username: String(row.username),
      temporary_password: tempPassword,
      must_change_password: true as const,
      revoked_sessions: Number(rev.changes ?? 0),
    };
  });
}
