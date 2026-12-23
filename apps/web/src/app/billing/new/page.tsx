'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { inr, toPaise } from '@/lib/billing';
import { ErrorNote, Shell } from '@/components/Shell';
import { useT } from '@/lib/i18n';

interface P { id: string; name: string; mobile: string }
interface Line { description: string; qty: string; rupees: string; gstRate: number }

const GST_RATES = [0, 5, 18, 40];
const blank = (): Line => ({ description: '', qty: '1', rupees: '', gstRate: 0 });

export default function NewBillPage() {
  return <Suspense><NewBill /></Suspense>;
}

function NewBill() {
  const router = useRouter();
  const params = useSearchParams();
  const t = useT();
  const appointmentId = params.get('appointmentId') ?? undefined;
  const [patient, setPatient] = useState<P | null>(
    params.get('patientId') ? { id: params.get('patientId')!, name: params.get('name') ?? '', mobile: params.get('mobile') ?? '' } : null,
  );
  const [q, setQ] = useState('');
  const [results, setResults] = useState<P[]>([]);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [notes, setNotes] = useState('');
  const [gstin, setGstin] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/clinic').then((c) => setGstin(c.gstin)).catch(() => undefined);
    // From the queue: start with that doctor's consultation fee.
    const doctorId = params.get('doctorId');
    if (doctorId) {
      api<{ id: string; name: string; feePaise: number }[]>('/doctors').then((ds) => {
        const d = ds.find((x) => x.id === doctorId);
        if (d) setLines([{ description: `Consultation – ${d.name}`, qty: '1', rupees: String(d.feePaise / 100), gstRate: 0 }]);
      }).catch(() => undefined);
    }
  }, [params]);

  useEffect(() => {
    if (patient || q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => api<P[]>(`/billing/patients?q=${encodeURIComponent(q)}`).then(setResults).catch(() => undefined), 250);
    return () => clearTimeout(t);
  }, [q, patient]);

  const parsed = lines.map((l) => ({ description: l.description.trim(), qty: Number(l.qty), unitPaise: toPaise(l.rupees), gstRate: l.gstRate }));
  const valid = parsed.every((l) => l.description && Number.isInteger(l.qty) && l.qty > 0 && Number.isFinite(l.unitPaise) && l.unitPaise >= 0);
  const subtotal = valid ? parsed.reduce((a, l) => a + l.qty * l.unitPaise, 0) : 0;
  const gst = valid ? parsed.reduce((a, l) => a + Math.round((l.qty * l.unitPaise * l.gstRate) / 100), 0) : 0;
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = async () => {
    if (!patient) return setError(t('Pick the patient first.'));
    if (!valid) return setError(t('Each line needs a description, a quantity and a price.'));
    setBusy(true);
    setError(null);
    try {
      const inv = await api('/billing/invoices', { method: 'POST', json: { patientId: patient.id, appointmentId, items: parsed, notes: notes.trim() || undefined } });
      router.replace(`/billing/${inv.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Shell>
      <h1 className="h1 mb-4">{t('New bill')}</h1>
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-4">
          <section className="card">
            <h2 className="h2 mb-2">{t('Patient')}</h2>
            {patient ? (
              <div className="flex items-center justify-between rounded-lg border border-brand-500 bg-brand-50 px-3 py-2">
                <div>
                  <div className="font-medium">{patient.name}</div>
                  {patient.mobile && <div className="text-xs text-slate-600">+{patient.mobile}</div>}
                </div>
                {!appointmentId && <button className="text-sm text-slate-500 hover:text-slate-800" onClick={() => setPatient(null)}>{t('Change')}</button>}
              </div>
            ) : (
              <>
                <input className="input" aria-label={t('Search name or mobile')} placeholder={t('Search name or mobile')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
                {results.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {results.map((p) => (
                      <li key={p.id}>
                        <button className="w-full px-3 py-2 text-left hover:bg-slate-50" onClick={() => setPatient(p)}>
                          <span className="font-medium">{p.name}</span> <span className="text-xs text-slate-500">+{p.mobile}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <section className="card">
            <h2 className="h2 mb-2">{t('Items')}</h2>
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-[3.5rem_1fr_7rem_2.75rem] gap-2 sm:grid-cols-[1fr_4rem_7rem_6rem_2rem]">
                  <input className="input col-span-4 sm:col-span-1" placeholder={t('Treatment or item')} value={l.description} onChange={(e) => set(i, { description: e.target.value })} aria-label={t('Description')} />
                  <input className="input" inputMode="numeric" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} aria-label={t('Quantity')} />
                  <input className="input" inputMode="decimal" placeholder={t('₹ each')} value={l.rupees} onChange={(e) => set(i, { rupees: e.target.value })} aria-label={t('Price in rupees')} />
                  <select className="input" value={l.gstRate} disabled={!gstin} onChange={(e) => set(i, { gstRate: Number(e.target.value) })} aria-label={t('GST')}
                    title={gstin ? t('GST rate') : t('Add the clinic GSTIN in Settings to charge GST')}>
                    {GST_RATES.map((r) => <option key={r} value={r}>{r === 0 ? t('No GST') : `GST ${r}%`}</option>)}
                  </select>
                  <button className="min-h-10 text-slate-500 hover:text-red-600 disabled:opacity-30" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={t('Remove line')}>✕</button>
                </div>
              ))}
            </div>
            <button className="btn-secondary btn-sm mt-3" onClick={() => setLines([...lines, blank()])}>{t('+ Add line')}</button>
            {!gstin && <p className="mt-2 text-xs text-slate-500">{t('Clinical treatment is usually GST-exempt. To charge GST on products, add the clinic GSTIN in Settings.')}</p>}
          </section>

          <section className="card">
            <label className="label" htmlFor="notes">{t('Note on the bill (optional)')}</label>
            <input id="notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          </section>
        </div>

        <aside className="card h-fit space-y-2 lg:sticky lg:top-24">
          <Row label={t('Subtotal')} value={inr(subtotal)} />
          {gst > 0 && <Row label="CGST" value={inr(Math.floor(gst / 2))} />}
          {gst > 0 && <Row label="SGST" value={inr(gst - Math.floor(gst / 2))} />}
          <div className="border-t border-slate-200 pt-2"><Row label={t('Total')} value={inr(subtotal + gst)} bold /></div>
          <ErrorNote error={error} />
          <button className="btn-primary w-full" disabled={busy} onClick={submit}>{busy ? t('Saving…') : t('Create bill')}</button>
          <p className="text-xs text-slate-500">{t('You can take payment or send a payment link on the next screen.')}</p>
        </aside>
      </div>
    </Shell>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between text-sm ${bold ? 'text-base font-semibold' : ''}`}>
      <span className={bold ? '' : 'text-slate-600'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
