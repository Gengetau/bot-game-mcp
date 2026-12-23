/** 入城手续：只在原业务成功的事务内记进度，读本人视图和动作预检不写库。 */
import { ENTRY_PLACES, place, publicPlace } from './catalog.js';
import { chronicleFact } from './chronicle.js';
import { BANK_TERMINALS } from './finance.js';
import { addInboxItem } from './inbox.js';
import { ledger, MINT, purseOf } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { placeOpen } from './trips.js';

type Progress = { done_json: string; fund_pending: number; completed_at: number | null };
type Observation = { query?: string; from?: string; to?: string };
export type OnboardingAction = 'get_phone_number' | 'collect_start_fund';

function progress(c: CityService, r: CityResident) {
  if (!c.onboardingEffective || r.origin === 'house') return;
  return c.db.get<Progress>('SELECT * FROM resident_onboarding WHERE resident_id = ?', r.resident_id);
}

export function phoneOf(c: CityService, r: CityResident): string | null {
  if (!c.onboardingEffective) return null;
  const row = c.db.get<{ number: number }>('SELECT number FROM resident_phones WHERE resident_id = ?', r.resident_id);
  return row ? '070-' + row.number : null;
}

/** 迁移以后、开关关闭期间登记的人，以及启动时从小屋配置新增的室友，均按老居民补号。 */
export function numberSettledResidents(c: CityService): void {
  if (!c.onboardingEffective) return;
  c.db.run(`INSERT INTO resident_phones(resident_id)
    SELECT resident_id FROM residents r
    WHERE NOT EXISTS (SELECT 1 FROM resident_phones p WHERE p.resident_id=r.resident_id)
      AND NOT EXISTS (SELECT 1 FROM resident_onboarding o WHERE o.resident_id=r.resident_id)
    ORDER BY created_at, rowid`);
}

function openCounter(c: CityService, id: string): boolean {
  const p = publicPlace(id, c.publicPlaceFilter());
  return !!p && placeOpen(c, p, c.now()).open;
}

export function startFundAvailable(c: CityService): boolean {
  return c.onboardingEffective && c.financeEffective && [...BANK_TERMINALS].some(id => openCounter(c, id));
}

export function noticesReadable(c: CityService): boolean {
  return c.noticesEffective || (c.enforcementSchemaReady && (c.lawEffective || c.autoEnforceEffective));
}

type Step = {
  id: string;
  title: string;
  hint: (c: CityService) => string;
  applies?: (c: CityService, p: Progress) => boolean;
  detected: (c: CityService, r: CityResident, observation: Observation) => boolean;
};

// 持久事实直接查原表。跨区到达、成功浏览在发生时记下，不从当前地点或自动预览反推。
const STEPS: Step[] = [
  { id: 'entry', title: '入城登记', hint: () => '首次进城', detected: () => true },
  { id: 'phone', title: '办手机号', hint: () => '云港站或棱光街站大厅 get_phone_number',
    detected: (c, r) => !!phoneOf(c, r) },
  { id: 'stamp', title: '盖第一枚站章', hint: () => '任一车站大厅 stamp_station',
    detected: (c, r) => !!c.db.get("SELECT 1 FROM resident_stamps WHERE resident_id=? AND station_id NOT LIKE 'limited:%'", r.resident_id) },
  { id: 'trip', title: '坐一次车', hint: () => '用 travel 到另一个片区',
    detected: (_c, _r, o) => !!o.from && !!o.to && place(o.from)?.area !== place(o.to)?.area },
  { id: 'purchase', title: '吃一顿或买一样东西', hint: () => '到店用 buy 购物',
    detected: (c, r) => !!c.db.get(`SELECT 1 FROM ledger_entries e JOIN ledger_transactions t USING(transaction_id)
      WHERE e.account_id=? AND e.delta<0 AND t.kind='purchase'`, purseOf(r.resident_id)) },
  { id: 'housing', title: '看看住处', hint: () => 'world_query what=homes', applies: c => c.housingEffective,
    detected: (c, r, o) => o.query === 'homes' || !!c.db.get('SELECT 1 FROM residences WHERE resident_id=?', r.resident_id) },
  { id: 'jobs', title: '找份活', hint: () => 'world_query what=jobs', applies: c => c.jobsEffective,
    detected: (c, r, o) => o.query === 'jobs' || !!c.db.get(
      "SELECT 1 FROM activities WHERE resident_id=? AND kind='job' AND status='completed'", r.resident_id) },
  // Temporary announcements must not add a requirement to the starting grant.
  { id: 'news', title: '看看城里有什么事', hint: c => 'world_query what=' + (c.calendarEffective ? 'calendar' : 'notices'),
    applies: c => (c.calendarEnabled && c.calendarEffective) || noticesReadable(c),
    detected: (_c, _r, o) => o.query === 'calendar' || o.query === 'notices' },
  { id: 'fund', title: '去银行领启动资金', hint: () => '云港、棱光街或日和坂站的晴空金库 collect_start_fund',
    applies: (c, p) => !!p.fund_pending && startFundAvailable(c),
    detected: (c, r) => !!c.db.get('SELECT 1 FROM ledger_transactions WHERE cause_key=?', fundKey(r)) },
];

