import type { Metadata } from 'next';
import { DirectoryPage } from '@/components/public/DirectoryBrowser';

export const metadata: Metadata = { title: 'Nearby services' };

export default function Page() {
  return <DirectoryPage nearby />;
}
