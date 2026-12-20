#!/usr/bin/env node
/**
 * 晴空都城市库受控栈顶降级脚本。
 *
 * 约束：
 *  - --to 35：仅 v36 -> v35，删除入城手续进度和手机号（重升重新发号），保留账本。
 *  - --to 34：仅 v35 -> v34（保留主人账号邮箱、待验证记录与邮件限额，回拨版本）。
 *  - --to 33：仅 v34 -> v33（V2.6 城市日历与邀约回退；仅无未结邀约 proposed/accepted 且无进行中日历专属活动/早班岗位时允许，清理残留 calendar_tick / appointment_* 作业，保留 calendar_instances 与 appointments 两张历史表，回拨 PRAGMA user_version = 33；重升 v34 无损衔接）。
 *  - --to 32：仅 v33 -> v32（V2.5 经济 2/2 制作/委托板/寄售/当面交易与 Wave 1 陶艺工坊/画廊副馆回退；拒绝前往新地点的在途行程，先将未结寄售退回卖家家里储物箱/随身/个人储物柜/车站待领（绝不进 lost_found）、取消待处理当面交易报价、中断进行中制作并清理相关定时作业、疏散新地点停留居民，校验无残留后删除 v33 五表并回拨 PRAGMA user_version = 32）。
 *  - --to 31：仅 v32 -> v31（V2.4b 主人管理生命周期列回退；存在 pending_deletion / deletion_finalize 待跑作业 / 主人暂停 / 已注销冻结居民时拒绝降级，删除索引与 7 个生命周期列并清理残留 deletion_finalize 作业，重升 v32 无损衔接）。
 *  - --to 30：仅 v31 -> v30（V2.4b 收件箱、寄信、熟人与社交设置回退；仅无待投递信件与待跑 letter_deliver 作业时允许，保留历史表与 law_cases，清理残留 letter_deliver 作业）。
 *  - --to 29：仅 v30 -> v29（生态 C2 公开沙龙与风物手账回退；仅无待开场/进行中沙龙且无在押押金时允许，保留历史表，清理残留 salon_start/salon_finish 作业）。
 *  - --to 28：仅 v29 -> v28（个人微事件回退；仅无待选彩蛋时允许，保留历史表，清理残留 micro_expire 作业）。
 *  - --to 27：仅 v28 -> v27（区域活动结清后回退，保留历史）。
 *  - --to 26：仅 v27 -> v26（喫茶「灯」待用饮品回退；仅无未领取待用饮品且 sys:treats 托管余额清零时允许，保留历史表）。
 *  - --to 25：仅 v26 -> v25（周转贷与悬赏托管回退；仅无未结清贷款、未结清悬赏且托管户归零时允许，保留历史表）。
 *  - --to 24：仅 v25 -> v24（律法 A2 四级执法与申诉回退；保留只增执法审计表 enforcement_log 与 law_appeals，删除 residents.violation_points，重升 v25 无损衔接）。
 *  - --to 23：仅 v24 -> v23（第 2 层议事回退；仅无进行中或待否决提案时允许，保留提案与选票历史，清理议事触发器、清空辅助活跃/状态表并清理残留作业）。
 *  - --to 22：仅 v23 -> v22（室友钱包迁移资金模式与凭证表回退）。
 *    1) 门禁：PRAGMA user_version === 23，且 v23 五张资金/迁移表完整存在；
 *       拒绝尚未完成成对回迁的室友（house_wallet_states 为 migrated/frozen/rollback_frozen，或已入账迁移凭证缺少对应已生效回迁凭证，或已回迁户个人账户仍有非零余额/冻结）、
 *       未清零家用差事隔离账户（visit-house:* 余额/冻结非零）、非终态 bridge_house_errand / city_personal 访问、
 *       未决室友个人/家用差事订单与 city_personal 外卖（待支付或待退款），以及未结清室友存贷/悬赏托管/竞拍出价；
 *    2) 保留：仅剩已完成成对回迁的历史凭证与资金绑定记录时放行，降级绝不删除任何资金与凭证表
 *       （funding_bindings / house_wallet_states / wallet_migration_vouchers / house_allowance_receipts / house_personal_tx_receipts），
 *       仅回拨 PRAGMA user_version = 22，重升 v23 无损衔接。
 *  - --to 21：仅 v22 -> v21（固定台词 NPC 回退，个人计数冻结保留）。
 *  - --to 20：仅 v21 -> v20（整套衣橱回退，原表保留）。
 *  - --to 19：仅 v20 -> v19。旧版本无法执行居民或内容处置，需先恢复；审计行冻结保留。
 *  - --to 18：v19 金库回退，仅无未结存款与金库/托管余额时允许，保留历史。
 *  - --to 17：仅 v18 -> v17（律法举报 law_cases 回退）。
 *    1) 门禁：PRAGMA user_version === 18，且 law_cases 表存在；
 *    2) 保留：law_cases 属永久证据快照，降级仅回拨 PRAGMA user_version = 17 而不删表，外键与完整性校验通过，重升 v18 无损衔接。
 *  - --to 16：仅 v17 -> v16（律法 A3 官方签名市政公告回退）。
 *    1) 门禁：PRAGMA user_version === 17，且 official_notices 表存在；
 *    2) 清理：删除 official_notices 表并回拨 PRAGMA user_version = 16（保留 house_inbox 及 v15 主人账号、v16 编年史数据），外键与完整性校验通过；重升 v17 无损重建。
 *  - --to 15：仅 v16 编年史回退；保留日报、统计和编者按，取消新作业。
 *  - --to 14：仅 v15 -> v14（晴空都主人账号回退）。
 *    1) 门禁：PRAGMA user_version === 15，且 v15 五表（owner_accounts、owner_account_bots、owner_referrals、owner_account_rewards、owner_account_sessions）完整存在；
 *    2) 清理：清理 rate_log 中 owner_key_reset:* 限流计数，按外键安全顺序删除 v15 五表并回拨 PRAGMA user_version = 14；
 *       保留 v14 三表及既有居民/账本/物品/活动完整无损，重升 v15 无损重建。
 *  - --to 13：仅 v14 -> v13（V2.4 主人页回退）。
 *    1) 门禁：PRAGMA user_version === 14，且 v14 三表（owner_sessions、owner_tokens、owner_action_log）完整存在；
 *    2) 清理：删除 v14 三表并回拨 PRAGMA user_version = 13，外键与完整性校验通过；既有账本/居民/活动完整无损，重升 v14 无损重建。
 *  - --to 12：仅 v13 -> v12（V2.3 1/2 持久活动回退）。
 *    1) 门禁：PRAGMA user_version === 13，且 v13 三表（activities、activity_usage、place_visits）完整存在；
 *    2) 清理：删除 scheduled_jobs 中残留的 activity_finish 定时作业（防止 v12 引擎启动恢复或对账报未知作业/stuck_jobs），
 *       校验无残留待跑 activity_finish 作业后，删除 v13 三表并回拨 PRAGMA user_version = 12；
 *       已发生的活动费用分录（activity_fee）与既有账本保持平衡不删，v12 与重升 v13 对账均保持 ok=true。
 *  - --to 11：仅 v12 -> v11（V2.0f 到店点菜回退）。
 *    1) 门禁：PRAGMA user_version === 12、reservation_orders 表与 reservations 的 v12 列存在、
 *       所有已结算 at_table 邀约（含 ¥0 与非零）的 settled_total_yen、per_head_yen、total_yen 与 reservation_orders 实点合计一致，
 *       且 ¥0 已结算邀约具备无非零分录的 owner_date_settle 账本凭证；
 *    2) 处理未结算 at_table 邀约（held/confirmed/kept）：按现行作废流程置 cancelled（cancel_by='system', cancel_reason='disabled'），
 *       按本单解锁 accounts.held 中已保留餐费、取消关联定时作业、清出包间内主人并将仍在包间内的居民迁回餐厅大厅、向室友 house_inbox 追加 owner_date_void；
 *    3) 读取 reservation_orders 明细并删除 reservation_orders，重建 reservations_v11 恢复 v11 约束与索引
 *       （既有 course / menu 邀约原样保留；有实点明细的 at_table 折写为 v11 兼容 menu 行以维持对账平衡；
 *       ¥0 已结算 at_table 不伪造非零金额，无损归档至 meta['owner_dates_v12_zero_settled_archive'] 并将零元账本凭证标为 kind='owner_date_settle_zero_v12'，重升 v12 时自动无损还原；
 *       零点菜的未结算/已取消/爽约 at_table 折写为 course='at_table' 占位行，不触发扣款），清理 meta['owner_dates_at_table_enabled'] 并回拨 PRAGMA user_version = 11。
 *  - --to 10：仅 v11 -> v10（V2.0e 邀约点菜回退）。
 *    1) 门禁：PRAGMA user_version === 11、reservations 含 v11 新增列（mode/menu_items_json/total_yen/per_head_yen）、
 *       且不存在总价为奇数日元的已结算 menu 邀约（否则无法在 v10 表达为 course_price_yen * 2，v10 对账会报差额）；
 *    2) 处理未结算 menu 邀约（held/confirmed/kept）：按现行作废流程置 cancelled（cancel_by='system', cancel_reason='disabled'），
 *       取消关联定时作业、清出包间内主人并将仍在包间内的居民迁回餐厅大厅、向室友 house_inbox 追加 owner_date_void（邀约结账前未扣款，无需退款分录）；
 *    3) 重建 reservations_v10 恢复 v10 约束与索引（既有 course 邀约原样保留；已结算 menu 邀约折写 course='menu'、course_price_yen=total_yen/2
 *       以维持 v10 对账平衡），清理 meta['owner_dates_menu_enabled']，并回拨 PRAGMA user_version = 10。
 *  - --to 9：仅 v10 -> v9（V2.2 住宅区退物降级）。删表前严格按规格先把屋内储物箱与陈设位物品（state='space' 且非茶屋竞拍）退回：
 *    1) 门禁：PRAGMA user_version === 10、v10 五表与 house_inbox 存在、无进行中 go_home 或以住处/住宅区街口为目的地的行程；
 *    2) 退物：在城居民退回随身（普通堆叠自动合并防撞 items_plain_stack），不在城居民退回个人储物柜，柜满留对应片区车站待领
 *       （locker_deposits status='active'、recipient_id=本人、voucher_hash=NULL，绝不进 lost_found），全部写 item_events；
 *    3) 迁出停在私有住处或住宅区街口的居民至对应片区车站，清理 home_seal_check 定时作业，历史已完成 go_home 行程折为 travel 并还原 trips CHECK；
 *    4) 校验无残留陈设/住处 space 物品/滞留居民/待跑封存作业后，删除 v10 五表（residences、home_displays、door_notes、door_events、house_presence），
 *       保留 v8 的 house_inbox，并回拨 PRAGMA user_version = 9。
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
  [35, 36],
  [34, 35],
  [33, 34],
  [32, 33],
  [31, 32],
  [30, 31],
  [29, 30],
  [28, 29],
  [27, 28],
  [26, 27],
  [25, 26],
  [24, 25],
  [23, 24],
  [22, 23],
  [21, 22],
  [20, 21],
  [19, 20],
  [18, 19],
  [17, 18],
  [16, 17],
  [15, 16],
  [14, 15],
  [13, 14],
  [12, 13],
  [11, 12],
  [10, 11],
  [9, 10],
  [8, 9],
  [7, 8],
  [6, 7],
  [5, 6],
  [4, 5],
  [3, 4],
]);

const RESIDENTIAL_HUB_PLACE_IDS = [
  'ryokogai:south-alley',
  'kumominato:terrace-south',
  'hiyorizaka:sakaue',
  'hiyorizaka:kawabe',
  'hiyorizaka:seikokan-door',
];

function stationForPlace(placeId) {
  if (typeof placeId === 'string') {
    if (placeId.startsWith('ryokogai:')) return 'ryokogai:station';
    if (placeId.startsWith('hiyorizaka:')) return 'hiyorizaka:station';
    if (placeId.startsWith('kumominato:')) return 'kumominato:station';
  }
  return 'kumominato:station';
}

const V5_DOWNGRADE_SCRIPT = fileURLToPath(new URL('./city-schema-downgrade-v5.mjs', import.meta.url));
const MAPPINGS_JSON_PATH = fileURLToPath(new URL('../docs/city/mappings.json', import.meta.url));

function loadRestaurantMenuLookup() {
  const map = new Map();
  try {
    if (!existsSync(MAPPINGS_JSON_PATH)) return map;
    const doc = JSON.parse(readFileSync(MAPPINGS_JSON_PATH, 'utf8'));
    const menus = doc?.restaurant_menus;
    if (!menus || typeof menus !== 'object') return map;
    for (const [placeId, list] of Object.entries(menus)) {
      if (!Array.isArray(list)) continue;
      for (const dish of list) {
        if (dish && typeof dish.id === 'string') {
          map.set(`${placeId}::${dish.id}`, {
            name: typeof dish.name === 'string' && dish.name ? dish.name : dish.id,
            category: typeof dish.category === 'string' && dish.category ? dish.category : 'main',
          });
        }
      }
    }
  } catch {
    /* 回退到 item_id 展示名 */
  }
  return map;
}

function parseArgs(argv) {
  const out = {
    db: '',
    to: 5,
    backup: '',
    dryRun: false,
    kernelInboxSeq: null,
    v7TakeoutLedgerCompat: false,
    maxLockerEntries: 30,
    maxLockerQty: 200,
    hasMaxLockerOpt: false,
  };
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
    else if (a === '--max-locker-entries') {
      const raw = String(argv[++i] ?? '').trim();
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`--max-locker-entries 必须是正整数，收到：${raw || '(空)'}`);
      }
      out.maxLockerEntries = Number(raw);
      out.hasMaxLockerOpt = true;
    } else if (a === '--max-locker-qty') {
      const raw = String(argv[++i] ?? '').trim();
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`--max-locker-qty 必须是正整数，收到：${raw || '(空)'}`);
      }
      out.maxLockerQty = Number(raw);
      out.hasMaxLockerOpt = true;
    } else if (!a.startsWith('-') && !out.db) out.db = a;
    else throw new Error(`未知参数：${a}`);
  }
  if (!out.db) throw new Error('必须指定 --db <city.db 路径>');
  if (!SUPPORTED_TARGETS.has(out.to)) {
    throw new Error(`本脚本仅支持 --to 35、--to 34、--to 33、--to 32、--to 31、--to 30、--to 29、--to 28、--to 27、--to 26、--to 25、--to 24、--to 23、--to 22、--to 21、--to 20、--to 19、--to 18、--to 17、--to 16、--to 15、--to 14、--to 13、--to 12、--to 11、--to 10、--to 9、--to 8、--to 7、--to 6、--to 5、--to 4 或 --to 3，收到 ${out.to}`);
  }
  if (out.to !== 7 && (out.kernelInboxSeq !== null || out.v7TakeoutLedgerCompat)) {
    throw new Error('--kernel-inbox-seq 与 --v7-takeout-ledger-compat 仅适用于 --to 7 降级');
  }
  if (out.to !== 9 && out.hasMaxLockerOpt) {
    throw new Error('--max-locker-entries 与 --max-locker-qty 仅适用于 --to 9 降级');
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

function inspectV36ToV35Gates(db) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 36) throw new Error('降级期间 schema 版本改变。');
  const n = db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('resident_phones','resident_onboarding')").get().n;
  if (n !== 2) throw new Error('v36 入城手续表缺失，拒绝降级。');
  return { warning: '将丢失手机号和入城手续进度，重升重新发号。', pending_funds: db.prepare('SELECT COUNT(*) AS n FROM resident_onboarding WHERE fund_pending = 1').get().n };
}

