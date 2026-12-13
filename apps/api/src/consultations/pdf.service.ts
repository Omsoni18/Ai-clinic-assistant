import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { MatchedMedicine } from '../drugs/drugs.service';
import { istDate, istTime } from '../common/time';

export interface RxPdfInput {
  clinic: { name: string; address?: string | null; city?: string | null; phone?: string | null };
  doctor: { name: string; qualification: string; registrationNumber: string; registrationCouncil: string; specialty: string };
  patient: { name: string; ageYears?: number | null; gender?: string | null; mobile: string };
  date: string;
  complaints?: string | null;
  findings?: string | null;
  diagnosis?: string | null;
  vitals?: Record<string, unknown> | null;
  medicines: MatchedMedicine[];
  advice?: string | null;
  tests: string[];
  followUpDate?: string | null;
  signedAt: Date;
  verifyUrl: string;
}

const TIMING: Record<string, string> = {
  before_food: 'Before food',
  after_food: 'After food',
  with_food: 'With food',
  empty_stomach: 'Empty stomach',
  bedtime: 'At bedtime',
  any: '',
};

/**
 * Prescription PDF. Carries the fields the National Medical Commission expects: doctor's name,
 * qualification and registration number, generic name next to brand, legible print.
 * Hindi and Gujarati text needs embedded Noto fonts; that comes with the language work in milestone 2.
 */
@Injectable()
export class PdfService {
  async prescription(i: RxPdfInput): Promise<Buffer> {
    const qr = await QRCode.toBuffer(i.verifyUrl, { margin: 0, width: 160 });
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Prescription - ${i.patient.name}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

    const width = doc.page.width - 80;

    // Header: doctor left, clinic right
    doc.font('Helvetica-Bold').fontSize(16).text(`Dr. ${i.doctor.name.replace(/^dr\.?\s*/i, '')}`, 40, 40);
    doc.font('Helvetica').fontSize(10)
      .text(i.doctor.qualification)
      .text(i.doctor.specialty)
      .text(`Reg. No. ${i.doctor.registrationNumber} (${i.doctor.registrationCouncil})`);
    doc.font('Helvetica-Bold').fontSize(12).text(i.clinic.name, 300, 40, { width: width - 260, align: 'right' });
    doc.font('Helvetica').fontSize(9)
      .text([i.clinic.address, i.clinic.city].filter(Boolean).join(', '), { width: width - 260, align: 'right' })
      .text(i.clinic.phone ? `Ph: ${i.clinic.phone}` : '', { width: width - 260, align: 'right' });

    doc.moveTo(40, 110).lineTo(40 + width, 110).stroke();

    // Patient line
    const who = [i.patient.name, i.patient.ageYears != null ? `${i.patient.ageYears} y` : null, i.patient.gender]
      .filter(Boolean).join(' / ');
    doc.font('Helvetica-Bold').fontSize(10).text(`Patient: `, 40, 120, { continued: true })
      .font('Helvetica').text(who, { continued: true })
      .text(`     Date: ${i.date}`, { align: 'right' });

    doc.moveDown(0.8);
    const section = (title: string, body?: string | null) => {
      if (!body) return;
      doc.font('Helvetica-Bold').fontSize(10).text(title, 40);
      doc.font('Helvetica').fontSize(10).text(body, { width });
      doc.moveDown(0.4);
    };
    if (i.vitals && Object.keys(i.vitals).length) section('Vitals', formatVitals(i.vitals));
    section('Complaints', i.complaints);
    section('Findings', i.findings);
    section('Diagnosis', i.diagnosis);

    if (i.medicines.length) {
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(18).text('Rx', 40);
      i.medicines.forEach((m, n) => {
        const title = [m.form ? cap(m.form) : null, m.name, m.strength].filter(Boolean).join(' ');
        doc.font('Helvetica-Bold').fontSize(10).text(`${n + 1}. ${title}`, 40, undefined, { width });
        if (m.generic && m.generic.toLowerCase() !== m.name.toLowerCase()) {
          doc.font('Helvetica-Oblique').fontSize(9).text(`   (${m.generic})`);
        }
        const how = [m.dose, m.frequency, m.timing ? TIMING[m.timing] : null, m.duration ? `for ${m.duration}` : null]
          .filter(Boolean).join('  |  ');
        doc.font('Helvetica').fontSize(10).text(`   ${how}`);
        if (m.instructions) doc.fontSize(9).text(`   ${m.instructions}`);
        doc.moveDown(0.3);
      });
    }
    section('Advice', i.advice);
    section('Tests', i.tests.length ? i.tests.map((t) => `• ${t}`).join('\n') : null);
    section('Follow-up', i.followUpDate ? `On ${i.followUpDate}` : null);

    // Footer: signature line + QR
    const footY = doc.page.height - 150;
    doc.image(qr, 40, footY, { width: 80 });
    doc.font('Helvetica').fontSize(8).text('Scan to verify this prescription', 130, footY + 30, { width: 150 });
    doc.font('Helvetica-Bold').fontSize(10)
      .text(`Dr. ${i.doctor.name.replace(/^dr\.?\s*/i, '')}`, 300, footY + 20, { width: width - 260, align: 'right' });
    doc.font('Helvetica').fontSize(8)
      .text(`Digitally signed ${istDate(i.signedAt)} ${istTime(i.signedAt)} IST`, { width: width - 260, align: 'right' })
      .text(`Reg. No. ${i.doctor.registrationNumber}`, { width: width - 260, align: 'right' });
    doc.fontSize(7).fillColor('#666')
      .text('Prepared from the doctor’s dictation and reviewed and signed by the doctor.', 40, doc.page.height - 50, { width, align: 'center' });

    doc.end();
    return done;
  }
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatVitals(v: Record<string, unknown>): string {
  const parts: string[] = [];
  if (v.bpSystolic && v.bpDiastolic) parts.push(`BP ${v.bpSystolic}/${v.bpDiastolic} mmHg`);
  if (v.pulse) parts.push(`Pulse ${v.pulse}/min`);
  if (v.tempC) parts.push(`Temp ${v.tempC} °C`);
  if (v.spo2) parts.push(`SpO2 ${v.spo2}%`);
  if (v.weightKg) parts.push(`Wt ${v.weightKg} kg`);
  if (v.heightCm) parts.push(`Ht ${v.heightCm} cm`);
  if (v.sugarMgDl) parts.push(`Sugar ${v.sugarMgDl} mg/dL`);
  return parts.join(', ');
}
