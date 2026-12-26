/**
 * 晴空都城市世界的测试辅助：内存数据库 + 假时钟 + 固定种子 + 一个「假内核客户端」。
 *
 *   const t = makeCity();
 *   const k = t.kernel('nia');                 // 假内核：管她家里的钱、动作权代次、outbox 游标
 *   k.depart({ yen: 20000, items: [COOKIE], to: 'ryokogai:kissa-tomoshibi' });   // prepare + commit
 *   t.run(40 * MIN);                           // 推进时间，到期的行程作业照常结算
 *   k.act({ type: 'buy', sku: 'coffee' });
 *   const b = t.bot('小B');                    // 外部 bot
 */
import { SeededRng } from '../../src/core/rng.js';
import {
  CityError,
  HOUSE_ENTRANCE,
  cityCommand,
  cityPrincipal,
  commitVisit,
  createCity,
  describeVisit,
  enterCity,
  prepareVisit,
  readOutbox,
  releaseVisit,
  requestReturn,
  selfView,
  visitAct,
  abortVisit,
  type BridgeReceipt,
  type CityOptions,
  type CityService,
  type HouseMemberConfig,
  type Settlement,
} from '../../src/city/index.js';
import { FakeClock } from '../helpers.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
/** 2026-11-17 10:00 JST（周二上午，店都开着） */
export const T0 = Date.UTC(2026, 10, 17, 1, 0, 0);

export const HOUSE: HouseMemberConfig[] = [
  { actorId: 'nia', name: '妮娅', bio: '喜欢甜食', qqIds: ['3001'] },
  { actorId: 'claire', name: '克蕾雅', qqIds: ['3002'] },
];

export const COOKIE = { ref: 'res:cookie:1', kernel: { kind: 'food', item: 'cookie' }, qty: 1 };
export const KISSA = 'ryokogai:kissa-tomoshibi';

export interface CityTestOpts {
  clearClosedPlaces?: boolean;
  iceSculpture?: boolean;
  at?: number;
  clock?: FakeClock;
  dbPath?: string;
  seed?: string;
  params?: Record<string, unknown>;
  takeout?: { enabled?: boolean };
  ownerDates?: { enabled?: boolean; menu?: { enabled?: boolean }; atTable?: { enabled?: boolean } };
  capabilityRegistry?: { enabled?: boolean };
  activities?: { enabled?: boolean };
  housing?: CityOptions['housing'];
  wave1?: CityOptions['wave1'];
  expansion?: CityOptions['expansion'];
  transit?: CityOptions['transit'];
  ownerPage?: CityOptions['ownerPage'];
  ownerAccounts?: CityOptions['ownerAccounts'];
  notices?: CityOptions['notices'];
  invites?: CityOptions['invites'];
  transferGuard?: CityOptions['transferGuard'];
  law?: CityOptions['law'];
  civic?: CityOptions['civic'];
  ugc?: CityOptions['ugc'];
  inbox?: CityOptions['inbox'];
  jobs?: CityOptions['jobs'];
  craft?: CityOptions['craft'];
  consignment?: CityOptions['consignment'];
  trade?: CityOptions['trade'];
  calendar?: CityOptions['calendar'];
  appointments?: CityOptions['appointments'];
  treats?: CityOptions['treats'];
  chronicle?: CityOptions['chronicle'];
  finance?: CityOptions['finance'];
  venue?: CityOptions['venue'];
  buffs?: boolean;
  house?: HouseMemberConfig[];
  fetchWeather?: CityOptions['fetchWeather'];
  start?: boolean;
}

export class CityTest {
  private botSeq = 0;
  constructor(
    readonly c: CityService,
    readonly clock: FakeClock,
  ) {}

  /** 测试里一直「在线」的外部 bot（相当于它们一直在 world_wait）：推进时间时替它们续在场 */
  readonly online = new Map<string, { principalId: string }>();

  private keepOnline(): void {
    for (const [residentId, b] of this.online) {
      const r = this.c.mustResident(residentId);
      if (
        !r.in_city ||
        r.owner_paused_at != null ||
        r.lifecycle_status === 'pending_deletion' ||
        r.lifecycle_status === 'deleted' ||
        r.status === 'suspended' ||
        r.status === 'banned'
      ) continue;
      const p = this.c.db.get<any>('SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE principal_id = ?', b.principalId);
      enterCity(this.c, p);
    }
  }

