import { describe, expect, it } from 'vitest';
import {
  HOUSE_ENTRANCE, cityCommand, cityHeartbeat, cityPrincipal, claimCityControl, enterCity, leaveCity, moderateResident,
  pauseResidentByOwner, prepareVisit, resolveCityParams, resumeResidentByOwner, routePreview, touchPresence,
} from '../../src/city/index.js';
import { renderConnectJson, renderConnectText } from '../../src/city/connect.js';
import { HOUR, MIN, makeCity, rejects } from './helpers.js';

const station = 'kumominato:station';
const say = { type: 'say', text: '我回来了' };

describe('公开地点输入', () => {
  it.each([false, true])('中文名、歧义与编号回执（能力注册表 %s）', (enabled) => {
    const t = makeCity({ capabilityRegistry: { enabled }, housing: { enabled: false } });
    const b = t.bot('寻路', { entry: '棱光街站' });
    expect(b.view().location.place).toBe('ryokogai:station');
    const travel = (to: string) => b.act({ type: 'travel', to });
    const ambiguous = rejects(() => travel('便利店'), 'BAD_REQUEST', 'ambiguous_place');
    expect(ambiguous.data?.candidates).toContainEqual({ id: 'hiyorizaka:ekimae-conbini', name: expect.stringContaining('便利店') });
    for (const to of ['小屋门口', HOUSE_ENTRANCE, '不存在的地方']) {
      const err = rejects(() => travel(to), 'NOT_FOUND', 'no_such_place');
      expect(err.toEnvelope().fix).toContain('也可以写地点的中文名');
      expect(JSON.stringify(err.toEnvelope())).not.toContain(to);
    }
    expect(routePreview(t.c, '棱光街站', '云港站')).toEqual(routePreview(t.c, 'ryokogai:station', station));
    expect(travel('云港站')).toMatchObject({ resolved_to: station, trip: { to: station } });
    const other = t.bot('同行', { entry: 'ryokogai:station' });
    const byId = { type: 'travel', to: station };
    const result = other.act(byId, 'travel-by-id');
    expect(result.trip.to).toBe(station);
    expect(result).not.toHaveProperty('resolved_to');
    expect(result).not.toHaveProperty('resumed');
    expect(other.act(byId, 'travel-by-id')).toMatchObject({ ...result, replayed: true });
    rejects(() => other.act({ ...byId, to: '云港站' }, 'travel-by-id'), 'CONFLICT', 'request_conflict');
  });

  it('首次入口保留白名单，计划以小屋可见目录解析并按原请求重放', () => {
    const t = makeCity();
    rejects(() => t.bot('访客', { entry: '日和坂站' }), 'BAD_REQUEST', 'bad_entry');
    rejects(() => t.bot('访客', { entry: '站' }), 'BAD_REQUEST', 'ambiguous_place');
    const k = t.kernel('nia');
    const prepare = (to: string) => prepareVisit(t.c, k.prepareBody({ yen: 1000, to }));
    rejects(() => prepare('小屋门口'), 'PRECONDITION_FAILED', 'no_such_place');
    rejects(() => prepare('便利店'), 'BAD_REQUEST', 'ambiguous_place');
    const body = k.prepareBody({ yen: 1000, to: '云港站' });
    const receipt = prepareVisit(t.c, body);
    expect(receipt.payload.plan).toMatchObject({ destination: station });
    expect(prepareVisit(t.c, body)).toEqual({ ...receipt, replayed: true });
  });

  it.each([false, true])('沙龙、悬赏、议事回显规范编号（能力注册表 %s）', (enabled) => {
    const t = makeCity({
      capabilityRegistry: { enabled }, ugc: { enabled: true }, civic: { enabled: true },
      finance: { enabled: true }, params: { transferLock24hEnabled: false },
    });
    const b = t.bot('远客');
    const salon = { type: 'host_salon', title: '散步', category: 'walk', starts_in_minutes: 60 };
    const bounty = { type: 'escrow_post', title: '征寻游记', reward_yen: 100 };
    for (const action of [salon, bounty]) {
      const err = rejects(() => b.act({ ...action, place_id: '便利店' }), 'BAD_REQUEST', 'ambiguous_place');
      expect(err.data?.candidates).toContainEqual({ id: expect.any(String), name: expect.any(String) });
    }
    expect(b.act({ ...salon, place: '云港站' }).salon.place_id).toBe(station);
    expect(b.act({ ...bounty, place_id: '云港站' }).bounty.place_id).toBe(station);
    t.c.db.run('UPDATE residents SET created_at = ? WHERE resident_id = ?', t.clock.t - 8 * 24 * HOUR, b.id);
    const proposal = { type: 'propose_civic', kind: 'etiquette', title: '车站礼仪', text: '请在站内轻声交谈。' };
    expect(b.act({ ...proposal, params: { place_id: '云港站' } }).proposal.params.place_id).toBe(station);
  });
});

