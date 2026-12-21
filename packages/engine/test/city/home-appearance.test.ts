import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { appearanceSummary, clearAppearance, readAppearance, saveAppearance } from '../../src/city/home-appearance.js';
import { watchHome } from '../../src/city/home-watch.js';
import { makeCity, rejects } from './helpers.js';

// Chrome Canvas, 2x2 pixels. All three encodings share the same sRGB profile.
const profile = Buffer.from(
  'AAAByAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAPbWAAEAAAAA0' +
  'y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkclhZWgAAARQAAAAUZ1' +
  'hZWgAAASgAAAAUYlhZWgAAATwAAAAUd3RwdAAAAVAAAAAUclRSQwAAAWQAAAAoZ1RSQwAAAWQAAAAoYlRSQwAAAWQAAAAoY3BydAAAAYw' +
  'AAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCWFlaIAAAAAAAAG+iAAA49QAAA5BYWVogAAAAAAAAYpkAALeFAAAY' +
  '2lhZWiAAAAAAAAAkoAAAD4QAALbPWFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAEAAAAAmZmAADypwAADVkAABPQAAAKWwAAAAAAA' +
  'AAAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAgAAAAHABHAG8AbwBnAGwAZQAgAEkAbgBjAC4AIAAyADAAMQA2', 'base64');
const canvas = (head: string, tail: string) =>
  Buffer.concat([Buffer.from(head, 'base64'), profile, Buffer.from(tail, 'base64')]);
const webp = canvas('UklGRiYCAABXRUJQVlA4WAoAAAAwAAAAAQAAAQAASUNDUMgBAAA=',
  'QUxQSAUAAAAA/wAAAABWUDggKgAAAHABAJ0BKgIAAgABABwloAJ0AYhAAP7gJX/1Bn/+oM//1Bn5+qiifgAAAA==');
const lossless = canvas('UklGRgACAABXRUJQVlA4WAoAAAAgAAAAAQAAAQAASUNDUMgBAAA=',
  'VlA4TBEAAAAvAUAAAAfQvFKWu/+BiOh/AAA=');
const jpeg = canvas('/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQE=',
  '/9sAQwAFAwQEBAMFBAQEBQUFBgcMCAcHBwcPCwsJDBEPEhIRDxERExYcFxMUGhURERghGBodHR8fHxMXIiQiHiQcHh8e/9sAQwEFBQUHB' +
  'gcOCAgOHhQRFB4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4e/8AAEQgAAgACAwEiAAIRAQMRAf' +
  '/EABUAAQEAAAAAAAAAAAAAAAAAAAAF/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABUBAQEAAAAAAAAAAAAAAAAAAAQH/8QAFBEBAAAAAAA' +
  'AAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8ApgKQQ//Z');
const url = (b: Buffer) => (b[0] === 0xff ? 'data:image/jpeg;base64,' : 'data:image/webp;base64,') + b.toString('base64');
const style = { hair: '#a0501a', eyes: '#ee4455', cut: 5, ears: true, ornament: 'pins', skin: 4 };
const images = { avatar: url(webp), portrait: url(jpeg), idle: url(lossless) };

function fixture() {
  const { c } = makeCity();
  onTestFinished(() => c.close());
  const read = (bond = 'a') => readAppearance(c, 'one', bond);
  const save = (input: Record<string, unknown>, looks: string[] = []) =>
    c.commit(() => saveAppearance(c, 'one', 'a', input, looks));
  const draft = { request_id: 'custom-01', base_revision: read().revision, style, images };
  return { c, read, save, draft };
}

