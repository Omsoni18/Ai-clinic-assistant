import { createHash, randomUUID } from 'crypto';
import { BadRequestException, Injectable, Logger, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { PrismaService, type Tx } from '../db/prisma.service';
import { clinicalAccess, requireFullClinical } from '../access/clinical-access';
import { previewKey, toWebp, type PreviewSize } from './preview';
import { StorageService } from '../storage/storage.service';
import { FileKind } from '../../generated/prisma/enums';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Longest a file's row stays locked while its preview is saved. Transactions end after five seconds. */
const LOCK_MS = 3000;

export const uploadInput = z.object({
  kind: z.enum(FileKind),
  title: z.string().trim().min(1).max(120),
  visitId: z.uuid().optional(),
});

/** What the bytes really are. The browser's declared type is not trusted. */
export function sniff(buf: Buffer): 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** X-rays, reports, photos and signed forms on a patient's record. Every read and change is audited. */
@Injectable()
export class FilesService {
  private readonly log = new Logger(FilesService.name);

  constructor(private readonly db: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService) {}

  async upload(auth: AuthContext, patientId: string, input: z.infer<typeof uploadInput>, data: Buffer | undefined) {
    if (!data?.length) throw new BadRequestException('Choose a file to upload');
    if (data.length > MAX_FILE_BYTES) throw new PayloadTooLargeException('Files can be up to 10 MB');
    const mimeType = sniff(data);
    if (!mimeType) throw new BadRequestException('Only PDF, JPG, PNG and WebP files can be uploaded');

    const id = randomUUID();
    const storageKey = `files/${auth.clinicId}/${patientId}/${id}.${EXT[mimeType]}`;
    // Check the patient (and visit) before writing anything to disk.
    await this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: patientId, clinicId: auth.clinicId }, select: { id: true } });
      if (!p) throw new NotFoundException('Patient not found');
      await this.mustAccess(tx, auth, patientId);
      if (input.visitId) {
        const v = await tx.visit.findFirst({ where: { id: input.visitId, clinicId: auth.clinicId, patientId } });
        if (!v) throw new BadRequestException('That visit is not this patient’s');
      }
    });
    await this.storage.put(storageKey, data);
    return this.db.tenant(auth.clinicId, async (tx) => {
      const f = await tx.patientFile.create({
        data: {
          id,
          clinicId: auth.clinicId,
          patientId,
          visitId: input.visitId ?? null,
          kind: input.kind,
          title: input.title,
          mimeType,
          sizeBytes: data.length,
          sha256: createHash('sha256').update(data).digest('hex'),
          storageKey,
          uploadedById: auth.userId,
        },
      });
      await this.audit.log(tx, auth, 'create', 'patient_file', f.id, { patientId, kind: f.kind, sizeBytes: f.sizeBytes });
      return this.shape(f);
    });
  }

  list(auth: AuthContext, patientId: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const p = await tx.patient.findFirst({ where: { id: patientId, clinicId: auth.clinicId }, select: { id: true } });
      if (!p) throw new NotFoundException('Patient not found');
      await this.mustAccess(tx, auth, patientId);
      const files = await tx.patientFile.findMany({
        where: { clinicId: auth.clinicId, patientId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      await this.audit.log(tx, auth, 'read', 'patient_files', patientId, { count: files.length });
      const users = await tx.user.findMany({ where: { id: { in: [...new Set(files.map((f) => f.uploadedById))] } }, select: { id: true, name: true } });
      return files.map((f) => ({ ...this.shape(f), uploadedBy: users.find((u) => u.id === f.uploadedById)?.name ?? null }));
    });
  }

  async open(auth: AuthContext, id: string) {
    const f = await this.db.tenant(auth.clinicId, async (tx) => {
      const f = await tx.patientFile.findFirst({ where: { id, clinicId: auth.clinicId, deletedAt: null } });
      if (!f) throw new NotFoundException('File not found');
      await this.mustAccess(tx, auth, f.patientId);
      await this.audit.log(tx, auth, 'read', 'patient_file', f.id, { patientId: f.patientId });
      return f;
    });
    const data = await this.storage.get(f.storageKey);
    return { data, mimeType: f.mimeType, filename: `${f.title.replace(/[^\w\- ]+/g, '').trim() || 'file'}.${EXT[f.mimeType] ?? 'bin'}` };
  }

  /**
   * A small WebP copy of an image, for the list and the on-screen preview. The uploaded file is
   * never changed: the copy is made the first time it is needed and stored encrypted beside it.
   * Falls back to the original when the image cannot be read. Checked and audited like any other view.
   */
  async preview(auth: AuthContext, id: string, size: PreviewSize) {
    const f = await this.db.tenant(auth.clinicId, async (tx) => {
      const f = await tx.patientFile.findFirst({ where: { id, clinicId: auth.clinicId, deletedAt: null } });
      if (!f) throw new NotFoundException('File not found');
      await this.mustAccess(tx, auth, f.patientId);
      if (!f.mimeType.startsWith('image/')) throw new BadRequestException('Only images have a preview');
      await this.audit.log(tx, auth, 'read', 'patient_file', f.id, { patientId: f.patientId, view: size });
      return f;
    });
    const key = previewKey(f.storageKey, size);
    const kept = await this.storage.get(key).catch(() => null);
    if (kept) return { data: kept, mimeType: 'image/webp' };

    const original = await this.storage.get(f.storageKey);
    const data = await toWebp(original, size).catch(() => null);
    if (!data) return { data: original, mimeType: f.mimeType };
    await this.keepPreview(auth.clinicId, id, key, data);
    return { data, mimeType: 'image/webp' };
  }

  /**
   * Saves a preview for next time. The picture is already made, so a full disk or a bucket that
   * is down never stops anyone seeing it. The row stays locked while saving: erasing the patient
   * waits for that, then deletes the copy too, so none can appear after its original is gone.
   */
  private async keepPreview(clinicId: string, id: string, key: string, data: Buffer) {
    let saving: Promise<unknown> | undefined;
    let saved = false;
    try {
      await this.db.tenant(clinicId, async (tx) => {
        const live = await tx.$queryRaw<unknown[]>`SELECT 1 FROM patient_files WHERE id = ${id}::uuid AND deleted_at IS NULL FOR SHARE`;
        if (!live.length) return;
        saving = this.storage.put(key, data);
        saving.catch(() => undefined); // reported below
        let timer: NodeJS.Timeout | undefined;
        saved = await Promise.race([saving.then(() => true), new Promise<boolean>((done) => { timer = setTimeout(() => done(false), LOCK_MS); })])
          .finally(() => clearTimeout(timer));
      });
    } catch (e) {
      this.log.warn(`Preview not kept, it will be made again: ${(e as Error).message}`);
    }
    if (!saving || saved) return;
    // Slow storage: the lock is gone, so look again once the write ends, without making anyone wait.
    void saving.then(async () => {
      const live = await this.db.tenant(clinicId, (tx) => tx.patientFile.count({ where: { id, deletedAt: null } }));
      if (!live) await this.storage.delete(key);
    }).catch((e) => this.log.warn(`Preview ${key} not kept: ${(e as Error).message}`));
  }

  remove(auth: AuthContext, id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const f = await tx.patientFile.findFirst({ where: { id, clinicId: auth.clinicId, deletedAt: null } });
      if (!f) throw new NotFoundException('File not found');
      await requireFullClinical(tx, auth, f.patientId);
      await tx.patientFile.update({ where: { id }, data: { deletedAt: new Date(), deletedById: auth.userId } });
      await this.audit.log(tx, auth, 'delete', 'patient_file', id, { patientId: f.patientId, title: f.title });
      return { removed: true };
    });
  }

  /** Nurses (preparing the patient) or a doctor who treats this patient; never a non-doctor owner. */
  private async mustAccess(tx: Tx, auth: AuthContext, patientId: string) {
    if ((await clinicalAccess(tx, auth, patientId)).level === 'contact') {
      await requireFullClinical(tx, auth, patientId); // throws with the reason
    }
  }

  private shape(f: { id: string; patientId: string; visitId: string | null; kind: FileKind; title: string; mimeType: string; sizeBytes: number; createdAt: Date }) {
    const { id, patientId, visitId, kind, title, mimeType, sizeBytes, createdAt } = f;
    return { id, patientId, visitId, kind, title, mimeType, sizeBytes, createdAt };
  }
}
