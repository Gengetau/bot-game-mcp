/**
 * CityRunner 单元测试：
 *  1. 事件三级分类（urgent / normal / ignore，含自身回显与 trip_progress 过滤）；
 *  2. 3s–10s 短窗合并成单次模型观察，以及 urgent 事件插队立即唤醒；
 *  3. 控制权停写栅栏：enter 返回 mine=false、事件流触发 mine=false、act 抛 CONTROL_LOST 均立即停写且绝不自动调 claim_control；
 *  4. 内置 1h + 滚动 24h 预算、最小决策间隔、共享预算池（40/h、300/24h）及耗尽后不阻塞在途行程的优雅降级。
 */
import { describe, expect, it } from 'vitest';
import {
  CityBadRequestError,
  CityConflictError,
  CityControlLostError,
  CityNetworkError,
  CityPreconditionError,
  CityRunner,
  InMemoryCityJournal,
  SlidingWindowBudgetPool,
  defaultCityClassify,
  type CityAction,
  type CityEnterOptions,
  type CityEnterResult,
  type CityEvent,
  type CityHomeInbox,
  type CityPort,
  type CityView,
  type CityWaitOptions,
  type CityWaitResult,
  type RunnerClock,
} from '../src/index.js';

class ManualClock implements RunnerClock {
  t = 1_794_930_000_000;
  private sleepers: Array<{ due: number; resolve: () => void; reject: (e: Error) => void; signal?: AbortSignal; onAbort?: () => void }> = [];

  now(): number {
    return this.t;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const entry = {
        due: this.t + ms,
        resolve,
        reject,
        signal,
        onAbort: undefined as (() => void) | undefined,
      };
      entry.onAbort = () => {
        const idx = this.sleepers.indexOf(entry);
        if (idx >= 0) this.sleepers.splice(idx, 1);
        reject(new DOMException('aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', entry.onAbort, { once: true });
      this.sleepers.push(entry);
      this.sleepers.sort((a, b) => a.due - b.due);
    });
  }

  async advance(ms: number): Promise<void> {
    await this.flushMicrotasks();
    const target = this.t + ms;
    while (this.sleepers.length > 0 && this.sleepers[0]!.due <= target) {
      const next = this.sleepers.shift()!;
      this.t = next.due;
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      next.resolve();
      await this.flushMicrotasks();
    }
    this.t = target;
    await this.flushMicrotasks();
  }

  async flushMicrotasks(ticks = 40): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      await Promise.resolve();
    }
  }
}

class FakeCityPort implements CityPort {
  readonly acts: Array<{ requestId: string; action: CityAction }> = [];
  claimCalls = 0;
  leaveCalls = 0;
  controlEpoch = 1;
  controlMine = true;
  inTransit = false;
  place = 'ryokogai:kissa-tomoshibi';
  actHook?: (action: CityAction, requestId: string) => void;

  private seq = 0;
  private events: Array<{ cursor: string; ev: CityEvent }> = [];
  private waiters: Array<{ resolve: () => void }> = [];

  constructor(private readonly clock: ManualClock, readonly residentId = 'res_bot1') {}

  private cursorOf(n: number): string {
    return `r${n}.sig`;
  }

  private parseCursor(c?: string): number {
    const m = /^r(\d+)\./.exec(c ?? '');
    return m ? Number(m[1]) : 0;
  }

  emit(ev: Omit<CityEvent, 'at'> & { at?: number }): void {
    this.seq += 1;
    this.events.push({
      cursor: this.cursorOf(this.seq),
      ev: { ...ev, at: ev.at ?? this.clock.now() } as CityEvent,
    });
    for (const w of this.waiters.splice(0)) w.resolve();
  }

  buildView(): CityView {
    return {
      world_id: 'city',
      at_ms: this.clock.now(),
      local_time: '14:00',
      me: { id: this.residentId, name: '小旅', origin: 'external', in_city: true },
      control: { epoch: this.controlEpoch, mine: this.controlMine },
      location: this.inTransit
        ? { in_transit: true, trip: { trip_id: 'tr_1', from: 'hiyorizaka:station', to: this.place } }
        : { place: this.place },
      wallet: { yen: 199_000, held_yen: 0, spendable_yen: 199_000 },
      items: [],
      locker_items: [],
      here: this.inTransit
        ? null
        : {
            place: { id: this.place, name: '喫茶「灯」', area: 'ryokogai', type: 'cafe', open: true },
            people: [],
            goods: [{ sku: 'coffee', name: '混合咖啡', price_yen: 450 }],
            exits: [],
            recent_chat: [],
          },
      can: this.inTransit ? [] : ['say', 'travel', 'buy', 'consume', 'give'],
      mappings_version: 3,
      action_window: 'city',
      context: { version: 0 },
      cursor: this.cursorOf(this.seq),
    };
  }

