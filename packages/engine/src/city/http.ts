/**
 * 晴空都城市世界的 HTTP 接口。
 *
 *  公开（不用登录，只有公开投影）：
 *   GET  /city/                          文字版的城市页面（服务器直接渲染，没有脚本）
 *   GET  /city/welcome                   对外门户首页（受 city.publicPortal.enabled 开关控制，默认关；带 CSP nonce 的 60s 刷新脚本）
 *   GET  /city/connect                   外来 bot 接入说明（JSON；只有说明，不显示也不生成任何密钥）
 *   GET  /city/connect.txt               外来 bot 接入说明纯文本版（可直接整页交给 AI 模型）
 *   GET  /city/api/public                公开视图（JSON）
 *   GET  /city/api/portal                门户状态聚合（JSON，受 city.publicPortal.enabled 控制，30s 缓存）
 *   GET  /city/api/media                 公开媒体索引（JSON，受 city.publicMedia.enabled 控制，启动扫描缓存，300s 缓存）
 *   GET  /city/media/*                   公开全景/地图/空镜 WebP 静态分发（受 city.publicMedia.enabled 控制，白名单 + Range + 86400s 缓存，独立分桶）
 *   GET  /city/scenes/*                  公开地点静帧 WebP 静态分发（manifest 白名单 + Range + 86400s 缓存，独立分桶）
 *   GET  /city/api/ready                 就绪探针：只回 {status}；status 为 running 时 200，
 *                                        recovering / degraded / closed 时 503；不带数据、不要凭据、不缓存
 *
 *  桥接（只给小屋内核用；`Authorization: Bearer <city.bridgeKey>`；没配密钥时整组接口不存在）。前缀 /city/bridge/v1：
 *   GET  /catalog                        目录版本、映射表、地点和票价（内核做出门前的检查用）
 *   POST /visits/prepare                 建待接收记录
 *   POST /visits/:id/commit              激活随身钱包和物品，动作权交给城市
 *   POST /visits/:id/abort               取消一次还没交接的访问
 *   GET  /visits/:id                     状态和全部交接回执
 *   POST /visits/:id/return-request      内核要求她回家
 *   POST /visits/:id/release             内核已应用结算，结束访问
 *   GET  /outbox?after=&limit=&wait_ms=  按 seq 拉取 outbox（wait_ms 是长轮询）
 *   GET  /weather                        三片的天气快照
 *   GET  /reconcile                      最近的对账报告
 *   代行（都要带当前的 domain_epoch）：
 *   POST /visits/:id/act                 {request_id, domain_epoch, action} 等同 world_act
 *   GET  /visits/:id/view?domain_epoch=  等同 get_my_view
 *   GET  /visits/:id/wait?domain_epoch=&cursor=&wait_ms=   等同 world_wait
 *
 * 引擎不主动调内核：这里只有被调用的接口。
 */
import { ownerDinner, dinnerEnabled, ownerVoice, uploadVoice } from './xmas-date.js';
import { voiceLimits } from './xmas-voice.js';
import { cityName } from './i18n/catalog.js';
import { enforcementText } from './i18n/enforcement.js';
import { publicError } from './i18n/errors.js';
import { areaNames, areaBlurbs, placeNames, placeBlurbs } from './i18n/places.js';
import { stationNames, lineNames } from './i18n/transit.js';
import { language, word, type Lang } from './i18n/words.js';
import { adminListCivicProposals, adminPendingCivicProposals, adminVetoCivicProposal } from './civic.js';
import { moderateContent, moderateResident } from './moderation.js';
import {
  ENFORCEMENT_ACTORS,
  ENFORCEMENT_TIERS,
  PUBLIC_ENFORCEMENT_WINDOW_DAYS,
  decideAppealCase,
  enforceResident,
  formatEnforcementSummariesText,
  listEnforcementLogs,
  recentEnforcementSummaries,
  type EnforcementActor,
  type EnforcementTierLog,
} from './enforcement.js';
import { chronicleView, hideChronicleNote } from './chronicle.js';
import { cancelRegionEvent, listRegionEvents } from './region-events.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { resolveInvitesFile, type CityInvitesConfig } from '../config.js';
import type { Authenticator } from '../mcp/auth.js';
import { InviteIpLimiter, InviteStore, validateInviteBio, validateInviteBotName } from '../mcp/invites.js';
import { cityCommand, inspectSingleItem, requireActingVisit, resolvePendingOrder, visitAct } from './actions.js';
import { listFeedback, setFeedbackStatus, showFeedback } from './feedback.js';
import {
  closeLawCase,
  createAdminLawCase,
  createOwnerLawCase,
  dismissLawCase,
  listLawCases,
  parseLawCaseStatusFilter,
  parseLawTargetKindFilter,
  showLawCase,
} from './law-cases.js';
import {
  CITY_CATALOG_VERSION,
  CITY_TEXT_VERSION,
  FARE_RULE_VERSION,
  HOUSE_ENTRANCE,
  ITEM_TYPES,
  TRANSIT_LINES,
  area,
  deriveLoopOperationalState,
  effectiveAreaOpenness,
  effectiveStationOpenness,
  goodsForPlace,
  isCarryHome,
  isStageBCraftItem,
  isStorable,
  itemType,
  place,
  publicPlaces,
  station,
  visibleAreas,
  visibleStations,
  visibleTransitEdges,
} from './catalog.js';
import { isInternalProxyIp, isLoopbackIp, normalizeIpText, resolveClientIp } from './client-ip.js';
import { kernelItemOf } from './mappings.js';
import { effectiveDocParams } from './action-docs.js';
import { formatKongbi } from './currency.js';
import { CITY_HTTP_STATUS, CityError, cityBadRequest } from './errors.js';
import { getHousePresence, updateHousePresence } from './housing-door.js';
import { clientSnippets, renderConnectJson, renderConnectText, resolveMcpPublicUrl, type ConnectPageOptions } from './connect.js';
import { createMailTransport, dispatchMail, normalizeEmail } from './mail.js';
import { JOIN_PAGE_CSP, renderJoinErrorPage, renderJoinPage, renderJoinResultPage, type JoinPageOptions } from './join.js';
import { SITE_STYLE } from './site-style.js';
import { legacyPageTarget, sendLegacyRedirect, type LegacyPagesConfig } from './legacy-pages.js';
import { noticesReadable, startFundAvailable } from './onboarding.js';
import { PORTAL_CACHE_TTL_MS, portalStatusView, renderPortalPage } from './portal.js';
import {
  PUBLIC_MEDIA_INDEX_CACHE_SECONDS,
  createPublicMediaStore,
  etagMatchesIfNoneMatch,
  sendStaticWebpFile,
  type PublicMediaConfig,
  type PublicMediaStore,
} from './public-media.js';
import {
  addOwnerReservationOrder,
  arriveOwnerReservation,
  cancelOwnerReservation,
  confirmOwnerReservation,
  createOwnerGift,
  createOwnerPrincipal,
  createOwnerReservation,
  finishOwnerReservation,
  getOwnerGiftByRequest,
  getOwnerReservation,
  getOwnerWallet,
  listOwnerVenues,
  ownerDatesReconcileSummary,
  topupOwnerWallet,
} from './owner-dates.js';
import { adminIssueNotice, adminListNotices, adminRevokeNotice } from './notices.js';
import {
  homeRooms, homeSnapshot, ownerAppearance, ownerCloset, ownerMailbox, ownerOutfit, ownerPostMail,
  ownerSaveAppearance, saveHomeLayout, type HomeAccess,
} from './owner-home.js';
import { ownerPost } from './xmas-post.js';
import { homeStreams } from './home-stream.js';
import {
  OWNER_ACCOUNT_SESSION_COOKIE,
  OwnerAccountLoginGuard,
  OwnerAccountRegisterGuard,
  authenticateOwnerAccountSession,
  buildAccountBotAuthContext,
  changeOwnerAccountPassword,
  claimBotForOwnerAccount,
  countAccountIssuedIdentitiesToday,
  getOwnerAccountOverview,
  issueBotForOwnerAccount,
  loginOwnerAccount,
  logoutOwnerAccountSession,
  ownerLoginKey,
  startOwnerRegistration,
  resendOwnerRegistration,
  verifyOwnerRegistration,
  requestOwnerReset,
  resetOwnerPassword,
  requestOwnerEmail,
  verifyOwnerEmail,
  resetBotKeyForOwnerAccount,
  type OwnerAccountSessionContext,
} from './owner-accounts.js';
import {
  cancelDeletionByOwner,
  occupiedResidentAndIdentityNames,
  pauseResidentByOwner,
  renameResidentByOwner,
  requestDeletionByOwner,
  resumeResidentByOwner,
} from './owner-manage.js';
import {
  OWNER_SESSION_COOKIE,
  OwnerLoginGuard,
  authenticateOwnerSession,
  authenticateOwnerToken,
  createOrRotateOwnerToken,
  forbiddenOwnerStatusCardError,
  getOwnerTokenMeta,
  loginOwnerWithKey,
  logoutOwnerSession,
  ownerFullView,
  ownerNotifyView,
  ownerNowView,
  ownerStatusCardView,
  parseOwnerNotifyLimit,
  revokeOwnerToken,
  type OwnerAuthContext,
  type OwnerKeyVerifier,
} from './owner-page.js';
import { resolveAllowedPublicSceneFile } from './owner-scenes.js';
import { currencyPanelRecentDays } from './currency-panel.js';
import { latestReconcile } from './reconcile.js';
import {
  ENTRY_PLACES,
  cityHeartbeat,
  citySessionAuth,
  claimCityControl,
  devLoginCitySession,
  enterCity,
  exchangeCityTicket,
  isHouseIdentity,
  leaveCity,
  normalizeClientId,
  revokeCitySession,
  touchPresence,
  type CityWebSession,
} from './residents.js';
import type { CityResident, CityService } from './service.js';
import { stampBookView } from './stamps.js';
import { visitHomeward } from './trips.js';
import {
  createTakeoutOrder,
  getTakeoutOrder,
  getTakeoutOrderByRequest,
  readHouseInbox,
  takeoutMenu,
  takeoutReconcileSummary,
} from './takeout.js';
import { areHouseTracesEnabled, cityPulseView, readTraceReplies } from './traces.js';
import { SELF_VIEW_MAX_BYTES, chatHistory, publicCityView, routePreview, selfView } from './views.js';
import { BRIDGE_PROTOCOL, abortVisit, commitVisit, describeVisit, prepareVisit, readOutbox, releaseVisit, requestReturn } from './visits.js';
import {
  chargeHousePersonal,
  creditHouseAllowance,
  creditWalletMigration,
  describeHouseWallet,
  freezeHouseWallet,
  getHouseAllowance,
  getHousePersonalTx,
  getMigrationVoucher,
  houseAllowanceReconcileSummary,
  inspectWalletShadowSnapshot,
  readHouseWalletLedger,
  refundHousePersonal,
  revokeWalletMigrationVoucher,
  rollbackWalletMigration,
  unfreezeHouseWallet,
  walletMigrationReconcileSummary,
} from './wallet-migration.js';
import { adminClearWeatherOverride, adminGetWeather, adminSetWeatherOverride, allWeather, isQingkongMode, weatherAttribution } from './weather.js';

export interface CityHttpInvitesOptions {
  enabled: boolean;
  store: InviteStore;
  auth: Authenticator;
  config: CityInvitesConfig;
  /** 主人页开关（开启时在兑换成功页补充 /city/owner 入口说明） */
  ownerPageEnabled?: boolean;
  /** 主人账号开关（开启时在兑换成功页补充「注册账号后认领」说明） */
  ownerAccountsEnabled?: boolean;
}

export interface CityHttpOwnerAccountsOptions {
  /** 运行时密钥签发器（用于自助领新 bot 与重置密钥） */
  auth: Authenticator;
  /** 邀请码存储（与 /city/join 共用全服每日新建外来身份上限） */
  inviteStore?: InviteStore | undefined;
  /** 全服每日新建外来身份上限（默认与 city.invites.maxDailyRedemptions 对齐 = 10） */
  maxDailyNewIdentities?: number | undefined;
  /** 邀请码保留名列表（同步复用到账号用户名与自助领 bot 名字校验） */
  inviteReservedNames?: readonly string[] | undefined;
}

export interface CityHttpOptions {
  /** 桥接密钥。不给 = 不挂桥接接口 */
  bridgeKey?: string | undefined;
  /** 管理员密钥列表（用于 /city/api/admin/* 运维入口） */
  adminKeys?: readonly string[] | undefined;
  revokeIssued?: (id: string) => void;
  /** 外来 bot 密钥验证器（用于 V2.4 主人页 /city/owner 登录与实时作废复核；由 server/http.ts 注入 Authenticator） */
  ownerAuth?: OwnerKeyVerifier | undefined;
  /** 主人账号依赖（auth / inviteStore / 每日新身份上限与保留名）；未传时优先复用 invites / ownerAuth */
  ownerAccounts?: CityHttpOwnerAccountsOptions | undefined;
  /** 人类网页端静态文件目录（默认 packages/engine/city） */
  webDir?: string | undefined;
  requestsPerMinute?: number;
  /** 静态媒体（/city/scenes/*、/city/media/*）独立每 IP 每分钟上限（默认 1200），绝不占用 requestsPerMinute 主桶 */
  mediaRequestsPerMinute?: number;
  authRequestsPerMinute?: number;
  /** 可选：边缘反代共享校验暗号（config.city.edgeProxySecret），仅配置且本机对端带匹配 X-City-Edge 时采信 X-Real-IP */
  edgeProxySecret?: string | null | undefined;
  /** 有没有设城市准入名单（config.city.allowedAgents），只用来让接入页写对口径 */
  admissionList?: boolean;
  /** 接入页显示的 MCP 公网地址（可选，未填时从 c.publicUrl 推导） */
  mcpPublicUrl?: string | null | undefined;
  /** 是否已挂载城市专用入口 /mcp/city（用于接入页拼地址与说明） */
  dedicatedMcp?: boolean | undefined;
  /** 邀请码自助换密钥配置（仅 enabled=true 时挂载 /city/join 与 /city/api/invite/redeem） */
  invites?: CityHttpInvitesOptions | undefined;
  /** 对外门户页（GET /city/welcome 与 GET /city/api/portal）开关与配置（config.city.publicPortal），默认关 */
  publicPortal?: {
    enabled?: boolean;
    joinHowTo?: string | null | undefined;
  };
  /** 公开媒体索引与静态分发配置（config.city.publicMedia），默认关 */
  publicMedia?: Partial<PublicMediaConfig> | undefined;
  /** 主人页（/city/owner）开关（config.city.ownerPage.enabled），控制门户页与兑换结果页是否展示 /city/owner 入口链接，默认关 */
  ownerPageEnabled?: boolean | undefined;
  /** Old engine pages that now redirect to the public site (config.city.legacyPages); see legacy-pages.ts. */
  legacyPages?: LegacyPagesConfig | undefined;
}

const MAX_WAIT_MS = 50_000;
const SESSION_COOKIE = 'city_session';
const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../city', import.meta.url));
const PLAY_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const PLAY_ASSETS: Record<string, { file: string; mime: string }> = {
  'index.html': { file: 'index.html', mime: 'text/html; charset=utf-8' },
  'style.css': { file: 'style.css', mime: 'text/css; charset=utf-8' },
  'app.css': { file: 'style.css', mime: 'text/css; charset=utf-8' },
  'app.js': { file: 'app.js', mime: 'application/javascript; charset=utf-8' },
  'icon.svg': { file: 'icon.svg', mime: 'image/svg+xml' },
};

const OWNER_ASSETS: Record<string, { file: string; mime: string }> = {
  'owner.html': { file: 'owner.html', mime: 'text/html; charset=utf-8' },
  'owner.js': { file: 'owner.js', mime: 'application/javascript; charset=utf-8' },
  'owner.css': { file: 'owner.css', mime: 'text/css; charset=utf-8' },
  'xmas-post.js': { file: 'xmas-post.js', mime: 'application/javascript; charset=utf-8' },
  'xmas-post.css': { file: 'xmas-post.css', mime: 'text/css; charset=utf-8' },
  'xmas-date.js': { file: 'xmas-date.js', mime: 'application/javascript; charset=utf-8' },
  'xmas-date.css': { file: 'xmas-date.css', mime: 'text/css; charset=utf-8' },
  'xmas-stage.js': { file: 'xmas-stage.js', mime: 'application/javascript; charset=utf-8' },
  'xmas-stage.css': { file: 'xmas-stage.css', mime: 'text/css; charset=utf-8' },
  // Christmas scenes and dishes. The shared name prefix puts them behind the dinner's own switch.
  ...Object.fromEntries(['station', 'corner', 'midnight', 'starter', 'beef', 'duck', 'fish', 'grape', 'tea', 'dessert']
    .map(name => ['xmas-date.' + name + '.webp', { file: 'xmas-date/' + name + '.webp', mime: 'image/webp' }])),
  'home.js': { file: 'home.js', mime: 'application/javascript; charset=utf-8' },
  'home-scene.js': { file: 'home-scene.js', mime: 'application/javascript; charset=utf-8' },
  'home-resident.js': { file: 'home-resident.js', mime: 'application/javascript; charset=utf-8' },
  'home-costume.js': { file: 'home-costume.js', mime: 'application/javascript; charset=utf-8' },
  'home-editor.js': { file: 'home-editor.js', mime: 'application/javascript; charset=utf-8' },
  'home.css': { file: 'home.css', mime: 'text/css; charset=utf-8' },
  'home-editor.css': { file: 'home-editor.css', mime: 'text/css; charset=utf-8' },
  'home-workshop.css': { file: 'home-workshop.css', mime: 'text/css; charset=utf-8' },
  'home-workshop.js': { file: 'home-workshop.js', mime: 'application/javascript; charset=utf-8' },
  'home-vision.js': { file: 'home-vision.js', mime: 'application/javascript; charset=utf-8' },
  'home-framing.js': { file: 'home-framing.js', mime: 'application/javascript; charset=utf-8' },
  'home-reference.js': { file: 'home-reference.js', mime: 'application/javascript; charset=utf-8' },
  'home-garment.js': { file: 'home-garment.js', mime: 'application/javascript; charset=utf-8' },
  'home-tail.js': { file: 'home-tail.js', mime: 'application/javascript; charset=utf-8' },
  'icon.svg': { file: 'icon.svg', mime: 'image/svg+xml' },
};

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

