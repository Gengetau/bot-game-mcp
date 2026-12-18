/**
 * docs/city/bridge-v1.schema.json 要和引擎实际产出的东西一致：
 * 跑一遍真实的出门回家（外加一次取消的访问），把产生的每个请求体、回执、outbox 记录、结算清单、
 * 天气、对账和失败响应都拿去按 $defs 校验；再用几个反例确认 schema 不是什么都放过。
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Ajv2020Module from 'ajv/dist/2020.js';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { mountCity } from '../../src/city/http.js';
import {
  AREAS,
  CityError,
  abortVisit,
  allWeather,
  applyWeather,
  bridgePayloadHash,
  cityPulseView,
  commitVisit,
  describeVisit,
  latestReconcile,
  mappingsForBridge,
  prepareVisit,
  readOutbox,
  readTraceReplies,
  releaseVisit,
  requestReturn,
  visitAct,
  type WeatherReading,
} from '../../src/city/index.js';
import { COOKIE, KISSA, MIN, makeCity, rejects } from './helpers.js';

// ajv 是 CommonJS：NodeNext 下默认导入拿到的是 module.exports，vitest 下可能直接是类，这里两种都认
const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;

const schema = JSON.parse(readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(schema);

function validator(def: string): (v: unknown) => boolean {
  const fn = ajv.getSchema(`${schema.$id}#/$defs/${def}`);
  if (!fn) throw new Error(`schema 里没有 $defs/${def}`);
  return (v) => Boolean(fn(v));
}

/** 校验并在失败时把 ajv 的原因和对象一起报出来 */
function expectValid(def: string, value: unknown, label = def): void {
  const fn = ajv.getSchema(`${schema.$id}#/$defs/${def}`);
  if (!fn) throw new Error(`schema 里没有 $defs/${def}`);
  const ok = fn(value);
  if (!ok) throw new Error(`${label} 不符合 $defs/${def}：${ajv.errorsText(fn.errors, { separator: '；' })}\n${JSON.stringify(value, null, 1).slice(0, 1500)}`);
}

function expectInvalid(def: string, value: unknown): void {
  expect(validator(def)(value), `${def} 应该不通过`).toBe(false);
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('bridge-v1.schema.json 本身', () => {
  it('是合法的 2020-12 schema，$defs 覆盖要求的每一项，x-endpoints 的引用都解析得到', () => {
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$id).toBe('https://bot-game-mcp/city/bridge-v1.schema.json');
    for (const def of [
      'PrepareRequest', 'CommitRequest', 'AbortRequest', 'ReturnRequest', 'ReleaseRequest', 'ActRequest', 'Action', 'Receipt',
      'PreparePayload', 'CommitPayload', 'AbortPayload', 'ReturnRequestPayload', 'ReleasePayload', 'ActPayload', 'VisitState',
      'VisitDescription', 'OutboxPage', 'OutboxRecord', 'Settlement', 'WeatherResponse', 'WeatherSnapshot', 'ReconcileResponse', 'Catalog', 'Error',
      'ActionLeaveTrace', 'ActionDo', 'ActionStopActivity', 'OutboxActivityDone', 'OutboxActivityFinish', 'ActivityFinishPayload', 'OutboxErrandCompleted', 'VisitErrand', 'TraceSummaryItem', 'TraceReplyItem', 'TraceRepliesResponse', 'CityPulseTraceItem', 'CityPulseCalendarItem', 'CityPulseCalendar', 'CityPulseResponse',
      'TakeoutMenuResponse', 'TakeoutShopMenu', 'TakeoutMenuItem', 'TakeoutOrderRequest', 'TakeoutOrderReceipt', 'TakeoutOrderDetail', 'HouseInboxResponse', 'HouseInboxItem', 'TakeoutReconcileSummary',
      'OwnerPrincipalRequest', 'OwnerPrincipalResponse', 'OwnerWalletResponse', 'OwnerWalletTopupRequest', 'OwnerWalletTopupResponse',
      'OwnerVenueCourse', 'OwnerVenueSlot', 'OwnerVenue', 'OwnerVenuesResponse',
      'OwnerReservationCreateRequest', 'OwnerReservationConfirmRequest', 'OwnerReservationCancelRequest', 'OwnerReservationActionRequest', 'OwnerReservationDetail',
      'OwnerReservationOrderLine', 'OwnerReservationOrderCreateRequest', 'OwnerReservationOrderResponse',
      'OwnerGiftCreateRequest', 'OwnerGiftReceipt', 'OwnerDatesReconcileSummary',
      'HousePresenceMemberInput', 'HousePresenceMemberState', 'HousePresenceUpdateRequest', 'HousePresenceResponse',
      'HouseInboxDoorKnockPayload', 'HouseInboxDoorNotePayload', 'HouseInboxLetterPayload', 'HouseInboxCommissionDeliveredPayload', 'HouseInboxAppointmentPayload',
      'ActionLook', 'ActionKnock', 'ActionLeaveNote', 'ActionWriteLetter', 'ActionProposeMeet', 'ActionAcceptMeet', 'ActionDeclineMeet', 'ActionCancelMeet',
      'FundingMode', 'FundingPayer', 'WalletProjection',
      'WalletMigrationCreditRequest', 'WalletMigrationRevokeRequest', 'WalletMigrationRollbackRequest', 'WalletMigrationReceipt',
      'HouseAllowanceRequest', 'HouseAllowanceReceipt',
      'HousePersonalChargeRequest', 'HousePersonalRefundRequest', 'HousePersonalTxReceipt',
      'HouseWalletFreezeRequest', 'HouseWalletDescription', 'HouseWalletLedgerResponse',
      'WalletMigrationReconcileSummary', 'HouseAllowanceReconcileSummary', 'WalletShadowReportResponse',
    ]) {
      expect(schema.$defs[def], def).toBeDefined();
    }
    const endpoints = schema['x-endpoints'] as { method: string; path: string; request: { $ref: string } | null; response: { $ref: string }; errors: string[] }[];
    // 35 个原有接口 + 14 个室友钱包迁移/零花钱/住家个人消费/影子核对接口
    expect(endpoints.length).toBe(49);
    const codes = new Set<string>(schema.$defs.ErrorCode.enum);
    for (const e of endpoints) {
      expect(e.path.startsWith('/city/bridge/v1/')).toBe(true);
      for (const r of [e.request, e.response]) if (r) validator(r.$ref.replace('#/$defs/', ''));
      for (const code of e.errors) expect(codes.has(code), `${e.path} ${code}`).toBe(true);
    }
  });
});

