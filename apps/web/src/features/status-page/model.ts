import {
  bangkokWindow,
  clientKindOf,
  isSweepStale,
  publicStateOf,
  siteMonth,
  statusBanner,
  type CauseChange,
  type PublicState,
  type ReportMonth,
  type Span,
  type StatusSiteNow,
} from '@dxt/engine';
import {
  TIER_CONFIG,
  clockMinutes,
  formatClientDay,
  formatClientDuration,
  formatClientTime,
  formatPercent,
  type ClientLang,
  type Tier,
  type Trigger,
} from '@dxt/shared';
import {
  causesOf,
  episodesOf,
  reportSiteInput,
  visibleTrigger,
  type FigureIncident,
  type FigureSite,
} from '@/features/reports/server';
import { degradedKey, wordsFor, type DayKind, type StatusWords } from './copy';

/**
 * The public client status page as data (S21, FR-16, D-084): everything the page prints, already in
 * words, built on the server. It carries only what a client may see — the client and site names, each
 * site's host, states, day cells, uptime and generic event words. Never an incident number, a person,
 * a note, a root cause, a maintenance reason, a tier or a row id (D-084 item 3).
 */

export const STATUS_WINDOWS = [30, 90] as const;
export type StatusWindow = (typeof STATUS_WINDOWS)[number];

export interface StatusSiteRow extends FigureSite {
  /** The primary monitor's host ("www.example.com"), shown under the name. */
  host: string | null;
  status: StatusSiteNow['status'] | null;
  lastCheckedAt: Date | null;
}

export interface StatusInput {
  now: Date;
  lang: ClientLang;
  clientName: string;
  sites: readonly StatusSiteRow[];
  incidents: readonly FigureIncident[];
  maintenance: ReadonlyMap<string, readonly Span[]>;
  stopped: ReadonlyMap<string, readonly Span[]>;
  /** The engine cron's last beat: a fault is judged with the request's own time (it may come from the 20 s keep). */
  sweepAt: Date | null;
  /** Active probe locations ("BKK", "SIN", "TYO"). */
  locations: readonly string[];
}

export interface DayView {
  /** "Fri 25 Sep" (the popover's heading). */
  date: string;
  /** "25 Sep" (the phone's row labels). */
  short: string;
  kind: DayKind;
  maintenance: boolean;
  /** "Degraded · 14 min", "Outage · 7 min so far", "Operational". */
  state: string;
  /** The event's title for that day ("Slower loading"), or null. */
  body: string | null;
  note: string;
  /** "25 Sep · Degraded 14 min · Planned maintenance 22:00–00:00". */
  aria: string;
  /** Anything happened: an outage, a slowdown or maintenance. */
  eventful: boolean;
}

export interface SiteView {
  key: string;
  name: string;
  host: string | null;
  state: PublicState;
  stateLabel: string;
  uptime: string;
  /** "99.98%" alone, for the phone sheet. */
  uptimeValue: string;
  groupLabel: string;
  eventDays: number;
  days: DayView[];
}

export interface EventView {
  key: string;
  kind: 'outage' | 'degraded' | 'maintenance';
  kindLabel: string;
  sites: string;
  when: string;
  status: string;
  title: string;
  body: string;
}

export interface BannerView {
  kind: 'stale' | 'outage' | 'degraded' | 'maintenance' | 'operational';
  title: string;
  lines: string[];
}

/** The page's fixed words (plain strings: they cross to the client components). */
export interface StatusLabels {
  title: string;
  /** The phone board's eyebrow over the client name. */
  eyebrow: string;
  /** The stale banner and badge, for a tab that couldn't fetch a fresh copy. */
  staleTitle: string;
  /** The stale banner's lines and today's note for a tab that expired on its own (§12: "last confirmed"). */
  expiredLines: string[];
  expiredTodayNote: string;
  noLiveData: string;
  show: string;
  daysList: string;
  websites: string;
  today: string;
  legend: Record<DayKind | 'maintenance', string>;
  legendNote: string;
  legendNoteTouch: string;
  past: string;
  noEventsBody: string;
  footer: string;
  monitoredBy: string;
  window: string;
  language: string;
  close: string;
  details: string;
  viewDays: string;
  windowDays: Record<StatusWindow, string>;
}

