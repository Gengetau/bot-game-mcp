import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { makeCity } from './helpers.js';
import { CITY_ACTION_DOCS } from '../../src/city/action-docs.js';
import { ACTION_REGISTRY } from '../../src/city/action-registry.js';
import { CITY_HTTP_STATUS, CityError } from '../../src/city/errors.js';
import { INBOX_ITEM_KINDS } from '../../src/city/inbox.js';
import { OWNER_NOTIFY_KINDS, ownerFullView, recordExternalActionOutcome } from '../../src/city/owner-page.js';
import {
  actionDisplay, actionText, inboxText, ledgerLabel, ledgerText, notifyText, ownerText, reasonText, statusText,
} from '../../src/city/owner-text.js';

const city = fileURLToPath(new URL('../../src/city/', import.meta.url));

describe('主人页中文摘要', () => {
  it('动作注册表、动作文档、错误信封、信箱与通知均有中文文案', () => {
    const actions = new Set([...ACTION_REGISTRY.keys(), ...CITY_ACTION_DOCS.map(d => d.type)]);
    for (const type of actions) expect(ownerText(actionText, type), type).toMatch(/\p{Script=Han}/u);
    for (const kind of INBOX_ITEM_KINDS) expect(ownerText(inboxText, kind), kind).toBeTruthy();
    for (const kind of OWNER_NOTIFY_KINDS) expect(ownerText(notifyText, kind), kind).toBeTruthy();
    for (const code of Object.keys(CITY_HTTP_STATUS)) expect(ownerText(reasonText, code.toLowerCase()), code).toBeTruthy();
    const hints = readFileSync(join(city, 'errors.ts'), 'utf8');
    for (const [, reason] of hints.matchAll(/case '([a-z0-9_]+)'/g)) expect(ownerText(reasonText, reason), reason).toBeTruthy();
    expect(ownerText(statusText, 'completed', 'ja')).toBe('已完成');
    expect(ownerText(statusText, 'pending', 'en')).toBe('等待处理');
  });

  it('从记账调用的第三个参数取全集，新种类或改用动态表达式都需要核对', () => {
    const kinds = new Set<string>();
    for (const file of readdirSync(city, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const source = readFileSync(join(city, file), 'utf8');
      if (!/\bledger\s*\(/.test(source)) continue;
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
      function visit(node: ts.Node) {
        if (ts.isCallExpression(node) && node.expression.getText(tree).split('.').pop() === 'ledger') {
          const kind = node.arguments[2];
          expect(kind && ts.isStringLiteralLike(kind), file + ': ' + kind?.getText(tree)).toBe(true);
          if (kind && ts.isStringLiteralLike(kind)) kinds.add(kind.text);
        }
        ts.forEachChild(node, visit);
      }
      visit(tree);
    }
    expect([...kinds].sort()).toEqual(Object.keys(ledgerText).sort());
    for (const kind of kinds) expect(ownerText(ledgerText, kind), kind).toMatch(/\p{Script=Han}/u);
    expect(ledgerLabel('purchase', 'hot_red_bean_soup')).toBe('购物 · 热红豆汤');
    expect(ledgerLabel('fare', '电车')).toBe('车费 · 电车');
    expect(ledgerLabel('grant', 'grant')).toBe('入城补助');
    expect(ledgerLabel('constructor', 'new_code')).toBe('其他收支');
  });

  it('使用已经过滤的历史摘要，保留居民原话，不展开未投影字段或失败动作的目标', () => {
    const off = { enabled: false };
    const t = makeCity({
      ownerPage: { enabled: true, manage: false, statusCard: false }, capabilityRegistry: { enabled: true },
      law: { enabled: false, autoEnforce: false }, housing: off, inbox: off, notices: off, calendar: off,
      finance: off, jobs: off, activities: off, craft: off, ugc: off, ownerAccounts: off,
    });
    try {
      const bot = t.bot('阿晴');
      const peer = t.bot('小雨');
      const actions = [
        { type: 'go_home' }, { type: 'buy', sku: 'hot_red_bean_soup', qty: 2 },
        { type: 'travel', to: 'kumominato:muginohi' }, { type: 'consume', item: 'hot_corn_soup' },
        { type: 'give', to: peer.id, item: 'cookie' }, { type: 'offer', to: peer.id },
        { type: 'write_letter', to: peer.id, body: '不在摘要里' },
        { type: 'say', text: 'go_home 「原话」 <b>' }, { type: 'leave_note', text: '不可恢复的便签' },
        { type: 'talk_npc', text: '不在摘要里' },
      ];
      for (const action of actions) {
        recordExternalActionOutcome(t.c, bot.id, t.c.id('req'), action, { ok: true, at: t.clock.t });
      }
      recordExternalActionOutcome(t.c, bot.id, t.c.id('req'), { type: 'buy', sku: 'coffee' }, {
        ok: false, error: new CityError('PRECONDITION_FAILED', '钱不够。', 'insufficient_funds'), at: t.clock.t,
      });
      const view = ownerFullView(t.c, {
        kind: 'session', identity: { id: bot.id, name: bot.name }, resident: t.c.mustResident(bot.id),
        principal: null, keyFingerprint: '', tokenHash: '',
      });
      expect(view).toMatchObject({ housing_enabled: false, activities_enabled: false });
      for (const key of ['inbox', 'law_enabled', 'manage_enabled']) expect(view).not.toHaveProperty(key);
      const rows = view.recent_actions as Array<{ display_summary: string; display_status: string }>;
      expect(rows.map(a => a.display_summary)).toEqual(expect.arrayContaining([
        '回家', '买了热红豆汤 ×2', '前往云港·麦之灯', '喝了热玉米浓汤', '送给小雨曲奇',
        '向小雨提出交易', '给小雨寄信', '说话「go_home 「原话」 <b>」', '留下门前便签',
      ]));
      expect(rows).toContainEqual(expect.objectContaining({
        summary: 'buy coffee', display_summary: '购买咖啡', display_status: '失败 · 余额不足',
      }));
      expect(JSON.stringify(rows)).not.toMatch(/不在摘要里|不可恢复的便签/);
    } finally {
      t.c.close();
    }
  });

  it('不解析失败动作的交往对象，也不把未知代码当成正文', () => {
    const empty = () => undefined;
    const names = { item: empty, activity: empty, place: empty, peer: () => { throw Error('不应查询'); } };
    expect(actionDisplay({ action_type: 'give', summary: 'give → unknown cookie', ok: false, error_code: 'NOT_FOUND' }, names))
      .toEqual({ display_summary: '送给对方曲奇', display_status: '失败 · 找不到相关记录' });
    expect(actionDisplay({ action_type: '__proto__', summary: 'raw', ok: false, reason: 'new_reason' }, names))
      .toEqual({ display_summary: '其他活动', display_status: '失败 · 暂时没能完成' });
  });
});

// 执行真实前端模块，最小 DOM 只实现本测试用到的纯文本与显隐操作。
class ElementStub {
  hidden = false;
  title = '';
  textContent = '';
  children: ElementStub[] = [];
  classList = { add() {}, remove() {} };
  get firstChild() { return this.children[0]; }
  removeChild() { this.children.shift(); }
  appendChild(child: ElementStub) { this.children.push(child); }
  setAttribute() {}
  value = '';
  listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
  addEventListener(name: string, fn: (event: { preventDefault(): void }) => Promise<void>) { this.listeners.set(name, fn); }
  text(): string { return this.textContent + this.children.map(c => c.text()).join(''); }
}

function page(fetch: (path: string) => Promise<Response>) {
  const nodes = new Map<string, ElementStub>();
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new ElementStub());
    return nodes.get(id)!;
  };
  const script = readFileSync(new URL('../../city/owner.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../city/owner.html', import.meta.url), 'utf8');
  const { init, loadDashboard } = runInNewContext(script.replace('export {};', '').replace('void init();', '({ init, loadDashboard })'), {
    fetch, AbortSignal, Error, window: { location: { origin: '' } },
    document: {
      getElementById: (id: string) => html.includes(`id="${id}"`) ? get(id) : null,
      createElement: () => new ElementStub(), createTextNode: () => new ElementStub(),
    },
  }) as { init: () => Promise<void>; loadDashboard: () => Promise<boolean> };
  return { get, load: loadDashboard, init };
}

