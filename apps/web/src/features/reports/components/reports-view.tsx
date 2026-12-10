'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  PageHeader,
  SegmentedControl,
  Stat,
  StatusPill,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from '@jirawatpyk/aura-react';
import {
  IconBell,
  IconChartColumn,
  IconFileText,
  IconChevronRight,
  IconClock,
  IconExternalLink,
  IconEye,
  IconInfo,
  IconMail,
  IconPencil,
} from '@jirawatpyk/aura-react/icons';
import { monthLabel } from '../month';
import { SEND_WORDS } from '../send-state';
import { incidentsShort, REPORT_STATUS as STATUS, statusNote } from '../words';
import type { ReportRow, ReportsPage } from '../page-data';
import { deliveryMeta, scheduledCards } from '../scheduled';
import { ScheduledReports } from './scheduled-reports';
import { SendDialog } from './send-dialog';

const STAT_ICONS = [
  <IconChartColumn key="u" />,
  <IconClock key="d" />,
  <IconBell key="i" />,
  <IconMail key="s" />,
];

/** Why a Viewer's Preview / Open PDF is off (PRD §3: Download uptime reports — Admin, Responder, Stakeholder). */
const VIEW_ONLY = 'Viewers see the figures; opening the PDF is for Admins, Responders and Stakeholders.';

const RULE_BASE =
  'Tier 1 clients first. Incidents = what the client sees: Outage (a DOWN) and Degraded (a slow, key-page, regional or intermittent PROBLEM). SSL, domain, keyword and blocked-check PROBLEMs stay internal and aren’t counted.';
/** The phone's sentence (MReports) and the desktop's (Reports S20b). */
const RULE = `${RULE_BASE} A report can’t go out while one of its incidents has no root cause.`;
const RULE_XL = `${RULE_BASE} A report can’t go out — automatically or by hand — while one of its incidents has no root cause.`;

function ReportCell({ r }: { r: ReportRow }) {
  // S20b: where sending stands (D-083); S20's draft status while there is no draft to send.
  const pill = r.send.pill ?? STATUS[r.status];
  return (
    <span className="flex flex-col items-start gap-1.5">
      <StatusPill
        wrap
        tone={pill.tone === 'ready' ? 'ready' : pill.tone === 'warning' ? 'warning' : 'neutral'}
      >
        {pill.words}
      </StatusPill>
      {r.changedNote && <span className="max-w-56 text-xs text-fg-secondary">{r.changedNote}</span>}
      {r.needsRootCause && (
        <Badge tone="warning" variant="outline" icon={<IconPencil />}>
          Needs root cause
        </Badge>
      )}
    </span>
  );
}

// Always rendered with `linkComponent="a"`: AURA's default link is next/link, which prefetches —
// that would print a PDF per visible row on every page view and use up the preview limit (CI, S20).
const pdfHref = (r: ReportRow, month: string) => `/api/reports/${r.clientId}/${month}`;

/** Why Send can't be pressed, in words wherever Send is (never only in a tooltip, §14.16, §42 item 6). */
function SendOff({ reason, small }: { reason: string; small?: boolean }) {
  return (
    <p className={`m-0 flex gap-1.5 text-fg-secondary ${small ? 'text-xs' : 'text-sm'}`}>
      <span className="flex pt-0.5" aria-hidden>
        <IconInfo size="sm" />
      </span>
      {reason}
    </p>
  );
}

/** "What counts": the full rule from xl; below it one line with More / Less (§42 item 3). */
function RuleNote() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <div className="rounded-aura-lg border border-border-default bg-bg-surface text-sm xl:hidden">
        <div className="flex items-center gap-1.5 py-1 pr-1.5 pl-3.5">
          <span className="flex text-fg-secondary" aria-hidden>
            <IconInfo size="sm" />
          </span>
          <span className="min-w-0 grow">
            <b>What counts</b> <span className="text-xs text-fg-secondary">· what the client sees</span>
          </span>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((o) => !o)}
            className="min-h-11 min-w-11 shrink-0 rounded-aura-sm px-1 font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {open ? 'Less' : 'More'}
          </button>
        </div>
        <p id={id} hidden={!open} className="m-0 px-3.5 pb-3 text-fg-secondary">
          {RULE}
        </p>
      </div>
    </>
  );
}

