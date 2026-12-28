import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { AppointmentsService, nextDates } from '../appointments/appointments.service';
import { CacheService } from '../cache/cache.service';
import { addDays, istDate } from '../common/time';
import { safeHttpUrl } from '../common/safe-url';
import { contactOnly } from '../portal/contact-only';
import { lockNumber, wantsSilence } from '../whatsapp/opt-out';
import { PrismaService, type Tx } from '../db/prisma.service';
import { AppointmentSource, AppointmentStatus } from '../../generated/prisma/enums';
import type { Clinic } from '../../generated/prisma/client';
import { specialtyLabel } from '../clinics/specialties';
import { byClinic, ContactsService, type DoctorContact, type PublicContact, type PublicContacts } from '../contacts/contacts.service';
import { categoryOf, clinicKindMatches, doctorMatches, FACILITY_LABEL, HEALTHCARE_KINDS, SEARCH_SPECIALTIES, type Category, type FacilityType } from './specialties';

export interface SearchParams {
  q?: string;
  specialty?: string;
  /** Directory section; omitted means every section */
  category?: Category;
  city?: string;
  area?: string;
  pincode?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  /** Only providers with a free slot within this many days (1 = today) */
  availableWithinDays?: number;
  maxFeeRupees?: number;
  page?: number;
  pageSize?: number;
}

export interface DoctorCard {
  id: string;
  /** Doctor for healthcare organisations; consultant, advisor and so on for others */
  role: string;
  name: string;
  qualification: string;
  specialty: string;
  /** Healthcare only. Entered by the clinic; the platform has not checked it against the council register. */
  registration: { council: string; number: string; status: 'provided_by_clinic' } | null;
  feeRupees: number;
  nextAvailable: { date: string; time: string; freeSlots: number } | null;
  /**
   * How to reach this person: their own verified professional number when they chose that and
   * the organisation allows it, otherwise the organisation's contact they picked.
   */
  contact: DoctorContact | null;
}

export interface ProviderCard {
  id: string;
  name: string;
  category: Exclude<Category, 'doctor'>;
  description: string | null;
  services: string[];
  email: string | null;
  /** The organisation's own OTP-verified WhatsApp number, digits only, for wa.me links. Never a platform number. */
  whatsapp: string | null;
  /** The organisation's own published contacts. Numbers appear only once verified by OTP. */
  contacts: PublicContact[];
  facilityType: FacilityType;
  facilityLabel: string;
  kind: string;
  address: string | null;
  area: string | null;
  city: string | null;
  pincode: string | null;
  /** The organisation's own OTP-verified phone number (E.164). Never a platform number. */
  phone: string | null;
  openingHours: string | null;
  website: string | null;
  location: { lat: number; lng: number } | null;
  distanceKm: number | null;
  mapUrl: string | null;
  directionsUrl: string | null;
  verifiedAt: string;
  specialties: string[];
  doctors: DoctorCard[];
  bookable: boolean;
}

const LISTED_SELECT = {
  id: true, name: true, specialty: true, facilityType: true, address: true, area: true, city: true, pincode: true, phone: true,
  openingHours: true, website: true, latitude: true, longitude: true, mapUrl: true, directoryVerifiedAt: true,
  directoryVerifiedHash: true, description: true, services: true, publicEmail: true, whatsappNumber: true,
} as const;

type ListedClinic = Pick<Clinic, keyof typeof LISTED_SELECT>;

/**
 * Fingerprint of everything the directory shows about a clinic. Verification stores it; a later
 * change to any of these fields (through Settings or the listing form) hides the listing until
 * platform admin verifies it again, so the directory never shows unverified details.
 */
