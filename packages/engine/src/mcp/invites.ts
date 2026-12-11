/**
 * 晴空都邀请码存储、生成、作废、自助兑换与 IP 限流（V2-PLAN §5.2，引擎鉴权层）。
 *
 * 设计约束：
 *  - 邀请码属于引擎鉴权层，存放在 auth.invitesFile（独立 JSON 文件，不进 city.db）。
 *  - 磁盘只存规范化邀请码的 SHA-256 哈希（code_hash），绝不保存明文；明文只在 create 时返回一次。
 *  - CLI 与运行中的 HTTP 服务可能并发读写同一个 invitesFile：每次读写均在文件锁下重读磁盘并以临时文件 + rename 原子写回。
 *  - 文件存在但损坏、不可读或结构不完整时一律报错拒绝（fail-closed），绝不当作空表覆盖。
 *  - 邀请码明文与发出的密钥绝不写入日志、网址或错误回显。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { BotGameConfig } from '../config.js';
import { hasForbiddenPlayerText, hasOfficialNoticeForgery } from '../city/text-guard.js';
import { GameError } from '../core/errors.js';
import { sanitizeUserText } from '../core/text.js';
import { businessDate, localToUtc, nextDate } from '../core/time.js';

/** Crockford Base32 字符表（32 个字符，去除易混淆的 I / L / O / U；256 % 32 === 0 无取模偏差）。 */
export const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const INVITE_CODE_PREFIX = 'QK-';
export const INVITE_CODE_BODY_LEN = 12;

const INVITE_BODY_RE = /^[0-9A-HJKMNP-TV-Z]{12}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const BATCH_ID_RE = /^[\w.-]{1,24}$/;
const LOCK_STALE_MS = 10_000;
const LOCK_MAX_WAIT_MS = 1_500;
const DAY_MS = 24 * 3_600_000;

/** 持久化在 auth.invitesFile 中的单条邀请码记录（不含明文）。 */
export interface InviteRecord {
  code_hash: string;
  batch_id: string;
  label: string | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_identity_id: string | null;
  revoked_at: number | null;
}

export type InviteStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface InviteListItem {
  /** code_hash 的前 12 位十六进制，只用于管理列表辨识，绝非明文码 */
  code_id: string;
  batch_id: string;
  label: string | null;
  status: InviteStatus;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_identity_id: string | null;
  revoked_at: number | null;
}

export interface InviteListResult {
  summary: {
    total: number;
    active: number;
    used: number;
    expired: number;
    revoked: number;
    active_unused_limit: number;
    redeemed_today_jst: number;
    daily_redemption_limit: number;
  };
  invites: InviteListItem[];
}

export interface InvitePolicy {
  defaultDays: number;
  maxDays: number;
  maxPerBatch: number;
  maxActiveUnused: number;
  maxDailyRedemptions: number;
  timezone: string;
}

export interface InviteCreateResult {
  batch_id: string;
  label: string | null;
  count: number;
  days: number;
  created_at: number;
  expires_at: number;
  codes: string[];
}

export interface InviteRevokeResult {
  revoked: number;
  kind: 'batch' | 'code' | 'none';
  already?: 'used' | 'revoked';
}

export type InviteRedeemFailReason =
  | 'invite_invalid'
  | 'invite_used'
  | 'invite_revoked'
  | 'invite_expired'
  | 'invite_daily_limit';

export type InviteRedeemResult<T> =
  | { ok: true; batchId: string; label: string | null; data: T }
  | { ok: false; reason: InviteRedeemFailReason; codeFailure: boolean; retryAtMs?: number; message: string };

/** 从完整配置提取邀请码策略（供 CLI 与服务端共用同一套默认值）。 */
export function invitePolicyFromConfig(cfg: Pick<BotGameConfig, 'city'>): InvitePolicy {
  const tz = typeof cfg.city.params?.timezone === 'string' && cfg.city.params.timezone.trim()
    ? cfg.city.params.timezone.trim()
    : 'Asia/Tokyo';
  return {
    defaultDays: cfg.city.invites.defaultDays,
    maxDays: cfg.city.invites.maxDays,
    maxPerBatch: cfg.city.invites.maxPerBatch,
    maxActiveUnused: cfg.city.invites.maxActiveUnused,
    maxDailyRedemptions: cfg.city.invites.maxDailyRedemptions,
    timezone: tz,
  };
}