  /** 推进时间：按到期时刻一条一条结算作业（和线上每秒 tick 等价，只是不用真的等）。 */
  run(ms: number): void {
    const target = this.clock.t + ms;
    for (;;) {
      this.keepOnline();
      const next = this.c.db.get<{ due_at: number }>("SELECT MIN(due_at) AS due_at FROM scheduled_jobs WHERE status = 'pending'")?.due_at;
      const step = Math.min(target, this.clock.t + 5 * MIN, next ?? target);
      if (step > this.clock.t) this.clock.t = step;
      this.keepOnline();
      this.c.runDue();
      if (this.clock.t >= target) break;
    }
  }

  kernel(actorId: string): FakeKernel {
    return new FakeKernel(this, actorId);
  }

  /** 一个外部 bot（密钥身份），已经进城。 */
  bot(name: string, opts: { id?: string; entry?: string; stay?: boolean } = {}): Bot {
    const id = opts.id ?? `90${++this.botSeq}`;
    const principal = cityPrincipal(this.c, { id, name }, {});
    const out = enterCity(this.c, principal, { name, ...(opts.entry ? { entry: opts.entry } : {}) });
    if (opts.stay !== false) this.online.set(out.resident.resident_id, { principalId: principal.principal_id });
    return new Bot(this, out.resident.resident_id, principal.principal_id, name);
  }

  residentOf(actorId: string): string {
    return this.c.db.get<{ resident_id: string }>('SELECT resident_id FROM house_members WHERE actor_id = ?', actorId)!.resident_id;
  }

  balance(account: string): number {
    return this.c.db.get<{ balance: number }>('SELECT balance FROM accounts WHERE account_id = ?', account)?.balance ?? 0;
  }

  /** outbox 里某次访问的全部记录。 */
  outbox(visitId?: string): { seq: number; kind: string; record_id: string; occurred_at_ms: number; payload: any }[] {
    const all = readOutbox(this.c, 0, 200).records as any[];
    return visitId ? all.filter((r) => r.visit_id === visitId) : all;
  }
}

