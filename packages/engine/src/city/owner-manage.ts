/**
 * 晴空都 V2.4b 主人管理（V2-PLAN §5.8）：
 *  - 暂停 / 恢复：中断进行中活动、拦截居民写动作返回 PAUSED_BY_OWNER、通过 notify 推 paused，
 *    且与管理员执法状态（muted / suspended / banned）严格分离，主人恢复不能解除管理员限制；
 *  - 改名：沿用名字规则、保留名、公告伪造与重名校验，强制 7 天冷却，同步主体表与运行时发钥元数据；
 *  - 申请注销与 7 天冷静期（pending_deletion）：期间自动暂停且随时可撤销；
 *    期满由持久作业 deletion_finalize 单事务冻结：撤回未结竞拍出价并退押、退出牌桌、
 *    取消在途行程与进行中活动、腾出住处、保留账本、聊天按现有 7 天 prune 规则清理、
 *    名字自提交注销起 37 天后释放，提交后联动作废运行时 MCP 密钥并断连。
 *
 * 开关门控：受 city.ownerPage.manage（与 city.ownerPage.enabled、schema v32）门控，默认关；
 * 关开关时全部管理端点返回 404，但既有已进入冷静期的持久作业与已生效的暂停/冻结限制仍照常执行。
 */
import { deleteDinner } from './xmas-date.js';
import { DEFAULT_INVITE_RESERVED_NAMES } from '../config.js';
import { invalidateHome } from './home-watch.js';
import { clearPost } from './xmas-post-state.js';
import { resetHomeBinding } from './home-consent.js';
import type { Row } from '../core/sqlite.js';
import { validateInviteBotName } from '../mcp/invites.js';
import { interruptRunningActivity } from './activities.js';
import { cancelResidentAppointmentsForDeletion } from './appointments.js';
import { cancelResidentConsignmentsForDeletion } from './consignment.js';
import { cancelResidentPendingTradeOffers } from './trade.js';
import { CityError, cityBadRequest, cityConflict, cityPrecondition } from './errors.js';
import { activeResidenceOf, hasHousingTables } from './housing.js';
import { cancelAutoResume } from './moderation.js';
import type { OwnerAuthContext, OwnerKeyVerifier } from './owner-page.js';
import { card } from './residents.js';
import { OWNER_PROVIDER, type CityResident, type CityService } from './service.js';
import { sanitizeSingleLineText } from './text-view.js';
import { leaveTableCore, withdrawAuctionBids } from './venue-games.js';

export type ResidentLifecycleStatus = 'active' | 'pending_deletion' | 'deleted';

export interface OwnerManagementState {
  lifecycle_status: ResidentLifecycleStatus;
  paused: boolean;
  owner_paused_at_ms: number | null;
  renamed_at_ms: number | null;
  rename_cooldown_until_ms: number | null;
  can_rename: boolean;
  deletion_requested_at_ms: number | null;
  deletion_scheduled_at_ms: number | null;
  deleted_at_ms: number | null;
  name_release_at_ms: number | null;
  admin_status: CityResident['status'];
}

export function residentLifecycleStatusOf(r: Pick<CityResident, 'lifecycle_status'>): ResidentLifecycleStatus {
  if (r.lifecycle_status === 'pending_deletion' || r.lifecycle_status === 'deleted') {
    return r.lifecycle_status;
  }
  return 'active';
}

export function isResidentOwnerPaused(r: Pick<CityResident, 'owner_paused_at'>): boolean {
  return r.owner_paused_at !== null && r.owner_paused_at !== undefined;
}

export function isResidentPendingDeletion(r: Pick<CityResident, 'lifecycle_status'>): boolean {
  return r.lifecycle_status === 'pending_deletion';
}

export function isResidentDeleted(r: Pick<CityResident, 'lifecycle_status'>): boolean {
  return r.lifecycle_status === 'deleted';
}

/** 居民是否处于主人侧限制态（已暂停、注销冷静期或已冻结）；用于只读接口跳过续租与回城确认等隐式写库。 */
export function isResidentOwnerRestricted(
  r: Pick<CityResident, 'owner_paused_at' | 'lifecycle_status'>,
): boolean {
  return isResidentDeleted(r) || isResidentPendingDeletion(r) || isResidentOwnerPaused(r);
}

