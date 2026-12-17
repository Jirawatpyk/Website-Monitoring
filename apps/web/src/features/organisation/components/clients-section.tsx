'use client';

import { formatDay } from '@dxt/shared';
import {
  Alert,
  Badge,
  Button,
  DataTable,
  Dialog,
  IconButton,
  Select,
  Textarea,
  type DataTableColumn,
} from '@jirawatpyk/aura-react';
import { IconCircleCheck, IconMinus, IconPencil, IconPlus } from '@jirawatpyk/aura-react/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { FOCUS_TARGET } from '@/components/focus-target';
import { monthLabel, reportMonths } from '@/features/reports';
import { SECTION_HEADING } from '@/features/settings';
import { setReportSettings } from '../actions';
import { StatusPageDialog } from './status-page-dialog';
import {
  deliveryEffect,
  MAX_REPORT_CONTACTS,
  parseContacts,
  REPORT_BADGE,
  type ClientRow,
  type ReportBadge,
  type ReportDelivery,
} from '../model';

const BADGE_ICON: Record<ReportBadge, React.ReactElement> = {
  auto: <IconCircleCheck />,
  am: <IconPencil />,
  internal: <IconMinus />,
};

export function ReportBadgeOf({ report }: { report: ReportBadge }) {
  const b = REPORT_BADGE[report];
  return (
    <Badge tone={b.tone} icon={BADGE_ICON[report]}>
      {b.words}
    </Badge>
  );
}

/**
 * The table width from which Sites, AM and Language are columns; below it lines under the client carry their
 * words. `hideBelow` measures the table, not the screen, so the lines ask the same container: an `xl:` class
 * there hid the AM at 1280 and 1440 (16 Dec 2026).
 */
const COLUMNS_FROM = 1024;
// eslint-disable-next-line dxt/no-hardcoded-design-values -- the px of COLUMNS_FROM: `@5xl` is rem, so with a small browser font neither the column nor the line showed
const LINES_HIDE = '@min-[1024px]/clients:hidden';

/**
 * Clients (board Organisation): AM, Monthly report, Status page (S21, D-084) and language. From md an Admin edits a client's
 * report delivery, language and contacts (S20b, D-083 — no board draws the dialog; built from the
 * section dialogs). View only below md, as the rest of the page.
 */
