import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { PrismaService } from '../db/prisma.service';
import { BillingService } from '../billing/billing.service';
import { PackageStatus } from '../../generated/prisma/enums';

/**
 * Treatment packages: a fixed price for several sittings (root canal, braces adjustments,
 * physiotherapy courses). Selling one issues a single bill; each sitting is then ticked off.
 */
@Injectable()
export class PackagesService {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService, private readonly billing: BillingService) {}

  catalogue(clinicId: string, all = false) {
    return this.db.tenant(clinicId, (tx) =>
      tx.treatmentPackage.findMany({ where: { clinicId, ...(all ? {} : { active: true }) }, orderBy: [{ active: 'desc' }, { name: 'asc' }] }),
    );
  }

  async createPackage(auth: AuthContext, input: { name: string; sittings: number; pricePaise: number; gstRate: number }) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      if (input.gstRate > 0) {
        const c = await tx.clinic.findUniqueOrThrow({ where: { id: auth.clinicId }, select: { gstin: true } });
        if (!c.gstin) throw new BadRequestException('Add the clinic GSTIN in Settings before charging GST.');
      }
      const p = await tx.treatmentPackage.create({ data: { ...input, clinicId: auth.clinicId } });
      await this.audit.log(tx, auth, 'create', 'treatment_package', p.id, input);
      return p;
    });
  }

  async updatePackage(auth: AuthContext, id: string, input: Partial<{ name: string; sittings: number; pricePaise: number; gstRate: number; active: boolean }>) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.treatmentPackage.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!p) throw new NotFoundException('Package not found');
      const updated = await tx.treatmentPackage.update({ where: { id }, data: input });
      await this.audit.log(tx, auth, 'update', 'treatment_package', id, input);
      return updated;
    });
  }

  forPatient(clinicId: string, patientId: string) {
    return this.db.tenant(clinicId, (tx) =>
      tx.patientPackage.findMany({
        where: { clinicId, patientId },
        orderBy: { createdAt: 'desc' },
        include: {
          invoice: { select: { id: true, number: true, totalPaise: true, receivedPaise: true, status: true } },
          sittingsDone: { orderBy: { at: 'asc' }, select: { id: true, at: true, note: true, appointmentId: true } },
        },
      }),
    );
  }

  /** Sells a package to a patient: one bill for the full price, in the same transaction. */
  async enrol(auth: AuthContext, patientId: string, packageId: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const pkg = await tx.treatmentPackage.findFirst({ where: { id: packageId, clinicId: auth.clinicId, active: true } });
      if (!pkg) throw new NotFoundException('Package not found');
      const inv = await this.billing.createInTx(tx, auth, {
        patientId,
        items: [{ description: `${pkg.name} (package, ${pkg.sittings} sittings)`, qty: 1, unitPaise: pkg.pricePaise, gstRate: pkg.gstRate }],
        notes: `Treatment package: ${pkg.name}`,
      });
      const pp = await tx.patientPackage.create({
        data: {
          clinicId: auth.clinicId, patientId, packageId: pkg.id, name: pkg.name, sittingsTotal: pkg.sittings,
          invoiceId: inv.id, createdById: auth.userId,
        },
      });
      await this.audit.log(tx, auth, 'enrol', 'patient_package', pp.id, { patientId, packageId, invoiceId: inv.id });
      return { ...pp, invoice: { id: inv.id, number: inv.number, totalPaise: inv.totalPaise } };
    });
  }

  async recordSitting(auth: AuthContext, id: string, input: { appointmentId?: string; note?: string }) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const pp = await tx.patientPackage.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!pp) throw new NotFoundException('Package not found');
      if (pp.status !== PackageStatus.ACTIVE) throw new BadRequestException('This package is not active.');
      if (input.appointmentId) {
        const appt = await tx.appointment.findFirst({ where: { id: input.appointmentId, clinicId: auth.clinicId, patientId: pp.patientId } });
        if (!appt) throw new BadRequestException('That appointment is not for this patient');
        if (await tx.packageSitting.findFirst({ where: { patientPackageId: id, appointmentId: input.appointmentId } })) {
          throw new BadRequestException('This visit is already counted for the package.');
        }
      }
      // Counted with a guarded update so two clicks cannot use more sittings than were sold.
      const bumped = await tx.patientPackage.updateMany({
        where: { id, status: PackageStatus.ACTIVE, sittingsUsed: { lt: pp.sittingsTotal } },
        data: { sittingsUsed: { increment: 1 } },
      });
      if (bumped.count !== 1) throw new BadRequestException('All sittings in this package are used.');
      await tx.packageSitting.create({ data: { clinicId: auth.clinicId, patientPackageId: id, appointmentId: input.appointmentId, note: input.note, recordedById: auth.userId } });
      const after = await tx.patientPackage.findUniqueOrThrow({ where: { id } });
      const done = after.sittingsUsed >= after.sittingsTotal;
      const result = done ? await tx.patientPackage.update({ where: { id }, data: { status: PackageStatus.COMPLETED } }) : after;
      await this.audit.log(tx, auth, 'sitting', 'patient_package', id, { sitting: after.sittingsUsed, of: after.sittingsTotal, appointmentId: input.appointmentId });
      return result;
    });
  }

  async cancel(auth: AuthContext, id: string, reason: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const pp = await tx.patientPackage.findFirst({ where: { id, clinicId: auth.clinicId } });
      if (!pp) throw new NotFoundException('Package not found');
      if (pp.status !== PackageStatus.ACTIVE) throw new BadRequestException('Only an active package can be cancelled.');
      const r = await tx.patientPackage.update({ where: { id }, data: { status: PackageStatus.CANCELLED, cancelledReason: reason } });
      await this.audit.log(tx, auth, 'cancel', 'patient_package', id, { reason, sittingsUsed: pp.sittingsUsed });
      return r;
    });
  }
}
