/**
 * 晴空都 M3-B：桌游茶屋同店成局 + 旧物密封竞拍会。
 */
import type { GameEnv } from '../core/game.js';
import type { EmbeddedEntry, EmbeddedSeatView } from '../core/runner.js';
import { GameRunner, todoOf } from '../core/runner.js';
import type { GameRecord, Seat } from '../core/types.js';
import { createRegistry } from '../games/index.js';
import { parseJson, type Row } from '../core/sqlite.js';
import { localParts, localToUtc, nextDate } from '../core/time.js';
import { isMementoType, place, placeHasCapability, placesWithCapability } from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityBadRequest, cityPrecondition } from './errors.js';
import { activeResidenceOf } from './housing.js';
import { homeBoxItems } from './housing-door.js';
import { addInboxItem } from './inbox.js';
import { AUCTION_ESCROW, SHOPS, accountBalance, ledger, lockerItems, purseOf, wallet } from './ledger.js';
import { noteMicroEvent } from './micro-events.js';
import { card } from './residents.js';
import type { CityResident, CityService } from './service.js';
import { spendable } from './trips.js';
import { effectiveVisitReturnSchedule, openVisitOf, type VisitRow } from './visits.js';
import { visitFundingOf } from './wallet-migration.js';

export const BOARDGAME_CHAYA_ID = 'ryokogai:boardgame-chaya';
export const AUCTION_HOUSE_RESIDENT = 'res:auction_house';
/** 旧物密封竞拍切日钟点（世界时区 04:00 切日，与打工日重置和每日对账一致）。 */
export const AUCTION_DAY_RESET_HOUR = 4;

export interface DailyAuctionSlotSpec {
  readonly key: 'noon' | 'evening';
  readonly label: string;
  readonly openHour: number;
  readonly openMinute: number;
  readonly closeHour: number;
  readonly closeMinute: number;
}

/** 每日固定两场旧物密封竞拍时刻（按 04:00 切日）：午间场 04:00–12:30 截标，晚间场 12:30–20:30 截标。 */
export const DAILY_AUCTION_SLOTS: readonly DailyAuctionSlotSpec[] = [
  { key: 'noon', label: '午间场', openHour: 4, openMinute: 0, closeHour: 12, closeMinute: 30 },
  { key: 'evening', label: '晚间场', openHour: 12, openMinute: 30, closeHour: 20, closeMinute: 30 },
] as const;

/** 给日历与排期共用的单场每日竞拍确定性描述（纯数据，不写库）。 */
export interface DailyAuctionSpec {
  readonly day: string;
  readonly slot: 'noon' | 'evening';
  readonly label: string;
  readonly place_id: string;
  readonly auction_id: string;
  readonly item_id: string;
  readonly item_type: string;
  readonly item_name: string;
  readonly edition: string;
  readonly provenance: string;
  readonly reserve_yen: number;
  readonly price_mode: 'first' | 'second';
  readonly opens_at_ms: number;
  readonly closes_at_ms: number;
}

/** 柜满溢出待领单的初始保质期（365 天；到期仍满会自动续期，绝不转入 lost_found）。 */
const AUCTION_PICKUP_HOLD_MS = 365 * 24 * 3600_000;
export const VENUE_GAME_TYPES = new Set(['liars_dice', 'color_chain']);
export const VENUE_ACTIONS = [
  'open_table',
  'join_table',
  'start_table',
  'game_act',
  'leave_table',
  'auction_bid',
  'auction_view',
] as const;

const sharedRunner = new GameRunner(createRegistry());
const PRACTICE_NAME = '茶屋的木偶';
const PRACTICE_WAIT_MS = 2 * 60_000;
const practiceId = (tableId: string) => `venue-practice:${tableId}`;
const practiceLabel = { name: PRACTICE_NAME, is_automaton: true } as const;
const practiceJob = (tableId: string) => `venue:table:${tableId}:practice`;
const practiceKey = (tableId: string) => `venue_practice:${tableId}`;
const hasPractice = (c: CityService, tableId: string) => c.db.getMeta(practiceKey(tableId)) === '1';
const clearPractice = (c: CityService, tableId: string) => c.db.run('DELETE FROM meta WHERE key = ?', practiceKey(tableId));

function practiceVisible(c: CityService, table: TableRow): boolean {
  // 已开局的陪练先打完；关开关只禁止新的补位和开局。
  return hasPractice(c, table.table_id) && (table.status === 'running' || (table.status === 'forming' && c.venueAutomatonEnabled));
}

function tableEntries(c: CityService, table: TableRow, seats: readonly SeatRow[]): EmbeddedEntry[] {
  const entries: EmbeddedEntry[] = seats.map((s) => {
    const p = c.mustResident(s.resident_id);
    return { id: p.resident_id, name: p.name, kind: p.origin === 'human' ? 'human' : 'agent' };
  });
  if (entries.length === 1 && practiceVisible(c, table)) {
    entries.push({ id: practiceId(table.table_id), name: PRACTICE_NAME, kind: 'agent' });
  }
  return entries;
}

function offerPractice(c: CityService, tableId: string, at: number): void {
  if (!c.venueAutomatonEnabled) return;
  const table = getVenueTable(c, tableId);
  if (!table || table.status !== 'forming' || table.place_id !== BOARDGAME_CHAYA_ID ||
      !VENUE_GAME_TYPES.has(table.game_type) || hasPractice(c, table.table_id) || at - table.created_at < PRACTICE_WAIT_MS) return;
  // 读全部占座历史：真人曾经入座就不补，即使后来离席。
  const seats = c.db.all<SeatRow & Row>('SELECT * FROM venue_table_seats WHERE table_id = ?', tableId);
  if (seats.length !== 1 || seats[0]!.left_at !== null ||
      !c.presentAt(table.place_id).some((r) => r.resident_id === seats[0]!.resident_id)) return;
  c.db.setMeta(practiceKey(tableId), '1');
  c.db.run('UPDATE venue_tables SET revision = revision + 1 WHERE table_id = ?', tableId);
  notifyTableParticipants(c, tableId, 'venue_table_updated', { table_id: tableId, automaton: practiceLabel }, at);
}

function playPractice(table: TableRow, rec: GameRecord, env: GameEnv, forfeited?: ReadonlySet<Seat>): boolean {
  const seat = rec.players.find((p) => p.id === practiceId(table.table_id))?.seat;
  if (seat === undefined) return false;
  let changed = false;
  // 彩牌特殊牌可能让同一座位连续行动；限制单次同步推进，不等待模型或网络。
  for (let i = 0; i < 24 && todoOf(rec, seat, env.now()); i++) {
    const action = sharedRunner.inst(rec, env).practiceAction(seat);
    if (!action) break;
    sharedRunner.act(rec, env, seat, { ...action }, forfeited);
    changed = true;
  }
  return changed;
}

function nextWake(rec: GameRecord): number | null {
  const ph = rec.phase;
  if (rec.status !== 'running' || !ph || ph.openedAt === null) return null;
  const times = [ph.deadline, ph.minDurationMs > 0 ? ph.openedAt + ph.minDurationMs : null].filter((t): t is number => t !== null);
  return times.length ? Math.min(...times) : null;
}

interface AuctionCatalogTemplate {
  key: string;
  itemType: string;
  itemName: string;
  edition: string;
  provenance: string;
  reserveYen: number;
  priceMode: 'first' | 'second';
}

const DAILY_AUCTION_POOL: readonly AuctionCatalogTemplate[] = [
  {
    key: 'rare-poem-1954',
    itemType: 'paperback',
    itemName: '古书店稀有旧书·初版诗集《雨夜抄》',
    edition: '1954年限定初版・带函套',
    provenance: '棱光街旧书肆流转孤本',
    reserveYen: 300,
    priceMode: 'first',
  },
  {
    key: 'showa-brass-lamp',
    itemType: 'antique_curio',
    itemName: '昭和古董台灯摆件·琥珀玻璃罩',
    edition: '昭和三十年代黄铜底座孤品',
    provenance: '路地裏茶屋寄售旧物',
    reserveYen: 500,
    priceMode: 'first',
  },
  {
    key: 'toto-tram-map',
    itemType: 'paperback',
    itemName: '手绘晴空都旧电车路线折页孤本',
    edition: '手绘石版复刻・编号01',
    provenance: '棱光街东口旧货市集',
    reserveYen: 250,
    priceMode: 'second',
  },
];

interface TableRow {
  table_id: string;
  place_id: string;
  game_type: string;
  options_json: string;
  status: 'forming' | 'running' | 'completed' | 'aborted';
  host_id: string;
  game_id: string | null;
  record_json: string | null;
  rng_state: string | null;
  revision: number;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  abort_reason: string | null;
}

interface SeatRow {
  table_id: string;
  resident_id: string;
  game_seat: number | null;
  joined_at: number;
  left_at: number | null;
  leave_reason: string | null;
}

interface AuctionRow {
  auction_id: string;
  place_id: string;
  item_id: string;
  item_name: string;
  item_type: string;
  reserve_yen: number;
  price_mode: 'first' | 'second';
  status: 'open' | 'settled' | 'unsold' | 'cancelled';
  opens_at: number;
  closes_at: number;
  settled_at: number | null;
  winner_id: string | null;
  winning_price: number | null;
  tie_broken: number;
  created_at: number;
}

