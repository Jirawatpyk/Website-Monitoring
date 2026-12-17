import { StatusNotFound } from '@/features/status-page';

/** `/status` with no address (D-084 item 4: one 404 for every page that isn't there). */
export default function NotFound() {
  return <StatusNotFound />;
}
