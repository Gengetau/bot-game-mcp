import { afterEach, expect, it } from 'vitest';
import { queryInbox, setFeedbackStatus } from '../../src/city/index.js';
import { T0, type Bot, type CityTest } from './helpers.js';
import { human, ticketCity } from './ticket-city.js';

let t: CityTest;
function city(inbox = true) {
  return t = ticketCity({ at: T0, inbox: { enabled: inbox, houseLetters: false }, params: { onboardingEnabled: false } });
}
afterEach(() => t?.c.close());

const TEXT = '建议加一个做冰雕的动作';
const send = (bot: Bot) => bot.act({ type: 'feedback', category: 'suggestion', text: TEXT }).feedback_id as string;
const replies = (bot: Bot) => bot.events().filter((e) => e.type === 'feedback_reply').map((e) => e.data);
const inbox = (bot: Bot) => t.c.db.all<any>("SELECT * FROM inbox_items WHERE resident_id=? AND ref_kind='feedback' ORDER BY created_at, item_id", bot.id);

it('delivers the answer to everyone who sent the ticket, in full, even when they are away', () => {
  city();
  const a = t.bot('冰妖精'), b = human(t, '网页旅人'), other = t.bot('无关的人');
  const id = send(a);
  expect(send(b)).toBe(id);
  t.c.commit(() => t.c.db.run('UPDATE residents SET in_city=0 WHERE resident_id=?', a.id));
  const note = '做好了。' + '冬'.repeat(200);
  expect(setFeedbackStatus(t.c, id, 'closed', note)).toMatchObject({ status: 'closed', note, replied_to: 2 });
  const say = `你提的反馈 ${id} 处理好了：${note}`;
  for (const bot of [a, b]) {
    expect(replies(bot)).toEqual([{ feedback_id: id, status: 'closed', say }]);
    expect(inbox(bot)).toMatchObject([{ kind: 'system_notice', ref_id: id, body_text: say, untrusted: 0, from_name: null }]);
  }
  expect(JSON.stringify(inbox(a))).not.toContain('网页旅人');
  const read = queryInbox(t.c, a.id, { item_id: inbox(a)[0].item_id });
  expect(JSON.stringify(read)).toContain('冬'.repeat(200));
  expect(inbox(other)).toEqual([]);
});

it('sends an open ticket\'s answer too, a new one again, and the same one only once', () => {
  city();
  const a = t.bot('冰妖精'), id = send(a);
  expect(setFeedbackStatus(t.c, id, 'open', '收到，等定了再回你')).toMatchObject({ replied_to: 1 });
  expect(setFeedbackStatus(t.c, id, 'open', '收到，等定了再回你')).toMatchObject({ replied_to: 0 });
  expect(setFeedbackStatus(t.c, id, 'closed', '做好了')).toMatchObject({ replied_to: 1 });
  expect(replies(a).map((e: any) => e.say)).toEqual([`你提的反馈 ${id} 有回复了：收到，等定了再回你`, `你提的反馈 ${id} 处理好了：做好了`]);
});

it('tells nobody without a note, and leaves housemates to the house', () => {
  city();
  const a = t.bot('冰妖精'), id = send(a);
  expect(setFeedbackStatus(t.c, id, 'closed')).not.toHaveProperty('replied_to');
  expect(replies(a)).toEqual([]);
  const second = send(a);
  t.c.commit(() => t.c.db.run("UPDATE city_feedback_submits SET submitter_kind='house', subject='house:claire' WHERE feedback_id=?", second));
  expect(setFeedbackStatus(t.c, second, 'closed', '好了')).toMatchObject({ replied_to: 0 });
});

it('still sends the event when inboxes are switched off', () => {
  city(false);
  const a = t.bot('冰妖精'), id = send(a);
  expect(setFeedbackStatus(t.c, id, 'closed', '做好了')).toMatchObject({ replied_to: 1 });
  expect(replies(a)).toHaveLength(1);
});
