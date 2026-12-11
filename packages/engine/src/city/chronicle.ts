import { findActivityDef } from './activity-catalog.js';
import { place } from './catalog.js';
import { cityBadRequest, cityPrecondition, CityError } from './errors.js';
import type { CityService } from './service.js';
import { hasPromptInjection } from './text-guard.js';

const DAY = 86_400_000;
const JST = 9 * 3600_000;
const DAILY = 305 * 60_000;
const WEEKLY = 310 * 60_000;
type Kind = 'daily' | 'weekly';
type Entry = { kind: string; key: string; count: number };
type Issue = { id: number; date: string; kind: Kind; entries_json: string };
const dateAt = (at: number) => new Date(at + JST).toISOString().slice(0, 10);
const midnight = (date: string) => Date.parse(date + 'T00:00:00+09:00');
const shift = (date: string, days: number) => dateAt(midnight(date) + days * DAY);

export function chronicleFact(c: CityService, at: number, kind: 'place' | 'move_in' | 'book', key = ''): void {
  if (!chronicleReady(c)) return;
  if (kind === 'place') {
    const p = place(key);
    if (!p || p.hidden || p.type === 'residence') return;
  }
  c.db.run(`INSERT INTO chronicle_facts(date,kind,key,count) VALUES (?,?,?,1)
    ON CONFLICT(date,kind,key) DO UPDATE SET count=count+1`, dateAt(at), kind, key);
}

