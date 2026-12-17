'use client';

import { useEffect } from 'react';
import { EmptyState } from '@jirawatpyk/aura-react';
import { IconCircleDotDashed } from '@jirawatpyk/aura-react/icons';

/**
 * The status page couldn't be built (a database failure, or an open tab's refresh that failed). Spec
 * §12: no data is the neutral "Live status temporarily unavailable", never green and never a blank
 * page; both languages (the client isn't known here) and no link into the staff app. It tries again
 * by itself every minute, as the open page does (spec-checker; no board, D-084 item 13).
 */
export default function StatusError({ retry }: { error: unknown; retry: () => void }) {
  // retry() re-fetches the page; reset() would only re-render the same failure (Next 16).
  useEffect(() => {
    const id = setInterval(retry, 60_000);
    return () => clearInterval(id);
  }, [retry]);
  return (
    <main className="mx-auto box-border flex min-h-dvh w-full max-w-xl flex-col justify-center px-4 py-12">
      <h1 className="sr-only">Live status temporarily unavailable</h1>
      <EmptyState
        bordered
        icon={<IconCircleDotDashed />}
        title="Live status temporarily unavailable"
        description={
          <span className="flex flex-col gap-2">
            <span>We can’t show the latest status right now. This page tries again every minute.</span>
            <span lang="th">ไม่สามารถแสดงสถานะล่าสุดได้ชั่วคราว หน้านี้จะลองใหม่ทุกหนึ่งนาที</span>
          </span>
        }
        role="status"
      />
    </main>
  );
}
