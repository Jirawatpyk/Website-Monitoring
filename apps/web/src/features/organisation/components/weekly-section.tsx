'use client';

import { Alert, Badge, Button, Dialog, IconButton, Select, Textarea } from '@jirawatpyk/aura-react';
import { IconPlus, IconTrash2 } from '@jirawatpyk/aura-react/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { FOCUS_TARGET } from '@/components/focus-target';
import { SECTION_HEADING } from '@/features/settings';
import { setWeeklySummary } from '../actions';
import { addressingLine, fieldOf, recipientsLine, type WeeklyPerson, type WeeklyRecipients } from '../weekly';

type Open = { kind: 'add' } | { kind: 'remove'; person: WeeklyPerson } | null;

const NOTE_WORDS = 'Add a short note — it goes in the audit log with the change.';

/**
 * Weekly summary email (D-080): the CEO by rule, plus the people an Admin adds with a note. The Chat
 * card goes to the Reports Space for everyone; this list is the email only. Editing from md; view only
 * below.
 */
export function WeeklySection({ weekly }: { weekly: WeeklyRecipients | null }) {
  const router = useRouter();
  const [last, setLast] = useState<Open>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  const [done, setDone] = useState<{ text: string; n: number } | null>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (done) statusRef.current?.focus();
  }, [done]);

  const show = (o: Exclude<Open, null>) => {
    setDone(null);
    setOpened((n) => n + 1);
    setLast(o);
    setIsOpen(true);
  };
  const finish = (text: string) => {
    setIsOpen(false);
    setDone((d) => ({ text, n: (d?.n ?? 0) + 1 }));
    router.refresh();
  };
  const canAdd = !!weekly?.ready && weekly.others.length > 0;

  return (
    <section
      id="weekly"
      className="flex scroll-mt-18 lg:scroll-mt-4 flex-col gap-3"
      aria-labelledby="weekly-h"
    >
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="weekly-h" className={SECTION_HEADING}>
            <span className="md:hidden">WEEKLY SUMMARY EMAIL</span>
            <span className="hidden md:inline">Weekly summary email</span>
          </h2>
          <span className="text-sm text-fg-secondary">
            Every Monday 09:00 the week before goes to the Reports Space and by email to these people. Changes
            are logged.
          </span>
        </div>
        {weekly && (
          <div className="hidden md:flex">
            <Button
              variant="secondary"
              size="sm"
              touchHeight
              icon={<IconPlus />}
              disabled={!canAdd}
              onClick={() => show({ kind: 'add' })}
            >
              Add person
            </Button>
          </div>
        )}
      </div>

      <span
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={`self-start text-sm text-fg-positive empty:hidden ${FOCUS_TARGET}`}
      >
        {done?.text}
      </span>

      {!weekly ? (
        <Alert tone="warning" title="Couldn’t read the list">
          Reload the page to try again.
        </Alert>
      ) : (
        <div className="flex flex-col overflow-hidden rounded-aura-lg border border-border-default bg-bg-surface">
          <h3 className="m-0 bg-bg-canvas px-4 py-2.5 font-mono text-xs font-normal text-fg-secondary md:px-5">
            {recipientsLine(weekly)}
          </h3>
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Weekly summary email recipients">
            {weekly.ceo.map((p) => (
              <Row
                key={p.id}
                person={p}
                why={`${fieldOf(weekly, 'ceo')} · CEO · a Stakeholder who manages no client`}
              />
            ))}
            {weekly.added.map((p) => (
              <Row
                key={p.id}
                person={p}
                why={`To · ${p.alsoCeo ? 'Added by an Admin · also the CEO by rule' : 'Added by an Admin'}`}
                onRemove={() => show({ kind: 'remove', person: p })}
              />
            ))}
            {weekly.ceo.length + weekly.added.length === 0 && (
              <li className="border-t border-border-subtle px-4 py-3 text-sm text-fg-secondary">
                Nobody yet — the Chat card still goes to the Reports Space.
              </li>
            )}
          </ul>
          {addressingLine(weekly) && (
            <p className="m-0 border-t border-border-subtle px-4 py-3 text-xs text-fg-secondary md:px-5">
              {addressingLine(weekly)}
            </p>
          )}
          <p className="m-0 border-t border-border-subtle px-4 py-3 text-xs text-fg-secondary md:hidden">
            The list changes on a larger screen.
          </p>
          {!weekly.ready && (
            <p className="m-0 border-t border-border-subtle px-4 py-3 text-xs text-fg-secondary md:px-5">
              Adding people opens in a minute, once the update finishes.
            </p>
          )}
        </div>
      )}

      {weekly && last?.kind === 'add' && (
        <AddDialog
          key={opened}
          open={isOpen}
          others={weekly.others}
          onClose={() => setIsOpen(false)}
          onDone={finish}
        />
      )}
      {last?.kind === 'remove' && (
        <RemoveDialog
          key={opened}
          open={isOpen}
          person={last.person}
          onClose={() => setIsOpen(false)}
          onDone={finish}
        />
      )}
    </section>
  );
}