function hasTable(c: CityService, table: string): boolean {
  return Boolean(c.db.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", table));
}

// Historical schema fixtures and older downgrade targets have no chronicle tables.
const readyByService = new WeakMap<CityService, boolean>();
function chronicleReady(c: CityService): boolean {
  const cached = readyByService.get(c);
  if (cached !== undefined) return cached;
  const ready = hasTable(c, 'city_chronicle') && hasTable(c, 'chronicle_facts') && hasTable(c, 'chronicle_notes');
  readyByService.set(c, ready);
  return ready;
}

function collect(c: CityService, date: string): Entry[] {
  const start = midnight(date);
  const end = start + DAY;
  const out = c.db.all<Entry>('SELECT kind,key,count FROM chronicle_facts WHERE date=? ORDER BY kind,key', date);
  if (hasTable(c, 'activities')) {
    for (const row of c.db.all<{ def_id: string; count: number }>(
      `SELECT def_id,COUNT(*) AS count FROM activities WHERE status='completed'
       AND finished_at>=? AND finished_at<? GROUP BY def_id ORDER BY def_id`, start, end)) {
      const def = findActivityDef(row.def_id);
      if (def && !row.def_id.startsWith('home:')) out.push({ kind: 'activity', key: row.def_id, count: row.count });
    }
  }
  // Keep these fixed, aggregate-only SQL sources separate from untrusted player text.
  const sources = [
    ['auction', 'venue_auctions', "status='settled' AND winner_id IS NOT NULL", 'settled_at'],
    ['takeout', 'takeout_orders', "status='delivered'", 'delivered_at'],
    ['owner_date', 'reservations', "status IN ('kept','settled')", 'kept_at'],
  ] as const;
  for (const [kind, table, where, time] of sources) {
    if (!hasTable(c, table)) continue;
    const count = c.db.scalar(`SELECT COUNT(*) FROM ${table} WHERE ${where} AND ${time}>=? AND ${time}<?`, start, end);
    if (count > 0) out.push({ kind, key: '', count });
  }
  return out;
}

function store(c: CityService, date: string, kind: Kind, entries: Entry[], at: number): void {
  c.db.run(`INSERT OR IGNORE INTO city_chronicle(date,kind,entries_json,created_at) VALUES (?,?,?,?)`,
    date, kind, JSON.stringify(entries), at);
}

function ensureDaily(c: CityService, date: string, at: number): void {
  if (c.db.get("SELECT 1 FROM city_chronicle WHERE date=? AND kind='daily'", date)) return;
  store(c, date, 'daily', collect(c, date), at);
}

function scheduleDaily(c: CityService, date: string): void {
  c.schedule('chronicle_daily', 'chronicle:daily:' + date, midnight(date) + DAY + DAILY, { date });
}
function scheduleWeekly(c: CityService, sunday: string): void {
  c.schedule('chronicle_weekly', 'chronicle:weekly:' + sunday, midnight(sunday) + WEEKLY, { sunday });
}

export function installChronicle(c: CityService): void {
  if (!chronicleReady(c)) return;
  c.jobHandlers.set('chronicle_daily', (payload, _job, at) => {
    const date = String(payload.date);
    ensureDaily(c, date, at);
    scheduleDaily(c, shift(date, 1));
  });
  c.jobHandlers.set('chronicle_weekly', (payload, _job, at) => {
    const sunday = String(payload.sunday);
    const first = c.db.getMeta('chronicle_first_date') ?? shift(sunday, -7);
    if (first > shift(sunday, -7)) {
      scheduleWeekly(c, shift(sunday, 7));
      return; // 安装时不足七天，不凭空生成一个完整周报
    }
    const totals = new Map<string, Entry>();
    for (let i = -7; i < 0; i++) {
      const date = shift(sunday, i);
      ensureDaily(c, date, at);
      const day = c.db.get<Issue>("SELECT * FROM city_chronicle WHERE date=? AND kind='daily'", date)!;
      for (const row of JSON.parse(day.entries_json) as Entry[]) {
        const key = row.kind + '\x00' + row.key;
        totals.set(key, { ...row, count: (totals.get(key)?.count ?? 0) + row.count });
      }
    }
    store(c, shift(sunday, -1), 'weekly', [...totals.values()], at);
    scheduleWeekly(c, shift(sunday, 7));
  });
  c.hooks.recover.push((at) => {
    const date = dateAt(at);
    const first = c.db.getMeta('chronicle_first_date') ?? shift(date, -1);
    c.db.setMeta('chronicle_first_date', first);
    // Pending chains survive ordinary restart. A schema rollback removes the
    // unsupported jobs; resume from the last preserved issue on re-upgrade.
    if (!c.db.get("SELECT 1 FROM scheduled_jobs WHERE kind='chronicle_daily' AND status='pending'")) {
      const latest = getIssue(c, 'daily');
      scheduleDaily(c, latest ? shift(latest.date, 1) : first);
    }
    if (!c.db.get("SELECT 1 FROM scheduled_jobs WHERE kind='chronicle_weekly' AND status='pending'")) {
      const latest = getIssue(c, 'weekly');
      const firstSunday = shift(first, 7);
      const weekday = new Date(firstSunday + 'T00:00:00Z').getUTCDay();
      scheduleWeekly(c, latest ? shift(latest.date, 8) : shift(firstSunday, (7 - weekday) % 7));
    }
  });
}

function summary(entries: Entry[]): string[] {
  const sorted = [...entries].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const count = (kind: string) => entries.find((r) => r.kind === kind)?.count ?? 0;
  const lines: string[] = [];
  const hot = sorted.find((r) => r.kind === 'place' && place(r.key));
  const active = sorted.find((r) => r.kind === 'activity' && findActivityDef(r.key));
  if (hot) lines.push(`最多人到访：${place(hot.key)!.name}（${hot.count} 人次）`);
  if (active) lines.push(`热门活动：${findActivityDef(active.key)!.name}（${active.count} 人次）`);
  for (const [kind, text] of [
    ['move_in', '有居民入住'], ['book', '漂流书流转'], ['auction', '竞拍成交'],
    ['takeout', '外卖送达'], ['owner_date', '邀约成行'],
  ] as const) if (count(kind)) lines.push(`${text} ${count(kind)} 次`);
  return lines;
}

function getIssue(c: CityService, kind: Kind, date?: string): Issue | undefined {
  if (!chronicleReady(c)) return undefined;
  return date
    ? c.db.get<Issue>('SELECT * FROM city_chronicle WHERE date=? AND kind=?', date, kind)
    : c.db.get<Issue>('SELECT * FROM city_chronicle WHERE kind=? ORDER BY date DESC LIMIT 1', kind);
}

export function yesterdayChronicle(c: CityService, at = c.now()): { date: string; lines: string[] } | null {
  const issue = getIssue(c, 'daily', shift(dateAt(at), -1));
  return issue ? { date: issue.date, lines: summary(JSON.parse(issue.entries_json)).slice(0, 3) } : null;
}

export function chronicleView(c: CityService, kindRaw: unknown = 'daily', dateRaw?: unknown) {
  if (kindRaw !== 'daily' && kindRaw !== 'weekly') throw cityBadRequest('kind 须为 daily 或 weekly。', 'bad_chronicle_kind');
  if (dateRaw !== undefined &&
      (typeof dateRaw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ||
       !Number.isFinite(midnight(dateRaw)) || dateAt(midnight(dateRaw)) !== dateRaw)) {
    throw cityBadRequest('date 须为有效的 JST 日期 YYYY-MM-DD。', 'bad_chronicle_date');
  }
  const issue = getIssue(c, kindRaw, dateRaw as string | undefined);
  if (!issue) return { issue: null };
  const notes = c.db.all<{ id: number; text: string }>(
    'SELECT id,text FROM chronicle_notes WHERE issue_id=? AND hidden_at IS NULL ORDER BY id LIMIT 3', issue.id,
  ).map((n) => ({ id: n.id, text: n.text, untrusted: true as const }));
  return { issue: { date: issue.date, kind: issue.kind, lines: summary(JSON.parse(issue.entries_json)), notes } };
}

export function writeChronicleNote(c: CityService, residentId: string, raw: unknown, at: number) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text || [...text].length > 100 || /[\p{Cc}\p{Cf}]/u.test(text)) {
    throw cityBadRequest('编者按请写一段 1–100 字的正文。', 'bad_chronicle_note');
  }
  if (hasPromptInjection(text)) throw cityBadRequest('编者按不能写角色指令。', 'bad_chronicle_note');
  const date = dateAt(at);
  const issue = getIssue(c, 'daily', shift(date, -1));
  if (!issue) throw cityPrecondition('今天的日报还未发布。', 'chronicle_not_published');
  const changed = c.db.run(
    'INSERT OR IGNORE INTO chronicle_notes(issue_id,resident_id,posted_date,text,created_at) VALUES (?,?,?,?,?)',
    issue.id, residentId, date, text, at,
  );
  if (!changed.changes) throw cityPrecondition('每位居民每天只可提交一条编者按。', 'chronicle_note_daily');
  return { status: 'completed', note_id: Number(changed.lastInsertRowid), date: issue.date, untrusted: true };
}

export function hideChronicleNote(c: CityService, id: string): { ok: true } {
  if (!chronicleReady(c)) throw new CityError('NOT_FOUND', '没有这条编者按。', 'chronicle_note_not_found');
  if (!/^[1-9]\d{0,14}$/.test(id)) throw cityBadRequest('编者按编号无效。', 'bad_chronicle_note_id');
  return c.commit(() => {
    if (!c.db.run('UPDATE chronicle_notes SET hidden_at=COALESCE(hidden_at,?) WHERE id=?', c.now(), Number(id)).changes) {
      throw new CityError('NOT_FOUND', '没有这条编者按。', 'chronicle_note_not_found');
    }
    return { ok: true };
  });
}
