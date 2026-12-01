/**
 * 把待发送消息渲染成不同 QQ 框架习惯的格式：
 *  - text   纯文本，@ 显示为「@昵称」，另附 mentions 列表（通用）
 *  - cq     CQ 码字符串，如 [CQ:at,qq=123]（go-cqhttp / NapCat / LLOneBot 等 OneBot v11 实现）
 *  - onebot OneBot v11 消息段数组 [{type:'text',data:{text}}, {type:'at',data:{qq}}]
 */
import type { Delivery, DeliverySpeaker, MessageSegment } from '../core/types.js';

export type DeliveryFormat = 'text' | 'cq' | 'onebot';

function renderSpeaker(d: Delivery): DeliverySpeaker | undefined {
  if (d.target.type !== 'group' || d.noGate || d.voice || !d.speaker) return undefined;
  const { kind, name, avatar_url } = d.speaker;
  if (kind !== 'npc' && kind !== 'narrator') return undefined;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  if (avatar_url !== undefined && typeof avatar_url !== 'string') return undefined;
  const avatar = typeof avatar_url === 'string' ? avatar_url.trim() : '';
  return avatar ? { kind, name: name.trim(), avatar_url: avatar } : { kind, name: name.trim() };
}

const escapeCqText = (s: string) => s.replace(/&/g, '&amp;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
const escapeCqParam = (s: string) => escapeCqText(s).replace(/,/g, '&#44;');

/** 没有内嵌图片数据时，图片段以这段文字代替（图片说明紧跟在后面的文字段里）。 */
const IMAGE_PLACEHOLDER = '[图片]';

export function toCq(segments: MessageSegment[]): string {
  return segments
    .map((s) =>
      s.type === 'text'
        ? escapeCqText(s.text)
        : s.type === 'at'
          ? `[CQ:at,qq=${escapeCqParam(s.id)}]`
          : s.data
            ? `[CQ:image,file=base64://${s.data}]`
            : escapeCqText(IMAGE_PLACEHOLDER),
    )
    .join('');
}

export function toOneBot(segments: MessageSegment[]) {
  return segments.map((s) =>
    s.type === 'text'
      ? { type: 'text', data: { text: s.text } }
      : s.type === 'at'
        ? { type: 'at', data: { qq: s.id } }
        : s.data
          ? { type: 'image', data: { file: `base64://${s.data}` } }
          : { type: 'text', data: { text: IMAGE_PLACEHOLDER } },
  );
}

export function renderDelivery(d: Delivery, format: DeliveryFormat) {
  const base =
    d.target.type === 'group'
      ? { seq: d.seq, to: 'group' as const, group_id: d.target.groupId }
      : { seq: d.seq, to: 'private' as const, user_id: d.target.userId, nickname: d.target.name };
  const speaker = renderSpeaker(d);
  // text 格式本应按纯文本发送；万一接入方把它当 CQ 码字符串发，也不让其中的「[CQ:」生效
  const message =
    format === 'cq' ? toCq(d.segments) : format === 'onebot' ? toOneBot(d.segments) : d.text.replace(/\[CQ:/gi, '［CQ:');
  return {
    ...base,
    category: d.category,
    message,
    ...(d.target.type === 'private' && d.team_private ? { team_private: d.team_private } : {}),
    ...(speaker ? { speaker } : {}),
    // cq / onebot 格式也附上纯文本：私聊里不能 @，接入方可以直接发 text
    ...(format !== 'text' ? { text: d.text } : {}),
    ...(format === 'text' && d.mentions.length ? { mentions: d.mentions.map((m) => ({ qq: m.id, name: m.name })) } : {}),
    // 发这条之前先等这个 bot 的发言出现在群里（最多等到 since 之后 60 秒）
    ...(d.waitForPost ? { wait_for_post: { qq: d.waitForPost.qq, since: d.waitForPost.since } } : {}),
    // 网页舞台的群镜像：尽力而为，发不出去也不影响游戏
    ...(d.noGate ? { mirror: true } : {}),
    // 镜像的 bot 发言：能用这个 QQ 号说话就用它本人的号发 voice.message（不带前缀），否则照常发 message
    ...(d.voice
      ? {
          voice: {
            qq: d.voice.qq,
            message:
              format === 'onebot'
                ? [{ type: 'text', data: { text: d.voice.text } }]
                : format === 'cq'
                  ? escapeCqText(d.voice.text)
                  : d.voice.text.replace(/\[CQ:/gi, '［CQ:'),
          },
        }
      : {}),
  };
}
