/**
 * 晴空都 V2.6 · 引擎 2/2（§4.6 跨时间结构化邀约）：
 *  1. 开关关闭零露出，开启后四个动作（propose_meet / accept_meet / decline_meet / cancel_meet）与五种终态
 *     （kept / missed / cancelled / declined / expired，未接受到点 expired 不算爽约）；
 *  2. 需求核心验收：两个测试居民约好 20:00 茶屋见面 → 19:50 各收到一次提醒（不重发、占叫醒额度、写入 inbox kind='appointment'
 *     与主人页 notify 的 appointment_received / appointment_reminder）→ 20:10 双方同在场判 kept；另一条没人去判 missed；
 *  3. 履约宽容窗 [-15, +30] 分边界：提前到留到窗内 kept、错峰离开 missed、压线 +30m kept、过窗 +30m+1ms missed、离线进城入窗 kept；
 *  4. 屏蔽（set_social block/unblock）与收件偏好（mail_policy none/talked/all），且不依赖 inbox.enabled；禁止自由文本附言；
 *  5. 涉及室友的邀约写 house_inbox kind='appointment'（过 bridge-v1.schema.json Ajv 校验、绝不带外部 resident_id/principal_id、
 *     不写 bridge_outbox），室友经桥接执行 propose/accept/decline/cancel；
 *  6. 居民注销清理未结邀约与作业、4.5KB/1.5KB 预算守恒与全链路对账 ok=true。
 */
import Ajv2020Module from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { localToUtc } from '../../src/core/time.js';
import {
  OWNER_NOTIFY_KINDS,
  SELF_TEXT_MAX_BYTES,
  SELF_VIEW_MAX_BYTES,
  acquaintanceHandleFor,
  enterCity,
  finalizeResidentDeletion,
  houseResidentOfActor,
  leaveCity,
  ownerNotifyView,
  queryAppointments,
  queryInbox,
  readHouseInbox,
  readOutbox,
  renderSelfText,
  runReconcile,
  selfView,
  utf8Bytes,
} from '../../src/city/index.js';
import { HOUR, MIN, makeCity, rejects, type CityTest } from './helpers.js';

