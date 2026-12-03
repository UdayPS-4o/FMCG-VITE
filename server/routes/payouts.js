// Salary payouts: sends money to a staff bank account.
//
// PAYOUT_PROVIDER=manual (default): nothing is sent from here; admin pays from
//   their own bank / UPI app and types the UTR on the Salary tab.
// PAYOUT_PROVIDER=razorpayx: "Approve and pay" sends an IMPS payout through
//   RazorpayX. Needs in server/.env:
//     RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET   API keys (rzp_test_… keys = test mode)
//     RAZORPAYX_ACCOUNT_NUMBER                 the RazorpayX account money is sent from
//     RAZORPAYX_WEBHOOK_SECRET                 secret set on the webhook in the dashboard
//   Webhook URL to add in RazorpayX (events payout.processed / reversed / failed /
//   rejected / updated): <PUBLIC_BASE_URL>/api/salary/payout-webhook
const crypto = require('crypto');
require('dotenv').config();

const API = 'https://api.razorpay.com/v1';

const provider = () => (process.env.PAYOUT_PROVIDER || 'manual').trim().toLowerCase();

const rzpConfigured = () =>
  !!(process.env.RAZORPAYX_KEY_ID && process.env.RAZORPAYX_KEY_SECRET && process.env.RAZORPAYX_ACCOUNT_NUMBER);

/** True when "Approve and pay" sends money automatically. */
const isAutomatic = () => provider() === 'razorpayx' && rzpConfigured();

const info = () => ({
  provider: isAutomatic() ? 'razorpayx' : 'manual',
  automatic: isAutomatic(),
  testMode: isAutomatic() && String(process.env.RAZORPAYX_KEY_ID).startsWith('rzp_test_'),
  // Set but incomplete: tell admin why it is still manual
  misconfigured: provider() === 'razorpayx' && !rzpConfigured(),
});

const rzp = async (method, urlPath, body, extraHeaders = {}) => {
  const auth = Buffer.from(`${process.env.RAZORPAYX_KEY_ID}:${process.env.RAZORPAYX_KEY_SECRET}`).toString('base64');
  const res = await fetch(`${API}${urlPath}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.error && data.error.description) || `RazorpayX error ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
};

// RazorpayX payout status → our status
const mapStatus = (s) => {
  if (s === 'processed') return 'paid';
  if (['reversed', 'cancelled', 'rejected', 'failed'].includes(s)) return 'failed';
  return 'processing'; // queued, pending, processing, scheduled
};

const fromPayout = (p) => ({
  payoutId: p.id,
  rawStatus: p.status,
  status: mapStatus(p.status),
  utr: p.utr || '',
  mode: p.mode || 'IMPS',
  failureReason: (p.status_details && p.status_details.description) || p.failure_reason || '',
  referenceId: p.reference_id || '',
});

/**
 * Make sure RazorpayX has a contact + fund account for this bank account.
 * Returns the fund account id; the caller saves it on the account record.
 */
const ensureFundAccount = async (account, user) => {
  if (account.rzpFundAccountId) return account.rzpFundAccountId;
  const contact = await rzp('POST', '/contacts', {
    name: (account.holderName || user.name || 'Staff').slice(0, 50),
    contact: account.mobile || undefined,
    type: 'employee',
    reference_id: `user_${user.id}`,
  });
  const fa = await rzp('POST', '/fund_accounts', {
    contact_id: contact.id,
    account_type: 'bank_account',
    bank_account: { name: account.holderName, ifsc: account.ifsc, account_number: account.accountNumber },
  });
  return fa.id;
};

/**
 * Send money. referenceId must be unique per attempt: RazorpayX uses it as the
 * idempotency key, so a double click never pays twice.
 */
const createPayout = async ({ referenceId, amount, account, user, narration }) => {
  if (!isAutomatic()) throw new Error('Automatic payouts are not set up');
  const fundAccountId = await ensureFundAccount(account, user);
  const payout = await rzp('POST', '/payouts', {
    account_number: process.env.RAZORPAYX_ACCOUNT_NUMBER,
    fund_account_id: fundAccountId,
    amount: Math.round(amount * 100), // paise
    currency: 'INR',
    mode: 'IMPS',
    purpose: 'salary',
    queue_if_low_balance: true,
    reference_id: referenceId.slice(0, 40),
    // Narration: letters, numbers and spaces only, max 30
    narration: String(narration || 'Salary').replace(/[^a-zA-Z0-9 ]/g, '').slice(0, 30),
  }, { 'X-Payout-Idempotency': referenceId });
  return { fundAccountId, ...fromPayout(payout) };
};

const getPayout = async (payoutId) => fromPayout(await rzp('GET', `/payouts/${encodeURIComponent(payoutId)}`));

const verifyWebhook = (rawBody, signature) => {
  const secret = process.env.RAZORPAYX_WEBHOOK_SECRET;
  if (!secret || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Webhook body → payout update, or null for events we don't use. */
const parseWebhook = (body) => {
  const entity = body && body.payload && body.payload.payout && body.payload.payout.entity;
  if (!entity || !String(body.event || '').startsWith('payout.')) return null;
  return fromPayout(entity);
};

module.exports = { info, isAutomatic, createPayout, getPayout, verifyWebhook, parseWebhook };
