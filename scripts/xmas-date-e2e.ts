/** Run with tsx. --serve adds two local pages, one for each human tester.
 * Only the test driver supplies mock speech. The engine never does. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dinnerLab } from './xmas-date-fixture.js';
import { dinnerTimes } from '../packages/engine/src/city/xmas-date-script.js';

const lab = dinnerLab();
let h: Awaited<ReturnType<typeof lab.open>>;

async function serve() {
  const { app, origin } = h;
  app.get('/', (_req, res) => {
    res.setHeader('Set-Cookie', lab.cookie() + '; HttpOnly; Path=/; SameSite=Strict');
    res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{margin:0;background:#eaf4fc;font:16px/1.6 Arial,sans-serif}main{max-width:760px;margin:8vh auto;padding:14px}</style>
    <main hidden></main><script type="module">
    import {mount} from '/city/owner/xmas-date.js';
    const lang = new URL(location.href).searchParams.get('lang') || 'zh';
    window.dinner=await mount(document.querySelector('main'),{identityId:'${lab.ids[0]}',lang});
    </script>`);
  });
  app.get('/bot', (_req, res) => res.type('html').send(`<!doctype html><meta charset="utf-8">
    <style>pre{white-space:pre-wrap}input,button,select{font:inherit;margin:4px}</style>
    <p>Local bot tester · Refresh status before each reply</p>
    <button>status</button><button>invite</button><button>accept</button><button>decline</button>
    <input placeholder="Your line"><select></select><button>say</button><button>offline</button><button>online</button>
    <input type="datetime-local" aria-label="JST"><button>clock</button><pre></pre>
    <script>
    let state={};
    async function run(op){
      const [text,date]=document.querySelectorAll('input'), pick=document.querySelector('select');
      const response=await fetch('/test-bot',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({op,revision:state.revision,beat:state.scene?.beat,text:text.value,pick:pick.value||undefined,date:date.value})});
      state=await response.json();document.querySelector('pre').textContent=JSON.stringify(state,null,2);
      pick.replaceChildren(...Object.entries(state.scene?.picks||{}).map(([id,label])=>new Option(label,id)));
      if(state.ok)text.value='';
    }
    document.querySelectorAll('button').forEach(b=>b.onclick=()=>run(b.textContent));run('status');
    </script>`));
  app.post('/test-bot', async (req, res) => {
    if (req.headers.origin !== origin) return void res.sendStatus(403);
    const { op, revision, text, beat, pick, date } = req.body;
    try {
      if (op === 'offline') { await h.bot.leaveWorld(); res.json({ offline: true }); return; }
      if (op === 'clock') {
        const at = Date.parse(date + ':00+09:00');
        if (!Number.isFinite(at)) throw Error('Invalid JST date');
        lab.clock.now = at;
      }
      if (op === 'online' || op === 'clock') await h.bot.enterWorld();
      res.json(await (['status', 'online', 'clock'].includes(op) ? h.act('status')
        : h.act(op, op === 'say' ? { revision, text, beat, pick } : { revision })));
    } catch (e) { res.json({ error: String(e) }); }
  });
  console.log('Owner', origin + '/?lang=zh', ' · Bot', origin + '/bot');
  await new Promise<void>(done => { process.once('SIGINT', done); process.once('SIGTERM', done); });
}

async function play() {
  const { request, owner, act, bot } = h;
  const view = await bot.view({ resetCursor: true });
  assert.ok(view.xmas_date);
  assert.ok(Buffer.byteLength(JSON.stringify(view, null, 2)) <= 4608);
  assert.equal((await request(undefined, '', { cookie: '' })).status, 401);
  const legacy = h.keyLogin();
  assert.equal((await request(undefined, '', { cookie: legacy.cookie })).status, 401);
  assert.equal((await request(undefined, '', { authorization: legacy.authorization })).status, 403);
  assert.equal((await request(undefined, '', { cookie: lab.cookie(1) })).status, 404);
  assert.equal((await request(undefined, '', { cookie: lab.cookie(2) }, 2)).status, 403);
  const unverified = await h.connect(2);
  await assert.rejects(unverified.act({ type: 'xmas_date', op: 'status' }));
  const sibling = await h.connect(1);
  await assert.rejects(sibling.act({ type: 'xmas_date', op: 'status', identityId: lab.ids[0] }));
  assert.equal((await request({}, '', { origin: 'https://invalid.test' })).status, 403);
  assert.equal((await request({}, '', { 'content-type': 'text/plain' })).status, 400);
  const other = await h.connect(0, 'second-device');
  await assert.rejects(other.act({ type: 'xmas_date', op: 'status' }));
  assert.equal((await other.view()).xmas_date, undefined);
  for (const name of ['station', 'corner', 'midnight', 'starter', 'beef', 'duck', 'fish', 'grape', 'tea', 'dessert']) {
    const picture = await fetch(h.origin + '/city/owner/xmas-date.' + name + '.webp');
    assert.equal(picture.headers.get('content-type'), 'image/webp', name);
    assert.ok((await picture.arrayBuffer()).byteLength > 9999, name);
  }
  console.log('Private view and HTTP gates OK');
  const first = await owner();
  const fresh = await bot.view({ resetCursor: true });
  const waiting = bot.wait({ waitSeconds: 10, homeEpoch: fresh.control.epoch });
  await new Promise(resolve => setTimeout(resolve, 100));
  const input = { op: 'invite', request_id: randomUUID(), revision: first.revision };
  const invited = await owner(input);
  assert.equal((await owner(input)).replayed, true);
  const wake = await waiting;
  assert.equal(wake.xmas_date_pending, true);
  assert.equal(wake.cursor, fresh.cursor);
  assert.deepEqual(wake.events, []);
  assert.equal((await request({ ...input, request_id: randomUUID() })).status, 409);
  const accepted = await act('accept', { revision: invited.revision });
  assert.equal(accepted.state, 'scheduled');
  console.log('Owner invited, private wait woke, stale tab refused, bot accepted before curtain');
  lab.clock.now = dinnerTimes.curtain;
  const before = JSON.stringify(view.wallet);
  let last;
  for (let i = 0; i < 8; i++) {
    const state = await h.owner();
    const { beat, choices } = state.scene;
    if (i === 3) await h.bot.leaveWorld();
    const sent = await h.owner({ op: 'say', revision: state.revision, beat, pick: Object.keys(choices)[0] });
    if (i === 3) {
      assert.equal(sent.online, false);
      await h.close();
      h = await lab.open();
      console.log('Offline pause and cold restart OK');
    }
    const pending = await h.act('status');
    assert.equal(pending.scene.beat, beat);
    assert.equal(pending.scene.lines[0].speaker, 'owner');
    assert.equal(pending.scene.lines[0].untrusted, true);
    last = await h.act('say', { revision: pending.revision, beat, text: 'Test reply ' + (i + 1),
      pick: Object.keys(pending.scene.picks)[0] });
    console.log(i + 1, beat, last.state);
  }
  assert.equal(last.state, 'episode');
  assert.equal(JSON.stringify((await h.bot.view()).wallet), before);
  for (let page = 1; page <= 8; page++) {
    const a = await h.owner(undefined, '/episode?page=' + page);
    const b = await h.act('replay', { page });
    assert.deepEqual(a.scene, b.scene);
    assert.equal(b.next_page, page === 8 ? null : page + 1);
  }
  assert.ok(!lab.logs.join('').includes('Test reply'));
  console.log('Both readers saw all eight scenes. Wallet unchanged. No dialogue in logs.');
  await h.close();
  h = await lab.open(false);
  assert.equal((await h.request()).status, 404);
  assert.equal((await fetch(h.origin + '/city/owner/xmas-date.js')).status, 404);
  assert.equal((await fetch(h.origin + '/city/owner/xmas-date.station.webp')).status, 404);
  await assert.rejects(h.act('status'));
  await h.close();
  h = await lab.open();
  assert.equal((await h.act('replay')).scene.beat, 'tree');
  console.log('Off and back on: episode preserved');
}

try {
  const manual = process.argv.includes('--serve');
  if (!manual) lab.clock.now -= 1000;
  h = await lab.open();
  if (manual) await serve();
  else await play();
} finally {
  await h!?.close();
  lab.remove();
}
