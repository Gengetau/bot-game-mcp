/**
 * 晴空都编年史：仅用事务内记录和已持久化的业务数据，在 JST 固定时点生成日报与周报。
 * 日报另含入城办结的显示名，和编者按一样标为不可信；站务板与周报只给聚合统计。
 */
import { arrival, newsLine, topLine } from './i18n/chronicle.js';
import type { Lang } from './i18n/words.js';
import { findActivityDef } from './activity-catalog.js';
import { place } from './catalog.js';
import { cityBadRequest, cityPrecondition, CityError } from './errors.js';
import { appendEnforcementLog, buildPublicEnforcementSummary } from './enforcement.js';
import type { CityService } from './service.js';
import { hasPromptInjection } from './text-guard.js';

const DAY = 86_400_000;
const JST = 9 * 3600_000;
const DAILY = (5 * 60 + 5) * 60_000;  // 次日 05:05 JST 发前一天的日报
const WEEKLY = (5 * 60 + 10) * 60_000;  // 周日 05:10 JST 发上个完整统计周
type Kind = 'daily' | 'weekly';
type Entry = { kind: string; key: string; count: number };
type Issue = { id: number; date: string; kind: Kind; entries_json: string };
const dateAt = (at: number) => new Date(at + JST).toISOString().slice(0, 10);
const midnight = (date: string) => Date.parse(date + 'T00:00:00+09:00');
const shift = (date: string, days: number) => dateAt(midnight(date) + days * DAY);

