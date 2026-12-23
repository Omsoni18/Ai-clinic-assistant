import type { Metadata } from 'next';
import { DirectoryPage } from '@/components/public/DirectoryBrowser';

export const metadata: Metadata = { title: 'Search' };

export default function Page() {
  return <DirectoryPage />;
}
