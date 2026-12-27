import type { Response } from 'express';
import { z } from 'zod';

/** Response header with the id to pass as ?after= for the next page. Absent on the last page. */
export const NEXT_HEADER = 'X-Next-Cursor';

export interface Page { limit: number; after?: string }

/** ?limit= and ?after= of a list endpoint. */
export const pageQuery = (fallback: number, max = 200) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(max).default(fallback),
    after: z.uuid().optional(),
  });

/**
 * Prisma arguments for one page, starting at the row the last page ended on; sendPage leaves that
 * row out. It is not skipped here, because it may no longer be in the list (a bill paid since, in
 * the unpaid list), and the skip would then drop the next one instead. One extra row is read to
 * know whether there is more. The ordering must end in the id, so no row is skipped or repeated
 * when several share a time or a name.
 */
export const pageArgs = (p: Page) => ({ take: p.limit + (p.after ? 2 : 1), ...(p.after ? { cursor: { id: p.after } } : {}) });

/** Cuts the extra rows off and names the next page in a header, so the body stays a plain list. */
export function sendPage<T extends { id: string }>(res: Response, found: T[], p: Page): T[] {
  const rows = found.filter((r) => r.id !== p.after);
  if (rows.length <= p.limit) return rows;
  const page = rows.slice(0, p.limit);
  res.setHeader(NEXT_HEADER, page[page.length - 1].id);
  return page;
}
