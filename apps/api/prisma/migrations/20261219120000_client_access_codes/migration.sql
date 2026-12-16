-- Client businesses get their own access code type (CLT-...), separate from hospital and clinic codes.
ALTER TYPE "AccessCodeType" ADD VALUE IF NOT EXISTS 'CLIENT' BEFORE 'ADMIN';
