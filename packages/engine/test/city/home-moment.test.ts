import { describe, expect, it, onTestFinished } from 'vitest';
import { homeBond } from '../../src/city/home-bond.js';
import { botHomeCommand, resetHomeBinding } from '../../src/city/home-consent.js';
import { readHomeMail, sendHomeMail } from '../../src/city/home-mail.js';
import { homeMoment } from '../../src/city/home-moment.js';
import { cityCommand, claimCityControl } from '../../src/city/index.js';
import { makeCity, MIN, rejects, T0 } from './helpers.js';

function fixture() {
  const t = makeCity({
    housing: { enabled: true }, capabilityRegistry: { enabled: true }, activities: { enabled: true },
    ownerPage: { enabled: true, home: { view: true, mail: true } }, ownerAccounts: { enabled: true },
  });
  const { c } = t;
  onTestFinished(() => c.close());
  const bot = t.bot('青羽', { id: '8101', entry: 'ryokogai:station' });
  bot.act({ type: 'move_in', home: 'ryokogai:home:tomoshibi-201' });
  t.run(bot.act({ type: 'go_home' }).trip.ends_at_ms - t.clock.t);
  c.commit(() => {
    c.db.run(
      `INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at)
       VALUES ('a','owner','owner','unused','test',?,?)`, T0, T0,
    );
    c.db.run("INSERT INTO owner_account_bots(account_id,identity_id,source,bound_at) VALUES ('a','8101','claimed',?)", T0);
  });
  const { control: { epoch } } = claimCityControl(c, bot.id, 'desk');
  const resident = () => c.mustResident(bot.id);
  const bond = homeBond(c, bot.id, 'a', T0);
  const moment = () => homeMoment(c, resident(), bond);
  const command = (op: string, extra: Record<string, unknown> = {}) =>
    c.commit(() => botHomeCommand(c, resident(), 'desk', { op, epoch, ...extra }));
  const mail = (enabled: boolean) => {
    const { revision } = command('preferences') as { revision: string };
    command('preferences', { base_revision: revision, mail_enabled: enabled });
  };
  mail(true);
  const send = (extra: Record<string, unknown> = {}) => c.commit(() => sendHomeMail(c, resident(), bond, {
    kind: 'talk', activity: 'read', scope: 'test', body: '一起读书吧。', request_id: 'invite-01', ...extra,
  }));
  const read = () => readHomeMail(c, resident(), bond).messages;
  const act = (id: string, action: object) => cityCommand(c, bot.id, id, action, { clientId: 'desk' });
  return { t, c, bot, resident, command, moment, mail, send, read, act };
}

const tea = { activity: 'tea', request_id: 'pose-tea' };
const reply = { request_id: 'reply-01', body: '我来啦。', accept_activity: true };

