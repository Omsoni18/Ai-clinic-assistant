import { Controller, Get } from '@nestjs/common';
import { Public } from './common/auth';
import { PrismaService } from './db/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Public() @Get()
  async health() {
    await this.db.client.$queryRaw`SELECT 1`;
    // Which release is running, so a bad one can be told apart from a slow start (deploy/release-watch.mjs).
    return { ok: true, version: (process.env.RENDER_GIT_COMMIT ?? '').slice(0, 7) || undefined };
  }
}
