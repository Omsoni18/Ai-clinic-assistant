import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { AuditService } from '../audit/audit.service';
import { RateLimitService } from '../security/rate-limit.service';
import { SecurityEventsService } from '../security/security-events.service';

@Global()
@Module({ providers: [PrismaService, AuditService, RateLimitService, SecurityEventsService], exports: [PrismaService, AuditService, RateLimitService, SecurityEventsService] })
export class DbModule {}
