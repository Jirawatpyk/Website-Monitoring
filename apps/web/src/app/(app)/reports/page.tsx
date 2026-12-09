import type { Metadata } from 'next';
import { Container, PageHeader } from '@jirawatpyk/aura-react';
import { formatDay, formatTime } from '@dxt/shared';
import { pickMonth, ReportsView } from '@/features/reports';
import { loadReportsPage } from '@/features/reports/server';
import { NoAccess } from '@/components/states';
import { getAccess } from '@/lib/auth/session';
import { serverEnv } from '@/lib/env';
import { createClient } from '@/lib/supabase/server';

export const metadata: Metadata = { title: 'Uptime reports' };

/** `/reports` — Uptime reports (board Reports, spec §14.12; S20, D-072, D-073). Every staff role reads. */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await getAccess();
  // staff only, as an allow-list: a role added later sees nothing by default (security review S20)
  const STAFF = ['admin', 'responder', 'stakeholder', 'viewer'];
  if (access.status !== 'active' || !STAFF.includes(access.profile.role)) {
    return (
      <Container>
        <div className="flex flex-col gap-6">
          <PageHeader titleHideBelow="lg" eyebrow="REPORTS" title="Uptime reports" />
          <NoAccess
            title="Reports are for the DxT team"
            description="Your monthly report comes by email from your account manager."
          />
        </div>
      </Container>
    );
  }
  const now = new Date();
  const month = pickMonth((await searchParams).month, now);
  const data = await loadReportsPage(await createClient(), month, now, {
    id: access.profile.id,
    role: access.profile.role,
  });
  // "reports@…" from "DxT Solutions <reports@…>" (D-083 item 7), for the confirm's From line
  const from = serverEnv().REPORT_EMAIL_FROM ?? '';
  const fromAddress = /<([^>]+)>/.exec(from)?.[1] ?? (from || 'reports@');
  return (
    <Container>
      <ReportsView
        data={data}
        asOf={`${formatDay(now, { weekday: true })} ${formatTime(now)}`}
        now={now.toISOString()}
        canOpen={access.profile.role !== 'viewer'}
        canSwitch={access.profile.role === 'admin'}
        sender={access.profile.displayName}
        fromAddress={fromAddress}
      />
    </Container>
  );
}
