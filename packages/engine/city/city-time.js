// @ts-check
/**
 * 晴空都网页时间显示与浏览器本地时区换算（基于 Intl，无外部依赖、无内联 HTML）。
 *
 * 城里统一采用晴空都时间（UTC+9）；访问者浏览器不在 UTC+9 时自动附带换算后的「你的时间」，
 * 浏览器本身已在 UTC+9 时不重复显示。
 */
(function initQingkongTime() {
  const CITY_OFFSET_MS = 9 * 3_600_000;

  /**
   * @param {number} n
   * @returns {string}
   */
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * 计算指定毫秒时间戳在晴空都时间（固定 UTC+9）下的年月日时分。
   * @param {number} ms
   * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
   */
  function cityParts(ms) {
    const d = new Date(ms + CITY_OFFSET_MS);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
    };
  }

  /** @type {Intl.DateTimeFormat | null} */
  let localFormatter = null;

  /**
   * 使用浏览器本地时区（Intl 默认时区）解析指定毫秒时间戳的年月日时分。
   * @param {number} ms
   * @returns {{ year: number; month: number; day: number; hour: number; minute: number }}
   */
  function localParts(ms) {
    if (!localFormatter) {
      localFormatter = new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    const parts = localFormatter.formatToParts(new Date(ms));
    /** @type {Record<string, string>} */
    const map = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const rawHour = Number(map.hour ?? '0');
    return {
      year: Number(map.year ?? '1970'),
      month: Number(map.month ?? '1'),
      day: Number(map.day ?? '1'),
      hour: rawHour === 24 ? 0 : rawHour,
      minute: Number(map.minute ?? '0'),
    };
  }

  /**
   * 判断浏览器本地时区在指定时刻是否与晴空都时间（UTC+9）完全一致。
   * @param {number} ms
   * @returns {boolean}
   */
  function isBrowserUtcPlus9(ms) {
    const c = cityParts(ms);
    const l = localParts(ms);
    return c.year === l.year && c.month === l.month && c.day === l.day && c.hour === l.hour && c.minute === l.minute;
  }

  /**
   * @param {{ year: number; month: number; day: number; hour: number; minute: number }} a
   * @param {{ year: number; month: number; day: number; hour: number; minute: number }} b
   * @returns {boolean}
   */
  function sameDay(a, b) {
    return a.year === b.year && a.month === b.month && a.day === b.day;
  }

  /**
   * 格式化时刻点：「14:00 晴空都时间」或「14:00 晴空都时间（你的时间 13:00）」。
   * @param {number} ms
   * @param {{ withOffset?: boolean }} [opts]
   * @returns {string}
   */
  function fmtCityClock(ms, opts) {
    const withOffset = opts?.withOffset === true;
    if (!Number.isFinite(ms)) return withOffset ? '--:-- 晴空都时间（UTC+9）' : '--:-- 晴空都时间';
    const c = cityParts(ms);
    const cClock = `${pad2(c.hour)}:${pad2(c.minute)}`;
    const l = localParts(ms);
    const sameZone = sameDay(c, l) && c.hour === l.hour && c.minute === l.minute;
    if (sameZone) {
      return withOffset ? `${cClock} 晴空都时间（UTC+9）` : `${cClock} 晴空都时间`;
    }
    const lClock = `${pad2(l.hour)}:${pad2(l.minute)}`;
    const lText = sameDay(c, l) ? lClock : `${pad2(l.month)}-${pad2(l.day)} ${lClock}`;
    return withOffset
      ? `${cClock} 晴空都时间（UTC+9，你的时间 ${lText}）`
      : `${cClock} 晴空都时间（你的时间 ${lText}）`;
  }

  /**
   * 格式化日期+时刻：「12-16 14:00 晴空都时间（你的时间 13:00）」。
   * @param {number} ms
   * @param {{ withYear?: boolean; withOffset?: boolean }} [opts]
   * @returns {string}
   */
  function fmtCityDateTime(ms, opts) {
    const withYear = opts?.withYear === true;
    const withOffset = opts?.withOffset === true;
    if (!Number.isFinite(ms)) return withOffset ? '--:-- 晴空都时间（UTC+9）' : '--:-- 晴空都时间';
    const c = cityParts(ms);
    const cDate = withYear ? `${c.year}-${pad2(c.month)}-${pad2(c.day)}` : `${pad2(c.month)}-${pad2(c.day)}`;
    const cClock = `${pad2(c.hour)}:${pad2(c.minute)}`;
    const l = localParts(ms);
    const sameZone = sameDay(c, l) && c.hour === l.hour && c.minute === l.minute;
    if (sameZone) {
      return withOffset ? `${cDate} ${cClock} 晴空都时间（UTC+9）` : `${cDate} ${cClock} 晴空都时间`;
    }
    const lClock = `${pad2(l.hour)}:${pad2(l.minute)}`;
    const lText = sameDay(c, l) ? lClock : `${pad2(l.month)}-${pad2(l.day)} ${lClock}`;
    return withOffset
      ? `${cDate} ${cClock} 晴空都时间（UTC+9，你的时间 ${lText}）`
      : `${cDate} ${cClock} 晴空都时间（你的时间 ${lText}）`;
  }

  /**
   * 格式化起止时刻区间：「14:00–16:00 晴空都时间（你的时间 13:00–15:00）」。
   * @param {number} startMs
   * @param {number} endMs
   * @returns {string}
   */
  function fmtCityRange(startMs, endMs) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return '';
    const cs = cityParts(startMs);
    const ce = cityParts(endMs);
    const cRange = `${pad2(cs.hour)}:${pad2(cs.minute)}–${pad2(ce.hour)}:${pad2(ce.minute)}`;
    if (isBrowserUtcPlus9(startMs) && isBrowserUtcPlus9(endMs)) {
      return `${cRange} 晴空都时间`;
    }
    const ls = localParts(startMs);
    const le = localParts(endMs);
    const lRange = `${pad2(ls.hour)}:${pad2(ls.minute)}–${pad2(le.hour)}:${pad2(le.minute)}`;
    return `${cRange} 晴空都时间（你的时间 ${lRange}）`;
  }

  /**
   * 将目录里的晴空都营业/首末班时刻串（如 "08:00–21:00"、"10:00–21:00（周四公休）"、"全天"）
   * 格式化为附带浏览器本地时区换算的文案。
   * @param {string} hoursStr
   * @param {number} [refMs]
   * @returns {string}
   */
  function fmtCityHours(hoursStr, refMs) {
    const raw = String(hoursStr || '').trim();
    if (!raw || raw === '全天') return raw;
    const baseMs = typeof refMs === 'number' && Number.isFinite(refMs) ? refMs : Date.now();
    const tailMatch = /^(.*?)(（[^）]+）)$/.exec(raw);
    const main = tailMatch ? tailMatch[1] : raw;
    const note = tailMatch ? tailMatch[2].slice(1, -1) : '';
    const rangeRe = /(\d{2}):(\d{2})\s*[–-]\s*(\d{2}):(\d{2})/g;
    if (!rangeRe.test(main)) {
      return raw;
    }
    rangeRe.lastIndex = 0;
    if (isBrowserUtcPlus9(baseMs)) {
      return note ? `${main} 晴空都时间（${note}）` : `${main} 晴空都时间`;
    }
    const cBase = cityParts(baseMs);
    /** @type {string[]} */
    const localRanges = [];
    let m;
    while ((m = rangeRe.exec(main)) !== null) {
      const sh = Number(m[1]);
      const sm = Number(m[2]);
      const eh = Number(m[3]);
      const em = Number(m[4]);
      const sUtc = Date.UTC(cBase.year, cBase.month - 1, cBase.day, sh, sm) - CITY_OFFSET_MS;
      const eUtc = Date.UTC(cBase.year, cBase.month - 1, cBase.day, eh, em) - CITY_OFFSET_MS;
      const ls = localParts(sUtc);
      const le = localParts(eUtc);
      localRanges.push(`${pad2(ls.hour)}:${pad2(ls.minute)}–${pad2(le.hour)}:${pad2(le.minute)}`);
    }
    const localPart = `你的时间 ${localRanges.join('、')}`;
    return note
      ? `${main} 晴空都时间（${localPart}，${note}）`
      : `${main} 晴空都时间（${localPart}）`;
  }

  /**
   * 扫描并原地升级页面中带 data-city-* 标记的时间节点（只写 textContent）。
   * @param {Document | Element} [root]
   */
  function enhanceDocument(root) {
    const scope = root ?? (typeof document !== 'undefined' ? document : null);
    if (!scope || typeof scope.querySelectorAll !== 'function') return;

    const clockNodes = scope.querySelectorAll('[data-city-ms]');
    for (const node of clockNodes) {
      const ms = Number(node.getAttribute('data-city-ms'));
      if (!Number.isFinite(ms)) continue;
      const mode = node.getAttribute('data-city-mode') || 'clock';
      if (mode === 'clock-tz') {
        node.textContent = fmtCityClock(ms, { withOffset: true });
      } else if (mode === 'datetime-tz') {
        node.textContent = fmtCityDateTime(ms, { withYear: true, withOffset: true });
      } else if (mode === 'datetime') {
        node.textContent = fmtCityDateTime(ms);
      } else {
        node.textContent = fmtCityClock(ms);
      }
    }

    const rangeNodes = scope.querySelectorAll('[data-city-start][data-city-end]');
    for (const node of rangeNodes) {
      const s = Number(node.getAttribute('data-city-start'));
      const e = Number(node.getAttribute('data-city-end'));
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
      node.textContent = fmtCityRange(s, e);
    }

    const hourNodes = scope.querySelectorAll('[data-city-hours]');
    for (const node of hourNodes) {
      const raw = node.getAttribute('data-city-hours') || '';
      const refAttr = node.getAttribute('data-city-ref-ms');
      const refMs = refAttr ? Number(refAttr) : undefined;
      node.textContent = fmtCityHours(raw, refMs);
    }
  }

  const api = {
    isBrowserUtcPlus9,
    fmtCityClock,
    fmtCityDateTime,
    fmtCityRange,
    fmtCityHours,
    enhanceDocument,
  };

  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis)).__qingkongTime = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => enhanceDocument(document), { once: true });
    } else {
      enhanceDocument(document);
    }
  }
})();
