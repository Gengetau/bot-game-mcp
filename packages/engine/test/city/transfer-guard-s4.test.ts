/**
 * LC-S4（#990）：跨居民转账防套利补强单测。
 *
 * 覆盖：
 *  1. 开关 `city.transferGuard.sameAccount` 与可配参数 `sameAccountTransferDailyYen`（默认 ¥5,000）；
 *  2. 同一主人账号（owner_account_bots）名下 bot 之间 give / 储物柜指定代取 / 匿名凭条 / 账本互转每日总额上限；
 *  3. 禁止向主人代理居民（origin='human'）转钱或物（约会流程内部结算不受影响）；
 *  4. `claimLockerDeposit` 匿名凭条领取直接走 `checkCrossResidentTransfer`；
 *  5. #915（24h 锁、日限额、室友豁免）与 #938（24h 锁与邀请码开关解耦）行为不回退。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  addPlain,
  checkCrossResidentTransfer,
  cityCommand,
  citySessionAuth,
  claimLockerDeposit,
  createLockerDeposit,
  createOwnerGift,
  createOwnerPrincipal,
  enterCity,
  exchangeCityTicket,
  issueCityTicket,
  ledger,
  purseOf,
  resolveCityParams,
  topupOwnerWallet,
  transferRulesText,
  type CityService,
} from '../../src/city/index.js';
import { HOUR, MIN, T0, makeCity, rejects } from './helpers.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function loadCfg(cfg: unknown, env: NodeJS.ProcessEnv = {}) {
  const baseTmp = join(process.cwd(), '.tmp');
  mkdirSync(baseTmp, { recursive: true });
  const dir = mkdtempSync(join(baseTmp, 'city-s4-cfg-'));
  tmpDirs.push(dir);
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify(cfg));
  return loadConfig(file, env);
}

/** 在测试库里绑定一只或多只外部 bot 到同一个主人账号（直接写 owner_accounts / owner_account_bots）。 */
function bindOwnerAccount(c: CityService, accountId: string, identityIds: string[], now: number): void {
  c.db.run(
    `INSERT OR IGNORE INTO owner_accounts(
      account_id, username, username_norm, password_hash, referral_code,
      referred_by, must_change_password, register_ip_hash, register_date,
      created_at, last_login_at, password_changed_at, disabled_at
    ) VALUES (?,?,?,?,?,NULL,0,NULL,NULL,?,NULL,?,NULL)`,
    accountId,
    `owner_${accountId}`,
    `owner_${accountId}`.toLowerCase(),
    'scrypt$fakehash',
    `QR-${accountId.toUpperCase()}`,
    now,
    now,
  );
  for (const identityId of identityIds) {
    c.db.run(
      "INSERT INTO owner_account_bots(account_id, identity_id, source, bound_at) VALUES (?,?,'issued',?)",
      accountId,
      identityId,
      now,
    );
  }
}

describe('LC-S4 配置与参数：city.transferGuard.sameAccount 与 sameAccountTransferDailyYen', () => {
  it('默认关闭，支持配置文件与环境变量 BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT，同账号上限默认 ¥5,000 可配', () => {
    expect(loadCfg({}).city.transferGuard).toEqual({ sameAccount: false });
    expect(loadCfg({ city: { transferGuard: { sameAccount: true } } }).city.transferGuard).toEqual({
      sameAccount: true,
    });
    expect(loadCfg({}, { BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT: '1' }).city.transferGuard).toEqual({
      sameAccount: true,
    });
    expect(
      loadCfg(
        { city: { transferGuard: { sameAccount: true } } },
        { BOTGAME_CITY_TRANSFER_GUARD_SAME_ACCOUNT: '0' },
      ).city.transferGuard,
    ).toEqual({ sameAccount: false });

    const defaults = resolveCityParams({});
    expect(defaults.transferGuardSameAccountEnabled).toBe(false);
    expect(defaults.sameAccountTransferDailyYen).toBe(5_000);
    expect(transferRulesText(defaults)).not.toContain('同一主人账号');

    const custom = resolveCityParams({
      transferGuardSameAccountEnabled: true,
      sameAccountTransferDailyYen: 3_000,
    });
    expect(custom.transferGuardSameAccountEnabled).toBe(true);
    expect(custom.sameAccountTransferDailyYen).toBe(3_000);
    expect(transferRulesText(custom)).toContain('3,000 空币');

    // 允许配置为 ¥0（完全禁止同账号有价互转）
    const zero = resolveCityParams({ sameAccountTransferDailyYen: 0 });
    expect(zero.sameAccountTransferDailyYen).toBe(0);
  });
});

