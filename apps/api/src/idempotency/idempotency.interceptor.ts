import {
  applyDecorators, BadRequestException, type CallHandler, ConflictException, type ExecutionContext, Injectable, Logger,
  type NestInterceptor, SetMetadata, UnprocessableEntityException, UseInterceptors,
} from '@nestjs/common';
import { createHash } from 'crypto';
import type { Request, Response } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { decrypt, encrypt, encryptionReady } from '../common/crypto';
import { PrismaService } from '../db/prisma.service';
import type { IdempotencyKey } from '../../generated/prisma/client';

const ABOUT = 'idempotent:about';
type About = (answer: any) => string | undefined;

/** After this long without an answer the first request is taken to have been cut off. */
const RUNNING_MS = 2 * 60_000;

/**
 * Makes "send it again" safe for actions that must happen once (a bill, a payment, a booking).
 * The browser sends the same Idempotency-Key with every try of one action. The first try does the
 * work and its answer is kept for a day; later tries get that answer back and nothing is repeated.
 * A try that failed is forgotten, so it can be made again. Requests without the header are unchanged.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly log = new Logger(IdempotencyInterceptor.name);

  constructor(private readonly db: PrismaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request & { auth?: { userId: string; clinicId?: string } }>();
    const key = req.headers['idempotency-key'];
    if (key === undefined || !req.auth) return next.handle();
    if (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key)) {
      throw new BadRequestException('Idempotency-Key must be 16 to 100 letters, digits, "-" or "_".');
    }
    const about = Reflect.getMetadata(ABOUT, ctx.getHandler()) as About;
    return from(this.once(req.auth, key, req, ctx.switchToHttp().getResponse<Response>(), next, about));
  }

  private async once(auth: { userId: string; clinicId?: string }, key: string, req: Request, res: Response, next: CallHandler, about: About) {
    const { userId, clinicId } = auth;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([req.method, req.originalUrl, clinicId ?? null, req.body ?? null])).digest('hex');
    const where = { userId_key: { userId, key } };
    // Already set by Nest for a success. Read now, because a request timeout may change it to 503 later.
    const httpStatus = res.statusCode;

    let mine = false;
    let seen: IdempotencyKey | null = null;
    // Neither happens when the other request failed and released the key in between: try to take it again.
    for (let i = 0; i < 5 && !mine && !seen; i++) {
      [mine, seen] = await this.db.system(async (tx) => {
        const { count } = await tx.idempotencyKey.createMany({ data: [{ userId, key, clinicId, requestHash }], skipDuplicates: true });
        return count ? [true, null] : [false, await tx.idempotencyKey.findUnique({ where })];
      });
    }
    if (seen) {
      if (seen.requestHash !== requestHash) throw new UnprocessableEntityException('This Idempotency-Key was already used for a different request.');
      if (seen.status === 'done' && seen.response) {
        res.status(seen.httpStatus ?? 200).setHeader('Idempotency-Replayed', 'true');
        return JSON.parse(seen.response.startsWith('json:') ? seen.response.slice(5) : decrypt(seen.response));
      }
      if (seen.status === 'done') {
        throw new ConflictException({ message: 'This was already saved. Reload the page to see it.', code: 'IDEMPOTENCY_DONE' });
      }
      if (seen.createdAt.getTime() > Date.now() - RUNNING_MS) throw running();
      // The server stopped before it could note the outcome. Doing it again could charge twice.
      throw new ConflictException({ message: 'The last try was cut off. Reload and check whether it was saved before trying again.', code: 'IDEMPOTENCY_UNKNOWN' });
    }

    if (!mine) throw running();

    let value: unknown;
    try {
      value = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (e) {
      await this.db.system((tx) => tx.idempotencyKey.deleteMany({ where: { userId, key } }))
        .catch((x) => this.log.error(`Could not release an idempotency key: ${(x as Error).message}`));
      throw e;
    }
    // The work is done and saved, so a problem noting it must not turn the answer into an error.
    const json = JSON.stringify(value ?? null);
    const patientId = about(value);
    await this.db.system(async (tx) => {
      // Holding the patient makes an erasure wait and then clear this answer. If it came first, nothing is kept.
      const [patient] = patientId
        ? await tx.$queryRaw<{ clinic_id: string; erased: boolean }[]>`SELECT clinic_id, erased_at IS NOT NULL AS erased FROM patients WHERE id = ${patientId}::uuid FOR SHARE`
        : [];
      const keep = !patientId || (patient && !patient.erased);
      await tx.idempotencyKey.update({
        where,
        data: {
          status: 'done', httpStatus, response: !keep ? null : encryptionReady() ? encrypt(json) : `json:${json}`,
          ...(patient ? { patientId, clinicId: patient.clinic_id } : {}),
        },
      });
    }).catch((e) => this.log.error(`Could not store an idempotent answer: ${(e as Error).message}`));
    return value;
  }
}

const running = () => new ConflictException({ message: 'This is already being saved. Please wait a moment.', code: 'IDEMPOTENCY_RUNNING' });

/**
 * This action may carry an Idempotency-Key, and is then done at most once per key. `about` picks
 * the patient whose details are in the answer, so that erasing them also clears the kept answer.
 */
export const Idempotent = (about: About = (answer) => answer?.patientId) =>
  applyDecorators(SetMetadata(ABOUT, about), UseInterceptors(IdempotencyInterceptor));