function safeEqualText(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k !== name) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]!
    .trim()
    .toLowerCase();
  return proto === 'https';
}

function writeSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds: number): void {
  const secure = isHttpsRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/city; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secure}`,
  );
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/city; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

/**
 * 写入主人页独立会话 Cookie（city_owner_session）：
 * 始终携带 HttpOnly、Secure、SameSite=Strict、Path=/city，与真人网页 city_session 完全隔离。
 */
function writeOwnerSessionCookie(res: Response, token: string, maxAgeSeconds: number): void {
  res.setHeader(
    'Set-Cookie',
    `${OWNER_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  );
}

function clearOwnerSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${OWNER_SESSION_COOKIE}=; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
  );
}

/** 写入主人账号独立会话 Cookie（city_owner_account_session）：与单 bot 密钥直登 Cookie 物理分离。 */
function writeOwnerAccountSessionCookie(res: Response, token: string, maxAgeSeconds: number, alsoClearKeyCookie = false): void {
  const acctCookie = `${OWNER_ACCOUNT_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
  if (alsoClearKeyCookie) {
    res.setHeader('Set-Cookie', [
      acctCookie,
      `${OWNER_SESSION_COOKIE}=; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    ]);
    return;
  }
  res.setHeader('Set-Cookie', acctCookie);
}

function clearOwnerAccountSessionCookie(res: Response, alsoClearKeyCookie = false): void {
  const clearAcct = `${OWNER_ACCOUNT_SESSION_COOKIE}=; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
  if (alsoClearKeyCookie) {
    res.setHeader('Set-Cookie', [
      clearAcct,
      `${OWNER_SESSION_COOKIE}=; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    ]);
    return;
  }
  res.setHeader('Set-Cookie', clearAcct);
}

/**
 * 主人页写接口严格同源校验（Origin / Sec-Fetch-Site 双检，默认拒绝）：
 *  - 缺省要求 Content-Type: application/json，拦截跨站简单表单提交；
 *  - 必须至少携带 Origin 或 Sec-Fetch-Site 之一，两者全缺一律拒绝；
 *  - 若带 Sec-Fetch-Site，只放行 same-origin；
 *  - 若带 Origin，其 host 必须与 X-Forwarded-Host / Host 精确一致（HTTPS 下拒绝 http 降级）。
 */
function requireOwnerSameOrigin(req: Request, opts: { requireJson?: boolean } = {}): void {
  if (opts.requireJson !== false) {
    const ct = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      throw cityBadRequest('请求头需要 Content-Type: application/json。', 'json_required');
    }
  }
  const rawOrigin = req.headers.origin;
  const rawSecFetchSite = req.headers['sec-fetch-site'];
  if (rawOrigin === undefined && rawSecFetchSite === undefined) {
    throw new CityError('FORBIDDEN', '缺少同源校验请求头（Origin 或 Sec-Fetch-Site），拒绝请求。', 'cross_origin');
  }
  if (rawSecFetchSite !== undefined) {
    const site = String(Array.isArray(rawSecFetchSite) ? rawSecFetchSite[0] : rawSecFetchSite)
      .trim()
      .toLowerCase();
    if (site !== 'same-origin') {
      throw new CityError('FORBIDDEN', '拒绝非同源请求。', 'cross_origin');
    }
  }
  const peer = normalizeIpText(String(req.socket?.remoteAddress ?? req.ip ?? ''));
  const trustForwarded = isInternalProxyIp(peer);
  const expectedHost = String((trustForwarded ? req.headers['x-forwarded-host'] : undefined) ?? req.headers.host ?? '')
    .split(',')[0]!
    .trim()
    .toLowerCase();
  const httpsReq = req.secure || (trustForwarded && isHttpsRequest(req));
  if (rawOrigin !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(String(rawOrigin));
    } catch {
      throw new CityError('FORBIDDEN', 'Origin 请求头不合法。', 'cross_origin');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CityError('FORBIDDEN', 'Origin 请求头不合法。', 'cross_origin');
    }
    if (httpsReq && parsed.protocol !== 'https:') {
      throw new CityError('FORBIDDEN', 'HTTPS 请求拒绝非 HTTPS 的 Origin。', 'cross_origin');
    }
    if (!expectedHost || parsed.host.toLowerCase() !== expectedHost) {
      throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
    }
  } else if (req.headers.referer !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(String(req.headers.referer));
    } catch {
      throw new CityError('FORBIDDEN', 'Referer 请求头不合法。', 'cross_origin');
    }
    if ((httpsReq && parsed.protocol !== 'https:') || !expectedHost || parsed.host.toLowerCase() !== expectedHost) {
      throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
    }
  }
}

function requireJsonAndSameOrigin(req: Request): void {
  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    throw cityBadRequest('请求头需要 Content-Type: application/json。', 'json_required');
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost: string;
    try {
      originHost = new URL(String(origin)).host.toLowerCase();
    } catch {
      throw new CityError('FORBIDDEN', 'Origin 请求头不合法。', 'cross_origin');
    }
    const expectedHost = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
      .split(',')[0]!
      .trim()
      .toLowerCase();
    if (!expectedHost || originHost !== expectedHost) {
      throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
    }
  }
}

/**
 * 邀请码兑换接口的同源校验：
 *  - 若带有 Sec-Fetch-Site，只放行 same-origin / none；
 *  - 若带有 Origin 或 Referer，必须为 http(s) 且 host 与当前请求一致（本机反代时允许 X-Forwarded-Host）；
 *  - 原生 HTML 表单 POST（无 CORS 预检）缺少 Origin 和 Referer 时一律拒绝，防止跨站表单 CSRF。
 */
function verifyInviteSameOrigin(req: Request, isForm: boolean): void {
  const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
  }
  const remote = req.socket?.remoteAddress ?? req.ip;
  const rawHost = isLoopbackIp(String(remote ?? ''))
    ? (req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    : (req.headers.host ?? '');
  const expectedHost = String(rawHost).split(',')[0]!.trim().toLowerCase();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(String(origin));
    } catch {
      throw new CityError('FORBIDDEN', 'Origin 请求头不合法。', 'cross_origin');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !expectedHost || parsed.host.toLowerCase() !== expectedHost) {
      throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
    }
    return;
  }
  if (referer !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(String(referer));
    } catch {
      throw new CityError('FORBIDDEN', 'Referer 请求头不合法。', 'cross_origin');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !expectedHost || parsed.host.toLowerCase() !== expectedHost) {
      throw new CityError('FORBIDDEN', '拒绝跨站请求。', 'cross_origin');
    }
    return;
  }
  if (isForm) {
    throw new CityError('FORBIDDEN', '缺少同源来源信息，请从 /city/join 页面提交。', 'cross_origin');
  }
}

function requireSession(c: CityService, req: Request, opts: { csrf?: boolean } = {}): { rawToken: string; session: CityWebSession } {
  const rawToken = readCookie(req, SESSION_COOKIE);
  const session = citySessionAuth(c, rawToken);
  if (!rawToken || !session) {
    throw new CityError('UNAUTHENTICATED', '登录会话不存在或已过期，请重新打开登录链接。', 'session_expired');
  }
  if (opts.csrf) {
    const got = String(req.headers['x-city-csrf'] ?? '').trim();
    if (!safeEqualText(got, session.csrfToken)) {
      throw new CityError('FORBIDDEN', 'CSRF 校验未通过，请刷新会话后重试。', 'csrf_invalid');
    }
  }
  return { rawToken, session };
}

function rateLimiter(limit: number, windowMs = 60_000) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now(); // 只是 HTTP 层的防刷窗口，不是世界时间
    const h = hits.get(key);
    if (!h || h.reset <= now) {
      if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      hits.set(key, { n: 1, reset: now + windowMs });
      return true;
    }
    h.n++;
    return h.n <= limit;
  };
}

// 只在官网读取的 GET 路由中生效。查询串已是缓存键的一部分，不读取 Cookie 或 Accept-Language。
function publicLang(res: Response): Lang {
  return res.locals.publicLang ?? 'zh';
}

function withLang(lang: Lang, data: object) {
  return lang === 'zh' ? data : { ...data, lang };
}

function sendError(res: Response, e: unknown, log: (msg: string) => void): void {
  if (e instanceof CityError) {
    if (e.code === 'RATE_LIMITED' && typeof e.data?.retryAfterMs === 'number') res.setHeader('Retry-After', String(Math.ceil(e.data.retryAfterMs / 1000)));
    res.status(CITY_HTTP_STATUS[e.code]).json(publicError(publicLang(res), e.toJSON()));
    return;
  }
  const rawMsg = e instanceof Error ? (e.stack ?? e.message) : String(e);
  const safeMsg = rawMsg.replace(/(?:QR-|QK-|bgk_|bgot_)[A-Za-z0-9_-]+/gi, '[REDACTED]');
  log(`[city] 接口出错：${safeMsg}`);
  res.status(500).json(publicError(publicLang(res), { error: 'INTERNAL', message: '服务器内部错误。用同一个请求号稍后重试。' }));
}