/** 投影某位居民的主人管理状态（纯只读）。 */
export function projectOwnerManagementState(
  c: CityService,
  r: CityResident,
  now: number = c.now(),
): OwnerManagementState {
  const lifecycle = residentLifecycleStatusOf(r);
  const pausedAt = r.owner_paused_at !== null && r.owner_paused_at !== undefined ? Number(r.owner_paused_at) : null;
  const renamedAt = r.renamed_at !== null && r.renamed_at !== undefined ? Number(r.renamed_at) : null;
  const cooldownUntil =
    renamedAt !== null && renamedAt + c.params.ownerRenameCooldownMs > now
      ? renamedAt + c.params.ownerRenameCooldownMs
      : null;
  return {
    lifecycle_status: lifecycle,
    paused: lifecycle === 'pending_deletion' || pausedAt !== null,
    owner_paused_at_ms: pausedAt,
    renamed_at_ms: renamedAt,
    rename_cooldown_until_ms: cooldownUntil,
    can_rename: lifecycle === 'active' && cooldownUntil === null,
    deletion_requested_at_ms:
      r.deletion_requested_at !== null && r.deletion_requested_at !== undefined ? Number(r.deletion_requested_at) : null,
    deletion_scheduled_at_ms:
      r.deletion_scheduled_at !== null && r.deletion_scheduled_at !== undefined ? Number(r.deletion_scheduled_at) : null,
    deleted_at_ms: r.deleted_at !== null && r.deleted_at !== undefined ? Number(r.deleted_at) : null,
    name_release_at_ms:
      r.name_release_at !== null && r.name_release_at !== undefined ? Number(r.name_release_at) : null,
    admin_status: r.status,
  };
}

/**
 * 收集当前被占用的居民名与尚未建档身份名（供改名、邀请码兑换、主人账号新领 bot 共用）：
 *  - 已注销且满 37 天释放期（name_release_at <= now）的居民名不再占位；
 *  - 已有 residents 档案的身份以居民表当前名为准，避免静态配置旧名在改名或释放后继续占位。
 */
export function occupiedResidentAndIdentityNames(
  c: CityService,
  verifier?: Pick<OwnerKeyVerifier, 'allIdentityEntries' | 'allIdentityNames'>,
  opts: { exceptResidentId?: string; exceptIdentityId?: string; now?: number } = {},
): string[] {
  const now = opts.now ?? c.now();
  const names: string[] = [];
  const residentQqSubjects = new Set<string>();

  if (c.ownerManageSchemaReady) {
    const rows = c.db.all<
      {
        resident_id: string;
        name: string;
        provider: string;
        subject: string;
        lifecycle_status: string;
        name_release_at: number | null;
      } & Row
    >(
      `SELECT r.resident_id, r.name, p.provider, p.subject, r.lifecycle_status, r.name_release_at
       FROM residents r
       JOIN principals p ON p.principal_id = r.principal_id
       WHERE p.provider <> ?`,
      OWNER_PROVIDER,
    );
    for (const row of rows) {
      if (row.provider === 'qq') residentQqSubjects.add(String(row.subject));
      if (opts.exceptResidentId && String(row.resident_id) === opts.exceptResidentId) continue;
      if (
        row.lifecycle_status === 'deleted' &&
        row.name_release_at !== null &&
        Number(row.name_release_at) <= now
      ) {
        continue;
      }
      names.push(String(row.name));
    }
  } else {
    const rows = c.db.all<{ resident_id: string; name: string; provider: string; subject: string } & Row>(
      `SELECT r.resident_id, r.name, p.provider, p.subject
       FROM residents r
       JOIN principals p ON p.principal_id = r.principal_id
       WHERE p.provider <> ?`,
      OWNER_PROVIDER,
    );
    for (const row of rows) {
      if (row.provider === 'qq') residentQqSubjects.add(String(row.subject));
      if (opts.exceptResidentId && String(row.resident_id) === opts.exceptResidentId) continue;
      names.push(String(row.name));
    }
  }

  if (verifier?.allIdentityEntries) {
    for (const entry of verifier.allIdentityEntries()) {
      if (opts.exceptIdentityId && entry.id === opts.exceptIdentityId) continue;
      if (residentQqSubjects.has(entry.id)) continue;
      names.push(entry.name);
    }
  } else if (verifier?.allIdentityNames) {
    for (const name of verifier.allIdentityNames()) {
      names.push(name);
    }
  }

  return names;
}