/** One time window (30 or 90 days): the bars, uptime and past incidents over it. */
export interface WindowView {
  sites: SiteView[];
  events: EventView[];
  availability: string;
  daysAgo: string;
  lastDays: string;
  allDays: string;
  noEvents: string;
  /** Per-site words that take a count, already worked out (the phone sheet). */
  sheet: Record<string, { sub: string; withEvents: string; daysWithEvents: string }>;
}

export interface StatusPageView {
  lang: ClientLang;
  /** When the server built it: an open tab past 5 min without a fresh copy shows the stale state. */
  generatedAt: string;
  clientName: string;
  banner: BannerView;
  labels: StatusLabels;
  /** Desktop opens on 90 days, the phone on 30 (the boards). */
  windows: Record<StatusWindow, WindowView>;
}

const DAY_MS = 86_400_000;
const PLACE_ORDER = ['BKK', 'SIN', 'TYO'];

/** "Fri 25 Sep 10:07 (UTC+7)" / "ศ. 25 ก.ย. 10:07 น. (UTC+7)". */
function stamp(d: Date, lang: ClientLang, w: StatusWords): string {
  return `${formatClientDay(d, lang, { weekday: true })} ${formatClientTime(d, lang)} ${w.utc7}`;
}

/** The drop going on now and the cause the client sees in it (D-084 item 7). */
function openOf(inc: FigureIncident | undefined, causes: readonly CauseChange[] | undefined) {
  if (!inc || !causes) return { trigger: null as Trigger | null, startedAt: null as Date | null };
  const drops = episodesOf(inc);
  const drop = [...drops].reverse().find((e) => e.end === null) ?? null;
  const current = causes.at(-1)!;
  if (!drop) return { trigger: current.trigger, startedAt: null };
  // The drop's first failed check, as the day cells count it — not the moment the cause was confirmed
  // (/verify 11 Dec: "Started 18:09" beside "3 min so far" from 18:06). Only a later change of cause
  // (an internal PROBLEM turning slow) starts the client's clock at that change. A change counts only after
  // the drop's confirm, as the day cells read it (`piecesOf`): a relapse's own cause lands at its confirm.
  // A run of client-visible causes is one Degraded spell (slow → key page doesn't restart it); an internal
  // cause between two visible ones does (slow → SSL → slow: the client saw it end).
  const confirmed = Math.max(drop.start.getTime(), drop.confirmedAt?.getTime() ?? drop.start.getTime());
  let k = causes.length - 1;
  while (k > 0 && causes[k]!.at.getTime() > confirmed && clientKindOf(causes[k - 1]!.trigger, false)) k--;
  const changeAt = causes[k]!.at.getTime();
  const startedAt = drop.severity === 'down' || changeAt <= confirmed ? drop.start : causes[k]!.at;
  return { trigger: current.trigger, startedAt };
}

function cadenceOf(sites: readonly StatusSiteRow[], locations: readonly string[], w: StatusWords): string {
  const mins = sites.map((s) => TIER_CONFIG[s.tier as Tier].intervalSec / 60);
  const places = PLACE_ORDER.filter((c) => locations.includes(c)).map((c) => w.places[c] ?? c);
  if (!mins.length || !places.length) return '';
  return w.cadence(w.every({ min: Math.min(...mins), max: Math.max(...mins) }), w.list(places));
}

/** The maintenance part of a day, as the board's popover words it: "22:00–00:00", "from 22:00", "all day". */
function maintenanceSpanWords(spans: readonly Span[], day: Date, lang: ClientLang, w: StatusWords): string {
  const a = day.getTime();
  const b = a + DAY_MS;
  const parts = spans.filter((s) => s.start.getTime() < b && s.end.getTime() > a);
  return parts
    .map((s) => {
      const startsIn = s.start.getTime() > a;
      const endsIn = s.end.getTime() <= b;
      if (startsIn && endsIn) return `${formatClientTime(s.start, 'en')}–${formatClientTime(s.end, lang)}`;
      if (startsIn) return w.from(formatClientTime(s.start, lang));
      if (endsIn) return w.until(formatClientTime(s.end, lang));
      return w.allDay;
    })
    .join(', ');
}

