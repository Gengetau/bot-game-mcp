/**
 * 配置里的 city 段：默认值、环境变量、准入名单和室友名单的校验。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { resolveCityParams } from '../../src/city/index.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const load = (cfg: unknown, env: NodeJS.ProcessEnv = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'city-cfg-'));
  dirs.push(dir);
  const file = join(dir, 'c.json');
  writeFileSync(file, JSON.stringify(cfg));
  return loadConfig(file, env);
};

const keys = { auth: { mode: 'keys', agents: [{ key: 'k'.repeat(24), id: '7001', name: '小B' }] } };
const nia = { actorId: 'nia', name: '妮娅', qqIds: ['3001'] };

describe('city 配置', () => {
  it('默认不开；数据库是独立的文件；没有桥接密钥；专用入口默认关', () => {
    const c = load({}).city;
    expect(c).toMatchObject({
      enabled: false,
      dbFile: './data/city.db',
      publicUrl: null,
      dedicatedMcp: false,
      mcpPublicUrl: null,
      weather: true,
      takeout: { enabled: false },
      ownerDates: { enabled: false, menu: { enabled: false }, atTable: { enabled: false } },
      capabilityRegistry: { enabled: false },
      housing: {
        enabled: false,
        openDistricts: ['south-alley', 'terrace-south'],
        autoExpandThreshold: 0.7,
        openHighTierDistricts: [],
        houseDoor: { enabled: false },
      },
      wave1: { skyportPier: { enabled: false }, hiyorizakaBatch2: { enabled: false } },
      publicPortal: { enabled: false },
      transferGuard: { sameAccount: false },
      ownerPage: { enabled: false, statusCard: false, manage: false },
      law: { enabled: false, autoEnforce: false },
      craft: { enabled: false },
      consignment: { enabled: false },
      trade: { enabled: false },
      calendar: { enabled: false },
      appointments: { enabled: false },
      house: [],
      params: {},
    });
    expect(c.bridgeKey).toBeUndefined();
    expect(c.allowedAgents).toBeUndefined();
  });

  it('外卖开关 city.takeout.enabled 支持配置文件与环境变量 BOTGAME_CITY_TAKEOUT', () => {
    expect(load({ city: { takeout: { enabled: true } } }).city.takeout).toEqual({ enabled: true });
    expect(load({}, { BOTGAME_CITY_TAKEOUT: '1' }).city.takeout).toEqual({ enabled: true });
    expect(load({ city: { takeout: { enabled: true } } }, { BOTGAME_CITY_TAKEOUT: '0' }).city.takeout).toEqual({ enabled: false });
  });

  it('主人邀约开关 city.ownerDates.enabled 与点菜/到店点菜子开关支持配置文件与环境变量', () => {
    expect(load({ city: { ownerDates: { enabled: true } } }).city.ownerDates).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: false },
    });
    expect(load({}, { BOTGAME_CITY_OWNER_DATES: '1' }).city.ownerDates).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: false },
    });
    expect(load({ city: { ownerDates: { enabled: true } } }, { BOTGAME_CITY_OWNER_DATES: '0' }).city.ownerDates).toEqual({
      enabled: false,
      menu: { enabled: false },
      atTable: { enabled: false },
    });
    expect(load({}, { BOTGAME_CITY_OWNER_DATES: '1', BOTGAME_CITY_OWNER_DATES_MENU: '1' }).city.ownerDates).toEqual({
      enabled: true,
      menu: { enabled: true },
      atTable: { enabled: false },
    });
    expect(
      load({ city: { ownerDates: { enabled: true, menu: { enabled: true } } } }, { BOTGAME_CITY_OWNER_DATES_MENU: '0' }).city
        .ownerDates,
    ).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: false },
    });
    expect(load({}, { BOTGAME_CITY_OWNER_DATES: '1', BOTGAME_CITY_OWNER_DATES_AT_TABLE: '1' }).city.ownerDates).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: true },
    });
    expect(
      load({ city: { ownerDates: { enabled: true, atTable: { enabled: true } } } }, { BOTGAME_CITY_OWNER_DATES_AT_TABLE: '0' }).city
        .ownerDates,
    ).toEqual({
      enabled: true,
      menu: { enabled: false },
      atTable: { enabled: false },
    });
  });

  it('能力注册表开关 city.capabilityRegistry.enabled 默认关，支持配置文件与环境变量 BOTGAME_CITY_CAPABILITY_REGISTRY', () => {
    expect(load({}).city.capabilityRegistry).toEqual({ enabled: false });
    expect(load({ city: { capabilityRegistry: { enabled: true } } }).city.capabilityRegistry).toEqual({ enabled: true });
    expect(load({}, { BOTGAME_CITY_CAPABILITY_REGISTRY: '1' }).city.capabilityRegistry).toEqual({ enabled: true });
    expect(
      load({ city: { capabilityRegistry: { enabled: true } } }, { BOTGAME_CITY_CAPABILITY_REGISTRY: '0' }).city
        .capabilityRegistry,
    ).toEqual({ enabled: false });
  });

  it('主人页开关 city.ownerPage.enabled 与状态卡/管理开关默认关，支持配置文件与环境变量覆盖', () => {
    expect(load({}).city.ownerPage).toEqual({ enabled: false, statusCard: false, manage: false });
    expect(load({ city: { ownerPage: { enabled: true } } }).city.ownerPage).toEqual({ enabled: true, statusCard: false, manage: false });
    expect(load({ city: { ownerPage: { enabled: true, statusCard: true } } }).city.ownerPage).toEqual({
      enabled: true,
      statusCard: true,
      manage: false,
    });
    expect(load({ city: { ownerPage: { enabled: true, manage: true } } }).city.ownerPage).toEqual({
      enabled: true,
      statusCard: false,
      manage: true,
    });
    expect(load({}, { BOTGAME_CITY_OWNER_PAGE: '1' }).city.ownerPage).toEqual({ enabled: true, statusCard: false, manage: false });
    expect(
      load({}, { BOTGAME_CITY_OWNER_PAGE: '1', BOTGAME_CITY_OWNER_PAGE_STATUS_CARD: '1', BOTGAME_CITY_OWNER_PAGE_MANAGE: '1' }).city.ownerPage,
    ).toEqual({
      enabled: true,
      statusCard: true,
      manage: true,
    });
    expect(
      load(
        { city: { ownerPage: { enabled: true, statusCard: true, manage: true } } },
        { BOTGAME_CITY_OWNER_PAGE: '0', BOTGAME_CITY_OWNER_PAGE_STATUS_CARD: '0', BOTGAME_CITY_OWNER_PAGE_MANAGE: '0' },
      ).city.ownerPage,
    ).toEqual({ enabled: false, statusCard: false, manage: false });
  });

  it('律法开关 city.law.enabled 与 autoEnforce 默认关，支持配置文件与环境变量覆盖', () => {
    expect(load({}).city.law).toEqual({ enabled: false, autoEnforce: false });
    expect(load({ city: { law: { enabled: true } } }).city.law).toEqual({ enabled: true, autoEnforce: false });
    expect(load({}, { BOTGAME_CITY_LAW: '1' }).city.law).toEqual({ enabled: true, autoEnforce: false });
    expect(load({ city: { law: { enabled: true } } }, { BOTGAME_CITY_LAW: '0' }).city.law).toEqual({
      enabled: false,
      autoEnforce: false,
    });
    expect(load({ city: { law: { autoEnforce: true } } }).city.law).toEqual({ enabled: false, autoEnforce: true });
    expect(load({}, { BOTGAME_CITY_LAW: '1', BOTGAME_CITY_LAW_AUTO_ENFORCE: '1' }).city.law).toEqual({
      enabled: true,
      autoEnforce: true,
    });
    expect(
      load({ city: { law: { enabled: true, autoEnforce: true } } }, { BOTGAME_CITY_LAW_AUTO_ENFORCE: '0' }).city.law,
    ).toEqual({ enabled: true, autoEnforce: false });
  });

  it('第 2 层议事开关 city.civic.enabled 默认关，支持配置文件与环境变量 BOTGAME_CITY_CIVIC', () => {
    expect(load({}).city.civic).toEqual({ enabled: false });
    expect(load({ city: { civic: { enabled: true } } }).city.civic).toEqual({ enabled: true });
    expect(load({}, { BOTGAME_CITY_CIVIC: '1' }).city.civic).toEqual({ enabled: true });
    expect(load({ city: { civic: { enabled: true } } }, { BOTGAME_CITY_CIVIC: '0' }).city.civic).toEqual({ enabled: false });
  });

  it('住宅区开关 city.housing 默认关、首批开南巷/露台南低区，支持配置与环境变量覆盖', () => {
    expect(load({}).city.housing).toEqual({
      enabled: false,
      openDistricts: ['south-alley', 'terrace-south'],
      autoExpandThreshold: 0.7,
      openHighTierDistricts: [],
      houseDoor: { enabled: false },
    });
    expect(
      load(
        {},
        {
          BOTGAME_CITY_HOUSING: '1',
          BOTGAME_CITY_HOUSING_OPEN_DISTRICTS: 'south-alley,terrace-south,sakaue',
          BOTGAME_CITY_HOUSE_DOOR: '1',
        },
      ).city.housing,
    ).toEqual({
      enabled: true,
      openDistricts: ['south-alley', 'terrace-south', 'sakaue'],
      autoExpandThreshold: 0.7,
      openHighTierDistricts: [],
      houseDoor: { enabled: true },
    });
    expect(
      load({ city: { housing: { enabled: true, houseDoor: { enabled: true } } } }, { BOTGAME_CITY_HOUSING: '0', BOTGAME_CITY_HOUSE_DOOR: '0' }).city
        .housing,
    ).toMatchObject({ enabled: false, houseDoor: { enabled: false } });
  });

  it('环境变量：开关、数据库路径、桥接密钥、城市专用入口与公网 MCP 地址', () => {
    const c = load(
      {},
      {
        BOTGAME_CITY: '1',
        BOTGAME_CITY_DB: '/tmp/x/city.db',
        BOTGAME_CITY_BRIDGE_KEY: 'b'.repeat(32),
        BOTGAME_CITY_DEDICATED_MCP: 'true',
        BOTGAME_CITY_MCP_PUBLIC_URL: 'https://city.example.com/mcp/city',
      },
    ).city;
    expect(c).toMatchObject({
      enabled: true,
      dbFile: '/tmp/x/city.db',
      bridgeKey: 'b'.repeat(32),
      dedicatedMcp: true,
      mcpPublicUrl: 'https://city.example.com/mcp/city',
    });
    expect(load({}, {}).city.activities).toEqual({ enabled: false });
    expect(load({ city: { activities: { enabled: true } } }, {}).city.activities).toEqual({ enabled: true });
    expect(load({}, { BOTGAME_CITY_ACTIVITIES: '1' }).city.activities).toEqual({ enabled: true });
    expect(load({ city: { activities: { enabled: true } } }, { BOTGAME_CITY_ACTIVITIES: 'false' }).city.activities).toEqual({
      enabled: false,
    });
    expect(load({}, {}).city.wave1).toEqual({ skyportPier: { enabled: false }, hiyorizakaBatch2: { enabled: false } });
    expect(load({ city: { wave1: { skyportPier: { enabled: true } } } }, {}).city.wave1).toEqual({
      skyportPier: { enabled: true },
      hiyorizakaBatch2: { enabled: false },
    });
    expect(load({}, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: '1' }).city.wave1).toEqual({
      skyportPier: { enabled: true },
      hiyorizakaBatch2: { enabled: false },
    });
    expect(
      load({ city: { wave1: { skyportPier: { enabled: true } } } }, { BOTGAME_CITY_WAVE1_SKYPORT_PIER: '0' }).city.wave1,
    ).toEqual({
      skyportPier: { enabled: false },
      hiyorizakaBatch2: { enabled: false },
    });
    const batch2 = { city: { wave1: { hiyorizakaBatch2: { enabled: true } } } };
    expect(load(batch2).city.wave1.hiyorizakaBatch2.enabled).toBe(true);
    expect(load(batch2, { BOTGAME_CITY_WAVE1_HIYORIZAKA_BATCH2: '0' }).city.wave1.hiyorizakaBatch2.enabled).toBe(false);
  });

  it('对外门户开关 city.publicPortal、主人页开关 city.ownerPage 与市政公告开关 city.notices 默认关，支持配置与环境变量覆盖', () => {
    expect(load({}).city.publicPortal).toEqual({ enabled: false });
    expect(load({}).city.ownerPage).toEqual({ enabled: false, statusCard: false, manage: false });
    expect(load({}).city.notices).toEqual({ enabled: false });
    expect(
      load({
        city: {
          publicPortal: { enabled: true, joinHowTo: '联系管理员获取密钥' },
          ownerPage: { enabled: true },
          notices: { enabled: true },
        },
      }).city,
    ).toMatchObject({
      publicPortal: { enabled: true, joinHowTo: '联系管理员获取密钥' },
      ownerPage: { enabled: true },
      notices: { enabled: true },
    });
    expect(
      load(
        {},
        {
          BOTGAME_CITY_PUBLIC_PORTAL: '1',
          BOTGAME_CITY_PUBLIC_PORTAL_JOIN_HOW_TO: '通过值班管理员领取',
          BOTGAME_CITY_OWNER_PAGE: 'true',
          BOTGAME_CITY_NOTICES: '1',
        },
      ).city,
    ).toMatchObject({
      publicPortal: { enabled: true, joinHowTo: '通过值班管理员领取' },
      ownerPage: { enabled: true },
      notices: { enabled: true },
    });
    expect(
      load(
        {
          city: {
            publicPortal: { enabled: true, joinHowTo: '旧文案' },
            ownerPage: { enabled: true },
            notices: { enabled: true },
          },
        },
        { BOTGAME_CITY_PUBLIC_PORTAL: '0', BOTGAME_CITY_OWNER_PAGE: 'false', BOTGAME_CITY_NOTICES: '0' },
      ).city,
    ).toMatchObject({
      publicPortal: { enabled: false, joinHowTo: '旧文案' },
      ownerPage: { enabled: false },
      notices: { enabled: false },
    });
  });

  it('主人账号开关 city.ownerAccounts 默认关，支持配置与 BOTGAME_CITY_OWNER_ACCOUNTS 覆盖', () => {
    const def = load({}).city.ownerAccounts;
    expect(def).toMatchObject({
      enabled: false,
      maxBotsPerAccount: 3,
      maxDailyIssuesPerAccount: 3,
      maxKeyResetsPerHour: 3,
      registerIpPerDay: 3,
      registerIpPer10Min: 5,
      loginRatePerMinute: 10,
      loginLockAfterFailures: 10,
      loginLockMs: 900_000,
      sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    });
    expect(def.reservedNames).toContain('admin');
    expect(def.reservedNames).toContain('管理员');
    expect(load({}, { BOTGAME_CITY_OWNER_ACCOUNTS: '1' }).city.ownerAccounts.enabled).toBe(true);
    expect(load({ city: { ownerAccounts: { enabled: true } } }, { BOTGAME_CITY_OWNER_ACCOUNTS: 'false' }).city.ownerAccounts.enabled).toBe(
      false,
    );
    expect(load({ city: { ownerAccounts: { enabled: true, maxBotsPerAccount: 2 } } }).city.ownerAccounts).toMatchObject({
      enabled: true,
      maxBotsPerAccount: 2,
    });
  });

  it('公开媒体配置 city.publicMedia 与边缘反代暗号 city.edgeProxySecret 默认关/未设，支持配置与环境变量覆盖', () => {
    const def = load({}).city;
    expect(def.publicMedia).toEqual({ enabled: false });
    expect(def.edgeProxySecret).toBeUndefined();

    const fromCfg = load({
      city: {
        publicMedia: {
          enabled: true,
          scenesDir: '/data/example-media/scenes',
          panoDir: '/data/example-media/pano/panos',
          panoThumbsDir: '/data/example-media/pano/thumbs',
          mapsDir: '/data/example-media/pano/maps',
          macroDir: '/data/example-media/scenes/images/macro',
        },
        edgeProxySecret: 'edge-secret-0123456789abcdef',
      },
    }).city;
    expect(fromCfg.publicMedia).toMatchObject({
      enabled: true,
      scenesDir: '/data/example-media/scenes',
      panoDir: '/data/example-media/pano/panos',
      panoThumbsDir: '/data/example-media/pano/thumbs',
      mapsDir: '/data/example-media/pano/maps',
      macroDir: '/data/example-media/scenes/images/macro',
    });
    expect(fromCfg.edgeProxySecret).toBe('edge-secret-0123456789abcdef');

    const fromEnv = load(
      {},
      {
        BOTGAME_CITY_PUBLIC_MEDIA: '1',
        BOTGAME_CITY_PUBLIC_MEDIA_SCENES_DIR: '/data/scenes',
        BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR: '/data/panos',
        BOTGAME_CITY_PUBLIC_MEDIA_PANO_THUMBS_DIR: '/data/thumbs',
        BOTGAME_CITY_PUBLIC_MEDIA_MAPS_DIR: '/data/maps',
        BOTGAME_CITY_PUBLIC_MEDIA_MACRO_DIR: '/data/macro',
        BOTGAME_CITY_EDGE_PROXY_SECRET: 'env-edge-secret-0123456789',
      },
    ).city;
    expect(fromEnv.publicMedia).toMatchObject({
      enabled: true,
      scenesDir: '/data/scenes',
      panoDir: '/data/panos',
      panoThumbsDir: '/data/thumbs',
      mapsDir: '/data/maps',
      macroDir: '/data/macro',
    });
    expect(fromEnv.edgeProxySecret).toBe('env-edge-secret-0123456789');

    // 暗号过短拒绝加载
    expect(() => load({ city: { edgeProxySecret: 'short' } })).toThrow(/至少 16/);
  });

  it('密钥范围 scope 支持 city / all，缺省合法，非法值拒绝', () => {
    const cfg = load({
      auth: {
        mode: 'keys',
        agents: [
          { key: 'a'.repeat(24), id: '7001', name: '通用Bot' },
          { key: 'b'.repeat(24), id: '7002', name: '城市Bot', scope: 'city' },
          { key: 'c'.repeat(24), id: '7003', name: '全能Bot', scope: 'all' },
        ],
      },
    });
    expect(cfg.auth.agents.map((a) => a.scope)).toEqual([undefined, 'city', 'all']);
    expect(() =>
      load({
        auth: { mode: 'keys', agents: [{ key: 'd'.repeat(24), id: '7004', name: '坏范围', scope: 'invalid' }] },
      }),
    ).toThrow(/scope/);
  });

  it('桥接密钥太短拒绝启动', () => {
    expect(() => load({ city: { enabled: true, bridgeKey: 'short' } })).toThrow(/24/);
  });

  it('准入名单需要密钥模式；空白元素被拒；重复去重', () => {
    expect(() => load({ auth: { mode: 'open' }, city: { enabled: true, allowedAgents: ['7001'] } })).toThrow(/city\.allowedAgents.*密钥模式/);
    expect(() => load({ city: { enabled: true, allowedAgents: [] } })).toThrow(/auth\.mode/);
    expect(() => load({ ...keys, city: { enabled: true, allowedAgents: ['7001', ' '] } })).toThrow(/allowedAgents/);
    expect(load({ ...keys, city: { enabled: true, allowedAgents: [' 7001', '7001'] } }).city.allowedAgents).toEqual(['7001']);
    expect(load({ ...keys, city: { enabled: true, allowedAgents: [] } }).city.allowedAgents).toEqual([]);
  });

  it('室友名单：actorId 和 QQ 身份都不能重复', () => {
    expect(load({ city: { house: [nia] } }).city.house).toEqual([nia]);
    expect(() => load({ city: { house: [nia, { ...nia, qqIds: [] }] } })).toThrow(/actorId/);
    expect(() => load({ city: { house: [nia, { actorId: 'claire', name: '克蕾雅', qqIds: ['3001'] }] } })).toThrow(/3001/);
    expect(() => load({ city: { house: [{ ...nia, actorId: 'Nia!' }] } })).toThrow();
  });

  it('个人微事件开关 city.microEvents 默认关，支持配置文件与环境变量 BOTGAME_CITY_MICRO_EVENTS', () => {
    expect(load({}).city.microEvents).toBe(false);
    expect(load({ city: { microEvents: true } }).city.microEvents).toBe(true);
    expect(load({}, { BOTGAME_CITY_MICRO_EVENTS: '1' }).city.microEvents).toBe(true);
    expect(load({ city: { microEvents: true } }, { BOTGAME_CITY_MICRO_EVENTS: '0' }).city.microEvents).toBe(false);
  });

  it('声明式 UGC 开关 city.ugc.enabled 默认关，支持配置文件与环境变量 BOTGAME_CITY_UGC', () => {
    expect(load({}).city.ugc.enabled).toBe(false);
    expect(load({ city: { ugc: { enabled: true } } }).city.ugc.enabled).toBe(true);
    expect(load({}, { BOTGAME_CITY_UGC: '1' }).city.ugc.enabled).toBe(true);
    expect(load({ city: { ugc: { enabled: true } } }, { BOTGAME_CITY_UGC: '0' }).city.ugc.enabled).toBe(false);
  });

  it('参数：入口只能是两个车站之一', () => {
    expect(resolveCityParams({}).entryPlace).toBe('kumominato:station');
    expect(resolveCityParams({ entryPlace: 'ryokogai:station' }).entryPlace).toBe('ryokogai:station');
    expect(() => resolveCityParams({ entryPlace: 'hiyorizaka:station' })).toThrow();
    expect(() => resolveCityParams({ entryPlace: 'shinjuku:station' })).toThrow();
    expect(resolveCityParams({}).backupKeep).toBe(14);
  });
});
