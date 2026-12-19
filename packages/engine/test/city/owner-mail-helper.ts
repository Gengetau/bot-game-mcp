import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import * as mail from '../../src/city/mail.js';

// 旧 HTTP 回归用例也走完整的两步注册，不依赖宿主机 SMTP 配置。
const codes = new Map<string, string>();
beforeEach(() => {
  vi.spyOn(mail, 'createMailTransport').mockReturnValue(async ({ to, body }) => {
    codes.set(to, body.match(/\d{6}/)?.[0] ?? '');
  });
});
afterEach(() => {
  codes.clear();
  vi.restoreAllMocks();
});

export async function registerWithMail(url: string, init: { headers: Record<string, string>; body: string }) {
  const email = [randomUUID(), 'example.invalid'].join('@');
  const post = (path: string, body: object) =>
    fetch(path, { method: 'POST', headers: init.headers, body: JSON.stringify({ ...body, email }) });
  const start = await post(url, JSON.parse(init.body));
  if (!start.ok) return start;
  await start.json();
  return post(url + '/verify', { code: codes.get(email) });
}
