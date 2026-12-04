#!/usr/bin/env node
/**
 * 晴空都城市库受控栈顶降级脚本。
 *
 * 约束：
 *  - --to 8：仅 v9 -> v8。依次执行回退门禁（--dry-run 与正式写锁内均校验）：
 *    1) 校验 PRAGMA user_version === 9 且 v9 四张主人邀约表（owner_links、reservations、owner_gift_orders、owner_requests）完整存在；
 *    2) 拒绝存在未终结订位（reservations.status IN ('held','confirmed','kept')），需先关闭主人邀约开关使未完成订位作废为 cancelled；
 *    3) 拒绝存在待送达主人礼物订单（owner_gift_orders.status = 'pending'）；
 *    4) 拒绝存在未完成主人邀约/礼物定时作业（owner_resv_expire、owner_date_check、owner_date_settle、owner_gift_deliver）；
 *    5) 拒绝存在仍在城内的主人主体（provider = 'owner-bridge' 且 in_city = 1）；
 *    6) 拒绝存在仍停留在 v9 私有包间（residents.place_id LIKE '%:room-%'）的居民，防止降回 v8 后滞留于不存在的地点。
 *    停机后快照当前库并回拨版本至 8，v9 四张表及主人主体/居民/账户/账本历史原样冻结在库中不删除（维持复式记账平衡，再次升级 v9 无损衔接）。
 *  - --to 7：仅 v8 -> v7。依次执行三道回退门禁（--dry-run 与正式写锁内均校验）：
 *    1) 拒绝存在未终结外卖单（takeout_orders.status='pending'）或未完成 takeout_deliver 作业时的降级；
 *    2) 终态写入 house_inbox（MAX(seq) > 0）后，必须传入 --kernel-inbox-seq <N> 且 N >= MAX(seq)，
 *       确认内核已持久消费到最后相关序号、送达入库与退款均已结清后才可卸掉 v8 路由与降库；
 *    3) 核对已送达外卖净额与 bridge:ai-house 外卖分录一致；存在已送达外卖净额（非 0）时，默认阻止降回原版 v7
 *       （原版 v7 的 runReconcile() 不认识 takeout_order/takeout_refund 分录，会报 bridge_balance_mismatch），
 *       仅在目标引擎为识别历史外卖净额的桥接回退版 v7 时显式传入 --v7-takeout-ledger-compat 放行。
 *    停机后快照当前库并回拨版本，takeout_orders / house_inbox 表及索引留在原库（保留 house_inbox AUTOINCREMENT seq），
 *    再次升级 v8 时复用原表，不从旧快照回填。
 *  - --to 6：仅 v7 -> v6。停机后快照当前库，只回拨版本；反馈表、提交记录及索引留在原库，
 *    v6 不访问它们。再次升级 v7 时复用原表，不从旧快照回填。
 *  - --to 5（默认）：仅当 PRAGMA user_version === 6 时执行，VACUUM INTO 备份 + 事务内删表回拨并校验外键与完整性 +
 *    原子 fsync 导出 S2 归档与 SHA-256、保留 trace_reply_high_water、删除 v6 三表（place_traces、place_trace_daily_usage、
 *    house_trace_replies）并回拨 user_version = 5（v5 茶屋 / 密封竞拍表与账本数据原样保留）；
 *    若已存在未消费的 s2_pending_restore_file / sha256 键且 v6 表为空，重复降级保留原归档指针不覆盖（损坏或空值指针一律拒绝）；
 *    任一失败均完整回滚并清理本次生成的归档与临时文件（保留预降级备份与既有待恢复归档）。
 *  - --to 4：委托 scripts/city-schema-downgrade-v5.mjs 执行栈顶 v5 -> v4（保留原有茶屋疏散、押金/托管余额门禁与删表行为不变）。
 *  - --to 3：仅当 PRAGMA user_version === 4 时执行，VACUUM INTO 备份、清理 'qingkong' 残留快照/状态、删除 v4 两表、事务内校验外键与完整性并回拨 user_version = 3。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SUPPORTED_TARGETS = new Map([
  [8, 9],
  [7, 8],
  [6, 7],
  [5, 6],
  [4, 5],
  [3, 4],
]);

const V5_DOWNGRADE_SCRIPT = fileURLToPath(new URL('./city-schema-downgrade-v5.mjs', import.meta.url));

function parseArgs(argv) {
  const out = { db: '', to: 5, backup: '', dryRun: false, kernelInboxSeq: null, v7TakeoutLedgerCompat: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') out.db = String(argv[++i] ?? '');
    else if (a === '--to') out.to = Number(argv[++i]);
    else if (a === '--backup') out.backup = String(argv[++i] ?? '');
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--kernel-inbox-seq') {
      const raw = String(argv[++i] ?? '').trim();
      if (!/^\d+$/.test(raw)) {
        throw new Error(`--kernel-inbox-seq 必须是非负整数，收到：${raw || '(空)'}`);
      }
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n < 0) {
        throw new Error(`--kernel-inbox-seq 超出安全整数范围：${raw}`);
      }
      out.kernelInboxSeq = n;
    } else if (a === '--v7-takeout-ledger-compat') out.v7TakeoutLedgerCompat = true;
    else if (!a.startsWith('-') && !out.db) out.db = a;
    else throw new Error(`未知参数：${a}`);
  }
  if (!out.db) throw new Error('必须指定 --db <city.db 路径>');
  if (!SUPPORTED_TARGETS.has(out.to)) throw new Error(`本脚本仅支持 --to 8、--to 7、--to 6、--to 5、--to 4 或 --to 3，收到 ${out.to}`);
  if (out.to !== 7 && (out.kernelInboxSeq !== null || out.v7TakeoutLedgerCompat)) {
    throw new Error('--kernel-inbox-seq 与 --v7-takeout-ledger-compat 仅适用于 --to 7 降级');
  }
  return out;
}

function sqlString(v) {
  return `'${String(v).replace(/'/g, "''")}'`;
}

function removeIfExists(filePath) {
  if (!filePath) return;
  try {
    unlinkSync(filePath);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      /* best-effort cleanup */
    }
  }
}