describe('LC-S4 规则 1：同一主人账号名下 bot 之间每日总额上限', () => {
  for (const capReg of [false, true] as const) {
    it(`give / 指定代取 / 匿名凭条互转共享 ¥5,000 日上限（capabilityRegistry=${capReg}），异账号不受限，次日重置`, () => {
      const t = makeCity({
        capabilityRegistry: { enabled: capReg },
        invites: { enabled: false },
        // 即使 invites / ownerAccounts 均关闭，仅开 city.transferGuard.sameAccount 仍独立生效
        transferGuard: { sameAccount: true },
      });
      const a = t.bot('同主甲', { id: '8101' });
      const b = t.bot('同主乙', { id: '8102' });
      const c2 = t.bot('同主丙', { id: '8103' });
      const d = t.bot('异主丁', { id: '8201' });
      bindOwnerAccount(t.c, 'acct_alpha', ['8101', '8102', '8103'], t.clock.t);
      bindOwnerAccount(t.c, 'acct_beta', ['8201'], t.clock.t);

      // 推进满 24h 解锁新居民锁
      t.run(25 * HOUR);

      // coffee_beans 原价 ¥900：A→B 送 3 件（¥2,700）+ B→C 送 2 件（¥1,800）= ¥4,500 ≤ ¥5,000
      addPlain(t.c, a.id, 'coffee_beans', 20, null, 'acquired');
      addPlain(t.c, b.id, 'coffee_beans', 10, null, 'acquired');
      addPlain(t.c, c2.id, 'coffee_beans', 10, null, 'acquired');

      expect(a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 3 }).status).toBe('completed');
      expect(b.act({ type: 'give', to: c2.id, item: 'coffee_beans', qty: 2 }).status).toBe('completed');

      // 同账号 A→C 再送 1 件（¥900）→ 合计 ¥5,400 > ¥5,000 被拒绝
      const errGive = rejects(
        () => a.act({ type: 'give', to: c2.id, item: 'coffee_beans', qty: 1 }),
        'PRECONDITION_FAILED',
        'same_account_transfer_daily_limit',
      );
      expect(errGive.message).toContain('5,000 空币');
      expect(errGive.data?.used_yen).toBe(4_500);
      expect(errGive.data?.limit_yen).toBe(5_000);
      expect(errGive.data?.remaining_yen).toBe(500);
      expect(errGive.data?.until_ms).toBeGreaterThan(t.clock.t);

      // 剩余额度 ¥500 刚好够送 1 件 cookie（¥280 ≤ ¥500）
      addPlain(t.c, a.id, 'cookie', 5, null, 'acquired');
      expect(a.act({ type: 'give', to: c2.id, item: 'cookie', qty: 1 }).status).toBe('completed');

      // 指定储物柜代取给同账号乙（¥280）：4500 + 280 + 280 = 5060 > 5000，在建单时即拦
      rejects(
        () => a.act({ type: 'store_locker', item: 'cookie', qty: 1, recipient_id: b.id }),
        'PRECONDITION_FAILED',
        'same_account_transfer_daily_limit',
      );

      // 不同账号（A→D）完全不受同账号 ¥5,000 限额影响（一次性送 ¥8,100 照常放行）
      expect(a.act({ type: 'give', to: d.id, item: 'coffee_beans', qty: 9 }).status).toBe('completed');

      // 跨到次日 JST，同账号额度重置
      t.run(24 * HOUR);
      // 指定代取 A→B 存入 ¥2,700（3 袋咖啡豆），在途计入同账号今日额度
      const depTargeted = a.act({ type: 'store_locker', item: 'coffee_beans', qty: 3, recipient_id: b.id }).deposit;
      // 再直接 give ¥2,700 → 2700 + 2700 = 5400 > 5000 被拦（防未领代取单绕过）
      rejects(
        () => a.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 3 }),
        'PRECONDITION_FAILED',
        'same_account_transfer_daily_limit',
      );
      // 乙来领这笔 ¥2,700 指定代取单（排除自身 deposit_id，不重复计入）→ 成功
      expect(b.act({ type: 'take_locker', deposit_id: depTargeted.deposit_id }).status).toBe('completed');

      // 匿名凭条寄存：A 存 1 张 ¥3,600（4 袋咖啡豆）匿名凭条，建单时不知道谁领 → 放行
      const anonDep = a.act({ type: 'store_locker', item: 'coffee_beans', qty: 4, voucher: true }).deposit;
      expect(anonDep.voucher_code).toBeTruthy();
      // 同账号乙来领这张 ¥3,600 匿名凭条：今日已用 ¥2,700 + ¥3,600 = ¥6,300 > ¥5,000 → 被拦！且凭条保持活跃
      rejects(
        () => b.act({ type: 'take_locker', voucher: anonDep.voucher_code }),
        'PRECONDITION_FAILED',
        'same_account_transfer_daily_limit',
      );
      // 异账号丁拿同一张匿名凭条领取 → 成功！
      expect(d.act({ type: 'take_locker', voucher: anonDep.voucher_code }).status).toBe('completed');
    });
  }

  it('开关关闭时不启用同账号 ¥5,000 限额；账本直接互转（模拟转账/寄售互买）计入同账号日限额且阈值可配', () => {
    // 开关关闭：同账号互转 > ¥5,000 放行
    const tOff = makeCity({ params: { transferGuardSameAccountEnabled: false } });
    const aOff = tOff.bot('关甲', { id: '8301' });
    const bOff = tOff.bot('关乙', { id: '8302' });
    bindOwnerAccount(tOff.c, 'acct_off', ['8301', '8302'], tOff.clock.t);
    tOff.run(25 * HOUR);
    addPlain(tOff.c, aOff.id, 'coffee_beans', 10, null, 'acquired'); // ¥9,000
    expect(aOff.act({ type: 'give', to: bOff.id, item: 'coffee_beans', qty: 7 }).status).toBe('completed'); // ¥6,300

    // 开关打开 + 自定义上限 ¥2,000 + 账本直接互转计入
    const tOn = makeCity({
      params: {
        transferGuardSameAccountEnabled: true,
        sameAccountTransferDailyYen: 2_000,
      },
    });
    const aOn = tOn.bot('开甲', { id: '8401' });
    const bOn = tOn.bot('开乙', { id: '8402' });
    bindOwnerAccount(tOn.c, 'acct_on', ['8401', '8402'], tOn.clock.t);
    tOn.run(25 * HOUR);

    // 模拟未来现金转账 / 寄售互买通过 ledger() 在同账号两只 bot 之间流转 ¥1,500
    tOn.c.commit(() => {
      ledger(
        tOn.c,
        'sim:same-acct-cash:1',
        'transfer',
        '测试互转',
        [
          [purseOf(aOn.id), -1_500],
          [purseOf(bOn.id), 1_500],
        ],
        null,
      );
    });
    const ra = tOn.c.mustResident(aOn.id);
    const rb = tOn.c.mustResident(bOn.id);
    // 再转 ¥500 刚好等于 ¥2,000 → 放行
    expect(checkCrossResidentTransfer(tOn.c, { from: ra, to: rb, valueYen: 500, cashYen: 500, at: tOn.clock.t })).toBeNull();
    // 再转 ¥600 → 1500 + 600 = 2100 > 2000 → 拒绝
    const issue = checkCrossResidentTransfer(tOn.c, { from: ra, to: rb, valueYen: 600, cashYen: 600, at: tOn.clock.t });
    expect(issue).not.toBeNull();
    expect(issue!.reason).toBe('same_account_transfer_daily_limit');
    expect(issue!.data.used_yen).toBe(1_500);
    expect(issue!.data.limit_yen).toBe(2_000);
  });
});