interface BidRow {
  auction_id: string;
  resident_id: string;
  bid_yen: number;
  held_yen: number;
  visit_id: string | null;
  status: 'active' | 'withdrawn' | 'won' | 'lost' | 'refunded';
  placed_at: number;
  updated_at: number;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function assertAtVenue(r: CityResident, placeId: string): void {
  if (r.in_city !== 1) throw cityPrecondition('你现在不在城里。', 'not_in_city');
  if (r.trip_id || !r.place_id) throw cityPrecondition('你还在路上，到了再说。', 'in_transit');
  if (r.place_id !== placeId) throw cityPrecondition('必须先来到同一间桌游茶屋内才能参与。', 'not_at_venue', { required_place: placeId, current_place: r.place_id });
}

function activeSeatOfResident(c: CityService, residentId: string): (SeatRow & { place_id: string; status: TableRow['status'] }) | undefined {
  return c.db.get<(SeatRow & { place_id: string; status: TableRow['status'] }) & Row>(
    `SELECT s.*, t.place_id, t.status
     FROM venue_table_seats s
     JOIN venue_tables t ON t.table_id = s.table_id
     WHERE s.resident_id = ? AND s.left_at IS NULL AND t.status IN ('forming','running')
     LIMIT 1`,
    residentId,
  );
}

function activeSeatsOfTable(c: CityService, tableId: string): SeatRow[] {
  return c.db.all<SeatRow & Row>(
    'SELECT * FROM venue_table_seats WHERE table_id = ? AND left_at IS NULL ORDER BY joined_at, resident_id',
    tableId,
  );
}

function forfeitedSeatsOfTable(c: CityService, tableId: string): Set<Seat> {
  return new Set(
    c.db
      .all<{ game_seat: number } & Row>(
        'SELECT game_seat FROM venue_table_seats WHERE table_id = ? AND left_at IS NOT NULL AND game_seat IS NOT NULL',
        tableId,
      )
      .map((row) => Number(row.game_seat)),
  );
}

function scheduleTableTick(c: CityService, tableId: string, rec: GameRecord): void {
  const due = nextWake(rec);
  if (due !== null) c.reschedule('venue_table_tick', `venue:table:${tableId}:tick`, due, { tableId });
  else c.cancelJob(`venue:table:${tableId}:tick`);
}

function notifyTableParticipants(c: CityService, tableId: string, type: string, data: Record<string, unknown>, at: number): void {
  const targets = activeSeatsOfTable(c, tableId).map((s) => s.resident_id);
  if (targets.length > 0) c.emitTo(targets, type, data, at);
}

function notifyTableAndVenue(
  c: CityService,
  placeId: string,
  participantIds: readonly string[],
  type: string,
  data: Record<string, unknown>,
  at: number,
): void {
  const targets = [...new Set([...participantIds, ...c.presentAt(placeId).map((x) => x.resident_id)])];
  if (targets.length > 0) c.emitTo(targets, type, data, at);
}

function finalizeTableIfDone(c: CityService, table: TableRow, rec: GameRecord, at: number): boolean {
  if (rec.status === 'running') return false;
  const status = rec.status === 'aborted' ? 'aborted' : 'completed';
  c.db.run(
    'UPDATE venue_tables SET status = ?, record_json = ?, ended_at = ?, revision = revision + 1 WHERE table_id = ?',
    status,
    JSON.stringify(rec),
    at,
    table.table_id,
  );
  c.cancelJob(`venue:table:${table.table_id}:tick`);
  if (hasPractice(c, table.table_id)) clearPractice(c, table.table_id);
  const remaining = activeSeatsOfTable(c, table.table_id);
  if (status === 'completed') {
    for (const s of remaining) noteMicroEvent(c, s.resident_id, `table:${table.table_id}`, 'table');
  }
  c.db.run(
    'UPDATE venue_table_seats SET left_at = ?, leave_reason = COALESCE(leave_reason, ?) WHERE table_id = ? AND left_at IS NULL',
    at,
    status === 'aborted' ? 'table_aborted' : 'game_completed',
    table.table_id,
  );
  notifyTableAndVenue(
    c,
    table.place_id,
    remaining.map((s) => s.resident_id),
    'venue_table_ended',
    {
      table_id: table.table_id,
      place_id: table.place_id,
      game: table.game_type,
      status,
      winner_seats: rec.result?.winnerSeats ?? [],
      winner_team: rec.result?.winnerTeam ?? '',
      reason: rec.result?.reason ?? '',
    },
    at,
  );
  return true;
}

function runTableTick(c: CityService, tableId: string, at: number): void {
  const table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', tableId);
  if (!table || table.status !== 'running' || !table.record_json) return;
  const rec = JSON.parse(table.record_json) as GameRecord;
  const forfeited = forfeitedSeatsOfTable(c, tableId);
  const env: GameEnv = { now: () => at, rng: c.rng };
  const ticked = sharedRunner.tick(rec, env, forfeited);
  const changed = playPractice(table, rec, env, forfeited) || ticked;
  if (finalizeTableIfDone(c, table, rec, at)) return;
  if (changed) {
    c.db.run('UPDATE venue_tables SET record_json = ?, revision = revision + 1 WHERE table_id = ?', JSON.stringify(rec), tableId);
    notifyTableParticipants(c, tableId, 'venue_table_updated', { table_id: tableId, round: rec.round, phase: rec.phase?.key ?? null }, at);
  }
  scheduleTableTick(c, tableId, rec);
}

export function leaveTableCore(c: CityService, residentId: string, reason: string, at: number): void {
  const seat = activeSeatOfResident(c, residentId);
  if (!seat) return;
  const table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', seat.table_id);
  if (!table) return;
  c.db.run(
    'UPDATE venue_table_seats SET left_at = ?, leave_reason = ? WHERE table_id = ? AND resident_id = ?',
    at,
    reason,
    table.table_id,
    residentId,
  );
  const remaining = activeSeatsOfTable(c, table.table_id);
  if (table.status === 'forming') {
    if (remaining.length === 0) {
      c.db.run(
        "UPDATE venue_tables SET status = 'aborted', ended_at = ?, abort_reason = ?, revision = revision + 1 WHERE table_id = ?",
        at,
        reason,
        table.table_id,
      );
    } else if (table.host_id === residentId) {
      c.db.run('UPDATE venue_tables SET host_id = ?, revision = revision + 1 WHERE table_id = ?', remaining[0]!.resident_id, table.table_id);
    }
    notifyTableAndVenue(
      c,
      table.place_id,
      remaining.map((s) => s.resident_id),
      'venue_table_left',
      { table_id: table.table_id, resident_id: residentId, reason },
      at,
    );
    if (remaining.length === 0 && (c.venueAutomatonEnabled || hasPractice(c, table.table_id))) {
      c.cancelJob(practiceJob(table.table_id));
      clearPractice(c, table.table_id);
    }
    return;
  }
  if (table.status === 'running' && table.record_json) {
    const rec = JSON.parse(table.record_json) as GameRecord;
    const env: GameEnv = { now: () => at, rng: c.rng };
    if (remaining.length === 0) {
      sharedRunner.abort(rec, env, `all_left:${reason}`);
      finalizeTableIfDone(c, table, rec, at);
      return;
    }
    const forfeited = forfeitedSeatsOfTable(c, table.table_id);
    sharedRunner.tick(rec, env, forfeited);
    playPractice(table, rec, env, forfeited);
    if (finalizeTableIfDone(c, table, rec, at)) return;
    c.db.run('UPDATE venue_tables SET record_json = ?, revision = revision + 1 WHERE table_id = ?', JSON.stringify(rec), table.table_id);
    scheduleTableTick(c, table.table_id, rec);
    notifyTableAndVenue(
      c,
      table.place_id,
      remaining.map((s) => s.resident_id),
      'venue_table_left',
      { table_id: table.table_id, resident_id: residentId, reason },
      at,
    );
  }
}

function doOpenTable(c: CityService, r: CityResident, a: Record<string, unknown>, at: number): Record<string, unknown> {
  assertAtVenue(r, BOARDGAME_CHAYA_ID);
  if (activeSeatOfResident(c, r.resident_id)) {
    throw cityPrecondition('你已经坐在一张牌桌上了，先退出当前牌桌再开新桌。', 'already_seated');
  }
  const game = str(a.game) || 'liars_dice';
  if (!VENUE_GAME_TYPES.has(game)) {
    throw cityBadRequest('桌游茶屋目前支持：liars_dice（大话骰）、color_chain（彩牌接龙）。', 'unsupported_game');
  }
  const def = sharedRunner.def(game);
  const rawOptions = a.options && typeof a.options === 'object' && !Array.isArray(a.options) ? (a.options as Record<string, unknown>) : {};
  const parsed = def.optionsSchema.safeParse(rawOptions);
  if (!parsed.success) {
    throw cityBadRequest(`牌桌选项无效：${parsed.error.issues.map((i) => i.message).join('；')}`, 'invalid_options');
  }
  const tableId = c.id('tbl');
  c.db.run(
    "INSERT INTO venue_tables(table_id, place_id, game_type, options_json, status, host_id, created_at) VALUES (?,?,?,?,'forming',?,?)",
    tableId,
    BOARDGAME_CHAYA_ID,
    game,
    JSON.stringify(parsed.data),
    r.resident_id,
    at,
  );
  c.db.run('INSERT INTO venue_table_seats(table_id, resident_id, joined_at) VALUES (?,?,?)', tableId, r.resident_id, at);
  if (c.venueAutomatonEnabled) c.schedule('venue_table_practice', practiceJob(tableId), at + PRACTICE_WAIT_MS, { tableId });
  c.emitTo(
    c.presentAt(BOARDGAME_CHAYA_ID).map((x) => x.resident_id),
    'venue_table_opened',
    { table_id: tableId, place_id: BOARDGAME_CHAYA_ID, game, name: def.name, host: card(r) },
    at,
  );
  return { status: 'completed', table_id: tableId, game, min_players: def.minPlayers, max_players: def.maxPlayers };
}

function doJoinTable(c: CityService, r: CityResident, a: Record<string, unknown>, at: number): Record<string, unknown> {
  assertAtVenue(r, BOARDGAME_CHAYA_ID);
  if (activeSeatOfResident(c, r.resident_id)) {
    throw cityPrecondition('你已经坐在一张牌桌上了。', 'already_seated');
  }
  const requestedId = str(a.table_id);
  let table: TableRow | undefined;
  if (requestedId) {
    table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', requestedId);
  } else {
    const forming = c.db.all<TableRow & Row>(
      "SELECT * FROM venue_tables WHERE place_id = ? AND status = 'forming' ORDER BY created_at",
      BOARDGAME_CHAYA_ID,
    );
    if (forming.length === 1) table = forming[0];
    else if (forming.length > 1) throw cityBadRequest('茶屋里有多张凑桌中的牌桌，请指定 table_id。', 'ambiguous_table');
  }
  if (!table || table.place_id !== BOARDGAME_CHAYA_ID) throw new CityError('NOT_FOUND', '没有这张牌桌。', 'no_such_table');
  if (table.status !== 'forming') throw cityPrecondition('这张牌桌已经开局或结束了。', 'table_not_forming');
  const def = sharedRunner.def(table.game_type);
  const seats = activeSeatsOfTable(c, table.table_id);
  if (seats.length >= def.maxPlayers) throw cityPrecondition('这张牌桌已经满员了。', 'table_full');
  c.db.run(
    'INSERT OR REPLACE INTO venue_table_seats(table_id, resident_id, game_seat, joined_at, left_at, leave_reason) VALUES (?,?,NULL,?,NULL,NULL)',
    table.table_id,
    r.resident_id,
    at,
  );
  // 真人席优先：开局前入座即替下虚拟席，且不再补位。
  if (hasPractice(c, table.table_id)) clearPractice(c, table.table_id);
  c.cancelJob(practiceJob(table.table_id));
  notifyTableAndVenue(
    c,
    table.place_id,
    activeSeatsOfTable(c, table.table_id).map((s) => s.resident_id),
    'venue_table_joined',
    { table_id: table.table_id, who: card(r) },
    at,
  );
  return { status: 'completed', table_id: table.table_id, players: seats.length + 1 };
}

function doStartTable(c: CityService, r: CityResident, a: Record<string, unknown>, at: number): Record<string, unknown> {
  assertAtVenue(r, BOARDGAME_CHAYA_ID);
  const mySeat = activeSeatOfResident(c, r.resident_id);
  const tableId = str(a.table_id) || mySeat?.table_id || '';
  if (!tableId) throw cityPrecondition('你当前不在任何牌桌上，请先开桌或入座。', 'not_seated');
  const table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', tableId);
  if (!table || table.place_id !== BOARDGAME_CHAYA_ID) throw new CityError('NOT_FOUND', '没有这张牌桌。', 'no_such_table');
  if (table.status !== 'forming') throw cityPrecondition('这张牌桌不在等待开局状态。', 'table_not_forming');
  const seats = activeSeatsOfTable(c, table.table_id);
  if (!seats.some((s) => s.resident_id === r.resident_id)) throw cityPrecondition('只有同桌在座的人才能开局。', 'not_seated');
  for (const s of seats) {
    const p = c.mustResident(s.resident_id);
    if (p.in_city !== 1 || p.trip_id || p.place_id !== table.place_id) {
      throw cityPrecondition(`${p.name}已经不在茶屋里了。`, 'player_not_at_venue');
    }
  }
  const entries = tableEntries(c, table, seats);
  const gameId = c.id('vg');
  const env: GameEnv = { now: () => at, rng: c.rng };
  let rec: GameRecord;
  try {
    rec = sharedRunner.create(
      {
        gameId,
        worldId: c.worldId,
        activityId: table.table_id,
        type: table.game_type,
        options: parseJson<Record<string, unknown>>(table.options_json, {}),
        entries,
      },
      env,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw cityPrecondition(msg, 'cannot_start_table');
  }
  c.cancelJob(practiceJob(table.table_id));
  playPractice(table, rec, env);
  for (const p of rec.players) {
    c.db.run('UPDATE venue_table_seats SET game_seat = ? WHERE table_id = ? AND resident_id = ?', p.seat, table.table_id, p.id);
  }
  c.db.run(
    "UPDATE venue_tables SET status = 'running', game_id = ?, record_json = ?, started_at = ?, revision = revision + 1 WHERE table_id = ?",
    gameId,
    JSON.stringify(rec),
    at,
    table.table_id,
  );
  scheduleTableTick(c, table.table_id, rec);
  notifyTableAndVenue(
    c,
    table.place_id,
    seats.map((s) => s.resident_id),
    'venue_table_started',
    { table_id: table.table_id, game: table.game_type, game_id: gameId },
    at,
  );
  return { status: 'completed', table_id: table.table_id, game: table.game_type, game_id: gameId };
}

function doGameAct(c: CityService, r: CityResident, a: Record<string, unknown>, at: number): Record<string, unknown> {
  assertAtVenue(r, BOARDGAME_CHAYA_ID);
  const mySeat = activeSeatOfResident(c, r.resident_id);
  const tableId = str(a.table_id) || mySeat?.table_id || '';
  if (!mySeat || mySeat.table_id !== tableId) throw cityPrecondition('你当前不在进行中的牌桌上。', 'not_seated');
  const table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', tableId);
  if (!table || table.status !== 'running' || !table.record_json) throw cityPrecondition('这张牌桌没有在进行中。', 'table_not_running');
  if (mySeat.game_seat === null) throw cityPrecondition('座位还没有分配。', 'no_seat');
  const rec = JSON.parse(table.record_json) as GameRecord;
  const forfeited = forfeitedSeatsOfTable(c, table.table_id);
  const env: GameEnv = { now: () => at, rng: c.rng };
  const rawInput = (a.input && typeof a.input === 'object' && !Array.isArray(a.input) ? a.input : a) as Record<string, unknown>;
  const actionName = str(rawInput.game_action ?? rawInput.move ?? rawInput.action);
  if (!actionName || actionName === 'game_act') throw cityBadRequest('请指定游戏动作。', 'missing_game_action');
  let message: string;
  try {
    message = sharedRunner.act(rec, env, mySeat.game_seat, { ...rawInput, action: actionName } as never, forfeited);
    playPractice(table, rec, env, forfeited);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw cityBadRequest(msg, 'invalid_game_action');
  }
  const done = finalizeTableIfDone(c, table, rec, at);
  if (!done) {
    c.db.run('UPDATE venue_tables SET record_json = ?, revision = revision + 1 WHERE table_id = ?', JSON.stringify(rec), table.table_id);
    scheduleTableTick(c, table.table_id, rec);
    notifyTableParticipants(c, table.table_id, 'venue_table_updated', { table_id: table.table_id, round: rec.round, phase: rec.phase?.key ?? null }, at);
  }
  return { status: 'completed', table_id: table.table_id, message, game_status: rec.status };
}

function doLeaveTable(c: CityService, r: CityResident, at: number): Record<string, unknown> {
  const seat = activeSeatOfResident(c, r.resident_id);
  if (!seat) throw cityPrecondition('你当前不在任何牌桌上。', 'not_seated');
  leaveTableCore(c, r.resident_id, 'self_leave', at);
  return { status: 'completed', table_id: seat.table_id };
}

export function ensureAuctionHouse(c: CityService): void {
  const now = c.now();
  c.db.run(
    "INSERT OR IGNORE INTO principals(principal_id, provider, subject, kind, display_name, created_at) VALUES ('prin:auction_house','system','auction_house','agent','旧物竞拍行',?)",
    now,
  );
  // 仅作为未成交拍品在 items 表的外键占位主体，不参与城市在场/活跃居民统计，故 in_city=0 且 last_seen_at=0。
  c.db.run(
    "INSERT OR IGNORE INTO residents(resident_id, principal_id, name, bio, origin, in_city, created_at, last_seen_at) VALUES (?,'prin:auction_house','旧物竞拍行','','external',0,?,0)",
    AUCTION_HOUSE_RESIDENT,
    now,
  );
}

export interface CreateAuctionInput {
  auctionId?: string;
  placeId?: string;
  itemId?: string;
  itemType: string;
  itemName: string;
  reserveYen: number;
  priceMode?: 'first' | 'second';
  opensAt?: number;
  closesAt: number;
  meta?: Record<string, unknown>;
}

export function createVenueAuction(c: CityService, input: CreateAuctionInput, at?: number): AuctionRow {
  const existingType = input.itemId
    ? c.db.get<{ type: string }>('SELECT type FROM items WHERE item_id = ?', input.itemId)?.type
    : undefined;
  if (isMementoType(input.itemType) || (existingType !== undefined && isMementoType(existingType))) {
    throw cityPrecondition('纪念小物不能拍卖。', 'memento_not_marketable');
  }
  return c.commit(() => {
    ensureAuctionHouse(c);
    const now = at ?? c.now();
    const placeId = input.placeId ?? defaultVenuePlaceId('auction_house');
    const auctionId = input.auctionId ?? c.id('auc');
    const itemId = input.itemId ?? c.id('curio');
    const meta = { domain: 'city_auction', title: input.itemName, auction_id: auctionId, ...(input.meta ?? {}) };
    c.db.run(
      "INSERT OR IGNORE INTO items(item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json, borrowed_from, visit_id, state, created_at, updated_at) VALUES (?, ?, ?, 1, 1, NULL, NULL, ?, NULL, NULL, 'space', ?, ?)",
      itemId,
      AUCTION_HOUSE_RESIDENT,
      input.itemType,
      JSON.stringify(meta),
      now,
      now,
    );
    const opensAt = input.opensAt ?? now;
    c.db.run(
      "INSERT INTO venue_auctions(auction_id, place_id, item_id, item_name, item_type, reserve_yen, price_mode, status, opens_at, closes_at, created_at) VALUES (?,?,?,?,?,?,?,'open',?,?,?)",
      auctionId,
      placeId,
      itemId,
      input.itemName,
      input.itemType,
      input.reserveYen,
      input.priceMode ?? 'first',
      opensAt,
      input.closesAt,
      now,
    );
    c.reschedule('venue_auction_settle', `venue:auction:${auctionId}:settle`, input.closesAt, { auctionId });
    // 仅在场次已进入可出价窗口时广播开场事件；04:00 预生成的晚间场待 12:30 切换时再通知在店旁观者
    if (opensAt <= now && input.closesAt > now) {
      const present = c.presentAt(placeId).map((x) => x.resident_id);
      if (present.length > 0) {
        c.emitTo(
          present,
          'auction_opened',
          {
            auction_id: auctionId,
            place_id: placeId,
            item_id: itemId,
            item_name: input.itemName,
            reserve_yen: input.reserveYen,
            closes_at_ms: input.closesAt,
          },
          now,
        );
      }
    }
    return c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId)!;
  });
}

/** 从目录能力声明查找默认场馆地点 ID（缺省回退桌游茶屋）。 */
export function defaultVenuePlaceId(kind: 'game_tables' | 'auction_house'): string {
  return placesWithCapability(kind)[0]?.place.id ?? BOARDGAME_CHAYA_ID;
}

/** 计算竞拍业务日（世界时区 04:00 切日：00:00–03:59 归前一天，04:00 起归当天）。 */
export function auctionBusinessDate(timezone: string, at: number): string {
  const lp = localParts(timezone, at);
  return lp.hour < AUCTION_DAY_RESET_HOUR ? nextDate(lp.date, -1) : lp.date;
}

/**
 * 纯函数：按业务日确定性生成当天两场（午间、晚间）旧物密封竞拍规格（供排期与城市日历共用，绝不写库）。
 * 同日两场保证从 DAILY_AUCTION_POOL 选出不同拍品，auction_id / item_id 严格可推算。
 */
export function dailyAuctionsFor(
  day: string,
  opts?: { timezone?: string; placeId?: string },
): DailyAuctionSpec[] {
  const timezone = opts?.timezone ?? 'Asia/Tokyo';
  const placeId = opts?.placeId ?? defaultVenuePlaceId('auction_house');
  const dayHash = [...day].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 0);
  return DAILY_AUCTION_SLOTS.map((slot, slotIdx) => {
    const tpl = DAILY_AUCTION_POOL[(dayHash + slotIdx) % DAILY_AUCTION_POOL.length]!;
    return {
      day,
      slot: slot.key,
      label: slot.label,
      place_id: placeId,
      auction_id: `auc:${day}:${slot.key}:${tpl.key}`,
      item_id: `curio:${day}:${slot.key}:${tpl.key}`,
      item_type: tpl.itemType,
      item_name: tpl.itemName,
      edition: tpl.edition,
      provenance: tpl.provenance,
      reserve_yen: tpl.reserveYen,
      price_mode: tpl.priceMode,
      opens_at_ms: localToUtc(timezone, day, slot.openHour, slot.openMinute),
      closes_at_ms: localToUtc(timezone, day, slot.closeHour, slot.closeMinute),
    };
  });
}

