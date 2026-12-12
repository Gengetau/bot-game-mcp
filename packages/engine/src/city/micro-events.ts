/** L1 城市微事件：由已持久化的业务结果触发，奖励不经过账本。 */
import { createHash } from 'node:crypto';
import { nextDate } from '../core/time.js';
import type { Row } from '../core/sqlite.js';
import { noteMicroBuff } from './buffs.js';
import { place } from './catalog.js';
import { cityBadRequest, cityPrecondition } from './errors.js';
import { addPlain, mementoQuantity } from './ledger.js';
import type { CityService } from './service.js';

const MIN = 60_000;
const MEMENTO = 'memento:city-ticket';
const TEMPLATES = {
  activity: { title: '刚好有一点空闲', body: '活动结束后，柜台留了一张小小的纪念票。', score: 4 },
  arrival: { title: '偶然看见的站牌', body: '走出站台时，光刚好照在一张纸质站牌上。', score: 2 },
  table: { title: '散桌后的余兴', body: '牌桌已经收好，桌边还放着一叠纪念票。', score: 5 },
  auction: { title: '落槌后的一瞬', body: '落槌之后，柜台留了一张不记价格的票根。', score: 6 },
} as const;
type Template = keyof typeof TEMPLATES;
type Choice = 'keep' | 'remember';
type MicroStatus = 'missed' | 'pending' | 'settled';
type Reward = { reward_yen: 0; memento?: typeof MEMENTO; buff?: 'refreshed' };
interface MicroRow extends Row {
  event_id: string; resident_id: string; template: Template; status: MicroStatus;
  created_at: number; expires_at: number | null; chosen: Choice | null; reward_item: string | null; reward_buff: string | null;
}

export function microRoll(seed: string, residentId: string, businessKey: string): number {
  return createHash('sha256').update(JSON.stringify([seed, residentId, businessKey])).digest().readUInt32BE(0) / 0x1_0000_0000;
}
const jobKey = (id: string) => `micro:${id}:expire`;

function moneyFreeReward(c: CityService, residentId: string, choice: Choice, at: number): Reward {
  if (choice === 'keep' && mementoQuantity(c, residentId) < 200) {
    const day = c.today(at);
    const count = c.db.scalar('SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ? AND reward_day = ? AND reward_item IS NOT NULL', residentId, day);
    if (count < 2) {
      const visit = c.db.get<{ visit_id: string }>("SELECT visit_id FROM visits WHERE resident_id = ? AND state = 'active'", residentId);
      addPlain(c, residentId, MEMENTO, 1, visit?.visit_id ?? null, 'acquired');
      return { reward_yen: 0, memento: MEMENTO };
    }
  }
  noteMicroBuff(c, residentId, at);
  return { reward_yen: 0, buff: 'refreshed' };
}

function settle(c: CityService, row: MicroRow, requested: Choice, at: number): Record<string, unknown> {
  const choice = row.expires_at !== null && at >= row.expires_at ? 'keep' : requested;
  const reward = moneyFreeReward(c, row.resident_id, choice, at);
  c.db.run(`UPDATE resident_micro_events SET status = 'settled', chosen = ?, reward_item = ?, reward_buff = ?, reward_day = ?
    WHERE event_id = ? AND status = 'pending'`, choice, reward.memento ?? null, reward.buff ?? null, c.today(at), row.event_id);
  return { event_id: row.event_id, choice, ...reward };
}