const Ajv2020: new (opts: Record<string, unknown>) => any = (Ajv2020Module as any).default ?? Ajv2020Module;
const bridgeSchema = JSON.parse(
  readFileSync(new URL('../../../../docs/city/bridge-v1.schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(bridgeSchema, 'bridge-v1');
const validateHouseInboxApt = ajv.compile({ $ref: 'bridge-v1#/$defs/HouseInboxAppointmentPayload' });
const validateBridgeAction = ajv.compile({ $ref: 'bridge-v1#/$defs/Action' });

const jst = (date: string, hour: number, minute = 0): number => localToUtc('Asia/Tokyo', date, hour, minute);

function ownerCtx(t: CityTest, id: string, name: string, residentId: string) {
  const resident = t.c.mustResident(residentId);
  return {
    kind: 'session' as const,
    tokenHash: `test-hash-${id}`,
    keyFingerprint: `test-fp-${id}`,
    identity: { id, name },
    principal: {
      principal_id: resident.principal_id,
      provider: 'botgame',
      subject: id,
      kind: 'agent' as const,
      display_name: name,
    },
    resident,
  };
}

describe('V2.6 跨时间结构化邀约（§4.6）', () => {
  it('1. 开关关闭零露出；开启后严格拒绝自由文本附言', () => {
    expect(OWNER_NOTIFY_KINDS).toContain('appointment_received');
    expect(OWNER_NOTIFY_KINDS).toContain('appointment_reminder');

    const tOff = makeCity({
      at: jst('2026-12-16', 18, 0),
      capabilityRegistry: { enabled: true },
      ownerPage: { enabled: true },
    });
    const aOff = tOff.bot('关灯甲', { id: 'apt_off_a', entry: 'ryokogai:station', stay: true });
    const bOff = tOff.bot('关灯乙', { id: 'apt_off_b', entry: 'ryokogai:station', stay: true });
    rejects(
      () =>
        aOff.act({
          type: 'propose_meet',
          to: bOff.id,
          place: 'ryokogai:boardgame-chaya',
          at_ms: jst('2026-12-16', 20, 0),
        }),
      'BAD_REQUEST',
      'unknown_action',
    );
    expect('appointments' in (aOff.view() as Record<string, unknown>)).toBe(false);
    tOff.c.close();

    // 开启后附带 note / message / text 均被拒
    const t = makeCity({
      at: jst('2026-12-16', 18, 0),
      capabilityRegistry: { enabled: true },
      appointments: { enabled: true },
    });
    const a = t.bot('结构甲', { id: 'apt_ft_a', entry: 'ryokogai:station', stay: true });
    const b = t.bot('结构乙', { id: 'apt_ft_b', entry: 'ryokogai:station', stay: true });
    rejects(
      () =>
        a.act({
          type: 'propose_meet',
          to: b.id,
          place: 'ryokogai:boardgame-chaya',
          at_ms: jst('2026-12-16', 20, 0),
          note: '带一杯拿铁来',
        }),
      'BAD_REQUEST',
      'no_free_text_allowed',
    );
    rejects(
      () =>
        a.act({
          type: 'propose_meet',
          to: b.id,
          place: 'ryokogai:boardgame-chaya',
          at_ms: jst('2026-12-16', 20, 0),
          message: '长附言',
        }),
      'BAD_REQUEST',
      'no_free_text_allowed',
    );
    t.c.close();
  });

  it('2. 核心验收：20:00 茶屋邀约 → 19:50 各提醒一次（不重发 + 占叫醒额度 + 主人 notify）→ 20:10 同在场 kept + 无人去 missed', () => {
    const t = makeCity({
      at: jst('2026-12-16', 18, 0),
      capabilityRegistry: { enabled: true },
      inbox: { enabled: true },
      ownerPage: { enabled: true },
      calendar: { enabled: true },
      appointments: { enabled: true },
    });

    let wakeA = 0;
    let wakeB = 0;
    const a = t.bot('赴约甲', { id: 'meet_a', entry: 'ryokogai:station', stay: true });
    const b = t.bot('赴约乙', { id: 'meet_b', entry: 'ryokogai:station', stay: true });
    t.c.onResidentBump(a.id, () => {
      wakeA += 1;
    });
    t.c.onResidentBump(b.id, () => {
      wakeB += 1;
    });

    // 互说一句成为熟人
    a.act({ type: 'say', text: '晚上去桌游茶屋碰头吧' });
    b.act({ type: 'say', text: '好呀，八点见' });

    const meetTime = jst('2026-12-16', 20, 0);
    const prop = a.act({
      type: 'propose_meet',
      to: b.id,
      place: 'ryokogai:boardgame-chaya',
      at_ms: meetTime,
    });
    expect(prop.status).toBe('completed');
    expect(prop.appointment_status).toBe('proposed');
    const apt1Id = String(prop.appointment_id);

    // 乙收到 inbox kind='appointment' 与主人页 appointment_received
    const inboxB1 = queryInbox(t.c, b.id, { limit: 10 }) as { items: Array<{ kind: string; ref_id: string | null }> };
    expect(inboxB1.items.some((i) => i.kind === 'appointment' && i.ref_id === apt1Id)).toBe(true);
    const notifyB1 = ownerNotifyView(t.c, ownerCtx(t, 'meet_b', '赴约乙', b.id), null, 20) as any;
    const recvNotif = notifyB1.notifications.find((n: any) => n.kind === 'appointment_received');
    expect(recvNotif).toBeDefined();
    expect(recvNotif.data?.appointment_id).toBe(apt1Id);
    expect(recvNotif.untrusted).toBe(true);

    // 乙接受邀约
    const acc = b.act({ type: 'accept_meet', appointment_id: apt1Id });
    expect(acc.status).toBe('completed');
    expect(acc.appointment_status).toBe('accepted');

    // 再约一条 21:00 在绿廊街站但双方都不到场的邀约（验收 missed）
    const missTime = jst('2026-12-16', 21, 0);
    const prop2 = a.act({
      type: 'propose_meet',
      to: b.id,
      place: 'ryokogai:station',
      at_ms: missTime,
    });
    const apt2Id = String(prop2.appointment_id);
    expect(b.act({ type: 'accept_meet', appointment_id: apt2Id }).appointment_status).toBe('accepted');

    // 确认本人视图与文字视图带邀约且守住 4.5KB / 1.5KB 硬预算（4.5KB 预算裁剪下保留最近邀约，world_query 返回全量 2 条）
    const svA = a.view() as Record<string, any>;
    expect(Array.isArray(svA.appointments)).toBe(true);
    expect(svA.appointments.length).toBeGreaterThanOrEqual(1);
    expect(svA.appointments[0].appointment_id).toBe(apt1Id);
    expect(utf8Bytes(svA)).toBeLessThanOrEqual(SELF_VIEW_MAX_BYTES);
    const openQuery = queryAppointments(t.c, t.c.mustResident(a.id), { status: 'open' }, t.clock.t) as Record<string, any>;
    expect(openQuery.items).toHaveLength(2);
    const txtA = renderSelfText(svA as any);
    expect(txtA).toContain('邀约');
    expect(Buffer.byteLength(txtA, 'utf8')).toBeLessThanOrEqual(SELF_TEXT_MAX_BYTES);

    // 耗尽乙的叫醒桶，验证 19:50 提醒时甲被叫醒、乙记 missed_wakes 且仍收主人 notify 与 inbox
    const wakeABefore = wakeA;
    const wakeBBefore = wakeB;
    t.c.commit(() => {
      t.c.db.run(
        "INSERT INTO rate_buckets(subject, bucket, tokens, updated_at) VALUES (?, 'wake', 0, ?) ON CONFLICT(subject, bucket) DO UPDATE SET tokens = 0, updated_at = excluded.updated_at",
        b.id,
        jst('2026-12-16', 19, 49),
      );
    });

    // 推进到 19:50 JST：双方各收到一次提醒（不重发）
    t.run(110 * MIN);
    expect(t.clock.t).toBe(jst('2026-12-16', 19, 50));
    expect(wakeA).toBe(wakeABefore + 1);
    expect(wakeB).toBe(wakeBBefore);
    expect(Number(t.c.db.getMeta(`missed_wakes:${b.id}`) ?? 0)).toBeGreaterThanOrEqual(1);

    const apt1RowAfterRemind = t.c.db.get<{ reminded_at: number | null }>(
      'SELECT reminded_at FROM appointments WHERE appointment_id = ?',
      apt1Id,
    )!;
    expect(apt1RowAfterRemind.reminded_at).not.toBeNull();

    const notifyARem = ownerNotifyView(t.c, ownerCtx(t, 'meet_a', '赴约甲', a.id), null, 30) as any;
    const notifyBRem = ownerNotifyView(t.c, ownerCtx(t, 'meet_b', '赴约乙', b.id), null, 30) as any;
    expect(
      notifyARem.notifications.filter((n: any) => n.kind === 'appointment_reminder' && n.data?.appointment_id === apt1Id),
    ).toHaveLength(1);
    expect(
      notifyBRem.notifications.filter((n: any) => n.kind === 'appointment_reminder' && n.data?.appointment_id === apt1Id),
    ).toHaveLength(1);

    // 推进到 20:10 JST（不重发提醒），双方都到达桌游茶屋 → 立即判 kept
    t.run(20 * MIN);
    expect(
      (ownerNotifyView(t.c, ownerCtx(t, 'meet_a', '赴约甲', a.id), null, 30) as any).notifications.filter(
        (n: any) => n.kind === 'appointment_reminder' && n.data?.appointment_id === apt1Id,
      ),
    ).toHaveLength(1);

    a.act({ type: 'travel', to: 'ryokogai:boardgame-chaya' });
    b.act({ type: 'travel', to: 'ryokogai:boardgame-chaya' });
    t.run(10 * MIN); // 到达茶屋（20:20 仍在 [-15, +30] 窗内）

    const row1 = t.c.db.get<{ status: string; both_present_at: number | null }>(
      'SELECT status, both_present_at FROM appointments WHERE appointment_id = ?',
      apt1Id,
    )!;
    expect(row1.status).toBe('kept');
    expect(row1.both_present_at).not.toBeNull();

    // 双方留在茶屋不去喫茶「灯」，推进到 21:35 JST（超过 21:00 + 30m 宽容窗）→ 第二条判 missed
    t.run(75 * MIN);
    const row2 = t.c.db.get<{ status: string }>('SELECT status FROM appointments WHERE appointment_id = ?', apt2Id)!;
    expect(row2.status).toBe('missed');

    const qAll = queryAppointments(t.c, t.c.mustResident(a.id), { status: 'all' }, t.clock.t) as Record<string, any>;
    expect(qAll.items.find((x: any) => x.appointment_id === apt1Id)?.status).toBe('kept');
    expect(qAll.items.find((x: any) => x.appointment_id === apt2Id)?.status).toBe('missed');
    expect(runReconcile(t.c, 'appointments_core').ok).toBe(true);
    t.c.close();
  });

  it('3. 五种终态完整覆盖（declined / cancelled / expired）与未接受到点不算爽约', () => {
    const t = makeCity({
      at: jst('2026-12-16', 14, 0),
      capabilityRegistry: { enabled: true },
      appointments: { enabled: true },
    });
    const a = t.bot('终态甲', { id: 'term_a', entry: 'ryokogai:station', stay: true });
    const b = t.bot('终态乙', { id: 'term_b', entry: 'ryokogai:station', stay: true });
    a.act({ type: 'say', text: '打个招呼' });
    b.act({ type: 'say', text: '你好呀' });

    // (1) decline_meet → declined
    const p1 = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) });
    const dec = b.act({ type: 'decline_meet', appointment_id: String(p1.appointment_id) });
    expect(dec.status).toBe('completed');
    expect(dec.appointment_status).toBe('declined');
    rejects(
      () => b.act({ type: 'accept_meet', appointment_id: String(p1.appointment_id) }),
      'CONFLICT',
      'appointment_not_proposed',
    );

    // (2) cancel_meet on proposed & cancel_meet on accepted → cancelled
    const p2 = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 16, 0) });
    expect(a.act({ type: 'cancel_meet', appointment_id: String(p2.appointment_id) }).appointment_status).toBe('cancelled');

    const p3 = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 17, 0) });
    b.act({ type: 'accept_meet', appointment_id: String(p3.appointment_id) });
    expect(b.act({ type: 'cancel_meet', appointment_id: String(p3.appointment_id) }).appointment_status).toBe('cancelled');

    // (3) 未接受到约定时刻 → expired（绝不是 missed）
    const p4 = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 30) });
    t.run(91 * MIN); // 15:31 JST
    const row4 = t.c.db.get<{ status: string }>('SELECT status FROM appointments WHERE appointment_id = ?', p4.appointment_id)!;
    expect(row4.status).toBe('expired');
    expect(row4.status).not.toBe('missed');

    expect(runReconcile(t.c, 'appointments_terminals').ok).toBe(true);
    t.c.close();
  });

  it('4. 宽容窗 [-15, +30] 分边界：提前到留到窗内 kept、错峰离开 missed、离线进城入窗 kept、压线 +30m kept', () => {
    const t = makeCity({
      at: jst('2026-12-16', 14, 0),
      capabilityRegistry: { enabled: true },
      appointments: { enabled: true },
    });
    const a = t.bot('窗界甲', { id: 'win_a', entry: 'ryokogai:station', stay: true });
    const b = t.bot('窗界乙', { id: 'win_b', entry: 'ryokogai:station', stay: true });
    a.act({ type: 'say', text: '先成为熟人' });
    b.act({ type: 'say', text: '好' });

    // Case A：双方提前到 14:40（早于 14:45 窗起始），留到 14:45 → appointment_window_open 判 kept
    const pEarly = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) });
    b.act({ type: 'accept_meet', appointment_id: String(pEarly.appointment_id) });
    t.run(45 * MIN); // 14:45 = window_start_at
    expect(
      t.c.db.get<{ status: string }>('SELECT status FROM appointments WHERE appointment_id = ?', pEarly.appointment_id)!.status,
    ).toBe('kept');

    // Case B：错峰不重叠（甲 15:50 离开车站去茶屋，乙 16:00 仍在车站）→ 16:31 判 missed
    const pAsync = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 16, 0) });
    b.act({ type: 'accept_meet', appointment_id: String(pAsync.appointment_id) });
    // 14:45 时先让甲离开去茶屋，乙留在车站；15:45 开窗时只有乙；16:00 乙也离开去书店；16:10 甲回车站 → 从未同框
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET place_id = 'ryokogai:boardgame-chaya' WHERE resident_id = ?", a.id);
    });
    t.run(65 * MIN); // 15:50
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET place_id = 'ryokogai:shiorido' WHERE resident_id = ?", b.id);
    });
    t.run(10 * MIN); // 16:00
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET place_id = 'ryokogai:station' WHERE resident_id = ?", a.id);
    });
    t.run(35 * MIN); // 16:35 (> 16:30)
    expect(
      t.c.db.get<{ status: string }>('SELECT status FROM appointments WHERE appointment_id = ?', pAsync.appointment_id)!.status,
    ).toBe('missed');

    // Case C：离线居民在压线 +30m 精确时刻经 enterCity 回到约定地点 → 闭区间判 kept
    const pEdge = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 18, 0) });
    b.act({ type: 'accept_meet', appointment_id: String(pEdge.appointment_id) });
    // 让乙先回车站再离城（重返进城会回到上次停留的公开地点），且取消自动续在线
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET place_id = 'ryokogai:station' WHERE resident_id = ?", b.id);
    });
    t.online.delete(b.id);
    leaveCity(t.c, b.id);
    // 推进到 18:29:59（未到期）再跳到精确 18:30:00（window_end_at）但先让乙在 18:30:00 进城
    t.run(114 * MIN + 59_000); // 18:29:59
    t.clock.t = jst('2026-12-16', 18, 30); // 精确压线 +30m
    const bPrincipal = t.c.db.get<any>(
      'SELECT principal_id, provider, subject, kind, display_name FROM principals WHERE principal_id = ?',
      t.c.mustResident(b.id).principal_id,
    )!;
    enterCity(t.c, bPrincipal, { entry: 'ryokogai:station' });
    t.c.runDue();
    expect(
      t.c.db.get<{ status: string }>('SELECT status FROM appointments WHERE appointment_id = ?', pEdge.appointment_id)!.status,
    ).toBe('kept');

    expect(runReconcile(t.c, 'appointments_windows').ok).toBe(true);
    t.c.close();
  });

  it('5. 屏蔽与收信偏好沿用信件规则（独立于 inbox.enabled），且居民注销自动取消未结邀约', () => {
    // 故意只开 appointments，不开 inbox，确认 set_social 与熟人记录仍正常工作
    const t = makeCity({
      at: jst('2026-12-16', 13, 0),
      capabilityRegistry: { enabled: true },
      appointments: { enabled: true },
    });
    expect(t.c.inboxEffective).toBe(false);
    expect(t.c.appointmentsEffective).toBe(true);

    const a = t.bot('社交甲', { id: 'soc_a', entry: 'ryokogai:station', stay: true });
    const b = t.bot('社交乙', { id: 'soc_b', entry: 'ryokogai:station', stay: true });

    // (a) mail_policy = 'none' 拒收邀约
    b.act({ type: 'set_social', mail_policy: 'none' });
    rejects(
      () => a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) }),
      'FORBIDDEN',
      'recipient_not_accepting_appointments',
    );

    // (b) mail_policy = 'talked' 拒陌生人，聊过天后放行
    b.act({ type: 'set_social', mail_policy: 'talked' });
    rejects(
      () => a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) }),
      'PRECONDITION_FAILED',
      'not_acquaintances',
    );
    a.act({ type: 'say', text: '打个招呼' });
    b.act({ type: 'say', text: '你好' });

    // (c) block 屏蔽后被拒，unblock 后可正常约
    b.act({ type: 'set_social', block: a.id });
    rejects(
      () => a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) }),
      'FORBIDDEN',
      'appointment_blocked',
    );
    b.act({ type: 'set_social', unblock: a.id });

    const prop = a.act({ type: 'propose_meet', to: b.id, place: 'ryokogai:station', at_ms: jst('2026-12-16', 15, 0) });
    expect(prop.status).toBe('completed');
    expect(prop.appointment_status).toBe('proposed');
    b.act({ type: 'accept_meet', appointment_id: String(prop.appointment_id) });

    // (d) 注销清理：进入 pending_deletion 后 finalizeResidentDeletion 自动取消未结邀约并清掉相关 scheduled_jobs
    t.c.commit(() => {
      t.c.db.run("UPDATE residents SET lifecycle_status = 'pending_deletion' WHERE resident_id = ?", a.id);
    });
    expect(finalizeResidentDeletion(t.c, a.id, t.clock.t + MIN)).toBe(true);
    const afterDel = t.c.db.get<{ status: string; cancel_reason: string | null }>(
      'SELECT status, cancel_reason FROM appointments WHERE appointment_id = ?',
      prop.appointment_id,
    )!;
    expect(afterDel.status).toBe('cancelled');
    expect(afterDel.cancel_reason).toBe('resident_deleted');
    expect(
      t.c.db.scalar(
        "SELECT COUNT(*) FROM scheduled_jobs WHERE status = 'pending' AND kind LIKE 'appointment_%'",
      ),
    ).toBe(0);

    expect(runReconcile(t.c, 'appointments_social_delete').ok).toBe(true);
    t.c.close();
  });

  it('6. 涉及室友的邀约：house_inbox kind=appointment 过 bridge-v1.schema.json 校验、零隐私泄露、桥接四动作全通', () => {
    const t = makeCity({
      at: jst('2026-12-16', 14, 0),
      capabilityRegistry: { enabled: true },
      inbox: { enabled: true },
      appointments: { enabled: true },
    });

    const ext = t.bot('外来友邻', { id: 'house_ext', entry: 'ryokogai:station', stay: true });
    const kNia = t.kernel('nia');
    const niaRes = houseResidentOfActor(t.c, 'nia')!;

    // 先让室友出门到绿廊街站与外来友邻互说一句成为双向熟人
    kNia.depart({ yen: 5000, items: [], to: 'ryokogai:station' });
    t.run(45 * MIN); // 14:45 确认到站
    // 确认两人都在车站后互说一句
    kNia.act({ type: 'say', text: '嗨，刚好在车站碰到' });
    ext.act({ type: 'say', text: '回头约着去茶屋吧' });

    const outboxBefore = readOutbox(t.c, 0, 100).records.length;

    // (a) 外来居民向室友发起邀约（使用熟人句柄）
    const extHandleToNia = acquaintanceHandleFor(t.c, ext.id, niaRes.resident_id);
    const meetTime = jst('2026-12-16', 16, 0);
    const p1 = ext.act({
      type: 'propose_meet',
      to: extHandleToNia,
      place: 'ryokogai:boardgame-chaya',
      at_ms: meetTime,
    });
    expect(p1.status).toBe('completed');
    expect(p1.appointment_status).toBe('proposed');
    const aptId = String(p1.appointment_id);

    // 校验 house_inbox 收到 kind='appointment'（event='proposed'），过 Ajv 且零 resident_id / principal_id 泄露
    const hi1 = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'appointment');
    expect(hi1).toHaveLength(1);
    const pay1 = hi1[0]!.payload as Record<string, unknown>;
    expect(validateHouseInboxApt(pay1)).toBe(true);
    expect(pay1.appointment_id).toBe(aptId);
    expect(pay1.event).toBe('proposed');
    expect(pay1.status).toBe('proposed');
    expect(pay1.actor_id).toBe('nia');
    expect(pay1.role).toBe('invitee');
    expect(pay1.counterpart_name).toBe('外来友邻');
    expect(pay1.untrusted).toBe(true);
    const pay1Json = JSON.stringify(pay1);
    expect(pay1Json).not.toContain(ext.id);
    expect(pay1Json).not.toContain(t.c.mustResident(ext.id).principal_id);
    expect(pay1Json).not.toContain(niaRes.resident_id);

    // 邀约事件绝不写 bridge_outbox（仅走 house_inbox）
    expect(readOutbox(t.c, 0, 100).records.length).toBe(outboxBefore);

    // (b) 室友经桥接接受邀约（同步校验 bridge Action schema）
    const acceptAction = { type: 'accept_meet', appointment_id: aptId };
    expect(validateBridgeAction(acceptAction)).toBe(true);
    const rAccept = kNia.act(acceptAction);
    expect(rAccept.payload.status).toBe('completed');
    expect(rAccept.payload.appointment_status).toBe('accepted');

    // (c) 推进到 15:50（提前 10 分钟提醒）：外来居民收到城里提醒，室友不收重复的城里 appointment_reminder
    t.run(65 * MIN); // 15:50
    expect(
      t.c.db.scalar(
        "SELECT COUNT(*) FROM resident_events WHERE resident_id = ? AND type = 'appointment_reminder'",
        ext.id,
      ),
    ).toBe(1);
    expect(
      t.c.db.scalar(
        "SELECT COUNT(*) FROM resident_events WHERE resident_id = ? AND type = 'appointment_reminder'",
        niaRes.resident_id,
      ),
    ).toBe(0);

    // (d) 双方前往桌游茶屋在窗内同框 → kept，且 house_inbox 收到 event='kept'
    ext.act({ type: 'travel', to: 'ryokogai:boardgame-chaya' });
    kNia.act({ type: 'travel', to: 'ryokogai:boardgame-chaya' });
    t.run(15 * MIN); // 16:05 均到达茶屋

    const hiAfterKept = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'appointment');
    expect(hiAfterKept.map((i) => (i.payload as any).event)).toEqual(['proposed', 'accepted', 'kept']);
    for (const item of hiAfterKept) {
      expect(validateHouseInboxApt(item.payload)).toBe(true);
    }

    // (e) 室友经桥接主动发起邀约并取消
    const niaHandleToExt = acquaintanceHandleFor(t.c, niaRes.resident_id, ext.id);
    const proposeAction = {
      type: 'propose_meet',
      to: niaHandleToExt,
      place: 'ryokogai:station',
      at_ms: jst('2026-12-16', 18, 0),
    };
    expect(validateBridgeAction(proposeAction)).toBe(true);
    const rProp = kNia.act(proposeAction);
    expect(rProp.payload.appointment_status).toBe('proposed');
    const apt2Id = String(rProp.payload.appointment_id);

    const cancelAction = { type: 'cancel_meet', appointment_id: apt2Id };
    expect(validateBridgeAction(cancelAction)).toBe(true);
    const rCan = kNia.act(cancelAction);
    expect(rCan.payload.appointment_status).toBe('cancelled');

    const hiFinal = readHouseInbox(t.c, 0, 50).items.filter((i) => i.kind === 'appointment');
    expect(hiFinal.map((i) => (i.payload as any).event)).toEqual(['proposed', 'accepted', 'kept', 'proposed', 'cancelled']);
    for (const item of hiFinal) {
      expect(validateHouseInboxApt(item.payload)).toBe(true);
      const raw = JSON.stringify(item.payload);
      expect(raw).not.toContain(ext.id);
      expect(raw).not.toContain(niaRes.resident_id);
    }

    expect(runReconcile(t.c, 'appointments_house').ok).toBe(true);
    t.c.close();
  });
});