function specToPreviewRow(spec: DailyAuctionSpec, at: number): AuctionRow {
  return {
    auction_id: spec.auction_id,
    place_id: spec.place_id,
    item_id: spec.item_id,
    item_name: spec.item_name,
    item_type: spec.item_type,
    reserve_yen: spec.reserve_yen,
    price_mode: spec.price_mode,
    status: 'open',
    opens_at: spec.opens_at_ms,
    closes_at: spec.closes_at_ms,
    settled_at: null,
    winner_id: null,
    winning_price: null,
    tie_broken: 0,
    created_at: at,
  };
}

/** 纯只读预览当天尚未截标且尚未入库的每日固定竞拍场次列表（供能力注册表 preflight 使用，绝不写库）。 */
export function previewDailyAuctionsAt(c: CityService, placeId: string, at: number): AuctionRow[] {
  const day = auctionBusinessDate(c.params.timezone, at);
  const specs = dailyAuctionsFor(day, { timezone: c.params.timezone, placeId });
  const out: AuctionRow[] = [];
  for (const spec of specs) {
    if (spec.closes_at_ms <= at) continue;
    if (c.db.get('SELECT 1 AS x FROM venue_auctions WHERE auction_id = ?', spec.auction_id)) continue;
    out.push(specToPreviewRow(spec, at));
  }
  return out;
}

