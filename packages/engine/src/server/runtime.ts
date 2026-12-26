/**
 * 运行时装配：配置 → GameManager（含存档、计时器）→ Authenticator。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BotGameConfig } from '../config.js';
import { resolveAuth, resolveInvitesFile } from '../config.js';
import { GameManager } from '../core/manager.js';
import { CryptoRng, SeededRng } from '../core/rng.js';
import { FileStateStore } from '../core/store.js';
import { Settings } from '../core/settings.js';
import { createRegistry } from '../games/index.js';
import { driveAssets, localAssets, type AssetStore, type ServiceAccount } from '../core/assets.js';
import { directoryLibrary, type ScriptLibrary } from '../games/jubensha/index.js';
import { Authenticator } from '../mcp/auth.js';
import { InviteStore, invitePolicyFromConfig } from '../mcp/invites.js';
import { VERSION } from '../version.js';
import { createCity, revokeOwnerCredentialsForIdentity, type CityService } from '../city/index.js';
import { stderrLog } from './log.js';

export interface Runtime {
  config: BotGameConfig;
  manager: GameManager;
  auth: Authenticator;
  /** 邀请码存储（引擎鉴权层，独立于 city.db） */
  invites: InviteStore;
  /** 管理页改的设置 */
  settings: Settings;
  /** 剧本杀的剧本库（没配 scriptsDir 时为空） */
  scripts?: ScriptLibrary;
  /** 晴空都城市世界（配置里 city.enabled 才有） */
  city?: CityService;
  version: string;
  startedAt: number;
  /** 停止计时器并写盘 */
  close(): void;
}

