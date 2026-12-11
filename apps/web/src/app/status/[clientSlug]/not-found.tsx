import { StatusNotFound } from '@/features/status-page';

/** Any slug without a page (D-084 item 4: unknown, taken down and internal look the same). */
export default function NotFound() {
  return <StatusNotFound />;
}