/** 纯只读预览当前时刻正在开放可出价、但尚未入库的每日固定竞拍场次（供能力注册表 preflight 使用，绝不写库）。 */
export function previewDailyAuctionAt(c: CityService, placeId: string, at: number): AuctionRow | undefined {
  const openCount = c.db.scalar(
    "SELECT COUNT(*) FROM venue_auctions WHERE place_id = ? AND status = 'open' AND opens_at <= ? AND closes_at > ?",
    placeId,
    at,
    at,
  );
  if (openCount > 0) return undefined;
  return previewDailyAuctionsAt(c, placeId, at).find((row) => row.opens_at <= at && row.closes_at > at);
}

/** 确保当天尚未截标的每日两场固定竞拍均已落盘（幂等，不要求茶屋有人在场）。返回本次新创建的 auction_id 集合。 */
export function ensureDailyAuctionsAt(c: CityService, placeId: string, at: number): Set<string> {
  const created = new Set<string>();
  const day = auctionBusinessDate(c.params.timezone, at);
  const specs = dailyAuctionsFor(day, { timezone: c.params.timezone, placeId });
  const pending = specs.filter((spec) => spec.closes_at_ms > at);
  if (pending.length === 0) return created;

  c.commit(() => {
    const missing = pending.filter(
      (spec) => !c.db.get('SELECT 1 AS x FROM venue_auctions WHERE auction_id = ?', spec.auction_id),
    );
    if (missing.length === 0) return;
    ensureAuctionHouse(c);
    for (const spec of missing) {
      createVenueAuction(
        c,
        {
          auctionId: spec.auction_id,
          placeId,
          itemId: spec.item_id,
          itemType: spec.item_type,
          itemName: spec.item_name,
          reserveYen: spec.reserve_yen,
          priceMode: spec.price_mode,
          opensAt: spec.opens_at_ms,
          closesAt: spec.closes_at_ms,
          meta: { edition: spec.edition, provenance: spec.provenance, day: spec.day, slot: spec.slot },
        },
        at,
      );
      created.add(spec.auction_id);
    }
  });
  return created;
}

export function ensureDailyAuctions(c: CityService, at: number): Set<string> {
  return ensureDailyAuctionsAt(c, defaultVenuePlaceId('auction_house'), at);
}

/** 安排下一个世界时区 04:00 的每日竞拍生成作业（无人到场时也会在切日自动生成当天两场）。 */
function scheduleNextDailyAuctionRollover(c: CityService, now: number): void {
  const tz = c.params.timezone;
  const bizDay = auctionBusinessDate(tz, now);
  const nextBizDay = nextDate(bizDay, 1);
  const due = localToUtc(tz, nextBizDay, AUCTION_DAY_RESET_HOUR, 0);
  c.schedule('venue_auction_daily', `venue:auction:daily:${nextBizDay}`, due, { day: nextBizDay });
}

type AuctionDeliveryResult =
  | { destination: 'home_box' }
  | { destination: 'locker' }
  | { destination: 'pickup_hold'; depositId: string; pickupPlaceId: string };

/**
 * 截标发货：有活跃城内住处且家里储物箱有空位 → 家里储物箱（state='space'）；
 * 否则个人储物柜有空位 → 个人储物柜（state='locker'）；
 * 个人储物柜也满 → 留原竞拍茶屋待中标者本人领取（locker_deposits dep_auc_ 自领单，到期自动续期，绝不送车站也不进 lost_found）。
 */
function deliverAuctionWonItem(
  c: CityService,
  auction: AuctionRow,
  winnerResident: CityResident,
  winnerVisitId: string | null,
  at: number,
): AuctionDeliveryResult {
  if (c.housingEffective && winnerResident.origin !== 'house' && activeResidenceOf(c, winnerResident.resident_id)) {
    const box = homeBoxItems(c, winnerResident.resident_id);
    const boxQty = box.reduce((n, i) => n + i.quantity, 0);
    if (box.length + 1 <= c.params.maxHomeBoxEntries && boxQty + 1 <= c.params.maxHomeBoxQty) {
      c.db.run(
        "UPDATE items SET owner_id = ?, state = 'space', visit_id = NULL, updated_at = ? WHERE item_id = ?",
        winnerResident.resident_id,
        at,
        auction.item_id,
      );
      return { destination: 'home_box' };
    }
  }

  const locker = lockerItems(c, winnerResident.resident_id);
  const lockerQty = locker.reduce((n, i) => n + i.quantity, 0);
  if (locker.length + 1 <= c.params.maxLockerEntries && lockerQty + 1 <= c.params.maxLockerQty) {
    c.db.run(
      "UPDATE items SET owner_id = ?, state = 'locker', visit_id = ?, updated_at = ? WHERE item_id = ?",
      winnerResident.resident_id,
      winnerVisitId,
      at,
      auction.item_id,
    );
    return { destination: 'locker' };
  }

  // 柜满留原店待领：按举办竞拍的原茶屋（auction.place_id）保留中标者本人的免凭条 locker_deposits（前缀 dep_auc_，绝不送车站也不转入 lost_found）
  const pickupPlaceId = auction.place_id;
  const depositId = c.id('dep_auc');
  const expiresAt = at + AUCTION_PICKUP_HOLD_MS;
  c.db.run(
    "UPDATE items SET owner_id = ?, state = 'locker', visit_id = ?, updated_at = ? WHERE item_id = ?",
    winnerResident.resident_id,
    winnerVisitId,
    at,
    auction.item_id,
  );
  c.db.run(
    "INSERT INTO locker_deposits(deposit_id, item_id, sender_id, recipient_id, voucher_hash, place_id, type, quantity, status, created_at, expires_at, resolved_at, claimed_by) VALUES (?,?,?,?,NULL,?,?,1,'active',?,?,NULL,NULL)",
    depositId,
    auction.item_id,
    winnerResident.resident_id,
    winnerResident.resident_id,
    pickupPlaceId,
    auction.item_type,
    at,
    expiresAt,
  );
  c.schedule('locker_expire', `locker:${depositId}`, expiresAt, { depositId });
  return { destination: 'pickup_hold', depositId, pickupPlaceId };
}

