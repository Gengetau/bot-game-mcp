/**
 * L1 个人微事件与纪念小物（LC-E1）：
 *  - 挂在现有结算点（活动完成、到站/行程结束、牌桌结束、拍卖成交），与业务结算共享同一事务；
 *  - 伪随机种子 sha256(seed || residentId || businessKey)，结果完全确定性可复现；
 *  - 护栏全用 c.now()：冷却 90 分钟、日限 3 次、连续 11 次未中后第 12 次保底必中；
 *  - 零发钞：reward_yen 在类型层与数据库 CHECK 均写死 0，只发纪念小物（memento:*，日限 2 件、单人上限 200 件）或复用 resident_buffs 正向小状态（≤12h 不叠乘）；
 *  - 部分微事件提供 micro_choose 二选一（keep / remember），超时默认 keep，结算作业进 MUST_COMPLETE_JOBS，重启只收尾不补开；
 *  - 全部文案均为系统静态模板，不含任何玩家原文。
 */
import { createHash } from 'node:crypto';
import type { Row } from '../core/sqlite.js';
import { nextDate } from '../core/time.js';
import { noteMicroBuff, type BuffKind } from './buffs.js';
import { cityBadRequest, cityPrecondition } from './errors.js';
import { MEMENTO_MAX_HELD, addPlain, mementoQuantity } from './ledger.js';
import type { CityService } from './service.js';

const MIN = 60_000;
const COOLDOWN_MS = 90 * MIN;
const DAILY_EVENT_LIMIT = 3;
const DAILY_MEMENTO_LIMIT = 2;
const PITY_MISSES_THRESHOLD = 11; // 连续 11 次未中后第 12 次必中
const HIT_PROBABILITY = 0.18;
const CHOICE_TIMEOUT_MS = 20 * MIN;

interface MicroTemplateSpec {
  readonly title: string;
  readonly body: string;
  readonly memento: 'memento:city-ticket' | 'memento:station-stub' | 'memento:tea-coaster' | 'memento:auction-tag';
  readonly buff: BuffKind;
  readonly choose: boolean;
  readonly score: number;
}

const TEMPLATES = {
  activity: {
    title: '刚好有一点空闲',
    body: '活动告一段落时，窗台边多了一枚小小的晴空纪念票根。',
    memento: 'memento:city-ticket',
    buff: 'refreshed',
    choose: true,
    score: 4,
  },
  arrival: {
    title: '偶然看见的站牌',
    body: '走下站台与街口交汇处时，光线刚好照在一张旧车票上。',
    memento: 'memento:station-stub',
    buff: 'refreshed',
    choose: false,
    score: 2,
  },
  table: {
    title: '散桌后的余兴',
    body: '牌桌刚刚收好，桌角还静静放着一张茶屋纸杯垫。',
    memento: 'memento:tea-coaster',
    buff: 'inspired',
    choose: true,
    score: 5,
  },
  auction: {
    title: '落槌后的一瞬',
    body: '落槌之后，柜台顺手递来一枚不记价格的编号签。',
    memento: 'memento:auction-tag',
    buff: 'inspired',
    choose: false,
    score: 6,
  },
} as const satisfies Record<string, MicroTemplateSpec>;

export type MicroTemplate = keyof typeof TEMPLATES;
export type MicroChoice = 'keep' | 'remember';
type MicroStatus = 'missed' | 'pending' | 'settled';
type MementoType = (typeof TEMPLATES)[MicroTemplate]['memento'];

export interface MicroReward {
  readonly reward_yen: 0;
  readonly memento?: MementoType;
  readonly buff?: BuffKind;
}

export interface MicroEventView {
  event_id: string;
  title: string;
  body: string;
  at_ms: number;
  reward_yen: 0;
  expires_at_ms?: number | null;
  choices?: readonly MicroChoice[];
  choice?: MicroChoice | null;
  memento?: string;
  buff?: string;
}

export interface PostcardMaterial {
  event_id: string;
  template: MicroTemplate;
  title: string;
  body: string;
  score: number;
  at_ms: number;
}

interface MicroRow extends Row {
  event_id: string;
  resident_id: string;
  business_key: string;
  template: MicroTemplate;
  score: number;
  life_date: string;
  status: MicroStatus;
  created_at: number;
  expires_at: number | null;
  settled_at: number | null;
  chosen: MicroChoice | null;
  reward_yen: 0;
  reward_item: string | null;
  reward_buff: string | null;
  reward_day: string | null;
}

const jobKey = (eventId: string): string => `micro:${eventId}:expire`;

const byId = (c: CityService, eventId: string): MicroRow | undefined =>
  c.db.get<MicroRow>('SELECT * FROM resident_micro_events WHERE event_id = ?', eventId);

