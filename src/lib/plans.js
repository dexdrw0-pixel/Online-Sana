// Subscription plans offered at signup. Edit labels/prices HERE only.
//
// labelKey  -> translation key used by the plan selector and the pending screen
// priceText -> optional free text shown under the label (e.g. "2 500 DZD").
//              Leave an empty string to hide it. Never hard-code prices in JSX.
export const PLANS = [
  { id: '1_month', labelKey: 'auth.plan1Month', priceText: '' },
  { id: '6_months', labelKey: 'auth.plan6Months', priceText: '' },
  { id: '12_months', labelKey: 'auth.plan12Months', priceText: '' },
];

export const DEFAULT_PLAN = '1_month';

export const PLAN_IDS = PLANS.map((plan) => plan.id);

export function isPlanId(value) {
  return PLAN_IDS.includes(value);
}

export function planLabelKey(value) {
  const plan = PLANS.find((item) => item.id === value);
  return (plan || PLANS[0]).labelKey;
}
