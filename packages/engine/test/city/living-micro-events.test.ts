import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { selfBuffs } from '../../src/city/buffs.js';
import {
  SELF_VIEW_MAX_BYTES,
  addPlain,
  CITY_SCHEMA_VERSION,
  createCity,
  enforceSelfViewBudget,
  ledgerImbalance,
  mementoQuantity,
  microHistory,
  microRoll,
  noteMicroEvent,
  postcardMaterialsFor,
  renderSelfText,
  takeItems,
} from '../../src/city/index.js';
import { createVenueAuction, settleVenueAuction } from '../../src/city/venue-games.js';
import { GameManager } from '../../src/core/manager.js';
import { createRegistry } from '../../src/games/index.js';
import { Authenticator } from '../../src/mcp/auth.js';
import { createCityMcpServer } from '../../src/mcp/server.js';
import { HOUR, MIN, makeCity } from './helpers.js';

const ROOT_DIR = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const TMP_BASE = join(ROOT_DIR, '.tmp');
const DOWNGRADE_SCRIPT = join(ROOT_DIR, 'scripts/city-schema-downgrade.mjs');

const BASE_TIME = Date.UTC(2026, 11, 20, 18, 0); // 2026-12-21 03:00 JST（05:00 前，仍属 2026-12-20 生活日）
const DAY_TIME = Date.UTC(2026, 11, 20, 4, 0); // 2026-12-20 13:00 JST（白昼营业且电车正常发车）
const FIXED_SEED = 'fixed-micro-seed';
const MEMENTO_TICKET = 'memento:city-ticket';

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTmpDir(prefix: string): string {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(join(TMP_BASE, prefix));
  cleanupDirs.push(dir);
  return dir;
}

function findKeys(residentId: string, count: number, hit: boolean, prefix = 'fixture:'): string[] {
  const keys: string[] = [];
  for (let i = 0; keys.length < count; i++) {
    const key = `${prefix}${i}`;
    if ((microRoll(FIXED_SEED, residentId, key) < 0.18) === hit) keys.push(key);
  }
  return keys;
}