function activeSteps(c: CityService, p: Progress) {
  return STEPS.filter(s => !s.applies || s.applies(c, p));
}

export function onboardingView(c: CityService, r: CityResident) {
  const p = progress(c, r);
  if (!p) return null;
  const done = new Set<string>(JSON.parse(p.done_json));
  const completed = p.completed_at !== null;
  const applicable = completed ? STEPS.filter(s => done.has(s.id)) : activeSteps(c, p);
  const steps = applicable.map(s => ({
    id: s.id, title: s.title, hint: s.hint(c), done: done.has(s.id),
    ...(s.id === 'fund' ? { locked: applicable.some(other => other !== s && !done.has(other.id)) } : {}),
  }));
  return { completed, done: steps.filter(s => s.done).length, total: steps.length, steps };
}

export function onboardingFields(c: CityService, r: CityResident) {
  if (!c.onboardingEffective) return {};
  const phone = phoneOf(c, r);
  const list = onboardingView(c, r);
  const next = list?.steps.find(s => !s.done);
  return {
    ...(phone ? { phone } : {}),
    ...(list && next ? { onboarding: `入城手续 ${list.done}/${list.total} · 下一步：${next.title}（${next.hint}）` } : {}),
  };
}

/** 结清时冻结实际适用的步骤；日后重新打开某个功能也不再派发手续或通知。 */
export function advanceOnboarding(c: CityService, r: CityResident, at: number, observation: Observation = {}): void {
  const p = progress(c, r);
  if (!p || p.completed_at !== null) return;
  const done = new Set<string>(JSON.parse(p.done_json));
  const steps = activeSteps(c, p);
  for (const s of steps) {
    if (!done.has(s.id) && s.detected(c, r, observation)) done.add(s.id);
  }
  // 柜台停用后必须先等下次进城补款，即使其余手续已办完。
  const completed = (!p.fund_pending || done.has('fund')) && steps.every(s => done.has(s.id));
  const json = JSON.stringify(completed ? steps.map(s => s.id) : [...done]);
  if (!completed && json === p.done_json) return;
  c.db.run('UPDATE resident_onboarding SET done_json=?, completed_at=?, fund_pending=? WHERE resident_id=?',
    json, completed ? at : null, completed ? 0 : p.fund_pending, r.resident_id);
  if (!completed) return;
  addInboxItem(c, { residentId: r.resident_id, kind: 'system_notice', summary: '入城手续已办完，欢迎来到晴空都！',
    refKind: 'onboarding', createdAt: at, allowDrain: true });
  chronicleFact(c, at, 'onboarding', r.name);
}

const fundKey = (r: CityResident) => 'grant:start-fund:' + r.principal_id;

