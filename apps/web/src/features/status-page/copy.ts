import type { ClientLang, Trigger } from '@dxt/shared';
import type { PublicState } from '@dxt/engine';

/**
 * Every word the public client status page prints (S21, D-084), EN and TH. The StatusPage /
 * MStatusPage boards give the labels; the event words are D-084 item 12 (generic per event type,
 * never staff text). Nothing here names a person, an incident number or a root cause.
 */

export type DayKind = 'ok' | 'degraded' | 'outage' | 'none';

export interface StatusWords {
  title: string;
  eyebrow: string;
  states: Record<PublicState, string>;
  day: Record<DayKind, string>;
  maintenance: string;
  dayNote: {
    outage: string;
    degraded: string;
    stayedUp: string;
    ok: string;
    none: string;
    notCounted: string;
  };
  soFar: string;
  noFreshSince: (time: string) => string;
  banner: {
    operational: string;
    stale: string;
    maintenance: string;
    outage: (sites: string) => string;
    degraded: (sites: string) => string;
  };
  lastChecked: (when: string) => string;
  lastConfirmed: (when: string) => string;
  staleBody: string;
  started: (when: string) => string;
  minutesSoFar: (d: string) => string;
  notAffected: (sites: readonly string[]) => string;
  outageNow: string;
  degradedNow: string;
  cadence: (every: string, where: string) => string;
  every: (minutes: { min: number; max: number }) => string;
  places: Record<string, string>;
  list: (names: readonly string[]) => string;
  siteList: (names: readonly string[]) => string;
  websites: string;
  availability: (n: number) => string;
  daysAgo: (n: number) => string;
  today: string;
  uptime: (pct: string) => string;
  noUptime: string;
  dailyAvailability: (site: string, n: number) => string;
  legendNote: string;
  legendNoteTouch: string;
  past: string;
  lastDays: (n: number) => string;
  noEvents: (n: number) => string;
  show: string;
  daysList: string;
  noEventsBody: string;
  resolved: string;
  completed: string;
  footer: string;
  monitoredBy: string;
  window: string;
  windowDays: (n: number) => string;
  language: string;
  close: string;
  details: string;
  daysWithEvents: (n: number) => string;
  viewDays: string;
  withEvents: (n: number) => string;
  allDays: (n: number) => string;
  sheetSub: (n: number, uptime: string) => string;
  allDay: string;
  from: (t: string) => string;
  until: (t: string) => string;
  utc7: string;
  events: Record<'outage' | 'maintenance' | DegradedTrigger, { title: string; body: string }>;
}

const EN_LIST = (names: readonly string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const TH_LIST = (names: readonly string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} และ ${names[names.length - 1]}`;

export type DegradedTrigger = 'slow' | 'key_page' | 'regional' | 'intermittent';

const EN: StatusWords = {
  title: 'Website status',
  eyebrow: 'WEBSITE STATUS',
  states: {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
    maintenance: 'Planned maintenance',
    no_data: 'No live data',
  },
  day: { ok: 'Operational', degraded: 'Degraded', outage: 'Outage', none: 'No data' },
  maintenance: 'Planned maintenance',
  dayNote: {
    outage: 'Counted in uptime',
    degraded: 'Site stayed up · not counted in uptime',
    stayedUp: 'Site stayed up',
    ok: 'No downtime',
    none: 'Not monitored on this day',
    notCounted: 'not counted in uptime',
  },
  soFar: 'so far',
  noFreshSince: (t) => `No fresh results since ${t}`,
  banner: {
    operational: 'All websites are operational',
    stale: 'Live status temporarily unavailable',
    maintenance: 'Planned maintenance in progress',
    outage: (s) => `Outage · ${s}`,
    degraded: (s) => `Degraded performance · ${s}`,
  },
  lastChecked: (w) => `Last checked ${w}`,
  lastConfirmed: (w) => `Last confirmed ${w}`,
  staleBody:
    'Our monitoring isn’t receiving fresh results. This page shows the last confirmed status until checks resume.',
  started: (w) => `Started ${w}`,
  minutesSoFar: (d) => `${d} so far`,
  notAffected: (s) => `${EN_LIST(s)} ${s.length > 1 ? 'are' : 'is'} not affected.`,
  outageNow: 'Visitors can’t reach the website right now. Our team is working on it.',
  degradedNow: 'Some pages are slower than usual right now. The website is still available.',
  cadence: (every, where) => `${every} from ${where}`,
  every: ({ min, max }) =>
    min === max ? (min === 1 ? 'every minute' : `every ${min} minutes`) : `every ${min}–${max} minutes`,
  places: { BKK: 'Bangkok', SIN: 'Singapore', TYO: 'Tokyo' },
  list: (names) =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`,
  siteList: (names) => EN_LIST(names),
  websites: 'Websites',
  availability: (n) => `Availability, last ${n} days`,
  daysAgo: (n) => `${n} days ago`,
  today: 'Today',
  uptime: (p) => `${p} uptime`,
  noUptime: 'Not monitored yet',
  dailyAvailability: (site, n) => `${site} · daily availability, last ${n} days`,
  legendNote: 'Select a day · ← → move · Enter opens · Esc closes',
  legendNoteTouch: 'Tap a site’s bar to see each day',
  past: 'Past incidents',
  lastDays: (n) => `Last ${n} days`,
  noEvents: (n) => `No events in the last ${n} days`,
  show: 'Show',
  daysList: 'Days',
  noEventsBody: 'No outages, slowdowns or planned maintenance.',
  resolved: 'Resolved',
  completed: 'Completed',
  footer: 'All times are Thailand time (UTC+7)',
  monitoredBy: 'Monitored by',
  window: 'Time window',
  windowDays: (n) => `${n} days`,
  language: 'Language',
  close: 'Close',
  details: 'details',
  daysWithEvents: (n) => (n === 0 ? 'No events' : n === 1 ? '1 day with events' : `${n} days with events`),
  viewDays: 'View days',
  withEvents: (n) => `With events (${n})`,
  allDays: (n) => `All ${n} days`,
  sheetSub: (n, u) => `Last ${n} days · ${u}`,
  allDay: 'all day',
  from: (t) => `from ${t}`,
  until: (t) => `until ${t}`,
  utc7: '(UTC+7)',
  events: {
    outage: {
      title: 'Website unreachable',
      body: 'Visitors couldn’t reach the website. It has been working normally since it came back.',
    },
    slow: {
      title: 'Slower loading',
      body: 'Pages loaded more slowly than usual. The site stayed available throughout.',
    },
    key_page: {
      title: 'A key page had problems',
      body: 'An important page was slow or failing to load. The rest of the site stayed available.',
    },
    regional: {
      title: 'Slower loading in one region',
      body: 'Slower loading for visitors in one region. The site stayed available throughout.',
    },
    intermittent: {
      title: 'Short interruptions',
      body: 'Some visitors saw short, repeated interruptions. The site was available most of the time.',
    },
    maintenance: {
      title: 'Planned work',
      body: 'Planned work on the website. Not counted in uptime.',
    },
  },
};

