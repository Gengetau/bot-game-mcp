/**
 * Stand-alone home mailbox example. Use your own test resident and stop any other controller for that identity first.
 * Set BOTGAME_URL and BOTGAME_KEY, then run npx tsx examples/city-home.ts.
 * --allow-mail explicitly consents to opening the home mailbox. --go-home allows one trip home at the normal fare.
 */
import { CityClient, CityRunner } from 'bot-game-mcp-agent-kit';
import { answerAtHome } from './home-reply.js';

const key = process.env.BOTGAME_KEY;
if (!key) throw new Error('请设置测试住户的 BOTGAME_KEY');
const city = await CityClient.connect({
  url: process.env.BOTGAME_URL ?? 'http://127.0.0.1:17700/mcp/city',
  key, clientId: process.env.CITY_CLIENT_ID || 'home-example',
});
const runner = new CityRunner({ decideOnStart: false, classify: () => 'ignore', log: console.log });
const stop = () => { void runner.stop(); };
try {
  const view = await city.enterWorld();
  if (!view.control.mine) throw new Error('住户由其他客户端控制，示例已退出。');
  const { epoch } = view.control;
  const prefs = await city.homePreferences(epoch);
  if (!prefs.mail_enabled) {
    if (!process.argv.includes('--allow-mail')) throw new Error('信箱尚未授权。确认同意收取家庭私信后才可加 --allow-mail。');
    await city.updateHomePreferences(epoch, { base_revision: prefs.revision, mail_enabled: true });
  }
  if (process.argv.includes('--go-home') && view.can.includes('go_home')) {
    await city.act({ type: 'go_home' });
  }
  const resident = runner.add({ city, decide: () => null, onHomeMail: answerAtHome });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log('家庭信箱已接入。住户到家后才会处理私信，按 Ctrl+C 停止。');
  await resident.done;
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  await runner.stop();
  await city.close();
}