function inspectV35ToV34Gates(db) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 35) throw new Error('降级期间 schema 版本改变。');
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table'
    AND name IN ('owner_emails','owner_pending_signups','owner_email_codes','owner_mail_usage')`).get();
  if (n !== 4) throw new Error('v35 主人邮箱表缺失，拒绝降级。');
  return { v35_tables_preserved: true };
}

const V33_WAVE1_PLACES = ['hiyorizaka:pottery-quarter', 'ryokogai:ryokobou-gallery'];

const V33_TABLES = [
  'commission_orders',
  'commission_deliveries',
  'consignments',
  'trade_offers',
  'visit_ledger_links',
];

/** v33 -> v32 回退门禁：确认 v33 五表完整且无前往 Wave 1 新地点的在途行程，统计待退寄售、待取消交易与待中断制作。 */
/**
 * v34 -> v33 回退（V2.6 城市日历与邀约）：
 * 拒绝存在未结清邀约（proposed / accepted）或进行中日历专属活动/早班岗位；
 * 降级保留 calendar_instances 与 appointments 两张历史表，清理残留的 calendar_tick / appointment_* 作业并回拨 PRAGMA user_version = 33。
 */
function inspectV34ToV33Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 34) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('calendar_instances', 'appointments')")
      .get()?.n ?? 0,
  );
  if (tables !== 2) throw new Error('v34 日历与邀约表缺失，拒绝降级。');

  const openAppointments = Number(
    db.prepare("SELECT count(*) AS n FROM appointments WHERE status IN ('proposed', 'accepted')").get()?.n ?? 0,
  );
  if (openAppointments > 0) {
    throw new Error(`存在 ${openAppointments} 条未结清邀约（proposed/accepted），请先取消或等待结清后再降级。`);
  }

  const runningCalActivities = Number(
    db
      .prepare(
        `SELECT count(*) AS n FROM activities
         WHERE status = 'running'
           AND def_id IN (
             'chaya:boardgame-night',
             'kissa:jazz-listen',
             'plaza:flea-browse',
             'shiorido:old-book-hunt',
             'theater:canal-concert',
             'theater:matinee-listen',
             'kumominato:muginohi-bake-shift'
           )`,
      )
      .get()?.n ?? 0,
  );
  if (runningCalActivities > 0) {
    throw new Error(`存在 ${runningCalActivities} 项进行中的日历专属活动或早班岗位，请等待结束后再降级。`);
  }

  const calendarInstancesTotal = Number(db.prepare('SELECT count(*) AS n FROM calendar_instances').get()?.n ?? 0);
  const appointmentsTotal = Number(db.prepare('SELECT count(*) AS n FROM appointments').get()?.n ?? 0);
  const pendingJobs = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM scheduled_jobs WHERE kind IN ('calendar_tick','appointment_window_open','appointment_remind','appointment_expire','appointment_settle') AND status = 'pending'",
      )
      .get()?.n ?? 0,
  );
  return {
    v34_tables_preserved: true,
    calendar_instances_total: calendarInstancesTotal,
    appointments_total: appointmentsTotal,
    pending_v34_jobs_to_clean: pendingJobs,
  };
}

function executeV34ToV33Downgrade(db) {
  const gate = inspectV34ToV33Gates(db);
  db.exec(`
    DELETE FROM scheduled_jobs
    WHERE kind IN ('calendar_tick','appointment_window_open','appointment_remind','appointment_expire','appointment_settle');
    PRAGMA user_version = 33;
  `);
  return gate;
}

function inspectV33ToV32Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 33) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tableListSql = V33_TABLES.map(sqlString).join(',');
  const tables = Number(
    db
      .prepare(`SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN (${tableListSql})`)
      .get()?.n ?? 0,
  );
  if (tables !== V33_TABLES.length) {
    throw new Error('v33 经济表（commission_orders / commission_deliveries / consignments / trade_offers / visit_ledger_links）缺失，拒绝降级。');
  }
  const wave1Sql = V33_WAVE1_PLACES.map(sqlString).join(',');
  const runningWave1Trips = Number(
    db.prepare(`SELECT count(*) AS n FROM trips WHERE status = 'running' AND to_place IN (${wave1Sql})`).get()?.n ?? 0,
  );
  if (runningWave1Trips > 0) {
    throw new Error(`存在 ${runningWave1Trips} 趟前往陶艺工坊/画廊副馆的在途行程，请先关开关并等待到站后再降级。`);
  }
  const openConsignments = Number(
    db.prepare("SELECT count(*) AS n FROM consignments WHERE status IN ('active', 'expired_pending_pickup')").get()?.n ?? 0,
  );
  const pendingTradeOffers = Number(
    db.prepare("SELECT count(*) AS n FROM trade_offers WHERE status = 'pending'").get()?.n ?? 0,
  );
  const runningCraftActivities = Number(
    db.prepare("SELECT count(*) AS n FROM activities WHERE kind = 'craft' AND status = 'running'").get()?.n ?? 0,
  );
  const wave1StandingResidents = Number(
    db.prepare(`SELECT count(*) AS n FROM residents WHERE place_id IN (${wave1Sql})`).get()?.n ?? 0,
  );
  const commissionDeliveriesTotal = Number(
    db.prepare('SELECT count(*) AS n FROM commission_deliveries').get()?.n ?? 0,
  );
  const visitLedgerLinksTotal = Number(
    db.prepare('SELECT count(*) AS n FROM visit_ledger_links').get()?.n ?? 0,
  );
  return {
    open_consignments: openConsignments,
    pending_trade_offers: pendingTradeOffers,
    running_craft_activities: runningCraftActivities,
    wave1_standing_residents: wave1StandingResidents,
    commission_deliveries_total: commissionDeliveriesTotal,
    visit_ledger_links_total: visitLedgerLinksTotal,
  };
}

/**
 * 执行 v33 -> v32 回退（须在 BEGIN IMMEDIATE 事务内调用）：
 *  1) 将全部未结寄售（active / expired_pending_pickup）按 家里储物箱 → 在城随身 → 个人储物柜 → 车站待领（绝不进 lost_found）安全退物并写 item_events；
 *  2) 取消全部待处理当面交易报价（trade_offers）；
 *  3) 中断进行中的制作活动（activities.kind='craft'）并清理 consign_expire / offer_expire / craft activity_finish 定时作业；
 *  4) 疏散停留在陶艺工坊/画廊副馆的居民至各自片区车站；
 *  5) 校验无残留后删除 v33 五表，清理合并残留的 0 数量 shelf 物品行，回拨 PRAGMA user_version = 32。
 */
function executeV33ToV32Downgrade(db) {
  const gate = inspectV33ToV32Gates(db);
  const maxItemTs = Number(db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS m FROM items').get()?.m ?? 0);
  const maxTripTs = Number(db.prepare('SELECT COALESCE(MAX(ends_at), 0) AS m FROM trips').get()?.m ?? 0);
  const refNow = Math.max(Date.now(), maxItemTs + 1, maxTripTs + 1);
  const stationHoldExpiresAt = refNow + 365 * 24 * 3600_000;

  const hasResidencesTable =
    Number(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'residences'").get()?.n ?? 0) === 1;
  const hasHomeDisplaysTable =
    Number(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'home_displays'").get()?.n ?? 0) === 1;

  const activeResStmt = hasResidencesTable
    ? db.prepare("SELECT home_id FROM residences WHERE resident_id = ? AND status = 'active' LIMIT 1")
    : null;
  const homeBoxCountStmt = db.prepare(
    `SELECT count(*) AS n FROM items
     WHERE owner_id = ? AND state = 'space' AND quantity > 0
       AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id)`,
  );
  const findHomePlainStmt = hasHomeDisplaysTable
    ? db.prepare(
        `SELECT item_id FROM items
         WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'space' AND quantity > 0 AND item_id <> ?
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id)
           AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = items.item_id)
         LIMIT 1`,
      )
    : db.prepare(
        `SELECT item_id FROM items
         WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'space' AND quantity > 0 AND item_id <> ?
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = items.item_id)
         LIMIT 1`,
      );
  const findHeldPlainStmt = db.prepare(
    "SELECT item_id FROM items WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'held' AND item_id <> ? LIMIT 1",
  );
  const findLockerPlainStmt = db.prepare(
    `SELECT item_id FROM items
     WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'locker' AND quantity > 0 AND item_id <> ?
       AND NOT EXISTS (SELECT 1 FROM locker_deposits d WHERE d.item_id = items.item_id)
     LIMIT 1`,
  );
  const lockerUsageStmt = db.prepare(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(quantity), 0) AS qty
     FROM items
     WHERE owner_id = ? AND state = 'locker' AND quantity > 0
       AND NOT EXISTS (SELECT 1 FROM locker_deposits d WHERE d.item_id = items.item_id AND d.status = 'active')`,
  );
  const logItemEvent = db.prepare(
    'INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at) VALUES (NULL,?,?,?,NULL,?,?,NULL,?,?)',
  );
  const insertDeposit = db.prepare(
    `INSERT INTO locker_deposits(
       deposit_id, item_id, sender_id, recipient_id, voucher_hash, place_id, type, quantity, status, created_at, expires_at, resolved_at, claimed_by
     ) VALUES (?,?,?,?,NULL,?,?,?,'active',?,?,NULL,NULL)`,
  );

  const openConsignRows = db
    .prepare(
      `SELECT g.consignment_id, g.item_id, g.seller_id, g.place_id, g.item_type,
              i.quantity, i.instance, i.state, i.origin_ref,
              r.in_city
       FROM consignments g
       JOIN items i ON i.item_id = g.item_id
       JOIN residents r ON r.resident_id = g.seller_id
       WHERE g.status IN ('active', 'expired_pending_pickup')
       ORDER BY g.listed_at ASC, g.consignment_id ASC`,
    )
    .all();

  let returnedToHome = 0;
  let returnedToHeld = 0;
  let returnedToLocker = 0;
  let parkedAtStation = 0;
  const mergedShelfItemIds = [];
  let depSeq = 0;

  for (const row of openConsignRows) {
    const qty = Number(row.quantity ?? 0);
    if (qty > 0 && row.state === 'shelf') {
      const hasHome = Boolean(activeResStmt?.get(row.seller_id));
      const homeCount = hasHome ? Number(homeBoxCountStmt.get(row.seller_id)?.n ?? 0) : 999;
      if (hasHome && homeCount < 50) {
        const existing = Number(row.instance) === 0 && row.origin_ref === null
          ? findHomePlainStmt.get(row.seller_id, row.item_type, row.item_id)
          : undefined;
        if (existing) {
          db.prepare('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?').run(qty, refNow, existing.item_id);
          db.prepare("UPDATE items SET quantity = 0, state = 'disposed', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          mergedShelfItemIds.push(row.item_id);
          logItemEvent.run(row.seller_id, existing.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_home', refNow);
        } else {
          db.prepare("UPDATE items SET state = 'space', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          logItemEvent.run(row.seller_id, row.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_home', refNow);
        }
        returnedToHome++;
      } else if (Number(row.in_city) === 1) {
        const existing = Number(row.instance) === 0 && row.origin_ref === null
          ? findHeldPlainStmt.get(row.seller_id, row.item_type, row.item_id)
          : undefined;
        if (existing) {
          db.prepare('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?').run(qty, refNow, existing.item_id);
          db.prepare("UPDATE items SET quantity = 0, state = 'disposed', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          mergedShelfItemIds.push(row.item_id);
          logItemEvent.run(row.seller_id, existing.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_held', refNow);
        } else {
          db.prepare("UPDATE items SET state = 'held', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          logItemEvent.run(row.seller_id, row.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_held', refNow);
        }
        returnedToHeld++;
      } else {
        const usage = lockerUsageStmt.get(row.seller_id);
        const entries = Number(usage?.entries ?? 0);
        const totalQty = Number(usage?.qty ?? 0);
        const existing = Number(row.instance) === 0 && row.origin_ref === null
          ? findLockerPlainStmt.get(row.seller_id, row.item_type, row.item_id)
          : undefined;
        if (existing && totalQty + qty <= 200) {
          db.prepare('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?').run(qty, refNow, existing.item_id);
          db.prepare("UPDATE items SET quantity = 0, state = 'disposed', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          mergedShelfItemIds.push(row.item_id);
          logItemEvent.run(row.seller_id, existing.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_locker', refNow);
          returnedToLocker++;
        } else if (entries < 30 && totalQty + qty <= 200) {
          db.prepare("UPDATE items SET state = 'locker', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          logItemEvent.run(row.seller_id, row.item_id, row.item_type, qty, 'retrieved', 'consign_downgrade_locker', refNow);
          returnedToLocker++;
        } else {
          const stationId = stationForPlace(row.place_id);
          const depId = `dep_v33dg_${refNow}_${++depSeq}`;
          db.prepare("UPDATE items SET state = 'locker', shelf_place_id = NULL, shelf_price_yen = NULL, updated_at = ? WHERE item_id = ?").run(refNow, row.item_id);
          insertDeposit.run(depId, row.item_id, row.seller_id, row.seller_id, stationId, row.item_type, qty, refNow, stationHoldExpiresAt);
          logItemEvent.run(row.seller_id, row.item_id, row.item_type, qty, 'retrieved', `consign_downgrade_station:${stationId}`, refNow);
          parkedAtStation++;
        }
      }
    }
    db.prepare("UPDATE consignments SET status = 'cancelled', resolved_at = ? WHERE consignment_id = ?").run(refNow, row.consignment_id);
  }

  const cancelledOffers = Number(
    db
      .prepare("UPDATE trade_offers SET status = 'cancelled', cancel_reason = 'schema_downgrade', resolved_at = ? WHERE status = 'pending'")
      .run(refNow).changes ?? 0,
  );

  const interruptedCrafts = Number(
    db
      .prepare("UPDATE activities SET status = 'interrupted', finished_at = ? WHERE kind = 'craft' AND status = 'running'")
      .run(refNow).changes ?? 0,
  );

  const deletedJobs = Number(
    db
      .prepare(
        `DELETE FROM scheduled_jobs
         WHERE kind IN ('consign_expire', 'offer_expire')
            OR (kind = 'activity_finish' AND dedupe_key IN (SELECT 'act:' || activity_id FROM activities WHERE kind = 'craft'))`,
      )
      .run().changes ?? 0,
  );

  const evacPottery = Number(
    db
      .prepare("UPDATE residents SET place_id = 'hiyorizaka:station' WHERE place_id = 'hiyorizaka:pottery-quarter'")
      .run().changes ?? 0,
  );
  const evacGallery = Number(
    db
      .prepare("UPDATE residents SET place_id = 'ryokogai:station' WHERE place_id = 'ryokogai:ryokobou-gallery'")
      .run().changes ?? 0,
  );

  db.exec(`
    DROP TABLE IF EXISTS visit_ledger_links;
    DROP TABLE IF EXISTS trade_offers;
    DROP TABLE IF EXISTS consignments;
    DROP TABLE IF EXISTS commission_deliveries;
    DROP TABLE IF EXISTS commission_orders;
    PRAGMA user_version = 32;
  `);

  for (const deadId of mergedShelfItemIds) {
    db.prepare('DELETE FROM items WHERE item_id = ?').run(deadId);
  }

  return {
    ...gate,
    returned_to_home: returnedToHome,
    returned_to_held: returnedToHeld,
    returned_to_locker: returnedToLocker,
    parked_at_station: parkedAtStation,
    cancelled_trade_offers: cancelledOffers,
    interrupted_craft_activities: interruptedCrafts,
    deleted_jobs: deletedJobs,
    evacuated_residents: evacPottery + evacGallery,
    dropped_tables: [...V33_TABLES],
  };
}

const V32_RESIDENT_COLUMNS = [
  'owner_paused_at',
  'renamed_at',
  'lifecycle_status',
  'deletion_requested_at',
  'deletion_scheduled_at',
  'deleted_at',
  'name_release_at',
];

/** v32 -> v31 回退门禁：存在注销冷静期（pending_deletion）、待跑 deletion_finalize 作业、主人暂停或已注销冻结居民时拒绝降级。 */
function inspectV32ToV31Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 32) throw new Error(`降级期间 schema 版本改变：${version}`);
  const cols = new Set(db.prepare('PRAGMA table_info(residents)').all().map((c) => String(c.name)));
  for (const col of V32_RESIDENT_COLUMNS) {
    if (!cols.has(col)) throw new Error(`residents 缺少 v32 生命周期列 ${col}，拒绝降级。`);
  }
  const pendingDeletionCount = Number(
    db.prepare("SELECT count(*) AS n FROM residents WHERE lifecycle_status = 'pending_deletion'").get()?.n ?? 0,
  );
  if (pendingDeletionCount > 0) {
    throw new Error(
      `存在 ${pendingDeletionCount} 位处于注销冷静期（pending_deletion）的居民，请先撤销或待注销流程结束后再降级。`,
    );
  }
  const pendingDeletionJobs = Number(
    db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind = 'deletion_finalize' AND status = 'pending'").get()?.n ?? 0,
  );
  if (pendingDeletionJobs > 0) {
    throw new Error(`存在 ${pendingDeletionJobs} 条待执行的 deletion_finalize 定时作业，拒绝降级。`);
  }
  const deletedCount = Number(
    db.prepare("SELECT count(*) AS n FROM residents WHERE lifecycle_status = 'deleted'").get()?.n ?? 0,
  );
  if (deletedCount > 0) {
    throw new Error(
      `存在 ${deletedCount} 位已完成注销冻结（deleted）的居民，旧版 v31 无法维持冻结与名字保护期，拒绝降级。`,
    );
  }
  const ownerPausedCount = Number(
    db.prepare('SELECT count(*) AS n FROM residents WHERE owner_paused_at IS NOT NULL').get()?.n ?? 0,
  );
  if (ownerPausedCount > 0) {
    throw new Error(
      `存在 ${ownerPausedCount} 位处于主人暂停状态（owner_paused_at 非空）的居民，旧版 v31 无法执行暂停拦截，请先恢复后再降级。`,
    );
  }
  const residentsTotal = Number(db.prepare('SELECT count(*) AS n FROM residents').get()?.n ?? 0);
  const renamedResidentsCount = Number(
    db.prepare('SELECT count(*) AS n FROM residents WHERE renamed_at IS NOT NULL').get()?.n ?? 0,
  );
  return {
    residents_total: residentsTotal,
    renamed_residents_count: renamedResidentsCount,
    dropped_columns: [...V32_RESIDENT_COLUMNS],
  };
}

function executeV32ToV31Downgrade(db) {
  const gate = inspectV32ToV31Gates(db);
  db.exec(`
    DELETE FROM scheduled_jobs WHERE kind = 'deletion_finalize';
    DROP INDEX IF EXISTS residents_lifecycle_pending;
    ALTER TABLE residents DROP COLUMN name_release_at;
    ALTER TABLE residents DROP COLUMN deleted_at;
    ALTER TABLE residents DROP COLUMN deletion_scheduled_at;
    ALTER TABLE residents DROP COLUMN deletion_requested_at;
    ALTER TABLE residents DROP COLUMN lifecycle_status;
    ALTER TABLE residents DROP COLUMN renamed_at;
    ALTER TABLE residents DROP COLUMN owner_paused_at;
    PRAGMA user_version = 31;
  `);
  return gate;
}

/** v31 -> v30 回退：存在待投递信件或待跑 letter_deliver 作业时拒绝降级；保留五张历史表与 law_cases 供无损重升，清理残留 letter_deliver 作业。 */
function inspectV31ToV30Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 31) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('inbox_items', 'letters', 'social_settings', 'social_blocks', 'acquaintances')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 5) throw new Error('v31 收件箱与寄信表缺失，拒绝降级。');
  if (db.prepare("SELECT 1 FROM letters WHERE status = 'queued' LIMIT 1").get()) {
    throw new Error('存在待投递的队列信件，请关闭收件箱开关并等待既有信件整点送达后再降级。');
  }
  if (db.prepare("SELECT 1 FROM scheduled_jobs WHERE kind = 'letter_deliver' AND status = 'pending' LIMIT 1").get()) {
    throw new Error('存在未完成的 letter_deliver 定时作业，请等待投递完成后再降级。');
  }
  const inboxItemsTotal = Number(db.prepare('SELECT count(*) AS n FROM inbox_items').get()?.n ?? 0);
  const lettersTotal = Number(db.prepare('SELECT count(*) AS n FROM letters').get()?.n ?? 0);
  const acquaintancesTotal = Number(db.prepare('SELECT count(*) AS n FROM acquaintances').get()?.n ?? 0);
  const socialSettingsTotal = Number(db.prepare('SELECT count(*) AS n FROM social_settings').get()?.n ?? 0);
  const socialBlocksTotal = Number(db.prepare('SELECT count(*) AS n FROM social_blocks').get()?.n ?? 0);
  return {
    inbox_history_preserved: true,
    inbox_items_total: inboxItemsTotal,
    letters_total: lettersTotal,
    acquaintances_total: acquaintancesTotal,
    social_settings_total: socialSettingsTotal,
    social_blocks_total: socialBlocksTotal,
  };
}

function executeV31ToV30Downgrade(db) {
  const gate = inspectV31ToV30Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind = 'letter_deliver'; PRAGMA user_version = 30;");
  return gate;
}

/** v30 -> v29 回退：存在待开场/进行中沙龙或未结清沙龙押金时拒绝降级；历史表与记录原样保留供无损重升，清理残留沙龙作业。 */
function inspectV30ToV29Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 30) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('salons', 'salon_signups', 'booklet_bindings')").get()?.n ?? 0,
  );
  if (tables !== 3) throw new Error('v30 声明式 UGC 表缺失，拒绝降级。');
  if (db.prepare("SELECT 1 FROM salons WHERE status IN ('scheduled', 'running') OR deposit_status = 'held' LIMIT 1").get()) {
    throw new Error('存在未结清的公开沙龙或在押押金，请关闭 UGC 开关并等待既有沙龙结清后再降级。');
  }
  if (db.prepare("SELECT 1 FROM activities WHERE status = 'running' AND def_id LIKE 'salon:%' LIMIT 1").get()) {
    throw new Error('存在进行中的沙龙持久活动，请等待结束后再降级。');
  }
  const salonsTotal = Number(db.prepare('SELECT count(*) AS n FROM salons').get()?.n ?? 0);
  const bookletsTotal = Number(db.prepare('SELECT count(*) AS n FROM booklet_bindings').get()?.n ?? 0);
  return { ugc_history_preserved: true, salons_total: salonsTotal, booklet_bindings_total: bookletsTotal };
}

