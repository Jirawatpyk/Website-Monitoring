import { reportSendHandler } from '@/features/reports/server';

// Send / Resend a client's monthly report (S20b, D-083): an Admin or the client's AM; a note prints the PDF.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const POST = reportSendHandler();
