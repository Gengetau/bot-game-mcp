#!/usr/bin/env node
/**
 * bot-game-mcp 命令行
 *
 *   bot-game-mcp [serve]          启动 HTTP 服务（Streamable HTTP + 旧版 SSE），多个 bot 共享对局
 *   bot-game-mcp stdio            stdio 模式（单客户端，进程内引擎）
 *   bot-game-mcp bridge --url URL --key KEY   把 stdio 客户端桥接到远端 HTTP 引擎
 *   bot-game-mcp simulate <game>  离线模拟一局（随机策略），打印 QQ 风格消息记录
 *   bot-game-mcp gen-key [-n 3]   生成随机密钥
 *   bot-game-mcp init-config      生成示例配置 botgame.config.json
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig, resolveAuth } from './config.js';
import { openCityDb } from './city/db.js';
import {
  assertOwnerAccountsDbFileReady,
  cliListOwnerAccounts,
  cliResetOwnerAccountPassword,
  cliSetOwnerAccountDisabled,
} from './city/owner-accounts.js';
import { InviteStore, invitePolicyFromConfig, type InviteStatus } from './mcp/invites.js';
import { startAdminServer } from './server/admin.js';
import { startBridge } from './server/bridge.js';
import { startHttpServer } from './server/http.js';
import { createAssets, createRuntime } from './server/runtime.js';
import { startStdioServer } from './server/stdio.js';
import { directoryLibrary, packAssets, packWarnings, parsePack } from './games/jubensha/index.js';
import { localAssets } from './core/assets.js';
import { simulate } from './sim/simulate.js';
import { VERSION } from './version.js';

const HELP = `bot-game-mcp ${VERSION} —— QQ 群桌游引擎（MCP 服务器）

用法：
  bot-game-mcp [serve] [--config 文件] [--host 地址] [--port 端口] [--state 文件|--no-state]
  bot-game-mcp stdio   [--config 文件] [--state 文件|--no-state] [--agent-id QQ号 --agent-name 昵称]
  bot-game-mcp bridge  --url http://主机:7700/mcp [--key 密钥]
  bot-game-mcp simulate <werewolf|undercover|liars_dice|number_bomb|sealed_auction|color_chain|bluff_tavern|holdem> [--players 9] [--humans 0]
                       [--seed 42] [--options '{"win_mode":"all"}'] [--afk 0.1] [--cq]
                       [--scripts <剧本目录>]（剧本杀用）
  bot-game-mcp check-script <剧本.json> [...] [--assets <图片目录> | --config 文件]
                       校验剧本杀数据包；给了图片目录或配置了云盘时，再检查图片是否都在
  bot-game-mcp invites create --count N [--days D] [--label 文本] [--config 文件] [--json]
                       生成一批一次性晴空都邀请码（明文仅打印这一次，磁盘只存 SHA-256）
  bot-game-mcp invites list [--batch 批次号] [--status all|active|used|expired|revoked] [--config 文件] [--json]
                       查看邀请码状态统计与列表（不含明文码）
  bot-game-mcp invites revoke <batch_id|code> [--config 文件] [--json]
                       按批次号或单个邀请码作废未使用的邀请码
  bot-game-mcp owner-accounts list [--config 文件 | --db city.db] [--json]
                       列出晴空都主人账号（不含密码哈希）
  bot-game-mcp owner-accounts disable <username> [--config 文件 | --db city.db] [--json]
                       禁用主人账号并立即撤销其账号会话（名下 bot 密钥不动）
  bot-game-mcp owner-accounts enable <username> [--config 文件 | --db city.db] [--json]
                       重新启用已禁用的主人账号
  bot-game-mcp owner-accounts reset-password <username> [--config 文件 | --db city.db] [--json]
                       重置主人账号密码为一次性临时密码（登录后必须修改）
  bot-game-mcp gen-key [-n 3]
  bot-game-mcp init-config [--force]

环境变量：BOTGAME_CONFIG BOTGAME_HOST BOTGAME_PORT BOTGAME_STATE_FILE BOTGAME_AUTH_MODE
          BOTGAME_ADMIN_KEY BOTGAME_AGENT_ID BOTGAME_AGENT_NAME（stdio 身份） BOTGAME_CITY_INVITES
          BOTGAME_CITY_OWNER_PAGE BOTGAME_CITY_OWNER_ACCOUNTS
代码裁判（OneBot v11）在另一个包：bot-game-mcp-referee-onebot（命令 bot-game-referee）
文档：README.md / docs/`;

const EXAMPLE_CONFIG = {
  host: '127.0.0.1',
  port: 7700,
  path: '/mcp',
  legacySse: true,
  publicApi: true,
  stateFile: './data/botgame-state.json',
  auth: {
    mode: 'keys',
    adminKeys: ['<运行 bot-game-mcp gen-key 生成>'],
    agents: [
      { key: '<密钥1>', id: '<裁判bot的QQ号>', name: '小克' },
      { key: '<密钥2>', id: '<bot2的QQ号>', name: 'Mio' },
    ],
  },
  refereeStaleSeconds: 120,
};

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      config: { type: 'string', short: 'c' },
      host: { type: 'string' },
      port: { type: 'string', short: 'p' },
      state: { type: 'string' },
      'no-state': { type: 'boolean' },
      'agent-id': { type: 'string' },
      'agent-name': { type: 'string' },
      url: { type: 'string' },
      key: { type: 'string', short: 'k' },
      players: { type: 'string' },
      humans: { type: 'string' },
      seed: { type: 'string' },
      options: { type: 'string' },
      afk: { type: 'string' },
      scripts: { type: 'string' },
      assets: { type: 'string' },
      cq: { type: 'boolean' },
      n: { type: 'string', short: 'n' },
      count: { type: 'string' },
      days: { type: 'string' },
      label: { type: 'string' },
      batch: { type: 'string' },
      status: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string) : undefined);
  const cmd = positionals[0] ?? 'serve';

  if (values.help) return void console.log(HELP);
  if (values.version) return void console.log(VERSION);

  const configFor = () => {
    const cfg = loadConfig(str('config'));
    if (str('host')) cfg.host = str('host')!;
    if (str('port')) cfg.port = Number(str('port'));
    if (str('state')) cfg.stateFile = str('state')!;
    if (values['no-state']) cfg.stateFile = null;
    return cfg;
  };

  switch (cmd) {
    case 'serve':
    case 'http': {
      const rt = createRuntime(configFor());
      const handle = await startHttpServer(rt);
      console.error(`[bot-game-mcp] v${VERSION} 已启动`);
      console.error(`  Streamable HTTP : ${handle.url}`);
      if (rt.config.legacySse) console.error(`  旧版 SSE        : ${handle.url.replace(rt.config.path, '/sse')}`);
      console.error(`  认证模式        : ${rt.auth.mode}${rt.auth.mode === 'keys' ? `（${rt.auth.auth.agents.length} 个 agent 密钥）` : '（agent 用 login 工具认领身份）'}`);
      console.error(`  存档            : ${rt.config.stateFile ?? '（仅内存）'}`);
      const admin = await startAdminServer(rt, (m) => console.error(m));
      if (admin) console.error(`  管理页          : ${admin.url}（只该在内网访问）`);
      const stop = async () => {
        await admin?.close();
        await handle.close();
        rt.close();
        process.exit(0);
      };
      process.on('SIGINT', () => void stop());
      process.on('SIGTERM', () => void stop());
      return;
    }
    case 'stdio': {
      const env = { ...process.env };
      if (str('agent-id')) env.BOTGAME_AGENT_ID = str('agent-id');
      if (str('agent-name')) env.BOTGAME_AGENT_NAME = str('agent-name');
      const rt = createRuntime(configFor());
      await startStdioServer(rt, env);
      const stop = () => {
        rt.close();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }
    case 'bridge': {
      const url = str('url') ?? process.env.BOTGAME_URL;
      if (!url) throw new Error('bridge 需要 --url（例如 http://127.0.0.1:7700/mcp）');
      await startBridge({ url, key: str('key') ?? process.env.BOTGAME_KEY });
      process.stderr.write(`[bot-game-mcp] bridge 已连接 ${url}\n`);
      return;
    }
    case 'simulate':
    case 'sim': {
      const type = positionals[1];
      if (!type) throw new Error('用法：bot-game-mcp simulate <game> [--players N]');
      const players = Number(str('players') ?? (type.startsWith('were') || type === '狼人杀' ? 9 : 6));
      const res = await simulate({
        type,
        players,
        humans: Number(str('humans') ?? 0),
        seed: str('seed'),
        options: str('options') ? JSON.parse(str('options')!) : undefined,
        afk: str('afk') ? Number(str('afk')) : undefined,
        format: values.cq ? 'cq' : 'text',
        ...(str('scripts') ? { scripts: directoryLibrary(str('scripts')!) } : {}),
      });
      process.exitCode = res.status === 'ended' ? 0 : 1;
      return;
    }
    case 'check-script': {
      const files = positionals.slice(1);
      if (files.length === 0) throw new Error('用法：bot-game-mcp check-script <剧本.json> [...]');
      let bad = 0;
      const store = str('assets') ? localAssets(str('assets')!) : str('config') ? createAssets(loadConfig(str('config')), () => {}) : undefined;
      for (const f of files) {
        try {
          const p = parsePack(JSON.parse(readFileSync(f, 'utf8')), f);
          const chars = JSON.stringify(p).length;
          console.log(
            `✅ ${f}：《${p.title}》id=${p.id}，${p.players} 人，${p.acts.length} 幕，凶手 ${p.culprits.join('、')}，约 ${chars} 字符` +
              (p.images.length ? `，${p.images.length} 张图` : '') +
              (p.clues.length ? `，${p.clues.length} 张线索卡（${p.locations.length} 个地点，每人 ${p.search.points} 点）` : '') +
              (p.questionnaire.length ? `，问卷 ${p.questionnaire.length} 题` : ''),
          );
          for (const w of packWarnings(p)) console.log(`⚠️ ${f}：${w}`);
          if (store && p.images.length) {
            const missing: string[] = [];
            for (const a of packAssets(p)) if (!(await store.exists(a))) missing.push(a);
            if (missing.length) {
              bad++;
              console.log(`❌ ${f}：素材库里缺 ${missing.length} 张图：${missing.join('、')}`);
            } else console.log(`✅ ${f}：图片都在`);
          } else if (p.images.length) console.log(`   （没给 --assets 或 --config，未检查图片文件是否存在）`);
        } catch (e) {
          bad++;
          console.log(`❌ ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      process.exitCode = bad ? 1 : 0;
      return;
    }
    case 'invites': {
      const sub = positionals[1];
      const cfg = configFor();
      const auth = resolveAuth(cfg);
      const inviteStore = new InviteStore(auth.invitesFile, invitePolicyFromConfig(cfg));
      const asJson = Boolean(values.json);
      if (sub === 'create') {
        const rawCount = str('count') ?? str('n');
        if (!rawCount) throw new Error('用法：bot-game-mcp invites create --count N [--days D] [--label 文本] [--config 文件]');
        if (!/^\d+$/.test(rawCount)) throw new Error('--count 必须是正整数');
        const count = Number(rawCount);
        const rawDays = str('days');
        let days: number | undefined;
        if (rawDays !== undefined) {
          if (!/^\d+$/.test(rawDays)) throw new Error('--days 必须是正整数');
          days = Number(rawDays);
        }
        const res = inviteStore.create({
          count,
          ...(days !== undefined ? { days } : {}),
          ...(str('label') !== undefined ? { label: str('label') } : {}),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `批次：${res.batch_id}（共 ${res.count} 个，有效期 ${res.days} 天，到期 ${new Date(res.expires_at).toISOString()}${res.label ? `，备注：${res.label}` : ''}）`,
          );
          for (const code of res.codes) console.log(code);
          console.error('提示：明文邀请码只显示这一次，磁盘只存 SHA-256 哈希，请妥善保存后逐一分发。');
        }
        return;
      }
      if (sub === 'list') {
        const rawStatus = str('status') ?? 'all';
        const allowedStatuses = new Set(['all', 'active', 'used', 'expired', 'revoked']);
        if (!allowedStatuses.has(rawStatus)) {
          throw new Error('--status 只能是 all、active、used、expired 或 revoked');
        }
        const res = inviteStore.list({
          ...(str('batch') ? { batchId: str('batch') } : {}),
          status: rawStatus as InviteStatus | 'all',
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          const s = res.summary;
          console.log(
            `邀请码统计：共 ${s.total} 个（有效未用 ${s.active}/${s.active_unused_limit}，已用 ${s.used}，过期 ${s.expired}，作废 ${s.revoked}；今日晴空都时间（UTC+9）兑换 ${s.redeemed_today_jst}/${s.daily_redemption_limit}）`,
          );
          for (const item of res.invites) {
            const parts = [
              item.batch_id,
              item.code_id,
              item.status.padEnd(7, ' '),
              `到期=${new Date(item.expires_at).toISOString()}`,
              ...(item.used_identity_id ? [`身份=${item.used_identity_id}`] : []),
              ...(item.label ? [`备注=${item.label}`] : []),
            ];
            console.log(`  ${parts.join('  ')}`);
          }
        }
        return;
      }
      if (sub === 'revoke') {
        const target = positionals[2];
        if (!target) throw new Error('用法：bot-game-mcp invites revoke <batch_id|code> [--config 文件]');
        const res = inviteStore.revoke(target);
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else if (res.kind === 'code') {
          if (res.revoked > 0) console.log('已作废 1 个未使用的邀请码。');
          else if (res.already === 'used') console.log('该邀请码已被使用，无法作废。');
          else console.log('该邀请码此前已作废。');
        } else if (res.kind === 'batch') {
          console.log(`批次 ${target}：已作废 ${res.revoked} 个未使用的邀请码。`);
        } else {
          console.error('未找到匹配的批次或邀请码。');
          process.exitCode = 1;
        }
        return;
      }
      throw new Error(
        '用法：\n  bot-game-mcp invites create --count N [--days D] [--label 文本]\n  bot-game-mcp invites list [--batch ID] [--status all|active|used|expired|revoked]\n  bot-game-mcp invites revoke <batch_id|code>',
      );
    }
    case 'owner-accounts': {
      const sub = positionals[1];
      const dbPath = str('db') ?? configFor().city.dbFile;
      const asJson = Boolean(values.json);
      if (!sub || !['list', 'disable', 'enable', 'reset-password'].includes(sub)) {
        throw new Error(
          '用法：\n  bot-game-mcp owner-accounts list [--config 文件 | --db city.db] [--json]\n  bot-game-mcp owner-accounts disable <username> [--config 文件 | --db city.db] [--json]\n  bot-game-mcp owner-accounts enable <username> [--config 文件 | --db city.db] [--json]\n  bot-game-mcp owner-accounts reset-password <username> [--config 文件 | --db city.db] [--json]',
        );
      }
      if (!existsSync(dbPath)) {
        throw new Error(`城市数据库不存在：${dbPath}`);
      }
      // 打开前先只读核对 schema >= v15，避免对未升级的旧库误跑 CLI 时被 openCityDb 自动迁移
      assertOwnerAccountsDbFileReady(dbPath);
      const db = openCityDb(dbPath);
      try {
        if (sub === 'list') {
          const accounts = cliListOwnerAccounts(db);
          if (asJson) {
            console.log(JSON.stringify({ total: accounts.length, accounts }, null, 2));
          } else {
            console.log(`主人账号：共 ${accounts.length} 个`);
            for (const a of accounts) {
              const status = a.disabled ? '已禁用' : a.must_change_password ? '待改密' : '正常';
              const parts = [
                a.account_id,
                a.username,
                status,
                `bot=${a.bot_count}`,
                `邀请=${a.referred_count}`,
                `邀请码=${a.referral_code}`,
                `创建=${new Date(a.created_at).toISOString()}`,
              ];
              console.log(`  ${parts.join('  ')}`);
            }
          }
          return;
        }
        const username = positionals[2];
        if (!username) {
          throw new Error(`用法：bot-game-mcp owner-accounts ${sub} <username> [--config 文件 | --db city.db]`);
        }
        if (sub === 'disable' || sub === 'enable') {
          const res = cliSetOwnerAccountDisabled(db, username, sub === 'disable');
          if (asJson) {
            console.log(JSON.stringify(res, null, 2));
          } else if (sub === 'disable') {
            console.log(
              `已禁用账号 ${res.username}（${res.account_id}），已撤销 ${res.revoked_sessions} 个账号会话（名下 bot 的密钥未改动）。`,
            );
          } else {
            console.log(`已重新启用账号 ${res.username}（${res.account_id}）。`);
          }
          return;
        }
        const res = await cliResetOwnerAccountPassword(db, username);
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`已重置账号 ${res.username}（${res.account_id}）的密码（已撤销 ${res.revoked_sessions} 个既有会话）。`);
          console.log(`一次性临时密码：${res.temporary_password}`);
          console.error('提示：临时密码仅打印这一次，请私下转交主人；登录后系统会强制要求立即修改密码。');
        }
        return;
      } finally {
        db.close();
      }
    }
    case 'gen-key': {
      const n = Math.max(1, Math.min(50, Number(str('n') ?? 1)));
      for (let i = 0; i < n; i++) console.log(`bgk_${randomBytes(24).toString('base64url')}`);
      return;
    }
    case 'init-config': {
      const file = str('config') ?? 'botgame.config.json';
      if (existsSync(file) && !values.force) throw new Error(`${file} 已存在（加 --force 覆盖）`);
      const cfg = structuredClone(EXAMPLE_CONFIG);
      cfg.auth.adminKeys = [`bgk_${randomBytes(24).toString('base64url')}`];
      cfg.auth.agents = cfg.auth.agents.map((a) => ({ ...a, key: `bgk_${randomBytes(24).toString('base64url')}` }));
      writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
      console.log(`已生成 ${file}：请把 agents 里的 QQ 号/昵称改成你的 bot，并把各自的 key 配到对应 agent 的 MCP 客户端里。`);
      return;
    }
    default:
      console.error(HELP);
      process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`❌ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
