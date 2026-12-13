import { financialYear, periodEnd, quote, subscriptionStatus } from '../src/plans/plans';

describe('plan pricing and periods', () => {
  it('prices match the spec, with 18% GST, set-up fee on the first monthly payment only', () => {
    expect(quote('starter', 'MONTHLY', true)).toEqual({ basePaise: 199_900, setupFeePaise: 299_900, gstPaise: 89_964, totalPaise: 589_764 });
    expect(quote('starter', 'MONTHLY', false)).toEqual({ basePaise: 199_900, setupFeePaise: 0, gstPaise: 35_982, totalPaise: 235_882 });
    // Yearly: 2 months free and no set-up fee.
    expect(quote('clinic', 'YEARLY', true)).toEqual({ basePaise: 3_999_000, setupFeePaise: 0, gstPaise: 719_820, totalPaise: 4_718_820 });
    expect(quote('pro', 'MONTHLY', false).basePaise).toBe(699_900);
  });

  it('periods run to the day before the same date next month or year', () => {
    expect(periodEnd('2026-12-13', 'MONTHLY')).toBe('2027-01-12');
    expect(periodEnd('2027-01-31', 'MONTHLY')).toBe('2027-02-27');
    expect(periodEnd('2026-12-13', 'YEARLY')).toBe('2027-12-12');
    expect(periodEnd('2028-02-29', 'YEARLY')).toBe('2029-02-27');
  });

  it('financial year labels', () => {
    expect(financialYear('2026-12-13')).toBe('2026-27');
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
  });

  it('status moves from trial to grace to expired, and paid wins', () => {
    const now = new Date('2026-12-13T06:00:00Z');
    expect(subscriptionStatus({ trialEndsAt: new Date('2026-12-20T12:00:00Z'), paidUntil: null }, now)).toMatchObject({ status: 'TRIAL', daysLeft: 7 });
    expect(subscriptionStatus({ trialEndsAt: new Date('2026-12-10T12:00:00Z'), paidUntil: null }, now)).toMatchObject({ status: 'GRACE', daysLeft: 4 });
    expect(subscriptionStatus({ trialEndsAt: new Date('2026-11-01T12:00:00Z'), paidUntil: null }, now)).toMatchObject({ status: 'EXPIRED' });
    expect(subscriptionStatus({ trialEndsAt: null, paidUntil: new Date('2026-12-13T00:00:00Z') }, now)).toMatchObject({ status: 'ACTIVE', daysLeft: 0 });
    expect(subscriptionStatus({ trialEndsAt: null, paidUntil: null }, now)).toMatchObject({ status: 'EXPIRED' });
  });
});
