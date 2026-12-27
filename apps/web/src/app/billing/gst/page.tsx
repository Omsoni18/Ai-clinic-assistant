'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { addDays, api, todayIST } from '@/lib/api';
import { inr } from '@/lib/billing';
import { can, useSession } from '@/lib/session';
import { ErrorNote, Shell } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { CardsSkeleton } from '@/components/States';

interface RateRow { rate: number; taxablePaise: number; gstPaise: number; cgstPaise: number; sgstPaise: number }
interface Report {
  clinic: { name: string; gstin: string | null };
  from: string; to: string;
  invoices: { id: string; number: string; date: string; cancelled: boolean; rates: RateRow[] }[];
  byRate: RateRow[];
  totals: { invoices: number; cancelled: number; taxablePaise: number; gstPaise: number; cgstPaise: number; sgstPaise: number; totalPaise: number };
}

/** First day of this month, IST. */
const monthStart = () => `${todayIST().slice(0, 8)}01`;

export default function GstPage() {
  const t = useT();
  const { session } = useSession();
  const allowed = can(session?.role, 'ACCOUNTANT');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIST());
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<Report>(`/billing/reports/gst?from=${from}&to=${to}`).then(setR).catch((e) => { setR(null); setError(e.message); });
  }, [from, to]);
  useEffect(() => { if (allowed) load(); }, [load, allowed]);

  const download = async () => {
    setError(null);
    try {
      const blob = await api<Blob>(`/billing/reports/gst?from=${from}&to=${to}&format=csv`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `gst-${from}-to-${to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) { setError((e as Error).message); }
  };
  const lastMonth = () => { const end = addDays(monthStart(), -1); setFrom(`${end.slice(0, 8)}01`); setTo(end); };

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/billing" className="text-sm text-brand-700 hover:underline">← {t('Billing')}</Link>
          <h1 className="h1">{t('GST summary')}</h1>
          {allowed && <p className="min-h-5 text-sm text-slate-500">{r && <>{r.clinic.name}{r.clinic.gstin ? ` · GSTIN ${r.clinic.gstin}` : ` · ${t('No GSTIN saved')}`}</>}</p>}
        </div>
        {allowed && (
          <div className="flex flex-wrap items-end gap-2">
            <div><label className="label" htmlFor="gst-from">{t('From')}</label><input id="gst-from" type="date" className="input w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><label className="label" htmlFor="gst-to">{t('To')}</label><input id="gst-to" type="date" className="input w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <button className="btn-secondary" onClick={lastMonth}>{t('Last month')}</button>
            <button className="btn-primary" onClick={download} disabled={!r}>{t('Download CSV')}</button>
          </div>
        )}
      </div>
      {!allowed && session && <p className="text-sm text-slate-500">{t('Only the owner and the accountant can see tax reports.')}</p>}
      <ErrorNote error={error} />
      {allowed && !r && !error && <CardsSkeleton n={4} grid="gap-3 sm:grid-cols-2 lg:grid-cols-4" box="h-28" />}
      {r && (
        <>
          <section className="card mb-4 overflow-x-auto">
            <h2 className="h2 mb-2">{t('By GST rate')}</h2>
            <table className="w-full text-sm">
              <thead className="text-left text-slate-500">
                <tr><th className="py-1">{t('Rate')}</th><th className="text-right">{t('Taxable value')}</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">{t('Total GST')}</th></tr>
              </thead>
              <tbody>
                {r.byRate.map((x) => (
                  <tr key={x.rate} className="border-t border-slate-100">
                    <td className="py-1">{x.rate === 0 ? t('Exempt (0%)') : `${x.rate}%`}</td>
                    <td className="text-right">{inr(x.taxablePaise)}</td><td className="text-right">{inr(x.cgstPaise)}</td><td className="text-right">{inr(x.sgstPaise)}</td><td className="text-right">{inr(x.gstPaise)}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-200 font-semibold">
                  <td className="py-1">{t('Total')}</td>
                  <td className="text-right">{inr(r.totals.taxablePaise)}</td><td className="text-right">{inr(r.totals.cgstPaise)}</td><td className="text-right">{inr(r.totals.sgstPaise)}</td><td className="text-right">{inr(r.totals.gstPaise)}</td>
                </tr>
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">
              {t('{n} bills counted, {c} cancelled bills left out. Patient services are billed within the state, so GST is split equally into CGST and SGST.', { n: r.totals.invoices, c: r.totals.cancelled })}
            </p>
          </section>
          <section className="card overflow-x-auto">
            <h2 className="h2 mb-2">{t('Bills')}</h2>
            {r.invoices.length === 0 ? <p className="text-sm text-slate-500">{t('No bills in these dates.')}</p> : (
              <table className="w-full text-sm">
                <thead className="text-left text-slate-500">
                  <tr><th className="py-1">{t('Bill')}</th><th>{t('Date')}</th><th>{t('Rate')}</th><th className="text-right">{t('Taxable value')}</th><th className="text-right">{t('Total GST')}</th></tr>
                </thead>
                <tbody>
                  {r.invoices.flatMap((inv) => inv.rates.map((x, i) => (
                    <tr key={`${inv.id}-${x.rate}`} className={`border-t border-slate-100 ${inv.cancelled ? 'text-slate-400 line-through' : ''}`}>
                      <td className="py-1">{i === 0 ? <Link className="text-brand-700 hover:underline" href={`/billing/${inv.id}`}>{inv.number}</Link> : ''}</td>
                      <td>{i === 0 ? inv.date : ''}</td>
                      <td>{x.rate}%</td>
                      <td className="text-right">{inr(x.taxablePaise)}</td>
                      <td className="text-right">{inr(x.gstPaise)}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </Shell>
  );
}