describe('LC-S4 规则 2：禁止向主人代理居民（origin=human）转钱或物（约会流程内部结算除外）', () => {
  for (const capReg of [false, true] as const) {
    it(`无论 sameAccount 开关是否打开，禁止通过 give / store_locker / 匿名凭条 / 现金检查向 origin=human 转钱或物（capabilityRegistry=${capReg}）`, () => {
      const t = makeCity({
        capabilityRegistry: { enabled: capReg },
        ownerDates: { enabled: true },
        params: { transferLock24hEnabled: false, transferGuardSameAccountEnabled: false },
      });
      const ext = t.bot('外来旅人', { id: '8501' });

      // 1) 主人代理居民（owner-dates.ts createOwnerPrincipal，origin='human', provider='owner-bridge'）
      const ownerProxy = createOwnerPrincipal(t.c, {
        request_id: 'req-s4-owner-proxy',
        display_name: '测试主人代理',
        resident_ids: ['nia'],
      });
      const ownerResident = t.c.mustResident(ownerProxy.owner_id);
      expect(ownerResident.origin).toBe('human');

      // 2) 网页登录真人居民（origin='human', provider='qq'）并进城同处云港站
      const ticket = issueCityTicket(t.c, { userId: 'human_s4_1', name: '真人访客' });
      const webSess = exchangeCityTicket(t.c, ticket.ticket);
      const humanPrincipal = citySessionAuth(t.c, webSess.sessionToken)!.principal;
      const enteredHuman = enterCity(t.c, humanPrincipal, { name: '真人访客' });
      const humanRes = t.c.mustResident(enteredHuman.resident.resident_id);
      expect(humanRes.origin).toBe('human');

      // 给外来 bot 准备有价物品（cookie）与 0 元物品（river_stone）
      addPlain(t.c, ext.id, 'cookie', 5, null, 'acquired');
      addPlain(t.c, ext.id, 'river_stone', 3, null, 'acquired');

      // give：向真人居民赠送有价物 & 0 元物均被拦
      rejects(
        () => ext.act({ type: 'give', to: humanRes.resident_id, item: 'cookie', qty: 1 }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );
      rejects(
        () => ext.act({ type: 'give', to: humanRes.resident_id, item: 'river_stone', qty: 1 }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );

      // 小屋室友同样不能向 origin='human' 赠送物品
      const claire = t.kernel('claire');
      claire.depart({ yen: 20_000, items: [], to: 'kumominato:station' });
      t.run(40 * MIN);
      // 刷新真人访客在场租约，确保与克蕾雅同处云港站
      enterCity(t.c, humanPrincipal, { name: '真人访客' });
      addPlain(t.c, t.residentOf('claire'), 'cookie', 2, claire.visitId, 'acquired');
      rejects(
        () => claire.act({ type: 'give', to: humanRes.resident_id, item: 'cookie', qty: 1 }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );

      // store_locker 指定主人代理居民（含 0 元物）被拦
      rejects(
        () => ext.act({ type: 'store_locker', item: 'cookie', qty: 1, recipient_id: ownerResident.resident_id }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );
      rejects(
        () => ext.act({ type: 'store_locker', item: 'river_stone', qty: 1, recipient_id: ownerResident.resident_id }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );

      // 匿名凭条寄存后，origin='human' 居民尝试领取被拦
      const dep = ext.act({ type: 'store_locker', item: 'cookie', qty: 1, voucher: true }).deposit;
      rejects(
        () => cityCommand(t.c, humanRes.resident_id, 'req-human-claim-voucher', { type: 'take_locker', voucher: dep.voucher_code }),
        'PRECONDITION_FAILED',
        'transfer_to_human_forbidden',
      );

      // 统一检查函数：向主人代理居民转现金同样被拦
      const cashIssue = checkCrossResidentTransfer(t.c, {
        from: t.c.mustResident(ext.id),
        to: ownerResident,
        valueYen: 100,
        cashYen: 100,
        at: t.clock.t,
      });
      expect(cashIssue).not.toBeNull();
      expect(cashIssue!.reason).toBe('transfer_to_human_forbidden');

      // 约会流程内部结算不受影响（主人补额与主人送礼照常可用）
      const topup = topupOwnerWallet(t.c, {
        request_id: 'req-s4-owner-topup',
        owner_id: ownerProxy.owner_id,
        amount: 20_000,
      });
      expect(topup.balance_yen).toBe(20_000);
      const gift = createOwnerGift(t.c, {
        request_id: 'req-s4-owner-gift',
        owner_id: ownerProxy.owner_id,
        resident_id: 'nia',
        item: 'gift_bouquet_small',
        deliver: 'next_hour',
      });
      expect(gift.status).toBe('pending');
    });
  }
});

describe('LC-S4 规则 3：claimLockerDeposit 匿名凭条领取直接走 checkCrossResidentTransfer', () => {
  it('直接调用 claimLockerDeposit 时同样执行同账号限额、禁转真人、接收方日限额与 24h 锁，本人自领不受限', () => {
    const t = makeCity({
      invites: { enabled: true },
      ownerDates: { enabled: true },
      transferGuard: { sameAccount: true },
      params: {
        sameAccountTransferDailyYen: 2_000,
        externalTransferInDailyYen: 3_000,
        transferLock24hEnabled: false,
      },
    });
    const sender = t.bot('寄存甲', { id: '8601' });
    const sameBot = t.bot('同主乙', { id: '8602' });
    const otherBot = t.bot('异主丙', { id: '8701' });
    bindOwnerAccount(t.c, 'acct_claim', ['8601', '8602'], t.clock.t);
    bindOwnerAccount(t.c, 'acct_other', ['8701'], t.clock.t);

    const ownerProxy = createOwnerPrincipal(t.c, {
      request_id: 'req-s4-claim-owner',
      display_name: '领取测试主人',
      resident_ids: ['nia'],
    });

    // 准备 3 张 ¥2,700（coffee_beans × 3）的匿名凭条
    addPlain(t.c, sender.id, 'coffee_beans', 12, null, 'acquired');
    const created1 = t.c.commit(() =>
      createLockerDeposit(
        t.c,
        sender.id,
        { type: 'coffee_beans' },
        3,
        'kumominato:station',
        { issueVoucher: true, visitId: null },
        t.clock.t,
      ),
    );
    const created2 = t.c.commit(() =>
      createLockerDeposit(
        t.c,
        sender.id,
        { type: 'coffee_beans' },
        3,
        'kumominato:station',
        { issueVoucher: true, visitId: null },
        t.clock.t,
      ),
    );
    const created3 = t.c.commit(() =>
      createLockerDeposit(
        t.c,
        sender.id,
        { type: 'coffee_beans' },
        3,
        'kumominato:station',
        { issueVoucher: true, visitId: null },
        t.clock.t,
      ),
    );

    // 1) 同账号 bot 直接调 claimLockerDeposit 领 ¥2,700 > ¥2,000 → 被拦
    rejects(
      () =>
        t.c.commit(() =>
          claimLockerDeposit(t.c, sameBot.id, 'kumominato:station', { voucher: created1.voucherCode! }, null, t.clock.t),
        ),
      'PRECONDITION_FAILED',
      'same_account_transfer_daily_limit',
    );

    // 2) origin='human' 主人代理直接调 claimLockerDeposit → 被拦
    rejects(
      () =>
        t.c.commit(() =>
          claimLockerDeposit(
            t.c,
            ownerProxy.owner_id,
            'kumominato:station',
            { voucher: created1.voucherCode! },
            null,
            t.clock.t,
          ),
        ),
      'PRECONDITION_FAILED',
      'transfer_to_human_forbidden',
    );

    // 3) 异账号 otherBot 领第 1 张 ¥2,700（≤ ¥3,000）→ 成功；领第 2 张（¥5,400 > ¥3,000）→ 被接收日限额拦
    const claimed1 = t.c.commit(() =>
      claimLockerDeposit(t.c, otherBot.id, 'kumominato:station', { voucher: created1.voucherCode! }, null, t.clock.t),
    );
    expect(claimed1.qty).toBe(3);
    rejects(
      () =>
        t.c.commit(() =>
          claimLockerDeposit(t.c, otherBot.id, 'kumominato:station', { voucher: created2.voucherCode! }, null, t.clock.t),
        ),
      'PRECONDITION_FAILED',
      'transfer_in_daily_limit',
    );

    // 4) 模拟随后打开 24h 锁（发送方进城未满 24h）：新异账号 bot 领第 2 张 ¥2,700 → 被 24h 锁拦
    const freshOther = t.bot('异主丁', { id: '8702' });
    (t.c.params as any).transferLock24hEnabled = true;
    rejects(
      () =>
        t.c.commit(() =>
          claimLockerDeposit(t.c, freshOther.id, 'kumominato:station', { voucher: created2.voucherCode! }, null, t.clock.t),
        ),
      'PRECONDITION_FAILED',
      'new_resident_transfer_lock',
    );

    // 5) 寄存人本人领回自己的匿名凭条（非跨居民流转）→ 照常放行
    const reclaimed = t.c.commit(() =>
      claimLockerDeposit(t.c, sender.id, 'kumominato:station', { voucher: created3.voucherCode! }, null, t.clock.t),
    );
    expect(reclaimed.qty).toBe(3);
  });
});

describe('LC-S4 回归：#915 24h 锁与 #938 解耦行为不回退', () => {
  it('invites.enabled=false 时 24h 锁仍默认生效，transferLock24hEnabled=false 可关，小屋室友向外来居民转出仍豁免', () => {
    const t = makeCity({
      invites: { enabled: false },
      params: { transferGuardSameAccountEnabled: true },
    });
    const a = t.bot('新旅甲', { id: '8801' });
    const b = t.bot('新旅乙', { id: '8802' });
    t.run(2 * HOUR);

    addPlain(t.c, a.id, 'cookie', 5, null, 'acquired'); // 4 件 ¥1,120 ≥ ¥1,000
    expect(a.act({ type: 'give', to: b.id, item: 'cookie', qty: 1 }).status).toBe('completed');
    rejects(
      () => a.act({ type: 'give', to: b.id, item: 'cookie', qty: 4 }),
      'PRECONDITION_FAILED',
      'new_resident_transfer_lock',
    );
    // 匿名凭条建单同样触发 24h 锁
    rejects(
      () => a.act({ type: 'store_locker', item: 'cookie', qty: 4, voucher: true }),
      'PRECONDITION_FAILED',
      'new_resident_transfer_lock',
    );

    // 小屋室友向外来居民赠送仍豁免 24h 锁
    const nia = t.kernel('nia');
    nia.depart({ yen: 20_000, items: [], to: 'kumominato:station' });
    t.run(40 * MIN);
    addPlain(t.c, t.residentOf('nia'), 'coffee_beans', 4, nia.visitId, 'acquired');
    expect(nia.act({ type: 'give', to: b.id, item: 'coffee_beans', qty: 4 }).payload.status).toBe('completed');
    expect(T0).toBeGreaterThan(0);
  });
});
