'use client';

import { Alert, Button, Dialog, Textarea, toast } from '@jirawatpyk/aura-react';
import { IconMail } from '@jirawatpyk/aura-react/icons';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { monthLabel } from '../month';
import type { ReportRow } from '../page-data';

/**
 * Send / Resend confirm (boards Reports dialog, MReports send sheet; spec §42 item 7; D-083): what goes
 * to whom from whom, the AM note on a first send (no board draws it — D-083 item 5), "Emails can't be
 * recalled · logged in the audit log". One Dialog at every width; the phone keeps its board's shorter
 * title and button.
 */
export function SendDialog({
  open,
  row,
  month,
  sender,
  fromAddress,
  onClose,
}: {
  open: boolean;
  row: ReportRow;
  month: string;
  /** The signed-in person's name ("sent as Tao"). */
  sender: string;
  /** The reports sender's address ("reports@…"). */
  fromAddress: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const resend = row.send.action === 'resend';
  const label = monthLabel(month);
  const am = row.am && row.am !== '—' && row.am !== 'No AM' ? row.am : null;
  const facts: [string, string][] = [
    ['Client', row.client],
    ['Report', `${label} · PDF, DxT branding`],
    [
      'Uptime · incidents',
      row.incidents === '0'
        ? `${row.uptime} · no incidents`
        : `${row.uptime} · ${row.incidents}${row.incidentNote ? ` (${row.incidentNote})` : ''}`,
    ],
    ['To', `${(row.contacts ?? []).join(', ') || '—'}${am ? ` · cc ${am} (AM)` : ''}`],
    ['From', `${fromAddress} · sent as ${sender}`],
  ];

  const confirm = () => {
    setFailure(null);
    start(async () => {
      const res = await fetch(`/api/reports/${row.clientId}/${month}/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: resend ? 'resend' : 'manual',
          ...(!resend && note.trim() ? { note: note.trim() } : {}),
          ...(row.version ? { version: row.version } : {}),
        }),
      }).catch(() => null);
      const body = (await res?.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        delivered?: boolean;
        failed?: boolean;
      } | null;
      if (!res?.ok || !body?.ok) {
        setFailure(body?.message ?? 'Couldn’t send. Check your connection and try again.');
        return;
      }
      if (body.failed) {
        // logged and frozen, but the email didn't go: the row says "Send failed — try again"
        toast.error(
          resend
            ? `The second copy to ${row.client} couldn’t be sent`
            : `The email to ${row.client} couldn’t be sent`,
          {
            description: resend
              ? 'The client still has the copy sent before. Try again from the row · logged in the audit log.'
              : 'Nothing reached the client. Try again from the row · logged in the audit log.',
          },
        );
        onClose();
        router.refresh();
        return;
      }
      // "Sent" means delivered (D-083 item 6): until the email has gone it is on its way.
      toast.success(
        body.delivered === false
          ? `${label} report is on its way to ${row.client}${am ? ` · cc ${am}` : ''} · logged in the audit log`
          : `${label} report ${resend ? 'resent' : 'sent'} to ${row.client}${am ? ` · cc ${am}` : ''} · logged in the audit log`,
      );
      onClose();
      router.refresh();
    });
  };

  return (
    <Dialog
      open={open}
      size="md"
      onClose={() => !pending && onClose()}
      title={
        <>
          {resend ? 'Resend' : 'Send'} the {label} report
          <span className="max-md:hidden"> to {row.client}</span>?
        </>
      }
      description={
        resend
          ? (row.send.resendLine ?? 'The client gets a second copy.')
          : 'The client gets the PDF by email now. Check the AM note first.'
      }
      footer={
        <div className="flex w-full flex-col gap-3 md:flex-row md:items-center">
          <p className="m-0 text-center text-xs text-fg-secondary md:flex-1 md:text-left">
            Emails can’t be recalled · logged in the audit log
          </p>
          <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
            <Button variant="secondary" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button variant="primary" icon={<IconMail />} loading={pending} onClick={confirm}>
              {resend ? (
                <>
                  Resend<span className="max-md:hidden"> report</span>
                </>
              ) : (
                'Send report'
              )}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3.5">
        <dl className="m-0 flex flex-col rounded-aura-md border border-border-default px-3 py-1 text-sm md:px-3.5">
          {facts.map(([k, v]) => (
            <div
              key={k}
              className="flex justify-between gap-3 border-t border-border-subtle py-2 first:border-t-0"
            >
              <dt className="shrink-0 text-fg-secondary">{k}</dt>
              <dd className="m-0 text-right font-medium break-words">{v}</dd>
            </div>
          ))}
        </dl>
        {!resend && row.amNote && (
          <p className="m-0 text-sm text-fg-secondary">Note already printed on the PDF: “{row.amNote}”</p>
        )}
        {!resend && !row.amNote && (
          <Textarea
            label="Note from your account manager"
            optional
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            hint="Printed on the PDF as you write it, in Thai or English. Leave it empty to send the draft as it is. It can’t be changed after sending."
          />
        )}
        {failure && (
          <Alert tone="danger" title="Not sent" role="alert">
            {failure}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
