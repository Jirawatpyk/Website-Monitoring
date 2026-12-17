'use client';

import {
  Alert,
  Avatar,
  Badge,
  Button,
  DataTable,
  Dialog,
  DropdownMenu,
  IconButton,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
  type DataTableColumn,
  type MenuItem,
} from '@jirawatpyk/aura-react';
import { IconChevronRight, IconEllipsis, IconEye, IconPlus } from '@jirawatpyk/aura-react/icons';
import { ROLE_LABELS } from '@dxt/shared';
import { useEffect, useRef, useState } from 'react';
import { HandOverDialog, type OncallData } from '@/features/oncall';
import { RoleMark } from '@/components/role-mark';
import { RoleMatrixPicker } from '@/components/role-matrix';
import {
  changeBlockedWhy,
  countLine,
  liveShiftOf,
  managementBlockedWhy,
  MATRIX_ROLES,
  oneAdminBanner,
  ROLE_MATRIX,
  sheetFacts,
  userRows,
  type Person,
  type UserRow,
  type UsersData,
} from '../model';
import { RoleBadge } from './role-badge';
import { SettingsHeader } from './settings-header';
import { loadHandover } from '../actions';
import { ChatIdDialog, InviteDialog, ManagementDialog, RevokeDialog, RoleDialog } from './user-dialogs';
import { ViewOnlyLine } from './view-only-line';
import { PERSON_CARD, SECTION_HEADING } from './heading';

const HEADING = SECTION_HEADING;

/** `focusKey` for the Add person button (a row key is a uuid or an address, never this). */
const ADD = '<add-person>';

type Open =
  | { kind: 'invite' }
  | { kind: 'revoke'; email: string; isAdmin: boolean }
  | { kind: 'role' | 'deactivate' | 'chat' | 'handover' | 'management'; person: Person }
  | null;

/**
 * The table width from which On-call is a column (what the six need, with the 2 px frame); below it (1024 with its
 * sidebar) its words stand under the person. `hideBelow` measures the table, so the line asks the same container for
 * the same px.
 */
const ONCALL_FROM = 756;
// eslint-disable-next-line dxt/no-hardcoded-design-values -- the px of ONCALL_FROM: a rem breakpoint moves with the browser font and the column's doesn't
const ONCALL_LINE_HIDE = '@min-[756px]/users:hidden';

/**
 * The table width from which Alert channels is a column: what the seven need with the 2 px frame (a 1235 px
 * window with the sidebar; at 900, the old fold, the table scrolled 914 / 898). Below it only the value to act
 * on stands under the person — "No Chat id", by the phone card's rule (`noChatId`, D-085); "Chat · Email" is the normal
 * case, a Viewer's role badge and an invite's second line already say the rest.
 */
const CHANNELS_FROM = 916;
// eslint-disable-next-line dxt/no-hardcoded-design-values -- the px of CHANNELS_FROM: a rem breakpoint moves with the browser font and the column's doesn't
const CHANNELS_LINE_HIDE = '@min-[916px]/users:hidden';

/**
 * Settings › Users & roles (boards Users, MUsers; spec §14.9, §35; S16, D-062). Admin only (the route
 * checks). From md: the table, the ⋯ menu and its dialogs; below md: view only (§22.5) — cards, a
 * sheet per person and the role matrix one role at a time.
 */