const nameFold = (s: string): string => s.normalize('NFKC').toLowerCase();

function requireManageableResident(c: CityService, authCtx: OwnerAuthContext): CityResident {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  if (authCtx.kind !== 'session') {
    throw new CityError('FORBIDDEN', '只读令牌不能执行主人管理操作，请登录主人页或主人账号后再操作。', 'session_required');
  }
  const ref = authCtx.resident;
  if (!ref) {
    throw cityPrecondition('这只 bot 尚未进入晴空都，请先让它进城后再执行管理操作。', 'no_resident');
  }
  const fresh = c.resident(ref.resident_id);
  if (!fresh) {
    throw cityPrecondition('这只 bot 尚未进入晴空都，请先让它进城后再执行管理操作。', 'no_resident');
  }
  if (fresh.origin !== 'external') {
    throw new CityError('FORBIDDEN', '该居民类型不支持通过主人管理操作。', 'origin_not_allowed');
  }
  return fresh;
}

/** 暂停居民：中断进行中活动、阻断居民写动作并推送 paused 通知（幂等）。 */
export function pauseResidentByOwner(
  c: CityService,
  authCtx: OwnerAuthContext,
): {
  ok: true;
  already_paused: boolean;
  interrupted_activity_id: string | null;
  management: OwnerManagementState;
} {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = requireManageableResident(c, authCtx);
    if (isResidentDeleted(r)) {
      throw cityConflict('这位居民已完成注销并永久冻结，无法暂停。', 'resident_deleted');
    }
    if (isResidentPendingDeletion(r) || isResidentOwnerPaused(r)) {
      return {
        ok: true as const,
        already_paused: true,
        interrupted_activity_id: null,
        management: projectOwnerManagementState(c, r, now),
      };
    }
    cancelAutoResume(c, r);
    const stopped = interruptRunningActivity(c, r.resident_id, 'paused_by_owner', now);
    c.db.run(
      'UPDATE residents SET owner_paused_at = ?, revision = revision + 1 WHERE resident_id = ?',
      now,
      r.resident_id,
    );
    invalidateHome(c, r.resident_id);
    // 推送 paused 居民事件，owner-page.ts 的 notify 投影自动识别为 kind='paused'
    c.emitTo(
      [r.resident_id],
      'paused',
      {
        reason: 'paused_by_owner',
        say: '主人已暂停这只 bot 在晴空都的行动。',
        paused_at_ms: now,
        ...(stopped ? { interrupted_activity_id: stopped.activity_id } : {}),
      },
      now,
    );
    const fresh = c.mustResident(r.resident_id);
    return {
      ok: true as const,
      already_paused: false,
      interrupted_activity_id: stopped?.activity_id ?? null,
      management: projectOwnerManagementState(c, fresh, now),
    };
  });
}