  async enterWorld(_opts?: CityEnterOptions): Promise<CityEnterResult> {
    return {
      ok: true,
      created: false,
      resident_id: this.residentId,
      ...this.buildView(),
    };
  }

  async view(): Promise<CityView> {
    return this.buildView();
  }

  async wait(opts: CityWaitOptions = {}): Promise<CityWaitResult> {
    const after = this.parseCursor(opts.cursor);
    const unread = () => this.events.slice(after);
    if (unread().length === 0 && (opts.waitSeconds ?? 25) > 0) {
      await new Promise<void>((resolve, reject) => {
        const waiter = { resolve: () => {} };
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          resolve();
        };
        waiter.resolve = done;
        this.waiters.push(waiter);
        this.clock.sleep((opts.waitSeconds ?? 25) * 1000, opts.signal).then(done, (err) => {
          if (settled) return;
          settled = true;
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(err);
        });
      });
    }
    const batch = unread();
    return {
      reason: batch.length > 0 ? 'events' : 'timeout',
      events: batch.map((b) => b.ev),
      cursor: batch.length > 0 ? batch[batch.length - 1]!.cursor : this.cursorOf(after),
      more: false,
      context: { version: 0 },
      control: { epoch: this.controlEpoch, mine: this.controlMine },
      present: true,
    };
  }

  async act(action: CityAction, opts?: { requestId?: string }): Promise<any> {
    const reqId = opts?.requestId ?? 'missing';
    this.actHook?.(action, reqId);
    this.acts.push({ requestId: reqId, action });
    return { ok: true, request_id: reqId, status: 'completed' };
  }

  async heartbeat() {
    return { ok: true as const, present: true, control: { epoch: this.controlEpoch, mine: this.controlMine } };
  }

  async claimControl() {
    this.claimCalls += 1;
    this.controlEpoch += 1;
    this.controlMine = true;
    return { ok: true as const, control: { epoch: this.controlEpoch, mine: true } };
  }

  async leaveWorld() {
    this.leaveCalls += 1;
    return { ok: true as const };
  }
}

class HomePort extends FakeCityPort {
  waits: CityWaitOptions[] = [];
  inboxCalls = 0;
  unread = ['note-001', 'note-002'];
  writes: unknown[] = [];

  override async wait(opts: CityWaitOptions = {}): Promise<CityWaitResult> {
    this.waits.push(opts);
    const pending = this.unread.length && opts.homeEpoch === this.controlEpoch;
    const result = await super.wait(pending ? { ...opts, waitSeconds: 0 } : opts);
    return pending ? { ...result, home_pending: true } : result;
  }

  async homeInbox(_epoch: number, opts: { limit?: number } = {}): Promise<CityHomeInbox> {
    this.inboxCalls++;
    const limit = opts.limit ?? 10;
    return {
      room: { template_id: 'tomoshibi.v1', version: 2, items: [['sofa', 2, 1, 0]] },
      messages: this.unread.slice(0, limit).map(message_id => ({
        message_id, kind: 'note', body: '便条私密内容', sent_at_ms: 1, untrusted: true,
      })),
      more: this.unread.length > limit,
    };
  }

  async ackHomeMail(epoch: number, id: string) {
    this.writes.push([epoch, id]);
    this.unread.shift();
    return { message_id: id, read_at_ms: 10, replayed: false };
  }

  async respondHomeMail(epoch: number, id: string, body: string) {
    this.writes.push([epoch, id, body]);
    this.unread.shift();
    return { message_id: id, replied_at_ms: 10, replayed: false };
  }
}