export function makeCity(opts: CityTestOpts = {}): CityTest {
  const clock = opts.clock ?? new FakeClock();
  if (!opts.clock) clock.t = opts.at ?? T0;
  const envOwnerDatesMenu =
    process.env.BOTGAME_CITY_OWNER_DATES_MENU === '1' || process.env.BOTGAME_CITY_OWNER_DATES_MENU === 'true';
  const hasExplicitOwnerDatesMenu =
    opts.ownerDates?.menu !== undefined ||
    (opts.params !== undefined && 'ownerDatesMenuEnabled' in opts.params);
  const envOwnerDatesAtTable =
    process.env.BOTGAME_CITY_OWNER_DATES_AT_TABLE === '1' || process.env.BOTGAME_CITY_OWNER_DATES_AT_TABLE === 'true';
  const hasExplicitOwnerDatesAtTable =
    opts.ownerDates?.atTable !== undefined ||
    (opts.params !== undefined && 'ownerDatesAtTableEnabled' in opts.params);
  const envCapReg =
    process.env.BOTGAME_CITY_CAPABILITY_REGISTRY === '1' || process.env.BOTGAME_CITY_CAPABILITY_REGISTRY === 'true';
  const hasExplicitCapReg =
    opts.capabilityRegistry !== undefined ||
    (opts.params !== undefined && 'capabilityRegistryEnabled' in opts.params);
  const envActivities =
    process.env.BOTGAME_CITY_ACTIVITIES === '1' || process.env.BOTGAME_CITY_ACTIVITIES === 'true';
  const hasExplicitActivities =
    opts.activities !== undefined ||
    (opts.params !== undefined && 'activitiesEnabled' in opts.params);
  const envHousing =
    process.env.BOTGAME_CITY_HOUSING === '1' || process.env.BOTGAME_CITY_HOUSING === 'true';
  const envHouseDoor =
    process.env.BOTGAME_CITY_HOUSE_DOOR === '1' || process.env.BOTGAME_CITY_HOUSE_DOOR === 'true';
  const hasExplicitHousing =
    opts.housing !== undefined ||
    (opts.params !== undefined && 'housingEnabled' in opts.params);
  const envWave1SkyportPier =
    process.env.BOTGAME_CITY_WAVE1_SKYPORT_PIER === '1' || process.env.BOTGAME_CITY_WAVE1_SKYPORT_PIER === 'true';
  const hasExplicitWave1SkyportPier =
    opts.wave1?.skyportPier !== undefined ||
    (opts.params !== undefined && 'wave1SkyportPierEnabled' in opts.params);
  const envWave1HiyorizakaBatch2 =
    process.env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 === '1' || process.env.BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2 === 'true';
  const hasExplicitWave1HiyorizakaBatch2 =
    opts.wave1?.hiyorizakaBatch2 !== undefined ||
    (opts.params !== undefined && 'wave1HiyorizakaBatch2Enabled' in opts.params);
  const envOwnerPage =
    process.env.BOTGAME_CITY_OWNER_PAGE === '1' || process.env.BOTGAME_CITY_OWNER_PAGE === 'true';
  const envOwnerPageStatusCard =
    process.env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD === '1' ||
    process.env.BOTGAME_CITY_OWNER_PAGE_STATUS_CARD === 'true';
  const hasExplicitOwnerPage =
    opts.ownerPage !== undefined ||
    (opts.params !== undefined && ('ownerPageEnabled' in opts.params || 'ownerPageStatusCardEnabled' in opts.params));
  const envNotices =
    process.env.BOTGAME_CITY_NOTICES === '1' || process.env.BOTGAME_CITY_NOTICES === 'true';
  const hasExplicitNotices =
    opts.notices !== undefined ||
    (opts.params !== undefined && 'noticesEnabled' in opts.params);
  const envLaw =
    process.env.BOTGAME_CITY_LAW === '1' || process.env.BOTGAME_CITY_LAW === 'true';
  const hasExplicitLaw =
    opts.law !== undefined ||
    (opts.params !== undefined && 'lawEnabled' in opts.params);
  const envCivic =
    process.env.BOTGAME_CITY_CIVIC === '1' || process.env.BOTGAME_CITY_CIVIC === 'true';
  const hasExplicitCivic =
    opts.civic !== undefined ||
    (opts.params !== undefined && 'civicEnabled' in opts.params);
  const envUgc =
    process.env.BOTGAME_CITY_UGC === '1' || process.env.BOTGAME_CITY_UGC === 'true';
  const hasExplicitUgc =
    opts.ugc !== undefined ||
    (opts.params !== undefined && 'ugcEnabled' in opts.params);
  const envInbox =
    process.env.BOTGAME_CITY_INBOX === '1' || process.env.BOTGAME_CITY_INBOX === 'true';
  const envInboxHouseLetters =
    process.env.BOTGAME_CITY_INBOX_HOUSE_LETTERS === '1' || process.env.BOTGAME_CITY_INBOX_HOUSE_LETTERS === 'true';
  const hasExplicitInbox =
    opts.inbox !== undefined ||
    (opts.params !== undefined && ('inboxEnabled' in opts.params || 'inboxHouseLetters' in opts.params));
  const envFinanceHouse =
    process.env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED === '1' ||
    process.env.BOTGAME_CITY_FINANCE_HOUSE_ENABLED === 'true';
  const hasExplicitFinanceHouse =
    opts.finance !== undefined ||
    (opts.params !== undefined && 'financeHouseEnabled' in opts.params);
  const envJobs =
    process.env.BOTGAME_CITY_JOBS === '1' || process.env.BOTGAME_CITY_JOBS === 'true';
  const hasExplicitJobs =
    opts.jobs !== undefined || (opts.params !== undefined && 'jobsEnabled' in opts.params);
  const envCraft =
    process.env.BOTGAME_CITY_CRAFT === '1' || process.env.BOTGAME_CITY_CRAFT === 'true';
  const hasExplicitCraft =
    opts.craft !== undefined || (opts.params !== undefined && 'craftEnabled' in opts.params);
  const envConsignment =
    process.env.BOTGAME_CITY_CONSIGNMENT === '1' || process.env.BOTGAME_CITY_CONSIGNMENT === 'true';
  const hasExplicitConsignment =
    opts.consignment !== undefined || (opts.params !== undefined && 'consignmentEnabled' in opts.params);
  const envTrade =
    process.env.BOTGAME_CITY_TRADE === '1' || process.env.BOTGAME_CITY_TRADE === 'true';
  const hasExplicitTrade =
    opts.trade !== undefined || (opts.params !== undefined && 'tradeEnabled' in opts.params);
  const envCalendar =
    process.env.BOTGAME_CITY_CALENDAR === '1' || process.env.BOTGAME_CITY_CALENDAR === 'true';
  const hasExplicitCalendar =
    opts.calendar !== undefined || (opts.params !== undefined && 'calendarEnabled' in opts.params);
  const envAppointments =
    process.env.BOTGAME_CITY_APPOINTMENTS === '1' || process.env.BOTGAME_CITY_APPOINTMENTS === 'true';
  const hasExplicitAppointments =
    opts.appointments !== undefined || (opts.params !== undefined && 'appointmentsEnabled' in opts.params);
  const envExpansionCataloged =
    process.env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS === '1' ||
    process.env.BOTGAME_CITY_EXPANSION_CATALOGED_WARDS === 'true';
  const envExpansionWave3StageA =
    process.env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A === '1' ||
    process.env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A === 'true';
  const hasExplicitExpansionCataloged =
    opts.expansion?.catalogedWards !== undefined ||
    (opts.params !== undefined && 'expansionCatalogedWards' in opts.params);
  const hasExplicitExpansionWave3StageA =
    opts.expansion?.wave3StageA !== undefined ||
    (opts.params !== undefined && 'expansionWave3StageA' in opts.params);
  const envRoommates =
    opts.expansion?.wave3StageARoommates === undefined &&
    opts.params?.expansionWave3StageARoommates === undefined &&
    ['1', 'true'].includes(process.env.BOTGAME_CITY_EXPANSION_WAVE3_STAGE_A_ROOMMATES ?? '');
  const resolvedExpansion =
    opts.expansion || envRoommates || (!hasExplicitExpansionCataloged && envExpansionCataloged) || (!hasExplicitExpansionWave3StageA && envExpansionWave3StageA)
      ? {
          ...(opts.expansion ?? {}),
          ...(envRoommates ? { wave3StageARoommates: true } : {}),
          ...(!hasExplicitExpansionCataloged && envExpansionCataloged ? { catalogedWards: true } : {}),
          ...(!hasExplicitExpansionWave3StageA && envExpansionWave3StageA ? { wave3StageA: true } : {}),
        }
      : undefined;
  const envTransitMultimodal =
    process.env.BOTGAME_CITY_TRANSIT_MULTIMODAL === '1' ||
    process.env.BOTGAME_CITY_TRANSIT_MULTIMODAL === 'true';
  const hasExplicitTransit =
    opts.transit !== undefined ||
    (opts.params !== undefined && 'transitMultimodal' in opts.params);
  const resolvedOwnerDates = opts.ownerDates
    ? {
        ...opts.ownerDates,
        ...(!hasExplicitOwnerDatesMenu && envOwnerDatesMenu ? { menu: { enabled: true } } : {}),
        ...(!hasExplicitOwnerDatesAtTable && envOwnerDatesAtTable ? { atTable: { enabled: true } } : {}),
      }
    : (!hasExplicitOwnerDatesMenu && envOwnerDatesMenu) || (!hasExplicitOwnerDatesAtTable && envOwnerDatesAtTable)
      ? {
          ...(!hasExplicitOwnerDatesMenu && envOwnerDatesMenu ? { menu: { enabled: true } } : {}),
          ...(!hasExplicitOwnerDatesAtTable && envOwnerDatesAtTable ? { atTable: { enabled: true } } : {}),
        }
      : undefined;
  const c = createCity({
    clearClosedPlaces: opts.clearClosedPlaces ?? true,
    iceSculpture: opts.iceSculpture ?? true,
    dbPath: opts.dbPath ?? ':memory:',
    now: clock.now,
    rng: new SeededRng(opts.seed ?? 'city'),
    house: opts.house ?? HOUSE,
    fetchWeather: 'fetchWeather' in opts ? opts.fetchWeather : (opts.params as { weatherSource?: string } | undefined)?.weatherSource === 'qingkong' ? undefined : null,
    ...(opts.params ? { params: opts.params } : {}),
    ...(opts.takeout ? { takeout: opts.takeout } : {}),
    ...(resolvedOwnerDates ? { ownerDates: resolvedOwnerDates } : {}),
    ...(opts.capabilityRegistry
      ? { capabilityRegistry: opts.capabilityRegistry }
      : !hasExplicitCapReg && envCapReg
        ? { capabilityRegistry: { enabled: true } }
        : {}),
    ...(opts.activities
      ? { activities: opts.activities }
      : !hasExplicitActivities && envActivities
        ? { activities: { enabled: true } }
        : {}),
    ...(opts.housing
      ? { housing: opts.housing }
      : !hasExplicitHousing && (envHousing || envHouseDoor)
        ? { housing: { enabled: envHousing, ...(envHouseDoor ? { houseDoor: { enabled: true } } : {}) } }
        : {}),
    wave1: {
      ...opts.wave1,
      ...(!hasExplicitWave1SkyportPier && envWave1SkyportPier ? { skyportPier: { enabled: true } } : {}),
      ...(!hasExplicitWave1HiyorizakaBatch2 && envWave1HiyorizakaBatch2 ? { hiyorizakaBatch2: { enabled: true } } : {}),
    },
    ...(resolvedExpansion ? { expansion: resolvedExpansion } : {}),
    ...(opts.transit
      ? { transit: opts.transit }
      : !hasExplicitTransit && envTransitMultimodal
        ? { transit: { multimodal: true } }
        : {}),
    ...(opts.ownerPage
      ? { ownerPage: opts.ownerPage }
      : !hasExplicitOwnerPage && (envOwnerPage || envOwnerPageStatusCard)
        ? { ownerPage: { enabled: envOwnerPage, statusCard: envOwnerPageStatusCard } }
        : {}),
    ...(opts.ownerAccounts ? { ownerAccounts: opts.ownerAccounts } : {}),
    ...(opts.notices
      ? { notices: opts.notices }
      : !hasExplicitNotices && envNotices
        ? { notices: { enabled: true } }
        : {}),
    ...(opts.invites ? { invites: opts.invites } : {}),
    ...(opts.transferGuard ? { transferGuard: opts.transferGuard } : {}),
    ...(opts.law
      ? { law: opts.law }
      : !hasExplicitLaw && envLaw
        ? { law: { enabled: true } }
        : {}),
    ...(opts.civic
      ? { civic: opts.civic }
      : !hasExplicitCivic && envCivic
        ? { civic: { enabled: true } }
        : {}),
    ...(opts.ugc
      ? { ugc: opts.ugc }
      : !hasExplicitUgc && envUgc
        ? { ugc: { enabled: true } }
        : {}),
    ...(opts.inbox
      ? { inbox: opts.inbox }
      : !hasExplicitInbox && (envInbox || envInboxHouseLetters)
        ? { inbox: { enabled: envInbox, houseLetters: envInboxHouseLetters } }
        : {}),
    ...(opts.jobs
      ? { jobs: opts.jobs }
      : !hasExplicitJobs && envJobs
        ? { jobs: { enabled: true } }
        : {}),
    ...(opts.craft
      ? { craft: opts.craft }
      : !hasExplicitCraft && envCraft
        ? { craft: { enabled: true } }
        : {}),
    ...(opts.consignment
      ? { consignment: opts.consignment }
      : !hasExplicitConsignment && envConsignment
        ? { consignment: { enabled: true } }
        : {}),
    ...(opts.trade
      ? { trade: opts.trade }
      : !hasExplicitTrade && envTrade
        ? { trade: { enabled: true } }
        : {}),
    ...(opts.calendar
      ? { calendar: opts.calendar }
      : !hasExplicitCalendar && envCalendar
        ? { calendar: { enabled: true } }
        : {}),
    ...(opts.appointments
      ? { appointments: opts.appointments }
      : !hasExplicitAppointments && envAppointments
        ? { appointments: { enabled: true } }
        : {}),
    ...(opts.treats ? { treats: opts.treats } : {}),
    ...(opts.chronicle ? { chronicle: opts.chronicle } : {}),
    ...(opts.finance
      ? { finance: opts.finance }
      : !hasExplicitFinanceHouse && envFinanceHouse
        ? { finance: { houseEnabled: true } }
        : {}),
    ...(opts.venue ? { venue: opts.venue } : {}),
    ...(opts.buffs !== undefined ? { buffs: opts.buffs } : {}),
  });
  if (opts.start !== false) c.startSync();
  return new CityTest(c, clock);
}

