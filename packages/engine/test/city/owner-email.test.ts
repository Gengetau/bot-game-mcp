import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { sha256 } from '../../src/core/ids.js';
import { SqliteDb } from '../../src/core/sqlite.js';
import { CITY_SCHEMA } from '../../src/city/db.js';
import { mountCity } from '../../src/city/http.js';
import { createCity, generateReferralCode, hashOwnerPassword, OWNER_ACCOUNT_SESSION_COOKIE } from '../../src/city/index.js';
import * as mail from '../../src/city/mail.js';
import { FakeClock } from '../helpers.js';

const minute = 60_000;
const address = (local = randomUUID() as string, domain = 'example.invalid') => [local, domain].join('@');
const password = randomUUID();
const signup = (email = address(), username = '旅客') => ({ email, username, password, confirm_password: password });
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length) cleanups.pop()!();
});

function harness(options: { enabled?: boolean; dailyLimit?: number; recipientDailyLimit?: number; file?: string } = {}) {
  const clock = new FakeClock();
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const c = createCity({
    dbPath: options.file ?? ':memory:', now: clock.now, log, fetchWeather: null,
    ownerPage: { enabled: true, statusCard: false, manage: false },
    ownerAccounts: { enabled: true, mail: {
      enabled: options.enabled ?? true, dailyLimit: options.dailyLimit ?? 150, recipientDailyLimit: options.recipientDailyLimit ?? 5,
    } },
    invites: { enabled: false },
  });
  c.startSync();
  const app = express();
  const sent: mail.Mail[] = [];
  const fake: mail.MailTransport = async (message) => { sent.push(message); };
  vi.spyOn(mail, 'createMailTransport').mockImplementation((enabled) => enabled ? fake : null);
  const unmount = mountCity(app, c, log, { ownerPageEnabled: true, publicPortal: { enabled: true } });
  cleanups.push(() => { unmount(); c.close(); });

  // 直接把内存中的请求交给 Express，既不监听端口也不连接 SMTP。
  function request(path: string, data?: object, cookie = '', site = 'same-origin') {
    return new Promise<{ status: number; body: any; cookie: string }>((resolve, reject) => {
      const req = new IncomingMessage(new Socket());
      const body = data ? JSON.stringify(data) : '';
      req.method = data ? 'POST' : 'GET';
      req.url = path.startsWith('/') ? path : '/city/api/owner/account/' + path;
      req.headers = { host: 'localhost', cookie, 'sec-fetch-site': site,
        ...(data ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}) };
      const res = new ServerResponse(req);
      res.end = ((chunk: Buffer | string) => {
        try {
          const text = String(chunk);
          resolve({ status: res.statusCode, body: text.startsWith('{') ? JSON.parse(text) : text,
            cookie: String(res.getHeader('set-cookie') ?? '').split(';')[0] });
        } catch (e) { reject(e); }
        return res;
      }) as typeof res.end;
      req.push(body);
      req.push(null);
      app(req, res);
    });
  }
  const code = () => {
    const value = sent.at(-1)?.body.match(/\b\d{6}\b/)?.[0];
    if (!value) throw new Error('未收到验证码');
    return value;
  };
  const register = async (email: string) => {
    expect((await request('register', signup(email))).status).toBe(200);
    return request('register/verify', { email, code: code() });
  };
  return { request, register, c, clock, logs, sent, code };
}

it('邮箱规范化，拒绝控制字符、多个 @、显示名、超长和不完整地址', () => {
  expect(mail.normalizeEmail(' ' + address('A.B+C', 'EXAMPLE.INVALID') + ' ')).toBe(address('a.b+c'));
  for (const bad of [null, 1, '', 'x', address(''), address('abc@'), address('x y'), address('x..y'), address('.a'),
    address('a', '-bad.test'), address('a', 'local'), address('a'.repeat(65)), address('a', 'b'.repeat(64) + '.test'),
    address() + '\r\n', '姓名 <' + address() + '>']) expect(mail.normalizeEmail(bad)).toBeNull();
});

