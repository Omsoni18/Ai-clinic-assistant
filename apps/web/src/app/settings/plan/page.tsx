'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, dateLabel, rupees } from '@/lib/api';
import { ErrorNote, Shell } from '@/components/Shell';
import { useT } from '@/lib/i18n';
import { CYCLE_LABEL, METHOD_LABEL, SUB_STATUS, type Subscription } from '@/lib/plans';
import { CardsSkeleton } from '@/components/States';

export default function PlanPage() {
  const t = useT();
  const [s, setS] = useState<Subscription | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Subscription>('/clinic/subscription').then(setS).catch((e) => setError(e.message)); }, []);

  return (
    <Shell>
      <Link href="/settings" className="text-sm text-slate-500 hover:text-slate-800">← {t('Clinic settings')}</Link>
      <h1 className="h1 mb-4 mt-2">{t('Plan and billing')}</h1>
      <ErrorNote error={error} />
      {!s && !error && <CardsSkeleton n={2} box="h-56" />}
      {s && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="h2">{t('{plan} plan', { plan: t(s.plan.name) })} · {t(CYCLE_LABEL[s.cycle])}</h2>
              <span className={`badge ${SUB_STATUS[s.status].style}`}>{t(SUB_STATUS[s.status].label)}</span>
            </div>
            <p className="text-sm text-slate-600">
              {s.status === 'TRIAL' && t('Your free trial ends on {date} ({days} days left).', { date: dateLabel(s.endsOn!), days: s.daysLeft })}
              {s.status === 'ACTIVE' && t('Paid until {date}.', { date: dateLabel(s.endsOn!) })}
              {s.status === 'GRACE' && t('Your plan ended on {date}. Please pay within {days} days to avoid interruption.', { date: dateLabel(s.endsOn!), days: s.daysLeft })}
              {s.status === 'EXPIRED' && t('Your plan has ended. Please pay to keep using the app.')}
            </p>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-slate-500">{t('Doctors')}</dt><dd className="tabular-nums">{s.usage.doctors} / {s.plan.doctors}</dd>
              <dt className="text-slate-500">{t('Branches')}</dt><dd className="tabular-nums">{s.usage.branches} / {s.plan.branches}</dd>
              <dt className="text-slate-500">{t('Next payment')}</dt>
              <dd className="tabular-nums">
                {rupees(s.nextPayment.totalPaise)}
                <span className="block text-xs text-slate-500">
                  {rupees(s.nextPayment.basePaise)}{s.nextPayment.setupFeePaise ? ` + ${t('set-up')} ${rupees(s.nextPayment.setupFeePaise)}` : ''} + GST {rupees(s.nextPayment.gstPaise)}
                </span>
              </dd>
            </dl>
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
              {t('To pay, or to change your plan, contact support. Online payment for plans is coming soon.')}
            </p>
          </section>
          <section className="card space-y-3">
            <h2 className="h2">{t('Plans')}</h2>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="py-1">{t('Plan')}</th><th className="py-1 text-right">{t('Monthly')}</th><th className="py-1 text-right">{t('Yearly')}</th><th className="py-1 text-right">{t('Doctors')}</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {s.catalogue.map((p) => (
                  <tr key={p.code} className={p.code === s.plan.code ? 'font-semibold' : ''}>
                    <td className="py-1.5">{t(p.name)}</td>
                    <td className="py-1.5 text-right tabular-nums">{rupees(p.monthlyPaise)}</td>
                    <td className="py-1.5 text-right tabular-nums">{rupees(p.yearlyPaise)}</td>
                    <td className="py-1.5 text-right tabular-nums">{p.doctors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-slate-500">{t('Prices before {gst}% GST. Yearly plans get 2 months free and no set-up fee; monthly plans have a one-time set-up fee of {fee}.', { gst: s.gstPercent, fee: rupees(s.setupFeePaise) })}</p>
          </section>
          <section className="card space-y-3 lg:col-span-2">
            <h2 className="h2">{t('Payments and invoices')}</h2>
            {s.payments.length === 0 ? <p className="text-sm text-slate-500">{t('No payments yet.')}</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {s.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <div className="font-medium tabular-nums">{p.number} · {rupees(p.totalPaise)}</div>
                      <div className="text-slate-500">{dateLabel(p.periodStart)} – {dateLabel(p.periodEnd)} · {t(METHOD_LABEL[p.method] ?? p.method)}</div>
                    </div>
                    <Link className="btn-secondary" href={`/settings/plan/${p.id}`}>{t('Invoice')}</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Shell>
  );
}