it('刷新跳过未开的服务，未知代码仅作标题，未开放的动态不会反复请求', async () => {
  const requests: string[] = [];
  const { get, load } = page(async path => {
    requests.push(path);
    return path.endsWith('/view') ? Response.json({
      entered: true, housing_enabled: false, activities_enabled: false,
      recent_actions: [{ action_type: 'new_action', summary: 'new_action', display_summary: '其他活动', ok: true }],
      recent_ledger: [{ kind: 'new_kind', label: 'new_kind', display_label: '其他收支', delta_yen: 1 }],
    }) : Response.json({ error: 'NOT_FOUND', message: '没有这个接口。' }, { status: 404 });
  });
  await load();
  await load();
  expect(requests).toEqual(['/city/api/owner/view', '/city/api/owner/notify', '/city/api/owner/view']);
  for (const id of ['manage-section', 'report-section', 'inbox-section', 'error-banner']) expect(get(id).hidden, id).toBe(true);
  for (const id of ['residence-box', 'running-activity-box', 'notify-list']) expect(get(id).text(), id).toBe('这项服务暂未开放。');
  expect(get('actions-list').text()).not.toContain('new_action');
  expect(get('ledger-list').text()).not.toContain('new_kind');
  expect(JSON.stringify(get('actions-list'))).toContain('"title":"new_action"');
  expect(JSON.stringify(get('ledger-list'))).toContain('"title":"new_kind"');
});