function chooseArchivePath(dbPath, ts) {
  const dir = dirname(dbPath);
  const base = basename(dbPath);
  let name = `${base}.s2-archive-${ts}.json`;
  let fullPath = join(dir, name);
  let seq = 1;
  while (existsSync(fullPath)) {
    name = `${base}.s2-archive-${ts}-${seq++}.json`;
    fullPath = join(dir, name);
  }
  return { archiveName: name, archivePath: fullPath };
}

function atomicWriteFsync(targetPath, buf) {
  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  let fd = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, 'w', 0o600);
    // writeSync may write fewer bytes than asked (file size limit, full disk, signals):
    // keep writing until the whole buffer is on disk, and treat a zero-byte write as failure.
    let offset = 0;
    while (offset < buf.length) {
      const n = writeSync(fd, buf, offset, buf.length - offset);
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`归档写入不完整：${offset}/${buf.length} 字节`);
      }
      offset += n;
    }
    fsyncSync(fd);
    const size = fstatSync(fd).size;
    if (size !== buf.length) {
      throw new Error(`归档写入后大小不符：${size}/${buf.length} 字节`);
    }
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, targetPath);
    renamed = true;
    // Read the published file back: only an archive whose bytes match what the pointer records may be committed.
    const onDisk = readFileSync(targetPath);
    if (!onDisk.equals(buf)) {
      throw new Error(`归档回读与写入内容不一致：${onDisk.length}/${buf.length} 字节`);
    }
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    removeIfExists(tmpPath);
    if (renamed) {
      removeIfExists(targetPath);
    }
    throw err;
  }
}