it('先暂存，验证后才有账号；旧字段忽略，两种登录可用，重放、跨站和 URL 传码被拒', async () => {
  const h = harness();
  const email = address();
  const start = await h.request('register', { ...signup(email.toUpperCase()), referral_code: randomUUID() });
  expect(start.cookie).toBe('');
  expect(h.c.db.scalar('SELECT COUNT(*) FROM owner_accounts')).toBe(0);
  const code = h.code();
  expect(h.sent[0].to).toBe(email);
  expect(h.sent[0].body).toMatch(/15 分钟.*忽略/);
  expect(h.c.db.get('SELECT password_hash FROM owner_pending_signups')?.password_hash).toMatch(/^scrypt/);
  expect(h.c.db.get('SELECT code_hash FROM owner_email_codes')?.code_hash).not.toBe(code);
  expect((await h.request('register/verify?code=', {})).status).toBe(400);
  expect((await h.request('register/verify', { email, code }, '', 'cross-site')).status).toBe(403);
  const verified = await h.request('register/verify', { email, code });
  expect(verified.status).toBe(201);
  expect(verified.cookie).toContain(OWNER_ACCOUNT_SESSION_COOKIE);
  expect(verified.body.account).toMatchObject({ email, email_verified: true });
  expect(verified.body.account).not.toHaveProperty('referral_code');
  expect((await h.request('register/verify', { email, code })).status).toBe(400);
  for (const username of [email.toUpperCase(), '旅客']) {
    expect((await h.request('login', { username, password })).body.ok).toBe(true);
  }
  h.clock.advance(minute);
  const duplicate = await h.request('register', signup(email, '旅客二'));
  expect(duplicate).toEqual(start);
  expect(h.sent.at(-1)?.body).toContain('已有账号');
  expect(h.c.db.scalar('SELECT COUNT(*) FROM owner_accounts')).toBe(1);
  const log = h.logs.join('\n');
  for (const value of [password, email, code, verified.cookie.split('=')[1]]) expect(log.includes(value)).toBe(false);
});

it('五次错误就锁定，重发限频、旧码失效，15 分钟过期，24 小时释放用户名', async () => {
  const h = harness();
  const email = address();
  const verify = (code: string) => h.request('register/verify', { email, code });
  await h.request('register', signup(email));
  const old = h.code();
  expect((await h.request('register/resend', { email })).body.reason).toBe('mail_cooldown');
  for (let i = 0; i < 5; i++) expect((await verify(String((Number(old) + 1) % 1_000_000).padStart(6, '0'))).status).toBe(400);
  expect((await verify(old)).status).toBe(400);
  h.clock.advance(minute);
  expect((await h.request('register/resend', { email })).status).toBe(200);
  expect((await verify(old)).status).toBe(400);
  h.clock.advance(15 * minute);
  expect((await verify(h.code())).status).toBe(400);
  expect((await h.request('register', signup())).body.reason).toBe('username_taken');
  h.clock.advance(24 * 60 * minute);
  expect((await h.request('register/resend', { email })).body.reason).toBe('signup_expired');
  expect((await h.request('register', signup())).status).toBe(200);
});

it('未完成注册也占 IP 名额，未配邮件时不创建任何记录', async () => {
  const off = harness({ enabled: false });
  expect((await off.request('register', signup())).body.reason).toBe('mail_unavailable');
  for (const table of ['owner_accounts', 'owner_pending_signups', 'owner_mail_usage', 'owner_email_codes']) {
    expect(off.c.db.scalar('SELECT COUNT(*) FROM ' + table)).toBe(0);
  }
  const h = harness();
  for (let i = 0; i < 3; i++) expect((await h.request('register', signup(address(), '游客' + i))).status).toBe(200);
  expect((await h.request('register', signup())).body.reason).toBe('register_ip_daily_limit');
  expect(h.sent).toHaveLength(3);
});

it('收件人与全局预算按 JST 零点重置，跨日仍需间隔一分钟', () => {
  const h = harness({ dailyLimit: 3, recipientDailyLimit: 2 });
  const email = address();
  const send = (to: string) => h.c.commit(() => mail.reserveMail(h.c, to));
  h.clock.t = Date.UTC(2026, 11, 20, 14, 56);
  send(email);
  h.clock.advance(minute);
  send(email);
  h.clock.advance(minute);
  expect(() => send(email)).toThrow(/额度/);
  h.clock.advance(90_000);
  const last = address();
  send(last);
  expect(() => send(address())).toThrow(/额度/);
  h.clock.advance(30_000);
  expect(() => send(last)).toThrow(/一分钟/);
  send(email);
  h.clock.advance(30_000);
  send(last);
});

it('重置请求不枚举；错误码不改密，重置后所有会话失效且必须重新登录', async () => {
  const h = harness();
  const email = address();
  const first = await h.register(email);
  const second = await h.request('login', { username: email, password });
  h.clock.advance(minute);
  const neutral = await h.request('reset', { email: address() });
  expect(h.sent).toHaveLength(1);
  expect(await h.request('reset', { email })).toEqual(neutral);
  expect(await h.request('reset', { email })).toEqual(neutral);
  expect(h.sent).toHaveLength(2);
  const new_password = randomUUID();
  const reset = { email, new_password, code: h.code() };
  expect((await h.request('reset/verify', { ...reset, code: '' })).status).toBe(400);
  expect((await h.request('me', undefined, first.cookie)).status).toBe(200);
  expect((await h.request('reset/verify', reset)).body.ok).toBe(true);
  expect((await h.request('reset/verify', reset)).status).toBe(400);
  for (const { cookie } of [first, second]) expect((await h.request('me', undefined, cookie)).status).toBe(401);
  expect((await h.request('login', { username: email, password })).status).toBe(401);
  expect((await h.request('login', { username: email, password: new_password })).status).toBe(200);
  expect(h.logs.join('').includes(reset.code)).toBe(false);
});

