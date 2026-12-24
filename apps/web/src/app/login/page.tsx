import { AuthFlow } from '@/components/AuthFlow';

/** Log in: for people who already registered. */
export default function LoginPage() {
  return <AuthFlow page="login" />;
}