/** 差额只看本人的首笔实发分录，不看现有余额或今天配置的零用钱。零差额也占住原因键。 */
function payRemainder(c: CityService, r: CityResident): number {
  const paid = c.db.scalar(`SELECT COALESCE(SUM(e.delta),0) FROM ledger_transactions t JOIN ledger_entries e USING(transaction_id)
    WHERE t.cause_key=? AND e.account_id=?`, 'grant:first-entry:' + r.principal_id, purseOf(r.resident_id));
  const yen = Math.max(0, c.params.firstEntryGrantYen - paid);
  return ledger(c, fundKey(r), 'grant', '进城启动资金尾款', [[MINT, -yen], [purseOf(r.resident_id), yen]]) ? yen : 0;
}

export function grantOnEntry(c: CityService, r: CityResident, created: boolean, at: number): number {
  const enroll = created && c.onboardingEffective;
  const split = enroll && startFundAvailable(c);
  if (enroll) {
    c.db.run('INSERT INTO resident_onboarding(resident_id, fund_pending) VALUES (?,?)', r.resident_id, split ? 1 : 0);
  }
  const total = c.params.firstEntryGrantYen;
  const yen = split ? Math.min(c.params.onboardingPocketYen, total) : total;
  const granted = ledger(c, 'grant:first-entry:' + r.principal_id, 'grant', '进城启动资金', [[MINT, -yen], [purseOf(r.resident_id), yen]]);
  let extra = 0;
  if (!created && progress(c, r)?.fund_pending && !startFundAvailable(c)) {
    extra = payRemainder(c, r);
    c.db.run('UPDATE resident_onboarding SET fund_pending=0 WHERE resident_id=?', r.resident_id);
  }
  advanceOnboarding(c, r, at);
  return (granted ? yen : 0) + extra;
}

export function onboardingIssue(c: CityService, r: CityResident, type: OnboardingAction) {
  if (type === 'get_phone_number') {
    if (phoneOf(c, r)) return { reason: 'phone_already_issued', say: '你已经有手机号了。' };
    if (r.trip_id || !r.place_id || !ENTRY_PLACES.includes(r.place_id) || !openCounter(c, r.place_id)) {
      return { reason: 'phone_counter_required', say: '请到云港站或棱光街站大厅免费办号。' };
    }
    if (c.db.scalar("SELECT seq FROM sqlite_sequence WHERE name='resident_phones'") >= 9999) {
      return { reason: 'phone_numbers_exhausted', say: '当前号段已用完。' };
    }
    return null;
  }
  const list = onboardingView(c, r);
  if (!list?.steps.some(s => s.id === 'fund' && !s.done)) {
    return { reason: 'no_start_fund', say: '没有待领的启动资金。' };
  }
  const missing = list.steps.filter(s => s.id !== 'fund' && !s.done).map(s => s.title);
  if (missing.length) return { reason: 'onboarding_incomplete', say: '还需办完：' + missing.join('、'), data: { missing } };
  if (r.trip_id || !r.place_id || !BANK_TERMINALS.has(r.place_id) || !openCounter(c, r.place_id)) {
    return { reason: 'bank_terminal_required', say: '请到日和坂站、棱光街站或云港站的晴空金库终端办理。' };
  }
  return null;
}

export function onboardingActions(c: CityService, r: CityResident): OnboardingAction[] {
  if (!c.onboardingEffective || r.origin === 'house' || r.trip_id || !r.place_id) return [];
  if (!ENTRY_PLACES.includes(r.place_id) && !BANK_TERMINALS.has(r.place_id)) return [];
  const actions: OnboardingAction[] = [];
  if (!onboardingIssue(c, r, 'get_phone_number')) actions.push('get_phone_number');
  if (startFundAvailable(c) && !onboardingIssue(c, r, 'collect_start_fund')) actions.push('collect_start_fund');
  return actions;
}

export function executeOnboarding(c: CityService, r: CityResident, type: OnboardingAction) {
  if (type === 'collect_start_fund') return { granted_yen: payRemainder(c, r) };
  c.db.run('INSERT INTO resident_phones(resident_id) VALUES (?)', r.resident_id);
  return { phone: phoneOf(c, r) };
}