function Row({ person, why, onRemove }: { person: WeeklyPerson; why: string; onRemove?: () => void }) {
  return (
    <li className="grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-border-subtle px-4 py-2.5 text-sm md:py-1 md:pr-2 md:pl-5">
      <span className="flex min-w-0 flex-col">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{person.name}</span>
          <Badge tone="neutral" variant="outline">
            {person.role}
          </Badge>
        </span>
        <span className="text-xs text-fg-secondary">{why}</span>
      </span>
      <span className="hidden md:flex">
        {onRemove && (
          <IconButton
            icon={<IconTrash2 />}
            label={`Remove ${person.name} from the weekly summary email`}
            size="sm"
            touchHeight
            onClick={onRemove}
          />
        )}
      </span>
    </li>
  );
}

function Failure({ text }: { text: string | null }) {
  return text ? (
    <Alert tone="danger" title="Not saved" role="alert">
      {text}
    </Alert>
  ) : null;
}

function AddDialog({
  open,
  others,
  onClose,
  onDone,
}: {
  open: boolean;
  others: WeeklyPerson[];
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [userId, setUserId] = useState(others[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const n = note.trim();
  const person = others.find((p) => p.id === userId);
  const save = () => {
    setTried(true);
    if (!person || !n) return;
    setFailure(null);
    start(async () => {
      const r = await setWeeklySummary({ userId: person.id, on: true, note: n });
      if (r.ok) onDone(`Added ${person.name} · logged · gets the next weekly summary by email`);
      else setFailure(r.message);
    });
  };
  return (
    <Dialog
      open={open}
      size="sm"
      onClose={() => !pending && onClose()}
      title="Add to the weekly summary email"
      description="They’re on the To line of the weekly summary email every Monday 09:00; the CEO, if there is one, is copied in. Alerts and escalation don’t change."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" icon={<IconPlus />} loading={pending} onClick={save}>
            Add person
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Select
          touchHeight
          label="Person"
          options={others.map((p) => ({ value: p.id, label: `${p.name} · ${p.role}` }))}
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          hint="Only people with access can be picked — invite them on Users first."
        />
        <Textarea
          label="Change note"
          required
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          error={tried && !n ? NOTE_WORDS : undefined}
          placeholder="Why? e.g. group company asked for the weekly"
          hint="Saved with the change in the audit log."
        />
        <Failure text={failure} />
      </div>
    </Dialog>
  );
}

function RemoveDialog({
  open,
  person,
  onClose,
  onDone,
}: {
  open: boolean;
  person: WeeklyPerson;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const n = note.trim();
  const remove = () => {
    setTried(true);
    if (!n) return;
    setFailure(null);
    start(async () => {
      const r = await setWeeklySummary({ userId: person.id, on: false, note: n });
      if (r.ok) onDone(`Removed ${person.name} · logged · no weekly summary email from next Monday`);
      else setFailure(r.message);
    });
  };
  return (
    <Dialog
      open={open}
      size="sm"
      onClose={() => !pending && onClose()}
      title={`Remove ${person.name}?`}
      description="They stop getting the weekly summary email. Their access and alerts don’t change."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" icon={<IconTrash2 />} loading={pending} onClick={remove}>
            Remove
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Textarea
          label="Change note"
          required
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          error={tried && !n ? NOTE_WORDS : undefined}
          hint="Saved with the change in the audit log."
        />
        <Failure text={failure} />
      </div>
    </Dialog>
  );
}
