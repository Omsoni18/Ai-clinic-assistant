'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, openPdf } from '@/lib/api';
import { useBusiness, useSession } from '@/lib/session';
import { ErrorNote, Shell } from '@/components/Shell';
import { VisitCard } from '@/components/VisitCard';
import { PatientFiles } from '@/components/PatientFiles';
import { tk, useT } from '@/lib/i18n';
import { usePageTitle } from '@/lib/page-title';
import { CardsSkeleton } from '@/components/States';

interface Med {
  name: string; strength: string | null; form: string | null; dose: string | null; frequency: string | null;
  duration: string | null; timing: string | null; instructions: string | null; generic?: string | null;
}
interface Rx {
  id: string; status: 'DRAFT' | 'SIGNED'; complaints: string | null; findings: string | null; diagnosis: string | null;
  medicines: Med[]; advice: string | null; tests: string[]; followUpDate: string | null; warnings: string[]; transcript: string | null;
  /** Only in the answer to signing: whether it went to the patient's WhatsApp. */
  onWhatsapp?: boolean;
}

const EMPTY_MED: Med = { name: '', strength: null, form: null, dose: null, frequency: null, duration: null, timing: 'after_food', instructions: null };
const TIMINGS: [string, string][] = [['after_food', tk('After food')], ['before_food', tk('Before food')], ['with_food', tk('With food')], ['empty_stomach', tk('Empty stomach')], ['bedtime', tk('Bedtime')], ['any', tk('Any time')]];

const FIELD_LABEL = { complaints: tk('Complaints'), findings: tk('Findings'), diagnosis: tk('Diagnosis') } as const;

export default function ConsultPage() {
  const { appointmentId } = useParams<{ appointmentId: string }>();
  const { session } = useSession();
  const router = useRouter();
  const t = useT();
  usePageTitle(t('Consultation'), session?.clinics.find((c) => c.id === session.clinicId)?.name);
  const [visit, setVisit] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const isDoctor = session?.doctorId && visit?.doctorId === session.doctorId;
  // Only clinics write prescriptions; other businesses finish appointments from the Today screen.
  const { clinical } = useBusiness();
  useEffect(() => { if (!clinical) router.replace('/today'); }, [clinical, router]);

  const load = useCallback(async () => {
    if (!clinical) return;
    try { setVisit(await api('/visits', { method: 'POST', json: { appointmentId } })); }
    catch (e) { setError((e as Error).message); }
  }, [appointmentId, clinical]);
  useEffect(() => { load(); }, [load]);

  if (!visit) return (
    <Shell>
      <h1 className="h1 mb-4">{t('Consultation')}</h1>
      <ErrorNote error={error} />
      {error
        ? <button className="btn-secondary mt-4" onClick={() => router.push('/today')}>{t('Back to queue')}</button>
        : <CardsSkeleton box="h-72" />}
    </Shell>
  );
  const p = visit.patient;
  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">{t('Token')} {visit.appointment?.token} · {visit.doctor.name}</p>
          <h1 className="h1">{p.name}</h1>
          <p className="text-sm text-slate-500">{[p.ageYears != null ? t('{n} years', { n: p.ageYears }) : null, p.gender ? t(p.gender) : null, `+${p.mobile}`].filter(Boolean).join(' · ')}</p>
        </div>
        <button className="btn-secondary" onClick={() => router.push('/today')}>{t('Back to queue')}</button>
      </div>
      <ErrorNote error={error} />
      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_1.6fr]">
        <div className="space-y-4">
          <section className="card text-sm">
            <h2 className="h2 mb-2">{t('Alerts')}</h2>
            <p><span className="text-slate-500">{t('Allergies')}: </span>{p.allergies?.length ? <b className="text-red-700">{p.allergies.join(', ')}</b> : t('None recorded')}</p>
            <p><span className="text-slate-500">{t('Conditions')}: </span>{p.chronicConditions?.join(', ') || t('None recorded')}</p>
          </section>
          <Vitals visitId={visit.id} initial={visit.vitals ?? {}} onError={setError} />
          <PatientFiles patientId={p.id} visitId={visit.id} onError={setError} />
          {visit.history?.length > 0 && (
            <section className="card space-y-2">
              <h2 className="h2">{t('Past visits')}</h2>
              {visit.history.map((v: any) => <VisitCard key={v.id} v={v} onPdf={(id) => openPdf(`/prescriptions/${id}/pdf`).catch((e) => setError(e.message))} />)}
            </section>
          )}
        </div>
        {isDoctor ? <Prescription visitId={visit.id} initial={visit.prescription} onError={setError} />
          : <section className="card text-sm text-slate-500">{t('The doctor writes the prescription from their own login.')}</section>}
      </div>
    </Shell>
  );
}

