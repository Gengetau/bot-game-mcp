import { describe, expect, it } from 'vitest';
import { SELF_VIEW_MAX_BYTES, BOARDGAME_CHAYA_ID, ledgerImbalance, renderSelfText } from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';

describe('茶屋规则陪练 EFL-B3', () => {
  for (const registry of [false, true]) {
    for (const game of ['liars_dice', 'color_chain']) {
      it(`等满两分钟才补一位，能出手且不是居民（${game}，注册表=${registry}）`, () => {
        const t = makeCity({ capabilityRegistry: { enabled: registry }, venue: { automaton: true } });
        const a = t.bot('春灯', { entry: 'ryokogai:station', stay: true });
        a.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
        t.run(10 * MIN);
        const { table_id } = a.act({ type: 'open_table', game, options: { random_seats: false } });
        t.run(2 * MIN - 1);
        expect((a.view().venue_table as any).automaton).toBeUndefined();
        t.run(1);
        const waiting = a.view().venue_table as any;
        expect(waiting.players).toBe(2);
        expect(waiting.automaton).toEqual({ name: '茶屋的木偶', is_automaton: true });
        expect(renderSelfText(a.view())).toContain('规则陪练，不是居民');
        t.run(2 * MIN);
        expect((a.view().venue_table as any).players).toBe(2);
        expect(t.c.db.scalar("SELECT COUNT(*) FROM residents WHERE name = '茶屋的木偶'")).toBe(0);
        a.act({ type: 'start_table', table_id });
        const record = () => JSON.parse(t.c.db.get<{ record_json: string }>(
          'SELECT record_json FROM venue_tables WHERE table_id = ?', String(table_id),
        )!.record_json);
        const rec = record();
        expect(rec.players).toHaveLength(2);
        const practice = rec.players.find((p: { name: string }) => p.name === '茶屋的木偶');
        expect(practice).toBeDefined();
        rejects(() => a.act({ type: 'give', to: practice.id, item: 'cookie' }), 'PRECONDITION_FAILED', 'not_here');
        expect(t.c.presentAt(BOARDGAME_CHAYA_ID).map((r) => r.resident_id)).not.toContain(practice.id);
        expect(rec.phase?.pending?.[String(practice.seat)]?.done ?? true).toBe(true);
        if (game === 'liars_dice') {
          const todo: string[] = (a.view().venue_table as any).todo.actions;
          a.act({ type: 'game_act', input: todo.includes('challenge') ? { action: 'challenge' } : { action: 'bid', quantity: 2, face: 2 } });
          expect(record().phase?.pending?.[String(practice.seat)]?.done ?? true).toBe(true);
        }
        expect(Buffer.byteLength(JSON.stringify(a.view()))).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
        expect(Buffer.byteLength(renderSelfText(a.view()))).toBeLessThanOrEqual(1536);
      });
    }
  }

  it('虚拟席出现在视图后，仍允许真人在开局前替下；离席后也不会重补', () => {
    const t = makeCity({ venue: { automaton: true } });
    const a = t.bot('春灯', { entry: 'ryokogai:station', stay: true });
    const b = t.bot('小雨', { entry: 'ryokogai:station', stay: true });
    for (const who of [a, b]) who.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
    t.run(10 * MIN);
    const { table_id } = a.act({ type: 'open_table', game: 'color_chain' });
    t.run(2 * MIN);
    expect((a.view().venue_table as any).automaton).toBeDefined();
    b.act({ type: 'join_table', table_id });
    expect((a.view().venue_table as any).players).toBe(2);
    expect((a.view().venue_table as any).automaton).toBeUndefined();
    b.act({ type: 'leave_table', table_id });
    t.run(3 * MIN);
    expect((a.view().venue_table as any).players).toBe(1);
    expect((a.view().venue_table as any).automaton).toBeUndefined();
  });

  it('有人入座再离桌，不补；默认关闭也不补', () => {
    for (const enabled of [false, true]) {
      const t = makeCity({ venue: { automaton: enabled }, capabilityRegistry: { enabled: false } });
      const a = t.bot('春灯', { entry: 'ryokogai:station', stay: true });
      const b = t.bot('小雨', { entry: 'ryokogai:station', stay: true });
      a.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
      b.act({ type: 'travel', to: BOARDGAME_CHAYA_ID });
      t.run(10 * MIN);
      const { table_id } = a.act({ type: 'open_table', game: 'color_chain' });
      if (enabled) {
        b.act({ type: 'join_table', table_id });
        b.act({ type: 'leave_table', table_id });
      }
      t.run(3 * MIN);
      expect((a.view().venue_table as any).players).toBe(1);
      expect((a.view().venue_table as any).automaton).toBeUndefined();
    }
  });
});

describe('温和正向状态 EFL-B3', () => {
  it('开始泡汤不发状态，两次真实完成发灵感，同期首次盖章只发提示、不改账', () => {
    const t = makeCity({ at: Date.UTC(2026, 10, 17, 7), buffs: true, capabilityRegistry: { enabled: true }, activities: { enabled: true } });
    const a = t.bot('春灯', { stay: true });
    t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', 'hiyorizaka:sento', a.id);
    a.act({ type: 'do', activity: 'hiyoriyu:soak' });
    expect(a.view().buffs).toBeUndefined();
    t.run(30 * MIN);
    expect(a.view().buffs).toEqual([{ kind: 'refreshed', until_ms: t.clock.now() + 6 * HOUR }]);
    a.act({ type: 'do', activity: 'hiyoriyu:soak' });
    t.run(30 * MIN);
    expect(a.view().buffs).toEqual([
      { kind: 'refreshed', until_ms: t.clock.now() + 6 * HOUR },
      { kind: 'inspired', until_ms: t.clock.now() + 12 * HOUR },
    ]);
    t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', 'ryokogai:station', a.id);
    const wallet = a.view().wallet;
    expect(a.act({ type: 'stamp_station' }).buff_hint).toBeDefined();
    t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', 'kumominato:station', a.id);
    expect(a.act({ type: 'stamp_station' }).buff_hint).toBeUndefined();
    expect(a.view().wallet).toEqual(wallet);
    expect(ledgerImbalance(t.c)).toBe(0);
    t.run(6 * HOUR);
    expect((a.view().buffs as { kind: string }[]).map((x) => x.kind)).toEqual(['inspired']);
    t.run(6 * HOUR);
    expect(a.view().buffs).toBeUndefined();
  });

  it('手冲咖啡只在成交后触发；六小时到点移除；关旗零状态', () => {
    for (const enabled of [false, true]) {
      const t = makeCity({ buffs: enabled });
      const a = t.bot('春灯', { stay: true });
      t.c.db.run('UPDATE residents SET place_id = ? WHERE resident_id = ?', 'hiyorizaka:cafe', a.id);
      a.act({ type: 'buy', sku: 'coffee' });
      if (enabled) {
        expect(a.view().buffs).toEqual([{ kind: 'refreshed', until_ms: t.clock.now() + 6 * HOUR }]);
        expect(renderSelfText(a.view())).toContain('神清气爽');
      } else expect(a.view().buffs).toBeUndefined();
      t.run(6 * HOUR);
      expect(a.view().buffs).toBeUndefined();
    }
  });
});
