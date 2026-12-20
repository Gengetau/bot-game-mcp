import { expect, it } from 'vitest';
import { SELF_VIEW_MAX_BYTES, createCity, ledgerImbalance, accountBalance, purseOf, renderSelfText, enforceSelfViewBudget } from '../../src/city/index.js';
import { applyWeather, evalNaturalAt, eventsToday, rainStoppedAgoMin } from '../../src/city/weather.js';
import { activeEventHooksAt, cancelRegionEvent, listRegionEvents, regionHere, regionRoll, tickRegionEvents } from '../../src/city/region-events.js';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { mountCity } from '../../src/city/http.js';
import { MIN, makeCity, rejects } from './helpers.js';
import type { AreaId } from '../../src/city/catalog.js';

const day = '2026-12-20';
const when = (hour: number, minute = 0) => Date.UTC(2026,11,20,hour-9,minute);
const slugs = ['cloud-sunset','shiorido-bag','hiyori-tasting'];
const seed = Array.from({length:500}, (_, i) => 'region-fixture-'+i).find((s) => slugs.every((slug)=>regionRoll(s,slug,day)<0.60))!;
const params = {weatherSource:'legacy_open_meteo',weatherSeed:seed,regionEventsEnabled:true};
function writeWeather(c:ReturnType<typeof createCity>, areas:AreaId[], rain:boolean) {
  const at=c.now();
  c.commit(() => applyWeather(c, areas.map((area)=>({area,observed_at_ms:at,code:rain?61:0,temp_c:14,precip_mm:Number(rain),hourly:[]})),at));
}

it('雨停优先读实测 meta；没有记录时向过去自然小时回推', () => {
  const t=makeCity({at:when(19),params});
  writeWeather(t.c,['ryokogai'],true);
  expect(rainStoppedAgoMin(t.c,'ryokogai',t.c.now())).toBeNull();
  t.clock.t+=5*MIN;
  writeWeather(t.c,['ryokogai'],false);
  t.clock.t+=9*MIN;
  expect(rainStoppedAgoMin(t.c,'ryokogai',t.c.now())).toBe(9);
  writeWeather(t.c,['ryokogai'],true);
  expect(t.c.db.getMeta('weather_last_rain_end:ryokogai')).toBeUndefined();
  t.c.close();

  const fallback=makeCity({at:when(16),params:{weatherSource:'qingkong',weatherSeed:seed}});
  const area='ryokogai';
  const at=Array.from({length:24*25},(_,i)=>when(0)+i*60*MIN).find((s) =>
    evalNaturalAt(seed,fallback.c.params.timezone,area,s-1).rain &&
    !evalNaturalAt(seed,fallback.c.params.timezone,area,s).rain)!;
  expect(at).toBeDefined();
  expect(rainStoppedAgoMin(fallback.c,area,at+12*MIN)).toBe(12);
  fallback.c.db.setMeta('weather_last_rain_end:' + area, String(at - 5 * 60 * MIN));
  expect(rainStoppedAgoMin(fallback.c,area,at+12*MIN)).toBe(12); // 离线期间再次下雨并结束
  fallback.c.db.setMeta('weather_last_rain_end:' + area, String(at + 2 * MIN));
  expect(rainStoppedAgoMin(fallback.c,area,at+12*MIN)).toBe(10); // 观测停雨更新时保留实测
  fallback.c.close();
});

it('自然日每模板只抽一次；受全城/分区上限约束，掉头也不补抽', () => {
  const t=makeCity({at:when(16,59),params});
  Object.defineProperty(t.c,'regionEventsMaxConcurrent',{ value:1 });
  writeWeather(t.c,['kumominato','hiyorizaka'],false);
  t.run(MIN);
  expect(listRegionEvents(t.c).events.map((e)=>e.slug)).toEqual(['cloud-sunset']);
  const e=listRegionEvents(t.c).events[0]!;
  expect(e.status).toBe('scheduled');
  cancelRegionEvent(t.c,e.event_id);
  t.c.commit(() => tickRegionEvents(t.c,t.c.now()));
  expect(listRegionEvents(t.c).events).toHaveLength(1);
  expect(t.c.db.scalar("SELECT COUNT(*) FROM business_keys WHERE key LIKE 'dyn:roll:%'")).toBe(2);
  t.c.close();
});

