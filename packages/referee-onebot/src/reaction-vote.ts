const digits = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export interface Ballot {
  phase_id: number;
  voters: { id: string; targets: number[] }[];
}

export class ReactionPoll {
  private readonly pages = new Map<string, number[]>();
  // A user notice can arrive after the button becomes visible but before the API reply.
  private seeding?: { message: string; index: number; observed: boolean };
  private readonly voters: Map<string, number[]>;

  constructor(readonly game: string, readonly ballot: Ballot, readonly generation?: number, readonly replaced = false) {
    this.voters = new Map(ballot.voters.map(v => [v.id, v.targets]));
  }

  async publish(group: string, call: (action: string, params: Record<string, unknown>) => Promise<any>) {
    const seats = [...new Set(this.ballot.voters.flatMap(v => v.targets))].sort((a, b) => a - b);
    for (let start = 0; start < seats.length; start += digits.length) {
      const page = seats.slice(start, start + digits.length);
      const text = (this.replaced ? '裁判已恢复，旧页表情票已作废，请重新投票。\n' : '') + '回应表情投票，换选可改票，取消当前回应可撤票：\n' + page.map((seat, i) => digits[i] + ' ' + seat + '号').join('\n');
      const result = await call('send_group_msg', { group_id: Number(group), message: [{ type: 'text', data: { text } }] });
      if (result?.message_id == null) throw new Error('投票消息缺少 message_id');
      const available: number[] = [];
      this.pages.set(String(result.message_id), available);
      for (const [index, seat] of page.entries()) {
        this.seeding = { message: String(result.message_id), index, observed: false };
        available.push(seat);
        try {
          await call('set_msg_emoji_like', { message_id: result.message_id, emoji_id: digits[index], set: true });
        } catch (err) {
          if (!this.seeding.observed) available.pop();
          throw err;
        } finally {
          this.seeding = undefined;
        }
      }
    }
  }

  reaction(user: string, message: unknown, emoji: string, add: unknown) {
    const target = this.pages.get(String(message))?.[digits.indexOf(emoji)];
    if (typeof add !== 'boolean' || target === undefined || !this.voters.get(user)?.includes(target)) return;
    if (this.seeding?.message === String(message) && this.seeding.index === digits.indexOf(emoji)) this.seeding.observed = true;
    return { phase_id: this.ballot.phase_id, target, add };
  }
}