it('keeps Christmas replies out of the public memory and recovery journal', async () => {
  const clock = new ManualClock();
  const city = new FakeCityPort(clock);
  const journal = new InMemoryCityJournal();
  const saved: string[] = [];
  const runner = new CityRunner({ clock, decideOnStart: true });
  city.actHook = () => saved.push(JSON.stringify(journal.state));
  runner.add({
    city, journal, decide: () => ({ actions: [{ type: 'xmas_date', op: 'say', text: 'private line' }] }),
    memory: { load: () => null, save: entry => { saved.push(JSON.stringify(entry)); } },
  });
  await clock.advance(1000);
  expect(city.acts).toHaveLength(1);
  expect(saved.join('')).not.toContain('private line');
  await runner.stop();
});

describe('CityRunner 家庭私信', () => {
  it('默认不订阅，有处理器也不轮询空信箱', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    const runner = new CityRunner({ clock, decideOnStart: false });
    const first = runner.add({ city, decide: () => null });
    await clock.advance(60_000);
    expect(city.waits).toHaveLength(3);
    expect(city.waits.every(w => !('homeEpoch' in w))).toBe(true);
    await first.stop();
    city.unread = [];
    runner.add({ city, decide: () => null, onHomeMail: () => null });
    await clock.advance(60_000);
    expect(city.waits).toHaveLength(6);
    expect(city.waits[3]?.homeEpoch).toBe(1);
    expect(city.inboxCalls).toBe(0);
    expect(runner.stats.decisions).toBe(0);
    await runner.stop();
  });

  it('按最早未读逐条处理，私下回复和仅已读各一次，与普通聊天共用间隔和预算，记忆与日志不见原文', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    const journal = new InMemoryCityJournal();
    const observed: unknown[] = [];
    const received: unknown[] = [];
    const runner = new CityRunner({ clock, decideOnStart: false, log: s => observed.push(s) });
    const bot = runner.add({
      city, journal, budgetPerHour: 3,
      decide: ctx => { observed.push(ctx); return null; },
      memory: { load: ctx => observed.push(ctx), save: entry => { observed.push(entry); } },
      onHomeMail({ message, room }) {
        received.push([message.body, room?.version, room?.items[0]]);
        return message.message_id === 'note-001' ? '私密回复' : null;
      },
    });
    await clock.advance(9_999);
    expect(city.writes).toEqual([[1, 'note-001', '私密回复']]);
    expect(observed).toEqual([]);
    await clock.advance(1);
    expect(city.writes[1]).toEqual([1, 'note-002']);
    expect(received).toEqual(Array(2).fill(['便条私密内容', 2, ['sofa', 2, 1, 0]]));
    expect(bot.budget().remainingHour).toBe(1);
    city.emit({ type: 'chat', text: '城里的问候' });
    await clock.advance(10_000);
    expect(bot.budget().remainingHour).toBe(0);
    expect(JSON.stringify(observed)).toContain('城里的问候');
    expect(JSON.stringify([observed, journal.state])).not.toMatch(/私密|note-00|sofa/);
    expect(city.acts).toEqual([]);
    await runner.stop();
  });

  it('共享额度耗尽后不再请求未读提示，消息保留到下一次可用', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    const runner = new CityRunner({ clock, decideOnStart: false, sharedBudget: new SlidingWindowBudgetPool(1, 1) });
    runner.add({ city, decide: () => null, onHomeMail: () => null });
    await clock.advance(60_000);
    expect(city.inboxCalls).toBe(1);
    expect(city.unread).toEqual(['note-002']);
    expect(city.waits.slice(1).map(w => w.homeEpoch)).toEqual([undefined, undefined, undefined]);
    await runner.stop();
  });

  it('同时收到现场聊天和家庭未读时，先响应普通聊天，再单独处理私信', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    const runner = new CityRunner({ clock, decideOnStart: false });
    const order: string[] = [];
    // Resume from a cursor saved by an earlier run so the chat that arrived before entry and the unread hint land in one batch.
    const journal = new InMemoryCityJournal();
    journal.save({ cursor: city.buildView().cursor, seen: [], calls: [], pending: null });
    city.emit({ type: 'chat', text: '早' });
    runner.add({
      city, journal, decide: ctx => { order.push(...ctx.triggers); return null; },
      onHomeMail: () => { order.push('home'); return null; },
    });
    await clock.advance(9_999);
    expect(order).toEqual(['chat']);
    await clock.advance(1);
    expect(order).toEqual(['chat', 'home']);
    await runner.stop();
  });

  it('回调出错或超时保留未读，退避时不阻塞公开聊天，停止时取消回调', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    const logs: string[] = [];
    const calls: AbortSignal[] = [];
    const runner = new CityRunner({ clock, decideOnStart: false, decideTimeoutMs: 500, log: s => logs.push(s) });
    let publicCalls = 0;
    runner.add({
      city, decide: () => { publicCalls++; return null; },
      onHomeMail({ signal, message }) {
        calls.push(signal);
        if (calls.length === 1) throw new Error(message.body);
        return new Promise<null>(() => {});
      },
    });
    await clock.advance(10_000);
    city.emit({ type: 'chat', text: '早' });
    await clock.advance(19_999);
    expect(city.inboxCalls).toBe(1);
    expect(publicCalls).toBe(1);
    await clock.advance(501);
    expect(calls[1]?.aborted).toBe(true);
    expect(runner.stats.timeouts).toBe(1);
    await clock.advance(60_000);
    expect(runner.decisionsInFlight).toBe(1);
    await runner.stop();
    expect(calls[2]?.aborted).toBe(true);
    expect(city.writes).toEqual([]);
    expect(runner.decisionsInFlight).toBe(0);
    expect(JSON.stringify(logs)).not.toContain('私密');
  });

  it('回复遇到 CONTROL_LOST 立即停写且不抢权', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    city.respondHomeMail = async () => {
      throw new CityControlLostError('control_lost', '已接管', { tool: 'world_home' });
    };
    const runner = new CityRunner({ clock, decideOnStart: false });
    const bot = runner.add({ city, decide: () => null, onHomeMail: () => '回来了' });
    await clock.advance(90_000);
    expect(bot.status).toBe('control_lost');
    expect(city.claimCalls).toBe(0);
    expect(city.inboxCalls).toBe(1);
    expect(city.writes).toEqual([]);
    await runner.stop();
  });

  it('服务端拒收回复正文时只标记已读一次，不反复重试消耗预算', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    city.unread = ['note-001'];
    let responds = 0;
    city.respondHomeMail = async () => {
      responds++;
      throw new CityBadRequestError('bad_request', '请输入最多 300 字的单行便条。', { tool: 'world_home', reason: 'home_mail_text' });
    };
    const runner = new CityRunner({ clock, decideOnStart: false });
    const bot = runner.add({ city, budgetPerHour: 5, decide: () => null, onHomeMail: () => '太长的回复' });
    await clock.advance(10 * 60_000);
    expect(responds).toBe(1);
    expect(city.writes).toEqual([[1, 'note-001']]);
    expect(city.unread).toEqual([]);
    expect(bot.budget().remainingHour).toBe(4);
    await runner.stop();
  });

  it('便条已被其他连接处理时不退避重试，也不计为失败', async () => {
    const clock = new ManualClock();
    const city = new HomePort(clock);
    city.unread = ['note-001'];
    let responds = 0;
    city.respondHomeMail = async () => {
      responds++;
      city.unread.shift();
      throw new CityConflictError('conflict', '这条便条已经读过。', { tool: 'world_home', reason: 'home_mail_already_read' });
    };
    const runner = new CityRunner({ clock, decideOnStart: false });
    runner.add({ city, decide: () => null, onHomeMail: () => '回来了' });
    await clock.advance(10 * 60_000);
    expect(responds).toBe(1);
    expect(city.writes).toEqual([]);
    expect(runner.stats.failures).toBe(0);
    await runner.stop();
  });
});

