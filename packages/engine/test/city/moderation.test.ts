import { expect, it, vi } from 'vitest';
import { moderateResident, moderateContent } from '../../src/city/moderation.js';
import { cityHeartbeat, touchPresence } from '../../src/city/residents.js';
import { cityDirectory } from '../../src/city/views.js';
import { KISSA, MIN, makeCity } from './helpers.js';
import { addPlain } from '../../src/city/ledger.js';

it('禁言只拦写作，到期放行；暂停、封禁拦全部动作，只有封禁撤 issued key', () => {
  const t = makeCity();
  const b = t.bot('旅客', { id: 'test-issued' });
  const revoke = vi.fn();
  const change = (op: string, until?: number) => moderateResident(t.c, b.id, op, until, revoke);
  change('mute', t.clock.t + 1000);
  for (const action of [{ type: 'say' }, { type: 'leave_trace' }, { type: 'leave_note' }, { type: 'update_profile', bio: '新' }, { type: 'read_item', title: '书' }, { type: 'drift_book', note: '字' }]) {
    expect(() => b.act(action)).toThrow(/禁言/);
  }
  addPlain(t.c, b.id, 'paperback', 1, null, 'acquired');
  expect(b.act({ type: 'read_item', item: 'paperback' }).status).toBe('completed');
  t.clock.t += 1000;
  expect(b.act({ type: 'say', text: '你好' }).status).toBe('completed');
  for (const op of ['suspend', 'ban']) {
    change(op);
    expect(() => b.act({ type: 'travel' })).toThrow(/暂停|封禁/);
    expect(() => change('unmute')).toThrow();
    change('restore');
  }
  expect(revoke.mock.calls).toEqual([['test-issued']]);
  t.c.close();
});

it('简介下架后名录即时隐藏，可恢复且保留两次操作的审计', () => {
  const t = makeCity();
  const b = t.bot('旅客');
  b.act({ type: 'update_profile', bio: '测试简介' });
  moderateContent(t.c, 'bio', b.id, 'hide');
  expect(JSON.stringify(cityDirectory(t.c))).not.toContain('测试简介');
  moderateContent(t.c, 'bio', b.id, 'restore');
  expect(JSON.stringify(cityDirectory(t.c))).toContain('测试简介');
  expect(t.c.db.scalar('SELECT COUNT(*) FROM content_moderation')).toBe(2);
  t.c.close();
});

it('室友暂停时桥接代行也被拦截，恢复后在原访问中继续行动', () => {
  const t = makeCity();
  const k = t.kernel('nia');
  k.depart({ yen: 1000, to: KISSA });
  t.run(40 * MIN);
  const revoke = vi.fn();
  const id = t.residentOf('nia');
  moderateResident(t.c, id, 'suspend', null, revoke);
  expect(() => k.act({ type: 'say', text: '你好' })).toThrow(/暂停/);
  moderateResident(t.c, id, 'restore', null, revoke);
  expect(k.act({ type: 'say', text: '你好' }).payload.status).toBe('completed');
  expect(revoke).not.toHaveBeenCalled();
  moderateResident(t.c, id, 'ban', null, revoke);
  expect(revoke.mock.calls.flat()).toEqual(t.c.house.find(m => m.actorId === 'nia')!.qqIds);
  t.c.close();
});

it('下架留言簿和漂流本字段后读不到原文，恢复保留书的其他元数据', () => {
  const t = makeCity({ params: { tracesEnabled: true } });
  const b = t.bot('测试读者', { entry: 'ryokogai:station' });
  b.go(KISSA);
  const cursor = t.c.publicCursor();
  const trace = b.act({ type: 'leave_trace', text: '下午在这里读完了一本书' }).trace;
  moderateContent(t.c, 'trace', trace.trace_id, 'hide');
  expect(t.c.readPublicEvents(cursor).events.some(e => e.data.trace_id === trace.trace_id)).toBe(false);
  expect(b.view().here.traces).not.toContainEqual(expect.objectContaining({ trace_id: trace.trace_id }));
  moderateContent(t.c, 'trace', trace.trace_id, 'restore');
  expect(t.c.readPublicEvents(cursor).events.some(e => e.data.trace_id === trace.trace_id)).toBe(true);
  expect(b.view().here.traces).toContainEqual(expect.objectContaining({ body: trace.body }));
  addPlain(t.c, b.id, 'paperback', 1, null, 'acquired');
  const book = b.act({ type: 'read_item', item: 'paperback', note: '最后一页', title: '蓝色封面' }).item.item_id;
  const inspect = () => JSON.stringify(b.act({ type: 'inspect_item', item_id: book }));
  for (const [kind, value] of [['flyleaf', '最后一页'], ['book_title', '蓝色封面']] as const) {
    moderateContent(t.c, kind, book, 'hide');
    expect(inspect()).not.toContain(value);
    moderateContent(t.c, kind, book, 'restore');
    expect(inspect()).toContain(value);
  }
  t.c.close();
});

it('住户视图与门前查看遵守便签和门牌留言的下架状态', () => {
  const t = makeCity({ capabilityRegistry: { enabled: true }, housing: { enabled: true } });
  const owner = t.bot('测试住户', { entry: 'ryokogai:station' });
  const visitor = t.bot('测试访客', { entry: 'ryokogai:station' });
  owner.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
  const trip = owner.act({ type: 'go_home' }).trip;
  t.run(trip.ends_at_ms - t.clock.t + 1000);
  owner.act({ type: 'set_doorplate', note: '窗边有花' });
  visitor.go('ryokogai:south-alley');
  const note = visitor.act({ type: 'leave_note', home: '201', text: '来看窗边的花' }).note;
  moderateContent(t.c, 'door_note', note.note_id, 'hide');
  expect(JSON.stringify(owner.view())).not.toContain('来看窗边的花');
  moderateContent(t.c, 'doorplate', owner.id, 'hide');
  expect(visitor.act({ type: 'look', home: '201' }).doorplate_note).toBe('');
  moderateContent(t.c, 'door_note', note.note_id, 'restore');
  moderateContent(t.c, 'doorplate', owner.id, 'restore');
  expect(JSON.stringify(owner.view())).toContain('来看窗边的花');
  expect(visitor.act({ type: 'look', home: '201' }).doorplate_note).toBe('窗边有花');
  t.c.close();
});

it('暂停阻止续租，但保留系统到期离场', () => {
  const t = makeCity();
  const b = t.bot('暂停旅人', { stay: false });
  moderateResident(t.c, b.id, 'suspend', null);
  const until = t.c.mustResident(b.id).present_until;
  t.clock.t += Math.floor(t.c.params.presenceLeaseMs / 2);
  expect(() => cityHeartbeat(t.c, b.id)).toThrow(/暂停/);
  touchPresence(t.c, b.id);
  expect(t.c.mustResident(b.id).present_until).toBe(until);
  t.run(until - t.clock.t + 1);
  expect(t.c.mustResident(b.id).in_city).toBe(0);
  t.c.close();
});