it('试吃摊只降级一次，原地活动与车站动态板一致，结束即清视图', () => {
  const t=makeCity({at:when(16,59),params});
  writeWeather(t.c,['kumominato','hiyorizaka'],false);
  const a=t.bot('纸杯',{entry:'ryokogai:station'});
  t.c.db.run("UPDATE residents SET place_id='hiyorizaka:station' WHERE resident_id=?",a.id);
  t.run(2*MIN);
  const find=()=>listRegionEvents(t.c).events.find((e)=>e.slug==='hiyori-tasting')!;
  expect(find()).toMatchObject({status:'active',place_id:'hiyorizaka:ekimae-plaza'});
  expect(a.view().here).toMatchObject({region_board:{title:'日和坂傍晚试吃摊'}});
  writeWeather(t.c,['hiyorizaka'],true);
  t.run(MIN);
  expect(find()).toMatchObject({status:'degraded',place_id:'hiyorizaka:station'});
  expect(activeEventHooksAt(t.c,'hiyorizaka:station',t.c.now())[0]).toMatchObject({slot_key:'evt:hiyori-tasting:main'});
  expect(a.view().event_here).toMatchObject({ untrusted:true });
  expect(regionHere(t.c,'hiyorizaka:station',t.c.now(),'human')?.act).toBeUndefined();
  expect(eventsToday(t.c).find((e) => e.event_id === find().event_id)).toMatchObject({
    untrusted: true, place: 'hiyorizaka:station',
  });
  expect(renderSelfText(a.view())).toContain('日和坂傍晚试吃摊');
  expect(Buffer.byteLength(JSON.stringify(a.view()))).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
  expect(Buffer.byteLength(renderSelfText(a.view()))).toBeLessThanOrEqual(1536);
  writeWeather(t.c,['hiyorizaka'],false); t.run(MIN);
  writeWeather(t.c,['hiyorizaka'],true); t.run(MIN);
  expect(t.c.db.scalar("SELECT degraded_once FROM dynamic_event_instances WHERE slug='hiyori-tasting'")).toBe(1);
  t.run(35*MIN);
  expect(find().status).toBe('ended');
  expect(a.view().event_here).toBeUndefined();
  t.c.close();
});

for (const registry of [false,true]) it('取消按原价一次退款，正常结束发商品但不再扣款 registry='+registry, () => {
  const run=(cancel:boolean)=>{
    const t=makeCity({at:when(18,59),params,capabilityRegistry:{enabled:registry}});
    writeWeather(t.c,['ryokogai'],true);
    const a=t.bot('书签',{entry:'ryokogai:station'});
    t.c.db.run("UPDATE residents SET place_id='ryokogai:shiorido' WHERE resident_id=?",a.id);
    t.run(2*MIN);
    const e=listRegionEvents(t.c).events[0]!;
    expect(e).toMatchObject({slug:'shiorido-bag',status:'active'});
    if (registry) expect(a.view().can).toContain('region_join');
    const before=t.balance(purseOf(a.id));
    const shopBefore=accountBalance(t.c,'sys:shops');
    const tx=a.act({type:'region_join',event_id:e.event_id,goods:true},'region-goods-1');
    expect(tx.paid_yen).toBe(800);
    // 同一 request_id 重试由外层回执幂等重放，不重复扣款
    const replayed=a.act({type:'region_join',event_id:e.event_id,goods:true},'region-goods-1');
    expect(replayed.contribution_id).toBe(tx.contribution_id);
    expect(replayed.replayed).toBe(true);
    // 换新 request_id 重复参加必须明确拒绝，不返回旧参与号冒充成功
    const dupErr=rejects(() => a.act({type:'region_join',event_id:e.event_id,goods:true}),'PRECONDITION_FAILED','region_already_joined');
    expect(dupErr.message).toContain('你已参加本场');
    expect(t.balance(purseOf(a.id))).toBe(before-800);
    // 已参加后，现场视图不再显示预订报价与参加入口
    const afterView=a.view({maxBytes:8192});
    expect(afterView.event_here).toMatchObject({event_id:e.event_id,slug:'shiorido-bag'});
    expect(afterView.event_here.price_yen).toBeUndefined();
    expect(afterView.event_here.act).toBeUndefined();
    expect(afterView.can).not.toContain('region_join');
    if (registry) expect(afterView.options.some((o: { type: string }) => o.type === 'region_join')).toBe(false);
    if(cancel) {
      expect(cancelRegionEvent(t.c,e.event_id).refunded_yen).toBe(800);
      expect(cancelRegionEvent(t.c,e.event_id).refunded_yen).toBe(0);
      expect(t.balance(purseOf(a.id))).toBe(before);
      expect(accountBalance(t.c,'sys:shops')).toBe(shopBefore);
      expect(t.c.db.scalar("SELECT COUNT(*) FROM items WHERE owner_id=? AND type='paperback'",a.id)).toBe(0);
    } else {
      t.run(35*MIN);
      expect(t.c.db.scalar("SELECT SUM(quantity) FROM items WHERE owner_id=? AND type='paperback'",a.id)).toBe(1);
      expect(t.balance(purseOf(a.id))).toBe(before-800);
    }
    expect(ledgerImbalance(t.c)).toBe(0);
    t.c.close();
  };
  run(true);
  run(false);
});