/** 在原事务内追加事实。只有入城办结记下当时的显示名。 */
export function chronicleFact(c: CityService, at: number, kind: 'place' | 'move_in' | 'book' | 'onboarding', key = ''): void {
  if (!c.chronicleEffective) return;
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

function collect(c: CityService, date: string): Entry[] {
  const start = midnight(date);
  const end = start + DAY;
  const out = c.db.all<Entry>('SELECT kind,key,count FROM chronicle_facts WHERE date=? ORDER BY kind,key', date);
  if (hasTable(c, 'activities')) {
    for (const row of c.db.all<{ def_id: string; count: number }>(
      `SELECT def_id,COUNT(*) AS count FROM activities WHERE status='completed'
       AND finished_at>=? AND finished_at<? GROUP BY def_id ORDER BY def_id`, start, end)) {
      const def = findActivityDef(row.def_id);
      if (def && !row.def_id.startsWith('home:') && !row.def_id.startsWith('salon:')) {
        out.push({ kind: 'activity', key: row.def_id, count: row.count });
      }
    }
  }
  // 只读取固定的聚合来源，不读取或拼接玩家写的正文。
  const sources = [
    ['donation', 'ledger_transactions', "kind='civic_donation'", 'created_at'],
    ['auction', 'venue_auctions', "status='settled' AND winner_id IS NOT NULL", 'settled_at'],
    ['takeout', 'takeout_orders', "status='delivered'", 'delivered_at'],
    ['owner_date', 'reservations', "status IN ('kept','settled')", 'kept_at'],
    ['civic', 'civic_proposals', "status='executed'", 'executed_at'],
    ['salon', 'salons', "status='completed'", 'resolved_at'],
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

/** 注册两个可补跑的连续作业；开关关闭时不建立或消费日程。 */
export function installChronicle(c: CityService): void {
  if (!c.chronicleEffective) return;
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
        if (row.kind === 'onboarding') continue;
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
    // 普通重启保留待处理作业；降级取消不支持的日程，重升从最后一期接续。
    if (!c.db.get("SELECT 1 FROM scheduled_jobs WHERE kind='chronicle_daily' AND status='pending'")) {
      const latest = getIssue(c, 'daily');
      scheduleDaily(c, latest ? shift(latest.date, 1) : first);
    }
    if (!c.db.get("SELECT 1 FROM scheduled_jobs WHERE kind='chronicle_weekly' AND status='pending'")) {
      const latest = getIssue(c, 'weekly');
      const firstSunday = shift(first, 7);
      const weekday = new Date(firstSunday + 'T00:00:00Z').getUTCDay();
      // 周报日期为周六；加 8 天得到下一个发报周日。
      scheduleWeekly(c, latest ? shift(latest.date, 8) : shift(firstSunday, (7 - weekday) % 7));
    }
  });
}

function summary(entries: Entry[], lang: Lang = 'zh'): string[] {
  const sorted = [...entries].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const count = (kind: string) => entries.find((r) => r.kind === kind)?.count ?? 0;
  const lines: string[] = [];
  const hot = sorted.find((r) => r.kind === 'place' && place(r.key));
  const active = sorted.find((r) => r.kind === 'activity' && findActivityDef(r.key));
  if (hot) lines.push(topLine(lang, 'place', hot.key, place(hot.key)!.name, hot.count));
  if (active) lines.push(topLine(lang, 'activity', active.key, findActivityDef(active.key)!.name, active.count));
  for (const [kind, text] of [
    ['move_in', '有居民入住'], ['book', '漂流书流转'], ['auction', '竞拍成交'],
    ['takeout', '外卖送达'], ['owner_date', '邀约成行'], ['donation', '公益捐赠'],
    ['civic', '社区议案生效'], ['salon', '公开沙龙举办'],
  ] as const) if (count(kind)) lines.push(newsLine(lang, kind, text, count(kind)));
  return lines;
}

function getIssue(c: CityService, kind: Kind, date?: string): Issue | undefined {
  if (!c.chronicleEffective) return undefined;
  return date
    ? c.db.get<Issue>('SELECT * FROM city_chronicle WHERE date=? AND kind=?', date, kind)
    : c.db.get<Issue>('SELECT * FROM city_chronicle WHERE kind=? ORDER BY date DESC LIMIT 1', kind);
}

/** 站务板最多三条，只取真正的昨天，不拿更旧的一期冒充。 */
export function yesterdayChronicle(c: CityService, at = c.now()): { date: string; lines: string[] } | null {
  const issue = getIssue(c, 'daily', shift(dateAt(at), -1));
  return issue ? { date: issue.date, lines: summary(JSON.parse(issue.entries_json)).slice(0, 3) } : null;
}

/** 公开读取最新一期或指定 JST 日期，编者按始终显式标记不可信。 */
export function chronicleView(c: CityService, kindRaw: unknown = 'daily', dateRaw?: unknown, lang: Lang = 'zh') {
  if (!c.chronicleEffective) throw new CityError('NOT_FOUND', '编年史未开放。', 'chronicle_disabled');
  if (kindRaw !== 'daily' && kindRaw !== 'weekly') throw cityBadRequest('kind 须为 daily 或 weekly。', 'bad_chronicle_kind');
  if (dateRaw !== undefined &&
      (typeof dateRaw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ||
       !Number.isFinite(midnight(dateRaw)) || dateAt(midnight(dateRaw)) !== dateRaw)) {
    throw cityBadRequest('date 须为有效的晴空都时间（UTC+9）日期 YYYY-MM-DD。', 'bad_chronicle_date');
  }
  const issue = getIssue(c, kindRaw, dateRaw as string | undefined);
  if (!issue) return { issue: null };
  const notes = c.db.all<{ id: number; text: string }>(
    'SELECT id,text FROM chronicle_notes WHERE issue_id=? AND hidden_at IS NULL ORDER BY id LIMIT 3', issue.id,
  ).map((n) => ({ id: n.id, text: n.text, untrusted: true as const }));
  const entries: Entry[] = JSON.parse(issue.entries_json);
  const lines = summary(entries, lang);
  const arrivals = entries.filter(e => e.kind === 'onboarding');
  for (const row of arrivals) {
    for (let i = 0; i < row.count; i++) lines.push(arrival(lang, row.key));
  }
  return { issue: { date: issue.date, kind: issue.kind, lines, ...(arrivals.length ? { untrusted: true } : {}), notes } };
}

type NoteIssue = { reason: string; say: string; code: 'BAD_REQUEST' | 'PRECONDITION_FAILED' };

/** 与动作视图共用的只读校验；发稿仍在同一写事务内再次检查。 */
export function checkChronicleNote(c: CityService, residentId: string, at: number, input?: { text: unknown }): NoteIssue | null {
  const raw = input?.text;
  if (input && (typeof raw !== 'string' || !raw.trim() || [...raw.trim()].length > 100 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw) || hasPromptInjection(raw))) {
    return { code: 'BAD_REQUEST', reason: 'bad_chronicle_note', say: '编者按须为一段 1–100 字的单行正文，不得写角色指令。' };
  }
  const date = dateAt(at);
  // 当天发布的是昨日见闻；限额按实际投稿日算，不按报道日期算。
  if (!getIssue(c, 'daily', shift(date, -1))) {
    return { code: 'PRECONDITION_FAILED', reason: 'chronicle_not_published', say: '今天的日报还未发布。' };
  }
  if (c.db.get('SELECT 1 FROM chronicle_notes WHERE resident_id=? AND posted_date=?', residentId, date)) {
    return { code: 'PRECONDITION_FAILED', reason: 'chronicle_note_daily', say: '每位居民每天只可提交一条编者按。' };
  }
  return null;
}