/**
 * `/reports` — Uptime reports (boards Reports, MReports, MReportsDark; spec §5, §12, §14.12, §42; S20,
 * D-072, D-073). From xl the table; below it one card per client (two per row from md), the whole card
 * opening a sheet with the rest and the actions.
 */
export function ReportsView({
  data,
  asOf,
  now,
  canOpen,
  canSwitch = false,
  sender = '',
  fromAddress = 'reports@',
}: {
  data: ReportsPage;
  asOf: string;
  /** When the page was read (ISO), for the switches' next-run lines. */
  now: string;
  /** Only an Admin switches the scheduled reports (D-083 item 8). */
  canSwitch?: boolean;
  /** The signed-in person's name, for "sent as …" (D-083). */
  sender?: string;
  /** The reports sender's address. */
  fromAddress?: string;
  /** Opening the PDF: Admins, Responders, Stakeholders; a Viewer sees the figures only (PRD §3 "Download uptime reports"). */
  canOpen: boolean;
}) {
  const router = useRouter();
  const closed = monthLabel(data.closed, { short: true });
  const running = monthLabel(data.runningMonth, { short: true });
  const preview = data.running ? 'Preview draft' : 'Preview';
  const openWords = data.running ? 'Open preview draft' : 'Open PDF';
  const [sheet, setSheet] = useState<ReportRow | null>(null);
  // the last one opened stays in the sheet while it animates closed (no blank title), as MAuditLog
  const [last, setLast] = useState<ReportRow | null>(null);
  if (sheet && sheet !== last) setLast(sheet);
  const shown = sheet ?? last;
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const [sending, setSending] = useState<ReportRow | null>(null);
  const [sendIsOpen, setSendIsOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(0);
  // focus goes back to the card the sheet came from once the confirm closes (below xl)
  const sendFrom = useRef<string | null>(null);
  const openSend = (r: ReportRow) => {
    sendFrom.current = sheet ? r.clientId : null;
    setSheet(null);
    setSendOpen((n) => n + 1);
    setSending(r);
    setSendIsOpen(true);
  };
  const known = data.rows.filter((r) => r.delivery !== null);
  const automaticClients = known.filter((r) => r.delivery === 'auto').map((r) => r.client);
  // the Monthly switch off: nothing goes by itself (D-083 item 8); the Monthly card still names who
  // goes automatically once it is back on (spec re-check, 10 Dec)
  const autoClients = data.switches.monthly ? automaticClients : [];
  // one reason every row shares is said once under the table, not on each row (D-083 item 9)
  const shared =
    data.rows.length > 1 &&
    data.rows.every((r) => r.send.reason && r.send.reason === data.rows[0]!.send.reason)
      ? data.rows[0]!.send.reason
      : null;
  const delivery = known.length && data.switches.monthly ? deliveryMeta(autoClients, known.length) : null;

  const [pending, startTransition] = useTransition();
  // the chosen month shows at once; the figures follow when the server answers
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedFor, setPickedFor] = useState(data.month);
  if (pickedFor !== data.month) {
    setPickedFor(data.month);
    setPicked(null);
  }
  const monthSwitch = (fullWidth: boolean) => (
    <SegmentedControl
      label="Month"
      size="sm"
      fullWidth={fullWidth}
      touchHeight={fullWidth ? 'always' : true}
      options={[closed, running]}
      value={picked ?? (data.running ? running : closed)}
      onChange={(v) => {
        setPicked(v);
        startTransition(() =>
          router.push(v === running ? `/reports?month=${data.runningMonth}` : '/reports', { scroll: false }),
        );
      }}
    />
  );

  const focusCard = useRef<string | null>(null);
  // back to the card it came from once the sheet is gone (after React rendered: apps/web CLAUDE.md → Testing)
  useEffect(() => {
    if (sheet || !focusCard.current) return;
    cards.current.get(focusCard.current)?.focus();
    focusCard.current = null;
  }, [sheet]);
  useEffect(() => {
    if (sendIsOpen || !sendFrom.current) return;
    cards.current.get(sendFrom.current)?.focus();
    sendFrom.current = null;
  }, [sendIsOpen]);
  const closeSheet = () => {
    focusCard.current = sheet?.clientId ?? null;
    setSheet(null);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        titleHideBelow="lg"
        eyebrow="REPORTS"
        title="Uptime reports"
        meta={
          <>
            <span className="block">{`Figures as of ${asOf} (UTC+7)`}</span>
            <span className="block">
              {data.switches.monthly
                ? 'Monthly PDF per client in DxT branding, drafted on the 1st at 06:00 and refreshed when its figures change.'
                : 'Monthly PDF per client in DxT branding — monthly reports are switched off (Scheduled reports below).'}
              {delivery && <span className="max-md:hidden">{` ${delivery}`}</span>}
            </span>
          </>
        }
        actions={<span className="max-md:hidden">{monthSwitch(false)}</span>}
      />
      {/* Phones: full width under the header (MReports, §42 item 1), as Sites' Add site button */}
      <div className="md:hidden">{monthSwitch(true)}</div>

      {/* 2 + 1 on a phone, the third full width; 3 across from md (MReports, §42 item 2) */}
      <div
        className={`grid grid-cols-2 gap-3 transition-opacity motion-reduce:transition-none md:gap-4 ${data.tiles.length === 4 ? 'md:grid-cols-4' : 'md:grid-cols-3'} ${pending ? 'opacity-60' : ''}`}
        aria-busy={pending}
      >
        {data.tiles.map((t, i) => (
          <Stat
            key={t.label}
            label={i === 2 ? 'Incidents clients see' : t.label}
            value={t.value}
            caption={t.caption}
            icon={STAT_ICONS[i]}
            className={i === 2 && data.tiles.length === 3 ? 'max-md:col-span-2' : undefined}
          />
        ))}
      </div>

      <section
        className={`flex flex-col gap-3 transition-opacity motion-reduce:transition-none ${pending ? 'opacity-60' : ''}`}
        aria-labelledby="reports-table"
        aria-busy={pending}
      >
        <div className="flex flex-col gap-0.5">
          {/* the running note sits on the title's line from xl (Reports), under it below (MReports) */}
          <div className="flex flex-col gap-0.5 xl:flex-row xl:items-baseline xl:gap-3">
            <h2 id="reports-table" className="m-0 text-2xl font-semibold">
              {`Client reports · ${data.label}`}
            </h2>
            {data.running && (
              <span className="text-sm font-medium text-fg-secondary">
                Preview draft · generated on demand
              </span>
            )}
          </div>
          <p className="m-0 text-sm text-fg-secondary max-xl:hidden">{RULE_XL}</p>
        </div>
        <RuleNote />

        {data.rows.length === 0 ? (
          <EmptyState
            bordered
            headingLevel={3}
            icon={<IconFileText />}
            title="No client sites were watched this month"
            description="A client gets a report once one of its sites is being monitored."
          />
        ) : (
          <>
            <div className="max-xl:hidden">
              <Table caption="Client reports" captionHidden align="middle">
                <THead>
                  <Tr>
                    {/* no fixed widths: every column gets its full width when the row has room (1440), and
                        Client, the incident words and the actions wrap only when it doesn't (1280) */}
                    <Th>Client</Th>
                    <Th>Sites</Th>
                    <Th className="text-right">Uptime</Th>
                    <Th className="text-right">Downtime</Th>
                    <Th>Incidents</Th>
                    <Th className="whitespace-nowrap">AM</Th>
                    <Th>Report</Th>
                    <Th className="text-right">Actions</Th>
                  </Tr>
                </THead>
                <TBody>
                  {data.rows.map((r) => (
                    <Tr key={r.clientId}>
                      <Td label="Client" className="font-medium">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {r.client}
                          {r.tier1 && (
                            <Badge tone="neutral" variant="outline">
                              Tier 1
                            </Badge>
                          )}
                        </span>
                      </Td>
                      <Td label="Sites" className="tabular-nums">
                        {r.sites}
                      </Td>
                      <Td label="Uptime" className="text-right font-semibold tabular-nums">
                        {r.uptime}
                      </Td>
                      <Td
                        label="Downtime"
                        className="whitespace-nowrap text-right text-fg-secondary tabular-nums"
                      >
                        {r.down}
                      </Td>
                      <Td label="Incidents">
                        <span className="flex flex-col">
                          <span className="font-semibold tabular-nums">{r.incidents}</span>
                          {r.incidentNote && (
                            <span className="text-xs text-fg-secondary">{r.incidentNote}</span>
                          )}
                        </span>
                      </Td>
                      <Td label="AM" className="whitespace-nowrap">
                        {r.am}
                      </Td>
                      <Td label="Report">
                        <ReportCell r={r} />
                      </Td>
                      <Td label="Actions">
                        {/* side by side where there is room; stacked at 1280 so the table never scrolls sideways (D-018, /verify S20) */}
                        <span className="flex flex-wrap justify-end gap-1">
                          {canOpen ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              touchHeight
                              icon={<IconEye />}
                              href={pdfHref(r, data.month)}
                              linkComponent="a"
                              target="_blank"
                              rel="noopener"
                              aria-label={`${preview} — ${r.client}, ${monthLabel(data.month)} (PDF, opens in a new tab)`}
                            >
                              {preview}
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              touchHeight
                              icon={<IconEye />}
                              disabled
                              title={VIEW_ONLY}
                            >
                              {preview}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            touchHeight
                            icon={<IconMail />}
                            disabled={!!r.send.reason}
                            title={r.send.reason ?? undefined}
                            onClick={() => openSend(r)}
                            aria-label={`${r.send.action === 'resend' ? 'Resend' : 'Send'} — ${r.client}, ${monthLabel(data.month)}`}
                          >
                            {r.send.action === 'resend' ? 'Resend' : 'Send'}
                          </Button>
                        </span>
                        {/* the reason in words beside the button, not only in a tooltip (D-083 item 9) */}
                        {r.send.reason &&
                          r.send.reason !== SEND_WORDS.notYours &&
                          r.send.reason !== shared && (
                            <span className="mt-1 ml-auto block max-w-44 text-right text-xs text-fg-secondary">
                              {r.send.reason}
                            </span>
                          )}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </div>

            <ul className="m-0 grid list-none grid-cols-1 gap-2.5 p-0 md:grid-cols-2 xl:hidden">
              {data.rows.map((r) => (
                <li key={r.clientId} className="flex">
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) cards.current.set(r.clientId, el);
                      else cards.current.delete(r.clientId);
                    }}
                    onClick={() => setSheet(r)}
                    aria-label={`${r.client}${r.tier1 ? ', Tier 1' : ''}, uptime ${r.uptime}, down ${r.down}, ${incidentsShort(r.incidents)}, report ${(r.send.pill ?? STATUS[r.status]).words}${r.needsRootCause ? ', needs root cause' : ''}${r.changedNote ? `, ${r.changedNote}` : ''}. Show details`}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-aura-lg border border-border-default bg-bg-surface py-3 pr-2.5 pl-3.5 text-left text-fg-primary hover:bg-bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                  >
                    <span className="flex min-w-0 grow flex-col gap-1.5">
                      <span className="flex flex-wrap items-center gap-2 font-semibold">
                        {r.client}
                        {r.tier1 && (
                          <Badge tone="neutral" variant="outline">
                            Tier 1
                          </Badge>
                        )}
                      </span>
                      <span className="text-sm tabular-nums">
                        <b className="font-semibold">{r.uptime}</b>
                        <span className="text-fg-secondary">{` · down ${r.down} · ${incidentsShort(r.incidents)}`}</span>
                      </span>
                      <ReportCell r={r} />
                    </span>
                    <span className="flex shrink-0 text-fg-tertiary" aria-hidden>
                      <IconChevronRight size="sm" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {data.rows.length > 0 && (
          <div className="flex flex-col gap-1 max-xl:hidden">
            {!canOpen && <p className="m-0 text-sm text-fg-secondary">{VIEW_ONLY}</p>}
            {shared ? (
              <SendOff reason={shared} />
            ) : (
              data.rows.some((r) => r.send.reason === SEND_WORDS.notYours) && (
                <SendOff reason={SEND_WORDS.notYours} />
              )
            )}
          </div>
        )}
      </section>

      {sending && (
        <SendDialog
          key={sendOpen}
          open={sendIsOpen}
          row={sending}
          month={data.month}
          sender={sender}
          fromAddress={fromAddress}
          onClose={() => setSendIsOpen(false)}
        />
      )}

      <ScheduledReports
        cards={scheduledCards(data.switches, automaticClients, known.length, new Date(now))}
        canSwitch={canSwitch}
        ready={data.switches.ready}
      />

      <Dialog
        open={sheet !== null}
        onClose={closeSheet}
        size="sm"
        title={shown?.client ?? ''}
        description={
          shown
            ? [monthLabel(data.month), shown.tier1 ? 'Tier 1' : null, `AM ${shown.am}`]
                .filter(Boolean)
                .join(' · ')
            : ''
        }
      >
        {shown && (
          <div className="flex flex-col gap-3">
            <ReportCell r={shown} />
            {(!shown.send.pill || shown.status === 'running') &&
              statusNote(shown.status, data.month, data.switches.monthly) && (
                <p className="m-0 text-sm text-fg-secondary">
                  {statusNote(shown.status, data.month, data.switches.monthly)}
                </p>
              )}
            <dl className="m-0 flex flex-col text-sm">
              {[
                ['Uptime', shown.uptime],
                ['Downtime', shown.down],
                [
                  'Incidents',
                  shown.incidentNote ? `${shown.incidents} · ${shown.incidentNote}` : shown.incidents,
                ],
                [shown.siteNames.length === 1 ? 'Site' : 'Sites', shown.siteNames.join(', ')],
                ['AM', shown.am],
              ].map(([k, v]) => (
                <div
                  key={k}
                  className="flex justify-between gap-3 border-t border-border-subtle py-2 first:border-t-0"
                >
                  <dt className="shrink-0 text-fg-secondary">{k}</dt>
                  <dd className="m-0 text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
            {canOpen ? (
              <Button
                variant="secondary"
                fullWidth
                icon={<IconExternalLink />}
                href={pdfHref(shown, data.month)}
                linkComponent="a"
                target="_blank"
                rel="noopener"
                aria-label={`${openWords} — ${shown.client}, ${monthLabel(data.month)} (opens in a new tab)`}
              >
                {openWords}
              </Button>
            ) : (
              <>
                <Button variant="secondary" fullWidth icon={<IconExternalLink />} disabled>
                  {openWords}
                </Button>
                <p className="m-0 text-xs text-fg-secondary">{VIEW_ONLY}</p>
              </>
            )}
            <Button
              variant="primary"
              fullWidth
              icon={<IconMail />}
              disabled={!!shown.send.reason}
              onClick={() => openSend(shown)}
            >
              {shown.send.action === 'resend' ? 'Resend' : 'Send'}
            </Button>
            {shown.send.reason && <SendOff reason={shown.send.reason} small />}
          </div>
        )}
      </Dialog>
    </div>
  );
}
