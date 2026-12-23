import type { Metadata } from 'next';
import { DirectoryPage } from '@/components/public/DirectoryBrowser';

export const metadata: Metadata = { title: 'Find doctors' };

export default function Page() {
  return <DirectoryPage category="doctor" />;
}