/** 恢复居民：仅解除主人暂停，绝不改动管理员执法的 muted / suspended / banned 状态。 */
export function resumeResidentByOwner(
  c: CityService,
  authCtx: OwnerAuthContext,
): {
  ok: true;
  already_active: boolean;
  management: OwnerManagementState;
} {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = requireManageableResident(c, authCtx);
    if (isResidentDeleted(r)) {
      throw cityConflict('这位居民已完成注销并永久冻结，无法恢复。', 'resident_deleted');
    }
    if (isResidentPendingDeletion(r)) {
      throw cityConflict('这位居民正处于注销冷静期暂停中，请先撤销注销申请再恢复。', 'pending_deletion');
    }
    if (!isResidentOwnerPaused(r)) {
      return {
        ok: true as const,
        already_active: true,
        management: projectOwnerManagementState(c, r, now),
      };
    }
    c.db.run(
      'UPDATE residents SET owner_paused_at = NULL, revision = revision + 1 WHERE resident_id = ?',
      r.resident_id,
    );
    invalidateHome(c, r.resident_id);
    c.emitTo(
      [r.resident_id],
      'owner_resumed',
      {
        resumed_at_ms: now,
        say: '主人已恢复这只 bot 在晴空都的行动。',
      },
      now,
    );
    const fresh = c.mustResident(r.resident_id);
    return {
      ok: true as const,
      already_active: false,
      management: projectOwnerManagementState(c, fresh, now),
    };
  });
}

/** 主人改名：复用名字规则/保留名/重名/公告伪造校验，强制 7 天冷却，并同步主体与运行时发钥元数据。 */
export function renameResidentByOwner(
  c: CityService,
  authCtx: OwnerAuthContext,
  rawName: unknown,
  opts: {
    verifier?: OwnerKeyVerifier;
    inviteReservedNames?: readonly string[];
  } = {},
): {
  ok: true;
  old_name: string;
  name: string;
  renamed_at_ms: number;
  management: OwnerManagementState;
} {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  const result = c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = requireManageableResident(c, authCtx);
    if (isResidentDeleted(r)) {
      throw cityConflict('这位居民已完成注销并永久冻结，无法改名。', 'resident_deleted');
    }
    if (isResidentPendingDeletion(r)) {
      throw cityConflict('这位居民处于注销冷静期内，如需改名请先撤销注销申请。', 'pending_deletion');
    }
    if (r.renamed_at !== null && r.renamed_at !== undefined) {
      const retryAt = Number(r.renamed_at) + c.params.ownerRenameCooldownMs;
      if (retryAt > now) {
        const retryAfterMs = Math.max(1000, retryAt - now);
        throw new CityError(
          'RATE_LIMITED',
          '改名处于 7 天冷却期内，请等冷却结束后再试。',
          'rename_cooldown',
          { retryAfterMs, retry_at_ms: retryAt },
        );
      }
    }
    if (typeof rawName !== 'string') {
      throw cityBadRequest('请填写新的居民名字（2–16 个字）。', 'bad_name');
    }
    const cleaned = sanitizeSingleLineText(rawName).replace(/\p{Cf}/gu, '').trim();
    const charLen = [...cleaned].length;
    if (charLen < 2 || charLen > 16) {
      throw cityBadRequest('居民名字需要 2 到 16 个字（去掉首尾空白和控制字符后计算）。', 'bad_name');
    }
    if (nameFold(cleaned) === nameFold(r.name)) {
      throw cityBadRequest('新名字与当前名字相同，请输入一个不同的名字。', 'name_unchanged');
    }
    const reservedNames = [
      ...DEFAULT_INVITE_RESERVED_NAMES,
      ...(opts.inviteReservedNames ?? []),
      ...c.house.flatMap((m) => [m.name, m.actorId]),
    ];
    const existingNames = occupiedResidentAndIdentityNames(c, opts.verifier, {
      exceptResidentId: r.resident_id,
      exceptIdentityId: authCtx.identity.id,
      now,
    });
    const check = validateInviteBotName(cleaned, { reservedNames, existingNames });
    if (!check.ok) {
      if (check.reason === 'name_taken') {
        throw cityConflict(check.message, 'name_taken');
      }
      throw cityBadRequest(check.message, check.reason);
    }
    const oldName = r.name;
    c.db.run(
      'UPDATE residents SET name = ?, renamed_at = ?, revision = revision + 1 WHERE resident_id = ?',
      check.name,
      now,
      r.resident_id,
    );
    c.db.run('UPDATE principals SET display_name = ? WHERE principal_id = ?', check.name, r.principal_id);
    invalidateHome(c, r.resident_id);
    c.emitTo(
      [r.resident_id],
      'owner_renamed',
      {
        old_name: oldName,
        name: check.name,
        renamed_at_ms: now,
      },
      now,
    );
    const fresh = c.mustResident(r.resident_id);
    return {
      ok: true as const,
      old_name: oldName,
      name: check.name,
      renamed_at_ms: now,
      management: projectOwnerManagementState(c, fresh, now),
    };
  });

  // 事务提交后同步运行时发钥元数据，避免持钥展示名与城市居民名漂移
  try {
    opts.verifier?.updateIssuedName?.(authCtx.identity.id, result.name);
  } catch (e) {
    c.log(`[city] 同步改名到运行时发钥元数据失败（已忽略）：${e instanceof Error ? e.message : String(e)}`);
  }

  return result;
}

