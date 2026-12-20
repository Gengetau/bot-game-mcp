import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { moderateResident, moderateContent } from '../../src/city/moderation.js';
import { cityHeartbeat, touchPresence } from '../../src/city/residents.js';
import { ownerFullView } from '../../src/city/owner-page.js';
import { cityDirectory } from '../../src/city/views.js';
import { KISSA, MIN, makeCity } from './helpers.js';
import { addPlain } from '../../src/city/ledger.js';

it('禁言只拦写作，到期放行；暂停、封禁拦全部动作，只有封禁撤 issued key', () => {
  const t = makeCity();
  const b = t.bot('旅客', { id: 'test-issued' });
  const revoke = vi.fn();
  const change = (op: string, until?: number) => moderateResident(t.c, b.id, op, until, revoke);
  change('mute', t.clock.t + 1000);
  for (const action of [{ type: 'say' }, { type: 'leave_trace' }, { type: 'leave_note' }, { type: 'chronicle_note' }, { type: 'update_profile', bio: '新' }, { type: 'read_item', title: '书' }, { type: 'drift_book', note: '字' }]) {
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
  const profile = () => b.act({ type: 'update_profile', bio: '测试简介' }, 'retry-profile');
  profile();
  moderateContent(t.c, 'bio', b.id, 'hide');
  expect(JSON.stringify(cityDirectory(t.c))).not.toContain('测试简介');
  expect(JSON.stringify(profile())).not.toContain('测试简介');
  moderateContent(t.c, 'bio', b.id, 'restore');
  expect(JSON.stringify(cityDirectory(t.c))).toContain('测试简介');
  expect(profile().profile.bio).toBe('测试简介');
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
  const look = () => visitor.act({ type: 'look', home: '201' }, 'retry-door-look');
  expect(look().doorplate_note).toBe('窗边有花');
  const leaveNote = () => visitor.act({ type: 'leave_note', home: '201', text: '来看窗边的花' }, 'retry-door-note');
  const note = leaveNote().note;
  moderateContent(t.c, 'door_note', note.note_id, 'hide');
  expect(JSON.stringify(owner.view())).not.toContain('来看窗边的花');
  expect(JSON.stringify(leaveNote())).not.toContain('来看窗边的花');
  moderateContent(t.c, 'doorplate', owner.id, 'hide');
  expect(look().doorplate_note).toBe('');
  expect(look()).not.toHaveProperty('_content_refs');
  expect(visitor.act({ type: 'look', home: '201' }).doorplate_note).toBe('');
  moderateContent(t.c, 'door_note', note.note_id, 'restore');
  moderateContent(t.c, 'doorplate', owner.id, 'restore');
  expect(JSON.stringify(owner.view())).toContain('来看窗边的花');
  expect(look().doorplate_note).toBe('窗边有花');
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

it('暂停后仍能核对原购买回执，同号换动作仍冲突', () => {
  const t = makeCity();
  const k = t.kernel('nia');
  k.depart({ yen: 1000, to: KISSA });
  t.run(40 * MIN);
  const buy = { type: 'buy', sku: 'coffee' };
  const req = 'retry-purchase';
  const original = k.act(buy, req);
  addPlain(t.c, t.residentOf('nia'), 'paperback', 1, null, 'acquired');
  const read = { type: 'read_item', item: 'paperback', title: '小路边的书架' };
  const item = k.act(read, 'retry-house-book').payload.item as { item_id: string };
  moderateContent(t.c, 'book_title', item.item_id, 'hide');
  moderateResident(t.c, t.residentOf('nia'), 'suspend', null);
  expect(JSON.stringify(k.act(read, 'retry-house-book'))).not.toContain(read.title);
  expect(k.act(buy, req)).toEqual({ ...original, replayed: true });
  expect(() => k.act({ type: 'say' }, req)).toThrow(/不同/);
  t.c.close();
});

it('读者重放查看也遵守书名与扉页的下架及恢复', () => {
  const t = makeCity();
  const writer = t.bot('书主', { entry: 'ryokogai:station' });
  const reader = t.bot('读者', { entry: 'ryokogai:station' });
  addPlain(t.c, writer.id, 'paperback', 1, null, 'acquired');
  const id = writer.act({ type: 'read_item', item: 'paperback', note: '末页短笺', title: '夏日封面' }).item.item_id;
  writer.act({ type: 'drift_book', item_id: id });
  const inspect = () => reader.act({ type: 'inspect_item', item_id: id }, 'retry-inspect');
  const original = inspect();
  moderateResident(t.c, reader.id, 'suspend', null);
  for (const [kind, value] of [['flyleaf', '末页短笺'], ['book_title', '夏日封面']]) {
    moderateContent(t.c, kind, id, 'hide');
    expect(JSON.stringify(inspect())).not.toContain(value);
    moderateContent(t.c, kind, id, 'restore');
    expect(inspect()).toMatchObject(original);
  }
  t.c.close();
});

it('留痕下架同步到主人页动作摘要，恢复后重新展示并保留发布时间', () => {
  const t = makeCity({ ownerPage: { enabled: true }, params: { tracesEnabled: true, eventRetentionMs: 60 * MIN } });
  const b = t.bot('旅人');
  b.go(KISSA);
  const body = '夏天在这里读完了一本书';
  const action = { type: 'leave_trace', text: body };
  const trace = b.act(action, 'retry-trace').trace;
  moderateContent(t.c, 'trace', trace.trace_id, 'hide');
  const recent = () => JSON.stringify(ownerFullView(t.c, {
    kind: 'session', tokenHash: 'sample', keyFingerprint: 'sample', identity: { id: 'sample', name: b.name },
    principal: null, resident: t.c.mustResident(b.id),
  }).recent_actions);
  expect(recent()).not.toContain(body);
  expect(JSON.stringify(b.act(action, 'retry-trace'))).not.toContain(body);
  moderateContent(t.c, 'trace', trace.trace_id, 'restore');
  expect(recent()).toContain(body);
  moderateContent(t.c, 'trace', trace.trace_id, 'hide');
  t.run(60 * MIN + 1);
  moderateContent(t.c, 'trace', trace.trace_id, 'restore');
  expect(b.view().here.traces).toContainEqual(expect.objectContaining({ body, created_at_ms: trace.created_at_ms }));
  t.c.close();
});

it.each([true, false])('动作列表遵守处置，能力注册表开关 %s', enabled => {
  const t = makeCity({ capabilityRegistry: { enabled } });
  const b = t.bot('旅人');
  moderateResident(t.c, b.id, 'mute', null);
  expect(b.view().can).not.toContain('say');
  moderateResident(t.c, b.id, 'suspend', null);
  expect(b.view().can).toEqual([]);
  expect(b.view().options ?? []).toEqual([]);
  t.c.close();
});

it.each([true, false])('赠礼重放按收礼人的简介下架和恢复，能力注册表开关 %s', enabled => {
  const t = makeCity({ capabilityRegistry: { enabled } });
  const sender = t.bot('赠书人');
  const recipient = t.bot('收书人');
  recipient.act({ type: 'update_profile', bio: '常在这里读书' });
  addPlain(t.c, sender.id, 'notebook', 1, null, 'acquired');
  const give = () => sender.act({ type: 'give', item: 'notebook', to: recipient.id }, 'retry-gift-bio');
  const original = give();
  expect(original.to.bio).toBe('常在这里读书');
  moderateContent(t.c, 'bio', recipient.id, 'hide');
  expect(give().to.id).toBe(recipient.id);
  expect(give().to).not.toHaveProperty('bio');
  moderateContent(t.c, 'bio', recipient.id, 'restore');
  expect(give().to).toEqual(original.to);
  t.c.close();
});

it('同一本书改名后，完整和缩略书名的回执按各自版本下架与恢复', () => {
  const t = makeCity();
  const reader = t.bot('读者');
  addPlain(t.c, reader.id, 'paperback', 1, null, 'acquired');
  const prefix = '这是一段用来区分两个相似长书名的前言';
  const first = () => reader.act({ type: 'read_item', item: 'paperback', title: prefix + '甲' }, 'first-title');
  const id = first().item.item_id;
  const inspect = (req: string) => reader.act({ type: 'inspect_item', item_id: id }, req).item.meta;
  const page = (req: string) => reader.act({ type: 'inspect_item', scope: 'held' }, req).items[0].meta;
  expect(inspect('first-inspect').title).toBe(prefix + '甲');
  const short = page('first-page').title;
  expect(short).toMatch(/…$/);
  moderateContent(t.c, 'book_title', id, 'hide');
  const second = () => reader.act({ type: 'read_item', item_id: id, title: prefix + '乙' }, 'second-title');
  second();
  expect(inspect('second-inspect').title).toBe(prefix + '乙');
  expect(page('second-page').title).toBe(short);
  expect(second().item.title).toBe(prefix + '乙');
  expect(page('second-page').title).toBe(short);
  moderateContent(t.c, 'book_title', id, 'hide');
  expect(second().item).not.toHaveProperty('title');
  moderateContent(t.c, 'book_title', id, 'restore');
  expect(first().item).not.toHaveProperty('title');
  expect(inspect('first-inspect')).not.toHaveProperty('title');
  expect(page('first-page')).not.toHaveProperty('title');
  expect(inspect('second-inspect').title).toBe(prefix + '乙');
  expect(page('second-page').title).toBe(short);
  // 升级前的列表回执只有缩略名，另一个同前缀书名恢复时也不能带回被下架的旧书名。
  t.c.db.run("UPDATE request_receipts SET response = json_remove(response, '$._content_refs') WHERE resident_id = ? AND request_id = ?", reader.id, 'first-page');
  expect(page('first-page')).not.toHaveProperty('title');
  t.c.close();
});

it('v20 回退门禁拒绝仍生效的处置，正常回退和重升保留审计', () => {
  const dir = mkdtempSync(join(tmpdir(), 'city-moderation-rollback-'));
  const file = join(dir, 'city.db');
  const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
  const downgrade = (to: string, ...args: string[]) =>
    execFileSync(process.execPath, [script, '--db', file, '--to', to, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const t = makeCity({ dbPath: file });
    const bot = t.bot('处置回退验收');
    moderateResident(t.c, bot.id, 'suspend', null);
    expect(() => downgrade('18', '--dry-run')).toThrow(/栈顶门禁/);
    expect(JSON.parse(downgrade('35'))).toMatchObject({ from_version: 36, to_version: 35 });
    expect(JSON.parse(downgrade('34'))).toMatchObject({ from_version: 35, to_version: 34 });
    expect(JSON.parse(downgrade('33'))).toMatchObject({ from_version: 34, to_version: 33 });
    expect(JSON.parse(downgrade('32'))).toMatchObject({ from_version: 33, to_version: 32 });
    expect(JSON.parse(downgrade('31'))).toMatchObject({ from_version: 32, to_version: 31 });
    expect(JSON.parse(downgrade('30'))).toMatchObject({ from_version: 31, to_version: 30, inbox_history_preserved: true });
    expect(JSON.parse(downgrade('29'))).toMatchObject({ from_version: 30, to_version: 29, ugc_history_preserved: true });
    expect(JSON.parse(downgrade('28'))).toMatchObject({ from_version: 29, to_version: 28, micro_history_preserved: true });
    expect(JSON.parse(downgrade('27'))).toMatchObject({ from_version: 28, to_version: 27, region_history_preserved: true });
    expect(JSON.parse(downgrade('26'))).toMatchObject({ from_version: 27, to_version: 26, treats_history_preserved: true });
    expect(JSON.parse(downgrade('25'))).toMatchObject({ from_version: 26, to_version: 25, finance_b2b_history_preserved: true });
    expect(JSON.parse(downgrade('24'))).toMatchObject({ from_version: 25, to_version: 24, enforcement_audit_preserved: true });
    expect(JSON.parse(downgrade('23'))).toMatchObject({ from_version: 24, to_version: 23, civic_history_preserved: true });
    expect(JSON.parse(downgrade('22'))).toMatchObject({ from_version: 23, to_version: 22, funding_tables_preserved: true });
    expect(JSON.parse(downgrade('21'))).toMatchObject({ from_version: 22, to_version: 21, npc_slots_preserved: true });
    expect(JSON.parse(downgrade('20'))).toMatchObject({ from_version: 21, to_version: 20, wardrobe_preserved: true });
    expect(() => downgrade('19', '--dry-run')).toThrow(/仍有居民或内容处置/);
    moderateResident(t.c, bot.id, 'restore', null);
    const count = t.c.db.scalar('SELECT COUNT(*) FROM content_moderation');
    t.c.close();
    expect(JSON.parse(downgrade('19'))).toMatchObject({ from_version: 20, to_version: 19, moderation_audit_preserved: true });
    const re = makeCity({ dbPath: file, seed: 'moderation-reupgrade' });
    expect(re.c.db.scalar('SELECT COUNT(*) FROM content_moderation')).toBe(count);
    expect(re.c.mustResident(bot.id).status).toBe('active');
    re.c.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
