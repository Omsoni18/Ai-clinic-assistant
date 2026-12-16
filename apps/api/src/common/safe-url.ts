import { z } from 'zod';

/**
 * True only for an absolute http(s) link. Anything else (javascript:, data:, vbscript:, file:)
 * would run script or open local content when a visitor clicks it, so it is never stored or shown.
 */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const u = new URL(value.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
  } catch {
    return false;
  }
}

/** An http(s) link, for any URL a user types that is later shown to someone else as a link. */
export const httpUrl = () =>
  z.string().trim().max(2000).refine(isHttpUrl, 'Use a link that starts with https://');

/** The link if it is http(s), otherwise null (for values saved before validation was strict). */
export const safeHttpUrl = (value: string | null | undefined): string | null => (isHttpUrl(value) ? value.trim() : null);