/** 申请注销：进入 7 天冷静期（pending_deletion）、自动暂停、中断进行中活动、排期 deletion_finalize 并推 paused 通知。 */
export function requestDeletionByOwner(
  c: CityService,
  authCtx: OwnerAuthContext,
): {
  ok: true;
  already_pending: boolean;
  interrupted_activity_id: string | null;
  management: OwnerManagementState;
} {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = requireManageableResident(c, authCtx);
    if (isResidentDeleted(r)) {
      throw cityConflict('这位居民已完成注销并永久冻结。', 'resident_deleted');
    }
    if (isResidentPendingDeletion(r)) {
      return {
        ok: true as const,
        already_pending: true,
        interrupted_activity_id: null,
        management: projectOwnerManagementState(c, r, now),
      };
    }
    cancelAutoResume(c, r);
    const stopped = interruptRunningActivity(c, r.resident_id, 'pending_deletion', now);
    const scheduledAt = now + c.params.ownerDeletionCooldownMs;
    c.db.run(
      `UPDATE residents
       SET lifecycle_status = 'pending_deletion',
           deletion_requested_at = ?,
           deletion_scheduled_at = ?,
           owner_paused_at = COALESCE(owner_paused_at, ?),
           revision = revision + 1
       WHERE resident_id = ?`,
      now,
      scheduledAt,
      now,
      r.resident_id,
    );
    c.reschedule('deletion_finalize', `del:${r.resident_id}`, scheduledAt, { residentId: r.resident_id });
    invalidateHome(c, r.resident_id);
    c.emitTo(
      [r.resident_id],
      'paused',
      {
        reason: 'pending_deletion',
        say: '主人已提交注销申请，进入 7 天冷静期暂停；期间可随时撤销，期满将永久冻结。',
        paused_at_ms: now,
        deletion_requested_at_ms: now,
        deletion_scheduled_at_ms: scheduledAt,
        ...(stopped ? { interrupted_activity_id: stopped.activity_id } : {}),
      },
      now,
    );
    const fresh = c.mustResident(r.resident_id);
    return {
      ok: true as const,
      already_pending: false,
      interrupted_activity_id: stopped?.activity_id ?? null,
      management: projectOwnerManagementState(c, fresh, now),
    };
  });
}

/** 冷静期内撤销注销申请：取消 deletion_finalize 作业、恢复 active 并解除主人暂停。 */
export function cancelDeletionByOwner(
  c: CityService,
  authCtx: OwnerAuthContext,
): {
  ok: true;
  management: OwnerManagementState;
} {
  if (!c.ownerPageManageEffective) {
    throw new CityError('NOT_FOUND', '没有这个接口。');
  }
  return c.commit(() => {
    c.assertRunning();
    const now = c.now();
    const r = requireManageableResident(c, authCtx);
    if (isResidentDeleted(r)) {
      throw cityConflict('这位居民已完成注销并永久冻结，无法撤销。', 'resident_deleted');
    }
    if (!isResidentPendingDeletion(r)) {
      throw cityConflict('这位居民当前不在注销冷静期内。', 'not_pending_deletion');
    }
    c.cancelJob(`del:${r.resident_id}`);
    c.db.run(
      `UPDATE residents
       SET lifecycle_status = 'active',
           deletion_requested_at = NULL,
           deletion_scheduled_at = NULL,
           owner_paused_at = NULL,
           revision = revision + 1
       WHERE resident_id = ?`,
      r.resident_id,
    );
    invalidateHome(c, r.resident_id);
    c.emitTo(
      [r.resident_id],
      'deletion_cancelled',
      {
        cancelled_at_ms: now,
        say: '主人已撤销注销申请，居民已恢复正常状态。',
      },
      now,
    );
    const fresh = c.mustResident(r.resident_id);
    return {
      ok: true as const,
      management: projectOwnerManagementState(c, fresh, now),
    };
  });
}