export function createRuntime(config: BotGameConfig, log: (msg: string) => void = stderrLog): Runtime {
  const store = config.stateFile ? new FileStateStore(config.stateFile) : undefined;
  if (config.seed) log('⚠️  已设置固定随机种子 seed：身份分配可被复现，只应用于测试！');
  const scripts = config.scriptsDir ? directoryLibrary(config.scriptsDir) : undefined;
  if (scripts) {
    log(`剧本库：${scripts.list().length} 个剧本`);
    for (const [file, err] of Object.entries(scripts.errors())) log(`⚠️  剧本 ${file} 加载失败：${err}`);
  }
  const assets = createAssets(config, log);
  const settingsFile =
    config.settingsFile !== undefined ? config.settingsFile : config.stateFile ? join(dirname(config.stateFile), 'botgame-settings.json') : null;
  const settings = new Settings(settingsFile, log);
  const manager = new GameManager({
    registry: createRegistry({
      ...(scripts ? { scripts } : {}),
      ...(assets ? { assets } : {}),
      defaultScript: () => settings.jubenshaDefaultScript,
    }),
    ...(assets ? { assets } : {}),
    rng: config.seed ? new SeededRng(config.seed) : new CryptoRng(),
    store,
    refereeStaleMs: config.refereeStaleSeconds * 1000,
    lobbyTtlMs: config.lobbyTtlMinutes * 60_000,
    idleGameTtlMs: config.idleGameTtlMinutes * 60_000,
    allowedGroups: config.allowedGroups,
    maxActiveGames: config.maxActiveGames,
    refereeIds: config.refereeIds,
    defaultOptions: config.defaultOptions,
    ...(config.webUrl ? { webUrl: config.webUrl } : {}),
  });
  const city = config.city.enabled
    ? createCity({
        dbPath: config.city.dbFile,
        params: { ...config.city.params, xmasPostEnabled: config.city.xmasPost },
        publicUrl: config.city.publicUrl,
        devLogin: config.city.devLogin,
        takeout: config.city.takeout,
        ownerDates: config.city.ownerDates,
        venue: config.city.venue,
        xmasDate: config.city.xmasDate,
        buffs: config.city.buffs,
        clearClosedPlaces: config.city.clearClosedPlaces,
        iceSculpture: config.city.iceSculpture,
        microEvents: config.city.microEvents,
        regionEvents: config.city.regionEvents,
        capabilityRegistry: config.city.capabilityRegistry,
        activities: config.city.activities,
        housing: config.city.housing,
        wave1: config.city.wave1,
        ownerPage: config.city.ownerPage,
        ownerAccounts: config.city.ownerAccounts,
        npc: config.city.npc,
        wardrobe: config.city.wardrobe,
        onboarding: config.city.onboarding,
        chronicle: config.city.chronicle,
        finance: config.city.finance,
        treats: config.city.treats,
        notices: config.city.notices,
        invites: { enabled: config.city.invites.enabled },
        transferGuard: config.city.transferGuard,
        law: config.city.law,
        civic: config.city.civic,
        ugc: config.city.ugc,
        inbox: config.city.inbox,
        jobs: config.city.jobs,
        craft: config.city.craft,
        consignment: config.city.consignment,
        trade: config.city.trade,
        expansion: config.city.expansion,
        transit: config.city.transit,
        calendar: config.city.calendar,
        appointments: config.city.appointments,
        house: config.city.house.map((m) => ({ actorId: m.actorId, name: m.name, ...(m.bio ? { bio: m.bio } : {}), qqIds: m.qqIds })),
        log,
        ...(config.seed ? { rng: new SeededRng(`${config.seed}:city`) } : {}),
        ...(config.city.weather ? {} : { fetchWeather: null }),
      })
    : undefined;
  if (city) {
    if (config.city.allowedAgents) log(`晴空都城市世界准入名单已启用：${config.city.allowedAgents.length} 个身份可以经 MCP 进城`);
    if (config.city.adminOnlyTickets) log('晴空都城市世界的真人登录票据只有管理员能签');
    if (config.city.devLogin) log('⚠️  晴空都城市世界开了本机试玩登录（city.devLogin）：只应用于本机或隔离测试！');
    if (!config.city.bridgeKey) log('晴空都城市世界没有配置桥接密钥（city.bridgeKey）：桥接接口不开放，小屋的室友进不了城');
    if (config.city.invites.enabled) log('晴空都邀请码自助换密钥（/city/join）已启用');
    if (config.city.ownerAccounts.enabled && config.city.ownerPage.enabled) {
      log('晴空都主人账号（/city/owner 注册/登录与自助领取/重置 bot 密钥）已启用');
    }
    if (config.city.ownerPage.manage && config.city.ownerPage.enabled) {
      log('晴空都主人管理（暂停/恢复、改名、注销 7 天冷静期）已启用');
    }
    void city.start().then(
      () => log(`晴空都城市世界已就绪：${config.city.dbFile}（室友 ${config.city.house.length} 位）`),
      (e) => log(`[city] 启动恢复失败：${e instanceof Error ? e.stack : String(e)}`),
    );
  }
  const resolvedAuth = resolveAuth(config);
  const auth = new Authenticator(resolvedAuth, manager, log);
  // 仅在 auth.invitesFile 未指定时使用与 mountCity 统一的默认路径；
  // 即使关闭 /city/join 入口仍保留明确配置的核销库供主人账号只读计数，显式 null 则保持停用不猜文件。
  const invites = new InviteStore(
    resolveInvitesFile(resolvedAuth),
    invitePolicyFromConfig(config),
    () => city?.now() ?? manager.now(),
    log,
  );
  manager.isKeyedAgent = (id) => auth.hasKeyFor(id);
  // 密钥作废或轮换时联动撤销对应身份的主人会话与只读令牌；居民注销冻结提交后联动作废运行时密钥并断连
  if (city) {
    auth.onKeyInvalidated((identityId) => revokeOwnerCredentialsForIdentity(city, identityId));
    city.hooks.residentDeleted.push((identityId) => auth.revokeResidentKey(identityId));
  }
  const timer = setInterval(() => {
    try {
      manager.tick();
    } catch (e) {
      log(`[tick] ${e instanceof Error ? e.stack : String(e)}`);
    }
    // 城市的调度和桌游的计时各走各的：一边出错不影响另一边
    city?.tick();
  }, 1000);
  timer.unref();
  // 清理已结束对局的云盘图片副本
  const sweeper = assets
    ? setInterval(() => {
        try {
          assets.sweep(manager.activeGameIds());
        } catch (e) {
          log(`[assets] ${e instanceof Error ? e.message : String(e)}`);
        }
      }, 60_000)
    : null;
  sweeper?.unref();
  return {
    config,
    manager,
    auth,
    invites,
    settings,
    ...(scripts ? { scripts } : {}),
    ...(city ? { city } : {}),
    version: VERSION,
    startedAt: Date.now(),
    close() {
      clearInterval(timer);
      if (sweeper) clearInterval(sweeper);
      manager.flush();
      city?.close();
    },
  };
}

/** 按配置创建图片素材库（云盘优先，其次本地目录）；都没配返回 undefined。 */
export function createAssets(config: BotGameConfig, log: (msg: string) => void): AssetStore | undefined {
  if (config.drive) {
    let credentials: ServiceAccount;
    try {
      const raw = JSON.parse(readFileSync(config.drive.credentialsFile, 'utf8'));
      if (typeof raw.client_email !== 'string' || typeof raw.private_key !== 'string') throw new Error('缺少 client_email 或 private_key');
      credentials = { client_email: raw.client_email, private_key: raw.private_key };
    } catch (e) {
      // 只报原因，绝不打印密钥内容
      throw new Error(`云盘服务账号密钥读取失败（${config.drive.credentialsFile}）：${e instanceof Error ? e.message.slice(0, 80) : 'unknown'}`);
    }
    log(`剧本图片：Google 云盘（服务账号 ${credentials.client_email}），缓存目录 ${config.assetCacheDir}`);
    return driveAssets({ folderId: config.drive.folderId, credentials, cacheDir: config.assetCacheDir, log: (m) => log(`[assets] ${m}`) });
  }
  if (config.assetsDir) {
    log(`剧本图片：本地目录 ${config.assetsDir}`);
    return localAssets(config.assetsDir);
  }
  return undefined;
}