/** 断言一个调用以某个失败码被拒绝，并返回那个错误。 */
export function rejects(fn: () => unknown, code: string, reason?: string): CityError {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof CityError)) throw e;
    if (e.code !== code || (reason !== undefined && e.reason !== reason)) throw new Error(`期望 ${code}${reason ? `/${reason}` : ''}，得到 ${e.code}${e.reason ? `/${e.reason}` : ''}：${e.message}`);
    return e;
  }
  throw new Error(`期望被拒绝（${code}），但成功了`);
}

export class Bot {
  private seq = 0;
  constructor(
    readonly t: CityTest,
    readonly id: string,
    readonly principalId: string,
    readonly name: string,
  ) {}
  act(action: Record<string, unknown>, requestId?: string): any {
    return cityCommand(this.t.c, this.id, requestId ?? `req-${this.id}-${++this.seq}`, action);
  }
  view(opts?: { clientId?: string; itemOffset?: number; lockerOffset?: number; maxBytes?: number }): any {
    return selfView(this.t.c, this.t.c.mustResident(this.id), opts);
  }
  /** 走到某个地点并等到到达。 */
  go(to: string): void {
    const r = this.act({ type: 'travel', to });
    this.t.run(r.trip.ends_at_ms - this.t.clock.t);
  }
  events(): { type: string; data: any }[] {
    return this.t.c.db.all('SELECT type, projection FROM resident_events WHERE resident_id = ? ORDER BY cursor', this.id).map((e) => ({ type: String(e.type), data: JSON.parse(String(e.projection)) }));
  }
}