/**
 * 注销期满终结（deletion_finalize）：在单个 SQLite 事务内原子完成：
 *  1. 撤回未结旧物竞拍出价并全额解冻退回钱包（账本零和，原账本流水永久保留）；
 *  2. 退出进行中/等待中的场馆牌桌；
 *  3. 中断进行中活动并取消 activity_finish 作业；
 *  4. 取消在途行程并取消 trip_leg 作业；
 *  5. 腾出当前住处（清空陈设位、置为 sealed 且清空 home_id，原房源立即可供他人入住）；
 *  6. 冻结居民档案（lifecycle_status='deleted'，名字自提交注销起 37 天后释放），撤销会话与只读令牌；
 *  7. 登记事务提交后回调（hooks.residentDeleted），提交成功后再联动作废运行时 MCP 密钥并断连。
 */
export function finalizeResidentDeletion(c: CityService, residentId: string, at: number = c.now()): boolean {
  if (!c.ownerManageSchemaReady) return false;
  return c.commit(() => {
    const r = c.resident(residentId);
    if (!r || r.lifecycle_status !== 'pending_deletion') return false;

    // 1. 撤回未结竞拍出价并退还托管押金
    withdrawAuctionBids(c, residentId, 'resident_deleted', at);

    // 1b. 下架在架/待领寄售退回储物柜，取消待处理当面交易报价与未结邀约
    cancelResidentConsignmentsForDeletion(c, residentId, at);
    cancelResidentPendingTradeOffers(c, residentId, 'resident_deleted', at);
    cancelResidentAppointmentsForDeletion(c, residentId, at);

    // 2. 退出活跃牌桌
    leaveTableCore(c, residentId, 'resident_deleted', at);

    // 3. 中断进行中持久活动并取消对应 activity_finish 作业
    interruptRunningActivity(c, residentId, 'resident_deleted', at);
    if (c.activitiesSchemaReady) {
      const strayActs = c.db.all<{ activity_id: string } & Row>(
        "SELECT activity_id FROM activities WHERE resident_id = ? AND status = 'running'",
        residentId,
      );
      for (const act of strayActs) {
        c.db.run(
          "UPDATE activities SET status = 'interrupted', finished_at = ?, result_json = ?, notice_pending = 0 WHERE activity_id = ? AND status = 'running'",
          at,
          JSON.stringify({ interrupted: true, reason: 'resident_deleted' }),
          String(act.activity_id),
        );
        c.cancelJob(`act:${String(act.activity_id)}`);
      }
    }

    // 4. 取消在途行程与所有待跑 trip_leg 作业
    const runningTrips = c.db.all<{ trip_id: string } & Row>(
      "SELECT trip_id FROM trips WHERE resident_id = ? AND status = 'running'",
      residentId,
    );
    for (const tr of runningTrips) {
      const tripId = String(tr.trip_id);
      c.db.run(
        "UPDATE trips SET status = 'cancelled', stop_reason = 'resident_deleted', finished_at = ? WHERE trip_id = ? AND status = 'running'",
        at,
        tripId,
      );
      c.db.run(
        "UPDATE scheduled_jobs SET status = 'cancelled', processed_at = ? WHERE kind = 'trip_leg' AND dedupe_key LIKE ? AND status = 'pending'",
        at,
        `trip:${tripId}:leg:%`,
      );
    }

    // 5. 腾出住处：清陈设位并将活跃住处封存清空 home_id（底层空间物品冻结不动，保证对账一致且房源立即可供他人入住）
    if (hasHousingTables(c)) {
      c.db.run('DELETE FROM home_displays WHERE resident_id = ?', residentId);
      const activeRes = activeResidenceOf(c, residentId);
      if (activeRes && activeRes.home_id) {
        c.db.run(
          `UPDATE residences
           SET status = 'sealed', home_id = NULL, sealed_at = ?, sealed_home_id = ?, seal_notice_pending = 0, updated_at = ?
           WHERE resident_id = ? AND status = 'active'`,
          at,
          activeRes.home_id,
          at,
          residentId,
        );
      }
    }

    // 6. 若仍标记在场，广播离场
    if (r.in_city === 1 && r.place_id) {
      const bystanders = c
        .presentAt(r.place_id)
        .filter((x) => x.resident_id !== residentId)
        .map((x) => x.resident_id);
      if (bystanders.length > 0) {
        c.emitTo(bystanders, 'departed', { who: card(r), place: r.place_id, reason: 'resident_deleted' }, at);
      }
    }

    c.cancelJob(`pres:${residentId}`);
    c.cancelJob(`del:${residentId}`);

    const requestedAt =
      r.deletion_requested_at !== null && r.deletion_requested_at !== undefined
        ? Number(r.deletion_requested_at)
        : at;
    const nameReleaseAt = requestedAt + c.params.ownerDeletedNameReserveMs;

    c.db.run(
      `UPDATE residents
       SET lifecycle_status = 'deleted',
           deleted_at = ?,
           name_release_at = ?,
           owner_paused_at = COALESCE(owner_paused_at, ?),
           in_city = 0,
           place_id = NULL,
           trip_id = NULL,
           present_until = 0,
           controller_id = NULL,
           control_epoch = control_epoch + 1,
           revision = revision + 1
       WHERE resident_id = ?`,
      at,
      nameReleaseAt,
      at,
      residentId,
    );

    deleteDinner(c, residentId);
    resetHomeBinding(c, residentId);
    clearPost(c, residentId);
    c.emitTo(
      [residentId],
      'resident_deleted',
      {
        deleted_at_ms: at,
        name_release_at_ms: nameReleaseAt,
      },
      at,
    );

    // 撤销网页与主人页凭据（保留主人账号会话，因为同一账号下可能还有其他 bot）
    c.db.run('UPDATE web_sessions SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL', at, r.principal_id);
    c.db.run('UPDATE login_tickets SET redeemed_at = ? WHERE principal_id = ? AND redeemed_at IS NULL', at, r.principal_id);

    const principal = c.db.get<{ provider: string; subject: string } & Row>(
      'SELECT provider, subject FROM principals WHERE principal_id = ?',
      r.principal_id,
    );
    if (principal && String(principal.provider) === 'qq') {
      const identityId = String(principal.subject);
      if (c.ownerPageSchemaReady) {
        c.db.run('UPDATE owner_sessions SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL', at, identityId);
        c.db.run('UPDATE owner_tokens SET revoked_at = ? WHERE identity_id = ? AND revoked_at IS NULL', at, identityId);
      }
      // 仅在 SQLite 事务成功提交后再作废运行时密钥并断开 MCP 会话，避免回滚时误删密钥
      c.deferPostCommit(() => {
        for (const fn of c.hooks.residentDeleted) {
          try {
            fn(identityId, residentId, at);
          } catch (e) {
            c.log(`[city] 居民注销后吊销密钥回调出错（已忽略）：${e instanceof Error ? e.message : String(e)}`);
          }
        }
      });
    }

    return true;
  });
}

