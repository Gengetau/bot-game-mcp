/**
 * 晴空都 HTTP 层统一真实客户端 IP 提取。
 *
 * 背景：外网流量经边缘反代 → 隧道 → 本机回环到达引擎，但隧道入口本身也可能被直接访问，
 * 因此不能盲信客户端自带的 X-Real-IP / X-Forwarded-For。
 *
 * 规则：
 *  1. 直连对端不是本机/可信内网反代时，绝不采信任何转发头，直接返回对端地址；
 *  2. 配置了 city.edgeProxySecret 时，仅当直连对端为本机回环（127.x / ::1）且请求头 X-City-Edge
 *     常数时间匹配暗号时，才采信 X-Real-IP（缺有效 X-Real-IP 时退回 XFF 最右非私网 IP）；
 *     未带暗号、暗号错误或重复暗号头一律 fail-closed，不信转发头，退回本机对端地址；
 *  3. 未配置 city.edgeProxySecret 时，对本机/内网反代回退现有最右非私网 XFF 口径（抗左侧伪造），
 *     不盲信 X-Real-IP。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

export const EDGE_PROXY_HEADER = 'x-city-edge';

export interface ClientIpResolveOptions {
  /** 配置里的边缘代理共享校验暗号（仅放配置/环境变量，不写入代码或日志） */
  edgeProxySecret?: string | null | undefined;
}

export interface ClientIpRequestLike {
  headers: IncomingHttpHeaders;
  socket?: { remoteAddress?: string | undefined } | null | undefined;
  ip?: string | undefined;
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest();

function constantTimeSecretEqual(got: string, want: string): boolean {
  if (!got || !want) return false;
  // 哈希到固定 32 字节再常数时间比较，避免提前暴露暗号长度
  return timingSafeEqual(sha256(got), sha256(want));
}

/** 归一化 IP 文本：去空白、去 IPv6 方括号、统一小写并剥离 IPv4-mapped 前缀 ::ffff:。 */
export function normalizeIpText(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('::ffff:')) {
    s = s.slice('::ffff:'.length);
  }
  return s;
}

export function isValidIpLiteral(raw: string): boolean {
  const ip = normalizeIpText(raw);
  if (!ip || ip.length > 64) return false;
  return isIP(ip) !== 0;
}

/** 判断地址是否为本机回环（127.0.0.0/8 或 ::1）。 */
export function isLoopbackIp(rawIp: string): boolean {
  const ip = normalizeIpText(rawIp);
  return ip === '::1' || ip.startsWith('127.');
}

/** 判断地址是否属于本机回环或内网/反代私网段，仅对可信反代来源才采信 X-Forwarded-For。 */
export function isInternalProxyIp(rawIp: string): boolean {
  const ip = normalizeIpText(rawIp);
  if (!ip) return false;
  if (ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const m100 = /^100\.(\d+)\./.exec(ip);
  if (m100) {
    const second = Number(m100[1]);
    if (second >= 64 && second <= 127) return true;
  }
  const m172 = /^172\.(\d+)\./.exec(ip);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function extractValidRealIp(raw: string | string[] | undefined): string | null {
  if (raw === undefined) return null;
  const candidate = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (typeof candidate !== 'string') return null;
  const ip = normalizeIpText(candidate);
  return isValidIpLiteral(ip) ? ip : null;
}

function extractRightmostNonPrivateXff(raw: string | string[] | undefined): string | null {
  if (raw === undefined) return null;
  const joined = Array.isArray(raw) ? raw.join(',') : String(raw);
  const parts = joined
    .split(',')
    .map((s) => normalizeIpText(s))
    .filter((s) => isValidIpLiteral(s));
  if (parts.length === 0) return null;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!isInternalProxyIp(parts[i]!)) return parts[i]!;
  }
  return parts[parts.length - 1]!;
}

/**
 * 提取请求对应的真实客户端 IP，供全城所有按 IP 限流与连续失败锁定统一调用。
 */
export function resolveClientIp(req: ClientIpRequestLike, opts?: ClientIpResolveOptions): string {
  const peer = normalizeIpText(String(req.socket?.remoteAddress ?? req.ip ?? ''));
  const secret =
    typeof opts?.edgeProxySecret === 'string' && opts.edgeProxySecret.trim()
      ? opts.edgeProxySecret.trim()
      : '';

  if (secret) {
    // 已启用边缘暗号时，仅认可来自本机回环且携带单一匹配暗号头的请求，其余一律退回对端地址
    if (!isLoopbackIp(peer)) return peer || 'unknown';
    const rawEdge = req.headers[EDGE_PROXY_HEADER];
    if (typeof rawEdge !== 'string' || !constantTimeSecretEqual(rawEdge.trim(), secret)) {
      return peer || 'unknown';
    }
    const realIp = extractValidRealIp(req.headers['x-real-ip']);
    if (realIp) return realIp;
    const xffIp = extractRightmostNonPrivateXff(req.headers['x-forwarded-for']);
    if (xffIp) return xffIp;
    return peer || 'unknown';
  }

  // 未配置边缘暗号时沿用既有反代策略：仅当对端是本机/私网反代时取 XFF 最右非私网 IP
  if (isInternalProxyIp(peer)) {
    const xffIp = extractRightmostNonPrivateXff(req.headers['x-forwarded-for']);
    if (xffIp) return xffIp;
  }
  return peer || 'unknown';
}
