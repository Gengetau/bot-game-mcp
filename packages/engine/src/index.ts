/**
 * 库入口：可以把引擎嵌入到你自己的 Node 程序里（例如在已有的 QQ bot 进程中直接启动 MCP 服务）。
 */
export * from './core/types.js';
export { GameError } from './core/errors.js';
export { BaseGame, type GameEnv, type OpenPhaseSpec } from './core/game.js';
export { GameManager, type ManagerOptions, type CreateGameInput } from './core/manager.js';
export { GameRegistry, type GameDefinition } from './core/registry.js';
export { GameRunner, type EmbeddedSeatView } from './core/runner.js';
export { CryptoRng, SeededRng, type Rng } from './core/rng.js';
export { FileStateStore, MemoryStateStore, type StateStore, type PersistedState } from './core/store.js';
export { createRegistry } from './games/index.js';
export { createMcpServer, createCityMcpServer, SERVER_INSTRUCTIONS, CITY_SERVER_INSTRUCTIONS, type ServerDeps } from './mcp/server.js';
export { Authenticator, extractKey, type SessionContext } from './mcp/auth.js';
export { renderDelivery, toCq, toOneBot, type DeliveryFormat } from './mcp/render.js';
export { loadConfig, configSchema, type BotGameConfig } from './config.js';
export { createRuntime, type Runtime } from './server/runtime.js';
export { startHttpServer, type HttpHandle } from './server/http.js';
export { startStdioServer } from './server/stdio.js';
export { startBridge, type BridgeOptions } from './server/bridge.js';
export { simulate, type SimulateOptions } from './sim/simulate.js';
export { VERSION } from './version.js';
// 晴空都城市世界
export {
  createCity,
  CityService,
  CityError,
  cityParamsSchema,
  enterCity,
  issueCityTicket,
  exchangeCityTicket,
  citySessionAuth,
  cityHeartbeat,
  claimCityControl,
  leaveCity,
  publicCityView,
  selfView as citySelfView,
  routePreview as cityRoutePreview,
  type CityOptions,
  type CityParams,
} from './city/index.js';
export { mountCity, type CityHttpOptions } from './city/http.js';
export {
  buildConnectClientSnippets,
  buildConnectFacts,
  resolveMcpPublicUrl,
  renderConnectPage,
  renderConnectText,
  type ConnectClientSnippets,
  type ConnectFacts,
  type ConnectPageOptions,
  type McpUrlResolveOptions,
} from './city/connect.js';
export {
  DEFAULT_PORTAL_JOIN_HOW_TO,
  PORTAL_CACHE_TTL_MS,
  PORTAL_REFRESH_INTERVAL_MS,
  portalStatusView,
  renderPortalPage,
  type PortalPageOptions,
  type PortalStatusSnapshot,
} from './city/portal.js';
export { CITY_DEDICATED_TOOLS, CITY_GUIDE, cityPolicy, shouldRouteToCity, type CityDeps } from './mcp/city.js';
export * as city from './city/index.js';