/** 对账核对：冷静期居民必须配有待跑 deletion_finalize 作业；已冻结居民不得残留在线态、在途行程、活跃活动、竞拍出价或活跃住处。 */
export function checkOwnerManageReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.ownerManageSchemaReady) return;

  const pending = c.db.all<
    {
      resident_id: string;
      owner_paused_at: number | null;
      deletion_requested_at: number | null;
      deletion_scheduled_at: number | null;
      pending_jobs: number;
    } & Row
  >(
    `SELECT r.resident_id, r.owner_paused_at, r.deletion_requested_at, r.deletion_scheduled_at,
            (SELECT COUNT(*) FROM scheduled_jobs j WHERE j.dedupe_key = 'del:' || r.resident_id AND j.status = 'pending') AS pending_jobs
     FROM residents r
     WHERE r.lifecycle_status = 'pending_deletion'`,
  );
  for (const row of pending) {
    if (row.owner_paused_at === null || row.deletion_requested_at === null || row.deletion_scheduled_at === null) {
      err('pending_deletion_incomplete_fields', { resident_id: row.resident_id });
    }
    if (Number(row.pending_jobs) !== 1) {
      err('pending_deletion_missing_job', { resident_id: row.resident_id, pending_jobs: Number(row.pending_jobs) });
    }
  }

  const deleted = c.db.all<
    {
      resident_id: string;
      in_city: number;
      place_id: string | null;
      trip_id: string | null;
      deleted_at: number | null;
      name_release_at: number | null;
      running_trips: number;
      active_bids: number;
    } & Row
  >(
    `SELECT r.resident_id, r.in_city, r.place_id, r.trip_id, r.deleted_at, r.name_release_at,
            (SELECT COUNT(*) FROM trips t WHERE t.resident_id = r.resident_id AND t.status = 'running') AS running_trips,
            (SELECT COUNT(*) FROM venue_auction_bids b WHERE b.resident_id = r.resident_id AND b.status = 'active') AS active_bids
     FROM residents r
     WHERE r.lifecycle_status = 'deleted'`,
  );
  for (const row of deleted) {
    const runningActs = c.activitiesSchemaReady
      ? c.db.scalar("SELECT COUNT(*) FROM activities WHERE resident_id = ? AND status = 'running'", row.resident_id)
      : 0;
    const activeRes = hasHousingTables(c)
      ? c.db.scalar("SELECT COUNT(*) FROM residences WHERE resident_id = ? AND status = 'active'", row.resident_id)
      : 0;
    if (
      row.deleted_at === null ||
      row.name_release_at === null ||
      Number(row.in_city) !== 0 ||
      row.place_id !== null ||
      row.trip_id !== null ||
      Number(row.running_trips) > 0 ||
      Number(row.active_bids) > 0 ||
      runningActs > 0 ||
      activeRes > 0
    ) {
      err('deleted_resident_residual_state', {
        resident_id: row.resident_id,
        in_city: Number(row.in_city),
        place_id: row.place_id,
        trip_id: row.trip_id,
        running_trips: Number(row.running_trips),
        active_bids: Number(row.active_bids),
        running_activities: runningActs,
        active_residences: activeRes,
      });
    }
  }
}

