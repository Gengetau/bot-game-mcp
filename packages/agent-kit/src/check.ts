#!/usr/bin/env node
/**
 * bot-game-check：接入前的连通性自检。
 *  - 默认模式（桌游）：连接引擎，确认密钥对应的身份（whoami），列出本群对局（list_games）。
 *  - --city 模式（晴空都，默认纯只读无副作用）：连接引擎，whoami → world_view(format="json") →
 *    world_query(route)；绝不调 enter_world / leave_world，不建居民、不发钱、不踢已在线居民。
 *  - --city --enter [--name 名字]：额外演练进出城（enter_world → world_view → leave_world）。
 *
 *   bot-game-check --url https://主机/mcp --key 密钥 [--group 群号]
 *   bot-game-check --city --url https://主机/mcp/city --key 密钥 [--enter [--name 名字]]
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BotGameClient, ToolError, parseToolErrorText } from './index.js';

export interface CheckIo {
  log: (s: string) => void;
  error: (s: string) => void;
}

const HELP = `bot-game-check —— bot-game-mcp 接入自检

用法：
  桌游自检：bot-game-check --url https://主机/mcp --key 密钥 [--group 群号]
  晴空都只读自检：bot-game-check --city --url https://主机/mcp/city --key 密钥
  晴空都进出城自检：bot-game-check --city --enter [--name 显示名] --url https://主机/mcp/city --key 密钥

环境变量：BOTGAME_URL BOTGAME_KEY BOTGAME_GROUP

选项：
  --city         晴空都城市世界自检。默认纯只读无副作用（whoami → world_view → world_query route），
                 不会新建居民或发放启动资金，也不会调用 leave_world 把已在线的常驻实例踢下线。
  --enter        仅配合 --city 使用：演练 enter_world → world_view → leave_world 进出城闭环。
  --name <名称>  仅配合 --city --enter 使用：首次进城时使用的显示名（不填则使用密钥登记昵称）。
  --group <群号> 桌游模式筛选指定群的对局。
  -h, --help     显示本帮助。`;

export async function runCheck(
  argv: string[],
  io: CheckIo = { log: (s) => console.log(s), error: (s) => console.error(s) },
): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    strict: false,
    options: {
      url: { type: 'string' },
      key: { type: 'string' },
      group: { type: 'string' },
      city: { type: 'boolean' },
      enter: { type: 'boolean' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string) : undefined);
  if (values.help) {
    io.log(HELP);
    return 0;
  }
  if (values.enter && !values.city) {
    io.error('❌ --enter 只能配合 --city 使用（用于测试进出晴空都）');
    return 2;
  }

  const url = str('url') ?? process.env.BOTGAME_URL;
  const key = str('key') ?? process.env.BOTGAME_KEY;
  const group = str('group') ?? process.env.BOTGAME_GROUP;
  const name = str('name');
  if (!url) {
    io.error('❌ 需要 --url（引擎的 MCP 地址，例如 https://主机/mcp 或 https://主机/mcp/city）');
    return 2;
  }
  if (!key) io.error('⚠️ 没有 --key：只有 open 模式的引擎能连上，keys 模式会被拒绝');

  let client: BotGameClient;
  try {
    client = await BotGameClient.connect({ url, key, clientName: 'bot-game-check' });
    io.log(`✅ 已连接 ${url}`);
  } catch (e) {
    io.error(`❌ 连不上引擎：${e instanceof Error ? e.message : String(e)}`);
    io.error('   检查：地址是否以 /mcp 或 /mcp/city 结尾、主机是否已开放隧道、密钥是否正确（401/403 多半是密钥问题）');
    return 1;
  }

  try {
    const who = await client.whoami();
    const id = who.identity ?? who;
    io.log(`✅ whoami 身份：${id.name ?? '?'}(${id.id ?? '?'})${id.admin ? '，管理员' : ''}${who.scope ? `，范围 ${who.scope}` : ''}`);
    if (!id.id) io.log('   引擎没有返回身份：可能是 open 模式，agent 需要先调用 login 认领身份');

    if (values.city) {
      if (values.enter) {
        const entered = await client.call<Record<string, any>>('enter_world', {
          world_id: 'city',
          format: 'json',
          ...(name ? { name } : {}),
        });
        const residentName = entered.me?.name ?? name ?? '?';
        const residentId = entered.resident_id ?? entered.me?.id ?? '?';
        io.log(
          `✅ enter_world：${residentName}(${residentId})${entered.created ? `，首次入城（启动金 ${Number(entered.granted_yen ?? 0).toLocaleString('en-US')} 空币）` : '，已进城'}`,
        );

        const view = await client.call<Record<string, any>>('world_view', { format: 'json' });
        const placeLabel = view.here?.place?.name ?? view.location?.place ?? (view.location?.in_transit ? '在路上' : '未知');
        io.log(`✅ world_view：位置 ${placeLabel}，可执行 ${Array.isArray(view.can) ? view.can.length : 0} 类动作`);

        await client.call('leave_world', {});
        io.log('✅ leave_world：已离城');
        io.log('晴空都进出城自检通过。');
      } else {
        // 默认 --city 严守纯只读：只调 world_view 与 world_query(route)，绝不调 enter_world / leave_world
        const view = await client.call<Record<string, any>>('world_view', { format: 'json' });
        const inCity = view.in_city ?? view.me?.in_city ?? true;
        if (!inCity) {
          const lp =
            typeof view.last_place === 'string'
              ? view.last_place
              : (view.last_place?.name ?? view.last_place?.id ?? '');
          const lastPlace = lp ? `（上次位置：${lp}）` : '';
          io.log(`✅ world_view（只读）：当前不在城里${lastPlace}，未新建居民、未改动状态`);
        } else {
          const placeLabel = view.here?.place?.name ?? view.location?.place ?? (view.location?.in_transit ? '在路上' : '未知');
          const yen = typeof view.wallet?.yen === 'number' ? `，钱包 ${view.wallet.yen.toLocaleString('en-US')} 空币` : '';
          io.log(`✅ world_view（只读）：居民 ${view.me?.name ?? '?'} 当前在城（${placeLabel}${yen}）`);
        }

        const route = await client.call<Record<string, any>>('world_query', {
          world_id: 'city',
          what: 'route',
          from: 'ryokogai:station',
          to: 'ryokogai:kissa-tomoshibi',
        });
        io.log(
          `✅ world_query(route)：ryokogai:station → ryokogai:kissa-tomoshibi（约 ${route.minutes ?? '?'} 分钟，票价 ${Number(route.fare_yen ?? 0).toLocaleString('en-US')} 空币）`,
        );
        io.log('晴空都只读自检通过（未调用 enter_world / leave_world，无副作用）。如需演练进出城，请加 --enter。');
      }
      await client.close();
      return 0;
    }

    const r = await client.listGames(group);
    const games: any[] = r.games ?? [];
    if (games.length === 0) io.log(`✅ ${group ? `群 ${group} ` : ''}现在没有对局（正常；开房后这里会出现）`);
    for (const g of games) {
      io.log(`✅ 对局 ${g.game_id}：${g.name}，${g.status === 'lobby' ? '报名中' : g.status === 'running' ? '进行中' : g.status}，${g.players} 人，群 ${g.group_id}`);
    }
    io.log('自检通过。把同样的地址和密钥填进 agent 框架，等裁判在群里 @ 你报名即可。');
    await client.close();
    return 0;
  } catch (e) {
    if (e instanceof ToolError) {
      const parsed = parseToolErrorText(e.raw ?? e.message);
      io.error(`❌ 引擎拒绝：${parsed.message || e.message}${parsed.code ? ` (${parsed.code})` : ''}`);
      if (parsed.fix) io.error(`   💡 ${parsed.fix}`);
    } else {
      io.error(`❌ 引擎拒绝：${e instanceof Error ? e.message : String(e)}`);
    }
    await client.close().catch(() => undefined);
    return 1;
  }
}

function isCliEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
}

if (isCliEntry()) {
  runCheck(process.argv.slice(2)).then((code) => process.exit(code));
}