describe('私宅形象', () => {
  it('全身造型只接收有限款式和色值，去掉衣装不影响旧造型和原画', () => {
    const { read, save, draft } = fixture();
    const garment = {
      top: '#112233', bottom: '#274F67', drape: '#ffeedd', accent: '#eabb88', socks: '#fbf9ff', shoes: '#502843',
      hem: 'shorts', sleeve: 'short', detail: 'stars', footwear: 'sneakers', tail: 'none', tailColor: '#37619a', wings: false,
    };
    for (const patch of [
      { top: 'floralwhite' }, { accent: 'url(svg)' }, { socks: null }, { tailColor: '#1122' },
      { hem: 'image' }, { detail: [] }, { sleeve: 1 }, { footwear: undefined }, { tail: 'path' },
      { wings: 1 }, { image: images.avatar }, { path: 'M1 2' },
    ]) {
      rejects(() => save({ ...draft, style: { ...style, garment: { ...garment, ...patch } } }), 'BAD_REQUEST');
    }
    const { revision } = save({ ...draft, style: { ...style, garment } });
    expect(read()).toMatchObject({ style: { ...style, garment }, images });
    save({ ...draft, request_id: 'restore-base', base_revision: revision });
    expect(read().style).toEqual(style);
    expect(read().images).toEqual(images);
  });

  it('鲸蓝预设只保存造型参数，可以保留原有头像和动作图', async () => {
    const { read, save, draft } = fixture();
    const { revision } = save(draft);
    const residentModule = '../../city/home-resident.js';
    const { tideStyle } = await import(residentModule);
    save({ ...draft, request_id: 'tide-style', base_revision: revision, style: tideStyle });
    expect(read()).toMatchObject({ style: { ...tideStyle, ornament: 'lace' }, images: draft.images });
  });

  it('摘要只读轻量记录，提交后唤醒，回滚、重试和换绑不泄漏图片', () => {
    const { c, read, save, draft } = fixture();
    const initial = read();
    const notify = vi.fn();
    const unwatch = watchHome(c, 'one', notify);
    expect(() => c.commit(() => {
      save(draft);
      expect(notify).not.toHaveBeenCalled();
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(read()).toEqual(initial);
    const { revision } = save(draft);
    expect(read()).toEqual({ revision, style, images });
    const reordered = { idle: images.idle, avatar: images.avatar, portrait: images.portrait };
    expect(save({ ...draft, images: reordered })).toEqual({ revision, replayed: true });
    expect(notify).toHaveBeenCalledTimes(1);
    unwatch();

    const get = vi.spyOn(c.db, 'getMeta');
    expect(appearanceSummary(c, 'one', 'a')).toEqual({ revision, style, slots: Object.keys(images) });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.results[0].value).not.toContain('data:image');
    get.mockRestore();
    expect(read('b')).toEqual({ revision: expect.any(String), style: null, images: {} });
    expect(read('b').revision).not.toBe(initial.revision);
    expect(readAppearance(c, 'two', 'a').images).toEqual({});
    c.commit(() => clearAppearance(c, 'one'));
    expect(read()).toEqual(initial);
    expect(save(draft).replayed).toBe(false);
  });

  it('恢复默认仍保留版本，最近十六张回执可重放，过期请求不能覆盖新稿', () => {
    const { read, save, draft } = fixture();
    const first = save(draft);
    rejects(() => save({ ...draft, style: null }), 'CONFLICT', 'request_conflict');
    for (let i = 0; i < 15; i++) {
      save({ request_id: 'clear-00' + i, base_revision: read().revision, images: {}, style: null });
    }
    const reset = read();
    expect(reset).toEqual({ revision: expect.any(String), style: null, images: {} });
    expect(reset.revision).not.toBe(draft.base_revision);
    expect(save(draft)).toEqual({ revision: first.revision, replayed: true });
    expect(read()).toEqual(reset);
    save({ ...draft, request_id: 'custom-02', base_revision: reset.revision });
    rejects(() => save(draft), 'CONFLICT', 'appearance_changed');
  });

  it('公开搭配最多四套，授权撤回后只能保留原图或移除', () => {
    const { c, read, save, draft } = fixture();
    const names = ['春', '夏', '秋', '冬', '雨'];
    const outfits = Object.fromEntries(names.map(name => ['outfit:' + name, images.idle]));
    rejects(() => save({ ...draft, images: outfits }, names), 'BAD_REQUEST');
    delete outfits['outfit:雨'];
    const original = { ...draft, images: outfits };
    rejects(() => save(original), 'CONFLICT', 'not_available');
    const { revision } = save(original, names);
    expect(save(original).replayed).toBe(true);
    const edit = { ...original, request_id: 'custom-02', base_revision: revision, style: null };
    rejects(() => save({ ...edit, images: { ...outfits, 'outfit:秋': images.avatar } }), 'CONFLICT', 'not_available');
    const write = vi.spyOn(c.db, 'setMeta');
    save(edit);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1]).not.toContain('data:image');
    write.mockRestore();
    expect(read().images).toEqual(outfits);
    save({ ...edit, request_id: 'custom-03', base_revision: read().revision, images: {} });
    expect(read().images).toEqual({});
  });

  it('仅接收固定字段、合法配色、造型范围及已知图片位', () => {
    const { save, draft } = fixture();
    for (const extra of [
      { extra: true }, { request_id: 'bad' }, { base_revision: 1 }, { images: null }, { images: [] },
      { style: {} }, { images: { test: images.avatar } }, { images: { 'outfit:': images.avatar } },
      { images: JSON.parse('{"__proto__":"bad"}') },
    ]) rejects(() => save({ ...draft, ...extra }), 'BAD_REQUEST');
    for (const patch of [
      { extra: true }, { hair: '#abc' }, { eyes: 'orange' }, { cut: -1 }, { cut: 6 }, { cut: 0.5 },
      { skin: -1 }, { skin: 5 }, { ears: 0 }, { ornament: 'custom' },
      { rightEye: 'gold' }, { tips: '#bbb' }, { useFigure: 1 }, { fringe: 'M0 0' },
      { fringe: Array(12).fill(43) }, { fringe: Array(14).fill(56) }, { fringe: Array(13).fill(47.5) },
      { fringe: Array(13).fill(35) }, { fringe: Array(13).fill(64) },
    ]) rejects(() => save({ ...draft, style: { ...style, ...patch } }), 'BAD_REQUEST');
  });

  it('拒绝外链、畸形编码、伪造尺寸、动画、截断、拼接和超额数据', () => {
    const { save, draft } = fixture();
    const bad = (value: unknown) => rejects(() => save({ ...draft, images: { avatar: value } }), 'BAD_REQUEST');
    const animated = Buffer.from(webp);
    animated[20] |= 2;
    const mismatch = Buffer.from(webp);
    mismatch[24]++;
    const wide = Buffer.from(lossless);
    wide.writeUIntLE(256, 24, 3);
    wide.writeUInt32LE(256 + (1 << 14), wide.indexOf('VP8L') + 9);
    const tall = Buffer.from(jpeg);
    tall.writeUInt16BE(257, tall.indexOf(Buffer.from([0xff, 0xc0])) + 5);
    for (const value of [
      null, 'https://example.test/x.jpg', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/webp;base64,AAAA',
      images.avatar + '\n', images.portrait.replace('jpeg', 'webp'), images.avatar.replace('webp', 'jpeg'),
      url(animated), url(mismatch), url(wide), url(tall), url(jpeg.subarray(0, -2)), url(webp.subarray(0, -5)),
      url(Buffer.concat([jpeg, jpeg])), url(Buffer.alloc(32 * 1024 + 1)),
    ]) bad(value);
    const large = (kb: number) => url(Buffer.concat([
      jpeg.subarray(0, -2), Buffer.alloc(kb * 1024 - jpeg.length), jpeg.subarray(-2),
    ]));
    const full = { portrait: large(240), idle: large(64), sit: large(64), rest: large(64), tea: large(64), avatar: large(16) };
    rejects(() => save({ ...draft, images: { ...full, read: images.idle } }), 'BAD_REQUEST');
    expect(save({ ...draft, images: full }).replayed).toBe(false);
  });
});