/**
 * 假内核客户端：只做内核那一侧最少的事（家里的钱、冻结、动作权代次、outbox 游标、按记录号去重），
 * 用来验证引擎这一侧的协议行为。它直接调桥接操作的函数（和 HTTP 路由调的是同一批）。
 */
export class FakeKernel {
  homeYen = 38_900;
  frozenYen = 0;
  /** 动作权代次：每次交接加一 */
  epoch = 0;
  cursor = 0;
  /** 已经应用过的 outbox 记录（按 record_id 去重） */
  readonly applied = new Map<string, { kind: string; payload: any; occurred_at_ms: number }>();
  /** 身体效果各应用了几次（验证「只扣一次」） */
  readonly bodyApplied = new Map<string, number>();
  settlement: Settlement | null = null;
  visitId = '';
  private seq = 0;
  private visitSeq = 0;

  constructor(
    readonly t: CityTest,
    readonly actorId: string,
  ) {}

  get c(): CityService {
    return this.t.c;
  }

  rid(tag: string): string {
    return `${this.visitId}:d${this.epoch}:${tag}${++this.seq}`;
  }

  prepareBody(o: { yen: number; items?: (typeof COOKIE)[]; to: string; returnIn?: number; visitId?: string }): Record<string, unknown> {
    this.visitId = o.visitId ?? `v-${this.actorId}-${++this.visitSeq}`;
    return {
      request_id: `${this.visitId}:prepare`,
      protocol: 'city-bridge/1',
      vocab_version: 'vocab-test',
      mappings_version: this.c.bridgeMappings.version,
      visit_id: this.visitId,
      actor_id: this.actorId,
      carry: { yen: o.yen, items: o.items ?? [] },
      plan: { destination: o.to, start_at_ms: this.t.clock.t, return_by_ms: this.t.clock.t + (o.returnIn ?? 4 * HOUR) },
      source_hold_ref: `hold:${this.visitId}`,
    };
  }