export function ClientsSection({ rows, now }: { rows: ClientRow[]; now: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState<ClientRow | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  const [done, setDone] = useState<{ text: string; n: number } | null>(null);
  const [pageOf, setPageOf] = useState<ClientRow | null>(null);
  const [pageOpen, setPageOpen] = useState(false);
  const statusRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (done) statusRef.current?.focus();
  }, [done]);

  const columns: DataTableColumn<ClientRow>[] = [
    {
      key: 'name',
      label: 'Client',
      grow: 1,
      minWidth: 160,
      render: (r) => (
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="font-medium">{r.name}</span>
          <span className="truncate text-xs text-fg-secondary" title={r.sitesLine}>
            {/* on a narrower table the Sites, AM and Language columns step aside: their words go here */}
            {r.count > 1 && <span className={LINES_HIDE}>{`${r.count} sites · `}</span>}
            {r.sitesLine}
          </span>
          {r.amLine && (
            <span
              className={`truncate text-xs text-fg-secondary ${LINES_HIDE}`}
            >{`${r.amLine} · ${r.language}`}</span>
          )}
        </span>
      ),
    },
    {
      key: 'count',
      label: 'Sites',
      width: 64,
      align: 'end',
      hideBelow: COLUMNS_FROM,
      render: (r) => <span className="tabular-nums">{r.count}</span>,
    },
    // Else a line under the client: the sidebar and a classic scrollbar leave the table 703 px
    // at 1024, and with this column it scrolled 55 px, Actions cut off (S21 /verify, 16 Dec)
    { key: 'am', label: 'AM', width: 110, hideBelow: COLUMNS_FROM, render: (r) => r.am },
    {
      key: 'report',
      label: 'Monthly report',
      width: 170,
      render: (r) =>
        r.report ? (
          <span className="flex flex-col items-start gap-1 py-1">
            <ReportBadgeOf report={r.report} />
            {r.contactsLine && <span className="text-xs text-fg-secondary">{r.contactsLine}</span>}
          </span>
        ) : null,
    },
    {
      key: 'status',
      label: 'Status page',
      // the board's 210; a long address truncates, its full path is in the link's title
      width: 210,
      render: (r) => (
        <StatusPageCellOf
          row={r}
          onEdit={() => {
            setDone(null);
            setOpened((n) => n + 1);
            setPageOf(r);
            setPageOpen(true);
          }}
        />
      ),
    },
    {
      key: 'language',
      label: 'Language',
      width: 90,
      hideBelow: COLUMNS_FROM,
      render: (r) => <span className="text-fg-secondary">{r.language}</span>,
    },
    {
      key: 'edit',
      label: 'Actions',
      width: 80,
      align: 'end',
      render: (r) =>
        r.edit ? (
          <IconButton
            icon={<IconPencil />}
            label={`Edit report settings for ${r.name}`}
            size="sm"
            touchHeight
            onClick={() => {
              setDone(null);
              setOpened((n) => n + 1);
              setEditing(r);
              setIsOpen(true);
            }}
          />
        ) : null,
    },
  ];

  return (
    <section
      id="clients"
      className="flex scroll-mt-18 lg:scroll-mt-4 flex-col gap-3"
      aria-labelledby="clients-h"
    >
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
        <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:gap-3">
          <h2 id="clients-h" className={SECTION_HEADING}>
            <span className="md:hidden">CLIENTS · {rows.length}</span>
            <span className="hidden md:inline">Clients</span>
          </h2>
          <span className="text-sm text-fg-secondary">
            Who gets a monthly report and a status page, and in which language.
          </span>
        </div>
        <div className="hidden items-center gap-2.5 md:flex">
          <span className="text-xs text-fg-secondary">New clients are created with their first site</span>
          <Button variant="secondary" size="sm" touchHeight icon={<IconPlus />} href="/sites/new">
            Add client
          </Button>
        </div>
      </div>

      <span
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={`self-start text-sm text-fg-positive empty:hidden ${FOCUS_TARGET}`}
      >
        {done?.text}
      </span>

      <div className="@container/clients hidden md:block">
        <DataTable label="Clients" rowKey="name" columns={columns} rows={rows} rowHeight="auto" />
      </div>
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-aura-lg border border-border-default bg-bg-surface p-0 md:hidden">
        {rows.map((r) => (
          <li
            key={r.name}
            className="flex min-h-16 items-center justify-between gap-3 border-b border-border-subtle px-3.5 py-2.5 last:border-b-0"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-medium">{r.name}</span>
              <span className="truncate text-xs text-fg-secondary">{r.sitesLine}</span>
              {/* its own line: after a long list of sites it was cut off */}
              {r.amLine && <span className="truncate text-xs text-fg-secondary">{r.amLine}</span>}
              {r.report && r.report !== 'internal' && (
                <span className="self-start">
                  <ReportBadgeOf report={r.report} />
                </span>
              )}
              {r.statusPage?.kind === 'set' && (
                <span className="truncate text-xs text-fg-secondary">{`Status page ${r.statusPage.path}`}</span>
              )}
            </span>
            <span className="shrink-0 text-sm text-fg-secondary">{r.language}</span>
          </li>
        ))}
      </ul>

      {pageOf && (
        <StatusPageDialog
          key={`page-${opened}`}
          open={pageOpen}
          row={pageOf}
          onClose={() => setPageOpen(false)}
          onDone={(text) => {
            setPageOpen(false);
            setDone((d) => ({ text, n: (d?.n ?? 0) + 1 }));
            router.refresh();
          }}
        />
      )}

      {editing?.edit && (
        <ReportSettingsDialog
          key={opened}
          open={isOpen}
          row={editing}
          edit={editing.edit}
          now={now}
          onClose={() => setIsOpen(false)}
          onDone={(text) => {
            setIsOpen(false);
            setDone((d) => ({ text, n: (d?.n ?? 0) + 1 }));
            router.refresh();
          }}
        />
      )}
    </section>
  );
}