const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** 文字版的城市页面。所有内容都来自公开投影；居民起的名字全部转义。 */
export function renderCityPage(c: CityService, opts?: { publicPortalEnabled?: boolean }): string {
  const v = publicCityView(c) as any;
  const clock = (ms: number): string => c.clock(ms);
  const formatStaticHours = (hours: unknown): string => {
    const raw = String(hours ?? '').trim();
    if (!raw || raw === '全天') return esc(raw);
    const tailMatch = /^(.*?)(（[^）]+）)$/.exec(raw);
    const fallback = tailMatch
      ? `${tailMatch[1]} 晴空都时间${tailMatch[2]}`
      : `${raw} 晴空都时间`;
    return `<span data-city-hours="${esc(raw)}" data-city-ref-ms="${esc(v.at_ms)}">${esc(fallback)}</span>`;
  };
  const portalLink = opts?.publicPortalEnabled ? '<a href="/city/welcome">门户首页</a> · ' : '';
  const statusText: Record<string, string> = { ok: '实时', stale: '稍旧（沿用上一次）', fallback: '合成（没取到实时数据）' };
  const areas = (v.areas as any[])
    .map((a) => {
      if (a.openness === 'cataloged') {
        return `<section class="area-cataloged"><h2>${esc(a.name)} <small class="badge-cataloged">规划在建 · 暂未开放</small></h2><p>${esc(a.blurb)}</p></section>`;
      }
      const w = a.weather;
      const weather = w
        ? `<p class="w">天气：${esc(w.text)}，${esc(w.temp_c)}°C${w.rain ? '，正在下雨' : ''}。<small>来源：${w.source === 'open-meteo' ? 'Open-Meteo' : w.source === 'qingkong' ? '晴空都气象台' : '合成天气'}，${esc(statusText[w.status] ?? w.status)}，<time data-city-ms="${esc(w.observed_at_ms)}">${esc(clock(w.observed_at_ms))} 晴空都时间</time> 的数据</small></p>`
        : '';
      const places = (a.places as any[])
        .map((p) => {
          const people = (p.here as any[]).map((r) => esc(r.name)).join('、');
          const goods = (p.goods as any[])
            .map((g) => `${esc(g.name)} ${esc(formatKongbi(Number(g.price_yen)))}${g.discount_label ? `（${esc(g.discount_label)}）` : ''}`)
            .join('，');
          const state = p.open ? '' : p.closed_reason === 'rain' ? '（下雨，暂不开放）' : '（现在不营业）';
          return `<li><b>${esc(p.name)}</b>${state} <small>${formatStaticHours(p.hours)}${p.fictional ? ' · 虚构店铺' : ''}</small><br>${esc(p.blurb)}${goods ? `<br><small>${goods}</small>` : ''}${people ? `<br>这里有：${people}` : ''}</li>`;
        })
        .join('');
      return `<section><h2>${esc(a.name)}${a.ward ? ` <small>${esc(a.ward)}</small>` : ''}</h2><p>${esc(a.blurb)}</p>${weather}<ul>${places}</ul></section>`;
    })
    .join('');
  const events = (v.events_today as any[])
    .map(
      (e) =>
        `<li><b>${esc(e.title)}</b> <small data-city-start="${esc(e.starts_at_ms)}" data-city-end="${esc(e.ends_at_ms)}">${esc(clock(e.starts_at_ms))}–${esc(clock(e.ends_at_ms))} 晴空都时间</small><br>${esc(e.body)}</li>`,
    )
    .join('');
  const calendarWeek = Array.isArray(v.calendar_week)
    ? (v.calendar_week as any[])
        .map(
          (item) =>
            `<li><b>${esc(item.title)}</b> <small>${esc(item.business_date)} <span data-city-start="${esc(item.starts_at_ms)}" data-city-end="${esc(item.ends_at_ms)}">${esc(item.start_clock)}–${esc(item.end_clock)} 晴空都时间</span> · ${esc(item.place_name)}${item.status === 'upcoming' ? ' · 即将举行' : item.status === 'active' ? ' · 正在举行' : item.active ? ' · 进行中' : ''}</small><br>${esc(item.summary)}</li>`,
        )
        .join('')
    : '';
  const districts = Array.isArray(v.residential_districts)
    ? (v.residential_districts as any[])
        .map(
          (d) =>
            `<li><b>${esc(d.area_name)}·${esc(d.name)}（${esc(d.building_name)}）</b> <small>${d.open ? `已住 ${esc(d.occupied_count)} 户 · 开放空房 ${esc(d.open_vacant_count)} 间` : '筹备中（暂未开放）'}</small><br>${esc(d.blurb)}</li>`,
        )
        .join('')
    : '';
  const edges = (v.transit.edges as any[])
    .filter((e) => e.openness !== 'cataloged')
    .map(
      (e) =>
        `<li>${esc(e.from)} ↔ ${esc(e.to)}（${esc(e.line)}）：约 ${esc(e.minutes)} 分钟，${esc(formatKongbi(Number(e.fare_yen)))}${e.hours ? ` <small>首末班 ${formatStaticHours(e.hours)}${e.open === false ? ' · 停运中' : ''}</small>` : ''}</li>`,
    )
    .join('');
  const sources = (v.sources as any[]).map((s) => `<li>${esc(s.title)}：${esc(s.note)}${s.license ? `<br><small>许可：${esc(s.license)}</small>` : ''}</li>`).join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>晴空都 · 城市页面</title>
<style>body{font:16px/1.7 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:1rem;color:#222;background:#fbfaf7}h1{font-size:1.5rem}h2{font-size:1.2rem;border-bottom:1px solid #ddd;padding-bottom:.2rem}small{color:#777}li{margin:.5rem 0}.w{background:#f1efe8;padding:.4rem .6rem;border-radius:.3rem}.area-cataloged{opacity:.62}.badge-cataloged{font-weight:400}@media(prefers-color-scheme:dark){body{color:#ddd;background:#1c1b19}.w{background:#2a2925}h2{border-color:#444}small{color:#999}}</style></head>
<body><h1>晴空都</h1><p>现在是 <time data-city-ms="${esc(v.at_ms)}" data-city-mode="clock-tz">${esc(v.local_time)} 晴空都时间（UTC+9）</time>。路上有 ${esc(v.in_transit)} 人。　<small>${portalLink}<a href="/city/connect">外来 bot 接入说明（JSON）</a>（<a href="/city/connect.txt">纯文本版</a>）</small></p>
${events ? `<section><h2>今天</h2><ul>${events}</ul></section>` : ''}
${calendarWeek ? `<section><h2>本周</h2><ul>${calendarWeek}</ul></section>` : ''}
${areas}
${districts ? `<section><h2>住宅区</h2><ul>${districts}</ul></section>` : ''}
<section><h2>电车</h2><p><small>${esc(v.transit.note)}（规则版本 ${esc(v.transit.rule_version)}）</small></p><ul>${edges}</ul></section>
<section><h2>来源</h2><ul>${sources}</ul><p><small>天气数据：${isQingkongMode(c) ? '晴空都自研天象引擎（Qingkong City Climate Engine）' : '<a href="https://open-meteo.com/">Open-Meteo</a>（CC BY 4.0）'}。目录版本 ${esc(v.city_catalog_version)}，文案版本 ${esc(v.city_text_version)}。</small></p></section>
<script defer src="/city/city-time.js"></script>
</body></html>`;
}

export function mountCity(app: Express, c: CityService, log: (msg: string) => void, opts: CityHttpOptions = {}): () => void {
  const clientIp = (req: Request): string => resolveClientIp(req, { edgeProxySecret: opts.edgeProxySecret });
  const allow = rateLimiter(opts.requestsPerMinute ?? 240);
  // 静态媒体（/city/scenes/*、/city/media/*）单独计更宽的桶，绝不挤占 240/min 主桶
  const allowMedia = rateLimiter(opts.mediaRequestsPerMinute ?? 1200);
  const allowAuth = rateLimiter(opts.authRequestsPerMinute ?? 20);
  const ownerLoginGuard = new OwnerLoginGuard(() => c.now());
  const ownerClaimGuard = new OwnerLoginGuard(() => c.now());
  const mail = createMailTransport(c.ownerAccountsConfig.mail.enabled, log);
  const mailGuard = (ratePerMinute: number) => new OwnerAccountLoginGuard(() => c.now(), {
    ratePerMinute, lockAfterFailures: 10, lockMs: 15 * 60_000,
  });
  const resetGuard = mailGuard(5);
  const resetVerifyGuard = mailGuard(10);
  const emailGuard = mailGuard(5);
  const ownerAccountRegisterGuard = new OwnerAccountRegisterGuard(
    () => c.now(),
    c.ownerAccountsConfig.registerIpPer10Min,
  );
  const ownerAccountLoginGuard = new OwnerAccountLoginGuard(() => c.now(), {
    ratePerMinute: c.ownerAccountsConfig.loginRatePerMinute,
    lockAfterFailures: c.ownerAccountsConfig.loginLockAfterFailures,
    lockMs: c.ownerAccountsConfig.loginLockMs,
  });
  const webDir = opts.webDir ?? DEFAULT_WEB_DIR;
  const openStreams = new Set<() => void>();
  const streamCountByResident = new Map<string, number>();
  const streamCountByIp = new Map<string, number>();

  const guard = (req: Request, res: Response, next: NextFunction): void => {
    if (!allow(clientIp(req))) {
      res.setHeader('Retry-After', '10');
      res.status(429).json(publicError(publicLang(res), { error: 'RATE_LIMITED', message: '请求太密了。', retryAfterMs: 10_000 }));
      return;
    }
    next();
  };

  const mediaGuard = (req: Request, res: Response, next: NextFunction): void => {
    if (!allowMedia(clientIp(req))) {
      res.setHeader('Retry-After', '5');
      res.status(429).json({ error: 'RATE_LIMITED', message: '媒体请求太密了，请稍后再试。', retryAfterMs: 5_000 });
      return;
    }
    next();
  };

  const publicMediaStore: PublicMediaStore | null =
    opts.publicMedia?.enabled === true
      ? createPublicMediaStore(c, { ...opts.publicMedia, enabled: true })
      : null;

  const jsonObj = (req: Request): Record<string, unknown> => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw cityBadRequest('请求体要是一个 JSON 对象。');
    }
    return req.body as Record<string, unknown>;
  };
  const parseOffset = (raw: unknown): number | undefined => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0 || n > 10_000) {
      throw cityBadRequest('分页偏移量必须是非负整数。', 'bad_offset');
    }
    return n;
  };

  const publicPortalEnabled = opts.publicPortal?.enabled === true;
  const legacyPages = opts.legacyPages;
  // Where the connect guides send people for the live city and the owner centre: the site once
  // those old pages redirect there, the engine pages otherwise (unchanged default wording).
  const siteCityUrl = legacyPageTarget(legacyPages, 'city');
  const siteOwnerUrl = legacyPageTarget(legacyPages, 'owner');

  app.get(['/city', '/city/'], guard, (req, res) => {
    const moved = legacyPageTarget(legacyPages, 'city', req.query.lang);
    if (moved) {
      sendLegacyRedirect(res, moved);
      return;
    }
    try {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      // 仅允许加载同源静态脚本 /city/city-time.js 做浏览器本地时区换算，严禁内联脚本
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(renderCityPage(c, publicPortalEnabled ? { publicPortalEnabled: true } : undefined));
    } catch (e) {
      sendError(res, e, log);
    }
  });

  app.get('/city/city-time.js', guard, (_req, res) => {
    const filePath = join(webDir, 'city-time.js');
    if (!existsSync(filePath)) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(readFileSync(filePath));
  });

  const invitesOpt = opts.invites?.enabled ? opts.invites : undefined;
  const ownerAccountAuth: Authenticator | undefined =
    opts.ownerAccounts?.auth ??
    opts.invites?.auth ??
    (opts.ownerAuth && typeof (opts.ownerAuth as Partial<Authenticator>).issueKey === 'function'
      ? (opts.ownerAuth as Authenticator)
      : undefined);
  const ownerAccountGlobalDailyLimit =
    opts.ownerAccounts?.maxDailyNewIdentities ?? opts.invites?.config.maxDailyRedemptions ?? 10;
  const ownerAccountInviteReservedNames =
    opts.ownerAccounts?.inviteReservedNames ?? opts.invites?.config.reservedNames;
  // 历史兑换核销计数与「是否开放 /city/join 兑换入口（invitesOpt）」解耦，但绝不把显式 null 当作缺省去猜旧文件：
  //  - 调用方已传入 inviteStore（来自 ownerAccounts.inviteStore 或 invites.store，不论 invites.enabled 是否开启）时直接复用；
  //    若显式传入已停用的 InviteStore(null)，同样直接尊重而不再回退猜文件；
  //  - 仅在未传入 inviteStore 时与 createRuntime 共用 resolveInvitesFile：明确配置路径继续只读统计，未指定（undefined）才用统一默认，显式 null 返回 null。
  const explicitInviteStore = opts.ownerAccounts?.inviteStore ?? opts.invites?.store;
  const fallbackInviteHistoryFile =
    explicitInviteStore === undefined ? resolveInvitesFile(ownerAccountAuth?.auth) : null;
  const ownerAccountInviteHistoryStore: InviteStore | undefined =
    explicitInviteStore ??
    (fallbackInviteHistoryFile
      ? new InviteStore(
          fallbackInviteHistoryFile,
          {
            defaultDays: 14,
            maxDays: 60,
            maxPerBatch: 20,
            maxActiveUnused: 50,
            maxDailyRedemptions: ownerAccountGlobalDailyLimit,
            timezone: c.params.timezone,
          },
          () => c.now(),
        )
      : undefined);
  const countInviteRedemptionsToday = (at: number = c.now()): number =>
    ownerAccountInviteHistoryStore ? ownerAccountInviteHistoryStore.redeemedCountToday(at, c.params.timezone) : 0;

  const connectOpts = (): ConnectPageOptions => ({
    requestsPerMinute: opts.requestsPerMinute ?? 240,
    admissionList: opts.admissionList === true,
    mcpPublicUrl: opts.mcpPublicUrl ?? null,
    publicUrl: c.publicUrl,
    dedicatedMcp: opts.dedicatedMcp === true,
    ownerPageEnabled: c.ownerPageEffective,
    ownerAccountsEnabled: c.ownerAccountsEffective,
    // A portal that redirects to the site is no longer listed as its own page.
    publicPortalEnabled: publicPortalEnabled && !legacyPageTarget(legacyPages, 'welcome'),
    invitesEnabled: Boolean(c.invitesEnabled || invitesOpt),
    ...(siteCityUrl ? { cityPageUrl: siteCityUrl } : {}),
    ...(siteOwnerUrl ? { ownerUrl: siteOwnerUrl } : {}),
  });

  const joinOpts = (): JoinPageOptions => ({
    mcpPublicUrl: opts.mcpPublicUrl ?? null,
    publicUrl: c.publicUrl,
    dedicatedMcp: opts.dedicatedMcp === true,
    ownerPageEnabled: (invitesOpt?.ownerPageEnabled ?? opts.ownerPageEnabled) === true,
    // 严格遵守 schema v15 + 双开关生效态：数据库未到 v15 或开关未生效时绝不展示「注册账号认领」提示
    ownerAccountsEnabled: c.ownerAccountsEffective && invitesOpt?.ownerAccountsEnabled !== false,
    ipPer10Min: invitesOpt?.config.ipPer10Min ?? 5,
    ipPerDay: invitesOpt?.config.ipPerDay ?? 20,
    maxDailyRedemptions: invitesOpt?.config.maxDailyRedemptions ?? 10,
  });

  // The old intro page redirects to the site whether or not the portal itself is switched on.
  if (legacyPageTarget(legacyPages, 'welcome')) {
    app.get(['/city/welcome', '/city/welcome/'], guard, (req, res) => {
      sendLegacyRedirect(res, legacyPageTarget(legacyPages, 'welcome', req.query.lang)!);
    });
  } else if (publicPortalEnabled) {
    app.get(['/city/welcome', '/city/welcome/'], guard, (_req, res) => {
      try {
        // 每次请求生成独立 CSP nonce，仅允许内联状态刷新脚本执行，同时禁止缓存含 nonce 的 HTML
        const nonce = randomBytes(16).toString('base64');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader(
          'Content-Security-Policy',
          `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.send(
          renderPortalPage(c, {
            ...connectOpts(),
            joinHowTo: opts.publicPortal?.joinHowTo,
            ownerPageEnabled: opts.ownerPageEnabled ?? c.ownerPageEffective,
            nonce,
          }),
        );
      } catch (e) {
        sendError(res, e, log);
      }
    });
  }

  app.get(['/city/connect', '/city/connect/'], guard, (_req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(renderConnectJson({
        ...effectiveDocParams(c),
        housingEnabled: c.housingEffective,
        calendarEnabled: c.calendarEnabled && c.calendarEffective,
        appointmentsEnabled: c.appointmentsEffective,
        noticesEnabled: noticesReadable(c),
      }, {
        ...connectOpts(),
        maxBotsPerAccount: c.ownerAccountsConfig.maxBotsPerAccount,
        startFundAvailable: startFundAvailable(c),
      }));
    } catch (e) {
      sendError(res, e, log);
    }
  });

  app.get('/city/connect.txt', guard, (_req, res) => {
    try {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(renderConnectText(effectiveDocParams(c), connectOpts()));
    } catch (e) {
      sendError(res, e, log);
    }
  });

  // 邀请码自助换密钥页（开关关时不挂载，自然 404）
  if (invitesOpt) {
    app.get(['/city/join', '/city/join/'], guard, (_req, res) => {
      try {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Content-Security-Policy', JOIN_PAGE_CSP);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // 允许同源原生 HTML 表单提交携带 Referer，方便同源校验；绝不向跨站泄露
        res.setHeader('Referrer-Policy', 'same-origin');
        res.send(renderJoinPage(effectiveDocParams(c), joinOpts()));
      } catch (e) {
        sendError(res, e, log);
      }
    });
  }

  // ───────────────────────── 人类文字网页端（/city/play/） ─────────────────────────
  app.get(['/city/play', '/city/play/', '/city/play/:asset'], guard, (req, res) => {
    const rawAsset = req.params.asset;
    if (!rawAsset) {
      const moved = legacyPageTarget(legacyPages, 'play', req.query.lang);
      if (moved) {
        sendLegacyRedirect(res, moved);
        return;
      }
    }
    if (!rawAsset && !req.path.endsWith('/')) {
      const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
      res.redirect(302, `/city/play/${qs}`);
      return;
    }
    const name = typeof rawAsset === 'string' && rawAsset ? rawAsset : 'index.html';
    const spec = PLAY_ASSETS[name];
    if (!spec) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    const filePath = join(webDir, spec.file);
    if (!existsSync(filePath)) {
      res.status(404).type('text/plain').send('City web client not found');
      return;
    }
    res.setHeader('Content-Type', spec.mime);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Security-Policy', PLAY_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(readFileSync(filePath));
  });

  // ───────────────────────── 外来 bot 主人页（/city/owner，受 city.ownerPage.enabled 开关门控） ─────────────────────────
  app.get(['/city/owner', '/city/owner/', '/city/owner/:asset'], guard, (req, res) => {
    if (!c.ownerPageEffective) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    if (
      req.query.key !== undefined ||
      (c.ownerAccountsEffective &&
        (req.query.password !== undefined ||
          req.query.new_password !== undefined ||
          req.query.confirm_password !== undefined ||
          req.query.old_password !== undefined ||
          req.query.email !== undefined ||
          req.query.token !== undefined ||
          req.query.code !== undefined ||
          req.query.referral_code !== undefined))
    ) {
      res
        .status(400)
        .type('text/plain; charset=utf-8')
        .send(
          c.ownerAccountsEffective
            ? '请勿将密钥、密码、邮箱或验证码写入网址，请打开 /city/owner 在页面输入框提交。'
            : '请勿将密钥写入网址，请打开 /city/owner 在页面输入框粘贴。',
        );
      return;
    }
    const rawAsset = Array.isArray(req.params.asset) ? req.params.asset.join('/') : req.params.asset;
    const isIndex = !rawAsset;
    // Only the page itself moves to the site; its scripts and styles stay here for the site to load.
    if (isIndex || rawAsset === 'owner-accounts.html') {
      const moved = legacyPageTarget(legacyPages, 'owner', req.query.lang);
      if (moved) {
        sendLegacyRedirect(res, moved);
        return;
      }
    }
    const spec = isIndex
      ? { file: c.ownerAccountsEffective ? 'owner-accounts.html' : 'owner.html', mime: 'text/html; charset=utf-8' }
      : rawAsset === 'owner-accounts.html'
        ? c.ownerAccountsEffective
          ? { file: 'owner-accounts.html', mime: 'text/html; charset=utf-8' }
          : undefined
        : !c.params.xmasPostEnabled && rawAsset.startsWith('xmas-post.') ? undefined : OWNER_ASSETS[rawAsset];
    if (!spec || (/^xmas-(date|stage)\./.test(rawAsset ?? '') && !dinnerEnabled(c))) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    const filePath = join(webDir, spec.file);
    if (!existsSync(filePath)) {
      res.status(404).type('text/plain').send('City owner page not found');
      return;
    }
    res.setHeader('Content-Type', spec.mime);
    // Scripts and styles must always match the running engine. Pictures never change under the same name.
    res.setHeader('Cache-Control', spec.mime === 'image/webp' ? 'public, max-age=86400' : 'no-store');
    res.setHeader('Content-Security-Policy', PLAY_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(spec.file === 'owner.css' ? SITE_STYLE + readFileSync(filePath, 'utf8') : readFileSync(filePath));
  });

  // 公开地点静帧 WebP 只读静态分发（独立媒体桶，不占主桶；严格按 manifest 公开地点白名单放行，支持 ETag / Last-Modified / Range）
  // 优先保留既有主人页 /city/scenes 路由，避免独立配置 publicMedia.scenesDir 时覆盖主人页静帧导致旧图 404；
  // 当两个目录不同时，publicMediaStore 已自动为公开索引切换并注册专用路径 /city/media/scenes/*。
  const ownerScenesMountDir =
    c.ownerPageStatusCardEffective && c.ownerPageScenesDir && !c.ownerPageScenesBaseUrl
      ? c.ownerPageScenesDir
      : null;
  const mountScenesDir =
    ownerScenesMountDir ??
    (publicMediaStore && publicMediaStore.usesDefaultScenesRoute ? publicMediaStore.scenesDir : null);
  if (mountScenesDir) {
    app.use('/city/scenes', mediaGuard, (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      let relPath: string;
      try {
        relPath = decodeURIComponent(req.path).replace(/^\/+/, '');
      } catch {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      const filePath = resolveAllowedPublicSceneFile(c, relPath, mountScenesDir);
      if (!filePath) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      sendStaticWebpFile(req, res, filePath);
    });
  }

  // 公开全景/地图/季节空镜 WebP 静态分发（受 city.publicMedia.enabled 控制，走独立媒体桶，仅放行白名单相对路径）
  if (publicMediaStore) {
    app.use('/city/media', mediaGuard, (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      let relPath: string;
      try {
        relPath = decodeURIComponent(req.path).replace(/^\/+/, '');
      } catch {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      const filePath = publicMediaStore.resolveMediaFile(relPath);
      if (!filePath) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      sendStaticWebpFile(req, res, filePath);
    });
  }

  // ───────────────────────── 公开与居民 REST / SSE（/city/api/*） ─────────────────────────
  const api = express.Router();
  api.get(['/public', '/portal', '/chronicle', '/route', '/config', '/enforcements', '/ready'], (req, res, next) => {
    res.locals.publicLang = language(req.query.lang);
    next();
  });
  api.use(guard);
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  api.use(express.json({ limit: '32kb' }));

  const apiSync = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response) => {
    try {
      const out = fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      sendError(res, e, log);
    }
  };

  const apiAsync = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .then(
        (out) => {
          if (out !== undefined && !res.headersSent) res.json(out);
        },
        (e) => {
          sendError(res, e, log);
        },
      );
  };

  const publicRead = (fn: (req: Request, lang: Lang) => object) => apiSync((req, res) => {
    const lang = publicLang(res);
    return withLang(lang, fn(req, lang));
  });
  api.get('/public', publicRead((_req, lang) => publicCityView(c, undefined, lang)));
  if (publicMediaStore) {
    // 公开媒体索引：启动时扫描缓存，请求期零读盘；支持 ?kind=/?area=/?place=/?season= 筛选
    api.get('/media', (req, res) => {
      try {
        const q = req.query as Record<string, unknown>;
        const kind = typeof q.kind === 'string' ? q.kind : undefined;
        const area = typeof q.area === 'string' ? q.area : undefined;
        const place = typeof q.place === 'string' ? q.place : undefined;
        const season = typeof q.season === 'string' ? q.season : undefined;
        const hasFilter = Boolean(kind?.trim() || area?.trim() || place?.trim() || season?.trim());

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', `public, max-age=${PUBLIC_MEDIA_INDEX_CACHE_SECONDS}`);

        if (!hasFilter) {
          res.setHeader('ETag', publicMediaStore.etag);
          const inm = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined;
          if (etagMatchesIfNoneMatch(inm, publicMediaStore.etag)) {
            res.status(304).end();
            return;
          }
          res.send(publicMediaStore.serializedFullIndex);
          return;
        }

        const payload = JSON.stringify(publicMediaStore.query({ kind, area, place, season }));
        const etag = `"${createHash('sha256').update(payload).digest('hex').slice(0, 24)}"`;
        res.setHeader('ETag', etag);
        const inm = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined;
        if (etagMatchesIfNoneMatch(inm, etag)) {
          res.status(304).end();
          return;
        }
        res.send(payload);
      } catch (e) {
        sendError(res, e, log);
      }
    });
  }
  if (publicPortalEnabled) {
    // 门户聚合接口：按世界时钟 c.now() 做 30 秒服务端缓存防刷（生产即 Date.now()，测试随假时钟推进），并覆盖默认 no-store 响应头
    const snapshots = new Map<Lang, { cachedAt: number; expiresAt: number; payload: string }>();
    api.get('/portal', (_req, res) => {
      try {
        const now = c.now();
        const lang = publicLang(res);
        let portalCache = snapshots.get(lang);
        if (!portalCache || now < portalCache.cachedAt || now >= portalCache.expiresAt) {
          const status = portalStatusView(c, { lang, mediaCounts: publicMediaStore?.getCounts() });
          const transitions = status.upcoming?.map(e => e.active ? e.ends_at_ms : e.starts_at_ms) ?? [];
          portalCache = {
            cachedAt: now,
            expiresAt: Math.min(now + PORTAL_CACHE_TTL_MS, ...transitions),
            payload: JSON.stringify(withLang(lang, status)),
          };
          snapshots.set(lang, portalCache);
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', `public, max-age=${Math.floor((portalCache.expiresAt - now) / 1000)}`);
        res.send(portalCache.payload);
      } catch (e) {
        sendError(res, e, log);
      }
    });
  }
  // 就绪探针（第 1 闸 P8）：/public 只读快照、不看城市状态，启动恢复失败时它照样 200。
  // 部署脚本以这里的 200 + running 为城市就绪的唯一判据。只回状态字，不带任何城市数据。
  api.get('/ready', (_req, res) => {
    const status = c.status;
    res.status(status === 'running' ? 200 : 503).json(withLang(publicLang(res), { status }));
  });
  api.get(
    '/config',
    publicRead((_req, lang) => {
      const scope = c.catalogScope();
      const areaList = visibleAreas(scope);
      const stationList = visibleStations(scope);
      const edgeList = visibleTransitEdges(scope);
      const activeLineIds = new Set(edgeList.map((e) => e.lineId).filter(Boolean));
      return {
        world: {
          id: c.worldId,
          name: cityName(lang, c.worldName),
          timezone: c.params.timezone === 'Asia/Tokyo' ? 'JST' : c.params.timezone,
          utc_offset: c.utcOffset(),
        },
        weather_source: isQingkongMode(c) ? 'qingkong' : 'legacy_open_meteo',
        catalog_version: CITY_CATALOG_VERSION,
        text_version: CITY_TEXT_VERSION,
        fare_rule_version: FARE_RULE_VERSION,
        dev_login: c.devLogin,
        entry_places: [...ENTRY_PLACES],
        entry_stations: ENTRY_PLACES.map((pid) => {
          const p = place(pid);
          const a = p ? area(p.area) : undefined;
          return {
            place_id: pid,
            name: word(lang, placeNames, pid, p?.name ?? pid),
            area: p?.area ?? '',
            area_name: word(lang, areaNames, a?.id, a?.name ?? ''),
            blurb: word(lang, placeBlurbs, pid, p?.blurb ?? ''),
          };
        }),
        areas: areaList.map((a) => ({
          id: a.id,
          name: word(lang, areaNames, a.id, a.name),
          blurb: word(lang, areaBlurbs, a.id, a.blurb),
          openness: effectiveAreaOpenness(a, scope),
          ...(a.masterplanWardId ? { ward_id: a.masterplanWardId } : {}),
          ...(a.hubStationId ? { hub_station_id: a.hubStationId } : {}),
          ...(a.stationCode ? { station_code: a.stationCode } : {}),
          ...(a.mapCenterKm ? { map_center_km: a.mapCenterKm } : {}),
        })),
        stations: stationList.map((s) => {
          const a = area(s.area);
          return {
            id: s.id,
            place_id: s.placeId,
            name: word(lang, stationNames, s.id, s.name),
            area: s.area,
            openness: effectiveStationOpenness(s, scope),
            ...(s.code ? { code: s.code } : {}),
            ...(s.isSubStation ? { is_sub_station: true, parent_station_id: s.parentStationId } : {}),
            ...(a?.mapCenterKm ? { map_center_km: a.mapCenterKm } : {}),
          };
        }),
        lines: TRANSIT_LINES.filter((l) => c.expansionCatalogedWardsEnabled || activeLineIds.has(l.id)).map((l) => ({
          id: l.id,
          code: l.code,
          name: word(lang, lineNames, l.id, l.name),
          mode: l.mode,
          color: l.color,
          is_loop: deriveLoopOperationalState(l.id, scope),
        })),
        flags: {
          cataloged_wards: c.expansionCatalogedWardsEnabled,
          multimodal_transit: c.transitMultimodalEnabled,
          ...(c.expansionWave3StageAEnabled ? { wave3_stage_a: true } : {}),
          ...(scope.includeWave3StageB ? { wave3_stage_b: true } : {}),
        },
        limits: { chat_max_chars: c.params.chatMaxChars, name_max_chars: 16, bio_max_chars: 80 },
        heartbeat_ms: Math.max(10_000, Math.min(60_000, Math.floor(c.params.presenceLeaseMs / 3))),
      };
    }),
  );
  api.get(
    '/route',
    publicRead((req, lang) => {
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
      if (!from || !to) throw cityBadRequest('需要提供 from 和 to 地点编号。', 'bad_route_params');
      return routePreview(c, from, to, undefined, lang);
    }),
  );

  // 邀请码自助兑换接口（开关关时不挂载，自然落到 api 404）
  if (invitesOpt) {
    const ipLimiter = new InviteIpLimiter({
      per10Min: invitesOpt.config.ipPer10Min,
      perDay: invitesOpt.config.ipPerDay,
      lockAfterFailures: invitesOpt.config.ipLockAfterFailures,
      lockMs: invitesOpt.config.ipLockMs,
      timezone: c.params.timezone,
    });
    const parseForm = express.urlencoded({ extended: false, limit: '8kb' });

    api.post('/invite/redeem', parseForm, (req, res) => {
      const ct = String(req.headers['content-type'] ?? '').toLowerCase();
      const isForm = ct.startsWith('application/x-www-form-urlencoded');
      const isJson = ct.startsWith('application/json');
      const rawBody =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      // 失败回显表单时只保留非敏感的 name/bio，绝不回显 code
      const preservedName = typeof rawBody.name === 'string' ? [...rawBody.name.trim()].slice(0, 20).join('') : '';
      const preservedBio = typeof rawBody.bio === 'string' ? [...rawBody.bio.trim()].slice(0, 80).join('') : '';

      const sendInviteFailure = (err: CityError): void => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (err.code === 'RATE_LIMITED' && typeof err.data?.retryAfterMs === 'number') {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(err.data.retryAfterMs / 1000))));
        }
        if (isForm) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Content-Security-Policy', JOIN_PAGE_CSP);
          // 允许用户在失败页修改名字后原地重提时携带同源 Referer
          res.setHeader('Referrer-Policy', 'same-origin');
          res.status(CITY_HTTP_STATUS[err.code]).send(
            renderJoinErrorPage(effectiveDocParams(c), joinOpts(), {
              message: err.message,
              ...(typeof err.data?.fix === 'string' ? { fix: err.data.fix } : {}),
              preservedName,
              preservedBio,
            }),
          );
          return;
        }
        res.status(CITY_HTTP_STATUS[err.code]).json(err.toJSON());
      };

      try {
        if (!isForm && !isJson) {
          throw cityBadRequest('请求头 Content-Type 需要是 application/x-www-form-urlencoded 或 application/json。', 'unsupported_content_type');
        }
        verifyInviteSameOrigin(req, isForm);
        if (!invitesOpt.auth.canIssue) {
          throw new CityError('FORBIDDEN', '服务器当前未开启密钥发放功能，请联系管理员。', 'invite_issuance_disabled');
        }

        const now = c.now();
        const ip = clientIp(req);
        const ipCheck = ipLimiter.checkAndRecordAttempt(ip, now);
        if (!ipCheck.ok) {
          const retryAfterMs = Math.max(1000, ipCheck.retryAtMs - now);
          throw new CityError('RATE_LIMITED', ipCheck.message, ipCheck.reason, {
            retryAfterMs,
            retry_at_ms: ipCheck.retryAtMs,
          });
        }

        const result = invitesOpt.store.redeem(rawBody.code, ({ batchId }) => {
          const reservedNames = [
            ...invitesOpt.config.reservedNames,
            ...c.house.flatMap((m) => [m.name, m.actorId]),
          ];
          const existingNames = occupiedResidentAndIdentityNames(c, invitesOpt.auth, { now });
          const nameCheck = validateInviteBotName(rawBody.name, { reservedNames, existingNames });
          if (!nameCheck.ok) {
            if (nameCheck.reason === 'name_taken') {
              throw new CityError('CONFLICT', nameCheck.message, 'name_taken', {
                fix: '邀请码尚未消耗，换一个未被占用的名字重试即可。',
              });
            }
            throw new CityError('BAD_REQUEST', nameCheck.message, nameCheck.reason, {
              fix: '邀请码尚未消耗，修改名字后重试即可。',
            });
          }
          const bioCheck = validateInviteBio(rawBody.bio);
          if (!bioCheck.ok) {
            throw new CityError('BAD_REQUEST', bioCheck.message, 'bad_bio', {
              fix: '邀请码尚未消耗，把简介缩短到 80 字以内或留空后重试即可。',
            });
          }

          let identityId = '';
          for (let i = 0; i < 16; i++) {
            const cand = `inv_${randomBytes(8).toString('hex')}`;
            if (!invitesOpt.auth.hasKeyFor(cand)) {
              identityId = cand;
              break;
            }
          }
          if (!identityId) {
            throw new CityError('INTERNAL', '暂时无法生成新的身份编号，请稍后重试。', 'id_generation_failed');
          }
          const inviteActor = { id: 'invite', name: 'invite', admin: true };
          const issued = invitesOpt.auth.issueKey(inviteActor, {
            id: identityId,
            name: nameCheck.name,
            owner: `invite:${batchId}`,
            scope: 'city',
            ...(bioCheck.bio ? { bio: bioCheck.bio } : {}),
          });
          return {
            identityId,
            identityName: nameCheck.name,
            data: { identityId, name: nameCheck.name, bio: bioCheck.bio, key: issued.key },
            rollback: () => {
              invitesOpt.auth.revokeKey(inviteActor, identityId);
            },
          };
        }, {
          // 每天（JST）新建外来身份上限与主人账号自助领 bot 共用同一计数
          extraDailyCount: (_today, atNow) => countAccountIssuedIdentitiesToday(c, atNow),
        });

        if (!result.ok) {
          if (result.codeFailure) {
            const failState = ipLimiter.recordFailure(ip, now);
            log(`[city:invite] 兑换失败（reason=${result.reason}${failState.locked ? '，已触发 IP 锁定' : ''}）`);
          } else {
            log(`[city:invite] 兑换被拒（reason=${result.reason}）`);
          }
          if (result.reason === 'invite_daily_limit') {
            const retryAtMs = result.retryAtMs ?? now + 3_600_000;
            throw new CityError('RATE_LIMITED', result.message, 'invite_daily_limit', {
              retryAfterMs: Math.max(1000, retryAtMs - now),
              retry_at_ms: retryAtMs,
            });
          }
          if (result.reason === 'invite_used') {
            throw new CityError('CONFLICT', result.message, 'invite_used');
          }
          if (result.reason === 'invite_revoked' || result.reason === 'invite_expired') {
            throw new CityError('REQUEST_EXPIRED', result.message, result.reason);
          }
          throw new CityError('BAD_REQUEST', result.message, 'invite_invalid');
        }

        ipLimiter.recordSuccess(ip, now);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');

        if (isForm) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Content-Security-Policy', JOIN_PAGE_CSP);
          res.status(200).send(renderJoinResultPage(effectiveDocParams(c), joinOpts(), result.data));
          return;
        }

        const jOpts = joinOpts();
        const dedicatedMcp = Boolean(jOpts.dedicatedMcp);
        const endpointPath = dedicatedMcp ? '/mcp/city' : '/mcp';
        const resolvedUrl = resolveMcpPublicUrl(jOpts);
        const exampleUrl = resolvedUrl ?? `https://<主机>${endpointPath}`;
        res.status(200).json({
          ok: true,
          identity: {
            id: result.data.identityId,
            name: result.data.name,
            scope: 'city' as const,
            ...(result.data.bio ? { bio: result.data.bio } : {}),
          },
          key: result.data.key,
          mcp_url: resolvedUrl,
          mcp_endpoint: endpointPath,
          snippets: clientSnippets(exampleUrl, result.data.key),
          ...(jOpts.ownerPageEnabled ? { owner_page: '/city/owner' } : {}),
          note: '请马上保存密钥，关掉就看不到了；这把密钥只在本次响应显示一次，仅限晴空都城市工具（scope=city）。',
        });
      } catch (e) {
        if (e instanceof CityError) {
          sendInviteFailure(e);
          return;
        }
        const safeMsg = (e instanceof Error ? e.message : 'unknown')
          .replace(/(?:QK-|bgk_)[A-Za-z0-9_-]+/gi, '[REDACTED]')
          .slice(0, 120);
        log(`[city:invite] 兑换处理异常：${safeMsg}`);
        sendInviteFailure(new CityError('INTERNAL', '服务器暂时无法完成兑换，请稍后再试。', 'invite_internal_error'));
      }
    });
  }

  api.post(
    '/auth/exchange',
    apiSync((req, res) => {
      if (!allowAuth(`ex:${clientIp(req)}`)) {
        throw new CityError('RATE_LIMITED', '登录尝试太频繁，请稍后再试。', 'auth', { retryAfterMs: 15_000 });
      }
      requireJsonAndSameOrigin(req);
      const b = jsonObj(req);
      const out = exchangeCityTicket(c, b.ticket);
      writeSessionCookie(req, res, out.sessionToken, Math.floor(c.params.sessionTtlMs / 1000));
      return {
        ok: true,
        csrf_token: out.csrfToken,
        expires_at_ms: out.expiresAtMs,
        principal: { display_name: out.principal.display_name, kind: out.principal.kind },
        resident: out.resident,
      };
    }),
  );

  api.post(
    '/auth/dev',
    apiSync((req, res) => {
      if (!allowAuth(`dev:${clientIp(req)}`)) {
        throw new CityError('RATE_LIMITED', '登录尝试太频繁，请稍后再试。', 'auth', { retryAfterMs: 15_000 });
      }
      requireJsonAndSameOrigin(req);
      const b = jsonObj(req);
      const out = devLoginCitySession(c, b.name);
      writeSessionCookie(req, res, out.sessionToken, Math.floor(c.params.sessionTtlMs / 1000));
      return {
        ok: true,
        csrf_token: out.csrfToken,
        expires_at_ms: out.expiresAtMs,
        principal: { display_name: out.principal.display_name, kind: out.principal.kind },
        resident: out.resident,
      };
    }),
  );

  api.get(
    '/session',
    apiSync((req) => {
      const sess = citySessionAuth(c, readCookie(req, SESSION_COOKIE));
      if (!sess) return { logged_in: false };
      return {
        logged_in: true,
        csrf_token: sess.csrfToken,
        expires_at_ms: sess.expiresAtMs,
        principal: { display_name: sess.principal.display_name, kind: sess.principal.kind },
        resident: sess.resident ? { id: sess.resident.resident_id, name: sess.resident.name, in_city: sess.resident.in_city === 1 } : null,
      };
    }),
  );

  api.post(
    '/auth/logout',
    apiSync((req, res) => {
      requireJsonAndSameOrigin(req);
      const { rawToken } = requireSession(c, req, { csrf: true });
      revokeCitySession(c, rawToken);
      clearSessionCookie(req, res);
      return { ok: true };
    }),
  );

  api.post(
    '/enter',
    apiSync((req) => {
      requireJsonAndSameOrigin(req);
      const { session } = requireSession(c, req, { csrf: true });
      const b = jsonObj(req);
      const clientId = normalizeClientId('web', b.client_id ?? req.headers['x-city-client']);
      const out = enterCity(c, session.principal, {
        name: b.name,
        bio: b.bio,
        entry: b.entry,
        clientId,
        claim: Boolean(b.claim),
      });
      return {
        ok: true,
        ...(out.say ? { say: out.say } : {}),
        created: out.created,
        resident_id: out.resident.resident_id,
        ...(out.granted_yen ? { granted_yen: out.granted_yen } : {}),
        control: out.control,
        view: selfView(c, out.resident, { clientId }),
      };
    }),
  );

  api.get(
    '/me',
    apiSync((req) => {
      const { session } = requireSession(c, req);
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      const rawClient = req.query.client_id ?? req.headers['x-city-client'];
      const clientId = rawClient !== undefined ? normalizeClientId('web', rawClient) : undefined;
      const itemOffset = parseOffset(req.query.item_offset);
      const lockerOffset = parseOffset(req.query.locker_offset);
      touchPresence(c, session.resident.resident_id);
      return selfView(c, c.mustResident(session.resident.resident_id), {
        ...(clientId ? { clientId } : {}),
        ...(itemOffset !== undefined ? { itemOffset } : {}),
        ...(lockerOffset !== undefined ? { lockerOffset } : {}),
      });
    }),
  );

  api.post(
    '/act',
    apiSync((req) => {
      requireJsonAndSameOrigin(req);
      const { session } = requireSession(c, req, { csrf: true });
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      const b = jsonObj(req);
      const clientId = normalizeClientId('web', b.client_id ?? req.headers['x-city-client']);
      const itemOffset = parseOffset(b.item_offset);
      const lockerOffset = parseOffset(b.locker_offset);
      const out = cityCommand(c, session.resident.resident_id, b.request_id, b.action, { clientId });
      return {
        ...out,
        view: selfView(c, c.mustResident(session.resident.resident_id), {
          clientId,
          ...(itemOffset !== undefined ? { itemOffset } : {}),
          ...(lockerOffset !== undefined ? { lockerOffset } : {}),
        }),
      };
    }),
  );

  api.get(
    '/items/:id',
    apiSync((req) => {
      const { session } = requireSession(c, req);
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      return inspectSingleItem(c, c.mustResident(session.resident.resident_id), String(req.params.id ?? ''));
    }),
  );

  api.post(
    '/heartbeat',
    apiSync((req) => {
      requireJsonAndSameOrigin(req);
      const { session } = requireSession(c, req, { csrf: true });
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      const b = jsonObj(req);
      const rawClient = b.client_id ?? req.headers['x-city-client'];
      const clientId = rawClient !== undefined ? normalizeClientId('web', rawClient) : undefined;
      return cityHeartbeat(c, session.resident.resident_id, clientId);
    }),
  );

  api.post(
    ['/claim', '/claim-control'],
    apiSync((req) => {
      requireJsonAndSameOrigin(req);
      const { session } = requireSession(c, req, { csrf: true });
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      const b = jsonObj(req);
      const clientId = normalizeClientId('web', b.client_id ?? req.headers['x-city-client']);
      const itemOffset = parseOffset(b.item_offset);
      const lockerOffset = parseOffset(b.locker_offset);
      const out = claimCityControl(c, session.resident.resident_id, clientId);
      return {
        ...out,
        view: selfView(c, c.mustResident(session.resident.resident_id), {
          clientId,
          ...(itemOffset !== undefined ? { itemOffset } : {}),
          ...(lockerOffset !== undefined ? { lockerOffset } : {}),
        }),
      };
    }),
  );

  api.post(
    '/leave',
    apiSync((req) => {
      requireJsonAndSameOrigin(req);
      const { session } = requireSession(c, req, { csrf: true });
      if (session.resident) leaveCity(c, session.resident.resident_id);
      return { ok: true };
    }),
  );

  api.get(
    '/history',
    apiSync((req) => {
      const { session } = requireSession(c, req);
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      let before: number | null = null;
      if (req.query.before !== undefined && req.query.before !== '') {
        const n = Number(req.query.before);
        if (!Number.isSafeInteger(n) || n <= 0) throw cityBadRequest('before 要是正整数。', 'bad_before');
        before = n;
      }
      const limit = Math.max(1, Math.min(50, Number(req.query.limit ?? 30) || 30));
      return chatHistory(c, session.resident.resident_id, before, limit);
    }),
  );

  api.get(
    '/stamps',
    apiSync((req) => {
      const { session } = requireSession(c, req);
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      return stampBookView(c, session.resident.resident_id);
    }),
  );

  api.get('/stream', (req, res) => {
    try {
      const { rawToken, session } = requireSession(c, req);
      if (!session.resident) throw new CityError('UNAUTHENTICATED', '还没有进入晴空都，请先起名入城。', 'no_resident');
      const residentId = session.resident.resident_id;
      const ip = clientIp(req);
      const resCount = streamCountByResident.get(residentId) ?? 0;
      const ipCount = streamCountByIp.get(ip) ?? 0;
      if (resCount >= 6 || ipCount >= 20) {
        throw new CityError('RATE_LIMITED', '实时连接数已达上限，请关闭多余窗口。', 'too_many_streams', { retryAfterMs: 5000 });
      }
      if (req.query.client_id !== undefined) normalizeClientId('web', req.query.client_id);

      streamCountByResident.set(residentId, resCount + 1);
      streamCountByIp.set(ip, ipCount + 1);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      let closed = false;
      let privCursor =
        typeof req.query.cursor === 'string' && req.query.cursor
          ? req.query.cursor
          : req.header('last-event-id') || c.cursorOf(residentId);
      let pubCursor = typeof req.query.pcursor === 'string' && req.query.pcursor ? req.query.pcursor : c.publicCursor();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(pingTimer);
        offRes();
        offPub();
        offRevoke();
        openStreams.delete(forceClose);
        const nextRes = (streamCountByResident.get(residentId) ?? 1) - 1;
        if (nextRes <= 0) streamCountByResident.delete(residentId);
        else streamCountByResident.set(residentId, nextRes);
        const nextIp = (streamCountByIp.get(ip) ?? 1) - 1;
        if (nextIp <= 0) streamCountByIp.delete(ip);
        else streamCountByIp.set(ip, nextIp);
      };

      const forceClose = () => {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.end();
      };

      const writeSse = (event: string, data: unknown, id?: string): boolean => {
        if (closed || res.writableEnded || res.destroyed) return false;
        if (res.writableLength > 256 * 1024) {
          cleanup();
          res.destroy();
          return false;
        }
        if (id) res.write(`id: ${id}\n`);
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        return true;
      };

      const onRevoked = () => {
        writeSse('revoked', { reason: 'session_revoked' });
        forceClose();
      };

      const flush = () => {
        if (closed) return;
        if (!citySessionAuth(c, rawToken)) {
          onRevoked();
          return;
        }
        try {
          for (;;) {
            const priv = c.readResidentEvents(residentId, privCursor, 50);
            if (priv.resync) {
              privCursor = priv.cursor;
              if (!writeSse('resync', { stream: 'private', cursor: priv.cursor })) return;
              break;
            }
            for (const ev of priv.events) {
              if (!writeSse('private', { id: ev.id, type: ev.type, at_ms: ev.at, ...ev.data }, ev.id)) return;
            }
            privCursor = priv.cursor;
            if (!priv.more) break;
          }
          for (;;) {
            const pub = c.readPublicEvents(pubCursor, 50);
            if (pub.resync) {
              pubCursor = pub.cursor;
              if (!writeSse('resync', { stream: 'public', cursor: pub.cursor })) return;
              break;
            }
            for (const ev of pub.events) {
              if (!writeSse('public', { id: ev.id, type: ev.type, at_ms: ev.at, ...ev.data })) return;
            }
            pubCursor = pub.cursor;
            if (!pub.more) break;
          }
        } catch {
          forceClose();
        }
      };

      const offRes = c.onResidentBump(residentId, flush);
      const offPub = c.onPublicBump(flush);
      const offRevoke = c.onSessionRevoked(session.tokenHash, onRevoked);
      const pingTimer = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        if (!citySessionAuth(c, rawToken)) {
          onRevoked();
          return;
        }
        res.write(': ping\n\n');
      }, 25_000);
      pingTimer.unref();
      openStreams.add(forceClose);
      res.on('close', cleanup);

      res.write(': connected\n\n');
      flush();
    } catch (e) {
      sendError(res, e, log);
    }
  });

  // ───────────────────────── 外来 bot 主人页接口（/city/api/owner/*，独立会话与只读令牌） ─────────────────────────
  const ownerApi = express.Router();
  ownerApi.use((req, res, next) => {
    if (!c.ownerPageEffective) {
      res.status(404).json({ error: 'NOT_FOUND', message: '没有这个接口。' });
      return;
    }
    if (
      req.query.key !== undefined ||
      (c.ownerAccountsEffective &&
        (req.query.password !== undefined ||
          req.query.new_password !== undefined ||
          req.query.confirm_password !== undefined ||
          req.query.old_password !== undefined ||
          req.query.email !== undefined ||
          req.query.token !== undefined ||
          req.query.code !== undefined ||
          req.query.referral_code !== undefined))
    ) {
      res.status(400).json({
        error: 'BAD_REQUEST',
        reason: 'key_in_url_forbidden',
        message: c.ownerAccountsEffective
          ? '不要把密钥、密码、邮箱或验证码写进网址，请通过请求体提交。'
          : '不要把密钥写进网址，请通过请求体提交。',
      });
      return;
    }
    next();
  });

  const requireOwnerSession = (req: Request): OwnerAuthContext => {
    if (req.headers.authorization !== undefined) {
      throw new CityError('FORBIDDEN', '只读令牌只能用于 GET /city/api/owner/now 和 GET /city/api/owner/notify。', 'session_required');
    }
    const rawCookie = readCookie(req, OWNER_SESSION_COOKIE);
    const sess = authenticateOwnerSession(c, opts.ownerAuth, rawCookie);
    if (!sess) {
      throw new CityError('UNAUTHENTICATED', '主人页会话不存在、已过期或对应密钥已失效，请重新登录。', 'owner_session_expired');
    }
    return sess;
  };

  const requireOwnerReadAuth = (req: Request): OwnerAuthContext => {
    const authHeader = req.headers.authorization;
    if (authHeader !== undefined) {
      const m = /^Bearer\s+(.+)$/i.exec(String(authHeader));
      if (!m) {
        throw new CityError('UNAUTHENTICATED', '需要有效的 Authorization: Bearer <owner_token> 请求头。', 'invalid_owner_token');
      }
      const tokAuth = authenticateOwnerToken(c, opts.ownerAuth, m[1]!.trim());
      if (!tokAuth) {
        throw new CityError('UNAUTHENTICATED', '只读令牌无效、已作废或对应密钥已失效。', 'invalid_owner_token');
      }
      return tokAuth;
    }
    const rawCookie = readCookie(req, OWNER_SESSION_COOKIE);
    const sess = authenticateOwnerSession(c, opts.ownerAuth, rawCookie);
    if (!sess) {
      throw new CityError('UNAUTHENTICATED', '主人页会话不存在、已过期或对应密钥已失效，请重新登录。', 'owner_session_expired');
    }
    return sess;
  };

  ownerApi.post(
    '/login',
    apiSync((req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const ip = clientIp(req);
      ownerLoginGuard.checkAndConsume(ip);
      const b = jsonObj(req);
      try {
        const out = loginOwnerWithKey(c, opts.ownerAuth, b.key);
        ownerLoginGuard.recordSuccess(ip);
        if (c.ownerAccountsEffective && readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE)) {
          res.setHeader('Set-Cookie', [
            `${OWNER_SESSION_COOKIE}=${encodeURIComponent(out.sessionToken)}; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(c.params.ownerSessionTtlMs / 1000))}`,
            `${OWNER_ACCOUNT_SESSION_COOKIE}=; Path=/city; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
          ]);
        } else {
          writeOwnerSessionCookie(res, out.sessionToken, Math.floor(c.params.ownerSessionTtlMs / 1000));
        }
        return {
          ok: true,
          expires_at_ms: out.expiresAtMs,
          identity: out.identity,
          resident: out.resident,
        };
      } catch (e) {
        if (e instanceof CityError && (e.code === 'UNAUTHENTICATED' || e.code === 'FORBIDDEN' || e.code === 'BAD_REQUEST')) {
          ownerLoginGuard.recordFailure(ip);
        }
        throw e;
      }
    }),
  );

  ownerApi.post(
    '/logout',
    apiSync((req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      if (req.headers.authorization !== undefined) {
        throw new CityError('FORBIDDEN', '只读令牌不能调用登出接口。', 'session_required');
      }
      const rawCookie = readCookie(req, OWNER_SESSION_COOKIE);
      logoutOwnerSession(c, rawCookie);
      if (c.ownerAccountsEffective) {
        const rawAcctCookie = readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE);
        if (rawAcctCookie) logoutOwnerAccountSession(c, rawAcctCookie);
        clearOwnerAccountSessionCookie(res, true);
      } else {
        clearOwnerSessionCookie(res);
      }
      return { ok: true };
    }),
  );

  ownerApi.get(
    '/session',
    apiSync((req) => {
      if (req.headers.authorization !== undefined) {
        throw new CityError('FORBIDDEN', '只读令牌只能用于 GET /city/api/owner/now 和 GET /city/api/owner/notify。', 'session_required');
      }
      if (c.ownerAccountsEffective) {
        const acctSess = authenticateOwnerAccountSession(c, readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE));
        if (acctSess) {
          const botCount = c.db.scalar(
            'SELECT COUNT(*) FROM owner_account_bots WHERE account_id = ?',
            acctSess.accountId,
          );
          return {
            logged_in: true,
            auth_mode: 'account',
            accounts_enabled: true,
            expires_at_ms: acctSess.expiresAtMs,
            account: {
              account_id: acctSess.accountId,
              username: acctSess.username,
              email: acctSess.email,
              email_verified: !!acctSess.email,
              must_change_password: acctSess.mustChangePassword,
              bot_count: botCount,
              max_bots: c.ownerAccountsConfig.maxBotsPerAccount,
            },
          };
        }
        const keySess = authenticateOwnerSession(c, opts.ownerAuth, readCookie(req, OWNER_SESSION_COOKIE));
        if (keySess) {
          return {
            logged_in: true,
            auth_mode: 'key',
            accounts_enabled: true,
            expires_at_ms: keySess.expiresAtMs,
            identity: keySess.identity,
            resident: keySess.resident
              ? { id: keySess.resident.resident_id, name: keySess.resident.name, in_city: keySess.resident.in_city === 1 }
              : null,
          };
        }
        return { logged_in: false, accounts_enabled: true };
      }
      const sess = authenticateOwnerSession(c, opts.ownerAuth, readCookie(req, OWNER_SESSION_COOKIE));
      if (!sess) return { logged_in: false };
      return {
        logged_in: true,
        expires_at_ms: sess.expiresAtMs,
        identity: sess.identity,
        resident: sess.resident
          ? { id: sess.resident.resident_id, name: sess.resident.name, in_city: sess.resident.in_city === 1 }
          : null,
      };
    }),
  );

  ownerApi.get(
    '/view',
    apiSync((req) => {
      const sess = requireOwnerSession(req);
      return ownerFullView(c, sess);
    }),
  );

  ownerApi.get(
    '/now',
    apiSync((req) => {
      const authCtx = requireOwnerReadAuth(req);
      return ownerNowView(c, authCtx);
    }),
  );

  ownerApi.get(
    '/notify',
    apiSync((req) => {
      const authCtx = requireOwnerReadAuth(req);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const limit = parseOwnerNotifyLimit(req.query.limit);
      return ownerNotifyView(c, authCtx, cursor, limit);
    }),
  );

  // LC-O1 外部主人只读状态卡（受 city.ownerPage.statusCard 开关门控；account_session 与 token/session 均可读本人名下 bot；越权与不存在 id 同一 403）
  ownerApi.get(
    '/residents/:id/status-card',
    apiSync((req, res) => {
      if (!c.ownerPageStatusCardEffective) {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      // 状态卡所有响应（含 401/403/200）一律 private, no-store
      res.setHeader('Cache-Control', 'private, no-store');

      const requestedId = String(req.params.id ?? '').trim();

      // 1) Bearer 只读令牌（kind: 'token'）
      if (req.headers.authorization !== undefined) {
        const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization));
        if (!m) {
          throw new CityError('UNAUTHENTICATED', '需要有效的 Authorization: Bearer <owner_token> 请求头。', 'invalid_owner_token');
        }
        const tokAuth = authenticateOwnerToken(c, opts.ownerAuth, m[1]!.trim());
        if (!tokAuth) {
          throw new CityError('UNAUTHENTICATED', '只读令牌无效、已作废或对应密钥已失效。', 'invalid_owner_token');
        }
        if (!requestedId || !tokAuth.resident || tokAuth.resident.resident_id !== requestedId) {
          throw forbiddenOwnerStatusCardError();
        }
        const target = c.resident(requestedId);
        if (!target || target.origin !== 'external') {
          throw forbiddenOwnerStatusCardError();
        }
        return ownerStatusCardView(c, target);
      }

      // 2) 主人账号会话（kind: 'account_session'）
      if (c.ownerAccountsEffective) {
        const acctSess = authenticateOwnerAccountSession(c, readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE));
        if (acctSess) {
          if (acctSess.mustChangePassword || !requestedId) {
            throw forbiddenOwnerStatusCardError();
          }
          const owned = c.db.get<{ identity_id: string; resident_id: string }>(
            `SELECT b.identity_id, r.resident_id
             FROM owner_account_bots b
             JOIN principals p ON p.provider = 'qq' AND p.subject = b.identity_id
             JOIN residents r ON r.principal_id = p.principal_id
             WHERE b.account_id = ? AND r.resident_id = ? AND p.kind = 'agent' AND r.origin = 'external'`,
            acctSess.accountId,
            requestedId,
          );
          if (!owned || isHouseIdentity(c, String(owned.identity_id))) {
            throw forbiddenOwnerStatusCardError();
          }
          const target: CityResident | undefined = c.resident(String(owned.resident_id));
          if (!target || target.origin !== 'external') {
            throw forbiddenOwnerStatusCardError();
          }
          return ownerStatusCardView(c, target);
        }
      }

      // 3) 密钥直登会话 Cookie（kind: 'session'）
      const keySess = authenticateOwnerSession(c, opts.ownerAuth, readCookie(req, OWNER_SESSION_COOKIE));
      if (!keySess) {
        throw new CityError('UNAUTHENTICATED', '主人页会话不存在、已过期或对应密钥已失效，请重新登录。', 'owner_session_expired');
      }
      if (!requestedId || !keySess.resident || keySess.resident.resident_id !== requestedId) {
        throw forbiddenOwnerStatusCardError();
      }
      const target = c.resident(requestedId);
      if (!target || target.origin !== 'external') {
        throw forbiddenOwnerStatusCardError();
      }
      return ownerStatusCardView(c, target);
    }),
  );

  ownerApi.get(
    '/token',
    apiSync((req) => {
      const sess = requireOwnerSession(req);
      return getOwnerTokenMeta(c, sess.identity.id);
    }),
  );

  ownerApi.post(
    '/token',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return createOrRotateOwnerToken(c, sess);
    }),
  );

  ownerApi.delete(
    '/token',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: false });
      const sess = requireOwnerSession(req);
      return revokeOwnerToken(c, sess);
    }),
  );

  ownerApi.post(
    '/token/revoke',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return revokeOwnerToken(c, sess);
    }),
  );

  // V2.4b 主人管理接口（暂停/恢复、改名、注销 7 天冷静期；受 city.ownerPage.manage 开关与 schema v32 门控，严格要求主人会话与同源 JSON，拒绝只读令牌）
  ownerApi.post(
    '/manage/pause',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return pauseResidentByOwner(c, sess);
    }),
  );

  ownerApi.post(
    '/manage/resume',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return resumeResidentByOwner(c, sess);
    }),
  );

  ownerApi.post(
    '/manage/rename',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      const b = jsonObj(req);
      return renameResidentByOwner(c, sess, b.name, {
        verifier: ownerAccountAuth ?? opts.ownerAuth,
        ...(ownerAccountInviteReservedNames ? { inviteReservedNames: ownerAccountInviteReservedNames } : {}),
      });
    }),
  );

  ownerApi.post(
    '/manage/delete',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return requestDeletionByOwner(c, sess);
    }),
  );

  ownerApi.post(
    '/manage/delete/cancel',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      return cancelDeletionByOwner(c, sess);
    }),
  );

  // 主人页举报入口（受 city.law.enabled 与 city.ownerPage.enabled 双控，严格要求主人会话与同源，拒绝只读令牌）
  ownerApi.post(
    '/cases',
    apiSync((req) => {
      if (!c.lawEffective) {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerSession(req);
      if (!sess.resident) {
        throw new CityError('PRECONDITION_FAILED', '你的 bot 尚未入城，暂无可举报的城内记录。', 'no_resident');
      }
      const b = jsonObj(req);
      return createOwnerLawCase(c, sess.identity.id, sess.resident, {
        target_kind: b.target_kind,
        target_id: b.target_id,
        reason_code: b.reason_code,
        reason_text: b.reason_text,
        entry_index: b.entry_index,
      });
    }),
  );

  // ───────────────────────── 主人账号接口（/city/api/owner/account/*，受 city.ownerAccounts.enabled 开关门控） ─────────────────────────
  const ownerAccountApi = express.Router();
  ownerAccountApi.use((_req, res, next) => {
    if (!c.ownerAccountsEffective) {
      res.status(404).json({ error: 'NOT_FOUND', message: '没有这个接口。' });
      return;
    }
    next();
  });

  const requireOwnerAccountSession = (req: Request): OwnerAccountSessionContext => {
    if (req.headers.authorization !== undefined) {
      throw new CityError('FORBIDDEN', '只读令牌只能用于 GET /city/api/owner/now 和 GET /city/api/owner/notify。', 'session_required');
    }
    const rawCookie = readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE);
    const sess = authenticateOwnerAccountSession(c, rawCookie);
    if (!sess) {
      throw new CityError('UNAUTHENTICATED', '主人账号会话不存在、已过期或账号已被禁用，请重新登录。', 'owner_session_expired');
    }
    return sess;
  };

  const homePath = '/bots/:identityId/home';
  const streamHome = homeStreams(c, openStreams);
  const homeAccess = (req: Request): HomeAccess => {
    const sess = requireOwnerAccountSession(req);
    const { authCtx, boundAtMs } = buildAccountBotAuthContext(
      c, ownerAccountAuth ?? opts.ownerAuth, sess, String(req.params.identityId ?? ''), { requireActiveKey: true },
    );
    return { accountId: sess.accountId, boundAtMs, resident: authCtx.resident, expiresAtMs: sess.expiresAtMs };
  };
  ownerAccountApi.get('/bots/:identityId/xmas-post', apiSync((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!c.params.xmasPostEnabled) return res.status(404).json({ error: 'NOT_FOUND' });
    return ownerPost(c, homeAccess(req), language(req.query.lang));
  }));
  const dinnerPath = '/bots/:identityId/xmas-date';
  const allowDinner = rateLimiter(12);
  ownerAccountApi.use(dinnerPath, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!dinnerEnabled(c)) return void res.sendStatus(404);
    next();
  });
  ownerAccountApi.get(dinnerPath, apiSync(req => ownerDinner(c, homeAccess(req), { op: 'status', lang: req.query.lang })));
  ownerAccountApi.get(dinnerPath + '/episode', apiSync(req => ownerDinner(c, homeAccess(req),
    { op: 'replay', lang: req.query.lang, page: Number(req.query.page ?? 1) })));
  ownerAccountApi.get(dinnerPath + '/voice/:line', apiSync((req, res) => {
    const voice = ownerVoice(c, homeAccess(req), Number(req.params.line));
    if (!voice) return void res.sendStatus(404);
    // sendFile answers range requests, which Safari needs before it plays any audio.
    res.sendFile(voice.name, { root: voice.root, dotfiles: 'allow', cacheControl: false,
      headers: { 'Content-Type': voice.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } });
  }));
  ownerAccountApi.post(dinnerPath, apiSync(req => {
    requireOwnerSameOrigin(req);
    const input = jsonObj(req);
    c.assertRunning();
    return c.commit(() => {
      const access = homeAccess(req);
      if (!allowDinner(access.accountId)) throw new CityError('RATE_LIMITED', '请稍后再试。', 'xmas_date_limit', { retryAfterMs: 60000 });
      return ownerDinner(c, access, input, true);
    });
  }));
  ownerAccountApi.use(homePath, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!c.ownerHome.view || !c.housingEffective) {
      res.status(404).json({ error: 'NOT_FOUND', message: '没有这个接口。' });
      return;
    }
    next();
  });
  ownerAccountApi.get(homePath, apiSync((req) => homeSnapshot(c, homeAccess(req))));
  ownerAccountApi.get(homePath + '/appearance', apiSync(req => ownerAppearance(c, homeAccess(req))));
  // A dedicated JSON type leaves the SDK's generic JSON parser and all other limits untouched.
  const artworkType = 'application/vnd.seikuu.appearance+json';
  const allowAppearance = rateLimiter(6);
  ownerAccountApi.post(homePath + '/appearance', (req, res, next) => {
    try {
      if (!c.ownerHome.appearance) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: false });
      if (!req.is(artworkType)) throw cityBadRequest('形象请求的格式不正确。', 'json_required');
      if (!allowAppearance(homeAccess(req).accountId)) {
        throw new CityError('RATE_LIMITED', '形象保存过于频繁，请稍后再试。', 'home_limit', { retryAfterMs: 60_000 });
      }
      next();
    } catch (e) {
      sendError(res, e, log);
    }
  }, express.json({ type: artworkType, limit: '720kb', inflate: false }), apiSync(req => {
    const input = jsonObj(req);
    c.assertRunning();
    return c.commit(() => ownerSaveAppearance(c, homeAccess(req), input));
  }));
  const homePeers = (req: Request) => {
    const session = requireOwnerAccountSession(req);
    const peers = new Map<string, HomeAccess>();
    for (const { identity_id } of c.db.all<{ identity_id: string }>(
      'SELECT identity_id FROM owner_account_bots WHERE account_id=? ORDER BY bound_at, identity_id', session.accountId,
    )) {
      const peer = buildAccountBotAuthContext(c, ownerAccountAuth ?? opts.ownerAuth, session, identity_id);
      const r = peer.authCtx.resident;
      if (!peer.keyActive || !r || r.lifecycle_status === 'deleted' || r.origin !== 'external') continue;
      peers.set(identity_id, {
        accountId: session.accountId, boundAtMs: peer.boundAtMs, resident: r, expiresAtMs: session.expiresAtMs,
      });
    }
    return peers;
  };
  ownerAccountApi.get(homePath + '/rooms', apiSync(req => ({
    ...homeRooms(c, homeAccess(req), homePeers(req)), server_time_ms: c.now(),
  })));
  const allowHousehold = rateLimiter(6);
  ownerAccountApi.post(homePath + '/household', apiSync(req => {
    if (!c.ownerHome.layout) throw new CityError('NOT_FOUND', '没有这个接口。');
    requireOwnerSameOrigin(req, { requireJson: true });
    const input = jsonObj(req);
    c.assertRunning();
    return c.commit(() => {
      const access = homeAccess(req);
      if (!allowHousehold(access.accountId)) {
        throw new CityError('RATE_LIMITED', '合居设置更改过于频繁，请稍后再试。', 'home_limit', { retryAfterMs: 60_000 });
      }
      return homeRooms(c, access, homePeers(req), input);
    });
  }));
  ownerAccountApi.get(homePath + '/closet', apiSync((req) => {
    if (!c.ownerHome.outfit || !c.wardrobeEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
    return ownerCloset(c, homeAccess(req));
  }));
  ownerAccountApi.get(homePath + '/mail', apiSync((req) => {
    if (!c.ownerHome.mail) throw new CityError('NOT_FOUND', '没有这个接口。');
    return ownerMailbox(c, homeAccess(req), req.query.cursor);
  }));
  for (const [feature, apply, limit] of [
    ['layout', saveHomeLayout, 12],
    ['outfit', ownerOutfit, 6],
    ['mail', ownerPostMail, 6],
  ] as const) {
    const allowWrite = rateLimiter(limit);
    ownerAccountApi.post(homePath + '/' + feature, apiSync((req) => {
      if (!c.ownerHome[feature] || (feature === 'outfit' && !c.wardrobeEffective)) {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      requireOwnerSameOrigin(req, { requireJson: true });
      const input = jsonObj(req);
      c.assertRunning();
      return c.commit(() => {
        const access = homeAccess(req);
        if (!allowWrite(access.accountId)) {
          throw new CityError('RATE_LIMITED', '提交过于频繁，请稍后再试。', 'home_limit', { retryAfterMs: 60_000 });
        }
        return apply(c, access, input);
      });
    }));
  }
  ownerAccountApi.get(homePath + '/events', apiSync((req, res) => {
    if (!c.ownerHome.watch) throw new CityError('NOT_FOUND', '没有这个接口。');
    requireOwnerSameOrigin(req, { requireJson: false });
    streamHome(res, () => homeAccess(req), req.query.rooms === '1' ? () => homePeers(req) : undefined);
  }));

  const buildAccountBotSnippets = (key: string) => {
    const dedicatedMcp = opts.dedicatedMcp === true;
    const endpointPath = dedicatedMcp ? '/mcp/city' : '/mcp';
    const resolvedUrl = resolveMcpPublicUrl({
      mcpPublicUrl: opts.mcpPublicUrl ?? null,
      publicUrl: c.publicUrl,
      dedicatedMcp,
    });
    const exampleUrl = resolvedUrl ?? `https://<主机>${endpointPath}`;
    return {
      mcp_url: resolvedUrl,
      mcp_endpoint: endpointPath,
      snippets: clientSnippets(exampleUrl, key),
    };
  };

  const requireMail = () => {
    if (!mail) throw new CityError('RECOVERING', '注册暂时不可用，邮箱服务尚未配置。', 'mail_unavailable');
    return mail;
  };
  const registrationReply = { ok: true, message: '请查看邮箱中的注册邮件，验证码 15 分钟内有效。' };
  ownerAccountApi.post(
    '/register',
    apiAsync(async (req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const send = requireMail();
      const ip = clientIp(req);
      ownerAccountRegisterGuard.checkAndConsume(ip);
      const b = jsonObj(req);
      const message = await startOwnerRegistration(c, {
        email: b.email,
        username: b.username,
        password: b.password,
        confirmPassword: b.confirm_password,
        clientIp: ip,
        extraReservedNames: ownerAccountInviteReservedNames,
      });
      dispatchMail(send, message, log);
      return registrationReply;
    }),
  );

  ownerAccountApi.post('/register/resend', apiSync((req) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    const send = requireMail();
    ownerAccountRegisterGuard.checkAndConsume(clientIp(req));
    dispatchMail(send, resendOwnerRegistration(c, jsonObj(req).email), log);
    return registrationReply;
  }));

  ownerAccountApi.post('/register/verify', apiSync((req, res) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    requireMail();
    const b = jsonObj(req);
    const out = verifyOwnerRegistration(c, b.email, b.code);
    writeOwnerAccountSessionCookie(
      res, out.sessionToken, Math.floor(c.ownerAccountsConfig.sessionTtlMs / 1000), Boolean(readCookie(req, OWNER_SESSION_COOKIE)),
    );
    res.status(201).json({ ok: true, expires_at_ms: out.expiresAtMs, account: out.account });
  }));

  // 未知地址、暂时不可用、超额和正常投递返回相同文案，避免找回密码接口泄露账号。
  const resetReply = { ok: true, message: '若邮箱已验证且未超出发送限额，请查收重置密码验证码。请间隔一分钟再试，每日额度用完后请明天再试。' };
  ownerAccountApi.post('/reset', apiSync((req) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    const email = normalizeEmail(jsonObj(req).email);
    try {
      resetGuard.checkAndConsume(clientIp(req), email ?? '');
      if (mail && email) {
        const message = requestOwnerReset(c, email);
        if (message) dispatchMail(mail, message, log);
      }
    } catch (e) {
      if (!(e instanceof CityError && e.code === 'RATE_LIMITED')) throw e;
    }
    return resetReply;
  }));

  ownerAccountApi.post('/reset/verify', apiAsync(async (req) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    const b = jsonObj(req);
    resetVerifyGuard.checkAndConsume(clientIp(req), normalizeEmail(b.email) ?? '');
    await resetOwnerPassword(c, b.email, b.code, b.new_password);
    return { ok: true, message: '密码已重置，请重新登录。' };
  }));

  ownerAccountApi.post('/email', apiSync((req) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    const session = requireOwnerAccountSession(req);
    const send = requireMail();
    emailGuard.checkAndConsume(clientIp(req), session.accountId);
    dispatchMail(send, requestOwnerEmail(c, session, jsonObj(req).email), log);
    return { ok: true, message: '请查收邮箱验证码，15 分钟内有效。' };
  }));

  ownerAccountApi.post('/email/verify', apiSync((req) => {
    requireOwnerSameOrigin(req, { requireJson: true });
    const session = requireOwnerAccountSession(req);
    const send = requireMail();
    const b = jsonObj(req);
    const notice = verifyOwnerEmail(c, session, b.email, b.code);
    if (notice) dispatchMail(send, notice, log);
    return { ok: true, email_verified: true };
  }));

  ownerAccountApi.post(
    '/login',
    apiAsync(async (req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const ip = clientIp(req);
      const b = jsonObj(req);
      const rawUser = typeof b.username === 'string' ? b.username.trim() : '';
      const userNorm = ownerLoginKey(c, rawUser);
      ownerAccountLoginGuard.checkAndConsume(ip, userNorm);
      try {
        const out = await loginOwnerAccount(c, b.username, b.password);
        ownerAccountLoginGuard.recordSuccess(ip, userNorm);
        writeOwnerAccountSessionCookie(
          res,
          out.sessionToken,
          Math.floor(c.ownerAccountsConfig.sessionTtlMs / 1000),
          Boolean(readCookie(req, OWNER_SESSION_COOKIE)),
        );
        log(`[city:owner-account] login ok account=${out.account.account_id}`);
        return {
          ok: true,
          expires_at_ms: out.expiresAtMs,
          account: out.account,
        };
      } catch (e) {
        if (e instanceof CityError && (e.code === 'UNAUTHENTICATED' || e.code === 'BAD_REQUEST')) {
          const lockState = ownerAccountLoginGuard.recordFailure(ip, userNorm);
          log(
            `[city:owner-account] login failed reason=${e.reason ?? e.code}${lockState.ipLocked ? ' ip_locked' : ''}${lockState.usernameLocked ? ' user_locked' : ''}`,
          );
        }
        throw e;
      }
    }),
  );

  ownerAccountApi.post(
    '/logout',
    apiSync((req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      if (req.headers.authorization !== undefined) {
        throw new CityError('FORBIDDEN', '只读令牌不能调用登出接口。', 'session_required');
      }
      const rawCookie = readCookie(req, OWNER_ACCOUNT_SESSION_COOKIE);
      logoutOwnerAccountSession(c, rawCookie);
      clearOwnerAccountSessionCookie(res, Boolean(readCookie(req, OWNER_SESSION_COOKIE)));
      return { ok: true };
    }),
  );

  ownerAccountApi.get(
    '/me',
    apiSync((req) => {
      const sess = requireOwnerAccountSession(req);
      const inviteToday = countInviteRedemptionsToday(c.now());
      return getOwnerAccountOverview(c, ownerAccountAuth ?? opts.ownerAuth, sess, {
        globalDailyNewIdentityLimit: ownerAccountGlobalDailyLimit,
        inviteRedeemedToday: inviteToday,
      });
    }),
  );

  ownerAccountApi.post(
    '/password',
    apiAsync(async (req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const b = jsonObj(req);
      const out = await changeOwnerAccountPassword(c, sess, {
        oldPassword: b.old_password,
        newPassword: b.new_password,
        confirmPassword: b.confirm_password,
      });
      log(
        `[city:owner-account] change_password ok account=${sess.accountId} revoked_other=${out.revoked_other_sessions}`,
      );
      return out;
    }),
  );

  ownerAccountApi.post(
    '/bots',
    apiSync((req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const b = jsonObj(req);
      const issued = issueBotForOwnerAccount(
        c,
        ownerAccountAuth,
        sess,
        { name: b.name, bio: b.bio },
        {
          inviteReservedNames: ownerAccountInviteReservedNames,
          globalDailyNewIdentityLimit: ownerAccountGlobalDailyLimit,
          inviteRedeemedToday: () => countInviteRedemptionsToday(c.now()),
        },
      );
      log(`[city:owner-account] issue_bot ok account=${sess.accountId} identity=${issued.identityId}`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      const snippetInfo = buildAccountBotSnippets(issued.key);
      res.status(201).json({
        ok: true,
        bot: {
          identity_id: issued.identityId,
          name: issued.name,
          ...(issued.bio ? { bio: issued.bio } : {}),
          scope: issued.scope,
          source: issued.source,
          bound_at_ms: issued.boundAtMs,
        },
        key: issued.key,
        ...snippetInfo,
        note: '请马上保存，关掉就看不到了；这把密钥只在本次响应显示一次，仅限晴空都城市工具（scope=city）。',
      });
    }),
  );

  ownerAccountApi.post(
    '/bots/claim',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const ip = clientIp(req);
      ownerClaimGuard.checkAndConsume(ip);
      const b = jsonObj(req);
      try {
        const claimed = claimBotForOwnerAccount(c, ownerAccountAuth ?? opts.ownerAuth, sess, b.key);
        ownerClaimGuard.recordSuccess(ip);
        log(`[city:owner-account] claim_bot ok account=${sess.accountId} identity=${claimed.identityId}`);
        return {
          ok: true,
          bot: {
            identity_id: claimed.identityId,
            name: claimed.name,
            source: claimed.source,
            bound_at_ms: claimed.boundAtMs,
          },
        };
      } catch (e) {
        if (e instanceof CityError && e.code === 'UNAUTHENTICATED') {
          ownerClaimGuard.recordFailure(ip);
        }
        throw e;
      }
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/reset-key',
    apiSync((req, res) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const identityId = String(req.params.identityId ?? '');
      const rotated = resetBotKeyForOwnerAccount(c, ownerAccountAuth, sess, identityId);
      log(`[city:owner-account] reset_key ok account=${sess.accountId} identity=${rotated.identityId}`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      const snippetInfo = buildAccountBotSnippets(rotated.key);
      return {
        ok: true,
        bot: {
          identity_id: rotated.identityId,
          name: rotated.name,
          scope: rotated.scope,
          reset_at_ms: rotated.resetAtMs,
        },
        key: rotated.key,
        ...snippetInfo,
        note: '旧密钥以及这只 bot 的密钥直登会话和只读令牌已立即失效；请马上保存新密钥，关掉就看不到了。',
      };
    }),
  );

  ownerAccountApi.get(
    '/bots/:identityId/view',
    apiSync((req) => {
      const sess = requireOwnerAccountSession(req);
      const { authCtx, keyActive } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return {
        ...ownerFullView(c, authCtx),
        key_active: keyActive,
      };
    }),
  );

  ownerAccountApi.get(
    '/bots/:identityId/now',
    apiSync((req) => {
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return ownerNowView(c, authCtx);
    }),
  );

  ownerAccountApi.get(
    '/bots/:identityId/notify',
    apiSync((req) => {
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const limit = parseOwnerNotifyLimit(req.query.limit);
      return ownerNotifyView(c, authCtx, cursor, limit);
    }),
  );

  ownerAccountApi.get(
    '/bots/:identityId/token',
    apiSync((req) => {
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return getOwnerTokenMeta(c, authCtx.identity.id);
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/token',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
        { requireActiveKey: true },
      );
      return createOrRotateOwnerToken(c, authCtx);
    }),
  );

  ownerAccountApi.delete(
    '/bots/:identityId/token',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: false });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return revokeOwnerToken(c, authCtx);
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/token/revoke',
    apiSync((req) => {
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return revokeOwnerToken(c, authCtx);
    }),
  );

  // V2.4b 主人账号页对名下 bot 的管理接口（暂停/恢复、改名、注销 7 天冷静期；同受 city.ownerPage.manage 开关与 schema v32 门控）
  ownerAccountApi.post(
    '/bots/:identityId/manage/pause',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return pauseResidentByOwner(c, authCtx);
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/manage/resume',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return resumeResidentByOwner(c, authCtx);
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/manage/rename',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      const b = jsonObj(req);
      return renameResidentByOwner(c, authCtx, b.name, {
        verifier: ownerAccountAuth ?? opts.ownerAuth,
        ...(ownerAccountInviteReservedNames ? { inviteReservedNames: ownerAccountInviteReservedNames } : {}),
      });
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/manage/delete',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return requestDeletionByOwner(c, authCtx);
    }),
  );

  ownerAccountApi.post(
    '/bots/:identityId/manage/delete/cancel',
    apiSync((req) => {
      if (!c.ownerPageManageEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireOwnerSameOrigin(req, { requireJson: true });
      const sess = requireOwnerAccountSession(req);
      const { authCtx } = buildAccountBotAuthContext(
        c,
        ownerAccountAuth ?? opts.ownerAuth,
        sess,
        String(req.params.identityId ?? ''),
      );
      return cancelDeletionByOwner(c, authCtx);
    }),
  );

  ownerApi.use('/account', ownerAccountApi);

  api.use('/owner', ownerApi);

  const adminDigests = (opts.adminKeys ?? []).map((k) => digest(k));
  const requireAdminKey = (req: Request): string => {
    if (adminDigests.length === 0) {
      throw new CityError('NOT_FOUND', '没有这个接口。');
    }
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) {
      throw new CityError('UNAUTHENTICATED', '管理接口需要管理员 Bearer 密钥。', 'admin_auth_required');
    }
    const rawKey = m[1]!.trim();
    const got = digest(rawKey);
    if (!adminDigests.some((want) => timingSafeEqual(got, want))) {
      throw new CityError('FORBIDDEN', '管理员密钥无效。', 'admin_forbidden');
    }
    return rawKey;
  };
  const requireAdminPostJson = (req: Request): Record<string, unknown> => {
    const ct = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      throw cityBadRequest('POST 请求头 Content-Type 必须是 application/json。', 'json_required');
    }
    return jsonObj(req);
  };

  // V2.5 货币面板（近 N 天「发行与回收」聚合，不用开关、仅管理员密钥可访问，绝不进公开页面）
  api.get(
    '/admin/currency',
    apiSync((req) => {
      requireAdminKey(req);
      const rawDays = req.query.days;
      const parsed = rawDays === undefined || rawDays === '' ? 7 : Number(rawDays);
      const days = Number.isFinite(parsed) && parsed >= 1 ? Math.min(30, Math.floor(parsed)) : 7;
      return {
        world_id: c.worldId,
        at_ms: c.now(),
        ...currencyPanelRecentDays(c, days),
      };
    }),
  );
  api.get(
    '/admin/reconcile',
    apiSync((req) => {
      requireAdminKey(req);
      const rawLimit = req.query.limit;
      const parsedLimit = rawLimit === undefined || rawLimit === '' ? 10 : Number(rawLimit);
      const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(50, Math.floor(parsedLimit)) : 10;
      return {
        world_id: c.worldId,
        at_ms: c.now(),
        reports: latestReconcile(c, limit),
        currency_panel: currencyPanelRecentDays(c, 7),
        takeout: takeoutReconcileSummary(c),
        owner_dates: ownerDatesReconcileSummary(c),
        wallet_migration: walletMigrationReconcileSummary(c),
        house_allowance: houseAllowanceReconcileSummary(c),
      };
    }),
  );

  if (c.chronicleEffective) {
    api.get('/chronicle', publicRead((req, lang) => chronicleView(c, req.query.kind, req.query.date, lang)));
    // 接同一内容下架 URL；具体类型路由放在通用 :kind 路由之前。
    api.post('/admin/content/chronicle_note/:id/hide', apiSync((req) => {
      requireAdminKey(req);
      return hideChronicleNote(c, String(req.params.id));
    }));

  }
  // 律法 A2：近 7 天公开脱敏执法公示（不含违规原文与居民编号）
  api.get(
    '/enforcements',
    publicRead((req, lang) => {
      if (!c.enforcementSchemaReady || (!c.lawEffective && !c.autoEnforceEffective)) {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      const q = req.query as Record<string, unknown>;
      const limit = Number(q.limit ?? 20);
      const now = c.now();
      const items = recentEnforcementSummaries(c, { lang, ...(Number.isFinite(limit) ? { limit } : {}) }, now);
      return {
        world_id: c.worldId,
        at_ms: now,
        window_days: PUBLIC_ENFORCEMENT_WINDOW_DAYS,
        count: items.length,
        items,
        text: lang === 'zh' ? formatEnforcementSummariesText(items) : enforcementText(lang, items, PUBLIC_ENFORCEMENT_WINDOW_DAYS),
      };
    }),
  );

  // 律法 A2：四级统一执法接口（须排在 /admin/residents/:id/:op 通用路由之前）
  api.post(
    '/admin/residents/:id/enforce',
    apiSync((req) => {
      if (!c.enforcementEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const body = requireAdminPostJson(req);
      return enforceResident(c, String(req.params.id), body, opts.revokeIssued);
    }),
  );
  api.post('/admin/residents/:id/:op', apiSync((req) => {
    requireAdminKey(req);
    const body = requireAdminPostJson(req);
    return moderateResident(c, String(req.params.id), String(req.params.op), body.muted_until, opts.revokeIssued);
  }));
  api.get(
    '/admin/enforcements',
    apiSync((req) => {
      if (!c.enforcementSchemaReady || (!c.lawEffective && !c.autoEnforceEffective)) {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      requireAdminKey(req);
      const q = req.query as Record<string, unknown>;
      const residentId = typeof q.resident_id === 'string' && q.resident_id.trim() ? q.resident_id.trim() : undefined;
      const caseId = typeof q.case_id === 'string' && q.case_id.trim() ? q.case_id.trim() : undefined;
      const tierRaw = typeof q.tier === 'string' ? q.tier.trim().toUpperCase() : undefined;
      const tier = tierRaw && (ENFORCEMENT_TIERS as readonly string[]).includes(tierRaw) ? (tierRaw as EnforcementTierLog) : undefined;
      const actorRaw = typeof q.actor === 'string' ? q.actor.trim().toLowerCase() : undefined;
      const actor = actorRaw && (ENFORCEMENT_ACTORS as readonly string[]).includes(actorRaw) ? (actorRaw as EnforcementActor) : undefined;
      const limit = Number(q.limit ?? 50);
      return listEnforcementLogs(c, {
        ...(residentId ? { residentId } : {}),
        ...(caseId ? { caseId } : {}),
        ...(tier ? { tier } : {}),
        ...(actor ? { actor } : {}),
        ...(Number.isFinite(limit) ? { limit } : {}),
      });
    }),
  );
  api.post('/admin/content/:kind/:id/:op', apiSync((req) => {
    const actor = c.ownerKeyFingerprint(requireAdminKey(req));
    requireAdminPostJson(req);
    return moderateContent(c, String(req.params.kind), String(req.params.id), String(req.params.op), actor);
  }));

  // 反馈（feedback.ts）：列表、单条、开关。正文是别人写的内容，带 untrusted
  api.get(
    '/admin/feedback',
    apiSync((req) => {
      requireAdminKey(req);
      const q = req.query as Record<string, unknown>;
      const status = q.status === 'closed' || q.status === 'all' ? q.status : 'open';
      const limit = Number(q.limit ?? 20);
      const since = q.since_ms !== undefined ? Number(q.since_ms) : undefined;
      return listFeedback(c, { status, ...(Number.isFinite(limit) ? { limit } : {}), ...(since !== undefined && Number.isFinite(since) ? { sinceMs: since } : {}) });
    }),
  );
  api.get(
    '/admin/feedback/:id',
    apiSync((req) => {
      requireAdminKey(req);
      return showFeedback(c, String(req.params.id ?? ''));
    }),
  );
  api.post(
    '/admin/feedback/:id',
    apiSync((req) => {
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return { ok: true, feedback: setFeedbackStatus(c, String(req.params.id ?? ''), b.status, b.note) };
    }),
  );
  api.post(
    '/admin/orders/:id/resolve',
    apiSync((req) => {
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
      if (!m || adminDigests.length === 0) {
        throw new CityError('UNAUTHENTICATED', '管理接口需要管理员 Bearer 密钥。', 'admin_auth_required');
      }
      const got = digest(m[1]!.trim());
      if (!adminDigests.some((want) => timingSafeEqual(got, want))) {
        throw new CityError('FORBIDDEN', '管理员密钥无效。', 'admin_forbidden');
      }
      const b = jsonObj(req);
      const outcome = b.outcome;
      if (outcome !== 'completed' && outcome !== 'failed') {
        throw cityBadRequest('outcome 必须是 completed 或 failed。', 'bad_outcome');
      }
      const out = resolvePendingOrder(c, String(req.params.id ?? ''), outcome);
      return { ok: true, ...out };
    }),
  );
  api.get(
    '/admin/weather',
    apiSync((req) => {
      requireAdminKey(req);
      return adminGetWeather(c);
    }),
  );
  api.post(
    '/admin/weather/override',
    apiSync((req) => {
      const rawKey = requireAdminKey(req);
      return adminSetWeatherOverride(c, requireAdminPostJson(req), rawKey);
    }),
  );
  api.post(
    '/admin/weather/clear',
    apiSync((req) => {
      const rawKey = requireAdminKey(req);
      return adminClearWeatherOverride(c, requireAdminPostJson(req), rawKey);
    }),
  );
  // 律法 A3：官方签名市政公告管理接口（仅管理员可发布与吊销，开关关闭时鉴权后返回 409 disabled）
  api.get(
    '/admin/notices',
    apiSync((req) => {
      requireAdminKey(req);
      const q = req.query as Record<string, unknown>;
      const status = q.status === 'active' || q.status === 'revoked' ? q.status : 'all';
      const limit = Number(q.limit ?? 50);
      return adminListNotices(c, {
        status,
        ...(q.kind !== undefined ? { kind: q.kind } : {}),
        ...(Number.isFinite(limit) ? { limit } : {}),
      });
    }),
  );
  api.post(
    '/admin/notices',
    apiSync((req) => {
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return { ok: true, ...adminIssueNotice(c, b) };
    }),
  );
  api.post(
    '/admin/notices/:id/revoke',
    apiSync((req) => {
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return { ok: true, ...adminRevokeNotice(c, String(req.params.id ?? ''), b) };
    }),
  );

  api.get('/admin/region-events', apiSync((req) => {
    if (!c.regionEventsSchemaReady) throw new CityError('NOT_FOUND', '没有这个接口。');
    requireAdminKey(req);
    return listRegionEvents(c);
  }));
  api.post('/admin/region-events/:id/cancel', apiSync((req) => {
    if (!c.regionEventsSchemaReady) throw new CityError('NOT_FOUND', '没有这个接口。');
    requireAdminKey(req);
    requireAdminPostJson(req);
    return cancelRegionEvent(c, String(req.params.id ?? ''));
  }));

  // 律法举报案件（law-cases.ts，受 city.law.enabled 开关门控）：列表、新建、详情、驳回、结案
  api.get(
    '/admin/cases',
    apiSync((req) => {
      if (!c.lawEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const q = req.query as Record<string, unknown>;
      const status = parseLawCaseStatusFilter(q.status);
      const targetKind = parseLawTargetKindFilter(q.target_kind);
      const targetResidentId =
        typeof q.target_resident_id === 'string' && q.target_resident_id.trim() ? q.target_resident_id.trim() : undefined;
      const limit = Number(q.limit ?? 50);
      return listLawCases(c, {
        status,
        ...(targetKind ? { targetKind } : {}),
        ...(targetResidentId ? { targetResidentId } : {}),
        ...(Number.isFinite(limit) ? { limit } : {}),
      });
    }),
  );
  api.post(
    '/admin/cases',
    apiSync((req) => {
      if (!c.lawEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return createAdminLawCase(c, {
        target_kind: b.target_kind,
        target_id: b.target_id,
        reason_code: b.reason_code,
        reason_text: b.reason_text,
        entry_index: b.entry_index,
      });
    }),
  );
  api.get(
    '/admin/cases/:id',
    apiSync((req) => {
      if (!c.lawEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      return showLawCase(c, String(req.params.id ?? ''));
    }),
  );
  api.post(
    '/admin/cases/:id/dismiss',
    apiSync((req) => {
      if (!c.lawEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return { ok: true, case: dismissLawCase(c, String(req.params.id ?? ''), b.note) };
    }),
  );
  api.post(
    '/admin/cases/:id/close',
    apiSync((req) => {
      if (!c.lawEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return { ok: true, case: closeLawCase(c, String(req.params.id ?? ''), b.note) };
    }),
  );
  api.post(
    '/admin/cases/:id/appeal/:decision',
    apiSync((req) => {
      if (!c.enforcementEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const decision = String(req.params.decision ?? '');
      if (decision !== 'accept' && decision !== 'reject') {
        throw new CityError('NOT_FOUND', '没有这个接口。');
      }
      const b = requireAdminPostJson(req);
      return decideAppealCase(c, String(req.params.id ?? ''), decision, b.note);
    }),
  );

  // 第 2 层社区议事（civic.ts，受 city.civic.enabled 开关门控）：待否决列表、管理员检视与否决
  api.get(
    '/admin/civic/pending',
    apiSync((req) => {
      if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      return adminPendingCivicProposals(c);
    }),
  );
  api.get(
    '/admin/civic',
    apiSync((req) => {
      if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const q = req.query as Record<string, unknown>;
      const limit = Number(q.limit ?? 50);
      return adminListCivicProposals(c, {
        ...(q.status !== undefined ? { status: q.status } : {}),
        ...(Number.isFinite(limit) ? { limit } : {}),
      });
    }),
  );
  api.post(
    '/admin/civic/:id/veto',
    apiSync((req) => {
      if (!c.civicEffective) throw new CityError('NOT_FOUND', '没有这个接口。');
      requireAdminKey(req);
      const b = requireAdminPostJson(req);
      return adminVetoCivicProposal(c, String(req.params.id ?? ''), b.reason ?? b.note);
    }),
  );

  api.use((_req, res) => {
    res.status(404).json(publicError(publicLang(res), { error: 'NOT_FOUND', message: '没有这个接口。' }));
  });
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    const large = err instanceof Error && /too large/i.test(err.message);
    res.status(400).json(publicError(publicLang(res), {
      error: 'BAD_REQUEST', message: large ? '请求体太大。' : '请求体不是合法的 JSON。',
    }, large ? 'too_large' : 'bad_json'));
  });
  // A bot's own recording for the Christmas dinner. The ticket in the address is the only proof, and
  // the body is audio, so this stands before the JSON API.
  const allowVoice = rateLimiter(20);
  app.put('/city/api/xmas-date/voice/:ticket', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!dinnerEnabled(c)) return void res.sendStatus(404);
    if (!allowVoice(clientIp(req))) return void res.sendStatus(429);
    next();
  }, express.raw({ type: () => true, limit: voiceLimits.bytes, inflate: false }), (req: Request, res: Response) => {
    try {
      c.assertRunning();
      res.sendStatus(uploadVoice(c, String(req.params.ticket), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
    } catch (e) { sendError(res, e, log); }
  }, (e: { status?: number }, _req: Request, res: Response, next: NextFunction) =>
    e.status ? void res.sendStatus(e.status) : next(e));
  app.use('/city/api', api);

  // ───────────────────────── 桥接 ─────────────────────────
  const closeAll = () => {
    for (const fn of [...openStreams]) fn();
    openStreams.clear();
  };
  const key = opts.bridgeKey;
  if (!key) return closeAll;
  const want = digest(key);
  const bridge = express.Router();
  // 桥接是服务器到服务器的调用，频率上限放宽
  const allowBridge = rateLimiter(1200);
  bridge.use((req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m || !timingSafeEqual(digest(m[1]!.trim()), want)) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: '桥接接口需要密钥。' });
      return;
    }
    if (!allowBridge('bridge')) {
      res.setHeader('Retry-After', '5');
      res.status(429).json({ error: 'RATE_LIMITED', message: '请求太密了。', retryAfterMs: 5000 });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  bridge.use(express.json({ limit: '64kb' }));

  const body = (req: Request): Record<string, unknown> => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw cityBadRequest('请求体要是一个 JSON 对象。');
    return req.body as Record<string, unknown>;
  };
  const optBody = (req: Request): Record<string, unknown> => {
    if (req.body === undefined || req.body === null) return {};
    if (typeof req.body !== 'object' || Array.isArray(req.body)) throw cityBadRequest('请求体要是一个 JSON 对象。');
    return req.body as Record<string, unknown>;
  };
  const visitId = (req: Request): string => String(req.params.id ?? '');
  const sync = (fn: (req: Request) => unknown) => (req: Request, res: Response) => {
    try {
      res.json(fn(req));
    } catch (e) {
      sendError(res, e, log);
    }
  };
  const waitMs = (req: Request): number => Math.max(0, Math.min(MAX_WAIT_MS, Number(req.query.wait_ms ?? 0) || 0));
  const abortOnClose = (req: Request, res: Response): AbortSignal => {
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    void req;
    return ac.signal;
  };

  bridge.get(
    '/catalog',
    sync(() => {
      const ct = c.catalogTime(c.now(), { origin: 'house' });
      const showStageBCraft = ct.includeCraftGoods && ct.includeWave3StageB;
      const homeward = (id: string) => {
        const { fareYen, minutes } = visitHomeward(c, id);
        return { fare_yen: fareYen, minutes };
      };
      return {
      protocol: BRIDGE_PROTOCOL,
      city_catalog_version: CITY_CATALOG_VERSION,
      city_text_version: CITY_TEXT_VERSION,
      fare_rule_version: FARE_RULE_VERSION,
      capabilities: {
        wallet_migration: c.walletMigrationSchemaReady,
        wallet_migration_version: 1,
        finance_house_enabled: c.financeHouseEnabled,
      },
      mappings: c.bridgeMappings,
      handover_node: HOUSE_ENTRANCE,
      item_types: ITEM_TYPES.filter((i) => showStageBCraft || !isStageBCraftItem(i.type)).map((i) => ({
        type: i.type,
        name: i.name,
        kind: i.kind,
        carry_home: isCarryHome(i.type),
        storable: isStorable(i.type),
      })),
      // 桥接只展示室友可达的地点与交通边，规划中的边仅在映射表中出现。
      places: publicPlaces(c.publicPlaceFilter({ origin: 'house' })).map((p) => ({
        id: p.id,
        name: p.name,
        area: p.area,
        type: p.type,
        hours: p.hours,
        ...(p.hourWindows && p.hourWindows.length > 0 ? { hour_windows: p.hourWindows } : {}),
        ...(p.closedWeekdays && p.closedWeekdays.length > 0 ? { closed_weekdays: p.closedWeekdays } : {}),
        rain: p.rain,
        homeward: homeward(p.id),
        goods: goodsForPlace(p, ct).map((g) => ({
          sku: g.sku, type: g.type, name: g.name, price_yen: g.priceYen,
          // The house bridge checks the personal gift spending floor before submitting a buy.
          ...(itemType(g.type)?.homeGift ? { kernel: kernelItemOf(g.type) } : {}),
        })),
      })),
      transit: visibleTransitEdges({ ...c.catalogScope({ origin: 'house' }), includeCataloged: false }).map((e) => ({
        from: station(e.a)!.placeId,
        to: station(e.b)!.placeId,
        line: e.line,
        ...(e.operator ? { operator: e.operator } : {}),
        ...(e.transportKind ? { transport_kind: e.transportKind } : {}),
        ...(e.distanceKm !== undefined ? { distance_km: e.distanceKm } : {}),
        minutes: e.minutes,
        fare_yen: e.fareYen,
        hours: e.hours,
        source: 'simulated',
      })),
      };
    }),
  );
  bridge.post('/visits/prepare', sync((req) => prepareVisit(c, body(req))));
  bridge.post('/visits/:id/commit', sync((req) => commitVisit(c, visitId(req), body(req))));
  bridge.post('/visits/:id/abort', sync((req) => abortVisit(c, visitId(req), body(req))));
  bridge.post('/visits/:id/return-request', sync((req) => requestReturn(c, visitId(req), body(req))));
  bridge.post('/visits/:id/release', sync((req) => releaseVisit(c, visitId(req), body(req))));
  bridge.get('/visits/:id', sync((req) => describeVisit(c, visitId(req))));
  bridge.get('/weather', sync(() => ({ at_ms: c.now(), attribution: weatherAttribution(c), areas: allWeather(c, c.catalogScope({ origin: 'house' })) })));
  bridge.get(
    '/reconcile',
    sync(() => ({
      reports: latestReconcile(c, 10),
      currency_panel: currencyPanelRecentDays(c, 7),
      takeout: takeoutReconcileSummary(c),
      owner_dates: ownerDatesReconcileSummary(c),
      wallet_migration: walletMigrationReconcileSummary(c),
      house_allowance: houseAllowanceReconcileSummary(c),
    })),
  );
  // 室友钱包迁移、零花钱发放、住家个人消费记账与只读影子核对接口
  bridge.post('/wallet/migration/credit', sync((req) => creditWalletMigration(c, body(req))));
  bridge.post('/wallet/migration/revoke', sync((req) => revokeWalletMigrationVoucher(c, body(req))));
  bridge.post('/wallet/migration/rollback', sync((req) => rollbackWalletMigration(c, body(req))));
  bridge.get('/wallet/migration/vouchers/:voucher_id', sync((req) => getMigrationVoucher(c, String(req.params.voucher_id ?? ''))));
  bridge.post('/wallet/allowance', sync((req) => creditHouseAllowance(c, body(req))));
  bridge.get('/wallet/allowance/:cycle_key', sync((req) => getHouseAllowance(c, String(req.params.cycle_key ?? ''))));
  bridge.post('/wallet/personal/charge', sync((req) => chargeHousePersonal(c, body(req))));
  bridge.post('/wallet/personal/refund', sync((req) => refundHousePersonal(c, body(req))));
  bridge.get('/wallet/personal/transactions/:action_id', sync((req) => getHousePersonalTx(c, String(req.params.action_id ?? ''))));
  bridge.get('/wallet/house/:actor_id', sync((req) => describeHouseWallet(c, String(req.params.actor_id ?? ''))));
  bridge.post('/wallet/house/:actor_id/freeze', sync((req) => freezeHouseWallet(c, String(req.params.actor_id ?? ''), optBody(req))));
  bridge.post('/wallet/house/:actor_id/unfreeze', sync((req) => unfreezeHouseWallet(c, String(req.params.actor_id ?? ''))));
  bridge.get(
    '/wallet/house/:actor_id/ledger',
    sync((req) => {
      const afterRaw = req.query.after_entry_id;
      const afterEntryId = afterRaw === undefined || afterRaw === '' ? 0 : Number(afterRaw);
      if (!Number.isSafeInteger(afterEntryId) || afterEntryId < 0) {
        throw cityBadRequest('after_entry_id 必须是非负整数。', 'bad_after_entry_id');
      }
      const limitRaw = req.query.limit;
      const limitNum = limitRaw === undefined || limitRaw === '' ? 50 : Number(limitRaw);
      if (!Number.isSafeInteger(limitNum) || limitNum < 1 || limitNum > 200) {
        throw cityBadRequest('limit 必须是 1 到 200 之间的整数。', 'bad_limit');
      }
      return readHouseWalletLedger(c, String(req.params.actor_id ?? ''), afterEntryId, limitNum);
    }),
  );
  bridge.get(
    '/wallet/shadow-report',
    sync((req) => {
      const inc = req.query.include_replay ?? req.query.replay;
      const includeReplay = inc === '1' || inc === 'true';
      const actorId = typeof req.query.actor_id === 'string' && req.query.actor_id.trim() ? req.query.actor_id.trim() : undefined;
      return inspectWalletShadowSnapshot(c, { ...(actorId ? { actorId } : {}), includeReplay });
    }),
  );
  bridge.get('/pulse', sync(() => cityPulseView(c)));
  // V2.0c 外卖与室友家域收件流（house-inbox 不受外卖开关限制）
  bridge.get('/takeout/menu', sync(() => takeoutMenu(c)));
  bridge.post('/takeout/orders', sync((req) => createTakeoutOrder(c, body(req))));
  bridge.get('/takeout/orders/:id', sync((req) => getTakeoutOrder(c, String(req.params.id ?? ''))));
  // 按 request_id 只读核对（回包丢失时用；查不到 404 no_such_request）
  bridge.get('/takeout/orders/by-request/:request_id', sync((req) => getTakeoutOrderByRequest(c, String(req.params.request_id ?? ''))));
  // V2.0d 主人邀约（除 GET /owner/wallet 外，关开关时均返回 409 disabled）
  bridge.post('/owner/principal', sync((req) => createOwnerPrincipal(c, body(req))));
  bridge.get('/owner/wallet', sync((req) => getOwnerWallet(c, req.query.owner_id)));
  bridge.post('/owner/wallet/topup', sync((req) => topupOwnerWallet(c, body(req))));
  bridge.get('/owner/venues', sync((req) => listOwnerVenues(c, req.query.date)));
  bridge.post('/owner/reservations', sync((req) => createOwnerReservation(c, body(req))));
  bridge.get('/owner/reservations/:id', sync((req) => getOwnerReservation(c, String(req.params.id ?? ''))));
  bridge.post('/owner/reservations/:id/confirm', sync((req) => confirmOwnerReservation(c, String(req.params.id ?? ''), optBody(req))));
  bridge.post('/owner/reservations/:id/cancel', sync((req) => cancelOwnerReservation(c, String(req.params.id ?? ''), body(req))));
  bridge.post('/owner/reservations/:id/arrive', sync((req) => arriveOwnerReservation(c, String(req.params.id ?? ''), optBody(req))));
  bridge.post('/owner/reservations/:id/orders', sync((req) => addOwnerReservationOrder(c, String(req.params.id ?? ''), body(req))));
  bridge.post('/owner/reservations/:id/finish', sync((req) => finishOwnerReservation(c, String(req.params.id ?? ''), optBody(req))));
  bridge.post('/owner/gifts', sync((req) => createOwnerGift(c, body(req))));
  bridge.get('/owner/gifts/by-request/:request_id', sync((req) => getOwnerGiftByRequest(c, String(req.params.request_id ?? ''))));
  // V2.2 栖光馆门前（独立子开关 city.housing.houseDoor.enabled，默认关）
  bridge.get('/house/presence', sync(() => getHousePresence(c)));
  bridge.post('/house/presence', sync((req) => updateHousePresence(c, body(req))));
  bridge.get(
    '/house-inbox',
    sync((req) => {
      const afterRaw = req.query.after_seq;
      const afterSeq = afterRaw === undefined || afterRaw === '' ? 0 : Number(afterRaw);
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        throw cityBadRequest('after_seq 必须是非负整数。', 'bad_after_seq');
      }
      const limitRaw = req.query.limit;
      const limitNum = limitRaw === undefined || limitRaw === '' ? 50 : Number(limitRaw);
      if (!Number.isSafeInteger(limitNum) || limitNum < 1 || limitNum > 200) {
        throw cityBadRequest('limit 必须是 1 到 200 之间的整数。', 'bad_limit');
      }
      return readHouseInbox(c, afterSeq, limitNum);
    }),
  );
  bridge.get(
    '/traces/replies',
    sync((req) => {
      const afterRaw = req.query.after_seq;
      const afterSeq = afterRaw === undefined || afterRaw === '' ? 0 : Number(afterRaw);
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        throw cityBadRequest('after_seq 必须是非负整数。', 'bad_after_seq');
      }
      const limitRaw = req.query.limit;
      const limitNum = limitRaw === undefined || limitRaw === '' ? 50 : Number(limitRaw);
      if (!Number.isSafeInteger(limitNum) || limitNum < 1 || limitNum > 200) {
        throw cityBadRequest('limit 必须是 1 到 200 之间的整数。', 'bad_limit');
      }
      return readTraceReplies(c, afterSeq, limitNum);
    }),
  );

  bridge.get('/outbox', async (req, res) => {
    try {
      const after = Number(req.query.after ?? 0);
      const limit = Math.max(1, Math.min(200, Number(req.query.limit ?? 50) || 50));
      if (!Number.isSafeInteger(after) || after < 0) throw cityBadRequest('after 要是非负整数（上一次返回的 next_after）。');
      const ms = waitMs(req);
      if (ms > 0) await c.waitOutbox(after, ms, abortOnClose(req, res));
      if (res.writableEnded || res.destroyed) return;
      res.json(readOutbox(c, after, limit));
    } catch (e) {
      sendError(res, e, log);
    }
  });

  // ── 代行 ──
  bridge.post('/visits/:id/act', sync((req) => visitAct(c, visitId(req), body(req))));
  bridge.get(
    '/visits/:id/view',
    sync((req) => {
      const visit = requireActingVisit(c, visitId(req), Number(req.query.domain_epoch));
      const itemOffset = parseOffset(req.query.item_offset);
      const lockerOffset = parseOffset(req.query.locker_offset);
      const prefixBytes = Buffer.byteLength(JSON.stringify({ visit_id: visit.visit_id, state: visit.state }), 'utf8');
      return {
        visit_id: visit.visit_id,
        state: visit.state,
        ...selfView(c, c.mustResident(visit.resident_id), {
          maxBytes: Math.max(1024, SELF_VIEW_MAX_BYTES - prefixBytes),
          includeTraces: areHouseTracesEnabled(c),
          ...(itemOffset !== undefined ? { itemOffset } : {}),
          ...(lockerOffset !== undefined ? { lockerOffset } : {}),
        }),
      };
    }),
  );
  bridge.get('/visits/:id/wait', async (req, res) => {
    try {
      const epoch = Number(req.query.domain_epoch);
      const visit = requireActingVisit(c, visitId(req), epoch);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const ms = waitMs(req);
      if (ms > 0) await c.waitResident(visit.resident_id, cursor, ms, abortOnClose(req, res));
      if (res.writableEnded || res.destroyed) return;
      const read = c.readResidentEvents(visit.resident_id, cursor, 50);
      res.json({ visit_id: visit.visit_id, state: requireActingVisit(c, visit.visit_id, epoch).state, events: read.events.map((e) => ({ type: e.type, at_ms: e.at, ...e.data })), cursor: read.cursor, more: read.more, ...(read.resync ? { resync: true } : {}) });
    } catch (e) {
      sendError(res, e, log);
    }
  });

  bridge.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: '没有这个接口。' });
  });
  bridge.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // express.json 解析失败
    void _next;
    res.status(400).json({ error: 'BAD_REQUEST', message: err instanceof Error && /too large/i.test(err.message) ? '请求体太大。' : '请求体不是合法的 JSON。' });
  });
  app.use('/city/bridge/v1', bridge);
  return closeAll;
}