/** 调用者与活动/旅行/桌游/拍卖结算共用事务；重启追已到期事项时只结已有彩蛋，不生成新彩蛋。 */
export function noteMicroEvent(c: CityService, residentId: string, key: string, template: Template): void {
  if (!c.microEffective || c.status !== 'running') return;
  const resident = c.resident(residentId);
  if (!resident?.in_city || resident.origin === 'human' || (template === 'arrival' && place(resident.place_id ?? '')?.type !== 'station')) return;
  const at = c.now();
  const day = c.today(at);
  const state = c.db.get<{ day: string; count: number; misses: number; last_hit: number | null }>(
    'SELECT day, count, misses, last_hit FROM resident_micro_state WHERE resident_id = ?', residentId);
  if ((state?.day === day && state.count >= 3) || (state?.last_hit != null && at - state.last_hit < 90 * MIN)) return;
  if (c.db.scalar('SELECT COUNT(*) FROM resident_micro_events WHERE resident_id = ? AND business_key = ?', residentId, key)) return;
  const roll = microRoll(c.params.weatherSeed ?? c.db.getMeta('weather_seed') ?? c.worldId, residentId, key);
  const hit = (state?.misses ?? 0) >= 11 || roll < 0.18;
  const expires = hit && (template === 'table' || template === 'activity') ? at + 20 * MIN : null;
  const id = c.id('micro');
  const lifeDate = c.minuteOfDay(at) < 5 * 60 ? nextDate(day, -1) : day;
  c.db.run(`INSERT INTO resident_micro_events(event_id,resident_id,business_key,template,score,life_date,status,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`, id, residentId, key, template, TEMPLATES[template].score, lifeDate, hit ? 'pending' : 'missed', at, expires);
  c.db.run(`INSERT INTO resident_micro_state(resident_id,day,count,misses,last_hit) VALUES (?,?,?,?,?)
    ON CONFLICT(resident_id) DO UPDATE SET day=excluded.day,count=excluded.count,misses=excluded.misses,last_hit=excluded.last_hit`,
    residentId, day, (state?.day === day ? state.count : 0) + Number(hit), hit ? 0 : (state?.misses ?? 0) + 1, hit ? at : state?.last_hit ?? null);
  if (!hit) return;
  if (expires !== null) c.schedule('micro_expire', jobKey(id), expires, { id });
  else settle(c, byId(c, id)!, 'keep', at);
  c.emitTo([residentId], 'city_micro', { event_id: id, title: TEMPLATES[template].title }, at);
}

const byId = (c: CityService, id: string) => c.db.get<MicroRow>('SELECT * FROM resident_micro_events WHERE event_id = ?', id);

export function chooseMicro(c: CityService, residentId: string, id: unknown, choice: unknown): Record<string, unknown> {
  if (typeof id !== 'string' || id.length > 64 || (choice !== 'keep' && choice !== 'remember')) {
    throw cityBadRequest('请选择彩蛋的 event_id 与 keep 或 remember。', 'bad_micro_choice');
  }
  const row = byId(c, id);
  if (!row || row.resident_id !== residentId || row.status !== 'pending') throw cityPrecondition('没有这条待选彩蛋。', 'micro_not_pending');
  const result = settle(c, row, choice, c.now());
  c.cancelJob(jobKey(id));
  return result;
}

function viewRow(row: MicroRow) {
  const t = TEMPLATES[row.template];
  return {
    event_id: row.event_id, title: t.title, body: t.body, at_ms: row.created_at, reward_yen: 0 as const,
    ...(row.status === 'pending' ? { expires_at_ms: row.expires_at, choices: ['keep', 'remember'] } : { choice: row.chosen }),
    ...(row.reward_item ? { memento: row.reward_item } : {}),
    ...(row.reward_buff ? { buff: row.reward_buff } : {}),
  };
}

export function microHistory(c: CityService, residentId: string, limit = 10) {
  if (!c.microEffective) return [];
  return c.db.all<MicroRow>("SELECT * FROM resident_micro_events WHERE resident_id = ? AND status != 'missed' ORDER BY created_at DESC, event_id LIMIT ?",
    residentId, limit).map(viewRow);
}

export function postcardMaterialsFor(c: CityService, residentId: string, lifeDate: string) {
  if (!c.microEffective) return [];
  return c.db.all<MicroRow>(`SELECT * FROM resident_micro_events WHERE resident_id = ? AND life_date = ? AND status != 'missed'
    ORDER BY score DESC, created_at DESC, event_id LIMIT 8`, residentId, lifeDate).map((row) => ({
    ...TEMPLATES[row.template], at_ms: row.created_at,
  }));
}

export function installMicroEvents(c: CityService) {
  c.jobHandlers.set('micro_expire', (payload) => {
    if (!c.microSchemaReady || typeof payload.id !== 'string') return;
    const row = byId(c, payload.id);
    if (row?.status === 'pending') settle(c, row, 'keep', c.now());
  });
}