export function listingHash(c: Pick<Clinic, 'name' | 'address' | 'area' | 'city' | 'pincode' | 'phone' | 'openingHours' | 'website' | 'latitude' | 'longitude' | 'mapUrl' | 'facilityType' | 'specialty' | 'description' | 'services' | 'publicEmail' | 'whatsappNumber'>): string {
  const parts = [c.name, c.address, c.area, c.city, c.pincode, c.phone, c.openingHours, c.website, c.latitude, c.longitude, c.mapUrl, c.facilityType, c.specialty, c.description, c.services, c.publicEmail, c.whatsappNumber];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Google Maps directions to the clinic's own coordinates, or to its address when it has none. */
export function directionsUrl(c: Pick<Clinic, 'latitude' | 'longitude' | 'name' | 'address' | 'city' | 'pincode'>): string | null {
  if (c.latitude != null && c.longitude != null) {
    return `https://www.google.com/maps/dir/?api=1&destination=${c.latitude},${c.longitude}`;
  }
  const addr = [c.name, c.address, c.city, c.pincode].filter(Boolean).join(', ');
  return c.address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}` : null;
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/** How far ahead a card looks for a doctor's next free time, and how long that answer is kept. */
const CARD_DAYS = 7;
const AVAILABILITY_SECONDS = 30;
/** Next free time by doctor id, for one clinic. */
type Availability = Record<string, DoctorCard['nextAvailable']>;
const availabilityKey = (clinicId: string) => `availability:${clinicId}:${istDate()}`;
const nextAvailable = (open: { date: string; slots: { time: string }[] }[] | undefined): DoctorCard['nextAvailable'] =>
  open?.length ? { date: open[0].date, time: open[0].slots[0].time, freeSlots: open[0].slots.length } : null;

const STAFF_WORD: Record<string, string> = { gym: 'Trainer', wellness: 'Therapist', nutrition: 'Dietitian', ca: 'Chartered accountant', advisor: 'Advisor', software: 'Consultant', business: 'Consultant' };

/**
 * Public healthcare directory: verified clinics, hospitals and labs on the platform, their
 * doctors and open slots. Reads only the listing fields below; never patient data.
 */
@Injectable()
export class DiscoveryService {
  constructor(
    private readonly db: PrismaService,
    private readonly appts: AppointmentsService,
    private readonly contacts: ContactsService,
    private readonly cache: CacheService,
  ) {}

  /** Clinics whose listing is on, verified, unchanged since verification, and not paused. */
  private async listed(where: Record<string, unknown> = {}): Promise<ListedClinic[]> {
    // Looking across clinics needs the system path; only public listing fields are selected.
    const rows = await this.db.system((tx) =>
      tx.clinic.findMany({
        where: { directoryListed: true, directoryVerifiedAt: { not: null }, suspendedAt: null, ...where },
        select: LISTED_SELECT,
        orderBy: { name: 'asc' },
        take: 500,
      }),
    );
    return rows.filter((c) => c.directoryVerifiedHash === listingHash(c));
  }

  async cities(): Promise<string[]> {
    const rows = await this.listed();
    return [...new Set(rows.map((c) => c.city?.trim()).filter((x): x is string => !!x))].sort();
  }

  /** Names and areas of verified listings, so the assistant can recognise them in a message. */
  async names(): Promise<{ names: string[]; areas: string[] }> {
    const rows = await this.listed();
    return { names: rows.map((c) => c.name), areas: [...new Set(rows.map((c) => c.area).filter((x): x is string => !!x))] };
  }

  async search(p: SearchParams): Promise<{ results: ProviderCard[]; doctors: (DoctorCard & { provider: Pick<ProviderCard, 'id' | 'name' | 'category' | 'city' | 'area' | 'address' | 'phone' | 'whatsapp' | 'directionsUrl' | 'distanceKm'> })[]; total: number; page: number; pageSize: number; note: string | null }> {
    const pageSize = Math.min(Math.max(p.pageSize ?? 12, 1), 50);
    const page = Math.max(p.page ?? 1, 1);
    let clinics = await this.listed(p.city ? { city: { equals: p.city.trim(), mode: 'insensitive' } } : {});

    if (p.area) clinics = clinics.filter((c) => norm(c.area).includes(norm(p.area)) || norm(c.address).includes(norm(p.area)));
    if (p.pincode) clinics = clinics.filter((c) => c.pincode === p.pincode);
    if (p.category === 'doctor') clinics = clinics.filter((c) => HEALTHCARE_KINDS.has(c.specialty));
    else if (p.category) clinics = clinics.filter((c) => categoryOf(c.specialty, c.facilityType) === p.category);

    const here = p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null;
    let pool = clinics.map((c) => ({
      c,
      distanceKm: here && c.latitude != null && c.longitude != null ? Math.round(haversineKm(here, { lat: c.latitude, lng: c.longitude }) * 10) / 10 : null,
    }));
    if (here && p.radiusKm) pool = pool.filter((x) => x.distanceKm != null && x.distanceKm <= p.radiusKm!);

    const q = norm(p.q);
    const out: ProviderCard[] = [];
    const cards = await this.cards(pool.map((x) => x.c));
    for (const { c, distanceKm } of pool) {
      const card = { ...cards.get(c.id)!, distanceKm };
      let doctors = card.doctors;
      if (p.specialty) {
        const clinicMatch = clinicKindMatches(p.specialty, c.specialty);
        doctors = doctors.filter((d) => doctorMatches(p.specialty!, d.specialty) || (clinicMatch && c.specialty !== 'multispeciality'));
        if (!doctors.length && !clinicMatch) continue;
      }
      if (q) {
        const orgHit = [c.name, card.kind, card.description, ...card.services].some((x) => norm(x).includes(q));
        const docHits = doctors.filter((d) => norm(d.name).includes(q) || norm(d.specialty).includes(q) || norm(d.qualification).includes(q));
        if (!orgHit && !docHits.length) continue;
        if (!orgHit || p.category === 'doctor') doctors = docHits.length ? docHits : doctors;
      }
      if (p.maxFeeRupees != null) {
        doctors = doctors.filter((d) => d.feeRupees <= p.maxFeeRupees!);
        if (!doctors.length) continue;
      }
      if (p.availableWithinDays != null) {
        const last = addDays(istDate(), p.availableWithinDays - 1);
        doctors = doctors.filter((d) => d.nextAvailable && d.nextAvailable.date <= last);
        if (!doctors.length) continue;
      }
      if (p.category === 'doctor' && !doctors.length) continue;
      out.push({ ...card, doctors, bookable: doctors.some((d) => d.nextAvailable) });
    }
    out.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name));

    const flat = p.category === 'doctor'
      ? out.flatMap((r) => r.doctors.map((d) => ({ ...d, provider: { id: r.id, name: r.name, category: r.category, city: r.city, area: r.area, address: r.address, phone: r.phone, whatsapp: r.whatsapp, directionsUrl: r.directionsUrl, distanceKm: r.distanceKm } })))
      : [];
    const total = p.category === 'doctor' ? flat.length : out.length;
    const from = (page - 1) * pageSize;
    const note = total ? (here && out.some((r) => r.distanceKm == null) ? 'Some providers have not shared map coordinates, so no distance is shown for them.' : null) : 'No verified match was found.';
    return {
      results: p.category === 'doctor' ? [] : out.slice(from, from + pageSize),
      doctors: flat.slice(from, from + pageSize),
      total, page, pageSize, note,
    };
  }

  /** Featured listings for the homepage: real verified records only, newest verifications first. */
  async featured() {
    const all = await this.listed();
    const by = (cat: string) => all.filter((c) => (cat === 'doctor' ? HEALTHCARE_KINDS.has(c.specialty) : categoryOf(c.specialty, c.facilityType) === cat))
      .sort((a, b) => b.directoryVerifiedAt!.getTime() - a.directoryVerifiedAt!.getTime()).slice(0, 6);
    const picked = { clinic: by('clinic'), hospital: by('hospital'), company: by('company'), finance: by('finance') };
    const cards = await this.cards(Object.values(picked).flat());
    const [clinics, hospitals, companies, finance] = Object.values(picked).map((list) => list.map((c) => cards.get(c.id)!));
    const doctors = [...clinics, ...hospitals].flatMap((r) => r.doctors.map((d) => ({ ...d, provider: { id: r.id, name: r.name, category: r.category, city: r.city, area: r.area, address: r.address, phone: r.phone, whatsapp: r.whatsapp, directionsUrl: r.directionsUrl, distanceKm: null } }))).slice(0, 6);
    const counts = { clinic: 0, hospital: 0, company: 0, finance: 0 } as Record<string, number>;
    for (const c of all) counts[categoryOf(c.specialty, c.facilityType)]++;
    return { doctors, clinics, hospitals, companies, finance, counts, cities: [...new Set(all.map((c) => c.city?.trim()).filter(Boolean))].sort() };
  }

  /** One doctor's public profile with their organisation and open slots. */
  async doctor(doctorId: string) {
    const row = await this.db.system((tx) => tx.doctor.findFirst({ where: { id: doctorId, active: true }, select: { clinicId: true } }));
    if (!row) throw new NotFoundException('No verified doctor with that id');
    const [c] = await this.listed({ id: row.clinicId });
    if (!c || !HEALTHCARE_KINDS.has(c.specialty)) throw new NotFoundException('No verified doctor with that id');
    const provider = await this.provider(c.id);
    const doctor = provider.doctors.find((d) => d.id === doctorId);
    if (!doctor) throw new NotFoundException('No verified doctor with that id');
    return { ...doctor, provider: { ...provider, slots: undefined }, slots: provider.slots[doctorId] ?? [], workingHours: provider.hours[doctorId] ?? [] };
  }

  /** One provider's public page, with open slots for the next 7 days. */
  async provider(clinicId: string) {
    const [c] = await this.listed({ id: clinicId });
    if (!c) throw new NotFoundException('No verified provider with that id');
    const card = (await this.cards([c])).get(c.id)!;
    const { hours, blocks, branches, open } = await this.db.tenant(c.id, async (tx) => {
      const rows = await tx.doctorSchedule.findMany({ where: { clinicId: c.id, doctorId: { in: card.doctors.map((d) => d.id) } }, orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }], select: { doctorId: true, weekday: true, startTime: true, endTime: true, branchId: true } });
      const out: Record<string, { weekday: number; start: string; end: string }[]> = {};
      for (const r of rows) (out[r.doctorId] ??= []).push({ weekday: r.weekday, start: r.startTime, end: r.endTime });
      // Branches someone works at, or that published their own contacts, by name and address.
      // A branch shows only its own contacts: the head office number is never copied onto it.
      const pub = await this.contacts.publicFor(tx, c.id);
      const used = [...new Set([...rows.flatMap((r) => (r.branchId ? [r.branchId] : [])), ...Object.keys(pub.branches)])];
      const found = used.length ? await tx.branch.findMany({ where: { clinicId: c.id, id: { in: used } }, select: { id: true, name: true, address: true }, orderBy: { name: 'asc' } }) : [];
      const branches = found.map((b) => ({ ...b, contacts: pub.branches[b.id] ?? [] }));
      // The times offered here are always read afresh, never from the cache.
      const people = await tx.doctor.findMany({ where: { clinicId: c.id, active: true }, select: { id: true, clinicId: true, slotMinutes: true } });
      return { hours: out, blocks: rows, branches, open: await this.appts.freeSlots(tx, people, nextDates(CARD_DAYS)) };
    });
    const branchOf = (doctorId: string, date: string, time: string) => {
      const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
      return blocks.find((b) => b.doctorId === doctorId && b.weekday === wd && b.startTime <= time && time < b.endTime)?.branchId ?? null;
    };
    const days = Object.fromEntries(card.doctors.map((d) => [d.id, (open.get(d.id) ?? []).map(({ date, slots }) => ({
      date, slots: slots.map(({ startsAt, time }) => ({ startsAt, time, branchId: branchOf(d.id, date, time) })),
    }))]));
    const doctors = card.doctors.map((d) => ({ ...d, nextAvailable: nextAvailable(open.get(d.id)) }));
    return { ...card, doctors, bookable: doctors.some((d) => d.nextAvailable), slots: days, hours, branches };
  }

  /**
   * Public cards of these listed clinics, by id, with a fixed number of queries however many
   * there are. Reading across clinics needs the system path; `listed` holds only verified, public
   * clinics, and only their public fields are read. Names, fees and contacts always come from the
   * database, so a hidden or suspended detail disappears at once; only each doctor's next free
   * time may be up to AVAILABILITY_SECONDS old.
   */
  private async cards(listed: ListedClinic[]): Promise<Map<string, ProviderCard>> {
    if (!listed.length) return new Map();
    const ids = listed.map((c) => c.id);
    const cached = await this.cache.getMany<Availability>(ids.map(availabilityKey));
    const fresh: [string, Availability][] = [];
    const { contacts, doctors } = await this.db.system(async (tx) => {
      const contacts = await this.contacts.publicForMany(tx, ids);
      const doctors = byClinic(await tx.doctor.findMany({
        where: { clinicId: { in: ids }, active: true },
        select: { id: true, clinicId: true, slotMinutes: true, name: true, qualification: true, specialty: true, registrationCouncil: true, registrationNumber: true, feePaise: true },
        orderBy: { name: 'asc' },
      }));
      const missing = ids.filter((_, i) => !cached[i]);
      const open = await this.appts.freeSlots(tx, missing.flatMap((id) => doctors.get(id) ?? []), nextDates(CARD_DAYS));
      for (const id of missing) fresh.push([id, Object.fromEntries((doctors.get(id) ?? []).map((d) => [d.id, nextAvailable(open.get(d.id))]))]);
      return { contacts, doctors };
    });
    await this.cache.setMany(fresh.map(([id, a]) => [availabilityKey(id), a]), AVAILABILITY_SECONDS);
    const next: Availability = Object.assign({}, ...cached, ...fresh.map(([, a]) => a));
    return new Map(listed.map((c) => {
      const medical = HEALTHCARE_KINDS.has(c.specialty);
      const own = contacts.get(c.id)!;
      return [c.id, this.card(c, own, (doctors.get(c.id) ?? []).map((d) => ({
        id: d.id,
        role: medical ? 'Doctor' : STAFF_WORD[c.specialty] ?? 'Consultant',
        name: d.name,
        qualification: d.qualification,
        specialty: d.specialty,
        registration: medical && d.registrationNumber ? { council: d.registrationCouncil, number: d.registrationNumber, status: 'provided_by_clinic' as const } : null,
        feeRupees: Math.round(d.feePaise / 100),
        nextAvailable: next[d.id] ?? null,
        contact: own.doctors[d.id] ?? null,
      })))];
    }));
  }

  private card(c: ListedClinic, contacts: PublicContacts, doctors: DoctorCard[]): ProviderCard {
    const ft = (FACILITY_LABEL[c.facilityType as FacilityType] ? c.facilityType : 'clinic') as FacilityType;
    return {
      id: c.id,
      name: c.name,
      category: categoryOf(c.specialty, c.facilityType),
      description: c.description,
      services: c.services ?? [],
      email: c.publicEmail ?? contacts.organization.find((x) => x.email)?.email ?? null,
      whatsapp: contacts.primary.whatsapp ? contacts.primary.whatsapp.replace(/\D/g, '') : null,
      contacts: contacts.organization,
      facilityType: ft,
      facilityLabel: FACILITY_LABEL[ft],
      kind: specialtyLabel(c.specialty),
      address: c.address,
      area: c.area,
      city: c.city,
      pincode: c.pincode,
      phone: contacts.primary.phone,
      openingHours: c.openingHours,
      website: safeHttpUrl(c.website),
      location: c.latitude != null && c.longitude != null ? { lat: c.latitude, lng: c.longitude } : null,
      distanceKm: null,
      mapUrl: safeHttpUrl(c.mapUrl),
      directionsUrl: directionsUrl(c),
      verifiedAt: c.directoryVerifiedAt!.toISOString(),
      specialties: [...new Set(doctors.map((d) => d.specialty))],
      doctors,
      bookable: doctors.some((d) => d.nextAvailable),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Clinic owner: the listing
  // -------------------------------------------------------------------------------------------

  async listing(clinicId: string) {
    return this.db.tenant(clinicId, async (tx) => {
      const c = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId } });
      return this.listingView(c);
    });
  }

  async updateListing(clinicId: string, input: {
    listed?: boolean; facilityType?: FacilityType; area?: string | null; pincode?: string | null;
    latitude?: number | null; longitude?: number | null; openingHours?: string | null; website?: string | null;
    description?: string | null; services?: string[]; publicEmail?: string | null;
  }) {
    if ((input.latitude == null) !== (input.longitude == null) && (input.latitude !== undefined || input.longitude !== undefined)) {
      throw new BadRequestException('Give both latitude and longitude, or neither');
    }
    return this.db.tenant(clinicId, async (tx) => {
      const c = await tx.clinic.update({
        where: { id: clinicId },
        data: {
          directoryListed: input.listed,
          facilityType: input.facilityType,
          area: input.area,
          pincode: input.pincode,
          latitude: input.latitude,
          longitude: input.longitude,
          openingHours: input.openingHours,
          website: input.website,
          description: input.description,
          services: input.services,
          publicEmail: input.publicEmail,
        },
      });
      return this.listingView(c);
    });
  }

  private listingView(c: Clinic) {
    const verified = !!c.directoryVerifiedAt && c.directoryVerifiedHash === listingHash(c);
    return {
      listed: c.directoryListed,
      facilityType: c.facilityType,
      area: c.area, pincode: c.pincode, latitude: c.latitude, longitude: c.longitude,
      openingHours: c.openingHours, website: c.website, description: c.description, services: c.services, publicEmail: c.publicEmail,
      category: categoryOf(c.specialty, c.facilityType),
      status: !c.directoryListed ? 'off' : verified ? 'verified' : c.directoryVerifiedAt ? 'changed_since_verification' : 'awaiting_verification',
      verifiedAt: verified ? c.directoryVerifiedAt : null,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Platform admin: verification
  // -------------------------------------------------------------------------------------------

  async pending() {
    const rows = await this.db.system((tx) =>
      tx.clinic.findMany({
        where: { directoryListed: true },
        select: { ...LISTED_SELECT, suspendedAt: true, createdAt: true, doctors: { where: { active: true }, select: { name: true, qualification: true, specialty: true, registrationCouncil: true, registrationNumber: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return rows
      .map(({ directoryVerifiedHash, ...c }) => ({ ...c, verified: !!c.directoryVerifiedAt && directoryVerifiedHash === listingHash(c) }));
  }

  async verify(clinicId: string, adminUserId: string, note: string) {
    return this.db.system(async (tx) => {
      const c = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!c) throw new NotFoundException('Clinic not found');
      if (!c.directoryListed) throw new ConflictException('The clinic has not asked to be listed');
      if (!c.address || !c.city || !c.phone) throw new ConflictException('Address, city and phone are needed before verification');
      const at = new Date();
      await tx.clinic.update({ where: { id: clinicId }, data: { directoryVerifiedAt: at, directoryVerifiedBy: adminUserId, directoryVerifiedHash: listingHash(c) } });
      await this.platformLog(tx, adminUserId, clinicId, 'directory_verify', note);
      await tx.auditLog.create({ data: { clinicId, userId: adminUserId, action: 'directory_verify', entity: 'clinic', entityId: clinicId, meta: { note } } });
      return { verifiedAt: at };
    });
  }

  async unverify(clinicId: string, adminUserId: string, note: string) {
    return this.db.system(async (tx) => {
      const c = await tx.clinic.findUnique({ where: { id: clinicId } });
      if (!c) throw new NotFoundException('Clinic not found');
      await tx.clinic.update({ where: { id: clinicId }, data: { directoryVerifiedAt: null, directoryVerifiedBy: null, directoryVerifiedHash: null } });
      await this.platformLog(tx, adminUserId, clinicId, 'directory_unverify', note);
      await tx.auditLog.create({ data: { clinicId, userId: adminUserId, action: 'directory_unverify', entity: 'clinic', entityId: clinicId, meta: { note } } });
      return { ok: true };
    });
  }

  private async platformLog(tx: Tx, adminUserId: string, clinicId: string, action: string, note: string) {
    await tx.platformAuditLog.create({ data: { userId: adminUserId, clinicId, action, meta: { note } } });
  }

  // -------------------------------------------------------------------------------------------
  // Patients: booking from the directory
  // -------------------------------------------------------------------------------------------

  /**
   * Books for the signed-in person. No approval by the provider is needed to become its patient or
   * customer: a first booking makes the record. An account without a mobile number gives one to be
   * reached on. Only a number proved with an SMS code opens records already on it; anyone else
   * books on the records they made themselves, and learns nothing about who else has that number.
   */
  async book(userId: string, ip: string | undefined, input: { clinicId: string; doctorId: string; startsAt: string; branchId?: string; patientId?: string; name?: string; ageYears?: number; mobile?: string }) {
    const [c] = await this.listed({ id: input.clinicId });
    if (!c) throw new NotFoundException('No verified provider with that id');
    const user = await this.db.system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mobile: true, mobileVerifiedAt: true } }));
    const mobile = user.mobile ?? input.mobile;
    if (!mobile) throw new BadRequestException({ message: 'Enter a mobile number the provider can reach you on.', code: 'MOBILE_NEEDED' });
    const proven = !!user.mobile && !!user.mobileVerifiedAt;
    // A record this person made by booking stays theirs to book on, even after they unlinked it.
    const reach = async (tx: Tx) => {
      const own = proven ? null : await tx.patientLink.findMany({
        where: { userId, OR: [{ revokedAt: null }, { method: 'booking' }] }, select: { id: true, patientId: true, mobile: true, revokedAt: true },
      });
      // With a proven number: everyone on it, except people whose booking only gave it as a contact.
      // Those they linked themselves, with the date of birth, stay bookable.
      // The exact records, not "all but these": one added later must not slip into the lookups below.
      let ids = (own ?? []).filter((l) => !user.mobile || l.mobile === mobile).map((l) => l.patientId);
      if (proven) {
        const all = await tx.patient.findMany({ where: { mobile, erasedAt: null }, select: { id: true, mobile: true } });
        const others = await contactOnly(tx, all);
        const linked = await tx.patientLink.findMany({ where: { userId, mobile, revokedAt: null, patientId: { in: [...others] } }, select: { patientId: true } });
        ids = all.map((p) => p.id).filter((id) => !others.has(id) || linked.some((l) => l.patientId === id));
      }
      return { own, reachable: { mobile, erasedAt: null, id: { in: ids } } };
    };
    const startsAt = new Date(input.startsAt);
    if (Number.isNaN(startsAt.getTime())) throw new BadRequestException('Bad time');

    const booked = await this.db.tenant(c.id, async (tx) => {
      // The doctor must work for this provider, and the branch (when chosen) must be where they work at that time.
      const doctor = await tx.doctor.findFirst({ where: { id: input.doctorId, clinicId: c.id, active: true }, select: { id: true } });
      if (!doctor) throw new NotFoundException('That doctor does not work here');
      if (input.branchId) {
        const at = await this.appts.branchAt(tx, c.id, input.doctorId, startsAt);
        if (!at || at.id !== input.branchId) throw new BadRequestException({ message: 'That time is not at the chosen branch', code: 'WRONG_BRANCH' });
      }
      // One booking at a time for this account, and for this number here: each sees what the one before saved.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`book:${userId}`}))`;
      await lockNumber(tx, c.id, mobile);
      const { own, reachable } = await this.db.acrossClinics(tx, reach);
      const mine = await tx.patient.findMany({ where: { clinicId: c.id, ...reachable }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } });
      // The same person cannot hold two appointments at the same time, at any provider, nor by giving another contact number.
      // Chosen from the list, or the only one here: their saved name says who it is.
      const chosen = input.patientId ? mine.filter((p) => p.id === input.patientId) : input.name ? [] : mine;
      const who = chosen.length === 1 ? chosen[0].name : input.patientId ? undefined : input.name;
      // An account with a number reaches only its records still on that number, here too: a record the
      // clinic moved to another one must not tell when that patient has an appointment.
      const samePerson = own && who && !user.mobile ? { id: { in: own.map((l) => l.patientId) }, erasedAt: null } : reachable;
      const clash = await this.db.acrossClinics(tx, (all) => all.appointment.count({
        where: {
          patient: { ...samePerson, ...(who ? { name: { equals: who.trim(), mode: 'insensitive' as const } } : {}) },
          status: { in: [AppointmentStatus.BOOKED, AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_CONSULTATION] },
          startsAt: { lt: new Date(startsAt.getTime() + 60_000 * 15) },
          endsAt: { gt: startsAt },
          ...(input.patientId && !who ? { patientId: input.patientId } : {}),
        },
      }));
      if (clash) throw new ConflictException({ message: 'You already have an appointment at this time. Pick another time.', code: 'PATIENT_CLASH' });
      let patientId = input.patientId;
      if (patientId) {
        // Possession of an id is not enough: it must be a patient registered on the caller's own number.
        if (!mine.some((p) => p.id === patientId)) throw new ForbiddenException('You can only book for patients on your own mobile number');
      } else if (mine.length === 1 && !input.name) {
        patientId = mine[0].id;
      } else if (input.name) {
        const same = mine.find((p) => norm(p.name) === norm(input.name));
        // Whoever holds this number may have replied STOP here before: a new record on it stays silent too.
        const stopped = !same && (await wantsSilence(tx, c.id, mobile));
        patientId = same?.id ?? (await tx.patient.create({ data: { clinicId: c.id, name: input.name.trim(), mobile, ageYears: input.ageYears, remindersOptOut: stopped } })).id;
        if (!same) {
          await tx.auditLog.create({ data: { clinicId: c.id, userId, action: 'create', entity: 'patient', entityId: patientId, ip, meta: { via: 'directory' } } });
          // A record this person just created is theirs: it shows on their dashboard straight away. Older records on the number still need linking.
          const consent = await tx.consent.create({ data: { clinicId: c.id, patientId, purpose: 'portal_access', scope: `Created by the patient when booking online ${proven ? 'with their verified mobile' : 'after signing in by email'}` } });
          await tx.patientLink.create({ data: { clinicId: c.id, userId, patientId, mobile, method: proven ? 'otp' : 'booking', consentId: consent.id } });
        }
      } else if (mine.length > 1) {
        throw new ConflictException({ message: 'Choose who the appointment is for', patients: mine });
      } else {
        throw new BadRequestException('Give the patient name');
      }
      const hidden = own?.find((l) => l.patientId === patientId && l.revokedAt);
      if (hidden) {
        // Booking again on their own unlinked record shows it again, or they could not see the new appointment.
        const consent = await tx.consent.create({ data: { clinicId: c.id, patientId: hidden.patientId, purpose: 'portal_access', scope: 'Shown again by the patient when booking online' } });
        await tx.patientLink.update({ where: { id: hidden.id }, data: { revokedAt: null, consentId: consent.id } });
        await tx.auditLog.create({ data: { clinicId: c.id, userId, action: 'link', entity: 'patient', entityId: hidden.patientId, ip, meta: { via: 'directory', method: 'booking' } } });
      }
      const appt = await this.appts.book(tx, c.id, { patientId: patientId!, doctorId: input.doctorId, startsAt, source: AppointmentSource.PORTAL });
      await tx.auditLog.create({ data: { clinicId: c.id, userId, action: 'create', entity: 'appointment', entityId: appt.id, ip, meta: { via: 'directory' } } });
      return {
        appointmentId: appt.id, token: appt.token, startsAt: appt.startsAt, patientId: appt.patientId, patientName: appt.patient.name,
        /** The number the provider has for this booking: an account's own number wins over a typed one. */
        mobile,
        doctorName: appt.doctor.name, clinicName: c.name, address: c.address, directionsUrl: directionsUrl(c),
      };
    });
    await this.cache.forget(availabilityKey(c.id)); // the next search no longer offers this time
    return booked;
  }

  /** Specialties a visitor can pick, with their labels. */
  specialties() {
    return Object.entries(SEARCH_SPECIALTIES).map(([key, s]) => ({ key, label: s.label }));
  }
}