/** 确定性伪随机掷骰：由 sha256(seed || residentId || businessKey) 映射到 [0, 1)，可复现。 */
export function microRoll(seed: string, residentId: string, businessKey: string): number {
  const digest = createHash('sha256')
    .update(JSON.stringify([seed, residentId, businessKey]))
    .digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

/** 05:00 生活日划分：凌晨 05:00 前归属前一个自然日。 */
function microLifeDate(c: CityService, at: number): string {
  const day = c.today(at);
  return c.minuteOfDay(at) < 5 * 60 ? nextDate(day, -1) : day;
}

function grantZeroYenReward(c: CityService, residentId: string, template: MicroTemplate, choice: MicroChoice, at: number): MicroReward {
  const spec = TEMPLATES[template];
  if (choice === 'keep' && mementoQuantity(c, residentId) < MEMENTO_MAX_HELD) {
    const day = c.today(at);
    const todayMementos = c.db.scalar(
      'SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ? AND reward_day = ? AND reward_item IS NOT NULL',
      residentId,
      day,
    );
    if (todayMementos < DAILY_MEMENTO_LIMIT) {
      const visit = c.db.get<{ visit_id: string }>(
        "SELECT visit_id FROM visits WHERE resident_id = ? AND state = 'active'",
        residentId,
      );
      addPlain(c, residentId, spec.memento, 1, visit?.visit_id ?? null, 'acquired');
      return { reward_yen: 0, memento: spec.memento };
    }
  }
  noteMicroBuff(c, residentId, spec.buff, at);
  return { reward_yen: 0, buff: spec.buff };
}

function settleRow(c: CityService, row: MicroRow, requested: MicroChoice, at: number): Record<string, unknown> {
  // 已过截止时刻的迟到选择强制按默认分支 keep 结算
  const choice: MicroChoice = row.expires_at !== null && at >= row.expires_at ? 'keep' : requested;
  const reward = grantZeroYenReward(c, row.resident_id, row.template, choice, at);
  c.db.run(
    `UPDATE resident_micro_events
     SET status = 'settled', settled_at = ?, chosen = ?, reward_item = ?, reward_buff = ?, reward_day = ?
     WHERE event_id = ? AND status = 'pending'`,
    at,
    choice,
    reward.memento ?? null,
    reward.buff ?? null,
    c.today(at),
    row.event_id,
  );
  return { status: 'completed', event_id: row.event_id, choice, ...reward };
}

/**
 * 在现有业务结算点同事务调用：
 *  - 重启追赶历史到期作业时（c.status !== 'running'）绝不补开新微事件；
 *  - 冷却 90 分钟、日限 3 次、连续 11 次未中后第 12 次保底必中；
 *  - 同一 (resident_id, business_key) 幂等不重复触发、不推进保底计数。
 */
export function noteMicroEvent(c: CityService, residentId: string, businessKey: string, template: MicroTemplate): void {
  if (!c.microEffective || c.status !== 'running') return;
  const resident = c.resident(residentId);
  if (!resident?.in_city || resident.origin === 'human') return;

  const at = c.now();
  const day = c.today(at);
  const state = c.db.get<{ day: string; count: number; misses: number; last_hit: number | null }>(
    'SELECT day, count, misses, last_hit FROM resident_micro_state WHERE resident_id = ?',
    residentId,
  );
  if (state?.day === day && state.count >= DAILY_EVENT_LIMIT) return;
  if (state?.last_hit != null && at - state.last_hit < COOLDOWN_MS) return;
  if (
    c.db.scalar('SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ? AND business_key = ?', residentId, businessKey) > 0
  ) {
    return;
  }

  const seed = c.params.weatherSeed ?? c.db.getMeta('weather_seed') ?? c.worldId;
  const roll = microRoll(seed, residentId, businessKey);
  const hit = (state?.misses ?? 0) >= PITY_MISSES_THRESHOLD || roll < HIT_PROBABILITY;

  const spec = TEMPLATES[template];
  const expiresAt = hit && spec.choose ? at + CHOICE_TIMEOUT_MS : null;
  const eventId = c.id('micro');
  const lifeDate = microLifeDate(c, at);

  c.db.run(
    `INSERT INTO resident_micro_events(event_id, resident_id, business_key, template, score, life_date, status, created_at, expires_at, reward_yen)
     VALUES (?,?,?,?,?,?,?,?,?,0)`,
    eventId,
    residentId,
    businessKey,
    template,
    spec.score,
    lifeDate,
    hit ? 'pending' : 'missed',
    at,
    expiresAt,
  );
  c.db.run(
    `INSERT INTO resident_micro_state(resident_id, day, count, misses, last_hit) VALUES (?,?,?,?,?)
     ON CONFLICT(resident_id) DO UPDATE SET day = excluded.day, count = excluded.count, misses = excluded.misses, last_hit = excluded.last_hit`,
    residentId,
    day,
    (state?.day === day ? state.count : 0) + (hit ? 1 : 0),
    hit ? 0 : (state?.misses ?? 0) + 1,
    hit ? at : (state?.last_hit ?? null),
  );

  if (!hit) return;
  if (expiresAt !== null) {
    c.schedule('micro_expire', jobKey(eventId), expiresAt, { id: eventId });
  } else {
    settleRow(c, byId(c, eventId)!, 'keep', at);
  }
  c.emitTo(
    [residentId],
    'city_micro',
    {
      event_id: eventId,
      title: spec.title,
      ...(expiresAt !== null ? { choices: ['keep', 'remember'], expires_at_ms: expiresAt } : {}),
      reward_yen: 0,
    },
    at,
  );
}

/** 校验 micro_choose 输入并在事务内结算待选微事件。 */
export function checkMicroChoice(
  c: CityService,
  residentId: string,
  input?: { event_id?: unknown; choice?: unknown },
): { code: 'BAD_REQUEST' | 'PRECONDITION_FAILED'; reason: string; say: string } | null {
  if (!c.microEffective) return { code: 'BAD_REQUEST', reason: 'unknown_action', say: '个人微事件未开放。' };
  if (!input) {
    return hasPendingMicro(c, residentId) ? null : { code: 'PRECONDITION_FAILED', reason: 'micro_not_pending', say: '当前没有待选彩蛋。' };
  }
  if (
    typeof input.event_id !== 'string' ||
    input.event_id.trim().length === 0 ||
    input.event_id.length > 64 ||
    (input.choice !== 'keep' && input.choice !== 'remember')
  ) {
    return { code: 'BAD_REQUEST', reason: 'bad_micro_choice', say: '请选择彩蛋的 event_id 与 keep 或 remember。' };
  }
  const row = byId(c, input.event_id);
  if (!row || row.resident_id !== residentId || row.status !== 'pending') {
    return { code: 'PRECONDITION_FAILED', reason: 'micro_not_pending', say: '没有这条待选彩蛋。' };
  }
  return null;
}

export function chooseMicro(c: CityService, residentId: string, eventId: unknown, choice: unknown): Record<string, unknown> {
  const issue = checkMicroChoice(c, residentId, { event_id: eventId, choice });
  if (issue) {
    if (issue.code === 'BAD_REQUEST') throw cityBadRequest(issue.say, issue.reason);
    throw cityPrecondition(issue.say, issue.reason);
  }
  const id = eventId as string;
  const row = byId(c, id)!;
  const result = settleRow(c, row, choice as MicroChoice, c.now());
  c.cancelJob(jobKey(id));
  return result;
}

export function pendingMicroOf(c: CityService, residentId: string): { event_id: string; expires_at_ms: number | null }[] {
  if (!c.microEffective) return [];
  return c.db
    .all<{ event_id: string; expires_at: number | null } & Row>(
      "SELECT event_id, expires_at FROM resident_micro_events WHERE resident_id = ? AND status = 'pending' ORDER BY created_at DESC, event_id LIMIT 5",
      residentId,
    )
    .map((r) => ({ event_id: r.event_id, expires_at_ms: r.expires_at }));
}

export function hasPendingMicro(c: CityService, residentId: string): boolean {
  if (!c.microEffective) return false;
  return (
    c.db.scalar("SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ? AND status = 'pending'", residentId) > 0
  );
}

function projectMicroRow(row: MicroRow): MicroEventView {
  const spec = TEMPLATES[row.template];
  return {
    event_id: row.event_id,
    title: spec.title,
    body: spec.body,
    at_ms: row.created_at,
    reward_yen: 0,
    ...(row.status === 'pending'
      ? { expires_at_ms: row.expires_at, choices: ['keep', 'remember'] as const }
      : { choice: row.chosen }),
    ...(row.reward_item ? { memento: row.reward_item } : {}),
    ...(row.reward_buff ? { buff: row.reward_buff } : {}),
  };
}

/** 查询本人最近命中的个人微事件（跳过 missed）。 */
export function microHistory(c: CityService, residentId: string, limit = 10): MicroEventView[] {
  if (!c.microEffective) return [];
  return c.db
    .all<MicroRow>(
      "SELECT * FROM resident_micro_events WHERE resident_id = ? AND status != 'missed' ORDER BY created_at DESC, event_id LIMIT ?",
      residentId,
      limit,
    )
    .map(projectMicroRow);
}

/**
 * 给以后每日明信片使用的只读素材接口：
 * 按 05:00 生活日过滤，按 score 降序最多 8 条，只含系统静态模板文案，不含任何玩家原文。
 */
export function postcardMaterialsFor(c: CityService, residentId: string, lifeDate: string): PostcardMaterial[] {
  if (!c.microEffective) return [];
  return c.db
    .all<MicroRow>(
      `SELECT * FROM resident_micro_events
       WHERE resident_id = ? AND life_date = ? AND status != 'missed'
       ORDER BY score DESC, created_at DESC, event_id
       LIMIT 8`,
      residentId,
      lifeDate,
    )
    .map((row) => {
      const spec = TEMPLATES[row.template];
      return {
        event_id: row.event_id,
        template: row.template,
        title: spec.title,
        body: spec.body,
        score: row.score,
        at_ms: row.created_at,
      };
    });
}

/** 注册超时收尾作业：重启或关闭开关后仍按默认分支 keep 结清既有待选彩蛋，不补开新事件。 */
export function installMicroEvents(c: CityService): void {
  c.jobHandlers.set('micro_expire', (payload) => {
    if (!c.microSchemaReady || typeof payload.id !== 'string') return;
    const row = byId(c, payload.id);
    if (row?.status === 'pending') settleRow(c, row, 'keep', c.now());
  });
}
