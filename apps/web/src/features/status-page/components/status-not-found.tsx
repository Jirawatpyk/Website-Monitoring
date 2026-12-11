import { EmptyState } from '@jirawatpyk/aura-react';
import { IconSearch } from '@jirawatpyk/aura-react/icons';

/**
 * An unknown slug, a page taken down and an internal client all look the same (D-084 item 4), so
 * this says nothing about which. No board draws it: the boards' calm card, both languages at once
 * (an unknown address has no client language), and no link into the staff app.
 */
export function StatusNotFound() {
  return (
    <main className="mx-auto box-border flex min-h-dvh w-full max-w-xl flex-col justify-center px-4 py-12">
      <h1 className="sr-only">There’s no status page at this address</h1>
      <EmptyState
        bordered
        icon={<IconSearch />}
        title="There’s no status page at this address"
        description={
          <span className="flex flex-col gap-2">
            <span>Check the link you were sent, or ask your account manager for it.</span>
            <span lang="th">
              ไม่พบหน้าสถานะเว็บไซต์ที่ลิงก์นี้ ตรวจสอบลิงก์อีกครั้ง หรือติดต่อผู้ดูแลบัญชีของท่าน
            </span>
          </span>
        }
      />
    </main>
  );
}
