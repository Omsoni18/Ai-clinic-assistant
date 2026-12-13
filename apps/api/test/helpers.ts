import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppModule } from '../src/app.module';
import { ClaudeService } from '../src/ai/claude.service';
import { PrismaClient } from '../generated/prisma/client';
import { addDays, istDate, weekday } from '../src/common/time';

/** Scripted stand-in for the Claude client: each call returns the next queued response. */
export class FakeClaude {
  createQueue: unknown[] = [];
  parseQueue: unknown[] = [];
  calls: { kind: 'create' | 'parse'; params: any }[] = [];
  model = 'test-model';
  common = { model: 'test-model', betas: [], fallbacks: 'default' };
  api = {
    beta: {
      messages: {
        create: async (params: any) => {
          this.calls.push({ kind: 'create', params: structuredClone(params) });
          const next = this.createQueue.shift();
          if (!next) throw new Error('FakeClaude: no queued create response');
          return next;
        },
        parse: async (params: any) => {
          this.calls.push({ kind: 'parse', params });
          const next = this.parseQueue.shift();
          if (!next) throw new Error('FakeClaude: no queued parse response');
          return next;
        },
      },
    },
  };
}

export function toolUse(name: string, input: Record<string, unknown>, id = `tu_${Math.random().toString(36).slice(2)}`) {
  return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] };
}
export function say(text: string) {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text }] };
}

export const owner = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL! }),
});

export async function resetDb() {
  const tables = await owner.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await owner.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
}

export async function bootApp() {
  const claude = new FakeClaude();
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ClaudeService)
    .useValue(claude)
    .compile();
  const app = mod.createNestApplication({ rawBody: true });
  await app.init();
  return { app, claude };
}

export async function login(app: INestApplication, mobile: string): Promise<{ token: string; body: any }> {
  const r1 = await request(app.getHttpServer()).post('/auth/otp/request').send({ mobile }).expect(200);
  const r2 = await request(app.getHttpServer()).post('/auth/otp/verify').send({ mobile, code: r1.body.devCode }).expect(200);
  return { token: r2.body.token, body: r2.body };
}

/** Next date (not today) that falls on a Monday, in IST */
export function nextMonday(): string {
  let d = addDays(istDate(), 1);
  while (weekday(d) !== 1) d = addDays(d, 1);
  return d;
}

/**
 * Creates a clinic with owner, doctor (a user), receptionist, nurse and accountant,
 * Monday 10:00–12:00 timings, and two patients.
 */
export async function seedClinic(name = 'Test Dental', prefix = '90000') {
  return owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
    const clinic = await tx.clinic.create({ data: { name, city: 'Vadodara', address: '1 Test Road', phone: '+91 265 111 1111' } });
    const mk = async (suffix: string, role: 'OWNER' | 'DOCTOR' | 'RECEPTIONIST' | 'NURSE' | 'ACCOUNTANT') => {
      const mobile = `91${prefix}${suffix}`;
      const u = await tx.user.create({ data: { mobile, name: `${role} ${name}` } });
      await tx.membership.create({ data: { userId: u.id, clinicId: clinic.id, role } });
      return { ...u, mobile: mobile.slice(2) };
    };
    const users = {
      owner: await mk('00001', 'OWNER'),
      doctor: await mk('00002', 'DOCTOR'),
      receptionist: await mk('00003', 'RECEPTIONIST'),
      nurse: await mk('00004', 'NURSE'),
      accountant: await mk('00005', 'ACCOUNTANT'),
    };
    const doctor = await tx.doctor.create({
      data: {
        clinicId: clinic.id, userId: users.doctor.id, name: 'Dr. Test Doctor', qualification: 'BDS',
        registrationNumber: 'G-1', registrationCouncil: 'Gujarat State Dental Council', specialty: 'Dentist',
        feePaise: 50000, slotMinutes: 30,
      },
    });
    await tx.doctorSchedule.create({ data: { clinicId: clinic.id, doctorId: doctor.id, weekday: 1, startTime: '10:00', endTime: '12:00' } });
    const p1 = await tx.patient.create({ data: { clinicId: clinic.id, name: 'Amit Joshi', mobile: `91${prefix}11111`, ageYears: 34, gender: 'male', allergies: ['Amoxicillin'], chronicConditions: ['Diabetes'], notes: 'Anxious patient' } });
    const p2 = await tx.patient.create({ data: { clinicId: clinic.id, name: 'Sunita Rao', mobile: `91${prefix}22222`, ageYears: 52 } });
    if ((await tx.drug.count()) === 0) {
      await tx.drug.createMany({
        data: [
          { brand: 'Zerodol-P', generic: 'Aceclofenac + Paracetamol', strength: '100/325 mg', form: 'tablet' },
          { brand: 'Mox', generic: 'Amoxicillin', strength: '500 mg', form: 'capsule' },
          { brand: 'Hexidine', generic: 'Chlorhexidine', strength: '0.2%', form: 'mouthwash' },
        ],
      });
    }
    return { clinic, users, doctor, patients: [p1, p2] };
  });
}

export const http = (app: INestApplication, token?: string) => {
  const agent = request(app.getHttpServer());
  const wrap = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => {
    const r = agent[m](url);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') };
};
