// Helpers for clearing synced bills out of db/approved/invoicing.json.
//
// Entries are identified by series + bill number, plus createdAt when both sides have it.
// The `id` field is not used: it restarts, so two waiting bills can share one id.

const path = require('path');
const { withFileLock, writeJsonAtomic, readJsonArray, DB_LOCK } = require('../utils/jsonFileStore');

const APPROVED_INVOICES = path.join(__dirname, '..', 'db', 'approved', 'invoicing.json');

const norm = (v) => String(v ?? '').trim().toUpperCase();
const billKeyOf = (inv) => `${norm(inv.series)}-${norm(inv.billNo)}`;

function sameInvoice(a, b) {
  if (!norm(a.billNo) || billKeyOf(a) !== billKeyOf(b)) return false;
  return !a.createdAt || !b.createdAt || String(a.createdAt) === String(b.createdAt);
}

/** Remove the given invoices from the approved list. Returns how many entries were removed. */
function removeApprovedInvoices(invoices, filePath = APPROVED_INVOICES) {
  return withFileLock(DB_LOCK, async () => {
    const approved = await readJsonArray(filePath);
    const remaining = approved.filter((item) => !invoices.some((inv) => sameInvoice(item, inv)));
    if (remaining.length < approved.length) await writeJsonAtomic(filePath, remaining);
    return approved.length - remaining.length;
  });
}

const pad = (n) => String(n).padStart(2, '0');

/** DD-MM-YYYY or YYYY-MM-DD -> YYYY-MM-DD */
function isoDay(text) {
  const parts = String(text || '').split('-');
  if (parts.length !== 3) return '';
  const [y, m, d] = parts[0].length === 4 ? parts : [parts[2], parts[1], parts[0]];
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** DBF date fields are read as local midnight. */
const dbfDay = (date) =>
  date instanceof Date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '';

/** Is this BILL.DBF row the same bill as the approved invoice? netAmount is the rounded bill total. */
function matchesBill(bill, invoice, netAmount) {
  return (
    norm(bill.C_CODE) === norm(invoice.party) &&
    isoDay(invoice.date) !== '' &&
    dbfDay(bill.DATE) === isoDay(invoice.date) &&
    Math.abs(Number(bill.N_B_AMT) - netAmount) < 0.01
  );
}

module.exports = { removeApprovedInvoices, matchesBill, sameInvoice };