function executeV30ToV29Downgrade(db) {
  const gate = inspectV30ToV29Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind IN ('salon_start', 'salon_finish'); PRAGMA user_version = 29;");
  return gate;
}

/** v29 -> v28 回退：存在待选微事件时拒绝降级；历史表与状态原样保留供无损重升，清理残留 micro_expire 作业。 */
function inspectV29ToV28Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 29) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('resident_micro_events', 'resident_micro_state')").get()?.n ?? 0,
  );
  if (tables !== 2) throw new Error('v29 个人微事件表缺失，拒绝降级。');
  if (db.prepare("SELECT 1 FROM resident_micro_events WHERE status = 'pending' LIMIT 1").get()) {
    throw new Error('存在待选个人微事件，请关闭微事件开关并等待待选彩蛋结算后再降级。');
  }
  const total = Number(db.prepare('SELECT count(*) AS n FROM resident_micro_events').get()?.n ?? 0);
  return { micro_history_preserved: true, micro_events_total: total };
}

function executeV29ToV28Downgrade(db) {
  const gate = inspectV29ToV28Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind = 'micro_expire'; PRAGMA user_version = 28;");
  return gate;
}

/** v28 -> v27 只在活动和待付款项均结清后允许；已结历史全保留。 */
function inspectV28ToV27Gates(db) {
  if (Number(db.prepare('PRAGMA user_version').get().user_version) !== 28) throw new Error('区域活动降级只允许 v28 → v27');
  if (Number(db.prepare("SELECT COUNT(*) AS n FROM dynamic_event_instances WHERE status NOT IN ('ended','cancelled')").get().n) ||
      Number(db.prepare("SELECT COUNT(*) AS n FROM event_contributions WHERE status='joined'").get().n)) {
    throw new Error('关闭新活动并等待结算，或通过管理接口取消并确认退款后再降级');
  }
  return { region_history_preserved: true };
}

/** v27 -> v26 回退：旧引擎无法继续服务待用饮品托管与 7 天退款。仅无未领取待用饮品且 sys:treats 清零时可回退，历史表保留供重升。 */
function inspectV27ToV26Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 27) throw new Error(`降级期间 schema 版本改变：${version}`);
  const hasTable = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'suspended_treats'").get()?.n ?? 0,
  );
  if (hasTable !== 1) throw new Error('v27 待用饮品表（suspended_treats）缺失，拒绝降级。');
  if (
    db.prepare('SELECT 1 FROM suspended_treats WHERE claimed_at IS NULL AND refunded_at IS NULL LIMIT 1').get() ||
    db.prepare("SELECT 1 FROM accounts WHERE account_id = 'sys:treats' AND balance <> 0 LIMIT 1").get()
  ) {
    throw new Error('存在未领取待用饮品或 sys:treats 托管余额未清零，旧引擎无法服务，拒绝降级。');
  }
  return { treats_history_preserved: true };
}

function executeV27ToV26Downgrade(db) {
  const gate = inspectV27ToV26Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind = 'treat_expire'; PRAGMA user_version = 26;");
  return gate;
}

/** v26 -> v25 回退：旧引擎不认识贷款/悬赏作业且要求托管户清零，须先结清全部贷款与悬赏；历史表保留供重升。 */
function inspectV26ToV25Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 26) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('bank_loans', 'escrow_bounties')").get()?.n ?? 0,
  );
  if (tables !== 2) throw new Error('v26 周转贷/悬赏表缺失，拒绝降级。');
  if (
    db.prepare("SELECT 1 FROM bank_loans WHERE status IN ('open','overdue') LIMIT 1").get() ||
    db.prepare("SELECT 1 FROM escrow_bounties WHERE status IN ('open','claimed','delivered') LIMIT 1").get() ||
    db.prepare("SELECT 1 FROM accounts WHERE account_id = 'sys:escrow' AND balance <> 0 LIMIT 1").get()
  ) {
    throw new Error('存在未结清周转贷、未结清悬赏或托管余额，旧引擎无法继续服务，拒绝降级。');
  }
  return { finance_b2b_history_preserved: true };
}

function executeV26ToV25Downgrade(db) {
  const gate = inspectV26ToV25Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind IN ('bank_loan_due', 'escrow_bounty_expire'); PRAGMA user_version = 25;");
  return gate;
}

/** v25 -> v24 保留只增执法审计表与申诉记录不删除，仅移除 residents.violation_points 以便重升 v25 无损衔接。 */
function inspectV25ToV24Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 25) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('enforcement_log', 'law_appeals', 'law_auto_signals')").get()?.n ?? 0,
  );
  if (tables !== 3) {
    throw new Error('v25 执法审计表（enforcement_log / law_appeals / law_auto_signals）缺失，拒绝降级');
  }
  const logs = Number(db.prepare('SELECT count(*) AS n FROM enforcement_log').get()?.n ?? 0);
  const appeals = Number(db.prepare('SELECT count(*) AS n FROM law_appeals').get()?.n ?? 0);
  return { enforcement_logs_total: logs, law_appeals_total: appeals };
}

function executeV25ToV24Downgrade(db) {
  const gate = inspectV25ToV24Gates(db);
  db.exec('ALTER TABLE residents DROP COLUMN violation_points; PRAGMA user_version = 24;');
  return { enforcement_audit_preserved: true, ...gate };
}

/** v24 -> v23 议事回退：存在进行中或待否决提案时拒绝，已终结提案与选票历史保留供重升，并清理议事触发器、清空辅助活跃/状态表与议事作业。 */
function inspectV24ToV23Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 24) throw new Error(`降级期间 schema 版本改变：${version}`);
  if (db.prepare("SELECT 1 FROM civic_proposals WHERE status IN ('open','passed') LIMIT 1").get()) {
    throw new Error('存在进行中或待否决窗口内的议事提案，旧引擎无法开票或执行，拒绝降级。');
  }
  const rows = Number(db.prepare('SELECT count(*) AS n FROM civic_proposals').get()?.n ?? 0);
  return { civic_history_preserved: true, civic_proposals: rows };
}

function executeV24ToV23Downgrade(db) {
  const gate = inspectV24ToV23Gates(db);
  db.exec(`
    DROP TRIGGER IF EXISTS civic_resident_seen_ins;
    DROP TRIGGER IF EXISTS civic_resident_seen_upd_fwd;
    DROP TRIGGER IF EXISTS civic_resident_seen_upd_back;
    DELETE FROM civic_resident_seen;
    DELETE FROM civic_resident_status_log;
    DELETE FROM scheduled_jobs WHERE kind IN ('civic_tally','civic_execute');
    PRAGMA user_version = 23;
  `);
  return gate;
}

