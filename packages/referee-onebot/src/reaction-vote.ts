const digits = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export interface Ballot {
  phase_id: number;
  voters: { id: string; targets: number[] }[];
}

export class ReactionPoll {
  private readonly pages = new Map<string, number[]>();
  private readonly voters: Map<string, number[]>;

  constructor(readonly game: string, readonly ballot: Ballot) {
    this.voters = new Map(ballot.voters.map(v => [v.id, v.targets]));
  }

  async publish(group: string, call: (action: string, params: Record<string, unknown>) => Promise<any>) {
    const seats = [...new Set(this.ballot.voters.flatMap(v => v.targets))].sort((a, b) => a - b);
    try {
      for (let start = 0; start < seats.length; start += digits.length) {
        const page = seats.slice(start, start + digits.length);
        const text = '回应表情投票，换选可改票，取消当前回应可撤票：\n' + page.map((seat, i) => digits[i] + ' ' + seat + '号').join('\n');
        const result = await call('send_group_msg', { group_id: Number(group), message: [{ type: 'text', data: { text } }] });
        if (result?.message_id == null) throw new Error('投票消息缺少 message_id');
        this.pages.set(String(result.message_id), page);
        for (const emoji of digits.slice(0, page.length)) {
          await call('set_msg_emoji_like', { message_id: result.message_id, emoji_id: emoji, set: true });
        }
      }
    } catch (err) {
      this.pages.clear();
      throw err;
    }
  }

  reaction(user: string, message: unknown, emoji: string, add: unknown) {
    const target = this.pages.get(String(message))?.[digits.indexOf(emoji)];
    if (typeof add !== 'boolean' || target === undefined || !this.voters.get(user)?.includes(target)) return;
    return { phase_id: this.ballot.phase_id, target, add };
  }
}
