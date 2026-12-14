/**
 * 晴空都公开媒体索引（GET /city/api/media）、公开静态媒体分发（/city/media/*、/city/scenes/*）
 * 与统一真实客户端 IP 限流测试。
 *
 * 覆盖：
 *  1. WebP 头宽高解析（VP8X / VP8L / VP8 / 畸形容错）；
 *  2. 统一客户端 IP 提取（带对暗号 / 错暗号 / 缺暗号 / 直连非本机 / 无暗号回退）；
 *  3. 公开媒体索引字段完整性、数量（76 静帧 + 5 全景 + 3 地图 + 12 空镜）、东云/月见规划预览标注、
 *     筛选（?kind / ?area / ?place / ?season / 预留 video）、启动扫描缓存与 Cache-Control / ETag；
 *  4. 严格白名单与防穿越（私密店、隐藏节点、不存在文件、未登记文件、符号链接越界、../ 与 %2e%2e 均 404）；
 *  5. 静态媒体长缓存（max-age=86400）、ETag/Last-Modified 304、Range 206/416、HEAD；
 *  6. 静态媒体不占 240/min 主桶；按真实 IP 隔离主桶、auth 桶、主人登录/注册与静态媒体桶；
 *  7. startHttpServer + loadConfig 端到端接线。
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { mountCity, type CityHttpOptions } from '../../src/city/http.js';
import {
  EDGE_PROXY_HEADER,
  HOUSE_ENTRANCE,
  INTIMATE_SHOP_PLACE_ID,
  PUBLIC_MAP_CATALOG,
  PUBLIC_PANO_CATALOG,
  parseWebpDimensions,
  resolveClientIp,
  sanitizePublicMediaBaseUrl,
  type CityService,
  type PublicMediaIndex,
} from '../../src/city/index.js';
import { createRuntime, startHttpServer } from '../../src/index.js';
import { makeCity } from './helpers.js';

const REPO_TMP = fileURLToPath(new URL('../../../../.tmp', import.meta.url));
const EDGE_SECRET = 'test-edge-proxy-secret-0123456789';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await Promise.resolve(fn()).catch(() => undefined);
  }
});

function makeTmpDir(prefix: string): string {
  mkdirSync(REPO_TMP, { recursive: true });
  const dir = mkdtempSync(join(REPO_TMP, prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 构造合法的 VP8X WebP 二进制头（可携带指定宽高与填充字节用于 Range 测试）。 */
function makeVp8xWebp(width: number, height: number, extraPayloadBytes = 64): Buffer {
  const payload = Buffer.alloc(30 + extraPayloadBytes, 0x42);
  payload.write('RIFF', 0, 'ascii');
  payload.writeUInt32LE(payload.length - 8, 4);
  payload.write('WEBP', 8, 'ascii');
  payload.write('VP8X', 12, 'ascii');
  payload.writeUInt32LE(10, 16);
  payload[20] = 0;
  payload[21] = 0;
  payload[22] = 0;
  payload[23] = 0;
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  payload[24] = wMinus1 & 0xff;
  payload[25] = (wMinus1 >> 8) & 0xff;
  payload[26] = (wMinus1 >> 16) & 0xff;
  payload[27] = hMinus1 & 0xff;
  payload[28] = (hMinus1 >> 8) & 0xff;
  payload[29] = (hMinus1 >> 16) & 0xff;
  return payload;
}

/** 构造合法的 VP8L（无损）WebP 二进制头。 */
function makeVp8lWebp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(28, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(8, 16);
  buf[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(bits >>> 0, 21);
  return buf;
}

/** 构造合法的 VP8（有损关键帧）WebP 二进制头。 */
function makeVp8LossyWebp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(12, 16);
  buf[20] = 0x10; // keyframe (bit 0 = 0)
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function writeFileEnsureDir(filePath: string, data: Buffer | string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data);
}

/**
 * 构造完整规格的假媒体目录（严格对齐线上 76 公开静帧 + 2 私密店静帧 + 1 隐藏节点静帧 + 1 缺盘条目
 * + 5 全景 + 5 全景缩略图 + 3 地图 + 12 季节空镜 + 12 空镜缩略图 + 额外未登记越界文件）。
 */