/** 截标后若同一场馆恰好有预生成的下一场在此时进入可出价窗（如午间 12:30 切晚间场），通知在店旁观者刷新。 */
function notifyTransitionedOpenAuctions(
  c: CityService,
  placeId: string,
  closedAt: number,
  at: number,
  alreadyEmittedIds: ReadonlySet<string>,
): void {
  const present = c.presentAt(placeId).map((x) => x.resident_id);
  if (present.length === 0) return;
  const newlyActive = c.db.all<AuctionRow & Row>(
    "SELECT * FROM venue_auctions WHERE place_id = ? AND status = 'open' AND opens_at = ? AND opens_at <= ? AND closes_at > ? ORDER BY closes_at ASC",
    placeId,
    closedAt,
    at,
    at,
  );
  for (const row of newlyActive) {
    if (alreadyEmittedIds.has(row.auction_id)) continue;
    c.emitTo(
      present,
      'auction_opened',
      {
        auction_id: row.auction_id,
        place_id: row.place_id,
        item_id: row.item_id,
        item_name: row.item_name,
        reserve_yen: row.reserve_yen,
        closes_at_ms: row.closes_at,
      },
      at,
    );
  }
}

export function withdrawAuctionBids(c: CityService, residentId: string, reason: string, at: number): void {
  const bids = c.db.all<(BidRow & { item_name: string }) & Row>(
    `SELECT b.*, a.item_name
     FROM venue_auction_bids b
     JOIN venue_auctions a ON a.auction_id = b.auction_id
     WHERE b.resident_id = ? AND b.status = 'active' AND a.status = 'open'`,
    residentId,
  );
  for (const b of bids) {
    if (b.held_yen > 0) {
      ledger(
        c,
        `auction:withdraw:${b.auction_id}:${residentId}:${at}`,
        'auction_refund',
        `竞拍撤回解冻：${b.item_name}`,
        [[AUCTION_ESCROW, -b.held_yen], [purseOf(residentId), b.held_yen]],
        b.visit_id,
      );
    }
    c.db.run(
      "UPDATE venue_auction_bids SET status = 'withdrawn', held_yen = 0, updated_at = ? WHERE auction_id = ? AND resident_id = ?",
      at,
      b.auction_id,
      residentId,
    );
    c.emitTo([residentId], 'auction_withdrawn', { auction_id: b.auction_id, reason, refunded_yen: b.held_yen }, at);
  }
}

// The auction status guard and the refund share one transaction with the notice.
// Never include the winner's identity in a bidder's private inbox.
function notifyRefund(c: CityService, auction: AuctionRow, bid: BidRow, at: number, price?: number) {
  if (!c.inboxEffective || c.mustResident(bid.resident_id).origin === 'house') return;
  const venue = place(auction.place_id)?.name ?? auction.place_id;
  const result = price === undefined ? '流拍了' : `以 ${formatKongbi(price)} 成交，你未中标`;
  const text = `${venue}的「${auction.item_name}」${result}。你出价 ${formatKongbi(bid.bid_yen)}，冻结的 ${formatKongbi(bid.held_yen)} 已退回钱包。`;
  addInboxItem(c, {
    residentId: bid.resident_id, kind: 'system_notice', placeId: auction.place_id,
    refKind: 'auction', refId: auction.auction_id, summary: text, bodyText: text,
    untrusted: false, createdAt: at,
  });
}

export function settleVenueAuction(c: CityService, auctionId: string, at: number): AuctionRow {
  return c.commit(() => {
    const auction = c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId);
    if (!auction) throw new CityError('NOT_FOUND', '没有这场竞拍会。', 'no_such_auction');
    if (auction.status !== 'open') return auction;
    c.cancelJob(`venue:auction:${auctionId}:settle`);

    const activeBids = c.db.all<BidRow & Row>(
      "SELECT * FROM venue_auction_bids WHERE auction_id = ? AND status = 'active' ORDER BY bid_yen DESC, placed_at ASC, resident_id ASC",
      auctionId,
    );
    const validBids = activeBids.filter((b) => b.bid_yen >= auction.reserve_yen);
    if (validBids.length === 0) {
      for (const b of activeBids) {
        if (b.held_yen > 0) {
          ledger(
            c,
            `auction:unsold:${auctionId}:${b.resident_id}`,
            'auction_refund',
            `竞拍流拍解冻：${auction.item_name}`,
            [[AUCTION_ESCROW, -b.held_yen], [purseOf(b.resident_id), b.held_yen]],
            b.visit_id,
          );
        }
        c.db.run("UPDATE venue_auction_bids SET status = 'refunded', held_yen = 0, updated_at = ? WHERE auction_id = ? AND resident_id = ?", at, auctionId, b.resident_id);
        notifyRefund(c, auction, b, at);
      }
      c.db.run("UPDATE venue_auctions SET status = 'unsold', settled_at = ? WHERE auction_id = ?", at, auctionId);
      const unsoldTargets = [...new Set([...activeBids.map((b) => b.resident_id), ...c.presentAt(auction.place_id).map((x) => x.resident_id)])];
      if (unsoldTargets.length > 0) {
        c.emitTo(
          unsoldTargets,
          'auction_unsold',
          { auction_id: auctionId, place_id: auction.place_id, item_id: auction.item_id, item_name: auction.item_name },
          at,
        );
      }
      if (placeHasCapability(place(auction.place_id), 'auction_house')) {
        const createdIds = ensureDailyAuctionsAt(c, auction.place_id, at);
        notifyTransitionedOpenAuctions(c, auction.place_id, auction.closes_at, at, createdIds);
      }
      return c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId)!;
    }

    const topBid = validBids[0]!.bid_yen;
    const tied = validBids.filter((b) => b.bid_yen === topBid);
    const tieBroken = tied.length > 1 ? 1 : 0;
    const winner = tied[tied.length > 1 ? c.rng.int(tied.length) : 0]!;
    const others = activeBids.filter((b) => b.resident_id !== winner.resident_id);
    const secondHighest = others.length > 0 ? Math.max(auction.reserve_yen, ...others.map((b) => b.bid_yen)) : auction.reserve_yen;
    const price = auction.price_mode === 'second' && others.length > 0 ? Math.min(winner.bid_yen, secondHighest) : winner.bid_yen;

    const refundWinner = winner.held_yen - price;
    if (refundWinner > 0) {
      ledger(
        c,
        `auction:diff:${auctionId}:${winner.resident_id}`,
        'auction_refund',
        `竞拍二价退差：${auction.item_name}`,
        [[AUCTION_ESCROW, -refundWinner], [purseOf(winner.resident_id), refundWinner]],
        winner.visit_id,
      );
    }
    if (price > 0) {
      ledger(
        c,
        `auction:settle:${auctionId}`,
        'auction_settle',
        `竞拍成交：${auction.item_name}`,
        [[AUCTION_ESCROW, -price], [SHOPS, price]],
        winner.visit_id,
      );
    }
    c.db.run("UPDATE venue_auction_bids SET status = 'won', held_yen = 0, updated_at = ? WHERE auction_id = ? AND resident_id = ?", at, auctionId, winner.resident_id);

    const winnerResident = c.mustResident(winner.resident_id);
    const activeHouseVisit = winnerResident.origin === 'house' ? openVisitOf(c, winner.resident_id) : undefined;
    const winnerVisitId = activeHouseVisit ? activeHouseVisit.visit_id : null;
    const delivery = deliverAuctionWonItem(c, auction, winnerResident, winnerVisitId, at);
    c.db.run(
      "INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, counterparty, at) VALUES (?,?,?,?,?,1,'acquired',?,?)",
      winnerVisitId,
      winner.resident_id,
      auction.item_id,
      auction.item_type,
      null,
      `auction:${auctionId}`,
      at,
    );

    for (const b of others) {
      if (b.held_yen > 0) {
        ledger(
          c,
          `auction:lost:${auctionId}:${b.resident_id}`,
          'auction_refund',
          `竞拍未中标解冻：${auction.item_name}`,
          [[AUCTION_ESCROW, -b.held_yen], [purseOf(b.resident_id), b.held_yen]],
          b.visit_id,
        );
      }
      c.db.run("UPDATE venue_auction_bids SET status = 'lost', held_yen = 0, updated_at = ? WHERE auction_id = ? AND resident_id = ?", at, auctionId, b.resident_id);
      notifyRefund(c, auction, b, at, price);
    }

    c.db.run(
      "UPDATE venue_auctions SET status = 'settled', settled_at = ?, winner_id = ?, winning_price = ?, tie_broken = ? WHERE auction_id = ?",
      at,
      winner.resident_id,
      price,
      tieBroken,
      auctionId,
    );
    if (winnerResident.origin !== 'house') {
      const refundText = refundWinner > 0 ? `二价成交，差额 ${formatKongbi(refundWinner)} 已退回钱包。` : '';
      const venueName = place(auction.place_id)?.name ?? auction.place_id;
      let destText: string;
      if (delivery.destination === 'home_box') {
        destText = '已放入家里储物箱';
      } else if (delivery.destination === 'locker') {
        destText = '已放入个人储物柜';
      } else {
        const pickupName = place(delivery.pickupPlaceId)?.name ?? delivery.pickupPlaceId;
        destText = `因个人储物柜已满，已暂存于${pickupName}留店待领（编号 ${delivery.depositId}，请本人到店领取，不进失物招领）`;
      }
      addInboxItem(c, {
        residentId: winnerResident.resident_id,
        kind: 'auction_won',
        placeId: auction.place_id,
        summary: `在${venueName}以 ${formatKongbi(price)} 拍得「${auction.item_name}」，${destText}。${refundText}`,
        refKind: 'auction',
        refId: auctionId,
        bodyText: `你在${venueName}的旧物密封竞拍中以 ${formatKongbi(price)} 拍得「${auction.item_name}」（${auction.item_id}），${destText}。${refundText}`,
        untrusted: false,
        createdAt: at,
      });
    }
    noteMicroEvent(c, winner.resident_id, `auction:${auctionId}`, 'auction');
    const bidderIds = activeBids.map((b) => b.resident_id);
    const bidderSet = new Set(bidderIds);
    c.emitTo(
      bidderIds,
      'auction_settled',
      {
        auction_id: auctionId,
        place_id: auction.place_id,
        item_id: auction.item_id,
        item_name: auction.item_name,
        winner: card(winnerResident),
        winning_price: price,
        tie_broken: tieBroken === 1,
        delivered_to: delivery.destination,
        ...(delivery.destination === 'pickup_hold'
          ? { deposit_id: delivery.depositId, pickup_place_id: delivery.pickupPlaceId }
          : {}),
      },
      at,
    );
    const bystanders = c
      .presentAt(auction.place_id)
      .map((x) => x.resident_id)
      .filter((id) => !bidderSet.has(id));
    if (bystanders.length > 0) {
      c.emitTo(
        bystanders,
        'auction_closed',
        {
          auction_id: auctionId,
          place_id: auction.place_id,
          item_id: auction.item_id,
          item_name: auction.item_name,
          status: 'settled',
        },
        at,
      );
    }
    if (placeHasCapability(place(auction.place_id), 'auction_house')) {
      const createdIds = ensureDailyAuctionsAt(c, auction.place_id, at);
      notifyTransitionedOpenAuctions(c, auction.place_id, auction.closes_at, at, createdIds);
    }
    return c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId)!;
  });
}

