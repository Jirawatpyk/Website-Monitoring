'use client';

import { Alert, Card, Switch } from '@jirawatpyk/aura-react';
import { useRouter } from 'next/navigation';
import { useOptimistic, useState, useTransition } from 'react';
import { setScheduledReport } from '../actions';
import type { ScheduledCard, ScheduledKind } from '../scheduled';

const ADMIN_ONLY = 'Only an Admin can change this.';

/**
 * "Scheduled reports" (boards Reports / MReports S20b, spec §42 item 7, D-083 item 8): from md three
 * cards side by side, on a phone one card with a row each. An Admin switches; everyone else sees the
 * state, with the reason the switch is locked.
 */
export function ScheduledReports({
  cards,
  canSwitch,
  ready,
}: {
  cards: ScheduledCard[];
  canSwitch: boolean;
  /** false until `migrate-production` adds the switches. */
  ready: boolean;
}) {
  const router = useRouter();
  const [failure, setFailure] = useState<string | null>(null);
  const [, start] = useTransition();
  const on = Object.fromEntries(cards.map((c) => [c.kind, c.on])) as Record<ScheduledKind, boolean>;
  const [shown, setShown] = useOptimistic(on, (s, [k, v]: [ScheduledKind, boolean]) => ({ ...s, [k]: v }));
  const locked = !canSwitch || !ready;
  const lockWords = !canSwitch ? ADMIN_ONLY : 'The switches open in a minute, once the update finishes.';

  const flip = (kind: ScheduledKind, value: boolean) => {
    setFailure(null);
    start(async () => {
      setShown([kind, value]);
      const r = await setScheduledReport({ kind, on: value });
      if (!r.ok) setFailure(r.message);
      router.refresh();
    });
  };

  const control = (c: ScheduledCard, short: boolean) => (
    <Switch
      label={c.title}
      description={short ? `${c.short} · ${shown[c.kind] === on[c.kind] ? c.noteShort : '…'}` : undefined}
      checked={shown[c.kind]}
      readOnly={locked}
      icon={locked ? 'lock' : undefined}
      aria-describedby={locked ? 'scheduled-lock' : undefined}
      onChange={(v) => flip(c.kind, v)}
    />
  );

  return (
    <section className="flex flex-col gap-3" aria-labelledby="scheduled-h">
      <h2 id="scheduled-h" className="m-0 font-mono text-xs font-normal tracking-wide text-fg-secondary">
        SCHEDULED REPORTS
      </h2>
      {/* from md: a card each (Reports) */}
      <div className="grid gap-4 max-md:hidden md:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.kind}>
            <div className="flex flex-col gap-2">
              {control(c, false)}
              <p className="m-0 text-sm text-fg-secondary">{c.text}</p>
              <p className="m-0 text-xs text-fg-secondary">{c.note}</p>
            </div>
          </Card>
        ))}
      </div>
      {/* a phone: one card, a row each (MReports) */}
      <div className="overflow-hidden rounded-aura-lg border border-border-default bg-bg-surface md:hidden">
        <ul className="m-0 flex list-none flex-col p-0">
          {cards.map((c) => (
            <li key={c.kind} className="border-t border-border-subtle px-3.5 py-3 first:border-t-0">
              {control(c, true)}
            </li>
          ))}
        </ul>
      </div>
      {locked && (
        <p id="scheduled-lock" className="m-0 text-xs text-fg-secondary">
          {lockWords}
        </p>
      )}
      {failure && (
        <Alert tone="danger" title="Not changed" role="alert">
          {failure}
        </Alert>
      )}
    </section>
  );
}