describe('LC-E1 L1 个人微事件与纪念小物', () => {
  it('默认开关关闭时不触发且视图无改动；随机种子与业务键确定性可复现', () => {
    const t = makeCity({ at: BASE_TIME });
    const a = t.bot('花苗');
    const viewBefore = a.view();
    t.c.commit(() => noteMicroEvent(t.c, a.id, 'auction:1', 'auction'));
    expect(microHistory(t.c, a.id)).toEqual([]);
    expect(postcardMaterialsFor(t.c, a.id, '2026-12-20')).toEqual([]);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM resident_micro_events')).toBe(0);
    expect(a.view()).toEqual(viewBefore);
    expect('micro' in a.view()).toBe(false);
    expect((a.view().can as string[]).includes('micro_choose')).toBe(false);

    // 同一 (seed, residentId, businessKey) 恒相等，换业务键或换居民不同
    expect(microRoll(FIXED_SEED, a.id, 'k1')).toBe(microRoll(FIXED_SEED, a.id, 'k1'));
    expect(microRoll(FIXED_SEED, a.id, 'k1')).not.toBe(microRoll(FIXED_SEED, a.id, 'k2'));
    expect(microRoll(FIXED_SEED, a.id, 'k1')).not.toBe(microRoll(FIXED_SEED, 'res_other', 'k1'));
    t.c.close();
  });

  it('冷却 90 分钟、日限 3 次、连续 12 次保底、重复键幂等、生活日与零发钞', () => {
    const t = makeCity({ at: BASE_TIME, params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } });
    const a = t.bot('花苗');
    const misses = findKeys(a.id, 12, false);

    // 连续 11 次未中，期间重复键不推进保底计数
    for (const key of misses.slice(0, 11)) {
      t.c.commit(() => noteMicroEvent(t.c, a.id, key, 'auction'));
    }
    t.c.commit(() => noteMicroEvent(t.c, a.id, misses[0]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(0);

    // 第 12 次保底必中，零发钞、零账本分录
    const ledgerCountBefore = t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions');
    t.c.commit(() => noteMicroEvent(t.c, a.id, misses[11]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(1);
    expect(microHistory(t.c, a.id)[0]?.reward_yen).toBe(0);

    // 03:00 JST 归属前一生活日 2026-12-20，不归属 2026-12-21
    expect(postcardMaterialsFor(t.c, a.id, '2026-12-20')).toHaveLength(1);
    expect(postcardMaterialsFor(t.c, a.id, '2026-12-21')).toHaveLength(0);

    // 90 分钟冷却期内即使必中键也不触发，且不推进 misses
    const hits = findKeys(a.id, 4, true, 'hit:');
    t.run(89 * MIN);
    t.c.commit(() => noteMicroEvent(t.c, a.id, hits[0]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(1);

    // 满 90 分钟触发第 2 次（拿到今日第 2 件纪念小物）
    t.run(1 * MIN);
    t.c.commit(() => noteMicroEvent(t.c, a.id, hits[0]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(2);
    expect(mementoQuantity(t.c, a.id)).toBe(2);

    // 再过 90 分钟触发第 3 次：今日纪念小物已达 2 件上限，自动改发正向小状态
    t.run(90 * MIN);
    t.c.commit(() => noteMicroEvent(t.c, a.id, hits[1]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(3);
    expect(mementoQuantity(t.c, a.id)).toBe(2);
    expect(microHistory(t.c, a.id)[0]?.buff).toBe('inspired');

    // 当日已满 3 次上限，即使过 90 分钟也不再触发
    t.run(90 * MIN);
    t.c.commit(() => noteMicroEvent(t.c, a.id, hits[2]!, 'auction'));
    expect(microHistory(t.c, a.id)).toHaveLength(3);

    // 数据库 CHECK 约束也禁止写入非 0 reward_yen
    expect(() =>
      t.c.db.run(
        `INSERT INTO resident_micro_events(event_id,resident_id,business_key,template,score,life_date,status,created_at,reward_yen)
         VALUES ('micro_bad',?,'k_bad','auction',6,'2026-12-20','settled',?,100)`,
        a.id,
        t.c.now(),
      ),
    ).toThrow();

    expect(microHistory(t.c, a.id).every((row) => row.reward_yen === 0)).toBe(true);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions')).toBe(ledgerCountBefore);
    expect(ledgerImbalance(t.c)).toBe(0);
    t.c.close();
  });

  it('postcardMaterialsFor 按 05:00 生活日过滤、按 score 降序最多 8 条且仅含系统模板文案', () => {
    const t = makeCity({ at: Date.UTC(2026, 11, 20, 21, 0), params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } }); // 2026-12-21 06:00 JST
    const a = t.bot('花苗');
    const templates = ['arrival', 'activity', 'table', 'auction', 'arrival', 'table', 'auction', 'activity', 'auction', 'table'] as const;
    for (let i = 0; i < templates.length; i++) {
      const tpl = templates[i]!;
      const score = tpl === 'auction' ? 6 : tpl === 'table' ? 5 : tpl === 'activity' ? 4 : 2;
      t.c.db.run(
        `INSERT INTO resident_micro_events(event_id,resident_id,business_key,template,score,life_date,status,created_at,reward_yen)
         VALUES (?,?,?,?,?,?,'settled',?,0)`,
        `micro_m_${i}`,
        a.id,
        `bk_${i}`,
        tpl,
        score,
        '2026-12-21',
        t.c.now() + i * 1000,
      );
    }
    const materials = postcardMaterialsFor(t.c, a.id, '2026-12-21');
    expect(materials).toHaveLength(8);
    for (let i = 1; i < materials.length; i++) {
      expect(materials[i - 1]!.score).toBeGreaterThanOrEqual(materials[i]!.score);
    }
    expect(materials.every((m) => !m.title.includes('花苗') && !m.body.includes('花苗'))).toBe(true);
    t.c.close();
  });

  for (const registry of [false, true]) {
    it(`micro_choose 二选一：本人可选、防越权、防重复、超时迟到走默认分支、buff 同类不叠乘 ≤12h（capabilityRegistry=${registry}）`, () => {
      const t = makeCity({
        at: DAY_TIME,
        capabilityRegistry: { enabled: registry },
        params: { microEventsEnabled: true, weatherSeed: FIXED_SEED },
      });
      const a = t.bot('花苗');
      const b = t.bot('小雨');
      const [hitKey] = findKeys(a.id, 1, true);
      t.c.commit(() => noteMicroEvent(t.c, a.id, hitKey!, 'activity'));

      const pending = microHistory(t.c, a.id)[0]!;
      expect(pending).toMatchObject({ choices: ['keep', 'remember'], reward_yen: 0 });
      expect(microHistory(t.c, b.id)).toEqual([]);
      expect((a.view().can as string[]).includes('micro_choose')).toBe(true);

      // 非法参数拒绝；他人越权拒绝
      expect(() => a.act({ type: 'micro_choose', event_id: pending.event_id, choice: 'money' })).toThrow();
      expect(() => b.act({ type: 'micro_choose', event_id: pending.event_id, choice: 'keep' })).toThrow();

      // 选 remember：写入 resident_buffs，≤12h 且不叠乘
      const res = a.act({ type: 'micro_choose', event_id: pending.event_id, choice: 'remember' });
      expect(res).toMatchObject({ reward_yen: 0, buff: 'refreshed' });
      const buffs1 = selfBuffs(t.c, a.id, t.c.now());
      expect(buffs1).toHaveLength(1);
      expect(buffs1[0]!.until_ms - t.c.now()).toBeLessThanOrEqual(12 * HOUR);
      expect(buffs1[0]!.until_ms - t.c.now()).toBe(6 * HOUR);

      // 已结不可再选
      expect(() => a.act({ type: 'micro_choose', event_id: pending.event_id, choice: 'keep' })).toThrow();

      // 同类 buff 再次获得：刷新到期时间而不叠乘累加（仍是 6h）
      t.run(90 * MIN);
      const [hitKey2] = findKeys(a.id, 1, true, 'hit2:');
      t.c.commit(() => noteMicroEvent(t.c, a.id, hitKey2!, 'activity'));
      const pending2 = microHistory(t.c, a.id)[0]!;
      a.act({ type: 'micro_choose', event_id: pending2.event_id, choice: 'remember' });
      const buffs2 = selfBuffs(t.c, a.id, t.c.now());
      expect(buffs2).toHaveLength(1);
      expect(buffs2[0]!.until_ms - t.c.now()).toBe(6 * HOUR);

      // 超时迟到：时钟已过 expires_at 但 micro_expire 尚未跑时提交 remember，强制按默认分支 keep 结算
      t.run(90 * MIN);
      const [hitKey3] = findKeys(a.id, 1, true, 'hit3:');
      t.c.commit(() => noteMicroEvent(t.c, a.id, hitKey3!, 'activity'));
      const pending3 = microHistory(t.c, a.id)[0]!;
      t.clock.advance(25 * MIN); // 不调用 runDue，模拟 job 尚未执行
      const lateRes = a.act({ type: 'micro_choose', event_id: pending3.event_id, choice: 'remember' });
      expect(lateRes).toMatchObject({ choice: 'keep', reward_yen: 0, memento: MEMENTO_TICKET });
      // 随后 runDue 不会重复发奖
      t.c.runDue();
      expect(mementoQuantity(t.c, a.id)).toBe(1);
      t.c.close();
    });
  }

  it('超时自动按默认分支结算；重启只收尾不补开；v29->v28 降级保留历史', () => {
    const dir = makeTmpDir('micro-restart-');
    const dbPath = join(dir, 'city.sqlite');
    let now = DAY_TIME;
    const t = makeCity({ dbPath, at: now, params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } });
    const a = t.bot('花苗', { entry: 'kumominato:station' });
    const b = t.bot('小雨', { entry: 'kumominato:station' });

    // A 触发一条待选微事件（20 分钟后到期）
    t.c.commit(() => noteMicroEvent(t.c, a.id, findKeys(a.id, 1, true)[0]!, 'activity'));
    const pendingEv = microHistory(t.c, a.id)[0]!;
    // B 预置 11 次未中，并出发去棱光坊车站（将在停机期间到站）
    t.c.db.run(
      'INSERT INTO resident_micro_state(resident_id,day,count,misses,last_hit) VALUES (?,?,0,11,NULL)',
      b.id,
      t.c.today(),
    );
    b.act({ type: 'travel', to: 'ryokogai:station' });
    t.c.close();

    // 停机 30 分钟后重启（甚至把 microEvents 开关关掉）：
    // 1) A 的 pending 微事件必须按默认分支 keep 收尾结算
    // 2) B 在停机期间到站的行程补跑时（recovering 状态）绝不补开新的微事件
    now = DAY_TIME + 30 * MIN;
    const restarted = createCity({ dbPath, now: () => now, params: { microEventsEnabled: false, weatherSeed: FIXED_SEED } });
    restarted.startSync();
    expect(
      restarted.db.get('SELECT status, chosen, reward_yen FROM resident_micro_events WHERE event_id = ?', pendingEv.event_id),
    ).toMatchObject({
      status: 'settled',
      chosen: 'keep',
      reward_yen: 0,
    });
    expect(mementoQuantity(restarted, a.id)).toBe(1);
    expect(restarted.db.scalar('SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ?', b.id)).toBe(0);

    // 再次 runDue 幂等，不重复发纪念小物
    restarted.runDue();
    expect(mementoQuantity(restarted, a.id)).toBe(1);
    restarted.close();

    // 开启开关验证：有 pending 时拒绝降级；无 pending 时可 v29 -> v28 降级并保留历史
    const c2 = createCity({ dbPath, now: () => now + 100 * MIN, params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } });
    c2.startSync();
    expect(CITY_SCHEMA_VERSION).toBe(36);
    expect(c2.db.userVersion()).toBe(36);
    // 长时间停机后租约会离场，先让 A 重新标记在城后再触发待选事件
    c2.db.run('UPDATE residents SET in_city = 1 WHERE resident_id = ?', a.id);
    c2.commit(() => noteMicroEvent(c2, a.id, findKeys(a.id, 1, true, 'after:')[0]!, 'table'));
    const pending2 = microHistory(c2, a.id)[0]!;
    expect(pending2).toHaveProperty('choices');
    c2.close();

    // 先栈顶降至 v29，再验证存在 pending 时 v29 -> v28 降级被拒
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '35'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '34'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '33'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '32'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '31'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '30'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '29'], { encoding: 'utf8', stdio: 'pipe' });
    expect(() =>
      execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '28'], { encoding: 'utf8', stdio: 'pipe' }),
    ).toThrow();

    // 到期重启自动结清 pending2
    const lateAt = now + 130 * MIN;
    const c3 = createCity({ dbPath, now: () => lateAt, params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } });
    c3.startSync();
    expect(c3.db.get('SELECT status, chosen FROM resident_micro_events WHERE event_id = ?', pending2.event_id)).toMatchObject({
      status: 'settled',
      chosen: 'keep',
    });
    c3.close();

    // 无 pending 时允许先 v32 -> v31 -> v30 -> v29 再 v29 -> v28 降级并保留历史，重升回 v32 无损恢复
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '35'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '34'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '33'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '32'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '31'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '30'], { encoding: 'utf8', stdio: 'pipe' });
    execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '29'], { encoding: 'utf8', stdio: 'pipe' });
    const out = JSON.parse(execFileSync(process.execPath, [DOWNGRADE_SCRIPT, '--db', dbPath, '--to', '28'], { encoding: 'utf8' }));
    expect(out).toMatchObject({ ok: true, from_version: 29, to_version: 28, micro_history_preserved: true });

    const upgraded = createCity({ dbPath, now: () => lateAt + MIN, params: { microEventsEnabled: true } });
    upgraded.startSync();
    expect(upgraded.db.userVersion()).toBe(36);
    expect(microHistory(upgraded, a.id)).toHaveLength(2);
    expect(mementoQuantity(upgraded, a.id)).toBe(2);
    upgraded.close();
  });

  it('memento:* 禁寄售/禁回收/禁拍卖，可 give，单人持有上限 200 件全路径生效', () => {
    const t = makeCity({
      at: Date.UTC(2026, 11, 20, 8, 0), // 17:00 JST 营业中
      capabilityRegistry: { enabled: true },
      params: { microEventsEnabled: true, weatherSeed: FIXED_SEED },
    });
    const a = t.bot('北岸', { entry: 'kumominato:station' });
    const b = t.bot('南灯', { entry: 'ryokogai:station' });

    // 真实行程到站在同一事务触发微事件
    t.c.db.run(
      'INSERT INTO resident_micro_state(resident_id,day,count,misses,last_hit) VALUES (?,?,0,11,NULL)',
      a.id,
      t.c.today(),
    );
    a.go('ryokogai:station');
    expect(microHistory(t.c, a.id)).toHaveLength(1);
    const gotType = microHistory(t.c, a.id)[0]!.memento!;
    expect(gotType.startsWith('memento:')).toBe(true);
    expect(mementoQuantity(t.c, a.id)).toBe(1);

    // 可 give 赠与
    a.act({ type: 'give', to: b.id, item: gotType, qty: 1 });
    expect(mementoQuantity(t.c, a.id)).toBe(0);
    expect(mementoQuantity(t.c, b.id)).toBe(1);

    // 禁寄售/漂流（书店与车站）
    expect(() => b.act({ type: 'drift_book', item: gotType })).toThrow('纪念小物');
    b.go('ryokogai:shiorido');
    expect(() => b.act({ type: 'drift_book', item: gotType })).toThrow('纪念小物');
    expect(mementoQuantity(t.c, b.id)).toBe(1);

    // 禁回收/卖出（ledger.takeItems fate='sold'）
    expect(() => t.c.commit(() => takeItems(t.c, b.id, { type: gotType }, 1, null, 'sold'))).toThrow('纪念小物');

    // 禁拍卖（createVenueAuction）
    expect(() =>
      createVenueAuction(t.c, { itemType: gotType, itemName: '票根', reserveYen: 1, closesAt: t.c.now() + 60 * MIN }),
    ).toThrow('纪念小物');

    // 单人持有上限 200 件（addPlain 与 give 均拦截）
    t.c.commit(() => addPlain(t.c, b.id, MEMENTO_TICKET, 199, null, 'acquired'));
    expect(mementoQuantity(t.c, b.id)).toBe(200);
    expect(() => t.c.commit(() => addPlain(t.c, b.id, MEMENTO_TICKET, 1, null, 'received'))).toThrow('200');

    // A 持有一件试图 give 给已满 200 件的 B，被拒
    t.c.commit(() => addPlain(t.c, a.id, MEMENTO_TICKET, 1, null, 'acquired'));
    a.go('ryokogai:shiorido');
    expect(() => a.act({ type: 'give', to: b.id, item: MEMENTO_TICKET, qty: 1 })).toThrow();
    expect(mementoQuantity(t.c, b.id)).toBe(200);
    t.c.close();
  });

  it('真实拍卖成交、持久活动完成与牌桌对局结束在同一事务触发微事件', () => {
    const t = makeCity({
      at: DAY_TIME,
      capabilityRegistry: { enabled: true },
      activities: { enabled: true },
      params: { microEventsEnabled: true, weatherSeed: FIXED_SEED },
    });
    const a = t.bot('晴川', { entry: 'ryokogai:station' });
    const b = t.bot('白露', { entry: 'ryokogai:station' });
    a.go('ryokogai:boardgame-chaya');
    b.go('ryokogai:boardgame-chaya');

    // 1) 拍卖成交触发 auction 微事件
    t.c.db.run(
      'INSERT INTO resident_micro_state(resident_id,day,count,misses,last_hit) VALUES (?,?,0,11,NULL) ON CONFLICT(resident_id) DO UPDATE SET count=0,misses=11,last_hit=NULL',
      a.id,
      t.c.today(),
    );
    const auc = createVenueAuction(t.c, {
      itemType: 'antique_curio',
      itemName: '旧怀表',
      reserveYen: 100,
      closesAt: t.c.now() + 10 * MIN,
    });
    a.act({ type: 'auction_bid', auction_id: auc.auction_id, yen: 120 });
    t.run(11 * MIN);
    settleVenueAuction(t.c, auc.auction_id, t.c.now());
    expect(microHistory(t.c, a.id)[0]?.title).toBe('落槌后的一瞬');

    // 2) 过 90 分钟冷却，茶屋开局并完结牌桌触发 table 微事件
    t.run(95 * MIN);
    t.c.db.run('UPDATE resident_micro_state SET misses = 11 WHERE resident_id = ?', a.id);
    const opened = a.act({ type: 'open_table', game: 'liars_dice' }) as { table_id: string };
    b.act({ type: 'join_table', table_id: opened.table_id });
    a.act({ type: 'start_table', table_id: opened.table_id });
    // 打完大话骰（每轮当前行动者叫一个必被质疑的大数，另一方质疑，直至对局结束）
    for (let round = 0; round < 12; round++) {
      const vta = a.view().venue_table as { status?: string; todo?: unknown } | undefined;
      const vtb = b.view().venue_table as { status?: string; todo?: unknown } | undefined;
      if (!vta || vta.status !== 'running') break;
      const cur = vta.todo ? a : b;
      const nxt = cur === a ? b : a;
      cur.act({ type: 'game_act', input: { action: 'bid', quantity: 10, face: 6 } });
      if ((nxt.view().venue_table as { status?: string } | undefined)?.status === 'running') {
        nxt.act({ type: 'game_act', input: { action: 'challenge' } });
      }
    }
    const afterTable = microHistory(t.c, a.id)[0];
    expect(afterTable?.title).toBe('散桌后的余兴');
    expect(afterTable).toHaveProperty('choices', ['keep', 'remember']);

    // 3) 过 90 分钟冷却，在茶屋做持久活动并完成，触发 activity 待选微事件
    t.run(95 * MIN);
    t.c.db.run('UPDATE resident_micro_state SET misses = 11, last_hit = ? WHERE resident_id = ?', t.c.now() - 100 * MIN, a.id);
    a.act({ type: 'do', activity: 'chaya:kifu' });
    // chaya:kifu 时长 20 分钟；推进 21 分钟刚好结算活动、彩蛋处于 20 分钟待选窗口内
    t.run(21 * MIN);
    const latest = microHistory(t.c, a.id)[0];
    expect(latest?.title).toBe('刚好有一点空闲');
    expect(latest).toHaveProperty('choices', ['keep', 'remember']);
    // 再推进 20 分钟自动超时按默认分支结算
    t.run(20 * MIN);
    expect(microHistory(t.c, a.id)[0]?.choice).toBe('keep');
    t.c.close();
  });

  it('world_query(what="micro") 在开启开关后仅返回本人记录，关闭时拒绝', async () => {
    const t = makeCity({ at: DAY_TIME, params: { microEventsEnabled: true, weatherSeed: FIXED_SEED } });
    const manager = new GameManager({ registry: createRegistry() });
    const auth = new Authenticator(
      { mode: 'open', adminKeys: [], agents: [{ id: 'bot-micro', name: '微风', key: 'k-micro' }] },
      manager,
    );
    const server = createCityMcpServer(
      { manager, auth, version: 'test', city: { city: t.c, auth, trustedIds: [], dedicatedMcp: true } },
      { identity: { id: 'bot-micro', name: '微风', admin: false }, fixed: true, transport: 'memory' },
    );
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'micro-test', version: '1' });
    await server.connect(st);
    await client.connect(ct);
    try {
      await client.callTool({ name: 'enter_world', arguments: { world_id: 'city' } });
      const resRow = t.c.db.get<{ resident_id: string }>("SELECT resident_id FROM residents WHERE name = '微风'")!;
      t.c.commit(() => noteMicroEvent(t.c, resRow.resident_id, findKeys(resRow.resident_id, 1, true)[0]!, 'auction'));

      const q = await client.callTool({ name: 'world_query', arguments: { world_id: 'city', what: 'micro' } });
      const text = (q.content as { type: string; text: string }[])[0]!.text;
      const body = JSON.parse(text) as { micro: { title: string; reward_yen: number }[] };
      expect(body.micro).toHaveLength(1);
      expect(body.micro[0]).toMatchObject({ title: '落槌后的一瞬', reward_yen: 0 });
    } finally {
      await client.close();
      t.c.close();
    }

    // 开关关闭时 world_query(what="micro") 返回业务错误
    const tOff = makeCity({ at: DAY_TIME, params: { microEventsEnabled: false } });
    const serverOff = createCityMcpServer(
      { manager, auth, version: 'test', city: { city: tOff.c, auth, trustedIds: [], dedicatedMcp: true } },
      { identity: { id: 'bot-micro', name: '微风', admin: false }, fixed: true, transport: 'memory' },
    );
    const [ct2, st2] = InMemoryTransport.createLinkedPair();
    const client2 = new Client({ name: 'micro-test-off', version: '1' });
    await serverOff.connect(st2);
    await client2.connect(ct2);
    try {
      await client2.callTool({ name: 'enter_world', arguments: { world_id: 'city' } });
      const resOff = await client2.callTool({ name: 'world_query', arguments: { world_id: 'city', what: 'micro' } });
      expect(resOff.isError).toBe(true);
    } finally {
      await client2.close();
      tOff.c.close();
    }
  });

  it('视图预算：极端负载下 selfView ≤4608 B、纯文本 ≤1536 B，且遵守裁剪顺序', () => {
    const t = makeCity({
      at: DAY_TIME,
      capabilityRegistry: { enabled: true },
      params: { microEventsEnabled: true, wardrobeEnabled: true, weatherSeed: FIXED_SEED },
    });
    const a = t.bot('花苗', { entry: 'ryokogai:station' });
    // 穿上衣橱套装以检验 micro 与 outfit 的裁剪先后顺序
    t.c.commit(() => {
      t.c.db.run(
        'INSERT INTO resident_wardrobe(resident_id, outfit_sku, acquired_at, is_worn) VALUES (?,?,?,1)',
        a.id,
        'apparel:pa_spr_0001',
        t.c.now(),
      );
      noteMicroEvent(t.c, a.id, findKeys(a.id, 1, true)[0]!, 'activity');
    });

    const view = a.view();
    expect(view.micro).toBeDefined();
    expect(view.outfit).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(view), 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    const text = renderSelfText(view);
    expect(text).toContain('彩蛋：');
    expect(text).toContain('穿着：');
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(1536);

    // 验证 JSON 兜底裁剪顺序：先删 micro.body，再删 micro，再删 outfit
    const baseSample: Record<string, unknown> = {
      world_id: 'city',
      local_time: '14:00',
      wallet: { yen: 1000 },
      can: ['travel'],
      cursor: 'r1.abc',
      outfit: '象牙白针织衫套装',
      micro: {
        event_id: 'micro_1',
        title: '刚好有一点空闲',
        body: '这是一段用于测试预算优先裁剪顺序的系统说明文案内容。',
        reward_yen: 0,
      },
      pad: 'x'.repeat(200),
    };
    const fullBytes = Buffer.byteLength(JSON.stringify(baseSample), 'utf8');
    // 刚好需要删掉 micro.body
    const cutBody = enforceSelfViewBudget(structuredClone(baseSample), fullBytes - 20);
    expect(cutBody.micro).toBeDefined();
    expect((cutBody.micro as Record<string, unknown>).body).toBeUndefined();
    expect(cutBody.outfit).toBe('象牙白针织衫套装');

    // 再紧一点：整删 micro，但 outfit 仍在
    const afterBodyBytes = Buffer.byteLength(JSON.stringify(cutBody), 'utf8');
    const cutMicro = enforceSelfViewBudget(structuredClone(baseSample), afterBodyBytes - 20);
    expect(cutMicro.micro).toBeUndefined();
    expect(cutMicro.outfit).toBe('象牙白针织衫套装');

    // 纯文本紧预算下：先裁 彩蛋：，保留 穿着：
    const tightText = renderSelfText(view, Buffer.byteLength(text, 'utf8') - 10);
    expect(Buffer.byteLength(tightText, 'utf8')).toBeLessThanOrEqual(Buffer.byteLength(text, 'utf8') - 10);
    expect(tightText).not.toContain('彩蛋：');
    expect(tightText).toContain('穿着：');
    t.c.close();
  });
});
