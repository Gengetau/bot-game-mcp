import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deriveNpcState, npcMomentsFor, npcPresenceAt } from '../../src/city/npcs.js';
import { RYOKOGAI_NPC_PACK } from '../../src/city/packs/npcs-ryokogai.js';
import { SELF_VIEW_MAX_BYTES, cityDirectory, publicCityView, selfView } from '../../src/city/views.js';
import { renderSelfText } from '../../src/city/text-view.js';
import { makeCity, MIN, rejects } from './helpers.js';

const noon = Date.parse('2026-12-12T12:00:00+09:00');
const station = 'ryokogai:station';

describe('棱光坊固定台词 NPC', () => {
  it('三轮后收尾，回复只给发起人，不进入公共聊天或账本', () => {
    const t = makeCity({ at: noon, params: { npcEnabled: true } });
    const a = t.bot('去问站务', { entry: station });
    const b = t.bot('候车旅人', { entry: station });
    const before = t.c.db.scalar('SELECT COUNT(*) FROM accounts');
    const act = { type: 'talk_npc', npc_id: 'npc:ryokogai-station-staff', topic: 'weather' };
    const one = a.act(act, 'talk-first');
    expect(one.line).toBeTypeOf('string');
    expect(a.act(act, 'talk-first')).toMatchObject(one);
    expect(a.act(act).closing).toBe(false);
    expect(a.act(act).closing).toBe(true);
    expect(() => a.act(act)).toThrow(/休息/);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM chat_messages')).toBe(0);
    expect(t.c.db.scalar('SELECT COUNT(*) FROM accounts')).toBe(before);
    expect(a.events().filter((event) => event.type === 'npc_dialogue')).toHaveLength(3);
    expect(b.events().filter((event) => event.type === 'npc_dialogue')).toHaveLength(0);
    t.run(30 * MIN);
    expect(a.act(act).closing).toBe(false);
  });

  it('七态由班次、天气、人流和同角色活动槽推导，每位拥有至少 40 句固定台词', () => {
    const npc = RYOKOGAI_NPC_PACK.npcs[0];
    const at = (minute: number, rain = false) => deriveNpcState(npc, noon, { rain, minuteOfDay: minute }, [], 0);
    expect([at(585), at(720), at(842), at(1250), at(1262), at(1262, true), at(1300)])
      .toEqual(['prep','working','break','closing','walking_home','sheltering','off']);
    expect(deriveNpcState(npc, noon, { rain: false, minuteOfDay: 842 }, [], 5)).toBe('working');
    expect(deriveNpcState(npc, noon, { rain: false, minuteOfDay: 842 }, [{ key: 'evt:book-night:opening', npc_role_hints: ['bookseller'] }], 0)).toBe('working');
    expect(deriveNpcState(npc, noon, { rain: false, minuteOfDay: 842 }, [{ key: 'evt:tea:opening', npc_role_hints: ['barista'] }], 0)).toBe('break');
    expect(RYOKOGAI_NPC_PACK.npcs).toHaveLength(4);
    for (const spec of RYOKOGAI_NPC_PACK.npcs) {
      expect(new Set(Object.values(spec.lines).flat()).size).toBeGreaterThanOrEqual(40);
    }
  });

  it('同场与话题白名单、个人日限、白名单记忆与生活日私有素材', () => {
    const t = makeCity({ at: noon, ownerPage: { enabled: true }, params: { npcEnabled: true, capabilityRegistryEnabled: true, npcDailyLimit: 3 } });
    const a = t.bot('会来问路', { entry: station });
    const b = t.bot('另一车站', { entry: 'kumominato:station' });
    const act = { type: 'talk_npc', npc_id: 'npc:ryokogai-station-staff', topic: 'greet' };
    rejects(() => b.act(act), 'PRECONDITION_FAILED', 'npc_not_here');
    rejects(() => a.act({ ...act, text: '自由输入' }), 'BAD_REQUEST', 'npc_bad_input');
    rejects(() => a.act({ ...act, topic: '自拟' }), 'BAD_REQUEST', 'npc_bad_topic');
    expect(a.view().can).toContain('talk_npc');
    expect(npcPresenceAt(t.c, station)).toMatchObject([{ name: '棱光街站务员', state: 'working' }]);
    for (let i = 0; i < 3; i++) a.act(act);
    t.run(30 * MIN);
    rejects(() => a.act(act), 'PRECONDITION_FAILED', 'npc_daily_limit');
    const columns = t.c.db.all<{ name: string; type: string }>('PRAGMA table_info(npc_memory_slots)');
    expect(columns.filter((col) => col.type === 'TEXT').map((col) => col.name)).toEqual(['npc_id','resident_id','fav_item_id','last_topic_tag']);
    expect(() => t.c.db.run("UPDATE npc_memory_slots SET last_topic_tag = 'free-text'")).toThrow();
    expect(cityDirectory(t.c).map((r) => r.id)).not.toContain('npc:ryokogai-station-staff');
    expect(JSON.stringify(publicCityView(t.c))).not.toContain('npc:ryokogai-station-staff');
    expect(t.c.db.scalar("SELECT COUNT(*) FROM residents WHERE resident_id LIKE 'npc:%'")).toBe(0);
    expect(t.c.db.scalar("SELECT COUNT(*) FROM accounts WHERE account_id LIKE 'npc:%'")).toBe(0);
    expect(t.c.db.scalar("SELECT COUNT(*) FROM owner_action_log WHERE action_type = 'talk_npc'")).toBe(0);
    const previous = npcMomentsFor(t.c, a.id, '2026-12-12');
    expect(previous).toHaveLength(3);
    expect(npcMomentsFor(t.c, b.id, '2026-12-12')).toEqual([]);
    t.run(24 * 60 * MIN);
    a.act(act);
    expect(npcMomentsFor(t.c, a.id, '2026-12-12')).toEqual(previous);
    expect(npcMomentsFor(t.c, a.id, '2026-12-13')).toHaveLength(1);
    expect(t.c.db.scalar('SELECT familiarity_tier FROM npc_memory_slots WHERE resident_id = ?', a.id)).toBe(1);
  });

  it('默认关和显式关逐字相同；开时按视图预算裁剪并标注为 NPC', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'npc-off-view-'));
    try {
      const dbPath = join(tmp, 'city.db');
      const off = makeCity({ at: noon, seed: 'npc-view', dbPath });
      const a = off.bot('看站牌', { entry: station });
      const original = a.view();
      expect(original.here.npcs).toBeUndefined();
      rejects(() => a.act({ type: 'talk_npc', npc_id: 'npc:ryokogai-station-staff' }), 'BAD_REQUEST', 'unknown_action');
      off.c.close();
      // 同一库、时刻和居民；签名游标也使用同一个世界密钥。
      const disabled = makeCity({ at: noon, seed: 'npc-view', dbPath, params: { npcEnabled: false } });
      expect(JSON.stringify(selfView(disabled.c, disabled.c.mustResident(a.id)))).toBe(JSON.stringify(original));
      disabled.c.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    const on = makeCity({ at: noon, seed: 'npc-view', params: { npcEnabled: true } });
    const c = on.bot('看站牌', { entry: station });
    const rich = c.view({ maxBytes: 8192 });
    expect(rich.here.npcs[0].role_key).toBe('station_staff');
    const body = renderSelfText(rich);
    expect(body).toContain('NPC：棱光街站务员（店员 NPC）');
    expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(1536);
    expect(Buffer.byteLength(JSON.stringify(c.view()), 'utf8')).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(c.view({ maxBytes: 1600 })), 'utf8')).toBeLessThanOrEqual(1600);
    expect(npcPresenceAt(on.c, station, Date.parse('2026-12-12T03:00:00+09:00'))).toEqual([]);
  });

  it('v22 栈顶回退冻结记忆，重升不重复对话或账户', () => {
    const dir = mkdtempSync(join(tmpdir(), 'npc-downgrade-'));
    try {
      const dbPath = join(dir, 'city.db');
      const cfg = { at: noon, dbPath, params: { npcEnabled: true } };
      const t = makeCity(cfg);
      const a = t.bot('回退验证', { entry: station });
      a.act({ type: 'talk_npc', npc_id: 'npc:ryokogai-station-staff' });
      t.c.close();
      const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
      const back = (to: string) => JSON.parse(execFileSync(process.execPath, [script, '--db', dbPath, '--to', to], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      expect(() => back('20')).toThrow(/栈顶/);
      expect(back('35')).toMatchObject({ from_version: 36, to_version: 35 });
      expect(back('34')).toMatchObject({ from_version: 35, to_version: 34 });
      expect(back('33')).toMatchObject({ from_version: 34, to_version: 33 });
      expect(back('32')).toMatchObject({ from_version: 33, to_version: 32 });
      expect(back('31')).toMatchObject({ from_version: 32, to_version: 31 });
      expect(back('30')).toMatchObject({ from_version: 31, to_version: 30, inbox_history_preserved: true });
      expect(back('29')).toMatchObject({ from_version: 30, to_version: 29, ugc_history_preserved: true });
      expect(back('28')).toMatchObject({ from_version: 29, to_version: 28, micro_history_preserved: true });
      expect(back('27')).toMatchObject({ from_version: 28, to_version: 27, region_history_preserved: true });
      expect(back('26')).toMatchObject({ from_version: 27, to_version: 26, treats_history_preserved: true });
      expect(back('25')).toMatchObject({ from_version: 26, to_version: 25, finance_b2b_history_preserved: true });
      expect(back('24')).toMatchObject({ from_version: 25, to_version: 24, enforcement_audit_preserved: true });
      expect(back('23')).toMatchObject({ from_version: 24, to_version: 23, civic_history_preserved: true });
      expect(back('22')).toMatchObject({ from_version: 23, to_version: 22, funding_tables_preserved: true });
      expect(back('21')).toMatchObject({ from_version: 22, to_version: 21, npc_slots_preserved: true });
      const re = makeCity(cfg);
      expect(re.c.db.scalar('SELECT visit_count FROM npc_memory_slots WHERE resident_id=?', a.id)).toBe(1);
      expect(npcMomentsFor(re.c, a.id, '2026-12-12')).toHaveLength(1);
      re.c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
