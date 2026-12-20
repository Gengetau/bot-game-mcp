/**
 * 晴空都城市世界的数据库 schema。
 *
 * 使用通用 SQLite 数据库外壳（core/sqlite.ts 的 SqliteDb：单写入进程、WAL、写事务、迁移前备份），
 * 独立的数据库文件和独立的迁移，居民、账户、物品完全独立。
 *
 * 钱只通过 ledger.ts 的 ledger() 变动（每笔分录平衡、原因键唯一），物品只通过 ledger.ts 的物品函数变动。
 * 桥接回执（bridge_receipts）和桥接 outbox（bridge_outbox）永久保存，不清理。
 */
import { SqliteDb, type SchemaSpec } from '../core/sqlite.js';

const MIGRATIONS: readonly string[] = [
  // ───── v1 ─────
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

  -- 主体：外部 bot 是 provider 'qq' / 'open'；小屋六位是 provider 'ai-house'、subject 为 actor_id
  CREATE TABLE principals (
    principal_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('human','agent')),
    display_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (provider, subject)
  ) STRICT;

  CREATE TABLE residents (
    resident_id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL UNIQUE REFERENCES principals(principal_id),
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    -- external：外部 bot（自己进城）；house：小屋的室友（只能经外出访问进城）
    origin TEXT NOT NULL CHECK (origin IN ('external','house')),
    -- 在某个地点时非空；在路上（trip_id 非空）或还没进过城时为空
    place_id TEXT,
    trip_id TEXT,
    -- 此刻是否在城里（在场）。外部 bot 由在场租约维持；室友由访问状态决定
    in_city INTEGER NOT NULL DEFAULT 0 CHECK (in_city IN (0,1)),
    present_until INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX residents_place ON residents(place_id) WHERE place_id IS NOT NULL;

  -- 身份映射：actor_id ↔ resident_id（规格 2.1）。一旦建立不改
  CREATE TABLE house_members (
    actor_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL UNIQUE REFERENCES residents(resident_id),
    -- 见过的最大 domain_epoch：比它旧的代次一律拒绝
    last_epoch INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE accounts (
    account_id TEXT PRIMARY KEY,
    resident_id TEXT UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('resident','system')),
    -- 整数空币
    balance INTEGER NOT NULL,
    -- 被结果未知的交易锁住的钱（不能花，也带不回家）
    held INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
    revision INTEGER NOT NULL DEFAULT 0,
    CHECK (kind = 'system' OR (balance >= 0 AND held <= balance))
  ) STRICT;

  CREATE TABLE ledger_transactions (
    transaction_id INTEGER PRIMARY KEY AUTOINCREMENT,
    cause_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    -- 给人看的说法（「电车」「咖啡」），结算清单的花销汇总按它归并
    label TEXT NOT NULL,
    visit_id TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX ledger_tx_visit ON ledger_transactions(visit_id) WHERE visit_id IS NOT NULL;
  CREATE TABLE ledger_entries (
    entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER NOT NULL REFERENCES ledger_transactions(transaction_id),
    account_id TEXT NOT NULL REFERENCES accounts(account_id),
    delta INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX ledger_entries_account ON ledger_entries(account_id, entry_id);
  CREATE INDEX ledger_entries_tx ON ledger_entries(transaction_id);

  CREATE TABLE items (
    item_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES residents(resident_id),
    type TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 0),
    -- 从小屋带出来的物品：内核资源 ID。城里得到的为空
    origin_ref TEXT,
    origin_json TEXT,
    -- 哪一次访问带来 / 得到的（外部 bot 的物品为空）
    visit_id TEXT,
    -- held：在身上可用；returned：已随结算回家；locker：留在寄存包裹，不可用
    state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','returned','locker')),
    created_at INTEGER NOT NULL
  ) STRICT;
  -- 城里得到的同类物品在身上只有一堆；带出来的物品每件资源一行，不和别的合并
  CREATE UNIQUE INDEX items_plain_stack ON items(owner_id, type) WHERE origin_ref IS NULL AND state = 'held';
  CREATE INDEX items_owner ON items(owner_id, state);
  CREATE INDEX items_visit ON items(visit_id) WHERE visit_id IS NOT NULL;

  -- 物品的去向流水（结算清单从这里和 items 的余量算出来）
  CREATE TABLE item_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    visit_id TEXT,
    resident_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    type TEXT NOT NULL,
    origin_ref TEXT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    fate TEXT NOT NULL CHECK (fate IN ('acquired','received','consumed','given','sold')),
    effect_id TEXT,
    counterparty TEXT,
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX item_events_visit ON item_events(visit_id, event_id) WHERE visit_id IS NOT NULL;

  -- 买东西的订单。正常情况下建单和完成在同一个事务里；pending 是结果未知的交易（钱锁着，等对账）
  CREATE TABLE orders (
    order_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL,
    visit_id TEXT,
    place_id TEXT NOT NULL,
    sku TEXT NOT NULL,
    type TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    yen INTEGER NOT NULL CHECK (yen >= 0),
    status TEXT NOT NULL CHECK (status IN ('pending','completed','failed')),
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
  ) STRICT;
  CREATE INDEX orders_pending ON orders(status, resident_id) WHERE status = 'pending';
  CREATE INDEX orders_visit ON orders(visit_id) WHERE visit_id IS NOT NULL;

  CREATE TABLE trips (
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
  CREATE UNIQUE INDEX trips_one_running ON trips(resident_id) WHERE status = 'running';

  -- 外出访问（规格 3.3）。settlement_json 一旦写入不再改
  CREATE TABLE visits (
    visit_id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    state TEXT NOT NULL CHECK (state IN ('prepared','active','returning','settling','settled','closed','reconcile','aborted')),
    protocol TEXT NOT NULL,
    vocab_version TEXT,
    city_catalog_version TEXT NOT NULL,
    mappings_version INTEGER NOT NULL,
    carry_yen INTEGER NOT NULL CHECK (carry_yen >= 0),
    carry_items_json TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    source_hold_ref TEXT,
    transfer_id TEXT UNIQUE,
    domain_epoch INTEGER,
    return_by_ms INTEGER NOT NULL,
    return_reason TEXT,
    settlement_id TEXT UNIQUE,
    settlement_json TEXT,
    purse_final_yen INTEGER,
    -- 还没折成 body_effect 的累计步行分钟
    walk_minutes INTEGER NOT NULL DEFAULT 0,
    -- effect_id / 进度记录的序号
    record_seq INTEGER NOT NULL DEFAULT 0,
    -- 有一条「听到有人说话」的 decision_wake 还没被她的下一个动作消化
    wake_chat_pending INTEGER NOT NULL DEFAULT 0,
    prepared_at INTEGER NOT NULL,
    committed_at INTEGER,
    returning_at INTEGER,
    settled_at INTEGER,
    released_at INTEGER,
    aborted_at INTEGER
  ) STRICT;
  -- 一位室友同一时刻最多一次没结束的访问
  CREATE UNIQUE INDEX visits_open_actor ON visits(actor_id) WHERE state IN ('prepared','active','returning','settling','settled');
  CREATE INDEX visits_state ON visits(state);

  CREATE TABLE visit_encounters (
    visit_id TEXT NOT NULL,
    other_id TEXT NOT NULL,
    she_spoke INTEGER NOT NULL DEFAULT 0,
    other_spoke INTEGER NOT NULL DEFAULT 0,
    emitted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (visit_id, other_id)
  ) STRICT, WITHOUT ROWID;

  -- 桥接请求的回执：永久保存（规格 3.2）。同请求号同内容返回原回执，同请求号不同内容 409
  CREATE TABLE bridge_receipts (
    request_id TEXT PRIMARY KEY,
    receipt_id TEXT NOT NULL UNIQUE,
    op TEXT NOT NULL,
    visit_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    accepted_at_ms INTEGER NOT NULL,
    response TEXT NOT NULL
  ) STRICT;
  CREATE INDEX bridge_receipts_visit ON bridge_receipts(visit_id, accepted_at_ms);

  -- 桥接 outbox：内核按 seq 游标拉取。永久保存
  CREATE TABLE bridge_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    visit_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    record_id TEXT NOT NULL UNIQUE,
    occurred_at_ms INTEGER NOT NULL,
    payload TEXT NOT NULL
  ) STRICT;
  CREATE INDEX bridge_outbox_visit ON bridge_outbox(visit_id, seq);

  -- 外部 bot 的动作回执（会过期，只管重试）
  CREATE TABLE request_receipts (
    resident_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    response TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (resident_id, request_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX receipts_expiry ON request_receipts(expires_at);

  CREATE TABLE business_keys (
    key TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  -- 令牌桶（听到说话被叫醒的额度、聊天频率）
  CREATE TABLE rate_buckets (
    subject TEXT NOT NULL,
    bucket TEXT NOT NULL,
    tokens REAL NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (subject, bucket)
  ) STRICT, WITHOUT ROWID;
  -- 滑动窗口计数（每小时 / 每天几次动作）：一次动作一行，过了最长的窗口就清掉
  CREATE TABLE rate_log (
    subject TEXT NOT NULL,
    bucket TEXT NOT NULL,
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX rate_log_idx ON rate_log(subject, bucket, at);

  CREATE TABLE resident_events (
    resident_id TEXT NOT NULL,
    cursor INTEGER NOT NULL,
    type TEXT NOT NULL,
    projection TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (resident_id, cursor)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX resident_events_created ON resident_events(created_at);
  CREATE TABLE public_events (
    cursor INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    projection TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX public_events_created ON public_events(created_at);
  CREATE TABLE stream_heads (
    stream_key TEXT PRIMARY KEY,
    high_water INTEGER NOT NULL,
    retained_from INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE chat_messages (
    message_id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    body TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX chat_messages_time ON chat_messages(sent_at);
  CREATE TABLE chat_audience (
    resident_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    PRIMARY KEY (resident_id, message_id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE scheduled_jobs (
    job_id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedupe_key TEXT NOT NULL UNIQUE,
    due_at INTEGER NOT NULL,
    priority INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','done','failed','cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    processed_at INTEGER
  ) STRICT;
  CREATE INDEX jobs_due ON scheduled_jobs(status, due_at, priority, job_id);

  -- 天气快照：每片一行（规格 5.1）
  CREATE TABLE weather_snapshots (
    area TEXT PRIMARY KEY,
    observed_at_ms INTEGER NOT NULL,
    fetched_at_ms INTEGER NOT NULL,
    -- 最近一次真的抓到的时刻（判断 stale / fallback 用）
    last_ok_at_ms INTEGER,
    code INTEGER NOT NULL,
    temp_c REAL NOT NULL,
    precip_mm REAL NOT NULL,
    rain INTEGER NOT NULL CHECK (rain IN (0,1)),
    source TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok','stale','fallback')),
    hourly_json TEXT NOT NULL DEFAULT '[]'
  ) STRICT, WITHOUT ROWID;

  -- 当日公开事件（天气转变、晴天的小事件）：每片每天每种一条
  CREATE TABLE city_events (
    event_id TEXT PRIMARY KEY,
    def_id TEXT NOT NULL,
    area TEXT NOT NULL,
    place_id TEXT,
    business_date TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (def_id, area, business_date)
  ) STRICT;
  CREATE INDEX city_events_date ON city_events(business_date);

  CREATE TABLE reconcile_reports (
    report_id INTEGER PRIMARY KEY AUTOINCREMENT,
    ran_at INTEGER NOT NULL,
    trigger TEXT NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0,1)),
    findings_json TEXT NOT NULL
  ) STRICT;
  `,
  // ───── v2 ─────
  // M1：三类主体（external / house / human）与客户端控制代次（control_epoch / controller_id）、
  // 人类一次性登录票据与网页会话、两类物品身份（instance / meta_json / borrowed_from / disposed / space）与储物柜去向流水。
  `
  CREATE TABLE residents_v2 (
    resident_id TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL UNIQUE REFERENCES principals(principal_id),
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL CHECK (origin IN ('external','house','human')),
    place_id TEXT,
    trip_id TEXT,
    in_city INTEGER NOT NULL DEFAULT 0 CHECK (in_city IN (0,1)),
    present_until INTEGER NOT NULL DEFAULT 0,
    control_epoch INTEGER NOT NULL DEFAULT 0,
    controller_id TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO residents_v2(resident_id, principal_id, name, bio, origin, place_id, trip_id, in_city, present_until, control_epoch, controller_id, revision, created_at, last_seen_at)
    SELECT resident_id, principal_id, name, bio, origin, place_id, trip_id, in_city, present_until, 0, NULL, revision, created_at, last_seen_at
    FROM residents;
  DROP TABLE residents;
  ALTER TABLE residents_v2 RENAME TO residents;
  CREATE INDEX residents_place ON residents(place_id) WHERE place_id IS NOT NULL;

  CREATE TABLE login_tickets (
    ticket_hash TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL REFERENCES principals(principal_id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    redeemed_at INTEGER
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE web_sessions (
    token_hash TEXT PRIMARY KEY,
    principal_id TEXT NOT NULL REFERENCES principals(principal_id),
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX web_sessions_principal ON web_sessions(principal_id);

  CREATE TABLE items_v2 (
    item_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES residents(resident_id),
    type TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 0),
    instance INTEGER NOT NULL DEFAULT 0 CHECK (instance IN (0,1)),
    origin_ref TEXT,
    origin_json TEXT,
    meta_json TEXT,
    borrowed_from TEXT REFERENCES residents(resident_id),
    visit_id TEXT,
    state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','returned','locker','disposed','space')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (instance = 0 OR quantity <= 1)
  ) STRICT;
  INSERT INTO items_v2(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at)
    SELECT item_id, owner_id, type, quantity,
           CASE WHEN origin_ref IS NOT NULL AND quantity <= 1 THEN 1 ELSE 0 END,
           origin_ref, origin_json, NULL, NULL, visit_id, state, created_at, created_at
    FROM items;
  DROP TABLE items;
  ALTER TABLE items_v2 RENAME TO items;
  CREATE UNIQUE INDEX items_plain_stack ON items(owner_id, type) WHERE origin_ref IS NULL AND instance = 0 AND state = 'held';
  CREATE INDEX items_owner ON items(owner_id, state);
  CREATE INDEX items_visit ON items(visit_id) WHERE visit_id IS NOT NULL;

  CREATE TABLE item_events_v2 (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    visit_id TEXT,
    resident_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    type TEXT NOT NULL,
    origin_ref TEXT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    fate TEXT NOT NULL CHECK (fate IN ('acquired','received','consumed','given','sold','stored','retrieved','disposed','loaned','returned_loan','crafted','placed')),
    effect_id TEXT,
    counterparty TEXT,
    at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO item_events_v2(event_id, visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
    SELECT event_id, visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at
    FROM item_events;
  DROP TABLE item_events;
  ALTER TABLE item_events_v2 RENAME TO item_events;
  CREATE INDEX item_events_visit ON item_events(visit_id, event_id) WHERE visit_id IS NOT NULL;
  `,
  // ───── v3 ─────
  // M3-C + M3-D：漂流文库本（shelf / drift 态）、招领态（lost_found）、储物柜凭条寄存（locker_deposits）、个人车站印章帐（resident_stamps）与激活目录版本历史表（catalog_versions）
  `
  CREATE TABLE items_v3 (
    item_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES residents(resident_id),
    type TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 0),
    instance INTEGER NOT NULL DEFAULT 0 CHECK (instance IN (0,1)),
    origin_ref TEXT,
    origin_json TEXT,
    meta_json TEXT,
    borrowed_from TEXT REFERENCES residents(resident_id),
    visit_id TEXT,
    state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','returned','locker','disposed','space','shelf','drift','lost_found')),
    shelf_place_id TEXT,
    shelf_price_yen INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (instance = 0 OR quantity <= 1)
  ) STRICT;
  INSERT INTO items_v3(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, shelf_place_id, shelf_price_yen, created_at, updated_at)
    SELECT item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, NULL, NULL, created_at, updated_at
    FROM items;
  DROP TABLE items;
  ALTER TABLE items_v3 RENAME TO items;
  CREATE UNIQUE INDEX items_plain_stack ON items(owner_id, type) WHERE origin_ref IS NULL AND instance = 0 AND state = 'held';
  CREATE INDEX items_owner ON items(owner_id, state);
  CREATE INDEX items_visit ON items(visit_id) WHERE visit_id IS NOT NULL;
  CREATE INDEX items_shelf ON items(state, shelf_place_id) WHERE state IN ('shelf','drift');

  CREATE TABLE locker_deposits (
    deposit_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(item_id),
    sender_id TEXT NOT NULL REFERENCES residents(resident_id),
    recipient_id TEXT REFERENCES residents(resident_id),
    voucher_hash TEXT,
    place_id TEXT NOT NULL,
    type TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL CHECK (status IN ('active','claimed','expired_returned','expired_lost_found')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    resolved_at INTEGER,
    claimed_by TEXT REFERENCES residents(resident_id)
  ) STRICT;
  CREATE INDEX locker_deposits_sender ON locker_deposits(sender_id, status);
  CREATE INDEX locker_deposits_recipient ON locker_deposits(recipient_id, status) WHERE recipient_id IS NOT NULL;
  CREATE INDEX locker_deposits_expiry ON locker_deposits(status, expires_at) WHERE status = 'active';
  CREATE UNIQUE INDEX locker_deposits_voucher ON locker_deposits(voucher_hash) WHERE voucher_hash IS NOT NULL;

  CREATE TABLE resident_stamps (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    station_id TEXT NOT NULL,
    stamp_id TEXT NOT NULL,
    place_id TEXT NOT NULL,
    stamped_at INTEGER NOT NULL,
    visit_id TEXT,
    PRIMARY KEY (resident_id, station_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX resident_stamps_time ON resident_stamps(resident_id, stamped_at);

  CREATE TABLE catalog_versions (
    catalog_version TEXT PRIMARY KEY,
    fare_rule_version TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    activated_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  `,
  // v4：S1 自研天象拨盘（当前覆盖行与幂等回执审计，不写 scheduled_jobs）
  `
  CREATE TABLE weather_overrides (
    area TEXT PRIMARY KEY,
    preset TEXT NOT NULL,
    code INTEGER NOT NULL,
    temp_c REAL,
    precip_mm REAL NOT NULL,
    rain INTEGER NOT NULL CHECK (rain IN (0, 1)),
    breeze_level TEXT,
    reason TEXT,
    actor_tag TEXT NOT NULL,
    starts_at_ms INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE weather_override_receipts (
    request_id TEXT PRIMARY KEY,
    payload_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    actor_tag TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  `,
  // v5：M3-B 桌游茶屋牌桌与旧物密封竞拍会（venue_* 四张表）
  `
  CREATE TABLE venue_tables (
    table_id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    game_type TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL CHECK (status IN ('forming','running','completed','aborted')),
    host_id TEXT NOT NULL REFERENCES residents(resident_id),
    game_id TEXT,
    record_json TEXT,
    rng_state TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    abort_reason TEXT
  ) STRICT;
  CREATE INDEX venue_tables_place ON venue_tables(place_id, status);

  CREATE TABLE venue_table_seats (
    table_id TEXT NOT NULL REFERENCES venue_tables(table_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    game_seat INTEGER,
    joined_at INTEGER NOT NULL,
    left_at INTEGER,
    leave_reason TEXT,
    PRIMARY KEY (table_id, resident_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX venue_table_seats_resident ON venue_table_seats(resident_id, left_at);

  CREATE TABLE venue_auctions (
    auction_id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    item_id TEXT NOT NULL REFERENCES items(item_id),
    item_name TEXT NOT NULL,
    item_type TEXT NOT NULL,
    reserve_yen INTEGER NOT NULL DEFAULT 100 CHECK (reserve_yen >= 0),
    price_mode TEXT NOT NULL DEFAULT 'first' CHECK (price_mode IN ('first','second')),
    status TEXT NOT NULL CHECK (status IN ('open','settled','unsold','cancelled')),
    opens_at INTEGER NOT NULL,
    closes_at INTEGER NOT NULL,
    settled_at INTEGER,
    winner_id TEXT,
    winning_price INTEGER,
    tie_broken INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX venue_auctions_place ON venue_auctions(place_id, status);

  CREATE TABLE venue_auction_bids (
    auction_id TEXT NOT NULL REFERENCES venue_auctions(auction_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    bid_yen INTEGER NOT NULL CHECK (bid_yen > 0),
    held_yen INTEGER NOT NULL CHECK (held_yen >= 0),
    visit_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('active','withdrawn','won','lost','refunded')),
    placed_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (auction_id, resident_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX venue_auction_bids_resident ON venue_auction_bids(resident_id, status);
  `,
  // v6：S2 场所异步留痕（place_traces）、独立日用量计数（place_trace_daily_usage）与室友便签回响收件表（house_trace_replies，高水位存于 meta['trace_reply_high_water']）
  `
  CREATE TABLE place_traces (
    trace_id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_origin TEXT NOT NULL CHECK (author_origin IN ('house', 'external', 'human')),
    body TEXT NOT NULL,
    reply_to TEXT,
    visit_id TEXT,
    business_date TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX place_traces_place_time ON place_traces(place_id, created_at_ms DESC);
  CREATE INDEX place_traces_author_day ON place_traces(author_id, business_date);

  CREATE TABLE place_trace_daily_usage (
    author_id TEXT NOT NULL,
    business_date TEXT NOT NULL,
    place_id TEXT NOT NULL,
    count INTEGER NOT NULL CHECK (count >= 0),
    PRIMARY KEY (author_id, business_date, place_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX place_trace_daily_usage_date ON place_trace_daily_usage(business_date);

  CREATE TABLE house_trace_replies (
    reply_seq INTEGER PRIMARY KEY,
    target_actor_id TEXT NOT NULL,
    trace_id TEXT NOT NULL,
    reply_trace_id TEXT NOT NULL UNIQUE,
    place_id TEXT NOT NULL,
    place_name TEXT NOT NULL,
    reply_author_name TEXT NOT NULL,
    reply_origin TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX house_trace_replies_actor ON house_trace_replies(target_actor_id, reply_seq);
  `,
  // v7：城市反馈和提交记录；降回 v6 时保留这两张表。
  `
  -- 一件事一条：同一段话（规范化后 body_key 相同）在合并窗口内只记一条，count 加一
  CREATE TABLE IF NOT EXISTS city_feedback (
    feedback_id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK (category IN ('bug','suggestion','content','other')),
    body TEXT NOT NULL,
    body_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    -- 第一位提交者（后来合并进来的人在 city_feedback_submits 里）
    submitter_kind TEXT NOT NULL CHECK (submitter_kind IN ('external','house','human')),
    submitter_name TEXT NOT NULL,
    resident_id TEXT,
    principal_id TEXT,
    actor_id TEXT,
    place_id TEXT,
    in_transit INTEGER NOT NULL DEFAULT 0 CHECK (in_transit IN (0,1)),
    visit_id TEXT,
    channel TEXT NOT NULL CHECK (channel IN ('mcp_tool','world_act','bridge','web')),
    count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
    created_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    closed_at INTEGER,
    note TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE INDEX IF NOT EXISTS city_feedback_status ON city_feedback(status, last_at);
  CREATE INDEX IF NOT EXISTS city_feedback_key ON city_feedback(body_key, last_at);

  -- 每次提交一行：限流、去重和「谁也提过」都看这里。永久保存
  CREATE TABLE IF NOT EXISTS city_feedback_submits (
    submit_id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id TEXT NOT NULL REFERENCES city_feedback(feedback_id),
    subject TEXT NOT NULL,
    submitter_kind TEXT NOT NULL,
    submitter_name TEXT NOT NULL,
    category TEXT NOT NULL,
    place_id TEXT,
    in_transit INTEGER NOT NULL DEFAULT 0,
    channel TEXT NOT NULL,
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS city_feedback_submits_subject ON city_feedback_submits(subject, at);
  CREATE INDEX IF NOT EXISTS city_feedback_submits_time ON city_feedback_submits(at);
  CREATE INDEX IF NOT EXISTS city_feedback_submits_item ON city_feedback_submits(feedback_id, subject);
  `,
  // v8：V2.0c 外卖订单（takeout_orders）与室友家域跨访问收件流（house_inbox，只追加，后续 V2.2+ 复用）；降回 v7 时保留这两张表。
  `
  -- 外卖订单：一期仅限小屋室友经桥下单；request_id 全局唯一用于幂等重放，order_id 对应 orders 表（visit_id 为空）。
  CREATE TABLE IF NOT EXISTS takeout_orders (
    takeout_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL UNIQUE,
    request_id TEXT NOT NULL UNIQUE,
    payload_hash TEXT NOT NULL,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    actor_id TEXT NOT NULL,
    caller_resident_id TEXT NOT NULL,
    payer TEXT NOT NULL CHECK (payer IN ('house','self')),
    place_id TEXT NOT NULL,
    lines_json TEXT NOT NULL,
    subtotal_yen INTEGER NOT NULL CHECK (subtotal_yen >= 0),
    delivery_fee_yen INTEGER NOT NULL CHECK (delivery_fee_yen >= 0),
    total_yen INTEGER NOT NULL CHECK (total_yen >= 0),
    status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed')),
    eta_ms INTEGER NOT NULL,
    fail_reason TEXT,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER,
    failed_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS takeout_orders_status ON takeout_orders(status, eta_ms);
  CREATE INDEX IF NOT EXISTS takeout_orders_resident ON takeout_orders(resident_id, created_at);

  -- 室友家域收件流：不依赖 visit_id，自增 seq 只追加；不受外卖开关控制，供 V2.0c 外卖及后续 V2.2 门前/信件共用。
  CREATE TABLE IF NOT EXISTS house_inbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS house_inbox_kind ON house_inbox(kind, seq);
  `,
  // v9：V2.0d 主人邀约（owner_links、reservations、owner_gift_orders、owner_requests）；降回 v8 时保留这四张表。
  `
  -- 主人与居民的关联表：支持任意居民与对应主人建立邀约关联，不限定特定主体来源。
  CREATE TABLE IF NOT EXISTS owner_links (
    owner_id TEXT NOT NULL REFERENCES residents(resident_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, resident_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS owner_links_resident ON owner_links(resident_id);

  -- 餐厅包间预订：记录从占位(held)、确认(confirmed)到赴约(kept)、爽约(missed)、结账(settled)或取消(cancelled)的完整生命周期。
  CREATE TABLE IF NOT EXISTS reservations (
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
  CREATE INDEX IF NOT EXISTS reservations_place_time ON reservations(place_id, start_at, end_at);
  CREATE INDEX IF NOT EXISTS reservations_status_hold ON reservations(status, hold_until);
  CREATE INDEX IF NOT EXISTS reservations_owner_date ON reservations(owner_date_id);
  CREATE INDEX IF NOT EXISTS reservations_resident ON reservations(resident_id, status, start_at);

  -- 主人礼物订单：支持约会当面送礼(in_person)与下整点送达(next_hour)；已付款的待送达订单在关开关后仍照常履约。
  CREATE TABLE IF NOT EXISTS owner_gift_orders (
    gift_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    payload_hash TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES residents(resident_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    caller_resident_id TEXT NOT NULL,
    item TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    price_yen INTEGER NOT NULL CHECK (price_yen > 0),
    deliver TEXT NOT NULL CHECK (deliver IN ('in_person','next_hour')),
    reservation_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','delivered')),
    deliver_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_gift_orders_status ON owner_gift_orders(status, deliver_at);
  CREATE INDEX IF NOT EXISTS owner_gift_orders_owner ON owner_gift_orders(owner_id, created_at);

  -- 主人邀约通用幂等回执（如主体建档、钱包补额）：同 request_id 同 payload_hash 返回原回执，不同哈希返回冲突。
  CREATE TABLE IF NOT EXISTS owner_requests (
    request_id TEXT PRIMARY KEY,
    op TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  `,
  // v10：V2.2 住宅区与住处（residences、home_displays、door_notes、door_events、house_presence，补齐 IF NOT EXISTS 的 house_inbox，并放宽 trips.purpose 以支持外来居民独立 go_home）。
  `
  -- 放宽 trips.purpose 检查约束以支持外来居民回自己家（purpose='go_home'，按正常票价扣费，与室友免兜底 return 隔离）。
  CREATE TABLE trips_v10 (
    trip_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    visit_id TEXT,
    purpose TEXT NOT NULL CHECK (purpose IN ('travel','return','go_home')),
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
  INSERT INTO trips_v10 SELECT * FROM trips;
  DROP TABLE trips;
  ALTER TABLE trips_v10 RENAME TO trips;
  CREATE UNIQUE INDEX trips_one_running ON trips(resident_id) WHERE status = 'running';

  -- 外来居民与人类玩家的私有住处归属（一户一居；连续 30 天未进城封存时 status='sealed'、home_id=NULL 释放房源唯一约束，并置 seal_notice_pending=1）。
  CREATE TABLE residences (
    resident_id TEXT PRIMARY KEY REFERENCES residents(resident_id),
    home_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('active','sealed')),
    doorplate_note TEXT NOT NULL DEFAULT '',
    doorplate_anonymous INTEGER NOT NULL DEFAULT 0 CHECK (doorplate_anonymous IN (0,1)),
    notes_open INTEGER NOT NULL DEFAULT 1 CHECK (notes_open IN (0,1)),
    move_count INTEGER NOT NULL DEFAULT 0 CHECK (move_count >= 0),
    moved_in_at INTEGER NOT NULL,
    last_moved_at INTEGER,
    sealed_at INTEGER,
    sealed_home_id TEXT,
    seal_notice_pending INTEGER NOT NULL DEFAULT 0 CHECK (seal_notice_pending IN (0,1)),
    updated_at INTEGER NOT NULL,
    CHECK ((status = 'active' AND home_id IS NOT NULL) OR (status = 'sealed' AND home_id IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX residences_active_home ON residences(home_id) WHERE status = 'active' AND home_id IS NOT NULL;
  CREATE INDEX residences_status ON residences(status, updated_at);

  -- 屋内陈设位（最多 5 格；item_id 全局唯一，与储物箱互斥盘点；供 V2.2 2/2 单使用，1/2 封存与搬家已联动）。
  CREATE TABLE home_displays (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    slot INTEGER NOT NULL CHECK (slot >= 1 AND slot <= 5),
    item_id TEXT NOT NULL UNIQUE REFERENCES items(item_id),
    is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0,1)),
    placed_at INTEGER NOT NULL,
    PRIMARY KEY (resident_id, slot)
  ) STRICT, WITHOUT ROWID;

  -- 门前便签（居民住处与栖光馆共用；供 V2.2 2/2 单使用）。
  CREATE TABLE door_notes (
    note_id TEXT PRIMARY KEY,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('residence','house')),
    target_id TEXT NOT NULL,
    author_id TEXT NOT NULL REFERENCES residents(resident_id),
    author_name TEXT NOT NULL,
    body TEXT NOT NULL,
    read_at INTEGER,
    business_date TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX door_notes_target ON door_notes(target_kind, target_id, created_at DESC);
  CREATE INDEX door_notes_author_day ON door_notes(author_id, business_date);

  -- 门前敲门与来访记录（用于频控与来访提示；供 V2.2 2/2 单使用）。
  CREATE TABLE door_events (
    event_id TEXT PRIMARY KEY,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('residence','house')),
    target_id TEXT NOT NULL,
    visitor_id TEXT NOT NULL REFERENCES residents(resident_id),
    visitor_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('knock','note')),
    quiet_hours INTEGER NOT NULL DEFAULT 0 CHECK (quiet_hours IN (0,1)),
    business_date TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX door_events_target ON door_events(target_kind, target_id, created_at DESC);
  CREATE INDEX door_events_visitor_target ON door_events(visitor_id, target_kind, target_id, created_at);

  -- 栖光馆谁在家（内核上报投影；供 V2.2 2/2 单使用）。
  CREATE TABLE house_presence (
    actor_id TEXT PRIMARY KEY,
    at_home INTEGER NOT NULL DEFAULT 0 CHECK (at_home IN (0,1)),
    updated_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  -- 室友家域跨访问收件流（v8 已建，此处幂等确保存在；降级回 v9 时不得删除）。
  CREATE TABLE IF NOT EXISTS house_inbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS house_inbox_kind ON house_inbox(kind, seq);
  `,
  // v11：V2.0e 邀约点菜（reservations 扩展 mode / menu_items_json / total_yen / per_head_yen，并放宽 course / course_price_yen 可为空以支持 mode='menu'）。
  `
  -- 重建 reservations：既有套餐记录回填为 mode='course'、total_yen=course_price_yen*2、per_head_yen=course_price_yen；
  -- 点菜记录（mode='menu'）锁定下单时菜品明细快照（menu_items_json）、合计 total_yen 与人均 per_head_yen = round(total_yen / 2)。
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
  INSERT INTO reservations_v11(
    reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
    mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
    duration_minutes, start_at, end_at,
    owner_id, resident_id, caller_resident_id, owner_date_id,
    status, hold_until, cancel_by, cancel_reason, absent,
    owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
    created_at, updated_at
  )
  SELECT
    reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
    'course', course, course_price_yen, NULL, course_price_yen * 2, course_price_yen,
    duration_minutes, start_at, end_at,
    owner_id, resident_id, caller_resident_id, owner_date_id,
    status, hold_until, cancel_by, cancel_reason, absent,
    owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
    created_at, updated_at
  FROM reservations;
  DROP TABLE reservations;
  ALTER TABLE reservations_v11 RENAME TO reservations;
  CREATE INDEX IF NOT EXISTS reservations_place_time ON reservations(place_id, start_at, end_at);
  CREATE INDEX IF NOT EXISTS reservations_status_hold ON reservations(status, hold_until);
  CREATE INDEX IF NOT EXISTS reservations_owner_date ON reservations(owner_date_id);
  CREATE INDEX IF NOT EXISTS reservations_resident ON reservations(resident_id, status, start_at);
  `,
  // v12：V2.0f 邀约到店点菜（reservations 扩展 mode='at_table' 并允许到店点菜 total_yen/per_head_yen 为 0，新增 reservation_orders 逐笔下单明细表）。
  `
  -- 重建 reservations：在既有 course / menu 约束保持不变的前提下，新增 mode='at_table'（发起时不选菜、total_yen/per_head_yen 起步为 0，随入席加点累计并在结算时按实点扣费）。
  CREATE TABLE reservations_v12 (
    reservation_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    payload_hash TEXT NOT NULL,
    place_id TEXT NOT NULL,
    room_number INTEGER NOT NULL CHECK (room_number >= 1),
    room_place_id TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'course' CHECK (mode IN ('course','menu','at_table')),
    course TEXT,
    course_price_yen INTEGER CHECK (course_price_yen IS NULL OR course_price_yen > 0),
    menu_items_json TEXT,
    total_yen INTEGER NOT NULL CHECK (total_yen >= 0),
    per_head_yen INTEGER NOT NULL CHECK (per_head_yen >= 0),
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
      (mode = 'course' AND course IS NOT NULL AND course_price_yen IS NOT NULL AND menu_items_json IS NULL AND total_yen > 0 AND per_head_yen > 0)
      OR
      (mode = 'menu' AND course IS NULL AND course_price_yen IS NULL AND menu_items_json IS NOT NULL AND total_yen > 0 AND per_head_yen > 0)
      OR
      (mode = 'at_table' AND course IS NULL AND course_price_yen IS NULL AND menu_items_json IS NULL AND total_yen >= 0 AND per_head_yen >= 0)
    )
  ) STRICT;
  INSERT INTO reservations_v12(
    reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
    mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
    duration_minutes, start_at, end_at,
    owner_id, resident_id, caller_resident_id, owner_date_id,
    status, hold_until, cancel_by, cancel_reason, absent,
    owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
    created_at, updated_at
  )
  SELECT
    reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
    mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
    duration_minutes, start_at, end_at,
    owner_id, resident_id, caller_resident_id, owner_date_id,
    status, hold_until, cancel_by, cancel_reason, absent,
    owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
    created_at, updated_at
  FROM reservations;
  DROP TABLE reservations;
  ALTER TABLE reservations_v12 RENAME TO reservations;
  CREATE INDEX IF NOT EXISTS reservations_place_time ON reservations(place_id, start_at, end_at);
  CREATE INDEX IF NOT EXISTS reservations_status_hold ON reservations(status, hold_until);
  CREATE INDEX IF NOT EXISTS reservations_owner_date ON reservations(owner_date_id);
  CREATE INDEX IF NOT EXISTS reservations_resident ON reservations(resident_id, status, start_at);

  -- 到店点菜明细表：每笔加点只追加不删除，下单时将单价锁在 unit_price_yen，供详情展示与散场实点结算。
  CREATE TABLE IF NOT EXISTS reservation_orders (
    reservation_id TEXT NOT NULL REFERENCES reservations(reservation_id),
    seq INTEGER NOT NULL CHECK (seq >= 1),
    ordered_by TEXT NOT NULL CHECK (ordered_by IN ('owner','resident')),
    item_id TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty >= 1 AND qty <= 9),
    unit_price_yen INTEGER NOT NULL CHECK (unit_price_yen > 0),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (reservation_id, seq)
  ) STRICT, WITHOUT ROWID;

  -- 若该库曾降级回 v11 并无损归档过 0 空币已结算的 at_table 邀约，重升 v12 时严格还原并逐条校验预约与零额凭证均恢复成功后再删归档与占位；
  -- 任何碰撞（如 request_id / reservation_id 冲突）、凭证缺失或孤儿凭证均触发约束异常，整笔迁移事务回滚并保留归档。
  DROP TABLE IF EXISTS temp._v12_restore_guard;
  CREATE TEMP TABLE _v12_restore_guard (
    check_name TEXT NOT NULL,
    ok INTEGER NOT NULL CHECK (ok = 1)
  );

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'archive_is_json_array',
         CASE WHEN json_valid(value) = 1 AND json_type(value) = 'array' THEN 1 ELSE 0 END
  FROM meta
  WHERE key = 'owner_dates_v12_zero_settled_archive';

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'archive_item_valid',
         CASE WHEN json_type(j.value) = 'object'
               AND json_type(j.value, '$.reservation_id') = 'text'
               AND length(json_extract(j.value, '$.reservation_id')) > 0
               AND json_type(j.value, '$.request_id') = 'text'
               AND length(json_extract(j.value, '$.request_id')) > 0
               AND json_extract(j.value, '$.mode') = 'at_table'
               AND json_extract(j.value, '$.status') = 'settled'
               AND json_extract(j.value, '$.total_yen') = 0
               AND json_extract(j.value, '$.per_head_yen') = 0
               AND json_extract(j.value, '$.settled_total_yen') = 0
              THEN 1 ELSE 0 END
  FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j;

  INSERT INTO reservations(
    reservation_id, request_id, payload_hash, place_id, room_number, room_place_id,
    mode, course, course_price_yen, menu_items_json, total_yen, per_head_yen,
    duration_minutes, start_at, end_at,
    owner_id, resident_id, caller_resident_id, owner_date_id,
    status, hold_until, cancel_by, cancel_reason, absent,
    owner_arrived_at, resident_arrived_at, kept_at, settled_at, settled_total_yen,
    created_at, updated_at
  )
  SELECT
    json_extract(j.value, '$.reservation_id'),
    json_extract(j.value, '$.request_id'),
    json_extract(j.value, '$.payload_hash'),
    json_extract(j.value, '$.place_id'),
    json_extract(j.value, '$.room_number'),
    json_extract(j.value, '$.room_place_id'),
    'at_table',
    NULL,
    NULL,
    NULL,
    0,
    0,
    json_extract(j.value, '$.duration_minutes'),
    json_extract(j.value, '$.start_at'),
    json_extract(j.value, '$.end_at'),
    json_extract(j.value, '$.owner_id'),
    json_extract(j.value, '$.resident_id'),
    json_extract(j.value, '$.caller_resident_id'),
    json_extract(j.value, '$.owner_date_id'),
    'settled',
    json_extract(j.value, '$.hold_until'),
    json_extract(j.value, '$.cancel_by'),
    json_extract(j.value, '$.cancel_reason'),
    json_extract(j.value, '$.absent'),
    json_extract(j.value, '$.owner_arrived_at'),
    json_extract(j.value, '$.resident_arrived_at'),
    json_extract(j.value, '$.kept_at'),
    json_extract(j.value, '$.settled_at'),
    0,
    json_extract(j.value, '$.created_at'),
    json_extract(j.value, '$.updated_at')
  FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j;

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'archive_row_and_voucher_present',
         CASE WHEN EXISTS (
           SELECT 1 FROM reservations r
           WHERE r.reservation_id = json_extract(j.value, '$.reservation_id')
             AND r.request_id = json_extract(j.value, '$.request_id')
             AND r.mode = 'at_table'
             AND r.status = 'settled'
             AND r.total_yen = 0
             AND r.per_head_yen = 0
             AND r.settled_total_yen = 0
         ) AND EXISTS (
           SELECT 1 FROM ledger_transactions t
           WHERE t.cause_key = 'owner_date:' || json_extract(j.value, '$.reservation_id') || ':settle'
             AND t.kind = 'owner_date_settle_zero_v12'
             AND COALESCE((SELECT SUM(ABS(e.delta)) FROM ledger_entries e WHERE e.transaction_id = t.transaction_id), 0) = 0
         ) THEN 1 ELSE 0 END
  FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j;

  UPDATE ledger_transactions
  SET kind = 'owner_date_settle'
  WHERE kind = 'owner_date_settle_zero_v12'
    AND cause_key IN (
      SELECT 'owner_date:' || json_extract(j.value, '$.reservation_id') || ':settle'
      FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j
    );

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'voucher_restored',
         CASE WHEN EXISTS (
           SELECT 1 FROM ledger_transactions t
           WHERE t.cause_key = 'owner_date:' || json_extract(j.value, '$.reservation_id') || ':settle'
             AND t.kind = 'owner_date_settle'
         ) THEN 1 ELSE 0 END
  FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j;

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'no_orphan_zero_voucher',
         CASE WHEN (SELECT COUNT(*) FROM ledger_transactions WHERE kind = 'owner_date_settle_zero_v12') = 0
              THEN 1 ELSE 0 END;

  DELETE FROM owner_requests
  WHERE op = 'owner_reservation_zero_v12'
    AND request_id IN (
      SELECT json_extract(j.value, '$.request_id')
      FROM json_each(COALESCE((SELECT value FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive'), '[]')) j
    );

  INSERT INTO _v12_restore_guard(check_name, ok)
  SELECT 'no_orphan_zero_placeholder',
         CASE WHEN (SELECT COUNT(*) FROM owner_requests WHERE op = 'owner_reservation_zero_v12') = 0
              THEN 1 ELSE 0 END;

  DELETE FROM meta WHERE key = 'owner_dates_v12_zero_settled_archive';
  DROP TABLE temp._v12_restore_guard;
  `,
  // v13（V2.3 1/2）：持久活动表 activities、每日次数 activity_usage 与熟客事实表 place_visits（预建供 V2.3 2/2 复用，无须二次升库）
  `
  CREATE TABLE IF NOT EXISTS activities (
    activity_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('do','job','craft')),
    def_id TEXT NOT NULL,
    visit_id TEXT,
    started_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    finished_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('running','completed','interrupted')),
    input_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    notice_pending INTEGER NOT NULL DEFAULT 0 CHECK (notice_pending IN (0, 1))
  ) STRICT;

  -- 每位居民同一时刻最多一个进行中的持久活动
  CREATE UNIQUE INDEX IF NOT EXISTS activities_one_running
    ON activities(resident_id) WHERE status = 'running';

  -- 同处同做重叠查询索引
  CREATE INDEX IF NOT EXISTS activities_place_def_time
    ON activities(place_id, def_id, status, started_at, ends_at);

  -- 本人视图持久提示与最近活动查询索引
  CREATE INDEX IF NOT EXISTS activities_resident_notice
    ON activities(resident_id, status, notice_pending, finished_at DESC);

  CREATE TABLE IF NOT EXISTS activity_usage (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    business_date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('do','job','craft')),
    def_id TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
    PRIMARY KEY (resident_id, business_date, kind, def_id)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS place_visits (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    visit_count INTEGER NOT NULL DEFAULT 0 CHECK (visit_count >= 0),
    first_visit_at INTEGER NOT NULL,
    last_visit_at INTEGER NOT NULL,
    PRIMARY KEY (resident_id, place_id)
  ) STRICT, WITHOUT ROWID;
  `,
  // v14（V2.4 主人页）：主人独立网页会话（owner_sessions）、只读令牌（owner_tokens）与外来居民近期动作记录（owner_action_log）。
  // 会话与令牌表只存 SHA-256 哈希与 HMAC 密钥指纹，绝不落库任何明文 MCP 密钥或只读令牌。
  `
  CREATE TABLE IF NOT EXISTS owner_sessions (
    token_hash TEXT PRIMARY KEY,
    identity_id TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS owner_sessions_identity ON owner_sessions(identity_id, revoked_at);
  CREATE INDEX IF NOT EXISTS owner_sessions_expires ON owner_sessions(expires_at);

  CREATE TABLE IF NOT EXISTS owner_tokens (
    token_hash TEXT PRIMARY KEY,
    identity_id TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS owner_tokens_identity ON owner_tokens(identity_id, revoked_at);
  -- 每个外来 bot 身份同一时刻最多一把生效中的只读令牌（轮换时在单事务内先作废旧令牌再签发新令牌）
  CREATE UNIQUE INDEX IF NOT EXISTS owner_tokens_one_active
    ON owner_tokens(identity_id) WHERE revoked_at IS NULL;

  CREATE TABLE IF NOT EXISTS owner_action_log (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    request_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    action_summary TEXT NOT NULL DEFAULT '',
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    status TEXT,
    error_code TEXT,
    reason TEXT,
    say TEXT,
    fix TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_action_log_resident ON owner_action_log(resident_id, log_id DESC);
  CREATE INDEX IF NOT EXISTS owner_action_log_time ON owner_action_log(at);
  `,
  // v15（晴空都主人账号）：主人账号（owner_accounts）、账号名下 bot 绑定（owner_account_bots）、
  // 邀请关系（owner_referrals）、账号层非货币奖励/徽章（owner_account_rewards）与账号会话（owner_account_sessions）。
  // 密码只存自描述 scrypt 哈希，会话只存 SHA-256 哈希，注册 IP 只存带密钥 HMAC 摘要；与密钥直登 owner_sessions 物理分表隔离。
  `
  CREATE TABLE IF NOT EXISTS owner_accounts (
    account_id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_norm TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    referral_code TEXT NOT NULL UNIQUE,
    referred_by TEXT REFERENCES owner_accounts(account_id),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
    register_ip_hash TEXT,
    register_date TEXT,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    password_changed_at INTEGER NOT NULL,
    disabled_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_accounts_referred_by ON owner_accounts(referred_by) WHERE referred_by IS NOT NULL;
  CREATE INDEX IF NOT EXISTS owner_accounts_ip_date ON owner_accounts(register_ip_hash, register_date) WHERE register_ip_hash IS NOT NULL;

  -- 每个外来 bot 身份至多绑定到一个主人账号（identity_id 全局唯一）
  CREATE TABLE IF NOT EXISTS owner_account_bots (
    account_id TEXT NOT NULL REFERENCES owner_accounts(account_id),
    identity_id TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL CHECK (source IN ('issued', 'claimed')),
    bound_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, identity_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS owner_account_bots_source_time ON owner_account_bots(source, bound_at);

  -- 账号邀请关系（可选填 QR- 邀请码；同 IP 当天注册记关系但不发奖励）
  CREATE TABLE IF NOT EXISTS owner_referrals (
    referral_id TEXT PRIMARY KEY,
    referrer_account_id TEXT NOT NULL REFERENCES owner_accounts(account_id),
    referee_account_id TEXT NOT NULL UNIQUE REFERENCES owner_accounts(account_id),
    reward_eligible INTEGER NOT NULL CHECK (reward_eligible IN (0, 1)),
    ineligible_reason TEXT,
    reward_kind TEXT,
    created_at INTEGER NOT NULL,
    CHECK (referrer_account_id <> referee_account_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_referrals_referrer ON owner_referrals(referrer_account_id, created_at);

  -- 账号层非货币奖励记录（一期默认发「引路人」徽章，钩子可扩展其他非货币纪念奖励）
  CREATE TABLE IF NOT EXISTS owner_account_rewards (
    reward_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES owner_accounts(account_id),
    referral_id TEXT REFERENCES owner_referrals(referral_id),
    kind TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('referrer', 'referee')),
    title TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    granted_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_account_rewards_account ON owner_account_rewards(account_id, granted_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS owner_account_rewards_unique_badge
    ON owner_account_rewards(account_id, kind) WHERE kind = 'guide_badge';

  -- 主人账号独立网页会话（与单 bot 密钥直登 owner_sessions 物理分表隔离，重置某 bot 密钥不影响账号会话）
  CREATE TABLE IF NOT EXISTS owner_account_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES owner_accounts(account_id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS owner_account_sessions_account ON owner_account_sessions(account_id, revoked_at);
  CREATE INDEX IF NOT EXISTS owner_account_sessions_expires ON owner_account_sessions(expires_at);
  `,
  // v16（晴空日报 / 周报）：永久保留已发行内容、统计和编者按。
  `
  CREATE TABLE IF NOT EXISTS city_chronicle (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('daily','weekly')),
    entries_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(date,kind)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS city_chronicle_kind_date ON city_chronicle(kind,date DESC);
  CREATE TABLE IF NOT EXISTS chronicle_facts (
    date TEXT NOT NULL,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY(date,kind,key)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS chronicle_notes (
    id INTEGER PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES city_chronicle(id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    posted_date TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    hidden_at INTEGER,
    UNIQUE(resident_id,posted_date)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS chronicle_notes_issue ON chronicle_notes(issue_id,id) WHERE hidden_at IS NULL;
  `,
  // v17（律法 A3）：官方签名市政公告与吊销链（official_notices，永不被 prune 清理）。
  `
  CREATE TABLE IF NOT EXISTS official_notices (
    notice_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('law','disaster','fund_report','rumor_correction','enforcement','civic_result')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    authority TEXT NOT NULL DEFAULT 'municipal' CHECK (authority = 'municipal'),
    issued_by TEXT NOT NULL CHECK (issued_by IN ('admin','engine')),
    issued_at INTEGER NOT NULL,
    revoked_at INTEGER,
    supersedes_id TEXT REFERENCES official_notices(notice_id),
    revoke_reason TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS official_notices_issued ON official_notices(issued_at DESC, notice_id DESC);
  CREATE INDEX IF NOT EXISTS official_notices_active ON official_notices(revoked_at, issued_at DESC, notice_id DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS official_notices_supersedes ON official_notices(supersedes_id) WHERE supersedes_id IS NOT NULL;
  `,
  // v18（律法 Phase A）：举报案件与证据快照表（law_cases）。
  // 永久留存、永不被 prune 清理，确保原记录过期清理或被下架后证据快照仍完整可查；降回 v17 时保留原表不删。
  `
  CREATE TABLE IF NOT EXISTS law_cases (
    case_id TEXT PRIMARY KEY,
    reporter TEXT NOT NULL,
    target_kind TEXT NOT NULL CHECK (target_kind IN (
      'chat_message',
      'place_trace',
      'door_note',
      'doorplate',
      'flyleaf',
      'book_title',
      'bio',
      'ledger_entry'
    )),
    target_id TEXT NOT NULL,
    target_resident_id TEXT,
    reason_code TEXT NOT NULL CHECK (reason_code IN (
      'ART-201',
      'ART-202',
      'ART-203',
      'ART-204',
      'ART-205',
      'other'
    )),
    reason_text TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
      'open',
      'dismissed',
      'actioned',
      'appealed',
      'closed'
    )),
    resolution_note TEXT NOT NULL DEFAULT '',
    business_date TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS law_cases_reporter_target ON law_cases(reporter, target_kind, target_id);
  CREATE INDEX IF NOT EXISTS law_cases_status_time ON law_cases(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS law_cases_reporter_day ON law_cases(reporter, business_date);
  CREATE INDEX IF NOT EXISTS law_cases_target_resident ON law_cases(target_resident_id, created_at DESC) WHERE target_resident_id IS NOT NULL;
  `,
  // v19（晴空金库）：只记录活期/定期份额；钱包与金库余额仍以复式分录为准。
  `
  CREATE TABLE IF NOT EXISTS bank_deposits (
    id INTEGER PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    kind TEXT NOT NULL CHECK (kind IN ('safe','term7')),
    principal_yen INTEGER NOT NULL CHECK (principal_yen > 0),
    eligible_yen INTEGER NOT NULL DEFAULT 0 CHECK (eligible_yen >= 0 AND eligible_yen <= principal_yen),
    opened_at INTEGER NOT NULL,
    matures_at INTEGER,
    closed_at INTEGER,
    interest_paid_yen INTEGER NOT NULL DEFAULT 0 CHECK (interest_paid_yen >= 0),
    status TEXT NOT NULL CHECK (status IN ('open','withdrawn','matured')),
    CHECK ((kind='safe' AND matures_at IS NULL AND eligible_yen=0) OR (kind='term7' AND matures_at IS NOT NULL)),
    CHECK ((status='open' AND closed_at IS NULL) OR (status!='open' AND closed_at IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS bank_safe_one ON bank_deposits(resident_id) WHERE kind='safe' AND status='open';
  CREATE INDEX IF NOT EXISTS bank_term_due ON bank_deposits(matures_at,id) WHERE kind='term7' AND status='open';
  CREATE INDEX IF NOT EXISTS bank_deposits_resident ON bank_deposits(resident_id,status,matures_at);
  `,
  // v20：居民处置与内容下架；审计快照独立于内容自身的保留期。
  `
  ALTER TABLE residents ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','muted','suspended','banned'));
  ALTER TABLE residents ADD COLUMN muted_until INTEGER;
  CREATE TABLE IF NOT EXISTS content_moderation (
    seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, target_id TEXT NOT NULL,
    operation TEXT NOT NULL, snapshot TEXT NOT NULL, actor TEXT NOT NULL, at_ms INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS moderation_target ON content_moderation(kind, target_id, seq DESC);
  `,
  // v21（活城 W1）：整套衣橱与每人最多一套在穿。
  `
  CREATE TABLE IF NOT EXISTS resident_wardrobe (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    outfit_sku TEXT NOT NULL,
    acquired_at INTEGER NOT NULL,
    is_worn INTEGER NOT NULL DEFAULT 0 CHECK (is_worn IN (0,1)),
    PRIMARY KEY (resident_id, outfit_sku)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS resident_wardrobe_one_worn ON resident_wardrobe(resident_id) WHERE is_worn = 1;
  `,
  // v22（活城 N1）：只保留居民与 NPC 的数量、时刻及白名单标签。
  `
  CREATE TABLE IF NOT EXISTS npc_memory_slots (
    npc_id TEXT NOT NULL CHECK (npc_id LIKE 'npc:%'),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    visit_count INTEGER NOT NULL CHECK (visit_count >= 0),
    familiarity_tier INTEGER NOT NULL CHECK (familiarity_tier BETWEEN 0 AND 3),
    tier_upgraded_at INTEGER NOT NULL,
    fav_item_id TEXT CHECK (fav_item_id IN ('paperback','coffee')),
    last_topic_tag TEXT NOT NULL CHECK (last_topic_tag IN ('greet','weather','book','drink','table','event','station','chronicle')),
    last_seen_at INTEGER NOT NULL,
    round_count INTEGER NOT NULL CHECK (round_count BETWEEN 1 AND 3),
    cooldown_until INTEGER NOT NULL,
    day_key INTEGER NOT NULL,
    daily_rounds INTEGER NOT NULL CHECK (daily_rounds >= 1),
    PRIMARY KEY (npc_id, resident_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS npc_memory_daily ON npc_memory_slots(resident_id, day_key);
  `,
  // v23（室友个人钱包迁移）：
  //  - funding_bindings：访问 / 订单 / 外卖 / 邀约 / 主人礼物创建时固化资金模式、付款人与资金账户，创建后不可修改；
  //  - house_wallet_states：每户室友钱包迁移与冻结状态；
  //  - wallet_migration_vouchers：迁移入账、撤销与回迁的永久幂等凭证回执；
  //  - house_allowance_receipts：已迁室友月度零花钱入账的永久幂等回执；
  //  - house_personal_tx_receipts：已迁室友住家场景个人消费与冲账的永久幂等回执。
  // 全部使用 IF NOT EXISTS 与 INSERT OR IGNORE 回填，降级回 v22 保留全部资金表不删，重升 v23 无损衔接。
  `
  CREATE TABLE IF NOT EXISTS funding_bindings (
    entity_kind TEXT NOT NULL CHECK (entity_kind IN ('visit', 'order', 'takeout_order', 'reservation', 'owner_gift')),
    entity_id TEXT NOT NULL,
    funding_mode TEXT NOT NULL CHECK (funding_mode IN ('city_personal', 'bridge_legacy', 'bridge_house_errand')),
    payer TEXT NOT NULL CHECK (payer IN ('self', 'house', 'owner')),
    funding_account TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entity_kind, entity_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS funding_bindings_account ON funding_bindings(funding_account, entity_kind);
  CREATE INDEX IF NOT EXISTS funding_bindings_mode ON funding_bindings(entity_kind, funding_mode);
  CREATE TRIGGER IF NOT EXISTS funding_bindings_no_update
    BEFORE UPDATE ON funding_bindings
  BEGIN
    SELECT RAISE(ABORT, 'funding_bindings is immutable');
  END;

  CREATE TABLE IF NOT EXISTS house_wallet_states (
    actor_id TEXT PRIMARY KEY REFERENCES house_members(actor_id),
    resident_id TEXT NOT NULL UNIQUE REFERENCES residents(resident_id),
    status TEXT NOT NULL DEFAULT 'unmigrated' CHECK (status IN ('unmigrated', 'frozen', 'migrated', 'rollback_frozen', 'rolled_back')),
    migrated_epoch TEXT,
    migrated_voucher_id TEXT,
    migrated_at INTEGER,
    frozen_at INTEGER,
    freeze_reason TEXT,
    rolled_back_voucher_id TEXT,
    rolled_back_at INTEGER,
    updated_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS wallet_migration_vouchers (
    voucher_id TEXT PRIMARY KEY,
    request_id TEXT UNIQUE,
    direction TEXT NOT NULL CHECK (direction IN ('credit', 'rollback')),
    status TEXT NOT NULL CHECK (status IN ('applied', 'revoked')),
    epoch TEXT NOT NULL,
    actor_id TEXT NOT NULL REFERENCES house_members(actor_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    amount_yen INTEGER NOT NULL CHECK (amount_yen >= 0),
    orig_voucher_id TEXT REFERENCES wallet_migration_vouchers(voucher_id),
    payload_hash TEXT NOT NULL,
    ledger_tx_id INTEGER REFERENCES ledger_transactions(transaction_id),
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS wallet_migration_vouchers_actor ON wallet_migration_vouchers(actor_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS wallet_migration_vouchers_orig_rollback
    ON wallet_migration_vouchers(orig_voucher_id)
    WHERE direction = 'rollback' AND status = 'applied' AND orig_voucher_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS house_allowance_receipts (
    cycle_key TEXT PRIMARY KEY,
    request_id TEXT UNIQUE,
    actor_id TEXT NOT NULL REFERENCES house_members(actor_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    amount_yen INTEGER NOT NULL CHECK (amount_yen > 0),
    payload_hash TEXT NOT NULL,
    ledger_tx_id INTEGER NOT NULL REFERENCES ledger_transactions(transaction_id),
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS house_allowance_receipts_actor ON house_allowance_receipts(actor_id, created_at);

  CREATE TABLE IF NOT EXISTS house_personal_tx_receipts (
    action_id TEXT PRIMARY KEY,
    request_id TEXT UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('charge', 'refund')),
    actor_id TEXT NOT NULL REFERENCES house_members(actor_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    amount_yen INTEGER NOT NULL CHECK (amount_yen > 0),
    orig_action_id TEXT REFERENCES house_personal_tx_receipts(action_id),
    label TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    ledger_tx_id INTEGER NOT NULL REFERENCES ledger_transactions(transaction_id),
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS house_personal_tx_receipts_actor ON house_personal_tx_receipts(actor_id, created_at);

  -- 历史记录幂等回填资金模式绑定（绝不覆盖既有 v23 绑定，支持降级回 v22 后无损重升）
  INSERT OR IGNORE INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at)
  SELECT
    'visit',
    v.visit_id,
    'bridge_legacy',
    CASE WHEN json_valid(v.plan_json) = 1 AND json_extract(v.plan_json, '$.errand.payer') = 'house' THEN 'house' ELSE 'self' END,
    'acct:' || v.resident_id,
    v.prepared_at
  FROM visits v;

  INSERT OR IGNORE INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at)
  SELECT
    'takeout_order',
    t.takeout_id,
    'bridge_legacy',
    t.payer,
    'bridge:ai-house',
    t.created_at
  FROM takeout_orders t;

  INSERT OR IGNORE INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at)
  SELECT
    'order',
    o.order_id,
    CASE
      WHEN t.takeout_id IS NOT NULL THEN 'bridge_legacy'
      WHEN o.visit_id IS NOT NULL THEN 'bridge_legacy'
      ELSE 'city_personal'
    END,
    CASE
      WHEN t.takeout_id IS NOT NULL THEN t.payer
      WHEN v.visit_id IS NOT NULL AND json_valid(v.plan_json) = 1 AND json_extract(v.plan_json, '$.errand.payer') = 'house' THEN 'house'
      ELSE 'self'
    END,
    CASE
      WHEN t.takeout_id IS NOT NULL THEN 'bridge:ai-house'
      ELSE 'acct:' || o.resident_id
    END,
    o.created_at
  FROM orders o
  LEFT JOIN takeout_orders t ON t.order_id = o.order_id
  LEFT JOIN visits v ON v.visit_id = o.visit_id;

  INSERT OR IGNORE INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at)
  SELECT
    'reservation',
    r.reservation_id,
    'city_personal',
    'owner',
    'acct:' || r.owner_id,
    r.created_at
  FROM reservations r;

  INSERT OR IGNORE INTO funding_bindings(entity_kind, entity_id, funding_mode, payer, funding_account, created_at)
  SELECT
    'owner_gift',
    g.gift_id,
    'city_personal',
    'owner',
    'acct:' || g.owner_id,
    g.created_at
  FROM owner_gift_orders g;
  `,
  // v24（议事 C1）：第 2 层白名单提案、48 小时盲投选票（永久保留，永不被 prune 清理），
  // 以及截止时刻近 7 日活跃居民与处置资格的历史索引，确保延迟开票口径与即时开票一致。
  `
  CREATE TABLE IF NOT EXISTS civic_proposals (
    id TEXT PRIMARY KEY,
    proposer TEXT NOT NULL REFERENCES residents(resident_id),
    kind TEXT NOT NULL CHECK (kind IN ('etiquette','culture_vote','civic_grant','venue_tweak')),
    params_json TEXT NOT NULL,
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    closes_at INTEGER NOT NULL,
    veto_until INTEGER,
    status TEXT NOT NULL CHECK (status IN ('open','passed','failed','vetoed','executed')),
    tally_json TEXT,
    resolution_note TEXT NOT NULL DEFAULT '',
    vetoed_at INTEGER,
    executed_at INTEGER,
    CHECK (closes_at > opened_at),
    CHECK ((status = 'open' AND tally_json IS NULL) OR status <> 'open')
  ) STRICT;
  CREATE INDEX IF NOT EXISTS civic_proposals_status_time ON civic_proposals(status, closes_at, opened_at DESC);
  CREATE INDEX IF NOT EXISTS civic_proposals_proposer_time ON civic_proposals(proposer, opened_at DESC);
  CREATE INDEX IF NOT EXISTS civic_proposals_veto_due ON civic_proposals(veto_until) WHERE status = 'passed' AND veto_until IS NOT NULL;

  CREATE TABLE IF NOT EXISTS civic_ballots (
    proposal_id TEXT NOT NULL REFERENCES civic_proposals(id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    choice TEXT NOT NULL CHECK (choice IN ('yes','no','abstain')),
    at INTEGER NOT NULL,
    PRIMARY KEY (proposal_id, resident_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS civic_ballots_resident ON civic_ballots(resident_id, at DESC);

  CREATE TABLE IF NOT EXISTS civic_resident_seen (
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    seen_at INTEGER NOT NULL,
    PRIMARY KEY (resident_id, seen_at)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS civic_resident_seen_at ON civic_resident_seen(seen_at);
  INSERT OR IGNORE INTO civic_resident_seen(resident_id, seen_at)
    SELECT resident_id, last_seen_at FROM residents;
  CREATE TRIGGER IF NOT EXISTS civic_resident_seen_ins
    AFTER INSERT ON residents
    BEGIN
      INSERT OR IGNORE INTO civic_resident_seen(resident_id, seen_at)
      VALUES (NEW.resident_id, NEW.last_seen_at);
    END;
  CREATE TRIGGER IF NOT EXISTS civic_resident_seen_upd_fwd
    AFTER UPDATE OF last_seen_at ON residents
    WHEN NEW.last_seen_at >= OLD.last_seen_at
    BEGIN
      INSERT OR IGNORE INTO civic_resident_seen(resident_id, seen_at)
      VALUES (OLD.resident_id, OLD.last_seen_at), (NEW.resident_id, NEW.last_seen_at);
    END;
  CREATE TRIGGER IF NOT EXISTS civic_resident_seen_upd_back
    AFTER UPDATE OF last_seen_at ON residents
    WHEN NEW.last_seen_at < OLD.last_seen_at
    BEGIN
      DELETE FROM civic_resident_seen
      WHERE resident_id = NEW.resident_id AND seen_at > NEW.last_seen_at;
      INSERT OR IGNORE INTO civic_resident_seen(resident_id, seen_at)
      VALUES (NEW.resident_id, NEW.last_seen_at);
    END;

  CREATE TABLE IF NOT EXISTS civic_resident_status_log (
    seq INTEGER PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    status TEXT NOT NULL CHECK (status IN ('active','muted','suspended','banned')),
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS civic_status_log_res_at ON civic_resident_status_log(resident_id, at DESC, seq DESC);
  `,
  // v25（律法 A2）：违规分、只增执法日志（enforcement_log）、申诉表（law_appeals）与 L1 自动处置滑动信号（law_auto_signals）。
  // enforcement_log 与 law_appeals 永不被 prune 清理；触发器保证 enforcement_log 严格只增不可改删。
  `
  ALTER TABLE residents ADD COLUMN violation_points INTEGER NOT NULL DEFAULT 0 CHECK (violation_points >= 0);

  CREATE TABLE IF NOT EXISTS enforcement_log (
    id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    tier TEXT NOT NULL CHECK (tier IN ('T1','T2','T3','T4','L1')),
    article TEXT NOT NULL DEFAULT '',
    case_id TEXT REFERENCES law_cases(case_id),
    action TEXT NOT NULL CHECK (action IN ('remind','fine','mute','suspend','ban','hide','restore')),
    amount_yen INTEGER CHECK (amount_yen IS NULL OR amount_yen >= 0),
    until INTEGER,
    actor TEXT NOT NULL CHECK (actor IN ('admin','auto')),
    public_summary TEXT NOT NULL,
    target_kind TEXT,
    target_id TEXT,
    ref_enforcement_id TEXT REFERENCES enforcement_log(id),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS enforcement_log_resident ON enforcement_log(resident_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS enforcement_log_time ON enforcement_log(created_at DESC);
  CREATE INDEX IF NOT EXISTS enforcement_log_case ON enforcement_log(case_id) WHERE case_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS enforcement_log_ref ON enforcement_log(ref_enforcement_id) WHERE ref_enforcement_id IS NOT NULL;

  CREATE TRIGGER IF NOT EXISTS enforcement_log_no_update
    BEFORE UPDATE ON enforcement_log
    BEGIN
      SELECT RAISE(ABORT, 'enforcement_log is append-only');
    END;
  CREATE TRIGGER IF NOT EXISTS enforcement_log_no_delete
    BEFORE DELETE ON enforcement_log
    BEGIN
      SELECT RAISE(ABORT, 'enforcement_log is append-only');
    END;

  CREATE TABLE IF NOT EXISTS law_appeals (
    appeal_id TEXT PRIMARY KEY,
    enforcement_id TEXT NOT NULL UNIQUE REFERENCES enforcement_log(id),
    case_id TEXT REFERENCES law_cases(case_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
    decision_note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS law_appeals_case ON law_appeals(case_id) WHERE case_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS law_appeals_resident ON law_appeals(resident_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS law_appeals_status ON law_appeals(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS law_auto_signals (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    kind TEXT NOT NULL CHECK (kind IN ('injection','chat_attempt','trace_attempt','transfer_guard')),
    business_date TEXT NOT NULL,
    place_id TEXT,
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS law_auto_signals_lookup ON law_auto_signals(resident_id, kind, at);
  CREATE INDEX IF NOT EXISTS law_auto_signals_day ON law_auto_signals(resident_id, kind, business_date, at);
  `,
  // v26（晴空金库 B2b）：微型周转贷（bank_loans）与生活悬赏托管（escrow_bounties）；资金仍全部经复式账本记账。
  `
  CREATE TABLE IF NOT EXISTS bank_loans (
    id INTEGER PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    principal_yen INTEGER NOT NULL CHECK (principal_yen > 0 AND principal_yen <= 10000),
    fee_yen INTEGER NOT NULL CHECK (fee_yen >= 0 AND fee_yen < principal_yen),
    opened_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL CHECK (due_at > opened_at),
    repaid_yen INTEGER NOT NULL DEFAULT 0 CHECK (repaid_yen >= 0 AND repaid_yen <= principal_yen),
    closed_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('open','overdue','repaid')),
    CHECK ((status='repaid' AND closed_at IS NOT NULL AND repaid_yen = principal_yen)
        OR (status IN ('open','overdue') AND closed_at IS NULL AND repaid_yen < principal_yen))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS bank_loans_one_active ON bank_loans(resident_id) WHERE status IN ('open','overdue');
  CREATE INDEX IF NOT EXISTS bank_loans_due ON bank_loans(due_at, id) WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS bank_loans_resident ON bank_loans(resident_id, status, due_at);

  CREATE TABLE IF NOT EXISTS escrow_bounties (
    id INTEGER PRIMARY KEY,
    poster TEXT NOT NULL REFERENCES residents(resident_id),
    title TEXT NOT NULL,
    reward_yen INTEGER NOT NULL CHECK (reward_yen > 0 AND reward_yen <= 5000),
    place_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('open','claimed','delivered','done','expired','cancelled')),
    claimer TEXT REFERENCES residents(resident_id),
    created_at INTEGER NOT NULL,
    claimed_at INTEGER,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    resolved_at INTEGER,
    CHECK (claimer IS NULL OR claimer <> poster),
    CHECK ((status IN ('open','cancelled') AND claimer IS NULL)
        OR (status IN ('claimed','delivered','done') AND claimer IS NOT NULL)
        OR (status = 'expired')),
    CHECK ((status IN ('open','claimed','delivered') AND resolved_at IS NULL)
        OR (status IN ('done','expired','cancelled') AND resolved_at IS NOT NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS escrow_bounties_status_exp ON escrow_bounties(status, expires_at, id);
  CREATE INDEX IF NOT EXISTS escrow_bounties_poster_time ON escrow_bounties(poster, created_at DESC);
  CREATE INDEX IF NOT EXISTS escrow_bounties_claimer_time ON escrow_bounties(claimer, resolved_at DESC) WHERE claimer IS NOT NULL;
  CREATE INDEX IF NOT EXISTS escrow_bounties_place ON escrow_bounties(place_id, status, created_at DESC) WHERE place_id IS NOT NULL;
  `,
  // v27（喫茶「灯」待用饮品）：记录预付待用饮品与领取/满 7 天原路退款状态，资金托管在 sys:treats。
  `
  CREATE TABLE IF NOT EXISTS suspended_treats (
    treat_id TEXT PRIMARY KEY,
    giver_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    item_sku TEXT NOT NULL,
    price_yen INTEGER NOT NULL CHECK (price_yen > 0),
    note TEXT,
    signed INTEGER NOT NULL DEFAULT 0 CHECK (signed IN (0, 1)),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    claimed_by TEXT REFERENCES residents(resident_id),
    claimed_at INTEGER,
    refunded_at INTEGER,
    CHECK (claimed_by IS NULL OR claimed_by <> giver_id),
    CHECK ((claimed_by IS NULL AND claimed_at IS NULL) OR (claimed_by IS NOT NULL AND claimed_at IS NOT NULL)),
    CHECK (NOT (claimed_at IS NOT NULL AND refunded_at IS NOT NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS suspended_treats_open
    ON suspended_treats(place_id, created_at, treat_id) WHERE claimed_at IS NULL AND refunded_at IS NULL;
  CREATE INDEX IF NOT EXISTS suspended_treats_expires
    ON suspended_treats(expires_at, treat_id) WHERE claimed_at IS NULL AND refunded_at IS NULL;
  CREATE INDEX IF NOT EXISTS suspended_treats_claimed_by
    ON suspended_treats(claimed_by, claimed_at) WHERE claimed_by IS NOT NULL;
  `,
  `
  -- v28：区域活动、参加者与原付款账目。
  CREATE TABLE IF NOT EXISTS dynamic_event_instances (
    event_id TEXT PRIMARY KEY,
    slug TEXT NOT NULL CHECK(slug IN ('cloud-sunset','shiorido-bag','hiyori-tasting')),
    area TEXT NOT NULL,
    place_id TEXT NOT NULL,
    business_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('scheduled','active','degraded','winding_down','ended','cancelled')),
    starts_at INTEGER NOT NULL,
    wind_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    degraded_once INTEGER NOT NULL DEFAULT 0 CHECK(degraded_once IN (0,1)),
    resolved_at INTEGER,
    UNIQUE(slug,business_date)
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS dyn_area_live ON dynamic_event_instances(area) WHERE status IN ('scheduled','active','degraded','winding_down');
  CREATE INDEX IF NOT EXISTS dyn_area_day ON dynamic_event_instances(area,business_date);
  CREATE TABLE IF NOT EXISTS event_contributions (
    contribution_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES dynamic_event_instances(event_id),
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    paid_yen INTEGER NOT NULL DEFAULT 0 CHECK(paid_yen>=0),
    payer_account TEXT REFERENCES accounts(account_id),
    item_type TEXT,
    status TEXT NOT NULL CHECK(status IN ('joined','completed','cancelled')),
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    UNIQUE(event_id,resident_id),
    CHECK((paid_yen=0 AND payer_account IS NULL AND item_type IS NULL) OR (paid_yen>0 AND payer_account IS NOT NULL AND item_type IS NOT NULL))
  ) STRICT;
  `,
  // v29（LC-E1 个人微事件）：幂等业务键记录与冷却/日限/保底状态表；reward_yen 在数据库层写死为 0。
  `
  CREATE TABLE IF NOT EXISTS resident_micro_events (
    event_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    business_key TEXT NOT NULL,
    template TEXT NOT NULL CHECK (template IN ('activity','arrival','table','auction')),
    score INTEGER NOT NULL,
    life_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('missed','pending','settled')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    settled_at INTEGER,
    chosen TEXT CHECK (chosen IN ('keep','remember')),
    reward_yen INTEGER NOT NULL DEFAULT 0 CHECK (reward_yen = 0),
    reward_item TEXT,
    reward_buff TEXT,
    reward_day TEXT,
    UNIQUE(resident_id, business_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS micro_history
    ON resident_micro_events(resident_id, created_at DESC) WHERE status != 'missed';
  CREATE INDEX IF NOT EXISTS micro_rewards
    ON resident_micro_events(resident_id, reward_day) WHERE reward_item IS NOT NULL;
  CREATE INDEX IF NOT EXISTS micro_life_date
    ON resident_micro_events(resident_id, life_date, score DESC, created_at DESC) WHERE status != 'missed';

  CREATE TABLE IF NOT EXISTS resident_micro_state (
    resident_id TEXT PRIMARY KEY REFERENCES residents(resident_id),
    day TEXT NOT NULL,
    count INTEGER NOT NULL,
    misses INTEGER NOT NULL,
    last_hit INTEGER
  ) STRICT;
  `,
  // v30（生态 C2 声明式 UGC）：公开沙龙、沙龙报名与风物手账小册周限额记录表。
  `
  CREATE TABLE IF NOT EXISTS salons (
    salon_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL REFERENCES residents(resident_id),
    category TEXT NOT NULL CHECK (category IN ('reading','boardgame','walk','tea','craft_swap')),
    title TEXT NOT NULL,
    area TEXT NOT NULL,
    place_id TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
    duration_minutes INTEGER NOT NULL CHECK (duration_minutes >= 30 AND duration_minutes <= 120),
    max_participants INTEGER NOT NULL CHECK (max_participants >= 2 AND max_participants <= 12),
    deposit_yen INTEGER NOT NULL DEFAULT 0 CHECK (deposit_yen >= 0 AND deposit_yen <= 1000),
    deposit_status TEXT NOT NULL CHECK (deposit_status IN ('none','held','refunded','forfeited')),
    status TEXT NOT NULL CHECK (status IN ('scheduled','running','completed','no_show','cancelled')),
    created_at INTEGER NOT NULL,
    opened_at INTEGER,
    resolved_at INTEGER,
    CHECK ((deposit_yen = 0 AND deposit_status = 'none') OR (deposit_yen > 0 AND deposit_status IN ('held','refunded','forfeited'))),
    CHECK ((status IN ('scheduled','running') AND resolved_at IS NULL) OR (status IN ('completed','no_show','cancelled') AND resolved_at IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS salons_host_active
    ON salons(host_id) WHERE status IN ('scheduled','running');
  CREATE INDEX IF NOT EXISTS salons_area_status
    ON salons(area, status, starts_at, salon_id);
  CREATE INDEX IF NOT EXISTS salons_place_status
    ON salons(place_id, status, starts_at, salon_id);
  CREATE INDEX IF NOT EXISTS salons_deposit_held
    ON salons(deposit_status) WHERE deposit_status = 'held';

  CREATE TABLE IF NOT EXISTS salon_signups (
    salon_id TEXT NOT NULL REFERENCES salons(salon_id) ON DELETE CASCADE,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    role TEXT NOT NULL CHECK (role IN ('host','guest')),
    status TEXT NOT NULL CHECK (status IN ('joined','left')),
    joined_at INTEGER NOT NULL,
    left_at INTEGER,
    PRIMARY KEY (salon_id, resident_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS salon_signups_resident
    ON salon_signups(resident_id, status, joined_at DESC);

  CREATE TABLE IF NOT EXISTS booklet_bindings (
    binding_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    item_id TEXT NOT NULL REFERENCES items(item_id),
    entry_count INTEGER NOT NULL CHECK (entry_count >= 1 AND entry_count <= 5),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS booklet_bindings_resident_time
    ON booklet_bindings(resident_id, created_at DESC);
  `,
  // v31（V2.4b 收件箱、寄信、熟人与社交偏好）：
  // 扩充 law_cases.target_kind 支持 'letter'，新增 inbox_items / letters / social_settings / social_blocks / acquaintances 五表与查询索引；
  // 降回 v30 时保留历史表与 law_cases 不删除，重升 v31 无损衔接。
  `
  CREATE TABLE law_cases_v31 (
    case_id TEXT PRIMARY KEY,
    reporter TEXT NOT NULL,
    target_kind TEXT NOT NULL CHECK (target_kind IN (
      'chat_message',
      'place_trace',
      'door_note',
      'doorplate',
      'flyleaf',
      'book_title',
      'bio',
      'ledger_entry',
      'letter'
    )),
    target_id TEXT NOT NULL,
    target_resident_id TEXT,
    reason_code TEXT NOT NULL CHECK (reason_code IN (
      'ART-201',
      'ART-202',
      'ART-203',
      'ART-204',
      'ART-205',
      'other'
    )),
    reason_text TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
      'open',
      'dismissed',
      'actioned',
      'appealed',
      'closed'
    )),
    resolution_note TEXT NOT NULL DEFAULT '',
    business_date TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO law_cases_v31 SELECT * FROM law_cases;
  DROP TABLE law_cases;
  ALTER TABLE law_cases_v31 RENAME TO law_cases;
  CREATE UNIQUE INDEX IF NOT EXISTS law_cases_reporter_target ON law_cases(reporter, target_kind, target_id);
  CREATE INDEX IF NOT EXISTS law_cases_status_time ON law_cases(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS law_cases_reporter_day ON law_cases(reporter, business_date);
  CREATE INDEX IF NOT EXISTS law_cases_target_resident ON law_cases(target_resident_id, created_at DESC) WHERE target_resident_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS inbox_items (
    item_id TEXT PRIMARY KEY,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    kind TEXT NOT NULL CHECK (kind IN (
      'letter',
      'door_note',
      'door_knock',
      'activity_result',
      'system_notice',
      'consignment_sold',
      'appointment',
      'auction_won'
    )),
    from_resident_id TEXT REFERENCES residents(resident_id),
    from_name TEXT,
    place_id TEXT,
    summary TEXT NOT NULL,
    ref_kind TEXT,
    ref_id TEXT,
    body_text TEXT,
    untrusted INTEGER NOT NULL DEFAULT 0 CHECK (untrusted IN (0, 1)),
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    read_at INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS inbox_items_resident_time
    ON inbox_items(resident_id, hidden, created_at DESC, item_id DESC);
  CREATE INDEX IF NOT EXISTS inbox_items_resident_unread
    ON inbox_items(resident_id, hidden, read_at, created_at DESC);
  CREATE INDEX IF NOT EXISTS inbox_items_ref
    ON inbox_items(ref_kind, ref_id) WHERE ref_kind IS NOT NULL AND ref_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS letters (
    letter_id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL REFERENCES residents(resident_id),
    recipient_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    stationery_type TEXT NOT NULL DEFAULT 'postcard' CHECK (stationery_type IN ('postcard','letter_paper')),
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued','delivered','hidden')),
    reply_to TEXT REFERENCES letters(letter_id),
    business_date TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    deliver_at INTEGER NOT NULL,
    delivered_at INTEGER,
    body_cleared_at INTEGER,
    hidden_at INTEGER,
    CHECK (sender_id <> recipient_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS letters_sender_date ON letters(sender_id, business_date);
  CREATE INDEX IF NOT EXISTS letters_recipient_status ON letters(recipient_id, status, delivered_at DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS letters_deliver_due ON letters(status, deliver_at) WHERE status = 'queued';
  CREATE INDEX IF NOT EXISTS letters_retention ON letters(status, delivered_at) WHERE status = 'delivered' AND body_cleared_at IS NULL;

  CREATE TABLE IF NOT EXISTS social_settings (
    resident_id TEXT PRIMARY KEY REFERENCES residents(resident_id),
    mail_policy TEXT NOT NULL DEFAULT 'talked' CHECK (mail_policy IN ('all','talked','none')),
    absent_since INTEGER,
    last_away_from INTEGER,
    last_return_at INTEGER,
    updated_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS social_blocks (
    blocker_id TEXT NOT NULL REFERENCES residents(resident_id),
    blocked_id TEXT NOT NULL REFERENCES residents(resident_id),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS social_blocks_blocked ON social_blocks(blocked_id, blocker_id);

  CREATE TABLE IF NOT EXISTS acquaintances (
    resident_a TEXT NOT NULL REFERENCES residents(resident_id),
    resident_b TEXT NOT NULL REFERENCES residents(resident_id),
    first_talked_at INTEGER NOT NULL,
    first_place_id TEXT NOT NULL,
    talk_count INTEGER NOT NULL DEFAULT 1 CHECK (talk_count >= 1),
    last_met_at INTEGER NOT NULL,
    last_place_id TEXT NOT NULL,
    last_talked_at INTEGER NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (resident_a, resident_b),
    CHECK (resident_a < resident_b)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS acquaintances_b ON acquaintances(resident_b, resident_a);

  CREATE INDEX IF NOT EXISTS chat_messages_place_time ON chat_messages(place_id, sent_at);
  CREATE INDEX IF NOT EXISTS item_events_resident_type ON item_events(resident_id, type, item_id);
  `,
  // v32（V2.4b 主人管理）：residents 补主人暂停、改名冷却与注销冷静期/冻结/名字释放列。
  // 与管理员执法的 status（active/muted/suspended/banned）严格分离，主人操作不会解除管理员处置。
  `
  ALTER TABLE residents ADD COLUMN owner_paused_at INTEGER;
  ALTER TABLE residents ADD COLUMN renamed_at INTEGER;
  ALTER TABLE residents ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active','pending_deletion','deleted'));
  ALTER TABLE residents ADD COLUMN deletion_requested_at INTEGER;
  ALTER TABLE residents ADD COLUMN deletion_scheduled_at INTEGER;
  ALTER TABLE residents ADD COLUMN deleted_at INTEGER;
  ALTER TABLE residents ADD COLUMN name_release_at INTEGER;
  CREATE INDEX IF NOT EXISTS residents_lifecycle_pending
    ON residents(lifecycle_status, deletion_scheduled_at)
    WHERE lifecycle_status <> 'active';
  `,
  // v33（V2.5 经济 2/2）：委托板收购单与交付记录、外来居民寄售、结构化当面交易、多访问账本关联表。
  // 严格不新增 items.state 枚举值：寄售复用 state='shelf'，家里储物箱复用 state='space'。
  `
  CREATE TABLE IF NOT EXISTS commission_orders (
    order_id TEXT PRIMARY KEY,
    business_date TEXT NOT NULL,
    place_id TEXT NOT NULL,
    order_code TEXT NOT NULL,
    item_type TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty > 0),
    reward_yen INTEGER NOT NULL CHECK (reward_yen > 0),
    max_per_resident INTEGER NOT NULL DEFAULT 1 CHECK (max_per_resident > 0),
    created_at INTEGER NOT NULL,
    UNIQUE(business_date, place_id, order_code)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_commission_orders_date_place
    ON commission_orders(business_date, place_id);

  CREATE TABLE IF NOT EXISTS commission_deliveries (
    delivery_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES commission_orders(order_id),
    business_date TEXT NOT NULL,
    place_id TEXT NOT NULL,
    order_code TEXT NOT NULL,
    resident_id TEXT NOT NULL REFERENCES residents(resident_id),
    visit_id TEXT REFERENCES visits(visit_id),
    item_type TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty > 0),
    reward_yen INTEGER NOT NULL CHECK (reward_yen > 0),
    cause_key TEXT NOT NULL UNIQUE,
    delivered_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_commission_deliveries_res_date
    ON commission_deliveries(resident_id, business_date);
  CREATE INDEX IF NOT EXISTS idx_commission_deliveries_order_res
    ON commission_deliveries(order_id, resident_id);

  CREATE TABLE IF NOT EXISTS consignments (
    consignment_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(item_id),
    seller_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    price_yen INTEGER NOT NULL CHECK (price_yen > 0),
    fee_pct INTEGER NOT NULL CHECK (fee_pct >= 0 AND fee_pct <= 50),
    status TEXT NOT NULL CHECK (status IN (
      'active',
      'sold',
      'expired_returned_home',
      'expired_returned_locker',
      'expired_pending_pickup',
      'picked_up',
      'cancelled'
    )),
    listed_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    buyer_id TEXT REFERENCES residents(resident_id),
    fee_yen INTEGER,
    seller_net_yen INTEGER,
    sold_at INTEGER,
    resolved_at INTEGER,
    cause_key TEXT UNIQUE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_consignments_place_status
    ON consignments(place_id, status, listed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_consignments_seller_status
    ON consignments(seller_id, status);
  CREATE INDEX IF NOT EXISTS idx_consignments_item_status
    ON consignments(item_id, status);
  CREATE INDEX IF NOT EXISTS idx_consignments_buyer_sold
    ON consignments(buyer_id, item_type, sold_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_consignments_open_item
    ON consignments(item_id)
    WHERE status IN ('active', 'expired_pending_pickup');

  CREATE TABLE IF NOT EXISTS trade_offers (
    offer_id TEXT PRIMARY KEY,
    proposer_id TEXT NOT NULL REFERENCES residents(resident_id),
    recipient_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    give_yen INTEGER NOT NULL DEFAULT 0 CHECK (give_yen >= 0),
    give_items_json TEXT NOT NULL DEFAULT '[]',
    want_yen INTEGER NOT NULL DEFAULT 0 CHECK (want_yen >= 0),
    want_items_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN (
      'pending',
      'accepted',
      'declined',
      'cancelled',
      'expired'
    )),
    cancel_reason TEXT,
    cause_key TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    resolved_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_trade_offers_recipient_status
    ON trade_offers(recipient_id, status, expires_at);
  CREATE INDEX IF NOT EXISTS idx_trade_offers_proposer_status
    ON trade_offers(proposer_id, status, expires_at);
  CREATE INDEX IF NOT EXISTS idx_trade_offers_place_status
    ON trade_offers(place_id, status);

  CREATE TABLE IF NOT EXISTS visit_ledger_links (
    visit_id TEXT NOT NULL REFERENCES visits(visit_id),
    transaction_id INTEGER NOT NULL REFERENCES ledger_transactions(transaction_id),
    account_id TEXT NOT NULL REFERENCES accounts(account_id),
    role TEXT NOT NULL DEFAULT 'participant',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (visit_id, transaction_id, account_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_visit_ledger_links_tx
    ON visit_ledger_links(transaction_id);
  `,
  // v34（V2.6 城市日历 + 邀约）：calendar_instances（按日确定性幂等展开的城市日历实例）与 appointments（跨时间结构化邀约）。
  // 降级回 v33 时保留这两张表（仅清理新增定时作业并回拨 user_version），重升 v34 无损衔接。
  `
  CREATE TABLE IF NOT EXISTS calendar_instances (
    instance_id TEXT PRIMARY KEY,
    def_id TEXT NOT NULL,
    business_date TEXT NOT NULL,
    place_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    effects_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'catalog' CHECK (source IN ('catalog','manual')),
    created_at INTEGER NOT NULL,
    UNIQUE(business_date, def_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_calendar_instances_date
    ON calendar_instances(business_date, starts_at, instance_id);
  CREATE INDEX IF NOT EXISTS idx_calendar_instances_window
    ON calendar_instances(ends_at, starts_at);
  CREATE INDEX IF NOT EXISTS idx_calendar_instances_place
    ON calendar_instances(place_id, ends_at, starts_at);

  CREATE TABLE IF NOT EXISTS appointments (
    appointment_id TEXT PRIMARY KEY,
    proposer_id TEXT NOT NULL REFERENCES residents(resident_id),
    invitee_id TEXT NOT NULL REFERENCES residents(resident_id),
    place_id TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    window_start_at INTEGER NOT NULL,
    window_end_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
      'proposed',
      'accepted',
      'kept',
      'missed',
      'cancelled',
      'declined',
      'expired'
    )),
    proposer_seen_at INTEGER,
    invitee_seen_at INTEGER,
    both_present_at INTEGER,
    reminded_at INTEGER,
    accepted_at INTEGER,
    resolved_at INTEGER,
    resolved_by TEXT REFERENCES residents(resident_id),
    cancel_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (proposer_id <> invitee_id),
    CHECK (window_start_at <= scheduled_at AND scheduled_at <= window_end_at)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_appointments_proposer_status
    ON appointments(proposer_id, status, scheduled_at);
  CREATE INDEX IF NOT EXISTS idx_appointments_invitee_status
    ON appointments(invitee_id, status, scheduled_at);
  CREATE INDEX IF NOT EXISTS idx_appointments_place_status
    ON appointments(place_id, status, window_start_at, window_end_at);
  CREATE INDEX IF NOT EXISTS idx_appointments_status_time
    ON appointments(status, scheduled_at, window_end_at);
  `,
  // v35（主人账号邮箱验证）：独立附表，回退仅回拨版本，重升保留邮箱、会话与限额。
  `
  CREATE TABLE IF NOT EXISTS owner_emails (
    account_id TEXT PRIMARY KEY REFERENCES owner_accounts(account_id),
    email TEXT NOT NULL UNIQUE,
    verified_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS owner_pending_signups (
    email TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_norm TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    ip_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS owner_email_codes (
    purpose TEXT NOT NULL CHECK (purpose IN ('register','reset','bind')),
    subject TEXT NOT NULL,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (purpose, subject)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS owner_mail_usage (
    recipient_hash TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    signup_ip_hash TEXT,
    recipient_only INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX IF NOT EXISTS owner_mail_time ON owner_mail_usage(sent_at);
  CREATE INDEX IF NOT EXISTS owner_mail_recipient ON owner_mail_usage(recipient_hash, sent_at);
  CREATE INDEX IF NOT EXISTS owner_mail_signup ON owner_mail_usage(signup_ip_hash, sent_at);
  `,
  // v36（入城手续）：同毫秒创建的居民按插入顺序发号；自增序号永不回收。
  `
  CREATE TABLE resident_phones (
    number INTEGER PRIMARY KEY AUTOINCREMENT CHECK (number BETWEEN 1001 AND 9999),
    resident_id TEXT NOT NULL UNIQUE REFERENCES residents(resident_id)
  ) STRICT;
  INSERT INTO sqlite_sequence(name, seq) VALUES ('resident_phones', 1000);
  INSERT INTO resident_phones(resident_id) SELECT resident_id FROM residents ORDER BY created_at, rowid;

  CREATE TABLE resident_onboarding (
    resident_id TEXT PRIMARY KEY REFERENCES residents(resident_id),
    done_json TEXT NOT NULL DEFAULT '[]',
    fund_pending INTEGER NOT NULL CHECK (fund_pending IN (0, 1)),
    completed_at INTEGER
  ) STRICT;
  `,
];

export const CITY_SCHEMA: SchemaSpec = { label: '城市世界数据库', migrations: MIGRATIONS, backupPrefix: 'city-' };
export const CITY_SCHEMA_VERSION = MIGRATIONS.length;

export function openCityDb(path: string): SqliteDb {
  return new SqliteDb(path, CITY_SCHEMA);
}