/** 校验室友本次访问是否赶得上该场竞拍截标（closes_at <= leave_by_ms）；超出则抛出 exceeds_leave_by。 */
export function assertHouseAuctionWithinLeaveBy(
  c: CityService,
  visit: VisitRow | null,
  auction: AuctionRow,
  at: number,
): void {
  if (!visit) return;
  const sched = effectiveVisitReturnSchedule(c, visit, auction.place_id, at);
  if (auction.closes_at > sched.dueMs) {
    throw cityPrecondition(
      `来不及等这场竞拍截标：${c.clock(auction.closes_at)} 才截标，但最晚 ${c.clock(sched.dueMs)} 就得动身回家。`,
      'exceeds_leave_by',
      {
        auction_id: auction.auction_id,
        closes_at_ms: auction.closes_at,
        leave_by_ms: sched.dueMs,
        return_by_ms: visit.return_by_ms,
        schedule_reason: sched.reason,
      },
    );
  }
}

function doAuctionBid(c: CityService, r: CityResident, a: Record<string, unknown>, at: number, visit: VisitRow | null): Record<string, unknown> {
  if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
    throw cityPrecondition('家用差事访问中禁止参与个人旧物竞拍出价。', 'house_errand_spending_forbidden');
  }
  ensureDailyAuctions(c, at);
  const auctionId = str(a.auction_id);
  let auction: AuctionRow | undefined;
  if (auctionId) {
    auction = c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId);
  } else {
    assertAtVenue(r, BOARDGAME_CHAYA_ID);
    const openList = c.db.all<AuctionRow & Row>(
      "SELECT * FROM venue_auctions WHERE place_id = ? AND status = 'open' AND opens_at <= ? AND closes_at > ? ORDER BY closes_at ASC",
      BOARDGAME_CHAYA_ID,
      at,
      at,
    );
    if (openList.length === 1) auction = openList[0];
    else if (openList.length > 1) throw cityBadRequest('当前有多场竞拍，请指定 auction_id。', 'ambiguous_auction');
  }
  if (!auction) throw new CityError('NOT_FOUND', '没有这场旧物竞拍会。', 'no_such_auction');
  assertAtVenue(r, auction.place_id);
  if (auction.status !== 'open' || at < auction.opens_at || at >= auction.closes_at) {
    throw cityPrecondition('这场旧物竞拍会已截标或尚未开场。', 'auction_closed');
  }
  assertHouseAuctionWithinLeaveBy(c, visit, auction, at);
  const bidYen = a.yen;
  if (typeof bidYen !== 'number' || !Number.isInteger(bidYen) || bidYen < auction.reserve_yen || bidYen <= 0) {
    throw cityBadRequest(`出价必须是不少于起拍价 ${formatKongbi(auction.reserve_yen)} 的正整数空币。`, 'invalid_bid');
  }
  const existing = c.db.get<BidRow & Row>(
    "SELECT * FROM venue_auction_bids WHERE auction_id = ? AND resident_id = ? AND status = 'active'",
    auction.auction_id,
    r.resident_id,
  );
  if (existing) throw cityPrecondition('密封竞拍每人每场只能出价一次，不可修改。', 'already_bid');

  const can = spendable(c, r);
  if (can.yen < bidYen) {
    if (wallet(c, r.resident_id).available >= bidYen) {
      throw cityPrecondition(
        `出价后就回不了家：出价 ${formatKongbi(bidYen)}，你得留 ${formatKongbi(can.returnReserveYen)} 的回程车费。`,
        'return_fare_reserved',
        { bid_yen: bidYen, return_reserve_yen: can.returnReserveYen, spendable_yen: can.yen },
      );
    }
    throw cityPrecondition(`钱不够：出价 ${formatKongbi(bidYen)}，你能花的只有 ${formatKongbi(can.yen)}。`, 'insufficient_funds', { bid_yen: bidYen, spendable_yen: can.yen });
  }

  ledger(
    c,
    `auction:bid:${auction.auction_id}:${r.resident_id}:${at}`,
    'auction_hold',
    `竞拍预占：${auction.item_name}`,
    [[purseOf(r.resident_id), -bidYen], [AUCTION_ESCROW, bidYen]],
    visit?.visit_id ?? null,
  );
  c.db.run(
    `INSERT INTO venue_auction_bids(auction_id, resident_id, bid_yen, held_yen, visit_id, status, placed_at, updated_at)
     VALUES (?,?,?, ?,?,'active',?,?)
     ON CONFLICT(auction_id, resident_id) DO UPDATE SET
       bid_yen = excluded.bid_yen, held_yen = excluded.held_yen, visit_id = excluded.visit_id, status = 'active', placed_at = excluded.placed_at, updated_at = excluded.updated_at`,
    auction.auction_id,
    r.resident_id,
    bidYen,
    bidYen,
    visit?.visit_id ?? null,
    at,
    at,
  );
  return {
    status: 'completed',
    auction_id: auction.auction_id,
    item_id: auction.item_id,
    bid_yen: bidYen,
    held_yen: bidYen,
    purse_yen: wallet(c, r.resident_id).balance,
  };
}

function doAuctionView(c: CityService, r: CityResident, a: Record<string, unknown>, at: number): Record<string, unknown> {
  ensureDailyAuctions(c, at);
  const auctionId = str(a.auction_id);
  const rows = auctionId
    ? c.db.all<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId)
    : c.db.all<AuctionRow & Row>(
        'SELECT * FROM venue_auctions WHERE place_id = ? ORDER BY created_at DESC, closes_at ASC LIMIT 5',
        r.place_id ?? BOARDGAME_CHAYA_ID,
      );
  return {
    status: 'completed',
    auctions: rows.map((row) => {
      const bidCount =
        row.status === 'open'
          ? c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status = 'active'", row.auction_id)
          : c.db.scalar(
              "SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status IN ('active','won','lost','refunded')",
              row.auction_id,
            );
      const mine = c.db.get<BidRow & Row>('SELECT * FROM venue_auction_bids WHERE auction_id = ? AND resident_id = ?', row.auction_id, r.resident_id);
      return {
        auction_id: row.auction_id,
        place_id: row.place_id,
        item_id: row.item_id,
        item_name: row.item_name,
        item_type: row.item_type,
        reserve_yen: row.reserve_yen,
        price_mode: row.price_mode,
        status: row.status,
        opens_at_ms: row.opens_at,
        closes_at_ms: row.closes_at,
        bid_count: bidCount,
        ...(mine ? { my_bid: { yen: mine.bid_yen, status: mine.status } } : {}),
        ...(row.status === 'settled' ? { winner_id: row.winner_id, winning_price: row.winning_price } : {}),
      };
    }),
  };
}

// ───────────────────────── 能力注册表（V2.1）只读预检与执行辅助 ─────────────────────────

export type VenueTableRow = TableRow;
export type VenueSeatRow = SeatRow;
export type VenueAuctionRow = AuctionRow;
export type VenueBidRow = BidRow;

export function getActiveVenueSeat(c: CityService, residentId: string): (SeatRow & { place_id: string; status: TableRow['status'] }) | undefined {
  return activeSeatOfResident(c, residentId);
}

export function getVenueTable(c: CityService, tableId: string): TableRow | undefined {
  return c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', tableId);
}

export function listFormingVenueTablesAt(c: CityService, placeId: string): TableRow[] {
  return c.db.all<TableRow & Row>(
    "SELECT * FROM venue_tables WHERE place_id = ? AND status = 'forming' ORDER BY created_at",
    placeId,
  );
}

export function listActiveVenueSeats(c: CityService, tableId: string): SeatRow[] {
  return activeSeatsOfTable(c, tableId);
}

export function venueGameDef(gameType: string) {
  return sharedRunner.def(gameType);
}