/** v22 -> v21 固定台词 NPC 回退，个人计数冻结保留供重升。 */
function inspectV22ToV21Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 22) throw new Error(`降级期间 schema 版本改变：${version}`);
  return { npc_slots: Number(db.prepare('SELECT count(*) AS n FROM npc_memory_slots').get()?.n ?? 0) };
}

function executeV22ToV21Downgrade(db) {
  const gate = inspectV22ToV21Gates(db);
  db.exec('PRAGMA user_version = 21');
  return { npc_slots_preserved: true, ...gate };
}
/** v21 -> v20 不回填已拆礼盒，保留衣橱原表与穿戴状态供重升。 */
function inspectV21ToV20Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 21) throw new Error(`降级期间 schema 版本改变：${version}`);
  const rows = Number(db.prepare('SELECT count(*) AS n FROM resident_wardrobe').get()?.n ?? 0);
  return { wardrobe_outfits: rows };
}

function executeV21ToV20Downgrade(db) {
  const gate = inspectV21ToV20Gates(db);
  db.exec('PRAGMA user_version = 20');
  return { wardrobe_preserved: true, ...gate };
}

/** 旧引擎不会执行处置规则，只有全部处置解除才可回退。审计表冻结保留。 */
function inspectV20ToV19Gates(db) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 20) throw new Error('当前不是 v20。');
  if (db.prepare("SELECT 1 FROM residents WHERE status <> 'active' LIMIT 1").get() ||
      db.prepare("SELECT 1 FROM content_moderation WHERE operation = 'hide' AND seq IN (SELECT MAX(seq) FROM content_moderation GROUP BY kind, target_id) LIMIT 1").get()) {
    throw new Error('仍有居民或内容处置，旧引擎无法执行这些限制。');
  }
  return { moderation_audit_preserved: true };
}

/**
 * v23 -> v22 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 23 且 v23 五张资金/迁移表完整存在；
 *  2) 拒绝尚未完成成对回迁的室友（migrated / frozen / rollback_frozen、缺少对应已生效回迁凭证的迁入记录、已回迁户残留余额/冻结）；
 *  3) 拒绝未清零家用差事隔离账户（visit-house:* 余额或冻结非零）、非终态 bridge_house_errand / city_personal 访问、
 *     未决个人/差事支付或退款订单与 city_personal 外卖，以及未结清的室友存款、贷款、悬赏托管与竞拍托管；
 *  4) 仅剩已完成回迁的历史记录时放行，统计当前资金绑定、迁移凭证、零花钱回执与历史回迁户数供运维确认。
 */
function inspectV23ToV22Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 23) throw new Error(`降级期间 schema 版本改变：${version}`);
  const hasTable = (name) =>
    Number(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name)?.n ?? 0) === 1;
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('funding_bindings', 'house_wallet_states', 'wallet_migration_vouchers', 'house_allowance_receipts', 'house_personal_tx_receipts')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 5) {
    throw new Error(
      'v23 钱包迁移资金表（funding_bindings / house_wallet_states / wallet_migration_vouchers / house_allowance_receipts / house_personal_tx_receipts）缺失，拒绝降级',
    );
  }

  const blockers = [];

  // 旧版 v22 无室友钱包迁移接口与资金模式，任何未完成成对回迁的室友都不得直接降库
  const unrolledHouseRows = db
    .prepare("SELECT actor_id, status FROM house_wallet_states WHERE status IN ('migrated', 'frozen', 'rollback_frozen') ORDER BY actor_id")
    .all();
  if (unrolledHouseRows.length > 0) {
    const list = unrolledHouseRows.map((r) => `${r.actor_id}(${r.status})`).join('、');
    blockers.push(
      `存在 ${unrolledHouseRows.length} 位尚未完成成对回迁的室友（${list}），旧版 v22 引擎无钱包迁移接口，请先完成结清义务、城市回迁并核对内核回补回执`,
    );
  }
  const unmatchedCredits = db
    .prepare(
      `SELECT c.voucher_id, c.actor_id
       FROM wallet_migration_vouchers c
       WHERE c.direction = 'credit'
         AND c.status = 'applied'
         AND NOT EXISTS (
           SELECT 1 FROM wallet_migration_vouchers rb
           WHERE rb.direction = 'rollback'
             AND rb.status = 'applied'
             AND rb.orig_voucher_id = c.voucher_id
         )
       ORDER BY c.created_at, c.voucher_id`,
    )
    .all();
  if (unmatchedCredits.length > 0) {
    const list = unmatchedCredits.map((r) => `${r.actor_id}:${r.voucher_id}`).join('、');
    blockers.push(
      `存在 ${unmatchedCredits.length} 笔已入账但缺少对应已生效回迁凭证的迁移记录（${list}），请先完成成对回迁并核对内核回补回执`,
    );
  }
  const residualRolledBack = db
    .prepare(
      `SELECT s.actor_id, a.balance, a.held
       FROM house_wallet_states s
       JOIN accounts a ON a.account_id = 'acct:' || s.resident_id
       WHERE s.status = 'rolled_back'
         AND (a.balance <> 0 OR a.held <> 0)
         AND NOT EXISTS (
           SELECT 1 FROM visits v
           JOIN funding_bindings fb ON fb.entity_kind = 'visit' AND fb.entity_id = v.visit_id
           WHERE v.resident_id = s.resident_id
             AND fb.funding_mode = 'bridge_legacy'
             AND v.state IN ('prepared', 'active', 'returning', 'settling', 'settled', 'reconcile')
         )
       ORDER BY s.actor_id`,
    )
    .all();
  if (residualRolledBack.length > 0) {
    const list = residualRolledBack.map((r) => `${r.actor_id}(balance=${r.balance},held=${r.held})`).join('、');
    blockers.push(`已回迁室友个人账户仍有未清零余额或冻结额（${list}），请核对回迁平账`);
  }

  const nonzeroIsolated = Number(
    db
      .prepare("SELECT count(*) AS n FROM accounts WHERE account_id LIKE 'visit-house:%' AND (balance <> 0 OR held <> 0)")
      .get()?.n ?? 0,
  );
  if (nonzeroIsolated > 0) {
    blockers.push(`存在 ${nonzeroIsolated} 个未清零的家用差事隔离账户（visit-house:*），请先结清访问与未决订单`);
  }
  const openHouseErrands = Number(
    db
      .prepare(
        `SELECT count(*) AS n
         FROM visits v
         JOIN funding_bindings fb ON fb.entity_kind = 'visit' AND fb.entity_id = v.visit_id
         WHERE fb.funding_mode = 'bridge_house_errand'
           AND v.state IN ('prepared', 'active', 'returning', 'settling', 'settled', 'reconcile')`,
      )
      .get()?.n ?? 0,
  );
  if (openHouseErrands > 0) {
    blockers.push(`存在 ${openHouseErrands} 个未终结的家用差事隔离访问（bridge_house_errand），请先完成交回与对账`);
  }
  const openCityPersonal = Number(
    db
      .prepare(
        `SELECT count(*) AS n
         FROM visits v
         JOIN funding_bindings fb ON fb.entity_kind = 'visit' AND fb.entity_id = v.visit_id
         WHERE fb.funding_mode = 'city_personal'
           AND v.state IN ('prepared', 'active', 'returning', 'settling', 'settled', 'reconcile')`,
      )
      .get()?.n ?? 0,
  );
  if (openCityPersonal > 0) {
    blockers.push(`存在 ${openCityPersonal} 个未终结的个人钱包访问（city_personal），请先完成返家交回与迟到退款结算`);
  }

  // 未决个人/家用差事支付与退款（pending 订单及 city_personal 外卖）：旧版 v22 无法按原资金模式结算或原路退款
  const pendingPersonalOrders = Number(
    db
      .prepare(
        `SELECT count(*) AS n
         FROM orders o
         JOIN funding_bindings fb ON fb.entity_kind = 'order' AND fb.entity_id = o.order_id
         WHERE o.status = 'pending'
           AND (
             fb.funding_mode = 'bridge_house_errand'
             OR (fb.funding_mode = 'city_personal' AND o.resident_id IN (SELECT resident_id FROM house_members))
           )`,
      )
      .get()?.n ?? 0,
  );
  if (pendingPersonalOrders > 0) {
    blockers.push(`存在 ${pendingPersonalOrders} 笔未决室友个人/家用差事订单（待支付或待退款），旧版 v22 无法按原资金模式结算`);
  }
  if (hasTable('takeout_orders')) {
    const pendingPersonalTakeouts = Number(
      db
        .prepare(
          `SELECT count(*) AS n
           FROM takeout_orders t
           JOIN funding_bindings fb ON fb.entity_kind = 'takeout_order' AND fb.entity_id = t.takeout_id
           WHERE t.status = 'pending' AND fb.funding_mode = 'city_personal'`,
        )
        .get()?.n ?? 0,
    );
    if (pendingPersonalTakeouts > 0) {
      blockers.push(`存在 ${pendingPersonalTakeouts} 笔未决个人资金模式外卖单（city_personal），旧版 v22 无法按个人账户结算或退款`);
    }
  }

  // 未结清的室友存贷与托管义务（外来居民金库存款由 v19 -> v18 门禁另行守护，此处仅拦截室友未清义务）
  if (hasTable('bank_deposits')) {
    const openHouseDeposits = Number(
      db
        .prepare(
          `SELECT count(*) AS n
           FROM bank_deposits bd
           JOIN house_members hm ON hm.resident_id = bd.resident_id
           WHERE bd.status NOT IN ('closed', 'withdrawn', 'matured')`,
        )
        .get()?.n ?? 0,
    );
    if (openHouseDeposits > 0) {
      blockers.push(`存在 ${openHouseDeposits} 笔未结清的室友金库存款，请先结清存款义务`);
    }
  }
  if (hasTable('bank_loans')) {
    const openHouseLoans = Number(
      db
        .prepare(
          `SELECT count(*) AS n
           FROM bank_loans bl
           JOIN house_members hm ON hm.resident_id = bl.resident_id
           WHERE bl.status IN ('open', 'overdue')`,
        )
        .get()?.n ?? 0,
    );
    if (openHouseLoans > 0) {
      blockers.push(`存在 ${openHouseLoans} 笔未还清的室友周转贷，请先结清贷款义务`);
    }
  }
  if (hasTable('escrow_bounties')) {
    const openHouseEscrows = Number(
      db
        .prepare(
          `SELECT count(*) AS n
           FROM escrow_bounties eb
           WHERE eb.status IN ('open', 'claimed', 'delivered')
             AND (
               eb.poster IN (SELECT resident_id FROM house_members)
               OR eb.claimer IN (SELECT resident_id FROM house_members)
             )`,
        )
        .get()?.n ?? 0,
    );
    if (openHouseEscrows > 0) {
      blockers.push(`存在 ${openHouseEscrows} 笔未结清的室友悬赏托管，请先结清托管义务`);
    }
  }
  if (hasTable('venue_auction_bids')) {
    const activeHouseBids = Number(
      db
        .prepare(
          `SELECT count(*) AS n
           FROM venue_auction_bids b
           JOIN house_members hm ON hm.resident_id = b.resident_id
           WHERE b.status = 'active'`,
        )
        .get()?.n ?? 0,
    );
    if (activeHouseBids > 0) {
      blockers.push(`存在 ${activeHouseBids} 笔未结算的室友密封竞拍托管出价，请先结算`);
    }
  }

  if (blockers.length > 0) {
    throw new Error(`拒绝 v23 -> v22 降级：${blockers.join('；')}`);
  }

  return {
    funding_bindings_total: Number(db.prepare('SELECT count(*) AS n FROM funding_bindings').get()?.n ?? 0),
    migrated_house_members: 0,
    rolled_back_house_members: Number(
      db.prepare("SELECT count(*) AS n FROM house_wallet_states WHERE status = 'rolled_back'").get()?.n ?? 0,
    ),
    migration_vouchers_total: Number(db.prepare('SELECT count(*) AS n FROM wallet_migration_vouchers').get()?.n ?? 0),
    allowance_receipts_total: Number(db.prepare('SELECT count(*) AS n FROM house_allowance_receipts').get()?.n ?? 0),
    personal_tx_receipts_total: Number(db.prepare('SELECT count(*) AS n FROM house_personal_tx_receipts').get()?.n ?? 0),
  };
}

/**
 * 执行 v23 -> v22 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - 降级绝不删除任何资金表与凭证表，仅回拨 PRAGMA user_version = 22；
 *  - 重升 v23 时全部资金绑定、迁移凭证、零花钱回执与账户账本无损衔接。
 */
function executeV23ToV22Downgrade(db) {
  const gate = inspectV23ToV22Gates(db);
  db.exec('PRAGMA user_version = 22');
  return { funding_tables_preserved: true, ...gate };
}

/**
 * v18 -> v17 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 18 且 law_cases 表存在；
 *  2) 统计当前案件总数与待处理数供运维确认。
 */

/** v19 回退：旧引擎无法继续服务存款。仅无未结存款、且金库和托管清零时可回退。 */
function inspectV19ToV18Gates(db) {
  if (Number(db.prepare('PRAGMA user_version').get()?.user_version) !== 19) throw new Error('当前不是 v19。');
  if (db.prepare("SELECT 1 FROM bank_deposits WHERE status='open' LIMIT 1").get() ||
      db.prepare("SELECT 1 FROM accounts WHERE account_id IN ('sys:bank_vault','sys:escrow') AND balance<>0").get()) {
    throw new Error('存在未结存款、金库或托管余额，旧引擎无法服务，拒绝降级。');
  }
  return { finance_history_preserved: true };
}
function executeV19ToV18Downgrade(db) {
  const gate = inspectV19ToV18Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind='bank_term_mature'; PRAGMA user_version=18;");
  return gate;
}

function inspectV18ToV17Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 18) throw new Error(`降级期间 schema 版本改变：${version}`);
  const hasTable = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'law_cases'").get()?.n ?? 0,
  );
  if (hasTable !== 1) {
    throw new Error('v18 律法举报表（law_cases）缺失，拒绝降级');
  }
  const total = Number(db.prepare('SELECT count(*) AS n FROM law_cases').get()?.n ?? 0);
  const open = Number(db.prepare("SELECT count(*) AS n FROM law_cases WHERE status = 'open'").get()?.n ?? 0);
  return {
    law_cases_total: total,
    open_law_cases: open,
  };
}

/**
 * 执行 v18 -> v17 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - v18 为纯增量证据快照表，降级保留 law_cases 表与全部快照不删除，仅回拨 PRAGMA user_version = 17；
 *  - v17 引擎忽略 law_cases，再次升级 v18 无损复用原表与历史证据。
 */
function executeV18ToV17Downgrade(db) {
  const gate = inspectV18ToV17Gates(db);
  db.exec('PRAGMA user_version = 17');
  return { law_cases_preserved: true, ...gate };
}