function randomCrockford(len: number): string {
  const buf = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CROCKFORD_BASE32[buf[i]! & 31]!;
  }
  return out;
}

/** 生成一个规范格式的晴空都邀请码：QK- + 12 位 Crockford Base32。 */
export function generateInviteCode(): string {
  return `${INVITE_CODE_PREFIX}${randomCrockford(INVITE_CODE_BODY_LEN)}`;
}

/** 规范化用户输入的邀请码（去空白、转大写、允许 QK- 后带可选连字符分隔）；格式不符返回 null。 */
export function normalizeInviteCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const compact = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!compact.startsWith(INVITE_CODE_PREFIX)) return null;
  const body = compact.slice(INVITE_CODE_PREFIX.length).replace(/-/g, '');
  if (!INVITE_BODY_RE.test(body)) return null;
  return `${INVITE_CODE_PREFIX}${body}`;
}

export function hashInviteCode(canonicalCode: string): string {
  return createHash('sha256').update(canonicalCode).digest('hex');
}

function cleanLabel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new GameError('BAD_REQUEST', 'label 必须是字符串。');
  const s = sanitizeUserText(raw)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  if ([...s].length > 80) throw new GameError('BAD_REQUEST', 'label 最多 80 个字。');
  return s;
}

function inviteStatusOf(rec: InviteRecord, now: number): InviteStatus {
  if (rec.used_at !== null) return 'used';
  if (rec.revoked_at !== null) return 'revoked';
  if (rec.expires_at <= now) return 'expired';
  return 'active';
}

function parseRecordStrict(raw: unknown, idx: number): InviteRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录结构无效。`);
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.code_hash !== 'string' || !SHA256_HEX_RE.test(r.code_hash)) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录缺少合法的 SHA-256 哈希。`);
  }
  if (typeof r.batch_id !== 'string' || !BATCH_ID_RE.test(r.batch_id)) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 batch_id 无效。`);
  }
  if (r.label !== null && r.label !== undefined && typeof r.label !== 'string') {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 label 类型无效。`);
  }
  if (typeof r.created_at !== 'number' || !Number.isFinite(r.created_at)) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 created_at 无效。`);
  }
  if (typeof r.expires_at !== 'number' || !Number.isFinite(r.expires_at)) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 expires_at 无效。`);
  }
  if (r.used_at !== null && r.used_at !== undefined && (typeof r.used_at !== 'number' || !Number.isFinite(r.used_at))) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 used_at 无效。`);
  }
  if (r.used_identity_id !== null && r.used_identity_id !== undefined && typeof r.used_identity_id !== 'string') {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 used_identity_id 无效。`);
  }
  if (r.revoked_at !== null && r.revoked_at !== undefined && (typeof r.revoked_at !== 'number' || !Number.isFinite(r.revoked_at))) {
    throw new Error(`邀请码存储文件第 ${idx + 1} 条记录 revoked_at 无效。`);
  }
  return {
    code_hash: r.code_hash,
    batch_id: r.batch_id,
    label: typeof r.label === 'string' ? r.label : null,
    created_at: r.created_at,
    expires_at: r.expires_at,
    used_at: typeof r.used_at === 'number' ? r.used_at : null,
    used_identity_id: typeof r.used_identity_id === 'string' ? r.used_identity_id : null,
    revoked_at: typeof r.revoked_at === 'number' ? r.revoked_at : null,
  };
}

/** 同步微等待，避免 CLI 与服务端同毫秒并发写 invitesFile 时相互覆盖。 */
const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));
function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_ARR, 0, 0, ms);
}

