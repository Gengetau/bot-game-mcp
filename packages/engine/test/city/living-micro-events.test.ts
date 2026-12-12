import { expect, it } from 'vitest';
import { addPlain, createCity, ledgerImbalance, mementoQuantity, microHistory, microRoll, noteMicroEvent, postcardMaterialsFor, renderSelfText } from '../../src/city/index.js';
import { createVenueAuction } from '../../src/city/venue-games.js';
import { MIN, makeCity } from './helpers.js';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const time = Date.UTC(2026, 11, 20, 18); // 次日 JST 03:00，明信片仍属于前一生活日
const seed = 'fixed-micro';
const type = 'memento:city-ticket';
const findKeys = (id: string, count: number, hit: boolean) => {
  const keys: string[] = [];
  for (let i = 0; keys.length < count; i++) {
    const key = 'fixture:' + i;
    if ((microRoll(seed, id, key) < 0.18) === hit) keys.push(key);
  }
  return keys;
};

it('默认关闭；随机结果由固定种子/业务键决定', () => {
  const t = makeCity();
  const a = t.bot('花苗');
  noteMicroEvent(t.c, a.id, 'a', 'auction');
  expect(microHistory(t.c,a.id)).toEqual([]);
  expect(t.c.db.scalar('SELECT COUNT(*) FROM resident_micro_events')).toBe(0);
  expect(microRoll(seed, a.id,'a')).toBe(microRoll(seed,a.id,'a'));
  expect(microRoll(seed, a.id,'a')).not.toBe(microRoll(seed,a.id,'b'));
  t.c.close();
});

it('第十二次保底、重复键不推进、冷却和日上限、生活日与零发钞', () => {
  const t = makeCity({ at: time, params: { microEventsEnabled: true, weatherSeed: seed } });
  const a = t.bot('花苗');
  const miss = findKeys(a.id,12,false);
  for (const key of miss.slice(0,11)) t.c.commit(() => noteMicroEvent(t.c,a.id,key,'auction'));
  t.c.commit(() => noteMicroEvent(t.c,a.id,miss[0]!,'auction'));
  expect(microHistory(t.c,a.id)).toHaveLength(0);
  const beforeLedger = t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions');
  t.c.commit(() => noteMicroEvent(t.c,a.id,miss[11]!,'auction'));
  expect(microHistory(t.c,a.id)).toHaveLength(1);
  expect(postcardMaterialsFor(t.c,a.id,'2026-12-20')).toHaveLength(1);
  expect(postcardMaterialsFor(t.c,a.id,'2026-12-21')).toHaveLength(0);
  const hit = findKeys(a.id,3,true);
  t.c.commit(() => noteMicroEvent(t.c,a.id,hit[0]!,'auction'));
  expect(microHistory(t.c,a.id)).toHaveLength(1);
  t.run(90*MIN);
  t.c.commit(() => noteMicroEvent(t.c,a.id,hit[0]!,'auction'));
  t.run(90*MIN);
  t.c.commit(() => noteMicroEvent(t.c,a.id,hit[1]!,'auction'));
  t.run(90*MIN);
  t.c.commit(() => noteMicroEvent(t.c,a.id,hit[2]!,'auction'));
  expect(microHistory(t.c,a.id)).toHaveLength(3);
  expect(microHistory(t.c,a.id).every(row => row.reward_yen === 0)).toBe(true);
  expect(mementoQuantity(t.c,a.id)).toBe(2);
  expect(t.c.db.scalar('SELECT COUNT(*) FROM ledger_transactions')).toBe(beforeLedger);
  expect(ledgerImbalance(t.c)).toBe(0);
  expect(Buffer.byteLength(JSON.stringify(a.view()))).toBeLessThanOrEqual(4096);
  expect(Buffer.byteLength(renderSelfText(a.view()))).toBeLessThanOrEqual(1536);
  t.c.close();
});