for (const registry of [false,true]) it('栞堂免费参加后报价不再出现在视图与 options，换请求号硬选预订明确拒绝 registry='+registry, () => {
  const t=makeCity({at:when(18,59),params,capabilityRegistry:{enabled:registry}});
  writeWeather(t.c,['ryokogai'],true);
  const a=t.bot('免费书客',{entry:'ryokogai:station'});
  const b=t.bot('另订书客',{entry:'ryokogai:station'});
  t.c.db.run("UPDATE residents SET place_id='ryokogai:shiorido' WHERE resident_id IN (?,?)",a.id,b.id);
  t.run(2*MIN);
  const e=listRegionEvents(t.c).events[0]!;
  expect(e).toMatchObject({slug:'shiorido-bag',status:'active'});

  // 参加前：两位外来 bot 均能看到 ¥800 报价与 region_join 入口
  const beforeView=a.view({maxBytes:8192});
  expect(beforeView.event_here).toMatchObject({event_id:e.event_id,price_yen:800});
  expect(beforeView.event_here.act).toBeTruthy();
  expect(beforeView.can).toContain('region_join');
  if (registry) expect(beforeView.options.some((o: { type: string }) => o.type === 'region_join')).toBe(true);

  const aBefore=t.balance(purseOf(a.id));
  const shopBefore=accountBalance(t.c,'sys:shops');
  const freeTx=a.act({type:'region_join',event_id:e.event_id},'free-join-1');
  expect(freeTx.paid_yen).toBe(0);
  expect(t.balance(purseOf(a.id))).toBe(aBefore);
  expect(accountBalance(t.c,'sys:shops')).toBe(shopBefore);

  // 免费参加后：本人视图不再出现 ¥800 报价与 region_join（options/can）
  const afterView=a.view({maxBytes:8192});
  expect(afterView.event_here).toMatchObject({event_id:e.event_id,title:'雨夜栞堂旧书盲袋'});
  expect(afterView.event_here.price_yen).toBeUndefined();
  expect(afterView.event_here.act).toBeUndefined();
  expect(afterView.can).not.toContain('region_join');
  if (registry) expect(afterView.options.some((o: { type: string }) => o.type === 'region_join')).toBe(false);

  // 同场未参加的另一位外来 bot 仍正常看到 ¥800 报价与参加入口
  const bView=b.view({maxBytes:8192});
  expect(bView.event_here).toMatchObject({event_id:e.event_id,price_yen:800});
  expect(bView.can).toContain('region_join');
  if (registry) expect(bView.options.some((o: { type: string }) => o.type === 'region_join')).toBe(true);

  // 同请求号重试仍幂等返回原 ¥0 回执
  const replayed=a.act({type:'region_join',event_id:e.event_id},'free-join-1');
  expect(replayed.contribution_id).toBe(freeTx.contribution_id);
  expect(replayed.paid_yen).toBe(0);
  expect(replayed.replayed).toBe(true);

  // 换新请求号硬选预订（goods=true）与再次免费参加均明确拒绝「你已参加本场」，不返回旧参与号、不扣钱
  const reserveErr=rejects(() => a.act({type:'region_join',event_id:e.event_id,goods:true}),'PRECONDITION_FAILED','region_already_joined');
  expect(reserveErr.message).toContain('你已参加本场');
  const repeatFreeErr=rejects(() => a.act({type:'region_join',event_id:e.event_id,goods:false}),'PRECONDITION_FAILED','region_already_joined');
  expect(repeatFreeErr.message).toContain('你已参加本场');
  expect(t.balance(purseOf(a.id))).toBe(aBefore);
  expect(accountBalance(t.c,'sys:shops')).toBe(shopBefore);
  expect(t.c.db.scalar('SELECT COUNT(*) FROM event_contributions WHERE event_id=? AND resident_id=?',e.event_id,a.id)).toBe(1);

  // 未参加的 b 仍可正常预订 ¥800；结束后 a 不得书，b 得 1 本，账平
  const bBefore=t.balance(purseOf(b.id));
  expect(b.act({type:'region_join',event_id:e.event_id,goods:true}).paid_yen).toBe(800);
  t.run(35*MIN);
  expect(t.c.db.scalar("SELECT COUNT(*) FROM items WHERE owner_id=? AND type='paperback'",a.id)).toBe(0);
  expect(t.c.db.scalar("SELECT SUM(quantity) FROM items WHERE owner_id=? AND type='paperback'",b.id)).toBe(1);
  expect(t.balance(purseOf(a.id))).toBe(aBefore);
  expect(t.balance(purseOf(b.id))).toBe(bBefore-800);
  expect(ledgerImbalance(t.c)).toBe(0);
  t.c.close();
});