function Vitals({ visitId, initial, onError }: { visitId: string; initial: Record<string, number>; onError: (e: string | null) => void }) {
  const t = useT();
  const fields: [string, string][] = [['bpSystolic', tk('BP sys')], ['bpDiastolic', tk('BP dia')], ['pulse', tk('Pulse')], ['tempC', tk('Temp °C')], ['spo2', 'SpO₂ %'], ['weightKg', tk('Weight kg')], ['heightCm', tk('Height cm')], ['sugarMgDl', tk('Sugar mg/dL')]];
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(fields.map(([k]) => [k, initial[k]?.toString() ?? ''])));
  const [saved, setSaved] = useState(false);
  return (
    <section className="card">
      <h2 className="h2 mb-2">{t('Vitals')}</h2>
      <div className="grid grid-cols-4 gap-2">
        {fields.map(([k, label]) => (
          <div key={k}><label className="label" htmlFor={`vital-${k}`}>{t(label)}</label>
            <input id={`vital-${k}`} className="input px-2" inputMode="decimal" value={v[k]} onChange={(e) => { setV({ ...v, [k]: e.target.value }); setSaved(false); }} /></div>
        ))}
      </div>
      <button className="btn-secondary btn-sm mt-3" onClick={async () => {
        onError(null);
        const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '').map(([k, x]) => [k, Number(x)]));
        try { await api(`/visits/${visitId}/vitals`, { method: 'PUT', json: body }); setSaved(true); }
        catch (e) { onError((e as Error).message); }
      }}>{saved ? t('Saved ✓') : t('Save vitals')}</button>
    </section>
  );
}