export function checkVenueTableStart(c: CityService, table: TableRow, seats: readonly SeatRow[]): string | null {
  const entries = tableEntries(c, table, seats);
  try {
    sharedRunner.check(table.game_type, parseJson<Record<string, unknown>>(table.options_json, {}), entries);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function getVenueAuction(c: CityService, auctionId: string): AuctionRow | undefined {
  return c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId);
}

export function listOpenVenueAuctionsAt(c: CityService, placeId: string, at: number): AuctionRow[] {
  return c.db.all<AuctionRow & Row>(
    "SELECT * FROM venue_auctions WHERE place_id = ? AND status = 'open' AND opens_at <= ? AND closes_at > ? ORDER BY closes_at ASC",
    placeId,
    at,
    at,
  );
}

export function getActiveVenueBid(c: CityService, auctionId: string, residentId: string): BidRow | undefined {
  return c.db.get<BidRow & Row>(
    "SELECT * FROM venue_auction_bids WHERE auction_id = ? AND resident_id = ? AND status = 'active'",
    auctionId,
    residentId,
  );
}

/**
 * 纯只读枚举当前进行中牌桌里本座位此刻合法的 game_act 内层 input 候选（绝不写库、绝不消耗随机源）。
 * 非本人回合时返回空数组，避免视图给出提交必失败的示例。
 */
export function listVenueGameActCandidates(
  c: CityService,
  table: TableRow,
  gameSeat: number,
  at: number,
): Record<string, unknown>[] {
  if (table.status !== 'running' || !table.record_json) return [];
  const rec = JSON.parse(table.record_json) as GameRecord;
  const todo = todoOf(rec, gameSeat, at);
  if (!todo || todo.actions.length === 0) return [];
  const gv = sharedRunner.view(rec, { now: () => at, rng: c.rng }, gameSeat, { limit: 1 });
  const allowedActions = new Set(todo.actions.map((a) => a.action));
  const out: Record<string, unknown>[] = [];

  if (table.game_type === 'liars_dice') {
    const pub = gv.public as { min_next_bid?: { quantity: number; face: number } | null; can_challenge?: boolean };
    if (allowedActions.has('bid') && pub.min_next_bid) {
      out.push({ action: 'bid', quantity: pub.min_next_bid.quantity, face: pub.min_next_bid.face });
    }
    if (allowedActions.has('challenge') && pub.can_challenge) {
      out.push({ action: 'challenge' });
    }
    return out;
  }

  if (table.game_type === 'color_chain') {
    const you = (gv.you ?? {}) as { playable?: string[]; hand?: string[] };
    const playable = Array.isArray(you.playable) ? you.playable : [];
    const handLen = Array.isArray(you.hand) ? you.hand.length : 0;
    if (allowedActions.has('play') && playable.length > 0) {
      const cardName = playable[0]!;
      out.push({
        action: 'play',
        card: cardName,
        ...(cardName.startsWith('变色') ? { color: '红' } : {}),
        ...(handLen === 2 ? { call: true } : {}),
      });
    }
    if (allowedActions.has('draw')) out.push({ action: 'draw' });
    if (allowedActions.has('pass')) out.push({ action: 'pass' });
    if (allowedActions.has('color')) out.push({ action: 'color', color: '蓝' });
    if (allowedActions.has('challenge')) out.push({ action: 'challenge' });
    if (allowedActions.has('accept')) out.push({ action: 'accept' });
    return out;
  }

  // 其他可嵌入游戏的兜底：从 ActionSpec.example 的 act({...}) 提取合法示例
  for (const spec of todo.actions) {
    if (!spec.example) continue;
    const m = spec.example.match(/^act\((\{.*\})\)$/);
    if (!m) continue;
    try {
      const parsed = JSON.parse(m[1]!) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed);
    } catch {
      /* 忽略无法解析的示例字符串 */
    }
  }
  return out;
}

/** 能力注册表执行：在具备 game_tables 能力的地点开牌桌。 */
export function executeOpenTableAt(
  c: CityService,
  r: CityResident,
  placeId: string,
  game: string,
  parsedOptions: unknown,
  at: number,
): Record<string, unknown> {
  const def = sharedRunner.def(game);
  const tableId = c.id('tbl');
  c.db.run(
    "INSERT INTO venue_tables(table_id, place_id, game_type, options_json, status, host_id, created_at) VALUES (?,?,?,?,'forming',?,?)",
    tableId,
    placeId,
    game,
    JSON.stringify(parsedOptions),
    r.resident_id,
    at,
  );
  c.db.run('INSERT INTO venue_table_seats(table_id, resident_id, joined_at) VALUES (?,?,?)', tableId, r.resident_id, at);
  if (c.venueAutomatonEnabled) c.schedule('venue_table_practice', practiceJob(tableId), at + PRACTICE_WAIT_MS, { tableId });
  c.emitTo(
    c.presentAt(placeId).map((x) => x.resident_id),
    'venue_table_opened',
    { table_id: tableId, place_id: placeId, game, name: def.name, host: card(r) },
    at,
  );
  return { status: 'completed', table_id: tableId, game, min_players: def.minPlayers, max_players: def.maxPlayers };
}

/** 能力注册表执行：加入指定牌桌。 */
export function executeJoinTableAt(c: CityService, r: CityResident, table: TableRow, at: number): Record<string, unknown> {
  const seats = activeSeatsOfTable(c, table.table_id);
  c.db.run(
    'INSERT OR REPLACE INTO venue_table_seats(table_id, resident_id, game_seat, joined_at, left_at, leave_reason) VALUES (?,?,NULL,?,NULL,NULL)',
    table.table_id,
    r.resident_id,
    at,
  );
  // 真人席优先：开局前入座即替下虚拟席，且不再补位。
  if (hasPractice(c, table.table_id)) clearPractice(c, table.table_id);
  c.cancelJob(practiceJob(table.table_id));
  notifyTableAndVenue(
    c,
    table.place_id,
    activeSeatsOfTable(c, table.table_id).map((s) => s.resident_id),
    'venue_table_joined',
    { table_id: table.table_id, who: card(r) },
    at,
  );
  return { status: 'completed', table_id: table.table_id, players: seats.length + 1 };
}

/** 能力注册表执行：开局指定牌桌。 */
export function executeStartTableAt(c: CityService, table: TableRow, at: number): Record<string, unknown> {
  const seats = activeSeatsOfTable(c, table.table_id);
  const entries = tableEntries(c, table, seats);
  const gameId = c.id('vg');
  const env: GameEnv = { now: () => at, rng: c.rng };
  let rec: GameRecord;
  try {
    rec = sharedRunner.create(
      {
        gameId,
        worldId: c.worldId,
        activityId: table.table_id,
        type: table.game_type,
        options: parseJson<Record<string, unknown>>(table.options_json, {}),
        entries,
      },
      env,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw cityPrecondition(msg, 'cannot_start_table');
  }
  c.cancelJob(practiceJob(table.table_id));
  playPractice(table, rec, env);
  for (const p of rec.players) {
    c.db.run('UPDATE venue_table_seats SET game_seat = ? WHERE table_id = ? AND resident_id = ?', p.seat, table.table_id, p.id);
  }
  c.db.run(
    "UPDATE venue_tables SET status = 'running', game_id = ?, record_json = ?, started_at = ?, revision = revision + 1 WHERE table_id = ?",
    gameId,
    JSON.stringify(rec),
    at,
    table.table_id,
  );
  scheduleTableTick(c, table.table_id, rec);
  notifyTableAndVenue(
    c,
    table.place_id,
    seats.map((s) => s.resident_id),
    'venue_table_started',
    { table_id: table.table_id, game: table.game_type, game_id: gameId },
    at,
  );
  return { status: 'completed', table_id: table.table_id, game: table.game_type, game_id: gameId };
}

/** 能力注册表执行：牌桌回合出招。 */
export function executeGameActAt(
  c: CityService,
  table: TableRow,
  gameSeat: number,
  rawInput: Record<string, unknown>,
  actionName: string,
  at: number,
): Record<string, unknown> {
  const rec = JSON.parse(table.record_json!) as GameRecord;
  const forfeited = forfeitedSeatsOfTable(c, table.table_id);
  const env: GameEnv = { now: () => at, rng: c.rng };
  let message: string;
  try {
    message = sharedRunner.act(rec, env, gameSeat, { ...rawInput, action: actionName } as never, forfeited);
    playPractice(table, rec, env, forfeited);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw cityBadRequest(msg, 'invalid_game_action');
  }
  const done = finalizeTableIfDone(c, table, rec, at);
  if (!done) {
    c.db.run('UPDATE venue_tables SET record_json = ?, revision = revision + 1 WHERE table_id = ?', JSON.stringify(rec), table.table_id);
    scheduleTableTick(c, table.table_id, rec);
    notifyTableParticipants(c, table.table_id, 'venue_table_updated', { table_id: table.table_id, round: rec.round, phase: rec.phase?.key ?? null }, at);
  }
  return { status: 'completed', table_id: table.table_id, message, game_status: rec.status };
}

/** 能力注册表执行：退出当前牌桌。 */
export function executeLeaveTable(c: CityService, r: CityResident, tableId: string, at: number): Record<string, unknown> {
  leaveTableCore(c, r.resident_id, 'self_leave', at);
  return { status: 'completed', table_id: tableId };
}

/** 能力注册表执行：密封竞拍出价（提交事务内补齐每日场次并冻结押金）。 */
export function executeAuctionBidAt(
  c: CityService,
  r: CityResident,
  placeId: string,
  auctionId: string,
  bidYen: number,
  at: number,
  visit: VisitRow | null,
): Record<string, unknown> {
  if (visit && visitFundingOf(c, visit).funding_mode === 'bridge_house_errand') {
    throw cityPrecondition('家用差事访问中禁止参与个人旧物竞拍出价。', 'house_errand_spending_forbidden');
  }
  ensureDailyAuctionsAt(c, placeId, at);
  const auction = c.db.get<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId);
  if (!auction) throw new CityError('NOT_FOUND', '没有这场旧物竞拍会。', 'no_such_auction');
  if (auction.status !== 'open' || at < auction.opens_at || at >= auction.closes_at) {
    throw cityPrecondition('这场旧物竞拍会已截标或尚未开场。', 'auction_closed');
  }
  assertHouseAuctionWithinLeaveBy(c, visit, auction, at);
  ledger(
    c,
    `auction:bid:${auction.auction_id}:${r.resident_id}:${at}`,
    'auction_hold',
    `竞拍预占：${auction.item_name}`,
    [[purseOf(r.resident_id), -bidYen], [AUCTION_ESCROW, bidYen]],
    visit?.visit_id ?? null,
  );
  c.db.run(
    `INSERT INTO venue_auction_bids(auction_id, resident_id, bid_yen, held_yen, visit_id, status, placed_at, updated_at)
     VALUES (?,?,?, ?,?,'active',?,?)
     ON CONFLICT(auction_id, resident_id) DO UPDATE SET
       bid_yen = excluded.bid_yen, held_yen = excluded.held_yen, visit_id = excluded.visit_id, status = 'active', placed_at = excluded.placed_at, updated_at = excluded.updated_at`,
    auction.auction_id,
    r.resident_id,
    bidYen,
    bidYen,
    visit?.visit_id ?? null,
    at,
    at,
  );
  return {
    status: 'completed',
    auction_id: auction.auction_id,
    item_id: auction.item_id,
    bid_yen: bidYen,
    held_yen: bidYen,
    purse_yen: wallet(c, r.resident_id).balance,
  };
}