describe('家庭房间里的临时活动', () => {
  it('只接受当面邀请，文字、签收、普通回信都不能替住户选活动', () => {
    const { send, command, moment } = fixture();
    rejects(() => send({ kind: 'note' }), 'BAD_REQUEST', 'bad_home_activity');
    rejects(() => send({ activity: 'travel' }), 'BAD_REQUEST', 'bad_home_activity');
    const { message_id } = send();
    rejects(() => send({ activity: 'tea' }), 'CONFLICT', 'request_conflict');
    expect(moment()).toBeNull();
    rejects(() => command('reply', { ...reply, message_id }), 'BAD_REQUEST', 'bad_home_activity');
    command('respond', { message_id, request_id: 'reply-no', body: '下次再约吧。' });
    const plain = send({ request_id: 'plain-01', activity: undefined, body: 'accept_activity: true' });
    rejects(() => command('respond', { ...reply, message_id: plain.message_id }), 'BAD_REQUEST', 'bad_home_activity');
    command('ack', { message_id: plain.message_id });
    expect(moment()).toBeNull();
  });

  it('接受、回信与切换房间原子提交，回滚不签收，重试不会重新开始', () => {
    const { c, bot, resident, send, command, moment, read } = fixture();
    const before = { events: bot.events(), resident: resident() };
    const args = { ...reply, message_id: send().message_id };
    expect(() => c.commit(() => {
      command('respond', args);
      expect(moment()).toMatchObject({ activity: 'read', room: 'study' });
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(moment()).toBeNull();
    expect(read()).toMatchObject([{ activity: 'read', read_at_ms: null, reply: null }]);
    expect(command('respond', args)).toMatchObject({ activity_accepted: true, replayed: false });
    expect(moment()).toEqual({ activity: 'read', room: 'study', until_ms: c.now() + 5 * MIN });
    expect(read()).toMatchObject([{ reply: { activity_accepted: true } }]);
    expect(JSON.stringify(read())).not.toMatch(/stay|cursor/);
    command('activity', { request_id: 'end-pose', activity: 'idle' });
    expect(command('respond', args)).toMatchObject({ activity_accepted: true, replayed: true });
    expect(moment()).toBeNull();
    expect({ events: bot.events(), resident: resident() }).toEqual(before);
  });

  it('离家再回来不会恢复姿态或激活旧邀请，仍可正常回信', () => {
    const { t, c, act, command, send, moment } = fixture();
    const { message_id } = send();
    command('activity', tea);
    const deadline = moment()!.until_ms;
    const trip = act('outbound', { type: 'travel', to: 'ryokogai:south-alley' }).trip as { ends_at_ms: number };
    expect(moment()).toBeNull();
    rejects(() => command('activity', { ...tea, request_id: 'pose-new' }), 'PRECONDITION_FAILED', 'home_activity_away');
    rejects(() => send({ request_id: 'new-talk' }), 'PRECONDITION_FAILED', 'home_mail_unavailable');
    t.run(trip.ends_at_ms - c.now());
    const back = act('homeward', { type: 'go_home' }).trip as { ends_at_ms: number };
    t.run(back.ends_at_ms - c.now());
    expect(c.now()).toBeLessThan(deadline);
    expect(moment()).toBeNull();
    expect(command('inbox')).toMatchObject({ messages: [{ can_accept: false }] });
    expect(command('respond', { ...reply, message_id })).toMatchObject({ activity_accepted: false });
    expect(moment()).toBeNull();
  });

  it('超时不切换房间，关闭信箱只撤销受邀姿态，保留自主活动的幂等回执', () => {
    const { t, send, moment, command, mail } = fixture();
    const { message_id } = send();
    const prior = command('activity', tea);
    t.run(MIN);
    expect(command('activity', tea)).toEqual({ ...prior, replayed: true });
    rejects(() => command('activity', { ...tea, activity: 'sleep' }), 'CONFLICT', 'request_conflict');
    expect(moment()).toMatchObject({ activity: 'tea', room: 'living' });
    t.run(4 * MIN);
    expect(moment()).toBeNull();
    expect(command('respond', { ...reply, message_id })).toMatchObject({ activity_accepted: false });
    expect(moment()).toBeNull();
    const fresh = send({ request_id: 'invite-02' });
    command('respond', { ...reply, message_id: fresh.message_id, request_id: 'reply-02' });
    expect(moment()?.activity).toBe('read');
    mail(false);
    expect(moment()).toBeNull();
    expect(command('activity', tea)).toEqual({ ...prior, replayed: true });
    expect(moment()).toBeNull();
  });

  it('换绑后清除邀请授权和原姿态，自主活动仍可在新绑定使用', () => {
    const { c, bot, command, moment, resident } = fixture();
    command('activity', tea);
    c.commit(() => resetHomeBinding(c, bot.id));
    expect(moment()).toBeNull();
    rejects(() => command('inbox'), 'FORBIDDEN');
    command('activity', { ...tea, request_id: 'pose-new' });
    const bond = homeBond(c, bot.id, 'a', T0);
    expect(homeMoment(c, resident(), bond)?.activity).toBe('tea');
  });

  it('控制权交接使原姿态失效，新控制端不能激活旧邀请', () => {
    const { c, bot, command, moment, send, resident } = fixture();
    const { message_id } = send();
    command('activity', tea);
    const { control: { epoch } } = claimCityControl(c, bot.id, 'phone');
    expect(moment()).toBeNull();
    rejects(() => command('activity', tea), 'CONTROL_LOST');
    const result = c.commit(() => botHomeCommand(c, resident(), 'phone', { op: 'respond', epoch, ...reply, message_id }));
    expect(result).toMatchObject({ activity_accepted: false });
    expect(moment()).toBeNull();
  });

  it('城市活动优先，住户忙碌时自动回信不会打断它', () => {
    const { command, moment, act, send } = fixture();
    const { message_id } = send();
    command('activity', tea);
    act('rest-action', { type: 'do', activity: 'home:rest' });
    expect(moment()).toBeNull();
    rejects(() => command('activity', { ...tea, request_id: 'pose-new' }), 'PRECONDITION_FAILED', 'home_activity_busy');
    expect(command('respond', { ...reply, message_id })).toMatchObject({ activity_accepted: false });
    expect(moment()).toBeNull();
  });
});