it('未开放兑换时网页只引导邮箱注册，保留独立密钥入口', async () => {
  const h = harness();
  for (const path of ['/city/owner', '/city/welcome', '/city/connect', '/city/connect.txt']) {
    const { body } = await h.request(path);
    expect(path === '/city/connect' ? body.mcp.auth.source : body).toContain('邮箱');
    expect(typeof body === 'string' ? body : JSON.stringify(body)).not.toMatch(/邀请码|兑换码|\/city\/join|QR-/);
  }
  expect((await h.request('/city/api/invite/redeem', {})).status).toBe(404);
});

it('v34 原会话保留，先补邮箱再强制改密，换绑通知原地址，回退和重升保留邮箱', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'mail-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'city.db');
  const prev = { ...CITY_SCHEMA, migrations: CITY_SCHEMA.migrations.slice(0, 34) };
  const db = new SqliteDb(file, prev);
  const id = randomUUID();
  const session = randomUUID();
  const cookie = OWNER_ACCOUNT_SESSION_COOKIE + '=' + session;
  const hash = await hashOwnerPassword(password);
  db.tx(() => {
    db.run(`INSERT INTO owner_accounts(account_id,username,username_norm,password_hash,referral_code,created_at,password_changed_at,must_change_password)
      VALUES (?,?,?,?,?,0,0,1)`, id, '老住客', '老住客', hash, generateReferralCode());
    db.run('INSERT INTO owner_account_sessions(token_hash,account_id,created_at,expires_at) VALUES (?,?,0,?)', sha256(session), id, Number.MAX_SAFE_INTEGER);
  });
  db.close();
  const h = harness({ file });
  expect(h.c.db.userVersion()).toBe(36);
  expect((await h.request('me', undefined, cookie)).body.account.email_verified).toBe(false);
  const login = await h.request('login', { username: '老住客', password });
  expect(login.status).toBe(200);
  expect((await h.request('logout', {}, login.cookie)).status).toBe(200);
  for (const path of ['bots', 'bots/claim', 'bots/test/reset-key', 'bots/test/token', 'password']) {
    expect((await h.request(path, {}, cookie)).body.reason).toBe('email_verification_required');
  }
  const bind = async (email: string) => {
    expect((await h.request('email', { email }, cookie)).status).toBe(200);
    expect((await h.request('email/verify', { email, code: h.code() }, cookie)).status).toBe(200);
  };
  const email = address();
  await bind(email);
  expect((await h.request('bots', {}, cookie)).body.reason).toBe('password_change_required');
  const next = randomUUID();
  expect((await h.request('password', { old_password: password, new_password: next, confirm_password: next }, cookie)).status).toBe(200);
  expect((await h.request('bots', {}, cookie)).body.reason).toBe('key_issuance_disabled');
  h.clock.advance(minute);
  const replacement = address();
  await bind(replacement);
  expect(h.sent.at(-1)).toMatchObject({ to: email, subject: '晴空都邮箱变更提醒' });
  expect((await h.request('login', { username: email, password: next })).status).toBe(401);
  expect((await h.request('login', { username: replacement, password: next })).status).toBe(200);
  cleanups.pop()!();
  const script = fileURLToPath(new URL('../../../../scripts/city-schema-downgrade.mjs', import.meta.url));
  execFileSync(process.execPath, [script, '--db', file, '--to', '35']);
  for (const flags of [['--dry-run'], []]) {
    expect(JSON.parse(execFileSync(process.execPath, [script, '--db', file, '--to', '34', ...flags], { encoding: 'utf8' })))
      .toMatchObject({ from_version: 35, to_version: 34, v35_tables_preserved: true });
  }
  const old = new SqliteDb(file, prev);
  expect(old.userVersion()).toBe(34);
  old.close();
  const up = new SqliteDb(file, CITY_SCHEMA);
  expect(up.get('SELECT email FROM owner_emails')?.email).toBe(replacement);
  up.close();
});

it('配置错误和中继异常只写固定日志，不回显原始错误', async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  expect(mail.createMailTransport(true, log, {})).toBeNull();
  expect(lines[0]).toContain('SMTP_HOST');
  const to = address();
  const body = randomUUID();
  mail.dispatchMail(async () => { throw new Error(to + body); }, { to, body, subject: '测试' }, log);
  await new Promise((resolve) => setImmediate(resolve));
  expect(lines.at(-1)).toBe('[city:mail] 发送失败');
  expect(lines.join('').includes(to)).toBe(false);
  expect(lines.join('').includes(body)).toBe(false);
});
