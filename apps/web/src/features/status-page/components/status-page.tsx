'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AuraProvider, Badge, Dialog, IconButton, SegmentedControl, type Tone } from '@jirawatpyk/aura-react';
import {
  IconBan,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconCircleCheck,
  IconCircleDotDashed,
  IconTriangleAlert,
  IconX,
} from '@jirawatpyk/aura-react/icons';
import type { PublicState } from '@dxt/engine';

const REFRESH_MS = 60_000;
const EXPIRE_MS = 5 * 60_000;
import './status-page.css';
import type {
  BannerView,
  DayView,
  EventView,
  SiteView,
  StatusPageView,
  StatusWindow,
  WindowView,
} from '../model';

/**
 * The public client status page (S21, FR-16, boards StatusPage / MStatusPage, D-084). Renders the
 * server-built view only: every word is already worked out, nothing here reads data. Desktop (md+)
 * opens on 90 days with a popover per day; the phone opens on 30 days, each site's bars one button
 * that opens its days in a sheet. "Get updates" is a later slice (D-084 item 2), so it isn't drawn.
 */
export function StatusPage({ view }: { view: StatusPageView }) {
  const { labels } = view;
  const router = useRouter();
  // An open tab asks for a fresh copy every minute while it is shown. If none arrives for 5 min (the
  // connection or the server is down), it stops vouching for what it shows: the stale state, nothing
  // green (spec §12, D-084 item 6).
  // The age is the browser's own time since this copy arrived, never its clock against the server's: a
  // visitor's clock 10 min fast would otherwise expire every copy, and one slow would keep a dead page
  // green (spec-checker). `expiredCopy` names the copy that expired, so a fresh one is live at once.
  const arrived = useRef<{ copy: string; at: number } | null>(null);
  const [expiredCopy, setExpiredCopy] = useState<string | null>(null);
  useEffect(() => {
    arrived.current = { copy: view.generatedAt, at: Date.now() };
  }, [view.generatedAt]);
  useEffect(() => {
    const check = () => {
      const a = arrived.current;
      if (a && Date.now() - a.at > EXPIRE_MS) setExpiredCopy(a.copy);
    };
    const id = setInterval(() => {
      check();
      if (document.visibilityState === 'visible') router.refresh();
    }, REFRESH_MS);
    // Back from the background: a fresh copy at once, not after the next tick (code review).
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      check();
      router.refresh();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', back);
    };
  }, [router]);
  const expired = expiredCopy === view.generatedAt;
  const banner: BannerView = expired
    ? { kind: 'stale', title: labels.staleTitle, lines: labels.expiredLines }
    : view.banner;
  return (
    <AuraProvider locale={view.lang} linkComponent={Link}>
      <div className="flex min-h-dvh flex-col bg-bg-canvas text-fg-primary" lang={view.lang}>
        <Header view={view} />
        <main className="mx-auto box-border flex w-full max-w-240 flex-col gap-4 px-4 pt-5 pb-6 md:gap-7 md:px-10 md:pt-9 md:pb-8">
          <div className="flex flex-col gap-0.5 md:hidden">
            <span className="font-mono text-xs text-fg-secondary">{labels.eyebrow}</span>
            <h1 className="m-0 font-display text-2xl leading-tight font-semibold">{view.clientName}</h1>
          </div>
          <Banner banner={banner} />
          <div className="hidden flex-col gap-7 lg:flex">
            <Windowed view={view} initial={90} phone={false} expired={expired} />
          </div>
          <div className="flex flex-col gap-4 md:gap-7 lg:hidden">
            <Windowed view={view} initial={30} phone expired={expired} />
          </div>
          <Footer view={view} />
        </main>
      </div>
    </AuraProvider>
  );
}