describe('自然到期后自动回城', () => {
  it('JSON 与纯文本接入说明跟随回城开关和实际时限', () => {
    const opts = { requestsPerMinute: 240, dedicatedMcp: false };
    for (const ms of [0, 30 * MIN]) {
      const params = resolveCityParams({ presenceAutoResumeMs: ms });
      const guide = JSON.parse(renderConnectJson(params, opts));
      expect(guide.limits.renew_with).not.toContain('world_view');
      for (const text of [guide.limits.presence, renderConnectText(params, opts)]) {
        expect(text).toContain(ms ? '30 分钟内' : '离开后请重新调用 enter_world');
        expect(text.includes('resumed: true')).toBe(Boolean(ms));
      }
    }
  });

  it('从原截止时间计算窗口，包括作业未结算和延迟结算', () => {
    expect(resolveCityParams().presenceAutoResumeMs).toBe(6 * HOUR);
    const t = makeCity({ params: { presenceLeaseMs: MIN, presenceAutoResumeMs: MIN } });
    const a = t.bot('甲', { stay: false });
    const b = t.bot('乙', { stay: false });
    const clientId = 'mcp:traveller';
    claimCityControl(t.c, a.id, clientId);
    t.clock.t += 2 * MIN;
    touchPresence(t.c, a.id);
    rejects(() => cityHeartbeat(t.c, a.id), 'PRECONDITION_FAILED', 'not_in_city');
    expect(cityCommand(t.c, a.id, 'last-moment', say, { clientId })).toMatchObject({ resumed: true });
    t.clock.t++;
    t.c.runDue();
    rejects(() => b.act(say), 'PRECONDITION_FAILED', 'not_in_city');
    expect(t.c.mustResident(b.id).in_city).toBe(0);
  });

  it('主动离开（含到期后再离开）、暂停、封禁、自认身份均不自动入城', () => {
    const t = makeCity({ params: { presenceLeaseMs: MIN } });
    const a = t.bot('甲', { stay: false });
    const b = t.bot('乙', { stay: false });
    const d = t.bot('丙', { stay: false });
    const open = cityPrincipal(t.c, { id: 'guest', name: '游客' }, { selfClaimed: true });
    const guest = enterCity(t.c, open).resident;
    leaveCity(t.c, a.id);
    t.run(MIN);
    leaveCity(t.c, b.id);
    for (const bot of [a, b]) rejects(() => bot.act(say), 'PRECONDITION_FAILED', 'not_in_city');
    rejects(() => cityCommand(t.c, guest.resident_id, 'guest-act', say), 'PRECONDITION_FAILED', 'not_in_city');
    moderateResident(t.c, d.id, 'suspend', null);
    rejects(() => d.act(say), 'FORBIDDEN', 'resident_suspended');
    moderateResident(t.c, d.id, 'ban', null, () => {});
    rejects(() => d.act(say), 'FORBIDDEN', 'resident_banned');
    expect(t.c.mustResident(d.id).in_city).toBe(0);
    moderateResident(t.c, d.id, 'restore', null);
    rejects(() => d.act(say), 'PRECONDITION_FAILED', 'not_in_city');
  });

  it('到期后被主人暂停，解除暂停后也须主动进城', () => {
    const t = makeCity({ ownerPage: { enabled: true, manage: true }, params: { presenceLeaseMs: MIN } });
    const identity = { id: 'visitor', name: '访客' };
    const principal = cityPrincipal(t.c, identity);
    const { resident } = enterCity(t.c, principal);
    const ctx = { kind: 'session' as const, identity, resident, principal, tokenHash: '', keyFingerprint: '' };
    const act = () => cityCommand(t.c, resident.resident_id, 'paused-act', say);
    t.run(MIN);
    pauseResidentByOwner(t.c, ctx);
    rejects(act, 'PAUSED_BY_OWNER', 'paused_by_owner');
    resumeResidentByOwner(t.c, ctx);
    rejects(act, 'PRECONDITION_FAILED', 'not_in_city');
    enterCity(t.c, principal);
    expect(act()).not.toHaveProperty('resumed');
  });

  it('不同客户端或旧代次不能自动接管，同一客户端可继续', () => {
    const t = makeCity({ params: { presenceLeaseMs: MIN } });
    const principal = cityPrincipal(t.c, { id: 'traveller', name: '旅人' });
    const clientId = 'mcp:first';
    const { resident, control } = enterCity(t.c, principal, { clientId });
    const act = (clientId: string, expectedControlEpoch: number) =>
      cityCommand(t.c, resident.resident_id, 'client-act', say, { clientId, expectedControlEpoch });
    t.run(MIN);
    rejects(() => act('mcp:other', control.epoch), 'CONTROL_LOST');
    rejects(() => act(clientId, control.epoch - 1), 'CONTROL_LOST');
    expect(t.c.mustResident(resident.resident_id).in_city).toBe(0);
    expect(act(clientId, control.epoch)).toMatchObject({ resumed: true });
    expect(t.c.mustResident(resident.resident_id).controller_id).toBe(clientId);
  });

  it('恢复期、人满和动作限流都不能绕过；失败的动作回滚入城并计次', () => {
    const t = makeCity({ params: { presenceLeaseMs: MIN, maxPresentExternal: 1, externalActsPerHour: 1 } });
    const a = t.bot('甲', { stay: false });
    t.run(MIN);
    t.c.status = 'recovering';
    rejects(() => a.act(say), 'RECOVERING');
    t.c.status = 'running';
    const b = t.bot('乙');
    rejects(() => a.act(say), 'PRECONDITION_FAILED', 'city_full');
    leaveCity(t.c, b.id);
    rejects(() => a.act({ type: 'travel', to: '小屋门口' }), 'NOT_FOUND', 'no_such_place');
    rejects(() => a.act(say), 'RATE_LIMITED', 'act_hourly');
    expect(t.c.mustResident(a.id).in_city).toBe(0);
  });
});
