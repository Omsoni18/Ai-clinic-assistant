import { MessageDirection } from '../../generated/prisma/enums';

/**
 * The messages of a chat that its phone has seen: what came in, and what went out. One that is still
 * waiting, or was held back (the patient left the number, say) or failed, may tell of somebody who
 * is not on this number any more. Staff see those in the inbox; the number's holder does not.
 */
export const REACHED_PHONE = { OR: [{ direction: MessageDirection.IN }, { status: { notIn: ['queued', 'failed'] } }] };
