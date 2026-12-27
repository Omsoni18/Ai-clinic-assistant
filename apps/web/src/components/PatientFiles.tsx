'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL, api, dateLabel } from '@/lib/api';
import { can, useSession, useBusiness } from '@/lib/session';
import { tk, useT } from '@/lib/i18n';
import { LinesSkeleton } from '@/components/States';

interface PFile { id: string; kind: string; title: string; mimeType: string; sizeBytes: number; createdAt: string; visitId: string | null; uploadedBy: string | null }

export const FILE_KIND: Record<string, string> = {
  XRAY: tk('X-ray'), REPORT: tk('Lab report'), PHOTO: tk('Photo'), CONSENT_FORM: tk('Signed form'), OTHER: tk('Other'),
};
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/**
 * X-rays, reports and photos on a patient's record. Doctors and nurses only; files are stored
 * encrypted and every view is logged. `visitId` links new uploads to the open consultation.
 */
export function PatientFiles({ patientId, visitId, onError }: { patientId: string; visitId?: string; onError: (m: string | null) => void }) {
  const t = useT();
  const { session } = useSession();
  const [files, setFiles] = useState<PFile[] | null>(null);
  // Businesses that are not clinics have no X-rays; their default is a plain document.
  const { clinical } = useBusiness();
  const kinds = clinical ? Object.keys(FILE_KIND) : ['OTHER', 'REPORT', 'PHOTO', 'CONSENT_FORM'];
  const [kind, setKind] = useState(clinical ? 'XRAY' : 'OTHER');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; f: PFile } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const [failed, setFailed] = useState(false);
  const load = useCallback(() => api(`/patients/${patientId}/files`).then(setFiles).catch((e) => { setFailed(true); onError(e.message); }), [patientId, onError]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  const upload = async () => {
    const file = input.current?.files?.[0];
    if (!file) return onError(t('Choose a file to upload'));
    if (file.size > 10 * 1024 * 1024) return onError(t('Files can be up to 10 MB'));
    const fd = new FormData();
    fd.append('file', file);
    fd.append('kind', kind);
    fd.append('title', title.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 120) || t(FILE_KIND[kind]));
    if (visitId) fd.append('visitId', visitId);
    setBusy(true);
    onError(null);
    try {
      await api(`/patients/${patientId}/files`, { method: 'POST', body: fd });
      setTitle('');
      if (input.current) input.current.value = '';
      load();
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Images open as a light WebP copy; `original` (and every PDF) opens the uploaded file itself. */
  const open = async (f: PFile, original = false) => {
    const image = f.mimeType.startsWith('image/') && !original;
    try {
      const blob = await api<Blob>(`/files/${f.id}${image ? '/preview' : ''}`);
      const url = URL.createObjectURL(blob);
      if (image) setPreview({ url, f });
      else {
        const tab = window.open(url, '_blank');
        // The tab has its copy by then; keeping ours would hold every opened file in memory.
        setTimeout(() => URL.revokeObjectURL(url), tab ? 60_000 : 0);
      }
    } catch (e) { onError((e as Error).message); }
  };

  const remove = async (f: PFile) => {
    if (!window.confirm(t('Remove "{title}" from the record?', { title: f.title }))) return;
    try { await api(`/files/${f.id}`, { method: 'DELETE' }); load(); }
    catch (e) { onError((e as Error).message); }
  };

  return (
    <section className="card space-y-3">
      <h2 className="h2">{t('X-rays and reports')}</h2>
      <div className="grid gap-2 sm:grid-cols-[auto_1fr]">
        <select className="input" aria-label={t('Type')} value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k} value={k}>{t(!clinical && k === 'OTHER' ? 'Document' : FILE_KIND[k])}</option>)}
        </select>
        <input className="input" placeholder={t('Title, e.g. OPG X-ray or CBC report')} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" capture="environment"
          className="text-sm sm:col-span-2" aria-label={t('File')} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-500">{t('PDF, JPG, PNG or WebP, up to 10 MB. Stored encrypted.')}</p>
        <button className="btn-primary btn-sm" disabled={busy} onClick={upload}>{busy ? t('Uploading…') : t('Upload')}</button>
      </div>
      {files === null ? !failed && <LinesSkeleton lines={1} /> : files.length === 0 ? (
        <p className="text-sm text-slate-500">{t('No files yet.')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {files.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 py-2">
              <button className="flex min-w-0 items-center gap-3 text-left" onClick={() => open(f)}>
                {/* The box keeps its size while the picture loads, and pictures further down wait until they are scrolled to. */}
                <span aria-hidden className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden bg-slate-100 text-[10px] font-semibold text-slate-500">
                  {f.mimeType.startsWith('image/')
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={`${API_URL}/files/${f.id}/preview?size=thumb`} alt="" width={48} height={48} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                    : 'PDF'}
                </span>
                <span className="min-w-0">
                  <span className="font-medium text-brand-700 hover:underline">{f.title}</span>
                  <span className="block text-xs text-slate-500">
                    {t(FILE_KIND[f.kind] ?? 'Other')} · {dateLabel(f.createdAt)} · {size(f.sizeBytes)}{f.uploadedBy ? ` · ${f.uploadedBy}` : ''}
                    {visitId && f.visitId === visitId ? ` · ${t('this visit')}` : ''}
                  </span>
                </span>
              </button>
              {can(session?.role, 'DOCTOR') && (
                <button className="btn-secondary btn-sm" onClick={() => remove(f)}>{t('Remove')}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/80 p-4" role="dialog" aria-label={preview.f.title} onClick={() => setPreview(null)}>
          <div className="mb-2 flex items-center justify-between text-white">
            <span className="font-medium">{preview.f.title}</span>
            <span className="flex gap-2">
              <button className="btn-secondary btn-sm" onClick={(e) => { e.stopPropagation(); open(preview.f, true); }}>{t('Open original')}</button>
              <button className="btn-secondary btn-sm" onClick={() => setPreview(null)}>{t('Close')}</button>
            </span>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview.url} alt={preview.f.title} className="mx-auto max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </section>
  );
}
