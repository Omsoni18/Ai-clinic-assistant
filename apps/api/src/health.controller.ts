import { Controller, Get } from '@nestjs/common';
import { Public } from './common/auth';
import { PrismaService } from './db/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Public() @Get()
  async health() {
    await this.db.client.$queryRaw`SELECT 1`;
    return { ok: true };
  }
}