it('故障和断网可以重试，恢复后正常展示动态', async () => {
  let times = 0;
  const { get, load } = page(async path => {
    if (path.endsWith('/view')) return Response.json({ entered: true, law_enabled: true });
    if (++times === 1) return new Response('', { status: 503 });
    if (times === 2) throw new TypeError('fetch failed');
    if (times === 3) throw Object.assign(new Error(), { name: 'TimeoutError' });
    return Response.json({ notifications: [{ kind: 'chat', display_kind: '有人说话', summary: '原话' }] });
  });
  await load();
  expect(get('report-section').hidden).toBe(false);
  expect(get('notify-list').text()).toContain('服务出现故障');
  await load();
  expect(get('notify-list').text()).toContain('网络连接失败');
  await load();
  expect(get('notify-list').text()).toContain('请求超时');
  await load();
  expect(get('notify-list').text()).toContain('有人说话');
  expect(get('notify-list').text()).toContain('原话');
});

it('开关运行中关闭时收起举报区，举报对象失效则保留具体提示', async () => {
  let posts = 0;
  const { get, init } = page(async path => {
    if (path.endsWith('/session')) return Response.json({ logged_in: true });
    if (path.endsWith('/view')) return Response.json({ entered: true, law_enabled: true });
    if (path.endsWith('/notify')) return Response.json({ notifications: [] });
    expect(path).toBe('/city/api/owner/cases');
    return Response.json(++posts === 1
      ? { reason: 'no_such_report_target', message: '找不到举报对象。' }
      : { reason: 'not_found', error: 'NOT_FOUND', message: '没有这个接口。' }, { status: 404 });
  });
  await init();
  get('report-target-id').value = '示例';
  const submit = () => get('report-form').listeners.get('submit')!({ preventDefault() {} });
  await submit();
  expect(get('error-banner').text()).toBe('找不到举报对象。');
  await submit();
  expect(get('report-section').hidden).toBe(true);
  expect(get('status-banner').text()).toBe('这项服务暂未开放。');
  expect(get('error-banner').hidden).toBe(true);
  await submit();
  expect(posts).toBe(2);
});