/** The Status page column (S21, D-084): "Not set up", the address, or "Internal — none"; an Admin's pencil. */
function StatusPageCellOf({ row, onEdit }: { row: ClientRow; onEdit: () => void }) {
  const cell = row.statusPage;
  if (!cell) return null;
  if (cell.kind === 'internal')
    return <span className="font-mono text-xs text-fg-secondary">Internal — none</span>;
  return (
    <span className="flex min-w-0 items-center justify-between gap-2">
      {cell.kind === 'set' ? (
        <a
          href={cell.path}
          target="_blank"
          rel="noreferrer"
          aria-label={cell.path}
          title={cell.path}
          // a 44 px tap target below lg (layout-consistency at 820), a plain line from lg
          className="block truncate font-mono text-xs leading-11 lg:leading-normal"
        >
          {cell.slug}
        </a>
      ) : (
        <span className="font-mono text-xs text-fg-secondary">Not set up</span>
      )}
      <IconButton
        icon={<IconPencil />}
        label={`${cell.kind === 'set' ? 'Change' : 'Set up'} the status page for ${row.name}`}
        size="sm"
        touchHeight
        onClick={onEdit}
      />
    </span>
  );
}

const NOTE_WORDS = 'Add a short note — it goes in the audit log with the change.';

function ReportSettingsDialog({
  open,
  row,
  edit,
  now,
  onClose,
  onDone,
}: {
  open: boolean;
  row: ClientRow;
  edit: NonNullable<ClientRow['edit']>;
  now: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [delivery, setDelivery] = useState<ReportDelivery>(edit.delivery);
  const [language, setLanguage] = useState(edit.language);
  const [contacts, setContacts] = useState(edit.contacts.join('\n'));
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const emails = parseContacts(contacts);
  const n = note.trim();
  const tooMany = emails.length > MAX_REPORT_CONTACTS;
  const noContacts = delivery === 'auto' && emails.length === 0;
  const running = reportMonths(new Date(now)).running;
  const [y, m] = running.split('-').map(Number) as [number, number];
  const firstOfNext = formatDay(new Date(Date.UTC(y, m, 1, 2)), { weekday: true });

  const save = () => {
    setTried(true);
    if (!n || tooMany || noContacts) return;
    setFailure(null);
    start(async () => {
      const r = await setReportSettings({ clientId: row.id, delivery, language, emails, note: n });
      if (r.ok) onDone(`Saved ${row.name}’s report settings · logged`);
      else setFailure(r.message);
    });
  };

  return (
    <Dialog
      open={open}
      size="sm"
      onClose={() => !pending && onClose()}
      title={`Report settings · ${row.name}`}
      description="Who gets the monthly report by email, and how it goes out. The AM is copied in and replies reach them."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" loading={pending} onClick={save}>
            Save and log
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Select
          touchHeight
          label="Monthly report"
          options={[
            { value: 'am', label: REPORT_BADGE.am.words },
            { value: 'auto', label: REPORT_BADGE.auto.words },
          ]}
          value={delivery}
          onChange={(e) => setDelivery(e.target.value as ReportDelivery)}
          hint={deliveryEffect(edit.delivery, delivery, monthLabel(running), firstOfNext)}
        />
        <Textarea
          label="Report contacts"
          rows={3}
          value={contacts}
          onChange={(e) => setContacts(e.target.value)}
          error={
            tooMany
              ? `A client can have up to ${MAX_REPORT_CONTACTS} report contacts.`
              : tried && noContacts
                ? 'Add a report contact before sending automatically.'
                : undefined
          }
          hint={`One email address per line, up to ${MAX_REPORT_CONTACTS}. Only Admins and the client’s AM see them.`}
        />
        <Select
          touchHeight
          label="Email language"
          options={[
            { value: 'en', label: 'English' },
            { value: 'th', label: 'Thai' },
          ]}
          value={language}
          onChange={(e) => setLanguage(e.target.value === 'th' ? 'th' : 'en')}
          hint="The email’s subject and words. The PDF is in English."
        />
        <Textarea
          label="Change note"
          required
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          error={tried && !n ? NOTE_WORDS : undefined}
          placeholder="Why? e.g. the client asked for the report to go to their IT team"
          hint="Saved with the change in the audit log."
        />
        {failure && (
          <Alert tone="danger" title="Not saved" role="alert">
            {failure}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