function buildFullMediaFixture() {
  const root = makeTmpDir('city-media-fixture-');
  const scenesDir = join(root, 'scenes');
  const panoRoot = join(root, 'pano-assets');
  const panoDir = join(panoRoot, 'panos');
  const panoThumbsDir = join(panoRoot, 'thumbs');
  const mapsDir = join(panoRoot, 'maps');
  const outsideFile = join(root, 'outside-secret.webp');

  mkdirSync(scenesDir, { recursive: true });
  mkdirSync(panoDir, { recursive: true });
  mkdirSync(panoThumbsDir, { recursive: true });
  mkdirSync(mapsDir, { recursive: true });
  writeFileSync(outsideFile, makeVp8xWebp(64, 64));

  // 与线上 manifest 公开地点及条目数一一对应（共 39 公开地点 76 张 + velours-intime 2 张）
  const publicStillSpec: Array<[string, Array<{ key: string; name: string; time: 'day' | 'night' | 'any' }>]> = [
    ['hiyorizaka:kappo-mizune', [
      { key: 'exterior', name: '割烹「水音」·门面', time: 'night' },
      { key: 'interior', name: '割烹「水音」·店内大厅', time: 'any' },
      { key: 'private_room', name: '割烹「水音」·榻榻米包间', time: 'any' },
      { key: 'window', name: '割烹「水音」·临川窗景', time: 'night' },
    ]],
    ['ryokogai:seiryo', [
      { key: 'exterior', name: '意式「星棱」·半地下入口', time: 'night' },
      { key: 'interior', name: '意式「星棱」·砖拱主厅', time: 'any' },
      { key: 'private_room', name: '意式「星棱」·烛光包厢', time: 'any' },
      { key: 'window', name: '意式「星棱」·夜色高窗', time: 'night' },
    ]],
    ['kumominato:kumokaidan', [
      { key: 'exterior', name: '法式「云阶」·高层玄关', time: 'night' },
      { key: 'interior', name: '法式「云阶」·全景主餐厅', time: 'night' },
      { key: 'private_room', name: '法式「云阶」·高空转角包间', time: 'night' },
      { key: 'window', name: '法式「云阶」·港湾夜景窗席', time: 'night' },
    ]],
    ['hiyorizaka:kawahana', [
      { key: 'exterior', name: '花店「川花」·街角门面', time: 'day' },
      { key: 'interior', name: '花店「川花」·花房店内', time: 'day' },
      { key: 'counter', name: '花店「川花」·花艺工作台', time: 'any' },
    ]],
    ['ryokogai:shirozato', [
      { key: 'exterior', name: '洋果子「白砂糖房」·甜点门面', time: 'day' },
      { key: 'interior', name: '洋果子「白砂糖房」·糖果色茶室', time: 'day' },
      { key: 'counter', name: '洋果子「白砂糖房」·玻璃糕点柜', time: 'any' },
    ]],
    ['kumominato:shiobako', [
      { key: 'exterior', name: '饰品杂货「潮汐匣」·海蓝门面', time: 'day' },
      { key: 'interior', name: '饰品杂货「潮汐匣」·陈列长架', time: 'any' },
      { key: 'counter', name: '饰品杂货「潮汐匣」·绒布饰品柜台', time: 'any' },
    ]],
    ['hiyorizaka:seikokan-door', [{ key: 'exterior', name: '栖光馆门前·石垣坡道与院门', time: 'any' }]],
    ['hiyorizaka:shrine', [
      { key: 'exterior', name: '日和神社·鸟居与绘马架', time: 'day' },
      { key: 'terrace', name: '日和神社·东坡茶亭展望', time: 'any' },
    ]],
    ['hiyorizaka:park', [
      { key: 'exterior', name: '坂上公园·秋千坡道远眺', time: 'day' },
      { key: 'terrace', name: '坂上公园·东坡晨曦展望', time: 'any' },
    ]],
    ['hiyorizaka:sento', [
      { key: 'interior', name: '钱汤「日和汤」·日间浴场', time: 'day' },
      { key: 'bath_hall', name: '钱汤「日和汤」·室内汤池', time: 'any' },
      { key: 'changing_room', name: '钱汤「日和汤」·脱衣所夜镜', time: 'night' },
      { key: 'exterior', name: '钱汤「日和汤」·商店街夜景', time: 'night' },
    ]],
    ['hiyorizaka:shotengai', [{ key: 'exterior', name: '日和通商店街·拱廊夕照全景', time: 'any' }]],
    ['hiyorizaka:bakery', [{ key: 'exterior', name: '面包房「小麦坡」·商店街门面', time: 'any' }]],
    ['hiyorizaka:fukogawa-riverbank', [
      { key: 'exterior', name: '浮光川河岸·跨河铁桥江面', time: 'day' },
      { key: 'boathouse', name: '浮光川河岸·北岸赛艇河畔', time: 'day' },
    ]],
    ['hiyorizaka:kawabe', [{ key: 'exterior', name: '柳巷长屋·临河立面街景', time: 'day' }]],
    ['hiyorizaka:sakaue', [
      { key: 'exterior_dusk', name: '日向庄·和洋木造街区黄昏', time: 'night' },
      { key: 'exterior', name: '日向庄·石垣坡道晨景', time: 'day' },
    ]],
    ['hiyorizaka:station', [{ key: 'street', name: '日和坂站·浮光川电车铁桥街景', time: 'day' }]],
    ['hiyorizaka:ekimae-plaza', [{ key: 'street', name: '日和坂站东口站前广场·日和坂坡道街景', time: 'day' }]],
    ['hiyorizaka:ekimae-conbini', [{ key: 'street', name: '便利店「灯笼屋·日和坂站前」·日和通商店街街景', time: 'night' }]],
    ['hiyorizaka:konbini', [{ key: 'street', name: '坂上便利店·日和通商店街街景', time: 'night' }]],
    ['hiyorizaka:supermarket', [{ key: 'street', name: '坂上生鲜超市·日和通商店街街景', time: 'day' }]],
    ['hiyorizaka:cafe', [{ key: 'street', name: '巷口咖啡店·日和坂西延街巷街景', time: 'any' }]],
    ['hiyorizaka:library', [{ key: 'street', name: '区立图书馆·日和坂坡道街景', time: 'day' }]],
    ['hiyorizaka:bookshop', [{ key: 'street', name: '站前书店·日和坂西延街巷街景', time: 'any' }]],
    ['hiyorizaka:ramen-shop', [{ key: 'street', name: '拉面店「坂の湯气」·日和通商店街街景', time: 'night' }]],
    ['ryokogai:station', [
      { key: 'platform_day', name: '棱光街站·高架站台日景', time: 'day' },
      { key: 'interior', name: '棱光街站·高架站台候车区', time: 'any' },
      { key: 'platform_night', name: '棱光街站·末班车蓝调夜镜', time: 'night' },
      { key: 'exterior', name: '棱光街站·大道站外日景', time: 'day' },
    ]],
    ['ryokogai:kissa-tomoshibi', [
      { key: 'interior', name: '喫茶「灯」·手冲吧台日景', time: 'day' },
      { key: 'booth_dusk', name: '喫茶「灯」·丝绒卡座黄昏', time: 'night' },
    ]],
    ['ryokogai:shiorido', [
      { key: 'interior', name: '书店「栞堂」·挑高书阁阳光日景', time: 'day' },
      { key: 'reading_dusk', name: '书店「栞堂」·绿罩台灯黄昏', time: 'night' },
    ]],
    ['ryokogai:boardgame-chaya', [
      { key: 'interior', name: '桌游茶屋「路地裏」·榻榻米牌桌', time: 'any' },
      { key: 'cabinet_night', name: '桌游茶屋「路地裏」·旧物暗标柜夜色', time: 'night' },
      { key: 'exterior', name: '桌游茶屋「路地裏」·窄巷外观夜景', time: 'night' },
    ]],
    ['ryokogai:minami-park', [{ key: 'exterior', name: '南棱光公园·圆石喷泉与弧形阶梯', time: 'any' }]],
    ['ryokogai:south-alley', [{ key: 'exterior', name: '灯下公寓·南巷公寓街景', time: 'any' }]],
    ['ryokogai:ekimae-conbini', [
      { key: 'street_day', name: '便利店「灯笼屋·棱光街东口」·棱光大道日景', time: 'day' },
      { key: 'street_night', name: '便利店「灯笼屋·棱光街东口」·棱光大道夜景', time: 'night' },
      { key: 'arcade_night', name: '便利店「灯笼屋·棱光街东口」·北延灯箱骑楼夜景', time: 'night' },
    ]],
    ['ryokogai:suzuran-closet', [
      { key: 'street_day', name: '服饰店「铃兰衣橱」·棱光大道名店骑楼日景', time: 'day' },
      { key: 'street_night', name: '服饰店「铃兰衣橱」·棱光大道夜景', time: 'night' },
      { key: 'arcade_day', name: '服饰店「铃兰衣橱」·东侧商业花房支街日景', time: 'day' },
    ]],
    ['kumominato:station', [
      { key: 'exterior_night', name: '云港站·水晶站厅与铁道夜景', time: 'night' },
      { key: 'exterior_day', name: '云港站·空港高架站景日景', time: 'day' },
      { key: 'berth_day', name: '云港站·东侧系泊空港昼景', time: 'day' },
    ]],
    ['kumominato:southern-terrace', [
      { key: 'exterior', name: '云港南口露台步道·夕照云海露台', time: 'any' },
      { key: 'promenade_dusk', name: '云港南口露台步道·南翼凉亭暮色', time: 'night' },
    ]],
    ['kumominato:terrace-south', [{ key: 'exterior', name: '汐见台·海景双子塔与高空连廊', time: 'any' }]],
    ['kumominato:muginohi', [{ key: 'exterior', name: '面包店「麦之灯」·云港石拱名店长廊', time: 'day' }]],
    ['kumominato:kamitsuki', [{ key: 'exterior', name: '文具店「纸月」·云港石拱名店长廊', time: 'day' }]],
    ['kumominato:lumiere-atelier', [{ key: 'exterior', name: '买手店「光廊成衣」·云港石拱名店长廊', time: 'day' }]],
    ['kumominato:south-conbini', [
      { key: 'street_day', name: '便利店「灯笼屋·云港南口」·云港石拱长廊街景', time: 'day' },
      { key: 'street_night', name: '便利店「灯笼屋·云港南口」·云港站外夜景', time: 'night' },
    ]],
  ];

  const manifest: Record<string, Array<Record<string, unknown>>> = {};
  const stillBytes = makeVp8xWebp(1600, 900, 96);
  const thumbBytes = makeVp8LossyWebp(480, 270);

  for (const [placeId, entries] of publicStillSpec) {
    const [area, slug] = placeId.split(':') as [string, string];
    manifest[placeId] = entries.map((e) => {
      const file = `images/${area}/${slug}/${e.key}.webp`;
      const thumb = `images/${area}/${slug}/${e.key}_thumb.webp`;
      writeFileEnsureDir(join(scenesDir, file), stillBytes);
      writeFileEnsureDir(join(scenesDir, thumb), thumbBytes);
      return { key: e.key, name: e.name, file, thumb, time: e.time };
    });
  }

  // 额外塞入一条「manifest 有记录但磁盘不存在」的条目，验证只列确实存在的文件
  manifest['hiyorizaka:bakery']!.push({
    key: 'missing_file',
    name: '缺失测试静帧',
    file: 'images/hiyorizaka/bakery/does_not_exist.webp',
    thumb: 'images/hiyorizaka/bakery/does_not_exist_thumb.webp',
    time: 'day',
  });

  // 塞入私密精品店与隐藏节点条目（磁盘上有文件，但白名单必须彻底排除）
  manifest[INTIMATE_SHOP_PLACE_ID] = [
    {
      key: 'street_day',
      name: '私密精品店·日景',
      file: 'images/kumominato/velours-intime/street_day.webp',
      thumb: 'images/kumominato/velours-intime/street_day_thumb.webp',
      time: 'day',
    },
    {
      key: 'street_night',
      name: '私密精品店·夜景',
      file: 'images/kumominato/velours-intime/street_night.webp',
      thumb: 'images/kumominato/velours-intime/street_night_thumb.webp',
      time: 'night',
    },
  ];
  writeFileEnsureDir(join(scenesDir, 'images/kumominato/velours-intime/street_day.webp'), stillBytes);
  writeFileEnsureDir(join(scenesDir, 'images/kumominato/velours-intime/street_day_thumb.webp'), thumbBytes);
  writeFileEnsureDir(join(scenesDir, 'images/kumominato/velours-intime/street_night.webp'), stillBytes);
  writeFileEnsureDir(join(scenesDir, 'images/kumominato/velours-intime/street_night_thumb.webp'), thumbBytes);

  manifest[HOUSE_ENTRANCE] = [
    {
      key: 'secret',
      name: '隐藏交接点',
      file: 'images/hiyorizaka/hidden/secret.webp',
      time: 'any',
    },
  ];
  writeFileEnsureDir(join(scenesDir, 'images/hiyorizaka/hidden/secret.webp'), stillBytes);
  writeFileEnsureDir(join(scenesDir, 'images/unlisted.webp'), stillBytes);

  writeFileSync(join(scenesDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // 5 张全景（4096×2048）+ 5 张缩略图（480×270）
  const panoBytes = makeVp8xWebp(4096, 2048, 256);
  for (const p of PUBLIC_PANO_CATALOG) {
    writeFileEnsureDir(join(panoDir, p.file), panoBytes);
    writeFileEnsureDir(join(panoThumbsDir, p.thumbFile), thumbBytes);
  }
  // 额外放一张未在白名单里的全景文件 + 一个指向目录外的符号链接
  writeFileEnsureDir(join(panoDir, 'unlisted_pano.webp'), panoBytes);
  symlinkSync(outsideFile, join(panoDir, 'escape_link.webp'));

  // 3 张 4K 规划地图（3840×2160）
  const mapBytes = makeVp8xWebp(3840, 2160, 180);
  for (const m of PUBLIC_MAP_CATALOG) {
    writeFileEnsureDir(join(mapsDir, m.file), mapBytes);
  }
  writeFileEnsureDir(join(mapsDir, 'unlisted_map.webp'), mapBytes);

  // 12 张季节空镜（M1–M4 × a/b/c，1600×900 + 缩略图）
  const macroBytes = makeVp8lWebp(1600, 900);
  for (const group of ['m1', 'm2', 'm3', 'm4']) {
    for (const key of ['a', 'b', 'c']) {
      writeFileEnsureDir(join(scenesDir, `images/macro/${group}/${key}.webp`), macroBytes);
      writeFileEnsureDir(join(scenesDir, `images/macro/${group}/${key}_thumb.webp`), thumbBytes);
    }
  }
  writeFileEnsureDir(join(scenesDir, 'images/macro/m1/unlisted.webp'), macroBytes);

  return { root, scenesDir, panoRoot, panoDir, panoThumbsDir, mapsDir };
}

async function serveCity(c: CityService, opts: Partial<CityHttpOptions> = {}): Promise<string> {
  const app = express();
  const closeStreams = mountCity(app, c, () => undefined, opts);
  cleanups.push(closeStreams);
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('WebP 尺寸解析（parseWebpDimensions）', () => {
  it('正确解析 VP8X、VP8L 与 VP8 关键帧宽高，异常载荷返回 null', () => {
    expect(parseWebpDimensions(makeVp8xWebp(4096, 2048))).toEqual({ width: 4096, height: 2048 });
    expect(parseWebpDimensions(makeVp8xWebp(3840, 2160))).toEqual({ width: 3840, height: 2160 });
    expect(parseWebpDimensions(makeVp8lWebp(1600, 900))).toEqual({ width: 1600, height: 900 });
    expect(parseWebpDimensions(makeVp8LossyWebp(480, 270))).toEqual({ width: 480, height: 270 });
    expect(parseWebpDimensions(Buffer.from('RIFF....WEBPfake'))).toBeNull();
    expect(parseWebpDimensions(Buffer.from('not-webp'))).toBeNull();
    expect(parseWebpDimensions(Buffer.alloc(0))).toBeNull();
  });
});

describe('统一真实客户端 IP 提取（resolveClientIp）', () => {
  const mkReq = (remoteAddress: string, headers: Record<string, string | string[] | undefined> = {}) => ({
    socket: { remoteAddress } as any,
    ip: remoteAddress,
    headers,
  });

  it('已配置 edgeProxySecret：仅本机回环且带正确暗号头时采信 X-Real-IP', () => {
    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          [EDGE_PROXY_HEADER]: EDGE_SECRET,
          'x-real-ip': '203.0.113.5',
          'x-forwarded-for': '198.51.100.1, 203.0.113.99',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('203.0.113.5');

    // 支持 ::ffff:127.0.0.1 / ::1 与 IPv6 X-Real-IP
    expect(
      resolveClientIp(
        mkReq('::ffff:127.0.0.1', {
          [EDGE_PROXY_HEADER]: EDGE_SECRET,
          'x-real-ip': '[2001:db8::42]',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('2001:db8::42');

    // 暗号匹配但 X-Real-IP 缺失或非法时回退 XFF 最右非私网 IP
    expect(
      resolveClientIp(
        mkReq('::1', {
          [EDGE_PROXY_HEADER]: EDGE_SECRET,
          'x-real-ip': 'not-an-ip',
          'x-forwarded-for': '198.51.100.2, 203.0.113.6, 10.0.0.1',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('203.0.113.6');
  });

  it('已配置 edgeProxySecret：缺暗号、错暗号或重复暗号头一律不信转发头（防绕过边缘直连伪造）', () => {
    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          'x-real-ip': '203.0.113.9',
          'x-forwarded-for': '203.0.113.9',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('127.0.0.1');

    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          [EDGE_PROXY_HEADER]: 'wrong-secret-0123456789',
          'x-real-ip': '203.0.113.9',
          'x-forwarded-for': '203.0.113.9',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('127.0.0.1');

    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          [EDGE_PROXY_HEADER]: [EDGE_SECRET, EDGE_SECRET],
          'x-real-ip': '203.0.113.9',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('127.0.0.1');
  });

  it('直连公网对端：即使携带匹配暗号与 X-Real-IP 也绝不信任转发头', () => {
    expect(
      resolveClientIp(
        mkReq('198.51.100.77', {
          [EDGE_PROXY_HEADER]: EDGE_SECRET,
          'x-real-ip': '203.0.113.5',
          'x-forwarded-for': '203.0.113.6',
        }),
        { edgeProxySecret: EDGE_SECRET },
      ),
    ).toBe('198.51.100.77');

    expect(
      resolveClientIp(
        mkReq('198.51.100.77', {
          'x-forwarded-for': '203.0.113.6',
        }),
      ),
    ).toBe('198.51.100.77');
  });

  it('未配置 edgeProxySecret：兼容本机/内网反代取 XFF 最右非私网 IP，不盲信 X-Real-IP', () => {
    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          'x-forwarded-for': '198.51.100.1, 203.0.113.10',
        }),
      ),
    ).toBe('203.0.113.10');

    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          'x-forwarded-for': '203.0.113.10, 10.0.0.1',
        }),
      ),
    ).toBe('203.0.113.10');

    expect(
      resolveClientIp(
        mkReq('127.0.0.1', {
          'x-real-ip': '203.0.113.55',
        }),
      ),
    ).toBe('127.0.0.1');
  });
});

describe('公开媒体索引（GET /city/api/media）与静态分发（/city/media/*、/city/scenes/*）', () => {
  it('默认关：/city/api/media 与 /city/media/* 均 404，/city/api/portal 不附带 media_count', async () => {
    const t = makeCity();
    const base = await serveCity(t.c, { publicPortal: { enabled: true } });

    expect((await fetch(`${base}/city/api/media`)).status).toBe(404);
    expect((await fetch(`${base}/city/media/pano/kumominato_pano.webp`)).status).toBe(404);
    const portal = (await (await fetch(`${base}/city/api/portal`)).json()) as Record<string, unknown>;
    expect(portal.media_count).toBeUndefined();
  });

  it('完整验收：76 静帧 + 5 全景 + 3 地图 + 12 空镜 = 96 项，字段完整、私密排除、每条 url/thumb_url 可取且支持缓存/ETag/Range', async () => {
    const fx = buildFullMediaFixture();
    const t = makeCity({
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, houseDoor: { enabled: true } },
    });

    const base = await serveCity(t.c, {
      publicPortal: { enabled: true },
      publicMedia: {
        enabled: true,
        scenesDir: fx.scenesDir,
        panoDir: fx.panoDir,
        mapsDir: fx.mapsDir,
      },
    });

    const indexRes = await fetch(`${base}/city/api/media`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('content-type')).toContain('application/json');
    expect(indexRes.headers.get('cache-control')).toBe('public, max-age=300');
    const indexEtag = indexRes.headers.get('etag');
    expect(indexEtag).toBeTruthy();

    // If-None-Match 命中 304
    const index304 = await fetch(`${base}/city/api/media`, { headers: { 'if-none-match': indexEtag! } });
    expect(index304.status).toBe(304);

    const rawText = await indexRes.text();
    // 禁区：私密店、隐藏节点、内部控制台路径绝不出现
    for (const forbidden of ['velours-intime', '丝绒私语', HOUSE_ENTRANCE, '/web/pano', 'does_not_exist', 'unlisted']) {
      expect(rawText.includes(forbidden), `/city/api/media 不得包含 ${forbidden}`).toBe(false);
    }

    const body = JSON.parse(rawText) as PublicMediaIndex;
    expect(body.version).toBe(1);
    expect(body.total).toBe(96);
    expect(body.counts).toEqual({
      total: 96,
      place_still: 76,
      pano: 5,
      map: 3,
      macro: 12,
      video: 0,
    });
    expect(body.items).toHaveLength(96);

    // 校验每条索引的必填字段与东云/月见规划预览标注
    const seenIds = new Set<string>();
    for (const item of body.items) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.caption.length).toBeGreaterThan(0);
      expect(['day', 'night', 'any']).toContain(item.time);
      expect(item.mime).toBe('image/webp');
      expect(item.bytes).toBeGreaterThan(0);
      expect(item.width).toBeGreaterThan(0);
      expect(item.height).toBeGreaterThan(0);
      expect(item.url.startsWith('/city/')).toBe(true);
      expect(item.thumb_url.startsWith('/city/')).toBe(true);

      if (item.kind === 'place_still') {
        expect(item.area).toBeTruthy();
        expect(item.place_id).toBeTruthy();
        expect(item.place_name).toBeTruthy();
        expect(item.url.startsWith('/city/scenes/')).toBe(true);
        expect(item.width).toBe(1600);
        expect(item.height).toBe(900);
      } else if (item.kind === 'pano') {
        expect(item.area).toBeTruthy();
        expect(item.url.startsWith('/city/media/pano/')).toBe(true);
        expect(item.thumb_url.startsWith('/city/media/pano/thumbs/')).toBe(true);
        expect(item.width).toBe(4096);
        expect(item.height).toBe(2048);
      } else if (item.kind === 'map') {
        expect(item.url.startsWith('/city/media/maps/')).toBe(true);
        expect(item.width).toBe(3840);
        expect(item.height).toBe(2160);
      } else if (item.kind === 'macro') {
        expect(['spring', 'summer', 'autumn', 'winter']).toContain(item.season);
        expect(item.url.startsWith('/city/media/macro/')).toBe(true);
        expect(item.width).toBe(1600);
        expect(item.height).toBe(900);
      }
    }

    const panos = body.items.filter((i) => i.kind === 'pano');
    const shinonome = panos.find((i) => i.id === 'pano:shinonome');
    const tsukimi = panos.find((i) => i.id === 'pano:tsukimi');
    const kumominato = panos.find((i) => i.id === 'pano:kumominato');
    expect(shinonome?.preview).toBe(true);
    expect(shinonome?.preview_note).toContain('规划预览');
    expect(shinonome?.preview_note).toContain('未开通');
    expect(tsukimi?.preview).toBe(true);
    expect(tsukimi?.preview_note).toContain('规划预览');
    expect(tsukimi?.preview_note).toContain('未开通');
    expect(kumominato?.preview).toBeUndefined();

    // 校验索引里所有 url 与 thumb_url 都能实际取到 200 image/webp 且长缓存
    const uniqueUrls = new Set<string>();
    for (const item of body.items) {
      uniqueUrls.add(item.url);
      uniqueUrls.add(item.thumb_url);
    }
    for (const url of uniqueUrls) {
      const r = await fetch(`${base}${url}`);
      expect(r.status, `${url} 应返回 200`).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/webp');
      expect(r.headers.get('cache-control')).toBe('public, max-age=86400');
      expect(r.headers.get('etag')).toBeTruthy();
      expect(r.headers.get('last-modified')).toBeTruthy();
      expect(r.headers.get('accept-ranges')).toBe('bytes');
      const buf = Buffer.from(await r.arrayBuffer());
      expect(buf.length).toBeGreaterThan(20);
    }

    // 筛选测试：?kind= / ?area= / ?place= / ?season= / 预留 video / 非法 kind
    const qPano = (await (await fetch(`${base}/city/api/media?kind=pano`)).json()) as PublicMediaIndex;
    expect(qPano.total).toBe(5);
    expect(qPano.items.every((i) => i.kind === 'pano')).toBe(true);

    const qPanoMap = (await (await fetch(`${base}/city/api/media?kind=pano,map`)).json()) as PublicMediaIndex;
    expect(qPanoMap.total).toBe(8);

    const qVideo = (await (await fetch(`${base}/city/api/media?kind=video`)).json()) as PublicMediaIndex;
    expect(qVideo.total).toBe(0);
    expect(qVideo.items).toEqual([]);

    expect((await fetch(`${base}/city/api/media?kind=invalid_kind`)).status).toBe(400);

    const qArea = (await (await fetch(`${base}/city/api/media?area=shinonome_cbd`)).json()) as PublicMediaIndex;
    expect(qArea.total).toBe(1);
    expect(qArea.items[0]!.id).toBe('pano:shinonome');

    const qPlace = (await (await fetch(`${base}/city/api/media?place=hiyorizaka:kappo-mizune`)).json()) as PublicMediaIndex;
    expect(qPlace.total).toBe(4);
    expect(qPlace.items.every((i) => i.place_id === 'hiyorizaka:kappo-mizune')).toBe(true);

    // 私密店筛选不报错也不泄露
    const qPrivate = (await (await fetch(`${base}/city/api/media?place=${INTIMATE_SHOP_PLACE_ID}`)).json()) as PublicMediaIndex;
    expect(qPrivate.total).toBe(0);
    expect(qPrivate.items).toEqual([]);

    const qSeason = (await (await fetch(`${base}/city/api/media?season=winter`)).json()) as PublicMediaIndex;
    expect(qSeason.total).toBe(3);
    expect(qSeason.items.every((i) => i.kind === 'macro' && i.season === 'winter')).toBe(true);

    // /city/api/portal 仅带轻量 media_count，不塞整份列表
    const portalBody = (await (await fetch(`${base}/city/api/portal`)).json()) as Record<string, unknown>;
    expect(portalBody.media_count).toEqual({
      total: 96,
      place_still: 76,
      pano: 5,
      map: 3,
      macro: 12,
      video: 0,
    });
    expect(portalBody.items).toBeUndefined();

    // 静态图条件请求（ETag / Last-Modified -> 304）、HEAD、Range（206 / 416 / If-Range）
    const sampleUrl = `${base}/city/media/pano/kumominato_pano.webp`;
    const fullRes = await fetch(sampleUrl);
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    const etag = fullRes.headers.get('etag')!;
    const lastMod = fullRes.headers.get('last-modified')!;

    expect((await fetch(sampleUrl, { headers: { 'if-none-match': etag } })).status).toBe(304);
    expect((await fetch(sampleUrl, { headers: { 'if-modified-since': lastMod } })).status).toBe(304);

    const headRes = await fetch(sampleUrl, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe(String(fullBuf.length));
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const rangeRes = await fetch(sampleUrl, { headers: { range: 'bytes=0-15' } });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-15/${fullBuf.length}`);
    expect(rangeRes.headers.get('content-length')).toBe('16');
    expect(Buffer.from(await rangeRes.arrayBuffer())).toEqual(fullBuf.subarray(0, 16));

    const suffixRes = await fetch(sampleUrl, { headers: { range: 'bytes=-10' } });
    expect(suffixRes.status).toBe(206);
    expect(Buffer.from(await suffixRes.arrayBuffer())).toEqual(fullBuf.subarray(fullBuf.length - 10));

    const badRangeRes = await fetch(sampleUrl, { headers: { range: `bytes=${fullBuf.length + 100}-` } });
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get('content-range')).toBe(`bytes */${fullBuf.length}`);

    const ifRangeMiss = await fetch(sampleUrl, { headers: { range: 'bytes=0-15', 'if-range': '"stale-etag"' } });
    expect(ifRangeMiss.status).toBe(200);
    expect(Buffer.from(await ifRangeMiss.arrayBuffer())).toEqual(fullBuf);

    // 严格白名单 + 防目录穿越 + 非 GET/HEAD 拒绝
    const forbiddenUrls = [
      '/city/scenes/images/kumominato/velours-intime/street_day.webp',
      '/city/scenes/images/hiyorizaka/hidden/secret.webp',
      '/city/scenes/images/unlisted.webp',
      '/city/scenes/manifest.json',
      '/city/scenes/../pano-assets/panos/kumominato_pano.webp',
      '/city/scenes/%2e%2e/outside-secret.webp',
      '/city/media/pano/unlisted_pano.webp',
      '/city/media/pano/escape_link.webp',
      '/city/media/pano/..%2fmaps%2f01_qingkongdu_masterplan_zoning_4k.webp',
      '/city/media/pano/%2e%2e/%2e%2e/outside-secret.webp',
      '/city/media/maps/unlisted_map.webp',
      '/city/media/macro/m1/unlisted.webp',
      '/city/media/macro/..%2f..%2fmanifest.json',
    ];
    for (const bad of forbiddenUrls) {
      expect((await fetch(`${base}${bad}`)).status, `${bad} 必须返回 404`).toBe(404);
    }
    expect((await fetch(sampleUrl, { method: 'POST' })).status).toBe(404);

    // 验证启动扫描缓存：删掉磁盘上的一张文件后，/city/api/media 仍走内存缓存不读盘；而实际取该文件返回 404
    unlinkSync(join(fx.mapsDir, PUBLIC_MAP_CATALOG[0]!.file));
    const cachedAfterDelete = (await (await fetch(`${base}/city/api/media?kind=map`)).json()) as PublicMediaIndex;
    expect(cachedAfterDelete.total).toBe(3);
    expect((await fetch(`${base}/city/media/maps/${PUBLIC_MAP_CATALOG[0]!.file}`)).status).toBe(404);
  });

  it('自定义 macro.json：采信合法条目、丢弃穿越路径与缺盘条目', async () => {
    const root = makeTmpDir('city-macro-manifest-');
    const scenesDir = join(root, 'scenes');
    writeFileEnsureDir(join(scenesDir, 'images/macro/m1/a.webp'), makeVp8lWebp(1600, 900));
    writeFileEnsureDir(join(scenesDir, 'images/macro/m1/a_thumb.webp'), makeVp8LossyWebp(480, 270));
    writeFileEnsureDir(join(root, 'escape.webp'), makeVp8lWebp(100, 100));
    writeFileEnsureDir(
      join(scenesDir, 'macro.json'),
      JSON.stringify({
        M1: [
          {
            key: 'a',
            season: 'spring',
            name: '自定义春景标题',
            file: 'images/macro/m1/a.webp',
            thumb: 'images/macro/m1/a_thumb.webp',
            time: 'day',
          },
          {
            key: 'bad_trav',
            season: 'spring',
            name: '非法穿越',
            file: '../../../escape.webp',
            time: 'any',
          },
          {
            key: 'missing',
            season: 'spring',
            name: '缺盘文件',
            file: 'images/macro/m1/missing.webp',
            time: 'any',
          },
        ],
      }),
    );

    const t = makeCity();
    const base = await serveCity(t.c, {
      publicMedia: { enabled: true, scenesDir },
    });

    const idx = (await (await fetch(`${base}/city/api/media?kind=macro`)).json()) as PublicMediaIndex;
    expect(idx.total).toBe(1);
    expect(idx.items[0]!.title).toBe('自定义春景标题');
    expect(idx.items[0]!.time).toBe('day');
    expect((await fetch(`${base}/city/media/macro/m1/a.webp`)).status).toBe(200);
    expect((await fetch(`${base}/city/media/macro/../../../escape.webp`)).status).toBe(404);
  });

  it('不继承主人页 scenesBaseUrl，仅接受引擎已挂载的两个同源前缀，绝对 URL 与未挂载路径一律回退本地路由', async () => {
    // 校验器单元测试
    expect(sanitizePublicMediaBaseUrl(undefined)).toBe('/city/scenes');
    expect(sanitizePublicMediaBaseUrl('/city/scenes/')).toBe('/city/scenes');
    expect(sanitizePublicMediaBaseUrl('/city/media/scenes/')).toBe('/city/media/scenes');
    expect(sanitizePublicMediaBaseUrl('/city/scenes', '/city/media/scenes', { allowDefaultScenesPath: false })).toBe(
      '/city/media/scenes',
    );
    // 拒绝任何绝对 URL（含单标签内网主机、带绝对 URL 的内部控制台路径、外部域名）与未挂载路径，全部回退默认本地路由
    for (const bad of [
      'https://cdn.example.org/city-scenes/',
      'https://example.org/web/pano/scenes',
      'http://intranet/scenes',
      'http://engine:7700/city/scenes',
      'https://box.tail99.ts.net/scenes',
      'http://127.0.0.1:7700/scenes',
      'http://100.64.0.1/scenes',
      'http://localhost/scenes',
      '/web/pano/scenes',
      '/admin/scenes',
      '//evil.example.org/scenes',
      'javascript:alert(1)',
      'https://user:pass@cdn.example.org/scenes',
      'https://cdn.example.org/scenes?token=abc',
    ]) {
      expect(sanitizePublicMediaBaseUrl(bad), `非同源挂载前缀应回退默认：${bad}`).toBe('/city/scenes');
      expect(
        sanitizePublicMediaBaseUrl(bad, '/city/media/scenes', { allowDefaultScenesPath: false }),
        `独立目录模式下非同源挂载前缀应回退 /city/media/scenes：${bad}`,
      ).toBe('/city/media/scenes');
    }

    // 集成验证：主人页配了内网 scenesBaseUrl 时，公开媒体索引绝不继承、仍输出 /city/scenes/... 且 200 可取
    const root = makeTmpDir('city-scenes-isolation-');
    const scenesDir = join(root, 'scenes');
    writeFileEnsureDir(join(scenesDir, 'images/hiyorizaka/bakery/exterior.webp'), makeVp8xWebp(1600, 900));
    writeFileEnsureDir(join(scenesDir, 'images/hiyorizaka/bakery/exterior_thumb.webp'), makeVp8LossyWebp(480, 270));
    writeFileEnsureDir(
      join(scenesDir, 'manifest.json'),
      JSON.stringify({
        'hiyorizaka:bakery': [
          {
            key: 'exterior',
            name: '面包房·门面',
            file: 'images/hiyorizaka/bakery/exterior.webp',
            thumb: 'images/hiyorizaka/bakery/exterior_thumb.webp',
            time: 'day',
          },
        ],
      }),
    );

    const t = makeCity({
      ownerPage: {
        enabled: true,
        statusCard: true,
        scenesDir,
        scenesBaseUrl: 'https://internal-node.tail99.ts.net/web/scenes',
      },
    });
    const base = await serveCity(t.c, {
      publicMedia: { enabled: true },
    });

    const raw = await (await fetch(`${base}/city/api/media?kind=place_still`)).text();
    expect(raw).not.toContain('tail99.ts.net');
    expect(raw).not.toContain('/web/scenes');
    const idx = JSON.parse(raw) as PublicMediaIndex;
    expect(idx.total).toBe(1);
    expect(idx.items[0]!.url).toBe('/city/scenes/images/hiyorizaka/bakery/exterior.webp');
    expect((await fetch(`${base}${idx.items[0]!.url}`)).status).toBe(200);

    // 显式给 publicMedia.scenesBaseUrl 配绝对 URL（含单标签内网主机或内部控制台路径）同样回退同源挂载前缀
    const baseAbs = await serveCity(t.c, {
      publicMedia: {
        enabled: true,
        scenesDir,
        scenesBaseUrl: 'https://example.org/web/pano/scenes',
      },
    });
    const rawAbs = await (await fetch(`${baseAbs}/city/api/media?kind=place_still`)).text();
    expect(rawAbs).not.toContain('example.org');
    expect(rawAbs).not.toContain('/web/pano');
    const idxAbs = JSON.parse(rawAbs) as PublicMediaIndex;
    expect(idxAbs.items[0]!.url).toBe('/city/scenes/images/hiyorizaka/bakery/exterior.webp');
    expect((await fetch(`${baseAbs}${idxAbs.items[0]!.url}`)).status).toBe(200);
  });

  it('publicMedia.scenesDir 与 ownerPage.scenesDir 不同时：保留主人页 /city/scenes，独立公开目录改挂 /city/media/scenes 互不 404', async () => {
    const root = makeTmpDir('city-dual-scenes-dirs-');
    const ownerDir = join(root, 'owner-scenes');
    const publicDir = join(root, 'public-scenes');

    // 主人页目录仅有 owner_only.webp；公开目录仅有 public_only.webp
    const ownerWebp = makeVp8xWebp(800, 450, 32);
    const publicWebp = makeVp8xWebp(1600, 900, 48);
    writeFileEnsureDir(join(ownerDir, 'owner_only.webp'), ownerWebp);
    writeFileEnsureDir(
      join(ownerDir, 'manifest.json'),
      JSON.stringify({
        'hiyorizaka:bakery': [{ key: 'owner', name: '主人页静帧', file: 'owner_only.webp', time: 'any' }],
      }),
    );
    writeFileEnsureDir(join(publicDir, 'public_only.webp'), publicWebp);
    writeFileEnsureDir(join(publicDir, 'public_only_thumb.webp'), makeVp8LossyWebp(480, 270));
    writeFileEnsureDir(
      join(publicDir, 'manifest.json'),
      JSON.stringify({
        'hiyorizaka:bakery': [
          {
            key: 'pub',
            name: '公开门户静帧',
            file: 'public_only.webp',
            thumb: 'public_only_thumb.webp',
            time: 'day',
          },
        ],
      }),
    );

    const t = makeCity({
      ownerPage: { enabled: true, statusCard: true, scenesDir: ownerDir },
    });
    // 即使显式传 scenesBaseUrl: '/city/scenes'，也不允许覆盖主人页目录的 /city/scenes 路由
    const base = await serveCity(t.c, {
      publicMedia: { enabled: true, scenesDir: publicDir, scenesBaseUrl: '/city/scenes' },
    });

    // 主人页旧路由 /city/scenes/* 仍从 ownerDir 读取（200），且读不到 publicDir 的文件（404）
    const ownerRes = await fetch(`${base}/city/scenes/owner_only.webp`);
    expect(ownerRes.status).toBe(200);
    expect(Buffer.from(await ownerRes.arrayBuffer())).toEqual(ownerWebp);
    expect((await fetch(`${base}/city/scenes/public_only.webp`)).status).toBe(404);

    // 公开索引自动指向独立专用路径 /city/media/scenes/*（200），且读不到 ownerDir 的文件（404）
    const idx = (await (await fetch(`${base}/city/api/media?kind=place_still`)).json()) as PublicMediaIndex;
    expect(idx.total).toBe(1);
    expect(idx.items[0]!.url).toBe('/city/media/scenes/public_only.webp');
    expect(idx.items[0]!.thumb_url).toBe('/city/media/scenes/public_only_thumb.webp');
    const pubRes = await fetch(`${base}${idx.items[0]!.url}`);
    expect(pubRes.status).toBe(200);
    expect(Buffer.from(await pubRes.arrayBuffer())).toEqual(publicWebp);
    expect((await fetch(`${base}${idx.items[0]!.thumb_url}`)).status).toBe(200);
    expect((await fetch(`${base}/city/media/scenes/owner_only.webp`)).status).toBe(404);
  });
});

describe('按真实 IP 限流与静态媒体独立分桶', () => {
  it('大量静态图 GET 不占 240/min 主桶；不同真实 IP 各算各的；无暗号不能绕过限流', async () => {
    const fx = buildFullMediaFixture();
    const t = makeCity({
      capabilityRegistry: { enabled: true },
      housing: { enabled: true, houseDoor: { enabled: true } },
    });

    const base = await serveCity(t.c, {
      publicPortal: { enabled: true },
      publicMedia: {
        enabled: true,
        scenesDir: fx.scenesDir,
        panoDir: fx.panoDir,
        mapsDir: fx.mapsDir,
      },
      edgeProxySecret: EDGE_SECRET,
      requestsPerMinute: 4,
      mediaRequestsPerMinute: 25,
      authRequestsPerMinute: 2,
    });

    const asEdgeIp = (ip: string) => ({
      [EDGE_PROXY_HEADER]: EDGE_SECRET,
      'x-real-ip': ip,
    });

    // IP-A 连续拉 20 张静态媒体（超过主桶上限 4，但走静态媒体独立桶 25）→ 全 200
    for (let i = 0; i < 10; i++) {
      expect((await fetch(`${base}/city/media/pano/kumominato_pano.webp`, { headers: asEdgeIp('203.0.113.10') })).status).toBe(200);
      expect(
        (await fetch(`${base}/city/scenes/images/hiyorizaka/bakery/exterior.webp`, { headers: asEdgeIp('203.0.113.10') })).status,
      ).toBe(200);
    }

    // 紧接着同一 IP-A 调 4 次 /city/api/portal 仍全 200（证明静态图一滴也没占主桶）
    for (let i = 0; i < 4; i++) {
      expect((await fetch(`${base}/city/api/portal`, { headers: asEdgeIp('203.0.113.10') })).status).toBe(200);
    }
    // 第 5 次才触发主桶 429
    expect((await fetch(`${base}/city/api/portal`, { headers: asEdgeIp('203.0.113.10') })).status).toBe(429);

    // 不同真实 IP-B 独立计桶，不受 IP-A 429 影响
    expect((await fetch(`${base}/city/api/portal`, { headers: asEdgeIp('203.0.113.20') })).status).toBe(200);

    // 伪造者不带暗号、每次换不同 X-Real-IP / X-Forwarded-For，全部落回 127.0.0.1 同一个桶，第 5 次被 429 拦下
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${base}/city/api/portal`, {
        headers: {
          'x-real-ip': `198.51.100.${i + 1}`,
          'x-forwarded-for': `198.51.100.${i + 1}`,
        },
      });
      expect(r.status).toBe(200);
    }
    const spoof5 = await fetch(`${base}/city/api/portal`, {
      headers: {
        'x-real-ip': '198.51.100.99',
        'x-forwarded-for': '198.51.100.99',
      },
    });
    expect(spoof5.status).toBe(429);

    // 静态媒体独立桶本身也按真实 IP 限流（IP-A 已用 20 次，再发 5 次达 25 次，第 26 次 429；IP-B 不受影响）
    for (let i = 0; i < 5; i++) {
      expect((await fetch(`${base}/city/media/maps/01_qingkongdu_masterplan_zoning_4k.webp`, { headers: asEdgeIp('203.0.113.10') })).status).toBe(200);
    }
    expect((await fetch(`${base}/city/media/maps/01_qingkongdu_masterplan_zoning_4k.webp`, { headers: asEdgeIp('203.0.113.10') })).status).toBe(429);
    expect((await fetch(`${base}/city/media/maps/01_qingkongdu_masterplan_zoning_4k.webp`, { headers: asEdgeIp('203.0.113.20') })).status).toBe(200);

    // auth/exchange 也统一走真实 IP 限流（2/min）：IP-C 第 3 次 429，IP-D 仍进入票据校验返回 401
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${base}/city/api/auth/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...asEdgeIp('203.0.113.30') },
        body: JSON.stringify({ ticket: 'bad-ticket' }),
      });
      expect(r.status).toBe(401);
    }
    const auth3 = await fetch(`${base}/city/api/auth/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...asEdgeIp('203.0.113.30') },
      body: JSON.stringify({ ticket: 'bad-ticket' }),
    });
    expect(auth3.status).toBe(429);
    const authOtherIp = await fetch(`${base}/city/api/auth/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...asEdgeIp('203.0.113.31') },
      body: JSON.stringify({ ticket: 'bad-ticket' }),
    });
    expect(authOtherIp.status).toBe(401);
  });

  it('端到端配置接线（loadConfig + createRuntime + startHttpServer）：环境变量配置 publicMedia 与 edgeProxySecret 生效', async () => {
    const fx = buildFullMediaFixture();
    const cfg = loadConfig(undefined, {
      BOTGAME_HOST: '127.0.0.1',
      BOTGAME_PORT: '0',
      BOTGAME_STATE_FILE: '',
      BOTGAME_CITY: '1',
      BOTGAME_CITY_DB: ':memory:',
      BOTGAME_CITY_CAPABILITY_REGISTRY: '1',
      BOTGAME_CITY_HOUSING: '1',
      BOTGAME_CITY_HOUSE_DOOR: '1',
      BOTGAME_CITY_PUBLIC_PORTAL: '1',
      BOTGAME_CITY_PUBLIC_MEDIA: '1',
      BOTGAME_CITY_OWNER_SCENES_DIR: fx.scenesDir,
      BOTGAME_CITY_PUBLIC_MEDIA_PANO_DIR: fx.panoRoot,
      BOTGAME_CITY_EDGE_PROXY_SECRET: EDGE_SECRET,
    });
    const rt = createRuntime({ ...cfg, city: { ...cfg.city, weather: false } }, () => undefined);
    const srv = await startHttpServer(rt, () => undefined);
    cleanups.push(async () => {
      await srv.close();
      rt.close();
    });

    const origin = new URL(srv.url).origin;
    const res = await fetch(`${origin}/city/api/media`);
    expect(res.status).toBe(200);
    const idx = (await res.json()) as PublicMediaIndex;
    expect(idx.counts).toEqual({
      total: 96,
      place_still: 76,
      pano: 5,
      map: 3,
      macro: 12,
      video: 0,
    });
  });
});