function Header({ view }: { view: StatusPageView }) {
  const router = useRouter();
  const pathname = usePathname();
  const pick = (v: string) =>
    router.replace(`${pathname}?lang=${v === 'TH' ? 'th' : 'en'}`, { scroll: false });
  return (
    <header className="shrink-0 border-b border-border-default bg-bg-surface md:border-t">
      {/* No logo storage yet (D-084 item 10): the phone's header keeps only the language; its title is below. */}
      <div className="mx-auto flex h-15 w-full max-w-240 items-center justify-end gap-2 pr-3 pl-4 md:h-18 md:justify-between md:px-10">
        <div className="hidden flex-col leading-snug md:flex">
          <h1 className="m-0 text-base font-semibold">{view.clientName}</h1>
          <span className="text-xs text-fg-secondary">{view.labels.title}</span>
        </div>
        {/* AURA's control sets align-self: flex-start, so as the row's own child it sat at the header's top edge */}
        <div className="flex">
          <SegmentedControl
            label={view.labels.language}
            options={['EN', 'TH']}
            value={view.lang === 'th' ? 'TH' : 'EN'}
            onChange={pick}
            size="sm"
            touchHeight
          />
        </div>
      </div>
    </header>
  );
}

const BANNER: Record<BannerView['kind'], { box: string; chip: string; icon: ReactElement }> = {
  operational: {
    box: 'bg-alert-success-bg border-alert-success-border',
    chip: 'bg-status-ready-bg text-status-ready-fg',
    icon: <IconCheck />,
  },
  stale: {
    box: 'bg-status-neutral-bg border-border-default',
    chip: 'bg-bg-surface text-fg-secondary',
    icon: <IconCircleDotDashed />,
  },
  maintenance: {
    box: 'bg-status-neutral-bg border-border-default',
    chip: 'bg-bg-surface text-fg-secondary',
    icon: <IconCalendar />,
  },
  // No board draws "degraded now" (D-084 item 8): the warning tone, between outage and maintenance.
  degraded: {
    box: 'bg-alert-warning-bg border-alert-warning-border',
    chip: 'bg-status-warning-bg text-status-warning-fg',
    icon: <IconTriangleAlert />,
  },
  outage: {
    box: 'bg-alert-danger-bg border-alert-danger-border',
    chip: 'bg-status-blocked-bg text-status-blocked-fg',
    icon: <IconBan />,
  },
};

function Banner({ banner }: { banner: BannerView }) {
  const look = BANNER[banner.kind];
  return (
    <section
      className={`flex items-start gap-3 rounded-aura-lg border px-4 py-3.5 md:gap-4 md:px-6 md:py-5 ${look.box}`}
    >
      <span
        aria-hidden
        className={`flex size-8 shrink-0 items-center justify-center rounded-aura-full md:size-10 ${look.chip}`}
      >
        {look.icon}
      </span>
      <div className="flex min-w-0 grow flex-col gap-0.5 leading-snug md:gap-1">
        <h2 aria-live="polite" className="m-0 text-base font-semibold md:text-xl">
          {banner.title}
        </h2>
        {banner.lines.map((l, i) => (
          <p
            key={i}
            className={`m-0 text-xs md:text-sm ${i > 0 && (banner.kind === 'outage' || banner.kind === 'degraded') ? 'text-fg-primary' : 'text-fg-secondary'}`}
          >
            {l}
          </p>
        ))}
      </div>
    </section>
  );
}

const STATE_BADGE: Record<
  PublicState,
  { tone: Tone; variant: 'soft' | 'solid' | 'outline'; icon: ReactElement }
> = {
  operational: { tone: 'success', variant: 'soft', icon: <IconCircleCheck /> },
  degraded: { tone: 'warning', variant: 'soft', icon: <IconTriangleAlert /> },
  outage: { tone: 'danger', variant: 'solid', icon: <IconBan /> },
  maintenance: { tone: 'neutral', variant: 'soft', icon: <IconCalendar /> },
  no_data: { tone: 'neutral', variant: 'outline', icon: <IconCircleDotDashed /> },
};

const EVENT_BADGE: Record<
  EventView['kind'],
  { tone: Tone; variant: 'soft' | 'outline'; icon: ReactElement }
> = {
  outage: { tone: 'danger', variant: 'outline', icon: <IconBan /> },
  degraded: { tone: 'warning', variant: 'soft', icon: <IconTriangleAlert /> },
  maintenance: { tone: 'neutral', variant: 'soft', icon: <IconCalendar /> },
};