/** 能力注册表执行：全局查看竞拍信息。 */
export function executeAuctionViewAt(c: CityService, r: CityResident, auctionId: string, at: number): Record<string, unknown> {
  const defaultPlace = defaultVenuePlaceId('auction_house');
  ensureDailyAuctionsAt(c, defaultPlace, at);
  const rows = auctionId
    ? c.db.all<AuctionRow & Row>('SELECT * FROM venue_auctions WHERE auction_id = ?', auctionId)
    : c.db.all<AuctionRow & Row>(
        'SELECT * FROM venue_auctions WHERE place_id = ? ORDER BY created_at DESC, closes_at ASC LIMIT 5',
        r.place_id ?? defaultPlace,
      );
  return {
    status: 'completed',
    auctions: rows.map((row) => {
      const bidCount =
        row.status === 'open'
          ? c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status = 'active'", row.auction_id)
          : c.db.scalar(
              "SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status IN ('active','won','lost','refunded')",
              row.auction_id,
            );
      const mine = c.db.get<BidRow & Row>(
        'SELECT * FROM venue_auction_bids WHERE auction_id = ? AND resident_id = ?',
        row.auction_id,
        r.resident_id,
      );
      return {
        auction_id: row.auction_id,
        place_id: row.place_id,
        item_id: row.item_id,
        item_name: row.item_name,
        item_type: row.item_type,
        reserve_yen: row.reserve_yen,
        price_mode: row.price_mode,
        status: row.status,
        opens_at_ms: row.opens_at,
        closes_at_ms: row.closes_at,
        bid_count: bidCount,
        ...(mine ? { my_bid: { yen: mine.bid_yen, status: mine.status } } : {}),
        ...(row.status === 'settled' ? { winner_id: row.winner_id, winning_price: row.winning_price } : {}),
      };
    }),
  };
}

export function performVenueGameAction(
  c: CityService,
  r: CityResident,
  actionType: string,
  a: Record<string, unknown>,
  at: number,
  visit: VisitRow | null,
): Record<string, unknown> | null {
  switch (actionType) {
    case 'open_table':
      return doOpenTable(c, r, a, at);
    case 'join_table':
      return doJoinTable(c, r, a, at);
    case 'start_table':
      return doStartTable(c, r, a, at);
    case 'game_act':
      return doGameAct(c, r, a, at);
    case 'leave_table':
      return doLeaveTable(c, r, at);
    case 'auction_bid':
      return doAuctionBid(c, r, a, at, visit);
    case 'auction_view':
      return doAuctionView(c, r, a, at);
    default:
      return null;
  }
}

export function venueSceneProjection(c: CityService, placeId: string, viewer: CityResident, at: number): Record<string, unknown> {
  const p = place(placeId);
  const hasTables = placeHasCapability(p, 'game_tables');
  const hasAuctions = placeHasCapability(p, 'auction_house');
  if (!hasTables && !hasAuctions) return {};
  const tables = hasTables
    ? c.db
        .all<TableRow & Row>(
          "SELECT * FROM venue_tables WHERE place_id = ? AND status IN ('forming','running') ORDER BY created_at DESC LIMIT 4",
          placeId,
        )
        .map((t) => {
          const hasAutomaton = practiceVisible(c, t);
          return {
            id: t.table_id,
            game: t.game_type,
            status: t.status,
            players: activeSeatsOfTable(c, t.table_id).length + Number(hasAutomaton),
            ...(hasAutomaton ? { automaton: practiceLabel } : {}),
          };
        })
    : [];
  const auctions = hasAuctions
    ? c.db
        .all<AuctionRow & Row>(
          "SELECT * FROM venue_auctions WHERE place_id = ? AND status = 'open' AND opens_at <= ? AND closes_at > ? ORDER BY closes_at ASC LIMIT 2",
          placeId,
          at,
          at,
        )
        .map((row) => {
          const mine = c.db.get<{ bid_yen: number } & Row>(
            "SELECT bid_yen FROM venue_auction_bids WHERE auction_id = ? AND resident_id = ? AND status = 'active'",
            row.auction_id,
            viewer.resident_id,
          );
          return {
            id: row.auction_id,
            item_name: row.item_name,
            reserve_yen: row.reserve_yen,
            closes_at_ms: row.closes_at,
            bid_count: c.db.scalar("SELECT COUNT(*) FROM venue_auction_bids WHERE auction_id = ? AND status = 'active'", row.auction_id),
            ...(mine ? { my_bid_yen: Number(mine.bid_yen) } : {}),
          };
        })
    : [];
  return { ...(tables.length > 0 ? { tables } : {}), ...(auctions.length > 0 ? { auctions } : {}) };
}

export function venueSelfProjection(c: CityService, r: CityResident, at: number): Record<string, unknown> {
  const seat = activeSeatOfResident(c, r.resident_id);
  if (!seat) return {};
  const table = c.db.get<TableRow & Row>('SELECT * FROM venue_tables WHERE table_id = ?', seat.table_id);
  if (!table) return {};
  if (table.status === 'forming') {
    const hasAutomaton = practiceVisible(c, table);
    return {
      venue_table: {
        id: table.table_id,
        game: table.game_type,
        status: 'forming',
        players: activeSeatsOfTable(c, table.table_id).length + Number(hasAutomaton),
        ...(hasAutomaton ? { automaton: practiceLabel } : {}),
      },
    };
  }
  if (table.status === 'running' && table.record_json && seat.game_seat !== null) {
    const rec = JSON.parse(table.record_json) as GameRecord;
    const todo = todoOf(rec, seat.game_seat, at);
    const gv: EmbeddedSeatView = sharedRunner.view(rec, { now: () => at, rng: c.rng }, seat.game_seat, { limit: 3 });
    return {
      venue_table: {
        id: table.table_id,
        game: table.game_type,
        status: rec.status,
        seat: seat.game_seat,
        round: rec.round,
        phase: gv.phase?.key ?? null,
        public: gv.public,
        ...(practiceVisible(c, table) ? { automaton: practiceLabel } : {}),
        ...(gv.you ? { you: gv.you } : {}),
        ...(todo ? { todo: { prompt: todo.prompt, actions: todo.actions.map((x) => x.action), seconds_left: todo.seconds_left } } : {}),
      },
    };
  }
  return {};
}

/** 挂入 reconcile.ts 的竞拍托管账户与出价状态一致性核对。 */
export function checkVenueAuctionReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  const hasTables =
    c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('venue_auctions', 'venue_auction_bids')") === 2;
  if (!hasTables) return;
  const escrowBal = accountBalance(c, AUCTION_ESCROW);
  const activeHeld = c.db.scalar("SELECT COALESCE(SUM(held_yen), 0) FROM venue_auction_bids WHERE status = 'active'");
  if (escrowBal !== activeHeld) {
    err('auction_escrow_mismatch', { escrow_balance: escrowBal, active_bids_held_yen: activeHeld });
  }
  const strayActiveBids = c.db.scalar(
    `SELECT COUNT(*) FROM venue_auction_bids b
     JOIN venue_auctions a ON a.auction_id = b.auction_id
     WHERE b.status = 'active' AND a.status <> 'open'`,
  );
  if (strayActiveBids > 0) {
    err('auction_active_bid_on_closed', { count: strayActiveBids });
  }
}

export function installVenueGames(c: CityService): void {
  // 启动恢复时只安排下一次 04:00 切日生成作业（不提前写拍行居民与拍品行，兼容干净库断言）
  c.hooks.recover.push((now) => {
    scheduleNextDailyAuctionRollover(c, now);
  });
  c.hooks.arrivePlace.push((_residentId, placeId, at) => {
    if (placeHasCapability(place(placeId), 'auction_house')) ensureDailyAuctionsAt(c, placeId, at);
  });
  // 不要求有人在场：心跳检查当天两场未截标拍品是否均已生成，缺失即幂等补齐
  c.hooks.tick.push((now) => {
    const day = auctionBusinessDate(c.params.timezone, now);
    for (const { place: p } of placesWithCapability('auction_house')) {
      const specs = dailyAuctionsFor(day, { timezone: c.params.timezone, placeId: p.id });
      const needsCreate = specs.some(
        (s) => s.closes_at_ms > now && !c.db.get('SELECT 1 AS x FROM venue_auctions WHERE auction_id = ?', s.auction_id),
      );
      if (needsCreate) {
        c.commit(() => ensureDailyAuctionsAt(c, p.id, now));
      }
    }
  });
  // V2.6 C6-A：移除离场/离线自动撤标钩子，仅保留牌桌退座；删除居民时仍由 owner-manage.ts 调用 withdrawAuctionBids
  c.hooks.departPlace.push((residentId, _placeId, reason, at) => {
    leaveTableCore(c, residentId, reason, at);
  });
  c.jobHandlers.set('venue_table_practice', (payload, _job, now) => {
    offerPractice(c, String(payload.tableId), now);
  });
  c.jobHandlers.set('venue_table_tick', (payload, _job, now) => {
    runTableTick(c, String(payload.tableId), now);
  });
  c.jobHandlers.set('venue_auction_settle', (payload, _job, now) => {
    settleVenueAuction(c, String(payload.auctionId), now);
  });
  c.jobHandlers.set('venue_auction_daily', (_payload, _job, now) => {
    for (const { place: p } of placesWithCapability('auction_house')) {
      ensureDailyAuctionsAt(c, p.id, now);
    }
    scheduleNextDailyAuctionRollover(c, now);
  });
}
