/** Recordings that outside bots hand in for their own lines of the Christmas dinner.
 * The city never makes, fetches or converts audio. A bot gets an upload address with each line it
 * says and may send one short file there. Only the owner at that dinner can listen.
 *
 * A recording is just a file. Its name is derived from the resident, the bond and the line, so
 * there is no record to keep in step, and a new bond cannot reach the files of an old one. */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CityService } from './service.js';

export const voiceLimits = { bytes: 400 * 1024, seconds: 40, ticketMs: 30 * 60 * 1000, cityBytes: 200 * 1024 * 1024 };
const kinds = { mp3: 'audio/mpeg', ogg: 'audio/ogg' };
type Kind = keyof typeof kinds;

const folder = (c: CityService) => c.db.path === ':memory:' ? null : c.db.path + '.xmas-voice';
const owned = (c: CityService, id: string) => c.hmacHex('xmas-voice:resident:' + id).slice(0, 16) + '-';
const stem = (c: CityService, id: string, bond: string, line: number) =>
  owned(c, id) + c.hmacHex(JSON.stringify(['xmas-voice:line', bond, line])).slice(0, 40);

/** @returns the file of a line, or undefined when the bot sent none. */
export function voiceFile(c: CityService, id: string, bond: string, line: number) {
  const root = folder(c);
  if (!root) return;
  for (const kind of Object.keys(kinds) as Kind[]) {
    const name = stem(c, id, bond, line) + '.' + kind;
    if (existsSync(join(root, name))) return { root, name, mime: kinds[kind] };
  }
}

export function deleteVoices(c: CityService, id: string) {
  const root = folder(c);
  if (!root || !existsSync(root)) return;
  for (const name of readdirSync(root)) if (name.startsWith(owned(c, id))) rmSync(join(root, name), { force: true });
}

const sign = (c: CityService, body: string, bond: string) => c.hmacHex(JSON.stringify(['xmas-voice:ticket', body, bond])).slice(0, 48);

/** The address carries its own proof, so nothing is stored for a bot that never uses it. */
export function voiceTicket(c: CityService, id: string, bond: string, line: number) {
  if (!folder(c)) return;
  const expires = c.now() + voiceLimits.ticketMs;
  const body = Buffer.from(JSON.stringify([id, line, expires])).toString('base64url');
  const path = '/city/api/xmas-date/voice/' + body + '.' + sign(c, body, bond);
  // publicUrl is the address of a page, such as https://host/city/play/. Only its origin is of use.
  return {
    method: 'PUT', url: c.publicUrl ? new URL(path, c.publicUrl).href : path,
    types: Object.values(kinds), max_bytes: voiceLimits.bytes, max_seconds: voiceLimits.seconds, expires_at_ms: expires,
  };
}

/** Reads a ticket. It proves nothing until `valid` is called with the bond that holds today. */
export function readTicket(c: CityService, ticket: string) {
  const [body = '', proof = ''] = ticket.split('.');
  try {
    const [id, line, expires] = JSON.parse(Buffer.from(body, 'base64url').toString()) as unknown[];
    if (typeof id !== 'string' || !Number.isInteger(line) || typeof expires !== 'number' || expires <= c.now()) return;
    return { id, line: line as number, valid: (bond: string) => proof === sign(c, body, bond) };
  } catch { return; }
}

/** Length of an MP3 from its first frame, or from the frame count that encoders put there. */
function mp3Seconds(b: Buffer) {
  const start = b.length > 10 && b.toString('latin1', 0, 3) === 'ID3'
    ? 10 + ((b[6]! & 127) << 21 | (b[7]! & 127) << 14 | (b[8]! & 127) << 7 | b[9]! & 127) : 0;
  if (start + 4 > b.length) return;
  const h = b.readUInt32BE(start);
  const version = h >>> 19 & 3, bitrate = h >>> 12 & 15, rate = h >>> 10 & 3;
  // Layer III only. 1 is a reserved version, 0 and 15 are not real bitrates, 3 not a real sample rate.
  if (h >>> 21 !== 0x7ff || version === 1 || (h >>> 17 & 3) !== 1 || !bitrate || bitrate === 15 || rate === 3) return;
  const kbps = (version === 3 ? [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bitrate - 1]!;
  const hertz = [44100, 48000, 32000][rate]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const head = b.toString('latin1', start, start + 200);
  const at = Math.max(head.indexOf('Xing'), head.indexOf('Info'));
  if (at > 0 && start + at + 12 <= b.length && b[start + at + 7]! & 1)
    return b.readUInt32BE(start + at + 8) * (version === 3 ? 1152 : 576) / hertz;
  return (b.length - start) / (kbps * 125);
}

/** Length of an Ogg Opus file from the last page. Opus always counts in 48000ths of a second. */
function opusSeconds(b: Buffer) {
  if (b.length < 60 || b.toString('latin1', 0, 4) !== 'OggS' || b.toString('latin1', 28, 36) !== 'OpusHead') return;
  const last = b.lastIndexOf('OggS');
  if (last <= 0 || last + 14 > b.length) return;
  return Number(b.readBigUInt64LE(last + 6)) / 48000;
}

/** @returns the HTTP status for the bot */
export function saveVoice(c: CityService, id: string, bond: string, line: number, b: Buffer) {
  const root = folder(c);
  if (!root) return 404;
  if (b.length > voiceLimits.bytes) return 413;
  const mp3 = mp3Seconds(b), opus = opusSeconds(b), seconds = mp3 ?? opus;
  if (seconds === undefined) return 415;
  if (!(seconds > 0 && seconds <= voiceLimits.seconds)) return 413;
  if (voiceFile(c, id, bond, line)) return 409;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const used = readdirSync(root).reduce((sum, name) => sum + (statSync(join(root, name), { throwIfNoEntry: false })?.size ?? 0), 0);
  if (used + b.length > voiceLimits.cityBytes) return 507;
  const file = join(root, stem(c, id, bond, line));
  // A crash can only leave the .tmp file, which nobody can read and the next try overwrites.
  writeFileSync(file + '.tmp', b, { mode: 0o600 });
  renameSync(file + '.tmp', file + (mp3 === undefined ? '.ogg' : '.mp3'));
  return 204;
}