export function buildStatusPage(input: StatusInput): StatusPageView {
  const { now, lang } = input;
  const w = wordsFor(lang);
  const causesByNumber = new Map(input.incidents.map((i) => [i.number, causesOf(i)] as const));
  const openBySite = new Map(
    input.incidents.filter((i) => i.resolvedAt === null).map((i) => [i.siteId, i] as const),
  );

  const nowRows = input.sites.map((s): StatusSiteNow => {
    const inc = openBySite.get(s.id);
    const open = openOf(inc, inc ? causesByNumber.get(inc.number) : undefined);
    return {
      name: s.name,
      tier: s.tier as Tier,
      status: s.status ?? 'ok',
      openTrigger: open.trigger,
      openStartedAt: open.startedAt,
      lastCheckedAt: s.lastCheckedAt,
    };
  });
  const banner = statusBanner(nowRows, { now, engineFault: isSweepStale(input.sweepAt, now) });
  // What an open tab says once it expires: the oldest site's last check (D-084 item 6), as the server's stale state.
  const checks = nowRows.map((r) => r.lastCheckedAt?.getTime()).filter((t): t is number => t !== undefined);
  const oldestCheck = checks.length ? new Date(Math.min(...checks)) : null;
  const stale = banner.kind === 'stale';

  return {
    lang,
    generatedAt: now.toISOString(),
    clientName: input.clientName,
    banner: bannerView(),
    labels: {
      title: w.title,
      eyebrow: w.eyebrow,
      staleTitle: w.banner.stale,
      expiredLines: [oldestCheck ? w.lastConfirmed(stamp(oldestCheck, lang, w)) : '', w.staleBody].filter(
        Boolean,
      ),
      expiredTodayNote: w.noFreshSince(oldestCheck ? formatClientTime(oldestCheck, lang) : '—'),
      noLiveData: w.states.no_data,
      show: w.show,
      daysList: w.daysList,
      websites: w.websites,
      today: w.today,
      legend: {
        ok: w.day.ok,
        degraded: w.day.degraded,
        outage: w.day.outage,
        none: w.day.none,
        maintenance: w.maintenance,
      },
      legendNote: w.legendNote,
      legendNoteTouch: w.legendNoteTouch,
      past: w.past,
      noEventsBody: w.noEventsBody,
      footer: w.footer,
      monitoredBy: w.monitoredBy,
      window: w.window,
      language: w.language,
      close: w.close,
      details: w.details,
      viewDays: w.viewDays,
      windowDays: { 30: w.windowDays(30), 90: w.windowDays(90) },
    },
    windows: { 30: windowOf(30), 90: windowOf(90) },
  };

  function windowOf(n: StatusWindow): WindowView {
    const window = bangkokWindow(n, now);
    const sites: SiteView[] = input.sites.map((s, idx) => {
      const siteInput = reportSiteInput(s, input.incidents, input.maintenance, input.stopped, causesByNumber);
      const report = siteMonth(siteInput, window);
      const state = stale ? 'no_data' : publicStateOf(nowRows[idx]!, now);
      const spans = input.maintenance.get(s.id) ?? [];
      const dayViews = report.days.map((cell, i) =>
        dayView(cell, window.days[i]!, i === report.days.length - 1, siteInput, causesByNumber, spans),
      );
      if (stale && dayViews.length) {
        const today = dayViews[dayViews.length - 1]!;
        const since = banner.lastCheckedAt ? formatClientTime(banner.lastCheckedAt, lang) : '—';
        dayViews[dayViews.length - 1] = {
          ...today,
          kind: 'none',
          state: w.day.none,
          body: null,
          note: w.noFreshSince(since),
          aria: `${today.short} · ${w.day.none}`,
          eventful: today.maintenance,
        };
      }
      const uptimeValue = report.uptime === null ? null : formatPercent(report.uptime);
      return {
        key: `s${idx}`,
        name: s.name,
        host: s.host,
        state,
        stateLabel: w.states[state],
        uptime: uptimeValue ? w.uptime(uptimeValue) : w.noUptime,
        uptimeValue: uptimeValue ?? '—',
        groupLabel: w.dailyAvailability(s.name, n),
        eventDays: dayViews.filter((d) => d.eventful).length,
        days: dayViews,
      };
    });

    return {
      sites,
      events: eventsOf(window),
      availability: w.availability(n),
      daysAgo: w.daysAgo(n),
      lastDays: w.lastDays(n),
      allDays: w.allDays(n),
      noEvents: w.noEvents(n),
      sheet: Object.fromEntries(
        sites.map((x) => [
          x.key,
          {
            sub: w.sheetSub(n, x.uptime),
            withEvents: w.withEvents(x.eventDays),
            daysWithEvents: w.daysWithEvents(x.eventDays),
          },
        ]),
      ),
    };
  }

  function dayView(
    cell: { kind: DayKind; maintenance: boolean },
    day: Date,
    isToday: boolean,
    siteInput: ReturnType<typeof reportSiteInput>,
    causes: ReadonlyMap<number, [CauseChange, ...CauseChange[]]>,
    spans: readonly Span[],
  ): DayView {
    const date = formatClientDay(day, lang, { weekday: true });
    const short = formatClientDay(day, lang);
    const mnt = cell.maintenance ? maintenanceSpanWords(spans, day, lang, w) : '';
    let state: string = w.day[cell.kind];
    let body: string | null = null;
    let note: string = cell.kind === 'none' ? w.dayNote.none : w.dayNote[cell.kind];
    let minutesWords = '';
    if (cell.kind === 'outage' || cell.kind === 'degraded') {
      // The day alone, through the same engine rule: its minutes and what the client saw.
      const end = Math.min(day.getTime() + DAY_MS, now.getTime());
      const oneDay: ReportMonth = { from: day, to: new Date(end), running: isToday, days: [day] };
      const lines = siteMonth(siteInput, oneDay).incidents.filter((l) => l.kind === cell.kind);
      const minutes = lines.reduce((m, l) => m + l.minutes, 0);
      const live = isToday && lines.some((l) => l.open);
      minutesWords = `${formatClientDuration(minutes, lang)}${live ? ` ${w.soFar}` : ''}`;
      state = `${state} · ${minutesWords}`;
      const first = lines[0];
      if (first) {
        const trig = visibleTrigger(causes.get(first.number)!, first.kind);
        body = cell.kind === 'outage' ? w.events.outage.title : w.events[degradedKey(trig)].title;
      }
    }
    if (mnt) {
      const line = `${w.maintenance} ${mnt} · ${w.dayNote.notCounted}`;
      // A degraded day says "not counted" once (spec-checker); an outage keeps its own note, its part counts.
      note =
        cell.kind === 'ok' || cell.kind === 'none'
          ? line
          : cell.kind === 'degraded'
            ? `${w.dayNote.stayedUp} · ${line}`
            : `${note} · ${line}`;
      if (!body && cell.kind === 'ok') body = w.events.maintenance.title;
    }
    const aria = [
      `${short} · ${w.day[cell.kind]}${minutesWords ? ` ${minutesWords}` : ''}`,
      mnt && `${w.maintenance} ${mnt}`,
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      date,
      short,
      kind: cell.kind,
      maintenance: cell.maintenance,
      state,
      body,
      note,
      aria,
      eventful: cell.kind === 'outage' || cell.kind === 'degraded' || cell.maintenance,
    };
  }

  function bannerView(): BannerView {
    const checked = banner.lastCheckedAt ? w.lastChecked(stamp(banner.lastCheckedAt, lang, w)) : '';
    const cadence = cadenceOf(input.sites, input.locations, w);
    const named = w.siteList(banner.sites);
    const startedLine = banner.since
      ? `${w.started(`${formatClientDay(banner.since, lang, { weekday: true })} ${formatClientTime(banner.since, lang)}`)} · ${w.minutesSoFar(formatClientDuration(clockMinutes(banner.since, now), lang))}`
      : '';
    switch (banner.kind) {
      case 'stale':
        return {
          kind: 'stale',
          title: w.banner.stale,
          lines: [
            banner.lastCheckedAt ? w.lastConfirmed(stamp(banner.lastCheckedAt, lang, w)) : '',
            w.staleBody,
          ].filter(Boolean),
        };
      case 'outage':
        return {
          kind: 'outage',
          title: w.banner.outage(named),
          lines: [[startedLine, checked].filter(Boolean).join(' · '), w.outageNow].filter(Boolean),
        };
      case 'degraded':
        return {
          kind: 'degraded',
          title: w.banner.degraded(named),
          lines: [[startedLine, checked].filter(Boolean).join(' · '), w.degradedNow].filter(Boolean),
        };
      case 'maintenance': {
        const others = input.sites.map((s) => s.name).filter((x) => !banner.sites.includes(x));
        const current = input.sites
          .filter((s) => banner.sites.includes(s.name))
          .flatMap((s) => input.maintenance.get(s.id) ?? [])
          .filter((sp) => sp.start <= now && sp.end > now)
          .sort((a, b) => a.start.getTime() - b.start.getTime())[0];
        const span = current
          ? `${formatClientDay(current.start, lang, { weekday: true })} ${formatClientTime(current.start, 'en')} – ${formatClientDay(current.end, lang, { weekday: true })} ${formatClientTime(current.end, lang)} ${w.utc7}`
          : '';
        return {
          kind: 'maintenance',
          title: w.banner.maintenance,
          lines: [
            [named, span].filter(Boolean).join(' · '),
            others.length ? w.notAffected(others) : '',
            checked,
          ].filter(Boolean),
        };
      }
      default:
        return {
          kind: 'operational',
          title: w.banner.operational,
          lines: [[checked, cadence].filter(Boolean).join(' · ')].filter(Boolean),
        };
    }
  }

  function eventsOf(window: ReportMonth): EventView[] {
    const out: (EventView & { at: number })[] = [];
    input.sites.forEach((s) => {
      const report = siteMonth(
        reportSiteInput(s, input.incidents, input.maintenance, input.stopped, causesByNumber),
        window,
      );
      for (const line of report.incidents) {
        if (line.open) continue; // the banner carries what is going on now
        const trig = visibleTrigger(causesByNumber.get(line.number)!, line.kind);
        const ev = line.kind === 'outage' ? w.events.outage : w.events[degradedKey(trig)];
        out.push({
          key: `e${out.length}`,
          at: line.startedAt.getTime(),
          kind: line.kind,
          kindLabel: line.kind === 'outage' ? w.states.outage : w.states.degraded,
          sites: s.name,
          when: `${formatClientDay(line.startedAt, lang)} ${formatClientTime(line.startedAt, lang)} · ${formatClientDuration(line.minutes, lang)}`,
          status: w.resolved,
          title: ev.title,
          body: ev.body,
        });
      }
    });
    // Planned maintenance that ended inside the window; one window on several sites is one event.
    const groups = new Map<string, { start: Date; end: Date; sites: string[] }>();
    for (const s of input.sites) {
      for (const sp of input.maintenance.get(s.id) ?? []) {
        if (sp.end > now || sp.end <= window.from) continue;
        const k = `${sp.start.getTime()}-${sp.end.getTime()}`;
        const g = groups.get(k) ?? { start: sp.start, end: sp.end, sites: [] };
        g.sites.push(s.name);
        groups.set(k, g);
      }
    }
    for (const g of groups.values()) {
      out.push({
        key: `e${out.length}`,
        at: g.start.getTime(),
        kind: 'maintenance',
        kindLabel: w.maintenance,
        sites: w.siteList(g.sites),
        when: `${formatClientDay(g.start, lang)} ${formatClientTime(g.start, lang)} · ${formatClientDuration(clockMinutes(g.start, g.end), lang)}`,
        status: w.completed,
        title: w.events.maintenance.title,
        body: w.events.maintenance.body,
      });
    }
    return out.sort((a, b) => b.at - a.at).map(({ at: _at, ...e }) => e);
  }
}

/** Reads `?lang=` safely: anything else is the client's own language. */
export function statusParams(
  params: { lang?: string | readonly string[] },
  fallback: ClientLang,
): ClientLang {
  const l = typeof params.lang === 'string' || params.lang === undefined ? params.lang : params.lang[0];
  return l === 'th' || l === 'en' ? l : fallback;
}
