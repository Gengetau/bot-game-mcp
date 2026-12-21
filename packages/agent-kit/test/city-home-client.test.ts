import { describe, expect, it, vi } from 'vitest';
import {
  CityClient,
  CityConflictError,
  CityControlLostError,
  CityNotFoundError,
  ToolError,
  type CityHomeInbox,
  type ToolCaller,
} from '../src/index.js';

function setup() {
  const call = vi.fn<ToolCaller['call']>();
  const sleep = vi.fn(async () => {});
  const city = new CityClient({ call: call as ToolCaller['call'] }, { sleep });
  const requests = () => call.mock.calls.map(([tool, args]) => [tool, args]);
  return { city, call, sleep, requests };
}

describe('CityClient 家庭互动', () => {
  it('只在显式传入 homeEpoch 时请求提示，兼容没有提示或房间的旧服', async () => {
    const { city, call, requests } = setup();
    const wait = { reason: 'timeout', cursor: 'c2', events: [], more: false, present: true };
    call.mockResolvedValueOnce(wait)
      .mockResolvedValueOnce(wait)
      .mockResolvedValueOnce({ ...wait, reason: 'home', home_pending: true })
      .mockResolvedValueOnce({ messages: [], more: false });
    await city.wait({ cursor: 'c1' });
    expect((await city.wait({ homeEpoch: 0 })).home_pending).toBeUndefined();
    expect((await city.wait({ homeEpoch: 1 })).home_pending).toBe(true);
    expect((await city.homeInbox(1, { limit: 1 })).room).toBeUndefined();
    expect(requests()).toStrictEqual([
      ['world_wait', { cursor: 'c1', wait_seconds: 25 }],
      ['world_wait', { cursor: 'c2', wait_seconds: 25, home_epoch: 0 }],
      ['world_wait', { cursor: 'c2', wait_seconds: 25, home_epoch: 1 }],
      ['world_home', { op: 'inbox', epoch: 1, limit: 1 }],
    ]);
  });

  it('读取授权与修改分开，只提交本次确认的字段，冲突不覆盖', async () => {
    const { city, call, requests } = setup();
    const pref = { ok: true, revision: 'r1', mail_enabled: true, shared_skus: ['coat'] };
    call.mockResolvedValueOnce(pref)
      .mockResolvedValueOnce({ ...pref, shared_skus: [], revision: 'r2' })
      .mockRejectedValueOnce(new ToolError('重新确认', 'world_home', 'CONFLICT'));
    const current = await city.homePreferences(3);
    const next = await city.updateHomePreferences(3, { base_revision: current.revision, shared_skus: [] });
    await expect(city.updateHomePreferences(3, {
      base_revision: next.revision, mail_enabled: false,
    })).rejects.toBeInstanceOf(CityConflictError);
    expect(requests()).toStrictEqual([
      ['world_home', { op: 'preferences', epoch: 3 }],
      ['world_home', { op: 'preferences', epoch: 3, base_revision: 'r1', shared_skus: [] }],
      ['world_home', { op: 'preferences', epoch: 3, base_revision: 'r2', mail_enabled: false }],
    ]);
  });

  it('取信不记入城市视图，不自动签收，显式确认后可以私下回复', async () => {
    const { city, call, requests } = setup();
    const signal = new AbortController().signal;
    const inbox: CityHomeInbox = {
      messages: [{ message_id: 'm1', body: '窗边加了灯', kind: 'note', sent_at_ms: 1, untrusted: true }],
      room: { template_id: 'tomoshibi.v1', version: 2, items: [['lamp', 5, 0, 0]] },
      more: false,
    };
    call.mockResolvedValueOnce(inbox)
      .mockResolvedValueOnce({ message_id: 'm1', read_at_ms: 2, replayed: false })
      .mockResolvedValueOnce({ message_id: 'm1', replied_at_ms: 3, replayed: false });
    expect(await city.homeInbox(4, { signal })).toEqual(inbox);
    expect(city.lastView).toBeNull();
    expect(city.state.cursor).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
    expect((await city.ackHomeMail(4, 'm1', { requestId: 'read-001', signal })).read_at_ms).toBe(2);
    expect((await city.replyHomeMail(4, 'm1', '看到了', { requestId: 'reply-001', signal })).replied_at_ms).toBe(3);
    expect(requests()).toEqual([
      ['world_home', { op: 'inbox', epoch: 4 }],
      ['world_home', { op: 'ack', epoch: 4, message_id: 'm1', request_id: 'read-001' }],
      ['world_home', { op: 'reply', epoch: 4, message_id: 'm1', request_id: 'reply-001', body: '看到了' }],
    ]);
    for (const args of call.mock.calls) expect(args[3]).toBe(signal);
  });

  it('原子确认及回复遇丢包只重发相同请求和原代次', async () => {
    const { city, call, sleep, requests } = setup();
    call.mockRejectedValueOnce(new Error('socket closed'))
      .mockResolvedValueOnce({ message_id: 'm2', replied_at_ms: 4, replayed: true });
    sleep.mockImplementationOnce(async () => { city.state.controlEpoch = 9; });
    expect((await city.respondHomeMail(7, 'm2', '回家了')).replayed).toBe(true);
    const request = ['world_home', {
      op: 'respond', epoch: 7, message_id: 'm2', request_id: expect.stringMatching(/^[\w.:-]{8,80}$/), body: '回家了',
    }];
    expect(requests()).toEqual([request, request]);
    expect(call.mock.calls[1]![1]).toEqual(call.mock.calls[0]![1]);
  });

  it.each(['inbox', 'respond'])('%s 失权立即停写，不重试或接管', async op => {
    const { city, call } = setup();
    call.mockRejectedValue(new ToolError('失权', 'world_home', 'CONTROL_LOST'));
    const result = op === 'inbox' ? city.homeInbox(7) : city.respondHomeMail(7, 'm2', '回家了');
    await expect(result).rejects.toBeInstanceOf(CityControlLostError);
    expect(city.state.controlMine).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('没有 world_home 时只报告该功能缺失，不改走普通聊天', async () => {
    const { city, call } = setup();
    call.mockRejectedValue(new ToolError('Tool world_home not found', 'world_home'));
    await expect(city.respondHomeMail(4, 'm1', '好')).rejects.toBeInstanceOf(CityNotFoundError);
    expect(call).toHaveBeenCalledTimes(1);
    expect(city.state.controlMine).toBe(true);
  });
});