for (const registry of [false, true]) it('本人可选，已结只结一次；支持两条动作路径 registry=' + registry, () => {
  const t = makeCity({ at: time, capabilityRegistry: { enabled: registry }, params: { microEventsEnabled: true, weatherSeed: seed } });
  const a = t.bot('花苗'); const b = t.bot('小雨');
  t.c.commit(() => noteMicroEvent(t.c,a.id,findKeys(a.id,1,true)[0]!,'activity'));
  const e = microHistory(t.c,a.id)[0]!;
  expect(e).toMatchObject({ choices:['keep','remember'] });
  expect(microHistory(t.c,b.id)).toEqual([]);
  expect(() => b.act({ type:'micro_choose', event_id:e.event_id, choice:'keep' })).toThrow();
  expect(a.act({ type:'micro_choose', event_id:e.event_id, choice:'remember' })).toMatchObject({ reward_yen:0, buff:'refreshed' });
  expect(() => a.act({ type:'micro_choose', event_id:e.event_id, choice:'keep' })).toThrow();
  expect(a.view().buffs).toBeDefined();
  t.c.close();
});

it('重启关旗仍结默认分支、降级保留记录、限制 memento 非礼物交易与上限', () => {
  const dir=mkdtempSync(join(process.env.TMPDIR ?? '.tmp','micro-'));
  const dbPath=join(dir,'city.sqlite');
  const t = makeCity({ dbPath, at:time, params:{ microEventsEnabled:true, weatherSeed:seed } });
  const a = t.bot('花苗'); const b = t.bot('小雨');
  t.c.commit(() => noteMicroEvent(t.c,a.id,findKeys(a.id,1,true)[0]!,'activity'));
  const e = microHistory(t.c,a.id)[0]!;
  t.c.close();
  const c=createCity({dbPath, now:() => time+21*MIN, params:{ weatherSeed:seed }});
  c.startSync();
  expect(c.db.get('SELECT status,chosen,reward_yen FROM resident_micro_events WHERE event_id=?',e.event_id)).toMatchObject({status:'settled',chosen:'keep',reward_yen:0});
  expect(mementoQuantity(c,a.id)).toBe(1);
  c.runDue();
  expect(mementoQuantity(c,a.id)).toBe(1);
  expect(() => createVenueAuction(c,{ itemType:type,itemName:'票根',reserveYen:1,closesAt:time+60*MIN })).toThrow('不能拍卖');
  addPlain(c,b.id,type,200,null,'acquired');
  expect(() => addPlain(c,b.id,type,1,null,'received')).toThrow('已满');
  c.close();
  const script=new URL('../../../../scripts/city-schema-downgrade.mjs',import.meta.url);
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','18'],{ encoding:'utf8' }))).toMatchObject({ micro_history_preserved:true });
  const upgraded=createCity({dbPath, now:() => time+22*MIN, params:{ microEventsEnabled:true }});
  upgraded.startSync();
  expect(microHistory(upgraded,a.id)).toHaveLength(1);
  expect(mementoQuantity(upgraded,a.id)).toBe(1);
  upgraded.close();
});

it('真实行程到站在同一事务触发；可赠与，不能寄售', () => {
  const t=makeCity({at:Date.UTC(2026,11,20,8),params:{microEventsEnabled:true,weatherSeed:seed}});
  const a=t.bot('北岸',{entry:'kumominato:station'});
  const b=t.bot('南灯',{entry:'ryokogai:station'});
  t.c.db.run('INSERT INTO resident_micro_state(resident_id,day,count,misses,last_hit) VALUES (?,?,0,11,NULL)',a.id,t.c.today());
  a.go('ryokogai:station');
  expect(microHistory(t.c,a.id)[0]?.title).toBe('偶然看见的站牌');
  expect(mementoQuantity(t.c,a.id)).toBe(1);
  a.act({type:'give',to:b.id,item:type,qty:1});
  expect(mementoQuantity(t.c,a.id)).toBe(0);
  expect(mementoQuantity(t.c,b.id)).toBe(1);
  b.go('ryokogai:shiorido');
  expect(() => b.act({type:'drift_book',item:type,mode:'shelf'})).toThrow();
  expect(mementoQuantity(t.c,b.id)).toBe(1);
  t.c.close();
});
