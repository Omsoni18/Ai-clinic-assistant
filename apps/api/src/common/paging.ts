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
 * Prisma arguments for one page, starting after the row the last page ended on. One extra row is
 * read to know whether there is more. The ordering must end in the id, so no row is skipped or
 * repeated when several share a time or a name.
 */
export const pageArgs = (p: Page) => ({ take: p.limit + 1, ...(p.after ? { cursor: { id: p.after }, skip: 1 } : {}) });

/** Cuts the extra row off and names the next page in a header, so the body stays a plain list. */
export function sendPage<T extends { id: string }>(res: Response, rows: T[], p: Page): T[] {
  if (rows.length <= p.limit) return rows;
  const page = rows.slice(0, p.limit);
  res.setHeader(NEXT_HEADER, page[page.length - 1].id);
  return page;
}
