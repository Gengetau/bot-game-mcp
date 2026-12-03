/**
 * bot-game-check --city 自检单测（真实本地引擎 HTTP 服务）：
 *  1. 默认 --city 必须纯只读无副作用：不调 enter_world、不建居民、不发钱、不调 leave_world，也不踢已在线居民；
 *  2. 显式加 --enter 才测试 enter_world -> world_view -> leave_world 闭环。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime, loadConfig, startHttpServer, type HttpHandle, type Runtime } from 'bot-game-mcp';
import { runCheck } from '../src/check.js';
import { CityClient } from '../src/index.js';

describe('bot-game-check --city', () => {
  let workDir: string | null = null;
  let rt: Runtime | null = null;
  let handle: HttpHandle | null = null;
  const clients: CityClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => undefined);
    if (handle) {
      await handle.close();
      handle = null;
    }
    if (rt) {
      rt.close();
      rt = null;
    }
    if (workDir) {
      rmSync(workDir, { recursive: true, force: true });
      workDir = null;
    }
  });

  async function bootEngine() {
    const tmpRoot = join(process.cwd(), '.tmp');
    mkdirSync(tmpRoot, { recursive: true });
    workDir = mkdtempSync(join(tmpRoot, 'check-city-'));
    const cfg = loadConfig(undefined, {
      BOTGAME_HOST: '127.0.0.1',
      BOTGAME_PORT: '0',
    });
    cfg.city.enabled = true;
    cfg.city.dbFile = join(workDir, 'city.db');
    cfg.city.weather = false;
    (cfg.city as Record<string, unknown>).dedicatedMcp = true;
    cfg.auth = {
      mode: 'keys',
      adminKeys: ['adm-key'],
      agents: [
        { key: 'k-fresh', id: 'ext-fresh', name: '新旅人' },
        { key: 'k-online', id: 'ext-online', name: '在线旅人' },
        { key: 'k-enter', id: 'ext-enter', name: '进出城旅人' },
      ],
      issuedKeysFile: null,
    };

    rt = createRuntime(cfg, () => undefined);
    for (let i = 0; i < 50 && rt.city!.status !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    handle = await startHttpServer(rt, () => undefined);
    const cityMcpUrl = `${handle.url.replace(/\/+$/, '')}/city`;
    return { rt: rt!, handle: handle!, cityMcpUrl };
  }

  it('参数校验：--help 返回 0，缺 --url 或单独 --enter 返回 2', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { log: (s: string) => out.push(s), error: (s: string) => err.push(s) };

    expect(await runCheck(['--help'], io)).toBe(0);
    expect(out.join('\n')).toContain('--city');
    expect(out.join('\n')).toContain('--enter');

    expect(await runCheck(['--enter', '--url', 'http://127.0.0.1:9/mcp/city'], io)).toBe(2);
    expect(err.join('\n')).toContain('--enter');

    const prevUrl = process.env.BOTGAME_URL;
    delete process.env.BOTGAME_URL;
    try {
      expect(await runCheck(['--city'], io)).toBe(2);
    } finally {
      if (prevUrl !== undefined) process.env.BOTGAME_URL = prevUrl;
    }
  });

  it('默认 --city 纯只读：不建居民、不发钱、且不踢已在线居民', async () => {
    const { rt: engine, cityMcpUrl } = await bootEngine();
    const logs: string[] = [];
    const errs: string[] = [];
    const io = { log: (s: string) => logs.push(s), error: (s: string) => errs.push(s) };

    // 1. 全新密钥跑 --city：必须返回 0，且数据库居民数保持 0
    const code1 = await runCheck(['--city', '--url', cityMcpUrl, '--key', 'k-fresh'], io);
    expect(code1, errs.join('\n')).toBe(0);
    expect(logs.join('\n')).toContain('whoami');
    expect(logs.join('\n')).toContain('world_view');
    expect(logs.join('\n')).toContain('world_query');
    const countAfterFresh = engine.city!.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM residents')!.c;
    expect(countAfterFresh).toBe(0);

    // 2. 已有常驻居民在线时，用同一把密钥跑 --city：绝不能踢下线或抢走控制权
    const online = await CityClient.connect({ url: cityMcpUrl, key: 'k-online', clientId: 'online-main-01' });
    clients.push(online);
    const entered = await online.enterWorld({ name: '在线旅人', entry: 'ryokogai:station' });
    expect(entered.created).toBe(true);
    expect(entered.control.mine).toBe(true);

    // 将在场租约调至剩余 30%（<= 60% 续租阈值），验证默认 --city 自检后租约、last_seen_at 与到期任务完全不变
    const leaseMs = engine.city!.params.presenceLeaseMs;
    const now = engine.city!.now();
    const lowUntil = now + Math.floor(leaseMs * 0.3);
    const oldSeen = now - Math.floor(leaseMs * 0.7);
    engine.city!.commit(() => {
      engine.city!.db.run(
        'UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?',
        lowUntil,
        oldSeen,
        entered.resident_id,
      );
      engine.city!.reschedule('presence_expire', `pres:${entered.resident_id}`, lowUntil, { residentId: entered.resident_id });
    });
    const jobBefore = engine.city!.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${entered.resident_id}`,
    )!;
    expect(jobBefore.due_at).toBe(lowUntil);

    logs.length = 0;
    errs.length = 0;
    const code2 = await runCheck(['--city', '--url', cityMcpUrl, '--key', 'k-online'], io);
    expect(code2, errs.join('\n')).toBe(0);

    const row = engine.city!.db.get<{ in_city: number; controller_id: string | null; present_until: number; last_seen_at: number }>(
      'SELECT in_city, controller_id, present_until, last_seen_at FROM residents WHERE resident_id = ?',
      entered.resident_id,
    );
    expect(row?.in_city).toBe(1);
    expect(row?.controller_id).toContain('online-main-01');
    expect(row?.present_until).toBe(lowUntil);
    expect(row?.last_seen_at).toBe(oldSeen);
    const jobAfter = engine.city!.db.get<{ due_at: number }>(
      'SELECT due_at FROM scheduled_jobs WHERE dedupe_key = ?',
      `pres:${entered.resident_id}`,
    )!;
    expect(jobAfter.due_at).toBe(lowUntil);
    // 原常驻连接仍持有控制权，可以正常发言
    const sayRes = await online.say('我还在线，没有被自检踢下线');
    expect(sayRes.status).toBe('completed');
  });

  it('--city --enter 测试 enter_world -> world_view -> leave_world 闭环', async () => {
    const { rt: engine, cityMcpUrl } = await bootEngine();
    const logs: string[] = [];
    const errs: string[] = [];
    const io = { log: (s: string) => logs.push(s), error: (s: string) => errs.push(s) };

    const code = await runCheck(['--city', '--enter', '--name', '自检旅人', '--url', cityMcpUrl, '--key', 'k-enter'], io);
    expect(code, errs.join('\n')).toBe(0);
    const text = logs.join('\n');
    expect(text).toContain('enter_world');
    expect(text).toContain('world_view');
    expect(text).toContain('leave_world');

    const row = engine.city!.db.get<{ name: string; in_city: number }>(
      'SELECT name, in_city FROM residents WHERE name = ?',
      '自检旅人',
    );
    expect(row).toEqual({ name: '自检旅人', in_city: 0 });

    // 离城后再次执行只读 --city：正确展示上次位置名称（不出现 [object Object]），且仍保持离城态
    logs.length = 0;
    errs.length = 0;
    const codeAfterLeave = await runCheck(['--city', '--url', cityMcpUrl, '--key', 'k-enter'], io);
    expect(codeAfterLeave, errs.join('\n')).toBe(0);
    const afterText = logs.join('\n');
    expect(afterText).toContain('上次位置：');
    expect(afterText).not.toContain('[object Object]');
    const rowAfter = engine.city!.db.get<{ in_city: number }>('SELECT in_city FROM residents WHERE name = ?', '自检旅人');
    expect(rowAfter?.in_city).toBe(0);
  });
});
