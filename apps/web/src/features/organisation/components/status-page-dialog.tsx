'use client';

import { Alert, Button, Dialog, TextField } from '@jirawatpyk/aura-react';
import { IconExternalLink } from '@jirawatpyk/aura-react/icons';
import { useEffect, useRef, useState, useTransition } from 'react';
import { setStatusPage } from '../actions';
import { slugProblem, suggestSlug, type ClientRow } from '../model';

/**
 * Organisation › Clients "Status page" (S21, D-084 item 4). No board draws it: built like the report
 * settings dialog. Publishing makes a page anyone with the link can open, so the dialog says what it
 * shows and what it never shows; taking it down asks once more. One audit row either way (the clients
 * row trigger).
 */
export function StatusPageDialog({
  open,
  row,
  onClose,
  onDone,
}: {
  open: boolean;
  row: ClientRow;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const current = row.statusPage?.kind === 'set' ? row.statusPage.slug : null;
  const [slug, setSlug] = useState(current ?? suggestSlug(row.name));
  const [tried, setTried] = useState(false);
  const [confirmDown, setConfirmDown] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Focus follows the step (spec-checker: the pressed button unmounted and focus fell to the body).
  const keepRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const stepped = useRef(false);
  useEffect(() => {
    if (!stepped.current) return;
    (confirmDown ? keepRef : downRef).current?.focus();
  }, [confirmDown]);
  const step = (down: boolean) => {
    stepped.current = true;
    setConfirmDown(down);
  };

  const value = slug.trim().toLowerCase();
  const problem = slugProblem(value);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  /** Only the confirm step sends '' (take down); the address field never does (spec-checker High). */
  const save = (next: string, takeDown = false) => {
    setTried(true);
    if (!takeDown && slugProblem(next)) return;
    if (!takeDown && next === current) return onClose();
    setFailure(null);
    start(async () => {
      const r = await setStatusPage({ clientId: row.id, slug: next });
      if (!r.ok) return setFailure(r.message);
      onDone(
        next
          ? `${row.name}’s status page is live at /status/${next} · logged`
          : `${row.name}’s status page is down · logged`,
      );
    });
  };

  return (
    <Dialog
      open={open}
      size="sm"
      onClose={() => !pending && onClose()}
      title={`Status page · ${row.name}`}
      description="A public page with this client’s websites: up or down now, and the last 90 days. Anyone with the link can open it; the random ending keeps it hard to guess."
      footer={
        confirmDown ? (
          <>
            <Button ref={keepRef} variant="secondary" onClick={() => step(false)} disabled={pending}>
              Keep it
            </Button>
            <Button variant="danger" loading={pending} onClick={() => save('', true)}>
              Take the page down
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button variant="primary" loading={pending} onClick={() => save(value)}>
              {current ? 'Save address' : 'Publish page'}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3.5">
        {confirmDown ? (
          <Alert tone="warning" title={`Take ${row.name}’s status page down?`}>
            {`/status/${current} stops working at once and shows “There’s no status page at this address”. Anyone with the link loses it. You can publish it again later.`}
          </Alert>
        ) : (
          <>
            <TextField
              label="Address"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              touchHeight
              autoComplete="off"
              spellCheck={false}
              error={tried && problem ? problem : undefined}
              hint={`${origin}/status/${value || '…'}`}
            />
            {current && value !== current && value !== '' && (
              <Alert tone="warning" title="The old address stops working">
                {`/status/${current} gives “There’s no status page at this address” once you save. Send the client the new link.`}
              </Alert>
            )}
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-fg-secondary">
              <li>
                Shows each site’s name, Operational / Degraded / Outage / Planned maintenance, and uptime.
              </li>
              <li>
                Never shows incident numbers, root causes, notes, people or SSL, keyword and redirect
                problems.
              </li>
              <li>
                In the client’s language ({row.language === 'TH' ? 'Thai' : 'English'}), with an EN / TH
                switch.
              </li>
            </ul>
            {current && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <a
                  href={`/status/${current}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center gap-1 text-sm"
                >
                  Open the page
                  <IconExternalLink size="sm" aria-hidden />
                </a>
                <Button
                  variant="secondary"
                  size="sm"
                  touchHeight
                  ref={downRef}
                  onClick={() => step(true)}
                  disabled={pending}
                >
                  Take down…
                </Button>
              </div>
            )}
          </>
        )}
        {failure && (
          <Alert tone="danger" title="Not saved" role="alert">
            {failure}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