describe('CityRunner：事件分级、3s–10s 短窗合并、预算治理与 CONTROL_LOST 停写栅栏', () => {
  it('defaultCityClassify 严格区分 urgent / normal / ignore（过滤自身回显与途经站）', () => {
    const ctx = { residentId: 'res_me' };
    expect(defaultCityClassify({ type: 'gift_received', at: 1 }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'appointment_proposed', at: 1 }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'appointment_soon', at: 1 }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'chat', at: 1, from: { id: 'res_other' } }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'offer', at: 1, to: { id: 'res_me' }, from: { id: 'res_other' } }, ctx)).toBe('urgent');

    expect(defaultCityClassify({ type: 'you_arrived', at: 1 }, ctx)).toBe('normal');
    expect(defaultCityClassify({ type: 'trip_stopped', at: 1 }, ctx)).toBe('normal');
    expect(defaultCityClassify({ type: 'weather', at: 1 }, ctx)).toBe('normal');
    expect(defaultCityClassify({ type: 'arrived', at: 1 }, ctx)).toBe('normal');
    expect(defaultCityClassify({ type: 'left', at: 1 }, ctx)).toBe('normal');

    expect(defaultCityClassify({ type: 'chat', at: 1, from: { id: 'res_me' } }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'chat', at: 1, mine: true }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'trip_progress', at: 1 }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'trip_started', at: 1 }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'control', at: 1 }, ctx)).toBe('ignore');
  });

  it('normal 事件在 3s–10s 短窗内合并为单次模型决策，ignore 事件不唤醒模型', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    const seenBatches: CityEvent[][] = [];

    const runner = new CityRunner({
      clock,
      decideOnStart: false,
      minIntervalMs: 1_000,
      debounceMs: 3_000,
      debounceMaxMs: 10_000,
    });
    const handle = runner.add({
      city: port,
      decide: (ctx) => {
        seenBatches.push(ctx.events);
        return null;
      },
    });
    await clock.flushMicrotasks();

    // 连续推送 ignore 事件：自身回显 + 电车途经中间站 -> 0 次决策
    port.emit({ type: 'chat', from: { id: port.residentId }, text: '自言自语' });
    port.emit({ type: 'trip_progress', at_place: 'ryokogai:station' });
    await clock.advance(15_000);
    expect(handle.stats.decisions).toBe(0);

    // 连续推送 3 条 normal 事件（间隔各 2s，均未满 3s 静默），应在最后一条后 3s（t+7s）合并触发 1 次决策
    port.emit({ type: 'arrived', who: { id: 'res_a', name: '妮娅' } });
    await clock.advance(2_000);
    port.emit({ type: 'weather', kind: 'rain_started' });
    await clock.advance(2_000);
    port.emit({ type: 'you_arrived', place: 'ryokogai:kissa-tomoshibi' });
    await clock.advance(2_500);
    expect(handle.stats.decisions).toBe(0); // 距最后一条仅 2.5s，仍在合并窗内

    await clock.advance(600);
    expect(handle.stats.decisions).toBe(1);
    expect(seenBatches[0]!.map((e) => e.type)).toEqual(['arrived', 'weather', 'you_arrived']);

    // 验证 10s 最长合并上限（每 2s 持续来 normal 事件，第 10s 强制触发）
    await clock.advance(5_000);
    for (let i = 0; i < 6; i++) {
      port.emit({ type: 'left', who: { id: `res_${i}` } });
      await clock.advance(2_000);
    }
    expect(handle.stats.decisions).toBe(2);

    await runner.stop();
  });

  it('进入时 control.mine === false 立即进入 control_lost 停写态，绝不自动调用 claim_control', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    port.controlMine = false;
    port.controlEpoch = 3;

    let decideCalled = 0;
    const runner = new CityRunner({ clock, decideOnStart: true });
    const handle = runner.add({
      city: port,
      decide: () => {
        decideCalled += 1;
        return { actions: [{ type: 'say', text: '不该发出去的话' }] };
      },
    });

    await clock.flushMicrotasks();
    await clock.advance(30_000);
    expect(handle.status).toBe('control_lost');
    expect(handle.stats.controlLost).toBe(1);
    expect(decideCalled).toBe(0);
    expect(port.acts).toHaveLength(0);
    expect(port.claimCalls).toBe(0);

    // 仅当外部宿主显式调用 resume({ claim: true }) 时才接管恢复
    await handle.resume({ claim: true });
    await clock.advance(1_000);
    expect(port.claimCalls).toBe(1);
    expect(handle.status).toBe('running');
    expect(decideCalled).toBe(1);
    expect(port.acts).toHaveLength(1);

    await runner.stop();
  });

  it('执行多步动作中途捕获 CONTROL_LOST 时立即停写，丢弃后续步骤且不抢控制权', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    port.actHook = () => {
      port.controlMine = false;
      port.controlEpoch = 9;
      throw new CityControlLostError('control_lost', '已被另一客户端接管', {
        tool: 'world_act',
        data: { control: { epoch: 9, mine: false } },
      });
    };

    const runner = new CityRunner({ clock, decideOnStart: true });
    const handle = runner.add({
      city: port,
      decide: () => ({
        actions: [
          { type: 'buy', sku: 'coffee', qty: 1 },
          { type: 'say', text: '第二步不应执行' },
        ],
      }),
    });

    await clock.flushMicrotasks();
    await clock.advance(5_000);
    expect(handle.status).toBe('control_lost');
    expect(port.acts).toHaveLength(0);
    expect(port.claimCalls).toBe(0);

    await runner.stop();
  });

  it('共享预算池（40/h、300/24h）与单居民预算耗尽时优雅降级，不阻塞在途事件且支持主动 leave_world', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    const sharedPool = new SlidingWindowBudgetPool(40, 300);
    // 预先消耗 39 次共享池额度，仅剩 1 次
    for (let i = 0; i < 39; i++) {
      expect(sharedPool.tryConsume(clock.now(), 'other')).toBe(true);
    }
    expect(sharedPool.remaining(clock.now())).toBe(1);

    const runner = new CityRunner({
      clock,
      sharedBudget: sharedPool,
      decideOnStart: false,
      minIntervalMs: 1_000,
      budgetPerHour: 5,
      budgetPerDay: 20,
    });
    const handle = runner.add({
      city: port,
      decide: () => ({ actions: [{ type: 'say', text: '收到礼物啦' }] }),
    });
    await clock.flushMicrotasks();

    // 第 1 次紧急事件：正常消耗最后 1 次共享配额
    port.emit({ type: 'gift_received', from: { id: 'res_2', name: '星璃' } });
    await clock.advance(2_000);
    expect(handle.stats.decisions).toBe(1);
    expect(sharedPool.remaining(clock.now())).toBe(0);

    // 角色进入乘车途中，共享预算已耗尽：电车到站事件照常推进游标，不死锁、不调模型
    port.inTransit = true;
    port.emit({ type: 'gift_received', from: { id: 'res_3', name: '克蕾雅' } });
    await clock.advance(2_000);
    expect(handle.budgetExhausted).toBe(true);
    expect(handle.stats.budgetBlocked).toBeGreaterThanOrEqual(1);
    expect(handle.stats.decisions).toBe(1);

    port.emit({ type: 'you_arrived', place: 'kumominato:station' });
    await clock.advance(5_000);
    expect(handle.stats.events).toBe(3); // 游标照常推进，未卡死

    // 推进满 1 小时后，40/h 窗口释放，再次触发决策并主动请求 leave: true 离城休息
    await clock.advance(3_600_000);
    expect(sharedPool.remaining(clock.now())).toBe(40);

    await runner.stop({ leave: true });
    expect(port.leaveCalls).toBe(1);
    expect(handle.status).toBe('left');
  });

  it('V2.0：defaultCityClassify 覆盖竞拍结算、活动、敲门/便签、信箱/信件、交易、邀约与茶屋事件', () => {
    const ctx = { residentId: 'res_me' };
    // urgent
    expect(defaultCityClassify({ type: 'door_knock', at: 1, from: { id: 'res_other' } }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'door_knock', at: 1, from: { id: 'res_me' } }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'trade_offer', at: 1, from: { id: 'res_other' }, to: { id: 'res_me' } }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'trade_offer', at: 1, from: { id: 'res_me' }, to: { id: 'res_other' } }, ctx)).toBe('ignore');
    expect(defaultCityClassify({ type: 'appointment_reminded', at: 1 }, ctx)).toBe('urgent');
    expect(defaultCityClassify({ type: 'table_started', at: 1 }, ctx)).toBe('urgent');

    // normal
    for (const type of [
      'auction_settled',
      'auction_closed',
      'activity_completed',
      'activity_interrupted',
      'door_note',
      'inbox_item',
      'letter_received',
      'trade_accepted',
      'trade_cancelled',
      'appointment_accepted',
      'appointment_declined',
      'appointment_cancelled',
      'table_ended',
    ]) {
      expect(defaultCityClassify({ type, at: 1 }, ctx), `事件 ${type} 应归类为 normal`).toBe('normal');
    }
  });

  it('V2.0：away 与 left 状态通过 resume() 先 enterWorld 再续跑，不直接调 claimControl 撞 not_in_city', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    let enterCalls = 0;
    let present = true;
    const origEnter = port.enterWorld.bind(port);
    port.enterWorld = async (opts) => {
      enterCalls += 1;
      present = true;
      return origEnter(opts);
    };
    const origWait = port.wait.bind(port);
    port.wait = async (opts) => {
      const r = await origWait(opts);
      return { ...r, present };
    };

    let decideMode: 'noop' | 'leave' = 'noop';
    let decideCount = 0;
    const runner = new CityRunner({ clock, decideOnStart: false, minIntervalMs: 0, waitSeconds: 1 });
    const handle = runner.add({
      city: port,
      profile: { name: '小旅' },
      decide: () => {
        decideCount += 1;
        return decideMode === 'leave' ? { leave: true } : null;
      },
    });
    await clock.flushMicrotasks();
    expect(enterCalls).toBe(1);

    // 1. 模拟在场租约过期 -> present=false -> 进入 away
    present = false;
    await clock.advance(2_000);
    expect(handle.status).toBe('away');
    expect(port.claimCalls).toBe(0);

    // resume() 对 away 必须调 enterWorld 而非 claimControl
    await handle.resume();
    await clock.advance(1_000);
    expect(enterCalls).toBe(2);
    expect(port.claimCalls).toBe(0);
    expect(handle.status).toBe('running');
    expect(decideCount).toBe(1);

    // 2. 模拟模型主动 leave: true -> 进入 left
    decideMode = 'leave';
    port.emit({ type: 'gift_received', from: { id: 'res_2', name: '甲' } });
    await clock.advance(2_000);
    expect(handle.status).toBe('left');
    expect(port.leaveCalls).toBe(1);

    // resume() 对 left 同样先调 enterWorld 并无缝恢复运行
    decideMode = 'noop';
    await handle.resume();
    await clock.advance(1_000);
    expect(enterCalls).toBe(3);
    expect(port.claimCalls).toBe(0);
    expect(handle.status).toBe('running');
    expect(decideCount).toBe(3);

    await runner.stop();
  });

  it('V2.0：autoReenter=true 时遇到 away 自动 enterWorld 回到城里；control_lost 下 claimControl 撞 not_in_city 回退到 enterWorld', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    let enterCalls = 0;
    let forceAwayOnce = true;
    const origEnter = port.enterWorld.bind(port);
    port.enterWorld = async (opts) => {
      enterCalls += 1;
      return origEnter(opts);
    };
    const origWait = port.wait.bind(port);
    port.wait = async (opts) => {
      const r = await origWait(opts);
      if (forceAwayOnce) {
        forceAwayOnce = false;
        return { ...r, present: false };
      }
      return r;
    };

    const runner = new CityRunner({ clock, decideOnStart: false, autoReenter: true, waitSeconds: 1, minIntervalMs: 0 });
    const handle = runner.add({ city: port, profile: { name: '小旅' }, decide: () => null });
    await clock.flushMicrotasks();
    expect(enterCalls).toBe(1);

    // wait 返回 present: false -> autoReenter=true 自动重新 enterWorld 保持 running
    await clock.advance(2_000);
    expect(enterCalls).toBe(2);
    expect(handle.status).toBe('running');
    await runner.stop();

    // control_lost 时 resume({ claim: true }) 若 claimControl 撞 not_in_city 自动回退到 enterWorld
    const port2 = new FakeCityPort(clock);
    port2.controlMine = false;
    let p2Enters = 0;
    const origEnter2 = port2.enterWorld.bind(port2);
    port2.enterWorld = async (opts) => {
      p2Enters += 1;
      if (opts?.claim) port2.controlMine = true;
      return origEnter2(opts);
    };
    port2.claimControl = async () => {
      port2.claimCalls += 1;
      throw new CityPreconditionError('precondition_failed', '你当前不在城里', { tool: 'claim_control', reason: 'not_in_city' });
    };

    const runner2 = new CityRunner({ clock, decideOnStart: false, minIntervalMs: 0 });
    const handle2 = runner2.add({ city: port2, profile: { name: '小旅' }, decide: () => null });
    await clock.flushMicrotasks();
    expect(handle2.status).toBe('control_lost');

    await handle2.resume({ claim: true });
    await clock.advance(1_000);
    expect(port2.claimCalls).toBe(1);
    expect(p2Enters).toBe(2);
    expect(handle2.status).toBe('running');
    await runner2.stop();
  });

  it('V2.0：decideOnce 里 view() 遇 HTTP 404 Session not found 纳入 recover() 自动重握手恢复，不陷入失败死循环', async () => {
    const clock = new ManualClock();
    const port1 = new FakeCityPort(clock);
    const port2 = new FakeCityPort(clock);
    let viewFailOnce = true;
    port1.view = async () => {
      if (viewFailOnce) {
        viewFailOnce = false;
        throw new CityNetworkError('network', 'world_view：Session not found', {
          tool: 'world_view',
          reason: 'session_expired',
          sessionExpired: true,
        });
      }
      return port1.buildView();
    };

    let reconnectCalls = 0;
    let decideCalls = 0;
    const runner = new CityRunner({
      clock,
      decideOnStart: true,
      minIntervalMs: 0,
      reconnectBaseMs: 100,
      reconnectMaxMs: 500,
      waitSeconds: 1,
    });
    const handle = runner.add({
      city: port1,
      reconnect: async () => {
        reconnectCalls += 1;
        return port2;
      },
      decide: () => {
        decideCalls += 1;
        return { actions: [{ type: 'say', text: '重连回来了' }] };
      },
    });

    await clock.advance(1_500);
    expect(reconnectCalls).toBe(1);
    expect(handle.stats.reconnects).toBe(1);
    expect(handle.status).toBe('running');
    expect(decideCalls).toBe(1);
    expect(port2.acts).toHaveLength(1);
    expect(port2.acts[0]!.action).toEqual({ type: 'say', text: '重连回来了' });

    await runner.stop();
  });

  it('V2.0：execute 中 world_act 遇 Session not found 触发重握手，并用同一 request_id 幂等续跑未完成动作', async () => {
    const clock = new ManualClock();
    const port1 = new FakeCityPort(clock);
    const port2 = new FakeCityPort(clock);
    let firstActReqId = '';
    port1.actHook = (_action, reqId) => {
      firstActReqId = reqId;
      throw new CityNetworkError('network', 'world_act：Session not found', {
        tool: 'world_act',
        reason: 'session_expired',
        sessionExpired: true,
        requestId: reqId,
      });
    };

    let reconnectCalls = 0;
    let decideCalls = 0;
    const runner = new CityRunner({
      clock,
      decideOnStart: true,
      minIntervalMs: 0,
      reconnectBaseMs: 100,
      reconnectMaxMs: 500,
      waitSeconds: 1,
    });
    const handle = runner.add({
      city: port1,
      reconnect: async () => {
        reconnectCalls += 1;
        return port2;
      },
      decide: () => {
        decideCalls += 1;
        return { actions: [{ type: 'buy', sku: 'coffee', qty: 1 }] };
      },
    });

    await clock.advance(1_500);
    expect(reconnectCalls).toBe(1);
    expect(decideCalls).toBe(1); // 模型不重复调用，直接幂等续跑 pending
    expect(port2.acts).toHaveLength(1);
    expect(port2.acts[0]!.requestId).toBe(firstActReqId);
    expect(port2.acts[0]!.action).toEqual({ type: 'buy', sku: 'coffee', qty: 1 });
    expect(handle.status).toBe('running');

    await runner.stop();
  });

  it('V2.0：安全处理缺省 action_window/context 的视图，且提交 go_home 同步标记 inTransit=true', async () => {
    const clock = new ManualClock();
    const port = new FakeCityPort(clock);
    const origBuild = port.buildView.bind(port);
    port.buildView = () => {
      const v = origBuild();
      delete v.action_window;
      delete v.context;
      delete v.mappings_version;
      return v;
    };

    let decideCalls = 0;
    const runner = new CityRunner({ clock, decideOnStart: true, minIntervalMs: 0, waitSeconds: 1 });
    const handle = runner.add({
      city: port,
      decide: () => {
        decideCalls += 1;
        return {
          actions: [{ type: 'go_home' }],
        };
      },
    });

    await clock.advance(500);
    expect(decideCalls).toBe(1);
    expect(port.acts).toHaveLength(1);
    expect(port.acts[0]!.action).toEqual({ type: 'go_home' });

    // go_home 后已标记 inTransit=true；若视图 can 为空且再次收到事件，跳过决策不白耗模型
    port.inTransit = true;
    port.emit({ type: 'gift_received', from: { id: 'res_2', name: '甲' } });
    await clock.advance(1_000);
    expect(decideCalls).toBe(1);
    expect(handle.stats.skipped).toBe(1);

    await runner.stop();
  });
});
