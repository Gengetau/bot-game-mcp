import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { SeededRng } from '../../src/core/rng.js';
import { SqliteDb } from '../../src/core/sqlite.js';
import {
  BANK_TERMINALS, CITY_SCHEMA, MINT, createCity, enterCity, findPrincipal, publicCityView, purseOf,
  renderSelfText, runReconcile, selfView, type CityOptions,
} from '../../src/city/index.js';
import { chronicleView } from '../../src/city/chronicle.js';
import { onboardingView } from '../../src/city/onboarding.js';
import { enforceSelfViewBudget } from '../../src/city/views.js';
import { registerCityTools } from '../../src/mcp/city.js';
import { FakeClock } from '../helpers.js';
import { Bot, CityTest, HOUSE, KISSA, MIN, rejects, T0 } from './helpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
function dbFile() {
  const tmp = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'onboarding-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'city.db');
}

const on = { enabled: true };
const off = { enabled: false };
const phone = { type: 'get_phone_number' };
const stamp = { type: 'stamp_station' };
const collect = { type: 'collect_start_fund' };
const station = 'ryokogai:station';
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

// 直接构造运行配置，不继承测试机上的 BOTGAME_CITY_*。
function city(options: Partial<CityOptions> = {}, clock = new FakeClock()) {
  if (!options.now) clock.t = T0;
  const c = createCity({
    dbPath: ':memory:', now: clock.now, rng: new SeededRng('onboarding'), fetchWeather: null,
    onboarding: on, finance: on, capabilityRegistry: on, housing: on, jobs: on, calendar: on,
    notices: on, inbox: on, chronicle: on, ...options,
  });
  c.startSync();
  cleanups.push(() => c.close());
  return new CityTest(c, clock);
}

function newcomer(t: CityTest, name = '晴子') {
  return t.bot(name, { id: name, entry: 'kumominato:station' });
}

function query(b: Bot, what: string, args: Record<string, unknown> = {}) {
  const identity = { name: b.name, id: b.name };
  let call!: () => unknown;
  registerCityTools((name, _config, handler) => {
    if (name === 'world_query') call = () => handler({ what, ...args }, { signal: new AbortController().signal });
  }, { city: b.t.c }, { identity, fixed: true, transport: 'memory' }, () => identity);
  return Promise.resolve(call());
}

function state(b: Bot) {
  const c = b.t.c;
  return onboardingView(c, c.mustResident(b.id))!;
}

function balanced(t: CityTest) {
  expect(t.c.db.scalar('SELECT SUM(balance) FROM accounts')).toBe(0);
  expect(t.c.db.all('SELECT transaction_id FROM ledger_entries GROUP BY transaction_id HAVING SUM(delta)<>0')).toEqual([]);
  expect(runReconcile(t.c, 'onboarding').ok).toBe(true);
}

function reopen(b: Bot, dbPath: string, opts: Partial<CityOptions>) {
  b.t.c.close();
  const t = city({ dbPath, now: b.t.clock.now, rng: new SeededRng('reopen'), ...opts }, b.t.clock);
  const principal = findPrincipal(t.c, { id: b.name })!;
  const result = enterCity(t.c, principal);
  t.online.set(b.id, { principalId: b.principalId });
  return { bot: new Bot(t, b.id, b.principalId, b.name), principal, result };
}

