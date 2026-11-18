// Single place to edit the support contact shown on pending/suspended/expired
// screens. Change this one constant; no other file needs editing.
export const SUPPORT_CONTACT = 'support@sana.app';

// Synthetic email domain used for phone-number accounts. The user never sees
// it; Supabase Auth still requires an email, so the normalised phone becomes
// one. Keep this in sync with anything that inspects auth.users emails.
export const PHONE_EMAIL_DOMAIN = 'phone.sana.app';