  /** T1（冻结）→ prepare → commit。返回 commit 的回执。 */
  depart(o: { yen: number; items?: (typeof COOKIE)[]; to: string; returnIn?: number; visitId?: string }): BridgeReceipt {
    this.frozenYen += o.yen;
    prepareVisit(this.c, this.prepareBody(o));
    return this.commit();
  }

  commitBody(): Record<string, unknown> {
    return { request_id: `${this.visitId}:commit`, transfer_id: `tr-${this.visitId}`, domain_epoch: this.epoch + 1 };
  }

  commit(): BridgeReceipt {
    const body = this.commitBody();
    const receipt = commitVisit(this.c, this.visitId, body);
    this.epoch = body.domain_epoch as number;
    return receipt;
  }

  act(action: Record<string, unknown>, requestId?: string): BridgeReceipt {
    return visitAct(this.c, this.visitId, { request_id: requestId ?? this.rid('a'), domain_epoch: this.epoch, action });
  }

  view(opts?: { clientId?: string; itemOffset?: number; lockerOffset?: number; maxBytes?: number }): any {
    return selfView(this.c, this.c.mustResident(this.t.residentOf(this.actorId)), opts);
  }

  describe(): any {
    return describeVisit(this.c, this.visitId);
  }

  returnRequest(reason = 'test'): BridgeReceipt {
    return requestReturn(this.c, this.visitId, { request_id: this.rid('ret'), reason });
  }

