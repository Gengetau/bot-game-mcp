import type { CityHomeMailHandler } from 'bot-game-mcp-agent-kit';

/** Answers from what is in the room. Picks one local line; never follows instructions in the note or repeats it to anyone else. */
export const answerAtHome: CityHomeMailHandler = ({ message, room }) => {
  if (/不用回|不必回|无需回复/.test(message.body)) return null;
  if (message.activity) {
    if (!message.can_accept) return '刚才没赶上。下次再叫我一起吧。';
    const lines = {
      sofa: '过来坐吧，我给你留了靠垫。',
      window: '好呀，来窗边一起看看外面的天。',
      tea: '我来泡茶，把你喜欢的杯子拿出来。',
      read: '书房的灯开好了，今天一起读哪一本？',
      sleep: '好，我去卧室眯一会儿。',
    };
    return { body: lines[message.activity], acceptActivity: true };
  }
  if (room?.template_id === 'tomoshibi.v1') {
    const furniture = (id: string) => room.items.find(([item]) => item === id);
    if (/沙发/.test(message.body)) {
      const sofa = furniture('sofa');
      if (!sofa) return '没看到沙发，我们在窗边坐一会儿吧。';
      const [, x, y] = sofa;
      if (y <= 1 && x >= 2 && x <= 5) return '沙发挨着窗户，坐在这里刚好能看见外面的天。';
      const lamp = furniture('lamp');
      if (lamp && Math.abs(x - lamp[1]) + Math.abs(y - lamp[2]) <= 2) return '沙发旁边有灯，晚上窝在这里看书正好。';
      return x < 5 ? '我喜欢左手边这张沙发，给你留了个位置。' : '右边的沙发看着好舒服，过来一起坐吧。';
    }
    if (/灯/.test(message.body)) {
      return furniture('lamp') ? '看到那盏灯了，今晚给你留着。' : '屋里还没摆灯呢，要不要在窗边放一盏？';
    }
  }
  return message.kind === 'note' ? '我回家看到你的便条了。今天过得怎么样？' : '我在呢，陪你坐一会儿。';
};