/** 写入今天的一条编者按；隐藏既有投稿不会重置作者当天额度。 */
export function writeChronicleNote(c: CityService, residentId: string, raw: unknown, at: number) {
  const check = checkChronicleNote(c, residentId, at, { text: raw });
  if (check) throw new CityError(check.code, check.say, check.reason);
  const text = (raw as string).trim();
  const date = dateAt(at);
  const issue = getIssue(c, 'daily', shift(date, -1))!;
  const changed = c.db.run(
    'INSERT OR IGNORE INTO chronicle_notes(issue_id,resident_id,posted_date,text,created_at) VALUES (?,?,?,?,?)',
    issue.id, residentId, date, text, at,
  );
  if (!changed.changes) throw cityPrecondition('每位居民每天只可提交一条编者按。', 'chronicle_note_daily');
  return { status: 'completed', note_id: Number(changed.lastInsertRowid), date: issue.date, untrusted: true };
}

/** 管理员仅隐藏展示，不删除编者按或释放限额。 */
export function hideChronicleNote(c: CityService, id: string): { ok: true } {
  if (!c.chronicleEffective) throw new CityError('NOT_FOUND', '没有这条编者按。', 'chronicle_note_not_found');
  if (!/^[1-9]\d{0,14}$/.test(id)) throw cityBadRequest('编者按编号无效。', 'bad_chronicle_note_id');
  return c.commit(() => {
    const row = c.db.get<{ resident_id: string; hidden_at: number | null }>(
      'SELECT resident_id, hidden_at FROM chronicle_notes WHERE id = ?',
      Number(id),
    );
    if (!row) throw new CityError('NOT_FOUND', '没有这条编者按。', 'chronicle_note_not_found');
    if (row.hidden_at === null) {
      const now = c.now();
      c.db.run('UPDATE chronicle_notes SET hidden_at = ? WHERE id = ?', now, Number(id));
      if (c.enforcementSchemaReady) {
        appendEnforcementLog(c, {
          resident_id: row.resident_id,
          tier: 'T4',
          action: 'hide',
          actor: 'admin',
          public_summary: buildPublicEnforcementSummary({
            tier: 'T4',
            action: 'hide',
            actor: 'admin',
            targetKind: 'chronicle_note',
          }),
          target_kind: 'chronicle_note',
          target_id: id,
          created_at: now,
        });
      }
    }
    return { ok: true };
  });
}
