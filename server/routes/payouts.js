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
// PAYOUT_PROVIDER=cashfree: sends an IMPS transfer through Cashfree Payouts (V2 API).
//     CASHFREE_CLIENT_ID, CASHFREE_CLIENT_SECRET   Payouts API keys (Developers > Payouts)
//     CASHFREE_ENV=test | prod                     test = sandbox, no real money
//     CASHFREE_PUBLIC_KEY_PATH (optional)          .pem from 2FA > Public Key; not needed
//                                                  when this server's IP is whitelisted
//   Webhook (V2, signed with the client secret, no separate secret):
//     <PUBLIC_BASE_URL>/api/salary/payout-webhook
// Without a webhook the server still checks "Sending" payouts every 2 minutes.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const API = 'https://api.razorpay.com/v1';

const provider = () => (process.env.PAYOUT_PROVIDER || 'manual').trim().toLowerCase();

const rzpConfigured = () =>
  !!(process.env.RAZORPAYX_KEY_ID && process.env.RAZORPAYX_KEY_SECRET && process.env.RAZORPAYX_ACCOUNT_NUMBER);

const cfConfigured = () => !!(process.env.CASHFREE_CLIENT_ID && process.env.CASHFREE_CLIENT_SECRET);
const cfTest = () => (process.env.CASHFREE_ENV || 'test').trim().toLowerCase() !== 'prod';
const configured = () => (provider() === 'razorpayx' ? rzpConfigured() : provider() === 'cashfree' ? cfConfigured() : false);

/** True when "Approve and pay" sends money automatically. */
const isAutomatic = () => ['razorpayx', 'cashfree'].includes(provider()) && configured();

