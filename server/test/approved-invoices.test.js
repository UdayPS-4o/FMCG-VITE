// Clearing synced bills from the approved list. Uses a temp file, never the live db.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeApprovedInvoices, matchesBill } = require('../lib/approvedInvoices');

const inv = (billNo, id, createdAt) => ({ series: 'K', billNo, id, createdAt, party: 'BK382', date: '22-12-2026' });

test('removes by bill number, not by the repeating id', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'invoicing.json');
  const list = [inv('388', '4', 'a'), inv('389', '4', 'b'), inv('390', '5', 'c'), inv('390', '6', 'd')];
  fs.writeFileSync(file, JSON.stringify(list));

  assert.strictEqual(await removeApprovedInvoices([list[0], list[2]], file), 2);
  // 389 shares id 4; the second 390 is a different entry (other createdAt)
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file)), [list[1], list[3]]);
});

test('a bill matches only on the same party, date and amount', () => {
  const bill = { C_CODE: 'BK382', DATE: new Date(2026, 11, 22), N_B_AMT: 55250 };
  const invoice = inv('387', '3', 'a');
  assert.ok(matchesBill(bill, invoice, 55250));
  assert.ok(matchesBill(bill, { ...invoice, date: '2026-12-22' }, 55250));
  assert.ok(!matchesBill(bill, invoice, 55251));
  assert.ok(!matchesBill(bill, { ...invoice, party: 'BK283' }, 55250));
  assert.ok(!matchesBill(bill, { ...invoice, date: '23-12-2026' }, 55250));
  assert.ok(!matchesBill({ ...bill, DATE: null }, { ...invoice, date: '' }, 55250));
});
