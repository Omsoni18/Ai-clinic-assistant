'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, dateLabel, rupees } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { CYCLE_LABEL, METHOD_LABEL, type Payment } from '@/lib/plans';
import { CardsSkeleton } from '@/components/States';

interface Invoice extends Payment {
  planName: string;
  seller: { name: string | null; gstin: string | null; address: string | null };
  sellerReady: boolean;
  buyer: { name: string; address: string | null; city: string | null; gstin: string | null };
  tax: { cgstPaise?: number; sgstPaise?: number; igstPaise?: number };
  sacCode: string;
}

const Line = ({ label, value, bold }: { label: string; value: string; bold?: boolean }) => (
  <div className={`flex justify-between gap-4 ${bold ? 'font-semibold' : ''}`}><dt>{label}</dt><dd className="tabular-nums">{value}</dd></div>
);

export default function SubscriptionInvoicePage() {
  const t = useT();
  const { id } = useParams<{ id: string }>();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Invoice>(`/clinic/subscription/payments/${id}`).then(setInv).catch((e) => setError(e.message)); }, [id]);

  return (
    <Shell>
      <div className="mb-4 flex items-center justify-between gap-2 print:hidden">
        <Link href="/settings/plan" className="text-sm text-slate-500 hover:text-slate-800">← {t('Plan and billing')}</Link>
        {inv && <button className="btn-secondary" onClick={() => window.print()}>{t('Print')}</button>}
      </div>
      <ErrorNote error={error} />
      {!inv && !error && <CardsSkeleton n={1} grid="max-w-3xl" box="h-96" />}
      {inv && (
        <article className="card max-w-3xl print:border-0 print:shadow-none">
          {!inv.sellerReady && (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 print:hidden">
              {t('Seller details are not set up on the server yet, so this is a payment receipt, not a valid tax invoice.')}
            </p>
          )}
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <div className="text-lg font-semibold">{inv.seller.name ?? 'AI Client Assistance'}</div>
              {inv.seller.address && <div className="text-xs text-slate-600">{inv.seller.address}</div>}
              {inv.seller.gstin && <div className="text-xs text-slate-600">GSTIN {inv.seller.gstin}</div>}
            </div>
            <div className="text-right">
              <div className="text-sm font-semibold">{inv.sellerReady ? t('Tax invoice') : t('Receipt')}</div>
              <div className="text-sm tabular-nums">{inv.number}</div>
              <div className="text-xs text-slate-600">{dateLabel(inv.createdAt)}</div>
            </div>
          </header>
          <div className="py-3 text-sm">
            <div className="text-xs text-slate-500">{t('Billed to')}</div>
            <div className="font-medium">{inv.buyer.name}</div>
            <div className="text-xs text-slate-600">{[inv.buyer.address, inv.buyer.city].filter(Boolean).join(', ')}</div>
            {inv.buyer.gstin && <div className="text-xs text-slate-600">GSTIN {inv.buyer.gstin}</div>}
          </div>
          <table className="w-full text-sm">
            <thead className="border-y border-slate-200 text-left text-xs text-slate-500">
              <tr><th className="py-2">{t('Item')}</th><th className="py-2 pl-3">SAC</th><th className="py-2 pl-3 text-right">{t('Amount')}</th></tr>
            </thead>
            <tbody>
              <tr className="border-b border-slate-100">
                <td className="py-2 pr-2">
                  {t('AI Client Assistance {plan} plan, {cycle}', { plan: t(inv.planName), cycle: t(CYCLE_LABEL[inv.cycle]).toLowerCase() })}
                  <div className="text-xs text-slate-500">{dateLabel(inv.periodStart)} – {dateLabel(inv.periodEnd)}</div>
                </td>
                <td className="py-2 pl-3">{inv.sacCode}</td>
                <td className="py-2 pl-3 text-right tabular-nums">{rupees(inv.basePaise)}</td>
              </tr>
              {inv.setupFeePaise > 0 && (
                <tr className="border-b border-slate-100">
                  <td className="py-2 pr-2">{t('One-time set-up fee')}</td><td className="py-2 pl-3">{inv.sacCode}</td>
                  <td className="py-2 pl-3 text-right tabular-nums">{rupees(inv.setupFeePaise)}</td>
                </tr>
              )}
            </tbody>
          </table>
          <dl className="ml-auto mt-3 w-full max-w-xs space-y-1 text-sm">
            <Line label={t('Subtotal')} value={rupees(inv.basePaise + inv.setupFeePaise)} />
            {inv.tax.igstPaise !== undefined && <Line label="IGST 18%" value={rupees(inv.tax.igstPaise)} />}
            {inv.tax.cgstPaise !== undefined && <Line label="CGST 9%" value={rupees(inv.tax.cgstPaise)} />}
            {inv.tax.sgstPaise !== undefined && <Line label="SGST 9%" value={rupees(inv.tax.sgstPaise)} />}
            <Line label={t('Total')} value={rupees(inv.totalPaise)} bold />
          </dl>
          <p className="mt-4 text-xs text-slate-500">
            {t('Paid by {method}', { method: t(METHOD_LABEL[inv.method] ?? inv.method) })}{inv.reference ? ` · ${t('Ref.')} ${inv.reference}` : ''}
          </p>
        </article>
      )}
    </Shell>
  );
}