function Prescription({ visitId, initial, onError }: { visitId: string; initial: Rx | null; onError: (e: string | null) => void }) {
  const t = useT();
  const [rx, setRx] = useState<Rx | null>(initial);
  const [transcript, setTranscript] = useState(initial?.transcript ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); onError(null);
    try { await fn(); } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };

  const draft = () => run('Drafting…', async () => {
    setRx(await api(`/visits/${visitId}/dictation`, { method: 'POST', json: { transcript } }));
    setReviewed(false);
  });

  const toggleRecord = async () => {
    if (recording) { recorder.current?.stop(); setRecording(false); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const r = new MediaRecorder(stream);
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const fd = new FormData();
        fd.append('audio', new Blob(chunks, { type: r.mimeType }), 'dictation.webm');
        run('Transcribing…', async () => {
          try { setRx(await api(`/visits/${visitId}/dictation`, { method: 'POST', body: fd })); }
          catch (e) {
            if (e instanceof ApiError && e.status === 503) throw new Error(t('Voice input is not switched on yet. Type or paste the dictation instead.'));
            throw e;
          }
        });
      };
      r.start();
      recorder.current = r;
      setRecording(true);
    } catch { onError(t('Microphone not available')); }
  };

  const persist = (next: Rx): Promise<Rx> =>
    api(`/prescriptions/${next.id}`, { method: 'PATCH', json: {
      complaints: next.complaints, findings: next.findings, diagnosis: next.diagnosis, advice: next.advice,
      // Tidied only when saving: trimming while typing would eat spaces and new lines.
      tests: next.tests.map((line) => line.trim()).filter(Boolean), followUpDate: next.followUpDate?.slice(0, 10) ?? null,
      medicines: next.medicines.filter((m) => m.name.trim()).map(({ generic: _g, ...m }) => m),
    } });
  const save = (next: Rx) => run('Saving…', async () => { setRx(await persist(next)); });

  if (rx?.status === 'SIGNED') {
    return (
      <section className="card space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="h2">{t('Prescription')}</h2><span className="badge bg-emerald-50 text-emerald-700">{t('Signed')}</span>
        </div>
        {rx.onWhatsapp !== undefined && <p className="text-sm text-slate-600">{rx.onWhatsapp ? t('Being sent to the patient on WhatsApp.') : t('Not sent on WhatsApp: the number was only typed in an online booking. The patient can open it in their account.')}</p>}
        <button className="btn-primary" onClick={() => openPdf(`/prescriptions/${rx.id}/pdf`).catch((e) => onError(e.message))}>{t('Open PDF')}</button>
      </section>
    );
  }

  const set = (patch: Partial<Rx>) => rx && setRx({ ...rx, ...patch });
  const setMed = (i: number, patch: Partial<Med>) => rx && setRx({ ...rx, medicines: rx.medicines.map((m, j) => (j === i ? { ...m, ...patch } : m)) });

  return (
    <section className="card space-y-4">
      <div>
        <h2 className="h2 mb-2">{t('Dictate')}</h2>
        <div className="flex gap-2">
          <button className={recording ? 'btn-danger' : 'btn-secondary'} onClick={toggleRecord} disabled={!!busy && !recording}>
            {recording ? `■ ${t('Stop')}` : `● ${t('Record')}`}
          </button>
          <p className="self-center text-xs text-slate-500">{t('Speak in English, Hindi or Gujarati. Or type below.')}</p>
        </div>
        <textarea aria-label={t('Dictate')} className="input mt-2" rows={3} placeholder="e.g. Teen din se right side niche dard. Deep caries 46. Tab Zerodol-P 1-0-1 after food 5 days, Hexidine mouthwash twice daily 7 days. IOPA 46. Review after a week."
          value={transcript} onChange={(e) => setTranscript(e.target.value)} />
        <div className="mt-2 flex gap-2">
          <button className="btn-primary" disabled={!!busy || transcript.trim().length < 5} onClick={draft}>
            {busy === 'Drafting…' ? t('Drafting…') : rx ? t('Redraft from dictation') : t('Draft prescription')}
          </button>
          {!rx && (
            <button className="btn-secondary" disabled={!!busy} onClick={() => run('Opening…', async () => {
              const blank = await api(`/visits/${visitId}/prescription`, { method: 'POST' });
              setRx({ ...blank, medicines: [{ ...EMPTY_MED }] });
            })}>{t('Write by hand')}</button>
          )}
        </div>
      </div>

      {rx && (
        <div className="space-y-3 border-t border-slate-100 pt-4">
          {rx.warnings.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {rx.warnings.map((w, i) => <li key={i}>⚠ {w}</li>)}
            </ul>
          )}
          <div className="grid gap-2 sm:grid-cols-3">
            {(['complaints', 'findings', 'diagnosis'] as const).map((k) => (
              <div key={k}><label className="label" htmlFor={`rx-${k}`}>{t(FIELD_LABEL[k])}</label>
                <textarea id={`rx-${k}`} className="input" rows={2} value={rx[k] ?? ''} onChange={(e) => set({ [k]: e.target.value || null })} /></div>
            ))}
          </div>
          <div>
            <h3 className="label">{t('Medicines')}</h3>
            <div className="space-y-2">
              {rx.medicines.map((m, i) => <MedRow key={i} m={m} onChange={(patch) => setMed(i, patch)} onRemove={() => set({ medicines: rx.medicines.filter((_, j) => j !== i) })} />)}
            </div>
            <button className="mt-2 text-sm font-medium text-brand-700" onClick={() => set({ medicines: [...rx.medicines, { ...EMPTY_MED }] })}>{t('+ Add medicine')}</button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div><label className="label" htmlFor="rx-advice">{t('Advice')}</label><textarea id="rx-advice" className="input" rows={2} value={rx.advice ?? ''} onChange={(e) => set({ advice: e.target.value || null })} /></div>
            <div><label className="label" htmlFor="rx-tests">{t('Tests (one per line)')}</label><textarea id="rx-tests" className="input" rows={2} value={rx.tests.join('\n')} onChange={(e) => set({ tests: e.target.value.split('\n') })} /></div>
          </div>
          <div className="max-w-xs"><label className="label" htmlFor="rx-followup">{t('Follow-up date')}</label>
            <input id="rx-followup" type="date" className="input" value={rx.followUpDate?.slice(0, 10) ?? ''} onChange={(e) => set({ followUpDate: e.target.value || null })} /></div>
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
            <button className="btn-secondary" disabled={!!busy} onClick={() => save(rx)}>{t('Save changes')}</button>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />{t('I have reviewed this prescription')}</label>
            <button className="btn-primary" disabled={!!busy || !reviewed} onClick={() => run('Signing…', async () => {
              const saved = await persist(rx);
              setRx(saved);
              if (saved.warnings.join('|') !== rx.warnings.join('|')) {
                setReviewed(false);
                throw new Error(t('Your edits changed the warnings. Please review them, then sign.'));
              }
              setRx(await api(`/prescriptions/${rx.id}/sign`, { method: 'POST' }));
            })}>{busy === 'Signing…' ? t('Signing…') : t('Sign and send')}</button>
          </div>
          <p className="text-xs text-slate-500">{t('Nothing reaches the patient until you sign. The AI only writes down what you dictated.')}</p>
        </div>
      )}
    </section>
  );
}

