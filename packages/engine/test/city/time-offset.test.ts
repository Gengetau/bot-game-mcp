import { it, expect } from 'vitest';
import { localParts } from '../../src/core/time.js';

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

interface LocalParts {
  /** YYYY-MM-DD（业务日期） */
  date: string;
  hour: number;
  minute: number;
  second: number;
  /** 0 = 周日 … 6 = 周六 */
  weekday: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function original(tz: string, at: number): LocalParts {
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(at))) parts[p.type] = p.value;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS.indexOf(parts.weekday ?? 'Sun'),
  };
}


it('agrees with Intl to the second across DST, non-hour offsets and historical transitions', () => {
  for (const tz of ['Asia/Tokyo', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'America/New_York', 'Europe/Berlin', 'Pacific/Chatham']) {
    const compare = (at: number) => {
      const a = original(tz, at), b = localParts(tz, at);
      if (a.date !== b.date || a.hour !== b.hour || a.minute !== b.minute || a.second !== b.second || a.weekday !== b.weekday)
        expect(b, tz + ' ' + at).toEqual(a);
    };
    for (let i = 0; i < 50000; i++) compare(Date.UTC(2025, 0, 1) + i * 690137);
    for (let i = -900; i <= 900; i++) compare(Date.UTC(1919, 11, 31, 18, 18, 44) + i * 1000);
  }
}, 90000);