describe('协议产物和 schema 对得上', () => {
  const t = makeCity({ expansion: { wave3StageARoommates: false } });
  const c = t.c;
  const k = t.kernel('nia');
  const nia = t.residentOf('nia');
  const b = t.bot('小B', { entry: 'ryokogai:station' });
  const servers: Server[] = [];
  afterAll(async () => {
    for (const s of servers) {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  const seen = { requests: [] as string[], receipts: 0 };
  const req = (def: string, body: Record<string, unknown>): void => {
    // 请求体：带或不带 payload_hash 都要通过
    expectValid(def, body);
    expectValid(def, { ...body, payload_hash: bridgePayloadHash(body) }, `${def}+payload_hash`);
    seen.requests.push(def);
  };
  const receipt = (def: string, r: unknown): any => {
    expectValid('Receipt', r);
    expectValid(def, r);
    seen.receipts++;
    return r;
  };

  const niaVisit = 'v-nia-1';
  let settled: any;
  let cutoff = 0;

  it('prepare / commit：请求体和回执，重发返回 replayed', () => {
    const prep = k.prepareBody({ yen: 20_000, items: [COOKIE], to: KISSA, visitId: niaVisit });
    req('PrepareRequest', prep);
    const hashed = { ...prep, payload_hash: bridgePayloadHash(prep) };
    const r1 = receipt('PrepareReceipt', prepareVisit(c, hashed));
    expect(r1.state).toBe('prepared');
    expect(r1.replayed).toBeUndefined();
    const again = receipt('PrepareReceipt', prepareVisit(c, prep));
    expect(again.replayed).toBe(true);
    expect(again.receipt_id).toBe(r1.receipt_id);
    k.frozenYen += 20_000;

    // 同一个 visit 在 prepared 时的描述
    expectValid('VisitDescription', describeVisit(c, k.visitId), 'describe(prepared)');

    const commitBody = k.commitBody();
    req('CommitRequest', commitBody);
    const rc = receipt('CommitReceipt', commitVisit(c, k.visitId, commitBody));
    k.epoch = commitBody.domain_epoch as number;
    expect(rc.state).toBe('active');
    expect(rc.payload.trip).toMatchObject({ to: KISSA });
    // 换了 request_id 重发同一次交接：回当时的回执，多两个 original_* 字段
    const resend = receipt('CommitReceipt', commitVisit(c, k.visitId, { ...commitBody, request_id: `${k.visitId}:commit-again` }));
    expect(resend.payload).toMatchObject({ original_receipt_id: rc.receipt_id });
    const d = describeVisit(c, k.visitId) as any;
    expectValid('VisitDescription', d, 'describe(active)');
    expect(d.location).toMatchObject({ in_transit: true });
  });

  it('在咖啡馆：外部 bot 搭话（encounter）、买咖啡、喝掉、送出曲奇、回家', () => {
    t.run(31 * MIN);
    expect((describeVisit(c, k.visitId) as any).location).toEqual({ place: KISSA });
    expectValid('VisitDescription', describeVisit(c, k.visitId), 'describe(at cafe)');
    b.go(KISSA);
    b.act({ type: 'say', text: '你好，这里的咖啡好喝吗？' });

    const act = (action: Record<string, unknown>): any => {
      const body = { request_id: k.rid('a'), domain_epoch: k.epoch, action };
      req('ActRequest', body);
      const r = receipt('ActReceipt', visitAct(c, k.visitId, body));
      expectValid('ActPayload', r.payload);
      return r;
    };
    act({ type: 'say', text: '我也是第一次来。' });
    b.act({ type: 'say', text: '那一起试试。' });
    expect(act({ type: 'buy', sku: 'coffee' }).payload).toMatchObject({ status: 'completed' });
    expect(act({ type: 'consume', item: 'coffee' }).payload).toMatchObject({ status: 'completed' });
    expect(act({ type: 'give', to: b.id, item: 'cookie' }).payload).toMatchObject({ status: 'completed' });
    // 动作的每一种写法都要通过 Action
    const buyReceipt = visitAct(c, k.visitId, { request_id: k.rid('a'), domain_epoch: k.epoch, action: { type: 'buy', sku: 'coffee', qty: 1 } });
    expect(buyReceipt.state).toBe('active');
    for (const action of [
      { type: 'travel', to: 'ryokogai:station' },
      { type: 'say', text: 'hi' },
      { type: 'buy', sku: 'coffee', qty: 2 },
      { type: 'consume', item_id: 'itm_x', qty: 1 },
      { type: 'give', to: 'r1', item: 'cookie' },
      { type: 'inspect_item', item_id: 'itm_x' },
      { type: 'inspect_item', scope: 'held', offset: 0, limit: 10 },
      { type: 'leave_trace', text: '今天店里的手冲咖啡好香' },
      { type: 'leave_trace', text: '下次再来坐会儿看看窗外', reply_to: 'trc_abc123' },
      { type: 'go_home' },
      { type: 'open_table' },
      { type: 'open_table', game: 'liars_dice', options: { lives: 1 } },
      { type: 'open_table', game: 'color_chain' },
      { type: 'join_table' },
      { type: 'join_table', table_id: 'tbl_1' },
      { type: 'start_table' },
      { type: 'start_table', table_id: 'tbl_1' },
      { type: 'game_act', input: { action: 'challenge' } },
      { type: 'game_act', input: { game_action: 'bid', quantity: 2, face: 4 } },
      { type: 'game_act', table_id: 'tbl_1', move: 'draw' },
      { type: 'game_act', action: 'pass' },
      { type: 'leave_table' },
      { type: 'auction_bid', yen: 500 },
      { type: 'auction_bid', auction_id: 'auc_1', yen: 650 },
      { type: 'auction_view' },
      { type: 'auction_view', auction_id: 'auc_1' },
      { type: 'do', activity: 'onsen' },
      { type: 'do', activity: 'reading', minutes: 45 },
      { type: 'do', activity: 'kissa:watch-street' },
      { type: 'stop_activity' },
      { type: 'write_letter', to: 'acq_0123456789abcdef', body: '今天在站前广场看到落日很好看。' },
      { type: 'write_letter', reply_to: 'ltr_abc123', body: '收到来信了，周末见！', stationery: 'letter_paper' },
    ]) {
      expectValid('Action', action);
    }
    const home = act({ type: 'go_home' });
    expect(home.state).toBe('returning');

    // 已经在回家路上：return-request 什么都不做
    const rrBody = { request_id: k.rid('ret'), reason: '内核也想让她回家' };
    req('ReturnRequest', rrBody);
    const rr = receipt('ReturnRequestReceipt', requestReturn(c, k.visitId, rrBody));
    expect(rr.payload).toEqual({ started: false });
    expectValid('VisitDescription', describeVisit(c, k.visitId), 'describe(returning)');
  });

  it('到家：结算清单、visit_settled、release', () => {
    t.run(31 * MIN);
    const d = describeVisit(c, k.visitId) as any;
    expectValid('VisitDescription', d, 'describe(settled)');
    expect(d.state).toBe('settled');
    expectValid('Settlement', d.settlement);
    expect(d.settlement.given).toHaveLength(1);
    expect(d.settlement.consumed).toHaveLength(1);

    const page = readOutbox(c, 0, 200);
    const rec = page.records.find((r: any) => r.kind === 'visit_settled' && r.visit_id === k.visitId) as any;
    settled = rec.payload;
    cutoff = settled.cutoff_seq;
    expectValid('Settlement', settled, 'visit_settled.payload');
    expect(settled).toEqual(d.settlement);

    const body = { request_id: `${k.visitId}:release`, settlement_id: settled.settlement_id, domain_epoch: k.epoch + 1 };
    req('ReleaseRequest', body);
    const r = receipt('ReleaseReceipt', releaseVisit(c, k.visitId, body));
    // 多买的那杯现点咖啡（carry_home: false）没喝完：返家前按 disposed 处理（不进储物柜、不代喝），无 pending 订单时正常 closed
    expect(settled.items.filter((i: any) => i.fate === 'disposed')).toHaveLength(1);
    expect(r.state).toBe('closed');
    expect(r.payload).toMatchObject({ reconcile_ok: true });
    const replay = receipt('ReleaseReceipt', releaseVisit(c, k.visitId, body));
    expect(replay.replayed).toBe(true);
    const closed = describeVisit(c, k.visitId) as any;
    expectValid('VisitDescription', closed, 'describe(closed)');
    expect(closed.state).toBe('closed');
    expect(closed.receipts.map((x: any) => x.op)).toEqual(['prepare', 'commit', 'commit', 'return-request', 'release']);
  });

  it('outbox：每条记录、整页、七种 kind 都出现过', () => {
    const page = readOutbox(c, 0, 200);
    expectValid('OutboxPage', page);
    for (const rec of page.records) expectValid('OutboxRecord', rec, `outbox #${(rec as any).seq} ${(rec as any).kind}`);
    const kinds = new Set(page.records.map((r: any) => r.kind));
    expect([...kinds].sort()).toEqual(['body_effect', 'decision_wake', 'encounter', 'purchase', 'return_started', 'visit_progress', 'visit_settled']);
    // 步行、喝咖啡都有 body_effect；买咖啡和电车都有 purchase
    const effects = page.records.filter((r: any) => r.kind === 'body_effect').map((r: any) => r.payload.engine_kind);
    expect(effects).toContain('drank');
    expect(effects).toContain('walked');
    expect(page.records.filter((r: any) => r.kind === 'purchase').length).toBeGreaterThanOrEqual(2);
    // 空页和分页
    const empty = readOutbox(c, page.next_after, 50);
    expectValid('OutboxPage', empty, 'empty page');
    expect(empty).toEqual({ records: [], next_after: page.next_after, more: false });
    const small = readOutbox(c, 0, 3);
    expectValid('OutboxPage', small, 'small page');
    expect(small.more).toBe(true);
    expect(cutoff).toBeGreaterThan(0);
  });

  it('取消的访问：prepare → abort；没见过的 visit_id 也能 abort', () => {
    const k2 = t.kernel('claire');
    const prep = k2.prepareBody({ yen: 1000, to: 'hiyorizaka:ekimae-plaza' });
    req('PrepareRequest', prep);
    receipt('PrepareReceipt', prepareVisit(c, prep));
    const body = { request_id: `${k2.visitId}:abort`, reason: '冻结失败' };
    req('AbortRequest', body);
    const r = receipt('AbortReceipt', abortVisit(c, k2.visitId, body));
    expect(r).toMatchObject({ state: 'aborted', payload: { known: true } });
    const d = describeVisit(c, k2.visitId) as any;
    expectValid('VisitDescription', d, 'describe(aborted)');
    expect(d.state).toBe('aborted');
    expect(d.times.aborted_at_ms).not.toBeNull();

    const ghost = abortVisit(c, 'v-ghost-0001', { request_id: 'v-ghost-0001:abort' });
    receipt('AbortReceipt', ghost);
    expect(ghost.payload).toEqual({ known: false });
    const gd = describeVisit(c, 'v-ghost-0001') as any;
    expectValid('VisitDescription', gd, 'describe(ghost)');
    expect(gd.known).toBe(false);
  });

  it('天气和对账：按 HTTP 处理器的包装', () => {
    const readings: WeatherReading[] = AREAS.map((a, i) => ({
      area: a.id,
      observed_at_ms: t.clock.t,
      code: i === 1 ? 61 : 1,
      temp_c: 14.5,
      precip_mm: i === 1 ? 0.8 : 0,
      hourly: [{ at_ms: t.clock.t, code: 1, temp_c: 14.5, precip_mm: 0 }],
    }));
    c.commit(() => applyWeather(c, readings, t.clock.t));
    const wrap = () => ({ at_ms: c.now(), attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)', areas: allWeather(c, c.catalogScope({ origin: 'house' })) });
    const live = wrap();
    expect(live.areas).toHaveLength(AREAS.length);
    expectValid('WeatherResponse', live, 'weather(ok)');
    expect(live.areas.map((a) => a.status)).toEqual(AREAS.map(() => 'ok'));
    // 合成天气（没抓到）
    t.run(5 * MIN);
    c.commit(() => applyWeather(c, null, t.clock.t));
    const fb = wrap();
    expectValid('WeatherResponse', fb, 'weather(fallback/stale)');
    expect(fb.areas.every((a) => a.status !== 'ok')).toBe(true);
    for (const s of fb.areas) expectValid('WeatherSnapshot', s);

    const rec = { reports: latestReconcile(c, 10) };
    expect(rec.reports.length).toBeGreaterThan(0);
    expectValid('ReconcileResponse', rec);
    expect(rec.reports.every((r) => r.ok)).toBe(true);

    expectValid('CityPulseResponse', cityPulseView(c));
    expectValid('TraceRepliesResponse', readTraceReplies(c, 0, 50));
  });

  it('失败响应：CityError#toJSON() 都符合 Error', () => {
    const errs: CityError[] = [];
    // 同一个请求号不同内容
    const prep = k.prepareBody({ yen: 100, to: KISSA, visitId: 'v-conflict-1' });
    prepareVisit(c, prep);
    errs.push(rejects(() => prepareVisit(c, { ...prep, carry: { yen: 101, items: [] } }), 'CONFLICT', 'request_conflict'));
    // payload_hash 对不上（带 expected）
    errs.push(rejects(() => prepareVisit(c, { ...prep, request_id: 'v-conflict-1:p2', payload_hash: 'deadbeef' }), 'BAD_REQUEST', 'payload_hash_mismatch'));
    // 协议版本
    errs.push(rejects(() => prepareVisit(c, { ...prep, request_id: 'v-conflict-2:p', visit_id: 'v-conflict-2', protocol: 'city-bridge/9' }), 'VERSION_MISMATCH', 'protocol'));
    // 已经结束的访问上发动作
    errs.push(rejects(() => visitAct(c, niaVisit, { request_id: 'late-act-0001', domain_epoch: 1, action: { type: 'say', text: '还在吗' } }), 'STALE_DOMAIN_EPOCH'));
    // 找不到
    errs.push(rejects(() => describeVisit(c, 'v-no-such-visit'), 'NOT_FOUND', 'no_such_visit'));
    // 没带请求号
    errs.push(rejects(() => abortVisit(c, 'v-whatever-1', {}), 'BAD_REQUEST'));
    for (const e of errs) {
      expectValid('Error', e.toJSON(), `${e.code}/${e.reason}`);
      expectValid('Error', JSON.parse(JSON.stringify(e)));
    }
    expect(errs[1]!.toJSON()).toHaveProperty('expected');
    // 失败码枚举和 errors.ts 一致
    const all: string[] = [...schema.$defs.ErrorCode.enum];
    for (const code of ['BAD_REQUEST', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'PRECONDITION_FAILED', 'RATE_LIMITED', 'RECOVERING', 'REQUEST_EXPIRED', 'ENTRY_VIA_HOME_ONLY', 'STALE_DOMAIN_EPOCH', 'VISIT_NOT_ACTIVE', 'VERSION_MISMATCH']) {
      expect(all).toContain(code);
    }
  });

  it('真实 HTTP：catalog / weather / reconcile / outbox / 访问描述 / 错误响应', async () => {
    const KEY = 'bridge-key-for-schema-test-0123';
    const app = express();
    mountCity(app, c, () => undefined, { bridgeKey: KEY });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/city/bridge/v1`;
    const call = async (method: string, path: string, body?: unknown, key: string | null = KEY): Promise<{ status: number; body: any }> => {
      const res = await fetch(base + path, {
        method,
        headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: JSON.parse(await res.text()) };
    };
    const cat = await call('GET', '/catalog');
    expect(cat.status).toBe(200);
    expectValid('Catalog', cat.body);
    expect(cat.body.city_text_version).toBe('toto-text-1.1');
    expect(cat.body.mappings).toEqual(
      mappingsForBridge(c.ownerDatesMenuEffective, c.expansionCatalogedWardsEnabled),
    );
    expectValid('MappingsTable', JSON.parse(readFileSync(new URL('../../../../docs/city/mappings.json', import.meta.url), 'utf8')));
    expectValid('WeatherResponse', (await call('GET', '/weather')).body, 'http weather');
    expectValid('ReconcileResponse', (await call('GET', '/reconcile')).body, 'http reconcile');
    const ob = await call('GET', '/outbox?after=0&limit=200');
    expectValid('OutboxPage', ob.body, 'http outbox');
    expect(ob.body.records.length).toBeGreaterThan(10);
    const vd = await call('GET', `/visits/${k.visitId}`);
    expectValid('VisitDescription', vd.body, 'http describe');

    // 用 HTTP 走一次新的 prepare → abort，回执结构一样
    const k3 = t.kernel('claire');
    const prep = k3.prepareBody({ yen: 500, to: 'hiyorizaka:ekimae-plaza', visitId: 'v-claire-http-1' });
    const p = await call('POST', '/visits/prepare', prep);
    expect(p.status).toBe(200);
    expectValid('PrepareReceipt', p.body, 'http prepare');
    const a = await call('POST', `/visits/${k3.visitId}/abort`, { request_id: `${k3.visitId}:abort` });
    expectValid('AbortReceipt', a.body, 'http abort');

    // 再走一次不带东西的完整访问：commit → return-request（真的开始回家）→ 到家 → release → closed
    const full = k3.prepareBody({ yen: 500, to: 'hiyorizaka:ekimae-plaza', visitId: 'v-claire-http-2' });
    expect((await call('POST', '/visits/prepare', { ...full, payload_hash: bridgePayloadHash(full) })).status).toBe(200);
    const cm = await call('POST', `/visits/${k3.visitId}/commit`, { request_id: `${k3.visitId}:commit`, transfer_id: 'tr-claire-http-2', domain_epoch: 1 });
    expectValid('CommitReceipt', cm.body, 'http commit');
    const rq = await call('POST', `/visits/${k3.visitId}/return-request`, { request_id: `${k3.visitId}:ret`, reason: 'http' });
    expectValid('ReturnRequestReceipt', rq.body, 'http return-request');
    expect(rq.body.payload).toEqual({ started: true });
    t.run(40 * MIN);
    const done = await call('GET', `/visits/${k3.visitId}`);
    expectValid('VisitDescription', done.body, 'http describe(settled)');
    expect(done.body.state).toBe('settled');
    const rl = await call('POST', `/visits/${k3.visitId}/release`, { request_id: `${k3.visitId}:release`, settlement_id: done.body.settlement.settlement_id, domain_epoch: 2 });
    expectValid('ReleaseReceipt', rl.body, 'http release');
    expect(rl.body.state).toBe('closed');
    const act = await call('POST', `/visits/${k3.visitId}/act`, { request_id: `${k3.visitId}:late`, domain_epoch: 1, action: { type: 'say', text: 'x' } });
    expect(act.status).toBe(409);
    expectValid('Error', act.body, 'http stale act');

    // 各种错误响应
    const errors = [
      await call('GET', '/catalog', undefined, null), // 401
      await call('GET', '/visits/v-nope-0001'), // 404 NOT_FOUND
      await call('GET', '/outbox?after=-1'), // 400
      await call('POST', '/visits/prepare', '{not json'), // 400 body parser
      await call('GET', '/nonsense'), // 404 路由
      await call('POST', '/visits/v-claire-http-1/commit', { request_id: 'v-claire-http-1:commit', transfer_id: 'tr-late-0001', domain_epoch: 9 }), // 409 visit_aborted
    ];
    expect(errors.map((e) => e.status)).toEqual([401, 404, 400, 400, 404, 409]);
    for (const e of errors) expectValid('Error', e.body, `http ${e.status}`);
  });

  it('请求体和回执都被覆盖到了', () => {
    expect([...new Set(seen.requests)].sort()).toEqual(['AbortRequest', 'ActRequest', 'CommitRequest', 'PrepareRequest', 'ReleaseRequest', 'ReturnRequest']);
    expect(seen.receipts).toBeGreaterThan(10);
    expect(nia).toBeTruthy();
  });
});

describe('反例：schema 不是什么都放过', () => {
  const t = makeCity();
  const k = t.kernel('nia');
  const prep = k.prepareBody({ yen: 1000, to: KISSA });
  const good = prepareVisit(t.c, prep) as any;
  const sample = clone(good);

  it('回执缺字段或字段类型不对', () => {
    expectValid('Receipt', sample);
    for (const key of ['receipt_id', 'request_id', 'visit_id', 'state', 'accepted_at_ms', 'payload']) {
      const bad = clone(sample);
      delete bad[key];
      expectInvalid('Receipt', bad);
    }
    expectInvalid('Receipt', { ...sample, state: 'finished' });
    expectInvalid('Receipt', { ...sample, replayed: false });
    expectInvalid('Receipt', { ...sample, accepted_at_ms: 'now' });
    // 各操作的回执要带对应的 state
    expectInvalid('PrepareReceipt', { ...sample, state: 'active' });
    expectInvalid('CommitReceipt', sample);
    expectInvalid('AbortReceipt', { ...sample, payload: {} });
  });

  it('请求体', () => {
    expectInvalid('PrepareRequest', { ...prep, carry: { yen: -1, items: [] } });
    expectInvalid('PrepareRequest', { ...prep, carry: { yen: 10_000_001, items: [] } });
    expectInvalid('PrepareRequest', { ...prep, carry: { yen: 10.5, items: [] } });
    expectInvalid('PrepareRequest', { ...prep, protocol: 'city-bridge/2' });
    expectInvalid('PrepareRequest', { ...prep, request_id: 'short' });
    expectInvalid('PrepareRequest', { ...prep, request_id: 'has space in it' });
    expectInvalid('PrepareRequest', { ...prep, carry: { yen: 1, items: [{ ref: 'x', kernel: { kind: 'food', item: 'cookie' }, qty: 0 }] } });
    expectInvalid('PrepareRequest', { ...prep, plan: { destination: KISSA } });
    const { visit_id: _v, ...noVisit } = prep;
    expectInvalid('PrepareRequest', noVisit);
    expectInvalid('CommitRequest', { request_id: 'commit-0001', transfer_id: 'tr-0001', domain_epoch: 0 });
    expectInvalid('ReleaseRequest', { request_id: 'release-0001', domain_epoch: 2 });
    expectInvalid('ActRequest', { request_id: 'act-request-1', domain_epoch: 1, action: { type: 'dance' } });
    expectInvalid('ActRequest', { request_id: 'act-request-1', domain_epoch: 1 });
    expectInvalid('Action', { type: 'say' });
    expectInvalid('Action', { type: 'buy', sku: 'coffee', qty: 10 });
    expectInvalid('Action', { type: 'consume' });
    expectInvalid('Action', { type: 'open_table', game: 'chess' });
    expectInvalid('Action', { type: 'game_act' });
    for (const [i, badGameAct] of [
      { type: 'game_act', input: {} },
      { type: 'game_act', input: {}, move: 'challenge' },
      { type: 'game_act', input: { action: ' ' } },
      { type: 'game_act', input: { action: 'game_act' } },
      { type: 'game_act', input: { action: ' game_act ' } },
      { type: 'game_act', input: { game_action: ' ', action: 'challenge' } },
      { type: 'game_act', move: '   ' },
      { type: 'game_act', action: 'game_act' },
    ].entries()) {
      expectInvalid('Action', badGameAct);
      expectInvalid('ActRequest', { request_id: `bad-game-act-${i}`, domain_epoch: 1, action: badGameAct });
    }
    expectInvalid('Action', { type: 'auction_bid' });
    expectInvalid('Action', { type: 'auction_bid', yen: 0 });
  });

  it('outbox 记录', () => {
    const k2 = t.kernel('claire');
    k2.depart({ yen: 3000, to: 'hiyorizaka:ekimae-plaza' });
    t.run(30 * MIN);
    const recs = readOutbox(t.c, 0, 200).records as any[];
    const progress = recs.find((r) => r.kind === 'visit_progress' && r.payload.phase === 'boarded' && r.visit_id === k2.visitId) ?? recs.find((r) => r.kind === 'visit_progress');
    expectValid('OutboxRecord', progress);
    expectInvalid('OutboxRecord', { ...progress, kind: 'weather_report' });
    expectInvalid('OutboxRecord', { ...progress, kind: 'purchase' });
    expectInvalid('OutboxRecord', { ...progress, seq: 'one' });
    const noRecordId = clone(progress);
    delete noRecordId.record_id;
    expectInvalid('OutboxRecord', noRecordId);
    expectInvalid('OutboxRecord', { ...progress, payload: { ...progress.payload, phase: 'teleported' } });
    const noActor = clone(progress);
    delete noActor.payload.actor_id;
    expectInvalid('OutboxRecord', noActor);
    // boarded 一定要有票价
    const boarded = recs.find((r) => r.kind === 'visit_progress' && r.payload.phase === 'boarded');
    if (boarded) {
      expectValid('OutboxRecord', boarded);
      const noFare = clone(boarded);
      delete noFare.payload.fare_yen;
      expectInvalid('OutboxRecord', noFare);
    }
    const wake = recs.find((r) => r.kind === 'decision_wake');
    expectValid('OutboxRecord', wake);
    expectInvalid('OutboxRecord', { ...wake, payload: { ...wake.payload, reason: 'boredom' } });
    expectInvalid('OutboxPage', { records: [{ ...progress, kind: 'nope' }], next_after: 1, more: false });
    expectInvalid('OutboxPage', { records: [], next_after: -1, more: false });
  });

  it('失败响应和状态枚举', () => {
    expectValid('Error', new CityError('CONFLICT', 'x', 'request_conflict').toJSON());
    expectInvalid('Error', { error: 'TEAPOT', message: 'x' });
    expectInvalid('Error', { error: 'CONFLICT' });
    expectInvalid('VisitState', 'finished');
    expectInvalid('Settlement', { settlement_id: 's' });
    expectInvalid('WeatherSnapshot', { area: 'osaka' });
  });

  it('V2.0b：ActionDo、OutboxActivityDone、OutboxErrandCompleted、VisitPlan.errand / handover、Settlement.purchases 正反例', () => {
    // ActionDo 正反例
    expectValid('Action', { type: 'do', activity: 'onsen' });
    expectValid('Action', { type: 'do', activity: 'reading', minutes: 1 });
    expectValid('Action', { type: 'do', activity: 'stroll', minutes: 240 });
    expectValid('ActRequest', { request_id: 'act-do-0001', domain_epoch: 1, action: { type: 'do', activity: 'onsen', minutes: 60 } });
    for (const badDo of [
      { type: 'do' },
      { type: 'do', activity: '' },
      { type: 'do', activity: 'onsen', minutes: 0 },
      { type: 'do', activity: 'onsen', minutes: 241 },
      { type: 'do', activity: 'onsen', minutes: 30.5 },
    ]) {
      expectInvalid('Action', badDo);
    }

    // VisitPlan.handover / station_dwell_minutes / errand（含 PrepareRequest.plan）正反例
    const basePlan = {
      destination: 'hiyorizaka:station',
      start_at_ms: 1_794_900_000_000,
      return_by_ms: 1_794_910_000_000,
    };
    expectValid('VisitPlan', { ...basePlan, handover: 'house' });
    expectValid('VisitPlan', { ...basePlan, handover: 'depart_station', station_dwell_minutes: 0 });
    expectValid('VisitPlan', { ...basePlan, handover: 'arrive_station', station_dwell_minutes: 30 });
    const goodErrandPlan = {
      ...basePlan,
      destination: 'hiyorizaka:supermarket',
      errand: {
        kind: 'grocery',
        payer: 'house',
        items: [
          { item: 'egg', qty: 12 },
          { item: 'black_tea', qty: 20 },
        ],
        stay_minutes: 15,
        auto_return: true,
      },
    };
    expectValid('VisitPlan', goodErrandPlan);
    expectValid('PrepareRequest', { ...prep, plan: goodErrandPlan });
    expectValid('VisitPlan', { ...basePlan, destination: 'hiyorizaka:supermarket', errand: { kind: 'grocery', items: [{ item: 'milk', qty: 1 }] } });

    expectInvalid('VisitPlan', { ...basePlan, handover: 'teleport' });
    expectInvalid('VisitPlan', { ...basePlan, handover: 'depart_station', station_dwell_minutes: -1 });
    expectInvalid('VisitPlan', { ...basePlan, handover: 'depart_station', station_dwell_minutes: 31 });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'shopping', items: [{ item: 'egg', qty: 1 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', items: [] } });
    expectInvalid('VisitPlan', {
      ...basePlan,
      errand: { kind: 'grocery', items: Array.from({ length: 31 }, (_, i) => ({ item: `item_${i}`, qty: 1 })) },
    });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', items: [{ item: '', qty: 1 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', items: [{ item: 'egg', qty: 0 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', items: [{ item: 'egg', qty: 100 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', payer: 'stranger', items: [{ item: 'egg', qty: 1 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', stay_minutes: -1, items: [{ item: 'egg', qty: 1 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', stay_minutes: 121, items: [{ item: 'egg', qty: 1 }] } });
    expectInvalid('VisitPlan', { ...basePlan, errand: { kind: 'grocery', auto_return: 'yes', items: [{ item: 'egg', qty: 1 }] } });
    expectInvalid('PrepareRequest', { ...prep, plan: { ...basePlan, handover: 'invalid_mode' } });

    // OutboxActivityDone 正反例
    const actDoneRec = {
      seq: 20,
      visit_id: 'v-nia-act-1',
      kind: 'activity_done',
      record_id: 'v-nia-act-1:e3',
      occurred_at_ms: 1_794_901_000_000,
      payload: {
        actor_id: 'nia',
        activity_id: 'act_001',
        activity: 'onsen',
        label: '泡澡',
        place: 'hiyorizaka:sento',
        place_name: '钱汤「日和汤」',
        minutes: 60,
        paid_yen: 520,
      },
    };
    expectValid('OutboxRecord', actDoneRec);
    const actDoneFree = clone(actDoneRec) as any;
    delete actDoneFree.payload.paid_yen;
    expectValid('OutboxRecord', actDoneFree);
    for (const key of ['actor_id', 'activity_id', 'activity', 'label', 'place', 'place_name', 'minutes']) {
      const bad = clone(actDoneRec) as any;
      delete bad.payload[key];
      expectInvalid('OutboxRecord', bad);
    }
    expectInvalid('OutboxRecord', { ...actDoneRec, payload: { ...actDoneRec.payload, minutes: 0 } });
    expectInvalid('OutboxRecord', { ...actDoneRec, payload: { ...actDoneRec.payload, minutes: 241 } });
    expectInvalid('OutboxRecord', { ...actDoneRec, payload: { ...actDoneRec.payload, paid_yen: -1 } });

    // OutboxErrandCompleted 正反例
    const errandRec = {
      seq: 21,
      visit_id: 'v-nia-errand-1',
      kind: 'errand_completed',
      record_id: 'v-nia-errand-1:e4',
      occurred_at_ms: 1_794_902_000_000,
      payload: {
        actor_id: 'nia',
        status: 'completed',
        place: 'hiyorizaka:supermarket',
        payer: 'house',
        items: [
          {
            receipt_id: 'rcpt_001',
            order_id: 'ord_001',
            item_key: 'ord_001:0',
            line_index: 0,
            engine_item_id: 'itm_001',
            sku: 'egg',
            type: 'egg',
            requested_qty: 12,
            qty: 12,
            unit_price_yen: 32,
            total_yen: 384,
            kernel: { kind: 'ingredient', item: 'egg' },
            ingredient_id: 'egg',
          },
        ],
        missing: [],
        pending: [],
        paid_yen: 384,
        purse_yen: 4616,
      },
    };
    expectValid('OutboxRecord', errandRec);
    expectValid('OutboxRecord', {
      ...errandRec,
      payload: {
        actor_id: 'nia',
        status: 'diverted',
        place: 'hiyorizaka:station',
        reason: 'place_closed',
        items: [],
        missing: [{ item: 'egg', qty: 12, reason: 'place_closed' }],
        pending: [],
        paid_yen: 0,
        purse_yen: 5000,
      },
    });
    for (const key of ['actor_id', 'status', 'place', 'items', 'missing', 'pending', 'paid_yen', 'purse_yen']) {
      const bad = clone(errandRec) as any;
      delete bad.payload[key];
      expectInvalid('OutboxRecord', bad);
    }
    expectInvalid('OutboxRecord', { ...errandRec, payload: { ...errandRec.payload, status: 'cancelled' } });
    expectInvalid('OutboxRecord', { ...errandRec, payload: { ...errandRec.payload, payer: 'other' } });
    expectInvalid('OutboxRecord', { ...errandRec, payload: { ...errandRec.payload, paid_yen: -10 } });

    // Settlement.purchases 正反例
    const settlementWithPurchases = {
      settlement_id: 'set_v20b_1',
      visit_id: 'v-nia-errand-1',
      actor_id: 'nia',
      cutoff_seq: 21,
      carry_yen: 5000,
      purse_final_yen: 4616,
      items: [
        { engine_item_id: 'itm_001', origin_ref: null, type: 'egg', qty: 12, fate: 'back', kernel: { kind: 'ingredient', item: 'egg' } },
      ],
      consumed: [],
      given: [],
      pending: [],
      spend_summary: [{ what: '鸡蛋', yen: -384 }],
      purchases: [
        {
          order_id: 'ord_001',
          receipt_id: 'rcpt_001',
          item_key: 'ord_001:0',
          engine_item_id: 'itm_001',
          place: 'hiyorizaka:supermarket',
          sku: 'egg',
          type: 'egg',
          qty: 12,
          yen: 384,
          kernel: { kind: 'ingredient', item: 'egg' },
          ingredient_id: 'egg',
        },
        {
          order_id: 'ord_002',
          receipt_id: 'rcpt_002',
          item_key: 'ord_002:0',
          engine_item_id: null,
          place: 'hiyorizaka:supermarket',
          sku: 'milk',
          type: 'milk',
          qty: 1,
          yen: 260,
        },
      ],
      settled_at_ms: 1_794_903_000_000,
    };
    expectValid('Settlement', settlementWithPurchases);
    for (const key of ['order_id', 'receipt_id', 'item_key', 'engine_item_id', 'place', 'sku', 'type', 'qty', 'yen']) {
      const bad = clone(settlementWithPurchases) as any;
      delete bad.purchases[0][key];
      expectInvalid('Settlement', bad);
    }
    expectInvalid('Settlement', {
      ...settlementWithPurchases,
      purchases: [{ ...settlementWithPurchases.purchases[0], qty: 0 }],
    });
    expectInvalid('Settlement', {
      ...settlementWithPurchases,
      purchases: [{ ...settlementWithPurchases.purchases[0], yen: -1 }],
    });

    // OutboxOrderCompleted（关单后家用差事未决订单确认成功补结算事件）正反例
    const orderCompletedRec = {
      seq: 22,
      visit_id: 'v-nia-errand-1',
      kind: 'order_completed',
      record_id: 'v-nia-errand-1:order_completed:ord_009',
      occurred_at_ms: 1_794_904_000_000,
      payload: {
        actor_id: 'nia',
        order_id: 'ord_009',
        receipt_id: 'rcpt_009',
        item_key: 'ord_009:1',
        engine_item_id: 'it_009',
        line_index: 1,
        place: 'hiyorizaka:supermarket',
        sku: 'milk',
        type: 'milk',
        ingredient_id: 'milk',
        kernel: { kind: 'ingredient', item: 'milk' },
        qty: 2,
        yen: 520,
        unit_price_yen: 260,
        errand: true,
        payer: 'house',
        all_pending_cleared: true,
      },
    };
    expectValid('OutboxRecord', orderCompletedRec);
    for (const key of ['actor_id', 'order_id', 'receipt_id', 'item_key', 'place', 'sku', 'type', 'ingredient_id', 'qty', 'yen', 'errand', 'payer', 'all_pending_cleared']) {
      const bad = clone(orderCompletedRec) as any;
      delete bad.payload[key];
      expectInvalid('OutboxRecord', bad);
    }
    expectInvalid('OutboxRecord', { ...orderCompletedRec, payload: { ...orderCompletedRec.payload, qty: 0 } });
    expectInvalid('OutboxRecord', { ...orderCompletedRec, payload: { ...orderCompletedRec.payload, yen: -1 } });
    expectInvalid('OutboxRecord', { ...orderCompletedRec, payload: { ...orderCompletedRec.payload, errand: false } });
    expectInvalid('OutboxRecord', { ...orderCompletedRec, payload: { ...orderCompletedRec.payload, payer: 'self' } });
    expectInvalid('OutboxRecord', { ...orderCompletedRec, payload: { ...orderCompletedRec.payload, all_pending_cleared: 'yes' } });

    // OutboxOrderResolved（关单后非家用/自费未决订单确认成功终态通知事件：内核只收口、不入库）正反例
    const orderResolvedRec = {
      seq: 23,
      visit_id: 'v-nia-leisure-1',
      kind: 'order_resolved',
      record_id: 'v-nia-leisure-1:order_resolved:ord_010',
      occurred_at_ms: 1_794_905_000_000,
      payload: {
        actor_id: 'nia',
        order_id: 'ord_010',
        receipt_id: 'rcpt_010',
        item_key: 'ord_010:0',
        engine_item_id: 'it_010',
        line_index: 0,
        outcome: 'completed',
        delivery: 'locker',
        place: 'hiyorizaka:supermarket',
        sku: 'milk',
        type: 'milk',
        qty: 2,
        yen: 520,
        all_pending_cleared: true,
      },
    };
    expectValid('OutboxRecord', orderResolvedRec);
    const orderResolvedDisposed = clone(orderResolvedRec) as any;
    delete orderResolvedDisposed.payload.line_index;
    orderResolvedDisposed.payload.delivery = 'disposed';
    orderResolvedDisposed.payload.place = 'hiyorizaka:cafe';
    orderResolvedDisposed.payload.sku = 'coffee';
    orderResolvedDisposed.payload.type = 'coffee';
    orderResolvedDisposed.payload.qty = 1;
    orderResolvedDisposed.payload.yen = 480;
    orderResolvedDisposed.payload.all_pending_cleared = false;
    expectValid('OutboxRecord', orderResolvedDisposed);
    for (const key of ['actor_id', 'order_id', 'receipt_id', 'item_key', 'outcome', 'delivery', 'place', 'sku', 'type', 'qty', 'yen', 'all_pending_cleared']) {
      const bad = clone(orderResolvedRec) as any;
      delete bad.payload[key];
      expectInvalid('OutboxRecord', bad);
    }
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, outcome: 'failed' } });
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, delivery: 'returned' } });
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, delivery: 'fridge' } });
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, qty: 0 } });
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, yen: -1 } });
    expectInvalid('OutboxRecord', { ...orderResolvedRec, payload: { ...orderResolvedRec.payload, all_pending_cleared: 'yes' } });
  });

  it('V2.0d：主人邀约 /owner/*、PrepareRequest & VisitPlan.owner_date_id、OwnerDatesReconcileSummary 正反例', () => {
    // PrepareRequest & VisitPlan 可选 owner_date_id 正反例
    const basePlan = {
      destination: 'hiyorizaka:kappo-mizune',
      start_at_ms: 1_796_370_000_000,
      return_by_ms: 1_796_390_000_000,
    };
    expectValid('VisitPlan', { ...basePlan, owner_date_id: 'odate_001' });
    expectValid('PrepareRequest', { ...prep, owner_date_id: 'odate_001', plan: { ...basePlan, owner_date_id: 'odate_001' } });
    expectInvalid('VisitPlan', { ...basePlan, owner_date_id: '' });
    expectInvalid('VisitPlan', { ...basePlan, owner_date_id: 'x'.repeat(121) });
    expectInvalid('VisitPlan', { ...basePlan, owner_date_id: 123 });
    expectInvalid('PrepareRequest', { ...prep, owner_date_id: '' });
    expectInvalid('PrepareRequest', { ...prep, owner_date_id: 'x'.repeat(121) });

    // OwnerPrincipalRequest / OwnerPrincipalResponse 正反例
    const principalReq = {
      request_id: 'owner-principal-0001',
      display_name: '旅伴',
      resident_ids: ['nia', 'claire'],
    };
    expectValid('OwnerPrincipalRequest', principalReq);
    expectValid('OwnerPrincipalRequest', { ...principalReq, subject: 'house', owner_id: 'res_owner_1', payload_hash: 'a'.repeat(64) });
    expectInvalid('OwnerPrincipalRequest', { ...principalReq, request_id: 'short' });
    expectInvalid('OwnerPrincipalRequest', { ...principalReq, display_name: '' });
    expectInvalid('OwnerPrincipalRequest', { ...principalReq, display_name: '字'.repeat(25) });
    expectInvalid('OwnerPrincipalRequest', { ...principalReq, resident_ids: [] });
    expectInvalid('OwnerPrincipalRequest', { ...principalReq, resident_ids: ['nia', 'nia'] });

    const principalRes = {
      request_id: 'owner-principal-0001',
      owner_id: 'res_owner_1',
      principal_id: 'pri_owner_1',
      display_name: '旅伴',
      resident_ids: ['nia', 'claire'],
      linked_resident_ids: ['nia', 'claire'],
      balance_yen: 0,
      created: true,
    };
    expectValid('OwnerPrincipalResponse', principalRes);
    expectValid('OwnerPrincipalResponse', { ...principalRes, replayed: true });
    expectInvalid('OwnerPrincipalResponse', { ...principalRes, replayed: false });
    expectInvalid('OwnerPrincipalResponse', { ...principalRes, extra: 1 });
    const noOwnerId = clone(principalRes) as any;
    delete noOwnerId.owner_id;
    expectInvalid('OwnerPrincipalResponse', noOwnerId);

    // OwnerWalletResponse / OwnerWalletTopupRequest / OwnerWalletTopupResponse 正反例
    const walletRes = {
      owner_id: 'res_owner_1',
      display_name: '旅伴',
      balance_yen: 50_000,
      held_yen: 0,
      available_yen: 50_000,
      linked_resident_ids: ['nia'],
    };
    expectValid('OwnerWalletResponse', walletRes);
    expectInvalid('OwnerWalletResponse', { ...walletRes, balance_yen: 12.5 });
    expectInvalid('OwnerWalletResponse', { ...walletRes, extra: true });

    const topupReq = { request_id: 'owner-topup-0001', amount: 50_000 };
    expectValid('OwnerWalletTopupRequest', topupReq);
    expectValid('OwnerWalletTopupRequest', { ...topupReq, owner_id: 'res_owner_1', payload_hash: 'b'.repeat(64) });
    expectInvalid('OwnerWalletTopupRequest', { ...topupReq, amount: 0 });
    expectInvalid('OwnerWalletTopupRequest', { ...topupReq, amount: -100 });
    expectInvalid('OwnerWalletTopupRequest', { ...topupReq, amount: 100_000_001 });
    expectInvalid('OwnerWalletTopupRequest', { ...topupReq, amount: 100.5 });

    const topupRes = {
      request_id: 'owner-topup-0001',
      owner_id: 'res_owner_1',
      amount_yen: 50_000,
      balance_yen: 50_000,
      available_yen: 50_000,
    };
    expectValid('OwnerWalletTopupResponse', topupRes);
    expectValid('OwnerWalletTopupResponse', { ...topupRes, replayed: true });
    expectInvalid('OwnerWalletTopupResponse', { ...topupRes, replayed: false });
    expectInvalid('OwnerWalletTopupResponse', { ...topupRes, extra: 'x' });

    // OwnerVenuesResponse / OwnerVenue / OwnerVenueCourse / OwnerVenueSlot 正反例
    const venuesRes = {
      enabled: true as const,
      date: '2026-12-04',
      at_ms: 1_796_342_400_000,
      venues: [
        {
          place_id: 'hiyorizaka:kappo-mizune',
          name: '割烹「水音」',
          area: 'hiyorizaka',
          neighborhood: 'hiyorizaka:fukogawa',
          hours: { open: '17:00', close: '22:30' },
          open: true,
          private_rooms: 6,
          courses: [
            { id: 'mizune_a', name: '水音·旬彩怀石', price_yen: 9000, total_two_yen: 18000, duration_minutes: 120 },
          ],
          slots: [
            {
              time: '18:00',
              start_at_ms: 1_796_374_800_000,
              start_at: '2026-12-04T18:00:00+09:00',
              available_rooms: 6,
              total_rooms: 6,
              bookable: true,
            },
          ],
        },
      ],
    };
    expectValid('OwnerVenuesResponse', venuesRes);
    expectInvalid('OwnerVenuesResponse', { ...venuesRes, enabled: false });
    expectInvalid('OwnerVenuesResponse', { ...venuesRes, date: '2026/12/04' });
    expectInvalid('OwnerVenue', { ...venuesRes.venues[0], area: 'Invalid_Area' });
    expectInvalid('OwnerVenue', { ...venuesRes.venues[0], private_rooms: 0 });
    expectInvalid('OwnerVenueCourse', { ...venuesRes.venues[0]!.courses[0], duration_minutes: 0 });
    expectInvalid('OwnerVenueSlot', { ...venuesRes.venues[0]!.slots[0], time: '18:0' });
    expectInvalid('OwnerVenueSlot', { ...venuesRes.venues[0]!.slots[0], start_at: '2026-12-04T18:00:00' });
    expectInvalid('OwnerVenueSlot', { ...venuesRes.venues[0]!.slots[0], available_rooms: -1 });
    expectInvalid('OwnerVenueSlot', { ...venuesRes.venues[0]!.slots[0], total_rooms: 0 });

    // OwnerReservation* 请求与详情正反例
    const resvCreateReq = {
      request_id: 'owner-resv-0001',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      place_id: 'hiyorizaka:kappo-mizune',
      course: 'mizune_a',
      start_at: '2026-12-04T18:00:00+09:00',
      hold_until: 1_796_370_000_000,
    };
    expectValid('OwnerReservationCreateRequest', resvCreateReq);
    expectValid('OwnerReservationCreateRequest', { ...resvCreateReq, start_at: 1_796_374_800_000, hold_until: '2026-12-04T17:00:00+09:00', owner_date_id: 'odate_001' });
    expectInvalid('OwnerReservationCreateRequest', { ...resvCreateReq, start_at: 0 });
    expectInvalid('OwnerReservationCreateRequest', { ...resvCreateReq, course: '' });
    expectInvalid('OwnerReservationCreateRequest', { ...resvCreateReq, owner_date_id: 'x'.repeat(121) });

    expectValid('OwnerReservationConfirmRequest', {});
    expectValid('OwnerReservationConfirmRequest', { request_id: 'owner-conf-0001', owner_date_id: 'odate_001' });
    expectInvalid('OwnerReservationConfirmRequest', { request_id: 'bad' });
    expectInvalid('OwnerReservationConfirmRequest', { owner_date_id: '' });

    expectValid('OwnerReservationCancelRequest', { by: 'owner' });
    expectValid('OwnerReservationCancelRequest', { by: 'resident', reason: '临时有事', request_id: 'owner-canc-0001' });
    expectInvalid('OwnerReservationCancelRequest', {});
    expectInvalid('OwnerReservationCancelRequest', { by: '' });
    expectInvalid('OwnerReservationCancelRequest', { by: 'x'.repeat(41) });

    expectValid('OwnerReservationActionRequest', {});
    expectValid('OwnerReservationActionRequest', { request_id: 'owner-arr-0001', payload_hash: 'c'.repeat(64) });
    expectInvalid('OwnerReservationActionRequest', { request_id: 'short' });

    const resvDetail = {
      reservation_id: 'rsv_001',
      request_id: 'owner-resv-0001',
      owner_date_id: 'odate_001',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      engine_resident_id: 'res_nia',
      place_id: 'hiyorizaka:kappo-mizune',
      room_number: 1,
      room_place_id: 'hiyorizaka:kappo-mizune:room-1',
      course: 'mizune_a',
      course_name: '水音·旬彩怀石',
      course_price_yen: 9000,
      duration_minutes: 120,
      start_at: 1_796_374_800_000,
      end_at: 1_796_382_000_000,
      hold_until: 1_796_370_000_000,
      status: 'held',
      cancel_by: null,
      cancel_reason: null,
      absent: null,
      owner_arrived_at: null,
      resident_arrived_at: null,
      kept_at: null,
      settled_at: null,
      settled_total_yen: null,
      created_at: 1_796_360_000_000,
      updated_at: 1_796_360_000_000,
    };
    expectValid('OwnerReservationDetail', resvDetail);
    expectValid('OwnerReservationDetail', { ...resvDetail, status: 'missed', absent: 'resident' });
    expectValid('OwnerReservationDetail', {
      ...resvDetail,
      status: 'settled',
      owner_arrived_at: 1_796_374_500_000,
      resident_arrived_at: 1_796_374_600_000,
      kept_at: 1_796_374_600_000,
      settled_at: 1_796_382_000_000,
      settled_total_yen: 18_000,
      replayed: true,
    });
    expectInvalid('OwnerReservationDetail', { ...resvDetail, status: 'expired' });
    expectInvalid('OwnerReservationDetail', { ...resvDetail, absent: 'stranger' });
    expectInvalid('OwnerReservationDetail', { ...resvDetail, room_number: 0 });
    expectInvalid('OwnerReservationDetail', { ...resvDetail, replayed: false });
    expectInvalid('OwnerReservationDetail', { ...resvDetail, extra: 1 });
    for (const key of ['reservation_id', 'owner_date_id', 'room_place_id', 'status', 'absent', 'settled_total_yen']) {
      const bad = clone(resvDetail) as any;
      delete bad[key];
      expectInvalid('OwnerReservationDetail', bad);
    }

    // OwnerGiftCreateRequest / OwnerGiftReceipt 正反例
    const giftReq = {
      request_id: 'owner-gift-0001',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      item: 'gift_bouquet',
      note: '辛苦啦',
      deliver: 'in_person',
    };
    expectValid('OwnerGiftCreateRequest', giftReq);
    expectValid('OwnerGiftCreateRequest', { ...giftReq, deliver: 'next_hour', note: '' });
    expectInvalid('OwnerGiftCreateRequest', { ...giftReq, deliver: 'mail' });
    expectInvalid('OwnerGiftCreateRequest', { ...giftReq, item: '' });
    expectInvalid('OwnerGiftCreateRequest', { ...giftReq, note: '字'.repeat(201) });

    const giftReceipt = {
      gift_id: 'gft_001',
      request_id: 'owner-gift-0001',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      engine_resident_id: 'res_nia',
      item: 'gift_bouquet',
      item_name: '花束',
      note: '辛苦啦',
      price_yen: 6000,
      deliver: 'in_person',
      status: 'delivered',
      deliver_at: 1_796_374_800_000,
      created_at: 1_796_374_800_000,
      delivered_at: 1_796_374_800_000,
      reservation_id: 'rsv_001',
      engine_item_id: 'it_gift_1',
    };
    expectValid('OwnerGiftReceipt', giftReceipt);
    const giftPending = clone(giftReceipt) as any;
    delete giftPending.engine_item_id;
    giftPending.deliver = 'next_hour';
    giftPending.status = 'pending';
    giftPending.delivered_at = null;
    giftPending.reservation_id = null;
    expectValid('OwnerGiftReceipt', giftPending);
    expectValid('OwnerGiftReceipt', { ...giftPending, replayed: true });
    expectInvalid('OwnerGiftReceipt', { ...giftReceipt, status: 'cancelled' });
    expectInvalid('OwnerGiftReceipt', { ...giftReceipt, deliver: 'instant' });
    expectInvalid('OwnerGiftReceipt', { ...giftReceipt, replayed: false });
    expectInvalid('OwnerGiftReceipt', { ...giftReceipt, extra: true });

    // OwnerDatesReconcileSummary & ReconcileResponse.owner_dates 正反例
    const ownerDatesSummary = {
      topup_count: 1,
      topup_yen: 50_000,
      settled_dates: 1,
      settled_yen: 18_000,
      gift_orders: 1,
      gift_yen: 6000,
      owner_balance_yen: 26_000,
    };
    expectValid('OwnerDatesReconcileSummary', ownerDatesSummary);
    expectValid('ReconcileResponse', { reports: [], owner_dates: ownerDatesSummary });
    expectInvalid('OwnerDatesReconcileSummary', { ...ownerDatesSummary, topup_count: -1 });
    expectInvalid('OwnerDatesReconcileSummary', { ...ownerDatesSummary, settled_dates: -1 });
    expectInvalid('OwnerDatesReconcileSummary', { ...ownerDatesSummary, gift_orders: -1 });
    expectInvalid('OwnerDatesReconcileSummary', { ...ownerDatesSummary, extra: 0 });
    const missingBal = clone(ownerDatesSummary) as any;
    delete missingBal.owner_balance_yen;
    expectInvalid('OwnerDatesReconcileSummary', missingBal);

    // V2.2 栖光馆门前：HousePresenceUpdateRequest / HousePresenceResponse / HouseInboxDoorKnockPayload / HouseInboxDoorNotePayload 正反例
    const presReq = {
      members: [{ actor_id: 'nia', at_home: true }],
      quiet_until_ms: 1_796_374_800_000,
      doorplate_note: '今天在家烤饼干',
    };
    expectValid('HousePresenceUpdateRequest', presReq);
    expectValid('HousePresenceUpdateRequest', { members: [{ actor_id: 'nia', at_home: false }], quiet_until_ms: null });
    expectInvalid('HousePresenceUpdateRequest', { members: [{ actor_id: 'nia', at_home: 'yes' }] });
    expectInvalid('HousePresenceUpdateRequest', { members: [], doorplate_note: '字'.repeat(41) });
    expectInvalid('HousePresenceUpdateRequest', { members: [], extra: true });

    const presResp = {
      enabled: true,
      at_ms: 1_796_374_800_000,
      members: [{ actor_id: 'nia', name: '妮娅', at_home: true, updated_at_ms: 1_796_374_800_000 }],
      quiet_until_ms: null,
      doorplate_note: '',
    };
    expectValid('HousePresenceResponse', presResp);
    expectInvalid('HousePresenceResponse', { ...presResp, extra: 1 });

    const knockPayload = {
      event_id: 'dk_001',
      handle: 'dk_001',
      visitor_name: '访客甲',
      place_id: 'hiyorizaka:seikokan-door',
      place_name: '栖光馆门前',
      quiet_hours: false,
      untrusted: true,
    };
    expectValid('HouseInboxDoorKnockPayload', knockPayload);
    // 外人载荷严禁带内部 resident_id / principal_id
    expectInvalid('HouseInboxDoorKnockPayload', { ...knockPayload, resident_id: 'res_secret' });
    expectInvalid('HouseInboxDoorKnockPayload', { ...knockPayload, principal_id: 'pr_secret' });

    const notePayload = {
      note_id: 'dn_001',
      handle: 'dn_001',
      visitor_name: '访客甲',
      place_id: 'hiyorizaka:seikokan-door',
      place_name: '栖光馆门前',
      excerpt: '路过打个招呼',
      body: '路过打个招呼',
      untrusted: true,
    };
    expectValid('HouseInboxDoorNotePayload', notePayload);
    expectInvalid('HouseInboxDoorNotePayload', { ...notePayload, resident_id: 'res_secret' });
    expectInvalid('HouseInboxDoorNotePayload', { ...notePayload, principal_id: 'pr_secret' });
    expectInvalid('HouseInboxDoorNotePayload', { ...notePayload, body: '字'.repeat(121) });

    // V2.5 室友交单 house_inbox 回执载荷（严禁带 resident_id / principal_id）
    const commissionDeliveredPayload = {
      delivery_id: 'dlv_001',
      cause_key: 'deliver:dlv_001',
      actor_id: 'nia',
      recipient_actor_id: 'nia',
      recipient_name: '妮娅',
      visit_id: 'v-nia-1',
      order_code: 'COM-1216-01',
      title: '展厅手绘明信片补货',
      place_id: 'ryokogai:ryokobou-gallery',
      place_name: '棱光坊画廊副馆',
      item_type: 'hand_painted_postcard',
      item_name: '手绘明信片',
      qty: 1,
      reward_yen: 540,
      summary: '在棱光坊画廊副馆交付委托「展厅手绘明信片补货」（+540 空币）：送交 手绘明信片×1，报酬已入钱包。',
      delivered_at_ms: 1765864800000,
      untrusted: false,
    };
    expectValid('HouseInboxCommissionDeliveredPayload', commissionDeliveredPayload);
    expectInvalid('HouseInboxCommissionDeliveredPayload', { ...commissionDeliveredPayload, resident_id: 'res_secret' });
    expectInvalid('HouseInboxCommissionDeliveredPayload', { ...commissionDeliveredPayload, principal_id: 'pr_secret' });
    expectInvalid('HouseInboxCommissionDeliveredPayload', { ...commissionDeliveredPayload, untrusted: true });
    expectInvalid('HouseInboxCommissionDeliveredPayload', { ...commissionDeliveredPayload, reward_yen: 0 });

    // V2.6 室友邀约 house_inbox 载荷与桥接邀约动作正反例（严禁带 resident_id / principal_id，固定 untrusted: true）
    const appointmentPayload = {
      appointment_id: 'apt_001',
      event: 'proposed',
      status: 'proposed',
      actor_id: 'nia',
      recipient_actor_id: 'nia',
      role: 'invitee',
      counterpart_name: '外来友邻',
      counterpart_origin: 'external',
      counterpart_handle: 'acq_abc12345',
      place_id: 'ryokogai:boardgame-chaya',
      place_name: '桌游茶屋「路地裏」',
      scheduled_at_ms: 1765882800000,
      window_start_at_ms: 1765881900000,
      window_end_at_ms: 1765884600000,
      at_ms: 1765875600000,
      untrusted: true,
    };
    expectValid('HouseInboxAppointmentPayload', appointmentPayload);
    expectValid('HouseInboxAppointmentPayload', { ...appointmentPayload, event: 'cancelled', status: 'cancelled', cancel_reason: 'resident_deleted' });
    expectInvalid('HouseInboxAppointmentPayload', { ...appointmentPayload, resident_id: 'res_secret' });
    expectInvalid('HouseInboxAppointmentPayload', { ...appointmentPayload, principal_id: 'pr_secret' });
    expectInvalid('HouseInboxAppointmentPayload', { ...appointmentPayload, untrusted: false });
    expectInvalid('HouseInboxAppointmentPayload', { ...appointmentPayload, counterpart_handle: 'res_bad' });

    expectValid('Action', { type: 'propose_meet', to: 'acq_abc12345', place: 'ryokogai:boardgame-chaya', at_ms: 1765882800000 });
    expectInvalid('Action', { type: 'propose_meet', to: 'acq_abc12345', place: 'ryokogai:boardgame-chaya', at_ms: 1765882800000, note: '附言' });
    expectValid('Action', { type: 'accept_meet', appointment_id: 'apt_001' });
    expectValid('Action', { type: 'decline_meet', appointment_id: 'apt_001' });
    expectValid('Action', { type: 'cancel_meet', appointment_id: 'apt_001' });
    expectInvalid('Action', { type: 'accept_meet' });

    // ActionLook / ActionKnock / ActionLeaveNote / ActionFileReport 正反例
    expectValid('Action', { type: 'look', home: 'ryokogai:home:tomoshibi-201' });
    expectValid('Action', { type: 'knock', home: 'ryokogai:home:tomoshibi-201' });
    expectValid('Action', { type: 'leave_note', home: 'ryokogai:home:tomoshibi-201', text: '路过问好' });
    expectInvalid('Action', { type: 'leave_note', text: '' });
    expectValid('Action', {
      type: 'file_report',
      target_kind: 'chat_message',
      target_id: '42',
      reason_code: 'ART-201',
      reason_text: '刷屏骚扰',
    });
    expectValid('Action', { type: 'file_report', target_kind: 'ledger_entry', target_id: 10 });
    expectInvalid('Action', { type: 'file_report', target_kind: 'unknown', target_id: '1' });
    expectInvalid('Action', { type: 'file_report', target_kind: 'chat_message', target_id: '' });
    expectInvalid('Action', {
      type: 'file_report',
      target_kind: 'chat_message',
      target_id: '1',
      reason_code: 'ART-999',
    });
    expectValid('Action', { type: 'appeal_case', case_id: 'case_abc', reason: '并无刷屏行为，请求复核' });
    expectValid('Action', { type: 'appeal_case', enforcement_id: 'enf_abc', reason: '请求复核' });
    expectInvalid('Action', { type: 'appeal_case', reason: '缺少目标编号' });
    expectInvalid('Action', { type: 'appeal_case', case_id: 'case_abc', reason: '' });
    expectInvalid('Action', { type: 'appeal_case', case_id: 'case_abc', reason: '字'.repeat(201) });

    // V2.0e 邀约点菜：OwnerVenueMenuItem / OwnerReservationCreateRequest(mode=menu) / OwnerReservationDetail(mode=menu) 正反例
    const menuItem = {
      id: 'mizune_app_chawanmushi',
      name: '海胆松叶蟹茶碗蒸',
      category: 'appetizer',
      price_yen: 1800,
      limited: false,
    };
    expectValid('OwnerVenueMenuItem', menuItem);
    expectInvalid('OwnerVenueMenuItem', { ...menuItem, category: 'soup' });
    expectInvalid('OwnerVenueMenuItem', { ...menuItem, price_yen: 0 });
    expectInvalid('OwnerVenueMenuItem', { ...menuItem, extra: 1 });

    // OwnerVenuesResponse.max_order_yen（仅点菜有效时下发）正反例
    const baseVenuesResp = {
      enabled: true,
      date: '2026-11-18',
      at_ms: 1_796_374_800_000,
      venues: [],
    };
    expectValid('OwnerVenuesResponse', baseVenuesResp);
    expectValid('OwnerVenuesResponse', { ...baseVenuesResp, max_order_yen: 100 });
    expectValid('OwnerVenuesResponse', { ...baseVenuesResp, max_order_yen: 200_000 });
    expectInvalid('OwnerVenuesResponse', { ...baseVenuesResp, max_order_yen: 0 });
    expectInvalid('OwnerVenuesResponse', { ...baseVenuesResp, max_order_yen: -10 });
    expectInvalid('OwnerVenuesResponse', { ...baseVenuesResp, max_order_yen: '100' });

    const menuCreateReq = {
      request_id: 'owner-menu-create-01',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      place_id: 'hiyorizaka:kappo-mizune',
      mode: 'menu',
      items: [{ id: 'mizune_app_chawanmushi', qty: 2 }],
      start_at: 1_796_374_800_000,
      hold_until: 1_796_371_200_000,
    };
    expectValid('OwnerReservationCreateRequest', menuCreateReq);
    expectInvalid('OwnerReservationCreateRequest', { ...menuCreateReq, items: [] });
    expectInvalid('OwnerReservationCreateRequest', { ...menuCreateReq, items: [{ id: 'mizune_app_chawanmushi', qty: 10 }] });
    expectInvalid('OwnerReservationCreateRequest', {
      request_id: 'owner-menu-create-02',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      place_id: 'hiyorizaka:kappo-mizune',
      mode: 'menu',
      start_at: 1_796_374_800_000,
      hold_until: 1_796_371_200_000,
    });

    const menuDetail = {
      reservation_id: 'resv_menu_01',
      request_id: 'owner-menu-create-01',
      owner_date_id: 'od_menu_01',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      engine_resident_id: 'res_nia',
      place_id: 'hiyorizaka:kappo-mizune',
      room_number: 1,
      room_place_id: 'hiyorizaka:kappo-mizune:room-1',
      course: null,
      course_name: null,
      course_price_yen: null,
      mode: 'menu',
      total_yen: 3600,
      per_head_yen: 1800,
      menu_items: [
        {
          id: 'mizune_app_chawanmushi',
          name: '海胆松叶蟹茶碗蒸',
          category: 'appetizer',
          qty: 2,
          unit_price_yen: 1800,
          subtotal_yen: 3600,
          label: '海胆松叶蟹茶碗蒸×2',
        },
      ],
      dish_list: ['海胆松叶蟹茶碗蒸×2'],
      duration_minutes: 120,
      start_at: 1_796_374_800_000,
      end_at: 1_796_382_000_000,
      hold_until: 1_796_371_200_000,
      status: 'held',
      cancel_by: null,
      cancel_reason: null,
      absent: null,
      owner_arrived_at: null,
      resident_arrived_at: null,
      kept_at: null,
      settled_at: null,
      settled_total_yen: null,
      created_at: 1_796_370_000_000,
      updated_at: 1_796_370_000_000,
    };
    expectValid('OwnerReservationDetail', menuDetail);
    expectInvalid('OwnerReservationDetail', { ...menuDetail, mode: 'buffet' });
    expectInvalid('OwnerReservationDetail', { ...menuDetail, total_yen: 0 });

    // V2.0f 到店点菜（mode=at_table）：请求、下单明细、下单响应与零元详情正反例
    const atTableCreateReq = {
      request_id: 'owner-attable-create-01',
      owner_id: 'res_owner_1',
      resident_id: 'nia',
      place_id: 'hiyorizaka:kappo-mizune',
      mode: 'at_table',
      start_at: 1_796_374_800_000,
      hold_until: 1_796_371_200_000,
    };
    expectValid('OwnerReservationCreateRequest', atTableCreateReq);
    expectInvalid('OwnerReservationCreateRequest', { ...atTableCreateReq, course: 'mizune_a' });
    expectInvalid('OwnerReservationCreateRequest', { ...atTableCreateReq, items: [{ id: 'mizune_app_chawanmushi', qty: 1 }] });

    const orderCreateReq = {
      request_id: 'owner-attable-order-01',
      ordered_by: 'owner',
      items: [{ id: 'mizune_app_chawanmushi', qty: 2 }],
    };
    expectValid('OwnerReservationOrderCreateRequest', orderCreateReq);
    expectValid('OwnerReservationOrderCreateRequest', { ...orderCreateReq, ordered_by: 'resident' });
    expectInvalid('OwnerReservationOrderCreateRequest', { ...orderCreateReq, ordered_by: 'guest' });
    expectInvalid('OwnerReservationOrderCreateRequest', { ...orderCreateReq, items: [] });

    const orderLine = {
      seq: 1,
      ordered_by: 'owner',
      item_id: 'mizune_app_chawanmushi',
      name: '海胆松叶蟹茶碗蒸',
      category: 'appetizer',
      qty: 2,
      unit_price_yen: 1800,
      subtotal_yen: 3600,
      label: '海胆松叶蟹茶碗蒸×2',
      created_at: 1_796_375_000_000,
    };
    expectValid('OwnerReservationOrderLine', orderLine);
    expectInvalid('OwnerReservationOrderLine', { ...orderLine, seq: 0 });
    expectInvalid('OwnerReservationOrderLine', { ...orderLine, qty: 10 });

    expectValid('OwnerReservationOrderResponse', {
      request_id: 'owner-attable-order-01',
      reservation_id: 'resv_at_01',
      owner_date_id: 'od_at_01',
      place_id: 'hiyorizaka:kappo-mizune',
      mode: 'at_table',
      ordered_by: 'owner',
      added: [orderLine],
      added_yen: 3600,
      orders: [orderLine],
      dish_list: ['海胆松叶蟹茶碗蒸×2'],
      total_yen: 3600,
      per_head_yen: 1800,
    });

    const atTableDetailZero = {
      ...menuDetail,
      mode: 'at_table',
      total_yen: 0,
      per_head_yen: 0,
      menu_items: [],
      dish_list: [],
      orders: [],
    };
    expectValid('OwnerReservationDetail', atTableDetailZero);
    expectValid('OwnerReservationDetail', {
      ...atTableDetailZero,
      total_yen: 3600,
      per_head_yen: 1800,
      dish_list: ['海胆松叶蟹茶碗蒸×2'],
      orders: [orderLine],
    });
    expectInvalid('OwnerReservationDetail', { ...atTableDetailZero, total_yen: -1 });
  });

  it('V2.5：ActionWork、Settlement.income_summary 与货币面板 schema 校验', () => {
    expectValid('Action', { type: 'work', job: 'hiyorizaka:conbini-stock' });
    expectInvalid('Action', { type: 'work' });
    expectInvalid('Action', { type: 'work', job: '' });

    expectValid('Settlement', {
      settlement_id: 'set_v25_01',
      visit_id: 'v_v25_01',
      actor_id: 'nia',
      cutoff_seq: 12,
      carry_yen: 1000,
      purse_final_yen: 1290,
      funding_mode: 'bridge_legacy',
      payer: 'self',
      items: [],
      consumed: [],
      given: [],
      pending: [],
      spend_summary: [{ what: '饭团', yen: -160 }],
      income_summary: [
        {
          kind: 'work',
          cause_prefix: 'work:',
          what: '打工',
          yen: 450,
          shifts: 1,
          entries: [
            {
              cause_key: 'work:act_01',
              activity_id: 'act_01',
              def_id: 'hiyorizaka:conbini-stock',
              name: '便利店补货与伞架整理',
              place_id: 'hiyorizaka:ekimae-conbini',
              place_name: '便利店「灯笼屋·日和坂站前」',
              yen: 450,
              finished_at_ms: 1795000000000,
            },
          ],
        },
      ],
      settled_at_ms: 1795003600000,
    });

    expectValid('CurrencyDayPanel', {
      date: '2026-11-18',
      issued_yen: 450,
      sunk_yen: 160,
      net_yen: 290,
      tx_count: 2,
      categories: [
        { key: 'work', label: '打工', issued_yen: 450, sunk_yen: 0, net_yen: 450, tx_count: 1 },
        { key: 'shops', label: '商店与餐食', issued_yen: 0, sunk_yen: 160, net_yen: -160, tx_count: 1 },
      ],
      summary_text: '发行与回收：发行 +450 空币 / 回收 -160 空币 / 净 +290 空币（打工 +450 空币、商店与餐食 -160 空币）',
    });
  });
});
