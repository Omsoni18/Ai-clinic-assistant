'use client';

import { RecordsView } from '@/components/portal/RecordsView';

/** Client portal: bills from the companies and finance offices this person linked. */
export default function InvoicesPage() {
  return <RecordsView invoicesOnly />;
}
