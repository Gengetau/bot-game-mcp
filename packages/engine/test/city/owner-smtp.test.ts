import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createMailTransport } from '../../src/city/mail.js';

// 完全替换两个连接入口，不访问 DNS、中继或宿主机的配置。
const mocks = vi.hoisted(() => ({ plain: vi.fn(), tls: vi.fn() }));
vi.mock('node:net', async (original) => ({ ...await original<typeof import('node:net')>(), connect: mocks.plain }));
vi.mock('node:tls', async (original) => ({ ...await original<typeof import('node:tls')>(), connect: mocks.tls }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const address = () => [randomUUID(), 'example.invalid'].join('@');
function relay(mode: string) {
  const lines: string[] = [];
  const transport = createMailTransport(true, (line) => lines.push(line), {
    BOTGAME_CITY_MAIL_SMTP_TLS: mode,
    BOTGAME_CITY_MAIL_SMTP_HOST: 'relay.invalid',
    BOTGAME_CITY_MAIL_SMTP_USER: randomUUID(),
    BOTGAME_CITY_MAIL_SMTP_PASSWORD: randomUUID(),
    BOTGAME_CITY_MAIL_FROM: address(),
  });
  expect(lines).toEqual(['[city:mail] 已配置']);
  return transport!;
}

class Channel extends EventEmitter {
  readonly writes: string[] = [];
  readonly destroy = vi.fn();
  constructor(private readonly replies: string[], greet = true) {
    super();
    if (greet) this.reply('220 ready');
  }
  private reply(text: string) {
    queueMicrotask(() => this.emit('data', Buffer.from(text + '\r\n')));
  }
  write(data: string) {
    this.writes.push(data);
    const reply = this.replies.shift();
    if (reply) this.reply(reply);
  }
}

it.each(['starttls', 'implicit'])('仅在 %s 加密通道认证并发送 UTF-8 纯文本', async (mode) => {
  const implicit = mode === 'implicit';
  const plain = new Channel(['250-relay\r\n250 STARTTLS', '220 upgrade']);
  const tls = new Channel([
    ...(implicit ? ['250 AUTH PLAIN'] : ['250 AUTH LOGIN', '334 user', '334 password']),
    '235 ok', '250 sender', '250 recipient', '354 data', '250 queued', '221 bye',
  ], implicit);
  mocks.plain.mockReturnValue(plain);
  mocks.tls.mockReturnValue(tls);
  const body = '晴空都测试邮件';
  await relay(mode)({ to: address(), subject: '测试', body });
  expect(plain.writes).toEqual(implicit ? [] : ['EHLO localhost\r\n', 'STARTTLS\r\n']);
  expect(mocks.tls.mock.calls[0][0].rejectUnauthorized).toBe(true);
  expect(tls.writes[1].startsWith(implicit ? 'AUTH PLAIN ' : 'AUTH LOGIN')).toBe(true);
  expect(tls.writes.at(-2)).toContain('Content-Type: text/plain; charset=UTF-8');
  expect(tls.writes.at(-2)).toContain(Buffer.from(body).toString('base64'));
  expect(tls.destroy).toHaveBeenCalledOnce();
});

it('缺少 STARTTLS 时不降级也不发送认证信息，慢连接超时关闭', async () => {
  const plain = new Channel(['250 AUTH PLAIN']);
  mocks.plain.mockReturnValue(plain);
  const send = relay('starttls');
  const message = { to: address(), subject: '测试', body: randomUUID() };
  await expect(send(message)).rejects.toThrow('邮件发送失败。');
  expect(plain.writes).toEqual(['EHLO localhost\r\n']);
  expect(mocks.tls).not.toHaveBeenCalled();
  vi.useFakeTimers();
  const stalled = new Channel([], false);
  mocks.plain.mockReturnValue(stalled);
  const timeout = expect(send(message)).rejects.toThrow('邮件发送失败。');
  await vi.advanceTimersByTimeAsync(10_000);
  await timeout;
  expect(stalled.destroy).toHaveBeenCalledOnce();
});