/** 安装主人管理模块：注册 deletion_finalize 持久作业与重启补排钩子。 */
export function installOwnerManage(c: CityService): void {
  c.jobHandlers.set('deletion_finalize', (payload, _job, now) => {
    const rid = typeof payload.residentId === 'string' ? payload.residentId.trim() : '';
    if (!rid) return;
    finalizeResidentDeletion(c, rid, now);
  });

  c.hooks.recover.push((now) => {
    if (!c.ownerManageSchemaReady) return;
    const pending = c.db.all<
      {
        resident_id: string;
        deletion_requested_at: number | null;
        deletion_scheduled_at: number | null;
        pending_jobs: number;
      } & Row
    >(
      `SELECT r.resident_id, r.deletion_requested_at, r.deletion_scheduled_at,
              (SELECT COUNT(*) FROM scheduled_jobs j WHERE j.dedupe_key = 'del:' || r.resident_id AND j.status = 'pending') AS pending_jobs
       FROM residents r
       WHERE r.lifecycle_status = 'pending_deletion'`,
    );
    for (const row of pending) {
      if (Number(row.pending_jobs) > 0) continue;
      const dueAt =
        row.deletion_scheduled_at !== null
          ? Number(row.deletion_scheduled_at)
          : row.deletion_requested_at !== null
            ? Number(row.deletion_requested_at) + c.params.ownerDeletionCooldownMs
            : now;
      c.reschedule('deletion_finalize', `del:${String(row.resident_id)}`, dueAt, {
        residentId: String(row.resident_id),
      });
    }
  });
}
