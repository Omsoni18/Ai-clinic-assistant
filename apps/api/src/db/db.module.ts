import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { CacheService } from '../cache/cache.service';
import { AuditService } from '../audit/audit.service';
import { RateLimitService } from '../security/rate-limit.service';
import { JobsService } from '../jobs/jobs.service';
import { SecurityEventsService } from '../security/security-events.service';

@Global()
@Module({ providers: [PrismaService, AuditService, RateLimitService, SecurityEventsService, JobsService, CacheService], exports: [PrismaService, AuditService, RateLimitService, SecurityEventsService, JobsService, CacheService] })
export class DbModule {}
