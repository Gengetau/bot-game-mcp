/** 主人邮箱：只经已验证的 TLS 通道认证，绝不记录信封、正文、凭据或中继回复。 */
import { readFileSync } from 'node:fs';
import { connect, isIP, type Socket } from 'node:net';
import { connect as secure } from 'node:tls';
import { CityError } from './errors.js';
import type { CityService } from './service.js';

export interface Mail {
  to: string;
  subject: string;
  body: string;
}
export type MailTransport = (message: Mail) => Promise<void>;
type Log = (line: string) => void;

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string' || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(raw)) return null;
  const value = raw.trim();
  if (value.length > 254 || /[^\x21-\x7e]/.test(value)) return null;
  const [local, domain, extra] = value.split('@');
  if (!local || local.length > 64 || !domain || extra !== undefined) return null;
  if (!/^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/i.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !/^[a-z]{2,63}$/i.test(labels.at(-1)!)) return null;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  return value.toLowerCase();
}

const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const encoded = (text: string) => '=?UTF-8?B?' + base64(text) + '?=';
const stepMs = 10_000;
const failed = () => new Error('邮件发送失败。');

/** 每一步设绝对期限（包括慢速多行回复），不将中继错误传出。 */
function step(socket: Socket, expected: number, command?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let reply = '';
    const timer = setTimeout(abort, stepMs);
    function clean() {
      clearTimeout(timer);
      socket.off('data', read);
      socket.off('close', abort);
      socket.off('error', abort);
    }
    function abort() {
      clean();
      reject(failed());
    }
    function read(chunk: Buffer) {
      reply += chunk.toString('latin1');
      if (reply.length > 16384) return abort();
      if (!reply.endsWith('\r\n')) return;
      const lines = reply.slice(0, -2).split('\r\n');
      if (lines.some((line) => Number(line.slice(0, 3)) !== expected)) return abort();
      if (lines.at(-1)![3] === '-') return;
      if (lines.at(-1)![3] !== ' ' || lines.slice(0, -1).some((line) => line[3] !== '-')) return abort();
      clean();
      resolve(reply);
    }
    socket.on('data', read).once('close', abort).once('error', abort);
    if (command !== undefined) socket.write(command + '\r\n');
  });
}

interface Relay {
  host: string;
  port: number;
  implicit: boolean;
  user: string;
  password: string;
  sender: string;
  name: string;
}

async function smtp(relay: Relay, message: Mail): Promise<void> {
  const { host, port, user, password, sender, name } = relay;
  const tls = { host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: true, minVersion: 'TLSv1.2' as const };
  let socket: Socket | undefined;
  try {
    if (!normalizeEmail(message.to)) throw failed();
    socket = relay.implicit ? secure(tls) : connect({ host, port });
    // 首次问候覆盖连接与隐式 TLS 握手。升级后的 EHLO 覆盖 STARTTLS 握手。
    await step(socket, 220);
    if (!relay.implicit) {
      const hello = await step(socket, 250, 'EHLO localhost');
      if (!/^250[ -]STARTTLS\s*$/im.test(hello)) throw failed();
      await step(socket, 220, 'STARTTLS');
      socket = secure({ ...tls, socket });
    }
    const hello = await step(socket, 250, 'EHLO localhost');
    const auth = /^250[ -]AUTH[ =]([^\r\n]+)/im.exec(hello)?.[1]?.toUpperCase().split(/\s+/) ?? [];
    if (auth.includes('PLAIN')) {
      await step(socket, 235, 'AUTH PLAIN ' + base64('\0' + user + '\0' + password));
    } else if (auth.includes('LOGIN')) {
      await step(socket, 334, 'AUTH LOGIN');
      await step(socket, 334, base64(user));
      await step(socket, 235, base64(password));
    } else throw failed();
    await step(socket, 250, 'MAIL FROM:<' + sender + '>');
    await step(socket, 250, 'RCPT TO:<' + message.to + '>');
    await step(socket, 354, 'DATA');
    await step(socket, 250, [
      'Date: ' + new Date().toUTCString(),
      'From: ' + encoded(name) + ' <' + sender + '>',
      'To: <' + message.to + '>',
      'Subject: ' + encoded(message.subject),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64(message.body).match(/.{1,76}/g)?.join('\r\n') ?? '',
      '.',
    ].join('\r\n'));
    await step(socket, 221, 'QUIT');
  } catch {
    throw failed();
  } finally {
    socket?.destroy();
  }
}