describe('入城手续与晴空金库', () => {
  it('默认关闭、显式环境开关；关闭时无提示、查询或动作，旧启动资金交易和分录不变', async () => {
    expect(loadConfig(undefined, {}).city.onboarding.enabled).toBe(false);
    expect(loadConfig(undefined, { BOTGAME_CITY_ONBOARDING: '1' }).city.onboarding.enabled).toBe(true);
    const t = city({ onboarding: off, capabilityRegistry: off });
    const b = newcomer(t);
    expect(b.view()).not.toHaveProperty('onboarding');
    expect(b.view()).not.toHaveProperty('phone');
    for (const action of [phone, collect]) rejects(() => b.act(action), 'BAD_REQUEST', 'unknown_action');
    for (const what of ['phone', 'onboarding']) await expect(query(b, what)).rejects.toThrow();
    expect(t.c.db.all('SELECT * FROM ledger_transactions')).toEqual([{
      transaction_id: 1, cause_key: 'grant:first-entry:' + b.principalId, kind: 'grant',
      label: '进城启动资金', visit_id: null, created_at: T0,
    }]);
    expect(t.c.db.all('SELECT * FROM ledger_entries ORDER BY entry_id')).toEqual([
      { entry_id: 1, transaction_id: 1, account_id: MINT, delta: -200_000 },
      { entry_id: 2, transaction_id: 1, account_id: purseOf(b.id), delta: 200_000 },
    ]);
  });

  it('降级丢号；重升时无论开关按创建顺序给老居民和室友发号，同毫秒按插入顺序，不派清单', async () => {
    const dbPath = dbFile();
    const t = city({ dbPath, house: HOUSE, finance: off });
    const a = newcomer(t);
    const b = newcomer(t, '春子');
    expect(b.act(phone).phone).toBe('070-1003');
    expect(a.act(phone).phone).toBe('070-1004');
    t.c.close();
    const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
    for (const flags of [['--dry-run'], []]) {
      const result = JSON.parse(execFileSync(process.execPath, [script, '--db', dbPath, '--to', '35', ...flags], { encoding: 'utf8' }));
      expect(result).toMatchObject({ from_version: 36, to_version: 35, pending_funds: 0 });
    }
    const older = new SqliteDb(dbPath, { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 35) });
    expect(older.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE name IN ('resident_phones','resident_onboarding')")).toBe(0);
    older.close();
    const up = city({ dbPath, onboarding: off, house: HOUSE });
    expect(up.c.db.all('SELECT resident_id, number FROM resident_phones ORDER BY number')).toEqual(
      [...HOUSE.map(h => up.residentOf(h.actorId)), a.id, b.id].map((resident_id, i) => ({ resident_id, number: 1001 + i })),
    );
    expect(() => up.c.db.run('INSERT INTO resident_phones(resident_id) VALUES (?)', a.id)).toThrow(/UNIQUE/);
    const { bot: old, result } = reopen(new Bot(up, a.id, a.principalId, a.name), dbPath, { house: HOUSE });
    expect(result.granted_yen).toBe(0);
    expect(old.view().phone).toBe('070-1003');
    expect(old.act(phone)).toMatchObject({ replayed: true, phone: '070-1003' });
    expect(old.view()).not.toHaveProperty('onboarding');
    expect(await query(old, 'onboarding')).toEqual({ settled: true });
    const fresh = newcomer(old.t, '冬子');
    expect(fresh.act(phone).phone).toBe('070-1005');
    expect(await query(old, 'phone', { resident_id: fresh.id })).toEqual({ phone: '070-1003' });
    expect(JSON.stringify(old.view())).not.toContain('070-1005');
    expect(JSON.stringify(publicCityView(old.t.c))).not.toContain('070-1005');
  });

  it('银行没有可用终端时发全款，后续关闸隐藏号码，关闸期间登记的居民再开启时按老居民处理', async () => {
    const dbPath = dbFile();
    const t = city({ dbPath });
    const terminals = [...BANK_TERMINALS];
    const b = (() => {
      BANK_TERMINALS.clear();
      try {
        return newcomer(t);
      } finally {
        for (const id of terminals) BANK_TERMINALS.add(id);
      }
    })();
    expect(state(b).total).toBe(8);
    expect(b.view().wallet.yen).toBe(200_000);
    expect(b.act(phone).phone).toBe('070-1001');
    const { bot: paused } = reopen(b, dbPath, { onboarding: off });
    expect(paused.view()).not.toHaveProperty('phone');
    rejects(() => paused.act(phone), 'BAD_REQUEST', 'unknown_action');
    rejects(() => paused.act(collect, 'fund-disabled'), 'BAD_REQUEST', 'unknown_action');
    const other = newcomer(paused.t, '冬子');
    const { bot: old } = reopen(other, dbPath, {});
    expect(old.view().phone).toBe('070-1002');
    expect(await query(old, 'onboarding')).toEqual({ settled: true });
    expect(selfView(old.t.c, old.t.c.mustResident(b.id)).phone).toBe('070-1001');
    balanced(old.t);
  });

  it('按序办理，办号免费、号码唯一；拒绝提前、异地、重复领取，回执重放幂等，仅一份通知和日报记录', async () => {
    const t = city();
    const b = newcomer(t);
    expect(b.view().wallet.yen).toBe(10_000);
    expect(await query(b, 'phone')).toEqual({ phone: null });
    expect(await query(b, 'onboarding')).toMatchObject({ done: 1, total: 9 });
    const failure = rejects(() => b.act(collect), 'PRECONDITION_FAILED', 'onboarding_incomplete');
    expect(failure.data?.missing).toHaveLength(7);
    expect(failure.message).toContain('办手机号');
    expect(b.act(phone).phone).toBe('070-1001');
    rejects(() => b.act(phone), 'PRECONDITION_FAILED', 'phone_already_issued');
    expect(b.view().phone).toBe('070-1001');
    expect(b.view().wallet.yen).toBe(10_000);
    b.act(stamp);
    balanced(t);
    const trip = b.act({ type: 'travel', to: KISSA }).trip;
    expect(state(b).done).toBe(3);
    t.run(trip.ends_at_ms - t.clock.t);
    expect(state(b).done).toBe(4);
    b.act({ type: 'buy', sku: 'coffee' });
    expect(state(b).done).toBe(5);
    balanced(t);
    for (const what of ['homes', 'jobs', 'calendar']) await query(b, what);
    expect(state(b).done).toBe(8);
    rejects(() => b.act(collect), 'PRECONDITION_FAILED', 'bank_terminal_required');
    b.go(station);
    expect(b.view().can).toContain('collect_start_fund');
    expect(() => t.c.commit(() => {
      b.act(collect, 'fund-retry');
      throw new Error('模拟提交失败');
    })).toThrow('模拟提交失败');
    expect(state(b).done).toBe(8);
    expect(t.balance(MINT)).toBe(-10_000);
    expect(t.c.db.scalar("SELECT count(*) FROM inbox_items WHERE ref_kind='onboarding'")).toBe(0);
    expect(b.act(collect, 'fund-retry').granted_yen).toBe(190_000);
    expect(b.act(collect, 'fund-retry').replayed).toBe(true);
    rejects(() => b.act(collect), 'PRECONDITION_FAILED', 'no_start_fund');
    expect(t.balance(MINT)).toBe(-200_000);
    expect(b.view()).not.toHaveProperty('onboarding');
    expect(state(b)).toMatchObject({ completed: true, done: 9, total: 9 });
    balanced(t);
    t.online.clear();
    t.clock.advance(24 * 60 * MIN);
    t.c.runDue();
    expect(t.c.db.scalar("SELECT count(*) FROM inbox_items WHERE ref_kind='onboarding'")).toBe(1);
    expect(chronicleView(t.c).issue?.lines.filter(line => line === b.name + ' 办完了入城手续')).toHaveLength(1);
  });

  it('乱序浏览公告、看房、工作，区内移动不计，异地办号失败；重启后按新总额减实际已领金额', async () => {
    const dbPath = dbFile();
    const t = city({ dbPath, calendar: off });
    const b = newcomer(t);
    await expect(query(b, 'notices', { limit: -1 })).rejects.toThrow();
    expect(state(b).done).toBe(1);
    await query(b, 'notices');
    await query(b, 'homes');
    await query(b, 'homes');
    b.act({ type: 'work', job: 'kumominato:station-guide' });
    expect(state(b).done).toBe(3);
    t.run(31 * MIN);
    expect(state(b).done).toBe(4);
    b.go('kumominato:south-conbini');
    rejects(() => b.act(phone), 'PRECONDITION_FAILED', 'phone_counter_required');
    b.act({ type: 'buy', sku: 'onigiri' });
    expect(state(b).done).toBe(5);
    b.go(station);
    b.act(stamp);
    expect(state(b).done).toBe(7);
    balanced(t);
    const { bot: again, result } = reopen(b, dbPath, { params: { firstEntryGrantYen: 150_000, onboardingPocketYen: 1 } });
    expect(result.granted_yen).toBe(0);
    expect(state(again).done).toBe(7);
    expect(again.act(phone, 'phone-after-restart').phone).toBe('070-1001');
    expect(again.act(collect, 'fund-after-restart').granted_yen).toBe(140_000);
    expect(again.t.balance(MINT)).toBe(-150_000);
    balanced(again.t);
  });

  it('银行关闭时直接发全款，八步办结；最后的查询触发一次办结，重开银行不复活', async () => {
    const dbPath = dbFile();
    const t = city({ dbPath, finance: off, chronicle: off, inbox: off });
    const b = newcomer(t);
    expect(state(b).total).toBe(8);
    expect(b.view().wallet.yen).toBe(200_000);
    rejects(() => b.act(collect), 'BAD_REQUEST', 'unknown_action');
    b.act(stamp);
    b.act(phone);
    b.go(KISSA);
    b.act({ type: 'buy', sku: 'coffee' });
    for (const what of ['calendar', 'jobs', 'homes', 'homes']) await query(b, what);
    expect(state(b).completed).toBe(true);
    expect(t.c.db.scalar("SELECT count(*) FROM chronicle_facts WHERE kind='onboarding'")).toBe(0);
    const { bot: again } = reopen(b, dbPath, {});
    expect(again.view()).not.toHaveProperty('onboarding');
    expect(again.view().inbox.unread).toBe(1);
    expect(again.t.balance(MINT)).toBe(-200_000);
    balanced(again.t);
  });

  it('银行中途停用：下次进城补齐且不重复，缩小清单，旧管线也能办号、盖章、坐车和购物', () => {
    const dbPath = dbFile();
    const t = city({ dbPath });
    const first = newcomer(t);
    const { bot: b, result, principal } = reopen(first, dbPath, {
      finance: off, capabilityRegistry: off, jobs: off, calendar: off, notices: off, law: off,
    });
    expect(result.granted_yen).toBe(190_000);
    expect(enterCity(b.t.c, principal).granted_yen).toBe(0);
    expect(state(b).total).toBe(5);
    b.act(phone);
    b.act(stamp);
    b.go(KISSA);
    b.act({ type: 'buy', sku: 'coffee' });
    expect(state(b).completed).toBe(true);
    expect(b.t.balance(MINT)).toBe(-200_000);
    expect(b.t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions WHERE cause_key=?', 'grant:start-fund:' + b.principalId)).toBe(1);
    balanced(b.t);
  });

  it('零用钱封顶；总额降到已领以下不扣回，不产生负尾款', () => {
    const dbPath = dbFile();
    const t = city({ dbPath, params: { firstEntryGrantYen: 8_000 } });
    const b = newcomer(t);
    expect(b.view().wallet.yen).toBe(8_000);
    const { bot: again, result } = reopen(b, dbPath, { finance: off, params: { firstEntryGrantYen: 5_000 } });
    expect(result.granted_yen).toBe(0);
    expect(again.t.balance(MINT)).toBe(-8_000);
    balanced(again.t);
  });

  it('有余量时显示下一步，超限先裁重复信箱摘要再裁手续，保留本人号码与其他信息', () => {
    const t = city({ capabilityRegistry: off, calendar: off, jobs: off, notices: off, inbox: off });
    const b = newcomer(t);
    b.act(phone);
    const full = b.view({ maxBytes: 20_000 });
    expect(full.onboarding).toContain('盖第一枚站章');
    expect(renderSelfText(full, 20_000)).toContain(full.onboarding);
    const { onboarding, ...rest } = full;
    expect(b.view({ maxBytes: bytes(rest) })).toEqual(rest);
    const input = { ...full, inbox: { unread: 2, latest: ['甲', '乙'] }, note: '保留这条信息' };
    const one = { ...input, inbox: { unread: 2, latest: ['甲'] } };
    expect(enforceSelfViewBudget({ ...input }, bytes(one))).toEqual(one);
    const { onboarding: _line, ...without } = one;
    expect(enforceSelfViewBudget({ ...input }, bytes(without))).toEqual(without);
    expect(Buffer.byteLength(renderSelfText(full))).toBeLessThanOrEqual(1536);
  });

  it('各玩法同时开启，站厅本人视图与文字都守预算', () => {
    const t = city({
      housing: { ...on, houseDoor: on }, ownerPage: { ...on, manage: true, statusCard: true }, ownerAccounts: on,
      invites: on, transferGuard: { sameAccount: true }, ownerDates: { ...on, menu: on, atTable: on },
      finance: { ...on, houseEnabled: true }, inbox: { ...on, houseLetters: true }, venue: { automaton: true },
      activities: on, appointments: on, craft: on, consignment: on, trade: on, treats: on, npc: on,
      microEvents: true, buffs: true, regionEvents: on, law: { enabled: true, autoEnforce: true },
      civic: on, ugc: on, wardrobe: on, transit: { multimodal: true }, takeout: on,
      expansion: { catalogedWards: true, wave3StageA: true, wave3StageB: true, wave3StageARoommates: true, wave3StageBRoommates: true },
      wave1: { skyportPier: on, hiyorizakaBatch2: on }, params: { tracesEnabled: true },
    });
    const b = newcomer(t);
    for (const action of [null, phone, stamp]) {
      if (action) b.act(action);
      const view = selfView(t.c, t.c.mustResident(b.id));
      expect(bytes(view)).toBeLessThanOrEqual(4608);
      expect(Buffer.byteLength(renderSelfText(view))).toBeLessThanOrEqual(1536);
      if (action) expect(view.phone).toBe('070-1001');
    }
  });
});