/**
 * v17 -> v16 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 17 且 official_notices 表存在；
 *  2) 统计当前公告与已吊销公告条数供运维确认。
 */
function inspectV17ToV16Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 17) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'official_notices'").get()?.n ?? 0,
  );
  if (tables !== 1) {
    throw new Error('v17 官方签名市政公告表（official_notices）缺失，拒绝降级');
  }
  const noticesTotal = Number(db.prepare('SELECT count(*) AS n FROM official_notices').get()?.n ?? 0);
  const noticesActive = Number(db.prepare('SELECT count(*) AS n FROM official_notices WHERE revoked_at IS NULL').get()?.n ?? 0);
  const noticesRevoked = Number(db.prepare('SELECT count(*) AS n FROM official_notices WHERE revoked_at IS NOT NULL').get()?.n ?? 0);
  return {
    official_notices_total: noticesTotal,
    official_notices_active: noticesActive,
    official_notices_revoked: noticesRevoked,
  };
}

/**
 * 执行 v17 -> v16 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - 删除 v17 新增表 official_notices 并回拨 PRAGMA user_version = 16；
 *  - 不触碰既有居民、账本、主人账号（v15）、编年史（v16）或 house_inbox，再次升级 v17 无损重建。
 */
function executeV17ToV16Downgrade(db) {
  const gate = inspectV17ToV16Gates(db);
  db.exec(`
    DROP TABLE IF EXISTS official_notices;
    PRAGMA user_version = 16;
  `);
  return gate;
}

function inspectV16ToV15Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 16) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('city_chronicle','chronicle_facts','chronicle_notes')",
  ).get();
  if (Number(tables?.n) !== 3) throw new Error('v16 编年史表缺失，拒绝降级');
  return { chronicle_preserved: true, chronicle_issues: Number(db.prepare('SELECT COUNT(*) AS n FROM city_chronicle').get()?.n) };
}

function executeV16ToV15Downgrade(db) {
  const preview = inspectV16ToV15Gates(db);
  db.exec("DELETE FROM scheduled_jobs WHERE kind IN ('chronicle_daily','chronicle_weekly'); PRAGMA user_version = 15;");
  return preview;
}

/**
 * v15 -> v14 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 15 且 v15 五张主人账号表完整存在；
 *  2) 统计当前账号、绑定 bot、邀请关系、奖励与账号会话行数供运维确认。
 */
function inspectV15ToV14Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 15) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_accounts', 'owner_account_bots', 'owner_referrals', 'owner_account_rewards', 'owner_account_sessions')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 5) {
    throw new Error(
      'v15 主人账号表（owner_accounts / owner_account_bots / owner_referrals / owner_account_rewards / owner_account_sessions）缺失，拒绝降级',
    );
  }
  const ownerAccountsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_accounts').get()?.n ?? 0);
  const ownerAccountBotsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_account_bots').get()?.n ?? 0);
  const ownerReferralsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_referrals').get()?.n ?? 0);
  const ownerAccountRewardsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_account_rewards').get()?.n ?? 0);
  const ownerAccountSessionsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_account_sessions').get()?.n ?? 0);
  const activeOwnerAccountSessions = Number(
    db.prepare('SELECT count(*) AS n FROM owner_account_sessions WHERE revoked_at IS NULL').get()?.n ?? 0,
  );
  return {
    owner_accounts_total: ownerAccountsTotal,
    owner_account_bots_total: ownerAccountBotsTotal,
    owner_referrals_total: ownerReferralsTotal,
    owner_account_rewards_total: ownerAccountRewardsTotal,
    owner_account_sessions_total: ownerAccountSessionsTotal,
    active_owner_account_sessions: activeOwnerAccountSessions,
  };
}

/**
 * 执行 v15 -> v14 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - 清理 rate_log 中 owner_key_reset:* 重置限流记录；
 *  - 按外键子表先于父表顺序删除 v15 五表并回拨 PRAGMA user_version = 14；
 *  - 不触碰 v14 主人页三表与既有居民、账本、物品或活动表，再次升级 v15 无损重建。
 */
function executeV15ToV14Downgrade(db) {
  const gate = inspectV15ToV14Gates(db);
  const removedResetLogs = Number(
    db.prepare("DELETE FROM rate_log WHERE subject LIKE 'owner_key_reset:%'").run().changes ?? 0,
  );
  db.exec(`
    DROP TABLE IF EXISTS owner_account_sessions;
    DROP TABLE IF EXISTS owner_account_rewards;
    DROP TABLE IF EXISTS owner_referrals;
    DROP TABLE IF EXISTS owner_account_bots;
    DROP TABLE IF EXISTS owner_accounts;
    PRAGMA user_version = 14;
  `);
  return {
    ...gate,
    removed_key_reset_rate_logs: removedResetLogs,
  };
}

/**
 * v14 -> v13 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 14 且 v14 三张主人页表（owner_sessions、owner_tokens、owner_action_log）完整存在；
 *  2) 统计当前会话、只读令牌与动作记录行数供运维确认。
 */
function inspectV14ToV13Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 14) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_sessions', 'owner_tokens', 'owner_action_log')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 3) {
    throw new Error('v14 主人页表（owner_sessions / owner_tokens / owner_action_log）缺失，拒绝降级');
  }
  const ownerSessionsTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_sessions').get()?.n ?? 0);
  const activeOwnerSessions = Number(db.prepare('SELECT count(*) AS n FROM owner_sessions WHERE revoked_at IS NULL').get()?.n ?? 0);
  const ownerTokensTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_tokens').get()?.n ?? 0);
  const activeOwnerTokens = Number(db.prepare('SELECT count(*) AS n FROM owner_tokens WHERE revoked_at IS NULL').get()?.n ?? 0);
  const ownerActionLogTotal = Number(db.prepare('SELECT count(*) AS n FROM owner_action_log').get()?.n ?? 0);
  return {
    owner_sessions_total: ownerSessionsTotal,
    active_owner_sessions: activeOwnerSessions,
    owner_tokens_total: ownerTokensTotal,
    active_owner_tokens: activeOwnerTokens,
    owner_action_log_total: ownerActionLogTotal,
  };
}

/**
 * 执行 v14 -> v13 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - 删除 v14 新增三表（owner_action_log、owner_tokens、owner_sessions）并回拨 PRAGMA user_version = 13；
 *  - 不触碰既有居民、账本、物品或活动表，再次升级 v14 无损重建。
 */
function executeV14ToV13Downgrade(db) {
  const gate = inspectV14ToV13Gates(db);
  db.exec(`
    DROP TABLE IF EXISTS owner_action_log;
    DROP TABLE IF EXISTS owner_tokens;
    DROP TABLE IF EXISTS owner_sessions;
    PRAGMA user_version = 13;
  `);
  return gate;
}

/**
 * v13 -> v12 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 13 且 v13 三张持久活动表（activities、activity_usage、place_visits）完整存在；
 *  2) 统计活动行数、进行中活动数与待跑 activity_finish 作业数供运维确认。
 */
function inspectV13ToV12Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 13) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('activities', 'activity_usage', 'place_visits')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 3) {
    throw new Error('v13 持久活动表（activities / activity_usage / place_visits）缺失，拒绝降级');
  }
  const activitiesTotal = Number(db.prepare('SELECT count(*) AS n FROM activities').get()?.n ?? 0);
  const runningActivities = Number(db.prepare("SELECT count(*) AS n FROM activities WHERE status = 'running'").get()?.n ?? 0);
  const completedActivities = Number(db.prepare("SELECT count(*) AS n FROM activities WHERE status = 'completed'").get()?.n ?? 0);
  const interruptedActivities = Number(db.prepare("SELECT count(*) AS n FROM activities WHERE status = 'interrupted'").get()?.n ?? 0);
  const activityUsageTotal = Number(db.prepare('SELECT count(*) AS n FROM activity_usage').get()?.n ?? 0);
  const placeVisitsTotal = Number(db.prepare('SELECT count(*) AS n FROM place_visits').get()?.n ?? 0);
  const pendingActivityJobs = Number(
    db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind = 'activity_finish' AND status = 'pending'").get()?.n ?? 0,
  );
  return {
    activities_total: activitiesTotal,
    running_activities: runningActivities,
    completed_activities: completedActivities,
    interrupted_activities: interruptedActivities,
    activity_usage_total: activityUsageTotal,
    place_visits_total: placeVisitsTotal,
    pending_activity_jobs: pendingActivityJobs,
  };
}

/**
 * 执行 v13 -> v12 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  - 清理 scheduled_jobs 中的 activity_finish 作业（防旧版 v12 引擎启动或对账报未知作业）；
 *  - 删除 v13 新增三表（activities、activity_usage、place_visits）并回拨 PRAGMA user_version = 12；
 *  - 既有账本分录与物品完整保留（复式记账零差额，再次升级 v13 无损衔接）。
 */
function executeV13ToV12Downgrade(db) {
  const gate = inspectV13ToV12Gates(db);
  const removedActivityJobs = Number(
    db.prepare("DELETE FROM scheduled_jobs WHERE kind = 'activity_finish'").run().changes ?? 0,
  );
  const remActivityJobs = Number(
    db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind = 'activity_finish'").get()?.n ?? 0,
  );
  if (remActivityJobs !== 0) {
    throw new Error(`清理 activity_finish 定时作业后仍有残留：${remActivityJobs}`);
  }
  db.exec(`
    DROP TABLE IF EXISTS activities;
    DROP TABLE IF EXISTS activity_usage;
    DROP TABLE IF EXISTS place_visits;
    PRAGMA user_version = 12;
  `);
  return {
    ...gate,
    removed_activity_jobs: removedActivityJobs,
  };
}

const ZERO_SETTLED_V12_ARCHIVE_KEY = 'owner_dates_v12_zero_settled_archive';
const ZERO_SETTLED_V12_LEDGER_KIND = 'owner_date_settle_zero_v12';
const ZERO_SETTLED_V12_REQUEST_OP = 'owner_reservation_zero_v12';

/**
 * v12 -> v11 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 12、reservation_orders 表与 reservations 的 v12 列存在；
 *  2) 核对所有已结算 at_table 邀约（含 ¥0 与非零）的 settled_total_yen、per_head_yen、total_yen 与 reservation_orders 实点合计一致；
 *  3) 核对所有 ¥0 已结算 at_table 邀约均具备完整且无非零分录的 owner_date_settle 零元账本凭证，且其 request_id 未在 owner_requests 被他用。
 */
function inspectV12ToV11Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 12) throw new Error(`降级期间 schema 版本改变：${version}`);
  const hasOrdersTbl = Number(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'reservation_orders'").get()?.n ?? 0,
  );
  if (hasOrdersTbl !== 1) {
    throw new Error('缺少 v12 表 reservation_orders，拒绝降级');
  }
  const cols = new Set(db.prepare('PRAGMA table_info(reservations)').all().map((c) => String(c.name)));
  for (const col of ['mode', 'menu_items_json', 'total_yen', 'per_head_yen']) {
    if (!cols.has(col)) {
      throw new Error(`reservations 缺少列 ${col}，拒绝降级`);
    }
  }

  const mismatchedSettled = Number(
    db
      .prepare(
        `SELECT count(*) AS n
         FROM reservations r
         WHERE r.mode = 'at_table' AND r.status = 'settled'
           AND (
             COALESCE(r.settled_total_yen, -1) <> r.total_yen
             OR r.per_head_yen <> CAST(ROUND(r.total_yen / 2.0) AS INTEGER)
             OR COALESCE((SELECT SUM(o.qty * o.unit_price_yen) FROM reservation_orders o WHERE o.reservation_id = r.reservation_id), 0) <> r.total_yen
           )`,
      )
      .get()?.n ?? 0,
  );
  if (mismatchedSettled > 0) {
    throw new Error(`数据不一致：存在 ${mismatchedSettled} 笔已结算到店点菜邀约的实点合计与结算金额不符，拒绝降级`);
  }

  const zeroSettledRows = db
    .prepare("SELECT reservation_id, request_id FROM reservations WHERE mode = 'at_table' AND status = 'settled' AND total_yen = 0")
    .all();
  for (const zr of zeroSettledRows) {
    const orderCnt = Number(
      db.prepare('SELECT count(*) AS n FROM reservation_orders WHERE reservation_id = ?').get(zr.reservation_id)?.n ?? 0,
    );
    const tx = db
      .prepare("SELECT transaction_id, kind FROM ledger_transactions WHERE cause_key = ? AND kind = 'owner_date_settle'")
      .get(`owner_date:${zr.reservation_id}:settle`);
    const absDelta = tx
      ? Number(db.prepare('SELECT COALESCE(SUM(ABS(delta)), 0) AS s FROM ledger_entries WHERE transaction_id = ?').get(tx.transaction_id)?.s ?? 0)
      : -1;
    if (orderCnt !== 0 || !tx || absDelta !== 0) {
      throw new Error(
        `数据不一致：¥0 已结算到店点菜邀约 ${zr.reservation_id} 缺少有效的零元账本凭证或存在异常分录，拒绝降级`,
      );
    }
    const existingReq = db.prepare('SELECT op FROM owner_requests WHERE request_id = ?').get(zr.request_id);
    if (existingReq && String(existingReq.op) !== ZERO_SETTLED_V12_REQUEST_OP) {
      throw new Error(
        `数据不一致：¥0 已结算到店点菜邀约 ${zr.reservation_id} 的 request_id 已在 owner_requests 被 ${existingReq.op} 占用，拒绝降级`,
      );
    }
  }

  const atTableTotal = Number(db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'at_table'").get()?.n ?? 0);
  const atTableUnfinished = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'at_table' AND status IN ('held', 'confirmed', 'kept')").get()?.n ?? 0,
  );
  const atTableSettled = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'at_table' AND status = 'settled'").get()?.n ?? 0,
  );
  const ordersTotal = Number(db.prepare('SELECT count(*) AS n FROM reservation_orders').get()?.n ?? 0);

  return {
    at_table_reservations_total: atTableTotal,
    at_table_reservations_unfinished: atTableUnfinished,
    at_table_reservations_settled: atTableSettled,
    at_table_reservations_zero_settled: zeroSettledRows.length,
    reservation_orders_total: ordersTotal,
  };
}

/**
 * 执行 v12 -> v11 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  1) 按现行作废流程作废所有未结算的 at_table 邀约（held/confirmed/kept -> cancelled, cancel_by='system', cancel_reason='disabled'），
 *     按本单解锁 accounts.held 已保留餐费、取消待跑定时作业、撤出包间主人、迁出包间居民至餐厅大厅、给室友追加 house_inbox owner_date_void；
 *  2) 读取 reservation_orders 明细后删除 reservation_orders，并重建 reservations_v11 恢复 v11 约束与全部索引
 *     （既有 course / menu 原样保留；含实点明细的 at_table 折写为 v11 兼容 menu 行；
 *     ¥0 已结算 at_table 不伪造非零金额，无损归档至 meta['owner_dates_v12_zero_settled_archive'] 并将零元账本凭证标为 kind='owner_date_settle_zero_v12'；
 *     零点菜非结算 at_table 折写为 course='at_table' 占位行）；
 *  3) 清理 meta['owner_dates_at_table_enabled'] 并回拨 PRAGMA user_version = 11。
 */