/** 全表恒定时间扫描：始终遍历每一条记录，不提前短路返回，避免泄露位置或存在性时间差。 */
function findHashIndexConstantTime(records: readonly InviteRecord[], targetDigest: Buffer): number {
  let matched = -1;
  for (let i = 0; i < records.length; i++) {
    const recBuf = Buffer.from(records[i]!.code_hash, 'hex');
    if (recBuf.length === targetDigest.length && timingSafeEqual(recBuf, targetDigest)) {
      matched = i;
    }
  }
  return matched;
}

const DUMMY_DIGEST = createHash('sha256').update('qk-dummy-constant-time-probe').digest();

export class InviteStore {
  private readonly filePath: string | null | undefined;
  private memoryRecords: InviteRecord[] = [];

  constructor(
    file: string | null | undefined,
    readonly policy: InvitePolicy,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (msg: string) => void = () => undefined,
  ) {
    this.filePath = typeof file === 'string' ? resolve(file) : file;
  }

  get enabled(): boolean {
    return this.filePath !== null;
  }

  get path(): string | null {
    return typeof this.filePath === 'string' ? this.filePath : null;
  }

  /** 读取当前全部记录：文件不存在视为首次初始化空表；文件存在但损坏/格式非法一律拒绝。 */
  private readRecords(): InviteRecord[] {
    const filePath = this.filePath;
    if (filePath === null) {
      throw new GameError('FORBIDDEN', '服务器关闭了邀请码存储（auth.invitesFile 为 null）。');
    }
    if (filePath === undefined) {
      return this.memoryRecords.map((r) => ({ ...r }));
    }
    if (!existsSync(filePath)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (e) {
      throw new Error(`邀请码存储文件无法读取或 JSON 损坏（${filePath}）：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('邀请码存储文件顶层结构无效。');
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1 || !Array.isArray(obj.invites)) {
      throw new Error('邀请码存储文件版本或 invites 字段无效。');
    }
    return obj.invites.map((item, idx) => parseRecordStrict(item, idx));
  }

  private writeRecordsAtomic(records: readonly InviteRecord[]): void {
    const filePath = this.filePath;
    if (filePath === null) {
      throw new GameError('FORBIDDEN', '服务器关闭了邀请码存储（auth.invitesFile 为 null）。');
    }
    if (filePath === undefined) {
      this.memoryRecords = records.map((r) => ({ ...r }));
      return;
    }
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, invites: records }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, filePath);
  }

  /** 在跨进程文件锁保护下执行读-改-写，防止 CLI 生成/作废与服务端在线兑换互相覆盖。 */
  private withLock<T>(fn: () => T): T {
    const filePath = this.filePath;
    if (filePath === null) {
      throw new GameError('FORBIDDEN', '服务器关闭了邀请码存储（auth.invitesFile 为 null）。');
    }
    if (filePath === undefined) return fn();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const lockPath = `${filePath}.lock`;
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    let fd: number | null = null;
    while (fd === null) {
      try {
        fd = openSync(lockPath, 'wx', 0o600);
      } catch (e: unknown) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code !== 'EEXIST') throw e;
        // 清理遗留的过期锁文件（进程异常退出残留）
        try {
          const st = statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error('邀请码存储暂时繁忙，请稍后重试。');
        }
        sleepSyncMs(10);
      }
    }
    try {
      return fn();
    } finally {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
      try {
        unlinkSync(lockPath);
      } catch {
        /* ignore */
      }
    }
  }

  /** 生成一批一次性邀请码：明文仅通过本次返回值输出，磁盘只存 SHA-256。 */
  create(input: { count: number; days?: number; label?: string | null }): InviteCreateResult {
    const count = input.count;
    if (!Number.isInteger(count) || count < 1) {
      throw new GameError('BAD_REQUEST', '生成数量 count 必须是正整数。');
    }
    if (count > this.policy.maxPerBatch) {
      throw new GameError('BAD_REQUEST', `单次最多生成 ${this.policy.maxPerBatch} 个邀请码。`);
    }
    const days = input.days === undefined ? this.policy.defaultDays : input.days;
    if (!Number.isInteger(days) || days < 1) {
      throw new GameError('BAD_REQUEST', '有效期天数 days 必须是正整数。');
    }
    if (days > this.policy.maxDays) {
      throw new GameError('BAD_REQUEST', `邀请码有效期不能超过 ${this.policy.maxDays} 天。`);
    }
    const label = cleanLabel(input.label);

    return this.withLock(() => {
      const now = this.now();
      const records = this.readRecords();
      const activeUnused = records.filter((r) => inviteStatusOf(r, now) === 'active').length;
      if (activeUnused + count > this.policy.maxActiveUnused) {
        throw new GameError(
          'FORBIDDEN',
          `当前已有 ${activeUnused} 个有效未用邀请码，再生成 ${count} 个会超过上限（${this.policy.maxActiveUnused}）。`,
          '请先等待旧码被兑换、过期，或作废不再需要的旧批次。',
        );
      }
      const existingHashes = new Set(records.map((r) => r.code_hash));
      const dateCompact = businessDate(this.policy.timezone, now).replace(/-/g, '').slice(2); // YYMMDD
      // batch_id 控制在 15 字符内，使 auth.issueKey 的 owner="invite:<batch_id>" 始终满足 <=32 字符约束
      const batchId = `b_${dateCompact}_${randomCrockford(6).toLowerCase()}`;
      const expiresAt = now + days * DAY_MS;
      const codes: string[] = [];
      for (let i = 0; i < count; i++) {
        let code = generateInviteCode();
        let hash = hashInviteCode(code);
        while (existingHashes.has(hash)) {
          code = generateInviteCode();
          hash = hashInviteCode(code);
        }
        existingHashes.add(hash);
        codes.push(code);
        records.push({
          code_hash: hash,
          batch_id: batchId,
          label,
          created_at: now,
          expires_at: expiresAt,
          used_at: null,
          used_identity_id: null,
          revoked_at: null,
        });
      }
      this.writeRecordsAtomic(records);
      this.log(`[invites] 生成 ${count} 个邀请码，批次 ${batchId}，有效期 ${days} 天${label ? `（备注：${label}）` : ''}`);
      return {
        batch_id: batchId,
        label,
        count,
        days,
        created_at: now,
        expires_at: expiresAt,
        codes,
      };
    });
  }

  /** 列出邀请码状态（永不包含明文码）。 */
  list(filter: { batchId?: string; status?: InviteStatus | 'all' } = {}): InviteListResult {
    const now = this.now();
    const records = this.readRecords();
    const today = businessDate(this.policy.timezone, now);
    let active = 0;
    let used = 0;
    let expired = 0;
    let revoked = 0;
    let redeemedToday = 0;
    const allItems: InviteListItem[] = [];
    for (const r of records) {
      const status = inviteStatusOf(r, now);
      if (status === 'active') active++;
      else if (status === 'used') used++;
      else if (status === 'expired') expired++;
      else revoked++;
      if (r.used_at !== null && businessDate(this.policy.timezone, r.used_at) === today) {
        redeemedToday++;
      }
      if (filter.batchId && r.batch_id !== filter.batchId) continue;
      if (filter.status && filter.status !== 'all' && status !== filter.status) continue;
      allItems.push({
        code_id: r.code_hash.slice(0, 12),
        batch_id: r.batch_id,
        label: r.label,
        status,
        created_at: r.created_at,
        expires_at: r.expires_at,
        used_at: r.used_at,
        used_identity_id: r.used_identity_id,
        revoked_at: r.revoked_at,
      });
    }
    return {
      summary: {
        total: records.length,
        active,
        used,
        expired,
        revoked,
        active_unused_limit: this.policy.maxActiveUnused,
        redeemed_today_jst: redeemedToday,
        daily_redemption_limit: this.policy.maxDailyRedemptions,
      },
      invites: allItems,
    };
  }

  /** 按 batch_id 或邀请码明文作废未使用的邀请码；日志与返回值绝不回显明文码。 */
  revoke(rawTarget: string): InviteRevokeResult {
    const target = String(rawTarget ?? '').trim();
    if (!target) throw new GameError('BAD_REQUEST', '请提供要作废的 batch_id 或邀请码。');

    return this.withLock(() => {
      const now = this.now();
      const records = this.readRecords();
      const normalizedCode = normalizeInviteCode(target);
      if (normalizedCode) {
        const digest = createHash('sha256').update(normalizedCode).digest();
        const idx = findHashIndexConstantTime(records, digest);
        if (idx < 0) return { revoked: 0, kind: 'none' };
        const rec = records[idx]!;
        if (rec.used_at !== null) return { revoked: 0, kind: 'code', already: 'used' };
        if (rec.revoked_at !== null) return { revoked: 0, kind: 'code', already: 'revoked' };
        rec.revoked_at = now;
        this.writeRecordsAtomic(records);
        this.log(`[invites] 作废单个邀请码（批次 ${rec.batch_id}，hash 前缀 ${rec.code_hash.slice(0, 8)}）`);
        return { revoked: 1, kind: 'code' };
      }

      let matchedAny = false;
      let count = 0;
      for (const rec of records) {
        if (rec.batch_id !== target) continue;
        matchedAny = true;
        if (rec.used_at === null && rec.revoked_at === null) {
          rec.revoked_at = now;
          count++;
        }
      }
      if (count > 0) {
        this.writeRecordsAtomic(records);
        this.log(`[invites] 作废批次 ${target} 中 ${count} 个未使用邀请码`);
      }
      return { revoked: count, kind: matchedAny ? 'batch' : 'none' };
    });
  }

  /**
   * 统计今天（世界时区，默认 JST）通过兑换码新建的身份数量，供与主人账号自助领 bot 共用每日上限时读取。
   * 当 invitesFile 显式关闭（null）或尚未创建时返回 0；若文件存在但损坏仍 fail-closed 抛错。
   */
  redeemedCountToday(at: number = this.now(), timezone: string = this.policy.timezone): number {
    if (this.filePath === null) return 0;
    const records = this.readRecords();
    const today = businessDate(timezone, at);
    let count = 0;
    for (const r of records) {
      if (r.used_at !== null && businessDate(timezone, r.used_at) === today) count++;
    }
    return count;
  }

  /**
   * 原子校验并核销一枚邀请码：
   *  - 始终通过 SHA-256 + 全表 timingSafeEqual 比对；
   *  - 每日 JST 新身份上限超出（含调用方传入的同口径额外计数，如主人账号自助领 bot）、或回调抛出名字/鉴权校验错误时，不消耗该邀请码；
   *  - 核销落盘失败时触发回调返回的 rollback() 收回刚发出的密钥，保证不出现「发了密钥但码仍可用」。
   */
  redeem<T>(
    rawCode: unknown,
    onVerified: (ctx: { batchId: string; label: string | null; now: number }) => {
      identityId: string;
      identityName: string;
      data: T;
      rollback: () => void;
    },
    opts?: { extraDailyCount?: (today: string, now: number) => number },
  ): InviteRedeemResult<T> {
    return this.withLock(() => {
      const now = this.now();
      const records = this.readRecords();
      const normalized = normalizeInviteCode(rawCode);
      const digest = normalized ? createHash('sha256').update(normalized).digest() : DUMMY_DIGEST;
      const idx = findHashIndexConstantTime(records, digest);

      if (!normalized || idx < 0) {
        return { ok: false, reason: 'invite_invalid', codeFailure: true, message: '邀请码无效，请核对后再试。' };
      }
      const rec = records[idx]!;
      if (rec.used_at !== null) {
        return { ok: false, reason: 'invite_used', codeFailure: true, message: '这枚邀请码已经被使用过了。' };
      }
      if (rec.revoked_at !== null) {
        return { ok: false, reason: 'invite_revoked', codeFailure: true, message: '这枚邀请码已作废。' };
      }
      if (rec.expires_at <= now) {
        return { ok: false, reason: 'invite_expired', codeFailure: true, message: '这枚邀请码已过期。' };
      }

      const today = businessDate(this.policy.timezone, now);
      const redeemedToday = records.filter(
        (r) => r.used_at !== null && businessDate(this.policy.timezone, r.used_at) === today,
      ).length;
      const extraToday = opts?.extraDailyCount ? Math.max(0, Math.floor(opts.extraDailyCount(today, now))) : 0;
      if (redeemedToday + extraToday >= this.policy.maxDailyRedemptions) {
        const retryAtMs = localToUtc(this.policy.timezone, nextDate(today, 1), 0, 0);
        return {
          ok: false,
          reason: 'invite_daily_limit',
          codeFailure: false,
          retryAtMs,
          message:
            extraToday > 0
              ? `今天全服新建的外来身份已达上限（每天最多 ${this.policy.maxDailyRedemptions} 个），请明天再来。`
              : `今天通过邀请码新建的身份已达上限（每天最多 ${this.policy.maxDailyRedemptions} 个），请明天再来。`,
        };
      }

      const issued = onVerified({ batchId: rec.batch_id, label: rec.label, now });
      rec.used_at = now;
      rec.used_identity_id = issued.identityId;
      try {
        this.writeRecordsAtomic(records);
      } catch (e) {
        try {
          issued.rollback();
        } catch {
          /* ignore rollback error */
        }
        throw e;
      }
      this.log(`[invites] 邀请码兑换成功：批次 ${rec.batch_id} → ${issued.identityName}(${issued.identityId})`);
      return { ok: true, batchId: rec.batch_id, label: rec.label, data: issued.data };
    });
  }
}

// ───────────────────────── 客户端 IP 限流与连续失败锁定 ─────────────────────────

export interface InviteIpLimitConfig {
  per10Min: number;
  perDay: number;
  lockAfterFailures: number;
  lockMs: number;
  timezone: string;
}

interface IpLimitState {
  window10m: number[];
  day: string;
  dayCount: number;
  consecutiveFailures: number;
  lockedUntil: number;
  lastSeen: number;
}

export type InviteIpCheckResult =
  | { ok: true }
  | { ok: false; reason: 'invite_ip_locked' | 'invite_rate_10m' | 'invite_rate_daily'; retryAtMs: number; message: string };

const TEN_MIN_MS = 10 * 60_000;

export class InviteIpLimiter {
  private readonly states = new Map<string, IpLimitState>();

  constructor(private readonly cfg: InviteIpLimitConfig) {}

  private stateOf(ip: string, now: number): IpLimitState {
    if (this.states.size > 2000) {
      const cutoff = now - 2 * DAY_MS;
      for (const [k, s] of this.states) {
        if (s.lastSeen < cutoff && s.lockedUntil <= now) this.states.delete(k);
      }
    }
    let s = this.states.get(ip);
    if (!s) {
      s = {
        window10m: [],
        day: businessDate(this.cfg.timezone, now),
        dayCount: 0,
        consecutiveFailures: 0,
        lockedUntil: 0,
        lastSeen: now,
      };
      this.states.set(ip, s);
    }
    s.lastSeen = now;
    return s;
  }

  /** 检查并计入一次兑换尝试（锁定与超限时直接拒绝，不额外计数）。 */
  checkAndRecordAttempt(ip: string, now: number): InviteIpCheckResult {
    const s = this.stateOf(ip, now);
    if (s.lockedUntil > now) {
      return {
        ok: false,
        reason: 'invite_ip_locked',
        retryAtMs: s.lockedUntil,
        message: '邀请码连续尝试失败次数过多，当前 IP 已暂时锁定，请稍后再试。',
      };
    }
    if (s.lockedUntil > 0 && s.lockedUntil <= now) {
      s.lockedUntil = 0;
      s.consecutiveFailures = 0;
    }
    const cutoff10m = now - TEN_MIN_MS;
    s.window10m = s.window10m.filter((t) => t > cutoff10m);
    if (s.window10m.length >= this.cfg.per10Min) {
      const retryAtMs = s.window10m[s.window10m.length - this.cfg.per10Min]! + TEN_MIN_MS;
      return {
        ok: false,
        reason: 'invite_rate_10m',
        retryAtMs,
        message: `兑换尝试太频繁了（每 10 分钟最多 ${this.cfg.per10Min} 次），请过一会儿再试。`,
      };
    }
    const today = businessDate(this.cfg.timezone, now);
    if (s.day !== today) {
      s.day = today;
      s.dayCount = 0;
    }
    if (s.dayCount >= this.cfg.perDay) {
      const retryAtMs = localToUtc(this.cfg.timezone, nextDate(today, 1), 0, 0);
      return {
        ok: false,
        reason: 'invite_rate_daily',
        retryAtMs,
        message: `今天的兑换尝试次数已达上限（每天最多 ${this.cfg.perDay} 次），请明天再试。`,
      };
    }
    s.window10m.push(now);
    s.dayCount += 1;
    return { ok: true };
  }

  recordFailure(ip: string, now: number): { locked: boolean; lockedUntil: number } {
    const s = this.stateOf(ip, now);
    s.consecutiveFailures += 1;
    if (s.consecutiveFailures >= this.cfg.lockAfterFailures) {
      s.lockedUntil = now + this.cfg.lockMs;
      return { locked: true, lockedUntil: s.lockedUntil };
    }
    return { locked: false, lockedUntil: 0 };
  }

  recordSuccess(ip: string, now: number): void {
    const s = this.stateOf(ip, now);
    s.consecutiveFailures = 0;
    s.lockedUntil = 0;
  }
}

// ───────────────────────── 兑换表单名字与简介校验 ─────────────────────────

const nameKey = (s: string): string => s.normalize('NFKC').toLowerCase();
const reservedKey = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

function stripControlChars(raw: string): string {
  return sanitizeUserText(raw)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export type NameValidationResult =
  | { ok: true; name: string }
  | { ok: false; reason: 'bad_name' | 'name_reserved' | 'name_taken'; message: string };

/** 校验邀请码兑换时填写的 bot 名字：去首尾空白与控制字符，2–20 字，拒绝保留名与已有身份/居民重名。 */
export function validateInviteBotName(
  raw: unknown,
  opts: { reservedNames: readonly string[]; existingNames: readonly string[] },
): NameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'bad_name', message: '请填写 bot 的名字（2–20 个字）。' };
  }
  const name = stripControlChars(raw);
  const len = [...name].length;
  if (len < 2 || len > 20) {
    return { ok: false, reason: 'bad_name', message: 'bot 的名字需要 2 到 20 个字（去掉首尾空白和控制字符后计算）。' };
  }
  if (hasOfficialNoticeForgery(name)) {
    return { ok: false, reason: 'bad_name', message: 'bot 的名字不能伪造官方市政公告格式。' };
  }
  const rk = reservedKey(name);
  for (const r of opts.reservedNames) {
    const cleaned = stripControlChars(r);
    if (cleaned && reservedKey(cleaned) === rk) {
      return { ok: false, reason: 'name_reserved', message: '这个名字是保留名称，请换一个别的名字。' };
    }
  }
  const nk = nameKey(name);
  for (const existing of opts.existingNames) {
    const cleaned = stripControlChars(existing);
    if (cleaned && nameKey(cleaned) === nk) {
      return { ok: false, reason: 'name_taken', message: '这个名字已经被现有身份或居民使用了，请换一个别的名字。' };
    }
  }
  return { ok: true, name };
}

export type BioValidationResult =
  | { ok: true; bio: string }
  | { ok: false; reason: 'bad_bio'; message: string };

/** 校验邀请码兑换时可选的一句话简介：可留空，最多 80 字。 */
export function validateInviteBio(raw: unknown): BioValidationResult {
  if (raw === undefined || raw === null || raw === '') return { ok: true, bio: '' };
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'bad_bio', message: '简介必须是文字。' };
  }
  const bio = stripControlChars(raw);
  if ([...bio].length > 80) {
    return { ok: false, reason: 'bad_bio', message: '一句话简介最多 80 个字。' };
  }
  if (bio && hasForbiddenPlayerText(bio)) {
    return { ok: false, reason: 'bad_bio', message: '简介包含不允许的符号、指令定界符或伪造市政公告格式。' };
  }
  return { ok: true, bio };
}