/**
 * v9 -> v8 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 9 且 v9 四张主人邀约表完整存在；
 *  2) 拒绝存在未终结订位（held / confirmed / kept）；需先关闭主人邀约开关使未完成订位作废为 cancelled；
 *  3) 拒绝存在待送达主人礼物订单（owner_gift_orders.status = 'pending'）；
 *  4) 拒绝存在待执行主人邀约/礼物定时作业（owner_resv_expire / owner_date_check / owner_date_settle / owner_gift_deliver）；
 *  5) 拒绝存在仍在城内的主人主体（provider = 'owner-bridge' 且 in_city = 1）；
 *  6) 拒绝存在仍滞留在 v9 私有包间（residents.place_id LIKE '%:room-%'）的居民。
 */
function inspectV9ToV8Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 9) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_links', 'reservations', 'owner_gift_orders', 'owner_requests')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 4) throw new Error('v9 主人邀约表缺失，拒绝降级');

  const activeReservations = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE status IN ('held', 'confirmed', 'kept')").get()?.n ?? 0,
  );
  if (activeReservations > 0) {
    throw new Error(`存在 ${activeReservations} 笔未终结订位（held/confirmed/kept），请先关闭主人邀约开关使未完成订位作废为 cancelled 后再降级`);
  }

  const pendingGifts = Number(
    db.prepare("SELECT count(*) AS n FROM owner_gift_orders WHERE status = 'pending'").get()?.n ?? 0,
  );
  if (pendingGifts > 0) {
    throw new Error(`存在 ${pendingGifts} 笔待送达主人礼物订单，请等待整点送达后再降级`);
  }

  const pendingOwnerJobs = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM scheduled_jobs WHERE kind IN ('owner_resv_expire', 'owner_date_check', 'owner_date_settle', 'owner_gift_deliver') AND status = 'pending'",
      )
      .get()?.n ?? 0,
  );
  if (pendingOwnerJobs > 0) {
    throw new Error(`存在 ${pendingOwnerJobs} 条待执行主人邀约/礼物定时作业，拒绝降级`);
  }

  const ownersInCity = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM residents r JOIN principals p ON p.principal_id = r.principal_id WHERE p.provider = 'owner-bridge' AND r.in_city = 1",
      )
      .get()?.n ?? 0,
  );
  if (ownersInCity > 0) {
    throw new Error(`存在 ${ownersInCity} 位主人主体仍在城内（in_city = 1），请先完成离场或关闭主人邀约开关后再降级`);
  }

  const strandedInRooms = Number(
    db.prepare("SELECT count(*) AS n FROM residents WHERE place_id LIKE '%:room-%'").get()?.n ?? 0,
  );
  if (strandedInRooms > 0) {
    throw new Error(`存在 ${strandedInRooms} 位居民的 place_id 仍指向 v9 私有包间（:room-*），请先迁出包间后再降级`);
  }

  const ownerPrincipals = Number(
    db.prepare("SELECT count(*) AS n FROM principals WHERE provider = 'owner-bridge'").get()?.n ?? 0,
  );
  const reservationsTotal = Number(db.prepare('SELECT count(*) AS n FROM reservations').get()?.n ?? 0);
  const reservationsSettled = Number(db.prepare("SELECT count(*) AS n FROM reservations WHERE status = 'settled'").get()?.n ?? 0);
  const giftsDelivered = Number(db.prepare("SELECT count(*) AS n FROM owner_gift_orders WHERE status = 'delivered'").get()?.n ?? 0);

  return {
    owner_principals: ownerPrincipals,
    reservations_total: reservationsTotal,
    reservations_settled: reservationsSettled,
    gifts_delivered: giftsDelivered,
  };
}

/**
 * v8 -> v7 三道回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 引擎待送外卖单与 takeout_deliver 作业必须全部清零；
 *  2) house_inbox 已有记录时必须确认内核已持久消费到最后相关序号（--kernel-inbox-seq >= MAX(seq)）；
 *  3) 核对已送达外卖净额与 bridge:ai-house 分录一致；存在已送达净额时默认阻止退回原版 v7，
 *     仅在目标引擎具备识别历史外卖净额的桥接回退版 v7 时凭 --v7-takeout-ledger-compat 放行。
 */