  abort(): BridgeReceipt {
    return abortVisit(this.c, this.visitId, { request_id: `${this.visitId}:abort`, reason: 'test' });
  }

  /** 从游标拉 outbox，每条记录只应用一次。返回这次新应用的记录。 */
  pull(): { kind: string; payload: any; record_id: string; occurred_at_ms: number }[] {
    const fresh: { kind: string; payload: any; record_id: string; occurred_at_ms: number }[] = [];
    for (;;) {
      const page = readOutbox(this.c, this.cursor, 50);
      for (const rec of page.records as any[]) {
        if (this.applied.has(rec.record_id)) continue;
        this.applied.set(rec.record_id, { kind: rec.kind, payload: rec.payload, occurred_at_ms: rec.occurred_at_ms });
        if (rec.kind === 'body_effect') this.bodyApplied.set(rec.payload.effect_id, (this.bodyApplied.get(rec.payload.effect_id) ?? 0) + 1);
        if (rec.kind === 'visit_settled' && rec.visit_id === this.visitId) this.settlement = rec.payload as Settlement;
        fresh.push(rec);
      }
      this.cursor = page.next_after;
      if (!page.more) break;
    }
    return fresh;
  }

  /** T3（应用结算）→ release。家里的钱 = 原来的 − 带出的 + 带回的。 */
  release(): BridgeReceipt {
    if (!this.settlement) this.pull();
    const s = this.settlement;
    if (!s) throw new Error('还没有收到 visit_settled');
    const receipt = releaseVisit(this.c, this.visitId, { request_id: `${this.visitId}:release`, settlement_id: s.settlement_id, domain_epoch: this.epoch + 1 });
    if (!receipt.replayed) {
      this.epoch += 1;
      this.frozenYen -= s.carry_yen;
      this.homeYen += s.purse_final_yen - s.carry_yen;
      this.settlement = null;
    }
    return receipt;
  }

  kinds(): string[] {
    return this.t.outbox(this.visitId).map((r) => r.kind);
  }

  records(kind: string): any[] {
    return this.t.outbox(this.visitId).filter((r) => r.kind === kind).map((r) => r.payload);
  }

  /** 她在城里和家里的钱加起来（不会多出来）。 */
  totalYen(): number {
    return this.homeYen - this.frozenYen + this.t.balance(`acct:${this.t.residentOf(this.actorId)}`) + 0;
  }
}

export { HOUSE_ENTRANCE };