const info = () => ({
  provider: isAutomatic() ? provider() : 'manual',
  automatic: isAutomatic(),
  testMode: isAutomatic() && (provider() === 'cashfree' ? cfTest() : String(process.env.RAZORPAYX_KEY_ID).startsWith('rzp_test_')),
  // Set but incomplete: tell admin why it is still manual
  misconfigured: ['razorpayx', 'cashfree'].includes(provider()) && !configured(),
  wanted: provider(),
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
const rzpCreatePayout = async ({ referenceId, amount, account, user, narration }) => {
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

const rzpGetPayout = async (payoutId) => fromPayout(await rzp('GET', `/payouts/${encodeURIComponent(payoutId)}`));

const rzpVerifyWebhook = (rawBody, signature) => {
  const secret = process.env.RAZORPAYX_WEBHOOK_SECRET;
  if (!secret || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Webhook body → payout update, or null for events we don't use. */
const rzpParseWebhook = (body) => {
  const entity = body && body.payload && body.payload.payout && body.payload.payout.entity;
  if (!entity || !String(body.event || '').startsWith('payout.')) return null;
  return fromPayout(entity);
};


// ─── Cashfree Payouts (V2) ───────────────────────────────────────────────────
const cfBase = () => (cfTest() ? 'https://sandbox.cashfree.com/payout' : 'https://api.cashfree.com/payout');

// 2FA by public key: RSA-OAEP(SHA1) of "<clientId>.<unix seconds>", base64.
// Only sent when CASHFREE_PUBLIC_KEY_PATH is set (otherwise the IP is whitelisted).
let cfKeyCache = null;
const cfSignature = () => {
  const keyPath = process.env.CASHFREE_PUBLIC_KEY_PATH;
  if (!keyPath) return null;
  if (!cfKeyCache) cfKeyCache = fs.readFileSync(path.resolve(__dirname, '..', keyPath), 'utf8');
  const plain = Buffer.from(`${process.env.CASHFREE_CLIENT_ID}.${Math.floor(Date.now() / 1000)}`);
  return crypto.publicEncrypt({ key: cfKeyCache, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, plain).toString('base64');
};

const cf = async (method, urlPath, body) => {
  const headers = {
    'x-client-id': process.env.CASHFREE_CLIENT_ID,
    'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
    'x-api-version': '2024-01-01',
    'Content-Type': 'application/json',
  };
  const sig = cfSignature();
  if (sig) headers['x-cf-signature'] = sig;
  const res = await fetch(`${cfBase()}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data && data.message) || `Cashfree error ${res.status}`);
    err.status = res.status;
    err.code = data && data.code;
    throw err;
  }
  return data;
};

// Cashfree transfer status → our status
const cfMapStatus = (s) => {
  const v = String(s || '').toUpperCase();
  if (v === 'SUCCESS' || v === 'COMPLETED') return 'paid';
  if (['FAILED', 'REJECTED', 'REVERSED', 'MANUALLY_REJECTED'].includes(v)) return 'failed';
  return 'processing'; // RECEIVED, PENDING, QUEUED, APPROVAL_PENDING, …
};

const fromTransfer = (t) => ({
  payoutId: t.transfer_id, // our own id; status is looked up by it
  rawStatus: t.status_code || t.status,
  status: cfMapStatus(t.status),
  utr: t.transfer_utr || '',
  mode: t.transfer_mode || 'IMPS',
  failureReason: t.status_description || '',
  referenceId: t.transfer_id || '',
});

const cfCreatePayout = async ({ referenceId, amount, account, narration }) => {
  const transferId = referenceId.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
  try {
    const t = await cf('POST', '/transfers', {
      transfer_id: transferId,
      transfer_amount: Math.round(amount * 100) / 100,
      transfer_currency: 'INR',
      transfer_mode: 'imps',
      beneficiary_details: {
        beneficiary_name: String(account.holderName || 'Staff').replace(/[^a-zA-Z ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Staff',
        beneficiary_instrument_details: { bank_account_number: account.accountNumber, bank_ifsc: account.ifsc },
        ...(account.mobile ? { beneficiary_contact_details: { beneficiary_phone: account.mobile } } : {}),
      },
      transfer_remarks: String(narration || 'Salary').replace(/[^a-zA-Z0-9 ]/g, '').slice(0, 70),
    });
    return { fundAccountId: null, ...fromTransfer({ transfer_id: transferId, ...t }) };
  } catch (err) {
    // 5xx / network error: the transfer may still go through. Don't mark it
    // failed (a retry would pay twice); keep it "Sending" for the status check.
    if (!err.status || err.status >= 500) {
      return { fundAccountId: null, payoutId: transferId, rawStatus: 'UNKNOWN', status: 'processing', utr: '', mode: 'IMPS', failureReason: '' };
    }
    throw err;
  }
};

const cfGetPayout = async (transferId) => fromTransfer(await cf('GET', `/transfers?transfer_id=${encodeURIComponent(transferId)}`));

// V2 webhooks: base64 HMAC-SHA256 of (x-webhook-timestamp + raw body), keyed with the client secret
const cfVerifyWebhook = (rawBody, headers) => {
  const secret = process.env.CASHFREE_CLIENT_SECRET;
  const sig = headers['x-webhook-signature'];
  const ts = headers['x-webhook-timestamp'];
  if (!secret || !rawBody || !sig || !ts) return false;
  const expected = crypto.createHmac('sha256', secret).update(String(ts) + rawBody.toString('utf8')).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const cfParseWebhook = (body) => {
  const t = body && body.data;
  if (!t || !t.transfer_id || !String(body.type || '').startsWith('TRANSFER_')) return null;
  return fromTransfer(t);
};

// ─── provider switch ─────────────────────────────────────────────────────────
const createPayout = async (args) => {
  if (!isAutomatic()) throw new Error('Automatic payouts are not set up');
  return provider() === 'cashfree' ? cfCreatePayout(args) : rzpCreatePayout(args);
};
const getPayout = (id) => (provider() === 'cashfree' ? cfGetPayout(id) : rzpGetPayout(id));
/** headers: the request headers; the provider is told apart by its signature header */
const verifyWebhook = (rawBody, headers) => {
  if (headers['x-webhook-signature']) return cfVerifyWebhook(rawBody, headers);
  return rzpVerifyWebhook(rawBody, headers['x-razorpay-signature']);
};
const parseWebhook = (body, headers) => (headers['x-webhook-signature'] ? cfParseWebhook(body) : rzpParseWebhook(body));

module.exports = { info, isAutomatic, createPayout, getPayout, verifyWebhook, parseWebhook };