export function createMailTransport(enabled: boolean, log: Log, env = process.env): MailTransport | null {
  const host = env.BOTGAME_CITY_MAIL_SMTP_HOST?.trim() || '';
  const user = env.BOTGAME_CITY_MAIL_SMTP_USER?.trim() || '';
  const mode = env.BOTGAME_CITY_MAIL_SMTP_TLS ?? 'starttls';
  const implicit = mode === 'implicit';
  const port = Number(env.BOTGAME_CITY_MAIL_SMTP_PORT ?? (implicit ? 465 : 587));
  const sender = normalizeEmail(env.BOTGAME_CITY_MAIL_FROM);
  const name = env.BOTGAME_CITY_MAIL_FROM_NAME?.trim() || '晴空都';
  const file = env.BOTGAME_CITY_MAIL_SMTP_PASSWORD_FILE;
  let password = env.BOTGAME_CITY_MAIL_SMTP_PASSWORD || '';
  if (enabled && !password && file) {
    try {
      password = readFileSync(file, 'utf8').replace(/[\r\n]+$/, '');
    } catch {
      // 只报告配置项名称，不输出路径。
    }
  }
  const missing = [
    !enabled && 'city.ownerAccounts.mail.enabled',
    !host && 'SMTP_HOST',
    !user && 'SMTP_USER',
    !sender && 'FROM',
    !password && (file ? 'SMTP_PASSWORD_FILE' : 'SMTP_PASSWORD'),
    !implicit && mode !== 'starttls' && 'SMTP_TLS',
    (!Number.isInteger(port) || port < 1 || port > 65535) && 'SMTP_PORT',
    Buffer.byteLength(name) > 45 && 'FROM_NAME',
  ].filter(Boolean);
  if (!sender || missing.length) {
    log('[city:mail] 未配置或无效 ' + missing.join(', '));
    return null;
  }
  log('[city:mail] 已配置');
  return (message) => smtp({ host, port, implicit, user, password, sender, name }, message);
}

/** 与验证码一起在写事务中预扣额度。失败也计费，不重投，避免 DATA 回执丢失时重复发信。 */
export function reserveMail(c: CityService, email: string, signupIpHash: string | null = null, recipientOnly = false): void {
  const now = c.now();
  const day = 86_400_000;
  const start = Math.floor((now + 9 * 3600_000) / day) * day - 9 * 3600_000;
  const { dailyLimit, recipientDailyLimit } = c.ownerAccountsConfig.mail;
  const recipient = c.hmacHex('owner-mail:' + email);
  c.db.run('DELETE FROM owner_mail_usage WHERE sent_at < ?', start - 60_000);
  if (c.db.scalar('SELECT COUNT(*) FROM owner_mail_usage WHERE recipient_hash=? AND sent_at>?', recipient, now - 60_000)) {
    throw new CityError('RATE_LIMITED', '邮件发送过于频繁，请间隔一分钟再试。', 'mail_cooldown');
  }
  if (c.db.scalar('SELECT COUNT(*) FROM owner_mail_usage WHERE recipient_only=0 AND sent_at>=?', start) >= dailyLimit ||
      c.db.scalar('SELECT COUNT(*) FROM owner_mail_usage WHERE recipient_hash=? AND sent_at>=?', recipient, start) >= recipientDailyLimit) {
    throw new CityError('RATE_LIMITED', '今日邮件发送额度已用完，请明天再试。', 'mail_daily_limit');
  }
  c.db.run('INSERT INTO owner_mail_usage(recipient_hash, sent_at, signup_ip_hash, recipient_only) VALUES (?,?,?,?)',
    recipient, now, signupIpHash, Number(recipientOnly));
}

/** 异步交给中继，响应耗时和错误均不暴露地址是否存在。 */
export function dispatchMail(send: MailTransport, message: Mail, log: Log): void {
  void Promise.resolve().then(() => send(message)).catch(() => log('[city:mail] 发送失败'));
}