function executeV12ToV11Downgrade(db) {
  const gate = inspectV12ToV11Gates(db);
  const maxResvTs = Number(db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS m FROM reservations').get()?.m ?? 0);
  const refNow = Math.max(Date.now(), maxResvTs + 1);

  const unfinishedAtTables = db
    .prepare(
      `SELECT reservation_id, owner_id, resident_id, caller_resident_id, owner_date_id, place_id, room_place_id, status, owner_arrived_at
       FROM reservations
       WHERE mode = 'at_table' AND status IN ('held', 'confirmed', 'kept')
       ORDER BY created_at ASC, reservation_id ASC`,
    )
    .all();

  const cancelJobStmt = db.prepare(
    "UPDATE scheduled_jobs SET status = 'cancelled', processed_at = ? WHERE dedupe_key = ? AND status = 'pending'",
  );
  const isHouseStmt = db.prepare('SELECT 1 AS x FROM house_members WHERE resident_id = ?');
  const appendInboxStmt = db.prepare('INSERT INTO house_inbox(kind, payload, created_at) VALUES (?, ?, ?)');
  const orderSumStmt = db.prepare(
    'SELECT COALESCE(SUM(qty * unit_price_yen), 0) AS total FROM reservation_orders WHERE reservation_id = ?',
  );
  const unholdOwnerStmt = db.prepare(
    'UPDATE accounts SET held = MAX(0, held - ?), revision = revision + 1 WHERE account_id = ?',
  );

  let voidedAtTableReservations = 0;
  let releasedHeldYen = 0;
  let cancelledJobs = 0;
  let evictedOwners = 0;
  let evacuatedResidents = 0;
  let inboxVoidsWritten = 0;

  for (const row of unfinishedAtTables) {
    const upd = db
      .prepare(
        "UPDATE reservations SET status = 'cancelled', cancel_by = 'system', cancel_reason = 'disabled', updated_at = ? WHERE reservation_id = ? AND status IN ('held', 'confirmed', 'kept')",
      )
      .run(refNow, row.reservation_id);
    if (Number(upd.changes ?? 0) === 0) continue;
    voidedAtTableReservations += 1;

    // 按本单解锁未结算 at_table 已保留在 accounts.held 中的餐费，维持降级后 v11 钱包与对账一致
    const heldYen = Number(orderSumStmt.get(row.reservation_id)?.total ?? 0);
    if (heldYen > 0) {
      unholdOwnerStmt.run(heldYen, `acct:${row.owner_id}`);
      releasedHeldYen += heldYen;
    }

    for (const key of [
      `owner_resv_expire:${row.reservation_id}`,
      `owner_date_check:${row.reservation_id}`,
      `owner_date_settle:${row.reservation_id}`,
    ]) {
      cancelledJobs += Number(cancelJobStmt.run(refNow, key).changes ?? 0);
    }

    // 撤出仍在该包间内的主人（仅当无其他未结束场次占用同一包间时）
    const owner = db.prepare('SELECT in_city, place_id FROM residents WHERE resident_id = ?').get(row.owner_id);
    if (owner && owner.place_id === row.room_place_id) {
      const otherOwnerInRoom = db
        .prepare(
          "SELECT 1 AS x FROM reservations WHERE room_place_id = ? AND owner_id = ? AND reservation_id <> ? AND (status = 'kept' OR (status = 'confirmed' AND owner_arrived_at IS NOT NULL))",
        )
        .get(row.room_place_id, row.owner_id, row.reservation_id);
      if (!otherOwnerInRoom) {
        db.prepare(
          'UPDATE residents SET in_city = 0, place_id = NULL, trip_id = NULL, present_until = 0, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
        ).run(refNow, row.owner_id);
        evictedOwners += 1;
      }
    }

    // 仍在包间内的居民静默迁回餐厅大厅（绝不替居民发起回家）
    const res = db.prepare('SELECT place_id, trip_id FROM residents WHERE resident_id = ?').get(row.resident_id);
    if (res && res.place_id === row.room_place_id && res.trip_id === null) {
      const otherResInRoom = db
        .prepare(
          "SELECT 1 AS x FROM reservations WHERE room_place_id = ? AND resident_id = ? AND reservation_id <> ? AND (status = 'kept' OR (status = 'confirmed' AND resident_arrived_at IS NOT NULL))",
        )
        .get(row.room_place_id, row.resident_id, row.reservation_id);
      if (!otherResInRoom) {
        db.prepare('UPDATE residents SET place_id = ?, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?').run(
          row.place_id,
          refNow,
          row.resident_id,
        );
        evacuatedResidents += 1;
      }
    }

    if (isHouseStmt.get(row.resident_id)) {
      appendInboxStmt.run(
        'owner_date_void',
        JSON.stringify({
          reservation_id: row.reservation_id,
          owner_date_id: row.owner_date_id,
          resident_id: row.caller_resident_id,
          place_id: row.place_id,
          reason: 'disabled',
        }),
        refNow,
      );
      inboxVoidsWritten += 1;
    }
  }

  // 在删除 reservation_orders 前读出所有明细，供含实点记录的 at_table 折写为 v11 menu_items_json
  const dishLookup = loadRestaurantMenuLookup();
  const ordersByResv = new Map();
  for (const ord of db
    .prepare(
      'SELECT reservation_id, seq, ordered_by, item_id, qty, unit_price_yen, created_at FROM reservation_orders ORDER BY reservation_id ASC, seq ASC',
    )
    .all()) {
    const list = ordersByResv.get(ord.reservation_id) ?? [];
    list.push(ord);
    ordersByResv.set(ord.reservation_id, list);
  }
  const allResvRows = db.prepare('SELECT * FROM reservations ORDER BY created_at ASC, reservation_id ASC').all();

  // 先删引用 reservations 的子表 reservation_orders，再重建 reservations_v11
  db.exec(`
    DROP TABLE IF EXISTS reservation_orders;
    CREATE TABLE reservations_v11 (
      reservation_id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      place_id TEXT NOT NULL,
      room_number INTEGER NOT NULL CHECK (room_number >= 1),
      room_place_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'course' CHECK (mode IN ('course','menu')),
      course TEXT,
      course_price_yen INTEGER CHECK (course_price_yen IS NULL OR course_price_yen > 0),
      menu_items_json TEXT,
      total_yen INTEGER NOT NULL CHECK (total_yen > 0),
      per_head_yen INTEGER NOT NULL CHECK (per_head_yen > 0),
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      owner_id TEXT NOT NULL REFERENCES residents(resident_id),
      resident_id TEXT NOT NULL REFERENCES residents(resident_id),
      caller_resident_id TEXT NOT NULL,
      owner_date_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('held','confirmed','cancelled','kept','missed','settled')),
      hold_until INTEGER NOT NULL,
      cancel_by TEXT,
      cancel_reason TEXT,
      absent TEXT CHECK (absent IS NULL OR absent IN ('owner','resident','both')),
      owner_arrived_at INTEGER,
      resident_arrived_at INTEGER,
      kept_at INTEGER,
      settled_at INTEGER,
      settled_total_yen INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      CHECK (
        (mode = 'course' AND course IS NOT NULL AND course_price_yen IS NOT NULL AND menu_items_json IS NULL)
        OR
        (mode = 'menu' AND course IS NULL AND course_price_yen IS NULL AND menu_items_json IS NOT NULL)
      )
    ) STRICT;
  `);

  const insertV11 = db.prepare(`
    INSERT INTO reservations_v11(
      reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
      mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
      duration_minutes, start_at, end_at,
      owner_id, resident_id, caller_resident_id, owner_date_id,
      status, hold_until, cancel_by, cancel_reason, absent,
      owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);

  const retagZeroLedgerStmt = db.prepare(
    `UPDATE ledger_transactions SET kind = ? WHERE cause_key = ? AND kind = 'owner_date_settle'`,
  );
  // 在 owner_requests 写入旧版 v11 也会核对的请求占位，阻断未改动 v11 复用已归档的 request_id 写入新预约/补额/送礼
  const upsertZeroRequestPlaceholderStmt = db.prepare(
    `INSERT INTO owner_requests(request_id, op, payload_hash, response_json, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(request_id) DO UPDATE SET
       op = excluded.op,
       payload_hash = excluded.payload_hash,
       response_json = excluded.response_json
     WHERE owner_requests.op = excluded.op`,
  );
  const zeroSettledArchive = [];

  for (const row of allResvRows) {
    let nextMode = row.mode;
    let nextCourse = row.course;
    let nextCoursePrice = row.course_price_yen;
    let nextMenuJson = row.menu_items_json;
    let nextTotalYen = Number(row.total_yen);
    let nextPerHeadYen = Number(row.per_head_yen);

    if (row.mode === 'at_table') {
      const orders = ordersByResv.get(row.reservation_id) ?? [];
      if (row.status === 'settled' && orders.length === 0 && Number(row.total_yen) === 0) {
        // ¥0 已结算邀约不伪造非零金额：完整归档至 meta，保留原零元账本凭证（改标兼容 kind）、owner_requests 请求占位与 house_inbox 回执，重升 v12 时自动还原
        zeroSettledArchive.push({
          reservation_id: String(row.reservation_id),
          request_id: String(row.request_id),
          payload_hash: String(row.payload_hash),
          place_id: String(row.place_id),
          room_number: Number(row.room_number),
          room_place_id: String(row.room_place_id),
          mode: 'at_table',
          course: null,
          course_price_yen: null,
          menu_items_json: null,
          total_yen: 0,
          per_head_yen: 0,
          duration_minutes: Number(row.duration_minutes),
          start_at: Number(row.start_at),
          end_at: Number(row.end_at),
          owner_id: String(row.owner_id),
          resident_id: String(row.resident_id),
          caller_resident_id: String(row.caller_resident_id),
          owner_date_id: String(row.owner_date_id),
          status: 'settled',
          hold_until: Number(row.hold_until),
          cancel_by: row.cancel_by ?? null,
          cancel_reason: row.cancel_reason ?? null,
          absent: row.absent ?? null,
          owner_arrived_at: row.owner_arrived_at !== null && row.owner_arrived_at !== undefined ? Number(row.owner_arrived_at) : null,
          resident_arrived_at:
            row.resident_arrived_at !== null && row.resident_arrived_at !== undefined ? Number(row.resident_arrived_at) : null,
          kept_at: row.kept_at !== null && row.kept_at !== undefined ? Number(row.kept_at) : null,
          settled_at: row.settled_at !== null && row.settled_at !== undefined ? Number(row.settled_at) : null,
          settled_total_yen: 0,
          created_at: Number(row.created_at),
          updated_at: Number(row.updated_at),
        });
        retagZeroLedgerStmt.run(ZERO_SETTLED_V12_LEDGER_KIND, `owner_date:${row.reservation_id}:settle`);
        upsertZeroRequestPlaceholderStmt.run(
          String(row.request_id),
          ZERO_SETTLED_V12_REQUEST_OP,
          String(row.payload_hash),
          JSON.stringify({
            reservation_id: String(row.reservation_id),
            owner_date_id: String(row.owner_date_id),
            mode: 'at_table',
            status: 'settled',
            total_yen: 0,
            per_head_yen: 0,
            settled_total_yen: 0,
          }),
          Number(row.created_at),
        );
        continue;
      }
      if (orders.length > 0) {
        const menuItems = orders.map((o) => {
          const info = dishLookup.get(`${row.place_id}::${o.item_id}`) ?? { name: o.item_id, category: 'main' };
          const qty = Number(o.qty);
          const unitPrice = Number(o.unit_price_yen);
          return {
            id: o.item_id,
            name: info.name,
            category: info.category,
            qty,
            unit_price_yen: unitPrice,
            subtotal_yen: unitPrice * qty,
            label: `${info.name}×${qty}`,
          };
        });
        const orderSum = menuItems.reduce((s, it) => s + it.subtotal_yen, 0);
        nextMode = 'menu';
        nextCourse = null;
        nextCoursePrice = null;
        nextMenuJson = JSON.stringify(menuItems);
        nextTotalYen = orderSum;
        nextPerHeadYen = Math.round(orderSum / 2);
      } else {
        // 零点菜且未结算（已作废/取消/爽约）的 at_table 行折写为 v11 占位行，不触发任何扣款且满足 v11 对账约束
        nextMode = 'course';
        nextCourse = 'at_table';
        nextCoursePrice = 1;
        nextMenuJson = null;
        nextTotalYen = 2;
        nextPerHeadYen = 1;
      }
    }

    insertV11.run(
      row.reservation_id,
      row.request_id,
      row.payload_hash,
      row.place_id,
      row.room_number,
      row.room_place_id,
      nextMode,
      nextCourse,
      nextCoursePrice,
      nextMenuJson,
      nextTotalYen,
      nextPerHeadYen,
      row.duration_minutes,
      row.start_at,
      row.end_at,
      row.owner_id,
      row.resident_id,
      row.caller_resident_id,
      row.owner_date_id,
      row.status,
      row.hold_until,
      row.cancel_by,
      row.cancel_reason,
      row.absent,
      row.owner_arrived_at,
      row.resident_arrived_at,
      row.kept_at,
      row.settled_at,
      row.settled_total_yen,
      row.created_at,
      row.updated_at,
    );
  }

  db.exec(`
    DROP TABLE reservations;
    ALTER TABLE reservations_v11 RENAME TO reservations;
    CREATE INDEX IF NOT EXISTS reservations_place_time ON reservations(place_id, start_at, end_at);
    CREATE INDEX IF NOT EXISTS reservations_status_hold ON reservations(status, hold_until);
    CREATE INDEX IF NOT EXISTS reservations_owner_date ON reservations(owner_date_id);
    CREATE INDEX IF NOT EXISTS reservations_resident ON reservations(resident_id, status, start_at);
  `);

  if (zeroSettledArchive.length > 0) {
    const existingRow = db.prepare('SELECT value FROM meta WHERE key = ?').get(ZERO_SETTLED_V12_ARCHIVE_KEY);
    const mergedById = new Map();
    if (existingRow?.value) {
      try {
        const parsed = JSON.parse(String(existingRow.value));
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object' && item.reservation_id) {
              mergedById.set(String(item.reservation_id), item);
            }
          }
        }
      } catch {
        /* 忽略损坏旧归档，由本次降级快照覆盖 */
      }
    }
    for (const item of zeroSettledArchive) {
      mergedById.set(item.reservation_id, item);
    }
    const mergedList = [...mergedById.values()].sort(
      (a, b) => Number(a.created_at) - Number(b.created_at) || String(a.reservation_id).localeCompare(String(b.reservation_id)),
    );
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      ZERO_SETTLED_V12_ARCHIVE_KEY,
      JSON.stringify(mergedList),
    );
  }

  db.prepare("DELETE FROM meta WHERE key = 'owner_dates_at_table_enabled'").run();
  db.exec('PRAGMA user_version = 11');

  return {
    ...gate,
    voided_at_table_reservations: voidedAtTableReservations,
    released_held_yen: releasedHeldYen,
    archived_zero_settled_reservations: zeroSettledArchive.length,
    cancelled_jobs: cancelledJobs,
    evicted_owners: evictedOwners,
    evacuated_residents: evacuatedResidents,
    inbox_voids_written: inboxVoidsWritten,
  };
}

/**
 * v11 -> v10 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 11 且 reservations 表具备 v11 新增列（mode、menu_items_json、total_yen、per_head_yen）；
 *  2) 拒绝存在已结算且总价为奇数日元的点菜邀约（v10 对账按 course_price_yen * 2 核对，无法无损表达奇数日元）。
 */
function inspectV11ToV10Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 11) throw new Error(`降级期间 schema 版本改变：${version}`);
  const cols = new Set(db.prepare('PRAGMA table_info(reservations)').all().map((c) => String(c.name)));
  for (const col of ['mode', 'menu_items_json', 'total_yen', 'per_head_yen']) {
    if (!cols.has(col)) {
      throw new Error(`reservations 缺少 v11 列 ${col}，拒绝降级`);
    }
  }

  const oddSettled = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'menu' AND status = 'settled' AND (total_yen % 2) <> 0").get()?.n ?? 0,
  );
  if (oddSettled > 0) {
    throw new Error(
      `存在 ${oddSettled} 笔已结算且总价为奇数日元的点菜邀约（无法在 v10 表达为 course_price_yen * 2，v10 对账会报差额），拒绝降级到 v10`,
    );
  }

  const mismatchedSettled = Number(
    db
      .prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'menu' AND status = 'settled' AND COALESCE(settled_total_yen, -1) <> total_yen")
      .get()?.n ?? 0,
  );
  if (mismatchedSettled > 0) {
    throw new Error(`数据不一致：存在 ${mismatchedSettled} 笔已结算点菜邀约的 settled_total_yen 与 total_yen 不符，拒绝降级`);
  }

  const menuTotal = Number(db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'menu'").get()?.n ?? 0);
  const menuUnfinished = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'menu' AND status IN ('held', 'confirmed', 'kept')").get()?.n ?? 0,
  );
  const menuSettled = Number(
    db.prepare("SELECT count(*) AS n FROM reservations WHERE mode = 'menu' AND status = 'settled'").get()?.n ?? 0,
  );

  return {
    menu_reservations_total: menuTotal,
    menu_reservations_unfinished: menuUnfinished,
    menu_reservations_settled: menuSettled,
  };
}

/**
 * 执行 v11 -> v10 降级（须在 BEGIN IMMEDIATE 事务内调用）：
 *  1) 按现行作废流程作废所有未结算的 menu 邀约（held/confirmed/kept -> cancelled, cancel_by='system', cancel_reason='disabled'），
 *     取消待跑定时作业、撤出包间主人、迁出包间居民至餐厅大厅、给室友追加 house_inbox owner_date_void（邀约结账前未扣款，无需退款分录）；
 *  2) 重建 reservations_v10 恢复 v10 约束与索引（既有 course 原样保留；已结算 menu 折写 course='menu' 与 course_price_yen=total_yen/2）；
 *  3) 清理 meta['owner_dates_menu_enabled'] 并回拨 PRAGMA user_version = 10。
 */
function executeV11ToV10Downgrade(db) {
  const gate = inspectV11ToV10Gates(db);
  const maxResvTs = Number(db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS m FROM reservations').get()?.m ?? 0);
  const refNow = Math.max(Date.now(), maxResvTs + 1);

  const unfinishedMenus = db
    .prepare(
      `SELECT reservation_id, owner_id, resident_id, caller_resident_id, owner_date_id, place_id, room_place_id, status, owner_arrived_at
       FROM reservations
       WHERE mode = 'menu' AND status IN ('held', 'confirmed', 'kept')
       ORDER BY created_at ASC, reservation_id ASC`,
    )
    .all();

  const cancelJobStmt = db.prepare(
    "UPDATE scheduled_jobs SET status = 'cancelled', processed_at = ? WHERE dedupe_key = ? AND status = 'pending'",
  );
  const isHouseStmt = db.prepare('SELECT 1 AS x FROM house_members WHERE resident_id = ?');
  const appendInboxStmt = db.prepare('INSERT INTO house_inbox(kind, payload, created_at) VALUES (?, ?, ?)');

  let voidedMenuReservations = 0;
  let cancelledJobs = 0;
  let evictedOwners = 0;
  let evacuatedResidents = 0;
  let inboxVoidsWritten = 0;

  for (const row of unfinishedMenus) {
    const upd = db
      .prepare(
        "UPDATE reservations SET status = 'cancelled', cancel_by = 'system', cancel_reason = 'disabled', updated_at = ? WHERE reservation_id = ? AND status IN ('held', 'confirmed', 'kept')",
      )
      .run(refNow, row.reservation_id);
    if (Number(upd.changes ?? 0) === 0) continue;
    voidedMenuReservations += 1;

    for (const key of [
      `owner_resv_expire:${row.reservation_id}`,
      `owner_date_check:${row.reservation_id}`,
      `owner_date_settle:${row.reservation_id}`,
    ]) {
      cancelledJobs += Number(cancelJobStmt.run(refNow, key).changes ?? 0);
    }

    // 撤出仍在该包间内的主人（仅当无其他未结束场次占用同一包间时）
    const owner = db.prepare('SELECT in_city, place_id FROM residents WHERE resident_id = ?').get(row.owner_id);
    if (owner && owner.place_id === row.room_place_id) {
      const otherOwnerInRoom = db
        .prepare(
          "SELECT 1 AS x FROM reservations WHERE room_place_id = ? AND owner_id = ? AND reservation_id <> ? AND (status = 'kept' OR (status = 'confirmed' AND owner_arrived_at IS NOT NULL))",
        )
        .get(row.room_place_id, row.owner_id, row.reservation_id);
      if (!otherOwnerInRoom) {
        db.prepare(
          'UPDATE residents SET in_city = 0, place_id = NULL, trip_id = NULL, present_until = 0, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?',
        ).run(refNow, row.owner_id);
        evictedOwners += 1;
      }
    }

    // 仍在包间内的居民静默迁回餐厅大厅（绝不替居民发起回家）
    const res = db.prepare('SELECT place_id, trip_id FROM residents WHERE resident_id = ?').get(row.resident_id);
    if (res && res.place_id === row.room_place_id && res.trip_id === null) {
      const otherResInRoom = db
        .prepare(
          "SELECT 1 AS x FROM reservations WHERE room_place_id = ? AND resident_id = ? AND reservation_id <> ? AND (status = 'kept' OR (status = 'confirmed' AND resident_arrived_at IS NOT NULL))",
        )
        .get(row.room_place_id, row.resident_id, row.reservation_id);
      if (!otherResInRoom) {
        db.prepare('UPDATE residents SET place_id = ?, last_seen_at = ?, revision = revision + 1 WHERE resident_id = ?').run(
          row.place_id,
          refNow,
          row.resident_id,
        );
        evacuatedResidents += 1;
      }
    }

    if (isHouseStmt.get(row.resident_id)) {
      appendInboxStmt.run(
        'owner_date_void',
        JSON.stringify({
          reservation_id: row.reservation_id,
          owner_date_id: row.owner_date_id,
          resident_id: row.caller_resident_id,
          place_id: row.place_id,
          reason: 'disabled',
        }),
        refNow,
      );
      inboxVoidsWritten += 1;
    }
  }

  // 重建 v10 reservations 表并恢复原 CHECK 约束与全部索引
  db.exec(`
    CREATE TABLE reservations_v10 (
      reservation_id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      place_id TEXT NOT NULL,
      room_number INTEGER NOT NULL CHECK (room_number >= 1),
      room_place_id TEXT NOT NULL,
      course TEXT NOT NULL,
      course_price_yen INTEGER NOT NULL CHECK (course_price_yen > 0),
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      owner_id TEXT NOT NULL REFERENCES residents(resident_id),
      resident_id TEXT NOT NULL REFERENCES residents(resident_id),
      caller_resident_id TEXT NOT NULL,
      owner_date_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('held','confirmed','cancelled','kept','missed','settled')),
      hold_until INTEGER NOT NULL,
      cancel_by TEXT,
      cancel_reason TEXT,
      absent TEXT CHECK (absent IS NULL OR absent IN ('owner','resident','both')),
      owner_arrived_at INTEGER,
      resident_arrived_at INTEGER,
      kept_at INTEGER,
      settled_at INTEGER,
      settled_total_yen INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    INSERT INTO reservations_v10(
      reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
      course, course_price_yen, duration_minutes, start_at, end_at,
      owner_id, resident_id, caller_resident_id, owner_date_id,
      status, hold_until, cancel_by, cancel_reason, absent,
      owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
      created_at, updated_at
    )
    SELECT
      reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
      CASE WHEN mode = 'menu' THEN 'menu' ELSE course END,
      CASE
        WHEN mode = 'menu' AND status = 'settled' THEN total_yen / 2
        WHEN mode = 'menu' THEN per_head_yen
        ELSE course_price_yen
      END,
      duration_minutes, start_at, end_at,
      owner_id, resident_id, caller_resident_id, owner_date_id,
      status, hold_until, cancel_by, cancel_reason, absent,
      owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
      created_at, updated_at
    FROM reservations;
    DROP TABLE reservations;
    ALTER TABLE reservations_v10 RENAME TO reservations;
    CREATE INDEX IF NOT EXISTS reservations_place_time ON reservations(place_id, start_at, end_at);
    CREATE INDEX IF NOT EXISTS reservations_status_hold ON reservations(status, hold_until);
    CREATE INDEX IF NOT EXISTS reservations_owner_date ON reservations(owner_date_id);
    CREATE INDEX IF NOT EXISTS reservations_resident ON reservations(resident_id, status, start_at);
  `);

  db.prepare("DELETE FROM meta WHERE key = 'owner_dates_menu_enabled'").run();
  db.exec('PRAGMA user_version = 10');

  return {
    ...gate,
    voided_menu_reservations: voidedMenuReservations,
    cancelled_jobs: cancelledJobs,
    evicted_owners: evictedOwners,
    evacuated_residents: evacuatedResidents,
    inbox_voids_written: inboxVoidsWritten,
  };
}

/**
 * v10 -> v9 回退门禁（--dry-run 预检与 BEGIN IMMEDIATE 写锁内复检共用）：
 *  1) 校验 PRAGMA user_version === 10 且 v10 五张住宅表与 house_inbox 完整存在；
 *  2) 拒绝存在进行中的 go_home 行程，或以私有住处/住宅区街口为目的地的在途行程（停机前须等其到站）。
 */
function inspectV10ToV9Gates(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version !== 10) throw new Error(`降级期间 schema 版本改变：${version}`);
  const tables = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('residences', 'home_displays', 'door_notes', 'door_events', 'house_presence', 'house_inbox')",
      )
      .get()?.n ?? 0,
  );
  if (tables !== 6) throw new Error('v10 住宅表或 house_inbox 缺失，拒绝降级');

  const runningGoHome = Number(
    db.prepare("SELECT count(*) AS n FROM trips WHERE status = 'running' AND purpose = 'go_home'").get()?.n ?? 0,
  );
  if (runningGoHome > 0) {
    throw new Error(`存在 ${runningGoHome} 趟进行中的 go_home 行程，请先关闭住宅开关并等待在途行程到站后再降级`);
  }

  const hubListSql = RESIDENTIAL_HUB_PLACE_IDS.map(sqlString).join(',');
  const runningHousingDest = Number(
    db
      .prepare(
        `SELECT count(*) AS n FROM trips WHERE status = 'running' AND (to_place LIKE '%:home:%' OR to_place IN (${hubListSql}))`,
      )
      .get()?.n ?? 0,
  );
  if (runningHousingDest > 0) {
    throw new Error(`存在 ${runningHousingDest} 趟前往私有住处或住宅区街口的在途行程，请等待到站后再降级`);
  }

  const residencesTotal = Number(db.prepare('SELECT count(*) AS n FROM residences').get()?.n ?? 0);
  const residencesActive = Number(db.prepare("SELECT count(*) AS n FROM residences WHERE status = 'active'").get()?.n ?? 0);
  const residencesSealed = Number(db.prepare("SELECT count(*) AS n FROM residences WHERE status = 'sealed'").get()?.n ?? 0);
  const displaysTotal = Number(db.prepare('SELECT count(*) AS n FROM home_displays').get()?.n ?? 0);
  const spaceItemsToReturn = Number(
    db
      .prepare(
        `SELECT count(*) AS n FROM items i
         WHERE i.state = 'space' AND i.quantity > 0
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')`,
      )
      .get()?.n ?? 0,
  );
  const goHomeFinished = Number(
    db.prepare("SELECT count(*) AS n FROM trips WHERE purpose = 'go_home' AND status <> 'running'").get()?.n ?? 0,
  );

  return {
    residences_total: residencesTotal,
    residences_active: residencesActive,
    residences_sealed: residencesSealed,
    home_displays_total: displaysTotal,
    space_items_to_return: spaceItemsToReturn,
    go_home_trips_finished: goHomeFinished,
  };
}

/**
 * 执行 v10 -> v9 退物、疏散、trips 约束回退、残留核对与删表（须在 BEGIN IMMEDIATE 事务内调用）。
 */
function executeV10ToV9Downgrade(db, args) {
  const gate = inspectV10ToV9Gates(db);
  const maxItemTs = Number(db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS m FROM items').get()?.m ?? 0);
  const maxTripTs = Number(db.prepare('SELECT COALESCE(MAX(ends_at), 0) AS m FROM trips').get()?.m ?? 0);
  const refNow = Math.max(Date.now(), maxItemTs + 1, maxTripTs + 1);
  const stationHoldExpiresAt = refNow + 365 * 24 * 3600_000;

  // 1) 先清陈设位（归箱，底层 items 仍处于 space，随后一并退物）
  const clearedDisplays = Number(db.prepare('DELETE FROM home_displays').run().changes ?? 0);

  // 2) 退回全部非茶屋竞拍的 space 物品：在城退随身，不在城退个人储物柜，柜满留车站待领（不进 lost_found），全部写 item_events
  const spaceItems = db
    .prepare(
      `SELECT i.item_id, i.owner_id, i.type, i.quantity, i.instance, i.origin_ref, i.visit_id,
              r.in_city, r.place_id AS resident_place,
              res.home_id, res.sealed_home_id
       FROM items i
       JOIN residents r ON r.resident_id = i.owner_id
       LEFT JOIN residences res ON res.resident_id = i.owner_id
       WHERE i.state = 'space' AND i.quantity > 0
         AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')
       ORDER BY i.owner_id ASC, i.created_at ASC, i.item_id ASC`,
    )
    .all();

  const findHeldPlain = db.prepare(
    "SELECT item_id FROM items WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'held' LIMIT 1",
  );
  const findLockerPlain = db.prepare(
    `SELECT item_id FROM items
     WHERE owner_id = ? AND type = ? AND origin_ref IS NULL AND instance = 0 AND state = 'locker' AND quantity > 0
       AND NOT EXISTS (SELECT 1 FROM locker_deposits d WHERE d.item_id = items.item_id)
     LIMIT 1`,
  );
  const lockerUsageStmt = db.prepare(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(quantity), 0) AS qty
     FROM items
     WHERE owner_id = ? AND state = 'locker' AND quantity > 0
       AND NOT EXISTS (SELECT 1 FROM locker_deposits d WHERE d.item_id = items.item_id AND d.status = 'active')`,
  );
  const logItemEvent = db.prepare(
    'INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at) VALUES (?,?,?,?,?,?,?,NULL,?,?)',
  );
  const insertDeposit = db.prepare(
    `INSERT INTO locker_deposits(
       deposit_id, item_id, sender_id, recipient_id, voucher_hash, place_id, type, quantity, status, created_at, expires_at, resolved_at, claimed_by
     ) VALUES (?,?,?,?,NULL,?,?,?,'active',?,?,NULL,NULL)`,
  );

  let returnedToHeld = 0;
  let returnedToLocker = 0;
  let parkedAtStation = 0;
  let itemEventsLogged = 0;
  let depSeq = 0;

  for (const it of spaceItems) {
    const qty = Number(it.quantity);
    if (Number(it.in_city) === 1) {
      // 在城居民：退回随身（普通堆叠先尝试合并，防止触发 items_plain_stack 唯一约束冲突）
      if (Number(it.instance) === 0 && it.origin_ref === null) {
        const existingHeld = findHeldPlain.get(it.owner_id, it.type);
        if (existingHeld) {
          db.prepare('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?').run(qty, refNow, existingHeld.item_id);
          db.prepare("UPDATE items SET quantity = 0, state = 'disposed', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
          logItemEvent.run(it.visit_id ?? null, it.owner_id, existingHeld.item_id, it.type, null, qty, 'retrieved', 'housing_downgrade_v9', refNow);
        } else {
          db.prepare("UPDATE items SET state = 'held', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
          logItemEvent.run(it.visit_id ?? null, it.owner_id, it.item_id, it.type, null, qty, 'retrieved', 'housing_downgrade_v9', refNow);
        }
      } else {
        db.prepare("UPDATE items SET state = 'held', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
        logItemEvent.run(it.visit_id ?? null, it.owner_id, it.item_id, it.type, it.origin_ref ?? null, qty, 'retrieved', 'housing_downgrade_v9', refNow);
      }
      returnedToHeld += 1;
      itemEventsLogged += 1;
      continue;
    }

    // 不在城居民：优先退个人储物柜，柜满留对应片区车站待领（locker_deposits），绝不进 lost_found
    const usage = lockerUsageStmt.get(it.owner_id);
    const curEntries = Number(usage?.entries ?? 0);
    const curQty = Number(usage?.qty ?? 0);
    const existingLocker =
      Number(it.instance) === 0 && it.origin_ref === null ? findLockerPlain.get(it.owner_id, it.type) : undefined;
    const neededEntries = existingLocker ? 0 : 1;

    if (curEntries + neededEntries <= args.maxLockerEntries && curQty + qty <= args.maxLockerQty) {
      if (existingLocker) {
        db.prepare('UPDATE items SET quantity = quantity + ?, updated_at = ? WHERE item_id = ?').run(qty, refNow, existingLocker.item_id);
        db.prepare("UPDATE items SET quantity = 0, state = 'disposed', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
        logItemEvent.run(it.visit_id ?? null, it.owner_id, existingLocker.item_id, it.type, null, qty, 'stored', 'housing_downgrade_v9', refNow);
      } else {
        db.prepare("UPDATE items SET state = 'locker', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
        logItemEvent.run(it.visit_id ?? null, it.owner_id, it.item_id, it.type, it.origin_ref ?? null, qty, 'stored', 'housing_downgrade_v9', refNow);
      }
      returnedToLocker += 1;
      itemEventsLogged += 1;
    } else {
      const stationPlace = stationForPlace(it.home_id || it.sealed_home_id || it.resident_place);
      db.prepare("UPDATE items SET state = 'locker', updated_at = ? WHERE item_id = ?").run(refNow, it.item_id);
      const depHash = createHash('sha256')
        .update(`${it.item_id}:${refNow}:${++depSeq}`)
        .digest('hex')
        .slice(0, 12);
      const depositId = `dep_v9_${depHash}`;
      insertDeposit.run(depositId, it.item_id, it.owner_id, it.owner_id, stationPlace, it.type, qty, refNow, stationHoldExpiresAt);
      logItemEvent.run(it.visit_id ?? null, it.owner_id, it.item_id, it.type, it.origin_ref ?? null, qty, 'stored', stationPlace, refNow);
      parkedAtStation += 1;
      itemEventsLogged += 1;
    }
  }

  // 3) 疏散停留在私有住处或住宅区街口的居民至对应片区车站
  const hubListSql = RESIDENTIAL_HUB_PLACE_IDS.map(sqlString).join(',');
  const strandedResidents = db
    .prepare(
      `SELECT resident_id, place_id FROM residents WHERE place_id LIKE '%:home:%' OR place_id IN (${hubListSql})`,
    )
    .all();
  for (const r of strandedResidents) {
    const destStation = stationForPlace(r.place_id);
    db.prepare('UPDATE residents SET place_id = ?, revision = revision + 1 WHERE resident_id = ?').run(destStation, r.resident_id);
  }

  // 4) 清理 home_seal_check 定时作业，避免 v9 引擎启动对账报未知作业
  const cancelledSealJobs = Number(db.prepare("DELETE FROM scheduled_jobs WHERE kind = 'home_seal_check'").run().changes ?? 0);

  // 5) 历史已完成 go_home 行程折回 travel 并还原 trips 表的 v9 purpose CHECK
  db.exec(`
    CREATE TABLE trips_v9 (
      trip_id TEXT PRIMARY KEY,
      resident_id TEXT NOT NULL REFERENCES residents(resident_id),
      visit_id TEXT,
      purpose TEXT NOT NULL CHECK (purpose IN ('travel','return')),
      from_place TEXT NOT NULL,
      to_place TEXT NOT NULL,
      legs_json TEXT NOT NULL,
      leg_index INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('running','arrived','stopped','cancelled','diverted')),
      stop_reason TEXT,
      started_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      finished_at INTEGER,
      rule_version TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'simulated'
    ) STRICT;
    INSERT INTO trips_v9
      SELECT trip_id, resident_id, visit_id,
             CASE WHEN purpose = 'go_home' THEN 'travel' ELSE purpose END,
             from_place, to_place, legs_json, leg_index, status, stop_reason,
             started_at, ends_at, finished_at, rule_version, source
      FROM trips;
    DROP TABLE trips;
    ALTER TABLE trips_v9 RENAME TO trips;
    CREATE UNIQUE INDEX trips_one_running ON trips(resident_id) WHERE status = 'running';
  `);

  // 6) 删表前强制核对零残留（陈设、住处 space 物品、滞留居民、待跑封存作业、go_home 行程）
  const remDisplays = Number(db.prepare('SELECT count(*) AS n FROM home_displays').get()?.n ?? 0);
  const remSpaceItems = Number(
    db
      .prepare(
        `SELECT count(*) AS n FROM items i
         WHERE i.state = 'space' AND i.quantity > 0
           AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')`,
      )
      .get()?.n ?? 0,
  );
  const remResidents = Number(
    db
      .prepare(`SELECT count(*) AS n FROM residents WHERE place_id LIKE '%:home:%' OR place_id IN (${hubListSql})`)
      .get()?.n ?? 0,
  );
  const remSealJobs = Number(
    db.prepare("SELECT count(*) AS n FROM scheduled_jobs WHERE kind = 'home_seal_check' AND status = 'pending'").get()?.n ?? 0,
  );
  const remGoHome = Number(db.prepare("SELECT count(*) AS n FROM trips WHERE purpose = 'go_home'").get()?.n ?? 0);
  if (remDisplays !== 0 || remSpaceItems !== 0 || remResidents !== 0 || remSealJobs !== 0 || remGoHome !== 0) {
    throw new Error(
      `退物后残留校验失败：displays=${remDisplays}, space_items=${remSpaceItems}, stranded_residents=${remResidents}, seal_jobs=${remSealJobs}, go_home=${remGoHome}`,
    );
  }

  // 7) 清理住宅相关 meta 键、删除 v10 新增五表（house_inbox 为 v8 既有表，严禁删除）并回拨版本号至 9
  db.prepare("DELETE FROM meta WHERE key LIKE 'housing:%'").run();
  db.exec(`
    DROP TABLE IF EXISTS home_displays;
    DROP TABLE IF EXISTS door_notes;
    DROP TABLE IF EXISTS door_events;
    DROP TABLE IF EXISTS house_presence;
    DROP TABLE IF EXISTS residences;
    PRAGMA user_version = 9;
  `);

  return {
    ...gate,
    cleared_displays: clearedDisplays,
    returned_to_held: returnedToHeld,
    returned_to_locker: returnedToLocker,
    parked_at_station: parkedAtStation,
    item_events_logged: itemEventsLogged,
    evacuated_residents: strandedResidents.length,
    cancelled_seal_jobs: cancelledSealJobs,
    house_inbox_preserved: true,
  };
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
    const preview =
      args.to === 35
        ? inspectV36ToV35Gates(db)
        : args.to === 34
        ? inspectV35ToV34Gates(db)
        : args.to === 33
        ? inspectV34ToV33Gates(db)
        : args.to === 32
          ? inspectV33ToV32Gates(db)
        : args.to === 31
          ? inspectV32ToV31Gates(db)
        : args.to === 30
          ? inspectV31ToV30Gates(db)
        : args.to === 29
          ? inspectV30ToV29Gates(db)
        : args.to === 28
          ? inspectV29ToV28Gates(db)
        : args.to === 27
          ? inspectV28ToV27Gates(db)
          : args.to === 26
            ? inspectV27ToV26Gates(db)
        : args.to === 25
          ? inspectV26ToV25Gates(db)
          : args.to === 24
            ? inspectV25ToV24Gates(db)
            : args.to === 23
              ? inspectV24ToV23Gates(db)
              : args.to === 22
                ? inspectV23ToV22Gates(db)
                : args.to === 21
                  ? inspectV22ToV21Gates(db)
                  : args.to === 20
                    ? inspectV21ToV20Gates(db)
                    : args.to === 19
                      ? inspectV20ToV19Gates(db)
                      : args.to === 18
                        ? inspectV19ToV18Gates(db)
                        : args.to === 17
        ? inspectV18ToV17Gates(db)
        : args.to === 16
          ? inspectV17ToV16Gates(db)
        : args.to === 15
          ? inspectV16ToV15Gates(db)
          : args.to === 14
            ? inspectV15ToV14Gates(db)
            : args.to === 13
              ? inspectV14ToV13Gates(db)
              : args.to === 12
                ? inspectV13ToV12Gates(db)
                : args.to === 11
                  ? inspectV12ToV11Gates(db)
                  : args.to === 10
                    ? inspectV11ToV10Gates(db)
                    : args.to === 9
                      ? inspectV10ToV9Gates(db)
                      : args.to === 8
                        ? inspectV9ToV8Gates(db)
                        : args.to === 7
                          ? inspectV8ToV7Gates(db, args)
                          : null;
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
      if (args.to === 35) {
        extraOut = inspectV36ToV35Gates(db);
        db.exec('DROP TABLE resident_onboarding; DROP TABLE resident_phones; PRAGMA user_version = 35');
      } else if (args.to === 34) {
        extraOut = inspectV35ToV34Gates(db);
        db.exec('PRAGMA user_version = 34');
      } else if (args.to === 33) {
        extraOut = executeV34ToV33Downgrade(db);
      } else if (args.to === 32) {
        extraOut = executeV33ToV32Downgrade(db);
      } else if (args.to === 31) {
        extraOut = executeV32ToV31Downgrade(db);
      } else if (args.to === 30) {
        extraOut = executeV31ToV30Downgrade(db);
      } else if (args.to === 29) {
        extraOut = executeV30ToV29Downgrade(db);
      } else if (args.to === 28) {
        extraOut = executeV29ToV28Downgrade(db);
      } else if (args.to === 27) {
        extraOut = inspectV28ToV27Gates(db);
        db.exec("UPDATE scheduled_jobs SET status='cancelled' WHERE kind IN ('dyn_tick','dyn_phase') AND status='pending'");
        db.exec('PRAGMA user_version = 27');
      } else if (args.to === 26) {
        extraOut = executeV27ToV26Downgrade(db);
      } else if (args.to === 25) {
        extraOut = executeV26ToV25Downgrade(db);
      } else if (args.to === 24) {
        extraOut = executeV25ToV24Downgrade(db);
      } else if (args.to === 23) {
        extraOut = executeV24ToV23Downgrade(db);
      } else if (args.to === 22) {
        extraOut = executeV23ToV22Downgrade(db);
      } else if (args.to === 21) {
        extraOut = executeV22ToV21Downgrade(db);
      } else if (args.to === 20) {
        extraOut = executeV21ToV20Downgrade(db);
      } else if (args.to === 19) {
        extraOut = inspectV20ToV19Gates(db);
        db.exec("ALTER TABLE residents DROP COLUMN muted_until; ALTER TABLE residents DROP COLUMN status; PRAGMA user_version = 19;");
      } else if (args.to === 18) {
        extraOut = executeV19ToV18Downgrade(db);
      } else if (args.to === 17) {
        extraOut = executeV18ToV17Downgrade(db);
      } else if (args.to === 16) {
        extraOut = executeV17ToV16Downgrade(db);
      } else if (args.to === 15) {
        extraOut = executeV16ToV15Downgrade(db);
      } else if (args.to === 14) {
        extraOut = executeV15ToV14Downgrade(db);
      } else if (args.to === 13) {
        extraOut = executeV14ToV13Downgrade(db);
      } else if (args.to === 12) {
        extraOut = executeV13ToV12Downgrade(db);
      } else if (args.to === 11) {
        extraOut = executeV12ToV11Downgrade(db);
      } else if (args.to === 10) {
        extraOut = executeV11ToV10Downgrade(db);
      } else if (args.to === 9) {
        extraOut = executeV10ToV9Downgrade(db, args);
      } else if (args.to === 8) {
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
