import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { env } from '../config/env';

/**
 * Patient download links for signed prescriptions. The link carries an HMAC so the
 * verify token printed in the QR code cannot fetch the PDF on its own.
 */
@Injectable()
export class ConsultationsLinks {
  publicPdfUrl(verifyToken: string): string {
    return `${env.apiPublicUrl}/public/rx/${verifyToken}/pdf?sig=${this.sig(verifyToken)}`;
  }

  check(verifyToken: string, sig: string): boolean {
    const expected = Buffer.from(this.sig(verifyToken));
    return Buffer.byteLength(sig) === expected.length && timingSafeEqual(Buffer.from(sig), expected);
  }

  private sig(token: string) {
    return createHmac('sha256', env.jwtSecret).update(`rx-pdf:${token}`).digest('base64url').slice(0, 32);
  }
}