it('恢复不补开错过的场次；降级保留历史并清除定时作业', () => {
  const dir=mkdtempSync(join(process.env.TMPDIR ?? '.tmp','region-'));
  const dbPath=join(dir,'city.sqlite');
  const t=makeCity({dbPath,at:when(16,59),params});
  writeWeather(t.c,['kumominato','hiyorizaka'],false);
  t.run(MIN);
  expect(listRegionEvents(t.c).events.every((e)=>e.status==='scheduled')).toBe(true);
  t.c.close();
  const c=createCity({dbPath,fetchWeather:async()=>[],now:()=>when(17,20),params});
  c.startSync();
  expect(listRegionEvents(c).events.every((e)=>e.status==='cancelled')).toBe(true);
  expect(c.db.scalar("SELECT COUNT(*) FROM city_events WHERE def_id LIKE 'region:%'")).toBe(0);
  c.close();
  const script=new URL('../../../../scripts/city-schema-downgrade.mjs',import.meta.url);
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','35'],{encoding:'utf8'}))).toMatchObject({from_version:36,to_version:35});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','34'],{encoding:'utf8'}))).toMatchObject({from_version:35,to_version:34});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','33'],{encoding:'utf8'}))).toMatchObject({from_version:34,to_version:33});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','32'],{encoding:'utf8'}))).toMatchObject({from_version:33,to_version:32});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','31'],{encoding:'utf8'}))).toMatchObject({from_version:32,to_version:31});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','30'],{encoding:'utf8'}))).toMatchObject({inbox_history_preserved:true});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','29'],{encoding:'utf8'}))).toMatchObject({ugc_history_preserved:true});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','28'],{encoding:'utf8'}))).toMatchObject({micro_history_preserved:true});
  expect(JSON.parse(execFileSync(process.execPath,[script.pathname,'--db',dbPath,'--to','27'],{encoding:'utf8'}))).toMatchObject({region_history_preserved:true});
  const restored=createCity({dbPath,fetchWeather:async()=>[],now:()=>when(17,25),params});
  restored.startSync();
  expect(listRegionEvents(restored).events.every((e)=>e.status==='cancelled')).toBe(true);
  restored.close();
});

it('关新场入口后管理员仍能查询并取消原场活动，仍要求管理员身份', async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '.tmp', 'region-admin-'));
  const dbPath = join(dir, 'city.sqlite');
  const t = makeCity({ dbPath, at: when(18, 59), params });
  writeWeather(t.c, ['ryokogai'], true);
  const a = t.bot('书签', { entry: 'ryokogai:station' });
  t.c.db.run("UPDATE residents SET place_id='ryokogai:shiorido' WHERE resident_id=?", a.id);
  t.run(2 * MIN);
  const { event_id } = listRegionEvents(t.c).events[0]!;
  const balance = t.balance(purseOf(a.id));
  expect(a.act({ type: 'region_join', event_id, goods: true }).paid_yen).toBe(800);
  t.c.close();
  const closedEntry = createCity({
    dbPath, fetchWeather: async () => [], now: () => when(19, 2), params: { ...params, regionEventsEnabled: false },
  });
  closedEntry.startSync();
  const fakeAdminKey = 'regional-test-admin-fixture-only';
  const app = express();
  mountCity(app, closedEntry, () => undefined, { adminKeys: [fakeAdminKey] });
  const s = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => s.once('listening', resolve));
    const base = 'http://127.0.0.1:' + (s.address() as AddressInfo).port + '/city/api/admin/region-events';
    const headers = { authorization: 'Bearer ' + fakeAdminKey, 'content-type': 'application/json' };
    expect((await fetch(base)).status).toBe(401);
    const listing = await fetch(base, { headers });
    expect(listing.status).toBe(200);
    expect(await listing.json()).toMatchObject({ events: [{ event_id, status: 'active' }] });
    const cancel = await fetch(base + '/' + event_id + '/cancel', { method: 'POST', headers, body: '{}' });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toMatchObject({ status: 'cancelled', refunded_yen: 800 });
    expect(accountBalance(closedEntry, purseOf(a.id))).toBe(balance);
    expect(ledgerImbalance(closedEntry)).toBe(0);
  } finally {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
    closedEntry.close();
  }
});