function StateBadge({ site }: { site: SiteView }) {
  const b = STATE_BADGE[site.state];
  return (
    <Badge tone={b.tone} variant={b.variant} icon={b.icon}>
      {site.stateLabel}
    </Badge>
  );
}

/** The window switch, the sites' bars and the past incidents: one per layout, each with its own window. */
function Windowed({
  view,
  initial,
  phone,
  expired,
}: {
  view: StatusPageView;
  initial: StatusWindow;
  phone: boolean;
  expired: boolean;
}) {
  const [days, setDays] = useState<StatusWindow>(initial);
  // One day popover on the page at a time, as the board (spec-checker): opening a day closes any other site's.
  const [pop, setPop] = useState<{ site: string; days: StatusWindow; i: number } | null>(null);
  const shown = view.windows[days];
  const win: WindowView = expired
    ? {
        ...shown,
        // as the server's stale state: "No live data", and today's cell no data (D-084 item 6)
        sites: shown.sites.map((s) => ({
          ...s,
          state: 'no_data' as const,
          stateLabel: view.labels.noLiveData,
          days: s.days.map((d, i) =>
            i === s.days.length - 1
              ? {
                  ...d,
                  kind: 'none' as const,
                  state: view.labels.legend.none,
                  body: null,
                  note: view.labels.expiredTodayNote,
                  aria: `${d.short} · ${view.labels.legend.none}`,
                  eventful: d.maintenance,
                }
              : d,
          ),
        })),
      }
    : shown;
  const { labels } = view;
  const control = (
    <SegmentedControl
      label={labels.window}
      options={[
        { value: '30', label: labels.windowDays[30] },
        { value: '90', label: labels.windowDays[90] },
      ]}
      value={String(days)}
      onChange={(v) => {
        // a popover left open in the other window doesn't come back with it (spec-checker)
        setPop(null);
        setDays(v === '30' ? 30 : 90);
      }}
      size="sm"
      touchHeight={phone}
    />
  );
  return (
    <>
      <section className="flex flex-col gap-2 md:gap-3" aria-labelledby={`websites-${phone ? 'p' : 'd'}`}>
        <div className="flex items-center justify-between gap-2 md:gap-4">
          <div className="flex flex-col leading-snug md:flex-row md:items-baseline md:gap-3">
            <h2 id={`websites-${phone ? 'p' : 'd'}`} className="m-0 text-base font-semibold md:text-xl">
              {labels.websites}
            </h2>
            <span className="text-xs text-fg-secondary md:text-sm">{win.availability}</span>
          </div>
          {control}
        </div>
        <div
          className={`border border-border-default bg-bg-surface ${phone ? 'rounded-aura-lg' : 'rounded-aura-card-radius'}`}
        >
          {win.sites.map((s) =>
            phone ? (
              <PhoneSite key={`${s.key}-${days}`} site={s} win={win} view={view} />
            ) : (
              <DesktopSite
                key={`${s.key}-${days}`}
                site={s}
                win={win}
                view={view}
                days={days}
                open={pop?.site === s.key && pop.days === days ? pop.i : null}
                setOpen={(i) => setPop(i === null ? null : { site: s.key, days, i })}
              />
            ),
          )}
          <Legend view={view} phone={phone} />
        </div>
      </section>
      <PastIncidents
        events={win.events}
        title={labels.past}
        sub={win.lastDays}
        empty={win.noEvents}
        view={view}
      />
    </>
  );
}

function DayBar({ d, x = true, className = '' }: { d: DayView; x?: boolean; className?: string }) {
  return (
    <span
      className={`dxt-day ${className}`}
      data-k={d.kind}
      data-m={d.maintenance ? '1' : '0'}
      data-x={x ? '1' : '0'}
    />
  );
}