export function UsersPageView({ data, now: nowIso }: { data: UsersData; now: string }) {
  const now = new Date(nowIso);
  const rows = userRows(data, now);
  const banner = oneAdminBanner(data);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<{ text: string; ok: boolean } | null>(null);
  const [loadingHandover, setLoadingHandover] = useState(false);
  // Hand over's On-call data, read when that dialog opens (S16 code review).
  const [oncall, setOncall] = useState<OncallData | null>(null);
  // Focus goes back to the row's ⋯ once its dialog closes (the trigger, S05 /verify).
  // A removed person's row is gone after the refresh, so focus goes to Add person instead (staging
  // /verify); so does it after Add person's own dialog.
  const focusKey = useRef<string | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (open || !focusKey.current) return;
    const target =
      focusKey.current === ADD
        ? addRef.current?.querySelector<HTMLElement>('button')
        : tableRef.current?.querySelector<HTMLElement>(`[data-row-menu="${CSS.escape(focusKey.current)}"]`);
    target?.focus();
    focusKey.current = null;
  }, [open]);
  const close = () => setOpen(null);
  const finish = (line: string) => {
    setDone({ text: line, ok: true });
    if (open?.kind === 'revoke' || open?.kind === 'deactivate') focusKey.current = ADD;
    setOpen(null);
  };
  const personOf = (r: UserRow) => data.people.find((p) => p.id === r.personId) ?? null;

  const menuItems = (r: UserRow): MenuItem[] => {
    const show = (o: NonNullable<Open>) => () => {
      focusKey.current = r.key;
      setOpen(o);
    };
    const p = personOf(r);
    if (!p)
      return [
        {
          label: 'Change role…',
          disabled: true,
          disabledReason:
            'Not signed in yet — the role can change after they sign in. To pick another role now, remove the address and add it again.',
        },
        { separator: true as const },
        {
          label: 'Remove from access list…',
          tone: 'danger',
          onSelect: show({ kind: 'revoke', email: r.email, isAdmin: r.role === 'admin' }),
        },
      ];
    const why = changeBlockedWhy(data, p);
    const live = liveShiftOf(data, p.id, now);
    return [
      {
        label: 'Change role…',
        ...(why ? { disabled: true, disabledReason: why } : { onSelect: show({ kind: 'role', person: p }) }),
      },
      // D-078 (§43.3): under Change role; off with its reason for a non-Admin or an Admin with no Chat id
      {
        label: p.management ? 'Remove from Management…' : 'Set as Management…',
        ...(managementBlockedWhy(p)
          ? { disabled: true, disabledReason: managementBlockedWhy(p)! }
          : { onSelect: show({ kind: 'management', person: p }) }),
      },
      ...(live
        ? [
            {
              label: 'Hand over shift…',
              disabled: loadingHandover,
              onSelect: () => {
                focusKey.current = r.key;
                setLoadingHandover(true);
                loadHandover()
                  .then((d) => {
                    setOncall(d);
                    if (d) setOpen({ kind: 'handover', person: p });
                    else
                      setDone({
                        text: 'Couldn’t open Hand over — reload the page and try again.',
                        ok: false,
                      });
                  })
                  .catch(() =>
                    setDone({
                      text: 'Couldn’t load the on-call weeks. Check your connection and try again.',
                      ok: false,
                    }),
                  )
                  .finally(() => setLoadingHandover(false));
              },
            },
          ]
        : []),
      { label: 'Edit Chat id…', onSelect: show({ kind: 'chat', person: p }) },
      { separator: true as const },
      {
        label: 'Deactivate…',
        tone: 'danger' as const,
        ...(why
          ? { disabled: true, disabledReason: why }
          : { onSelect: show({ kind: 'deactivate', person: p }) }),
      },
    ];
  };

  const columns: DataTableColumn<UserRow>[] = [
    {
      key: 'name',
      label: 'Name',
      grow: 1,
      // 820 keeps Owner · backup and Last active (Tao, 14 Nov): the name gives way and truncates.
      minWidth: 150,
      render: (r) => (
        <span className="flex min-w-0 items-center gap-3">
          <Avatar name={r.name} size="sm" />
          <span className="flex min-w-0 flex-col leading-snug">
            <span className="truncate font-medium">{r.name}</span>
            <span className="truncate text-xs text-fg-secondary">{r.sub}</span>
            {r.oncall.text !== '—' && (
              <span
                className={`text-xs wrap-normal break-normal ${r.oncall.live ? 'font-semibold' : 'text-fg-secondary'} ${ONCALL_LINE_HIDE}`}
              >
                {r.oncall.text}
              </span>
            )}
            {r.noChatId && (
              <span className={`text-xs wrap-normal break-normal text-fg-secondary ${CHANNELS_LINE_HIDE}`}>
                No Chat id
              </span>
            )}
          </span>
        </span>
      ),
    },
    {
      key: 'role',
      label: 'Role',
      // §43.3 draws 204 px, but at 820 the table then scrolls sideways (838/770, layout guard): keep 120
      // and let the Management badge wrap under the role — it fits the column on its own line.
      width: 120,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <RoleBadge role={r.role} />
          {r.management && (
            <Badge tone="neutral" variant="outline">
              Management
            </Badge>
          )}
        </span>
      ),
    },
    {
      key: 'channels',
      label: 'Alert channels',
      width: 160,
      // `hideBelow` measures the table's own width (S15): pixels, so 1440 keeps every column.
      hideBelow: CHANNELS_FROM,
      render: (r) => <span className="text-sm text-fg-secondary">{r.channels}</span>,
    },
    {
      key: 'owns',
      label: 'Owner · backup',
      width: 112,
      render: (r) => <span className="tabular-nums">{r.owns}</span>,
    },
    {
      key: 'oncall',
      label: 'On-call',
      width: 140,
      hideBelow: ONCALL_FROM,
      render: (r) => (
        // The table's short form (Users board): "Next: 12 Oct"; MUsers' card keeps "Next on call …".
        <span className={`whitespace-nowrap ${r.oncall.live ? 'font-semibold' : 'text-fg-secondary'}`}>
          {r.oncall.text.replace(/^Next on call /, 'Next: ')}
        </span>
      ),
    },
    {
      key: 'last',
      label: 'Last active',
      width: 136,
      render: (r) => <span className="whitespace-nowrap">{r.personId ? r.last : 'Not joined'}</span>,
    },
    {
      key: 'actions',
      label: '',
      width: 48,
      actions: true,
      render: (r) => (
        <DropdownMenu
          label={`Actions for ${r.name}`}
          trigger={
            <IconButton icon={<IconEllipsis />} label={`Actions for ${r.name}`} data-row-menu={r.key} />
          }
          items={menuItems(r)}
        />
      ),
    },
  ];

  const p = open && 'person' in open ? open.person : null;
  const handShift =
    open?.kind === 'handover' && oncall
      ? (oncall.shifts.find((s) => s.id === liveShiftOf(data, open.person.id, now)?.id) ?? null)
      : null;

  return (
    <div className="flex flex-col gap-6">
      <SettingsHeader
        current="users"
        actions={
          <span ref={addRef} className="hidden md:inline-flex">
            <Button
              icon={<IconPlus />}
              onClick={() => {
                focusKey.current = ADD;
                setOpen({ kind: 'invite' });
              }}
            >
              Add person
            </Button>
          </span>
        }
      />
      <ViewOnlyLine />
      {banner && (
        <Alert tone="warning" title={banner.title}>
          {banner.body}
        </Alert>
      )}
      <span className="text-sm leading-normal text-fg-secondary md:hidden">{countLine(data)}</span>
      <section className="flex flex-col gap-3" aria-labelledby="people-h">
        <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
          <h2 id="people-h" className={HEADING}>
            <span className="md:hidden">PEOPLE · {rows.length}</span>
            <span className="hidden md:inline">Users</span>
          </h2>
          <span
            role="status"
            data-testid="users-count"
            className={`hidden text-sm leading-normal md:block ${done ? (done.ok ? 'text-fg-positive' : 'text-fg-danger') : 'text-fg-secondary'}`}
          >
            {done?.text ?? countLine(data)}
          </span>
        </div>
        <div ref={tableRef} className="@container/users hidden md:block">
          <DataTable label="Users" rowKey="key" columns={columns} rows={rows} rowHeight="auto" />
        </div>
        <PeopleCards data={data} rows={rows} />
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="roles-h">
        <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
          <h2 id="roles-h" className={HEADING}>
            <span className="md:hidden">WHAT EACH ROLE CAN DO</span>
            <span className="hidden md:inline">What each role can do</span>
          </h2>
          <p className="m-0 hidden text-sm text-fg-secondary md:block">
            “Own” = sites where the person is primary or backup owner, or clients where they are Site AM ·
            Management is a tag on Admins, not a role.
          </p>
        </div>
        <div className="hidden md:block">
          <MatrixTable />
        </div>
        <RoleMatrixPicker className="md:hidden" />
      </section>

      <InviteDialog open={open?.kind === 'invite'} onClose={close} onDone={finish} />
      <RevokeDialog
        email={open?.kind === 'revoke' ? open.email : null}
        isAdmin={open?.kind === 'revoke' && open.isAdmin}
        onClose={close}
        onDone={finish}
      />
      <RoleDialog
        data={data}
        person={open?.kind === 'role' || open?.kind === 'deactivate' ? p : null}
        mode={open?.kind === 'deactivate' ? 'deactivate' : 'role'}
        now={now}
        onClose={close}
        onDone={finish}
      />
      <ChatIdDialog person={open?.kind === 'chat' ? p : null} onClose={close} onDone={finish} />
      <ManagementDialog
        data={data}
        person={open?.kind === 'management' ? p : null}
        onClose={close}
        onDone={finish}
      />
      {oncall && handShift && (
        <HandOverDialog
          open
          data={oncall}
          shift={handShift}
          now={now}
          onClose={close}
          onHanded={(h) => finish(`${h.title} · logged`)}
        />
      )}
    </div>
  );
}