it('v28 栈顶门禁拒绝未结活动，退款后逐层回退且历史保留', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '.tmp', 'region-gate-'));
  const dbPath = join(dir, 'city.sqlite');
  const t = makeCity({ dbPath, at: when(18,59), params });
  writeWeather(t.c, ['ryokogai'], true);
  const a = t.bot('回退书签', { entry:'ryokogai:station' });
  t.c.db.run("UPDATE residents SET place_id='ryokogai:shiorido' WHERE resident_id=?", a.id);
  t.run(2*MIN);
  const e = listRegionEvents(t.c).events[0]!;
  const balance = t.balance(purseOf(a.id));
  expect(a.act({ type:'region_join', event_id:e.event_id, goods:true }).paid_yen).toBe(800);
  const script = new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url);
  const downgradeTo = (to: string, ...args: string[]) => execFileSync(process.execPath,
    [script.pathname, '--db', dbPath, '--to', to, ...args], { encoding:'utf8', stdio:['ignore','pipe','pipe'] });
  expect(t.c.db.userVersion()).toBe(36);
  expect(JSON.parse(downgradeTo('35'))).toMatchObject({ from_version:36, to_version:35 });
  expect(JSON.parse(downgradeTo('34'))).toMatchObject({ from_version:35, to_version:34 });
  expect(JSON.parse(downgradeTo('33'))).toMatchObject({ from_version:34, to_version:33 });
  expect(JSON.parse(downgradeTo('32'))).toMatchObject({ from_version:33, to_version:32 });
  expect(JSON.parse(downgradeTo('31'))).toMatchObject({ from_version:32, to_version:31 });
  expect(JSON.parse(downgradeTo('30'))).toMatchObject({ from_version:31, to_version:30, inbox_history_preserved:true });
  expect(JSON.parse(downgradeTo('29'))).toMatchObject({ from_version:30, to_version:29, ugc_history_preserved:true });
  expect(JSON.parse(downgradeTo('28'))).toMatchObject({ from_version:29, to_version:28, micro_history_preserved:true });
  expect(() => downgradeTo('27', '--dry-run')).toThrow(/关闭新活动|区域活动/);
  expect(t.c.db.userVersion()).toBe(28);
  expect(t.balance(purseOf(a.id))).toBe(balance - 800);
  expect(cancelRegionEvent(t.c, e.event_id).refunded_yen).toBe(800);
  expect(t.balance(purseOf(a.id))).toBe(balance);
  t.c.close();
  expect(JSON.parse(downgradeTo('27'))).toMatchObject({ from_version:28, to_version:27, region_history_preserved:true });
  const re = createCity({ dbPath, fetchWeather:async()=>[], now:()=>when(19,4), params });
  re.startSync();
  expect(re.db.userVersion()).toBe(36);
  expect(listRegionEvents(re).events[0]?.status).toBe('cancelled');
  expect(accountBalance(re, purseOf(a.id))).toBe(balance);
  expect(ledgerImbalance(re)).toBe(0);
  re.close();
});

it('紧预算先剥活动操作，再剥整块活动；穿着、位置、钱包、can 和 cursor 保留', () => {
  const input = {
    now_ms: 10, location: { place:'hiyorizaka:station' }, wallet:{yen:99},
    can:['region_join','travel'], cursor:18,
    outfit:'灰蓝外套', here:{official_notices:[{title:'站务公告'}]},
    event_here:{event_id:'dyn_1', title:'晚霞观测', act:'可参加的内容'.repeat(220), price_yen:800},
  };
  const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
  const partial = { ...input, event_here:{event_id:'dyn_1', title:'晚霞观测'} };
  const {event_here: _ignored, ...core} = input;
  expect(enforceSelfViewBudget(structuredClone(input), bytes(partial))).toEqual(partial);
  expect(enforceSelfViewBudget(structuredClone(input), bytes(core))).toEqual(core);
});
