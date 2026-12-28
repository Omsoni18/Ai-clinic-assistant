import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Auth, PlatformAdmin, Public, Roles, UserOnly, type AuthContext, type UserOnlyContext } from '../common/auth';
import { mobileSchema, parse } from '../common/validate';
import { rateLimit } from '../common/rate-limit';
import { visitorKey } from '../ai/policy-log.service';
import { AssistantService } from './assistant.service';
import { DiscoveryService } from './discovery.service';
import { Idempotent } from '../idempotency/idempotency.interceptor';
import { CATEGORIES, FACILITY_TYPES, SEARCH_SPECIALTIES } from './specialties';

const num = (min: number, max: number) => z.coerce.number().min(min).max(max).optional();
const text = (max: number) => z.string().trim().max(max).optional();

const searchQuery = z.object({
  q: text(80),
  specialty: z.enum(Object.keys(SEARCH_SPECIALTIES) as [string, ...string[]]).optional(),
  category: z.enum(CATEGORIES).optional(),
  city: text(60),
  area: text(60),
  pincode: z.string().regex(/^[1-9]\d{5}$/, 'PIN code is 6 digits').optional(),
  lat: num(6, 38),
  lng: num(68, 98),
  radiusKm: num(1, 200),
  availableWithinDays: z.coerce.number().int().min(1).max(14).optional(),
  maxFeeRupees: num(0, 100000),
  page: z.coerce.number().int().min(1).max(100).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
}).refine((x) => (x.lat == null) === (x.lng == null), 'Give both lat and lng');

const listingBody = z.object({
  listed: z.boolean().optional(),
  facilityType: z.enum(FACILITY_TYPES).optional(),
  area: z.string().trim().max(80).nullable().optional(),
  pincode: z.string().regex(/^[1-9]\d{5}$/).nullable().optional(),
  latitude: z.number().min(6).max(38).nullable().optional(),
  longitude: z.number().min(68).max(98).nullable().optional(),
  openingHours: z.string().trim().max(200).nullable().optional(),
  website: z.string().trim().max(200).url().refine((u) => /^https?:\/\//.test(u), 'Use an http(s) link').nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  services: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  publicEmail: z.string().trim().email().max(120).nullable().optional(),
});

const ip = (req: Request) => req.ip ?? 'unknown';

/**
 * Public healthcare and services directory. Read endpoints need no sign-in and return only
 * verified listing fields; booking needs a signed-in person (by mobile number or email).
 */
@Controller('directory')
export class DiscoveryController {
  constructor(private readonly svc: DiscoveryService, private readonly assistant: AssistantService) {}

  @Public() @Get('featured')
  async featured(@Req() req: Request) {
    await rateLimit(`dir:${ip(req)}`, 120, 60_000);
    return this.svc.featured();
  }

  @Public() @Get('specialties')
  specialties() {
    return this.svc.specialties();
  }

  @Public() @Get('search')
  async search(@Req() req: Request, @Query() query: unknown) {
    await rateLimit(`dir:${ip(req)}`, 120, 60_000);
    return this.svc.search(parse(searchQuery, query));
  }

  @Public() @Get('providers/:id')
  async provider(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    await rateLimit(`dir:${ip(req)}`, 120, 60_000);
    return this.svc.provider(id);
  }

  @Public() @Get('doctors/:id')
  async doctor(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    await rateLimit(`dir:${ip(req)}`, 120, 60_000);
    return this.svc.doctor(id);
  }

  /** Website assistant. Same medical policy as WhatsApp; no patient data. */
  @Public() @Post('assistant') @HttpCode(200)
  async ask(@Req() req: Request, @Body() body: unknown) {
    await rateLimit(`assist:${ip(req)}`, 20, 60_000);
    const input = parse(z.object({
      message: z.string().trim().min(1).max(1000),
      city: text(60),
      lat: z.number().min(6).max(38).optional(),
      lng: z.number().min(68).max(98).optional(),
    }), body);
    return this.assistant.answer({ ...input, visitorKey: visitorKey(req.ip, req.headers['user-agent']) });
  }

  /** Book a slot as the signed-in person, for themselves or family on their own number. */
  @UserOnly() @Idempotent() @Post('book')
  async book(@Req() req: Request & { auth: UserOnlyContext }, @Body() body: unknown) {
    await rateLimit(`book:${req.auth.userId}`, 10, 10 * 60_000);
    const input = parse(z.object({
      clinicId: z.string().uuid(),
      doctorId: z.string().uuid(),
      startsAt: z.string().datetime({ offset: true }),
      branchId: z.string().uuid().optional(),
      patientId: z.string().uuid().optional(),
      name: z.string().trim().min(2).max(80).optional(),
      ageYears: z.number().int().min(0).max(120).optional(),
      /** Contact number, for an account that has none (registered by email). Ignored otherwise. */
      mobile: mobileSchema.optional(),
    }), body);
    return this.svc.book(req.auth.userId, req.auth.ip, input);
  }

  // Owner: the clinic's own listing
  @Roles() @Get('listing')
  listing(@Auth() auth: AuthContext) {
    return this.svc.listing(auth.clinicId);
  }

  @Roles() @Put('listing')
  updateListing(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.svc.updateListing(auth.clinicId, parse(listingBody, body));
  }

  // Platform admin: verification
  @PlatformAdmin() @Get('admin/listings')
  pending() {
    return this.svc.pending();
  }

  @PlatformAdmin() @Post('admin/listings/:id/verify') @HttpCode(200)
  verify(@Req() req: Request & { auth: UserOnlyContext }, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = parse(z.object({ note: z.string().trim().min(3).max(500) }), body);
    return this.svc.verify(id, req.auth.userId, note);
  }

  @PlatformAdmin() @Post('admin/listings/:id/unverify') @HttpCode(200)
  unverify(@Req() req: Request & { auth: UserOnlyContext }, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = parse(z.object({ note: z.string().trim().min(3).max(500) }), body);
    return this.svc.unverify(id, req.auth.userId, note);
  }
}