const TH: StatusWords = {
  title: 'สถานะเว็บไซต์',
  eyebrow: 'สถานะเว็บไซต์',
  states: {
    operational: 'ใช้งานได้ปกติ',
    degraded: 'ประสิทธิภาพลดลง',
    outage: 'ใช้งานไม่ได้',
    maintenance: 'ปิดปรับปรุงตามแผน',
    no_data: 'ไม่มีข้อมูลล่าสุด',
  },
  day: { ok: 'ใช้งานได้ปกติ', degraded: 'ประสิทธิภาพลดลง', outage: 'ใช้งานไม่ได้', none: 'ไม่มีข้อมูล' },
  maintenance: 'ปิดปรับปรุงตามแผน',
  dayNote: {
    outage: 'นับรวมในความพร้อมใช้งาน',
    degraded: 'เว็บไซต์ยังเข้าได้ · ไม่นับรวมในความพร้อมใช้งาน',
    stayedUp: 'เว็บไซต์ยังเข้าได้',
    ok: 'ไม่มีช่วงที่ใช้งานไม่ได้',
    none: 'ไม่ได้ตรวจสอบในวันนั้น',
    notCounted: 'ไม่นับรวมในความพร้อมใช้งาน',
  },
  soFar: '(ยังดำเนินอยู่)',
  noFreshSince: (t) => `ระบบตรวจสอบยังไม่ได้รับผลล่าสุดตั้งแต่ ${t}`,
  banner: {
    operational: 'เว็บไซต์ทั้งหมดใช้งานได้ปกติ',
    stale: 'ไม่สามารถแสดงสถานะล่าสุดได้ชั่วคราว',
    maintenance: 'กำลังปิดปรับปรุงตามแผน',
    outage: (s) => `ใช้งานไม่ได้ · ${s}`,
    degraded: (s) => `ประสิทธิภาพลดลง · ${s}`,
  },
  lastChecked: (w) => `ตรวจสอบล่าสุด ${w}`,
  lastConfirmed: (w) => `ยืนยันสถานะล่าสุด ${w}`,
  staleBody: 'ระบบตรวจสอบยังไม่ได้รับผลล่าสุด หน้านี้แสดงสถานะที่ยืนยันล่าสุดจนกว่าการตรวจจะกลับมา',
  started: (w) => `เริ่ม ${w}`,
  minutesSoFar: (d) => `ผ่านมา ${d}`,
  notAffected: (s) => `${TH_LIST(s)} ไม่ได้รับผลกระทบ`,
  outageNow: 'ขณะนี้ผู้เข้าชมเปิดเว็บไซต์ไม่ได้ ทีมงานกำลังแก้ไข',
  degradedNow: 'ขณะนี้บางหน้าโหลดช้ากว่าปกติ เว็บไซต์ยังเข้าใช้งานได้',
  cadence: (every, where) => `${every}จาก${where}`,
  every: ({ min, max }) => (min === max ? `ตรวจทุก ${min} นาที` : `ตรวจทุก ${min}–${max} นาที`),
  places: { BKK: 'กรุงเทพฯ', SIN: 'สิงคโปร์', TYO: 'โตเกียว' },
  list: (names) =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(' ')} และ${names[names.length - 1]}`,
  siteList: (names) => TH_LIST(names),
  websites: 'เว็บไซต์',
  availability: (n) => `ความพร้อมใช้งาน ${n} วันล่าสุด`,
  daysAgo: (n) => `${n} วันก่อน`,
  today: 'วันนี้',
  uptime: (p) => `ความพร้อมใช้งาน ${p}`,
  noUptime: 'ยังไม่ได้เริ่มตรวจสอบ',
  dailyAvailability: (site, n) => `${site} · ความพร้อมใช้งานรายวัน ${n} วัน`,
  legendNote: 'เลือกวัน · ← → เลื่อน · Enter เปิด · Esc ปิด',
  legendNoteTouch: 'แตะแถบของเว็บไซต์เพื่อดูรายละเอียดรายวัน',
  past: 'เหตุการณ์ที่ผ่านมา',
  lastDays: (n) => `${n} วันล่าสุด`,
  noEvents: (n) => `ไม่มีเหตุการณ์ใน ${n} วันล่าสุด`,
  show: 'แสดง',
  daysList: 'รายวัน',
  noEventsBody: 'ไม่มีช่วงที่ใช้งานไม่ได้ โหลดช้า หรือปิดปรับปรุง',
  resolved: 'แก้ไขแล้ว',
  completed: 'เสร็จสิ้น',
  footer: 'เวลาทั้งหมดเป็นเวลาประเทศไทย (UTC+7)',
  monitoredBy: 'ตรวจสอบโดย',
  window: 'ช่วงเวลา',
  windowDays: (n) => `${n} วัน`,
  language: 'ภาษา',
  close: 'ปิด',
  details: 'รายละเอียด',
  daysWithEvents: (n) => (n === 0 ? 'ไม่มีเหตุการณ์' : `มีเหตุการณ์ ${n} วัน`),
  viewDays: 'ดูรายวัน',
  withEvents: (n) => `มีเหตุการณ์ (${n})`,
  allDays: (n) => `ทั้งหมด ${n} วัน`,
  sheetSub: (n, u) => `${n} วันล่าสุด · ${u}`,
  allDay: 'ทั้งวัน',
  from: (t) => `ตั้งแต่ ${t}`,
  until: (t) => `ถึง ${t}`,
  utc7: '(UTC+7)',
  events: {
    outage: {
      title: 'เว็บไซต์เข้าไม่ได้',
      body: 'ผู้เข้าชมเปิดเว็บไซต์ไม่ได้ชั่วคราว ใช้งานได้ตามปกติตั้งแต่กลับมา',
    },
    slow: {
      title: 'โหลดช้า',
      body: 'หน้าเว็บโหลดช้ากว่าปกติ เว็บไซต์ยังเข้าใช้งานได้ตลอดเวลา',
    },
    key_page: {
      title: 'หน้าสำคัญมีปัญหา',
      body: 'หน้าสำคัญหน้าหนึ่งโหลดช้าหรือโหลดไม่ขึ้น ส่วนอื่นของเว็บไซต์ยังใช้งานได้',
    },
    regional: {
      title: 'โหลดช้าในบางภูมิภาค',
      body: 'ผู้เข้าชมในบางภูมิภาคโหลดหน้าเว็บช้าลง เว็บไซต์ยังเข้าใช้งานได้ตลอดเวลา',
    },
    intermittent: {
      title: 'ใช้งานสะดุดเป็นช่วงสั้น ๆ',
      body: 'ผู้เข้าชมบางส่วนพบการสะดุดสั้น ๆ หลายครั้ง เว็บไซต์ใช้งานได้เกือบตลอดเวลา',
    },
    maintenance: {
      title: 'งานปรับปรุงตามแผน',
      body: 'ปิดปรับปรุงเว็บไซต์ตามแผน ไม่นับรวมในความพร้อมใช้งาน',
    },
  },
};

export function wordsFor(lang: ClientLang): StatusWords {
  return lang === 'th' ? TH : EN;
}

/** The degraded event a trigger is worded by; any other client-visible PROBLEM reads as slow. */
export function degradedKey(trigger: Trigger): DegradedTrigger {
  return trigger === 'key_page' || trigger === 'regional' || trigger === 'intermittent' ? trigger : 'slow';
}
