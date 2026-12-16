import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new BadRequestException({
      message: 'Invalid input',
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

/** Indian mobile normalised to 12 digits: 91XXXXXXXXXX */
export const mobileSchema = z
  .string()
  .transform((s) => s.replace(/\D/g, ''))
  .transform((s) => (s.length === 10 ? `91${s}` : s))
  .refine((s) => /^91[6-9]\d{9}$/.test(s), 'Enter a valid Indian mobile number');

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

/** An email address, stored and compared in lower case. */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address'));