/** Desktop: one Tab stop per site, ← → between days, Enter opens the day, Esc closes (the board's legend). */
function DesktopSite({
  site,
  win,
  view,
  days,
  open,
  setOpen,
}: {
  site: SiteView;
  win: WindowView;
  view: StatusPageView;
  days: StatusWindow;
  open: number | null;
  setOpen: (i: number | null) => void;
}) {
  const [focus, setFocus] = useState(site.days.length - 1);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const popId = `daypop-${site.key}-${days}`;

  useEffect(() => {
    if (open === null) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, setOpen]);

  const move = (i: number) => {
    const next = Math.max(0, Math.min(site.days.length - 1, i));
    setFocus(next);
    if (open !== null) setOpen(next);
    buttons.current[next]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const keys: Record<string, number> = {
      ArrowLeft: i - 1,
      ArrowRight: i + 1,
      ArrowUp: i - 1,
      ArrowDown: i + 1,
      Home: 0,
      End: site.days.length - 1,
    };
    if (e.key in keys) {
      e.preventDefault();
      move(keys[e.key]!);
    } else if (e.key === 'Escape' && open !== null) {
      e.preventDefault();
      setOpen(null);
    }
  };
  const close = () => {
    const i = open;
    setOpen(null);
    if (i !== null) buttons.current[i]?.focus();
  };

  const d = open === null ? null : site.days[open]!;
  const pct = open === null ? 50 : ((open + 0.5) / site.days.length) * 100;
  const edge = pct < 18 ? 'left' : pct > 82 ? 'right' : 'center';

  return (
    <div className="flex flex-col gap-3 border-b border-border-default px-6 py-5">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col leading-snug">
          <span className="text-base font-semibold">{site.name}</span>
          {site.host && <span className="truncate text-xs text-fg-secondary">{site.host}</span>}
        </div>
        <StateBadge site={site} />
      </div>
      <div className="relative" ref={wrap}>
        <div
          role="group"
          aria-label={site.groupLabel}
          aria-describedby="dxt-daykeys"
          className={`dxt-bars grid h-10 ${days === 90 ? 'gap-0.5' : 'gap-1'}`}
          style={{ gridTemplateColumns: `repeat(${site.days.length}, minmax(0, 1fr))` }}
        >
          {site.days.map((day, i) => (
            <button
              key={i}
              ref={(el) => {
                buttons.current[i] = el;
              }}
              type="button"
              className="dxt-day-btn"
              tabIndex={i === focus ? 0 : -1}
              aria-label={day.aria}
              aria-haspopup="dialog"
              aria-expanded={open === i}
              aria-controls={open === i ? popId : undefined}
              onClick={() => setOpen(open === i ? null : i)}
              onKeyDown={(e) => onKey(e, i)}
              onFocus={() => setFocus(i)}
            >
              <DayBar d={day} x={days === 30} />
            </button>
          ))}
        </div>
        {d && (
          <div
            role="dialog"
            id={popId}
            aria-label={`${d.date} · ${view.labels.details}`}
            onKeyDown={(e) => e.key === 'Escape' && close()}
            className={`absolute bottom-full z-10 mb-2.5 box-border flex w-72 flex-col gap-1.5 rounded-aura-md border border-border-control bg-bg-surface px-3.5 py-3 leading-snug shadow-aura-overlay ${
              edge === 'left'
                ? '-translate-x-6'
                : edge === 'right'
                  ? '-translate-x-[calc(100%-var(--spacing)*6)]'
                  : '-translate-x-1/2'
            }`}
            style={{ left: `${pct}%` }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{d.date}</span>
              <IconButton icon={<IconX />} label={view.labels.close} size="sm" onClick={close} />
            </div>
            <span className="flex items-center gap-2 text-sm font-medium">
              <span className="dxt-sw h-3.5">
                <DayBar d={d} x={false} className="h-3.5" />
              </span>
              {d.state}
            </span>
            {d.body && <span className="text-xs">{d.body}</span>}
            <span className="text-xs text-fg-secondary">{d.note}</span>
            {/* the arrow points at the day: under the popover, at the same edge rule */}
            <span
              aria-hidden
              className={`absolute top-full -mt-1.5 size-2.5 rotate-45 border-r border-b border-border-control bg-bg-surface ${
                // half the 10 px arrow, so its tip sits on the day's centre (board: −5 px)
                edge === 'left'
                  ? 'left-6 -ml-1.25'
                  : edge === 'right'
                    ? 'right-6 -mr-1.25'
                    : 'left-1/2 -ml-1.25'
              }`}
            />
          </div>
        )}
      </div>
      <div className="flex justify-between text-xs text-fg-secondary">
        <span>{win.daysAgo}</span>
        <span className="font-semibold text-fg-primary">{site.uptime}</span>
        <span>{view.labels.today}</span>
      </div>
    </div>
  );
}

/** Phone: the bars are one button; its days open in a sheet (MStatusPage). 90 days wrap into rows of 30. */
function PhoneSite({ site, win, view }: { site: SiteView; win: WindowView; view: StatusPageView }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'events' | 'all'>('events');
  const strip = useRef<HTMLButtonElement>(null);
  const words = win.sheet[site.key]!;
  const rows: DayView[][] = [];
  for (let i = 0; i < site.days.length; i += 30) rows.push(site.days.slice(i, i + 30));
  const shown = [...site.days].reverse().filter((d) => filter === 'all' || d.eventful);

  return (
    <div className="flex flex-col gap-0.5 border-b border-border-default px-4 pt-3 pb-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col leading-snug">
          <span className="text-sm font-semibold">{site.name}</span>
          {site.host && <span className="truncate text-xs text-fg-secondary">{site.host}</span>}
        </div>
        <StateBadge site={site} />
      </div>
      <button
        ref={strip}
        type="button"
        className="dxt-strip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${site.groupLabel} · ${site.uptime} · ${words.daysWithEvents} · ${view.labels.viewDays}`}
        onClick={() => {
          setFilter(site.eventDays > 0 ? 'events' : 'all');
          setOpen(true);
        }}
      >
        {rows.map((row, r) => (
          <span key={r} className="flex flex-col gap-0.5">
            {rows.length > 1 && (
              <span className="block text-xs leading-tight text-fg-secondary">
                {`${row[0]!.short} – ${row.at(-1)!.short}`}
              </span>
            )}
            <span
              className="dxt-bars grid h-8 items-end gap-0.5"
              style={{ gridTemplateColumns: 'repeat(30, minmax(0, 1fr))' }}
            >
              {row.map((d, i) => (
                <DayBar key={i} d={d} x={false} />
              ))}
            </span>
          </span>
        ))}
        <span className="flex justify-between text-xs text-fg-secondary">
          <span>{win.daysAgo}</span>
          <span className="font-semibold text-fg-primary">{site.uptime}</span>
          <span>{view.labels.today}</span>
        </span>
        <span className="flex items-center justify-between gap-2 text-xs leading-snug">
          <span className="text-fg-secondary">{words.daysWithEvents}</span>
          <span className="inline-flex items-center gap-0.5 font-medium text-fg-accent">
            {view.labels.viewDays}
            <IconChevronRight size="sm" aria-hidden />
          </span>
        </span>
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        finalFocus={strip}
        size="sm"
        lang={view.lang}
        title={site.name}
        description={words.sub}
      >
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label={view.labels.show}
            options={[
              { value: 'events', label: words.withEvents },
              { value: 'all', label: win.allDays },
            ]}
            value={filter}
            onChange={(v) => setFilter(v === 'all' ? 'all' : 'events')}
            touchHeight="always"
          />
          {shown.length === 0 ? (
            <div className="flex flex-col gap-1 py-4 text-center">
              <span className="text-sm font-semibold">{win.noEvents}</span>
              <span className="text-xs text-fg-secondary">{view.labels.noEventsBody}</span>
            </div>
          ) : (
            <ul aria-label={view.labels.daysList} className="m-0 flex list-none flex-col p-0">
              {shown.map((d, i) => (
                <li key={i} className="flex min-h-11 gap-2.5 border-t border-border-subtle py-2.5">
                  <span className="dxt-sw flex items-start pt-1">
                    <DayBar d={d} x={false} className="h-4" />
                  </span>
                  <span className="flex min-w-0 grow flex-col gap-0.5 leading-snug">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="text-sm font-semibold">{d.date}</span>
                      <span className="text-sm font-medium">{d.state}</span>
                    </span>
                    {d.body && <span className="text-xs">{d.body}</span>}
                    <span className="text-xs text-fg-secondary">{d.note}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
    </div>
  );
}

function Legend({ view, phone }: { view: StatusPageView; phone: boolean }) {
  const { legend } = view.labels;
  const swatch = (kind: DayView['kind'], m: boolean, h: string, label: string) => (
    <span className="flex items-end gap-1.5">
      <span className="dxt-sw">
        <span className={`dxt-day ${h}`} data-k={kind} data-m={m ? '1' : '0'} data-x="0" />
      </span>
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-b-aura-card-radius bg-bg-canvas px-4 py-2 text-xs leading-snug text-fg-secondary lg:gap-x-5 lg:gap-y-2 lg:px-6 lg:py-3">
      {/* the phone board's swatches are 10 / 13 / 16 px, the desktop's 12 / 16 / 20 */}
      {swatch('ok', false, 'h-2.5 lg:h-3', legend.ok)}
      {swatch('degraded', false, 'h-3.25 lg:h-4', legend.degraded)}
      {swatch('outage', false, 'h-4 lg:h-5', legend.outage)}
      {swatch('ok', true, 'h-2.5 lg:h-3', legend.maintenance)}
      {swatch('none', false, 'h-2.5 lg:h-3', legend.none)}
      {phone ? (
        <span className="w-full">{view.labels.legendNoteTouch}</span>
      ) : (
        <span id="dxt-daykeys" className="ml-auto">
          {view.labels.legendNote}
        </span>
      )}
    </div>
  );
}

function PastIncidents({
  events,
  title,
  sub,
  empty,
  view,
}: {
  events: EventView[];
  title: string;
  sub: string;
  empty: string;
  view: StatusPageView;
}) {
  return (
    <section className="flex flex-col gap-2 md:gap-3">
      <div className="flex items-baseline justify-between gap-3 md:justify-start">
        <h2 className="m-0 text-base font-semibold md:text-xl">{title}</h2>
        <span className="text-xs text-fg-secondary md:text-sm">{sub}</span>
      </div>
      {events.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-aura-lg border border-border-default bg-bg-surface px-4 py-4 md:px-6">
          <span className="text-sm font-semibold">{empty}</span>
          <span className="text-xs text-fg-secondary md:text-sm">{view.labels.noEventsBody}</span>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0 md:gap-3">
          {events.map((e) => {
            const b = EVENT_BADGE[e.kind];
            return (
              <li
                key={e.key}
                className="flex flex-col gap-1 rounded-aura-md border border-border-default bg-bg-surface px-3.5 py-2.5 md:gap-1.5 md:rounded-aura-lg md:px-6 md:py-4"
              >
                <div className="flex flex-wrap items-center gap-2 md:gap-2.5">
                  <Badge tone={b.tone} variant={b.variant} icon={b.icon}>
                    {e.kindLabel}
                  </Badge>
                  <span className="hidden text-base font-semibold md:inline">{e.sites}</span>
                  <span className="ml-auto text-xs text-fg-secondary">{e.when}</span>
                </div>
                <span className="text-sm font-semibold leading-snug md:hidden">{e.sites}</span>
                <p className="m-0 text-xs leading-relaxed md:text-sm">
                  <span className="font-semibold">{e.status}</span> —{' '}
                  <span className="text-fg-secondary lg:text-fg-primary">{e.body}</span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Footer({ view }: { view: StatusPageView }) {
  return (
    <footer className="pt-1 text-xs text-fg-secondary">
      <p className="m-0 text-center lg:hidden">{`${view.labels.footer} · ${view.labels.monitoredBy} DxT`}</p>
      <div className="hidden items-center justify-between lg:flex">
        <span>{view.labels.footer}</span>
        <span className="flex items-center gap-1.5">
          {view.labels.monitoredBy}
          <span className="inline-flex h-5 items-center gap-1 rounded-aura-sm bg-bg-surface-strong px-1.5 font-display text-xs font-semibold text-fg-inverted">
            DxT
            <span aria-hidden className="size-1 rounded-aura-full bg-[var(--aura-accent-dot)]" />
          </span>
        </span>
      </div>
    </footer>
  );
}
