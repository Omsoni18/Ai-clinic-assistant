import type { Metadata } from 'next';
import { AuthFlow } from '@/components/AuthFlow';

export const metadata: Metadata = { title: 'Register' };

/** Register: first time only. Makes the account and gives organisations their access code. */
export default function RegisterPage() {
  return <AuthFlow page="register" />;
}