function MedRow({ m, onChange, onRemove }: { m: Med; onChange: (p: Partial<Med>) => void; onRemove: () => void }) {
  const t = useT();
  const [options, setOptions] = useState<{ id: string; brand: string; generic: string; strength: string | null; form: string | null }[]>([]);
  const listId = useRef(`drugs-${Math.random().toString(36).slice(2)}`).current;
  useEffect(() => {
    if (m.name.length < 2) return;
    const timer = setTimeout(() => api(`/drugs?q=${encodeURIComponent(m.name)}`).then(setOptions).catch(() => undefined), 250);
    return () => clearTimeout(timer);
  }, [m.name]);
  return (
    <div className="grid grid-cols-12 gap-1.5 rounded-lg bg-slate-50 p-2">
      <div className="col-span-12 sm:col-span-4">
        <input className="input" list={listId} aria-label={t('Medicine')} placeholder={t('Medicine')} value={m.name} onChange={(e) => {
          const hit = options.find((o) => o.brand === e.target.value);
          onChange(hit ? { name: hit.brand, strength: hit.strength, form: hit.form } : { name: e.target.value });
        }} />
        <datalist id={listId}>{options.map((o) => <option key={o.id} value={o.brand}>{o.generic} {o.strength ?? ''}</option>)}</datalist>
        {m.generic && <p className="mt-0.5 text-xs italic text-slate-500">{m.generic}</p>}
      </div>
      <input className="input col-span-4 sm:col-span-2" aria-label={t('Strength')} placeholder={t('Strength')} value={m.strength ?? ''} onChange={(e) => onChange({ strength: e.target.value || null })} />
      <input className="input col-span-4 sm:col-span-2" aria-label={t('Dose')} placeholder={t('Dose')} value={m.dose ?? ''} onChange={(e) => onChange({ dose: e.target.value || null })} />
      <input className="input col-span-4 sm:col-span-2" aria-label={t('How often')} placeholder="1-0-1" value={m.frequency ?? ''} onChange={(e) => onChange({ frequency: e.target.value || null })} />
      <input className="input col-span-4 sm:col-span-2" aria-label={t('For how long')} placeholder={t('5 days')} value={m.duration ?? ''} onChange={(e) => onChange({ duration: e.target.value || null })} />
      <select aria-label={t('When to take it')} className="input col-span-4 sm:col-span-3" value={m.timing ?? 'any'} onChange={(e) => onChange({ timing: e.target.value })}>
        {TIMINGS.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
      </select>
      <input className="input col-span-4 sm:col-span-8" aria-label={t('Instructions')} placeholder={t('Instructions')} value={m.instructions ?? ''} onChange={(e) => onChange({ instructions: e.target.value || null })} />
      <button className="btn-danger btn-sm col-span-12 sm:col-span-1" aria-label={`${t('Remove')}: ${m.name || t('Medicine')}`} onClick={onRemove}>✕</button>
    </div>
  );
}
