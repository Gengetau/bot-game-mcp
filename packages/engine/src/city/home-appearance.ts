import { z } from 'zod';
import { REQUEST_ID_RE, sha256, stableStringify } from '../core/ids.js';
import { cityBadRequest, cityConflict } from './errors.js';
import { invalidateHome } from './home-watch.js';
import type { CityService } from './service.js';

const color = z.string().regex(/^#[\da-f]{6}$/i);
const garmentSchema = z.strictObject({
  top: color, bottom: color, drape: color, accent: color,
  socks: z.union([color, z.literal('bare')]), shoes: color,
  hem: z.enum(['short', 'long', 'train', 'shorts', 'pants']),
  sleeve: z.enum(['bare', 'short', 'puff', 'long']),
  detail: z.enum(['plain', 'apron', 'lace', 'stars', 'ribbon']),
  footwear: z.enum(['shoes', 'boots', 'sneakers']),
  tail: z.enum(['none', 'cat', 'fluffy', 'dragon']), tailColor: color, wings: z.boolean(),
});
const styleSchema = z.strictObject({
  hair: color, eyes: color, cut: z.int().min(0).max(5), ears: z.boolean(),
  ornament: z.enum(['auto', 'none', 'bow', 'flower', 'pins', 'stars', 'lace', 'headphones', 'horns', 'fins']), skin: z.int().min(0).max(4),
  rightEye: color.optional(), tips: color.optional(), useFigure: z.boolean().optional(),
  // Thirteen heights across the brow. Never accept arbitrary paths or drawing commands.
  fringe: z.array(z.int().min(36).max(63)).length(13).optional(),
  garment: garmentSchema.optional(),
});
export type Appearance = z.infer<typeof styleSchema>;

const slots = ['avatar', 'portrait', 'idle', 'sit', 'rest', 'tea', 'read', 'window', 'sleep'];
const request = z.strictObject({
  request_id: z.string().regex(REQUEST_ID_RE), base_revision: z.string().min(1).max(80),
  style: styleSchema.nullable(),
  images: z.custom<Record<string, unknown>>(x => !!x && typeof x === 'object' &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)),
});

function check(ok: unknown, message = '请使用静态 WebP 或 JPEG 图片。'): asserts ok {
  if (!ok) throw cityBadRequest(message, 'bad_home_appearance');
}

// Canvas may embed an ICC profile. Only inspect the container and frame headers on the server.
function checkProfile(b: Buffer) {
  check(b.length >= 128 && b.readUInt32BE(0) === b.length && b.toString('latin1', 36, 40) === 'acsp');
}

