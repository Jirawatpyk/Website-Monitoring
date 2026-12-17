import { notFound } from 'next/navigation';

/** `/status` with no address: the status page's own 404, never the staff app's (code review). */
export default function StatusIndex() {
  notFound();
}