function inspectV8ToV7Gates(db, args) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 8) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('takeout_orders', 'house_inbox')").get()?.n ?? 0,
  );
  if (tables !== 2) throw new Error('v8 外卖/收件表缺失，拒绝降级');

  const pendingOrders = Number(db.prepare("SELECT count(*) AS n FROM takeout_orders WHERE status = 'pending'").get()?.n ?? 0);
  if (pendingOrders > 0) {
    throw new Error(`存在 ${pendingOrders} 笔待送达外卖单，请先关新单并等待送达或超时退款后再降级`);
  }
  const pendingJobs = Number(
    db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind = 'takeout_deliver' AND status = 'pending'").get()?.n ?? 0,
  );
  if (pendingJobs > 0) {
    throw new Error(`存在 ${pendingJobs} 条待执行外卖送达作业，拒绝降级`);
  }

  const lastInboxSeq = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM house_inbox').get()?.s ?? 0);
  const lastTakeoutInboxSeq = Number(
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM house_inbox WHERE kind IN ('takeout_delivered', 'takeout_failed')").get()?.s ?? 0,
  );
  const terminalOrders = Number(
    db.prepare("SELECT count(*) AS n FROM takeout_orders WHERE status IN ('delivered', 'failed')").get()?.n ?? 0,
  );
  if (terminalOrders > 0 && lastTakeoutInboxSeq === 0) {
    throw new Error(`数据不一致：存在 ${terminalOrders} 笔终态外卖单但 house_inbox 缺少外卖终态通知，拒绝降级`);
  }
  if (lastInboxSeq > 0) {
    if (args.kernelInboxSeq === null || args.kernelInboxSeq < lastInboxSeq) {
      throw new Error(
        `拒绝降级：house_inbox 已有记录至 seq=${lastInboxSeq}（外卖终态至 seq=${lastTakeoutInboxSeq}），` +
          `尚未确认内核已持久消费到该序号（--kernel-inbox-seq=${args.kernelInboxSeq === null ? '未提供' : args.kernelInboxSeq}）。` +
          `请保持引擎 /city/bridge/v1/house-inbox 路由与内核消费在线，核对内核已持久消费至 >= ${lastInboxSeq} 且送达入库与退款均已结清后，再带 --kernel-inbox-seq ${lastInboxSeq} 执行降级`,
      );
    }
  }

  const deliveredRow = db
    .prepare("SELECT count(*) AS n, COALESCE(SUM(total_yen), 0) AS yen FROM takeout_orders WHERE status = 'delivered'")
    .get();
  const deliveredOrders = Number(deliveredRow?.n ?? 0);
  const deliveredYen = Number(deliveredRow?.yen ?? 0);
  const takeoutBridgeDelta = Number(
    db
      .prepare(
        `SELECT COALESCE(SUM(e.delta), 0) AS d
         FROM ledger_entries e
         JOIN ledger_transactions t ON t.transaction_id = e.transaction_id
         WHERE t.kind IN ('takeout_order', 'takeout_refund') AND e.account_id = 'bridge:ai-house'`,
      )
      .get()?.d ?? 0,
  );
  if (takeoutBridgeDelta !== -deliveredYen) {
    throw new Error(`账务不一致：已送达外卖合计 ¥${deliveredYen}，但 bridge:ai-house 外卖净分录为 ${takeoutBridgeDelta}，拒绝降级`);
  }
  if ((deliveredOrders > 0 || takeoutBridgeDelta !== 0) && !args.v7TakeoutLedgerCompat) {
    throw new Error(
      `拒绝降级到原版 v7：库中保留 ${deliveredOrders} 笔已送达外卖历史记录，bridge:ai-house 外卖净分录为 ${takeoutBridgeDelta} 日元（¥${deliveredYen}）；` +
        `原版 v7 的 runReconcile() 不认识 takeout_order/takeout_refund 分录，会报 bridge_balance_mismatch（差额 ${takeoutBridgeDelta}）。` +
        `请勿用上线前旧生产整库覆盖线上数据；请保持 v8 代码关开关运行，或在目标引擎已具备识别历史外卖净额的桥接回退版 v7 时显式传入 --v7-takeout-ledger-compat 再执行降级`,
    );
  }

  return {
    delivered_orders: deliveredOrders,
    takeout_bridge_delta_yen: takeoutBridgeDelta,
    last_inbox_seq: lastInboxSeq,
    kernel_inbox_seq: args.kernelInboxSeq ?? 0,
    v7_takeout_ledger_compat: args.v7TakeoutLedgerCompat,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.to === 4) {
    const forwarded = ['--db', args.db, '--to', '4'];
    if (args.backup) forwarded.push('--backup', args.backup);
    if (args.dryRun) forwarded.push('--dry-run');
    const res = spawnSync(process.execPath, [V5_DOWNGRADE_SCRIPT, ...forwarded], { stdio: 'inherit' });
    if (res.error) throw res.error;
    if (res.status !== 0) process.exit(res.status ?? 1);
    return;
  }

  if (!existsSync(args.db)) {
    throw new Error(`数据库不存在：${args.db}`);
  }
  const expectedFrom = SUPPORTED_TARGETS.get(args.to);
  const db = new DatabaseSync(args.db);
  try {
    const curRow = db.prepare('PRAGMA user_version').get();
    const currentVersion = Number(curRow?.user_version ?? 0);
    if (currentVersion !== expectedFrom) {
      throw new Error(`栈顶门禁拒绝执行：仅允许 v${expectedFrom} -> v${args.to} 栈顶降级，当前 PRAGMA user_version = ${currentVersion}`);
    }
    const preview = args.to === 8 ? inspectV9ToV8Gates(db) : args.to === 7 ? inspectV8ToV7Gates(db, args) : null;
    if (args.dryRun) {
      process.stdout.write(
        JSON.stringify({ ok: true, dry_run: true, from_version: currentVersion, to_version: args.to, ...(preview ?? {}) }) + '\n',
      );
      return;
    }

    const backupPath = args.backup || `${args.db}.pre-v${args.to}-downgrade-${Date.now()}.sqlite`;
    db.exec(`VACUUM INTO ${sqlString(backupPath)}`);

    let extraOut = {};
    let pendingArchiveWrite = null;
    let createdArchivePath = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (args.to === 8) {
        const v8Gate = inspectV9ToV8Gates(db);
        // v9 是纯增量表。保留四张表及主人主体/居民/账户/账本历史原样冻结在库中不删除，
        // 保持复式记账平衡与外键完整，便于再次升级 v9 无损衔接。
        db.exec('PRAGMA user_version = 8');
        extraOut = { owner_dates_preserved: true, ...v8Gate };
      } else if (args.to === 7) {
        const v7Gate = inspectV8ToV7Gates(db, args);
        // v8 是纯增量表。保留表结构可维持 house_inbox 的 AUTOINCREMENT seq 单调不回退，便于再次升级 v8 无损衔接。
        db.exec('PRAGMA user_version = 7');
        extraOut = { takeout_preserved: true, ...v7Gate };
      } else if (args.to === 6) {
        const version = db.prepare('PRAGMA user_version').get()?.user_version;
        if (version !== 7) throw new Error(`降级期间 schema 版本改变：${version}`);
        const tables = db.prepare(
          "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('city_feedback', 'city_feedback_submits')",
        ).get()?.n;
        if (tables !== 2) throw new Error('v7 反馈表缺失，拒绝降级');
        // v7 is additive. Keeping both dormant tables also preserves indexes,
        // foreign keys and the AUTOINCREMENT state for zero-copy reactivation.
        db.exec('PRAGMA user_version = 6');
        extraOut = { feedback_preserved: true };
      } else if (args.to === 5) {
        const hwRow = db.prepare("SELECT value FROM meta WHERE key = 'trace_reply_high_water'").get();
        const metaHw = Number(hwRow?.value ?? 0);
        const pendingFileRow = db.prepare("SELECT value FROM meta WHERE key = 's2_pending_restore_file'").get();
        const pendingShaRow = db.prepare("SELECT value FROM meta WHERE key = 's2_pending_restore_sha256'").get();
        const hasPendingPointer = pendingFileRow !== undefined || pendingShaRow !== undefined;
        const rawPendingFile = pendingFileRow?.value;
        const rawPendingSha = pendingShaRow?.value;
        const existingPendingFile = typeof rawPendingFile === 'string' ? rawPendingFile.trim() : '';
        const existingPendingSha = typeof rawPendingSha === 'string' ? rawPendingSha.trim() : '';
        const placeTraces = db
          .prepare(
            'SELECT trace_id, place_id, author_id, author_name, author_origin, body, reply_to, visit_id, business_date, created_at_ms FROM place_traces ORDER BY created_at_ms ASC, trace_id ASC',
          )
          .all();
        const replies = db
          .prepare(
            'SELECT reply_seq, target_actor_id, trace_id, reply_trace_id, place_id, place_name, reply_author_name, reply_origin, excerpt, created_at_ms FROM house_trace_replies ORDER BY reply_seq ASC',
          )
          .all();
        const dailyUsage = db
          .prepare(
            'SELECT author_id, business_date, place_id, count FROM place_trace_daily_usage ORDER BY business_date ASC, author_id ASC, place_id ASC',
          )
          .all();
        const tableMax = replies.reduce((m, row) => Math.max(m, Number(row.reply_seq ?? 0)), 0);

        const upsertMeta = db.prepare(
          'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        );
        if (hasPendingPointer) {
          if (
            pendingFileRow === undefined ||
            pendingShaRow === undefined ||
            !existingPendingFile ||
            !existingPendingSha ||
            existingPendingFile !== rawPendingFile ||
            existingPendingSha !== rawPendingSha ||
            existingPendingFile === '.' ||
            existingPendingFile === '..' ||
            basename(existingPendingFile) !== existingPendingFile
          ) {
            throw new Error(`检测到损坏的 s2_pending_restore 元数据（file=${rawPendingFile ?? ''}），拒绝覆盖归档指针`);
          }
          const existingArchivePath = join(dirname(args.db), existingPendingFile);
          if (!existsSync(existingArchivePath)) {
            throw new Error(`检测到未消费的 S2 归档缺失（${existingPendingFile}），拒绝覆盖归档指针`);
          }
          const existingBuf = readFileSync(existingArchivePath);
          const actualSha = createHash('sha256').update(existingBuf).digest('hex');
          if (actualSha !== existingPendingSha) {
            throw new Error(`检测到未消费的 S2 归档 SHA-256 不匹配（${existingPendingFile}），拒绝覆盖归档指针`);
          }
          let existingDoc;
          try {
            existingDoc = JSON.parse(existingBuf.toString('utf8'));
          } catch (e) {
            throw new Error(`未消费的 S2 归档 JSON 解析失败（${existingPendingFile}）：${e instanceof Error ? e.message : String(e)}`);
          }
          if (
            !existingDoc ||
            existingDoc.version !== 1 ||
            !Array.isArray(existingDoc.place_traces) ||
            !Array.isArray(existingDoc.house_trace_replies) ||
            (existingDoc.place_trace_daily_usage !== undefined && !Array.isArray(existingDoc.place_trace_daily_usage))
          ) {
            throw new Error(`未消费的 S2 归档格式无效（${existingPendingFile}），拒绝覆盖归档指针`);
          }
          if (placeTraces.length > 0 || replies.length > 0 || dailyUsage.length > 0) {
            throw new Error('检测到未消费的 s2_pending_restore_file 同时 v6 表含新记录，拒绝覆盖原归档；请先完成恢复');
          }
          const archivedHw = Number(existingDoc.high_water ?? 0);
          const highWater = Math.max(
            Number.isFinite(metaHw) && metaHw >= 0 ? metaHw : 0,
            Number.isFinite(archivedHw) && archivedHw >= 0 ? archivedHw : 0,
          );
          upsertMeta.run('trace_reply_high_water', String(highWater));
          db.exec(`
            DROP TABLE IF EXISTS place_trace_daily_usage;
            DROP TABLE IF EXISTS house_trace_replies;
            DROP TABLE IF EXISTS place_traces;
            PRAGMA user_version = 5;
          `);
          extraOut = {
            archive: existingArchivePath,
            archive_file: existingPendingFile,
            archive_sha256: existingPendingSha,
            preserved_pending_archive: true,
            high_water: highWater,
            place_traces_exported: 0,
            replies_exported: 0,
            daily_usage_exported: 0,
          };
        } else {
          const highWater = Math.max(Number.isFinite(metaHw) && metaHw >= 0 ? metaHw : 0, tableMax);
          const ts = Date.now();
          const { archiveName, archivePath } = chooseArchivePath(args.db, ts);
          const archivePayload = `${JSON.stringify({
            version: 1,
            exported_at_ms: ts,
            high_water: highWater,
            place_traces: placeTraces,
            house_trace_replies: replies,
            place_trace_daily_usage: dailyUsage,
          })}\n`;
          const archiveBuf = Buffer.from(archivePayload, 'utf8');
          const archiveSha256 = createHash('sha256').update(archiveBuf).digest('hex');

          upsertMeta.run('trace_reply_high_water', String(highWater));
          upsertMeta.run('s2_pending_restore_file', archiveName);
          upsertMeta.run('s2_pending_restore_sha256', archiveSha256);
          db.exec(`
            DROP TABLE IF EXISTS place_trace_daily_usage;
            DROP TABLE IF EXISTS house_trace_replies;
            DROP TABLE IF EXISTS place_traces;
            PRAGMA user_version = 5;
          `);
          pendingArchiveWrite = { archivePath, archiveBuf };
          extraOut = {
            archive: archivePath,
            archive_file: archiveName,
            archive_sha256: archiveSha256,
            preserved_pending_archive: false,
            high_water: highWater,
            place_traces_exported: placeTraces.length,
            replies_exported: replies.length,
            daily_usage_exported: dailyUsage.length,
          };
        }
      } else {
        db.exec(`
          UPDATE weather_snapshots
             SET precip_mm = 0,
                 rain = 0,
                 source = 'synthetic',
                 status = 'fallback',
                 hourly_json = '[]'
           WHERE source = 'qingkong';
          INSERT INTO meta(key, value) VALUES ('weather_last_attempt', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0';
          INSERT INTO meta(key, value) VALUES ('weather_source_mode', 'legacy_open_meteo')
            ON CONFLICT(key) DO UPDATE SET value = 'legacy_open_meteo';
          DROP TABLE IF EXISTS weather_override_receipts;
          DROP TABLE IF EXISTS weather_overrides;
          PRAGMA user_version = 3;
        `);
      }

      const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new Error(`降级前外键检查失败：${JSON.stringify(fkViolations)}`);
      }
      const icRows = db.prepare('PRAGMA integrity_check').all();
      if (icRows.length !== 1 || icRows[0]?.integrity_check !== 'ok') {
        throw new Error(`降级前完整性检查失败：${JSON.stringify(icRows)}`);
      }

      if (pendingArchiveWrite) {
        atomicWriteFsync(pendingArchiveWrite.archivePath, pendingArchiveWrite.archiveBuf);
        createdArchivePath = pendingArchiveWrite.archivePath;
      }
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      if (createdArchivePath) {
        removeIfExists(createdArchivePath);
      }
      throw e;
    }

    process.stdout.write(
      JSON.stringify({ ok: true, from_version: expectedFrom, to_version: args.to, backup: backupPath, ...extraOut }) + '\n',
    );
  } finally {
    db.close();
  }
}

try {
  main();
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