/** The desktop matrix (Users board): five roles, ✓ / ✓ + the limit / —. */
function MatrixTable() {
  return (
    <div className="overflow-x-auto rounded-aura-lg border border-border-default">
      <Table>
        <THead>
          <Tr>
            <Th>Permission</Th>
            {MATRIX_ROLES.map((r) => (
              <Th key={r} className="text-center">
                <span className="inline-flex items-center gap-1.5">
                  {ROLE_LABELS[r]}
                  {r === 'client' && (
                    <Badge tone="neutral" variant="outline">
                      Phase 3
                    </Badge>
                  )}
                </span>
              </Th>
            ))}
          </Tr>
        </THead>
        <TBody>
          {ROLE_MATRIX.map((row) => (
            <Tr key={row.label}>
              <Td>{row.label}</Td>
              {row.cells.map((c, i) => (
                <Td key={i} className="text-center">
                  <RoleMark cell={c} />
                </Td>
              ))}
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

/** MUsers' people (§35.3): one card each in one rounded list; a tap opens the sheet. View only. */
function PeopleCards({ data, rows }: { data: UsersData; rows: UserRow[] }) {
  const [open, setOpen] = useState<UserRow | null>(null);
  const [last, setLast] = useState<UserRow | null>(null);
  if (open && open !== last) setLast(open);
  const shown = open ?? last;
  const facts = shown ? sheetFacts(data, shown) : [];
  return (
    <div className="flex flex-col gap-2 md:hidden">
      <div className="overflow-hidden rounded-aura-lg border border-border-default bg-bg-surface">
        {rows.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => setOpen(r)}
            aria-label={`${r.name}, ${ROLE_LABELS[r.role]}${r.management ? ', Management' : ''}, ${r.meta}. Show details`}
            className={PERSON_CARD}
          >
            <span className="flex min-w-0 grow flex-col gap-0.5 leading-snug">
              {/* §43.6: the Management badge beside the role, wrapping under the name when tight */}
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 truncate font-semibold">{r.name}</span>
                <span className="shrink-0">
                  <RoleBadge role={r.role} />
                </span>
                {r.management && (
                  <Badge tone="neutral" variant="outline">
                    Management
                  </Badge>
                )}
              </span>
              <span className="truncate text-xs text-fg-secondary">{r.sub}</span>
              <span className={`text-xs ${r.oncall.live ? 'font-semibold' : 'text-fg-secondary'}`}>
                {r.meta}
              </span>
            </span>
            <IconChevronRight size="sm" aria-hidden className="text-fg-tertiary" />
          </button>
        ))}
      </div>
      <Dialog
        open={!!open}
        onClose={() => setOpen(null)}
        size="sm"
        title={shown?.name ?? ''}
        description={
          shown
            ? `${ROLE_LABELS[shown.role]}${shown.management ? ' · Management' : ''} · ${shown.sub}`
            : undefined
        }
      >
        <div className="flex flex-col gap-3">
          {facts.map((f) => (
            <div key={f.k} className="flex flex-col gap-0.5 text-sm leading-snug">
              <span className="text-xs text-fg-secondary">{f.k}</span>
              <span>{f.v}</span>
            </div>
          ))}
          <span className="flex gap-1.5 text-xs text-fg-secondary">
            <IconEye size="sm" aria-hidden className="mt-0.5" />
            Roles and reassignments change on a larger screen.
          </span>
          <Button variant="secondary" fullWidth onClick={() => setOpen(null)}>
            Close
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