function webp(b: Buffer) {
  check(b.length >= 20 && b.toString('latin1', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8 &&
    b.toString('latin1', 8, 12) === 'WEBP');
  let pos = 12;
  const tag = () => b.toString('latin1', pos, pos + 4);
  function take(name: string) {
    check(pos + 8 <= b.length && tag() === name);
    const size = b.readUInt32LE(pos + 4);
    const end = pos + 8 + size;
    check(end <= b.length && (!(size & 1) || b[end] === 0));
    const body = b.subarray(pos + 8, end);
    pos = end + (size & 1);
    return body;
  }

  const ext = tag() === 'VP8X' ? take('VP8X') : null;
  if (ext) {
    check(ext.length === 10 && (ext.readUInt32LE(0) & ~0x30) === 0);
    if (ext[0] & 0x20) checkProfile(take('ICCP'));
  }
  let width: number, height: number;
  if (tag() === 'VP8L') {
    const frame = take('VP8L');
    check(frame.length >= 10 && frame[0] === 0x2f && frame[4] < 32);
    const packed = frame.readUInt32LE(1);
    width = 1 + (packed & 0x3fff);
    height = 1 + ((packed >> 14) & 0x3fff);
  } else {
    const alpha = ext && (ext[0] & 0x10) ? take('ALPH') : null;
    const frame = take('VP8 ');
    check(frame.length > 10 && (frame[0] & 0x19) === 0x10 && frame.readUIntBE(3, 3) === 0x9d012a);
    const partition = frame.readUIntLE(0, 3) >>> 5;
    check(partition > 0 && 10 + partition < frame.length);
    width = frame.readUInt16LE(6);
    height = frame.readUInt16LE(8);
    if (alpha) check(alpha.length > 1 && !(alpha[0] & 0xe2) && ((alpha[0] & 1) || alpha.length === 1 + width * height));
  }
  check(pos === b.length && (!ext || (ext.readUIntLE(4, 3) + 1 === width && ext.readUIntLE(7, 3) + 1 === height)));
  return { width, height };
}

function jpeg(b: Buffer) {
  check(b.length >= 4 && b.readUInt16BE(0) === 0xffd8);
  let width = 0, height = 0, quant = false, huffman = false, scanned = false;
  let pos = 2;
  while (pos + 4 <= b.length) {
    check(b[pos] === 0xff);
    const marker = b[pos + 1];
    const end = pos + 2 + b.readUInt16BE(pos + 2);
    check(end > pos + 4 && end <= b.length);
    const body = b.subarray(pos + 4, end);
    pos = end;
    if (marker === 0xe0) check(body.length === 14 && body.toString('latin1', 0, 5) === 'JFIF\0');
    else if (marker === 0xe2) {
      check(body.toString('latin1', 0, 14) === 'ICC_PROFILE\0\x01\x01');
      checkProfile(body.subarray(14));
    } else if (marker === 0xdb) {
      check(body.length % 65 === 0);
      quant = true;
    } else if (marker === 0xc4) {
      check(body.length >= 18);
      huffman = true;
    } else if (marker === 0xdd) check(body.length === 2);
    else if (marker === 0xc0 || marker === 0xc2) {
      check(!width && body[0] === 8 && [1, 3].includes(body[5]) && body.length === 6 + body[5] * 3);
      width = body.readUInt16BE(3);
      height = body.readUInt16BE(1);
      check(width && height);
    } else if (marker === 0xda) {
      check(width && quant && huffman && body[0] >= 1 && body[0] <= 3 && body.length === 4 + body[0] * 2);
      // Skip entropy-coded bytes, including escaped FFs and restart markers.
      do {
        pos = b.indexOf(0xff, pos);
        check(pos >= 0 && pos + 1 < b.length);
        if (b[pos + 1] !== 0 && (b[pos + 1] & 0xf8) !== 0xd0) break;
        pos += 2;
      } while (true);
      check(pos > end);
      scanned = true;
    } else check(false);
  }
  check(scanned && pos + 2 === b.length && b.readUInt16BE(pos) === 0xffd9);
  return { width, height };
}

function checkImage(slot: string, value: unknown) {
  const [maxWidth, maxHeight, kb] = slot === 'avatar' ? [256, 256, 32] :
    slot === 'portrait' ? [1024, 1280, 240] : [512, 512, 64];
  const limit = '图片超出限制，请使用不超过 ' + maxWidth + '×' + maxHeight + '、' + kb + ' KiB 的图片。';
  check(typeof value === 'string');
  const header = /^data:image\/(webp|jpeg);base64,/.exec(value);
  check(header);
  check(value.length <= header[0].length + 4 * Math.ceil(kb * 1024 / 3), limit);
  const data = value.slice(header[0].length);
  const b = Buffer.from(data, 'base64');
  check(b.length <= kb * 1024, limit);
  check(b.toString('base64') === data);
  const { width, height } = header[1] === 'webp' ? webp(b) : jpeg(b);
  check(width && height && width <= maxWidth && height <= maxHeight, limit);
  return { size: b.length, digest: sha256(value) };
}

interface Saved {
  bond: string;
  revision: string;
  style: Appearance | null;
  digests: Record<string, string>;
  receipts: { id: string; revision: string }[];
}

const key = (id: string) => 'owner-home:appearance:v1:' + id;
const imagesKey = (id: string) => 'owner-home:images:v1:' + id;

function current(c: CityService, id: string, bond: string): Saved {
  const raw = c.db.getMeta(key(id));
  const saved: Saved | undefined = raw ? JSON.parse(raw) : undefined;
  if (saved?.bond === bond) return saved;
  const revision = c.hmacHex(JSON.stringify(['home-appearance:v1', id, bond]));
  return { bond, revision, style: null, digests: {}, receipts: [] };
}

export function appearanceSummary(c: CityService, id: string, bond: string) {
  const { revision, style, digests } = current(c, id, bond);
  return { revision, style, slots: Object.keys(digests) };
}

export function readAppearance(c: CityService, id: string, bond: string) {
  const { revision, style, slots } = appearanceSummary(c, id, bond);
  const raw = slots.length ? c.db.getMeta(imagesKey(id)) : undefined;
  const stored: { bond: string; images: Record<string, string> } | undefined = raw ? JSON.parse(raw) : undefined;
  const images: Record<string, string> = stored?.bond === bond ? stored.images : {};
  return { revision, style, images };
}

export function clearAppearance(c: CityService, id: string) {
  c.db.run('DELETE FROM meta WHERE key IN (?, ?)', key(id), imagesKey(id));
}

// Called inside the transaction that checked the account, binding and current shared looks.
export function saveAppearance(
  c: CityService, id: string, bond: string, input: Record<string, unknown>, allowedLooks: readonly string[],
) {
  const parsed = request.safeParse(input);
  check(parsed.success, '请检查形象设置、请求号与版本。');
  const { request_id, base_revision, style, images } = parsed.data;
  const digests: Record<string, string> = {};
  let outfits = 0, total = 0;
  for (const [slot, value] of Object.entries(images)) {
    if (slot.startsWith('outfit:')) {
      check(slot.length > 7 && slot.length <= 100 && ++outfits <= 4, '最多为四套公开搭配设置形象。');
    } else check(slots.includes(slot), '未知的形象用途。');
    const { size, digest } = checkImage(slot, value);
    total += size;
    check(total <= 512 * 1024, '形象图片合计不能超过 512 KiB。');
    digests[slot] = digest;
  }

  const saved = current(c, id, bond);
  // Each revision commits to the previous revision and the complete normalized request.
  const revision = c.hmacHex(stableStringify(['home-appearance:v1', id, bond, base_revision, request_id, style, digests]));
  const prior = saved.receipts.find(r => r.id === request_id);
  if (prior) {
    if (prior.revision !== revision) throw cityConflict('请求号已用于另一份形象。', 'request_conflict');
    return { revision, replayed: true };
  }
  if (base_revision !== saved.revision) throw cityConflict('形象已变化，请重新打开形象设置。', 'appearance_changed');
  for (const [slot, digest] of Object.entries(digests)) {
    if (slot.startsWith('outfit:') && saved.digests[slot] !== digest && !allowedLooks.includes(slot.slice(7))) {
      throw cityConflict('当前无法为这套搭配设置形象，请重新打开衣柜。', 'not_available');
    }
  }
  const receipts = [...saved.receipts.slice(-15), { id: request_id, revision }];
  const next: Saved = { bond, revision, style, digests, receipts };
  c.db.setMeta(key(id), JSON.stringify(next));
  if (!total) c.db.run('DELETE FROM meta WHERE key = ?', imagesKey(id));
  else if (stableStringify(digests) !== stableStringify(saved.digests)) {
    c.db.setMeta(imagesKey(id), JSON.stringify({ bond, images }));
  }
  invalidateHome(c, id);
  return { revision, replayed: false };
}
