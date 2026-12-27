import { tmpdir } from 'os';
import { join } from 'path';

// Tests run against a separate database. The app connects as the restricted role so RLS is exercised.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://clinic_app:clinic_app@localhost:5432/clinic_test';
process.env.MIGRATION_DATABASE_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? 'postgresql://clinic:clinic@localhost:5432/clinic_test';
process.env.JWT_SECRET = 'test-secret';
process.env.OTP_DEV_MODE = 'true';
process.env.NODE_ENV = 'test';
process.env.STORAGE_DIR = join(tmpdir(), 'clinic-test-storage');
process.env.WHATSAPP_MODE = 'simulator';
process.env.WHATSAPP_APP_SECRET = '';
process.env.PUBLIC_BASE_URL = 'https://app.example.test';
process.env.API_PUBLIC_URL = 'https://api.example.test';
process.env.REMINDERS_ENABLED = 'false';
process.env.BACKUP_SCHEDULE_ENABLED = 'false';
process.env.GEMINI_API_KEY = '';
process.env.STT_PROVIDER = '';
process.env.DATA_ENCRYPTION_KEY = '0'.repeat(63) + '1';
// Tests sign in many times from one address within seconds; the dedicated security tests lower these.
process.env.OTP_RESEND_SECONDS = '0';
process.env.OTP_IP_REQUESTS_PER_15_MIN = '100000';
process.env.OTP_IP_VERIFIES_PER_15_MIN = '100000';
process.env.OTP_FAILURES_BEFORE_LOCK = '10';
process.env.OTP_CODES_PER_15_MIN = '1000';
process.env.ACCESS_CODE_IP_TRIES_PER_15_MIN = '100000';
process.env.API_RATE_LIMIT_PER_MIN = '100000';
process.env.API_ANON_RATE_LIMIT_PER_MIN = '100000';
